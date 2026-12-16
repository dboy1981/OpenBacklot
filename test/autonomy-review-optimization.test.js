import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startService } from '../apps/service/server.js';
import { locate } from '../packages/media/tools.js';
import { writingGuide } from '../packages/production/guides.js';
import { agreement } from '../packages/production/autonomy.js';

const hasFfmpeg = () => Boolean(locate().ffmpeg && locate().ffprobe);

const passChecks = {
  visual: { conclusion: 'pass', evidence: '0.2s-0.8s 画面完整清晰' },
  action: { conclusion: 'pass', evidence: '0.2s-0.8s 动作自然连贯' },
  continuity: { conclusion: 'pass', evidence: '0.2s-0.8s 前后一致' },
  pacing: { conclusion: 'pass', evidence: '0.2s-0.8s 节奏紧凑' },
  sound: { conclusion: 'pass', evidence: '0.2s-0.8s 声音清晰' }
};

function makeMediaFiles(dir) {
  const ffmpeg = locate().ffmpeg;
  const clipA = path.join(dir, 'clip-a.mp4');
  const clipB = path.join(dir, 'clip-b.mp4');
  const clipSilent = path.join(dir, 'clip-silent.mp4');
  const portPng = path.join(dir, 'portrait.png');
  execFileSync(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=15:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', clipA
  ]);
  execFileSync(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x224466:size=320x180:rate=15:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=520:duration=1', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', clipB
  ]);
  // 3s silent clip so viewer-cut can safely trim a 0.5s middle segment (keeps >=0.4s handles)
  execFileSync(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=15:duration=3',
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '3', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', clipSilent
  ]);
  execFileSync(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=256x256:rate=1:duration=1', '-vframes', '1', portPng
  ]);
  return { clipA, clipB, clipSilent, portPng };
}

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
  const createWork = async title => (await web('/projects/create', { path: path.join(dir, title), title })).data.projectId;
  return { dir, svc, agent, web, createWork, advance: ms => { clock += ms; } };
}

test('P2: agreementLog 排除全部 agent:* 自动采纳防自循环；真实用户裁决沉淀到工作区级并驱动跨作品 autoAdopt 与智能推荐', async t => {
  if (!hasFfmpeg()) t.skip('需要 FFmpeg');
  const { dir, svc, agent, web, createWork, advance } = await setup(t, 'p2-trust');
  const { clipA, clipB, portPng } = makeMediaFiles(dir);

  const p1 = await createWork('项目一');
  const P1 = `/projects/${p1}`;
  await web(`${P1}/kickoff`, {
    preset: 'one_click_auto',
    routing: {
      image: { method: 'agent-mcp', server: 'mivo', capabilityId: 'img-1' },
      video: { method: 'agent-mcp', server: 'mivo', capabilityId: 'vid-1' },
      review: { method: 'host-evidence' }
    },
    grantEffectiveDefaults: true,
    clearManualReview: true,
    intake: { guidedBrief: { concept: '雨夜悬疑短片测试' } }
  });
  const sbEx = { ...writingGuide('storyboard').example.shots[0], prop_refs: [], scene_view: '', first_frame_source: 'independent', line: '' };
  await agent('save_content', { kind: 'assets', projectId: p1, expectedBase: null, value: writingGuide('assets').example, operationId: 'p1-ass' });
  await agent('save_content', { kind: 'storyboard', projectId: p1, episode: 1, expectedBase: null, value: { shots: [sbEx] }, operationId: 'p1-sb' });
  const board1 = (await web(`${P1}/content/storyboard?episode=1`)).data.accepted.value;
  const shot1 = board1.shots[0].id;

  // 在 one_click_auto 下自动采纳 12 次（每次不同字节确保新版本），不得被 agreementLog 计入“与用户一致”
  const uniqueClip = (tag) => {
    const out = path.join(dir, `clip-${tag}.mp4`);
    execFileSync(locate().ffmpeg, ['-v', 'error', '-i', clipA, '-metadata', `comment=${tag}`, '-c', 'copy', out]);
    return out;
  };
  for (let i = 1; i <= 12; i++) {
    advance(1000);
    const att = await agent('attach_media', { projectId: p1, episode: 1, shot: shot1, use: 'video', path: uniqueClip(`oc-${i}`), operationId: `oc-att-${i}` });
    const rv = await agent('record_review', { projectId: p1, mediaId: att.media.id, method: 'host-evidence', checks: passChecks, note: `自动过审 ${i}`, operationId: `oc-rv-${i}` });
    assert.equal(rv.autoAdopted, true, JSON.stringify(rv));
  }
  assert.equal(svc.workspace.trustStatus().pairs, 0, 'Agent 自动采纳不得污染工作区一致率');

  // 新建项目二：单集短片冷启动直接推荐 one_click_auto（全自动导演），不再被 0 组冷启动死锁
  const p2 = await createWork('项目二');
  const P2 = `/projects/${p2}`;
  const preKickoff = await agent('manage_project', { projectId: p2, action: 'kickoff_inspect' });
  assert.equal(preKickoff.recommendedPreset, 'one_click_auto', '短片冷启动默认推荐全自动导演');

  // 用真实用户身份裁决 10 组一致样本 -> 沉淀到工作区级一致率
  await web(`${P2}/kickoff`, {
    preset: 'managed_fast',
    routing: {
      image: { method: 'agent-mcp', server: 'mivo', capabilityId: 'img-1' },
      video: { method: 'agent-mcp', server: 'mivo', capabilityId: 'vid-1' },
      review: { method: 'host-evidence' }
    },
    grantEffectiveDefaults: true,
    clearManualReview: true,
    saveAsWorkspaceDefault: true
  });
  assert.equal(svc.workspace.defaultKickoff().preset, 'managed_fast');
  assert.equal(svc.workspace.defaultKickoff().grantWorkspaceModels, true);

  const subAss2 = await agent('save_content', { kind: 'assets', projectId: p2, expectedBase: null, value: writingGuide('assets').example, operationId: 'p2-ass' });
  if (subAss2.state === 'candidate') await web(`${P2}/revisions/${subAss2.id}/approve`, { operationId: 'p2-ass-app' });
  const subSb2 = await agent('save_content', { kind: 'storyboard', projectId: p2, episode: 1, expectedBase: null, value: { shots: [sbEx] }, operationId: 'p2-sb' });
  if (subSb2.state === 'candidate') await web(`${P2}/revisions/${subSb2.id}/approve`, { operationId: 'p2-sb-app' });
  const shot2 = (await web(`${P2}/content/storyboard?episode=1`)).data.accepted.value.shots[0].id;

  for (let i = 1; i <= 10; i++) {
    advance(1000);
    const att = await agent('attach_media', { projectId: p2, episode: 1, shot: shot2, use: 'video', path: uniqueClip(`u-${i}`), operationId: `u-att-${i}` });
    await agent('record_review', { projectId: p2, mediaId: att.media.id, method: 'host-evidence', checks: passChecks, note: `审片 ${i}`, operationId: `u-rv-${i}` });
    advance(1000);
    const dec = await web(`${P2}/media/${att.media.id}/decide`, { verdict: 'approve', note: '用户认可', operationId: `u-dec-${i}` });
    assert.equal(dec.status, 200, JSON.stringify(dec.data));
  }
  const wsTrust = svc.workspace.trustStatus();
  assert.equal(wsTrust.pairs, 10);
  assert.equal(wsTrust.mayAdopt, true, '工作区积累 10 组真实用户一致样本后应达标');

  // 新建项目三（短片）：无需本项目重攒 10 组，直接按工作区一致率推荐 one_click_auto，且开启 autoAdopt 时可直接自动采纳！
  const p3 = await createWork('项目三');
  const P3 = `/projects/${p3}`;
  const kick3 = await agent('manage_project', { projectId: p3, action: 'kickoff_inspect' });
  assert.equal(kick3.recommendedPreset, 'one_click_auto', '工作区一致率达标后短片应默认推荐全自动导演');

  const card3 = await agent('complete_task', { projectId: p3, action: 'confirm_plan' });
  assert.match(card3.choiceCard.options[0].label, /全自动导演（推荐） · 0 中途确认直出成片/);

  await web(`${P3}/policies`, { routing: undefined });
  await web(`${P3}/kickoff`, {
    preset: 'managed_fast',
    routing: {
      image: { method: 'agent-mcp', server: 'mivo', capabilityId: 'img-1' },
      video: { method: 'agent-mcp', server: 'mivo', capabilityId: 'vid-1' },
      review: { method: 'host-evidence' }
    },
    grantEffectiveDefaults: true,
    clearManualReview: true,
    automationOptions: { autoAdopt: true }
  });
  const subAss3 = await agent('save_content', { kind: 'assets', projectId: p3, expectedBase: null, value: writingGuide('assets').example, operationId: 'p3-ass' });
  if (subAss3.state === 'candidate') await web(`${P3}/revisions/${subAss3.id}/approve`, { operationId: 'p3-ass-app' });
  const subSb3 = await agent('save_content', { kind: 'storyboard', projectId: p3, episode: 1, expectedBase: null, value: { shots: [sbEx] }, operationId: 'p3-sb' });
  if (subSb3.state === 'candidate') await web(`${P3}/revisions/${subSb3.id}/approve`, { operationId: 'p3-sb-app' });
  const shot3 = (await web(`${P3}/content/storyboard?episode=1`)).data.accepted.value.shots[0].id;
  const att3 = await agent('attach_media', { projectId: p3, episode: 1, shot: shot3, use: 'video', path: clipA, operationId: 'p3-att-1' });
  const rv3 = await agent('record_review', { projectId: p3, mediaId: att3.media.id, method: 'host-evidence', checks: passChecks, note: '跨项目自动采纳', operationId: 'p3-rv-1' });
  assert.equal(rv3.autoAdopted, true, '跨项目工作区一致率达标应生效于 autoAdopt');
  assert.equal(rv3.agreement?.mayAdopt, true);
  // 确认 portPng 变量不闲置
  assert.ok(fs.existsSync(portPng));
  assert.equal(agreement({ log: svc.workspace.trustLog() }).mayAdopt, true);
});

test('P0 + P1: 全自动整片匿名观众盲看门禁（samples 拦截、drag 强制试剪+A/B 对照）及成片 resultCard 透明披露兜底镜头与盲看摘要', async t => {
  if (!hasFfmpeg()) t.skip('需要 FFmpeg');
  const { dir, agent, web, createWork } = await setup(t, 'p0-p1-audience');
  const { clipA, clipSilent, portPng } = makeMediaFiles(dir);

  const projectId = await createWork('盲看与兜底披露');
  const P = `/projects/${projectId}`;

  await web(`${P}/kickoff`, {
    preset: 'one_click_auto',
    routing: {
      image: { method: 'agent-mcp', server: 'mivo', capabilityId: 'img-1' },
      video: { method: 'agent-mcp', server: 'mivo', capabilityId: 'vid-1' },
      review: { method: 'host-evidence' }
    },
    grantEffectiveDefaults: true,
    clearManualReview: true,
    policies: {
      retryPolicy: { shotChances: 2, exemptTransientCount: 1, fallbackToBestOnExhaust: true },
      planDefaults: { maxRetakesMode: 'custom', maxRetakesCustom: 1, audienceGate: 'required', autoChainEpisodes: false }
    },
    intake: { guidedBrief: { concept: '整片盲看与兜底披露测试' } }
  });

  const assetsEx = writingGuide('assets').example;
  await agent('save_content', { kind: 'assets', projectId, expectedBase: null, value: assetsEx, operationId: 'ap-ass' });
  const sbEx = { ...writingGuide('storyboard').example.shots[0], prop_refs: [], scene_view: '', first_frame_source: 'independent', line: '', duration: 3 };
  await agent('save_content', { kind: 'storyboard', projectId, episode: 1, expectedBase: null, value: { shots: [sbEx] }, operationId: 'ap-sb' });
  for (const [i, name] of [...new Set([...(sbEx.characters ?? []), sbEx.scene].filter(Boolean))].entries()) {
    const p = await agent('attach_media', { projectId, asset: name, use: 'portrait', path: portPng, operationId: `ap-port-${i}` });
    await agent('record_review', { projectId, mediaId: p.media.id, method: 'host-evidence', checks: { image: { conclusion: 'pass', evidence: '0.0s 清晰' } }, note: '通过', operationId: `ap-prv-${i}` });
  }

  const proposed = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1 });
  assert.equal(proposed.autoStarted, true, '已授权全自动导演起草制作单应自动启动，不再停在 draft 确认卡');
  assert.equal(proposed.plan.state, 'running');
  const planId = proposed.plan.id;
  const st0 = await agent('production_plan', { projectId, action: 'status', planId });
  const shotId = st0.steps[0].key.slice(5);

  // 用完 2 次机会且均审片未通过 -> 触发超限择优兜底（选中 clipSilent，3s 静音便于测试安全试剪）
  const g1 = await agent('record_generation', { projectId, episode: 1, shot: shotId, use: 'video', planId, action: 'reserve', operationId: 'ap-g1' });
  await agent('record_generation', { projectId, generationId: g1.generation.id, action: 'submitted', jobId: 'j1', operationId: 'ap-sg1' });
  const m1 = await agent('attach_media', { projectId, episode: 1, shot: shotId, use: 'video', generationId: g1.generation.id, path: clipA, operationId: 'ap-m1' });
  await agent('record_review', {
    projectId, mediaId: m1.media.id, method: 'host-evidence',
    checks: { ...passChecks, visual: { conclusion: 'fail', evidence: '0.3s 画面偏暗' }, action: { conclusion: 'fail', evidence: '0.5s 动作生硬' } },
    note: '两项未通过', operationId: 'ap-r1'
  });

  const g2 = await agent('record_generation', { projectId, episode: 1, shot: shotId, use: 'video', planId, action: 'reserve', operationId: 'ap-g2' });
  await agent('record_generation', { projectId, generationId: g2.generation.id, action: 'submitted', jobId: 'j2', operationId: 'ap-sg2' });
  const m2 = await agent('attach_media', { projectId, episode: 1, shot: shotId, use: 'video', generationId: g2.generation.id, path: clipSilent, operationId: 'ap-m2' });
  await agent('record_review', {
    projectId, mediaId: m2.media.id, method: 'host-evidence',
    checks: { ...passChecks, visual: { conclusion: 'fail', evidence: '1.0s 边缘略微偏色' } },
    note: '仅边缘偏色', operationId: 'ap-r2'
  });

  const readyCompose = await agent('production_plan', { projectId, action: 'status', planId });
  assert.equal(readyCompose.next.action, 'compose');
  assert.equal(readyCompose.plan.spec.degradedShots.length, 1);

  const composed = await agent('compose_episode', { projectId, episode: 1, planId, mode: 'final', wait: 30 });
  assert.equal(composed.render.state, 'done');
  const finalId = composed.media.id;

  // 常规审片通过但未盲看 -> 必须被拦截
  const revFinal = await agent('record_review', {
    projectId, mediaId: finalId, method: 'host-evidence', checks: passChecks, note: '技术通过', operationId: 'ap-fin-rv'
  });
  assert.equal(revFinal.autoAdopted, false);
  assert.equal(revFinal.audienceGate?.reason, 'audience_review_required');
  assert.equal(revFinal.guidance?.tool, 'inspect_review_media');

  // 仅抽查 (samples) -> 仍拦截
  const view1 = await agent('inspect_review_media', { projectId, episode: 1, mediaId: finalId, evidence: 'audience' });
  await agent('compose_episode', {
    projectId, episode: 1, action: 'viewer_cut', mediaId: finalId,
    audience: { mode: 'plan', viewId: view1.viewId, watched: 'samples', story: '抽查片段', emotion: '平稳', issues: [] }
  });
  const stSamples = await agent('production_plan', { projectId, action: 'status', planId });
  assert.equal(stSamples.plan.state, 'running');
  assert.equal(stSamples.next?.action, 'audience_review');

  // 完整盲看并报出一段可安全剪除的镜内拖沓 (1.0s-1.5s) -> 门禁应驱动零视频费试剪 + A/B 对照
  const view2 = await agent('inspect_review_media', { projectId, episode: 1, mediaId: finalId, evidence: 'audience' });
  const planDrag = await agent('compose_episode', {
    projectId, episode: 1, action: 'viewer_cut', mediaId: finalId,
    audience: {
      mode: 'plan', viewId: view2.viewId, watched: 'full',
      story: '主角在静默中观察四周', emotion: '略显拖沓',
      issues: [{ kind: 'drag', start: 1.0, end: 1.5, evidence: '1.0s-1.5s 中段静默拖沓' }]
    }
  });
  assert.equal(planDrag.cuts.length, 1, '应识别出 1 处可安全试剪区间');

  const stCut = await agent('production_plan', { projectId, action: 'status', planId });
  assert.equal(stCut.plan.state, 'running');
  assert.equal(stCut.next?.action, 'audience_cut');
  assert.equal(stCut.guidance?.tool, 'compose_episode');
  assert.equal(stCut.guidance?.args?.action, 'viewer_cut');

  // 执行零视频费试剪
  const cutPreview = await agent('compose_episode', {
    projectId, episode: 1, action: 'viewer_cut', mediaId: finalId,
    audience: { mode: 'preview', planKey: planDrag.planKey }
  });
  assert.ok(cutPreview.media?.id, JSON.stringify(cutPreview));

  // 试剪完成后门禁要求 A/B 匿名对照
  const stCompare = await agent('production_plan', { projectId, action: 'status', planId });
  assert.equal(stCompare.plan.state, 'running');
  assert.equal(stCompare.next?.action, 'audience_compare');
  assert.equal(stCompare.next?.compareMediaId, cutPreview.media.id);

  // 完成 A/B 匿名对照 -> 门禁放行，自动采纳成片并完成计划！
  const viewAB = await agent('inspect_review_media', {
    projectId, episode: 1, mediaId: finalId, compareMediaId: cutPreview.media.id, evidence: 'audience'
  });
  await agent('compose_episode', {
    projectId, episode: 1, action: 'viewer_cut', mediaId: finalId,
    audience: { mode: 'compare', viewId: viewAB.viewId, watched: 'full', prefer: 'A', evidence: 'A 版节奏更自然' }
  });

  const stDone = await agent('production_plan', { projectId, action: 'status', planId });
  assert.equal(stDone.plan.state, 'completed');
  assert.match(stDone.status.message, /含 1 镜超限择优兜底/);
  assert.equal(stDone.status.audienceSummary?.comparison?.prefer, 'A');

  // P1 验证：getDelivery 与 resultCard 必须透明披露 degradedShots、audienceSummary、budgetSummary
  const delRes = await web(`${P}/delivery/1`);
  assert.equal(delRes.status, 200);
  assert.equal(delRes.data.degradedShots?.length, 1);
  assert.equal(delRes.data.degradedShots[0].degraded, true);
  assert.match(delRes.data.degradedShots[0].reason, /超限择优兜底/);
  assert.match(delRes.data.shotTrafficLight.summaryLine, /其中 1 镜为超限择优兜底/);
  assert.equal(delRes.data.audienceSummary?.watched, 'full');

  const cardRes = await web(`${P}/results/media/${encodeURIComponent(finalId)}`);
  assert.equal(cardRes.status, 200, JSON.stringify(cardRes.data));
  assert.equal(cardRes.data.degradedShots?.length, 1);
  assert.equal(cardRes.data.degradedShots[0].seq, 1);
  assert.equal(cardRes.data.degradedShots[0].number, 2);
  assert.equal(cardRes.data.audienceSummary?.watched, 'full');
  assert.equal(cardRes.data.audienceSummary?.comparison?.prefer, 'A');
  assert.ok(cardRes.data.budgetSummary?.usedCalls >= 2);
});

test('P3: 一句话极速起盘（工作区已授权默认模型）真正 0 中途审核直通开拍，且一致率跌破 80% 时自动回退推荐联合导演', async t => {
  if (!hasFfmpeg()) t.skip('需要 FFmpeg');
  const { dir, svc, agent, web } = await setup(t, 'p3-zero-stop-quick');
  const { portPng } = makeMediaFiles(dir);
  const projectsDir = path.join(dir, 'works');
  fs.mkdirSync(projectsDir, { recursive: true });
  await web('/workspace', { path: projectsDir });
  await web('/routing', { scope: 'workspace', capability: 'image', value: { method: 'agent-mcp', server: 'mivo', capabilityId: 'img-1' } });
  await web('/routing', { scope: 'workspace', capability: 'video', value: { method: 'agent-mcp', server: 'mivo', capabilityId: 'vid-1' } });
  await web('/routing', { scope: 'workspace', capability: 'review', value: { method: 'host-evidence' } });
  svc.workspace.setDefaultKickoff({ grantWorkspaceModels: true, clearManualReview: true });

  // 1. 一句话新建短片：默认就是 one_click_auto 且 kickoff.completed = true
  const created = await agent('manage_project', {
    action: 'create',
    title: '对门邻居零停顿',
    prompt: '雨夜公寓楼道里的悬疑短片，共一集一分钟。'
  });
  assert.equal(created.preset, 'one_click_auto');
  assert.equal(created.readiness.needUserSetup, false);
  assert.match(created.next, /禁止调用 submit_for_review/);
  const pid = created.projectId;

  // 2. 大纲、设定库、剧本、分镜全部自动采纳（0 审核卡），且设定库不触发 ownAssets 追问
  const outRev = await agent('save_content', { kind: 'outline', projectId: pid, expectedBase: null, value: writingGuide('outline').example, operationId: 'zs-out' });
  assert.equal(outRev.autoApproved, true, JSON.stringify(outRev));
  const assRev = await agent('save_content', { kind: 'assets', projectId: pid, expectedBase: null, value: writingGuide('assets').example, operationId: 'zs-ass' });
  assert.equal(assRev.autoApproved, true, JSON.stringify(assRev));
  const epEx = writingGuide('episode').example;
  const epRev = await agent('save_content', { kind: 'episode', projectId: pid, episode: 1, expectedBase: null, text: typeof epEx === 'string' ? epEx : epEx.script, operationId: 'zs-ep' });
  assert.equal(epRev.autoApproved, true, JSON.stringify(epRev));
  const sbEx = { ...writingGuide('storyboard').example.shots[0], prop_refs: [], scene_view: '', first_frame_source: 'independent', line: '' };
  const sbRev = await agent('save_content', { kind: 'storyboard', projectId: pid, episode: 1, expectedBase: null, value: { shots: [sbEx] }, operationId: 'zs-sb' });
  assert.equal(sbRev.autoApproved, true, JSON.stringify(sbRev));

  // 3. 起草第 1 集托管出片计划 -> 无需 draft 确认卡，直接自动启动为 running！
  const planRes = await agent('production_plan', { projectId: pid, action: 'propose', template: 'delivery', episode: 1 });
  assert.equal(planRes.autoStarted, true, JSON.stringify(planRes));
  assert.equal(planRes.plan.state, 'running');

  // 4. 定妆照盲审通过即自动采纳（0 定妆审核卡）
  const names = [...new Set([...(sbEx.characters ?? []), sbEx.scene].filter(Boolean))];
  for (const [i, name] of names.entries()) {
    const att = await agent('attach_media', { projectId: pid, asset: name, use: 'portrait', path: portPng, operationId: `zs-p-${i}` });
    const rv = await agent('record_review', { projectId: pid, mediaId: att.media.id, method: 'host-evidence', checks: { image: { conclusion: 'pass', evidence: '0.0s 清晰' } }, note: '通过', operationId: `zs-pr-${i}` });
    assert.equal(rv.autoAdopted, true, JSON.stringify(rv));
  }

  // 4b. 即使视频路由未指定具体型号（仅配 MCP server），全自动导演也不应弹出 modelChoice 拦停
  await web('/routing', { scope: 'project', projectId: pid, capability: 'video', value: { method: 'agent-mcp', server: 'mivo' } });
  const prepVid = await agent('prepare_generation', { projectId: pid, episode: 1, shot: 1, use: 'video', planId: planRes.plan.id });
  assert.equal(prepVid.modelChoice, undefined, '全自动导演下不应因未固定具体型号而弹出 modelChoice 拦停');

  // 5. 当工作区积累 >=10 组真实反馈且一致率跌破 80% 时，自动降级推荐 managed_fast（联合导演）
  for (let i = 1; i <= 10; i++) {
    svc.workspace.recordTrustPair({
      key: `drop:${i}`, projectId: pid, mediaId: `m-${i}`, source: 'shot_decision',
      self: 'ok', verdict: i <= 6 ? 'ok' : 'no', at: new Date(1_700_000_000_000 + i * 1000).toISOString()
    });
  }
  const inspectDrop = await agent('manage_project', { projectId: pid, action: 'kickoff_inspect' });
  assert.equal(inspectDrop.recommendedPreset, 'managed_fast', '一致率跌破 80% 时应自动回退推荐联合导演');
});
