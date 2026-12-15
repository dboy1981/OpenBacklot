import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { createProject, openProject } from '../packages/project/index.js';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-task-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function service(home, options = {}) {
  const svc = await startService({ home, port: 0, pollMs: 50, ...options });
  let rpc = 0;
  const host = token => async (name, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } })
    });
    const { result } = await res.json();
    return result.isError ? { error: result.structuredContent.error } : result.structuredContent;
  };
  async function browser() {
    const res = await fetch(new URL(svc.mintTicket().url), { redirect: 'manual' });
    const cookie = res.headers.get('set-cookie').split(';')[0];
    return async (route, body) => {
      const r = await fetch(svc.url + route, { method: body ? 'POST' : 'GET',
        headers: { cookie, origin: svc.url, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, data: await r.json() };
    };
  }
  return { svc, host, browser };
}

test('网页发起任务：宿主离线显示等待，上线后领取、交稿，网页采纳，Agent 读回同一版本', async t => {
  const dir = tempDir(t);
  const home = path.join(dir, 'home');
  const { svc, host, browser } = await service(home);
  t.after(() => svc.close());
  const agent = host(svc.workspace.addHost('claude-code'));
  const web = await browser();

  const project = (await web('/api/projects/create', { path: path.join(dir, '破狼') })).data;
  const P = `/api/projects/${project.projectId}`;
  const created = (await web(P + '/tasks', { episode: 1, instructions: '写第一集三镜分镜' })).data;
  assert.equal(created.status, 'queued');
  assert.equal(created.waiting.reason, 'waiting_host', '没有宿主连过来时显示等待宿主');
  assert.match(created.waiting.nextStep, /领取 OpenBacklot 任务/);

  const listed = await agent('manage_tasks', { action: 'list',  status: 'open' }); // host comes online
  assert.equal(listed.tasks.length, 1);
  assert.equal(listed.tasks[0].projectTitle, '破狼');
  assert.equal((await web(P + '/tasks/' + created.id)).data.waiting.reason, 'waiting_claim');

  const claim = await agent('manage_tasks', { action: 'claim',  projectId: project.projectId });
  assert.equal(claim.task.id, created.id);
  assert.equal(claim.context.inputBase, null);
  assert.equal(claim.context.instructions, '写第一集三镜分镜');
  assert.deepEqual(claim.context.originals, [], '还没有原稿');
  assert.equal((await web(P + '/tasks/' + created.id)).data.status, 'claimed');

  const board = '## S001\n全景。\n## S002\n中景：「别动。」\n## S003\n近景。\n';
  const done = await agent('complete_task', { projectId: project.projectId, taskId: created.id, leaseToken: claim.leaseToken,
    inputBase: claim.context.inputBase, content: board, operationId: 'r-1' });
  assert.equal(done.receipt, 'accepted');
  assert.equal(done.task.status, 'waiting_author');
  const again = await agent('complete_task', { projectId: project.projectId, taskId: created.id, leaseToken: claim.leaseToken,
    inputBase: null, content: board, operationId: 'r-1' });
  assert.equal(again.revision.id, done.revision.id, '重发回执得到同一结果');

  assert.equal((await web(`${P}/revisions/${done.revision.id}/approve`, { expectedCurrent: null })).status, 200);
  assert.equal((await web(P + '/tasks/' + created.id)).data.status, 'done');
  const readBack = await agent('get_content', { kind: 'board',  projectId: project.projectId, episode: 1 });
  assert.equal(readBack.accepted.id, done.revision.id);
  assert.equal(readBack.accepted.content, board);

  const events = (await web(P + '/events?after=0')).data.filter(e => e.task === created.id).map(e => e.type);
  assert.deepEqual(events, ['task-created', 'task-claimed', 'task-delivered']);
});

test('服务重启后同一任务可继续：同一宿主取回同一租约并交稿', async t => {
  const dir = tempDir(t);
  const home = path.join(dir, 'home');
  let first = await service(home);
  const token = first.svc.workspace.addHost('codex');
  const firstCookie = (await fetch(new URL(first.svc.mintTicket().url), { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = await first.browser();
  const { projectId } = (await web('/api/projects/create', { path: path.join(dir, '重启') })).data;
  const raw = '\uFEFF第二集\r\n  「别动。」\r\n';
  const opened = openProject(path.join(dir, '重启')); opened.importOriginal('来稿.txt', Buffer.from(raw)); opened.close();
  const task = (await web(`/api/projects/${projectId}/tasks`, { episode: 2, instructions: '改第二集' })).data;
  const claim = await first.host(token)('manage_tasks', { action: 'claim',  projectId, taskId: task.id });
  await first.svc.close();

  const second = await service(home);
  t.after(() => second.svc.close());
  const agent = second.host(token);
  const resumed = await agent('manage_tasks', { action: 'claim',  projectId, taskId: task.id });
  assert.equal(resumed.leaseToken, claim.leaseToken);
  assert.equal(resumed.attempt, 1, '没有新开一次领取');
  assert.equal(resumed.context.originals[0].name, '来稿.txt');
  assert.equal(resumed.context.originals[0].content, raw, '原稿逐字交给 Agent');
  const done = await agent('complete_task', { projectId, taskId: task.id, leaseToken: claim.leaseToken, inputBase: null,
    content: '第二集分镜', operationId: 'after-restart' });
  assert.equal(done.receipt, 'accepted');
  // The page opened before the restart keeps its session.
  const still = await fetch(`${second.svc.url}/api/projects/${projectId}/tasks/${task.id}`, { headers: { cookie: firstCookie } });
  assert.equal(still.status, 200, '服务重启后网页会话仍有效');
  assert.equal((await still.json()).status, 'waiting_author');
});

test('租约过期：任务重新开放，迟到回执登记待核对，不覆盖已采纳稿', t => {
  const dir = tempDir(t);
  const root = path.join(dir, '租约');
  createProject(root);
  let clock = Date.parse('2026-12-03T00:00:00Z');
  const project = openProject(root, { now: () => clock });
  try {
    const base = project.approveBoard(project.submitBoard(1, Buffer.from('定稿')).id);
    const task = project.createTask({ episode: 1, instructions: '修改', actor: 'user:web' });
    assert.equal(task.inputBase, base.id);

    const a = project.claimTask(task.id, { holder: 'agent:a', leaseSeconds: 30 });
    assert.throws(() => project.claimTask(task.id, { holder: 'agent:b' }), e => e.code === 'TASK_TAKEN');
    clock += 31_000;
    assert.equal(project.task(task.id).status, 'queued', '过期后重新开放');
    assert.throws(() => project.renewTask(task.id, { holder: 'agent:a', leaseToken: a.leaseToken }), e => e.code === 'LEASE_EXPIRED');
    const b = project.claimTask(task.id, { holder: 'agent:b' });
    assert.equal(b.attempt, 2);

    const late = project.completeTask(task.id, { holder: 'agent:a', leaseToken: a.leaseToken, inputBase: base.id, bytes: Buffer.from('A 迟到稿') });
    assert.equal(late.receipt, 'late');
    assert.equal(project.board(1).accepted, base.id, '迟到回执不改已采纳稿');
    assert.equal(fs.readFileSync(path.join(root, base.target), 'utf8'), '定稿');
    assert.equal(project.task(task.id).status, 'claimed', 'B 的租约仍有效');

    assert.throws(() => project.completeTask(task.id, { holder: 'agent:b', leaseToken: a.leaseToken, inputBase: base.id, bytes: Buffer.from('x') }),
      e => e.code === 'LEASE_INVALID', '不能借用别人的租约');
    assert.throws(() => project.completeTask(task.id, { holder: 'agent:b', leaseToken: b.leaseToken, inputBase: null, bytes: Buffer.from('x') }),
      e => e.code === 'INVALID', '输入版本须与任务一致');
    const ok = project.completeTask(task.id, { holder: 'agent:b', leaseToken: b.leaseToken, inputBase: base.id, bytes: Buffer.from('B 稿') });
    assert.equal(ok.receipt, 'accepted');
    assert.deepEqual(project.task(task.id).receipts.map(r => r.status), ['late', 'accepted']);

    project.approveBoard(ok.revision);
    assert.equal(project.task(task.id).status, 'done');
    assert.equal(project.board(1).revisions.find(r => r.id === late.revision).state, 'stale');
  } finally { project.close(); }
});

test('取消与权限：取消后回执被拒且不留稿；宿主不能取消，网页不能领取', async t => {
  const dir = tempDir(t);
  const { svc, host, browser } = await service(path.join(dir, 'home'));
  t.after(() => svc.close());
  const agent = host(svc.workspace.addHost('cindy'));
  const web = await browser();
  const { projectId } = (await web('/api/projects/create', { path: path.join(dir, '取消') })).data;
  const P = `/api/projects/${projectId}`;
  const task = (await web(P + '/tasks', { episode: 1, instructions: '写' })).data;

  assert.equal((await web(`${P}/tasks/${task.id}/claim`, {})).status, 403);
  const claim = await agent('manage_tasks', { action: 'claim',  projectId, taskId: task.id });
  const agentCancel = await fetch(`${svc.url}${P}/tasks/${task.id}/cancel`, { method: 'POST', headers: { authorization: 'Bearer ' + 'x' } });
  assert.equal(agentCancel.status, 401);

  assert.equal((await web(`${P}/tasks/${task.id}/cancel`, {})).data.status, 'cancelled');
  const refused = await agent('complete_task', { projectId, taskId: task.id, leaseToken: claim.leaseToken, inputBase: null, content: '稿', operationId: 'z' });
  assert.equal(refused.error.code, 'TASK_CLOSED');
  assert.equal((await agent('get_content', { kind: 'board',  projectId, episode: 1 })).revisions.length, 0);
  assert.equal((await agent('manage_tasks', { action: 'claim',  projectId })).task, null, '没有可领取的任务');
});

test('宿主握手分级记录：仅发现 → 上报能力 → 交付任务', async t => {
  const dir = tempDir(t);
  const { svc, host, browser } = await service(path.join(dir, 'home'));
  t.after(() => svc.close());
  const token = svc.workspace.addHost('codex');
  const agent = host(token);
  const web = await browser();
  const level = async () => (await web('/api/hosts')).data.hosts.find(h => h.name === 'codex');
  assert.equal((await level()).level, 'none');

  const rpc = (method, params) => fetch(svc.url + '/mcp', { method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'codex-mcp-client', version: '0.133.0' } });
  await rpc('tools/list', {});
  const discovered = await level();
  assert.equal(discovered.level, 'discovery');
  assert.equal(discovered.client.name, 'codex-mcp-client');
  assert.match(discovered.advice, /回到宿主会话继续/);

  const bad = await agent('report_host', { host: 'Codex CLI', executionLocation: 'mars', supports: {} });
  assert.equal(bad.error.code, 'INVALID');
  await agent('report_host', { host: 'Codex CLI', profile: 'default', executionLocation: 'local',
    mediaInput: ['text', 'image'], mediaOutput: ['text'], supports: { sessionClaim: true, autoClaim: false } });
  const reported = await level();
  assert.equal(reported.level, 'report');
  assert.deepEqual(reported.report.supports, { sessionClaim: true, autoClaim: false, query: false, cancel: false });

  const { projectId } = (await web('/api/projects/create', { path: path.join(dir, '握手') })).data;
  const task = (await web(`/api/projects/${projectId}/tasks`, { episode: 1, instructions: '写' })).data;
  const claim = await agent('manage_tasks', { action: 'claim',  projectId, taskId: task.id });
  await agent('complete_task', { projectId, taskId: task.id, leaseToken: claim.leaseToken, inputBase: null, content: '稿', operationId: 'h' });
  assert.equal((await level()).level, 'delivery');
  assert.equal((await web('/api/hosts')).data.hosts[0].name, 'codex');
});
