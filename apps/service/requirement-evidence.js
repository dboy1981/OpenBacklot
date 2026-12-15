// 要求与原片证据（只读）。把“必须看见的动作”对到审片记录里的具体版本和时间，
// 分清看见了过程、只看见结果、记录写明没有、还判断不了。不改任何交付状态，每次按当前版本现算，
// 所以换了素材或改了分镜，只有对应那一镜的结论会变。
import { shotSlot, episodeSlot } from '../../packages/project/index.js';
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

// 逐条判断，不截断。整集复盘和成片核对共用。
function judgeAll(project, episode, board) {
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
  const items = [], reqOf = new Map();
  let unlinked = 0;
  // 要处理的排前面：明确不符、只有结果、判断不了，最后才是已确认和还没开拍的。
  const order = { not_met: 0, result_only: 1, unknown: 2, confirmed: 3, no_footage: 4 };
  for (const req of reqs) {
    if (!req.shots.length) { unlinked++; continue; }
    const judged = req.shots.map(shot => { const { versions, stale } = evidenceOf(shot.id); return { shot, verdict: judgeRequirement(req, versions, { stale }) }; });
    // 对上好几镜时：有一镜确认就够；都没有，就报最需要处理的那一镜。
    const { shot, verdict } = judged.find(j => j.verdict.state === 'confirmed') ?? judged.sort((a, b) => order[a.verdict.state] - order[b.verdict.state])[0];
    count[verdict.state]++;
    const item = { requirement: req.text, source: req.source, shot: shot.seq, shotId: shot.id,
      ...(req.shots.length > 1 && { shots: req.shots.map(s => s.seq) }), ...verdict };
    reqOf.set(item, req);
    items.push(item);
  }
  items.sort((a, b) => order[a.state] - order[b.state] || a.shot - b.shot);
  // 只看成片实际用的那一版，这条要求成立不成立。那一版已经不在可用版本里时返回 null。
  const inVersion = (item, mediaId) => {
    const req = reqOf.get(item), only = req && evidenceOf(item.shotId).versions.filter(v => v.mediaId === mediaId);
    return only?.length ? judgeRequirement(req, only) : null;
  };
  return { count, unlinked, items, inVersion, needsSound: item => Boolean(reqOf.get(item)?.needsSound) };
}

/** 整集的要求核对。没有任何明确要求时返回 null，回执里就不出现这一段。 */
export function requirementReport(project, episode, board) {
  const all = judgeAll(project, episode, board);
  if (!all) return null;
  const { count, unlinked, items } = all;
  // 这些要求在已经合成的版本里还在不在：先看交付用的成片，再看比它新的预览。
  const cuts = cutsToCheck(project, episode).map(media => checkCut(items, media, all)).filter(Boolean);
  return { total: items.length, confirmed: count.confirmed, resultOnly: count.result_only, notMet: count.not_met,
    unknown: count.unknown, noFootage: count.no_footage, ...(unlinked && { unlinked }),
    items: items.slice(0, 12), ...(items.length > 12 && { more: items.length - 12 }), ...(cuts.length && { cuts }) };
}

// ── 成片核对：原片上的证据，有没有完整进到这一版剪辑里 ──────────────────────────

const EDGE = 0.05; // 入出点和审片时间都只精确到几十毫秒
const FLASH = 0.5; // 暂定：一段动作在成片里不到半秒算一闪而过
const piece = seg => Array.isArray(seg) ? { start: seg[0], end: seg[1] } : seg;

// 这一段剪辑用了原片的哪几秒，各自落在成片的什么位置。
export function windowsOf(entry) {
  const speed = entry.speed ?? 1;
  const kept = entry.keepSegments?.length ? entry.keepSegments : entry.sourceRanges;
  if (kept?.length) {
    let out = entry.start;
    return kept.map(piece).map(seg => { const w = { from: seg.start, to: seg.end, out, speed }; out += (seg.end - seg.start) / speed; return w; });
  }
  if (entry.sourceStart != null) return [{ from: entry.sourceStart, to: entry.sourceEnd, out: entry.start, speed }];
  // 早先合成的版本没有记原片入出点：只能按从头用起推算，推算不出的不下结论。
  return [{ from: 0, to: (entry.end - entry.start) * speed, out: entry.start, speed, assumed: true }];
}

/**
 * 把一条原片证据对到成片时间线上。timeline 是合成时记下的逐段记录
 * （成片起止秒、用的哪个版本、原片入出点、变速、转场）。
 * 结论：in_cut 完整在成片里；cut_off 被切掉一部分；split 被拆到不相连的两段；obscured 压在转场上；
 * too_fast 加速后一闪而过；other_take 成片用的是另一版；not_in_cut 这一段没进成片；
 * untimed 证据没有时间，对不上；unrecorded 这一版没有记下用了原片哪一段。
 */
export function mapEvidenceToCut(evidence, shotId, timeline = []) {
  const used = timeline.map((entry, index) => ({ entry, index })).filter(x => x.entry.take?.mediaId === evidence.mediaId);
  if (!used.length) {
    const other = timeline.find(e => e.id === shotId && e.take?.mediaId);
    return other ? { state: 'other_take', reason: other.take.kind === 'video' ? `成片这一镜用的是第 ${other.take.number} 版，证据在第 ${evidence.version} 版`
      : `成片这一镜用的是静态画面，没有用原片第 ${evidence.version} 版`,
      cutVersion: other.take.number, cutMediaId: other.take.mediaId }
      : { state: 'not_in_cut', reason: '这一镜没有进成片' };
  }
  const point = evidence.start == null;
  if (point && evidence.at == null) return { state: 'untimed', reason: '审片记录没有写时间，对不到成片的具体位置' };
  const from = point ? evidence.at : evidence.start, to = point ? evidence.at : evidence.end;
  const parts = [];
  for (const { entry, index } of used) for (const w of windowsOf(entry)) {
    const a = Math.max(from, w.from), b = Math.min(to, w.to);
    if (b < a - 1e-9) continue;
    parts.push({ entry, index, w, a, b, out: [round(w.out + (a - w.from) / w.speed), round(w.out + (b - w.from) / w.speed)] });
  }
  const whole = parts.find(p => p.a <= from + EDGE && p.b >= to - EDGE);
  if (whole) {
    const { entry, index, w, out } = whole;
    // 转场把前后两段叠在一起：这一段开头被自己的转入盖住，结尾被下一段的转入盖住。
    const head = entry.transitionIn?.duration ? [entry.start, entry.start + entry.transitionIn.duration] : null;
    const next = timeline[index + 1], tail = next?.transitionIn?.duration ? [next.start, next.start + next.transitionIn.duration] : null;
    const hit = [head, tail].find(t => t && out[0] < t[1] - EDGE && out[1] > t[0] + EDGE);
    // 一段有头有尾的动作，加速以后在成片里不到半秒，观众来不及看清。
    const flash = !hit && !point && w.speed > 1 && out[1] - out[0] < FLASH;
    return { state: hit ? 'obscured' : flash ? 'too_fast' : 'in_cut', outputSeconds: out, ...(w.speed !== 1 && { speed: w.speed }), ...(w.assumed && { assumed: true }),
      ...(point && { point: true }), ...(hit && { reason: `成片 ${round(hit[0])}–${round(hit[1])} 秒是转场，压在这段动作上`,
        fix: `第 ${entry.seq} 镜把转场缩短或挪开，让出这 ${round(out[1] - out[0])} 秒`, additionalVideoCalls: 0 }),
      ...(flash && { reason: `这一段 ${w.speed} 倍速，原片 ${round(to - from)} 秒的动作在成片里只剩 ${round(out[1] - out[0])} 秒`,
        fix: `第 ${entry.seq} 镜这段动作恢复原速，从别处收回时长`, additionalVideoCalls: 0 }) };
  }
  const windows = used.flatMap(x => windowsOf(x.entry));
  if (windows.some(w => w.assumed)) return { state: 'unrecorded', reason: '这一版合成时没有记下用了原片哪一段，重新出一版预览后才能核对' };
  if (point || !parts.length) return { state: 'not_in_cut', reason: `原片 ${point ? from : from + '–' + to} 秒没有进成片`,
    kept: windows.map(w => [round(w.from), round(w.to)]) };
  // 进了一部分：找出缺的那几秒，以及最小的改法。
  parts.sort((x, y) => x.a - y.a);
  const missing = [];
  let cursor = from;
  for (const p of parts) { if (p.a > cursor + EDGE) missing.push({ start: round(cursor), end: round(p.a) }); cursor = Math.max(cursor, p.b); }
  if (cursor < to - EDGE) missing.push({ start: round(cursor), end: round(to) });
  if (!missing.length) return { state: 'split', reason: '动作被拆进了不相连的两段，中间隔着别的画面', outputSeconds: parts.map(p => p.out) };
  const first = parts[0], last = parts.at(-1), seq = first.entry.seq;
  const tail = to - last.b > EDGE, lead = first.a - from > EDGE;
  const fix = [lead && `入点从原片 ${round(first.w.from)} 秒提前到 ${round(from)} 秒`, tail && `出点从原片 ${round(last.w.to)} 秒延到 ${round(to)} 秒`]
    .filter(Boolean).join('，');
  const extra = round(missing.reduce((n, m) => n + m.end - m.start, 0));
  return { state: 'cut_off', reason: `原片 ${from}–${to} 秒的动作，成片里缺了 ${missing.map(m => m.start + '–' + m.end).join('、')} 秒`, missing,
    outputSeconds: parts.map(p => p.out), ...(fix && { fix: `第 ${seq} 镜${fix}，多留 ${extra} 秒就能保住这个动作；要保持总时长，从别处收回 ${extra} 秒`, additionalVideoCalls: 0 }) };
}

// 整集按分镜顺序合成的版本才核对。只出几镜的试剪、分镜预演、按观感或口播另剪的版本，镜头本来就不全。
const checkable = v => Array.isArray(v?.inputs?.timeline) && v.inputs.timeline.length > 0 && ['preview', 'final'].includes(v.inputs.mode) &&
  !v.inputs.animatic && !v.inputs.viewerPlan && !v.inputs.oralCut;

// 要核对哪几版：已采纳的成片（没有就取最新一版成片），以及比它新的最新预览。
export function cutsToCheck(project, episode) {
  const pick = mode => {
    const slot = project.media.listSlot(episodeSlot(episode, mode));
    const withTimeline = slot.versions.filter(v => checkable(v) && v.state !== 'rejected');
    const chosen = withTimeline.find(v => v.id === slot.accepted) ?? withTimeline.at(-1);
    return chosen ? { ...chosen, mode, accepted: chosen.id === slot.accepted } : null;
  };
  const final = pick('final'), preview = pick('preview');
  return [final, preview && (!final || preview.created > final.created) ? preview : null].filter(Boolean);
}

/**
 * 核对一版已经合成的剪辑。只看源片上已经确认的要求；其余的归入 sourceUnverified，成片无从核对。
 * in_cut 只说明原片证据完整在这一版里，成片本身有没有人看过是另一回事。
 */
export function checkCut(items, media, { inVersion, needsSound } = {}) {
  if (!checkable(media)) return null;
  const timeline = media.inputs.timeline;
  const confirmed = items.filter(i => i.state === 'confirmed' && i.evidence);
  const where = e => ({ version: e.version, ...(e.start != null ? { start: e.start, end: e.end } : e.at != null ? { at: e.at } : {}) });
  const judged = confirmed.map(i => {
    let evidence = i.evidence, mapped = mapEvidenceToCut(evidence, i.shotId, timeline);
    if (mapped.state === 'other_take') {
      // 证据在另一版上：回头看成片实际用的那一版有没有同样的记录。
      const own = inVersion?.(i, mapped.cutMediaId);
      if (own?.state === 'confirmed' && own.evidence) { evidence = own.evidence; mapped = mapEvidenceToCut(evidence, i.shotId, timeline); }
      else mapped = { ...mapped, reason: `${mapped.reason}；成片用的那一版${own ? '：' + own.reason : '没有可用的审片记录'}`,
        fix: `第 ${i.shot} 镜换回第 ${evidence.version} 版，或先看成片用的第 ${mapped.cutVersion} 版有没有这个动作`, additionalVideoCalls: 0 };
    }
    const { cutMediaId, ...result } = mapped;
    // 原片的声音确认过，可成片这一段换成了配音或是静音：成片里要重新听。
    const entry = result.state === 'in_cut' && needsSound?.(i) ? timeline.find(e => e.take?.mediaId === evidence.mediaId) : null;
    const lost = entry && (entry.silent ? '成片这一段没有声音' : entry.voice && !media.inputs.voiceMix ? '成片这一段用配音换掉了原片的声音' : '');
    return { requirement: i.requirement, shot: i.shot, source: where(evidence), ...result,
      ...(lost && { state: 'sound_replaced', reason: `${lost}，原片里确认过的声音要在成片里重新听` }) };
  });
  const problems = judged.filter(j => j.state !== 'in_cut');
  return { output: media.mode ?? media.inputs?.mode, version: media.number, mediaId: media.id, accepted: Boolean(media.accepted),
    inCut: judged.length - problems.length, problems: problems.length, sourceUnverified: items.length - confirmed.length,
    ...(problems.length && { items: problems.slice(0, 8) }) };
}

/**
 * 有要求没有完整进成片时才返回，正常时不出现。
 * 给了 media 就只核对这一版（刚合成出来的）；不给就核对交付用的成片和比它新的预览。
 */
export function cutProblems(project, episode, board, media = null) {
  const targets = media ? [media] : cutsToCheck(project, episode);
  if (!targets.some(checkable)) return [];
  const all = judgeAll(project, episode, board);
  return all ? targets.map(m => checkCut(all.items, m, all)).filter(c => c?.problems) : [];
}
