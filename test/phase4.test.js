// 第四阶段验收（插件设计“主管计划与逐镜任务”）：
// 宿主离线显示等待；后台重启后能定位同一任务；额度用尽需用户针对该镜的新授权。
// 另覆盖：只有用户能开始计划和加额度；依赖满足才派任务；退回后带意见重派并占额度；
// 逐镜按顺序、首拍/重拍额度分开计；结果未知停在本镜。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { locate } from '../packages/media/tools.js';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const mp4 = tag => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(12), Buffer.from('mdat-' + tag.repeat(64))]).toString('base64');

async function boot(home) {
  const svc = await startService({ home, port: 0, pollMs: 50, presenceMs: 400 });
  let rpc = 0;
  const host = token => async (name, args) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }) });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, { method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  return { svc, host, web };
}
async function setup(t, name) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-' + name + '-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const ctx = { dir, home, ...(await boot(home)) };
  ctx.services = [ctx.svc];
  t.after(async () => { for (const s of ctx.services) await s.close().catch(() => {}); });
  ctx.token = ctx.svc.workspace.addHost('codex');
  ctx.agent = ctx.host(ctx.token);
  ctx.projectId = (await ctx.web('/projects/create', { path: path.join(dir, '破狼'), title: '破狼' })).data.projectId;
  ctx.P = `/projects/${ctx.projectId}`;
  ctx.restart = async () => {
    await ctx.svc.close();
    Object.assign(ctx, await boot(home));
    ctx.services.push(ctx.svc);
    ctx.agent = ctx.host(ctx.token);
  };
  return ctx;
}
const value = kind => writingGuide(kind).example;
const content = kind => kind === 'episode' ? value('episode').script : JSON.stringify(value(kind));

test('主管计划：用户开始、依赖派发、退回重派、上限、宿主离线等待、重启定位同一任务', async t => {
  const c = await setup(t, 'plan');
  const { projectId, P } = c;

  // Agent 起草；只能起草、查看、暂停，开始与上限在工作台
  const draft = await c.agent('production_plan', { projectId, action: 'propose', template: 'prepare' });
  assert.equal(draft.plan.state, 'draft', JSON.stringify(draft.error));
  assert.deepEqual(draft.steps.map(s => s.key), ['outline', 'assets', 'episode:1', 'storyboard:1']);
  assert.deepEqual(draft.steps.find(s => s.key === 'storyboard:1').dependsOn, ['第 1 集剧本', '设定库']);
  assert.equal((await c.agent('production_plan', { projectId, action: 'start', planId: draft.plan.id })).error.code, 'INVALID');
  assert.equal((await c.agent('manage_tasks', { action: 'list',  projectId })).tasks.length, 0, '草稿不派任务');
  const planId = draft.plan.id;

  // 用户开始，上限 3：只派出没有前置的“大纲”
  const started = (await c.web(`${P}/plans/${planId}/control`, { action: 'start', maxCalls: 3 })).data;
  assert.equal(started.plan.state, 'running', JSON.stringify(started.error));
  let tasks = (await c.agent('manage_tasks', { action: 'list',  projectId })).tasks;
  assert.deepEqual(tasks.map(x => x.kind), ['outline']);

  // 宿主离线：计划显示等宿主
  await sleep(500);
  const offline = (await c.web(`${P}/plans/${planId}`)).data;
  assert.equal(offline.status.kind, 'waiting_host', JSON.stringify(offline.status));

  // 领取、交稿、等审核、采纳后派出两个可并行的下一步
  const deliver = async (kind, text = content(kind)) => {
    const claim = await c.agent('manage_tasks', { action: 'claim',  projectId, taskId: (await c.agent('manage_tasks', { action: 'list',  projectId, status: 'open' })).tasks.find(x => x.kind === kind).id });
    assert.ok(claim.leaseToken, JSON.stringify(claim.error));
    const done = await c.agent('complete_task', { projectId, taskId: claim.task.id, leaseToken: claim.leaseToken, inputBase: claim.context.inputBase, content: text, operationId: 'ct-' + claim.task.id + claim.attempt });
    assert.equal(done.receipt, 'accepted', JSON.stringify(done.error));
    return done.revision.id;
  };
  const outline = await deliver('outline');
  assert.equal((await c.web(`${P}/plans/${planId}`)).data.status.kind, 'waiting_author');
  await c.web(`${P}/revisions/${outline}/approve`, { operationId: 'ok-outline' });
  tasks = (await c.agent('manage_tasks', { action: 'list',  projectId, status: 'open' })).tasks;
  assert.deepEqual(tasks.map(x => x.kind).sort(), ['assets', 'episode']);
  assert.match(tasks[0].instructions, /计划“补齐文字素材”/);

  // 领取设定库任务，然后后台重启：同一计划、同一任务、同一租约
  const assetsTask = tasks.find(x => x.kind === 'assets');
  const claimed = await c.agent('manage_tasks', { action: 'claim',  projectId, taskId: assetsTask.id });
  await c.restart();
  const after = (await c.web(`${P}/plans/${planId}`)).data;
  const step = after.steps.find(s => s.key === 'assets');
  assert.equal(step.task.id, assetsTask.id);
  assert.equal(step.state, 'working');
  const again = await c.agent('manage_tasks', { action: 'claim',  projectId, taskId: assetsTask.id });
  assert.equal(again.leaseToken, claimed.leaseToken, '重启后同一宿主拿回同一租约');
  const assets = (await c.agent('complete_task', { projectId, taskId: assetsTask.id, leaseToken: again.leaseToken, inputBase: null, content: content('assets'), operationId: 'ct-assets' })).revision.id;
  await c.web(`${P}/revisions/${assets}/approve`, { operationId: 'ok-assets' });

  // 剧本被退回：需要重派，但上限 3 已用完 → 停住，等用户加上限；加了之后带退回意见重派
  const script = await deliver('episode');
  await c.web(`${P}/revisions/${script}/reject`, { note: '结尾要留悬念' });
  const budget = (await c.web(`${P}/plans/${planId}`)).data;
  assert.equal(budget.status.reason, 'budget', JSON.stringify(budget.status));
  assert.equal(budget.used, 3);
  assert.equal((await c.agent('production_plan', { projectId, action: 'status', planId })).status.reason, 'budget');
  const raised = (await c.web(`${P}/plans/${planId}/control`, { action: 'limits', maxCalls: 6 })).data;
  assert.equal(raised.plan.maxCalls, 6);
  const redo = (await c.agent('manage_tasks', { action: 'list',  projectId, status: 'open' })).tasks.find(x => x.kind === 'episode');
  assert.match(redo.instructions, /结尾要留悬念/);
  const script2 = await deliver('episode', content('episode') + '\n△信封上的字迹，是母亲的。');
  await c.web(`${P}/revisions/${script2}/approve`, { operationId: 'ok-script2' });
  const sb = await deliver('storyboard');
  await c.web(`${P}/revisions/${sb}/approve`, { operationId: 'ok-sb' });
  const finished = (await c.agent('production_plan', { projectId, action: 'status', planId })).plan;
  assert.equal(finished.state, 'completed');
  assert.equal((await c.web(`${P}/plan`)).data.productionPlans.length, 0, '制作单只列未结束的计划');
});

test('逐镜出片：按顺序、首拍/重拍额度、结果未知停住、额度用尽需为该镜授权、重启后同一游标', async t => {
  const c = await setup(t, 'loop');
  const { projectId, P } = c;
  for (const [tool, kind, extra] of [['save_content', 'assets', { kind: 'assets' }], ['save_content', 'episode', { kind: 'episode', episode: 1 }]]) {
    const r = await c.agent(tool, { projectId, ...extra, ...(kind === 'episode' ? { text: value('episode').script } : { value: value(kind) }), expectedBase: null, operationId: kind });
    await c.web(`${P}/revisions/${r.id}/approve`, { operationId: 'ok-' + kind });
  }
  for (const asset of value('storyboard').shots[0].characters)
    assert.equal((await c.web(P+'/media/attach',{asset,use:'portrait',base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='})).status,200);
  const shot = value('storyboard').shots[0];
  const sb = await c.agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots: [1, 2, 3].map(n => ({ ...shot, seq: n, action: `第 ${n} 镜` })) }, expectedBase: null, operationId: 'sb' });
  await c.web(`${P}/revisions/${sb.id}/approve`, { operationId: 'ok-sb' });
  await c.web(`${P}/grants`, { capability: 'video', provider: 'mcp:mivo-tool' });
  const ids = (await c.agent('get_content', { kind: 'storyboard',  projectId, episode: 1 })).accepted.value.shots.map(s => s.id);

  const draft = await c.agent('production_plan', { projectId, action: 'propose', template: 'shots', episode: 1, fromSeq: 1, throughSeq: 3, maxInitial: 2, maxRetakes: 1 });
  const planId = draft.plan.id;
  const reserve = (n, op) => c.agent('record_generation', { projectId, action: 'reserve', planId, episode: 1, shot: ids[n - 1], use: 'video', operationId: op });
  const status = async () => (await c.agent('production_plan', { projectId, action: 'status', planId }));
  assert.equal((await reserve(1, 'r0')).error.code, 'PLAN_NOT_RUNNING', '草稿不能出片');
  assert.equal((await c.web(`${P}/plans/${planId}/control`, { action: 'start' })).data.plan.state, 'running');
  assert.equal((await reserve(2, 'r-skip')).error.code, 'PLAN_CURSOR', '只能做当前镜');

  const take = async (n, tag, { approve = true } = {}) => {
    const g = await reserve(n, 'r-' + tag);
    assert.ok(g.generation, JSON.stringify(g.error));
    await c.agent('record_generation', { projectId, action: 'submitted', generationId: g.generation.id, jobId: 'job-' + tag, operationId: 's-' + tag });
    const m = await c.agent('attach_media', { projectId, generationId: g.generation.id, base64: mp4(tag), operationId: 'a-' + tag });
    if (approve) await c.web(`${P}/media/${m.media.id}/decide`, { verdict: 'approve', operationId: 'ok-' + tag });
    return m.media;
  };
  // 第 1 镜：首拍、采纳 → 游标到第 2 镜
  await take(1, 'one');
  let s = await status();
  assert.equal(s.cursor.seq, 2);
  assert.equal(s.next.shot, ids[1]);
  assert.deepEqual([s.used.initial, s.used.retakes], [1, 0]);

  // 第 2 镜：提交后结果未知 → 计划停在本镜，再预留被拒；查到结果交回后可审核
  const g2 = (await reserve(2, 'r-two')).generation;
  await c.agent('record_generation', { projectId, action: 'submitted', generationId: g2.id, jobId: 'job-two', operationId: 's-two' });
  await c.agent('record_generation', { projectId, action: 'unknown', generationId: g2.id, reason: '查询超时', operationId: 'u-two' });
  s = await status();
  assert.equal(s.status.reason, 'reconcile', JSON.stringify(s.status));
  assert.equal((await reserve(2, 'r-two-again')).error.code, 'RESULT_UNKNOWN');
  const found = await c.agent('attach_media', { projectId, generationId: g2.id, base64: mp4('two'), operationId: 'a-two' });
  assert.equal((await status()).status.kind, 'waiting_author');
  // 退回 → 重拍占重拍额度
  await c.web(`${P}/media/${found.media.id}/decide`, { verdict: 'reject', note: '动作没做完', operationId: 'no-two' });
  await take(2, 'two-b');
  s = await status();
  assert.deepEqual([s.cursor.seq, s.used.initial, s.used.retakes], [3, 2, 1]);

  // 第 3 镜：首拍额度 2 已用完 → 停住；用户提高额度后继续
  assert.equal(s.status.reason, 'quota_initial');
  assert.equal((await reserve(3, 'r-three')).error.code, 'PLAN_QUOTA');
  assert.equal((await c.agent('production_plan', { projectId, action: 'limits', planId, maxInitial: 5 })).error.code, 'INVALID', '宿主不能加额度');
  await c.web(`${P}/plans/${planId}/control`, { action: 'limits', maxInitial: 3, maxRetakes: 10 });

  // 宿主离线：显示等宿主
  await sleep(500);
  assert.equal((await c.web(`${P}/plans/${planId}`)).data.status.kind, 'waiting_host');

  // 本镜自主出片 3 次都失败 → 需要用户为这一镜追加授权（计划额度还有余）
  for (const i of [1, 2, 3]) {
    const g = (await reserve(3, 'r-3-' + i)).generation;
    assert.ok(g, '第 ' + i + ' 次应可出片');
    await c.agent('record_generation', { projectId, action: 'submitted', generationId: g.id, jobId: 'job-3-' + i, operationId: 's-3-' + i });
    await c.agent('record_generation', { projectId, action: 'failed', generationId: g.id, reason: '内容审核未通过', operationId: 'f-3-' + i });
  }
  s = await status();
  assert.equal(s.status.reason, 'needs_grant', JSON.stringify(s.status));
  assert.equal(s.status.seq, 3);
  assert.equal((await reserve(3, 'r-3-4')).error.code, 'AUTONOMY_EXHAUSTED');

  // 重启：同一计划、同一游标、同一原因
  await c.restart();
  s = await status();
  assert.deepEqual([s.plan.state, s.cursor.seq, s.status.reason], ['running', 3, 'needs_grant']);

  // 用户为第 3 镜追加授权 → 继续，采纳后计划完成
  const granted = (await c.web(`${P}/plans/${planId}/grant`, { shot: 3, extra: 1 })).data;
  assert.notEqual(granted.status.reason, 'needs_grant');
  await take(3, 'three-ok');
  assert.equal((await status()).plan.state, 'completed');
});

test('主管计划由 Cindy 启动、在同一任务续跑；重启重放、待审停派、退回修订、暂停和取消', async t => {
  const c = await setup(t, 'runner');
  const { projectId, P } = c;
  const token = c.svc.workspace.addHost('cindy');
  const rpc = input => fetch(c.svc.url + '/api/cindy-runner', { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify(input) }).then(r => r.json());
  assert.equal((await c.web('/cindy-runner', { action: 'poll' })).status, 403);
  assert.deepEqual(await rpc({ action: 'poll' }), { commands: [] });
  const draft = await c.agent('production_plan', { projectId, action: 'propose', template: 'episode', episode: 1 });
  const planId = draft.plan.id;
  const control = (action, extra) => c.web(P + '/plans/' + planId + '/control', { action, ...extra });
  await control('start', { runner: 'cindy', maxCalls: 4 });
  const poll = async () => (await rpc({ action: 'poll' })).commands;
  const tasks = new Map(), receipts = new Map();
  let runStatus = 'running', loseAck = true, commands = [];
  const handlers = [];
  const { runInNewContext } = await import('node:vm');
  runInNewContext(fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8'), {
    BroadcastChannel: class {}, console: { warn() {} },
    cindy: {
      onHostMessage: handler => handlers.push(handler),
      tasks: {
        capabilities: async () => ({ operations: ['get','create','send','getRun'] }),
        create: async input => { tasks.set(input.requestKey, input.title); return { taskId: 'studio' }; },
        get: async ({ taskId }) => { assert.equal(taskId, 'studio'); return { revision: 7 }; },
        send: async input => {
          assert.equal(input.taskId, 'studio');
          assert.equal(input.expectedRevision, 7);
          if (!receipts.has(input.requestKey)) receipts.set(input.requestKey, input.text);
          assert.equal(receipts.get(input.requestKey), input.text);
          return { runId: input.requestKey };
        },
        getRun: async ({ runId }) => { assert.ok(receipts.has(runId)); return { status: runStatus }; }
      },
      node: { request: async ({ params }) => {
        const ack = params.name === '_runner_ack';
        if (ack && params.arguments.phase === 'send' && loseAck) { loseAck = false; throw Error('连接中断'); }
        const response = await rpc({ ...params.arguments, action: ack ? 'ack' : 'poll' });
        if (!ack) commands = response.commands;
        return { ok: true, result: { structuredContent: response } };
      } }
    }
  });
  const tick = async () => { for (const handler of handlers) await handler({ type: 'event', name: 'node-notification', method: 'openbacklot/plan-ready' }); };
  for (let i = 0; i < 3; i++) await tick();
  assert.equal(receipts.size, 1);
  await c.restart();
  await tick();
  assert.equal(receipts.size, 1, 'Cindy 收到上轮输入后回执丢失，重启仍用原请求键');
  async function deliver(append) {
    const point = (await c.agent('production_plan', { projectId, planId, action: 'status' })).steps.find(s => s.state === 'queued');
    const agent = c.host(token);
    const claim = await agent('manage_tasks', { action: 'claim',  projectId, taskId: point.task.id });
    assert.ok([...receipts.values()].at(-1).includes(point.task.id));
    const result = await agent('complete_task', { projectId, taskId: point.task.id, leaseToken: claim.leaseToken,
      operationId: 'deliver-' + point.task.id, inputBase: claim.context.inputBase, content: content('episode') + append });
    runStatus = 'completed'; await tick();
    assert.deepEqual(await poll(), []);
    return { revision: result.revision.id, claim };
  }
  const first = await deliver('');
  await c.web(P + '/revisions/' + first.revision + '/reject', { note: '让结尾留个悬念' });
  await tick();
  assert.equal(commands[0].phase, 'get');
  await control('pause');
  assert.deepEqual(await poll(), []);
  await control('resume', { runner: 'cindy' });
  await tick();
  assert.equal(receipts.size, 2);
  const second = await deliver('\n△门外响起了敲门声。');
  assert.match(second.claim.context.instructions, /让结尾留个悬念/);
  await c.web(P + '/revisions/' + second.revision + '/approve', { operationId: 'approved-script' });
  await tick(); await tick();
  assert.equal(receipts.size, 3);
  assert.equal(tasks.size, 1);
  await control('cancel');
  assert.deepEqual(await poll(), []);
});

test('创作偏好：两部作品、直接写稿、同一任务续领、仅本次例外和素材预留重试', async t => {
  const c = await setup(t, 'preferences');
  const a = c.projectId, b = (await c.web('/projects/create', { path: path.join(c.dir, '第二部'), title: '第二部' })).data.projectId;
  const save = (scope, id, stage, rule, extra = {}) => c.web(c.P + '/preferences', { scope, id, stage, rule, expectedVersion: 0, enabled: true, ...extra });
  const guide = async (projectId, kind, taskId) => (await c.agent('get_writing_guide', { projectId, kind, taskId })).preferences;
  const created = await save('project', 'p-1', 'storyboard', '对白用固定中近景');
  assert.equal(created.data.version, 1);
  assert.deepEqual((await guide(a, 'storyboard')).map(p => p.id), ['p-1']);
  assert.deepEqual(await guide(b, 'storyboard'), []);
  assert.deepEqual(await guide(a, 'episode'), []);
  const global = { id: 'g-1', stage: 'storyboard', scope: 'global', rule: '切镜前留一拍' };
  const remember = { projectId: a, action: 'remember_preference', preference: global };
  assert.equal((await c.agent('manage_project', remember)).error.code, 'FORBIDDEN');
  assert.equal((await c.agent('manage_project', { ...remember, userConfirmation: '所有作品分镜都记住切镜前留一拍' })).version, 1);
  assert.deepEqual((await guide(b, 'storyboard')).map(p => p.rule), [global.rule]);
  const task = (await c.web(c.P + '/tasks', { kind: 'storyboard', episode: 1, instructions: '写对白镜头' })).data;
  const claim = () => c.agent('manage_tasks', { action: 'claim',  projectId: a, taskId: task.id });
  const {context} = await claim();
  const priority = ['current_request','project','global'];
  assert.deepEqual(context.preferencePriority, priority);
  assert.deepEqual((await c.agent('get_writing_guide',{projectId:a,kind:'storyboard'})).preferencePriority, priority);
  const snapshot = context.preferences;
  assert.deepEqual(snapshot.map(p => p.id), ['p-1','g-1']);
  await save('project','p-1','storyboard','对白用固定中近景',{ enabled: false, expectedVersion: 1 });
  assert.equal((await save('project','p-1','storyboard','同时编辑',{ expectedVersion: 1 })).status, 409);
  await c.restart();
  assert.deepEqual((await claim()).context.preferences, snapshot);
  assert.deepEqual(await guide(a, 'storyboard', task.id), snapshot);
  assert.deepEqual((await guide(a, 'storyboard')).map(p => p.id), ['g-1']);
  const skip = (await c.web(c.P + '/tasks', { kind: 'storyboard', episode: 2, instructions: '这次例外', skipPreferences: true })).data;
  assert.deepEqual((await c.agent('manage_tasks', { action: 'claim',  projectId: a, taskId: skip.id })).context.preferences, []);
  const assets = await c.agent('save_content', { kind: 'assets',  projectId: a, value: value('assets'), expectedBase: null, operationId: 'assets' });
  await c.web(c.P + '/revisions/' + assets.id + '/approve', { operationId: 'approve' });
  await c.web(c.P + '/grants', { capability: 'image', provider: 'mcp:mivo-tool' });
  const asset = value('assets').find(a => a.type === 'character').name;
  const input = { projectId: a, asset, use: 'portrait' };
  await save('global','lighting','image','柔光');
  const prep = () => c.agent('prepare_generation', input);
  const first = await prep();
  assert.deepEqual(first.preferences.map(p => p.rule), ['柔光']);
  const reserve = (key, op) => c.agent('record_generation', { ...input, preferenceKey: key, action: 'reserve', operationId: op });
  const paid = await reserve(first.preferenceKey, 'reserved');
  assert.deepEqual(first.preferencePriority, priority);
  assert.deepEqual(paid.generation.inputs.preferences, first.preferences);
  assert.equal(paid.reserved,true);
  assert.equal((await reserve(first.preferenceKey,'reserved')).reserved,false);
  const conflict = (await reserve(first.preferenceKey,'another')).error;
  assert.equal(conflict.code,'ORDER_IN_PROGRESS');
  assert.equal(conflict.details.generationId,paid.generation.id);
  assert.equal((await prep()).activeOrders[0].sameRequest,true);
  await save('global','lighting','image','自然光',{ expectedVersion: 1 });
  assert.equal((await reserve(first.preferenceKey, 'reserved')).generation.id, paid.generation.id);
  assert.equal((await reserve(first.preferenceKey, 'changed')).error.code, 'CONFLICT');
  assert.deepEqual((await prep()).preferences.map(p => p.rule), ['自然光']);
});

test('偏好建议只统计独立的作者意见，支持合并、编辑、忽略、重新打开及跨作品确认', async t => {
  const c = await setup(t, 'suggestions');
  const { projectId, P } = c;
  const route = P + '/preferences/suggestions';
  const list = async () => (await c.web(route)).data.items;
  const other = (await c.web('/projects/create', { path: path.join(c.dir, '第二部'), title: '第二部' })).data.projectId;
  const author = (id, kind = 'episode') => c.agent('get_writing_guide', { projectId: id, kind });
  let n = 0;
  async function reject(episode, note) {
    const v = await c.agent('save_content', { kind: 'episode',  projectId, episode, expectedBase: null, text: content('episode') + '\n△门口亮起第' + (++n) + '盏灯。', operationId: 'write-' + n });
    const result = await c.web(P + '/revisions/' + v.id + '/reject', { note, operationId: 'reject-' + n });
    assert.equal(result.status, 200, JSON.stringify(result.data));
  }
  await reject(1, '对白镜头太晃'); await reject(1, '对话不要晃');
  for (const ep of [1,2]) await reject(ep, '接口超时，请用另一个模型');
  await reject(2, '对话用手持镜头');
  assert.deepEqual(await list(), []);
  await reject(2, '对话不要晃');
  for (const ep of [1,2]) await reject(ep, '切镜太快');
  await reject(1, '对白用手持镜头');
  const rows = await list();
  assert.deepEqual(rows.map(r => r.count), [2,2,2]);
  const steady = rows.find(r => r.rule.includes('固定机位'));
  assert.equal(steady.evidence.length, 3);
  assert.deepEqual((await author(projectId)).preferences, []);
  const ignore = { action: 'ignore', ids: [rows.find(r => r.rule.includes('手持')).id], operationId: 'skip' };
  assert.equal((await c.web(route, ignore)).status, 200);
  const ids = (await list()).map(r => r.id);
  const confirm = { action: 'confirm', ids, scope: 'project', stage: 'episode', rule: '对白镜头稳定，切镜留一拍', condition: '追逐戏除外', operationId: 'confirm-both' };
  assert.equal((await c.web(route, { ...confirm, rule: '' })).status, 400);
  assert.equal((await list()).length, 2);
  const saved = await c.web(route, confirm);
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  await c.restart();
  assert.deepEqual((await c.web(route, confirm)).data, saved.data);
  assert.equal((await c.web(route, { ...confirm, scope: 'global' })).status, 409);
  assert.deepEqual(await list(), []);
  assert.equal((await author(projectId)).preferences[0].rule, confirm.rule);
  assert.deepEqual((await author(other)).preferences, []);
  await c.web('/projects/' + other + '/preferences', { id: 'peer', version: 1, expectedVersion: 0, enabled: true, scope: 'project', stage: 'episode', rule: confirm.rule, condition: confirm.condition });
  const [promotion] = await list();
  assert.equal(promotion.scope, 'global');
  assert.deepEqual(promotion.evidence.map(e => e.label).sort(), ['破狼','第二部'].sort());
  await c.web(route, { action: 'configure', enabled: false });
  assert.deepEqual(await list(), []);
  assert.deepEqual((await c.web('/projects/' + other + '/preferences/suggestions')).data.items, []);
  await c.web(route, { action: 'configure', enabled: true });
  const promote = { ...confirm, ids: [promotion.id], scope: 'global', rule: '普通对白留出反应时间', operationId: 'make-global' };
  assert.equal((await c.web(route, promote)).status, 200);
  assert.deepEqual(await list(), []);
  assert.ok((await author(other)).preferences.some(p => p.scope === 'global' && p.rule === promote.rule));
});

test('同一镜多版、同一素材跨位置复用和纯技术故障均不能独立构成创作倾向', async () => {
  const { feedbackSuggestions } = await import('../packages/project/preference-suggestions.js');
  const row = (unit,digest,text) => ({ id: unit + digest, unit, digest, text, stage: 'video' });
  const a = row('shot-1','A','这镜太晃'), b = row('shot-1','B','画面太抖了');
  assert.deepEqual(feedbackSuggestions('p',[a,b]), []);
  assert.deepEqual(feedbackSuggestions('p',[a,row('shot-2','A','镜头太晃')]), []);
  assert.deepEqual(feedbackSuggestions('p',[row('1','A','不要黑屏'),row('2','B','不要黑屏')]), []);
  const [suggestion] = feedbackSuggestions('p',[a,b,row('shot-2','C','画面稳一点')]);
  assert.equal(suggestion.count,2);
});

test('Agent 归纳使用确认的快照，重启沿用原轮次，只接收本轮最终回复并保留人工确认', async t => {
  const c = await setup(t, 'feedback-agent');
  const route = c.P + '/preferences/suggestions';
  const token = c.svc.workspace.addHost('cindy');
  const list = async () => (await c.web(route)).data;
  const preview = async () => (await c.web(route, { action: 'preview' })).data;
  const rpc = body => fetch(c.svc.url + '/api/cindy-runner', { method: 'POST',
    headers: { authorization: 'Bearer ' + token }, body: JSON.stringify(body) }).then(r => r.json());
  const commands = async () => (await rpc({ action: 'poll' })).commands;
  let n = 0;
  async function note(episode, text) {
    const v = await c.agent('save_content', { kind: 'episode',  projectId: c.projectId, episode, expectedBase: null,
      text: content('episode') + '\n△钟响了' + (++n) + '次。', operationId: 'w-' + n });
    assert.equal((await c.web(c.P + '/revisions/' + v.id + '/reject', { note: text, operationId: 'note-' + n })).status, 200);
  }
  await note(1, '她话都没讲完就切走了'); await note(1, '等她把最后一句讲完');
  assert.equal((await preview()).rows.length, 0);
  await note(2, '回答还没落下就到下一幕了'); await note(3, '接口超时'); await note(4, '仅限本次，给车门加红色');
  const stale = await preview();
  await note(2, '在饭桌上等对方回完话');
  assert.equal((await c.web(route, { action: 'analyze', fingerprint: stale.fingerprint })).status, 409);
  const batch = await preview();
  assert.equal(batch.rows.length, 4);
  assert.deepEqual(await commands(), []);
  const start = { action: 'analyze', fingerprint: batch.fingerprint };
  assert.equal((await c.web(route, start)).status, 200);
  const [first] = await commands();
  await c.web(route, start);
  assert.deepEqual(await commands(), [first]);
  let prompt, output;
  const handlers = [];
  const { runInNewContext } = await import('node:vm');
  runInNewContext(fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8'), {
    BroadcastChannel: class {}, console, cindy: {
      onHostMessage: h => handlers.push(h), tasks: {
        capabilities: async () => ({ operations: ['create','get','send','getRun','readMessages'] }),
        create: async a => { assert.equal(a.isolatedWorkspace, true); return { taskId: 'analysis-task' }; },
        get: async () => ({ revision: 12 }),
        send: async a => { assert.equal(a.expectedRevision, 12); prompt = a.text; return { runId: 'analysis-run' }; },
        getRun: async a => { assert.equal(a.runId, 'analysis-run'); return { status: output ? 'completed' : 'running', outputMessageId: 'final' }; },
        readMessages: async a => !a.after ? { items: [{ id: 'other', role: 'assistant', content: '{}' }], nextCursor: 'later' } :
          { items: [{ id: 'final', role: 'assistant', content: output }, { id: 'after', role: 'assistant', content: '{}' }] }
      }, node: { request: async ({ params }) => ({ ok: true, result: { structuredContent:
        await rpc({ ...params.arguments, action: params.name === '_runner_ack' ? 'ack' : 'poll' }) } }) }
    }
  });
  const tick = async () => { for (const h of handlers) await h({ type: 'event', name: 'node-notification', method: 'openbacklot/plan-ready' }); };
  await tick(); await tick();
  await note(5, '确认后新加的一条');
  await c.restart();
  await tick();
  assert.deepEqual(JSON.parse(prompt.slice(prompt.indexOf('\n') + 1)), batch.rows);
  const evidenceIds = batch.rows.slice(0,2).map(r => r.id);
  const valid = { stage: 'episode', rule: '等对白说完再切镜', condition: '饭桌对话', evidenceIds };
  output = JSON.stringify({ suggestions: [valid, { ...valid, evidenceIds: [evidenceIds[0],'fake'] },
    { ...valid, evidenceIds: [evidenceIds[0], evidenceIds[0]] }, { ...valid, stage: 'video' }] });
  await tick();
  const reviewed = await list();
  assert.equal(reviewed.analysis.skipped, 3);
  assert.equal(reviewed.items.length, 1);
  assert.equal(reviewed.items[0].condition, '饭桌对话');
  assert.deepEqual(reviewed.items[0].evidence.map(e => e.id), evidenceIds);
  assert.deepEqual((await c.web(c.P + '/preferences')).data.items, []);
  await c.restart();
  assert.equal((await list()).items[0].id, reviewed.items[0].id);
  await c.web(route, { action: 'confirm', ids: [reviewed.items[0].id], scope: 'project', stage: 'episode',
    rule: valid.rule, condition: valid.condition, operationId: 'accept-agent' });
  assert.equal((await list()).items.length, 0);
  assert.equal((await c.web(c.P + '/preferences')).data.items[0].rule, valid.rule);
  assert.equal((await preview()).rows.filter(r => evidenceIds.includes(r.id)).length, 0);
});

test('整集托管：八镜一次授权，审片重拍，订单重启核对，成片与字幕可读且保留候选', { skip: !locate().ffmpeg || !locate().ffprobe }, async t => {
  const c = await setup(t, 'delivery');
  const { projectId, P } = c;
  const call = async (name, args) => {
    const result = await c.agent(name, { projectId, ...args });
    assert.ok(!result.error, JSON.stringify(result.error));
    return result;
  };
  const shot = value('storyboard').shots[0];
  const library = await call('save_content', { kind: 'assets', value:value('assets'),expectedBase:null,operationId:'library'});
  await c.web(P+'/revisions/'+library.id+'/approve',{operationId:'adopt-library'});
  for (const asset of shot.characters)
    assert.equal((await c.web(P+'/media/attach',{asset,use:'portrait',base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='})).status,200);
  const board = await call('save_content', { kind: 'storyboard',  episode: 1, expectedBase: null, operationId: 'board',
    value: { shots: Array.from({ length: 8 }, (_, i) => ({ ...shot, duration: 1, seq: i + 1, first_frame_source: i ? 'previous_tail' : 'independent' })) } });
  await c.web(P + '/revisions/' + board.id + '/approve', { operationId: 'accept-board' });
  await c.web(P + '/grants', { capability: 'video', provider: 'mcp:mivo-tool' });
  const { plan } = await call('production_plan', { action: 'propose', template: 'delivery', episode: 1, maxRetakes: 1 });
  const planId = plan.id;
  const status = () => call('production_plan', { planId, action: 'status' });
  await c.web('/routing', { scope: 'project', projectId, capability: 'review', value: { method: 'manual' } });
  assert.ok((await status()).blockers.some(b => b.reason === 'manual_review'));
  await call('report_host', { host: 'codex', executionLocation: 'local', supports: { sessionClaim: true },
    catalog: { review: [{ id: 'test-review', providerId: 'test', name: 'Fixture reviewer', location: 'local' }] } });
  await c.web('/routing', { scope: 'project', projectId, capability: 'review', value: { method: 'host-model', host: 'codex', modelId: 'test-review', providerId: 'test' } });
  const result = await c.web(P + '/plans/' + planId + '/control', { action: 'start' });
  assert.equal(result.data.next?.action, 'generate', JSON.stringify(result.data.status));
  const review = async (mediaId, verdict) => {
    const checks = Object.fromEntries(['visual','action','continuity','pacing','sound'].map(key => [key, { conclusion: verdict, evidence: '0.3 秒测试画面和声音' }]));
    const r = await call('record_review', { mediaId, checks });
    assert.equal(r.review.outcome, verdict, JSON.stringify(r.review.reasons));
  };
  const clip = (tag, freq) => {
    const file = path.join(c.dir, tag + '.mp4');
    execFileSync(locate().ffmpeg, ['-v','error','-f','lavfi','-i','testsrc2=size=360x640:rate=24:duration=1',
      '-f','lavfi','-i','sine=frequency=' + freq + ':duration=1','-c:v','libx264','-c:a','aac','-shortest',file]);
    return fs.readFileSync(file).toString('base64');
  };
  const good = clip('good', 440), bad = clip('bad', 220);
  const ids = [];
  for (let attempt = 0; attempt < 9; attempt++) {
    const { next } = await status();
    assert.equal(next?.action, 'generate');
    if (attempt === 1) assert.equal(next.feedback.outcome, 'fail');
    const args = { planId, episode: 1, shot: next.shot, use: 'video' };
    const request = await call('prepare_generation', args);
    if (next.seq > 1) assert.equal(request.request.previousTail.mediaId, ids.at(-1));
    const g = (await call('record_generation', { ...args, action: 'reserve', operationId: 'reserve-' + attempt })).generation;
    await call('record_generation', { action: 'submitted', generationId: g.id, jobId: 'local-' + attempt });
    if (!attempt) {
      await c.restart();
      assert.equal((await status()).next.jobId, 'local-0');
      assert.ok((await c.agent('record_generation', { ...args, projectId, action: 'reserve', operationId: 'duplicate' })).error);
    }
    const { media } = await call('attach_media', { generationId: g.id, base64: attempt ? good : bad });
    assert.equal((await status()).next.mediaId, media.id);
    await review(media.id, attempt ? 'pass' : 'fail');
    if (attempt) ids.push(media.id);
  }
  const ready = await status();
  assert.equal(ready.next.action, 'compose');
  assert.equal(ready.used.retakes, 1);
  const cut = await call('compose_episode', { planId, episode: 1, mode: 'final', wait: 60 });
  assert.equal(cut.render.state, 'done', JSON.stringify(cut.render.error));
  assert.deepEqual(cut.media.inputs.timeline.map(row => row.take.mediaId), ids);
  assert.equal((await status()).next.mediaId, cut.media.id);
  await review(cut.media.id, 'pass');
  assert.equal((await status()).plan.spec.deliveryId, cut.media.id);
  const delivery = await call('compose_episode', { action: 'status',  episode: 1 });
  const exported = delivery.slots.final.versions.find(v => v.id === cut.media.id);
  assert.equal(exported.upToDate, true);
  assert.ok(fs.statSync(path.join(c.dir, '破狼', exported.srt)).size > 0);
  // A new cut can use the same eight videos while changing only the fourth shot's audio.
  const wav = path.join(c.dir, 'four.wav');
  execFileSync(locate().ffmpeg, ['-v','error','-f','lavfi','-i','sine=frequency=660:duration=1',wav]);
  const voice = await c.web(P + '/media/attach', { episode: 1, shot: 4, use: 'voice', base64: fs.readFileSync(wav).toString('base64'), operationId: 'voice-four' });
  assert.equal(voice.status, 200);
  const second = await call('production_plan', { action: 'propose', template: 'delivery', episode: 1, maxInitial: 0, maxRetakes: 0 });
  const resumed = await c.web(P + '/plans/' + second.plan.id + '/control', { action: 'start' });
  assert.equal(resumed.data.next?.action, 'compose');
  const recut = await call('compose_episode', { planId: second.plan.id, episode: 1, mode: 'final', wait: 60 });
  assert.equal(recut.render.progress.reused, 7);
  assert.deepEqual(recut.media.inputs.timeline.map(row => row.take.mediaId), ids);
  assert.equal(recut.media.inputs.timeline[3].voice.mediaId, voice.data.media.id);
  assert.equal(exported.state, 'candidate');
  assert.equal((await c.agent('compose_episode', { projectId, episode: 1, mode: 'final' })).error.code, 'COMPOSE_BLOCKED');
});

test('剧本开工：绑定分镜候选、重启找回、试拍退回和确认只放行对应版本', { skip: !locate().ffmpeg || !locate().ffprobe }, async t => {
  const c = await setup(t, 'script-cut');
  const { projectId, P } = c;
  const tool = (name, args) => c.agent(name, { projectId, ...args });
  const episode = 1;
  const script = await tool('save_content', { kind: 'episode',  episode, text: '△空走廊。窗上的光影缓缓移动。', expectedBase: null, operationId: 'script' });
  await c.web(P + '/revisions/' + script.id + '/approve', { operationId: 'script-ok' });
  const draft = await tool('production_plan', { action: 'propose', episode, template: 'delivery', sampleSeq: 2, maxInitial: 2, maxRetakes: 1 });
  const planId = draft.plan.id;
  const control = (action, extra = {}) => c.web(P + '/plans/' + planId + '/control', { action, ...extra });
  const state = () => tool('production_plan', { action: 'status', planId });
  await c.web(P + '/grants', { capability: 'video', provider: 'mcp:mivo-tool' });
  assert.equal((await control('start')).data.next.action, 'storyboard');
  const base = { ...value('storyboard').shots[0], scene: '走廊', source_excerpt: '△空走廊。窗上的光影缓缓移动。', duration: 9, line: '', speaker: '', characters: [], prop_refs: [],
    action: '走廊的窗框投下影子，光影缓缓移动。', first_frame_source: 'independent', image_prompt: '空走廊，左侧窗框投下斜影。', video_prompt: '固定机位，午后的光影在走廊地板上缓缓移动。' };
  const board = await tool('save_content', { kind: 'storyboard',  episode, value: { shots: [1,2].map(seq => ({ ...base, seq })) }, expectedBase: null, operationId: 'board' });
  assert.ok(board.id, JSON.stringify(board.error));
  const assets = await tool('save_content', { kind: 'assets',  value: [...value('assets'), { type: 'scene', name: '走廊', description: '一侧有窗的空走廊，淡黄色日光从左侧窗户斜照在铺有青石的地板上。' }], expectedBase: null, operationId: 'assets' });
  assert.ok(assets.id, JSON.stringify(assets.error));
  const inspection = await tool('inspect_stage', { kind: 'storyboard', episode, revisionId: board.id, assetsRevisionId: assets.id });
  assert.deepEqual(inspection.checks.errors, []);
  const bind = () => tool('production_plan', { action: 'bind_board', planId, revisionId: board.id, assetsRevisionId: assets.id, scriptRevision: script.id });
  const bound = await bind();
  assert.equal(bound.next?.seq, 2, JSON.stringify(bound.error ?? bound.status));
  assert.equal((await bind()).next.seq, 2);
  assert.equal((await tool('get_content', { kind: 'storyboard',  episode })).accepted, null);
  const paused = await tool('production_plan', { action: 'pause', planId });
  assert.equal(paused.plan.state, 'paused');
  await c.restart();
  const pausedResume = await tool('get_plan', { resume: true });
  assert.deepEqual(pausedResume.guidance, (await state()).guidance);
  assert.match(pausedResume.guidance.button.send, /controlAction="resume"/);
  assert.ok(pausedResume.guidance.button.send.includes(projectId) && pausedResume.guidance.button.send.includes(planId));
  const resumed = await tool('production_plan', { action: 'confirm', controlAction: 'resume', planId,
    userConfirmation: '继续这张制作单', operationId: 'resume-after-restart', runner: 'chat' });
  assert.equal(resumed.next?.seq, 2, JSON.stringify(resumed.error ?? resumed.status));
  const pending = await tool('get_plan', { resume: true });
  assert.equal(pending.guidance.tool, 'prepare_generation');
  assert.deepEqual(pending.guidance.args, { projectId, episode, planId, shot: resumed.next.shot, use: 'video' });
  assert.deepEqual(pending.guidance, (await state()).guidance);
  const prepared = await tool(pending.guidance.tool, pending.guidance.args);
  assert.ok(prepared.route?.ok, JSON.stringify(prepared.error ?? prepared.route));
  // A permission revoked while a plan is active must not trigger a new kickoff or change the review policy.
  await c.web(P + '/grants', { capability: 'video', provider: 'mcp:mivo-tool', allowed: false });
  const locked = await state();
  assert.equal(locked.status.reason, 'PRIVACY_BLOCKED', JSON.stringify(locked.status));
  const permission = await tool('complete_task', locked.guidance.args);
  assert.match(permission.choiceCard.title, /继续出片需要你的授权/);
  assert.match(permission.choiceCard.options[0].send, /grant_routing/);
  assert.doesNotMatch(JSON.stringify(permission.choiceCard.options), /kickoff_apply|preset|协作节奏/);
  assert.equal((await state()).status.reason, 'PRIVACY_BLOCKED');
  await tool('manage_project', { action: 'grant_routing', grants: [{ capability: 'video', provider: 'mcp:mivo-tool', allowed: true }],
    userConfirmation: '只给本作品出片授权', operationId: 'grant-again' });
  assert.equal((await state()).next.seq, 2);
  const order = (shot, op) => tool('record_generation', { action: 'reserve', planId, episode, shot, use: 'video', operationId: op });
  assert.equal((await order(1, 'early')).error.code, 'PLAN_CURSOR');
  const take = async (shot, tag, hz) => {
    const file = path.join(c.dir, tag + '.mp4');
    execFileSync(locate().ffmpeg, ['-v','error','-f','lavfi','-i','testsrc2=size=360x640:rate=24:duration=1','-f','lavfi','-i','sine=frequency=' + hz + ':duration=1','-c:v','libx264','-c:a','aac','-shortest',file]);
    const g = (await order(shot, tag)).generation;
    const submitted = await tool('record_generation', { action: 'submitted', generationId: g.id, jobId: tag });
    assert.equal(submitted.waitCall.args.jobId, tag);
    const savedPath = path.join(submitted.waitCall.args.workspaceDir,'00-收件箱',tag+'.mp4');
    fs.mkdirSync(path.dirname(savedPath),{recursive:true});
    fs.copyFileSync(file,savedPath);
    const result = await tool('attach_media', { ...submitted.waitCall.attach, inspect:false,
      waitResult:{jobId:tag,status:'completed',downloaded:{savedPath}} });
    const mediaId = result.media.id;
    const reviewed = await tool('record_review', { mediaId, returnNext: true, checks: Object.fromEntries(['visual','action','continuity','pacing','sound'].map(key => [key, { conclusion: 'pass', evidence: '0.3 秒测试画面与声音完整' }])) });
    assert.equal(reviewed.review?.outcome, 'pass', JSON.stringify(reviewed));
    if (tag === 'last') {
      assert.equal(reviewed.nextStep?.compose, true, JSON.stringify([reviewed.autoAdopted,reviewed.nextStep,reviewed.guidance]));
      assert.equal(reviewed.guidance.tool, 'compose_episode');
    } else assert.ok(!reviewed.nextStep?.compose && !reviewed.nextStep?.step);
    return mediaId;
  };
  const first = await take(2, 'sample-a', 440);
  const waiting = await state();
  assert.equal(waiting.status.mediaId, first);
  assert.equal(waiting.guidance.tool, 'complete_task');
  assert.deepEqual(waiting.guidance.args, { projectId, planId, action: 'confirm_plan' });
  await c.restart();
  const afterRestart = await tool('get_plan', { resume: true });
  assert.deepEqual(afterRestart.guidance, waiting.guidance);
  const preview = await tool(afterRestart.guidance.tool, afterRestart.guidance.args);
  assert.deepEqual(preview.choiceCard?.sample, { mediaId: first, episode, seq: 2 });
  assert.equal(preview.resultCard, undefined);
  assert.ok(preview.choiceCard.options.every(o => o.send.includes(first)));
  assert.match(preview.choiceCard.options[0].send, /controlAction="confirm_sample"/);
  assert.match(preview.choiceCard.options[1].send, /controlAction="reject_sample"/);
  assert.equal((await state()).status.mediaId, first, 'displaying the card must not release the next shot');
  assert.equal((await order(1, 'still-early')).error.code, 'PLAN_CURSOR');
  const rejected = await tool('production_plan', { action: 'confirm', controlAction: 'reject_sample', planId,
    mediaId: first, userConfirmation: '光线柔一点', operationId: 'reject-first' });
  assert.match(rejected.guidance.message, /光线柔一点/);
  assert.equal((await state()).next.sampleNote, '光线柔一点');
  const second = await take(2, 'sample-b', 550);
  assert.equal((await control('confirm_sample', { mediaId: first })).status, 409);
  const newCard = await tool('complete_task', waiting.guidance.args);
  assert.equal(newCard.choiceCard.sample.mediaId, second);
  assert.ok(newCard.choiceCard.options.every(o => !o.send.includes(first)));
  const accepted = await tool('production_plan', { action: 'confirm', controlAction: 'confirm_sample', planId,
    mediaId: second, userConfirmation: '按这版继续', operationId: 'accept-second' });
  assert.equal(accepted.next.seq, 1);
  assert.equal(accepted.guidance.args.shot, accepted.next.shot);
  await take(1, 'last', 330);
  assert.equal((await state()).next.action, 'compose');
  const cut = await tool('compose_episode', { planId, episode, mode: 'final', subtitleMode:'none', wait: 60 });
  const again = await tool('compose_episode', { planId, episode, mode: 'final', wait: 60 });
  assert.equal(again.reused,true,'无台词成片切回默认字幕设置时应复用同一版');
  assert.equal(again.media.id,cut.media.id);
  assert.equal(cut.render?.state, 'done', JSON.stringify(cut.error ?? cut.render?.error));
  assert.equal(cut.media.inputs.storyboardRevision, board.id);
  assert.equal(cut.media.inputs.timeline[1].take.mediaId, second);
  const result = await tool('record_review', { mediaId: cut.media.id, checks: Object.fromEntries(['visual','action','continuity','pacing','sound'].map(key => [key, { conclusion: 'pass', evidence: '0.4 秒测试镜头证据' }])) });
  assert.equal(result.review.outcome, 'pass');
  assert.equal((await state()).plan.spec.deliveryId, cut.media.id);
});

test('工作台单项任务沿用原编号自动派发；重启、重试与取消不会重复启动', async t => {
  const c = await setup(t,'single-dispatch');
  const token = c.svc.workspace.addHost('cindy');
  const runner = body => fetch(c.svc.url + '/api/cindy-runner',{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify(body)}).then(r=>r.json());
  await c.web('/routing',{scope:'project',projectId:c.projectId,capability:'agent',value:{host:'cindy'}});
  const task=(await c.web(c.P+'/tasks',{kind:'assets',instructions:'生成素材'})).data;
  const poll=async ()=>(await runner({action:'poll'})).commands;
  const [create]=await poll();
  assert.equal(create.kind,'task');
  assert.match(create.text,new RegExp(task.id));
  assert.equal(create.phase,'create');
  await c.restart();
  assert.equal((await poll())[0].key,create.key);
  await runner({...create,action:'ack',error:'测试断线'});
  assert.equal((await c.web(c.P+'/tasks/'+task.id)).data.waiting.retry,true);
  await c.web(c.P+'/tasks/'+task.id+'/dispatch',{});
  await c.web(c.P+'/tasks/'+task.id+'/dispatch',{});
  assert.equal((await poll())[0].key,create.key);
  await runner({...create,action:'ack',taskId:'session'});
  const [get]=await poll();
  await runner({...get,action:'ack',revision:1});
  assert.equal((await poll())[0].phase,'send');
  await c.web(c.P+'/tasks/'+task.id+'/cancel',{});
  assert.deepEqual(await poll(),[]);
});

test('快速派发单次唤醒完成 create->get->send，长轮询即时唤醒，并识别沙箱休眠假在线', async t => {
  const c = await setup(t, 'fast-dispatch');
  const savedAssets = await c.agent('save_content', { kind: 'assets',  projectId: c.projectId, value: value('assets'), expectedBase: null, operationId: 'fast-assets' });
  assert.equal((await c.web(c.P + '/revisions/' + savedAssets.id + '/approve', { operationId: 'fast-approve' })).status, 200);
  const asset = value('storyboard').shots[0].characters[0];
  const token = c.svc.workspace.addHost('cindy');
  const rpc = body => fetch(c.svc.url + '/api/cindy-runner', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body)
  }).then(r => r.json());

  // 1. Worker 在线但 bridgeAlive=false -> sandboxSleeping=true，禁止假在线直发
  const p0 = await rpc({ action: 'poll', source: 'worker', bridgeAlive: false });
  assert.deepEqual(p0.commands, []);
  const sleepingRoute = (await c.web('/routing?projectId=' + c.projectId)).data.cindyRunner;
  assert.equal(sleepingRoute.online, false);
  assert.equal(sleepingRoute.workerOnline, true);
  assert.equal(sleepingRoute.sandboxSleeping, true);
  const blocked = await c.web(c.P + '/media/dispatch', { asset, use: 'portrait' });
  assert.equal(blocked.status, 503);
  assert.match(blocked.data.error.message, /休眠/);

  // 2. bridgeAlive=true 后恢复在线，且长轮询会在 dispatchMedia 时立即唤醒（远小于 waitMs）
  const p1 = await rpc({ action: 'poll', source: 'worker', bridgeAlive: true });
  assert.equal((await c.web('/routing?projectId=' + c.projectId)).data.cindyRunner.available, true);
  const startedAt = Date.now();
  const longPoll = rpc({ action: 'poll', source: 'worker', waitMs: 3000, knownEpoch: p1.epoch, bridgeAlive: true });
  await new Promise(r => setTimeout(r, 30));
  const sent = await c.web(c.P + '/media/dispatch', { asset, use: 'portrait' });
  assert.equal(sent.status, 200);
  const woke = await longPoll;
  const elapsed = Date.now() - startedAt;
  assert.equal(woke.commands.length, 1);
  assert.equal(woke.commands[0].phase, 'create');
  assert.ok(elapsed < 1000, `长轮询应在派发后立即唤醒，实际 ${elapsed}ms`);

  // 3. bridgeTimedOut=true 且尚在 create 阶段 -> activeRuns 显示「沙箱已休眠」而非「正在派发」
  await rpc({ action: 'poll', source: 'worker', bridgeAlive: false, bridgeTimedOut: true });
  const runs = (await c.web(c.P + '/tasks')).data.runs;
  const mediaRun = runs.find(r => r.id === sent.data.planId);
  assert.equal(mediaRun.label, '沙箱已休眠');
  assert.match(mediaRun.message, /沙箱已休眠/);

  // 4. main.js 仅凭一次 openbacklot/plan-ready 即可连续完成 create -> get -> send，并只查一次 capabilities
  let capsCalls = 0;
  const sentTexts = [];
  const handlers = [];
  const { runInNewContext } = await import('node:vm');
  runInNewContext(fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8'), {
    BroadcastChannel: class {}, console,
    cindy: {
      onHostMessage: h => handlers.push(h),
      tasks: {
        capabilities: async () => { capsCalls++; return { operations: ['create', 'get', 'send', 'getRun'] }; },
        create: async () => ({ taskId: 'fast-session' }),
        get: async () => ({ revision: 3 }),
        send: async input => { sentTexts.push(input); return { runId: 'fast-run' }; },
        getRun: async () => ({ status: 'running' })
      },
      node: {
        request: async ({ params }) => ({
          ok: true,
          result: { structuredContent: await rpc({ ...params.arguments, action: params.name === '_runner_ack' ? 'ack' : 'poll' }) }
        })
      }
    }
  });
  for (const h of handlers) await h({ type: 'event', name: 'node-notification', method: 'openbacklot/plan-ready' });
  assert.equal(capsCalls, 1);
  assert.equal(sentTexts.length, 1);
  assert.equal(sentTexts[0].expectedRevision, 3);
  const afterSend = (await rpc({ action: 'poll' })).commands;
  assert.equal(afterSend[0].phase, 'watch');
});
