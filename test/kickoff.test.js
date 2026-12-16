import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { locate } from '../packages/media/tools.js';
import { writingGuide } from '../packages/production/guides.js';
import { receiptGuidance } from '../apps/service/tool-guidance.js';

const PNG_A = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PNG_B = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function setup(t, name) {
  let clock = 1_700_000_000_000;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-' + name + '-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50, presenceMs: 400, now: () => clock });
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
  const created = (await web('/projects/create', { path: path.join(dir, '作品'), title: '引导测试' })).data;
  const pollCindy = () => fetch(svc.url + '/api/cindy-runner', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'poll' })
  }).then(r => r.json());
  return { dir, svc, agent, web, pollCindy, cookie, projectId: created.projectId, projectPath: created.path, P: `/projects/${created.projectId}` };
}

test('P0: 项目防中断策略联动 shotChances、首帧三态、本地素材模式、白模阈值与计划默认额度', async t => {
  const { agent, web, projectId, projectPath, P } = await setup(t, 'p0-policies');
  const shot = { ...writingGuide('storyboard').example.shots[0], characters: ['林夏'], prop_refs: [], scene_view: '', duration: 5 };
  const assets = await agent('save_content', { kind: 'assets',  projectId, value: writingGuide('assets').example, expectedBase: null, operationId: 'assets-1' });
  assert.ok(assets.id, JSON.stringify(assets));
  await web(`${P}/revisions/${assets.id}/approve`, { operationId: 'approve-assets' });
  const board = await agent('save_content', { kind: 'storyboard', 
    projectId, episode: 1,
    value: { shots: [{ ...shot, seq: 1, first_frame_source: 'independent' }, { ...shot, seq: 2, first_frame_source: 'previous_tail' }] },
    expectedBase: null, operationId: 'board-1'
  });
  assert.ok(board.id, JSON.stringify(board));
  await web(`${P}/revisions/${board.id}/approve`, { operationId: 'approve-board' });

  // 1. strict_local_only: 缺少定妆照时不返回 AI 生图/授权选项
  await web(`${P}/policies`, { localAssetPolicy: { mode: 'strict_local_only' } });
  const strictShot = await agent('get_media', { scope: 'shot',  projectId, episode: 1, shot: 1 });
  assert.equal(strictShot.preparation.owner, 'user');
  assert.match(strictShot.preparation.route.reason, /严格使用本地素材/);
  assert.equal(strictShot.preparation.options.some(o => o.consent || /^生成/.test(o.label)), false);

  // 2. prefer_local + conflict=latest: 多份同名文件自动取最新，不中断选文件
  await web(`${P}/policies`, { localAssetPolicy: { mode: 'prefer_local', conflict: 'latest' } });
  fs.mkdirSync(path.join(projectPath, '参考图'), { recursive: true });
  fs.writeFileSync(path.join(projectPath, '林夏.png'), Buffer.from(PNG_A, 'base64'));
  fs.writeFileSync(path.join(projectPath, '参考图', '林夏.png'), Buffer.from(PNG_B, 'base64'));
  const latestShot = await agent('get_media', { scope: 'shot',  projectId, episode: 1, shot: 1 });
  assert.equal(latestShot.preparation.owner, 'agent');
  assert.equal(latestShot.preparation.tool, 'attach_media');

  // 采纳定妆照后测试首帧三态与出片次数
  const portrait = await agent('attach_media', { projectId, asset: '林夏', use: 'portrait', base64: PNG_A, operationId: 'port-1' });
  await web(`${P}/media/${portrait.media.id}/decide`, { verdict: 'approve', operationId: 'port-ok' });

  // 3. firstFramePolicy=independent_only: 第 1 镜需首帧，第 2 镜接尾帧跳过首帧
  await web(`${P}/policies`, { firstFramePolicy: { mode: 'independent_only' } });
  assert.equal((await agent('prepare_generation', { projectId, episode: 1, shot: 1, use: 'first_frame' })).use, 'first_frame');
  const skipFrame = await agent('prepare_generation', { projectId, episode: 1, shot: 2, use: 'first_frame' });
  assert.equal(skipFrame.error.code, 'CONFLICT');
  assert.match(skipFrame.error.message, /仅对独立起幅镜头生成首帧图/);
  const shot2Guide = (await agent('get_media', { scope: 'shot',  projectId, episode: 1, shot: 2 })).guidance;
  assert.equal(shot2Guide.args.use, 'video');

  // 4. retryPolicy.shotChances: 支持将单镜自主上限调到 5（突破默认 3 次）或收紧到 1
  await web(`${P}/policies`, { retryPolicy: { shotChances: 5 }, firstFramePolicy: { mode: 'off' } });
  await agent('manage_project', {
    projectId, action: 'grant_routing',
    grants: [{ capability: 'video', provider: 'mcp:mivo-tool' }],
    userConfirmation: '允许发往 mivo-tool。', operationId: 'grant-v'
  });
  for (let i = 1; i <= 4; i++) {
    const res = await agent('record_generation', { projectId, episode: 1, shot: 1, use: 'video', action: 'reserve', operationId: 'gen-' + i });
    assert.equal(res.budget.limit, 5);
    assert.equal(res.budget.used, i);
    await agent('record_generation', { projectId, generationId: res.generation.id, action: 'failed', reason: '内容不合格', retryable: false, operationId: 'fail-' + i });
  }

  // 5. planDefaults: 未传 maxRetakes 与 voiceMode 时自动继承项目默认策略
  await web(`${P}/policies`, { planDefaults: { maxRetakesMode: 'half', voiceMode: 'local' } });
  const plan = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1 });
  assert.equal(plan.plan.spec.maxRetakes, 1); // ceil(2 / 2) = 1
  assert.equal(plan.plan.spec.voiceMode, 'local');

  // 6. previzPolicy: 阈值与禁用开关影响 tool-guidance
  const failedCand = { id: 'v1', kind: 'video', state: 'candidate', reviews: [{ outcome: 'fail', note: '站位遮挡错误' }] };
  const baseShot = { id: 's1', seq: 1, shotOptions: { firstFrame: false, previzStill: false }, previz: { kit: { blender: '/usr/bin/blender' } }, uses: { video: { versions: [failedCand], generations: [] } } };
  assert.equal(receiptGuidance('get_media', { scope: 'shot',  projectId, episode: 1, shot: 's1' }, { ...baseShot, previzPolicy: { videoMode: 'on_failure', spatialFailThreshold: 1 } }).tool, 'get_media');
  assert.equal(receiptGuidance('get_media', { scope: 'shot',  projectId, episode: 1, shot: 's1' }, { ...baseShot, previzPolicy: { videoMode: 'disabled', spatialFailThreshold: 1 } }).tool, 'prepare_generation');
});

test('P1/P2: 开局规划服务、Web 向导资源、MCP kickoff_inspect/apply、分集采纳与自带素材自动匹配', async t => {
  const { svc, agent, web, cookie, projectId, P } = await setup(t, 'kickoff-e2e');

  // 1. 静态资源与 preflight 接口可用
  const pre = await web('/kickoff/preflight');
  assert.equal(pre.status, 200);
  assert.ok(pre.data.presets.some(p => p.id === 'managed_fast'));
  const jsRes = await fetch(svc.url + '/kickoff-wizard.js', { headers: { cookie } });
  assert.equal(jsRes.status, 200);
  assert.match(await jsRes.text(), /export async function kickoffWizard/);

  // 2. MCP kickoff_inspect 探测到未授权路由和缺剧本提醒
  const inspected = await agent('manage_project', { projectId, action: 'kickoff_inspect' });
  assert.equal(inspected.policies.kickoff.completed, false);
  assert.ok(inspected.missingDecisions.some(d => d.kind === 'grant' && d.capability === 'image'));
  assert.ok(inspected.missingDecisions.some(d => d.kind === 'intake_missing'));

  // 3. 未传 userConfirmation 调用 kickoff_apply 应被拒绝
  const denied = await agent('manage_project', { projectId, action: 'kickoff_apply', preset: 'managed_fast', operationId: 'no-conf' });
  assert.equal(denied.error.code, 'INVALID');

  // 4. 通过 kickoff_apply 一次性完成：预设 + 重拍上限 + 授权 + 初始偏好 + 原稿自动分集采纳 + 自带素材打标 + 创建并启动计划
  const scriptText = '第 1 集\n【场景1：院门外 日 外】\n△ 老陈推开院门。\n老陈：今天早点收工。\n\n第 2 集\n【场景1：客厅 夜 内】\n△ 老陈坐下喝茶。\n老陈：明天再说。\n';
  await agent('complete_task', { projectId, action: 'confirm_plan' }); // 开局确认卡先给用户看过
  const applied = await agent('manage_project', {
    projectId,
    action: 'kickoff_apply',
    preset: 'precision_control',
    policies: {
      retryPolicy: { shotChances: 6 },
      previzPolicy: { videoMode: 'disabled' }
    },
    grants: [
      { capability: 'image', provider: 'mcp:mivo-tool', allowed: true },
      { capability: 'video', provider: 'mcp:mivo-tool', allowed: true }
    ],
    preferences: [
      { stage: 'storyboard', rule: '人物入画前先给环境交代镜头' }
    ],
    intake: {
      originals: [{ name: '测试剧本.txt', text: scriptText, adoptEpisodes: true }],
      supplied: [{ name: 'hero_ref.png', base64: PNG_A, role: 'portrait', assetName: '老陈' }]
    },
    initialPlan: { create: true, template: 'prepare', start: true, runner: 'manual' },
    userConfirmation: '按精修把控版配置，单镜6次，关闭白模，导入剧本和老陈参考图并启动准备计划。',
    operationId: 'kickoff-apply-1'
  });

  assert.equal(applied.policies.kickoff.completed, true);
  assert.equal(applied.policies.kickoff.preset, 'precision_control');
  assert.equal(applied.policies.retryPolicy.shotChances, 6);
  assert.equal(applied.policies.previzPolicy.videoMode, 'disabled');
  assert.equal(applied.routing.effective.image.ok, true);
  assert.equal(applied.routing.effective.video.ok, true);
  assert.equal(applied.intakeReceipts.episodes.length, 2);
  assert.equal(applied.overview.episodes.find(e => e.no === 1).script, 'done');
  assert.equal(applied.overview.episodes.find(e => e.no === 2).script, 'done');
  assert.equal(applied.createdPlan.plan.state, 'running');
  assert.equal(applied.preferences.length, 1);

  // 5. 设定库建立并采纳后，自带素材库中按规则打标的「老陈」定妆照与多视图自动认领并直接采纳（无需二次确认）
  const exampleAssets = writingGuide('assets').example;
  await agent('manage_project', {
    projectId, action: 'kickoff_apply',
    intake: { supplied: [{ name: 'hero_sheet.png', base64: PNG_B, role: 'sheet', assetName: '老陈' }] },
    userConfirmation: '补充老陈多视图', operationId: 'kickoff-apply-sheet'
  });
  const savedAssets = await agent('save_content', { kind: 'assets', 
    projectId,
    value: [...exampleAssets, { ...exampleAssets[1], name: '老陈', appearance: '男，60 岁，花白短发，粗布衣。', costume: '粗布衣，深色长裤' }],
    expectedBase: null, operationId: 'save-assets-laochen'
  });
  assert.ok(savedAssets.id, JSON.stringify(savedAssets));
  await web(`${P}/revisions/${savedAssets.id}/approve`, { operationId: 'approve-laochen' });
  const assetMedia = await agent('get_media', { scope: 'asset',  projectId });
  const laochen = assetMedia.assets.find(a => a.name === '老陈');
  assert.ok(laochen.uses.portrait.accepted, '定妆照应已自动认领并采纳');
  assert.ok(laochen.uses.sheet.accepted, '多视图应基于刚采纳的定妆照自动认领并采纳');
});

test('优化项：首帧策略接入逐镜/托管计划、人脸拦截自动降级、复杂镜头白模引导与目录扫描', async t => {
  const { dir, agent, web, projectId, P } = await setup(t, 'kickoff-optimizations');

  // 1. 本地目录扫描接口：允许白名单目录，拒绝越权目录
  const scanSrc = path.join(dir, 'scan-assets');
  fs.mkdirSync(scanSrc, { recursive: true });
  fs.writeFileSync(path.join(scanSrc, '林夏_定妆.png'), Buffer.from(PNG_A, 'base64'));
  fs.writeFileSync(path.join(scanSrc, '第1集.txt'), '【场景1：客厅】\n△林夏坐在沙发上。\n林夏：你好。\n', 'utf8');
  const scanned = await web(`${P}/kickoff/scan`, { dirPath: scanSrc });
  assert.equal(scanned.status, 200);
  assert.equal(scanned.data.originals.length, 1);
  assert.equal(scanned.data.supplied.length, 1);
  assert.equal(scanned.data.supplied[0].role, 'portrait');
  assert.equal(scanned.data.supplied[0].assetName, '林夏');
  const forbidden = await web(`${P}/kickoff/scan`, { dirPath: '/etc' });
  assert.equal(forbidden.status, 403);

  // 2. 准备已采纳设定库与两镜分镜（第 1 镜 independent 含双人复杂运镜，第 2 镜 previous_tail）
  const assets = await agent('save_content', { kind: 'assets',  projectId, value: writingGuide('assets').example, expectedBase: null, operationId: 'opt-assets' });
  await web(`${P}/revisions/${assets.id}/approve`, { operationId: 'opt-assets-ok' });
  const p1 = await agent('attach_media', { projectId, asset: '林夏', use: 'portrait', base64: PNG_A, operationId: 'p-linxia' });
  await web(`${P}/media/${p1.media.id}/decide`, { verdict: 'approve', operationId: 'p-linxia-ok' });
  const p2 = await agent('attach_media', { projectId, asset: '周衡', use: 'portrait', base64: PNG_B, operationId: 'p-zhouheng' });
  await web(`${P}/media/${p2.media.id}/decide`, { verdict: 'approve', operationId: 'p-zhouheng-ok' });
  const sc = await agent('attach_media', { projectId, asset: '客厅', use: 'portrait', base64: PNG_A, operationId: 'p-scene' });
  await web(`${P}/media/${sc.media.id}/decide`, { verdict: 'approve', operationId: 'p-scene-ok' });

  const baseShot = { ...writingGuide('storyboard').example.shots[0], prop_refs: [], scene_view: '', duration: 5 };
  const board = await agent('save_content', { kind: 'storyboard', 
    projectId, episode: 1,
    value: { shots: [
      { ...baseShot, seq: 1, characters: ['林夏', '周衡'], camera: '缓推', first_frame_source: 'independent' },
      { ...baseShot, seq: 2, characters: ['林夏'], camera: '固定', first_frame_source: 'previous_tail' }
    ] },
    expectedBase: null, operationId: 'opt-board'
  });
  await web(`${P}/revisions/${board.id}/approve`, { operationId: 'opt-board-ok' });

  // 3. 开启 independent_only + autoAdvanceAfterPass + complex_shots + retry_no_face + 外发授权
  await agent('complete_task', { projectId, action: 'confirm_plan' }); // 开局确认卡先给用户看过
  await agent('manage_project', {
    projectId, action: 'kickoff_apply',
    policies: {
      firstFramePolicy: { mode: 'independent_only', autoAdvanceAfterPass: true },
      previzPolicy: { videoMode: 'complex_shots' },
      retryPolicy: { shotChances: 5, faceRejectFallback: 'retry_no_face' }
    },
    shotOptions: { firstFrame: true },
    grants: [
      { capability: 'image', provider: 'mcp:mivo-tool', allowed: true },
      { capability: 'video', provider: 'mcp:mivo-tool', allowed: true }
    ],
    userConfirmation: '启用独立起幅首帧且审片通过自动推进，复杂镜头建议白模，人脸拦截降级重试。',
    operationId: 'opt-apply'
  });

  // 4. 逐镜计划中第 1 镜先停在 first_frame；直接 reserve video 会被 PLAN_CURSOR 拒绝
  const draft = await agent('production_plan', { projectId, action: 'propose', template: 'shots', episode: 1 });
  await agent('production_plan', {
    projectId, action: 'confirm', controlAction: 'start', planId: draft.plan.id,
    maxInitial: 2, maxRetakes: 2, userConfirmation: '开始逐镜计划', operationId: 'opt-start'
  });
  const st1 = await agent('production_plan', { projectId, action: 'status', planId: draft.plan.id });
  assert.equal(st1.next.use, 'first_frame');
  const badVideoReserve = await agent('record_generation', { projectId, planId: draft.plan.id, episode: 1, shot: 1, use: 'video', action: 'reserve', operationId: 'bad-v' });
  assert.equal(badVideoReserve.error.code, 'PLAN_CURSOR');

  // 预留并交回 first_frame，审片通过后自动进入 video（不需人工点采纳，且不占视频额度）
  const ffRes = await agent('record_generation', { projectId, planId: draft.plan.id, episode: 1, shot: 1, use: 'first_frame', action: 'reserve', operationId: 'ff-res' });
  await agent('record_generation', { projectId, generationId: ffRes.generation.id, action: 'submitted', jobId: 'j-ff', operationId: 'ff-sub' });
  const ffAtt = await agent('attach_media', { projectId, generationId: ffRes.generation.id, base64: PNG_A, operationId: 'ff-att' });
  const rev = await agent('record_review', {
    projectId, mediaId: ffAtt.media.id, method: 'playback',
    checks: {
      image: { conclusion: 'pass', evidence: '人物五官和客厅构图清晰，站位和服饰符合起幅' }
    },
    note: '首帧通过'
  });
  assert.equal(rev.review.outcome, 'pass');
  const st2 = await agent('production_plan', { projectId, action: 'status', planId: draft.plan.id });
  assert.equal(st2.next.use, 'video');

  // 5. complex_shots 标记与 prepareGeneration 的 recommended 提示
  const shot1Media = await agent('get_media', { scope: 'shot',  projectId, episode: 1, shot: 1 });
  assert.equal(shot1Media.complexShot, true);
  const prep1 = await agent('prepare_generation', { projectId, episode: 1, shot: 1, use: 'video', planId: draft.plan.id });
  assert.equal(prep1.previzDecision.mode, 'recommended');
  assert.ok(prep1.request.firstFrame?.mediaId, '通过审片的首帧候选应被带入视频准备');
  assert.ok(prep1.request.references.some(r => r.role === 'portrait'));

  // 6. 人脸拦截失败后，下一次 prepareGeneration 自动剥离写实人物参考并保留场景参考
  const vRes = await agent('record_generation', { projectId, planId: draft.plan.id, episode: 1, shot: 1, use: 'video', action: 'reserve', operationId: 'v-res-1' });
  const failed = await agent('record_generation', { projectId, generationId: vRes.generation.id, action: 'failed', reason: 'PrivacyInformation: may contain real person', operationId: 'v-fail-1' });
  assert.match(failed.next, /人脸拦截回退/);
  const prepAfterFaceReject = await agent('prepare_generation', { projectId, episode: 1, shot: 1, use: 'video', planId: draft.plan.id });
  assert.equal(prepAfterFaceReject.request.faceFallbackApplied, true);
  assert.equal(prepAfterFaceReject.request.references.some(r => r.role === 'portrait' || r.role === 'sheet'), false);
  assert.ok(prepAfterFaceReject.request.references.some(r => r.role === 'scene'));
  assert.match(prepAfterFaceReject.request.prompt, /安全降级重拍/);

  // 7. complex_shots 在 tool-guidance 中的白模引导验证
  const complexGuidance = receiptGuidance('get_media', { scope: 'shot',  projectId, episode: 1, shot: 's1' }, {
    id: 's1', seq: 1, complexShot: true, shotOptions: { firstFrame: false },
    previzPolicy: { videoMode: 'complex_shots', spatialFailThreshold: 2 },
    previz: { kit: { blender: '/usr/bin/blender' } },
    uses: { video: { versions: [], generations: [] } }
  });
  assert.equal(complexGuidance.tool, 'get_media');
  assert.equal(complexGuidance.args.includePrevizKit, true);
});

test('开局门禁：建项优先引导 kickoff_inspect，检出人工复核与未授权并支持 confirm_plan 确认卡一键解阻', async t => {
  const { dir, agent, web } = await setup(t, 'gate');
  await agent('report_host', {
    host: 'cindy',
    executionLocation: 'local',
    supports: { sessionClaim: true },
    catalog: {
      image: [{ id: 'img-cloud', providerId: 'prov1', name: 'Cloud Img', location: 'cloud' }],
      video: [{ id: 'vid-cloud', providerId: 'prov1', name: 'Cloud Vid', location: 'cloud' }]
    }
  });
  await web('/routing', { scope: 'workspace', capability: 'image', value: { method: 'host-model', host: 'cindy', modelId: 'img-cloud', providerId: 'prov1' } });
  await web('/routing', { scope: 'workspace', capability: 'video', value: { method: 'host-model', host: 'cindy', modelId: 'vid-cloud', providerId: 'prov1' } });
  await web('/routing', { scope: 'workspace', capability: 'review', value: { method: 'manual' } });

  const created = await agent('manage_project', { action: 'create',  title: '那条河', path: path.join(dir, 'river') });
  const projectId = created.projectId;
  assert.equal(created.kickoffCompleted, false);
  // 建项后不再强制弹出 6 按钮开局问卷卡，改为由 Agent 自然对话引导并直接推进写稿
  assert.equal(created.guidance.tool, 'get_writing_guide');
  assert.match(created.guidance.message, /自然语言/);

  const projInfo = await agent('get_plan', { projectId, includeOverview: true });
  assert.ok(projInfo.next);
  assert.ok(projInfo.guidance);

  const inspected = await agent('manage_project', { projectId, action: 'kickoff_inspect' });
  assert.ok(inspected.missingDecisions.some(d => d.kind === 'grant' && d.capability === 'image'));
  assert.ok(inspected.missingDecisions.some(d => d.kind === 'grant' && d.capability === 'video'));
  assert.ok(inspected.missingDecisions.some(d => d.kind === 'review_manual' && d.capability === 'review'));
  assert.equal(inspected.guidance.owner, 'user');
  assert.match(inspected.guidance.message, /自然语言.*kickoff_apply/);

  // 完成前置内容直到第 1 集分镜采纳并起草整集托管制作单（复现截图状态）
  const P = '/projects/' + projectId;
  const outlineEx = writingGuide('outline').example;
  const out = await agent('save_content', { kind: 'outline', 
    projectId,
    value: { ...outlineEx, episodes: [outlineEx.episodes[0]] },
    expectedBase: null, operationId: 'g-out'
  });
  assert.ok(out.id, JSON.stringify(out));
  await web(`${P}/revisions/${out.id}/approve`, { operationId: 'ap-out' });
  const ass = await agent('save_content', { kind: 'assets',  projectId, value: writingGuide('assets').example, expectedBase: null, operationId: 'g-ass' });
  assert.ok(ass.id, JSON.stringify(ass));
  await web(`${P}/revisions/${ass.id}/approve`, { operationId: 'ap-ass' });
  const epEx = writingGuide('episode').example;
  const ep1 = await agent('save_content', { kind: 'episode',  projectId, episode: 1, ...(typeof epEx === 'string' ? { text: epEx } : { value: epEx }), expectedBase: null, operationId: 'g-ep1' });
  assert.ok(ep1.id, JSON.stringify(ep1));
  await web(`${P}/revisions/${ep1.id}/approve`, { operationId: 'ap-ep1' });
  const sbEx = writingGuide('storyboard').example.shots[0];
  const sb1 = await agent('save_content', { kind: 'storyboard', 
    projectId, episode: 1,
    value: { shots: [{ ...sbEx, prop_refs: [], scene_view: '', duration: 5, first_frame_source: 'independent' }] },
    expectedBase: null, operationId: 'g-sb1'
  });
  const apSb = await web(`${P}/revisions/${sb1.id}/approve`, { operationId: 'ap-sb1' });
  assert.equal(apSb.status, 200);

  const draft = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1 });
  assert.equal(draft.plan.state, 'draft');
  assert.equal(draft.guidance.tool, 'complete_task');
  assert.equal(draft.guidance.args.action, 'confirm_plan');
  const planView = await agent('get_plan', { projectId });
  assert.equal(planView.guidance.tool, 'complete_task');
  assert.equal(planView.guidance.args.action, 'confirm_plan');

  // 对话中调用 confirm_plan 返回可点击确认卡
  const blockerCard = await agent('complete_task', { projectId, action: 'confirm_plan', planId: draft.plan.id });
  assert.ok(blockerCard.choiceCard);
  assert.match(blockerCard.choiceCard.message, /严格本地|外发|人工复核/);
  // 卡上只问档位：每个档位按钮都同时完成授权，并就在当前对话里启动这份草稿制作单
  assert.match(blockerCard.choiceCard.options[0].label, /全自动导演/);
  const advancedOpt = blockerCard.choiceCard.options.find(o => o.send.includes('preset="managed_fast"'));
  assert.match(advancedOpt.send, /grantEffectiveDefaults=true, clearManualReview=true/);
  assert.ok(advancedOpt.send.includes(`planId="${draft.plan.id}", action="confirm", controlAction="start", runner="chat"`));

  // 用户点选后执行 kickoff_apply(grantEffectiveDefaults + clearManualReview)，一次性消除外发阻塞和 manual 阻塞
  const applied = await agent('manage_project', {
    projectId,
    action: 'kickoff_apply',
    tier: 'advanced',
    grantEffectiveDefaults: true,
    clearManualReview: true,
    userConfirmation: '我明确确认采用进阶版并授权当前模型外发，改用 Agent 本机读片核验',
    operationId: 'op-kickoff-fix'
  });
  assert.equal(applied.policies.kickoff.completed, true);
  assert.equal(applied.routing.effective.review.chain.includes('host-evidence'), true);
  assert.equal(applied.routing.effective.image.ok, true);
  assert.equal(applied.routing.effective.video.ok, true);

  // 解阻后 confirm_plan 转为纯启动确认卡，并可顺利启动托管计划
  const readyCard = await agent('complete_task', { projectId, action: 'confirm_plan', planId: draft.plan.id });
  assert.equal(readyCard.choiceCard.options[0].label, '确认并启动（就在这个对话里连续制作）');
  assert.ok(!readyCard.choiceCard.options.some(o => o.send.includes('runner="cindy"')), '没选后台挂机时不出现另开任务的选项');
  const started = await agent('production_plan', {
    projectId, planId: draft.plan.id, action: 'confirm', controlAction: 'start',
    runner: 'chat', userConfirmation: '确认启动制作单', operationId: 'op-start-clean'
  });
  assert.equal(started.plan.state, 'running');
  assert.equal(started.runner.mode, 'chat');
  // 用户在高级设置里打开后台挂机后，卡上才出现另开任务的选项，并排在前面
  await web(`${P}/plans/${draft.plan.id}/control`, { action: 'pause' });
  await web(`${P}/policies`, { planDefaults: { runMode: 'background' } });
  const bgCard = await agent('complete_task', { projectId, action: 'confirm_plan', planId: draft.plan.id, reissue: true });
  assert.match(bgCard.choiceCard.options[0].label, /后台挂机/);
  assert.ok(bgCard.choiceCard.options[0].send.includes('runner="cindy"'));
  assert.ok(bgCard.choiceCard.options[1].send.includes('runner="chat"'));
  assert.ok(!started.blockers.some(b => b.reason === 'manual_review' || b.reason === 'PRIVACY_BLOCKED'));
});

test('开局细分与前移策略：首帧白模与视频白模解耦、试拍/首拍配额自动匹配、设定多视图与机位降级、里程碑审核与画幅', async t => {
  const { svc, agent, web, projectId, P } = await setup(t, 'kickoff-decoupled');
  const { formatFor } = await import('../packages/media/compose.js');
  assert.equal(formatFor('final', 'landscape').width, 1280);
  assert.equal(formatFor('final', 'landscape').height, 720);
  assert.equal(formatFor('final', 'square').width, 720);

  // 配置 Seedance 1.x（不支持参考视频）
  await agent('report_host', {
    host: 'cindy', executionLocation: 'local', supports: { sessionClaim: true, autoClaim: true },
    catalog: {
      video: [{ id: 'seedance-1.0', providerId: 'mivo', name: 'Seedance 1.0', location: 'cloud' }],
      image: [{ id: 'img-ref', providerId: 'mivo', name: 'Img Ref', location: 'cloud' }]
    }
  });
  await web('/routing', { scope: 'project', projectId, capability: 'video', value: { method: 'host-model', host: 'cindy', modelId: 'seedance-1.0', providerId: 'mivo' } });
  await web('/routing', { scope: 'project', projectId, capability: 'image', value: { method: 'host-model', host: 'cindy', modelId: 'img-ref', providerId: 'mivo' } });

  // 1. 应用首帧构图锁位版（关闭视频白模，但开启首帧图+首帧白模），不应报 previz_model_conflict
  await agent('complete_task', { projectId, action: 'confirm_plan' }); // 开局确认卡先给用户看过
  const applied = await agent('manage_project', {
    projectId, action: 'kickoff_apply',
    preset: 'first_frame_calibrated',
    policies: {
      firstFramePolicy: { mode: 'independent_only', stillMode: 'complex_shots' },
      assetPrepPolicy: { sheetMode: 'lead_only', sceneViewMode: 'main_only' },
      planDefaults: { maxInitialMode: 'match_board', sampleMode: 'first', reviewMode: 'milestones', aspectRatio: 'landscape' }
    },
    grantEffectiveDefaults: true,
    userConfirmation: '启用首帧与静态白模并关闭视频白模，设置里程碑审稿与横屏画幅。',
    operationId: 'op-decoupled'
  });
  assert.equal(applied.shotOptions.firstFrame, true);
  assert.equal(applied.shotOptions.previzStill, true);
  assert.equal(applied.policies.previzPolicy.videoMode, 'disabled');
  assert.equal(applied.policies.firstFramePolicy.stillMode, 'complex_shots');
  assert.equal(applied.policies.planDefaults.aspectRatio, 'landscape');
  assert.equal(applied.missingDecisions.some(d => d.kind === 'previz_model_conflict'), false);

  // 2. 验证复杂首帧镜仍提示首帧白模图，普通首帧镜不需要首帧白模，且禁用视频白模绝不关闭首帧
  const complexGuidance = receiptGuidance('get_media', { scope: 'shot',  projectId, episode: 1, shot: 's1' }, {
    id: 's1', seq: 1, complexShot: true,
    shotOptions: { firstFrame: true, previzStill: true },
    firstFramePolicy: { mode: 'independent_only', stillMode: 'complex_shots' },
    previzPolicy: { videoMode: 'disabled' },
    previz: { kit: { blender: '/fake/blender' } }, uses: { first_frame: { versions: [], generations: [] }, video: { versions: [], generations: [] } }
  });
  assert.equal(complexGuidance.tool, 'get_media');
  const simpleGuidance = receiptGuidance('get_media', { scope: 'shot',  projectId, episode: 1, shot: 's2' }, {
    id: 's2', seq: 2, complexShot: false,
    shotOptions: { firstFrame: true, previzStill: true },
    firstFramePolicy: { mode: 'independent_only', stillMode: 'complex_shots' },
    previzPolicy: { videoMode: 'disabled' },
    previz: { kit: { blender: '/fake/blender' } }, uses: { first_frame: { versions: [], generations: [] }, video: { versions: [], generations: [] } }
  });
  assert.equal(simpleGuidance.tool, 'prepare_generation');

  // 3. reviewMode = milestones：大纲停在待审核，剧本在开启 autoAdvance 时自动推进
  const prepPlan = await agent('production_plan', { projectId, action: 'propose', template: 'prepare', autoAdvance: true });
  await agent('production_plan', {
    projectId, action: 'confirm', controlAction: 'start', planId: prepPlan.plan.id,
    maxCalls: 6, userConfirmation: '启动筹备计划', operationId: 'start-prep'
  });
  const outlineTask = await agent('manage_tasks', { action: 'claim',  projectId });
  await agent('complete_task', {
    projectId, taskId: outlineTask.task.id, leaseToken: outlineTask.leaseToken,
    inputBase: outlineTask.context.inputBase, content: JSON.stringify(writingGuide('outline').example),
    operationId: 'deliver-out'
  });
  const afterOutline = await agent('production_plan', { projectId, action: 'status', planId: prepPlan.plan.id });
  assert.equal(afterOutline.steps.find(s => s.key === 'outline').state, 'review', 'milestones 模式下大纲应停下等人工采纳');
  assert.equal(afterOutline.status.kind, 'waiting_author');

  const outRev = (await agent('get_content', { kind: 'outline',  projectId })).revisions[0];
  await web(`${P}/revisions/${outRev.id}/approve`, { operationId: 'ok-out' });
  const beforeAssets = await agent('production_plan', { projectId, action: 'status', planId: prepPlan.plan.id });
  const epTaskId = beforeAssets.steps.find(s => s.key === 'episode:1').task.id;
  const epTask = await agent('manage_tasks', { action: 'claim',  projectId, taskId: epTaskId });
  assert.equal(epTask.task.kind, 'episode');
  await agent('complete_task', {
    projectId, taskId: epTask.task.id, leaseToken: epTask.leaseToken,
    inputBase: epTask.context.inputBase, content: writingGuide('episode').example.script,
    operationId: 'deliver-ep'
  });
  const afterEp = await agent('production_plan', { projectId, action: 'status', planId: prepPlan.plan.id });
  assert.equal(afterEp.steps.find(s => s.key === 'episode:1').state, 'done', 'milestones 模式下剧本自检过即自动推进');
  const baseAssets = writingGuide('assets').example.map(a =>
    a.type === 'scene' && a.name === '客厅'
      ? { ...a, views: [{ name: '正打', description: '从门口看向沙发区，同一米色沙发与左墙窄窗。' }] }
      : a
  );
  const assets = await agent('save_content', { kind: 'assets',  projectId, value: baseAssets, expectedBase: null, operationId: 'a-ok' });
  await web(`${P}/revisions/${assets.id}/approve`, { operationId: 'ok-a' });
  await web(`${P}/plans/${prepPlan.plan.id}/control`, { action: 'cancel' });

  // 4. 整集托管（按剧本开局）继承 sampleMode='first'，且 bind_board 后按实际 10 镜自动补足 maxInitial=10
  const deliv = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1 });
  assert.equal(deliv.plan.spec.sampleSeq, 1);
  assert.equal(deliv.plan.spec.autoMatchInitial, true);
  await agent('production_plan', {
    projectId, action: 'confirm', controlAction: 'start', planId: deliv.plan.id,
    userConfirmation: '启动整集托管', operationId: 'start-deliv'
  });

  const exShot = writingGuide('storyboard').example.shots[0];
  const tenShots = Array.from({ length: 10 }, (_, i) => ({
    ...exShot,
    seq: i + 1,
    framing: i === 0 ? '全景' : (i % 2 === 0 ? '近景' : '特写'),
    scene: '客厅',
    scene_view: '正打',
    prop_refs: [],
    first_frame_source: i === 0 ? 'independent' : 'previous_tail',
    line: i === 0 ? '我等你。' : '',
    speaker: i === 0 ? '周衡' : undefined
  }));
  // 给客厅与林夏、周衡上传定妆照，验证 main_only 跳过不存在的机位图而去触发主角林夏多视图 (sheet)
  const sceneImg = await agent('attach_media', { projectId, asset: '客厅', use: 'portrait', base64: PNG_A, operationId: 'sc-img' });
  await web(`${P}/media/${sceneImg.media.id}/decide`, { verdict: 'approve', operationId: 'sc-ok' });
  const leadImg = await agent('attach_media', { projectId, asset: '林夏', use: 'portrait', base64: PNG_B, operationId: 'lead-img' });
  await web(`${P}/media/${leadImg.media.id}/decide`, { verdict: 'approve', operationId: 'lead-ok' });
  const sideImg = await agent('attach_media', { projectId, asset: '周衡', use: 'portrait', base64: PNG_A, operationId: 'side-img' });
  await web(`${P}/media/${sideImg.media.id}/decide`, { verdict: 'approve', operationId: 'side-ok' });

  const sb = await agent('save_content', { kind: 'storyboard', 
    projectId, episode: 1, value: { shots: tenShots }, expectedBase: null, operationId: 'sb-10'
  });
  assert.ok(sb.id, JSON.stringify(sb));
  await web(`${P}/revisions/${sb.id}/approve`, { operationId: 'ok-sb10' });
  const bound = await agent('production_plan', {
    projectId, action: 'bind_board', planId: deliv.plan.id,
    scriptRevision: deliv.plan.spec.scriptRevision, revisionId: sb.id
  });
  assert.ok(bound.plan, JSON.stringify(bound));
  assert.equal(bound.plan.spec.maxInitial, 10, 'match_board 应在绑定 10 镜分镜后自动扩充首拍额度到 10');
  assert.equal(bound.next.action, 'prepare_reference');
  assert.equal(bound.next.args.use, 'sheet', 'sceneViewMode=main_only 复用主场景图后，sheetMode=lead_only 应触发主角多视图');
  assert.equal(bound.next.asset, '林夏');
});

test('一键成片前置校验（PREFLIGHT_FAILED）：阻止未授权/人工复核/预算倒挂/缺创意输入，配齐后放行并自启动计划', { skip: !locate().ffmpeg || !locate().ffprobe }, async t => {
  const { agent, web, pollCindy, projectId, P } = await setup(t, 'oneclick-preflight');
  await agent('report_host', {
    host: 'cindy', executionLocation: 'local', supports: { sessionClaim: true, autoClaim: true },
    catalog: {
      image: [{ id: 'img-a', providerId: 'mivo', name: 'Img A', location: 'cloud' }],
      video: [{ id: 'vid-a', providerId: 'mivo', name: 'Vid A', location: 'cloud' }]
    }
  });
  await web('/routing', { scope: 'workspace', capability: 'image', value: { method: 'host-model', host: 'cindy', modelId: 'img-a', providerId: 'mivo' } });
  await web('/routing', { scope: 'workspace', capability: 'video', value: { method: 'host-model', host: 'cindy', modelId: 'vid-a', providerId: 'mivo' } });
  await web('/routing', { scope: 'project', projectId, capability: 'review', value: { method: 'manual' } });

  // 1. 未授外发权 + 人工复核 -> 拒绝开启一键成片，且不得标记 kickoff.completed=true
  await agent('complete_task', { projectId, action: 'confirm_plan' }); // 开局确认卡先给用户看过
  const bad1 = await agent('manage_project', {
    projectId, action: 'kickoff_apply', preset: 'one_click_auto',
    grantEffectiveDefaults: false, clearManualReview: false,
    userConfirmation: '测试严格前置门禁', operationId: 'oc-bad-1'
  });
  assert.equal(bad1.error?.code, 'PREFLIGHT_FAILED');
  assert.ok(bad1.error.details.prereqs.blockers.some(b => b.id === 'route_image'));
  assert.ok(bad1.error.details.prereqs.blockers.some(b => b.id === 'route_review'));
  const afterBad = await agent('manage_project', { projectId, action: 'kickoff_inspect' });
  assert.equal(afterBad.policies.kickoff.completed, false);
  assert.equal(afterBad.oneClickPrereqs.ready, false);

  // 2. 整剧调用预算 < 单集调用预算 -> 拒绝
  const bad2 = await web(`${P}/kickoff`, {
    preset: 'one_click_auto',
    grantEffectiveDefaults: true,
    clearManualReview: true,
    policies: { retryPolicy: { shotChances: 4 }, planDefaults: { episodeMaxCalls: 80, totalMaxCalls: 40 } }
  });
  assert.equal(bad2.status, 409);
  assert.equal(bad2.data.error?.code, 'PREFLIGHT_FAILED');
  assert.ok(bad2.data.error.details.prereqs.blockers.some(b => b.id === 'budget_ceiling'));

  // 3. 缺创意输入且要求立即 start -> 拒绝
  const bad3 = await web(`${P}/kickoff`, {
    preset: 'one_click_auto',
    grantEffectiveDefaults: true,
    clearManualReview: true,
    policies: { retryPolicy: { shotChances: 4 }, planDefaults: { episodeMaxCalls: 30, totalMaxCalls: 90 } },
    initialPlan: { create: true, template: 'auto', start: true }
  });
  assert.equal(bad3.status, 409);
  assert.equal(bad3.data.error?.code, 'PREFLIGHT_FAILED');
  assert.ok(bad3.data.error.details.prereqs.blockers.some(b => b.id === 'creative_intake'));

  // 4. 补齐创意简报与合理预算后一次通过，并自动创建与启动 prepare 计划 + 挂上 cindy runner
  await pollCindy();
  const okRes = await web(`${P}/kickoff`, {
    preset: 'one_click_auto',
    grantEffectiveDefaults: true,
    clearManualReview: true,
    policies: { retryPolicy: { shotChances: 4 }, planDefaults: { episodeMaxCalls: 30, totalMaxCalls: 90 } },
    intake: { guidedBrief: { concept: '两集现代科幻悬疑微短剧，主角追查失踪信号', style: '冷调电影感' } },
    initialPlan: { create: true, template: 'auto', start: true }
  });
  assert.equal(okRes.status, 200, JSON.stringify(okRes.data));
  assert.equal(okRes.data.policies.kickoff.completed, true);
  assert.equal(okRes.data.policies.planDefaults.oneClickAuto, true);
  assert.equal(okRes.data.policies.retryPolicy.shotChances, 4);
  assert.equal(okRes.data.policies.planDefaults.episodeMaxCalls, 30);
  assert.equal(okRes.data.policies.planDefaults.totalMaxCalls, 90);
  assert.equal(okRes.data.oneClickPrereqs.ready, true);
  assert.equal(okRes.data.createdPlan?.plan?.state, 'running');
  assert.equal(okRes.data.createdPlan?.plan?.template, 'prepare');
  // 默认就在发起的对话里连续制作，不另开后台任务
  assert.equal(okRes.data.createdPlan?.runner?.mode, 'chat');
  assert.equal(okRes.data.createdPlan?.runner?.enabled, false);
});

test('一键成片全自主闭环：分镜免审自动采纳、多集自动接续、超限择优兜底零中断完成交付', { skip: !locate().ffmpeg || !locate().ffprobe }, async t => {
  const { dir, agent, web, pollCindy, projectId, P } = await setup(t, 'oneclick-e2e');
  const makeMp4 = (name, hz = 440) => {
    const file = path.join(dir, name);
    execFileSync(locate().ffmpeg, [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=24:duration=1',
      '-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=1`,
      '-c:v', 'libx264', '-c:a', 'aac', '-shortest', file
    ]);
    return file;
  };
  const portPng = path.join(dir, 'portrait.png');
  execFileSync(locate().ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=256x256:rate=1:duration=1', '-vframes', '1', portPng]);
  const clipLow = makeMp4('low.mp4', 330);
  const clipBest = makeMp4('best.mp4', 520);
  const passChecks = Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k, { conclusion: 'pass', evidence: '0.2s-0.8s 画面与音频完整连贯' }]));

  await agent('report_host', {
    host: 'cindy', executionLocation: 'local', supports: { sessionClaim: true, autoClaim: true },
    catalog: {
      image: [{ id: 'img-a', providerId: 'mivo', name: 'Img A', location: 'cloud' }],
      video: [{ id: 'vid-a', providerId: 'mivo', name: 'Vid A', location: 'cloud' }]
    }
  });
  await web('/routing', { scope: 'workspace', capability: 'image', value: { method: 'host-model', host: 'cindy', modelId: 'img-a', providerId: 'mivo' } });
  await web('/routing', { scope: 'workspace', capability: 'video', value: { method: 'host-model', host: 'cindy', modelId: 'vid-a', providerId: 'mivo' } });
  await pollCindy();

  // 开启一键成片：单镜最多自愈 2 次，单集预算 15 次，整剧预算 40 次
  const startedKickoff = await web(`${P}/kickoff`, {
    preset: 'one_click_auto',
    grantEffectiveDefaults: true,
    clearManualReview: true,
    policies: {
      retryPolicy: { shotChances: 2, fallbackToBestOnExhaust: true },
      planDefaults: { episodeMaxCalls: 15, totalMaxCalls: 40, oneClickAuto: true, autoChainEpisodes: true, reviewMode: 'auto_all' }
    },
    intake: { guidedBrief: { concept: '两集短剧，第一集遇阻自愈择优兜底后自动串联第二集' } },
    initialPlan: { create: true, template: 'prepare', start: true, runner: 'cindy' }
  });
  assert.equal(startedKickoff.status, 200, JSON.stringify(startedKickoff.data));
  const prepPlanId = startedKickoff.data.createdPlan.plan.id;

  // 1. 完成 prepare（outline 含 2 集 -> assets -> ep1 & ep2 -> storyboard1 & storyboard2），全程不调人工 approve，全部自动采纳！
  const outEx = writingGuide('outline').example;
  const twoEpOutline = { ...outEx, episodes: [outEx.episodes[0], { ...outEx.episodes[0], no: 2, title: '第二集·续' }] };
  const tOut = await agent('manage_tasks', { action: 'claim',  projectId });
  await agent('complete_task', { projectId, taskId: tOut.task.id, leaseToken: tOut.leaseToken, inputBase: tOut.context.inputBase, content: JSON.stringify(twoEpOutline), operationId: 'oc-out' });

  const st1 = await agent('production_plan', { projectId, action: 'status', planId: prepPlanId });
  assert.equal(st1.steps.find(s => s.key === 'outline').state, 'done');

  const tAss = await agent('manage_tasks', { action: 'claim',  projectId, taskId: st1.steps.find(s => s.key === 'assets').task.id });
  await agent('complete_task', { projectId, taskId: tAss.task.id, leaseToken: tAss.leaseToken, inputBase: tAss.context.inputBase, content: JSON.stringify(writingGuide('assets').example), operationId: 'oc-ass' });

  // 提交第 1 集剧本 + 分镜（后续集将在第 1 集交付后由系统自动接续筹备与拍摄）
  const epEx = writingGuide('episode').example;
  const st2 = await agent('production_plan', { projectId, action: 'status', planId: prepPlanId });
  const tEp1 = await agent('manage_tasks', { action: 'claim',  projectId, taskId: st2.steps.find(s => s.key === 'episode:1').task.id });
  await agent('complete_task', { projectId, taskId: tEp1.task.id, leaseToken: tEp1.leaseToken, inputBase: tEp1.context.inputBase, content: typeof epEx === 'string' ? epEx : epEx.script, operationId: 'oc-ep-1' });
  const sbEx = { ...writingGuide('storyboard').example.shots[0], prop_refs: [], scene_view: '', first_frame_source: 'independent' };
  const st3 = await agent('production_plan', { projectId, action: 'status', planId: prepPlanId });
  const tSb1 = await agent('manage_tasks', { action: 'claim',  projectId, taskId: st3.steps.find(s => s.key === 'storyboard:1').task.id });
  const sbDone1 = await agent('complete_task', { projectId, taskId: tSb1.task.id, leaseToken: tSb1.leaseToken, inputBase: tSb1.context.inputBase, content: JSON.stringify({ shots: [sbEx] }), operationId: 'oc-sb-1' });
  assert.ok(!sbDone1.error, JSON.stringify(sbDone1.error));

  // prepare 完成 -> 分镜自动采纳 -> 自动串联第 1 集 delivery 且 runner 自动继承！
  const prepDone = await agent('production_plan', { projectId, action: 'status', planId: prepPlanId });
  assert.equal(prepDone.plan.state, 'completed');
  assert.equal(prepDone.steps.every(s => s.state === 'done'), true);
  assert.ok(prepDone.chainedPlan, 'prepare 完成后应自动启动第 1 集 delivery');
  assert.equal(prepDone.chainedPlan.template, 'delivery');
  assert.equal(prepDone.chainedPlan.spec.episode, 1);
  assert.equal(prepDone.chainedPlan.state, 'running');
  const ep1PlanId = prepDone.chainedPlan.id;
  const polledEp1 = await pollCindy();
  assert.ok(polledEp1.commands.some(c => c.planId === ep1PlanId), 'chained delivery plan should auto-inherit active cindy runner');
  const ep1Status = await agent('production_plan', { projectId, action: 'status', planId: ep1PlanId });

  // 2. 自动补齐并过审定妆照/场景图：oneClickAuto 下 record_review(pass) 直接自动采纳，无需 AGREE_MIN_PAIRS = 10！
  const refAssets = [...new Set([...(sbEx.characters ?? []), sbEx.scene].filter(Boolean))];
  for (let i = 0; i < refAssets.length; i++) {
    const assetName = refAssets[i];
    const att = await agent('attach_media', { projectId, asset: assetName, use: 'portrait', path: portPng, operationId: `oc-port-${i}` });
    assert.ok(att.media, JSON.stringify({ assetName, att }));
    const rev = await agent('record_review', {
      projectId, mediaId: att.media.id, method: 'host-evidence',
      checks: { image: { conclusion: 'pass', evidence: '0.0s 主体与服饰设定一致' } },
      note: '定妆合格', operationId: `oc-rev-port-${i}`
    });
    assert.equal(rev.autoAdopted, true, `${assetName} 定妆照过审后应立即自动采纳：${JSON.stringify(rev)}`);
    assert.equal(rev.media.state, 'accepted');
  }

  // 3. 第 1 集第 1 镜故意连续 2 次视觉审片失败（用光/衔接问题，但画面可播）耗尽 shotChances=2
  const shotId = ep1Status.steps[0].key.slice(5);
  const g1 = await agent('record_generation', { projectId, episode: 1, shot: shotId, use: 'video', planId: ep1PlanId, action: 'reserve', operationId: 'oc-v-1' });
  await agent('record_generation', { projectId, generationId: g1.generation.id, action: 'submitted', jobId: 'job-v1', operationId: 'oc-sv-1' });
  const m1 = await agent('attach_media', { projectId, episode: 1, shot: shotId, use: 'video', generationId: g1.generation.id, path: clipLow, operationId: 'oc-av-1' });
  await agent('record_review', {
    projectId, mediaId: m1.media.id, method: 'host-evidence',
    checks: { ...passChecks, visual: { conclusion: 'fail', evidence: '0.5s 光线偏暗' }, action: { conclusion: 'fail', evidence: '0.7s 动作略僵' }, continuity: { conclusion: 'fail', evidence: '0.8s 景别偏差' } },
    note: '多项未达标', operationId: 'oc-rv-1'
  });

  const g2 = await agent('record_generation', { projectId, episode: 1, shot: shotId, use: 'video', planId: ep1PlanId, action: 'reserve', operationId: 'oc-v-2' });
  assert.equal(g2.budget.remaining, 0);
  await agent('record_generation', { projectId, generationId: g2.generation.id, action: 'submitted', jobId: 'job-v2', operationId: 'oc-sv-2' });
  const m2 = await agent('attach_media', { projectId, episode: 1, shot: shotId, use: 'video', generationId: g2.generation.id, path: clipBest, operationId: 'oc-av-2' });
  await agent('record_review', {
    projectId, mediaId: m2.media.id, method: 'host-evidence',
    checks: { ...passChecks, visual: { conclusion: 'fail', evidence: '0.8s 末帧光线略偏' } },
    note: '整体较好仅光线小瑕疵', operationId: 'oc-rv-2'
  });

  // 刷新状态：应零阻塞直接择优采纳更高分的第 2 版 clipBest，写入 degradedShots 并直接进入 compose_episode！
  const readyCompose = await agent('production_plan', { projectId, action: 'status', planId: ep1PlanId });
  assert.equal(readyCompose.blockers.length, 0, '超限兜底时不得产生 blocker 中断');
  assert.equal(readyCompose.plan.spec.degradedShots.length, 1);
  assert.equal(readyCompose.plan.spec.degradedShots[0].mediaId, m2.media.id, '应自动择优采纳评分更高的第 2 版');
  assert.equal(readyCompose.steps[0].state, 'done');
  assert.equal(readyCompose.next.action, 'compose');

  // 4. 合成第 1 集 final 并通过 host-evidence 审片 -> 先触发整片匿名观众盲看必经关卡，完成盲看后自动采纳并自动续接第 2 集！
  const composed = await agent('compose_episode', { projectId, episode: 1, planId: ep1PlanId, mode: 'final', wait: 30 });
  assert.equal(composed.render.state, 'done');
  const revFinal = await agent('record_review', {
    projectId, mediaId: composed.media.id, method: 'host-evidence',
    checks: passChecks,
    note: '第 1 集成片通过', operationId: 'oc-final-pass'
  });
  assert.equal(revFinal.autoAdopted, false, '未完成整片匿名观众盲看前应拦截自动采纳');
  assert.equal(revFinal.audienceGate?.reason, 'audience_review_required');
  assert.equal(revFinal.decisionCall?.tool, 'inspect_review_media');
  assert.equal(revFinal.decisionCall?.args?.evidence, 'audience');

  const waitAudience = await agent('production_plan', { projectId, action: 'status', planId: ep1PlanId });
  assert.equal(waitAudience.plan.state, 'running');
  assert.equal(waitAudience.next?.action, 'audience_review');

  const audView = await agent('inspect_review_media', { projectId, episode: 1, mediaId: composed.media.id, evidence: 'audience' });
  assert.ok(audView.viewId, JSON.stringify(audView));
  const audPlan = await agent('compose_episode', {
    projectId, episode: 1, action: 'viewer_cut', mediaId: composed.media.id,
    audience: { mode: 'plan', viewId: audView.viewId, watched: 'full', story: '主角登场与动作连贯清晰', emotion: '紧张悬念到位', issues: [] }
  });
  assert.ok(audPlan.planKey, JSON.stringify(audPlan));

  const ep1FinalStatus = await agent('production_plan', { projectId, action: 'status', planId: ep1PlanId });
  assert.equal(ep1FinalStatus.plan.state, 'completed');
  assert.ok(ep1FinalStatus.chainedPlan, '第 1 集交付完成后应自动为大纲第 2 集发起筹备/出片计划');
  assert.equal(ep1FinalStatus.chainedPlan.template, 'prepare');
  assert.equal(ep1FinalStatus.chainedPlan.state, 'running');

  // 完成第 2 集剧本与分镜后，prepare 自动续接启动第 2 集 delivery
  const ep2PrepId = ep1FinalStatus.chainedPlan.id;
  const stEp2 = await agent('production_plan', { projectId, action: 'status', planId: ep2PrepId });
  const tEp2 = await agent('manage_tasks', { action: 'claim',  projectId, taskId: stEp2.steps.find(s => s.key === 'episode:2').task.id });
  await agent('complete_task', { projectId, taskId: tEp2.task.id, leaseToken: tEp2.leaseToken, inputBase: tEp2.context.inputBase, content: typeof epEx === 'string' ? epEx : epEx.script, operationId: 'oc-ep-2' });
  const stSb2 = await agent('production_plan', { projectId, action: 'status', planId: ep2PrepId });
  const tSb2 = await agent('manage_tasks', { action: 'claim',  projectId, taskId: stSb2.steps.find(s => s.key === 'storyboard:2').task.id });
  await agent('complete_task', { projectId, taskId: tSb2.task.id, leaseToken: tSb2.leaseToken, inputBase: tSb2.context.inputBase, content: JSON.stringify({ shots: [sbEx] }), operationId: 'oc-sb-2' });
  const ep2PrepDone = await agent('production_plan', { projectId, action: 'status', planId: ep2PrepId });
  assert.equal(ep2PrepDone.plan.state, 'completed');
  assert.equal(ep2PrepDone.chainedPlan?.template, 'delivery');
  assert.equal(ep2PrepDone.chainedPlan?.spec?.episode, 2);

  const ep1Delivery = await agent('compose_episode', { action: 'status',  projectId, episode: 1 });
  assert.equal(ep1Delivery.delivered.id, composed.media.id);
});

test('细粒度配置透传：agent-mcp 模型锁定、get_writing_guide 规范注入、voiceCast 与 subtitleMode', { skip: !locate().ffmpeg || !locate().ffprobe }, async t => {
  const { dir, agent, web, projectId, projectPath, P } = await setup(t, 'fine-grained');
  const clipMp4 = path.join(dir, 'clip.mp4');
  execFileSync(locate().ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=24:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:v', 'libx264', '-c:a', 'aac', '-shortest', clipMp4
  ]);
  const portPng = path.join(dir, 'portrait.png');
  execFileSync(locate().ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=256x256:rate=1:duration=1', '-vframes', '1', portPng]);

  const kickoffRes = await web(`${P}/kickoff`, {
    preset: 'managed_fast',
    routing: {
      image: { method: 'agent-mcp', server: 'mivo-tool', capabilityId: 'seedream-4.0', modelHint: 'seedream-4.0' },
      video: { method: 'agent-mcp', server: 'mivo-tool', capabilityId: 'seedance-2.5', modelHint: 'seedance-2.5', qualityTier: '1080p', nativeAudio: true, clipDuration: 'long' }
    },
    grantEffectiveDefaults: true,
    clearManualReview: true,
    policies: {
      assetPrepPolicy: { sheetMode: 'lead_only' },
      planDefaults: {
        sceneViewTemplate: 'shot_reverse',
        batchPolicy: 'force_single',
        dialoguePolicy: 'tts_dub',
        subtitleMode: 'srt_only',
        voiceMix: 'duck',
        voiceCast: { '陈老板': 'Tingting' },
        mediaStylePreset: { medium: '2D韩漫厚涂', tone: '高对比电影暗调', era: '现代都市', pacingArchetype: '都市爽剧快切', costumeLock: true }
      }
    }
  });
  assert.equal(kickoffRes.status, 200, JSON.stringify(kickoffRes.data));

  // 1. get_writing_guide 带 projectId 时应下发细粒度 productionPolicies
  const sbGuide = await agent('get_writing_guide', { projectId, kind: 'storyboard' });
  assert.ok(sbGuide.productionPolicies, 'get_writing_guide 应包含 productionPolicies');
  assert.equal(sbGuide.productionPolicies.mediaStylePreset?.medium, '2D韩漫厚涂');
  assert.equal(sbGuide.productionPolicies.sceneViewTemplate, 'shot_reverse');
  assert.equal(sbGuide.productionPolicies.batchPolicy, 'force_single');
  assert.equal(sbGuide.productionPolicies.dialoguePolicy, 'tts_dub');
  assert.equal(sbGuide.productionPolicies.sheetMode, 'lead_only');
  assert.match(sbGuide.productionPolicies.videoModel ?? '', /seedance-2\.5/i);

  // 2. 写入资产与第 1 集分镜后检查 prepare_generation 路由透传
  const assetsEx = writingGuide('assets').example;
  const leadChar = assetsEx.find(a => a.type === 'character');
  if (leadChar) {
    await web(`${P}/kickoff`, {
      preset: 'managed_fast',
      routing: {
        image: { method: 'agent-mcp', server: 'mivo-tool', capabilityId: 'seedream-4.0', modelHint: 'seedream-4.0' },
        video: { method: 'agent-mcp', server: 'mivo-tool', capabilityId: 'seedance-2.5', modelHint: 'seedance-2.5', qualityTier: '1080p', nativeAudio: true, clipDuration: 'long' }
      },
      grantEffectiveDefaults: true,
      clearManualReview: true,
      policies: {
        planDefaults: { voiceCast: { [leadChar.name]: 'Tingting' } }
      }
    });
  }
  const subAss = await agent('save_content', { kind: 'assets',  projectId, expectedBase: null, value: assetsEx, operationId: 'fg-ass' });
  assert.ok(subAss.id, JSON.stringify(subAss));
  await web(`${P}/revisions/${subAss.id}/approve`, { operationId: 'fg-app-ass' });
  const shotEx = { ...writingGuide('storyboard').example.shots[0], ...(leadChar ? { speaker: leadChar.name } : {}), line: '别急，先看合同。', prop_refs: [], scene_view: '', first_frame_source: 'independent' };
  const subSb = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, expectedBase: null, value: { shots: [shotEx] }, operationId: 'fg-sb' });
  assert.ok(subSb.id, JSON.stringify(subSb));
  await web(`${P}/revisions/${subSb.id}/approve`, { operationId: 'fg-app-sb' });

  // 补齐角色/场景定妆照以便 prepare_generation(video) 返回 call
  for (const [i, name] of [...new Set([...(shotEx.characters ?? []), shotEx.scene].filter(Boolean))].entries()) {
    const att = await agent('attach_media', { projectId, asset: name, use: 'portrait', path: portPng, operationId: `fg-port-${i}` });
    assert.ok(att.media, JSON.stringify({ name, att }));
    const dec = await web(`${P}/media/${att.media.id}/decide`, { verdict: 'approve', operationId: `fg-app-port-${i}` });
    assert.equal(dec.status, 200, JSON.stringify(dec));
  }

  const prepVid = await agent('prepare_generation', { projectId, episode: 1, shot: 1, use: 'video' });
  assert.ok(prepVid.route, JSON.stringify(prepVid));
  assert.equal(prepVid.route.ok, true, JSON.stringify(prepVid.route));
  assert.equal(prepVid.route.route.method, 'agent-mcp');
  assert.equal(prepVid.route.call.preferredCapability, 'seedance-2.5');
  assert.equal(prepVid.route.call.modelHint, 'seedance-2.5');
  assert.equal(prepVid.route.call.qualityTier, '1080p');
  assert.equal(prepVid.route.call.nativeAudio, true);
  assert.equal(prepVid.route.call.clipDuration, 'long');
  assert.match(prepVid.route.call.steps.join('\n'), /seedance-2\.5/);

  // 3. 验证 subtitleMode = 'srt_only'（记录 sidecar .srt 与非默认输入，但不嵌入容器软字幕流）
  const attVid = await agent('attach_media', { projectId, episode: 1, shot: 1, use: 'video', path: clipMp4, operationId: 'fg-v1' });
  assert.ok(attVid.media, JSON.stringify(attVid));
  const decVid = await web(`${P}/media/${attVid.media.id}/decide`, { verdict: 'approve', operationId: 'fg-app-v1' });
  assert.equal(decVid.status, 200, JSON.stringify(decVid));
  const passChecks = Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k, { conclusion: 'pass', evidence: '0.2s-0.8s 画面稳定清晰' }]));
  await agent('record_review', { projectId, mediaId: attVid.media.id, method: 'host-evidence', checks: passChecks, note: '过审', operationId: 'fg-rv1' });
  const compSrtOnly = await agent('compose_episode', { projectId, episode: 1, mode: 'preview', wait: 30 });
  assert.equal(compSrtOnly.render.state, 'done', JSON.stringify(compSrtOnly.render.error));
  assert.equal(compSrtOnly.media.inputs.subtitleMode, 'srt_only');
  assert.equal(compSrtOnly.media.inputs.subtitles, true);
  const srtDiskPath = path.join(projectPath, compSrtOnly.media.file.replace(/\.mp4$/i, '.srt'));
  assert.equal(fs.existsSync(srtDiskPath), true, 'srt_only 仍应在磁盘输出外挂 .srt 文件：' + srtDiskPath);
  const mp4DiskPath = path.join(projectPath, compSrtOnly.media.file);
  const probe = JSON.parse(execFileSync(locate().ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', mp4DiskPath], { encoding: 'utf8' }));
  assert.equal(probe.streams.some(s => s.codec_type === 'subtitle'), false, 'srt_only 不应把字幕流封入 mp4 容器');

  // 验证 macOS synthesize_voice 优先读取分角色映射 voiceCast['陈老板']
  if (process.platform === 'darwin' && locate().say) {
    const vRes = await agent('compose_episode', { action: 'voice',  projectId, episode: 1, shot: 1 });
    if (vRes.media) {
      assert.equal(vRes.media.inputs?.voice, 'Tingting');
    }
  }
});

test('两阶段校准闭环：bible_and_sample 筹备定调暂停 calibration_required -> POST /calibrate 改写配置并放行第 1 镜试拍 -> confirm_sample 后交付', { skip: !locate().ffmpeg || !locate().ffprobe }, async t => {
  const { dir, agent, web, pollCindy, projectId, P } = await setup(t, 'two-phase-cal');
  const clipMp4 = path.join(dir, 'sample.mp4');
  execFileSync(locate().ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=24:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:v', 'libx264', '-c:a', 'aac', '-shortest', clipMp4
  ]);
  const portPng = path.join(dir, 'portrait.png');
  execFileSync(locate().ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=256x256:rate=1:duration=1', '-vframes', '1', portPng]);
  const passChecks = Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k, { conclusion: 'pass', evidence: '0.2s-0.8s 音画完整一致' }]));

  await agent('report_host', {
    host: 'cindy', executionLocation: 'local', supports: { sessionClaim: true, autoClaim: true },
    catalog: {
      image: [{ id: 'img-a', providerId: 'mivo', name: 'Img A', location: 'cloud' }],
      video: [{ id: 'vid-a', providerId: 'mivo', name: 'Vid A', location: 'cloud' }]
    }
  });
  await web('/routing', { scope: 'workspace', capability: 'image', value: { method: 'host-model', host: 'cindy', modelId: 'img-a', providerId: 'mivo' } });
  await web('/routing', { scope: 'workspace', capability: 'video', value: { method: 'host-model', host: 'cindy', modelId: 'vid-a', providerId: 'mivo' } });
  await pollCindy();

  // 1. 以一键成片 + 两阶段校准（bible_and_sample）开局
  const kick = await web(`${P}/kickoff`, {
    preset: 'one_click_auto',
    grantEffectiveDefaults: true,
    clearManualReview: true,
    policies: {
      retryPolicy: { shotChances: 3, fallbackToBestOnExhaust: true },
      planDefaults: { episodeMaxCalls: 20, totalMaxCalls: 60, calibrationMode: 'bible_and_sample', autoChainEpisodes: false }
    },
    intake: { guidedBrief: { concept: '单集两阶段校准验证短剧', style: '写实电影感' } },
    initialPlan: { create: true, template: 'prepare', start: true, runner: 'cindy' }
  });
  assert.equal(kick.status, 200, JSON.stringify(kick.data));
  const prepPlanId = kick.data.createdPlan.plan.id;

  // 2. 完成筹备阶段四步文稿（均自动采纳）
  const outEx = writingGuide('outline').example;
  const oneEpOutline = { ...outEx, episodes: [outEx.episodes[0]] };
  const tOut = await agent('manage_tasks', { action: 'claim',  projectId });
  await agent('complete_task', { projectId, taskId: tOut.task.id, leaseToken: tOut.leaseToken, inputBase: tOut.context.inputBase, content: JSON.stringify(oneEpOutline), operationId: 'tp-out' });

  const st1 = await agent('production_plan', { projectId, action: 'status', planId: prepPlanId });
  const tAss = await agent('manage_tasks', { action: 'claim',  projectId, taskId: st1.steps.find(s => s.key === 'assets').task.id });
  const assetsEx = writingGuide('assets').example;
  await agent('complete_task', { projectId, taskId: tAss.task.id, leaseToken: tAss.leaseToken, inputBase: tAss.context.inputBase, content: JSON.stringify(assetsEx), operationId: 'tp-ass' });

  const epEx = writingGuide('episode').example;
  const st2 = await agent('production_plan', { projectId, action: 'status', planId: prepPlanId });
  const tEp1 = await agent('manage_tasks', { action: 'claim',  projectId, taskId: st2.steps.find(s => s.key === 'episode:1').task.id });
  await agent('complete_task', { projectId, taskId: tEp1.task.id, leaseToken: tEp1.leaseToken, inputBase: tEp1.context.inputBase, content: typeof epEx === 'string' ? epEx : epEx.script, operationId: 'tp-ep1' });

  const sbEx = { ...writingGuide('storyboard').example.shots[0], prop_refs: [], scene_view: '', first_frame_source: 'independent' };
  const st3 = await agent('production_plan', { projectId, action: 'status', planId: prepPlanId });
  const tSb1 = await agent('manage_tasks', { action: 'claim',  projectId, taskId: st3.steps.find(s => s.key === 'storyboard:1').task.id });
  await agent('complete_task', { projectId, taskId: tSb1.task.id, leaseToken: tSb1.leaseToken, inputBase: tSb1.context.inputBase, content: JSON.stringify({ shots: [sbEx] }), operationId: 'tp-sb1' });

  // 3. 筹备全部完成后不得直接开始拍摄，须停在 calibration_required！
  const held = await agent('production_plan', { projectId, action: 'status', planId: prepPlanId });
  assert.equal(held.plan.state, 'running');
  assert.equal(held.status.kind, 'waiting_author');
  assert.equal(held.status.reason, 'calibration_required');
  assert.equal(held.status.calibrationMode, 'bible_and_sample');
  assert.equal(held.chainedPlan ?? null, null, '校准前不得直接串联进入 delivery');

  const kickView = await web(`${P}/kickoff`);
  assert.equal(kickView.data.awaitingCalibration, true);
  assert.equal(kickView.data.calibrationPlanId, prepPlanId);

  // 4. 用户通过 POST /calibrate 一次性修订 Mivo 模型、场景分机位与分角色音色并放行
  const locAsset = assetsEx.find(a => a.type === 'location');
  const charAsset = assetsEx.find(a => a.type === 'character');
  const calRes = await web(`${P}/calibrate`, {
    routing: { video: { method: 'agent-mcp', server: 'mivo-tool', capabilityId: 'seedance-2.5', modelHint: 'seedance-2.5', qualityTier: '1080p', nativeAudio: true } },
    grantEffectiveDefaults: true,
    voiceCast: charAsset ? { [charAsset.name]: 'Meijia' } : {},
    assetPatches: locAsset ? [{ type: 'location', name: locAsset.name, views: ['大厅全景', '正打特写', '走廊反打'] }] : [],
    subtitleMode: 'soft_srt',
    runSampleShot: true
  });
  assert.equal(calRes.status, 200, JSON.stringify(calRes.data));
  assert.ok(calRes.data.calibratedAt);
  assert.equal(calRes.data.chainedPlan?.template, 'delivery');
  assert.equal(calRes.data.chainedPlan?.spec?.sampleSeq, 1);
  assert.equal(calRes.data.chainedPlan?.spec?.calibratedSample, true);

  // 资产修订应立即生效且无需人工再次 approve
  const afterAss = await agent('get_content', { projectId, kind: 'assets' });
  if (locAsset) {
    assert.deepEqual(afterAss.value.find(a => a.name === locAsset.name).views, ['大厅全景', '正打特写', '走廊反打']);
  }

  // 5. 第 1 集先试拍第 1 镜并保留 sample_review 闸门（calibratedSample 允许在 oneClickAuto 下试拍停审）
  const ep1PlanId = calRes.data.chainedPlan.id;
  for (const [i, assetName] of [...new Set([...(sbEx.characters ?? []), sbEx.scene].filter(Boolean))].entries()) {
    const att = await agent('attach_media', { projectId, asset: assetName, use: 'portrait', path: portPng, operationId: `tp-port-${i}` });
    await agent('record_review', { projectId, mediaId: att.media.id, method: 'host-evidence', checks: { image: { conclusion: 'pass', evidence: '0.0s 清晰' } }, note: '过审', operationId: `tp-rp-${i}` });
  }
  const ep1Status = await agent('production_plan', { projectId, action: 'status', planId: ep1PlanId });
  const shotId = ep1Status.steps[0].key.slice(5);
  const g1 = await agent('record_generation', { projectId, episode: 1, shot: shotId, use: 'video', planId: ep1PlanId, action: 'reserve', operationId: 'tp-v1' });
  await agent('record_generation', { projectId, generationId: g1.generation.id, action: 'submitted', jobId: 'tp-job-1', operationId: 'tp-sv1' });
  const m1 = await agent('attach_media', { projectId, episode: 1, shot: shotId, use: 'video', generationId: g1.generation.id, path: clipMp4, operationId: 'tp-av1' });
  await agent('record_review', { projectId, mediaId: m1.media.id, method: 'host-evidence', checks: passChecks, note: '试拍通过', operationId: 'tp-rv1' });

  const sampleWait = await agent('production_plan', { projectId, action: 'status', planId: ep1PlanId });
  assert.equal(sampleWait.status.reason, 'sample_review', 'calibratedSample 试拍过审后仍应暂停等待用户确认 sample_review');

  const confSample = await web(`${P}/plans/${ep1PlanId}/control`, { action: 'confirm_sample', mediaId: m1.media.id });
  assert.equal(confSample.status, 200, JSON.stringify(confSample.data));

  const compFinal = await agent('compose_episode', { projectId, episode: 1, planId: ep1PlanId, mode: 'final', wait: 30 });
  assert.equal(compFinal.render.state, 'done', JSON.stringify(compFinal.render.error));
  const finRev = await agent('record_review', { projectId, mediaId: compFinal.media.id, method: 'host-evidence', checks: passChecks, note: '成片通过', operationId: 'tp-fin' });
  assert.equal(finRev.autoAdopted, false);
  assert.equal(finRev.audienceGate?.reason, 'audience_review_required');
  const tpAudView = await agent('inspect_review_media', { projectId, episode: 1, mediaId: compFinal.media.id, evidence: 'audience' });
  await agent('compose_episode', {
    projectId, episode: 1, action: 'viewer_cut', mediaId: compFinal.media.id,
    audience: { mode: 'plan', viewId: tpAudView.viewId, watched: 'full', story: '主线清晰', emotion: '情绪完整', issues: [] }
  });
  const ep1Done = await agent('production_plan', { projectId, action: 'status', planId: ep1PlanId });
  assert.equal(ep1Done.plan.state, 'completed');
});
