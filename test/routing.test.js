import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { startService } from '../apps/service/server.js';

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-route-'));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  let rpc = 0;
  const host = token => async (name, args) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }) });
    const { result } = await res.json();
    return result.isError ? { error: result.structuredContent.error } : result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + route, { method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  const cindyToken = svc.workspace.addHost('cindy');
  const cindy = host(cindyToken);
  const codex = host(svc.workspace.addHost('codex'));
  const { projectId } = (await web('/api/projects/create', { path: path.join(dir, '破狼') })).data;
  return { svc, cindy, cindyToken, codex, web, projectId, dir };
}

const gpt = { id: 'byok-1/gpt-image-2', providerId: 'byok-1', name: 'GPT Image 2', location: 'cloud' };
const seedance = { id: 'ark/seedance', providerId: 'ark', name: 'Seedance', location: 'cloud' };
const report = (extra = {}) => ({ host: 'Cindy', executionLocation: 'local', supports: { sessionClaim: true }, ...extra });

test('默认创作 Agent：网页任务指派给选定宿主，其他宿主领取被拒，等待原因点名', async t => {
  const { cindy, codex, web, projectId } = await setup(t);
  await codex('manage_project', { action: 'list', }); // codex online
  assert.equal((await web('/api/routing', { scope: 'workspace', capability: 'agent', value: { host: 'cindy' } })).status, 200);

  const task = (await web(`/api/projects/${projectId}/tasks`, { episode: 1, instructions: '写' })).data;
  assert.equal(task.assignee, 'cindy');
  assert.equal(task.waiting.reason, 'waiting_host');
  assert.match(task.waiting.message, /等待本机 Cindy 插件连接/);

  const stolen = await codex('manage_tasks', { action: 'claim',  projectId, taskId: task.id });
  assert.equal(stolen.error.code, 'TASK_ROUTED');
  assert.equal((await codex('manage_tasks', { action: 'claim',  projectId })).task, null, '自动领取跳过指派给别人的任务');
  assert.equal((await cindy('manage_tasks', { action: 'claim',  projectId })).task.id, task.id);

  // A project override wins over the workspace default for new tasks.
  await web('/api/routing', { scope: 'project', projectId, capability: 'agent', value: { host: 'codex' } });
  assert.equal((await web(`/api/projects/${projectId}/tasks`, { episode: 2, instructions: '写' })).data.assignee, 'codex');
});

test('媒体环节：未配置、严格本地、模型下架、其他宿主各自给出原因与设置入口；授权后返回 Cindy 调用参数', async t => {
  const { cindy, codex, web, projectId } = await setup(t);
  const missing = await cindy('manage_project', { action: 'routing',  projectId, capability: 'review' });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'ROUTE_MISSING');
  assert.match(missing.settings.cindy, /OpenBacklot/);

  // Before the host reports any catalog, the choice cannot be verified.
  await web('/api/routing', { scope: 'workspace', capability: 'image', value: { method: 'host-model', host: 'cindy', modelId: gpt.id, providerId: gpt.providerId } });
  assert.equal((await cindy('manage_project', { action: 'routing',  projectId, capability: 'image' })).code, 'ROUTE_UNVERIFIED');

  await cindy('report_host', report({ catalog: { image: [gpt], video: [seedance] } }));
  const blocked = await cindy('manage_project', { action: 'routing',  projectId, capability: 'image' });
  assert.equal(blocked.code, 'PRIVACY_BLOCKED', '项目默认严格本地');
  assert.equal(blocked.provider, 'cindy:byok-1');
  assert.equal(blocked.route.modelId, gpt.id, '被拦下的结果仍说明是哪个选择');
  assert.equal((await web('/api/routing?projectId=' + projectId)).data.effective.image.route.providerId, 'byok-1');

  await web(`/api/projects/${projectId}/grants`, { capability: 'image', provider: 'cindy:byok-1' });
  const ok = await cindy('manage_project', { action: 'routing',  projectId, capability: 'image' });
  assert.equal(ok.ok, true);
  assert.equal(ok.source, 'workspace');
  assert.equal(ok.chain, 'cindy → GPT Image 2 → 云端生成');
  assert.deepEqual(ok.call, { tool: 'mcp__cindy__media', action: 'prepare', capability: 'image.generate', model_id: gpt.id, provider_id: gpt.providerId });

  assert.equal((await codex('manage_project', { action: 'routing',  projectId, capability: 'image' })).code, 'ROUTE_OTHER_HOST');

  // Grant is per use: video to the same provider is still blocked.
  await web('/api/routing', { scope: 'project', projectId, capability: 'video', value: { method: 'host-model', host: 'cindy', modelId: seedance.id, providerId: seedance.providerId } });
  assert.equal((await cindy('manage_project', { action: 'routing',  projectId, capability: 'video' })).code, 'PRIVACY_BLOCKED');

  // The host stops offering the model: the next resolve says so instead of switching.
  await cindy('report_host', report({ catalog: { image: [] } }));
  const gone = await cindy('manage_project', { action: 'routing',  projectId, capability: 'image' });
  assert.equal(gone.code, 'ROUTE_UNAVAILABLE');
  assert.match(gone.reason, /不在 cindy 最近上报的出图模型目录/);
  // A report without a catalog keeps the last one.
  await cindy('report_host', report());
  assert.deepEqual((await web('/api/routing')).data.catalogs.cindy.video.models.map(m => m.id), [seedance.id]);

  // Manual steps exist only where a person can do the work.
  assert.equal((await web('/api/routing', { scope: 'workspace', capability: 'voice', value: { method: 'manual' } })).status, 200);
  assert.equal((await cindy('manage_project', { action: 'routing',  projectId, capability: 'voice' })).chain, '人工导入音轨');
  assert.equal((await web('/api/routing', { scope: 'workspace', capability: 'image', value: { method: 'manual' } })).status, 400);
});

test('未配置出图/出片/配音时回退到 Agent 的 mivo-tool MCP：受材料授权约束，可关闭、可显式选择，任务快照固定', async t => {
  const { cindy, codex, web, projectId } = await setup(t);
  const view = (await web('/api/routing')).data;
  assert.deepEqual(view.fallback.value, { server: 'mivo-tool' }, '默认回退到 mivo-tool');
  assert.equal(view.effective.video.source, 'fallback');
  assert.equal(view.effective.video.needsGrant, true);
  assert.equal(view.effective.review.code, 'ROUTE_MISSING', '实片审查不回退');

  const blocked = await cindy('manage_project', { action: 'routing',  projectId, capability: 'video' });
  assert.equal(blocked.code, 'PRIVACY_BLOCKED');
  assert.equal(blocked.provider, 'mcp:mivo-tool');
  assert.equal(blocked.route.method, 'agent-mcp');

  await web(`/api/projects/${projectId}/grants`, { capability: 'video', provider: 'mcp:mivo-tool' });
  const ok = await codex('manage_project', { action: 'routing',  projectId, capability: 'video' });
  assert.equal(ok.ok, true, '任何宿主都用自己会话里的 MCP');
  assert.equal(ok.source, 'fallback');
  assert.equal(ok.chain, '当前 Agent → MCP mivo-tool → 云端生成');
  assert.equal(ok.call.kind, 'agent-mcp');
  assert.equal(ok.call.mediaType, 'video');
  assert.match(ok.call.steps[2], /invoke_capability/);
  assert.match(ok.call.ifMissing, /暂停这一步/);
  assert.equal((await cindy('manage_project', { action: 'routing',  projectId, capability: 'voice' })).code, 'PRIVACY_BLOCKED', '授权按环节分开');

  // A claimed task keeps the fallback it was claimed with.
  const task = (await web(`/api/projects/${projectId}/tasks`, { episode: 1, instructions: '出片' })).data;
  await cindy('manage_tasks', { action: 'claim',  projectId, taskId: task.id });
  assert.equal((await web('/api/routing', { scope: 'workspace', capability: 'fallback', value: { disabled: true } })).status, 200);
  assert.equal((await cindy('manage_project', { action: 'routing',  projectId, capability: 'video' })).code, 'ROUTE_MISSING', '关闭回退后新任务要配置');
  assert.equal((await cindy('manage_project', { action: 'routing',  projectId, capability: 'video', taskId: task.id })).source, 'fallback', '已领取任务沿用快照');

  // A configured model wins over the fallback; mivo-tool can also be chosen explicitly.
  await web('/api/routing', { scope: 'workspace', capability: 'fallback', value: null });
  await web('/api/routing', { scope: 'project', projectId, capability: 'image', value: { method: 'agent-mcp', server: 'mivo-tool' } });
  assert.equal((await web('/api/routing?projectId=' + projectId)).data.effective.image.source, 'project');
  assert.equal((await web('/api/routing', { scope: 'workspace', capability: 'review', value: { method: 'agent-mcp', server: 'mivo-tool' } })).status, 400, '实片审查不能交给 MCP');
  assert.equal((await web('/api/routing', { scope: 'project', projectId, capability: 'fallback', value: { server: 'x' } })).status, 400, '回退只在工作区一级');
});

test('本次指定优先；任务领取后固定配置，之后改设置只影响新任务', async t => {
  const { cindy, web, projectId } = await setup(t);
  const other = { id: 'byok-1/gpt-image-1', providerId: 'byok-1', name: 'GPT Image 1', location: 'cloud' };
  await cindy('report_host', report({ catalog: { image: [gpt, other] } }));
  await web(`/api/projects/${projectId}/grants`, { capability: 'image', provider: 'cindy:byok-1' });
  await web('/api/routing', { scope: 'workspace', capability: 'image', value: { method: 'host-model', host: 'cindy', modelId: gpt.id, providerId: gpt.providerId } });

  const task = (await web(`/api/projects/${projectId}/tasks`, { episode: 1, instructions: '出图' })).data;
  const claim = await cindy('manage_tasks', { action: 'claim',  projectId, taskId: task.id });
  assert.equal(claim.task.routing.image.modelId, gpt.id);

  await web('/api/routing', { scope: 'workspace', capability: 'image', value: { method: 'host-model', host: 'cindy', modelId: other.id, providerId: other.providerId } });
  assert.equal((await cindy('manage_project', { action: 'routing',  projectId, capability: 'image', taskId: task.id })).route.modelId, gpt.id, '已领取任务沿用快照');
  assert.equal((await cindy('manage_project', { action: 'routing',  projectId, capability: 'image' })).route.modelId, other.id, '新任务用新设置');

  const call = await cindy('manage_project', { action: 'routing',  projectId, capability: 'image', taskId: task.id,
    override: { method: 'host-model', host: 'cindy', modelId: other.id, providerId: other.providerId } });
  assert.equal(call.source, 'call');
  assert.equal(call.route.modelId, other.id);
});

test('只有本机用户能改设置和材料授权；宿主只能读', async t => {
  const { svc, web, projectId } = await setup(t);
  const token = svc.workspace.addHost('dsh');
  const hostWrite = await fetch(svc.url + '/api/routing', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ scope: 'workspace', capability: 'agent', value: { host: 'dsh' } }) });
  assert.equal(hostWrite.status, 403);
  const hostGrant = await fetch(`${svc.url}/api/projects/${projectId}/grants`, { method: 'POST', headers: { authorization: 'Bearer ' + token },
    body: JSON.stringify({ capability: 'image', provider: 'dsh:x' }) });
  assert.equal(hostGrant.status, 403);
  assert.equal((await web('/api/routing', { scope: 'workspace', capability: 'agent', value: { host: 'nobody' } })).status, 400, '不能选未登记的宿主');
  const view = (await web('/api/routing?projectId=' + projectId)).data;
  assert.deepEqual(Object.keys(view.effective), ['agent', 'image', 'video', 'voice', 'review']);
  assert.equal(view.effective.review.code, 'ROUTE_MISSING');
});

test('非 Cindy 宿主在未配置或未上报目录时收到平台无关的引导', async t => {
  const { codex, web, projectId } = await setup(t);
  const missing = await codex('manage_project', { action: 'routing',  projectId, capability: 'review' });
  assert.equal(missing.code, 'ROUTE_MISSING');
  assert.match(missing.nextStep, /open_workbench/);
  assert.doesNotMatch(missing.nextStep, /Cindy → 插件/);

  await web('/api/routing', { scope: 'workspace', capability: 'image', value: { method: 'host-model', host: 'codex', modelId: gpt.id, providerId: gpt.providerId } });
  const unverified = await codex('manage_project', { action: 'routing',  projectId, capability: 'image' });
  assert.equal(unverified.code, 'ROUTE_UNVERIFIED');
  assert.match(unverified.nextStep, /上报模型目录/);
  assert.doesNotMatch(unverified.nextStep, /Cindy → 插件/);
});

test('Agent 与用户可同步 mivo-tool 真实能力清单，供设置页与向导下拉选择使用', async t => {
  const { cindy, codex, web, projectId } = await setup(t);
  await web(`/api/projects/${projectId}/grants`, { capability: 'video', provider: 'mcp:mivo-tool' });
  await web(`/api/projects/${projectId}/grants`, { capability: 'image', provider: 'mcp:mivo-tool' });

  // Before syncing MCP catalog, resolve_route prompts discover_capabilities backfill.
  const before = await cindy('manage_project', { action: 'routing',  projectId, capability: 'video' });
  assert.equal(before.ok, true);
  assert.match(before.call.steps[0], /get_routing.*mcpCapabilities/);

  // Cindy Agent calls get_routing with flat discover_capabilities output (including audio -> voice).
  const synced = await cindy('manage_project', { action: 'routing', 
    projectId,
    mcpServer: 'mivo-tool',
    mcpCapabilities: [
      { id: 'mivo-sd-25-pro', displayName: 'Seedance 2.5 Pro', modelHint: 'seedance-2.5', mediaType: 'video' },
      { id: 'mivo-sd-25-pro', displayName: 'Duplicate ignored', mediaType: 'video' },
      { capabilityId: 'mivo-tts-v2', name: 'Mivo 拟真配音 v2', mediaType: 'audio' }
    ]
  });
  assert.equal(synced.mcpCatalogs['mivo-tool'].video.length, 1);
  assert.deepEqual(synced.mcpCatalogs['mivo-tool'].video[0], {
    id: 'mivo-sd-25-pro', label: 'Seedance 2.5 Pro', modelHint: 'seedance-2.5'
  });
  assert.equal(synced.mcpCatalogs['mivo-tool'].voice[0].id, 'mivo-tts-v2');

  // External host report_host and web POST /api/routing can also update mcpCatalogs.
  const hostSynced = await codex('report_host', {
    host: 'codex', executionLocation: 'local', supports: { sessionClaim: true },
    mcpCapabilities: { image: [{ id: 'mivo-seedream-4', label: 'Seedream 4.0 Real', model: 'seedream-4.0' }] }
  });
  assert.equal(hostSynced.mcpCatalogs['mivo-tool'].image[0].id, 'mivo-seedream-4');
  assert.equal(hostSynced.mcpCatalogs['mivo-tool'].video[0].id, 'mivo-sd-25-pro');

  const webSynced = await web('/api/routing', {
    mcpServer: 'mivo-tool',
    mcpCapabilities: { voice: [{ id: 'voice-custom-1', label: '定制男声' }] }
  });
  assert.equal(webSynced.status, 200);
  assert.equal(webSynced.data.mcpCatalogs['mivo-tool'].voice[0].id, 'voice-custom-1');

  // Now cached for video: resolve_route no longer emits backfill reminder.
  const after = await cindy('manage_project', { action: 'routing',  projectId, capability: 'video' });
  assert.doesNotMatch(after.call.steps[0], /get_routing.*mcpCapabilities/);

  // Picking a synced capabilityId + modelHint persists and feeds into prepare_generation / resolve_route.
  const picked = await web('/api/routing', {
    scope: 'project', projectId, capability: 'video',
    value: { method: 'agent-mcp', server: 'mivo-tool', capabilityId: 'mivo-sd-25-pro', modelHint: 'seedance-2.5' }
  });
  assert.equal(picked.status, 200);
  assert.equal(picked.data.effective.video.route.capabilityId, 'mivo-sd-25-pro');
  assert.equal(picked.data.effective.video.route.modelHint, 'seedance-2.5');
});

test('Cindy 设置页只保留连接开关，模型交由控制台或对话维护', async () => {
  const byId = new Map();
  const savedPayloads = [];
  const makeEl = tag => {
    const node = {
      tagName: String(tag).toUpperCase(),
      children: [],
      listeners: {},
      style: {},
      hidden: false,
      className: '',
      _value: '',
      get value() {
        if (this.tagName === 'SELECT' && !this._value && this.children.length) {
          const sel = this.children.find(c => c.selected) || this.children[0];
          return sel?.value ?? '';
        }
        return this._value;
      },
      set value(v) { this._value = v; },
      append(...nodes) {
        for (const n of nodes) if (n != null) this.children.push(n);
      },
      replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
      addEventListener(ev, fn) { (this.listeners[ev] ??= []).push(fn); },
      dispatchEvent(ev) { for (const fn of this.listeners[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click' }); },
      focus() {}
    };
    return node;
  };
  for (const id of ['state', 'title', 'intro', 'foot', 'reload', 'error', 'rows']) {
    const el = makeEl('div');
    el.id = id;
    byId.set(id, el);
  }
  const latestPayload = () => ({ lanAccess: false });

  class FakeChannel {
    postMessage(msg) {
      if (msg.type !== 'req') return;
      if (msg.action === 'catalog') {
        queueMicrotask(() => this.onmessage?.({ data: { type: 'res', reqId: msg.reqId, ok: true, result: { ok: true } } }));
      } else if (msg.action === 'load') {
        queueMicrotask(() => this.onmessage?.({ data: { type: 'res', reqId: msg.reqId, ok: true, result: latestPayload() } }));
      } else if (msg.action === 'save') {
        savedPayloads.push(msg.payload);
        const next = { lanAccess: msg.payload.value };
        queueMicrotask(() => this.onmessage?.({ data: { type: 'res', reqId: msg.reqId, ok: true, result: next } }));
      }
    }
  }

  const code = fs.readFileSync(path.resolve('plugins/cindy/settings.js'), 'utf8');
  vm.runInNewContext(code, {
    navigator: { language: 'zh-CN' },
    document: { getElementById: id => byId.get(id), createElement: makeEl, addEventListener: () => {}, hidden: false },
    crypto: { randomUUID: () => 'id-' + Math.random() },
    BroadcastChannel: FakeChannel,
    fetch: async url => ({
      ok: true,
      json: async () => url === '/app-context' ? { context: { uiLocale: 'zh-CN' } } : { ok: true, models: [] }
    }),
    setInterval, clearInterval, queueMicrotask
  });
  await new Promise(r => setTimeout(r, 30));

  const rows = byId.get('rows').children;
  assert.equal(rows.length, 1);
  assert.match(byId.get('intro').textContent, /控制台.*Agent/);
  const select = rows[0].children[0].children[1];
  assert.equal(select.value, 'off');
  select.value = 'on';
  select.dispatchEvent({ type: 'change' });
  await new Promise(r => setImmediate(r));
  assert.deepEqual(JSON.parse(JSON.stringify(savedPayloads)), [{ capability: 'lanAccess', value: true }]);
});

test('插件设置页支持一键打开本机控制台、手机扫码登录二维码与注销全部设备', async () => {
  const byId = new Map();
  const actions = [];
  const makeEl = tag => {
    const node = {
      tagName: tag.toUpperCase(),
      attrs: {},
      children: [],
      listeners: {},
      textContent: '',
      className: '',
      disabled: false,
      hidden: false,
      style: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      append(...nodes) { for (const n of nodes) if (n != null) this.children.push(n); },
      replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
      addEventListener(ev, fn) { (this.listeners[ev] ??= []).push(fn); },
      dispatchEvent(ev) { for (const fn of this.listeners[ev.type] || []) fn(ev); },
      click() { this.dispatchEvent({ type: 'click' }); },
      remove() {}
    };
    return node;
  };
  for (const id of ['state', 'title', 'intro', 'foot', 'reload', 'error', 'rows']) {
    const el = makeEl('div');
    el.id = id;
    byId.set(id, el);
  }
  const findButtons = root => {
    const out = [];
    const walk = n => {
      if (!n || typeof n !== 'object') return;
      if (n.tagName === 'BUTTON') out.push(n);
      for (const c of n.children || []) walk(c);
    };
    walk(root);
    return out;
  };
  const findTag = (root, tag) => {
    if (!root || typeof root !== 'object') return null;
    if (root.tagName === tag) return root;
    for (const c of root.children || []) {
      const hit = findTag(c, tag);
      if (hit) return hit;
    }
    return null;
  };

  let activeSessions = 2;
  const payload = () => ({
    lanAccess: true,
    service: 'http://127.0.0.1:4870',
    remoteService: 'http://10.200.11.59:4870',
    activeSessions,
    sessionTtlDays: 30
  });

  class FakeChannel {
    postMessage(msg) {
      if (msg.type !== 'req') return;
      actions.push(msg.action);
      if (msg.action === 'catalog') {
        queueMicrotask(() => this.onmessage?.({ data: { type: 'res', reqId: msg.reqId, ok: true, result: { ok: true } } }));
      } else if (msg.action === 'load') {
        queueMicrotask(() => this.onmessage?.({ data: { type: 'res', reqId: msg.reqId, ok: true, result: payload() } }));
      } else if (msg.action === 'mintTicket') {
        queueMicrotask(() => this.onmessage?.({ data: { type: 'res', reqId: msg.reqId, ok: true, result: {
          ok: true,
          url: 'http://127.0.0.1:4870/?ticket=abc',
          remoteUrl: 'http://10.200.11.59:4870/?ticket=abc',
          expiresInSeconds: 300,
          sessionTtlDays: 30,
          qr: { size: 3, rows: ['101', '010', '101'] }
        } } }));
      } else if (msg.action === 'openWorkbench') {
        queueMicrotask(() => this.onmessage?.({ data: { type: 'res', reqId: msg.reqId, ok: true, result: {
          ok: true, launched: true, url: 'http://127.0.0.1:4870/?ticket=xyz', expiresInSeconds: 300, sessionTtlDays: 30
        } } }));
      } else if (msg.action === 'revokeSessions') {
        const prev = activeSessions;
        activeSessions = 0;
        queueMicrotask(() => this.onmessage?.({ data: { type: 'res', reqId: msg.reqId, ok: true, result: { ...payload(), revoked: prev } } }));
      }
    }
  }

  const timers = [];
  const code = fs.readFileSync(path.resolve('plugins/cindy/settings.js'), 'utf8');
  vm.runInNewContext(code, {
    navigator: { language: 'zh-CN' },
    document: {
      getElementById: id => byId.get(id),
      createElement: makeEl,
      createElementNS: (_ns, tag) => makeEl(tag),
      addEventListener: () => {},
      hidden: false
    },
    crypto: { randomUUID: () => 'id-' + Math.random() },
    BroadcastChannel: FakeChannel,
    fetch: async url => ({
      ok: true,
      json: async () => url === '/app-context' ? { context: { uiLocale: 'zh-CN' } } : { ok: true, models: [] }
    }),
    setInterval: (fn, ms) => { const t = setInterval(fn, ms); timers.push(t); return t; },
    clearInterval,
    setTimeout,
    queueMicrotask
  });
  await new Promise(r => setTimeout(r, 30));

  try {
    const rowsEl = byId.get('rows');
    assert.equal(rowsEl.children.length, 2);

    // Click "手机扫码登录" -> renders SVG QR code
    const qrBtn = findButtons(rowsEl).find(b => b.textContent === '手机扫码登录');
    assert.ok(qrBtn);
    qrBtn.click();
    await new Promise(r => setTimeout(r, 20));
    const svg = findTag(rowsEl, 'SVG');
    assert.ok(svg);
    assert.equal(svg.attrs.viewBox, '0 0 11 11');
    assert.ok(actions.includes('mintTicket'));

    // Click "打开本机控制台"
    const openBtn = findButtons(rowsEl).find(b => b.textContent === '打开本机控制台');
    assert.ok(openBtn);
    openBtn.click();
    await new Promise(r => setTimeout(r, 20));
    assert.ok(actions.includes('openWorkbench'));

    // Click "注销全部设备" -> clears QR and disables revoke button
    const revokeBtn = findButtons(rowsEl).find(b => b.textContent === '注销全部设备');
    assert.ok(revokeBtn && !revokeBtn.disabled);
    revokeBtn.click();
    await new Promise(r => setTimeout(r, 20));
    assert.ok(actions.includes('revokeSessions'));
    assert.equal(findTag(rowsEl, 'SVG'), null);
    const revokeBtnAfter = findButtons(rowsEl).find(b => b.textContent === '注销全部设备');
    assert.equal(revokeBtnAfter.disabled, true);
  } finally {
    for (const t of timers) clearInterval(t);
  }
});

test('插件运行时无需设置页即可同步默认模型，单项失败不抹除旧目录', async () => {
  const calls = [];
  const context = {
    BroadcastChannel: class {},
    cindy: { onHostMessage() {}, node: { async request({ params }) {
      calls.push(params);
      return { ok: true, result: { structuredContent: {} } };
    } } },
    fetch: async url => {
      if (!url.endsWith('type=image')) throw Error('目录暂不可用');
      return { ok: true, json: async () => ({ ok: true, models: [{ ...gpt, id: 'other' }, gpt],
        defaultModelId: gpt.id, defaultProviderId: gpt.providerId }) };
    }
  };
  vm.runInNewContext(fs.readFileSync('plugins/cindy/main.js', 'utf8'), context);
  await Promise.all([context.syncMediaCatalog(), context.syncMediaCatalog()]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, '_catalog_report');
  assert.equal(calls[0].arguments.catalog.image[0].id, gpt.id);
  assert.equal(calls[0].arguments.catalog.video, undefined);
});

test('Cindy 自动补齐可用工具，保留手选、主动清空及外发授权，控制台链接直达模型页', async t => {
  const { web, cindy, codex, projectId } = await setup(t);
  const data = report({ initializeDefaults: true, catalog: { image: [gpt], video: [seedance] } });
  await codex('report_host', data);
  assert.equal((await web('/api/routing')).data.workspace.image, undefined);
  await web('/api/routing', { scope: 'workspace', capability: 'voice', value: { method: 'manual' } });
  await cindy('report_host', data);
  const view = (await web('/api/routing?projectId=' + projectId)).data;
  assert.equal(view.workspace.image.value.modelId, gpt.id);
  assert.equal(view.workspace.video.value.modelId, seedance.id);
  assert.equal(view.workspace.voice.value.method, 'manual');
  assert.equal(view.workspace.review.value.method, 'agent-auto');
  assert.equal(view.workspace.agent, undefined);
  assert.equal(view.defaultKickoff.grantWorkspaceModels, false);
  assert.equal(view.effective.image.code, 'PRIVACY_BLOCKED');
  await web('/api/routing', { scope: 'workspace', capability: 'image', value: null });
  await cindy('report_host', data);
  assert.equal((await web('/api/routing')).data.workspace.image, undefined);
  const link = await cindy('open_workbench', { tab: 'settings' });
  assert.equal((await fetch(link.url, { redirect: 'manual' })).headers.get('location'), '/?view=routing');
});

test('聊天按明确指令修改媒体设置，项目覆盖与工作区隔离，拒绝扩大范围或虚构模型', async t => {
  const { cindy, web, projectId } = await setup(t);
  const request = { action: 'set_routing', operationId: 'change-route', routing: { scope: 'workspace', capability: 'voice', value: { method: 'manual' } } };
  assert.equal((await cindy('manage_project', request)).error.code, 'INVALID');
  const change = (routing, extra = {}) => cindy('manage_project', { ...request, userConfirmation: '把配音改成人工导入', routing, ...extra });
  assert.equal((await change(request.routing)).saved.method, 'manual');
  assert.equal((await change(request.routing, { projectId })).error.code, 'INVALID');
  const project = { scope: 'project', capability: 'voice', value: { method: 'agent-mcp', server: 'mivo-tool' } };
  assert.equal((await change(project, { projectId })).effective.code, 'PRIVACY_BLOCKED');
  assert.equal((await change({ ...project, value: null }, { projectId })).effective.route.method, 'manual');
  assert.equal((await change({ ...request.routing, capability: 'agent', value: { host: 'cindy' } })).error.code, 'INVALID');
  assert.equal((await change({ scope: 'workspace', capability: 'image', value: { method: 'host-model', host: 'cindy', providerId: 'missing', modelId: 'unknown' } })).error.code, 'INVALID');
  const view = (await web('/api/routing')).data;
  assert.equal(view.workspace.voice.updatedBy, 'agent:cindy');
  assert.equal(view.defaultKickoff.grantWorkspaceModels, false);
});

test('工作台生成与返修弹窗支持直接发给 Cindy Agent，并校验插件在线状态与宿主路由', async t => {
  const { svc, cindy, cindyToken, web, projectId } = await setup(t);
  const savedAssets = await cindy('save_content', {
    projectId, kind: 'assets', expectedBase: null, operationId: 'assets-dispatch',
    value: [
      { type: 'character', name: '沈知意', appearance: '冷淡眉眼' },
      { type: 'scene', name: '沈宅书房', description: '红木长书桌' },
      { type: 'style', name: '电影写实', description: '冷调自然光' }
    ]
  });
  assert.ok(savedAssets.id, JSON.stringify(savedAssets));
  const appRes = await web(`/api/projects/${projectId}/revisions/${savedAssets.id}/approve`, { operationId: 'ok-assets' });
  assert.equal(appRes.status, 200, JSON.stringify(appRes.data));

  // Offline before Cindy runner polls
  const offlineRoute = (await web('/api/routing?projectId=' + projectId)).data;
  assert.equal(offlineRoute.cindyRunner.available, false);
  const offlineSend = await web(`/api/projects/${projectId}/media/dispatch`, { asset: '沈知意', use: 'portrait' });
  assert.equal(offlineSend.status, 503);

  // Cindy runner polls -> becomes available
  const rpc = input => fetch(svc.url + '/api/cindy-runner', {
    method: 'POST', headers: { authorization: 'Bearer ' + cindyToken, 'content-type': 'application/json' }, body: JSON.stringify(input)
  }).then(r => r.json());
  assert.deepEqual(await rpc({ action: 'poll' }), { commands: [] });
  const onlineRoute = (await web('/api/routing?projectId=' + projectId)).data;
  assert.equal(onlineRoute.cindyRunner.available, true);

  // Non-Cindy default agent blocks direct send to Cindy
  await web('/api/routing', { scope: 'project', projectId, capability: 'agent', value: { host: 'codex' } });
  assert.equal((await web('/api/routing?projectId=' + projectId)).data.cindyRunner.available, false);
  const wrongHost = await web(`/api/projects/${projectId}/media/dispatch`, { asset: '沈知意', use: 'portrait' });
  assert.equal(wrongHost.status, 409);

  // Restore unset (any online host) -> direct dispatch succeeds and cycles cleanly create -> get -> send -> watch(completed)
  await web('/api/routing', { scope: 'project', projectId, capability: 'agent', value: null });
  const sent = await web(`/api/projects/${projectId}/media/dispatch`, {
    asset: '沈知意', use: 'portrait', note: '冷光侧逆光特写'
  });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal(sent.data.dispatched, true);
  assert.match(sent.data.planId, /^media:/);

  let active = await web(`/api/projects/${projectId}/tasks`);
  assert.equal(active.status, 200);
  assert.equal(active.data.runs.some(r => r.id === sent.data.planId && r.kind === 'media' && r.phase === 'create'), true);

  let cmds = (await rpc({ action: 'poll' })).commands;
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].kind, 'media');
  assert.equal(cmds[0].phase, 'create');
  assert.match(cmds[0].text, /prepare_generation.*沈知意/);
  assert.match(cmds[0].text, /冷光侧逆光特写/);

  await rpc({ action: 'ack', projectId, planId: cmds[0].planId, key: cmds[0].key, phase: 'create', taskId: 'c-task-1' });
  cmds = (await rpc({ action: 'poll' })).commands;
  assert.equal(cmds[0].phase, 'get');
  await rpc({ action: 'ack', projectId, planId: cmds[0].planId, key: cmds[0].key, phase: 'get', revision: 1 });
  cmds = (await rpc({ action: 'poll' })).commands;
  assert.equal(cmds[0].phase, 'send');
  await rpc({ action: 'ack', projectId, planId: cmds[0].planId, key: cmds[0].key, phase: 'send', runId: 'run-1' });
  cmds = (await rpc({ action: 'poll' })).commands;
  assert.equal(cmds[0].phase, 'watch');
  active = await web(`/api/projects/${projectId}/tasks`);
  assert.equal(active.data.runs.find(r => r.id === sent.data.planId)?.label, '执行中');
  await rpc({ action: 'ack', projectId, planId: cmds[0].planId, key: cmds[0].key, phase: 'watch', status: 'completed' });
  assert.deepEqual((await rpc({ action: 'poll' })).commands, []);
  active = await web(`/api/projects/${projectId}/tasks`);
  assert.equal(active.data.runs.some(r => r.id === sent.data.planId), false);

  // Stopping a media dispatch via /runs/:runId/cancel clears runner and stops polling commands
  const sent2 = await web(`/api/projects/${projectId}/media/dispatch`, {
    asset: '沈知意', use: 'portrait', note: '取消测试'
  });
  assert.equal(sent2.status, 200);
  assert.equal((await web(`/api/projects/${projectId}/tasks`)).data.runs.some(r => r.id === sent2.data.planId), true);
  const stopRes = await web(`/api/projects/${projectId}/runs/${encodeURIComponent(sent2.data.planId)}/cancel`, {});
  assert.equal(stopRes.status, 200);
  assert.equal(stopRes.data.cancelled, true);
  assert.equal((await web(`/api/projects/${projectId}/tasks`)).data.runs.some(r => r.id === sent2.data.planId), false);
  assert.deepEqual((await rpc({ action: 'poll' })).commands, []);
});
