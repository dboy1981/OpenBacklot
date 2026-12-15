// 要求与原片证据（只读）。把“必须看见的动作”对到审片记录里的具体版本和时间，
// 分清看见了过程、只看见结果、记录写明没有、还判断不了。不改任何交付状态，每次按当前版本现算，
// 所以换了素材或改了分镜，只有对应那一镜的结论会变。
import { shotSlot } from '../../packages/project/index.js';
import { compileRequirement, matchFootage } from '../../packages/production/footage-query.js';
import { requiredChange, changeVerb } from '../../packages/production/shot-tier-compiler.js';
import { createPortraitAssetCache, extractTailState, versionMatchesShot } from './shot-refs.js';
import { timedClauses } from './footage-search.js';

const round = n => Math.round(n * 1000) / 1000;
// 关键动作必须出现。“手指离开车票”还要求是手在离开，免得把“林晚离开站台”算进来。
const mustWords = verb => verb === '离开' ? ['离开', '手'] : verb ? [verb] : [];
// link 用来把原话对到镜头：动作和句中认得的人、物、地点都要在分镜里。
// query 用来对审片记录：同一镜的原片里只认关键动作，审片的人不会把地点再写一遍。
const queries = (text, verb) => ({ link: compileRequirement(text, mustWords(verb), true),
  query: verb ? compileRequirement(text, mustWords(verb), false) : compileRequirement(text, [], true) });
const shotText = shot => [shot.action, shot.video_prompt, shot.end_state, shot.line].filter(Boolean).join('。');

/**
 * 明确的要求有两个来源：用户开局原话的逐字锚点，和已采纳分镜里写明必须拍出过程的动作。
 * 原话对不上任何镜头时只作提示（unlinked），不参与判断。片长这类要求不在这里核对。
 * 一句原话可能对上好几镜（“雨夜的站台”），仍是一条要求：有一镜拍到就算有证据。
 */
export function collectRequirements(board, anchors = []) {
  const shots = board?.shots ?? [], items = [];
  for (const a of anchors) {
    if (/^成片时长/u.test(a.observable ?? '')) continue;
    const verb = changeVerb(a.promptQuote), { link, query } = queries(a.promptQuote, verb);
    const linked = shots.filter(shot => { const m = matchFootage(shotText(shot), link); return m && !m.ruledOut && m.level <= 1; });
    const base = { id: a.id, source: 'kickoff', text: a.promptQuote, kind: verb ? 'process' : 'result', verb,
      needsSound: (a.requiredModalities ?? []).includes('audio'), query };
    items.push({ ...base, shots: linked.map(shot => ({ id: shot.id, seq: shot.seq })) });
  }
  for (const shot of shots) {
    for (const [i, beat] of (requiredChange(shot)?.beats ?? []).entries()) {
      const verb = changeVerb(beat);
      // 原话已经要求了同一镜的同一个动作，就不再列一遍分镜的。
      if (items.some(x => x.verb === verb && x.shots.some(s => s.id === shot.id))) continue;
      items.push({ id: `sb:${shot.id}:${i + 1}`, source: 'storyboard', text: beat, kind: 'process', verb, needsSound: false,
        query: queries(beat, verb).query, shots: [{ id: shot.id, seq: shot.seq }] });
    }
  }
  return items;
}

const where = hit => hit.start != null ? { start: hit.start, end: hit.end } : hit.at != null ? { at: hit.at } : {};
const cite = (v, hit) => ({ version: v.version, mediaId: v.mediaId, ...where(hit), source: hit.source,
  ...(hit.via && { via: hit.via }), text: Array.from(hit.text).slice(0, 80).join('') });
const windowOf = hit => hit.start != null ? `${hit.start}–${hit.end} 秒` : hit.at != null ? `${Math.max(0, round(hit.at - 1))}–${round(hit.at + 1.5)} 秒` : '全片';

/**
 * 判断一条要求。versions 是这一镜当前有效的版本（已采纳的在前），每个带整理好的证据：
 *   { mediaId, version, status, reviewed, failed, action, sound, items:[{ role, source, text, start?, end?, at? }] }
 * role：process 是看着动作写下的记录，static 是某一刻的画面状态，label 是没有审片结论的标注。
 */
export function judgeRequirement(req, versions = [], { stale = false } = {}) {
  if (!versions.length) return stale
    ? { state: 'unknown', reason: '现有原片对应的是旧分镜，原来的证据不再适用', next: '按现在的分镜重新核对或生成这一镜' }
    : { state: 'no_footage', reason: '这一镜还没有原片' };
  const read = v => {
    const out = { v, process: [], related: [], statics: [], labels: [], denied: null };
    for (const item of v.items) {
      const m = matchFootage(item.text, req.query);
      if (!m) continue;
      if (m.ruledOut) { if (item.role !== 'label') out.denied ??= { ...item, negated: m.ruledOut }; continue; }
      const hit = { ...item, ...(m.via && { via: m.via }) };
      if (item.role === 'label' || v.failed) out.labels.push(hit);
      else if (m.level > 1) out.related.push(hit);
      else (item.role === 'process' ? out.process : out.statics).push(hit);
    }
    // 有起止秒的排前面：能直接回到原片。
    out.process.sort((a, b) => Number(a.start == null) - Number(b.start == null) || Number(a.at == null) - Number(b.at == null));
    return out;
  };
  const sure = r => {
    if (!r.v.reviewed || r.v.failed) return null;
    if (req.kind === 'result') return r.process[0] ?? r.statics[0] ?? null;
    // 过程要么落在审片标出的时间段里，要么动作一项核对通过。
    return r.process.find(h => h.start != null && h.source !== 'marked') ?? (r.v.action === 'pass' ? r.process[0] : null) ?? null;
  };
  const all = versions.map(read);
  const current = versions[0].status === 'accepted' ? all.slice(0, 1) : all;
  const elsewhere = () => {
    for (const r of all) { if (current.includes(r)) continue; const hit = sure(r); if (hit) return { candidate: cite(r.v, hit) }; }
    return {};
  };
  for (const r of current) {
    const hit = sure(r);
    if (!hit) continue;
    if (req.needsSound && r.v.sound !== 'pass')
      return { state: 'unknown', reason: '画面有记录，声音一项还没核对', evidence: cite(r.v, hit), next: `听第 ${r.v.version} 版 ${windowOf(hit)}，确认声音` };
    return { state: 'confirmed', evidence: cite(r.v, hit) };
  }
  const denied = current.find(r => r.denied);
  if (denied) return { state: 'not_met', reason: `审片记录写明“${denied.denied.negated}”`, evidence: cite(denied.v, denied.denied), ...elsewhere(),
    next: '先看同镜其他版本有没有这个动作，没有再考虑试剪或补拍' };
  if (req.kind === 'process') {
    // 动作看过了（有结论、有动作记录），却只在某一刻的画面里对得上：拍到的是结果。
    const result = current.find(r => r.statics.length && r.v.reviewed && !r.v.failed && ['pass', 'fail'].includes(r.v.action) &&
      r.v.items.some(i => i.role === 'process'));
    if (result) return { state: 'result_only', reason: '记录里只有动作完成后的画面，没有看到过程', evidence: cite(result.v, result.statics[0]), ...elsewhere(),
      next: `看第 ${result.v.version} 版确认有没有拍到过程；确实没有，再考虑换版本、试剪或补拍` };
  }
  const lead = current.flatMap(r => [...r.process, ...r.related, ...r.labels].map(hit => ({ r, hit })))[0];
  if (lead) {
    const { r, hit } = lead;
    const why = r.v.failed ? '这一版审片没通过，只有标出的片段可以参考'
      : !r.v.reviewed || hit.role === 'label' ? '只有标注，还没有审片结论'
      : hit.via?.some(x => x.how === 'related') ? `记录写的是相近的动作“${hit.via.find(x => x.how === 'related').matched}”`
      : '动作一项还没核对';
    return { state: 'unknown', reason: why, candidate: cite(r.v, hit), next: `看第 ${r.v.version} 版 ${windowOf(hit)}，确认动作从开始到完成都在` };
  }
  const unseen = current.find(r => !r.v.reviewed);
  if (unseen) return { state: 'unknown', reason: '原片还没有看过', ...elsewhere(), next: `先审第 ${unseen.v.version} 版，不要直接重拍` };
  return { state: 'unknown', reason: '审片记录里没有提到这个动作', ...elsewhere(), next: `看第 ${current[0].v.version} 版确认，并把看到的动作记进审片` };
}

/** 把一个版本的审片记录和看片观察整理成证据。 */
function versionEvidence(project, v, review, accepted) {
  const visual = project.lineage?.shotObservation?.(v);
  const length = Number(review?.footage?.duration ?? v.duration) || 0;
  const failed = review?.outcome === 'fail' || (!review && ['fail', 'persists', 'neighboring_regression'].includes(visual?.verdict));
  const items = [];
  const add = (role, source, text, range, at) => {
    if (typeof text !== 'string' || !text.trim()) return;
    items.push({ role, source, text: text.trim(), ...(range && { start: round(range.start), end: round(range.end) }), ...(at != null && !range && { at }) });
  };
  for (const r of v.usableRanges ?? []) add(review ? 'process' : 'label', 'marked', r.evidence, r);
  for (const r of review?.highlights ?? []) add('process', 'review', r.evidence, r);
  if (!review) {
    for (const r of visual?.highlights ?? []) add('label', 'observation', r.evidence, r);
    add('label', 'observation', visual?.observedAction);
    add('static', 'observation', visual?.tailState);
  } else {
    const recorded = /(?:^|\n)实见动作[：:]([^\n]*?)(?=；(?:实听台词|实际镜尾)[：:]|\n|$)/u.exec(review.note ?? '')?.[1];
    add('process', 'action', review.observedAction || recorded);
    add('static', 'tail', extractTailState([review]));
    for (const [dim, check] of Object.entries(review.checks ?? {})) {
      if (dim === 'sound' || dim.startsWith('_') || typeof check?.evidence !== 'string') continue;
      // 动作一项即使判了不通过，写下的“没有做到”也是证据；其余各项只采用通过的。
      if (check.conclusion !== 'pass' && !(dim === 'action' && check.conclusion === 'fail')) continue;
      for (const c of timedClauses(check.evidence, length))
        add(dim === 'action' ? 'process' : 'static', 'checks', c.text, c.start != null ? c : null, c.at);
    }
  }
  return { mediaId: v.id, version: v.number, status: accepted ? 'accepted' : 'candidate', reviewed: !!review, failed,
    action: review?.checks?.action?.conclusion ?? null, sound: review?.checks?.sound?.conclusion ?? null, items };
}

/** 整集的要求核对。没有任何明确要求时返回 null，回执里就不出现这一段。 */
export function requirementReport(project, episode, board) {
  const reqs = collectRequirements(board, project.lineage?.listPromptAnchors?.() ?? []);
  if (!reqs.length) return null;
  const portraits = createPortraitAssetCache(project);
  const byShot = new Map();
  const evidenceOf = shotId => {
    if (byShot.has(shotId)) return byShot.get(shotId);
    const shot = board.shots.find(s => s.id === shotId), slot = project.media.listSlot(shotSlot(episode, shotId, 'video'));
    const live = slot.versions.filter(v => v.id === slot.accepted || v.state === 'candidate');
    const fit = live.filter(v => versionMatchesShot(project, shot, v, portraits) === true)
      .sort((a, b) => Number(b.id === slot.accepted) - Number(a.id === slot.accepted) || b.number - a.number);
    const latest = new Map(project.media.reviewsFor(fit.map(v => v.id)).map(r => [r.media, r]));
    const out = { versions: fit.map(v => versionEvidence(project, v, latest.get(v.id), v.id === slot.accepted)), stale: live.length > 0 && !fit.length };
    byShot.set(shotId, out);
    return out;
  };
  const count = { confirmed: 0, result_only: 0, not_met: 0, unknown: 0, no_footage: 0 };
  const items = [];
  let unlinked = 0;
  // 要处理的排前面：明确不符、只有结果、判断不了，最后才是已确认和还没开拍的。
  const order = { not_met: 0, result_only: 1, unknown: 2, confirmed: 3, no_footage: 4 };
  for (const req of reqs) {
    if (!req.shots.length) { unlinked++; continue; }
    const judged = req.shots.map(shot => { const { versions, stale } = evidenceOf(shot.id); return { shot, verdict: judgeRequirement(req, versions, { stale }) }; });
    // 对上好几镜时：有一镜确认就够；都没有，就报最需要处理的那一镜。
    const { shot, verdict } = judged.find(j => j.verdict.state === 'confirmed') ?? judged.sort((a, b) => order[a.verdict.state] - order[b.verdict.state])[0];
    count[verdict.state]++;
    items.push({ requirement: req.text, source: req.source, shot: shot.seq, shotId: shot.id,
      ...(req.shots.length > 1 && { shots: req.shots.map(s => s.seq) }), ...verdict });
  }
  items.sort((a, b) => order[a.state] - order[b.state] || a.shot - b.shot);
  return { total: items.length, confirmed: count.confirmed, resultOnly: count.result_only, notMet: count.not_met,
    unknown: count.unknown, noFootage: count.no_footage, ...(unlinked && { unlinked }),
    items: items.slice(0, 12), ...(items.length > 12 && { more: items.length - 12 }) };
}
