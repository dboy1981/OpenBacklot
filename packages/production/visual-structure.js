// 视觉强度与光学结构引擎（Visual Intensity & Optical Compiler）
// 理论出处：Bruce Block《视觉故事》（Contrast vs Affinity 7 大视觉组件）、
// Pixar Color Script（色彩脚本与 Key-to-Fill 光比演进）与经典 Chiaroscuro 明暗法。
function framingScaleLevel(framing = '') {
  const f = String(framing || '');
  if (/大特写|极特写/.test(f)) return 9;
  if (/特写/.test(f)) return 8;
  if (/近景|中近/.test(f)) return 6.5;
  if (/中景/.test(f)) return 5;
  if (/全景/.test(f)) return 3;
  if (/远景|大远景|航拍/.test(f)) return 2;
  return 5;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round2 = v => Math.round(v * 100) / 100;

const LIGHT_CONTRAST_RULES = [
  [/16:1|剪影|极暗|强明暗|强逆光|闪电|劈光/u, 9.5],
  [/8:1|半脸阴影|硬侧光|伦勃朗|顶硬光|高对比|硬光|冷暖强对比|霓虹暗巷/u, 8.2],
  [/4:1|侧逆光|侧光|斜阳|台灯|烛光|车灯|窗格光|阴影/u, 6.2],
  [/自然光|阴天|漫射|2:1|柔和均匀|平光|高平亮|柔和漫光/u, 2.8],
];

const CAMERA_KINETICS_RULES = [
  [/甩镜|急推|环绕|爆冲|剧烈手持|冲镜/u, 9.2],
  [/手持|呼吸晃|跟拍|追随|追踪|摇移|移焦|抽焦/u, 7.2],
  [/缓推|推近|前推|后拉|横移|升镜|降镜|左摇|右摇|上摇|下摇/u, 5.2],
  [/固定|静止|三脚架/u, 2.2],
];

const DEPTH_LAYER_CUE = /前景|虚化|门框|过肩|肩背|雨帘|窗框|栏杆|玻璃倒影|纵深|剪影遮挡|光柱|烟雾|景深/u;

/**
 * 将镜头映射到 director.lighting_and_color.light_arc 中的具体幕段（Color Script Stage）。
 */
export function resolveStageForShot(shot, { index = 0, total = 1, director = null, tension = null } = {}) {
  const arc = director?.lighting_and_color?.light_arc;
  if (!Array.isArray(arc) || !arc.length) {
    return {
      stageIndex: 0,
      stage: null,
      keyToFill: null,
      colorGradePreset: director?.lighting_and_color?.color_grade_preset ?? null,
      paletteHex: [],
    };
  }
  const t = Number.isFinite(Number(tension)) ? Number(tension) : Number(shot?.tension);
  let idx = -1;
  if (Number.isFinite(t)) {
    idx = arc.findIndex(step => Array.isArray(step?.tension_range) && step.tension_range.length >= 2
      && t >= Number(step.tension_range[0]) && t <= Number(step.tension_range[1]));
  }
  if (idx < 0 && shot?.dramatic_role) {
    const role = String(shot.dramatic_role);
    if (['climax', 'turning_point', 'cliffhanger'].includes(role)) {
      idx = arc.findIndex(s => /高潮|爆发|对峙|危机|转折|摊牌/.test(String(s?.stage || '') + String(s?.mood || '')));
    } else if (['aftermath'].includes(role)) {
      idx = arc.findIndex(s => /余韵|收尾|尾声|平复/.test(String(s?.stage || '') + String(s?.mood || '')));
    }
  }
  if (idx < 0) {
    const pos = total > 1 ? index / (total - 1) : 0;
    idx = Math.min(arc.length - 1, Math.floor(pos * arc.length));
  }
  const stage = arc[idx];
  return {
    stageIndex: idx,
    stage,
    keyToFill: stage?.key_to_fill ?? null,
    colorGradePreset: stage?.color_grade_override ?? director?.lighting_and_color?.color_grade_preset ?? null,
    paletteHex: Array.isArray(stage?.palette_hex) ? stage.palette_hex.slice(0, 4) : [],
  };
}

/**
 * Bruce Block 视觉强度向量计算（0–10）：
 * 空间纵深(depthLayers)、景别紧密度(scaleTightness)、影调光比(lightingContrast)、运动活力(cameraKinetics)、节律能量(rhythmEnergy)。
 */
export function computeShotVisualIntensity(shot, { index = 0, total = 1, director = null } = {}) {
  const scale = framingScaleLevel(shot?.framing);
  const scaleTightness = round2(clamp((scale / 5) * 9.5 + 0.5, 1, 10));

  const stageInfo = resolveStageForShot(shot, { index, total, director });
  const lightText = [shot?.light, stageInfo.keyToFill, stageInfo.stage?.key_light, director?.lighting_and_color?.lighting_style]
    .filter(Boolean).join(' ');
  let lightingContrast = 4.6;
  for (const [re, val] of LIGHT_CONTRAST_RULES) {
    if (re.test(lightText)) { lightingContrast = val; break; }
  }

  const camText = [shot?.camera, shot?.camera_reason].filter(Boolean).join(' ');
  let cameraKinetics = 3.5;
  for (const [re, val] of CAMERA_KINETICS_RULES) {
    if (re.test(camText)) { cameraKinetics = val; break; }
  }

  const depthText = [shot?.lens_and_depth, shot?.image_prompt, shot?.action].filter(Boolean).join(' ');
  const depthHits = (depthText.match(new RegExp(DEPTH_LAYER_CUE.source, 'gu')) || []).length;
  const depthLayers = round2(clamp(3.2 + depthHits * 2.1, 2, 9.8));

  const dur = Math.max(0.8, Number(shot?.duration) || 4);
  const rhythmEnergy = round2(clamp(11.5 - dur * 1.15, 1.5, 9.8));

  const intensity = round2(
    scaleTightness * 0.28 +
    lightingContrast * 0.24 +
    cameraKinetics * 0.20 +
    rhythmEnergy * 0.16 +
    depthLayers * 0.12
  );
  const mode = intensity >= 6.8 ? 'contrast' : intensity <= 4.2 ? 'affinity' : 'balanced';

  return {
    seq: shot?.seq ?? index + 1,
    intensity,
    mode,
    components: { scaleTightness, lightingContrast, cameraKinetics, depthLayers, rhythmEnergy },
    stage: stageInfo,
  };
}

function pearson(xs, ys) {
  if (!xs.length || xs.length !== ys.length || xs.length < 3) return null;
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    const a = xs[i] - mx, b = ys[i] - my;
    num += a * b; dx += a * a; dy += b * b;
  }
  const den = Math.sqrt(dx * dy);
  return den > 1e-6 ? round2(num / den) : 0;
}

/**
 * 分析全集 Bruce Block 视觉结构曲线，并与剧情张力曲线计算相关性。
 */
export function analyzeVisualStructure(shots = [], { director = null, tensionCurve = null } = {}) {
  const list = Array.isArray(shots) ? shots : [];
  const total = list.length;
  const items = list.map((shot, idx) => computeShotVisualIntensity(shot, { index: idx, total, director }));
  if (!items.length) {
    return {
      items: [],
      stats: { min: 0, max: 0, dynamicRange: 0, mean: 0, climaxVisualIntensity: null, tensionVisualCorrelation: null },
      mismatches: [],
    };
  }
  const vals = items.map(x => x.intensity);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const tPoints = Array.isArray(tensionCurve?.points) && tensionCurve.points.length === items.length
    ? tensionCurve.points
    : null;
  const correlation = tPoints ? pearson(tPoints.map(p => p.tension), vals) : null;
  const climaxSeq = tensionCurve?.stats?.climaxSeq ?? null;
  const climaxItem = climaxSeq != null ? items.find(x => x.seq === climaxSeq) : null;

  const mismatches = [];
  if (tPoints) {
    for (let i = 0; i < items.length; i++) {
      const t = tPoints[i].tension;
      const v = items[i].intensity;
      if (t >= 7.8 && v <= 4.8) {
        mismatches.push({
          seq: items[i].seq,
          tension: t,
          visualIntensity: v,
          detail: `第 ${items[i].seq} 镜剧情张力高达 ${t}/10，但视觉强度仅 ${v}/10（画面偏平）`,
          fix: '收紧景别（近景/特写）、拉高光比（8:1 硬侧光/半脸阴影）或加入前景遮挡与压迫运镜',
        });
      }
    }
  }

  return {
    items,
    stats: {
      min: round2(min),
      max: round2(max),
      dynamicRange: round2(max - min),
      mean: round2(mean),
      climaxVisualIntensity: climaxItem?.intensity ?? null,
      tensionVisualCorrelation: correlation,
    },
    mismatches,
  };
}

/**
 * 根据张力值与导演总纲自动合成镜头光学与用光建议（供首帧/视频提示词兜底补强）。
 */
export function synthesizeShotOptics(shot, { index = 0, total = 1, director = null, tension = null } = {}) {
  const t = Number.isFinite(Number(tension)) ? Number(tension) : Number(shot?.tension) || 5;
  const stageInfo = resolveStageForShot(shot, { index, total, director, tension: t });
  const keyToFill = stageInfo.keyToFill || (t >= 8 ? '8:1' : t >= 6 ? '4:1' : '2:1');
  const lensHint = shot?.lens_and_depth?.trim()
    || (t >= 8 ? '85mm 浅景深压缩，前景虚化压迫' : t >= 6 ? '50mm 自然景深，带前景层次' : '35mm 交代环境纵深');
  const lightHint = shot?.light?.trim()
    || stageInfo.stage?.key_light
    || (t >= 8 ? `高反差侧逆硬光（光比 ${keyToFill}），保留深暗阴影` : `方向性侧光（光比 ${keyToFill}）`);
  return { keyToFill, lensHint, lightHint, stage: stageInfo };
}
