// Long conversations hand heavy steps to a fresh Cindy task and get a short summary back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { startService } from '../apps/service/server.js';
import { DEFAULT_POLICIES, validatePolicyPatch } from '../packages/project/policies.js';

async function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-delegate-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50, presenceMs: 400 });
  t.after(() => svc.close().catch(() => {}));
  const headers = { authorization: 'Bearer ' + svc.workspace.addHost('cindy'), 'content-type': 'application/json' };
  const post = async (route, body) => (await fetch(svc.url + route, { method: 'POST', headers, body: JSON.stringify(body) })).json();
  const agent = async (name, args) => {
    const { result } = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    return result.isError ? { error: result.structuredContent.error } : result.structuredContent;
  };
  const runner = body => post('/api/cindy-runner', body);
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => (await fetch(svc.url + '/api' + route, { method: body ? 'POST' : 'GET',
    headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();
  const { projectId } = await agent('manage_project', { action: 'create', mode: 'edit', title: '长剪辑', path: path.join(dir, 'p') });
  const delegate = cutPlan => agent('compose_episode', { projectId, episode: 1, action: 'edit', cutPlan: { op: 'delegate', ...cutPlan } });
  const drive = async (until, output) => {
    const command = async () => (await runner({ action: 'poll' })).commands.find(c => c.kind === 'delegate');
    const seen = [];
    for (const [phase, extra] of [['create', { taskId: 't1' }], ['get', { revision: 3 }], ['send', { runId: 'r1' }], ['watch', output]]) {
      const cmd = await command();
      assert.equal(cmd.phase, phase);
      seen.push(cmd);
      if (phase === until) break;
      await runner({ action: 'ack', kind: 'delegate', projectId, planId: cmd.planId, key: cmd.key, phase, ...extra });
    }
    return seen;
  };
  return { projectId, agent, runner, web, delegate, drive };
}

test('剪辑交给独立任务，完成后只取回总结，同一作品不会重复派发', async t => {
  const c = await setup(t);
  assert.equal((await c.delegate({ brief: '把开头两秒剪掉并导出预览' })).error.code, 'UNAVAILABLE', '插件没连上时不派发');
  await c.runner({ action: 'poll' });
  assert.equal((await c.delegate({ brief: '剪' })).error.code, 'INVALID');
  const started = await c.delegate({ brief: '把开头两秒剪掉并导出预览' });
  const id = started.delegate.id;
  assert.equal(started.delegate.state, 'queued');
  assert.ok(JSON.stringify(started.guidance).includes(JSON.stringify({ op: 'delegate', id, waitMs: 45000 })), JSON.stringify(started.guidance));
  const again = await c.delegate({ brief: '再派一个同样的任务' });
  assert.equal(again.error.code, 'CONFLICT');
  assert.ok(again.error.message.includes(id));
  assert.equal((await c.runner({ action: 'delegate_gate', projectId: c.projectId })).active, id);

  const waiting = c.delegate({ id, waitMs: 20000 });
  const at = Date.now();
  const seen = await c.drive(null, { status: 'completed', output: '已剪掉前 2 秒，版本 4。' + '细'.repeat(3000) });
  const done = await waiting;
  assert.ok(Date.now() - at < 10000, '完成后立即返回，不等满时间');
  assert.match(seen[0].text, /把开头两秒剪掉并导出预览/);
  assert.match(seen[0].text, /没有之前的对话记录/);
  assert.equal(seen[3].archiveOnDone, true);
  assert.equal(done.delegate.state, 'done');
  assert.match(done.delegate.summary, /^已剪掉前 2 秒/);
  assert.ok(done.delegate.summary.length <= 1500, '总结有长度上限');
  const gate = await c.runner({ action: 'delegate_gate', projectId: c.projectId });
  assert.deepEqual(gate, { enforce: true, available: true, active: null });
});

test('独立任务失败会如实返回并允许重派，取消后迟到的回执不改状态', async t => {
  const c = await setup(t);
  await c.runner({ action: 'poll' });
  const a = (await c.delegate({ brief: '把第二段换成远景镜头' })).delegate.id;
  await c.drive(null, { status: 'failed' });
  assert.equal((await c.delegate({ id: a })).delegate.state, 'failed');
  const b = (await c.delegate({ brief: '重新把第二段换成远景' })).delegate.id;
  assert.notEqual(a, b);
  const cmd = (await c.drive('watch')).at(-1);
  assert.equal((await c.delegate({ id: b, cancel: true })).delegate.state, 'cancelled');
  await c.runner({ action: 'ack', kind: 'delegate', projectId: c.projectId, planId: b, key: cmd.key, phase: 'watch', status: 'completed', output: '迟到' });
  assert.equal((await c.delegate({ id: b })).delegate.state, 'cancelled');
  assert.equal((await c.delegate({ id: 'media:1' })).error.code, 'NOT_FOUND');
  assert.equal((await c.delegate({ id: b, waitMs: 90000 })).error.code, 'INVALID');
});

test('作品设置可放行，取值有校验', async t => {
  const c = await setup(t);
  await c.runner({ action: 'poll' });
  await c.web(`/projects/${c.projectId}/policies`, { planDefaults: { mainChatGuard: 'warn' } });
  assert.equal((await c.runner({ action: 'delegate_gate', projectId: c.projectId })).enforce, false);
  assert.equal(DEFAULT_POLICIES.planDefaults.mainChatGuard, 'delegate');
  assert.throws(() => validatePolicyPatch('planDefaults', { mainChatGuard: 'x' }, DEFAULT_POLICIES.planDefaults, m => { throw new Error(m); }));
});

function plugin(gate, tasks) {
  const sent = [], forwarded = [], acks = [];
  let handler, bridge, commands = [];
  runInNewContext(fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8'), {
    BroadcastChannel: class {}, console,
    cindy: {
      onHostMessage(fn) { if (!handler) handler = fn; else bridge = fn; },
      async send(m) { sent.push(m); },
      tasks: { capabilities: async () => ({}), ...tasks },
      node: { async request({ params: { name, arguments: args } }) {
        const ok = body => ({ ok: true, result: { content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body } });
        if (name === '_delegate_gate') return gate ? ok(gate) : { ok: false, message: 'offline' };
        if (name === '_runner_poll') return ok({ commands: commands.splice(0) });
        if (name === '_runner_ack') { acks.push(args); return ok({ ok: true }); }
        if (!name.startsWith('_')) forwarded.push(name);
        return ok({ ok: true });
      } }
    }
  });
  const event = (name, data) => handler({ type: 'event', name, data });
  const call = async (tool, args, ctx = {}) => {
    await handler({ type: 'tool-call', callId: 'c' + sent.length, tool,
      args: { projectId: 'p1', episode: 1, ...args, session_context: { session_id: 'main', task_kind: 'chat', ...ctx } } });
    return sent.at(-1);
  };
  const patch = ctx => call('compose_episode', { action: 'edit', cutPlan: { op: 'patch' } }, ctx);
  const pump = async cmd => { commands = [cmd]; await bridge({ type: 'event', name: 'node-notification', method: 'openbacklot/plan-ready' }); };
  return { event, call, patch, pump, forwarded, acks };
}
const open = { enforce: true, available: true, active: null };

test('一轮里剪辑过多会转交，读取、取回结果和交片不受影响，新一轮重新计数', async () => {
  const p = plugin(open);
  for (let i = 0; i < 10; i++) assert.equal((await p.patch()).ok, true);
  const before = p.forwarded.length;
  const blocked = await p.patch();
  assert.equal(blocked.errorCode, 'DELEGATE_REQUIRED');
  assert.match(blocked.message, /op:"delegate", brief/);
  assert.equal(p.forwarded.length, before, '被转交的调用没有执行');
  for (const op of ['read', 'delegate', 'cancel', 'undo'])
    assert.equal((await p.call('compose_episode', { action: 'edit', cutPlan: { op } })).ok, true);
  for (const tool of ['attach_media', 'record_review', 'inspect_review_media', 'record_generation'])
    assert.equal((await p.call(tool, {})).ok, true, tool);
  const waited = await p.call('compose_episode', { action: 'edit', cutPlan: { op: 'delegate', id: 'delegate:1' } });
  assert.doesNotMatch(waited.result.content[0].text, /contextBudgetAlert/);
  await p.event('did-turn-start', { sessionId: 'main' });
  assert.equal((await p.patch()).ok, true);
});

test('按单次请求的上下文判断长短，整轮累计读取不会误判', async () => {
  const row = n => ({ inputTokens: 1000, cacheReadTokens: n });
  const short = plugin(open);
  await short.event('did-turn-end', { sessionId: 'main', usage: { cacheReadTokens: 9e6, requests: [row(40000), { ...row(500000), agentRole: 'subagent' }] } });
  for (let i = 0; i < 6; i++) assert.equal((await short.patch()).ok, true);
  const long = plugin({ ...open, active: 'delegate:abc' });
  await long.event('did-turn-end', { sessionId: 'main', usage: { requests: [row(150000)] } });
  for (let i = 0; i < 4; i++) assert.equal((await long.patch()).ok, true);
  assert.match((await long.patch()).message, /id:"delegate:abc", waitMs:45000/);
  for (let i = 0; i < 3; i++) assert.equal((await long.call('prepare_generation', { shot: i + 1 })).ok, true);
  assert.equal((await long.call('prepare_generation', { shot: 4 })).errorCode, 'DELEGATE_REQUIRED');
});

test('独立任务、只提醒、无法派发或服务断开时都照常执行', async () => {
  for (const [gate, ctx] of [[open, { task_kind: 'plugin_task' }], [open, { is_subagent: true }],
    [{ ...open, enforce: false }], [{ ...open, available: false }], [null]]) {
    const p = plugin(gate);
    for (let i = 0; i < 14; i++) assert.equal((await p.patch(ctx)).ok, true);
  }
});

test('独立任务读回总结并归档，读不到总结也算完成', async () => {
  for (const readable of [true, false]) {
    const archived = [];
    const p = plugin(open, {
      capabilities: async () => ({ operations: ['create', 'get', 'send', 'getRun', 'readMessages', 'archive'] }),
      getRun: async () => ({ status: 'completed', outputMessageId: 'm1' }),
      readMessages: async () => readable ? { items: [{ id: 'm1', role: 'assistant', content: '已导出' }] } : { items: [] },
      archive: async a => { archived.push(a.taskId); }
    });
    await p.pump({ kind: 'delegate', projectId: 'p1', planId: 'delegate:1', key: 'k', phase: 'watch', taskId: 't1', runId: 'r1', archiveOnDone: true });
    assert.deepEqual(archived, ['t1']);
    assert.equal(p.acks[0].status, 'completed');
    assert.equal(p.acks[0].output, readable ? '已导出' : '');
    assert.equal(p.acks[0].error, undefined);
  }
});
