// 智能试拍选镜：结合 8 大高风险物理死穴（qc-rules）与镜头风险分类（model-routing-matrix），
// 在整集开拍前自动挑出最值得优先验证的代表镜，避开纯空镜，并优先选择独立起幅镜头以防死锁与多烧预算。
import { highRiskShotIssues } from './qc-rules.js';
import { classifyShotRisk } from './model-routing-matrix.js';

const RISK_META = Object.freeze({
  physics_action: Object.freeze({ score: 40, label: '物理动作/交锋' }),
  multi_dialogue: Object.freeze({ score: 35, label: '多人对白口型' }),
  multi_shot_batch: Object.freeze({ score: 32, label: '多镜连拍' }),
  dialogue_closeup: Object.freeze({ score: 30, label: '特写口型与表演' }),
  multi_ref_consistency: Object.freeze({ score: 26, label: '多参考图一致性' }),
  general: Object.freeze({ score: 5, label: '常规镜头' })
});

const DYNAMIC_CAMERA_RE = /推|拉|摇|移|跟拍|环绕|一镜到底|甩镜|升降|航拍|穿越/u;
const HAZARD_TAG_RE = /高风险镜头\[([^\]]+)\]/u;

function hazardTags(issues) {
  const tags = [];
  for (const msg of issues || []) {
    const m = HAZARD_TAG_RE.exec(String(msg || ''));
    tags.push(m ? m[1] : '高风险物理特征');
  }
  return [...new Set(tags)];
}

export function scoreShotForSample(shot, assets = [], index = 0) {
  const seq = Number.isSafeInteger(shot?.seq) ? shot.seq : index + 1;
  const id = shot?.id || `s${String(seq).padStart(3, '0')}`;
  if (!shot || shot.code || shot.code_template) return null;

  const risk = classifyShotRisk(shot);
  const meta = RISK_META[risk] ?? RISK_META.general;
  const issues = highRiskShotIssues(shot, assets);
  const hazards = hazardTags(issues);
  const chars = Array.isArray(shot.characters) ? shot.characters.filter(Boolean) : [];
  const props = Array.isArray(shot.prop_refs) ? shot.prop_refs.filter(Boolean) : [];
  const hasOnscreenDialogue = Boolean(String(shot.line || '').trim()) && shot.speech_mode !== 'voiceover';
  const cameraText = `${shot.camera || ''} ${shot.movement || ''} ${shot.video_prompt || ''}`;
  const hasDynamicCamera = DYNAMIC_CAMERA_RE.test(cameraText);
  const dependsOnPrev = shot.first_frame_source === 'previous_tail' && seq > 1;

  let score = meta.score;
  score += hazards.length * 18;
  if (chars.length >= 2) score += 10;
  else if (chars.length === 1) score += 6;
  if (hasOnscreenDialogue) score += 8;
  if (hasDynamicCamera) score += 6;
  if (props.length >= 1) score += 4;

  const highlights = [];
  if (risk !== 'general') highlights.push(meta.label);
  for (const tag of hazards) highlights.push(`高风险[${tag}]`);
  if (!highlights.length) {
    if (chars.length >= 2) highlights.push('双人同框');
    else if (hasOnscreenDialogue) highlights.push('角色对白');
    else if (chars.length === 1) highlights.push('人物表演');
    else highlights.push('首镜代表画面');
  }

  return {
    seq,
    shotId: id,
    score,
    risk,
    riskLabel: meta.label,
    hazards,
    dependsOnPrevSeq: dependsOnPrev ? seq - 1 : null,
    reason: highlights.slice(0, 3).join('、') + (dependsOnPrev ? `（依赖第 ${seq - 1} 镜尾帧）` : '')
  };
}

/**
 * 从本集分镜中自动选出最适合开拍前试拍的代表镜。
 * - 自动跳过代码镜头（code / code_template）；全为代码镜时返回 null。
 * - 优先从独立起幅镜头（非 previous_tail）中选择最高风险分镜头，避免试拍阶段死锁或额外连带多拍前镜。
 * - 若所有付费镜头都声明了 previous_tail，则退回全体付费镜头按分数择优，并标明前置依赖。
 */
export function pickSmartSampleShot(shots = [], assets = []) {
  if (!Array.isArray(shots) || !shots.length) return null;
  const scored = [];
  for (let i = 0; i < shots.length; i++) {
    const item = scoreShotForSample(shots[i], assets, i);
    if (item) scored.push(item);
  }
  if (!scored.length) return null;

  const independent = scored.filter(s => s.dependsOnPrevSeq == null);
  const pool = independent.length ? independent : scored;
  pool.sort((a, b) =>
    b.score - a.score
    || b.hazards.length - a.hazards.length
    || a.seq - b.seq
  );
  return pool[0];
}
