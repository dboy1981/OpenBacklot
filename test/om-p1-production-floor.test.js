// P1-3 制作现场：一集里哪几镜在做、哪几镜等用户、哪几镜出了状况，订单各有几次。
// 只整理已有记录：结果不明的写“待核对原单”，不猜进度；没有报价就写金额未知；审片链接读不到。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { openProject, shotSlot } from '../packages/project/index.js';
import { shotState, floorView } from '../apps/service/production-floor.js';

const T = n => `2026-12-05T05:${String(n).padStart(2, '0')}:00.000Z`;
const ver = (id, number, state, extra = {}) => ({ id, number, state, kind: 'video', created: T(number), ...extra });
const use = (versions = [], extra = {}) => ({ accepted: versions.find(v => v.state === 'accepted')?.id ?? null, versions, generations: [], waiting: null, ...extra });
const shot = (seq, uses, shotOptions = { firstFrame: false }) => ({ id: 's00' + seq, seq, shotOptions, uses: { video: use(), ...uses } });
const order = (state, jobId, server = 'mivo') => ({ state, jobId, route: { server } });
const brief = s => [s.state, s.bucket, s.label];

test('每一镜只归一类：先看订单有没有悬着的，再看采纳，再看候选', () => {
  assert.deepEqual(brief(shotState(shot(1, {}))), ['todo', 'todo', '未开始']);
  // 订单结果不明：写待核对原单，不显示成生成中。
  const unknown = shotState(shot(1, { video: use([], { generations: [order('unknown', 'j1')], waiting: { reason: 'provider_unknown', message: '供应商结果待核对（任务 j1）' } }) }));
  assert.deepEqual(brief(unknown), ['check_order', 'trouble', '视频待核对原单']);
  assert.equal(unknown.orders.unknown, 1);
  assert.deepEqual(brief(shotState(shot(1, { video: use([], { waiting: { reason: 'stale_reserved', message: '预留未提交' } }) }))), ['stale_reserved', 'trouble', '视频预留超时']);
  // 生成中：还没有入库的版本时只有占位，没有缩略图。
  const running = shotState(shot(1, { video: use([], { generations: [order('submitted', 'j1')], waiting: { reason: 'in_progress' } }) }));
  assert.deepEqual(brief(running), ['generating', 'active', '视频生成中']);
  assert.deepEqual([running.thumb, running.placeholder, running.orders.submitted], [null, true, 1]);
  // 重拍时旧版还在：显示旧版真实的图，不用占位。
  const retake = shotState(shot(1, { video: use([ver('a', 1, 'candidate')], { waiting: { reason: 'in_progress' } }) }));
  assert.deepEqual([retake.state, retake.thumb.mediaId, retake.placeholder], ['generating', 'a', undefined]);

  assert.deepEqual(brief(shotState(shot(1, { video: use([ver('a', 1, 'accepted', { current: true })]) }))), ['done', 'done', '视频已采纳']);
  assert.deepEqual(brief(shotState(shot(1, { video: use([ver('a', 1, 'accepted', { current: false })]) }))), ['stale', 'trouble', '分镜改了，采纳的是旧版']);
  // 采纳之后又来了新候选：等用户。
  const newer = shotState(shot(1, { video: use([ver('a', 1, 'accepted', { decision: { created: T(1) } }), ver('b', 2, 'candidate', { reviews: [{ outcome: 'pass' }] })]) }));
  assert.deepEqual([...brief(newer), newer.mediaId, newer.thumb.mediaId], ['to_decide', 'you', '有 1 版新视频待你决定', 'b', 'a']);

  // 候选：没审过的等 Agent 看片，审过的等用户，只有没过的等重拍，正式送审的无论结论都等用户。
  const cand = reviews => shot(1, { video: use([ver('a', 1, 'candidate', reviews)]) });
  assert.deepEqual(brief(shotState(cand({ reviews: [] }))), ['to_review', 'active', '视频已出，等审片']);
  assert.deepEqual(brief(shotState(cand({ reviews: [{ outcome: 'pass' }] }))), ['to_decide', 'you', '有 1 版视频待你决定']);
  assert.deepEqual(brief(shotState(cand({ reviews: [{ outcome: 'pending' }] }))), ['to_decide', 'you', '有 1 版视频待你决定']);
  assert.deepEqual(brief(shotState(cand({ reviews: [{ outcome: 'fail' }] }))), ['review_failed', 'active', '审片没过，等重拍']);
  assert.deepEqual(brief(shotState(cand({ reviews: [{ outcome: 'fail' }], submitted: true }))), ['to_decide', 'you', '有 1 版视频待你决定']);

  assert.deepEqual(brief(shotState(shot(1, { video: use([], { waiting: { reason: 'waiting_grant', message: '这一镜已自主出片 3 次' } }) }))), ['need_grant', 'you', '自主出片次数用完，待你追加']);
  // 线路没配好是整部作品的事：这一镜照常算没开始，原因由现场统一说一次。
  const unrouted = shotState(shot(1, { video: use([], { waiting: { reason: 'waiting_config', message: '没有视频线路' } }) }));
  assert.deepEqual([...brief(unrouted), unrouted.setup], ['todo', 'todo', '未开始', '没有视频线路']);
  const three = floorView({ projectId: 'p', episode: 1, shots: [1, 2, 3].map(n => shot(n, { video: use([], { waiting: { reason: 'waiting_config', message: '没有视频线路' } }) })) });
  assert.deepEqual([three.setup, three.counts.you, three.counts.trouble, three.ask, three.shots.some(s => 'setup' in s)],
    [['没有视频线路'], 1, 0, { text: '没有视频线路', target: 'setup' }, false], '三镜都卡在同一件事上：算一件等用户处理的事，不算制作异常');
  assert.deepEqual(brief(shotState(shot(1, { video: use([], { waiting: { reason: 'waiting_portrait', message: '林晚还没有定妆照' } }) }))), ['blocked', 'trouble', '视频缺定妆照']);
  assert.deepEqual(brief(shotState(shot(1, { video: use([], { generations: [order('failed', 'j1')] }) }))), ['order_failed', 'trouble', '视频生成失败']);
  // 首帧：开了首帧的作品才看。
  const frame = (versions, opt = { firstFrame: true }) => shot(1, { first_frame: use(versions.map(v => ({ ...v, kind: 'image' }))) }, opt);
  assert.deepEqual(brief(shotState(frame([ver('f', 1, 'accepted')]))), ['frame_ready', 'todo', '首帧已采纳，待出视频']);
  assert.deepEqual(brief(shotState(frame([ver('f', 1, 'candidate', { reviews: [{ outcome: 'pass' }] })]))), ['to_decide', 'you', '首帧待你决定']);
  assert.deepEqual(brief(shotState(frame([ver('f', 1, 'candidate', { reviews: [] })]))), ['to_review', 'active', '首帧已出，等审片']);
  assert.deepEqual(brief(shotState(frame([ver('f', 1, 'accepted')], { firstFrame: false }))), ['todo', 'todo', '未开始'], '关了首帧的作品不看首帧');
});

test('同一张订单登记多次只数一次；预留、已提交、已出片、失败、待核对各算各的', () => {
  const s = shotState(shot(1, { video: use([ver('a', 1, 'accepted', { current: true })], { generations: [
    order('failed', 'j1'), order('failed', 'j1'), order('failed', 'j1'), order('succeeded', 'j2'), order('reserved', null), order('released', null), order('succeeded', 'j2', 'other')] }) }));
  assert.deepEqual(s.orders, { reserved: 1, submitted: 0, done: 2, failed: 1, unknown: 0 }, '同一任务号重复登记不重复计；换了服务商的同号是另一单；已释放的预留不算');
});

const audit = { orders: { first: 3, retakes: 1, inFlight: 1, unknown: 1, missingJobId: 0, reserved: 0 },
  remaining: { reuse: 1, waiting: 2, verify: 1, retake: 1, newVideoCalls: { ifCandidatesWork: 1, ifCandidatesFail: 2 }, cost: null } };
const five = [
  shot(1, { video: use([ver('a', 1, 'accepted', { current: true })], { generations: [order('succeeded', 'j1')] }) }),
  shot(2, { video: use([ver('b', 1, 'candidate', { reviews: [{ outcome: 'pass' }] })], { generations: [order('failed', 'j2'), order('succeeded', 'j3')] }) }),
  shot(3, { video: use([], { generations: [order('submitted', 'j4')], waiting: { reason: 'in_progress' } }) }),
  shot(4, { video: use([], { generations: [order('unknown', 'j5')], waiting: { reason: 'provider_unknown', message: '供应商结果待核对（任务 j5）' } }) }),
  shot(5, {})];

test('一集的快照：三类待办各有几镜，一次只问一件事，用量只给次数', () => {
  const floor = floorView({ projectId: 'p', episode: 1, shots: five, audit });
  assert.deepEqual(floor.counts, { shots: 5, done: 1, active: 1, you: 1, trouble: 1 });
  assert.deepEqual(floor.stage, { key: 'shooting', label: '逐镜出片，已采纳 1/5' });
  assert.deepEqual(floor.ask, { text: '第 2 镜有 1 版视频待你决定', target: 'shot', seq: 2, shotId: 's002', use: 'video', mediaId: 'b' });
  assert.deepEqual(floor.shots.map(s => s.state), ['done', 'to_decide', 'generating', 'check_order', 'todo']);
  assert.equal(floor.usage.cost, null, '没有可靠报价时金额留空，不记零');
  assert.deepEqual(floor.usage.orders, audit.orders);
  assert.deepEqual(floor.recent.map(r => [r.seq, r.version]), [[1, 1], [2, 1]].sort(() => 0), '只列真的入库的版本');
  assert.ok(!JSON.stringify(floor).includes('%') && !('progress' in floor), '不给进度百分比');
  // 再算一遍结果相同：现场是快照，不累计。
  assert.deepEqual(floorView({ projectId: 'p', episode: 1, shots: five, audit }), floor);

  // 成片等用户时先问成片；合成中、合成失败、剪掉的动作都算进来。
  const cutVer = (id, number, state, extra = {}) => ({ id, number, state, kind: 'video', created: T(40 + number), ...extra });
  const delivery = { slots: { preview: { accepted: null, versions: [] }, final: { accepted: null, versions: [cutVer('f1', 1, 'candidate', { submitted: true, upToDate: true })] } },
    renders: [{ state: 'running', mode: 'preview', stepLabel: '拼接' }], cutChecks: [{ problems: 2 }] };
  const withCut = floorView({ projectId: 'p', episode: 1, shots: five, audit, delivery });
  assert.deepEqual(withCut.ask, { text: '成片第 1 版待你审片后采纳或退回', target: 'delivery', mediaId: 'f1' });
  assert.deepEqual(withCut.counts, { shots: 5, done: 1, active: 2, you: 2, trouble: 2 });
  assert.deepEqual(withCut.stage, { key: 'rendering', label: '正在合成预览' });
  assert.deepEqual(withCut.delivery.rendering, { mode: 'preview', step: '拼接' });
  assert.equal(withCut.delivery.cutProblems, 2);
  assert.equal(withCut.recent[0].output, 'final');
  // 分镜没采纳：一张空的现场，不报错。
  const empty = floorView({ projectId: 'p', episode: 2 });
  assert.deepEqual([empty.stage.key, empty.shots, empty.ask, empty.usage], ['no_board', [], null, undefined]);
  // 全部采纳且成片已采纳。
  const done = floorView({ projectId: 'p', episode: 1, shots: [five[0]], delivery: { slots: { preview: { accepted: null, versions: [] },
    final: { accepted: 'f1', versions: [cutVer('f1', 1, 'accepted', { upToDate: true })] } }, renders: [] } });
  assert.deepEqual([done.stage.key, done.ask, done.counts.you], ['delivered', null, 0]);
});

test('页面：待核对原单和金额未知都写出来，生成中只有占位，没有百分比', async t => {
  const saved = globalThis.document;
  t.after(() => { if (saved) globalThis.document = saved; else delete globalThis.document; });
  const clicks = [];
  globalThis.document = { createElement: tag => ({ tag, children: [], style: {}, append(...kids) { this.children.push(...kids); }, setAttribute(k, v) { (this.attrs ??= {})[k] = v; },
    addEventListener(type, fn) { if (type === 'click') clicks.push([this, fn]); } }) };
  const { floorSection } = await import('../apps/workbench/production-floor.js');
  const text = node => typeof node === 'string' ? node : [node.textContent, ...node.children.map(text)].filter(Boolean).join(' ');
  const find = (node, pick, out = []) => { if (typeof node !== 'string') { if (pick(node)) out.push(node); node.children.forEach(c => find(c, pick, out)); } return out; };
  const floor = floorView({ projectId: 'p', episode: 1, shots: five, audit });
  const opened = [];
  const view = floorSection('p', floor, { episodes: [1, 2], open: { shot: s => opened.push(s.seq) } });
  const all = text(view);
  assert.match(all, /制作现场 · 第 1 集/);
  assert.match(all, /逐镜出片，已采纳 1\/5/);
  assert.match(all, /需要你决定： 第 2 镜有 1 版视频待你决定/);
  assert.match(all, /视频待核对原单/);
  assert.match(all, /首拍 3 次 · 重拍 1 次 · 在途 1 次 · 待核对原单 1 次/);
  assert.match(all, /金额未知：没有可靠报价/);
  assert.match(all, /候选都能用时 1 次，都不能用时 2 次/);
  assert.doesNotMatch(all, /%/, '不显示猜测的进度百分比');
  // 五镜各一格；有入库版本的才有图，生成中的只有占位字样。
  const tiles = find(view, n => /floor-shot/.test(n.className ?? ''));
  assert.equal(tiles.length, 5);
  assert.deepEqual(tiles.map(tile => find(tile, n => n.tag === 'img').length), [1, 1, 0, 0, 0]);
  assert.match(text(tiles[2]), /生成中/);
  assert.match(find(tiles[0], n => n.tag === 'img')[0].attrs.src, /\/api\/projects\/p\/media\/a\/frames\/0\.5$/);
  // 点一格打开那一镜；页面自己不滚动、不聚焦。
  clicks.find(([node]) => node === tiles[3])[1]();
  assert.deepEqual(opened, [4]);
  assert.equal(floorSection('p', null), null);
  assert.match(text(floorSection('p', floorView({ projectId: 'p', episode: 2 }))), /这一集的分镜还没采纳/);
});

const board = seq => ({ id: 's00' + seq, seq, duration: 4, scene: '站台', characters: ['林晚'], framing: '中景', camera: '固定', action: '林晚走过站台第 ' + seq + ' 段',
  image_prompt: '中景，雨夜站台，林晚走过站台第 ' + seq + ' 段', video_prompt: '中景，雨夜站台，林晚走过站台第 ' + seq + ' 段，没有台词。', end_state: '林晚站在原地',
  first_frame_source: 'independent', first_frame_reason: '独立构图' });

test('真实服务：两个页面看到同一份现场，重复登记同一单不多计，审片链接和宿主读不到', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-om-floor-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('cindy');
  let rpc = 0;
  const agent = async (name, args = {}) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }) });
    const body = await res.json();
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const session = async scope => (await fetch(svc.mintTicket({ scope }).url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const pageA = await session('full'), pageB = await session('full'), reviewer = await session('review_only');
  const web = async (route, body, cookie = pageA) => {
    const r = await fetch(svc.url + '/api' + route, { method: body ? 'POST' : 'GET', headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const root = path.join(dir, 'work');
  await agent('report_host', { host: 'cindy', executionLocation: 'local', supports: { image: ['generate'], video: ['generate'] },
    catalog: { image: [{ id: 'img-1', providerId: 'p', name: 'img-1', location: 'local' }], video: [{ id: 'vid-1', providerId: 'p', name: 'vid-1', location: 'local' }] } });
  const { projectId: pid } = await agent('manage_project', { action: 'create', path: root, title: '制作现场', preset: 'quick_shoot' });
  assert.ok(pid);
  await agent('manage_project', { projectId: pid, action: 'kickoff_apply', preset: 'quick_shoot', grantEffectiveDefaults: true, userConfirmation: '同意测试项目外发到默认路由' });
  const floorUrl = `/projects/${pid}/episodes/1/floor`;
  const before = await web(floorUrl);
  assert.equal(before.status, 200);
  assert.deepEqual([before.body.stage.key, before.body.shots], ['no_board', []], '分镜没采纳时是一张空的现场');

  const save = async (kind, body) => {
    const rev = await agent('save_content', { kind, projectId: pid, expectedBase: null, operationId: 'op-' + kind, ...body });
    assert.ok(rev.id, JSON.stringify(rev.error));
    assert.equal((await web(`/projects/${pid}/revisions/${rev.id}/approve`, { operationId: 'ok-' + kind })).status, 200);
  };
  await save('assets', { value: [
    { type: 'style', name: '整体画风', description: '写实电影感' },
    { type: 'scene', name: '站台', description: '雨夜的电车终点站，冷蓝路灯' },
    { type: 'character', name: '林晚', appearance: '二十多岁女子，短发', costume: '深蓝制服' }] });
  await save('episode', { episode: 1, title: '第一集', text: '【场景1】站台\n△林晚走过站台。' });
  await save('storyboard', { episode: 1, value: { shots: [1, 2, 3, 4].map(board) } });

  // 直接往作品里写记录：第 1 镜已采纳，第 2 镜原单在途，第 3 镜结果不明，第 4 镜没动。
  const p = openProject(root);
  t.after(() => p.close());
  const slot = seq => shotSlot(1, 's00' + seq, 'video');
  const place = (seq, jobId, end) => {
    const g = p.media.reserve(slot(seq), { capability: 'video', route: { server: 'mivo' } });
    p.media.updateGeneration(g.id, 'submitted', { jobId });
    if (end) p.media.updateGeneration(g.id, end, end === 'failed' ? { reason: 'test' } : {});
    return g;
  };
  place(1, 'job-1', 'failed');
  const first = p.media.addMedia(slot(1), Buffer.from('video-1'), { kind: 'video', ext: 'mp4' });
  p.media.decide(first.id, 'accepted', { actor: 'user:web' });
  const inFlight = place(2, 'job-2');
  place(3, 'job-3', 'unknown');

  // 页面从 app.js 起能走到的每个脚本都要发得出来：漏登记一个，整个工作台就是白屏。
  const seen = new Set(), queue = ['/app.js'];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const res = await fetch(svc.url + file);
    assert.equal(res.status, 200, file + ' 应能从服务取到');
    for (const m of (await res.text()).matchAll(/^\s*import\s[^'"]*?['"](\.\/[^'"]+)['"]/gm)) queue.push(new URL(m[1], 'http://x' + file).pathname);
  }
  assert.ok(seen.has('/production-floor.js') && seen.size > 10, '从 app.js 走到了制作现场组件');
  const a = await web(floorUrl);
  assert.equal(a.status, 200);
  assert.deepEqual(a.body.shots.map(s => [s.seq, s.state, s.label]), [
    [1, 'done', '视频已采纳'], [2, 'generating', '视频生成中'], [3, 'check_order', '视频待核对原单'], [4, 'todo', '未开始']]);
  assert.deepEqual(a.body.counts, { shots: 4, done: 1, active: 1, you: 1, trouble: 1 }, '第 3 镜待核对原单算异常；“还没授权出片”算等用户处理');
  assert.equal(a.body.ask.target, 'setup');
  assert.equal(a.body.setup.length, 1);
  assert.match(a.body.setup[0], /尚未授权/);
  assert.deepEqual(a.body.shots.map(s => s.orders), [
    { reserved: 0, submitted: 0, done: 0, failed: 1, unknown: 0 }, { reserved: 0, submitted: 1, done: 0, failed: 0, unknown: 0 },
    { reserved: 0, submitted: 0, done: 0, failed: 0, unknown: 1 }, { reserved: 0, submitted: 0, done: 0, failed: 0, unknown: 0 }]);
  assert.deepEqual([a.body.usage.orders.first, a.body.usage.orders.inFlight, a.body.usage.orders.unknown, a.body.usage.cost], [3, 1, 1, null]);
  assert.deepEqual([a.body.shots[0].thumb.mediaId, a.body.shots[1].thumb, a.body.shots[1].placeholder], [first.id, null, true]);
  assert.match(a.body.ask.text, /尚未授权/, '没有镜头等用户决定时，说的是还差哪一步才能出片');

  // 另一页看到的完全一样；同一页反复读也不变。
  assert.deepEqual((await web(floorUrl, null, pageB)).body, a.body);
  assert.deepEqual((await web(floorUrl)).body, a.body);
  // 同一个任务号又被登记两次（断线重连后重复上报）：订单次数不变。
  const dupes = [place(2, 'job-2'), place(2, 'job-2')];
  const again = (await web(floorUrl, null, pageB)).body;
  assert.deepEqual(again.shots[1].orders, a.body.shots[1].orders);
  assert.deepEqual(again.usage.orders, a.body.usage.orders);
  assert.deepEqual(again.counts, a.body.counts);

  // 第 2 镜结果入库并审过：换成真实缩略图，轮到用户。
  const second = p.media.addMedia(slot(2), Buffer.from('video-2'), { kind: 'video', ext: 'mp4', generation: inFlight.id });
  for (const g of dupes) p.media.updateGeneration(g.id, 'failed', { reason: 'duplicate' });
  p.media.addReview(second.id, { outcome: 'pass', method: 'frames', checks: {}, findings: [], reasons: [] });
  const later = (await web(floorUrl)).body;
  assert.deepEqual([later.shots[1].state, later.shots[1].thumb.mediaId, later.shots[1].placeholder], ['to_decide', second.id, undefined]);
  assert.deepEqual(later.ask, { text: '第 2 镜有 1 版视频待你决定', target: 'shot', seq: 2, shotId: 's002', use: 'video', mediaId: second.id });
  assert.deepEqual(later.shots[1].orders, { reserved: 0, submitted: 0, done: 1, failed: 0, unknown: 0 });
  assert.equal(later.recent[0].mediaId, second.id);

  // 权限：审片链接和宿主都读不到，别的集也只是空现场。
  const denied = await web(floorUrl, null, reviewer);
  assert.equal(denied.status, 403);
  assert.ok(!JSON.stringify(denied.body).includes('job-'), '拒绝时不带出订单');
  const host = await fetch(svc.url + '/api' + floorUrl, { headers: { authorization: 'Bearer ' + token } });
  assert.equal(host.status, 403);
  assert.equal((await web(`/projects/${pid}/episodes/2/floor`)).body.stage.key, 'no_board');
  assert.equal((await web(`/projects/${pid}/episodes/0/floor`)).status, 400);
});

test('镜头格的状态文字在格子宽度内折行，不压到相邻镜头', () => {
  // 格子是按钮，全局按钮样式不换行：标签不单独放开的话，“分镜改了，采纳的是旧版”会撑宽格子、盖住旁边一镜，并把第一镜挤出可见范围。
  const css = fs.readFileSync(new URL('../apps/workbench/style.css', import.meta.url), 'utf8');
  assert.match(css, /(?:^|[\s,])button, \.btn\s*\{[^}]*white-space:\s*nowrap/, '全局按钮仍然不换行，这条检查才有意义');
  const label = css.match(/\.floor-label\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(label, /white-space:\s*normal/);
  assert.match(label, /max-width:\s*100%/);
  assert.match(label, /overflow-wrap:\s*anywhere/);
  assert.match(css.match(/\.floor-strip\s*\{([^}]*)\}/)?.[1] ?? '', /align-items:\s*flex-start/, '标签行数不同时各格顶端对齐，缩略图不被拉高');
});
