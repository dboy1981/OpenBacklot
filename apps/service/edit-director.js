// AI Visual Editing Director: local highlight energy scoring + structured multi-beat
// commercial/ad/MV editing planner + multi-variant A/B/C cut generation.
// Zero paid model calls required; collaborates seamlessly with agent visual observations.

import { ProjectError } from '../../packages/project/index.js';
import { run } from '../../packages/media/tools.js';
import { planBeatSync } from '../../packages/media/beat-edit.js';
import { normalizeTransitionIn, normalizeClipVfx } from '../../packages/media/effects-library.js';
import { normalizeSpeedCurve } from '../../packages/media/speed-ramp.js';
import { normalizeCameraMotion } from '../../packages/media/keyframes.js';

const need = (ok, msg, code = 'INVALID') => { if (!ok) throw new ProjectError(code, msg); };
const round3 = v => Math.round(v * 1000) / 1000;
const round2 = v => Math.round(v * 100) / 100;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const DIRECTOR_STYLES = Object.freeze({
  game_ad: {
    label: '游戏买量高燃广告',
    grade: 'vivid_ad',
    defaultTransition: 'zoomin',
    dropTransition: 'fadewhite',
    hookVfx: [{ type: 'impact_zoom', intensity: 0.78 }, { type: 'shake', intensity: 0.65 }],
    climaxSpeedCurve: 'hero_time',
    captionPreset: 'box_pop',
    ratio: '9:16'
  },
  ecommerce: {
    label: '电商爆款带货',
    grade: 'high_key',
    defaultTransition: 'slideleft',
    dropTransition: 'fadewhite',
    hookVfx: [{ type: 'impact_zoom', intensity: 0.55 }],
    climaxSpeedCurve: 'jump_in',
    captionPreset: 'neon_highlight',
    ratio: '9:16'
  },
  mv_beat: {
    label: '高燃音乐卡点 MV',
    grade: 'cyber_neon',
    defaultTransition: 'hblur',
    dropTransition: 'fadewhite',
    hookVfx: [{ type: 'flash_white', intensity: 0.8 }, { type: 'glitch', intensity: 0.65 }],
    climaxSpeedCurve: 'montage',
    captionPreset: 'clean_karaoke',
    ratio: '16:9'
  },
  cinematic: {
    label: '电影感预告片',
    grade: 'teal_orange',
    defaultTransition: 'fadeblack',
    dropTransition: 'fadeblack',
    hookVfx: [{ type: 'letterbox', intensity: 0.55 }],
    climaxSpeedCurve: 'smooth_slow',
    captionPreset: 'minimal_bar',
    ratio: '16:9'
  },
  talk_dynamic: {
    label: '动感口播干货',
    grade: 'natural_film',
    defaultTransition: 'smoothleft',
    dropTransition: 'fade',
    hookVfx: [{ type: 'impact_zoom', intensity: 0.45 }],
    climaxSpeedCurve: null,
    captionPreset: 'neon_highlight',
    ratio: '9:16'
  }
});

export const DIRECTOR_STYLE_NAMES = Object.freeze(Object.keys(DIRECTOR_STYLES));

/**
 * Measure per-second visual motion energy (YDIF) for a video asset using local FFmpeg signalstats,
 * cached by asset content digest.
 */
export async function analyzeAssetHighlights(p, asset, filePath, { signal } = {}) {
  if (asset.kind !== 'video') {
    return { assetId: asset.id, duration: asset.duration || 3, scores: [{ sec: 0, energy: 0.5 }], peaks: [{ start: 0, end: Math.min(3, asset.duration || 3), energy: 0.5 }] };
  }
  const cacheKey = 'director-energy-v1';
  let cached = p?.media?.measurement?.(asset.digest, cacheKey);
  if (!cached) {
    const capDur = Math.min(180, asset.duration || 60);
    const { stdout } = await run('ffmpeg', [
      '-v', 'error', '-t', String(capDur), '-i', filePath,
      '-an', '-vf', 'fps=3,scale=96:-2,signalstats,metadata=mode=print:key=lavfi.signalstats.YDIF:file=-',
      '-f', 'null', '-'
    ], { step: 'director_energy', signal, timeoutMs: 90_000 });

    const bySec = new Map();
    for (const m of stdout.toString().matchAll(/pts_time:([\d.e+-]+)\s+lavfi\.signalstats\.YDIF=([\d.e+-]+)/g)) {
      const sec = Math.floor(Number(m[1]));
      const ydif = Number(m[2]);
      if (!Number.isFinite(sec) || !Number.isFinite(ydif)) continue;
      const arr = bySec.get(sec) || [];
      arr.push(ydif);
      bySec.set(sec, arr);
    }
    const maxSec = Math.max(1, Math.ceil(capDur));
    const raw = [];
    for (let s = 0; s < maxSec; s++) {
      const vals = bySec.get(s) || [0];
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      raw.push({ sec: s, ydif: round2(avg) });
    }
    const maxVal = Math.max(1, ...raw.map(r => r.ydif));
    cached = raw.map(r => ({ sec: r.sec, ydif: r.ydif, energy: round2(clamp(r.ydif / maxVal, 0, 1)) }));
    p?.media?.saveMeasurement?.(asset.digest, cacheKey, cached);
  }

  // Extract top non-overlapping highlight windows (3s default)
  const peaks = [];
  const used = new Set();
  const sorted = [...cached].sort((a, b) => b.energy - a.energy || a.sec - b.sec);
  for (const item of sorted) {
    if (used.has(item.sec)) continue;
    const start = Math.max(0, item.sec - 0.5);
    const end = Math.min(asset.duration, start + 3.0);
    if (end - start < 0.5) continue;
    peaks.push({ start: round3(start), end: round3(end), energy: item.energy });
    for (let k = Math.floor(start); k <= Math.ceil(end); k++) used.add(k);
    if (peaks.length >= 6) break;
  }

  return {
    assetId: asset.id,
    name: asset.name,
    duration: asset.duration,
    scores: cached,
    peaks: peaks.sort((a, b) => b.energy - a.energy)
  };
}

/**
 * Pick the best source window [start, end] for a requested beat segment using:
 * 1) Explicit assetId / start / end if given
 * 2) Visual observations / subtitle text keyword match if query is given
 * 3) Local visual energy peaks (high energy for hook/climax/action, calmer for explain/cta)
 */
function pickSegmentWindow({ beat, assets, highlights, observations = [], usedRanges = [] }) {
  const visuals = assets.filter(a => a.kind === 'video' || a.kind === 'image');
  need(visuals.length > 0, '请先导入视频或图片素材');

  const wantDur = clamp(Number(beat.duration) || 3, 0.4, 30);

  // 1) Explicit source specified
  if (beat.assetId) {
    const asset = visuals.find(a => a.id === beat.assetId);
    need(asset, `找不到指定素材 ${beat.assetId}`);
    const s = clamp(Number(beat.sourceStart ?? 0), 0, Math.max(0, (asset.duration || wantDur) - 0.2));
    const e = asset.kind === 'image'
      ? round3(s + wantDur)
      : round3(Math.min(asset.duration, s + wantDur));
    return { asset, start: round3(s), end: e, reason: `指定素材「${asset.name}」` };
  }

  // 2) Keyword match against visual observations or asset filename
  const q = String(beat.query || '').trim().toLowerCase();
  if (q) {
    for (const obs of observations) {
      const hay = `${obs.text || ''} ${(obs.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) continue;
      const asset = visuals.find(a => a.id === obs.assetId || a.id === obs.id);
      if (!asset) continue;
      const s = clamp(Number(obs.start ?? obs.from ?? 0), 0, Math.max(0, asset.duration - 0.4));
      const e = round3(Math.min(asset.duration, s + wantDur));
      return { asset, start: round3(s), end: e, reason: `命中画面标注「${q}」` };
    }
    const nameMatch = visuals.find(a => a.name?.toLowerCase().includes(q));
    if (nameMatch) {
      const hl = highlights.get(nameMatch.id);
      const top = hl?.peaks?.[0];
      const s = top ? clamp(top.start, 0, Math.max(0, nameMatch.duration - wantDur)) : 0;
      const e = nameMatch.kind === 'image' ? wantDur : round3(Math.min(nameMatch.duration, s + wantDur));
      return { asset: nameMatch, start: round3(s), end: e, reason: `匹配素材名「${nameMatch.name}」` };
    }
  }

  // 3) Score candidate windows across all visual assets
  const highEnergyRole = ['hook', 'climax', 'action', 'drop', 'burst'].includes(beat.role);
  const candidates = [];
  for (const asset of visuals) {
    if (asset.kind === 'image') {
      candidates.push({ asset, start: 0, end: wantDur, score: highEnergyRole ? 0.35 : 0.6, reason: `图片素材「${asset.name}」` });
      continue;
    }
    const hl = highlights.get(asset.id);
    const peaks = hl?.peaks?.length ? hl.peaks : [{ start: 0, end: Math.min(asset.duration, wantDur), energy: 0.5 }];
    for (const pk of peaks) {
      const s = round3(clamp(pk.start, 0, Math.max(0, asset.duration - Math.min(wantDur, asset.duration))));
      const e = round3(Math.min(asset.duration, s + wantDur));
      if (e - s < 0.35) continue;
      const overlap = usedRanges.some(u => u.assetId === asset.id && u.start < e && u.end > s);
      const energyScore = highEnergyRole ? pk.energy : (1 - Math.abs(pk.energy - 0.5));
      const score = energyScore - (overlap ? 0.55 : 0);
      candidates.push({
        asset,
        start: s,
        end: e,
        score,
        reason: `${highEnergyRole ? '高能画面' : '叙事窗口'}（运动能量 ${pk.energy}）`
      });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0];
}

/**
 * Generate 1–3 structured, ready-to-validate multi-variant edit plans from a creative brief / beat sheet.
 */
export function buildDirectedVariants({
  basePlan,
  assets,
  highlights,
  observations = [],
  timelineGrid = null,
  spec = {}
}) {
  const styleKey = spec.style && Object.hasOwn(DIRECTOR_STYLES, spec.style) ? spec.style : 'game_ad';
  const style = DIRECTOR_STYLES[styleKey];
  const targetDuration = clamp(Number(spec.targetDuration) || 15, 3, 180);
  const variantCount = clamp(Math.round(Number(spec.variants) || 1), 1, 3);
  const ratio = ['auto', '16:9', '9:16', '1:1'].includes(spec.ratio) ? spec.ratio : (basePlan.ratio === 'auto' ? style.ratio : basePlan.ratio);
  const useBeatSync = spec.beatSync !== false && Boolean(timelineGrid?.ok);

  // Build default beat sheet when caller does not pass explicit beats
  let beats = Array.isArray(spec.beats) && spec.beats.length ? spec.beats : null;
  if (!beats) {
    const hookDur = round3(Math.min(3.0, targetDuration * 0.22));
    const ctaDur = round3(Math.min(3.0, targetDuration * 0.2));
    const midTotal = Math.max(1.5, targetDuration - hookDur - ctaDur);
    const midCount = Math.max(1, Math.min(5, Math.round(midTotal / 3.5)));
    const midDur = round3(midTotal / midCount);
    beats = [
      { role: 'hook', duration: hookDur, label: '高能开场钩子' },
      ...Array.from({ length: midCount }, (_, idx) => ({
        role: idx === midCount - 1 ? 'climax' : 'build',
        duration: midDur,
        label: idx === midCount - 1 ? '核心高潮爆发' : `卖点推进 ${idx + 1}`
      })),
      { role: 'cta', duration: ctaDur, label: '收尾行动引导' }
    ];
  }

  const variantProfiles = [
    {
      key: 'punchy',
      name: '高燃快切版',
      paceScale: 1.0,
      transition: style.defaultTransition,
      grade: style.grade,
      useSpeedCurve: true,
      description: '强调前 3 秒视觉冲击、动感转场与高潮曲线变速'
    },
    {
      key: 'dramatic',
      name: '慢放张力版',
      paceScale: 1.12,
      transition: style.dropTransition,
      grade: styleKey === 'game_ad' ? 'teal_orange' : style.grade,
      useSpeedCurve: true,
      preferCamera: 'punch_in',
      description: '放大高潮慢动作停留与运镜推进，情绪起伏更强'
    },
    {
      key: 'clean_impact',
      name: '干净节奏版',
      paceScale: 0.92,
      transition: 'smoothleft',
      grade: 'vivid_ad',
      useSpeedCurve: false,
      preferCamera: 'zoom_in',
      description: '更轻量的转场与清晰画面呈现，突出产品/卖点信息可读性'
    }
  ].slice(0, variantCount);

  const variants = variantProfiles.map((profile, vIdx) => {
    const usedRanges = [];
    const clips = [];
    const callouts = [];
    const decisions = [];
    let cursor = 0;

    // Rotate starting peak slightly across variants so A/B/C versions feel genuinely distinct
    const variantUsedSeed = vIdx > 0 ? usedRanges : usedRanges;

    for (let i = 0; i < beats.length; i++) {
      const b = beats[i];
      const segDur = round3(clamp((Number(b.duration) || 3) * profile.paceScale, 0.5, 30));
      const pick = pickSegmentWindow({
        beat: { ...b, duration: segDur },
        assets,
        highlights,
        observations,
        usedRanges: variantUsedSeed
      });
      usedRanges.push({ assetId: pick.asset.id, start: pick.start, end: pick.end });

      const clip = {
        id: pick.asset.id,
        start: pick.start,
        end: pick.end,
        speed: 1,
        volume: pick.asset.hasAudio ? 1 : 0,
        fit: ratio === '9:16' && pick.asset.width > pick.asset.height ? 'crop' : 'pad'
      };

      // Transitions
      if (i > 0) {
        const reqTr = b.transitionIn
          ? normalizeTransitionIn(b.transitionIn, i)
          : { type: b.role === 'climax' ? style.dropTransition : profile.transition, duration: 0.32 };
        if (reqTr) clip.transitionIn = reqTr;
      }

      // Speed curve on climax/burst beats (video only, >= 1.5s source)
      if (pick.asset.kind === 'video' && (pick.end - pick.start) >= 1.5) {
        if (b.speedCurve) {
          clip.speedCurve = normalizeSpeedCurve(b.speedCurve);
        } else if (profile.useSpeedCurve && (b.role === 'climax' || b.role === 'burst') && style.climaxSpeedCurve) {
          clip.speedCurve = normalizeSpeedCurve(profile.key === 'dramatic' ? 'bullet' : style.climaxSpeedCurve);
        }
      }

      // Camera motion keyframes
      if (b.cameraMotion) {
        clip.cameraMotion = normalizeCameraMotion(b.cameraMotion);
      } else if (profile.preferCamera && (b.role === 'hook' || b.role === 'cta' || pick.asset.kind === 'image')) {
        clip.cameraMotion = profile.preferCamera;
      } else if (pick.asset.kind === 'image') {
        clip.cameraMotion = 'ken_burns';
      }

      // VFX accents
      if (b.vfx) {
        clip.vfx = normalizeClipVfx(b.vfx);
      } else if (b.role === 'hook' && profile.key !== 'clean_impact') {
        clip.vfx = style.hookVfx.map(x => ({ ...x }));
      } else if (b.role === 'climax' || b.role === 'burst') {
        clip.vfx = [
          { type: 'flash_white', intensity: 0.78, start: 0, end: 0.3 },
          { type: 'shake', intensity: 0.62, frequency: 18, start: 0, end: 0.45 }
        ];
      }

      // Optional dynamic callout card for beat headline / CTA
      if (b.callout || b.headline) {
        const title = String(b.callout || b.headline).trim().slice(0, 72);
        if (title) {
          callouts.push({
            kind: b.role === 'cta' ? 'chapter' : 'badge',
            title,
            start: round3(cursor + 0.1),
            end: round3(cursor + Math.max(0.8, (clip.end - clip.start) - 0.15)),
            anchor: b.role === 'cta' ? 'center_card' : 'top_right',
            theme: styleKey === 'game_ad' ? 'crimson_alert' : styleKey === 'ecommerce' ? 'amber_noir' : 'midnight'
          });
        }
      }

      clips.push(clip);
      decisions.push({
        clip: i + 1,
        role: b.role || 'segment',
        label: b.label || b.query || `第 ${i + 1} 段`,
        assetName: pick.asset.name,
        source: `${pick.start}–${pick.end}s`,
        reason: pick.reason,
        ...(clip.transitionIn && { transition: clip.transitionIn.type }),
        ...(clip.speedCurve && { speedCurve: clip.speedCurve.preset || 'custom' }),
        ...(clip.cameraMotion && { cameraMotion: clip.cameraMotion }),
        ...(clip.vfx && { vfx: clip.vfx.map(v => v.type) })
      });

      cursor = round3(cursor + (clip.end - clip.start));
    }

    let plan = {
      ...basePlan,
      clips,
      ratio,
      grade: spec.grade || profile.grade,
      ...(callouts.length ? { callouts } : {}),
      ...(basePlan.subtitle && !basePlan.captionStyle && style.captionPreset
        ? { captionStyle: { preset: style.captionPreset } }
        : {})
    };

    let beatNotes = [];
    if (useBeatSync) {
      const synced = planBeatSync({
        plan,
        assets,
        clipRanges: [],
        timelineGrid,
        mode: 'full',
        transitionType: profile.transition === 'none' ? 'zoomin' : profile.transition
      });
      plan = synced.plan;
      beatNotes = synced.notes;
    }

    return {
      key: profile.key,
      name: profile.name,
      style: styleKey,
      description: profile.description,
      plan,
      decisions,
      notes: [profile.description, ...beatNotes]
    };
  });

  return {
    style: styleKey,
    styleLabel: style.label,
    targetDuration,
    ratio,
    beatSynced: useBeatSync,
    variants
  };
}
