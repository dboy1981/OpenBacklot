// Lightweight MCP response projection for LLM hosts. structuredContent remains complete for UI.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { videoTraceBrief } from './video-direction.js';
import { parseSlot } from '../../packages/project/media.js';
import { originalEpisodes } from '../../packages/production/original.js';

const WRITE_TOOLS = new Set(['save_content', 'edit_storyboard', 'approve_version']);

export function stripSchemaDescriptions(schema, collapseContinuity = false) {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(s => stripSchemaDescriptions(s, collapseContinuity));
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'description') continue;
    if (collapseContinuity && k === 'continuity_state' && v && typeof v === 'object') {
      out[k] = { type: 'object', optional: true };
      continue;
    }
    out[k] = (v && typeof v === 'object') ? stripSchemaDescriptions(v, collapseContinuity) : v;
  }
  return out;
}

function pruneEmpty(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined || v === '') continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  return out;
}

export function slimDirectorExample(ex) {
  if (!ex || typeof ex !== 'object') return ex;
  const { model_plan: _mp, ...out } = ex;
  if (out.lighting_and_color?.light_arc?.length > 1) {
    out.lighting_and_color = { ...out.lighting_and_color, light_arc: out.lighting_and_color.light_arc.slice(0, 1) };
  }
  if (out.cinematography?.forbidden_moves?.length > 1) {
    out.cinematography = { ...out.cinematography, forbidden_moves: out.cinematography.forbidden_moves.slice(0, 1) };
  }
  if (Array.isArray(out.character_direction) && out.character_direction.length > 0) {
    const { inner_driver: _id, ...first } = out.character_direction[0];
    out.character_direction = [{
      ...first,
      ...(Array.isArray(first.psych_action_map) && { psych_action_map: first.psych_action_map.slice(0, 1) }),
      ...(Array.isArray(first.signature_business) && { signature_business: first.signature_business.slice(0, 1) }),
      ...(Array.isArray(first.forbidden_acting) && { forbidden_acting: first.forbidden_acting.slice(0, 1) })
    }];
  }
  return out;
}

function slimChecks(checks, { collapseAdvisory = false } = {}) {
  if (!checks || typeof checks !== 'object') return checks;
  const { byShot: _bs, ...rest } = checks;
  if (collapseAdvisory && Array.isArray(rest.warnings)) {
    const actionable = [];
    const byCode = {};
    let advisoryCount = 0;
    for (const w of rest.warnings) {
      if (w?.advisoryOnly) {
        advisoryCount += 1;
        const code = w.code || 'ADVISORY';
        byCode[code] = (byCode[code] ?? 0) + 1;
      } else {
        actionable.push(w);
      }
    }
    if (advisoryCount > 0) {
      rest.warnings = actionable;
      rest.advisorySummary = {
        count: advisoryCount,
        byCode,
        note: '创意参考建议已折叠，需要展开时传 includeWarnings=true'
      };
    }
  }
  return rest;
}

function slimGridPlan(plan, { includeFacts = false } = {}) {
  if (!plan || typeof plan !== 'object') return plan;
  if (includeFacts) return plan;
  if (plan.firstFrameEnabled === false) {
    return {
      firstFrameEnabled: false,
      stats: plan.stats,
      note: '当前未启用逐镜首帧，已折叠多宫格联画提示词；需查看时传 includeFacts=true'
    };
  }
  if (Array.isArray(plan.grids)) {
    return {
      ...plan,
      grids: plan.grids.map(({ prompt: _p, panels: _pn, ...g }) => g),
      note: '多宫格联画提示词已折叠，需完整生图提示词时传 includeFacts=true'
    };
  }
  return plan;
}

// Keep order identifiers and live routing for reconciliation. The saved input snapshot
// (including creative preferences and full shot text) belongs to the ledger.
function slimOrder(order) {
  if (!order || typeof order !== 'object') return order;
  const { inputs, route, ...rest } = order;
  if (inputs?.planId) rest.inputs = { planId: inputs.planId };
  if (route && ['unknown', 'reserved', 'submitted'].includes(order.state)) rest.route = route;
  return pruneEmpty(rest);
}

function slimReview(review) {
  if (!review || typeof review !== 'object') return review;
  const { checks, ...out } = review;
  if (out.tailState && out.note?.includes('实际镜尾：'+out.tailState)) delete out.tailState;
  if (out.observedAction && out.note?.includes('实见动作：'+out.observedAction)) delete out.observedAction;
  if (checks) out.checks = Object.fromEntries(Object.entries(checks).map(([key, check]) =>
    [key, ['pass', 'na'].includes(check?.conclusion) ? { conclusion: check.conclusion } : check]));
  return out;
}

function slimMedia(media) {
  if (!media || typeof media !== 'object') return media;
  const { inputs, origin, digest, reviews, ...rest } = media;
  if (inputs?.planId) rest.inputs = { planId: inputs.planId };
  if (reviews?.length) rest.reviews = [slimReview(reviews.at(-1))];
  return rest;
}

function listedMedia(media) {
  const { slot, actor, created, size, mime, decision, ...out } = slimMedia(media);
  if (decision?.note) out.decision = { verdict: decision.verdict, note: decision.note };
  return pruneEmpty(out);
}

function listedOrder(order) {
  const { actor, slot, created, ...out } = slimOrder(order);
  return out;
}

function slimSlot(slot, dropWaitingConfig = false) {
  if (!slot || typeof slot !== 'object') return slot;
  const out = { ...slot };
  if (Array.isArray(out.versions) && !out.versions.length) delete out.versions;
  if (Array.isArray(out.generations) && !out.generations.length) delete out.generations;
  if (Array.isArray(out.versions)) out.versions = out.versions.map(listedMedia);
  if (Array.isArray(out.generations)) out.generations = out.generations.map(listedOrder);
  if (dropWaitingConfig && out.waiting?.reason === 'waiting_config') delete out.waiting;
  return pruneEmpty(out);
}

// Episode and asset overviews only need current/active items; superseded versions and settled
// orders are collapsed to counts unless includeDetails=true.
function slimOverviewSlot(slot, dropWaitingConfig = false) {
  const out = slimSlot(slot, dropWaitingConfig);
  if (!out || typeof out !== 'object') return out;
  if (Array.isArray(out.versions) && out.versions.length) {
    const active = out.versions.filter(v => v.id === out.accepted || v.state === 'candidate');
    const kept = (active.length ? active : out.versions.slice(-1)).map(v => {
      const { submitted, source, inputs, decision, reviews, ...rest } = v;
      if (submitted) rest.submitted = true;
      if (source && source !== 'agent') rest.source = source;
      if (decision && v.state !== 'accepted') rest.decision = decision;
      if (reviews && v.state !== 'accepted') rest.reviews = reviews;
      return pruneEmpty(rest);
    });
    if (kept.length < out.versions.length) out.hiddenVersions = out.versions.length - kept.length;
    out.versions = kept;
  }
  if (Array.isArray(out.generations) && out.generations.length) {
    const inFlight = out.generations.filter(g => ['unknown', 'reserved', 'submitted'].includes(g.state));
    if (inFlight.length < out.generations.length) out.totalOrders = out.generations.length;
    if (inFlight.length) out.generations = inFlight;
    else delete out.generations;
  }
  return pruneEmpty(out);
}

function slimRouting(routing, includeCatalogs = false) {
  if (!routing || typeof routing !== 'object') return routing;
  const out = { ...routing };
  if (!includeCatalogs) {
    delete out.catalogs;
    delete out.mcpCatalogs;
    delete out.localEngines;
    delete out.agentModels;
  }
  return out;
}

// Keep retry IDs, decisions and resume data intact. Only passive downstream waits
// are counted instead of listed. The complete graph is available with includeSteps.
function planBrief(body, args = {}) {
  const { steps, next, parallelNext, blockers = [], pending = [], recentPlans, ...rest } = body;
  const out = { ...pruneEmpty(rest), brief: true, expand: 'includeSteps=true' };
  if (next) {
    const { guidance, href, message, missingAssets, ...focus } = next;
    out.next = pruneEmpty(focus);
    if (!body.guidance) out.next.message = message;
    if (!out.missingAssets && missingAssets?.length) out.missingAssets = missingAssets;
  }
  if (parallelNext?.length > 1) {
    out.parallelNext = parallelNext.map(({ action, shot, seq, use, mediaId, generationId, jobId, asset, needsPreviz, key }) =>
      pruneEmpty({ action, shot, seq, use, mediaId, generationId, jobId, asset, needsPreviz, key }));
  }
  if (pending.length) out.pending = pending.map(({ kind, episode, review, label }) =>
    pruneEmpty({ kind, episode, versionId: review?.id, label }));
  const visible = blockers.filter(b => b.owner === 'user' || b.generationId || b.jobId ||
    b.mediaId || b.versionId || b.planId || b.severity !== 'waiting' ||
    !['waiting_previous_tail', 'missing_reference'].includes(b.reason));
  if (visible.length) out.blockers = visible.map(({ href, id, title, ...b }) =>
    pruneEmpty({ ...b, ...(!b.summary && { title }), ...(!b.scope && { id }) }));
  if (visible.length < blockers.length) out.deferredCount = blockers.length - visible.length;
  if (recentPlans?.length) out.recentPlans = recentPlans.map(({ id, state, episode, reopenable, reason }) =>
    pruneEmpty({ id, state, episode, reopenable, reason }));
  // Explicit resume callers distinguish an empty queue from an unavailable one.
  for (const key of ['checkpoint','pendingDecisions','reconcileQueue','acceptedRefs'])
    if (Object.hasOwn(body, key)) out[key] = body[key];
  const metaParts = [out.acceptedRefs ?? null, out.productionAudit ?? null, out.authorization ?? null];
  if (metaParts.some(Boolean)) {
    const planMetaDigest = createHash('sha256').update(JSON.stringify(metaParts)).digest('hex').slice(0, 16);
    out.planMetaDigest = planMetaDigest;
    if (args.knownPlanMetaDigest && args.knownPlanMetaDigest === planMetaDigest) {
      delete out.acceptedRefs;
      delete out.productionAudit;
      delete out.authorization;
      out.planMetaUnchanged = true;
    }
  }
  return out;
}

// Keep every version, live render, decision and unresolved QC item addressable.
// Full reports and timelines can be reopened without re-rendering or re-running QC.
function deliveryBrief(body) {
  const {slots,renders,delivered,deliveryProfiles,cutPlan,qcReceipts,implicitDirectorTastes,...rest} = body;
  const version = v => {
    const {id,number,state,file,srt,submitted,upToDate,source,decision} = v;
    const {duration,subtitles,storyboardRevision,viewerPlan,editedFromMediaId} = v.inputs ?? {};
    const review = v.reviews?.at(-1);
    return { id,number,state,file,submitted,upToDate,source,duration,subtitles,storyboardRevision,
      ...(srt && {srt}), ...(viewerPlan && {viewerPlan,editedFromMediaId}),
      ...(decision?.note && {decision: {verdict:decision.verdict,note:decision.note}}),
      ...(review && {review:{id:review.id,outcome:review.outcome,...(review.outcome !== 'pass' && {reasons:review.reasons})}}),
      ...(v.qcReceipt && {qcReceipt:{id:v.qcReceipt.id,verdict:v.qcReceipt.verdict}}) };
  };
  const qc = new Map((qcReceipts ?? []).map(r=>[r.id,r]));
  const listed = Object.fromEntries(Object.entries(slots).map(([mode,slot])=>{
    for (const v of slot.versions) if (v.qcReceipt) qc.set(v.qcReceipt.id,v.qcReceipt);
    return [mode,{...slot,versions:slot.versions.map(version)}];
  }));
  return { ...rest,brief:true,expand:'compose_episode(action=status,includeDetails=true)',
    slots:listed,delivered:delivered ? version(delivered) : null,
    renders:(renders ?? []).map(({id,mode,state,step,stepLabel,progress,error,media,upToDate})=>({
      id,mode,state,step,stepLabel,upToDate,...(media && {media:media.id ?? media}),
      ...(state==='running' && {progress}),...(error && {error}) })),
    qcReceipts:[...qc.values()].map(({id,targetId,profileId,verdict,report})=>{
      const flags = (report?.items ?? []).filter(i=>!['pass','na'].includes(i.verdict))
        .map(({ruleId,label,severity,verdict,observed,repairHint})=>({ruleId,label,severity,verdict,observed,repairHint}));
      return {id,targetId,profileId,verdict,summary:report?.summary,...(flags.length && {flags})};
    }),
    cutPlan:cutPlan ? {storyboardRevision:cutPlan.storyboardRevision,updatedAt:cutPlan.updatedAt,
      shotCount:cutPlan.shots?.length,hasTimeline:Boolean(cutPlan.timeline)} : null,
    ...(deliveryProfiles && {profileIds:deliveryProfiles.map(p=>p.id)}),
    ...(implicitDirectorTastes?.length && {preferenceCount:implicitDirectorTastes.length}) };
}

// In the shot workflow the worker needs a single decision, not the history
// plus a second copy of the prompt, static provider instructions and a stale next step.
function nextShotBrief(out) {
  if (out.workerPacket) {
    const {projectId,episode,shot,guidance,activeOrders,reusable,splicePreview,trimPreview,previousTailState,previousTailCheck,missingReferences} = out;
    return {projectId,episode,shot:{id:shot.id,seq:shot.seq},reserved:false,guidance,facts:out.facts,storyboardRevision:out.storyboardRevision,
      ...(out.visualObservation && {visualObservation:out.visualObservation}),
      activeOrders,reusable,splicePreview,trimPreview,previousTailState,previousTailCheck,missingReferences};
  }
  const {next,shotTier,reservation,asset,onlyThisTime,assetsRevisionId,waiting,route,preferences,previzDecision,...rest} = out;
  const brief = {...rest,...(asset && {asset}),...(onlyThisTime && {onlyThisTime}),
    ...(assetsRevisionId && {assetsRevisionId}),...(waiting && {waiting}),
    ...(preferences?.length && {preferences}),...(reservation && !out.reserved && {reservation})};
  if (previzDecision?.usingReference || previzDecision?.mode === 'recommended') brief.previzDecision=previzDecision;
  // The tier itself is dropped to keep the brief short. Keep the one case where
  // it explains why no local still render is offered for this shot.
  if (shotTier?.protectedAction) brief.protectedAction={...shotTier.protectedAction,reason:shotTier.reason};
  if (route?.ok && route.call?.kind === 'agent-mcp') {
    const {steps,ifMissing,...call} = route.call;
    brief.route={ok:true,route:route.route,call};
  } else brief.route=route;
  if (out.modelChoice) brief.modelChoice={capability:out.modelChoice.capability};
  if (out.modelChoice || out.replayed || out.handoffPreflight || !route?.ok)
    delete brief.creativeContext;
  // A stopped step must not look like a ready-to-submit provider request.
  if (out.modelChoice || out.warningReview || out.gateRequired?.enforced || !route?.ok ||
      out.reserveError || out.replayed || out.activeOrders?.length || out.handoffPreflight)
    delete brief.request;
  return brief;
}

function slimEditOutput(output) {
  if (!output || typeof output !== 'object') return output;
  const { captionLayout, lyrics, check, ...rest } = output;
  const out = { ...rest };
  if (Array.isArray(captionLayout)) out.captionLayoutCount = captionLayout.length;
  if (lyrics && typeof lyrics === 'object') {
    const { anchors, ...lyricsRest } = lyrics;
    out.lyrics = Array.isArray(anchors) ? { ...lyricsRest, anchorCount: anchors.length } : lyrics;
  }
  if (check && typeof check === 'object') {
    const { intervals, ...checkRest } = check;
    out.check = Array.isArray(intervals) ? { ...checkRest, intervalCount: intervals.length } : check;
  }
  return out;
}

function slimEditOverlay(overlay) {
  if (!overlay || typeof overlay !== 'object') return { overlay, omitted: false };
  let omitted = false;
  const out = { ...overlay };
  for (const field of ['html', 'code', 'source']) {
    if (typeof out[field] === 'string' && out[field].length > 256) {
      out[`${field}Bytes`] = out[field].length;
      delete out[field];
      omitted = true;
    }
  }
  if (out.spec && typeof out.spec === 'object') {
    const spec = { ...out.spec };
    for (const field of ['html', 'code', 'source']) {
      if (typeof spec[field] === 'string' && spec[field].length > 256) {
        spec[`${field}Bytes`] = spec[field].length;
        delete spec[field];
        omitted = true;
      }
    }
    if (omitted) spec.htmlOmitted = true;
    out.spec = spec;
  }
  return { overlay: out, omitted };
}

function slimEditView(body, args = {}) {
  const out = { ...body };
  let overlayHtmlOmitted = false;
  if (out.plan && typeof out.plan === 'object' && Array.isArray(out.plan.motionOverlays) && out.plan.motionOverlays.length) {
    const motionOverlays = out.plan.motionOverlays.map(ov => {
      const r = slimEditOverlay(ov);
      if (r.omitted) overlayHtmlOmitted = true;
      return r.overlay;
    });
    out.plan = { ...out.plan, motionOverlays };
  }
  if (Array.isArray(out.outputs) && out.outputs.length) {
    out.outputs = out.outputs.map(slimEditOutput);
  }
  if (out.output && typeof out.output === 'object') {
    out.output = slimEditOutput(out.output);
  }
  const op = args.cutPlan?.op;
  if (Array.isArray(out.trashedOutputs) && !['trash_outputs', 'restore_outputs'].includes(op)) {
    out.trashedOutputCount = out.trashedOutputs.length;
    delete out.trashedOutputs;
  }
  if (Array.isArray(out.history) && out.history.length > 10) {
    out.historyCount = out.history.length;
    out.history = out.history.slice(-5);
  }
  if (overlayHtmlOmitted) {
    out.overlayHtmlOmitted = true;
    out.expandOverlays = 'compose_episode(action="edit", cutPlan={op:"read", scope:"overlays", id, includeHtml:true})';
  }
  return out;
}

const LEAN_EDIT_OPS = new Set([
  'rough', 'repair', 'patch', 'undo', 'redo', 'pauses', 'cutLines', 'editLine',
  'transcribe', 'variants', 'adopt', 'highlight', 'assemble', 'polish', 'intent',
  'story', 'recut', 'relink', 'join', 'backdrop', 'cancel', 'beat_sync', 'loudness', 'lyrics', 'note',
  'promo', 'narration', 'score'
]);

export function compactMcpBody(toolName, args = {}, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;

  if (body.mode === 'edit' && toolName === 'compose_episode' && args.includeDetails !== true && args.cutPlan?.op === 'render' && body.plan) {
    const { projectId, mode, revision, duration, job, output, guidance } = body;
    const finalOutput = output ?? (job?.state === 'done' && Array.isArray(body.outputs)
      ? (body.outputs.find(o => o.id === job.id) ?? body.outputs.at(-1))
      : undefined);
    return {
      projectId, mode, revision, duration, clipCount: body.plan.clips.length,
      ...(finalOutput ? { output: slimEditOutput(finalOutput) } : {}),
      ...(job ? { job } : {}),
      guidance
    };
  }
  if (body.mode === 'edit' && body.qcBatch && args.cutPlan?.op === 'batch_qc' && args.includeDetails !== true) {
    const { projectId, mode, revision, qcBatch, job, guidance } = body;
    return { projectId, mode, revision, qcBatch, job, guidance };
  }
  if (body.mode === 'edit' && body.plan && toolName === 'compose_episode' && args.includeDetails !== true &&
      LEAN_EDIT_OPS.has(args.cutPlan?.op)) {
    const { projectId, mode, revision, duration, canUndo, canRedo, guidance } = body;
    return {
      projectId, mode, revision, duration, canUndo, canRedo, clipCount: body.plan.clips.length,
      ...(body.learning && { learning: body.learning }),
      ...(body.plan.subtitle && { subtitleMode: body.plan.subtitleMode ?? 'fixed' }),
      ...(body.reused && { reused: true, output: slimEditOutput(body.output), recutResults: body.recutResults }),
      ...(body.comparison && { batch: body.batch, comparison: body.comparison }),
      ...(body.pauses && { pauses: body.pauses }),
      ...(body.relink && { relink: body.relink }),
      ...(body.join && { join: body.join }),
      ...(body.lineEdit && { lineEdit: body.lineEdit }),
      ...(body.beatSync && { beatSync: body.beatSync }),
      ...(body.loudness && { loudness: body.loudness }),
      ...(body.note && { note: body.note }),
      ...(body.motion && { motion: body.motion }),
      ...(body.mv && { mv: body.mv }),
      ...(body.ad && { ad: body.ad }),
      ...(body.directed && { directed: body.directed }),
      ...(body.warnings?.length && { warnings: body.warnings }),
      ...((body.job && (body.job.state === 'running' || body.job.state === 'done' || body.job.state === 'failed' || args.cutPlan.op === 'repair')) && { job: body.job }),
      guidance
    };
  }
  if (body.mode === 'edit') return args.includeDetails === true ? body : slimEditView(body, args);
  if (toolName === 'get_plan' && args.includeSteps === false) return planBrief(body, args);

  if (WRITE_TOOLS.has(toolName)) {
    const { value: _v, text: _t, content: _c, ...rest } = body;
    if (rest.checks) rest.checks = slimChecks(rest.checks, { collapseAdvisory: args.includeWarnings !== true });
    return rest;
  }

  if (toolName === 'get_content' || toolName === 'inspect_stage') {
    const out = { ...body };
    if (out.checks && !Array.isArray(out.checks)) {
      out.checks = slimChecks(out.checks, { collapseAdvisory: toolName === 'inspect_stage' && args.includeWarnings !== true });
    }
    if (toolName === 'inspect_stage' && out.storyboardGridPlan) {
      out.storyboardGridPlan = slimGridPlan(out.storyboardGridPlan, { includeFacts: args.includeFacts === true });
    }
    if (toolName === 'get_content' && args.includeAllRevisions !== true && Array.isArray(out.revisions) && out.revisions.length > 4) {
      const keep = new Set();
      for (const r of out.revisions) {
        if (r.state === 'accepted' || r.state === 'candidate') keep.add(r.id);
      }
      const tailNonActive = out.revisions.filter(r => !keep.has(r.id)).slice(-2);
      for (const r of tailNonActive) keep.add(r.id);
      const slimmed = out.revisions.filter(r => keep.has(r.id));
      if (slimmed.length < out.revisions.length) {
        out.revisionsTruncated = out.revisions.length;
        out.revisions = slimmed;
      }
    }
    if (out.accepted?.value?.shots) {
      out.accepted = { ...out.accepted, value: { ...out.accepted.value, shots: out.accepted.value.shots.map(pruneEmpty) } };
    }
    if (out.candidate?.value?.shots) {
      out.candidate = { ...out.candidate, value: { ...out.candidate.value, shots: out.candidate.value.shots.map(pruneEmpty) } };
    }
    if (out.value?.shots) {
      out.value = { ...out.value, shots: out.value.shots.map(pruneEmpty) };
    }
    return out;
  }

  if (toolName === 'get_writing_guide') {
    if (body.unchanged) return body;
    if (args.mode === 'delta' || body.mode === 'delta' || args.includeStatic === false) {
      return pruneEmpty({
        kind: body.kind,
        title: body.title,
        manualRef: body.manualRef,
        staticGuideHash: body.staticGuideHash,
        guideDigest: body.guideDigest,
        staticUnchanged: body.staticUnchanged,
        directorKey: body.directorKey,
        directorUnchanged: body.directorUnchanged,
        musicTimeline: body.musicTimeline,
        mode: 'delta',
        dynamicInstructions: body.dynamicInstructions,
        situationalInstructions: body.situationalInstructions,
        situationalTopics: body.situationalTopics,
        craftAdvice: body.craftAdvice,
        productionPolicies: body.productionPolicies?.rules ? { rules: body.productionPolicies.rules } : body.productionPolicies,
        preferences: body.preferences,
        preferencePriority: body.preferencePriority,
        preferenceKey: body.preferenceKey,
        storyContext: body.storyContext,
        shotSlice: body.shotSlice,
        guidance: body.guidance,
        ...(body.manualRef && { staticHint: `静态规范见手册 ${body.manualRef}（staticGuideHash=${body.staticGuideHash || ''}）；仅在首次接触该工种、校验报错或 hash 变化时按需查单节，勿在主会话全量通读多份手册；确需内联全量传 includeStatic=true。` })
      });
    }
    const out = { ...body };
    if (typeof out.instructions === 'string' && out.rules) delete out.rules;
    delete out.dynamicInstructions;
    delete out.situationalInstructions;
    if (args.includeSchema === false) delete out.outputSchema;
    else if (out.outputSchema && !args.includeSchemaDescriptions) {
      out.outputSchema = stripSchemaDescriptions(out.outputSchema, args.includeContinuitySchema !== true);
    }
    if (args.includeExample === false) delete out.example;
    else if (out.kind === 'director' && out.example && !args.includeFullExample) {
      out.example = slimDirectorExample(out.example);
    }
    if (out.productionPolicies?.rules && Object.keys(out.productionPolicies).length > 1 && !args.includePolicyMeta) {
      out.productionPolicies = { rules: out.productionPolicies.rules };
    }
    return out;
  }

  if (toolName === 'manage_project') {
    if (args.action === 'routing') return slimRouting(body, args.includeCatalogs === true);
    if (args.action === 'originals' && Array.isArray(body.originals)) {
      const mode = args.mode ?? 'list';
      if (mode === 'full') return body;
      return {
        ...body,
        originals: body.originals.map(o => {
          const { text, ...meta } = o;
          if (mode === 'episode' && args.episode != null && typeof text === 'string') {
            const ep = originalEpisodes(text).find(e => e.no === Number(args.episode));
            return { ...meta, episodeExcerpt: ep?.text ?? text.slice(0, 800) };
          }
          return meta;
        })
      };
    }
    if (args.action === 'kickoff_inspect' || args.action === 'kickoff_apply') {
      const out = { ...body };
      if (out.policies) delete out.defaults;
      if (out.routing) out.routing = slimRouting(out.routing, args.includeCatalogs === true);
      if (args.includeDetails !== true) {
        // visualPreviews carries base64 data URIs for the workbench UI (~175 KB); never feed them to LLM text context.
        delete out.visualPreviews;
        if (Array.isArray(out.assets) && out.assets.length) {
          out.assets = out.assets.map(a => pruneEmpty({
            name: a?.name,
            type: a?.type,
            hasPortrait: Boolean(a?.hasPortrait || a?.portrait || a?.uses?.portrait?.accepted),
            hasVoice: Boolean(a?.hasVoice || a?.voiceSample || a?.uses?.voice_sample?.accepted)
          }));
        }
      }
      if (args.action === 'kickoff_apply') {
        delete out.presets;
        delete out.allowedMediaDirs;
        if (out.repair?.ffmpegReady) delete out.repair;
      } else if (Array.isArray(out.presets)) {
        out.presets = out.presets.map(({ policies: _p, shotOptions: _so, automationOptions: _ao, ...p }) => p);
      }
      return out;
    }
    return body;
  }

  if (args.includeDetails === true && ['get_media', 'attach_media', 'record_generation', 'record_review', 'inspect_review_media', 'production_plan'].includes(toolName)) return body;

  if (toolName === 'compose_episode' && args.action === 'status' && args.includeDetails !== true && body.slots)
    return deliveryBrief(body);

  if (toolName === 'compose_episode' && args.includeDetails !== true &&
      [undefined,'compose','viewer_cut'].includes(args.action) && (body.render || body.media)) {
    const {render,media,srt,...out} = body;
    if (render) {
      const {media:rendered,progress,...status} = render;
      out.render = { ...status,...(render.state === 'running' && {progress}) };
    } else if (render === null) out.render = null;
    if (media) {
      const {duration,subtitles,storyboardRevision,viewerPlan} = media.inputs ?? {};
      out.media = { ...slimMedia(media),duration,subtitles,storyboardRevision,viewerPlan };
    }
    return out;
  }

  if (toolName === 'get_media') {
    if (body.workerPacket) return body;
    if (body.videoTrace && args.includeDetails === false)
      return {...body,videoTrace:videoTraceBrief(body.videoTrace)};
    const scope = args.scope ?? (args.shot != null ? 'shot' : args.episode != null ? 'episode' : 'asset');
    if (scope === 'episode' && Array.isArray(body.shots)) {
      const first = body.shots[0];
      const out = { ...body };
      if (first?.shotOptions !== undefined) out.shotOptions = first.shotOptions;
      if (first?.firstFramePolicy !== undefined) out.firstFramePolicy = first.firstFramePolicy;
      if (first?.previzPolicy !== undefined) out.previzPolicy = first.previzPolicy;
      const routeBlocked = Boolean(body.routes && Object.values(body.routes).some(r => r && !r.ok));
      out.shots = body.shots.map(s => {
        const { shotOptions: _so, firstFramePolicy: _ff, previzPolicy: _pp, folder: _fl, uses, ...rest } = s;
        if (!uses) return pruneEmpty(rest);
        const slimUses = {};
        for (const [u, slot] of Object.entries(uses)) {
          const c = slimOverviewSlot(slot, routeBlocked);
          const hasData = c && (c.accepted || c.versions?.length || c.generations?.length || c.waiting || c.totalOrders || c.hiddenVersions || c.budget);
          if (hasData) slimUses[u] = c;
        }
        return { ...pruneEmpty(rest), uses: slimUses };
      });
      return out;
    }
    if (scope === 'asset' && Array.isArray(body.assets)) {
      const waitingConfig = {};
      const assets = body.assets.map(a => {
        if (!a.uses) return a;
        const slimUses = {};
        for (const [u, slot] of Object.entries(a.uses)) {
          if (!args.includeDetails && slot?.waiting?.reason === 'waiting_config' && !waitingConfig[u]) waitingConfig[u] = slot.waiting;
          const c = slimOverviewSlot(slot, !args.includeDetails);
          const hasData = c && (c.accepted || c.versions?.length || c.generations?.length || c.waiting || c.totalOrders || c.hiddenVersions);
          if (hasData) slimUses[u] = c;
        }
        return Object.keys(slimUses).length ? { ...a, uses: slimUses } : { name: a.name, type: a.type };
      });
      return { ...body, assets, ...(!args.includeDetails && Object.keys(waitingConfig).length ? { waitingConfig } : {}) };
    }
    if (scope === 'shot') {
      const out = { ...body };
      if (out.uses) out.uses = Object.fromEntries(Object.entries(out.uses).map(([k, v]) => [k, slimSlot(v)]));
      if (out.shot) out.shot = pruneEmpty(out.shot);
      if (out.previz && !out.previz.still && !out.previz.video && !args.includePrevizKit) delete out.previz;
      return out;
    }
    return body;
  }

  if (toolName === 'inspect_review_media') {
    const out = { ...body };
    const spec = body.context?.directorGuidelines;
    if (spec && args.includeGuidelines !== true) {
      const { brief, characterDirection, ...visual } = spec;
      const slot = parseSlot(body.media?.slot);
      const characters = slot?.scope === 'asset'
        ? characterDirection?.filter(c => c.name === slot.name)
        : characterDirection;
      if (characters?.length) visual.characterDirection = characters;
      const guidelinesDigest = createHash('sha256')
        .update(JSON.stringify(visual))
        .digest('hex').slice(0, 16);
      out.guidelinesDigest = guidelinesDigest;
      if (args.knownGuidelinesDigest && args.knownGuidelinesDigest === guidelinesDigest) {
        const { directorGuidelines: _dg, ...ctxRest } = body.context;
        out.context = ctxRest;
        out.guidelinesUnchanged = true;
      } else {
        out.context = { ...body.context, directorGuidelines: visual };
      }
    }
    if (out.perception && typeof out.perception === 'object') {
      const p = { ...out.perception };
      if (p.selection) {
        const { alternatives, ...selection } = p.selection;
        p.selection = selection;
      }
      if (!p.cachedHit && !p.finding && !p.jobKey && !p.error) {
        delete p.finding;
        delete p.compareFindingId;
        delete p.cachedHit;
        delete p.sameMediaSha256;
        delete p.cacheKey;
        if (p.clocks && Object.values(p.clocks).every(r => Array.isArray(r) && r[0] === 0 && r[1] === 0)) delete p.clocks;
        if (p.budget?.used) p.budget = { used: p.budget.used };
        if (body.media?.kind === 'image') delete p.excerpt;
      }
      out.perception = p;
    }
    if (body.media?.kind === 'image' && out.report?.video) {
      const { codec, width, height } = out.report.video;
      out.report = pruneEmpty({ video: pruneEmpty({ codec, width, height }) });
    }
    if (Array.isArray(body.reviews)) out.reviews = body.reviews.slice(-1).map(slimReview);
    if (args.evidence === 'followup') {
      delete out.reviews;
      if (out.report) {
        const { video: _v, ...rep } = out.report;
        out.report = rep;
      }
    }
    if (args.compactFrames || !args.includeThresholds) delete out.thresholds;
    if (body.checklist) {
      const checklistDigest = createHash('sha256')
        .update(JSON.stringify([body.kit ?? null, body.checklist, body.machineRules ?? null]))
        .digest('hex').slice(0, 16);
      out.checklistDigest = checklistDigest;
      if (args.knownChecklistDigest && args.knownChecklistDigest === checklistDigest && args.includeRubric !== true) {
        delete out.checklist;
        delete out.machineRules;
        out.checklistUnchanged = true;
      }
    }
    if (args.compactFrames && Array.isArray(out.frames)) {
      const dirs = [...new Set(out.frames.map(f => f?.path ? path.dirname(f.path) : null).filter(Boolean))];
      if (dirs.length === 1) {
        out.frameDirectory = dirs[0];
        out.frames = out.frames.map(({ url: _u, path: p, ...f }) => ({ ...f, ...(p ? { file: path.basename(p) } : {}) }));
      } else {
        out.frames = out.frames.map(({ url: _u, ...f }) => f);
      }
    }
    return out;
  }

  if (toolName === 'prepare_generation') {
    const out = { ...body };
    if (body.preferenceKey && args.knownPreferenceKey === body.preferenceKey) {
      delete out.preferences;
      delete out.preferencePriority;
      out.preferencesUnchanged = true;
    }
    if (out.creativeContext && typeof out.creativeContext === 'object' && args.includeDetails !== true) {
      const { scene, layout, sceneProps, ...shotSpecific } = out.creativeContext;
      if (layout || sceneProps) {
        const creativeDigest = createHash('sha256')
          .update(JSON.stringify({ scene: scene ?? null, layout: layout ?? null, sceneProps: sceneProps ?? null }))
          .digest('hex').slice(0, 16);
        out.creativeDigest = creativeDigest;
        if (args.knownCreativeDigest && args.knownCreativeDigest === creativeDigest) {
          out.creativeContext = pruneEmpty({ ...shotSpecific, ...(scene ? { scene } : {}), sceneContextUnchanged: true });
        }
      }
    }
    const g = body.reservation?.generation;
    if (g) out.reservation = { id: g.id, state: g.state, ...(g.jobId ? { jobId: g.jobId } : {}) };
    if (args.use === 'next' && args.includeDetails !== true) return nextShotBrief(out);
    if (args.includeDetails !== true && args.autoReserve === true && body.reserved === true &&
        body.use === 'video' && body.generationId && !body.replayed && !body.handoffPreflight)
      return { ...nextShotBrief(out), reservation: out.reservation };
    if (args.includeDetails !== true) {
      for (const k of ['asset', 'budget', 'waiting']) {
        if (out[k] === null) delete out[k];
      }
      if (out.previzDecision?.mode === 'disabled' && !out.previzDecision.usingReference) {
        delete out.previzDecision;
      }
      if (out.shotTier && !out.localRenderCall) {
        delete out.shotTier;
      }
      if (out.guidance?.message && out.next) {
        delete out.next;
      }
      for (const k of ['activeOrders', 'framingWarnings', 'activeRedlines']) {
        if (Array.isArray(out[k]) && !out[k].length) delete out[k];
      }
      if (out.route?.ok && out.route.route && (out.route.model || out.route.call?.steps || out.route.call?.ifMissing)) {
        const { model: _m, ...routeRest } = out.route;
        if (routeRest.call && (routeRest.call.steps || routeRest.call.ifMissing)) {
          const { steps: _s, ifMissing: _im, ...callRest } = routeRest.call;
          routeRest.call = callRest;
        }
        out.route = routeRest;
      }
    }
    return out;
  }

  if (toolName === 'record_generation' && body.generation) {
    return { ...body, generation: slimOrder(body.generation) };
  }

  if (toolName === 'record_review' || toolName === 'attach_media') {
    const out = { ...body };
    if (body.media) out.media = pruneEmpty(slimMedia(body.media));
    if (body.review) out.review = slimReview(body.review);
    if (toolName === 'record_review' && body.actionGap) {
      // The recorded gap identifies the evidence and target independently of UI text.
      delete out.minimalRepairPatch;
      delete out.repair;
    }
    if (toolName === 'record_review' && (body.trimPreview || body.splicePreview || body.reusable || body.activeOrders)) {
      delete out.next;
      delete out.localRepairHint;
      if (body.trimPreview || body.splicePreview || body.activeOrders) delete out.repair;
    }
    if (toolName === 'attach_media' && args.handoffOnly === true && args.includeDetails !== true && body.inspection) {
      const ins = body.inspection;
      out.inspection = pruneEmpty({
        handoffOnly: true,
        ...(body.reviewHandoffFile ? { handoffFile: body.reviewHandoffFile } : {}),
        ...(ins.contactSheet?.path ? { contactSheet: ins.contactSheet.path } : {}),
        ...(ins.reviewImage?.path ? { reviewImage: ins.reviewImage.path } : {}),
        ...(ins.shortCircuit ? { shortCircuit: true, blockingFindings: ins.blockingFindings } : {}),
        ...(Array.isArray(ins.findings) && ins.findings.length ? { findings: ins.findings } : {}),
        ...(ins.suggestedLocalRepair ? { suggestedLocalRepair: ins.suggestedLocalRepair } : {})
      });
    } else if (body.inspection?.perception?.jobKey && args.dispatchPerception === true) {
      const {jobKey,jobPhase,previousMediaId,selection} = body.inspection.perception;
      out.inspection = {perception:{jobKey,jobPhase,previousMediaId,model:selection?.route?.modelId},
        findings:body.inspection.findings, suggestedLocalRepair:body.inspection.suggestedLocalRepair};
      delete out.next;
    } else if (body.inspection) {
      const { media, machineRules, projectId: _pid, fileLocation: _fl, kit: _kit, ...inspection } =
        compactMcpBody('inspect_review_media', args, body.inspection);
      if (Array.isArray(inspection.findings) && !inspection.findings.length) delete inspection.findings;
      if (Array.isArray(inspection.frames) && !inspection.frames.length) delete inspection.frames;
      // The inline inspection is also used for blind review. Keep the real file path.
      if (media?.path && out.media) out.media = { ...out.media, path: media.path };
      out.inspection = inspection;
    }
    return out;
  }

  if (toolName === 'production_plan' && args.includeDetails !== true) {
    const out = { ...body };
    delete out.events;
    delete out.cost;
    if (out.plan && typeof out.plan === 'object') {
      const { created: _c, createdBy: _cb, started: _s, startedBy: _sb, updated: _u, templateLabel: _tl, spec, ...planRest } = out.plan;
      const slimSpec = spec && typeof spec === 'object'
        ? (Array.isArray(out.steps) && out.steps.length ? (({ shotIds: _si, ...sp }) => pruneEmpty(sp))(spec) : pruneEmpty(spec))
        : spec;
      out.plan = pruneEmpty({ ...planRest, ...(slimSpec ? { spec: slimSpec } : {}) });
    }
    delete out.frameBatches;
    delete out.reviewBatches;
    if (Array.isArray(out.steps)) {
      out.steps = out.steps.map(s => {
        const id = s.key?.startsWith('shot:') ? s.key.slice(5) : s.key;
        if (s.state === 'done') {
          return pruneEmpty({
            seq: s.seq,
            ...(id ? { id } : {}),
            state: 'done',
            orders: s.orders,
            ...(s.video ? { video: s.video } : {})
          });
        }
        return pruneEmpty({
          seq: s.seq,
          ...(id ? { id } : {}),
          state: s.state,
          orders: s.orders,
          ...(s.budget && s.budget.remaining <= 2 ? { remaining: s.budget.remaining } : {}),
          ...(s.route ? { route: s.route } : {}),
          ...(s.video ? { video: s.video } : {}),
          ...(s.pendingImages ? { pendingImages: s.pendingImages } : {})
        });
      });
    }
    if (out.motionComic && typeof out.motionComic === 'object') {
      const mc = { ...out.motionComic };
      if (Array.isArray(mc.routes)) {
        mc.routes = mc.routes.map(r => pruneEmpty({
          seq: r.seq, id: r.id, route: r.route,
          motionPreset: r.motionPreset, frameId: r.frameId, voiceId: r.voiceId
        }));
      }
      if (mc.sheets && Array.isArray(mc.sheets.comparisons)) {
        const flagged = mc.sheets.comparisons.filter(c => Array.isArray(c.flags) && c.flags.length > 0);
        mc.sheets = { ...mc.sheets, comparisons: flagged };
      }
      out.motionComic = mc;
    }
    if (Array.isArray(out.parallelNext) && out.parallelNext.length > 1) {
      out.parallelNext = out.parallelNext.map(({ action, shot, seq, use, mediaId, generationId, jobId, asset, needsPreviz, key }) =>
        pruneEmpty({ action, shot, seq, use, mediaId, generationId, jobId, asset, needsPreviz, key }));
    }
    if (out.runner && typeof out.runner === 'object') {
      out.runner = pruneEmpty({
        mode: out.runner.mode,
        available: out.runner.available,
        ...(out.runner.enabled ? { enabled: true, taskId: out.runner.taskId } : {}),
        ...(out.runner.activeWorkers ? { activeWorkers: out.runner.activeWorkers } : {}),
        ...(out.runner.error ? { error: out.runner.error, errorCode: out.runner.errorCode } : {})
      });
    }
    if (out.preShootChecks?.audit && !out.preShootChecks.audit.changes?.length && !out.preShootChecks.audit.needsViewingCount) {
      const { pendingCount, baseline } = out.preShootChecks.audit;
      out.preShootChecks = { ...out.preShootChecks, audit: pruneEmpty({ pendingCount, baseline }) };
    }
    const gMsg = typeof out.guidance?.message === 'string' ? out.guidance.message : '';
    if (gMsg) {
      if (out.next?.instruction && gMsg.includes(out.next.instruction)) {
        const { instruction: _inst, ...nextRest } = out.next;
        out.next = nextRest;
      }
      if (out.status?.message && (gMsg.includes(out.status.message) || (body.next?.instruction && out.status.message.includes(body.next.instruction)))) {
        const { message: _sm, ...statusRest } = out.status;
        out.status = statusRest;
      }
    }
    const planParts = [out.steps ?? null, out.motionComic ?? null, out.preShootChecks ?? null, out.estimate ?? null];
    if (planParts.some(Boolean)) {
      const planDigest = createHash('sha256').update(JSON.stringify(planParts)).digest('hex').slice(0, 16);
      out.planDigest = planDigest;
      if (args.knownPlanDigest && args.knownPlanDigest === planDigest) {
        if (Array.isArray(out.steps)) {
          const done = out.steps.filter(s => s.state === 'done').length;
          out.stepsSummary = `${done}/${out.steps.length}`;
        }
        delete out.steps;
        delete out.motionComic;
        delete out.preShootChecks;
        delete out.estimate;
        out.planSnapshotUnchanged = true;
      }
    }
    return out;
  }

  if (toolName === 'manage_tasks' && args.action === 'claim' && body.context && args.contextMode !== 'full') {
    const { inputContent, related, ...ctxRest } = body.context;
    let parsed = inputContent; if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed); } catch {} }
    const shotCount = Array.isArray(parsed?.shots) ? parsed.shots.length : undefined;
    const relatedManifest = related && typeof related === 'object'
      ? Object.fromEntries(Object.entries(related).map(([k, v]) => [k, v?.id ?? (v ? true : null)]))
      : undefined;
    return {
      ...body,
      context: pruneEmpty({
        ...ctxRest,
        contextMode: 'manifest',
        ...(shotCount != null && { inputSummary: { shotCount } }),
        ...(relatedManifest && { relatedManifest })
      })
    };
  }

  return body;
}
