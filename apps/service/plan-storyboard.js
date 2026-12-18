// A delivery plan can use a checked storyboard candidate without changing the project's adopted version,
// and automatically follows newer valid asset/storyboard revisions created or adopted during execution.
import { contentTarget, ProjectError } from '../../packages/project/index.js';
import { isBatch } from '../../packages/production/scene-batch.js';
import { shotIdOf } from './content.js';

export function shotNeedsFirstFrame(project, shot) {
  if (!project.shotOptions().firstFrame) return false;
  if (isBatch(shot?.video_prompt)) return false;
  const mode = project.policy?.('firstFramePolicy')?.mode ?? 'off';
  return !(mode === 'independent_only' && shot?.first_frame_source === 'previous_tail');
}

export function isComplexShot(shot) {
  return (shot?.characters?.length ?? 0) >= 2 || /推|拉|摇|移|跟|环绕|升降|穿梭/.test(shot?.camera ?? '');
}

export function shotNeedsTailFrame(project, shot) {
  if (!shot || shot.code || shot.code_template || isBatch(shot?.video_prompt)) return false;
  const mode = project.policy?.('firstFramePolicy')?.tailFrameMode ?? 'off';
  if (mode === 'off') return false;
  if (mode === 'on') return true;
  return Boolean(shot.last_frame_prompt?.trim() || isComplexShot(shot) || (shot.prop_refs?.length ?? 0) > 0);
}

export function descendsFrom(revisions, id, ancestorId) {
  if (!id || !ancestorId) return false;
  if (id === ancestorId) return true;
  const byId = new Map(revisions.map(r => [r.id, r]));
  const seen = new Set();
  let cur = byId.get(id);
  while (cur?.base && !seen.has(cur.id)) {
    if (cur.base === ancestorId) return true;
    seen.add(cur.id);
    cur = byId.get(cur.base);
  }
  return false;
}

export function resolveAssetsRevisionId(project, currentAssetsId = null) {
  const library = project.view(contentTarget('assets'));
  const revs = library.revisions;
  const acceptedId = library.accepted ?? null;
  const isLive = r => r && ['candidate', 'accepted'].includes(r.state);
  const newestCandidate = (fromIdx = -1) => [...revs.slice(fromIdx + 1)].reverse().find(r => r.state === 'candidate')?.id ?? null;

  if (!currentAssetsId) {
    if (acceptedId) {
      const accIdx = revs.findIndex(r => r.id === acceptedId);
      const child = [...revs.slice(accIdx + 1)].reverse().find(r => r.state === 'candidate' && descendsFrom(revs, r.id, acceptedId));
      return child?.id ?? null;
    }
    return newestCandidate();
  }

  const curIdx = revs.findIndex(r => r.id === currentAssetsId);
  const cur = curIdx >= 0 ? revs[curIdx] : null;
  const newer = newestCandidate(curIdx);
  if (newer) return newer;
  if (isLive(cur)) return cur.id;
  if (acceptedId) return newestCandidate(revs.findIndex(r => r.id === acceptedId)) || acceptedId;
  if (cur?.state !== 'rejected') {
    const anyCandidate = newestCandidate();
    if (anyCandidate) return anyCandidate;
  }
  throw new ProjectError('CONFLICT', '本单选用的设定版本已失效，请核对当前设定', { reason: 'assets_rejected' });
}

// Use the same assets and model-specific checks when advancing a plan and when
// reading the actual generation request. A newer candidate may still be a draft.
function isValidDeliveryBoard(content, project, plan, revisionId, assetsRevisionId, onInvalidBoard) {
  if (!content) return revisionId === plan.spec.boardRevision;
  const assets = assetsRevisionId
    ? content.getRevisionContent(project, assetsRevisionId, null, { includeChecks: false }).value
    : null;
  const rev = content.getRevisionContent(project, revisionId, assets);
  if (rev.kind !== 'storyboard' || rev.episode !== plan.spec.episode || !['candidate', 'accepted'].includes(rev.state)) return false;
  const shots = rev.value?.shots;
  const fixedSample = plan.spec.sampleMode !== 'smart' || Boolean(plan.spec.sampleConfirmed);
  if (!Array.isArray(shots) || !shots.length || (fixedSample && plan.spec.sampleSeq && plan.spec.sampleSeq > shots.length)) return false;
  if (rev.checks.errors.some(e => e.code === 'INSPECTION_FAILED') ||
      rev.checks.warnings.some(w => w.message.startsWith('规则检查未完成'))) return false;
  if (rev.state === 'accepted' || !rev.checks.errors.length) return true;
  onInvalidBoard?.(rev);
  return false;
}

export function resolveDeliveryTargets(project, plan, options = {}) {
  const { episode, scriptRevision } = plan.spec;
  const { content, onInvalidBoard, isValidBoard = (id, assetId) => isValidDeliveryBoard(content, project, plan, id, assetId, onInvalidBoard) } = options;
  if (scriptRevision) {
    const currentScript = project.view(contentTarget('episode', episode)).accepted;
    if (currentScript !== scriptRevision) throw new ProjectError('CONFLICT', '开工后剧本已改版，请按新版重新起草制作单');
  }
  const assetsRevisionId = resolveAssetsRevisionId(project, plan.spec.assetsRevisionId ?? null);

  if (scriptRevision && !plan.spec.boardRevision) {
    return { assetsRevisionId, boardRevision: null, boardNeedsRepair: null, rejected: false };
  }

  const boardView = project.view(contentTarget('storyboard', episode));
  const revs = boardView.revisions;
  const acceptedId = boardView.accepted ?? null;
  const curId = plan.spec.boardRevision ?? acceptedId;
  const curIdx = curId ? revs.findIndex(r => r.id === curId) : -1;
  const cur = curIdx >= 0 ? revs[curIdx] : null;
  const isLive = r => r && ['candidate', 'accepted'].includes(r.state);
  const validity = new Map();
  const valid = id => {
    if (!validity.has(id)) validity.set(id, isValidBoard(id, assetsRevisionId));
    return validity.get(id);
  };

  const pickCandidate = candidates => {
    for (const r of candidates) {
      if (valid(r.id)) return { id: r.id, invalid: null };
    }
    return { id: null, invalid: candidates[0]?.id ?? null };
  };

  const newerPool = [...revs.slice(curIdx + 1)].reverse().filter(r =>
    r.state === 'candidate' && (
      descendsFrom(revs, r.id, curId)
      || (acceptedId && descendsFrom(revs, r.id, acceptedId))
      || (!acceptedId && (!cur?.base || descendsFrom(revs, r.id, cur.base)))
    )
  );
  const newerPick = pickCandidate(newerPool);
  if (newerPick.id) return { assetsRevisionId, boardRevision: newerPick.id, boardNeedsRepair: null, rejected: false };

  if (isLive(cur)) {
    if (cur.state === 'candidate' && !valid(cur.id)) {
      return { assetsRevisionId, boardRevision: cur.id, boardNeedsRepair: cur.id, rejected: false };
    }
    return { assetsRevisionId, boardRevision: cur.id, boardNeedsRepair: null, rejected: false };
  }

  if (cur?.state !== 'rejected') {
    const anyAfterPool = [...revs.slice(Math.max(0, curIdx) + 1)].reverse().filter(r => r.state === 'candidate');
    const anyAfterPick = pickCandidate(anyAfterPool);
    if (anyAfterPick.id) return { assetsRevisionId, boardRevision: anyAfterPick.id, boardNeedsRepair: null, rejected: false };
  }
  if (acceptedId) {
    const accIdx = revs.findIndex(r => r.id === acceptedId);
    const accDescendants = [...revs.slice(accIdx + 1)].reverse().filter(r => r.state === 'candidate' && descendsFrom(revs, r.id, acceptedId));
    const accPick = pickCandidate(accDescendants);
    if (accPick.id) return { assetsRevisionId, boardRevision: accPick.id, boardNeedsRepair: null, rejected: false };
    return { assetsRevisionId, boardRevision: acceptedId, boardNeedsRepair: null, rejected: false };
  }
  if (cur?.state !== 'rejected') {
    const fallbackPool = [...revs].reverse().filter(r => r.state === 'candidate');
    const fallbackPick = pickCandidate(fallbackPool);
    if (fallbackPick.id) return { assetsRevisionId, boardRevision: fallbackPick.id, boardNeedsRepair: null, rejected: false };
  }
  if (cur?.state === 'rejected' || newerPick.invalid) {
    return { assetsRevisionId, boardRevision: null, boardNeedsRepair: newerPick.invalid ?? cur.id, rejected: Boolean(cur?.state === 'rejected') };
  }
  return { assetsRevisionId, boardRevision: null, boardNeedsRepair: null, rejected: false };
}

export function readStoryboard(project, episode, planId = null, options = {}) {
  const view = project.view(contentTarget('storyboard', episode));
  let revision = view.accepted;
  let assetsRevisionId = null;
  if (planId) {
    const plan = project.plans.plan(planId);
    if (plan.spec.episode !== episode) throw new ProjectError('INVALID', '制作单不属于本集');
    if (plan.template === 'delivery') {
      const resolved = options.resolved ?? resolveDeliveryTargets(project, plan, options);
      assetsRevisionId = resolved.assetsRevisionId ?? null;
      revision = resolved.boardRevision;
      // The planner still needs the rejected checks to guide repair. A generation
      // request must never use that same rejected candidate as its input.
      if (resolved.boardNeedsRepair && !options.resolved) {
        throw new ProjectError('CONFLICT', '制作单分镜需按当前规则修订或重新提交', { reason: 'board_needs_repair', revisionId: resolved.boardNeedsRepair });
      }
      if (!revision) {
        throw new ProjectError('NOT_FOUND', `第 ${episode} 集还没有可用的分镜`, { step: 'check_inputs', stepLabel: '核对素材' });
      }
    } else if (plan.spec.scriptRevision) {
      const current = project.view(contentTarget('episode', episode)).accepted;
      if (current !== plan.spec.scriptRevision) throw new ProjectError('CONFLICT', '开工后剧本已改版，请按新版重新起草制作单');
      if (plan.spec.assetsRevisionId) {
        const library = project.view(contentTarget('assets'));
        if (!library.revisions.some(r => r.id === plan.spec.assetsRevisionId && ['candidate','accepted'].includes(r.state)))
          throw new ProjectError('CONFLICT', '本单选用的设定版本已失效，请核对当前设定');
      }
      revision = plan.spec.boardRevision;
      if (view.accepted && revision !== view.accepted) throw new ProjectError('CONFLICT', '项目已采纳其他分镜，请按当前分镜重新起草制作单');
      if (!view.revisions.some(r => r.id === revision && ['candidate','accepted'].includes(r.state)))
        throw new ProjectError('CONFLICT', '制作单分镜尚未就绪或已被退回');
    }
  }
  if (!revision) throw new ProjectError('NOT_FOUND', `第 ${episode} 集还没有采纳的分镜`, { step: 'check_inputs', stepLabel: '核对素材' });
  const value = JSON.parse(Buffer.from(project.read(revision).bytes).toString('utf8'));
  return { revision, assetsRevisionId, shots: (value.shots ?? []).map((s, i) => ({ ...s, seq: s.seq ?? i + 1, id: shotIdOf(s, i) })) };
}
