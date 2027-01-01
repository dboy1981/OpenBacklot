// Short-clip speed-pad & restore helper (zero npm runtime dependencies; ready to upstream to OB-Nano).
// For clips shorter than a video model's minimum input duration (e.g. 0.8s clip vs 4.0s model minimum):
//   1) Slow down by factor F so paddedDuration >= minTargetDuration.
//   2) Send padded reference video to the video-to-video / edit model.
//   3) Speed the generated video back up by F to the exact original target duration and restore original audio.
import fs from 'node:fs';
import path from 'node:path';
import { run, probe, MediaError } from './tools.js';

const round3 = v => Math.round(v * 1000) / 1000;
const round4 = v => Math.round(v * 10000) / 10000;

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

export function buildAtempoChain(speed) {
  const parts = [];
  let rem = speed;
  while (rem > 2) { parts.push('atempo=2.0'); rem /= 2; }
  while (rem < 0.5) { parts.push('atempo=0.5'); rem /= 0.5; }
  parts.push(`atempo=${rem.toFixed(4)}`);
  return parts.join(',');
}

/**
 * Pure deterministic planner: computes the slow-down factor and restore speed for a short clip.
 */
export function planSpeedPad({ sourceDuration, minTargetDuration = 4, maxSlowFactor = 8, fps = 24 } = {}) {
  const src = Number(sourceDuration);
  const minDur = Number(minTargetDuration);
  const maxFactor = Number(maxSlowFactor);
  const outFps = Number(fps);
  if (!Number.isFinite(src) || src <= 0) throw new MediaError('INVALID', '原片段时长须为大于 0 的数值');
  if (!Number.isFinite(minDur) || minDur <= 0 || minDur > 60) throw new MediaError('INVALID', '目标最小时长须在 0–60 秒之间');
  if (!Number.isFinite(maxFactor) || maxFactor < 1 || maxFactor > 16) throw new MediaError('INVALID', '最大慢放倍率须在 1–16 之间');
  if (!Number.isFinite(outFps) || outFps < 8 || outFps > 120) throw new MediaError('INVALID', '帧率须在 8–120 之间');

  if (src >= minDur - 0.005) {
    return {
      needed: false,
      sourceDuration: round3(src),
      minTargetDuration: round3(minDur),
      factor: 1,
      paddedDuration: round3(src),
      restoreSpeed: 1,
      fps: outFps,
      clamped: false,
      padVideoFilter: 'setpts=PTS-STARTPTS',
      restoreVideoFilter: 'setpts=PTS-STARTPTS'
    };
  }

  const rawFactor = minDur / src;
  const clamped = rawFactor > maxFactor;
  const factor = round4(Math.min(maxFactor, rawFactor));
  const paddedDuration = round3(src * factor);
  const restoreSpeed = round4(paddedDuration / src);
  return {
    needed: true,
    sourceDuration: round3(src),
    minTargetDuration: round3(minDur),
    factor,
    paddedDuration,
    restoreSpeed,
    fps: outFps,
    clamped,
    padVideoFilter: `setpts=${factor.toFixed(6)}*(PTS-STARTPTS)`,
    restoreVideoFilter: `setpts=${(1 / restoreSpeed).toFixed(6)}*(PTS-STARTPTS)`
  };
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
  const plan = planSpeedPad({ sourceDuration, minTargetDuration, maxSlowFactor, fps });
  const originalHasAudio = Boolean(info.audio);

  fs.mkdirSync(path.dirname(output), { recursive: true });
  const part = output + '.part.mp4';
  fs.rmSync(part, { force: true });
  try {
    const args = ['-y', '-v', 'error', '-i', input];
    if (plan.needed) {
      args.push('-vf', `${plan.padVideoFilter},fps=${plan.fps}`);
    } else {
      args.push('-vf', `setpts=PTS-STARTPTS,fps=${plan.fps}`);
    }
    args.push('-map', '0:v:0');
    if (!muteAudio && originalHasAudio) {
      if (plan.needed) {
        args.push('-af', `${buildAtempoChain(1 / plan.factor)},asetpts=PTS-STARTPTS`);
      }
      args.push('-map', '0:a:0', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2');
    } else {
      args.push('-an');
    }
    args.push(...(await videoEncoder(signal)), '-movflags', '+faststart', part);
    await run('ffmpeg', args, { step, signal });
    fs.renameSync(part, output);
    const outInfo = await probe(output, { step, signal });
    return {
      ...plan,
      input,
      output,
      actualDuration: round3(outInfo.video?.duration ?? outInfo.duration ?? plan.paddedDuration),
      originalHasAudio,
      audioMuted: muteAudio || !originalHasAudio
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
  if (!(genDuration > 0)) throw new MediaError('INVALID', '生成视频时长无效');

  let origInfo = null;
  if (originalClip) {
    if (!fs.existsSync(originalClip)) throw new MediaError('NOT_FOUND', `找不到用于恢复原声或时长的原片：${originalClip}`);
    origInfo = await probe(originalClip, { step, signal });
  }

  let desiredDuration = targetDuration != null ? Number(targetDuration) : null;
  if (desiredDuration == null && origInfo) {
    desiredDuration = origInfo.video?.duration ?? origInfo.duration ?? null;
  }
  if (desiredDuration == null && factor != null) {
    const f = Number(factor);
    if (!Number.isFinite(f) || f <= 0) throw new MediaError('INVALID', '回速倍率 factor 须为正数');
    desiredDuration = genDuration / f;
  }
  if (!Number.isFinite(desiredDuration) || desiredDuration <= 0) {
    throw new MediaError('INVALID', '请提供 targetDuration、originalClip 或 factor 以确定目标时长');
  }

  const effectiveSpeed = round4(genDuration / desiredDuration);
  if (!(effectiveSpeed >= 0.125 && effectiveSpeed <= 16)) {
    throw new MediaError('INVALID', `计算出的回速倍率（${effectiveSpeed}x）超出安全范围（0.125–16）`);
  }

  const useOriginalAudio = Boolean(restoreOriginalAudio && origInfo?.audio);
  const useGeneratedAudio = Boolean(!useOriginalAudio && genInfo.audio);

  fs.mkdirSync(path.dirname(output), { recursive: true });
  const part = output + '.part.mp4';
  fs.rmSync(part, { force: true });
  try {
    const args = ['-y', '-v', 'error', '-i', generatedVideo];
    if (useOriginalAudio) args.push('-i', originalClip);

    const vFilter = `setpts=${(1 / effectiveSpeed).toFixed(6)}*(PTS-STARTPTS),fps=${fps},trim=0:${desiredDuration.toFixed(3)},setpts=PTS-STARTPTS`;
    const filters = [`[0:v:0]${vFilter}[v]`];
    const maps = ['-map', '[v]'];

    if (useOriginalAudio) {
      filters.push(`[1:a:0]atrim=0:${desiredDuration.toFixed(3)},asetpts=PTS-STARTPTS[a]`);
      maps.push('-map', '[a]', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2');
    } else if (useGeneratedAudio) {
      filters.push(`[0:a:0]${buildAtempoChain(effectiveSpeed)},atrim=0:${desiredDuration.toFixed(3)},asetpts=PTS-STARTPTS[a]`);
      maps.push('-map', '[a]', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2');
    } else {
      maps.push('-an');
    }

    args.push('-filter_complex', filters.join(';'), ...maps, ...(await videoEncoder(signal)), '-movflags', '+faststart', part);
    await run('ffmpeg', args, { step, signal });
    fs.renameSync(part, output);
    const outInfo = await probe(output, { step, signal });
    return {
      output,
      generatedDuration: round3(genDuration),
      targetDuration: round3(desiredDuration),
      actualDuration: round3(outInfo.video?.duration ?? outInfo.duration ?? desiredDuration),
      effectiveSpeed,
      audioSource: useOriginalAudio ? 'original' : useGeneratedAudio ? 'generated_retimed' : 'none'
    };
  } finally {
    fs.rmSync(part, { force: true });
  }
}
