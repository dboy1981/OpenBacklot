// VibeVideoAgent 式确定性音画感知数据包构建器与代码级防幻觉护栏（零网络依赖、零独立 HTTP 端点）
// 职责：
// 1. 本机 FFmpeg 切出轻量 CFR 音画同轨微切片 clip.mp4（≤256 帧、长边 ≤1280px、1–8 MB）或纯听觉音频微切片；
// 2. 支持 Crop-Before-Scale 原清微距放大、1fps → 8fps 由粗到细异常时间窗定位、以及返修前后 Dual-Clock 双片数据包组装；
// 3. 对仅支持图文的大模型提供优雅模态拆解（8fps 局部连拍帧 + 响度/静音包络 + 台词转写）；
// 4. 统一维护「切片时钟 / 原片时钟 / 成片时间轴」三时钟映射、两级 SHA-256 缓存键、三维审片预算与代码级后验模态/同哈希护栏。
import { createHash, randomUUID } from 'node:crypto';
import { shotObservation } from './visual-observation.js';
import fs from 'node:fs';
import path from 'node:path';
import { frameAt, locate, probe, reviewStill, reviewStillEdge, run } from './tools.js';
import { buildFramesContactSheet } from './post-repair.js';

const sha256Hex = bufOrStr => createHash('sha256').update(bufOrStr).digest('hex');
const round3 = n => Math.round((Number(n) || 0) * 1000) / 1000;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const DEFAULT_PERCEPTUAL_BUDGET = Object.freeze({
  maxObservationCalls: 32,
  maxSampledFrames: 1024,
  maxAudioSeconds: 600
});

/**
 * 自适应省流切片档位（平衡原生音视频审片精度与 Token 消耗）：
 * - window_refine（局部时间窗或 Crop-Before-Scale 微距）：6–8fps + 1280px，精查口型/手指/穿模；
 * - episode_full（整集全片/长视频 >15s）：1fps + 720px + 完整音轨，60 秒成片稳定控制在 ~60 帧内；
 * - shot_initial（常规单镜初审）：2fps + 720px + 完整音轨，比旧版 4fps/1280px 直降约 50%–65% 视频 Token。
 */
export function resolveAdaptiveExcerptProfile({
  scope = 'shot',
  duration = null,
  window = null,
  crop = null,
  requestedFps = null,
  maxLongEdge = null,
  modality = 'audiovisual'
} = {}) {
  const explicitFps = Number(requestedFps);
  const explicitEdge = Number(maxLongEdge);
  const hasExplicitFps = Number.isFinite(explicitFps) && explicitFps > 0;
  const hasExplicitEdge = Number.isFinite(explicitEdge) && explicitEdge >= 240;

  if (modality === 'audio') {
    return {
      profile: 'audio_only',
      requestedFps: 0,
      maxLongEdge: hasExplicitEdge ? Math.round(explicitEdge) : 720
    };
  }

  const winSpan = Array.isArray(window) && window.length >= 2 && Number.isFinite(Number(window[0])) && Number.isFinite(Number(window[1]))
    ? Math.max(0.1, Number(window[1]) - Number(window[0]))
    : null;
  const dur = Number(duration);
  const hasCrop = Array.isArray(crop) && crop.length === 4;

  let profile = 'shot_initial';
  let defaultFps = 2;
  let defaultEdge = 720;

  if (hasCrop || (winSpan != null && winSpan <= 3.5)) {
    profile = 'window_refine';
    defaultFps = winSpan != null && winSpan <= 2.2 ? 8 : 6;
    defaultEdge = 1280;
  } else if (scope === 'episode' || (!winSpan && Number.isFinite(dur) && dur > 15)) {
    profile = 'episode_full';
    defaultFps = 1;
    defaultEdge = 720;
  }

  return {
    profile: (hasExplicitFps || hasExplicitEdge) ? 'custom' : profile,
    requestedFps: hasExplicitFps ? explicitFps : defaultFps,
    maxLongEdge: hasExplicitEdge ? Math.round(explicitEdge) : defaultEdge
  };
}

/**
 * 计算 CFR 微切片采样计划：严格锁死单次采样总帧数 <= maxFrames（默认 64 帧，降低视觉 Token 消耗）。
 */
export function planPerceptualExcerpt({
  duration = 4,
  window = null,
  requestedFps = 4,
  sourceFps = 24,
  modality = 'audiovisual',
  maxFrames = 64
} = {}) {
  const safeDur = Math.max(0.2, Number(duration) || 4);
  const start = window && Number.isFinite(Number(window[0])) ? clamp(Number(window[0]), 0, Math.max(0, safeDur - 0.1)) : 0;
  const end = window && Number.isFinite(Number(window[1])) ? clamp(Number(window[1]), start + 0.1, safeDur) : safeDur;
  const span = Math.max(0.1, round3(end - start));
  if (modality === 'audio') {
    return { start: round3(start), end: round3(end), span, fps: 0, estimatedFrames: 0, audioSeconds: span };
  }
  const ceilingByBudget = maxFrames / span;
  const targetFps = Math.min(
    Math.max(0.5, Number(requestedFps) || 4),
    16,
    Math.max(0.5, Number(sourceFps) || 24),
    Math.max(0.5, ceilingByBudget)
  );
  const fps = Math.max(0.5, Math.round(targetFps * 100) / 100);
  const estimatedFrames = Math.min(maxFrames, Math.max(1, Math.ceil(span * fps)));
  const audioSeconds = modality === 'audiovisual' ? span : 0;
  return { start: round3(start), end: round3(end), span, fps, estimatedFrames, audioSeconds };
}

/**
 * 三时钟统一映射：微切片内秒数 -> 单镜原片秒数 -> 整集成片/SRT 时间轴秒数。
 */
export function computeThreeClocks({
  excerptRange = [0, 0],
  windowStart = 0,
  trimStart = 0,
  timelineOffset = 0
} = {}) {
  const e0 = Math.max(0, Number(excerptRange?.[0]) || 0);
  const e1 = Math.max(e0, Number(excerptRange?.[1] ?? e0) || e0);
  const w0 = Math.max(0, Number(windowStart) || 0);
  const ts = Math.max(0, Number(trimStart) || 0);
  const tl = Math.max(0, Number(timelineOffset) || 0);
  const s0 = round3(w0 + e0);
  const s1 = round3(w0 + e1);
  const t0 = round3(Math.max(0, tl + (s0 - ts)));
  const t1 = round3(Math.max(t0, tl + (s1 - ts)));
  return {
    excerptRange: [round3(e0), round3(e1)],
    sourceRange: [s0, s1],
    timelineRange: [t0, t1]
  };
}

/**
 * 1fps 粗扫 -> 8fps 局部加密：合并相邻可疑时间点/动势异常峰值，输出 Top-K 精查时间窗（每窗总帧数 <= 256）。
 */
export function planCoarseToFineWindows({
  duration = 5,
  coarseTimestamps = [],
  coarseRanges = [],
  coarseFps = 1,
  refineFps = 8,
  maxWindows = 2,
  maxFramesPerWindow = 48
} = {}) {
  const safeDur = Math.max(0.2, Number(duration) || 5);
  const pad = Math.max(0.35, 1 / Math.max(0.5, Number(coarseFps) || 1));
  const maxSpan = Math.max(0.5, maxFramesPerWindow / Math.max(1, Number(refineFps) || 8));
  const raw = [];
  for (const t of coarseTimestamps || []) {
    const n = Number(t);
    if (!Number.isFinite(n)) continue;
    raw.push({ start: clamp(n - pad, 0, safeDur), end: clamp(n + pad, 0, safeDur), score: 1 });
  }
  for (const r of coarseRanges || []) {
    const s = Number(Array.isArray(r) ? r[0] : r?.start);
    const e = Number(Array.isArray(r) ? r[1] : r?.end);
    const sc = Number(r?.score) || 1.2;
    if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
    raw.push({ start: clamp(Math.min(s, e) - pad * 0.5, 0, safeDur), end: clamp(Math.max(s, e) + pad * 0.5, 0, safeDur), score: sc });
  }
  if (!raw.length) return [];
  raw.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const item of raw) {
    if (item.end - item.start < 0.15) item.end = Math.min(safeDur, item.start + 0.3);
    const prev = merged.at(-1);
    if (prev && item.start <= prev.end + 0.2) {
      prev.end = Math.min(safeDur, Math.max(prev.end, item.end));
      prev.score = Math.max(prev.score, item.score);
    } else {
      merged.push({ ...item });
    }
  }
  return merged
    .map(w => {
      if (w.end - w.start > maxSpan) {
        const mid = (w.start + w.end) / 2;
        return {
          start: round3(clamp(mid - maxSpan / 2, 0, safeDur)),
          end: round3(clamp(mid + maxSpan / 2, 0, safeDur)),
          fps: refineFps,
          score: w.score
        };
      }
      return { start: round3(w.start), end: round3(w.end), fps: refineFps, score: w.score };
    })
    .sort((a, b) => b.score - a.score || a.start - b.start)
    .slice(0, Math.max(1, maxWindows))
    .sort((a, b) => a.start - b.start);
}

/**
 * 将归一化可疑框 [nx, ny, nw, nh]（0..1）外扩 marginRatio（默认 15%）转换为原片像素级 Crop-Before-Scale [x, y, w, h]（偶数对齐）。
 */
export function expandNormalizedBoxToCrop(box, sourceWidth, sourceHeight, marginRatio = 0.15) {
  if (!Array.isArray(box) || box.length !== 4 || !(sourceWidth > 4) || !(sourceHeight > 4)) return null;
  const [nx, ny, nw, nh] = box.map(Number);
  if (![nx, ny, nw, nh].every(Number.isFinite) || nw <= 0 || nh <= 0) return null;
  const padX = nw * marginRatio;
  const padY = nh * marginRatio;
  const x0 = clamp(nx - padX, 0, 1);
  const y0 = clamp(ny - padY, 0, 1);
  const x1 = clamp(nx + nw + padX, 0, 1);
  const y1 = clamp(ny + nh + padY, 0, 1);
  const even = v => Math.max(2, Math.floor(v / 2) * 2);
  const px = Math.min(sourceWidth - 4, Math.max(0, Math.floor(x0 * sourceWidth / 2) * 2));
  const py = Math.min(sourceHeight - 4, Math.max(0, Math.floor(y0 * sourceHeight / 2) * 2));
  const pw = Math.min(sourceWidth - px, Math.max(16, even((x1 - x0) * sourceWidth)));
  const ph = Math.min(sourceHeight - py, Math.max(16, even((y1 - y0) * sourceHeight)));
  return [px, py, pw, ph];
}

/**
 * 计算两级感知结论缓存键（内容寻址：相同切片哈希 + 模型 + 审片准则 + 对比基准 -> 0 模型调用命中）。
 */
export function computeFindingCacheKey({
  modelId = 'agent-auto',
  operation = 'inspect',
  rubricDigest = 'v1',
  excerptSha256 = '',
  beforeExcerptSha256 = '',
  crop = null,
  window = null,
  requiredModalities = ['visual']
} = {}) {
  return sha256Hex(JSON.stringify({
    v: 1,
    modelId: String(modelId || 'agent-auto'),
    operation: String(operation || 'inspect'),
    rubricDigest: String(rubricDigest || 'v1'),
    excerptSha256: String(excerptSha256 || ''),
    beforeExcerptSha256: String(beforeExcerptSha256 || ''),
    crop: crop || null,
    window: window || null,
    requiredModalities: [...new Set(requiredModalities || [])].sort()
  }));
}

/**
 * 审片三维预算核算（观察调用数 / 采样总帧数 / 音频秒数），持久化于项目 measurements 聚合键。
 */
export function perceptualBudgetKey({ episode = null, slot = null } = {}) {
  const epNum = Number(episode);
  if (Number.isSafeInteger(epNum) && epNum > 0) return 'episode-perceptual-budget:E' + String(epNum).padStart(3, '0');
  const m = /^(?:shot|episode)\/E(\d+)\//.exec(String(slot ?? ''));
  if (m) return 'episode-perceptual-budget:E' + m[1].padStart(3, '0');
  if (/^asset\//.test(String(slot ?? ''))) return 'episode-perceptual-budget:assets';
  return 'project-perceptual-budget';
}

export function readPerceptualBudgetState(project, scope = {}) {
  const policy = project?.media?.measurement?.('project-perceptual-budget', 'limits-v1') ?? {};
  const limits = {
    maxObservationCalls: Number(policy.maxObservationCalls) > 0 ? Number(policy.maxObservationCalls) : DEFAULT_PERCEPTUAL_BUDGET.maxObservationCalls,
    maxSampledFrames: Number(policy.maxSampledFrames) > 0 ? Number(policy.maxSampledFrames) : DEFAULT_PERCEPTUAL_BUDGET.maxSampledFrames,
    maxAudioSeconds: Number(policy.maxAudioSeconds) > 0 ? Number(policy.maxAudioSeconds) : DEFAULT_PERCEPTUAL_BUDGET.maxAudioSeconds
  };
  const key = perceptualBudgetKey(scope);
  const used = project.media?.measurement?.(key, 'usage-v1') ?? {
    calls: 0,
    frames: 0,
    audioSeconds: 0
  };
  return {
    scope: key,
    limits,
    used: {
      calls: Number(used.calls) || 0,
      frames: Number(used.frames) || 0,
      audioSeconds: round3(used.audioSeconds)
    },
    exceeded: (Number(used.calls) || 0) >= limits.maxObservationCalls
      || (Number(used.frames) || 0) >= limits.maxSampledFrames
      || (Number(used.audioSeconds) || 0) >= limits.maxAudioSeconds
  };
}

export function recordPerceptualBudgetUsage(project, { calls = 1, frames = 0, audioSeconds = 0, episode = null, slot = null } = {}) {
  const scope = { episode, slot };
  if (!project?.media?.saveMeasurement) return readPerceptualBudgetState(project, scope);
  const key = perceptualBudgetKey(scope);
  const cur = readPerceptualBudgetState(project, scope).used;
  const next = {
    calls: cur.calls + Math.max(0, Number(calls) || 0),
    frames: cur.frames + Math.max(0, Math.round(Number(frames) || 0)),
    audioSeconds: round3(cur.audioSeconds + Math.max(0, Number(audioSeconds) || 0))
  };
  try {
    project.media.saveMeasurement(key, 'usage-v1', next);
  } catch {}
  return readPerceptualBudgetState(project, scope);
}

/**
 * 本机切出单个确定性微切片（MP4 / M4A / PNG），带基于 sourceDigest 参数的本地文件缓存。
 */
export async function cutPerceptualExcerpt({
  projectRoot,
  sourcePath,
  sourceDigest,
  kind = 'video',
  duration = null,
  sourceFps = 24,
  window = null,
  requestedFps = 4,
  crop = null,
  modality = 'audiovisual',
  maxLongEdge = 1280
}) {
  const cacheDir = path.join(projectRoot, '.openbacklot/cache/perception');
  fs.mkdirSync(cacheDir, { recursive: true });

  if (kind === 'image') {
    if (!crop && locate().ffmpeg) {
      try {
        const still = await reviewStill(sourcePath, path.join(cacheDir, `still_${sourceDigest.slice(0, 24)}_${maxLongEdge}`), { maxEdge: maxLongEdge });
        const bytes = fs.readFileSync(still.path);
        return {
          path: still.path,
          mime: still.mime,
          name: 'still_excerpt' + path.extname(still.path).toLowerCase(),
          bytes: bytes.length,
          sha256: sha256Hex(bytes),
          plan: { start: 0, end: 0, span: 0, fps: 0, estimatedFrames: 1, audioSeconds: 0 }
        };
      } catch { /* 缩小失败时沿用原图 */ }
    }
    const key = sha256Hex(JSON.stringify({ sourceDigest, kind, crop, maxLongEdge })).slice(0, 24);
    const outPath = path.join(cacheDir, `img_${key}.png`);
    if (!fs.existsSync(outPath)) {
      if (crop && locate().ffmpeg) {
        await frameAt(sourcePath, 0, outPath, { crop, maxEdge: maxLongEdge });
      } else {
        fs.copyFileSync(sourcePath, outPath);
      }
    }
    const bytes = fs.readFileSync(outPath);
    return {
      path: outPath,
      mime: 'image/png',
      name: crop ? 'crop_excerpt.png' : 'still_excerpt.png',
      bytes: bytes.length,
      sha256: sha256Hex(bytes),
      plan: { start: 0, end: 0, span: 0, fps: 0, estimatedFrames: 1, audioSeconds: 0 }
    };
  }

  let metaDur = Number(duration);
  let metaFps = Number(sourceFps) || 24;
  let hasAudioStream = kind === 'audio';
  if (locate().ffprobe && (!Number.isFinite(metaDur) || metaDur <= 0 || kind === 'video')) {
    try {
      const meta = await probe(sourcePath);
      if (Number.isFinite(meta.duration) && meta.duration > 0) metaDur = meta.duration;
      if (meta.video?.fps) metaFps = meta.video.fps;
      hasAudioStream = Boolean(meta.audio);
    } catch {}
  }
  const effectiveModality = kind === 'audio' ? 'audio' : (modality === 'audiovisual' && !hasAudioStream ? 'visual' : modality);
  const plan = planPerceptualExcerpt({
    duration: Number.isFinite(metaDur) && metaDur > 0 ? metaDur : 4,
    window,
    requestedFps,
    sourceFps: metaFps,
    modality: effectiveModality
  });

  const key = sha256Hex(JSON.stringify({
    sourceDigest,
    kind,
    start: plan.start,
    end: plan.end,
    fps: plan.fps,
    crop: crop || null,
    modality: effectiveModality,
    maxLongEdge
  })).slice(0, 24);

  if (!locate().ffmpeg) {
    const bytes = fs.readFileSync(sourcePath);
    const ext = path.extname(sourcePath) || (kind === 'audio' ? '.mp3' : '.mp4');
    return {
      path: sourcePath,
      mime: kind === 'audio' ? 'audio/mpeg' : 'video/mp4',
      name: `raw_excerpt${ext}`,
      bytes: bytes.length,
      sha256: sha256Hex(bytes),
      effectiveModality,
      hasAudioStream,
      plan
    };
  }

  if (effectiveModality === 'audio') {
    const outPath = path.join(cacheDir, `aud_${key}.m4a`);
    if (!fs.existsSync(outPath)) {
      const tmp = `${outPath}.${process.pid}.${randomUUID().slice(0, 8)}.part.m4a`;
      try {
        await run('ffmpeg', [
          '-nostdin', '-v', 'error', '-y',
          '-ss', String(plan.start),
          '-t', String(plan.span),
          '-i', sourcePath,
          '-vn', '-ac', '1', '-ar', '24000', '-c:a', 'aac', '-b:a', '64k',
          tmp
        ], { step: 'perceptual_audio_excerpt', timeoutMs: 45_000 });
        fs.renameSync(tmp, outPath);
      } catch (error) {
        fs.rmSync(tmp, { force: true });
        throw error;
      }
    }
    const bytes = fs.readFileSync(outPath);
    return {
      path: outPath,
      mime: 'audio/mp4',
      name: 'audio_excerpt.m4a',
      bytes: bytes.length,
      sha256: sha256Hex(bytes),
      effectiveModality,
      hasAudioStream: true,
      plan
    };
  }

  // Crop-Before-Scale CFR 轻量音画同轨 MP4 微切片
  const outPath = path.join(cacheDir, `clip_${key}.mp4`);
  if (!fs.existsSync(outPath)) {
    const tmp = `${outPath}.${process.pid}.${randomUUID().slice(0, 8)}.part.mp4`;
    const vfParts = [];
    if (Array.isArray(crop) && crop.length === 4) {
      const [cx, cy, cw, ch] = crop;
      vfParts.push(`crop=${cw}:${ch}:${cx}:${cy}:exact=1`);
    }
    vfParts.push(`fps=${plan.fps}`);
    vfParts.push(`scale='if(gte(iw,ih),trunc(min(${maxLongEdge},iw)/2)*2,-2)':'if(gte(iw,ih),-2,trunc(min(${maxLongEdge},ih)/2)*2)'`);
    const audioArgs = effectiveModality === 'audiovisual' && hasAudioStream
      ? ['-c:a', 'aac', '-ac', '1', '-ar', '24000', '-b:a', '64k']
      : ['-an'];
    try {
      await run('ffmpeg', [
        '-nostdin', '-v', 'error', '-y',
        '-ss', String(plan.start),
        '-t', String(plan.span),
        '-i', sourcePath,
        '-vf', vfParts.join(','),
        '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        ...audioArgs,
        tmp
      ], { step: 'perceptual_video_excerpt', timeoutMs: 60_000 });
      fs.renameSync(tmp, outPath);
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      throw error;
    }
  }
  const bytes = fs.readFileSync(outPath);
  return {
    path: outPath,
    mime: 'video/mp4',
    name: crop ? 'crop_excerpt.mp4' : 'excerpt.mp4',
    bytes: bytes.length,
    sha256: sha256Hex(bytes),
    effectiveModality,
    hasAudioStream,
    plan
  };
}

/**
 * 为仅支持图文的大模型生成优雅拆解附件包（8fps 关键连拍帧 + 音频响度/静音包络摘要）。
 */
export async function decomposeExcerptForVisionOnly({
  projectRoot,
  sourcePath,
  sourceDigest,
  plan,
  crop = null,
  audioReport = null,
  transcript = null,
  maxFrames = 8
}) {
  const frames = [];
  if (locate().ffmpeg && plan.span > 0) {
    const count = Math.min(maxFrames, Math.max(2, plan.estimatedFrames || 6));
    const dir = path.join(projectRoot, `.openbacklot/cache/perception/decomp_${sourceDigest.slice(0, 16)}`);
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < count; i++) {
      const relT = count === 1 ? 0 : (plan.span * i) / (count - 1);
      const srcT = round3(plan.start + Math.min(Math.max(0, plan.span - 0.05), relT)); // 24fps 的末帧早于片尾约 0.042 秒
      const fPath = path.join(dir, `t_${String(Math.round(srcT * 1000)).padStart(6, '0')}${crop ? '_' + crop.join('_') : ''}.png`);
      try {
        if (!fs.existsSync(fPath)) await frameAt(sourcePath, srcT, fPath, { crop });
        frames.push({ time: srcT, excerptTime: round3(srcT - plan.start), path: fPath });
      } catch {}
    }
  }
  // 整镜画面拼成一张图发送。局部放大的取证保留逐帧，避免细节被缩小。
  let contactSheet = null;
  if (!crop && frames.length >= 2) {
    const sheetKey = sha256Hex(JSON.stringify(frames.map(f => f.time))).slice(0, 12);
    const output = path.join(path.dirname(frames[0].path), `sheet_${sheetKey}.jpg`);
    try {
      const built = await buildFramesContactSheet({ frames, output, columns: 4, tileWidth: 360 });
      if (built) contactSheet = { path: built.path, columns: built.columns, rows: built.rows, times: built.times };
    } catch { /* 拼图失败时逐帧发送 */ }
  }
  const audioEnvelopeSummary = {
    hasAudio: Boolean(audioReport),
    integratedLufs: audioReport?.integratedLufs ?? audioReport?.meanVolumeDb ?? null,
    silences: (audioReport?.silences ?? []).slice(0, 8),
    transcriptText: transcript?.text ?? null,
    expectedLine: transcript?.expected ?? null,
    transcriptAgreement: transcript?.agreement ?? null
  };
  return { decomposedForVisionOnly: true, frames, ...(contactSheet ? { contactSheet } : {}), audioEnvelopeSummary };
}

/**
 * 根据本镜上下文推断必需核验的模态列表（用于代码层 Modality Gate 防幻觉覆写）。
 */
export function inferRequiredModalities({ mediaKind = 'video', shot = null, soundOnly = false, checkAudio = null } = {}) {
  if (mediaKind === 'image') return ['visual'];
  if (mediaKind === 'audio' || soundOnly) return ['audio'];
  const needsAudio = checkAudio === true || (checkAudio !== false && Boolean(
    shot?.line || shot?.sfx || shot?.sound_design || shot?.speech_mode === 'lip_sync'
  ));
  return needsAudio ? ['visual', 'audio'] : ['visual'];
}

/**
 * 构建完整感知数据包（支持单版初审、局部放大精检、以及 compareFinding / previousMedia 返修前后双片同框回归数据包）。
 */
export async function buildPerceptualPacket({
  project,
  media,
  sourcePath,
  report = null,
  context = null,
  scope = 'shot',
  window = null,
  crop = null,
  requestedFps = null,
  maxLongEdge = null,
  soundOnly = false,
  transcript = null,
  compareFinding = null,
  previousMedia = null,
  previousSourcePath = null,
  selectedModelId = 'agent-auto',
  decomposedForVisionOnly = false,
  timelineOffset = 0,
  trimStart = 0,
  continuityAnchor = null,
  rubricDigest = 'ob-perception-v2'
}) {
  const requiredModalities = inferRequiredModalities({
    mediaKind: media.kind,
    shot: context?.shot,
    soundOnly
  });
  const effectiveRequired = (scope === 'episode' && media.kind === 'video' && !requiredModalities.includes('audio'))
    ? [...requiredModalities, 'audio']
    : requiredModalities;
  const modality = soundOnly ? 'audio' : (effectiveRequired.includes('audio') ? 'audiovisual' : 'visual');
  const effectiveWindow = window || compareFinding?.coverage?.window || null;
  const effectiveCrop = crop || compareFinding?.coverage?.crop || null;
  const adaptive = resolveAdaptiveExcerptProfile({
    scope,
    duration: report?.video?.duration ?? report?.duration ?? null,
    window: effectiveWindow,
    crop: effectiveCrop,
    requestedFps,
    maxLongEdge,
    modality
  });
  // 单张图片按审图尺寸缩小，视频切片的 720 档对人脸偏小。
  if (media.kind === 'image' && !effectiveCrop && !(Number(maxLongEdge) >= 240)) {
    adaptive.maxLongEdge = reviewStillEdge(String(media.slot ?? '').split('/').at(-1));
  }

  const currentExcerpt = await cutPerceptualExcerpt({
    projectRoot: project.root,
    sourcePath,
    sourceDigest: media.digest,
    kind: media.kind,
    duration: report?.video?.duration ?? report?.duration ?? null,
    sourceFps: report?.video?.fps ?? 24,
    window: effectiveWindow,
    requestedFps: adaptive.requestedFps,
    crop: effectiveCrop,
    modality,
    maxLongEdge: adaptive.maxLongEdge
  });

  let beforeExcerpt = null;
  let sameMediaSha256 = false;
  const isCompare = Boolean(!decomposedForVisionOnly && (compareFinding || previousMedia) && previousSourcePath && fs.existsSync(previousSourcePath));
  if (isCompare) {
    const prevDigest = previousMedia?.digest || compareFinding?.mediaSha256 || sha256Hex(fs.readFileSync(previousSourcePath));
    sameMediaSha256 = prevDigest === media.digest;
    beforeExcerpt = await cutPerceptualExcerpt({
      projectRoot: project.root,
      sourcePath: previousSourcePath,
      sourceDigest: prevDigest,
      kind: previousMedia?.kind || media.kind,
      duration: null,
      sourceFps: report?.video?.fps ?? 24,
      window: compareFinding?.coverage?.window || effectiveWindow,
      requestedFps: adaptive.requestedFps,
      crop: compareFinding?.coverage?.crop || effectiveCrop,
      modality,
      maxLongEdge: adaptive.maxLongEdge
    });
  }

  const operation = isCompare ? 'compare_revision' : (effectiveCrop || effectiveWindow ? 'locate_refine' : 'inspect');
  const shotVideo = scope === 'shot' && media.kind === 'video' && !soundOnly && Boolean(context?.shot);
  const anchor = shotVideo && !effectiveWindow && !effectiveCrop ? continuityAnchor : null;
  const cacheKey = computeFindingCacheKey({
    modelId: selectedModelId,
    operation,
    rubricDigest: sha256Hex(JSON.stringify([rubricDigest,media.id,media.slot,media.digest,context?.shot,
      anchor?.mediaId,anchor?.digest,Boolean(decomposedForVisionOnly),timelineOffset,trimStart,compareFinding?.id])),
    excerptSha256: currentExcerpt.sha256,
    beforeExcerptSha256: beforeExcerpt?.sha256 || '',
    crop: effectiveCrop,
    window: effectiveWindow,
    requiredModalities: effectiveRequired
  });

  const cachedFinding = project.lineage?.findCachedFinding?.(cacheKey) ?? null;
  const decomposed = decomposedForVisionOnly && media.kind === 'video'
    ? await decomposeExcerptForVisionOnly({
        projectRoot: project.root,
        sourcePath,
        sourceDigest: media.digest,
        plan: currentExcerpt.plan,
        crop: effectiveCrop,
        audioReport: report?.audio ?? null,
        transcript
      })
    : null;

  const clocks = computeThreeClocks({
    excerptRange: [0, currentExcerpt.plan.span],
    windowStart: currentExcerpt.plan.start,
    trimStart,
    timelineOffset
  });

  return {
    operation,
    cacheKey,
    cachedFinding,
    shotVideo,
    ...(anchor && {continuityAnchor:anchor}),
    mediaId: media.id,
    slot: media.slot,
    mediaSha256: media.digest,
    sameMediaSha256,
    requiredModalities: effectiveRequired,
    compareFindingId: compareFinding?.id ?? null,
    previousSummary: compareFinding?.summary ?? null,
    currentExcerpt,
    beforeExcerpt,
    decomposed,
    clocks,
    coverage: {
      profile: adaptive.profile,
      maxLongEdge: adaptive.maxLongEdge,
      start: currentExcerpt.plan.start,
      end: currentExcerpt.plan.end,
      fps: currentExcerpt.plan.fps,
      estimatedFrames: currentExcerpt.plan.estimatedFrames,
      audioSeconds: currentExcerpt.plan.audioSeconds,
      crop: effectiveCrop,
      window: effectiveWindow,
      timelineOffset,
      trimStart
    }
  };
}

/**
 * 生成发往宿主隔离 Agent 任务（Cindy cindy.tasks 或隔离子 Agent）的极简盲审提示词。
 */
export function buildIsolatedPerceptionPrompt({ packet, context = {} }) {
  const shot = context?.shot || {};
  const lines = [
    '你是 OpenBacklot 独立多模态盲审员。只根据随附的真实音视频/图像附件给出客观观察证据，严禁脑补画面中没有的细节，也严禁调用外部写库工具。',
    packet.operation === 'compare_revision'
      ? `【返修双片同框回归核验】附件 1（before）为旧版存在缺陷的切片，附件 2（after）为新版返修切片。旧版病灶摘要：${packet.previousSummary || '上一版审片未通过'}。请逐项核对旧病灶是否已解决（resolved / persists / unchanged），同时严查邻近区域或五官/声音是否发生新退化（neighboring_regression）。`
      : '【独立视听盲审】请同时观察动态画面与音轨（如有对白/音效，核验嘴型开合节奏、情绪和打击卡点是否同步）。',
    shot.action ? `目标动作与构图要求：${shot.action}` : '',
    shot.line ? `目标台词${shot.speaker ? `（${shot.speaker}）` : ''}：「${shot.line}」` : '',
    `切片时钟范围：0.00s – ${packet.currentExcerpt.plan.span.toFixed(2)}s（对应原片 ${packet.clocks.sourceRange[0]}s – ${packet.clocks.sourceRange[1]}s）。`,
    packet.decomposed ? `（当前模型为图文模式，已拆解为连拍帧 + 音轨包络：${JSON.stringify(packet.decomposed.audioEnvelopeSummary)}）` : '',
    packet.decomposed?.contactSheet
      ? `附件 contact_sheet.jpg 是一张拼图，每行 ${packet.decomposed.contactSheet.columns} 格，从左到右、从上到下的切片秒数依次为 ${packet.decomposed.frames.map(f => f.excerptTime.toFixed(2)).join('、')}。空白黑格不是画面。box 按单格画面归一化，不按整张拼图。` : '',
    packet.shotVideo && !packet.coverage?.crop && !packet.coverage?.window
      ? '额外输出 openingState、tailState，写清起幅和落幅的角色、衣着、左右手持物、姿势和位置，看不清留空。' : '',
    packet.continuityAnchor
      ? '最后一张 previous_tail.png 是上一个镜头的末帧，只与本镜起幅比较。核对衣着、姿势、左右手持物和相对位置，排除换机位造成的表观左右变化。额外输出 continuity={"verdict":"match|mismatch|uncertain","evidence":"具体可见依据"}。' : '',
    packet.shotVideo && !packet.decomposed && !packet.coverage?.crop && !packet.coverage?.window
      ? '额外输出 highlights 数组，每项 {"start":起秒,"end":止秒,"evidence":"该段连续可用的具体画面"}，最多6段。只标亲眼核对的可用区间，保持原始秒数，不能从缺陷区间反推，其余留空数组。' : '',
    packet.decomposed ? '只按所附采样帧提供视觉证据，不能声称听过音频，也不能断言帧间动作连续。' : '',
    '请仅输出一个合法 JSON 对象（含上述适用的额外字段），基本格式为',
    '{"verdict":"pass|fail|resolved|persists|neighboring_regression|uncertain","observedModalities":["visual","audio"],"summary":"一句话客观结论","observedAction":"实见动作","heardLine":"实听台词或无","tailState":"镜尾人物位置姿态","minimalDelta":"若需返修，给出保留原构图的最小增量修改补丁","evidence":[{"excerptRange":[0.4,1.2],"box":[0.25,0.15,0.4,0.4],"issue":"具体问题或合格证据","severity":"warn|fail|info"}]}'
  ].filter(Boolean);
  return lines.join('\n');
}

/**
 * 从隔离 Agent 返回的文本中提取 JSON，并执行代码级防幻觉硬护栏：
 * 1. 返修对比前后媒体 SHA-256 相同时，强制覆写 resolved/changed 为 unchanged；
 * 2. 缺少必需模态（如对白口型镜未覆盖 audio 或 visual）时，强制将 pass/resolved 降级为 uncertain；
 * 3. 为每条证据补齐三时钟映射（excerptRange / sourceRange / timelineRange）。
 */
export function applyPerceptualGuardrails(rawOutputOrObject, packet) {
  let parsed = rawOutputOrObject;
  if (typeof rawOutputOrObject === 'string') {
    const trimmed = rawOutputOrObject.trim();
    const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fence ? fence[1].trim() : trimmed;
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try { parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1)); }
      catch { parsed = { verdict: 'uncertain', observedModalities: [], summary: trimmed.slice(0, 300), evidence: [] }; }
    } else {
      parsed = { verdict: 'uncertain', observedModalities: [], summary: trimmed.slice(0, 300), evidence: [] };
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    parsed = { verdict: 'uncertain', observedModalities: [], summary: '未收到结构化感知结果', evidence: [] };
  }

  const VALID_VERDICTS = new Set(['pass', 'fail', 'resolved', 'persists', 'neighboring_regression', 'changed', 'unchanged', 'uncertain']);
  let verdict = VALID_VERDICTS.has(parsed.verdict) ? parsed.verdict : 'uncertain';
  const rawModalities = Array.isArray(parsed.observedModalities)
    ? parsed.observedModalities.filter(m => m === 'visual' || m === 'audio')
    : [];
  // 若实际微切片本就没有音轨（无声源片），代码层更正真实可观测模态，严禁模型幻觉声称听到了 audio
  const actualHasAudio = packet?.currentExcerpt?.hasAudioStream !== false && packet?.currentExcerpt?.effectiveModality !== 'visual';
  const observedModalities = rawModalities.filter(m => m === 'audio'
    ? actualHasAudio && !packet?.decomposed : packet?.currentExcerpt?.effectiveModality !== 'audio');
  const guardrailNotes = [];

  // 硬护栏 1：前后同一份文件（SHA-256 完全相同），严禁模型幻觉判 resolved / changed
  if (packet?.operation === 'compare_revision' && packet?.sameMediaSha256) {
    if (verdict === 'resolved' || verdict === 'changed' || verdict === 'pass') {
      verdict = 'unchanged';
      guardrailNotes.push('same_sha256_cannot_resolve');
    }
  }

  // 硬护栏 2：模态门禁（Modality Gate）—— 缺少任一必需模态时，正向通过结论一律降级为 uncertain
  const required = packet?.requiredModalities ?? ['visual'];
  const missingModalities = required.filter(req => !observedModalities.includes(req));
  if (missingModalities.length > 0 && (verdict === 'pass' || verdict === 'resolved')) {
    verdict = 'uncertain';
    guardrailNotes.push(`missing_required_modality:${missingModalities.join(',')}`);
  }

  const windowStart = packet?.coverage?.start ?? 0;
  const trimStart = packet?.coverage?.trimStart ?? 0;
  const timelineOffset = packet?.coverage?.timelineOffset ?? 0;
  const evidence = (Array.isArray(parsed.evidence) ? parsed.evidence : []).slice(0, 16).map(item => {
    const er = Array.isArray(item?.excerptRange) ? item.excerptRange : [0, packet?.currentExcerpt?.plan?.span ?? 0];
    const clocks = computeThreeClocks({ excerptRange: er, windowStart, trimStart, timelineOffset });
    const box = Array.isArray(item?.box) && item.box.length === 4 && item.box.every(n => Number.isFinite(Number(n)))
      ? item.box.map(n => clamp(round3(Number(n)), 0, 1))
      : null;
    return {
      ...clocks,
      ...(box ? { box } : {}),
      issue: String(item?.issue ?? '').slice(0, 400),
      severity: ['info', 'warn', 'fail'].includes(item?.severity) ? item.severity : 'info'
    };
  });

  // 自动计算二阶段加密窗口建议（当初扫出现 uncertain 或带 box 的可疑项时）
  const refineWindows = (verdict === 'uncertain' || verdict === 'fail') && evidence.length
    ? planCoarseToFineWindows({
        duration: (packet?.coverage?.end ?? 4) - (packet?.coverage?.start ?? 0) + windowStart,
        coarseRanges: evidence.map(e => ({ start: e.sourceRange[0], end: e.sourceRange[1], score: e.severity === 'fail' ? 2 : 1 })),
        coarseFps: packet?.coverage?.fps || 1,
        refineFps: 8
      })
    : [];

  const visual = shotObservation(parsed, packet, observedModalities, verdict);
  return {
    verdict,
    ...(visual && {visual}),
    observedModalities,
    missingModalities,
    guardrailNotes,
    summary: String(parsed.summary ?? '').slice(0, 500),
    observedAction: observedModalities.includes('visual') && parsed.observedAction ? String(parsed.observedAction).slice(0, 400) : null,
    heardLine: observedModalities.includes('audio') && parsed.heardLine ? String(parsed.heardLine).slice(0, 400) : null,
    tailState: packet.shotVideo ? visual?.tailState ?? null
      : observedModalities.includes('visual') && parsed.tailState ? String(parsed.tailState).slice(0, 400) : null,
    minimalDelta: parsed.minimalDelta ? String(parsed.minimalDelta).slice(0, 500) : null,
    evidence,
    ...(refineWindows.length ? { suggestedRefineWindows: refineWindows } : {})
  };
}
