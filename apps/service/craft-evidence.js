import { selectCraftAdvice } from '../../packages/production/craft-knowledge.js';
import { clipTimes } from './edit-timeline.js';
import { visualSegments } from './edit-picture.js';

function choose(project, stage, mediaId, seams, cuts, intent) {
  if (!seams.length && !cuts.length) return null;
  const pd = project.policy?.('planDefaults') ?? {};
  const advice = selectCraftAdvice({
    stage, seams, cuts, enabled: pd.craftAdvice !== false, paused: pd.craftPaused ?? [],
    intentTexts: [intent, project.manifest?.premise, ...(pd.redlines ?? []),
      ...(project.lineage?.listPromptAnchors?.() ?? []).map(a => a.promptQuote)]
  });
  return advice && { mediaId, primary: advice.primary, ...(advice.more && { more: advice.more }) };
}

// A time range is evidence about the original, never a verdict on the resulting cut.
function crossing(segments, lookup) {
  const cuts = [];
  for (const [i, seg] of segments.entries()) {
    if (!seg.id || !Number.isFinite(seg.end)) continue;
    const next = segments[i+1];
    if (next?.id === seg.id && Math.abs(seg.end-next.start)<.002) continue;
    for (const row of lookup(seg.id) ?? []) {
      if (row.start >= seg.start && row.start < seg.end && seg.end < row.end && (row.text || row.evidence))
        cuts.push({ start: row.start, end: row.end, text: row.text || row.evidence, seq: seg.seq, at: seg.at, out: seg.end });
    }
  }
  return cuts;
}

export function editAdvice(project, output, plan, item, index, intent) {
  const times = clipTimes(plan.clips);
  const segments = times.flatMap(t => visualSegments(plan.clips[t.clip-1],t).map(v =>
    ({ ...v.source, seq: t.clip, at: v.to })));
  const seams = [];
  for (const [i,t] of times.entries()) {
    if (!i || plan.clips[i].id !== plan.clips[i-1].id || t.transitionOverlapIn) continue;
    const gap = item.intervals.find(x => x.kind === 'silence' && x.from <= t.from && x.to >= t.from);
    if (!gap) continue;
    // The same file can contain multiple locations. Require matching explicit scene annotations.
    const scene = pos => index.get(plan.clips[i].id)?.find(r=>r.start<=pos && pos<r.end)?.tags?.find(t=>/^场景[：:].+/u.test(t));
    const before = scene(plan.clips[i-1].end-.001);
    if (before && before === scene(plan.clips[i].start))
      seams.push({ sameSpace:true, at:t.from, fromSeq:i, toSeq:i+1, reason:'导出音轨静音 '+gap.from+'–'+gap.to+' 秒' });
  }
  return choose(project,'edit',output.id,seams,crossing(segments,id=>index.get(id)),intent);
}

export function reviewAdvice(project, media, shots, audioSeams, soundOnly) {
  const timeline = media.inputs?.timeline ?? [];
  const scene = new Map(shots.map(s=>[s.seq,s.scene]));
  const seams = media.inputs?.roomTone ? [] : audioSeams.filter(s=>scene.get(s.fromSeq) && scene.get(s.fromSeq)===scene.get(s.toSeq))
    .map(s=>({...s,sameSpace:true}));
  const segments = timeline.map(r=>{
    const ranges = r.sourceRanges ?? r.keepSegments ?? [{start:r.sourceStart,end:r.sourceEnd}];
    return { id:r.take?.mediaId, seq:r.seq, at:r.end, ...ranges.at(-1) };
  });
  const reviews = soundOnly ? [] : project.media.reviewsFor([...new Set(segments.map(s=>s.id).filter(Boolean))]);
  const byMedia = new Map(reviews.map(r=>[r.media,r.highlights]));
  return choose(project,'review',media.id,seams,crossing(segments,id=>byMedia.get(id)));
}
