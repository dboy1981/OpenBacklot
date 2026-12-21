// 制作连贯性：没有制作单时一次确认覆盖剩余镜头；取消的制作单可重开；点名重拍归到运行中的制作单；
// 断点回执只给一个下一步并说明授权范围；后台续跑受阻后由当前会话接管，接手推进后自动恢复。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';
import { receiptGuidance } from '../apps/service/tool-guidance.js';
import { cardHandoff, authorizationBrief } from '../apps/service/authorization.js';
import { calibrate, shouldAskUser } from '../packages/production/review-calibration.js';
import { locate } from '../packages/media/tools.js';
import { execFileSync } from 'node:child_process';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const mp4 = tag => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(12), Buffer.from('mdat-' + tag.repeat(64))]).toString('base64');
const value = kind => writingGuide(kind).example;

async function setup(t, name, host = 'codex') {
  let clock = 1_700_000_000_000;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-' + name + '-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50, presenceMs: 400, now: () => clock });
  t.after(() => svc.close().catch(() => {}));
  let rpc = 0;
  const token = svc.workspace.addHost(host);
  const agent = async (tool, args) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name: tool, arguments: args } }) });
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
  const projectId = (await web('/projects/create', { path: path.join(dir, '破狼'), title: '破狼' })).data.projectId;
  return { svc, agent, web, projectId, P: `/projects/${projectId}`, advance: ms => { clock += ms; } };
}

// 大纲（单集）、设定、剧本、定妆照、三镜分镜全部定稿，出片已授权。
async function readyToShoot(c) {
  const { agent, web, projectId, P } = c;
  const outline = { ...value('outline'), episodes: [value('outline').episodes[0]] };
  for (const [tool, kind, extra, v] of [['save_content', 'outline', { kind: 'outline' }, outline], ['save_content', 'assets', { kind: 'assets' }, value('assets')], ['save_content', 'episode', { kind: 'episode', episode: 1 }, null]]) {
    const r = await agent(tool, { projectId, ...extra, ...(kind === 'episode' ? { text: value('episode').script } : { value: v }), expectedBase: null, operationId: kind });
    assert.ok(r.id, JSON.stringify(r.error));
    await web(`${P}/revisions/${r.id}/approve`, { operationId: 'ok-' + kind });
  }
  const shot = value('storyboard').shots[0];
  for (const asset of shot.characters) await web(P + '/media/attach', { asset, use: 'portrait', base64: png });
  const sb = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots: [1, 2, 3].map(n => ({ ...shot, seq: n, action: `第 ${n} 镜` })) }, expectedBase: null, operationId: 'sb' });
  await web(`${P}/revisions/${sb.id}/approve`, { operationId: 'ok-sb' });
  await web(`${P}/grants`, { capability: 'video', provider: 'mcp:mivo-tool' });
  return (await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 })).accepted.value.shots.map(s => s.id);
}

test('无制作单缺镜时引导起草并一次确认；在途订单优先；取消后可见、可重开并保留已用额度；点名重拍归到运行中的制作单', async t => {
  const c = await setup(t, 'continuity');
  const { agent, web, projectId, P } = c;
  const ids = await readyToShoot(c);
  const order = async (args, tag) => {
    const g = await agent('record_generation', { projectId, action: 'reserve', episode: 1, use: 'video', operationId: 'r-' + tag, ...args });
    assert.ok(g.generation, JSON.stringify(g.error));
    await agent('record_generation', { projectId, action: 'submitted', generationId: g.generation.id, jobId: 'job-' + tag, operationId: 's-' + tag });
    return g;
  };
  const deliver = async (g, tag) => (await agent('attach_media', { projectId, generationId: g.generation.id, base64: mp4(tag), operationId: 'a-' + tag })).media;

  // 1. 没有制作单、缺三镜：下一步是起草整集托管单，而不是逐镜询问
  let plan = await agent('get_plan', { projectId, resume: true });
  assert.equal(plan.next.action, 'propose_plan');
  assert.deepEqual(plan.next.missingShots, [1, 2, 3]);
  assert.equal(plan.guidance.tool, 'production_plan');
  assert.deepEqual(plan.guidance.args, { projectId, action: 'propose', template: 'delivery', episode: 1 });
  assert.match(plan.guidance.message, /confirm_plan/);
  assert.equal(plan.authorization.mode, 'none');
  assert.match(plan.authorization.summary, /需要用户确认一次/);

  // 2. 已下单的在途任务排在最前，回执里只有这一个下一步
  const loose = await order({ shot: ids[0] }, 'loose');
  assert.equal(loose.attachedPlan, undefined, '没有运行中的制作单时不挂单');
  plan = await agent('get_plan', { projectId, resume: true });
  assert.equal(plan.next.kind, 'shot');
  assert.equal(plan.next.guidance.jobId, 'job-loose');
  assert.match(plan.guidance.message, /job-loose/);
  await agent('record_generation', { projectId, action: 'failed', generationId: loose.generation.id, reason: '内容审核未通过', operationId: 'f-loose' });

  // 3. 起草并启动逐镜制作单；第 1 镜按计划出片并采纳
  const draft = await agent('production_plan', { projectId, action: 'propose', template: 'shots', episode: 1, fromSeq: 1, throughSeq: 3, maxInitial: 3, maxRetakes: 1 });
  const planId = draft.plan.id;
  assert.equal((await web(`${P}/plans/${planId}/control`, { action: 'start' })).data.plan.state, 'running');
  const first = await deliver(await order({ shot: ids[0], planId }, 'one'), 'one');
  await web(`${P}/media/${first.id}/decide`, { verdict: 'approve', operationId: 'ok-one' });
  const status = () => agent('production_plan', { projectId, action: 'status', planId });
  assert.deepEqual([(await status()).used.initial, (await status()).used.retakes], [1, 0]);

  // 4. 用户点名重拍第 1 镜（不带 planId）：归到制作单，但不占计划额度，也不受游标限制
  const named = await order({ shot: ids[0], autonomous: false }, 'named');
  assert.deepEqual(named.attachedPlan, { id: planId, title: draft.plan.title, counted: false });
  const retake = await deliver(named, 'named');
  assert.equal(retake.inputs.planId, planId, '结果带着制作单编号，审片后回到制作单');
  let s = await status();
  assert.deepEqual([s.used.initial, s.used.retakes, s.cursor.seq], [1, 0, 2]);

  // 5. 当前镜不带 planId 的自主下单同样归单并计入额度；送审卡的接续指向制作单
  const auto = await order({ shot: ids[1] }, 'two');
  assert.equal(auto.attachedPlan.counted, true);
  const second = await deliver(auto, 'two');
  const card = (await agent('complete_task', { projectId, action: 'submit_for_review', type: 'media', versionId: second.id })).resultCard;
  assert.equal(card.handoff.planId, planId);
  assert.match(card.handoff.text, /按制作单/);
  assert.doesNotMatch(card.handoff.text, /额度/);
  assert.equal((await status()).used.initial, 2);

  // 6. 用户取消：新会话仍看得到这张单、谁取消的、为什么，并被引导重开
  await web(`${P}/media/${second.id}/decide`, { verdict: 'approve', operationId: 'ok-two' });
  await web(`${P}/plans/${planId}/control`, { action: 'cancel', reason: '先改分镜' });
  plan = await agent('get_plan', { projectId, resume: true });
  assert.deepEqual(plan.productionPlans, []);
  assert.equal(plan.recentPlans[0].id, planId);
  assert.deepEqual([plan.recentPlans[0].state, plan.recentPlans[0].endedBy, plan.recentPlans[0].reason, plan.recentPlans[0].reopenable], ['cancelled', 'user:web', '先改分镜', true]);
  assert.deepEqual(plan.guidance.args, { projectId, action: 'reopen', planId });
  assert.deepEqual(plan.next.missingShots, [3]);
  assert.equal(plan.authorization.reopenable.id, planId);
  const acceptedCard = (await web(`${P}/results/media/${second.id}`)).data;
  assert.match(acceptedCard.handoff.text, /重开上次取消的制作单.*第 3 镜.*不要逐镜询问/);

  // 7. Agent 可重开为草稿（不花钱），启动仍须用户确认；额度沿用
  const reopened = await agent('production_plan', { projectId, action: 'reopen', planId });
  assert.equal(reopened.plan.state, 'draft');
  assert.equal(reopened.guidance.tool, 'complete_task');
  assert.equal(reopened.guidance.args.action, 'confirm_plan');
  assert.equal((await agent('record_generation', { projectId, action: 'reserve', planId, episode: 1, shot: ids[2], use: 'video', operationId: 'r-early' })).error.code, 'PLAN_NOT_RUNNING');
  assert.equal((await agent('production_plan', { projectId, action: 'confirm', controlAction: 'start', planId, operationId: 'x' })).error.code, 'INVALID', '没有用户原话不能启动');
  assert.equal((await web(`${P}/plans/${planId}/control`, { action: 'start' })).data.plan.state, 'running');
  s = await status();
  assert.deepEqual([s.used.initial, s.cursor.seq], [2, 3]);
  plan = await agent('get_plan', { projectId, resume: true });
  assert.equal(plan.authorization.mode, 'plan');
  assert.match(plan.authorization.summary, /不需要逐镜确认/);

  // 8. 拍完后计划完成；已完成的制作单不能重开
  const third = await deliver(await order({ shot: ids[2], planId }, 'three'), 'three');
  await web(`${P}/media/${third.id}/decide`, { verdict: 'approve', operationId: 'ok-three' });
  assert.equal((await status()).plan.state, 'completed');
  assert.equal((await agent('production_plan', { projectId, action: 'reopen', planId })).error.code, 'CONFLICT');
  plan = await agent('get_plan', { projectId });
  assert.equal(plan.next.guidance.tool, 'compose_episode', '镜头齐了直接合成，不再等用户点按钮');
  assert.equal(plan.next.guidance.owner, 'agent');
});

test('过期的合成失败不再挡路；卡片接续与授权摘要随本集状态变化', () => {
  const failed = upToDate => receiptGuidance('compose_episode', { action: 'status',  projectId: 'p', episode: 1 }, { renders: [{ state: 'failed', upToDate, error: { stepLabel: '第 7 镜', message: 'ffmpeg 失败' } }] });
  assert.match(failed(true).message, /第 7 镜/);
  assert.match(failed(null).message, /第 7 镜/);
  assert.equal(failed(false).tool, 'get_media', '素材已变化的旧失败只是历史');

  const view = (state, runner) => ({ plan: { id: 'pl', title: '第 1 集托管出片', template: 'delivery', state, spec: { episode: 1, maxInitial: 9, maxRetakes: 3 } }, used: { initial: 8, retakes: 1, maxInitial: 9, maxRetakes: 3 }, runner });
  const ended = [{ id: 'old', title: '第 1 集托管出片', template: 'delivery', state: 'cancelled', spec: { episode: 1 } }];
  const missing = [{ seq: 9 }];
  assert.match(cardHandoff({ episode: 1, openViews: [view('running')], missing }).text, /按制作单「第 1 集托管出片」继续/);
  assert.equal(cardHandoff({ episode: 1, openViews: [view('running', { enabled: true })], missing }).runner, true);
  assert.match(cardHandoff({ episode: 1, openViews: [view('running', { enabled: true, error: '离线' })], missing }).text, /直接在当前对话接手/);
  assert.match(cardHandoff({ episode: 1, openViews: [view('draft')], missing }).text, /确认一次范围与授权/);
  assert.match(cardHandoff({ episode: 1, openViews: [view('running')].map(v => ({ ...v, plan: { ...v.plan, spec: { episode: 2 } } })), endedPlans: ended, missing }).text, /重开上次取消的制作单.*第 9 镜.*不要逐镜询问/);
  assert.match(cardHandoff({ episode: 1, missing }).text, /起草整集托管制作单/);
  assert.match(cardHandoff({ episode: 1, missing, ordered: { seq: 9 } }).text, /先查回原任务/);
  assert.match(cardHandoff({ episode: 1 }).text, /合成成片/);

  const project = { automationOptions: () => ({ autoAdvance: true, autoAdopt: false }), policy: () => ({ shotChances: 3 }) };
  const running = authorizationBrief(project, [view('running', { enabled: true, error: '离线' })]);
  assert.equal(running.mode, 'plan');
  assert.equal(running.plan.runner, 'takeover');
  assert.match(running.summary, /首拍 8\/9、重拍 1\/3.*由当前会话直接接手/);
  assert.equal(authorizationBrief(project, [view('paused')]).mode, 'paused');
  const none = authorizationBrief(project, [], ended, { episode: 1, missingShots: [9] });
  assert.deepEqual([none.mode, none.reopenable.id, none.goal], ['none', 'old', '第 1 集：补齐第 9 镜后合成成片']);
});

test('后台续跑受阻后标为待接管；当前会话接手推进后自动恢复续跑', async t => {
  const c = await setup(t, 'takeover');
  const { agent, web, svc, projectId, P } = c;
  const token = svc.workspace.addHost('cindy');
  const runner = body => fetch(svc.url + '/api/cindy-runner', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
  const poll = async () => (await runner({ action: 'poll' })).commands;
  const planId = (await agent('production_plan', { projectId, action: 'propose', template: 'episode', episode: 1 })).plan.id;
  await web(`${P}/plans/${planId}/control`, { action: 'start', runner: 'cindy', maxCalls: 4 });

  const [c1] = await poll();
  await runner({ ...c1, action: 'ack', error: '任务创建失败', code: 'FAILED' });
  assert.deepEqual(await poll(), [], '受阻后不再派发同一步');
  const view = (await web(`${P}/plans/${planId}`)).data;
  assert.equal(view.plan.state, 'running', '计划不因续跑受阻而停止');
  assert.equal(view.runner.takeover, true);
  const blocked = await agent('get_plan', { projectId, resume: true });
  const blocker = blocked.blockers.find(b => b.reason === 'runner_takeover');
  assert.deepEqual([blocker.owner, blocker.planId], ['agent', planId]);
  assert.equal(blocked.authorization.plan.runner, 'takeover');

  // 当前会话接手：领取剧本任务、交稿、用户采纳 → 计划推进到分镜
  const st = await agent('production_plan', { projectId, action: 'status', planId });
  assert.deepEqual([st.guidance.tool, st.guidance.args.action, st.guidance.args.takeover], ['manage_tasks', 'claim', true]);
  const claim = await agent('manage_tasks', st.guidance.args);
  assert.ok(claim.task, JSON.stringify(claim.error));
  const done = await agent('complete_task', { projectId, taskId: claim.task.id, leaseToken: claim.leaseToken, inputBase: claim.inputBase ?? null, content: value('episode').script, operationId: 'ep-done' });
  assert.ok(done.revision, JSON.stringify(done.error));
  await web(`${P}/revisions/${done.revision.id}/approve`, { operationId: 'ok-ep' });

  // 下一步已经换了：旧错误作废，续跑自己接着派发分镜
  const [next] = await poll();
  assert.ok(next, '接手推进后续跑应自动恢复');
  assert.notEqual(next.key, c1.key);
  assert.match(next.text, /taskId=/);
  const healed = (await web(`${P}/plans/${planId}`)).data.runner;
  assert.deepEqual([healed.error, healed.takeover], [null, false]);
});

test('单镜次数用完：停靠该镜继续拍后面的镜头，并用选择卡请用户定夺；都拍完后下一步就是这张卡', async t => {
  const c = await setup(t, 'park');
  const { agent, web, projectId, P } = c;
  const ids = await readyToShoot(c);
  const planId = (await agent('production_plan', { projectId, action: 'propose', template: 'shots', episode: 1, fromSeq: 1, throughSeq: 3, maxInitial: 3, maxRetakes: 5 })).plan.id;
  await web(`${P}/plans/${planId}/control`, { action: 'start' });
  const reserve = (n, op) => agent('record_generation', { projectId, action: 'reserve', planId, episode: 1, shot: ids[n - 1], use: 'video', operationId: op });
  const status = () => agent('production_plan', { projectId, action: 'status', planId });

  for (const i of [1, 2, 3]) {
    const g = (await reserve(1, 'r1-' + i)).generation;
    await agent('record_generation', { projectId, action: 'submitted', generationId: g.id, jobId: 'job1-' + i, operationId: 's1-' + i });
    await agent('record_generation', { projectId, action: 'failed', generationId: g.id, reason: '内容审核未通过', operationId: 'f1-' + i });
  }
  let s = await status();
  assert.equal(s.cursor.seq, 2, '第 1 镜停靠，游标前进到第 2 镜');
  assert.equal(s.next.shot, ids[1]);
  assert.deepEqual([s.blockers[0].reason, s.blockers[0].seq, s.blockers[0].parked], ['needs_grant', 1, true]);
  assert.equal(s.steps[0].parked, true);
  assert.deepEqual(s.guidance.decisionCall, { tool: 'complete_task', args: { projectId, action: 'show_choices', episode: 1, shot: ids[0], planId } });
  assert.match(s.guidance.message, /先按上面的步骤继续其他镜头/);
  assert.equal((await reserve(1, 'r1-4')).error.code, 'AUTONOMY_EXHAUSTED', '停靠的镜头报自己的原因');

  const card = (await agent('complete_task', s.guidance.decisionCall.args)).choiceCard;
  assert.match(card.title, /第 1 集第 1 镜 · 出片次数已用完/);
  assert.deepEqual(card.options.map(o => o.label), ['再给这一镜 1 次机会', '先改这一镜的分镜再拍', '先放着，继续拍其他镜头']);
  assert.match(card.options[0].send, new RegExp(`controlAction="grant_shot", shot="${ids[0]}", extra=1`));
  assert.match(card.reason, /其他镜头不受影响/);

  // 后面的镜头照常拍完
  for (const n of [2, 3]) {
    const g = await reserve(n, 'r-' + n);
    assert.ok(g.generation, JSON.stringify(g.error));
    await agent('record_generation', { projectId, action: 'submitted', generationId: g.generation.id, jobId: 'job-' + n, operationId: 's-' + n });
    const m = await agent('attach_media', { projectId, generationId: g.generation.id, base64: mp4('ok' + n), operationId: 'a-' + n });
    await web(`${P}/media/${m.media.id}/decide`, { verdict: 'approve', operationId: 'ok-' + n });
  }
  s = await status();
  assert.deepEqual([s.plan.state, s.cursor.seq, s.status.reason], ['running', 1, 'needs_grant']);
  assert.equal(s.guidance.tool, 'complete_task');
  assert.equal(s.guidance.args.action, 'show_choices');
  const plan = await agent('get_plan', { projectId });
  assert.equal(plan.next.action, 'decide');
  assert.deepEqual(plan.next.guidance.args, { projectId, action: 'show_choices', episode: 1, shot: ids[0], planId });
  const last = (await agent('complete_task', plan.next.guidance.args)).choiceCard;
  assert.deepEqual(last.options.map(o => o.label), ['再给这一镜 1 次机会', '先改这一镜的分镜再拍']);

  // 用户追加后回到这一镜
  const granted = await agent('production_plan', { projectId, action: 'confirm', controlAction: 'grant_shot', planId, shot: ids[0], extra: 1, userConfirmation: '再给第 1 镜一次机会', operationId: 'grant-1' });
  assert.equal(granted.next.shot, ids[0]);
  assert.deepEqual(granted.blockers, []);
});

test('审片校准：某一项反复被用户推翻才改为先问用户；用户退回过的意见会带回审片', () => {
  const row = (outcome, verdict, failed = [], note = null) => ({ outcome, verdict, note,
    checks: Object.fromEntries(['visual', 'action', 'sound'].map(k => [k, { conclusion: failed.includes(k) ? 'fail' : 'pass' }])) });
  assert.equal(calibrate([]).summary, null);
  const once = calibrate([row('fail', 'accepted', ['action'])]);
  assert.deepEqual(once.lenientItems, [], '一次不算规律');
  const cal = calibrate([row('fail', 'accepted', ['action']), row('fail', 'accepted', ['action', 'visual']), row('fail', 'rejected', ['visual']),
    row('pass', 'accepted'), row('pass', 'rejected', [], '人物穿帮')]);
  assert.deepEqual([cal.pairs, cal.agreed, cal.strict, cal.lenient], [5, 2, 2, 1]);
  assert.deepEqual(cal.lenientItems, ['action']);
  assert.deepEqual(cal.lenientNotes, ['人物穿帮']);
  assert.match(cal.summary, /「动作」反复被推翻.*人物穿帮.*先送审请用户定夺/);
  const fail = items => Object.fromEntries(items.map(k => [k, { conclusion: 'fail' }]));
  assert.deepEqual(shouldAskUser(cal, fail(['action'])).labels, ['动作']);
  assert.equal(shouldAskUser(cal, fail(['action', 'visual'])), null, '还栽在别的项上就照常返修');
  assert.equal(shouldAskUser(cal, { action: { conclusion: 'pass' } }), null);
  // 被推翻两次但也被用户认可两次的项，不算偏严
  assert.deepEqual(calibrate([row('fail', 'accepted', ['sound']), row('fail', 'accepted', ['sound']), row('fail', 'rejected', ['sound']), row('fail', 'rejected', ['sound'])]).lenientItems, []);
});

test('审片校准接入出片流程：只栽在用户不认的那一项时先送审而不是重拍', { skip: !locate().ffmpeg || !locate().ffprobe }, async t => {
  const c = await setup(t, 'calibrate');
  const { agent, web, projectId, P } = c;
  const ids = await readyToShoot(c);
  const file = path.join(os.tmpdir(), 'openbacklot-cal-' + process.pid + '.mp4');
  t.after(() => fs.rmSync(file, { force: true }));
  execFileSync(locate().ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=24:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', file]);
  const b64 = fs.readFileSync(file).toString('base64');
  const checks = failed => Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k, { conclusion: failed.includes(k) ? 'fail' : 'pass', evidence: '0.3 秒处的画面与声音' }]));
  const take = async (n, failed, tag) => {
    const m = await agent('attach_media', { projectId, episode: 1, shot: ids[n - 1], use: 'video', base64: b64, operationId: 'att-' + tag });
    return { media: m.media, review: await agent('record_review', { projectId, mediaId: m.media.id, checks: checks(failed) }) };
  };

  // 前两镜：动作判不过，用户照样采纳
  for (const n of [1, 2]) {
    const { media, review } = await take(n, ['action'], 'a' + n);
    assert.equal(review.review.outcome, 'fail');
    assert.equal(review.askUser, undefined, '还没形成规律时照常返修');
    assert.ok(review.repair);
    await web(`${P}/media/${media.id}/decide`, { verdict: 'approve', operationId: 'ok-' + n });
  }

  // 第三镜：审片前就能看到校准；只栽在动作上 → 先送审
  const m3 = await agent('attach_media', { projectId, episode: 1, shot: ids[2], use: 'video', base64: b64, operationId: 'att-3' });
  const inspected = await agent('inspect_review_media', { projectId, mediaId: m3.media.id });
  assert.deepEqual([inspected.calibration.strict, inspected.calibration.askUserInsteadOfRetake], [2, ['action']]);
  const both = await agent('record_review', { projectId, mediaId: m3.media.id, checks: checks(['action', 'visual']) });
  assert.equal(both.askUser, undefined);
  assert.ok(both.repair, '还有别的问题就照常返修');
  const only = await agent('record_review', { projectId, mediaId: m3.media.id, checks: checks(['action']) });
  assert.deepEqual(only.askUser.items, ['action']);
  assert.equal(only.repair, undefined);
  assert.deepEqual(only.guidance.args, { projectId, action: 'submit_for_review', type: 'media', versionId: m3.media.id });
  assert.match(only.guidance.message, /先把这一版送审请用户定夺/);
});

test('设定库采纳后、首次出图前问一次“图片用谁的”：卡片接续、出图关卡、记录选择后不再问', async t => {
  const c = await setup(t, 'own-assets');
  const { agent, web, projectId, P } = c;
  const outline = { ...value('outline'), episodes: [value('outline').episodes[0]] };
  const save = async (tool, kind, extra, payload) => agent(tool, { projectId, ...extra, ...payload, expectedBase: null, operationId: kind });
  const o = await save('save_content', 'outline', { kind: 'outline' }, { value: outline });
  await web(`${P}/revisions/${o.id}/approve`, { operationId: 'ok-outline' });
  const a = await save('save_content', 'assets', { kind: 'assets' }, { value: value('assets') });
  const e = await save('save_content', 'episode', { kind: 'episode', episode: 1 }, { text: value('episode').script });

  // 设定库与剧本合并送审：采纳前就告诉用户采纳后会先问素材；采纳后的接续就是这张卡
  const batch = (await agent('complete_task', { projectId, action: 'submit_for_review', items: [{ type: 'content', versionId: a.id }, { type: 'content', versionId: e.id }] })).resultCard;
  assert.match(batch.handoff.text, /ask_own_assets/);
  await web(`${P}/revisions/${a.id}/approve`, { operationId: 'ok-assets' });
  await web(`${P}/revisions/${e.id}/approve`, { operationId: 'ok-episode' });
  const accepted = (await web(`${P}/results/content/${a.id}`)).data;
  assert.match(accepted.handoff.text, /询问“图片用谁的”.*不要生成任何图片/);

  const shot = value('storyboard').shots[0];
  const sb = await save('save_content', 'sb', { kind: 'storyboard', episode: 1 }, { value: { shots: [{ ...shot, seq: 1 }] } });
  await web(`${P}/revisions/${sb.id}/approve`, { operationId: 'ok-sb' });
  await web(`${P}/grants`, { capability: 'video', provider: 'mcp:mivo-tool' });
  await web(`${P}/grants`, { capability: 'image', provider: 'mcp:mivo-tool' });
  const who = shot.characters[0];

  // 直接准备定妆照：回执把 Agent 引到选择卡，而不是预留下单
  const prep = await agent('prepare_generation', { projectId, asset: who, use: 'portrait' });
  assert.deepEqual(prep.guidance.args, { projectId, action: 'ask_own_assets' });
  assert.equal(prep.guidance.tool, 'complete_task');

  // 制作单里缺定妆照：不自动出图，停在这张卡
  const planId = (await agent('production_plan', { projectId, action: 'propose', template: 'shots', episode: 1, fromSeq: 1, throughSeq: 1 })).plan.id;
  await web(`${P}/plans/${planId}/control`, { action: 'start' });
  let st = await agent('production_plan', { projectId, action: 'status', planId });
  assert.equal(st.next, null);
  assert.deepEqual(st.guidance.decisionCall, { tool: 'complete_task', args: { projectId, action: 'ask_own_assets' } });

  const card = (await agent('complete_task', { projectId, action: 'ask_own_assets' })).choiceCard;
  assert.deepEqual(card.options.map(x => x.label), ['全部由 AI 生成', '我有自己的素材，全部自己提供', '部分自己提供，其余 AI 生成']);
  assert.match(card.message, new RegExp(who));
  assert.match(card.options[1].send, /set_own_assets", choice="own".*tab="import".*不要生成这些图片/);

  // 没有用户原话不能代记；选了“全部自备”后计划内不自动出图，改为逐张请用户提供
  assert.equal((await agent('manage_project', { projectId, action: 'set_own_assets', choice: 'own' })).error.code, 'INVALID');
  const own = await agent('manage_project', { projectId, action: 'set_own_assets', choice: 'own', userConfirmation: '角色和场景图片我自己提供', operationId: 'own-1' });
  assert.deepEqual([own.ownAssets, own.guidance.tool, own.guidance.args.tab], ['own', 'open_workbench', 'import']);
  st = await agent('production_plan', { projectId, action: 'status', planId });
  assert.equal(st.next, null);
  assert.equal(st.guidance.owner, 'user');
  assert.equal(st.guidance.decisionCall.args.action, 'show_choices');
  const perAsset = (await agent('complete_task', st.guidance.decisionCall.args)).choiceCard;
  assert.ok(perAsset.options.some(x => x.label === '使用我提供的图片'));
  assert.equal((await agent('complete_task', { projectId, action: 'ask_own_assets' })).choiceCard, undefined, '选过就不再问');

  // 改成“全部 AI 生成”后，计划自己准备缺的定妆照
  await agent('manage_project', { projectId, action: 'set_own_assets', choice: 'ai', userConfirmation: '改成全部由 AI 生成', operationId: 'own-2' });
  st = await agent('production_plan', { projectId, action: 'status', planId });
  assert.equal(st.next.action, 'prepare_reference');
  assert.equal(st.next.tool, 'prepare_generation');
  assert.equal((await agent('prepare_generation', { projectId, asset: who, use: 'portrait' })).ownAssets, undefined);
});

test('已经有图片或已上传素材的作品不会被追问图片来源', async t => {
  const c = await setup(t, 'own-assets-skip');
  const { agent, projectId } = c;
  await readyToShoot(c); // 定妆照已由用户上传
  const asked = await agent('complete_task', { projectId, action: 'ask_own_assets' });
  assert.equal(asked.choiceCard, undefined);
  assert.equal(asked.guidance.tool, 'get_plan');
});

test('开局确认：Agent 缺 userConfirmation 仍被拦；获得对话确认后可直接 kickoff_apply 无需先弹开局卡；可选卡片仍列模型', async t => {
  const c = await setup(t, 'kickoff-gate');
  const { agent, projectId } = c;
  // 1. 缺 userConfirmation 必须拦截（守住用户显式同意底线）
  const unconfirmed = await agent('manage_project', {
    projectId, action: 'kickoff_apply', preset: 'managed_fast', grantEffectiveDefaults: true, clearManualReview: true,
    operationId: 'k-0'
  });
  assert.equal(unconfirmed.error.code, 'INVALID');

  // 2. 用户在对话中口头明确同意后，Agent 可直接带 userConfirmation 应用，不再强制要求先弹 6 按钮开局卡
  const applied = await agent('manage_project', {
    projectId, action: 'kickoff_apply', preset: 'managed_fast', grantEffectiveDefaults: true, clearManualReview: true,
    userConfirmation: '按快速托管开拍', operationId: 'k-1'
  });
  assert.equal(applied.error, undefined, JSON.stringify(applied.error));
  assert.equal((await agent('manage_project', { projectId, action: 'kickoff_inspect' })).policies.kickoff.completed, true);

  // 3. 显式调用 confirm_plan 仍兼容可用且列出将使用的模型
  const card = (await agent('complete_task', { projectId, action: 'confirm_plan' })).choiceCard;
  assert.match(card.message, /将使用的模型 ｜ 出图：.*｜ 出片：.*｜ 配音：/);
  const change = card.options.find(o => o.label === '先换模型再继续');
  assert.match(change.send, /tab="settings".*先不要应用开局规划/);
});

test('参考图交接：开拍时提示一次性交接；卡在文件授权的那一单退回次数并请用户允许', async t => {
  const c = await setup(t, 'handoff', 'cindy');
  const { agent, web, projectId, P } = c;
  const ids = await readyToShoot(c);
  const planId = (await agent('production_plan', { projectId, action: 'propose', template: 'shots', episode: 1, fromSeq: 1, throughSeq: 3 })).plan.id;
  const started = await agent('production_plan', { projectId, action: 'confirm', controlAction: 'start', planId, userConfirmation: '确认启动', operationId: 'start-1' });
  assert.equal(started.plan.state, 'running');
  assert.ok(started.handoffPreflight.files.length >= 1);
  assert.ok(started.handoffPreflight.files.every(f => fs.existsSync(f)));
  assert.match(started.guidance.message, /grant_only=true/);

  const g = (await agent('record_generation', { projectId, action: 'reserve', planId, episode: 1, shot: ids[0], use: 'video', operationId: 'r-1' })).generation;
  const before = (await agent('production_plan', { projectId, action: 'status', planId })).steps[0].budget.used;
  const blocked = await agent('record_generation', { projectId, action: 'failed', generationId: g.id,
    reason: '参考图交接因文件授权确认超时被 Host 取消（ATTACHMENT_INVALID），未执行付费提交', operationId: 'f-1' });
  assert.deepEqual([blocked.generation.state, blocked.notOrdered], ['released', true]);
  assert.equal(blocked.guidance.owner, 'user');
  assert.equal(blocked.guidance.button.label, '允许交接参考图并重试');
  const after = await agent('production_plan', { projectId, action: 'status', planId });
  assert.equal(after.steps[0].budget.used, before - 1, '这一次不占出片次数');
  assert.equal(after.next.shot, ids[0]);

  // 真正的生成失败照常计数
  const g2 = (await agent('record_generation', { projectId, action: 'reserve', planId, episode: 1, shot: ids[0], use: 'video', operationId: 'r-2' })).generation;
  const real = await agent('record_generation', { projectId, action: 'failed', generationId: g2.id, reason: '模型返回空结果', operationId: 'f-2' });
  assert.equal(real.generation.state, 'failed');
});

test('多集作品：第 1 集分镜定稿后先定妆再起草制作单，写后面几集不抢下一步；分镜采纳的回执与制作单一致', async t => {
  const c = await setup(t, 'cast');
  const { agent, web, projectId, P } = c;
  const base = value('outline');
  const outline = { ...base, episodes: [base.episodes[0], { ...base.episodes[0], no: 2, title: '第二集' }] };
  for (const [tool, kind, extra, payload] of [['save_content', 'outline', { kind: 'outline' }, { value: outline }], ['save_content', 'assets', { kind: 'assets' }, { value: value('assets') }], ['save_content', 'episode', { kind: 'episode', episode: 1 }, { text: value('episode').script }]]) {
    const r = await agent(tool, { projectId, ...extra, ...payload, expectedBase: null, operationId: kind });
    await web(`${P}/revisions/${r.id}/approve`, { operationId: 'ok-' + kind });
  }
  await web(`${P}/policies`, { assetPrepPolicy: { ownAssets: 'ai' } });
  await web(`${P}/grants`, { capability: 'image', provider: 'mcp:mivo-tool' });
  await web(`${P}/grants`, { capability: 'video', provider: 'mcp:mivo-tool' });
  const shot = value('storyboard').shots[0];
  const sb = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots: [1, 2].map(n => ({ ...shot, seq: n, action: `第 ${n} 镜` })) }, expectedBase: null, operationId: 'sb' });
  const approved = await agent('approve_version', { projectId, type: 'content', versionId: sb.id, expectedCurrent: null, userConfirmation: '采纳这版分镜', operationId: 'ok-sb' });
  assert.equal(approved.guidance.tool, 'get_plan', '采纳分镜后不再另给一个下一步');

  // 第 2 集还没写，但第 1 集已能开拍：下一步是定妆，写第 2 集只作为并行事项
  let plan = await agent('get_plan', { projectId });
  assert.deepEqual([plan.next.action, plan.next.episode], ['cast', 1]);
  assert.equal(plan.next.guidance.tool, 'prepare_generation');
  assert.ok(shot.characters.includes(plan.next.guidance.args.asset));
  assert.ok(plan.next.missingAssets.some(m=>m.name===plan.next.guidance.args.asset));
  assert.match(plan.next.guidance.message, /已有素材.*授权.*合并成一张卡/);
  assert.deepEqual([plan.alsoPending.kind, plan.alsoPending.episode], ['episode', 2]);
  assert.match(plan.next.guidance.message, /等用户确认期间可以继续：.*第 2 集/);

  // 定妆照由用户确认后，下一步才是起草第 1 集制作单
  for (const asset of shot.characters) await web(P + '/media/attach', { asset, use: 'portrait', base64: png });
  plan = await agent('get_plan', { projectId });
  assert.deepEqual([plan.next.action, plan.next.episode], ['propose_plan', 1]);
  assert.deepEqual(plan.guidance.args, { projectId, action: 'propose', template: 'delivery', episode: 1 });
});

test('定妆照须用户确认后才用于出片：制作单运行中缺定妆照时不自动放行', async t => {
  const c = await setup(t, 'cast-gate');
  const { agent, web, projectId, P } = c;
  const outline = { ...value('outline'), episodes: [value('outline').episodes[0]] };
  for (const [tool, kind, extra, payload] of [['save_content', 'outline', { kind: 'outline' }, { value: outline }], ['save_content', 'assets', { kind: 'assets' }, { value: value('assets') }], ['save_content', 'episode', { kind: 'episode', episode: 1 }, { text: value('episode').script }]]) {
    const r = await agent(tool, { projectId, ...extra, ...payload, expectedBase: null, operationId: kind });
    await web(`${P}/revisions/${r.id}/approve`, { operationId: 'ok-' + kind });
  }
  await web(`${P}/policies`, { assetPrepPolicy: { ownAssets: 'ai' } });
  for (const capability of ['image', 'video']) await web(`${P}/grants`, { capability, provider: 'mcp:mivo-tool' });
  const shot = value('storyboard').shots[0];
  const sb = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots: [{ ...shot, seq: 1 }] }, expectedBase: null, operationId: 'sb' });
  await web(`${P}/revisions/${sb.id}/approve`, { operationId: 'ok-sb' });
  const planId = (await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1 })).plan.id;
  await web(`${P}/plans/${planId}/control`, { action: 'start' });

  // Agent 交回的定妆照候选即使存在，也要用户采纳后才算数
  const made = [];
  for (const [i, asset] of shot.characters.entries()) { const r = await agent('attach_media', { projectId, asset, use: 'portrait', base64: png, operationId: 'p-' + i }); assert.ok(r.media, JSON.stringify(r.error)); made.push(r.media); }
  assert.ok(made.every(m => m.state === 'candidate'));
  let st = await agent('production_plan', { projectId, action: 'status', planId });
  assert.notEqual(st.next?.action, 'generate', '定妆照未经用户确认，不能开始出片');
  for (const m of made) await web(`${P}/media/${m.id}/decide`, { verdict: 'approve', operationId: 'ok-' + m.id });
  st = await agent('production_plan', { projectId, action: 'status', planId });
  assert.deepEqual([st.next.action, st.next.use], ['generate', 'video']);
});

test('已下单的订单不能按“没下单”记失败；重复下单的在途单被识别出来', async t => {
  const c = await setup(t, 'order-guard');
  const { agent, projectId } = c;
  const ids = await readyToShoot(c);
  const reserve = op => agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: ids[0], use: 'video', operationId: op });
  const a = (await reserve('ra')).generation;
  await agent('record_generation', { projectId, action: 'submitted', generationId: a.id, jobId: 'job-a', operationId: 'sa' });

  const wrong = await agent('record_generation', { projectId, action: 'failed', generationId: a.id, reason: '核对原会话：未调用 invoke_capability，未产生外部任务', operationId: 'fa-1' });
  assert.equal(wrong.error.code, 'CONFLICT');
  assert.match(wrong.error.message, /已登记任务编号 job-a/);
  assert.equal(wrong.error.details.preparation.jobId, 'job-a');
  assert.match(wrong.error.details.preparation.message, /不要重新下单/);

  // 供应商确认失败后可以登记；之后重新下单，而第一单的结果又回来了
  const confirmed = await agent('record_generation', { projectId, action: 'failed', generationId: a.id, reason: '供应商返回失败，但未产生可用视频', providerFailed: true, operationId: 'fa-2' });
  assert.equal(confirmed.generation.state, 'failed');
  const b = (await reserve('rb')).generation;
  await agent('record_generation', { projectId, action: 'submitted', generationId: b.id, jobId: 'job-b', operationId: 'sb' });
  c.advance(5000);
  const late = await agent('attach_media', { projectId, generationId: a.id, base64: mp4('late'), operationId: 'late' });
  assert.ok(late.media.id);

  const plan = await agent('get_plan', { projectId, resume: true });
  const dup = plan.reconcileQueue.find(x => x.generationId === b.id);
  assert.equal(dup.slotHasResult, true);
  assert.match(plan.guidance.message, /job-b.*多半是重复下单.*不要为它再下单/);
});

test('引导补全：开局未确认时制作单先出卡；计划内出片不再要求确认授权；首次出片提示选型号与交接；空审片被拒', async t => {
  const c = await setup(t, 'guidance-gaps');
  const { agent, web, projectId, P } = c;

  // 刚建项：制作单不再强制劫持下一步去弹开局卡，而是直接推进写稿，并将 kickoff_pending 暴露给 Agent 对话引导
  let plan = await agent('get_plan', { projectId });
  assert.notEqual(plan.guidance.args?.action, 'confirm_plan');
  assert.equal(plan.blockers.find(b => b.reason === 'kickoff_pending').owner, 'agent');
  const card = (await agent('complete_task', { projectId, action: 'confirm_plan' })).choiceCard;
  assert.equal(card.message.split('\n').filter(l => /发往外部/.test(l)).length, 1, '同一句授权说明只出现一次');
  assert.ok(card.options.length <= 6, card.options.map(o => o.label).join(' / '));
  assert.match(card.message, /未指定具体型号/);
  plan = await agent('get_plan', { projectId });
  assert.notEqual(plan.guidance.args?.action, 'confirm_plan');

  const ids = await readyToShoot(c);
  const planId = (await agent('production_plan', { projectId, action: 'propose', template: 'shots', episode: 1, fromSeq: 1, throughSeq: 3 })).plan.id;
  await web(`${P}/plans/${planId}/control`, { action: 'start' });

  // 第一次出片、作品没指定具体型号：先问一次型号
  const first = await agent('prepare_generation', { projectId, episode: 1, shot: ids[0], use: 'video', planId });
  assert.equal(first.modelChoice.capability, 'video');
  assert.match(first.guidance.message, /discover_capabilities.*routing=\{video:/);
  assert.ok(first.handoffPreflight.files.length >= 1, '首次出片同时给出一次性交接的参考文件');

  // 指定型号后：计划内直接预留，不再要求向用户确认；并提示一次性交接
  await web('/routing', { scope: 'project', projectId, capability: 'video', value: { method: 'agent-mcp', server: 'mivo-tool', modelHint: 'seedance-2.5' } });
  await web(`${P}/grants`, { capability: 'video', provider: 'mcp:mivo-tool' });
  const ready = await agent('prepare_generation', { projectId, episode: 1, shot: ids[0], use: 'video', planId });
  assert.equal(ready.modelChoice, undefined, JSON.stringify(ready.route));
  assert.match(ready.guidance.message, /通过当前平台交接.*制作单已授权本次生成：直接预留一次.*不要再向用户确认/);
  assert.doesNotMatch(ready.guidance.message, /ghost_call/);
  assert.doesNotMatch(ready.guidance.message, /确认本次生成已获授权后/);

  // 下过第一单之后不再提示
  const g = (await agent('record_generation', { projectId, action: 'reserve', planId, episode: 1, shot: ids[0], use: 'video', operationId: 'r1' })).generation;
  await agent('record_generation', { projectId, action: 'submitted', generationId: g.id, jobId: 'j1', operationId: 's1' });
  const m = await agent('attach_media', { projectId, generationId: g.id, base64: mp4('x'), operationId: 'a1' });
  const later = await agent('prepare_generation', { projectId, episode: 1, shot: ids[1], use: 'video' });
  assert.equal(later.handoffPreflight, undefined);
  assert.match(later.guidance.message, /确认本次生成已获授权后预留一次/, '没有带制作单时仍要确认授权');

  // 没有任何结论的审片不登记
  const empty = await agent('record_review', { projectId, mediaId: m.media.id, checks: { visual: {}, action: { evidence: '看了' } } });
  assert.equal(empty.error.code, 'INVALID');
  assert.match(empty.error.message, /审片结论是空的/);
});

for (const paused of [false, true]) test(paused ? '自动接续不会绕过已暂停的制作单另开一张' : '没有登记过会话的单子完成后，下一张也能正常接续', async t => {
  const c = await setup(t, 'chain-' + paused, 'cindy');
  const { agent, web, projectId, P } = c;
  await agent('report_host', { host: 'cindy', executionLocation: 'local', supports: { sessionClaim: true, autoClaim: true } });
  await web('/routing', { scope: 'workspace', capability: 'text', value: { method: 'host-agent', host: 'cindy' } });
  const outline = { ...value('outline'), episodes: [value('outline').episodes[0]] };
  for (const [kind, extra] of [['outline', { value: outline }], ['assets', { value: value('assets') }], ['episode', { episode: 1, text: value('episode').script }]]) {
    const r = await agent('save_content', { projectId, kind, ...extra, expectedBase: null, operationId: kind });
    await web(`${P}/revisions/${r.id}/approve`, { operationId: 'ok-' + kind });
  }
  const set = await web(`${P}/kickoff`, { preset: 'one_click_auto', grantEffectiveDefaults: true, clearManualReview: true, initialPlan: { create: false },
    policies: { planDefaults: { oneClickAuto: true, autoChainEpisodes: true } } });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  const control = (id, body) => web(`${P}/plans/${id}/control`, body);
  if (paused) {
    const stopped = (await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1 })).plan.id;
    await control(stopped, { action: 'start', runner: 'chat' });
    await control(stopped, { action: 'pause' });
  }
  const planId = (await agent('production_plan', { projectId, action: 'propose', template: 'prepare' })).plan.id;
  // Without a remembered conversation, as when one-click production starts the order itself.
  await control(planId, { action: 'start', runner: 'manual' });
  const { steps } = await agent('production_plan', { projectId, action: 'status', planId });
  const task = await agent('manage_tasks', { action: 'claim', projectId, taskId: steps.find(s => s.key === 'storyboard:1').task.id });
  const shot = { ...value('storyboard').shots[0], prop_refs: [], scene_view: '', first_frame_source: 'independent' };
  await agent('complete_task', { projectId, taskId: task.task.id, leaseToken: task.leaseToken, inputBase: task.context.inputBase, content: JSON.stringify({ shots: [shot] }), operationId: 'sb' });
  const done = await agent('production_plan', { projectId, action: 'status', planId });
  assert.equal(done.error, undefined, JSON.stringify(done.error));
  assert.equal(done.plan.state, 'completed');
  const next = (await web(`${P}/plans?all=1`)).data.plans.filter(p => p.plan.template === 'delivery');
  assert.deepEqual(next.map(p => p.plan.state), [paused ? 'paused' : 'running']);
  // The order that follows must know it continues in the conversation, or nothing would ever pick it up.
  if (!paused) assert.ok(next[0].runner?.chat, JSON.stringify(next[0].runner));
});

test('工作台采纳最后一镜后，制作单立即写入完成并推送事件，不必等再次打开计划页', async t => {
  const c = await setup(t, 'adopt-completes-plan', 'cindy');
  const { agent, web, projectId, P } = c;
  const ids = await readyToShoot(c);
  const planId = (await agent('production_plan', { projectId, action: 'propose', template: 'shots', episode: 1, fromSeq: 1, throughSeq: 1 })).plan.id;
  await web(`${P}/plans/${planId}/control`, { action: 'start', maxInitial: 1, maxRetakes: 0 });
  await web('/routing', { scope: 'project', projectId, capability: 'video', value: { method: 'agent-mcp', server: 'mivo-tool', modelHint: 'seedance-2.5' } });
  await web(`${P}/grants`, { capability: 'video', provider: 'mcp:mivo-tool' });
  const g = (await agent('record_generation', { projectId, action: 'reserve', planId, episode: 1, shot: ids[0], use: 'video', operationId: 'r-done' })).generation;
  await agent('record_generation', { projectId, action: 'submitted', generationId: g.id, jobId: 'j-done', operationId: 's-done' });
  const m = await agent('attach_media', { projectId, generationId: g.id, base64: mp4('done'), operationId: 'a-done' });
  const dec = await web(`${P}/media/${m.media.id}/decide`, { verdict: 'approve', operationId: 'ok-done' });
  assert.equal(dec.status, 200, JSON.stringify(dec.data));
  // Without calling GET /plans or production_plan(status), the plan must already be persisted as completed.
  const events = (await web(`${P}/events?after=0`)).data;
  assert.ok(events.some(e => e.type === 'plan-completed' && e.target === 'plans/' + planId), JSON.stringify(events.slice(-6)));
  const projPlan = (await web(`${P}/plan`)).data;
  assert.equal(projPlan.productionPlans.length, 0, JSON.stringify(projPlan.productionPlans));
  assert.equal(projPlan.recentPlans?.[0]?.id, planId);
  assert.equal(projPlan.recentPlans?.[0]?.state, 'completed');
});

test('后台逐镜制作跨镜自动轮换新零历史任务并归档旧任务，彻底避免多镜上下文叠加', async t => {
  const c = await setup(t, 'rotate-shot-worker');
  const { agent, web, svc, projectId, P } = c;
  const token = svc.workspace.addHost('cindy');
  const runner = body => fetch(svc.url + '/api/cindy-runner', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body)
  }).then(r => r.json());
  const poll = async () => (await runner({ action: 'poll' })).commands;

  const ids = await readyToShoot(c);
  await web('/routing', { scope: 'project', projectId, capability: 'video', value: { method: 'agent-mcp', server: 'mivo-tool', modelHint: 'seedance-2.5' } });
  await web(`${P}/grants`, { capability: 'video', provider: 'mcp:mivo-tool' });
  const planId = (await agent('production_plan', { projectId, action: 'propose', template: 'shots', episode: 1, fromSeq: 1, throughSeq: 2 })).plan.id;
  await web(`${P}/plans/${planId}/control`, { action: 'start', runner: 'cindy', maxInitial: 2, maxRetakes: 0 });

  // Shot 1: creates first isolated worker task t-shot-1
  const [c1] = await poll();
  assert.equal(c1.phase, 'create');
  assert.equal(c1.retireTaskId, undefined);
  await runner({ ...c1, action: 'ack', taskId: 't-shot-1' });
  const [g1] = await poll();
  await runner({ ...g1, action: 'ack', revision: 1 });
  const [s1] = await poll();
  await runner({ ...s1, action: 'ack', runId: 'run-1' });

  // Complete Shot 1
  const g = (await agent('record_generation', { projectId, action: 'reserve', planId, episode: 1, shot: ids[0], use: 'video', operationId: 'r-s1' })).generation;
  await agent('record_generation', { projectId, action: 'submitted', generationId: g.id, jobId: 'j-s1', operationId: 's-s1' });
  const m = await agent('attach_media', { projectId, generationId: g.id, base64: mp4('s1'), operationId: 'a-s1' });
  await web(`${P}/media/${m.media.id}/decide`, { verdict: 'approve', operationId: 'ok-s1' });
  const [w1] = await poll();
  await runner({ ...w1, action: 'ack', status: 'completed' });

  // Shot 2: must rotate to a brand-new task (phase='create', requestKey='-r1', retireTaskId='t-shot-1')
  const [c2] = await poll();
  assert.equal(c2.phase, 'create', '跨镜必须切新零历史任务，不沿用上一镜会话');
  assert.equal(c2.requestKey, `ob-plan-${planId}-r1`);
  assert.equal(c2.retireTaskId, 't-shot-1', '轮换时携带旧任务 ID 供插件归档');
  await runner({ ...c2, action: 'ack', taskId: 't-shot-2' });
  const [g2] = await poll();
  assert.equal(g2.phase, 'get');
  assert.equal(g2.taskId, 't-shot-2');
  assert.equal(g2.retireTaskId, undefined);
});
