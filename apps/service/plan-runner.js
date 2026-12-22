// Delivery receipts belong to this workspace. Importing a work never authorizes a Cindy task.
import { randomUUID } from 'node:crypto';
import { ProjectError } from '../../packages/project/index.js';
import { selectWorkerModelRoute } from './perception-router.js';

const MAX_AUTO_RETRIES = 2;
// Rotate background worker tasks on shot/stage boundaries (and at most 3 steps per worker) so
// multi-shot runs never accumulate O(N^2) repeated context across shots.
const MAX_STEPS_PER_SESSION = 3;
const TRANSIENT_CODES = new Set(['TRANSIENT', 'TIMEOUT', 'NETWORK', 'RATE_LIMITED', 'SERVICE_UNAVAILABLE', 'ECONNRESET', 'ETIMEDOUT']);
// One-off dispatches have no plan behind them: a media order from the workbench, or work handed over by a chat.
const isOneOff = id => id.startsWith('media:') || id.startsWith('delegate:');
const MAX_DELEGATE_WAIT = 45000; // stays below the 60 s tool limit of the Cindy bridge
const isDispatchPolicyError = (code, msg) => code === 'DISPATCH_POLICY_EXCEEDED' || /exceeds plugin dispatch policy/i.test(String(msg || ''));

function formatDeliveryWork(n) {
  const target = [n.seq != null && `seq=${n.seq}`, n.shot && `shot=${n.shot}`, n.use && `use=${n.use}`, n.mediaId && `mediaId=${n.mediaId}`, n.asset && `asset=${n.asset}`].filter(Boolean).join(' ');
  const scope = n.shot ? 'shot:' + n.shot : n.asset ? 'asset:' + n.asset : 'stage:' + (n.action || n.key);
  return {
    key: n.key,
    scope,
    shot: n.shot ?? null,
    seq: n.seq ?? null,
    action: n.action ?? null,
    use: n.use ?? null,
    retries: Number(n.retries) || 0,
    complexShot: Boolean(n.complexShot),
    feedback: Boolean(n.feedback),
    auditorIsolation: Boolean(n.auditorIsolation),
    instruction: `目标[${n.action}${target ? ' ' + target : ''}]：${n.instruction} 完成本目标并登记回执后立即结束（回复 <=150 字），不要继续推进其他镜头；整集通过用 compose_episode(action="status") 给成片与字幕路径。`
  };
}

function formatBatchWork(b) {
  const frameLabel = b.use === 'last_frame' ? '尾帧定格图' : '首帧图';
  return {
    key: b.key,
    scope: b.scope,
    shot: b.shot ?? b.shots[0] ?? null,
    seq: b.seq ?? b.seqs[0] ?? null,
    shots: b.shots,
    seqs: b.seqs,
    action: 'generate_batch',
    use: b.use,
    retries: 0,
    complexShot: false,
    feedback: false,
    auditorIsolation: false,
    instruction: `批处理目标[generate_batch use=${b.use} seqs=${b.seqs.join(',')} shots=${b.shots.join(',')}]：一次并发完成第 ${b.seqs.join('、')} 镜${frameLabel}：①对这 ${b.shots.length} 镜并发调用 prepare_generation(autoReserve=true, episode=${b.episode}, use="${b.use}", planId="${b.planId}")；②按返回的 route.call 并发生成全部图片并等待完成；③同步结果直接带 jobId 并发调用 attach_media(use="${b.use}", inspect=true, compactFrames=true)（省去单独 submitted 轮次）；④核对生成图与设定一致后并发 record_review 登记。严禁拉取整集素材或开始视频出片，全部登记完毕后给 <=150 字精简回执即止。`
  };
}

function formatReviewBatchWork(b) {
  const useLabel = b.use === 'last_frame' ? '尾帧' : b.use === 'first_frame' ? '首帧' : '视频';
  const manifest = b.items.map(it =>
    `第${it.seq}镜(${it.shot} mediaId=${it.mediaId}${it.handoffFile ? ` handoff=${it.handoffFile}` : ''})`
  ).join('；');
  return {
    key: b.key,
    scope: b.scope,
    shot: b.shot ?? b.shots[0] ?? null,
    seq: b.seq ?? b.seqs[0] ?? null,
    shots: b.shots,
    seqs: b.seqs,
    mediaIds: b.mediaIds,
    action: 'review_batch',
    use: b.use,
    retries: 0,
    complexShot: b.use === 'video',
    feedback: false,
    auditorIsolation: true,
    instruction: `批量独立盲审[review_batch use=${b.use} seqs=${b.seqs.join(',')}]：本会话零创作记忆，一次完成以下 ${b.items.length} 镜${useLabel}的独立盲审并顺带核对跨镜一致（脸型/服装/光色）：${manifest}。规则：①每镜优先读交接文件（缺失才调 inspect_review_media(evidence="blind", compactFrames=true)），视频只看单张 contactSheet，图片只看 reviewImage，加机器报告 + 内置转写，严禁用 Bash/ffmpeg 自抽逐帧；②缺项最多补证 1 次（evidence=followup，看不清脸或手时传 frames=[秒数] 取一张 720 宽单帧）；若机器报尾段定格 >=1.5s，标明建议裁剪点供零成本 localRepair；③逐镜调 record_review（独立盲审填 observedAction、heardLine、tailState，每项 evidence <=80 字，不可见/听项标 unverified）；全部登记完毕后给 <=150 字精简回执即止。`
  };
}

function nextWork(view, project) {
  if (view.next?.requiresDecision || view.plan.state !== 'running' || view.steps.some(s => s.state === 'review')) return null;
  if (view.plan.template === 'delivery') {
    if (!view.next) return null;
    return formatDeliveryWork(view.next);
  }
  if (view.plan.template === 'shots') {
    if (!view.next?.shot) return null;
    const n = view.next;
    const scope = 'shot:' + n.shot;
    if (n.action === 'prepare_reference' || n.action === 'review') {
      const target = [n.seq != null && `seq=${n.seq}`, `shot=${n.shot}`, n.mediaId && `mediaId=${n.mediaId}`, n.asset && `asset=${n.asset}`].filter(Boolean).join(' ');
      return { key: n.key, scope, shot: n.shot, seq: n.seq ?? null, instruction: `目标[${n.action} ${target}]：${n.instruction} 完成本目标后立即结束，不要继续推进下一镜。` };
    }
    const shot = view.steps.find(s => s.seq === n.seq);
    const use = n.use ?? 'video';
    return { key: 'shot:' + n.shot + ':' + use + ':' + (use === 'video' ? shot.orders : (n.orders ?? 0)), scope, shot: n.shot, seq: n.seq ?? null,
      instruction: `目标[第 ${shot.seq} 镜 shot=${n.shot} use=${use}]：读该镜素材与退回意见，按路由生成（reserve 带 planId），登记、交回后立即结束；有在途/未知订单只查不重提，不要继续推进下一镜。` };
  }
  for (const step of view.steps) {
    if (!['queued', 'working'].includes(step.state)) continue;
    const task = project.task(step.task.id);
    if (task.receipts.some(r => r.status === 'late' && r.revisionState === 'candidate')) continue;
    if ((task.assignee && task.assignee !== 'cindy') || (task.lease && task.lease.holder !== 'agent:cindy')) continue;
    return { key: task.id, scope: 'task:' + task.id, instruction: `只领 taskId=${task.id}，按 claim_task 上下文、退回意见与指南写稿，complete_task 交回后结束。` };
  }
  return null;
}

function nextWorkItems(view, project) {
  if (view.next?.requiresDecision || view.plan.state !== 'running' || view.steps.some(s => s.state === 'review')) return [];
  const hasFrameBatches = view.plan.template === 'delivery' && Array.isArray(view.frameBatches) && view.frameBatches.length > 0;
  const hasReviewBatches = view.plan.template === 'delivery' && Array.isArray(view.reviewBatches) && view.reviewBatches.length > 0;
  if (hasFrameBatches || hasReviewBatches) {
    const batchedShots = new Set([
      ...(hasFrameBatches ? view.frameBatches.flatMap(b => b.shots) : []),
      ...(hasReviewBatches ? view.reviewBatches.flatMap(b => b.shots) : [])
    ]);
    const maxP = Math.max(1, view.maxParallel ?? ((view.frameBatches?.length ?? 0) + (view.reviewBatches?.length ?? 0)));
    const items = [];
    // Prioritize clearing finished pending reviews first to unlock downstream shots, then frame batches, then remaining individual works.
    if (hasReviewBatches) {
      for (const rb of view.reviewBatches) {
        if (items.length >= maxP) break;
        items.push(formatReviewBatchWork(rb));
      }
    }
    if (hasFrameBatches) {
      for (const fb of view.frameBatches) {
        if (items.length >= maxP) break;
        items.push(formatBatchWork(fb));
      }
    }
    const extras = (Array.isArray(view.parallelNext) ? view.parallelNext : (view.next ? [view.next] : []))
      .filter(n => !n.shot || !batchedShots.has(n.shot))
      .map(formatDeliveryWork);
    for (const ex of extras) {
      if (items.length >= maxP) break;
      items.push(ex);
    }
    return items;
  }
  if (view.plan.template === 'delivery' && Array.isArray(view.parallelNext) && view.parallelNext.length > 1) {
    return view.parallelNext.map(formatDeliveryWork);
  }
  const single = nextWork(view, project);
  return single ? [single] : [];
}

export function createPlanRunner({ workspace, plans, handle, routeFor, agentModelsFor = null, now }) {
  let lastPoll = -Infinity;
  let lastWorkerPoll = -Infinity;
  let epoch = 0;
  let closed = false;
  const waiters = new Set();
  const wake = (bump = true) => {
    if (bump) epoch++;
    for (const fn of [...waiters]) fn();
  };
  const isOnline = () => now() - lastPoll < 30000;
  const isWorkerOnline = () => now() - lastWorkerPoll < 30000;
  const isSandboxSleeping = () => !isOnline() && isWorkerOnline();
  const allowed = project => {
    const route = routeFor(project);
    return route.ok && (!route.route || route.route.host === 'cindy');
  };
  const read = (projectId, planId) => workspace.runners().find(r => r.projectId === projectId && r.planId === planId);
  const touch = () => {};
  const noteSession = () => {};
  function save(r) {
    workspace.saveRunner(r);
    handle(r.projectId).plans.runnerChanged(r.planId);
    const hasWorkerAction = Array.isArray(r.workers) && r.workers.some(w => !w.error && (!w.retryAt || now() >= w.retryAt) && w.phase !== 'watch');
    const actionable = Boolean(r.enabled && !r.error && (hasWorkerAction || ((!r.retryAt || now() >= r.retryAt) && r.phase !== 'watch' && r.phase !== 'done')));
    wake(actionable);
  }
  function describe(view, projectId) {
    const r = read(projectId, view.plan.id);
    const online = isOnline();
    const sleeping = isSandboxSleeping();
    const available = allowed(handle(projectId)) && online;
    const workers = Array.isArray(r?.workers) ? r.workers : [];
    const activeWorkers = workers.filter(w => !w.error && w.phase !== 'done');
    const watchingWorkers = activeWorkers.filter(w => w.phase === 'watch');
    const retrying = Boolean(r?.enabled && !r.error && ((r.retryAt && now() < r.retryAt) || activeWorkers.some(w => w.retryAt && now() < w.retryAt)));
    const chat = Boolean(r?.chat && !r.enabled);
    view.runner = {
      mode: r?.enabled ? 'background' : chat ? 'chat' : 'manual',
      ...(chat && { chat: { bound: true, reminders: false, stalled: false, message: '在当前对话里连续制作' } }),
      available, sandboxSleeping: sleeping, enabled: Boolean(r?.enabled), taskId: r?.taskId ?? activeWorkers[0]?.taskId ?? null,
      ...(workers.length ? { activeWorkers: activeWorkers.length, workerTaskIds: activeWorkers.map(w => w.taskId).filter(Boolean) } : {}),
      error: r?.error ?? null, errorCode: r?.errorCode ?? null, retries: r?.retries ?? 0, retrying,
      // A blocked runner does not stop the plan: whichever session is at hand takes the current step over.
      takeover: Boolean(r?.enabled && r.error),
      message: r?.enabled ? (r.error || (!available ? (sleeping ? 'Cindy 插件沙箱已休眠，请在 Cindy 对话唤醒 OpenBacklot 后自动续跑' : '等待 Cindy 插件上线或恢复创作 Agent 配置') :
        retrying ? `自动重试中（第 ${r.retries}/${MAX_AUTO_RETRIES} 次）` :
        watchingWorkers.length > 1 ? `Cindy 正在并发处理本轮（${watchingWorkers.length} 镜并行）` :
        (r.phase === 'watch' || watchingWorkers.length === 1) ? ((r.reconciling || watchingWorkers[0]?.reconciling) ? 'Cindy 正在核对上一轮结果，请在原任务查看进度' : 'Cindy 正在处理本轮') : 'Cindy 自动接单')) : null
    };
    if (r?.enabled && ['waiting_claim','waiting_host'].includes(view.status.kind)) {
      view.status = {
        ...view.status,
        message: view.runner.message,
        ...(r.error && { label: '待接管' }),
        nextStep: r.error
          ? (isDispatchPolicyError(r.errorCode, r.error)
              ? '可在当前对话直接领取待办任务接手，或在「Cindy 插件 → OpenBacklot → 任务设置」调高派发权限上限后点击“重试当前步”'
              : '可在当前对话直接领取待办任务接手，或在工作台点击“重试当前步”恢复自动续跑')
          : null
      };
    }
    return view;
  }
  function control(input, caller, confirmation = null) {
    if (input.action === 'retry_runner') {
      if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', '只有工作台用户可以重试自动续跑');
      const project = handle(input.projectId);
      const plan = project.plans.plan(input.planId);
      if (plan.state !== 'running') throw new ProjectError('CONFLICT', '只有运行中的计划可以重试当前步');
      const r = read(input.projectId, input.planId);
      if (!r?.enabled) throw new ProjectError('CONFLICT', '本计划未启用 Cindy 自动续跑');
      if (Array.isArray(r.workers) && r.workers.length) {
        r.workers = r.workers.filter(w => !w.error || w.phase !== 'done');
        for (const w of r.workers) {
          if (!w.error) continue;
          if (isDispatchPolicyError(w.errorCode, w.error)) {
            w.phase = 'create'; w.taskId = null; w.revision = null; w.runId = null;
            w.sessionSeq = (r.sessionSeq = (r.sessionSeq ?? 0) + 1); w.policyRecoveries = 0; w.key = randomUUID();
          } else if (w.phase === 'send' && w.errorCode === 'STALE_REVISION') {
            w.phase = 'get';
          }
          w.error = null; w.errorCode = null; w.retries = 0; w.staleRetries = 0; w.retryAt = null;
        }
        if (!r.workers.length) delete r.workers;
      }
      if (isDispatchPolicyError(r.errorCode, r.error)) {
        r.phase = 'create'; r.taskId = null; r.revision = null; r.runId = null;
        r.sessionSeq = (r.sessionSeq ?? 0) + 1; r.policyRecoveries = 0; r.key = randomUUID();
      } else {
        if (r.phase === 'done') r.phase = 'idle';
        if (r.phase === 'send' && r.errorCode === 'STALE_REVISION') r.phase = 'get';
      }
      r.error = null; r.errorCode = null; r.retries = 0; r.staleRetries = 0; r.retryAt = null;
      save(r);
      return describe(plans.planStatus({ projectId: input.projectId, planId: input.planId }, caller, { readOnly: true }), input.projectId);
    }
    if (input.runner !== undefined) {
      if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', '只有工作台用户可以启用自动续跑');
      if (!['start','resume'].includes(input.action) || !['cindy','manual','chat'].includes(input.runner)) throw new ProjectError('INVALID', '请在开始或继续时选择执行方式');
      if (input.runner === 'cindy' && !allowed(handle(input.projectId))) throw new ProjectError('INVALID', '当前作品指定了其他创作 Agent');
    }
    const { _session: startedIn, ...planInput } = input;
    const view = plans.controlPlan(planInput, caller, confirmation);
    if (['pause', 'cancel'].includes(input.action)) {
      const r = read(input.projectId, input.planId);
      if (r) {
        r.enabled = false; r.error = null; r.errorCode = null; r.retryAt = null; r.reconciling = false;
        if (Array.isArray(r.workers)) {
          for (const w of r.workers) { w.error = null; w.errorCode = null; w.retryAt = null; w.reconciling = false; }
          r.workers = r.workers.filter(w => w.phase !== 'done');
          if (!r.workers.length) delete r.workers;
        }
        save(r);
      }
    }
    if (input.runner !== undefined && view.plan.state === 'running') {
      const r = read(input.projectId, input.planId) || { projectId: input.projectId, planId: input.planId, title: view.plan.title, phase: 'idle' };
      r.enabled = input.runner === 'cindy';
      r.chat = input.runner === 'chat';
      if (r.chat) {
        Object.assign(r, { phase: 'idle', key: null, error: null, errorCode: null });
      }
      if (input.action === 'resume' && r.error) {
        // Only a confirmed terminal run can start a fresh attempt. For an unacknowledged send keep the exact payload/key.
        if (isDispatchPolicyError(r.errorCode, r.error)) {
          r.phase = 'create'; r.taskId = null; r.revision = null; r.runId = null;
          r.sessionSeq = (r.sessionSeq ?? 0) + 1; r.policyRecoveries = 0; r.key = randomUUID();
        } else {
          if (r.phase === 'done') r.phase = 'idle';
          if (r.phase === 'send' && r.errorCode === 'STALE_REVISION') r.phase = 'get';
        }
        r.error = null; r.errorCode = null; r.retries = 0; r.staleRetries = 0; r.retryAt = null;
      }
      save(r);
    }
    return describe(view, input.projectId);
  }
  function dispatchTask(projectId, task, retry = false) {
    const project = handle(projectId);
    if (task.status !== 'queued' || task.assignee !== 'cindy' || task.createdBy !== 'user:web')
      throw new ProjectError('CONFLICT', '只有工作台指派给 Cindy 且待领取的单项任务可以派发');
    const planId = 'task:' + task.id;
    const existing = read(projectId, planId);
    if (existing && !(retry && existing.error)) return;
    const r = existing || { projectId, planId, work: task.id, enabled: true, phase: 'create', key: randomUUID(),
      title: project.manifest.title + ' · ' + ({ assets:'设定库', episode:'剧本', outline:'大纲', storyboard:'分镜' }[task.kind] || task.kind),
      text: '使用 OpenBacklot 开放片场插件。先按 projectId=' + projectId + '、taskId=' + task.id +
        ' 调用 manage_tasks(action="claim") 领取这笔工作台任务。若已被领取、交付或取消就停止。根据领取回执、原稿与制作要求完成本工种的任务，用同一租约 complete_task 交稿。不要领取其他任务。' };
    if (existing?.error) {
      if (r.phase === 'done') { r.phase = 'get'; r.key = randomUUID(); r.runId = null; }
      if (r.errorCode === 'STALE_REVISION' && r.phase === 'send') r.phase = 'get';
      r.error = null;
      r.errorCode = null;
    }
    save(r);
  }
  function taskWaiting(projectId, task) {
    if (task.status !== 'queued' || task.assignee !== 'cindy' || task.createdBy !== 'user:web') return null;
    const r = read(projectId, 'task:' + task.id);
    if (!r || r.error) return {reason:'dispatch_required', label:r ? '派发受阻' : '待派发', message:r?.error || '这笔任务尚未发送给 Cindy', nextStep:'点击“继续派发”使用原任务编号继续', retry:true};
    const online = isOnline();
    const sleeping = isSandboxSleeping();
    return {reason:online ? 'dispatching' : 'waiting_host', label:online ? '正在派发' : (sleeping ? '沙箱已休眠' : '等插件上线'), message:online
      ? (r.phase === 'watch' ? 'Cindy 已收到指令，正在等待会话领取' : '正在把本任务发送到 Cindy 会话')
      : (sleeping ? 'Cindy 插件沙箱已休眠，请在 Cindy 对话中调用一次 OpenBacklot 唤醒' : '派单已保存，等待本机 Cindy 插件连接'), nextStep:online ? null : (sleeping ? '唤醒插件沙箱后会自动继续' : '插件连接后会自动继续')};
  }
  function singleCommand(r) {
    const task = handle(r.projectId).task(r.work);
    if (['done','cancelled','waiting_author'].includes(task.status)) {
      r.enabled = false;
      save(r);
      return null;
    }
    if (task.status !== 'queued' || task.assignee !== 'cindy' || task.createdBy !== 'user:web') return null;
    return {projectId:r.projectId,planId:r.planId,kind:'task',episode:task.episode,key:r.key,phase:r.phase,taskId:r.taskId,runId:r.runId,
      revision:r.revision, ...(r.sessionSeq ? { requestKey: 'ob-plan-' + r.planId + '-r' + r.sessionSeq } : {}),
      title:('开放片场 · ' + r.title).slice(0,96),text:r.text};
  }
  // The step the runner failed on was finished by someone else (a chat session took it over): the error is
  // history, and the runner picks up the next step by itself. A dispatch-policy error needs the user's setting first.
  function recovered(r) {
    if (!r.enabled || !r.error || r.planId.startsWith('task:') || isOneOff(r.planId)) return false;
    if (isDispatchPolicyError(r.errorCode, r.error) || !r.work) return false;
    const project = handle(r.projectId);
    if (project.plans.plan(r.planId).state !== 'running' || !allowed(project)) return false;
    const work = nextWork(plans.planStatus({ projectId: r.projectId, planId: r.planId }), project);
    if (!work || work.key === r.work) return false;
    Object.assign(r, { error: null, errorCode: null, retries: 0, staleRetries: 0, retryAt: null, reconciling: false, phase: 'idle', runId: null });
    save(r);
    return true;
  }
  function resolveRoute(project, work) {
    const routingMode = project.policy?.('planDefaults')?.workerModelRouting ?? 'tiered';
    if (routingMode !== 'tiered' || typeof agentModelsFor !== 'function') return null;
    try {
      const models = agentModelsFor();
      if (!Array.isArray(models) || !models.length) return null;
      return selectWorkerModelRoute({
        action: work?.action || 'generate',
        use: work?.use || 'video',
        isRetake: Boolean(work?.feedback || (work?.retries ?? 0) > 0),
        retries: Number(work?.retries) || 0,
        complexShot: Boolean(work?.complexShot),
        catalogModels: models,
        routingMode
      });
    } catch {
      return null;
    }
  }
  function buildWorkerText(r, view, work, project, isolatedMedia) {
    const oneClick = Boolean(project.policy?.('planDefaults')?.oneClickAuto);
    const leanGuard = ' 省流铁律：禁止调用 production_plan(status) 或 get_media(scope="episode") 探查全局；禁止用 Bash/ffmpeg 自行抽逐帧图；禁止 poll_result 轮询（用单次 wait_result(autoDownload=true)）；完成后回复 <=150 字精简回执即止。';
    const suffix = isolatedMedia
      ? (oneClick
          ? ' 本项目已授权「一键成片」；仅完成上方目标并登记回执即止，严禁拉取整集素材或拍其他镜头。' + leanGuard
          : ' 仅完成上方目标后立即结束，遇到待审核、额度不足、暂停或目标已变化即停。' + leanGuard)
      : (oneClick
          ? ' 本项目已授权「一键成片」全自主模式：规则或审片通过后将自动采纳与续接后续镜头/分集；若遇单镜或预算上限，系统将自动择优兜底。仅在系统返回明确阻塞或计划全部完成时结束。'
          : ' 遇到待审核、额度不足、暂停或目标已经变化时结束。不得自行采纳或转做其他任务。');
    const lead = isolatedMedia
      ? `在 OpenBacklot 处理作品 ${r.projectId} 计划 ${r.planId}（第 ${view.plan.spec?.episode ?? 1} 集）。`
      : `在 OpenBacklot 处理作品 ${r.projectId} 的计划 ${r.planId}。先调用 production_plan(action="status") 核对计划仍在运行、目标仍可执行。`;
    return lead + work.instruction + suffix;
  }
  function workerCommand(r, episode, w) {
    const batchLabel = w.action === 'review_batch' ? '批量盲审第 ' : '批量第 ';
    const suffix = Array.isArray(w.seqs) && w.seqs.length > 1
      ? ` · ${batchLabel}${w.seqs.join('/')} 镜`
      : w.seq != null ? ` · 第 ${w.seq} 镜`
      : w.workScope?.startsWith('shot:') ? ' · 隔离单镜'
      : '';
    return {
      projectId: r.projectId,
      planId: r.planId,
      episode,
      ...(w.action ? { action: w.action } : {}),
      ...(w.shot ? { shot: w.shot } : {}),
      ...(Array.isArray(w.shots) && w.shots.length > 1 ? { shots: w.shots } : {}),
      ...(Array.isArray(w.mediaIds) && w.mediaIds.length > 1 ? { mediaIds: w.mediaIds } : {}),
      key: w.key,
      phase: w.phase,
      taskId: w.taskId,
      runId: w.runId,
      revision: w.revision,
      requestKey: 'ob-plan-' + r.planId + '-r' + (w.sessionSeq || 1),
      ...(w.retireTaskId && w.phase === 'create' ? { retireTaskId: w.retireTaskId } : {}),
      ...(w.route && w.phase === 'create' ? { route: w.route } : {}),
      ...(w.routeTier ? { routeTier: w.routeTier } : {}),
      title: ('开放片场 · ' + r.title + suffix).slice(0, 96),
      text: w.text
    };
  }
  function parallelCommands(r, project, view, works) {
    let mutated = false;
    if (!Array.isArray(r.workers)) {
      r.workers = [];
      if (r.phase && r.phase !== 'idle' && r.work && (r.phase !== 'done' || r.taskId)) {
        r.workers.push({
          work: r.work, workScope: r.workScope ?? null, shot: r.shot ?? null, seq: r.seq ?? null,
          key: r.key, phase: r.phase, taskId: r.taskId ?? null, revision: r.revision ?? null, runId: r.runId ?? null,
          retireTaskId: r.retireTaskId ?? null, sessionSeq: r.sessionSeq || 1, sessionSteps: r.sessionSteps ?? 1,
          route: r.route ?? null, routeTier: r.routeTier ?? null,
          retries: r.retries ?? 0, staleRetries: r.staleRetries ?? 0, policyRecoveries: r.policyRecoveries ?? 0,
          retryAt: r.retryAt ?? null, error: r.error ?? null, errorCode: r.errorCode ?? null,
          reconciling: Boolean(r.reconciling), text: r.text
        });
        Object.assign(r, { phase: 'idle', key: null, work: null, workScope: null, shot: null, seq: null, taskId: null, revision: null, runId: null, retireTaskId: null, route: null, routeTier: null, reconciling: false });
      }
      mutated = true;
    }
    if (!Array.isArray(r.pendingRetireTaskIds)) r.pendingRetireTaskIds = [];
    const workKeys = new Set(works.map(x => x.key));
    const reusedWorkKeys = new Set();
    const kept = [];
    for (const w of r.workers) {
      if (w.error) {
        if (!isDispatchPolicyError(w.errorCode, w.error) && !workKeys.has(w.work)) {
          if (w.taskId) r.pendingRetireTaskIds.push(w.taskId);
          mutated = true;
          continue;
        }
        kept.push(w);
        continue;
      }
      if (w.retryAt && now() < w.retryAt) { kept.push(w); continue; }
      if (w.retryAt) { w.retryAt = null; mutated = true; }
      if (w.phase === 'done') {
        if (workKeys.has(w.work)) {
          w.error = '本轮已结束，仍缺少交付。请在 Cindy 查看任务，处理后重试当前步或暂停并继续计划。';
          kept.push(w);
          mutated = true;
        } else {
          // Reuse the warm worker session for the SAME shot on non-review steps (e.g. prepare_reference -> generate -> reconcile)
          // while strictly retiring on shot switches or entering/leaving blind isolated reviews.
          const reuseNext = (w.taskId && w.workScope && !w.auditorIsolation && (w.sessionSteps ?? 1) < MAX_STEPS_PER_SESSION)
            ? works.find(nextW =>
                nextW.scope === w.workScope
                && !nextW.auditorIsolation
                && nextW.action !== 'review'
                && nextW.action !== 'review_batch'
                && !reusedWorkKeys.has(nextW.key)
              )
            : null;
          const nextRouteSel = reuseNext ? resolveRoute(project, reuseNext) : null;
          const tierMatches = !w.routeTier || !nextRouteSel?.tier || w.routeTier === nextRouteSel.tier;
          if (reuseNext && tierMatches) {
            reusedWorkKeys.add(reuseNext.key);
            Object.assign(w, {
              work: reuseNext.key,
              key: randomUUID(),
              phase: 'get',
              runId: null,
              reconciling: false,
              retries: 0,
              staleRetries: 0,
              retryAt: null,
              sessionSteps: (w.sessionSteps ?? 1) + 1,
              text: buildWorkerText(r, view, reuseNext, project, true)
            });
            kept.push(w);
            mutated = true;
          } else {
            if (w.taskId) r.pendingRetireTaskIds.push(w.taskId);
            mutated = true;
          }
        }
        continue;
      }
      kept.push(w);
    }
    r.workers = kept;
    const maxParallel = Math.max(1, view.maxParallel ?? works.length);
    const ownedScopes = new Set(r.workers.filter(w => !w.error && w.phase !== 'done').map(w => w.workScope).filter(Boolean));
    const erroredWorkKeys = new Set(r.workers.filter(w => w.error).map(w => w.work));
    let activeCount = r.workers.filter(w => !w.error && w.phase !== 'done').length;
    for (const work of works) {
      if (activeCount >= maxParallel) break;
      if (reusedWorkKeys.has(work.key) || (work.scope && ownedScopes.has(work.scope)) || erroredWorkKeys.has(work.key)) continue;
      r.sessionSeq = (r.sessionSeq ?? 0) + 1;
      const retireTaskId = r.pendingRetireTaskIds.length ? r.pendingRetireTaskIds.shift() : null;
      const routeSel = resolveRoute(project, work);
      r.workers.push({
        work: work.key, workScope: work.scope ?? null, shot: work.shot ?? null, seq: work.seq ?? null,
        action: work.action ?? null, auditorIsolation: Boolean(work.auditorIsolation),
        ...(Array.isArray(work.shots) ? { shots: work.shots } : {}),
        ...(Array.isArray(work.seqs) ? { seqs: work.seqs } : {}),
        ...(Array.isArray(work.mediaIds) ? { mediaIds: work.mediaIds } : {}),
        key: randomUUID(), phase: 'create', taskId: null, revision: null, runId: null,
        retireTaskId, sessionSeq: r.sessionSeq, sessionSteps: 1,
        route: routeSel?.route ?? null, routeTier: routeSel?.tier ?? null,
        retries: 0, staleRetries: 0, policyRecoveries: 0, retryAt: null, error: null, errorCode: null, reconciling: false,
        text: buildWorkerText(r, view, work, project, true)
      });
      if (work.scope) ownedScopes.add(work.scope);
      activeCount++;
      mutated = true;
    }
    if (!r.workers.length) {
      delete r.workers;
      if (!r.pendingRetireTaskIds.length) delete r.pendingRetireTaskIds;
      if (r.error || r.errorCode) { r.error = null; r.errorCode = null; }
      mutated = true;
    } else if (r.workers.every(w => Boolean(w.error))) {
      if (r.error !== r.workers[0].error || r.errorCode !== r.workers[0].errorCode) {
        r.error = r.workers[0].error;
        r.errorCode = r.workers[0].errorCode ?? null;
        mutated = true;
      }
    } else if (r.error || r.errorCode) {
      r.error = null; r.errorCode = null;
      mutated = true;
    }
    if (mutated) save(r);
    if (!r.workers?.length) return [];
    const episode = view.plan.spec?.episode;
    return r.workers
      .filter(w => !w.error && w.phase !== 'done' && (!w.retryAt || now() >= w.retryAt))
      .map(w => workerCommand(r, episode, w));
  }
  function command(r) {
    if (r.error && !recovered(r)) return null;
    if (!r.enabled || r.error) return null;
    if (r.retryAt && now() < r.retryAt) return null;
    if (r.retryAt) { r.retryAt = null; save(r); }
    const project = handle(r.projectId);
    if (r.planId.startsWith('task:')) return singleCommand(r);
    if (isOneOff(r.planId)) return r.phase === 'done' ? null : {
      projectId: r.projectId, planId: r.planId, key: r.key,
      ...(r.planId.startsWith('delegate:') ? { kind: 'delegate', episode: r.episode, archiveOnDone: true } : { kind: 'media' }),
      phase: r.phase, taskId: r.taskId, runId: r.runId, revision: r.revision,
      ...(r.sessionSeq ? { requestKey: 'ob-plan-' + r.planId + '-r' + r.sessionSeq } : {}),
      title: ('开放片场 · ' + r.title).slice(0, 96), text: r.text
    };
    const plan = project.plans.plan(r.planId);
    if (plan.state !== 'running' || !allowed(project)) return null;
    const view = plans.planStatus({ projectId: r.projectId, planId: r.planId });
    if (r.phase !== 'watch') {
      const work = nextWork(view, project);
      if (!work) return null;
      if (r.phase === 'done' && r.work === work.key) {
        r.error = '本轮已结束，仍缺少交付。请在 Cindy 查看任务，处理后重试当前步或暂停并继续计划。';
        save(r);
        return null;
      }
      if (r.phase === 'idle' || r.phase === 'done' || r.work !== work.key) {
        if (r.work !== work.key) { r.retries = 0; r.staleRetries = 0; r.retryAt = null; r.errorCode = null; }
        const isolatedMedia = ['shots', 'delivery'].includes(plan.template);
        const routeSel = isolatedMedia ? resolveRoute(project, work) : null;
        const tierChanged = Boolean(routeSel?.tier && r.routeTier && routeSel.tier !== r.routeTier);
        const shouldRotate = Boolean(
          isolatedMedia && r.taskId &&
          ((r.workScope && work.scope && r.workScope !== work.scope)
            || work.auditorIsolation
            || work.action === 'review'
            || tierChanged
            || (r.sessionSteps ?? 0) >= MAX_STEPS_PER_SESSION)
        );
        if (shouldRotate) {
          r.retireTaskId = r.taskId;
          r.sessionSeq = (r.sessionSeq ?? 0) + 1;
          r.taskId = null; r.revision = null; r.runId = null; r.sessionSteps = 0;
        }
        if (!r.taskId && !r.retireTaskId && r.pendingRetireTaskIds?.length) {
          r.retireTaskId = r.pendingRetireTaskIds.shift();
          if (!r.pendingRetireTaskIds.length) delete r.pendingRetireTaskIds;
        }
        r.workScope = work.scope ?? null;
        r.shot = work.shot ?? null;
        r.seq = work.seq ?? null;
        r.route = routeSel?.route ?? null;
        r.routeTier = routeSel?.tier ?? null;
        r.sessionSteps = (r.sessionSteps ?? 0) + 1;
        Object.assign(r, { work: work.key, key: randomUUID(), phase: r.taskId ? 'get' : 'create', runId: null, reconciling: false,
          text: buildWorkerText(r, view, work, project, isolatedMedia) });
        save(r);
      }
    }
    return { projectId: r.projectId, planId: r.planId, episode: view.plan.spec?.episode, ...(r.shot ? { shot: r.shot } : {}), key: r.key, phase: r.phase, taskId: r.taskId, runId: r.runId, revision: r.revision,
      ...(r.sessionSeq ? { requestKey: 'ob-plan-' + r.planId + '-r' + r.sessionSeq } : {}),
      ...(r.retireTaskId && r.phase === 'create' ? { retireTaskId: r.retireTaskId } : {}),
      ...(r.route && r.phase === 'create' ? { route: r.route } : {}),
      ...(r.routeTier ? { routeTier: r.routeTier } : {}),
      title: ('开放片场 · ' + r.title + (r.workScope?.startsWith('shot:') ? ' · 隔离单镜' : '')).slice(0, 96), text: r.text };
  }
  function commandsFor(r) {
    if (!r.enabled) return [];
    if (r.planId.startsWith('task:') || isOneOff(r.planId)) {
      const c = command(r);
      return c ? [c] : [];
    }
    const project = handle(r.projectId);
    const plan = project.plans.plan(r.planId);
    if (plan.state !== 'running' || !allowed(project)) return [];
    if (plan.template === 'delivery') {
      const view = plans.planStatus({ projectId: r.projectId, planId: r.planId });
      const works = nextWorkItems(view, project);
      if (Array.isArray(r.workers) || works.length > 1 || works.some(w => w.action === 'generate_batch' || w.action === 'review_batch')) {
        return parallelCommands(r, project, view, works);
      }
    }
    const c = command(r);
    return c ? [c] : [];
  }
  function inheritRunner(projectId, fromPlanId, nextPlan) {
    const project = handle(projectId);
    if (!nextPlan || nextPlan.state !== 'running' || !allowed(project)) return null;
    const prev = fromPlanId ? read(projectId, fromPlanId) : null;
    const defaults = project.policy?.('planDefaults') ?? {};
    const oneClick = Boolean(defaults.oneClickAuto);
    const next = read(projectId, nextPlan.id) || { projectId, planId: nextPlan.id, title: nextPlan.title, phase: 'idle' };
    // The next plan runs the way the last one did. A background task is only opened when the user chose that.
    if (prev?.enabled || (oneClick && !prev?.chat && defaults.runMode === 'background' && now() - lastPoll < 30000)) {
      next.enabled = true; next.chat = false;
    } else if (prev?.chat || oneClick) {
      const sid = prev?.sessionId ?? null;
      Object.assign(next, { enabled: false, chat: true, sessionId: sid, phase: 'idle', key: null, workKey: null, workSince: now(), nudgedFor: null });
    } else return null;
    save(next);
    return next;
  }
  function isAvailable(project) {
    const route = routeFor(project);
    const allowedHost = route.ok && (!route.route || route.route.host === 'cindy');
    const online = isOnline();
    const workerOnline = isWorkerOnline();
    const sandboxSleeping = !online && workerOnline;
    return { online, workerOnline, sandboxSleeping, allowed: allowedHost, available: allowedHost && online, host: route.route?.host ?? null };
  }
  // Long work leaves the main conversation: a fresh task does it and only a short summary comes back.
  const delegateActive = r => Boolean(r.enabled && !r.error && r.phase !== 'done');
  const activeDelegate = projectId => workspace.runners()
    .find(r => r.projectId === projectId && r.planId.startsWith('delegate:') && delegateActive(r));
  function delegateView(r) {
    const state = r.error ? 'failed' : r.cancelled ? 'cancelled' : r.phase === 'done' ? 'done' : r.phase === 'watch' ? 'running' : 'queued';
    return { projectId: r.projectId, delegate: { id: r.planId, state, brief: r.brief.slice(0, 120),
      ...(state === 'done' && { summary: r.result || null }), ...(r.error && { error: r.error }),
      ...(['queued', 'running'].includes(state) && !isOnline() && { waitingHost: true }) } };
  }
  function delegateGate(projectId) {
    const project = handle(projectId);
    const enforce = (project.policy?.('planDefaults')?.mainChatGuard ?? 'delegate') === 'delegate';
    return { enforce, available: allowed(project) && isOnline(), active: activeDelegate(projectId)?.planId ?? null };
  }
  function delegateWork({ projectId, episode = 1, brief }) {
    const project = handle(projectId);
    const goal = typeof brief === 'string' ? brief.trim() : '';
    if (goal.length < 6 || goal.length > 4000) throw new ProjectError('INVALID', '请在 brief 写清这次要完成的目标、用户要求和素材编号（6–4000 字）');
    const running = activeDelegate(projectId);
    if (running) throw new ProjectError('CONFLICT', '本作品已有独立任务在进行（' + running.planId + '），先用 cutPlan={op:"delegate",id,waitMs:45000} 取回结果');
    if (!allowed(project) || !isOnline()) throw new ProjectError('UNAVAILABLE', '当前不能派发独立任务，可在本对话继续处理');
    const editing = project.manifest.mode === 'edit';
    const r = {
      projectId, planId: 'delegate:' + randomUUID().slice(0, 8), enabled: true, phase: 'create', key: randomUUID(), brief: goal, episode,
      title: project.manifest.title + ' · ' + (editing ? '剪辑' : '第 ' + episode + ' 集'),
      text: `使用 OpenBacklot 开放片场插件处理作品 ${projectId}${editing ? '' : '（第 ' + episode + ' 集）'}。你在独立任务里，没有之前的对话记录，要求以下面为准。\n目标：${goal}\n` +
        (editing
          ? '先用 compose_episode(projectId,episode=1,action="edit",cutPlan={op:"read",brief:true}) 取当前版本，操作方法见手册 workflow/references/edit.md。多处修改合并成一次 patch，导出等待用 waitMs，画面核对优先用一张 contact_sheet。'
          : '先用 production_plan(action="status") 看当前步，只做目标里指定的镜头或环节。有在途或结果未知的订单时核对原单，不重复下单。等待出片用单次 wait_result(autoDownload=true)。') +
        '\n不要扩大范围，不要再派发独立任务。额度不足、缺少授权或需要用户取舍时停下来说明，不要代为决定。完成后用 200 字以内回复：改了什么、当前版本号、输出文件路径、没完成或没核对的部分。'
    };
    save(r);
    return delegateView(r);
  }
  async function delegateStatus({ projectId, id, waitMs = 0, cancel = false }) {
    handle(projectId);
    const current = () => {
      const r = String(id).startsWith('delegate:') ? read(projectId, id) : null;
      if (!r) throw new ProjectError('NOT_FOUND', '未找到这个独立任务');
      return r;
    };
    let r = current();
    if (cancel) {
      if (delegateActive(r)) {
        Object.assign(r, { enabled: false, cancelled: true, phase: 'done', retryAt: null, reconciling: false });
        save(r);
      }
      return delegateView(r);
    }
    if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > MAX_DELEGATE_WAIT) throw new ProjectError('INVALID', 'waitMs 须为 0–' + MAX_DELEGATE_WAIT);
    // Real time, because the wait is about the caller and not about the plan clock.
    const deadline = Date.now() + waitMs;
    while (delegateActive(r) && !closed && Date.now() < deadline) {
      await waitForChange(deadline - Date.now());
      r = current();
    }
    return delegateView(r);
  }
  function dispatchMedia({ projectId, title, text }) {
    const project = handle(projectId);
    if (!allowed(project)) {
      const r = routeFor(project);
      throw new ProjectError('CONFLICT', `当前默认创作 Agent 为「${r.route?.host ?? '未就绪'}」，无法直接派发给 Cindy；请复制指令到对应会话。`);
    }
    if (!isOnline()) {
      if (isWorkerOnline()) {
        throw new ProjectError('UNAVAILABLE', 'Cindy 插件沙箱已休眠（长时间未使用会自动暂停），请先在 Cindy 对话中唤醒 OpenBacklot（如说「查看 OpenBacklot 状态」）后再直发，或使用「复制指令」粘贴到对话。');
      }
      throw new ProjectError('UNAVAILABLE', '当前未检测到 Cindy 插件续跑连接，请使用「复制指令」粘贴到对话，或确认 Cindy 插件已连接。');
    }
    const planId = 'media:' + randomUUID().slice(0, 8);
    const r = {
      projectId, planId, enabled: true, phase: 'create', key: randomUUID(),
      title: String(title || '媒体生成').slice(0, 80),
      text: String(text || '').trim()
    };
    save(r);
    return { dispatched: true, planId: r.planId, title: r.title };
  }
  function activeRuns(projectId, caller) {
    const project = handle(projectId);
    const avail = isAvailable(project);
    const items = [];
    for (const r of workspace.runners()) {
      if (r.projectId !== projectId || !isOneOff(r.planId)) continue;
      if (!r.enabled && !r.error) continue;
      const retrying = Boolean(r.enabled && !r.error && r.retryAt && now() < r.retryAt);
      const label = r.error ? '派发受阻'
        : !avail.online ? (avail.sandboxSleeping ? '沙箱已休眠' : '等插件上线')
        : retrying ? `自动重试 ${r.retries}/${MAX_AUTO_RETRIES}`
        : r.phase === 'watch' ? (r.reconciling ? '核对结果中' : '执行中')
        : '正在派发';
      const tone = r.error ? 'bad' : (!avail.online || retrying) ? 'warn' : 'info';
      items.push({
        id: r.planId,
        kind: 'media',
        title: r.title || '直接发给 Agent',
        label,
        tone,
        phase: r.phase,
        message: r.error || (!avail.online
          ? (avail.sandboxSleeping ? 'Cindy 插件沙箱已休眠，请在 Cindy 对话中调用 OpenBacklot 唤醒后自动派发' : '等待 Cindy 插件上线后自动派发')
          : r.phase === 'watch' ? 'Cindy 会话正在处理，完成后会自动交回' : '正在将生成任务发往 Cindy 会话'),
        error: r.error ?? null,
        runId: r.runId ?? null
      });
    }
    for (const plan of project.plans.plans()) {
      if (plan.state !== 'running') continue;
      const view = describe(plans.planStatus({ projectId, planId: plan.id }, caller, { readOnly: true }), projectId);
      const r = view.runner;
      const label = r?.error ? '待接管'
        : r?.retrying ? `自动重试 ${r.retries}/${MAX_AUTO_RETRIES}`
        : r?.enabled ? (r.available ? (view.next ? '自动推进中' : (view.status?.label || '运行中')) : (r.sandboxSleeping ? '沙箱已休眠' : '等插件上线'))
        : view.status?.kind === 'waiting_author' ? '等你决定'
        : (view.status?.label || '运行中');
      const tone = r?.error ? 'bad' : (r?.retrying || ['waiting_author', 'waiting_host', 'waiting_claim', 'waiting_grant'].includes(view.status?.kind)) ? 'warn' : 'info';
      const useText = view.next?.use ? ({ video: '视频', first_frame: '首帧', last_frame: '尾帧', voice: '配音', portrait: '定妆照', sheet: '多视图', voice_sample: '声音样本' }[view.next.use] || view.next.use) : '';
      const actText = view.next?.action ? ({ generate: '生成', review: '审片', local_motion: '本机原画运镜', web_motion: '本机代码动效', animatic: '整集预演', storyboard: '修订分镜', prepare_reference: '准备参考图', compose: '合成', repair: '局部修复', auto_fix: '修复' }[view.next.action] || view.next.action) : '';
      const targetText = view.next?.label
        || (view.next?.seq != null ? `第 ${view.next.seq} 镜${useText || actText ? ` · ${actText}${useText}` : ''}`
          : view.next?.asset ? `设定「${view.next.asset}」${useText ? ` · ${useText}` : ''}`
          : (actText || view.next?.key || null));
      items.push({
        id: plan.id,
        kind: 'plan',
        template: plan.template,
        episode: plan.spec?.episode ?? null,
        title: plan.title || '托管制作计划',
        label,
        tone,
        target: targetText,
        message: view.status?.message || r?.message || '计划运行中',
        status: view.status ?? null,
        next: view.next ? { action: view.next.action, seq: view.next.seq, failedShot: view.next.failedShot,
          manualMode: view.next.manualMode, instruction: view.next.instruction } : null,
        error: r?.error ?? null,
        href: `#/p/${encodeURIComponent(projectId)}/plan`
      });
    }
    return items;
  }
  function cancelRun(projectId, runId) {
    const project = handle(projectId);
    const id = String(runId || '').trim();
    const r = read(projectId, id);
    if (!r) {
      if (id.startsWith('task:')) return { projectId: project.manifest.projectId, cancelled: true, id };
      throw new ProjectError('NOT_FOUND', '未找到运行中的任务');
    }
    r.enabled = false;
    r.error = null;
    r.errorCode = null;
    r.retryAt = null;
    r.reconciling = false;
    if (isOneOff(r.planId) || r.planId.startsWith('task:')) r.phase = 'done';
    if (r.planId.startsWith('delegate:')) r.cancelled = true;
    save(r);
    return { projectId: project.manifest.projectId, cancelled: true, id };
  }
  function nextCommand(r) {
    if (!r || !r.enabled || r.error || !['create', 'get', 'send'].includes(r.phase)) return null;
    try { return command(r); }
    catch (e) { if (!['PROJECT_MISSING','NOT_FOUND','CONFLICT'].includes(e.code)) throw e; return null; }
  }
  function waitForChange(waitMs) {
    if (closed || !(waitMs > 0)) return Promise.resolve();
    return new Promise(resolve => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        waiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, waitMs);
      timer.unref?.();
      waiters.add(finish);
    });
  }
  return {
    describe, control, dispatchTask, dispatchMedia, delegateGate, delegateWork, delegateStatus, isAvailable, taskWaiting, inheritRunner, activeRuns, cancelRun, noteSession, touch,
    epoch: () => epoch,
    wake,
    waitForChange,
    close() { closed = true; wake(false); },
    poll(input = {}) {
      if (input?.source === 'worker') {
        lastWorkerPoll = now();
        if (input.bridgeAlive === true) lastPoll = now();
        else if (input.bridgeTimedOut === true) lastPoll = -Infinity;
      } else {
        lastPoll = now();
      }
      const commands = [];
      for (const r of workspace.runners()) {
        try { commands.push(...commandsFor(r)); }
        catch (e) { if (!['PROJECT_MISSING','NOT_FOUND','CONFLICT'].includes(e.code)) throw e; }
      }
      return { commands };
    },
    ack(input) {
      const r = read(input.projectId, input.planId);
      if (!r) return null;
      if (Array.isArray(r.workers) && r.workers.length) {
        const w = r.workers.find(x => x.key === input.key && x.phase === input.phase && !x.error);
        if (w) {
          if (input.error) {
            if (isDispatchPolicyError(input.code, input.error)) {
              if (w.taskId && (w.policyRecoveries ?? 0) < 1) {
                w.policyRecoveries = (w.policyRecoveries ?? 0) + 1;
                w.sessionSeq = (r.sessionSeq = (r.sessionSeq ?? 0) + 1);
                w.taskId = null; w.revision = null; w.runId = null;
                w.phase = 'create'; w.key = randomUUID();
                w.error = null; w.errorCode = null; w.retryAt = now() + 500;
                save(r); return null;
              }
              w.errorCode = 'DISPATCH_POLICY_EXCEEDED';
              w.error = 'Cindy 插件任务派发权限受限（' + String(input.error).slice(0, 120) + '）：请在「Cindy 插件 → OpenBacklot → 任务设置」调高派发权限上限后点击“重试当前步”，或直接在当前对话让 Agent 领取待办接手';
              if (r.workers.every(x => Boolean(x.error))) { r.error = w.error; r.errorCode = w.errorCode; }
              save(r); return null;
            }
            if (w.phase === 'send' && input.code === 'STALE_REVISION' && (w.staleRetries ?? 0) < MAX_AUTO_RETRIES) {
              w.phase = 'get'; w.staleRetries = (w.staleRetries ?? 0) + 1; w.retryAt = null; w.error = null; w.errorCode = null;
              save(r);
              const ep = handle(r.projectId).plans.plan(r.planId).spec?.episode;
              return { next: workerCommand(r, ep, w) };
            }
            if (TRANSIENT_CODES.has(input.code) && (w.retries ?? 0) < MAX_AUTO_RETRIES) {
              w.retries = (w.retries ?? 0) + 1; w.retryAt = now() + 5000 * w.retries; w.error = null; w.errorCode = input.code;
              save(r); return null;
            }
            w.errorCode = input.code;
            w.error = String(input.error).slice(0, 400) + '。可直接在当前对话让 Agent 接手，或在工作台点击“重试当前步”。';
            if (r.workers.every(x => Boolean(x.error))) { r.error = w.error; r.errorCode = w.errorCode; }
          } else if (w.phase === 'create' && input.taskId) {
            w.taskId = input.taskId; w.retireTaskId = null; w.phase = 'get';
          } else if (w.phase === 'get' && input.revision != null) {
            w.revision = input.revision; w.phase = 'send';
          } else if (w.phase === 'send' && input.runId) {
            w.runId = input.runId; w.phase = 'watch';
          } else if (w.phase === 'watch' && ['completed','failed','cancelled','interrupted'].includes(input.status)) {
            if (input.status === 'interrupted' && (w.retries ?? 0) < MAX_AUTO_RETRIES) {
              w.retries = (w.retries ?? 0) + 1;
              w.sessionSeq = (r.sessionSeq = (r.sessionSeq ?? 0) + 1);
              if (w.taskId) { (r.pendingRetireTaskIds ??= []).push(w.taskId); }
              w.taskId = null; w.revision = null; w.runId = null;
              w.phase = 'create'; w.key = randomUUID(); w.retryAt = now() + 5000 * w.retries;
              w.error = null; w.errorCode = 'INTERRUPTED';
            } else {
              w.phase = 'done';
              if (input.status === 'completed') { w.retries = 0; w.staleRetries = 0; w.policyRecoveries = 0; w.retryAt = null; w.errorCode = null; }
              else {
                w.error = 'Cindy 本轮结束（' + input.status + '），请核对交付后重试当前步。';
                if (r.workers.every(x => Boolean(x.error))) { r.error = w.error; r.errorCode = w.errorCode ?? null; }
              }
            }
          } else if (w.phase === 'watch' && input.status === 'reconciling') {
            if (w.reconciling) return null;
            w.reconciling = true;
          } else return null;
          save(r);
          if (!r.enabled || w.error || !['create', 'get', 'send'].includes(w.phase) || (w.retryAt && now() < w.retryAt)) return null;
          try {
            const ep = handle(r.projectId).plans.plan(r.planId).spec?.episode;
            return { next: workerCommand(r, ep, w) };
          } catch (e) {
            if (!['PROJECT_MISSING','NOT_FOUND','CONFLICT'].includes(e.code)) throw e;
            return null;
          }
        }
      }
      if (r.key !== input.key || r.phase !== input.phase || r.error) return null;
      if (input.error) {
        if (isDispatchPolicyError(input.code, input.error)) {
          if (r.taskId && (r.policyRecoveries ?? 0) < 1) {
            r.policyRecoveries = (r.policyRecoveries ?? 0) + 1;
            r.sessionSeq = (r.sessionSeq ?? 0) + 1;
            r.taskId = null; r.revision = null; r.runId = null;
            r.phase = 'create'; r.key = randomUUID();
            r.error = null; r.errorCode = null; r.retryAt = now() + 500;
            save(r); return null;
          }
          r.errorCode = 'DISPATCH_POLICY_EXCEEDED';
          r.error = 'Cindy 插件任务派发权限受限（' + String(input.error).slice(0, 120) + '）：请在「Cindy 插件 → OpenBacklot → 任务设置」调高派发权限上限后点击“重试当前步”，或直接在当前对话让 Agent 领取待办接手';
          save(r); return null;
        }
        if (r.phase === 'send' && input.code === 'STALE_REVISION' && (r.staleRetries ?? 0) < MAX_AUTO_RETRIES) {
          r.phase = 'get'; r.staleRetries = (r.staleRetries ?? 0) + 1; r.retryAt = null; r.error = null; r.errorCode = null;
          save(r); return { next: nextCommand(r) };
        }
        if (TRANSIENT_CODES.has(input.code) && (r.retries ?? 0) < MAX_AUTO_RETRIES) {
          r.retries = (r.retries ?? 0) + 1; r.retryAt = now() + 5000 * r.retries; r.error = null; r.errorCode = input.code;
          save(r); return null;
        }
        r.errorCode = input.code;
        r.error = String(input.error).slice(0, 400) + ((r.planId.startsWith('task:') || isOneOff(r.planId)) ? '' : '。可直接在当前对话让 Agent 接手，或在工作台点击“重试当前步”。');
      } else if (r.phase === 'create' && input.taskId) {
        r.taskId = input.taskId; r.retireTaskId = null; r.phase = 'get';
      } else if (r.phase === 'get' && input.revision != null) {
        r.revision = input.revision; r.phase = 'send';
      } else if (r.phase === 'send' && input.runId) {
        r.runId = input.runId; r.phase = 'watch';
      } else if (r.phase === 'watch' && ['completed','failed','cancelled','interrupted'].includes(input.status)) {
        if (input.status === 'interrupted' && !r.planId.startsWith('task:') && !isOneOff(r.planId) && (r.retries ?? 0) < MAX_AUTO_RETRIES) {
          r.phase = 'idle'; r.retries = (r.retries ?? 0) + 1; r.retryAt = now() + 5000 * r.retries; r.error = null; r.errorCode = 'INTERRUPTED';
        } else {
          r.phase = 'done';
          if (isOneOff(r.planId)) r.enabled = false;
          if (r.planId.startsWith('delegate:') && input.status === 'completed') r.result = String(input.output ?? '').trim().slice(0, 1500);
          if (input.status === 'completed') { r.retries = 0; r.staleRetries = 0; r.policyRecoveries = 0; r.retryAt = null; r.errorCode = null; }
          if (r.planId.startsWith('task:')) r.error = 'Cindy 本轮已结束（' + input.status + '），工作台仍未收到领取回执';
          else if (isOneOff(r.planId) && input.status !== 'completed') r.error = 'Cindy 本轮已结束（' + input.status + '）';
          else if (!r.planId.startsWith('task:') && !isOneOff(r.planId) && input.status !== 'completed') r.error = 'Cindy 本轮结束（' + input.status + '），请核对交付后重试当前步。';
        }
      } else if (r.phase === 'watch' && input.status === 'reconciling') {
        if (r.reconciling) return null;
        r.reconciling = true;
      } else return null;
      save(r);
      const next = nextCommand(r);
      return next ? { next } : null;
    }
  };
}
