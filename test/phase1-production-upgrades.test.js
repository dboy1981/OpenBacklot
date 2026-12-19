import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pickSmartSampleShot } from '../packages/production/sample-shot.js';
import { recommendModelRoute, MIN_OUTCOME_SAMPLES, WORKSPACE_OUTCOME_WEIGHT } from '../packages/production/model-routing-matrix.js';
import { openWorkspace } from '../apps/service/workspace.js';
import { openProject, shotSlot, episodeSlot } from '../packages/project/index.js';
import { createUseCases } from '../apps/service/usecases.js';
import { inspectProjectStorage, runProjectStorageGC, autoSweepProjectStorage } from '../apps/service/storage-gc.js';
import { modelOutcomes } from '../apps/service/experience.js';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';

const BASE_SHOT = writingGuide('storyboard').example.shots[0];

function tmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeEnv(t, prefix) {
  const base = tmpDir(t, prefix);
  const home = path.join(base, 'home');
  const works = path.join(base, 'works');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(works, { recursive: true });
  return { base, home, works };
}

const USER = { kind: 'user', actor: 'user:web', canApprove: true };
const AGENT = { kind: 'agent', actor: 'agent:worker', canApprove: false };

// ── 1. 智能试拍选镜 ──

test('智能试拍选镜：跳过空镜与代码镜，优先挑选高风险独立起幅代表镜', () => {
  const assets = [
    { type: 'character', name: '林晚', appearance: '黑短发，左眼刀疤，灰风衣' },
    { type: 'character', name: '周野', appearance: '深蓝夹克' },
    { type: 'scene', name: '雨夜站台', description: '空旷的旧站台' }
  ];
  const shots = [
    { id: 's001', seq: 1, scene: '雨夜站台', characters: [], action: '空镜雨夜站台灯牌闪烁', framing: '全景' },
    { id: 's002', seq: 2, scene: '雨夜站台', characters: ['林晚'], code_template: 'motion', action: '章节字幕片头' },
    { id: 's003', seq: 3, scene: '雨夜站台', characters: ['林晚', '周野'], action: '林晚转身拔刀与周野激烈搏斗，近景穿针般夺过钥匙', framing: '近景', camera: '手持跟拍', line: '把钥匙还给我！', speaker: '林晚', prop_refs: ['铜钥匙'] },
    { id: 's004', seq: 4, scene: '雨夜站台', characters: ['林晚', '周野'], first_frame_source: 'previous_tail', action: '两人倒在积水倒影中继续搏斗并照镜子转身', framing: '特写', camera: '环绕跟拍', line: '别想跑！', speaker: '周野' }
  ];

  // s004 风险虽更高但依赖 previous_tail，智能选镜优先挑独立起幅高风险镜 s003，防止试拍阶段死锁
  const picked = pickSmartSampleShot(shots, assets);
  assert.ok(picked);
  assert.equal(picked.seq, 3);
  assert.equal(picked.shotId, 's003');
  assert.equal(picked.risk, 'physics_action');
  assert.equal(picked.dependsOnPrevSeq, null);
  assert.ok(picked.hazards.includes('不对称特征'));
  assert.ok(picked.hazards.includes('精细手部'));
  assert.match(picked.reason, /物理动作/);

  // 全为代码镜时返回 null
  assert.equal(pickSmartSampleShot([{ id: 'c1', seq: 1, code_template: 'motion' }]), null);

  // 全部付费镜都依赖 previous_tail 时才退回依赖池并标明前置镜号
  const depOnly = pickSmartSampleShot([
    { id: 's001', seq: 1, code_template: 'motion' },
    { id: 's002', seq: 2, first_frame_source: 'previous_tail', characters: ['林晚'], action: '林晚奔跑夺门而出' }
  ], assets);
  assert.equal(depOnly.seq, 2);
  assert.equal(depOnly.dependsOnPrevSeq, 1);
  assert.match(depOnly.reason, /依赖第 1 镜尾帧/);
});

test('整集计划支持 sampleMode=smart：既有分镜与剧本开局后绑分镜均可自动选高风险试拍镜', t => {
  const { home, works } = makeEnv(t, 'ob-smart-plan-');
  const workspace = openWorkspace(home);
  const uc = createUseCases(workspace);
  t.after(() => uc.close());
  {
    const created = uc.createProject({ title: '智能试拍测试', path: path.join(works, 'work') }, USER);
    const pid = created.projectId;
    uc.setPolicies({ projectId: pid, policies: { planDefaults: { sampleMode: 'smart' } } }, USER);

    // 1) 提交并采纳设定库与分镜（第 1 镜空镜，第 2 镜打斗+高风险）
    const assetsRev = uc.submitContent({
      projectId: pid, kind: 'assets',
      value: [
        { type: 'style', name: '整体画风', description: '竖屏 9:16 写实电影质感' },
        { type: 'character', name: '林晚', appearance: '女，26 岁，黑短发，右眼刀疤，灰风衣', costume: '灰风衣，黑长裤', personality: '冷静', voice: '女声中低音' },
        { type: 'character', name: '周野', appearance: '男，30 岁，寸头，黑夹克', costume: '黑夹克，深色牛仔裤', personality: '急躁', voice: '男声低沉' },
        { type: 'scene', name: '站台', description: '雨夜旧电车站台，潮湿地面反射路灯' }
      ],
      operationId: 'op-assets-1'
    }, USER);
    uc.approveRevision({ projectId: pid, revisionId: assetsRev.id }, USER);

    const scriptRev = uc.submitContent({
      projectId: pid, kind: 'episode', episode: 1,
      text: '# 第1集\n雨夜站台，林晚与周野争夺钥匙。',
      operationId: 'op-ep1-script'
    }, USER);
    uc.approveRevision({ projectId: pid, revisionId: scriptRev.id }, USER);

    // 2) 尚未有分镜时先按剧本起草 delivery 计划：应保留 sampleMode='smart'
    const draftFromScript = uc.proposePlan({ projectId: pid, template: 'delivery', episode: 1 }, USER);
    assert.equal(draftFromScript.plan.spec.sampleMode, 'smart');
    assert.equal(draftFromScript.plan.spec.sampleSeq ?? null, null);

    // 3) 采纳分镜后，syncDeliveryPlan 自动落定高风险试拍镜（第 2 镜而非第 1 镜空镜）
    const boardRev = uc.submitContent({
      projectId: pid, kind: 'storyboard', episode: 1,
      value: {
        shots: [
          { ...BASE_SHOT, id: 's001', seq: 1, scene: '站台', duration: 4, framing: '远景', camera: '固定', characters: [], prop_refs: [], speaker: '', line: '', action: '雨夜站台空镜，灯光静静亮着', video_prompt: '雨夜空镜' },
          { ...BASE_SHOT, id: 's002', seq: 2, scene: '站台', duration: 5, framing: '近景', camera: '手持跟拍', characters: ['林晚', '周野'], prop_refs: [], speaker: '林晚', line: '把东西交出来！', action: '林晚转身格挡并夺过周野手中的钥匙', video_prompt: '林晚转身搏斗夺钥匙' }
        ]
      },
      operationId: 'op-ep1-board'
    }, USER);
    uc.approveRevision({ projectId: pid, revisionId: boardRev.id }, USER);

    // 启动剧本计划后，bind_board 自动为 sampleMode='smart' 落定高风险试拍镜（第 2 镜而非第 1 镜空镜）
    uc.controlPlan({ projectId: pid, planId: draftFromScript.plan.id, action: 'start' }, USER);
    const bound = uc.productionPlan({ action: 'bind_board', projectId: pid, planId: draftFromScript.plan.id, revisionId: boardRev.id, scriptRevision: scriptRev.id }, USER);
    assert.equal(bound.plan.spec.sampleMode, 'smart');
    assert.equal(bound.plan.spec.sampleSeq, 2);
    assert.equal(bound.plan.spec.sampleShot, 's002');
    assert.ok(bound.plan.spec.sampleReason);

    // 4) 既有分镜下直接 proposePlan(sampleMode='smart') 也应直接挑出第 2 镜
    uc.controlPlan({ projectId: pid, planId: draftFromScript.plan.id, action: 'cancel' }, USER);
    const smartDirect = uc.proposePlan({ projectId: pid, template: 'delivery', episode: 1 }, USER);
    assert.equal(smartDirect.plan.spec.sampleMode, 'smart');
    assert.equal(smartDirect.plan.spec.sampleSeq, 2);
    assert.equal(smartDirect.plan.spec.sampleShot, 's002');
    assert.ok(smartDirect.plan.spec.sampleReason);

    // 5) 显式指定 sampleSeq=1 应覆盖 smart 默认
    uc.controlPlan({ projectId: pid, planId: smartDirect.plan.id, action: 'cancel' }, USER);
    const explicit = uc.proposePlan({ projectId: pid, template: 'delivery', episode: 1, sampleSeq: 1 }, USER);
    assert.equal(explicit.plan.spec.sampleSeq, 1);
    assert.equal(explicit.plan.spec.sampleShot, 's001');
  }
});

// ── 2. 工程存储盘点与安全垃圾回收 ──

test('工程存储盘点与安全 GC：保护原片/已采纳/被引用旧版，自动清理超期 staging 与超配额缓存，深度清理需授权', t => {
  const { home, works } = makeEnv(t, 'ob-storage-gc-');
  const workspace = openWorkspace(home);
  const uc = createUseCases(workspace);
  t.after(() => uc.close());

  const created = uc.createProject({ title: '存储测试作品', path: path.join(works, 'proj-a') }, USER);
  const project = openProject(created.path);
  t.after(() => project.close());

  const slot = shotSlot(1, 's001', 'video');
  // 写入三版候选：v1（被拒绝且无引用）、v2（被拒绝但被 v3 inputs 引用）、v3（已采纳）
  const v1 = project.media.addMedia(slot, Buffer.alloc(4096, 1), { kind: 'video', ext: 'mp4', mime: 'video/mp4', source: 'external', actor: 'agent:a' });
  const v2 = project.media.addMedia(slot, Buffer.alloc(6144, 2), { kind: 'video', ext: 'mp4', mime: 'video/mp4', source: 'external', actor: 'agent:a' });
  const v3 = project.media.addMedia(slot, Buffer.alloc(8192, 3), { kind: 'video', ext: 'mp4', mime: 'video/mp4', source: 'local-repair', actor: 'agent:a', inputs: { repairedFrom: v2.id } });
  project.media.decide(v1.id, 'rejected', { actor: 'user:web', note: '废片' });
  project.media.decide(v2.id, 'rejected', { actor: 'user:web', note: '裁坏尾前原版' });
  project.media.decide(v3.id, 'accepted', { actor: 'user:web', note: '采纳' });

  // 写入另一条成片原稿（受保护）
  const inboxFile = path.join(project.root, '00-收件箱/raw.txt');
  fs.writeFileSync(inboxFile, 'original-user-asset');

  // 写入 staging：一个 48h 前超期目录 + 一个刚刚写入的活跃目录
  const now = Date.now();
  const staleDir = path.join(project.root, '.openbacklot/staging/render-stale');
  const activeDir = path.join(project.root, '.openbacklot/staging/render-active');
  fs.mkdirSync(staleDir, { recursive: true });
  fs.mkdirSync(activeDir, { recursive: true });
  const staleFile = path.join(staleDir, 'tmp.mp4');
  const activeFile = path.join(activeDir, 'working.mp4');
  fs.writeFileSync(staleFile, Buffer.alloc(3000, 9));
  fs.writeFileSync(activeFile, Buffer.alloc(2000, 8));
  const oldTime = new Date(now - 48 * 3600 * 1000);
  fs.utimesSync(staleFile, oldTime, oldTime);
  fs.utimesSync(staleDir, oldTime, oldTime);

  // 写入 cache：两个旧缓存文件（超过 1 小时）+ 一个刚写入的缓存文件（1 分钟前）
  const cacheFrames = path.join(project.root, '.openbacklot/cache/frames/abc');
  fs.mkdirSync(cacheFrames, { recursive: true });
  const oldCache1 = path.join(cacheFrames, '01.png');
  const oldCache2 = path.join(cacheFrames, '02.png');
  const freshCache = path.join(cacheFrames, '03.png');
  fs.writeFileSync(oldCache1, Buffer.alloc(5000, 4));
  fs.writeFileSync(oldCache2, Buffer.alloc(5000, 5));
  fs.writeFileSync(freshCache, Buffer.alloc(5000, 6));
  fs.utimesSync(oldCache1, new Date(now - 7200 * 1000), new Date(now - 7200 * 1000));
  fs.utimesSync(oldCache2, new Date(now - 3600 * 1000), new Date(now - 3600 * 1000));

  // 盘点核验：v1 应进入 retiredMedia；v2 因被 v3.inputs.repairedFrom 引用必须受保护；v3 已采纳受保护
  const report = inspectProjectStorage(project, { now, cacheQuotaBytes: 6000 });
  assert.equal(report.staging.staleBytes, 3000);
  assert.equal(report.staging.activeBytes, 2000);
  assert.equal(report.cache.bytes, 15000);
  assert.equal(report.cache.overQuotaBytes, 9000);
  assert.equal(report.retiredMedia.files, 1);
  assert.equal(report.retiredMedia.items[0].mediaId, v1.id);

  // dryRun 不删除任何文件
  const dry = runProjectStorageGC(project, { dryRun: true, cleanStaleStaging: true, cleanCache: true, cleanRetiredMedia: true, minCacheAgeMs: 0, now });
  assert.equal(dry.dryRun, true);
  assert.ok(dry.freedBytes >= 3000 + 15000 + 4096);
  assert.equal(fs.existsSync(staleFile), true);
  assert.equal(fs.existsSync(path.join(project.root, v1.file)), true);

  // autoSweep 只清超期 staging 和超配额旧缓存，不动活跃 staging、新缓存、v1/v2/v3 和收件箱
  const swept = autoSweepProjectStorage(project, { now, cacheQuotaBytes: 6000 });
  assert.equal(fs.existsSync(staleDir), false, '超期 staging 应被清理');
  assert.equal(fs.existsSync(activeFile), true, '活跃 staging 不可清理');
  assert.equal(fs.existsSync(oldCache1), false, '最旧缓存应按 LRU 淘汰');
  assert.equal(fs.existsSync(oldCache2), false, '次旧缓存应按 LRU 淘汰以满足配额');
  assert.equal(fs.existsSync(freshCache), true, '近 10 分钟活跃缓存不可淘汰');
  assert.equal(fs.existsSync(path.join(project.root, v1.file)), true, 'autoSweep 绝不删除历史媒体');
  assert.equal(fs.existsSync(inboxFile), true, '收件箱原片绝不删除');
  assert.ok(swept.freedBytes === 13000);

  // 非本机用户执行深度清理应被拒绝
  assert.throws(() => uc.cleanProjectStorage({ projectId: created.projectId, dryRun: false, cleanRetiredMedia: true }, AGENT), /只有本机用户/);

  // 本机用户显式确认深度清理：只删 v1，保留被引用的 v2 与已采纳的 v3
  const deep = uc.cleanProjectStorage({ projectId: created.projectId, dryRun: false, cleanStaleStaging: true, cleanCache: false, cleanRetiredMedia: true }, USER);
  assert.equal(deep.removed.retiredMediaCount, 1);
  assert.equal(fs.existsSync(path.join(project.root, v1.file)), false);
  assert.equal(fs.existsSync(path.join(project.root, v2.file)), true, '被 v3 引用的 v2 必须保留');
  assert.equal(fs.existsSync(path.join(project.root, v3.file)), true, '已采纳的 v3 必须保留');

  // 工作区总览应能汇总本项目
  const wsSummary = uc.inspectWorkspaceStorage();
  assert.equal(wsSummary.projectCount, 1);
  assert.equal(wsSummary.projects[0].projectId, created.projectId);
});

// ── 3. 跨作品模型实测路由沉淀 ──

test('跨作品模型实测路由：workspace 去重聚合、按风险隔离、样本不足不改排序、足够后影响新作品路由', t => {
  const home = tmpDir(t, 'ob-ws-outcomes-');
  const workspace = openWorkspace(home);

  // 记录 9 条物理动作失败样本（去重 key：重复写入同一订单不会虚增样本，且改判会原位覆盖）
  for (let i = 1; i <= 9; i++) {
    workspace.recordModelOutcome({ key: `projA:order-${i}`, projectId: 'projA', family: 'kling', shotRisk: 'physics_action', passed: false });
  }
  // 重复写同一 key 不应增加计数
  workspace.recordModelOutcome({ key: 'projA:order-1', projectId: 'projA', family: 'kling', shotRisk: 'physics_action', passed: false });
  assert.equal(workspace.modelOutcomes().length, 9);

  // 排除 projA 时统计为空；给 projB 用时能拿到 9 条脱敏统计
  assert.deepEqual(workspace.modelOutcomeStats({ excludeProjectId: 'projA' }), []);
  const forB = workspace.modelOutcomeStats({ excludeProjectId: 'projB' });
  assert.equal(forB.length, 1);
  assert.deepEqual(forB[0], { family: 'kling', shotRisk: 'physics_action', passed: 0, total: 9, passRate: 0, projectCount: 1 });

  const actionShot = { action: '林晚与周野在雨夜激烈搏斗、挥刀格挡', characters: ['林晚', '周野'] };
  const base = recommendModelRoute({ shot: actionShot, availableFamilies: ['kling', 'seedance'], currentFamily: 'kling' });
  assert.equal(base.recommended.family, 'kling', '无实测时物理动作静态分首选 kling');

  // 工作区样本太少（有效样本 3 * 0.6 = 1.8 < 5）时不改排序
  const tooFewWs = recommendModelRoute({
    shot: actionShot,
    availableFamilies: ['kling', 'seedance'],
    currentFamily: 'kling',
    workspaceOutcomeStats: [{ family: 'kling', shotRisk: 'physics_action', passed: 0, total: 3, passRate: 0 }]
  });
  assert.equal(tooFewWs.recommended.family, 'kling');
  assert.equal(tooFewWs.recommended.score, base.recommended.score);
  assert.equal(tooFewWs.basis, 'workspace_record');

  // 工作区样本足够（9 * 0.6 = 5.4 >= 5）且全败时，新作品自动降权 kling 并建议切到 seedance
  const enoughWs = recommendModelRoute({
    shot: actionShot,
    availableFamilies: ['kling', 'seedance'],
    currentFamily: 'kling',
    workspaceOutcomeStats: forB
  });
  assert.equal(enoughWs.recommended.family, 'seedance');
  assert.equal(enoughWs.switchSuggested, true);
  assert.equal(enoughWs.basis, 'workspace_record');
  assert.equal(enoughWs.workspaceRecords[0].counted, true);

  // 不同风险类别的跨作品统计不串扰（dialogue_closeup 不受 physics_action 影响）
  const dialogueShot = { action: '林晚轻声开口', framing: '特写', characters: ['林晚'], line: '你终于来了', speaker: '林晚' };
  const unrelated = recommendModelRoute({
    shot: dialogueShot,
    availableFamilies: ['kling', 'seedance'],
    workspaceOutcomeStats: forB
  });
  assert.equal(unrelated.basis, 'capability_rules');

  // 本作品实测达到 MIN_OUTCOME_SAMPLES 时，以本作品实测为准（不被旧作品压制）
  const localWins = recommendModelRoute({
    shot: actionShot,
    availableFamilies: ['kling', 'seedance'],
    outcomeStats: [{ family: 'kling', shotRisk: 'physics_action', passed: MIN_OUTCOME_SAMPLES, total: MIN_OUTCOME_SAMPLES, passRate: 1 }],
    workspaceOutcomeStats: forB
  });
  assert.equal(localWins.recommended.family, 'kling');
  assert.equal(localWins.basis, 'project_record');
  assert.equal(WORKSPACE_OUTCOME_WEIGHT, 0.6);
});

test('端到端：作品 A 的视频审片与采纳/退回自动沉淀到工作区统计，且作品 B 的单作品 modelOutcomes 仍严格隔离', async t => {
  const { home, works } = makeEnv(t, 'ob-ws-e2e-');
  const workspace = openWorkspace(home);
  const uc = createUseCases(workspace);
  t.after(() => uc.close());

  const projA = uc.createProject({ title: '作品A', path: path.join(works, 'A') }, USER);
  const projB = uc.createProject({ title: '作品B', path: path.join(works, 'B') }, USER);

  // 给作品 A 写设定与分镜
  const aAssets = uc.submitContent({
    projectId: projA.projectId, kind: 'assets',
    value: [
      { type: 'style', name: '整体画风', description: '竖屏 9:16 写实质感' },
      { type: 'character', name: '林晚', appearance: '女，26 岁，黑短发，灰风衣', costume: '灰风衣', personality: '果断', voice: '女声中低音' },
      { type: 'scene', name: '站台', description: '雨夜旧站台' }
    ],
    operationId: 'a-assets'
  }, USER);
  uc.approveRevision({ projectId: projA.projectId, revisionId: aAssets.id }, USER);
  const aBoard = uc.submitContent({
    projectId: projA.projectId, kind: 'storyboard', episode: 1,
    value: { shots: [{ ...BASE_SHOT, id: 's001', seq: 1, scene: '站台', duration: 4, framing: '中景', camera: '跟拍', characters: ['林晚'], prop_refs: [], speaker: '', line: '', action: '林晚飞身搏斗格挡攻击', video_prompt: '搏斗' }] },
    operationId: 'a-board'
  }, USER);
  uc.approveRevision({ projectId: projA.projectId, revisionId: aBoard.id }, USER);

  // 在作品 A 注册一单带 jobId 与 reportedModel 的视频，并通过用户决定退回 -> 写入工作区统计
  const pA = openProject(projA.path);
  t.after(() => pA.close());
  const slot = shotSlot(1, 's001', 'video');
  const gen = pA.media.reserve(slot, { capability: 'video', route: { provider: 'mivo', modelId: 'kling-2.1' }, actor: 'agent:a' });
  pA.media.updateGeneration(gen.id, 'submitted', { jobId: 'job-a-1', reportedModel: 'kling-2.1' });
  const media = pA.media.addMedia(slot, Buffer.from('fake-mp4-bytes'), {
    kind: 'video', ext: 'mp4', mime: 'video/mp4', source: 'external', actor: 'agent:a', generation: gen.id
  });

  uc.decideMedia({ projectId: projA.projectId, mediaId: media.id, verdict: 'reject', note: '打斗变形' }, USER);

  const statsForB = workspace.modelOutcomeStats({ excludeProjectId: projB.projectId });
  assert.equal(statsForB.length, 1);
  assert.deepEqual(statsForB[0], { family: 'kling', shotRisk: 'physics_action', passed: 0, total: 1, passRate: 0, projectCount: 1 });

  // 改判为采纳时，原位覆盖同一订单记录（总数仍为 1，passed 变为 1）
  uc.decideMedia({ projectId: projA.projectId, mediaId: media.id, verdict: 'reopen' }, USER);
  uc.decideMedia({ projectId: projA.projectId, mediaId: media.id, verdict: 'approve', note: '复看可用' }, USER);
  const updatedForB = workspace.modelOutcomeStats({ excludeProjectId: projB.projectId });
  assert.equal(updatedForB[0].total, 1);
  assert.equal(updatedForB[0].passed, 1);

  // 作品 B 单作品经验仍完全隔离为 null
  const pB = openProject(projB.path);
  t.after(() => pB.close());
  assert.equal(modelOutcomes(pB, () => null), null);

  // getRouting 对外返回 workspaceModelOutcomes 供工作台只读展示
  const routingView = uc.getRouting({ projectId: projB.projectId });
  assert.equal(routingView.workspaceModelOutcomes.length, 1);
  assert.equal(routingView.workspaceModelOutcomes[0].family, 'kling');
});

test('HTTP 路由：/api/projects/:id/storage、/storage/gc 与 /api/workspace/storage 可用', async t => {
  const { home, works } = makeEnv(t, 'ob-http-storage-');
  const service = await startService({ home, port: 0 });
  t.after(() => service.close());

  const link = new URL(service.mintTicket({}).url);
  const ticketRes = await fetch(link, { redirect: 'manual' });
  assert.equal(ticketRes.status, 303);
  const cookie = ticketRes.headers.get('set-cookie').split(';')[0];

  const createRes = await fetch(service.url + '/api/projects/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: service.url },
    body: JSON.stringify({ title: 'HTTP存储测试', path: path.join(works, 'http-proj') })
  });
  assert.equal(createRes.status, 200);
  const created = await createRes.json();

  const cacheFile = path.join(created.path, '.openbacklot/cache/render/sample.mp4');
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, Buffer.alloc(4096, 7));

  const getProj = await fetch(`${service.url}/api/projects/${created.projectId}/storage`, {
    headers: { cookie }
  });
  assert.equal(getProj.status, 200);
  const projData = await getProj.json();
  assert.equal(projData.cache.bytes, 4096);

  const getWs = await fetch(`${service.url}/api/workspace/storage`, {
    headers: { cookie }
  });
  assert.equal(getWs.status, 200);
  const wsData = await getWs.json();
  assert.equal(wsData.projectCount, 1);
  assert.equal(wsData.cacheBytes, 4096);

  const gcRes = await fetch(`${service.url}/api/projects/${created.projectId}/storage/gc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: service.url },
    body: JSON.stringify({ dryRun: false, cleanCache: true, minCacheAgeMs: 0 })
  });
  assert.equal(gcRes.status, 200);
  const gcData = await gcRes.json();
  assert.equal(gcData.freedBytes, 4096);
  assert.equal(gcData.after.cache.bytes, 0);

  // 工作区一键回收：多部作品同时清理缓存，dryRun 不删文件，dryRun=false 一次清完并返回 after
  const createRes2 = await fetch(service.url + '/api/projects/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: service.url },
    body: JSON.stringify({ title: 'HTTP存储测试2', path: path.join(works, 'http-proj-2') })
  });
  assert.equal(createRes2.status, 200);
  const created2 = await createRes2.json();
  const c1 = path.join(created.path, '.openbacklot/cache/frames/a.png');
  const c2 = path.join(created2.path, '.openbacklot/cache/frames/b.png');
  fs.mkdirSync(path.dirname(c1), { recursive: true });
  fs.mkdirSync(path.dirname(c2), { recursive: true });
  fs.writeFileSync(c1, Buffer.alloc(2048, 1));
  fs.writeFileSync(c2, Buffer.alloc(3072, 2));

  const wsDry = await fetch(`${service.url}/api/workspace/storage/gc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: service.url },
    body: JSON.stringify({ dryRun: true, cleanCache: true, minCacheAgeMs: 0 })
  });
  assert.equal(wsDry.status, 200);
  const wsDryData = await wsDry.json();
  assert.equal(wsDryData.cleanedProjects, 2);
  assert.equal(wsDryData.freedBytes, 5120);
  assert.equal(fs.existsSync(c1), true);
  assert.equal(fs.existsSync(c2), true);

  const wsClean = await fetch(`${service.url}/api/workspace/storage/gc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: service.url },
    body: JSON.stringify({ dryRun: false, cleanCache: true, minCacheAgeMs: 0 })
  });
  assert.equal(wsClean.status, 200);
  const wsCleanData = await wsClean.json();
  assert.equal(wsCleanData.cleanedProjects, 2);
  assert.equal(wsCleanData.freedBytes, 5120);
  assert.equal(wsCleanData.after.cacheBytes, 0);
  assert.equal(wsCleanData.after.reclaimableBytes, 0);
});
