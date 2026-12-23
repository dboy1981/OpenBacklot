import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { run, locate } from '../packages/media/tools.js';
import {
  stageAspectRatio,
  defaultPictureRect,
  calloutAnchorBox,
  captionPositionBox,
  collectStageLayers,
  hitTestStageLayer,
  nearestAnchor,
  nearestCaptionPosition,
  layerQuickChips,
  assetUsageSummary,
  annotateDuplicateAssets,
  filterAssets,
  assetAddActions,
  applyChromaKeyRgba
} from '../apps/workbench/stage-layer-model.js';

async function boot(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-stage-layers-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => {
    await svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const token = svc.workspace.addHost('codex');
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const agent = async (name, args) => {
    const r = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await r.json();
    return JSON.parse(body.result.content[0].text);
  };
  const web = async (urlPath, body) => {
    const r = await fetch(svc.url + '/api' + urlPath, {
      method: body !== undefined ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  return { dir, svc, agent, web };
}

test('5 层舞台模型：分层排序、命中检测、隐藏跳过、吸附与语义快捷标签', () => {
  const assets = [
    { id: 'v1', kind: 'video', name: '主画面.mp4', width: 1920, height: 1080, duration: 10 },
    { id: 'p1', kind: 'image', name: '产品图.png', width: 800, height: 800 },
    { id: 'l1', kind: 'image', name: '贴纸.png', width: 400, height: 400 }
  ];
  const plan = {
    ratio: '16:9',
    subtitle: 's1',
    captionStyle: { preset: 'neon_highlight', position: 'bottom' },
    clips: [{ id: 'v1', start: 0, end: 8, speed: 1, volume: 1, fit: 'crop', focusX: 0.4, focusY: 0.5, picture: 'p1' }],
    layers: [{ id: 'ov-1', assetId: 'l1', start: 0, end: 6, x: 0.25, y: 0.3, scale: 0.2, zIndex: 1 }],
    motionOverlays: [{ id: 'mo-1', start: 1, end: 5, file: '剪辑/动效层/11111111-1111-1111-1111-111111111111.webm', spec: { title: '来电浮窗' } }],
    callouts: [{ id: 'c1', start: 1, end: 5, kind: 'badge', title: '核心卖点', anchor: 'top_right', theme: 'midnight' }]
  };
  const cues = [{ start: 1.5, end: 4, text: '欢迎来到开放片场' }];
  const row = { index: 0, from: 0, to: 8, clip: plan.clips[0], asset: assets[0] };

  assert.equal(stageAspectRatio(plan, assets), 16 / 9);
  const defPic = defaultPictureRect(assets[1], 16 / 9);
  assert.ok(defPic.x > 0.7 && defPic.y === 0.06);

  const layers = collectStageLayers({ plan, assets, row, time: 2.5, cues });
  assert.deepEqual(layers.map(l => l.kind), ['clip', 'picture', 'layer', 'motion', 'callout', 'caption']);

  // Topmost hit at caption area returns caption
  const capBox = captionPositionBox('bottom');
  const capHit = hitTestStageLayer(layers, capBox.x + 0.1, capBox.y + 0.05);
  assert.equal(capHit?.kind, 'caption');

  // Hiding caption lets lower layer win
  const hiddenLayers = collectStageLayers({ plan, assets, row, time: 2.5, cues, hiddenKinds: ['caption'] });
  const afterHide = hitTestStageLayer(hiddenLayers, capBox.x + 0.1, capBox.y + 0.05);
  assert.notEqual(afterHide?.kind, 'caption');

  // Callout area hits callout above picture
  const calloutBox = calloutAnchorBox(plan.callouts[0], 16 / 9);
  const calloutHit = hitTestStageLayer(layers, calloutBox.x + 0.05, calloutBox.y + 0.04);
  assert.equal(calloutHit?.kind, 'callout');

  // Anchor & caption snapping
  assert.equal(nearestAnchor(0.15, 0.15), 'top_left');
  assert.equal(nearestAnchor(0.85, 0.15), 'top_right');
  assert.equal(nearestAnchor(0.5, 0.45), 'center_card');
  assert.equal(nearestAnchor(0.5, 0.8), 'lower_third');
  assert.equal(nearestCaptionPosition(0.45), 'center');
  assert.equal(nearestCaptionPosition(0.7), 'lower_third');
  assert.equal(nearestCaptionPosition(0.9), 'bottom');

  // Contextual prompt chips differ by layer kind
  assert.ok(layerQuickChips({ kind: 'caption' }).some(s => s.includes('字幕')));
  assert.ok(layerQuickChips({ kind: 'picture' }).some(s => s.includes('配图')));
  assert.ok(layerQuickChips({ kind: 'callout' }).some(s => s.includes('弹卡')));
  assert.ok(layerQuickChips({ kind: 'backdrop' }).some(s => s.includes('背景')));

  // L0 backdrop layer + assetUsageSummary + BT.601 chroma-key pixel test
  const keyPlan = {
    ratio: '16:9',
    clips: [
      { id: 'v1', start: 0, end: 5, speed: 1, volume: 1, fx: { key: { color: 'green', background: 'bg1' } } },
      { id: 'v1', start: 5, end: 10, speed: 1, volume: 1, fx: { key: { color: 'green', background: 'bg2' } } }
    ]
  };
  const keyAssets = [
    ...assets,
    { id: 'bg1', kind: 'video', name: 'bg-fireworks.webm', width: 1280, height: 720, duration: 24 },
    { id: 'bg2', kind: 'video', name: 'bg-sunset.webm', width: 1920, height: 1080, duration: 30 },
    { id: 'unused', kind: 'video', name: 'unused.webm', width: 1280, height: 720, duration: 10 }
  ];
  const keyLayers = collectStageLayers({
    plan: keyPlan, assets: keyAssets,
    row: { index: 0, from: 0, to: 5, clip: keyPlan.clips[0], asset: keyAssets[0] },
    time: 1
  });
  assert.equal(keyLayers[0].kind, 'backdrop');
  assert.equal(keyLayers[0].level, 0);
  assert.match(keyLayers[0].label, /bg-fireworks\.webm/);

  assert.deepEqual(assetUsageSummary(keyPlan, 'v1'), { used: true, badges: ['主画面 · 第 1/2 段'] });
  assert.deepEqual(assetUsageSummary(keyPlan, 'bg1'), { used: true, badges: ['抠像背景 · 第 1 段'] });
  assert.deepEqual(assetUsageSummary(keyPlan, 'bg2'), { used: true, badges: ['抠像背景 · 第 2 段'] });
  assert.deepEqual(assetUsageSummary(keyPlan, 'unused'), { used: false, badges: [] });

  // Pure green pixel becomes transparent, warm skin-tone pixel stays opaque
  const rgba = new Uint8ClampedArray([
    0, 210, 0, 255,     // green screen
    220, 150, 120, 255  // foreground subject
  ]);
  applyChromaKeyRgba(rgba, { color: 'green', similarity: 0.16, blend: 0.06, despill: true });
  assert.equal(rgba[3], 0);
  assert.equal(rgba[7], 255);

  // Contextual asset "+" merge actions
  assert.deepEqual(
    assetAddActions({ asset: keyAssets[3], plan: { clips: [] }, layout: { rows: [] }, active: 0 }).map(a => a.kind),
    ['insert_end']
  );
  const bgActions = assetAddActions({
    asset: keyAssets[4], // bg-sunset.webm
    plan: keyPlan,
    layout: { rows: [{ from: 0, to: 5, asset: keyAssets[0] }, { from: 5, to: 10, asset: keyAssets[0] }] },
    active: 0
  });
  assert.equal(bgActions[0].kind, 'set_key_bg');
  assert.equal(bgActions[0].primary, true);
  assert.ok(bgActions.some(a => a.kind === 'add_layer' && a.start === 0 && a.end === 5));
  assert.ok(bgActions.some(a => a.kind === 'insert_after' && a.to === 2));

  const picActions = assetAddActions({
    asset: keyAssets[1], // image
    plan: { clips: [{ id: 'v1', start: 0, end: 5, speed: 1, volume: 1 }] },
    layout: { rows: [{ from: 0, to: 5, asset: keyAssets[0] }] },
    active: 0
  });
  assert.ok(picActions.some(a => a.kind === 'set_picture'));
});

test('自定义配图位置 pictureRect 校验与真实 FFmpeg 合成、webMotion 原位替换、图层批注与直发 Agent', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const { dir, svc, agent, web } = await boot(t);

  // Verify static serving for workbench stage & real-time preview modules
  for (const route of ['/stage-layer-model.js', '/stage-layers.js', '/stage-preview-fx.js', '/keyframes.js', '/speed-ramp.js']) {
    const r = await fetch(svc.url + route);
    assert.equal(r.status, 200, `${route} should be served`);
    assert.ok((await r.text()).length > 200);
  }

  const srcDir = path.join(dir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  const bgVideo = path.join(srcDir, 'bg.mp4');
  const redPic = path.join(srcDir, 'red.png');
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x102040:s=320x180:r=24:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2,volume=-18dB',
    '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ar', '48000', '-ac', '2', bgVideo
  ]);
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0xff2222:s=160x90:d=1',
    '-frames:v', '1', redPic
  ]);

  const created = await agent('manage_project', {
    action: 'create', mode: 'edit', title: '分层舞台测试', path: path.join(dir, 'proj')
  });
  const pid = created.projectId;
  let st = await agent('compose_episode', {
    projectId: pid, action: 'edit', revision: 0,
    cutPlan: { op: 'import', sources: [bgVideo, redPic] }
  });
  const picAsset = st.assets.find(a => a.kind === 'image');
  assert.ok(picAsset);

  // Remove standalone still clip 2 and attach redPic as custom bottom-left pictureRect on clip 1
  const customRect = { x: 0.05, y: 0.55, w: 0.35, h: 0.35 };
  const setRes = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: {
      op: 'patch',
      changes: [
        { op: 'remove', clip: 2 },
        { op: 'set', clip: 1, picture: picAsset.id, pictureRect: customRect }
      ]
    }
  });
  assert.equal(setRes.status, 200, JSON.stringify(setRes.data));
  assert.deepEqual(setRes.data.plan.clips[0].pictureRect, customRect);
  st = setRes.data;

  // Out-of-bounds pictureRect must be rejected
  const badRect = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'patch', changes: [{ op: 'set', clip: 1, pictureRect: { x: 0.8, y: 0.8, w: 0.5, h: 0.5 } }] }
  });
  assert.equal(badRect.status, 400);

  // Render preview and verify the red picture overlay actually landed in the bottom-left quadrant
  const renderRes = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    mode: 'preview',
    cutPlan: { op: 'render' }
  });
  assert.equal(renderRes.status, 200);
  const jobId = renderRes.data.job?.id;
  assert.ok(jobId);
  let done = null;
  for (let i = 0; i < 40; i++) {
    const poll = await agent('compose_episode', {
      projectId: pid, action: 'edit', cutPlan: { op: 'read', jobId, waitMs: 500 }
    });
    if (poll.job?.state === 'done') { done = poll; break; }
    if (poll.job?.state === 'failed') assert.fail(poll.job.error || 'render failed');
  }
  assert.ok(done?.outputs?.length);
  const outMp4 = path.join(dir, 'proj', done.outputs[0].file);
  assert.ok(fs.existsSync(outMp4));

  // Sample average RGB in bottom-left (where red pic is placed) vs top-right (blue bg)
  const sampleRgb = async cropExpr => {
    const raw = await run('ffmpeg', [
      '-v', 'error', '-ss', '0.5', '-i', outMp4,
      '-frames:v', '1', '-vf', `${cropExpr},scale=1:1,format=rgb24`,
      '-f', 'rawvideo', '-'
    ], { encoding: 'buffer' });
    return [raw.stdout[0], raw.stdout[1], raw.stdout[2]];
  };
  const bl = await sampleRgb('crop=iw*0.2:ih*0.2:iw*0.1:ih*0.62');
  const tr = await sampleRgb('crop=iw*0.2:ih*0.2:iw*0.7:ih*0.1');
  assert.ok(bl[0] > 180 && bl[0] > bl[2] + 80, `bottom-left should be red picture, got rgb=${bl}`);
  assert.ok(tr[2] > tr[0], `top-right should stay blue background, got rgb=${tr}`);

  // Add HTML motion clip and replace its title in-place via replaceClip
  const wm1 = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'webMotion', template: 'title_card', theme: 'midnight', title: '旧标题', duration: 1, engine: 'builtin', insert: true }
  });
  assert.equal(wm1.status, 200);
  assert.equal(wm1.data.plan.clips.length, 2);
  st = wm1.data;

  const wm2 = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'webMotion', template: 'title_card', theme: 'midnight', title: '新标题', subtitle: '副标题', duration: 1, engine: 'builtin', replaceClip: 2 }
  });
  assert.equal(wm2.status, 200);
  assert.equal(wm2.data.plan.clips.length, 2);
  assert.equal(wm2.data.created.webMotion.title, '新标题');
  assert.equal(wm2.data.plan.clips[1].id, wm2.data.created.id);
  st = wm2.data;

  // Semantic layer note + editBrief exposure + director-note direct dispatch (fallback when no Cindy runner)
  const noteRes = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: {
      op: 'note', action: 'add', clip: 1, time: 0.8, sourceTime: 0.8,
      box: customRect,
      layer: { kind: 'picture', id: picAsset.id, label: '配图 · red.png' },
      text: '把这张产品图再往左移一点'
    }
  });
  assert.equal(noteRes.status, 200);
  assert.equal(noteRes.data.note.layer.kind, 'picture');
  assert.equal(noteRes.data.note.layer.label, '配图 · red.png');

  const brief = await agent('compose_episode', {
    projectId: pid, action: 'edit', cutPlan: { op: 'read', brief: true }
  });
  assert.equal(brief.openNoteCount, 1);
  assert.equal(brief.openNotes[0].layer.label, '配图 · red.png');

  const disp = await web(`/projects/${pid}/director-note`, {
    note: noteRes.data.note.text,
    clip: 1,
    time: 0.8,
    box: customRect,
    layer: noteRes.data.note.layer,
    noteId: noteRes.data.note.id
  });
  assert.equal(disp.status, 200);
  assert.equal(disp.data.mode, 'edit');
  assert.equal(disp.data.dispatched, false);
  assert.match(disp.data.fallbackCopyText, /配图 · red\.png/);
  assert.match(disp.data.fallbackCopyText, /把这张产品图再往左移一点/);
  assert.match(disp.data.fallbackCopyText, new RegExp(noteRes.data.note.id));
});

test('同名素材版本标注、旁白/配色占用识别、按时间线与自然文件名排序及状态筛选', () => {
  const assets = [
    { id: 'bgm', kind: 'audio', name: 'score.wav' },
    { id: 'a1', kind: 'video', name: '06-时间线.mp4' },
    { id: 'c3', kind: 'video', name: '08-开放片场.mp4' },
    { id: 'a2', kind: 'video', name: '06-时间线.mp4' },
    { id: 'c1', kind: 'video', name: '01-打板.mp4' },
    { id: 'u10', kind: 'video', name: '10-备选.mp4' },
    { id: 'u2', kind: 'video', name: '2-备选.mp4' },
    { id: 'vo', kind: 'audio', name: '旁白.wav' },
    { id: 'vosrt', kind: 'subtitle', name: '旁白.srt' },
    { id: 'lyr', kind: 'audio', name: 'song.wav' },
    { id: 'ref', kind: 'image', name: 'color-ref.png' }
  ];
  const plan = {
    music: 'bgm',
    clips: [
      { id: 'c1', start: 0, end: 4, speed: 1, volume: 1 },
      { id: 'a2', start: 0, end: 5, speed: 1, volume: 1, fx: { match: 'ref' } },
      { id: 'c3', start: 0, end: 4, speed: 1, volume: 1 }
    ],
    narration: { assetId: 'vo', subtitleId: 'vosrt', enabled: true, volume: 1, duckDb: 8, cues: [] }
  };
  const lyrics = [{ id: 't1', audio: 'lyr' }];

  const dup = annotateDuplicateAssets(assets);
  assert.deepEqual(dup.get('a1'), { versionIndex: 1, versionTotal: 2, versionTag: 'v1', isDuplicateName: true, isLatestVersion: false });
  assert.deepEqual(dup.get('a2'), { versionIndex: 2, versionTotal: 2, versionTag: 'v2', isDuplicateName: true, isLatestVersion: true });
  assert.equal(dup.get('c1').isDuplicateName, false);
  assert.equal(dup.get('c1').versionTag, '');

  assert.deepEqual(assetUsageSummary(plan, 'vo'), { used: true, badges: ['旁白轨'] });
  assert.deepEqual(assetUsageSummary(plan, 'vosrt'), { used: true, badges: ['旁白字幕'] });
  assert.deepEqual(assetUsageSummary(plan, 'ref'), { used: true, badges: ['配色参考 · 第 2 段'] });
  assert.deepEqual(assetUsageSummary(plan, 'lyr', lyrics), { used: true, badges: ['歌词音轨'] });
  assert.deepEqual(assetUsageSummary(plan, 'a1', lyrics), { used: false, badges: [] });

  const all = filterAssets(assets, plan, { filter: 'all', lyrics });
  assert.deepEqual(all.counts, { all: 11, used: 8, unused: 3 });
  // Main clips in strict timeline order (1, 2, 3), then visual refs, then music/narration/lyrics/subtitles, then unused in natural filename order
  assert.deepEqual(all.items.map(x => x.asset.id), ['c1', 'a2', 'c3', 'ref', 'bgm', 'vo', 'lyr', 'vosrt', 'u2', 'a1', 'u10']);

  const used = filterAssets(assets, plan, { filter: 'used', lyrics });
  assert.deepEqual(used.items.map(x => x.asset.id), ['c1', 'a2', 'c3', 'ref', 'bgm', 'vo', 'lyr', 'vosrt']);

  const unused = filterAssets(assets, plan, { filter: 'unused', lyrics });
  assert.deepEqual(unused.items.map(x => x.asset.id), ['u2', 'a1', 'u10']);
});

test('remove_assets：保护在用素材、按需清理历史快照并保持撤销链一致且不删外部原文件', async t => {
  const { dir, svc, agent, web } = await boot(t);
  const srcDir = path.join(dir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });

  // Create two SRT files with the same filename in different folders (simulating regenerated v1/v2) + an extra unused SRT
  const v1Dir = path.join(srcDir, 'v1');
  const v2Dir = path.join(srcDir, 'v2');
  fs.mkdirSync(v1Dir, { recursive: true });
  fs.mkdirSync(v2Dir, { recursive: true });
  const srtV1 = path.join(v1Dir, '字幕.srt');
  const srtV2 = path.join(v2Dir, '字幕.srt');
  const srtIdle = path.join(srcDir, '闲置.srt');
  fs.writeFileSync(srtV1, '1\n00:00:00,000 --> 00:00:01,500\n第一版字幕\n', 'utf8');
  fs.writeFileSync(srtV2, '1\n00:00:00,000 --> 00:00:01,500\n第二版字幕\n', 'utf8');
  fs.writeFileSync(srtIdle, '1\n00:00:00,000 --> 00:00:01,500\n从未入轨\n', 'utf8');

  const created = await agent('manage_project', {
    action: 'create', mode: 'edit', title: '未用素材清理测试', path: path.join(dir, 'proj')
  });
  const pid = created.projectId;

  // Rev 1: import srtV1 (automatically becomes active subtitle)
  let st = await agent('compose_episode', {
    projectId: pid, action: 'edit', revision: 0,
    cutPlan: { op: 'import', sources: [srtV1] }
  });
  const aV1 = st.assets[0];
  assert.equal(st.plan.subtitle, aV1.id);

  // Rev 2: import srtV2 + srtIdle as libraryOnly
  st = await agent('compose_episode', {
    projectId: pid, action: 'edit', revision: st.revision,
    cutPlan: { op: 'import', sources: [srtV2, srtIdle], libraryOnly: true }
  });
  const aV2 = st.assets.find(a => a.id !== aV1.id && a.name === '字幕.srt');
  const aIdle = st.assets.find(a => a.name === '闲置.srt');
  assert.ok(aV2 && aIdle);

  // Rev 3: switch subtitle track to srtV2 (now srtV1 is unused in current plan, but referenced in rev 1 & 2 history)
  const sw = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'patch', changes: [{ op: 'settings', subtitle: aV2.id }] }
  });
  assert.equal(sw.status, 200, JSON.stringify(sw.data));
  st = sw.data;
  assert.deepEqual(st.historyOnlyAssetIds, [aV1.id]);

  // 1) Cannot remove active asset (aV2)
  const delActive = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'remove_assets', ids: [aV2.id], pruneHistory: true }
  });
  assert.equal(delActive.status, 409);

  // 2) Review-only session cannot remove assets
  const reviewCookie = (await fetch(svc.mintTicket({ scope: 'review_only', projectId: pid }).url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const roRes = await fetch(svc.url + `/api/projects/${pid}/edit`, {
    method: 'POST',
    headers: { cookie: reviewCookie, origin: svc.url, 'content-type': 'application/json' },
    body: JSON.stringify({ revision: st.revision, cutPlan: { op: 'remove_assets', ids: [aIdle.id] } })
  });
  assert.equal(roRes.status, 403);

  // 3) Stale revision rejected
  const staleRes = await web(`/projects/${pid}/edit`, {
    revision: st.revision - 1,
    cutPlan: { op: 'remove_assets', ids: [aIdle.id] }
  });
  assert.equal(staleRes.status, 409);

  // 4) Removing history-referenced asset by id without pruneHistory is rejected
  const delHistBlocked = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'remove_assets', ids: [aV1.id] }
  });
  assert.equal(delHistBlocked.status, 409);

  // 5) Safe unused cleanup (pruneHistory omitted/false) removes aIdle, skips aV1
  const safeClean = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'remove_assets', unused: true }
  });
  assert.equal(safeClean.status, 200, JSON.stringify(safeClean.data));
  assert.deepEqual(safeClean.data.removed, [aIdle.id]);
  assert.deepEqual(safeClean.data.skippedInHistory, [aV1.id]);
  assert.equal(safeClean.data.prunedHistoryCount, 0);
  assert.equal(fs.existsSync(path.join(dir, 'proj', '剪辑', '素材', aIdle.id + '.srt')), false);
  assert.equal(fs.existsSync(srtIdle), true); // External original untouched
  st = safeClean.data;

  // 6) Cleanup with pruneHistory:true removes aV1, prunes rev 1 & 2, keeps undo chain valid
  const fullClean = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'remove_assets', unused: true, pruneHistory: true }
  });
  assert.equal(fullClean.status, 200, JSON.stringify(fullClean.data));
  assert.deepEqual(fullClean.data.removed, [aV1.id]);
  assert.equal(fullClean.data.prunedHistoryCount, 2);
  assert.equal(fullClean.data.assets.length, 1);
  assert.equal(fullClean.data.assets[0].id, aV2.id);
  assert.equal(fullClean.data.historyOnlyAssetIds, undefined);
  assert.equal(fs.existsSync(path.join(dir, 'proj', '剪辑', '素材', aV1.id + '.srt')), false);
  assert.equal(fs.existsSync(srtV1), true); // External original untouched
  st = fullClean.data;

  // 7) Idempotent replay returns removed: []
  const replay = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'remove_assets', unused: true, pruneHistory: true }
  });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.data.removed, []);

  // 8) Undo still works cleanly without failing validation (jumps cleanly to rev 0 empty plan)
  const undoRes = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'undo' }
  });
  assert.equal(undoRes.status, 200, JSON.stringify(undoRes.data));
  assert.equal(undoRes.data.plan.subtitle, null);
});

test('L3 动效层选中卡片与图层栏移除入口、时间更新及撤销恢复', async t => {
  const editProjectSrc = fs.readFileSync(new URL('../apps/workbench/edit-project.js', import.meta.url), 'utf8');
  const motionPanelSrc = fs.readFileSync(new URL('../apps/workbench/edit-motion-panel.js', import.meta.url), 'utf8');

  assert.match(motionPanelSrc, /export async function openMotionDialog\(/);
  assert.match(editProjectSrc, /import \{ motionStudioPanel, openMotionDialog \} from '\.\/edit-motion-panel\.js'/);
  assert.match(editProjectSrc, /class: 'vs-layer-remove'/);
  assert.match(editProjectSrc, /selLayer\.kind === 'motion'/);
  assert.match(editProjectSrc, /button\(msg\('移除动效层'\)/);
  assert.match(editProjectSrc, /action: 'remove', placement: 'overlay', id/);
  assert.doesNotMatch(editProjectSrc, /setAttribute\(['"]style['"]/);

  const { dir, agent, web } = await boot(t);
  const created = await agent('manage_project', {
    action: 'create', title: '动效层移除测试', mode: 'edit', path: path.join(dir, 'proj-motion')
  });
  const pid = created.projectId;
  let st = (await web(`/projects/${pid}/edit`)).data;

  // Seed a motion overlay file on disk and attach via settings patch
  const ovId = '22222222-2222-4222-8222-222222222222';
  const ovRel = `剪辑/动效层/${ovId}.webm`;
  const ovAbs = path.join(dir, 'proj-motion', ovRel);
  fs.mkdirSync(path.dirname(ovAbs), { recursive: true });
  fs.writeFileSync(ovAbs, Buffer.from('fake-webm'));

  const seeded = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: {
      op: 'patch',
      changes: [{
        op: 'settings',
        motionOverlays: [{
          id: ovId,
          start: 0.5,
          end: 3.5,
          file: ovRel,
          spec: { template: 'pack:builtin-price-tag', libraryPackId: 'builtin-price-tag', title: '限时到手价' }
        }]
      }]
    }
  });
  assert.equal(seeded.status, 200, JSON.stringify(seeded.data));
  assert.equal(seeded.data.plan.motionOverlays.length, 1);
  st = seeded.data;

  // Timing-only update uses fast path and returns updated state
  const timed = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'motion', action: 'update', placement: 'overlay', id: ovId, start: 1.0, end: 3.0 }
  });
  assert.equal(timed.status, 200, JSON.stringify(timed.data));
  assert.equal(timed.data.motion?.reusedRender, true);
  assert.equal(timed.data.plan.motionOverlays[0].start, 1.0);
  assert.equal(timed.data.plan.motionOverlays[0].end, 3.0);
  st = timed.data;

  // Remove overlay via workbench action returns full state without the overlay
  const removed = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'motion', action: 'remove', placement: 'overlay', id: ovId }
  });
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  assert.equal(removed.data.motion?.removed, ovId);
  assert.equal(removed.data.plan.motionOverlays, undefined);
  st = removed.data;

  // Undo restores the motion overlay
  const undone = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'undo' }
  });
  assert.equal(undone.status, 200, JSON.stringify(undone.data));
  assert.equal(undone.data.plan.motionOverlays?.length, 1);
  assert.equal(undone.data.plan.motionOverlays[0].id, ovId);
});
