import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { calibrate, extractImplicitTastes } from '../packages/production/review-calibration.js';
import { summarizeImplicitDirectorTastes } from '../apps/service/feedback-learning.js';
import { storyboardBlockers } from '../packages/production/stage-kits.js';
import { scriptDialogue, matchesDialogue } from '../packages/production/scene-batch.js';
import { inspectGate } from '../packages/production/shot-gates.js';

function makeTmpDir(prefix = 'ob-ux-opt-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

async function boot(baseDir, t) {
  const home = path.join(baseDir, 'home');
  const projectsDir = path.join(baseDir, 'projects');
  fs.mkdirSync(projectsDir, { recursive: true });
  const svc = await startService({ home, port: 0, pollMs: 50 });
  t.after(() => svc.close());
  const token = svc.workspace.addHost('cindy');
  let rpc = 0;
  const agent = async (name, args = {}) => {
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
    const data = await r.json();
    return { status: r.status, data };
  };
  await web('/workspace', { path: projectsDir });
  return { svc, agent, web, projectsDir };
}

const sampleBoard = {
  episode: 1,
  shots: [
    { id: 's1', seq: 1, duration: 3, scene: '雨夜站台', framing: '中景', camera: '缓推', action: '售票员低头拾起车票', description: '雨夜站台灯光下售票员拾起车票', characters: ['售票员'], lines: [{ speaker: '售票员', text: '这日期不对。' }], image_prompt: '雨夜站台灯光下，售票员中景低头拾起地上的车票', video_prompt: '雨夜站台，售票员拾起车票' },
    { id: 's2', seq: 2, duration: 3, scene: '雨夜站台', framing: '特写', camera: '固定', action: '车票日期特写', description: '车票日期显示明天', characters: ['售票员'], lines: [], image_prompt: '湿润手指捏着发黄电车票的特写，票面印着明日日期', video_prompt: '车票日期特写' }
  ]
};

test('Phase 1: confirm_image 提供项目级一次授权，confirm_plan 明确三卡门禁，getDelivery 返回三色镜头摘要 shotTrafficLight', async t => {
  const dir = makeTmpDir('ob-p1-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const { agent, web, projectsDir } = await boot(dir, t);

  const created = await agent('manage_project', { action: 'create', title: '末班车', path: path.join(projectsDir, '末班车'), prompt: '雨夜末班车悬疑短剧' });
  assert.ok(created.projectId, JSON.stringify(created));
  assert.match(created.next, /全自动导演/);
  const pid = created.projectId;

  const sub = await web(`/projects/${pid}/content/storyboard?episode=1`, { value: sampleBoard });
  assert.equal(sub.status, 200, JSON.stringify(sub.data));
  if (sub.data.state !== 'accepted') {
    const appRes = await web(`/projects/${pid}/revisions/${sub.data.id}/approve`, { expectedCurrent: null });
    assert.equal(appRes.status, 200);
  }

  const del1 = await web(`/projects/${pid}/delivery/1`);
  assert.equal(del1.status, 200, JSON.stringify(del1.data));
  assert.ok(del1.data.shotTrafficLight, 'getDelivery should include shotTrafficLight');
  assert.equal(del1.data.shotTrafficLight.total, 2);
  assert.equal(del1.data.shotTrafficLight.greenCount, 0);
  assert.equal(del1.data.shotTrafficLight.yellowCount, 2);
  assert.match(del1.data.shotTrafficLight.summaryLine, /第 1 镜、第 2 镜/);

  const card = await agent('complete_task', { projectId: pid, action: 'confirm_plan' });
  assert.ok(card.choiceCard?.options?.some(o => o.label.includes('仅开拍前 1 次定调后自动出片')));

  assert.ok(card.choiceCard.options.some(o => o.send.includes('grantEffectiveDefaults=true')), '开局由明确选定的预设授权');
});

test('Phase 2: POST /api/projects/:id/director-note 免 @ 标签直连 Agent 派发 + 工作台 4 Tab 与进度胶囊', async t => {
  const dir = makeTmpDir('ob-p2-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const { agent, web, projectsDir } = await boot(dir, t);

  const created = await agent('manage_project', { action: 'create', title: '夜归', path: path.join(projectsDir, '夜归') });
  assert.ok(created.projectId, JSON.stringify(created));
  const pid = created.projectId;

  const res = await web(`/projects/${pid}/director-note`, {
    episode: 1, seq: 3, shot: 's3', action: 'retake_video', note: '光线偏暗，面部补光并放慢推镜'
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.projectId, pid);
  assert.equal(res.data.action, 'retake_video');
  assert.match(res.data.target, /第 1 集第 3 镜/);
  assert.equal(res.data.dispatched, false);
  assert.match(res.data.fallbackCopyText, /光线偏暗，面部补光并放慢推镜/);

  const domSrc = fs.readFileSync(path.resolve('apps/workbench/dom.js'), 'utf8');
  assert.match(domSrc, /export const PRIMARY_TABS/);
  assert.match(domSrc, /stale:\s*\[msg\('剧本已更新'\)/);
  assert.match(domSrc, /reserved:\s*\[msg\('排单中'\)/);

  const appSrc = fs.readFileSync(path.resolve('apps/workbench/app.js'), 'utf8');
  assert.match(appSrc, /function storyTab/);
  assert.match(appSrc, /function progressCapsule/);
  assert.match(appSrc, /function quickDirectorNoteDialog/);
  assert.match(appSrc, /🎞 0 费用动态故事板/);
  assert.match(appSrc, /⚡ 交 Agent 改/);

  const delivSrc = fs.readFileSync(path.resolve('apps/workbench/delivery-view.js'), 'utf8');
  assert.match(delivSrc, /traffic-strip/);
  assert.match(delivSrc, /🎞 0 费用动态故事板/);
  assert.match(delivSrc, /implicitDirectorTastes/);
});

test('Phase 3: 隐式导演口味聚类与自动回流至写作指南和成片交付视图', async t => {
  const tastes = extractImplicitTastes([
    '画面太暗了，人物脸看不清',
    '打光还是偏暗，且主角稍微有点变脸',
    '节奏太快，镜头晃动明显'
  ]);
  assert.ok(tastes.length >= 2);
  assert.equal(tastes[0].key, 'lighting_tone');
  assert.equal(tastes[0].count, 2);

  const cal = calibrate([
    { outcome: 'pass', verdict: 'rejected', checks: { visual: { conclusion: 'pass' } }, note: '画面偏暗且口型对不上' },
    { outcome: 'pass', verdict: 'rejected', checks: { visual: { conclusion: 'pass' } }, note: '镜头太暗，人物面部缺补光' }
  ]);
  assert.equal(cal.strictThemes[0].key, 'lighting_tone');
  assert.ok(cal.implicitPreferences.some(s => s.includes('光影色调')));

  const dir = makeTmpDir('ob-p3-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const { agent, web, projectsDir } = await boot(dir, t);

  const created = await agent('manage_project', { action: 'create', title: '口味测试', path: path.join(projectsDir, '口味测试') });
  assert.ok(created.projectId, JSON.stringify(created));
  const pid = created.projectId;

  const epRev = await agent('save_content', {
    projectId: pid,
    kind: 'episode',
    episode: 1,
    text: '# 第 1 集\n\n夜雨站台，售票员拾起车票。\n售票员：这车票日期是明天的。'
  });
  assert.ok(epRev.id, JSON.stringify(epRev));
  const rej = await web(`/projects/${pid}/revisions/${epRev.id}/reject`, {
    note: '节奏太快且画面偏暗，把镜头节奏放慢并补足眼神光'
  });
  assert.equal(rej.status, 200, JSON.stringify(rej.data));

  const guide = await agent('get_writing_guide', { projectId: pid, kind: 'storyboard', episode: 1 });
  const rules = guide.productionPolicies?.rules ?? [];
  const tasteRule = rules.find(r => r.key === 'implicitDirectorTastes');
  assert.ok(tasteRule, 'getWritingGuide should auto-inject implicitDirectorTastes');
  assert.match(tasteRule.instruction, /光影色调|运镜节奏/);

  const deliv = await web(`/projects/${pid}/delivery/1`);
  assert.equal(deliv.status, 200, JSON.stringify(deliv.data));
  assert.ok(Array.isArray(deliv.data.implicitDirectorTastes) && deliv.data.implicitDirectorTastes.length >= 1);

  const mockProject = {
    media: { calibrationLog: () => [{ verdict: 'rejected', note: '主角变脸且衣服变了' }] },
    suggestions: { rows: () => [] }
  };
  const direct = summarizeImplicitDirectorTastes(mockProject);
  assert.equal(direct[0].key, 'character_consistency');
});

test('B11 英文/括号对白容错、PRIVACY_BLOCKED 启动制作单自动联动授权与导演 waiveChecks 豁免逃生舱', async t => {
  // 1. B11 英文角色名（含空格）、弯直撇号与括号舞台提示不再误报；真不匹配时给出具体差异对照
  const engScript = [
    '【场景1】冰冠堡垒',
    'Arthas Menethil (低沉): For Azeroth! Don’t look back.',
    'Thrall: （怒吼）For the Horde!'
  ].join('\n');
  const parsed = scriptDialogue(engScript);
  assert.equal(parsed.filter(Boolean).length, 2);
  assert.equal(parsed.filter(Boolean)[0].speaker, 'Arthas Menethil');
  assert.equal(matchesDialogue(parsed, 'Arthas Menethil', ["For Azeroth!", "Don't look back."]), true);

  const okBlockers = storyboardBlockers([
    { seq: 1, id: 's1', speaker: 'Arthas Menethil', line: "For Azeroth! Don't look back.", video_prompt: 'medium shot' },
    { seq: 2, id: 's2', speaker: 'Thrall', line: 'For the Horde!', video_prompt: 'close up' }
  ], [], engScript);
  assert.equal(okBlockers.filter(b => b.id === 'B11').length, 0, JSON.stringify(okBlockers));

  const badBlockers = storyboardBlockers([
    { seq: 1, id: 's1', speaker: 'Thrall', line: 'Completely different line', video_prompt: 'close up' }
  ], [], engScript);
  const b11 = badBlockers.find(b => b.id === 'B11');
  assert.ok(b11, 'true mismatch should still report B11');
  assert.match(b11.detail, /剧本参考：Thrall/);

  // 2. 启动托管制作单自动联动授权（非 localOnly） + waiveChecks 导演豁免解除 pre_shoot_repair 死锁
  const dir = makeTmpDir('ob-escape-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { agent, web, projectsDir } = await boot(dir, t);

  const created = await agent('manage_project', { action: 'create', title: '魔兽测试', path: path.join(projectsDir, 'wow') });
  const pid = created.projectId;
  // 配置默认 MCP 路由（未授权时为 PRIVACY_BLOCKED）
  await web('/routing', { scope: 'workspace', capability: 'video', value: { method: 'agent-mcp', server: 'mivo-tool' } });
  const beforeRoute = await agent('manage_project', { action: 'routing', projectId: pid });
  assert.equal(beforeRoute.effective.video.code, 'PRIVACY_BLOCKED');
  assert.match(beforeRoute.effective.video.nextStep, /grant_routing/);

  // 写入英文剧本 + 含 1 处 B11 真不匹配的分镜，测试 allowWarnings 送审与 waiveChecks 豁免
  const ep = await agent('save_content', { projectId: pid, kind: 'episode', episode: 1, text: engScript });
  await web(`/projects/${pid}/revisions/${ep.id}/approve`, {});
  const sb = await agent('save_content', {
    projectId: pid, kind: 'storyboard', episode: 1,
    value: {
      episode: 1,
      shots: [{
        id: 's1', seq: 1, duration: 4, scene: '冰冠堡垒', framing: '中景', camera: '固定',
        action: '萨尔举锤呐喊', description: '萨尔怒吼', characters: ['Thrall'],
        speaker: 'Thrall', line: 'Custom battle cry',
        image_prompt: '冰冠堡垒中景，萨尔高举战锤', video_prompt: '冰冠堡垒中景，萨尔高举战锤呐喊'
      }]
    }
  });
  // 默认送审被 B11 拦；传 allowWarnings=true 允许升级送审
  const blockedSubmit = await agent('complete_task', { projectId: pid, action: 'submit_for_review', type: 'content', versionId: sb.id });
  assert.equal(blockedSubmit.error.code, 'STORYBOARD_REPAIR_REQUIRED');
  const escalated = await agent('complete_task', { projectId: pid, action: 'submit_for_review', type: 'content', versionId: sb.id, allowWarnings: true });
  assert.ok(escalated.resultCard, JSON.stringify(escalated));

  // 导演明确采纳并豁免该检查（waiveChecks=true）
  const approved = await agent('approve_version', {
    projectId: pid, type: 'content', versionId: sb.id, expectedCurrent: null,
    waiveChecks: true, userConfirmation: '跳过这条台词校验直接采纳', operationId: 'ap-waive-1'
  });
  assert.equal(approved.error, undefined, JSON.stringify(approved.error));

  // 起草并确认启动制作单：自动联动放行 video 的 MCP 外发授权，且不再卡在 B11 pre_shoot_repair
  const draft = await agent('production_plan', { projectId: pid, action: 'propose', template: 'delivery', episode: 1 });
  const started = await agent('production_plan', {
    projectId: pid, planId: draft.plan.id, action: 'confirm', controlAction: 'start',
    waiveChecks: true, userConfirmation: '确认启动第 1 集托管制作并授权 Mivo 出片', operationId: 'st-waive-1'
  });
  assert.equal(started.plan.state, 'running');
  assert.notEqual(started.status?.reason, 'pre_shoot_repair');

  const afterRoute = await agent('manage_project', { action: 'routing', projectId: pid });
  assert.equal(afterRoute.effective.video.ok, true, 'confirmed plan start should auto-grant effective video route');

  // 3. G06 识别“画面右侧的左手/右手”不再误报，且裸写“左手推开”仍检出 G06；waiveChecks=true 彻底放行含 G06 告警的分镜
  const g06Fixed = inspectGate({
    episode: { no: 1 },
    shots: [{
      seq: 1, id: 's1', scene: '营地', characters: ['阿烈', '酋长'], framing: '中景', duration: 4,
      action: '阿烈推开酋长', video_prompt: '画面右侧的左手推开酋长，两人站立对抗，没有台词。'
    }],
    assets: []
  });
  assert.equal((g06Fixed.findings ?? []).some(f => f.id === 'G06'), false, JSON.stringify(g06Fixed.findings));

  const g06Bare = inspectGate({
    episode: { no: 1 },
    shots: [{
      seq: 1, id: 's1', scene: '营地', characters: ['阿烈', '酋长'], framing: '中景', duration: 4,
      action: '阿烈推开酋长', video_prompt: '阿烈伸出左手推开酋长，两人站立对抗，没有台词。'
    }],
    assets: []
  });
  assert.equal((g06Bare.findings ?? []).some(f => f.id === 'G06'), true, 'bare left hand without screen anchor should still trigger G06');

  // 对带 G06 告警的新分镜，waiveChecks=true 后 plan 状态绝不卡在 pre_shoot_repair
  const sbG06 = await agent('save_content', {
    projectId: pid, kind: 'storyboard', episode: 1,
    value: {
      episode: 1,
      shots: [{
        id: 's1', seq: 1, duration: 4, scene: '营地', framing: '中景', camera: '固定',
        action: '阿烈推开酋长', description: '阿烈伸左手推开酋长', characters: ['阿烈', '酋长'],
        image_prompt: '营地中景，阿烈与酋长对峙', video_prompt: '阿烈伸出左手推开酋长，没有台词。'
      }]
    }
  });
  await agent('approve_version', {
    projectId: pid, type: 'content', versionId: sbG06.id, expectedCurrent: sb.id,
    waiveChecks: true, userConfirmation: '跳过 G06 校验直接开拍', operationId: 'ap-g06-waive'
  });
  const planAfterG06Waive = await agent('production_plan', { projectId: pid, planId: draft.plan.id, action: 'status' });
  assert.notEqual(planAfterG06Waive.status?.reason, 'pre_shoot_repair', JSON.stringify(planAfterG06Waive.status));
});

async function productionFixture(t, badTiming = false) {
  const dir = makeTmpDir('ob-confirm-');
  const { agent, projectsDir, web } = await boot(dir, t);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { projectId } = await agent('manage_project', { action: 'create', path: path.join(projectsDir, 'story'), title: '站台' });
  const call = (name, options) => agent(name, { projectId, ...options });
  const routing = () => call('manage_project', { action: 'routing' });
  const shot = {
    id: 'station', seq: 1, duration: 4, scene: '站台', framing: '中景', camera: '固定',
    characters: ['林夏', '顾沉'], action: '林夏伸手抓住顾沉。',
    image_prompt: '中景，林夏与顾沉站在月台上。', video_prompt: '林夏站在站台，左手抓住顾沉的右手。顾沉站住。没有台词。',
    first_frame_source: 'independent', first_frame_reason: '首镜'
  };
  await web('/routing', { scope: 'project', projectId, capability: 'video', value: { method: 'agent-mcp', server: 'test-video', modelHint: 'test' } });
  await web('/projects/' + projectId + '/policies', { assetPrepPolicy: { missingRefMode: 'text_fallback' }, planDefaults: { enforceTextGate: true } });
  const revise = async (expectedBase, suffix) => {
    const rev = await call('save_content', { kind: 'storyboard', episode: 1, expectedBase,
      value: { shots: [{ ...shot, video_prompt: (badTiming ? '0–5秒：' : '') + shot.video_prompt + suffix }] } });
    assert.ok(rev.id, JSON.stringify(rev.error));
    const response = await web('/projects/' + projectId + '/revisions/' + rev.id + '/approve', { expectedCurrent: expectedBase });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    return rev.id;
  };
  const revisionId = await revise(null, '');
  const draft = await call('production_plan', { action: 'propose', template: 'delivery', episode: 1 });
  const planId = draft.plan.id;
  const plan = options => call('production_plan', { planId, ...options });
  const start = { action: 'confirm', controlAction: 'start', userConfirmation: '允许用 test-video 出片并开始本集', operationId: 'start' };
  return { projectId, call, routing, revise, revisionId, planId, plan, start, web };
}

test('启动失败不留下授权或豁免，重复确认不复活已暂停的后台任务、不恢复已撤销的权限', async t => {
  const { projectId, call, routing, plan, revisionId, start } = await productionFixture(t);
  assert.equal((await plan({ ...start, waiveChecks: true, maxInitial: -1 })).error.code, 'INVALID');
  assert.equal((await plan({ ...start, waiveChecks: true, revisionId: 'stale' })).error.code, 'CONFLICT');
  assert.equal((await routing()).grants.length, 0);
  assert.equal((await plan({ action: 'status' })).preShootChecks.boardWaived, undefined);
  const confirmed = { ...start, runner: 'cindy', waiveChecks: true, revisionId };
  const running = await plan(confirmed);
  assert.equal(running.runner.enabled, true);
  assert.equal(running.waivedRevisionId, revisionId);
  assert.deepEqual((await routing()).grants.map(g => g.provider), ['mcp:test-video']);
  assert.equal((await plan({ action: 'pause' })).runner.enabled, false);
  await call('manage_project', { action: 'grant_routing', grants: [{ capability: 'video', provider: 'mcp:test-video', allowed: false }],
    userConfirmation: '撤销出片授权', operationId: 'revoke' });
  const replay = await plan(confirmed);
  assert.equal(replay.replayed, true);
  assert.equal(replay.plan.state, 'paused');
  assert.equal((await routing()).grants.length, 0);
  assert.equal((await plan({ ...confirmed, maxInitial: 7 })).error.code, 'OPERATION_REUSED');
  assert.equal((await call('manage_project', { action: 'grant_routing', userConfirmation: '只授权这部作品', operationId: 'mixed',
    grants: [{ capability: 'image', provider: 'mcp:image' }, { projectId: projectId + '-other', capability: 'video', provider: 'mcp:test-video' }] })).error.code, 'INVALID');
  assert.equal((await routing()).grants.length, 0);
});

test('仅本机作品不提示外发授权，直接授权和校准也不能打开云端通道', async t => {
  const { call, routing, plan, start } = await productionFixture(t);
  const offline = await call('manage_project', { action: 'kickoff_apply', localOnly: true, userConfirmation: '只用本机素材', operationId: 'offline' });
  assert.equal(offline.error, undefined, JSON.stringify(offline.error));
  assert.equal((await plan(start)).plan.state, 'running');
  const denied = await call('manage_project', { action: 'grant_routing', grants: [{ capability: 'video', provider: 'mcp:test-video' }],
    userConfirmation: '使用视频工具', operationId: 'grant' });
  assert.equal(denied.error?.code, 'PRIVACY_BLOCKED');
  assert.doesNotMatch(denied.error.guidance.message, /grant_routing/);
  await call('manage_project', { action: 'kickoff_apply', calibrate: true, userConfirmation: '确认校准', operationId: 'cal' });
  const { grants, effective } = await routing();
  assert.equal(grants.length, 0);
  assert.equal(effective.video.localOnly, true);
  assert.match(effective.video.nextStep, /导入/);
  assert.doesNotMatch(effective.video.nextStep, /grant_routing/);
});

test('两次修订仍有同一问题时，制作单和续拍都引导用户选择，刷新不算重试，旧卡不放行新稿', async t => {
  const { call, plan, start, revisionId, revise, planId } = await productionFixture(t,true);
  const initial = await plan(start);
  assert.equal(initial.status.reason, 'pre_shoot_repair', JSON.stringify(initial.status));
  assert.equal(initial.status.repairAttempts, 0);
  assert.equal(initial.guidance.tool, 'get_content');
  const slice = await call('get_content', initial.guidance.args);
  assert.equal(slice.value.shots.length, 1, JSON.stringify(slice.error));
  assert.equal(slice.value.shots[0].seq, 1);
  assert.notEqual(slice.guidance.tool, 'get_plan', 'the returned shot should not lead back into a query loop');
  for (let n = 0; n < 3; n++) assert.equal((await plan({ action: 'status' })).status.repairAttempts, 0);
  const rev1 = await revise(revisionId, '窗外雨声渐强。');
  assert.equal((await plan({ action: 'status' })).status.repairAttempts, 1);
  const rev2 = await revise(rev1, '细雨落在站台。');
  const waiting = await plan({ action: 'status' });
  assert.equal(waiting.status.kind, 'waiting_author', JSON.stringify(waiting.status));
  assert.equal(waiting.next.seq, 1);
  assert.equal(waiting.next.shot, 'station');
  assert.equal(waiting.guidance.tool, 'complete_task');
  assert.equal(waiting.guidance.args.action, 'confirm_plan');
  const resume = await call('get_plan', { resume: true });
  assert.equal(resume.next.guidance.args.planId, planId);
  const card = await call('complete_task', waiting.guidance.args);
  assert.match(card.choiceCard.title, /第 1 镜/);
  assert.match(card.choiceCard.options[0].send, /get_content.*mode="slice"/);
  assert.match(card.choiceCard.message, /第 1 镜/);
  assert.match(card.choiceCard.options.at(-1).send, new RegExp(rev2));
  assert.equal(card.choiceCard.options.filter(o => o.send.includes('waiveChecks')).length, 1);
  const rev3 = await revise(rev2, '雨停。');
  const waive = { action: 'confirm', controlAction: 'resume', waiveChecks: true, operationId: 'allow', userConfirmation: '保留这版并跳过文字检查' };
  assert.equal((await plan({ ...waive, revisionId: rev2 })).error.code, 'CONFLICT');
  const allowed = await plan({ ...waive, revisionId: rev3 });
  assert.equal(allowed.preShootChecks.boardWaived, true);
  assert.equal(allowed.next.action, 'generate', JSON.stringify(allowed.status));
  const reserved = await call('record_generation', { action: 'reserve', episode: 1, shot: 'station', use: 'video', planId, operationId: 'reserve' });
  assert.equal(reserved.generation.inputs.storyboardRevision, rev3);
});

test('文字计划只确认文字任务上限，不联动授权媒体模型', async t => {
  const { call, routing, start } = await productionFixture(t);
  const { plan } = await call('production_plan', { action: 'propose', template: 'episode', episode: 2 });
  const { choiceCard } = await call('complete_task', { action: 'confirm_plan', planId: plan.id });
  assert.match(choiceCard.message, /文字制作单/);
  assert.doesNotMatch(JSON.stringify(choiceCard.options), /grantEffectiveDefaults|开拍|FFmpeg/);
  assert.equal((await call('production_plan', { ...start, planId: plan.id, userConfirmation: '确认文字任务上限' })).plan.state, 'running');
  assert.equal((await routing()).grants.length, 0);
});
