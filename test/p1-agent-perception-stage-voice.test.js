import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { run } from '../packages/media/tools.js';
import {
  planPerceptualExcerpt,
  resolveAdaptiveExcerptProfile,
  computeThreeClocks,
  planCoarseToFineWindows,
  expandNormalizedBoxToCrop,
  applyPerceptualGuardrails
} from '../packages/media/perceptual-packet.js';
import {
  classifyAgentModelCapabilities,
  selectPerceptionAgentRoute
} from '../apps/service/perception-router.js';
import {
  STAGE_SHOT_SIZES,
  horizontalFov,
  verticalFov,
  framingDistance,
  resolveFixedDepthRange,
  resolveViewUp,
  evaluateActorSkeletonAt,
  evaluateStageCameraAt,
  reviewStageGeometry,
  compileStageToBlockingAndPrompt,
  stageToBlenderSpec,
  blenderSpecToStage,
  createDefaultStageForShot,
  expandPropToBoxes,
  evaluateStageEnvironment,
  applyMarkerChoreography,
  compileMotionVectors
} from '../packages/production/stage-math.js';
import { compileVoiceDirection, evaluatePostLipSyncNeed } from '../packages/production/voice.js';
import { inferAutoFoleyPsychoCues } from '../packages/media/compose.js';

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ob-p1-${prefix}-`));
}

async function makePng(file, { width = 720, height = 1280, bg = '0x1e293b', box = '0x38bdf8' } = {}) {
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=${bg}:size=${width}x${height}:d=1`,
    '-vf', `drawbox=x=iw*0.2:y=ih*0.25:w=iw*0.6:h=ih*0.45:color=${box}:t=fill`,
    '-frames:v', '1',
    file
  ]);
}

async function makeAvClip(file, { width = 540, height = 960, duration = 3.0, freq = 380 } = {}) {
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `testsrc2=size=${width}x${height}:rate=24:duration=${duration}`,
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${duration}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k',
    file
  ]);
}

test('P1-M2 单元验证：三时钟映射、1fps->8fps 局部加密、双层大模型自主选模与防幻觉代码护栏', () => {
  // 1. <=256 帧自动收敛与三时钟
  const planLong = planPerceptualExcerpt({ duration: 40, requestedFps: 12, sourceFps: 30, modality: 'audiovisual' });
  assert.ok(planLong.estimatedFrames <= 256, `40s 长切片采样帧数须收敛至 <=256，实际 ${planLong.estimatedFrames}`);

  const clocks = computeThreeClocks({ excerptRange: [0.5, 1.3], windowStart: 2.0, trimStart: 0.4, timelineOffset: 10.0 });
  assert.deepEqual(clocks.excerptRange, [0.5, 1.3]);
  assert.deepEqual(clocks.sourceRange, [2.5, 3.3]);
  assert.deepEqual(clocks.timelineRange, [12.1, 12.9]);

  // 2. 1fps -> 8fps 窗口合并与归一化框外扩 15%
  const windows = planCoarseToFineWindows({ duration: 12, coarseTimestamps: [3.1, 3.4, 9.0], coarseFps: 1, refineFps: 8 });
  assert.equal(windows.length, 2);
  assert.equal(windows[0].fps, 8);
  const crop = expandNormalizedBoxToCrop([0.3, 0.2, 0.2, 0.2], 1080, 1920, 0.15);
  assert.ok(Array.isArray(crop) && crop[2] > 216 && crop[2] % 2 === 0);

  // 3. 双层自主选模：模态亲和度 + 三级风险分流 + 导演一致率降权 + 图文模型拆解
  const catalog = [
    { providerId: 'google', modelId: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', modalities: ['image', 'audio', 'video'], supportsFastMode: true, efforts: ['low', 'medium'] },
    { providerId: 'google', modelId: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', modalities: ['image', 'audio', 'video'], efforts: ['low', 'medium', 'high'] },
    { providerId: 'anthropic', modelId: 'claude-sonnet-4', label: 'Claude Sonnet 4', modalities: ['image'], efforts: ['medium', 'high'] }
  ];
  assert.equal(classifyAgentModelCapabilities(catalog[0]).supportsNativeAudiovisual, true);
  assert.equal(classifyAgentModelCapabilities(catalog[2]).supportsNativeAudiovisual, false);

  const fastSel = selectPerceptionAgentRoute({ taskKind: 'coarse_scan', modality: 'audiovisual', catalogModels: catalog });
  assert.equal(fastSel.tier, 'fast');
  assert.equal(fastSel.route.modelId, 'gemini-2.5-flash');

  const arbSel = selectPerceptionAgentRoute({ taskKind: 'shot_review', modality: 'audiovisual', shotTier: 'hero_premium', isRevisionCompare: true, catalogModels: catalog });
  assert.equal(arbSel.tier, 'arbitrator');
  assert.equal(arbSel.route.modelId, 'gemini-2.5-pro');
  assert.equal(arbSel.route.effort, 'high');

  // 当导演多次推翻 gemini-2.5-pro 而认可 claude-sonnet-4 时，视觉任务自动根据一致率切换模型
  const agreementStats = {
    'gemini-2.5-pro': { matches: 0, overrules: 10, total: 10, bayesianAgreement: 0.214 },
    'claude-sonnet-4': { matches: 10, overrules: 0, total: 10, bayesianAgreement: 0.929 }
  };
  const calibratedSel = selectPerceptionAgentRoute({
    taskKind: 'shot_review',
    modality: 'visual',
    shotTier: 'hero_premium',
    catalogModels: catalog,
    reviewerAgreementStats: agreementStats
  });
  assert.equal(calibratedSel.route.modelId, 'claude-sonnet-4');

  // 用户手动指定仅支持图文的模型审对白口型镜 -> 自动启用 8fps 帧 + 音轨包络拆解
  const userVisionOnly = selectPerceptionAgentRoute({
    modality: 'audiovisual',
    catalogModels: catalog,
    configuredRoute: { method: 'agent-route', providerId: 'anthropic', modelId: 'claude-sonnet-4', effort: 'high' }
  });
  assert.equal(userVisionOnly.mode, 'user_selected');
  assert.equal(userVisionOnly.decomposedForVisionOnly, true);

  // 3.5 GPT 6.3 Astra 原生音视频 + 仲裁档位识别 + 空镜 fast 分流 + 自适应省流帧率/分辨率档位
  const astraCaps = classifyAgentModelCapabilities({ providerId: 'openai', modelId: 'gpt-6.3-astra', label: 'GPT 6.3 Astra', efforts: ['low', 'medium', 'high'] });
  assert.equal(astraCaps.supportsNativeAudiovisual, true);
  assert.equal(astraCaps.baseTier, 'arbitrator');

  const astraPool = [
    { providerId: 'openai', modelId: 'gpt-6.3-mini', label: 'GPT 6.3 Mini', supportsFastMode: true, efforts: ['low', 'medium'] },
    { providerId: 'openai', modelId: 'gpt-6.3-astra', label: 'GPT 6.3 Astra', efforts: ['low', 'medium', 'high'] },
    { providerId: 'anthropic', modelId: 'claude-sonnet-4', label: 'Claude Sonnet 4', modalities: ['image'] }
  ];
  const astraArb = selectPerceptionAgentRoute({ taskKind: 'episode_final_arbitration', modality: 'audiovisual', catalogModels: astraPool });
  assert.equal(astraArb.route.modelId, 'gpt-6.3-astra');
  assert.equal(astraArb.decomposedForVisionOnly, false);
  assert.equal(astraArb.modalityMode, 'native_audiovisual');

  const simpleShotSel = selectPerceptionAgentRoute({ taskKind: 'shot_review', shotTier: 'simple_fast', modality: 'audiovisual', catalogModels: astraPool });
  assert.equal(simpleShotSel.tier, 'fast');
  assert.equal(simpleShotSel.route.modelId, 'gpt-6.3-mini');

  const shotInit = resolveAdaptiveExcerptProfile({ scope: 'shot', duration: 5 });
  assert.deepEqual(shotInit, { profile: 'shot_initial', requestedFps: 2, maxLongEdge: 720 });
  const epFull = resolveAdaptiveExcerptProfile({ scope: 'episode', duration: 60 });
  assert.deepEqual(epFull, { profile: 'episode_full', requestedFps: 1, maxLongEdge: 720 });
  const winRefine = resolveAdaptiveExcerptProfile({ scope: 'shot', duration: 5, window: [1.0, 2.5], crop: [100, 100, 300, 300] });
  assert.deepEqual(winRefine, { profile: 'window_refine', requestedFps: 8, maxLongEdge: 1280 });
  const explicitOverride = resolveAdaptiveExcerptProfile({ scope: 'shot', duration: 5, requestedFps: 4, maxLongEdge: 1080 });
  assert.deepEqual(explicitOverride, { profile: 'custom', requestedFps: 4, maxLongEdge: 1080 });

  // 4. 防幻觉代码护栏：同 SHA-256 严禁判 resolved；缺音频模态严禁判 pass
  const sameHashGuarded = applyPerceptualGuardrails(
    '```json\n{"verdict":"resolved","observedModalities":["visual","audio"],"summary":"已修好"}\n```',
    { operation: 'compare_revision', sameMediaSha256: true, requiredModalities: ['visual', 'audio'], currentExcerpt: { hasAudioStream: true, plan: { span: 3 } } }
  );
  assert.equal(sameHashGuarded.verdict, 'unchanged');
  assert.ok(sameHashGuarded.guardrailNotes.includes('same_sha256_cannot_resolve'));

  const missingAudioGuarded = applyPerceptualGuardrails(
    { verdict: 'pass', observedModalities: ['visual'], summary: '口型清晰' },
    { operation: 'inspect', sameMediaSha256: false, requiredModalities: ['visual', 'audio'], currentExcerpt: { hasAudioStream: true, plan: { span: 3 } } }
  );
  assert.equal(missingAudioGuarded.verdict, 'uncertain');
  assert.ok(missingAudioGuarded.guardrailNotes.some(g => g.startsWith('missing_required_modality:audio')));
});

test('P1-M4 & M5 单元验证：open-ai-canvas 3D 光学/19骨贴地/零Token几何自检/Blender双向同源与情绪配音/按需LipSync/自动拟音', () => {
  // 1. Super35 36mm 光学与荷兰角防共线退化
  const h50 = horizontalFov(50);
  const v916 = verticalFov(50, '9:16');
  const v169 = verticalFov(50, '16:9');
  assert.ok(v916 > h50 && h50 > v169, '恒定水平视场下 9:16 竖直视角应大于水平视角');
  const distClose = framingDistance(0.34, 65, '9:16');
  const distFull = framingDistance(1.35, 35, '9:16');
  assert.ok(distFull > distClose && distClose >= 0.35);

  const upStraightDown = resolveViewUp([0, -1, 0], 18);
  assert.equal(upStraightDown.every(Number.isFinite), true, '正俯视带荷兰角不得出现 NaN');

  const depthBounds = resolveFixedDepthRange({ cameraPositions: [[0, 1.5, 4], [0, 1.5, 2.5]], objectPositions: [[0, 0, 0], [-1, 0, -2]] });
  assert.ok(depthBounds.near >= 0.1 && depthBounds.far > depthBounds.near);
  for (const [key, spec] of Object.entries(STAGE_SHOT_SIZES)) {
    assert.ok(typeof spec.code === 'string' && spec.code.length >= 2 && typeof spec.label === 'string' && spec.label.length >= 2, `STAGE_SHOT_SIZES.${key} 须含完整 code 与 label`);
  }

  // 2. 19 骨代理骨架多接触点自动贴地 + 走位 + 0-Token 几何运镜自检
  const stage = createDefaultStageForShot({
    shot: { seq: 1, scene: '古风大殿', framing: '中景', duration: 5, characters: ['林夏', '沈默'], action: '林夏拔剑格斗' },
    episode: 1,
    aspectRatio: '9:16'
  });
  stage.actors[0].pose = 'kneel_double';
  const kneelSkel = evaluateActorSkeletonAt(stage.actors[0], 0, 5);
  const minJointY = Math.min(...Object.values(kneelSkel.joints).map(pt => pt[1]));
  assert.ok(minJointY >= -0.05 && minJointY <= 0.15, `双膝跪地应自动贴地 y≈0，实际最低关节 ${minJointY}`);

  // 让角色大幅横移走出画框且相机死机位 -> 0-Token 几何自检必须抓出 dead_static_camera 与 actor_walks_out_of_frame
  stage.camera.moves = [];
  stage.actors[0].motionPath = { points: [[0, 0, 0], [8, 0, 0]], speed: 'run', curve: false };
  const geoIssues = reviewStageGeometry(stage);
  assert.ok(geoIssues.some(n => n.code === 'dead_static_camera'));
  assert.ok(geoIssues.some(n => n.code === 'actor_walks_out_of_frame'));

  // 加上两段跟拍但换侧未设 blend -> 检出 whip_jump_cut
  stage.camera.moves = [
    { id: 'm1', technique: 'follow', start: 0, duration: 2.5, subjectId: stage.actors[0].id, params: { side: 'behind', shotSize: 'medium' } },
    { id: 'm2', technique: 'follow', start: 2.5, duration: 2.5, subjectId: stage.actors[0].id, params: { side: 'front', shotSize: 'close_up', blend: 0 } }
  ];
  const jumpIssues = reviewStageGeometry(stage);
  assert.ok(jumpIssues.some(n => n.code === 'whip_jump_cut'));

  // 补齐平滑 blend + 手持层 -> 求值有效且双向转换 Blender doorway 规范无损
  stage.camera.moves[1].params.blend = 1.5;
  stage.camera.moves.push({ id: 'm3', technique: 'handheld', start: 0, duration: 5, params: { intensity: 0.8 } });
  const camMid = evaluateStageCameraAt(stage, 3.0);
  assert.ok(camMid.position.every(Number.isFinite) && camMid.vFov > 10);

  const compiled = compileStageToBlockingAndPrompt(stage, { seq: 1, scene: '古风大殿', duration: 5 });
  assert.equal(compiled.blockingScene.characters.length, 2);
  assert.match(compiled.spatialPromptPrefix, /【3D 舞台空间锁定】/);

  const blenderSpec = stageToBlenderSpec(stage);
  assert.ok(blenderSpec.objects.some(o => o.kind === 'figure' && o.name === '林夏'));
  const roundtrip = blenderSpecToStage(blenderSpec);
  assert.equal(roundtrip.actors.length, 2);

  // 2b. 古代城池集市多体块建筑群、烟雨天气光影与 A/B 空间标记点走位编排（「从 B 点跑步移动到 A 点」）
  const cityBoxes = expandPropToBoxes({ catalogId: 'ancient_market_city', position: [0, 0, 0], yawDeg: 15, scale: 1 });
  assert.ok(cityBoxes.length >= 40, `古代城池集市应展开完整钟楼/古塔/民居/灯笼/绿树建筑群，实际 ${cityBoxes.length} 块`);
  assert.ok(cityBoxes.some(b => b.emissive === true), '应包含自发光红灯笼/暖窗组件');
  const rainEnv = evaluateStageEnvironment({ weather: 'rain', sunHour: 15.5 });
  assert.equal(rainEnv.timeText, '15:30');
  assert.equal(rainEnv.rain, true);

  const choreoStage = applyMarkerChoreography({
    ...stage,
    markers: [
      { id: 'A', label: 'A', position: [-3.5, 0, -4.0] },
      { id: 'B', label: 'B', position: [1.5, 0, 1.8] }
    ]
  }, { actorId: 'a1', fromPoint: 'B', toPoint: 'A', gait: 'run', moveSeconds: 3, cameraMode: 'follow' });
  const a1End = evaluateActorSkeletonAt(choreoStage.actors[0], 3.5, 5);
  assert.ok(Math.hypot(a1End.position[0] - (-3.5), a1End.position[2] - (-4.0)) < 0.1, '角色应在 3s 后跑步抵达标记点 A');
  assert.equal(choreoStage.camera.moves[0].technique, 'follow');

  // 3. 手绘运镜/主体轨迹编译
  const mv = compileMotionVectors([
    { tool: 'arrow', vectorRole: 'camera', x1: 0.5, y1: 0.6, x2: 0.5, y2: 0.3 },
    { tool: 'pen', vectorRole: 'subject', pts: [[0.2, 0.5], [0.5, 0.5], [0.8, 0.5]] }
  ]);
  assert.equal(mv.cameraVectors.length, 1);
  assert.equal(mv.subjectVectors.length, 1);
  assert.match(mv.promptDirective, /【手绘运镜指令】.*【主体动势轨迹】/);

  // 4. M5 句级情绪韵律编译 + 正脸近景按需 Lip-Sync + 自动程序化拟音
  const angryDir = compileVoiceDirection({ line: '（怒吼质问）你把那张车票藏哪儿了！', tension: 9 });
  assert.equal(angryDir.cleanLine, '你把那张车票藏哪儿了！');
  assert.equal(angryDir.emotion, 'angry_intense');
  assert.ok(angryDir.speed > 1.05);

  const wideLip = evaluatePostLipSyncNeed({ framing: '大远景', line: '站住！' }, { isDubbed: true });
  assert.equal(wideLip.needed, false);
  assert.equal(wideLip.skipZeroCost, true);

  const closeLip = evaluatePostLipSyncNeed(
    { framing: '近景特写', line: '听我说完。' },
    { perceptualFinding: { verdict: 'fail', summary: '说话人嘴部口型与台词严重不同步' } }
  );
  assert.equal(closeLip.needed, true);
  assert.equal(closeLip.capability, 'lipsync');

  const foleyCues = inferAutoFoleyPsychoCues([
    { seq: 1, action: '两人刀剑相交迸出火花' },
    { seq: 2, action: '沈默猛然摔门而出，窗外惊雷炸响' }
  ], [0, 3.2], [3.2, 4.0]);
  assert.equal(foleyCues.length, 2);
  assert.equal(foleyCues[0].kind, 'foley_sword_clash');
  assert.equal(foleyCues[1].kind, 'foley_door_slam');
});

test('P1 全链路服务集成：宿主平台隔离感知队列、网页 3D 舞台无 Blender 直出 MP4 白模、Inpaint 二值遮罩返修与异常停靠批审', async (t) => {
  const root = mkTmp('svc');
  const home = path.join(root, 'home');
  const works = path.join(root, 'works');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(works, { recursive: true });

  const svc = await startService({ home, port: 0, host: '127.0.0.1' });
  t.after(async () => {
    await svc.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const hostToken = svc.workspace.addHost('cindy');
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let rpcId = 0;
  const mcpCall = async (name, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + hostToken, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await res.json();
    assert.ok(!body.error && !body.result?.isError, `MCP ${name} 报错: ${JSON.stringify(body.result?.structuredContent || body.error)}`);
    return body.result.structuredContent;
  };
  const web = async (route, body = null) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await r.json();
    assert.ok(r.status < 400, `WEB ${route} (${r.status}): ${JSON.stringify(data)}`);
    return data;
  };
  const runnerCall = async (body) => {
    const r = await fetch(svc.url + '/api/cindy-runner', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + hostToken, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await r.json();
    assert.equal(r.status, 200, `runner API failed: ${JSON.stringify(data)}`);
    return data;
  };

  // 0. 校验静态资源同源直供 /stage-math.js、/director-studio-panes.js 与 /stage-editor.js
  const staticMath = await fetch(svc.url + '/stage-math.js', { headers: { host: new URL(svc.url).host } });
  assert.equal(staticMath.status, 200);
  const staticPanes = await fetch(svc.url + '/director-studio-panes.js', { headers: { host: new URL(svc.url).host } });
  assert.equal(staticPanes.status, 200);
  const staticEditor = await fetch(svc.url + '/stage-editor.js', { headers: { host: new URL(svc.url).host } });
  assert.equal(staticEditor.status, 200);

  // 1. 上报宿主已连接的 Agent 大模型池，并将 review 路由设为 agent-auto（零 HTTP 端点 / 零 API Key）
  const modelRep = await web('/perception/models', {
    host: 'cindy',
    models: [
      { providerId: 'google', modelId: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', modalities: ['image', 'audio', 'video'], supportsFastMode: true },
      { providerId: 'google', modelId: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', modalities: ['image', 'audio', 'video'], efforts: ['medium', 'high'] }
    ]
  });
  assert.equal(modelRep.count, 2);

  await web('/routing', { scope: 'workspace', capability: 'review', value: { method: 'agent-auto' } });
  await web('/routing', { scope: 'workspace', capability: 'image', value: { method: 'agent-mcp', server: 'mivo-tool' } });
  await web('/routing', { scope: 'workspace', capability: 'video', value: { method: 'agent-mcp', server: 'mivo-tool' } });

  const created = await mcpCall('manage_project', {
    action: 'create',
    title: 'P1全栈验收剧',
    path: path.join(works, 'P1全栈验收剧'),
    prompt: '现代总裁办，林夏与沈默当面对峙。'
  });
  const pid = created.projectId;
  await web(`/projects/${pid}/grants`, { capability: 'image', provider: 'mcp:mivo-tool', allowed: true });
  await web(`/projects/${pid}/grants`, { capability: 'video', provider: 'mcp:mivo-tool', allowed: true });

  // 写入设定库与两镜分镜
  const savedAssets = await mcpCall('save_content', {
    projectId: pid,
    kind: 'assets',
    expectedBase: null,
    operationId: 'op-assets-p1',
    value: [
      { type: 'style', name: '整体画风', description: '冷冽都市商战写实电影风' },
      { type: 'character', name: '林夏', appearance: '女，25岁，黑长直发，冷峻眼神', costume: '深灰西装外套' },
      { type: 'character', name: '沈默', appearance: '男，28岁，短发高鼻梁', costume: '黑色风衣' },
      { type: 'scene', name: '总裁办公室', description: '顶层玻璃幕墙总裁办，落地窗前办公桌与开阔走道，冷色灯光' }
    ]
  });
  if (savedAssets.state === 'candidate') {
    await web(`/projects/${pid}/revisions/${savedAssets.id}/approve`, { operationId: 'ap-assets' });
  }

  // 上传并采纳定妆照与场景图以便 prepare_generation 通过
  const pImg = path.join(root, 'portrait.png');
  await makePng(pImg);
  for (const [idx, [assetName, useSlot]] of [['林夏', 'portrait'], ['沈默', 'portrait'], ['总裁办公室', 'portrait']].entries()) {
    const att = await mcpCall('attach_media', {
      projectId: pid, asset: assetName, use: useSlot, path: pImg, operationId: `att-asset-${idx}`
    });
    await web(`/projects/${pid}/media/${att.media.id}/decide`, { verdict: 'approve', operationId: `dec-asset-${idx}` });
  }

  const savedBoard = await mcpCall('save_content', {
    projectId: pid,
    kind: 'storyboard',
    episode: 1,
    expectedBase: null,
    operationId: 'op-sb-p1',
    value: {
      episode: 1,
      shots: [
        {
          seq: 1, id: 's001', scene: '总裁办公室', framing: '近景', duration: 3, tension: 8.8,
          characters: ['林夏', '沈默'], speaker: '林夏', line: '（冷笑）这份合同从一开始就是个局。',
          camera: '镜头缓慢推近', lighting: '夜晚室内冷光', action: '林夏站在桌前冷笑抬眸直视沈默',
          prop_refs: [], image_prompt: '近景，林夏在总裁办公室桌前冷峻直视前方', video_prompt: '近景，镜头缓慢推近，林夏@图片1抬眸对沈默@图片2说话。'
        },
        {
          seq: 2, id: 's002', scene: '总裁办公室', framing: '中景', duration: 3, tension: 7.5,
          characters: ['沈默'], speaker: '', line: '',
          camera: '固定机位', lighting: '夜晚室内冷光', action: '沈默猛然拍桌转身摔门离去',
          prop_refs: [], image_prompt: '中景，沈默在办公桌旁转身', video_prompt: '中景，沈默@图片1拍桌转身快步走向门口。'
        }
      ]
    }
  });
  if (savedBoard.state === 'candidate') {
    await web(`/projects/${pid}/revisions/${savedBoard.id}/approve`, { operationId: 'ap-board' });
  }

  // 2. 验证 M4 网页 3D 走位舞台：读取默认舞台 -> 同步写回 blocking 与提示词 -> 无 Blender 序列帧直出 CFR 24fps MP4 白模
  const stageInfo = await web(`/projects/${pid}/episodes/1/shots/1/stage`);
  assert.equal(stageInfo.stage.actors.length, 2);
  assert.equal(stageInfo.shotMeta.speaker, '林夏');
  assert.equal(stageInfo.voiceDirection.emotion, 'cold_restrained');
  const savedStage = await web(`/projects/${pid}/episodes/1/shots/1/stage`, {
    stage: stageInfo.stage,
    syncBlocking: true,
    syncShotPrompt: true
  });
  assert.equal(savedStage.compiled.blockingSynced, true);
  assert.equal(savedStage.compiled.promptSynced, true);

  const frameB64 = fs.readFileSync(pImg).toString('base64');
  const capStill = await web(`/projects/${pid}/episodes/1/shots/1/stage/capture`, {
    stage: stageInfo.stage,
    use: 'previz_still',
    renderMode: 'clay',
    pngBase64: frameB64
  });
  assert.ok(capStill.attached?.previz?.mediaId, '网页 3D 舞台应能直接挂载 previz_still');

  const capVid = await web(`/projects/${pid}/episodes/1/shots/1/stage/capture`, {
    stage: stageInfo.stage,
    use: 'previz_video',
    renderMode: 'depth',
    sampleFps: 4,
    framesBase64: Array.from({ length: 12 }, () => frameB64)
  });
  assert.ok(capVid.attached?.previz?.mediaId, '无 Blender 环境也应能从网页 3D 舞台帧序列合成合法的 CFR 24fps previz_video MP4');

  // 3. 验证 M2 宿主 Agent 平台隔离感知任务闭环（inspect_review_media -> cindy-runner create/get/send/watch -> 落库缓存命中）
  const clip1 = path.join(root, 'take1.mp4');
  await makeAvClip(clip1, { duration: 3.0 });
  const take1 = await mcpCall('attach_media', {
    projectId: pid, episode: 1, shot: 's001', use: 'video', path: clip1, operationId: 'att-take1', dispatchPerception:true
  });

  const firstJob = take1.inspection?.perception?.jobKey;
  assert.ok(firstJob,JSON.stringify(take1.inspection?.perception ?? take1.inspectionError ?? take1.error));
  const shotArgs = {projectId:pid,episode:1,shot:'s001',scope:'shot',packet:true};
  const waiting = await mcpCall('get_media',shotArgs);
  assert.equal(waiting.visualObservation?.jobKey,firstJob);
  const insp1 = await mcpCall('inspect_review_media', {
    projectId: pid,
    mediaId: take1.media.id,
    dispatchPerception: true
  });
  assert.equal(insp1.perception?.jobKey,firstJob);
  assert.ok(insp1.perception, 'inspect_review_media 应构建本机音画微切片感知包');
  assert.ok(!insp1.perception.error, `perception 构建异常: ${insp1.perception.error}`);
  assert.equal(insp1.perception.selection.route.modelId, 'gemini-2.5-pro', '首镜高张力对白镜应自动路由至旗舰多模态模型');
  assert.ok(insp1.perception.jobKey, 'dispatchPerception=true 应入队宿主隐藏隔离感知任务');

  // 模拟 Cindy main.js 轮询并驱动隐藏隔离任务 create -> get -> send (带音视频微切片 attachment) -> watch 完成
  const polled1 = await runnerCall({ action: 'poll' });
  const pCmdCreate = polled1.commands.find(c => c.kind === 'perception' && c.key === insp1.perception.jobKey);
  assert.ok(pCmdCreate && pCmdCreate.phase === 'create' && pCmdCreate.hidden === true);
  assert.equal(pCmdCreate.route.modelId, 'gemini-2.5-pro');

  const ackCreate = await runnerCall({ action: 'ack', kind: 'perception', projectId: pid, key: pCmdCreate.key, phase: 'create', taskId: 'cindy_task_1' });
  assert.equal(ackCreate.next.phase, 'get');
  const ackGet = await runnerCall({ action: 'ack', kind: 'perception', projectId: pid, key: pCmdCreate.key, phase: 'get', revision: 1 });
  assert.equal(ackGet.next.phase, 'send');
  assert.ok(Array.isArray(ackGet.next.attachments) && ackGet.next.attachments.length === 1, 'send 阶段应携带本机切出的轻量微切片 base64 附件');

  await runnerCall({ action: 'ack', kind: 'perception', projectId: pid, key: pCmdCreate.key, phase: 'send', runId: 'cindy_run_1' });
  await runnerCall({
    action: 'ack',
    kind: 'perception',
    projectId: pid,
    key: pCmdCreate.key,
    phase: 'watch',
    status: 'completed',
    output: JSON.stringify({
      verdict: 'fail',
      observedModalities: ['visual', 'audio'],
      summary: '1.2s 左手五指粘连穿帮，嘴型略滞后',
      minimalDelta: '仅重绘左手自然垂落，保留面部冷笑神态',
      openingState:'林夏站在桌后',
      tailState:'林夏仍在桌后，手已垂下',
      highlights:[{start:0,end:0.9,evidence:'林夏抬眼，手指自然'}, {start:1,end:1.8,evidence:'与失败重叠'}],
      evidence: [{ excerptRange: [1.0, 1.6], box: [0.15, 0.55, 0.25, 0.25], issue: '左手穿帮', severity: 'fail' }]
    })
  });

  // 再次 inspect 同一媒体 -> 命中两级 SHA-256 缓存（0 模型重复调用）
  const inspCached = await mcpCall('inspect_review_media', { projectId: pid, mediaId: take1.media.id });
  assert.equal(inspCached.perception.cachedHit, true);
  assert.equal(inspCached.perception.finding.verdict, 'fail');
  const memory = (await mcpCall('get_media',shotArgs)).visualObservation;
  assert.equal(memory.tailState,'林夏仍在桌后，手已垂下');
  assert.equal(memory.highlights.length,1);
  assert.equal(memory.findingId,inspCached.perception.finding.id);
  assert.equal((await runnerCall({action:'poll'})).commands.some(c=>c.kind==='perception'),false);

  // 登记审片 fail，并在该版上涂抹 Inpaint 黑白二值遮罩与运镜轨迹 -> 验证返修 prepare_generation 自动注入遮罩与轨迹
  const reviewed = await mcpCall('record_review', {
    projectId: pid,
    mediaId: take1.media.id,
    method: 'agent-auto',
    reviewerModelId: 'gemini-2.5-pro',
    checks: {
      first_second: { conclusion: 'pass', evidence: '0.2s 起幅清晰' },
      action: { conclusion: 'fail', evidence: '1.2s 左手穿帮' },
      character: { conclusion: 'pass', evidence: '0.5s 服装一致' },
      framing: { conclusion: 'pass', evidence: '1.0s 近景稳定' },
      sound: { conclusion: 'pass', evidence: '0.8s 对白可辨' }
    },
    note: '左手五指穿帮需局部修复',
    operationId: 'rev-take1'
  });

  assert.equal(reviewed.review.provenance.isolatedObservationId,memory.findingId);
  assert.deepEqual(reviewed.review.highlights,memory.highlights);
  const search = await mcpCall('get_media',{projectId:pid,episode:1,query:'林夏 抬眼'});
  assert.equal(search.footageSearch.total,1);
  assert.equal(search.footageSearch.hits[0].mediaId,take1.media.id);
  assert.equal(search.footageSearch.hits[0].end,.9);
  assert.equal((await mcpCall('get_media',{projectId:pid,episode:1,query:'垂下'})).footageSearch.total,0);
  await web(`/projects/${pid}/media/${take1.media.id}/mask`, {
    mode: 'inpaint_mask',
    maskBase64: frameB64,
    overlayBase64: frameB64,
    motionVectors: compileMotionVectors([{ tool: 'arrow', vectorRole: 'camera', x1: 0.5, y1: 0.6, x2: 0.5, y2: 0.35 }]),
    prompt: '仅重绘白色遮罩内的左手五指'
  });

  const repairPrep = await mcpCall('prepare_generation', {
    projectId: pid,
    episode: 1,
    shot: 's001',
    use: 'video',
    repairMediaId: take1.media.id,
    usePrevizVideo: false
  });
  assert.equal(repairPrep.visualObservation?.minimalDelta,memory.minimalDelta);
  assert.ok(!repairPrep.request.prompt.includes(memory.minimalDelta));
  assert.ok(repairPrep.request.repair?.inpaintMaskPath, '返修请求应自动注入 Inpaint 黑白二值遮罩路径');
  assert.ok(repairPrep.request.references.some(r => r.role === 'inpaint_mask'), '返修参考图列表应包含 role=inpaint_mask');
  assert.match(repairPrep.request.prompt, /【Inpaint 局部重绘遮罩约束】/);
  assert.match(repairPrep.request.prompt, /【手绘运镜指令】/);

  // 4. 验证返修第 2 版自动激活 Dual-Clock Revision Compare（前后双切片回归包）
  const clip2 = path.join(root, 'take2.mp4');
  await makeAvClip(clip2, { duration: 3.0, freq: 520 });
  const take2 = await mcpCall('attach_media', {
    projectId: pid, episode: 1, shot: 's001', use: 'video', path: clip2, operationId: 'att-take2'
  });
  const inspCompare = await mcpCall('inspect_review_media', { projectId: pid, mediaId: take2.media.id });
  assert.equal(inspCompare.perception.operation, 'compare_revision', '返修新版应自动激活 Dual-Clock 双片回归对比');
  assert.ok(inspCompare.perception.beforeExcerpt?.sha256, '应自动打包旧版病灶微切片 beforeExcerpt');

  // 5. 验证 M5 角色试音台目录与句级情绪韵律配音
  const vCat = await web('/routing/voice-catalog');
  assert.ok(Array.isArray(vCat.presets) && vCat.presets.length >= 6);
  if (vCat.defaultEngine) {
    const aud = await web(`/projects/${pid}/assets/${encodeURIComponent('林夏')}/voice-audition`, {
      presetId: 'aloof_heroine',
      bindToCast: true,
      attachAsSample: true
    });
    assert.equal(aud.ok, true);
    assert.equal(aud.boundToVoiceCast, true);
    assert.ok(aud.media?.id);

    const synth = await mcpCall('compose_episode', { action: 'voice', 
      projectId: pid,
      episode: 1,
      shot: 's001',
      operationId: 'synth-s1'
    });
    assert.equal(synth.voiceDirection.emotion, 'cold_restrained', '（冷笑）括号提示应自动编译为 cold_restrained 情绪韵律');
    assert.equal(synth.voiceDirection.cleanLine, '这份合同从一开始就是个局。', 'TTS 朗读文本应自动剔除括号提示词');
  }
});

test('Director Studio UI 静态回归：无裸 replaceChildren 注入 null 文本节点，且右侧三栏分段页签同步 active 选中态', () => {
  const wbDir = path.resolve(import.meta.dirname, '../apps/workbench');
  const stageSrc = fs.readFileSync(path.join(wbDir, 'stage-editor.js'), 'utf8');

  const rawReplaceMatches = stageSrc.match(/\.replaceChildren\(/g) || [];
  assert.equal(rawReplaceMatches.length, 1, 'stage-editor.js 除 setChildren 封装外不得直接调原生 replaceChildren');
  assert.match(stageSrc, /rightTabBtn1\.classList\.toggle\('active',\s*rightTab\s*===\s*'world'\)/);
  assert.match(stageSrc, /rightTabBtn2\.classList\.toggle\('active',\s*rightTab\s*===\s*'lens'\)/);
  assert.match(stageSrc, /rightTabBtn3\.classList\.toggle\('active',\s*rightTab\s*===\s*'assistant'\)/);
  assert.doesNotMatch(stageSrc, /\bstyle\s*:\s*['"]/);

  for (const name of fs.readdirSync(wbDir)) {
    if (!name.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(wbDir, name), 'utf8');
    let idx = 0;
    while ((idx = src.indexOf('.replaceChildren(', idx)) !== -1) {
      let depth = 0, i = idx + '.replaceChildren'.length;
      for (; i < src.length; i++) {
        if (src[i] === '(') depth++;
        else if (src[i] === ')') { depth--; if (depth === 0) break; }
      }
      const inner = src.slice(idx + '.replaceChildren('.length, i);
      let d2 = 0, start = 0;
      const args = [];
      for (let k = 0; k < inner.length; k++) {
        const ch = inner[k];
        if (ch === '(' || ch === '[' || ch === '{') d2++;
        else if (ch === ')' || ch === ']' || ch === '}') d2--;
        else if (ch === ',' && d2 === 0) { args.push(inner.slice(start, k).trim()); start = k + 1; }
      }
      if (inner.slice(start).trim()) args.push(inner.slice(start).trim());
      for (const a of args) {
        assert.ok(!a.endsWith(': null') && !a.endsWith(': false'), `${name} 中 replaceChildren 存在未过滤的空参数: ${a.slice(0, 60)}`);
      }
      idx = i + 1;
    }
  }
});
