import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const worker = fileURLToPath(new URL('../plugins/cindy/node/worker.cjs', import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('Cindy 插件 worker：自启服务、自动握手，精简送审与控制台链接、设置回环、撤销后拒绝', async t => {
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
  const tools = (await ask('tools/list', {})).result.tools;
  assert.equal(tools.find(t => t.name === 'production_plan').inputSchema.properties.motionComic.type, 'boolean');
  const names = tools.map(x => x.name);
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
  const turn = { projectId: project.projectId, key: 'call-test', role: 'chat', reason: 'completed',
    targets: [{ episode: 1, stage: 'board' }], usage: { inputTokens: 5, cacheReadTokens: 4, outputTokens: 2 } };
  assert.equal((await call('_turn_usage', turn)).structuredContent.recorded, true);
  assert.equal((await call('_turn_usage', turn)).structuredContent.recorded, false);
  const usage = await web(`/api/projects/${project.projectId}/token-usage`);
  assert.equal(usage.turns.total.tokens, 11);
  assert.equal(usage.turns.groups[0].stage, 'board');
  assert.equal((await web('/api/cindy-runner', { ...turn, action: 'turn_usage' })).error.code, 'FORBIDDEN');

  const task = await web(`/api/projects/${project.projectId}/tasks`, { episode: 1, instructions: '写三镜' });
  const claim = (await call('manage_tasks', { action: 'claim', projectId: project.projectId })).structuredContent;
  assert.equal(claim.task.id, task.id);
  const done = (await call('complete_task', { projectId: project.projectId, taskId: task.id, leaseToken: claim.leaseToken,
    inputBase: claim.context.inputBase, content: '## S001\n全景。\n', operationId: 'p1' })).structuredContent;
  assert.equal(done.receipt, 'accepted');
  assert.ok(names.includes('approve_version'), '随包 worker 暴露对话采纳接口');
  const adopted = (await call('approve_version', { projectId: project.projectId, type: 'content', versionId: done.revision.id,
    expectedCurrent: null, userConfirmation: '采纳刚交回的第一版分镜', operationId: 'chat-adopt-1' })).structuredContent;
  assert.equal(adopted.state, 'accepted');
  assert.equal(adopted.review.actor, 'agent:cindy');
  const board = (await call('get_content', { kind: 'board', projectId: project.projectId, episode: 1 })).structuredContent;
  assert.equal(board.accepted.id, done.revision.id);
  assert.equal((await web('/api/hosts')).hosts.find(h => h.name === 'cindy').level, 'delivery');

  const conflict = await call('save_content', { kind: 'board', projectId: project.projectId, episode: 1, content: 'x', expectedBase: null, operationId: 'p2' });
  assert.equal(conflict.isError, true);
  assert.equal(conflict.structuredContent.error.code, 'CONFLICT');

  // Review hand-in returns concise metadata + workbench link without full text dump or cardKey signing.
  const cardDraft = async (episode, content, operationId) => call('save_content', { kind: 'board', projectId: project.projectId, episode, content, expectedBase: null, operationId });
  const submit = async saved => {
    const { id } = saved.structuredContent;
    assert.equal(saved.structuredContent.resultCard, undefined);
    return call('complete_task', { projectId: project.projectId, action: 'submit_for_review', type: 'content', versionId: id });
  };
  const firstSave = await cardDraft(2, '## S001\n她走进画面。' + '长文'.repeat(500), 'review-first');
  const first = await submit(firstSave);
  const card = first.structuredContent.resultCard;
  assert.equal(card.text, undefined, '送审回执不再向对话回传大段正文');
  assert.ok(card.textLength > 1000, '保留正文长度统计供摘要参考');
  assert.equal(card.state, 'candidate');
  assert.equal(card.versionId, firstSave.structuredContent.id);
  assert.equal(first._meta?.cardKey, undefined, '不再签发结果卡私密凭据');
  assert.match(first.structuredContent.guidance.message, /控制台链接/);
  const dest = new URL((await fetch(card.workbench.url, { redirect: 'manual' })).headers.get('location'), info.url);
  assert.equal(dest.searchParams.get('version'), card.versionId);

  // Workbench HTTP results endpoint still serves full text for browser review.
  const webCard = await web(`/api/projects/${project.projectId}/results/content/${card.versionId}`);
  assert.match(webCard.text, /她走进画面/);

  // Approve via web workbench and verify re-submitting an accepted version returns CONFLICT.
  const webApproved = await web(`/api/projects/${project.projectId}/results/content/${card.versionId}`, {
    verdict: 'approve', expectedCurrent: null, operationId: 'web-ok-ep2'
  });
  assert.equal(webApproved.state, 'accepted');
  const closed = await submit(firstSave);
  assert.equal(closed.structuredContent.error.code, 'CONFLICT');

  // Manifest assertions: no mcpApps, no library, no chat_edit, no open_workbench cardAction/editAction bloat.
  const manifest = JSON.parse(fs.readFileSync(new URL('../plugins/cindy/ghost.json', import.meta.url)));
  assert.equal(manifest.mcpApps, undefined, 'ghost.json 不再注册 mcpApps 卡片视图');
  assert.equal(manifest.library, undefined, 'ghost.json 不再声明仅卡片预览使用的 library 权限');
  const completeProps = manifest.tools.find(t => t.name === 'complete_task').parameters.properties;
  assert.ok(!completeProps.action.enum.includes('chat_edit'));
  assert.equal(completeProps.reissue, undefined);
  const composeProps = manifest.tools.find(t => t.name === 'compose_episode').parameters.properties;
  assert.ok(!composeProps.action.enum.includes('chat_edit'));
  for (const field of ['oral', 'score', 'sessionId', 'revision']) assert.ok(composeProps[field]);
  const openProps = manifest.tools.find(t => t.name === 'open_workbench').parameters.properties;
  for (const removed of ['cardAction', 'editAction', 'cardKey', 'choiceId', 'choicePhase', 'textOffset']) {
    assert.equal(openProps[removed], undefined, `open_workbench 不再注入卡片参数 ${removed}`);
  }

  // Storyboard checks block submit_for_review until repaired, and work cleanly once assets exist.
  const { writingGuide } = await import('../packages/production/guides.js');
  const shots = writingGuide('storyboard').example.shots;
  const revisions = [];
  for (let i = 0; i < 3; i++) {
    const saved = await call('save_content', { kind: 'storyboard', projectId: project.projectId, episode: 4,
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
  const assigned = await web(`/api/projects/${project.projectId}/tasks`, { kind: 'storyboard', episode: 5, instructions: '完成分镜后交回' });
  const lease = (await call('manage_tasks', { action: 'claim', projectId: project.projectId, taskId: assigned.id })).structuredContent;
  const delivery = { projectId: project.projectId, taskId: assigned.id, leaseToken: lease.leaseToken,
    inputBase: lease.context.inputBase, content: JSON.stringify({ shots }), operationId: 'lease-board' };
  const needsRepair = await call('complete_task', delivery);
  assert.equal(needsRepair.structuredContent.error.code, 'STORYBOARD_REPAIR_REQUIRED');
  const assets = await call('save_content', { kind: 'assets', projectId: project.projectId, value: writingGuide('assets').example, expectedBase: null, operationId: 'set-assets' });
  await call('approve_version', { projectId: project.projectId, type: 'content', versionId: assets.structuredContent.id, expectedCurrent: null, userConfirmation: '采纳本次设定', operationId: 'approve-assets' });
  const repaired = await call('complete_task', delivery);
  assert.equal(repaired.structuredContent.receipt, 'accepted');
  const review = await call('complete_task', request);
  assert.ok(review.structuredContent.resultCard, JSON.stringify(review.structuredContent.error));
  assert.equal(review.structuredContent.resultCard.versionId, revisions[1]);
  assert.equal(review.structuredContent.resultCard.text, undefined);
  assert.deepEqual((await planStep()).review, { id: revisions[1], submitted: true });

  // Batch submit_for_review also strips full text on every item.
  const ep3a = await cardDraft(3, '第三集初稿' + '正文'.repeat(400), 'ep3-a');
  const batch = await call('complete_task', {
    projectId: project.projectId, action: 'submit_for_review',
    items: [{ type: 'content', versionId: revisions[2] }, { type: 'content', versionId: ep3a.structuredContent.id }]
  });
  assert.equal(batch.structuredContent.resultCard.items.length, 2);
  assert.ok(batch.structuredContent.resultCard.items.every(i => i.text === undefined && i.versionId));
  assert.ok(batch.structuredContent.resultCard.workbench.url);

  // Settings page path: catalog report as the host, settings saved as the local user.
  const model = { id: 'byok-1/gpt-image-2', providerId: 'byok-1', name: 'GPT Image 2', location: 'cloud' };
  const reported = (await call('_catalog_report', { catalog: { image: [model] } })).structuredContent;
  assert.equal(reported.catalog.image.models[0].id, model.id);
  const saved = (await call('_settings_save', { capability: 'image', value: { method: 'host-model', host: 'cindy', modelId: model.id, providerId: model.providerId } })).structuredContent;
  assert.equal(saved.workspace.image.updatedBy, 'user:web', '设置以本机用户身份保存');
  const loaded = (await call('_settings_load', { projectId: project.projectId })).structuredContent;
  assert.equal(loaded.effective.image.code, 'PRIVACY_BLOCKED', '项目默认严格本地');
  const viaAgent = await call('manage_project', { action: 'routing', projectId: project.projectId, capability: 'image' });
  assert.equal(viaAgent.structuredContent.code, 'PRIVACY_BLOCKED');

  const image = { projectId: project.projectId, asset: '林夏', use: 'portrait' };
  const firstPrep = (await call('prepare_generation', image)).structuredContent;
  assert.equal(firstPrep.route.code, 'PRIVACY_BLOCKED');
  const options = await call('complete_task', { ...image, action: 'confirm_image' });
  const ongoing = options.structuredContent.choiceCard.options.find(o => o.label.includes('后续同类出图'));
  assert.match(ongoing.send, /grant_routing/);
  assert.match(ongoing.send, /"capability":"image","provider":"cindy:byok-1"/);
  assert.doesNotMatch(ongoing.send, /grantEffectiveDefaults|clearManualReview|video|voice/);
  assert.equal(options._meta?.consentKey, undefined, '不再签发旧卡片 consentKey');

  // Revocation is respected; the plugin does not mint a replacement.
  const { openWorkspace } = await import('../apps/service/workspace.js');
  openWorkspace(home).revokeHost('cindy');
  const refused = await call('manage_tasks', { action: 'list' });
  assert.equal(refused.structuredContent.error.code, 'CREDENTIAL_REVOKED');
  assert.equal(openWorkspace(home).hosts().filter(h => h.name === 'cindy' && !h.revoked).length, 0);

  assert.ok(lines.every(l => JSON.parse(l).jsonrpc === '2.0'), 'stdout 只有协议消息');
  child.kill('SIGTERM');
  for (let i = 0; i < 40 && fs.existsSync(path.join(home, 'service.json')); i++) await sleep(50);
  assert.ok(!fs.existsSync(path.join(home, 'service.json')), '停用后清理服务记录');
});

test('Cindy 插件 LAN 模式：支持 settings 开关热切换回环/局域网并同步服务地址', async t => {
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
  assert.equal(savedOn.sessionTtlDays, 30);
  assert.equal(savedOn.activeSessions, 0);

  // Mint phone QR ticket and exchange it -> activeSessions becomes 1
  const ticketRes = (await call('_workbench_ticket', {})).structuredContent;
  assert.equal(ticketRes.ok, true);
  assert.equal(ticketRes.sessionTtlDays, 30);
  assert.match(ticketRes.url, /^http:\/\/127\.0\.0\.1:\d+\/\?ticket=/);
  assert.ok(ticketRes.qr && ticketRes.qr.size >= 21 && ticketRes.qr.rows.length === ticketRes.qr.size);

  const exchange = await fetch(ticketRes.url, { redirect: 'manual' });
  assert.equal(exchange.status, 303);
  const userCookie = exchange.headers.get('set-cookie').split(';')[0];

  const loadedAfterLogin = (await call('_settings_load', {})).structuredContent;
  assert.equal(loadedAfterLogin.activeSessions, 1);

  // Revoke all sessions -> activeSessions returns to 0 and browser cookie is rejected, while worker recovers
  const revoked = (await call('_sessions_revoke', {})).structuredContent;
  assert.equal(revoked.revoked, 1);
  assert.equal(revoked.activeSessions, 0);
  const serviceOrigin = new URL(ticketRes.url).origin;
  assert.equal((await fetch(serviceOrigin + '/api/whoami', { headers: { cookie: userCookie } })).status, 401);
  assert.equal((await call('_settings_load', {})).structuredContent.activeSessions, 0);
});
