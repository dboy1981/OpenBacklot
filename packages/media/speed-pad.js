// Thin OpenBacklot FFmpeg runner over the vendored OB-Nano pure speed-pad module (`./nano/speed-pad.js`).
import fs from 'node:fs';
import path from 'node:path';
import { run, probe, MediaError } from './tools.js';
import {
  buildAtempoChain,
  planSpeedPad as nanoPlanSpeedPad,
  buildPadFilterSpec,
  buildRestoreFilterSpec
} from './nano/speed-pad.js';

export { buildAtempoChain };

const round3 = v => Math.round(v * 1000) / 1000;

export function planSpeedPad(options) {
  try {
    return nanoPlanSpeedPad(options);
  } catch (err) {
    throw new MediaError('INVALID', err.message);
  }
}

let cachedEncoder = null;
async function videoEncoder(signal) {
  if (!cachedEncoder) {
    const list = (await run('ffmpeg', ['-hide_banner', '-encoders'], { step: 'check_tools', signal, timeoutMs: 20_000 })).stdout.toString();
    cachedEncoder = list.includes(' libx264 ') ? 'libx264' : list.includes(' h264_videotoolbox ') ? 'h264_videotoolbox' : 'mpeg4';
  }
  if (cachedEncoder === 'libx264') return ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p'];
  if (cachedEncoder === 'h264_videotoolbox') return ['-c:v', 'h264_videotoolbox', '-b:v', '5M', '-pix_fmt', 'yuv420p'];
  return ['-c:v', 'mpeg4', '-q:v', '3', '-pix_fmt', 'yuv420p'];
}

/**
 * Slow down a short clip to meet a video model's minimum input duration.
 * Never mutates the original file; writes atomically via a temporary .part.mp4.
 */
export async function padShortClipForGeneration(input, output, {
  minTargetDuration = 4,
  maxSlowFactor = 8,
  fps = 24,
  muteAudio = true,
  signal,
  step = 'speed_pad'
} = {}) {
  if (!input || !fs.existsSync(input)) throw new MediaError('NOT_FOUND', `找不到待变速补长的原片：${input}`);
  if (!output) throw new MediaError('INVALID', '请指定输出文件路径');

  const info = await probe(input, { step, signal });
  const sourceDuration = info.video?.duration ?? info.duration ?? 0;
  const originalHasAudio = Boolean(info.audio);
  let spec;
  try {
    spec = buildPadFilterSpec({ sourceDuration, minTargetDuration, maxSlowFactor, fps, muteAudio, hasAudio: originalHasAudio });
  } catch (err) {
    throw new MediaError('INVALID', err.message);
  }

  fs.mkdirSync(path.dirname(output), { recursive: true });
  const part = output + '.part.mp4';
  fs.rmSync(part, { force: true });
  try {
    const args = ['-y', '-v', 'error', '-i', input, '-vf', spec.videoFilter, '-map', '0:v:0'];
    if (spec.keepAudio && spec.audioFilter) {
      args.push('-af', spec.audioFilter, '-map', '0:a:0', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2');
    } else {
      args.push('-an');
    }
    args.push(...(await videoEncoder(signal)), '-movflags', '+faststart', part);
    await run('ffmpeg', args, { step, signal });
    fs.renameSync(part, output);
    const outInfo = await probe(output, { step, signal });
    return {
      ...spec.plan,
      input,
      output,
      actualDuration: round3(outInfo.video?.duration ?? outInfo.duration ?? spec.plan.paddedDuration),
      originalHasAudio,
      audioMuted: !spec.keepAudio
    };
  } finally {
    fs.rmSync(part, { force: true });
  }
}

/**
 * Speed a generated padded clip back up to the original short duration and optionally restore original audio.
 */
export async function restorePaddedClip({
  generatedVideo,
  originalClip = null,
  output,
  targetDuration = null,
  factor = null,
  restoreOriginalAudio = true,
  fps = 24,
  signal,
  step = 'speed_pad_restore'
} = {}) {
  if (!generatedVideo || !fs.existsSync(generatedVideo)) throw new MediaError('NOT_FOUND', `找不到待回速的生成视频：${generatedVideo}`);
  if (!output) throw new MediaError('INVALID', '请指定输出文件路径');

  const genInfo = await probe(generatedVideo, { step, signal });
  const genDuration = genInfo.video?.duration ?? genInfo.duration ?? 0;

  let origInfo = null;
  if (originalClip) {
    if (!fs.existsSync(originalClip)) throw new MediaError('NOT_FOUND', `找不到用于恢复原声或时长的原片：${originalClip}`);
    origInfo = await probe(originalClip, { step, signal });
  }

  let spec;
  try {
    spec = buildRestoreFilterSpec({
      generatedDuration: genDuration,
      targetDuration,
      originalDuration: origInfo ? (origInfo.video?.duration ?? origInfo.duration ?? null) : null,
      factor,
      originalHasAudio: Boolean(origInfo?.audio),
      generatedHasAudio: Boolean(genInfo.audio),
      restoreOriginalAudio,
      fps
    });
  } catch (err) {
    throw new MediaError('INVALID', err.message);
  }

  fs.mkdirSync(path.dirname(output), { recursive: true });
  const part = output + '.part.mp4';
  fs.rmSync(part, { force: true });
  try {
    const args = ['-y', '-v', 'error', '-i', generatedVideo];
    if (spec.audioSource === 'original' && originalClip) args.push('-i', originalClip);
    args.push('-filter_complex', spec.filters.join(';'), '-map', '[v]');
    if (spec.hasAudioOutput) args.push('-map', '[a]', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2');
    else args.push('-an');
    args.push(...(await videoEncoder(signal)), '-movflags', '+faststart', part);
    await run('ffmpeg', args, { step, signal });
    fs.renameSync(part, output);
    const outInfo = await probe(output, { step, signal });
    return {
      output,
      generatedDuration: spec.generatedDuration,
      targetDuration: spec.targetDuration,
      actualDuration: round3(outInfo.video?.duration ?? outInfo.duration ?? spec.targetDuration),
      effectiveSpeed: spec.effectiveSpeed,
      audioSource: spec.audioSource
    };
  } finally {
    fs.rmSync(part, { force: true });
  }
}
