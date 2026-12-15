// P1-8 要求与原片证据：同一句“手指离开车票”，看见过程、只有结果、只有标注要分得开；只读，换素材只影响对应的镜头。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { run, locate } from '../packages/media/tools.js';
import { collectRequirements, judgeRequirement } from '../apps/service/requirement-evidence.js';
import { receiptGuidance } from '../apps/service/tool-guidance.js';

const shot = (seq, action, extra = {}) => ({ id: 's00' + seq, seq, duration: 4, scene: '站台', characters: ['林晚'], framing: '中景', camera: '固定', action,
  image_prompt: '中景，雨夜站台，' + action, video_prompt: '中景，雨夜站台，' + action + '，没有台词。', end_state: '林晚站在原地',
  first_frame_source: 'independent', first_frame_reason: '独立构图', ...extra });
const board = { shots: [shot(1, '林晚走过站台后回头'), shot(2, '林晚把车票放在长椅上，手指离开车票'), shot(3, '车票放在长椅上的特写')] };
const version = (over = {}) => ({ mediaId: 'm1', version: 1, status: 'accepted', reviewed: true, failed: false, action: 'pass', sound: 'pass', items: [], ...over });
const leave = collectRequirements(board).find(r => r.verb === '离开');

test('要求只来自写明的话：分镜里必须拍出过程的动作，和开局原话的逐字锚点', () => {
  const fromBoard = collectRequirements(board);
  assert.deepEqual(fromBoard.map(r => [r.source, r.shots[0].seq, r.text, r.verb, r.kind]),
    [['storyboard', 2, '林晚把车票放在长椅上', '放在', 'process'], ['storyboard', 2, '手指离开车票', '离开', 'process']],
    '回头是表演，静物特写没有人在做动作，都不算必须看见的变化');
  const anchors = [
    { id: 'pa_1', promptQuote: '手指离开车票', observable: '手指离开车票', requiredModalities: ['visual'] },
    { id: 'pa_2', promptQuote: '片长约 20 秒', observable: '成片时长符合「片长约 20 秒」', requiredModalities: ['visual'] },
    { id: 'pa_3', promptQuote: '打票机先响一声', observable: '打票机先响一声', requiredModalities: ['visual', 'audio'] },
    { id: 'pa_4', promptQuote: '雨夜的站台', observable: '雨夜的站台', requiredModalities: ['visual'] }];
  const all = collectRequirements(board, anchors);
  assert.deepEqual(all.map(r => [r.id, r.source, r.shots.map(s => s.seq), r.kind]), [
    ['pa_1', 'kickoff', [2], 'process'], ['pa_3', 'kickoff', [], 'result'], ['pa_4', 'kickoff', [1, 2, 3], 'result'],
    ['sb:s002:1', 'storyboard', [2], 'process']],
    '原话已经要求的动作不再列分镜那条；片长不在这里核对；对不上镜头的原话不挂到任何一镜；对上好几镜的仍是一条');
  assert.equal(all.find(r => r.id === 'pa_3').needsSound, true);
});

test('同一句“手指离开车票”：看见过程可确认，只有结果不满足过程要求，只有标注无法判断', () => {
  // 一、完整动作：审片标出了发生的时间段。
  const full = judgeRequirement(leave, [version({ items: [
    { role: 'process', source: 'review', text: '手指离开车票，车票留在长椅上', start: 3.1, end: 4 },
    { role: 'static', source: 'tail', text: '手已离开车票' }] })]);
  assert.equal(full.state, 'confirmed');
  assert.deepEqual(full.evidence, { version: 1, mediaId: 'm1', start: 3.1, end: 4, source: 'review', text: '手指离开车票，车票留在长椅上' });
  // 动作一项核对通过，记录里写了这个动作，没标时间段也算；只给时间点。
  const checked = judgeRequirement(leave, [version({ items: [{ role: 'process', source: 'checks', text: '3.20s手指离开车票', at: 3.2 }] })]);
  assert.equal(checked.state, 'confirmed');
  assert.equal(checked.evidence.at, 3.2);

  // 二、只有结果：动作看过了，记录里只有离开之后的画面。
  const result = judgeRequirement(leave, [version({ items: [
    { role: 'process', source: 'action', text: '林晚站在长椅旁，看着车票' },
    { role: 'static', source: 'tail', text: '手已离开车票，车票留在长椅上' }] })]);
  assert.equal(result.state, 'result_only');
  assert.match(result.reason, /只有动作完成后的画面，没有看到过程/);
  assert.equal(result.evidence.source, 'tail');
  assert.match(result.next, /确认有没有拍到过程/);
  // 记录写明没有：明确不符。
  const denied = judgeRequirement(leave, [version({ action: 'fail', items: [{ role: 'process', source: 'checks', text: '0.5s-3.8s手一直按着车票，没有离开车票', start: 0.5, end: 3.8 }] })]);
  assert.equal(denied.state, 'not_met');
  assert.match(denied.reason, /写明“没有离开”/);

  // 三、只有文字标注：标注只能定位候选。
  const label = judgeRequirement(leave, [version({ status: 'candidate', reviewed: false, action: null, sound: null,
    items: [{ role: 'label', source: 'marked', text: '手指离开车票', start: 3.1, end: 4 }] })]);
  assert.equal(label.state, 'unknown');
  assert.match(label.reason, /只有标注，还没有审片结论/);
  assert.deepEqual([label.candidate.start, label.candidate.end], [3.1, 4]);
  assert.match(label.next, /看第 1 版 3\.1–4 秒/);
  assert.equal(label.evidence, undefined, '标注不当作证据');

  // 其余判断不了的情况各有说法，都不当作通过，也不当作失败。
  const unseen = judgeRequirement(leave, [version({ status: 'candidate', reviewed: false, action: null })]);
  assert.deepEqual([unseen.state, unseen.reason], ['unknown', '原片还没有看过']);
  assert.match(unseen.next, /不要直接重拍/);
  const silent = judgeRequirement(leave, [version({ items: [{ role: 'process', source: 'action', text: '林晚把车票放在长椅上' }] })]);
  assert.deepEqual([silent.state, silent.reason], ['unknown', '审片记录里没有提到这个动作']);
  const unchecked = judgeRequirement(leave, [version({ action: 'unverified', items: [{ role: 'process', source: 'action', text: '手指离开车票' }] })]);
  assert.deepEqual([unchecked.state, unchecked.reason], ['unknown', '动作一项还没核对']);
  const failed = judgeRequirement(leave, [version({ status: 'candidate', failed: true, action: 'fail', items: [{ role: 'process', source: 'review', text: '手指离开车票', start: 1, end: 2 }] })]);
  assert.deepEqual([failed.state, failed.reason], ['unknown', '这一版审片没通过，只有标出的片段可以参考']);
  assert.deepEqual(judgeRequirement(leave, []), { state: 'no_footage', reason: '这一镜还没有原片' });
  assert.equal(judgeRequirement(leave, [], { stale: true }).state, 'unknown');
});

test('已采纳的版本说了算；别的版本里有，只作为候选指出来', () => {
  const accepted = version({ items: [{ role: 'process', source: 'action', text: '林晚站在长椅旁' }, { role: 'static', source: 'tail', text: '手已离开车票' }] });
  const other = version({ mediaId: 'm2', version: 2, status: 'candidate', items: [{ role: 'process', source: 'review', text: '手指离开车票', start: 3.1, end: 4 }] });
  const out = judgeRequirement(leave, [accepted, other]);
  assert.equal(out.state, 'result_only');
  assert.deepEqual([out.candidate.version, out.candidate.start, out.candidate.end], [2, 3.1, 4]);
  // 还没有采纳时，任何一个候选看见了过程就算有证据。
  assert.equal(judgeRequirement(leave, [{ ...accepted, status: 'candidate' }, other]).state, 'confirmed');
  // 相近的动作只当线索。
  const grab = collectRequirements({ shots: [shot(1, '林晚捡起地上的车票')] })[0];
  const near = judgeRequirement(grab, [version({ items: [{ role: 'process', source: 'review', text: '林晚握住车票', start: 1, end: 2 }] })]);
  assert.equal(near.state, 'unknown');
  assert.match(near.reason, /相近的动作“握住”/);
  assert.equal(judgeRequirement(grab, [version({ items: [{ role: 'process', source: 'checks', text: '2.00s右手捏起湿车票', at: 2 }] })]).state, 'confirmed', '近义词算同一个动作');
  // 分镜原句里的地点和修饰不要求审片记录照抄：同一镜的原片里只认关键动作。
  const long = collectRequirements({ shots: [shot(1, '林晚弯腰从电车铁踏板边拾起湿透的车票站直端详')] })[0];
  assert.equal(judgeRequirement(long, [version({ items: [{ role: 'process', source: 'checks', text: '2.00s右手捏起湿车票', at: 2 }] })]).state, 'confirmed');
  // “离开”必须是手在离开：人离开站台不算松手的证据。
  const walk = judgeRequirement(leave, [version({ items: [{ role: 'process', source: 'review', text: '林晚离开站台', start: 1, end: 3 }] })]);
  assert.deepEqual([walk.state, walk.reason], ['unknown', '审片记录里没有提到这个动作']);
  // 要求带声音时，声音没核对就还不能确认。
  const ring = { ...leave, needsSound: true };
  const mute = judgeRequirement(ring, [version({ sound: 'unverified', items: [{ role: 'process', source: 'review', text: '手指离开车票', start: 3.1, end: 4 }] })]);
  assert.deepEqual([mute.state, mute.reason], ['unknown', '画面有记录，声音一项还没核对']);
});

test('引导语：明确不符不自动补拍，判断不了先看片，全部确认时不多说', () => {
  const audit = requirements => ({ audit: { orders: {}, accepted: {}, ...(requirements && { requirements }) } });
  const say = requirements => receiptGuidance('get_media', { audit: true }, audit(requirements)).message;
  assert.match(say({ total: 2, confirmed: 0, resultOnly: 1, notMet: 1, unknown: 3, noFootage: 0 }), /有 2 条必须看见的动作只拍到结果或记录写明没有.*不自动补拍/);
  assert.match(say({ total: 2, confirmed: 1, resultOnly: 0, notMet: 0, unknown: 1, noFootage: 0 }), /有 1 条必须看见的动作还判断不了.*先看片，不要直接重拍/);
  assert.doesNotMatch(say({ total: 2, confirmed: 2, resultOnly: 0, notMet: 0, unknown: 0, noFootage: 0 }), /必须看见/);
  assert.doesNotMatch(say(null), /必须看见/);
});

async function clip(file, seconds) {
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=duration=${seconds}:size=360x640:rate=24`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
}

test('整集复盘带出要求核对：只读，换素材只影响对应的镜头，重开作品后还能回到原片', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-om-req-')));
  let svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('cindy'); // 凭据存在工作区里，重开后继续用
  let rpc = 0;
  const agent = async (name, args = {}) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }) });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, { method: 'POST', headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(r.status, 200, route + ' ' + await r.clone().text());
    return r.json();
  };
  await agent('report_host', { host: 'cindy', executionLocation: 'local', supports: { image: ['generate'], video: ['generate'] },
    catalog: { image: [{ id: 'img-1', providerId: 'p', name: 'img-1', location: 'local' }], video: [{ id: 'vid-1', providerId: 'p', name: 'vid-1', location: 'local' }] } });
  const { projectId: pid } = await agent('manage_project', { action: 'create', path: path.join(dir, 'work'), title: '要求核对', preset: 'quick_shoot' });
  assert.ok(pid);
  await agent('manage_project', { projectId: pid, action: 'kickoff_apply', preset: 'quick_shoot', grantEffectiveDefaults: true, userConfirmation: '同意测试项目外发到默认路由' });
  await web(`/projects/${pid}/policies`, { assetPrepPolicy: { missingRefMode: 'text_fallback' } });
  const save = async (kind, body) => {
    const rev = await agent('save_content', { kind, projectId: pid, expectedBase: null, operationId: 'op-' + kind, ...body });
    assert.ok(rev.id, JSON.stringify(rev.error));
    await web(`/projects/${pid}/revisions/${rev.id}/approve`, { operationId: 'ok-' + kind });
  };
  await save('assets', { value: [
    { type: 'style', name: '整体画风', description: '写实电影感' },
    { type: 'scene', name: '站台', description: '雨夜的电车终点站，冷蓝路灯' },
    { type: 'character', name: '林晚', appearance: '二十多岁女子，短发', costume: '深蓝制服' }] });
  await save('episode', { episode: 1, title: '第一集', text: '【场景1】站台\n△林晚捡起车票。\n△林晚把车票放在长椅上，松开手。' });
  await save('storyboard', { episode: 1, value: { shots: [shot(1, '林晚弯腰捡起地上的车票'), shot(2, '林晚把车票放在长椅上，手指离开车票')] } });

  const audit = async () => (await agent('get_media', { projectId: pid, scope: 'episode', episode: 1, audit: true }));
  const before = await audit();
  assert.equal(before.error, undefined, JSON.stringify(before.error));
  assert.deepEqual([before.audit.requirements.total, before.audit.requirements.noFootage], [3, 3], '还没开拍：三条要求都只是“还没有原片”');
  assert.doesNotMatch(before.guidance.message, /必须看见/);

  // 内容相同的文件会被当成同一版，所以每个版本的时长略有不同。
  const attach = async (seq, n) => {
    const file = path.join(dir, `s${seq}-${n}.mp4`);
    await clip(file, 4 + (n - 1) * 0.5);
    const att = await agent('attach_media', { projectId: pid, episode: 1, shot: seq, use: 'video', path: file, operationId: `att-${seq}-${n}` });
    assert.ok(att.media?.id, JSON.stringify(att.error ?? att));
    return att.media.id;
  };
  const review = (mediaId, action, body = {}) => agent('record_review', { projectId: pid, mediaId, method: 'frames',
    checks: Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k,
      { conclusion: k === 'pacing' || k === 'sound' ? 'unverified' : 'pass', evidence: k === 'action' ? action : '0.0-4.0秒抽帧核对' }])), ...body });
  const a = await attach(1, 1), b = await attach(2, 1);
  const unseen = (await audit()).audit.requirements;
  assert.deepEqual([unseen.unknown, unseen.noFootage], [3, 0]);
  assert.ok(unseen.items.every(i => i.reason === '原片还没有看过'));

  assert.equal((await review(a, '0.50s林晚弯腰，2.00s右手捏起湿车票', { observedAction: '林晚弯腰捏起车票', tailState: '林晚手持车票' })).error, undefined);
  assert.equal((await review(b, '0.5s-3.8s林晚把车票放在长椅上', { observedAction: '林晚把车票放在长椅上', tailState: '手已离开车票，车票留在长椅上' })).error, undefined);
  const first = await audit();
  const req = first.audit.requirements;
  assert.deepEqual([req.total, req.confirmed, req.resultOnly, req.notMet, req.unknown, req.noFootage], [3, 2, 1, 0, 0, 0], JSON.stringify(req.items));
  assert.deepEqual(req.items.map(i => [i.shot, i.requirement, i.state]), [
    [2, '手指离开车票', 'result_only'], [1, '林晚弯腰捡起地上的车票', 'confirmed'], [2, '林晚把车票放在长椅上', 'confirmed']], '要处理的排在前面');
  assert.deepEqual(req.items[1].evidence, { version: 1, mediaId: a, at: 2, source: 'checks', via: [{ term: '捡起', matched: '捏起', how: 'synonym' }], text: '2.00s右手捏起湿车票' });
  assert.deepEqual([req.items[2].evidence.start, req.items[2].evidence.end, req.items[2].evidence.mediaId], [0.5, 3.8, b]);
  assert.equal(req.items[0].evidence.source, 'tail');
  assert.match(first.guidance.message, /有 1 条必须看见的动作只拍到结果或记录写明没有/);
  assert.deepEqual((await audit()).audit.requirements, req, '只读：再查一遍结果不变');
  const slot = await agent('get_media', { projectId: pid, episode: 1, shot: 2 });
  assert.equal(slot.error, undefined, JSON.stringify(slot.error));

  // 采纳这两版，再给第 2 镜换一条新原片并改采纳它：只有第 2 镜的证据失效，第 1 镜不受影响。
  const decide = (mediaId, op) => web(`/projects/${pid}/media/${mediaId}/decide`, { verdict: 'approve', operationId: op });
  await decide(a, 'ok-a'); await decide(b, 'ok-b');
  assert.deepEqual((await audit()).audit.requirements.items.map(i => i.state), ['result_only', 'confirmed', 'confirmed'], '采纳不改变结论');
  const c = await attach(2, 2);
  assert.notEqual(c, b);
  assert.deepEqual((await audit()).audit.requirements.items.map(i => i.state), ['result_only', 'confirmed', 'confirmed'], '新版本还没采纳，成片用的仍是旧版');
  await decide(c, 'ok-c');
  const swapped = (await audit()).audit.requirements;
  assert.deepEqual(swapped.items.map(i => [i.shot, i.state, i.reason ?? null]), [
    [2, 'unknown', '原片还没有看过'], [2, 'unknown', '原片还没有看过'], [1, 'confirmed', null]]);
  assert.equal(swapped.items[2].evidence.mediaId, a);
  // 新原片审过、看见了过程：回到这条原片的具体时间。
  assert.equal((await review(c, '0.5s-2.0s林晚把车票放在长椅上；3.1s-3.9s手指离开车票', { observedAction: '林晚放下车票后松开手', tailState: '车票留在长椅上' })).error, undefined);
  const done = (await audit()).audit.requirements;
  assert.deepEqual([done.confirmed, done.resultOnly, done.unknown], [3, 0, 0]);
  const leaveItem = done.items.find(i => i.requirement === '手指离开车票');
  assert.deepEqual(leaveItem.evidence, { version: 2, mediaId: c, start: 3.1, end: 3.9, source: 'checks', text: '3.1s-3.9s手指离开车票' });

  // 重开服务和作品：从要求还能回到同一条原片的同一段。
  await svc.close();
  svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50 });
  const reopened = (await audit()).audit.requirements;
  assert.deepEqual(reopened, done);
});
