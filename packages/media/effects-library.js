// Built-in zero-asset Transitions, Visual Effects (VFX), and Extended Color Grades.
// All parameters are strictly whitelisted and compiled into safe FFmpeg filter strings.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round3 = v => Math.round(v * 1000) / 1000;

// 19 real FFmpeg xfade transitions + 'none' (shared by pure-edit and drama compose).
export const TRANSITION_CATALOG = Object.freeze({
  none: { label: '无转场', category: 'basic' },
  fade: { label: '叠化淡入', category: 'classic' },
  fadeblack: { label: '黑场过渡', category: 'classic' },
  fadewhite: { label: '闪白过渡', category: 'classic' },
  dissolve: { label: '颗粒溶化', category: 'classic' },
  wipeleft: { label: '向左擦除', category: 'wipe' },
  wiperight: { label: '向右擦除', category: 'wipe' },
  wipeup: { label: '向上擦除', category: 'wipe' },
  wipedown: { label: '向下擦除', category: 'wipe' },
  slideleft: { label: '向左推入', category: 'slide' },
  slideright: { label: '向右推入', category: 'slide' },
  smoothleft: { label: '丝滑左移', category: 'slide' },
  smoothright: { label: '丝滑右移', category: 'slide' },
  zoomin: { label: '缩放推进', category: 'dynamic' },
  circleopen: { label: '圆形展开', category: 'dynamic' },
  circleclose: { label: '圆形收拢', category: 'dynamic' },
  radial: { label: '旋转扫描', category: 'dynamic' },
  pixelize: { label: '像素化过渡', category: 'dynamic' },
  diagtl: { label: '斜向切入', category: 'dynamic' },
  hblur: { label: '动感模糊切换', category: 'dynamic' }
});

export const TRANSITION_TYPES = Object.freeze(Object.keys(TRANSITION_CATALOG));

export const EXTENDED_COLOR_GRADES = Object.freeze({
  none: { label: '原色', filter: '' },
  natural_film: {
    label: '自然电影',
    filter: 'eq=contrast=1.06:saturation=0.94:brightness=-0.01,colorbalance=rs=-0.02:bs=0.03:rh=0.02:bh=-0.02'
  },
  cold_noir: {
    label: '冷调悬疑',
    filter: 'eq=contrast=1.12:saturation=0.80:brightness=-0.03,colorbalance=rs=-0.06:gs=-0.02:bs=0.07:rm=-0.02:bm=0.03'
  },
  warm_cinema: {
    label: '暖色电影',
    filter: 'eq=contrast=1.07:saturation=0.98:brightness=0.01,colorbalance=rs=0.03:gs=0.01:bs=-0.04:rh=0.05:gh=0.02:bh=-0.04'
  },
  amber_teal: {
    label: '青橙质感',
    filter: 'eq=contrast=1.10:saturation=0.95:brightness=-0.01,colorbalance=rs=-0.06:gs=0.02:bs=0.07:rh=0.07:gh=0.02:bh=-0.06'
  },
  desaturated_realism: {
    label: '低饱和纪实',
    filter: 'eq=contrast=1.08:saturation=0.76:brightness=-0.02,colorbalance=rs=-0.01:bs=0.02'
  },
  vivid_ad: {
    label: '高饱和广告',
    filter: 'eq=contrast=1.12:saturation=1.22:brightness=0.02,unsharp=5:5:0.45:5:5:0'
  },
  teal_orange: {
    label: '青橙电影大片',
    filter: 'eq=contrast=1.14:saturation=1.08:brightness=-0.01,colorbalance=rs=-0.08:gs=0.02:bs=0.09:rh=0.09:gh=0.03:bh=-0.07'
  },
  cyber_neon: {
    label: '赛博霓虹',
    filter: 'eq=contrast=1.18:saturation=1.28:brightness=-0.03,colorbalance=rs=-0.06:gs=-0.04:bs=0.12:rh=0.10:gh=-0.03:bh=0.08'
  },
  vintage_film: {
    label: '复古胶片',
    filter: 'eq=contrast=1.05:saturation=0.84:brightness=0.01,colorbalance=rs=0.05:gs=0.03:bs=-0.06:rh=0.06:gh=0.04:bh=-0.05,vignette=angle=PI/5'
  },
  high_key: {
    label: '明亮通透',
    filter: 'eq=contrast=1.04:saturation=1.06:brightness=0.05:gamma=1.06'
  }
});

export const GRADE_NAMES = Object.freeze(Object.keys(EXTENDED_COLOR_GRADES));

export const VFX_CATALOG = Object.freeze({
  flash_white: { label: '闪白冲击', category: 'impact', defaultIntensity: 0.8, defaultDuration: 0.35 },
  flash_black: { label: '黑闪顿挫', category: 'impact', defaultIntensity: 0.85, defaultDuration: 0.35 },
  shake: { label: '画面震动', category: 'motion', defaultIntensity: 0.65, defaultFrequency: 18, defaultDuration: 0.55 },
  impact_zoom: { label: '冲击弹缩放', category: 'motion', defaultIntensity: 0.7, defaultDuration: 0.45 },
  glitch: { label: '故障撕裂', category: 'stylize', defaultIntensity: 0.7, defaultFrequency: 14, defaultDuration: 0.5 },
  chromatic: { label: '色差脉冲', category: 'stylize', defaultIntensity: 0.65, defaultDuration: 0.45 },
  blur_in: { label: '虚焦入场', category: 'blur', defaultIntensity: 0.7, defaultDuration: 0.5 },
  blur_out: { label: '虚焦退场', category: 'blur', defaultIntensity: 0.7, defaultDuration: 0.5 },
  blur_pulse: { label: '动感模糊脉冲', category: 'blur', defaultIntensity: 0.65, defaultDuration: 0.35 },
  vignette_pulse: { label: '暗角聚焦', category: 'atmosphere', defaultIntensity: 0.65 },
  retro_vhs: { label: '复古 VHS 胶片', category: 'atmosphere', defaultIntensity: 0.65 },
  letterbox: { label: '电影宽银幕黑边', category: 'framing', defaultIntensity: 0.55 },
  strobe: { label: '节奏频闪', category: 'impact', defaultIntensity: 0.6, defaultFrequency: 10, defaultDuration: 0.8 },
  bw_contrast: { label: '高反差黑白', category: 'stylize', defaultIntensity: 0.75 }
});

export const VFX_TYPES = Object.freeze(Object.keys(VFX_CATALOG));

export function normalizeTransitionIn(raw, clipIndex = 1) {
  if (raw == null || raw === 'none') return null;
  const obj = typeof raw === 'string' ? { type: raw, duration: 0.35 } : raw;
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('转场参数须为对象或转场名');
  }
  for (const k of Object.keys(obj)) {
    if (!['type', 'duration'].includes(k)) throw new Error(`转场包含未知字段 ${k}`);
  }
  const type = String(obj.type || 'none');
  if (!Object.hasOwn(TRANSITION_CATALOG, type)) {
    throw new Error('未知转场类型，可选 ' + TRANSITION_TYPES.join(' / '));
  }
  if (type === 'none' || clipIndex === 0) return null;
  const duration = obj.duration == null ? 0.35 : Number(obj.duration);
  if (!Number.isFinite(duration) || duration < 0.1 || duration > 2.0) {
    throw new Error('转场时长须在 0.1–2.0 秒之间');
  }
  return { type, duration: round3(duration) };
}

export function normalizeClipVfx(raw) {
  if (raw == null) return null;
  if (!Array.isArray(raw)) throw new Error('vfx 须为数组');
  if (raw.length === 0) return null;
  if (raw.length > 6) throw new Error('单个片段最多叠加 6 个视觉特效');

  const allowed = new Set(['type', 'intensity', 'start', 'end', 'frequency']);
  return raw.map((item, i) => {
    const obj = typeof item === 'string' ? { type: item } : item;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      throw new Error(`第 ${i + 1} 个特效参数无效`);
    }
    for (const k of Object.keys(obj)) {
      if (!allowed.has(k)) throw new Error(`第 ${i + 1} 个特效包含未知字段 ${k}`);
    }
    const type = String(obj.type || '');
    if (!Object.hasOwn(VFX_CATALOG, type)) {
      throw new Error(`未知视觉特效 ${type}，可选 ${VFX_TYPES.join(' / ')}`);
    }
    const meta = VFX_CATALOG[type];
    const intensity = obj.intensity == null ? meta.defaultIntensity : Number(obj.intensity);
    if (!Number.isFinite(intensity) || intensity < 0.05 || intensity > 1) {
      throw new Error(`第 ${i + 1} 个特效 intensity 须在 0.05–1 之间`);
    }
    const out = { type, intensity: round3(intensity) };
    if (obj.frequency !== undefined) {
      const freq = Number(obj.frequency);
      if (!Number.isFinite(freq) || freq < 1 || freq > 40) {
        throw new Error(`第 ${i + 1} 个特效 frequency 须在 1–40 之间`);
      }
      out.frequency = round3(freq);
    }
    if (obj.start !== undefined) {
      const start = Number(obj.start);
      if (!Number.isFinite(start) || start < 0 || start > 86400) {
        throw new Error(`第 ${i + 1} 个特效 start 无效`);
      }
      out.start = round3(start);
    }
    if (obj.end !== undefined) {
      const end = Number(obj.end);
      if (!Number.isFinite(end) || end <= (out.start ?? 0) || end > 86400) {
        throw new Error(`第 ${i + 1} 个特效 end 须大于 start`);
      }
      out.end = round3(end);
    }
    return out;
  });
}

function resolveWindow(fx, clipDuration) {
  const meta = VFX_CATALOG[fx.type];
  const dur = Math.max(0.08, Number(clipDuration) || 1);
  if (fx.type === 'blur_out') {
    const winDur = Math.min(dur, meta.defaultDuration ?? 0.5);
    const s = fx.start ?? Math.max(0, round3(dur - winDur));
    const e = fx.end ?? dur;
    return { start: clamp(s, 0, dur), end: clamp(Math.max(s + 0.04, e), 0, dur) };
  }
  const s = clamp(fx.start ?? 0, 0, dur);
  const defaultEnd = meta.defaultDuration ? Math.min(dur, s + meta.defaultDuration) : dur;
  const e = clamp(fx.end ?? defaultEnd, Math.min(dur, s + 0.04), dur);
  return { start: round3(s), end: round3(e) };
}

/**
 * Compile validated clip.vfx array into a comma-separated FFmpeg filter chain.
 * Input video must already be normalized to `width x height` and PTS starting at 0.
 * Output stays at exact `width x height` and yuv420p.
 */
export function compileClipVfxChain(vfxList, { width, height, duration }) {
  if (!Array.isArray(vfxList) || !vfxList.length) return '';
  const filters = [];
  const W = Math.max(16, Math.round(Number(width) || 640));
  const H = Math.max(16, Math.round(Number(height) || 360));
  const dur = Math.max(0.08, Number(duration) || 1);

  for (const fx of vfxList) {
    const intensity = clamp(Number(fx.intensity ?? VFX_CATALOG[fx.type]?.defaultIntensity ?? 0.7), 0.05, 1);
    const { start, end } = resolveWindow(fx, dur);
    const win = Math.max(0.04, round3(end - start));
    const between = `between(t,${start},${end})`;

    switch (fx.type) {
      case 'flash_white': {
        const decay = round3(4.5 / win);
        const peak = round3(0.95 * intensity);
        filters.push(`eq=brightness='if(${between},${peak}*exp(-${decay}*(t-${start})),0)':eval=frame`);
        break;
      }
      case 'flash_black': {
        const decay = round3(4.5 / win);
        const peak = round3(0.95 * intensity);
        filters.push(`eq=brightness='if(${between},-${peak}*exp(-${decay}*(t-${start})),0)':eval=frame`);
        break;
      }
      case 'shake': {
        const ampX = Math.max(2, Math.round(W * 0.032 * intensity));
        const ampY = Math.max(2, Math.round(H * 0.032 * intensity));
        const padW = W + ampX * 2 + ((W + ampX * 2) % 2);
        const padH = H + ampY * 2 + ((H + ampY * 2) % 2);
        const freq = clamp(Number(fx.frequency ?? 18), 1, 40);
        const decay = round3(2.8 / win);
        filters.push(
          `scale=${padW}:${padH}:flags=bilinear`,
          `crop=${W}:${H}:'clip((iw-ow)/2+if(${between},${ampX}*sin(2*PI*${freq}*(t-${start}))*exp(-${decay}*(t-${start})),0),0,iw-ow)':'clip((ih-oh)/2+if(${between},${ampY}*cos(2*PI*${round3(freq * 1.23)}*(t-${start}))*exp(-${decay}*(t-${start})),0),0,ih-oh)'`
        );
        break;
      }
      case 'impact_zoom': {
        // Quick punch-in peak around 20% of window, then smooth settle back to 1.0
        // Uses constant-size zoompan (not scale eval=frame + crop) for FFmpeg 9+ compatibility.
        const extra = round3(0.28 * intensity);
        const half = round3(win * 0.22);
        const rest = Math.max(0.02, round3(win - half));
        const betweenIt = `between(it,${start},${end})`;
        const scaleExpr = `if(${betweenIt},1+${extra}*if(lt(it-${start},${half}),(it-${start})/${half},exp(-4.2*(it-${round3(start + half)})/${rest})),1)`;
        filters.push(
          `zoompan=z='max(1,${scaleExpr})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=30`
        );
        break;
      }
      case 'glitch': {
        const shift = Math.max(2, Math.round(W * 0.018 * intensity));
        const noiseStr = Math.max(4, Math.round(28 * intensity));
        const freq = clamp(Number(fx.frequency ?? 14), 1, 40);
        // Deterministic burst gating during window
        const pulse = `between(t,${start},${end})*gt(sin(2*PI*${freq}*(t-${start})),-0.15)`;
        filters.push(
          `rgbashift=rh=${shift}:bh=${-shift}:gv=${Math.max(1, Math.round(shift * 0.35))}:enable='${pulse}'`,
          `noise=alls=${noiseStr}:allf=t+u:enable='${pulse}'`
        );
        break;
      }
      case 'chromatic': {
        const shift = Math.max(2, Math.round(W * 0.015 * intensity));
        filters.push(`rgbashift=rh=${shift}:bh=${-shift}:enable='${between}'`);
        break;
      }
      case 'blur_in':
      case 'blur_out':
      case 'blur_pulse': {
        const sigma = round3(Math.max(1.5, 14 * intensity));
        filters.push(`gblur=sigma=${sigma}:enable='${between}'`);
        break;
      }
      case 'vignette_pulse': {
        const angle = round3(0.28 + 0.48 * intensity);
        filters.push(`vignette=angle=${angle}:enable='${between}'`);
        break;
      }
      case 'retro_vhs': {
        const noiseStr = Math.max(4, Math.round(18 * intensity));
        const sat = round3(Math.max(0.45, 1 - 0.32 * intensity));
        filters.push(
          `eq=saturation=${sat}:contrast=${round3(1 + 0.1 * intensity)}:enable='${between}'`,
          `colorbalance=rs=0.05:gs=0.02:bs=-0.06:rh=0.04:bh=-0.04:enable='${between}'`,
          `noise=alls=${noiseStr}:allf=t+u:enable='${between}'`,
          `vignette=angle=PI/5:enable='${between}'`
        );
        break;
      }
      case 'letterbox': {
        const barH = Math.max(4, Math.round((H * 0.14 * intensity) / 2) * 2);
        filters.push(
          `drawbox=x=0:y=0:w=${W}:h=${barH}:color=black:t=fill:enable='${between}'`,
          `drawbox=x=0:y=${H - barH}:w=${W}:h=${barH}:color=black:t=fill:enable='${between}'`
        );
        break;
      }
      case 'strobe': {
        const freq = clamp(Number(fx.frequency ?? 10), 1, 40);
        const amp = round3(0.55 * intensity);
        filters.push(`eq=brightness='if(${between},${amp}*sin(2*PI*${freq}*(t-${start})),0)':eval=frame`);
        break;
      }
      case 'bw_contrast': {
        const contrast = round3(1.15 + 0.45 * intensity);
        filters.push(
          `hue=s=0:enable='${between}'`,
          `eq=contrast=${contrast}:enable='${between}'`
        );
        break;
      }
    }
  }
  filters.push('format=yuv420p');
  return filters.join(',');
}

/**
 * Compute transition overlap seconds for each clip boundary (index 0 is always 0).
 * Clamped safely to <= 0.4 * min(prevDuration, currentDuration).
 */
export function computeTransitionOverlaps(clips, durations) {
  return clips.map((c, i) => {
    if (i === 0 || !c?.transitionIn || c.transitionIn.type === 'none') return 0;
    const prevDur = Math.max(0, Number(durations[i - 1]) || 0);
    const curDur = Math.max(0, Number(durations[i]) || 0);
    const maxSafe = Math.min(prevDur, curDur) * 0.4;
    const req = Number(c.transitionIn.duration) || 0.35;
    const actual = round3(Math.max(0, Math.min(req, maxSafe)));
    return actual >= 0.05 ? actual : 0;
  });
}

/**
 * Build FFmpeg filter_complex to join N standardized clip parts with per-boundary xfade + acrossfade.
 * Each input part-i.mp4 is assumed to have uniform width, height, fps, stereo 48kHz audio.
 */
export function buildTransitionJoinGraph(durations, transitions, { fps = 30 } = {}) {
  const n = durations.length;
  if (n < 2) return null;
  const overlaps = transitions.map((tr, i) => {
    if (i === 0 || !tr || tr.type === 'none') return 0;
    const maxSafe = Math.min(durations[i - 1], durations[i]) * 0.4;
    const d = round3(Math.max(0, Math.min(tr.duration ?? 0.35, maxSafe)));
    return d >= 0.05 ? d : 0;
  });
  if (!overlaps.some(d => d > 0)) return null;

  const tb = `1/${fps * 1000}`;
  const vGraph = [];
  const aGraph = [];
  for (let i = 0; i < n; i++) {
    vGraph.push(`[${i}:v]fps=${fps},settb=${tb},setpts=PTS-STARTPTS[vin${i}]`);
    aGraph.push(`[${i}:a]asetpts=PTS-STARTPTS[ain${i}]`);
  }

  let curV = 'vin0';
  let curA = 'ain0';
  let timelineDur = durations[0];

  for (let i = 1; i < n; i++) {
    const overlap = overlaps[i];
    const tr = transitions[i];
    const nextV = i === n - 1 ? 'vout' : `vx${i}`;
    const nextA = i === n - 1 ? 'aout' : `ax${i}`;

    if (overlap > 0 && tr?.type && tr.type !== 'none') {
      const offset = Math.max(0, round3(timelineDur - overlap));
      vGraph.push(`[${curV}][vin${i}]xfade=transition=${tr.type}:duration=${overlap.toFixed(3)}:offset=${offset.toFixed(3)},settb=${tb}[${nextV}]`);
      aGraph.push(`[${curA}][ain${i}]acrossfade=d=${overlap.toFixed(3)}:c1=tri:c2=tri[${nextA}]`);
      timelineDur = round3(timelineDur + durations[i] - overlap);
    } else {
      vGraph.push(`[${curV}][vin${i}]concat=n=2:v=1:a=0,settb=${tb}[${nextV}]`);
      aGraph.push(`[${curA}][ain${i}]concat=n=2:v=0:a=1[${nextA}]`);
      timelineDur = round3(timelineDur + durations[i]);
    }
    curV = nextV;
    curA = nextA;
  }

  return {
    filterComplex: [...vGraph, ...aGraph].join(';'),
    videoMap: '[vout]',
    audioMap: '[aout]',
    totalDuration: timelineDur,
    overlaps
  };
}
