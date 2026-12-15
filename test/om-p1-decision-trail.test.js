// P1-4 决定记录：哪一版换成了哪一版、当时记下的原因。全部从已有记录推出来，没记原因就是没记，不补写。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { run, locate } from '../packages/media/tools.js';
import { slotTrail, cutChanges, quote } from '../apps/service/decision-trail.js';

const t0 = n => `2026-12-05T05:${String(n).padStart(2, '0')}:00.000Z`;
const v = (number, minute, extra = {}) => ({ id: 'm' + number, number, created: t0(minute), generation: null, actor: 'agent:cindy', ...extra });
const d = (seq, media, verdict, minute, note = null, actor = 'user:web') => ({ seq, media, verdict, note, actor, created: t0(minute) });
const reviews = list => id => list.filter(r => r.media === id);
const brief = e => [e.kind, e.from.number, e.to?.number ?? null, e.trigger, e.why?.source ?? null];

test('重拍：前一版审片没过，新版订单指明是为它重拍的，原因就是那次审片写的话', () => {
  const failed = { id: 'r1', media: 'm1', outcome: 'fail', reasons: [], note: '前 3 秒近乎静止，过早露出日期', created: t0(12) };
  const trail = slotTrail({ versions: [v(1, 10), v(2, 20, { generation: 'g2' })], decisions: [d(1, 'm2', 'accepted', 30)],
    reviewsOf: reviews([failed]), orderOf: id => id === 'g2' ? { id: 'g2', inputs: { repair: { mediaId: 'm1', reviewId: 'r1' } } } : null });
  assert.equal(trail.length, 1, '新版到了就换上，之后的采纳是确认，不另算一次');
  assert.deepEqual(brief(trail[0]), ['replaced', 1, 2, 'new_version', 'order']);
  assert.deepEqual(trail[0].why, { text: '前 3 秒近乎静止，过早露出日期', source: 'order', ref: 'r1', aboutVersion: 1 });
  assert.deepEqual(trail[0].confirmed, { by: 'user:web', at: t0(30) });
  // 订单没指明原因时，退回到前一版没通过的那次审片。
  const plain = slotTrail({ versions: [v(1, 10), v(2, 20)], reviewsOf: reviews([failed]) });
  assert.deepEqual(plain[0].why, { text: '前 3 秒近乎静止，过早露出日期', source: 'review', ref: 'r1', aboutVersion: 1 });
  // 换版之后才写的审片不能倒回来当原因。
  const later = slotTrail({ versions: [v(1, 10), v(2, 20)], reviewsOf: reviews([{ ...failed, created: t0(25) }]) });
  assert.equal(later[0].why, null);
});

test('没有记录原因就是没记录：不拿“通过”“待核实”的审片凑数，也不把系统记号当原因', () => {
  const passed = { id: 'r1', media: 'm1', outcome: 'pass', reasons: [], note: '画面正常', created: t0(12) };
  const pending = { id: 'r2', media: 'm1', outcome: 'pending', reasons: [], note: '原声待听', created: t0(13) };
  const trail = slotTrail({ versions: [v(1, 10), v(2, 20)], decisions: [d(1, 'm2', 'accepted', 30, '［对照分镜 9f3a1c］')], reviewsOf: reviews([passed, pending]) });
  assert.deepEqual(brief(trail[0]), ['replaced', 1, 2, 'new_version', null]);
  assert.deepEqual(trail[0].confirmed, { by: 'user:web', at: t0(30) }, '采纳时系统附的分镜对照记号不算备注');
  // 事后采纳时写的话留在确认里，不顶替当初换版的原因。
  const noted = slotTrail({ versions: [v(1, 10), v(2, 20)], decisions: [d(1, 'm2', 'accepted', 30, '这版可以 ［对照分镜 9f3a1c］')] });
  assert.equal(noted[0].why, null);
  assert.equal(noted[0].confirmed.note, '这版可以');
  assert.deepEqual(slotTrail({ versions: [v(1, 10)], decisions: [d(1, 'm1', 'accepted', 11)] }), [], '第一版被采纳不是换版');
});

test('已采纳的版本说了算：新版到了不算换，改采纳才算；来回换各记一次', () => {
  const versions = [v(1, 10), v(2, 20)];
  assert.deepEqual(slotTrail({ versions, decisions: [d(1, 'm1', 'accepted', 11)] }), [], '第 1 版仍被采纳着，第 2 版只是候选');
  const swapped = slotTrail({ versions, decisions: [d(1, 'm1', 'accepted', 11), d(2, 'm2', 'accepted', 30, '第二版眼神更稳')] });
  assert.deepEqual(swapped.map(brief), [['replaced', 1, 2, 'accepted', 'decision']]);
  assert.deepEqual(swapped[0].why, { text: '第二版眼神更稳', source: 'decision', by: 'user:web', ref: 'd2' });
  const back = slotTrail({ versions, decisions: [d(1, 'm1', 'accepted', 11), d(2, 'm2', 'accepted', 30), d(3, 'm1', 'accepted', 40, '还是第一版自然')] });
  assert.deepEqual(back.map(brief), [['replaced', 1, 2, 'accepted', null], ['replaced', 2, 1, 'accepted', 'decision']]);
});

test('撤下和退回：撤下时写的话就是之后换版的原因；候选被退回时说明为什么没换', () => {
  // 撤下后暂时没有可用的。
  const cleared = slotTrail({ versions: [v(1, 10)], decisions: [d(1, 'm1', 'accepted', 11), d(2, 'm1', 'cleared', 20, '配音不行，取消配音', 'agent:cindy')] });
  assert.deepEqual(cleared.map(brief), [['withdrawn', 1, null, 'cleared', 'decision']]);
  assert.equal(cleared[0].why.by, 'agent:cindy');
  // 之后换上新版：合成一条“前一版 → 当前版”。
  const replaced = slotTrail({ versions: [v(1, 10), v(2, 30)], decisions: [d(1, 'm1', 'accepted', 11), d(2, 'm1', 'cleared', 20, '配音不行，取消配音')] });
  assert.deepEqual(replaced.map(brief), [['replaced', 1, 2, 'cleared', 'decision']]);
  assert.deepEqual([replaced[0].withdrawnAt, replaced[0].at, replaced[0].why.text], [t0(20), t0(30), '配音不行，取消配音']);
  // 已采纳的被退回，退回的话是原因。
  const rejected = slotTrail({ versions: [v(1, 10)], decisions: [d(1, 'm1', 'accepted', 11), d(2, 'm1', 'rejected', 20, '日期露得太早')] });
  assert.deepEqual(rejected.map(brief), [['withdrawn', 1, null, 'rejected', 'decision']]);
  // 候选被退回，在用的没变：单独一条，说明没换的原因；没写就是没记录。
  const kept = slotTrail({ versions: [v(1, 10), v(2, 20)], decisions: [d(1, 'm1', 'accepted', 11), d(2, 'm2', 'rejected', 30, '裁切会损失眼神')] });
  assert.deepEqual(kept.map(brief), [['declined', 2, 1, 'rejected', 'decision']]);
  const silent = slotTrail({ versions: [v(1, 10), v(2, 20)], decisions: [d(1, 'm1', 'accepted', 11), d(2, 'm2', 'rejected', 30)] });
  assert.equal(silent[0].why, null);
  // 第一版被退回时第二版还不存在：这一步之后没有可用的，记录里不会提前出现第二版。
  const early = slotTrail({ versions: [v(1, 10)], decisions: [d(1, 'm1', 'rejected', 15, '过早露出日期')] });
  assert.deepEqual(early.map(brief), [['withdrawn', 1, null, 'rejected', 'decision']]);
  const then = slotTrail({ versions: [v(1, 10), v(2, 20)], decisions: [d(1, 'm1', 'rejected', 15, '过早露出日期')] });
  assert.deepEqual(then.map(brief), [['replaced', 1, 2, 'rejected', 'decision']]);
  assert.equal(then[0].at, t0(20), '换版发生在第二版到的时候');
});

test('引用只留一句能核对的话：去掉链接，压成一行，过长截断', () => {
  assert.equal(quote('见 https://example.com/a?token=abc 这段\n日期露得太早'), '见 [链接] 这段 日期露得太早');
  assert.equal(Array.from(quote('字'.repeat(300))).length, 121);
  assert.equal(quote(null), '');
});

test('两版剪辑差在哪：只说合成记录里的事实', () => {
  const take = (mediaId, number) => ({ kind: 'video', mediaId, number });
  const e = (seq, start, end, mediaId, from, to, more = {}) => ({ seq, id: 's' + seq, start, end, take: take(mediaId, more.n ?? 1), voice: more.voice ?? null,
    ...(from == null ? {} : { sourceStart: from, sourceEnd: to, speed: more.speed ?? 1 }) });
  const base = [e(1, 0, 10, 'a', 0, 10), e(2, 10, 18, 'b', 0, 8)];
  assert.deepEqual(cutChanges(base, base), []);
  assert.deepEqual(cutChanges(base, [e(1, 0, 6.7, 'a', 0, 6.7), e(2, 6.7, 14.7, 'b', 0, 8), e(1, 14.7, 18, 'a', 6.7, 10)]),
    ['镜头顺序 1→2 改为 1→2→1', '第 1 镜用的原片 0–10 秒改为 0–6.7、6.7–10 秒']);
  assert.deepEqual(cutChanges(base, [e(1, 0, 10, 'a', 0, 10), e(2, 10, 18, 'b2', 0, 8, { n: 2 })]), ['第 2 镜画面第 1 版换成第 2 版']);
  const voiced = [e(1, 0, 10, 'a', 0, 10, { voice: { mediaId: 'v1', number: 1 } }), e(2, 10, 18, 'b', 0, 8)];
  assert.deepEqual(cutChanges(voiced, base), ['第 1 镜不再用配音']);
  assert.deepEqual(cutChanges(base, voiced), ['第 1 镜加了配音']);
  assert.deepEqual(cutChanges(base, [e(1, 0, 5, 'a', 0, 10, { speed: 2 }), e(2, 5, 13, 'b', 0, 8)]), ['第 1 镜速度 1 倍改为 2 倍']);
  assert.deepEqual(cutChanges(base, [e(1, 0, 10, 'a', 0, 10)]), ['镜头顺序 1→2 改为 1', '去掉第 2 镜']);
  // 旧版本没记入出点：不拿推算的数字当差别。
  assert.deepEqual(cutChanges([e(1, 0, 10, 'a'), e(2, 10, 18, 'b')], [e(1, 0, 9, 'a', 0, 9), e(2, 9, 17, 'b', 0, 8)]), []);
});

async function footage(file, seconds) {
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=duration=${seconds}:size=360x640:rate=24`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
}
const shot = (seq, text) => ({ id: 's00' + seq, seq, duration: 4, scene: '站台', characters: ['林晚'], framing: '中景', camera: '固定', action: text,
  image_prompt: '中景，雨夜站台，' + text, video_prompt: '中景，雨夜站台，' + text + '，没有台词。', end_state: '林晚站在原地',
  first_frame_source: 'independent', first_frame_reason: '独立构图' });

test('整集复盘带出决定记录：换版、改采纳、改剪各一条，重复提交不多记，重开作品后不变', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-om-why-')));
  let svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('cindy');
  let rpc = 0;
  const agent = async (name, args = {}) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }) });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  let cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, { method: 'POST', headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(r.status, 200, route + ' ' + await r.clone().text());
    return r.json();
  };
  await agent('report_host', { host: 'cindy', executionLocation: 'local', supports: { image: ['generate'], video: ['generate'] },
    catalog: { image: [{ id: 'img-1', providerId: 'p', name: 'img-1', location: 'local' }], video: [{ id: 'vid-1', providerId: 'p', name: 'vid-1', location: 'local' }] } });
  const { projectId: pid } = await agent('manage_project', { action: 'create', path: path.join(dir, 'work'), title: '决定记录', preset: 'quick_shoot' });
  assert.ok(pid);
  await agent('manage_project', { projectId: pid, action: 'kickoff_apply', preset: 'quick_shoot', grantEffectiveDefaults: true, userConfirmation: '同意测试项目外发到默认路由' });
  await web(`/projects/${pid}/policies`, { assetPrepPolicy: { missingRefMode: 'text_fallback' } });
  const save = async (kind, body) => {
    const rev = await agent('save_content', { kind, projectId: pid, expectedBase: null, operationId: 'op-' + kind, ...body });
    assert.ok(rev.id, JSON.stringify(rev.error));
    await web(`/projects/${pid}/revisions/${rev.id}/approve`, { operationId: 'ok-' + kind });
    return rev.id;
  };
  await save('assets', { value: [
    { type: 'style', name: '整体画风', description: '写实电影感' },
    { type: 'scene', name: '站台', description: '雨夜的电车终点站，冷蓝路灯' },
    { type: 'character', name: '林晚', appearance: '二十多岁女子，短发', costume: '深蓝制服' }] });
  await save('episode', { episode: 1, title: '第一集', text: '【场景1】站台\n△林晚捡起车票。\n△林晚看向车窗。' });
  await save('storyboard', { episode: 1, value: { shots: [shot(1, '林晚弯腰捡起地上的车票'), shot(2, '林晚转身看向车窗')] } });

  const attach = async (seq, n, seconds) => {
    const file = path.join(dir, `s${seq}-${n}.mp4`);
    await footage(file, seconds);
    const att = await agent('attach_media', { projectId: pid, episode: 1, shot: seq, use: 'video', path: file, operationId: `att-${seq}-${n}` });
    assert.ok(att.media?.id, JSON.stringify(att.error ?? att));
    return att.media.id;
  };
  const review = (mediaId, outcome, note) => agent('record_review', { projectId: pid, mediaId, method: 'frames', note,
    checks: Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k,
      { conclusion: k === 'pacing' || k === 'sound' ? 'unverified' : k === 'action' ? outcome : 'pass', evidence: '0.0-4.0秒抽帧核对：' + note }])) });
  const decide = (mediaId, verdict, operationId, note) => web(`/projects/${pid}/media/${mediaId}/decide`, { verdict, operationId, ...(note && { note }) });
  const trail = async () => (await agent('get_media', { projectId: pid, scope: 'episode', episode: 1, audit: true })).audit.decisions;

  const a1 = await attach(1, 1, 4), b1 = await attach(2, 1, 4.2);
  assert.equal(await trail(), undefined, '每镜只有一版：没有换过，不出现决定记录');

  // 第 2 镜第一版审片没过，补了第二版并采纳。
  const failed = await review(b1, 'fail', '转身太快，没看清车窗');
  assert.equal(failed.error, undefined, JSON.stringify(failed.error));
  const b2 = await attach(2, 2, 4.6);
  await decide(a1, 'approve', 'ok-a1');
  await decide(b2, 'approve', 'ok-b2');
  const first = await trail();
  assert.deepEqual([first.total, first.unrecorded], [1, 0], JSON.stringify(first.items));
  const retake = first.items[0];
  assert.deepEqual([retake.shot, retake.shotId, retake.use, retake.kind, retake.trigger], [2, 's002', 'video', 'replaced', 'new_version']);
  assert.deepEqual([retake.from, retake.to], [{ version: 1, mediaId: b1 }, { version: 2, mediaId: b2 }]);
  assert.equal(retake.why.source, 'review');
  assert.match(retake.why.text, /转身太快，没看清车窗/);
  assert.equal(retake.why.aboutVersion, 1);
  assert.equal(retake.confirmed.by, 'user:web');
  assert.equal(retake.confirmed.note, undefined, '系统附的分镜对照记号不显示成备注');

  // 同一个操作编号重复提交：不多记一条。
  await decide(b2, 'approve', 'ok-b2');
  assert.deepEqual(await trail(), first);

  // 第 1 镜补一版并改采纳，写了原因；再补一版退回，没写原因。
  const a2 = await attach(1, 2, 4.4);
  assert.equal((await trail()).total, 1, '第 1 版还被采纳着，新版只是候选');
  await decide(a2, 'approve', 'ok-a2', '第二版手部更清楚');
  const a3 = await attach(1, 3, 4.8);
  await decide(a3, 'reject', 'no-a3');
  const second = await trail();
  assert.deepEqual([second.total, second.unrecorded], [3, 1]);
  assert.deepEqual(second.items.map(i => [i.shot, i.kind, i.from.version, i.to?.version ?? null, i.why?.source ?? null]),
    [[1, 'declined', 3, 2, null], [1, 'replaced', 1, 2, 'decision'], [2, 'replaced', 1, 2, 'review']], '最近的在前；没写原因的那条 why 为空');
  assert.deepEqual(second.items[1].why.text, '第二版手部更清楚');
  assert.equal(new Set(second.items.map(i => i.id)).size, 3);

  // 两种剪法：第二版预览把第 2 镜出点提前，剪辑方案里写了备注。
  const compose = cutPlan => agent('compose_episode', { projectId: pid, episode: 1, mode: 'preview', subtitleMode: 'none', wait: 120, cutPlan });
  const whole = await compose({ shots: [{ seq: 1, in: 0, out: 4.4 }, { seq: 2, in: 0, out: 4.6 }] });
  assert.equal(whole.render?.state, 'done', JSON.stringify(whole.error ?? whole.render?.error));
  assert.equal((await trail()).total, 3, '第一版预览不是换版');
  const tight = await compose({ shots: [{ seq: 1, in: 0, out: 4.4 }, { seq: 2, in: 0, out: 3, note: '结尾停在转身，不等她站定' }] });
  assert.equal(tight.render?.state, 'done', JSON.stringify(tight.error ?? tight.render?.error));
  const third = await trail();
  assert.equal(third.total, 4);
  const recut = third.items[0];
  assert.deepEqual([recut.output, recut.kind, recut.from.version, recut.to.version], ['preview', 'replaced', 1, 2]);
  assert.deepEqual(recut.changes, ['第 2 镜用的原片 0–4.6 秒改为 0–3 秒']);
  assert.deepEqual([recut.why.source, recut.why.text], ['cut_plan', '第 2 镜：结尾停在转身，不等她站定']);
  // 镜头上的决定能对到这一版剪辑的时间码。
  const used = third.items.find(i => i.shot === 1 && i.kind === 'replaced');
  assert.deepEqual(used.inCut, { output: 'preview', version: 2, seconds: [[0, 4.4]] });

  // 只读：再查一遍不变。重开服务和作品后仍是同一份记录。
  assert.deepEqual(await trail(), third);
  await svc.close();
  svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50 });
  assert.deepEqual(await trail(), third);
});
