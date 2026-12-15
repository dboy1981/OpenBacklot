import { ProjectError } from '../../packages/project/index.js';
import { computeAutoTrim } from '../../packages/media/post-repair.js';
import { measure } from '../../packages/media/tools.js';

const need = (ok, message) => { if (!ok) throw new ProjectError('CONFLICT', message); };
export const pilotCommit = Symbol('pilotCommit');

// First find visual defects alone. Silence can rule a cut out, never justify
// removing additional material. Keep any audible sound, including quiet lines.
export function safePilotCuts(report, hasLine) {
  const { headCut, tailCut } = computeAutoTrim(report, { hasLine:false });
  const duration = report.video?.duration || report.duration;
  const silences = report.audio?.silences || [];
  const headClear = !report.audio ? !hasLine : silences.some(([from,to]) => from <= 0.005 && to >= headCut + 0.16);
  const tailClear = !report.audio ? !hasLine : silences.some(([from,to]) => from <= duration-tailCut-0.22 && to >= duration-0.05);
  const result = {};
  if (headClear && headCut > 0.04) result.headCut = headCut;
  if (tailClear && tailCut > 0.04) result.tailCut = tailCut;
  need(result.headCut || result.tailCut, '没有安全裁点。未检测到可裁的首尾黑帧、冻帧，或裁切可能影响对白，请人工复核。');
  return result;
}

function checkBinding(project, input, src, slot) {
  need(typeof input.planId === 'string' && input.planId && typeof input.operationId === 'string' && input.operationId.trim(),
    '导演托管自动裁切需要 planId 和 operationId');
  const plan = project.plans.plan(input.planId);
  need(plan.template === 'delivery' && plan.state === 'running' && plan.spec.directorPilot === true,
    '自动裁切仅适用于运行中的导演托管整集计划');
  const spec = plan.spec;
  need(slot?.scope === 'shot' && slot.use === 'video' && slot.episode === spec.episode &&
    Array.isArray(spec.shotIds) && spec.shotIds.includes(slot.shotId) &&
    spec.boardRevision && src.inputs?.storyboardRevision === spec.boardRevision &&
    src.inputs?.shotId === slot.shotId && (input.episode == null || Number(input.episode) === slot.episode) &&
    (input.shot == null || input.shot === slot.shotId || Number(input.shot) === src.inputs.seq),
    '视频与计划绑定的集、分镜或镜头不一致，请重新读取制作单');
  const current = project.media.getMedia(src.id);
  need(current.state === 'candidate' && !current.submitted && !current.inputs?.repairedFrom,
    '仅支持未送审、未修剪过的原始视频候选');
  const versions = project.media.listSlot(src.slot).versions;
  const prior = versions.find(v => v.inputs?.repairedFrom === src.id);
  if (prior) {
    need(prior.inputs.pilotTrim?.planId === input.planId && prior.inputs.pilotTrim.operationId === input.operationId,
      '此版本已有修补结果，请先审片，不能重复修剪');
    return prior;
  }
  need(versions.at(-1)?.id === src.id && !project.media.hasOperation(input.operationId), '候选版已变化或操作编号已占用，请重新读取当前镜头');
  return null;
}

export function createPilotTrimmer() {
  const pending = new Map();
  return async function trim(project, input, src, slot, render) {
    need(Object.keys(input.localRepair).length === 1 && input.localRepair.autoTrim === true, '自动裁切不能与手动剪辑参数混用');
    const prior = checkBinding(project, input, src, slot);
    const duplicate = media => ({
      projectId: input.projectId, sourceMediaId:src.id, episode:slot.episode, shot:slot.shotId,
      media, duplicate:true, autoApproved:false, applied:media.inputs?.applied, next:'该版本已经裁切，请复核已有结果。'
    });
    if (prior) return duplicate(prior);
    const key = JSON.stringify([project.root,src.id]);
    const running = pending.get(key);
    if (running) {
      need(running.planId === input.planId && running.operationId === input.operationId, '该底片正在修剪，请勿重复提交');
      return duplicate((await running.job).media);
    }
    const job = (async()=>{
      const report = await measure(project.media.mediaPath(src.id));
      const cuts = safePilotCuts(report, Boolean(src.inputs?.shotInputs?.line?.trim()));
      const guard = () => need(!checkBinding(project,input,src,slot), '已有修补结果，请重新读取本镜');
      guard();
      return render({ ...input, localRepair:cuts, keepCandidate:true, [pilotCommit]:guard });
    })();
    pending.set(key, {planId:input.planId,operationId:input.operationId,job});
    try { return await job; } finally { pending.delete(key); }
  };
}
