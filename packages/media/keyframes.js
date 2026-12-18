// Universal keyframe animation engine for clips and composite layers.
// Pure deterministic math shared between JS preview evaluation and FFmpeg filter compilation.
// Stores validated parameters only — never accepts raw filter expressions from clients.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round5 = v => Math.round(v * 1e5) / 1e5;
const round3 = v => Math.round(v * 1000) / 1000;

export const KEYFRAME_EASINGS = Object.freeze(['linear', 'ease_in', 'ease_out', 'ease_in_out', 'spring']);

export const CAMERA_MOTION_PRESETS = Object.freeze({
  none: { label: '无运镜', keyframes: null },
  zoom_in: {
    label: '缓推拉近',
    keyframes: [
      { t: 0, scale: 1.0, x: 0, y: 0, rotate: 0, opacity: 1, ease: 'ease_in_out' },
      { t: 1, scale: 1.18, x: 0, y: 0, rotate: 0, opacity: 1 }
    ]
  },
  zoom_out: {
    label: '缓拉全景',
    keyframes: [
      { t: 0, scale: 1.2, x: 0, y: 0, rotate: 0, opacity: 1, ease: 'ease_in_out' },
      { t: 1, scale: 1.0, x: 0, y: 0, rotate: 0, opacity: 1 }
    ]
  },
  pan_left: {
    label: '向左横移',
    keyframes: [
      { t: 0, scale: 1.14, x: 0.05, y: 0, rotate: 0, opacity: 1, ease: 'ease_in_out' },
      { t: 1, scale: 1.14, x: -0.05, y: 0, rotate: 0, opacity: 1 }
    ]
  },
  pan_right: {
    label: '向右横移',
    keyframes: [
      { t: 0, scale: 1.14, x: -0.05, y: 0, rotate: 0, opacity: 1, ease: 'ease_in_out' },
      { t: 1, scale: 1.14, x: 0.05, y: 0, rotate: 0, opacity: 1 }
    ]
  },
  punch_in: {
    label: '冲击推近',
    keyframes: [
      { t: 0, scale: 1.0, x: 0, y: 0, rotate: 0, opacity: 1, ease: 'spring' },
      { t: 0.25, scale: 1.26, x: 0, y: -0.02, rotate: -1.5, opacity: 1, ease: 'ease_out' },
      { t: 1, scale: 1.12, x: 0, y: 0, rotate: 0, opacity: 1 }
    ]
  },
  ken_burns: {
    label: '肯·伯恩斯推摇',
    keyframes: [
      { t: 0, scale: 1.04, x: -0.03, y: 0.02, rotate: 0, opacity: 1, ease: 'ease_in_out' },
      { t: 1, scale: 1.2, x: 0.03, y: -0.02, rotate: 0.6, opacity: 1 }
    ]
  },
  handheld_drift: {
    label: '手持呼吸漂移',
    keyframes: [
      { t: 0, scale: 1.08, x: -0.015, y: -0.01, rotate: -0.6, opacity: 1, ease: 'ease_in_out' },
      { t: 0.35, scale: 1.11, x: 0.016, y: 0.012, rotate: 0.7, opacity: 1, ease: 'ease_in_out' },
      { t: 0.7, scale: 1.09, x: -0.012, y: 0.015, rotate: -0.4, opacity: 1, ease: 'ease_in_out' },
      { t: 1, scale: 1.08, x: 0.008, y: -0.008, rotate: 0.3, opacity: 1 }
    ]
  }
});

export const CAMERA_MOTION_NAMES = Object.freeze(Object.keys(CAMERA_MOTION_PRESETS));

export const DEFAULT_TRANSFORM = Object.freeze({
  x: 0,
  y: 0,
  scale: 1,
  rotate: 0,
  opacity: 1
});

export function applyEasing(ease, u) {
  const p = clamp(Number(u) || 0, 0, 1);
  switch (ease) {
    case 'ease_in': return p * p;
    case 'ease_out': return 1 - (1 - p) * (1 - p);
    case 'ease_in_out': return p * p * (3 - 2 * p);
    case 'spring': {
      if (p <= 0) return 0;
      if (p >= 1) return 1;
      // Critically underdamped spring normalized to land at 1.0 at p=1
      const raw = 1 - Math.exp(-5.5 * p) * Math.cos(Math.PI * 2.5 * p);
      const end = 1 - Math.exp(-5.5) * Math.cos(Math.PI * 2.5);
      return raw / end;
    }
    case 'linear':
    default:
      return p;
  }
}

export function normalizeCameraMotion(raw) {
  if (raw == null || raw === '' || raw === 'none') return null;
  if (typeof raw !== 'string' || !Object.hasOwn(CAMERA_MOTION_PRESETS, raw)) {
    throw new Error('未知运镜预设，可选 ' + CAMERA_MOTION_NAMES.join(' / '));
  }
  return raw;
}

export function normalizeKeyframes(raw) {
  if (raw == null) return null;
  if (!Array.isArray(raw)) throw new Error('keyframes 须为数组');
  if (raw.length === 0) return null;
  if (raw.length < 2 || raw.length > 24) throw new Error('keyframes 需提供 2–24 个关键帧');

  const allowed = new Set(['t', 'x', 'y', 'scale', 'rotate', 'opacity', 'ease']);
  const out = raw.map((kf, i) => {
    if (!kf || typeof kf !== 'object' || Array.isArray(kf)) {
      throw new Error(`第 ${i + 1} 个关键帧须为对象`);
    }
    for (const k of Object.keys(kf)) {
      if (!allowed.has(k)) throw new Error(`第 ${i + 1} 个关键帧包含未知字段 ${k}`);
    }
    const t = Number(kf.t);
    if (!Number.isFinite(t) || t < 0 || t > 1) {
      throw new Error(`第 ${i + 1} 个关键帧时间 t 须在 0–1 之间`);
    }
    const entry = { t: round5(t) };
    if (kf.x !== undefined) {
      const x = Number(kf.x);
      if (!Number.isFinite(x) || x < -1 || x > 1) throw new Error(`第 ${i + 1} 个关键帧 x 须在 -1–1 之间`);
      entry.x = round5(x);
    }
    if (kf.y !== undefined) {
      const y = Number(kf.y);
      if (!Number.isFinite(y) || y < -1 || y > 1) throw new Error(`第 ${i + 1} 个关键帧 y 须在 -1–1 之间`);
      entry.y = round5(y);
    }
    if (kf.scale !== undefined) {
      const scale = Number(kf.scale);
      if (!Number.isFinite(scale) || scale < 0.25 || scale > 4) throw new Error(`第 ${i + 1} 个关键帧 scale 须在 0.25–4 之间`);
      entry.scale = round5(scale);
    }
    if (kf.rotate !== undefined) {
      const rotate = Number(kf.rotate);
      if (!Number.isFinite(rotate) || rotate < -180 || rotate > 180) throw new Error(`第 ${i + 1} 个关键帧 rotate 须在 -180–180 度之间`);
      entry.rotate = round5(rotate);
    }
    if (kf.opacity !== undefined) {
      const opacity = Number(kf.opacity);
      if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error(`第 ${i + 1} 个关键帧 opacity 须在 0–1 之间`);
      entry.opacity = round5(opacity);
    }
    if (kf.ease !== undefined) {
      if (!KEYFRAME_EASINGS.includes(kf.ease)) {
        throw new Error(`第 ${i + 1} 个关键帧缓动 ease 须为 ${KEYFRAME_EASINGS.join(' / ')}`);
      }
      entry.ease = kf.ease;
    }
    return entry;
  });

  out.sort((a, b) => a.t - b.t);
  for (let i = 1; i < out.length; i++) {
    if (out[i].t <= out[i - 1].t + 1e-6) {
      throw new Error('关键帧时间 t 须严格递增');
    }
  }
  return out;
}

/**
 * Resolve effective keyframes for a clip or layer (explicit keyframes override cameraMotion preset).
 */
export function resolveKeyframes(keyframes, cameraMotion = null, base = DEFAULT_TRANSFORM) {
  const source = Array.isArray(keyframes) && keyframes.length >= 2
    ? keyframes
    : (cameraMotion && CAMERA_MOTION_PRESETS[cameraMotion]?.keyframes) || null;
  if (!source) return null;
  return source.map(kf => ({
    t: kf.t,
    x: kf.x ?? base.x ?? 0,
    y: kf.y ?? base.y ?? 0,
    scale: kf.scale ?? base.scale ?? 1,
    rotate: kf.rotate ?? base.rotate ?? 0,
    opacity: kf.opacity ?? base.opacity ?? 1,
    ease: kf.ease ?? 'linear'
  }));
}

/**
 * Evaluate transform at normalized progress u in [0, 1] (or seconds when duration > 0 is passed).
 */
export function evaluateKeyframes(keyframes, timeOrU, duration = null, base = DEFAULT_TRANSFORM) {
  const list = Array.isArray(keyframes) && keyframes.length ? keyframes : null;
  const fallback = {
    x: base.x ?? 0,
    y: base.y ?? 0,
    scale: base.scale ?? 1,
    rotate: base.rotate ?? 0,
    opacity: base.opacity ?? 1
  };
  if (!list) return fallback;
  const u = duration != null && duration > 0
    ? clamp((Number(timeOrU) || 0) / duration, 0, 1)
    : clamp(Number(timeOrU) || 0, 0, 1);

  if (u <= list[0].t) {
    const k = list[0];
    return {
      x: k.x ?? fallback.x,
      y: k.y ?? fallback.y,
      scale: k.scale ?? fallback.scale,
      rotate: k.rotate ?? fallback.rotate,
      opacity: k.opacity ?? fallback.opacity
    };
  }
  const last = list.at(-1);
  if (u >= last.t) {
    return {
      x: last.x ?? fallback.x,
      y: last.y ?? fallback.y,
      scale: last.scale ?? fallback.scale,
      rotate: last.rotate ?? fallback.rotate,
      opacity: last.opacity ?? fallback.opacity
    };
  }

  let lo = 0;
  while (lo + 1 < list.length && list[lo + 1].t < u) lo++;
  const a = list[lo];
  const b = list[lo + 1];
  const span = Math.max(1e-6, b.t - a.t);
  const f = applyEasing(a.ease || 'linear', (u - a.t) / span);
  const lerp = (k, def) => {
    const av = a[k] ?? def;
    const bv = b[k] ?? def;
    return round5(av + (bv - av) * f);
  };
  return {
    x: lerp('x', fallback.x),
    y: lerp('y', fallback.y),
    scale: lerp('scale', fallback.scale),
    rotate: lerp('rotate', fallback.rotate),
    opacity: clamp(lerp('opacity', fallback.opacity), 0, 1)
  };
}

/**
 * Sample a channel into a piecewise-linear sequence of [seconds, value] points,
 * expanding eased segments so FFmpeg expressions remain shallow and match JS easing closely.
 */
export function sampleChannelCurve(keyframes, channel, duration, baseValue = 0, timeOffset = 0) {
  const dur = Math.max(0.04, Number(duration) || 1);
  const pts = [];
  const pushPoint = (tSec, val) => {
    const t = round5(timeOffset + tSec);
    const v = round5(val);
    if (pts.length && Math.abs(pts.at(-1)[0] - t) < 1e-5) return;
    pts.push([t, v]);
  };

  for (let i = 0; i < keyframes.length; i++) {
    const a = keyframes[i];
    const av = a[channel] ?? baseValue;
    pushPoint(a.t * dur, av);
    if (i + 1 < keyframes.length) {
      const b = keyframes[i + 1];
      const bv = b[channel] ?? baseValue;
      const ease = a.ease || 'linear';
      if (Math.abs(bv - av) > 1e-5 && ease !== 'linear') {
        const steps = ease === 'spring' ? 10 : 6;
        for (let s = 1; s < steps; s++) {
          const frac = s / steps;
          const tNorm = a.t + (b.t - a.t) * frac;
          const eased = applyEasing(ease, frac);
          pushPoint(tNorm * dur, av + (bv - av) * eased);
        }
      }
    }
  }
  return pts;
}

/**
 * Build a balanced binary FFmpeg piecewise-linear expression from [[t, v], ...].
 * Keeps parser recursion depth O(log N).
 */
export function buildPiecewiseExpr(points, timeVar = 't') {
  if (!points || !points.length) return '0';
  const values = points.map(p => p[1]);
  const minV = Math.min(...values);
  const maxV = Math.max(...values);
  if (Math.abs(maxV - minV) < 1e-5) return String(round5(values[0]));

  const seg = (lo, hi) => {
    if (lo === hi) return String(points[lo][1]);
    if (hi === lo + 1) {
      const [t0, a] = points[lo];
      const [t1, b] = points[hi];
      if (Math.abs(b - a) < 1e-5 || Math.abs(t1 - t0) < 1e-6) return String(a);
      const slope = round5((b - a) / (t1 - t0));
      return `(${a}+(${slope})*clip(${timeVar}-${t0},0,${round5(t1 - t0)}))`;
    }
    const mid = (lo + hi) >> 1;
    return `if(lt(${timeVar},${points[mid][0]}),${seg(lo, mid)},${seg(mid, hi)})`;
  };
  return seg(0, points.length - 1);
}

/**
 * Detect whether resolved keyframes actually deviate from static identity transform.
 */
export function hasActiveTransform(resolved, base = DEFAULT_TRANSFORM) {
  if (!resolved || !resolved.length) return false;
  return resolved.some(k =>
    Math.abs((k.x ?? 0) - (base.x ?? 0)) > 1e-4 ||
    Math.abs((k.y ?? 0) - (base.y ?? 0)) > 1e-4 ||
    Math.abs((k.scale ?? 1) - (base.scale ?? 1)) > 1e-4 ||
    Math.abs((k.rotate ?? 0) - (base.rotate ?? 0)) > 1e-3 ||
    Math.abs((k.opacity ?? 1) - (base.opacity ?? 1)) > 1e-4
  );
}

/**
 * Compile animated scaling into a constant-resolution FFmpeg filter segment using zoompan.
 * Avoids `scale=...:eval=frame` mid-stream frame-size changes, which FFmpeg 9+ rejects
 * when feeding fixed-dimension filters like rotate, overlay, or crop.
 */
export function buildFixedZoomFilter(scalePts, { width, height, fps = 30, forcePad = false } = {}) {
  const outW = Math.max(2, Math.round(Number(width) / 2) * 2);
  const outH = Math.max(2, Math.round(Number(height) / 2) * 2);
  const minScale = Math.min(...scalePts.map(p => p[1]));
  const parts = [];
  let zoomPts = scalePts;

  if (minScale < 1 - 1e-4) {
    const safeMin = Math.max(0.2, minScale);
    const padMul = Math.min(5, 1 / safeMin);
    const padW = Math.max(outW, Math.ceil((outW * padMul) / 2) * 2);
    const padH = Math.max(outH, Math.ceil((outH * padMul) / 2) * 2);
    const actualMul = Math.max(padW / outW, padH / outH);
    parts.push(`pad=${padW}:${padH}:(ow-iw)/2:(oh-ih)/2:color=black@0`);
    zoomPts = scalePts.map(([t, v]) => [t, round5(Math.max(1, v * actualMul))]);
  } else if (forcePad) {
    parts.push(`pad=${outW}:${outH}:(ow-iw)/2:(oh-ih)/2:color=black@0`);
  }

  const zoomExpr = buildPiecewiseExpr(zoomPts, 'it');
  parts.push(
    `zoompan=z='max(1,${zoomExpr})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${outW}x${outH}:fps=${fps}`,
    'format=rgba'
  );
  return parts.join(',');
}

/**
 * Compile clip-level keyframe transform into a self-contained FFmpeg filtergraph segment.
 * Takes input pad `[inLabel]` (already normalized to width x height, fps=30, PTS from 0)
 * and outputs `[outLabel]` at exact `width x height` yuv420p.
 * Returns null if transform is identity (no-op fast path).
 */
export function compileClipKeyframeGraph({
  keyframes,
  cameraMotion = null,
  width,
  height,
  duration,
  fps = 30,
  inLabel = 'kfin',
  outLabel = 'kfout',
  prefix = 'kf'
}) {
  const resolved = resolveKeyframes(keyframes, cameraMotion, DEFAULT_TRANSFORM);
  if (!hasActiveTransform(resolved, DEFAULT_TRANSFORM)) return null;

  const scalePts = sampleChannelCurve(resolved, 'scale', duration, 1);
  const xPts = sampleChannelCurve(resolved, 'x', duration, 0);
  const yPts = sampleChannelCurve(resolved, 'y', duration, 0);
  const rotPts = sampleChannelCurve(resolved, 'rotate', duration, 0);
  const opPts = sampleChannelCurve(resolved, 'opacity', duration, 1);

  const hasScale = scalePts.some(p => Math.abs(p[1] - 1) > 1e-4);
  const hasRot = rotPts.some(p => Math.abs(p[1]) > 1e-3);
  const hasOp = opPts.some(p => Math.abs(p[1] - 1) > 1e-4);
  const opVaries = Math.abs(Math.max(...opPts.map(p => p[1])) - Math.min(...opPts.map(p => p[1]))) > 1e-4;

  const xExpr = buildPiecewiseExpr(xPts, 't');
  const yExpr = buildPiecewiseExpr(yPts, 't');
  const rotExpr = buildPiecewiseExpr(rotPts, 't');

  const fgChain = ['format=rgba'];
  if (hasScale) {
    fgChain.push(buildFixedZoomFilter(scalePts, { width, height, fps }));
  }
  if (hasRot) {
    fgChain.push(`rotate='(${rotExpr})*PI/180':fillcolor=black@0:ow=rotw(0):oh=roth(0)`);
  }
  if (hasOp) {
    if (opVaries) {
      const opExprGeq = buildPiecewiseExpr(opPts, 'T');
      fgChain.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*clip(${opExprGeq},0,1)'`);
    } else {
      const alpha = clamp(opPts[0][1], 0, 1).toFixed(4);
      fgChain.push(`colorchannelmixer=aa=${alpha}`);
    }
  }

  const fgTag = `${prefix}_fg`;
  const bgTag = `${prefix}_bg`;
  const durStr = round3(Math.max(0.04, duration) + 0.1);
  const graph = [
    `[${inLabel}]${fgChain.join(',')}[${fgTag}]`,
    `color=c=black:s=${width}x${height}:r=${fps}:d=${durStr}[${bgTag}]`,
    `[${bgTag}][${fgTag}]overlay=x='(W-w)/2+W*(${xExpr})':y='(H-h)/2+H*(${yExpr})':format=auto:shortest=1,format=yuv420p[${outLabel}]`
  ].join(';');

  return { graph, resolved };
}
