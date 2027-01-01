// Unified read-only project status: collects where the project is stuck, waiting, in progress, or ready to act.
import { contentTarget, activeSlotCandidates } from '../../packages/project/index.js';
import { locate } from '../../packages/media/tools.js';
import { viewFor } from '../../packages/production/scene-look.js';
import { currentVideo, parkedShot, planDecision, nextPlanCall } from './tool-guidance.js';
import { readStoryboard } from './plan-storyboard.js';
import { cutSlot } from './cut-selection.js';
import { shotMediaImpact } from './change-impact.js';

const USE_LABEL = { first_frame: '首帧', last_frame: '尾帧', video: '视频', voice: '配音', portrait: '定妆照', sheet: '多视图', voice_sample: '声音样本' };
const SEVERITY_RANK = { blocked: 0, in_progress: 1, review: 2, waiting: 3, ready: 4 };
const PRIORITY_RANK = { high: 0, repairable: 1, normal: 2, low: 3 };

export function reviewPriorityFor(candidate, meta = null) {
  const latestReview = candidate?.reviews?.at(-1);
  const findings = latestReview?.findings?.length ? latestReview.findings : (meta?.findings ?? []);
  const hasRepair = Boolean(meta?.suggestedLocalRepair && Object.keys(meta.suggestedLocalRepair).length);
  const hasBlock = latestReview?.outcome === 'fail' || findings.some(f => f.level === 'block');
  const hasWarn = findings.some(f => f.level === 'warn') || meta?.continuityOk === false;
  const reviewPriority = hasBlock ? 'high' : hasRepair ? 'repairable' : hasWarn ? 'high' : latestReview?.outcome === 'pass' ? 'low' : 'normal';
  return {
    reviewPriority,
    ...(findings.length ? { findingCount: findings.length } : {}),
    ...(hasRepair ? { suggestedLocalRepair: meta.suggestedLocalRepair } : {})
  };
}

export function missingLocalTools(tools = locate()) {
  if (tools?.ffmpeg && tools?.ffprobe) return [];
  const message = !tools?.ffmpeg && !tools?.ffprobe
    ? '本机缺少 FFmpeg 与 ffprobe，无法在本机审片抽帧与合成成片；请安装 FFmpeg 或配置 OPENBACKLOT_FFMPEG / OPENBACKLOT_FFPROBE'
    : !tools?.ffmpeg
      ? '本机缺少 FFmpeg，无法在本机审片抽帧与合成成片'
      : '本机缺少 ffprobe，无法检测素材时长与音画参数';
  return [{ kind: 'tools', tool: !tools?.ffmpeg ? 'ffmpeg' : 'ffprobe', message }];
}

function candidateBlocker(base, candidate, label, project = null) {
  const outcome = candidate?.reviews?.at(-1)?.outcome;
  const meta = project && candidate?.digest ? (project.media?.measurement?.(candidate.digest, 'review-meta-1') ?? null) : null;
  const prio = reviewPriorityFor(candidate, meta);
  const repairDetail = !base.detail && prio.suggestedLocalRepair
    ? { detail: `机器检测到可微创修补项（${Object.keys(prio.suggestedLocalRepair).join('/')}），可优先本地修复或重点复核` }
    : {};
  if (outcome === 'fail') {
    return { ...base, ...prio, ...repairDetail, owner: 'agent', severity: 'blocked', reason: 'review_fail', summary: label + '审片未通过，需按意见返修' };
  }
  if (candidate?.submitted) {
    return { ...base, ...prio, ...repairDetail, owner: 'user', severity: 'review', reason: 'waiting_author', summary: label + '已送审，待你审核' };
  }
  if (outcome === 'pass') {
    return { ...base, ...prio, ...repairDetail, owner: 'agent', severity: 'review', reason: 'review_pass', summary: label + '审片通过，待送审或选用' };
  }
  return { ...base, ...prio, ...repairDetail, owner: 'agent', severity: 'review', reason: 'needs_review', summary: label + '有候选待审片' };
}

/**
 * 返回槽位中尚未被已采纳版本取代的最新候选。
 * 已采纳较新版本后，旧的未采纳（含曾失败）候选不再作为待审或返修阻塞。
 */
const latestPendingCandidate = (slot, extraFilter = () => true) => activeSlotCandidates(slot, extraFilter).at(-1) ?? null;

function summarizeBlockers(blockers, nextMessage) {
  const primary = blockers.filter(b => b.severity !== 'ready');
  const list = primary.length ? primary : (nextMessage ? [] : blockers);
  if (!list.length) return nextMessage || '全部制作步骤已完成。';
  const picked = [];
  let sawTailWait = false;
  for (const item of list) {
    if (item.reason === 'waiting_previous_tail') {
      if (sawTailWait) continue;
      sawTailWait = true;
    }
    picked.push(item.summary);
    if (picked.length >= 3) break;
  }
  const rest = list.length - picked.length;
  return picked.join('；') + (rest > 0 ? `（另有 ${rest} 项）` : '');
}

export function enrichProductionNext(projectId, activeView) {
  const p = activeView.plan;
  const st = activeView.status;
  const planNext = activeView.next;
  const href = '#/p/' + projectId + '/plan';
  const base = { kind: 'production_plan', key: p.id, episode: p.spec?.episode ?? null, href };
  if (p.state === 'draft') {
    const message = '本集已有草稿制作单「' + p.title + '」，需先确认授权与额度后启动。';
    const guidance = { owner: 'agent', message, tool: 'complete_task', args: { projectId, action: 'confirm_plan', planId: p.id } };
    return { ...base, label: '确认制作单', action: 'confirm_plan', message, guidance };
  }
  const decision = planDecision(activeView, projectId);
  if (decision) return { ...base, ...decision, message: st?.requiresDecision ? st.message : decision.guidance.message };
  const ready = nextPlanCall(activeView, projectId);
  if (ready && !parkedShot(activeView)) {
    const review = planNext?.action === 'review' ? {
      mediaId: planNext.mediaId, evidence: planNext.evidence, auditorIsolation: planNext.auditorIsolation,
      ...(planNext.route && {route:planNext.route}),
      ...(planNext.inspectionFile && {inspectionFile:planNext.inspectionFile})
    } : {};
    return { ...base, ...review, label: '继续制作', action: 'continue', message: ready.message, guidance: ready };
  }
  let owner = 'agent';
  let message = st?.message || ('继续制作计划「' + p.title + '」，按已确认的范围处理下一步。');
  const takeover = Boolean(activeView.runner?.enabled && activeView.runner?.error && planNext);
  if (takeover) {
    owner = 'agent';
    message = '后台续跑受阻，计划仍在运行并保留授权：由当前会话接管，' + (planNext.instruction || st?.message || '按计划的 next 执行当前步骤');
  } else if (planNext?.action === 'reconcile') {
    owner = 'agent';
    message = (planNext.seq ? (planNext.jobId ? '第 ' + planNext.seq + ' 镜已下单（任务 ' + planNext.jobId + '），正在核对原单' : '第 ' + planNext.seq + ' 镜有待核对或超时预留的原单') : st?.message) || '核对原任务结果';
  } else if (planNext?.action === 'prepare_reference') {
    owner = 'agent';
    message = planNext.instruction || st?.message || '准备本镜缺少的参考素材';
  } else if (st?.reason === 'calibration_required') {
    const text = st.message || '文字筹备已完成，请向用户确认开拍前定调。';
    return { kind: 'production_plan', key: p.id, episode: p.spec?.episode ?? null, label: '开拍前确认', action: 'confirm_plan', message: text, href,
      guidance: { owner: 'agent', message: text, tool: 'complete_task', args: { projectId, action: 'confirm_plan', planId: p.id } } };
  } else if (st?.kind === 'waiting_author' || st?.kind === 'waiting_host') {
    owner = 'user';
    message = [st.message, st.nextStep].filter(Boolean).join('。');
  } else if (st?.kind === 'blocked') {
    const parked = !planNext ? parkedShot({ ...activeView, plan: p }) : null;
    if (parked) {
      const text = `第 ${parked.seq} 镜的出片次数已用完：请向用户列出处理选项（择优采纳、追加次数、改稿或先跳过）。`;
      return { kind: 'production_plan', key: p.id, episode: p.spec?.episode ?? null, label: '选择处理方式', action: 'decide', message: text, href,
        guidance: { owner: 'agent', message: text, tool: 'complete_task', args: { projectId, ...parked.args } } };
    }
    const planConfirmable = ['PRIVACY_BLOCKED', 'manual_review'].includes(st?.reason);
    const agentCanFix = planConfirmable || st.preparation?.owner === 'agent'
      || st.reason === 'reconcile' || st.reason === 'stale_reserved';
    owner = agentCanFix ? 'agent' : 'user';
    message = [st.message, st.nextStep].filter(Boolean).join('。');
    if (planConfirmable) {
      const guidance = { owner: 'agent', message, tool: 'complete_task', args: { projectId, action: 'confirm_plan', planId: p.id } };
      return { kind: 'production_plan', key: p.id, episode: p.spec?.episode ?? null, label: '确认授权与审片配置', action: 'confirm_plan', message, href, guidance };
    }
  } else {
    owner = 'agent';
    message = st?.message || ('继续制作计划「' + p.title + '」，按已确认的范围处理下一步。');
  }
  const guidance = owner === 'agent'
    ? { owner: 'agent', message, tool: 'production_plan', args: { projectId, planId: p.id, action: 'status' } }
    : { owner: 'user', message, button: {
      label: '查看制作计划',
      send: '请打开作品 ' + projectId + ' 的制作计划「' + p.title + '」（' + p.id + '），处理当前阻塞：' + message
    } };
  return { kind: 'production_plan', key: p.id, episode: p.spec?.episode ?? null, label: '查看制作计划',
    action: st?.kind === 'blocked' ? 'blocked' : 'continue', message, href, guidance };
}

export function collectProjectStatus({ project, basePlan, openPlanViews = [], media, delivery, content, tools = locate(), feedbackHint = null }) {
  const pid = basePlan.projectId;
  const missing = missingLocalTools(tools);
  const byId = new Map();
  const add = item => {
    if (!item?.id) return;
    const prev = byId.get(item.id);
    if (!prev || SEVERITY_RANK[item.severity] < SEVERITY_RANK[prev.severity]) {
      byId.set(item.id, prev ? { ...prev, ...item } : item);
    } else {
      // Plan-level summaries can precede the slot scan without its order IDs.
      // Merge only matching orders, never a different generation on this slot.
      if (!prev.planId && item.planId) prev.planId = item.planId;
      if (prev.reason === item.reason && item.generationId &&
          (!prev.generationId || prev.generationId === item.generationId) &&
          (!prev.jobId || prev.jobId === item.jobId)) {
        prev.generationId = item.generationId;
        prev.jobId ??= item.jobId;
      }
    }
  };

  // 1. Text stages
  for (const s of basePlan.steps ?? []) {
    if (s.status === 'review') {
      const agentFix = Boolean(s.repair);
      const impactSummary = s.impactSummary;
      add({ id: 'content:' + s.key, scope: 'content', owner: agentFix ? 'agent' : 'user',
        severity: agentFix ? 'blocked' : 'review', reason: agentFix ? 'storyboard_errors' : 'waiting_author',
        title: s.label, summary: agentFix ? s.label + '有待修正错误，需 Agent 返修' : s.label + '待你审核',
        detail: agentFix ? `${s.repair.errors} 个错误、${s.repair.unresolved} 个待核验问题，待 Agent 复检` : (impactSummary ? `采纳此版${impactSummary}` : '对照后采纳或退回修改'),
        episode: s.episode ?? null, shot: null, seq: null, use: null, mediaId: null,
        versionId: s.review?.id ?? null, generationId: null, jobId: null, planId: null,
        href: s.review ? '#/p/' + pid + '/result/content/' + s.review.id : s.href });
    } else if (s.status === 'draft') {
      add({ id: 'content:' + s.key, scope: 'content', owner: 'agent', severity: 'waiting', reason: 'draft_content',
        title: s.label, summary: s.label + '已保存中间稿，待复检送审', detail: null,
        episode: s.episode ?? null, shot: null, seq: null, use: null, mediaId: null, versionId: null,
        generationId: null, jobId: null, planId: null, href: s.href });
    } else if (s.status === 'waiting') {
      add({ id: 'content:' + s.key, scope: 'content', owner: 'agent', severity: 'in_progress', reason: 'waiting_task',
        title: s.label, summary: s.label + '已派给 Agent，等待交稿', detail: null,
        episode: s.episode ?? null, shot: null, seq: null, use: null, mediaId: null, versionId: null,
        generationId: null, jobId: null, planId: null, href: s.href });
    } else if (s.status === 'todo' && s.kind !== 'original') {
      const target = contentTarget(s.kind, s.episode);
      const view = project.view(target);
      const latest = view.revisions.at(-1);
      if (!view.accepted && latest?.state === 'rejected') {
        add({ id: 'content:' + s.key, scope: 'content', owner: 'agent', severity: 'blocked', reason: 'rejected',
          title: s.label, summary: s.label + '上一稿已退回，待按意见重写', detail: latest.review?.note ?? null,
          episode: s.episode ?? null, shot: null, seq: null, use: null, mediaId: null, versionId: latest.id,
          generationId: null, jobId: null, planId: null, href: s.href });
      }
    }
  }

  // 2. Open production plans
  for (const view of openPlanViews) {
    const p = view.plan;
    const ep = p.spec?.episode ?? null;
    const st = view.status;
    const planHref = '#/p/' + pid + '/plan';
    if (p.state === 'paused') {
      add({ id: 'plan:' + p.id, scope: 'plan', owner: 'user', severity: 'blocked', reason: 'paused',
        title: '计划「' + p.title + '」', summary: '计划「' + p.title + '」已暂停' + (p.reason ? '（' + p.reason + '）' : ''),
        detail: '在制作单决定是否恢复', episode: ep, shot: null, seq: null, use: null, mediaId: null, versionId: null,
        generationId: null, jobId: null, planId: p.id, href: planHref });
      continue;
    }
    if (p.state === 'draft') {
      add({ id: 'plan:' + p.id, scope: 'plan', owner: 'user', severity: 'waiting', reason: 'draft',
        title: '计划「' + p.title + '」', summary: '计划「' + p.title + '」还是草稿，待你确认额度后开始',
        detail: null, episode: ep, shot: null, seq: null, use: null, mediaId: null, versionId: null,
        generationId: null, jobId: null, planId: p.id, href: planHref });
      continue;
    }
    if (p.state !== 'running') continue;

    if (view.runner?.enabled && view.runner?.error) {
      const isPolicy = view.runner.errorCode === 'DISPATCH_POLICY_EXCEEDED' || /exceeds plugin dispatch policy/i.test(view.runner.error);
      // The plan keeps running and keeps its allowance: the session at hand takes the work over.
      add({ id: 'plan:' + p.id + ':runner_error', scope: 'plan', owner: 'agent', severity: 'waiting', reason: 'runner_takeover',
        title: '计划「' + p.title + '」', summary: '计划「' + p.title + '」后台续跑受阻，待当前会话接管：' + view.runner.error,
        detail: isPolicy
          ? '可在当前对话让 Agent 直接领取待办接手；如需恢复后台续跑，请在「Cindy 插件 → OpenBacklot → 任务设置」调高派发权限上限后点击“重试当前步”'
          : '可在当前对话让 Agent 直接领取待办接手，或点击“重试当前步”恢复自动续跑',
        episode: ep, shot: null, seq: null, use: null, mediaId: null, versionId: null,
        generationId: null, jobId: null, planId: p.id, href: planHref });
    }

    for (const b of view.blockers ?? []) {
      const use = b.reason === 'voice' ? 'voice' : 'video';
      if (b.reason === 'sample_review') {
        add({ id: 'shot:' + ep + ':' + b.seq + ':sample', scope: 'shot', owner: 'user', severity: 'review', reason: 'sample_review',
          title: '第 ' + ep + ' 集 · 第 ' + b.seq + ' 镜试拍', summary: '第 ' + b.seq + ' 镜试拍已出片，待你确认',
          detail: '在制作单确认或退回试拍', episode: ep, shot: b.shot ?? null, seq: b.seq ?? null, use: 'video',
          mediaId: b.mediaId ?? null, versionId: null, generationId: null, jobId: null, planId: p.id, href: planHref });
        continue;
      }
      const isTail = b.reason === 'reference' && /尾帧/.test(b.message ?? '');
      const id = b.shot ? 'shot:' + ep + ':' + b.shot + ':' + use : 'plan:' + p.id + ':' + (b.reason ?? 'blocked') + ':' + (b.seq ?? '');
      add({ id, scope: b.shot ? 'shot' : 'plan',
        owner: isTail || b.reason === 'reconcile' || b.reason === 'stale_reserved' || b.preparation?.owner === 'agent' ? 'agent' : 'user',
        severity: isTail ? 'waiting' : 'blocked', reason: isTail ? 'waiting_previous_tail' : (b.reason ?? 'blocked'),
        title: b.seq ? '第 ' + ep + ' 集 · 第 ' + b.seq + ' 镜' : '计划「' + p.title + '」',
        summary: isTail && b.seq > 1 ? '第 ' + b.seq + ' 镜等待第 ' + (b.seq - 1) + ' 镜尾帧' : b.message,
        detail: b.nextStep ?? null, episode: ep, shot: b.shot ?? null, seq: b.seq ?? null, use: b.shot ? use : null,
        mediaId: b.mediaId ?? null, versionId: null, generationId: b.generationId ?? null, jobId: null, planId: p.id,
        href: b.seq ? '#/p/' + pid + '/board/' + ep : planHref });
    }
    if (view.next?.action === 'reconcile') {
      const n = view.next;
      const isStale = Boolean(n.stale || n.key?.startsWith('stale:'));
      add({ id: 'shot:' + ep + ':' + n.shot + ':video', scope: 'shot', owner: 'agent', severity: 'blocked',
        reason: isStale ? 'stale_reserved' : 'reconcile',
        title: '第 ' + ep + ' 集 · 第 ' + n.seq + ' 镜视频',
        summary: isStale ? '第 ' + n.seq + ' 镜预留未提交（超时）' : n.jobId ? '第 ' + n.seq + ' 镜已下单（任务 ' + n.jobId + '），正在核对原单' : '第 ' + n.seq + ' 镜待核对或释放预留',
        detail: n.instruction ?? '按原任务编号查询并登记结果，避免重复下单', episode: ep, shot: n.shot, seq: n.seq, use: 'video',
        mediaId: null, versionId: null, generationId: n.generationId ?? null, jobId: n.jobId ?? null, planId: p.id,
        href: '#/p/' + pid + '/board/' + ep });
    } else if (st?.kind === 'blocked' && !(view.blockers?.length)) {
      const seq = st.seq ?? view.cursor?.seq ?? null;
      const shotId = st.shot ?? view.cursor?.id ?? null;
      const agentCanFix = st.reason === 'reconcile' || st.reason === 'stale_reserved' || st.preparation?.owner === 'agent';
      const owner = agentCanFix ? 'agent' : 'user';
      add({ id: shotId ? 'shot:' + ep + ':' + shotId + ':video' : 'plan:' + p.id + ':blocked',
        scope: shotId ? 'shot' : 'plan', owner, severity: 'blocked', reason: st.reason ?? 'blocked',
        title: seq ? '第 ' + ep + ' 集 · 第 ' + seq + ' 镜' : '计划「' + p.title + '」',
        summary: st.message, detail: st.nextStep ?? null, episode: ep, shot: shotId, seq, use: shotId ? 'video' : null,
        mediaId: null, versionId: null, generationId: null, jobId: null, planId: p.id,
        href: seq ? '#/p/' + pid + '/board/' + ep : planHref });
    } else if (st?.kind === 'waiting_host') {
      add({ id: 'plan:' + p.id + ':host', scope: 'plan', owner: 'user', severity: 'blocked', reason: 'waiting_host',
        title: '计划「' + p.title + '」', summary: st.message, detail: st.nextStep ?? null,
        episode: ep, shot: null, seq: null, use: null, mediaId: null, versionId: null,
        generationId: null, jobId: null, planId: p.id, href: planHref });
    }
  }

  // 3. Asset media
  const portraitReady = new Set();
  const assetInFlight = new Set();
  const assetsDoc = content.accepted(project, 'assets');
  let assetList = assetsDoc?.value ?? [];
  if (assetsDoc) {
    try {
      const assetMedia = media.getAssetMedia({ projectId: pid });
      for (const a of assetMedia.assets ?? []) {
        if (a.uses?.portrait?.accepted) portraitReady.add(a.name);
        for (const use of ['portrait', 'sheet', 'voice_sample']) {
          const slot = a.uses?.[use];
          if (!slot) continue;
          const label = `设定「${a.name}」${USE_LABEL[use]}`;
          const base = { id: 'asset:' + a.name + ':' + use, scope: 'asset', asset: a.name, title: label, detail: null,
            episode: null, shot: null, seq: null, use, mediaId: null, versionId: null,
            generationId: null, jobId: null, planId: null, href: '#/p/' + pid + '/assets' };
          const unknown = slot.generations?.find(g => g.state === 'unknown');
          if (unknown) {
            if (use === 'portrait') assetInFlight.add(a.name);
            add({ ...base, owner: 'agent', severity: 'blocked', reason: 'reconcile', generationId: unknown.id, jobId: unknown.jobId ?? null,
              summary: label + '已下单（任务 ' + (unknown.jobId ?? '未登记') + '），正在核对原单' });
            continue;
          }
          const staleReserved = slot.generations?.find(g => g.stale);
          if (staleReserved) {
            add({ ...base, owner: 'agent', severity: 'blocked', reason: 'stale_reserved', generationId: staleReserved.id,
              summary: label + '预留未提交（超时）',
              detail: 'Agent 核对外部工具未下单后可调用 record_generation(action="release") 释放并退回记录；也可在工作台手动释放' });
            continue;
          }
          const running = slot.generations?.find(g => g.state === 'submitted' || (g.state === 'reserved' && !g.stale));
          if (running) {
            if (use === 'portrait') assetInFlight.add(a.name);
            add({ ...base, owner: 'agent', severity: 'in_progress', reason: 'in_progress', generationId: running.id, jobId: running.jobId ?? null,
              summary: label + '生成中' + (running.jobId ? '（任务 ' + running.jobId + '）' : '') });
            continue;
          }
          const candidate = latestPendingCandidate(slot);
          if (candidate) {
            if (use === 'portrait') assetInFlight.add(a.name);
            add(candidateBlocker({ ...base, mediaId: candidate.id }, candidate, label, project));
          } else if (use === 'sheet' && slot.accepted) {
            const acc = slot.versions?.find(v => v.id === slot.accepted);
            if (acc && acc.current === false) {
              add({ ...base, owner: 'agent', severity: 'waiting', reason: 'stale_sheet', mediaId: acc.id,
                summary: label + '基于旧定妆照，已过期' });
            }
          }
        }
      }
    } catch {}
  }

  // 4. Episode shots & delivery
  const episodeSet = new Set(
    (basePlan.steps ?? []).filter(s => s.kind === 'storyboard' && s.status === 'done').map(s => s.episode)
  );
  const runningDeliveryByEp = new Map();
  for (const view of openPlanViews) {
    const p = view.plan;
    if (p.template === 'delivery' && p.spec?.episode && p.spec?.boardRevision) {
      episodeSet.add(p.spec.episode);
      if (p.state === 'running') runningDeliveryByEp.set(p.spec.episode, p);
    }
  }
  const episodes = [...episodeSet].sort((a, b) => a - b);
  const multiEp = episodes.length > 1;

  if (episodes.length && missing.length) {
    add({ id: 'tools:ffmpeg', scope: 'tools', owner: 'user', severity: 'blocked', reason: 'tools',
      title: '本机媒体工具', summary: missing[0].message, detail: null,
      episode: null, shot: null, seq: null, use: null, mediaId: null, versionId: null,
      generationId: null, jobId: null, planId: null, href: '#/p/' + pid + '/settings' });
  }

  const assetsWithImages = (Array.isArray(assetList) ? assetList : []).map(a => ({
    ...a, image_media: portraitReady.has(a.name) ? 'accepted' : null
  }));
  const textFallbackMode = project.policy?.('assetPrepPolicy')?.missingRefMode === 'text_fallback';
  const missingRefGroups = new Map();

  for (const episode of episodes) {
    const activeDelivery = runningDeliveryByEp.get(episode) ?? null;
    const epPrefix = multiEp ? `第 ${episode} 集` : '';
    let listing, cut, boardShots = [];
    try {
      cut = delivery.getDelivery({ projectId: pid, episode });
      listing = media.getEpisodeMedia({ projectId: pid, episode, ...(activeDelivery && { planId: activeDelivery.id }) }, false);
      boardShots = readStoryboard(project, episode, activeDelivery?.id).shots;
    } catch { continue; }

    const boardById = new Map(boardShots.map(s => [s.id, s]));
    const shotBySeq = new Map(boardShots.map(s => [s.seq, s]));
    const shotViewById = new Map((listing.shots ?? []).map(s => [s.id, s]));
    const hasVideoFor = shotDef => {
      if (!shotDef) return false;
      const sv = shotViewById.get(shotDef.id);
      if (sv && currentVideo(sv)) return true;
      if (activeDelivery) return Boolean(cutSlot(project, episode, shotDef, 'video', activeDelivery).selected);
      return false;
    };

    for (const sv of listing.shots ?? []) {
      const seq = sv.seq;
      const shotDef = boardById.get(sv.id);
      const shotHref = '#/p/' + pid + '/board/' + episode;
      const shotTitle = `第 ${episode} 集 · 第 ${seq} 镜`;
      let videoActive = false;

      for (const use of ['video', 'first_frame', 'last_frame', 'voice']) {
        const slot = sv.uses?.[use];
        if (!slot) continue;
        const label = `${epPrefix}第 ${seq} 镜${use === 'video' ? '' : USE_LABEL[use]}`;
        const base = { id: `shot:${episode}:${sv.id}:${use}`, scope: 'shot', title: `${shotTitle}${USE_LABEL[use]}`,
          detail: null, episode, shot: sv.id, seq, use, mediaId: null, versionId: null,
          generationId: null, jobId: null, planId: activeDelivery?.id ?? null, href: shotHref };

        const unknown = slot.generations?.find(g => g.state === 'unknown');
        if (unknown) {
          if (use === 'video') videoActive = true;
          add({ ...base, owner: 'agent', severity: 'blocked', reason: 'reconcile', generationId: unknown.id, jobId: unknown.jobId ?? null,
            summary: `${label}已下单${unknown.jobId ? `（任务 ${unknown.jobId}）` : ''}，正在核对原单`,
            detail: '按原任务编号查询并登记结果，避免重复下单' });
          continue;
        }
        const staleReserved = slot.generations?.find(g => g.stale);
        if (staleReserved) {
          if (use === 'video') videoActive = true;
          add({ ...base, owner: 'agent', severity: 'blocked', reason: 'stale_reserved', generationId: staleReserved.id,
            summary: `${label}预留未提交（超时）`,
            detail: 'Agent 核对外部工具未下单后可调用 record_generation(action="release") 释放并退回自主额度；也可在工作台手动释放' });
          continue;
        }
        const running = slot.generations?.find(g => g.state === 'submitted' || (g.state === 'reserved' && !g.stale));
        if (running) {
          if (use === 'video') videoActive = true;
          add({ ...base, owner: 'agent', severity: 'in_progress', reason: 'in_progress', generationId: running.id, jobId: running.jobId ?? null,
            summary: `${label}生成中${running.jobId ? `（任务 ${running.jobId}）` : ''}` });
          continue;
        }
        if (use === 'first_frame' && !sv.shotOptions?.firstFrame) continue;
        const candidate = latestPendingCandidate(slot, v => v.current !== false);
        if (candidate) {
          if (use === 'video') videoActive = true;
          add(candidateBlocker({ ...base, mediaId: candidate.id }, candidate, label, project));
        } else if (['video', 'first_frame', 'voice'].includes(use) && slot.accepted && shotDef) {
          const acc = slot.versions?.find(v => v.id === slot.accepted);
          if (acc) {
            const impact = shotMediaImpact(project, episode, shotDef, acc, { boardShots });
            if (impact.reasons.length) {
              add({ ...base, owner: 'agent', severity: 'waiting', reason: 'stale_media', mediaId: acc.id,
                summary: `${label}已受改稿或素材更新影响，建议重拍或核对`,
                detail: impact.reasons.join('、') });
            }
          }
        }
      }

      if (!hasVideoFor(shotDef) && !videoActive) {
        const videoSlot = sv.uses?.video;
        const base = { id: `shot:${episode}:${sv.id}:video`, scope: 'shot', title: `${shotTitle}视频`,
          detail: null, episode, shot: sv.id, seq, use: 'video', mediaId: null, versionId: null,
          generationId: null, jobId: null, planId: activeDelivery?.id ?? null, href: shotHref };

        if (videoSlot?.budget && videoSlot.budget.remaining <= 0) {
          add({ ...base, owner: 'user', severity: 'blocked', reason: 'waiting_grant',
            summary: `${epPrefix}第 ${seq} 镜自主出片次数已用完（${videoSlot.budget.used} 次），需你追加授权` });
          continue;
        }
        if (!sv.hasCurrentPrevizVideo && shotDef?.first_frame_source === 'previous_tail') {
          const prev = shotBySeq.get(seq - 1);
          if (prev && !hasVideoFor(prev)) {
            add({ ...base, owner: 'agent', severity: 'waiting', reason: 'waiting_previous_tail',
              summary: `${epPrefix}第 ${seq} 镜等待第 ${seq - 1} 镜尾帧` });
            continue;
          }
        }
        let missingRef = null;
        if (shotDef && !textFallbackMode) {
          for (const name of new Set(shotDef.characters || [])) {
            if (!portraitReady.has(name)) { missingRef = { name, use: 'portrait', label: '定妆照' }; break; }
          }
          if (!missingRef) {
            const view = viewFor(assetsWithImages, shotDef);
            if (view?.chosen && !view.asset?.image_media) missingRef = { name: shotDef.scene + '·' + view.name, use: 'scene', label: '机位图' };
          }
        }
        if (missingRef) {
          const gKey = `${missingRef.use}:${missingRef.name}`;
          const grp = missingRefGroups.get(gKey) ?? { name: missingRef.name, use: missingRef.use, label: missingRef.label, episode, shots: [] };
          grp.shots.push(seq);
          missingRefGroups.set(gKey, grp);
          const assetAlreadyTracked = assetInFlight.has(missingRef.name);
          add({ ...base, owner: 'agent', severity: assetAlreadyTracked ? 'waiting' : 'blocked', reason: 'missing_reference',
            summary: `${epPrefix}第 ${seq} 镜${assetAlreadyTracked ? '等待' : '缺少已采纳的'}${missingRef.label}「${missingRef.name}」` });
          continue;
        }
        if (listing.routes?.video && !listing.routes.video.ok) {
          add({ ...base, owner: 'user', severity: 'blocked', reason: 'waiting_config',
            summary: `${epPrefix}第 ${seq} 镜缺少可用视频工具或权限：${listing.routes.video.reason ?? '未配置'}`,
            detail: listing.routes.video.nextStep ?? null });
        }
      }
    }

    // Delivery / render status
    const finalHref = '#/p/' + pid + '/final/' + episode;
    const epTitle = `第 ${episode} 集 · 成片交付`;
    const runningRender = cut.renders?.find(r => r.state === 'running');
    const finalCandidate = latestPendingCandidate(cut.slots?.final, v => v.upToDate !== false);
    const lastRender = cut.renders?.[0];

    if (runningRender) {
      add({ id: `delivery:${episode}:render`, scope: 'delivery', owner: 'agent', severity: 'in_progress', reason: 'render_running',
        title: epTitle, summary: `第 ${episode} 集正在合成${runningRender.label}（${runningRender.stepLabel}）`, detail: null,
        episode, shot: null, seq: null, use: 'final', mediaId: null, versionId: null,
        generationId: null, jobId: null, planId: activeDelivery?.id ?? null, href: finalHref });
    } else if (finalCandidate) {
      add(candidateBlocker({ id: `delivery:${episode}:final`, scope: 'delivery', title: epTitle, detail: null,
        episode, shot: null, seq: null, use: 'final', mediaId: finalCandidate.id, versionId: null,
        generationId: null, jobId: null, planId: activeDelivery?.id ?? null, href: finalHref }, finalCandidate, `第 ${episode} 集成片`, project));
    } else if (lastRender && ['failed', 'interrupted'].includes(lastRender.state) && lastRender.upToDate !== false
      && listing.shots?.every(hasVideoFor) && (!cut.delivered || cut.delivered.upToDate === false)) {
      // Only a failure of the current cut blocks, and retrying a local render is the Agent's job.
      add({ id: `delivery:${episode}:render`, scope: 'delivery', owner: 'agent', severity: 'blocked', reason: 'render_failed',
        title: epTitle, summary: `第 ${episode} 集合成停在「${lastRender.error?.stepLabel ?? lastRender.stepLabel}」：${lastRender.error?.message ?? '请检查后继续'}`,
        detail: '处理后可接着已完成的镜头继续合成', episode, shot: null, seq: null, use: 'final', mediaId: null, versionId: null,
        generationId: null, jobId: null, planId: activeDelivery?.id ?? null, href: finalHref });
    } else if ((!cut.delivered || cut.delivered.upToDate === false) && listing.shots?.length && listing.shots.every(hasVideoFor)) {
      add({ id: `delivery:${episode}:compose`, scope: 'delivery', owner: 'agent', severity: 'ready', reason: 'ready_to_compose',
        title: epTitle, summary: `第 ${episode} 集镜头视频已齐，可合成成片`, detail: null,
        episode, shot: null, seq: null, use: 'final', mediaId: null, versionId: null,
        generationId: null, jobId: null, planId: activeDelivery?.id ?? null, href: finalHref });
    }
  }

  if (feedbackHint?.summary) {
    add({ id: 'feedback:suggestions', scope: 'feedback', owner: 'user', severity: 'ready', reason: 'feedback_ready',
      title: '创作偏好整理', summary: feedbackHint.summary,
      detail: '在项目设置的“创作偏好”中确认、编辑或合并',
      episode: null, shot: null, seq: null, use: null, mediaId: null, versionId: null,
      generationId: null, jobId: null, planId: null, href: '#/p/' + pid + '/settings' });
  }

  const blockers = [...byId.values()].sort((a, b) =>
    (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9)
    || (PRIORITY_RANK[a.reviewPriority] ?? 2) - (PRIORITY_RANK[b.reviewPriority] ?? 2)
    || (a.episode ?? 0) - (b.episode ?? 0)
    || (a.seq ?? 0) - (b.seq ?? 0)
  );
  const missingAssets = [...missingRefGroups.values()].map(g => ({ ...g, count: g.shots.length }));
  const summary = summarizeBlockers(blockers, basePlan.next?.message);
  return { missing, blockers, summary, ...(missingAssets.length ? { missingAssets } : {}) };
}
