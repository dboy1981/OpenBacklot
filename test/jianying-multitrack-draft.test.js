import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { exportNlePackage, buildJianyingDraftZip } from '../packages/media/nle-export.js';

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

test('OB 剪映多轨草稿包：draft_info/draft_content 同步、透明叠加层、富文本字幕、全引用闭合与自包含 Resources', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-jy-multi-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const v1 = path.join(dir, 's01.mp4');
  const v2 = path.join(dir, 's02.mp4');
  const ovMov = path.join(dir, 'overlay_alpha.mov');
  const voice = path.join(dir, 'v01.wav');
  const sfx1 = path.join(dir, 'sfx1.wav');
  const sfx2 = path.join(dir, 'sfx2.wav');
  const bgm = path.join(dir, 'bgm.m4a');
  for (const f of [v1, v2, ovMov, voice, sfx1, sfx2, bgm]) fs.writeFileSync(f, `stub:${path.basename(f)}`);

  const pkg = exportNlePackage({
    projectTitle: '测试短剧',
    episode: 2,
    mode: 'final',
    formatName: 'jianying',
    format: { width: 1080, height: 1920, fps: 24 },
    copyMedia: true,
    items: [
      {
        seq: 1,
        id: 's01',
        duration: 2.0,
        sourceStart: 0.2,
        speed: 1,
        sourceFile: v1,
        sourceKind: 'video',
        sourceDuration: 4,
        width: 1080,
        height: 1920,
        hasAudio: true,
        voiceFile: voice,
        voiceDuration: 1.8,
        audioLead: 0,
        overlays: [{ absSrc: ovMov, still: false, width: 1080, height: 1920, duration: 1.2, start: 0.2, end: 1.6 }],
        alignedCues: [{ start: 0.1, end: 1.6, text: '第一镜测试台词。' }]
      },
      {
        seq: 2,
        id: 's02',
        duration: 1.8,
        sourceStart: 0,
        speed: 1,
        sourceFile: v2,
        sourceKind: 'video',
        sourceDuration: 3,
        width: 1080,
        height: 1920,
        hasAudio: true,
        transitionIn: { type: 'dissolve', duration: 0.3 },
        line: '第二镜测试台词！'
      }
    ],
    sfxTracks: [
      { file: sfx1, at: 0.8, duration: 0.7, volume: 0.7, label: 'whoosh' },
      { file: sfx2, at: 1.0, duration: 0.6, volume: 0.8, label: 'impact' }
    ],
    bgmTracks: [{ file: bgm, start: 0, end: 3.8, volume: 0.14, fadeIn: 0.4, fadeOut: 0.6 }],
    texts: [{ text: '片名花字', style: 'huazi', color: '#ffe14d', start: 0.1, end: 1.2 }],
    cutPlan: { version: 1, summary: { shots: 2 } }
  });

  assert.equal(pkg.format, 'jianying');
  assert.equal(pkg.ext, 'zip');
  const entries = readZipEntries(pkg.bytes);
  const byName = new Map(entries.map(e => [e.name, e.data]));

  assert.ok(byName.has('draft_info.json'));
  assert.ok(byName.has('draft_content.json'));
  assert.ok(byName.has('draft_meta_info.json'));
  assert.ok(byName.has('draft_virtual_store.json'));
  assert.ok(byName.has('subtitles.srt'));
  assert.ok(byName.has('cut_plan.json'));
  assert.equal(byName.get('draft_info.json').toString('utf8'), byName.get('draft_content.json').toString('utf8'));

  const draft = JSON.parse(byName.get('draft_info.json').toString('utf8'));
  const meta = JSON.parse(byName.get('draft_meta_info.json').toString('utf8'));
  assert.equal(meta.draft_id, draft.id);
  assert.equal(draft.canvas_config.ratio, '9:16');
  assert.equal(draft.materials.transitions.length, 1);

  // Transparent motion overlay must be on an editable PiP video track with render_index >= 11000
  const ovMat = draft.materials.videos.find(v => v.material_name === 'overlay_alpha.mov');
  assert.ok(ovMat && ovMat.type === 'video');
  const videoTracks = draft.tracks.filter(tr => tr.type === 'video');
  assert.equal(videoTracks.length, 2);
  assert.ok(videoTracks[1].segments[0].render_index >= 11000);

  // Subtitles & texts must be valid Jianying rich-text JSON
  const subMats = draft.materials.texts.filter(m => m.type === 'subtitle');
  assert.equal(subMats.length, 2);
  assert.equal(JSON.parse(subMats[0].content).text, '第一镜测试台词。');

  // Self-contained Resources/ packed inside ZIP and referenced by draftpath placeholder
  const resourceEntries = entries.filter(e => e.name.startsWith('Resources/'));
  assert.equal(resourceEntries.length, 7);
  for (const m of [...draft.materials.videos, ...draft.materials.audios]) {
    assert.match(m.path, new RegExp(`^##_draftpath_placeholder_${draft.id}_##/Resources/`));
    const rel = m.path.split(`##_draftpath_placeholder_${draft.id}_##/`)[1];
    assert.ok(byName.has(rel), `ZIP missing copied resource ${rel}`);
  }

  // Reference closure & non-overlap verification across all tracks
  const allIds = new Set();
  for (const arr of Object.values(draft.materials)) {
    if (Array.isArray(arr)) for (const x of arr) if (x?.id) allIds.add(x.id);
  }
  for (const tr of draft.tracks) {
    let prevEnd = -1;
    for (const seg of tr.segments) {
      assert.ok(allIds.has(seg.material_id));
      for (const ref of seg.extra_material_refs || []) assert.ok(allIds.has(ref));
      assert.ok(seg.target_timerange.start >= prevEnd);
      prevEnd = seg.target_timerange.start + seg.target_timerange.duration;
    }
  }
});

test('OB buildJianyingDraftZip(copyMedia: false)：默认轻量模式不打包媒体文件', () => {
  const bytes = buildJianyingDraftZip({
    projectTitle: '轻量模式',
    episode: 1,
    format: { width: 1280, height: 720, fps: 24 },
    items: [{ seq: 1, id: 's01', duration: 2, sourceFile: '/nonexistent/a.mp4', sourceKind: 'video', line: '测试' }]
  });
  const entries = readZipEntries(bytes);
  assert.equal(entries.filter(e => e.name.startsWith('Resources/')).length, 0);
  const draft = JSON.parse(entries.find(e => e.name === 'draft_info.json').data.toString('utf8'));
  assert.equal(draft.canvas_config.ratio, '16:9');
});
