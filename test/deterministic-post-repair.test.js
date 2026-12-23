import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openProject } from '../packages/project/index.js';
import { reviewHandoffInstruction } from '../apps/service/review-handoff.js';
import { compactMcpBody } from '../apps/service/mcp-compact.js';
import { startService } from '../apps/service/server.js';
import { formatFor } from '../packages/media/compose.js';
import { retimeSrtText, retimeTimeline } from '../packages/media/post-repair.js';
import { run, probe, measureImage, compareFramePair } from '../packages/media/tools.js';
import { highRiskShotIssues } from '../packages/production/qc-rules.js';
import { promptBugIssues } from '../packages/production/shot-prompt-template.js';
import { inspectStage } from '../packages/production/stage-kits.js';
import { judge } from '../packages/production/review-kit.js';

function tmpDir(prefix = 'ob-det-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

async function boot(home, opts = {}) {
  const svc = await startService({ home, port: 0, pollMs: 50, ...opts });
  let rpc = 0;
  const host = token => async (name, args = {}) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body = null) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, headers: r.headers, data };
  };
  return { svc, host, web };
}

async function makeVideoClip(file, { duration = 2.0, width = 360, height = 640, driftTail = false } = {}) {
  const vf = driftTail
    ? `scale=${width}:${height},eq=brightness='0.3*min(1,t/${duration})':eval=frame`
    : `scale=${width}:${height}`;
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `testsrc=duration=${duration}:size=${width}x${height}:rate=24`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${duration}`,
    '-vf', vf,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ar', '44100', '-ac', '2',
    file
  ]);
}

async function makePng(file, { color = '0x808080', fgBox = null, width = 360, height = 640 } = {}) {
  const vf = fgBox
    ? `drawbox=x=iw*0.3:y=ih*0.25:w=iw*0.4:h=ih*0.5:color=${fgBox}:t=fill`
    : 'null';
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:size=${width}x${height}:d=1`,
    '-frames:v', '1',
    '-vf', vf,
    file
  ]);
}

async function setupProject(t, prefix) {
  const dir = tmpDir(prefix + '-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(() => svc.close());
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  // 上报可用模型能力并授权外发，避免缺少路由阻断
  await agent('report_host', {
    host: 'cindy',
    executionLocation: 'local',
    supports: { image: ['generate', 'edit'], video: ['generate', 'edit'] },
    catalog: {
      image: [{ id: 'img-1', providerId: 'p', name: 'img-1', location: 'local' }],
      video: [{ id: 'vid-1', providerId: 'p', name: 'vid-1', location: 'local' }]
    }
  });

  const workDir = path.join(dir, 'work');
  const created = await agent('manage_project', { action: 'create',  path: workDir, title: '确定性测试短剧', preset: 'quick_shoot' });
  assert.ok(created.projectId, JSON.stringify(created.error));
  const pid = created.projectId;
  await agent('manage_project', {
    projectId: pid,
    action: 'kickoff_apply',
    preset: 'quick_shoot',
    grantEffectiveDefaults: true,
    userConfirmation: '同意测试项目外发到默认路由'
  });
  await web(`/projects/${pid}/grants`, { capability: 'image', provider: 'mcp:mivo-tool', allowed: true });
  await web(`/projects/${pid}/grants`, { capability: 'video', provider: 'mcp:mivo-tool', allowed: true });
  await web(`/projects/${pid}/policies`, { assetPrepPolicy: { missingRefMode: 'text_fallback' } });

  const approve = async id => {
    const res = await web(`/projects/${pid}/revisions/${id}/approve`, { operationId: 'ok-' + id });
    assert.equal(res.status, 200, JSON.stringify(res.data));
  };

  const assets = await agent('save_content', { kind: 'assets', 
    projectId: pid,
    value: [
      { type: 'style', name: '整体画风', description: '2D手绘动画，线条干净' },
      { type: 'scene', name: '茶室', description: '木桌与冷灰墙面，左侧窗户透入暖黄斜光' },
      { type: 'character', name: '林夏', appearance: '二十岁青年女子，左眼角有细小泪痣，短发', costume: '深蓝连帽衫' }
    ],
    expectedBase: null,
    operationId: 'op-assets'
  });
  assert.ok(assets.id, JSON.stringify(assets.error));
  await approve(assets.id);

  const ep = await agent('save_content', { kind: 'episode', 
    projectId: pid,
    episode: 1,
    title: '第一集',
    text: '【场景1】茶室\n△林夏坐在木桌旁，端起白瓷茶杯。',
    expectedBase: null,
    operationId: 'op-ep'
  });
  assert.ok(ep.id, JSON.stringify(ep.error));
  await approve(ep.id);

  const sb = await agent('save_content', { kind: 'storyboard', 
    projectId: pid,
    episode: 1,
    value: {
      shots: [{
        duration: 4,
        scene: '茶室',
        characters: ['林夏'],
        framing: '中景',
        camera: '固定',
        action: '林夏端起桌上的白瓷茶杯轻抿一口后放下',
        image_prompt: '中景，林夏坐在木桌前右侧62%处，桌上摆着一只白瓷茶杯，左侧窗光照亮侧脸',
        last_frame_prompt: '中景，林夏坐在木桌前右侧62%处，白瓷茶杯放回桌面原位，嘴角微扬',
        video_prompt: '【动作过程】林夏右手端起白瓷茶杯抿一口再放回桌面，全程不说话，嘴唇自然闭合。',
        end_state: '林夏坐在木桌前，茶杯放回原位',
        first_frame_source: 'independent',
        first_frame_reason: '本集开场首镜'
      }]
    },
    expectedBase: null,
    operationId: 'op-sb'
  });
  assert.ok(sb.id, JSON.stringify(sb.error));
  await approve(sb.id);

  const shotInfo = await agent('get_media', { projectId: pid, scope: 'episode', episode: 1 });
  assert.ok(shotInfo.shots?.[0]?.id, JSON.stringify(shotInfo));
  const shotId = shotInfo.shots[0].id;
  return { dir, workDir, svc, agent, web, pid, shotId, token:tok };
}

test('P0-1：FFmpeg 本地微创修补（裁首尾/数字推镜/尾端拉色）零成本零预算消耗 + 1080p 超分交付', async t => {
  assert.equal(formatFor('final', 'portrait', '720p').width, 720);
  assert.equal(formatFor('final', 'portrait', '720p').height, 1280);
  const up = formatFor('final', 'portrait', '1080p_upscale');
  assert.equal(up.width, 1080);
  assert.equal(up.height, 1920);
  assert.equal(up.upscaleSharpen, true);

  const { dir, workDir, agent, web, pid, shotId } = await setupProject(t, 'p0-repair');
  const rawMp4 = path.join(dir, 'take-drift.mp4');
  await makeVideoClip(rawMp4, { duration: 2.0, width: 360, height: 640, driftTail: true });

  const attached = await agent('attach_media', {
    projectId: pid, episode: 1, shot: shotId, use: 'video', path: rawMp4, operationId: 'op-vid-1'
  });
  assert.ok(attached.media?.id, JSON.stringify(attached.error));

  const beforeMedia = await agent('get_media', { projectId: pid, scope: 'shot', episode: 1, shot: shotId });
  const usedBefore = beforeMedia.uses.video.budget.used;

  // 通过 MCP attach_media(localRepair) 执行微创修补
  const repaired = await agent('attach_media', {
    projectId: pid,
    repairFromMediaId: attached.media.id,
    localRepair: { headCut: 0.25, tailCut: 0.25, zoomStart: 1.0, zoomEnd: 1.12, focusX: 0.62, focusY: 0.38, colorAnchor: true, sharpen: 0.2 },
    operationId: 'op-repair-1'
  });
  assert.equal(repaired.sourceMediaId, attached.media.id, JSON.stringify(repaired.error));
  assert.equal(repaired.media.source, 'local_repair');
  assert.ok(repaired.applied.some(a => a.op === 'trim_edges'));
  assert.ok(repaired.applied.some(a => a.op === 'digital_push'));
  assert.ok(repaired.applied.some(a => a.op === 'color_anchor'));
  const outInfo = await probe(path.join(workDir, repaired.media.file));
  assert.ok(outInfo.video.duration >= 1.3 && outInfo.video.duration <= 1.7, `期望裁切后约 1.5s，实际 ${outInfo.video.duration}`);
  assert.equal(outInfo.video.width, 360);
  assert.equal(outInfo.video.height, 640);

  // HTTP /repair-local 路由也应正常工作且零预算消耗
  const httpRepair = await web(`/projects/${pid}/media/${attached.media.id}/repair-local`, {
    tailCut: 0.2, operationId: 'op-http-repair'
  });
  assert.equal(httpRepair.status, 200, JSON.stringify(httpRepair.data));
  assert.equal(httpRepair.data.media.source, 'local_repair');

  const afterMedia = await agent('get_media', { projectId: pid, scope: 'shot', episode: 1, shot: shotId });
  assert.equal(afterMedia.uses.video.budget.used, usedBefore);

  // 采纳修补版并使用 1080p_upscale 合成交付
  const dec = await web(`/projects/${pid}/media/${repaired.media.id}/decide`, { verdict: 'approve', operationId: 'op-dec-1' });
  assert.equal(dec.status, 200, JSON.stringify(dec.data));
  await web(`/projects/${pid}/policies`, { planDefaults: { deliveryResolution: '1080p_upscale' } });
  const composed = await web(`/projects/${pid}/delivery/1`, { mode: 'final', wait: 30 });
  assert.equal(composed.status, 200, JSON.stringify(composed.data));
  assert.equal(composed.data.render.state, 'done');
  const finalInfo = await probe(path.join(workDir, composed.data.render.media.file));
  assert.equal(finalInfo.video.width, 1080);
  assert.equal(finalInfo.video.height, 1920);
});

test('P0-2：8 大高风险物理死穴与高频模型 Bug 静态预检（P08/B20）', () => {
  const assets = [{ type: 'character', name: '刀疤男', appearance: '三十岁男子，左眼刀疤明显' }];
  const riskyShot = {
    seq: 1,
    scene: '廊道',
    characters: ['刀疤男'],
    framing: '大俯拍特写',
    camera: '固定',
    action: '刀疤男从漆黑暗室推门步入刺眼阳光中，在镜子里一边穿针引线一边转身露出微表情，还拿起桌上钥匙并看手机屏幕内容',
    image_prompt: '固定画面，众人同时举起好几封信，可爱的云飘在窗外，角色站着不动',
    video_prompt: '大俯拍特写，刀疤男转身。',
    duration: 4,
    line: ''
  };
  const risks = highRiskShotIssues(riskyShot, assets);
  assert.ok(risks.some(r => r.includes('[倒影]')));
  assert.ok(risks.some(r => r.includes('[清晰文字]')));
  assert.ok(risks.some(r => r.includes('[精细手部]')));
  assert.ok(risks.some(r => r.includes('[光影剧变]')));
  assert.ok(risks.some(r => r.includes('[大俯拍面部]')));
  assert.ok(risks.some(r => r.includes('[不对称特征]')));

  const bugs = promptBugIssues({ ...riskyShot, characters: ['刀疤男', '路人'] });
  assert.ok(bugs.some(b => b.includes('拟人词')));
  assert.ok(bugs.some(b => b.includes('道具数量模糊')));
  assert.ok(bugs.some(b => b.includes('同时齐步')));
  assert.ok(bugs.some(b => b.includes('闭口')));
  assert.ok(bugs.some(b => b.includes('钥匙')));

  const deadFrameBugs = promptBugIssues({
    seq: 2, camera: '固定', framing: '全景', characters: ['刀疤男'],
    image_prompt: '大厅角落，男子站着不动', video_prompt: '固定机位，男子站着不动。'
  });
  assert.ok(deadFrameBugs.some(b => b.includes('微动态')));

  const report = inspectStage('prompt', {
    episode: { no: 1, script: '' },
    shots: [{ ...riskyShot, scene: '廊道' }],
    assets: [...assets, { type: 'scene', name: '廊道', description: '长廊' }]
  });
  assert.ok(report.findings.some(f => f.id === 'P08'));
});

test('P1：先尾后首流程（last_frame -> first_frame 剥离 -> video 双帧）、叠图色差与灰阶分离度预检', async t => {
  const { dir, agent, web, pid, shotId } = await setupProject(t, 'p1-frames');

  await web(`/projects/${pid}/policies`, {
    firstFramePolicy: { mode: 'on', tailFrameMode: 'on', frameOrder: 'tail_first' }
  });

  // 1. 先准备尾帧
  const tailPrep = await agent('prepare_generation', { projectId: pid, episode: 1, shot: shotId, use: 'last_frame' });
  assert.equal(tailPrep.use, 'last_frame', JSON.stringify(tailPrep.error));
  assert.match(tailPrep.request.prompt, /尾帧锁定画面/);
  assert.doesNotMatch(tailPrep.request.prompt, /第一帧画面|起幅微表情定格|本镜起幅要锁定/);

  const tailPng = path.join(dir, 'tail.png');
  await makePng(tailPng, { color: '0x202830', fgBox: '0xe0d0c0' });
  const tailAttached = await agent('attach_media', {
    projectId: pid, episode: 1, shot: shotId, use: 'last_frame', path: tailPng, operationId: 'op-tail-1'
  });
  assert.ok(tailAttached.media?.id, JSON.stringify(tailAttached.error));
  await web(`/projects/${pid}/media/${tailAttached.media.id}/decide`, { verdict: 'approve', operationId: 'op-app-tail' });

  // 2. 再准备首帧：自动注入尾帧锚点与先尾后首剥离约束
  const firstPrep = await agent('prepare_generation', { projectId: pid, episode: 1, shot: shotId, use: 'first_frame' });
  assert.equal(firstPrep.request.references[0].role, 'tail_anchor');
  assert.match(firstPrep.request.prompt, /参考图1「尾帧锚点」/);
  assert.equal(firstPrep.request.tailAnchor.mediaId, tailAttached.media.id);
  assert.match(firstPrep.request.prompt, /先尾后首剥离约束/);

  // 3. 上传一张低对比且明显色偏的首帧图，检验 inspect_review_media 检出 M23 与 M24
  const firstBadPng = path.join(dir, 'first-bad.png');
  await makePng(firstBadPng, { color: '0xd8d8d0', fgBox: '0xd4d4cc' });
  const firstAttached = await agent('attach_media', {
    projectId: pid, episode: 1, shot: shotId, use: 'first_frame', path: firstBadPng, operationId: 'op-first-1'
  });
  const reviewImg = await agent('inspect_review_media', { projectId: pid, mediaId: firstAttached.media.id });
  assert.ok(reviewImg.framePairCheck);
  assert.equal(reviewImg.framePairCheck.ok, false);
  assert.ok(reviewImg.findings.some(f => f.id === 'M24'));
  assert.ok(reviewImg.findings.some(f => f.id === 'M23'));

  // 4. 采纳首帧后准备视频：同时携带 firstFrame 与 lastFrame
  await web(`/projects/${pid}/media/${firstAttached.media.id}/decide`, { verdict: 'approve', operationId: 'op-app-first' });
  const vidPrep = await agent('prepare_generation', { projectId: pid, episode: 1, shot: shotId, use: 'video' });
  assert.equal(vidPrep.request.firstFrame.mediaId, firstAttached.media.id);
  assert.equal(vidPrep.request.lastFrame.mediaId, tailAttached.media.id);

  // 5. 校验 measureImage 与 compareFramePair 直接调用
  const imgStats = await measureImage(tailPng);
  assert.ok(imgStats.fgBgLumaDelta > 4);
  const pairSame = await compareFramePair(tailPng, tailPng);
  assert.equal(pairSame.ok, true);
  const m23 = judge({ video: { width: 360, height: 640, framesAnalyzed: 1, tonalRange: 18, fgBgLumaDelta: 1.5 } }, { kind: 'asset' });
  assert.ok(m23.some(f => f.id === 'M23'));

  // 6. 工作台 UI 源码包含黄金线与灰度预检开关
  const panelSrc = fs.readFileSync(path.resolve('apps/workbench/media-panel.js'), 'utf8');
  assert.match(panelSrc, /灰度预检/);
});

test('P2：Supervisor 红线透传（writingGuide/prepareGeneration/recordReview）与 Budget Proxy 预算预警', async t => {
  const { dir, agent, web, pid, shotId } = await setupProject(t, 'p2-proxy');

  await web(`/projects/${pid}/policies`, {
    retryPolicy: { shotChances: 2 },
    planDefaults: {
      budgetWarnRatio: 0.5,
      redlines: ['全程严禁背景文字', '林夏左眼泪痣不可换边']
    }
  });

  const guide = await agent('get_writing_guide', { projectId: pid, kind: 'storyboard' });
  assert.deepEqual(guide.productionPolicies.redlines, ['全程严禁背景文字', '林夏左眼泪痣不可换边']);
  assert.ok(guide.productionPolicies.rules.some(r => r.key === 'redlines'));

  // 预留 1 次达到 1/2 = 0.5 >= budgetWarnRatio，再次 prepareGeneration 应触发预算代理警告
  const res1 = await agent('record_generation', {
    projectId: pid, action: 'reserve', episode: 1, shot: shotId, use: 'video', operationId: 'op-res-1'
  });
  assert.ok(res1.generation?.id, JSON.stringify(res1.error));
  const clip = path.join(dir, 'fail-take.mp4');
  await makeVideoClip(clip, { duration: 1.5, width: 360, height: 640 });
  const attached = await agent('attach_media', {
    projectId: pid, episode: 1, shot: shotId, use: 'video', path: clip, operationId: 'op-vid-p2'
  });

  const rev = await agent('record_review', {
    projectId: pid,
    mediaId: attached.media.id,
    checks: {
      visual: { conclusion: 'fail', evidence: '0.0-0.2秒边缘轻微色偏' },
      action: { conclusion: 'pass', evidence: '0.2-1.4秒动作正常' },
      continuity: { conclusion: 'not_applicable', evidence: '第一镜无前镜' },
      pacing: { conclusion: 'pass', evidence: '0.0-1.5秒节奏流畅' },
      sound: { conclusion: 'pass', evidence: '0.0-1.5秒音频正常' }
    }
  });
  assert.ok(rev.localRepairHint, JSON.stringify(rev.error));
  assert.equal(rev.localRepairHint.mediaId, attached.media.id);
  assert.deepEqual(rev.activeRedlines, ['全程严禁背景文字', '林夏左眼泪痣不可换边']);

  const prep = await agent('prepare_generation', {
    projectId: pid, episode: 1, shot: shotId, use: 'video', repairMediaId: attached.media.id
  });
  assert.deepEqual(prep.activeRedlines, ['全程严禁背景文字', '林夏左眼泪痣不可换边'], JSON.stringify(prep.error));
  assert.match(prep.budgetWarning, /1\/2/);
  assert.equal(prep.localRepairFirst, true);
});

test('Fix1+3+4+6：动态画幅 16:9、审片秒数/抽帧/听写能力约束、盲审字段与自动微创修补+跨镜接戏检查', async t => {
  const { dir, agent, web, pid } = await setupProject(t, 'fix-review');

  // 16:9 横屏项目，准备 2 镜（第 2 镜接上一镜尾帧）
  await web(`/projects/${pid}/policies`, { planDefaults: { aspectRatio: 'landscape' } });
  const sb = await agent('save_content', { kind: 'storyboard', 
    projectId: pid,
    episode: 1,
    value: {
      shots: [
        {
          duration: 3, scene: '茶室', characters: ['林夏'], framing: '中景', camera: '固定',
          action: '林夏抬眼看向门口并轻声打招呼',
          image_prompt: '中景，林夏坐在茶室右侧62%处，左侧窗光照亮侧脸',
          video_prompt: '林夏抬眼看向门口并说："请进吧"',
          end_state: '林夏抬眼微笑望向门口', line: '请进吧',
          first_frame_source: 'independent', first_frame_reason: '首镜独立'
        },
        {
          duration: 3, scene: '茶室', characters: ['林夏'], framing: '近景', camera: '固定',
          action: '林夏继续保持微笑起身迎客',
          image_prompt: '近景，林夏站在茶室桌边',
          video_prompt: '承接上一镜姿态，林夏微笑起身，全程不说话',
          end_state: '林夏起身站在桌旁', line: '',
          first_frame_source: 'previous_tail', first_frame_reason: '承接上一镜'
        }
      ]
    },
    expectedBase: (await agent('get_content', { projectId: pid, kind: 'storyboard', episode: 1 })).accepted.id,
    operationId: 'op-sb-2shot'
  });
  assert.ok(sb.id, JSON.stringify(sb.error));
  await web(`/projects/${pid}/revisions/${sb.id}/approve`, { operationId: 'ok-sb-2' });
  const epMedia = await agent('get_media', { projectId: pid, scope: 'episode', episode: 1 });
  const shot1 = epMedia.shots[0].id;
  const shot2 = epMedia.shots[1].id;

  const clip1 = path.join(dir, 'clip1-16x9.mp4');
  await makeVideoClip(clip1, { duration: 1.8, width: 640, height: 360, driftTail: true });
  const att1 = await agent('attach_media', { projectId: pid, episode: 1, shot: shot1, use: 'video', path: clip1, operationId: 'op-c1' });
  await web(`/projects/${pid}/media/${att1.media.id}/decide`, { verdict: 'approve', operationId: 'ok-c1' });

  // 另一镜故意使用不同亮度与比例测试跨镜 M26（保留 16:9 以单独验证无 M14 误报）
  const clip2 = path.join(dir, 'clip2-16x9.mp4');
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x101010:size=640x360:d=1.6:r=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.6',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip2
  ]);
  const att2 = await agent('attach_media', { projectId: pid, episode: 1, shot: shot2, use: 'video', path: clip2, operationId: 'op-c2' });

  // 1. 动态画幅 16:9 不误报 M14 + clip1 检测出 M25 / suggestedLocalRepair + transcript 缓存
  const rev1Inspect = await agent('inspect_review_media', {
    projectId: pid, mediaId: att1.media.id, transcribe: true, transcriptText: '完全不匹配的台词文本'
  });
  assert.equal(rev1Inspect.context.aspect, '16:9');
  assert.ok(!rev1Inspect.findings.some(f => f.id === 'M14'), `16:9 不应误报 M14: ${JSON.stringify(rev1Inspect.findings)}`);
  assert.ok(rev1Inspect.suggestedLocalRepair, 'driftTail 应自动给出 suggestedLocalRepair');
  assert.equal(rev1Inspect.suggestedLocalRepair.colorAnchor, true);
  assert.ok(rev1Inspect.findings.some(f => f.id === 'M25'));
  assert.equal(rev1Inspect.transcript.text, '完全不匹配的台词文本');

  // 2. clip2 跨镜与 clip1 比对产出 continuityFrameCheck 与 M26
  const rev2Inspect = await agent('inspect_review_media', { projectId: pid, mediaId: att2.media.id });
  assert.ok(rev2Inspect.continuityFrameCheck, JSON.stringify(rev2Inspect));
  assert.equal(rev2Inspect.continuityFrameCheck.ok, false);
  assert.ok(rev2Inspect.findings.some(f => f.id === 'M26'));

  // 3. P2: pending reviewPriority 应将有机器问题/可局部修复的镜排在普通待审前
  const statusRes = await web(`/projects/${pid}/plan`);
  assert.equal(statusRes.status, 200);
  const shot2Blocker = statusRes.data.blockers.find(b => b.mediaId === att2.media.id);
  assert.ok(shot2Blocker, JSON.stringify(statusRes.data.blockers));
  assert.equal(shot2Blocker.reviewPriority, 'high');

  // 4. settle() 边界与能力校验证明：越界秒数 / 未抽高密度帧 / transcript 对词不符
  const baseChecks = {
    visual: { conclusion: 'pass', evidence: '0.0-1.5秒构图稳定' },
    action: { conclusion: 'pass', evidence: '0.2-1.5秒动作连贯' },
    continuity: { conclusion: 'not_applicable', evidence: '首镜无前镜' },
    pacing: { conclusion: 'pass', evidence: '0.0-1.5秒节奏自然' },
    sound: { conclusion: 'pass', evidence: '0.0-1.5秒音频正常' }
  };
  const oobReview = await agent('record_review', {
    projectId: pid, mediaId: att1.media.id,
    checks: { ...baseChecks, visual: { conclusion: 'pass', evidence: '99.0秒画面清晰' } }
  });
  assert.equal(oobReview.review.outcome, 'pending');
  assert.ok(oobReview.review.reasons.some(r => /超出素材真实时长/.test(r)), JSON.stringify(oobReview.review.reasons));

  const missingDenseReview = await agent('record_review', {
    projectId: pid, mediaId: att1.media.id, method: 'dense_frames', checks: baseChecks
  });
  assert.equal(missingDenseReview.review.outcome, 'pending');
  assert.ok(missingDenseReview.review.reasons.some(r => /dense_frames/.test(r)));

  const badTranscriptReview = await agent('record_review', {
    projectId: pid, mediaId: att1.media.id, method: 'transcript', checks: baseChecks
  });
  assert.equal(badTranscriptReview.review.outcome, 'pending');
  assert.ok(badTranscriptReview.review.reasons.some(r => /转写吻合度/.test(r)), JSON.stringify(badTranscriptReview.review.reasons));

  assert.equal(missingDenseReview.review.checks.sound.conclusion, 'unverified');
  // A separate listening pass can accompany visual sampling.
  baseChecks.sound.method = 'listening';
  // 通过 denseFrames=true + 盲审三字段记录真实审片
  await agent('inspect_review_media', { projectId: pid, mediaId: att1.media.id, denseFrames: true });
  const goodReview = await agent('record_review', {
    projectId: pid, mediaId: att1.media.id, method: 'dense_frames', checks: baseChecks,
    observedAction: '林夏右手端杯轻抿', heardLine: '请进吧', tailState: '角色面向镜头微笑停顿'
  });
  assert.equal(goodReview.review.outcome, 'pass', JSON.stringify(goodReview.review.reasons));
  assert.equal(goodReview.review.checks.sound.method, 'listening');
  assert.equal(goodReview.review.checks.pacing.method, 'dense_frames');
  assert.match(goodReview.review.note, /实见动作：林夏右手端杯轻抿/);
  assert.match(goodReview.review.note, /实听台词：请进吧/);
  assert.match(goodReview.review.note, /实际镜尾：角色面向镜头微笑停顿/);
  await web(`/projects/${pid}/policies`, { planDefaults: { aestheticGate:true } });
  const partial = await agent('record_review', { projectId:pid, mediaId:att1.media.id, method:'dense_frames',
    checks:baseChecks, aestheticScores:{composition_lighting:5} });
  assert.equal(partial.review.outcome,'pending',JSON.stringify(partial.review));
  assert.equal(partial.review.aesthetic.complete,false);
  const follow = await agent('inspect_review_media',partial.guidance.args);
  assert.deepEqual(follow.reviewTemplate, partial.reviewTemplate);
  assert.deepEqual(follow.requiredAestheticScores, Object.keys(partial.reviewTemplate.aestheticScores));
  assert.equal(follow.requiredAestheticScores.length,5);
  assert.ok(!follow.requiredAestheticScores.includes('composition_lighting'));
  assert.equal((await agent('record_review',{...partial.reviewTemplate,aestheticScores:{composition_lighting:4}})).error.code,'INVALID');
  const supplement = await agent('record_review', {...partial.reviewTemplate, aestheticScores:{anti_ai_texture:4,micro_acting:4,dramatic_tension:4,editing_rhythm:4,audio_emotion:4}});
  assert.equal(supplement.review?.outcome,'pass',JSON.stringify(supplement.error??supplement.review?.reasons));
  assert.equal(supplement.review.aesthetic.complete,true);
});

test('Fix2+6：Shot 文字关 inspect_stage(kind=gate) 门禁强制阻断 + 红线确定性冲突检测 B21/P09', async t => {
  const { agent, web, pid, shotId } = await setupProject(t, 'fix-gate-redline');

  // 1. 启用红线 + 文字关强制门禁
  await web(`/projects/${pid}/policies`, {
    planDefaults: {
      enforceTextGate: true,
      redlines: ['禁止白发角色', '严禁现代霓虹灯']
    }
  });

  // 2. 分镜/单镜红线冲突检测（正中冲突报 B21/P09，否定语境不误报）
  const boardCheck = inspectStage('storyboard', {
    episode: { no: 1 },
    redlines: ['禁止白发角色', '严禁现代霓虹灯'],
    shots: [
      {
        seq: 1, duration: 4, scene: '茶室', characters: ['林夏'], framing: '中景', camera: '固定',
        action: '林夏看茶室镜子倒影中的白发角色',
        image_prompt: '中景，林夏看着镜子里的白发身影',
        video_prompt: '中景，镜子倒影中的白发角色转身',
        first_frame_source: 'independent', first_frame_reason: '开场'
      },
      {
        seq: 2, duration: 4, scene: '茶室', characters: ['林夏'], framing: '近景', camera: '固定',
        action: '茶室安静无风，禁止现代霓虹灯入画',
        image_prompt: '近景，茶室木桌，没有白发角色也没有现代霓虹灯',
        video_prompt: '近景，林夏低头喝茶',
        first_frame_source: 'independent', first_frame_reason: '独立'
      }
    ]
  });
  const b21 = boardCheck.findings.filter(f => f.id === 'B21');
  assert.equal(b21.length, 1, JSON.stringify(boardCheck.findings));
  assert.equal(b21[0].seq, 1);

  // 保存双人接触高风险镜头到作品中，验证 prepare_generation & record_generation 门禁 + inspect_stage(prompt/gate)
  const acceptedAssets = (await agent('get_content', { projectId: pid, kind: 'assets' })).accepted;
  const twoCast = await agent('save_content', { kind: 'assets', 
    projectId: pid,
    value: [
      ...(acceptedAssets.value || []),
      { type: 'character', name: '顾沉', appearance: '二十五岁青年男子，剑眉冷峻，黑发短碎', costume: '黑色长风衣' }
    ],
    expectedBase: acceptedAssets.id,
    operationId: 'op-assets-2cast'
  });
  assert.ok(twoCast.id, JSON.stringify(twoCast.error));
  await web(`/projects/${pid}/revisions/${twoCast.id}/approve`, { operationId: 'ok-assets-2cast' });

  const acceptedSb = (await agent('get_content', { projectId: pid, kind: 'storyboard', episode: 1 })).accepted.id;
  const riskSb = await agent('save_content', { kind: 'storyboard', 
    projectId: pid,
    episode: 1,
    value: {
      shots: [{
        id: shotId, duration: 4, scene: '茶室', characters: ['林夏', '顾沉'], framing: '中景', camera: '固定',
        action: '林夏右手抓住顾沉左腕阻止他转身离开，目光望向茶室镜子倒影',
        image_prompt: '中景，林夏右手抓住顾沉左腕，顾沉背对镜头准备离开，镜子倒影可见白发角色掠过',
        video_prompt: '中景，林夏右手抓住顾沉左腕拉回桌前，两人站立对峙，全程不说话。',
        end_state: '林夏拉住顾沉左腕停在木桌旁',
        first_frame_source: 'independent', first_frame_reason: '开场首镜'
      }]
    },
    expectedBase: acceptedSb,
    operationId: 'op-risk-sb'
  });
  assert.ok(riskSb.id, JSON.stringify(riskSb.error));
  const appRisk = await web(`/projects/${pid}/revisions/${riskSb.id}/approve`, { operationId: 'ok-risk-sb' });
  assert.equal(appRisk.status, 200, JSON.stringify(appRisk.data));

  const promptStage = await agent('inspect_stage', { projectId: pid, kind: 'prompt', episode: 1, seq: 1 });
  assert.ok(promptStage.checks, JSON.stringify(promptStage));
  assert.ok(promptStage.checks.findings.some(f => f.id === 'P09'), JSON.stringify(promptStage));

  // prepare_generation 应显式提示 gateRequired；直接 reserve 应被 CONFLICT 拦截
  const prepBlocked = await agent('prepare_generation', { projectId: pid, episode: 1, shot: shotId, use: 'video' });
  assert.ok(prepBlocked.gateRequired, JSON.stringify(prepBlocked));
  assert.equal(prepBlocked.gateRequired.tool, 'inspect_stage');

  const blockedReserve = await agent('record_generation', {
    projectId: pid, action: 'reserve', episode: 1, shot: shotId, use: 'video', operationId: 'op-blocked-res'
  });
  assert.equal(blockedReserve.error?.code, 'CONFLICT', JSON.stringify(blockedReserve));

  // 先全集检查 gate 状态，再 preview 单镜 gate，再 submit gate
  const gateAll = await agent('inspect_stage', { projectId: pid, kind: 'gate', episode: 1 });
  assert.equal(gateAll.checks.facts.perShot[0].gates.text.required, true);
  assert.equal(gateAll.checks.facts.perShot[0].ready, false);

  const gatePreview = await agent('inspect_stage', { projectId: pid, kind: 'gate', episode: 1, seq: 1 });
  assert.ok(Array.isArray(gatePreview.checks) && gatePreview.checks.length > 0, JSON.stringify(gatePreview));
  assert.ok(gatePreview.fingerprint);

  const checks = Object.fromEntries(gatePreview.checks.map(item => [
    item.id,
    item.mayAnswerNa
      ? { result: 'na', seen: '本镜独立开场无前镜或画外衔接，已核实不适用' }
      : { result: 'pass', seen: '已逐字核对林夏右手抓顾沉左腕动作、站位与茶室光线' }
  ]));
  const gateSubmitted = await agent('inspect_stage', {
    projectId: pid, kind: 'gate', episode: 1, seq: 1,
    fingerprint: gatePreview.fingerprint, gateChecks: checks, note: '已完成双人接触文字关核对'
  });
  assert.equal(gateSubmitted.verdict, 'pass', JSON.stringify(gateSubmitted));

  // 门禁放行后 prepare_generation 不再要求文字关，reserve 成功
  const prepUnblocked = await agent('prepare_generation', { projectId: pid, episode: 1, shot: shotId, use: 'video' });
  assert.equal(prepUnblocked.gateRequired, undefined);
  const okReserve = await agent('record_generation', {
    projectId: pid, action: 'reserve', episode: 1, shot: shotId, use: 'video', operationId: 'op-ok-res'
  });
  assert.ok(okReserve.generation?.id, JSON.stringify(okReserve.error));
});

test('Fix5：plans.js 与 delivery-plan.js 在 tailFrameMode=on + tail_first 下先排 last_frame 再排 first_frame 再拍视频', async t => {
  const { dir, agent, web, pid, shotId } = await setupProject(t, 'fix-tail-plan');

  await web(`/projects/${pid}/policies`, {
    firstFramePolicy: { mode: 'on', tailFrameMode: 'on', frameOrder: 'tail_first', autoAdvanceAfterPass: true },
    planDefaults: { enforceTextGate: false }
  });

  // 创建并启动逐镜出片计划（shots）
  const drafted = await agent('production_plan', {
    projectId: pid, action: 'propose', template: 'shots', episode: 1, fromSeq: 1, throughSeq: 1
  });
  assert.ok(drafted.plan?.id, JSON.stringify(drafted.error));
  const planId = drafted.plan.id;
  const startRes = await web(`/projects/${pid}/plans/${planId}/control`, { action: 'start', maxInitial: 1, maxRetakes: 2 });
  assert.equal(startRes.status, 200, JSON.stringify(startRes.data));

  // 第 1 步应调度 use = 'last_frame'
  const st1 = await agent('production_plan', { projectId: pid, action: 'status', planId });
  assert.equal(st1.next?.use, 'last_frame', JSON.stringify(st1));

  // 在尾帧未完成前直接用 video reserve 应被 PLAN_CURSOR 拒绝
  const wrongOrder = await agent('record_generation', {
    projectId: pid, action: 'reserve', planId, episode: 1, shot: shotId, use: 'video', operationId: 'op-wrong-order'
  });
  assert.equal(wrongOrder.error?.code, 'PLAN_CURSOR', JSON.stringify(wrongOrder));

  // 完成并审片通过 last_frame（顺便验证 next.auditorIsolation=true）
  const tailPng = path.join(dir, 'plan-tail.png');
  await makePng(tailPng, { color: '0x203040', fgBox: '0xe0d0c0' });
  const attTail = await agent('attach_media', { projectId: pid, episode: 1, shot: shotId, use: 'last_frame', path: tailPng, operationId: 'op-att-tail' });
  const stTailRev = await agent('production_plan', { projectId: pid, action: 'status', planId });
  assert.equal(stTailRev.next?.action, 'review');
  assert.equal(stTailRev.next?.use, 'last_frame');
  assert.equal(stTailRev.next?.auditorIsolation, true);
  await agent('record_review', {
    projectId: pid, mediaId: attTail.media.id,
    checks: { image: { conclusion: 'pass', evidence: '尾帧构图清晰、主体明确' } }
  });

  // 第 2 步应转向 first_frame
  const st2 = await agent('production_plan', { projectId: pid, action: 'status', planId });
  assert.equal(st2.next?.use, 'first_frame', JSON.stringify(st2));

  // 完成并审片通过 first_frame
  const firstPng = path.join(dir, 'plan-first.png');
  await makePng(firstPng, { color: '0x253545', fgBox: '0xd8c8b8' });
  const attFirst = await agent('attach_media', { projectId: pid, episode: 1, shot: shotId, use: 'first_frame', path: firstPng, operationId: 'op-att-first' });
  await agent('record_review', {
    projectId: pid, mediaId: attFirst.media.id,
    checks: { image: { conclusion: 'pass', evidence: '首帧衔接尾帧稳定' } }
  });

  // 第 3 步应转向 video
  const st3 = await agent('production_plan', { projectId: pid, action: 'status', planId });
  assert.equal(st3.next?.use, 'video', JSON.stringify(st3));
});

test('文字关 T2 自动透出上一镜已采纳视频 previousMediaId 与已登记 tailState，缺文字镜尾时引导直接看尾帧', async t => {
  const { dir, agent, web, pid, svc, token } = await setupProject(t, 'gate-prev-tail');
  const acceptedAssets = (await agent('get_content', { projectId: pid, kind: 'assets' })).accepted;
  const twoCast = await agent('save_content', { kind: 'assets', 
    projectId: pid,
    value: [
      ...(acceptedAssets.value || []),
      { type: 'character', name: '顾沉', appearance: '二十五岁青年男子，剑眉冷峻', costume: '黑色长风衣' }
    ],
    expectedBase: acceptedAssets.id,
    operationId: 'op-gate-assets'
  });
  await web(`/projects/${pid}/revisions/${twoCast.id}/approve`, { operationId: 'ok-gate-assets' });

  const acceptedSb = (await agent('get_content', { projectId: pid, kind: 'storyboard', episode: 1 })).accepted.id;
  const sb = await agent('save_content', { kind: 'storyboard', 
    projectId: pid,
    episode: 1,
    value: {
      shots: [
        {
          id: 's001', seq: 1, duration: 4, scene: '茶室', characters: ['林夏', '顾沉'], framing: '中景', camera: '固定',
          action: '林夏坐在木桌左侧持杯，顾沉站立右侧垂手看她',
          image_prompt: '中景，茶室左侧林夏坐持茶杯，右侧顾沉站立垂手望向林夏',
          video_prompt: '中景，茶室左侧林夏坐持茶杯，右侧顾沉站立垂手保持凝视，没有台词。',
          end_state: '林夏坐左侧持杯，顾沉站右侧垂手',
          first_frame_source: 'independent', first_frame_reason: '开场首镜'
        },
        {
          id: 's002', seq: 2, duration: 4, scene: '茶室', characters: ['林夏', '顾沉'], framing: '中景', camera: '固定',
          action: '林夏抬眼开口询问顾沉来意，顾沉未动',
          image_prompt: '中景，茶室左侧林夏坐持茶杯抬眼，右侧顾沉站立垂手',
          video_prompt: '中景，林夏坐在左侧抬眼开口说话，顾沉在右侧站立垂手静听，没有台词。',
          end_state: '两人保持同位对视',
          first_frame_source: 'previous_tail', first_frame_reason: '接第1镜尾帧'
        }
      ]
    },
    expectedBase: acceptedSb,
    operationId: 'op-gate-sb'
  });
  const appSb = await web(`/projects/${pid}/revisions/${sb.id}/approve`, { operationId: 'ok-gate-sb' });
  assert.equal(appSb.status, 200, JSON.stringify(appSb.data));

  // 为第 1 镜挂载并直接在工作台采纳视频（无 media_reviews 记录）
  const mp4 = path.join(dir, 's1.mp4');
  await makeVideoClip(mp4, { duration: 4 });
  const att = await agent('attach_media', { projectId: pid, episode: 1, shot: 1, use: 'video', path: mp4, operationId: 'op-att-s1' });
  assert.ok(att.media?.id, JSON.stringify(att));
  const dec = await web(`/projects/${pid}/media/${att.media.id}/decide`, { verdict: 'approve', operationId: 'ok-s1' });
  assert.equal(dec.status, 200, JSON.stringify(dec.data));

  // 第 2 镜文字关应带上 previousMediaId 且 guidance 引导直接 inspect_review_media 核对尾帧
  const gateNoTail = await agent('inspect_stage', { projectId: pid, kind: 'gate', episode: 1, seq: 2 });
  const t2NoTail = gateNoTail.checks.find(c => c.id === 'T2');
  assert.equal(t2NoTail.previousMediaId, att.media.id);
  assert.equal(t2NoTail.previousTail, undefined);
  assert.equal(gateNoTail.guidance?.tool, 'inspect_review_media');
  assert.equal(gateNoTail.guidance?.args?.mediaId, att.media.id);

  const beforeTail = await agent('prepare_generation', {projectId:pid,episode:1,shot:2,use:'video'});
  assert.equal(beforeTail.previousTailState,undefined);
  assert.deepEqual(beforeTail.creativeContext.previousPlannedEnd,{seq:1,text:'林夏坐左侧持杯，顾沉站右侧垂手'});
  assert.equal(beforeTail.previousTailCheck?.args?.mediaId,att.media.id);
  assert.equal(beforeTail.previousTailCheck?.args?.evidence,'tail');
  const runner = async body => {
    const res = await fetch(svc.url+'/api/cindy-runner',{method:'POST',headers:{authorization:'Bearer '+token,
      'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal(res.status,200);
    return res.json();
  };
  async function isolated(id,output) {
    const inp = await agent('inspect_review_media',{projectId:pid,mediaId:id,dispatchPerception:true});
    const key = inp.perception?.jobKey;
    assert.ok(key,JSON.stringify(inp.perception?.error ?? inp.error));
    const ack = (phase,extra)=>runner({action:'ack',kind:'perception',projectId:pid,key,phase,...extra});
    await ack('create',{taskId:'review-'+id});
    const {next} = await ack('get',{revision:1});
    await ack('send',{runId:'run-'+id});
    await ack('watch',{status:'completed',output:JSON.stringify(output)});
    return next;
  }
  const seen = {verdict:'pass',observedModalities:['visual'],tailState:'林夏持杯，顾沉垂手',summary:'同场接戏'};
  const first = await isolated(att.media.id,seen);
  assert.ok(!first.attachments.some(a=>a.name==='previous_tail.png'));
  const observed = await agent('get_media',{projectId:pid,episode:1,shot:2,scope:'shot',packet:true});
  assert.equal(observed.previousTailState?.tailState,seen.tailState);
  assert.ok(observed.previousTailState.findingId);
  const secondFile = path.join(dir,'s2.mp4');
  await makeVideoClip(secondFile,{duration:4,driftTail:true});
  const second = await agent('attach_media',{projectId:pid,episode:1,shot:2,use:'video',path:secondFile,operationId:'join-2'});
  const paired = await isolated(second.media.id,{...seen,verdict:'fail',continuity:{verdict:'mismatch',evidence:'杯子换手'}});
  assert.equal(paired.attachments.at(-1).name,'previous_tail.png');
  assert.match(paired.text,/previous_tail/);
  const readBack = await agent('prepare_generation',{projectId:pid,episode:1,shot:2,use:'next'});
  assert.equal(readBack.visualObservation?.continuity?.previousMediaId,att.media.id);
  assert.equal(readBack.visualObservation.continuity.evidence,'杯子换手');
  assert.equal(readBack.reserved,false);
  // 为第 1 镜登记 record_review + tailState 后，第 2 镜文字关直接透出 previousTail
  await agent('record_review', {
    projectId: pid, mediaId: att.media.id, method: 'frames',
    note:'本版审片备注。'.repeat(300),
    observedAction: '林夏坐左侧持杯，顾沉站右侧垂手',
    tailState: '林夏坐木桌左侧双手持杯，顾沉站右侧空手垂侧',
    checks: Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k, { conclusion: k === 'pacing' || k === 'sound' ? 'unverified' : 'pass', evidence: '0.0-4.0秒抽帧确认位置稳定' }]))
  });
  const gateWithTail = await agent('inspect_stage', { projectId: pid, kind: 'gate', episode: 1, seq: 2 });
  const t2WithTail = gateWithTail.checks.find(c => c.id === 'T2');
  assert.equal(t2WithTail.previousMediaId, att.media.id);
  assert.equal(t2WithTail.previousTail, '林夏坐木桌左侧双手持杯，顾沉站右侧空手垂侧');
  const packet = await agent('get_media', { projectId: pid, scope: 'shot', episode: 1, shot: 2, packet: true });
  assert.equal(packet.previousTailState?.tailState, t2WithTail.previousTail);
  assert.equal(packet.previousTailState.mediaId, att.media.id);
  const byAction = await agent('get_media',{projectId:pid,episode:1,query:'林夏 垂手'});
  assert.ok(byAction.footageSearch.hits.some(h=>h.mediaId===att.media.id && h.source==='action' && h.status==='accepted'));
  assert.equal(packet.creativeContext.previousPlannedEnd,undefined);
  const withTail = await agent('prepare_generation', {projectId:pid,episode:1,shot:2,use:'video'});
  assert.deepEqual(withTail.request,beforeTail.request);
  assert.equal(withTail.direction.requestKey,beforeTail.direction.requestKey);
  assert.equal(withTail.previousTailState.tailState,t2WithTail.previousTail);
  assert.equal(withTail.creativeContext.previousPlannedEnd,undefined);
  const previousPacket = await agent('get_media',{projectId:pid,scope:'shot',episode:1,shot:1,packet:true});
  assert.equal(previousPacket.creativeContext.nextPlanned.seq,2);
  assert.match(previousPacket.creativeContext.nextPlanned.opening,/抬眼/);
  const tail = await agent('inspect_review_media', gateNoTail.guidance.args);
  assert.equal(tail.frames.length, 1);
  assert.ok(Math.abs(tail.frames[0].time - 95 / 24) < 0.001);
  assert.ok(fs.existsSync(tail.frames[0].path));
});

test('简单剪辑：FFmpeg 本地删中段 cutRanges、多级调速 speed 与 keepCandidate 候选保留', async t => {
  const { dir, workDir, agent, web, pid, shotId } = await setupProject(t, 'p0-simple-edit');
  const rawMp4 = path.join(dir, 'take-4s.mp4');
  await makeVideoClip(rawMp4, { duration: 4.0, width: 360, height: 640 });

  const attached = await agent('attach_media', {
    projectId: pid, episode: 1, shot: shotId, use: 'video', path: rawMp4, operationId: 'op-vid-4s'
  });
  assert.ok(attached.media?.id, JSON.stringify(attached.error));

  // 先在工作台采纳原版，验证 keepCandidate=true 时不覆盖当前采纳版
  const firstApprove = await web(`/projects/${pid}/media/${attached.media.id}/decide`, {
    verdict: 'approve', operationId: 'op-acc-raw'
  });
  assert.equal(firstApprove.status, 200);

  // 1) 删中段 [1.0, 2.0] + 重叠区间 [1.5, 2.5] 合并 -> 保留 [0,1.0] 和 [2.5,4.0] 共 2.5s
  const cutRes = await web(`/projects/${pid}/media/${attached.media.id}/repair-local`, {
    cutRanges: [{ start: 1.0, end: 2.0 }, { start: 1.5, end: 2.5 }],
    keepCandidate: true,
    operationId: 'op-cut-mid'
  });
  assert.equal(cutRes.status, 200, JSON.stringify(cutRes.data));
  assert.equal(cutRes.data.autoApproved, false);
  assert.equal(cutRes.data.media.state, 'candidate');
  assert.ok(cutRes.data.applied.some(a => a.op === 'cut_ranges' && a.cutRanges.length === 1));
  const cutInfo = await probe(path.join(workDir, cutRes.data.media.file));
  assert.ok(cutInfo.video.duration >= 2.3 && cutInfo.video.duration <= 2.7, `期望删中段后约 2.5s，实际 ${cutInfo.video.duration}`);
  assert.ok(cutInfo.audio, '删中段拼接后应保留同步音轨');

  // 2) 2.5x 倍速（触发 chained atempo=2.0,atempo=1.25）+ headCut 0.5s：3.5 / 2.5 = 1.4s
  const fastRes = await web(`/projects/${pid}/media/${attached.media.id}/repair-local`, {
    headCut: 0.5,
    speed: 2.5,
    keepCandidate: true,
    operationId: 'op-speed-fast'
  });
  assert.equal(fastRes.status, 200, JSON.stringify(fastRes.data));
  assert.ok(fastRes.data.applied.some(a => a.op === 'speed' && a.speed === 2.5));
  const fastInfo = await probe(path.join(workDir, fastRes.data.media.file));
  assert.ok(fastInfo.video.duration >= 1.2 && fastInfo.video.duration <= 1.6, `期望 2.5x 调速后约 1.4s，实际 ${fastInfo.video.duration}`);
  assert.ok(fastInfo.audio, '调速后应保留同步音轨');

  // 3) 0.5x 慢放：4.0 / 0.5 = 8.0s
  const slowRes = await agent('attach_media', {
    projectId: pid,
    repairFromMediaId: attached.media.id,
    localRepair: { speed: 0.5 },
    operationId: 'op-speed-slow'
  });
  assert.ok(slowRes.applied.some(a => a.op === 'speed' && a.speed === 0.5), JSON.stringify(slowRes));
  const slowInfo = await probe(path.join(workDir, slowRes.media.file));
  assert.ok(slowInfo.video.duration >= 7.7 && slowInfo.video.duration <= 8.3, `期望 0.5x 慢放后约 8.0s，实际 ${slowInfo.video.duration}`);

  // 当前已采纳版仍应保持为最初的 attached.media.id
  const after = await agent('get_media', { projectId: pid, scope: 'shot', episode: 1, shot: shotId });
  assert.equal(after.uses.video.accepted, attached.media.id);
});

test('NLE-lite 第一期后端：合成片（预览/成片）本地剪辑与字幕联动重算 + 胶片缩略图条接口', async t => {
  const sampleSrt = [
    '1', '00:00:00,200 --> 00:00:01,500', '第一句台词', '',
    '2', '00:00:01,800 --> 00:00:02,600', '被剪掉的废话', '',
    '3', '00:00:02,900 --> 00:00:03,800', '第二句台词'
  ].join('\n');
  const keepSegs = [{ start: 0, end: 1.6 }, { start: 2.7, end: 4.0 }];
  const retimed = retimeSrtText(sampleSrt, keepSegs, 1);
  assert.match(retimed, /第一句台词/);
  assert.doesNotMatch(retimed, /被剪掉的废话/);
  assert.match(retimed, /00:00:01,800 --> 00:00:02,700\n第二句台词/);

  const tl = retimeTimeline([
    { seq: 1, id: 's1', start: 0, end: 2.0 },
    { seq: 2, id: 's2', start: 2.0, end: 4.0 }
  ], keepSegs, 1);
  assert.equal(tl.length, 2);
  assert.equal(tl[0].end, 1.6);
  assert.equal(tl[1].start, 1.6);
  assert.equal(tl[1].end, 2.9);

  const { dir, workDir, svc, agent, web, pid, shotId } = await setupProject(t, 'nle-episode');
  const rawMp4 = path.join(dir, 'ep-take.mp4');
  await makeVideoClip(rawMp4, { duration: 4.0, width: 360, height: 640 });
  const attached = await agent('attach_media', {
    projectId: pid, episode: 1, shot: shotId, use: 'video', path: rawMp4, operationId: 'op-nle-vid'
  });
  await web(`/projects/${pid}/media/${attached.media.id}/decide`, { verdict: 'approve', operationId: 'op-nle-dec' });

  // 合成第 1 集预览片（带字幕）
  const previewRes = await web(`/projects/${pid}/delivery/1`, { mode: 'preview', wait: 30 });
  assert.equal(previewRes.status, 200, JSON.stringify(previewRes.data));
  const previewMedia = previewRes.data.render?.media;
  assert.ok(previewMedia?.id, JSON.stringify(previewRes.data));

  // 1) 获取胶片缩略图条元数据与 JPEG sprite
  const stripMeta = await web(`/projects/${pid}/media/${previewMedia.id}/filmstrip?count=10`);
  assert.equal(stripMeta.status, 200, JSON.stringify(stripMeta.data));
  assert.equal(stripMeta.data.ready, true);
  assert.equal(stripMeta.data.count, 10);
  assert.ok(stripMeta.data.duration >= 3.5);
  assert.ok(stripMeta.data.tileWidth >= 48 && stripMeta.data.tileHeight >= 48);

  const stripImg = await web(`/projects/${pid}/media/${previewMedia.id}/filmstrip.jpg?count=10`);
  assert.equal(stripImg.status, 200);
  assert.match(stripImg.headers.get('content-type') || '', /image\/jpeg/);
  assert.ok(Buffer.isBuffer(stripImg.data) && stripImg.data.length > 500);

  // 给预览片写入一条字幕再合成剪辑
  const subRes = await web(`/projects/${pid}/delivery/1/subtitles`, {
    mode: 'preview',
    mediaId: previewMedia.id,
    srt: '1\n00:00:00,000 --> 00:00:03,800\n测试台词\n',
    operationId: 'op-ep-sub'
  });
  assert.equal(subRes.status, 200, JSON.stringify(subRes.data));
  const subtitledId = subRes.data.media.id;

  // 2) 直接对合成预览片做中段删帧 + 去尾
  const repairedEp = await web(`/projects/${pid}/media/${subtitledId}/repair-local`, {
    tailCut: 0.4,
    cutRanges: [{ start: 1.0, end: 2.0 }],
    keepCandidate: true,
    operationId: 'op-ep-repair'
  });
  assert.equal(repairedEp.status, 200, JSON.stringify(repairedEp.data));
  assert.equal(repairedEp.data.mode, 'preview');
  assert.equal(repairedEp.data.media.source, 'local_repair');
  assert.ok(repairedEp.data.media.inputs?.subtitles, '剪辑后的合成片应同步保留字幕');
  assert.ok(repairedEp.data.srt && repairedEp.data.srt.includes('测试台词'), '应返回重算后的 SRT');

  const outInfo = await probe(path.join(workDir, repairedEp.data.media.file));
  assert.ok(outInfo.video.duration >= 2.3 && outInfo.video.duration <= 2.9, `期望约 2.6s，实际 ${outInfo.video.duration}`);
  const sidecarSrt = path.join(workDir, repairedEp.data.media.file.replace(/\.mp4$/, '.srt'));
  assert.ok(fs.existsSync(sidecarSrt), '应在磁盘同步写入重算后的 .srt 侧车文件');

});


test('审片交接、分页实际帧、隔离盲审与并发补证', async t => {
  const { dir, workDir, agent, pid, shotId } = await setupProject(t, 'review-evidence');
  const clip = path.join(dir, 'review.mp4');
  await makeVideoClip(clip, { duration: 6 });
  const attach = await agent('attach_media', { projectId: pid, episode: 1, shot: shotId, use: 'video', path: clip, inspect: true, operationId: 'review-video' });
  const mediaId = attach.media.id;
  const args = { projectId: pid, mediaId };
  const project = openProject(workDir);
  t.after(() => project.close());
  const next = { action: 'review', mediaId, instruction: '独立审片。' };
  assert.match(reviewHandoffInstruction(project, next).instruction, /初检交接文件/);
  const packetFile = path.join(workDir, '.openbacklot/cache/reviews', mediaId + '.json');
  assert.equal(reviewHandoffInstruction(project, next).inspectionFile, packetFile);
  const supplementStep = {...next, evidence:'followup'};
  assert.equal(reviewHandoffInstruction(project, supplementStep), supplementStep);
  const packet = JSON.parse(fs.readFileSync(packetFile));
  assert.equal(packet.media.id, mediaId);
  assert.equal(packet.reviewTemplate.mediaId, mediaId);
  assert.equal(packet.perception, undefined);
  assert.equal(packet.frames.length, 6);
  for (const frame of packet.frames) assert.ok(fs.existsSync(path.join(packet.frameDirectory, frame.file)));

  const inspect = options => agent('inspect_review_media', { ...args, ...options });
  const record = options => agent('record_review', { ...args, ...options });
  const checks = Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k =>
    [k, { conclusion: 'pass', evidence: '0.0–1.0秒回放核验' }]));
  const first = await inspect({ denseFrames: true });
  assert.equal(first.denseCoverage.nextStart, 24);
  assert.equal((await inspect({ denseStart: 0 })).denseCoverage.covered, 24);
  assert.equal((await record({ checks, method: 'dense_frames' })).review.checks.pacing.conclusion, 'unverified');
  const last = await inspect({ denseStart: 24 });
  assert.equal(last.frames.length, 24);
  assert.equal(last.denseCoverage.complete, true);

  const pending = await record({ checks: { ...checks, sound: { conclusion: 'unverified', evidence: '待听音轨' } }, method: 'dense_frames' });
  assert.equal(pending.review.checks.pacing.conclusion, 'pass');
  assert.equal(reviewHandoffInstruction(project, next), next);
  const followup = await inspect({ evidence: 'followup' });
  assert.deepEqual(followup.frames, []);
  assert.deepEqual(pending.reviewTemplate, followup.reviewTemplate);
  assert.deepEqual(Object.keys(followup.checklist), ['sound']);
  assert.equal(followup.guidance.args.baseReviewId, pending.review.id);
  const model = compactMcpBody('inspect_review_media', { evidence: 'followup' }, followup);
  assert.deepEqual(model.followup.missing, ['sound']);
  assert.equal(model.followup.baseReviewId, pending.review.id);
  assert.equal(model.reviews, undefined);
  assert.equal(model.report.video, undefined);
  const blind = await inspect({ evidence: 'blind', includeRubric: true });
  assert.equal(blind.reviews, undefined);
  const rubric = compactMcpBody('inspect_review_media', { includeRubric: true, compactFrames: true }, blind);
  assert.ok(rubric.checklist.visual.failWhen.length);
  assert.equal(rubric.thresholds, undefined);
  assert.equal(rubric.frames[0].url, undefined);
  const submit = { baseReviewId: pending.review.id, checks: { sound: checks.sound }, method: 'listening' };
  const results = await Promise.all([record(submit), record(submit)]);
  assert.equal(results.filter(r => r.error?.code === 'CONFLICT').length, 1);
  const saved = results.find(r => r.review).review;
  assert.equal(saved.checks.sound.method, 'listening');
  assert.equal(saved.checks.pacing.method, 'dense_frames');
  assert.deepEqual(saved.checks.visual, pending.review.checks.visual);
});
