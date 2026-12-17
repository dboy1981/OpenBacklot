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
    // 同一个任务号登记多次只算一单：在途和待核对也按单数，不按登记的行数。
    const route = g.route ?? {};
    const key = g.jobId ? JSON.stringify([route.provider ?? route.server ?? route.host ?? route.method,g.jobId]) : null;
    if (key && jobs.has(key)) continue;
    if (g.state === 'unknown') orders.unknown++;
    if (g.state === 'submitted') orders.inFlight++;
    if (!key) { orders.missingJobId++; continue; }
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
  // 从当前版本继续还要做多少。每镜只归一类：能复用、原单未结、有候选待看、要补拍。
  const open = new Set(generations.filter(g => ['reserved','submitted','unknown'].includes(g.state)).map(g => g.slot));
  const left = { reuse:[], waiting:[], verify:[], retake:[] };
  for (const shot of board.shots) {
    const key = shotSlot(episode,shot.id,'video');
    const slot = bySlot.get(key);
    const take = slot?.versions.find(v => v.id === slot.accepted);
    const current = take && versionMatchesShot(project,shot,take,portraits) !== false;
    if (take && !current) accepted.stale++;
    if (current) {
      accepted.count++;
      if (reuse(take)) accepted.localReuse++;
      else if (linked.has(take.id)) accepted.fromOrder++;
      else accepted.unlinked++;
      left.reuse.push(shot.seq);
      continue;
    }
    // 基于旧分镜的采纳版不算复用。未结的原单先查，不再下新单。
    if (open.has(key)) { left.waiting.push(shot.seq); continue; }
    // 没被判失败的候选，或失败但标出了可用片段的版本，都值得先看片试剪。
    const worthLook = (slot?.versions ?? []).some(v => v.state === 'candidate' && versionMatchesShot(project,shot,v,portraits) !== false &&
      (last.get(v.id)?.outcome !== 'fail' || v.usableRanges?.length || last.get(v.id)?.highlights?.length));
    (worthLook ? left.verify : left.retake).push(shot.seq);
  }
  const closed = orders.first + orders.retakes;
  const remaining = {
    reuse:left.reuse.length, waiting:left.waiting.length, verify:left.verify.length, retake:left.retake.length,
    ...(left.waiting.length && {waitingShots:left.waiting.slice(0,12)}),
    ...(left.verify.length && {verifyShots:left.verify.slice(0,12)}),
    ...(left.retake.length && {retakeShots:left.retake.slice(0,12)}),
    // 候选都能用时只补拍 retake；都不能用时还要加上 verify。原单未结的镜不计入新增。
    newVideoCalls:{ifCandidatesWork:left.retake.length, ifCandidatesFail:left.retake.length + left.verify.length},
    // 重试余量只看本集已结订单的实际重拍比例，没有历史就不估。
    retakeRatio:orders.first ? Math.round(orders.retakes / orders.first * 100) / 100 : null,
    fromScratch:{videoCalls:board.shots.length},
    // 这里只数镜头视频。首帧、定妆图和配音没有估，合拍批次会让请求数更少。金额没有可靠报价，不折算。
    unit:'shot_video',notCounted:['image','voice'],cost:null
  };
  const usage = project.media.episodeUsage(episode);
  const finalRenders = project.media.listRenders(episode).filter(r => r.mode === 'final').length;
  const tokenAlerts = [];
  const epMaxCacheRead = usage.turns?.maxSingleTurnCacheRead ?? 0;
  const epTotalTokens = usage.turns?.tokens ?? 0;
  const projMaxCacheRead = usage.projectTurns?.maxSingleTurnCacheRead ?? 0;
  if (epMaxCacheRead >= 3_000_000) {
    tokenAlerts.push({
      code: 'HIGH_SINGLE_TURN_CACHE_READ',
      severity: 'warn',
      scope: 'episode',
      observed: epMaxCacheRead,
      projectPeak: projMaxCacheRead,
      message: `第 ${episode} 集单轮缓存读取达 ${epMaxCacheRead.toLocaleString('en-US')} tokens，存在主会话上下文膨胀或高频原地轮询；建议将拍摄与审片委派给独立短上下文子 Agent，开场按需读取摘要而非全量手册，并将异步轮询下沉至工具层。`
    });
  } else if (projMaxCacheRead >= 3_000_000) {
    tokenAlerts.push({
      code: 'HISTORICAL_SINGLE_TURN_CACHE_READ',
      severity: 'info',
      scope: 'project',
      observed: projMaxCacheRead,
      episodeObserved: epMaxCacheRead,
      message: `全剧历史单轮缓存读取峰值达 ${projMaxCacheRead.toLocaleString('en-US')} tokens（第 ${episode} 集当前峰值 ${epMaxCacheRead.toLocaleString('en-US')} tokens，未触及本集告警线）。`
    });
  }
  const projTotalTokens = usage.projectTurns?.total?.tokens ?? 0;
  if (projTotalTokens >= 15_000_000) {
    const epNote = usage.turns?.reported
      ? `（其中第 ${episode} 集主会话记录 ${epTotalTokens.toLocaleString('en-US')} tokens）`
      : '';
    tokenAlerts.push({
      code: 'HIGH_PROJECT_TOKENS',
      severity: 'warn',
      scope: 'project',
      observed: projTotalTokens,
      episodeObserved: usage.turns?.reported ? epTotalTokens : null,
      message: `全剧已记录累计 ${projTotalTokens.toLocaleString('en-US')} tokens${epNote}；建议优先使用单张 contactSheet 接触表、内置本机转写、按需读取摘要与精简 JSON 回执控本。`
    });
  }
  const epGenOps = usage.episodeOps?.generations ?? 0;
  const epRevOps = usage.episodeOps?.reviews ?? 0;
  const unattributedGenerations = Math.max(0, epGenOps - (usage.turns?.linkedGenerations ?? 0));
  const unattributedReviews = Math.max(0, epRevOps - (usage.turns?.linkedReviews ?? 0));
  const totalReceiptsReported = (usage.receipts?.agent?.reported ?? 0) +
    (usage.receipts?.media?.reported ?? 0) +
    (usage.receipts?.review?.reported ?? 0);
  if ((epGenOps + epRevOps) >= 4 && totalReceiptsReported === 0 && (unattributedGenerations + unattributedReviews) >= 3) {
    tokenAlerts.push({
      code: 'UNREPORTED_SUBAGENT_USAGE',
      severity: 'info',
      scope: 'episode',
      unattributedGenerations,
      unattributedReviews,
      message: `第 ${episode} 集有 ${unattributedGenerations} 次生成与 ${unattributedReviews} 次审片发生在未回传 tokenReceipt 的独立子 Agent 或外部会话中，主会话 turns 口径可能低估总消耗；若执行端可取得实际用量，请随 attach_media / record_generation / record_review 传入 tokenReceipt。`
    });
  }
  if (finalRenders >= 3) {
    tokenAlerts.push({
      code: 'REPEATED_FINAL_RENDERS',
      severity: 'info',
      scope: 'episode',
      observed: finalRenders,
      message: `第 ${episode} 集已渲染 ${finalRenders} 版成片；建议首版即启用默认渠道模板（含 loudnorm、硬字幕、底噪与 AI 元数据），减少反复重渲与重复验片。`
    });
  }
  return {shots:board.shots.length,versions:versions.length,orders,
    reviews:{records:reviews.length,versions:last.size,rechecks,afterPending,
      passed:[...last.values()].filter(r=>r.outcome==='pass').length,
      failed:[...last.values()].filter(r=>r.outcome==='fail').length},
    usableVersions:versions.filter(v => v.usableRanges?.length || last.get(v.id)?.highlights?.length).length,
    localVersions:versions.filter(reuse).length,accepted,remaining,
    reuseRate:accepted.count && !accepted.unlinked ? accepted.localReuse/accepted.count : null,
    ...usage,
    ...(tokenAlerts.length ? { tokenAlerts } : {})};
}
