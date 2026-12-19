// Pure client-side real-time preview evaluation for color grades, camera keyframes,
// speed curves, VFX, transitions, and audio fade envelopes.
// Shares exact keyframe and speed-curve math with the FFmpeg backend.

import { resolveKeyframes, evaluateKeyframes } from './keyframes.js';
import { outputToSourceTime, speedAtProgress } from './speed-ramp.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round3 = v => Math.round((Number(v) || 0) * 1000) / 1000;
const round2 = v => Math.round((Number(v) || 0) * 100) / 100;

export const GRADE_PREVIEW_PRESETS = Object.freeze({
  none: { filter: '', tint: '', vignette: 0 },
  natural_film: {
    filter: 'contrast(1.06) saturate(0.94) brightness(0.99)',
    tint: '',
    vignette: 0
  },
  cold_noir: {
    filter: 'contrast(1.12) saturate(0.8) brightness(0.97) hue-rotate(8deg)',
    tint: 'rgba(18, 42, 78, 0.14)',
    vignette: 0.22
  },
  warm_cinema: {
    filter: 'contrast(1.07) saturate(0.98) brightness(1.01) sepia(0.14)',
    tint: 'rgba(180, 105, 36, 0.1)',
    vignette: 0.1
  },
  amber_teal: {
    filter: 'contrast(1.1) saturate(0.96) brightness(0.99) sepia(0.08) hue-rotate(-4deg)',
    tint: 'linear-gradient(135deg, rgba(16, 110, 128, 0.12), rgba(205, 130, 42, 0.12))',
    vignette: 0.12
  },
  desaturated_realism: {
    filter: 'contrast(1.08) saturate(0.76) brightness(0.98)',
    tint: 'rgba(30, 40, 56, 0.06)',
    vignette: 0.08
  },
  vivid_ad: {
    filter: 'contrast(1.12) saturate(1.24) brightness(1.02)',
    tint: '',
    vignette: 0
  },
  teal_orange: {
    filter: 'contrast(1.14) saturate(1.1) brightness(0.99) sepia(0.12) hue-rotate(-8deg)',
    tint: 'linear-gradient(135deg, rgba(0, 128, 148, 0.14), rgba(226, 122, 34, 0.14))',
    vignette: 0.14
  },
  cyber_neon: {
    filter: 'contrast(1.18) saturate(1.32) brightness(0.97) hue-rotate(-14deg)',
    tint: 'linear-gradient(135deg, rgba(14, 165, 233, 0.14), rgba(217, 70, 239, 0.16))',
    vignette: 0.18
  },
  vintage_film: {
    filter: 'contrast(1.05) saturate(0.84) brightness(1.01) sepia(0.24)',
    tint: 'rgba(166, 126, 72, 0.12)',
    vignette: 0.34
  },
  high_key: {
    filter: 'contrast(1.04) saturate(1.06) brightness(1.08)',
    tint: 'rgba(255, 255, 255, 0.06)',
    vignette: 0
  }
});

export function evaluateGradePreview(grade) {
  return GRADE_PREVIEW_PRESETS[grade] ?? GRADE_PREVIEW_PRESETS.none;
}

/**
 * Map clip-local output time (seconds since row.from) to source media time and
 * instantaneous playback speed, supporting both linear speed and curve speed ramps.
 */
export function evaluateClipPlayback(clip, localOutputTime) {
  const start = Number(clip?.start) || 0;
  const end = Number(clip?.end) || start;
  const srcDur = Math.max(0.04, end - start);
  const outT = Math.max(0, Number(localOutputTime) || 0);
  if (clip?.speedCurve?.points?.length >= 2) {
    const srcOffset = outputToSourceTime(clip.speedCurve, srcDur, outT);
    const progress = clamp(srcOffset / srcDur, 0, 1);
    const instantSpeed = clamp(speedAtProgress(clip.speedCurve, progress), 0.25, 4);
    return {
      sourceTime: round3(start + srcOffset),
      instantSpeed: round3(instantSpeed),
      hasCurve: true
    };
  }
  const speed = clamp(Number(clip?.speed) || 1, 0.25, 4);
  return {
    sourceTime: round3(Math.min(end, start + outT * speed)),
    instantSpeed: round3(speed),
    hasCurve: false
  };
}

/**
 * Evaluate linear audio fade-in / fade-out envelope for a clip in [0, 1].
 */
export function evaluateAudioFadeGain(clip, localOutputTime, clipOutputDuration) {
  const dur = Math.max(0, Number(clipOutputDuration) || 0);
  if (dur <= 0) return 1;
  let fi = Math.max(0, Number(clip?.fadeIn) || 0);
  let fo = Math.max(0, Number(clip?.fadeOut) || 0);
  if (!fi && !fo) return 1;
  if (fi + fo > dur) {
    const scale = dur / (fi + fo);
    fi *= scale;
    fo *= scale;
  }
  const t = clamp(Number(localOutputTime) || 0, 0, dur);
  let gain = 1;
  if (fi > 0 && t < fi) gain *= t / fi;
  if (fo > 0 && t > dur - fo) gain *= (dur - t) / fo;
  return round3(clamp(gain, 0, 1));
}

/**
 * Evaluate cameraMotion preset or custom keyframes at clip-local output time.
 */
export function evaluateClipCamera(clip, localOutputTime, clipOutputDuration) {
  const kfs = resolveKeyframes(clip?.keyframes, clip?.cameraMotion);
  if (!kfs) {
    return { active: false, x: 0, y: 0, scale: 1, rotate: 0, opacity: 1 };
  }
  const dur = Math.max(0.04, Number(clipOutputDuration) || 1);
  const t = clamp(Number(localOutputTime) || 0, 0, dur);
  const val = evaluateKeyframes(kfs, t, dur);
  return {
    active: true,
    x: round3(val.x),
    y: round3(val.y),
    scale: round3(val.scale),
    rotate: round3(val.rotate),
    opacity: round3(val.opacity)
  };
}

const VFX_DEFAULTS = {
  flash_white: { intensity: 0.8, duration: 0.35 },
  flash_black: { intensity: 0.85, duration: 0.35 },
  shake: { intensity: 0.65, frequency: 18, duration: 0.55 },
  impact_zoom: { intensity: 0.7, duration: 0.45 },
  glitch: { intensity: 0.7, frequency: 14, duration: 0.5 },
  chromatic: { intensity: 0.65, duration: 0.45 },
  blur_in: { intensity: 0.7, duration: 0.5 },
  blur_out: { intensity: 0.7, duration: 0.5 },
  blur_pulse: { intensity: 0.65, duration: 0.35 },
  vignette_pulse: { intensity: 0.65 },
  retro_vhs: { intensity: 0.65 },
  letterbox: { intensity: 0.55 },
  strobe: { intensity: 0.6, frequency: 10, duration: 0.8 },
  bw_contrast: { intensity: 0.75 }
};

/**
 * Evaluate active clip VFX filters, geometric offsets, and overlays at clip-local output time.
 */
export function evaluateClipVfx(clip, localOutputTime, clipOutputDuration) {
  const list = Array.isArray(clip?.vfx) ? clip.vfx : [];
  const res = {
    activeTypes: [],
    dx: 0,
    dy: 0,
    scale: 1,
    rotate: 0,
    opacity: 1,
    filters: [],
    flashWhite: 0,
    flashBlack: 0,
    vignette: 0,
    letterboxPct: 0,
    scanlines: 0,
    chromatic: 0
  };
  if (!list.length) return res;

  const dur = Math.max(0.04, Number(clipOutputDuration) || 1);
  const t = clamp(Number(localOutputTime) || 0, 0, dur);

  for (const raw of list) {
    const fx = typeof raw === 'string' ? { type: raw } : raw;
    const type = fx?.type;
    const def = VFX_DEFAULTS[type];
    if (!def) continue;
    const intensity = clamp(Number(fx.intensity ?? def.intensity), 0.05, 1);
    const freq = clamp(Number(fx.frequency ?? def.frequency ?? 12), 1, 40);
    const defaultStart = type === 'blur_out' ? Math.max(0, dur - (def.duration ?? 0.5)) : 0;
    const start = fx.start != null ? Number(fx.start) : defaultStart;
    const end = fx.end != null ? Number(fx.end) : (def.duration != null ? Math.min(dur, start + def.duration) : dur);
    if (t < start || t > end) continue;
    const span = Math.max(0.04, end - start);
    const u = clamp((t - start) / span, 0, 1);
    res.activeTypes.push(type);

    switch (type) {
      case 'flash_white': {
        const env = (1 - u) * (1 - u) * intensity;
        res.flashWhite = Math.max(res.flashWhite, round3(env * 0.92));
        res.filters.push(`brightness(${round2(1 + env * 0.65)})`);
        break;
      }
      case 'flash_black': {
        const env = Math.sin(Math.PI * u) * intensity;
        res.flashBlack = Math.max(res.flashBlack, round3(env * 0.95));
        break;
      }
      case 'shake': {
        const decay = 1 - 0.65 * u;
        const amp = 0.022 * intensity * decay;
        res.dx += Math.sin(t * freq * Math.PI * 2) * amp;
        res.dy += Math.cos(t * freq * Math.PI * 1.7 + 0.9) * amp * 0.75;
        res.rotate += Math.sin(t * freq * Math.PI * 1.3) * 1.6 * intensity * decay;
        res.scale *= 1 + amp * 2.2;
        break;
      }
      case 'impact_zoom': {
        const pulse = Math.sin(Math.PI * Math.pow(u, 0.65)) * intensity;
        res.scale *= 1 + 0.22 * pulse;
        break;
      }
      case 'glitch': {
        const step = Math.floor(t * freq);
        const burst = (step % 3 === 0 || Math.sin(t * freq * 3.1) > 0.35) ? 1 : 0.25;
        res.dx += Math.sin(step * 12.7) * 0.025 * intensity * burst;
        res.scale *= 1 + 0.05 * intensity * burst;
        res.filters.push(`hue-rotate(${Math.round(Math.sin(step * 7.3) * 45 * intensity * burst)}deg)`, `contrast(${round2(1 + 0.25 * intensity * burst)})`);
        res.chromatic = Math.max(res.chromatic, round3(intensity * burst));
        break;
      }
      case 'chromatic': {
        const env = Math.sin(Math.PI * u) * intensity;
        res.chromatic = Math.max(res.chromatic, round3(env));
        res.filters.push(`saturate(${round2(1 + 0.35 * env)})`);
        break;
      }
      case 'blur_in': {
        const px = (1 - u) * 12 * intensity;
        if (px > 0.15) res.filters.push(`blur(${round2(px)}px)`);
        break;
      }
      case 'blur_out': {
        const px = u * 12 * intensity;
        if (px > 0.15) res.filters.push(`blur(${round2(px)}px)`);
        break;
      }
      case 'blur_pulse': {
        const px = Math.sin(Math.PI * u) * 10 * intensity;
        if (px > 0.15) res.filters.push(`blur(${round2(px)}px)`);
        break;
      }
      case 'vignette_pulse': {
        const pulse = 0.55 + 0.45 * Math.sin(t * Math.PI * 2.2);
        res.vignette = Math.max(res.vignette, round3(intensity * pulse * 0.85));
        break;
      }
      case 'retro_vhs': {
        res.filters.push(`contrast(${round2(1 + 0.12 * intensity)})`, `saturate(${round2(1 - 0.22 * intensity)})`, `sepia(${round2(0.22 * intensity)})`);
        res.scanlines = Math.max(res.scanlines, round3(intensity));
        res.vignette = Math.max(res.vignette, round3(intensity * 0.35));
        break;
      }
      case 'letterbox': {
        res.letterboxPct = Math.max(res.letterboxPct, round2(clamp(4 + intensity * 14, 4, 22)));
        break;
      }
      case 'strobe': {
        const phase = Math.sin(t * freq * Math.PI * 2);
        if (phase > 0) {
          res.flashWhite = Math.max(res.flashWhite, round3(0.45 * intensity));
          res.filters.push(`brightness(${round2(1 + 0.35 * intensity)})`);
        } else {
          res.flashBlack = Math.max(res.flashBlack, round3(0.35 * intensity));
        }
        break;
      }
      case 'bw_contrast': {
        res.filters.push('grayscale(1)', `contrast(${round2(1.2 + 0.5 * intensity)})`);
        break;
      }
    }
  }

  res.dx = round3(res.dx);
  res.dy = round3(res.dy);
  res.scale = round3(res.scale);
  res.rotate = round3(res.rotate);
  return res;
}

function radialPolygon(u) {
  const angle = clamp(u, 0, 1) * Math.PI * 2;
  const pts = ['50% 50%', '50% 0%'];
  const corners = [
    [Math.PI * 0.25, '100% 0%'],
    [Math.PI * 0.75, '100% 100%'],
    [Math.PI * 1.25, '0% 100%'],
    [Math.PI * 1.75, '0% 0%']
  ];
  for (const [lim, coord] of corners) {
    if (angle > lim) pts.push(coord);
  }
  const ex = 50 + Math.sin(angle) * 75;
  const ey = 50 - Math.cos(angle) * 75;
  pts.push(`${round2(clamp(ex, -25, 125))}% ${round2(clamp(ey, -25, 125))}%`);
  return `polygon(${pts.join(', ')})`;
}

/**
 * Evaluate incoming/outgoing styles for all 19 FFmpeg xfade transition types.
 * Returns null when not inside an active transition window.
 */
export function evaluateTransitionFrame(transitionIn, progress) {
  const type = transitionIn?.type;
  if (!type || type === 'none') return null;
  const u = clamp(Number(progress) || 0, 0, 1);
  const inv = 1 - u;
  const out = {
    type,
    progress: round3(u),
    incoming: { opacity: 1, transform: '', clipPath: '', filter: '' },
    outgoing: { opacity: 1, transform: '', clipPath: '', filter: '' },
    outgoingOnTop: false,
    flashColor: '',
    flashOpacity: 0
  };

  switch (type) {
    case 'fade':
    case 'dissolve':
      out.incoming.opacity = round3(u);
      break;
    case 'fadeblack':
      out.incoming.opacity = u >= 0.5 ? 1 : 0;
      out.outgoing.opacity = u < 0.5 ? 1 : 0;
      out.flashColor = '#000000';
      out.flashOpacity = round3(u < 0.5 ? u * 2 : inv * 2);
      break;
    case 'fadewhite':
      out.incoming.opacity = u >= 0.5 ? 1 : 0;
      out.outgoing.opacity = u < 0.5 ? 1 : 0;
      out.flashColor = '#ffffff';
      out.flashOpacity = round3(u < 0.5 ? u * 2 : inv * 2);
      break;
    case 'wipeleft':
      out.incoming.clipPath = `inset(0 0 0 ${round2(inv * 100)}%)`;
      break;
    case 'wiperight':
      out.incoming.clipPath = `inset(0 ${round2(inv * 100)}% 0 0)`;
      break;
    case 'wipeup':
      out.incoming.clipPath = `inset(${round2(inv * 100)}% 0 0 0)`;
      break;
    case 'wipedown':
      out.incoming.clipPath = `inset(0 0 ${round2(inv * 100)}% 0)`;
      break;
    case 'slideleft':
      out.incoming.transform = `translate3d(${round2(inv * 100)}%, 0, 0)`;
      break;
    case 'slideright':
      out.incoming.transform = `translate3d(${round2(-inv * 100)}%, 0, 0)`;
      break;
    case 'smoothleft':
      out.incoming.transform = `translate3d(${round2(inv * 100)}%, 0, 0)`;
      out.outgoing.transform = `translate3d(${round2(-u * 100)}%, 0, 0)`;
      break;
    case 'smoothright':
      out.incoming.transform = `translate3d(${round2(-inv * 100)}%, 0, 0)`;
      out.outgoing.transform = `translate3d(${round2(u * 100)}%, 0, 0)`;
      break;
    case 'zoomin':
      out.incoming.opacity = round3(u);
      out.incoming.transform = `scale(${round3(0.68 + 0.32 * u)})`;
      out.outgoing.transform = `scale(${round3(1 + 0.16 * u)})`;
      break;
    case 'circleopen':
      out.incoming.clipPath = `circle(${round2(u * 75)}% at 50% 50%)`;
      break;
    case 'circleclose':
      out.outgoingOnTop = true;
      out.outgoing.clipPath = `circle(${round2(inv * 75)}% at 50% 50%)`;
      break;
    case 'radial':
      out.incoming.clipPath = radialPolygon(u);
      break;
    case 'pixelize': {
      const blur = round2(Math.sin(Math.PI * u) * 10);
      const contrast = round2(1 + Math.sin(Math.PI * u) * 0.35);
      out.incoming.opacity = round3(u);
      out.incoming.filter = `blur(${blur}px) contrast(${contrast})`;
      out.outgoing.filter = `blur(${blur}px) contrast(${contrast})`;
      break;
    }
    case 'diagtl': {
      const pct = round2(u * 200);
      out.incoming.clipPath = `polygon(0% 0%, ${pct}% 0%, 0% ${pct}%)`;
      break;
    }
    case 'hblur': {
      const blur = round2(Math.sin(Math.PI * u) * 14);
      out.incoming.opacity = round3(u);
      out.incoming.filter = `blur(${blur}px)`;
      out.outgoing.filter = `blur(${blur}px)`;
      break;
    }
    default:
      out.incoming.opacity = round3(u);
      break;
  }

  return out;
}

/**
 * Compose full real-time preview visual state for the active stage frame.
 */
export function evaluateStageEffects({ plan, row, prevRow = null, playhead = 0, playing = false }) {
  const grade = evaluateGradePreview(plan?.grade ?? 'none');
  if (!row?.clip) {
    return {
      gradeName: plan?.grade ?? 'none',
      gradeFilter: grade.filter,
      gradeTint: grade.tint,
      primaryTransform: '',
      primaryOpacity: 1,
      primaryFilter: grade.filter,
      primaryClipPath: '',
      transition: null,
      vfx: evaluateClipVfx(null, 0, 1),
      camera: { active: false, x: 0, y: 0, scale: 1, rotate: 0, opacity: 1 },
      vignette: grade.vignette,
      flashColor: '',
      flashOpacity: 0,
      letterboxPct: 0,
      scanlines: 0,
      chromatic: 0
    };
  }

  const dur = Math.max(0.04, Number(row.duration) || 1);
  const localOut = clamp((Number(playhead) || 0) - (Number(row.from) || 0), 0, dur);
  const camera = evaluateClipCamera(row.clip, localOut, dur);
  const vfx = evaluateClipVfx(row.clip, localOut, dur);

  const overlap = Number(row.transitionOverlapIn) || 0;
  const inTransWindow = Boolean(
    prevRow &&
    row.clip.transitionIn?.type &&
    row.clip.transitionIn.type !== 'none' &&
    overlap >= 0.05 &&
    localOut < overlap &&
    (playing || localOut > 0.001)
  );
  const transition = inTransWindow
    ? evaluateTransitionFrame(row.clip.transitionIn, localOut / overlap)
    : null;

  const tx = round2((camera.x + vfx.dx) * 100);
  const ty = round2((camera.y + vfx.dy) * 100);
  const scale = round3(camera.scale * vfx.scale);
  const rot = round2(camera.rotate + vfx.rotate);
  const parts = [];
  if (transition?.incoming.transform) parts.push(transition.incoming.transform);
  if (Math.abs(tx) > 0.01 || Math.abs(ty) > 0.01) parts.push(`translate3d(${tx}%, ${ty}%, 0)`);
  if (Math.abs(scale - 1) > 0.001) parts.push(`scale(${scale})`);
  if (Math.abs(rot) > 0.01) parts.push(`rotate(${rot}deg)`);

  const filters = [];
  if (grade.filter) filters.push(grade.filter);
  if (vfx.filters.length) filters.push(...vfx.filters);
  if (transition?.incoming.filter) filters.push(transition.incoming.filter);

  let flashColor = '';
  let flashOpacity = 0;
  if (transition?.flashOpacity > 0) {
    flashColor = transition.flashColor;
    flashOpacity = transition.flashOpacity;
  } else if (vfx.flashWhite >= vfx.flashBlack && vfx.flashWhite > 0) {
    flashColor = '#ffffff';
    flashOpacity = vfx.flashWhite;
  } else if (vfx.flashBlack > 0) {
    flashColor = '#000000';
    flashOpacity = vfx.flashBlack;
  }

  return {
    gradeName: plan?.grade ?? 'none',
    gradeFilter: grade.filter,
    gradeTint: grade.tint,
    primaryTransform: parts.join(' '),
    primaryOpacity: round3(clamp(camera.opacity * vfx.opacity * (transition?.incoming.opacity ?? 1), 0, 1)),
    primaryFilter: filters.join(' '),
    primaryClipPath: transition?.incoming.clipPath ?? '',
    transition,
    vfx,
    camera,
    vignette: round3(clamp(Math.max(grade.vignette, vfx.vignette), 0, 0.92)),
    flashColor,
    flashOpacity: round3(clamp(flashOpacity, 0, 1)),
    letterboxPct: vfx.letterboxPct,
    scanlines: vfx.scanlines,
    chromatic: vfx.chromatic
  };
}

const STATIC_VFX_TYPES = new Set(['letterbox', 'bw_contrast', 'retro_vhs']);

/**
 * Compute ideal auto-seek and auto-play preview window when a user changes an effect
 * in the inspector, so dynamic effects (transitions, camera motion, speed curves,
 * VFX, audio fades) immediately play from their start without manual scrubbing.
 */
export function computeEffectPreviewWindow(layout, clipIndex, spec = {}, currentPlayhead = 0) {
  const rows = layout?.rows;
  if (!Array.isArray(rows) || !rows.length) return null;
  const idx = clamp(Math.floor(Number(clipIndex) || 0), 0, rows.length - 1);
  const row = rows[idx];
  if (!row) return null;
  const total = Math.max(0, Number(layout.total) || row.to || 0);
  const kind = spec?.kind;

  switch (kind) {
    case 'transition': {
      const overlap = Math.max(0.1, Number(row.transitionOverlapIn) || Number(row.clip?.transitionIn?.duration) || 0.35);
      const preRoll = Math.min(0.45, row.from);
      const start = round3(Math.max(0, row.from - preRoll));
      const stopAt = round3(Math.min(total, Math.max(row.from + overlap + 0.8, start + 1.2)));
      return { start, stopAt, play: stopAt > start + 0.05 };
    }
    case 'camera': {
      const start = round3(row.from);
      const stopAt = round3(Math.min(row.to, row.from + 4));
      return { start, stopAt, play: stopAt > start + 0.05 };
    }
    case 'speedCurve': {
      const start = round3(row.from);
      const stopAt = round3(Math.min(row.to, row.from + 5));
      return { start, stopAt, play: stopAt > start + 0.05 };
    }
    case 'speed': {
      const start = round3(row.from);
      const stopAt = round3(Math.min(row.to, row.from + 2.5));
      return { start, stopAt, play: stopAt > start + 0.05 };
    }
    case 'vfx': {
      const type = spec.vfxType;
      if (STATIC_VFX_TYPES.has(type)) {
        const inside = currentPlayhead >= row.from && currentPlayhead < row.to;
        return { start: round3(inside ? currentPlayhead : row.from), stopAt: null, play: false };
      }
      if (type === 'blur_out') {
        const start = round3(Math.max(row.from, row.to - 1.2));
        const stopAt = round3(row.to);
        return { start, stopAt, play: stopAt > start + 0.05 };
      }
      const start = round3(row.from);
      const stopAt = round3(Math.min(row.to, row.from + 1.8));
      return { start, stopAt, play: stopAt > start + 0.05 };
    }
    case 'fadeIn': {
      const dur = Math.max(0, Number(spec.value) || Number(row.clip?.fadeIn) || 0);
      if (dur <= 0) return null;
      const start = round3(row.from);
      const stopAt = round3(Math.min(row.to, row.from + Math.max(1.2, Math.min(4, dur + 0.5))));
      return { start, stopAt, play: stopAt > start + 0.05 };
    }
    case 'fadeOut': {
      const dur = Math.max(0, Number(spec.value) || Number(row.clip?.fadeOut) || 0);
      if (dur <= 0) return null;
      const span = Math.max(1.2, Math.min(4, dur + 0.5));
      const start = round3(Math.max(row.from, row.to - span));
      const stopAt = round3(row.to);
      return { start, stopAt, play: stopAt > start + 0.05 };
    }
    case 'focus': {
      const inside = currentPlayhead >= row.from && currentPlayhead < row.to;
      return { start: round3(inside ? currentPlayhead : row.from), stopAt: null, play: false };
    }
    default:
      return null;
  }
}
