import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { openProject } from '../packages/project/index.js';
import { extractVerbatimPromptAnchors } from '../apps/service/kickoff.js';
import {
  run,
  measureIdenticalFrameRun,
  measureRgbSeam,
  verifyBitstreamDecode
} from '../packages/media/tools.js';
import { verifyMaster } from '../packages/media/master-qc.js';

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ob-p0-vibe-${prefix}-`));
}

async function makeTestImage(file, { width = 720, height = 1280, bg = '0x243447', boxColor = '0xf59e0b' } = {}) {
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=${bg}:size=${width}x${height}:d=1`,
    '-vf', `drawbox=x=iw*0.2:y=ih*0.2:w=iw*0.6:h=ih*0.5:color=${boxColor}:t=fill`,
    '-frames:v', '1',
    file
  ]);
}

async function makeGridImage(file) {
  // 2x2 grid: 3 textured/contrasted cells + 1 flat blank cell (bottom-right) to test retrySingles
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x808080:size=800x800:d=1',
    '-vf', [
      'drawbox=x=30:y=30:w=320:h=320:color=0x112233:t=fill',
      'drawbox=x=90:y=90:w=180:h=180:color=0xfacc15:t=fill',
      'drawbox=x=430:y=30:w=320:h=320:color=0x331122:t=fill',
      'drawbox=x=490:y=90:w=180:h=180:color=0x38bdf8:t=fill',
      'drawbox=x=30:y=430:w=320:h=320:color=0x143322:t=fill',
      'drawbox=x=90:y=490:w=180:h=180:color=0xf43f5e:t=fill'
    ].join(','),
    '-frames:v', '1',
    file
  ]);
}

async function makeFlickerClip(file, { width = 360, height = 640, duration = 2.0 } = {}) {
  // Alternates pure black and pure white at 2Hz so detectTemporalArtifacts(sampleFps=2) sees ΔY >= 180 -> M24 block
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=black:size=${width}x${height}:rate=24:d=${duration}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${duration}`,
    '-vf', "geq=lum='if(lt(mod(T,1.0),0.5),16,235)':cb=128:cr=128",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    file
  ]);
}

test('P0-1: VibeVideoAgent 零落盘信号探针（framemd5 冻帧游程 / rawvideo RGB 接缝差 / -xerror 全比特流解码）', async (t) => {
  const dir = mkTmp('probes');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const staticClip = path.join(dir, 'static.mp4');
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x336699:size=320x240:rate=20:d=1.5',
    '-f', 'lavfi', '-i', 'sine=frequency=330:duration=1.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    staticClip
  ]);

  const movingClip = path.join(dir, 'moving.mp4');
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=20:duration=1.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    movingClip
  ]);

  const runStatic = await measureIdenticalFrameRun(staticClip);
  assert.equal(runStatic.decodedFrameCount, 30);
  assert.ok(runStatic.longestIdenticalFrameRun >= 25, `纯色静止片相同帧游程应 >= 25，实际 ${runStatic.longestIdenticalFrameRun}`);

  const sameSeam = await measureRgbSeam(staticClip);
  assert.ok(sameSeam && sameSeam.meanAbsDiff < 2, `同色片首尾接缝差应极小: ${JSON.stringify(sameSeam)}`);
  assert.equal(sameSeam.seamless, true);

  const crossMismatch = await measureRgbSeam(staticClip, movingClip);
  assert.ok(crossMismatch && crossMismatch.meanAbsDiff > 26, `截然不同两片跨镜接缝差应检出跳变: ${JSON.stringify(crossMismatch)}`);
  assert.equal(crossMismatch.seamless, false);

  const okDecode = await verifyBitstreamDecode(staticClip);
  assert.equal(okDecode.passed, true);

  const qcOk = await verifyMaster({ videoFile: staticClip, profile: 'internal-preview' });
  assert.equal(qcOk.items.find(i => i.ruleId === 'QC01')?.verdict, 'pass');
  assert.equal(qcOk.items.find(i => i.ruleId === 'QC01')?.location?.fullDecode, true);
});

test('P0-2: Schema v26 原话锚点、零配置渠道自发现、L1 闪烁零抽帧短路、Crop-Before-Scale、static_25d、sliceGrid、跨集黄金锚点与模型胜率闭环', async (t) => {
  const root = mkTmp('full');
  const home = path.join(root, 'home');
  const works = path.join(root, 'works');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(works, { recursive: true });

  const svc = await startService({ home, port: 0, pollMs: 50 });
  t.after(async () => {
    await svc.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  // 1. 原话逐字锚点提取与伪造拦截
  const rawPitch = '雨夜，售票员在末班电车旁听见打票机响，捡到一张「日期是明天」的车票，片长 45 秒。';
  const anchors = extractVerbatimPromptAnchors(rawPitch);
  assert.ok(anchors.some(a => a.promptQuote === '日期是明天'));
  assert.ok(anchors.some(a => /片长 45 秒/.test(a.promptQuote)));
  assert.ok(anchors.some(a => a.promptQuote.includes('听见打票机响') && a.requiredModalities.includes('audio')));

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

  // 上报宿主模型目录以测试开局零配置渠道自发现
  await mcpCall('report_host', {
    host: 'cindy',
    executionLocation: 'local',
    supports: { sessionClaim: true, query: true, cancel: true },
    catalog: {
      image: [{ id: 'seedream-4', name: 'Seedream 4.0', location: 'cloud', providerId: 'volc' }],
      video: [{ id: 'seedance-2.5', name: 'Seedance 2.5', location: 'cloud', providerId: 'volc' }]
    }
  });

  const workPath = path.join(works, '末班车P0测试');
  const created = await mcpCall('manage_project', {
    action: 'create',
    title: '末班车P0测试',
    path: workPath,
    prompt: rawPitch
  });
  const pid = created.projectId;

  // 验证伪造原话锚点会被 savePromptAnchors 严格拦截
  const directProj = openProject(workPath);
  assert.throws(
    () => directProj.lineage.savePromptAnchors({ sourcePrompt: rawPitch, anchors: [{ promptQuote: '完全不存在于原话的幻觉要求' }] }),
    /未逐字出现/
  );
  directProj.close();

  const ko = await mcpCall('manage_project', { action: 'kickoff_inspect', projectId: pid });
  assert.ok(Array.isArray(ko.promptAnchors) && ko.promptAnchors.length >= 2, '一句话起盘应自动落库 promptAnchors');
  assert.ok(Array.isArray(ko.autoBindableRouting) && ko.autoBindableRouting.some(r => r.capability === 'image'), '应自动发现宿主已上报的可用生图渠道');

  // 配置路由并允许外发以便测试 prepare_generation
  await web('/routing', {
    scope: 'project',
    projectId: pid,
    capability: 'image',
    route: { method: 'agent-mcp', server: 'mivo-local' }
  });
  await web('/routing', {
    scope: 'project',
    projectId: pid,
    capability: 'video',
    route: { method: 'agent-mcp', server: 'mivo-local' }
  });
  await web(`/projects/${pid}/grants`, {
    capability: 'image',
    provider: 'mcp:mivo-local',
    allowed: true
  });
  await web(`/projects/${pid}/grants`, {
    capability: 'video',
    provider: 'mcp:mivo-local',
    allowed: true
  });
  await web(`/projects/${pid}/kickoff`, {
    grantEffectiveDefaults: true,
    policies: { planDefaults: { multiModelRouting: true } },
    draft: true
  });

  // 写入设定库与采纳角色定妆照 + 场景图
  const savedAssets = await mcpCall('save_content', {
    projectId: pid,
    kind: 'assets',
    expectedBase: null,
    operationId: 'op-assets-1',
    value: [
      { type: 'style', name: '整体画风', description: '冷调悬疑电影写实风' },
      { type: 'character', name: '林售票', appearance: '男，35岁，清瘦短发', costume: '深蓝旧制服外套' },
      { type: 'scene', name: '雨夜站台', description: '潮湿反光的青石板电车站台，昏黄路灯' }
    ]
  });
  if (savedAssets.state === 'candidate') {
    await web(`/projects/${pid}/revisions/${savedAssets.id}/approve`, { operationId: 'op-app-assets' });
  }

  const portraitImg = path.join(root, 'portrait.png');
  const sceneImg = path.join(root, 'scene.png');
  await makeTestImage(portraitImg, { bg: '0x1e293b', boxColor: '0xe2e8f0' });
  await makeTestImage(sceneImg, { bg: '0x0f172a', boxColor: '0x38bdf8' });

  const attPortrait = await mcpCall('attach_media', {
    projectId: pid, asset: '林售票', use: 'portrait', path: portraitImg, operationId: 'op-att-p'
  });
  await web(`/projects/${pid}/media/${attPortrait.media.id}/decide`, { verdict: 'approve', operationId: 'op-app-p' });

  const attScene = await mcpCall('attach_media', {
    projectId: pid, asset: '雨夜站台', use: 'portrait', path: sceneImg, operationId: 'op-att-s'
  });
  await web(`/projects/${pid}/media/${attScene.media.id}/decide`, { verdict: 'approve', operationId: 'op-app-s' });

  // 保存并采纳第 1 集分镜（第 1 镜为低动态空镜/静立镜触发 static_25d，第 2 镜为物理打斗镜测试模型胜率账本）
  const ep1Shots = [
    {
      id: 's001', seq: 1, duration: 3, scene: '雨夜站台', characters: [],
      framing: '全景', camera: '缓推', lighting: '雨夜路灯',
      action: '空无一人的雨夜站台长椅静置在路灯下，雨水落向石板地面',
      prop_refs: [], image_prompt: '雨夜空站台全景，路灯昏黄反光', video_prompt: '雨夜站台全景空镜，镜头缓慢推进长椅。'
    },
    {
      id: 's002', seq: 2, duration: 3, scene: '雨夜站台', characters: ['林售票'],
      framing: '中景', camera: '固定', lighting: '雨夜路灯',
      action: '林售票转身拔刀格挡黑影劈砍，相击迸出火花后将对方踹退一步',
      prop_refs: [], image_prompt: '林售票在雨夜站台格挡', video_prompt: '林售票@图片1在雨夜站台转身格挡相击迸出火花。'
    },
    {
      id: 's003', seq: 3, duration: 3, scene: '雨夜站台', characters: ['林售票'],
      framing: '近景', camera: '微推', lighting: '雨夜路灯',
      action: '林售票低头凝视手里的车票，手指轻轻摩挲票面日期',
      prop_refs: [], image_prompt: '林售票低头看车票近景', video_prompt: '林售票@图片1低头凝视手里的车票。'
    },
    {
      id: 's004', seq: 4, duration: 3, scene: '雨夜站台', characters: [],
      framing: '特写', camera: '固定', lighting: '雨夜路灯',
      action: '车票上印着明天日期的铅字在雨滴下微微反光',
      prop_refs: [], image_prompt: '车票明日日期特写', video_prompt: '车票铅字日期特写。'
    }
  ];
  const savedSb1 = await mcpCall('save_content', {
    projectId: pid, kind: 'storyboard', episode: 1, expectedBase: null, operationId: 'op-sb1',
    value: { episode: 1, shots: ep1Shots }
  });
  if (savedSb1.state === 'candidate') {
    await web(`/projects/${pid}/revisions/${savedSb1.id}/approve`, { operationId: 'op-app-sb1' });
  }

  // 2. inspect_stage(storyboard) 应同时返回 shotTierReport、storyboardGridPlan 与 promptAnchors
  const stageInspect = await mcpCall('inspect_stage', { projectId: pid, kind: 'storyboard', episode: 1 });
  assert.ok(stageInspect.shotTierReport, '应返回 shotTierReport');
  assert.ok(stageInspect.storyboardGridPlan, '应接通并返回 storyboardGridPlan');
  assert.ok(stageInspect.promptAnchors?.length >= 2, '应返回作品原话硬约束锚点');

  // 3. 多宫格首帧联画自动切格入库（3 格合格挂载 + 第 4 格纯色空白进 retrySingles）
  const gridImg = path.join(root, 'grid2x2.png');
  await makeGridImage(gridImg);
  const slicedRes = await mcpCall('attach_media', {
    projectId: pid,
    episode: 1,
    path: gridImg,
    sliceGrid: { rows: 2, cols: 2, shots: [1, 2, 3, 4] },
    operationId: 'op-slice-grid-1'
  });
  assert.equal(slicedRes.attached.length, 3, `前 3 格应切格通过入库: ${JSON.stringify(slicedRes)}`);
  assert.equal(slicedRes.retrySingles.length, 1, '第 4 格纯色空白应被单格质检标为 retrySingles');
  assert.equal(slicedRes.retrySingles[0].seq, 4);

  // 4. Tier 1 static_25d 本地零费用直出闭环（第 3 镜为非开场钩子的车票低动态近景，且已有切格首帧）
  const prepS3 = await mcpCall('prepare_generation', { projectId: pid, episode: 1, shot: 3, use: 'video' });
  assert.equal(prepS3.shotTier?.tierId, 'static_25d');
  assert.equal(prepS3.localRenderCall?.ready, true, '第 3 镜已有切格首帧图，localRenderCall 应为 ready');

  const rendered25d = await mcpCall('attach_media', {
    ...prepS3.localRenderCall.args,
    operationId: 'op-render-25d-1'
  });
  assert.equal(rendered25d.static25d.zeroPaidVideoCall, true);
  assert.equal(rendered25d.media.kind, 'video');

  // 用 Crop-Before-Scale 微距抽帧与时间窗口核验刚直出的 2.5D 视频
  const croppedInspect = await mcpCall('inspect_review_media', {
    projectId: pid,
    mediaId: rendered25d.media.id,
    crop: [120, 200, 320, 320],
    window: [0.5, 2.0],
    frameCount: 3
  });
  assert.equal(croppedInspect.frames.length, 3);
  assert.deepEqual(croppedInspect.crop, [120, 200, 320, 320]);
  assert.ok(fs.existsSync(croppedInspect.frames[0].path));

  // 5. L1 高频闪烁废片（detectTemporalArtifacts -> M24 block）零抽帧短路拦截
  const flickerFile = path.join(root, 'flicker.mp4');
  await makeFlickerClip(flickerFile);
  const resGen = await mcpCall('record_generation', {
    projectId: pid, action: 'reserve', episode: 1, shot: 2, use: 'video', operationId: 'op-res-s2'
  });
  await mcpCall('record_generation', {
    projectId: pid, action: 'submitted', generationId: resGen.generation.id,
    jobId: 'job-seedance-fail', reportedModel: 'seedance-2.5', operationId: 'op-sub-s2'
  });
  const attFlicker = await mcpCall('attach_media', {
    projectId: pid, generationId: resGen.generation.id, path: flickerFile, operationId: 'op-att-flicker'
  });

  const shortCircuited = await mcpCall('inspect_review_media', {
    projectId: pid, mediaId: attFlicker.media.id
  });
  assert.ok(shortCircuited.report.video.temporal?.flickerAlert, 'measured() 应真实执行 detectTemporalArtifacts 检出闪烁');
  assert.ok(shortCircuited.findings.some(f => f.id === 'M24' && f.level === 'block'), '应触发 M24 阻断');
  assert.equal(shortCircuited.shortCircuit, true, 'M24 严重画面闪烁应默认零抽帧短路');
  assert.equal(shortCircuited.frames.length, 0, '短路时应 0 抽帧以节省 VLM Token');

  const forcedInspect = await mcpCall('inspect_review_media', {
    projectId: pid, mediaId: attFlicker.media.id, forceFrames: true
  });
  assert.equal(forcedInspect.frames.length, 6, '传 forceFrames=true 时仍可强制提取抽帧');

  // 6. record_review 失败自动写入 model_outcomes（贝叶斯降权）与 P-NEF repair_memories，且第 3 镜高置信首帧沉淀跨集黄金锚点
  const failRev = await mcpCall('record_review', {
    projectId: pid,
    mediaId: attFlicker.media.id,
    checks: {
      visual: { conclusion: 'fail', evidence: '0.5-1.5秒画面剧烈黑白闪烁且右手持刀穿模' },
      action: { conclusion: 'fail', evidence: '1.0秒格挡动作崩坏' },
      continuity: { conclusion: 'pass', evidence: '0.0秒站位一致' },
      pacing: { conclusion: 'pass', evidence: '0.0-2.0秒时长正常' },
      sound: { conclusion: 'pass', evidence: '0.0-2.0秒环境音存在' }
    },
    note: '右手刀柄穿模且高频闪烁'
  });
  assert.equal(failRev.review.outcome, 'fail');

  // 准备返修时，型号建议读得到刚才那次审片：这张订单回报了型号、拍出的这一版审片没过，算一个样本。
  // 记录是从订单和审片现算的，一版不够数，只摆出来，不改排序。
  const prepRepair = await mcpCall('prepare_generation', {
    projectId: pid, episode: 1, shot: 2, use: 'video', repairMediaId: attFlicker.media.id
  });
  assert.ok(prepRepair.request?.prompt);
  assert.equal(prepRepair.modelMatrixAdvice.basis, 'project_record');
  assert.deepEqual(prepRepair.modelMatrixAdvice.records.map(r => [r.family, r.passed, r.total, r.counted]), [['seedance', 0, 1, false]]);

  // 对第 3 镜切格首帧执行高置信审片通过，使其沉淀进 visual_anchors，随后在第 2 集验证跨集自动挂载 golden_anchor
  const s3FirstFrameId = slicedRes.attached.find(a => a.seq === 3).mediaId;
  const passFf3 = await mcpCall('record_review', {
    projectId: pid,
    mediaId: s3FirstFrameId,
    checks: { image: { conclusion: 'pass', evidence: '人物五官服装与定妆一致，雨夜路灯光比准确' } },
    aestheticScores: { composition: 5, lighting: 5, color: 4, texture: 5, expression: 5, storytelling: 5 }
  });
  assert.equal(passFf3.review.outcome, 'pass');
  assert.ok((passFf3.goldenAnchorsSaved ?? 0) >= 1, '高分首帧应自动沉淀进跨集黄金锚点库');

  // 新建并采纳第 2 集分镜，检验 prepare_generation 自动挂载前集 golden_anchor
  const savedSb2 = await mcpCall('save_content', {
    projectId: pid, kind: 'storyboard', episode: 2, expectedBase: null, operationId: 'op-sb2',
    value: {
      episode: 2,
      shots: [{
        id: 's201', seq: 1, duration: 3, scene: '雨夜站台', characters: ['林售票'],
        framing: '近景', camera: '固定', lighting: '雨夜路灯',
        action: '林售票站在雨夜站台抬头望向远方轨道',
        prop_refs: [], image_prompt: '林售票在雨夜站台抬头', video_prompt: '林售票@图片1在雨夜站台抬头望向远方轨道。'
      }]
    }
  });
  if (savedSb2.state === 'candidate') {
    await web(`/projects/${pid}/revisions/${savedSb2.id}/approve`, { operationId: 'op-app-sb2' });
  }

  const prepEp2Video = await mcpCall('prepare_generation', {
    projectId: pid, episode: 2, shot: 1, use: 'video'
  });
  assert.ok(
    prepEp2Video.request.references.some(r => r.role === 'golden_anchor' && r.fromEpisode === 1),
    `第 2 集准备出片应自动挂载第 1 集沉淀的黄金实拍锚点: ${JSON.stringify(prepEp2Video.request.references)}`
  );
});
