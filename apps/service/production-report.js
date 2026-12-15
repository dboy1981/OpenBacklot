// Local projections only. Build the export from allowlisted fields, never from a redacted copy of project data.
import { createHash } from 'node:crypto';
import { episodeSlot, ProjectError } from '../../packages/project/index.js';
import { APP_VERSION } from '../../packages/project/version.js';

const anonymousId = (kind, id) => createHash('sha256').update('ob-trial-v1/' + kind + '/' + id).digest('hex').slice(0,24);
const enumValue = (value, allowed) => allowed.includes(value) ? value : 'unknown';
const states = ['draft','running','paused','completed','cancelled','failed'];
const templates = ['prepare','episode','shots','delivery'];
const actions = new Set(['paused','cancelled','limits','confirm_sample','reject_sample','reopened','grant_shot']);
const numericFields = ['inputTokens','cachedInputTokens','outputTokens','paidAmount','requiredInterventions'];

export function validateObservation(input = {}) {
  const out = {};
  for (const key of numericFields) {
    const value = input?.[key];
    if (value == null || value === '') { out[key] = null; continue; }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER ||
        (key !== 'paidAmount' && !Number.isSafeInteger(value))) throw new ProjectError('INVALID', '请填写有效的非负用量，未知请留空');
    out[key] = value;
  }
  if (out.inputTokens != null && out.cachedInputTokens > out.inputTokens) throw new ProjectError('INVALID', '缓存输入不能超过总输入');
  const currency = input?.currency || null;
  if (currency !== null && !['CNY','USD','TWD','HKD','EUR','JPY','credits'].includes(currency)) throw new ProjectError('INVALID', '请选择有效的计价单位');
  if (out.paidAmount !== null && !currency) throw new ProjectError('INVALID', '实付金额须带单位');
  out.currency = out.paidAmount === null ? null : currency;
  out.neededHelpAtKickoff = input?.neededHelpAtKickoff ?? null;
  if (![null,true,false].includes(out.neededHelpAtKickoff)) throw new ProjectError('INVALID', '开拍求助须为是、否或未知');
  return out;
}

function generationCounts(rows) {
  const counts = { records: rows.length, withOrderId: 0, imageOrders: 0, videoOrders: 0, succeeded: 0, failed: 0, unknown: 0, reserved: 0, submitted: 0, released: 0 };
  const orders = new Set();
  for (const g of rows) {
    if (['succeeded','failed','unknown','reserved','submitted','released'].includes(g.state)) counts[g.state]++;
    if (!g.jobId) continue;
    const key = JSON.stringify([g.provider, g.jobId]);
    if (orders.has(key)) continue;
    orders.add(key);
    if (g.capability === 'image') counts.imageOrders++;
    if (g.capability === 'video') counts.videoOrders++;
  }
  counts.withOrderId = orders.size;
  return counts;
}

function deliveryEvidence(project, plan, versions) {
  // Include an explicitly linked historical final even if another plan later replaced it.
  const matching = versions.filter(v => v.inputs?.planId === plan.id || v.id === plan.spec.deliveryId);
  const final = matching.find(v => v.state === 'accepted') ?? matching.find(v => v.id === plan.spec.deliveryId) ?? matching.at(-1);
  if (!final) return null;
  const receipt = project.lineage.latestQcReceipt({ targetType: 'delivery', targetId: final.id });
  return {
    mediaId: final.id, version: final.number, state: enumValue(final.state, ['candidate','accepted','superseded','rejected','cleared']),
    seconds: Number.isFinite(final.inputs?.duration) ? final.inputs.duration : null,
    qc: receipt && receipt.fileDigest === final.digest ? enumValue(receipt.verdict, ['pass','fail','unknown']) : 'unknown'
  };
}

export function productionReport(project, now = Date.now()) {
  const plans = project.plans.plans();
  const byPlan = new Map();
  for (const g of project.media.reportGenerations()) {
    const id = g.planId;
    if (!byPlan.has(id)) byPlan.set(id, []);
    byPlan.get(id).push(g);
  }
  const versions = new Map();
  const local = plans.map(plan => {
    const episode = plan.spec.episode;
    if (Number.isSafeInteger(episode) && episode > 0 && !versions.has(episode)) {
      const slots = ['final','trial','preview'].map(use => project.media.listSlot(episodeSlot(episode, use)).versions);
      versions.set(episode, {finals: slots[0], playable: slots.flat()});
    }
    const cuts = versions.get(episode);
    const playableTimes = (cuts?.playable ?? []).filter(v => v.inputs?.planId === plan.id || v.id === plan.spec.deliveryId)
      .map(v => Date.parse(v.created)).filter(Number.isFinite);
    const firstPlayable = playableTimes.length ? Math.min(...playableTimes) : null;
    const events = project.plans.events(plan.id, -1).reverse();
    const initial = events.findIndex(e => ['running','chained'].includes(e.type));
    const observedControls = initial < 0 ? null : events.slice(initial + 1).filter(e =>
      e.actor?.startsWith('user:') && (actions.has(e.type) || e.type === 'running')).length;
    const observation = project.plans.reportObservation(plan.id);
    const terminal = ['completed','cancelled','failed'].includes(plan.state);
    const end = terminal ? events.filter(e => e.type === plan.state).at(-1)?.created : null;
    const elapsed = plan.started && (!terminal || end) ? (Number(end ? Date.parse(end) : now) - Date.parse(plan.started)) / 1000 : null;
    const evidence = deliveryEvidence(project, plan, cuts?.finals ?? []);
    let final = null, mediaId = null;
    if (evidence) {
      ({mediaId, ...final} = evidence);
      final.sampleId = anonymousId('final', mediaId);
    }
    const assessed = observation?.data?.blindReview;
    const blindReview = assessed?.mediaId && assessed.mediaId === mediaId ? assessed.result : null;
    const row = {
      sampleId: anonymousId('plan', plan.id),
      template: enumValue(plan.template, templates), state: enumValue(plan.state, states),
      started: Boolean(plan.started), elapsedSeconds: Number.isFinite(elapsed) ? Math.max(0, Math.round(elapsed)) : null,
      kickoffPageSeconds: events.find(e => e.type === 'kickoff-page-time')?.detail?.seconds ?? null,
      firstPlayableSeconds: plan.started && firstPlayable >= Date.parse(plan.started) && firstPlayable !== null ? Math.round((firstPlayable - Date.parse(plan.started)) / 1000) : null,
      shotCount: Array.isArray(plan.spec.shotIds) ? plan.spec.shotIds.length : null,
      observedUserControls: observedControls, degradedShots: new Set((plan.spec.degradedShots ?? []).map(s => s.shotId)).size,
      generations: generationCounts(byPlan.get(plan.id) ?? []),
      final, blindReview,
      selfReported: validateObservation(observation?.data)
    };
    return {planId: plan.id, title: plan.title, mediaId, episode: episode ?? null, revision: observation?.revision ?? 0, row};
  });
  const knownIds = new Set(plans.map(p => p.id));
  const unassignedGenerations = [...byPlan].reduce((n, [id, rows]) => n + (knownIds.has(id) ? 0 : rows.length), 0);
  return { local, summary: { schemaVersion: 1, reportingVersion: APP_VERSION, scope: 'all_project_plans', batchId: anonymousId('work', project.manifest.projectId),
    unassignedGenerations, runs: local.map(x => x.row) } };
}

// The assessor selects the exact displayed file. A later recut gets a fresh assessment.
export function saveObservation(project, input) {
  if (!input.data || typeof input.data !== 'object' || Array.isArray(input.data)) throw new ProjectError('INVALID', '缺少补录字段');
  const data = validateObservation(input.data);
  const assessment = input.data.blindReview ?? null;
  if (assessment !== null) {
    if (!['pass','fail'].includes(assessment) || typeof input.mediaId !== 'string') throw new ProjectError('INVALID', '请选择已评审的最终版');
    const plan = project.plans.plan(input.planId);
    if (!Number.isSafeInteger(plan.spec.episode)) throw new ProjectError('INVALID', '这张制作单没有分集成片');
    const cuts = project.media.listSlot(episodeSlot(plan.spec.episode,'final')).versions;
    if (deliveryEvidence(project, plan, cuts)?.mediaId !== input.mediaId) throw new ProjectError('CONFLICT', '最终版已变化，请重新打开报告');
    data.blindReview = {mediaId: input.mediaId, result: assessment};
  }
  return project.plans.saveReportObservation(input.planId, input.revision, data);
}
