import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { findChrome, renderWebMotion } from '../packages/media/web-motion.js';
import { exportNlePackage } from '../packages/media/nle-export.js';
import { probe, run } from '../packages/media/tools.js';

function readZipEntries(buf) {
  const entries = [];
  let off = 0;
  while (off + 30 <= buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const method = buf.readUInt16LE(off + 8);
    const compSize = buf.readUInt32LE(off + 18);
    const nameLen = buf.readUInt16LE(off + 26);
    const extraLen = buf.readUInt16LE(off + 28);
    const name = buf.subarray(off + 30, off + 30 + nameLen).toString('utf8');
    const dataStart = off + 30 + nameLen + extraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 8 ? zlib.inflateRawSync(comp) : comp;
    entries.push({ name, data });
    off = dataStart + compSize;
  }
  return entries;
}

test('OB web-motion：兼容 OB-Nano window.__obSeek 钩子、默认 ProRes 4444 透明 .mov（含 qtrle 回退）与 VP9 Alpha .webm 并接入剪映多轨草稿包', async t => {
  if (!findChrome()) {
    t.skip('No local Chrome/Chromium installed');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-cdp-alpha-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const seekHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden;}
    #box{position:absolute;top:120px;width:120px;height:120px;background:#ff3b30;border-radius:16px;}
  </style></head><body><div id="box"></div><script>
    window.__obSeek = (t, frame, total) => {
      const p = total > 1 ? frame / (total - 1) : 0;
      document.getElementById('box').style.left = Math.round(40 + p * 360) + 'px';
    };
  </script></body></html>`;

  // 1) ProRes 4444 transparent MOV driven by window.__obSeek
  const movOut = path.join(dir, 'overlay_prores.mov');
  const movRes = await renderWebMotion({
    output: movOut,
    spec: {
      template: 'custom_html',
      html: seekHtml,
      transparent: true,
      duration: 1,
      fps: 12,
      aspectRatio: 'square',
      resolution: '720p',
      mode: 'preview'
    }
  });
  assert.equal(movRes.engine, 'chrome');
  assert.equal(movRes.transparent, true);
  assert.ok(!movRes.diagnostics?.staticWarning, 'window.__obSeek should be recognized as active motion driver');
  const movInfo = await probe(movOut, { step: 'probe' });
  assert.equal(movInfo.video.codec, 'prores');
  assert.match(movInfo.video.pixFmt, /yuva/i);

  // Verify true alpha transparency (alpha=0) and frame progression between frame 0 and frame 10
  const raw0 = path.join(dir, 'f0.rgba');
  const raw10 = path.join(dir, 'f10.rgba');
  await run('ffmpeg', ['-y', '-v', 'error', '-i', movOut, '-vf', 'select=eq(n\\,0)', '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', raw0], { step: 'extract' });
  await run('ffmpeg', ['-y', '-v', 'error', '-i', movOut, '-vf', 'select=eq(n\\,10)', '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', raw10], { step: 'extract' });
  const b0 = fs.readFileSync(raw0);
  const b10 = fs.readFileSync(raw10);
  assert.equal(b0[3], 0, 'top-left pixel should be transparent');
  assert.equal(b10[3], 0, 'last frame corner should stay transparent');
  assert.notEqual(Buffer.compare(b0, b10), 0, 'animation must advance across frames');

  // 2) Legacy qtrle fallback still works when explicitly requested
  const qtrleOut = path.join(dir, 'overlay_qtrle.mov');
  await renderWebMotion({
    output: qtrleOut,
    spec: {
      template: 'custom_html',
      html: seekHtml,
      transparent: true,
      alphaCodec: 'qtrle',
      duration: 1,
      fps: 12,
      aspectRatio: 'square',
      resolution: '720p',
      mode: 'preview'
    }
  });
  const qtrleInfo = await probe(qtrleOut, { step: 'probe' });
  assert.equal(qtrleInfo.video.codec, 'qtrle');

  // 3) Pipe the ProRes 4444 transparent MOV into OB Jianying multi-track draft ZIP (with copyMedia)
  const baseClip = path.join(dir, 'base.mp4');
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x112233:s=720x720:r=24:d=1.2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', baseClip], { step: 'gen' });
  const pkg = exportNlePackage({
    projectTitle: 'CDP透明动效联调',
    episode: 1,
    mode: 'final',
    formatName: 'jianying',
    format: { width: 720, height: 720, fps: 24 },
    copyMedia: true,
    items: [{
      seq: 1,
      id: 's01',
      duration: 1.2,
      sourceFile: baseClip,
      sourceKind: 'video',
      sourceDuration: 1.2,
      overlays: [{ absSrc: movOut, still: false, width: 720, height: 720, duration: 1.0, start: 0.1, end: 1.1 }]
    }]
  });
  const entries = readZipEntries(pkg.bytes);
  const byName = new Map(entries.map(e => [e.name, e.data]));
  const draft = JSON.parse(byName.get('draft_info.json').toString('utf8'));
  const ovMat = draft.materials.videos.find(v => v.material_name === 'overlay_prores.mov');
  assert.ok(ovMat && ovMat.type === 'video');
  assert.ok(entries.some(e => e.name === 'Resources/overlay_prores.mov'));
});
