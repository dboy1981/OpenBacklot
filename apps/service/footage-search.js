// Search recorded visual evidence only. Storyboard prose is never proof of footage.
import { shotSlot } from '../../packages/project/index.js';
import { compileFootageQuery, matchFootage, parseFootageRequest, verifyNotes } from '../../packages/production/footage-query.js';
import { createPortraitAssetCache, extractTailState, versionMatchesShot } from './shot-refs.js';

const round = n => Math.round(n * 1000) / 1000;
const UNTIMED = { action: 0, opening: 1, tail: 2, checks: 3 };

// 审片时逐项写下的依据通常带时间：“0.50s弯腰伸向车票，2.00s右手捏起车票；7.50s-8.80s特写露出日期”。
// 拆成一句一句，句首的时间就是这个画面在原片里的位置。
const STAMP = /^(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*(?:[-–~]|至|到)\s*(\d+(?:\.\d+)?)\s*(?:s|秒)|^(\d+(?:\.\d+)?)\s*(?:s|秒)/iu;
// 旧记录的依据里偶尔会提到别的镜头的时间；超出这条原片长度的时间不当成位置。
export function timedClauses(text, length = 0) {
  const inside = t => !(length > 0) || t <= length + 0.35;
  return String(text ?? '').split(/[；;。]/u).flatMap(part => part.split(/[，,](?=\s*\d+(?:\.\d+)?\s*(?:s|秒|[-–~]))/u))
    .map(clause => clause.trim()).filter(Boolean).map(clause => {
      const m = STAMP.exec(clause);
      if (!m) return { text: clause };
      if (m[3] != null) return inside(Number(m[3])) ? { text: clause, at: Number(m[3]) } : { text: clause };
      return Number(m[2]) > Number(m[1]) && inside(Number(m[2])) ? { text: clause, start: Number(m[1]), end: Number(m[2]) } : { text: clause };
    });
}

/**
 * 查询整句加引号时关掉近义词和整句拆词，逐词按原文找。
 * 查询里写“至少 2 秒”时，标了区间但不够长的片段只算线索，不算可剪命中。
 */
export function searchFootage(project, episode, board, raw) {
  const { query, exact, minSeconds } = parseFootageRequest(raw);
  const compiled = compileFootageQuery(query, { exact });
  const portraits = createPortraitAssetCache(project);
  const hits = [];
  const unseen = [];
  let checked = 0, ruledOut = 0;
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
      const found = [];
      const length = Number(review?.footage?.duration ?? v.duration) || 0; // 审片时量过的原片时长
      let denied = false, texts = 0;
      const add = (source, evidence, range, at) => {
        if (!evidence) return false;
        texts++;
        const match = matchFootage(evidence, compiled);
        if (!match) return false;
        if (match.ruledOut) { denied = true; return false; }
        const seconds = range ? round(range.end - range.start) : null;
        const short = minSeconds != null && seconds != null && seconds + 1e-6 < minSeconds;
        const verify = [
          ...verifyNotes(match.via),
          ...(range ? [] : [at != null ? `记录只有时间点 ${at} 秒，前后看片定范围` : '记录没有标起止秒，先看片定位']),
          ...(short ? [`标注的区间只有 ${seconds} 秒，不够 ${minSeconds} 秒`] : [])
        ];
        found.push({seq:shot.seq,shot:shot.id,mediaId:v.id,version:v.number,status,source,
          ...(at != null && !range && {at}),
          ...(range && {start:range.start,end:range.end,
            // 区间前后还剩多少原片，供试剪时留余量。
            ...(length > 0 && {margin:{before:round(range.start),after:round(Math.max(0,length - range.end))}})}),
          evidence:Array.from(evidence).slice(0,180).join(''),
          ...(match.via && {via:match.via}),
          ...(verify.length && {verify}),
          level:match.level,short});
        return true;
      };
      const marked = v.usableRanges?.length ? v.usableRanges : review?.highlights;
      const ranges = marked ?? (review ? [] : visual?.highlights ?? []);
      for (const r of ranges)
        add(v.usableRanges?.length ? 'marked' : review ? 'review' : 'observation',r.evidence,r);
      // 判为没通过的版本只用标出的可用区间；它已经有人看过，不算“没看过”。
      const failed = review?.outcome === 'fail' || (!review && ['fail','persists','neighboring_regression'].includes(visual?.verdict));
      if (!failed) {
        add('opening',visual?.openingState);
        // Existing projects store the actual action in a labelled review note.
        const recorded = /(?:^|\n)实见动作[：:]([^\n]*?)(?=；(?:实听台词|实际镜尾)[：:]|\n|$)/u.exec(review?.note ?? '')?.[1];
        add('action',review?.observedAction || recorded || visual?.observedAction);
        add('tail',extractTailState(review ? [review] : []) || visual?.tailState);
        // 审片逐项依据：只用结论通过的项，声音一项不描述画面。先逐句找（带时间），整段才对得上时不给时间。
        for (const [dim, check] of Object.entries(review?.checks ?? {})) {
          if (dim === 'sound' || dim.startsWith('_') || check?.conclusion !== 'pass' || typeof check.evidence !== 'string') continue;
          const before = found.length;
          for (const c of timedClauses(check.evidence,length)) add('checks',c.text,c.start != null ? {start:c.start,end:c.end} : null,c.at);
          if (found.length === before) add('checks',check.evidence);
        }
      }
      // 有审片记录但没写下任何画面内容的原片，和没看过一样：不能说它没有这个画面。
      if (!texts && !failed) { unseen.push({seq:shot.seq,version:v.number,mediaId:v.id,...(review && {reviewed:true})}); continue; }
      checked++;
      // 同一条原片的整段描述只留一条，优先实见动作；带区间的各自保留。
      const untimed = found.filter(h => h.start == null).sort((a,b) => a.level-b.level || Number(a.at == null)-Number(b.at == null) || UNTIMED[a.source]-UNTIMED[b.source])[0];
      hits.push(...found.filter(h => h.start != null), ...(untimed ? [untimed] : []));
      if (!found.length && denied) ruledOut++;
    }
  }
  // 原词命中排在近义词前面；同一档里沿用原来的顺序：已采纳、有区间的在前。
  const rank = h => (h.status === 'accepted' ? 0 : h.status === 'pass' ? 2 : 4) + Number(h.start == null);
  hits.sort((a,b) => a.level-b.level || rank(a)-rank(b) || a.seq-b.seq || b.version-a.version);
  const strip = ({level,short,...hit}) => hit;
  const usable = hits.filter(h => !h.short), clues = hits.filter(h => h.short);
  return {query,total:usable.length,hits:usable.slice(0,3).map(strip),
    ...(clues.length && {clues:clues.slice(0,3).map(strip)}),
    ...(compiled.expanded && {expanded:compiled.expanded}),
    ...(minSeconds != null && {minSeconds}),
    coverage:{checked,...(ruledOut && {ruledOut}),unseen:unseen.length,...(unseen.length && {unseenVersions:unseen.slice(0,5)})}};
}
