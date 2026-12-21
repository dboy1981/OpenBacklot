// Pure-edit Web Motion operations: render deterministic standalone motion clips or transparent overlay layers.
import fs from 'node:fs';
import { LOTTIE_BUNDLE } from '../../packages/media/lottie.js';
import { resolveLottieAssets, stickerMotion } from './edit-lottie.js';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProjectError } from '../../packages/project/index.js';
import { builtinMotionPack } from '../../packages/project/asset-library.js';
import { resolveLibraryMotionTemplate } from '../../packages/project/asset-pack.js';
import { DELIVERY_PROFILES } from '../../packages/production/delivery-profiles.js';
import { preflightWebMotion, renderWebMotion, renderWebMotionFrame, WEB_MOTION_TEMPLATES, WEB_MOTION_THEMES } from '../../packages/media/web-motion.js';
import { normalizeStageSpec } from '../../packages/media/knowledge-stage.js';
import { extractMotionAudioProfile } from '../../packages/media/song-analysis.js';
import { probe, run } from '../../packages/media/tools.js';

const need = (ok, msg, code = 'INVALID') => { if (!ok) throw new ProjectError(code, msg); };
const round = n => Math.round(n * 1000) / 1000;
const MAX_INLINE_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_INLINE_BYTES = 24 * 1024 * 1024;
const MAX_INLINE_IMAGES = 8;
const ASSET_KEY_RE = /^[a-zA-Z0-9_-]{1,32}$/;

export function ratioToAspect(ratio) {
  if (ratio === '16:9') return 'landscape';
  if (ratio === '1:1') return 'square';
  return 'portrait';
}

export function inlineImageAsset(filePath, mime = 'image/png') {
  const st = fs.lstatSync(filePath, { throwIfNoEntry: false });
  need(st?.isFile() && st.size > 0 && st.size <= MAX_INLINE_IMAGE_BYTES, '动效引用图片不存在或超过 8 MiB');
  return `data:${mime};base64,${fs.readFileSync(filePath).toString('base64')}`;
}

export function normalizeAssetRefs(assetId, assets) {
  const refs = {};
  if (assetId) refs.primary = String(assetId);
  if (Array.isArray(assets)) {
    need(assets.length <= MAX_INLINE_IMAGES, `动效最多引用 ${MAX_INLINE_IMAGES} 张图片素材`);
    assets.forEach((id, i) => {
      need(typeof id === 'string' && id.trim(), `动效 assets 第 ${i + 1} 项须为有效素材编号`);
      const key = `img${i + 1}`;
      refs[key] = id.trim();
      if (i === 0 && !refs.primary) refs.primary = id.trim();
    });
  } else if (assets && typeof assets === 'object') {
    const entries = Object.entries(assets);
    need(entries.length <= MAX_INLINE_IMAGES, `动效最多引用 ${MAX_INLINE_IMAGES} 张图片素材`);
    for (const [k, v] of entries) {
      need(ASSET_KEY_RE.test(k) && k !== '__proto__', `动效素材键名无效：${k}（仅支持字母、数字、下划线与连字符）`);
      need(typeof v === 'string' && v.trim(), `动效素材 ${k} 须为有效素材编号`);
      refs[k] = v.trim();
    }
    if (!refs.primary && entries.length) refs.primary = String(entries[0][1]).trim();
  }
  const uniqueIds = new Set(Object.values(refs));
  need(uniqueIds.size <= MAX_INLINE_IMAGES, `动效最多引用 ${MAX_INLINE_IMAGES} 张不同图片素材`);
  return Object.keys(refs).length ? refs : null;
}

export function normalizeMotionOverlays(raw) {
  if (raw == null) return [];
  need(Array.isArray(raw) && raw.length <= 40, 'motionOverlays 须为数组，最多 40 层');
  return raw.map((item, i) => {
    need(item && typeof item === 'object' && !Array.isArray(item), `第 ${i + 1} 个动效层无效`);
    need(typeof item.id === 'string' && /^[a-f0-9-]{36}$/.test(item.id), `第 ${i + 1} 个动效层缺少有效 id`);
    need(Number.isFinite(item.start) && Number.isFinite(item.end) && item.start >= 0 && item.end > item.start, `第 ${i + 1} 个动效层时间无效`);
    need(typeof item.file === 'string' && /^剪辑\/动效层\/[a-f0-9-]{36}\.(?:mov|webm)$/.test(item.file), `第 ${i + 1} 个动效层路径无效`);
    let sourceRanges;
    if (item.sourceRanges != null) {
      need(Array.isArray(item.sourceRanges) && item.sourceRanges.length > 0 && item.sourceRanges.length <= 128, '动效保留区间数量无效');
      let last = 0, duration = 0;
      sourceRanges = item.sourceRanges.map(r => {
        need(Number.isFinite(r?.start) && Number.isFinite(r.end) && round(r.start) >= last &&
          round(r.end) > round(r.start) && r.end <= 86400, '动效原片区间无效');
        last = round(r.end);
        duration += last - round(r.start);
        return { start: round(r.start), end: last };
      });
      need(Math.abs(duration - (item.end - item.start)) < .002, '动效保留区间与时长不一致');
    }
    return {
      ...(sourceRanges && { sourceRanges }),
      id: item.id,
      start: round(item.start),
      end: round(item.end),
      file: item.file,
      ...(item.spec && typeof item.spec === 'object' ? { spec: item.spec } : {})
    };
  });
}

export function validateMotionSpec(spec, { homeDir = null, projectRoot = null } = {}) {
  need(spec && typeof spec === 'object' && !Array.isArray(spec), '动效参数须为对象');
  need(['safe', 'off'].includes(spec.autoFix ?? 'safe'), 'autoFix 须为 safe 或 off');
  for (const key of ['respectSafeArea', 'mobilePreview']) {
    need(spec[key] == null || typeof spec[key] === 'boolean', key + ' 须为布尔值');
  }
  need(spec.deliveryProfile == null || (typeof spec.deliveryProfile === 'string' &&
    Object.hasOwn(DELIVERY_PROFILES, spec.deliveryProfile)), '未知的 deliveryProfile');
  const rawTemplate = spec.template || (builtinMotionPack(spec.libraryPackId) ? 'pack:' + spec.libraryPackId : 'kinetic_title');
  let template = rawTemplate;
  let packTemplate = null;
  let sticker = null;
  let lottie = null;
  let resolvedHtml = spec.html;
  if (typeof rawTemplate === 'string' && rawTemplate.startsWith('pack:')) {
    // Existing HTML packs retain precedence unless a caller explicitly selects a sticker.
    need(spec.params == null || (typeof spec.params === 'object' && !Array.isArray(spec.params)), '动效 params 须为对象');
    packTemplate = spec.lottie == null ? resolveLibraryMotionTemplate(homeDir, rawTemplate, {
      params: spec.params, builtinOnly: spec.libraryPackId === rawTemplate.slice(5)
    }) : null;
    if (!packTemplate) sticker = stickerMotion(spec, { homeDir, projectRoot });
    template = 'custom_html';
    resolvedHtml = (packTemplate ?? sticker).html;
    lottie = sticker;
  } else if (template === 'custom_html' && spec.lottieAssets != null) {
    lottie = resolveLottieAssets(spec.lottieAssets, { homeDir, projectRoot });
  }
  need(WEB_MOTION_TEMPLATES.includes(template), '网页动效模板须为 ' + WEB_MOTION_TEMPLATES.join(' / ') + ' 或已安装的 pack:<id>');
  if (template === 'custom_html') {
    need(typeof resolvedHtml === 'string' && resolvedHtml.trim().length > 0 && resolvedHtml.length <= 200_000, 'custom_html 须提供 1–200000 字的 HTML 内容');
    if (spec.startSeconds != null) need(Number.isFinite(spec.startSeconds) && spec.startSeconds >= 0 && spec.startSeconds <= 86400, 'custom_html 的 startSeconds 须为 0–86400 秒');
  }
  if (packTemplate?.builtin) {
    const { id, params } = packTemplate;
    if (id === 'builtin-step-list' || id === 'builtin-danmaku') {
      const [key, max] = id === 'builtin-step-list' ? ['items', 5] : ['messages', 6];
      need(Array.isArray(params[key]) && params[key].length >= 1 && params[key].length <= max &&
        params[key].every(line => typeof line === 'string' && line.trim()), key + ' 须为 1–' + max + ' 行非空文字');
    }
    if (id === 'builtin-growth-card') {
      need([params.from, params.to].every(n => Number.isFinite(n) && Math.abs(n) <= 1e9), '指标起止值须为 ±10 亿以内的数字');
      need(Number.isInteger(params.decimals) && params.decimals >= 0 && params.decimals <= 3, '小数位须为 0–3 的整数');
    }
    if (id === 'builtin-cut-wipe') need(['left','right'].includes(params.direction), '转场方向须为 left 或 right');
  }
  const resolution = spec.resolution ?? '1080p';
  need(['720p', '1080p'].includes(resolution), '动效分辨率须为 720p 或 1080p');
  if (spec.fps != null) need(Number.isInteger(spec.fps) && spec.fps >= 12 && spec.fps <= 30, '动效帧率须为 12–30 的整数');
  const theme = spec.theme || packTemplate?.theme || 'midnight';
  need(Object.hasOwn(WEB_MOTION_THEMES, theme), '视觉主题须为 ' + Object.keys(WEB_MOTION_THEMES).join(' / '));
  const duration = Number(spec.duration ?? packTemplate?.defaultDuration ?? sticker?.defaultDuration ?? 3);
  const minDuration = packTemplate?.builtin ? 0.5 : 1;
  need(Number.isFinite(duration) && duration >= minDuration && duration <= 30, '动效时长须为 ' + minDuration + '–30 秒');
  if (lottie) need(spec.engine == null || ['auto', 'chrome'].includes(spec.engine), 'Lottie 动效需要 Chrome');
  const engine = lottie ? 'chrome' : spec.engine || 'auto';
  need(['auto', 'builtin', 'chrome'].includes(engine), 'engine 须为 auto、builtin 或 chrome');
  const assetRefs = normalizeAssetRefs(spec.assetId, spec.assets);
  const previewFrames = spec.previewFrames != null ? Math.max(1, Math.min(8, Math.round(Number(spec.previewFrames) || 5))) : undefined;
  let concurrency;
  if (spec.concurrency != null) {
    need(Number.isInteger(spec.concurrency) && spec.concurrency >= 1 && spec.concurrency <= 4, 'concurrency 须为 1–4 的整数');
    concurrency = spec.concurrency;
  }
  let motionBlur;
  if (spec.motionBlur != null && spec.motionBlur !== false) {
    if (spec.motionBlur === true) {
      motionBlur = { samples: 3, shutterAngle: 180 };
    } else {
      need(typeof spec.motionBlur === 'object' && !Array.isArray(spec.motionBlur), 'motionBlur 须为布尔值或对象');
      const samples = spec.motionBlur.samples == null ? 3 : Number(spec.motionBlur.samples);
      const shutterAngle = spec.motionBlur.shutterAngle == null ? 180 : Number(spec.motionBlur.shutterAngle);
      need(Number.isInteger(samples) && samples >= 2 && samples <= 4, 'motionBlur.samples 须为 2–4 的整数');
      need(Number.isFinite(shutterAngle) && shutterAngle >= 30 && shutterAngle <= 360, 'motionBlur.shutterAngle 须为 30–360');
      motionBlur = { samples, shutterAngle: round(shutterAngle) };
    }
  }
  let audioAssetId;
  if (spec.audioAssetId != null && spec.audioAssetId !== '') {
    need(typeof spec.audioAssetId === 'string' && spec.audioAssetId.trim().length <= 80, 'audioAssetId 须为有效素材编号');
    audioAssetId = spec.audioAssetId.trim();
  }
  let audioStart;
  if (spec.audioStart != null) {
    need(Number.isFinite(spec.audioStart) && spec.audioStart >= 0 && spec.audioStart <= 86400, 'audioStart 须为 0–86400 秒');
    audioStart = round(Number(spec.audioStart));
  }
  return {
    template,
    ...(spec.autoFix != null && { autoFix: spec.autoFix }),
    ...(spec.deliveryProfile && { deliveryProfile: spec.deliveryProfile }),
    ...(spec.respectSafeArea != null && { respectSafeArea: spec.respectSafeArea }),
    ...(packTemplate && { packTemplate: packTemplate.ref }),
    ...(packTemplate?.builtin && { libraryPackId: packTemplate.id, kind: packTemplate.kind, params: packTemplate.params }),
    ...(lottie && { lottieAssets: lottie.lottieAssets, [LOTTIE_BUNDLE]: lottie[LOTTIE_BUNDLE] }),
    ...(sticker && { lottie: sticker.lottie, fps: sticker.fps }),
    theme,
    duration: round(duration),
    engine,
    resolution,
    ...(spec.fps != null && { fps: spec.fps }),
    ...(spec.title !== undefined && { title: String(spec.title).slice(0, 160) }),
    ...(spec.subtitle !== undefined && { subtitle: String(spec.subtitle).slice(0, 300) }),
    ...(spec.badge !== undefined && { badge: String(spec.badge).slice(0, 60) }),
    ...(spec.kicker !== undefined && { kicker: String(spec.kicker).slice(0, 60) }),
    ...(spec.anchor !== undefined && { anchor: String(spec.anchor).slice(0, 30) }),
    ...(Array.isArray(spec.lines) && { lines: spec.lines.slice(0, 8) }),
    ...(Array.isArray(spec.beats) && { beats: spec.beats.filter(Number.isFinite).slice(0, 32) }),
    ...(Array.isArray(spec.metrics) && { metrics: spec.metrics.slice(0, 4) }),
    ...(spec.highlight && typeof spec.highlight === 'object' && { highlight: spec.highlight }),
    ...(spec.stage && typeof spec.stage === 'object' && !Array.isArray(spec.stage) && { stage: normalizeStageSpec(spec.stage) }),
    ...(spec.startSeconds != null && { startSeconds: Number(spec.startSeconds) }),
    ...(spec.assetId && { assetId: String(spec.assetId) }),
    ...(assetRefs && { assets: assetRefs }),
    ...(previewFrames != null && { previewFrames }),
    ...(concurrency != null && { concurrency }),
    ...(motionBlur && { motionBlur }),
    ...(audioAssetId && { audioAssetId }),
    ...(audioStart != null && { audioStart }),
    ...(spec.mode && { mode: spec.mode === 'preview' ? 'preview' : 'final' }),
    ...(template === 'custom_html' && { html: resolvedHtml })
  };
}

/**
 * Analyze timeline continuity of motionOverlays (coverage, gaps, overlaps, seam points, warnings).
 */
export function analyzeMotionOverlayContinuity(overlays, totalDuration = 0, clips = []) {
  const dur = Math.max(0, round(Number(totalDuration) || 0));
  const sorted = (overlays ?? [])
    .map((o, idx) => ({ ...o, _idx: idx, start: round(Math.max(0, o.start)), end: round(Math.max(o.start, o.end)) }))
    .sort((a, b) => a.start - b.start || a._idx - b._idx);

  const gaps = [];
  const overlaps = [];
  const warnings = [];
  const seamSet = new Set();

  const effectiveFps = o => o.spec?.fps ?? (o.spec?.mode === 'preview' ? 24 : 30);
  const clipShifted = (clips ?? []).some(c =>
    Array.isArray(c?.keyframes) && c.keyframes.some(k => Math.abs(Number(k?.y) || 0) > 0.04)
  );

  if (!sorted.length) {
    return {
      count: 0,
      duration: dur,
      coveredSeconds: 0,
      coveredRatio: 0,
      gaps: dur >= 0.04 ? [{ start: 0, end: dur, duration: dur }] : [],
      overlaps: [],
      seamPoints: [],
      warnings: []
    };
  }

  // Merge covered intervals and detect gaps
  const merged = [];
  let cursor = 0;
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const clampedEnd = dur > 0 ? Math.min(dur, cur.end) : cur.end;
    if (cur.start - cursor >= 0.04) {
      gaps.push({ start: round(cursor), end: round(cur.start), duration: round(cur.start - cursor) });
    }
    if (clampedEnd > cursor) cursor = clampedEnd;
    if (!merged.length || cur.start > merged.at(-1)[1] + 0.001) {
      merged.push([cur.start, clampedEnd]);
    } else {
      merged.at(-1)[1] = Math.max(merged.at(-1)[1], clampedEnd);
    }

    if (i > 0) {
      const prev = sorted[i - 1];
      const gap = round(cur.start - prev.end);
      if (gap < -0.005) {
        overlaps.push({
          a: prev.id,
          b: cur.id,
          start: round(cur.start),
          end: round(Math.min(prev.end, cur.end)),
          duration: round(Math.min(prev.end, cur.end) - cur.start)
        });
      }
      if (Math.abs(gap) <= 0.08) {
        seamSet.add(round(cur.start));
        const fpsA = effectiveFps(prev);
        const fpsB = effectiveFps(cur);
        if (fpsA !== fpsB && gap >= 0) {
          warnings.push({
            code: 'FPS_BOUNDARY_MISMATCH',
            at: round(cur.start),
            ids: [prev.id, cur.id],
            message: `动效层 ${prev.spec?.title || prev.id}（${fpsA}fps）与 ${cur.spec?.title || cur.id}（${fpsB}fps）在 ${round(cur.start)}s 处跨帧率衔接；合成时会自动克隆尾帧防闪黑`
          });
        }
      }
    }
  }
  if (dur > 0 && dur - cursor >= 0.04) {
    gaps.push({ start: round(cursor), end: round(dur), duration: round(dur - cursor) });
  }
  if (gaps.length && clipShifted) {
    warnings.push({
      code: 'SHIFTED_CLIP_GAP',
      gaps: gaps.slice(0, 6),
      message: `主轨画面存在纵向位移且动效层有 ${gaps.length} 处空档，空档期间可能露出顶/底部背景`
    });
  }

  if (dur > 0.1) {
    seamSet.add(round(Math.min(0.05, dur * 0.5)));
    seamSet.add(round(Math.max(0.05, dur - 0.1)));
  }
  for (const g of gaps) {
    if (g.duration >= 0.1) seamSet.add(round(g.start + g.duration / 2));
  }

  const coveredSeconds = round(merged.reduce((acc, [a, b]) => acc + Math.max(0, b - a), 0));
  const coveredRatio = dur > 0 ? round(Math.min(1, coveredSeconds / dur)) : 0;
  const seamPoints = Array.from(seamSet).filter(t => t >= 0 && (dur <= 0 || t <= dur)).sort((a, b) => a - b);

  return {
    count: sorted.length,
    duration: dur,
    coveredSeconds,
    coveredRatio,
    gaps,
    overlaps,
    seamPoints,
    warnings
  };
}

/**
 * Lightweight read-only inspection of motionOverlays without dumping huge HTML bodies.
 */
export function listMotionOverlays(s, { id, includeHtml = false, duration = 0 } = {}) {
  need(typeof includeHtml === 'boolean', 'includeHtml 须为布尔值');
  const raw = s.plan.motionOverlays ?? [];
  const sorted = raw
    .map((o, originalIndex) => ({ ...o, originalIndex }))
    .sort((a, b) => a.start - b.start || a.originalIndex - b.originalIndex);

  const summarize = (o, idx) => {
    const sp = o.spec ?? {};
    const html = typeof sp.html === 'string' ? sp.html : null;
    return {
      index: idx + 1,
      id: o.id,
      start: o.start,
      end: o.end,
      duration: round(Math.max(0, o.end - o.start)),
      file: o.file,
      ...(o.sourceRanges && { sourceRanges: o.sourceRanges }),
      template: sp.template ?? 'custom_html',
      ...(sp.title != null && { title: sp.title }),
      ...(sp.theme != null && { theme: sp.theme }),
      fps: sp.fps ?? (sp.mode === 'preview' ? 24 : 30),
      resolution: sp.resolution ?? '1080p',
      aspectRatio: sp.aspectRatio ?? 'portrait',
      ...(sp.assets && { assets: sp.assets }),
      ...(sp.libraryPackId && { libraryPackId: sp.libraryPackId, params: sp.params }),
      ...(sp.lottie && { lottie: sp.lottie }),
      ...(sp.lottieAssets && { lottieAssets: sp.lottieAssets }),
      ...(html != null && { htmlLength: html.length }),
      ...(includeHtml && html != null && { html })
    };
  };

  if (id !== undefined) {
    need(typeof id === 'string' && id.trim(), '动效层编号无效');
    const idx = sorted.findIndex(o => o.id === id.trim());
    need(idx >= 0, '未找到指定动效层', 'NOT_FOUND');
    return {
      projectId: s.projectId,
      mode: 'edit',
      revision: s.revision,
      scope: 'overlays',
      overlay: summarize(sorted[idx], idx)
    };
  }

  return {
    projectId: s.projectId,
    mode: 'edit',
    revision: s.revision,
    scope: 'overlays',
    duration: round(duration),
    total: sorted.length,
    overlays: sorted.map(summarize),
    continuity: analyzeMotionOverlayContinuity(raw, duration, s.plan.clips)
  };
}

/**
 * Plan deterministic FFmpeg overlay compositing order and seamless tail-clone padding.
 * Prevents single-frame black flashes at exact boundaries (especially across 24fps/30fps joins).
 */
export function planOverlayCompositeSteps(overlays, duration) {
  const dur = Math.max(0, round(Number(duration) || 0));
  const sorted = (overlays ?? [])
    .map((ov, idx) => ({
      ...ov,
      _idx: idx,
      start: round(Math.max(0, ov.start)),
      end: round(Math.min(dur, ov.end))
    }))
    .filter(ov => ov.end > ov.start + 0.02)
    .sort((a, b) => a.start - b.start || a._idx - b._idx);

  return sorted.map((ov, i) => {
    const hasImmediateNext = sorted.some((other, j) =>
      j > i && other.start >= ov.start && other.start <= ov.end + 0.06
    );
    const reachesTail = dur > 0 && dur - ov.end <= 0.08;
    const bridgeTail = hasImmediateNext || reachesTail;
    const padTailSec = bridgeTail ? 0.06 : 0;
    const enableEnd = bridgeTail ? round(Math.min(dur, ov.end + 0.05)) : ov.end;
    return {
      ...ov,
      padTailSec,
      enableStart: ov.start,
      enableEnd
    };
  });
}

/**
 * Composite active transparent motion overlay files onto a rendered edit video.
 */
export async function applyMotionOverlaysToVideo({
  p, input, output, overlays, width, height, duration, crf = 18, preset = 'veryfast', signal
}) {
  if (!overlays?.length) return false;
  const resolved = [];
  for (const ov of overlays) {
    const abs = path.resolve(p.root, ov.file);
    const st = fs.lstatSync(abs, { throwIfNoEntry: false });
    need(st?.isFile(), '透明动效层文件缺失：' + ov.id, 'CONFLICT');
    resolved.push({ ...ov, abs });
  }
  const active = planOverlayCompositeSteps(resolved, duration);
  if (!active.length) return false;

  const inputs = ['-i', path.resolve(input)];
  const graph = [];
  let prev = '[0:v]';
  active.forEach((ov, i) => {
    const idx = i + 1;
    inputs.push('-i', ov.abs);
    const shifted = `ov${i}`;
    const next = i === active.length - 1 ? '[vout]' : `[m${i}]`;
    const padTail = ov.padTailSec > 0 ? `,tpad=stop_mode=clone:stop_duration=${ov.padTailSec.toFixed(3)}` : '';
    const keep = ov.sourceRanges?.map(r => `gte(t,${r.start})*lt(t,${r.end})`).join('+');
    const splice = keep ? `setpts=PTS-STARTPTS,select='${keep}',setpts=N/FRAME_RATE/TB,` : '';
    graph.push(`[${idx}:v]${splice}scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black@0${padTail},setpts=PTS-STARTPTS+${ov.enableStart.toFixed(3)}/TB[${shifted}]`);
    // A low-fps sticker's last sample must hold until its exclusive end, even across a cut.
    const sticker = ov.spec?.lottie || ov.spec?.lottieAssets;
    const enabled = sticker ? `gte(t,${ov.enableStart.toFixed(3)})*lt(t,${ov.end.toFixed(3)})`
      : `between(t,${ov.enableStart.toFixed(3)},${ov.enableEnd.toFixed(3)})`;
    graph.push(`${prev}[${shifted}]overlay=0:0:enable='${enabled}':eof_action=${sticker ? 'repeat' : 'pass'}:format=auto${next}`);
    prev = next;
  });
  const part = output + '.mo.mp4';
  fs.rmSync(part, { force: true });
  try {
    await run('ffmpeg', [
      '-nostdin', '-v', 'error', '-y',
      ...inputs,
      '-filter_complex', graph.join(';'),
      '-map', '[vout]', '-map', '0:a?', '-map', '0:s?',
      '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p',
      '-c:a', 'copy', '-c:s', 'copy',
      '-movflags', '+faststart',
      part
    ], { step: 'edit_motion_overlay', signal });
    fs.renameSync(part, output);
    return true;
  } finally {
    fs.rmSync(part, { force: true });
  }
}

const OVERLAY_TIMING_ONLY_KEYS = new Set(['op', 'action', 'placement', 'id', 'start', 'end', 'duration', 'checkSheet']);

/**
 * Resolve updated overlay start/end/duration without letting stale prev.end
 * shadow an explicit duration or a start-only shift.
 */
export function resolveOverlayTiming(prev, overrides = {}) {
  const hasStart = overrides.start !== undefined;
  const hasEnd = overrides.end !== undefined;
  const hasDuration = overrides.duration !== undefined;
  const prevStart = Number(prev.start ?? 0);
  const prevEnd = Number(prev.end ?? prevStart);
  const prevSpan = round(Math.max(0, prevEnd - prevStart));
  const start = hasStart ? Number(overrides.start) : prevStart;
  let end;
  if (hasEnd) {
    end = Number(overrides.end);
  } else if (hasDuration) {
    const dur = Number(overrides.duration);
    need(Number.isFinite(dur) && dur > 0, '动效时长 duration 须为正数');
    end = round(start + dur);
  } else if (hasStart) {
    end = round(start + prevSpan);
  } else {
    end = prevEnd;
  }
  need(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start, '透明动效层须指定有效的 start 与 end');
  return { start: round(start), end: round(end), duration: round(end - start) };
}

function isOverlayTimingOnlySpec(spec) {
  return Object.keys(spec ?? {}).every(k => OVERLAY_TIMING_ONLY_KEYS.has(k));
}

function trimSourceRangesToDuration(ranges, targetDuration) {
  let remaining = round(targetDuration);
  const out = [];
  for (const r of ranges) {
    if (remaining <= 0.0005) break;
    const span = round(r.end - r.start);
    const take = round(Math.min(span, remaining));
    if (take > 0.0005) out.push({ start: r.start, end: round(r.start + take) });
    remaining = round(remaining - take);
  }
  return out;
}

function mergeMotionSource(previous, patch) {
  const next = { ...previous, ...patch };
  const priorTemplate = previous.template ?? (previous.libraryPackId && 'pack:' + previous.libraryPackId);
  if (patch.template != null && patch.template !== priorTemplate) {
    delete next.libraryPackId;
    if (!Object.hasOwn(patch, 'params')) delete next.params;
    if (!Object.hasOwn(patch, 'lottie')) delete next.lottie;
    if (!Object.hasOwn(patch, 'lottieAssets')) delete next.lottieAssets;
  } else if (previous.lottie && patch.lottie && typeof patch.lottie === 'object' && !Array.isArray(patch.lottie)) {
    next.lottie = { ...previous.lottie, ...patch.lottie };
  }
  if (previous.params && patch.params && typeof patch.params === 'object' && !Array.isArray(patch.params) &&
      (patch.template == null || patch.template === priorTemplate)) {
    next.params = { ...previous.params, ...patch.params };
  }
  return next;
}

export async function runEditMotion({ p, s, spec, folder, fileOf, ingestFile, commit, seconds, signal, homeDir = null }) {
  const action = spec.action || 'add';
  need(['add', 'update', 'remove', 'frame', 'preflight'].includes(action), 'motion.action 须为 add、update、remove、frame 或 preflight');
  const directPack = !spec.placement && typeof spec.template === 'string' && spec.template.startsWith('pack:');
  const installed = directPack && spec.lottie == null && resolveLibraryMotionTemplate(homeDir, spec.template);
  const placement = spec.placement || (directPack && (!installed || installed.builtin) ? 'overlay' : 'clip');
  need(['clip', 'overlay'].includes(placement), 'motion.placement 须为 clip 或 overlay');

  if (action === 'remove') {
    if (placement === 'overlay') {
      need(typeof spec.id === 'string' && spec.id, '删除动效层请提供 id');
      const existing = s.plan.motionOverlays ?? [];
      need(existing.some(o => o.id === spec.id), '未找到该动效层', 'NOT_FOUND');
      const next = existing.filter(o => o.id !== spec.id);
      commit({ ...s.plan, motionOverlays: next });
      return { removed: spec.id, placement: 'overlay' };
    }
    need(Number.isInteger(spec.clip) && spec.clip >= 1 && spec.clip <= s.plan.clips.length, '删除动效片段请提供有效 clip 序号');
    const clips = s.plan.clips.slice();
    const [removed] = clips.splice(spec.clip - 1, 1);
    commit({ ...s.plan, clips });
    return { removed: removed.id, clip: spec.clip, placement: 'clip' };
  }

  // When updating an existing overlay or clip, allow partial overrides merged onto the stored spec.
  let mergedSpec = spec, trimmedLayer;
  const inspectOnly = action === 'frame' || action === 'preflight';
  if (action === 'update' || (inspectOnly && (placement === 'overlay' ? spec.id != null : spec.clip != null))) {
    if (placement === 'overlay') {
      need(typeof spec.id === 'string' && spec.id, '更新动效层请提供 id');
      const prev = (s.plan.motionOverlays ?? []).find(o => o.id === spec.id);
      need(prev, '未找到待更新的动效层', 'NOT_FOUND');
      const timing = resolveOverlayTiming(prev, spec);
      // Fast path: pure timing shift or trim on an existing overlay reuses its rendered .mov
      // without spinning up headless Chrome.
      if (action === 'update' && isOverlayTimingOnlySpec(spec)) {
        const prevSpan = round(Math.max(0, prev.end - prev.start));
        const absFile = typeof prev.file === 'string' ? path.resolve(p.root, prev.file) : null;
        const fileExists = absFile && fs.lstatSync(absFile, { throwIfNoEntry: false })?.isFile();
        if (fileExists && timing.duration >= 0.1 && timing.duration <= prevSpan + 0.001) {
          let nextRanges = prev.sourceRanges;
          if (timing.duration < prevSpan - 0.001) {
            const baseRanges = prev.sourceRanges?.length
              ? prev.sourceRanges
              : [{ start: 0, end: prevSpan }];
            nextRanges = trimSourceRangesToDuration(baseRanges, timing.duration);
          }
          const entry = {
            ...(nextRanges?.length ? { sourceRanges: nextRanges } : {}),
            id: prev.id,
            start: timing.start,
            end: timing.end,
            file: prev.file,
            ...(prev.spec && typeof prev.spec === 'object' ? { spec: prev.spec } : {})
          };
          const existing = (s.plan.motionOverlays ?? []).slice();
          const idx = existing.findIndex(o => o.id === prev.id);
          existing[idx] = entry;
          commit({ ...s.plan, motionOverlays: existing });
          return {
            placement: 'overlay',
            overlay: entry,
            reusedRender: true
          };
        }
      }
      if (prev.sourceRanges) trimmedLayer = prev;
      if (prev.spec && typeof prev.spec === 'object') {
        mergedSpec = {
          ...mergeMotionSource(prev.spec, spec),
          start: timing.start,
          end: timing.end,
          duration: Math.min(30, Math.max(1, timing.duration)),
          ...(prev.spec.stage && spec.stage && typeof spec.stage === 'object' && !Array.isArray(spec.stage)
            ? { stage: { ...prev.spec.stage, ...spec.stage } }
            : {})
        };
      } else {
        mergedSpec = { ...spec, start: timing.start, end: timing.end };
      }
    } else {
      need(Number.isInteger(spec.clip) && spec.clip >= 1 && spec.clip <= s.plan.clips.length, '请提供有效的动效 clip 序号');
      const prevClip = s.plan.clips[spec.clip - 1];
      const prevAsset = s.assets.find(a => a.id === prevClip.id);
      if (inspectOnly) need(prevAsset?.motionSpec, '未找到片段对应的动效源码', 'NOT_FOUND');
      if (prevAsset?.motionSpec && typeof prevAsset.motionSpec === 'object') {
        mergedSpec = mergeMotionSource(prevAsset.motionSpec, spec);
      }
    }
  }

  // Keep one copy of a long HTML source. References always point directly to the
  // original asset in this project, even when a later segment is used as a base.
  let sourceAssetId;
  if (spec.basedOnAssetId != null) {
    const base = s.assets.find(a => a.id === spec.basedOnAssetId)?.motionSpec;
    need(base?.template === 'custom_html', 'basedOnAssetId 须为本作品的 custom_html 动效素材', 'NOT_FOUND');
    mergedSpec = { ...base, ...spec };
    sourceAssetId = base.sourceAssetId ?? spec.basedOnAssetId;
  } else if (mergedSpec !== spec) {
    sourceAssetId = mergedSpec.sourceAssetId;
  }
  if (sourceAssetId && spec.html == null && mergedSpec.template === 'custom_html') {
    const origin = s.assets.find(a => a.id === sourceAssetId)?.motionSpec;
    need(origin?.template === 'custom_html' && origin.html, '动效原始素材或源码缺失', 'NOT_FOUND');
    mergedSpec = { ...mergedSpec, html: origin.html };
  } else {
    sourceAssetId = undefined;
  }
  if (spec.assetId && spec.assets == null && mergedSpec.assets) {
    mergedSpec = { ...mergedSpec, assets: { ...mergedSpec.assets, primary: spec.assetId } };
  }

  const normalized = validateMotionSpec({
    ...mergedSpec, deliveryProfile: mergedSpec.deliveryProfile ?? p.policy?.('planDefaults')?.deliveryProfile
  }, { homeDir, projectRoot: p.root });
  if (s.plan.subtitle) normalized.captions = true;
  if (inspectOnly && placement === 'overlay') {
    if (trimmedLayer && spec.duration == null && spec.end == null) {
      normalized.duration = trimmedLayer.spec.duration;
    } else if (mergedSpec.end != null) {
      const span = mergedSpec.end - (mergedSpec.start ?? 0);
      need(Number.isFinite(span) && span > 0, '透明动效层须指定有效的 start 与 end');
      normalized.duration = round(Math.min(30, Math.max(normalized.libraryPackId ? 0.5 : 1, span)));
    }
  }
  if (normalized.template === 'knowledge_stage' && normalized.stage?.layout === 'host_compare') {
    need(normalized.assets?.primary && (normalized.assets.secondary || normalized.assets.img2 || normalized.stage.secondaryCrop),
      '人物双图需要 primary、secondary 两图，或同一图片的 secondaryCrop 裁切');
  }
  const ratio = s.plan.ratio === 'auto'
    ? (s.plan.clips.length
      ? (() => {
        const first = s.assets.find(a => a.id === s.plan.clips[0].id);
        return first && first.width === first.height ? '1:1' : first && first.width > first.height ? '16:9' : '9:16';
      })()
      : '9:16')
    : s.plan.ratio;
  const aspectRatio = mergedSpec.aspectRatio || ratioToAspect(ratio);
  need(['portrait', 'landscape', 'square', 'cinema_21_9'].includes(aspectRatio), '动效画幅无效');

  const inlineAssets = {};
  if (normalized.assets) {
    let totalBytes = 0;
    const dataById = new Map();
    for (const [key, assetId] of Object.entries(normalized.assets)) {
      if (dataById.has(assetId)) {
        inlineAssets[key] = dataById.get(assetId);
        continue;
      }
      const imgAsset = s.assets.find(a => a.id === assetId && a.kind === 'image');
      need(imgAsset, `动效引用的图片素材无效（${key}: ${assetId}）`);
      const info = fileOf(imgAsset.id);
      const st = fs.lstatSync(info.path, { throwIfNoEntry: false });
      need(st?.isFile() && st.size > 0 && st.size <= MAX_INLINE_IMAGE_BYTES, '动效引用图片不存在或超过 8 MiB');
      totalBytes += st.size;
      need(totalBytes <= MAX_TOTAL_INLINE_BYTES, '动效引用图片总大小不能超过 24 MiB');
      const uri = `data:${info.mime || 'image/png'};base64,${fs.readFileSync(info.path).toString('base64')}`;
      dataById.set(assetId, uri);
      inlineAssets[key] = uri;
    }
  }

  let audioProfile = null;
  if (normalized.audioAssetId) {
    const audioAsset = s.assets.find(a => a.id === normalized.audioAssetId && (a.kind === 'audio' || (a.kind === 'video' && a.hasAudio !== false)));
    need(audioAsset, `动效引用的音频素材无效（${normalized.audioAssetId}）`);
    const info = fileOf(audioAsset.id);
    const fpsTarget = normalized.fps ?? (normalized.mode === 'preview' ? 24 : 30);
    audioProfile = await extractMotionAudioProfile(info.path, {
      fps: fpsTarget,
      duration: normalized.duration,
      startSeconds: normalized.audioStart ?? 0,
      signal
    });
  }

  const id = randomUUID();
  if (action === 'preflight') {
    const transparent = placement === 'overlay';
    const result = await preflightWebMotion({
      spec: { ...normalized, aspectRatio, transparent, mobilePreview: spec.mobilePreview,
        ...(trimmedLayer && spec.duration == null && spec.end == null && { sourceRanges: trimmedLayer.sourceRanges }) },
      output: path.join(folder('动效联看'), 'preflight-' + id + '.png'),
      assets: inlineAssets, audio: audioProfile, signal
    });
    return { placement, preflight: true, engine: result.engine, diagnostics: result.diagnostics,
      ...(result.mobilePreview && { mobilePreview: result.mobilePreview }) };
  }
  if (action === 'frame') {
    const at = spec.at ?? 0;
    need(Number.isFinite(at) && at >= 0 && at <= 86400, '取帧时间 at 须为 0–86400 秒');
    let sourceAt = at;
    if (trimmedLayer) {
      let remaining = at;
      need(at < round(trimmedLayer.end - trimmedLayer.start), '取帧时间超出裁切后的动效时长');
      for (const r of trimmedLayer.sourceRanges) {
        const span = round(r.end - r.start);
        if (remaining < span) { sourceAt = round(r.start + remaining); break; }
        remaining = round(remaining - span);
      }
    }
    const transparent = placement === 'overlay';
    const output = path.join(folder('动效静帧'), id + '.png');
    const rendered = await renderWebMotionFrame({
      spec: { ...normalized, aspectRatio, transparent, engine: transparent && normalized.engine === 'builtin' ? 'chrome' : normalized.engine },
      output, assets: inlineAssets, audio: audioProfile, at: sourceAt, signal
    });
    const time = (normalized.template === 'custom_html' ? normalized.startSeconds ?? 0 : 0) + sourceAt;
    return {
      placement, engine: rendered.engine,
      frame: { path: output, at, time, width: rendered.width, height: rendered.height, transparent },
      ...(rendered.diagnostics && { diagnostics: rendered.diagnostics }),
      ...(rendered.blockedRequests?.length && { blockedRequests: rendered.blockedRequests })
    };
  }
  const stored = { ...normalized, aspectRatio };
  delete stored[LOTTIE_BUNDLE];
  if (normalized.lottie || normalized.libraryPackId) {
    stored.template = normalized.packTemplate ?? mergedSpec.template;
    delete stored.html;
    delete stored.lottieAssets;
  }
  if (sourceAssetId) {
    delete stored.html;
    stored.sourceAssetId = sourceAssetId;
  }
  const wantSheet = mergedSpec.checkSheet ?? (normalized.template === 'custom_html' || normalized.mode === 'preview');
  const previewSheet = wantSheet ? path.join(folder('动效联看'), `wm-${id}.png`) : null;

  if (placement === 'overlay') {
    const start = Number(mergedSpec.start ?? 0);
    const end = Number(mergedSpec.end ?? (start + normalized.duration));
    need(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start, '透明动效层须指定有效的 start 与 end');
    // Re-render style or copy changes on the original clock. Only an explicit
    // change of the layer's span replaces the retained-frame selection.
    const keepRanges = trimmedLayer && round(end-start) === round(trimmedLayer.end-trimmedLayer.start);
    const dur = keepRanges ? trimmedLayer.spec.duration : round(Math.min(30, Math.max(normalized.libraryPackId ? 0.5 : 1, end - start)));
    const layerDir = folder('动效层');
    const outFile = path.join(layerDir, id + '.mov');
    const rendered = await renderWebMotion({
      spec: { ...normalized, duration: dur, aspectRatio, transparent: true, engine: normalized.engine === 'builtin' ? 'chrome' : normalized.engine },
      output: outFile,
      assets: inlineAssets,
      audio: audioProfile,
      previewSheet,
      signal
    });
    if (rendered.diagnostics?.appliedFixes) stored.autoFixSnapshot = rendered.diagnostics.appliedFixes;
    const rel = path.relative(p.root, outFile).replace(/\\/g, '/');
    const entry = {
      id,
      start: round(start),
      end: keepRanges ? round(end) : round(start + dur),
      ...(keepRanges && { sourceRanges: trimmedLayer.sourceRanges }),
      file: rel,
      spec: { ...stored, duration: dur, transparent: true }
    };
    const existing = (s.plan.motionOverlays ?? []).slice();
    if (action === 'update') {
      need(typeof spec.id === 'string' && spec.id, '更新动效层请提供 id');
      const idx = existing.findIndex(o => o.id === spec.id);
      need(idx >= 0, '未找到待更新的动效层', 'NOT_FOUND');
      entry.id = existing[idx].id;
      existing[idx] = entry;
    } else {
      existing.push(entry);
    }
    commit({ ...s.plan, motionOverlays: existing });
    return {
      placement: 'overlay',
      overlay: entry,
      width: rendered.width, height: rendered.height, fps: rendered.fps,
      engine: rendered.engine,
      ...(rendered.checkSheet && { checkSheet: rendered.checkSheet, checkSheetFrames: rendered.checkSheetFrames }),
      ...(rendered.diagnostics && { diagnostics: rendered.diagnostics }),
      ...(rendered.blockedRequests?.length && { blockedRequests: rendered.blockedRequests })
    };
  }

  // placement === 'clip': render standalone MP4 and ingest into edit project's assets & timeline
  const tmpDir = fs.mkdtempSync(path.join(folder(), 'wm-clip-'));
  try {
    const outFile = path.join(tmpDir, `${normalized.template}-${id.slice(0, 8)}.mp4`);
    const rendered = await renderWebMotion({
      spec: { ...normalized, aspectRatio, transparent: false },
      output: outFile,
      assets: inlineAssets,
      audio: audioProfile,
      previewSheet,
      signal
    });
    const info = await probe(outFile, { signal });
    need(info.video && info.duration > 0, '代码动效视频校验失败');
    const asset = await ingestFile(outFile, `${normalized.template}-${id.slice(0, 6)}.mp4`);
    // Ingest deduplicates by video bytes. Do not overwrite a shared source
    // when the next segment happens to render exactly the same pixels.
    if (rendered.diagnostics?.appliedFixes) stored.autoFixSnapshot = rendered.diagnostics.appliedFixes;
    asset.motionSpec ??= { ...stored, engine: rendered.engine };
    const clips = s.plan.clips.slice();
    const newClip = { id: asset.id, start: 0, end: round(asset.duration), speed: 1, volume: 1 };
    if (action === 'update') {
      need(Number.isInteger(spec.clip) && spec.clip >= 1 && spec.clip <= clips.length, '更新动效片段请提供有效 clip 序号');
      clips[spec.clip - 1] = newClip;
    } else {
      const pos = spec.to == null ? clips.length : Math.max(0, Math.min(clips.length, Number(spec.to) - 1));
      clips.splice(pos, 0, newClip);
    }
    commit({ ...s.plan, clips });
    return {
      placement: 'clip',
      assetId: asset.id,
      duration: asset.duration,
      width: rendered.width, height: rendered.height, fps: rendered.fps,
      totalDuration: seconds(s.plan),
      engine: rendered.engine,
      ...(rendered.checkSheet && { checkSheet: rendered.checkSheet, checkSheetFrames: rendered.checkSheetFrames }),
      ...(rendered.diagnostics && { diagnostics: rendered.diagnostics }),
      ...(rendered.blockedRequests?.length && { blockedRequests: rendered.blockedRequests })
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// Plan edit points on one global clock. All segments are staged before the
// caller commits the single revision, so a cancelled run never inserts a prefix.
export function sequenceDurations(spec) {
  need(spec.template === 'custom_html' && typeof spec.html === 'string' && (spec.placement ?? 'clip') === 'clip',
    '连续动效须提供 custom_html 源码，输出为独立片段');
  const {duration, cuts = []} = spec;
  need(Number.isFinite(duration) && duration >= 1 && duration <= 600 && Array.isArray(cuts) && cuts.length < 100,
    '连续动效时长须为 1–600 秒，最多 99 个切点');
  const points = [0, ...cuts, duration];
  const fps = spec.fps ?? (spec.mode === 'preview' ? 24 : 30);
  need(Number.isInteger(fps) && fps >= 12 && fps <= 30, '动效帧率须为 12–30');
  const result = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1], b = points[i];
    need(Number.isFinite(b) && b-a >= 1, '动效切点须按秒递增，每段至少 1 秒');
    const start = Math.round(a*fps), frames = Math.round(b*fps)-start;
    const count = Math.ceil(frames/(30*fps));
    for (let j=0; j<count; j++) {
      const from = Math.round(j*frames/count), to = Math.round((j+1)*frames/count);
      result.push({startSeconds: round((start+from)/fps), duration:round((to-from)/fps)});
    }
  }
  return result;
}

/**
 * Validate and expand a batch_update request for motionOverlays before spawning a background job.
 * Supports either explicit `items: [{ id, ...overrides }]`, or shared `ids?` + `patch?` + `replacements?`.
 */
export function planMotionBatchUpdate(s, spec, { homeDir = null, projectRoot = null } = {}) {
  const existing = s.plan.motionOverlays ?? [];
  need(existing.length > 0, '当前时间线没有可更新的透明动效层');
  need((spec.placement ?? 'overlay') === 'overlay', 'batch_update 目前仅支持 placement="overlay" 的透明动效层');

  const byId = new Map(existing.map(o => [o.id, o]));
  const rawReplacements = spec.replacements;
  let replacements = [];
  if (rawReplacements !== undefined) {
    need(Array.isArray(rawReplacements) && rawReplacements.length >= 1 && rawReplacements.length <= 40,
      'replacements 须为 1–40 条文本替换规则');
    replacements = rawReplacements.map((r, i) => {
      need(r && typeof r === 'object' && !Array.isArray(r), `第 ${i + 1} 条替换规则无效`);
      need(typeof r.find === 'string' && r.find.length > 0 && r.find.length <= 2000, `第 ${i + 1} 条替换规则 find 须为 1–2000 字非空字符串`);
      need(typeof r.replace === 'string' && r.replace.length <= 10000, `第 ${i + 1} 条替换规则 replace 须为字符串`);
      return { find: r.find, replace: r.replace, all: r.all !== false };
    });
  }

  const sharedPatch = spec.patch;
  if (sharedPatch !== undefined) {
    need(sharedPatch && typeof sharedPatch === 'object' && !Array.isArray(sharedPatch), 'patch 须为对象');
  }

  const applyHtmlReplacements = (html) => {
    if (!replacements.length || typeof html !== 'string') return { html, matched: 0 };
    let next = html;
    let matched = 0;
    for (const r of replacements) {
      if (next.includes(r.find)) {
        matched++;
        next = r.all ? next.split(r.find).join(r.replace) : next.replace(r.find, r.replace);
      }
    }
    return { html: next, matched };
  };

  let targets = [];
  if (spec.items !== undefined) {
    need(Array.isArray(spec.items) && spec.items.length >= 1 && spec.items.length <= 24,
      'batch_update 的 items 须提供 1–24 项');
    const seen = new Set();
    targets = spec.items.map((item, i) => {
      need(item && typeof item === 'object' && !Array.isArray(item), `第 ${i + 1} 项动效更新参数无效`);
      need(typeof item.id === 'string' && item.id.trim(), `第 ${i + 1} 项缺少动效层 id`);
      const id = item.id.trim();
      need(!seen.has(id), `batch_update 中存在重复动效层 id：${id}`);
      seen.add(id);
      const prev = byId.get(id);
      need(prev, `未找到待更新的动效层：${id}`, 'NOT_FOUND');
      return { prev, overrides: { ...(sharedPatch || {}), ...item, id } };
    });
  } else {
    need(sharedPatch || replacements.length, 'batch_update 请提供 items，或提供 patch / replacements');
    let idList;
    if (spec.ids !== undefined) {
      need(Array.isArray(spec.ids) && spec.ids.length >= 1 && spec.ids.length <= 24, 'ids 须为 1–24 个动效层编号');
      const seen = new Set();
      idList = spec.ids.map(raw => {
        need(typeof raw === 'string' && raw.trim(), 'ids 中存在无效编号');
        const id = raw.trim();
        need(!seen.has(id), `ids 中存在重复编号：${id}`);
        seen.add(id);
        need(byId.has(id), `未找到待更新的动效层：${id}`, 'NOT_FOUND');
        return id;
      });
    } else {
      idList = existing
        .map((o, idx) => ({ o, idx }))
        .sort((a, b) => a.o.start - b.o.start || a.idx - b.idx)
        .map(x => x.o.id);
    }
    targets = idList.map(id => ({ prev: byId.get(id), overrides: { ...(sharedPatch || {}), id } }));
  }

  let totalMatchedReplacements = 0;
  const tasks = targets.map(({ prev, overrides }) => {
    const timing = resolveOverlayTiming(prev, overrides);
    const merged = {
      ...mergeMotionSource(prev.spec ?? {}, overrides),
      start: timing.start,
      end: timing.end,
      duration: Math.min(30, Math.max(1, timing.duration)),
      action: 'update',
      placement: 'overlay',
      id: prev.id,
      checkSheet: overrides.checkSheet ?? spec.checkSheet ?? false
    };
    let htmlMatched = 0;
    if (replacements.length && merged.template === 'custom_html' && typeof merged.html === 'string') {
      const { html, matched } = applyHtmlReplacements(merged.html);
      merged.html = html;
      htmlMatched = matched;
      totalMatchedReplacements += matched;
    }
    const normalized = validateMotionSpec(merged, { homeDir, projectRoot });
    const timingOnly = htmlMatched === 0 && isOverlayTimingOnlySpec(overrides);
    return {
      id: prev.id,
      title: normalized.title || prev.spec?.title || prev.id,
      spec: timingOnly
        ? {
            action: 'update',
            placement: 'overlay',
            id: prev.id,
            start: timing.start,
            end: timing.end,
            checkSheet: merged.checkSheet
          }
        : merged
    };
  });

  if (replacements.length && !spec.allowNoMatch) {
    need(totalMatchedReplacements > 0, 'replacements 未在任何目标动效层的 HTML 中命中匹配文本');
  }
  return tasks;
}
