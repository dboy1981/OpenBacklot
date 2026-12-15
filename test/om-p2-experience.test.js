// P2-4 经验复用：上次怎么改、后来有没有解决、这次适不适用。
// 都从作品里已有的订单、版本、审片和决定现算：同一单查几遍、同一版审几遍不多计，改判可逆，换型号分开，别的作品看不到，关掉以后流程照旧。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { openProject, shotSlot } from '../packages/project/index.js';
import { run } from '../packages/media/tools.js';
import { modelOutcomes, matrixStats, repairCases, precedentFor, problemOf } from '../apps/service/experience.js';
import { recommendModelRoute, MIN_OUTCOME_SAMPLES } from '../packages/production/model-routing-matrix.js';

const board = seq => ({ id: 's00' + seq, seq, duration: 4, scene: '站台', characters: ['林晚'], framing: '中景', camera: '固定', lighting: '冷蓝路灯', prop_refs: [],
  action: '林晚站在站台第 ' + seq + ' 根柱子旁', image_prompt: '中景，雨夜站台，林晚站在第 ' + seq + ' 根柱子旁', video_prompt: '中景，雨夜站台，林晚站在第 ' + seq + ' 根柱子旁，没有台词。',
  end_state: '林晚站在原地', first_frame_source: 'independent', first_frame_reason: '独立构图' });
const SHOTS = [1, 2, 3, 4].map(board);

// 起一个服务，建一部四镜的作品，配好线路和授权。video 是 MCP 同步过来的可用型号。
async function studio(t, name, { video = null } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-om-exp-' + name + '-')));
  const home = path.join(dir, 'home'), root = path.join(dir, 'work');
  const state = { svc: await startService({ home, port: 0, pollMs: 50 }) };
  t.after(async () => { await state.svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  let rpc = 0, cookie;
  const token = state.svc.workspace.addHost('cindy');
  const signIn = async () => { cookie = (await fetch(state.svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0]; };
  await signIn();
  const agent = async (tool, args = {}) => {
    const res = await fetch(state.svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name: tool, arguments: args } }) });
    const body = await res.json();
    assert.ok(!body.error && !body.result?.isError, `${tool}: ${JSON.stringify(body.result?.structuredContent ?? body.error)}`);
    return body.result.structuredContent;
  };
  const web = async (route, body) => {
    const r = await fetch(state.svc.url + '/api' + route, { method: 'POST', headers: { cookie, origin: state.svc.url, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json();
    assert.ok(r.status < 400, `${route} (${r.status}): ${JSON.stringify(data)}`);
    return data;
  };
  const pid = (await agent('manage_project', { action: 'create', title: name, path: root })).projectId;
  for (const capability of ['image', 'video']) {
    await web('/routing', { scope: 'project', projectId: pid, capability, value: { method: 'agent-mcp', server: 'mivo-local' } });
    await web(`/projects/${pid}/grants`, { capability, provider: 'mcp:mivo-local', allowed: true });
  }
  const save = async (kind, body) => {
    const rev = await agent('save_content', { kind, projectId: pid, expectedBase: null, operationId: 'op-' + kind, ...body });
    if (rev.state === 'candidate') await web(`/projects/${pid}/revisions/${rev.id}/approve`, { operationId: 'ok-' + kind });
  };
  await save('assets', { value: [{ type: 'style', name: '整体画风', description: '写实电影感' }, { type: 'scene', name: '站台', description: '雨夜的电车终点站，冷蓝路灯' },
    { type: 'character', name: '林晚', appearance: '二十多岁女子，短发', costume: '深蓝制服' }] });
  for (const [n, asset] of ['林晚', '站台'].entries()) {
    const file = path.join(dir, 'asset-' + n + '.png');
    await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x1e293b:size=720x1280:d=1', '-vf', `drawbox=x=iw*0.2:y=ih*0.2:w=iw*0.6:h=ih*0.5:color=0x${n ? '38bdf8' : 'e2e8f0'}:t=fill`, '-frames:v', '1', file]);
    const att = await agent('attach_media', { projectId: pid, asset, use: 'portrait', path: file, operationId: 'att-asset-' + n });
    await web(`/projects/${pid}/media/${att.media.id}/decide`, { verdict: 'approve', operationId: 'ok-asset-' + n });
  }
  await save('storyboard', { episode: 1, value: { episode: 1, shots: SHOTS } });
  if (video) await agent('report_host', { host: 'cindy', executionLocation: 'local', supports: { sessionClaim: true, query: true, cancel: true }, mcpServer: 'mivo-local', mcpCapabilities: { video } });
  const restart = async () => { await state.svc.close(); state.svc = await startService({ home, port: 0, pollMs: 50 }); await signIn(); };
  return { agent, web, pid, root, restart };
}

// 直接往作品库里写订单、版本和审片。
function records(p) {
  const slot = seq => shotSlot(1, 's00' + seq, 'video');
  let n = 0;
  const order = (seq, jobId, model, { inputs = null, route = { server: 'mivo-local' } } = {}) => {
    const g = p.media.reserve(slot(seq), { capability: 'video', route, inputs });
    if (jobId) p.media.updateGeneration(g.id, 'submitted', { jobId, ...(model && { reportedModel: model }) });
    return g;
  };
  const take = (seq, jobId, model, options) => p.media.addMedia(slot(seq), Buffer.from('take-' + ++n), { kind: 'video', ext: 'mp4', generation: order(seq, jobId, model, options).id });
  const review = (m, outcome, note) => p.media.addReview(m.id, { outcome, method: 'frames', checks: {}, findings: [], reasons: [], note });
  return { slot, order, take, review, bytes: () => Buffer.from('take-' + ++n) };
}
const boardOf = () => ({ shots: SHOTS });

test('模型实测记录：同一单、同一版重审都不多计，改判可逆，各类结果分开记，换型号分开，别的作品看不到', async t => {
  const a = await studio(t, 'outcomes');
  let p = openProject(a.root);
  t.after(() => p.close());
  let { slot, order, take, review, bytes } = records(p);
  const row = (family = 'seedance') => { const r = modelOutcomes(p, boardOf)?.rows.find(x => x.family === family); return r ? [r.model, r.total, r.passed, r.failed, r.declined] : null; };
  assert.equal(modelOutcomes(p, boardOf), null, '没有记录时什么都不给');

  const v1 = take(1, 'job-1', 'seedance-2.5'); review(v1, 'fail', '站位不对');
  const v2 = take(1, 'job-2', 'seedance-2.5'); review(v2, 'pass', '可以');
  assert.deepEqual(row(), ['seedance-2.5', 2, 1, 1, 0]);

  // 一、同一单再登记两次（查了三遍）：样本不变，也不算成失败的订单。
  for (const g of [order(1, 'job-2', 'seedance-2.5'), order(1, 'job-2', 'seedance-2.5')]) p.media.updateGeneration(g.id, 'failed', { reason: 'duplicate' });
  assert.deepEqual(row(), ['seedance-2.5', 2, 1, 1, 0]);
  assert.equal(modelOutcomes(p, boardOf).noResult, undefined);

  // 二、同一版再审一遍：还是一个样本。
  review(v1, 'fail', '站位还是不对');
  assert.deepEqual(row(), ['seedance-2.5', 2, 1, 1, 0]);

  // 三、改判：以最新一次审片为准，改回去也跟着回去。
  review(v1, 'pass', '重看后可以接受');
  assert.deepEqual(row(), ['seedance-2.5', 2, 2, 0, 0]);
  review(v1, 'fail', '还是站位不对');
  assert.deepEqual(row(), ['seedance-2.5', 2, 1, 1, 0]);

  // 用户不喜欢（审片没判失败）单独记，不进通过率的分母。
  const v3 = take(2, 'job-3', 'seedance-2.5');
  p.media.decide(v3.id, 'rejected', { actor: 'user:web', note: '不喜欢这个色调' });
  assert.deepEqual(row(), ['seedance-2.5', 2, 1, 1, 1]);

  // 本地修补、没有订单的导入视频、没回报型号的订单：都不计入。
  p.media.addMedia(slot(2), bytes(), { kind: 'video', ext: 'mp4', source: 'local_repair' });
  p.media.addMedia(slot(2), bytes(), { kind: 'video', ext: 'mp4' });
  review(take(2, 'job-4', null), 'pass', '可以');
  assert.deepEqual(row(), ['seedance-2.5', 2, 1, 1, 1]);
  assert.deepEqual(modelOutcomes(p, boardOf).excluded, { local: 1, unlinked: 1, noModel: 1, unratedModel: 0, olderModel: 0 });

  // 服务商报失败的订单和取消的订单：另外数，不算拍坏的版本。
  const routed = { route: { server: 'mivo-local', route: { modelId: 'seedance-2.5' } } };
  p.media.updateGeneration(order(3, 'job-x', 'seedance-2.5').id, 'failed', { reason: 'provider error' });
  p.media.updateGeneration(order(3, null, null, routed).id, 'released');
  assert.deepEqual(modelOutcomes(p, boardOf).noResult, [{ family: 'seedance', label: modelOutcomes(p, boardOf).rows[0].label, orderFailed: 1, cancelled: 1 }]);
  assert.deepEqual(row(), ['seedance-2.5', 2, 1, 1, 1]);
  assert.deepEqual(matrixStats(modelOutcomes(p, boardOf)).map(s => [s.family, s.passed, s.total, s.passRate]), [['seedance', 1, 2, 0.5]]);

  // 重开作品：算出来的一样。
  const before = modelOutcomes(p, boardOf);
  p.close();
  p = openProject(a.root);
  ({ slot, order, take, review, bytes } = records(p));
  assert.deepEqual(modelOutcomes(p, boardOf), before);

  // 四、换型号：同一家族回报了新型号以后，旧型号的样本单独数；另一个家族另起一行。
  await new Promise(r => setTimeout(r, 15));
  review(take(3, 'job-5', 'seedance-3.0'), 'pass', '可以');
  assert.deepEqual(row(), ['seedance-3.0', 1, 1, 0, 0]);
  assert.equal(modelOutcomes(p, boardOf).excluded.olderModel, 3);
  review(take(4, 'job-6', 'kling-2'), 'fail', '表情僵硬');
  assert.deepEqual(row('kling'), ['kling-2', 1, 0, 1, 0]);

  // 五、另一部作品：什么都看不到。
  const b = await studio(t, 'other');
  const other = openProject(b.root);
  t.after(() => other.close());
  assert.equal(modelOutcomes(other, boardOf), null);
  assert.deepEqual(repairCases(other, boardOf), []);
});

test('型号排序：样本不足时只摆出分子分母，够了才计入评分；只用同类镜头、只列候选范围内的型号', () => {
  const shot = board(1), scope = { shot, availableFamilies: ['seedance', 'kling'], currentFamily: 'seedance' };
  const plain = recommendModelRoute(scope);
  const risk = plain.shotRisk;
  assert.deepEqual([plain.basis, plain.records], ['capability_rules', undefined], '没有实测记录：按能力规则');
  const stat = (family, passed, total, shotRisk = risk) => ({ family, shotRisk, passed, total, passRate: passed / total });
  const first = plain.recommended.family, second = plain.alternatives[0].family;

  const few = recommendModelRoute({ ...scope, outcomeStats: [stat(first, 0, MIN_OUTCOME_SAMPLES - 1)] });
  assert.equal(few.recommended.family, first, '样本少：排序不变');
  assert.equal(few.recommended.score, plain.recommended.score);
  assert.deepEqual([few.basis, few.records], ['project_record', [{ family: first, label: plain.recommended.label, passed: 0, total: MIN_OUTCOME_SAMPLES - 1, counted: false }]]);
  assert.match(few.reasons[0], new RegExp(`有 ${MIN_OUTCOME_SAMPLES - 1} 版，通过 0 版，不足 ${MIN_OUTCOME_SAMPLES} 版，不影响排序`));
  assert.doesNotMatch(few.reasons[0], /%/, '样本少时不写百分比');

  const enough = recommendModelRoute({ ...scope, outcomeStats: [stat(first, 0, MIN_OUTCOME_SAMPLES)] });
  assert.equal(enough.recommended.family, second, '够数以后连续没过会让它排到后面');
  assert.equal(enough.records[0].counted, true);

  const otherRisk = recommendModelRoute({ ...scope, outcomeStats: [stat(first, 0, 9, risk === 'general' ? 'physics_action' : 'general')] });
  assert.deepEqual([otherRisk.recommended.family, otherRisk.basis], [first, 'capability_rules'], '别的类型的镜头拍得怎样不算数');
  const outside = recommendModelRoute({ ...scope, availableFamilies: [first], outcomeStats: [stat(second, 5, 5)] });
  assert.equal(outside.records, undefined, '范围外的型号不提');
});

test('先例：同类问题上次怎么处理的；没有同类就不说', () => {
  assert.deepEqual(['林晚和售票员站位反了', '衣服变成了红色', '口型对不上', '色调不喜欢'].map(problemOf), ['spatial', 'appearance', 'acting', null]);
  const c = (problem, handling, result, adopted, extra = {}) => ({ problem, handling, result, adopted, episode: 1, shot: 2, from: 1, to: 2, newVideoOrders: handling === 'retake' ? 1 : 0, decision: 'd', ...extra });
  const cases = [c('spatial', 'retake', 'pass', true), c('spatial', 'retake', 'fail', false, { shot: 3 }), c('cut_off', 'recut', 'pass', false, { output: 'preview' })];
  const spatial = precedentFor(cases, 'spatial');
  assert.deepEqual([spatial.total, spatial.resolved, spatial.adopted], [2, 1, 1]);
  assert.equal(spatial.text, '本作品里「站位或空间关系」这类问题处理过 2 次：重拍 2 次，之后复核通过 1 次（被采纳 1 次）。');
  assert.equal(precedentFor(cases, 'cut_off').text, '本作品里「动作被剪掉一截」这类问题处理过 1 次：改剪辑 1 次，之后复核通过 1 次（被采纳 0 次），没有新增视频订单。');
  assert.equal(precedentFor(cases, 'acting'), null);
  assert.equal(precedentFor(cases, 'cut_off', { skip: x => x.output === 'preview' }), null);
  assert.equal(precedentFor(cases, undefined), null);
});

test('真实服务：连续失败时附上本作品的同类先例和型号实测记录；关掉整理后不附，流程照旧；重开后仍有依据', async t => {
  const a = await studio(t, 'prepare', { video: [{ id: 'seedance-2.5', label: 'Seedance 2.5' }, { id: 'kling-2', label: '可灵 2.0' }] });
  const p = openProject(a.root);
  t.after(() => p.close());
  const { take, review } = records(p);
  // 第 1 镜：第一版站位不对，重拍一版后通过并被采纳。
  const a1 = take(1, 'job-a1', 'seedance-2.5');
  const failed = review(a1, 'fail', '林晚和柱子的站位反了');
  const a2 = take(1, 'job-a2', 'seedance-2.5', { inputs: { repair: { mediaId: a1.id, reviewId: failed.id } } });
  review(a2, 'pass', '站位正确');
  p.media.decide(a2.id, 'accepted', { actor: 'user:web' });
  // 第 2 镜：连续两版都是站位问题。
  review(take(2, 'job-b1', 'seedance-2.5'), 'fail', '林晚站位偏到画面外');
  review(take(2, 'job-b2', 'seedance-2.5'), 'fail', '站位还是不对，被柱子遮挡');
  // 第 3 镜：原因归不进已知的几类（订单也没回报型号）。这次换版照实记下，但不算谁的先例，也不进型号的样本。
  review(take(3, 'job-c1', null), 'fail', '画面发糊');
  review(take(3, 'job-c2', null), 'pass', '清楚了');
  const orders = () => p.media.listGenerations('shot/').length;
  const placed = orders();

  const prepare = extra => a.agent('prepare_generation', { projectId: a.pid, episode: 1, shot: 2, use: 'video', ...extra });
  const plain = await prepare();
  assert.equal(plain.failureStrategy, undefined, '不要详情时不附');
  assert.doesNotMatch(JSON.stringify(plain), /precedent/);

  const on = (await prepare({ includeDetails: true })).failureStrategy;
  assert.equal(on.failedCount, 2);
  assert.deepEqual([on.precedent.problem, on.precedent.total, on.precedent.resolved, on.precedent.adopted], ['spatial', 2, 1, 1]);
  assert.equal(on.precedent.text, '本作品里「站位或空间关系」这类问题处理过 2 次：重拍 2 次，之后复核通过 1 次（被采纳 1 次）。');
  assert.deepEqual(on.precedent.samples.map(s => [s.where, s.handling, s.result, s.adopted, s.newVideoOrders]),
    [['第 1 集第 1 镜第 1 版→第 2 版', 'retake', 'pass', true, 1], ['第 1 集第 2 镜第 1 版→第 2 版', 'retake', 'fail', false, 1]]);
  assert.equal(on.routeAdvice.basis, 'project_record');
  assert.deepEqual(on.routeAdvice.records, [{ family: 'seedance', label: on.routeAdvice.records[0].label, passed: 1, total: 4, counted: false }], '四版里一版通过：摆出来，但不够数，不改排序');

  // 依据可以展开看：整集复盘里列出各型号的样本和做过的返修，同一份数。
  const audit = async () => (await a.agent('get_media', { projectId: a.pid, scope: 'episode', episode: 1, audit: true })).audit;
  const shown = (await audit()).experience;
  assert.equal(shown.scope, 'project');
  assert.deepEqual(shown.models.rows.map(r => [r.family, r.model, r.passed, r.total, r.samples.map(x => [x.shot, x.version, x.outcome])]),
    [['seedance', 'seedance-2.5', 1, 4, [[1, 1, 'failed'], [1, 2, 'passed'], [2, 1, 'failed'], [2, 2, 'failed']]]]);
  assert.deepEqual(shown.repairs.map(c => [c.shot, c.problem, c.handling, c.result, c.adopted, c.reason]),
    [[1, 'spatial', 'retake', 'pass', true, '林晚和柱子的站位反了'], [2, 'spatial', 'retake', 'fail', false, '林晚站位偏到画面外'], [3, null, 'retake', 'pass', false, '画面发糊']]);
  assert.equal(shown.models.excluded.noModel, 2);
  assert.deepEqual((await audit()).experience, shown, '再查一遍不变');

  // 六、关掉“反馈整理”：先例和实测记录都不附，分流的结论不变，也没有多出订单。
  await a.web(`/projects/${a.pid}/preferences/suggestions`, { action: 'configure', enabled: false });
  const off = (await prepare({ includeDetails: true })).failureStrategy;
  assert.equal(off.precedent, undefined);
  assert.deepEqual([off.routeAdvice.basis, off.routeAdvice.records], ['capability_rules', undefined]);
  assert.deepEqual([off.primaryAction, off.reason, off.failedCount], [on.primaryAction, on.reason, on.failedCount]);
  assert.equal(off.routeAdvice.recommended?.family, on.routeAdvice.recommended?.family, '不因为有没有记录而换型号');
  assert.equal(orders(), placed, '查建议不产生订单');
  assert.equal((await audit()).experience, undefined, '关掉以后复盘里也不出现');

  // 重新打开整理，重启服务：依据还在，说的话一样。
  await a.web(`/projects/${a.pid}/preferences/suggestions`, { action: 'configure', enabled: true });
  await a.restart();
  const again = (await prepare({ includeDetails: true })).failureStrategy;
  assert.deepEqual(again.precedent, on.precedent);
  assert.deepEqual(again.routeAdvice.records, on.routeAdvice.records);

  // 改判：第 2 镜第二版重看后算通过，实测记录跟着变，连续失败也不再成立。
  const b2 = p.media.listSlot(shotSlot(1, 's002', 'video')).versions.at(-1);
  review(b2, 'pass', '重看后站位可以接受');
  assert.deepEqual(matrixStats(modelOutcomes(p, boardOf)).map(s => [s.family, s.passed, s.total]), [['seedance', 2, 4]]);
  assert.equal(orders(), placed);
});
