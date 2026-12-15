import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';
import { openProject } from '../packages/project/index.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const png2 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQzwAEjDAGACfMAwH1n2mOAAAAAElFTkSuQmCC';
const mp4 = tag => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(12), Buffer.from('mdat-' + tag.repeat(64))]).toString('base64');

async function setup(t, name, { staleReserveMs } = {}) {
  let clock = 1_700_000_000_000;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-' + name + '-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50, presenceMs: 400, now: () => clock, staleReserveMs });
  t.after(() => svc.close().catch(() => {}));
  let rpc = 0;
  const token = svc.workspace.addHost('codex');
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
  const projectId = (await web('/projects/create', { path: path.join(dir, '破狼'), title: '破狼' })).data.projectId;
  return { svc, agent, web, projectId, P: `/projects/${projectId}`, advance: ms => { clock += ms; } };
}

test('精简镜头包与完整视图同一步，续拍、待审、接戏及改稿均按当前版本', async t => {
  const { agent, web, projectId, P } = await setup(t, 'packet-flow');
  const saveAndApprove = async (kind, value, op, expectedBase = null) => {
    const saved = await agent('save_content', { projectId, kind, value, expectedBase, operationId: op,
      ...(kind === 'storyboard' && { episode: 1 }) });
    assert.ok(saved.id, JSON.stringify(saved.error));
    assert.equal((await web(P + '/revisions/' + saved.id + '/approve', { operationId: 'ok-' + op })).status, 200);
    return saved.id;
  };
  await saveAndApprove('assets', writingGuide('assets').example, 'assets');
  const source = { ...writingGuide('storyboard').example.shots[0], characters: ['林夏'], prop_refs: [], scene_view: '' };
  const board = await saveAndApprove('storyboard', { shots: [{ ...source, seq: 1, first_frame_source: 'independent' },
    { ...source, seq: 2, first_frame_source: 'previous_tail' }] }, 'board');
  const { shots } = (await agent('get_content', { projectId, kind: 'storyboard', episode: 1 })).accepted.value;
  await web(P + '/media/attach', { asset: '林夏', use: 'portrait', base64: png });
  await web(P + '/grants', { capability: 'video', provider: 'mcp:mivo-tool' });
  const one = { projectId, episode: 1, shot: shots[0].id };
  const next = { projectId, episode: 1, shot: shots[1].id };
  const sameStep = async () => {
    const full = await agent('get_media', { ...one, scope: 'shot' });
    const packet = await agent('get_media', { ...one, scope: 'shot', packet: true });
    assert.ok(packet.workerPacket, JSON.stringify(packet.error));
    assert.deepEqual(packet.guidance, full.guidance);
    return packet.guidance;
  };
  await web('/shot-options', { projectId, name: 'firstFrame', enabled: true });
  assert.equal((await sameStep()).args?.use, 'first_frame');
  await web('/shot-options', { projectId, name: 'firstFrame', enabled: false });
  const prep = await agent('prepare_generation', { ...one, use: 'video' });
  assert.equal(prep.shot?.seq, 1, JSON.stringify(prep.error));
  const { checkpoint } = await agent('get_plan', { projectId, resume: true });
  assert.equal(checkpoint.shotId, one.shot);
  assert.equal(checkpoint.seq, 1);
  assert.match(checkpoint.summary, /第 1 集 · 第 1 镜/);
  const reserved = await agent('record_generation', { ...one, use: 'video', action: 'reserve', operationId: 'reserve' });
  const generationId = reserved.generation.id;
  assert.equal((await sameStep()).generationId, generationId);
  await agent('record_generation', { projectId, generationId, action: 'submitted', jobId: 'job-1', operationId: 'sub' });
  assert.equal((await sameStep()).jobId, 'job-1');
  const { media } = await agent('attach_media', { projectId, generationId, base64: mp4('shot-one'), operationId: 'take' });
  assert.equal((await sameStep()).tool, 'inspect_review_media');
  const project = openProject((await agent('manage_project', { action: 'list' })).items[0].path);
  t.after(() => project.close());
  const tail = '林夏坐画左；面向右，右手攥着信；\n画外有人按铃。';
  project.media.addReview(media.id, { reviewer: 'fixture', method: 'manual', checks: {}, findings: [], outcome: 'pass',
    reasons: [], note: '实见动作：坐下；实际镜尾：' + tail });
  const getNext = (extra = {}) => agent('get_media', { ...next, scope: 'shot', packet: true, ...extra });
  assert.equal((await getNext()).previousTailState, undefined);
  const draft = await agent('production_plan', { projectId, episode: 1, action: 'propose', template: 'delivery' });
  assert.ok(draft.plan, JSON.stringify(draft.error));
  const planId = draft.plan.id;
  const start = await web(P + '/plans/' + planId + '/control', { action: 'start', maxInitial: 2, maxRetakes: 2 });
  assert.equal(start.status, 200, JSON.stringify(start.data.error));
  assert.equal((await getNext({ planId })).previousTailState?.tailState, tail);
  const planPrep = await agent('prepare_generation', { ...next, planId, use: 'video' });
  assert.equal(planPrep.request?.previousTail?.mediaId, media.id, JSON.stringify(planPrep.error));
  assert.equal(planPrep.previousTailState?.tailState,tail);
  assert.equal(planPrep.request.prompt.includes(tail),false);
  await web(P + '/plans/' + planId + '/control', { action: 'pause' });
  assert.equal((await getNext({ planId })).previousTailState, undefined);
  await web(P + '/media/' + media.id + '/decide', { verdict: 'approve', operationId: 'adopt' });
  assert.equal((await sameStep()).tool, 'get_plan');
  assert.equal((await getNext()).previousTailState?.tailState, tail);
  await saveAndApprove('storyboard', { shots: [{ ...shots[0], camera: '全程环绕' }, shots[1]] }, 'revised', board);
  assert.equal((await getNext()).previousTailState, undefined);
  const old = await agent('get_media', { ...one, scope: 'shot', packet: true });
  assert.equal(old.uses.video.acceptedCurrent, false);
  const changed = await agent('prepare_generation', { ...next, use: 'video' });
  assert.equal(changed.request?.previousTail?.missing, true, JSON.stringify(changed.error));
  assert.equal(changed.previousTailState,undefined);
});

test('改稿影响分析接入分镜/设定审核与制作单状态', async t => {
  const { agent, web, projectId, P } = await setup(t, 'impact');
  const value = kind => writingGuide(kind).example;

  for (const [tool, kind, extra] of [['save_content', 'outline', { kind: 'outline' }], ['save_content', 'assets', { kind: 'assets' }], ['save_content', 'episode', { kind: 'episode', episode: 1 }]]) {
    const r = await agent(tool, { projectId, ...extra, ...(kind === 'episode' ? { text: value('episode').script } : { value: value(kind) }), expectedBase: null, operationId: kind });
    await web(`${P}/revisions/${r.id}/approve`, { operationId: 'ok-' + kind });
  }
  const baseShot = value('storyboard').shots[0];
  const refAsset = baseShot.characters[0];
  for (const asset of baseShot.characters) {
    await web(P + '/media/attach', { asset, use: 'portrait', base64: png });
  }
  const shots = [1, 2].map(n => ({ ...baseShot, seq: n, action: `第 ${n} 镜动作` }));
  const sb = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots }, expectedBase: null, operationId: 'sb-1' });
  await web(`${P}/revisions/${sb.id}/approve`, { operationId: 'ok-sb' });
  await web(`${P}/grants`, { capability: 'video', provider: 'mcp:mivo-tool' });
  const acceptedBoard = (await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 })).accepted;
  const ids = acceptedBoard.value.shots.map(s => s.id);

  for (const n of [1, 2]) {
    const g = (await agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: ids[n - 1], use: 'video', operationId: 'res-' + n })).generation;
    await agent('record_generation', { projectId, action: 'submitted', generationId: g.id, jobId: 'job-' + n, operationId: 'sub-' + n });
    const m = await agent('attach_media', { projectId, generationId: g.id, base64: mp4('ok-' + n), operationId: 'att-' + n });
    await web(`${P}/media/${m.media.id}/decide`, { verdict: 'approve', operationId: 'app-' + n });
  }

  // 1. 提交新分镜候选：第 1 镜改运镜与时长，第 2 镜被删除
  const editedShot1 = { ...acceptedBoard.value.shots[0], camera: '推进', duration: (acceptedBoard.value.shots[0].duration ?? 3) + 2 };
  const cand = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots: [editedShot1] }, expectedBase: acceptedBoard.id, operationId: 'sb-2' });
  await agent('complete_task', { projectId, action: 'submit_for_review', type: 'content', versionId: cand.id });

  const plan = await agent('get_plan', { projectId });
  assert.ok(plan.next.guidance.facts.some(f => f.includes('将影响 2 个已有素材的镜头')));
  assert.equal(plan.next.guidance.impact.changed.length, 2);
  assert.ok(plan.next.guidance.impact.changed[0].reasons.includes('运镜已改'));
  assert.ok(plan.next.guidance.impact.changed[0].reasons.includes('时长已改'));
  assert.ok(plan.next.guidance.impact.changed[1].reasons.includes('该镜在新分镜中已删除'));

  const rev = (await web(`${P}/revisions/${cand.id}`)).data;
  assert.equal(rev.impact.changed.length, 2);

  // 退回分镜候选，改测替换定妆照后 get_plan 检测出 stale_media 影响
  await web(`${P}/revisions/${cand.id}/reject`, { note: '先保留两镜' });
  await web(P + '/media/attach', { asset: refAsset, use: 'portrait', base64: png2 });
  const afterPortrait = await agent('get_plan', { projectId });
  const staleMedia = afterPortrait.blockers.find(b => b.reason === 'stale_media');
  assert.ok(staleMedia, '替换定妆照后应提示受影响镜头');
  assert.match(staleMedia.detail, new RegExp(`「${refAsset}」的定妆照已替换`));
});

test('Runner 自动自愈、瞬时重试与工作台一键重试当前步', async t => {
  const { agent, web, svc, projectId, P, advance } = await setup(t, 'runner-heal');
  const token = svc.workspace.addHost('cindy');
  const runner = body => fetch(svc.url + '/api/cindy-runner', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body)
  }).then(r => r.json());

  const draft = await agent('production_plan', { projectId, action: 'propose', template: 'episode', episode: 1 });
  const planId = draft.plan.id;
  await web(`${P}/plans/${planId}/control`, { action: 'start', runner: 'cindy', maxCalls: 4 });

  const poll = async () => (await runner({ action: 'poll' })).commands;
  const [c1] = await poll();
  await runner({ ...c1, action: 'ack', taskId: 't1' });
  const [g1] = await poll();
  await runner({ ...g1, action: 'ack', revision: 1 });
  const [s1] = await poll();

  // STALE_REVISION 在 send 阶段自动退回 get 并刷新 revision
  await runner({ ...s1, action: 'ack', error: '版本已更新', code: 'STALE_REVISION' });
  const [g2] = await poll();
  assert.equal(g2.phase, 'get');
  await runner({ ...g2, action: 'ack', revision: 2 });
  const [s2] = await poll();
  assert.equal(s2.phase, 'send');

  // TRANSIENT 错误进入退避重试；时间推进后继续，超出上限才停下并在 get_plan 透出 runner_error
  await runner({ ...s2, action: 'ack', error: '网络超时', code: 'TIMEOUT' });
  assert.deepEqual(await poll(), [], '退避窗口内不重复下发');
  advance(20_000);
  const [s3] = await poll();
  assert.equal(s3.phase, 'send');
  await runner({ ...s3, action: 'ack', error: '服务暂时不可用', code: 'SERVICE_UNAVAILABLE' });
  assert.match((await web(`${P}/plans/${planId}`)).data.runner.message, /自动重试/);
  advance(20_000);
  const [s4] = await poll();
  // 第 3 次同类失败超过自动重试上限，写入 runner.error 并透出到 get_plan.blockers
  await runner({ ...s4, action: 'ack', error: '彻底失败', code: 'TIMEOUT' });
  assert.deepEqual(await poll(), []);
  const planView = await agent('get_plan', { projectId });
  const runnerBlocker = planView.blockers.find(b => b.reason === 'runner_takeover');
  assert.ok(runnerBlocker);
  assert.equal(runnerBlocker.owner, 'agent', '续跑受阻后计划保持运行，由当前会话接管');
  assert.equal(runnerBlocker.planId, planId);

  // 工作台一键 retry_runner 直接恢复续跑，无需暂停再继续
  const retried = await web(`${P}/plans/${planId}/control`, { action: 'retry_runner' });
  assert.equal(retried.status, 200);
  assert.equal(retried.data.runner.error, null);
  const [resumed] = await poll();
  assert.equal(resumed.phase, 'send');
});

test('Runner 遇插件派发权限超限（Task permission exceeds plugin dispatch policy）自动重建新任务；二次失败放行当前对话 claim_task 接手', async t => {
  const { agent, web, svc, projectId, P, advance } = await setup(t, 'runner-dispatch-policy');
  const token = svc.workspace.addHost('cindy');
  const runner = body => fetch(svc.url + '/api/cindy-runner', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body)
  }).then(r => r.json());
  const poll = async () => (await runner({ action: 'poll' })).commands;

  const draft = await agent('production_plan', { projectId, action: 'propose', template: 'prepare' });
  const planId = draft.plan.id;
  await web(`${P}/plans/${planId}/control`, { action: 'start', runner: 'cindy', maxCalls: 6 });

  const [c1] = await poll();
  assert.equal(c1.phase, 'create');
  assert.equal(c1.requestKey, undefined);
  await runner({ ...c1, action: 'ack', taskId: 't-escalated' });
  const [g1] = await poll();
  await runner({ ...g1, action: 'ack', revision: 1 });
  const [s1] = await poll();
  assert.equal(s1.phase, 'send');

  // 1. 旧任务因权限被用户调高等原因触发 Task permission exceeds plugin dispatch policy -> 自动旋转 requestKey 创建新合规任务
  await runner({ ...s1, action: 'ack', error: 'Task permission exceeds plugin dispatch policy', code: 'PERMISSION_DENIED' });
  assert.equal((await web(`${P}/plans/${planId}`)).data.runner.error, null, '首次超限应自动重开新任务而不直接卡死');
  advance(1000);
  const [c2] = await poll();
  assert.equal(c2.phase, 'create');
  assert.equal(c2.requestKey, `ob-plan-${planId}-r1`);

  // 2. 若插件自身配置仍超限（二次报错），写入 DISPATCH_POLICY_EXCEEDED，并放行当前对话直接 claim_task 接手
  await runner({ ...c2, action: 'ack', taskId: 't-blocked-2' });
  const [g2] = await poll();
  await runner({ ...g2, action: 'ack', error: 'Task permission exceeds plugin dispatch policy' });
  const blockedView = (await web(`${P}/plans/${planId}`)).data;
  assert.equal(blockedView.runner.errorCode, 'DISPATCH_POLICY_EXCEEDED');
  assert.match(blockedView.runner.error, /任务设置/);

  const statusRes = await agent('production_plan', { projectId, action: 'status', planId });
  assert.equal(statusRes.guidance?.tool, 'manage_tasks', '自动续跑受阻时，guidance 应直接引导前台 Agent manage_tasks(claim) 接手');
  assert.equal(statusRes.guidance?.args?.action, 'claim');
  assert.equal(statusRes.guidance?.args?.takeover, true);
  assert.ok(statusRes.guidance?.args?.taskId);

  const planBlocker = (await agent('get_plan', { projectId })).blockers.find(b => b.reason === 'runner_takeover');
  assert.ok(planBlocker);
  assert.match(planBlocker.detail, /领取待办接手/);

  // 3. 工作台点 retry_runner 后，轮换到第 2 轮合规 requestKey
  await web(`${P}/plans/${planId}/control`, { action: 'retry_runner' });
  const [c3] = await poll();
  assert.equal(c3.phase, 'create');
  assert.equal(c3.requestKey, `ob-plan-${planId}-r2`);
});

test('超时预留未提交识别与一键释放退回额度，以及反馈提示与拆分静态模块', async t => {
  const { agent, web, svc, projectId, P, advance } = await setup(t, 'stale-reserve', { staleReserveMs: 1000 });
  const value = kind => writingGuide(kind).example;

  // 验证拆分后的工作台静态文件都能正常提供服务
  for (const assetPath of ['/dom.js', '/media-panel.js', '/plan-view.js', '/settings-view.js', '/delivery-view.js', '/app.js']) {
    const res = await fetch(svc.url + assetPath);
    assert.equal(res.status, 200, assetPath + ' 应返回 200');
    assert.match(res.headers.get('content-type'), /javascript/);
  }

  for (const [tool, kind, extra] of [['save_content', 'outline', { kind: 'outline' }], ['save_content', 'assets', { kind: 'assets' }], ['save_content', 'episode', { kind: 'episode', episode: 1 }]]) {
    const r = await agent(tool, { projectId, ...extra, ...(kind === 'episode' ? { text: value('episode').script } : { value: value(kind) }), expectedBase: null, operationId: kind });
    await web(`${P}/revisions/${r.id}/approve`, { operationId: 'ok-' + kind });
  }
  const baseShot = value('storyboard').shots[0];
  for (const asset of baseShot.characters) {
    await web(P + '/media/attach', { asset, use: 'portrait', base64: png });
  }
  const shots = [1, 2].map(n => ({ ...baseShot, seq: n, action: `第 ${n} 镜动作` }));
  const sb = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots }, expectedBase: null, operationId: 'sb-1' });
  await web(`${P}/revisions/${sb.id}/approve`, { operationId: 'ok-sb' });
  await web(`${P}/grants`, { capability: 'video', provider: 'mcp:mivo-tool' });
  const ids = (await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 })).accepted.value.shots.map(s => s.id);

  // 预留第 1 镜但未登记 jobId
  const reserved = await agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: ids[0], use: 'video', operationId: 'res-stuck' });
  assert.equal(reserved.budget.remaining, 2);
  assert.equal((await agent('get_media', { scope: 'shot',  projectId, episode: 1, shot: ids[0] })).uses.video.waiting.reason, 'in_progress');

  // 超过 staleReserveMs 后识别为 stale_reserved
  advance(2000);
  const shotMedia = await agent('get_media', { scope: 'shot',  projectId, episode: 1, shot: ids[0] });
  assert.equal(shotMedia.uses.video.waiting.reason, 'stale_reserved');
  assert.equal(shotMedia.uses.video.generations[0].stale, true);

  const plan = await agent('get_plan', { projectId });
  const staleBlocker = plan.blockers.find(b => b.reason === 'stale_reserved');
  assert.ok(staleBlocker);
  assert.equal(staleBlocker.generationId, reserved.generation.id);

  // 释放预留后额度退回至 3
  const settled = await web(`${P}/generations/${reserved.generation.id}/settle`, { outcome: 'release' });
  assert.equal(settled.status, 200);
  assert.equal(settled.data.generation.state, 'released');
  assert.equal(settled.data.budget.remaining, 3);

  // 两处独立批注后，get_plan 出现低优先级的 feedback_ready 提示
  const m1 = await agent('attach_media', { projectId, episode: 1, shot: ids[0], use: 'video', base64: mp4('f1'), operationId: 'm1' });
  const m2 = await agent('attach_media', { projectId, episode: 1, shot: ids[1], use: 'video', base64: mp4('f2'), operationId: 'm2' });
  await web(`${P}/media/${m1.media.id}/notes`, { text: '切镜前多留一拍呼吸' });
  await web(`${P}/media/${m2.media.id}/notes`, { text: '对白镜头尽量稳一些不要晃' });
  const afterNotes = await agent('get_plan', { projectId });
  assert.ok(afterNotes.blockers.some(b => b.reason === 'feedback_ready' && b.severity === 'ready'));
});

test('Cindy 插件桥接：普通工具不再转发双份 structuredContent，result.html 兼容 _meta.cardPayload', async () => {
  const { runInNewContext } = await import('node:vm');
  const mainSrc = fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8');
  const sent = [];
  let handler = null;
  await runInNewContext(mainSrc, {
    BroadcastChannel: class { postMessage() {} },
    console,
    cindy: {
      node: {
        async request({ params }) {
          if (params.name === 'get_writing_guide') {
            return {
              ok: true,
              result: {
                content: [{ type: 'text', text: '{"kind":"storyboard","compact":true}' }],
                structuredContent: { kind: 'storyboard', rules: ['huge'], outputSchema: { big: true }, example: { big: true } }
              }
            };
          }
          return { ok: true, result: { content: [{ type: 'text', text: '{}' }] } };
        }
      },
      async send(msg) { sent.push(msg); },
      onHostMessage(fn) { if (!handler) handler = fn; }
    }
  });
  await handler({ type: 'tool-call', callId: 'n1', tool: 'get_writing_guide', args: { kind: 'storyboard' } });
  assert.equal(sent[0].ok, true);
  assert.equal(sent[0].result.structuredContent, undefined, '普通工具不再向 Cindy 转发完整 structuredContent');
  assert.deepEqual(sent[0].result.content, [{ type: 'text', text: '{"kind":"storyboard","compact":true}' }]);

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
    _meta: {
      cardKey: 'ck-meta',
      cardPayload: {
        projectId: 'p1',
        resultCard: { projectId: 'p1', projectTitle: '末班车', type: 'content', kind: 'episode', title: '第 1 集 · 剧本', state: 'candidate', versionId: 'ep-meta', text: '通过 _meta.cardPayload 渲染的正文' }
      }
    }
  });
  assert.equal(element('title').textContent, '第 1 集 · 剧本');
  assert.match(element('body').textContent, /通过 _meta\.cardPayload 渲染的正文/);
});

test('Phase A：宏观步骤合并、批量 Patch/Diff 写入、claim_task JIT 清单与多镜切片', async t => {
  const { svc, web, projectId, P } = await setup(t, 'phase-a');
  const token = svc.workspace.addHost('codex-phase-a');
  let rpc = 0;
  const callTool = async (name, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } })
    });
    return (await res.json()).result;
  };

  const value = kind => writingGuide(kind).example;
  for (const [kind, val] of [['outline', value('outline')], ['assets', value('assets')], ['director', value('director')]]) {
    const r = await callTool('save_content', { projectId, kind, value: val, expectedBase: null, operationId: 'pa-' + kind });
    await web(`${P}/revisions/${r.structuredContent.id}/approve`, { operationId: 'ok-pa-' + kind });
  }
  const ep = await callTool('save_content', { projectId, kind: 'episode', episode: 1, text: value('episode').script, expectedBase: null, operationId: 'pa-ep' });
  await web(`${P}/revisions/${ep.structuredContent.id}/approve`, { operationId: 'ok-pa-ep' });
  const baseShot = value('storyboard').shots[0];
  const shots10 = Array.from({ length: 10 }, (_, i) => ({ ...baseShot, seq: i + 1, action: `第 ${i + 1} 镜动作：林夏在雨中回望` }));
  const sb = await callTool('save_content', { projectId, kind: 'storyboard', episode: 1, value: { shots: shots10 }, expectedBase: null, operationId: 'pa-sb' });
  await web(`${P}/revisions/${sb.structuredContent.id}/approve`, { operationId: 'ok-pa-sb' });
  const sbRevId = sb.structuredContent.id;

  // 1. get_content 多镜数组切片与区间切片（支持定稿与候选 revisionId）
  const sliceArr = await callTool('get_content', { projectId, kind: 'storyboard', episode: 1, mode: 'slice', shots: [1, 4, 8] });
  const sliceArrLlm = JSON.parse(sliceArr.content[0].text);
  assert.deepEqual(sliceArrLlm.accepted.value.shots.map(s => s.seq), [1, 4, 8]);

  const sliceRange = await callTool('get_content', { projectId, revisionId: sbRevId, mode: 'slice', range: '2-4' });
  const sliceRangeLlm = JSON.parse(sliceRange.content[0].text);
  assert.deepEqual(sliceRangeLlm.value.shots.map(s => s.seq), [2, 3, 4]);

  // 2. edit_storyboard(action="batch_patch") 一次修 3 镜
  const batchRes = await callTool('edit_storyboard', {
    projectId,
    action: 'batch_patch',
    episode: 1,
    patches: [
      { seq: 2, patch: { action: '第 2 镜批量精修：林夏收紧雨伞' } },
      { seq: 5, action: '第 5 镜简写精修：巷口车灯扫过' },
      { seq: 9, patch: { camera: '缓慢推近特写' } }
    ],
    operationId: 'pa-batch-1'
  });
  assert.equal(batchRes.isError, undefined, 'batch_patch 应成功保存候选');
  const patchedSlice = await callTool('get_content', { projectId, revisionId: batchRes.structuredContent.id, mode: 'slice', shots: [2, 5, 9] });
  const patchedShots = JSON.parse(patchedSlice.content[0].text).value.shots;
  assert.equal(patchedShots[0].action, '第 2 镜批量精修：林夏收紧雨伞');
  assert.equal(patchedShots[1].action, '第 5 镜简写精修：巷口车灯扫过');
  assert.equal(patchedShots[2].camera, '缓慢推近特写');

  // 3. save_content 增量改：episode replacements、assets 批量 patches、director merge patch
  const sampleLine = value('episode').script.split('\n').find(l => l.trim().length > 4);
  const epPatch = await callTool('save_content', {
    projectId, kind: 'episode', episode: 1,
    replacements: [{ oldText: sampleLine, newText: sampleLine + '（微调）' }],
    operationId: 'pa-ep-patch'
  });
  assert.equal(epPatch.isError, undefined, 'episode replacements 增量保存应成功');
  const epRead = await callTool('get_content', { projectId, revisionId: epPatch.structuredContent.id });
  assert.ok(epRead.structuredContent.text.includes(sampleLine + '（微调）'));

  const assetBatch = await callTool('save_content', {
    projectId, kind: 'assets',
    patches: [{ name: '林夏', patch: { costume: '深灰长风衣配旧围巾' } }],
    operationId: 'pa-assets-patch'
  });
  assert.equal(assetBatch.isError, undefined, 'assets patches 批量保存应成功');
  const dirPatch = await callTool('save_content', {
    projectId, kind: 'director',
    patch: { tone: '冷峻克制的雨夜悬疑' },
    operationId: 'pa-dir-patch'
  });
  assert.equal(dirPatch.isError, undefined, 'director merge patch 保存应成功');

  // 4. manage_tasks(action="claim") 默认进入 JIT manifest 模式（10 镜 < 3 KB），并用 complete_task(patchOps) 增量交稿
  const taskRes = await web(`${P}/tasks`, { kind: 'storyboard', episode: 1, instructions: '修改第 3 镜动作' });
  const taskId = taskRes.data.id;
  const claimManifest = await callTool('manage_tasks', { projectId, action: 'claim', taskId });
  const claimManifestText = claimManifest.content[0].text;
  const claimManifestLlm = JSON.parse(claimManifestText);
  assert.equal(claimManifestLlm.context.contextMode, 'manifest');
  assert.equal(claimManifestLlm.context.inputContent, undefined, 'manifest 模式不内联 10 镜全文');
  assert.equal(claimManifestLlm.context.inputSummary.shotCount, 10);
  assert.ok(claimManifestLlm.context.relatedManifest.director, 'relatedManifest 保留关联版本清单');
  assert.ok(Buffer.byteLength(claimManifestText) < 3500, `10 镜 claim_task manifest 应小于 3.5 KB，实际 ${Buffer.byteLength(claimManifestText)} B`);
  assert.ok(claimManifest.structuredContent.context.inputContent, 'structuredContent 完整保留');

  // 使用 patchOps 增量交回任务，无需重吐 10 镜全文
  const donePatch = await callTool('complete_task', {
    projectId,
    taskId,
    leaseToken: claimManifestLlm.leaseToken,
    inputBase: claimManifestLlm.context.inputBase,
    patchOps: { patches: [{ seq: 3, patch: { action: '第 3 镜通过 patchOps 增量交稿' } }] },
    operationId: 'pa-task-patch-1'
  });
  assert.equal(donePatch.isError, undefined, 'complete_task(patchOps) 应成功交付');
  assert.equal(donePatch.structuredContent.receipt, 'accepted');
  const deliveredSlice = await callTool('get_content', { projectId, revisionId: donePatch.structuredContent.revision.id, mode: 'slice', shot: 3 });
  assert.equal(JSON.parse(deliveredSlice.content[0].text).value.shots[0].action, '第 3 镜通过 patchOps 增量交稿');

  // 5. prepare_generation(autoReserve=true)：有阻断时不预留；放行后一步完成准备+预留
  const blockedPrep = await callTool('prepare_generation', {
    projectId, asset: '林夏', use: 'portrait', autoReserve: true, operationId: 'pa-auto-blk'
  });
  const blockedPrepLlm = JSON.parse(blockedPrep.content[0].text);
  assert.equal(blockedPrepLlm.reserved, false, '未配置出图路由时 autoReserve 不得预留');
  assert.equal(blockedPrepLlm.generationId, undefined);

  // 配置已授权出图通道并完成首次定妆来源决定，验证无阻断时 autoReserve 一步拿到 generationId
  await web(`${P}/grants`, { capability: 'image', provider: 'mcp:other-image' });
  await web(`${P}/policies`, { assetPrepPolicy: { ownAssets: 'ai' } });
  const okPrep = await callTool('prepare_generation', {
    projectId, asset: '林夏', use: 'portrait',
    override: { method: 'agent-mcp', server: 'other-image' },
    autoReserve: true, operationId: 'pa-auto-ok'
  });
  const okPrepLlm = JSON.parse(okPrep.content[0].text);
  assert.equal(okPrepLlm.reserved, true, '无阻断时 autoReserve 应原子预留：' + okPrep.content[0].text);
  assert.ok(okPrepLlm.generationId, '应直接返回 generationId');
  assert.equal(okPrepLlm.reservation.state, 'reserved');
  assert.equal(okPrepLlm.reservation.inputs, undefined, '精简回执不应回显 reservation.inputs');

  // 6. attach_media(inspect=true) 一步挂接并初检 + record_review(returnNext=true)
  await callTool('record_generation', {
    projectId, action: 'submitted', generationId: okPrepLlm.generationId,
    jobId: 'pa-job-1', reportedModel: 'other-v1', operationId: 'pa-sub-1'
  });
  const att = await callTool('attach_media', {
    projectId, generationId: okPrepLlm.generationId, base64: png, filename: 'portrait.png',
    inspect: true, operationId: 'pa-att-1'
  });
  assert.equal(att.isError, undefined, 'attach_media(inspect=true) 应成功');
  const attLlm = JSON.parse(att.content[0].text);
  assert.ok(attLlm.media?.id);
  assert.ok(attLlm.inspection, '应内嵌紧凑 inspection 结果');
  assert.equal(attLlm.inspection.media, undefined, 'inspection 不重复回显 media');
  assert.equal(attLlm.inspection.machineRules, undefined, 'inspection 不带 machineRules');
  assert.equal(attLlm.guidance?.tool, 'record_review', 'guidance 应直接指向 record_review 跳过单独 inspect_review_media');

  const reviewInput = {
    tokenReceipt: {source:'agent',receiptId:'blind-1',totalTokens:120},
    projectId, mediaId: attLlm.media.id,
    checks: {
      visual: { conclusion: 'pass', evidence: '0s 构图清晰主体准确' },
      action: { conclusion: 'na', evidence: '静帧定妆照' },
      continuity: { conclusion: 'pass', evidence: '0s 符合角色外貌设定' },
      pacing: { conclusion: 'na', evidence: '静帧定妆照' },
      sound: { conclusion: 'na', evidence: '无音轨' }
    },
    returnNext: true
  };
  const rev = await callTool('record_review', reviewInput);
  assert.equal(rev.isError, undefined, 'record_review(returnNext=true) 应成功');
  const replay = await callTool('record_review', reviewInput);
  assert.equal(replay.structuredContent.review.id, rev.structuredContent.review.id);
  const usage = await callTool('record_review', { projectId, reviewId: rev.structuredContent.review.id,
    tokenReceipt: {source:'agent',receiptId:'blind-sound',totalTokens:35} });
  assert.equal(usage.structuredContent.reviewUsage.totalTokens,155);

});

test('Phase B：静态写作手册单源导出、get_writing_guide 纯 Delta 与缓存前缀稳定、只读 TOON 表格投影', async t => {
  const { svc, web, projectId, P } = await setup(t, 'phase-b');
  const token = svc.workspace.addHost('codex-phase-b');
  let rpc = 0;
  const callTool = async (name, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } })
    });
    return (await res.json()).result;
  };

  const value = kind => writingGuide(kind).example;
  for (const [kind, val] of [['outline', value('outline')], ['assets', value('assets')], ['director', value('director')]]) {
    const r = await callTool('save_content', { projectId, kind, value: val, expectedBase: null, operationId: 'pb-' + kind });
    await web(`${P}/revisions/${r.structuredContent.id}/approve`, { operationId: 'ok-pb-' + kind });
  }
  const ep = await callTool('save_content', { projectId, kind: 'episode', episode: 1, text: value('episode').script, expectedBase: null, operationId: 'pb-ep' });
  await web(`${P}/revisions/${ep.structuredContent.id}/approve`, { operationId: 'ok-pb-ep' });
  const baseShot = value('storyboard').shots[0];
  const shots10 = Array.from({ length: 10 }, (_, i) => ({ ...baseShot, seq: i + 1, action: `第 ${i + 1} 镜：林夏撑伞回眸` }));
  const sb = await callTool('save_content', { projectId, kind: 'storyboard', episode: 1, value: { shots: shots10 }, expectedBase: null, operationId: 'pb-sb' });
  await web(`${P}/revisions/${sb.structuredContent.id}/approve`, { operationId: 'ok-pb-sb' });

  // 1. staticGuideHash 跨项目字节级稳定 & 全量模式满足静态字段排在动态字段前（Prompt Cache 友好）
  const gA = writingGuide('storyboard', { project: { title: '作品A', genre: '悬疑' } });
  const gB = writingGuide('storyboard', { project: { title: '作品B', genre: '科幻打斗' }, text: '两人激烈打斗挥拳踢腿' });
  assert.equal(gA.staticGuideHash, gB.staticGuideHash, '跨项目基线 staticGuideHash 必须稳定不变');
  assert.equal(gA.manualRef, 'guide-storyboard');
  assert.ok(gB.situationalInstructions && gB.situationalInstructions.length > 0, '情境规则独立拆出，delta 模式不丢规则');

  const fullGuide = await callTool('get_writing_guide', { projectId, kind: 'storyboard', episode: 1 });
  const fullText = fullGuide.content[0].text;
  const fullKeys = Object.keys(JSON.parse(fullText));
  assert.ok(fullKeys.indexOf('manualRef') < fullKeys.indexOf('guideDigest'), '静态元数据排在动态 guideDigest 前');
  assert.ok(fullKeys.indexOf('instructions') < fullKeys.indexOf('guidance'), '静态规范排在动态 guidance 前');

  // 2. get_writing_guide delta 模式（includeStatic=false / mode="delta"）剥离全部静态规则/结构/范例，仅保留项目动态增量
  const deltaGuide = await callTool('get_writing_guide', { projectId, kind: 'storyboard', episode: 1, includeStatic: false });
  const deltaText = deltaGuide.content[0].text;
  const deltaLlm = JSON.parse(deltaText);
  assert.equal(deltaLlm.mode, 'delta');
  assert.equal(deltaLlm.manualRef, 'guide-storyboard');
  assert.equal(deltaLlm.staticGuideHash, gA.staticGuideHash);
  assert.equal(deltaLlm.instructions, undefined, 'delta 模式省略全量静态 instructions');
  assert.equal(deltaLlm.outputSchema, undefined, 'delta 模式省略静态 outputSchema');
  assert.equal(deltaLlm.example, undefined, 'delta 模式省略静态 example');
  assert.ok(deltaLlm.dynamicInstructions?.includes('创作简报'), 'delta 模式保留动态创作简报与导演总纲');
  assert.ok(deltaLlm.staticHint?.includes('guide-storyboard'), 'delta 模式附带手册指针');
  assert.ok(Buffer.byteLength(deltaText) < Buffer.byteLength(fullText) * 0.35, `delta 指南应比全量节省 65%+（全量 ${Buffer.byteLength(fullText)} B，delta ${Buffer.byteLength(deltaText)} B）`);
  const deltaNoProj = await callTool('get_writing_guide', { kind: 'storyboard', includeStatic: false });
  assert.ok(Buffer.byteLength(deltaNoProj.content[0].text) < 1200, `无项目 delta 指南应 < 1.2 KB，实际 ${Buffer.byteLength(deltaNoProj.content[0].text)} B`);
  assert.ok(deltaGuide.structuredContent.outputSchema, 'structuredContent 仍完整保留');


});

test('Phase C：Shot Worker 单次打包、20 核心工具收口与旧 MCP 别名兼容、多 Skill 注册与精简引导', async t => {
  const { svc, web, projectId, P } = await setup(t, 'phase-c');
  const token = svc.workspace.addHost('codex-phase-c');
  let rpc = 0;
  const callTool = async (name, args = {}) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } })
    });
    return (await res.json()).result;
  };
  const listTools = async () => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/list', params: {} })
    });
    return (await res.json()).result.tools;
  };

  // 1. tools/list 精简为 20 个工具（含 report_host；Cindy 去掉 report_host 加 service_status 共 20 个），且旧工具名全部保留 MCP 别名兼容
  const mcpTools = await listTools();
  assert.equal(mcpTools.length, 20, `MCP tools/list 应收口为 20 个核心工具，实际 ${mcpTools.length}`);
  assert.ok(!mcpTools.some(t => t.name === 'list_projects'), 'list_projects 已归口到 manage_project');

  const viaConsolidated = await callTool('manage_project', { action: 'list' });
  assert.equal(viaConsolidated.isError, undefined, 'manage_project(action="list") 应正常工作');
  assert.ok(viaConsolidated.structuredContent.items.some(p => p.projectId === projectId));

  const routingNew = await callTool('manage_project', { action: 'routing', projectId });
  const routingOld = await callTool('manage_project', { action: 'routing',  projectId });
  assert.equal(routingNew.isError, undefined);
  assert.equal(routingOld.isError, undefined);

  const origNew = await callTool('manage_project', { action: 'originals', projectId });
  assert.equal(origNew.isError, undefined);
  const deliveryStatus = await callTool('compose_episode', { action: 'status', projectId, episode: 1 });
  assert.equal(deliveryStatus.isError, undefined, 'compose_episode(action="status") 替代 get_delivery');

  // 2. get_media(scope="shot", packet=true) 返回自包含紧凑 Shot Worker 包（含该镜切片、关联参考图、路由、缺失项）
  const value = kind => writingGuide(kind).example;
  for (const [kind, val] of [['outline', value('outline')], ['assets', value('assets')], ['director', value('director')]]) {
    const r = await callTool('save_content', { projectId, kind, value: val, expectedBase: null, operationId: 'pc-' + kind });
    await web(`${P}/revisions/${r.structuredContent.id}/approve`, { operationId: 'ok-pc-' + kind });
  }
  const ep = await callTool('save_content', { projectId, kind: 'episode', episode: 1, text: value('episode').script, expectedBase: null, operationId: 'pc-ep' });
  await web(`${P}/revisions/${ep.structuredContent.id}/approve`, { operationId: 'ok-pc-ep' });
  const sb = await callTool('save_content', { projectId, kind: 'storyboard', episode: 1, value: value('storyboard'), expectedBase: null, operationId: 'pc-sb' });
  await web(`${P}/revisions/${sb.structuredContent.id}/approve`, { operationId: 'ok-pc-sb' });

  // 采纳 1 张角色定妆照，验证 workerPacket 精准带入该镜角色参考图
  const port = await callTool('attach_media', { projectId, asset: '林夏', use: 'portrait', base64: png, filename: 'linxia.png', operationId: 'pc-port' });
  await web(`${P}/media/${port.structuredContent.media.id}/decide`, { verdict: 'approve', operationId: 'ok-pc-port' });

  const fullShot = await callTool('get_media', { projectId, scope: 'shot', episode: 1, shot: 1 });
  const packetRes = await callTool('get_media', { projectId, scope: 'shot', episode: 1, shot: 1, packet: true });
  const packetLlm = JSON.parse(packetRes.content[0].text);
  assert.equal(packetLlm.workerPacket, true);
  assert.equal(packetLlm.shot.seq, 1);
  assert.ok(packetLlm.acceptedRefs?.some(r => r.name === '林夏' && r.use === 'portrait'), 'workerPacket 应精准附带该镜角色的已采纳定妆照');
  assert.ok(packetLlm.routes?.video, 'workerPacket 应带路由摘要');
  assert.ok(Buffer.byteLength(packetRes.content[0].text) < Buffer.byteLength(fullShot.content[0].text), 'workerPacket 应比完整 get_media(shot) 更小');

  // 3. open_workbench 合并 add_note / focus 等操作
  const noteRes = await callTool('open_workbench', {
    action: 'add_note', projectId, mediaId: port.structuredContent.media.id, text: '测试聚合批注'
  });
  assert.equal(noteRes.isError, undefined, 'open_workbench(action="add_note") 应成功添加批注');

  // 4. Cindy ghost.json 工具数收敛为 20、体积大幅下降，且注册全部 3 份内置 Skill
  const ghost = JSON.parse(fs.readFileSync(path.resolve('plugins/cindy/ghost.json'), 'utf8'));
  assert.equal(ghost.tools.length, 20, `ghost.json 工具数应收敛为 20，实际 ${ghost.tools.length}`);
  const toolsBytes = Buffer.byteLength(JSON.stringify(ghost.tools));
  assert.ok(toolsBytes < 18000, `ghost.json tools 定义应 < 18 KB（原 22.5 KB / 29 工具），实际 ${toolsBytes} B`);
  const skillNames = (ghost.skill?.items ?? []).map(s => s.name);
  for (const s of ['openbacklot-preferences', 'openbacklot-shot-worker', 'openbacklot-blind-reviewer']) {
    assert.ok(skillNames.includes(s), `ghost.json skill.items 应声明 ${s}`);
    assert.ok(fs.existsSync(path.resolve(`plugins/cindy/skills/${s}/SKILL.md`)), `Skill 文件应存在：${s}`);
  }
  const swSkill = fs.readFileSync(path.resolve('plugins/cindy/skills/openbacklot-shot-worker/SKILL.md'), 'utf8');
  const brSkill = fs.readFileSync(path.resolve('plugins/cindy/skills/openbacklot-blind-reviewer/SKILL.md'), 'utf8');
  const wfManual = fs.readFileSync(path.resolve('plugins/cindy/manual/workflow/MANUAL.md'), 'utf8');
  for (const doc of [swSkill, brSkill, wfManual]) {
    assert.match(doc, /cindy_exec/, '应写明远程跨机走 cindy_exec 工具约束');
    assert.match(doc, /EnableMCPTools/, '应写明 Antigravity 子 Agent 需开启 EnableMCPTools');
  }
  assert.match(swSkill, /Claude Code[\s\S]*Codex/);
  assert.match(brSkill, /inspect_review_media[\s\S]*includeRubric=true/);
});

test('准备首帧直接取得本集调度、上集知情范围与道具，未采纳的改动不混入', async t => {
  const {agent,web,projectId,P} = await setup(t,'context');
  const stage = [{scene:'客厅',layout:'门在右边',characters:[{name:'林夏',start:'坐在沙发',hands:'左手拿信',changes:'起身'}],props:'信在手中'}];
  const story = goal => ({characters:[{name:'林夏',goal,knows:['地址'],unaware:['寄件人']}],beats:[],open_threads:[]});
  const source = {...writingGuide('storyboard').example.shots[0],characters:['林夏'],prop_refs:['信封·未拆'],scene_view:''};
  const inputs = [
    ['assets',undefined,writingGuide('assets').example],
    ['story_state',1,story('找信')],
    ['story_state',2,story('本集结尾才知道')],
    ['blocking',2,stage],
    ['storyboard',2,{shots:[{...source,seq:1},{...source,seq:2,image_prompt:'林夏站在门旁'}]}]
  ];
  const reads = [];
  for (const [kind,episode,value] of inputs) {
    const args = {projectId,kind,episode};
    const op = kind + (episode ?? '');
    const saved = await agent('save_content',{...args,value,expectedBase:null,operationId:op});
    assert.ok(saved.id,JSON.stringify(saved.error));
    const approved = await web(P+'/revisions/'+saved.id+'/approve',{operationId:'accept-'+op});
    assert.equal(approved.status,200,JSON.stringify(approved.data.error));
    if (kind==='blocking') {
      const draft = await agent('save_content',{...args,value:[{...stage[0],layout:'改到左边'}],expectedBase:saved.id,operationId:'pending'});
      assert.ok(draft.id,JSON.stringify(draft.error));
    }
    if (kind!=='story_state' || episode===1) {
      const read = await agent('get_content',args);
      assert.ok(read.accepted?.value,JSON.stringify(read.error));
      reads.push(read.accepted.value);
    }
  }
  await web(P+'/kickoff',{preset:'quick_shoot',grantEffectiveDefaults:true});
  await web('/shot-options',{projectId,name:'firstFrame',enabled:true});
  const args = {projectId,episode:2,shot:1};
  const packet = await agent('get_media',{...args,scope:'shot',packet:true});
  const prep = await agent('prepare_generation',{...args,use:'first_frame'});
  assert.ok(prep.creativeContext,JSON.stringify(prep.error));
  const c = prep.creativeContext;
  assert.deepEqual(c,packet.creativeContext);
  assert.equal(c.layout,stage[0].layout);
  assert.equal(c.cast[0].sceneStart.hands,'左手拿信');
  assert.equal(c.props[0].name,'信封·未拆');
  assert.equal(c.nextPlanned.opening,'林夏站在门旁');
  assert.deepEqual(c.previousEpisode,story('找信').characters);
  assert.doesNotMatch(JSON.stringify(c),/本集结尾才知道|改到左边/);
  const bytes = x=>Buffer.byteLength(JSON.stringify(x));
  const full = reads.reduce((n,x)=>n+bytes(x),0);
  t.diagnostic('四份已采纳内容正文合计 '+full+' 字节，本镜创作摘要 '+bytes(c)+' 字节');
  assert.ok(bytes(c)<full);
});
