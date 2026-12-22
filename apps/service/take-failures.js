// 一条镜头拍坏过几次：用来决定要不要先做白模或先出定格图，而不是继续只改文字。
// 退回和验片不通过都算；按“这条镜头”累计，改了分镜也不清零——“失败、改词、再拍”正是最该换办法的时候。
// 采纳过一版之后重新计数：之前的失败已经被那一版解决。
import { recommendModelRoute, buildShotCostOptions } from '../../packages/production/model-routing-matrix.js';

export const SPATIAL = /站位|机位|遮挡|朝向|门槛|肩线|空间关系|距离|左右|跑进|接触|穿模|挡在|位置/u;
export const ACTING_OR_AESTHETIC = /僵硬|面瘫|呆板|假演|没表情|表情没变|眼神空洞|塑料|蜡像|口型|瞎张嘴|对不上嘴|平铺|构图平|平光|无聊|像木偶|不自然/u;
export const APPEARANCE_DRIFT = /造型|换脸|脸变|串脸|衣服变|服装不对|发型变|不像定妆|变装|道具变/u;

export function failedTakes(versions = [], reviews = []) {
  const lastReview = new Map();
  for (const review of reviews) lastReview.set(review.media, review);
  const lastAccepted = versions.reduce((at, v, i) => v.decision?.verdict === 'accepted' ? i : at, -1);
  return versions.slice(lastAccepted + 1).flatMap(v => {
    const review = lastReview.get(v.id) ?? v.reviews?.at(-1) ?? null;
    const rejected = v.state === 'rejected' || v.decision?.verdict === 'rejected';
    if (!rejected && review?.outcome !== 'fail') return [];
    const text = [v.decision?.note, review?.note, ...Object.values(review?.checks || {}).map(c => c?.evidence)].filter(Boolean).join(' ');
    return [{
      id: v.id,
      number: v.number,
      spatial: SPATIAL.test(text),
      acting: ACTING_OR_AESTHETIC.test(text),
      appearance: APPEARANCE_DRIFT.test(text)
    }];
  });
}

// 多人同框或有运镜的镜头，文字最难把空间关系说清：不看失败理由，够次数就建议换办法。单人镜头仍要理由里提到空间问题。
export function previzTrigger({ versions = [], reviews = [], complex = false, policy = {}, previzCount = 0 } = {}) {
  const threshold = policy.spatialFailThreshold ?? 2;
  const maxPreviz = Math.max(1, Number(policy.maxPrevizPerShot ?? 1) || 1);
  const failures = failedTakes(versions, reviews);
  const count = complex ? failures.length : failures.filter(f => f.spatial).length;
  const capped = Number(previzCount) >= maxPreviz;
  return { count, total: failures.length, threshold, maxPreviz, previzCount: Number(previzCount) || 0, capped, triggered: policy.videoMode !== 'disabled' && !capped && count >= threshold };
}

// 同一镜头连续因演技僵硬、口型崩坏或构图平庸失败 >=2 次时，熔断原地改词盲抽，给出导演降维切法方案。
export function actingFailTrigger({ versions = [], reviews = [], hasDialogue = false, multiCast = false, threshold = 2 } = {}) {
  const failures = failedTakes(versions, reviews);
  const count = failures.filter(f => f.acting).length;
  const triggered = count >= threshold;
  const alternatives = [];
  if (triggered) {
    if (hasDialogue && multiCast) alternatives.push('改为过肩背影（OTS）说话 + 切单人听者反应近景，规避双人正脸口型与僵硬同框');
    else if (hasDialogue) alternatives.push('缩短单镜至 2–3 秒只演一句情绪起落，其余台词用 L-Cut 覆盖到对手反应或关键道具特写');
    alternatives.push('先生成精修电影级首帧图锁定微表情与光影，再走 I2V 仅驱动小幅度肌肉与视线变化');
    alternatives.push('改用局部极特写（眼部/手部/道具受力）替代难拍的全身或中景表演');
  }
  return { count, total: failures.length, threshold, triggered, alternatives };
}

/**
 * 连续失败智能分流（制片调度子层）：按失败原因分流至白模预演 / 锁定首帧 / 切换备选模型家族 / 常规微调，并附调用消耗对比。
 * 换模型只在 availableFamilies 给出的范围内建议。范围为空、未核实，或排除当前型号后没有别的可换时，
 * 改给当前型号上能做的调整，不再回头推荐刚失败的型号。
 */
export function recommendFailureStrategy({
  shot = {},
  versions = [],
  reviews = [],
  currentFamily = null,
  availableFamilies = null,
  requirements = null,
  scopeNote = null,
  outcomeStats = [],
  workspaceOutcomeStats = [],
  policy = {},
  hasUsablePartial = false,
  previzCount = 0
} = {}) {
  const failures = failedTakes(versions, reviews);
  const threshold = policy.spatialFailThreshold ?? 2;
  const maxPreviz = Math.max(1, Number(policy.maxPrevizPerShot ?? 1) || 1);
  const spatialCount = failures.filter(f => f.spatial).length;
  const appearanceCount = failures.filter(f => f.appearance).length;
  const actingCount = failures.filter(f => f.acting).length;
  // 范围里只有一个型号时，失败的只能是它，即使路线没有写明型号。
  const usedFamily = currentFamily ?? (Array.isArray(availableFamilies) && availableFamilies.length === 1 ? availableFamilies[0] : null);
  const excludeCurrent = failures.length >= threshold && usedFamily ? [usedFamily] : [];
  const routeAdvice = recommendModelRoute({
    shot,
    availableFamilies,
    requirements,
    scopeNote,
    outcomeStats,
    workspaceOutcomeStats,
    currentFamily: usedFamily,
    excludeFamilies: excludeCurrent
  });
  // 只有目录核实过、且确实是另一个型号，才算能换。
  const switchTo = routeAdvice.catalog === 'known' && routeAdvice.recommended &&
    routeAdvice.recommended.family !== usedFamily ? routeAdvice.recommended : null;
  // 不知道这几版用的是哪个型号时，不能说成“换”。
  const switchVerb = usedFamily ? '改用' : '未记录这几版所用的型号，可用范围内这类镜头首选';

  let primaryAction = 'keep_tuning';
  let reason = '尚在常规调优范围内';
  if (failures.length >= threshold) {
    if (spatialCount >= threshold && policy.videoMode !== 'disabled' && Number(previzCount) < maxPreviz) {
      primaryAction = 'previz';
      reason = `连续 ${spatialCount} 版出现站位/遮挡/空间问题，优先用本机 Blender 白模预演锁定空间关系`;
    } else if (appearanceCount >= threshold) {
      primaryAction = 'lock_first_frame';
      reason = `连续 ${appearanceCount} 版出现人物造型或服装漂移，建议先锁定精修首帧图再走 I2V`;
    } else if (actingCount >= threshold && switchTo) {
      primaryAction = 'switch_model';
      reason = usedFamily
        ? `连续 ${actingCount} 版出现口型或表演僵硬，建议降维改切法或切换至 ${switchTo.label}`
        : `连续 ${actingCount} 版出现口型或表演僵硬，建议降维改切法。${switchVerb} ${switchTo.label}`;
    } else if (actingCount >= threshold) {
      primaryAction = 'restage_shot';
      reason = `连续 ${actingCount} 版出现口型或表演僵硬，建议降维改切法（过肩、听者反应或局部特写）。${routeAdvice.reasons[0]}`;
    } else if (switchTo) {
      primaryAction = 'switch_model';
      reason = usedFamily
        ? `当前模型连续失败 ${failures.length} 次，建议改用 ${switchTo.label} 避开同类短板`
        : `本镜连续失败 ${failures.length} 次，${switchVerb} ${switchTo.label}。若这几版已在用它，先缩短单镜或锁定首帧`;
    } else {
      primaryAction = 'adjust_within_model';
      reason = `当前模型连续失败 ${failures.length} 次。${routeAdvice.reasons[0]}。先在当前型号上调整：缩短单镜、锁定首帧，或用本机剪辑取可用片段`;
    }
  }

  return {
    failedCount: failures.length,
    counts: { spatial: spatialCount, appearance: appearanceCount, acting: actingCount },
    primaryAction,
    reason,
    routeAdvice,
    costOptions: buildShotCostOptions({
      hasAcceptedTake: versions.some(v => v.decision?.verdict === 'accepted'),
      hasUsablePartial,
      failedCount: failures.length,
      recommendedFamily: switchTo?.family ?? null,
      currentFamily: usedFamily
    })
  };
}
