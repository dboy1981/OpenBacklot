import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { run, locate, probe } from '../packages/media/tools.js';
import {
  analyzeMotionOverlayContinuity,
  listMotionOverlays,
  planOverlayCompositeSteps,
  planMotionBatchUpdate
} from '../apps/service/edit-motion.js';
import { selectContactSheetTimes } from '../apps/service/edit-inspect.js';
import { pickAuditWindows, computeBgmBalance } from '../apps/service/edit-sound.js';

async function boot(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-edit-prod-tools-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => {
    await svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const token = svc.workspace.addHost('codex');
  const agent = async (name, args) => {
    const r = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await r.json();
    const text = body.result?.content?.[0]?.text;
    const parsed = text ? JSON.parse(text) : body;
    return { isError: Boolean(body.result?.isError), data: parsed, audio: body.result?.content?.find(c => c.type === 'audio') };
  };
  return { dir, svc, agent };
}

async function makeTalkVideo(file) {
  // 4.5s vertical video: speech tone 0.2-1.8s & 2.8-4.3s, quiet gap 1.8-2.8s
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x263238:s=360x640:r=24:d=4.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4.5',
    '-af', "volume='if(between(t,0.2,1.8)+between(t,2.8,4.3),0.18,0.001)':eval=frame",
    '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ar', '48000', '-ac', '2', file
  ]);
}

async function makeBgmAudio(file) {
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=220:duration=5,volume=-14dB',
    '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', file
  ]);
}

async function waitJobDone(agent, projectId, jobId) {
  for (let i = 0; i < 60; i++) {
    const { data } = await agent('compose_episode', {
      projectId, episode: 1, action: 'edit',
      cutPlan: { op: 'read', jobId, waitMs: 2000 }
    });
    if (data.job?.state && data.job.state !== 'running') return data;
  }
  throw new Error('job did not finish in time');
}

test('动效层连续性分析、防黑闪拼接规划与批量更新规划纯函数校验', () => {
  const ovs = [
    { id: '11111111-1111-4111-8111-111111111111', start: 0, end: 10, file: '剪辑/动效层/11111111-1111-4111-8111-111111111111.mov', spec: { template: 'custom_html', title: 'A', fps: 30, html: 'const stageH = H * 0.542;' } },
    { id: '33333333-3333-4333-8333-333333333333', start: 12, end: 20, file: '剪辑/动效层/33333333-3333-4333-8333-333333333333.mov', spec: { template: 'custom_html', title: 'C', fps: 24, html: 'const stageH = H * 0.542;' } },
    { id: '22222222-2222-4222-8222-222222222222', start: 10, end: 12, file: '剪辑/动效层/22222222-2222-4222-8222-222222222222.mov', spec: { template: 'custom_html', title: 'B', fps: 30, html: 'const stageH = H * 0.542;' } }
  ];

  const cont = analyzeMotionOverlayContinuity(ovs, 20, [{ keyframes: [{ t: 0, y: 0.22 }, { t: 1, y: 0.22 }] }]);
  assert.equal(cont.count, 3);
  assert.equal(cont.gaps.length, 0);
  assert.equal(cont.coveredRatio, 1);
  assert.ok(cont.warnings.some(w => w.code === 'FPS_BOUNDARY_MISMATCH' && w.at === 12));
  assert.ok(cont.seamPoints.includes(10));
  assert.ok(cont.seamPoints.includes(12));

  // Verify composite planner sorts by start and adds tail-clone bridge for seamless joins & end
  const steps = planOverlayCompositeSteps(ovs, 20);
  assert.deepEqual(steps.map(x => x.spec.title), ['A', 'B', 'C']);
  assert.equal(steps[0].padTailSec, 0.06);
  assert.equal(steps[0].enableEnd, 10.05);
  assert.equal(steps[1].padTailSec, 0.06);
  assert.equal(steps[1].enableEnd, 12.05);
  assert.equal(steps[2].padTailSec, 0.06);
  assert.equal(steps[2].enableEnd, 20);

  // Verify real gap does NOT get padded unnecessarily
  const withGap = [
    { id: '11111111-1111-4111-8111-111111111111', start: 0, end: 5, file: '剪辑/动效层/11111111-1111-4111-8111-111111111111.mov', spec: { title: 'A' } },
    { id: '22222222-2222-4222-8222-222222222222', start: 10, end: 15, file: '剪辑/动效层/22222222-2222-4222-8222-222222222222.mov', spec: { title: 'B' } }
  ];
  const gapSteps = planOverlayCompositeSteps(withGap, 20);
  assert.equal(gapSteps[0].padTailSec, 0);
  assert.equal(gapSteps[0].enableEnd, 5);
  assert.equal(gapSteps[1].padTailSec, 0);
  assert.equal(gapSteps[1].enableEnd, 15);
  const gapCont = analyzeMotionOverlayContinuity(withGap, 20, [{ keyframes: [{ t: 0, y: 0.22 }, { t: 1, y: 0.22 }] }]);
  assert.equal(gapCont.gaps.length, 2);
  assert.ok(gapCont.warnings.some(w => w.code === 'SHIFTED_CLIP_GAP'));

  // Verify listMotionOverlays strips large html unless requested
  const fakeState = { projectId: 'p1', revision: 7, plan: { clips: [], motionOverlays: ovs } };
  const list = listMotionOverlays(fakeState, { duration: 20 });
  assert.equal(list.total, 3);
  assert.equal(list.overlays[0].html, undefined);
  assert.ok(list.overlays[0].htmlLength > 10);
  const single = listMotionOverlays(fakeState, { id: ovs[0].id, includeHtml: true, duration: 20 });
  assert.equal(single.overlay.html, 'const stageH = H * 0.542;');

  // Verify planMotionBatchUpdate with replacements + shared patch
  const batchTasks = planMotionBatchUpdate(fakeState, {
    action: 'batch_update',
    placement: 'overlay',
    patch: { fps: 24 },
    replacements: [{ find: '0.542', replace: '0.460' }]
  });
  assert.equal(batchTasks.length, 3);
  assert.equal(batchTasks[0].spec.fps, 24);
  assert.equal(batchTasks[0].spec.html, 'const stageH = H * 0.460;');

  // No-match replacements should throw unless allowNoMatch is true
  assert.throws(() => planMotionBatchUpdate(fakeState, {
    action: 'batch_update',
    replacements: [{ find: 'NON_EXISTENT_TOKEN', replace: 'X' }]
  }), /未在任何目标动效层/);
});

test('联系表时间规划与混音平衡算法纯函数校验', () => {
  const ov = selectContactSheetTimes({ mode: 'overview', duration: 60, count: 6 });
  assert.equal(ov.times.length, 6);
  assert.equal(ov.times[0], 5);
  assert.equal(ov.times[5], 55);

  const seams = selectContactSheetTimes({
    mode: 'overlay_seams',
    duration: 30,
    seamSpread: 0.04,
    overlays: [
      { id: '11111111-1111-4111-8111-111111111111', start: 0, end: 12, spec: { fps: 30 } },
      { id: '22222222-2222-4222-8222-222222222222', start: 12, end: 30, spec: { fps: 24 } }
    ]
  });
  assert.ok(seams.times.includes(11.96));
  assert.ok(seams.times.includes(12));
  assert.ok(seams.times.includes(12.04));
  assert.ok(seams.continuity.warnings.some(w => w.code === 'FPS_BOUNDARY_MISMATCH'));

  const wins = pickAuditWindows([
    { start: 0.2, end: 1.8, text: '第一句' },
    { start: 2.8, end: 4.3, text: '第二句' }
  ], 4.5);
  assert.equal(wins.speechWindow.start, 0.2);
  assert.ok(wins.pauseWindow.start >= 1.8 && wins.pauseWindow.end <= 2.8);

  const quiet = computeBgmBalance({ speechLufs: -19, musicSourceLufs: -13.6, currentVolume: 0.14, ducking: 'speech' });
  assert.equal(quiet.status, 'bgm_too_quiet');
  assert.ok(quiet.suggestedVolume > 0.2 && quiet.suggestedVolume < 0.4);

  const balanced = computeBgmBalance({ speechLufs: -19, musicSourceLufs: -13.6, currentVolume: 0.26, ducking: 'speech' });
  assert.equal(balanced.status, 'balanced');
});

test('端到端验证 read(scope=overlays)、contact_sheet、mix_audit（方案预检 + 双版对比）', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const { dir, agent } = await boot(t);

  const talkFile = path.join(dir, 'talk.mp4');
  const bgmFile = path.join(dir, 'bgm.wav');
  const srtFile = path.join(dir, 'sub.srt');
  await makeTalkVideo(talkFile);
  await makeBgmAudio(bgmFile);
  fs.writeFileSync(srtFile, [
    '1',
    '00:00:00,200 --> 00:00:01,800',
    '这是第一句口播测试',
    '',
    '2',
    '00:00:02,800 --> 00:00:04,300',
    '这是第二句口播测试',
    ''
  ].join('\n'));

  const created = await agent('manage_project', { action: 'create', mode: 'edit', title: '工具验证片' });
  assert.equal(created.isError, false);
  const projectId = created.data.projectId;

  const imp = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit', revision: 0,
    cutPlan: { op: 'import', sources: [talkFile, bgmFile, srtFile] }
  });
  assert.equal(imp.isError, false);
  let rev = imp.data.revision;

  // 1. read(scope="overlays") on empty overlays returns structured continuity
  const ovEmpty = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit',
    cutPlan: { op: 'read', scope: 'overlays' }
  });
  assert.equal(ovEmpty.isError, false);
  assert.equal(ovEmpty.data.scope, 'overlays');
  assert.equal(ovEmpty.data.total, 0);
  assert.equal(ovEmpty.data.continuity.gaps.length, 1);

  // 2. mix_audit plan-level precheck before rendering
  const setLow = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit', revision: rev,
    cutPlan: { op: 'patch', changes: [{ op: 'settings', volume: 0.12, ducking: 'speech' }] }
  });
  assert.equal(setLow.isError, false);
  rev = setLow.data.revision;

  const planAudit = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit',
    cutPlan: { op: 'mix_audit' }
  });
  assert.equal(planAudit.isError, false);
  assert.equal(planAudit.data.mixAudit.mode, 'plan');
  assert.ok(Number.isFinite(planAudit.data.mixAudit.planBalance.speechLufs));
  assert.ok(Number.isFinite(planAudit.data.mixAudit.planBalance.musicSourceLufs));
  assert.equal(planAudit.data.mixAudit.planBalance.balance.recommendedVolumeRange.length, 2);

  // 3. Render output A (low BGM volume=0.12)
  const r1 = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit', revision: rev, mode: 'preview',
    cutPlan: { op: 'render' }
  });
  assert.equal(r1.isError, false);
  const done1 = await waitJobDone(agent, projectId, r1.data.job.id);
  const out1 = done1.outputs.find(o => o.revision === rev);
  assert.ok(out1?.id);

  // 4. Increase BGM volume to 0.36 and render output B
  const setHigh = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit', revision: rev,
    cutPlan: { op: 'patch', changes: [{ op: 'settings', volume: 0.36, ducking: 'speech' }] }
  });
  assert.equal(setHigh.isError, false);
  rev = setHigh.data.revision;

  const r2 = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit', revision: rev, mode: 'preview',
    cutPlan: { op: 'render' }
  });
  assert.equal(r2.isError, false);
  const done2 = await waitJobDone(agent, projectId, r2.data.job.id);
  const out2 = done2.outputs.find(o => o.revision === rev);
  assert.ok(out2?.id);

  // 5. mix_audit compare mode verifies pause BGM increased significantly (> +4 dB)
  const cmpAudit = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit',
    cutPlan: { op: 'mix_audit', id: out1.id, compareId: out2.id }
  });
  assert.equal(cmpAudit.isError, false);
  assert.equal(cmpAudit.data.mixAudit.mode, 'compare');
  assert.ok(cmpAudit.data.mixAudit.delta.pauseMeanDb > 4, `expected pauseMeanDb delta > 4dB, got ${cmpAudit.data.mixAudit.delta.pauseMeanDb}`);
  assert.ok(cmpAudit.data.mixAudit.compare.truePeakDbtp <= 0);

  // 6. contact_sheet overview + custom + cache hit
  const sheet1 = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit',
    cutPlan: { op: 'contact_sheet', mode: 'overview', count: 4, columns: 2, tileWidth: 200 }
  });
  assert.equal(sheet1.isError, false);
  assert.equal(sheet1.data.contactSheet.id, out2.id);
  assert.equal(sheet1.data.contactSheet.count, 4);
  assert.equal(sheet1.data.contactSheet.cached, false);
  assert.ok(fs.existsSync(sheet1.data.contactSheet.path));
  const probed = await probe(sheet1.data.contactSheet.path);
  assert.ok(probed.video.width >= 400);

  const sheetCached = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit',
    cutPlan: { op: 'contact_sheet', mode: 'overview', count: 4, columns: 2, tileWidth: 200 }
  });
  assert.equal(sheetCached.data.contactSheet.cached, true);

  const customSheet = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit',
    cutPlan: { op: 'contact_sheet', id: out2.id, times: [0.5, 2.0, 3.8], columns: 3, tileWidth: 180 }
  });
  assert.equal(customSheet.isError, false);
  assert.equal(customSheet.data.contactSheet.mode, 'custom');
  assert.equal(customSheet.data.contactSheet.count, 3);
  assert.ok(fs.existsSync(customSheet.data.contactSheet.path));
});

test('端到端验证 motion(batch_update) 后台批量改版与 overlay_seams 切点验收', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const { dir, agent } = await boot(t);

  const talkFile = path.join(dir, 'talk2.mp4');
  await makeTalkVideo(talkFile);

  const created = await agent('manage_project', { action: 'create', mode: 'edit', title: '动效批量验证' });
  const projectId = created.data.projectId;
  const imp = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit', revision: 0,
    cutPlan: { op: 'import', sources: [talkFile] }
  });
  let rev = imp.data.revision;

  const htmlA = '<!doctype html><html><body style="margin:0;background:transparent"><canvas id="c"></canvas><script>const c=document.getElementById("c"),x=c.getContext("2d");window.__obRender=(t,m)=>{c.width=m.width;c.height=m.height;x.clearRect(0,0,c.width,c.height);x.fillStyle="rgba(20,16,12,0.98)";x.fillRect(0,0,c.width,c.height*0.542);};</script></body></html>';
  const add1 = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit', revision: rev,
    cutPlan: {
      op: 'motion', action: 'add', placement: 'overlay', template: 'custom_html',
      title: '第一段', start: 0, end: 2.0, duration: 2.0, fps: 12, resolution: '720p', checkSheet: false, html: htmlA
    }
  });
  if (add1.isError && /Chrome|Chromium|headless/i.test(JSON.stringify(add1.data))) {
    return t.skip('缺少 Chrome/Chromium，跳过动效层渲染测试');
  }
  assert.equal(add1.isError, false);
  rev = add1.data.revision;

  const add2 = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit', revision: rev,
    cutPlan: {
      op: 'motion', action: 'add', placement: 'overlay', template: 'custom_html',
      title: '第二段', start: 2.0, end: 4.5, duration: 2.5, fps: 15, resolution: '720p', checkSheet: false, html: htmlA
    }
  });
  assert.equal(add2.isError, false);
  rev = add2.data.revision;

  // Read lightweight overlays list + continuity check (detects 12fps -> 15fps boundary)
  const listed = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit',
    cutPlan: { op: 'read', scope: 'overlays' }
  });
  assert.equal(listed.isError, false);
  assert.equal(listed.data.total, 2);
  assert.equal(listed.data.overlays[0].html, undefined);
  assert.ok(listed.data.continuity.warnings.some(w => w.code === 'FPS_BOUNDARY_MISMATCH'));

  // Batch update both overlays in one background job: replace 0.542 -> 0.460 and unify fps=12
  const batchRes = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit', revision: rev,
    cutPlan: {
      op: 'motion',
      action: 'batch_update',
      placement: 'overlay',
      patch: { fps: 12 },
      replacements: [{ find: '0.542', replace: '0.460' }]
    }
  });
  assert.equal(batchRes.isError, false);
  assert.ok(batchRes.data.job?.id);
  const batchDone = await waitJobDone(agent, projectId, batchRes.data.job.id);
  assert.equal(batchDone.job.state, 'done');
  assert.equal(batchDone.revision, rev + 1);
  rev = batchDone.revision;

  // Verify updated HTML & unified fps via read(scope="overlays", id, includeHtml=true)
  const afterList = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit',
    cutPlan: { op: 'read', scope: 'overlays' }
  });
  assert.equal(afterList.data.overlays.every(o => o.fps === 12), true);
  assert.equal(afterList.data.continuity.warnings.length, 0);

  const inspected = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit',
    cutPlan: { op: 'read', scope: 'overlays', id: afterList.data.overlays[0].id, includeHtml: true }
  });
  assert.ok(inspected.data.overlay.html.includes('0.460'));

  // Render preview and inspect overlay_seams contact sheet
  const ren = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit', revision: rev, mode: 'preview',
    cutPlan: { op: 'render' }
  });
  const renDone = await waitJobDone(agent, projectId, ren.data.job.id);
  const out = renDone.outputs.find(o => o.revision === rev);
  assert.ok(out?.id);

  const seamSheet = await agent('compose_episode', {
    projectId, episode: 1, action: 'edit',
    cutPlan: { op: 'contact_sheet', id: out.id, mode: 'overlay_seams', seamSpread: 0.04, tileWidth: 200 }
  });
  assert.equal(seamSheet.isError, false);
  assert.equal(seamSheet.data.contactSheet.mode, 'overlay_seams');
  assert.ok(seamSheet.data.contactSheet.times.includes(2));
  assert.ok(fs.existsSync(seamSheet.data.contactSheet.path));

  // A subsequent copy change must not bring the removed frames back.
  const edit = (revision, cutPlan) => agent('compose_episode', { projectId, episode: 1, action: 'edit', revision, cutPlan });
  const cut = await edit(rev, { op: 'speech_edit', cuts: [{start: .5, end: 1}], apply: true });
  assert.equal(cut.data.speechEdit.overlays[1].start, 1.5);
  const id = afterList.data.overlays[0].id;
  const updated = await edit(cut.data.revision, { op:'motion', action:'update', placement:'overlay', id, title:'校订' });
  assert.equal(updated.isError, false, JSON.stringify(updated.data.message));
  const check = await edit(updated.data.revision, { op:'read', scope:'overlays', id });
  assert.equal(check.data.overlay.end, 1.5);
  assert.deepEqual(check.data.overlay.sourceRanges, [{start:0,end:.5},{start:1,end:2}]);
});

test('口播精剪 MCP：原声联听、静音、删错字、批改字幕与撤销', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const { dir, agent } = await boot(t);
  const file = path.join(dir, 'talk.mp4'), sub = path.join(dir, 'transcript.srt');
  await makeTalkVideo(file);
  fs.writeFileSync(sub, '1\n00:00:00,000 --> 00:00:01,800\n第一句重复\n\n2\n00:00:01,800 --> 00:00:02,800\n口误\n\n3\n00:00:02,800 --> 00:00:04,300\n第三句\n');
  const projectId = (await agent('manage_project', { action: 'create', mode: 'edit', title: '原声试听' })).data.projectId;
  const edit = (revision, cutPlan) => agent('compose_episode', { projectId, episode: 1, action: 'edit', revision, cutPlan });
  const imp = await edit(0, { op: 'import', sources: [file, sub] });
  const rev = imp.data.revision, id = imp.data.assets[0].id;
  const sample = await edit(rev, { op: 'listen', id, ranges: [{start:1.3,end:3.3},{start:3.6,end:4}], tempo:.75, envelope: true, stepMs: 50 });
  assert.equal(sample.isError, false, JSON.stringify(sample.data));
  assert.equal(sample.audio?.mimeType, 'audio/wav');
  const wav = Buffer.from(sample.audio.data, 'base64');
  assert.equal(wav.toString('ascii',0,4), 'RIFF');
  assert.equal(wav.readUInt32LE(40), wav.length - 44);
  assert.equal(sample.data.audioBlock, undefined);
  assert.ok(sample.data.listening.parts[0].silences.some(s => s.start < 1.9 && s.end > 2.7));
  assert.ok(Array.isArray(sample.data.listening.parts[0].envelope) && sample.data.listening.parts[0].envelope.length >= 20);
  assert.ok(Number.isFinite(sample.data.listening.parts[0].noiseFloorDb));
  assert.ok(Math.abs(sample.data.listening.duration - 3.2) < .12);
  const seamRange = await edit(rev, { op: 'seam', id, start: 0.5, end: 2.5, width: 320 });
  assert.equal(seamRange.isError, false, JSON.stringify(seamRange.data));
  assert.ok(fs.existsSync(seamRange.data.seam.preview));
  const seamSplice = await edit(rev, { op: 'seam', id, ranges: [{start:0.2,end:1.5},{start:2.9,end:4.0}], width: 320 });
  assert.equal(seamSplice.isError, false, JSON.stringify(seamSplice.data));
  assert.deepEqual(seamSplice.data.seam.joins, [1.3]);
  assert.ok(fs.existsSync(seamSplice.data.seam.preview));
  assert.ok((await edit(rev, {op:'listen', id:'../talk.mp4', start:0, end:1})).isError);
  assert.ok((await edit(rev, {op:'listen', id, start:0, end:5})).isError);
  assert.ok((await edit(rev, {op:'listen', id, start:0, end:1, tempo:'.8,volume=0'})).isError);
  const spec = { op:'speech_edit', cuts:[{start:1.8,end:2.8},{start:.5,end:.7}],
    edits:[{line:1,text:'第一句'},{line:3,text:'下一句'}] };
  const dry = await edit(rev, spec);
  assert.equal(dry.isError, false, JSON.stringify(dry.data));
  assert.equal(dry.data.revision, rev);
  assert.deepEqual(dry.data.speechEdit.joins, [.5,1.6]);
  assert.deepEqual(dry.data.speechEdit.cues,[{start:0,end:1.6,text:'第一句'},{start:1.6,end:3.1,text:'下一句'}]);
  assert.ok((await edit(rev,{...spec,apply:true,edits:[{line:2,text:'已删'}]})).isError);
  assert.ok((await edit(rev,{...spec,apply:true,cuts:[{start:1,end:2},{start:1.5,end:2.5}]})).isError);
  assert.equal((await edit(rev,{op:'read'})).data.assets.length,2);
  const done=await edit(rev,{...spec,apply:true});
  assert.equal(done.data.revision,rev+1,JSON.stringify(done.data));
  assert.ok((await edit(rev,{...spec,apply:true})).isError);
  assert.deepEqual((await edit(rev+1,{op:'captions'})).data.cues,dry.data.speechEdit.cues);
  await edit(rev+1,{op:'undo'});
  assert.equal((await edit(rev+2,{op:'captions'})).data.total,3);
  await edit(rev+2,{op:'redo'});
  assert.deepEqual((await edit(rev+3,{op:'captions'})).data.cues,dry.data.speechEdit.cues);
});
