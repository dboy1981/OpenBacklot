// 本地 FFmpeg 微创修补：对已有镜头或合成视频做零模型费用的裁边、删段、调速、数字推镜与尾端色差拉回。
import fs from 'node:fs';
import path from 'node:path';
import { run, probe, measureImage, MediaError } from './tools.js';
import { parseSrtCues, stamp } from './compose.js';
import { analyzeClipBlackBars, buildCropBarsFilter } from './nano-qc.js';
import { alignFilters, normalizeAlign } from './take-join.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

let encoder = null;
export async function videoEncoder(signal) {
  if (!encoder) {
    const list = (await run('ffmpeg', ['-hide_banner', '-encoders'], { step: 'check_tools', signal, timeoutMs: 20_000 })).stdout.toString();
    encoder = list.includes(' libx264 ') ? 'libx264' : list.includes(' h264_videotoolbox ') ? 'h264_videotoolbox' : 'mpeg4';
  }
  if (encoder === 'libx264') return ['-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-pix_fmt', 'yuv420p'];
  if (encoder === 'h264_videotoolbox') return ['-c:v', 'h264_videotoolbox', '-b:v', '4M', '-pix_fmt', 'yuv420p'];
  return ['-c:v', 'mpeg4', '-q:v', '3', '-pix_fmt', 'yuv420p'];
}

async function sampleSignalStats(file, atSeconds, { signal, step }) {
  const args = ['-hide_banner', '-v', 'error'];
  if (atSeconds > 0) args.push('-ss', atSeconds.toFixed(3));
  args.push('-i', file, '-frames:v', '1', '-vf', 'scale=320:-2,signalstats,metadata=mode=print:file=-', '-f', 'null', '-');
  const { stdout } = await run('ffmpeg', args, { step, signal, timeoutMs: 30_000 });
  const text = stdout.toString('utf8');
  const get = key => {
    const m = new RegExp(`lavfi\\.signalstats\\.${key}=([-\\d.]+)`).exec(text);
    return m ? Number(m[1]) : null;
  };
  return { y: get('YAVG'), u: get('UAVG'), v: get('VAVG'), sat: get('SATAVG') };
}

function normalizeCutAndKeep(rawDuration, headCut, tailCut, rawCutRanges) {
  const start = clamp(headCut, 0, rawDuration);
  const end = clamp(rawDuration - tailCut, start, rawDuration);
  const edgeTrimmed = start > 0.001 || end < rawDuration - 0.001;
  const rawCuts = Array.isArray(rawCutRanges)
    ? rawCutRanges
        .map(r => ({ start: clamp(num(r?.start, NaN), start, end), end: clamp(num(r?.end, NaN), start, end) }))
        .filter(r => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end - r.start > 0.02)
        .sort((a, b) => a.start - b.start)
    : [];
  const mergedCuts = [];
  for (const r of rawCuts) {
    const last = mergedCuts.at(-1);
    if (last && r.start <= last.end + 0.02) last.end = Math.max(last.end, r.end);
    else mergedCuts.push({ ...r });
  }
  const keepSegments = [];
  let cursor = start;
  for (const cut of mergedCuts) {
    if (cut.start - cursor > 0.02) keepSegments.push({ start: cursor, end: cut.start });
    cursor = Math.max(cursor, cut.end);
  }
  if (end - cursor > 0.02) keepSegments.push({ start: cursor, end });
  const keptDuration = keepSegments.reduce((sum, s) => sum + (s.end - s.start), 0);
  return {
    start,
    end,
    edgeTrimmed,
    cutRanges: mergedCuts.map(c => ({ start: Number(c.start.toFixed(3)), end: Number(c.end.toFixed(3)) })),
    keepSegments,
    keptDuration
  };
}

function buildAtempoChain(speed) {
  const filters = [];
  let rem = speed;
  while (rem > 2.0) {
    filters.push('atempo=2.0');
    rem /= 2.0;
  }
  while (rem < 0.5) {
    filters.push('atempo=0.5');
    rem /= 0.5;
  }
  filters.push(`atempo=${rem.toFixed(6)}`);
  return filters.join(',');
}

/**
 * 对视频进行本地 FFmpeg 局部修补并输出 MP4 文件。
 * 支持：headCut / tailCut（切首尾坏帧）、cutRanges（删掉中间指定片段）、speed（播放倍速）、zoomEnd/zoomStart/focusX/focusY（数字微推）、colorAnchor（尾端色偏拉回）、sharpen（轻锐化）、audioShift（音画口型微移拉齐）。
 */
export async function repairTakeLocal({ input, output, operations = {}, signal, step = 'local_repair', allowIdentity = false }) {
  if (!input || !output) throw new MediaError('INPUT_INVALID', '缺少输入或输出路径', { step });
  const info = await probe(input, { step, signal });
  if (!info.video) throw new MediaError('INPUT_INVALID', '镜头视频里没有画面', { step });
  const rawDuration = info.video.duration ?? info.duration;
  if (!Number.isFinite(rawDuration) || rawDuration <= 0.4) {
    throw new MediaError('INPUT_INVALID', '视频时长过短，无法局部修补', { step });
  }

  const headCut = Math.max(0, num(operations.headCut, 0));
  const tailCut = Math.max(0, num(operations.tailCut, 0));
  const { start, end, edgeTrimmed, cutRanges, keepSegments, keptDuration } = normalizeCutAndKeep(
    rawDuration, headCut, tailCut, operations.cutRanges
  );
  if (keepSegments.length === 0 || keptDuration < 0.4) {
    throw new MediaError('INPUT_INVALID', `裁切后仅剩 ${keptDuration.toFixed(2)} 秒，至少需保留 0.4 秒画面`, { step });
  }

  const speed = clamp(num(operations.speed, 1), 0.25, 4.0);
  const hasSpeed = Math.abs(speed - 1) > 0.005;
  const outDuration = keptDuration / speed;
  if (outDuration < 0.4) {
    throw new MediaError('INPUT_INVALID', `剪辑调速后仅剩 ${outDuration.toFixed(2)} 秒，至少需保留 0.4 秒画面`, { step });
  }

  const zoomStart = clamp(num(operations.zoomStart, 1), 1, 1.8);
  const zoomEnd = operations.zoomEnd != null ? clamp(num(operations.zoomEnd, 1), 1, 1.8) : 1;
  const hasZoom = Math.abs(zoomEnd - 1) > 0.005 || Math.abs(zoomStart - 1) > 0.005;
  const focusX = clamp(num(operations.focusX, 0.5), 0, 1);
  const focusY = clamp(num(operations.focusY, 0.5), 0, 1);

  const colorAnchorOpt = operations.colorAnchor;
  const doColorAnchor = Boolean(colorAnchorOpt);
  const anchorAt = colorAnchorOpt && typeof colorAnchorOpt === 'object' ? clamp(num(colorAnchorOpt.anchorSeconds, start), 0, Math.max(0, rawDuration - 0.1)) : start;
  const colorStrength = colorAnchorOpt && typeof colorAnchorOpt === 'object' ? clamp(num(colorAnchorOpt.strength, 1), 0.1, 1) : 1;

  const sharpenAmount = operations.sharpen === true ? 0.2 : clamp(num(operations.sharpen, 0), 0, 0.5);

  const audioShift = operations.audioShift != null ? clamp(num(operations.audioShift, 0), -5, 5) : 0;
  const hasAudioShift = Boolean(info.audio) && Math.abs(audioShift) > 0.005;

  const applied = [];
  if (edgeTrimmed) applied.push({ op: 'trim_edges', headCut: Number(headCut.toFixed(3)), tailCut: Number(tailCut.toFixed(3)), duration: Number(keptDuration.toFixed(3)) });
  if (cutRanges.length) applied.push({ op: 'cut_ranges', cutRanges, keptDuration: Number(keptDuration.toFixed(3)) });
  if (hasSpeed) applied.push({ op: 'speed', speed: Number(speed.toFixed(3)), duration: Number(outDuration.toFixed(3)) });
  if (hasAudioShift) applied.push({ op: 'audio_shift', audioShift: Number(audioShift.toFixed(3)) });

  let colorDrift = null;
  let colorFilter = null;
  if (doColorAnchor) {
    const tailProbeAt = Math.max(start, (keepSegments.at(-1)?.end ?? end) - 0.12);
    const [openStats, tailStats] = await Promise.all([
      sampleSignalStats(input, anchorAt, { signal, step }),
      sampleSignalStats(input, tailProbeAt, { signal, step })
    ]);
    if (openStats.y != null && tailStats.y != null) {
      const dY = (openStats.y - tailStats.y) * colorStrength;
      const dU = ((openStats.u ?? 128) - (tailStats.u ?? 128)) * colorStrength;
      const dV = ((openStats.v ?? 128) - (tailStats.v ?? 128)) * colorStrength;
      colorDrift = {
        anchorY: Number(openStats.y.toFixed(2)),
        tailY: Number(tailStats.y.toFixed(2)),
        deltaY: Number(dY.toFixed(2)),
        deltaU: Number(dU.toFixed(2)),
        deltaV: Number(dV.toFixed(2))
      };
      if (Math.abs(dY) > 1.2 || Math.abs(dU) > 1.2 || Math.abs(dV) > 1.2) {
        const brightness = clamp(dY / 219, -0.25, 0.25);
        const bm = clamp(dU / 112, -0.3, 0.3);
        const rm = clamp(dV / 112, -0.3, 0.3);
        const gm = clamp(-(bm + rm) * 0.35, -0.2, 0.2);
        colorFilter = `eq=brightness=${brightness.toFixed(4)},colorbalance=rm=${rm.toFixed(4)}:gm=${gm.toFixed(4)}:bm=${bm.toFixed(4)}`;
        applied.push({ op: 'color_anchor', anchorSeconds: Number(anchorAt.toFixed(2)), ...colorDrift });
      }
    }
  }

  const width = Math.max(2, Math.floor((info.video.width || 720) / 2) * 2);
  const height = Math.max(2, Math.floor((info.video.height || 1280) / 2) * 2);

  let cropBarsFilter = null;
  if (operations.cropBars === true) {
    const { blackBars } = await analyzeClipBlackBars(input, { width: info.video.width, height: info.video.height, signal, step });
    if (blackBars) {
      cropBarsFilter = buildCropBarsFilter(blackBars, width, height);
      if (cropBarsFilter) applied.push({ op: 'crop_bars', kind: blackBars.kind, crop: blackBars.crop, share: blackBars.share });
    }
  }

  const trimActive = edgeTrimmed || cutRanges.length > 0;
  if (!allowIdentity && !trimActive && !hasSpeed && !hasZoom && !colorFilter && !cropBarsFilter && sharpenAmount <= 0 && !hasAudioShift) {
    throw new MediaError('INPUT_INVALID', '未指定有效的修补参数，或原片尾端色差/黑边在正常范围内无需修正', { step, colorDrift });
  }

  const fps = Math.max(12, Math.min(60, Math.round(info.video.fps || 24)));
  const totalFrames = Math.max(2, Math.round(outDuration * fps));

  const filterParts = [];
  let videoIn = '0:v';
  if (keepSegments.length > 1) {
    const segLabels = [];
    keepSegments.forEach((seg, idx) => {
      filterParts.push(`[0:v]trim=start=${seg.start.toFixed(3)}:end=${seg.end.toFixed(3)},setpts=PTS-STARTPTS[vs${idx}]`);
      segLabels.push(`[vs${idx}]`);
    });
    filterParts.push(`${segLabels.join('')}concat=n=${keepSegments.length}:v=1:a=0[vcut]`);
    videoIn = 'vcut';
  }

  const vChain = [];
  if (keepSegments.length === 1 && trimActive) {
    const seg = keepSegments[0];
    vChain.push(`trim=start=${seg.start.toFixed(3)}:end=${seg.end.toFixed(3)}`, 'setpts=PTS-STARTPTS');
  }
  if (cropBarsFilter) {
    vChain.push(cropBarsFilter);
  }
  if (hasSpeed) {
    vChain.push(`setpts=(PTS-STARTPTS)/${speed.toFixed(6)}`, `fps=${fps}`);
  }
  if (hasZoom) {
    const zDelta = zoomEnd - zoomStart;
    const zExpr = Math.abs(zDelta) < 0.001
      ? zoomEnd.toFixed(4)
      : `${zoomStart.toFixed(4)}+(${zDelta.toFixed(4)})*min(1\\,max(0\\,(in-1)/${Math.max(1, totalFrames - 1)}))`;
    vChain.push(`zoompan=z='${zExpr}':x='(iw-iw/zoom)*${focusX.toFixed(3)}':y='(ih-ih/zoom)*${focusY.toFixed(3)}':d=1:s=${width}x${height}:fps=${fps}`);
    applied.push({ op: 'digital_push', zoomStart, zoomEnd, focusX, focusY });
  }
  if (sharpenAmount > 0) {
    vChain.push(`cas=strength=${sharpenAmount.toFixed(2)}`);
    applied.push({ op: 'sharpen', strength: sharpenAmount });
  }
  vChain.push('setsar=1', 'format=yuv420p');

  if (colorFilter) {
    const prefix = vChain.join(',');
    const durStr = outDuration.toFixed(3);
    filterParts.push(`[${videoIn}]${prefix},split=2[ca][cb]`, `[cb]${colorFilter}[cbc]`, `[ca][cbc]blend=all_expr='A*(1-min(1,T/${durStr}))+B*min(1,T/${durStr})'[v]`);
  } else {
    filterParts.push(`[${videoIn}]${vChain.join(',')}[v]`);
  }

  const maps = ['-map', '[v]'];
  if (info.audio) {
    let audioIn = '0:a';
    if (keepSegments.length > 1) {
      const aLabels = [];
      keepSegments.forEach((seg, idx) => {
        filterParts.push(`[0:a]atrim=start=${seg.start.toFixed(3)}:end=${seg.end.toFixed(3)},asetpts=PTS-STARTPTS[as${idx}]`);
        aLabels.push(`[as${idx}]`);
      });
      filterParts.push(`${aLabels.join('')}concat=n=${keepSegments.length}:v=0:a=1[acut]`);
      audioIn = 'acut';
    }
    const aChain = [];
    if (keepSegments.length === 1 && trimActive) {
      const seg = keepSegments[0];
      aChain.push(`atrim=start=${seg.start.toFixed(3)}:end=${seg.end.toFixed(3)}`, 'asetpts=PTS-STARTPTS');
    }
    if (hasSpeed) {
      aChain.push(buildAtempoChain(speed), 'asetpts=PTS-STARTPTS');
    }
    if (hasAudioShift) {
      if (audioShift > 0.005) {
        aChain.push(`adelay=${Math.round(audioShift * 1000)}:all=1`, 'apad', `atrim=0:${outDuration.toFixed(3)}`);
      } else {
        aChain.push(`atrim=start=${Math.abs(audioShift).toFixed(3)}`, 'asetpts=PTS-STARTPTS', 'apad', `atrim=0:${outDuration.toFixed(3)}`);
      }
    }
    filterParts.push(`[${audioIn}]${aChain.length ? aChain.join(',') : 'anull'}[a]`);
    maps.push('-map', '[a]', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2');
  }
  const filterComplex = filterParts.join(';');

  fs.mkdirSync(path.dirname(output), { recursive: true });
  const part = output + '.part.mp4';
  fs.rmSync(part, { force: true });
  try {
    await run('ffmpeg', [
      '-y', '-v', 'error', '-i', input,
      '-filter_complex', filterComplex,
      ...maps,
      ...(await videoEncoder(signal)),
      '-r', String(fps),
      '-movflags', '+faststart',
      part
    ], { step, signal });
    fs.renameSync(part, output);
    const outInfo = await probe(output, { step, signal });
    return {
      output,
      duration: outInfo.video?.duration ?? outInfo.duration ?? outDuration,
      width: outInfo.video?.width ?? width,
      height: outInfo.video?.height ?? height,
      size: outInfo.size ?? fs.statSync(output).size,
      applied,
      colorDrift,
      keepSegments: keepSegments.map(s => ({ start: Number(s.start.toFixed(3)), end: Number(s.end.toFixed(3)) })),
      speed: Number(speed.toFixed(3))
    };
  } finally {
    fs.rmSync(part, { force: true });
  }
}

function retimeIntervals(items, keepSegments, speed = 1) {
  if (!Array.isArray(items) || !items.length || !Array.isArray(keepSegments) || !keepSegments.length) return [];
  const spd = Math.max(0.25, num(speed, 1));
  const out = [];
  let offset = 0;
  for (const seg of keepSegments) {
    const segLen = Math.max(0, seg.end - seg.start);
    for (const item of items) {
      const ovStart = Math.max(seg.start, num(item?.start, 0));
      const ovEnd = Math.min(seg.end, num(item?.end, 0));
      if (ovEnd - ovStart <= 0.04) continue;
      out.push({
        ...item,
        start: Number(((offset + (ovStart - seg.start)) / spd).toFixed(3)),
        end: Number(((offset + (ovEnd - seg.start)) / spd).toFixed(3))
      });
    }
    offset += segLen;
  }
  return out;
}

/**
 * 按剪辑后保留片段与调速倍率重算 SRT 字幕时间轴，自动剔除被剪掉区间的字幕。
 */
export function retimeSrtText(srtText, keepSegments, speed = 1) {
  const cues = parseSrtCues(srtText);
  if (!cues.length) return '';
  const mapped = retimeIntervals(cues, keepSegments, speed);
  const merged = [];
  for (const cue of mapped) {
    const prev = merged.at(-1);
    if (prev && prev.text === cue.text && Math.abs(cue.start - prev.end) <= 0.05) {
      prev.end = Math.max(prev.end, cue.end);
    } else {
      merged.push({ ...cue });
    }
  }
  return merged
    .map((c, idx) => `${idx + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`)
    .join('\n');
}

/**
 * 按剪辑保留片段与调速倍率重算整集合成 timeline 镜次区间。
 */
export function retimeTimeline(timeline, keepSegments, speed = 1) {
  const mapped = retimeIntervals(timeline, keepSegments, speed);
  const merged = [];
  for (const entry of mapped) {
    const prev = merged.at(-1);
    if (prev && prev.id === entry.id && prev.seq === entry.seq && Math.abs(entry.start - prev.end) <= 0.05) {
      prev.end = Math.max(prev.end, entry.end);
    } else {
      merged.push({ ...entry });
    }
  }
  return merged;
}

/**
 * 单次 FFmpeg 抽帧拼接横向胶片条缩略图（JPEG sprite），供专业时间线拖动预览。
 */
export async function extractFilmstrip({ input, output, count = 20, tileWidth = 108, signal, step = 'frames' }) {
  if (!input || !output) throw new MediaError('INPUT_INVALID', '缺少输入或输出路径', { step });
  const info = await probe(input, { step, signal });
  if (!info.video) throw new MediaError('INPUT_INVALID', '视频文件里没有画面', { step });
  const duration = Math.max(0.2, num(info.video.duration ?? info.duration, 1));
  const fps = clamp(num(info.video.fps, 24), 1, 120);
  const srcW = Math.max(2, info.video.width || 720);
  const srcH = Math.max(2, info.video.height || 1280);
  const n = Math.round(clamp(num(count, 20), 4, 40));
  const tw = Math.max(48, Math.round(clamp(num(tileWidth, 108), 48, 240) / 2) * 2);
  const th = Math.max(48, Math.min(220, Math.round((tw * srcH / srcW) / 2) * 2));
  const sampleFps = n / Math.max(0.15, duration * 0.985);

  fs.mkdirSync(path.dirname(output), { recursive: true });
  const part = output + '.part.jpg';
  fs.rmSync(part, { force: true });
  try {
    await run('ffmpeg', [
      '-y', '-v', 'error', '-i', input,
      '-vf', `fps=${sampleFps.toFixed(6)},scale=${tw}:${th}:force_original_aspect_ratio=decrease,pad=${tw}:${th}:(ow-iw)/2:(oh-ih)/2:color=black,tile=${n}x1`,
      '-frames:v', '1', '-q:v', '4', part
    ], { step, signal, timeoutMs: 60_000 });
    if (!fs.existsSync(part)) throw new MediaError('TOOL_FAILED', '未能生成时间线缩略图条', { step });
    fs.renameSync(part, output);
    return {
      path: output,
      mime: 'image/jpeg',
      size: fs.statSync(output).size,
      duration,
      fps,
      width: srcW,
      height: srcH,
      count: n,
      tileWidth: tw,
      tileHeight: th
    };
  } finally {
    fs.rmSync(part, { force: true });
  }
}

/**
 * 将已抽取的多张审片单帧拼成一张低体积 JPEG 接触表，单次 Read 即可看全镜动作，大幅减少视觉 Token。
 */
export async function buildFramesContactSheet({ frames = [], output, columns = 4, tileWidth = 300, quality = 4, signal, step = 'frames' }) {
  const valid = (Array.isArray(frames) ? frames : []).filter(f => f?.path && fs.existsSync(f.path));
  if (valid.length < 2 || !output) return null;
  const cols = Math.min(valid.length, Math.max(2, Math.round(num(columns, 4))));
  const rows = Math.ceil(valid.length / cols);
  let srcW = 360, srcH = 630;
  try {
    const first = await probe(valid[0].path, { step, signal });
    if (first.video?.width && first.video?.height) { srcW = first.video.width; srcH = first.video.height; }
  } catch {}
  const tw = Math.max(96, Math.round(clamp(num(tileWidth, 300), 96, 480) / 2) * 2);
  const th = Math.max(96, Math.min(640, Math.round((tw * srcH / srcW) / 2) * 2));
  const q = Math.round(clamp(num(quality, 4), 2, 12));

  fs.mkdirSync(path.dirname(output), { recursive: true });
  const part = output + '.part.jpg';
  fs.rmSync(part, { force: true });
  try {
    const inputs = [];
    const graph = [];
    const labels = [];
    for (let i = 0; i < valid.length; i++) {
      inputs.push('-i', valid[i].path);
      graph.push(`[${i}:v]scale=${tw}:${th}:force_original_aspect_ratio=decrease,pad=${tw}:${th}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1[v${i}]`);
      labels.push(`[v${i}]`);
    }
    graph.push(`${labels.join('')}concat=n=${valid.length}:v=1:a=0,tile=${cols}x${rows}:padding=4:color=black[out]`);
    await run('ffmpeg', [
      '-y', '-v', 'error', ...inputs,
      '-filter_complex', graph.join(';'),
      '-map', '[out]', '-frames:v', '1', '-q:v', String(q), part
    ], { step, signal, timeoutMs: 45_000 });
    if (!fs.existsSync(part)) return null;
    fs.renameSync(part, output);
    return {
      path: output,
      mime: 'image/jpeg',
      size: fs.statSync(output).size,
      columns: cols,
      rows,
      count: valid.length,
      tileWidth: tw,
      tileHeight: th,
      times: valid.map(f => f.time)
    };
  } finally {
    fs.rmSync(part, { force: true });
  }
}

/**
 * 从视频直接生成低体积网格 JPEG 接触表（用于匿名观众整片速览，无需调用方写脚本反复抽帧）。
 */
export async function buildVideoContactSheet({ input, output, fps = 1, maxFrames = 48, columns = 6, tileWidth = 240, quality = 4, signal, step = 'frames' }) {
  if (!input || !output) throw new MediaError('INPUT_INVALID', '缺少输入或输出路径', { step });
  const info = await probe(input, { step, signal });
  if (!info.video) throw new MediaError('INPUT_INVALID', '视频文件里没有画面', { step });
  const duration = Math.max(0.2, num(info.video.duration ?? info.duration, 1));
  const srcW = Math.max(2, info.video.width || 720);
  const srcH = Math.max(2, info.video.height || 1280);
  const wantFps = clamp(num(fps, 1), 0.2, 4);
  const limit = Math.round(clamp(num(maxFrames, 48), 4, 72));
  const count = Math.max(2, Math.min(limit, Math.max(2, Math.round(duration * wantFps))));
  const effectiveFps = count / Math.max(0.2, duration);
  const cols = Math.min(count, Math.max(2, Math.round(num(columns, 6))));
  const rows = Math.ceil(count / cols);
  const tw = Math.max(96, Math.round(clamp(num(tileWidth, 240), 96, 360) / 2) * 2);
  const th = Math.max(96, Math.min(480, Math.round((tw * srcH / srcW) / 2) * 2));
  const q = Math.round(clamp(num(quality, 4), 2, 12));

  fs.mkdirSync(path.dirname(output), { recursive: true });
  const part = output + '.part.jpg';
  fs.rmSync(part, { force: true });
  try {
    await run('ffmpeg', [
      '-y', '-v', 'error', '-i', input,
      '-vf', `fps=${effectiveFps.toFixed(6)},scale=${tw}:${th}:force_original_aspect_ratio=decrease,pad=${tw}:${th}:(ow-iw)/2:(oh-ih)/2:color=black,tile=${cols}x${rows}:padding=4:color=black`,
      '-frames:v', '1', '-q:v', String(q), part
    ], { step, signal, timeoutMs: 60_000 });
    if (!fs.existsSync(part)) return null;
    fs.renameSync(part, output);
    const times = Array.from({ length: count }, (_, i) => Number(((i + 0.5) / effectiveFps).toFixed(2))).filter(t => t <= duration + 0.1);
    return {
      path: output,
      mime: 'image/jpeg',
      size: fs.statSync(output).size,
      duration: Number(duration.toFixed(3)),
      fps: Number(effectiveFps.toFixed(3)),
      columns: cols,
      rows,
      count,
      tileWidth: tw,
      tileHeight: th,
      times
    };
  } finally {
    fs.rmSync(part, { force: true });
  }
}

/**
 * Tim J. Smith AToCC 动作中切点（Cut-on-Action）：用本机 FFmpeg 提取逐帧动势能量曲线。
 */
export async function measureMotionCurve(file, { fps = 8, signal, step = 'motion_curve' } = {}) {
  const sampleFps = clamp(Math.round(Number(fps) || 8), 4, 24);
  const res = await run('ffmpeg', [
    '-hide_banner', '-v', 'error', '-i', file,
    '-vf', `fps=${sampleFps},scale=160:-2,format=gray,tblend=all_mode=difference,signalstats,metadata=mode=print:file=-`,
    '-f', 'null', '-'
  ], { step, signal, timeoutMs: 30_000 });
  const text = res.stdout.toString('utf8');
  const yAvgs = [...text.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)].map(m => Number(m[1]));
  if (!yAvgs.length) return { fps: sampleFps, samples: [], meanEnergy: 0, peakEnergy: 0, peakTime: 0 };
  const samples = yAvgs.map((energy, i) => ({
    t: Number(((i + 0.5) / sampleFps).toFixed(3)),
    energy: Number(energy.toFixed(3))
  }));
  // 首帧 tblend 差分无效，统计跳过第 0 帧
  const valid = samples.length > 1 ? samples.slice(1) : samples;
  const meanEnergy = Number((valid.reduce((s, x) => s + x.energy, 0) / valid.length).toFixed(3));
  const peak = valid.reduce((best, cur) => (cur.energy > best.energy ? cur : best), valid[0]);
  return { fps: sampleFps, samples: valid, meanEnergy, peakEnergy: peak.energy, peakTime: peak.t };
}

/**
 * 基于 Tim J. Smith AToCC（剪辑盲视发生在动势峰值中段），在无对白动作镜中寻优出点/入点。
 */
export function findCutOnActionWindow(motionCurve, { duration = 0, start = 0, end = null, minKeepSec = 0.7, preferEntry = false } = {}) {
  const samples = Array.isArray(motionCurve?.samples) ? motionCurve.samples : [];
  const totalEnd = end != null ? end : duration;
  if (samples.length < 4 || totalEnd - start <= minKeepSec + 0.3) return null;
  const mean = Number(motionCurve.meanEnergy) || 0;
  if (mean < 0.15) return null;

  const inRange = samples.filter(s => s.t >= start + 0.1 && s.t <= totalEnd - 0.08);
  if (inRange.length < 3) return null;

  let nextStart = start;
  let nextEnd = totalEnd;
  const reasons = [];

  // 尾部动作峰值切出：在后半段找到显著动势峰（>= 1.4x 均值），于峰前/中段 0.08s 利落切出，避开站定泄气尾段
  const tailWindowStart = start + (totalEnd - start) * 0.52;
  const tailCandidates = inRange.filter(s => s.t >= tailWindowStart);
  if (tailCandidates.length) {
    const tailPeak = tailCandidates.reduce((best, cur) => (cur.energy > best.energy ? cur : best), tailCandidates[0]);
    const cutAt = clamp(tailPeak.t - 0.06, start + minKeepSec, totalEnd);
    if (tailPeak.energy >= Math.max(1.2, mean * 1.4) && totalEnd - cutAt >= 0.22 && cutAt - start >= minKeepSec) {
      nextEnd = Number(cutAt.toFixed(3));
      reasons.push(`动作中切点（AToCC）于 ${nextEnd.toFixed(2)}s 动势峰值切出`);
    }
  }

  // 可选入点起势对齐：跳过片头低动势滞留，直接切在动作启动瞬间
  if (preferEntry) {
    const headLimit = start + (nextEnd - start) * 0.35;
    const onset = inRange.find(s => s.t <= headLimit && s.energy >= Math.max(1.0, mean * 1.25));
    if (onset && onset.t - 0.08 > start + 0.22 && nextEnd - (onset.t - 0.08) >= minKeepSec) {
      nextStart = Number((onset.t - 0.08).toFixed(3));
      reasons.push(`动作起势入点（AToCC）对齐至 ${nextStart.toFixed(2)}s`);
    }
  }

  if (!reasons.length) return null;
  return { start: nextStart, end: nextEnd, reasons };
}

/**
 * 基于 measure() 检测报告与语音活动区间（speechRanges）计算自动气口/黑帧/冻帧裁切建议。
 * 支持可选 motionCurve + cutOnAction（Tim J. Smith AToCC 动作中切点寻优）。
 * 保证永不截断有效对白且保留时长不低于 minKeepSec。
 */
export function computeAutoTrim(measureReport, {
  hasLine = false,
  targetDuration = null,
  speechRanges = null,
  motionCurve = null,
  cutOnAction = false,
  preferEntry = false,
  minKeepSec = 0.7,
  breathPadHead = 0.16,
  breathPadTail = 0.22
} = {}) {
  const dur = Math.max(0, num(measureReport?.video?.duration ?? measureReport?.duration, 0));
  if (dur <= minKeepSec + 0.1) {
    return { headCut: 0, tailCut: 0, start: 0, end: dur, limit: dur, trimmed: false, reasons: [] };
  }

  let start = 0;
  let end = dur;
  const reasons = [];

  const blacks = Array.isArray(measureReport?.video?.blackIntervals) ? measureReport.video.blackIntervals : [];
  const freezes = Array.isArray(measureReport?.video?.freezeIntervals) ? measureReport.video.freezeIntervals : [];
  const silences = Array.isArray(measureReport?.audio?.silences) ? measureReport.audio.silences : [];
  const speech = Array.isArray(speechRanges)
    ? speechRanges
        .map(r => ({ start: num(r?.start, NaN), end: num(r?.end, NaN) }))
        .filter(r => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start)
        .sort((a, b) => a.start - b.start)
    : [];

  // 1) 片头/片尾纯黑帧：直接切除
  for (const [bs, be] of blacks) {
    if (bs <= 0.12 && be > start && be < dur - minKeepSec) {
      start = Math.max(start, be);
      reasons.push(`切除片头黑帧 0–${be.toFixed(2)}s`);
    }
    if (be >= dur - 0.12 && bs < end && bs > start + minKeepSec) {
      end = Math.min(end, bs);
      reasons.push(`切除片尾黑帧 ${bs.toFixed(2)}–${dur.toFixed(2)}s`);
    }
  }

  // 2) 片头/片尾静止冻帧：最多保留 0.15s 缓冲，其余切除
  for (const [fs0, fe0] of freezes) {
    const flen = fe0 - fs0;
    if (flen < 0.35) continue;
    if (fs0 <= start + 0.15 && fe0 > start + 0.25 && fe0 - 0.15 < end - minKeepSec) {
      const nextStart = Math.max(start, fe0 - 0.15);
      if (nextStart - start > 0.08) {
        start = nextStart;
        reasons.push(`收紧片头冻帧至 ${start.toFixed(2)}s`);
      }
    }
    if (fe0 >= end - 0.15 && fs0 < end - 0.25 && fs0 + 0.15 > start + minKeepSec) {
      const nextEnd = Math.min(end, fs0 + 0.15);
      if (end - nextEnd > 0.08) {
        end = nextEnd;
        reasons.push(`收紧片尾冻帧至 ${end.toFixed(2)}s`);
      }
    }
  }

  // 3) 语音起止 / 首尾静音气口收紧
  if (speech.length) {
    const firstSpeech = speech[0].start;
    const lastSpeech = speech.at(-1).end;
    const safeHead = Math.max(0, firstSpeech - breathPadHead);
    const safeTail = Math.min(dur, lastSpeech + breathPadTail);
    if (safeHead - start > 0.2 && safeHead < end - minKeepSec) {
      start = safeHead;
      reasons.push(`按语音起点收紧片头气口至 ${start.toFixed(2)}s`);
    }
    if (end - safeTail > 0.25 && safeTail > start + minKeepSec) {
      end = safeTail;
      reasons.push(`按语音终点收紧片尾气口至 ${end.toFixed(2)}s`);
    }
  } else if (hasLine && silences.length) {
    for (const [ss, se] of silences) {
      const slen = se - ss;
      if (slen < 0.45) continue;
      if (ss <= start + 0.1 && se - breathPadHead > start + 0.15 && se - breathPadHead < end - minKeepSec) {
        start = Math.max(start, se - breathPadHead);
        reasons.push(`收紧片头静音气口至 ${start.toFixed(2)}s`);
      }
      if (se >= end - 0.1 && ss + breathPadTail < end - 0.2 && ss + breathPadTail > start + minKeepSec) {
        end = Math.min(end, ss + breathPadTail);
        reasons.push(`收紧片尾静音气口至 ${end.toFixed(2)}s`);
      }
    }
  } else if (!hasLine && Number(targetDuration) > 0 && end - start > Number(targetDuration) + 0.2) {
    const capped = Math.max(start + minKeepSec, start + Number(targetDuration));
    if (capped < end - 0.1) {
      end = capped;
      reasons.push(`无台词镜按目标时长收至 ${(end - start).toFixed(2)}s`);
    }
  }

  // 4) Tim J. Smith AToCC 动作中切点微调（仅对无对白动作镜生效）
  if (!hasLine && cutOnAction && motionCurve) {
    const coa = findCutOnActionWindow(motionCurve, { duration: dur, start, end, minKeepSec, preferEntry });
    if (coa) {
      start = coa.start;
      end = coa.end;
      reasons.push(...coa.reasons);
    }
  }

  // 安全保护：绝不裁切过头或侵占有效语音
  if (speech.length) {
    const speechFloor = Math.max(0, speech[0].start - 0.08);
    const speechCeil = Math.min(dur, speech.at(-1).end + 0.1);
    if (start > speechFloor) start = speechFloor;
    if (end < speechCeil) end = speechCeil;
  }
  if (end - start < minKeepSec) {
    start = 0;
    end = dur;
    reasons.length = 0;
  }

  start = Number(start.toFixed(3));
  end = Number(end.toFixed(3));
  const headCut = Number(start.toFixed(3));
  const tailCut = Number(Math.max(0, dur - end).toFixed(3));
  const limit = Number(Math.max(0.1, end - start).toFixed(3));
  return {
    headCut,
    tailCut,
    start,
    end,
    limit,
    trimmed: headCut > 0.04 || tailCut > 0.04,
    reasons
  };
}

/**
 * 采样镜头代表帧的亮度/色度/饱和度均值（用于同场跨镜色彩拉齐）。
 */
export async function measureShotColorProfile(file, { signal, step = 'color_profile' } = {}) {
  const info = await probe(file, { signal, step });
  if (!info.video) return null;
  const dur = num(info.video.duration ?? info.duration, 0);
  const points = dur > 0.8 ? [dur * 0.3, dur * 0.65] : [0];
  const samples = [];
  for (const pt of points) {
    try {
      const s = await sampleSignalStats(file, pt, { signal, step });
      if (s.y != null) samples.push(s);
    } catch {}
  }
  if (!samples.length) return null;
  const avg = key => {
    const vals = samples.map(s => s[key]).filter(v => v != null);
    return vals.length ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2)) : null;
  };
  return { y: avg('y'), u: avg('u'), v: avg('v'), sat: avg('sat') };
}

/**
 * 对比同场基准镜与当前镜的色彩均值，输出温和限幅的 eq/colorbalance 拉齐参数。
 */
export function computeColorMatch(anchorProfile, shotProfile, { strength = 0.72 } = {}) {
  if (!anchorProfile || !shotProfile || anchorProfile.y == null || shotProfile.y == null) {
    return { needed: false, brightness: 0, contrast: 1, saturation: 1, rm: 0, gm: 0, bm: 0 };
  }
  const s = clamp(Number(strength) || 0.72, 0.1, 1);
  const dY = anchorProfile.y - shotProfile.y;
  const dU = (anchorProfile.u ?? 128) - (shotProfile.u ?? 128);
  const dV = (anchorProfile.v ?? 128) - (shotProfile.v ?? 128);
  const dSat = (anchorProfile.sat ?? 20) - (shotProfile.sat ?? 20);
  const needed = Math.abs(dY) >= 5.0 || Math.abs(dU) >= 2.5 || Math.abs(dV) >= 2.5 || Math.abs(dSat) >= 8.0;
  if (!needed) {
    return {
      needed: false,
      deltaY: Number(dY.toFixed(2)),
      deltaU: Number(dU.toFixed(2)),
      deltaV: Number(dV.toFixed(2)),
      brightness: 0, contrast: 1, saturation: 1, rm: 0, gm: 0, bm: 0
    };
  }
  const brightness = clamp((dY / 219) * s, -0.08, 0.08);
  const bm = clamp((dU / 112) * s, -0.06, 0.06);
  const rm = clamp((dV / 112) * s, -0.06, 0.06);
  const gm = clamp(-(bm + rm) * 0.3, -0.04, 0.04);
  const satRatio = shotProfile.sat > 4 ? clamp(1 + ((dSat / Math.max(12, shotProfile.sat)) * 0.45 * s), 0.88, 1.12) : 1;
  return {
    needed: true,
    deltaY: Number(dY.toFixed(2)),
    deltaU: Number(dU.toFixed(2)),
    deltaV: Number(dV.toFixed(2)),
    brightness: Number(brightness.toFixed(4)),
    contrast: 1,
    saturation: Number(satRatio.toFixed(4)),
    rm: Number(rm.toFixed(4)),
    gm: Number(gm.toFixed(4)),
    bm: Number(bm.toFixed(4))
  };
}

/**
 * 跨版本拼镜（splice_takes）：将开场版前半段与结尾版后半段零模型费用拼接成一条新候选。
 * 支持可选 returnSeconds（中段借用结尾版后切回开场版）与 audioMode（follow_video / opening / ending）。
 * align 让结尾版在切点处与开场版的人物大小、位置和颜色对齐，再缓缓恢复自身构图（数值来自 take-join.js）。
 */
export async function spliceTakesLocal({
  openingFile,
  endingFile,
  cutSeconds,
  endingStart = null,
  returnSeconds = null,
  align = null,
  audioMode = 'follow_video',
  crossfadeAudioSec = 0.025,
  operations = {},
  output,
  signal,
  step = 'splice_takes'
}) {
  if (!openingFile || !endingFile || !output) {
    throw new MediaError('INPUT_INVALID', 'spliceTakes 需要 openingFile、endingFile 与 output', { step });
  }
  const [openInfo, endInfo] = await Promise.all([
    probe(openingFile, { step, signal }),
    probe(endingFile, { step, signal })
  ]);
  if (!openInfo.video || !endInfo.video) {
    throw new MediaError('INPUT_INVALID', '参与拼镜的素材必须都包含视频轨', { step });
  }
  const openDur = num(openInfo.video.duration ?? openInfo.duration, 0);
  const endDur = num(endInfo.video.duration ?? endInfo.duration, 0);
  const cut = num(cutSeconds, NaN);
  if (!Number.isFinite(cut) || cut < 0.2 || cut > openDur - 0.1) {
    throw new MediaError('INPUT_INVALID', `切点 cutSeconds (${cutSeconds}) 须在 0.2–${(openDur - 0.1).toFixed(2)} 秒之间`, { step });
  }
  const eStart = endingStart != null ? num(endingStart, cut) : Math.min(cut, Math.max(0, endDur - 0.4));
  if (!Number.isFinite(eStart) || eStart < 0 || eStart > endDur - 0.2) {
    throw new MediaError('INPUT_INVALID', `结尾版起切点 endingStart (${eStart}) 超出结尾版时长 ${endDur.toFixed(2)}s`, { step });
  }

  const width = Math.max(2, Math.floor((openInfo.video.width || 720) / 2) * 2);
  const height = Math.max(2, Math.floor((openInfo.video.height || 1280) / 2) * 2);
  const fps = clamp(Math.round(openInfo.video.fps || 24), 12, 60);
  const mode = ['follow_video', 'opening', 'ending'].includes(audioMode) ? audioMode : 'follow_video';
  const lineUp = normalizeAlign(align);
  if (lineUp && returnSeconds != null) {
    throw new MediaError('INPUT_INVALID', 'align 会让结尾版恢复自身构图，不能和切回点 returnSeconds 同时使用', { step });
  }

  const pieces = [];
  if (returnSeconds != null) {
    const ret = num(returnSeconds, NaN);
    if (!Number.isFinite(ret) || ret <= cut + 0.15 || ret > openDur - 0.15) {
      throw new MediaError('INPUT_INVALID', `切回点 returnSeconds (${returnSeconds}) 须大于 cutSeconds 且小于开场版时长`, { step });
    }
    const insertLen = ret - cut;
    const eEnd = Math.min(endDur, eStart + insertLen);
    if (eEnd - eStart < 0.15) {
      throw new MediaError('INPUT_INVALID', '结尾版可借用片段过短', { step });
    }
    pieces.push(
      { inputIdx: 0, start: 0, end: cut, hasAudio: Boolean(openInfo.audio), label: 'opening_head' },
      { inputIdx: 1, start: eStart, end: eEnd, hasAudio: Boolean(endInfo.audio), label: 'ending_insert' },
      { inputIdx: 0, start: ret, end: openDur, hasAudio: Boolean(openInfo.audio), label: 'opening_tail' }
    );
  } else {
    pieces.push(
      { inputIdx: 0, start: 0, end: cut, hasAudio: Boolean(openInfo.audio), label: 'opening_head' },
      { inputIdx: 1, start: eStart, end: endDur, hasAudio: Boolean(endInfo.audio), label: 'ending_tail' }
    );
  }

  const totalDur = pieces.reduce((sum, p) => sum + (p.end - p.start), 0);
  const graph = [];
  const vLabels = [];
  const scaleNorm = `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,fps=${fps},setsar=1,format=yuv420p`;

  pieces.forEach((p, idx) => {
    graph.push(`[${p.inputIdx}:v]trim=start=${p.start.toFixed(3)}:end=${p.end.toFixed(3)},setpts=PTS-STARTPTS,${scaleNorm}${p.inputIdx === 1 && lineUp ? ',' + [...alignFilters(lineUp, { fps }), 'format=yuv420p'].join(',') : ''}[sv${idx}]`);
    vLabels.push(`[sv${idx}]`);
  });
  graph.push(`${vLabels.join('')}concat=n=${pieces.length}:v=1:a=0[vout]`);

  let hasOutAudio = false;
  if (mode === 'opening' && openInfo.audio) {
    graph.push(`[0:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=${totalDur.toFixed(3)},atrim=duration=${totalDur.toFixed(3)}[aout]`);
    hasOutAudio = true;
  } else if (mode === 'ending' && endInfo.audio) {
    graph.push(`[1:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=${totalDur.toFixed(3)},atrim=duration=${totalDur.toFixed(3)}[aout]`);
    hasOutAudio = true;
  } else if (pieces.some(p => p.hasAudio)) {
    const aLabels = [];
    const cf = clamp(num(crossfadeAudioSec, 0.025), 0.005, 0.08);
    pieces.forEach((p, idx) => {
      const segDur = p.end - p.start;
      const f = Math.min(cf, segDur * 0.25);
      const fadeIn = idx > 0 ? `,afade=t=in:st=0:d=${f.toFixed(3)}` : '';
      const fadeOut = idx < pieces.length - 1 ? `,afade=t=out:st=${Math.max(0, segDur - f).toFixed(3)}:d=${f.toFixed(3)}` : '';
      if (p.hasAudio) {
        graph.push(`[${p.inputIdx}:a]atrim=start=${p.start.toFixed(3)}:end=${p.end.toFixed(3)},asetpts=PTS-STARTPTS,aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo${fadeIn}${fadeOut}[sa${idx}]`);
      } else {
        graph.push(`anullsrc=r=44100:cl=stereo,atrim=duration=${segDur.toFixed(3)}[sa${idx}]`);
      }
      aLabels.push(`[sa${idx}]`);
    });
    graph.push(`${aLabels.join('')}concat=n=${pieces.length}:v=0:a=1[aout]`);
    hasOutAudio = true;
  }

  fs.mkdirSync(path.dirname(output), { recursive: true });
  // 拼接点使用原始素材的时钟。裁切、变速和推镜使用拼完后的时间，避免前段变速改变接入点。
  // 组合剪辑仅在工作目录留下临时无损中间片，最后一步才压制交付视频。
  const postEdit = Boolean(operations.headCut || operations.tailCut || operations.cutRanges?.length ||
    Math.abs(num(operations.speed, 1) - 1) > 0.005 || operations.zoomStart > 1 || operations.zoomEnd > 1 ||
    operations.sharpen || operations.colorAnchor);
  const part = output + (postEdit ? '.splice.mkv' : '.part.mp4');
  fs.rmSync(part, { force: true });
  try {
    await run('ffmpeg', [
      '-y', '-v', 'error', '-i', openingFile, '-i', endingFile,
      '-filter_complex', graph.join(';'),
      '-map', '[vout]',
      ...(hasOutAudio ? ['-map', '[aout]', ...(postEdit ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'aac', '-b:a', '128k']), '-ar', '44100', '-ac', '2'] : ['-an']),
      ...(postEdit ? ['-c:v', 'ffv1'] : await videoEncoder(signal)),
      '-r', String(fps), '-t', totalDur.toFixed(3), ...(postEdit ? [] : ['-movflags', '+faststart']), part
    ], { step, signal });
    const edited = postEdit ? await repairTakeLocal({ input: part, output, operations, signal, step, allowIdentity: true }) : null;
    if (!edited) fs.renameSync(part, output);
    const outInfo = edited || await probe(output, { step, signal });
    return {
      output,
      duration: outInfo.video?.duration ?? outInfo.duration ?? totalDur,
      width: outInfo.video?.width ?? width,
      height: outInfo.video?.height ?? height,
      size: outInfo.size ?? fs.statSync(output).size,
      audioMode: mode,
      ...(edited ? { colorDrift: edited.colorDrift, keepSegments: edited.keepSegments, speed: edited.speed } : {}),
      segments: pieces.map(p => ({ source: p.inputIdx === 0 ? 'opening' : 'ending', start: Number(p.start.toFixed(3)), end: Number(p.end.toFixed(3)), label: p.label })),
      applied: [{ op: 'splice_takes', cutSeconds: Number(cut.toFixed(3)), endingStart: Number(eStart.toFixed(3)), ...(returnSeconds != null ? { returnSeconds: Number(Number(returnSeconds).toFixed(3)) } : {}), ...(lineUp && { align: lineUp }), audioMode: mode }, ...(edited?.applied || [])]
    };
  } finally {
    fs.rmSync(part, { force: true });
  }
}

/**
 * 本机 FFmpeg 多宫格联画切格器（2×2 / 3×2 / 1×2）：
 * 零 API 成本将单张联画切为各镜独立首帧 PNG（内缩 inset 消除格间细线），并逐格校验分辨率与明暗跨度；
 * 不达标的单格标为 retry_single，其余合格格直接复用。
 */
export async function sliceStoryboardGrid({
  gridFile,
  rows = 2,
  cols = 2,
  outputDir,
  insetRatio = 0.012,
  minCellShortSide = 200,
  minTonalRange = 8,
  prefix = 'panel',
  signal,
  step = 'slice_grid'
} = {}) {
  if (!gridFile || !fs.existsSync(gridFile)) {
    throw new MediaError('INPUT_INVALID', '多宫格联画原图不存在', { step });
  }
  const rCount = Math.max(1, Math.min(4, Math.round(Number(rows) || 2)));
  const cCount = Math.max(1, Math.min(4, Math.round(Number(cols) || 2)));
  const info = await probe(gridFile, { step, signal });
  if (!info.video?.width || !info.video?.height) {
    throw new MediaError('INPUT_INVALID', '多宫格联画原图无法解码', { step });
  }
  const W = info.video.width;
  const H = info.video.height;
  const cellW = Math.floor(W / cCount);
  const cellH = Math.floor(H / rCount);
  const insetX = Math.floor(cellW * clamp(Number(insetRatio) || 0, 0, 0.08));
  const insetY = Math.floor(cellH * clamp(Number(insetRatio) || 0, 0, 0.08));
  const cropW = Math.max(16, Math.floor((cellW - insetX * 2) / 2) * 2);
  const cropH = Math.max(16, Math.floor((cellH - insetY * 2) / 2) * 2);

  fs.mkdirSync(outputDir, { recursive: true });
  const panels = [];
  let idx = 0;

  for (let row = 0; row < rCount; row++) {
    for (let col = 0; col < cCount; col++) {
      const x = col * cellW + insetX;
      const y = row * cellH + insetY;
      const outFile = path.join(outputDir, `${prefix}-${idx + 1}.png`);
      await run('ffmpeg', [
        '-y', '-v', 'error', '-i', gridFile,
        '-frames:v', '1',
        '-vf', `crop=${cropW}:${cropH}:${x}:${y}`,
        outFile
      ], { step, signal, timeoutMs: 30_000 });

      let tonalRange = null;
      let width = cropW;
      let height = cropH;
      try {
        const m = await measureImage(outFile, { step, signal });
        tonalRange = m.tonalRange ?? m.video?.tonalRange ?? null;
        width = m.width ?? m.video?.width ?? cropW;
        height = m.height ?? m.video?.height ?? cropH;
      } catch {}

      const shortSideOk = Math.min(width, height) >= minCellShortSide;
      const tonalOk = tonalRange == null || tonalRange >= minTonalRange;
      const ok = shortSideOk && tonalOk;
      panels.push({
        index: idx,
        row,
        col,
        file: outFile,
        width,
        height,
        tonalRange,
        ok,
        action: ok ? 'use' : 'retry_single',
        reason: ok ? null : (!shortSideOk ? `单格短边 ${Math.min(width, height)}px 低于 ${minCellShortSide}px` : `单格亮度跨度 ${tonalRange} 偏纯色/空白`)
      });
      idx++;
    }
  }

  const retryPanels = panels.filter(p => !p.ok).map(p => p.index);
  return {
    gridFile,
    rows: rCount,
    cols: cCount,
    totalPanels: panels.length,
    passedCount: panels.length - retryPanels.length,
    retryPanels,
    panels
  };
}
