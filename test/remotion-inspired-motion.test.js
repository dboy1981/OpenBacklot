import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startService } from '../apps/service/server.js';
import { findChrome, renderWebMotion, renderWebMotionFrame, WEB_MOTION_TEMPLATES } from '../packages/media/web-motion.js';
import {
  WEB_MOTION_TEMPLATE_SCHEMAS,
  createInitialMotionDrafts,
  buildMotionSpecFromDraft
} from '../packages/media/web-motion-schema.js';
import {
  normalizeCaptionStyle,
  groupWordsIntoRhythmPages,
  overlayFrameKey
} from '../packages/media/caption-motion.js';
import { extractMotionAudioProfile } from '../packages/media/song-analysis.js';
import { locate, probe, run } from '../packages/media/tools.js';

const chrome = findChrome();
const ff = locate().ffmpeg && locate().ffprobe;
const skip = !ff ? '需要 FFmpeg 和 ffprobe' : !chrome ? '需要 Chrome 或 Chromium' : false;

async function pixel(file, x = 40, y = 40, time = 0) {
  const { stdout } = await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-ss', String(time), '-i', file,
    '-vf', `format=rgba,crop=1:1:${x}:${y}`, '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'
  ]);
  return Array.from(stdout);
}

test('Phase 2.1: web-motion-schema 覆盖全部 13 套模板且草稿转换无字段串扰', () => {
  const schemaIds = new Set(WEB_MOTION_TEMPLATE_SCHEMAS.map(s => s.id));
  for (const id of WEB_MOTION_TEMPLATES) {
    assert.ok(schemaIds.has(id), `缺少模板 schema: ${id}`);
  }
  const drafts = createInitialMotionDrafts('末班车');
  const metric = buildMotionSpecFromDraft('metric_counter', {
    title: '效率', metricValue: '3.5', metricSuffix: 'x', metricLabel: '提速'
  }, { theme: 'midnight', duration: 3 });
  assert.deepEqual(metric.metrics, [{ label: '提速', value: 3.5, suffix: 'x' }]);
  assert.equal(metric.html, undefined);

  const kinetic = buildMotionSpecFromDraft('kinetic_title', {
    title: '开场', linesText: '第一句\n第二句\n第三句'
  }, { theme: 'amber_noir', duration: 3 });
  assert.deepEqual(kinetic.lines, ['第一句', '第二句', '第三句']);

  const compare = buildMotionSpecFromDraft('brand_compare', {
    title: '前后对比', badge: 'VS', subtitle: '更清晰', assetPrimary: 'a1', assetSecondary: 'a2'
  }, { theme: 'clean_paper', duration: 4 });
  assert.deepEqual(compare.assets, { primary: 'a1', secondary: 'a2' });

  const skillMd = fs.readFileSync(path.resolve('skills/openbacklot-web-motion/SKILL.md'), 'utf8');
  assert.match(skillMd, /name:\s*openbacklot-web-motion/);
  assert.match(skillMd, /window\.ob/);
});

test('Phase 3.1: 节奏分页字幕按停顿间隙与句末切分，且 overlayFrameKey 保持同步', () => {
  const style = normalizeCaptionStyle({ preset: 'box_pop', paging: 'rhythm', combineGapMs: 350, maxCharsPerLine: 12 });
  assert.equal(style.paging, 'rhythm');
  assert.equal(style.combineGapMs, 350);
  assert.throws(() => normalizeCaptionStyle({ preset: 'box_pop', paging: 'invalid' }), /paging/);

  const words = [
    { text: '雨夜', start: 0.0, end: 0.3, lineIndex: 0 },
    { text: '来电。', start: 0.32, end: 0.65, lineIndex: 0 },
    // 0.55s pause > 0.35s combineGapMs -> new rhythm page!
    { text: '明天', start: 1.2, end: 1.5, lineIndex: 0 },
    { text: '车票', start: 1.52, end: 1.85, lineIndex: 0 }
  ];
  const pages = groupWordsIntoRhythmPages(words, { combineGapMs: 350, maxCharsPerLine: 12 });
  assert.equal(pages.length, 2);
  assert.deepEqual(pages[0].words.map(w => w.text), ['雨夜', '来电。']);
  assert.deepEqual(pages[1].words.map(w => w.text), ['明天', '车票']);

  const kMid = overlayFrameKey({ words, captionStyle: style }, 0.4);
  const kGap = overlayFrameKey({ words, captionStyle: style }, 0.9);
  assert.match(kMid, /^c:(anim|hold):1/);
  assert.equal(kGap, 'c:end:r0');
});

test('Phase 1.1 & 1.2: window.ob 原语、delayRender 栅栏与多 Tab 并发严格保序渲染', { skip }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-remotion-p1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 1) Test window.ob primitives + delayRender blocking until continueRender
  const framePath = path.join(dir, 'sdk.png');
  const sdkRes = await renderWebMotionFrame({
    output: framePath,
    at: 0.5,
    spec: {
      template: 'custom_html',
      aspectRatio: 'landscape',
      mode: 'preview',
      duration: 2,
      fps: 24,
      html: `<!doctype html><html><body style="margin:0;width:100vw;height:100vh">
        <script>
          let readyColor = '#ff0000';
          const h = window.ob.delayRender('async-paint');
          setTimeout(() => { readyColor = '#0000ff'; window.ob.continueRender(h); }, 40);
          window.__obRender = (t, m) => {
            const v = window.ob.interpolate(t, [0, 0.5, 1], [0, 100, 0], { extrapolateRight: 'clamp' });
            if (Math.abs(v - 100) > 1e-4) throw Error('bad interpolate: ' + v);
            const sp = window.ob.spring({ t: 0.5, fps: m.fps, config: { damping: 14, stiffness: 120 } });
            if (!(sp > 0.5 && sp <= 1.2)) throw Error('bad spring: ' + sp);
            const seg = window.ob.segment(t, 0.25, 0.5);
            if (!seg.active || Math.abs(seg.progress - 0.5) > 1e-4) throw Error('bad segment');
            const fs = window.ob.fitText('OpenBacklot Very Long Title For Fitting', { maxWidth: 200, maxFontSize: 80, minFontSize: 12 });
            if (!(fs >= 12 && fs < 80)) throw Error('bad fitText: ' + fs);
            document.body.style.background = readyColor;
          };
        </script></body></html>`
    }
  });
  assert.equal(sdkRes.engine, 'chrome');
  assert.equal(sdkRes.diagnostics?.delayedHandles, undefined);
  const [r, g, b] = await pixel(framePath);
  assert.ok(b > 220 && r < 20 && g < 20, `expected blue after delayRender resolved, got [${r},${g},${b}]`);

  // 2) Test delayRender timeout reports label in diagnostics.delayedHandles
  const hungPath = path.join(dir, 'hung.png');
  const hungRes = await renderWebMotionFrame({
    output: hungPath,
    at: 0,
    spec: {
      template: 'custom_html',
      aspectRatio: 'landscape',
      mode: 'preview',
      duration: 1,
      html: `<script>window.ob.delayRender('stuck-texture', 80); window.__obRender = () => {};</script>`
    }
  });
  assert.ok(hungRes.diagnostics?.delayedHandles?.includes('stuck-texture'), JSON.stringify(hungRes.diagnostics));

  // 3) Multi-tab parallel render with __obPure=true preserves strict frame order + JPEG opaque capture
  const mp4Path = path.join(dir, 'parallel.mp4');
  const parRes = await renderWebMotion({
    output: mp4Path,
    spec: {
      template: 'custom_html',
      aspectRatio: 'landscape',
      mode: 'preview',
      duration: 1.5,
      fps: 12,
      concurrency: 3,
      html: `<body style="margin:0;width:100vw;height:100vh"></body><script>
        window.__obPure = true;
        window.__obRender = (t) => {
          document.body.style.background = t < 0.5 ? '#ff0000' : t < 1.0 ? '#00ff00' : '#0000ff';
        };
      </script>`
    }
  });
  assert.equal(parRes.concurrency, 3);
  assert.equal(parRes.captureFormat, 'jpeg');
  const pEarly = await pixel(mp4Path, 40, 40, 0.15);
  const pMid = await pixel(mp4Path, 40, 40, 0.7);
  const pLate = await pixel(mp4Path, 40, 40, 1.25);
  assert.ok(pEarly[0] > 200 && pEarly[1] < 40, `early frame not red: ${pEarly}`);
  assert.ok(pMid[1] > 200 && pMid[0] < 40, `mid frame not green: ${pMid}`);
  assert.ok(pLate[2] > 200 && pLate[1] < 40, `late frame not blue: ${pLate}`);
});

test('Phase 2.2, 3.2 & 3.3: webMotionPreview 无副作用安全预览、音频包络注入与子帧运动模糊', { skip }, async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-remotion-p3-')));
  const service = await startService({ home: path.join(dir, 'ws'), port: 0 });
  t.after(async () => { await service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = service.workspace.addHost('codex');
  let id = 0;
  const call = async (name, args) => {
    const response = await fetch(service.url + '/mcp', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await response.json();
    assert.ok(body.result, JSON.stringify(body.error));
    return JSON.parse(body.result.content[0].text);
  };
  const root = path.join(dir, '动效项目');
  const { projectId } = await call('manage_project', { action: 'create', mode: 'edit', title: '音画测试', path: root });
  const edit = (revision, cutPlan) => call('compose_episode', { projectId, action: 'edit', episode: 1, revision, cutPlan });

  // 1) webMotionPreview returns base64 PNG + diagnostics without bumping revision
  const prev = await edit(0, {
    op: 'webMotionPreview',
    template: 'custom_html',
    title: '预览测试',
    duration: 2,
    at: 0.5,
    html: '<body style="margin:0;background:#10b981"></body><script>console.warn("preview-warn");window.__obRender=()=>{};</script>'
  });
  assert.equal(prev.revision, 0);
  assert.ok(prev.preview?.pngBase64?.length > 100);
  assert.ok(prev.preview.diagnostics?.consoleWarnings?.some(w => w.includes('preview-warn')));
  assert.deepEqual(fs.readdirSync(path.join(root, '剪辑', '动效')), []);

  // 2) Audio profile extraction + window.__obAudio injection
  const wav = path.join(dir, 'pulse.wav');
  await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
    '-af', 'volume=enable=\'between(t,0,0.6)\':volume=0.02,volume=enable=\'between(t,0.7,1.4)\':volume=0.95',
    wav
  ]);
  const prof = await extractMotionAudioProfile(wav, { fps: 12, duration: 1.5 });
  assert.equal(prof.rms.length, 18);
  assert.ok(prof.rms[2] < 0.2 && prof.rms[12] > 0.7, `expected quiet->loud rms curve, got ${prof.rms[2]} vs ${prof.rms[12]}`);

  const imported = await edit(0, { op: 'import', sources: [wav] });
  const audioId = imported.assets[0].id;
  const audioFrame = await edit(imported.revision, {
    op: 'motion',
    action: 'frame',
    template: 'custom_html',
    audioAssetId: audioId,
    duration: 1.5,
    at: 1.0,
    aspectRatio: 'landscape',
    mode: 'preview',
    html: `<body style="margin:0;width:100vw;height:100vh"></body><script>
      window.__obRender = (t) => {
        const lvl = window.ob.audioLevel(t);
        const c = Math.round(lvl * 255);
        document.body.style.background = 'rgb(' + c + ',0,0)';
      };
    </script>`
  });
  assert.ok(audioFrame.motion?.frame?.path, JSON.stringify(audioFrame.error));
  const [ar] = await pixel(audioFrame.motion.frame.path);
  assert.ok(ar > 170, `expected bright red driven by loud audio at t=1.0, got R=${ar}`);

  // 3) Sub-frame motion blur renders valid MP4 at exact target fps
  const blurOut = path.join(dir, 'blur.mp4');
  const blurRes = await renderWebMotion({
    output: blurOut,
    spec: {
      template: 'custom_html',
      aspectRatio: 'landscape',
      mode: 'preview',
      duration: 1,
      fps: 12,
      concurrency: 2,
      motionBlur: { samples: 3, shutterAngle: 180 },
      html: `<body style="margin:0;background:#000;overflow:hidden"><div id="b" style="position:absolute;top:0;width:60px;height:100vh;background:#fff"></div></body>
      <script>
        window.__obPure = true;
        window.__obRender = (t) => {
          document.getElementById('b').style.left = Math.round(t * 500) + 'px';
        };
      </script>`
    }
  });
  assert.deepEqual(blurRes.motionBlur, { samples: 3, shutterAngle: 180 });
  const info = await probe(blurOut);
  assert.equal(info.video.width, 640);
  assert.ok(info.duration >= 0.85 && info.duration <= 1.2, `unexpected blur duration: ${info.duration}`);
});
