// 声明式剪辑方案（Cut Plan / EDL）：连接 AI 粗剪编排、声学张力编译、本地 FFmpeg 主合成引擎与 NLE（FCPXML / OTIO / 剪映）导出。
import { COLOR_GRADES, ACOUSMETRE_FILTERS, PSYCHOACOUSTIC_CUES, ROOM_TONE_PRESETS, SCENE_TRANSITIONS, usableSegments } from '../media/compose.js';
import { computeAutoTrim } from '../media/post-repair.js';
import { resolveStageForShot } from './visual-structure.js';

const IMPACT_SFX_CUE = /拍桌|砸|撞|推门|拔刀|摔|炸|枪|啪|碎|重击|击中|裂|门响|雷/u;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

/**
 * 根据导演设定、场次/环境关键词自动推荐 Room Tone 底噪预设。
 */
export function recommendRoomTonePreset({ director = null, shots = [] } = {}) {
  const audioBed = String(director?.lighting_and_color?.audio_bed_preset ?? director?.audio_bed_preset ?? '').toLowerCase();
  if (audioBed && Object.hasOwn(ROOM_TONE_PRESETS, audioBed)) return audioBed;
  const text = [
    audioBed,
    director?.visual_style ?? '',
    ...shots.map(s => `${s.scene ?? ''} ${s.sfx_cues ?? ''} ${s.sound ?? ''}`)
  ].join(' ').toLowerCase();
  if (/雨|rain|暴雨|雷雨|屋檐滴水/.test(text)) return 'rain_soft';
  if (/夜|风|山|荒野|天台|走廊|wind|night/.test(text)) return 'night_wind';
  if (/街|城|马路|车流|站台|电车|subway|city|street/.test(text)) return 'city_distant';
  if (/咖啡|客厅|暖|书房|卧室|warm|cafe/.test(text)) return 'warm_room';
  return 'indoor_quiet';
}

/**
 * 按分镜 sfx_cues 文本关键词，从全局素材库（category='sfx'）自动匹配最贴合的音效条目。
 */
export function matchSfxFromLibrary(sfxText, libraryItems = []) {
  const raw = String(sfxText ?? '').trim();
  if (!raw || !Array.isArray(libraryItems) || !libraryItems.length) return [];
  const sfxPool = libraryItems.filter(it => it && it.kind === 'audio' && (it.category === 'sfx' || !it.category));
  if (!sfxPool.length) return [];

  const tokens = raw
    .split(/[、，,；;。/|\s]+/)
    .map(t => t.trim())
    .filter(t => t.length >= 2);
  if (!tokens.length) return [];

  const matched = [];
  const usedIds = new Set();
  // The user's own recordings are tried first. Built-in synthesized sounds only fill what is left.
  // Built-in rain and wind stay out: the planner already covers them with room tone.
  const pools = [sfxPool.filter(it => it.source !== 'builtin'), sfxPool.filter(it => it.source === 'builtin' && !it.roomTone)];
  for (const tok of tokens) {
    const lowTok = tok.toLowerCase();
    let best = null;
    let bestScore = 0;
    for (const pool of pools) {
      for (const item of pool) {
        if (usedIds.has(item.id)) continue;
        const hay = [item.name ?? '', ...(item.tags ?? []), item.relPath ?? ''].join(' ').toLowerCase();
        let score = 0;
        if (hay.includes(lowTok)) score += 3;
        else {
          // 2-char Chinese bigram / word overlap
          for (let i = 0; i <= lowTok.length - 2; i++) {
            const gram = lowTok.slice(i, i + 2);
            if (hay.includes(gram)) score += 1;
          }
        }
        if (score > bestScore) {
          bestScore = score;
          best = item;
        }
      }
      if (best && bestScore >= 2) break;
    }
    if (best && bestScore >= 2) {
      usedIds.add(best.id);
      matched.push({
        sfx: best.id,
        name: best.name,
        keyword: tok,
        // Built-in sounds carry their own level: a wind bed sits far lower than an impact.
        volume: Number(best.volume) > 0 ? Number(best.volume) : 0.65,
        score: bestScore
      });
    }
  }
  return matched;
}

/**
 * 校验并规范化 Cut Plan，保证非法参数不会破坏渲染管线。
 */
export function validateCutPlan(raw, { episode = null } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('cutPlan 须为 JSON 对象');
  }
  const ep = episode ?? (Number.isSafeInteger(Number(raw.episode)) ? Number(raw.episode) : 1);
  const shotsIn = Array.isArray(raw.shots) ? raw.shots : [];
  // Only explicit timeline plans use the array as ordered clip instances. Old plans are per-shot overrides.
  const timeline = raw.timeline === true;
  if (timeline && (!shotsIn.length || shotsIn.length > 2000)) throw new Error('整集时间轴须包含 1 至 2000 个片段');
  const shots = shotsIn.map((s, idx) => {
    if (!s || typeof s !== 'object') throw new Error(`cutPlan.shots[${idx}] 须为对象`);
    const seq = Number.isSafeInteger(Number(s.seq)) ? Number(s.seq) : idx + 1;
    const inSec = s.in != null ? Math.max(0, num(s.in, 0)) : null;
    const outSec = s.out != null ? Math.max(0, num(s.out, 0)) : null;
    if (inSec != null && outSec != null && outSec <= inSec + 0.1) {
      throw new Error(`第 ${seq} 镜 cutPlan 的 out(${outSec}) 须大于 in(${inSec})`);
    }
    if (timeline && (!s.shotId || !(seq > 0) || inSec == null || outSec == null || outSec - inSec < 0.1999 || outSec > 86400)) {
      throw new Error('时间轴第 ' + (idx + 1) + ' 段缺少镜头或有效的入出点（至少 0.2 秒）');
    }
    const keeps = !timeline && s.keepSegments ? usableSegments(s.keepSegments) : null;
    const speed = s.speed != null ? clamp(num(s.speed, 1), 0.5, 2.0) : 1;
    const audioLead = s.audioLead != null ? clamp(num(s.audioLead, 0), 0, 2.0) : (s.audio_lead != null ? clamp(num(s.audio_lead, 0), 0, 2.0) : null);
    const audioTail = s.audioTail != null ? clamp(num(s.audioTail, 0), 0, 2.0) : (s.audio_tail != null ? clamp(num(s.audio_tail, 0), 0, 2.0) : null);

    let transitionIn = null;
    if (s.transitionIn && s.transitionIn !== 'none') {
      const trType = typeof s.transitionIn === 'string' ? s.transitionIn : s.transitionIn.type;
      if (trType && trType !== 'none') {
        if (!SCENE_TRANSITIONS.includes(trType)) {
          throw new Error(`第 ${seq} 镜转场类型 ${trType} 无效，可选：${SCENE_TRANSITIONS.join(' / ')}`);
        }
        const trDur = clamp(num(typeof s.transitionIn === 'object' ? s.transitionIn.duration : 0.35, 0.35), 0.15, 1.0);
        transitionIn = { type: trType, duration: Number(trDur.toFixed(3)) };
      }
    }

    const sfxCues = Array.isArray(s.sfxCues)
      ? s.sfxCues
          .filter(c => c && (c.sfx || c.file || c.kind === 'foley_footsteps'))
          .map(c => ({
            ...(c.kind === 'foley_footsteps' ? { kind: c.kind } : { sfx: String(c.sfx ?? c.file).trim() }),
            offset: Math.max(timeline ? -2 : 0, num(c.offset, 0)),
            volume: c.kind === 'foley_footsteps' ? clamp(num(c.volume, 0.18), 0.01, 0.35) : clamp(num(c.volume, 0.65), 0.05, 1.5),
            ...(c.duration != null ? { duration: Math.max(0.1, num(c.duration, 0)) } : {}),
            ...(c.label ? { label: String(c.label).slice(0, 60) } : {})
          }))
      : [];

    const rawCues = Array.isArray(s.cues) ? s.cues : (Array.isArray(s.subtitleCues) ? s.subtitleCues : null);
    const cues = rawCues
      ? rawCues.slice(0, 40).map((c, ci) => {
          const text = String(c?.text ?? '').trim().slice(0, 300);
          const start = Math.max(0, num(c?.start, -1));
          const end = num(c?.end, -1);
          if (!text || !(end > start + 0.05)) throw new Error(`第 ${seq} 镜字幕第 ${ci + 1} 条时间或文案无效`);
          return { start: Number(start.toFixed(3)), end: Number(end.toFixed(3)), text };
        })
      : [];

    return {
      seq,
      ...(s.shotId ? { shotId: String(s.shotId) } : {}),
      ...(inSec != null ? { in: Number(inSec.toFixed(3)) } : {}),
      ...(outSec != null ? { out: Number(outSec.toFixed(3)) } : {}),
      ...(keeps ? { keepSegments: keeps } : {}),
      ...(Math.abs(speed - 1) > 0.005 ? { speed: Number(speed.toFixed(3)) } : {}),
      ...(audioLead != null && (timeline || audioLead > 0) ? { audioLead: Number(audioLead.toFixed(3)) } : {}),
      ...(audioTail != null && (timeline || audioTail > 0) ? { audioTail: Number(audioTail.toFixed(3)) } : {}),
      ...(transitionIn ? { transitionIn } : {}),
      ...(sfxCues.length ? { sfxCues } : {}),
      ...(cues.length ? { cues } : {}),
      ...(s.colorMatch !== undefined ? { colorMatch: Boolean(s.colorMatch) } : {}),
      ...(s.colorGradePreset && Object.hasOwn(COLOR_GRADES, s.colorGradePreset) && s.colorGradePreset !== 'none' ? { colorGradePreset: s.colorGradePreset } : {}),
      ...(s.voiceFilter && Object.hasOwn(ACOUSMETRE_FILTERS, s.voiceFilter) && s.voiceFilter !== 'none' ? { voiceFilter: s.voiceFilter } : {}),
      ...(s.audioPan != null && Math.abs(Number(s.audioPan)) >= 0.04 ? { audioPan: Number(clamp(num(s.audioPan, 0), -0.65, 0.65).toFixed(2)) } : {}),
      ...(s.note ? { note: String(s.note).slice(0, 240) } : {})
    };
  });

  let roomTone = null;
  if (raw.roomTone) {
    if (typeof raw.roomTone === 'string') {
      if (raw.roomTone !== 'none') {
        if (!Object.hasOwn(ROOM_TONE_PRESETS, raw.roomTone)) {
          throw new Error(`roomTone 预设 ${raw.roomTone} 无效`);
        }
        roomTone = { preset: raw.roomTone, volume: ROOM_TONE_PRESETS[raw.roomTone].defaultVolume };
      }
    } else if (typeof raw.roomTone === 'object') {
      const preset = raw.roomTone.preset && raw.roomTone.preset !== 'none' ? raw.roomTone.preset : null;
      if (preset && !Object.hasOwn(ROOM_TONE_PRESETS, preset)) {
        throw new Error(`roomTone 预设 ${preset} 无效`);
      }
      const file = raw.roomTone.file ? String(raw.roomTone.file).trim() : null;
      if (preset || file) {
        roomTone = {
          ...(preset ? { preset } : {}),
          ...(file ? { file } : {}),
          volume: clamp(num(raw.roomTone.volume, ROOM_TONE_PRESETS[preset]?.defaultVolume ?? 0.016), 0.002, 0.3)
        };
      }
    }
  }

  const bgmTracks = Array.isArray(raw.bgmTracks)
    ? raw.bgmTracks
        .filter(t => t && (t.bgm || t.file))
        .map(t => ({
          bgm: String(t.bgm ?? t.file).trim(),
          start: Math.max(0, num(t.start, 0)),
          ...(t.end != null ? { end: Math.max(0.1, num(t.end, 0)) } : {}),
          volume: clamp(num(t.volume, 0.16), 0.02, 1.0),
          fadeIn: clamp(num(t.fadeIn, 0.6), 0, 5),
          fadeOut: clamp(num(t.fadeOut, 0.8), 0, 5)
        }))
    : [];

  const bgmEnvelopes = Array.isArray(raw.bgmEnvelopes)
    ? raw.bgmEnvelopes
        .filter(e => e && num(e.end, 0) > num(e.start, 0))
        .map(e => ({
          start: Number(Math.max(0, num(e.start, 0)).toFixed(3)),
          end: Number(Math.max(0, num(e.end, 0)).toFixed(3)),
          volume: Number(clamp(num(e.volume, 0.16), 0.01, 1.0).toFixed(3)),
          ...(e.kind ? { kind: String(e.kind).slice(0, 32) } : {})
        }))
    : [];

  const sfxTracks = Array.isArray(raw.sfxTracks)
    ? raw.sfxTracks
        .filter(t => t && (t.sfx || t.file))
        .map(t => ({
          sfx: String(t.sfx ?? t.file).trim(),
          at: Number(Math.max(0, num(t.at, 0)).toFixed(3)),
          volume: Number(clamp(num(t.volume, 0.65), 0.05, 1.5).toFixed(3)),
          ...(t.duration != null ? { duration: Number(Math.max(0.1, num(t.duration, 0)).toFixed(3)) } : {}),
          ...(t.seq != null ? { seq: Number(t.seq) } : {}),
          ...(t.label ? { label: String(t.label).slice(0, 60) } : {})
        }))
    : [];

  const audioCrossfadeMs = clamp(Math.round(num(raw.audioCrossfadeMs, 20)), 0, 80);

  const psychoCues = Array.isArray(raw.psychoCues)
    ? raw.psychoCues
        .filter(c => c && Object.hasOwn(PSYCHOACOUSTIC_CUES, c.kind) && num(c.duration, 0) >= 0.2)
        .map(c => ({
          kind: c.kind,
          at: Number(Math.max(0, num(c.at, 0)).toFixed(3)),
          duration: Number(clamp(num(c.duration, 1.2), 0.2, 12).toFixed(3)),
          volume: Number(clamp(num(c.volume, PSYCHOACOUSTIC_CUES[c.kind].defaultVolume), 0.01, 0.65).toFixed(4)),
          ...(c.seq != null ? { seq: Number(c.seq) } : {})
        }))
        .slice(0, 24)
    : [];

  return {
    version: 1,
    ...(timeline ? { timeline: true, ...(raw.storyboardRevision ? { storyboardRevision: String(raw.storyboardRevision) } : {}) } : {}),
    episode: ep,
    generatedBy: ['auto', 'agent', 'user'].includes(raw.generatedBy) ? raw.generatedBy : 'agent',
    ...(typeof raw.autoMix === 'boolean' ? { autoMix: raw.autoMix } : {}),
    autoTrim: !timeline && raw.autoTrim !== false,
    colorMatch: raw.colorMatch !== false,
    alignSubtitles: raw.alignSubtitles !== false,
    audioCrossfadeMs,
    ...(roomTone ? { roomTone } : timeline ? { roomTone: 'none' } : {}),
    ...(bgmTracks.length ? { bgmTracks } : {}),
    ...(bgmEnvelopes.length ? { bgmEnvelopes } : {}),
    ...(sfxTracks.length ? { sfxTracks } : {}),
    ...(psychoCues.length ? { psychoCues } : {}),
    shots,
    ...(raw.summary ? { summary: raw.summary } : {}),
    updatedAt: raw.updatedAt || new Date().toISOString()
  };
}

/**
 * 基于整集分镜、机器检测报告（measure）、语音对齐结果（speechAlignments）、导演设定与素材库，
 * 自动生成一份结构化 AI 粗剪方案（Cut Plan），供 AI/人工审阅微调后直接交给合成引擎执行。
 */
export function generateAutoCutPlan({
  episode = 1,
  shots = [],
  measurements = {},
  speechAlignments = {},
  usableRangesByShot = {},
  director = null,
  libraryItems = [],
  options = {}
} = {}) {
  const enableAutoTrim = options.autoTrim !== false;
  const enableJlCut = options.jlCut !== false;
  const enableTransitions = options.transitions !== false;
  const sceneTransitionType = SCENE_TRANSITIONS.includes(options.sceneTransition) && options.sceneTransition !== 'none'
    ? options.sceneTransition
    : 'fadeblack';
  const enableColorMatch = options.colorMatch !== false;
  const roomTonePreset = options.roomTonePreset && options.roomTonePreset !== 'auto'
    ? options.roomTonePreset
    : recommendRoomTonePreset({ director, shots });

  const planShots = [];
  let totalTrimmedSec = 0;
  let jlCutCount = 0;
  let transitionCount = 0;
  let matchedSfxCount = 0;
  let colorScriptStageCount = 0;

  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i];
    const prev = i > 0 ? shots[i - 1] : null;
    const pt = { tension: 5, duration: Number(shot.duration) || 4 };
    const key = shot.id ?? String(shot.seq);
    const m = measurements[key] ?? measurements[String(shot.seq)] ?? null;
    const align = speechAlignments[key] ?? speechAlignments[String(shot.seq)] ?? null;
    const rawUsable = usableRangesByShot[key] ?? usableRangesByShot[String(shot.seq)] ?? null;
    const keepSegments = usableSegments(rawUsable);
    const notes = [];

    const entry = {
      seq: shot.seq ?? i + 1,
      ...(shot.id ? { shotId: shot.id } : {}),
      colorMatch: enableColorMatch
    };

    // 0) 分幕 Pixar Color Script 调色预设与离画声源（Acousmêtre）自动推导
    const stageInfo = resolveStageForShot(shot, { index: i, total: shots.length, director });
    if (stageInfo.stage?.color_grade_override && stageInfo.stage.color_grade_override !== 'none') {
      entry.colorGradePreset = stageInfo.stage.color_grade_override;
      colorScriptStageCount++;
      notes.push(`分幕 Color Script（${stageInfo.stage.stage}）套用 ${entry.colorGradePreset}`);
    }
    // 1) 多段可用区间优先，其次走机器 Auto-Trim
    if (keepSegments && keepSegments.length > 1) {
      entry.keepSegments = keepSegments;
      notes.push(`按人工标定的 ${keepSegments.length} 段可用区间剔除坏段`);
    } else if (keepSegments && keepSegments.length === 1) {
      entry.in = keepSegments[0].start;
      entry.out = keepSegments[0].end;
      notes.push(`按标定可用区间 ${entry.in}–${entry.out}s`);
    } else if (enableAutoTrim && m) {
      const trim = computeAutoTrim(m, {
        hasLine: Boolean(shot.line?.trim()),
        targetDuration: shot.duration,
        speechRanges: align?.speechRanges ?? null
      });
      if (trim.trimmed) {
        entry.in = trim.start;
        entry.out = trim.end;
        totalTrimmedSec += trim.headCut + trim.tailCut;
        notes.push(...trim.reasons);
      }
    }

    // 2) 场次切换转场（scene 变化时自动插入轻柔淡黑/叠化）
    const sceneChanged = Boolean(prev && shot.scene && prev.scene && String(shot.scene).trim() !== String(prev.scene).trim());
    if (enableTransitions && sceneChanged) {
      entry.transitionIn = { type: sceneTransitionType, duration: 0.35 };
      transitionCount++;
      notes.push(`场次切换（${prev.scene} → ${shot.scene}）加 ${sceneTransitionType} 0.35s 转场`);
    }

    // 3) 声学张力 J/L-Cut 与场间 Pre-Lap 推导（Leake SIGGRAPH + Randy Thom）
    // 原声出镜对白镜（无独立配音轨）严禁自动加 J-Cut 提前入声，否则会造成 0.35–0.45s 声早于口型错位。
    const hasDubVoice = Boolean(options.hasDubVoiceByShot?.[key] ?? options.hasDubVoiceByShot?.[String(shot.seq)]);
    const isOriginalAudioDialogue = Boolean(shot.line?.trim()) && !hasDubVoice && (options.voiceMode === 'original' || options.hasDubVoiceByShot != null);
    const explicitLead = Number(shot.audio_lead ?? shot.audioLead) || 0;
    const explicitTail = Number(shot.audio_tail ?? shot.audioTail) || 0;
    if (explicitLead > 0) {
      entry.audioLead = Number(clamp(explicitLead, 0, 2).toFixed(3));
      jlCutCount++;
      notes.push(`按分镜设 J-Cut 提前入声 ${entry.audioLead}s`);
    } else if (enableJlCut && !isOriginalAudioDialogue && i > 0 && sceneChanged && (pt.tension >= 6 || shot.line?.trim())) {
      entry.audioLead = 0.45;
      jlCutCount++;
      notes.push('场次切换前加 0.45s Pre-Lap J-Cut 声先于画牵引悬念');
    } else if (enableJlCut && !isOriginalAudioDialogue && i > 0 && !sceneChanged && shot.line?.trim() && prev && !prev.line?.trim()) {
      entry.audioLead = 0.35;
      jlCutCount++;
      notes.push('同场反应/空镜切对白镜，自动加 0.35s J-Cut 提前入声');
    }
    if (explicitTail > 0) {
      entry.audioTail = Number(clamp(explicitTail, 0, 2).toFixed(3));
      if (!entry.audioLead) jlCutCount++;
      notes.push(`按分镜设 L-Cut 声音延后覆画 ${entry.audioTail}s`);
    } else if (enableJlCut && i > 0 && !sceneChanged && prev?.line?.trim() && (!shot.line?.trim() || shot.dramatic_role === 'reaction')) {
      const prevEntry = planShots[i - 1];
      if (prevEntry && !prevEntry.audioTail) {
        const tailSec = Number(clamp(0.45 + (pt.tension / 10) * 0.35, 0.45, 0.8).toFixed(2));
        prevEntry.audioTail = tailSec;
        jlCutCount++;
        prevEntry.note = [prevEntry.note, `切听者反应镜自动加 ${tailSec}s L-Cut 滞留声音`].filter(Boolean).join('；');
      }
    }

    // 4) 动作拟音 SFX 自动匹配全局库（Chion Synchresis 冲击点对齐）
    const sfxMatches = matchSfxFromLibrary(shot.sfx_cues, libraryItems);
    if (sfxMatches.length) {
      const shotDur = Math.max(1, Number(shot.duration) || pt.duration || 4);
      const speechEnd = align?.speechRanges?.length ? align.speechRanges.at(-1).end : null;
      const isImpact = IMPACT_SFX_CUE.test([shot.action, shot.sfx_cues].filter(Boolean).join(' '));
      const baseOffset = speechEnd != null && speechEnd < shotDur - 0.3
        ? Math.min(shotDur - 0.25, speechEnd + 0.08)
        : isImpact
          ? Math.min(shotDur * 0.45, 1.1)
          : 0.2;
      entry.sfxCues = sfxMatches.map((sm, idx) => ({
        sfx: sm.sfx,
        offset: Number(clamp(baseOffset + idx * 0.55, 0.05, Math.max(0.2, shotDur - 0.15)).toFixed(2)),
        volume: sm.volume,
        label: sm.keyword
      }));
      matchedSfxCount += sfxMatches.length;
      notes.push(`Synchresis 拟音对齐：${sfxMatches.map(s => s.name).join('、')}`);
    }

    if (notes.length) entry.note = notes.join('；');
    planShots.push(entry);
  }

  const bgmEnvelopes = options.tensionBgmEnvelopes === false
    ? []
    : [];
  const psychoCues = options.psychoCues === false
    ? []
    : [];
  const silenceDropCount = bgmEnvelopes.filter(e => e.kind === 'strategic_silence').length;

  return validateCutPlan({
    version: 1,
    episode,
    generatedBy: 'auto',
    autoTrim: enableAutoTrim,
    colorMatch: enableColorMatch,
    alignSubtitles: options.alignSubtitles !== false,
    audioCrossfadeMs: options.audioCrossfadeMs ?? 20,
    ...(roomTonePreset && roomTonePreset !== 'none' ? { roomTone: { preset: roomTonePreset, volume: ROOM_TONE_PRESETS[roomTonePreset]?.defaultVolume ?? 0.016 } } : {}),
    ...(bgmEnvelopes.length ? { bgmEnvelopes } : {}),
    ...(psychoCues.length ? { psychoCues } : {}),
    shots: planShots,
    summary: {
      shotCount: planShots.length,
      trimmedShots: planShots.filter(s => s.in != null || s.out != null || s.keepSegments?.length).length,
      totalTrimmedSeconds: Number(totalTrimmedSec.toFixed(2)),
      jlCutCount,
      transitionCount,
      matchedSfxCount,
      colorScriptStageCount,
      silenceDropCount,
      bgmEnvelopeCount: bgmEnvelopes.length,
      psychoCueCount: psychoCues.length,
      roomTonePreset: roomTonePreset || 'none'
    }
  }, { episode });
}

// A shot can occur several times after splitting it. Identity is always checked against the accepted board.
export function resolveTimelineClips(plan, board, only = null) {
  const byId = new Map(board.shots.map(shot => [shot.id, shot]));
  const filter = only?.length ? new Set(only.map(String)) : null;
  const covered = new Set();
  const result = [];
  for (const clip of plan.shots) {
    const shot = byId.get(clip.shotId);
    if (!shot || shot.seq !== clip.seq) throw new Error('第 ' + clip.seq + ' 镜与当前分镜不符，请在整集时间轴核对后重新保存');
    covered.add(shot.id);
    if (!filter || filter.has(shot.id) || filter.has(String(shot.seq))) result.push({ shot, clip });
  }
  if (covered.size !== byId.size) throw new Error('分镜已有新增镜头，请在整集时间轴核对后重新保存');
  if (!result.length) throw new Error('试剪没有选中时间轴上的任何片段');
  return result;
}
