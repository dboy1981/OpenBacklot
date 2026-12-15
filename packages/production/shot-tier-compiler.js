// 制片成本子层：确定性镜头成本分级编译器（Tier 0 复用 · Tier 1 静图 2.5D · Tier 2 常规视频 · Tier 3 Hero 顶配）。
// 纯规则、零 LLM 成本，内置“防 PPT 护栏”（禁止连续 > 2 镜降为静图，且黄金 3 秒钩子与高潮镜锁定 Hero 档）。

import { classifyShotRisk } from './model-routing-matrix.js';

export const SHOT_COST_TIERS = Object.freeze({
  reuse: Object.freeze({
    id: 'reuse',
    tier: 0,
    label: 'Tier 0 · 复用零耗',
    videoCalls: 0,
    imageCalls: 0,
    summary: '复用已有同景别/空镜成片或静态底板，0 视频调用'
  }),
  static_25d: Object.freeze({
    id: 'static_25d',
    tier: 1,
    label: 'Tier 1 · 静图 2.5D 微动',
    videoCalls: 0,
    imageCalls: 1,
    summary: '精修静图 + 本机 2.5D 微推/微摇/视差合成，0 视频调用、零变形穿帮'
  }),
  standard_i2v: Object.freeze({
    id: 'standard_i2v',
    tier: 2,
    label: 'Tier 2 · 常规图生视频',
    videoCalls: 1,
    imageCalls: 0,
    summary: '常规对白/表演/连场视频生成，可按同场批次合并出片'
  }),
  hero_premium: Object.freeze({
    id: 'hero_premium',
    tier: 3,
    label: 'Tier 3 · Hero 顶配镜',
    videoCalls: 1,
    imageCalls: 1,
    summary: '黄金钩子 / 情绪高潮 / 高危物理打斗 / 复杂群戏，优先倾斜顶配视频模型与预算'
  })
});

const PROP_OR_EMPTY_RE = /空镜|远景建筑|外景建立|城市全景|天空|云层|雨滴|窗外|钟表|怀表|车票|信件|信封|纸条|手机屏幕|聊天记录|照片|文档|守则|门牌|招牌|道具特写|物件特写|静物/u;
const DYNAMIC_MOTION_RE = /打斗|搏斗|过招|劈|砍|踹|摔|撞|砸|推倒|奔跑|追逐|飞身|爆破|拥抱|挣扎|转身跑|起身走|推门|开门冲|翻滚|跌倒|哭泣颤抖|大笑/u;
const CAMERA_COMPLEX_RE = /环绕|长镜头跟拍|一镜到底|甩镜|希区柯克|俯冲|穿越/u;

// 静图微动能推近、能摇，拍不出“手离开车票”这类正在发生的变化。
// 只认手与物之间的接触变化和物件自身的状态变化，表情和视线不在此列。
const CHANGE_RE = /松开|松手|(?:手指|指尖|手掌|右手|左手|双手|手)[^，。；,;！？\s]{0,6}离开|放下|放在|放到|放回|拿起|拿出|捡起|拾起|举起|递给|递出|递过|接过|接住|抓住|攥紧|撕开|撕下|撕碎|拆开|翻开|合上|按下|推开|拉开|抽出|掏出|塞进|塞入|点燃|吹灭|倒入|滑落|掉落|摔碎|碎裂|折起|揉皱|盖上|揭开|掀开|摘下|戴上|拧开|擦去|写下|签下/u;
const CHANGE_NEGATED_RE = /不要|不拍|不给|不用|不必|不需|无需|不可|不应|不能|不许|别拍|禁止|避免|省略|跳过|略去|没有|并未|并非|不是/u;
const CHANGE_DONE_BEFORE_RE = /(?:已经?|早已|早就|刚才|此前|先前|方才)[^，。；,;！？]{0,6}$/u;
const CHANGE_DONE_AFTER_RE = /^(?:了|过)?(?:之)?(?:后(?![退面背方座排视])|完|前(?![进方面排])|以后|过后)/u;
const CAMERA_CLAUSE_RE = /^(?:镜头|机位|画面|摄影机|推镜|拉镜|摇镜)/u;
const HAND_RE = /手指|指尖|手掌|右手|左手|双手|手/u;

/** 一句话里“必须看见的变化”是哪个动作词。“手指离开车票”取“离开”，便于和审片记录的措辞对上。 */
export function changeVerb(clause = '') {
  const hit = CHANGE_RE.exec(String(clause));
  if (!hit) return null;
  return /离开$/u.test(hit[0]) ? '离开' : hit[0];
}

/**
 * 分镜是否写明了必须看见的变化。返回这些动作的原文（最多三拍），没有则为 null。
 * 否定（不拍松手过程）、已完成的结果（手已离开、松手后的空桌）和没有施动者的静物描述
 * （车票放在桌上的特写）都不算。
 */
export function requiredChange(shot = {}) {
  const chars = Array.isArray(shot.characters) ? shot.characters.filter(c => typeof c === 'string' && c) : [];
  const clauses = String(shot.action || '').split(/[，。；,;！？\n]/u).map(c => c.trim()).filter(Boolean);
  let agentSeen = false;
  const beats = [];
  for (const clause of clauses) {
    if (CAMERA_CLAUSE_RE.test(clause)) continue;
    if (chars.some(name => clause.includes(name))) agentSeen = true;
    const hit = CHANGE_RE.exec(clause);
    if (!hit) continue;
    const before = clause.slice(0, hit.index), after = clause.slice(hit.index + hit[0].length);
    if (CHANGE_NEGATED_RE.test(before)) continue;
    if (CHANGE_DONE_BEFORE_RE.test(before) || /已经?|早已/u.test(hit[0]) || CHANGE_DONE_AFTER_RE.test(after)) continue;
    const hasAgent = agentSeen || HAND_RE.test(clause) || /[把将]/u.test(before);
    if (!hasAgent) continue;
    beats.push(clause.length <= 40 ? clause : hit[0]);
  }
  return beats.length ? { beats: beats.slice(0, 3) } : null;
}

/**
 * 对单集分镜数组执行确定性 4 级成本编译，并产出整集调用预算与省钱测算。
 */
export function compileShotTiers(shots = [], {
  maxConsecutiveStatic = 2,
  director = null,
  acceptedShotIds = null
} = {}) {
  const list = Array.isArray(shots) ? shots : [];
  const acceptedSet = acceptedShotIds instanceof Set
    ? acceptedShotIds
    : new Set(Array.isArray(acceptedShotIds) ? acceptedShotIds : []);
  const archetype = director?.tension_profile?.archetype ?? null;
  const hookWindowSec = Number(director?.tension_profile?.hook_window_sec ?? 3);

  let elapsedSec = 0;
  let consecutiveStatic = 0;
  const items = [];

  for (let i = 0; i < list.length; i++) {
    const shot = list[i] || {};
    const seq = Number(shot.seq ?? i + 1);
    const duration = Math.max(0.5, Number(shot.duration ?? 3));
    const startSec = elapsedSec;
    elapsedSec += duration;

    const chars = Array.isArray(shot.characters) ? shot.characters.filter(Boolean) : [];
    const hasSpokenDialogue = Boolean(String(shot.line || '').trim()) && shot.speech_mode !== 'voiceover';
    const isVoiceover = Boolean(String(shot.line || '').trim()) && shot.speech_mode === 'voiceover';
    const text = `${shot.action || ''} ${shot.video_prompt || ''} ${shot.camera || ''} ${shot.framing || ''}`;
    const role = String(shot.dramatic_role || '').toLowerCase();
    const risk = classifyShotRisk(shot);

    const isHook = seq === 1 || role === 'hook' || startSec < Math.max(2, hookWindowSec * 0.8);
    const isClimax = role === 'climax' || role === 'twist' || role === 'cliffhanger' || i === list.length - 1 && list.length >= 4 && role === 'reversal';
    const isHeroAction = risk === 'physics_action' || CAMERA_COMPLEX_RE.test(text);
    const isComplexEnsemble = chars.length >= 3 && hasSpokenDialogue;

    let tierId = 'standard_i2v';
    let reason = '常规叙事/对白镜头，适合标准视频模型或同场连拍';
    let downgradedFromStaticGuard = false;
    let protectedAction = null;

    if (shot.id && acceptedSet.has(shot.id)) {
      tierId = 'reuse';
      reason = '已有已采纳成片，直接复用（0 付费视频调用）';
    } else if (isHook || isClimax || isHeroAction || isComplexEnsemble) {
      tierId = 'hero_premium';
      if (isHook) reason = '开篇黄金钩子镜，锁定 Hero 顶配预算以保障完播留存';
      else if (isClimax) reason = '核心高潮/反转卡点镜，锁定 Hero 顶配预算';
      else if (isHeroAction) reason = `高危物理/复杂运镜（${risk}），锁定 Hero 顶配并建议先核对模型矩阵`;
      else reason = '多人同框复杂调度，锁定 Hero 顶配';
    } else {
      const noCharsOrProp = chars.length === 0 || (PROP_OR_EMPTY_RE.test(text) && !hasSpokenDialogue);
      const shortStaticReaction = !hasSpokenDialogue && duration <= 2.5 && !DYNAMIC_MOTION_RE.test(text) && /特写|近景|全景|远景/u.test(shot.framing || '');
      const voiceoverStill = isVoiceover && !DYNAMIC_MOTION_RE.test(text) && duration <= 4.5;
      const staticCandidate = !DYNAMIC_MOTION_RE.test(text) && (noCharsOrProp || voiceoverStill || shortStaticReaction);

      const change = staticCandidate ? requiredChange(shot) : null;
      if (change) {
        // 只撤掉静图建议，不替作者决定补拍：先找拍到这段动作的原片，没有再只补这一段。
        protectedAction = { beats: change.beats, excluded: 'static_25d' };
        reason = `分镜写明要看见“${change.beats.join('、')}”，静图微动拍不出这段变化，保留视频。先核对已有原片是否拍到，没有再只补这段动作`;
      } else if (staticCandidate) {
        if (consecutiveStatic < maxConsecutiveStatic && archetype !== 'action_escalate') {
          tierId = 'static_25d';
          if (chars.length === 0) reason = '无人环境空镜/氛围过渡，用精修静图 + 本机 2.5D 微推微摇即可出片（0 视频调用）';
          else if (PROP_OR_EMPTY_RE.test(text)) reason = '道具/文字信息插入特写，精修静图 + 2.5D 推镜清晰度更高且零文字乱码';
          else if (voiceoverStill) reason = '画外音独白铺陈镜，精修静图 + 2.5D 慢推配合配音即可自然衔接';
          else reason = '≤2.5 秒静态凝视/反应切镜，精修静图 + 2.5D 微动省去视频抽卡';
        } else {
          tierId = 'standard_i2v';
          downgradedFromStaticGuard = true;
          reason = `命中防 PPT 护栏（已连续 ${consecutiveStatic} 镜静图或高密度动作原型），保留常规视频生成`;
        }
      }
    }

    if (tierId === 'static_25d') consecutiveStatic += 1;
    else consecutiveStatic = 0;

    const meta = SHOT_COST_TIERS[tierId];
    items.push({
      seq,
      shotId: shot.id ?? `S${String(seq).padStart(2, '0')}`,
      tier: meta.tier,
      tierId,
      label: meta.label,
      shotRisk: risk,
      duration,
      estimatedVideoCalls: meta.videoCalls,
      estimatedImageCalls: meta.imageCalls,
      reason,
      ...(downgradedFromStaticGuard ? { guardedAgainstStaticStreak: true } : {}),
      ...(protectedAction ? { protectedAction } : {})
    });
  }

  const counts = { reuse: 0, static_25d: 0, standard_i2v: 0, hero_premium: 0 };
  for (const it of items) counts[it.tierId] = (counts[it.tierId] ?? 0) + 1;

  const totalShots = items.length;
  const baselineVideoCalls = totalShots;
  const minVideoCalls = counts.standard_i2v + counts.hero_premium;
  // Hero 镜通常预留 1.5x 重拍余量，常规镜约 1.25x
  const realisticMaxVideoCalls = Math.max(
    minVideoCalls,
    Math.ceil(counts.hero_premium * 1.6 + counts.standard_i2v * 1.25)
  );
  const savedVideoCalls = Math.max(0, baselineVideoCalls - minVideoCalls);
  const savingsPercent = baselineVideoCalls > 0 ? Math.round((savedVideoCalls / baselineVideoCalls) * 100) : 0;

  const summaryParts = [];
  if (counts.hero_premium) summaryParts.push(`Hero 顶配 ${counts.hero_premium} 镜`);
  if (counts.standard_i2v) summaryParts.push(`常规视频 ${counts.standard_i2v} 镜`);
  if (counts.static_25d) summaryParts.push(`静图 2.5D 省钱镜 ${counts.static_25d} 镜`);
  if (counts.reuse) summaryParts.push(`可复用 ${counts.reuse} 镜`);

  const summaryLine = totalShots
    ? `共 ${totalShots} 镜（${summaryParts.join(' · ')}）→ 预计视频调用 ${minVideoCalls}–${realisticMaxVideoCalls} 次`
      + (savedVideoCalls > 0 ? `（相比全镜直出省约 ${savingsPercent}%）` : '')
    : '暂无分镜数据';

  return {
    totalShots,
    counts,
    estimatedVideoCalls: { min: minVideoCalls, max: realisticMaxVideoCalls, baseline: baselineVideoCalls, saved: savedVideoCalls, savingsPercent },
    summaryLine,
    shots: items
  };
}

export function classifySingleShotTier(shots = [], targetShotOrSeq, opts = {}) {
  const report = compileShotTiers(shots, opts);
  const hit = report.shots.find(s => s.shotId === String(targetShotOrSeq) || s.seq === Number(targetShotOrSeq)) ?? null;
  return { shotTier: hit, summaryLine: report.summaryLine, counts: report.counts };
}
