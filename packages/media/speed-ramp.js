// Curve speed ramp engine: analytical duration integration, exact bidirectional
// time mapping, and harmonic-mean micro-slice FFmpeg filter compilation for locked A/V sync.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round3 = v => Math.round(v * 1000) / 1000;
const round5 = v => Math.round(v * 1e5) / 1e5;

export const SPEED_MIN = 0.25;
export const SPEED_MAX = 4.0;

export const SPEED_CURVE_PRESETS = Object.freeze({
  montage: {
    label: '蒙太奇（快-慢-快）',
    points: [
      { pos: 0, speed: 2.0 },
      { pos: 0.3, speed: 0.6 },
      { pos: 0.7, speed: 0.6 },
      { pos: 1, speed: 2.0 }
    ]
  },
  hero_time: {
    label: '英雄时刻（极速切入+超级慢放）',
    points: [
      { pos: 0, speed: 2.6 },
      { pos: 0.28, speed: 0.35 },
      { pos: 0.72, speed: 0.35 },
      { pos: 1, speed: 2.4 }
    ]
  },
  bullet: {
    label: '子弹时间（骤降慢放+缓起）',
    points: [
      { pos: 0, speed: 1.4 },
      { pos: 0.22, speed: 0.35 },
      { pos: 0.68, speed: 0.4 },
      { pos: 1, speed: 1.8 }
    ]
  },
  jump_in: {
    label: '冲刺入场（急冲落定）',
    points: [
      { pos: 0, speed: 3.0 },
      { pos: 0.35, speed: 1.0 },
      { pos: 1, speed: 1.0 }
    ]
  },
  jump_out: {
    label: '加速收尾（铺垫冲刺）',
    points: [
      { pos: 0, speed: 1.0 },
      { pos: 0.65, speed: 1.0 },
      { pos: 1, speed: 2.8 }
    ]
  },
  flash_in: {
    label: '闪切快进',
    points: [
      { pos: 0, speed: 2.5 },
      { pos: 0.25, speed: 0.75 },
      { pos: 0.75, speed: 0.9 },
      { pos: 1, speed: 1.8 }
    ]
  },
  smooth_slow: {
    label: '丝滑慢放',
    points: [
      { pos: 0, speed: 1.0 },
      { pos: 0.35, speed: 0.5 },
      { pos: 0.65, speed: 0.5 },
      { pos: 1, speed: 1.0 }
    ]
  }
});

export const SPEED_CURVE_NAMES = Object.freeze(Object.keys(SPEED_CURVE_PRESETS));

export function normalizeSpeedCurve(raw) {
  if (raw == null || raw === '' || raw === 'none') return null;
  if (typeof raw === 'string') {
    if (!Object.hasOwn(SPEED_CURVE_PRESETS, raw)) {
      throw new Error('未知曲线变速预设，可选 ' + SPEED_CURVE_NAMES.join(' / '));
    }
    return {
      preset: raw,
      points: SPEED_CURVE_PRESETS[raw].points.map(p => ({ ...p }))
    };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('speedCurve 须为预设名或包含 points 的对象');
  }
  for (const k of Object.keys(raw)) {
    if (!['preset', 'points'].includes(k)) throw new Error(`speedCurve 包含未知字段 ${k}`);
  }
  let preset = raw.preset;
  if (preset !== undefined && preset !== null && preset !== 'custom') {
    if (typeof preset !== 'string' || !Object.hasOwn(SPEED_CURVE_PRESETS, preset)) {
      throw new Error('未知曲线变速预设，可选 ' + SPEED_CURVE_NAMES.join(' / '));
    }
  }
  const srcPts = raw.points ?? (preset && preset !== 'custom' ? SPEED_CURVE_PRESETS[preset].points : null);
  if (!Array.isArray(srcPts) || srcPts.length < 2 || srcPts.length > 8) {
    throw new Error('speedCurve.points 须包含 2–8 个控制点');
  }
  const points = srcPts.map((pt, i) => {
    if (!pt || typeof pt !== 'object' || Array.isArray(pt)) {
      throw new Error(`第 ${i + 1} 个变速控制点无效`);
    }
    for (const k of Object.keys(pt)) {
      if (!['pos', 'speed'].includes(k)) throw new Error(`第 ${i + 1} 个变速控制点包含未知字段 ${k}`);
    }
    const pos = Number(pt.pos);
    const speed = Number(pt.speed);
    if (!Number.isFinite(pos) || pos < 0 || pos > 1) {
      throw new Error(`第 ${i + 1} 个变速控制点 pos 须在 0–1 之间`);
    }
    if (!Number.isFinite(speed) || speed < SPEED_MIN || speed > SPEED_MAX) {
      throw new Error(`第 ${i + 1} 个变速控制点 speed 须在 ${SPEED_MIN}–${SPEED_MAX} 之间`);
    }
    return { pos: round5(pos), speed: round5(speed) };
  }).sort((a, b) => a.pos - b.pos);

  if (Math.abs(points[0].pos) > 1e-5 || Math.abs(points.at(-1).pos - 1) > 1e-5) {
    throw new Error('变速曲线控制点必须覆盖起止点 pos=0 与 pos=1');
  }
  points[0].pos = 0;
  points[points.length - 1].pos = 1;
  for (let i = 1; i < points.length; i++) {
    if (points[i].pos <= points[i - 1].pos + 1e-5) {
      throw new Error('变速曲线控制点 pos 须严格递增');
    }
  }

  return {
    ...(preset && preset !== 'custom' ? { preset } : {}),
    points
  };
}

/**
 * Evaluate instantaneous speed at normalized source progress u in [0, 1].
 */
export function speedAtProgress(curve, u) {
  if (!curve?.points?.length) return 1;
  const p = clamp(Number(u) || 0, 0, 1);
  const pts = curve.points;
  if (p <= pts[0].pos) return pts[0].speed;
  if (p >= pts.at(-1).pos) return pts.at(-1).speed;
  let i = 0;
  while (i + 1 < pts.length && pts[i + 1].pos < p) i++;
  const a = pts[i];
  const b = pts[i + 1];
  const frac = (p - a.pos) / Math.max(1e-6, b.pos - a.pos);
  return a.speed + (b.speed - a.speed) * frac;
}

/**
 * Exact integral of 1 / v(p) over sub-interval [p0, p1] where v varies linearly from v0 to v1.
 */
function linearSegmentIntegral(dp, v0, v1) {
  if (dp <= 0) return 0;
  if (Math.abs(v1 - v0) < 1e-6) return dp / v0;
  return dp * Math.log(v1 / v0) / (v1 - v0);
}

/**
 * Exact output duration of a source span under a speed curve:
 * D_out = L * integral_0^1 (1 / v(p)) dp
 */
export function speedCurveDuration(curve, sourceDuration) {
  const L = Math.max(0, Number(sourceDuration) || 0);
  if (!curve?.points?.length || L <= 0) return round3(L);
  let integral = 0;
  for (let i = 0; i + 1 < curve.points.length; i++) {
    const a = curve.points[i];
    const b = curve.points[i + 1];
    integral += linearSegmentIntegral(b.pos - a.pos, a.speed, b.speed);
  }
  return round3(L * integral);
}

/**
 * Compute output duration for any clip (with or without speedCurve).
 */
export function clipOutputDuration(clip) {
  const srcDur = Math.max(0, (Number(clip.end) || 0) - (Number(clip.start) || 0));
  if (clip.speedCurve?.points?.length) {
    return speedCurveDuration(clip.speedCurve, srcDur);
  }
  return round3(srcDur / (Number(clip.speed) || 1));
}

/**
 * Map a source offset (0..sourceDuration) to output time (0..outputDuration).
 */
export function sourceToOutputTime(curve, sourceDuration, sourceOffset) {
  const L = Math.max(1e-6, Number(sourceDuration) || 0);
  const s = clamp(Number(sourceOffset) || 0, 0, L);
  if (!curve?.points?.length) return round3(s);
  const targetP = s / L;
  let integral = 0;
  for (let i = 0; i + 1 < curve.points.length; i++) {
    const a = curve.points[i];
    const b = curve.points[i + 1];
    if (targetP >= b.pos) {
      integral += linearSegmentIntegral(b.pos - a.pos, a.speed, b.speed);
    } else if (targetP > a.pos) {
      const frac = (targetP - a.pos) / Math.max(1e-6, b.pos - a.pos);
      const vAt = a.speed + (b.speed - a.speed) * frac;
      integral += linearSegmentIntegral(targetP - a.pos, a.speed, vAt);
      break;
    } else {
      break;
    }
  }
  return round3(L * integral);
}

/**
 * Inverse map: map an output time (0..outputDuration) back to source offset (0..sourceDuration).
 */
export function outputToSourceTime(curve, sourceDuration, outputOffset) {
  const L = Math.max(1e-6, Number(sourceDuration) || 0);
  if (!curve?.points?.length) return round3(clamp(Number(outputOffset) || 0, 0, L));
  const totalOut = speedCurveDuration(curve, L);
  const t = clamp(Number(outputOffset) || 0, 0, totalOut);
  const targetIntegral = t / L;
  let acc = 0;
  for (let i = 0; i + 1 < curve.points.length; i++) {
    const a = curve.points[i];
    const b = curve.points[i + 1];
    const dp = b.pos - a.pos;
    const segInt = linearSegmentIntegral(dp, a.speed, b.speed);
    if (acc + segInt >= targetIntegral || i + 2 === curve.points.length) {
      const rem = clamp(targetIntegral - acc, 0, segInt);
      let localDp;
      if (Math.abs(b.speed - a.speed) < 1e-6) {
        localDp = rem * a.speed;
      } else {
        const slope = (b.speed - a.speed) / dp;
        // integral_0^x du / (v0 + slope*u) = ln(1 + slope*x/v0) / slope = rem
        localDp = a.speed * (Math.exp(slope * rem) - 1) / slope;
      }
      return round3(L * clamp(a.pos + localDp, 0, 1));
    }
    acc += segInt;
  }
  return round3(L);
}

/**
 * Chain FFmpeg atempo filters so speeds in [0.25, 4.0] are always valid (each atempo is in [0.5, 2.0]).
 */
export function buildAtempoFilters(speed) {
  const out = [];
  let rem = clamp(Number(speed) || 1, SPEED_MIN, SPEED_MAX);
  while (rem > 2.0) {
    out.push('atempo=2.0');
    rem /= 2.0;
  }
  while (rem < 0.5) {
    out.push('atempo=0.5');
    rem /= 0.5;
  }
  if (Math.abs(rem - 1) > 1e-4) {
    out.push(`atempo=${Number(rem.toFixed(6))}`);
  }
  return out;
}

/**
 * Partition a clip's source span [sourceStart, sourceEnd] into N micro-slices whose
 * harmonic-mean constant speeds reproduce the exact analytical speed-curve duration.
 */
export function buildSpeedRampSlices(curve, sourceStart, sourceEnd, { maxSlices = 12 } = {}) {
  const L = Math.max(0.04, sourceEnd - sourceStart);
  const targetCount = clamp(Math.round(L * 3.5), 6, maxSlices);
  // Collect control points and uniform subdivisions so transitions stay crisp
  const knots = new Set([0, 1]);
  for (const pt of curve.points) knots.add(pt.pos);
  for (let i = 1; i < targetCount; i++) knots.add(round5(i / targetCount));
  const sorted = [...knots].sort((a, b) => a - b);

  // Merge ultra-thin slices (< 0.035s source) to keep FFmpeg trim stable
  const merged = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const isLast = i === sorted.length - 1;
    const prev = merged.at(-1);
    if ((sorted[i] - prev) * L < 0.035 && !isLast) continue;
    if (isLast && (sorted[i] - prev) * L < 0.035 && merged.length > 1) {
      merged[merged.length - 1] = 1;
    } else {
      merged.push(sorted[i]);
    }
  }

  const slices = [];
  for (let i = 0; i + 1 < merged.length; i++) {
    const p0 = merged[i];
    const p1 = merged[i + 1];
    const s0 = round5(p0 * L);
    const s1 = round5(p1 * L);
    const t0 = sourceToOutputTime(curve, L, s0);
    const t1 = sourceToOutputTime(curve, L, s1);
    const outDur = Math.max(0.02, round5(t1 - t0));
    const effSpeed = clamp(round5((s1 - s0) / outDur), SPEED_MIN, SPEED_MAX);
    slices.push({
      relStart: s0,
      relEnd: s1,
      sourceStart: round5(sourceStart + s0),
      sourceEnd: round5(sourceStart + s1),
      outDuration: round5((s1 - s0) / effSpeed),
      speed: effSpeed
    });
  }
  return slices;
}

/**
 * Compile speed-ramp micro-slices into an FFmpeg filter_complex segment for a single clip.
 * Expects video input `[0:v]` already sought to clip.start (so relative timestamps start at 0)
 * and audio input `[1:a]` sought to clip.start (when hasAudio=true).
 */
export function buildSpeedRampFilterGraph({
  slices,
  fps = 30,
  hasAudio = false,
  beforeVideo = '',
  afterVideo = '',
  audioEffects = [],
  volume = 1,
  fadeIn = 0,
  fadeOut = 0
}) {
  const n = slices.length;
  const totalOut = round3(slices.reduce((sum, s) => sum + s.outDuration, 0));
  const graph = [];

  const preV = beforeVideo ? beforeVideo.replace(/,+$/, '') : '';
  graph.push(`[0:v]setpts=PTS-STARTPTS${preV ? ',' + preV : ''},split=${n}${slices.map((_, i) => `[vsrc${i}]`).join('')}`);
  if (hasAudio) {
    const preA = audioEffects.length ? ',' + audioEffects.join(',') : '';
    graph.push(`[1:a]asetpts=PTS-STARTPTS${preA},asplit=${n}${slices.map((_, i) => `[asrc${i}]`).join('')}`);
  }

  for (let i = 0; i < n; i++) {
    const s = slices[i];
    graph.push(`[vsrc${i}]trim=start=${s.relStart}:end=${s.relEnd},setpts=(PTS-STARTPTS)/${s.speed},fps=${fps}[vr${i}]`);
    if (hasAudio) {
      const tempo = buildAtempoFilters(s.speed);
      const tempoPart = tempo.length ? ',' + tempo.join(',') : '';
      graph.push(`[asrc${i}]atrim=start=${s.relStart}:end=${s.relEnd},asetpts=PTS-STARTPTS${tempoPart}[ar${i}]`);
    }
  }

  const vJoinInputs = slices.map((_, i) => `[vr${i}]`).join('');
  const postV = afterVideo ? ',' + afterVideo.replace(/^,+/, '') : '';
  graph.push(`${vJoinInputs}concat=n=${n}:v=1:a=0${postV}[v_ramp]`);

  let audioMap = '1:a:0';
  if (hasAudio) {
    const aJoinInputs = slices.map((_, i) => `[ar${i}]`).join('');
    const aPost = [`volume=${volume}`, `apad=whole_dur=${totalOut}`, `atrim=duration=${totalOut}`];
    if (fadeIn > 0) aPost.push(`afade=t=in:st=0:d=${fadeIn}`);
    if (fadeOut > 0) aPost.push(`afade=t=out:st=${Math.max(0, round3(totalOut - fadeOut))}:d=${fadeOut}`);
    graph.push(`${aJoinInputs}concat=n=${n}:v=0:a=1,${aPost.join(',')}[a_ramp]`);
    audioMap = '[a_ramp]';
  }

  return {
    filterComplex: graph.join(';'),
    videoOutLabel: 'v_ramp',
    audioMap,
    totalDuration: totalOut
  };
}
