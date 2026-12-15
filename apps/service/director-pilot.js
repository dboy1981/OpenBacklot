import { actionGap } from './action-gap.js';
import fs from 'node:fs';
import path from 'node:path';
import { createDefaultStageForShot, reviewStageGeometry } from '../../packages/production/stage-math.js';
import { planStageDirection } from '../../packages/production/stage-direction.js';

// A pilot suggestion is derived only from the bound board. Never treat a stage
// stored by sequence number as belonging to a different revision of that shot.
export function pilotDirection(project, episode, shot, ratio) {
  if (!shot || shot.code || shot.code_template || !shot.characters?.length || !Array.isArray(shot.characters)) return null;
  const saved = path.join(project.root, '.openbacklot/stages', 'E' + String(episode).padStart(3, '0') + '_S' + String(shot.seq).padStart(3, '0') + '.json');
  if (fs.existsSync(saved) || /3D 舞台空间锁定/.test(shot.video_prompt || '')) return null;
  const base = createDefaultStageForShot({ shot, episode, aspectRatio: ratio || '9:16' });
  const result = planStageDirection({ stage: base, shot });
  if (!result.ok || !result.events.length) return null;
  const geometry = reviewStageGeometry(result.stage);
  if (geometry.some(n => ['fail', 'error'].includes(n.severity))) return null;
  return {
    summary: result.summary.slice(0, 300),
    notes: [...result.notes.filter(n => !n.includes('保留已有备用机位')), ...geometry.map(n => n.message)].filter(Boolean).slice(0, 3)
  };
}

export function addPilotDirection(project, target, request) {
  if (!target.planId || target.use !== 'video' || request.referenceVideo || target.repairMediaId || request.repair
      || project.plans.plan(target.planId)?.spec?.directorPilot !== true) return;
  const cue = pilotDirection(project, target.episode, target.shot, request.ratio);
  if (!cue) return;
  request.directorCue = cue;
  request.prompt += '\n走位与机位参考（以分镜原意为准）：' + cue.summary;
}

// Keep the same operation key across runner retries. A failed repaired take must
// go through review again and cannot spawn a chain of increasingly short trims.
export function pilotRepair(project, plan, review) {
  if (!plan.spec.directorPilot || !review?.media || review.outcome !== 'fail') return null;
  const media = project.media.getMedia(review.media);
  if (!media || media.inputs?.repairedFrom || media.submitted || media.state !== 'candidate') return null;
  if (actionGap(media.inputs?.shotInputs, review)) return null;
  const evidence = JSON.stringify([review.reasons, review.note, review.summary, review.findings, review.issues, review.observedAction, review.defects]);
  if (!/(黑帧|黑场|冻帧|冻结|静帧|定格|black.?frame|freeze)/i.test(evidence)) return null;
  if (project.media.listSlot(media.slot).versions.some(v => v.inputs?.repairedFrom === media.id)) return null;
  const operationId = 'pilot-trim-' + media.id;
  return { action: 'repair', use: 'video', mediaId: media.id, key: operationId,
    tool: 'attach_media', args: { projectId: project.manifest.projectId, planId: plan.id, repairFromMediaId: media.id, localRepair: { autoTrim: true }, operationId },
    instruction: '先用 attach_media 及 next.args 对审片指出的首尾黑帧、冻帧做本地检测，只裁安全区间。新版本必须重新审片。没有安全裁点时停下等人工处理，不能重复修剪或直接下单。' };
}
