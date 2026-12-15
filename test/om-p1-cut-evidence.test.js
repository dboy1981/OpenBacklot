// P1-9 成片核对：原片上确认过的动作，换一种剪法可能被剪掉。同一条原片、两种剪法，要能指出缺了原片哪几秒、怎么改最省。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { run, locate } from '../packages/media/tools.js';
import { mapEvidenceToCut, checkCut } from '../apps/service/requirement-evidence.js';
import { receiptGuidance } from '../apps/service/tool-guidance.js';

const take = (mediaId, number = 1, kind = 'video') => ({ kind, mediaId, number });
// 一段剪辑：成片 start–end 秒，用了 mediaId 这条原片的 from–to 秒。
const clip = (seq, start, end, mediaId, from, to, extra = {}) => ({ seq, id: 's00' + seq, start, end, take: take(mediaId, extra.number ?? 1), voice: null,
  ...(from == null ? {} : { sourceStart: from, sourceEnd: to, speed: extra.speed ?? 1 }), silent: false, ...extra.more });
const action = { version: 1, mediaId: 'a', start: 3.1, end: 3.9 };

test('同一条原片两种剪法：整段留着的在成片里找得到，剪早了的指出缺哪几秒和最小改法', () => {
  const full = mapEvidenceToCut(action, 's001', [clip(2, 0, 2, 'b', 0, 2), clip(1, 2, 6, 'a', 0, 4)]);
  assert.deepEqual(full, { state: 'in_cut', outputSeconds: [5.1, 5.9] }, '原片 3.1–3.9 秒排在第二段，落在成片 5.1–5.9 秒');

  const early = mapEvidenceToCut(action, 's001', [clip(1, 0, 3.4, 'a', 0, 3.4), clip(2, 3.4, 5.4, 'b', 0, 2)]);
  assert.equal(early.state, 'cut_off');
  assert.deepEqual(early.missing, [{ start: 3.4, end: 3.9 }]);
  assert.deepEqual(early.outputSeconds, [[3.1, 3.4]], '进了成片的只有前 0.3 秒');
  assert.match(early.reason, /原片 3\.1–3\.9 秒的动作，成片里缺了 3\.4–3\.9 秒/);
  assert.match(early.fix, /第 1 镜出点从原片 3\.4 秒延到 3\.9 秒，多留 0\.5 秒就能保住这个动作/);
  assert.equal(early.additionalVideoCalls, 0, '改入出点不用重新生成');

  const late = mapEvidenceToCut(action, 's001', [clip(1, 0, 0.5, 'a', 3.5, 4)]);
  assert.deepEqual(late.missing, [{ start: 3.1, end: 3.5 }]);
  assert.match(late.fix, /第 1 镜入点从原片 3\.5 秒提前到 3\.1 秒/);

  const gone = mapEvidenceToCut(action, 's001', [clip(1, 0, 2, 'a', 0, 2)]);
  assert.deepEqual([gone.state, gone.reason, gone.kept], ['not_in_cut', '原片 3.1–3.9 秒没有进成片', [[0, 2]]]);
  assert.equal(mapEvidenceToCut(action, 's001', [clip(2, 0, 2, 'b', 0, 2)]).reason, '这一镜没有进成片');
});

test('一镜拆成两段用：动作在其中一段里算完整，被拆开的单独指出来', () => {
  // 延迟揭示：第 1 镜前半段、第 2 镜、再回到第 1 镜后半段。
  const split = [clip(1, 0, 3, 'a', 0, 3), clip(2, 3, 5, 'b', 0, 2), clip(1, 5, 6, 'a', 3, 4)];
  assert.deepEqual(mapEvidenceToCut(action, 's001', split), { state: 'in_cut', outputSeconds: [5.1, 5.9] });
  const torn = mapEvidenceToCut({ ...action, start: 2.5, end: 3.5 }, 's001', split);
  assert.equal(torn.state, 'split');
  assert.deepEqual(torn.outputSeconds, [[2.5, 3], [5, 5.5]]);
  // 一镜里只保留几段：按保留段依次排开。
  const kept = [{ seq: 1, id: 's001', start: 10, end: 13, take: take('a'), keepSegments: [{ start: 0, end: 1 }, { start: 3, end: 5 }], speed: 1 }];
  assert.deepEqual(mapEvidenceToCut(action, 's001', kept).outputSeconds, [11.1, 11.9]);
  assert.equal(mapEvidenceToCut({ ...action, start: 0.5, end: 1.5 }, 's001', kept).state, 'cut_off');
});

test('变速、转场、只有时间点的证据', () => {
  // 两倍速：位置和长度都按速度折算。
  const fast = mapEvidenceToCut(action, 's001', [clip(1, 10, 12, 'a', 0, 4, { speed: 2 })]);
  assert.deepEqual([fast.state, fast.outputSeconds, fast.speed], ['too_fast', [11.55, 11.95], 2]);
  assert.match(fast.reason, /2 倍速，原片 0\.8 秒的动作在成片里只剩 0\.4 秒/);
  const longer = mapEvidenceToCut({ ...action, start: 1, end: 3 }, 's001', [clip(1, 10, 12, 'a', 0, 4, { speed: 2 })]);
  assert.deepEqual([longer.state, longer.outputSeconds, longer.speed], ['in_cut', [10.5, 11.5], 2], '加速后仍有一秒，看得清');
  const slow = mapEvidenceToCut(action, 's001', [clip(1, 0, 8, 'a', 0, 4, { speed: 0.5 })]);
  assert.deepEqual([slow.state, slow.outputSeconds], ['in_cut', [6.2, 7.8]]);

  // 转场把两段叠在一起：下一段的转入压在这段动作的结尾上。
  const next = clip(2, 3.5, 5.5, 'b', 0, 2, { more: { transitionIn: { type: 'fade', duration: 0.5 } } });
  const covered = mapEvidenceToCut(action, 's001', [clip(1, 0, 4, 'a', 0, 4), next]);
  assert.equal(covered.state, 'obscured');
  assert.match(covered.reason, /成片 3\.5–4 秒是转场，压在这段动作上/);
  assert.match(covered.fix, /第 1 镜把转场缩短或挪开/);
  assert.equal(mapEvidenceToCut({ ...action, start: 1, end: 2 }, 's001', [clip(1, 0, 4, 'a', 0, 4), next]).state, 'in_cut', '转场没碰到的动作不受影响');
  // 这一段自己的转入压在动作开头。
  const own = clip(1, 2, 6, 'a', 0, 4, { more: { transitionIn: { type: 'fade', duration: 0.5 } } });
  assert.equal(mapEvidenceToCut({ ...action, start: 0.2, end: 1 }, 's001', [clip(2, 0, 2.5, 'b', 0, 2.5), own]).state, 'obscured');

  // 审片只写了时间点。
  const point = { version: 1, mediaId: 'a', at: 2 };
  assert.deepEqual(mapEvidenceToCut(point, 's001', [clip(1, 4, 8, 'a', 0, 4)]), { state: 'in_cut', outputSeconds: [6, 6], point: true });
  assert.equal(mapEvidenceToCut(point, 's001', [clip(1, 0, 1.5, 'a', 0, 1.5)]).state, 'not_in_cut');
  assert.equal(mapEvidenceToCut({ version: 1, mediaId: 'a' }, 's001', [clip(1, 0, 4, 'a', 0, 4)]).state, 'untimed', '没有时间的证据对不到成片上，不算通过');
});

test('没有记下入出点的旧版本：推算得出的才算，推算不出的不下结论', () => {
  const old = [clip(1, 0, 4, 'a'), clip(2, 4, 6, 'b')];
  assert.deepEqual(mapEvidenceToCut(action, 's001', old), { state: 'in_cut', outputSeconds: [3.1, 3.9], assumed: true });
  const shorter = mapEvidenceToCut(action, 's001', [clip(1, 0, 3.4, 'a')]);
  assert.deepEqual([shorter.state, shorter.reason], ['unrecorded', '这一版合成时没有记下用了原片哪一段，重新出一版预览后才能核对']);
  // 新合成的整镜也会记下实际用到的原片区间（自动去头尾、可用区间）。
  const trimmed = [{ seq: 1, id: 's001', start: 0, end: 3, take: take('a'), sourceRanges: [{ start: 0.6, end: 3.6 }] }];
  const cut = mapEvidenceToCut(action, 's001', trimmed);
  assert.deepEqual([cut.state, cut.missing], ['cut_off', [{ start: 3.6, end: 3.9 }]]);
  assert.deepEqual(mapEvidenceToCut({ ...action, start: 1, end: 2 }, 's001', trimmed), { state: 'in_cut', outputSeconds: [0.4, 1.4] });
});

test('一版成片的核对结果：只列有问题的；换了版本先回查那一版；没在原片确认的不下结论', () => {
  const items = [
    { requirement: '林晚捡起车票', shot: 1, shotId: 's001', state: 'confirmed', evidence: { version: 1, mediaId: 'a', at: 2 } },
    { requirement: '手指离开车票', shot: 2, shotId: 's002', state: 'confirmed', evidence: { version: 2, mediaId: 'b2', start: 3.1, end: 3.9 } },
    { requirement: '打票机先响一声', shot: 2, shotId: 's002', state: 'unknown', reason: '原片还没有看过' }];
  const media = (timeline, inputs = {}) => ({ id: 'cut-1', number: 3, inputs: { mode: 'preview', timeline, ...inputs } });
  const good = checkCut(items, media([clip(1, 0, 4, 'a', 0, 4), clip(2, 4, 8, 'b2', 0, 4, { number: 2 })]));
  assert.deepEqual(good, { output: 'preview', version: 3, mediaId: 'cut-1', accepted: false, inCut: 2, problems: 0, sourceUnverified: 1 },
    '都在：不列条目；原片上还没确认的那条，成片也无从核对');

  const bad = checkCut(items, media([clip(1, 0, 4, 'a', 0, 4), clip(2, 4, 7.4, 'b2', 0, 3.4, { number: 2 })]));
  assert.deepEqual([bad.inCut, bad.problems, bad.items.length], [1, 1, 1]);
  assert.deepEqual([bad.items[0].requirement, bad.items[0].shot, bad.items[0].state, bad.items[0].source], ['手指离开车票', 2, 'cut_off', { version: 2, start: 3.1, end: 3.9 }]);

  // 成片用的是第 1 版，证据在第 2 版：先看第 1 版自己有没有记录。
  const swapped = media([clip(1, 0, 4, 'a', 0, 4), clip(2, 4, 8, 'b1', 0, 4)]);
  const none = checkCut(items, swapped, { inVersion: () => ({ state: 'result_only', reason: '只有动作完成后的画面，没有看到过程' }) }).items[0];
  assert.equal(none.state, 'other_take');
  assert.match(none.reason, /成片这一镜用的是第 1 版，证据在第 2 版；成片用的那一版：只有动作完成后的画面，没有看到过程/);
  assert.match(none.fix, /第 2 镜换回第 2 版，或先看成片用的第 1 版有没有这个动作/);
  assert.equal(none.cutMediaId, undefined);
  const gone = checkCut(items, swapped, { inVersion: () => null }).items[0];
  assert.match(gone.reason, /成片用的那一版没有可用的审片记录/);
  const own = checkCut(items, swapped, { inVersion: (item, mediaId) => mediaId === 'b1' ? { state: 'confirmed', evidence: { version: 1, mediaId: 'b1', start: 2, end: 3 } } : null });
  assert.equal(own.problems, 0, '成片用的那一版自己也确认过，就按它的时间核对');

  // 原片的声音确认过，成片这一段换成了配音：要重新听。
  const voiced = [clip(1, 0, 4, 'a', 0, 4), clip(2, 4, 8, 'b2', 0, 4, { number: 2, more: { voice: { mediaId: 'v1' } } })];
  const sound = checkCut(items, media(voiced), { needsSound: i => i.shot === 2 }).items[0];
  assert.deepEqual([sound.state, sound.reason], ['sound_replaced', '成片这一段用配音换掉了原片的声音，原片里确认过的声音要在成片里重新听']);
  assert.equal(checkCut(items, media(voiced, { voiceMix: 'mix' }), { needsSound: i => i.shot === 2 }).problems, 0, '混音保留了原片的声音');
  assert.equal(checkCut(items, media(voiced), { needsSound: () => false }).problems, 0);

  // 只出几镜的试剪、分镜预演、另剪的版本：镜头本来就不全，不核对。
  assert.equal(checkCut(items, media([clip(1, 0, 4, 'a', 0, 4)], { mode: 'trial' })), null);
  assert.equal(checkCut(items, media([clip(1, 0, 4, 'a', 0, 4)], { animatic: { motion: true } })), null);
  assert.equal(checkCut(items, media([clip(1, 0, 4, 'a', 0, 4)], { viewerPlan: 'vp1' })), null);
  assert.equal(checkCut(items, { id: 'x', number: 1, inputs: { mode: 'final' } }), null);
});

test('引导语：有动作被剪掉时先改剪辑；已采纳的成片交给用户决定；正常时不多说', () => {
  const done = { media: { id: 'm', inputs: { mode: 'final' } }, render: { state: 'done' } };
  const say = extra => receiptGuidance('compose_episode', { projectId: 'p', episode: 1, mode: 'final' }, { ...done, ...extra }).message;
  assert.match(say({ cutCheck: { problems: 2 } }), /^有 2 条在原片确认过的动作没有完整进这一版，见 cutCheck。能改入出点的先按 fix 改剪辑，不用重拍。/);
  assert.doesNotMatch(say({}), /原片确认过/);
  const status = cutChecks => receiptGuidance('compose_episode', { projectId: 'p', episode: 1, action: 'status' },
    { slots: { preview: { versions: [] }, final: { accepted: 'f', versions: [{ id: 'f', state: 'accepted' }] } }, renders: [], ...(cutChecks && { cutChecks }) }).message;
  assert.match(status([{ accepted: true, problems: 1 }]), /^有 1 条在原片确认过的动作没有完整进已采纳的成片，见 cutChecks。要不要重剪由用户决定。/);
  assert.doesNotMatch(status(null), /原片确认过/);
});

async function footage(file, seconds) {
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=duration=${seconds}:size=360x640:rate=24`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
}
const shot = (seq, text) => ({ id: 's00' + seq, seq, duration: 4, scene: '站台', characters: ['林晚'], framing: '中景', camera: '固定', action: text,
  image_prompt: '中景，雨夜站台，' + text, video_prompt: '中景，雨夜站台，' + text + '，没有台词。', end_state: '林晚站在原地',
  first_frame_source: 'independent', first_frame_reason: '独立构图' });

test('真实合成：同一条原片先整段用、再剪早 0.5 秒，后一版的回执指出被剪掉的动作，整集复盘和合成状态都查得到', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-om-cut-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50 });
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
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, { method: 'POST', headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(r.status, 200, route + ' ' + await r.clone().text());
    return r.json();
  };
  await agent('report_host', { host: 'cindy', executionLocation: 'local', supports: { image: ['generate'], video: ['generate'] },
    catalog: { image: [{ id: 'img-1', providerId: 'p', name: 'img-1', location: 'local' }], video: [{ id: 'vid-1', providerId: 'p', name: 'vid-1', location: 'local' }] } });
  const { projectId: pid } = await agent('manage_project', { action: 'create', path: path.join(dir, 'work'), title: '成片核对', preset: 'quick_shoot' });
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

  const attach = async (seq, seconds) => {
    const file = path.join(dir, `s${seq}.mp4`);
    await footage(file, seconds);
    const att = await agent('attach_media', { projectId: pid, episode: 1, shot: seq, use: 'video', path: file, operationId: 'att-' + seq });
    assert.ok(att.media?.id, JSON.stringify(att.error ?? att));
    return att.media.id;
  };
  const review = (mediaId, evidence, body) => agent('record_review', { projectId: pid, mediaId, method: 'frames',
    checks: Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k,
      { conclusion: k === 'pacing' || k === 'sound' ? 'unverified' : 'pass', evidence: k === 'action' ? evidence : '0.0-4.0秒抽帧核对' }])), ...body });
  const a = await attach(1, 4), b = await attach(2, 4.5);
  assert.equal((await review(a, '0.50s林晚弯腰，2.00s右手捏起湿车票', { observedAction: '林晚弯腰捏起车票', tailState: '林晚手持车票' })).error, undefined);
  assert.equal((await review(b, '0.5s-2.0s林晚把车票放在长椅上；3.1s-3.9s手指离开车票', { observedAction: '林晚放下车票后松开手', tailState: '车票留在长椅上' })).error, undefined);
  for (const [id, op] of [[a, 'ok-a'], [b, 'ok-b']]) await web(`/projects/${pid}/media/${id}/decide`, { verdict: 'approve', operationId: op });

  const audit = async () => (await agent('get_media', { projectId: pid, scope: 'episode', episode: 1, audit: true })).audit.requirements;
  const before = await audit();
  assert.deepEqual([before.total, before.confirmed], [3, 3], JSON.stringify(before.items));
  assert.equal(before.cuts, undefined, '还没有合成过：不出现成片核对');

  // 剪法一：两镜都整段用。
  const compose = cutPlan => agent('compose_episode', { projectId: pid, episode: 1, mode: 'preview', subtitleMode: 'none', wait: 120, ...(cutPlan && { cutPlan }) });
  const whole = await compose({ shots: [{ seq: 1, in: 0, out: 4 }, { seq: 2, in: 0, out: 4.5 }] });
  assert.equal(whole.error, undefined, JSON.stringify(whole.error));
  assert.equal(whole.render.state, 'done', whole.render.error?.message);
  assert.equal(whole.cutCheck, undefined, '动作都在：回执里不出现成片核对');
  assert.doesNotMatch(whole.guidance.message, /原片确认过/);
  const afterWhole = await audit();
  assert.deepEqual(afterWhole.cuts.map(c => [c.output, c.version, c.inCut, c.problems, c.items ?? null]), [['preview', 1, 3, 0, null]]);

  // 剪法二：第 2 镜出点提前到 3.4 秒，手指离开车票的后半段被剪掉。
  const early = await compose({ shots: [{ seq: 1, in: 0, out: 4 }, { seq: 2, in: 0, out: 3.4 }] });
  assert.equal(early.error, undefined, JSON.stringify(early.error));
  assert.equal(early.render.state, 'done', early.render.error?.message);
  assert.notEqual(early.media.id, whole.media.id);
  assert.ok(early.cutCheck, '回执直接带出被剪掉的动作');
  assert.deepEqual([early.cutCheck.output, early.cutCheck.version, early.cutCheck.mediaId, early.cutCheck.inCut, early.cutCheck.problems], ['preview', 2, early.media.id, 2, 1]);
  const lost = early.cutCheck.items[0];
  assert.deepEqual([lost.requirement, lost.shot, lost.state, lost.source], ['手指离开车票', 2, 'cut_off', { version: 1, start: 3.1, end: 3.9 }]);
  assert.deepEqual(lost.missing, [{ start: 3.4, end: 3.9 }]);
  assert.match(lost.fix, /第 2 镜出点从原片 3\.4 秒延到 3\.9 秒，多留 0\.5 秒/);
  assert.equal(lost.additionalVideoCalls, 0);
  assert.match(early.guidance.message, /^有 1 条在原片确认过的动作没有完整进这一版，见 cutCheck。/);

  // 整集复盘和合成状态看的是最新这一版；只读，再查一遍不变。
  const afterEarly = await audit();
  assert.deepEqual(afterEarly.cuts.map(c => [c.output, c.version, c.problems]), [['preview', 2, 1]]);
  assert.deepEqual(afterEarly.cuts[0].items, early.cutCheck.items);
  assert.deepEqual([afterEarly.total, afterEarly.confirmed], [3, 3], '原片上的结论不因剪法改变');
  assert.deepEqual(await audit(), afterEarly);
  const status = await agent('compose_episode', { projectId: pid, episode: 1, action: 'status' });
  assert.deepEqual(status.cutChecks.map(c => [c.version, c.problems, c.items[0].state]), [[2, 1, 'cut_off']]);
  assert.match(status.guidance.message, /有 1 条在原片确认过的动作没有完整进这一版，见 cutChecks/);

  // 按提示把出点延到 3.9 秒：动作回来了，提示随之消失。
  const fixed = await compose({ shots: [{ seq: 1, in: 0, out: 4 }, { seq: 2, in: 0, out: 3.9 }] });
  assert.equal(fixed.render.state, 'done', fixed.render.error?.message);
  assert.equal(fixed.cutCheck, undefined);
  assert.deepEqual((await audit()).cuts.map(c => [c.version, c.problems]), [[3, 0]]);
  assert.equal((await agent('compose_episode', { projectId: pid, episode: 1, action: 'status' })).cutChecks, undefined);

  // 又剪短了一次：这回回执里带上先例，上次同样的问题是改剪辑解决的，没有新增视频订单。
  const again = await compose({ shots: [{ seq: 1, in: 0, out: 4 }, { seq: 2, in: 0, out: 3.5 }] });
  assert.equal(again.render.state, 'done', again.render.error?.message);
  assert.equal(again.cutCheck.items[0].state, 'cut_off');
  assert.deepEqual([again.cutCheck.precedent.problem, again.cutCheck.precedent.total, again.cutCheck.precedent.resolved], ['cut_off', 1, 1]);
  assert.equal(again.cutCheck.precedent.text, '本作品里「动作被剪掉一截」这类问题处理过 1 次：改剪辑 1 次，之后复核通过 1 次（被采纳 0 次），没有新增视频订单。');
  assert.deepEqual(again.cutCheck.precedent.samples.map(x => [x.where, x.handling, x.result, x.newVideoOrders]), [['第 1 集第 2 镜', 'recut', 'pass', 0]]);
  // 第一次剪短的时候还没有先例：那时的回执里没有这一项（上面 early.cutCheck 已核对过全部字段）。
  assert.equal(early.cutCheck.precedent, undefined);
  // 关掉“反馈整理”：核对结果照给，先例不附。
  const off = await fetch(svc.url + `/api/projects/${pid}/preferences/suggestions`, { method: 'POST', headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'configure', enabled: false }) });
  assert.equal(off.status, 200);
  const quiet = await compose({ shots: [{ seq: 1, in: 0, out: 4 }, { seq: 2, in: 0, out: 3.5 }] });
  assert.equal(quiet.cutCheck.problems, 1);
  assert.equal(quiet.cutCheck.precedent, undefined);
});
