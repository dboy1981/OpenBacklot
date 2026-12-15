// 决定记录：每个位置“在用的版本”什么时候从哪一版换成了哪一版，当时记下的原因是什么。
// 全部从已有记录现算：版本、采纳和撤下、审片、订单、合成时间线。不另存，也不替人补写原因。
import { parseSlot } from '../../packages/project/index.js';
import { windowsOf, cutsToCheck } from './requirement-evidence.js';

const round = n => Math.round(n * 1000) / 1000;
// 只留一句能核对的话：去掉链接和采纳时系统附上的分镜对照记号，压成一行，截到一百来字。
export function quote(text, limit = 120) {
  const line = String(text ?? '').replace(/［对照分镜 [^］]*］/g, '').replace(/https?:\/\/\S+/g, '[链接]').replace(/\s+/g, ' ').trim();
  const chars = Array.from(line);
  return chars.length > limit ? chars.slice(0, limit).join('') + '…' : line;
}
const reviewText = r => quote(r?.note || (r?.reasons ?? []).join('；'));
// 事后的采纳是确认，不是换版的原因：采纳时写的话单独留着，不顶替当初为什么换。
const confirm = d => ({ by: d.actor, at: d.created, ...(quote(d.note) && { note: quote(d.note, 80) }) });
const ref = v => v ? { version: v.number, mediaId: v.id } : null;

/**
 * 一个位置的换版历史。
 * “在用的版本”：有采纳的就是采纳的那版；没有采纳时是最新一个还没被退回、也没被撤下过的版本。
 * 新版本到了但旧版仍被采纳着，在用的没变，不算换版。
 * 返回的每一项：replaced 换了一版；withdrawn 撤下后暂时没有可用的；declined 候选被退回，在用的没变。
 */
export function slotTrail({ versions = [], decisions = [], reviewsOf = () => [], orderOf = () => null }) {
  const byId = new Map(versions.map(v => [v.id, v]));
  const steps = [...versions.map(v => ({ at: v.created, order: 0, n: v.number, v })),
    ...decisions.filter(d => byId.has(d.media)).map(d => ({ at: d.created, order: 1, n: d.seq, d }))]
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0) || a.order - b.order || a.n - b.n);
  const seen = [], rejected = new Set(), everAccepted = new Set(), events = [];
  let accepted = null, current = null, lastUsed = null;
  const inUse = () => byId.get(accepted) ?? seen.filter(v => !rejected.has(v.id) && !everAccepted.has(v.id)).at(-1) ?? null;
  for (const step of steps) {
    const d = step.d;
    if (step.v) seen.push(step.v);
    else if (d.verdict === 'accepted') { accepted = d.media; everAccepted.add(d.media); rejected.delete(d.media); }
    else if (d.verdict === 'cleared') { if (accepted === d.media) accepted = null; }
    else if (d.verdict === 'rejected') { if (accepted === d.media) accepted = null; rejected.add(d.media); }
    else if (d.verdict === 'reopened') rejected.delete(d.media);
    const now = inUse();
    const trigger = d ? d.verdict : 'new_version';
    if (now?.id === current?.id) {
      // 在用的没变：记下谁确认了它；候选被退回时单独留一条，说明为什么没换。
      const open = events.at(-1);
      if (d?.verdict === 'accepted' && open?.to?.id === d.media && !open.confirmed) open.confirmed = confirm(d);
      if (d?.verdict === 'rejected' && current && d.media !== current.id)
        events.push({ kind: 'declined', at: d.created, from: byId.get(d.media), to: current, trigger, by: d.actor, decisions: [d] });
      continue;
    }
    if (current && now) events.push({ kind: 'replaced', at: step.at, from: current, to: now, trigger, by: d?.actor ?? now.actor ?? null, decisions: d ? [d] : [] });
    else if (current) { events.push({ kind: 'withdrawn', at: step.at, from: current, to: null, trigger, by: d?.actor ?? null, decisions: d ? [d] : [] }); lastUsed = current; }
    else if (lastUsed && lastUsed.id !== now.id) {
      // 先撤下、后换上：合成一条“前一版 → 当前版”，撤下时写的话仍是这次换版的原因。
      const open = events.at(-1);
      if (open?.kind === 'withdrawn' && open.from.id === lastUsed.id) Object.assign(open, { kind: 'replaced', to: now, withdrawnAt: open.at, at: step.at, decisions: [...open.decisions, ...(d ? [d] : [])] });
      else events.push({ kind: 'replaced', at: step.at, from: lastUsed, to: now, trigger, by: d?.actor ?? null, decisions: d ? [d] : [] });
    }
    current = now;
    if (now && d?.verdict === 'accepted') { const open = events.at(-1); if (open?.to?.id === now.id) open.confirmed = confirm(d); }
  }
  return events.map(e => ({ ...e, why: whyOf(e, reviewsOf, orderOf, byId) }));
}

// 原因只从记录里取，按可信程度：做决定时写下的话；新版订单指明的那次审片；前一版没通过的审片。都没有就是没记录。
function whyOf(e, reviewsOf, orderOf, byId) {
  const noted = e.decisions.filter(d => quote(d.note)).at(-1);
  if (noted) return { text: quote(noted.note), source: 'decision', by: noted.actor ?? null, ref: 'd' + noted.seq };
  const failedBefore = v => v && reviewsOf(v.id).filter(r => r.outcome === 'fail' && r.created <= e.at && reviewText(r)).at(-1);
  if (e.kind === 'declined') { const r = failedBefore(e.from); return r ? { text: reviewText(r), source: 'review', ref: r.id, aboutVersion: e.from.number } : null; }
  const repair = e.to && orderOf(e.to.generation)?.inputs?.repair;
  if (repair?.reviewId) {
    const r = reviewsOf(repair.mediaId).find(x => x.id === repair.reviewId);
    if (r && reviewText(r)) return { text: reviewText(r), source: 'order', ref: r.id, aboutVersion: byId.get(repair.mediaId)?.number ?? null };
  }
  const r = failedBefore(e.from);
  return r ? { text: reviewText(r), source: 'review', ref: r.id, aboutVersion: e.from.number } : null;
}

// ── 两版剪辑差在哪：只比合成时间线上记下的事实 ──────────────────────────────────

const span = e => windowsOf(e).map(w => `${round(w.from)}–${round(w.to)}`);
const recorded = e => e.sourceStart != null || e.keepSegments?.length || e.sourceRanges?.length;
/** 前后两版合成时间线的差别，最多四句。一句都说不出时返回空数组。 */
export function cutChanges(before = [], after = []) {
  const out = [];
  const order = t => t.map(e => e.seq).join('→');
  if (order(before) !== order(after)) out.push(`镜头顺序 ${order(before) || '无'} 改为 ${order(after) || '无'}`);
  const group = t => { const m = new Map(); for (const e of t) m.set(e.id, [...(m.get(e.id) ?? []), e]); return m; };
  const a = group(before), b = group(after);
  for (const [id, now] of b) {
    const was = a.get(id), seq = now[0].seq;
    if (!was) { out.push(`加入第 ${seq} 镜`); continue; }
    if (was[0].take?.mediaId !== now[0].take?.mediaId) out.push(`第 ${seq} 镜画面第 ${was[0].take?.number ?? '?'} 版换成第 ${now[0].take?.number ?? '?'} 版`);
    const v0 = was.find(e => e.voice)?.voice, v1 = now.find(e => e.voice)?.voice;
    if (v0 && !v1) out.push(`第 ${seq} 镜不再用配音`);
    else if (!v0 && v1) out.push(`第 ${seq} 镜加了配音`);
    else if (v0 && v1 && v0.mediaId !== v1.mediaId) out.push(`第 ${seq} 镜配音第 ${v0.number} 版换成第 ${v1.number} 版`);
    // 入出点只在两版都记了的时候比；旧版本没记，不拿推算的数字当差别。
    if (was[0].take?.mediaId === now[0].take?.mediaId && was.every(recorded) && now.every(recorded)) {
      const s0 = was.flatMap(span).join('、'), s1 = now.flatMap(span).join('、');
      if (s0 !== s1) out.push(`第 ${seq} 镜用的原片 ${s0} 秒改为 ${s1} 秒`);
    }
    const speed = t => [...new Set(t.map(e => e.speed ?? 1))].join('/');
    if (speed(was) !== speed(now)) out.push(`第 ${seq} 镜速度 ${speed(was)} 倍改为 ${speed(now)} 倍`);
  }
  for (const [id, was] of a) if (!b.has(id)) out.push(`去掉第 ${was[0].seq} 镜`);
  return out.length > 4 ? [...out.slice(0, 4), `另有 ${out.length - 4} 处`] : out;
}

const USE = { video: '画面', voice: '配音', image: '首帧', final: '成片', preview: '预览' };

/** 一集的决定记录，最近的在前。没有换过版时返回 null，回执里就不出现这一段。 */
export function decisionTrail(project, episode, board, { limit = 12 } = {}) {
  const pad = String(episode).padStart(3, '0');
  const seqOf = new Map((board?.shots ?? []).map(s => [s.id, s.seq]));
  const build = prefix => {
    const slots = project.media.listSlots(prefix), log = project.media.decisionLog(prefix);
    const orders = new Map(project.media.listGenerations(prefix).map(g => [g.id, g]));
    const reviews = new Map();
    for (const r of project.media.reviewsFor(slots.flatMap(s => s.versions.map(v => v.id)))) reviews.set(r.media, [...(reviews.get(r.media) ?? []), r]);
    return slots.flatMap(s => {
      const at = parseSlot(s.slot);
      if (!at || at.use === 'trial') return [];
      const reviewsOf = id => reviews.get(id) ?? [], orderOf = id => orders.get(id) ?? null;
      return slotTrail({ versions: s.versions, decisions: log.filter(d => d.slot === s.slot), reviewsOf, orderOf })
        .map(e => ({ ...e, slot: s.slot, place: at, reviewsOf, orderOf }));
    });
  };
  const shots = build(`shot/E${pad}/`), cuts = build(`episode/E${pad}/`);
  if (!shots.length && !cuts.length) return null;
  // 剪辑方案里逐镜写的备注，合成时留在了那一版的合成清单里。
  const renders = new Map(cuts.length ? project.media.listRenders(episode).map(r => [r.id, r]) : []);
  const cutNotes = v => (renders.get(v?.inputs?.render)?.manifest?.shots ?? []).filter(s => quote(s.note)).map(s => `第 ${s.seq} 镜：${quote(s.note, 60)}`);
  // 交付用的那一版里，这个版本排在成片的哪几秒：从成片时间码能回到这条决定。
  const cut = cutsToCheck(project, episode)[0] ?? null;
  const inCut = mediaId => {
    const hit = (cut?.inputs.timeline ?? []).filter(e => e.take?.mediaId === mediaId || e.voice?.mediaId === mediaId);
    return hit.length ? { output: cut.mode, version: cut.number, seconds: hit.map(e => [round(e.start), round(e.end)]) } : null;
  };
  const label = e => e.place.scope === 'shot' ? `第 ${seqOf.get(e.place.shotId) ?? '?'} 镜${USE[e.place.use] ?? e.place.use}` : USE[e.place.use] ?? e.place.use;
  const shape = e => {
    const order = e.to && e.orderOf(e.to.generation);
    const revision = e.to?.inputs?.storyboardRevision ?? order?.inputs?.storyboardRevision ?? null;
    const after = e.place.scope === 'shot' && e.to ? e.reviewsOf(e.to.id).filter(r => reviewText(r)).at(-1) : null;
    const where = e.place.scope === 'shot' ? { shot: seqOf.get(e.place.shotId) ?? null, shotId: e.place.shotId, use: e.place.use } : { output: e.place.use };
    const used = e.to && e.place.scope === 'shot' ? inCut(e.to.id) : null;
    // 同一位置来回换也各有各的编号：有决定的用决定的序号，没有的用新版本号。
    const mark = e.decisions.length ? 'd' + e.decisions.at(-1).seq : 'v' + (e.to?.number ?? 0);
    return { id: `${e.slot}#${e.from.number}>${e.to?.number ?? 0}@${mark}`, at: e.at, ...where, kind: e.kind, from: ref(e.from), to: ref(e.to), trigger: e.trigger,
      ...(e.by && { by: e.by }), ...(e.confirmed && { confirmed: e.confirmed }), why: e.why,
      ...(order && { order: order.id }), ...(revision && { storyboardRevision: revision }), ...(e.to?.inputs?.planId && { planId: e.to.inputs.planId }),
      ...(after && { after: { outcome: after.outcome, text: quote(after.note || after.reasons.join('；'), 80) } }), ...(used && { inCut: used }) };
  };
  const items = shots.map(shape);
  for (const e of cuts) {
    const item = shape(e);
    const changes = e.to ? cutChanges(e.from.inputs?.timeline, e.to.inputs?.timeline) : [];
    // 成片自己没写原因时，先看这一版剪辑方案里新写的备注，再看两版之间镜头上写过原因的决定。
    const before = new Set(cutNotes(e.from)), fresh = !item.why && e.to ? [...new Set(cutNotes(e.to))].filter(n => !before.has(n)) : [];
    const between = !item.why && !fresh.length && e.to ? shots.filter(s => s.why?.source === 'decision' && s.at > e.from.created && s.at <= e.to.created).at(-1) : null;
    // 只是重新导出、剪法没变、也没人写过原因：不算一次决定。
    if (e.kind === 'replaced' && !changes.length && !item.why && !fresh.length) continue;
    items.push({ ...item, ...(changes.length && { changes }),
      ...(fresh.length && { why: { text: quote(fresh.join('；')), source: 'cut_plan', ref: e.to.inputs.render } }),
      ...(between && { why: { text: between.why.text, source: 'related', by: between.why.by, ref: between.why.ref, about: label(between) } }) });
  }
  if (!items.length) return null;
  items.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));
  return { total: items.length, unrecorded: items.filter(i => !i.why).length, items: items.slice(0, limit), ...(items.length > limit && { more: items.length - limit }) };
}
