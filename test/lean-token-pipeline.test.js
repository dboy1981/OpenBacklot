// Lean Production Engine v2 (token-efficiency refactor) end-to-end verification:
// 1. Previz default disabled + per-shot maxPrevizPerShot hard cap + no on_demand Blender invitation
// 2. 3-tier worker model routing (fast / balanced / arbitrator) & Cindy tasks.create route forwarding
// 3. Independent first_frame/last_frame batching (generate_batch) in delivery-plan + plan-runner
// 4. Same-shot non-review session reuse vs cross-shot & blind-review isolation retirement
// 5. LLM token budget circuit-breaker (token_budget_shot / token_budget_episode) with degraded fallback
// 6. Perceptual packet frame budget tightening (DEFAULT_PERCEPTUAL_BUDGET & <=64 frame cap)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startService } from '../apps/service/server.js';
import { openProject } from '../packages/project/index.js';
import { writingGuide } from '../packages/production/guides.js';
import { DEFAULT_POLICIES, validatePolicyPatch } from '../packages/project/policies.js';
import { previzTrigger, recommendFailureStrategy } from '../apps/service/take-failures.js';
import { selectWorkerModelRoute } from '../apps/service/perception-router.js';
import { DEFAULT_PERCEPTUAL_BUDGET, planPerceptualExcerpt, planCoarseToFineWindows } from '../packages/media/perceptual-packet.js';
import { locate } from '../packages/media/tools.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const value = kind => writingGuide(kind).example;

function makeMp4(dir, tag, hz = 440) {
  const file = path.join(dir, tag + '.mp4');
  execFileSync(locate().ffmpeg, [
    '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=24:duration=1',
    '-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=1`,
    '-c:v', 'libx264', '-c:a', 'aac', '-shortest', file
  ]);
  return fs.readFileSync(file).toString('base64');
}

async function setup(t, name, host = 'cindy') {
  let clock = 1_700_000_000_000;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-' + name + '-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50, presenceMs: 400, now: () => clock });
  t.after(() => svc.close().catch(() => {}));
  let rpc = 0;
  const token = svc.workspace.addHost(host);
  const agentRaw = async (tool, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name: tool, arguments: args } })
    });
    return res.json();
  };
  const agent = async (tool, args) => {
    const body = await agentRaw(tool, args);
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
  const projectId = (await web('/projects/create', { path: path.join(dir, '省流剧'), title: '省流剧' })).data.projectId;
  const runner = body => fetch(svc.url + '/api/cindy-runner', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }).then(r => r.json());
  return { dir, svc, token, agent, agentRaw, web, runner, projectId, P: `/projects/${projectId}`, advance: ms => { clock += ms; } };
}

async function seedEpisode(c, shotsSpec, { skipPortraits = false } = {}) {
  const { agent, web, projectId, P } = c;
  const outline = { ...value('outline'), episodes: [value('outline').episodes[0]] };
  for (const [kind, extra, v] of [
    ['outline', {}, outline],
    ['assets', {}, value('assets')],
    ['episode', { episode: 1 }, null]
  ]) {
    const r = await agent('save_content', {
      projectId, kind, ...extra,
      ...(kind === 'episode' ? { text: value('episode').script } : { value: v }),
      expectedBase: null, operationId: 'seed-' + kind
    });
    assert.ok(r.id, JSON.stringify(r.error));
    await web(`${P}/revisions/${r.id}/approve`, { operationId: 'ok-' + kind });
  }
  const baseShot = value('storyboard').shots[0];
  if (!skipPortraits) {
    for (const asset of baseShot.characters) {
      await web(P + '/media/attach', { asset, use: 'portrait', base64: png });
    }
  }
  const shots = shotsSpec.map((spec, idx) => ({
    ...baseShot,
    seq: idx + 1,
    id: `s${idx + 1}`,
    duration: spec.duration ?? 2,
    line: spec.line ?? '',
    first_frame_source: spec.first_frame_source ?? 'independent',
    action: spec.action ?? `动作 ${idx + 1}`,
    visual: spec.visual ?? `画面 ${idx + 1}`
  }));
  const boardRes = await agent('save_content', {
    projectId, kind: 'storyboard', episode: 1,
    value: { shots },
    expectedBase: null, operationId: 'seed-board'
  });
  assert.ok(boardRes.id, JSON.stringify(boardRes.error));
  await web(`${P}/revisions/${boardRes.id}/approve`, { operationId: 'ok-board' });
  const boardData = (await agent('get_content', { projectId, kind: 'storyboard', episode: 1 })).accepted.value;
  return boardData.shots.map(s => s.id);
}

test('默认策略关闭白模并校验新增省流字段，白模触发受 maxPrevizPerShot 硬上限拦截', () => {
  assert.equal(DEFAULT_POLICIES.previzPolicy.videoMode, 'disabled');
  assert.equal(DEFAULT_POLICIES.previzPolicy.maxPrevizPerShot, 1);
  assert.equal(DEFAULT_POLICIES.planDefaults.firstFrameBatchSize, 4);
  assert.equal(DEFAULT_POLICIES.planDefaults.workerModelRouting, 'tiered');
  assert.equal(DEFAULT_POLICIES.planDefaults.reviewMaxFollowups, 1);
  assert.equal(DEFAULT_POLICIES.planDefaults.maxTokensPerShot, 3000000);
  assert.equal(DEFAULT_POLICIES.planDefaults.maxTokensPerEpisode, 25000000);

  const fail = m => { throw new Error(m); };
  const pv = validatePolicyPatch('previzPolicy', { videoMode: 'on_failure', maxPrevizPerShot: 2 }, DEFAULT_POLICIES.previzPolicy, fail);
  assert.equal(pv.maxPrevizPerShot, 2);
  const pd = validatePolicyPatch('planDefaults', { firstFrameBatchSize: 6, workerModelRouting: 'inherit', reviewMaxFollowups: 2, maxTokensPerShot: 5000000 }, DEFAULT_POLICIES.planDefaults, fail);
  assert.equal(pd.firstFrameBatchSize, 6);
  assert.equal(pd.workerModelRouting, 'inherit');
  assert.equal(pd.maxTokensPerShot, 5000000);

  assert.throws(() => validatePolicyPatch('previzPolicy', { maxPrevizPerShot: 9 }, DEFAULT_POLICIES.previzPolicy, fail));
  assert.throws(() => validatePolicyPatch('planDefaults', { firstFrameBatchSize: 20 }, DEFAULT_POLICIES.planDefaults, fail));
  assert.throws(() => validatePolicyPatch('planDefaults', { workerModelRouting: 'bogus' }, DEFAULT_POLICIES.planDefaults, fail));

  const failed = [
    { id: 'v1', number: 1, state: 'rejected', decision: { verdict: 'rejected', note: '站位遮挡错误' } },
    { id: 'v2', number: 2, state: 'rejected', decision: { verdict: 'rejected', note: '左右位置反了' } }
  ];
  const trig0 = previzTrigger({ versions: failed, complex: true, policy: { videoMode: 'on_failure', spatialFailThreshold: 2, maxPrevizPerShot: 1 }, previzCount: 0 });
  assert.equal(trig0.triggered, true);
  assert.equal(trig0.capped, false);

  const trig1 = previzTrigger({ versions: failed, complex: true, policy: { videoMode: 'on_failure', spatialFailThreshold: 2, maxPrevizPerShot: 1 }, previzCount: 1 });
  assert.equal(trig1.triggered, false);
  assert.equal(trig1.capped, true);

  const strat = recommendFailureStrategy({
    versions: failed,
    policy: { videoMode: 'on_failure', spatialFailThreshold: 2, maxPrevizPerShot: 1 },
    previzCount: 1
  });
  assert.notEqual(strat.primaryAction, 'previz', '白模已达上限后不得再建议重复跑 Blender 白模');
});

test('三档 Worker 模型路由：机械执行走 fast、常规审片/首返走 balanced、二次返修/终审走 arbitrator', () => {
  const catalog = [
    { providerId: 'google', modelId: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', modalities: ['image', 'audio', 'video'], supportsFastMode: true, efforts: ['minimal', 'low', 'medium'] },
    { providerId: 'anthropic', modelId: 'claude-sonnet-4', label: 'Claude Sonnet 4', modalities: ['image'], efforts: ['low', 'medium', 'high'] },
    { providerId: 'anthropic', modelId: 'claude-opus-4', label: 'Claude Opus 4', modalities: ['image'], efforts: ['medium', 'high'] }
  ];

  const genFirst = selectWorkerModelRoute({ action: 'generate', use: 'video', isRetake: false, catalogModels: catalog });
  assert.equal(genFirst.tier, 'fast');
  assert.equal(genFirst.route.modelId, 'gemini-2.5-flash');
  assert.equal(genFirst.route.fast, true);
  assert.equal(genFirst.route.effort, 'low');

  const genBatch = selectWorkerModelRoute({ action: 'generate_batch', use: 'first_frame', catalogModels: catalog });
  assert.equal(genBatch.tier, 'fast');
  assert.equal(genBatch.route.modelId, 'gemini-2.5-flash');

  const reviewComplex = selectWorkerModelRoute({ action: 'review', use: 'video', complexShot: true, catalogModels: catalog });
  assert.equal(reviewComplex.tier, 'balanced');

  const retake1 = selectWorkerModelRoute({ action: 'generate', use: 'video', isRetake: true, retries: 1, catalogModels: catalog });
  assert.equal(retake1.tier, 'balanced');

  const retake2 = selectWorkerModelRoute({ action: 'generate', use: 'video', isRetake: true, retries: 2, catalogModels: catalog });
  assert.equal(retake2.tier, 'arbitrator');
  assert.equal(retake2.route.modelId, 'claude-opus-4');

  const inherit = selectWorkerModelRoute({ action: 'generate', catalogModels: catalog, routingMode: 'inherit' });
  assert.equal(inherit, null);
});

test('感知采样预算收紧：默认 maxFrames<=64、局部窗<=48、总预算 1024 帧', () => {
  assert.equal(DEFAULT_PERCEPTUAL_BUDGET.maxObservationCalls, 32);
  assert.equal(DEFAULT_PERCEPTUAL_BUDGET.maxSampledFrames, 1024);
  assert.equal(DEFAULT_PERCEPTUAL_BUDGET.maxAudioSeconds, 600);

  const excerpt = planPerceptualExcerpt({ duration: 30, requestedFps: 8, sourceFps: 24, modality: 'audiovisual' });
  assert.ok(excerpt.estimatedFrames <= 64, `默认微切片应收敛到 <=64 帧，实际 ${excerpt.estimatedFrames}`);

  const windows = planCoarseToFineWindows({ duration: 20, coarseTimestamps: [4.0, 14.0], refineFps: 8 });
  assert.ok(windows.every(w => Math.ceil((w.end - w.start) * w.fps) <= 48), `局部窗应收敛到 <=48 帧：${JSON.stringify(windows)}`);
});

test('首帧批处理 + 分档路由注入 + 内部 frameBatches 对 MCP 隐身', async t => {
  const c = await setup(t, 'lean-batch');
  const { agent, agentRaw, web, runner, projectId, P } = c;
  const repRes = await web('/perception/models', {
    host: 'cindy',
    models: [
      { providerId: 'google', modelId: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', modalities: ['image', 'audio', 'video'], supportsFastMode: true, efforts: ['low', 'medium'] },
      { providerId: 'anthropic', modelId: 'claude-opus-4', label: 'Claude Opus 4', modalities: ['image'], efforts: ['medium', 'high'] }
    ]
  });
  assert.equal(repRes.status, 200, JSON.stringify(repRes.data));
  await web('/shot-options', { projectId, name: 'firstFrame', enabled: true });
  const polRes = await web(P + '/policies', {
    firstFramePolicy: { mode: 'on', frameOrder: 'first_only', autoAdvanceAfterPass: true },
    previzPolicy: { videoMode: 'on_failure', spatialFailThreshold: 2, maxPrevizPerShot: 1 },
    planDefaults: { parallelShots: 3, firstFrameBatchSize: 4, workerModelRouting: 'tiered', runMode: 'background' }
  });
  assert.equal(polRes.status, 200, JSON.stringify(polRes.data));
  await web(P + '/grants', { capability: 'image', provider: 'mcp:mivo-tool' });
  await web(P + '/grants', { capability: 'video', provider: 'mcp:mivo-tool' });

  const ids = await seedEpisode(c, Array.from({ length: 8 }, () => ({ first_frame_source: 'independent' })));

  // prepare_generation on first take never invites on_demand Blender previz even under on_failure policy
  const prep = await agent('prepare_generation', { projectId, episode: 1, shot: ids[0], use: 'video' });
  assert.equal(prep.previzDecision?.mode, 'disabled', JSON.stringify(prep.previzDecision));

  const prop = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1, maxInitial: 8, maxRetakes: 2 });
  await runner({ action: 'poll' });
  await web(`${P}/plans/${prop.plan.id}/control`, { action: 'start', runner: 'cindy' });

  // Compact MCP payload must strip internal frameBatches
  const raw = await agentRaw('production_plan', { projectId, action: 'status', planId: prop.plan.id });
  const compact = JSON.parse(raw.result.content[0].text);
  assert.equal(compact.frameBatches, undefined, 'MCP 精简回执不应暴露内部 frameBatches');

  // Plan runner batches 8 independent first frames into 2 fast-tier batch workers (not 8 cold workers!)
  const poll = await runner({ action: 'poll' });
  assert.equal(poll.commands.length, 2, JSON.stringify(poll.commands));
  assert.deepEqual(poll.commands[0].shots, ids.slice(0, 4));
  assert.deepEqual(poll.commands[1].shots, ids.slice(4, 8));
  assert.equal(poll.commands[0].routeTier, 'fast');
  assert.equal(poll.commands[0].route?.modelId, 'gemini-2.5-flash');
  assert.equal(poll.commands[0].route?.fast, true);
  assert.match(poll.commands[0].text, /generate_batch/);
  assert.match(poll.commands[0].text, /省流铁律/);
});

test('同镜非审片步骤复用热 Worker 会话，进入盲审或跨镜严格轮换并归档旧任务', async t => {
  const c = await setup(t, 'lean-reuse');
  const { agent, web, runner, projectId, P } = c;
  await web(P + '/grants', { capability: 'image', provider: 'mcp:mivo-tool' });
  await web(P + '/grants', { capability: 'video', provider: 'mcp:mivo-tool' });
  await web(P + '/policies', {
    assetPrepPolicy: { ownAssets: 'ai', castReview: 'auto', missingRefMode: 'block' },
    planDefaults: { parallelShots: 2, runMode: 'background' }
  });
  // Seed without portraits so shot 1 starts with prepare_reference -> then transitions to generate on SAME shot
  const ids = await seedEpisode(c, [
    { first_frame_source: 'independent' },
    { first_frame_source: 'independent' }
  ], { skipPortraits: true });
  const prop = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1, maxInitial: 2, maxRetakes: 0 });
  await runner({ action: 'poll' });
  await web(`${P}/plans/${prop.plan.id}/control`, { action: 'start', runner: 'cindy' });

  const poll1 = await runner({ action: 'poll' });
  assert.equal(poll1.commands.length, 1, JSON.stringify(poll1.commands));
  const cmd1 = poll1.commands[0];
  assert.equal(cmd1.phase, 'create');
  const ackCreate = await runner({ action: 'ack', projectId, planId: prop.plan.id, key: cmd1.key, phase: 'create', taskId: 'warm-task-1' });
  const ackGet = await runner({ action: 'ack', projectId, planId: prop.plan.id, key: ackCreate.next.key, phase: 'get', revision: 1 });
  await runner({ action: 'ack', projectId, planId: prop.plan.id, key: ackGet.next.key, phase: 'send', runId: 'run-ref' });

  // Attach portraits so shot 1 advances from prepare_reference -> generate (SAME shot, non-review!)
  const baseShot = value('storyboard').shots[0];
  for (const asset of baseShot.characters) {
    await web(P + '/media/attach', { asset, use: 'portrait', base64: png });
  }
  await runner({ action: 'ack', projectId, planId: prop.plan.id, key: cmd1.key, phase: 'watch', status: 'completed' });

  const poll2 = await runner({ action: 'poll' });
  const shot1Cmd = poll2.commands.find(x => x.shot === ids[0]);
  assert.equal(shot1Cmd?.phase, 'get', '同镜从 prepare_reference 进入 generate 应复用原热任务');
  assert.equal(shot1Cmd?.taskId, 'warm-task-1');

  // Now complete shot 1 generate by attaching video -> next step for shot 1 is blind review (auditorIsolation=true)
  const ackG2 = await runner({ action: 'ack', projectId, planId: prop.plan.id, key: shot1Cmd.key, phase: 'get', revision: 2 });
  await runner({ action: 'ack', projectId, planId: prop.plan.id, key: ackG2.next.key, phase: 'send', runId: 'run-gen' });
  const res1 = await agent('record_generation', { projectId, action: 'reserve', planId: prop.plan.id, episode: 1, shot: ids[0], use: 'video', operationId: 'res-s1' });
  await agent('record_generation', { projectId, action: 'submitted', generationId: res1.generation.id, jobId: 'vid-j1' });
  const mp4 = makeMp4(c.dir, 's1');
  await agent('attach_media', { projectId, episode: 1, shot: ids[0], use: 'video', generationId: res1.generation.id, base64: mp4 });
  await runner({ action: 'ack', projectId, planId: prop.plan.id, key: shot1Cmd.key, phase: 'watch', status: 'completed' });

  const poll3 = await runner({ action: 'poll' });
  const revCmd = poll3.commands.find(x => x.shot === ids[0]);
  assert.equal(revCmd?.phase, 'create', '进入独立盲审必须新开隔离任务，严禁复用创作会话');
  assert.equal(revCmd?.retireTaskId, 'warm-task-1', '切入盲审时旧任务应随新派发归档');
});

test('单镜 LLM Token 熔断上限：超限时在重拍阶段自动择优兜底，阻断 20M+ 无尽烧币', async t => {
  const c = await setup(t, 'lean-token-cap');
  const { agent, web, projectId, P, svc } = c;
  await web(P + '/grants', { capability: 'video', provider: 'mcp:mivo-tool' });
  const polRes = await web(P + '/policies', {
    retryPolicy: { shotChances: 5, fallbackToBestOnExhaust: true },
    planDefaults: { parallelShots: 1, maxTokensPerShot: 500000, maxTokensPerEpisode: 10000000 }
  });
  assert.equal(polRes.status, 200, JSON.stringify(polRes.data));
  const ids = await seedEpisode(c, [{ first_frame_source: 'independent' }]);
  const prop = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1, maxInitial: 1, maxRetakes: 4 });
  await web(`${P}/plans/${prop.plan.id}/control`, { action: 'start' });

  // Take 1 fails review
  const res1 = await agent('record_generation', { projectId, action: 'reserve', planId: prop.plan.id, episode: 1, shot: ids[0], use: 'video', operationId: 'res-tok1' });
  assert.ok(res1.generation?.id, JSON.stringify(res1));
  await agent('record_generation', { projectId, action: 'submitted', generationId: res1.generation.id, jobId: 'vid-tok1' });
  const mp4 = makeMp4(c.dir, 'tok1');
  const att1 = await agent('attach_media', { projectId, episode: 1, shot: ids[0], use: 'video', generationId: res1.generation.id, base64: mp4 });
  await agent('inspect_review_media', { projectId, mediaId: att1.media.id });
  const rev1 = await agent('record_review', {
    projectId, mediaId: att1.media.id,
    observedAction: '测试画面动作',
    heardLine: '无台词',
    tailState: '稳定结尾',
    checks: {
      visual: { conclusion: 'pass', evidence: '0.2s 清晰' },
      action: { conclusion: 'fail', evidence: '0.5s 动作偏慢' },
      continuity: { conclusion: 'pass', evidence: '0.0s 衔接正常' },
      pacing: { conclusion: 'pass', evidence: '1.0s 节奏正常' },
      sound: { conclusion: 'pass', evidence: '0.5s 音画正常' }
    }
  });
  assert.equal(rev1.review?.outcome, 'fail', JSON.stringify(rev1));

  // Record 600K tokens on shot 1 (>= 500K maxTokensPerShot)
  const stBefore = await agent('production_plan', { projectId, action: 'status', planId: prop.plan.id, includeDetails: true });
  const startedMs = Date.parse(stBefore.plan.started);
  const proj = openProject(path.join(c.dir, '省流剧'), { now: () => startedMs + 5000 });
  t.after(() => { try { proj.close(); } catch {} });
  proj.media.recordTurnUsage({
    key: 'burn-shot-1',
    role: 'worker',
    reason: 'completed',
    targets: [{ episode: 1, shot: ids[0], stage: 'generation' }],
    usage: { inputTokens: 100000, outputTokens: 20000, cacheReadTokens: 480000 },
    parts: [{ target: 0, usage: { inputTokens: 100000, outputTokens: 20000, cacheReadTokens: 480000 } }]
  });

  const st = await agent('production_plan', { projectId, action: 'status', planId: prop.plan.id, includeDetails: true });
  assert.equal(st.steps[0].state, 'done', '触发单镜 Token 熔断后应自动择优采纳最佳候选而非继续重拍: ' + JSON.stringify({ status: st.status, cost: st.cost, stepCost: st.steps[0].cost, pol: proj.policy('planDefaults').maxTokensPerShot }));
  assert.equal(st.steps[0].degraded?.reason, 'token_budget_shot');
});

test('Cindy 插件 main.js 对普通计划任务同样透传 cmd.route', () => {
  const src = fs.readFileSync(path.resolve('plugins/cindy/main.js'), 'utf8');
  const idx = src.indexOf('const createOpts = readBack');
  assert.ok(idx > 0);
  const block = src.slice(idx, idx + 450);
  const matches = block.match(/\.\.\.\(cmd\.route && \{ route: cmd\.route \}\)/g) || [];
  assert.equal(matches.length, 2, 'readBack 与普通 plan worker 两条分支都必须透传 cmd.route');
});

test('批量盲审 (review_batch) + handoffOnly 极简交片回执 + prepare_generation 噪声剥离', async t => {
  const c = await setup(t, 'lean-review-batch');
  const { agent, agentRaw, web, runner, projectId, P } = c;
  assert.equal(DEFAULT_POLICIES.planDefaults.reviewBatchSize, 3);
  assert.equal(DEFAULT_POLICIES.planDefaults.machineAutoFail, true);

  await web('/perception/models', {
    host: 'cindy',
    models: [
      { providerId: 'google', modelId: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', modalities: ['image', 'audio', 'video'], supportsFastMode: true, efforts: ['low', 'medium'] },
      { providerId: 'anthropic', modelId: 'claude-sonnet-4', label: 'Claude Sonnet 4', modalities: ['image'], efforts: ['low', 'medium', 'high'] },
      { providerId: 'anthropic', modelId: 'claude-opus-4', label: 'Claude Opus 4', modalities: ['image'], efforts: ['medium', 'high'] }
    ]
  });
  await web(P + '/grants', { capability: 'video', provider: 'mcp:mivo-tool' });
  await web(P + '/policies', {
    planDefaults: { parallelShots: 3, reviewBatchSize: 3, workerModelRouting: 'tiered', runMode: 'background' }
  });
  const ids = await seedEpisode(c, [
    { first_frame_source: 'independent' },
    { first_frame_source: 'independent' },
    { first_frame_source: 'independent' }
  ]);

  // prepare_generation compact MCP text drops disabled previzDecision, unused shotTier & duplicate next
  const prepRaw = await agentRaw('prepare_generation', { projectId, episode: 1, shot: ids[0], use: 'video' });
  const prepCompact = JSON.parse(prepRaw.result.content[0].text);
  assert.equal(prepCompact.previzDecision, undefined, 'disabled 白模策略不应继续占 prepare_generation 精简回执 Token');
  assert.equal(prepCompact.shotTier, undefined, '非 2.5D 镜头不应下发冗余 shotTier');
  assert.equal(prepCompact.next, undefined, '有 guidance 时应剥离重复 next');

  const prop = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1, maxInitial: 3, maxRetakes: 1 });
  await runner({ action: 'poll' });
  await web(`${P}/plans/${prop.plan.id}/control`, { action: 'start', runner: 'cindy' });

  // Attach 3 videos with inspect=true + handoffOnly=true (generation worker receives tiny receipt, handoff JSON written to disk)
  const attachedIds = [];
  for (let i = 0; i < 3; i++) {
    const res = await agent('record_generation', { projectId, action: 'reserve', planId: prop.plan.id, episode: 1, shot: ids[i], use: 'video', operationId: `rb-res-${i}` });
    await agent('record_generation', { projectId, action: 'submitted', generationId: res.generation.id, jobId: `rb-job-${i}` });
    const mp4 = makeMp4(c.dir, `rb-${i}`, 440 + i * 40);
    const attRaw = await agentRaw('attach_media', {
      projectId, episode: 1, shot: ids[i], use: 'video',
      generationId: res.generation.id, base64: mp4, inspect: true, handoffOnly: true
    });
    const attCompact = JSON.parse(attRaw.result.content[0].text);
    assert.equal(attCompact.inspection?.handoffOnly, true);
    assert.ok(attCompact.inspection?.handoffFile && fs.existsSync(attCompact.inspection.handoffFile), 'handoffOnly 仍应落盘 review-handoff-v2 交接包');
    assert.equal(attCompact.inspection?.checklist, undefined, 'handoffOnly 绝不向即将退出的出片 Worker 灌入冗长 checklist');
    assert.equal(attCompact.inspection?.context, undefined);
    attachedIds.push(attCompact.media.id);
  }

  // Compact production_plan strips internal reviewBatches
  const planRaw = await agentRaw('production_plan', { projectId, action: 'status', planId: prop.plan.id });
  const planCompact = JSON.parse(planRaw.result.content[0].text);
  assert.equal(planCompact.reviewBatches, undefined, 'MCP 精简回执不应暴露内部 reviewBatches');

  // Plan runner collapses all 3 pending blind reviews into 1 isolated balanced-tier review_batch worker!
  const poll = await runner({ action: 'poll' });
  assert.equal(poll.commands.length, 1, JSON.stringify(poll.commands));
  assert.equal(poll.commands[0].action, 'review_batch');
  assert.deepEqual(poll.commands[0].shots, ids);
  assert.deepEqual(poll.commands[0].mediaIds, attachedIds);
  assert.equal(poll.commands[0].routeTier, 'balanced');
  assert.match(poll.commands[0].text, /批量独立盲审/);
  assert.match(poll.commands[0].text, /handoff=/);
  assert.match(poll.commands[0].title, /批量盲审第 1\/2\/3 镜/);

  // Fast tier check for image review_batch
  const imgRb = selectWorkerModelRoute({
    action: 'review_batch', use: 'first_frame',
    catalogModels: [
      { providerId: 'google', modelId: 'gemini-2.5-flash', modalities: ['image', 'audio', 'video'], supportsFastMode: true },
      { providerId: 'anthropic', modelId: 'claude-sonnet-4', modalities: ['image'] }
    ]
  });
  assert.equal(imgRb.tier, 'fast');
});

test('零 Token L1 机器硬伤自动判退：纯黑废片在 attach_media 直接判 fail，跳过 LLM 盲审直入返修', async t => {
  const c = await setup(t, 'lean-l1-autofail');
  const { agent, web, projectId, P } = c;
  await web(P + '/grants', { capability: 'video', provider: 'mcp:mivo-tool' });
  const ids = await seedEpisode(c, [{ first_frame_source: 'independent' }]);
  const prop = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1, maxInitial: 1, maxRetakes: 2 });
  await web(`${P}/plans/${prop.plan.id}/control`, { action: 'start' });

  const res = await agent('record_generation', { projectId, action: 'reserve', planId: prop.plan.id, episode: 1, shot: ids[0], use: 'video', operationId: 'black-res' });
  await agent('record_generation', { projectId, action: 'submitted', generationId: res.generation.id, jobId: 'black-job' });

  // Synthesize a 2-second high-frequency flicker video (triggers M24 block -> L1 shortCircuit)
  const flickerFile = path.join(c.dir, 'flicker.mp4');
  execFileSync(locate().ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:size=360x640:rate=24:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-vf', "geq=lum='if(lt(mod(T,1.0),0.5),16,235)':cb=128:cr=128",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', flickerFile
  ]);
  const att = await agent('attach_media', {
    projectId, episode: 1, shot: ids[0], use: 'video',
    generationId: res.generation.id, base64: fs.readFileSync(flickerFile).toString('base64'),
    inspect: true, handoffOnly: true
  });
  assert.equal(att.inspection?.shortCircuit, true, '高频闪烁废片应触发 L1 shortCircuit');
  assert.equal(att.machineAutoFailed, true, '命中 L1 硬伤应零 Token 自动判退');
  assert.equal(att.review?.outcome, 'fail');
  assert.equal(att.review?.method, 'machine-l1-short-circuit');

  // Plan immediately advances to retake generate (skips LLM blind review completely!)
  const st = await agent('production_plan', { projectId, action: 'status', planId: prop.plan.id, includeDetails: true });
  assert.equal(st.next?.action, 'generate', '自动判退后应跳过盲审直接进入返修 generate，而不是再派 review');
});
