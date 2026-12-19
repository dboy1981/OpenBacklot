// 制片调度子层：多视频模型能力矩阵、镜头风险分类与动态路由建议（纯规则，融合 SQLite 历史通过率）。

const ACTION_PHYSICS_RE = /打斗|搏斗|过招|劈|砍|踹|摔|撞|砸|推倒|夺|格挡|闪避|追逐|奔跑|跳跃|爆破|火花|相击|飞溅|坠落/u;

export const MODEL_FAMILY_PROFILES = Object.freeze({
  seedance: Object.freeze({
    family: 'seedance',
    label: 'Seedance 2.x',
    maxRefImages: 9,
    multiShotNative: true,
    nativeAudio: true,
    scores: Object.freeze({
      multi_dialogue: 4.5,
      dialogue_closeup: 4.6,
      physics_action: 4.3,
      multi_shot_batch: 4.9,
      multi_ref_consistency: 4.8,
      general: 4.6
    })
  }),
  'minimax-h3': Object.freeze({
    family: 'minimax-h3',
    label: 'MiniMax H3 (Ref2VA)',
    maxRefImages: 9,
    multiShotNative: true,
    nativeAudio: true,
    scores: Object.freeze({
      multi_dialogue: 4.6,
      dialogue_closeup: 4.5,
      physics_action: 4.2,
      multi_shot_batch: 4.7,
      multi_ref_consistency: 4.9,
      general: 4.5
    })
  }),
  kling: Object.freeze({
    family: 'kling',
    label: 'Kling 2.x / O1',
    maxRefImages: 4,
    multiShotNative: false,
    nativeAudio: true,
    scores: Object.freeze({
      multi_dialogue: 3.9,
      dialogue_closeup: 4.2,
      physics_action: 4.9,
      multi_shot_batch: 3.4,
      multi_ref_consistency: 4.2,
      general: 4.4
    })
  }),
  veo: Object.freeze({
    family: 'veo',
    label: 'Google Veo 3.x',
    maxRefImages: 3,
    multiShotNative: false,
    nativeAudio: true,
    scores: Object.freeze({
      multi_dialogue: 4.4,
      dialogue_closeup: 4.7,
      physics_action: 4.6,
      multi_shot_batch: 3.2,
      multi_ref_consistency: 3.9,
      general: 4.5
    })
  }),
  hailuo: Object.freeze({
    family: 'hailuo',
    label: 'MiniMax / Hailuo',
    maxRefImages: 3,
    multiShotNative: false,
    nativeAudio: false,
    scores: Object.freeze({
      multi_dialogue: 3.5,
      dialogue_closeup: 4.1,
      physics_action: 4.3,
      multi_shot_batch: 3.2,
      multi_ref_consistency: 3.8,
      general: 4.1
    })
  }),
  wan: Object.freeze({
    family: 'wan',
    label: 'Wan 2.6 / 3.0',
    maxRefImages: 4,
    multiShotNative: true,
    nativeAudio: true,
    scores: Object.freeze({
      multi_dialogue: 3.8,
      dialogue_closeup: 4.0,
      physics_action: 4.1,
      multi_shot_batch: 4.5,
      multi_ref_consistency: 4.0,
      general: 4.1
    })
  }),
  vidu: Object.freeze({
    family: 'vidu',
    label: 'Vidu Q3',
    maxRefImages: 7,
    multiShotNative: false,
    nativeAudio: true,
    scores: Object.freeze({
      multi_dialogue: 3.8,
      dialogue_closeup: 4.1,
      physics_action: 4.0,
      multi_shot_batch: 3.5,
      multi_ref_consistency: 4.5,
      general: 4.0
    })
  })
});

export function classifyShotRisk(shot = {}) {
  const chars = Array.isArray(shot.characters) ? shot.characters.filter(Boolean) : [];
  const props = Array.isArray(shot.prop_refs) ? shot.prop_refs.filter(Boolean) : [];
  const hasLine = Boolean(String(shot.line || '').trim()) && shot.speech_mode !== 'voiceover';
  const text = `${shot.action || ''} ${shot.video_prompt || ''} ${shot.camera || ''}`;
  const isBatch = /【切至】|镜头\s*2/u.test(shot.video_prompt || '');

  if (isBatch) return 'multi_shot_batch';
  if (ACTION_PHYSICS_RE.test(text)) return 'physics_action';
  if (hasLine && chars.length >= 2) return 'multi_dialogue';
  if (hasLine && /特写|近景/u.test(shot.framing || '')) return 'dialogue_closeup';
  if (chars.length + props.length >= 4) return 'multi_ref_consistency';
  return 'general';
}

/**
 * 在调用方给定的候选范围内，为单镜推荐视频模型家族。
 *
 * availableFamilies 有三种含义，互不替代：
 * - 数组且非空：只在这些家族里排序。
 * - 空数组：目录明确为空，不回退到内置列表，返回没有候选。
 * - 未提供（null/undefined）：目录未核实，只保留当前路线，不给切换建议。
 *
 * requirements 用能力表里已有的字段再筛一遍（参考图张数、原生声音）。画幅和时长不在能力表里，由调用方在目录层面处理。
 * 默认只返回首选、一个备选和一条主要理由；includeRanking 为 true 时附完整排名。
 */
// 实测记录少于这个数时只把分子分母摆出来，不拿它改排序。
export const MIN_OUTCOME_SAMPLES = 5;
// 跨作品历史实测权重：低于本作品样本（1.0），确保本作品积累足够实测后以本作品为准。
export const WORKSPACE_OUTCOME_WEIGHT = 0.6;

export function recommendModelRoute({
  shot = {},
  availableFamilies = null,
  outcomeStats = [],
  workspaceOutcomeStats = [],
  currentFamily = null,
  excludeFamilies = [],
  requirements = null,
  scopeNote = null,
  includeRanking = false
} = {}) {
  const shotRisk = classifyShotRisk(shot);
  const excluded = new Set(excludeFamilies || []);
  const catalog = !Array.isArray(availableFamilies) ? 'unverified' : availableFamilies.length ? 'known' : 'empty';
  const scoped = catalog === 'known' ? [...new Set(availableFamilies)]
    : catalog === 'unverified' && currentFamily ? [currentFamily] : [];
  const rated = scoped.filter(f => MODEL_FAMILY_PROFILES[f]);
  const needRefs = Number(requirements?.refImages) || 0;
  const needAudio = requirements?.nativeAudio === true;
  const filtered = [];
  const pool = rated.filter(family => {
    const profile = MODEL_FAMILY_PROFILES[family];
    const why = excluded.has(family) ? '本镜已连续失败'
      : needRefs > profile.maxRefImages ? `参考图 ${needRefs} 张超过上限 ${profile.maxRefImages} 张`
      : needAudio && !profile.nativeAudio ? '不带原生声音' : null;
    if (why) filtered.push({ family, label: profile.label, why });
    return !why;
  });

  // 只用同一类镜头的实测记录。别的类型拍得好不好，说明不了这一类。
  const statsMap = new Map();
  for (const s of outcomeStats || []) if (s.shotRisk === shotRisk) statsMap.set(s.family, s);
  const wsStatsMap = new Map();
  for (const s of workspaceOutcomeStats || []) if (s.shotRisk === shotRisk) wsStatsMap.set(s.family, s);

  const ranked = pool.map(family => {
    const profile = MODEL_FAMILY_PROFILES[family];
    const staticScore = profile.scores[shotRisk] ?? profile.scores.general ?? 4.0;
    const emp = statsMap.get(family);
    const wsEmp = wsStatsMap.get(family);
    let finalScore = staticScore;
    let empiricalNote = null;
    let empirical = null;
    const priorStrength = 2.5;
    const priorRate = Math.min(0.98, Math.max(0.2, staticScore / 5));

    if (emp && emp.total >= MIN_OUTCOME_SAMPLES && emp.passRate != null) {
      // 贝叶斯平滑融合（Beta 先验强度 K=2.5 锚定静态能力分）：本作品实测已够数，直接以本作品为准
      const posteriorRate = (emp.passed + priorStrength * priorRate) / (emp.total + priorStrength);
      finalScore = posteriorRate * 5;
      empiricalNote = `本作品同类镜头用它拍过并审出结论的有 ${emp.total} 版，通过 ${emp.passed} 版，已计入评分`;
      empirical = { passed: emp.passed, total: emp.total, passRate: emp.passRate, scope: 'project' };
    } else if (wsEmp && wsEmp.total >= 1 && wsEmp.passRate != null) {
      const localTotal = emp?.total >= 1 ? emp.total : 0;
      const localPassed = emp?.total >= 1 ? emp.passed : 0;
      const effTotal = localTotal + wsEmp.total * WORKSPACE_OUTCOME_WEIGHT;
      const effPassed = localPassed + wsEmp.passed * WORKSPACE_OUTCOME_WEIGHT;
      const counted = effTotal >= MIN_OUTCOME_SAMPLES;
      if (counted) {
        const posteriorRate = (effPassed + priorStrength * priorRate) / (effTotal + priorStrength);
        finalScore = posteriorRate * 5;
      }
      if (localTotal >= 1) {
        empiricalNote = counted
          ? `本作品同类镜头 ${localPassed}/${localTotal}，结合工作区历史实测 ${wsEmp.passed}/${wsEmp.total}，已计入评分`
          : `本作品同类镜头用它拍过并审出结论的有 ${localTotal} 版，通过 ${localPassed} 版（工作区另有 ${wsEmp.passed}/${wsEmp.total}），不足 ${MIN_OUTCOME_SAMPLES} 版，不影响排序`;
        empirical = {
          passed: localPassed, total: localTotal, passRate: emp.passRate,
          scope: counted ? 'combined' : 'project',
          workspace: { passed: wsEmp.passed, total: wsEmp.total, passRate: wsEmp.passRate }
        };
      } else {
        empiricalNote = counted
          ? `工作区其他作品同类镜头用它拍过 ${wsEmp.total} 版，通过 ${wsEmp.passed} 版，已计入评分`
          : `工作区其他作品同类镜头用它拍过 ${wsEmp.total} 版，通过 ${wsEmp.passed} 版，有效样本不足 ${MIN_OUTCOME_SAMPLES} 版，不影响排序`;
        empirical = {
          passed: wsEmp.passed, total: wsEmp.total, passRate: wsEmp.passRate,
          scope: 'workspace'
        };
      }
    } else if (emp && emp.total >= 1 && emp.passRate != null) {
      empiricalNote = `本作品同类镜头用它拍过并审出结论的有 ${emp.total} 版，通过 ${emp.passed} 版，不足 ${MIN_OUTCOME_SAMPLES} 版，不影响排序`;
      empirical = { passed: emp.passed, total: emp.total, passRate: emp.passRate };
    }
    return {
      family,
      label: profile.label,
      score: Math.round(finalScore * 100) / 100,
      staticScore,
      maxRefImages: profile.maxRefImages,
      multiShotNative: profile.multiShotNative,
      nativeAudio: profile.nativeAudio,
      empirical,
      empiricalNote
    };
  }).sort((a, b) => b.score - a.score);

  const recommended = ranked[0] ?? null;
  const records = [...statsMap.values()].filter(s => s.total >= 1 && scoped.includes(s.family) && MODEL_FAMILY_PROFILES[s.family])
    .map(s => ({ family: s.family, label: MODEL_FAMILY_PROFILES[s.family].label, passed: s.passed, total: s.total, counted: s.total >= MIN_OUTCOME_SAMPLES }));
  const workspaceRecords = [...wsStatsMap.values()].filter(s => s.total >= 1 && scoped.includes(s.family) && MODEL_FAMILY_PROFILES[s.family])
    .map(s => {
      const localTotal = statsMap.get(s.family)?.total ?? 0;
      const counted = localTotal < MIN_OUTCOME_SAMPLES && (localTotal + s.total * WORKSPACE_OUTCOME_WEIGHT >= MIN_OUTCOME_SAMPLES);
      return { family: s.family, label: MODEL_FAMILY_PROFILES[s.family].label, passed: s.passed, total: s.total, counted };
    });
  // 目录未核实时不知道别的型号能不能用，备选和切换建议一律不出。
  const alternatives = catalog === 'known' ? ranked.slice(1, 2) : [];
  const switchSuggested = Boolean(catalog === 'known' && currentFamily && recommended && recommended.family !== currentFamily);
  const unrated = scoped.length - rated.length;
  const tail = scopeNote ? `（${scopeNote}）` : '';
  let reason;
  if (recommended && catalog === 'unverified') {
    reason = `可用模型目录未核实${tail}，沿用当前的 ${recommended.label}，不给切换建议`;
  } else if (recommended) {
    const cur = switchSuggested ? ranked.find(r => r.family === currentFamily) : null;
    reason = cur && recommended.score - cur.score >= 0.4
      ? `镜头风险归类为「${shotRisk}」，可用范围内 ${recommended.label}（${recommended.score}）高于当前 ${cur.label}（${cur.score}）`
      : `镜头风险归类为「${shotRisk}」，可用范围内首选 ${recommended.label}（综合评分 ${recommended.score}）`;
    if (recommended.empiricalNote) reason += `。${recommended.empiricalNote}`;
  } else if (catalog === 'empty') {
    reason = `目录里没有可用的视频模型${tail}，不给型号建议`;
  } else if (catalog === 'unverified') {
    reason = currentFamily && excluded.has(currentFamily)
      ? `可用模型目录未核实${tail}，无法确认有别的型号可换，不给切换建议`
      : `可用模型目录未核实${tail}，当前路线的型号也不在能力表内，不给型号建议`;
  } else if (filtered.length && filtered.every(f => excluded.has(f.family))) {
    reason = `可用范围内只有刚连续失败的 ${filtered.map(f => f.label).join('、')}${tail}，没有别的型号可换`;
  } else if (filtered.length) {
    reason = `可用范围内没有合适的型号${tail}：` + filtered.map(f => `${f.label} ${f.why}`).join('；');
  } else {
    reason = `可用范围内的 ${unrated} 个型号不在能力表内${tail}，无法比较`;
  }
  return {
    shotRisk,
    catalog,
    recommended,
    alternatives,
    switchSuggested,
    reasons: [reason],
    // 依据：优先本作品实测记录，其次工作区其他作品实测记录，没有则按能力规则。
    basis: records.length ? 'project_record' : workspaceRecords.length ? 'workspace_record' : 'capability_rules',
    ...(records.length ? { records } : {}),
    ...(workspaceRecords.length ? { workspaceRecords } : {}),
    ...(!recommended && filtered.length ? { filtered } : {}),
    ...(includeRanking ? { ranking: ranked, ...(filtered.length ? { filtered } : {}) } : {})
  };
}

/**
 * 为制作单提供“沿用 / 局部微创修补 / 锁首帧重拍 / 换模重拍”调用次数对照方案（无外部报价源时不编造金额）。
 */
export function buildShotCostOptions({ hasAcceptedTake = false, hasUsablePartial = false, failedCount = 0, recommendedFamily = null, currentFamily = null } = {}) {
  const options = [];
  if (hasAcceptedTake) {
    options.push({ action: 'reuse', label: '沿用已采纳成片', estimatedVideoCalls: 0, estimatedImageCalls: 0, note: '零生成消耗，仅复核切点衔接' });
  }
  if (hasUsablePartial) {
    options.push({ action: 'local_repair', label: '本机 FFmpeg 微创修补（裁首尾/删坏段/拉色）', estimatedVideoCalls: 0, estimatedImageCalls: 0, note: '本机零费用修补，不消耗模型额度' });
  }
  options.push({
    action: 'first_frame_anchor',
    label: '先锁精修首帧图再 I2V',
    estimatedVideoCalls: 1,
    estimatedImageCalls: 1,
    note: '适合造型漂移或构图不稳的镜头'
  });
  if (failedCount >= 2) {
    options.push({
      action: 'previz_then_regen',
      label: '本机 Blender 白模预演后再出片',
      estimatedVideoCalls: 1,
      estimatedImageCalls: 0,
      note: '白模预演本机零费用，可大幅降低多人走位/遮挡重拍次数'
    });
  }
  if (recommendedFamily && recommendedFamily !== currentFamily) {
    options.push({
      action: 'switch_model_regen',
      label: `切换至 ${MODEL_FAMILY_PROFILES[recommendedFamily]?.label || recommendedFamily} 重拍`,
      estimatedVideoCalls: 1,
      estimatedImageCalls: 0,
      note: '避开当前模型在该类风险镜头上的短板'
    });
  }
  return options;
}
