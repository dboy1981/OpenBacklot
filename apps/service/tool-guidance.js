// Read-only instructions attached to a tool receipt. Never dispatch a second tool here.
import { pendingWarnings, warningGuidance, WARNING_REPAIR } from './board-warnings.js';
import { parseSlot } from '../../packages/project/index.js';
import { currentVideo, shotStateOf, deliveryStateOf } from './production-state.js';
export { currentVideo };
import { handoffBlocked } from '../../packages/production/video-retry.js';
const agent = (message, tool) => ({ owner: 'agent', message, ...(tool && { tool }) });
const user = (message, button) => ({ owner: 'user', message, ...(button && { button }) });
const finished = message => ({ owner: 'done', message });
const projectStep = () => agent('制作单可查当前进度和待决定事项。', 'get_plan');
const inspectMedia = () => agent('检查这份素材的画面或声音，按实际证据登记审片结论。', 'inspect_review_media');

function call(message, tool, args) { return { ...agent(message, tool), args }; }
function compactPrep(prep) {
  if (!prep || typeof prep !== 'object') return prep;
  return {
    owner: prep.owner,
    message: prep.message,
    ...(prep.tool && { tool: prep.tool }),
    ...(prep.args && { args: prep.args }),
    ...(prep.decisionCall && { decisionCall: prep.decisionCall })
  };
}

export function candidateGuidance(scope, item) {
  const { projectId } = scope;
  const mediaId = item.id;
  const outcome = item.reviews?.at(-1)?.outcome;
  if (outcome === 'fail') {
    if (['image', 'video'].includes(item.kind) && scope.use) return call('本版审片未通过。可沿用本版素材和审片意见准备返修。', 'prepare_generation', { ...scope, repairMediaId: mediaId });
    return agent('这一版未通过，审片记录含失败依据。', scope.episode ? 'get_media' : undefined);
  }
  if (item.submitted) return user('这一版已经送审，请查看并决定采纳或退回。', {
    label: '审核这一版', send: '请打开作品 ' + projectId + ' 的素材版本 ' + mediaId + ' 供我审核。'
  });
  if (outcome === 'pass') return call('这一版审片通过；同批版本可用 items 或 versionIds 合并送审。', 'complete_task', { projectId, action: 'submit_for_review', type: 'media', versionId: mediaId });
  return call('检查这版素材，按实际证据登记审片结论。', 'inspect_review_media',
    { projectId, mediaId, evidence: outcome === 'pending' ? 'followup' : 'blind' });
}

export function shotStep(args, r, state = shotStateOf(r)) {
  const scope = { projectId:args.projectId, episode:args.episode, shot:r.id ?? args.shot, ...(args.planId && {planId:args.planId}) };
  const {kind, use, orders, candidate} = state;
  if (kind === 'reference') {
    const prep = compactPrep(r.preparation);
    return orders.length ? {...prep, message:prep.message + '。镜头另有原订单，按原编号核对，勿重复下单。',
      existingOrders:orders.map(g => ({generationId:g.id,jobId:g.jobId}))} : prep;
  }
  if (kind === 'order') {
    const order = orders[0];
    return {...generation({generation:order}),generationId:order.id,jobId:order.jobId};
  }
  if (kind === 'accepted') return call('这一镜已有可用视频，定位本集下一镜或交付。','get_plan',{projectId:scope.projectId});
  if (kind === 'previz' || state.optionalPreviz) {
    const label = use === 'video' ? '视频' : '首帧';
    const message = state.optionalPreviz
      ? '本镜多版未通过。可按失败证据判断是否需要本地 Blender 白模预演，也可直接准备拍摄。'
      : '本项目已开启' + label + '白模。可读取本地 Blender 工具，挂载后准备生成。';
    if (!args.includePrevizKit) return call(message,'get_media',{...scope,scope:'shot',includePrevizKit:true});
    if (!state.optionalPreviz) return agent(message);
  }
  if (candidate) return candidateGuidance({...scope,use},candidate);
  return call('第 ' + (r.seq ?? scope.shot) + ' 镜可准备' + (use === 'video' ? '视频' : '首帧') + '，执行前核对素材和授权。','prepare_generation',{...scope,use});
}

function currentStep(r) {
  if (r.reconcileQueue?.length) {
    const first = r.reconcileQueue[0];
    if (first.kind === 'generation' && ['interrupted_reserved', 'stale_reserved'].includes(first.status)) {
      return agent(`检测到中断未提交预留（${first.generationId}），先核对是否已下单；未下单则用 record_generation(action="release") 释放额度并继续。`, 'record_generation');
    }
    if (first.kind === 'generation' && first.status === 'submitted' && first.slotHasResult) {
      return agent(`这个位置在这一单（${first.jobId || first.generationId}）之后已经有交回的版本，它多半是重复下单：按原编号查一次，有结果就用原 generationId 作为另一版交回，供应商确认失败就带 providerFailed=true 登记 failed，查不到登记 unknown；不要为它再下单，也不必等它，登记后继续制作单。`, 'record_generation');
    }
    if (first.kind === 'generation' && ['submitted', 'unknown'].includes(first.status)) {
      return agent(`有在途/待核对生成任务（${first.jobId || first.generationId}），先按原任务编号查询并交回，严禁重复下单。`);
    }
  }
  const n = r.next;
  if (n?.guidance) return n.guidance;
  if (n?.kind && n?.message) {
    const args = {projectId:r.projectId, kind:n.kind, ...(n.episode && {episode:n.episode})};
    if (n.action === 'waiting') return call(n.message, 'manage_tasks', {action:'list', projectId:r.projectId});
    if (n.action === 'todo' || n.action === 'draft') return call(n.message, 'get_writing_guide', args);
  }
  if (n?.message) return agent(n.message);
  const plan = r.productionPlans?.find(p => ['running','paused','draft'].includes(p.state));
  if (plan?.state === 'draft' && r.projectId) {
    return call('已有草稿制作单「' + plan.title + '」。请先确认范围和授权后再启动。', 'complete_task', { projectId: r.projectId, action: 'confirm_plan', planId: plan.id });
  }
  if (plan) return agent('读取当前制作计划，按其状态和授权范围继续。', 'production_plan');
  return agent('查看目标集的交付清单，确认成片或当前缺项。', 'compose_episode');
}

function boardFollowup(r, args = {}) {
  const remaining = pendingWarnings(r.checks, { includeAdvisory: true });
  if (!remaining.length || r.checks.errors?.length) return null;
  return warningGuidance(r.projectId ?? args.projectId, r.episode ?? args.episode, r.revisionId ?? r.id ?? r.accepted?.id ?? r.revision?.id, remaining, args.assetsRevisionId);
}
function saved(r) {
  if (r.kind === 'trial') return r.guidance;
  const followup = boardFollowup(r);
  if (followup) return followup;
  if (r.autoApproved) {
    return call('本稿已通过规则检查并自动采纳，可查制作进度。', 'get_plan', { projectId: r.projectId });
  }
  if (r.checks?.errors?.length) return agent(r.next || '按返回的镜号和错误返修，复检通过再送审。');
  return agent('已保存本版。仍在修订就继续保存；本轮定稿后用 complete_task 提交这一版审核（同批多项可用 items 或 versionIds 合并为一张卡，一次只弹一张卡）。');
}

function mediaWait(slot) {
  const w = slot?.waiting;
  if (!w) return null;
  const message = [w.message, w.nextStep].filter(Boolean).join('。');
  if (w.reason === 'waiting_author') return agent('核对目标素材的版本和审片证据，准备好后引导审核。', 'inspect_review_media');
  if (['waiting_grant','waiting_config','waiting_portrait'].includes(w.reason)) return user(message);
  return agent(message);
}

const PARK_REASONS = ['needs_grant', 'quota_retake'];
// The shot of a running per-shot plan that ran out of attempts and waits for the user's choice.
export function parkedShot(r) {
  const hit = (r.blockers ?? []).find(b => PARK_REASONS.includes(b.reason) && b.shot)
    ?? (r.status?.kind === 'blocked' && PARK_REASONS.includes(r.status.reason) && (r.status.shot ?? r.cursor?.id)
      ? { ...r.status, shot: r.status.shot ?? r.cursor.id, seq: r.status.seq ?? r.cursor?.seq } : null);
  if (!hit || !r.plan?.spec?.episode) return null;
  return { seq: hit.seq, shot: hit.shot, reason: hit.reason, args: { action: 'show_choices', episode: r.plan.spec.episode, shot: hit.shot, planId: r.plan.id } };
}

// Both entry points must show the same decision, including on a fresh conversation.
export function planDecision({ plan, status }, projectId) {
  const planId = plan.id;
  if (plan.state === 'paused') {
    return { label: '继续制作', action: 'continue', guidance: user('制作单「' + plan.title + '」已暂停。回复“继续”即可恢复，已完成的镜头会保留。', {
      label: '继续这张制作单', send: '我确认恢复制作单「' + plan.title + '」，沿用原额度和已确认的模型。请调用 production_plan(projectId="' +
        projectId + '", planId="' + planId + '", action="confirm", controlAction="resume")，传入我的原话和新操作编号。'
    }) };
  }
  if (plan.state !== 'running' || !projectId) return null;
  if (status?.requiresDecision) return { action: 'confirm_plan', label: '确认分镜改法', guidance:
    call('同一问题已修订两次。展示分镜问题和处理选项，等待用户决定，勿自行放行。', 'complete_task',
      { projectId, planId, action: 'confirm_plan' }) };
  if (status?.reason === 'sample_review' && status.mediaId) return { action: 'confirm_plan', label: '审核试拍', guidance:
    call('在对话里展示第 ' + status.seq + ' 镜试拍卡，等待用户看片后选择继续或重拍。', 'complete_task',
      { projectId, planId, action: 'confirm_plan' }) };
  if (status?.mediaId && ['animatic_review', 'manual_step_confirm'].includes(status.reason)) {
    const label = status.reason === 'animatic_review' ? '审核动态故事板预演' : '审核当前镜头';
    return { action: 'submit_for_review', label, guidance:
      call('在对话中请用户' + label + '。采纳后再继续制作。', 'complete_task',
        { projectId, action: 'submit_for_review', items: [{ type: 'media', versionId: status.mediaId }] }) };
  }
  return null;
}

// Point to safe read/prepare calls only. Reservations still need a separate operation ID.
export function nextPlanCall({ plan, next, parallelNext, status, runner }, projectId) {
  if (!projectId || plan.state !== 'running' || !next || runner?.enabled || status?.requiresDecision ||
      ['blocked', 'waiting_author', 'waiting_host'].includes(status?.kind)) return null;
  const episode = next.episode ?? plan.spec?.episode;
  const isShotExec = ['generate', 'repair'].includes(next.action) || (!next.action && Boolean(next.shot) && ['video', 'first_frame', 'last_frame'].includes(next.use));
  const parallelReady = Array.isArray(parallelNext) && parallelNext.length > 1
    ? parallelNext.filter(p => ['generate', 'review', 'reconcile', 'local_motion', 'web_motion', 'voice'].includes(p.action))
    : [];
  const parallelSeqs = parallelReady.map(p => p.seq != null ? `第 ${p.seq} 镜` : p.shot).filter(Boolean).join('、');
  const stay = runner?.mode === 'chat'
    ? (parallelReady.length > 1
      ? ` 独立镜头并发窗口已开放（当前可并行 ${parallelReady.length} 镜：${parallelSeqs}）：可同时为这些不依赖上一镜尾帧的镜头并发派发短上下文子 Agent（每镜各自完成 prepare_generation、record_generation(reserve)、下单、wait_result、attach_media 与审片，仅回 ≤250 字 JSON，主会话勿 Read 抽帧图或原地轮询），依赖上一镜尾帧的镜头仍按序等待；批完刷新制作单继续。`
      : isShotExec
        ? ' 逐镜隔离执行：受制作单游标顺序约束，优先按 3–4 镜一组委派给单个独立短上下文子 Agent 串行完成下单、wait_result 等待、交片与审片（勿为后序镜提前并行预留以免撞 PLAN_CURSOR；每批仅回 ≤300 字 JSON 回执，主会话勿 Read 抽帧图或原地轮询），批完再刷新制作单继续下一步，直至需要用户决定。'
        : ' 在当前对话完成后刷新制作单，继续下一步，直至需要用户决定。')
    : '';
  if (plan.spec?.directorPilot && next.action === 'repair' && next.tool === 'attach_media' && next.args?.localRepair?.autoTrim)
    return call(next.instruction + stay, 'attach_media', { ...next.args, projectId, planId: plan.id });
  if (plan.spec?.motionComic && next.action === 'local_motion')
    return call(next.instruction + stay, 'attach_media', { ...next.args, projectId });
  if (next.action === 'web_motion' && next.tool === 'attach_media' && next.args)
    return call(next.instruction + stay, 'attach_media', { ...next.args, projectId });
  if ((plan.spec?.directorPilot || plan.spec?.motionComic) && ['animatic', 'compose'].includes(next.action))
    return call(next.instruction + stay, 'compose_episode', { projectId, episode, planId: plan.id, wait: 120,
      ...(next.action === 'animatic' ? { mode: 'preview', animatic: true } : { mode: 'final' }) });
  if (next.action === 'review' && next.mediaId) {
    if (next.inspectionFile) return agent(next.instruction);
    return call(next.instruction, 'inspect_review_media', {projectId, mediaId:next.mediaId, evidence:next.evidence ?? 'blind'});
  }
  if (next.action === 'audience_review' && episode && next.mediaId)
    return call(next.instruction + stay, 'inspect_review_media', { projectId, episode, mediaId: next.mediaId, evidence: 'audience' });
  if (next.action === 'audience_cut' && episode && next.mediaId && next.planKey)
    return call(next.instruction + stay, 'compose_episode', { projectId, episode, action: 'viewer_cut', mediaId: next.mediaId, audience: { mode: 'preview', planKey: next.planKey } });
  if (next.action === 'audience_compare' && episode && next.mediaId && next.compareMediaId)
    return call(next.instruction + stay, 'inspect_review_media', { projectId, episode, mediaId: next.mediaId, compareMediaId: next.compareMediaId, evidence: 'audience' });
  if (next.action === 'gate' && next.args) return call('先核对第 ' + next.seq + ' 镜的文字检查，通过后继续。', 'inspect_stage', { ...next.args, projectId });
  if (next.action === 'prepare_reference' && next.tool && next.args && next.preparation?.owner === 'agent') {
    const batchTip = runner?.mode === 'chat'
      ? ' 多张设定图或场景机位视图优先按 3–4 张合批委派给 1–2 个独立短上下文子 Agent 完成生图、交回与盲审（仅回 ≤250 字 JSON），避免单张拆十余个子 Agent 频繁唤醒重上下文主会话。'
      : '';
    return call(next.instruction + batchTip + stay, next.tool, { ...next.args, projectId });
  }
  if (next.revisionId && (status?.reason === 'warning_review' || next.issues?.[0]?.warningId))
    return warningGuidance(projectId, episode, next.revisionId, next.issues, next.assetsRevisionId);
  if (status?.reason === 'pre_shoot_repair' && next.revisionId && next.seq != null) {
    const issue = next.issues?.find(i => i.seq === next.seq);
    return call('读取第 ' + next.seq + ' 镜，按原意修订并复检。' + (issue?.message ?? '') + stay, 'get_content',
      { projectId, kind: 'storyboard', revisionId: next.revisionId, mode: 'slice', shot: next.shot ?? next.seq, includeChecks: true });
  }
  if ((next.action === 'generate' || !next.action) && episode && next.shot && ['video', 'first_frame', 'last_frame'].includes(next.use)) {
    if (next.needsPreviz) return call('先准备第 ' + next.seq + ' 镜的白模预演，挂载后再准备出片。' + stay, 'get_media',
      { projectId, scope: 'shot', episode, shot: next.shot, includePrevizKit: true });
    return call('准备第 ' + next.seq + ' 镜的' + ({ video: '视频', first_frame: '首帧', last_frame: '尾帧' })[next.use] + '。' +
      (next.instruction ?? '') + (next.sampleNote ? ' 用户的重拍意见为「' + next.sampleNote + '」。' : '') + stay, 'prepare_generation',
      { projectId, planId: plan.id, episode, shot: next.shot, use: next.use, ...(next.repairMediaId && { repairMediaId: next.repairMediaId }) });
  }
  return null;
}

function planStep(r, args = {}) {
  const pid = r.plan?.projectId || r.projectId || args.projectId;
  if (r.chainedPlan?.id && pid) {
    return call(`已自动接续启动下一计划「${r.chainedPlan.title}」，可查当前状态。`, 'production_plan', { projectId: pid, planId: r.chainedPlan.id, action: 'status' });
  }
  if (!r.plan) {
    const active = r.plans?.find(p => ['running','paused','draft'].includes(p.plan?.state));
    return active ? planStep({ ...active, projectId: active.projectId || r.projectId }, args) : projectStep();
  }
  if (['cancelled','completed'].includes(r.plan.state)) {
    const degraded = r.plan.spec?.degradedShots ?? [];
    if (r.plan.state === 'completed' && degraded.length) {
      const seqs = degraded.map(d => d.seq).join('、');
      return finished(`「${r.plan.title}」已完成交付。第 ${seqs} 镜因达重试或预算上限已自动择优兜底，建议交付前抽检。`);
    }
    return finished(r.status?.message || '本次计划已结束。');
  }
  if (r.plan.state === 'draft') {
    return pid
      ? call('制作单处于草稿待启动状态。请获取范围和授权选项并在对话中向用户确认。', 'complete_task', { projectId: pid, action: 'confirm_plan', ...(r.plan.id && { planId: r.plan.id }) })
      : user('查看计划的试拍范围与额度，确认后在制作单开始。');
  }
  if (r.status?.reason === 'comic_timing')
    return call(r.status.message, 'get_content', { projectId: pid, kind: 'revision', revisionId: r.status.revisionId });
  const decision = planDecision(r, pid);
  if (decision) return decision.guidance;
  const ready = nextPlanCall(r, pid);
  if (ready && !parkedShot(r)) return ready;
  if (r.blockers?.some(b => ['PRIVACY_BLOCKED', 'manual_review'].includes(b.reason)) && pid) {
    return call('当前计划被外发授权或人工复核阻断。请获取处理选项并在对话中向用户确认。', 'complete_task', { projectId: pid, action: 'confirm_plan', ...(r.plan.id && { planId: r.plan.id }) });
  }
  if (r.status?.reason === 'calibration_required' && pid) {
    return call('筹备已完成，开拍前的模型、造型、音色与机位等待用户确认。', 'complete_task', { projectId: pid, action: 'confirm_plan', ...(r.plan.id && { planId: r.plan.id }) });
  }
  if (!r.next && r.status?.preparation) return compactPrep(r.status.preparation);
  if (r.runner?.enabled && r.runner?.error) {
    const queuedStep = r.steps?.find(s => s.state === 'queued' && s.task?.id);
    if (queuedStep && pid) {
      return call(`后台自动续跑受阻（${r.runner.error}）。当前会话可接手「${queuedStep.label}」。`, 'manage_tasks', { action: 'claim', projectId: pid, taskId: queuedStep.task.id, takeover: true });
    }
    if (r.next) {
      return agent(`后台自动续跑当前受阻（${r.runner.error}），当前步骤可由本会话接手。`, r.next.action === 'claim' || /claim_task|manage_tasks/i.test(r.next.instruction || '') ? 'manage_tasks' : undefined);
    }
    return user(`自动续跑受阻：${r.runner.error}。可在当前对话让 Agent 直接接手待办，或在工作台点击“重试当前步”。`);
  }
  const parked = r.plan.state === 'running' && pid ? parkedShot(r) : null;
  if (r.next) {
    // Run in the conversation that started it: finish this step and take the next one, here.
    const stay = r.runner?.mode === 'chat' ? ' 本制作单由当前对话编排，状态可随时刷新；受游标顺序约束的逐镜出图/出片、wait_result 等待与审片优先按 3–4 镜一组委派给单个短上下文子 Agent 串行批跑（勿提前并行预留后序镜，仅回精简回执，主会话勿读帧图或原地轮询）。' : '';
    const step = ready ?? agent((r.next.instruction || r.status?.nextStep || r.status?.message || '按本计划返回的 next 执行下一步。') + stay);
    return parked ? { ...step, message: step.message + ` 另外，第 ${parked.seq} 镜的出片次数已用完并停靠：先按上面的步骤继续其他镜头，没有可继续的步骤或本轮结束前，调用一次 complete_task(action="show_choices") 请用户为它选择处理方式。`,
      decisionCall: { tool: 'complete_task', args: { projectId: pid, ...parked.args } } } : step;
  }
  if (parked) return call(`第 ${parked.seq} 镜的出片次数已用完。可选择优采纳、追加次数、改稿或先跳过。`, 'complete_task', { projectId: pid, ...parked.args });
  if (['blocked','waiting_author','needs_grant','waiting_config'].includes(r.status?.kind)) return user(r.status.nextStep || r.status.message);
  return agent(r.status?.nextStep || r.status?.message || '读回本计划的状态。', 'production_plan');
}

function cardDecision(card) {
  if (!card || card.state !== 'candidate') return projectStep();
  if (card.items?.length > 1) {
    return user('已送审全部 ' + card.items.length + ' 项候选。请用 1–3 句简明总结要点，并附上控制台链接供用户查看、审阅或剪辑，等待用户决定。', {
      label: '全部采纳（' + card.items.length + ' 项）',
      send: '请采纳《' + card.projectTitle + '》' + card.title + '（版本 ' + (card.versionIds || card.items.map(i => i.versionId)).join('、') + '），并核对下一步。'
    });
  }
  return user('已送审' + card.title + '。请用 1–3 句简明总结要点，并附上控制台链接供用户查看、审阅或剪辑，等待用户决定。', {
    label: '采纳' + card.title,
    send: '请采纳《' + card.projectTitle + '》' + card.title + '（版本 ' + card.versionId + '），并核对下一步。'
  });
}

function generation(r, cindyHost) {
  const g = r.generation || {};
  if (['failed', 'released'].includes(g.state) && handoffBlocked(g.reason)) {
    return user('这一单没有下单，也不占出片次数：卡在把参考图交给出片工具的文件授权上。需要用户在对话里允许一次。', {
      label: '允许交接参考图并重试',
      send: cindyHost
        ? '我允许把这部作品已采纳的参考图交给出片工具。请用 ghost_call(grant_only=true, attachments=[本作品已采纳的参考图路径]) 一次性交接整批文件，我确认后重试这一镜；交接通过前不要下单。'
        : '我允许把这一镜需要的已采纳参考图交给选定的出片工具。请按当前平台的授权流程交接文件，交接成功后再重试这一镜。'
    });
  }
  if (g.state === 'reserved' && (r.replayed || g.replayed))
    return agent('这是已有预留 ' + g.id + '，先核对生成工具的原订单。查清前勿下单。');
  if (g.state === 'succeeded' && g.media)
    return call('原订单已经交片，直接检查已有结果。','inspect_review_media',{projectId:r.projectId,mediaId:g.media});
  switch (g.state) {
    case 'reserved': return g.stale
      ? agent('这次预留已超时且未登记任务编号。核对外部工具未下单后，可直接调用 record_generation(action="release", generationId="' + g.id + '") 释放预留并退回自主额度；若已下单则补记 jobId。', 'record_generation')
      : agent(g.capability === 'video' && g.inputs?.requestKey
        ? '先核对是否已下单，未提交才按选定稿生成。登记原 jobId 时附 submission，确实照发才填 asPrepared=true。'
        : '核对本次预留是否已下单。尚未提交才调用所选生成工具；已下单则登记原任务编号。');
    case 'unknown':
    case 'submitted':
      if (r.waitCall) return agent('原通道支持 wait_result 时按 waitCall.args 等待并下载，完成后用 attach_media 传 waitCall.attach 和 waitResult。超时只续查原单，旧通道用 poll_result。');
      return agent('用原生成工具查询本单' + (g.jobId ? ' ' + g.jobId : '') + '，交片或登记失败时使用原 generationId，若终态回报 tokenReceipt 一并传入。结果待核对期间不要重复下单。' +
      (g.capability === 'image' ? 'attach_media 带 generationId，用 url 传 HTTPS 原图或 path 传作品目录、下载目录或临时目录的绝对路径，勿传媒体 URI。' : ''));
    case 'failed': return agent('读取本单失败原因及剩余额度，按原授权决定能否修正后再试。');
    case 'released': return finished('本次预留已释放。');
    default: return agent('核对本单已有的文件和登记状态。');
  }
}

// 原片上确认过的动作被这一版剪掉时，先改剪辑再看片：入出点挪一下就能救回来，用不着重拍。
function withCutCheck(name, r, guidance) {
  if (name !== 'compose_episode' || !guidance) return guidance;
  const checks = r.cutCheck ? [r.cutCheck] : r.cutChecks ?? [];
  const lost = checks.reduce((n, c) => n + c.problems, 0);
  if (!lost) return guidance;
  const where = r.cutCheck ? 'cutCheck' : 'cutChecks';
  // 已采纳的成片不替用户改：只把事实摆出来。
  const settled = checks.every(c => c.accepted || !c.problems);
  return { ...guidance, message: `有 ${lost} 条在原片确认过的动作没有完整进${settled ? '已采纳的成片' : '这一版'}，见 ${where}。` +
    (settled ? '要不要重剪由用户决定。' : '能改入出点的先按 fix 改剪辑，不用重拍。') + (guidance.message ?? '') };
}

export function receiptGuidance(name, args, r, { cindyHost = false } = {}) {
  if (name === 'complete_task') {
    if (r.choiceCard) {
      const link = r.workbench?.url ? '附上控制台链接（workbench.url）。' : '';
      const writingNote = r.mayContinueWriting ? '等待用户回复期间可继续大纲、剧本等不花钱的文字筹备，确认前不要出图或出片。' : '';
      return { owner: 'user', message: '在对话中简明列出 choiceCard 的选项、范围与授权要求，等待用户明确回复。' + link + writingNote };
    }
    if (r.resultCard?.state === 'candidate') {
      if (r.guidance?.message) {
        return { ...r.guidance, message: r.guidance.message + ' 附上控制台链接（resultCard.workbench.url）。' };
      }
      const decision = cardDecision(r.resultCard);
      const issues = (r.resultCard.items ?? [r.resultCard]).some(item => item.reviewIssues?.total);
      const warning = issues ? '先说明未通过的检查，请用户决定退回修改或明确确认保留。送审和普通采纳均不代表同意跳过检查或开拍。' : '';
      return { ...decision, owner: 'user', message: warning + '用 1–3 句简明总结候选要点（勿贴长文稿），附上控制台链接（resultCard.workbench.url）供用户查看详情、审阅或剪辑。等待用户回复或控制台决定，勿自行采纳。' };
    }
  }
  const guidance = withCutCheck(name, r, nextFor(name, args, r, cindyHost));
  if (!guidance || guidance.owner !== 'user' || guidance.button || guidance.options?.length || guidance.decisionCall || r.choiceCard || name === 'open_workbench') return guidance;
  const where = [args.projectId && '作品 ' + args.projectId, args.episode && '第 ' + args.episode + ' 集', args.shot && '镜头 ' + args.shot, args.asset, args.planId && '计划 ' + args.planId].filter(Boolean).join(' · ');
  return { ...guidance, button: { label:'查看处理选项', send: '请帮我处理' + (where || '当前步骤') + '的这个问题：' + guidance.message + '。先核对可用方案，打开相应的审核或设置入口。' }};
}

function publishGuidance(args, r) {
  const mode = args?.publish?.mode || 'status';
  if (mode === 'platforms') {
    return finished('已列出国内与海外支持的发布平台规格与默认通道。用 publish.mode="prepare" 生成带大字封面的本机发行包。');
  }
  if (mode === 'matrix') {
    return finished(`已汇总全作品发布矩阵（共 ${r?.totals?.episodes ?? 0} 集/工程，已发布 ${r?.totals?.published ?? 0} 条，总播放 ${r?.totals?.views ?? 0}）。`);
  }
  if (mode === 'regenerate_cover' && r?.pack) {
    return finished(`已重新生成 ${r.pack.platformName || r.pack.platform} 发行包（${r.pack.id}）封面图（风格：${r.coverRender?.style || 'raw'}）。`);
  }
  if (mode === 'delete_pack' && r?.deleted) {
    return finished(`已删除发行包（${r.packId}）及其本地发布目录（原母版视频未改动）。`);
  }
  if (mode === 'stage_upload' && r?.staged) {
    return agent(`已将发行包（${r.packId}）零拷贝暂存到已授权工作区（${r.stageDir}）。请立即将 videoPath / coverPath 传入浏览器上传控件；上传成功后调 publish.mode="unstage_upload" 清理临时目录，并继续按 browserHandoff.formGuide 填完整个发布表单。`, 'compose_episode');
  }
  if (mode === 'unstage_upload' && r?.unstaged) {
    return agent(`已清理工作区上传暂存目录（${r.removedDir}）。继续按 browserHandoff.formGuide 填写标题、正文话题与 AI 生成声明，并停在最终发布按钮前。`);
  }
  if (mode === 'extension_handoff' && r?.bridgeUrl) {
    return user(`已签发一次性本地发布助手链接（15 分钟有效）：${r.bridgeUrl}。在已安装 OB 浏览器发布助手的 Chrome / Edge 打开即可自动注入视频、封面与表单并停在最终发布按钮前。`);
  }
  if (mode === 'prepare' && r?.pack) {
    if (!r.preflight?.ok) {
      return agent(`发行包未通过 ${r.pack.platformName || r.pack.platform} 规格预检（${r.preflight.errorCount} 项阻断）。请按 preflight.errors 修正文案、封面或传 adapt=true 重新打包。`, 'compose_episode');
    }
    const ch = r.pack.defaultChannel || 'local_pack';
    if (ch === 'browser_draft') {
      return agent(`已生成 ${r.pack.platformName} 本地发行包（${r.pack.id}）。该平台优先走本机浏览器草稿箱（browser_draft）：预约后按 browserHandoff 填到发布页并停在最终发布按钮前由用户亲手发布；也可手动上传本机包。`, 'compose_episode');
    }
    if (r.relayAccess && !r.relayAccess.granted) {
      return user(`已生成 ${r.pack.platformName} 本地发行包（${r.pack.id}），可直接手动上传或走本机浏览器草稿箱。若要通过外部发布服务（${r.relayAccess.provider}）代发，${r.relayAccess.reason}`);
    }
    return agent(`已生成 ${r.pack.platformName} 本地发行包（${r.pack.id}）。对外发布不可撤回，向用户确认目标平台、账号与文案后，再调 compose_episode(action="publish", publish={mode:"reserve", ...}) 预约发布。`, 'compose_episode');
  }
  if (mode === 'reserve' && r?.record) {
    const rec = r.record;
    if (r.duplicate) return agent(`本次预约命中幂等重放（${rec.id}，状态：${rec.state}），不要重复提交外部发布。先核对当前记录状态。`, 'compose_episode');
    if (rec.channel === 'browser_draft') {
      const bridgeNote = r.extensionBridge?.bridgeUrl
        ? `优先把本地发布助手链接（${r.extensionBridge.bridgeUrl}）交给用户在已装 OB 浏览器发布助手的 Chrome / Edge 打开，即可在日常登录态下自动注入视频、封面与全部表单；若未安装扩展，再按 `
        : '请按 ';
      return agent(`已登记浏览器草稿箱任务（${rec.id}）。${bridgeNote}browserHandoff.uploadStrategy 上传（Playwright MCP 工作区受限时先调 publish.mode="stage_upload" 到已授权工作区上传并立刻 unstage_upload；若被宿主私有目录沙箱拒绝，请用户在当前页拖入视频后立即续接），再按 browserHandoff.formGuide 填完标题、正文话题、封面与 AI 声明，切勿自动点击最终“发布”按钮；用户发布后用 publish.mode="record" 回填 workUrl。`, 'compose_episode');
    }
    if (rec.channel === 'mcp_relay') {
      return agent(`已锁定外发发布槽位（${rec.id}）。按 mcpAdapter 指引调用外部发布 MCP 提交一次；提交后立即用 publish.mode="record" 登记 submitted 或 awaiting_user（超时记 unknown 并先回查，禁止盲目重发）。`, 'compose_episode');
    }
    return finished(`已登记本地发行包记录（${rec.id}），手动上传后可回填作品链接。`);
  }
  if (mode === 'record' && r?.record) {
    const rec = r.record;
    if (rec.state === 'published') return finished(`已记录发布成功（${rec.platform}${rec.workUrl ? ' · ' + rec.workUrl : ''}）。`);
    if (rec.state === 'awaiting_user') return user(`发布任务（${rec.id}）正在等待用户确认（扫码或点击创作者后台最终发布）。完成后请告知或回填作品链接。`);
    if (rec.state === 'unknown') return agent(`发布任务（${rec.id}）结果未知，严禁重复创建新发布流！请按原外部任务编号（${rec.externalTaskId || rec.externalFlowId || '原记录'}）回查后再更新状态。`);
    if (rec.state === 'failed' || rec.state === 'cancelled') return finished(`发布记录（${rec.id}）已结束（${rec.state}）。如需重发请征得用户确认后新建预约。`);
    return agent(`已登记发布进度（${rec.id}：${rec.state}）。继续跟进外部状态并更新台账。`, 'compose_episode');
  }
  const unk = r?.summary?.needsReconcileCount ?? 0;
  if (unk > 0) return agent(`有 ${unk} 条发布记录处于状态未知（unknown），先按原外部任务编号回查，禁止重复发布。`, 'compose_episode');
  return finished(`已读取多平台发布台账（发行包 ${r?.summary?.packCount ?? 0} 个，发布记录 ${r?.summary?.recordCount ?? 0} 条）。`);
}

function nextFor(name, args, r, cindyHost) {
  if (name === 'compose_episode' && args?.action === 'publish') return publishGuidance(args, r);
  if(r?.delegate){
    const d=r.delegate;
    if(['queued','running'].includes(d.state))return call('独立任务正在处理。用这个调用等结果，连续等 3 次仍未完成就告诉用户已在后台进行并结束本轮，期间不要在本对话重复同一项工作。','compose_episode',
      {projectId:r.projectId,episode:args.episode??1,action:'edit',cutPlan:{op:'delegate',id:d.id,waitMs:45000}});
    if(d.state==='failed')return agent('独立任务没有完成。先核对作品当前版本和在途订单，再决定是否重新派发。');
    if(d.state==='cancelled')return finished('已停止跟踪这个独立任务。它若仍在运行，请在 Cindy 任务列表里停止。');
    return finished(d.summary?'独立任务已完成。把 summary 的结果和未核对的部分转告用户。':'独立任务已结束，但没有读到总结。先核对作品当前版本再汇报。');
  }
  if(r?.job?.state==='failed'&&r.job.errorCode==='ASR_UNAVAILABLE')return errorGuidance('ASR_UNAVAILABLE');
  if(r?.reference){
    const ref=r.reference;
    if(ref.released)return finished('已取消参考登记，这个文件现在可以按普通素材导入。');
    const limits=ref.notSeen?.length?'没看到的部分：'+ref.notSeen.join('；')+'。':'';
    const empty=r.material?.videos===0?'这部作品还没有可用的原片，先准备自己的素材。':'';
    if(ref.kind==='image')return finished('这条只供分析，不能入片。'+limits+'要学剪法请提供本机的视频文件。');
    if(!ref.notes?.length)return agent('这条只供分析，不能入片。'+limits+'时间码是本机量出来的，人物反应、揭示和用意要你按 frames 看过后判断，再用 observations 记下。'+empty,'compose_episode');
    return finished('观察已保存。参考的是手法，画面和声音都不能用；在本作品自己的素材里找对应的动作和声音，冲突时以本剧要求为准。'+empty);
  }
  if(r?.references)return finished(r.references.length?'这些是登记过的参考片，只供分析。用 id 读回观察。':'还没有登记参考片。');
  if(r?.seam)return finished('联看片段保留原时间顺序。请核对切点两侧的画面和实际音轨。');
  if(r?.qcBatch&&['batch_qc','batch_status'].includes(args.cutPlan?.op)){
    if(r.qcBatch.state==='running')return call('本机正在分批检测，按批次读取进度。','compose_episode',
      {projectId:r.projectId,episode:1,action:'edit',cutPlan:{op:'batch_status'}});
    return finished('批次进度与失败数见 qcBatch，未完成项可用 resumeId 续查。');
  }
  if(r?.qc)return finished('本机检测完成。黑场、静帧和静音区间仅供复核，未改片或登记审片结论。');
  if(r?.sync?.state==='uncertain')return finished(r.sync.reason+'。未调整时间或生成试片。');
  if(r?.pair&&r.sync)return finished('已按原声对齐。右侧时间为左侧加 offsetSeconds，请核对画面。');
  if(r?.join?.created)return finished('已接成新素材，原片未动。用 seam 连续播放切点前后核对，不满意可换一个 pick 重做。');
  if(Array.isArray(r?.join?.joins))return finished(r.join.reliable?'joins 由好到差。先看对照图，确认左右手和朝向一致，再选一处接。未改动素材。':'看不准，未给对齐数值。按 warnings 核对，或用 pair 逐帧看图决定。');
  if(r?.backdrop)return finished(r.backdrop.usable?'先看对照图，左边原画、右边新背景，放大核对头发、手和鞋底。可用就保持参数加 apply:true 处理整段。未改动作品。':'这段不能这样换背景，原因见 reason。绿幕、蓝幕请用 key。');
  if(r?.job?.kind==='backdrop'&&r.job.state==='done'&&['backdrop','read'].includes(args.cutPlan?.op)&&args.cutPlan.at===undefined)
    return finished(r.job.step+'。新素材编号见 job.results，原片仍在素材库，可 undo。请用 seam 播放动作最快的几秒核对边缘。');
  if(r?.pair)return finished('对照图每行左、右对应两版。rows 给出实际取帧秒数，未评判优劣。');
  if(r?.trace)return finished('已按剪辑时间线换算原片区间，切点处可能有编码帧间偏差。');
  if(r?.mode==='edit'){
    const scope={projectId:r.projectId,episode:1,action:'edit'};
    if(r.similar)return finished(r.reason??'按构图和颜色找近似画面。核对 at 的实帧后可用 source 换画。');
    if(args.cutPlan?.op==='learning')return finished('已读取剪辑偏好。preferences 已生效，其中 auto 为自动采用、stale 已暂停。candidates 和 suggestions 仅供参考。profile 是创作者档案。复用前核对本次要求和本作品素材。');
    if(r.scope==='assets')return finished(r.total?'按素材编号取帧或剪辑。':'没有匹配的素材。');
    if(r.brief===true&&r.job?.state!=='running'&&!r.job?.kind?.startsWith('lyric_')){
      if(r.job?.state==='cancelled'||r.job?.state==='failed')return finished(r.job.error??'任务已停止。');
      if(r.job?.kind==='picture'&&r.lastPreviewId)return call('取回本次试片。','compose_episode',{...scope,cutPlan:{op:'read',previewId:r.lastPreviewId}});
      const st=r.styling;
      const unstyled=st&&st.grade==='none'&&!st.transitions&&!st.cameraMotions&&!st.speedCurves&&!st.vfx&&((r.clipCount??0)>1||(st.staticImagesWithoutMotion??0)>0);
      const styleNote=unstyled?`当前尚未配置转场、运镜、特效或调色${st.staticImagesWithoutMotion>0?`（含 ${st.staticImagesWithoutMotion} 张未配运镜静图，照片类可配 ken_burns/zoom_in）`:''}，可查 effects_catalog 后用一次 patch 批量配置。`:'';
      return finished((r.job?.state==='done'?'任务已完成。':'已读取剪辑摘要。')+styleNote);
    }
    if(r.hits&&args.cutPlan?.forPicture)return finished('source 可直接作为换画来源。observed 是标注跨度，available 是从该点到原片结束的秒数。');
    if(r.previewId){
      if(r.state==='running')return call('正在本机渲染换画对照。','compose_episode',{...scope,cutPlan:{op:'read',previewId:r.previewId,waitMs:5000}});
      return finished(r.state==='done'?'可对照两版进出点。选定后用 adopt 和 previewId 应用，放弃用 discard。':'试播未完成，时间线未修改。');
    }
    if(r.state==='estimate'&&r.preserved)return finished('已核对换画范围。使用相同 change 加 preview="window" 可局部试播。');
    if(r.lyrics?.output?.lyrics)return finished('歌词视频已在成片栏。复用原时间轴即可换动效。');
    if(r.lyrics?.token)return agent('用 lyrics 的 read 按需核对逐词时间，correct 修正后用最新 token 执行 render。');
    if(r.job?.kind?.startsWith('lyric_')){
      if(r.job.state==='running')return call('查询歌词任务。','compose_episode',{...scope,cutPlan:{op:'read',jobId:r.job.id,waitMs:5000}});
      if(r.job.state==='failed'||r.job.state==='cancelled')return agent('歌词任务已停止，核对 job.error，不自动重试。');
      if(r.job.kind==='lyric_align')return call('按需读取时间轴，review 表示需要核对的词。','compose_episode',
        {...scope,revision:r.revision,cutPlan:{op:'lyrics',action:'read',id:r.activeLyrics}});
      const lyrics=r.outputs?.find(o=>o.id===r.job.results?.[0])?.lyrics;
      return finished('歌词视频在 outputs，按 job.results 查回本次成片。'+
        (lyrics?.review?'有 '+lyrics.review+' 个待核对单元，可用 lyrics.correct 逐词修正。':'')+
        (lyrics?.layout==='panels'?'原速分屏已导出，核对上下裁切和歌词描边。':lyrics?.layout==='gap-panels'?'清晰卡点已导出，演唱画面分段变速，前奏和间奏使用分屏。':lyrics?.style==='layer'?'已保持背景原速，按 '+(lyrics.anchorCount??lyrics.anchors?.length??0)+' 个匹配点移动歌词。请核对描边、原字残留及背景修补。':lyrics?.style==='original'?'已按 '+(lyrics.anchorCount??lyrics.anchors?.length??0)+' 个匹配点分段调整原视频速度，请核对连唱与间奏。':lyrics?.scan==='detected'?'已用实色歌词条覆盖原词，请检查画面遮挡。':lyrics?.scan?'未确认画面原词，未自动遮挡。':''));
    }
    if(r.auto){
      const {state,jobId,token}=r.auto;
      if(state==='running')return call('用原任务查回候选，不重复试剪。','compose_episode',
        {...scope,revision:r.revision,cutPlan:{op:'auto',jobId}});
      if(r.auto.sample)return agent('查看 sample.file，按从左到右、从上到下的顺序从 1 编号。用 auto 加 answer:{key,observations:[{first,last,text}]} 回填可见事实，无法判断传空数组，自动续接。');
      if(state==='planned')return call(r.auto.suggestion?'只问建议时展示剪法。确定要试剪后再生成这一版。':'查看方案后按原要求生成候选。','compose_episode',
        {...scope,revision:r.revision,cutPlan:args.cutPlan?.answer?{op:'auto',brief:'推荐剪法',token}:{...args.cutPlan,planOnly:false,token}});
      if(state==='unchanged')return finished('建议保留原剪辑，说明依据即可，无需生成相同试片。');
      if(state==='blocked'&&r.auto.next){
        const {id,start,end}=r.auto.next;
        return call('缺少画面依据，可在本机抽取待看区间。','compose_episode',
          {...scope,revision:r.revision,cutPlan:{op:'vision',id,start,end}});
      }
      if(state==='done')return agent('核对候选与提示，选定后才应用。');
      return agent('本次未完成。核对 notes、next 或 error，不重复提交。');
    }
    if(r.recut){
      const {brief,batch,token,seam}=r.recut;
      return call('核对选段、接点和原声说明，按同一方案试剪。原时间线保留。','compose_episode',
        {...scope,revision:r.revision,cutPlan:{op:'recut',batch,brief,token,...(seam&&{seam:true})}});
    }
    if(r.story){
      const {order,maxClips,goal,ready,token,sample,coverage}=r.story;
      if(sample)return agent('仅根据 sample.frames 回填可见动作。用 story 加 answer:{key,observations} 自动取下一段，沿用 order、goal 和 maxClips。帧号从 1 开始，无法判断传空数组。');
      if(ready)return call(order==='compare'?'查看去重后的开场和顺序，按整组 token 一次试剪，完成后用 compare 查看同批结果。':'按方案试剪，保留当前时间线。若要先补看画面，可改用 story 加 sampleNext。','compose_episode',
        {...scope,revision:r.revision,cutPlan:{op:'story',order,maxClips,goal,token}});
      if(coverage.pending)return call('只抽下一段缺标注的画面，在本机核对，不派发模型。','compose_episode',
        {...scope,revision:r.revision,cutPlan:{op:'story',order,maxClips,goal,sampleNext:true}});
      return agent('已核对现有素材，独立片段不足。可按 intent 调整当前剪辑，无需重复抽帧。');
    }
    if(r.reused&&args.cutPlan?.op==='recut')return agent('已找到相同剪法，直接查看 output。用户选定后才应用。');
    if(r.reused&&r.comparison)return agent('已复用整组候选。'+r.comparison.reason+'。用户选定后才应用。');
    if(r.reused&&r.output?.variant?.story)return agent('已复用同一版粗剪试片，直接查看 output，不重复导出。');
    if(r.job?.state==='running'&&(r.job.kind==='recut'||r.job.multiStory||r.batch&&r.job.kind==='story'))return call('用原批次直接查回比较结果，不用读取整条时间线。','compose_episode',{...scope,cutPlan:{op:'compare',batch:r.job.id}});
    if(r.batch&&['story','recut'].includes(r.job?.kind)&&r.job.state!=='done')return agent('这批试剪已停止，核对 job.error，不自动重提。');
    if(['promo','narration','score','motion','backdrop'].includes(r.job?.kind)&&['failed','cancelled'].includes(r.job.state))return agent('本次任务未提交，原时间线已保留。请核对 job.error 后再处理。');
    if(r.job?.state==='running')return call('查询本次任务。','compose_episode',{...scope,cutPlan:{op:'read',jobId:r.job.id,waitMs:5000}});
    if(r.intent)return agent(r.intent.changed?'检查具体变化和未执行项。按同一 brief 和 token 试剪，保留原时间线。':'本次没有可执行的改动，请核对 notes，不要重复渲染。');
    if(r.comparison?.ranks?.length>1&&r.comparison.ranks[0].version)return agent(r.comparison.reason+'。版本号按 version，不按分数。同区间声画一起换用 recut、batch 和 brief。保留原声用 recut、batch 和 change.kind=picture。');
    if(r.comparison)return agent(r.comparison.reason+'。按 issues 的 at 秒试听或看切点，用户选定后才应用。');
    if(r.polish)return agent('已预估节奏与重复段，移除 planOnly 即可生成试片，再用 compare 查看检查结果。');
    if(r.job?.kind==='repair'&&r.job.state==='done'&&r.outputs?.some(o=>o.batch===r.job.id&&o.revision===r.revision))
      return finished('修复前后两版见 job.results，原时间线未改动。选定修复版后可用 adopt。');
    if(r.job?.reason&&r.job.state==='done'&&r.outputs?.some(o=>o.batch===r.job.id&&o.revision===r.revision))return agent(r.job.reason+'。用 compare 查看同批候选和问题时间点。');
    if(r.scan)return agent('已按原片时间列出镜头与观察区间，未标注的区间可按 id、start、end 直接用 vision 核对。');
    if(r.library)return agent('素材库结果按原片时间返回，可用 assemble 指定原片区间或按动作顺序组接。');
    if(r.assembly)return agent('已核对步骤与原片区间，沿用步骤和 token，移除 planOnly 即可生成组接候选。');
    if(r.vision)return agent(r.vision.frames?'核对帧图后按原范围和 key 回填 observations，帧号从 1 开始，无法确认就留空。':r.vision.phase&&r.vision.phase!=='done'?'用 visionStatus 和原 key 查询，不重复派发。':'用 find 搜索已标注的画面或对白。');
    if(r.hits)return agent('按 from、to 核对成片区间，用 highlight 和相同查询生成单段候选。画面边界为抽帧估算。');
    if(r.variants)return agent('已按句选出方案。移除 planOnly 后生成候选试片，原时间线保持不变。');
    if(r.job?.kind==='variants'&&r.job?.state==='done'&&r.outputs?.some(o=>o.variant&&o.revision===r.revision))return agent('核对候选时长和保留句，用户选定后才用 adopt 应用编号。');
    if(r.listening)return agent('试听音频在第二个 MCP 内容块。静音区间使用原媒体秒数。回剪前核对 alignment、版本和原片，未定位时不猜切点。');
    if(r.speechEdit)return agent(r.speechEdit.applied?'已保存为一个修订。按 joins 回听接点，核对 reviewLines 标出的半句字幕。':'尚未写入。核对 cues 和删减区间，再用相同 revision 和 apply:true 保存。');
    if(r.lines)return agent(r.total?'整句可用 cutLines。卡壳或重录先用 listen 听原声，再用 speech_edit 一起剪音画、改字幕并同步动效。':r.asr?.available?'可用 transcribe 离线识别原声，或导入 SRT。':'请导入带时间码的 SRT。');
    if(r.lineEdit)return agent('已按句剪掉对应音画，句子编号已更新。可试播或撤销。');
    if(r.cues)return agent('这是当前成片的字幕时间，按 offset 分页查看。');
    if(r.loudness)return agent(r.loudness.applied?'已按目标响度校准各段音量，可试播或撤销。':r.loudness.changes?.length?'已测算响度差异。沿用 revision、token 和参数，apply=true 一键回写音量。':'各段响度已达标或已锁定，时间线未改动。');
    if(r.note)return finished('已记录画面批注。读取剪辑进度时会自动带出待处理批注。');
    if(r.pauses)return agent(r.pauses.applied?'已缩短停顿，可试播或撤销。':r.pauses.count?'已定位停顿。沿用 revision、token 和检测参数，apply=true 应用。':'没有符合条件的内部停顿，时间线未改动。');
    if(r.music)return agent(r.music.now.selected?'这是按响度和小节线量出来的建议，时间线未改动。要用就把 suggest 的 musicStart、musicFit 放进 patch 的 settings，试播 plan.joins 处的接点后再导出。':
      '这首还没启用。先在 patch 的 settings 里设 music，再设入点和适配方式。');
    if(r.key)return agent(r.key.usable?'先看对照图，左边原画、右边抠像后。可用就把 suggest.fx 的 key 加上 background 或 backdrop，用 patch 的 set 写到片段上。warnings 里的问题要先看图确认。':
      r.key.suggest?'这段不像幕布拍摄，对照图按你指定的键色生成，核对后再决定。':'这段不像幕布拍摄，原因见 reason，不要硬抠。确要指定键色，可传 color 再看对照图。');
    if(r.bundle)return finished('发布包已放在作品目录的 '+r.bundle.dir+'。'+(r.bundle.check.failed.length?'规格核对有 '+r.bundle.check.failed.length+' 项未过，见 check.failed。':'规格核对通过。')+'OB 不上传，由用户自行发布。');
    if(r.catalog)return agent('已返回全部可用转场、运镜、曲线变速、视觉特效、调色、混合模式与导演风格目录。可用 patch 的 set（transitionIn/cameraMotion/keyframes/speedCurve/vfx/fit/fadeIn/fadeOut/picture）与 settings（grade/lut/layers）一次批量写入时间线，或用 direct/beat_sync 自动编排。','compose_episode');
    if(r.beats)return agent('已分析配乐节拍与能量爆点。可用 beat_sync 预览卡点对齐（apply=true 应用），或用 patch 为重拍片段配转场、曲线变速与视觉特效。','compose_episode');
    if(r.clips&&r.at!=null)return agent('已定位成片时间和原素材时间，可按片段序号或成片秒数提交 patch。');
    if(r.scope==='overlays')return agent(r.overlay?'已读取单个动效层信息；批量修改可用 motion(action="batch_update")。':r.continuity?.gaps?.length?`已列出 ${r.total} 个动效层（发现 ${r.continuity.gaps.length} 处空档，详见 continuity）。可用 motion(action="batch_update") 后台批量改版，或用 contact_sheet(mode="overlay_seams") 一次验收切点。`:`已列出 ${r.total} 个动效层；可用 motion(action="batch_update") 后台批量改版，或用 contact_sheet(mode="overlay_seams") 一次验收切点。`);
    if(r.contactSheet)return agent('已生成单张联系表（见 contactSheet.path），可直接读取此图核对全片构图或全部切点边界。');
    if(r.mixAudit)return agent(r.mixAudit.mode==='compare'?'已对比两版混音（见 delta 的说话段/停顿段与真峰值变化）。':r.mixAudit.mode==='plan'?'已测算原声与配乐响度平衡（见 planBalance.balance.recommendedVolumeRange）；调整配乐音量可用 patch settings.volume。':'已实测成片全片响度与说话/停顿段电平，可传 compareId 对比另一版导出。');
    if(r.sample)return agent('按本机画面和时间码核对取舍，按当前时间线保存。');
    if(r.job?.state==='done'&&['score','motion'].includes(r.job.kind))return agent('已保存到本作品，按新 revision 可用 patch（参数见 effects_catalog）调整转场、运镜、曲线变速、特效与调色，或直接 render 试播。');
    if(r.motion?.preflight)return agent('已完成动效取样，时间线未改变。核对 diagnostics 中的修正和剩余问题，保留作者指定的节奏。');
    if(r.motion?.frame)return agent('已保存动效静帧，未改变时间线。可据此检查排版或选择封面。');
    if(r.promo)return agent('编排预览不会修改作品（已附默认段间转场，可传 transitions:false 关闭或指定转场名）。沿用参数提交 promo.generate，完成后用 render 导出。');
    if(r.job?.kind==='promo'&&r.job.state==='done')return agent('宣传片时间线已保存（已配段间转场）。可直接 render 试播，或先用 effects_catalog + patch 微调转场、运镜、特效与调色。');
    if(r.narration?.overrun)return agent('剪辑后旁白超出了画面，请按新片长调整时间窗或停用旁白。');
    if(r.job?.kind==='narration'&&r.job.state==='done')return agent('旁白已单独入库，原声、配乐和字幕保留。用 render 试播，或在 Studio 文稿面板调整。');
    if(r.relink)return agent(r.relink.state==='applied'
      ?'已改绑到新文件，剪辑点、字幕和动效都保留，旧文件留在素材库，可 undo。已有导出仍是旧画面，用 render 重新导出，再用 pair 对照新旧两版的接点。'+
        (r.relink.sync?.method==='manual'?'时间差是手动指定的，导出前先对照画面。':'')+(r.relink.warnings?'先核对 warnings 里的问题。':'')
      :'原声对不上，时间线没有改动，新文件已放进素材库（relink.to.id）。先用 pair 对照两份文件的画面。确认是同一次录制后，带 withId 和 offsetSeconds 重试；不是同一次录制就不要替换。','compose_episode');
    if(!r.plan&&!r.brief)return call('纯剪辑已就绪。先看 learning，按本次要求、作品偏好、全局偏好顺序剪辑。profile 里已有的规格直接采用，只问这次不同的地方。新要求用 learning/feedback 记录，参考同类蓝图，导入本作品素材。','compose_episode',{...scope,revision:r.revision,cutPlan:{op:'import'}});
    const clipTotal=r.plan?r.plan.clips.length:(r.clipCount??0);
    if(!clipTotal)return agent('添加用户提供的视频或图片。无需剧本、分镜和拍摄授权。','compose_episode');
    const st=r.styling??(r.plan?{
      grade:r.plan.grade??'none',
      transitions:r.plan.clips.filter((c,i)=>i>0&&c.transitionIn?.type&&c.transitionIn.type!=='none').length,
      cameraMotions:r.plan.clips.filter(c=>c.cameraMotion||c.keyframes?.length).length,
      speedCurves:r.plan.clips.filter(c=>c.speedCurve).length,
      vfx:r.plan.clips.filter(c=>c.vfx?.length).length,
      staticImagesWithoutMotion:r.assets?r.plan.clips.filter(c=>!c.cameraMotion&&!c.keyframes?.length&&r.assets.some(a=>a.id===c.id&&a.kind==='image')).length:0
    }:null);
    const unstyled=st&&st.grade==='none'&&!st.transitions&&!st.cameraMotions&&!st.speedCurves&&!st.vfx;
    if(unstyled&&(clipTotal>1||st.staticImagesWithoutMotion>0)){
      const stillHint=st.staticImagesWithoutMotion>0?`（含 ${st.staticImagesWithoutMotion} 张未配运镜的静态图片，照片类可配 ken_burns/zoom_in）`:'';
      return agent(`当前时间线尚未配置转场、运镜、特效或调色${stillHint}。可查 cutPlan:{op:"effects_catalog"} 后用一次 patch 批量配置，或用 auto+brief / direct / beat_sync 自动编排。`,'compose_episode');
    }
    return agent('一句话试剪用 cutPlan:{op:"auto",brief:用户要求}；精修转场、运镜、变速、特效与调色可查 effects_catalog 后用 patch 批量写入。','compose_episode');
  }
  switch (name) {
    case 'get_plan': return currentStep(r);
    case 'list_projects': return (Array.isArray(r) ? r : r.items || []).some(p => p.available)
      ? agent('按用户提到的作品或最近活跃断点匹配项目，用 get_plan(resume=true) 定位续拍现场；仅在重名时请用户选择。','get_plan')
      : user('指定已有作品文件夹，或给新作品起一个名字。');
    case 'approve_version':
      if (args.planId && r.boardWaived) return call('已采纳并放行这版分镜。按原制作单和原额度继续。', 'production_plan',
        { projectId: args.projectId, action: 'status', planId: args.planId });
      return r.kind === 'storyboard' && r.episode
      ? agent('已采纳这版分镜。制作单可查缺少的参考图和已有订单。', 'get_plan') : projectStep();
    case 'create_project':
      if (r.trial && r.quickCreated) return call(r.next, 'save_content', { projectId: r.projectId, kind: 'trial', expectedBase: null });
      if (r.quickCreated && r.projectId) {
        if (r.preset === 'one_click_auto') {
          const autoHint = r.readiness?.needUserSetup
            ? '（已启用全自动导演：大纲/设定/剧本/分镜通过规则即自动采纳，不要发中间文字卡；首次出图前再一次确认授权与工具）'
            : '（已启用全自动导演且授权与工具齐全：大纲/设定/剧本/分镜、定妆与出片全程自动推进并自动采纳，禁止发中间审核卡，经整片匿名观众盲看后仅交付最终成片卡）';
          return call(`作品已极速创建并落盘创意简述${autoHint}。可写大纲或使用已有稿件。`, 'get_writing_guide', { projectId: r.projectId, kind: 'outline' });
        }
        const setupHint = r.readiness?.needUserSetup
          ? '（可先写大纲，出片前需确认模型与授权）'
          : '（模型与授权已就绪）';
        return call(`作品已极速创建并落盘创意简述${setupHint}。可按作品目标与已有材料开始写作。`, 'get_writing_guide', { projectId: r.projectId, kind: 'outline' });
      }
      return r.projectId
        ? agent('作品已创建。可开始写稿。外发与协作范围可用自然语言确认，按用户原话调用 kickoff_apply。', 'get_writing_guide')
        : projectStep();
    case 'open_project':
      if (r.kickoffCompleted === false && r.overview?.outline === 'todo' && !r.overview?.originals && r.projectId) {
        return call('该作品尚未完成开局规划，先核对工具、审片方式与外发授权，再进入创作。', 'manage_project', { projectId: r.projectId, action: 'kickoff_inspect' });
      }
      return projectStep();
    case 'get_content':
      if (boardFollowup(r, args)) return agent(WARNING_REPAIR);
      if (args.kind === 'storyboard' && args.revisionId && args.mode === 'slice' && args.shot != null && args.includeChecks) {
        return agent('已定位到指定版本的镜头。若是对照请求，展示分镜、原句和差异并等待用户决定。若正在返修，按原意只改有问题的镜头并复检。不要重复查询制作单或自行采纳。');
      }
      return projectStep();
    case 'originals': return (args.action === 'import' || (args.name && (args.text != null || args.base64 != null)))
      ? projectStep()
      : agent('根据本次写作范围读取写作说明，有原稿时逐字核对引用。','get_writing_guide');
    case 'manage_project': {
      if (args.action === 'audio_edit') return r.dryRun ? agent('音频预检完成，核对时长后去掉 dryRun 导出。') : finished('已验证并导出音频，交付 path 指向的文件。');
      if (args.action === 'list') return nextFor('list_projects', args, r);
      if (args.action === 'open') return nextFor('open_project', args, r);
      if (args.action === 'create') return nextFor('create_project', args, r);
      if (args.action === 'set_routing') return finished('已保存设置。向用户说明生效范围和当前选择，已领取的任务沿用原设置。');
      if (args.action === 'routing') return r.ok === false ? user(r.nextStep || r.reason) : agent('核对当前工具与权限。修改前用 routing(includeCatalogs=true) 查目录。仅按用户明确指示调用 manage_project(action="set_routing",routing={scope:workspace或project,capability,value},userConfirmation=用户原话,operationId=新编号)，项目级另传 projectId。清空用 null。更换模型不授权外发。');
      if (args.action === 'originals') return nextFor('originals', { ...args, action: args.subAction ?? (args.text != null || args.base64 != null ? 'import' : 'list') }, r);
      if (args.action === 'delete') return finished('作品移除操作已完成。');
      if (args.action === 'set_own_assets' && r.guidance) return r.guidance;
      if (args.action === 'kickoff_inspect') {
        const hasBlocker = r.missingDecisions?.some(d => ['grant', 'review_manual'].includes(d.kind) || d.severity === 'blocker');
        if (hasBlocker && r.projectId) {
          return user('体检发现尚未完成云端外发授权或审片配置。可用自然语言确认模型与外发范围，kickoff_apply 只应用用户同意的设置。');
        }
        if (!r.policies?.kickoff?.preset && r.policies?.kickoff?.completed !== true && r.projectId) {
          return agent('这部作品尚未锁定协作节奏。短片且一致率达标可推荐「全自动导演（one_click_auto，0 中途确认直出成片）」，新项目/长片推荐「联合导演（managed_fast，仅开拍前 1 次定调）」，也可按用户要求选专业制作或离线；拿到确认后直接调用 manage_project(action="kickoff_apply", userConfirmation=...)。', 'get_plan');
        }
        return r.missingDecisions?.some(d => d.severity !== 'info')
          ? agent('体检有待核对项，设置入口为 open_workbench(tab="kickoff")。', 'get_plan')
          : projectStep();
      }
      if (args.action === 'repair_tools') {
        if (['whisper','avatar'].includes(r.tool)) {
          if(r.state==='running')return call(r.message+'，查询同一次安装进度。','manage_project',
            {action:'repair_tools',repairAction:'inspect',tool:r.tool,options:{wait:true}});
          if(r.targetModel&&r.state==='failed')return user(r.message);
          if(r.state==='manual')return user(r.message);
          if(r.state==='failed'&&!r.canInstall)return user(r.message);
          if(!r.present||r.state==='failed')return user(r.message+' '+r.consent,{
            label:'配置'+r.label,send:'我同意为 OB 配置'+r.label+'。'+r.consent+' 请用这条原话作为 userConfirmation 和新 operationId，调用 manage_project(action="repair_tools",repairAction="install",tool="'+r.tool+'")，检查完成后继续原任务。'
          });
          if(!r.ffmpegReady)return call('引擎已找到，继续检查 FFmpeg 和 ffprobe。','manage_project',{action:'repair_tools',repairAction:'inspect'});
          return finished(r.label+' · '+r.message+' 请继续原任务。');
        }
        const report = r.repair ?? r;
        if (report.tool === 'blender' && report.action !== 'rescan') return report.ok ? finished(report.message) : user(report.message);
        if (report.method === 'temporary') return agent(report.message + ' 配置须带用户原话 userConfirmation 和新 operationId。', 'manage_project');
        if (report.ffmpegReady) return args.projectId ? projectStep() : finished('FFmpeg 与 ffprobe 已就绪，可继续原任务。');
        const reason = report.message || '本机尚未配齐 FFmpeg 与 ffprobe。';
        return user(reason + ' 已获授权时直接调用 manage_project(action="repair_tools")，带用户原话 userConfirmation 和新 operationId。已知可信路径用 repairAction="set_path"、customPath 传 bin 目录或 exe，否则用 repairAction="install"、method="auto"。无需浏览器。', {
          label: '自动配置 FFmpeg',
          send: '我同意为本机 OB 自动配置 FFmpeg 和 ffprobe。优先复用已确认来源的工具，缺少时自动安装。请将本条原话作为 userConfirmation，生成 operationId，配置后检查 ffmpegReady，再继续原任务。'
        });
      }
      if (args.action === 'kickoff_apply' && r.createdPlan?.plan?.state === 'running') {
        return call(`开局配置已生效并启动「${r.createdPlan.plan.title}」。可查询制作单状态。`, 'production_plan', { projectId: r.projectId, planId: r.createdPlan.plan.id, action: 'status' });
      }
      if (args.action === 'kickoff_apply' && r.chainedPlan?.id && r.projectId) {
        return call(`开拍前确认已生效，已自动启动「${r.chainedPlan.title}」。可查询制作单状态。`, 'production_plan', { projectId: r.projectId, planId: r.chainedPlan.id, action: 'status' });
      }
      if (args.action === 'kickoff_apply' && (args.preset || args.tier || args.localOnly != null) && r.projectId) {
        return call('开局配置已生效。就在这个对话里接着做：读取制作单，按它给出的下一步继续。', 'get_plan', { projectId: r.projectId });
      }
      return projectStep();
    }
    case 'list_originals': return agent('根据本次写作范围读取写作说明，有原稿时逐字核对引用。','get_writing_guide');
    case 'get_writing_guide': return agent('按这次返回的结构、创作偏好和原稿完成当前稿件；已领取任务沿用原租约交稿。');
    case 'save_content': case 'edit_storyboard':
    case 'submit_board': case 'update_outline': case 'save_assets': case 'update_episode': case 'save_story_state':
    case 'save_blocking': case 'save_storyboard': case 'update_shot': case 'set_shot_prompt':
    case 'set_shot_expression': case 'create_asset': case 'update_asset': case 'create_shots':
    case 'reorder_shots': case 'delete_shot': return saved(r);
    case 'inspect_stage':
      if (boardFollowup(r, args)) return agent(WARNING_REPAIR + '本次检查已列出待处理项，直接修订或补交对应依据，勿空转复检。');
      if (r.kind === 'gate') {
        if (r.verdict === 'pass') return agent('文字关已提交通过，可继续 prepare_generation / record_generation。');
        if (r.verdict === 'fail') return agent('文字关未通过，按未过项修改分镜/提示词后重检；若仅缺上一镜文字镜尾且上一镜已有视频，直接 inspect_review_media 核对尾帧后重提。');
        if (Array.isArray(r.checks)) {
          const t2 = r.checks.find(c => c.id === 'T2' && !c.previousTail && c.previousMediaId);
          if (t2) return call('T2 尚未记录文字镜尾，但上一镜已有视频：先调用 inspect_review_media 查看上一镜尾帧亲自核对，再带 fingerprint 与 gateChecks 提交文字关。', 'inspect_review_media', { projectId: args.projectId, mediaId: t2.previousMediaId, evidence: 'tail' });
          return agent('按 checks 清单逐项填写 gateChecks（{result, seen}）并带 fingerprint 调 inspect_stage 提交文字关。');
        }
      }
      return !r.checks ? agent('先读取这一步的写作要求，准备待检查版本。','get_writing_guide')
        : (r.checks.errors?.length ?? 0) ? agent('按错误位置返修，保存后复检同一集。')
        : agent('检查通过。交付范围内的最终候选可送审，已采纳版本继续下一道工序。', r.state === 'accepted' ? 'get_plan' : undefined);
    case 'manage_tasks': {
      const action = args.action ?? 'list';
      if (action === 'claim') return r.task ? agent(r.context?.guide || r.next) : projectStep();
      if (action === 'renew') return agent('继续原任务，并用同一租约交回最终稿。','complete_task');
      if (action === 'release') return projectStep();
      return r.tasks?.some(t => t.status === 'queued') ? agent('在当前授权范围内选择匹配的任务，用 manage_tasks(action="claim") 领取。','manage_tasks')
        : r.tasks?.some(t => t.status === 'claimed') ? agent('查看已领取任务的宿主与租约，继续自己持有的任务，或传 takeover=true 跨会话接管。') : args.projectId ? projectStep() : finished('当前列表没有待领取任务。');
    }
    case 'complete_task':
      if (boardFollowup(r, args)) return boardFollowup(r, args);
      if (r.autoApproved) {
        return r.planId
          ? call('本步已通过规则检查并自动采纳，无需用户确认。可查制作单状态。', 'production_plan', { projectId: r.projectId || args.projectId, planId: r.planId, action: 'status' })
          : call('本步已通过规则检查并自动采纳，无需用户确认。可查作品进度。', 'get_plan', { projectId: r.projectId || args.projectId });
      }
      if (r.checksFailed) {
        return agent('本步按当前协作节奏应自动推进，但规则检查有报错未能自动采纳。检查错误见 checks.errors，修订稿可用 save_content 保存。', 'save_content');
      }
      return r.choiceCard && r.mayContinueWriting
      ? { owner: 'user', message: '开局确认卡已发出。等用户点选期间可以继续写大纲、剧本这类不花钱的文字工作；用户点选前不要出图、出片或应用开局规划。' }
      : r.choiceCard
      ? { owner: 'user', message: r.workbench?.url
        ? '确认卡已发出（含选项与备用控制台入口），等待用户点选。'
        : '选项已显示，等待用户决定。' }
      : r.guidance || cardDecision(r.resultCard);
    case 'get_media': {
      if (r.audit) {
        const {orders,accepted} = r.audit;
        if (orders.unknown || orders.inFlight || orders.reserved) return finished('仍有未结订单，先核对原单，不重提。');
        if (accepted.unlinked) return finished('部分采纳版缺少原单或本机修剪来源，不能据版本数推算重拍成本或复用率。');
        const left = r.audit.remaining;
        // “没有新增视频生成”不等于没有付费调用：看片分析、云端配音和素材授权另算。
        const rest = !left ? '' : left.verify + left.retake === 0 ? '从当前版本继续不需要新增镜头视频生成，看片分析和配音另算。'
          : `从当前版本继续：${left.reuse} 镜复用，${left.verify} 镜先看候选，${left.retake} 镜要补拍，新增镜头视频 ${left.newVideoCalls.ifCandidatesWork}–${left.newVideoCalls.ifCandidatesFail} 次，金额未知。`;
        // 必须看见的动作：缺证据不等于没拍到，先看片；明确不符也不自动加单。
        const req = r.audit.requirements, bad = req ? req.notMet + req.resultOnly : 0;
        const proof = !req ? '' : bad ? `有 ${bad} 条必须看见的动作只拍到结果或记录写明没有，见 requirements，先核对同镜其他版本，不自动补拍。`
          : req.unknown ? `有 ${req.unknown} 条必须看见的动作还判断不了，按 requirements 里的 next 先看片，不要直接重拍。` : '';
        return finished(rest + proof + '复盘只计已登记的视频订单。整轮用量和逐单回执可能重叠，分开查看。');
      }
      if (r.footageSearch) {
        const hit = r.footageSearch.hits[0];
        const {coverage = {},clues = []} = r.footageSearch;
        if (!hit) {
          // 区分“还没看过”和“看过但没有”，后者才能当作缺镜头。
          if (clues.length) return finished(`有 ${clues.length} 段画面对得上但时长不够，只能当线索，不能直接剪。`);
          if (coverage.unseen) return finished(`还有 ${coverage.unseen} 条原片没有可查的看片记录，不能据此说缺这个镜头。先看片或审片后再查。`);
          if (coverage.ruledOut) return finished(`已有记录里写明没有这个动作（${coverage.ruledOut} 条）。本集确实缺这个画面。`);
          return finished(coverage.checked ? '已有看片记录里没有这个画面。可缩短关键词再查。' : '本集还没有可查的画面记录。');
        }
        return call(hit.verify?.length ? '这条是按近义或不带时间的记录找到的，先看片确认动作和起止秒。'
          : '核对最匹配的实拍画面及动作接点，未通过版本仅参考标出的区间。',
          'inspect_review_media',{projectId:args.projectId,mediaId:hit.mediaId,
            ...(hit.start != null ? {window:[hit.start,hit.end]} : hit.at != null && {window:[Math.max(0,hit.at-1),hit.at+1.5]})});
      }
      if (r.videoTrace) {
        const receipt=r.videoTrace.submitted;
        if (!receipt) return finished('尚无本单实际提交回执，不能从分镜或预留稿推定。');
        const differences=receipt.differences ?? [];
        return finished((differences.length ? '优先核对提交差异 ' + differences.join('、') + '。' : '已回报且可比对的内容一致。') +
          '缺失参数仍属未知。需要逐字核对时加 includeDetails=true。');
      }
      const scope = args.scope ?? (args.shot != null ? 'shot' : args.episode != null ? 'episode' : 'asset');
      if (scope === 'shot') return r.workerPacket ? r.guidance : shotStep(args, r);
      if (scope === 'episode') {
        if (r.shots?.length) {
          const shot = r.shots.find(s => !currentVideo(s));
          if (shot) return call('检查第 ' + (shot.seq ?? shot.id) + ' 镜的试拍条件。', 'get_media', { ...args, scope: 'shot', shot: shot.id });
          return call('镜头视频已齐，查看本集成片及可执行的合成选项。','get_plan',{ projectId: args.projectId });
        }
        return projectStep();
      }
      for (const asset of r.assets || []) {
        for (const slot of Object.values(asset.uses || {})) {
          const order = slot.generations?.find(g => ['unknown','reserved','submitted'].includes(g.state));
          if (order) return { ...generation({generation:order}), generationId:order.id, jobId:order.jobId };
          const candidate = slot.versions?.filter(v => v.state === 'candidate' && v.current !== false).at(-1);
          if (candidate) return candidateGuidance({projectId:args.projectId,asset:asset.name,use:slot.use,...(r.assetsRevisionId && {assetsRevisionId:r.assetsRevisionId})},candidate);
        }
        if (asset.suppliedMatches) {
          for (const [use, filePath] of Object.entries(asset.suppliedMatches)) {
            if (!asset.uses?.[use]?.accepted && !asset.uses?.[use]?.versions?.length) {
              return call(`自带素材库已有「${asset.name}」的匹配文件，核对后直接登记为候选。`, 'attach_media',
                { projectId: args.projectId, asset: asset.name, use, path: filePath, ...(r.assetsRevisionId && { assetsRevisionId: r.assetsRevisionId }) });
            }
          }
        }
      }
      return projectStep();
    }
    case 'prepare_generation':
      if (r.workerPacket) {
        const order = r.activeOrders?.find(g=>g.state==='unknown') ?? r.activeOrders?.find(g=>g.jobId) ?? r.activeOrders?.[0];
        return order ? resumeOrder({...order,generationId:order.id}) : r.guidance;
      }
      if (r.warningReview) return r.warningReview.guidance;
      if (r.reservation?.generation) return generation(r.reservation);
      if (r.reserveError) return errorGuidance(r.reserveError.code,r.reserveError.details);
      if (r.activeOrders?.length) {
        const active = r.activeOrders.find(g=>g.state==='unknown') ?? r.activeOrders.find(g=>g.sameRequest) ?? r.activeOrders[0];
        return resumeOrder(active);
      }
      if (r.gateRequired?.enforced) return gateStep(r.gateRequired);
      if (r.route?.localOnly && !r.route.ok) return user(r.route.nextStep);
      if (r.route?.code === 'PRIVACY_BLOCKED' && !r.permission && !r.ownAssets && r.route.provider) {
        const grant = { capability: r.route.capability, provider: r.route.provider, allowed: true };
        return user(r.route.reason + '。回复“允许”即可继续，或改用已有素材。', {
          label: '允许本作品' + r.route.label + '使用该工具',
          send: '我同意将本作品的' + r.route.label + '材料发给 ' + r.route.provider +
            '。请用 manage_project(action="grant_routing", projectId=' + JSON.stringify(args.projectId) +
            ', grants=' + JSON.stringify([grant]) + ') 授权后继续原任务。'
        });
      }
      if (r.ownAssets?.decisionCall) return { ...agent(r.ownAssets.message + '先不要预留或下单，立即在对话中向用户列出图片来源选项。', r.ownAssets.decisionCall.tool), args: r.ownAssets.decisionCall.args };
      if (r.permission && (!r.waiting || r.waiting.reason === 'waiting_config')) {
        const p = r.permission;
        if (p.confirmed && r.route.ok) return { ...agent('本单材料已确认，使用固定操作编号预留一次。','record_generation'),
          args: { ...p.address, action: 'reserve', operationId: p.id, preferenceKey: r.preferenceKey } };
        if (!p.confirmed) return { ...agent('在聊天中展示本单材料与接收模型，请用户选择。','complete_task'),
          args: { ...p.address, action: 'confirm_image' } };
      }
      if (r.waiting?.reason === 'waiting_config' || r.waiting?.reason === 'waiting_grant') {
        const subject = [args.projectId, args.episode && '第 ' + args.episode + ' 集', args.shot && '镜头 ' + args.shot, args.asset, r.label].filter(Boolean).join(' · ');
        return { owner:'user', message:[r.waiting.message,r.waiting.nextStep].filter(Boolean).join('。'), options:[
          {label:r.waiting.reason === 'waiting_grant' ? '查看本镜额度' : '查看模型与权限',send:'请打开 ' + subject + ' 的对应设置，供我确认。'},
          {label:'使用已有素材',send:'请打开 ' + subject + ' 的本地素材导入向导。'}
        ]};
      }
      if (r.modelChoice) return agent(r.modelChoice.message);
      if (args.use === 'next' && !r.waiting && r.route?.ok && !r.handoffPreflight) {
        if (r.localRenderCall?.ready) return call('已有可用首帧，可先在本机生成低动态候选，未预留外部订单。',
          r.localRenderCall.tool,{...r.localRenderCall.args,...(args.planId && {planId:args.planId})});
        if (r.localRepairFirst) return agent('本镜可本地处理，未预留。补拍时可指定 use 和 repairMediaId。');
      }
      return mediaWait(r) || (r.route?.ok
        ? agent((r.handoffPreflight?.message ? r.handoffPreflight.message + ' ' : '') + (r.previzDecision?.instruction || '') +
          (args.planId ? '制作单已授权本次生成：直接预留一次，再按返回的工具提交，不要再向用户确认。' : '确认本次生成已获授权后预留一次，再按返回的工具提交。'), 'record_generation')
        : user(r.route?.nextStep || r.next));
    case 'record_generation':
      if (args.action === 'receipt') return finished('已关联原订单的实际提交回执。');
      if (r.submissionError) return agent('订单已登记，勿重提。核对原请求，用 receipt 补记参数，按原 jobId 查单。','record_generation');
      return args.action === 'usage' ? finished('用量已记入本次生成。') : generation(r, cindyHost);
    case 'attach_media':
      if (r.submissionError) return call('原任务及素材已保存。核实后只补交实际提交回执，勿重新下单。',
        'record_generation',{projectId:args.projectId,generationId:args.generationId,jobId:r.jobId,action:'receipt'});
      if (r.inspection?.perception?.jobKey)
        return call('已交片并派发隔离审片。完成后读取结果，无需重复派发。','inspect_review_media',
          {projectId:args.projectId,mediaId:r.media.id});
      if (r.inspection && !r.autoApproved && r.media?.state !== 'accepted' && r.media?.id) {
        return call(r.media.kind === 'image' ? '看图后填写 checks.image 的 conclusion 和 evidence。' : '已挂接并完成初检抽帧，结合机器检查与实际画面或声音，按秒数填写 checks 并登记结论。', 'record_review', { projectId: args.projectId, mediaId: r.media.id });
      }
      return r.guidance || (r.autoApproved || r.media?.state === 'accepted' ? projectStep() : r.media?.id ? candidateGuidance(args, r.media) : inspectMedia());
    case 'open_workbench':
      if (args.action === 'add_note') return finished('批注已记录。');
      if (['review', 'compare', 'focus'].includes(args.action)) return finished('工作台已定位，可在页面查看指定内容。');
      return user(args.tab === 'kickoff'
      ? '打开开局规划引导，完成剧本素材上传与重拍、首帧、白模、外发授权配置。'
      : args.tab === 'import' ? '打开导入向导，选择文件或粘贴剧本，然后确认每份材料的用途。' : '使用这次返回的本机链接打开指定作品或版本。');
    case 'inspect_review_media':
      if (r.perception?.jobKey) return agent('本版隔离审片正在进行，完成后读取原版证据，无需重复派发。');
      if (r.audience) return agent(r.files.length === 2
        ? '独立看完 A 和 B，先写下偏好与具体依据。用 viewer_cut 的 compare 登记后揭晓版本。'
        : '只把匿名文件交给未读过剧本的看片人。先复述故事、情绪和问题秒数，再用 viewer_cut 的 plan 对照分镜。抽查须标 samples。','compose_episode');
      if (r.evidence === 'reuse') {
        const joins = r.comparison?.joins ?? [];
        const focus = joins.filter(j=>j.flags?.length).map(j=>j.at+' 秒'+j.side+'的'+j.flags.join('、'));
        const notes = [];
        if (r.frames?.some(f=>f.error) || !r.frames?.length) notes.push('局部抽帧不完整。');
        if (joins.some(j=>j.unknown)) notes.push('有接点无法核对。');
        if (r.comparison?.preview) notes.push('对照图每行按时间排列，左两帧在接点前，右两帧在接点后。');
        if (focus.length) notes.push('优先看'+focus.join('和')+'。');
        notes.push('核实动作与声音，不凭局部帧登记整镜审核。');
        return agent(notes.join(''));
      }
      if (args.evidence === 'tail') return agent('核对本版实际镜尾后，继续原镜头的接戏检查。');
      if (r.evidence === 'sound') {
        return call('听取本版音轨或核对转写，按实际秒数登记声音证据。', 'record_review', {
          projectId: args.projectId, mediaId: r.media.id, ...(r.followup && {baseReviewId:r.followup.baseReviewId})
        });
      }
      if (r.denseCoverage?.incompletePage != null) return agent('本页存在缺帧；按具体时间补查或实际播放核验节奏，证据不足保留未核验。');
      if (r.denseCoverage?.nextStart != null) return call('查看本页后继续取下一页密集帧。', 'inspect_review_media',
        { projectId: args.projectId, mediaId: r.media.id, denseStart: r.denseCoverage.nextStart, ...(args.evidence && { evidence: args.evidence }) });
      if (r.followup) return call('用 reviewTemplate 补交已核实的缺项。', 'record_review',
        {projectId:args.projectId, mediaId:r.media.id, baseReviewId:r.followup.baseReviewId});
      return call(r.media?.kind === 'image' ? '看图后填写 checks.image 的 conclusion 和 evidence。' : '结合机器检查与实际画面或声音，按秒数填写 checks 并登记结论。','record_review',{projectId:args.projectId, mediaId:r.media?.id ?? args.mediaId});
    case 'record_review':
      if (r.reviewUsage) return finished('本次审片用量已记录。');
      if (r.replayed) return finished('已登记过本次审片与用量。');
      if (r.askUser && r.decisionCall) return { ...agent(r.next, r.decisionCall.tool), args: r.decisionCall.args };
      if (r.audienceGate && !r.audienceGate.ready && r.decisionCall) return call(r.next, r.decisionCall.tool, r.decisionCall.args);
      if (r.review?.outcome === 'pending' && r.reviewTemplate) {
        return call('可直接填写 reviewTemplate 补证。需重新取证时只查本版缺项。', 'inspect_review_media',
          {projectId:args.projectId, mediaId:r.media.id, evidence:'followup'});
      }
      const passedPlan = r.review?.outcome === 'pass' && r.nextStep?.planId &&
        r.nextStep.planId === r.media?.inputs?.planId;
      if (r.autoAdopted || passedPlan) {
        if (r.nextStep?.compose && r.nextStep.planState === 'running' && r.nextStep.planId && r.nextStep.episode)
          return call('本集镜头已齐，沿用制作单的交付参数合成。', 'compose_episode', {
            projectId: args.projectId, planId: r.nextStep.planId, episode: r.nextStep.episode, mode: 'final', wait: 120
          });
        if (r.nextStep?.nextShot?.id && r.nextStep.episode && !r.nextStep.planId && !r.media?.inputs?.planId && !args.planId)
          return call('本版已采纳，核对下一镜已有素材和订单。','prepare_generation',{
            projectId:args.projectId, episode:r.nextStep.episode, shot:r.nextStep.nextShot.id, use:'next'
          });
        if (r.nextStep?.step?.shot && r.nextStep?.step?.use && (r.nextStep.episode ?? args.episode) &&
            r.nextStep.planState === 'running' && ['current','ready'].includes(r.nextStep.step.state)) {
          return call('下一镜可在原制作单授权范围内准备。', 'prepare_generation', {
            projectId: args.projectId,
            ...(r.nextStep.planId && { planId: r.nextStep.planId }),
            episode: r.nextStep.episode ?? args.episode,
            shot: r.nextStep.step.shot,
            use: r.nextStep.step.use,
            autoReserve: true
          });
        }
        if (r.media?.inputs?.planId || args.planId) {
          return call('审片已登记，可查看原制作单。', 'production_plan', { projectId: args.projectId, planId: r.media?.inputs?.planId || args.planId, action: 'status' });
        }
        return projectStep();
      }
      if (r.media?.inputs?.planId || args.planId) return call('审片结论已登记，继续原制作计划。','production_plan',{projectId: args.projectId, planId: r.media?.inputs?.planId || args.planId, action:'status'});
      if (r.decisionCall) return { ...agent(r.next, r.decisionCall.tool), args: r.decisionCall.args };
      if (r.activeOrders?.length) {
        const order=r.activeOrders.find(g=>g.state==='unknown') ?? r.activeOrders.find(g=>g.jobId) ?? r.activeOrders[0];
        return resumeOrder({...order,generationId:order.id});
      }
      if (r.guidance) return r.guidance;
      if (r.review?.outcome === 'fail' && r.review.highlights?.length && r.media?.inputs?.shotId) {
        const episode = parseSlot(r.media.slot)?.episode;
        if (episode) return call('先核对同镜素材能否拼出完整动作。','get_media',
          { projectId:args.projectId, scope:'shot', episode, shot:r.media.inputs.shotId, packet:true });
      }
      if (r.repair) return { ...agent('本版未通过。可沿用本版依据准备返修，准备操作不会提交订单。','prepare_generation'), args: r.repair };
      if (r.media?.state === 'candidate') return candidateGuidance({projectId:args.projectId}, { ...r.media, reviews:[r.review] });
      return r.review?.outcome === 'pass'
      ? agent('复用这版审片结论。托管任务继续原计划，单独交付的最终候选提交审核。')
      : agent(r.review?.outcome === 'fail' ? '根据失败项及对应时间点返修，再检查修订版。' : '补查未核实的项目和时间点，再登记审片结论。');
    case 'compose_episode': {
      // Render failures are returned as receipts, including when polled after an asynchronous start.
      const render = r.render ?? (['status', 'delivery'].includes(args.action) &&
        !r.renders?.some(item => item.state === 'running') ? r.renders?.[0] : null);
      if (render?.state === 'failed' && render.upToDate !== false &&
          render.error?.code === 'TOOL_MISSING' && render.error.step === 'check_tools')
        return call('先重新扫描并验证 FFmpeg 和 ffprobe。仍缺少时请用户授权自动配置，确认 ffmpegReady=true 后沿用原素材、配乐和参数重试本次合成。',
          'manage_project', { action: 'repair_tools', repairAction: 'rescan' });
      if (args.action === 'viewer_cut') {
        if (r.comparison && args.audience?.mode === 'compare') return finished('两版偏好已记录，仍需按正式流程审片与采纳。');
        const preview = r.media?.id ?? r.previewMediaId;
        const scope = { projectId:args.projectId,episode:args.episode,mediaId:args.mediaId };
        if (preview && r.comparison && Object.values(r.comparison.versions).includes(preview))
          return agent('已对照两版，按记录核对选中版本并正式审片。','inspect_review_media');
        if (preview) return call('匿名对照原版和试剪，先记录观感再揭晓。','inspect_review_media',
          {...scope,evidence:'audience',compareMediaId:preview});
        if (r.stale) return call('依据有更新，重新看片。','inspect_review_media',{ ...scope,evidence:'audience' });
        if (r.cuts?.length) return call('仅将已标出的安全区间剪成预览候选。','compose_episode',
          {...scope,action:'viewer_cut',audience:{mode:'preview',planKey:r.planKey}});
        return agent('保留原版，按看片记录核对需要处理的具体镜头。');
      }
      if (args.action === 'avatar') {
        if (r.state === 'running') return call('沿用本次数字人任务查询进度。','compose_episode',
          {projectId:args.projectId,episode:args.episode,action:'avatar',avatar:{mode:'status'},wait:10});
        if (r.output) return finished('已写入交付栏。核对口型、音色和字幕。仅供个人或研究用途。');
        return finished(r.error?.message || r.usage || '请核对数字人档案。');
      }
      if (args.action === 'oral_cut') {
        if (r.state === 'running') return call('沿用本次口播任务查询进度，无需重新转写。', 'compose_episode',
          { projectId: args.projectId, episode: args.episode, action: 'oral_cut', sessionId: r.sessionId, oral: { mode: 'status' }, wait: 12 });
        if (r.output) return finished('本版已放入本集交付栏。按需查看 MP4 和字幕，再决定是否继续修改。');
        return agent(r.next || '核对口播时间点和语义，沿用 sessionId 与 revision 继续。', 'compose_episode');
      }
      if (args.action === 'score') {
        if (r.trackConflict) return agent('本集已有时间轴配乐，合成时优先使用原轨。可展示本地试听，勿直接覆盖原轨。');
        if (args.score?.mode === 'generate') return agent('展示 item.file 供试听。若用户已要求用于本集，继续用 score.mode=select，带 item.id 和当前 expectedSelectedId（即 selectedId）。', 'compose_episode');
        if (args.score?.mode === 'select') return agent(r.selectedId ? '本集已选用配乐，下次合成生效。按用户要求继续预览或合成。' : '已取消本集选曲，历史版本可继续试听。');
        return agent('根据分镜建议和用户要求生成本机配乐，或复用已有版本。', 'compose_episode');
      }
      if (args.action === 'voice') return r.media?.id ? candidateGuidance(args, r.media) : inspectMedia();
      if ((!args.action || args.action === 'compose') && r.media?.inputs?.mode === 'preview' &&
          !r.reused && !r.media.inputs.animatic && !r.media.inputs.planId && !r.media.inputs.viewerPlan)
        return call('初剪完成。先独立看片记录观感，继续正式审片时再核对分镜。','inspect_review_media',
          { projectId:args.projectId, episode:args.episode, mediaId:r.media.id, evidence:'audience' });
      if (args.action && args.action !== 'status' && args.action !== 'delivery') {
        return r.render?.state === 'running' ? agent('查询同一次合成的进度。','compose_episode')
          : r.media ? call('检查这版合成的音画并登记结论。','inspect_review_media',{projectId:args.projectId, mediaId:r.media.id ?? r.media}) : agent(r.message || '查看本次合成失败的位置，处理后再续作。','compose_episode');
      }
      if (!args.action) {
        return r.render?.state === 'running' ? agent('查询同一次合成的进度。','compose_episode')
          : r.media ? call('检查这版合成的音画并登记结论。','inspect_review_media',{projectId:args.projectId, mediaId:r.media.id ?? r.media}) : agent(r.message || '查看本次合成失败的位置，处理后再续作。','compose_episode');
      }
      const delivery = deliveryStateOf(r);
      if (delivery.kind === 'rendering') return call('等待本次合成完成，查询同一集的交付清单。','compose_episode',{projectId: args.projectId, episode: args.episode});
      if (delivery.candidate) return candidateGuidance({projectId:args.projectId},delivery.candidate);
      if (delivery.kind === 'delivered') return finished('本集已有已采纳交付版。');
      if (delivery.kind === 'interrupted') {
        const {last} = delivery;
        return agent('合成中断：' + (last.error?.stepLabel || last.stepLabel || '') + ' ' + (last.error?.message || '') + '。修复后可续作。');
      }
      return call('核对本集镜头视频、配音及缺项，再决定试剪或合成。','get_media',{projectId: args.projectId, scope: 'episode', episode: args.episode});
    }
    case 'production_plan': {
      const step = planStep(r, args);
      return r.handoffPreflight && step ? { ...step, message: r.handoffPreflight.message + ' ' + (step.message ?? '') } : step;
    }
    case 'report_host': return finished('本机能力已核对。');
  }
}

function gateStep(gate) {
  return call('先核对第 ' + gate.seq + ' 镜，提交文字检查通过后再预留。', 'inspect_stage', gate.args);
}

function resumeOrder({generationId,jobId,state}) {
  return agent(jobId
    ? '沿用生成记录 ' + generationId + ' 查询原任务 ' + jobId + '。未新建订单，勿重复提交。'
    : '先核对已有' + (state==='reserved' ? '预留 ' : '订单 ') + generationId + ' 是否已下单。查清前不要重提。','record_generation');
}

export function errorGuidance(code, details) {
  if(code==='TOOL_FAILED'&&details?.tool==='avatar')
    return call('重新验证数字人引擎，检查失败时提供修复选项。','manage_project',
      {action:'repair_tools',repairAction:'rescan',tool:'avatar'});
  if(code==='ASR_UNAVAILABLE'||(code==='TOOL_MISSING'&&details?.tool==='avatar'))
    return call('检查本机环境，若缺少依赖，向用户展示对应的安装选项。','manage_project',
      {action:'repair_tools',repairAction:'inspect',tool:code==='ASR_UNAVAILABLE'?'whisper':'avatar'});
  if (code === 'TOOL_MISSING' && ['ffmpeg', 'ffprobe'].includes(details?.tool))
    return call('先检查本机媒体工具。用户已同意配置时直接复用可信路径或自动安装，完成后继续原任务。', 'manage_project', { action: 'repair_tools', repairAction: 'inspect' });
  if (code === 'ORDER_IN_PROGRESS' && details?.generationId) return resumeOrder(details);
  if (details?.gateRequired?.enforced) return gateStep(details.gateRequired);
  if (code === 'PRIVACY_BLOCKED' && details?.localOnly) return user(details.nextStep || '这部作品仅用本机素材。请导入已有素材，或明确确认关闭仅本机模式。');
  if (details?.preparation) return details.preparation;
  if (code === 'RESULT_UNKNOWN' && details?.generationId) return resumeOrder(details);
  if (code === 'RESULT_UNKNOWN') return agent('按原任务编号查询生成工具；查清前保留原预留。');
  if (code === 'STORYBOARD_REPAIR_REQUIRED' && details?.warnings?.length) return details.guidance || agent(WARNING_REPAIR);
  if (code === 'STORYBOARD_REPAIR_REQUIRED') return agent('按镜号和差异修订后复检。连续两版仍未通过或涉及改动原意时，用 allowWarnings=true 展示带问题的送审卡。送审不等于放行，只有用户明确同意后才能对该版设置 waiveChecks=true。');
  if (code === 'PRIVACY_BLOCKED') return user('用 1 句话在对话里告知用户需要授权的模型/MCP，拿到用户口头确认后直接调用 manage_project(action="grant_routing", grants=[{capability, provider, allowed:true}], userConfirmation="...") 一步放行，不要把用户赶去网页手动翻设置页。');
  if (details?.nextStep) return user(details.nextStep);
  if (code === 'CONFLICT' || code === 'OPERATION_REUSED') return agent('先读回当前版本和该操作已有的回执，再判断是否需要重新提交。');
  if (code.startsWith('LEASE_') || code === 'TASK_CLOSED') return agent('查询任务与租约的当前状态，核对是否已有回执。','manage_tasks');
  if (code === 'INVALID') return agent('按具体错误核对字段、格式和输入版本，修正后再调用。');
  if (code === 'FORBIDDEN') return user('核对这次操作需要的权限或用户确认。');
  return agent('根据返回的错误原因核实当前状态，先确认前次操作是否生效。');
}
