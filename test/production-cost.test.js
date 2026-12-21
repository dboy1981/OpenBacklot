// 制作计划每一步的用时与 Token：只用已有记录，不分摊没有依据的用量；成片送审后不再要求重复审片。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runInNewContext } from 'node:vm';
import { createProject, openProject } from '../packages/project/index.js';
import { deliveryState } from '../apps/service/delivery-plan.js';

const MIN = 60000;
function work(t, options = {}) {
  let clock = Date.parse('2026-12-21T08:00:00Z');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-cost-'));
  const root = path.join(dir, 'work');
  createProject(root);
  const project = openProject(root, { now: () => clock, ...options });
  t.after(() => { try { project.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  const plan = project.plans.createPlan({ template: 'delivery', title: '第 5 集', spec: { episode: 5 }, steps: [], actor: 'user:web' });
  project.plans.setPlan(plan.id, { state: 'running', started: new Date(clock).toISOString() }, { event: 'running', actor: 'user:web' });
  const steps = [{ key: 'shot:aaa', seq: 1 }, { key: 'shot:bbb', seq: 2 }];
  const take = (shot, use, wait, review, outcome = 'pass') => {
    const slot = `shot/E005/${shot}/${use}`;
    const order = project.media.reserve(slot, { capability: use === 'video' ? 'video' : 'image' });
    project.media.updateGeneration(order.id, 'submitted', { jobId: 'job-' + order.id });
    clock += wait * MIN;
    const media = project.media.addMedia(slot, Buffer.from(order.id), { kind: use === 'video' ? 'video' : 'image', ext: use === 'video' ? 'mp4' : 'png', generation: order.id });
    clock += review * MIN;
    project.media.addReview(media.id, { outcome, checks: {}, reasons: [] });
    return media;
  };
  return { dir, root, project, steps, take, advance: m => { clock += m * MIN; }, now: () => clock,
    cost: () => project.productionCost.forPlan(project.plans.plan(plan.id), steps) };
}
const turn = (project, key, targets, usage, parts) =>
  project.media.recordTurnUsage({ key, role: 'chat', reason: 'completed', targets, usage, parts });

test('各镜分开计算等素材与审片，衔接和长时间停顿单列', t => {
  const { project, take, advance, cost } = work(t);
  advance(3);
  take('aaa', 'first_frame', 2, 1);
  take('aaa', 'video', 5, 1);
  advance(120);
  take('bbb', 'video', 6, 2);
  const { total, byStep } = cost();
  assert.deepEqual([byStep.get('shot:aaa').waitMs, byStep.get('shot:aaa').reviewMs, byStep.get('shot:aaa').totalMs], [7 * MIN, 2 * MIN, 9 * MIN]);
  assert.equal(byStep.get('shot:bbb').totalMs, 8 * MIN);
  assert.equal(byStep.get('shot:aaa').tokens, null);
  assert.deepEqual([total.imageMs, total.videoMs, total.reviewMs, total.otherMs], [2 * MIN, 11 * MIN, 4 * MIN, 3 * MIN]);
  assert.equal(total.pausedMs, 120 * MIN);
  assert.equal(total.activeMs, 20 * MIN);
  advance(15);
  project.plans.setPlan(project.plans.plans()[0].id, { state: 'completed' }, { event: 'completed', actor: 'user:web' });
  assert.equal(cost().total.activeMs, 20 * MIN, '等用户采纳的时间不算制作用时');
});

test('逐请求用量归到镜头，剩余与作品级用量单列，重复结算不累加，超出总量的明细不采用', t => {
  const { project, take, cost, advance } = work(t);
  take('aaa', 'video', 5, 1);
  const targets = [{ episode: 5, shot: 'aaa', stage: 'generation' }, { episode: 5, shot: '2', stage: 'review' }, { episode: 5 }, {}];
  const parts = [{ target: 0, usage: { inputTokens: 10, cacheReadTokens: 100 } }, { target: 1, usage: { outputTokens: 7 } }, { target: 2, usage: { inputTokens: 3 } }];
  const usage = { inputTokens: 20, outputTokens: 9, cacheReadTokens: 100 };
  assert.equal(turn(project, 'one', targets, usage, parts).recorded, true);
  assert.equal(turn(project, 'one', targets, usage, parts).recorded, false);
  let c = cost();
  assert.equal(c.byStep.get('shot:aaa').tokens, 110);
  assert.equal(c.byStep.get('shot:bbb').tokens, 7);
  assert.deepEqual(c.total.tokens, { steps: 117, episode: 12, shared: null });
  turn(project, 'over', [{ episode: 5, shot: 'aaa' }, { episode: 5, shot: 'bbb' }], { inputTokens: 5 }, [{ target: 0, usage: { inputTokens: 50 } }]);
  turn(project, 'none', [{}], { cacheReadTokens: 1000 });
  turn(project, 'other', [{ episode: 6, shot: 'zzz' }], { inputTokens: 9999 });
  c = cost();
  assert.deepEqual(c.total.tokens, { steps: 117, episode: 17, shared: { turns: 1, tokens: 1000 } });
  advance(300);
  turn(project, 'later', [{}], { inputTokens: 5000 });
  assert.equal(cost().total.tokens.shared.tokens, 1000);
});

test('v32 作品升级后可用，旧轮次没有明细时不猜测', t => {
  const { project, root, steps } = work(t);
  turn(project, 'old', [{ episode: 5, shot: 'aaa' }, { episode: 5, shot: 'bbb' }], { inputTokens: 40 });
  project.close();
  const db = new DatabaseSync(path.join(root, '.openbacklot', 'project.sqlite'));
  db.exec('DROP TABLE cindy_turn_parts; PRAGMA user_version=32');
  db.close();
  const reopened = openProject(root);
  t.after(() => reopened.close());
  const { total, byStep } = reopened.productionCost.forPlan(reopened.plans.plans()[0], steps);
  assert.deepEqual(total.tokens, { steps: null, episode: 40, shared: null });
  assert.equal(byStep.get('shot:aaa').tokens, null);
});

test('插件按请求时间归到随后的调用，子代理和无时间的请求不归，插件中途更新后仍保留此前归属', async t => {
  const main = fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8');
  let clock = 1000, kv = { theme: 'keep' }, sent;
  class FakeDate extends Date { static now() { return clock; } }
  const load = () => {
    let handler;
    runInNewContext(main, { BroadcastChannel: class {}, Date: FakeDate, TextEncoder, console, setTimeout, clearTimeout,
      async fetch(url, init) { assert.equal(url, '/kv'); if (init?.body) kv = JSON.parse(init.body); return { json: async () => structuredClone(kv) }; },
      cindy: { onHostMessage(fn) { handler ??= fn; }, async send() {}, tasks: { capabilities: async () => ({}) },
        node: { async request({ params: { name, arguments: args } }) { if (name === '_turn_usage') sent = args; return { ok: true, result: { structuredContent: {} } }; } } } });
    return handler;
  };
  let handler = load();
  const call = (at, args, context = {}) => { clock = at; return handler({ type: 'tool-call', callId: 'c' + at, tool: 'prepare_generation', args: { projectId: 'p', session_context: { session_id: 's', ...context }, ...args } }); };
  await handler({ type: 'event', name: 'did-turn-start', data: { sessionId: 's' } });
  await call(2000, { episode: 5, shot: 'aaa' });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(kv.theme, 'keep');
  handler = load();
  await call(2500, { episode: 5, shot: 'sub' }, { is_subagent: true });
  await call(3000, { episode: 5, shot: 'bbb' });
  await handler({ type: 'event', name: 'did-turn-end', data: { sessionId: 's', endReason: 'completed', usage: { inputTokens: 100, requests: [
    { inputTokens: 10, requestStartedAt: 1500 }, { inputTokens: 20, requestStartedAt: 2400 }, { inputTokens: 5 },
    { inputTokens: 30, requestStartedAt: 2400, agentRole: 'subagent' }, { inputTokens: 7, requestStartedAt: 9000 }] } } });
  const byShot = Object.fromEntries(sent.parts.map(p => [sent.targets[p.target].shot, p.usage.inputTokens]));
  assert.deepEqual(byShot, { aaa: 10, bbb: 20 });
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(kv.usageTurns, []);
});

test('成片送审后等用户看片，用户采纳即完成；未送审时仍由 Agent 审片', t => {
  const { project } = work(t);
  const plan = project.plans.plans()[0];
  const final = project.media.addMedia('episode/E005/final', Buffer.from('cut'), { kind: 'video', ext: 'mp4', inputs: { manifestDigest: 'd' } });
  const state = () => deliveryState(project, project.plans.plan(plan.id), [], { board: [], selected: new Map(),
    used: { initial: 0, retakes: 0 }, gate: () => null, cutManifest: () => ({ digest: 'd' }), prepare: () => ({}), reviewRoute: { ok: true, method: 'host-evidence' } });
  const checks = { visual: { conclusion: 'pass' }, sound: { conclusion: 'unverified' } };
  project.media.addReview(final.id, { outcome: 'pending', checks, reasons: [] });
  let view = state();
  assert.equal(view.next.action, 'review');
  assert.match(view.next.instruction, /submit_for_review/);
  project.media.submitReview(final.id, 'agent:test');
  view = state();
  assert.equal(view.next, null);
  assert.deepEqual([view.status.kind, view.status.reason, view.status.mediaId], ['waiting_author', 'final_review', final.id]);
  assert.doesNotMatch(view.status.message, /next\.route|record_review/);
  assert.equal(view.status.nextStep, 'Agent 未能核对：声音');
  project.media.decide(final.id, 'accepted', { actor: 'user:web' });
  view = state();
  assert.equal(view.status.kind, 'done');
  assert.equal(view.plan.state, 'completed');
});

test('计划卡片显示每步用时与 Token；中文界面只显示要做的事，不显示给 Agent 的指令', async t => {
  const saved = globalThis.document;
  t.after(() => { if (saved) globalThis.document = saved; else delete globalThis.document; });
  globalThis.document = { createElement: () => ({ children: [], append(...n) { this.children.push(...n); }, addEventListener() {}, setAttribute(k, v) { this[k] = v; } }) };
  const { S } = await import('../apps/workbench/dom.js');
  const { planCard } = await import('../apps/workbench/plan-view.js');
  const { planStatus } = await import('../apps/workbench/production-labels.js');
  const before = S.project;
  t.after(() => { S.project = before; });
  S.project = { projectId: 'p' };
  const read = el => typeof el === 'string' ? el : [el.textContent, ...el.children.map(read)].filter(Boolean).join(' ');
  const step = (seq, cost) => ({ key: 'shot:' + seq, label: `第 ${seq} 镜`, state: 'done', orders: 1, budget: { used: 1, limit: 1, granted: 0 }, cost });
  const text = read(planCard({
    plan: { id: 'x', state: 'running', spec: {}, title: '第 5 集漫剧制作', template: 'delivery' }, used: { initial: 2, maxInitial: 2, retakes: 0, maxRetakes: 1 },
    status: { kind: 'waiting_author', reason: 'final_review', mediaId: 'm', message: '成片第 4 版已送审，等你看片后采纳或退回', nextStep: 'Agent 未能核对：声音' },
    steps: [step(1, { waitMs: 8 * MIN, reviewMs: 4 * MIN, totalMs: 12 * MIN, tokens: 123456 }), step(2, { waitMs: 5 * MIN, reviewMs: 40000, totalMs: 5 * MIN, tokens: null }), step(3, null)],
    cost: { elapsedMs: 0, pausedMs: 0, activeMs: 144 * MIN, imageMs: 22 * MIN, videoMs: 81 * MIN, reviewMs: 22 * MIN, composeMs: MIN, otherMs: 17 * MIN,
      tokens: { steps: 123456, episode: null, shared: { turns: 2, tokens: 17_000_000 } } }
  }));
  for (const expected of ['用时 12 分钟（等素材 8 分钟，审片 4 分钟） · Token 12.3万', '审片 40 秒） · Token 未回报', '开工后用时 2 小时 24 分钟', '等视频 1 小时 21 分钟', '同期另有 1700万 只记到作品', '已送审', '声音', '直接审片'])
    assert.ok(text.includes(expected), expected + '\n' + text);
  const instruction = '按 next.route 核验整集成片，再用 record_review 记录';
  assert.equal(planStatus({ status: { kind: 'waiting_claim', message: instruction }, next: { action: 'review', instruction } }), '等待核对画面和声音');
  assert.equal(planStatus({ status: { kind: 'blocked', message: '额度已用完', nextStep: '追加后继续' } }), '额度已用完。追加后继续');
});

test('跨集/含素材的混合轮次在 turnUsage 中按 cindy_turn_parts 准确拆分回各集与素材，不重复计总账', t => {
  const { project } = work(t);
  project.media.recordTurnUsage({
    key: 'mixed-ep5-assets',
    role: 'chat',
    reason: 'completed',
    targets: [
      { stage: 'assets', asset: '玄一郎' },
      { stage: 'generation', episode: 5, shot: 's1' }
    ],
    usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 10000 },
    parts: [
      { target: 0, usage: { inputTokens: 200, outputTokens: 50, cacheReadTokens: 2000 } },
      { target: 1, usage: { inputTokens: 600, outputTokens: 100, cacheReadTokens: 6000 } }
    ]
  });
  const usage = project.media.projectTokenUsage();
  assert.equal(usage.turns.total.tokens, 11200);
  const byScope = Object.fromEntries(usage.turns.groups.map(g => [g.episode ?? g.workScope, g.tokens]));
  assert.equal(byScope[5], 6700, '第 5 集应拆回 6700 Token');
  assert.equal(byScope.assets, 2250, '设定素材应拆回 2250 Token');
  assert.equal(byScope.project, 2250, '未归属余量 2250 Token 留在作品共用');
  assert.equal(byScope[5] + byScope.assets + byScope.project, usage.turns.total.tokens);
});
