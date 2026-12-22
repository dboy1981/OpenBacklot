// Declarative local batch execution for Video Studio edit projects.
// Runs deterministic steps sequentially in-process with automatic revision chaining,
// inline async job waiting, and compact summary reporting—zero intermediate LLM turns.
import { ProjectError } from '../../packages/project/index.js';

const need = (ok, msg, code = 'INVALID') => { if (!ok) throw new ProjectError(code, msg); };

export const PIPELINE_MAX_STEPS = 12;
export const PIPELINE_MAX_WAIT_MS = 180000;
export const STEP_MAX_WAIT_MS = 120000;

const ALLOWED_OPS = new Set([
  // Mutating timeline & media ops
  'import', 'patch', 'rough', 'save', 'undo', 'redo',
  'loudness', 'beat_sync', 'pauses', 'cutLines', 'editLine',
  'relink', 'remove_assets', 'restore', 'library', 'note',
  'motion', 'webMotion', 'narration', 'score', 'promo', 'lyrics',
  // Async render / generation / QC ops
  'render', 'transcribe', 'batch_qc', 'repair', 'polish',
  'assemble', 'highlight', 'variants', 'story', 'recut',
  'mv', 'ad', 'direct',
  // Read-only verification & inspection ops
  'read', 'mix_audit', 'contact_sheet', 'seam', 'sample', 'beats',
  'effects_catalog', 'listen', 'script', 'captions'
]);

const ASYNC_OPS = new Set([
  'render', 'transcribe', 'batch_qc', 'repair', 'polish',
  'assemble', 'highlight', 'variants', 'story', 'recut',
  'mv', 'ad', 'direct', 'promo', 'narration', 'score', 'lyrics'
]);

const OUTPUT_CONSUMER_OPS = new Set(['mix_audit', 'contact_sheet', 'seam', 'sample']);

function briefOutput(o) {
  if (!o || typeof o !== 'object') return undefined;
  return {
    id: o.id,
    revision: o.revision,
    mode: o.mode,
    duration: o.duration,
    file: o.file,
    ...(o.variant ? { candidate: true } : {})
  };
}

function summarizeStepResult(op, res) {
  const info = {};
  if (res?.reused) info.reused = true;
  if (res?.output) info.output = briefOutput(res.output);
  else if (res?.job?.state === 'done' && Array.isArray(res.outputs) && res.outputs.length) {
    const matched = res.outputs.find(o => o.id === res.job.id) ?? res.outputs.at(-1);
    if (matched) info.output = briefOutput(matched);
  }
  if (res?.job) {
    info.job = {
      id: res.job.id,
      kind: res.job.kind,
      state: res.job.state,
      step: res.job.step,
      ...(res.job.results ? { results: res.job.results.slice(0, 6) } : {}),
      ...(res.job.error ? { error: res.job.error, errorCode: res.job.errorCode } : {})
    };
  }
  if (res?.loudness) info.loudness = res.loudness;
  if (res?.beatSync) info.beatSync = { bpm: res.beatSync.bpm, changed: res.beatSync.changed, adjustments: res.beatSync.adjustments?.length ?? 0 };
  if (res?.mixAudit) info.mixAudit = res.mixAudit;
  if (res?.contactSheet) info.contactSheet = { path: res.contactSheet.path, count: res.contactSheet.count, mode: res.contactSheet.mode };
  if (res?.motion) info.motion = res.motion;
  if (res?.pauses) info.pauses = res.pauses;
  if (res?.relink) info.relink = res.relink;
  if (res?.lineEdit) info.lineEdit = res.lineEdit;
  if (res?.qcBatch) info.qcBatch = { id: res.qcBatch.id, state: res.qcBatch.state, total: res.qcBatch.total, processed: res.qcBatch.processed, failed: res.qcBatch.failed };
  if (op === 'import' && Array.isArray(res?.assets)) info.assetCount = res.assets.length;
  if (op === 'read' && res?.brief) info.duration = res.duration;
  return info;
}

export function validatePipelineSpec(spec) {
  need(Array.isArray(spec.steps) && spec.steps.length >= 1 && spec.steps.length <= PIPELINE_MAX_STEPS,
    `pipeline.steps 须为 1–${PIPELINE_MAX_STEPS} 项数组`);
  const waitMs = spec.waitMs ?? 120000;
  need(Number.isInteger(waitMs) && waitMs >= 0 && waitMs <= PIPELINE_MAX_WAIT_MS,
    `pipeline.waitMs 应为 0–${PIPELINE_MAX_WAIT_MS} 毫秒`);
  for (let i = 0; i < spec.steps.length; i++) {
    const step = spec.steps[i];
    need(step && typeof step === 'object' && !Array.isArray(step), `pipeline 第 ${i + 1} 步应为对象`);
    need(typeof step.op === 'string' && ALLOWED_OPS.has(step.op),
      `pipeline 第 ${i + 1} 步不支持操作 "${String(step.op ?? '')}"`);
    if (step.waitMs !== undefined) {
      need(Number.isInteger(step.waitMs) && step.waitMs >= 0 && step.waitMs <= STEP_MAX_WAIT_MS,
        `pipeline 第 ${i + 1} 步 waitMs 应为 0–${STEP_MAX_WAIT_MS} 毫秒`);
    }
    if (step.mode !== undefined) {
      need(['preview', 'final'].includes(step.mode), `pipeline 第 ${i + 1} 步 mode 须为 preview 或 final`);
    }
  }
  return { steps: spec.steps, waitMs };
}

export async function runEditPipeline({ projectId, s, spec, mode = 'preview', reload, invoke, brief }) {
  const { steps, waitMs: totalWaitBudget } = validatePipelineSpec(spec);
  let remainingBudget = totalWaitBudget;
  let lastOutput = null;
  let lastJob = null;
  const trace = [];
  const startedAt = Date.now();

  for (let i = 0; i < steps.length; i++) {
    const rawStep = steps[i];
    const { mode: stepModeOverride, ...stepPlan } = rawStep;
    const stepMode = stepModeOverride ?? mode;
    const cur = reload();
    const revisionBefore = cur.revision;

    // Auto-bind the most recently produced output for post-render verification steps when id is omitted.
    if (OUTPUT_CONSUMER_OPS.has(stepPlan.op) && stepPlan.id == null && lastOutput?.id) {
      stepPlan.id = lastOutput.id;
    }

    // Automatically pass remaining wait budget to async steps so the pipeline finishes locally.
    const isAsync = ASYNC_OPS.has(stepPlan.op) || (stepPlan.op === 'motion' && ['sequence', 'batch_update'].includes(stepPlan.action));
    if (isAsync && stepPlan.waitMs === undefined && remainingBudget > 0) {
      stepPlan.waitMs = Math.min(STEP_MAX_WAIT_MS, remainingBudget);
    }

    const t0 = Date.now();
    let res;
    try {
      res = await invoke(stepPlan, revisionBefore, stepMode);
    } catch (error) {
      if (i === 0) throw error;
      trace.push({
        index: i,
        op: stepPlan.op,
        state: 'failed',
        revisionBefore,
        revisionAfter: reload().revision,
        error: error.message,
        errorCode: error.code
      });
      const fresh = reload();
      return {
        ...brief(fresh),
        ...(lastOutput ? { output: lastOutput } : {}),
        pipeline: {
          state: 'failed',
          completedSteps: i,
          totalSteps: steps.length,
          failedAt: i,
          failedOp: stepPlan.op,
          error: error.message,
          errorCode: error.code,
          elapsedMs: Date.now() - startedAt,
          steps: trace
        }
      };
    }

    if (isAsync) {
      remainingBudget = Math.max(0, remainingBudget - (Date.now() - t0));
    }

    const after = reload();
    const summary = summarizeStepResult(stepPlan.op, res);
    if (summary.output) lastOutput = summary.output;
    if (summary.job) lastJob = summary.job;

    const jobState = res?.job?.state;
    if (jobState === 'running') {
      trace.push({ index: i, op: stepPlan.op, state: 'running', revisionBefore, revisionAfter: after.revision, ...summary });
      return {
        ...brief(after),
        ...(lastOutput ? { output: lastOutput } : {}),
        ...(lastJob ? { job: lastJob } : {}),
        pipeline: {
          state: 'running',
          completedSteps: i,
          totalSteps: steps.length,
          stoppedAt: i,
          remainingSteps: steps.length - i - 1,
          elapsedMs: Date.now() - startedAt,
          steps: trace
        }
      };
    }

    if (jobState === 'failed' || jobState === 'cancelled') {
      trace.push({
        index: i,
        op: stepPlan.op,
        state: jobState,
        revisionBefore,
        revisionAfter: after.revision,
        ...summary,
        error: res.job.error,
        errorCode: res.job.errorCode
      });
      return {
        ...brief(after),
        ...(lastOutput ? { output: lastOutput } : {}),
        ...(lastJob ? { job: lastJob } : {}),
        pipeline: {
          state: jobState,
          completedSteps: i,
          totalSteps: steps.length,
          failedAt: i,
          failedOp: stepPlan.op,
          error: res.job.error,
          errorCode: res.job.errorCode,
          elapsedMs: Date.now() - startedAt,
          steps: trace
        }
      };
    }

    trace.push({ index: i, op: stepPlan.op, state: 'done', revisionBefore, revisionAfter: after.revision, ...summary });
  }

  const fresh = reload();
  return {
    ...brief(fresh),
    ...(lastOutput ? { output: lastOutput } : {}),
    ...(lastJob ? { job: lastJob } : {}),
    pipeline: {
      state: 'done',
      completedSteps: steps.length,
      totalSteps: steps.length,
      elapsedMs: Date.now() - startedAt,
      steps: trace
    }
  };
}
