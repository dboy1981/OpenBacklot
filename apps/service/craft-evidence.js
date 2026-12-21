import { selectCraftAdvice } from '../../packages/production/craft-knowledge.js';
import { clipTimes } from './edit-timeline.js';
import { visualSegments } from './edit-picture.js';

function choose(project, stage, mediaId, seams, cuts, intent, context = {}) {
  if (!seams.length && !cuts.length && !Object.values(context).some(Boolean)) return null;
  const pd = project.policy?.('planDefaults') ?? {};
  const advice = selectCraftAdvice({
    ...context, stage, seams, cuts, enabled: pd.craftAdvice !== false, paused: pd.craftPaused ?? [],
    intentTexts: [intent, project.manifest?.premise, ...(pd.redlines ?? []),
      ...(project.lineage?.listPromptAnchors?.() ?? []).map(a => a.promptQuote)]
  });
  return advice && { mediaId, primary: advice.primary, ...(advice.more && { more: advice.more }) };
}

// A time range is evidence about the original, never a verdict on the resulting cut.
function crossing(segments, lookup) {
  const cuts = [];
  let actionCut;
  for (const [i, seg] of segments.entries()) {
    if (!seg.id || !Number.isFinite(seg.end)) continue;
    const next = segments[i+1];
    const joined = next?.id === seg.id && Number.isFinite(next.start);
    if (joined && Math.abs(seg.end-next.start)<.002) continue;
    for (const row of lookup(seg.id) ?? []) {
      // Count a discontinuity only when both sides are inside one annotated action.
      const quote = row.text || row.evidence;
      if (joined && seg.seq!==next.seq && !next.transition && Number.isFinite(seg.at) &&
          seg.start < next.start && seg.end < next.end && row.start < Math.min(seg.end,next.start) &&
          row.end > Math.max(seg.end,next.start) && /递给|交接|接过|接住|转身|按下|拔出|开门|开锁|签字/u.test(quote)) {
        actionCut ??= {seq:next.seq, at:seg.at, quote:quote.slice(0,60), delta:Number((next.start-seg.end).toFixed(3))};
        continue;
      }
      if (row.start >= seg.start && row.start < seg.end && seg.end < row.end && (row.text || row.evidence))
        cuts.push({ start: row.start, end: row.end, text: row.text || row.evidence, seq: seg.seq, at: seg.at, out: seg.end });
    }
  }
  return {cuts,actionCut};
}

export function editAdvice(project, output, plan, item, index, intent) {
  const times = clipTimes(plan.clips);
  const segments = times.flatMap(t => visualSegments(plan.clips[t.clip-1],t).map(v =>
    ({ ...v.source, seq: t.clip, at: v.to, transition:t.transitionOverlapIn })));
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
  const {cuts,actionCut}=crossing(segments,id=>index.get(id));
  return choose(project,'edit',output.id,seams,cuts,intent,{actionCut});
}

export function reviewAdvice(project, media, shots, audioSeams, soundOnly, hasAudio = true) {
  const timeline = media.inputs?.timeline ?? [];
  const scene = new Map(shots.map(s=>[s.seq,s.scene]));
  const seams = media.inputs?.roomTone ? [] : audioSeams.filter(s=>scene.get(s.fromSeq) && scene.get(s.fromSeq)===scene.get(s.toSeq))
    .map(s=>({...s,sameSpace:true}));
  const segments = timeline.flatMap(r=>{
    const ranges = r.sourceRanges ?? r.keepSegments ?? [{start:r.sourceStart,end:r.sourceEnd}];
    return ranges.map((range,i)=>({ id:r.take?.mediaId, seq:r.seq, transition:r.transitionIn,
      at:i===ranges.length-1 ? r.end : undefined, ...range }));
  });
  const reviews = soundOnly ? [] : project.media.reviewsFor([...new Set(segments.map(s=>s.id).filter(Boolean))]);
  const byMedia = new Map(reviews.map(r=>[r.media,r.highlights]));
  const {cuts,actionCut}=crossing(segments,id=>byMedia.get(id));
  const board = new Map(shots.map(s=>[s.seq,s]));
  let sceneCut, stillCut;
  for (let i=1; i<timeline.length; i++) {
    const a=timeline[i-1], b=timeline[i], left=board.get(a.seq), right=board.get(b.seq);
    if (!left?.scene || !right?.scene || !Number.isFinite(b.start) || a.end!==b.start ||
        (a.id && left.id && a.id!==left.id) || (b.id && right.id && b.id!==right.id)) continue;
    const cue = /汽笛声?|铃声|敲门声|鸣笛声?|列车广播|报站声|海浪声|钟声/u.exec(right.sfx_cues ?? '');
    if (hasAudio && left.scene!==right.scene && cue && !a.audioTail && !b.audioLead && !b.transitionIn &&
        !left.dramatic_silence && !right.dramatic_silence && !/静音|无声|不响|没有|消失|泄底|提前/u.test(right.sfx_cues))
      sceneCut ??= {seq:b.seq,at:b.start,quote:cue[0]};
    if (!soundOnly && media.inputs.motionComic && left.scene===right.scene && a.take?.kind==='image' &&
        b.take?.kind==='image' && right.story_evidence?.trim() && /接过|递给|夺走|按下|拔出|交还/u.test(right.action) &&
        !/定格|停格|有声画卷/u.test(right.action))
      stillCut ??= {seq:b.seq,at:b.start,quote:right.action.slice(0,80)};
  }
  const captionPause = hasAudio && !soundOnly && timeline.find(r=>r.captionPause)?.captionPause;
  return choose(project,'review',media.id,seams,cuts,null,{actionCut,sceneCut,stillCut,captionPause});
}

// Persist only two output times, never the recognizer transcript. The subtitle
// renderer also accepts interpolated timings; those cannot establish a pause.
export function captionEvidence(row, start, duration) {
  if (row.timelineClip || row.keepSegments?.length || row.start || row.voiceOffset ||
      row.audioLead || row.audioTail || (row.speed ?? 1)!==1) return;
  for (const cue of row.alignedCues ?? []) {
    const words=cue.words;
    if (!cue.measuredWords || !words?.length || cue.start<0 || cue.end>duration ||
        words.map(w=>w.word).join('').trim()!==cue.text.trim() ||
        words.some((w,i)=>!(w.end>w.start && w.start>=cue.start && w.end<=cue.end) || (i && w.start<words[i-1].end))) continue;
    let prefix='';
    for (let i=1;i<words.length;i++) {
      prefix+=words[i-1].word;
      if (words[i].start-words[i-1].end<.6 || !/(?:凶手|密码|答案|真相|原来|内鬼)(?:就)?是[，、：…\s]*$/u.test(prefix) ||
          !/[\p{L}\p{N}]/u.test(words[i].word)) continue;
      return {captionPause:{seq:row.seq,at:Number((start+cue.start).toFixed(3)),answerAt:Number((start+words[i].start).toFixed(3))}};
    }
  }
}

export function retakeAdvice(project, media) {
  const {storyboardRevision,seq,shotId}=media.inputs ?? {};
  if (!storyboardRevision || !seq || !shotId || media.number<2 || project.policy?.('planDefaults')?.craftAdvice===false) return null;
  const versions=project.media.listSlot(media.slot).versions;
  const prior=versions.at(-2);
  if (versions.at(-1)?.id!==media.id || prior?.inputs?.storyboardRevision!==storyboardRevision ||
      prior.inputs.shotId!==shotId || prior.inputs.seq!==seq || prior.digest===media.digest) return null;
  // reviewsFor is chronological. A later pass or pending review retracts the old finding.
  const latest=new Map(project.media.reviewsFor([prior.id,media.id]).map(r=>[r.media,r]));
  const a=latest.get(prior.id), b=latest.get(media.id);
  if (a?.outcome!=='fail' || b?.outcome!=='fail') return null;
  const issue = c => {
    if (c?.conclusion!=='fail' || typeof c.evidence!=='string') return;
    const m=/^\s*(\d+(?:\.\d+)?)\s*(?:秒|s)[，,：:\s]*(.{5,})$/u.exec(c.evidence);
    if (m) return {at:Number(m[1]),quote:m[2].trim()};
  };
  for (const [key,check] of Object.entries(b.checks ?? {})) {
    const before=issue(a.checks?.[key]), now=issue(check);
    if (!before || before.quote!==now?.quote || before.quote.length<5) continue;
    const repeatedFailure={seq,at:now.at,quote:now.quote.slice(0,80),numbers:[prior.number,media.number],previousAt:before.at};
    return choose(project,'review',media.id,[],[],null,{repeatedFailure});
  }
  return null;
}
