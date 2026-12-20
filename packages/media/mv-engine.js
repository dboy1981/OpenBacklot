// Music MV Studio Engine: song-structure-aware beat/section slot choreography,
// genre visual styling, drop VFX/speed-ramp placement, and multi-variant MV planning.

import { decodeMono, spectralFeatures, buildSongTimeline, roleLabel } from './song-analysis.js';
import { detectEnergyDrops } from './beat-edit.js';
import { normalizeSpeedCurve } from './speed-ramp.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round3 = v => Math.round(v * 1000) / 1000;
const round2 = v => Math.round(v * 100) / 100;

export const MV_PRESETS = Object.freeze({
  cyber_edm: {
    label: '赛博电音卡点',
    description: '高密度拍点快切、故障/色差/频闪与赛博霓虹调色',
    grade: 'cyber_neon',
    ratio: '16:9',
    captionPreset: 'clean_karaoke',
    sectionBeats: { intro: 8, verse: 4, build: 2, chorus: 2, bridge: 4, outro: 8 },
    transitions: { intro: 'fade', verse: 'hblur', build: 'slideleft', chorus: 'zoomin', drop: 'fadewhite', outro: 'fadeblack' },
    chorusVfx: [{ type: 'impact_zoom', intensity: 0.72 }, { type: 'chromatic', intensity: 0.65 }],
    dropVfx: [{ type: 'flash_white', intensity: 0.85 }, { type: 'glitch', intensity: 0.72 }],
    dropSpeedCurve: 'montage',
    introCamera: 'zoom_in',
    outroCamera: 'zoom_out'
  },
  kpop_performance: {
    label: '高燃舞台 / 动感流行',
    description: 'Drop 爆点英雄时刻慢放 + 冲击缩放 + 闪白切镜',
    grade: 'vivid_ad',
    ratio: '9:16',
    captionPreset: 'neon_highlight',
    sectionBeats: { intro: 8, verse: 4, build: 2, chorus: 2, bridge: 4, outro: 8 },
    transitions: { intro: 'fade', verse: 'slideleft', build: 'zoomin', chorus: 'zoomin', drop: 'fadewhite', outro: 'fadeblack' },
    chorusVfx: [{ type: 'impact_zoom', intensity: 0.78 }],
    dropVfx: [{ type: 'flash_white', intensity: 0.88 }, { type: 'shake', intensity: 0.68 }],
    dropSpeedCurve: 'hero_time',
    introCamera: 'punch_in',
    outroCamera: 'zoom_out'
  },
  cinematic_ballad: {
    label: '电影抒情叙事',
    description: '小节级呼吸感长镜、2.35:1 宽银幕黑边与青橙电影调色',
    grade: 'teal_orange',
    ratio: '16:9',
    captionPreset: 'minimal_bar',
    sectionBeats: { intro: 12, verse: 8, build: 4, chorus: 4, bridge: 8, outro: 12 },
    transitions: { intro: 'fadeblack', verse: 'dissolve', build: 'fade', chorus: 'dissolve', drop: 'fadewhite', outro: 'fadeblack' },
    chorusVfx: [{ type: 'letterbox', intensity: 0.55 }],
    baseVfx: [{ type: 'letterbox', intensity: 0.55 }],
    dropVfx: [{ type: 'vignette_pulse', intensity: 0.65 }],
    dropSpeedCurve: 'smooth_slow',
    introCamera: 'ken_burns',
    outroCamera: 'zoom_out'
  },
  retro_film: {
    label: '复古胶片乐队',
    description: '复古 VHS 颗粒暗角、手持漂移运镜与胶片质感调色',
    grade: 'vintage_film',
    ratio: '16:9',
    captionPreset: 'minimal_bar',
    sectionBeats: { intro: 8, verse: 6, build: 4, chorus: 3, bridge: 6, outro: 8 },
    transitions: { intro: 'fadeblack', verse: 'fade', build: 'dissolve', chorus: 'fadeblack', drop: 'fadewhite', outro: 'fadeblack' },
    baseVfx: [{ type: 'retro_vhs', intensity: 0.55 }],
    chorusVfx: [{ type: 'retro_vhs', intensity: 0.65 }],
    dropVfx: [{ type: 'flash_white', intensity: 0.65 }],
    dropSpeedCurve: 'bullet',
    introCamera: 'handheld_drift',
    outroCamera: 'zoom_out'
  }
});

export const MV_PRESET_NAMES = Object.freeze(Object.keys(MV_PRESETS));
export const MV_DENSITIES = Object.freeze(['chill', 'normal', 'hyper']);

const DENSITY_MULT = Object.freeze({ chill: 1.5, normal: 1.0, hyper: 0.6 });

/**
 * Full music structure analysis for MV choreography: BPM, beats, sections (intro/verse/chorus/bridge/outro), drops.
 */
export async function analyzeMvSong(file, { duration, tempoHint = null, signal } = {}) {
  const { samples, sampleRate } = await decodeMono(file, { signal, step: 'mv_song_decode' });
  const dur = Number(duration) || round3(samples.length / sampleRate);
  if (dur < 2) {
    return {
      ok: false,
      reason: '音乐不足 2 秒，无法生成 MV 段落结构',
      duration: dur,
      bpm: null,
      beatSec: 0.5,
      barSec: 2,
      beats: [],
      downbeats: [],
      sections: [],
      drops: []
    };
  }
  const feats = spectralFeatures(samples, sampleRate);
  const tl = buildSongTimeline({ feats, duration: dur, tempoHint });
  const drops = detectEnergyDrops(feats, tl, { maxDrops: 20, minGapSec: 1.8 });
  const sections = (tl.sections?.length ? tl.sections : [{
    index: 1, label: 'A', role: 'chorus', start: 0, end: dur, bars: [1, Math.max(1, tl.bars?.length || 1)], energy: 0.7
  }]).map(s => ({
    index: s.index,
    label: s.label,
    role: s.role,
    roleName: roleLabel(s.role),
    start: round3(s.start),
    end: round3(s.end),
    energy: round2(s.energy ?? 0.5),
    bars: s.bars
  }));

  return {
    ok: tl.beats.length >= 2,
    duration: round3(dur),
    bpm: tl.tempo.bpm,
    confidence: tl.tempo.confidence,
    beatSec: tl.tempo.beatSec,
    barSec: tl.tempo.barSec,
    beats: tl.beats.map(b => ({ t: round3(b.t), bar: b.bar, beat: b.beat })),
    downbeats: tl.beats.filter(b => b.beat === 1).map(b => round3(b.t)),
    sections,
    drops,
    moments: (tl.moments || []).slice(0, 24)
  };
}

function classifySectionRole(role, energy) {
  if (role === 'intro' || role === 'pickup') return 'intro';
  if (role === 'outro') return 'outro';
  if (role === 'chorus' || role === 'drop' || energy >= 0.72) return 'chorus';
  if (role === 'pre_chorus' || role === 'build') return 'build';
  if (role === 'bridge') return 'bridge';
  return 'verse';
}

/**
 * Partition the target MV duration [0..totalDur] into beat-locked shot slots aligned to song sections & drops.
 */
export function buildMvSlots(song, { presetKey = 'kpop_performance', density = 'normal', targetDuration = null, musicStart = 0 } = {}) {
  const preset = MV_PRESETS[presetKey] || MV_PRESETS.kpop_performance;
  const mult = DENSITY_MULT[density] ?? 1.0;
  const beatSec = clamp(Number(song.beatSec) || 0.5, 0.25, 1.2);
  const availSong = Math.max(2, (song.duration || 30) - musicStart);
  const totalDur = round3(clamp(Number(targetDuration) || Math.min(availSong, 30), 3, Math.min(180, availSong)));

  // Shift beats & drops by musicStart into [0, totalDur]
  const beatTimes = (song.beats || [])
    .map(b => round3(b.t - musicStart))
    .filter(t => t >= 0 && t <= totalDur + 0.05);
  const dropTimes = (song.drops || [])
    .map(d => ({ ...d, t: round3(d.t - musicStart) }))
    .filter(d => d.t >= 0.3 && d.t <= totalDur - 0.3);

  const sectionAt = t => {
    const abs = t + musicStart;
    const hit = (song.sections || []).find(s => abs >= s.start - 0.05 && abs < s.end + 0.05);
    if (!hit) return { role: 'chorus', roleName: '副歌', energy: 0.65, label: 'A' };
    return {
      role: classifySectionRole(hit.role, hit.energy),
      roleName: hit.roleName || hit.role,
      energy: hit.energy ?? 0.5,
      label: hit.label || 'A'
    };
  };

  const slots = [];
  let cursor = 0;
  let idx = 0;
  const maxSlots = 60;

  while (cursor < totalDur - 0.35 && slots.length < maxSlots) {
    const secInfo = sectionAt(cursor);
    const baseBeats = preset.sectionBeats[secInfo.role] ?? 4;
    const stepBeats = Math.max(1, Math.round(baseBeats * mult));
    const idealLen = clamp(stepBeats * beatSec, 0.45, 6.0);
    let nextEnd = Math.min(totalDur, cursor + idealLen);

    // Snap nextEnd to nearest drop if a musical drop falls within this slot (so cut hits right ON the drop!)
    const dropInside = dropTimes.find(d => d.t >= cursor + 0.45 && d.t <= nextEnd + 0.35);
    if (dropInside) {
      nextEnd = Math.min(totalDur, dropInside.t);
    } else if (beatTimes.length) {
      // Otherwise snap to nearest beat
      let bestBeat = null, bestDiff = Infinity;
      for (const bt of beatTimes) {
        if (bt < cursor + 0.4 || bt > totalDur) continue;
        const diff = Math.abs(bt - nextEnd);
        if (diff < bestDiff && diff <= beatSec * 0.75) { bestDiff = diff; bestBeat = bt; }
      }
      if (bestBeat != null) nextEnd = bestBeat;
    }

    if (totalDur - nextEnd < 0.45) nextEnd = totalDur;
    const dur = round3(nextEnd - cursor);
    if (dur < 0.3) break;

    const hitDrop = dropTimes.find(d => Math.abs(d.t - cursor) <= 0.18) || null;
    slots.push({
      index: ++idx,
      start: round3(cursor),
      end: round3(nextEnd),
      duration: dur,
      sectionRole: secInfo.role,
      sectionLabel: secInfo.label,
      sectionName: secInfo.roleName,
      energy: secInfo.energy,
      isDrop: Boolean(hitDrop),
      dropStrength: hitDrop?.strength ?? 0
    });
    cursor = nextEnd;
  }

  return { slots, totalDuration: round3(cursor), dropCount: slots.filter(s => s.isDrop).length };
}

/**
 * Pick visual footage for each MV slot matching slot energy (high-energy drops get highest-YDIF peaks,
 * intro/outro get calmer atmospheric shots) while rotating across assets so visuals never feel repetitive.
 */
function selectAssetSliceForSlot({ slot, assets, highlights, usedWindows, preferHighEnergy, variantOffset = 0 }) {
  const visuals = assets.filter(a => a.kind === 'video' || a.kind === 'image');
  const want = slot.duration;
  const needHigh = preferHighEnergy || slot.isDrop || slot.sectionRole === 'chorus' || slot.sectionRole === 'build';

  const pool = [];
  for (let ai = 0; ai < visuals.length; ai++) {
    const asset = visuals[(ai + variantOffset) % visuals.length];
    if (asset.kind === 'image') {
      const reused = usedWindows.filter(u => u.assetId === asset.id).length;
      pool.push({
        asset, start: 0, end: round3(want),
        score: (needHigh ? 0.3 : 0.65) - reused * 0.45,
        energy: 0.4
      });
      continue;
    }
    const hl = highlights.get(asset.id);
    const peaks = hl?.peaks?.length ? hl.peaks : [{ start: 0, end: Math.min(asset.duration, want), energy: 0.5 }];
    for (const pk of peaks) {
      const maxStart = Math.max(0, asset.duration - Math.min(want, asset.duration));
      const s = round3(clamp(pk.start, 0, maxStart));
      const e = round3(Math.min(asset.duration, s + want));
      if (e - s < 0.3) continue;
      const overlapCount = usedWindows.filter(u => u.assetId === asset.id && u.start < e && u.end > s).length;
      const sameLast = usedWindows.at(-1)?.assetId === asset.id ? 0.35 : 0;
      const energyFit = needHigh ? pk.energy : (1 - Math.abs(pk.energy - 0.38));
      pool.push({
        asset, start: s, end: e, energy: pk.energy,
        score: energyFit - overlapCount * 0.65 - sameLast
      });
    }
  }
  pool.sort((a, b) => b.score - a.score);
  const chosen = pool[0];
  // If chosen video clip is shorter than slot duration, slow down gently (within 0.5–1.0x) to fill slot
  const srcLen = chosen.end - chosen.start;
  let speed = 1;
  if (chosen.asset.kind === 'video' && srcLen < want - 0.04) {
    speed = round3(clamp(srcLen / want, 0.5, 1));
  }
  return { ...chosen, speed };
}

// Resolve auto before MV shot selection can replace the timeline's first clip.
export function mvOutputRatio(basePlan, assets, requested) {
  const ratios = ['16:9', '9:16', '1:1'];
  if (ratios.includes(requested)) return requested;
  if (ratios.includes(basePlan.ratio)) return basePlan.ratio;
  const first = assets.find(a => a.id === basePlan.clips?.[0]?.id)
    ?? assets.find(a => a.kind === 'video' || a.kind === 'image');
  if (!(first?.width > 0 && first?.height > 0)) return '16:9';
  return first.width === first.height ? '1:1' : first.width > first.height ? '16:9' : '9:16';
}

/** Generate 1–3 MV variants with a common output frame. */
export function buildMvVariants({
  basePlan,
  assets,
  musicAsset,
  song,
  highlights,
  spec = {}
}) {
  const presetKey = spec.preset && Object.hasOwn(MV_PRESETS, spec.preset) ? spec.preset : 'kpop_performance';
  const preset = MV_PRESETS[presetKey];
  const density = MV_DENSITIES.includes(spec.cutDensity) ? spec.cutDensity : 'normal';
  const ratio = mvOutputRatio(basePlan, assets, spec.ratio);
  const variantCount = clamp(Math.round(Number(spec.variants) || 1), 1, 3);
  const musicStart = clamp(Number(spec.musicStart ?? basePlan.musicStart ?? 0), 0, Math.max(0, (musicAsset?.duration || 10) - 2));

  const variantSpecs = [
    { key: 'signature', name: `${preset.label}·标准版`, density, presetKey, grade: preset.grade, offset: 0 },
    { key: 'hyper_cut', name: `${preset.label}·高燃快切版`, density: 'hyper', presetKey, grade: presetKey === 'cinematic_ballad' ? 'vivid_ad' : preset.grade, offset: 1 },
    { key: 'cinematic_flow', name: `${preset.label}·氛围长镜版`, density: 'chill', presetKey: presetKey === 'cyber_edm' ? 'cinematic_ballad' : presetKey, grade: 'teal_orange', offset: 2 }
  ].slice(0, variantCount);

  const variants = variantSpecs.map(vp => {
    const pStyle = MV_PRESETS[vp.presetKey] || preset;
    const { slots, totalDuration, dropCount } = buildMvSlots(song, {
      presetKey: vp.presetKey,
      density: vp.density,
      targetDuration: spec.targetDuration,
      musicStart
    });

    const usedWindows = [];
    const clips = [];
    const shotPlan = [];

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const pick = selectAssetSliceForSlot({
        slot, assets, highlights, usedWindows,
        preferHighEnergy: vp.density === 'hyper',
        variantOffset: vp.offset
      });
      usedWindows.push({ assetId: pick.asset.id, start: pick.start, end: pick.end });

      const clip = {
        id: pick.asset.id,
        start: pick.start,
        end: pick.end,
        speed: pick.speed,
        volume: spec.keepOriginalAudio ? 0.35 : 0, // MV defaults to clean music bed
        fit: (ratio === '9:16' && pick.asset.width > pick.asset.height) || (ratio === '16:9' && pick.asset.height > pick.asset.width)
          ? 'crop' : 'pad'
      };

      // Section & drop transitions (with safe duration <= 35% of slot)
      if (i > 0) {
        const txType = slot.isDrop
          ? pStyle.transitions.drop
          : (pStyle.transitions[slot.sectionRole] || 'fade');
        const txDur = round3(clamp(Math.min(slot.duration, slots[i - 1].duration) * 0.28, 0.14, 0.42));
        if (txType && txType !== 'none' && txDur >= 0.12) {
          clip.transitionIn = { type: txType, duration: txDur };
        }
      }

      // Camera motion keyframes for intro / outro / still images
      if (slot.sectionRole === 'intro') clip.cameraMotion = pStyle.introCamera;
      else if (slot.sectionRole === 'outro') clip.cameraMotion = pStyle.outroCamera;
      else if (pick.asset.kind === 'image') clip.cameraMotion = 'ken_burns';
      else if (slot.isDrop) clip.cameraMotion = 'punch_in';

      // Curve speed ramp on drops or climax videos (>= 1.4s source)
      if (pick.asset.kind === 'video' && (pick.end - pick.start) >= 1.4 && (slot.isDrop || (slot.sectionRole === 'outro' && pStyle.dropSpeedCurve === 'smooth_slow'))) {
        clip.speedCurve = normalizeSpeedCurve(slot.sectionRole === 'outro' ? 'smooth_slow' : pStyle.dropSpeedCurve);
      }

      // Genre & drop VFX stack
      const vfx = [];
      if (pStyle.baseVfx) vfx.push(...pStyle.baseVfx.map(x => ({ ...x })));
      if (slot.isDrop && pStyle.dropVfx) {
        for (const fx of pStyle.dropVfx) {
          if (!vfx.some(v => v.type === fx.type)) vfx.push({ ...fx, start: 0, end: round3(Math.min(slot.duration, 0.45)) });
        }
      } else if (slot.sectionRole === 'chorus' && pStyle.chorusVfx && i % 2 === 0) {
        for (const fx of pStyle.chorusVfx) {
          if (!vfx.some(v => v.type === fx.type)) vfx.push({ ...fx, start: 0, end: round3(Math.min(slot.duration, 0.4)) });
        }
      }
      if (vfx.length) clip.vfx = vfx.slice(0, 6);

      clips.push(clip);
      shotPlan.push({
        clip: i + 1,
        section: slot.sectionName,
        role: slot.sectionRole,
        at: `${slot.start}–${slot.end}s`,
        isDrop: slot.isDrop,
        assetName: pick.asset.name,
        ...(clip.transitionIn && { transition: clip.transitionIn.type }),
        ...(clip.speedCurve && { speedCurve: clip.speedCurve.preset }),
        ...(clip.vfx && { vfx: clip.vfx.map(v => v.type) })
      });
    }

    const plan = {
      ...basePlan,
      clips,
      ratio,
      music: musicAsset.id,
      musicStart,
      volume: clamp(Number(spec.musicVolume ?? 0.85), 0.1, 1.0),
      ducking: spec.keepOriginalAudio ? 'auto' : 'off',
      grade: spec.grade || vp.grade,
      ...(spec.lutId ? { lut: { id: spec.lutId, intensity: spec.lutIntensity ?? 0.9 } } : {}),
      ...(spec.includeLyrics !== false && basePlan.subtitle
        ? { burnCaptions: true, captionStyle: { preset: pStyle.captionPreset } }
        : {})
    };

    return {
      key: vp.key,
      name: vp.name,
      ratio,
      preset: vp.presetKey,
      density: vp.density,
      slotCount: slots.length,
      dropCount,
      estimatedDuration: totalDuration,
      plan,
      shots: shotPlan,
      notes: [
        `${pStyle.label}（${song.bpm ? song.bpm + ' BPM' : '自动节拍'}），共编排 ${slots.length} 个卡点镜头`,
        dropCount ? `命中 ${dropCount} 处音乐爆点并自动叠加冲击转场与曲线变速` : '按歌曲段落结构平滑分配镜头节奏'
      ]
    };
  });

  return {
    preset: presetKey,
    presetLabel: preset.label,
    bpm: song.bpm,
    sections: song.sections,
    drops: song.drops,
    variants
  };
}
