import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const worker = fileURLToPath(new URL('../plugins/cindy/node/worker.cjs', import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('Cindy 插件 worker：自启服务、自动握手，领取并交付网页任务，撤销后拒绝', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-plugin-'));
  const home = path.join(dir, 'home');
  const child = spawn(process.execPath, ['--no-warnings', worker], {
    env: { PATH: process.env.PATH, HOME: dir, OPENBACKLOT_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(async () => { child.kill('SIGTERM'); await sleep(200); fs.rmSync(dir, { recursive: true, force: true }); });

  const lines = [];
  let buffer = '';
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) { lines.push(buffer.slice(0, at)); buffer = buffer.slice(at + 1); }
  });
  let rpc = 0;
  const ask = async (method, params) => {
    const id = ++rpc;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    for (let i = 0; i < 400; i++) {
      const hit = lines.map(l => JSON.parse(l)).find(m => m.id === id);
      if (hit) return hit;
      await sleep(25);
    }
    throw Error('worker 无回应：' + method);
  };
  const call = async (name, args = {}) => (await ask('tools/call', { name, arguments: args })).result;

  assert.equal((await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cindy', version: '0.1.157' } })).result.serverInfo.name, 'openbacklot-cindy');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const names = (await ask('tools/list', {})).result.tools.map(x => x.name);
  assert.ok(names.includes('manage_tasks') && !names.includes('report_host'));
  assert.equal(names.length, 19, 'Cindy worker tools/list 收口为 19 个高内聚核心工具（加 service_status 共 20 个，旧工具名保留 MCP 别名兼容）');

  const status = (await call('service_status')).structuredContent;
  assert.equal(status.guidance.owner, 'done');
  assert.equal(status.runsService, true, 'worker 在本进程启动了服务');
  assert.equal(status.workspace, home);
  assert.equal(status.reported, true);
  assert.equal(status.pluginVersion, JSON.parse(fs.readFileSync('package.json', 'utf8')).version);
  assert.equal(status.serviceVersion, status.pluginVersion);
  assert.equal(fs.statSync(status.credentialFile).mode & 0o777, 0o600);

  // The web side: the launcher key in service.json mints a one-time link.
  const info = JSON.parse(fs.readFileSync(path.join(home, 'service.json'), 'utf8'));
  assert.equal(info.pid, child.pid);
  const ticket = await (await fetch(info.url + '/api/tickets', { method: 'POST', headers: { authorization: 'Bearer ' + info.adminKey }, body: '{}' })).json();
  const cookie = (await fetch(ticket.url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => (await fetch(info.url + route, { method: body ? 'POST' : 'GET',
    headers: { cookie, origin: info.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();

  const host = (await web('/api/hosts')).hosts.find(h => h.name === 'cindy');
  assert.equal(host.level, 'report');
  assert.equal(host.client.title, 'Cindy');
  assert.deepEqual(host.report.supports, { sessionClaim: true, autoClaim: true, query: true, cancel: false });

  const project = await web('/api/projects/create', { path: path.join(dir, '破狼') });
  const turn = {projectId:project.projectId, key:'call-test',role:'chat',reason:'completed',
    targets:[{episode:1,stage:'board'}],usage:{inputTokens:5,cacheReadTokens:4,outputTokens:2}};
  assert.equal((await call('_turn_usage',turn)).structuredContent.recorded,true);
  assert.equal((await call('_turn_usage',turn)).structuredContent.recorded,false);
  const usage = await web(`/api/projects/${project.projectId}/token-usage`);
  assert.equal(usage.turns.total.tokens,11);
  assert.equal(usage.turns.groups[0].stage,'board');
  assert.equal((await web('/api/cindy-runner',{...turn,action:'turn_usage'})).error.code,'FORBIDDEN');
  const task = await web(`/api/projects/${project.projectId}/tasks`, { episode: 1, instructions: '写三镜' });
  const claim = (await call('manage_tasks', { action: 'claim',  projectId: project.projectId })).structuredContent;
  assert.equal(claim.task.id, task.id);
  const done = (await call('complete_task', { projectId: project.projectId, taskId: task.id, leaseToken: claim.leaseToken,
    inputBase: claim.context.inputBase, content: '## S001\n全景。\n', operationId: 'p1' })).structuredContent;
  assert.equal(done.receipt, 'accepted');
  assert.ok(names.includes('approve_version'), '随包 worker 暴露对话采纳接口');
  const adopted = (await call('approve_version', { projectId: project.projectId, type: 'content', versionId: done.revision.id,
    expectedCurrent: null, userConfirmation: '采纳刚交回的第一版分镜', operationId: 'chat-adopt-1' })).structuredContent;
  assert.equal(adopted.state, 'accepted');
  assert.equal(adopted.review.actor, 'agent:cindy');
  const board = (await call('get_content', { kind: 'board',  projectId: project.projectId, episode: 1 })).structuredContent;
  assert.equal(board.accepted.id, done.revision.id);
  assert.equal((await web('/api/hosts')).hosts.find(h => h.name === 'cindy').level, 'delivery');

  const conflict = await call('save_content', { kind: 'board',  projectId: project.projectId, episode: 1, content: 'x', expectedBase: null, operationId: 'p2' });
  assert.equal(conflict.isError, true);
  assert.equal(conflict.structuredContent.error.code, 'CONFLICT');

  // A page-private receipt is bound to the submitted version. Workbench and
  // in-chat review share the same user decision history.
  const cardDraft = async (episode, content, operationId) => call('save_content', { kind: 'board',  projectId: project.projectId, episode, content, expectedBase: null, operationId });
  const submit = async saved => {
    const { id } = saved.structuredContent;
    assert.equal(saved.structuredContent.resultCard, undefined);
    assert.equal(saved._meta?.cardKey, undefined);
    return call('complete_task', { projectId: project.projectId, action: 'submit_for_review', type: 'content', versionId: id });
  };
  const firstSave = await cardDraft(2, '## S001\n她走进画面。', 'review-first');
  const first = await submit(firstSave);
  const other = await submit(await cardDraft(2, '## S002\n门外有人。', 'review-other'));
  const card = first.structuredContent.resultCard;
  const action = (receipt, cardAction, extra = {}) => call('_result_action',
    { projectId: project.projectId, cardKey: receipt._meta.cardKey, cardAction, ...extra });
  assert.equal(card.text, '## S001\n她走进画面。');
  assert.equal(card.state, 'candidate');
  assert.equal(card.versionId, firstSave.structuredContent.id);
  assert.ok(!JSON.stringify(first.structuredContent).includes(first._meta.cardKey));
  const dest = new URL((await fetch(card.workbench.url, { redirect: 'manual' })).headers.get('location'),info.url);
  assert.equal(dest.searchParams.get('version'), card.versionId);
  assert.equal((await action(first,'approve')).structuredContent.card.state, 'accepted');
  assert.equal((await action(other,'approve')).structuredContent.error.code, 'CONFLICT');
  const replacement = await submit(await cardDraft(3, '第三集送审', 'review-return'));
  const returned = (await action(replacement,'reject',{note:'增加停顿'})).structuredContent.card;
  assert.equal(returned.state, 'rejected');
  assert.equal(returned.reviewNote, '增加停顿');
  assert.equal((await action(replacement,'refresh')).structuredContent.card.state, 'rejected');
  assert.equal((await action(first,'approve',{cardKey:first._meta.cardKey+'x'})).isError, true);
  assert.ok((await action(first,'link')).structuredContent.url);

  // Three normal saves stay silent even at the manifest layer, where Cindy chooses whether to mount a card.
  const manifest = JSON.parse(fs.readFileSync(new URL('../plugins/cindy/ghost.json', import.meta.url)));
  assert.deepEqual(Object.entries(manifest.mcpApps.ui.tools).filter(([, entry]) => entry.resourceUri).map(([name]) => name).sort(), ['complete_task']);
  assert.equal(manifest.mcpApps.ui.tools.complete_task.resourceUri, 'ui://openbacklot/result');
  const editProps = manifest.tools.find(t => t.name === 'complete_task').parameters.properties;
  assert.ok(editProps.action.enum.includes('chat_edit'));
  for (const field of ['episode','instruction','sessionId','revision','shot']) assert.ok(editProps[field]);
  const composeProps = manifest.tools.find(t => t.name === 'compose_episode').parameters.properties;
  assert.ok(!composeProps.action.enum.includes('chat_edit'));
  for (const field of ['oral','score','sessionId','revision']) assert.ok(composeProps[field]);
  const { writingGuide } = await import('../packages/production/guides.js');
  const shots = writingGuide('storyboard').example.shots;
  const revisions = [];
  for (let i = 0; i < 3; i++) {
    const saved = await call('save_content', { kind: 'storyboard',  projectId: project.projectId, episode: 4,
      value: { shots: shots.map(shot => ({ ...shot, action: shot.action + '修订' + i })) },
      expectedBase: revisions.at(-1) ?? null, operationId: 'silent-' + i });
    assert.ok(saved.structuredContent.id, JSON.stringify(saved.structuredContent.error));
    assert.equal(saved.structuredContent.resultCard, undefined);
    revisions.push(saved.structuredContent.id);
  }
  const planStep = async () => (await call('get_plan', { projectId: project.projectId })).structuredContent.steps.find(s => s.key === 'storyboard-4');
  assert.equal((await planStep()).status, 'draft');
  const request = { projectId: project.projectId, action: 'submit_for_review', type: 'content', versionId: revisions[1] };
  const blocked = await call('complete_task', request);
  assert.equal(blocked.structuredContent.error.code, 'STORYBOARD_REPAIR_REQUIRED');
  assert.ok(blocked.structuredContent.error.details.errors.some(f => f.seq === 1));
  assert.equal(blocked._meta?.cardKey, undefined);
  const assigned = await web(`/api/projects/${project.projectId}/tasks`, { kind: 'storyboard', episode: 5, instructions: '完成分镜后交回' });
  const lease = (await call('manage_tasks', { action: 'claim',  projectId: project.projectId, taskId: assigned.id })).structuredContent;
  const delivery = { projectId: project.projectId, taskId: assigned.id, leaseToken: lease.leaseToken,
    inputBase: lease.context.inputBase, content: JSON.stringify({ shots }), operationId: 'lease-board' };
  const needsRepair = await call('complete_task', delivery);
  assert.equal(needsRepair.structuredContent.error.code, 'STORYBOARD_REPAIR_REQUIRED');
  const assets = await call('save_content', { kind: 'assets',  projectId: project.projectId, value: writingGuide('assets').example, expectedBase: null, operationId: 'set-assets' });
  await call('approve_version', { projectId: project.projectId, type: 'content', versionId: assets.structuredContent.id, expectedCurrent: null, userConfirmation: '采纳本次设定', operationId: 'approve-assets' });
  const repaired = await call('complete_task', delivery);
  assert.equal(repaired.structuredContent.receipt, 'accepted');
  const review = await call('complete_task', request);
  assert.ok(review.structuredContent.resultCard, JSON.stringify(review.structuredContent.error));
  assert.equal(review.structuredContent.resultCard.versionId, revisions[1]);
  assert.deepEqual((await planStep()).review, { id: revisions[1], submitted: true });
  assert.ok(review._meta.cardKey);
  const savedVersions = (await call('get_content', { kind: 'storyboard',  projectId: project.projectId, episode: 4 })).structuredContent.revisions;
  assert.deepEqual(new Set(savedVersions.map(r => r.id)), new Set(revisions));
  assert.equal(done.resultCard.versionId, done.revision.id);
  const closed = await submit(firstSave);
  assert.equal(closed.structuredContent.error.code, 'CONFLICT');

  // Settings page path: catalog report as the host, settings saved as the local user.
  const model = { id: 'byok-1/gpt-image-2', providerId: 'byok-1', name: 'GPT Image 2', location: 'cloud' };
  const reported = (await call('_catalog_report', { catalog: { image: [model] } })).structuredContent;
  assert.equal(reported.catalog.image.models[0].id, model.id);
  const saved = (await call('_settings_save', { capability: 'image', value: { method: 'host-model', host: 'cindy', modelId: model.id, providerId: model.providerId } })).structuredContent;
  assert.equal(saved.workspace.image.updatedBy, 'user:web', '设置以本机用户身份保存');
  const loaded = (await call('_settings_load', { projectId: project.projectId })).structuredContent;
  assert.equal(loaded.effective.image.code, 'PRIVACY_BLOCKED', '项目默认严格本地');
  const viaAgent = await call('manage_project', { action: 'routing',  projectId: project.projectId, capability: 'image' });
  assert.equal(viaAgent.structuredContent.code, 'PRIVACY_BLOCKED');

  const image = { projectId: project.projectId, asset: '林夏', use: 'portrait' };
  const firstPrep = (await call('prepare_generation', image)).structuredContent;
  assert.equal(firstPrep.route.code, 'PRIVACY_BLOCKED');
  const options = await call('complete_task', { ...image, action: 'confirm_image' });
  const permission = options.structuredContent.choiceCard.permission;
  const ongoing = options.structuredContent.choiceCard.options.find(o => o.label.includes('后续同类出图'));
  assert.match(ongoing.send, /grant_routing/);
  assert.match(ongoing.send, /"capability":"image","provider":"cindy:byok-1"/);
  assert.doesNotMatch(ongoing.send, /grantEffectiveDefaults|clearManualReview|video|voice/);
  assert.ok(options._meta.consentKey);
  assert.ok(!JSON.stringify(options.structuredContent).includes(options._meta.consentKey));
  const reserve = { ...image, action: 'reserve', operationId: permission.id };
  assert.equal((await call('record_generation', reserve)).structuredContent.error.code, 'PRIVACY_BLOCKED');
  assert.equal((await call('_confirm_image', { projectId: image.projectId, cardKey: permission.id })).isError, true);
  const click = await call('_confirm_image', { projectId: image.projectId, cardKey: options._meta.consentKey });
  assert.equal(click.structuredContent.confirmed, true, JSON.stringify(click.structuredContent));
  const allowed = (await call('prepare_generation', image)).structuredContent;
  assert.equal(allowed.route.ok, true);
  assert.equal(allowed.guidance.args.operationId, permission.id);
  const job = (await call('record_generation', reserve)).structuredContent.generation;
  assert.ok(job?.once);
  assert.equal((await call('record_generation', reserve)).structuredContent.generation.id, job.id);
  assert.equal((await call('record_generation', { ...reserve, operationId: 'different-order' })).structuredContent.error.code, 'PRIVACY_BLOCKED');
  assert.equal((await call('prepare_generation', { ...image, asset: '周衡' })).structuredContent.route.code, 'PRIVACY_BLOCKED');
  assert.equal((await call('manage_project', { action: 'routing',  projectId: image.projectId, capability: 'image' })).structuredContent.code, 'PRIVACY_BLOCKED');
  await call('record_generation', { projectId: image.projectId, generationId: job.id, action: 'release', operationId: 'release-image-test' });
  assert.equal((await call('prepare_generation', image)).structuredContent.permission.confirmed, false);
  assert.equal((await call('_confirm_image', { projectId: image.projectId, cardKey: options._meta.consentKey })).isError, true);

  // Exercise the signed card against the packaged worker's actual HTTP service.
  const editWork = await web('/api/projects/create', { title: '剪辑卡验证', path: path.join(dir, 'chat-edit') });
  const eid = editWork.projectId;
  const editBoard = (await call('save_content', {projectId:eid, kind:'storyboard', episode:1, expectedBase:null,
    operationId:'board-edit', value:{shots:[{id:'s1',seq:1,scene:'客厅',duration:3,characters:['安安'],
      framing:'中景',camera:'固定',action:'安安翻开书。',image_prompt:'客厅读书',video_prompt:'安安翻开书。'}]}})).structuredContent;
  assert.ok(editBoard.id, JSON.stringify(editBoard.error));
  if (editBoard.state !== 'accepted') await web('/api/projects/' + eid + '/revisions/' + editBoard.id + '/approve', {operationId:'edit-board-ok'});
  const proposed = await call('compose_episode', {projectId:eid,episode:1,action:'chat_edit',instruction:'整集自动混音'});
  assert.ok(proposed._meta?.cardKey, JSON.stringify(proposed.structuredContent?.error));
  assert.equal(proposed.structuredContent.editCard.state, 'draft');
  const refreshEdit = await call('_result_action',{projectId:eid,cardAction:'chat_edit',editAction:'refresh',
    revision:proposed.structuredContent.editCard.revision,cardKey:proposed._meta.cardKey});
  assert.equal(refreshEdit.structuredContent.editCard.sessionId, proposed.structuredContent.editCard.sessionId);
  assert.equal((await web('/api/projects/' + eid + '/delivery/1/cut-plan')).cutPlan,null);

  // Revocation is respected; the plugin does not mint a replacement.
  const { openWorkspace } = await import('../apps/service/workspace.js');
  openWorkspace(home).revokeHost('cindy');
  const refused = await call('manage_tasks', { action: 'list', });
  assert.equal(refused.structuredContent.error.code, 'CREDENTIAL_REVOKED');
  assert.equal(openWorkspace(home).hosts().filter(h => h.name === 'cindy' && !h.revoked).length, 0);

  assert.ok(lines.every(l => JSON.parse(l).jsonrpc === '2.0'), 'stdout 只有协议消息');
  child.kill('SIGTERM');
  for (let i = 0; i < 40 && fs.existsSync(path.join(home, 'service.json')); i++) await sleep(50);
  assert.ok(!fs.existsSync(path.join(home, 'service.json')), '停用后清理服务记录');
});

test('已采纳剧本卡预填可编辑指令，点击才发送，刷新保留修改，失败可重试', async () => {
  const { runInNewContext } = await import('node:vm');
  const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  const source = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
  const nodes = new Map();
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', textContent: '', childElementCount: 0 });
    return nodes.get(id);
  };
  let app, fail = true, failDecision = false, conflictOnce = false;
  const decisions = [];
  let live;
  const messages = [];
  class App {
    constructor() { app = this; }
    async connect() {}
    getHostContext() { return {}; }
    async callServerTool({ arguments: args }) {
      if (conflictOnce && args.cardAction === 'approve') {
        conflictOnce = false;
        live = { ...live, state: 'accepted' };
        return { isError: true, content: [{ type: 'text', text: '该版本或当前采纳版已变化，请刷新后核对。' }] };
      }
      if (failDecision) return { isError: true };
      decisions.push(args.cardAction);
      live = { ...live, state: args.cardAction === 'approve' ? 'accepted' : (args.cardAction === 'refresh' ? live.state : 'rejected'), reviewNote: args.note };
      return { _meta: { card: live, cardKey: 'receipt' } };
    }
    async sendMessage(message) {
      if (fail) return { isError: true };
      messages.push(message);
      return {};
    }
  }
  await runInNewContext('(async () => {' + source + '})()', {
    App, clearTimeout, document: { getElementById: element, querySelectorAll: () => [], querySelector: () => element('note'), documentElement: {} }
  });
  const card = { type: 'content', projectTitle: '正经生意人', title: '第 1 集 · 剧本', versionId: 'script-1', state: 'candidate' };
  const show = () => app.ontoolresult({ structuredContent: { resultCard: card } });
  show();
  assert.equal(element('handoff').hidden, true);
  card.state = 'accepted';
  show();
  assert.equal(element('handoff').hidden, false);
  assert.match(element('instruction').value, /《正经生意人》第 1 集/);
  element('instruction').value = '先试拍第 2 镜';
  show();
  assert.equal(element('instruction').value, '先试拍第 2 镜');
  assert.equal(messages.length, 0);
  await element('send').onclick();
  assert.match(element('status').textContent, /未成功/);
  assert.equal(element('send').disabled, false);
  fail = false;
  await element('send').onclick();
  await element('send').onclick();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].content[0].text, '先试拍第 2 镜');
  assert.equal(messages[0].role, 'user');
  assert.equal(element('send').disabled, true);

  for (const [type, kind, title, use] of [
    ['content','outline','大纲'], ['content','assets','设定库'], ['content','storyboard','第 1 集 · 分镜'],
    ['content','episode','第 1 集 · 剧本'], ['content','blocking','场面调度'], ['content','story_state','剧情状态'],
    ['media',null,'定妆照','portrait'], ['media',null,'第 1 镜视频','video'], ['media',null,'成片','final']
  ]) {
    live = { projectId:'p', projectTitle:'正经生意人', type, kind, title, use, state:'candidate', versionId:use || kind };
    app.ontoolresult({ structuredContent:{ resultCard:live } });
    const count = messages.length;
    await Promise.all([element('approve').onclick(), element('approve').onclick()]);
    assert.equal(messages.length, count+1);
    assert.match(messages.at(-1).content[0].text, /已采纳/);
    assert.ok(messages.at(-1).content[0].text.includes('版本 '+live.versionId));
    assert.equal(element('send').disabled, true);
  }
  live = { ...live, state:'candidate', versionId:'another-video' };
  app.ontoolresult({ structuredContent:{resultCard:live} });
  failDecision = true;
  const count = messages.length;
  await element('approve').onclick();
  assert.equal(messages.length,count);
  failDecision = false;
  fail = true;
  element('note').value = '剪短片头两秒';
  await element('reason').onsubmit({preventDefault(){}});
  assert.equal(live.state,'rejected');
  assert.equal(messages.length,count);
  assert.match(element('status').textContent,/已退回/);
  const writes = decisions.length;
  fail = false;
  await element('send').onclick();
  assert.equal(decisions.length,writes);
  assert.match(messages.at(-1).content[0].text,/修改意见：剪短片头两秒/);

  // 已被网页采纳导致卡片点采纳报冲突时：自动刷新并继续触发下一步指令
  live = { projectId: 'p', projectTitle: '正经生意人', type: 'content', kind: 'episode', title: '第 1 集 · 剧本', state: 'candidate', versionId: 'ep-already-ok' };
  app.ontoolresult({ structuredContent: { resultCard: live } });
  conflictOnce = true;
  const beforeSyncCount = messages.length;
  await element('approve').onclick();
  assert.equal(decisions.at(-1), 'refresh');
  assert.equal(messages.length, beforeSyncCount + 1);
  assert.match(messages.at(-1).content[0].text, /ep-already-ok/);
});

test('同类型多版本可合并为单张批量结果卡，支持逐项预览与一次全部采纳/退回', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-batch-'));
  const home = path.join(dir, 'home');
  const child = spawn(process.execPath, ['--no-warnings', worker], {
    env: { PATH: process.env.PATH, HOME: dir, OPENBACKLOT_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(async () => { child.kill('SIGTERM'); await sleep(200); fs.rmSync(dir, { recursive: true, force: true }); });

  const lines = [];
  let buffer = '';
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) { lines.push(buffer.slice(0, at)); buffer = buffer.slice(at + 1); }
  });
  let rpc = 0;
  const ask = async (method, params) => {
    const id = ++rpc;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    for (let i = 0; i < 400; i++) {
      const hit = lines.map(l => JSON.parse(l)).find(m => m.id === id);
      if (hit) return hit;
      await sleep(25);
    }
    throw Error('worker 无回应：' + method);
  };
  const call = async (name, args = {}) => (await ask('tools/call', { name, arguments: args })).result;

  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cindy', version: '0.1.157' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  await call('service_status');
  const info = JSON.parse(fs.readFileSync(path.join(home, 'service.json'), 'utf8'));
  const ticket = await (await fetch(info.url + '/api/tickets', { method: 'POST', headers: { authorization: 'Bearer ' + info.adminKey }, body: '{}' })).json();
  const cookie = (await fetch(ticket.url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => (await fetch(info.url + route, { method: body ? 'POST' : 'GET',
    headers: { cookie, origin: info.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();

  const project = await web('/api/projects/create', { path: path.join(dir, '批量戏') });
  const { writingGuide } = await import('../packages/production/guides.js');
  const assets = await call('save_content', { kind: 'assets',  projectId: project.projectId, value: writingGuide('assets').example, expectedBase: null, operationId: 'batch-assets' });
  await call('approve_version', { projectId: project.projectId, type: 'content', versionId: assets.structuredContent.id, expectedCurrent: null, userConfirmation: '采纳设定', operationId: 'batch-assets-ok' });

  const zlib = await import('node:zlib');
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); crcTable[n] = c >>> 0; }
  const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0); const t = Buffer.from(type, 'ascii'); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0); return Buffer.concat([len, t, data, crc]); };
  const makePng = n => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.from([0,0,0,1,0,0,0,1,8,6,0,0,0])), chunk('IDAT', zlib.deflateSync(Buffer.from([0, n, n * 17, 128, 255]))), chunk('IEND', Buffer.alloc(0))]);

  const charNames = writingGuide('assets').example.filter(a => a.type === 'character').slice(0, 2).map(a => a.name);
  const versionIds = [];
  for (const [idx, name] of charNames.entries()) {
    const b64 = makePng(idx + 1).toString('base64');
    const portrait = await web(`/api/projects/${project.projectId}/media/attach`, {
      asset: name, use: 'portrait', base64: b64, filename: `p-${idx}.png`, operationId: `p-${idx}`
    });
    assert.equal(portrait.media.state, 'accepted');
    const attached = (await call('attach_media', {
      projectId: project.projectId, asset: name, use: 'sheet', base64: makePng(idx + 10).toString('base64'),
      filename: `sheet-${idx}.png`, operationId: `attach-${idx}`
    })).structuredContent;
    assert.ok(attached.media?.id, JSON.stringify(attached));
    versionIds.push(attached.media.id);
  }

  const badMixed = await call('complete_task', { projectId: project.projectId, action: 'submit_for_review', type: 'media', versionId: versionIds[0], versionIds });
  assert.equal(badMixed.isError, true);
  assert.equal(badMixed.structuredContent.error.code, 'INVALID');

  const batchReceipt = await call('complete_task', { projectId: project.projectId, action: 'submit_for_review', type: 'media', versionIds });
  assert.equal(batchReceipt.isError, undefined, JSON.stringify(batchReceipt));
  const batchCard = batchReceipt.structuredContent.resultCard;
  assert.equal(batchCard.title, '多视图（共 2 项）');
  assert.equal(batchCard.items.length, 2);
  assert.equal(batchReceipt.structuredContent.guidance.button.label, '全部采纳（2 项）');
  assert.ok(batchReceipt._meta.cardKey);

  const action = (receipt, cardAction, extra = {}) => call('_result_action',
    { projectId: project.projectId, cardKey: receipt._meta.cardKey, cardAction, ...extra });

  const previewChunk = await action(batchReceipt, 'chunk', { versionId: versionIds[1], offset: 0 });
  assert.ok(Buffer.from(previewChunk.structuredContent.data, 'base64').length > 0);

  const inlinePreview = await action(batchReceipt, 'inline_preview', { versionId: versionIds[1] });
  assert.match(inlinePreview.structuredContent.inlineUrl, /^data:image\/.+;base64,.+/);

  const refreshed = await action(batchReceipt, 'refresh');
  assert.equal(refreshed.structuredContent.card.items.length, 2);

  const approved = await action(batchReceipt, 'approve');
  assert.equal(approved.structuredContent.card.state, 'accepted');
  assert.ok(approved.structuredContent.card.items.every(i => i.state === 'accepted'));

  // Re-submitting and approving again raises CONFLICT without mutating.
  const stale = await action(batchReceipt, 'approve');
  assert.equal(stale.structuredContent.error.code, 'CONFLICT');

  // Content batch card supports per-item detail fetch, single-item approve, and approving remaining items.
  const outlineSaved = await call('save_content', { kind: 'outline', 
    projectId: project.projectId, value: writingGuide('outline').example, expectedBase: null, operationId: 'batch-outline'
  });
  const epSaved = await call('save_content', { kind: 'episode', 
    projectId: project.projectId, episode: 1, text: '第一场\n林晚走进车厢。', expectedBase: null, operationId: 'batch-ep1'
  });
  assert.ok(outlineSaved.structuredContent.id, JSON.stringify(outlineSaved));
  assert.ok(epSaved.structuredContent.id, JSON.stringify(epSaved));
  const contentIds = [outlineSaved.structuredContent.id, epSaved.structuredContent.id];
  const contentBatch = await call('complete_task', { projectId: project.projectId, action: 'submit_for_review', type: 'content', versionIds: contentIds });
  assert.equal(contentBatch.isError, undefined, JSON.stringify(contentBatch));
  const outlineDetail = await action(contentBatch, 'refresh', { versionId: contentIds[0] });
  assert.equal(outlineDetail.structuredContent.itemCard.versionId, contentIds[0]);
  assert.match(outlineDetail.structuredContent.itemCard.text, /logline/);
  const partialApprove = await action(contentBatch, 'approve', { versionId: contentIds[0] });
  assert.equal(partialApprove.structuredContent.card.state, 'candidate');
  assert.equal(partialApprove.structuredContent.card.items[0].state, 'accepted');
  assert.equal(partialApprove.structuredContent.card.items[1].state, 'candidate');
  const finishRest = await action({ _meta: partialApprove.structuredContent }, 'approve');
  assert.equal(finishRest.structuredContent.card.state, 'accepted');
  assert.ok(finishRest.structuredContent.card.items.every(i => i.state === 'accepted'));

  // Batch UI test in result.html
  const { runInNewContext } = await import('node:vm');
  const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  const source = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
  const nodes = new Map();
  const makeNode = (tag = 'div', text = '', className = '') => ({
    tagName: tag, textContent: text, className, children: [],
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = kids; }
  });
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { ...makeNode(id), value: '', childElementCount: 0 });
    return nodes.get(id);
  };
  let app, liveBatch;
  const sent = [];
  class App {
    constructor() { app = this; }
    async connect() {}
    getHostContext() { return {}; }
    async callServerTool({ arguments: args }) {
      liveBatch = { ...liveBatch, state: args.cardAction === 'approve' ? 'accepted' : 'rejected',
        items: liveBatch.items.map(i => ({ ...i, state: args.cardAction === 'approve' ? 'accepted' : 'rejected' })) };
      return { _meta: { card: liveBatch, cardKey: 'receipt-batch' } };
    }
    async sendMessage(m) { sent.push(m); return {}; }
  }
  await runInNewContext('(async () => {' + source + '})()', {
    App, clearTimeout, document: {
      createElement: tag => makeNode(tag), getElementById: element,
      querySelectorAll: () => [], querySelector: () => element('note'), documentElement: {}
    }
  });
  liveBatch = structuredClone(batchCard);
  app.ontoolresult({ structuredContent: { resultCard: liveBatch }, _meta: { cardKey: 'k1' } });
  assert.equal(element('approve').textContent, '全部采纳并让 Agent 继续（2 项）');
  assert.equal(element('approve').hidden, false);
  assert.equal(element('preview').hidden, true);
  await element('approve').onclick();
  assert.equal(liveBatch.state, 'accepted');
  assert.match(sent.at(-1).content[0].text, /已采纳/);
});

test('结果卡 UI 支持折叠指令切换、快捷退回标签、结构化回执与内联视频播放', async () => {
  const { runInNewContext } = await import('node:vm');
  const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  const source = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
  const nodes = new Map();
  const makeNode = (tag = 'div', text = '', className = '') => ({
    tagName: tag, textContent: text, className, value: '', dataset: {}, children: [],
    setAttribute(k, v) { this['attr_' + k] = v; },
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = kids; }
  });
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { ...makeNode(id), childElementCount: 0 });
    return nodes.get(id);
  };
  let app;
  class App {
    constructor() { app = this; }
    async connect() {}
    getHostContext() { return {}; }
    async callServerTool() {
      return {
        content: [{ type: 'resource_link', _meta: { 'cindy/file': { url: 'library:reviews/demo.mp4' } } }],
        _meta: { cardKey: 'k2' }
      };
    }
    async sendMessage() { return {}; }
  }
  await runInNewContext('(async () => {' + source + '})()', {
    App, clearTimeout, document: {
      createElement: tag => makeNode(tag), getElementById: element,
      querySelectorAll: () => [], querySelector: () => element('note'), documentElement: {}
    }
  });

  app.ontoolresult({
    structuredContent: {
      review: { outcome: 'fail', reasons: ['第 2 秒人物遮挡'] },
      resultCard: {
        projectId: 'p1', projectTitle: '末班车', type: 'media', use: 'video',
        title: '第 1 集 · 镜头 1 · 视频', state: 'candidate', versionId: 'v1',
        file: { kind: 'video', name: 'shot1.mp4', mime: 'video/mp4', size: 100, digest: '0'.repeat(64) }
      }
    },
    _meta: { cardKey: 'k2' }
  });
  assert.equal(element('receipt').dataset.tone, 'bad');
  assert.equal(element('version').dataset.tone, 'warn');
  assert.ok(element('quickReasons').children.length >= 3);
  element('quickReasons').children[0].onclick();
  assert.ok(element('note').value.length > 0);

  await element('preview').onclick();
  const videoNode = element('player').children[0];
  assert.equal(videoNode.tagName, 'video');
  assert.equal(videoNode.playsInline, true);

  app.ontoolresult({
    structuredContent: {
      resultCard: {
        projectId: 'p1', projectTitle: '末班车', type: 'content', kind: 'storyboard',
        title: '第 1 集 · 分镜', state: 'accepted', versionId: 'sb1'
      }
    },
    _meta: { cardKey: 'k3' }
  });
  assert.equal(element('instructionWrap').hidden, true);
  element('toggleInstruction').onclick();
  assert.equal(element('instructionWrap').hidden, false);

  app.ontoolresult({
    structuredContent: {
      projectId: 'p1',
      choiceCard: {
        title: '确认出图', message: '将发送提示词', reason: '外部模型确认',
        options: [{ consent: true, label: '仅允许本次出图', send: 'go' }, { label: '使用本地图片', send: 'local' }]
      }
    },
    _meta: { consentKey: 'c1' }
  });
  assert.equal(element('actions').children[0].className, 'primary-btn');
  assert.equal(element('actions').children[1].className, '');
});

test('插件预览写入 Cindy library 的路径分段不超过 64 字符且批量卡片支持内联错误提示', async () => {
  const { runInNewContext } = await import('node:vm');
  const mainSrc = fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8');
  const digest = 'a'.repeat(64);
  const libraryCalls = [];
  const toolResults = [];
  let hostHandler = null, nextSeq = 1;
  class MockBroadcastChannel {
    postMessage() {}
  }
  await runInNewContext(mainSrc, {
    BroadcastChannel: MockBroadcastChannel,
    console,
    cindy: {
      node: {
        async request({ params }) {
          if (params.arguments.cardAction === 'chunk') {
            return params.arguments.offset === 0
              ? { ok: true, result: { structuredContent: { next: 4, data: 'AQIDBA==' } } }
              : { ok: true, result: { structuredContent: { next: 6, data: 'BQY=' } } };
          }
          return {
            ok: true,
            result: {
              structuredContent: {
                card: {
                  title: '林晚 · 定妆照',
                  file: { kind: 'image', name: '定妆-v001.PNG', mime: 'image/png', size: 6, digest }
                }
              }
            }
          };
        }
      },
      async library(req) {
        libraryCalls.push(req);
        if (req.op === 'stat') return { ok: false };
        if (req.op === 'writeBegin') { nextSeq = 1; return { ok: true, streamId: 's1' }; }
        if (req.op === 'writeChunk') {
          if (req.seq !== nextSeq) return { ok: false, message: `seq 必须从 1 起连续(期望 ${nextSeq})` };
          nextSeq++;
        }
        return { ok: true };
      },
      async send(msg) { toolResults.push(msg); },
      onHostMessage(fn) { if (!hostHandler) hostHandler = fn; }
    }
  });
  await hostHandler({
    type: 'tool-call',
    callId: 'call-preview-1',
    tool: 'open_workbench',
    args: { projectId: 'p1', cardAction: 'preview', cardKey: 'k1', versionId: 'v1' }
  });
  assert.equal(toolResults.length, 1);
  assert.equal(toolResults[0].ok, true);
  assert.deepEqual(libraryCalls.filter(c => c.op === 'writeChunk').map(c => c.seq), [1, 2]);
  const statCall = libraryCalls.find(c => c.op === 'stat');
  const beginCall = libraryCalls.find(c => c.op === 'writeBegin');
  assert.ok(statCall && beginCall);
  assert.equal(statCall.path, beginCall.path);
  for (const seg of statCall.path.split('/')) {
    assert.match(seg, /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,63}$/);
  }
  assert.equal(beginCall.sha256, digest);
  assert.equal(toolResults[0].result.content[1].uri, 'library:' + statCall.path);

  const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  const source = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
  const nodes = new Map();
  const makeNode = (tag = 'div', text = '', className = '') => ({
    tagName: tag, textContent: text, className, value: '', dataset: {}, children: [],
    setAttribute(k, v) { this['attr_' + k] = v; },
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = kids; }
  });
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { ...makeNode(id), childElementCount: 0 });
    return nodes.get(id);
  };
  let app, failNext = true;
  class App {
    constructor() { app = this; }
    async connect() {}
    getHostContext() { return {}; }
    async callServerTool() {
      if (failNext) {
        failNext = false;
        return { isError: true, content: [{ type: 'text', text: '测试预览失败' }] };
      }
      return {
        content: [{ type: 'resource_link', _meta: { 'cindy/file': { url: 'library:' + statCall.path } } }],
        _meta: { cardKey: 'k-batch' }
      };
    }
    async sendMessage() { return {}; }
  }
  await runInNewContext('(async () => {' + source + '})()', {
    App, clearTimeout, document: {
      createElement: tag => makeNode(tag), getElementById: element,
      querySelectorAll: () => [], querySelector: () => element('note'), documentElement: {}
    }
  });
  app.ontoolresult({
    structuredContent: {
      resultCard: {
        projectId: 'p1', projectTitle: '末班车', type: 'batch', title: '素材（共 2 项）',
        state: 'candidate', cardKey: 'k-batch',
        items: [
          {
            versionId: 'v1', title: '林晚 · 定妆照', number: 1, state: 'candidate',
            file: { kind: 'image', name: '定妆-v001.png', mime: 'image/png', size: 4, digest }
          },
          {
            versionId: 'v2', title: '林晚 · 声音样本', number: 1, state: 'candidate',
            file: { kind: 'audio', name: '声音-v001.wav', mime: 'audio/wav', size: 4, digest }
          }
        ]
      }
    },
    _meta: { cardKey: 'k-batch' }
  });
  const listEl = element('body').children[0];
  const slot = listEl.children[0].children.find(c => c.className === 'batch-preview');
  const btn = slot.children[0];
  const errEl = slot.children[1];
  await btn.onclick();
  assert.equal(btn.textContent, '预览素材');
  assert.equal(errEl.hidden, false);
  assert.equal(errEl.textContent, '测试预览失败');

  await btn.onclick();
  assert.equal(btn.hidden, true);
  assert.equal(slot.children[0].tagName, 'img');
  assert.equal(slot.children[0].controls, undefined);
  assert.equal(slot.children[0].src, 'library:' + statCall.path);
});

test('文稿批量结果卡可点击展开正文并支持单项采纳或退回', async () => {
  const { runInNewContext } = await import('node:vm');
  const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  const source = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
  const nodes = new Map();
  const makeNode = (tag = 'div', text = '', className = '') => ({
    tagName: tag, textContent: text, className, value: '', dataset: {}, children: [],
    setAttribute(k, v) { this['attr_' + k] = v; },
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = kids; }
  });
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { ...makeNode(id), childElementCount: 0 });
    return nodes.get(id);
  };
  const calls = [];
  let app, cardState = {
    projectId: 'p1', projectTitle: '末班车', type: 'content', title: '文稿（共 2 项）',
    state: 'candidate',
    items: [
      { versionId: 'rev-1', title: '大纲', kind: 'outline', state: 'candidate' },
      { versionId: 'rev-2', title: '第 1 集 · 剧本', kind: 'episode', episode: 1, state: 'candidate' }
    ]
  };
  class App {
    constructor() { app = this; }
    async connect() {}
    getHostContext() { return {}; }
    async callServerTool({ arguments: args }) {
      calls.push(args);
      if (args.cardAction === 'preview') {
        return {
          _meta: {
            card: cardState,
            itemCard: {
              versionId: args.versionId, type: 'content', kind: 'outline', title: '大纲', state: 'candidate',
              text: JSON.stringify({ logline: '末班电车上的时空迷局。' })
            },
            cardKey: 'k-text-batch'
          }
        };
      }
      if (args.cardAction === 'approve' && args.versionId === 'rev-1') {
        cardState = {
          ...cardState,
          items: [
            { versionId: 'rev-1', title: '大纲', kind: 'outline', state: 'accepted' },
            { versionId: 'rev-2', title: '第 1 集 · 剧本', kind: 'episode', episode: 1, state: 'candidate' }
          ]
        };
        return {
          _meta: {
            card: cardState,
            itemCard: { versionId: 'rev-1', type: 'content', kind: 'outline', title: '大纲', state: 'accepted' },
            cardKey: 'k-text-batch-2'
          }
        };
      }
      throw Error('unexpected action: ' + JSON.stringify(args));
    }
    async sendMessage() { return {}; }
  }
  await runInNewContext('(async () => {' + source + '})()', {
    App, clearTimeout, document: {
      createElement: tag => makeNode(tag), getElementById: element,
      querySelectorAll: () => [], querySelector: () => element('note'), documentElement: {}
    }
  });
  app.ontoolresult({ structuredContent: { resultCard: cardState }, _meta: { cardKey: 'k-text-batch' } });
  const listEl = element('body').children[0];
  const row0 = listEl.children[0];
  const head0 = row0.children[0];
  const meta0 = head0.children[1];
  const toggleBtn = meta0.children.find(c => c.className === 'batch-toggle');
  assert.ok(toggleBtn);
  assert.equal(toggleBtn.textContent, '查看内容 ▾');

  // Tapping row header expands detail and fetches version detail
  await head0.onclick({});
  const detail0 = row0.children.find(c => c.className === 'batch-detail');
  assert.equal(detail0.hidden, false);
  assert.equal(calls.at(-1).cardAction, 'preview');
  assert.equal(calls.at(-1).versionId, 'rev-1');
  const detailBody = detail0.children[0];
  assert.equal(detailBody.children[0].children[0].textContent, '故事梗概');
  assert.equal(detailBody.children[0].children[1].textContent, '末班电车上的时空迷局。');

  // Tapping per-item approve updates card to remaining 1 item
  const itemActions = detail0.children[3];
  const bar = itemActions.children[0];
  const approveItemBtn = bar.children.find(c => c.className === 'btn-item-approve');
  await approveItemBtn.onclick();
  assert.equal(calls.at(-1).cardAction, 'approve');
  assert.equal(calls.at(-1).versionId, 'rev-1');
  assert.equal(element('approve').textContent, '采纳剩余 1 项并让 Agent 继续');
  const refreshedRow0 = element('body').children[0].children[0];
  assert.equal(refreshedRow0.children[0].children[1].children[0].textContent, '已采纳');
});

test('长文稿单卡默认折叠正文，且 main.js 向模型只传精简回执', async () => {
  const { runInNewContext } = await import('node:vm');
  const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  const source = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
  const nodes = new Map();
  const makeNode = (tag = 'div', text = '', className = '') => ({
    tagName: tag, textContent: text, className, value: '', dataset: {}, children: [],
    setAttribute(k, v) { this['attr_' + k] = v; },
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = kids; }
  });
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { ...makeNode(id), childElementCount: 0 });
    return nodes.get(id);
  };
  let app;
  class App {
    constructor() { app = this; }
    async connect() {}
    getHostContext() { return {}; }
    async callServerTool() { return { _meta: { cardKey: 'k' } }; }
    async sendMessage() { return {}; }
  }
  await runInNewContext('(async () => {' + source + '})()', {
    App, clearTimeout, document: {
      createElement: tag => makeNode(tag), getElementById: element,
      querySelectorAll: () => [], querySelector: () => element('note'), documentElement: {}
    }
  });

  app.ontoolresult({
    structuredContent: {
      resultCard: {
        projectId: 'p1', projectTitle: '末班车', type: 'content', kind: 'episode',
        title: '第 1 集 · 剧本', state: 'candidate', versionId: 'ep-long',
        text: '第一场 夜 村口\n'.repeat(30)
      }
    },
    _meta: { cardKey: 'k-long' }
  });
  assert.equal(element('body').dataset.compact, 'true');
  assert.equal(element('toggleBody').hidden, false);
  assert.equal(element('toggleBody').textContent, '展开全文 ▾');
  element('toggleBody').onclick();
  assert.equal(element('body').dataset.compact, '');
  assert.equal(element('toggleBody').textContent, '收起正文 ▴');

  app.ontoolresult({
    structuredContent: {
      resultCard: {
        projectId: 'p1', projectTitle: '末班车', type: 'content', kind: 'episode',
        title: '第 1 集 · 剧本', state: 'candidate', versionId: 'ep-short',
        text: '短正文内容'
      }
    },
    _meta: { cardKey: 'k-short' }
  });
  assert.equal(element('body').dataset.compact, '');
  assert.equal(element('toggleBody').hidden, true);

  const mainSrc = fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8');
  const sent = [];
  let handler = null;
  let liveState = 'candidate';
  await runInNewContext(mainSrc, {
    BroadcastChannel: class { postMessage() {} },
    console,
    cindy: {
      node: {
        async request({ params }) {
          if (params.name === '_result_action') {
            if (params.arguments.cardAction === 'approve') liveState = 'accepted';
            return {
              ok: true,
              result: {
                structuredContent: {
                  card: { projectId: 'p1', type: 'content', versionId: 'ep-long', title: '第 1 集 · 剧本', state: liveState },
                  cardKey: 'card-1-next'
                }
              }
            };
          }
          if (params.arguments.action === 'confirm_plan') {
            return {
              ok: true,
              result: {
                _meta: { consentKey: 'ck-1' },
                structuredContent: {
                  projectId: 'p1',
                  choiceCard: { title: '启动托管', message: '第 1-8 镜', options: [{ label: '确认', send: 'go' }] },
                  guidance: { owner: 'user', message: '请点选' }
                }
              }
            };
          }
          return {
            ok: true,
            result: {
              _meta: { cardKey: 'card-1' },
              structuredContent: {
                projectId: 'p1',
                resultCard: {
                  projectId: 'p1', title: '第 1 集 · 剧本', state: 'candidate', versionId: 'ep-long',
                  text: '超长正文内容'.repeat(200),
                  workbench: { url: 'http://127.0.0.1:9999/#/open' }
                },
                guidance: { owner: 'user', message: '卡片已渲染' }
              }
            }
          };
        }
      },
      async send(msg) { sent.push(msg); },
      onHostMessage(fn) { if (!handler) handler = fn; }
    }
  });
  await handler({ type: 'tool-call', callId: 'c1', tool: 'complete_task', args: { projectId: 'p1', action: 'submit_for_review' } });
  const rText = JSON.parse(sent[0].result.content[0].text);
  assert.equal(rText.cardShown, true);
  assert.ok(rText.replyRule);
  assert.equal(sent[0].result.content[0].text.includes('超长正文内容'), false);
  assert.equal(sent[0].result.structuredContent, undefined);
  assert.ok(sent[0].result._meta.cardPayload.resultCard.text.includes('超长正文内容'));

  // A second card in the same turn / while Card 1 is still awaiting review is blocked (no double card popup).
  await handler({ type: 'tool-call', callId: 'c2-blocked', tool: 'complete_task', args: { projectId: 'p1', action: 'confirm_plan' } });
  assert.equal(sent[1].ok, false);
  assert.equal(sent[1].errorCode, 'CARD_QUEUE_ACTIVE');

  // Once the user approves Card 1, Card 2 is allowed to pop cleanly one by one.
  await handler({ type: 'tool-call', callId: 'c1-approve', tool: 'open_workbench', args: { projectId: 'p1', cardAction: 'approve', cardKey: 'card-1' } });
  await handler({ type: 'tool-call', callId: 'c2', tool: 'complete_task', args: { projectId: 'p1', action: 'confirm_plan' } });
  const cText = JSON.parse(sent[3].result.content[0].text);
  assert.equal(cText.cardShown, true);
  assert.ok(cText.replyRule);
  assert.equal(cText.options, undefined);
  const choiceId = sent[3].result._meta?.choiceId;
  assert.ok(choiceId);

  // While the choiceCard is unacted, another card is blocked; after ack_choice, it unblocks.
  await handler({ type: 'tool-call', callId: 'c3-blocked', tool: 'complete_task', args: { projectId: 'p1', action: 'submit_for_review' } });
  assert.equal(sent[4].ok, false);
  assert.equal(sent[4].errorCode, 'CARD_QUEUE_ACTIVE');
  await handler({ type: 'tool-call', callId: 'c2-ack', tool: 'open_workbench', args: { projectId: 'p1', cardAction: 'ack_choice', choiceId } });
  liveState = 'candidate';
  await handler({ type: 'tool-call', callId: 'c3-ok', tool: 'complete_task', args: { projectId: 'p1', action: 'submit_for_review' } });
  assert.equal(sent[6].ok, true);
  assert.equal(JSON.parse(sent[6].result.content[0].text).cardShown, true);
});

test('跨类型多候选（文稿 + 素材）可合并为单张结果卡，且刷新后不被旧工具快照回退', async t => {
  const { runInNewContext } = await import('node:vm');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-mixed-'));
  const home = path.join(dir, 'home');
  const workDir = path.join(dir, 'mixed-work');
  const child = spawn(process.execPath, ['--no-warnings', worker], {
    env: { PATH: process.env.PATH, HOME: dir, OPENBACKLOT_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(async () => { child.kill('SIGTERM'); await sleep(200); fs.rmSync(dir, { recursive: true, force: true }); });

  const lines = [];
  let buffer = '';
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) { lines.push(buffer.slice(0, at)); buffer = buffer.slice(at + 1); }
  });
  let rpc = 0;
  const ask = async (method, params) => {
    const id = ++rpc;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    for (let i = 0; i < 400; i++) {
      const hit = lines.map(l => JSON.parse(l)).find(m => m.id === id);
      if (hit) return hit;
      await sleep(25);
    }
    throw Error('worker 无回应：' + method);
  };
  const call = async (name, args = {}) => (await ask('tools/call', { name, arguments: args })).result;

  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cindy', version: '0.1.157' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  await call('service_status');
  const project = (await call('manage_project', { action: 'create',  path: workDir, title: '混批作品' })).structuredContent;
  const zlib = await import('node:zlib');
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); crcTable[n] = c >>> 0; }
  const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0); const t = Buffer.from(type, 'ascii'); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0); return Buffer.concat([len, t, data, crc]); };
  const makePng = n => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.from([0,0,0,1,0,0,0,1,8,6,0,0,0])), chunk('IDAT', zlib.deflateSync(Buffer.from([0, n, n * 17, 128, 255]))), chunk('IEND', Buffer.alloc(0))]);

  const { writingGuide } = await import('../packages/production/guides.js');
  const outlineSaved = (await call('save_content', { kind: 'outline', 
    projectId: project.projectId, value: writingGuide('outline').example, expectedBase: null, operationId: 'mixed-outline'
  })).structuredContent;
  assert.ok(outlineSaved.id);
  const assetsVal = writingGuide('assets').example;
  const charName = assetsVal.find(a => a.type === 'character').name;
  const assetsSaved = (await call('save_content', { kind: 'assets', 
    projectId: project.projectId, value: assetsVal, expectedBase: null, operationId: 'mixed-assets'
  })).structuredContent;
  const portrait = (await call('attach_media', {
    projectId: project.projectId, asset: charName, use: 'portrait',
    assetsRevisionId: assetsSaved.id, base64: makePng(21).toString('base64'),
    filename: 'char.png', operationId: 'mixed-portrait'
  })).structuredContent;
  assert.ok(portrait.media?.id);

  // Merge content + media into ONE card via items
  const mixedReceipt = await call('complete_task', {
    projectId: project.projectId,
    action: 'submit_for_review',
    items: [
      { type: 'content', versionId: outlineSaved.id },
      { type: 'media', versionId: portrait.media.id }
    ]
  });
  const mixedCard = mixedReceipt.structuredContent.resultCard;
  assert.equal(mixedCard.type, 'mixed');
  assert.equal(mixedCard.title, '待审交付（共 2 项）');
  assert.equal(mixedCard.items.length, 2);

  // Approve single content item via _result_action, refresh, then approve remaining media item
  const p1 = await call('_result_action', {
    projectId: project.projectId, cardKey: mixedReceipt._meta.cardKey,
    cardAction: 'approve', versionId: outlineSaved.id
  });
  assert.equal(p1.structuredContent.card.state, 'candidate');
  assert.equal(p1.structuredContent.card.items[0].state, 'accepted');
  assert.equal(p1.structuredContent.card.items[1].state, 'candidate');

  const p2 = await call('_result_action', {
    projectId: project.projectId, cardKey: p1.structuredContent.cardKey,
    cardAction: 'approve'
  });
  assert.equal(p2.structuredContent.card.state, 'accepted');
  assert.ok(p2.structuredContent.card.items.every(i => i.state === 'accepted'));

  // result.html refresh state persists even if host re-fires stale ontoolresult snapshot, and choice->result restores #refresh
  const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  const source = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
  const nodes = new Map();
  const makeNode = (tag = 'div', text = '', className = '') => ({
    tagName: tag, textContent: text, className, value: '', dataset: {}, children: [],
    setAttribute(k, v) { this['attr_' + k] = v; },
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = kids; }
  });
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { ...makeNode(id), childElementCount: 0 });
    return nodes.get(id);
  };
  let app, serverCard = {
    projectId: 'p1', projectTitle: '末班车', type: 'content', kind: 'episode',
    title: '第 1 集 · 剧本', state: 'candidate', versionId: 'ep-1', text: '旧正文'
  };
  class App {
    constructor() { app = this; }
    async connect() {}
    getHostContext() { return {}; }
    async callServerTool({ arguments: args }) {
      if (args.cardAction === 'refresh') {
        return { _meta: { card: serverCard, cardKey: 'live-key-' + serverCard.state } };
      }
      throw Error('unexpected: ' + args.cardAction);
    }
    async sendMessage() { return {}; }
  }
  await runInNewContext('(async () => {' + source + '})()', {
    App, clearTimeout, document: {
      createElement: tag => makeNode(tag), getElementById: element,
      querySelectorAll: () => [], querySelector: () => element('note'), documentElement: {}
    }
  });
  const frozenSnapshot = structuredClone(serverCard);
  app.ontoolresult({ structuredContent: { resultCard: frozenSnapshot }, _meta: { cardKey: 'frozen-key-1' } });
  assert.equal(element('version').textContent, '待审核');

  // Server moves to accepted, user clicks refresh
  serverCard = { ...serverCard, state: 'accepted', text: '新正文' };
  await element('refresh').onclick();
  assert.equal(element('version').textContent, '已采纳');
  assert.match(element('status').textContent, /已刷新/);

  // Choice card replaces #actions temporarily, switching back restores review buttons
  app.ontoolresult({ structuredContent: { projectId: 'p1', choiceCard: { title: '选择', message: 'msg', options: [{ label: '确认', send: 'go' }] } } });
  assert.equal(element('actions').children.length, 1);

  // Host re-fires frozen snapshot with same source cardKey -> must NOT revert back to '待审核'!
  app.ontoolresult({ structuredContent: { resultCard: frozenSnapshot }, _meta: { cardKey: 'frozen-key-1' } });
  assert.equal(element('version').textContent, '已采纳');
  assert.equal(element('approve').hidden, true);
  assert.equal(element('handoff').hidden, false);
  assert.ok(element('actions').children.includes(element('refresh')));
});

test('手机端/远程客户端预览走 inline_preview 返回 data URL，不触碰 cindy.library 或 resource_link', async () => {
  const { runInNewContext } = await import('node:vm');
  const mainSrc = fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8');
  const toolResults = [];
  let libraryCalled = false;
  let handler = null;
  class MockBroadcastChannel { postMessage() {} }
  await runInNewContext(mainSrc, {
    BroadcastChannel: MockBroadcastChannel,
    console,
    cindy: {
      node: {
        async request({ params }) {
          assert.equal(params.name, '_result_action');
          assert.equal(params.arguments.cardAction, 'inline_preview');
          return {
            ok: true,
            result: {
              structuredContent: {
                card: { projectId: 'p1', title: '定妆照（共 4 项）', state: 'candidate' },
                inlineUrl: 'data:image/jpeg;base64,/9j/4AAQ',
                cardKey: 'k-inline'
              }
            }
          };
        }
      },
      async library() { libraryCalled = true; throw Error('should not call library for inline_preview'); },
      async send(msg) { toolResults.push(msg); },
      onHostMessage(fn) { if (!handler) handler = fn; }
    }
  });
  await handler({
    type: 'tool-call',
    callId: 'c-inline-1',
    tool: 'open_workbench',
    args: { projectId: 'p1', cardAction: 'inline_preview', cardKey: 'k1', versionId: 'v1' }
  });
  assert.equal(libraryCalled, false);
  assert.equal(toolResults[0].ok, true);
  assert.equal(toolResults[0].result.content.some(c => c.type === 'resource_link'), false);
  assert.equal(toolResults[0].result._meta.inlineUrl, 'data:image/jpeg;base64,/9j/4AAQ');

  const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  const source = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
  const nodes = new Map();
  const makeNode = (tag = 'div', text = '', className = '') => ({
    tagName: tag, textContent: text, className, value: '', dataset: {}, children: [],
    setAttribute(k, v) { this['attr_' + k] = v; },
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = kids; }
  });
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { ...makeNode(id), childElementCount: 0 });
    return nodes.get(id);
  };
  let app, seenAction;
  class App {
    constructor() { app = this; }
    async connect() {}
    getHostContext() { return { platform: 'mobile', availableDisplayModes: ['inline'] }; }
    getHostCapabilities() { return { openLinks: {} }; }
    async callServerTool({ arguments: args }) {
      seenAction = args.cardAction;
      return {
        content: [{ type: 'text', text: '定妆照（共 4 项）' }],
        _meta: { inlineUrl: 'data:image/jpeg;base64,/9j/4AAQ', cardKey: 'k-inline' }
      };
    }
    async sendMessage() { return {}; }
  }
  await runInNewContext('(async () => {' + source + '})()', {
    App, clearTimeout, document: {
      createElement: tag => makeNode(tag), getElementById: element,
      querySelectorAll: () => [], querySelector: () => element('note'), documentElement: {}
    }
  });
  app.ontoolresult({
    structuredContent: {
      resultCard: {
        projectId: 'p1', projectTitle: '红色糖纸', type: 'media', title: '定妆照（共 4 项）',
        state: 'candidate',
        items: [
          { versionId: 'v1', title: '沈知意 · 定妆照', number: 1, state: 'candidate', file: { kind: 'image', name: 'a.png', mime: 'image/png', size: 100, digest: 'b'.repeat(64) } },
          { versionId: 'v2', title: '裴述 · 定妆照', number: 1, state: 'candidate', file: { kind: 'image', name: 'b.png', mime: 'image/png', size: 100, digest: 'c'.repeat(64) } }
        ]
      }
    },
    _meta: { cardKey: 'k-inline' }
  });
  const slot = element('body').children[0].children[0].children.find(c => c.className === 'batch-preview');
  await slot.children[0].onclick();
  assert.equal(seenAction, 'inline_preview');
  assert.equal(slot.children[0].tagName, 'img');
  assert.equal(slot.children[0].src, 'data:image/jpeg;base64,/9j/4AAQ');
});

test('部分退回或外部驳回后点继续采纳不报错，自动刷新卡片状态并携带退回意见', async () => {
  const { runInNewContext } = await import('node:vm');
  const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  const source = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
  const nodes = new Map();
  const makeNode = (tag = 'div', text = '', className = '') => ({
    tagName: tag, textContent: text, className, value: '', dataset: {}, children: [],
    setAttribute(k, v) { this['attr_' + k] = v; },
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = kids; }
  });
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { ...makeNode(id), childElementCount: 0 });
    return nodes.get(id);
  };
  let app, liveCard = {
    projectId: 'p1', projectTitle: '红色糖纸', type: 'media', use: 'portrait', title: '定妆照（共 2 项）',
    state: 'candidate',
    items: [
      { versionId: 'v1', title: '沈知意 · 定妆照', number: 1, state: 'candidate', file: { kind: 'image', name: 'a.png', mime: 'image/png', size: 100, digest: 'a'.repeat(64) } },
      { versionId: 'v2', title: '裴述 · 定妆照', number: 1, state: 'candidate', file: { kind: 'image', name: 'b.png', mime: 'image/png', size: 100, digest: 'b'.repeat(64) } }
    ]
  };
  const sent = [];
  let conflictExternally = false;
  class App {
    constructor() { app = this; }
    async connect() {}
    getHostContext() { return {}; }
    async callServerTool({ arguments: args }) {
      if (args.cardAction === 'reject' && args.versionId === 'v1') {
        liveCard = {
          ...liveCard,
          items: [
            { versionId: 'v1', title: '沈知意 · 定妆照', number: 1, state: 'rejected', reviewNote: args.note },
            { versionId: 'v2', title: '裴述 · 定妆照', number: 1, state: 'candidate' }
          ]
        };
        return { _meta: { card: liveCard, cardKey: 'k-mix-1' } };
      }
      if (args.cardAction === 'approve' && !args.versionId) {
        if (conflictExternally) {
          return { isError: true, content: [{ type: 'text', text: '没有待审核的条目，请刷新核对' }] };
        }
        // Simulates backend resultBatchCard returning state='rejected' because items[0] is rejected.
        liveCard = {
          ...liveCard,
          state: 'rejected',
          items: [
            liveCard.items[0],
            { versionId: 'v2', title: '裴述 · 定妆照', number: 1, state: 'accepted' }
          ]
        };
        return { _meta: { card: liveCard, cardKey: 'k-mix-2' } };
      }
      if (args.cardAction === 'refresh') {
        return { _meta: { card: liveCard, cardKey: 'k-mix-refresh' } };
      }
      throw Error('unexpected: ' + JSON.stringify(args));
    }
    async sendMessage(m) { sent.push(m); return {}; }
  }
  await runInNewContext('(async () => {' + source + '})()', {
    App, clearTimeout, document: {
      createElement: tag => makeNode(tag), getElementById: element,
      querySelectorAll: () => [], querySelector: () => element('note'), documentElement: {}
    }
  });
  app.ontoolresult({ structuredContent: { resultCard: structuredClone(liveCard) }, _meta: { cardKey: 'k-mix-0' } });

  // 1) Reject first item, then click approve for remaining item -> must succeed without error!
  const row0 = element('body').children[0].children[0];
  const itemForm = row0.children.at(-1).children[1];
  const ta = itemForm.children.find(c => c.tagName === 'textarea');
  ta.value = '发型太现代化';
  await itemForm.onsubmit({ preventDefault() {} });
  assert.equal(element('approve').textContent, '采纳剩余 1 项并让 Agent 继续');

  await element('approve').onclick();
  assert.notEqual(element('status').dataset.tone, 'error');
  assert.equal(element('version').textContent, '已采纳 1 · 已退回 1');
  assert.equal(element('handoff').hidden, false);
  assert.match(sent.at(-1).content[0].text, /沈知意 · 定妆照.*发型太现代化/);

  // 2) External rejection before clicking Continue -> auto-refreshes card calmly without red error!
  liveCard = {
    projectId: 'p2', projectTitle: '红色糖纸', type: 'media', use: 'portrait', title: '裴述 · 定妆照',
    state: 'candidate', versionId: 'v9', number: 9
  };
  app.ontoolresult({ structuredContent: { resultCard: structuredClone(liveCard) }, _meta: { cardKey: 'k-ext-0' } });
  liveCard = { ...liveCard, state: 'rejected', reviewNote: '服装不对' };
  conflictExternally = true;
  await element('approve').onclick();
  assert.notEqual(element('status').dataset.tone, 'error');
  assert.match(element('status').textContent, /自动刷新/);
  assert.equal(element('version').textContent, '已退回 · 第 9 版');
  assert.equal(element('handoff').hidden, false);
});

test('Cindy 插件 LAN 模式：支持 settings 开关热切换回环/局域网，且移动端 result.html 优先使用 remoteUrl', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-lan-plugin-'));
  const home = path.join(dir, 'home');
  const child = spawn(process.execPath, ['--no-warnings', worker], {
    env: { PATH: process.env.PATH, HOME: dir, OPENBACKLOT_HOME: home }, stdio: ['pipe', 'pipe', 'pipe']
  });
  t.after(async () => { child.kill('SIGTERM'); await sleep(200); fs.rmSync(dir, { recursive: true, force: true }); });

  const lines = [];
  let buffer = '';
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) { lines.push(buffer.slice(0, at)); buffer = buffer.slice(at + 1); }
  });
  let rpc = 0;
  const ask = async (method, params) => {
    const id = ++rpc;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    for (let i = 0; i < 400; i++) {
      const hit = lines.map(l => JSON.parse(l)).find(m => m.id === id);
      if (hit) return hit;
      await sleep(25);
    }
    throw Error('worker 无回应：' + method);
  };
  const call = async (name, args = {}) => (await ask('tools/call', { name, arguments: args })).result;

  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cindy', version: '0.1.157' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  const st1 = (await call('service_status')).structuredContent;
  assert.equal(st1.lanAccess, true);

  const loaded1 = (await call('_settings_load', {})).structuredContent;
  assert.equal(loaded1.lanAccess, true);

  // Toggle lanAccess off -> hot-restarts owned service in loopback mode and persists in workspace.json
  const savedOff = (await call('_settings_save', { capability: 'lanAccess', value: false })).structuredContent;
  assert.equal(savedOff.lanAccess, false);
  assert.equal(savedOff.remoteService, null);
  const st2 = (await call('service_status')).structuredContent;
  assert.equal(st2.lanAccess, false);
  assert.equal(st2.remoteService, null);

  const savedOn = (await call('_settings_save', { capability: 'lanAccess', value: true })).structuredContent;
  assert.equal(savedOn.lanAccess, true);

  // result.html: mobile uses remoteUrl, desktop keeps 127.0.0.1 url
  const { runInNewContext } = await import('node:vm');
  const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  const source = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');

  for (const platform of ['mobile', 'desktop']) {
    const nodes = new Map();
    const makeNode = (tag = 'div', text = '', className = '') => ({
      tagName: tag, textContent: text, className, value: '', dataset: {}, children: [],
      setAttribute(k, v) { this['attr_' + k] = v; },
      append(...kids) { this.children.push(...kids); },
      replaceChildren(...kids) { this.children = kids; }
    });
    const element = id => {
      if (!nodes.has(id)) nodes.set(id, { ...makeNode(id), childElementCount: 0 });
      return nodes.get(id);
    };
    let app, openedUrl = '';
    class App {
      constructor() { app = this; }
      async connect() {}
      getHostContext() { return { platform }; }
      async callServerTool({ arguments: args }) {
        if (args.cardAction === 'link') {
          return { _meta: { url: 'http://127.0.0.1:4870/?ticket=local2', remoteUrl: 'http://192.168.1.54:4870/?ticket=local2' } };
        }
        return { _meta: {} };
      }
      async openLink({ url }) { openedUrl = url; return {}; }
    }
    await runInNewContext('(async () => {' + source + '})()', {
      App, clearTimeout, document: {
        createElement: tag => makeNode(tag), getElementById: element,
        querySelectorAll: () => [], querySelector: () => element('note'), documentElement: {}
      }
    });
    app.ontoolresult({
      structuredContent: {
        resultCard: {
          projectId: 'p1', projectTitle: '红色糖纸', type: 'media', use: 'video', title: '第 1 集 · 镜头 2',
          state: 'candidate', versionId: 'v3', number: 3,
          workbench: { url: 'http://127.0.0.1:4870/?ticket=local1', remoteUrl: 'http://192.168.1.54:4870/?ticket=local1' }
        }
      },
      _meta: { cardKey: 'k-lan-' + platform }
    });
    const expectedHref = platform === 'mobile' ? 'http://192.168.1.54:4870/?ticket=local1' : 'http://127.0.0.1:4870/?ticket=local1';
    assert.equal(element('console').href, expectedHref);
    await element('console').onclick({ preventDefault() {} });
    const expectedOpened = platform === 'mobile' ? 'http://192.168.1.54:4870/?ticket=local2' : 'http://127.0.0.1:4870/?ticket=local2';
    assert.equal(openedUrl, expectedOpened);
    assert.equal(element('console').href, expectedOpened);
  }
});

test('初学版/自动采纳与无审核卡 complete_task 回执不再渲染原始 JSON，而是清晰摘要与检查明细', async () => {
  const { runInNewContext } = await import('node:vm');
  const mainSrc = fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8');
  const outlineContent = JSON.stringify({
    logline: '三月七日沙湖道中骤雨突袭，苏轼拄竹杖披蓑衣吟啸徐行。',
    hook: '沙湖竹林骤雨倾盆，随童抱伞先逃。',
    characters: [{ name: '苏轼', role: '男主', description: '旷达词人' }],
    episodes: [{ no: 1, title: '沙湖遇雨·定风波', summary: '竹林听雨' }]
  }) + '。'.repeat(280);
  const autoBody = {
    projectId: 'p-beg',
    receipt: 'accepted',
    autoApproved: true,
    revision: { id: 'rev-outline', episode: null, state: 'accepted', content: outlineContent },
    task: { id: 'task-1', kind: 'outline', target: '03-分集/大纲.json' },
    guidance: { owner: 'agent', message: '任务已交回并自动采纳，请继续下一步。' }
  };
  const failBody = {
    projectId: 'p-beg',
    receipt: 'accepted',
    autoApproved: false,
    checksFailed: true,
    checks: { errors: [{ message: '第 1 镜缺少镜头动作' }], warnings: [{ message: '建议补充时长' }] },
    revision: { id: 'rev-sb', episode: 1, state: 'candidate' },
    task: { id: 'task-2', kind: 'storyboard', target: '03-分集/第01集/分镜.json' },
    guidance: { owner: 'agent', message: '分镜规则检查未通过，请按检查结果修复。' }
  };
  const sent = [];
  let handler = null;
  let callIndex = 0;
  await runInNewContext(mainSrc, {
    BroadcastChannel: class { postMessage() {} },
    console,
    cindy: {
      node: {
        async request({ params }) {
          if (params.name === '_runner_commands') return { ok: true, result: { structuredContent: { commands: [] } } };
          const payloads = [
            autoBody,
            failBody,
            {
              projectId: 'p-beg',
              resultCard: {
                projectId: 'p-beg', projectTitle: '定风波', type: 'media', use: 'portrait',
                title: '苏轼 · 定妆照', state: 'candidate', versionId: 'm-1'
              }
            }
          ];
          const b = payloads[callIndex++];
          return {
            ok: true,
            result: {
              ...(b.resultCard && { _meta: { cardKey: 'ck-after-auto' } }),
              content: [{ type: 'text', text: JSON.stringify(b) }],
              structuredContent: b
            }
          };
        }
      },
      async send(msg) { sent.push(msg); },
      onHostMessage(fn) { if (!handler) handler = fn; }
    }
  });

  await handler({ type: 'tool-call', callId: 't1', tool: 'complete_task', args: { projectId: 'p-beg', taskId: 'task-1' } });
  await handler({ type: 'tool-call', callId: 't2', tool: 'complete_task', args: { projectId: 'p-beg', taskId: 'task-2' } });
  await handler({ type: 'tool-call', callId: 't3', tool: 'complete_task', args: { projectId: 'p-beg', action: 'submit_for_review', type: 'media', versionId: 'm-1' } });

  assert.equal(sent[0].ok, true);
  assert.equal(sent[0].result._meta.cardPayload.receiptCard.autoApproved, true);
  assert.equal(sent[0].result._meta.cardPayload.receiptCard.title, '分集大纲');
  assert.equal(sent[1].ok, true);
  assert.equal(sent[1].result._meta.cardPayload.receiptCard.checksFailed, true);
  assert.equal(sent[1].result._meta.cardPayload.receiptCard.title, '第 1 集 · 分镜');
  assert.equal(sent[2].ok, true, '自动采纳/失败回执不应占用 activeCard 队列阻止后续正式审核卡');

  const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  const source = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
  const nodes = new Map();
  const makeNode = (tag = 'div', text = '', className = '') => {
    const n = {
      tagName: tag, textContent: text, className, value: '', dataset: {}, children: [],
      setAttribute(k, v) { this['attr_' + k] = v; },
      append(...kids) { this.children.push(...kids); },
      replaceChildren(...kids) { this.children = kids; },
      createTHead() { const h = makeNode('thead'); n.children.push(h); return h; },
      createTBody() { const b = makeNode('tbody'); n.children.push(b); return b; },
      insertRow() { const r = makeNode('tr'); n.children.push(r); return r; },
      insertCell() { const c = makeNode('td'); n.children.push(c); return c; }
    };
    return n;
  };
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { ...makeNode(id), childElementCount: 0 });
    return nodes.get(id);
  };
  let app;
  class App {
    constructor() { app = this; }
    async connect() {}
    getHostContext() { return {}; }
    async callServerTool() { return { _meta: {} }; }
    async sendMessage() { return {}; }
  }
  await runInNewContext('(async () => {' + source + '})()', {
    App, clearTimeout, document: {
      createElement: tag => makeNode(tag), getElementById: element,
      querySelectorAll: () => [], querySelector: () => element('note'), documentElement: {}
    }
  });

  // 1) 通过 _meta.cardPayload 渲染自动采纳回执
  app.ontoolresult(sent[0].result);
  assert.equal(element('title').textContent, '分集大纲');
  assert.equal(element('version').textContent, '已自动采纳');
  assert.equal(element('version').dataset.tone, 'ok');
  assert.equal(element('status').textContent, '', '不得把原始 JSON 塞进 #status');
  assert.equal(element('actions').hidden, true);
  assert.equal(element('toggleBody').hidden, false, '超长摘要应显示展开全文按钮');
  element('toggleBody').onclick();
  assert.equal(element('body').dataset.compact, '');

  // 2) 通过 _meta.cardPayload 渲染规则未通过回执
  app.ontoolresult(sent[1].result);
  assert.equal(element('title').textContent, '第 1 集 · 分镜');
  assert.equal(element('version').textContent, '规则检查未通过');
  assert.equal(element('version').dataset.tone, 'bad');
  assert.match(element('receipt').textContent, /缺少镜头动作/);
  assert.equal(element('status').textContent, '');

  // 3) 即使宿主未经过 cardPayload，直接透传 raw JSON text 也能兜底结构化渲染
  app.ontoolresult({ content: [{ type: 'text', text: JSON.stringify(autoBody) }] });
  assert.equal(element('title').textContent, '分集大纲');
  assert.equal(element('version').textContent, '已自动采纳');
  assert.equal(element('status').textContent, '');

  // 4) 切回正常待审 resultCard 时，底部按钮区恢复可见
  app.ontoolresult(sent[2].result);
  assert.equal(element('title').textContent, '苏轼 · 定妆照');
  assert.equal(element('actions').hidden, false);

  // 5) choiceCard.previews 有 dataUrl 时渲染 <img>，缺缩略图时渲染占位说明而非空白框
  const makeStyledNode = (tag = 'div', text = '', className = '') => ({ ...makeNode(tag, text, className), style: {} });
  const styledNodes = new Map();
  const styledEl = id => {
    if (!styledNodes.has(id)) styledNodes.set(id, { ...makeStyledNode(id), childElementCount: 0 });
    return styledNodes.get(id);
  };
  let styledApp;
  class StyledApp {
    constructor() { styledApp = this; }
    async connect() {}
    getHostContext() { return {}; }
    async callServerTool() { return { _meta: {} }; }
    async sendMessage() { return {}; }
  }
  await runInNewContext('(async () => {' + source + '})()', {
    App: StyledApp, clearTimeout, document: {
      createElement: tag => makeStyledNode(tag), getElementById: styledEl,
      querySelectorAll: () => [], querySelector: () => styledEl('note'), documentElement: {}
    }
  });
  styledApp.ontoolresult({
    structuredContent: {
      choiceCard: {
        title: '开拍前看一眼角色定妆与画风',
        message: '已准备好 2 张定妆照',
        previews: [
          { name: '苏轼', role: '角色定妆', dataUrl: 'data:image/jpeg;base64,/9j/4AAQ' },
          { name: '陆衡', role: '角色定妆' }
        ],
        options: [{ label: '确认开拍', send: 'go', consent: true }]
      }
    }
  });
  const strip = styledEl('player').children[0];
  assert.equal(strip.children.length, 2);
  assert.equal(strip.children[0].children[0].tagName, 'img');
  assert.equal(strip.children[0].children[0].src, 'data:image/jpeg;base64,/9j/4AAQ');
  assert.equal(strip.children[1].children[0].textContent, '缩略图未就绪');
});
