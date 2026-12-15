// Episode history and current cut have different denominators. An unlinked
// attachment is not evidence of a paid retake or of a successful local repair.
import { shotSlot, parseSlot } from '../../packages/project/index.js';
import { createPortraitAssetCache, versionMatchesShot } from './shot-refs.js';

export function episodeAudit(project, episode, board) {
  const prefix = 'shot/E' + String(episode).padStart(3,'0') + '/';
  const onlyVideo = item => parseSlot(item.slot)?.use === 'video';
  const slots = project.media.listSlots(prefix).filter(onlyVideo);
  const generations = project.media.listGenerations(prefix).filter(onlyVideo);
  const versions = slots.flatMap(s => s.versions);
  const reviews = project.media.reviewsFor(versions.map(v => v.id));
  const last = new Map();
  let rechecks = 0, afterPending = 0;
  for (const review of reviews) {
    const prev = last.get(review.media);
    if (prev?.outcome === 'pending') afterPending++;
    else if (prev) rechecks++;
    last.set(review.media,review);
  }
  const jobs = new Set(), ordered = new Set();
  const orders = { first:0, retakes:0, inFlight:0, unknown:0, missingJobId:0, reserved:0 };
  for (const g of generations) {
    if (g.state === 'released') continue;
    if (g.state === 'reserved') { orders.reserved++; continue; }
    if (g.state === 'unknown') orders.unknown++;
    if (g.state === 'submitted') orders.inFlight++;
    if (!g.jobId) { orders.missingJobId++; continue; }
    const route = g.route ?? {};
    const key = JSON.stringify([route.provider ?? route.server ?? route.host ?? route.method,g.jobId]);
    if (jobs.has(key)) continue;
    jobs.add(key);
    if (ordered.has(g.slot)) orders.retakes++;
    else { orders.first++; ordered.add(g.slot); }
  }
  const portraits = createPortraitAssetCache(project);
  const bySlot = new Map(slots.map(s => [s.slot,s]));
  const linked = new Set(generations.filter(g=>g.jobId && g.state==='succeeded').map(g=>g.media));
  const accepted = { count:0, fromOrder:0, localReuse:0, unlinked:0, stale:0 };
  const reuse = v => v.source === 'local_repair' && Boolean(v.inputs?.repairedFrom) ||
    v.source === 'local-static-25d' && Boolean(v.inputs?.static25d);
  for (const shot of board.shots) {
    const slot = bySlot.get(shotSlot(episode,shot.id,'video'));
    const take = slot?.versions.find(v => v.id === slot.accepted);
    if (!take) continue;
    if (versionMatchesShot(project,shot,take,portraits) === false) { accepted.stale++; continue; }
    accepted.count++;
    if (reuse(take)) accepted.localReuse++;
    else if (linked.has(take.id)) accepted.fromOrder++;
    else accepted.unlinked++;
  }
  const usage = project.media.episodeUsage(episode);
  return {shots:board.shots.length,versions:versions.length,orders,
    reviews:{records:reviews.length,versions:last.size,rechecks,afterPending,
      passed:[...last.values()].filter(r=>r.outcome==='pass').length,
      failed:[...last.values()].filter(r=>r.outcome==='fail').length},
    usableVersions:versions.filter(v => v.usableRanges?.length || last.get(v.id)?.highlights?.length).length,
    localVersions:versions.filter(reuse).length,accepted,
    reuseRate:accepted.count && !accepted.unlinked ? accepted.localReuse/accepted.count : null,
    ...usage};
}
