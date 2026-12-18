// Multi-layer video/image compositor engine (PiP, shape masks, blend modes, keyframes, layer audio mix).
// Deterministic local FFmpeg filter_complex compiler with strict parameter whitelisting.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { run } from './tools.js';
import {
  normalizeKeyframes,
  resolveKeyframes,
  sampleChannelCurve,
  buildPiecewiseExpr
} from './keyframes.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round3 = v => Math.round(v * 1000) / 1000;
const round5 = v => Math.round(v * 1e5) / 1e5;

export const BLEND_MODES = Object.freeze({
  normal: { label: '正常叠加' },
  screen: { label: '滤色（去黑提亮）' },
  multiply: { label: '正片叠底（压暗）' },
  overlay: { label: '叠加（强对比）' },
  lighten: { label: '变亮' },
  darken: { label: '变暗' },
  addition: { label: '线性减淡（发光）' }
});

export const BLEND_MODE_NAMES = Object.freeze(Object.keys(BLEND_MODES));

export const MASK_SHAPES = Object.freeze({
  none: { label: '无蒙版' },
  rect: { label: '矩形裁切' },
  circle: { label: '圆形蒙版' },
  ellipse: { label: '椭圆蒙版' },
  split_left: { label: '左半屏分屏' },
  split_right: { label: '右半屏分屏' },
  split_top: { label: '上半屏分屏' },
  split_bottom: { label: '下半屏分屏' }
});

export const MASK_SHAPE_NAMES = Object.freeze(Object.keys(MASK_SHAPES));

export function normalizeLayerMask(raw) {
  if (raw == null) return null;
  if (typeof raw === 'string') {
    if (raw === 'none' || raw === '') return null;
    if (!Object.hasOwn(MASK_SHAPES, raw)) throw new Error('未知蒙版形状，可选 ' + MASK_SHAPE_NAMES.join(' / '));
    return { shape: raw, x: 0.5, y: 0.5, w: 0.9, h: 0.9, feather: 0.03, invert: false };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('mask 须为对象');
  const allowed = new Set(['shape', 'x', 'y', 'w', 'h', 'feather', 'invert']);
  for (const k of Object.keys(raw)) {
    if (!allowed.has(k)) throw new Error(`蒙版包含未知字段 ${k}`);
  }
  const shape = String(raw.shape || 'none');
  if (!Object.hasOwn(MASK_SHAPES, shape)) throw new Error('未知蒙版形状，可选 ' + MASK_SHAPE_NAMES.join(' / '));
  if (shape === 'none') return null;
  const x = raw.x == null ? 0.5 : Number(raw.x);
  const y = raw.y == null ? 0.5 : Number(raw.y);
  const w = raw.w == null ? 0.9 : Number(raw.w);
  const h = raw.h == null ? 0.9 : Number(raw.h);
  const feather = raw.feather == null ? 0.03 : Number(raw.feather);
  const invert = Boolean(raw.invert);
  if (![x, y].every(v => Number.isFinite(v) && v >= 0 && v <= 1)) throw new Error('蒙版中心 x/y 须在 0–1 之间');
  if (![w, h].every(v => Number.isFinite(v) && v >= 0.05 && v <= 1)) throw new Error('蒙版尺寸 w/h 须在 0.05–1 之间');
  if (!Number.isFinite(feather) || feather < 0 || feather > 0.3) throw new Error('蒙版羽化 feather 须在 0–0.3 之间');
  return {
    shape,
    x: round3(x),
    y: round3(y),
    w: round3(w),
    h: round3(h),
    feather: round3(feather),
    ...(invert && { invert: true })
  };
}

export function normalizeLayers(raw, assets = []) {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.length > 24) throw new Error('layers 须为数组，最多 24 层');
  const allowed = new Set([
    'id', 'assetId', 'start', 'end', 'sourceStart', 'speed', 'volume',
    'zIndex', 'x', 'y', 'scale', 'rotate', 'opacity', 'blend', 'mask', 'keyframes'
  ]);

  return raw.map((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`第 ${i + 1} 个叠加层无效`);
    }
    for (const k of Object.keys(item)) {
      if (!allowed.has(k)) throw new Error(`第 ${i + 1} 个叠加层包含未知字段 ${k}`);
    }
    const id = typeof item.id === 'string' && /^[a-f0-9-]{36}$/.test(item.id) ? item.id : randomUUID();
    const asset = assets.find(a => a.id === item.assetId && ['video', 'image'].includes(a.kind));
    if (!asset) throw new Error(`第 ${i + 1} 个叠加层找不到有效的视频或图片素材`);

    const start = Number(item.start ?? 0);
    const defaultEnd = start + (asset.kind === 'image' ? 3 : Math.min(asset.duration || 3, 5));
    const end = Number(item.end ?? defaultEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start + 0.04 || end > 86400) {
      throw new Error(`第 ${i + 1} 个叠加层时间区间无效`);
    }
    const sourceStart = Number(item.sourceStart ?? 0);
    if (!Number.isFinite(sourceStart) || sourceStart < 0 || (asset.kind === 'video' && sourceStart >= asset.duration)) {
      throw new Error(`第 ${i + 1} 个叠加层 sourceStart 超出素材时长`);
    }
    const speed = Number(item.speed ?? 1);
    if (!Number.isFinite(speed) || speed < 0.25 || speed > 4) {
      throw new Error(`第 ${i + 1} 个叠加层 speed 须在 0.25–4 之间`);
    }
    const volume = Number(item.volume ?? 0);
    if (!Number.isFinite(volume) || volume < 0 || volume > 2) {
      throw new Error(`第 ${i + 1} 个叠加层 volume 须在 0–2 之间`);
    }
    const zIndex = item.zIndex == null ? i + 1 : Math.round(Number(item.zIndex));
    if (!Number.isFinite(zIndex) || zIndex < 0 || zIndex > 99) {
      throw new Error(`第 ${i + 1} 个叠加层 zIndex 须在 0–99 之间`);
    }
    const x = Number(item.x ?? 0.5);
    const y = Number(item.y ?? 0.5);
    const scale = Number(item.scale ?? 0.45);
    const rotate = Number(item.rotate ?? 0);
    const opacity = Number(item.opacity ?? 1);
    if (!Number.isFinite(x) || x < -0.5 || x > 1.5 || !Number.isFinite(y) || y < -0.5 || y > 1.5) {
      throw new Error(`第 ${i + 1} 个叠加层位置 x/y 须在 -0.5–1.5 之间`);
    }
    if (!Number.isFinite(scale) || scale < 0.05 || scale > 3) {
      throw new Error(`第 ${i + 1} 个叠加层缩放 scale 须在 0.05–3 之间`);
    }
    if (!Number.isFinite(rotate) || rotate < -180 || rotate > 180) {
      throw new Error(`第 ${i + 1} 个叠加层旋转 rotate 须在 -180–180 之间`);
    }
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
      throw new Error(`第 ${i + 1} 个叠加层透明度 opacity 须在 0–1 之间`);
    }
    const blend = String(item.blend ?? 'normal');
    if (!Object.hasOwn(BLEND_MODES, blend)) {
      throw new Error(`第 ${i + 1} 个叠加层混合模式无效，可选 ${BLEND_MODE_NAMES.join(' / ')}`);
    }
    const mask = normalizeLayerMask(item.mask);
    const keyframes = normalizeKeyframes(item.keyframes);

    return {
      id,
      assetId: asset.id,
      start: round3(start),
      end: round3(end),
      ...(sourceStart > 0 && { sourceStart: round3(sourceStart) }),
      ...(speed !== 1 && { speed: round3(speed) }),
      ...(volume > 0 && { volume: round3(volume) }),
      zIndex,
      x: round3(x),
      y: round3(y),
      scale: round3(scale),
      ...(rotate !== 0 && { rotate: round3(rotate) }),
      opacity: round3(opacity),
      ...(blend !== 'normal' && { blend }),
      ...(mask && { mask }),
      ...(keyframes && { keyframes })
    };
  });
}

/**
 * Compile a validated shape mask into a safe FFmpeg geq alpha expression on an rgba stream.
 */
export function buildMaskAlphaFilter(mask) {
  if (!mask || !mask.shape || mask.shape === 'none') return '';
  const cx = round5(mask.x ?? 0.5);
  const cy = round5(mask.y ?? 0.5);
  const rx = round5(Math.max(0.025, (mask.w ?? 0.9) / 2));
  const ry = round5(Math.max(0.025, (mask.h ?? 0.9) / 2));
  const f = round5(Math.max(0.002, mask.feather ?? 0.03));

  let insideExpr;
  switch (mask.shape) {
    case 'circle': {
      // Normalized distance in min(W,H) coordinates so circles stay truly circular regardless of aspect ratio
      const r = round5(Math.min(rx, ry));
      insideExpr = `clip((${r}-hypot((X-W*${cx})/min(W,H),(Y-H*${cy})/min(W,H)))/${f},0,1)`;
      break;
    }
    case 'ellipse': {
      insideExpr = `clip((1-hypot((X-W*${cx})/(W*${rx}),(Y-H*${cy})/(H*${ry})))/${round5(f * 2)},0,1)`;
      break;
    }
    case 'rect': {
      const dx = `abs(X-W*${cx})/(W*${rx})`;
      const dy = `abs(Y-H*${cy})/(H*${ry})`;
      insideExpr = `clip((1-max(${dx},${dy}))/${round5(f * 2)},0,1)`;
      break;
    }
    case 'split_left':
      insideExpr = `clip((W*${cx}-X)/(W*${f}),0,1)`;
      break;
    case 'split_right':
      insideExpr = `clip((X-W*${cx})/(W*${f}),0,1)`;
      break;
    case 'split_top':
      insideExpr = `clip((H*${cy}-Y)/(H*${f}),0,1)`;
      break;
    case 'split_bottom':
      insideExpr = `clip((Y-H*${cy})/(H*${f}),0,1)`;
      break;
    default:
      return '';
  }

  const finalFactor = mask.invert ? `(1-(${insideExpr}))` : insideExpr;
  return `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${finalFactor})'`;
}

function chainedAtempo(speed) {
  const chain = [];
  let s = clamp(Number(speed) || 1, 0.25, 4.0);
  while (s > 2.0) { chain.push('atempo=2.0'); s /= 2.0; }
  while (s < 0.5) { chain.push('atempo=0.5'); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-4) chain.push(`atempo=${s.toFixed(6)}`);
  return chain;
}

/**
 * Composite multi-layer video/image overlays (with masks, blend modes, keyframes, optional audio)
 * onto an existing base MP4 file.
 */
export async function applyCompositeLayersToVideo({
  input,
  output,
  layers,
  assetOf,
  fileOf,
  width,
  height,
  fps = 30,
  duration,
  crf = 18,
  preset = 'veryfast',
  signal
}) {
  if (!Array.isArray(layers) || !layers.length) return false;
  const active = layers
    .map(l => ({
      ...l,
      start: round3(Math.max(0, l.start)),
      end: round3(Math.min(duration, l.end))
    }))
    .filter(l => l.end > l.start + 0.04)
    .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));

  if (!active.length) return false;

  const inputs = ['-i', path.resolve(input)];
  const graph = [];
  const audioTracks = [];
  let prevV = '[0:v]';

  active.forEach((layer, idx) => {
    const asset = assetOf(layer.assetId);
    const srcPath = fileOf(layer.assetId);
    const inIdx = idx + 1;
    const layerDur = round3(layer.end - layer.start);
    const speed = layer.speed ?? 1;
    const srcStart = layer.sourceStart ?? 0;

    if (asset.kind === 'image') {
      inputs.push('-loop', '1', '-framerate', String(fps), '-t', String(layerDur), '-i', srcPath);
    } else {
      const srcNeed = round3(layerDur * speed);
      inputs.push('-ss', String(srcStart), '-t', String(srcNeed), '-i', srcPath);
    }

    const baseScale = layer.scale ?? 0.45;
    const targetW = Math.max(8, Math.round((width * baseScale) / 2) * 2);
    const targetH = Math.max(8, Math.round((height * baseScale) / 2) * 2);

    const kf = layer.keyframes?.length >= 2
      ? resolveKeyframes(layer.keyframes, null, { x: 0, y: 0, scale: 1, rotate: layer.rotate ?? 0, opacity: layer.opacity ?? 1 })
      : null;

    const chain = [];
    if (asset.kind === 'video') {
      chain.push(`setpts=(PTS-STARTPTS)/${speed}`);
    } else {
      chain.push('setpts=PTS-STARTPTS');
    }
    chain.push(`fps=${fps}`);
    chain.push(`scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`);
    chain.push('format=rgba');

    // Optional shape mask
    const maskFilter = buildMaskAlphaFilter(layer.mask);
    if (maskFilter) chain.push(maskFilter);

    // Optional keyframed scale / rotation / opacity
    if (kf) {
      const sPts = sampleChannelCurve(kf, 'scale', layerDur, 1);
      if (sPts.some(p => Math.abs(p[1] - 1) > 1e-4)) {
        const sExpr = buildPiecewiseExpr(sPts, 't');
        chain.push(`scale=w='max(4,trunc(iw*(${sExpr})/2)*2)':h='max(4,trunc(ih*(${sExpr})/2)*2)':eval=frame`);
      }
      const rPts = sampleChannelCurve(kf, 'rotate', layerDur, layer.rotate ?? 0);
      if (rPts.some(p => Math.abs(p[1]) > 1e-3)) {
        const rExpr = buildPiecewiseExpr(rPts, 't');
        chain.push(`rotate='(${rExpr})*PI/180':fillcolor=black@0:ow=rotw(0):oh=roth(0)`);
      }
      const oPts = sampleChannelCurve(kf, 'opacity', layerDur, layer.opacity ?? 1);
      const oMin = Math.min(...oPts.map(p => p[1]));
      const oMax = Math.max(...oPts.map(p => p[1]));
      if (oMax - oMin > 1e-4) {
        const oExpr = buildPiecewiseExpr(oPts, 'T');
        chain.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*clip(${oExpr},0,1)'`);
      } else if (oMin < 0.999) {
        chain.push(`colorchannelmixer=aa=${clamp(oMin, 0, 1).toFixed(4)}`);
      }
    } else {
      if (layer.rotate && Math.abs(layer.rotate) > 1e-3) {
        chain.push(`rotate='${round5(layer.rotate)}*PI/180':fillcolor=black@0:ow=rotw(0):oh=roth(0)`);
      }
      const op = clamp(layer.opacity ?? 1, 0, 1);
      if (op < 0.999 && (!layer.blend || layer.blend === 'normal')) {
        chain.push(`colorchannelmixer=aa=${op.toFixed(4)}`);
      }
    }

    // Shift layer clock to timeline start
    chain.push(`setpts=PTS+${layer.start.toFixed(3)}/TB`);

    // Overlay position expression (center anchored at x*W, y*H + optional keyframe dx/dy)
    let xExpr = `W*${round5(layer.x ?? 0.5)}-w/2`;
    let yExpr = `H*${round5(layer.y ?? 0.5)}-h/2`;
    if (kf) {
      const xPts = sampleChannelCurve(kf, 'x', layerDur, 0, layer.start);
      const yPts = sampleChannelCurve(kf, 'y', layerDur, 0, layer.start);
      if (xPts.some(p => Math.abs(p[1]) > 1e-4)) xExpr += `+W*(${buildPiecewiseExpr(xPts, 't')})`;
      if (yPts.some(p => Math.abs(p[1]) > 1e-4)) yExpr += `+H*(${buildPiecewiseExpr(yPts, 't')})`;
    }

    const fgTag = `ly${idx}`;
    const nextV = idx === active.length - 1 ? '[vout]' : `[comp${idx}]`;
    const enable = `between(t,${layer.start.toFixed(3)},${layer.end.toFixed(3)})`;

    if (!layer.blend || layer.blend === 'normal') {
      graph.push(`[${inIdx}:v]${chain.join(',')}[${fgTag}]`);
      graph.push(`${prevV}[${fgTag}]overlay=x='${xExpr}':y='${yExpr}':enable='${enable}':eof_action=pass:format=auto${nextV}`);
    } else {
      // Non-normal blend mode: place layer onto a full-frame black canvas, then blend with base in RGB/gbrp space
      const canvasTag = `lcan${idx}`;
      const placedTag = `lplc${idx}`;
      const baseRgb = `lbrgb${idx}`;
      const fgRgb = `lfrgb${idx}`;
      const blended = `lblnd${idx}`;
      const op = clamp(layer.opacity ?? 1, 0, 1).toFixed(4);
      graph.push(`[${inIdx}:v]${chain.join(',')}[${fgTag}]`);
      graph.push(`color=c=black:s=${width}x${height}:r=${fps}:d=${round3(duration + 0.1)}[${canvasTag}]`);
      graph.push(`[${canvasTag}][${fgTag}]overlay=x='${xExpr}':y='${yExpr}':enable='${enable}':eof_action=pass:format=auto[${placedTag}]`);
      graph.push(`${prevV}format=gbrp[${baseRgb}]`);
      graph.push(`[${placedTag}]format=gbrp[${fgRgb}]`);
      graph.push(`[${baseRgb}][${fgRgb}]blend=all_mode=${layer.blend}:all_opacity=${op}:enable='${enable}',format=yuv420p[${blended}]`);
      graph.push(`[${blended}]null${nextV}`);
    }
    prevV = nextV;

    // Optional layer audio mixing
    if (asset.kind === 'video' && asset.hasAudio && (layer.volume ?? 0) > 0) {
      const aTag = `la${idx}`;
      const delayMs = Math.max(0, Math.round(layer.start * 1000));
      const aChain = [
        'asetpts=PTS-STARTPTS',
        ...chainedAtempo(speed),
        `atrim=duration=${layerDur}`,
        `volume=${round3(layer.volume)}`,
        ...(delayMs > 0 ? [`adelay=${delayMs}|${delayMs}`] : [])
      ];
      graph.push(`[${inIdx}:a]${aChain.join(',')}[${aTag}]`);
      audioTracks.push(`[${aTag}]`);
    }
  });

  const maps = ['-map', '[vout]'];
  if (audioTracks.length) {
    graph.push(`[0:a]${audioTracks.join('')}amix=inputs=${audioTracks.length + 1}:duration=first:dropout_transition=0:normalize=0[aout]`);
    maps.push('-map', '[aout]', '-c:a', 'aac', '-ac', '2', '-ar', '48000', '-b:a', '160k');
  } else {
    maps.push('-map', '0:a?', '-c:a', 'copy');
  }
  maps.push('-map', '0:s?', '-c:s', 'copy');

  const part = output + '.comp.mp4';
  fs.rmSync(part, { force: true });
  try {
    await run('ffmpeg', [
      '-nostdin', '-v', 'error', '-y',
      ...inputs,
      '-filter_complex', graph.join(';'),
      ...maps,
      '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      part
    ], { step: 'composite_layers', signal });
    fs.renameSync(part, output);
    return true;
  } finally {
    fs.rmSync(part, { force: true });
  }
}
