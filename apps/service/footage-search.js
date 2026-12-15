// Search recorded visual evidence only. Storyboard prose is never proof of footage.
import { shotSlot } from '../../packages/project/index.js';
import { createPortraitAssetCache, extractTailState, versionMatchesShot } from './shot-refs.js';

const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase();
export function searchFootage(project, episode, board, query) {
  const terms = [...new Set(normalize(query).trim().split(/\s+/u))];
  const portraits = createPortraitAssetCache(project);
  const hits = [];
  for (const shot of board.shots) {
    const slot = project.media.listSlot(shotSlot(episode,shot.id,'video'));
    const versions = slot.versions.filter(v => (v.id === slot.accepted || v.state === 'candidate') &&
      versionMatchesShot(project,shot,v,portraits) === true);
    if (!versions.length) continue;
    const latest = new Map(project.media.reviewsFor(versions.map(v => v.id)).map(r => [r.media,r]));
    for (const v of versions) {
      const review = latest.get(v.id);
      const visual = project.lineage?.shotObservation?.(v);
      const status = v.id === slot.accepted ? 'accepted' : review?.outcome ?? 'unreviewed';
      const add = (source, evidence, range) => {
        if (!evidence || !terms.every(t => normalize(evidence).includes(t))) return;
        hits.push({seq:shot.seq,shot:shot.id,mediaId:v.id,version:v.number,status,source,
          ...(range && {start:range.start,end:range.end}),evidence:Array.from(evidence).slice(0,180).join('')});
      };
      const marked = v.usableRanges?.length ? v.usableRanges : review?.highlights;
      const ranges = marked ?? (review ? [] : visual?.highlights ?? []);
      for (const r of ranges)
        add(v.usableRanges?.length ? 'marked' : review ? 'review' : 'observation',r.evidence,r);
      if (review?.outcome === 'fail' || (!review && ['fail','persists','neighboring_regression'].includes(visual?.verdict))) continue;
      add('opening',visual?.openingState);
      // Existing projects store the actual action in a labelled review note.
      const recorded = /(?:^|\n)实见动作[：:]([^\n]*?)(?=；(?:实听台词|实际镜尾)[：:]|\n|$)/u.exec(review?.note ?? '')?.[1];
      add('action',review?.observedAction || recorded || visual?.observedAction);
      add('tail',extractTailState(review ? [review] : []) || visual?.tailState);
    }
  }
  const rank = h => (h.status === 'accepted' ? 0 : h.status === 'pass' ? 2 : 4) + Number(h.start == null);
  hits.sort((a,b) => rank(a)-rank(b) || a.seq-b.seq || b.version-a.version);
  return {query,total:hits.length,hits:hits.slice(0,8)};
}
