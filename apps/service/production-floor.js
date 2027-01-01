// 制作现场：一集里每一镜现在停在哪、哪几镜等用户、哪几镜出了状况、订单各有几次。
// 只整理已有记录（素材位置的等待原因、版本、订单、合成），不读画面，不估进度百分比，不折算金额。
import { activeSlotCandidates } from '../../packages/project/index.js';

const USE = { first_frame: '首帧', last_frame: '尾帧', video: '视频', voice: '配音' };
const accepted = use => use?.versions.find(v => v.id === use.accepted) ?? null;
const latest = use => use?.versions.at(-1) ?? null;
const thumbOf = v => v ? { mediaId: v.id, kind: v.kind, version: v.number, accepted: v.state === 'accepted' } : null;

// 同一张外部订单可能登记了不止一行：按任务号只数一次，和整集复盘的口径一致。
function orderCounts(generations = []) {
  const out = { reserved: 0, submitted: 0, done: 0, failed: 0, unknown: 0 }, seen = new Set();
  for (const g of generations) {
    if (g.state === 'released') continue;
    if (g.jobId) { const key = JSON.stringify([g.route?.provider ?? g.route?.server ?? g.route?.host ?? g.route?.method, g.jobId]); if (seen.has(key)) continue; seen.add(key); }
    if (g.state === 'reserved') out.reserved++;
    else if (g.state === 'submitted') out.submitted++;
    else if (g.state === 'succeeded') out.done++;
    else if (g.state === 'failed') out.failed++;
    else if (g.state === 'unknown') out.unknown++;
  }
  return out;
}

/**
 * 一镜现在的状态。bucket 只有四种：active 进行中，you 待你决定，trouble 制作异常，其余（done、todo）不进待办。
 * 判断顺序：先看订单有没有悬着的，再看采纳，再看候选。
 */
export function shotState(shot) {
  const uses = shot.uses ?? {}, video = uses.video, frame = shot.shotOptions?.firstFrame === false ? null : uses.first_frame;
  const waits = ['video', 'first_frame', 'last_frame', 'voice'].map(u => uses[u]?.waiting && { use: u, ...uses[u].waiting }).filter(Boolean);
  const wait = reason => waits.find(w => w.reason === reason);
  const have = accepted(video), take = have ?? accepted(frame) ?? latest(video) ?? latest(frame);
  const base = { seq: shot.seq, id: shot.id, thumb: thumbOf(take), orders: orderCounts(video?.generations) };
  const say = (state, bucket, label, tone, extra = {}) => ({ ...base, state, bucket, label, tone, ...extra });
  // 结果不明的订单先核对原单：不知道成没成，就不显示成“生成中”。
  const unknown = wait('provider_unknown');
  if (unknown) return say('check_order', 'trouble', `${USE[unknown.use]}待核对原单`, 'bad', { use: unknown.use, detail: unknown.message });
  const stale = wait('stale_reserved');
  if (stale) return say('stale_reserved', 'trouble', `${USE[stale.use]}预留超时`, 'bad', { use: stale.use, detail: stale.message });
  const running = wait('in_progress');
  if (running) return say('generating', 'active', `${USE[running.use]}生成中`, 'info', { use: running.use, ...(!take && { placeholder: true }) });
  const fresh = use => activeSlotCandidates(use ?? { versions: [] });
  const failedOnly = list => list.length > 0 && list.every(v => v.reviews?.[0]?.outcome === 'fail');
  if (have) {
    if (have.current === false) return say('stale', 'trouble', '分镜改了，采纳的是旧版', 'warn', { use: 'video', ...(video?.staleImpact?.reasons?.length && { detail: video.staleImpact.reasons.join('、') }) });
    if (video?.staleImpact?.reasons?.length) return say('stale', 'trouble', '设定或参考已更新，建议核对重拍', 'warn', { use: 'video', detail: video.staleImpact.reasons.join('、') });
    const newer = fresh(video);
    if (newer.length && !failedOnly(newer)) return say('to_decide', 'you', `有 ${newer.length} 版新视频待你决定`, 'warn', { use: 'video', mediaId: newer.at(-1).id });
    const voice = fresh(uses.voice);
    if (voice.length && !failedOnly(voice)) return say('to_decide', 'you', '配音待你决定', 'warn', { use: 'voice', mediaId: voice.at(-1).id });
    return say('done', 'done', '视频已采纳', 'ok', { use: 'video' });
  }
  const candidates = fresh(video);
  if (candidates.length) {
    const last = candidates.at(-1), outcome = last.reviews?.[0]?.outcome ?? null;
    // 已经正式送审的，不管审片结论如何，都在等用户。
    if (last.submitted) return say('to_decide', 'you', `有 ${candidates.length} 版视频待你决定`, 'warn', { use: 'video', mediaId: last.id });
    if (failedOnly(candidates)) return say('review_failed', 'active', '审片没过，等重拍', 'warn', { use: 'video', mediaId: last.id });
    // 还没有审片结论的候选，先等 Agent 看片；审过了才轮到用户。
    if (!outcome) return say('to_review', 'active', '视频已出，等审片', 'info', { use: 'video', mediaId: last.id });
    return say('to_decide', 'you', `有 ${candidates.length} 版视频待你决定`, 'warn', { use: 'video', mediaId: last.id });
  }
  const grant = wait('waiting_grant');
  if (grant) return say('need_grant', 'you', '自主出片次数用完，待你追加', 'warn', { use: 'video', detail: grant.message });
  const portrait = wait('waiting_portrait');
  if (portrait) return say('blocked', 'trouble', `${USE[portrait.use]}缺定妆照`, 'bad', { use: portrait.use, detail: portrait.message });
  if (base.orders.failed && !video?.versions.length) return say('order_failed', 'trouble', '视频生成失败', 'bad', { use: 'video' });
  const frames = fresh(frame);
  if (frames.length) {
    const outcome = frames.at(-1).reviews?.[0]?.outcome ?? null;
    if (failedOnly(frames)) return say('review_failed', 'active', '首帧没过，等重出', 'warn', { use: 'first_frame' });
    return outcome ? say('to_decide', 'you', '首帧待你决定', 'warn', { use: 'first_frame', mediaId: frames.at(-1).id })
      : say('to_review', 'active', '首帧已出，等审片', 'info', { use: 'first_frame' });
  }
  // 线路没配好或没授权是整部作品的事，不是这一镜的异常：镜头照常算没开始，原因由现场统一说一次。
  const setup = video?.waiting?.reason === 'waiting_config' ? { setup: video.waiting.message } : {};
  if (accepted(frame)) return say('frame_ready', 'todo', '首帧已采纳，待出视频', '', { use: 'video', ...setup });
  return say('todo', 'todo', '未开始', '', setup);
}

// 成片这一侧：正在合成的、等用户决定的、当前交付的。
function deliveryState(delivery) {
  if (!delivery?.slots) return null;
  const running = (delivery.renders ?? []).find(r => r.state === 'running');
  const failed = (delivery.renders ?? [])[0]?.state === 'failed' && delivery.renders[0].upToDate !== false ? delivery.renders[0] : null;
  const pick = mode => {
    const slot = delivery.slots[mode];
    if (!slot?.versions.length) return null;
    const pending = activeSlotCandidates(slot).filter(v => v.submitted);
    const shown = slot.versions.find(v => v.id === slot.accepted) ?? slot.versions.at(-1);
    return { version: shown.number, mediaId: shown.id, accepted: shown.id === slot.accepted, upToDate: shown.upToDate ?? null, ...(pending.length && { pending: pending.at(-1).id }) };
  };
  return { ...(running && { rendering: { mode: running.mode, step: running.stepLabel ?? running.step ?? '' } }),
    ...(failed && { failed: { mode: failed.mode, step: failed.error?.stepLabel ?? failed.stepLabel ?? '', message: failed.error?.message ?? '' } }),
    preview: pick('preview'), final: pick('final'), ...(delivery.cutChecks?.length && { cutProblems: delivery.cutChecks.reduce((n, c) => n + c.problems, 0) }) };
}

function stageOf(shots, cut) {
  const total = shots.length, done = shots.filter(s => s.state === 'done').length;
  if (!total) return { key: 'no_board', label: '分镜还没采纳' };
  if (cut?.rendering) return { key: 'rendering', label: `正在合成${cut.rendering.mode === 'final' ? '成片' : '预览'}` };
  if (cut?.final?.accepted && cut.final.upToDate !== false && done === total) return { key: 'delivered', label: '成片已采纳' };
  if (cut?.final?.pending) return { key: 'final_review', label: '成片待你决定' };
  if (done === total) return { key: 'cutting', label: cut?.final ? '镜头齐了，成片待更新' : '镜头齐了，待合成' };
  if (shots.some(s => s.thumb?.kind === 'video' || s.orders.submitted || s.orders.done || s.orders.unknown || s.orders.reserved)) return { key: 'shooting', label: `逐镜出片，已采纳 ${done}/${total}` };
  if (shots.some(s => s.thumb)) return { key: 'frames', label: '出首帧' };
  return { key: 'ready', label: '待开拍' };
}

/**
 * 一集的现场快照。
 * shots 来自整集素材视图，audit 来自整集复盘（订单与剩余工作），delivery 来自交付清单；后两者可缺。
 */
export function floorView({ projectId, episode, storyboardRevision = null, shots = [], audit = null, delivery = null }) {
  const rows = shots.map(shotState);
  const cut = deliveryState(delivery);
  const of = bucket => rows.filter(r => r.bucket === bucket);
  // 一次只问一件事：先成片，再按镜号。其余的在现场条上自己能看到。
  const waiting = of('you');
  // 线路没配好、没授权外发：等用户处理的一件事，不算制作出了状况；几镜卡在同一件事上只说一次。
  const setup = [...new Set(rows.map(r => r.setup).filter(Boolean))];
  const ask = cut?.final?.pending ? { text: `成片第 ${cut.final.version} 版待你审片后采纳或退回`, target: 'delivery', mediaId: cut.final.pending }
    : waiting.length ? { text: `第 ${waiting[0].seq} 镜${waiting[0].label}`, target: 'shot', seq: waiting[0].seq, shotId: waiting[0].id, use: waiting[0].use ?? 'video',
      ...(waiting[0].mediaId && { mediaId: waiting[0].mediaId }), ...(waiting.length > 1 && { more: waiting.length - 1 }) }
    : setup.length ? { text: setup[0], target: 'setup' }
    : cut?.preview?.pending ? { text: `预览第 ${cut.preview.version} 版待你看片`, target: 'delivery', mediaId: cut.preview.pending } : null;
  // 最近入库的结果，最新在前。只列真的存下来的版本。
  const recent = shots.flatMap(s => Object.entries(s.uses ?? {}).flatMap(([use, u]) => u.versions.map(v => ({ at: v.created, seq: s.seq, shotId: s.id, use, version: v.number, mediaId: v.id, kind: v.kind, state: v.state }))))
    .concat(['preview', 'final'].flatMap(mode => (delivery?.slots?.[mode]?.versions ?? []).map(v => ({ at: v.created, output: mode, version: v.number, mediaId: v.id, kind: 'video', state: v.state }))))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, 6);
  const trouble = of('trouble').length + (cut?.failed ? 1 : 0) + (cut?.cutProblems ? 1 : 0);
  const req = audit?.requirements;
  return { projectId, episode, storyboardRevision, stage: stageOf(rows, cut),
    counts: { shots: rows.length, done: of('done').length, active: of('active').length + (cut?.rendering ? 1 : 0), you: waiting.length + (cut?.final?.pending ? 1 : 0) + (setup.length ? 1 : 0), trouble },
    ask, shots: rows.map(({ setup: _, ...row }) => row), ...(setup.length && { setup }), ...(cut && { delivery: cut }), recent,
    // 用量只给次数。没有可靠报价时金额留空，界面写“金额未知”，不显示 0。
    ...(audit && { usage: { orders: audit.orders, remaining: audit.remaining ? { reuse: audit.remaining.reuse, waiting: audit.remaining.waiting, verify: audit.remaining.verify, retake: audit.remaining.retake,
      newVideoCalls: audit.remaining.newVideoCalls } : null, cost: audit.remaining?.cost ?? null } }),
    ...(req && (req.unknown || req.resultOnly || req.notMet) ? { unverified: { unknown: req.unknown, resultOnly: req.resultOnly, notMet: req.notMet } } : {}) };
}
