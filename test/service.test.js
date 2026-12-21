import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startService } from '../apps/service/server.js';
import { openWorkspace } from '../apps/service/workspace.js';
import { writeServiceFile } from '../apps/service/launcher.js';
import { openProject } from '../packages/project/index.js';

const board = '# 第一集 分镜\r\n\r\n## S001\n全景，雨夜码头。\n\n## S002\n近景：「别动。」\n';

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-svc-'));
  const home = path.join(dir, 'home');
  const service = await startService({ home, port: 0, pollMs: 50 });
  t.after(async () => { await service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = service.workspace.addHost('test-agent');
  let rpcId = 0;

  async function mcp(method, params) {
    const res = await fetch(service.url + '/mcp', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params })
    });
    assert.equal(res.status, 200);
    return (await res.json()).result;
  }
  const tool = async (name, args) => {
    const result = await mcp('tools/call', { name, arguments: args });
    return { ok: !result.isError, data: result.structuredContent };
  };

  // Browser: one-time ticket -> session cookie.
  async function browser(projectId, episode) {
    const link = new URL(service.mintTicket({ projectId, episode }).url);
    const res = await fetch(link, { redirect: 'manual' });
    assert.equal(res.status, 303);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(link, { redirect: 'manual' })).status, 403, '链接只能用一次');
    return async (route, body) => {
      const res = await fetch(service.url + route, {
        method: body ? 'POST' : 'GET',
        headers: { cookie, origin: service.url, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined
      });
      return { status: res.status, data: await res.json() };
    };
  }
  return { dir, home, service, token, mcp, tool, browser };
}

test('工作台首页引用的本地插画可由静态服务直接加载', async t => {
  const { service } = await setup(t);
  const home = await fetch(service.url + '/');
  assert.equal(home.status, 200);
  const csp = home.headers.get('content-security-policy') || '';
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /media-src 'self' data: blob:/);
  assert.match(csp, /img-src 'self' data: blob:/);
  const sheet = await fetch(service.url + '/style.css');
  assert.equal(sheet.status, 200);
  const css = await sheet.text();
  const images = new Set([...css.matchAll(/url\(\s*['"]?(\/[^'")]+\.svg)['"]?\s*\)/g)].map(match => match[1]));
  for (const name of ['backlot', 'last-tram', 'next-door']) assert.ok(images.has(`/${name}.svg`));
  for (const src of images) {
    const response = await fetch(service.url + src);
    assert.equal(response.status, 200, src);
    assert.match(response.headers.get('content-type'), /^image\/svg\+xml/);
    assert.match(await response.text(), /<svg\b/);
  }
});

test('通用 MCP 客户端可打开首页，送审后得到浏览器审核链接', async t => {
  const { dir, mcp, tool } = await setup(t);
  const { writingGuide } = await import('../packages/production/guides.js');
  const init = await mcp('initialize', { protocolVersion: '2025-06-18' });
  assert.doesNotMatch(init.instructions, /ghost_call/);
  const { tools } = await mcp('tools/list');
  const open = tools.find(item => item.name === 'open_workbench');
  assert.ok(!open.inputSchema.required?.includes('projectId'));
  const home = await tool('open_workbench', {});
  assert.equal((await fetch(home.data.url)).status, 200);

  const created = await tool('manage_project', { action: 'create', path: path.join(dir, '试映') });
  const { projectId } = created.data;
  const draft = await tool('save_content', {
    kind: 'outline', projectId, value: writingGuide('outline').example, expectedBase: null, operationId: 'draft'
  });
  const review = await tool('complete_task', {
    action: 'submit_for_review', projectId, type: 'content', versionId: draft.data.id
  });
  assert.ok(review.ok);
  assert.match(review.data.guidance.message, /resultCard\.workbench\.url/);
  const page = await fetch(review.data.resultCard.workbench.url, { redirect: 'manual' });
  assert.equal(page.status, 303);
});

test('Agent 经 MCP 提交分镜，网页采纳，Agent 读回同一版本', async t => {
  const { dir, mcp, tool, browser } = await setup(t);
  const init = await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(init.serverInfo.name, 'openbacklot');
  const names = (await mcp('tools/list')).tools.map(x => x.name);
  assert.ok(names.includes('save_content') && names.includes('get_content') && names.includes('manage_tasks'));
  assert.equal(names.length, 20, 'MCP tools/list 收口为 20 个高内聚工具');
  assert.ok(names.includes('approve_version'), '提供记录用户明确确认的采纳接口');

  const created = await tool('manage_project', { action: 'create',  path: path.join(dir, '破狼'), title: '破狼' });
  assert.ok(created.ok);
  const { projectId } = created.data;

  const empty = await tool('get_content', { kind: 'board',  projectId, episode: 1 });
  assert.equal(empty.data.accepted, null);

  const submitted = await tool('save_content', { kind: 'board',  projectId, episode: 1, content: board, expectedBase: null, operationId: 'op-1' });
  assert.ok(submitted.ok);
  assert.equal(submitted.data.state, 'candidate');
  assert.equal(submitted.data.source, 'agent:test-agent');
  const retry = await tool('save_content', { kind: 'board',  projectId, episode: 1, content: board, expectedBase: null, operationId: 'op-1' });
  assert.equal(retry.data.id, submitted.data.id, '重复请求返回同一版本');
  const reused = await tool('save_content', { kind: 'board',  projectId, episode: 1, content: '别的', expectedBase: null, operationId: 'op-1' });
  assert.equal(reused.data.error.code, 'OPERATION_REUSED');

  const link = await tool('open_workbench', { projectId, episode: 1 });
  assert.match(link.data.url, /^http:\/\/127\.0\.0\.1:\d+\/\?ticket=/);

  const web = await browser(projectId, 1);
  const seen = await web(`/api/projects/${projectId}/episodes/1/board`);
  assert.equal(seen.data.revisions[0].id, submitted.data.id);
  assert.equal(seen.data.revisions[0].state, 'candidate');
  const approved = await web(`/api/projects/${projectId}/revisions/${submitted.data.id}/approve`,
    { expectedCurrent: null, operationId: 'web-1' });
  assert.equal(approved.status, 200);
  assert.equal(approved.data.state, 'accepted');

  const readBack = await tool('get_content', { kind: 'board',  projectId, episode: 1 });
  assert.equal(readBack.data.accepted.id, submitted.data.id);
  assert.equal(readBack.data.accepted.digest, submitted.data.digest);
  assert.equal(readBack.data.accepted.content, board, '逐字读回，含 CRLF');
  assert.equal(fs.readFileSync(path.join(dir, '破狼', '03-分集', 'E001', '分镜.md'), 'utf8'), board);

  const events = await web(`/api/projects/${projectId}/events?after=0`);
  assert.deepEqual(events.data.map(e => [e.type, e.revision, e.actor]),
    [['candidate', submitted.data.id, 'agent:test-agent'], ['accepted', submitted.data.id, 'user:web']]);
});

test('网页与 Agent 同时改稿：先采纳者生效，另一份返回冲突和当前版本', async t => {
  const { dir, tool, browser } = await setup(t);
  const { projectId } = (await tool('manage_project', { action: 'create',  path: path.join(dir, '冲突') })).data;
  const first = (await tool('save_content', { kind: 'board',  projectId, episode: 1, content: '一稿', expectedBase: null, operationId: 'a' })).data;
  const web = await browser(projectId, 1);
  await web(`/api/projects/${projectId}/revisions/${first.id}/approve`, { operationId: 'w1' });

  const agentEdit = (await tool('save_content', { kind: 'board',  projectId, episode: 1, content: 'Agent 二稿', expectedBase: first.id, operationId: 'b' })).data;
  const webEdit = (await web(`/api/projects/${projectId}/episodes/1/board`, { content: '网页二稿', expectedBase: first.id, operationId: 'w2' })).data;
  assert.equal(webEdit.source, 'user:web');

  assert.equal((await web(`/api/projects/${projectId}/revisions/${webEdit.id}/approve`, { expectedCurrent: first.id })).status, 200);
  const late = await web(`/api/projects/${projectId}/revisions/${agentEdit.id}/approve`, { expectedCurrent: first.id });
  assert.equal(late.status, 409);
  assert.equal(late.data.error.details.current, webEdit.id);
  assert.equal(late.data.error.details.candidate, agentEdit.id);

  const stale = await tool('save_content', { kind: 'board',  projectId, episode: 1, content: 'Agent 三稿', expectedBase: first.id, operationId: 'c' });
  assert.equal(stale.data.error.code, 'CONFLICT');
  assert.equal(stale.data.error.details.current, webEdit.id);

  const view = (await tool('get_content', { kind: 'board',  projectId, episode: 1 })).data;
  assert.equal(view.accepted.content, '网页二稿');
  assert.equal(view.revisions.find(r => r.id === agentEdit.id).state, 'stale');
  assert.equal(view.revisions.find(r => r.id === first.id).state, 'superseded');
});

test('访问控制：宿主不能采纳，撤销后失效，跨站与非本机 Host 被拒', async t => {
  const { dir, service, token, tool, browser } = await setup(t);
  const { projectId } = (await tool('manage_project', { action: 'create',  path: path.join(dir, '权限') })).data;
  const row = (await tool('save_content', { kind: 'board',  projectId, episode: 1, content: 'x', expectedBase: null, operationId: 'p' })).data;

  const agentApprove = await fetch(`${service.url}/api/projects/${projectId}/revisions/${row.id}/approve`, {
    method: 'POST', headers: { authorization: 'Bearer ' + token }, body: '{}' });
  assert.equal(agentApprove.status, 403);

  assert.equal((await fetch(service.url + '/api/projects')).status, 401);
  // fetch drops a custom Host header; use a raw request to simulate DNS rebinding.
  const rebinding = await new Promise((resolve, reject) => {
    const { port } = new URL(service.url);
    http.get({ host: '127.0.0.1', port, path: '/api/health', headers: { host: 'evil.example:' + port } },
      res => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(rebinding, 403);

  const web = await browser(projectId, 1);
  const cookieRes = await fetch(new URL(service.mintTicket().url), { redirect: 'manual' });
  const cookie = cookieRes.headers.get('set-cookie').split(';')[0];
  const crossSite = await fetch(`${service.url}/api/projects/${projectId}/revisions/${row.id}/approve`, {
    method: 'POST', headers: { cookie, origin: 'http://evil.example' }, body: '{}' });
  assert.equal(crossSite.status, 403);
  assert.equal((await web(`/api/projects/${projectId}`)).status, 200);

  service.workspace.revokeHost('test-agent');
  const revoked = await fetch(service.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  assert.equal(revoked.status, 401);
});

test('网页可从断点续读事件流', async t => {
  const { dir, service, tool } = await setup(t);
  const { projectId } = (await tool('manage_project', { action: 'create',  path: path.join(dir, '事件') })).data;
  await tool('save_content', { kind: 'board',  projectId, episode: 1, content: '甲', expectedBase: null, operationId: 'e1' });
  const cookie = (await fetch(new URL(service.mintTicket().url), { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const controller = new AbortController();
  const res = await fetch(`${service.url}/api/projects/${projectId}/events`, {
    headers: { cookie, accept: 'text/event-stream', 'last-event-id': '1' }, signal: controller.signal });
  const reader = res.body.getReader();
  await tool('save_content', { kind: 'board',  projectId, episode: 2, content: '乙', expectedBase: null, operationId: 'e2' });
  let text = '';
  while (!text.includes('id: 2')) text += new TextDecoder().decode((await reader.read()).value);
  controller.abort();
  assert.ok(!text.includes('id: 1\n'), '已读过的事件不重发');
  assert.match(text, /"target":"03-分集\/E002\/分镜.md"/);
});

test('stdio MCP 入口转接到同一服务，并能读回 0.1.0 建的作品', async t => {
  const { dir, home, service, token } = await setup(t);
  writeServiceFile(openWorkspace(home), { url: service.url, pid: process.pid, adminKey: service.adminKey });
  // A work made by the 0.1.0 CLI: its schema is upgraded on open.
  const root = path.join(dir, '旧作');
  const { createProject } = await import('../packages/project/index.js');
  createProject(root);
  const old = openProject(root);
  const accepted = old.approveBoard(old.submitBoard(1, Buffer.from('旧分镜')).id);
  old.close();

  const entry = fileURLToPath(new URL('../bin/openbacklot.js', import.meta.url));
  const child = spawn(process.execPath, ['--no-warnings', entry, 'mcp'], {
    env: { ...process.env, OPENBACKLOT_HOME: home, OPENBACKLOT_TOKEN: token }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const replies = [];
  let buffer = '';
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) { replies.push(JSON.parse(buffer.slice(0, at))); buffer = buffer.slice(at + 1); }
  });
  const ask = async (id, method, params) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    for (let i = 0; i < 200 && !replies.some(r => r.id === id); i++) await new Promise(r => setTimeout(r, 25));
    return replies.find(r => r.id === id);
  };
  assert.equal((await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stdio', version: '1' } })).result.serverInfo.name, 'openbacklot');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const opened = (await ask(2, 'tools/call', { name: 'manage_project', arguments: { action: 'open',  path: root } })).result.structuredContent;
  const read = (await ask(3, 'tools/call', { name: 'get_content', arguments: { kind: 'board',  projectId: opened.projectId, episode: 1 } })).result.structuredContent;
  assert.equal(read.accepted.id, accepted.id);
  assert.equal(read.accepted.content, '旧分镜');
  assert.equal(replies.length, 3, '通知没有回复');
});

test('whoami 返回宿主平台且 SSE after=latest 只推后续事件', async t => {
  const { dir, service, tool } = await setup(t);
  const { projectId } = (await tool('manage_project', { action: 'create',  path: path.join(dir, '最新事件') })).data;
  await tool('save_content', { kind: 'board',  projectId, episode: 1, content: '旧一', expectedBase: null, operationId: 'l1' });
  const cookie = (await fetch(new URL(service.mintTicket().url), { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];

  const whoRes = await fetch(`${service.url}/api/whoami`, { headers: { cookie } });
  const who = await whoRes.json();
  assert.equal(who.platform, process.platform);

  const controller = new AbortController();
  const res = await fetch(`${service.url}/api/projects/${projectId}/events?after=latest`, {
    headers: { cookie, accept: 'text/event-stream' }, signal: controller.signal
  });
  const reader = res.body.getReader();
  await tool('save_content', { kind: 'board',  projectId, episode: 2, content: '新二', expectedBase: null, operationId: 'l2' });
  let text = '';
  while (!text.includes('E002')) text += new TextDecoder().decode((await reader.read()).value);
  controller.abort();
  assert.ok(!text.includes('E001'), 'after=latest 不重放历史事件');
  assert.match(text, /id: \d+\nevent: ready\ndata: \{"seq":\d+\}/, 'after=latest 下发带 id 和 data 的 ready 事件以便断线续读');
  assert.match(text, /"target":"03-分集\/E002\/分镜.md"/);
});
