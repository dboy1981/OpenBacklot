// 经验复用：上次怎么改、后来有没有解决、这次适不适用。
// 都从这部作品已有的订单、版本、审片和决定里现算，不另存一份。改判、撤下之后，下一次算出来的就是新的；
// 同一单查几遍、同一版审几遍，底下的记录没多，样本也不会多。只看本作品，不带出别的作品的内容。
import { parseSlot } from '../../packages/project/index.js';
import { detectVideoModelFamily } from '../../packages/production/model-prompt.js';
import { classifyShotRisk, MODEL_FAMILY_PROFILES } from '../../packages/production/model-routing-matrix.js';
import { SPATIAL, ACTING_OR_AESTHETIC, APPEARANCE_DRIFT } from './take-failures.js';
import { createPortraitAssetCache, versionMatchesShot } from './shot-refs.js';
import { decisionTrail } from './decision-trail.js';
import { cutProblems } from './requirement-evidence.js';

const isVideo = item => parseSlot(item.slot)?.use === 'video';
// 同一个服务商的同一个任务号是一单，登记几次都是它。
const orderKey = g => { const r = g?.route ?? {}; return g?.jobId ? JSON.stringify([r.provider ?? r.server ?? r.host ?? r.method ?? null, g.jobId]) : null; };
const familyOf = model => model ? detectVideoModelFamily({ route: { modelId: model } }) : null;
const lazy = load => { const seen = new Map(); return key => { if (!seen.has(key)) { let value = null; try { value = load(key); } catch {} seen.set(key, value); } return seen.get(key); }; };

/**
 * 这部作品里各个视频型号实际拍出来的结果。
 * 一个样本是一张有任务号、有回报型号的订单拍出的一版；结论取这一版最新的一次审片，没审过的看有没有被采纳。
 * 审片没过、用户退回（审片没判失败）、分镜改了、还没结论，各记各的；只有“通过”和“审片没过”进通过率的分母。
 * 本地修补、没有订单的导入视频、没回报型号的订单不计入。同一家族换了型号以后，旧型号的样本单独数，不混进来。
 */
export function modelOutcomes(project, boardOf) {
  const slots = project.media.listSlots('shot/').filter(isVideo);
  const orders = project.media.listGenerations('shot/').filter(isVideo);
  const orderById = new Map(orders.map(g => [g.id, g]));
  const last = new Map();
  for (const r of project.media.reviewsFor(slots.flatMap(s => s.versions.map(v => v.id)))) last.set(r.media, r);
  const board = lazy(boardOf), portraits = createPortraitAssetCache(project);
  const shotOf = at => board(at.episode)?.shots.find(s => s.id === at.shotId) ?? null;
  const excluded = { local: 0, unlinked: 0, noModel: 0, unratedModel: 0, olderModel: 0 };
  const samples = [], counted = new Set();
  for (const slot of slots) {
    const at = parseSlot(slot.slot);
    for (const v of slot.versions) {
      if (String(v.source ?? '').startsWith('local')) { excluded.local++; continue; }
      const order = v.generation ? orderById.get(v.generation) : null, key = orderKey(order);
      if (!key) { excluded.unlinked++; continue; }
      if (counted.has(key)) continue;
      counted.add(key);
      const model = order.reportedModel || v.inputs?.reportedModel || null;
      if (!model) { excluded.noModel++; continue; }
      const family = familyOf(model);
      if (!family || !MODEL_FAMILY_PROFILES[family]) { excluded.unratedModel++; continue; }
      const shot = shotOf(at), review = last.get(v.id);
      const rejected = v.state === 'rejected' || v.decision?.verdict === 'rejected';
      const outcome = review?.outcome === 'fail' ? 'failed' : rejected ? 'declined'
        : review?.outcome === 'pass' || v.state === 'accepted' || v.decision?.verdict === 'accepted' ? 'passed'
        : shot && versionMatchesShot(project, shot, v, portraits) === false ? 'rewritten' : 'unjudged';
      samples.push({ family, model, shotRisk: classifyShotRisk(shot ?? {}), outcome, episode: at.episode, shot: shot?.seq ?? null, version: v.number, mediaId: v.id, created: v.created });
    }
  }
  // 没拍出片子的订单：服务商报失败的、用户取消的。型号以回报为准，没回报时看路线上写的。
  const noResult = new Map(), ended = new Set();
  for (const g of orders) {
    if (g.media || !['failed', 'released'].includes(g.state)) continue;
    const key = orderKey(g) ?? g.id;
    if (ended.has(key) || counted.has(key)) continue;
    ended.add(key);
    const family = familyOf(g.reportedModel) ?? detectVideoModelFamily(g.route) ?? detectVideoModelFamily({ route: g.route });
    if (!family || !MODEL_FAMILY_PROFILES[family]) continue;
    const row = noResult.get(family) ?? { orderFailed: 0, cancelled: 0 };
    if (g.state === 'failed' && g.jobId) row.orderFailed++;
    else if (g.state === 'released') row.cancelled++;
    noResult.set(family, row);
  }
  if (!samples.length && !noResult.size && !Object.values(excluded).some(Boolean)) return null;
  // 每个家族以最近一次回报的型号为准。换过型号以后，旧型号的结论不直接沿用。
  const current = new Map();
  for (const s of samples.toSorted((a, b) => (a.created < b.created ? -1 : 1))) current.set(s.family, s.model);
  const rows = new Map();
  for (const s of samples) {
    if (current.get(s.family) !== s.model) { excluded.olderModel++; continue; }
    const key = s.family + '|' + s.shotRisk;
    const row = rows.get(key) ?? { family: s.family, label: MODEL_FAMILY_PROFILES[s.family].label, model: s.model, shotRisk: s.shotRisk,
      total: 0, passed: 0, failed: 0, declined: 0, rewritten: 0, unjudged: 0, samples: [] };
    row[s.outcome]++;
    if (s.outcome === 'passed' || s.outcome === 'failed') row.total++;
    if (row.samples.length < 6) row.samples.push({ episode: s.episode, shot: s.shot, version: s.version, mediaId: s.mediaId, outcome: s.outcome });
    rows.set(key, row);
  }
  return { rows: [...rows.values()], ...(noResult.size && { noResult: [...noResult].map(([family, n]) => ({ family, label: MODEL_FAMILY_PROFILES[family].label, ...n })) }), excluded };
}

// 给型号排序用的那几个数：只有判过通过或没过的才算。
export const matrixStats = outcomes => (outcomes?.rows ?? []).filter(r => r.total > 0)
  .map(r => ({ family: r.family, shotRisk: r.shotRisk, passed: r.passed, total: r.total, passRate: r.passed / r.total }));

const PROBLEM = { spatial: [SPATIAL, '站位或空间关系'], appearance: [APPEARANCE_DRIFT, '造型或服装'], acting: [ACTING_OR_AESTHETIC, '表演或口型'],
  cut_off: [null, '动作被剪掉一截'], split: [null, '动作被拆成两段'], too_fast: [null, '动作一闪而过'], obscured: [null, '动作被转场盖住'] };
export const problemOf = text => ['spatial', 'appearance', 'acting'].find(k => PROBLEM[k][0].test(text ?? '')) ?? null;
export const problemLabel = key => PROBLEM[key]?.[1] ?? key;

/**
 * 这部作品里已经发生过的返修：出了哪类问题、怎么处理的、后来审片怎样、有没有被采纳、多下了几张视频订单。
 * 镜头换版看决定记录里写下的原因，归不了类或没人写的也记，只是不算哪一类；剪辑看前一版核对出的问题在后一版里还在不在。
 * 只记事实。几处同时变了的时候，不说是哪一处起的作用。
 */
export function repairCases(project, boardOf, episodes = null) {
  const board = lazy(boardOf);
  const list = episodes ?? [...new Set(project.media.listSlots('shot/').map(s => parseSlot(s.slot)?.episode).filter(Number.isSafeInteger))].sort((a, b) => a - b);
  const cases = [];
  for (const episode of list) {
    const shots = board(episode);
    if (!shots) continue;
    const trail = decisionTrail(project, episode, shots, { limit: 500 });
    if (!trail) continue;
    const cuts = new Map(project.media.listSlots(`episode/E${String(episode).padStart(3, '0')}/`).flatMap(s => s.versions).map(v => [v.id, v]));
    const paid = project.media.listGenerations(`shot/E${String(episode).padStart(3, '0')}/`).filter(g => isVideo(g) && g.jobId && g.state !== 'released');
    for (const d of trail.items) {
      if (d.kind !== 'replaced' || !d.to) continue;
      const base = { episode, from: d.from.version, to: d.to.version, adopted: Boolean(d.confirmed), decision: d.id, at: d.at };
      if (d.use === 'video') {
        // 原因归不进已知的几类、或者没人写原因：照实记下这次换版，problem 留空，不拿它当哪一类的先例。
        cases.push({ ...base, problem: problemOf(d.why?.text), ...(d.why?.text && { reason: d.why.text }), shot: d.shot, shotId: d.shotId,
          handling: d.order ? 'retake' : 'local', result: d.after?.outcome ?? null, newVideoOrders: d.order ? 1 : 0 });
      } else if (d.output) {
        const before = cuts.get(d.from.mediaId), after = cuts.get(d.to.mediaId);
        if (!before || !after) continue;
        let was = [], now = [];
        try { was = cutProblems(project, episode, shots, before)[0]?.items ?? []; now = cutProblems(project, episode, shots, after)[0]?.items ?? []; } catch { continue; }
        const orders = new Set(paid.filter(g => g.created > before.created && g.created <= after.created).map(orderKey)).size;
        for (const p of was) {
          if (!PROBLEM[p.state]) continue;
          const still = now.some(n => n.requirement === p.requirement && n.shot === p.shot);
          cases.push({ ...base, problem: p.state, shot: p.shot, output: d.output, requirement: p.requirement, handling: 'recut', result: still ? 'fail' : 'pass',
            adopted: Boolean(d.confirmed) || after.state === 'accepted', newVideoOrders: orders });
        }
      }
    }
  }
  // 从早到晚排，同一时刻的按集、镜排，结果稳定。
  return cases.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0) || x.episode - y.episode || (x.shot ?? 0) - (y.shot ?? 0));
}

const HANDLING = { retake: '重拍', local: '本地修补或换用已有素材', recut: '改剪辑' };
const where = c => `第 ${c.episode} 集第 ${c.shot ?? '?'} 镜` + (c.output ? '' : `第 ${c.from} 版→第 ${c.to} 版`);

/**
 * 同一类问题在本作品里上次是怎么处理的。没有同类的先例时返回 null，不凑一句。
 * 只陈述发生过什么：几次、各用了什么办法、之后复核有没有过、有没有被采纳、有没有多下视频订单。不说是哪一处改动起的作用。
 */
export function precedentFor(cases, problem, { skip = () => false } = {}) {
  if (!problem) return null;
  const same = (cases ?? []).filter(c => c.problem === problem && !skip(c));
  if (!same.length) return null;
  const solved = same.filter(c => c.result === 'pass');
  const parts = Object.keys(HANDLING).flatMap(h => {
    const tried = same.filter(c => c.handling === h), ok = tried.filter(c => c.result === 'pass');
    if (!tried.length) return [];
    const free = ok.length && ok.every(c => !c.newVideoOrders) ? '，没有新增视频订单' : '';
    return [`${HANDLING[h]} ${tried.length} 次，之后复核通过 ${ok.length} 次（被采纳 ${ok.filter(c => c.adopted).length} 次）${free}`];
  });
  return { problem, label: problemLabel(problem), total: same.length, resolved: solved.length, adopted: solved.filter(c => c.adopted).length,
    text: `本作品里「${problemLabel(problem)}」这类问题处理过 ${same.length} 次：${parts.join('；')}。`,
    samples: same.slice(-4).map(c => ({ where: where(c), handling: c.handling, result: c.result, adopted: c.adopted, newVideoOrders: c.newVideoOrders, decision: c.decision })) };
}
