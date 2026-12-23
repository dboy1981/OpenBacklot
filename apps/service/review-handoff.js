import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { compactMcpBody } from './mcp-compact.js';
import { AESTHETIC_DIMENSIONS, REVIEW_KIT_VERSION } from '../../packages/production/review-kit.js';

// The receipt belongs to one media version and one project state. A stale or missing cache is disposable.
const kit = 'review-handoff-v3:' + REVIEW_KIT_VERSION;
const fileFor = (project, id) => path.join(project.root, '.openbacklot', 'cache', 'reviews', id + '.json');

export function reviewTemplate(projectId, mediaId, keys, baseReviewId) {
  return { projectId, mediaId, ...(baseReviewId && {baseReviewId}),
    checks: Object.fromEntries(keys.map(key => [key, { conclusion: '', evidence: '' }])) };
}

// Both the write receipt and a later inspection describe the same outstanding evidence.
export function pendingReviewTemplate(projectId, review, aestheticGate) {
  const missing = Object.keys(review.checks).filter(key => review.checks[key].conclusion === 'unverified');
  const template = reviewTemplate(projectId, review.media, missing, review.id);
  const blockers = review.findings.filter(f => f.level === 'block' && !review.overrides?.[f.id]);
  if (blockers.length) template.machineOverrides = Object.fromEntries(blockers.map(f => [f.id, '']));
  if (aestheticGate) {
    const scores = Object.keys(AESTHETIC_DIMENSIONS).filter(key => review.aesthetic?.scores?.[key] == null);
    if (scores.length) template.aestheticScores = Object.fromEntries(scores.map(key => [key, '']));
  }
  return template;
}

export function saveReviewHandoff(project, inspection, seq) {
  if (project.latestEventSeq() !== seq || inspection.frames.some(f => !f.path)) return null;
  const id = inspection.media.id;
  const file = fileFor(project, id);
  const tmp = file + '.' + randomUUID() + '.tmp';
  // The original inspection may have included a prior take or a cached verdict.
  const { reviews, calibration, next, perception, ...evidence } = inspection;
  if (evidence.context?.directorFocus) {
    const {directorFocus, ...context} = evidence.context;
    evidence.context = context;
  }
  evidence.reviewTemplate ??= reviewTemplate(inspection.projectId, id, Object.keys(inspection.checklist));
  const packet = compactMcpBody('inspect_review_media', { compactFrames: true, evidence: 'blind' }, evidence);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(tmp, JSON.stringify(packet));
    fs.renameSync(tmp, file);
    project.media.saveMeasurement(id, kit, { seq, root: project.root, paths: [inspection.media.path, ...(inspection.reviewImage ? [inspection.reviewImage.path] : []), ...inspection.frames.map(f => f.path)] });
    return file;
  } finally { fs.rmSync(tmp, { force: true }); }
}

export function reviewHandoffFile(project, mediaId) {
  if (!mediaId) return null;
  const hit = project.media.measurement(mediaId, kit);
  const file = fileFor(project, mediaId);
  if (hit?.root !== project.root || hit.seq !== project.latestEventSeq() || !fs.existsSync(file) || !hit.paths.every(p => fs.existsSync(p))) return null;
  return file;
}

export function reviewHandoffInstruction(project, next) {
  if (next?.action !== 'review' || !next.mediaId || next.evidence === 'followup') return next;
  const file = reviewHandoffFile(project, next.mediaId);
  if (!file) return next;
  return { ...next, inspectionFile: file, instruction: next.instruction + ' 本版初检交接文件见 next.inspectionFile。' };
}
