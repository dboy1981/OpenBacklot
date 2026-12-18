// Beat, downbeat, and energy-drop detection plus beat-synced cut & accent planning.
// Reuses song-analysis.js spectral/beat primitives with zero external dependencies.

import { decodeMono, spectralFeatures, buildSongTimeline } from './song-analysis.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round3 = v => Math.round(v * 1000) / 1000;
const round2 = v => Math.round(v * 100) / 100;

/**
 * Detect high-energy musical drops (sudden RMS + low-frequency onset surges aligned near beats/downbeats).
 */
export function detectEnergyDrops(feats, timeline, { maxDrops = 16, minGapSec = 2.0 } = {}) {
  const { rms, lowOnset, fps } = feats;
  const beats = timeline.beats || [];
  if (!rms?.length || !beats.length) return [];

  const winFrames = Math.max(4, Math.round(1.5 * fps));
  const candidates = [];
  const maxRms = Math.max(1e-6, ...rms);
  const maxLow = Math.max(1e-6, ...lowOnset);

  for (const b of beats) {
    const f = Math.round(b.t * fps);
    if (f < 2 || f >= rms.length - 2) continue;

    // Average energy just before beat vs right after beat
    let preSum = 0, preN = 0;
    for (let j = Math.max(0, f - winFrames); j < f; j++) { preSum += rms[j]; preN++; }
    let postSum = 0, postN = 0;
    for (let j = f; j < Math.min(rms.length, f + winFrames); j++) { postSum += rms[j]; postN++; }

    const pre = preN ? preSum / preN : 0;
    const post = postN ? postSum / postN : 0;
    const lift = Math.max(0, (post - pre) / maxRms);
    const localLow = Math.max(lowOnset[Math.max(0, f - 1)] || 0, lowOnset[f] || 0, lowOnset[Math.min(lowOnset.length - 1, f + 1)] || 0) / maxLow;
    const downbeatBonus = b.beat === 1 ? 0.25 : 0;
    const strength = clamp(lift * 1.45 + localLow * 0.55 + downbeatBonus, 0, 1);

    if (post > pre * 1.08 && strength >= 0.35) {
      candidates.push({
        t: round3(b.t),
        bar: b.bar,
        beat: b.beat,
        strength: round2(strength),
        kind: lift > 0.22 ? 'drop' : 'accent'
      });
    }
  }

  // Greedy non-maximum suppression by strength with minimum gap
  candidates.sort((a, b) => b.strength - a.strength || a.t - b.t);
  const picked = [];
  for (const c of candidates) {
    if (picked.some(p => Math.abs(p.t - c.t) < minGapSec)) continue;
    picked.push(c);
    if (picked.length >= maxDrops) break;
  }
  return picked.sort((a, b) => a.t - b.t);
}

/**
 * Analyze a music file for BPM, beats, downbeats, and drops.
 */
export async function analyzeBeatGrid(file, { duration, tempoHint = null, signal } = {}) {
  const { samples, sampleRate } = await decodeMono(file, { signal, step: 'beat_decode' });
  const dur = Number(duration) || round3(samples.length / sampleRate);
  if (dur < 2) {
    return {
      ok: false,
      reason: '音频不足 2 秒，无法检测节拍',
      duration: dur,
      bpm: null,
      beats: [],
      downbeats: [],
      drops: []
    };
  }
  const feats = spectralFeatures(samples, sampleRate);
  const timeline = buildSongTimeline({ feats, duration: dur, tempoHint });
  const downbeats = timeline.beats.filter(b => b.beat === 1).map(b => round3(b.t));
  const drops = detectEnergyDrops(feats, timeline);

  return {
    ok: timeline.beats.length >= 2,
    duration: round3(dur),
    bpm: timeline.tempo.bpm,
    confidence: timeline.tempo.confidence,
    beatSec: timeline.tempo.beatSec,
    barSec: timeline.tempo.barSec,
    beats: timeline.beats.map(b => ({ t: round3(b.t), bar: b.bar, beat: b.beat })),
    downbeats,
    drops
  };
}

/**
 * Shift raw beat grid by musicStart so beat times live on the edit timeline clock.
 */
export function shiftBeatGridToTimeline(grid, { musicStart = 0, timelineDuration = 60 } = {}) {
  const offset = Math.max(0, Number(musicStart) || 0);
  const trackDur = Math.max(0.5, Number(grid.duration) || 30);
  const beats = [];
  const downbeats = [];
  const drops = [];

  // Tile beat grid if music loops to cover timelineDuration
  const usable = Math.max(0.5, trackDur - offset);
  const loops = Math.min(20, Math.ceil(timelineDuration / usable));

  for (let loop = 0; loop < loops; loop++) {
    const base = loop * usable;
    for (const b of grid.beats || []) {
      const t = round3(base + (b.t - offset));
      if (t < -0.001 || t > timelineDuration + 0.05) continue;
      beats.push({ t: Math.max(0, t), bar: b.bar, beat: b.beat });
      if (b.beat === 1) downbeats.push(Math.max(0, t));
    }
    for (const d of grid.drops || []) {
      const t = round3(base + (d.t - offset));
      if (t < -0.001 || t > timelineDuration + 0.05) continue;
      drops.push({ ...d, t: Math.max(0, t) });
    }
  }
  return { ...grid, beats, downbeats, drops };
}

function nearestTime(sortedTimes, target) {
  if (!sortedTimes.length) return null;
  let best = sortedTimes[0];
  let bestDiff = Math.abs(target - best);
  for (const t of sortedTimes) {
    const diff = Math.abs(target - t);
    if (diff < bestDiff) { bestDiff = diff; best = t; }
  }
  return best;
}

/**
 * Measure how well current clip cut points align to the shifted beat grid.
 */
export function evaluateCutBeatAlignment(clipRanges, timelineGrid, { toleranceSec = 0.08 } = {}) {
  const beatTimes = (timelineGrid.beats || []).map(b => b.t);
  const downTimes = timelineGrid.downbeats || [];
  const cuts = [];
  for (let i = 0; i < clipRanges.length - 1; i++) {
    const t = round3(clipRanges[i].to);
    const nb = nearestTime(beatTimes, t);
    const nd = nearestTime(downTimes, t);
    const offset = nb != null ? round3(t - nb) : null;
    cuts.push({
      afterClip: i + 1,
      at: t,
      nearestBeat: nb,
      offsetSec: offset,
      onBeat: offset != null && Math.abs(offset) <= toleranceSec,
      onDownbeat: nd != null && Math.abs(t - nd) <= toleranceSec
    });
  }
  const onBeatCount = cuts.filter(c => c.onBeat).length;
  const hitRate = cuts.length ? round2(onBeatCount / cuts.length) : 1;
  return { totalCuts: cuts.length, onBeatCount, hitRate, toleranceSec, cuts };
}

/**
 * Plan beat-synchronized adjustments to a timeline plan:
 * - mode='snap_cuts': adjusts clip out-points (within source bounds) to land on beats/downbeats
 * - mode='drop_accents': attaches impact VFX (impact_zoom/flash_white/shake) and dynamic transitions at drops/downbeats
 * - mode='full': both snap_cuts and drop_accents
 */
export function planBeatSync({
  plan,
  assets,
  clipRanges,
  timelineGrid,
  mode = 'full',
  preferDownbeats = false,
  transitionType = 'zoomin',
  transitionDuration = 0.28,
  accentIntensity = 0.72,
  maxDriftSec = 0.65
}) {
  const next = structuredClone(plan);
  const notes = [];
  const adjustments = [];
  const targetPool = preferDownbeats && timelineGrid.downbeats?.length >= 2
    ? timelineGrid.downbeats
    : (timelineGrid.beats || []).map(b => b.t);

  if (!targetPool.length || !next.clips.length) {
    return { plan: next, changed: false, adjustments, notes: ['音乐缺少可用节拍点，保持原时间线'] };
  }

  let changed = false;

  // Step 1: Snap cut boundaries to nearest beat (adjusting clip end within asset bounds)
  if (mode === 'snap_cuts' || mode === 'full') {
    let cursor = 0;
    for (let i = 0; i < next.clips.length; i++) {
      const c = next.clips[i];
      const asset = assets.find(a => a.id === c.id);
      const speed = c.speed || 1;
      const curDur = (c.end - c.start) / speed;
      const desiredEnd = cursor + curDur;

      if (i < next.clips.length - 1 && !c.speedCurve) {
        // Choose nearest beat after cursor + 0.35s within maxDriftSec
        const validBeats = targetPool.filter(bt => bt >= cursor + 0.35 && Math.abs(bt - desiredEnd) <= maxDriftSec);
        if (validBeats.length) {
          const snapped = nearestTime(validBeats, desiredEnd);
          const newOutDur = snapped - cursor;
          const newSrcEnd = round3(c.start + newOutDur * speed);
          const maxSrc = asset?.kind === 'image' ? 3600 : (asset?.duration ?? c.end);
          if (newSrcEnd >= c.start + 0.25 && newSrcEnd <= maxSrc) {
            if (Math.abs(newSrcEnd - c.end) >= 0.02) {
              adjustments.push({
                clip: i + 1,
                kind: 'snap_cut',
                fromAt: round3(desiredEnd),
                toAt: round3(snapped),
                deltaSec: round3(snapped - desiredEnd)
              });
              c.end = newSrcEnd;
              cursor = snapped;
              changed = true;
              continue;
            }
          }
        }
      }
      cursor = round3(cursor + curDur);
    }
    if (adjustments.length) {
      notes.push(`已将 ${adjustments.length} 处切点对齐至音乐节拍`);
    }
  }

  // Step 2: Add transitions on downbeat cuts and impact VFX on musical drops
  if (mode === 'drop_accents' || mode === 'full') {
    let cursor = 0;
    const dropTimes = (timelineGrid.drops || []).map(d => d.t);
    const downTimes = timelineGrid.downbeats || [];
    let transitionCount = 0;
    let accentCount = 0;

    for (let i = 0; i < next.clips.length; i++) {
      const c = next.clips[i];
      const dur = (c.end - c.start) / (c.speed || 1);
      const clipStart = cursor;
      const clipEnd = cursor + dur;

      // Apply energetic transition on clip boundaries that land near a downbeat or drop
      if (i > 0 && !c.transitionIn) {
        const nearDrop = dropTimes.some(dt => Math.abs(dt - clipStart) <= 0.22);
        const nearDown = downTimes.some(dt => Math.abs(dt - clipStart) <= 0.16);
        if (nearDrop || nearDown) {
          const safeDur = round3(Math.min(transitionDuration, dur * 0.35));
          if (safeDur >= 0.12) {
            c.transitionIn = {
              type: nearDrop ? 'fadewhite' : transitionType,
              duration: safeDur
            };
            transitionCount++;
            changed = true;
            adjustments.push({
              clip: i + 1,
              kind: 'beat_transition',
              at: round3(clipStart),
              transition: c.transitionIn.type
            });
          }
        }
      }

      // Attach impact VFX to drops that fall inside this clip
      const hitDrops = dropTimes.filter(dt => dt >= clipStart - 0.05 && dt < clipEnd - 0.15);
      if (hitDrops.length) {
        const existingVfx = Array.isArray(c.vfx) ? c.vfx.slice() : [];
        for (const dt of hitDrops.slice(0, 2)) {
          if (existingVfx.length >= 5) break;
          const localAt = Math.max(0, round3(dt - clipStart));
          if (!existingVfx.some(v => v.type === 'impact_zoom' && Math.abs((v.start ?? 0) - localAt) < 0.3)) {
            existingVfx.push({ type: 'impact_zoom', intensity: accentIntensity, start: localAt, end: round3(Math.min(dur, localAt + 0.42)) });
            accentCount++;
          }
          if (existingVfx.length < 6 && !existingVfx.some(v => v.type === 'flash_white' && Math.abs((v.start ?? 0) - localAt) < 0.3)) {
            existingVfx.push({ type: 'flash_white', intensity: round3(accentIntensity * 0.85), start: localAt, end: round3(Math.min(dur, localAt + 0.28)) });
          }
          adjustments.push({ clip: i + 1, kind: 'drop_accent', at: round3(dt), localAt });
          changed = true;
        }
        if (existingVfx.length) c.vfx = existingVfx;
      }

      cursor = round3(clipEnd);
    }

    if (transitionCount) notes.push(`在 ${transitionCount} 处重拍/爆点切口加入节奏转场`);
    if (accentCount) notes.push(`在 ${accentCount} 处音乐爆点叠加冲击缩放与闪白`);
  }

  if (!changed) notes.push('当前时间线切点已贴合节拍或受素材长度限制，无需改动');
  return { plan: next, changed, adjustments, notes };
}
