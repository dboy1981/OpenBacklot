import { createProductionAudit } from './production-audit.js';
import { pendingWarnings, WARNING_REPAIR } from './board-warnings.js';
import { isBoardWaived, boardWaiver } from './board-waivers.js';
import { clearRepairs, repairHandoff, repairSnapshot } from './repair-handoff.js';
import { reviewHandoffInstruction } from './review-handoff.js';
// 主管计划与逐镜制作 (phase 4). The supervisor is the host session; this layer keeps the plan honest:
// - the Agent or the user drafts; only the user starts, resumes or raises limits;
// - a step is handed out as an ordinary task only when the steps it depends on are adopted;
// - every task handed out counts against the plan's limit; a rejected delivery is handed out again with the user's note;
// - a per-shot plan works through shots in order with separate first-take and retake allowances, on top of each shot's
//   own autonomous attempts; an order whose result is unknown stops the plan until it is reconciled.
// State that can be derived (what to do next, why it waits) is computed on read, so a restart finds the same plan and task.
import { contentTarget, ProjectError, shotSlot, episodeSlot, activeSlotCandidates, computeDefaultMaxRetakes } from '../../packages/project/index.js';
import { SHOT_CHANCES, buildExceptionBatchSummary } from '../../packages/production/autonomy.js';
import { pickSmartSampleShot } from '../../packages/production/sample-shot.js';
import { deliveryState } from './delivery-plan.js';
import { selectBestDegradedCandidate } from './cut-selection.js';
import { readStoryboard, resolveDeliveryTargets, resolveAssetsRevisionId, descendsFrom, shotNeedsFirstFrame, shotNeedsTailFrame } from './plan-storyboard.js';
import { shotIdOf } from './content.js';
import { createPortraitAssetCache, versionMatchesShot } from './shot-refs.js';

const need = (ok, message, details) => { if (!ok) throw new ProjectError('INVALID', message, details); };
const userOnly = (caller, what) => { if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', `只有本机用户可以在工作台${what}`); };
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const TEMPLATES = { prepare: '补齐文字素材', episode: '重写一集剧本与分镜', shots: '逐镜出片', delivery: '整集托管出片' };
const OPEN = ['draft', 'running', 'paused'];
const int = (v, min, max, name) => { const n = Number(v); need(Number.isSafeInteger(n) && n >= min && n <= max, `${name}须为 ${min}–${max} 的整数`); return n; };
const isOneClick = project => Boolean(project.policy?.('planDefaults')?.oneClickAuto);
const fallbackOnExhaust = project => Boolean(project.policy?.('retryPolicy')?.fallbackToBestOnExhaust || isOneClick(project));
const autoChainEnabled = project => Boolean(project.policy?.('planDefaults')?.autoChainEpisodes || isOneClick(project));

export function createPlans({ handle, content, explainTask, onlineHosts, assigneeFor, cutManifest, prepareGeneration, resolveFor, onPlanChained = null, now = () => Date.now(), staleReserveMs = 10 * 60_000, runtimeContext = null }) {
  const audit = createProductionAudit();
  const isInterruptedReserved = (g, caller = null) => {
    if (g.state !== 'reserved' || g.jobId) return false;
    if (runtimeContext?.bootId && g.inputs?.bootId && g.inputs.bootId !== runtimeContext.bootId) return true;
    const curSession = caller ? runtimeContext?.sessionFor?.(caller) : null;
    if (curSession && g.inputs?.sessionId && g.inputs.sessionId !== curSession) return true;
    return false;
  };
  const isStaleReserved = (g, caller = null) => g.state === 'reserved' && !g.jobId && (
    isInterruptedReserved(g, caller) ||
    (Number.isFinite(Date.parse(g.updated || g.created)) && (now() - Date.parse(g.updated || g.created) >= staleReserveMs))
  );
  const accepted = (project, kind, episode) => project.view(contentTarget(kind, episode)).accepted;
  function storyboard(project, episode) {
    const id = accepted(project, 'storyboard', episode);
    if (!id) return null;
    const value = JSON.parse(decoder.decode(project.read(id).bytes));
    return (value.shots ?? []).map((s, i) => ({ ...s, seq: s.seq ?? i + 1, id: shotIdOf(s, i) }));
  }
  function resolveSmartSample(project, shots, assetsRevisionId = null) {
    if (!Array.isArray(shots) || !shots.length) return null;
    let assets = [];
    try {
      const rev = assetsRevisionId
        ? content.getRevisionContent(project, assetsRevisionId)
        : content.accepted(project, 'assets');
      if (Array.isArray(rev?.value)) assets = rev.value;
    } catch {}
    return pickSmartSampleShot(shots, assets);
  }
  function episodeNumbers(project) {
    const outline = content.accepted(project, 'outline');
    const fromOutline = (outline?.value?.episodes ?? []).map((e, i) => Number(e.no ?? e.episode ?? i + 1)).filter(n => Number.isSafeInteger(n) && n > 0);
    return [...new Set([...fromOutline, ...project.contentEpisodes()])].sort((a, b) => a - b);
  }

  // ── Drafting ──
  function draftSteps(project, template, spec) {
    const steps = [];
    const add = (key, kind, label, episode = null, depends = []) => { steps.push({ key, kind, label, episode, depends: depends.filter(k => steps.some(s => s.key === k)) }); };
    if (template === 'prepare') {
      const includeDirector = Boolean(spec.includeDirector || project.policy?.('planDefaults')?.autoDirector);
      if (!accepted(project, 'outline')) add('outline', 'outline', '分集大纲');
      if (includeDirector && !accepted(project, 'director')) add('director', 'director', '导演视听总纲', null, ['outline']);
      const baseDeps = ['outline', ...(includeDirector ? ['director'] : [])];
      if (!accepted(project, 'assets')) add('assets', 'assets', '设定库', null, baseDeps);
      const eps = episodeNumbers(project);
      for (const n of eps.length ? eps : [1]) {
        if (!accepted(project, 'episode', n)) add('episode:' + n, 'episode', `第 ${n} 集剧本`, n, baseDeps);
        if (!accepted(project, 'storyboard', n)) add('storyboard:' + n, 'storyboard', `第 ${n} 集分镜`, n, ['episode:' + n, 'assets']);
      }
      need(steps.length, '文字素材都已齐全，没有需要补的步骤');
    } else if (template === 'episode') {
      add('episode:' + spec.episode, 'episode', `第 ${spec.episode} 集剧本`, spec.episode);
      add('storyboard:' + spec.episode, 'storyboard', `第 ${spec.episode} 集分镜`, spec.episode, ['episode:' + spec.episode]);
    } else {
      const shots = storyboard(project, spec.episode);
      if (template === 'delivery' && spec.scriptRevision) return [];
      if (!shots) throw new ProjectError('NOT_FOUND', `第 ${spec.episode} 集还没有采纳的分镜，先完成分镜再逐镜出片`);
      const range = shots.filter(s => s.seq >= spec.fromSeq && s.seq <= spec.throughSeq);
      need(range.length === spec.throughSeq - spec.fromSeq + 1, `第 ${spec.episode} 集没有第 ${spec.fromSeq}–${spec.throughSeq} 镜`);
      for (const s of range) steps.push({ key: 'shot:' + s.id, kind: 'shot', label: `第 ${s.seq} 镜`, episode: spec.episode, depends: [] });
    }
    return steps;
  }
  function normalizeExcludedShots(raw, shots = []) {
    if (raw == null) return [];
    need(Array.isArray(raw) && raw.length <= 500, 'excludedShots 须为不超过 500 项的数组');
    const bySeq = new Map(shots.map(s => [String(s.seq), s.id]));
    const byId = new Set(shots.map(s => s.id));
    const out = [];
    for (const item of raw) {
      const key = String(item ?? '').trim();
      if (!key) continue;
      const resolved = byId.has(key) ? key : (bySeq.get(key) ?? (key.startsWith('shot:') && byId.has(key.slice(5)) ? key.slice(5) : key));
      if (!out.includes(resolved)) out.push(resolved);
    }
    return out;
  }
  function normalizeExcludedSteps(raw) {
    if (raw == null) return [];
    need(Array.isArray(raw) && raw.length <= 200, 'excludedSteps 须为不超过 200 项的数组');
    const out = [];
    for (const item of raw) {
      const key = String(item ?? '').trim();
      if (key && !out.includes(key)) out.push(key);
    }
    return out;
  }

  function cleanSpec(template, input, project) {
    need(input.motionComic == null || (typeof input.motionComic === 'boolean' && (!input.motionComic || template === 'delivery')), '漫剧策略仅支持整集制作单');
    need(Object.hasOwn(TEMPLATES, template), 'template 须为 prepare（补齐文字素材）/ episode（重写一集）/ shots（逐镜出片）');
    const autoAdvance = input.autoAdvance != null ? Boolean(input.autoAdvance) : Boolean(project.automationOptions().autoAdvance);
    const excludedSteps = !['shots', 'delivery'].includes(template) ? normalizeExcludedSteps(input.excludedSteps) : [];
    if (template === 'prepare') return { ...(autoAdvance && { autoAdvance: true }), ...(excludedSteps.length && { excludedSteps }) };
    const episode = int(input.episode, 1, 999, 'episode ');
    if (template === 'episode') return { episode, ...(autoAdvance && { autoAdvance: true }), ...(excludedSteps.length && { excludedSteps }) };
    const planDefaults = project.policy?.('planDefaults') ?? {};
    const shots = storyboard(project, episode) ?? [];
    const excludedShots = normalizeExcludedShots(input.excludedShots, shots);
    const excludedSet = new Set(excludedShots);
    const voiceMode = input.voiceMode ?? planDefaults.voiceMode ?? 'original';
    if (template === 'delivery') {
      need(input.fromSeq == null && input.throughSeq == null, '整集制作使用全部镜头');
      need(['original', 'local'].includes(voiceMode), '配音方式无效');
    }
    const scriptRevision = template === 'delivery' && !shots.length ? accepted(project, 'episode', episode) : null;
    if (template === 'delivery' && !shots.length) need(scriptRevision, '请先提供本集已定稿的剧本或分镜');
    const requestedSampleMode = template === 'delivery' && input.sampleSeq == null
      ? (input.sampleMode ?? planDefaults.sampleMode ?? 'none')
      : null;
    if (requestedSampleMode != null) need(['none', 'first', 'smart', 'custom'].includes(requestedSampleMode), '试拍策略无效');
    const smartSample = requestedSampleMode === 'smart' && shots.length ? resolveSmartSample(project, shots) : null;
    const defaultSampleSeq = template === 'delivery' && input.sampleSeq == null
      ? (requestedSampleMode === 'smart'
          ? (smartSample?.seq ?? null)
          : requestedSampleMode === 'first'
            ? 1
            : requestedSampleMode === 'custom'
              ? (planDefaults.sampleSeqCustom ?? 1)
              : null)
      : input.sampleSeq;
    const sampleSeq = defaultSampleSeq == null ? null : int(defaultSampleSeq, 1, shots.length || 999, '试拍镜号 ');
    const sampleReason = smartSample?.reason ?? null;
    const fromSeq = input.fromSeq == null ? 1 : int(input.fromSeq, 1, 999, 'fromSeq ');
    const fallbackInitial = planDefaults.maxInitialMode === 'custom' ? Math.max(1, planDefaults.maxInitialCustom ?? 8) : 8;
    const throughSeq = input.throughSeq == null ? Math.max(fromSeq, shots.length || (scriptRevision ? fallbackInitial : 0)) : int(input.throughSeq, fromSeq, 999, 'throughSeq ');
    const shotCount = throughSeq - fromSeq + 1;
    const paidShots = shots.length
      ? shots.filter(s => s.seq >= fromSeq && s.seq <= throughSeq && s.code_template !== 'motion').length
      : shotCount;
    const autoMatchInitial = template === 'delivery' && input.maxInitial == null && !shots.length && (planDefaults.maxInitialMode ?? 'match_board') === 'match_board';
    const maxInitial = input.maxInitial == null
      ? (template === 'delivery' && planDefaults.maxInitialMode === 'custom' ? int(planDefaults.maxInitialCustom ?? paidShots, 1, 1000, '首拍额度 ') : paidShots)
      : int(input.maxInitial, 0, 1000, '首拍额度 ');
    const maxRetakes = input.maxRetakes == null ? computeDefaultMaxRetakes(planDefaults, paidShots, template) : int(input.maxRetakes, 0, 1000, '重拍额度 ');
    return { episode, fromSeq, throughSeq, maxInitial, maxRetakes, ...(excludedShots.length && { excludedShots }), ...(autoMatchInitial && { autoMatchInitial: true }), ...(autoAdvance && { autoAdvance: true }), ...(template === 'delivery' ? { voiceMode, ...(input.motionComic && { motionComic: true }), ...(input.directorPilot === true && { directorPilot: true }), ...(scriptRevision ? { scriptRevision } : {}), ...(requestedSampleMode === 'smart' ? { sampleMode: 'smart' } : {}), ...(sampleSeq ? { sampleSeq, sampleShot: smartSample?.shotId ?? shots[sampleSeq - 1]?.id ?? null, ...(sampleReason ? { sampleReason } : {}) } : {}) } : {}) };
  }

  // ── Content plans: which step is where ──
  function stepState(project, plan, step, dispatches) {
    const mine = dispatches.filter(d => d.step === step.seq);
    const last = mine.at(-1);
    if (!last) return { state: 'pending', tasks: 0 };
    const task = explainTask(project.task(last.task));
    const target = project.view(task.target);
    const delivered = task.result ? target.revisions.find(r => r.id === task.result) : null;
    const base = { tasks: mine.length, task: { id: task.id, status: task.status, waiting: task.waiting, attempts: task.attempts, result: task.result } };
    if (task.status === 'done') return { ...base, state: 'done' };
    // The user adopted another version of the same content (e.g. edited it in the workbench): the step is served.
    if (delivered && ['stale', 'superseded'].includes(delivered.state) && target.accepted) return { ...base, state: 'done' };
    if (delivered?.state === 'rejected') return { ...base, state: 'rejected', note: delivered.review?.note ?? null };
    if (task.status === 'cancelled') return { ...base, state: 'cancelled' };
    return { ...base, state: task.status === 'waiting_author' ? 'review' : task.status === 'claimed' ? 'working' : 'queued' };
  }
  function tickContent(project, plan, caller, readOnly = false) {
    const steps = project.plans.steps(plan.id);
    let dispatches = project.plans.dispatches(plan.id);
    const excludedSteps = new Set(plan.spec?.excludedSteps ?? []);
    const states = new Map(steps.map(s => [
      s.key,
      excludedSteps.has(s.key)
        ? { state: 'skipped', skipped: true, skipReason: 'user_excluded', tasks: 0 }
        : stepState(project, plan, s, dispatches)
    ]));
    const isStepSatisfied = key => ['done', 'skipped'].includes(states.get(key)?.state);
    let budget = null;
    let ready = null;
    const wasRunning = plan.state === 'running';
    if (wasRunning) {
      const autoAdvance = Boolean(plan.spec.autoAdvance || project.automationOptions().autoAdvance);
      const oneClick = isOneClick(project);
      if (!readOnly && (autoAdvance || oneClick)) {
        for (const step of steps) {
          if (excludedSteps.has(step.key)) continue;
          if (!content.shouldAutoApproveContent(project, step.kind, { planAutoAdvance: autoAdvance })) continue;
          const st = states.get(step.key);
          if (st.state !== 'review' || !st.task?.result) continue;
          try {
            const rev = content.getRevisionContent(project, st.task.result);
            if (rev.state === 'candidate' && !rev.checks?.errors?.length && !pendingWarnings(rev.checks).length && !rev.checks?.warnings?.some(w => w.message.startsWith('规则检查未完成'))) {
              const actor = oneClick ? 'agent:one-click-auto' : 'agent:autoadvance';
              project.approve(rev.id, { actor, note: oneClick ? '一键成片已授权：规则检查通过自动采纳并推进' : '已开启自动推进：本地规则检查通过，自动进入下一环节' });
              content.syncDirectorPolicies?.(project, rev.id, actor);
              states.set(step.key, stepState(project, plan, step, dispatches));
            }
          } catch {}
        }
      }
      for (const step of steps) {
        if (excludedSteps.has(step.key)) continue;
        const st = states.get(step.key);
        if (!['pending', 'rejected'].includes(st.state)) continue;
        if (!step.depends.every(isStepSatisfied)) continue;
        if (dispatches.length >= plan.maxCalls) { budget = step; break; }
        if (readOnly) { ready ??= step; continue; }
        const note = st.state === 'rejected' ? `上一稿被退回${st.note ? '，意见：' + st.note : ''}。请按意见重写。` : '';
        const task = project.createTask({ kind: step.kind, episode: step.episode, actor: 'plan:' + plan.id, assignee: assigneeFor(project),
          instructions: `【计划“${plan.title}”第 ${step.seq} 步】写${step.label}。${note}先调用 get_writing_guide(kind="${step.kind}") 读输出结构。` });
        project.plans.dispatch(plan.id, step.seq, task.id, note || null);
        dispatches = project.plans.dispatches(plan.id);
        states.set(step.key, stepState(project, plan, step, dispatches));
      }
      const pd = project.policy?.('planDefaults') ?? {};
      const calMode = plan.spec.calibrationMode ?? pd.calibrationMode ?? 'none';
      const calibrationPending = plan.template === 'prepare' && ['bible_only', 'bible_and_sample'].includes(calMode) && !pd.calibratedAt;
      if (steps.every(s => isStepSatisfied(s.key)) && !calibrationPending) {
        plan = readOnly ? { ...plan, state: 'completed', reason: null }
          : project.plans.setPlan(plan.id, { state: 'completed', reason: null }, { actor: caller?.actor });
      }
    }
    const pd = project.policy?.('planDefaults') ?? {};
    const calMode = plan.spec.calibrationMode ?? pd.calibrationMode ?? 'none';
    const awaitingCalibration = Boolean(plan.state === 'running' && plan.template === 'prepare' && steps.every(s => isStepSatisfied(s.key)) && ['bible_only', 'bible_and_sample'].includes(calMode) && !pd.calibratedAt);
    let chainedPlan = (!readOnly && plan.state === 'completed' && plan.template === 'prepare' && !plan.spec?.chainedPlanId)
      ? chainNextPlan(project, plan, caller)
      : null;
    if (!chainedPlan && plan.state === 'completed' && plan.spec?.chainedPlanId) {
      try { chainedPlan = project.plans.plan(plan.spec.chainedPlanId); } catch {}
    }
    const view = steps.map(s => ({ ...s, ...states.get(s.key), dependsOn: s.depends.map(k => steps.find(x => x.key === k)?.label) }));
    const open = view.filter(s => ['queued', 'working', 'review'].includes(s.state));
    let status;
    if (plan.state === 'completed') status = { kind: 'done', message: chainedPlan ? `文字素材已齐并自动启动「${chainedPlan.title}」` : '计划已完成' };
    else if (plan.state !== 'running') status = { kind: plan.state, message: { draft: '草稿：等你在工作台确认并设定上限后开始', paused: '已暂停', cancelled: '已取消' }[plan.state] };
    else if (awaitingCalibration) status = { kind: 'waiting_author', reason: 'calibration_required', calibrationMode: calMode, message: '文字大纲、角色设定、场景分机位与第 1 集分镜已就绪，请核对细粒度配置（Mivo 模型、角色风格与音色、场景机位、字幕混音）后一键启动出片', nextStep: '在工作台“开拍前细粒度校准”或对话确认卡微调并点击启动，之后全剧零中断完成' };
    else if (budget) status = { kind: 'blocked', reason: 'budget', message: `已派出 ${dispatches.length} 个任务，达到本计划上限 ${plan.maxCalls}；“${budget.label}”等待追加`, nextStep: '在工作台制作单“主管计划”里提高上限后继续' };
    else if (open.some(s => s.state === 'review')) status = { kind: 'waiting_author', message: `${open.filter(s => s.state === 'review').map(s => s.label).join('、')} 已交稿，等你审核`, nextStep: '在对应页面对照并采纳或退回' };
    else if (open.length) {
      const w = open[0].task?.waiting;
      status = { kind: w?.reason ?? 'waiting', message: `${open[0].label}：${w?.message ?? '等待领取'}`, nextStep: w?.nextStep ?? null };
    } else if (ready) status = { kind: 'waiting_claim', message: `${ready.label} 已就绪，等待派发或领取` };
    else status = { kind: 'waiting', message: '等待前置步骤完成' };
    const boardStep = open.find(s => s.kind === 'storyboard' && s.state === 'review' && s.task?.result);
    if (boardStep && plan.state === 'running') {
      const rev = content.getRevisionContent(project, boardStep.task.result);
      const issues = pendingWarnings(rev.checks);
      if (issues.length && rev.state === 'candidate') {
        return { plan, steps: view, used: dispatches.length,
          status: { kind: 'waiting_claim', reason: 'warning_review', message: 'Agent 需逐条复检分镜警告。' },
          next: { action: 'storyboard', key: 'warnings:' + rev.id + ':' + issues[0].warningId, episode: rev.episode,
            revisionId: rev.id, issues, instruction: WARNING_REPAIR } };
      }
    }
    const queuedStep = plan.state === 'running' && !awaitingCalibration && !budget && !open.some(s => s.state === 'review')
      ? open.find(s => s.state === 'queued' && s.task?.id)
      : null;
    const next = queuedStep ? {
      action: 'claim',
      key: 'task:' + queuedStep.task.id,
      taskId: queuedStep.task.id,
      kind: queuedStep.kind,
      ...(queuedStep.episode != null && { episode: queuedStep.episode }),
      instruction: `调用 manage_tasks(action="claim", projectId="${project.manifest.projectId}", taskId="${queuedStep.task.id}") 领取「${queuedStep.label}」，按写作指南写完后用 complete_task 交回。`
    } : null;
    return { plan, steps: view, used: dispatches.length, status, ...(next && { next }), ...(chainedPlan && { chainedPlan }) };
  }

  // ── Per-shot plans ──
  function shotRows(project, plan, board = storyboard(project, plan.spec.episode) ?? []) {
    const { episode, fromSeq, throughSeq } = plan.spec;
    const shots = board.filter(s => s.seq >= fromSeq && s.seq <= throughSeq);
    const excludedSet = new Set(plan.spec?.excludedShots ?? []);
    const gens = project.media.listGenerations(`shot/E${String(episode).padStart(3, '0')}/`)
      .filter(g => g.inputs?.planId === plan.id && g.inputs?.planAttached !== 'user' && g.state !== 'released' && g.slot.endsWith('/video'));
    const getAssets = createPortraitAssetCache(project);
    return shots.map(shot => {
      const excluded = excludedSet.has(shot.id) || excludedSet.has(String(shot.seq));
      const slot = shotSlot(episode, shot.id, 'video');
      const list = project.media.listSlot(slot);
      const take = list.versions.find(v => v.id === list.accepted);
      const isManual = plan.spec.runnerMode === 'manual' || plan.spec.autoAdvance === false;
      const autoAdvance = !isManual && Boolean(plan.spec.autoAdvance || project.automationOptions().autoAdvance);
      const candidates = activeSlotCandidates(list);
      const latestCand = candidates.at(-1) ?? null;
      const latestReview = latestCand ? project.media.reviewsFor([latestCand.id]).at(-1) : null;
      const passedTake = autoAdvance ? candidates.slice().reverse().find(v =>
        versionMatchesShot(project, shot, v, getAssets) !== false &&
        project.media.reviewsFor([v.id]).at(-1)?.outcome === 'pass') : null;
      const done = Boolean((take && versionMatchesShot(project, shot, take, getAssets) !== false) || passedTake);
      const mine = gens.filter(g => g.slot === slot);
      const all = project.media.listGenerations(slot);
      const staleReserved = all.find(isStaleReserved) ?? null;
      const firstFramePolicy = project.policy?.('firstFramePolicy') ?? { mode: 'off', autoAdvanceAfterPass: false };
      const ffAuto = Boolean(autoAdvance || firstFramePolicy.autoAdvanceAfterPass);
      const frameSlotStatus = fUse => {
        const fSlot = shotSlot(episode, shot.id, fUse);
        const fList = project.media.listSlot(fSlot);
        const fAccepted = fList.versions.find(v => v.id === fList.accepted && versionMatchesShot(project, shot, v, getAssets) !== false);
        const fCands = activeSlotCandidates(fList);
        const fLatest = fCands.at(-1) ?? null;
        const fReview = fLatest ? project.media.reviewsFor([fLatest.id]).at(-1) : null;
        const fPassed = ffAuto ? fCands.slice().reverse().find(v =>
          versionMatchesShot(project, shot, v, getAssets) !== false &&
          project.media.reviewsFor([v.id]).at(-1)?.outcome === 'pass') : null;
        const fGens = project.media.listGenerations(fSlot);
        return {
          done: Boolean(fAccepted || fPassed),
          candidates: fCands.length,
          latest: fLatest,
          review: fReview,
          orders: fGens.filter(g => g.inputs?.planId === plan.id && g.inputs?.planAttached !== 'user' && g.state !== 'released').length,
          order: fGens.find(g => ['unknown', 'reserved', 'submitted'].includes(g.state)) ?? null,
          stale: fGens.find(isStaleReserved) ?? null,
          running: fGens.some(g => g.state === 'submitted' || (g.state === 'reserved' && !isStaleReserved(g)))
        };
      };
      const needsFirstFrame = shotNeedsFirstFrame(project, shot);
      const ff = needsFirstFrame ? frameSlotStatus('first_frame') : { done: true, candidates: 0, latest: null, review: null, orders: 0, order: null, stale: null, running: false };
      const frameOrder = firstFramePolicy.frameOrder ?? 'tail_first';
      const needsLastFrame = frameOrder !== 'first_only' && shotNeedsTailFrame(project, shot);
      const lf = needsLastFrame ? frameSlotStatus('last_frame') : { done: true, candidates: 0, latest: null, review: null, orders: 0, order: null, stale: null, running: false };
      const previzSlot = project.media.listSlot(shotSlot(episode, shot.id, 'previz_video'));
      const complexShot = (shot.characters?.length ?? 0) >= 2 || /推|拉|摇|移|跟|环绕|升降|穿梭/.test(shot.camera ?? '');
      return { seq: shot.seq, id: shot.id, excluded, codeTemplate: shot.code_template || '', duration: Number(shot.duration) || 3, slot, done, take: take ? { id: take.id, number: take.number } : passedTake ? { id: passedTake.id, number: passedTake.number } : null, planOrders: mine.length,
        order: all.find(g => ['unknown', 'reserved', 'submitted'].includes(g.state)),
        unknown: all.find(g => g.state === 'unknown') ?? null,
        staleReserved,
        running: all.some(g => g.state === 'submitted' || (g.state === 'reserved' && !isStaleReserved(g))),
        candidates: candidates.length, latestCandidate: latestCand, latestReview,
        needsFirstFrame, firstFrameDone: !needsFirstFrame || ff.done,
        firstFrameCandidates: ff.candidates, firstFrameLatest: ff.latest, firstFrameReview: ff.review,
        firstFrameOrders: ff.orders, firstFrameOrder: ff.order, firstFrameStale: ff.stale, firstFrameRunning: ff.running,
        needsLastFrame, lastFrameDone: !needsLastFrame || lf.done,
        lastFrameCandidates: lf.candidates, lastFrameLatest: lf.latest, lastFrameReview: lf.review,
        lastFrameOrders: lf.orders, lastFrameOrder: lf.order, lastFrameStale: lf.stale, lastFrameRunning: lf.running,
        complexShot, hasPrevizVideo: Boolean(previzSlot.accepted || previzSlot.versions.length), previzCount: previzSlot.versions.length,
        budget: project.media.budget(slot, project.policy?.('retryPolicy')?.shotChances ?? SHOT_CHANCES, project.policy?.('retryPolicy')?.exemptTransientCount ?? 2) };
    });
  }
  function usage(rows, project = null, plan = null) {
    const base = { initial: rows.filter(r => r.planOrders > 0).length, retakes: rows.reduce((n, r) => n + Math.max(0, r.planOrders - 1), 0) };
    if (!project || !plan?.spec?.episode) return base;
    const episodeCalls = project.media.listGenerations(`shot/E${String(plan.spec.episode).padStart(3, '0')}/`).filter(g => g.state !== 'released').length;
    const totalCalls = project.media.listGenerations('').filter(g => g.state !== 'released').length;
    const pd = project.policy?.('planDefaults') ?? {};
    const episodeMaxCalls = (isOneClick(project) || plan.spec.episodeMaxCalls != null) ? (plan.spec.episodeMaxCalls ?? pd.episodeMaxCalls ?? 60) : null;
    const totalMaxCalls = (isOneClick(project) || plan.spec.totalMaxCalls != null) ? (plan.spec.totalMaxCalls ?? pd.totalMaxCalls ?? 240) : null;
    const warnRatio = Number(pd.budgetWarnRatio ?? 0.8);
    const epWarn = episodeMaxCalls != null && episodeCalls / episodeMaxCalls >= warnRatio;
    const totalWarn = totalMaxCalls != null && totalCalls / totalMaxCalls >= warnRatio;
    const budgetWarning = (epWarn || totalWarn)
      ? `预算代理提醒：${epWarn ? `本集调用 ${episodeCalls}/${episodeMaxCalls}` : ''}${epWarn && totalWarn ? '、' : ''}${totalWarn ? `整剧调用 ${totalCalls}/${totalMaxCalls}` : ''}，优先本地 FFmpeg 修补后再重拍`
      : null;
    return { ...base, episodeCalls, totalCalls, ...(episodeMaxCalls != null && { episodeMaxCalls }), ...(totalMaxCalls != null && { totalMaxCalls }), ...(budgetWarning && { budgetWarning }) };
  }
  // What the current shot needs before another paid order may go out; null when it may.
  function shotGate(plan, rows, cur, project = null, tokenUsage = null) {
    const used = usage(rows, project, plan);
    if (cur.unknown) return { reason: 'reconcile', message: `第 ${cur.seq} 镜有一次出片结果未知（任务 ${cur.unknown.jobId ?? '未登记编号'}），计划停在这里`, nextStep: '由提交它的 Agent 按任务编号查询并登记结果；查不到时在素材面板标为失败' };
    if (cur.staleReserved) return { reason: 'stale_reserved', generationId: cur.staleReserved.id, message: `第 ${cur.seq} 镜预留未提交（超时）`, nextStep: '确认外部工具未下单后在素材面板或制作单释放预留，退回本次自主额度' };
    const retake = cur.planOrders > 0;
    if (!retake && used.initial >= plan.spec.maxInitial) return { reason: 'quota_initial', message: `首拍额度已用完（${used.initial}/${plan.spec.maxInitial}）`, nextStep: '在制作单“主管计划”里提高首拍额度' };
    if (retake && used.retakes >= plan.spec.maxRetakes) return { reason: 'quota_retake', message: `第 ${cur.seq} 镜要重拍，但重拍额度已用完（${used.retakes}/${plan.spec.maxRetakes}）`, nextStep: '在制作单“主管计划”里提高重拍额度，或为这一镜追加授权' };
    if (cur.budget.remaining <= 0) return { reason: 'needs_grant', seq: cur.seq, shot: cur.id, message: `第 ${cur.seq} 镜已自主出片 ${cur.budget.used} 次，需要你为这一镜追加授权`, nextStep: `在第 ${cur.seq} 镜的素材面板点“追加”，或在主管计划里为这一镜追加` };
    if (retake && tokenUsage) {
      const pd = project?.policy?.('planDefaults') ?? {};
      const maxShotTokens = Number(plan.spec?.maxTokensPerShot ?? pd.maxTokensPerShot ?? 0);
      const maxEpTokens = Number(plan.spec?.maxTokensPerEpisode ?? pd.maxTokensPerEpisode ?? 0);
      const shotTokens = Number(tokenUsage.byShot?.get(cur.id) ?? 0);
      const epTokens = Number(tokenUsage.episodeTokens ?? 0);
      if (maxShotTokens > 0 && shotTokens >= maxShotTokens) {
        return {
          reason: 'token_budget_shot', seq: cur.seq, shot: cur.id, tokens: shotTokens, limit: maxShotTokens,
          message: `第 ${cur.seq} 镜 LLM Token 消耗已达单镜熔断上限（${Math.round(shotTokens / 1000)}K/${Math.round(maxShotTokens / 1000)}K），停止继续重拍`,
          nextStep: '采纳当前最佳候选，或在策略中调高单镜 Token 上限（maxTokensPerShot）后继续'
        };
      }
      if (maxEpTokens > 0 && epTokens >= maxEpTokens) {
        return {
          reason: 'token_budget_episode', seq: cur.seq, shot: cur.id, tokens: epTokens, limit: maxEpTokens,
          message: `第 ${plan.spec.episode} 集 LLM Token 消耗已达单集熔断上限（${Math.round(epTokens / 1000)}K/${Math.round(maxEpTokens / 1000)}K），停止继续重拍`,
          nextStep: '采纳当前最佳候选，或在策略中调高单集 Token 上限（maxTokensPerEpisode）后继续'
        };
      }
    }
    if (used.episodeMaxCalls != null && used.episodeCalls >= used.episodeMaxCalls) {
      return { reason: 'episode_budget', seq: cur.seq, shot: cur.id, message: `第 ${plan.spec.episode} 集调用次数已达单集预算上限（${used.episodeCalls}/${used.episodeMaxCalls}）`, nextStep: '提高单集最高调用预算后继续' };
    }
    if (used.totalMaxCalls != null && used.totalCalls >= used.totalMaxCalls) {
      return { reason: 'total_budget', seq: cur.seq, shot: cur.id, message: `整剧生成调用已达总预算上限（${used.totalCalls}/${used.totalMaxCalls}）`, nextStep: '提高整剧最高调用预算后继续' };
    }
    return null;
  }
  function chainNextPlan(project, finishedPlan, caller) {
    if (!autoChainEnabled(project)) return null;
    if (project.plans.plans().some(p => p.id !== finishedPlan.id && p.state === 'running')) return null;
    const pd = project.policy?.('planDefaults') ?? {};
    const totalCalls = project.media.listGenerations('').filter(g => g.state !== 'released').length;
    if (isOneClick(project) && pd.totalMaxCalls != null && totalCalls >= pd.totalMaxCalls) return null;
    const epDelivered = epNo =>
      project.plans.plans().some(p => p.template === 'delivery' && p.state === 'completed' && p.spec?.episode === epNo) ||
      Boolean(project.media.listSlot(episodeSlot(epNo, 'final'))?.accepted);
    // A paused order is a decision to stop. Opening a second order for that episode would work around it.
    const paused = new Set(project.plans.plans().filter(p => p.state === 'paused' && ['shots', 'delivery'].includes(p.template)).map(p => p.spec?.episode));
    const eps = episodeNumbers(project);
    const candidates = (eps.length ? eps : [1]).filter(n => !paused.has(n));
    let nextEp = null;
    if (finishedPlan.template === 'delivery') {
      nextEp = candidates.find(n => n > finishedPlan.spec.episode && !epDelivered(n))
        ?? candidates.find(n => n !== finishedPlan.spec.episode && !epDelivered(n))
        ?? null;
    } else {
      nextEp = candidates.find(n => !epDelivered(n)) ?? null;
    }
    if (nextEp == null) return null;
    const hasBoard = Boolean(accepted(project, 'storyboard', nextEp));
    const hasScript = Boolean(accepted(project, 'episode', nextEp));
    const template = (hasBoard || hasScript) ? 'delivery' : (accepted(project, 'outline') ? 'prepare' : null);
    if (!template) return null;
    const calFirstSample = finishedPlan.template === 'prepare' && nextEp === 1 && pd.calibrationMode === 'bible_and_sample' && !finishedPlan.spec?.sampleDone;
    let draft;
    try {
      draft = proposePlan({
        projectId: project.manifest.projectId,
        template,
        ...(template === 'delivery' ? {
          episode: nextEp,
          autoAdvance: true,
          ...(calFirstSample ? (pd.sampleMode === 'smart' ? { sampleMode: 'smart' } : { sampleSeq: 1 }) : { sampleSeq: null }),
          voiceMode: finishedPlan.spec?.voiceMode ?? pd.voiceMode ?? 'original'
        } : {
          autoAdvance: true,
          maxCalls: pd.defaultMaxCalls ?? 24
        })
      }, caller);
    } catch {
      return null;
    }
    const patch = {
      state: 'running',
      reason: null,
      ...(calFirstSample && template === 'delivery' ? { spec: { ...draft.plan.spec, calibratedSample: true } } : {}),
      ...(template === 'prepare' && { maxCalls: draft.plan.spec.suggestedCalls ?? pd.defaultMaxCalls ?? 24 }),
      started: new Date(now()).toISOString(),
      startedBy: caller?.actor || 'agent:one-click-auto'
    };
    const started = project.plans.setPlan(draft.plan.id, patch, { event: 'chained', detail: { fromPlanId: finishedPlan.id, template, episode: nextEp }, actor: caller?.actor });
    try { project.plans.setPlan(finishedPlan.id, { spec: { ...finishedPlan.spec, chainedPlanId: started.id } }, { actor: caller?.actor }); } catch {}
    onPlanChained?.(project, finishedPlan, started);
    return started;
  }
  // A shot that ran out of attempts is parked for the user's decision; the plan moves on to the shots after it.
  const PARK = new Set(['needs_grant', 'quota_retake']);
  function tickShots(project, plan, caller, readOnly = false, skip = new Set()) {
    const rows = shotRows(project, plan);
    const cur = rows.find(r => !r.done && !r.excluded && !skip.has(r.id)) ?? null;
    if (!cur && plan.state === 'running' && rows.length) {
      plan = readOnly ? { ...plan, state: 'completed', reason: null }
        : project.plans.setPlan(plan.id, { state: 'completed', reason: null }, { actor: caller?.actor });
    }
    const used = usage(rows);
    let status, next = null;
    const shotAutoAdvance = !(plan.spec.runnerMode === 'manual' || plan.spec.autoAdvance === false) && Boolean(plan.spec.autoAdvance || project.automationOptions().autoAdvance);
    const ffAuto = Boolean(shotAutoAdvance || (plan.spec.runnerMode !== 'manual' && project.policy?.('firstFramePolicy')?.autoAdvanceAfterPass));
    const frameOrder = project.policy?.('firstFramePolicy')?.frameOrder ?? 'tail_first';
    const pendingLastFrame = cur && cur.needsLastFrame && frameOrder !== 'first_only' && !cur.lastFrameDone;
    const pendingFirstFrame = cur && cur.needsFirstFrame && !cur.firstFrameDone;
    const pendingFrameUse = !cur ? null : (frameOrder === 'tail_first'
      ? (pendingLastFrame ? 'last_frame' : pendingFirstFrame ? 'first_frame' : null)
      : (pendingFirstFrame ? 'first_frame' : pendingLastFrame ? 'last_frame' : null));
    if (plan.state === 'completed') status = { kind: 'done', message: '范围内每一镜都已采纳对应当前分镜的视频' };
    else if (plan.state !== 'running') status = { kind: plan.state, message: { draft: '草稿：等你在工作台确认额度后开始', paused: '已暂停', cancelled: '已取消' }[plan.state] };
    else if (!cur) status = { kind: 'waiting', message: '分镜里找不到计划范围内的镜头' };
    else if (pendingFrameUse) {
      const isLast = pendingFrameUse === 'last_frame';
      const frameLabel = isLast ? '尾帧' : '首帧';
      const fRunning = isLast ? cur.lastFrameRunning : cur.firstFrameRunning;
      const fStale = isLast ? cur.lastFrameStale : cur.firstFrameStale;
      const fOrder = isLast ? cur.lastFrameOrder : cur.firstFrameOrder;
      const fCands = isLast ? cur.lastFrameCandidates : cur.firstFrameCandidates;
      const fLatest = isLast ? cur.lastFrameLatest : cur.firstFrameLatest;
      const fReview = isLast ? cur.lastFrameReview : cur.firstFrameReview;
      const fOrders = isLast ? cur.lastFrameOrders : cur.firstFrameOrders;
      if (fRunning) status = { kind: 'in_progress', message: `第 ${cur.seq} 镜${frameLabel}生成中` };
      else if (fStale) status = { kind: 'blocked', reason: 'stale_reserved', generationId: fStale.id, message: `第 ${cur.seq} 镜${frameLabel}预留未提交（超时）`, nextStep: `释放预留后重新准备${frameLabel}` };
      else if (fOrder?.state === 'unknown') status = { kind: 'blocked', reason: 'reconcile', message: `第 ${cur.seq} 镜${frameLabel}结果未知（${fOrder.jobId ?? '未登记编号'}）`, nextStep: '查询原任务并登记结果' };
      else if (fCands && !(ffAuto && (!fReview || fReview.outcome === 'fail') && !fLatest?.submitted)) {
        status = { kind: 'waiting_author', message: `第 ${cur.seq} 镜${frameLabel}有 ${fCands} 版待你审核`, nextStep: `在素材面板采纳或退回${frameLabel}` };
      } else if (ffAuto && fLatest && !fReview && !fLatest.submitted) {
        const hosts = onlineHosts();
        status = hosts.length ? { kind: 'waiting_claim', message: `第 ${cur.seq} 镜${frameLabel}待审片（${hosts.join('、')} 在线）` }
          : { kind: 'waiting_host', message: `第 ${cur.seq} 镜${frameLabel}待审片，没有在线的宿主 Agent`, nextStep: '回到宿主会话继续审片' };
        next = { action: 'review', evidence: 'blind', key: 'review:' + fLatest.id, use: pendingFrameUse, shot: cur.id, seq: cur.seq, mediaId: fLatest.id, auditorIsolation: true,
          instruction: `对第 ${cur.seq} 镜${frameLabel}候选 ${fLatest.id} 独立盲审。可复用本版初检，缺失时用 inspect_review_media(evidence="blind")，看图后用 record_review 登记。` };
      } else {
        let ffGate = null;
        let prepRef = null;
        try { prepareGeneration({ projectId: project.manifest.projectId, episode: plan.spec.episode, shot: cur.id, use: pendingFrameUse, planId: plan.id }, caller); }
        catch (error) {
          if (error.details?.preparation?.owner === 'agent') prepRef = error.details.preparation;
          else ffGate = { reason: error.code, message: error.message, preparation: error.details?.preparation };
        }
        if (ffGate) status = { kind: 'blocked', ...ffGate };
        else if (prepRef) {
          const hosts = onlineHosts();
          status = hosts.length ? { kind: 'waiting_claim', message: `第 ${cur.seq} 镜${frameLabel}前置准备：${prepRef.message}`, preparation: prepRef }
            : { kind: 'waiting_host', message: `第 ${cur.seq} 镜等待前置准备，没有在线的宿主 Agent`, nextStep: '回到宿主会话继续' };
          next = { action: 'prepare_reference', key: 'ref:' + cur.id + ':' + (prepRef.stepKey || prepRef.asset || prepRef.tool || 'prep'),
            shot: cur.id, seq: cur.seq, asset: prepRef.asset ?? null, tool: prepRef.tool ?? null, args: prepRef.args ?? null,
            generationId: prepRef.generationId ?? null, jobId: prepRef.jobId ?? null, preparation: prepRef,
            instruction: `第 ${cur.seq} 镜缺少前置参考：${prepRef.message}` };
        } else {
          const hosts = onlineHosts();
          status = hosts.length ? { kind: 'waiting_claim', message: `第 ${cur.seq} 镜等待生成${frameLabel}（${hosts.join('、')} 在线）` }
            : { kind: 'waiting_host', message: `第 ${cur.seq} 镜等待生成${frameLabel}，没有在线的宿主 Agent`, nextStep: '回到宿主会话继续 OpenBacklot 逐镜出片' };
          next = { shot: cur.id, seq: cur.seq, use: pendingFrameUse, orders: fOrders,
            ...(fReview?.outcome === 'fail' && { repairMediaId: fLatest.id }),
            instruction: isLast
              ? `按本项目首尾帧策略先准备并生成第 ${cur.seq} 镜尾帧定格图。prepare_generation 与 record_generation(reserve) 均传 use="last_frame" 与 planId。`
              : `按本项目首帧策略先准备并生成第 ${cur.seq} 镜首帧图。prepare_generation 与 record_generation(reserve) 均传 use="first_frame" 与 planId。`,
            steps: [`prepare_generation(episode=${plan.spec.episode}, shot="${cur.id}", use="${pendingFrameUse}")`, `record_generation(action="reserve", planId="${plan.id}", episode=${plan.spec.episode}, shot="${cur.id}", use="${pendingFrameUse}")`,
              '按 route.call 生成 → record_generation(submitted, jobId) → attach_media(generationId)', '审片并送审采纳后，再次 production_plan(action="status") 继续出片'] };
        }
      }
    }
    else if (cur.running) status = { kind: 'in_progress', message: `第 ${cur.seq} 镜生成中` };
    else if (cur.candidates && !(shotAutoAdvance && (!cur.latestReview || cur.latestReview.outcome === 'fail') && !cur.latestCandidate?.submitted)) {
      status = { kind: 'waiting_author', message: `第 ${cur.seq} 镜有 ${cur.candidates} 版待你审核`, nextStep: '在素材面板对照后采纳；不满意就退回，计划会按重拍额度继续' };
    } else if (shotAutoAdvance && cur.latestCandidate && !cur.latestReview && !cur.latestCandidate.submitted) {
      const hosts = onlineHosts();
      status = hosts.length ? { kind: 'waiting_claim', message: `第 ${cur.seq} 镜待审片（${hosts.join('、')} 在线）` }
        : { kind: 'waiting_host', message: `第 ${cur.seq} 镜待审片，没有在线的宿主 Agent`, nextStep: '回到宿主会话继续审片' };
      next = { action: 'review', evidence: 'blind', key: 'review:' + cur.latestCandidate.id, shot: cur.id, seq: cur.seq, mediaId: cur.latestCandidate.id, auditorIsolation: true,
        instruction: `对第 ${cur.seq} 镜候选 ${cur.latestCandidate.id} 独立盲审。可复用交接的本版初检与帧，缺失时用 inspect_review_media(evidence="blind")。按实见实听用 record_review 登记 observedAction、heardLine、tailState；审片通过后在允许自动推进时继续下一镜，未通过则按重拍额度直接返修。` };
    } else if (cur.codeTemplate === 'motion') {
      const hosts = onlineHosts();
      const failed = cur.latestReview?.outcome === 'fail' ? cur.latestCandidate : null;
      const args = {
        planId: plan.id,
        episode: plan.spec.episode,
        shot: cur.id,
        use: 'video',
        webMotion: {
          ...(failed?.source === 'web-motion' ? { basedOnMediaId: failed.id } : { template: 'custom_html' }),
          duration: cur.duration || 3,
          mode: 'final'
        }
      };
      status = hosts.length ? { kind: 'waiting_claim', message: `第 ${cur.seq} 镜等待本机代码动效渲染（${hosts.join('、')} 在线）` }
        : { kind: 'waiting_host', message: `第 ${cur.seq} 镜等待本机代码动效渲染，没有在线的宿主 Agent`, nextStep: '回到宿主会话继续 OpenBacklot 逐镜出片' };
      next = {
        action: 'web_motion',
        key: `web_motion:${plan.id}:${cur.id}:${failed?.id ?? '0'}`,
        tool: 'attach_media',
        shot: cur.id,
        seq: cur.seq,
        use: 'video',
        args,
        ...(failed && { feedback: failed }),
        instruction: '本镜为代码动效镜（code_template="motion"），不占视频额度也无需首帧。请按分镜内容调用 attach_media(use="video", webMotion={...})，选用内置母版或编写离线 custom_html（可传 assets 注入本作品多张图片；微调可传 basedOnMediaId 复用源码），交回后按原流程审片。'
      };
    } else {
      let gate = shotGate(plan, rows, cur, project);
      const DEGRADABLE_LIMITS = new Set(['quota_retake', 'needs_grant', 'episode_budget', 'total_budget', 'quota_initial']);
      if (gate && fallbackOnExhaust(project) && !readOnly && DEGRADABLE_LIMITS.has(gate.reason)) {
        const curShot = storyboard(project, plan.spec.episode)?.find(s => s.id === cur.id);
        const best = curShot && selectBestDegradedCandidate(project, plan.spec.episode, curShot, 'video', plan);
        if (best) {
          if (best.media.state === 'rejected') {
            project.media.decide(best.media.id, 'reopened', { actor: 'agent:one-click-fallback', note: `超限择优兜底恢复（${gate.reason}）` });
          }
          project.media.decide(best.media.id, 'accepted', {
            actor: 'agent:one-click-fallback',
            note: `单镜/预算达到上限（${gate.reason}），自动择优采纳第 ${best.media.number} 版（得分 ${best.score}）`
          });
          const prevDegraded = Array.isArray(plan.spec.degradedShots) ? plan.spec.degradedShots.filter(d => d.shotId !== cur.id) : [];
          const entry = { episode: plan.spec.episode, seq: cur.seq, shotId: cur.id, mediaId: best.media.id, number: best.media.number, reason: gate.reason, score: best.score, message: gate.message };
          const updatedPlan = project.plans.setPlan(plan.id, { spec: { ...plan.spec, degradedShots: [...prevDegraded, entry] } }, { event: 'shot-degraded-fallback', detail: entry });
          return tickShots(project, updatedPlan, caller, readOnly, skip);
        }
      }
      let prepRef = null;
      if (!gate) {
        try { prepareGeneration({projectId:project.manifest.projectId,episode:plan.spec.episode,shot:cur.id,use:'video',planId:plan.id},caller); }
        catch (error) {
          if (error.details?.preparation?.owner === 'agent') prepRef = error.details.preparation;
          else gate = {reason:error.code,message:error.message,preparation:error.details?.preparation};
        }
      }
      if (gate) status = { kind: 'blocked', ...gate };
      else if (prepRef) {
        const hosts = onlineHosts();
        status = hosts.length ? { kind: 'waiting_claim', message: `第 ${cur.seq} 镜前置准备：${prepRef.message}`, preparation: prepRef }
          : { kind: 'waiting_host', message: `第 ${cur.seq} 镜等待前置准备，没有在线的宿主 Agent`, nextStep: '回到宿主会话继续 OpenBacklot 逐镜出片' };
        next = { action: 'prepare_reference', key: 'ref:' + cur.id + ':' + (prepRef.stepKey || prepRef.asset || prepRef.tool || 'prep'),
          shot: cur.id, seq: cur.seq, asset: prepRef.asset ?? null, tool: prepRef.tool ?? null, args: prepRef.args ?? null,
          generationId: prepRef.generationId ?? null, jobId: prepRef.jobId ?? null, preparation: prepRef,
          instruction: `第 ${cur.seq} 镜缺少前置参考：${prepRef.message}` };
      } else {
        const hosts = onlineHosts();
        status = hosts.length ? { kind: 'waiting_claim', message: `第 ${cur.seq} 镜等待出片（${hosts.join('、')} 在线）` }
          : { kind: 'waiting_host', message: `第 ${cur.seq} 镜等待出片，没有在线的宿主 Agent，计划已保存`, nextStep: '回到宿主会话说“继续 OpenBacklot 逐镜出片”，Agent 会调用 production_plan(action="status")' };
        next = { shot: cur.id, seq: cur.seq, use: 'video', retake: cur.planOrders > 0,
          ...(cur.latestReview?.outcome === 'fail' && { repairMediaId: cur.latestCandidate.id }),
          instruction: '按本镜走位、遮挡和运镜判断是否需要白模视频。普通镜头直接出片；需要预演时先渲等长 MP4 并挂载。准备与预留沿用同一白模选择和 planId。',
          steps: [`prepare_generation(episode=${plan.spec.episode}, shot="${cur.id}", use="video")`, `record_generation(action="reserve", planId="${plan.id}", episode=${plan.spec.episode}, shot="${cur.id}", use="video")`,
            '按 route.call 生成 → record_generation(submitted, jobId) → attach_media(generationId)', 'show_review 请用户审核；采纳后再次 production_plan(action="status") 取下一镜'] };
      }
    }
    if (cur && plan.state === 'running' && status.kind === 'blocked' && PARK.has(status.reason) && rows.some(r => !r.done && !r.excluded && !skip.has(r.id) && r.id !== cur.id)) {
      const rest = tickShots(project, plan, caller, readOnly, new Set([...skip, cur.id]));
      const mergedBlockers = [{ ...status, shot: cur.id, seq: cur.seq, parked: true }, ...(rest.blockers ?? [])];
      const exceptionBatchSummary = !rest.next && mergedBlockers.length
        ? buildExceptionBatchSummary(mergedBlockers.map(b => ({
            seq: b.seq,
            shotId: b.shot ?? null,
            mediaId: b.mediaId ?? null,
            reason: b.message ?? b.reason ?? '',
            recommendedAction: b.reason === 'needs_grant' || b.reason === 'quota_retake' ? 'grant_or_adopt_best' : 'adopt_best_or_regen'
          })))
        : rest.exceptionBatchSummary;
      return { ...rest, blockers: mergedBlockers, ...(exceptionBatchSummary ? { exceptionBatchSummary } : {}) };
    }
    next = reviewHandoffInstruction(project, next);
    const singleParked = !next && cur && status?.kind === 'blocked' && PARK.has(status.reason)
      ? [{ ...status, shot: cur.id, seq: cur.seq, parked: true }]
      : [];
    const exceptionBatchSummary = singleParked.length
      ? buildExceptionBatchSummary(singleParked.map(b => ({
          seq: b.seq,
          shotId: b.shot ?? null,
          mediaId: b.mediaId ?? null,
          reason: b.message ?? b.reason ?? '',
          recommendedAction: 'grant_or_adopt_best'
        })))
      : undefined;
    return { plan, steps: rows.map(r => ({ key: 'shot:' + r.id, kind: 'shot', seq: r.seq, label: `第 ${r.seq} 镜`, state: r.excluded ? 'skipped' : r.done ? 'done' : r === cur ? 'current' : 'pending',
      ...(r.excluded && { skipped: true, skipReason: 'user_excluded' }),
      ...(r.codeTemplate === 'motion' && { route: 'web_motion' }),
      ...(skip.has(r.id) && !r.done && !r.excluded && { parked: true }),
      take: r.take, orders: r.planOrders, budget: r.budget, unknown: Boolean(r.unknown), candidates: r.candidates })),
      cursor: cur ? { seq: cur.seq, id: cur.id } : null, used: { ...used, maxInitial: plan.spec.maxInitial, maxRetakes: plan.spec.maxRetakes }, status, next, blockers: singleParked,
      ...(exceptionBatchSummary ? { exceptionBatchSummary } : {}) };
  }

  function syncDeliveryPlan(project, plan, caller, readOnly = false) {
    const drafts = [];
    const resolved = resolveDeliveryTargets(project, plan, {
      content, onInvalidBoard(rev) {
        if (plan.state === 'running' && (rev.id === plan.spec.boardRevision || rev.created >= plan.started)) drafts.push(repairSnapshot(rev));
      }
    });
    resolved.repairDrafts = drafts;
    if (!resolved.boardRevision) return { plan, resolved, shots: null };
    const loaded = readStoryboard(project, plan.spec.episode, plan.id, { resolved });
    const shots = loaded.shots;
    const shotIds = shots.map(s => s.id);
    const smartPick = plan.spec.sampleMode === 'smart' && !plan.spec.sampleConfirmed
      ? resolveSmartSample(project, shots, resolved.assetsRevisionId)
      : null;
    const sampleSeq = smartPick ? smartPick.seq : (plan.spec.sampleSeq ?? null);
    const sampleShot = smartPick
      ? smartPick.shotId
      : (sampleSeq ? (shotIds[sampleSeq - 1] ?? null) : (plan.spec.sampleShot ?? null));
    const sampleReason = smartPick ? smartPick.reason : (plan.spec.sampleReason ?? null);
    const sameShots = Array.isArray(plan.spec.shotIds)
      && plan.spec.shotIds.length === shotIds.length
      && plan.spec.shotIds.every((id, i) => id === shotIds[i]);
    const assetsChanged = resolved.assetsRevisionId !== (plan.spec.assetsRevisionId ?? null);
    const boardChanged = resolved.boardRevision !== (plan.spec.boardRevision ?? null);
    const changed = assetsChanged || boardChanged || !sameShots
      || plan.spec.throughSeq !== shots.length
      || (sampleSeq ?? null) !== (plan.spec.sampleSeq ?? null)
      || (sampleShot ?? null) !== (plan.spec.sampleShot ?? null)
      || (sampleReason ?? null) !== (plan.spec.sampleReason ?? null);
    if (!changed) return { plan, resolved, shots };
    const planDefaults = project.policy?.('planDefaults') ?? {};
    const paidShots = shots.filter(s => s.code_template !== 'motion').length;
    const autoBudget = plan.spec.autoMatchInitial
      ? {
          maxInitial: paidShots,
          maxRetakes: computeDefaultMaxRetakes(planDefaults, paidShots, 'delivery')
        }
      : {};
    const spec = {
      ...plan.spec,
      ...autoBudget,
      ...(assetsChanged ? { assetsRevisionId: resolved.assetsRevisionId } : {}),
      boardRevision: resolved.boardRevision,
      shotIds,
      throughSeq: shots.length,
      ...(sampleSeq != null ? { sampleSeq } : {}),
      ...(sampleShot !== undefined ? { sampleShot } : {}),
      ...(sampleReason != null ? { sampleReason } : {})
    };
    const updated = readOnly
      ? { ...plan, spec }
      : project.plans.setPlan(plan.id, { spec }, {
          event: 'board-rebound',
          detail: {
            boardRevision: resolved.boardRevision,
            assetsRevisionId: resolved.assetsRevisionId,
            fromBoard: plan.spec.boardRevision ?? null,
            fromAssets: plan.spec.assetsRevisionId ?? null
          },
          actor: caller?.actor ?? null
        });
    return { plan: updated, resolved, shots };
  }

  function tickDelivery(project, plan, caller, readOnly = false, videoChoice) {
    const { episode, scriptRevision } = plan.spec;
    const waiting = (status, next = null) => ({ plan, steps: [], blockers: status.kind === 'blocked' ? [status] : [], status, next,
      used: { initial: 0, retakes: 0, maxInitial: plan.spec.maxInitial, maxRetakes: plan.spec.maxRetakes } });
    let synced;
    try { synced = syncDeliveryPlan(project, plan, caller, readOnly); }
    catch (error) {
      const reason = error.details?.reason || (scriptRevision && accepted(project, 'episode', episode) !== scriptRevision ? 'script_changed' : 'board_changed');
      return waiting({ kind: 'blocked', reason, message: error.message });
    }
    if (plan.state === 'running' && !readOnly && isOneClick(project) && synced.resolved.boardRevision) {
      try {
        const tagUpdates = content.syncStoryboardTags?.(project, { episode, actor: 'agent:one-click-auto' }) ?? [];
        if (tagUpdates.length) synced = syncDeliveryPlan(project, synced.plan, caller, readOnly);
      } catch {}
    }
    plan = synced.plan;
    const { resolved } = synced;
    if (resolved.boardNeedsRepair) {
      if (plan.state !== 'running') return waiting({ kind: plan.state, message: '制作单分镜需要修订后再继续' });
      const failed = resolved.repairDrafts.find(d => d.id === resolved.boardNeedsRepair);
      if (failed && !resolved.rejected) {
        const handoff = repairHandoff(project, plan, failed, readOnly, {
          invalidBase: true, expectedCurrent: accepted(project, 'storyboard', episode),
          drafts: resolved.repairDrafts.filter(d => d !== failed)
        });
        return waiting(handoff.status, handoff.next);
      }
      const repairAssetId = resolved.assetsRevisionId;
      const next = {
        action: 'storyboard',
        key: 'storyboard:repair:' + resolved.boardNeedsRepair + ':' + (repairAssetId ?? ''),
        episode,
        revisionId: resolved.boardNeedsRepair,
        ...(repairAssetId && { assetsRevisionId: repairAssetId }),
        ...(scriptRevision && { scriptRevision }),
        planId: plan.id,
        instruction: `当前制作单关联的分镜版本 ${resolved.boardNeedsRepair} ${resolved.rejected ? '已被退回' : '存在规则或设定不一致问题'}。先用 get_revision(revisionId="${resolved.boardNeedsRepair}")${repairAssetId ? ` 与设定 ${repairAssetId}` : ''} 核对问题，修订后用 save_storyboard 或镜头编辑工具提交有效新候选，再用 inspect_stage${repairAssetId ? `（assetsRevisionId="${repairAssetId}"）` : ''} 校验通过；计划会自动接续，也可调用 production_plan(action="bind_board") 重新绑定。`
      };
      return waiting({ kind: 'waiting_claim', message: '等待修订制作单分镜' }, next);
    }
    if (scriptRevision && !plan.spec.boardRevision) {
      if (plan.state !== 'running') return waiting({ kind: plan.state, message: '从本集定稿剧本编写制作单分镜' });
      const assetNote = resolved.assetsRevisionId ? `当前设定候选版本为 ${resolved.assetsRevisionId}；` : '';
      const next = { action: 'storyboard', key: 'storyboard:' + scriptRevision, episode, scriptRevision,
        ...(resolved.assetsRevisionId && { assetsRevisionId: resolved.assetsRevisionId }), planId: plan.id,
        instruction: assetNote + (plan.spec.motionComic ? '漫剧分镜按信息变化拆镜，标清景别、运镜、动作结果、画外音与画内对白，连戏镜引用实际镜尾，静态画面不得代替关键动作。' : '') + '读取指定剧本、作品设定、创作偏好与分镜写作指南。若设定缺失，用 save_assets 提交补齐场景与角色的设定候选，bind_board 时传同一 assetsRevisionId 供检查和出片。优先复用本集有效分镜，否则用 save_storyboard 交回候选。用 inspect_stage（传本单设定版本 assetsRevisionId）检查并修订，再 production_plan(action=bind_board, planId, scriptRevision, revisionId) 绑定本单。' };
      return waiting({ kind: 'waiting_claim', message: '等待从本集剧本编写分镜' }, next);
    }
    let board = synced.shots;
    if (!board) {
      try { board = readStoryboard(project, episode, plan.id, { resolved }).shots; }
      catch (error) { return waiting({ kind: 'blocked', reason: 'board_changed', message: error.message }); }
    }
    const rows = shotRows(project, plan, board);
    let preShoot = null;
    if (resolved.boardRevision) {
      try {
        const projectId = project.manifest.projectId;
        const assetsObj = resolved.assetsRevisionId ? content.getRevisionContent(project, resolved.assetsRevisionId, null, { includeChecks: false })?.value ?? null : null;
        const boardRev = content.getRevisionContent(project, resolved.boardRevision, assetsObj);
        const undoneSeqs = new Set(rows.filter(r => !r.done && !r.running && !r.orders && !r.candidates).map(r => r.seq));
        const ASSET_DEF_CODES = new Set(['B05', 'B06', 'B07', 'B08']);
        const assetMissingSeqs = new Set((boardRev.checks?.errors ?? []).filter(e => e.seq != null && ASSET_DEF_CODES.has(e.code)).map(e => e.seq));
        const boardErrors = (boardRev.checks?.errors ?? []).filter(
          e => Boolean(e.code)
            && !ASSET_DEF_CODES.has(e.code)
            && (e.seq == null || (undoneSeqs.has(e.seq) && (!assetMissingSeqs.has(e.seq) || ['TIMECODE','MODEL_DURATION'].includes(e.code))))
        );
        const boardWarnings = pendingWarnings(boardRev.checks).filter(w => w.seq == null ? undoneSeqs.size > 0 : undoneSeqs.has(w.seq));
        const hasEpisodeScript = Boolean(accepted(project, 'episode', episode));
        const inspectionFailure = boardRev.checks?.errors?.find(e => e.code === 'INSPECTION_FAILED');
        if (inspectionFailure) throw new Error(inspectionFailure.message);
        const { promptReport, gateReport, assetReport, portraits } = content.inspect({
          projectId, kind: 'prompt', episode, revisionId: boardRev.id
        }, null, { board: boardRev.value, assets: assetsObj });
        const promptErrors = (promptReport?.errors ?? []).filter(
          e => e.code !== 'P11'
            && !(!hasEpisodeScript && e.code === 'P13')
            && (e.seq == null || (undoneSeqs.has(e.seq) && !assetMissingSeqs.has(e.seq)))
        );
        const promptDefects = (promptReport?.warnings ?? []).filter(
          w => w.seq != null && undoneSeqs.has(w.seq) && (w.code === 'D01' || (w.code === 'P20' && /未列入角色参考/.test(w.message)))
        );
        const promptWarnings = (promptReport?.warnings ?? []).filter(w => w.seq == null || undoneSeqs.has(w.seq));
        const gateErrors = (gateReport?.errors ?? []).filter(e => e.seq == null || undoneSeqs.has(e.seq));
        const gatePerShot = gateReport?.facts?.perShot ?? [];
        const gateWarnings = (gateReport?.warnings ?? []).filter(w => w.seq != null && undoneSeqs.has(w.seq) && w.code !== 'G05');
        const gatePendingSeqs = (gateReport?.facts?.pending ?? []).filter(seq => undoneSeqs.has(seq));
        const boardView = project.view(contentTarget('storyboard', episode));
        let acceptedHasErrors = false;
        if (boardView.accepted && boardView.accepted !== boardRev.id) {
          try {
            const accRev = content.getRevisionContent(project, boardView.accepted, assetsObj);
            acceptedHasErrors = (accRev?.checks?.errors?.length ?? 0) > 0;
          } catch {}
        }
        const boardWaived = isBoardWaived(project, boardRev.id);
        const repairItems = boardWaived
          ? []
          : [...boardErrors, ...promptErrors, ...promptDefects, ...gateErrors, ...boardWarnings];
        const summaryMeta = {
          boardRevision: boardRev.id,
          boardState: boardRev.state,
          ...(boardWaived ? { boardWaived: true } : {}),
          ...(acceptedHasErrors ? { acceptedRevision: boardView.accepted, acceptedHasErrors: true } : {}),
          boardErrors: boardErrors.length,
          boardWarnings: boardWarnings.length,
          promptErrors: promptErrors.length + promptDefects.length,
          promptWarnings: promptWarnings.length,
          gateErrors: gateErrors.length,
          gateWarnings: gateWarnings.length,
          gatePendingSeqs
        };
        const auditInput = {project,plan,rows,board:boardRev,assetsRevision:resolved.assetsRevisionId ?? accepted(project,'assets'),
          portraits,reports:[boardRev.checks,assetReport,promptReport,gateReport]};
        preShoot = { boardRev, gatePerShot, gateWarnings, summaryMeta, auditInput };
        if (plan.state === 'running' && repairItems.length) {
          const handoff = repairHandoff(project, plan, repairSnapshot(boardRev, repairItems), readOnly, {
            drafts: resolved.repairDrafts, expectedCurrent: boardView.accepted
          });
          const res = waiting(handoff.status, handoff.next);
          res.preShootChecks = { ...summaryMeta, audit: audit(auditInput) };
          return res;
        }
      } catch (error) {
        return waiting({ kind: 'blocked', reason: 'inspection_failed',
          message: '开拍前检查未完成，尚未下单。' + error.message,
          nextStep: '请重新读取本集分镜并复检，确认版本和设定可用后再继续。' });
      }
    }
    const wasRunning = plan.state === 'running';
    const selected = new Map();
    let tokenUsage = null;
    try {
      const pc = project.productionCost?.forPlan?.(plan, rows.map(r => ({ key: 'shot:' + r.id, seq: r.seq })));
      if (pc) {
        const byShot = new Map();
        for (const r of rows) {
          const c = pc.byStep?.get('shot:' + r.id);
          if (c?.tokens != null) byShot.set(r.id, c.tokens);
        }
        const episodeTokens = (pc.total?.tokens?.steps ?? 0) + (pc.total?.tokens?.episode ?? 0);
        tokenUsage = { byShot, episodeTokens };
      }
    } catch {}
    const out = deliveryState(project, plan, rows, { board, selected, used: usage(rows, project, plan), readOnly,
      gate: row => shotGate(plan, rows, row, project, tokenUsage), cutManifest, reviewRoute: resolveFor(project, 'review', { caller }), prepare: (shot, use = 'video') => prepareGeneration({
        projectId: project.manifest.projectId, episode: plan.spec.episode, shot: shot.id, use, planId: plan.id,
        ...(use === 'video' && videoChoice?.slot === shotSlot(episode, shot.id, 'video') ? { usePrevizVideo: videoChoice.enabled } : {})
      }, caller?.kind === 'host' ? caller : undefined) });
    if (preShoot) {
      const result = audit({...preShoot.auditInput, selected, comicTiming:out.motionComic?.timing});
      if (out.deliveryEvidence) result.delivery = out.deliveryEvidence;
      out.preShootChecks = {...preShoot.summaryMeta, audit:result};
    }
    if (plan.state === 'running' && out.next?.action === 'generate' && out.next.use === 'video' && preShoot && !preShoot.summaryMeta?.boardWaived) {
      const curGate = preShoot.gatePerShot.find(g => g.seq === out.next.seq);
      const enforceGate = project.policy?.('planDefaults')?.enforceTextGate === true;
      if (curGate?.gates?.text?.required && curGate.gates.text.judged?.status !== 'pass') {
        if (enforceGate) {
          out.next = {
            action: 'gate',
            key: `gate:text:${preShoot.boardRev.id}:${out.next.seq}:${curGate.gates.text.judged.fingerprint}`,
            episode,
            seq: out.next.seq,
            shot: out.next.shot,
            revisionId: preShoot.boardRev.id,
            ...(resolved.assetsRevisionId && { assetsRevisionId: resolved.assetsRevisionId }),
            planId: plan.id,
            tool: 'inspect_stage',
            args: {
              projectId: project.manifest.projectId, kind: 'gate', episode, seq: out.next.seq, revisionId: preShoot.boardRev.id,
              ...(resolved.assetsRevisionId && { assetsRevisionId: resolved.assetsRevisionId })
            },
            instruction: `第 ${out.next.seq} 镜属于必过文字关镜头（${(curGate.gates.text.why ?? []).join('、') || '需逐项核对'}）。开拍前须先调用 inspect_stage(kind="gate", seq=${out.next.seq}) 领取清单并提交通过，禁止跳过直接出片。`
          };
          out.status = { kind: 'waiting_claim', reason: 'gate_required', seq: out.next.seq, shot: out.next.shot, message: `第 ${out.next.seq} 镜 · 开拍前须先通过文字关核对` };
        }
      }
    }
    if (wasRunning && !readOnly && out.status.reason !== 'pre_shoot_repair') clearRepairs(project, plan);
    if (wasRunning && !readOnly && out.plan.state === 'completed') {
      const chainedPlan = chainNextPlan(project, out.plan, caller);
      if (chainedPlan) {
        out.chainedPlan = chainedPlan;
        out.status = { ...out.status, message: `${out.status.message}；已自动接续启动「${chainedPlan.title}」` };
      }
    }
    return out;
  }

  function estimatePlan(project, plan, steps = [], comic = null) {
    const excludedCount = Array.isArray(steps) ? steps.filter(s => s.state === 'skipped' || s.skipped).length : 0;
    if (!['shots', 'delivery'].includes(plan.template)) {
      const pending = steps.filter(s => s.state !== 'done' && s.state !== 'skipped').length;
      const calls = plan.spec?.suggestedCalls ?? Math.max(1, pending * 2);
      return { pendingSteps: pending, ...(excludedCount > 0 ? { excludedCount } : {}), minCalls: pending, maxCalls: calls, estimatedMinutes: Math.max(1, Math.ceil(pending * 0.5)), note: '文字/筹备计划仅消耗对话推理' };
    }
    const totalShots = Math.max(1, (plan.spec?.throughSeq ?? 0) - (plan.spec?.fromSeq ?? 1) + 1);
    const hasSteps = Array.isArray(steps) && steps.length > 0;
    const reusedShots = hasSteps ? steps.filter(s => s.state === 'done').length : 0;
    const pendingList = hasSteps ? steps.filter(s => s.state !== 'done' && s.state !== 'skipped' && !s.done && !s.skipped) : null;
    const localMotionShots = hasSteps ? steps.filter(s => s.route === 'web_motion' && s.state !== 'skipped').length : 0;
    const pendingMotionShots = pendingList ? pendingList.filter(s => s.route === 'web_motion').length : 0;
    const skippedSeqs = new Set(hasSteps ? steps.filter(s => s.state === 'skipped').map(s => s.seq) : []);
    const pendingShots = comic ? comic.routes.filter(r => r.route !== 'reuse' && !skippedSeqs.has(r.seq)).length : pendingList ? pendingList.length : Math.max(0, totalShots - excludedCount);
    const pendingPaidShots = Math.max(0, pendingShots - pendingMotionShots);
    const firstFrame = Boolean(project.shotOptions?.().firstFrame);
    const imageCalls = comic ? steps.filter(s => s.state !== 'skipped').reduce((n, step) => n + (step.pendingImages ?? 0), 0) : firstFrame ? pendingPaidShots : 0;
    const videos = comic ? Math.max(0, (comic.estimatedVideoCalls ?? pendingPaidShots) - pendingMotionShots) : pendingPaidShots;
    const retakes = Number(plan.spec?.maxRetakes ?? 0);
    const minCalls = imageCalls + videos;
    const maxCalls = imageCalls + videos + retakes;
    const estimatedMinutes = Math.max(1, Math.round(imageCalls * 0.4 + videos * 1.3 + pendingMotionShots * 0.25 + retakes * 0.4));
    return {
      pendingShots,
      ...(reusedShots > 0 ? { reusedShots } : {}),
      ...(excludedCount > 0 ? { excludedCount } : {}),
      ...(localMotionShots > 0 ? { localMotionShots } : {}),
      imageCalls,
      videoCallsMin: videos,
      videoCallsMax: videos + retakes,
      minCalls,
      maxCalls,
      estimatedMinutes,
      voiceLocalFree: plan.spec?.voiceMode === 'local',
      note: `预计 ${minCalls}–${maxCalls} 次媒体调用，约 ${estimatedMinutes} 分钟（FFmpeg 合成、本机代码动效${localMotionShots > 0 ? ` ${localMotionShots} 镜` : ''}与本机配音免费${reusedShots > 0 ? `；复用 ${reusedShots} 镜` : ''}${excludedCount > 0 ? `；已跳过 ${excludedCount} 镜` : ''}）`
    };
  }

  function evaluate(project, plan, caller = null, readOnly = false) {
    const out = plan.template === 'delivery' ? tickDelivery(project, plan, caller, readOnly) : plan.template === 'shots' ? tickShots(project, plan, caller, readOnly) : tickContent(project, plan, caller, readOnly);
    const estimate = estimatePlan(project, out.plan, out.steps, out.motionComic);
    const cost = project.productionCost.forPlan(out.plan, out.steps);
    const steps = cost ? out.steps.map(step => ({ ...step, cost: cost.byStep.get(step.key) ?? null })) : out.steps;
    return { ...out, steps, ...(cost && { cost: cost.total }), estimate, plan: { ...out.plan, templateLabel: TEMPLATES[out.plan.template] }, events: project.plans.events(plan.id, 20) };
  }

  function proposePlan(input, caller) {
    const project = handle(input.projectId);
    const template = input.template;
    const spec = cleanSpec(template, input, project);
    const steps = draftSteps(project, template, spec);
    const title = input.title ? String(input.title).slice(0, 60)
      : template === 'prepare' ? TEMPLATES.prepare : template === 'episode' ? `重写第 ${spec.episode} 集剧本与分镜` : template === 'delivery' ? `第 ${spec.episode} 集${spec.motionComic ? "漫剧制作" : spec.directorPilot ? "导演托管" : "托管出片"}` : `第 ${spec.episode} 集第 ${spec.fromSeq}–${spec.throughSeq} 镜逐镜出片`;
    const planDefaults = project.policy?.('planDefaults') ?? {};
    const suggested = ['shots','delivery'].includes(template) ? null : Math.min(200, Math.max(1, input.maxCalls == null ? Math.max(steps.length * 2, planDefaults.defaultMaxCalls ?? steps.length * 2) : int(input.maxCalls, 1, 200, 'maxCalls ')));
    const plan = project.plans.createPlan({ template, title, spec: { ...spec, ...(suggested ? { suggestedCalls: suggested } : {}) }, steps, actor: caller?.actor ?? null });
    return { projectId: project.manifest.projectId, ...evaluate(project, plan, caller),
      next: '计划是草稿。请在对话里确认' + (['shots','delivery'].includes(template) ? '首拍与重拍额度' : `任务上限（建议 ${suggested}）`) + '后开始；开始后用 production_plan(action="status") 取下一步' };
  }

  return {
    TEMPLATES,
    // Advance every running plan of a project (hand out tasks whose dependencies are met). Cheap; called before task reads.
    tick(project, caller = null) {
      for (const plan of project.plans.plans()) if (plan.state === 'running') { try { evaluate(project, plan, caller); } catch {} }
    },
    proposePlan,
    bindBoard(input, caller) {
      const project = handle(input.projectId);
      const plan = project.plans.plan(input.planId);
      const { episode, scriptRevision } = plan.spec;
      need(plan.template === 'delivery' && (!scriptRevision || input.scriptRevision === scriptRevision), '制作单或来源剧本版本不匹配');
      const requestedAssetId = input.assetsRevisionId ?? resolveAssetsRevisionId(project, plan.spec.assetsRevisionId ?? null) ?? accepted(project, 'assets');
      if (plan.spec.boardRevision === input.revisionId && input.revisionId && requestedAssetId === (plan.spec.assetsRevisionId ?? null)) return evaluate(project, plan, caller);
      if (plan.state !== 'running' || (scriptRevision && accepted(project, 'episode', episode) !== scriptRevision))
        throw new ProjectError('CONFLICT', '制作单状态或剧本已有变化');
      const assetId = requestedAssetId;
      const assets = assetId && content.getRevisionContent(project, assetId);
      if (assets) need(assets.kind === 'assets' && ['candidate','accepted'].includes(assets.state), '设定库版本不再可用');
      const rev = content.getRevisionContent(project, input.revisionId, assets?.value);
      need(rev.kind === 'storyboard' && rev.episode === episode && ['candidate','accepted'].includes(rev.state), '只能选用本集有效的分镜版本');
      const boardView = project.view(contentTarget('storyboard', episode));
      const current = boardView.accepted;
      need(!current || current === rev.id || (rev.state === 'candidate' && descendsFrom(boardView.revisions, rev.id, current)), '请使用本集当前采纳分镜或其有效候选');
      need(!rev.checks.errors.some(e => e.code === 'INSPECTION_FAILED'), '本版分镜检查未完成，先复检再绑定');
      if (rev.state === 'candidate') need(!rev.checks.errors.length && !rev.checks.warnings.some(w => w.message.startsWith('规则检查未完成')), '分镜有待修正项，请修订后再绑定', rev.checks);
      const boundShots = rev.value.shots.map((s, i) => ({ ...s, seq: s.seq ?? i + 1, id: shotIdOf(s, i) }));
      const shotIds = boundShots.map(s => s.id);
      const smartPick = plan.spec.sampleMode === 'smart' && !plan.spec.sampleConfirmed
        ? resolveSmartSample(project, boundShots, assetId)
        : null;
      const nextSampleSeq = smartPick ? smartPick.seq : plan.spec.sampleSeq;
      need(shotIds.length && (!nextSampleSeq || nextSampleSeq <= shotIds.length), '试拍镜号超出分镜范围，或分镜为空');
      const rebinding = Boolean(plan.spec.boardRevision);
      const planDefaults = project.policy?.('planDefaults') ?? {};
      const paidShots = rev.value.shots.filter(s => s.code_template !== 'motion').length;
      const autoBudget = plan.spec.autoMatchInitial
        ? {
            maxInitial: paidShots,
            maxRetakes: computeDefaultMaxRetakes(planDefaults, paidShots, 'delivery')
          }
        : {};
      const spec = {
        ...plan.spec,
        ...autoBudget,
        boardRevision: rev.id,
        assetsRevisionId: assetId,
        shotIds,
        throughSeq: shotIds.length,
        ...(smartPick ? { sampleSeq: smartPick.seq, sampleShot: smartPick.shotId, sampleReason: smartPick.reason } : { sampleShot: shotIds[plan.spec.sampleSeq - 1] ?? null })
      };
      return evaluate(project, project.plans.setPlan(plan.id, { spec }, { event: rebinding ? 'board-rebound' : 'board-bound', detail: { revisionId: rev.id, assetsRevisionId: assetId, scriptRevision }, actor: caller?.actor }), caller);
    },
    planStatus(input, caller, options = {}) {
      const project = handle(input.projectId);
      const readOnly = Boolean(options.readOnly);
      if (input.planId) return { projectId: project.manifest.projectId, ...evaluate(project, project.plans.plan(input.planId), caller, readOnly) };
      const plans = project.plans.plans().filter(p => input.all || OPEN.includes(p.state)).slice(0, 20).map(p => evaluate(project, p, caller, readOnly));
      return { projectId: project.manifest.projectId, plans };
    },
    // start / resume / raise limits: user only. pause: user or host. cancel: user only.
    controlPlan(input, caller, confirmation = null) {
      const project = handle(input.projectId);
      const plan = project.plans.plan(input.planId);
      const action = input.action;
      if (['confirm_sample', 'reject_sample'].includes(action)) {
        userOnly(caller, '决定试拍版本');
        const view = evaluate(project, plan, caller);
        if (plan.state !== 'running' || !input.mediaId || view.status.reason !== 'sample_review' || view.status.mediaId !== input.mediaId)
          throw new ProjectError('CONFLICT', '试拍已变化，请刷新后再决定');
        const spec = { ...plan.spec };
        if (action === 'confirm_sample') spec.sampleConfirmed = input.mediaId;
        else {
          spec.sampleRejected = [...(spec.sampleRejected ?? []), input.mediaId];
          spec.sampleNote = String(input.note ?? '').slice(0, 1000);
        }
        const updated = project.plans.setPlan(plan.id, { spec }, { event: action, detail: { mediaId: input.mediaId }, actor: caller.actor });
        return evaluate(project, updated, caller);
      }
      // A cancelled per-shot plan goes back to a draft: its scope and the orders already counted against it are kept,
      // and nothing is spent until the user confirms the draft again. The host may do this; starting stays user-only.
      if (action === 'reopen') {
        if (!caller?.canApprove && caller?.kind !== 'host') throw new ProjectError('FORBIDDEN', '无权重开计划');
        if (plan.state === 'draft') return { projectId: project.manifest.projectId, ...evaluate(project, plan, caller) };
        if (plan.state !== 'cancelled') throw new ProjectError('CONFLICT', '只有已取消的制作单可以重开');
        need(['shots', 'delivery'].includes(plan.template), '文字类计划的任务已随取消撤回，请重新起草');
        const other = project.plans.plans().find(p => p.id !== plan.id && OPEN.includes(p.state)
          && ['shots', 'delivery'].includes(p.template) && p.spec?.episode === plan.spec?.episode);
        if (other) throw new ProjectError('CONFLICT', `本集已有制作单“${other.title}”，请接续它`, { planId: other.id });
        const reopened = project.plans.setPlan(plan.id, { state: 'draft', reason: null }, { event: 'reopened', actor: caller?.actor });
        return { projectId: project.manifest.projectId, ...evaluate(project, reopened, caller) };
      }
      need(['start', 'resume', 'pause', 'cancel', 'limits'].includes(action), 'action 须为 start / resume / pause / cancel / limits / reopen');
      if (action !== 'pause') userOnly(caller, action === 'cancel' ? '取消计划' : '开始计划或调整上限');
      else if (!caller?.canApprove && caller?.kind !== 'host') throw new ProjectError('FORBIDDEN', '无权暂停计划');
      if (['completed', 'cancelled'].includes(plan.state) && action !== 'limits') return { projectId: project.manifest.projectId, ...evaluate(project, plan, caller) };
      const patch = {};
      if (action === 'start' || action === 'resume' || action === 'limits') {
        if (['shots','delivery'].includes(plan.template)) {
          const spec = { ...plan.spec };
          if (input.excludedShots !== undefined) {
            const boardShots = storyboard(project, plan.spec.episode) ?? [];
            const nextExcluded = normalizeExcludedShots(input.excludedShots, boardShots);
            if (nextExcluded.length) spec.excludedShots = nextExcluded;
            else delete spec.excludedShots;
          }
          if (input.maxInitial != null) { spec.maxInitial = int(input.maxInitial, 0, 1000, '首拍额度 '); delete spec.autoMatchInitial; }
          if (input.maxRetakes != null) spec.maxRetakes = int(input.maxRetakes, 0, 1000, '重拍额度 ');
          if (input.runner === 'manual') {
            spec.runnerMode = 'manual';
            spec.autoAdvance = false;
          } else if (input.runner === 'cindy' || input.runner === 'chat') {
            spec.runnerMode = input.runner;
            spec.autoAdvance = project.automationOptions?.().autoAdvance ?? true;
          }
          patch.spec = spec;
        } else {
          const limit = input.maxCalls ?? plan.maxCalls ?? plan.spec.suggestedCalls;
          patch.maxCalls = int(limit, 1, 200, '任务上限 ');
          need(patch.maxCalls >= project.plans.dispatches(plan.id).length, `本计划已派出 ${project.plans.dispatches(plan.id).length} 个任务，上限不能更低`);
          if (input.excludedSteps !== undefined) {
            const spec = { ...plan.spec };
            const nextExcluded = normalizeExcludedSteps(input.excludedSteps);
            if (nextExcluded.length) spec.excludedSteps = nextExcluded;
            else delete spec.excludedSteps;
            patch.spec = spec;
          }
        }
        if (action !== 'limits') {
          const other = project.plans.plans().find(p => p.id !== plan.id && p.state === 'running' && (p.template === plan.template || (['delivery','shots'].includes(p.template) && ['delivery','shots'].includes(plan.template))));
          if (other) throw new ProjectError('CONFLICT', `已有同类计划“${other.title}”在进行，先暂停或完成它`, { planId: other.id });
          patch.state = 'running'; patch.reason = null;
          if (!plan.started) {
            patch.started = new Date().toISOString(); patch.startedBy = caller.actor;
          }
        }
      } else if (action === 'pause') { patch.state = 'paused'; patch.reason = input.reason ? String(input.reason).slice(0, 200) : null; }
      else if (action === 'cancel') {
        patch.state = 'cancelled';
        patch.reason = input.reason ? String(input.reason).slice(0, 200) : null;
        // Tasks the plan handed out and nobody has delivered yet are withdrawn with it.
        for (const d of project.plans.dispatches(plan.id)) {
          const t = project.task(d.task);
          if (t.status === 'queued' || t.status === 'claimed') project.cancelTask(t.id, { actor: caller.actor });
        }
      }
      const meta = { actor: caller?.actor };
      if (action === 'limits') {
        meta.event = 'limits';
        meta.detail = { maxCalls: patch.maxCalls, ...(patch.spec && { maxInitial: patch.spec.maxInitial, maxRetakes: patch.spec.maxRetakes }) };
      }
      if (confirmation && patch.state === 'running') {
        const shooting = ['shots', 'delivery'].includes(plan.template);
        const consent = { confirmation, grants: [] };
        if (input.waiveChecks === true) {
          need(shooting, '文字制作单没有可放行的开拍检查');
          if (plan.template === 'delivery' && plan.state === 'running') {
            const review = tickDelivery(project, plan, caller, true);
            if (review.next?.requiresApproval || (review.status.requiresDecision && !input.revisionId)) {
              throw new ProjectError('CONFLICT', '请先核对当前待修订的分镜版本，并明确选择是否采纳该版。', { revisionId: review.next?.revisionId });
            }
          }
          const target = plan.template === 'delivery'
            ? resolveDeliveryTargets(project, plan, { content })
            : { boardRevision: accepted(project, 'storyboard', plan.spec.episode) };
          const revisionId = target.boardRevision;
          if (!revisionId || target.rejected || target.boardNeedsRepair || (input.revisionId && input.revisionId !== revisionId)
            || (!input.revisionId && plan.spec.boardRevision && plan.spec.boardRevision !== revisionId)) {
            throw new ProjectError('CONFLICT', '本单分镜已变化或尚未就绪，请核对当前分镜后再决定是否跳过检查', { revisionId });
          }
          consent.waiver = boardWaiver(revisionId, input);
        }
        // Only explicitly configured production routes, never an implicit fallback, a writing
        // plan, a local-only work, or a mid-shoot request just to waive a text check.
        if (shooting && plan.state !== 'running' && !project.policy('kickoff')?.localOnly) {
          for (const cap of ['image', 'video']) {
            const r = resolveFor(project, cap);
            if (r.code === 'PRIVACY_BLOCKED' && ['project', 'workspace'].includes(r.source) && r.provider) {
              consent.grants.push({ capability: cap, provider: r.provider, allowed: true });
            }
          }
        }
        meta.consent = consent;
      }
      const updated = project.plans.setPlan(plan.id, patch, meta);
      return { projectId: project.manifest.projectId, ...evaluate(project, updated, caller),
        ...(meta.consent?.grants.length && { grantedRoutes: meta.consent.grants }),
        ...(meta.consent?.waiver && { waivedRevisionId: meta.consent.waiver.revisionId }) };
    },
    // Called before a paid order that names a plan: the plan must be running, the shot must be its current shot,
    // and the plan's allowances must cover the order. Returns nothing; throws the reason otherwise.
    guardReserve(project, planId, slot, usePrevizVideo) {
      const plan = project.plans.plan(planId);
      if (!['shots','delivery'].includes(plan.template)) throw new ProjectError('INVALID', '这个计划不是逐镜出片计划');
      if (plan.state !== 'running') throw new ProjectError('PLAN_NOT_RUNNING', `计划“${plan.title}”${{ draft: '还是草稿，等用户确认', paused: '已暂停', completed: '已完成', cancelled: '已取消' }[plan.state] ?? '未在进行'}`);
      if (plan.template === 'delivery') {
        const view = tickDelivery(project, plan, undefined, false, {slot, enabled: usePrevizVideo});
        const candidates = view.parallelNext?.length ? view.parallelNext : (view.next ? [view.next] : []);
        const matched = candidates.find(item => item.action === 'generate' && shotSlot(plan.spec.episode, item.shot, item.use ?? 'video') === slot);
        if (!matched)
          throw new ProjectError('PLAN_CURSOR', view.status.message, { reason: view.status.reason });
        return;
      }
      const rows = shotRows(project, plan);
      if (!rows.some(r => !r.done)) throw new ProjectError('PLAN_NOT_RUNNING', '计划范围内的镜头都已完成');
      const view = tickShots(project, plan, null, true);
      // A parked shot answers with its own reason, not with "it is another shot's turn".
      const parkedRow = rows.find(r => !r.done && r.id !== view.cursor?.id && shotSlot(plan.spec.episode, r.id, 'video') === slot && view.blockers?.some(b => b.parked && b.shot === r.id));
      if (parkedRow) {
        const gate = shotGate(plan, rows, parkedRow);
        if (gate) throw new ProjectError(gate.reason === 'needs_grant' ? 'AUTONOMY_EXHAUSTED' : 'PLAN_QUOTA', gate.message, { nextStep: gate.nextStep, reason: gate.reason });
      }
      const cur = rows.find(r => r.id === view.cursor?.id) ?? rows.find(r => !r.done);
      const expectedUse = view.next?.use ?? 'video';
      const expectedSlot = shotSlot(plan.spec.episode, cur.id, expectedUse);
      if (expectedSlot !== slot) throw new ProjectError('PLAN_CURSOR', expectedUse === 'last_frame' ? `第 ${cur.seq} 镜须先完成尾帧定格图` : expectedUse === 'first_frame' ? `第 ${cur.seq} 镜须先完成首帧图` : `逐镜出片按顺序进行，现在是第 ${cur.seq} 镜`, { seq: cur.seq, shot: cur.id, use: expectedUse });
      if (expectedUse === 'video') {
        const gate = shotGate(plan, rows, cur);
        if (gate) throw new ProjectError(gate.reason === 'reconcile' ? 'RESULT_UNKNOWN' : gate.reason === 'needs_grant' ? 'AUTONOMY_EXHAUSTED' : 'PLAN_QUOTA', gate.message, { nextStep: gate.nextStep, reason: gate.reason });
      }
    },
    grantPlanShot(input, caller) {
      userOnly(caller, '为镜头追加授权');
      const project = handle(input.projectId);
      const plan = project.plans.plan(input.planId);
      const row = shotRows(project, plan, readStoryboard(project, plan.spec.episode, plan.id).shots).find(r => r.id === String(input.shot) || r.seq === Number(input.shot));
      if (!row) throw new ProjectError('NOT_FOUND', '计划里没有这一镜');
      project.media.grantSlot(row.slot, int(input.extra ?? 1, 1, 10, '追加次数 '), { note: input.note ?? `计划“${plan.title}”`, actor: caller.actor });
      return { projectId: project.manifest.projectId, ...evaluate(project, project.plans.plan(plan.id), caller) };
    }
  };
}
