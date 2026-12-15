// 《OpenBacklot 借鉴 OpenMontage 的优化方案》4.5（P1-5）：作品内按画面找素材。
// 这里只验证文字层面的查询理解和回包口径。没有拿真实视频测过检索命中率，也没有引入模型。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { timedClauses } from '../apps/service/footage-search.js';
import { run, locate } from '../packages/media/tools.js';
import { compileFootageQuery, matchFootage, parseFootageRequest, verifyNotes } from '../packages/production/footage-query.js';
import { searchIndex } from '../apps/service/edit-vision.js';

const hit = (evidence, query, options) => matchFootage(evidence, compileFootageQuery(query, options));

test('近义词扩展找得到同一个动作，并说明是按哪个词命中的', () => {
  const seen = '女人回头望向站台。标签：雨夜、站台';
  assert.deepEqual(hit(seen, '回头'), { level: 0 }, '原词命中不附加依据');
  assert.deepEqual(hit(seen, '雨夜 站台'), { level: 0 });
  assert.deepEqual(hit(seen, '回首'), { level: 1, via: [{ term: '回首', matched: '回头', how: 'synonym' }] });

  const sentence = hit(seen, '女子转身看向月台');
  assert.equal(sentence.level, 2, '整句没有空格也能拆开');
  assert.deepEqual(sentence.via.map(v => [v.term, v.matched, v.how]),
    [['女子', '女人', 'synonym'], ['转身', '回头', 'related'], ['看向', '望向', 'synonym'], ['月台', '站台', 'synonym']]);
  assert.deepEqual(verifyNotes(sentence.via), ['按相关动作“回头”命中“转身”，看片确认是不是同一个动作'], '转身不等于回头，要看片');
  assert.deepEqual(verifyNotes(hit(seen, '回首').via), [], '同义词不需要额外提醒');

  assert.equal(hit(seen, '回首', { exact: true }), null, '关掉扩展后回到原文匹配');
  assert.equal(hit(seen, '女子转身看向月台', { exact: true }), null);
  assert.deepEqual(compileFootageQuery('回首').expanded, [{ term: '回首', also: ['回头', '转头', '扭头', '回眸', '回过头', '转过头', '扭过头'],
    related: ['转身', '回身', '转过身', '背过身'] }]);
  assert.equal(compileFootageQuery('林晚 车票').expanded, undefined, '姓名和道具不扩展');
});

test('反例：没做这个动作、方向相反、缺少要求的人或物，都不算命中', () => {
  assert.deepEqual(hit('女人背对站台没有转头', '回首 站台'), { ruledOut: '没有转头' }, '记录写明没有这个动作');
  assert.deepEqual(hit('女人未回头，径直走向站台', '回头 站台'), { ruledOut: '未回头' });
  assert.equal(hit('女人从站台转向车厢', '回首 站台'), null, '转向车厢不是回头');
  assert.equal(hit('女人回头望向站台', '林晚转身看向车窗'), null, '句子里的姓名和道具仍要原文出现');
  assert.equal(hit('画面清晰无水印', '水印').ruledOut, '无水印');
  assert.deepEqual(hit('右下角有水印', '水印'), { level: 0 });

  // 否定词要紧贴动作。这些不是否定。
  for (const text of ['不远处女人回头看向站台', '她忍不住回头看向站台', '女人毫不犹豫地回头，站台空无一人'])
    assert.equal(hit(text, '回头 站台')?.level, 0, text);
  assert.deepEqual(hit('女人没有立刻回头，走出几步后才回头看站台', '回头 站台'), { level: 0 }, '后面确实做了就算');
});

test('查询里直接写时长和引号，不用另传参数', () => {
  assert.deepEqual(parseFootageRequest('回头 至少 2 秒'), { query: '回头', exact: false, minSeconds: 2 });
  assert.deepEqual(parseFootageRequest('雨夜站台，背影转脸，至少2.5秒'), { query: '雨夜站台，背影转脸', exact: false, minSeconds: 2.5 });
  assert.deepEqual(parseFootageRequest('回头 >=3s 站台'), { query: '回头 站台', exact: false, minSeconds: 3 });
  assert.deepEqual(parseFootageRequest('“回首”'), { query: '回首', exact: true, minSeconds: null });
  assert.deepEqual(parseFootageRequest('"回首 站台" 不少于 2 秒'), { query: '回首 站台', exact: true, minSeconds: 2 });
  assert.deepEqual(parseFootageRequest('林晚说“谁掉的车票”'), { query: '林晚说“谁掉的车票”', exact: false, minSeconds: null }, '句中的引号不算');
  assert.deepEqual(parseFootageRequest('2 秒后回头'), { query: '2 秒后回头', exact: false, minSeconds: null }, '没有“至少”就是普通文字');
});

test('审片依据按句拆开，句首的时间是画面位置，超出原片长度的时间不采用', () => {
  assert.deepEqual(timedClauses('0.50s弯腰伸向车票，2.00s右手捏起车票；7.50s-8.80s特写露出日期。全程无拖沓', 10), [
    { text: '0.50s弯腰伸向车票', at: 0.5 }, { text: '2.00s右手捏起车票', at: 2 },
    { text: '7.50s-8.80s特写露出日期', start: 7.5, end: 8.8 }, { text: '全程无拖沓' }]);
  assert.deepEqual(timedClauses('0.5秒至3秒林晚回头，左脸小黑痣、深蓝制服一致', 4), [{ text: '0.5秒至3秒林晚回头，左脸小黑痣、深蓝制服一致', start: 0.5, end: 3 }], '不带时间的逗号不拆');
  assert.deepEqual(timedClauses('9.80s落幅持票状态衔接；9.0s-12.0s红伞入画', 8), [{ text: '9.80s落幅持票状态衔接' }, { text: '9.0s-12.0s红伞入画' }], '别的镜头的时间只留文字');
  assert.deepEqual(timedClauses('9.80s落幅持票'), [{ text: '9.80s落幅持票', at: 9.8 }], '不知道原片多长时照记录写的来');
});

test('对白、数字和原文短语按原文找，不被拆词改写', () => {
  assert.deepEqual(hit('末班车早就清客了……谁掉的车票？', '谁掉的车票'), { level: 0 });
  assert.deepEqual(hit('车票日期 2026.12.06', '2026.12.06'), { level: 0 });
  assert.deepEqual(hit('我不会回头的', '我不会回头的'), { level: 0 }, '整句原文出现时不看否定');
  assert.deepEqual(hit('anything', ''), { level: 0 }, '空查询匹配全部，沿用原行为');
});

test('纯剪辑时间线：画面按近义词找，字幕按原话找', () => {
  const s = { plan: { clips: [{ id: 'a1', start: 0, end: 6, speed: 1 }] }, assets: [{ id: 'a1', kind: 'video', duration: 6 }] };
  const index = new Map([['a1', [{ start: 0, end: 3, text: '女人回头望向站台', tags: ['雨夜'], origin: 'vision' },
    { start: 3, end: 6, text: '女人背对站台没有转头', tags: [], origin: 'vision' }]]]);
  const cues = [{ start: 1, end: 2, text: '别回头' }];
  const wide = searchIndex(s, index, cues, { query: '回首' });
  assert.deepEqual(wide.hits.map(h => [h.from, h.to, h.origin]), [[0, 3, 'vision']], '近义词只扩到画面，否定的那段和字幕都不算');
  assert.deepEqual(wide.hits[0].via, [{ term: '回首', matched: '回头', how: 'synonym' }]);
  assert.equal(wide.expanded[0].term, '回首');
  assert.equal(searchIndex(s, index, cues, { query: '回首', exact: true }).total, 0);
  const literal = searchIndex(s, index, cues, { query: '回头' });
  assert.deepEqual(literal.hits.map(h => h.origin), ['vision', 'subtitle'], '原词照旧命中画面和字幕');
  assert.equal(literal.expanded, undefined, '没有用到扩展时不多带字段');
});

async function clip(file, duration) {
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=duration=${duration}:size=360x640:rate=24`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${duration}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
}

test('短剧素材检索：可剪命中、时长不足的线索、没看过和看过但没有分开报告', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-om-footage-')));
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
  const { projectId: pid } = await agent('manage_project', { action: 'create', path: path.join(dir, 'work'), title: '检索测试', preset: 'quick_shoot' });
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
  await save('episode', { episode: 1, title: '第一集', text: '【场景1】站台\n△林晚走过站台，回头望了一眼。\n△林晚低头看车票。' });
  const shot = (seq, action) => ({ id: 's00' + seq, seq, duration: 4, scene: '站台', characters: ['林晚'], framing: '中景', camera: '固定', action,
    image_prompt: '中景，雨夜站台，' + action, video_prompt: '中景，雨夜站台，' + action + '，没有台词。', end_state: action,
    first_frame_source: 'independent', first_frame_reason: '独立构图' });
  await save('storyboard', { episode: 1, value: { shots: [shot(1, '林晚走过站台后回头望向站台'), shot(2, '林晚低头看手里的车票'), shot(3, '林晚转身走向电车')] } });

  const attach = async (seq, n, seconds) => {
    const file = path.join(dir, `s${seq}-${n}.mp4`);
    await clip(file, seconds);
    const att = await agent('attach_media', { projectId: pid, episode: 1, shot: seq, use: 'video', path: file, operationId: `att-${seq}-${n}` });
    assert.ok(att.media?.id, JSON.stringify(att.error ?? att));
    return att.media.id;
  };
  const review = (mediaId, body) => agent('record_review', { projectId: pid, mediaId, method: 'frames',
    checks: Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k, { conclusion: k === 'pacing' || k === 'sound' ? 'unverified' : 'pass', evidence: '0.0-4.0秒抽帧核对' }])), ...body });
  const find = async query => (await agent('get_media', { projectId: pid, episode: 1, query }));

  // 还没有任何看片记录：不能说没有这个镜头。
  const a = await attach(1, 1, 4);
  const blank = await find('回头');
  assert.equal(blank.footageSearch.total, 0);
  assert.deepEqual(blank.footageSearch.coverage, { checked: 0, unseen: 1, unseenVersions: [{ seq: 1, version: 1, mediaId: a }] });
  assert.match(blank.guidance.message, /还有 1 条原片没有可查的看片记录，不能据此说缺这个镜头/);

  const r1 = await review(a, { observedAction: '林晚走过站台后回头望向站台', tailState: '林晚侧身停在站台边',
    highlights: [{ start: 0.5, end: 3.2, evidence: '女人回头望向站台' }, { start: 3.2, end: 3.9, evidence: '女人回头后低头握住车票' }] });
  assert.equal(r1.error, undefined, JSON.stringify(r1.error));
  const b = await attach(2, 1, 4);
  const r2 = await review(b, { observedAction: '林晚背对站台低头看车票，没有回头', tailState: '林晚低头' });
  assert.equal(r2.error, undefined, JSON.stringify(r2.error));
  const c = await attach(3, 1, 4); // 第 3 镜的原片没人看过

  const exact = await find('回头');
  assert.deepEqual(exact.footageSearch.hits.map(h => [h.seq, h.source, h.start ?? null, h.end ?? null]),
    [[1, 'review', 0.5, 3.2], [1, 'review', 3.2, 3.9], [1, 'action', null, null]], '同一条原片的整段描述只留一条');
  assert.deepEqual(exact.footageSearch.hits[0].margin, { before: 0.5, after: 0.8 }, '区间前后各剩多少原片');
  assert.equal(exact.footageSearch.hits[0].via, undefined);
  assert.equal(exact.footageSearch.hits[0].verify, undefined, '原词且带区间的命中不加提醒');
  assert.deepEqual(exact.footageSearch.hits[2].verify, ['记录没有标起止秒，先看片定位']);
  assert.deepEqual(exact.footageSearch.coverage, { checked: 2, ruledOut: 1, unseen: 1, unseenVersions: [{ seq: 3, version: 1, mediaId: c }] });
  assert.equal(exact.footageSearch.expanded.length, 1, '告诉 Agent 这次还按哪些词找过');
  assert.equal(exact.guidance.tool, 'inspect_review_media');
  assert.deepEqual(exact.guidance.args.window, [0.5, 3.2]);

  const near = await find('回首');
  assert.equal(near.footageSearch.total, 3);
  assert.deepEqual(near.footageSearch.hits[0].via, [{ term: '回首', matched: '回头', how: 'synonym' }]);
  assert.equal((await find('"回首"')).footageSearch.total, 0, '加引号撤销扩展');
  assert.equal((await find('“回首”')).footageSearch.expanded, undefined);
  assert.equal((await find('"回头"')).footageSearch.total, 3, '引号里的原词照常命中');

  // 整句描述，转身按相关动作命中回头，要看片确认。
  const sentence = await find('女子转身看向站台');
  assert.equal(sentence.footageSearch.hits[0].start, 0.5);
  assert.deepEqual(sentence.footageSearch.hits[0].verify, ['按相关动作“回头”命中“转身”，看片确认是不是同一个动作']);
  assert.match(sentence.guidance.message, /先看片确认动作和起止秒/);

  // 要完整转头至少 2 秒：0.7 秒那段只是线索。
  const long = await find('回头 至少 2 秒');
  assert.deepEqual(long.footageSearch.hits.map(h => h.start ?? null), [0.5, null]);
  assert.deepEqual(long.footageSearch.clues.map(h => [h.start, h.end]), [[3.2, 3.9]]);
  assert.match(long.footageSearch.clues[0].verify.at(-1), /只有 0\.7 秒，不够 2 秒/);
  assert.equal(long.footageSearch.total, 2, '线索不计入可剪命中');
  assert.equal(long.footageSearch.minSeconds, 2);
  const onlyClue = await find('握住车票，至少2秒');
  assert.equal(onlyClue.footageSearch.total, 0);
  assert.match(onlyClue.guidance.message, /有 1 段画面对得上但时长不够，只能当线索/);

  // 全部看过以后，才能说“看过但没有”。
  const r3 = await review(c, { observedAction: '林晚转身走向电车', tailState: '林晚背影' });
  assert.equal(r3.error, undefined, JSON.stringify(r3.error));
  const none = await find('奔跑');
  assert.deepEqual(none.footageSearch.coverage, { checked: 3, unseen: 0 });
  assert.match(none.guidance.message, /已有看片记录里没有这个画面/);
  const denied = await find('抬头 车票');
  assert.equal(denied.footageSearch.total, 0);

  // 审片时逐项写下的依据也能查：句首的时间就是画面的位置，别的镜头的时间不采用。
  const evidence = text => Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k,
    { conclusion: k === 'sound' || k === 'pacing' ? 'unverified' : 'pass', evidence: k === 'action' ? text : k === 'pacing' ? '1.00s雨伞被风掀翻' : '0.0-4.0秒抽帧核对' }]));
  const r4 = await review(c, { observedAction: '林晚转身走向电车', tailState: '林晚背影',
    checks: evidence('0.50s林晚转身，2.00s右手捏起湿票根；2.50s-3.80s特写拇指抹去水珠露出日期') });
  assert.equal(r4.error, undefined, JSON.stringify(r4.error));
  const point = await find('拾起票根');
  assert.deepEqual(point.footageSearch.hits.map(h => [h.seq, h.source, h.at ?? null, h.start ?? null]), [[3, 'checks', 2, null]]);
  assert.deepEqual(point.footageSearch.hits[0].via, [{ term: '拾起', matched: '捏起', how: 'synonym' }]);
  assert.match(point.footageSearch.hits[0].verify.at(-1), /记录只有时间点 2 秒，前后看片定范围/);
  assert.deepEqual(point.guidance.args.window, [1, 3.5], '按时间点前后开窗看片');
  const ranged = await find('露出日期');
  assert.deepEqual(ranged.footageSearch.hits.map(h => [h.source, h.start, h.end]), [['checks', 2.5, 3.8]]);
  assert.equal((await find('雨伞')).footageSearch.total, 0, '结论不是通过的项不当成画面依据');

  // 判为没通过、也没标可用区间的版本：有人看过，不算“没看过”，它的描述也不拿来当命中。
  const d = await attach(2, 2, 4.5); // 时长不同，才是一条新原片；内容相同会被当成同一版
  assert.notEqual(d, b);
  const failing = evidence('0.5-3.0秒林晚奔跑时手臂穿过车门');
  failing.action.conclusion = 'fail';
  const r5 = await review(d, { observedAction: '林晚奔跑时手臂穿过车门', tailState: '林晚停在车门前', checks: failing });
  assert.equal(r5.error, undefined, JSON.stringify(r5.error));
  const afterFail = await find('奔跑');
  assert.equal(afterFail.footageSearch.total, 0);
  assert.deepEqual(afterFail.footageSearch.coverage, { checked: 4, unseen: 0 }, '四条原片都有人看过，没通过的那条不算没看过');
  assert.match(afterFail.guidance.message, /已有看片记录里没有这个画面/);
});
