// S2 + S3 Agent 自治与极致性价比引擎回归测试：
// 1. L1 时序闪烁/色温漂移本地检测（detectTemporalArtifacts + M24/M25）与 VISTA 最小根因补丁（buildMinimalRepairPatch）
// 2. L3 置信度门禁（evaluateConfidenceGate + buildExceptionBatchSummary）与 record_review 集成
// 3. 多宫格首帧联画编排（planStoryboardGrids）与本机 FFmpeg 自动切格 + 逐格质检（sliceStoryboardGrid）
// 4. Schema v23 跨集黄金实拍锚点库（visual_anchors + pickGoldenAnchors + 高置信首帧自动沉淀）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startService } from '../apps/service/server.js';
import { DatabaseSync } from 'node:sqlite';
import { openProject } from '../packages/project/index.js';
import { locate, detectTemporalArtifacts } from '../packages/media/tools.js';
import { sliceStoryboardGrid } from '../packages/media/post-repair.js';
import { judge, buildMinimalRepairPatch } from '../packages/production/review-kit.js';
import { evaluateConfidenceGate, buildExceptionBatchSummary } from '../packages/production/autonomy.js';
import { planStoryboardGrids, isGridEligibleShot } from '../packages/production/grid-storyboard.js';
import { writingGuide } from '../packages/production/guides.js';
import { pickGoldenAnchors } from '../apps/service/shot-refs.js';

function makePng(ffmpeg, outFile, filterExpr) {
  execFileSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', filterExpr, '-frames:v', '1', outFile], { stdio: 'ignore' });
}

test('S2-A: L1 时序闪烁/色温漂移检测 + M24/M25 门禁 + VISTA 最小根因补丁', async (t) => {
  const { ffmpeg } = locate();
  assert.ok(ffmpeg, '需要本机 FFmpeg');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-s2a-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 构造一段逐半秒黑白剧烈闪烁视频与一段平稳视频
  const flickerMp4 = path.join(dir, 'flicker.mp4');
  const steadyMp4 = path.join(dir, 'steady.mp4');
  execFileSync(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=black:s=160x120:r=4:d=0.5',
    '-f', 'lavfi', '-i', 'color=c=white:s=160x120:r=4:d=0.5',
    '-f', 'lavfi', '-i', 'color=c=black:s=160x120:r=4:d=0.5',
    '-f', 'lavfi', '-i', 'color=c=white:s=160x120:r=4:d=0.5',
    '-filter_complex', '[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v]',
    '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', flickerMp4
  ], { stdio: 'ignore' });
  execFileSync(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=0x707070:s=160x120:r=4:d=2.0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', steadyMp4
  ], { stdio: 'ignore' });

  const bad = await detectTemporalArtifacts(flickerMp4, { sampleFps: 2 });
  assert.ok(bad.sampledFrames >= 2);
  assert.equal(bad.flickerAlert, true, `闪烁视频应命中 flickerAlert，实测 maxLumaJump=${bad.maxLumaJump}`);
  assert.ok(bad.maxLumaJump >= 38);

  const good = await detectTemporalArtifacts(steadyMp4, { sampleFps: 2 });
  assert.ok(good.sampledFrames >= 2);
  assert.equal(good.flickerAlert, false);
  assert.equal(good.driftAlert, false);

  // M24 在单镜上应直接阻断，在连场（batch: true）上应豁免
  const singleFindings = judge(
    { duration: 2.0, video: { duration: 2.0, width: 720, height: 1280, sceneChanges: [], temporal: bad }, audio: { meanDb: -20 } },
    { kind: 'shot', batch: false, dialogue: false, expectsMotion: false, plannedSeconds: 2.0 }
  );
  assert.ok(singleFindings.some(f => f.id === 'M24' && f.level === 'block'));

  const batchFindings = judge(
    { duration: 2.0, video: { duration: 2.0, width: 720, height: 1280, sceneChanges: [], temporal: bad }, audio: { meanDb: -20 } },
    { kind: 'shot', batch: true, dialogue: false, expectsMotion: false, plannedSeconds: 2.0 }
  );
  assert.ok(!batchFindings.some(f => f.id === 'M24'), '连场镜头应豁免单镜闪烁阻断');

  // M25 色温/色度漂移应触发 warn
  const driftFindings = judge(
    { duration: 2.0, video: { duration: 2.0, width: 720, height: 1280, sceneChanges: [], temporal: { maxLumaJump: 5, maxChromaDrift: 22 } }, audio: { meanDb: -20 } },
    { kind: 'shot', batch: false, dialogue: false, expectsMotion: false, plannedSeconds: 2.0 }
  );
  assert.ok(driftFindings.some(f => f.id === 'M25' && f.level === 'warn'));

  // VISTA 最小根因补丁：保留提示词主干，仅改单一根因
  const pLocal = buildMinimalRepairPatch({
    checks: { anatomy: { conclusion: 'fail', evidence: '最后 0.6 秒右手畸变' } },
    salvagePlan: { eligible: true, strategy: 'tail_cut_zoom', reason: '裁掉末尾 0.6 秒' }
  });
  assert.equal(pLocal.faultType, 'salvageable_local');
  assert.equal(pLocal.preservePromptCore, true);
  assert.equal(pLocal.suggestedAction, 'local_salvage');

  const pId = buildMinimalRepairPatch({
    checks: { look: { conclusion: 'fail', evidence: '林夏脸型跑偏不像定妆照' } },
    shot: { seq: 3, characters: ['林夏'] }
  });
  assert.equal(pId.faultType, 'identity_drift');
  assert.equal(pId.preservePromptCore, true);
  assert.equal(pId.suggestedAction, 'lock_first_frame');

  const pSpatial = buildMinimalRepairPatch({
    checks: { composition: { conclusion: 'fail', evidence: '两人站位错位且遮挡' } },
    failureStrategy: { primaryAction: 'previz' }
  });
  assert.equal(pSpatial.faultType, 'spatial_occlusion');
  assert.equal(pSpatial.suggestedAction, 'previz');

  const pLip = buildMinimalRepairPatch({
    checks: { lip: { conclusion: 'fail', evidence: '听话人瞎张嘴对不上嘴型' } }
  });
  assert.equal(pLip.faultType, 'lip_mismatch');
  assert.equal(pLip.suggestedAction, 'ots_or_lcut');

  const pStiff = buildMinimalRepairPatch({
    checks: { action: { conclusion: 'fail', evidence: '角色像木偶一样面瘫僵硬' } }
  });
  assert.equal(pStiff.faultType, 'acting_stiff');
  assert.equal(pStiff.suggestedAction, 'micro_acting_verb');
});

test('S2-B: L3 置信度门禁与异常批处理汇总', () => {
  // 高置信自动放行
  const high = evaluateConfidenceGate({
    review: { outcome: 'pass' },
    aestheticScores: { framing: 4.5, lighting: 4.3, performance: 4.4, continuity: 4.6, motion: 4.2, pacing: 4.5 },
    shotTier: 'standard_i2v'
  });
  assert.equal(high.tier, 'high');
  assert.equal(high.decision, 'auto_adopt');
  assert.equal(high.autoAdopt, true);

  // Hero 镜可按需保留人工复核
  const heroPark = evaluateConfidenceGate({
    review: { outcome: 'pass' },
    aestheticScores: { framing: 5, lighting: 5, performance: 5, continuity: 5, motion: 5, pacing: 5 },
    shotTier: 'hero_premium',
    requireHumanForHero: true
  });
  assert.equal(heroPark.decision, 'park_exception');
  assert.equal(heroPark.parkException, true);

  // 中等置信可自愈/自动重试
  const mid = evaluateConfidenceGate({
    review: { outcome: 'fail' },
    salvageEligible: true,
    remainingChances: 1
  });
  assert.equal(mid.tier, 'medium');
  assert.equal(mid.decision, 'auto_salvage_or_retry');

  // 额度耗尽挂起为低置信异常
  const low = evaluateConfidenceGate({
    review: { outcome: 'fail' },
    salvageEligible: false,
    remainingChances: 0
  });
  assert.equal(low.tier, 'low');
  assert.equal(low.decision, 'park_exception');

  // 异常批处理汇总
  const batch = buildExceptionBatchSummary([
    { seq: 3, shotId: 's003', mediaId: 'm3', reason: '重拍耗尽', recommendedAction: 'previz' },
    { seq: 7, shotId: 's007', mediaId: 'm7', reason: 'Hero 复核', recommendedAction: 'human_review' }
  ]);
  assert.equal(batch.hasExceptions, true);
  assert.equal(batch.count, 2);
  assert.match(batch.summary, /2 个异常镜/);
  assert.match(batch.summary, /#3/);
});

test('S3-A: 多宫格首帧联画编排与本机 FFmpeg 自动切格 + 逐格质检', async (t) => {
  const { ffmpeg } = locate();
  assert.ok(ffmpeg, '需要本机 FFmpeg');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-s3a-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const shots = [
    { id: 's001', seq: 1, scene: '审讯室', framing: '全景', characters: ['林夏'], action: '林夏推门走进审讯室', image_prompt: '审讯室全景，林夏站在门口' },
    { id: 's002', seq: 2, scene: '审讯室', framing: '中景', characters: ['林夏', '陈默'], action: '陈默坐在铁桌对面抬头', image_prompt: '陈默坐在铁桌前看过来' },
    { id: 's003', seq: 3, scene: '审讯室', framing: '近景', characters: ['林夏'], action: '林夏把信封推过桌面', image_prompt: '林夏把泛黄信封放在桌上' },
    { id: 's004', seq: 4, scene: '审讯室', framing: '特写', characters: [], action: '信封上盖着模糊邮戳', image_prompt: '桌面泛黄信封邮戳特写' },
    // 明确承接上一镜尾帧的镜头不应拼进静态联画
    { id: 's005', seq: 5, scene: '审讯室', framing: '近景', characters: ['陈默'], first_frame_source: 'previous_tail', action: '陈默伸手拿信封' }
  ];
  assert.equal(isGridEligibleShot(shots[0]), true);
  assert.equal(isGridEligibleShot(shots[4]), false);

  const plan = planStoryboardGrids(shots, { aspectRatio: 'portrait', maxPerGrid: 4, episode: 1 });
  assert.equal(plan.stats.totalShots, 4);
  assert.equal(plan.stats.gridShots, 4);
  assert.equal(plan.grids.length, 1);
  assert.equal(plan.grids[0].rows, 2);
  assert.equal(plan.grids[0].cols, 2);
  assert.equal(plan.stats.savedImageCalls, 3);
  assert.equal(plan.stats.savingsPercent, 75);
  assert.match(plan.grids[0].prompt, /2 行 × 2 列/);
  assert.match(plan.grids[0].prompt, /审讯室/);

  // 合成一张真实 960x1280 2x2 拼图：3 格色彩丰富，右下角 1 格故意纯灰（触发单格退回 retry_single）
  const gridPng = path.join(dir, 'grid-2x2.png');
  execFileSync(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=480x640:rate=1',
    '-f', 'lavfi', '-i', 'smptebars=size=480x640:rate=1',
    '-f', 'lavfi', '-i', 'rgbtestsrc=size=480x640:rate=1',
    '-f', 'lavfi', '-i', 'color=c=0x808080:s=480x640:rate=1',
    '-filter_complex', '[0:v][1:v]hstack=inputs=2[top];[2:v][3:v]hstack=inputs=2[bot];[top][bot]vstack=inputs=2[out]',
    '-map', '[out]', '-frames:v', '1', gridPng
  ], { stdio: 'ignore' });

  const outDir = path.join(dir, 'cells');
  const sliced = await sliceStoryboardGrid({
    gridFile: gridPng,
    rows: 2,
    cols: 2,
    outputDir: outDir,
    prefix: 'e01-g1'
  });
  assert.equal(sliced.totalPanels, 4);
  assert.equal(sliced.passedCount, 3, '3 格画面正常应全部通过');
  assert.equal(sliced.retryPanels.length, 1, '纯灰右下角格应仅单格失败并标记 retry_single');
  assert.equal(sliced.panels[0].action, 'use');
  assert.equal(sliced.panels[1].action, 'use');
  assert.equal(sliced.panels[2].action, 'use');
  assert.equal(sliced.panels[3].action, 'retry_single');
  assert.ok(sliced.panels.every(c => fs.existsSync(c.file)));
});

test('S3-B: Schema v23 跨集黄金实拍锚点库（visual_anchors）与 pickGoldenAnchors', async (t) => {
  const { ffmpeg } = locate();
  assert.ok(ffmpeg, '需要本机 FFmpeg');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-s3b-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50, presenceMs: 400 });
  t.after(() => svc.close().catch(() => {}));
  let rpc = 0;
  const token = svc.workspace.addHost('cindy');
  const agent = async (tool, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name: tool, arguments: args } })
    });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };

  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' },
      body: body && JSON.stringify(body)
    });
    return { status: r.status, data: await r.json() };
  };

  const projectRoot = path.join(dir, 'drama');
  const created = await web('/projects/create', { title: '跨集锚点测试剧', path: projectRoot });
  assert.equal(created.status, 200);
  const projectId = created.data.projectId;
  assert.ok(projectId);
  const project = openProject(projectRoot);
  t.after(() => project.close());

  // 确认已升级到 Schema v23
  const roDb = new DatabaseSync(path.join(projectRoot, '.openbacklot', 'project.sqlite'), { readOnly: true });
  try {
    const uv = roDb.prepare('PRAGMA user_version').get();
    assert.ok(Number(uv?.user_version) >= 23);
  } finally {
    roDb.close();
  }

  // 写入真实锚点图文件
  const anchorDir = path.join(project.root, 'anchors');
  fs.mkdirSync(anchorDir, { recursive: true });
  const warmFrame = path.join(anchorDir, 'ep1-warm.png');
  const coldFrame = path.join(anchorDir, 'ep1-cold.png');
  const sceneFrame = path.join(anchorDir, 'ep1-scene.png');
  makePng(ffmpeg, warmFrame, 'testsrc2=size=320x480:rate=1');
  makePng(ffmpeg, coldFrame, 'smptebars=size=320x480:rate=1');
  makePng(ffmpeg, sceneFrame, 'rgbtestsrc=size=320x480:rate=1');

  // 存 3 条角色锚点（含一条缺失文件和不同光效）+ 1 条场景锚点
  project.lineage.saveVisualAnchor({
    assetName: '林夏', assetKind: 'character', lightingTag: '夜戏冷光', episode: 1, shotId: 's001',
    frameFile: 'anchors/missing.png', aestheticAvg: 4.9
  });
  project.lineage.saveVisualAnchor({
    assetName: '林夏', assetKind: 'character', lightingTag: '夜戏冷光', episode: 1, shotId: 's002',
    frameFile: 'anchors/ep1-cold.png', aestheticAvg: 4.4
  });
  project.lineage.saveVisualAnchor({
    assetName: '林夏', assetKind: 'character', lightingTag: '日景暖光', episode: 1, shotId: 's003',
    frameFile: 'anchors/ep1-warm.png', aestheticAvg: 4.8
  });
  project.lineage.saveVisualAnchor({
    assetName: '旧公寓客厅', assetKind: 'scene', lightingTag: '夜戏冷光', episode: 1, shotId: 's002',
    frameFile: 'anchors/ep1-scene.png', aestheticAvg: 4.5
  });

  // 第 2 集夜戏冷光应优先命中同光效存在的文件（自动跳过缺失的 4.9 锚点），并带上场景锚点
  const ep2Cold = pickGoldenAnchors(project, {
    names: ['林夏'],
    scene: '旧公寓客厅',
    lightingTag: '夜戏冷光',
    beforeEpisode: 1,
    minScore: 4.0,
    limit: 3
  });
  assert.equal(ep2Cold.length, 2);
  assert.equal(ep2Cold[0].assetName, '林夏');
  assert.equal(ep2Cold[0].frameFile, 'anchors/ep1-cold.png', '同光效且文件存在的锚点应优先');
  assert.equal(ep2Cold[1].assetName, '旧公寓客厅');
  assert.equal(ep2Cold[1].assetKind, 'scene');

  // 不指定光效时，应按美学分最高命中 4.8 的日景暖光锚点
  const ep2Best = pickGoldenAnchors(project, {
    names: ['林夏'],
    beforeEpisode: 1,
    minScore: 4.5,
    limit: 2
  });
  assert.equal(ep2Best.length, 1);
  assert.equal(ep2Best[0].frameFile, 'anchors/ep1-warm.png');
  assert.equal(ep2Best[0].aestheticAvg, 4.8);
});

test('S2+S3 端到端集成: record_review 自动输出 confidenceGate、minimalRepairPatch 并沉淀高置信黄金锚点', async (t) => {
  const { ffmpeg } = locate();
  assert.ok(ffmpeg, '需要本机 FFmpeg');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-s2s3-e2e-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50, presenceMs: 400 });
  t.after(() => svc.close().catch(() => {}));
  let rpc = 0;
  const token = svc.workspace.addHost('cindy');
  const agent = async (tool, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name: tool, arguments: args } })
    });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' },
      body: body && JSON.stringify(body)
    });
    return { status: r.status, data: await r.json() };
  };

  const projectRoot = path.join(dir, 'work');
  const pRes = await web('/projects/create', { title: 'S2S3联调', path: projectRoot });
  const pid = pRes.data.projectId;
  await web(`/projects/${pid}/kickoff`, { tier: 'advanced', grantEffectiveDefaults: true, clearManualReview: true, initialPlan: { create: false } });
  await agent('save_content', { projectId: pid, kind: 'outline', value: writingGuide('outline').example, expectedBase: null, operationId: 'e2e-o' });
  const aRev = await agent('save_content', { projectId: pid, kind: 'assets', value: writingGuide('assets').example, expectedBase: null, operationId: 'e2e-a' });
  if (aRev.state === 'candidate') await web(`/projects/${pid}/revisions/${aRev.id}/approve`, { operationId: 'e2e-a-ok' });
  await agent('save_content', { projectId: pid, kind: 'episode', episode: 1, text: writingGuide('episode').example.script, expectedBase: null, operationId: 'e2e-e' });
  const shot = { ...writingGuide('storyboard').example.shots[0], seq: 1, id: 's001', prop_refs: [], scene_view: '' };
  const sbRev = await agent('save_content', { projectId: pid, kind: 'storyboard', episode: 1, value: { shots: [shot] }, expectedBase: null, operationId: 'e2e-sb' });
  if (sbRev.state === 'candidate') await web(`/projects/${pid}/revisions/${sbRev.id}/approve`, { operationId: 'e2e-sb-ok' });

  // 1) 首帧图高置信通过 → 返回 auto_adopt 并自动写入 visual_anchors
  const framePng = path.join(dir, 'keyframe.png');
  makePng(ffmpeg, framePng, 'testsrc2=size=720x1280:rate=1');
  const attFrame = await agent('attach_media', { projectId: pid, episode: 1, shot: 1, use: 'first_frame', path: framePng });
  const passRev = await agent('record_review', {
    projectId: pid,
    mediaId: attFrame.media.id,
    checks: {
      image: { conclusion: 'pass', evidence: '人物造型与定妆照高度一致，站位与光影构图扎实' }
    },
    aestheticScores: {
      composition_lighting: 4.6,
      anti_ai_texture: 4.5,
      micro_acting: 4.4,
      dramatic_tension: 4.5,
      editing_rhythm: 4.4,
      audio_emotion: 4.5
    },
    note: '首帧精修达标'
  });
  assert.equal(passRev.confidenceGate?.decision, 'auto_adopt');
  assert.equal(passRev.confidenceGate?.autoAdopt, true);
  assert.ok((passRev.goldenAnchorsSaved ?? 0) >= 1, '高置信通过首帧应自动沉淀至 visual_anchors');

  const proj = openProject(projectRoot);
  t.after(() => proj.close());
  const picked = pickGoldenAnchors(proj, {
    names: shot.characters ?? [],
    scene: shot.scene ?? null,
    beforeEpisode: 1,
    minScore: 4.0
  });
  assert.ok(picked.length >= 1, '下集 pickGoldenAnchors 应能立即检出刚沉淀的黄金锚点');

  // 2) 视频审片失败 → 同时返回 confidenceGate 与 minimalRepairPatch
  const mp4 = path.join(dir, 'bad.mp4');
  execFileSync(ffmpeg, [
    '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=24:duration=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', mp4
  ], { stdio: 'ignore' });
  const attVid = await agent('attach_media', { projectId: pid, episode: 1, shot: 1, use: 'video', path: mp4 });
  const failRev = await agent('record_review', {
    projectId: pid,
    mediaId: attVid.media.id,
    checks: {
      visual: { conclusion: 'fail', evidence: '0-3s 角色严重换脸不像定妆照' },
      action: { conclusion: 'pass', evidence: '0-3s 动作流畅' },
      continuity: { conclusion: 'pass', evidence: '0-3s 背景连续' },
      pacing: { conclusion: 'pass', evidence: '0-3s 时长正常' },
      sound: { conclusion: 'pass', evidence: '0-3s 声音正常' }
    },
    note: '换脸严重，需重锁首帧'
  });
  assert.equal(failRev.minimalRepairPatch?.faultType, 'identity_drift');
  assert.equal(failRev.minimalRepairPatch?.preservePromptCore, true);
  assert.ok(failRev.confidenceGate);
});
