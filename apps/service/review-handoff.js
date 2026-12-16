import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { compactMcpBody } from './mcp-compact.js';
import { REVIEW_KIT_VERSION } from '../../packages/production/review-kit.js';

// The receipt belongs to one media version and one project state. A stale or missing cache is disposable.
const kit = 'review-handoff-v2:' + REVIEW_KIT_VERSION;
const fileFor = (project, id) => path.join(project.root, '.openbacklot', 'cache', 'reviews', id + '.json');

export function reviewTemplate(projectId, mediaId, keys, baseReviewId) {
  return { projectId, mediaId, ...(baseReviewId && {baseReviewId}),
    checks: Object.fromEntries(keys.map(key => [key, { conclusion: '', evidence: '' }])) };
}

export function saveReviewHandoff(project, inspection, seq) {
  if (project.latestEventSeq() !== seq || inspection.frames.some(f => !f.path)) return;
  const id = inspection.media.id;
  const file = fileFor(project, id);
  const tmp = file + '.' + randomUUID() + '.tmp';
  // The original inspection may have included a prior take or a cached verdict.
  const { reviews, calibration, next, perception, ...evidence } = inspection;
  evidence.reviewTemplate = reviewTemplate(inspection.projectId, id, Object.keys(inspection.checklist));
  const packet = compactMcpBody('inspect_review_media', { compactFrames: true, evidence: 'blind' }, evidence);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(tmp, JSON.stringify(packet));
    fs.renameSync(tmp, file);
    project.media.saveMeasurement(id, kit, { seq, root: project.root, paths: [inspection.media.path, ...inspection.frames.map(f => f.path)] });
  } finally { fs.rmSync(tmp, { force: true }); }
}

export function reviewHandoffInstruction(project, next) {
  if (next?.action !== 'review' || !next.mediaId) return next;
  const hit = project.media.measurement(next.mediaId, kit);
  const file = fileFor(project, next.mediaId);
  if (hit?.root !== project.root || hit.seq !== project.latestEventSeq() || !fs.existsSync(file) || !hit.paths.every(p => fs.existsSync(p))) return next;
  return { ...next, instruction: next.instruction + ' 本版初检交接文件：' + file + '。已有该回执可直接看片；新会话读取该文件，缺失时再初检。' };
}
