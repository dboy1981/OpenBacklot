import fs from 'node:fs';
import { comicSources, comicReport, currentComicPreview } from './motion-comic.js';
import { pilotRepair } from './director-pilot.js';
import { reviewHandoffInstruction, reviewHandoffFile } from './review-handoff.js';
// One bounded action per runner turn. All decisions are reconstructed from the project ledger.
import { episodeSlot, shotSlot } from '../../packages/project/index.js';
import { locate } from '../../packages/media/tools.js';
import { cutScopeMatches, cutSlot, selectBestDegradedCandidate } from './cut-selection.js';
import { shotNeedsFirstFrame, shotNeedsTailFrame } from './plan-storyboard.js';
import { shotInputs } from '../../packages/production/shot-inputs.js';
import { fingerprint } from '../../packages/production/frame-verdict.js';
import { buildExceptionBatchSummary } from '../../packages/production/autonomy.js';
import { evaluateAudienceGate } from './viewer-cut.js';
import { previzTrigger } from './take-failures.js';

function reviewWork(media, history, label, details = {}, maxFollowups = 1) {
  const latest = history.at(-1);
  const pendingCap = Math.max(1, Math.min(4, Math.round(Number(maxFollowups ?? 1)) + 1));
  if (latest?.outcome === 'fail' || (latest?.outcome === 'pending' && history.length >= pendingCap)) {
    return { blocked: { reason: 'review', message: label + '需要返修或补充审片证据', mediaId: media.id, review: latest } };
  }
  const pending = latest?.outcome === 'pending';
  const missingReasons = pending && latest.reasons?.length ? `（上次待补充：${latest.reasons.join('；')}）` : '';
  return { action: 'review', key: 'review:' + media.id + ':' + history.length, mediaId: media.id, auditorIsolation: true, ...details,
    evidence: pending ? 'followup' : 'blind',
    instruction: '按 next.route 核验' + label + '：' + (pending
      ? '用 inspect_review_media(evidence="followup") 取回缺项并沿用 reviewTemplate 补证（最多补证 ' + Math.max(0, pendingCap - 1) + ' 次，看不清脸或手时传 frames=[秒数] 取一张 720 宽单帧）。'
      : '仅读交接初检（视频看联看图 contactSheet，图片看 reviewImage，加机器报告和台词转写，严禁用 Bash/ffmpeg 自抽逐帧），缺失时用 inspect_review_media(evidence="blind")。') +
      '若机器报尾段定格 >=1.5s，标明建议裁剪点供零成本 localRepair。每项 evidence <=80 字，独立盲审填 observedAction、heardLine、tailState，record_review 后即止。' + missingReasons + 'host-evidence 仅使用会话已有的本机读片能力，不可见/听项标 unverified，勿凭机器读数推断。' };
}

export function deliveryState(project, plan, rows, { board, selected, used, gate, cutManifest, prepare, reviewRoute, readOnly = false }) {
  const episode = plan.spec.episode;
  const view = { plan, used: { ...used, maxInitial: plan.spec.maxInitial, maxRetakes: plan.spec.maxRetakes }, steps: [], next: null, blockers: [] };
  const blocked = (reason, message) => ({ kind: 'blocked', reason, message });
  const routeBlock = route => ({
    ...blocked(route.code, route.reason),
    ...(route.code === 'PRIVACY_BLOCKED' && {
      capability: route.capability, provider: route.provider, localOnly: Boolean(route.localOnly)
    })
  });
  const settings = locate();
  if (plan.template !== 'delivery' && !cutScopeMatches(project, plan, board)) view.blockers.push(blocked('scope', '镜头范围已改变，请重新确认整集制作单'));
  if (!settings.ffmpeg || !settings.ffprobe) view.blockers.push(blocked('tools', '本机缺少 FFmpeg 或 ffprobe'));
  // Without a configured reviewer the user can delegate evidence collection to the current
  // Agent in the start dialog, unless the project disabled host-evidence fallback.
  const allowHostEvidence = project.policy?.('planDefaults')?.allowHostEvidenceReview !== false;
  if (reviewRoute.code === 'ROUTE_MISSING' && !reviewRoute.route && allowHostEvidence) reviewRoute = { ok: true, method: 'host-evidence', localOnly: true };
  if (!reviewRoute.ok) view.blockers.push(routeBlock(reviewRoute));
  else if (reviewRoute.route?.method === 'manual') view.blockers.push(blocked('manual_review', '作品指定人工复核。整集托管需先选定可看画面和听声音的审片模型'));
  const oneClick = Boolean(project.policy?.('planDefaults')?.oneClickAuto);
  const fallbackOnExhaust = Boolean(project.policy?.('retryPolicy')?.fallbackToBestOnExhaust || oneClick);
  const globalBlock = view.blockers.length > 0;
  const allowSample = Boolean(plan.spec.sampleShot && (!oneClick || plan.spec.calibratedSample === true));
  const sample = allowSample && board.find(s => s.id === plan.spec.sampleShot);
  const sampleTake = sample && cutSlot(project, episode, sample, 'video', plan).selected;
  const awaitingSample = Boolean(sample && (!sampleTake || sampleTake.id !== plan.spec.sampleConfirmed));
  if (awaitingSample && sampleTake) view.blockers.push({ reason: 'sample_review',
    message: '请看片确认第 ' + sample.seq + ' 镜' + (plan.spec.sampleReason ? '（智能试拍：' + plan.spec.sampleReason + '）' : '') + '，再继续整集制作',
    seq: sample.seq, mediaId: sampleTake.id, ...(plan.spec.sampleReason && { sampleReason: plan.spec.sampleReason }) });
  const refOutcome = (step, e, keepFullPrep) => {
    const prep = e.details?.preparation;
    if (prep?.owner === 'agent') {
      return {
        action: 'prepare_reference',
        key: 'ref:' + step.key.slice(5) + ':' + (prep.stepKey || prep.asset || prep.tool || 'prep'),
        asset: prep.asset ?? null, tool: prep.tool ?? null, args: prep.args ?? null,
        generationId: prep.generationId ?? null, jobId: prep.jobId ?? null,
        preparation: prep, instruction: `${step.label}缺少前置参考：${prep.message}`
      };
    }
    const slimPrep = prep ? (keepFullPrep ? prep : { owner: prep.owner, ...(prep.asset && { asset: prep.asset }) }) : null;
    return { blocked: { ...blocked(e.code, e.message), ...(slimPrep && { preparation: slimPrep }) } };
  };
  const recordDegradedShot = (shot, best, reason, message) => {
    project.media.decide(best.media.id, 'accepted', {
      actor: 'agent:one-click-fallback',
      note: `单镜/预算达到上限（${reason}），自动择优采纳第 ${best.media.number} 版（得分 ${best.score}）以保持零中断`
    });
    const list = Array.isArray(plan.spec.degradedShots) ? plan.spec.degradedShots.filter(d => d.shotId !== shot.id) : [];
    const entry = { episode, seq: shot.seq, shotId: shot.id, mediaId: best.media.id, number: best.media.number, reason, score: best.score, message };
    plan = project.plans.setPlan(plan.id, { spec: { ...plan.spec, degradedShots: [...list, entry] } }, { event: 'shot-degraded-fallback', detail: entry });
    view.plan = plan;
    return entry;
  };
  const DEGRADABLE_LIMITS = new Set(['quota_retake', 'needs_grant', 'episode_budget', 'total_budget', 'quota_initial', 'token_budget_shot', 'token_budget_episode']);
  const previzPolicy = project.policy?.('previzPolicy') ?? { videoMode: 'disabled', spatialFailThreshold: 2, maxPrevizPerShot: 1 };
  const frameOrder = project.policy?.('firstFramePolicy')?.frameOrder ?? 'tail_first';
  const comic = plan.spec.motionComic === true;
  const art = comic ? comicSources(project, plan, board) : null;
  const animaticGate = comic || plan.spec.directorPilot ? 'before_video' : (project.policy?.('planDefaults')?.animaticGate ?? 'off');
  const boardRev = plan.spec.boardRevision ?? null;
  const previewSlot = animaticGate === 'before_video' ? project.media.listSlot(episodeSlot(episode, 'preview')) : null;
  const matchingAnimatic = previewSlot
    ? previewSlot.versions.slice().reverse().find(v =>
      (!boardRev || v.inputs?.storyboardRevision === boardRev)
      && (v.inputs?.animatic || v.inputs?.animaticMotion)
      && (!comic || currentComicPreview(v, plan, board, art))
      && (comic || plan.spec.directorPilot || v.state !== 'rejected')
    ) ?? null
    : null;
  const animaticAccepted = animaticGate !== 'before_video'
    || Boolean(!comic && plan.spec.animaticConfirmed && (!boardRev || plan.spec.animaticConfirmed === boardRev))
    || Boolean(matchingAnimatic && (matchingAnimatic.id === previewSlot.accepted || (oneClick && matchingAnimatic.state !== 'rejected')));
  if (comic) {
    view.motionComic = comicReport(project, board, art, matchingAnimatic);
    if (!project.shotOptions().firstFrame && view.motionComic.checks?.slates?.length) {
      view.motionComic.artworkHint = '当前未开启首帧原画策略（firstFrame=false），预演将以场记卡占位且缺图镜无法自动分配本机 2.5D（local_motion）。若用户已明确要求先画整集原画且出图已授权，可调用 manage_project(action="kickoff_apply", options={firstFrame:true}, policies={firstFramePolicy:{mode:"on",frameOrder:"first_only",autoAdvanceAfterPass:true}}, userConfirmation=用户原话) 开启；未授权时勿擅自开启外发，可先复用已有原画。';
    }
  }
  const routes = new Map(view.motionComic?.routes.map(r => [r.id, r]));
  const reused = new Set(view.motionComic?.routes.filter(r => r.route === 'reuse').map(r => r.seq));
  const overruns = view.motionComic?.timing.filter(t => t.overrun && !reused.has(t.seq)) ?? [];
  const holdVideoForAnimatic = plan.state === 'running' && animaticGate === 'before_video' && (!animaticAccepted || overruns.length > 0);
  let hasPendingVideoShot = false;
  const pd = project.policy?.('planDefaults') ?? {};
  const reviewMaxFollowups = Math.max(0, Math.min(3, Math.round(Number(pd.reviewMaxFollowups ?? 1))));
  const firstFrameBatchSize = Math.max(1, Math.min(6, Math.round(Number(pd.firstFrameBatchSize ?? 4) || 4)));
  const reviewBatchSize = Math.max(1, Math.min(6, Math.round(Number(pd.reviewBatchSize ?? 3) || 3)));
  const configuredParallel = Math.max(1, Math.min(6, Math.round(Number(plan.spec.parallelShots ?? pd.parallelShots ?? 3) || 1)));
  const maxParallel = (plan.spec.runnerMode === 'manual' || awaitingSample || pd.batchPolicy === 'force_single')
    ? 1
    : configuredParallel;
  const visualLockPending = Boolean(
    plan.state === 'running'
    && plan.template === 'delivery'
    && (plan.spec.calibrationMode ?? pd.calibrationMode) === 'visual_lock'
    && !pd.calibratedAt
  );
  let hasVisualLockVideoShot = false;
  let next = null;
  const readyItems = [];
  for (const row of rows) {
    const shot = board.find(s => s.id === row.id);
    const route = routes.get(shot.id);
    const shotHash = fingerprint(shotInputs(shot)).slice(0, 8);
    let video = cutSlot(project, episode, shot, 'video', plan);
    const voice = cutSlot(project, episode, shot, 'voice');
    selected?.set(row.id,{video:video.selected,voice:voice.selected});
    const needsFirstFrame = shotNeedsFirstFrame(project, shot);
    const needsLastFrame = shotNeedsTailFrame(project, shot);
    const firstFrame = !video.selected && needsFirstFrame ? cutSlot(project, episode, shot, 'first_frame', plan) : { selected: true };
    const lastFrame = !video.selected && needsLastFrame && frameOrder !== 'first_only' ? cutSlot(project, episode, shot, 'last_frame', plan) : { selected: true };
    const needsVoice = plan.spec.voiceMode === 'local' && shot.line?.trim() && !voice.selected;
    const isMotionShot = shot.code_template === 'motion';
    const step = { seq: row.seq, key: 'shot:' + row.id, kind: 'shot', label: '第 ' + row.seq + ' 镜', orders: row.planOrders,
      budget: row.budget, state: row.excluded ? 'skipped' : (video.selected && !needsVoice ? 'done' : 'pending'),
      ...(row.excluded && { skipped: true, skipReason: 'user_excluded' }),
      video: video.selected?.id, videoBasis: video.basis,
      voice: voice.selected?.id, voiceBasis: voice.basis, ...(isMotionShot && { route: 'web_motion' }) };
    if (comic) step.pendingImages = row.excluded ? 0 : Number(!firstFrame.selected) + Number(!lastFrame.selected);
    view.steps.push(step);
    if (row.excluded || step.state === 'done' || (awaitingSample && (sampleTake || shot.id !== sample.id))) continue;
    let work;
    const pendingLast = needsLastFrame && frameOrder !== 'first_only' && !lastFrame.selected;
    const pendingFirst = needsFirstFrame && !firstFrame.selected;
    const framePick = frameOrder === 'tail_first'
      ? (pendingLast ? { use: 'last_frame', track: lastFrame } : pendingFirst ? { use: 'first_frame', track: firstFrame } : null)
      : (pendingFirst ? { use: 'first_frame', track: firstFrame } : pendingLast ? { use: 'last_frame', track: lastFrame } : null);
    // Reconcile a video order before requesting artwork for the same shot.
    const reconcileVideo = comic && !video.selected && (row.order || row.staleReserved || video.pending || video.pendingApproval);
    const track = video.selected ? voice : reconcileVideo ? video : (framePick?.track ?? video);
    const trackUse = video.selected ? 'voice' : reconcileVideo ? 'video' : (framePick?.use ?? 'video');
    if (holdVideoForAnimatic && trackUse === 'video' && !video.selected && !((comic || plan.spec.directorPilot) && (video.pending || video.pendingApproval || row.order || row.staleReserved))) {
      hasPendingVideoShot = true;
      continue;
    }
    if (track.pending) {
      const useLabel = trackUse === 'last_frame' ? '尾帧' : trackUse === 'first_frame' ? '首帧' : '';
      work = reviewWork(track.pending.media, project.media.reviewsFor([track.pending.media.id]), step.label + useLabel, { use: trackUse, complexShot: Boolean(row.complexShot) }, reviewMaxFollowups);
    } else if (video.pendingApproval) {
      work = { blocked: { kind: 'waiting_author', reason: 'manual_step_confirm', mediaId: video.pendingApproval.id,
        message: `手动逐镜模式：${step.label}已通过审片，等你确认采纳后再继续下一镜` } };
    } else if (video.selected) {
      if (voice.failed || !settings.say) work = { blocked: blocked('voice', step.label + '需要提供配音或修订本机配音') };
      else work = { action: 'voice', key: 'voice:' + row.id, instruction: '用 synthesize_voice 带 planId 和本镜台词生成本机配音。' };
    } else if (trackUse === 'last_frame' || trackUse === 'first_frame') {
      const isLast = trackUse === 'last_frame';
      const frameLabel = isLast ? '尾帧' : '首帧';
      const stale = isLast ? row.lastFrameStale : row.firstFrameStale;
      const order = isLast ? row.lastFrameOrder : row.firstFrameOrder;
      const orders = isLast ? (row.lastFrameOrders ?? 0) : (row.firstFrameOrders ?? 0);
      const failed = (isLast ? lastFrame.failed : firstFrame.failed) ?? null;
      if (stale) {
        work = { action: 'reconcile', stale: true, key: 'stale:' + stale.id, generationId: stale.id, jobId: null,
          instruction: `${step.label}${frameLabel}有超时未提交的预留（${stale.id}）。核对后补记 jobId 或用 record_generation(action="release") 释放。` };
      } else if (order) {
        work = { action: 'reconcile', key: 'order:' + order.id, generationId: order.id, jobId: order.jobId ?? null,
          instruction: order.jobId
            ? `查询已登记的原${frameLabel}任务，等候并登记结果；结果未知时保留原单。`
            : `${step.label}${frameLabel}有未登记任务号的订单（${order.id}）。核对后补记 jobId 或标记 failed。` };
      } else {
        try {
          const request = prepare(shot, trackUse);
          if (!request.route.ok) work = { blocked: routeBlock(request.route) };
        } catch (e) {
          work = refOutcome(step, e, !view.blockers.some(b => b.preparation?.route || b.preparation?.options));
        }
        work ??= { action: 'generate', key: `generate:${row.id}:${trackUse}:${orders}:${shotHash}`, use: trackUse, retries: orders, feedback: failed,
          instruction: isLast
            ? '生成本镜尾帧定格图：prepare_generation(autoReserve=true, use="last_frame", planId) → 生成 → 同步结果直接带 jobId 调 attach_media(use="last_frame", inspect=true, compactFrames=true)（省去单独 submitted 轮次）→ record_review 后即止。'
            : '生成本镜首帧图：prepare_generation(autoReserve=true, use="first_frame", planId) → 生成 → 同步结果直接带 jobId 调 attach_media(use="first_frame", inspect=true, compactFrames=true)（省去单独 submitted 轮次）→ record_review 后即止。' };
      }
    } else if (row.staleReserved) {
      work = { action: 'reconcile', stale: true, key: 'stale:' + row.staleReserved.id, generationId: row.staleReserved.id, jobId: null,
        instruction: `${step.label}有超时未提交的预留（${row.staleReserved.id}）。先核对会话与外部工具近期记录：确认已下单则用 record_generation(submitted) 补记 jobId；确认未下单则直接用 record_generation(action="release", generationId="${row.staleReserved.id}") 释放预留并退回额度。` };
    } else if (row.order) {
      work = { action: 'reconcile', key: 'order:' + row.order.id, generationId: row.order.id, jobId: row.order.jobId ?? null,
        instruction: row.order.jobId
          ? '只查询已登记的原任务，等候并登记结果；结果未知时保留原单。'
          : `${step.label}有未登记任务号的订单（${row.order.id}）。先核对原会话与外部工具记录：找到则补记 jobId 或交回结果；确认未下单或失效则用 record_generation(action="failed") 结算。` };
    } else if (row.latestCandidate?.submitted && row.latestReview?.outcome === 'fail') {
      work = { blocked: { kind: 'blocked', reason: 'waiting_author', mediaId: row.latestCandidate.id,
        message: step.label + '这一版审片未过但已送审，等你定夺：采纳就用它，退回再重拍' } };
    } else if (isMotionShot) {
      const failId = video.failed?.id ?? '0';
      const key = `web_motion:${plan.id}:${shot.id}:${shotHash}:${failId}`;
      const args = { planId: plan.id, episode, shot: shot.id, use: 'video',
        webMotion: { ...(video.failed?.source === 'web-motion' ? { basedOnMediaId: video.failed.id } : { template: 'custom_html' }),
          duration: Number(shot.duration) || 3, mode: 'final' } };
      work = { action: 'web_motion', key, tool: 'attach_media', use: 'video', args, feedback: video.failed ?? null,
        instruction: '本镜为代码动效镜（code_template="motion"），不占视频额度也无需首帧。请按分镜内容调用 attach_media(use="video", webMotion={...})，选用内置母版或编写离线 custom_html（可传 assets 注入本作品多张图片；先用 mode="preview" 查看联看图与 diagnostics，确认后再出 mode="final" 或传 basedOnMediaId 微调），交回后按原流程审片。' };
      if (visualLockPending) { hasVisualLockVideoShot = true; continue; }
    } else if (route?.frameId && !video.failed && matchingAnimatic && animaticAccepted) {
      const key = ['comic', plan.id, boardRev, shot.id, route.frameId, route.voiceId, matchingAnimatic.id].join(':');
      const args = { planId: plan.id, episode, shot: shot.id, use: 'video', operationId: 'comic-' + fingerprint(key),
        static25d: { fromMediaId: route.frameId, motionPreset: route.motionPreset } };
      work = { action: 'local_motion', key, tool: 'attach_media', args,
        instruction: '按本镜原画在本机生成运镜候选，调用 attach_media，参数 ' + JSON.stringify(args) + '。不下视频订单，交回后按原流程审片。' };
      if (visualLockPending) { hasVisualLockVideoShot = true; continue; }
    } else if ((work = pilotRepair(project, plan, video.failed))) {
      step.repair = work.mediaId;
    } else {
      const limit = gate(row);
      if (limit) {
        if (fallbackOnExhaust && !readOnly && DEGRADABLE_LIMITS.has(limit.reason)) {
          const best = selectBestDegradedCandidate(project, episode, shot, 'video', plan);
          if (best) {
            const degraded = recordDegradedShot(shot, best, limit.reason, limit.message);
            step.video = best.media.id;
            selected?.set(row.id,{video:best.media,voice:voice.selected});
            step.videoBasis = 'accepted';
            step.degraded = degraded;
            if (!needsVoice) {
              step.state = 'done';
              continue;
            }
            if (voice.pending) work = reviewWork(voice.pending.media, project.media.reviewsFor([voice.pending.media.id]), step.label, { use: 'voice' });
            else if (voice.failed || !settings.say) work = { blocked: blocked('voice', step.label + '需要提供配音或修订本机配音') };
            else work = { action: 'voice', key: 'voice:' + row.id, instruction: '用 synthesize_voice 带 planId 和本镜台词生成本机配音。' };
          } else {
            work = { blocked: limit };
          }
        } else {
          work = { blocked: limit };
        }
      } else {
        try {
          const request = prepare(shot);
          if (request.request?.directorCue) step.directorCue = request.request.directorCue;
          if (!request.route.ok) work = { blocked: routeBlock(request.route) };
          else if (request.request.previousTail?.missing) work = { blocked: blocked('reference', step.label + '等待上一镜的尾帧') };
        } catch (e) {
          work = refOutcome(step, e, !view.blockers.some(b => b.preparation?.route || b.preparation?.options));
        }
        const maxPreviz = Math.max(1, Number(previzPolicy.maxPrevizPerShot ?? 1) || 1);
        const underPrevizCap = !row.hasPrevizVideo && (row.previzCount ?? 0) < maxPreviz;
        let needsPreviz = false;
        if (underPrevizCap && (previzPolicy.videoMode === 'always' || (previzPolicy.videoMode === 'complex_shots' && row.complexShot))) {
          needsPreviz = true;
        } else if (underPrevizCap && previzPolicy.videoMode === 'on_failure' && video.failed) {
          const vSlot = project.media.listSlot(shotSlot(episode, row.id, 'video'));
          const vReviews = vSlot.versions.length ? project.media.reviewsFor(vSlot.versions.map(v => v.id)) : [];
          needsPreviz = previzTrigger({ versions: vSlot.versions, reviews: vReviews, complex: Boolean(row.complexShot), policy: previzPolicy, previzCount: row.previzCount ?? 0 }).triggered;
        }
        const videoInstruction = needsPreviz
          ? '按本项目白模策略，本镜已触发白模预演（上限 1 次）：先调 get_media(scope="shot", includePrevizKit=true) 用本机 Blender 渲染等长 MP4 挂载，再 prepare_generation(autoReserve=true, planId) → 提交 → record_generation(submitted, jobId) → 按 waitCall 或原通道 wait_result(autoDownload=true) 查回 → attach_media(inspect=true, handoffOnly=true) 交回。'
          : '直接按分镜出片（不跑 Blender 白模）。按审片退回证据修订，prepare_generation(autoReserve=true, planId) → 提交生成 → record_generation(submitted, jobId) → 按 waitCall 或原通道单次 wait_result(autoDownload=true) 等待（勿循环 poll_result）→ attach_media(inspect=true, handoffOnly=true) 交回即止。';
        work ??= { action: 'generate', key: 'generate:' + row.id + ':' + row.planOrders + ':' + shotHash, use: 'video', retries: row.planOrders, complexShot: Boolean(row.complexShot), ...(needsPreviz && { needsPreviz: true }), feedback: video.failed ?? null, sampleNote: shot.id === sample?.id ? plan.spec.sampleNote : null,
          instruction: (step.directorCue ? '使用 prepare_generation 返回的本镜走位和机位参考，保留分镜原意。' : '') + videoInstruction };
        if (visualLockPending && work.action === 'generate' && work.use === 'video') {
          hasVisualLockVideoShot = true;
          continue;
        }
      }
    }
    if (work.blocked) view.blockers.push({ ...work.blocked, shot: row.id, seq: row.seq });
    else {
      const item = { ...work, shot: row.id, seq: row.seq };
      if (!next) next = item;
      readyItems.push(item);
    }
  }
  if (plan.spec.directorPilot) {
    view.pilot = {
      previewId: matchingAnimatic?.id ?? null,
      previewAccepted: animaticAccepted,
      total: view.steps.length,
      ready: view.steps.filter(step => step.state === 'done').length
    };
  }
  if (plan.state !== 'running') {
    view.status = { kind: plan.state, message: { draft: '确认额度后，可用审片通过的素材完成整集', paused: '整集制作已暂停', completed: '整集成片已通过审片', cancelled: '整集制作已取消' }[plan.state] };
    return view;
  }
  if (visualLockPending && hasVisualLockVideoShot && !view.blockers.length && !next) {
    view.status = {
      kind: 'waiting_author',
      reason: 'calibration_required',
      calibrationMode: 'visual_lock',
      message: '角色定妆照、场景主图与导演视听总纲已就绪，请先看一眼角色脸型与画风，确认后全自动拍完本集及后续全集',
      nextStep: '在对话中查看定妆照并确认开拍，或打开控制台微调'
    };
    return view;
  }
  if (holdVideoForAnimatic && hasPendingVideoShot && !view.blockers.length && !next) {
    const runningPreview = project.media.listRenders(episode).find(r => r.mode === 'preview' && r.state === 'running');
    if (runningPreview) {
      view.status = { kind: 'in_progress', message: '正在合成 0 成本动态故事板预演（Animatic）…', renderId: runningPreview.id };
      return view;
    }
    if ((comic || plan.spec.directorPilot) && matchingAnimatic?.state === 'rejected') {
      view.blockers.push({
        kind: 'waiting_author', reason: 'animatic_rejected', mediaId: matchingAnimatic.id,
        message: '这版预演已退回。请调整分镜或镜头素材后重新预演，原版不会自动重新送审。'
      });
    } else if (overruns.length) {
      const summary = '预演台词超时：' + overruns.map(t => '第' + t.seq + '镜 ' + t.planned + '→' + t.suggested + ' 秒').join('，');
      const instruction = summary + '。按本版分镜调整镜长、拆镜或换配音，复检总片长和镜内时间码后重新预演。保留原台词和定稿，改动只保存候选。';
      next = { action: 'storyboard', key: 'comic-timing:' + matchingAnimatic.id, instruction,
        revisionId: boardRev, timings: overruns, mediaId: matchingAnimatic.id,
        suggestedPatches: overruns.map(t => ({ seq: t.seq, patch: { duration: t.suggested } })) };
    } else if (matchingAnimatic) {
      view.blockers.push({
        kind: 'waiting_author',
        reason: 'animatic_review',
        mediaId: matchingAnimatic.id,
        message: comic ? '漫剧预演已就绪。联看原画并核对台词、占位镜和接戏，送审采纳后继续。' : '0 成本动态故事板预演（Animatic）已生成，请先看片确认全集节奏与台词时长，采纳后自动开始付费拍视频'
      });
    } else {
      next = {
        action: 'animatic',
        key: 'animatic:' + (boardRev || episode) + ':' + (previewSlot?.versions?.length ?? 0),
        instruction: comic
          ? '调用 compose_episode，带本单 planId、episode、mode=preview、animatic=true、wait=120。读回 motionComic，按镜号联看造型、构图、接戏及实测台词。先修超时，未实测项和场记卡标明待核对，按原审核策略继续。' + (view.motionComic?.artworkHint ? ' 若需先绘制整集原画而非场记卡占位，先按 motionComic.artworkHint 开启首帧策略再预演。' : '')
          : `开拍付费视频前，先调用 compose_episode(episode=${episode}, planId="${plan.id}", mode="preview", animatic=true, wait=120) 免费生成整集 0 成本动态故事板预演（含首帧运镜/分镜场记卡+免费临时配音+字幕），完成后立即送审让用户确认节奏再开拍。`
      };
    }
  }
  if (!view.blockers.length && !next) {
    const { digest } = cutManifest(project, plan);
    const final = project.media.findByInput(episodeSlot(episode, 'final'), 'manifestDigest', digest);
    if (!final) {
      const runningRender = project.media.listRenders(episode).find(r => r.digest === digest && r.state === 'running');
      if (runningRender) {
        view.status = { kind: 'in_progress', message: '正在合成整集成片…', renderId: runningRender.id };
        return view;
      }
      const failedRender = project.media.listRenders(episode).find(r => r.digest === digest && r.state === 'failed');
      const shotMatch = failedRender?.error?.step?.match(/^shot:(\d+)$/);
      const hint = shotMatch
        ? `上次合成停在第 ${shotMatch[1]} 镜（${failedRender.error.message ?? ''}），先核对第 ${shotMatch[1]} 镜视频与配音，再`
        : '';
      next = { action: 'compose', key: 'compose:' + digest + (failedRender ? ':' + failedRender.id : ''), ...(shotMatch && { failedShot: Number(shotMatch[1]) }),
        instruction: hint + (plan.spec.directorPilot ? '沿用已保存的剪辑方案；没有方案时自动粗剪和混音，不额外传 cutPlan。' : '') + '调用 compose_episode，带 planId、episode、mode=final，等待完成或用 get_delivery 查询原渲染。' };
    } else {
      const history = project.media.reviewsFor([final.id]);
      const qc = project.lineage?.latestQcReceipt?.({ targetType:'delivery',targetId:final.id,profileId:final.inputs?.channelProfile });
      const matched = qc && qc.fileDigest === final.digest && qc.episode === episode;
      const available = fs.statSync(project.media.mediaPath(final.id), {throwIfNoEntry:false})?.isFile() === true;
      view.deliveryEvidence = { mediaId:final.id, renderId:final.inputs?.render, manifestDigest:digest,
        available, review:available ? history.at(-1)?.outcome ?? 'unverified' : 'unverified',
        qc:available && matched ? {receiptId:qc.id,verdict:qc.verdict,profile:qc.profileId} : 'unverified' };
      if (!available) {
        view.blockers.push(blocked('missing_media','本版成片文件缺失，请先核对原渲染记录。'));
        view.status = view.blockers.at(-1);
        return view;
      }
      // Adopting the cut settles what the agent could not verify; asking for another review would never end.
      const adopted = final.state === 'accepted' && history.at(-1)?.outcome !== 'pass';
      if (adopted || (history.at(-1)?.outcome === 'pass' && final.state !== 'rejected')) {
        const audienceGate = adopted ? { ready: true } : evaluateAudienceGate(project, final, { plan });
        if (!audienceGate.ready) {
          if (audienceGate.step === 'viewer_cut') {
            next = {
              action: 'audience_cut',
              key: 'audience-cut:' + final.id + ':' + audienceGate.planKey,
              mediaId: final.id,
              planKey: audienceGate.planKey,
              instruction: `匿名观众盲看发现 ${audienceGate.cuts?.length ?? 0} 处可安全剪除的拖沓片段。请先调用 compose_episode(episode=${episode}, action="viewer_cut", mediaId="${final.id}", audience={mode:"preview", planKey:"${audienceGate.planKey}"}) 零视频费试剪，再做 A/B 匿名对照。`
            };
          } else if (audienceGate.step === 'compare') {
            next = {
              action: 'audience_compare',
              key: 'audience-compare:' + final.id + ':' + audienceGate.previewMediaId,
              mediaId: final.id,
              compareMediaId: audienceGate.previewMediaId,
              instruction: `盲看试剪版已生成。请调用 inspect_review_media(episode=${episode}, mediaId="${final.id}", compareMediaId="${audienceGate.previewMediaId}", evidence="audience") 匿名完整对照 A/B 两版，再用 compose_episode(episode=${episode}, action="viewer_cut", mediaId="${final.id}", audience={mode:"compare", viewId, watched:"full", prefer, evidence}) 提交对照结论。`
            };
          } else {
            next = {
              action: 'audience_review',
              key: 'audience:' + final.id,
              mediaId: final.id,
              auditorIsolation: true,
              instruction: `整集成片已过技术审片，交付前须完成一次匿名观众盲看：先调用 inspect_review_media(episode=${episode}, mediaId="${final.id}", evidence="audience") 获取剥离元数据的匿名片完整观看，再用 compose_episode(episode=${episode}, action="viewer_cut", mediaId="${final.id}", audience={mode:"plan", viewId, watched:"full", story, emotion, issues}) 提交整片观众意见。`
            };
          }
        } else {
          if (!readOnly && oneClick && final.state === 'candidate') {
            project.media.decide(final.id, 'accepted', { actor: 'agent:one-click-auto', note: '一键成片：整集成片通过常规审片与匿名观众盲看，自动采纳交付' });
          }
          view.plan = readOnly ? { ...plan, state: 'completed', spec: { ...plan.spec, deliveryId: final.id } }
            : project.plans.setPlan(plan.id, { state: 'completed', spec: { ...plan.spec, deliveryId: final.id } }, { event: 'completed', detail: { mediaId: final.id } });
          const degradedCount = Array.isArray(plan.spec?.degradedShots) ? plan.spec.degradedShots.length : 0;
          view.status = {
            kind: 'done',
            message: degradedCount
              ? `整集已通过审片与盲看，成片在交付页（含 ${degradedCount} 镜超限择优兜底，请抽检）`
              : adopted ? '你已采纳本集成片，成片在交付页' : '整集已通过审片，成片在交付页',
            mediaId: final.id,
            ...(audienceGate.summary ? { audienceSummary: audienceGate.summary } : {}),
            ...(degradedCount ? { degradedShots: plan.spec.degradedShots } : {})
          };
          return view;
        }
      } else {
        const work = reviewWork(final, history, '整集成片');
        if (work.action && history.at(-1)?.outcome === 'pending')
          work.instruction += `若剩下的项目确实无法由你核验，不要重复审片，直接调用 complete_task(action="submit_for_review", type="media", versionId="${final.id}") 送审，由用户看片决定。`;
        if (final.state === 'rejected') view.blockers.push(blocked('review', '本版成片已退回，请修订对应镜头'));
        else if (work.blocked) view.blockers.push(work.blocked);
        else if (final.submitted && history.at(-1)?.outcome === 'pending') {
          // The agent has checked what it can and handed the cut over. What is left (usually sound) needs a person.
          const names = { visual: '画面', action: '动作', continuity: '衔接', pacing: '节奏', sound: '声音' };
          const open = Object.entries(history.at(-1).checks ?? {}).filter(([k, c]) => names[k] && c?.conclusion === 'unverified').map(([k]) => names[k]);
          view.blockers.push({ kind: 'waiting_author', reason: 'final_review', mediaId: final.id, unverified: open,
            message: `成片第 ${final.number} 版已送审，等你看片后采纳或退回`,
            ...(open.length && { nextStep: `Agent 未能核对：${open.join('、')}` }) });
        }
        else next = work;
      }
    }
  }
  const manualBlock = view.blockers.find(b => b.reason === 'manual_step_confirm');
  let parallelItems = [];
  if (maxParallel > 1 && readyItems.length > 0 && !globalBlock && !manualBlock) {
    const inFlight = rows.reduce((n, r) =>
      n + Number(Boolean(r.running)) + Number(Boolean(r.firstFrameRunning)) + Number(Boolean(r.lastFrameRunning)), 0);
    let remGenSlots = Math.max(0, maxParallel - inFlight);
    let remInitial = Math.max(0, (plan.spec.maxInitial ?? Infinity) - used.initial);
    let remRetakes = Math.max(0, (plan.spec.maxRetakes ?? Infinity) - used.retakes);
    let remEp = used.episodeMaxCalls != null ? Math.max(0, used.episodeMaxCalls - used.episodeCalls) : Infinity;
    let remTotal = used.totalMaxCalls != null ? Math.max(0, used.totalMaxCalls - used.totalCalls) : Infinity;
    const seenShots = new Set();
    const seenAssets = new Set();
    const seenGenIds = new Set();
    const rowById = new Map(rows.map(r => [r.id, r]));
    for (const item of readyItems) {
      if (parallelItems.length >= maxParallel) break;
      if (item.shot && seenShots.has(item.shot)) continue;
      if (item.action === 'prepare_reference') {
        const aKey = item.asset || item.preparation?.stepKey || item.key;
        if (seenAssets.has(aKey)) continue;
        seenAssets.add(aKey);
        parallelItems.push(item);
        if (item.shot) seenShots.add(item.shot);
        continue;
      }
      if (item.action === 'reconcile') {
        const gKey = item.generationId || item.key;
        if (seenGenIds.has(gKey)) continue;
        seenGenIds.add(gKey);
        parallelItems.push(item);
        if (item.shot) seenShots.add(item.shot);
        continue;
      }
      if (item.action === 'generate') {
        if (remGenSlots <= 0 || remEp <= 0 || remTotal <= 0) continue;
        const use = item.use ?? 'video';
        if (use === 'video') {
          const row = rowById.get(item.shot);
          const isRetake = (row?.planOrders ?? 0) > 0;
          if (isRetake ? remRetakes <= 0 : remInitial <= 0) continue;
          if (isRetake) remRetakes--;
          else remInitial--;
        }
        remGenSlots--;
        remEp--;
        remTotal--;
        parallelItems.push(item);
        if (item.shot) seenShots.add(item.shot);
        continue;
      }
      parallelItems.push(item);
      if (item.shot) seenShots.add(item.shot);
    }
    if (parallelItems.length > 0 && readyItems.includes(next)) {
      next = parallelItems[0];
    }
  }
  const formatNext = item => {
    const handed = reviewHandoffInstruction(project, item);
    const manualPrefix = (plan.spec.runnerMode === 'manual' && ['generate', 'review', 'voice'].includes(handed.action))
      ? '【手动逐镜模式】仅推进当前这一镜，审片通过后即停下等待用户确认采纳，严禁未经确认擅自拍下一镜。'
      : '';
    return {
      ...handed,
      ...(manualPrefix ? { manualMode: true, instruction: manualPrefix + handed.instruction } : {}),
      episode,
      planId: plan.id,
      ...(handed.action === 'review' ? { route: reviewRoute } : {})
    };
  };
  if (next && !globalBlock && !manualBlock) {
    view.next = formatNext(next);
    if (parallelItems.length > 1 && readyItems.includes(next)) {
      view.parallelNext = parallelItems.map(formatNext);
      view.maxParallel = maxParallel;
    }
    if (firstFrameBatchSize > 1 && plan.spec.runnerMode !== 'manual' && !awaitingSample && pd.batchPolicy !== 'force_single' && readyItems.length > 1) {
      let remEpBatch = used.episodeMaxCalls != null ? Math.max(0, used.episodeMaxCalls - used.episodeCalls) : Infinity;
      let remTotalBatch = used.totalMaxCalls != null ? Math.max(0, used.totalMaxCalls - used.totalCalls) : Infinity;
      const byUse = new Map();
      for (const item of readyItems) {
        if (item.action !== 'generate' || !['first_frame', 'last_frame'].includes(item.use) || item.feedback) continue;
        if (remEpBatch <= 0 || remTotalBatch <= 0) break;
        remEpBatch--;
        remTotalBatch--;
        if (!byUse.has(item.use)) byUse.set(item.use, []);
        byUse.get(item.use).push(item);
      }
      const batches = [];
      for (const [use, list] of byUse.entries()) {
        if (list.length < 2) continue;
        for (let i = 0; i < list.length && batches.length < maxParallel; i += firstFrameBatchSize) {
          const chunk = list.slice(i, i + firstFrameBatchSize);
          if (chunk.length < 2) break;
          const shots = chunk.map(x => x.shot);
          const seqs = chunk.map(x => x.seq);
          batches.push({
            action: 'generate_batch',
            use,
            episode,
            planId: plan.id,
            shots,
            seqs,
            shot: shots[0],
            seq: seqs[0],
            key: `batch:${use}:${shots.join(',')}:${fingerprint(chunk.map(x => x.key)).slice(0, 8)}`,
            scope: `batch:${use}:${shots.join(',')}`
          });
        }
      }
      if (batches.length > 0) {
        view.frameBatches = batches;
        view.maxParallel = maxParallel;
      }
    }
    if (reviewBatchSize > 1 && plan.spec.runnerMode !== 'manual' && !awaitingSample && pd.batchPolicy !== 'force_single' && readyItems.length > 1) {
      const reviewsByUse = new Map();
      for (const item of readyItems) {
        if (item.action !== 'review' || !item.mediaId || !item.shot || !['first_frame', 'last_frame', 'video'].includes(item.use)) continue;
        if (!reviewsByUse.has(item.use)) reviewsByUse.set(item.use, []);
        reviewsByUse.get(item.use).push(item);
      }
      const rBatches = [];
      for (const [use, list] of reviewsByUse.entries()) {
        if (list.length < 2) continue;
        for (let i = 0; i < list.length && rBatches.length < maxParallel; i += reviewBatchSize) {
          const chunk = list.slice(i, i + reviewBatchSize);
          if (chunk.length < 2) break;
          const shots = chunk.map(x => x.shot);
          const seqs = chunk.map(x => x.seq);
          const items = chunk.map(x => ({
            shot: x.shot,
            seq: x.seq,
            mediaId: x.mediaId,
            handoffFile: reviewHandoffFile(project, x.mediaId)
          }));
          rBatches.push({
            action: 'review_batch',
            use,
            episode,
            planId: plan.id,
            shots,
            seqs,
            mediaIds: chunk.map(x => x.mediaId),
            items,
            shot: shots[0],
            seq: seqs[0],
            auditorIsolation: true,
            route: reviewRoute,
            key: `review_batch:${use}:${chunk.map(x => x.mediaId).join(',')}:${fingerprint(chunk.map(x => x.key)).slice(0, 8)}`,
            scope: `review_batch:${use}:${shots.join(',')}`
          });
        }
      }
      if (rBatches.length > 0) {
        view.reviewBatches = rBatches;
        view.maxParallel = maxParallel;
      }
    }
    view.cursor = next.shot ? { id: next.shot, seq: next.seq } : null;
    view.status = { kind: 'waiting_claim', ...(next.timings && { reason: 'comic_timing', revisionId: boardRev }), message: (next.seq ? '第 ' + next.seq + ' 镜 · ' : '') + view.next.instruction };
  } else {
    const parkedShots = view.blockers.filter(b => b.seq != null);
    if (parkedShots.length > 0) {
      view.exceptionBatchSummary = buildExceptionBatchSummary(parkedShots.map(b => ({
        seq: b.seq,
        shotId: b.shot ?? null,
        mediaId: b.mediaId ?? null,
        reason: b.message ?? b.reason ?? '',
        recommendedAction: b.reason === 'needs_grant' || b.reason === 'quota_retake' ? 'grant_or_adopt_best' : 'adopt_best_or_regen'
      })));
    }
    view.status = {
      ...view.blockers[0],
      kind: view.blockers[0]?.kind || 'blocked',
      ...(view.exceptionBatchSummary?.count > 1 ? { batchSummary: view.exceptionBatchSummary.summary } : {})
    };
  }
  return view;
}
