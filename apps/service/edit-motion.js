// Pure-edit Web Motion operations: render deterministic standalone motion clips or transparent overlay layers.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProjectError } from '../../packages/project/index.js';
import { resolveLibraryMotionTemplate } from '../../packages/project/asset-pack.js';
import { renderWebMotion, renderWebMotionFrame, WEB_MOTION_TEMPLATES, WEB_MOTION_THEMES } from '../../packages/media/web-motion.js';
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
    return {
      id: item.id,
      start: round(item.start),
      end: round(item.end),
      file: item.file,
      ...(item.spec && typeof item.spec === 'object' ? { spec: item.spec } : {})
    };
  });
}

export function validateMotionSpec(spec, { homeDir = null } = {}) {
  need(spec && typeof spec === 'object' && !Array.isArray(spec), '动效参数须为对象');
  const rawTemplate = spec.template || 'kinetic_title';
  let template = rawTemplate;
  let packTemplate = null;
  let resolvedHtml = spec.html;
  if (typeof rawTemplate === 'string' && rawTemplate.startsWith('pack:')) {
    packTemplate = resolveLibraryMotionTemplate(homeDir, rawTemplate);
    need(packTemplate, `找不到已安装的资源包动效模板：${rawTemplate}`, 'NOT_FOUND');
    template = 'custom_html';
    resolvedHtml = packTemplate.html;
  }
  need(WEB_MOTION_TEMPLATES.includes(template), '网页动效模板须为 ' + WEB_MOTION_TEMPLATES.join(' / ') + ' 或已安装的 pack:<id>');
  if (template === 'custom_html') {
    need(typeof resolvedHtml === 'string' && resolvedHtml.trim().length > 0 && resolvedHtml.length <= 200_000, 'custom_html 须提供 1–200000 字的 HTML 内容');
    if (spec.startSeconds != null) need(Number.isFinite(spec.startSeconds) && spec.startSeconds >= 0 && spec.startSeconds <= 86400, 'custom_html 的 startSeconds 须为 0–86400 秒');
  }
  const resolution = spec.resolution ?? '1080p';
  need(['720p', '1080p'].includes(resolution), '动效分辨率须为 720p 或 1080p');
  if (spec.fps != null) need(Number.isInteger(spec.fps) && spec.fps >= 12 && spec.fps <= 30, '动效帧率须为 12–30 的整数');
  const theme = spec.theme || packTemplate?.theme || 'midnight';
  need(Object.hasOwn(WEB_MOTION_THEMES, theme), '视觉主题须为 ' + Object.keys(WEB_MOTION_THEMES).join(' / '));
  const duration = Number(spec.duration ?? packTemplate?.defaultDuration ?? 3);
  need(Number.isFinite(duration) && duration >= 1 && duration <= 30, '动效时长须为 1–30 秒');
  const engine = spec.engine || 'auto';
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
    ...(packTemplate && { packTemplate: packTemplate.ref }),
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
 * Composite active transparent motion overlay files onto a rendered edit video.
 */
export async function applyMotionOverlaysToVideo({
  p, input, output, overlays, width, height, duration, crf = 18, preset = 'veryfast', signal
}) {
  if (!overlays?.length) return false;
  const active = [];
  for (const ov of overlays) {
    const abs = path.resolve(p.root, ov.file);
    const st = fs.lstatSync(abs, { throwIfNoEntry: false });
    need(st?.isFile(), '透明动效层文件缺失：' + ov.id, 'CONFLICT');
    const start = round(Math.max(0, ov.start));
    const end = round(Math.min(duration, ov.end));
    if (end > start + 0.02) active.push({ ...ov, abs, start, end });
  }
  if (!active.length) return false;

  const inputs = ['-i', path.resolve(input)];
  const graph = [];
  let prev = '[0:v]';
  active.forEach((ov, i) => {
    const idx = i + 1;
    inputs.push('-i', ov.abs);
    const shifted = `ov${i}`;
    const next = i === active.length - 1 ? '[vout]' : `[m${i}]`;
    graph.push(`[${idx}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black@0,setpts=PTS-STARTPTS+${ov.start.toFixed(3)}/TB[${shifted}]`);
    graph.push(`${prev}[${shifted}]overlay=0:0:enable='between(t,${ov.start.toFixed(3)},${ov.end.toFixed(3)})':eof_action=pass:format=auto${next}`);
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

export async function runEditMotion({ p, s, spec, folder, fileOf, ingestFile, commit, seconds, signal, homeDir = null }) {
  const action = spec.action || 'add';
  need(['add', 'update', 'remove', 'frame'].includes(action), 'motion.action 须为 add、update、remove 或 frame');
  const placement = spec.placement || 'clip';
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
  let mergedSpec = spec;
  if (action === 'update' || (action === 'frame' && (placement === 'overlay' ? spec.id != null : spec.clip != null))) {
    if (placement === 'overlay') {
      need(typeof spec.id === 'string' && spec.id, '更新动效层请提供 id');
      const prev = (s.plan.motionOverlays ?? []).find(o => o.id === spec.id);
      need(prev, '未找到待更新的动效层', 'NOT_FOUND');
      if (prev.spec && typeof prev.spec === 'object') {
        mergedSpec = {
          ...prev.spec,
          start: prev.start,
          end: prev.end,
          ...spec,
          ...(prev.spec.stage && spec.stage && typeof spec.stage === 'object' && !Array.isArray(spec.stage)
            ? { stage: { ...prev.spec.stage, ...spec.stage } }
            : {})
        };
      }
    } else {
      need(Number.isInteger(spec.clip) && spec.clip >= 1 && spec.clip <= s.plan.clips.length, '请提供有效的动效 clip 序号');
      const prevClip = s.plan.clips[spec.clip - 1];
      const prevAsset = s.assets.find(a => a.id === prevClip.id);
      if (action === 'frame') need(prevAsset?.motionSpec, '未找到片段对应的动效源码', 'NOT_FOUND');
      if (prevAsset?.motionSpec && typeof prevAsset.motionSpec === 'object') {
        mergedSpec = { ...prevAsset.motionSpec, ...spec };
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

  const normalized = validateMotionSpec(mergedSpec, { homeDir });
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
  if (action === 'frame') {
    const at = spec.at ?? 0;
    need(Number.isFinite(at) && at >= 0 && at <= 86400, '取帧时间 at 须为 0–86400 秒');
    const transparent = placement === 'overlay';
    const output = path.join(folder('动效静帧'), id + '.png');
    const rendered = await renderWebMotionFrame({
      spec: { ...normalized, aspectRatio, transparent, engine: transparent && normalized.engine === 'builtin' ? 'chrome' : normalized.engine },
      output, assets: inlineAssets, audio: audioProfile, at, signal
    });
    const time = (normalized.template === 'custom_html' ? normalized.startSeconds ?? 0 : 0) + at;
    return {
      placement, engine: rendered.engine,
      frame: { path: output, at, time, width: rendered.width, height: rendered.height, transparent },
      ...(rendered.diagnostics && { diagnostics: rendered.diagnostics }),
      ...(rendered.blockedRequests?.length && { blockedRequests: rendered.blockedRequests })
    };
  }
  const stored = { ...normalized, aspectRatio };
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
    const dur = round(Math.min(30, Math.max(1, end - start)));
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
    const rel = path.relative(p.root, outFile).replace(/\\/g, '/');
    const entry = {
      id,
      start: round(start),
      end: round(start + dur),
      file: rel,
      spec: { ...stored, duration: dur, transparent: true }
    };
    const existing = (s.plan.motionOverlays ?? []).slice();
    if (action === 'update') {
      need(typeof spec.id === 'string' && spec.id, '更新动效层请提供 id');
      const idx = existing.findIndex(o => o.id === spec.id);
      need(idx >= 0, '未找到待更新的动效层', 'NOT_FOUND');
      existing[idx] = { ...entry, id: existing[idx].id };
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
