import { msg } from './i18n.js';
// All clip edges and splits are stored in source seconds. The playhead runs in output seconds.
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export const round = n => Number(n.toFixed(3));
export const clipLength = c => (c.out - c.in) / (c.speed || 1);
export const sourceTime = (row, t) => round(clamp(row.clip.in + (t - row.start) * (row.clip.speed || 1), row.clip.in, row.clip.out));

export function buildEpisodeEdit({ sources, cutPlan, episode, storyboardRevision }) {
  const cp = structuredClone(cutPlan || {});
  const byId = new Map(sources.map(s => [s.id, s]));
  const ordered = cp.timeline ? cp.shots.filter(c => byId.has(c.shotId)) : [];
  const included = new Set(ordered.map(c => c.shotId));
  for (const s of sources) {
    if (included.has(s.id)) continue;
    const c = !cp.timeline && cp.shots?.find(k => k.shotId ? k.shotId === s.id : k.seq === s.seq);
    ordered.push({ ...(c || {}), shotId: s.id });
  }
  const shots = ordered.flatMap(c => {
    const s = byId.get(c.shotId), max = Math.max(0.2, s.duration);
    const spans = c.keepSegments?.length ? c.keepSegments : c.in != null || c.out != null
      ? [{ start: c.in || 0, end: c.out ?? max }]
      : s.usableRanges?.length ? s.usableRanges : [{ start: 0, end: s.limit || max }];
    return spans.map((span, i) => {
      const start = round(clamp(span.start, 0, max - 0.2));
      const end = round(clamp(span.end, start + 0.2, max));
      const clip = { ...c, seq: s.seq, in: start, out: end, speed: c.speed || 1,
        audioLead: i ? 0 : c.audioLead ?? s.audioLead ?? 0,
        audioTail: i < spans.length - 1 ? 0 : c.audioTail ?? s.audioTail ?? 0 };
      if (i) delete clip.transitionIn;
      delete clip.keepSegments;
      if (spans.length > 1) clip.sfxCues = (c.sfxCues || []).filter(x => x.offset >= start && x.offset < end).map(x => ({ ...x, offset: round(x.offset - start) }));
      return clip;
    });
  });
  delete cp.summary;
  delete cp.updatedAt;
  return { colorMatch: false, alignSubtitles: false, audioCrossfadeMs: 20, ...cp, episode, storyboardRevision,
    timeline: true, generatedBy: 'user', autoTrim: false, shots };
}

export function layoutEpisode(plan) {
  let end = 0;
  return plan.shots.map((clip, i) => {
    const duration = clipLength(clip);
    const max = i ? Math.min(duration, clipLength(plan.shots[i - 1])) * 0.4 : 0;
    const overlap = clip.transitionIn && max >= 0.15 ? round(Math.min(max, clip.transitionIn.duration, 1)) : 0;
    const start = round(end - overlap);
    end = round(start + duration);
    return { clip, start, end, overlap, duration: round(duration) };
  });
}

export function timelinePayload(plan) {
  const copy = structuredClone(plan);
  layoutEpisode(copy).forEach(({ clip, overlap }) => {
    if (overlap) clip.transitionIn.duration = overlap;
    else delete clip.transitionIn;
  });
  return copy;
}

export function splitClip(plan, index, playhead) {
  const row = layoutEpisode(plan)[index];
  const c = row.clip;
  const at = sourceTime(row, playhead);
  if (at - c.in < 0.1999 || c.out - at < 0.1999) throw new Error(msg('请把播放头移到片段内，分割后两侧各需保留至少 0.2 秒素材'));
  const right = structuredClone(c);
  const seconds = (at - c.in) / (c.speed || 1);
  right.in = at;
  right.audioLead = 0;
  delete right.transitionIn;
  c.out = at;
  c.audioTail = 0;
  if (c.sfxCues) {
    right.sfxCues = c.sfxCues.filter(x => x.offset >= seconds).map(x => ({ ...x, offset: round(x.offset - seconds) }));
    c.sfxCues = c.sfxCues.filter(x => x.offset < seconds);
  }
  plan.shots.splice(index + 1, 0, right);
  return index + 1;
}

export function trimClip(clip, edge, value, duration) {
  if (edge === 'in') clip.in = round(clamp(value, 0, clip.out - 0.2));
  else clip.out = round(clamp(value, clip.in + 0.2, Math.max(0.2, duration)));
}

export function moveClip(plan, from, to) {
  const index = clamp(to, 0, plan.shots.length - 1);
  plan.shots.splice(index, 0, plan.shots.splice(from, 1)[0]);
  return index;
}
