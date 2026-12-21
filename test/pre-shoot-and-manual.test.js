import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openProject, shotSlot } from '../packages/project/index.js';
import { startService } from '../apps/service/server.js';
import { run } from '../packages/media/tools.js';
import { writingGuide } from '../packages/production/guides.js';

function tmpDir(prefix = 'ob-pm-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

async function boot(home) {
  const svc = await startService({ home, port: 0, pollMs: 50 });
  let rpc = 0;
  const host = token => async (name, args = {}) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: { code: 'ERR', ...body.result.structuredContent.error } } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body = null) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: r.status, data: await r.json() };
  };
  return { svc, host, web };
}

async function makeVideoClip(file, { duration = 4.0, width = 360, height = 640 } = {}) {
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `testsrc=duration=${duration}:size=${width}x${height}:rate=24`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${duration}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ar', '44100', '-ac', '2',
    file
  ]);
}

async function setupBase(t, prefix, { extraPolicies = {} } = {}) {
  const dir = tmpDir(prefix + '-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(() => svc.close().catch(() => {}));
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  await agent('report_host', {
    host: 'cindy',
    executionLocation: 'local',
    supports: { image: ['generate', 'edit'], video: ['generate', 'edit'] },
    catalog: {
      image: [{ id: 'img-1', providerId: 'p', name: 'img-1', location: 'local' }],
      video: [{ id: 'vid-1', providerId: 'p', name: 'vid-1', location: 'local' }]
    }
  });

  const created = await agent('manage_project', { action: 'create', 
    path: path.join(dir, 'work'),
    title: '开拍门禁与手动逐镜测试',
    preset: 'quick_shoot'
  });
  assert.ok(created.projectId, JSON.stringify(created.error));
  const pid = created.projectId;
  await agent('manage_project', {
    projectId: pid,
    action: 'kickoff_apply',
    preset: 'quick_shoot',
    grantEffectiveDefaults: true,
    userConfirmation: '同意测试项目外发默认路由'
  });
  await web(`/projects/${pid}/grants`, { capability: 'image', provider: 'mcp:mivo-tool', allowed: true });
  await web(`/projects/${pid}/grants`, { capability: 'video', provider: 'mcp:mivo-tool', allowed: true });
  await web(`/projects/${pid}/grants`, { capability: 'voice', provider: 'mcp:mivo-tool', allowed: true });
  await web(`/projects/${pid}/policies`, {
    assetPrepPolicy: { missingRefMode: 'text_fallback' },
    ...extraPolicies
  });

  const approve = async id => {
    const res = await web(`/projects/${pid}/revisions/${id}/approve`, { operationId: 'ok-' + id });
    assert.equal(res.status, 200, JSON.stringify(res.data));
  };

  const outline = await agent('save_content', { kind: 'outline', 
    projectId: pid,
    value: writingGuide('outline').example,
    expectedBase: null,
    operationId: 'op-outline'
  });
  assert.ok(outline.id, JSON.stringify(outline.error));
  await approve(outline.id);

  const ep = await agent('save_content', { kind: 'episode', 
    projectId: pid,
    episode: 1,
    title: '第一集',
    text: '【场景1】茶室\n△林夏坐在木桌前，顾沉转身欲走，林夏起身一把抓住顾沉左手腕。\n林夏（冷声）：今天别想走。',
    expectedBase: null,
    operationId: 'op-ep'
  });
  assert.ok(ep.id, JSON.stringify(ep.error));
  await approve(ep.id);

  return { dir, svc, agent, web, pid, ep, approve };
}

test('MCP 剧本建议按指定版本送达，检查候选不改变已采纳剧本', async t => {
  const { agent, pid, ep } = await setupBase(t, 'episode-advice');
  const base = {projectId:pid,kind:'episode',episode:1};
  const candidate = await agent('save_content',{...base,title:'临时反转',expectedBase:ep.id,
    text:'【场景1】茶室\n△林夏突然改口。\n林夏：我不走了。',operationId:'ep-pilot'});
  const draft = await agent('inspect_stage',{...base,revisionId:candidate.id});
  assert.equal(draft.craftAdvice?.primary.id,'K04',JSON.stringify(draft));
  assert.equal(draft.state,'candidate');
  const old = await agent('inspect_stage',{...base,revisionId:ep.id});
  assert.equal(old.state,'accepted');
  assert.equal(old.craftAdvice,undefined);
  const guide = await agent('get_writing_guide',{...base,includeStatic:false});
  assert.equal(guide.craftAdvice,undefined);
});

test('开拍前提示词/文字关阻断 + confirm_plan 预警 + enforceTextGate 必须先过关', async t => {
  const { agent, web, pid, approve } = await setupBase(t, 'preshoot-gate', {
    extraPolicies: { planDefaults: { enforceTextGate: true } }
  });

  // 先用含「旧角色」的设定保存并采纳 sbOld，再更新设定删去「旧角色」制造已采纳分镜带旧报错
  const assets1 = await agent('save_content', { kind: 'assets', 
    projectId: pid,
    value: [
      { type: 'style', name: '整体画风', description: '写实电影感，冷暖对比' },
      { type: 'scene', name: '茶室', description: '木桌与冷灰墙面，左侧窗户透入暖黄斜光' },
      { type: 'character', name: '林夏', appearance: '二十岁女子，黑发短碎', costume: '深蓝风衣' },
      { type: 'character', name: '旧角', appearance: '中年男子，短须', costume: '灰色长衫' }
    ],
    expectedBase: null,
    operationId: 'op-assets-1'
  });
  await approve(assets1.id);

  const sbOld = await agent('save_content', { kind: 'storyboard', 
    projectId: pid,
    episode: 1,
    value: {
      shots: [{
        seq: 1, duration: 4, scene: '茶室', characters: ['林夏', '旧角'],
        framing: '中景', camera: '固定',
        action: '林夏看着旧角站在木桌旁。',
        image_prompt: '中景，茶室里林夏站在木桌左侧，旧角站在右侧，左窗光斜照。',
        video_prompt: '中景，林夏看着站在桌旁的旧角，没有台词。',
        end_state: '两人隔桌对峙',
        first_frame_source: 'independent',
        first_frame_reason: '本集开场首镜'
      }]
    },
    expectedBase: null,
    operationId: 'op-sb-old'
  });
  assert.ok(sbOld.id, JSON.stringify(sbOld.error));
  await approve(sbOld.id);

  // 更新设定：移除「旧角」，加入「顾沉」，此时已采纳的 sbOld 会遗留 B08 报错
  const assets2 = await agent('save_content', { kind: 'assets', 
    projectId: pid,
    value: [
      { type: 'style', name: '整体画风', description: '写实电影感，冷暖对比' },
      { type: 'scene', name: '茶室', description: '木桌与冷灰墙面，左侧窗户透入暖黄斜光' },
      { type: 'character', name: '林夏', appearance: '二十岁女子，黑发短碎', costume: '深蓝风衣' },
      { type: 'character', name: '顾沉', appearance: '二十五岁男子，黑发冷峻', costume: '黑色长风衣' }
    ],
    expectedBase: assets1.id,
    operationId: 'op-assets-2'
  });
  await approve(assets2.id);

  const shotId = sbOld.value.shots[0].id;
  // 新候选分镜无分镜硬阻塞，但存在 P20（image_prompt 提到未列入角色顾沉）+ P09（红线白发角色）+ G04
  const sbCand = await agent('save_content', { kind: 'storyboard', 
    projectId: pid,
    episode: 1,
    value: {
      shots: [{
        id: shotId,
        seq: 1, duration: 4, scene: '茶室', characters: ['林夏'],
        framing: '中景', camera: '固定',
        action: '林夏右手伸出做出阻拦手势站在木桌旁。',
        image_prompt: '中景，茶室门口出现一个白发角色，林夏站在木桌右侧62%处盯着门口的顾沉。',
        video_prompt: '中景，林夏看着站在面前的顾沉，镜头轻微推近。',
        end_state: '林夏停在茶室木桌旁保持警戒姿态',
        first_frame_source: 'independent',
        first_frame_reason: '本集开场首镜'
      }]
    },
    expectedBase: sbOld.id,
    operationId: 'op-sb-cand'
  });
  assert.ok(sbCand.id, JSON.stringify(sbCand.error));
  assert.equal(sbCand.checks?.errors?.length ?? 0, 0, JSON.stringify(sbCand.checks));
  await web(`/projects/${pid}/redlines`, { redlines: ['禁止白发角色'] });

  const deliv = await agent('production_plan', {
    projectId: pid,
    action: 'propose',
    template: 'delivery',
    episode: 1
  });
  assert.ok(deliv.plan?.id, JSON.stringify(deliv));
  assert.equal(deliv.plan?.spec?.boardRevision, sbCand.id, JSON.stringify(deliv.plan?.spec));

  // confirm_plan 卡片应清晰提示 preWarnings 与已采纳旧版残留报错
  const card = await agent('complete_task', {
    projectId: pid,
    action: 'confirm_plan',
    planId: deliv.plan.id
  });
  const cardMsg = card.choiceCard?.message ?? '';
  assert.match(cardMsg, /已采纳/, JSON.stringify(card));
  assert.match(cardMsg, /提示词|文字关/, JSON.stringify(card));
  // 启动按钮默认就在当前对话里连续制作；没选后台挂机时卡上不出现另开任务的选项
  assert.ok(card.choiceCard?.options?.some(o => /就在这个对话里连续制作/.test(o.label) && o.send.includes('runner="chat"')), JSON.stringify(card.choiceCard?.options));
  assert.ok(!card.choiceCard?.options?.some(o => o.send.includes('runner="cindy"')), JSON.stringify(card.choiceCard?.options));

  // 启动后应先拦截在 pre_shoot_repair（action=storyboard），拒绝直接预订出片
  const started = await agent('production_plan', {
    projectId: pid,
    action: 'confirm',
    controlAction: 'start',
    planId: deliv.plan.id,
    runner: 'cindy',
    userConfirmation: '启动托管。',
    operationId: 'op-start-pre'
  });
  assert.equal(started.status?.reason, 'pre_shoot_repair', JSON.stringify(started));
  assert.equal(started.next?.action, 'storyboard', JSON.stringify(started.next));
  assert.equal(started.preShootChecks?.acceptedHasErrors, true, JSON.stringify(started.preShootChecks));
  assert.ok((started.preShootChecks?.promptErrors ?? 0) > 0, JSON.stringify(started.preShootChecks));

  assert.equal(started.preShootChecks.audit.planId,deliv.plan.id);
  assert.equal(started.preShootChecks.audit.boardRevision,sbCand.id);
  const snapshot = await agent('get_plan',{projectId:pid,includeSteps:false});
  assert.equal(snapshot.productionAudit?.planId,deliv.plan.id);
  assert.ok(snapshot.productionAudit.pending.some(f=>f.code==='A07'));
  const blockedBeforeRepair = await agent('record_generation', {
    projectId: pid,
    planId: deliv.plan.id,
    action: 'reserve',
    episode: 1,
    shot: shotId,
    use: 'video',
    operationId: 'op-blocked-pre'
  });
  assert.equal(blockedBeforeRepair.error?.code, 'PLAN_CURSOR', JSON.stringify(blockedBeforeRepair));

  // 先修复 P20/P09 但保留双人接触镜，同时确保文字关 G03/G04 告警仍在或先清零告警进入 enforceTextGate
  // 第1步：先补齐 characters=['林夏','顾沉'] 并去掉红线词「白发角色」，仍留「G04/G03 告警」验证警告不会触发强制改稿
  const sbWarnOnly = await agent('save_content', { kind: 'storyboard', 
    projectId: pid,
    episode: 1,
    value: {
      shots: [{
        id: shotId,
        seq: 1, duration: 4, scene: '茶室', characters: ['林夏', '顾沉'],
        framing: '中景', camera: '固定',
        action: '林夏右手抓住顾沉左手腕阻止他离开茶室。',
        image_prompt: '中景，茶室里林夏站在木桌左侧38%处，顾沉站在右侧62%处，左窗暖光斜照两人正面与服饰。',
        last_frame_prompt: '中景，林夏紧抓顾沉左手腕不放，顾沉侧身停在原地，左窗光线稳定。',
        video_prompt: '中景，林夏伸手拉住站在面前的顾沉，镜头轻微推近。',
        end_state: '林夏抓住顾沉停在原地',
        first_frame_source: 'independent',
        first_frame_reason: '本集开场首镜'
      }]
    },
    expectedBase: sbCand.id,
    operationId: 'op-sb-warn'
  });
  assert.ok(sbWarnOnly.id, JSON.stringify(sbWarnOnly.error));
  const stGateWarn = await agent('production_plan', { projectId: pid, action: 'status', planId: deliv.plan.id });
  assert.equal(stGateWarn.status?.reason, 'gate_required', JSON.stringify(stGateWarn));
  assert.equal(stGateWarn.next?.action, 'gate', JSON.stringify(stGateWarn.next));

  // 第2步：修清 G03/G04/G06 告警，但尚未提交 inspect_stage(kind='gate')；在 enforceTextGate=true 下应停在 action='gate'
  const sbCleanPrompt = await agent('save_content', { kind: 'storyboard', 
    projectId: pid,
    episode: 1,
    value: {
      shots: [{
        id: shotId,
        seq: 1, duration: 4, scene: '茶室', characters: ['林夏', '顾沉'],
        framing: '中景', camera: '固定',
        action: '林夏双脚站稳地面，用右手（画面左侧靠中）握住顾沉的左手腕（画面中央木桌上方）阻止他离开茶室；顾沉双脚站在木桌旁。',
        image_prompt: '中景，茶室里林夏双脚站稳在木桌左侧38%处、右手（画面左侧靠中）伸向桌心，顾沉双脚站稳在右侧62%处、左手腕停在画面中央木桌上方，左窗暖光斜照。',
        last_frame_prompt: '中景，林夏右手（画面中央偏左）握住顾沉的左手腕（画面中央木桌上方），两人双脚站稳面对彼此，左窗光线未变。',
        video_prompt: '【动作过程】林夏双脚站稳在木桌左侧用右手（画面靠左离茶杯近的那只手）握住站在右侧的顾沉左手（画面靠右离桌面近的那只手）腕部阻止其离开，顾沉停下脚步站在桌旁回头看着林夏。没有台词，没有人声。',
        end_state: '林夏右手握住顾沉左手腕停在木桌旁',
        first_frame_source: 'independent',
        first_frame_reason: '本集开场首镜'
      }]
    },
    expectedBase: sbWarnOnly.id,
    operationId: 'op-sb-clean'
  });
  assert.ok(sbCleanPrompt.id, JSON.stringify(sbCleanPrompt.error));

  const stNeedGate = await agent('production_plan', { projectId: pid, action: 'status', planId: deliv.plan.id });
  assert.equal(stNeedGate.next?.action, 'gate', JSON.stringify(stNeedGate));
  assert.equal(stNeedGate.status?.reason, 'gate_required', JSON.stringify(stNeedGate.status));

  const blockedNoGate = await agent('record_generation', {
    projectId: pid,
    planId: deliv.plan.id,
    action: 'reserve',
    episode: 1,
    shot: shotId,
    use: 'video',
    operationId: 'op-blocked-nogate'
  });
  assert.equal(blockedNoGate.error?.code, 'CONFLICT', JSON.stringify(blockedNoGate));
  assert.ok(blockedNoGate.error?.details?.gateRequired, JSON.stringify(blockedNoGate));

  // 按 stNeedGate.next.args 提交 inspect_stage(kind="gate") 过关后，计划推进到 generate 并允许预订出片
  const gatePreview = await agent('inspect_stage', stNeedGate.next.args);
  assert.ok(Array.isArray(gatePreview.checks) && gatePreview.fingerprint, JSON.stringify(gatePreview));
  const gateChecks = Object.fromEntries(gatePreview.checks.map(item => [
    item.id,
    item.mayAnswerNa
      ? { result: 'na', seen: '本镜独立开场无前镜衔接' }
      : { result: 'pass', seen: '已逐字核对林夏右手抓顾沉左手腕支撑与无人声描述' }
  ]));
  const gatePassed = await agent('inspect_stage', {
    ...stNeedGate.next.args,
    fingerprint: gatePreview.fingerprint, gateChecks, note: '文字关核验通过'
  });
  assert.equal(gatePassed.verdict, 'pass', JSON.stringify(gatePassed));

  const stReady = await agent('production_plan', { projectId: pid, action: 'status', planId: deliv.plan.id });
  assert.equal(stReady.next?.action, 'generate', JSON.stringify(stReady));
  assert.equal(stReady.next?.use, 'video', JSON.stringify(stReady.next));
});

test('手动逐镜模式（runner=manual）在第一镜过审后停下等待采纳，批准后才开放第二镜', async t => {
  const { dir, agent, web, pid, ep, approve } = await setupBase(t, 'manual-shot-by-shot');

  const assets = await agent('save_content', { kind: 'assets', 
    projectId: pid,
    value: [
      { type: 'style', name: '整体画风', description: '写实电影感，自然光' },
      { type: 'scene', name: '茶室', description: '木桌与冷灰墙面，左侧窗户透入暖黄斜光' },
      { type: 'character', name: '林夏', appearance: '二十岁女子，黑发短碎', costume: '深蓝风衣' }
    ],
    expectedBase: null,
    operationId: 'op-m-assets'
  });
  await approve(assets.id);

  const sb = await agent('save_content', { kind: 'storyboard', 
    projectId: pid,
    episode: 1,
    value: {
      shots: [
        {
          seq: 1, duration: 4, scene: '茶室', characters: ['林夏'],
          framing: '中景', camera: '固定',
          action: '林夏独自坐在茶室木桌旁端起白瓷茶杯。',
          image_prompt: '中景，茶室里林夏坐在木桌右侧62%处，桌上放着白瓷茶杯，左侧窗光照亮。',
          last_frame_prompt: '中景，林夏双手端着白瓷茶杯保持坐姿，左窗光线稳定。',
          video_prompt: '【动作过程】林夏坐在木桌旁缓缓端起桌上白瓷茶杯，全程没有人声。',
          end_state: '林夏手捧茶杯坐在桌前',
          first_frame_source: 'independent',
          first_frame_reason: '开场首镜'
        },
        {
          seq: 2, duration: 4, scene: '茶室', characters: ['林夏'],
          framing: '近景', camera: '缓慢推近',
          action: '林夏放下茶杯抬头望向门口。',
          image_prompt: '近景，茶室里林夏把茶杯放在桌面上，抬头看向画面左侧门口，左窗光照亮脸侧。',
          last_frame_prompt: '近景，林夏双手离开茶杯，目光定在画面左侧门口。',
          video_prompt: '【动作过程】林夏将手中白瓷茶杯放回桌面并抬头望向门口，全程没有人声。',
          end_state: '林夏注视茶室门口',
          first_frame_source: 'independent',
          first_frame_reason: '独立近景切镜'
        }
      ]
    },
    expectedBase: null,
    operationId: 'op-m-sb'
  });
  assert.ok(sb.id, JSON.stringify(sb.error));
  await approve(sb.id);

  const shot1Id = sb.value.shots[0].id;
  const shot2Id = sb.value.shots[1].id;

  const deliv = await agent('production_plan', {
    projectId: pid,
    action: 'propose',
    template: 'delivery',
    episode: 1
  });
  assert.ok(deliv.plan?.id, JSON.stringify(deliv));

  // 以手动逐镜模式启动制作单
  const started = await agent('production_plan', {
    projectId: pid,
    action: 'confirm',
    controlAction: 'start',
    planId: deliv.plan.id,
    runner: 'manual',
    userConfirmation: '改用手动逐镜模式启动。',
    operationId: 'op-m-start'
  });
  assert.equal(started.plan?.spec?.runnerMode, 'manual', JSON.stringify(started.plan?.spec));
  assert.equal(started.plan?.spec?.autoAdvance, false, JSON.stringify(started.plan?.spec));
  assert.equal(started.next?.action, 'generate', JSON.stringify(started.next));
  assert.equal(started.next?.seq, 1, JSON.stringify(started.next));
  assert.equal(started.next?.manualMode, true, JSON.stringify(started.next));
  assert.match(started.next?.instruction ?? '', /手动逐镜模式/, JSON.stringify(started.next));

  // 完成第一镜：reserve -> submitted -> attach_media -> record_review(pass)
  const res1 = await agent('record_generation', {
    projectId: pid,
    planId: deliv.plan.id,
    action: 'reserve',
    episode: 1,
    shot: shot1Id,
    use: 'video',
    operationId: 'op-m-r1'
  });
  assert.ok(res1.generation?.id, JSON.stringify(res1));
  await agent('record_generation', {
    projectId: pid,
    action: 'submitted',
    generationId: res1.generation.id,
    operationId: 'op-m-s1'
  });

  const clip1 = path.join(dir, 'shot1.mp4');
  await makeVideoClip(clip1, { duration: 4.0, width: 360, height: 640 });
  const att1 = await agent('attach_media', {
    projectId: pid,
    generationId: res1.generation.id,
    path: clip1,
    operationId: 'op-m-a1'
  });
  assert.ok(att1.media?.id, JSON.stringify(att1));

  const insp1 = await agent('inspect_review_media', {
    projectId: pid,
    mediaId: att1.media.id
  });
  assert.ok(!insp1.error, JSON.stringify(insp1.error));

  const rv1 = await agent('record_review', {
    projectId: pid,
    mediaId: att1.media.id,
    method: 'frames',
    observedAction: '0.0-4.0 秒人物在茶室木桌旁端起白瓷茶杯并停留',
    heardLine: '0.0-4.0 秒无台词人声，仅平稳环境音',
    tailState: '4.0 秒人物仍坐在木桌旁手捧茶杯',
    checks: {
      visual: { conclusion: 'pass', evidence: '0-4.0 秒画面连续清晰，人物与茶杯完整' },
      action: { conclusion: 'pass', evidence: '0.5-3.5 秒完成端起茶杯动作' },
      continuity: { conclusion: 'not_applicable', evidence: '本集开场首镜，无前镜衔接' },
      pacing: { conclusion: 'pass', evidence: '0-4.0 秒节奏稳定，无卡顿' },
      sound: { conclusion: 'not_applicable', evidence: '本镜无对白，0-4.0 秒无人声干扰' }
    },
    operationId: 'op-m-rv1'
  });
  assert.equal(rv1.review?.outcome, 'pass', JSON.stringify(rv1));

  // 关键断言：即使项目处于 quick_shoot(cutReview='auto')，手动逐镜模式下第一镜过审后也必须停下等采纳
  const stAfterShot1 = await agent('production_plan', {
    projectId: pid,
    action: 'status',
    planId: deliv.plan.id
  });
  assert.equal(stAfterShot1.status?.kind, 'waiting_author', JSON.stringify(stAfterShot1));
  assert.equal(stAfterShot1.status?.reason, 'manual_step_confirm', JSON.stringify(stAfterShot1.status));
  assert.equal(stAfterShot1.next, null, JSON.stringify(stAfterShot1));

  // 未采纳第一镜前，尝试直接预订第二镜必须被 PLAN_CURSOR 拒绝
  const blockedShot2 = await agent('record_generation', {
    projectId: pid,
    planId: deliv.plan.id,
    action: 'reserve',
    episode: 1,
    shot: shot2Id,
    use: 'video',
    operationId: 'op-m-blocked-s2'
  });
  assert.equal(blockedShot2.error?.code, 'PLAN_CURSOR', JSON.stringify(blockedShot2));

  // 用户在工作台/结果卡批准第一镜后，自动推进到第二镜
  const approved1 = await web(`/projects/${pid}/media/${att1.media.id}/decide`, {
    verdict: 'approve',
    operationId: 'op-m-app1'
  });
  assert.equal(approved1.status, 200, JSON.stringify(approved1.data));

  const stAfterApprove1 = await agent('production_plan', {
    projectId: pid,
    action: 'status',
    planId: deliv.plan.id
  });
  assert.equal(stAfterApprove1.status?.kind, 'waiting_claim', JSON.stringify(stAfterApprove1));
  assert.equal(stAfterApprove1.next?.action, 'generate', JSON.stringify(stAfterApprove1.next));
  assert.equal(stAfterApprove1.next?.seq, 2, JSON.stringify(stAfterApprove1.next));
  assert.equal(stAfterApprove1.next?.shot, shot2Id, JSON.stringify(stAfterApprove1.next));
});

test('跨集检查只读相邻采纳稿，改写上一集后更新指南摘要并撤回建议',async t=>{
  const {agent,pid,ep,approve}=await setupBase(t,'episode-link');
  const base={projectId:pid,kind:'episode'};
  const save=(episode,text,expectedBase,operationId)=>agent('save_content',{...base,episode,title:'第'+episode+'集',
    text:'【场景1】茶室\n'+text,expectedBase,operationId});
  const q=await save(1,'△林夏拦住顾沉。\n林夏：你走还是留？',ep.id,'choice');
  await approve(q.id);
  const recap=await save(2,'旁白：故事发生在南方。\n△林夏望向窗外。',null,'recap');
  const result=await agent('inspect_stage',{...base,episode:2,revisionId:recap.id});
  assert.equal(result.craftAdvice?.primary.id,'K05',JSON.stringify(result));
  await approve(recap.id);
  const read=()=>agent('get_writing_guide',{...base,episode:2,includeStatic:false});
  const a=await read();
  assert.equal(a.craftAdvice.primary.id,'K05');
  const next=await save(1,'△顾沉已经离开茶室。\n林夏：他走了。',q.id,'resolved');
  assert.equal((await read()).craftAdvice.primary.id,'K05');
  await approve(next.id);
  const b=await read();
  assert.notEqual(b.guideDigest,a.guideDigest);
  assert.equal(b.craftAdvice,undefined);
});

test('返修证据经 MCP 只在同镜两版非盲审中送达，局部取证和盲审均隐藏',async t=>{
  const {dir,agent,pid,approve}=await setupBase(t,'craft-retake');
  const shot={id:'s001',seq:1,duration:3,scene:'茶室',framing:'中景',camera:'固定',characters:[],prop_refs:[],
    action:'茶杯静置在木桌上。',image_prompt:'桌上的茶杯',video_prompt:'茶杯静置在木桌上。'};
  const board=await agent('save_content',{projectId:pid,kind:'storyboard',episode:1,expectedBase:null,
    operationId:'board-retake',value:{episode:1,shots:[shot]}});
  assert.ok(board.id,JSON.stringify(board.error));
  await approve(board.id);
  const project=openProject(path.join(dir,'work'));
  let mediaId;
  try {
    for (const duration of [2,3]) {
      const file=path.join(dir,'take-'+duration+'.mp4');
      await makeVideoClip(file,{duration});
      const m=project.media.addMedia(shotSlot(1,shot.id,'video'),fs.readFileSync(file),{kind:'video',ext:'mp4',
        inputs:{use:'video',seq:1,shotId:shot.id,storyboardRevision:board.id}});
      project.media.addReview(m.id,{method:'frames',outcome:'fail',checks:{image:{conclusion:'fail',evidence:'1.2s 桌上的茶杯无故消失'}}});
      mediaId=m.id;
    }
  } finally { project.close(); }
  const read=extra=>agent('inspect_review_media',{projectId:pid,mediaId,forceFrames:true,frameCount:2,...extra});
  const normal=await read({});
  assert.equal(normal.craftAdvice?.primary.id,'K26',JSON.stringify(normal.error));
  for (const extra of [{evidence:'blind'},{window:[0,.5]}]) {
    const narrow=await read(extra);
    assert.ok(narrow.media,JSON.stringify(narrow.error));
    assert.equal(narrow.craftAdvice,undefined);
  }
});
