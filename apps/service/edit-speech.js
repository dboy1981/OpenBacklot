// All input positions (including script line numbers) refer to the same revision.
import { ProjectError } from '../../packages/project/index.js';
import { clipTimes, patchPlan } from './edit-timeline.js';
import { replaceLineText } from './edit-script.js';

const ms = n => Math.round(n * 1000) / 1000;
const need = (ok, message) => { if (!ok) throw new ProjectError('INVALID', message); };

function kept(start, end, cuts) {
  const out = [];
  for (const cut of cuts) {
    if (cut.start >= end) break;
    if (cut.end <= start) continue;
    if (start < cut.start) out.push({ start, end: cut.start });
    start = Math.max(start, cut.end);
  }
  if (start < end) out.push({ start, end });
  return out;
}

// Retain the original animation clock. A cut through the middle must skip
// those frames, not restart the animation or truncate the last highlight.
export function motionSpans(overlay, cuts) {
  const spans = overlay.sourceRanges ?? [{ start: 0, end: ms(overlay.end - overlay.start) }];
  let cursor = overlay.start;
  return spans.flatMap(span => {
    const from = cursor;
    cursor = ms(from + span.end - span.start);
    return kept(from, cursor, cuts).map(r => ({
      start: ms(span.start + r.start - from), end: ms(span.start + r.end - from)
    }));
  });
}

export function planSpeechEdit(state, spec, originalCues, validate) {
  const { cuts: input = [], edits = [], apply = false } = spec;
  need(typeof apply === 'boolean' && Array.isArray(input) && input.length <= 100 &&
    Array.isArray(edits) && edits.length <= 120 && (input.length || edits.length),
    '请提供最多 100 处 cuts 或 120 条 edits，apply 须为布尔值');
  const { plan: base, assets } = state;
  const duration = clipTimes(base.clips).at(-1)?.to ?? 0;
  const cuts = input.map(c => {
    need(Number.isFinite(c?.start) && Number.isFinite(c.end) && c.start >= 0 &&
      c.end <= duration && ms(c.end) > ms(c.start), '请按修改前的时间线指定有效删除区间');
    return { start: ms(c.start), end: ms(c.end) };
  }).sort((a, b) => a.start - b.start);
  for (let i = cuts.length - 1; i > 0; i--) {
    need(cuts[i].start >= cuts[i - 1].end, '删除区间不可重叠');
    if (cuts[i].start === cuts[i - 1].end) cuts.splice(i - 1, 2, { start: cuts[i - 1].start, end: cuts[i].end });
  }
  const shift = t => ms(t - cuts.reduce((n, c) => n + Math.max(0, Math.min(t, c.end) - c.start), 0));
  need(shift(duration) > 0, '不能剪掉整条时间线');
  const retime = rows => rows.map(r => ({ ...r, start: shift(r.start), end: shift(r.end) })).filter(r => r.end > r.start);
  need(!base.narration || (!cuts.length && base.narration.subtitleId !== base.subtitle),
    '此操作只剪原声，不会重录独立旁白，请用 narration 处理关联文稿');
  if (cuts.length) {
    need(!base.clips.some(c => c.speedCurve || c.transitionIn || c.visualOverrides), '变速曲线、转场和换画请单独核对切点');
    need(!base.layers?.some(l => assets.find(a => a.id === l.assetId)?.kind === 'video' &&
      cuts.some(c => c.start < l.end && c.end > l.start)), '切点涉及独立视频叠层，请先核对画中画的源片时间');
  }
  const lines = [...originalCues].sort((a,b) => a.start - b.start || a.end - b.end);
  const changed = new Set();
  for (const edit of edits) {
    const { line, text, start, end } = edit ?? {};
    need(Number.isInteger(line) && line >= 1 && line <= lines.length, '字幕行号无效');
    need(text !== undefined || start !== undefined || end !== undefined, '每条字幕修改须至少提供 text、start 或 end 之一');
    need(!changed.has(line), '请勿重复修改同一句');
    const cue = lines[line - 1];
    const cleanText = text !== undefined ? replaceLineText(lines, line, text).text : cue.text;
    const nextStart = start !== undefined ? ms(Number(start)) : cue.start;
    const nextEnd = end !== undefined ? ms(Number(end)) : cue.end;
    need(Number.isFinite(nextStart) && Number.isFinite(nextEnd) && nextStart >= 0 && nextEnd > nextStart && nextEnd <= duration + 0.05,
      '字幕起止时间须在修改前片长内且结束晚于开始');
    need(shift(nextEnd) > shift(nextStart), '已整句删除的字幕不能再改写或保留无效时间');
    lines[line - 1] = { ...cue, start: nextStart, end: nextEnd, text: cleanText };
    changed.add(line);
  }
  const review = lines.flatMap((q,i) => !changed.has(i+1) && shift(q.end) > shift(q.start) &&
    cuts.some(c => c.start < q.end && c.end > q.start) ? [i+1] : []);
  const cues = retime(lines).sort((a, b) => a.start - b.start || a.end - b.end);
  const plan = cuts.length ? patchPlan(base, [...cuts].reverse().map(c => ({ op: 'cut', ...c })), validate, assets) : structuredClone(base);
  if (cuts.length) {
    if (base.motionOverlays) plan.motionOverlays = base.motionOverlays.flatMap(o => {
      const next = retime([o])[0];
      if (!next) return [];
      if (cuts.some(c => c.start < o.end && c.end > o.start)) next.sourceRanges = motionSpans(o, cuts);
      return [next];
    });
    for (const k of ['callouts', 'layers']) if (base[k]) plan[k] = retime(base[k]);
    if (base.sfxCues) plan.sfxCues = base.sfxCues.filter(q => !cuts.some(c => q.at >= c.start && q.at < c.end))
      .map(q => ({ ...q, at: shift(q.at) }));
  }
  const nextDuration = clipTimes(plan.clips).at(-1)?.to ?? 0;
  need(Math.abs(nextDuration - shift(duration)) <= .003, '剪辑后的片长与预期不符，请核对切点');
  const speechEdit = { applied: apply, cuts, removed: ms(duration - nextDuration), duration: nextDuration,
    joins: cuts.map(c => shift(c.start)), editedLines: [...changed], reviewLines: review, cues,
    overlays: (plan.motionOverlays ?? []).map(({ id, start, end }) => ({ id, start, end })) };
  return { plan, speechEdit };
}
