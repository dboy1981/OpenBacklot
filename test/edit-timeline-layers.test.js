import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { patchPlan, clipTimes } from '../apps/service/edit-timeline.js';
import { normalizeCallouts } from '../packages/media/caption-motion.js';
import { normalizeMotionOverlays } from '../apps/service/edit-motion.js';
import { normalizeSpeedCurve, sourceToOutputTime } from '../packages/media/speed-ramp.js';
import { startService } from '../apps/service/server.js';
import { run, locate } from '../packages/media/tools.js';

const OV_ID = '11111111-2222-3333-4444-555555555555';
const OV_FILE = `剪辑/动效层/${OV_ID}.mov`;

const validateMock = plan => {
  const next = structuredClone(plan);
  next.clips = next.clips.map(c => ({
    ...c,
    start: Number(c.start ?? 0),
    end: Number(c.end ?? 1),
    speed: Number(c.speed ?? 1),
    ...(c.speedCurve ? { speedCurve: normalizeSpeedCurve(c.speedCurve) } : {})
  }));
  if (next.callouts) next.callouts = normalizeCallouts(next.callouts);
  if (next.motionOverlays) next.motionOverlays = normalizeMotionOverlays(next.motionOverlays);
  return next;
};

const baseAssets = [
  { id: 'v1', kind: 'video', duration: 10 },
  { id: 'v2', kind: 'video', duration: 10 },
  { id: 'img1', kind: 'image', duration: 10 }
];

// clip 1 [0, 3], clip 2 [3, 7] (src 1..5), clip 3 [7, 9] (src 1..3)
const basePlan = () => ({
  clips: [
    { id: 'v1', start: 0, end: 3, speed: 1 },
    { id: 'v2', start: 1, end: 5, speed: 1 },
    { id: 'v1', start: 1, end: 3, speed: 1 }
  ],
  sfxCues: [
    { kind: 'whoosh', at: 1 },
    { kind: 'hit', at: 4.5 },
    { kind: 'pop', at: 7 },
    { kind: 'ding', at: 8 }
  ],
  callouts: [
    { start: 0.5, end: 2.5, kind: 'badge', title: '开场', anchor: 'top_right', theme: 'midnight' },
    { start: 3, end: 7, kind: 'badge', title: '全中段', anchor: 'top_right', theme: 'midnight' },
    { start: 2, end: 5, kind: 'badge', title: '跨前', anchor: 'top_right', theme: 'midnight' },
    { start: 5, end: 8.5, kind: 'badge', title: '跨后', anchor: 'top_right', theme: 'midnight' },
    { start: 7.2, end: 8.8, kind: 'badge', title: '尾段', anchor: 'top_right', theme: 'midnight' },
    { start: 0, end: 60, kind: 'badge', title: '全程角标', anchor: 'top_right', theme: 'midnight' }
  ],
  motionOverlays: [
    { id: OV_ID, start: 2, end: 8, file: OV_FILE, spec: { template: 'kinetic_title' } }
  ]
});

test('patchPlan：remove / insert / copy / move / cut 同步 sfxCues、callouts、motionOverlays（含 sourceRanges 与提醒）', () => {
  // 1) remove clip 2 [3, 7]: drops clip-2 sfx/callout, trims spanning callouts and motionOverlay with valid sourceRanges.
  const wRemove = [];
  const removed = patchPlan(basePlan(), [{ op: 'remove', clip: 2 }], validateMock, baseAssets, wRemove);
  assert.deepEqual(removed.sfxCues.map(q => [q.kind, q.at]), [['whoosh', 1], ['pop', 3], ['ding', 4]]);
  assert.deepEqual(removed.callouts.map(c => [c.title, c.start, c.end]), [
    ['开场', 0.5, 2.5],
    ['跨前', 2, 3],
    ['跨后', 3, 4.5],
    ['尾段', 3.2, 4.8],
    ['全程角标', 0, 60]
  ]);
  assert.equal(removed.motionOverlays.length, 1);
  assert.deepEqual([removed.motionOverlays[0].start, removed.motionOverlays[0].end], [2, 4]);
  assert.deepEqual(removed.motionOverlays[0].sourceRanges, [{ start: 0, end: 1 }, { start: 5, end: 6 }]);
  assert.ok(wRemove.some(w => /第 2 段已删除.*hit @ 4\.5s/.test(w)), wRemove.join('\n'));
  assert.ok(wRemove.some(w => /第 2 段已删除.*全中段/.test(w)), wRemove.join('\n'));
  assert.ok(wRemove.some(w => /跨段弹卡已截短.*跨前.*跨后/.test(w)), wRemove.join('\n'));

  // 2) insert at start & copy clip 2: later layers shift intact, full-video callout stays 60.
  const inserted = patchPlan(basePlan(), [
    { op: 'insert', id: 'v1', to: 1, start: 0, end: 2, speed: 1 }
  ], validateMock, baseAssets);
  assert.deepEqual(inserted.sfxCues.map(q => q.at), [3, 6.5, 9, 10]);
  assert.deepEqual(inserted.callouts.find(c => c.title === '全中段'), {
    ...basePlan().callouts[1], start: 5, end: 9
  });
  assert.equal(inserted.callouts.find(c => c.title === '全程角标').end, 60);
  assert.deepEqual([inserted.motionOverlays[0].start, inserted.motionOverlays[0].end], [4, 10]);

  const copied = patchPlan(inserted, [{ op: 'copy', clip: 2 }], validateMock, baseAssets);
  assert.deepEqual(copied.sfxCues.map(q => q.at), [3, 9.5, 12, 13]);

  // 3) move clip 2 to position 1: boundary-ending callout moves cleanly with clip 2; reordered callout warns.
  const wMove = [];
  const moved = patchPlan({
    clips: basePlan().clips,
    sfxCues: basePlan().sfxCues,
    callouts: [basePlan().callouts[1], basePlan().callouts[2]]
  }, [{ op: 'move', clip: 2, to: 1 }], validateMock, baseAssets, wMove);
  assert.deepEqual(moved.sfxCues.map(q => [q.kind, q.at]), [['whoosh', 5], ['hit', 1.5], ['pop', 7], ['ding', 8]]);
  assert.deepEqual(moved.callouts.map(c => [c.title, c.start, c.end]), [['全中段', 0, 4], ['跨前', 6, 9]]);
  assert.ok(wMove.some(w => /跨片段弹卡.*跨前/.test(w)), wMove.join('\n'));

  // 4) cut [4, 5]: drops sfx inside, shifts later sfx, trims motionOverlay & keeps valid sourceRanges.
  const wCut = [];
  const cut = patchPlan(basePlan(), [{ op: 'cut', start: 4, end: 5 }], validateMock, baseAssets, wCut);
  assert.deepEqual(cut.sfxCues.map(q => [q.kind, q.at]), [['whoosh', 1], ['pop', 6], ['ding', 7]]);
  assert.deepEqual([cut.motionOverlays[0].start, cut.motionOverlays[0].end], [2, 7]);
  assert.deepEqual(cut.motionOverlays[0].sourceRanges, [{ start: 0, end: 2 }, { start: 3, end: 6 }]);
  assert.ok(wCut.some(w => /裁切 4–5s.*hit @ 4\.5s/.test(w)), wCut.join('\n'));
});

test('patchPlan：set（变速、曲线变速、叠化、裁剪）、set_all 与 retime（含图片时长缩放与锁定段）精确同步', () => {
  // 1) set speed + dissolve + head/tail trim
  const p0 = {
    clips: [
      { id: 'v1', start: 0, end: 3, speed: 1 },
      { id: 'v2', start: 1, end: 5, speed: 1 },
      { id: 'v1', start: 1, end: 3, speed: 1 }
    ],
    sfxCues: [
      { kind: 'whoosh', at: 3 },
      { kind: 'hit', at: 3.5 },
      { kind: 'boom', at: 5 },
      { kind: 'pop', at: 6.5 },
      { kind: 'ding', at: 8 }
    ],
    callouts: [
      { start: 5.5, end: 6.5, kind: 'badge', title: '尾字', anchor: 'top_right', theme: 'midnight' },
      { start: 4, end: 6, kind: 'badge', title: '跨裁', anchor: 'top_right', theme: 'midnight' }
    ]
  };
  const sped = patchPlan(p0, [{ op: 'set', clip: 2, speed: 2 }], validateMock, baseAssets);
  assert.deepEqual(sped.sfxCues.map(q => q.at), [3, 3.25, 4, 4.75, 6]);
  assert.deepEqual(sped.callouts.map(c => [c.start, c.end]), [[4.25, 4.75], [3.5, 4.5]]);

  const dissolved = patchPlan(sped, [{ op: 'set', clip: 2, transitionIn: { type: 'dissolve', duration: 0.5 } }], validateMock, baseAssets);
  assert.deepEqual(dissolved.sfxCues.map(q => q.at), [2.5, 2.75, 3.5, 4.25, 5.5]);

  const wTrim = [];
  const trimmed = patchPlan(dissolved, [{ op: 'set', clip: 2, start: 2, end: 3.5 }], validateMock, baseAssets, wTrim);
  const times = clipTimes(trimmed.clips);
  const c2Start = times[1].from;
  assert.deepEqual(trimmed.sfxCues.map(q => [q.kind, q.at]), [
    ['whoosh', c2Start],
    ['boom', Number((c2Start + 0.5).toFixed(3))],
    ['ding', Number((times[2].from + 1).toFixed(3))]
  ]);
  assert.deepEqual(trimmed.callouts.map(c => [c.title, c.start, c.end]), [
    ['跨裁', c2Start, times[1].to]
  ]);
  assert.ok(wTrim.some(w => /第 2 段裁剪后.*音效.*hit.*pop/.test(w)), wTrim.join('\n'));
  assert.ok(wTrim.some(w => /第 2 段裁剪后.*弹卡.*尾字/.test(w)), wTrim.join('\n'));

  // 2) set speedCurve maps to exact curve output time
  const curve = normalizeSpeedCurve('montage');
  const ramped = patchPlan({
    clips: [{ id: 'v1', start: 0, end: 2, speed: 1 }, { id: 'v2', start: 0, end: 4, speed: 1 }],
    sfxCues: [{ kind: 'hit', at: 4 }]
  }, [{ op: 'set', clip: 2, speedCurve: 'montage' }], validateMock, baseAssets);
  assert.ok(Math.abs(ramped.sfxCues[0].at - (2 + sourceToOutputTime(curve, 4, 2))) < 0.002);

  // 3) retime respects locked clip and scales both video speed and image clip proportionally
  const retimed = patchPlan({
    clips: [
      { id: 'v1', start: 0, end: 3, speed: 1, locked: true },
      { id: 'v2', start: 1, end: 5, speed: 1 },
      { id: 'img1', start: 0, end: 2, speed: 1 }
    ],
    sfxCues: [{ kind: 'whoosh', at: 1 }, { kind: 'hit', at: 5 }, { kind: 'ding', at: 8 }],
    callouts: [{ start: 4, end: 6, kind: 'badge', title: '中段', anchor: 'top_right', theme: 'midnight' }]
  }, [{ op: 'retime', factor: 2 }], validateMock, baseAssets);
  assert.deepEqual(retimed.sfxCues.map(q => q.at), [1, 4, 5.5]);
  assert.deepEqual(retimed.callouts.map(c => [c.start, c.end]), [[3.5, 4.5]]);

  // 4) set_all speed back to 1 restores video clip 2 positions
  const restored = patchPlan(retimed, [{ op: 'set_all', kind: 'video', speed: 1 }], validateMock, baseAssets);
  assert.deepEqual(restored.sfxCues.map(q => q.at), [1, 5, 7.5]);
  assert.deepEqual(restored.callouts.map(c => [c.start, c.end]), [[4, 6]]);
});

test('MCP compose_episode(action="edit", op="patch")：删除片段后同步音效弹卡并在精简回执中返回 warnings', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-edit-layers-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('codex');
  const agent = async (name, args) => {
    const r = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    return JSON.parse((await r.json()).result.content[0].text);
  };
  const aPath = path.join(dir, 'a.mp4');
  const bPath = path.join(dir, 'b.mp4');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:d=3', '-an', aPath]);
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:d=4', '-an', bPath]);

  const p = await agent('manage_project', { action: 'create', mode: 'edit', path: path.join(dir, 'proj'), title: '层同步测试', prompt: '测试' });
  const edit = (op, revision, params = {}) => agent('compose_episode', { action: 'edit', episode: 1, projectId: p.projectId, revision, cutPlan: { op, ...params } });
  const imp = await edit('import', 0, { sources: [aPath, bPath] });
  const [aId, bId] = imp.assets.map(a => a.id);

  // Set 3 clips [0..3], [3..7], [7..9] + sfxCues + callouts
  const saved = await edit('save', imp.revision, {
    plan: {
      clips: [
        { id: aId, start: 0, end: 3, speed: 1 },
        { id: bId, start: 0, end: 4, speed: 1 },
        { id: aId, start: 0, end: 2, speed: 1 }
      ],
      sfxCues: [{ kind: 'hit', at: 5 }, { kind: 'ding', at: 8 }],
      callouts: [
        { start: 3.5, end: 6, kind: 'badge', title: '删掉的卡', anchor: 'top_right', theme: 'midnight' },
        { start: 7.5, end: 8.5, kind: 'badge', title: '尾卡', anchor: 'top_right', theme: 'midnight' }
      ]
    }
  });

  const patched = await edit('patch', saved.revision, { changes: [{ op: 'remove', clip: 2 }] });
  assert.ok(Array.isArray(patched.warnings) && patched.warnings.length >= 2, JSON.stringify(patched));
  assert.ok(patched.warnings.some(w => /hit @ 5s/.test(w)));
  assert.ok(patched.warnings.some(w => /删掉的卡/.test(w)));

  const full = await edit('read', undefined, {});
  assert.deepEqual(full.plan.sfxCues.map(q => [q.kind, q.at]), [['ding', 4]]);
  assert.deepEqual(full.plan.callouts.map(c => [c.title, c.start, c.end]), [['尾卡', 3.5, 4.5]]);
});
