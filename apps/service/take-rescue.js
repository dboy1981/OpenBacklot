import { actionGap, mentionsCompletedBeat } from './action-gap.js';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { activeSlotCandidates, parseSlot, ProjectError } from '../../packages/project/index.js';

// Internal capability. A JSON request cannot supply a commit hook or select a target slot.
export const previewCommit = Symbol('previewCommit');

const pending = new WeakMap();
export function renderOnce(project,key,work) {
  let jobs = pending.get(project);
  if (!jobs) pending.set(project, jobs = new Map());
  const current = jobs.get(key);
  if (current) return current.then(result=>({ ...result,duplicate:true }));
  const job = work().finally(()=>jobs.delete(key));
  jobs.set(key,job);
  return job;
}

// Local files can change independently of the project database. Stream the registered
// bytes once before editing, then check the file identity again at commit time.
export async function guardSource(project,m) {
  const file = project.media.mediaPath(m.id);
  const signature = () => {
    const s = fs.statSync(file);
    return [s.ino,s.size,s.mtimeMs,s.ctimeMs].join('/');
  };
  const before = signature();
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  const digest = hash.digest('hex');
  const verify = () => {
    if (digest !== m.digest || signature() !== before)
      throw new ProjectError('CONFLICT','素材文件已在项目外变更，请将修改版另存为新候选后再看片');
  };
  verify();
  return verify;
}

export function focusFor(shot) {
  const { story_evidence:mustSee, emotion, micro_acting:acting, end_state:end } = shot ?? {};
  return mustSee || emotion || acting || end ? { directorFocus:{mustSee, emotion, acting, end} } : {};
}

export function timedEvidence(items, duration, max = 6) {
  if (!Array.isArray(items) || items.length > max || !Number.isFinite(duration) || duration <= 0)
    throw new ProjectError('INVALID', '需有实测时长，时间段数量最多为 ' + max);
  return items.map(r => {
    if (!Number.isFinite(r?.start) || !Number.isFinite(r.end) || r.start < 0 || r.start >= r.end || r.end > duration ||
        typeof r.evidence !== 'string' || !r.evidence.trim() || r.evidence.length > 240)
      throw new ProjectError('INVALID', '每段须在视频实测时长内，提供起止秒数和 1–240 字的画面或声音证据');
    return { start:r.start, end:r.end, evidence:r.evidence.trim() };
  });
}

export function reviewFootage(m, input, report, base) {
  const s = parseSlot(m.slot);
  if (s?.scope !== 'shot' || s.use !== 'video') {
    if (input.highlights !== undefined) throw new ProjectError('INVALID', '可复用片段只用于镜头视频');
    return {};
  }
  const duration = report?.video?.duration ?? report?.duration;
  const highlights = input.highlights === undefined ? base?.highlights : timedEvidence(input.highlights, duration);
  return {
    ...(highlights?.length && { _highlights:highlights }),
    ...(duration > 0 && report?.video && { _footage:{ duration, hasAudio:Boolean(report.audio) } })
  };
}

function ranges(v) {
  // User marks take precedence. Review suggestions never become automatic trim marks.
  return v.usableRanges?.length ? v.usableRanges : (v.reviews.at(-1).highlights ?? []);
}

// Do not infer a cut from "the ending looks wrong". Every recorded failure
// must have a time outside the marked keep range, with no conflicting times.
function onlyEdgeDefects(review,start,end,duration) {
  const failures=Object.values(review.checks ?? {}).filter(c=>c?.conclusion==='fail');
  return failures.length>0 && failures.every(({evidence})=>{
    const times=[...String(evidence ?? '').matchAll(/(?:(最后|开头|前)\s*)?(\d+(?:\.\d+)?)\s*(?:[-–—~至到]\s*(\d+(?:\.\d+)?)\s*)?(?:秒|s\b)/giu)];
    return times.length && times.every(([,edge,a,b])=>{
      const from=edge==='最后' ? duration-Number(a) : Number(a);
      const to=edge==='最后' ? duration : Number(b ?? a);
      return from>=0 && to>=from && to<=duration &&
        ((start>0 && to<=start && edge!=='最后') || (end<duration && from>=end && (!edge || edge==='最后')));
    });
  });
}

// Search before truncating the general list. Stay in the current shot and
// use only measured, explicitly marked intervals from a different take.
export function findBeatSource(slot, current, gap) {
  if (!gap || !current?.current || current.state !== 'candidate' || current.submitted || slot.accepted ||
      slot.generations?.some(g=>['reserved','unknown','submitted'].includes(g.state))) return null;
  let best = null;
  for (const v of activeSlotCandidates(slot)) {
    if (v.current !== true || v.submitted || v.id === current.id || !v.digest || v.digest === current.digest) continue;
    const review = v.reviews?.at(-1);
    const duration = review?.footage?.duration;
    if (!Number.isFinite(duration) || !['fail','pass'].includes(review.outcome) ||
        review.findings?.some(f=>f.level === 'block') || review.checks?.action?.conclusion === 'fail') continue;
    const source = v.usableRanges?.length ? 'marked' : 'review';
    for (const r of ranges(v)) {
      if (!Number.isFinite(r.start) || !Number.isFinite(r.end) || r.start < 0 || r.end > duration ||
          r.end-r.start < .1 || !mentionsCompletedBeat(gap,r.evidence)) continue;
      const rank = (source === 'marked' ? 2 : 0) + Number(review.checks?.action?.conclusion === 'pass');
      if (!best || rank > best.rank || (rank === best.rank && v.number > best.number))
        best = { rank, mediaId:v.id, number:v.number, source, start:r.start, end:r.end, evidence:r.evidence };
    }
  }
  if (!best) return null;
  const { rank, ...match } = best;
  return match;
}

export function rescueFor(slot, shot, revision) {
  const failed = activeSlotCandidates(slot, v => v.current !== false && !v.submitted).reverse()
    .filter(v => v.reviews?.at(-1)?.outcome === 'fail');
  const reusable = failed.flatMap(v => ranges(v).filter(r => r.start >= 0 && r.end > r.start && r.evidence?.trim())
    .map(r => ({ mediaId:v.id, number:v.number, start:r.start, end:r.end, evidence:r.evidence.slice(0,120) }))).slice(0,6);
  const result = { reusable };
  if (slot.accepted || slot.generations?.some(g=>['reserved','unknown','submitted'].includes(g.state)) ||
      slot.versions.some(v => v.submitted && v.state === 'candidate') ||
      failed[0]?.inputs?.spliceProposal || shot.line?.trim() || shot.speaker) return result;
  // Time ranges alone cannot prove a missing action exists on another take.
  // Keep all marked ranges available for inspection without proposing a cut.
  if (actionGap(shot,failed[0]?.reviews?.at(-1))) return result;
  const usable = failed.slice(0,12).filter(v => {
    if (actionGap(shot,v.reviews.at(-1))) return false;
    const review = v.reviews.at(-1);
    return v.current === true && !v.inputs?.repairedFrom && review.footage?.duration > 0 &&
      !review.findings?.some(f => f.level === 'block') && ranges(v).length > 0;
  });
  // The latest failed take must participate. Never search for a cut outside marked footage.
  if (!usable.length || usable[0] !== failed[0]) return result;
  for (const a of usable) {
    const review = a.reviews.at(-1);
    const { duration, hasAudio } = review.footage;
    if (hasAudio && review.checks.sound?.conclusion !== 'pass') continue;
    const head = ranges(a).filter(r => r.start === 0 && r.end >= .2 && r.end <= duration-.2).sort((x,y) => y.end-x.end)[0];
    if (!head) continue;
    const tail = ranges(a).filter(r => r.end <= duration && r.end >= duration-.001 && r.start <= duration-.2 &&
      r.start >= head.end+.2).sort((x,y) => x.start-y.start)[0];
    const gap = (tail?.start ?? duration) - head.end;
    for (const b of usable) {
      if (a === b || (a !== usable[0] && b !== usable[0])) continue;
      const other = b.reviews.at(-1);
      if (!hasAudio && other.footage.hasAudio) continue;
      for (const mark of ranges(b)) {
        if (mark.start < 0 || mark.end > other.footage.duration || mark.end-mark.start < gap-1e-6) continue;
        if (!tail && mark.end < other.footage.duration-.001) continue;
        const endingStart = tail ? Math.min(Math.max(mark.start,head.end),mark.end-gap) : other.footage.duration-gap;
        if (endingStart < mark.start-1e-6 || endingStart < 0) continue;
        const spliceTakes = { endingMediaId:b.id, cutSeconds:head.end, endingStart,
          ...(tail && { returnSeconds:tail.start }), audioMode:hasAudio ? 'opening' : 'follow_video' };
        const evidence = [head,mark,...(tail ? [tail] : [])].map(r => r.evidence);
        const key = createHash('sha256').update(JSON.stringify([revision,a.id,a.digest,review.id,b.id,b.digest,other.id,spliceTakes,evidence])).digest('hex').slice(0,32);
        if (slot.versions.some(v => v.inputs?.spliceProposal === key)) continue;
        return { reusable, splicePreview:{ key, openingMediaId:a.id, spliceTakes, evidence } };
      }
    }
  }
  // Suggest only a short edge trim supported by a single continuous mark.
  // A cut is never dispatched here. The caller has to choose the proposal.
  const src=usable[0];
  const review=src.reviews.at(-1);
  const {duration,hasAudio}=review.footage;
  const marks=ranges(src);
  if (hasAudio !== false || marks.length !== 1 || slot.versions.at(-1)?.id !== src.id) return result;
  const {start,end,evidence}=marks[0];
  const removed=start+duration-end;
  if (![start,end,duration].every(Number.isFinite) || start<0 || end>duration || end-start<1 ||
      !evidence?.trim() || removed<.1 || removed>Math.min(1.5,duration/4) ||
      !onlyEdgeDefects(review,start,end,duration)) return result;
  const key=createHash('sha256').update(JSON.stringify(['trim',revision,src.id,src.digest,review.id,
    duration,start,end,evidence])).digest('hex').slice(0,32);
  if (slot.versions.some(v=>v.inputs?.trimProposal===key)) return result;
  return {...result,trimPreview:{key,mediaId:src.id,start,end,duration,evidence:evidence.slice(0,120)}};
}
