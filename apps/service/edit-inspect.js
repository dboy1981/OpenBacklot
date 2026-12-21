// Pure-edit contact sheet inspection: overview, overlay_seams, clip_seams, and custom timestamps.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ProjectError } from '../../packages/project/index.js';
import { probe, run } from '../../packages/media/tools.js';
import { DELIVERY_PROFILES } from '../../packages/production/delivery-profiles.js';
import { craftRules } from '../../packages/media/craft-rules.js';
import { clipTimes } from './edit-timeline.js';
import { analyzeMotionOverlayContinuity } from './edit-motion.js';

const need = (ok, msg, code = 'INVALID') => { if (!ok) throw new ProjectError(code, msg); };
const round = n => Math.round(n * 1000) / 1000;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const MODES = ['overview', 'overlay_seams', 'clip_seams', 'custom', 'mobile_readability'];

/**
 * Pure timestamp planner for contact_sheet modes.
 */
export function selectContactSheetTimes({
  mode,
  duration,
  times,
  count = 12,
  overlays = [],
  clips = [],
  seamSpread = 0
}) {
  const dur = Math.max(0.1, round(Number(duration) || 0));
  const resolvedMode = mode ?? (Array.isArray(times) ? 'custom' : 'overview');
  need(MODES.includes(resolvedMode), `联系表模式须为 ${MODES.join(' / ')}`);
  const spread = Number(seamSpread ?? 0);
  need(Number.isFinite(spread) && spread >= 0 && spread <= 1, 'seamSpread 须在 0–1 秒之间');

  const safeT = t => round(clamp(t, 0, Math.max(0, dur - 0.02)));
  const dedupe = list => {
    const out = [];
    for (const raw of list.map(safeT).sort((a, b) => a - b)) {
      if (!out.length || raw - out.at(-1) >= 0.01) out.push(raw);
    }
    return out;
  };

  if (resolvedMode === 'mobile_readability') {
    const mids = [
      ...overlays.map(o => (o.start + o.end) / 2),
      ...clipTimes(clips).map(c => (c.from + c.to) / 2)
    ].filter(t => Number.isFinite(t) && t > 0 && t < dur);
    const pts = dedupe([.05, ...(mids.length ? mids : [dur / 2]), dur - .15]);
    const times = pts.length <= 12 ? pts : Array.from({ length: 12 }, (_, i) => pts[Math.round(i * (pts.length - 1) / 11)]);
    return { mode: resolvedMode, times, continuity: null };
  }

  if (resolvedMode === 'custom') {
    need(Array.isArray(times) && times.length >= 2 && times.length <= 24 &&
      times.every(t => Number.isFinite(t) && t >= 0 && t <= dur + 0.05),
      '自定义联系表须提供 2–24 个片长范围内的秒数');
    return { mode: resolvedMode, times: times.map(safeT), continuity: null };
  }

  if (resolvedMode === 'overview') {
    const n = Number(count ?? 12);
    need(Number.isInteger(n) && n >= 2 && n <= 24, 'overview 帧数 count 须为 2–24 的整数');
    const pts = Array.from({ length: n }, (_, i) => safeT(((i + 0.5) / n) * dur));
    return { mode: resolvedMode, times: dedupe(pts), continuity: null };
  }

  if (resolvedMode === 'overlay_seams') {
    const continuity = analyzeMotionOverlayContinuity(overlays, dur, clips);
    const base = continuity.seamPoints.length
      ? continuity.seamPoints
      : [safeT(0.05), safeT(dur * 0.5), safeT(dur - 0.1)];
    const expanded = [];
    for (const pt of base) {
      if (spread > 0 && pt > 0.1 && pt < dur - 0.15) {
        expanded.push(pt - spread, pt, pt + spread);
      } else {
        expanded.push(pt);
      }
    }
    let pts = dedupe(expanded);
    if (pts.length < 2) pts = dedupe([0.05, dur - 0.1]);
    if (pts.length > 24) pts = pts.slice(0, 24);
    return { mode: resolvedMode, times: pts, continuity };
  }

  // clip_seams
  const pts = [0.05];
  let cursor = 0;
  for (let i = 0; i < (clips ?? []).length; i++) {
    const c = clips[i];
    const len = Math.max(0, (Number(c.end) - Number(c.start)) / (Number(c.speed) || 1));
    cursor += len;
    if (i < clips.length - 1 && cursor < dur) {
      if (spread > 0) pts.push(cursor - spread, cursor, cursor + spread);
      else pts.push(cursor);
    }
  }
  pts.push(dur - 0.1);
  let out = dedupe(pts);
  if (out.length < 2) out = dedupe([0.05, dur - 0.1]);
  if (out.length > 24) out = out.slice(0, 24);
  return { mode: resolvedMode, times: out, continuity: null };
}

/**
 * Extract requested timestamps from a video/output file and stitch into one JPEG contact sheet.
 */
export async function buildEditContactSheet({
  project,
  item,
  file,
  plan,
  spec = {},
  safeAreaOverride,
  signal
}) {
  const info = await probe(file, { signal, step: 'contact_sheet' });
  need(info.video && info.video.duration > 0, '目标文件缺少有效视频轨道');
  const duration = info.video.duration;
  const srcW = Math.max(2, info.video.width || 720);
  const srcH = Math.max(2, info.video.height || 1280);

  const selected = selectContactSheetTimes({
    mode: spec.mode,
    duration,
    times: spec.times,
    count: spec.count,
    overlays: plan?.motionOverlays ?? [],
    clips: plan?.clips ?? [],
    seamSpread: spec.seamSpread
  });

  const times = selected.times;
  const count = times.length;
  const mobile = selected.mode === 'mobile_readability';
  if (mobile) {
    need(spec.showSafeArea == null || typeof spec.showSafeArea === 'boolean', 'showSafeArea 须为布尔值');
    need(spec.deliveryProfile == null || (typeof spec.deliveryProfile === 'string' &&
      Object.hasOwn(DELIVERY_PROFILES, spec.deliveryProfile)), '未知的 deliveryProfile');
  }
  const rules = mobile && craftRules({ width: srcW, height: srcH,
    deliveryProfile: spec.deliveryProfile ?? project.policy?.('planDefaults')?.deliveryProfile,
    captions: Boolean(plan?.subtitle) });
  if (safeAreaOverride) {
    const {top,bottom,left,right} = safeAreaOverride;
    need([top,bottom,left,right].every(v=>Number.isFinite(v) && v>=0) && top+bottom<1 && left+right<1,'安全区比例无效');
  }
  const safeArea = mobile && spec.showSafeArea !== false ? safeAreaOverride ?? rules.safeArea : null;
  const defaultCols = mobile ? 3 : count <= 3 ? count : count <= 12 ? 4 : 6;
  const cols = spec.columns == null ? defaultCols : Number(spec.columns);
  need(Number.isInteger(cols) && cols >= 1 && cols <= 8, '联系表列数 columns 须为 1–8 的整数');
  const effectiveCols = Math.min(count, cols);
  const rows = Math.ceil(count / effectiveCols);

  const rawTw = spec.tileWidth == null ? (mobile ? rules.mobileWidth : 300) : Number(spec.tileWidth);
  need(Number.isFinite(rawTw) && rawTw >= 160 && rawTw <= 480, '单格宽度 tileWidth 须在 160–480 像素之间');
  const tw = Math.round(rawTw / 2) * 2;
  const th = Math.max(96, Math.min(640, Math.round((tw * srcH / srcW) / 2) * 2));

  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  need(stat?.isFile(), '目标视频文件不存在', 'NOT_FOUND');
  const key = createHash('sha256').update(JSON.stringify([
    'edit-sheet-v1', item.id, stat.size, Math.round(stat.mtimeMs),
    times, effectiveCols, tw, th, ...(mobile ? [selected.mode, safeArea] : [])
  ])).digest('hex').slice(0, 20);

  const relative = `.openbacklot/cache/sheets/${key}.jpg`;
  const outPath = path.join(project.root, relative);
  const cachedStat = fs.lstatSync(outPath, { throwIfNoEntry: false });
  if (cachedStat?.isFile() && cachedStat.size > 0) {
    return {
      contactSheet: {
        id: item.id,
        mode: selected.mode,
        path: outPath,
        cached: true,
        width: effectiveCols * tw + Math.max(0, effectiveCols - 1) * 4,
        height: rows * th + Math.max(0, rows - 1) * 4,
        columns: effectiveCols,
        rows,
        count,
        tileWidth: tw,
        tileHeight: th,
        ...(mobile && { safeArea }),
        times,
        ...(selected.continuity && { continuity: selected.continuity })
      }
    };
  }

  const box = safeArea
    ? `,drawbox=x=iw*${safeArea.left}:y=ih*${safeArea.top}:w=iw*${1-safeArea.left-safeArea.right}:h=ih*${1-safeArea.top-safeArea.bottom}:color=yellow@0.65:t=2`
    : '';
  const tmpDir = fs.mkdtempSync(path.join(project.root, '.openbacklot', 'sheet-tmp-'));
  try {
    const framePaths = [];
    for (let i = 0; i < times.length; i++) {
      signal?.throwIfAborted();
      const frameFile = path.join(tmpDir, `f_${String(i).padStart(2, '0')}.jpg`);
      await run('ffmpeg', [
        '-nostdin', '-v', 'error', '-y',
        '-ss', times[i].toFixed(3),
        '-i', file,
        '-frames:v', '1',
        '-vf', `scale=${tw}:${th}:force_original_aspect_ratio=decrease,pad=${tw}:${th}:(ow-iw)/2:(oh-ih)/2:color=black${box}`,
        '-q:v', '3',
        frameFile
      ], { signal, step: 'contact_sheet', timeoutMs: 30_000 });
      need(fs.existsSync(frameFile), `未能在 ${times[i]}s 处抽取有效画面`);
      framePaths.push(frameFile);
    }

    const stitchInputs = framePaths.flatMap(fp => ['-i', fp]);
    const concatStreams = framePaths.map((_, i) => `[${i}:v]`).join('');
    const filter = `${concatStreams}concat=n=${framePaths.length}:v=1:a=0,tile=${effectiveCols}x${rows}:padding=4:color=black[out]`;
    const sheetTmp = path.join(tmpDir, 'sheet.jpg');
    await run('ffmpeg', [
      '-nostdin', '-v', 'error', '-y',
      ...stitchInputs,
      '-filter_complex', filter,
      '-map', '[out]',
      '-frames:v', '1',
      '-q:v', '3',
      sheetTmp
    ], { signal, step: 'contact_sheet', timeoutMs: 45_000 });
    need(fs.existsSync(sheetTmp), '拼接联系表失败');

    const bytes = fs.readFileSync(sheetTmp);
    project.writeDerived(relative, bytes);
    const outInfo = await probe(outPath, { signal, step: 'contact_sheet' }).catch(() => null);
    return {
      contactSheet: {
        id: item.id,
        mode: selected.mode,
        path: outPath,
        cached: false,
        width: outInfo?.video?.width ?? (effectiveCols * tw + Math.max(0, effectiveCols - 1) * 4),
        height: outInfo?.video?.height ?? (rows * th + Math.max(0, rows - 1) * 4),
        columns: effectiveCols,
        rows,
        count,
        tileWidth: tw,
        tileHeight: th,
        ...(mobile && { safeArea }),
        times,
        ...(selected.continuity && { continuity: selected.continuity })
      }
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
