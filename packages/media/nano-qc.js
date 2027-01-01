// Thin OpenBacklot adapter over locked OB-Nano pure modules:
// - packages/media/nano/identity-core.js    (L1 character drift & seam consistency QC)
// - packages/media/nano/lipsync-core.js     (L1 lip-sync / AV-offset QC & pitch-safe dub-fit)
// - packages/media/nano/black-bars.js       (L1 letterbox/pillarbox detection & refill filter)
// - packages/media/nano/lookdev-diff.js     (quantitative A/B frame & edit/protect region diff)
// - packages/media/nano/timeline-anchors.js (declarative clip/anchor relative timing resolver)
// Do not edit files under packages/media/nano/ directly; update upstream ob-nano and run `npm run sync:nano`.
import fs from 'node:fs';
import path from 'node:path';
import {
  CROPDETECT_FILTER,
  buildCropBarsFilter,
  describeBlackBars,
  parseBlackBars
} from './nano/black-bars.js';
import {
  compareRgbFrames,
  regionDiffWarnings
} from './nano/lookdev-diff.js';
import {
  isTimeRef,
  remapTimeRef,
  resolveTimelineAnchors
} from './nano/timeline-anchors.js';
import {
  PATCH_SIDE,
  computeVisualPatch,
  evaluateIdentityPatches,
  pickCharacterRefSpec,
  visualDrift
} from './nano/identity-core.js';
import {
  LIPSYNC_AUDIO_SR,
  LIPSYNC_ENV_RATE,
  LIPSYNC_ROI_SIDE,
  MOUTH_MAX_SEC,
  buildLipSyncMotionFilter,
  computeAudioEnvelopeFromF32,
  computeDubFit,
  computeFaceMotionEnvelopeFromGray,
  correlateLag,
  evaluateLipSyncEnvelopes,
  findActiveSpan,
  findMouthMotion,
  mouthGrid
} from './nano/lipsync-core.js';
import { probe, run } from './tools.js';

export {
  CROPDETECT_FILTER,
  buildCropBarsFilter,
  describeBlackBars,
  parseBlackBars,
  compareRgbFrames,
  regionDiffWarnings,
  isTimeRef,
  remapTimeRef,
  resolveTimelineAnchors,
  PATCH_SIDE,
  computeVisualPatch,
  evaluateIdentityPatches,
  pickCharacterRefSpec,
  visualDrift,
  LIPSYNC_AUDIO_SR,
  LIPSYNC_ENV_RATE,
  LIPSYNC_ROI_SIDE,
  MOUTH_MAX_SEC,
  buildLipSyncMotionFilter,
  computeAudioEnvelopeFromF32,
  computeDubFit,
  computeFaceMotionEnvelopeFromGray,
  correlateLag,
  evaluateLipSyncEnvelopes,
  findActiveSpan,
  findMouthMotion,
  mouthGrid
};

export async function sampleRgbPatchFrame(file, seconds = 0, { side = PATCH_SIDE, signal, step = 'identity_patch' } = {}) {
  const args = ['-nostdin', '-v', 'error', '-threads', '1'];
  if (seconds > 0) args.push('-ss', Number(seconds).toFixed(3));
  args.push(
    '-i', file,
    '-an', '-map', '0:v:0',
    '-vf', `scale=${side}:${side}:flags=area,format=rgb24`,
    '-frames:v', '1',
    '-f', 'rawvideo', 'pipe:1'
  );
  try {
    const { stdout } = await run('ffmpeg', args, { step, signal, timeoutMs: 25_000 });
    const expected = side * side * 3;
    return stdout.length >= expected ? stdout.subarray(0, expected) : null;
  } catch {
    return null;
  }
}

export async function analyzeClipIdentity(file, {
  duration = null,
  refPath = null,
  prevFile = null,
  prevDuration = null,
  faceSim = null,
  thresholds,
  signal,
  step = 'identity_qc'
} = {}) {
  let dur = duration != null ? Number(duration) : null;
  if (!Number.isFinite(dur) || dur <= 0) {
    try {
      const info = await probe(file, { step, signal });
      dur = info.video?.duration ?? info.duration ?? 0;
    } catch {
      dur = 0;
    }
  }
  const safeDur = Math.max(0, Number(dur) || 0);
  const t0 = safeDur > 0.2 ? 0.08 : 0;
  const tMid = safeDur * 0.5;
  const tTail = Math.max(t0, safeDur - 0.12);

  const [rgb0, rgbMid, rgbTail, rgbRef] = await Promise.all([
    sampleRgbPatchFrame(file, t0, { signal, step }),
    safeDur > 0.4 ? sampleRgbPatchFrame(file, tMid, { signal, step }) : Promise.resolve(null),
    safeDur > 0.8 ? sampleRgbPatchFrame(file, tTail, { signal, step }) : Promise.resolve(null),
    refPath && fs.existsSync(refPath) ? sampleRgbPatchFrame(refPath, 0, { signal, step }) : Promise.resolve(null)
  ]);

  const headPatch = computeVisualPatch(rgb0);
  const midPatch = computeVisualPatch(rgbMid);
  const tailPatch = computeVisualPatch(rgbTail);
  const refPatch = computeVisualPatch(rgbRef);

  let prevTailPatch = null;
  if (prevFile && fs.existsSync(prevFile) && headPatch) {
    let pDur = prevDuration;
    if (pDur == null) {
      try {
        const pInfo = await probe(prevFile, { step, signal });
        pDur = pInfo.video?.duration ?? pInfo.duration ?? 0;
      } catch {
        pDur = 0;
      }
    }
    const prevRgb = await sampleRgbPatchFrame(prevFile, Math.max(0, (Number(pDur) || 0) - 0.08), { signal, step });
    prevTailPatch = computeVisualPatch(prevRgb);
  }

  return evaluateIdentityPatches({
    headPatch,
    midPatch,
    tailPatch,
    refPatch,
    prevTailPatch,
    refName: refPath ? path.basename(refPath) : null,
    faceSim,
    thresholds
  });
}

export async function extractClipAudioEnvelope(file, { rate = LIPSYNC_ENV_RATE, signal, step = 'lipsync_audio_env' } = {}) {
  const { stdout } = await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-threads', '1',
    '-i', file, '-vn', '-map', '0:a:0',
    '-ac', '1', '-ar', String(LIPSYNC_AUDIO_SR), '-f', 'f32le', 'pipe:1'
  ], { step, signal, timeoutMs: 45_000 });
  return computeAudioEnvelopeFromF32(stdout, { sampleRate: LIPSYNC_AUDIO_SR, rate });
}

export async function extractClipFaceMotionEnvelope(file, { rate = LIPSYNC_ENV_RATE, signal, step = 'lipsync_motion_env' } = {}) {
  const vf = buildLipSyncMotionFilter({ rate, side: LIPSYNC_ROI_SIDE });
  const { stdout } = await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-threads', '1',
    '-i', file, '-an', '-map', '0:v:0',
    '-vf', vf, '-f', 'rawvideo', 'pipe:1'
  ], { step, signal, timeoutMs: 45_000 });
  return computeFaceMotionEnvelopeFromGray(stdout, { side: LIPSYNC_ROI_SIDE });
}

async function extractClipMouthMotion(file, size, audioEnv, { signal, step = 'lipsync_mouth' } = {}) {
  const grid = mouthGrid(size);
  if (!grid) return undefined;
  const { stdout } = await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-threads', '1',
    '-t', String(MOUTH_MAX_SEC), '-i', file, '-an', '-map', '0:v:0',
    '-vf', grid.filter, '-f', 'rawvideo', 'pipe:1'
  ], { step, signal, timeoutMs: 45_000 });
  return findMouthMotion(stdout, grid, audioEnv);
}

export async function analyzeClipLipSync(file, { hasAudio = true, fixHint = 'localRepair', smallFace = false, size = null, signal, step = 'lipsync_qc' } = {}) {
  if (!hasAudio) return { lipSync: null, issues: [] };
  try {
    const [audioEnv, motionEnv] = await Promise.all([
      extractClipAudioEnvelope(file, { signal, step: `${step}_audio` }),
      extractClipFaceMotionEnvelope(file, { signal, step: `${step}_motion` })
    ]);
    const mouth = size ? await extractClipMouthMotion(file, size, audioEnv, { signal, step: `${step}_mouth` }) : undefined;
    return evaluateLipSyncEnvelopes(audioEnv, motionEnv, { fixHint, smallFace, mouth });
  } catch {
    return { lipSync: null, issues: [] };
  }
}

export async function planDubFitForClip({
  videoFile,
  dubFile,
  videoDuration = null,
  dubDuration = null,
  videoSpeechSpan = null,
  videoMotionSpan = null,
  minTempo = 0.88,
  maxTempo = 1.15,
  signal,
  step = 'dub_fit'
} = {}) {
  const [vInfo, dInfo] = await Promise.all([
    videoDuration != null ? Promise.resolve(null) : probe(videoFile, { step, signal }),
    dubDuration != null ? Promise.resolve(null) : probe(dubFile, { step, signal })
  ]);
  const vDur = videoDuration != null ? Number(videoDuration) : (vInfo?.video?.duration ?? vInfo?.duration ?? 0);
  const dDur = dubDuration != null ? Number(dubDuration) : (dInfo?.audio?.duration ?? dInfo?.duration ?? 0);

  let vSpeech = videoSpeechSpan;
  let vMotion = videoMotionSpan;
  if (!vSpeech && !vMotion && videoFile) {
    const lip = await analyzeClipLipSync(videoFile, { hasAudio: Boolean(vInfo?.audio ?? true), signal, step });
    vSpeech = lip.lipSync?.speechSpan || null;
    vMotion = lip.lipSync?.motionSpan || null;
  }

  let dubSpeechSpan = null;
  try {
    const dubEnv = await extractClipAudioEnvelope(dubFile, { signal, step: `${step}_dub_env` });
    const span = findActiveSpan(dubEnv, { minAbs: 0.015, relPeak: 0.14 });
    if (span) dubSpeechSpan = [span.start, span.end];
  } catch {}

  return computeDubFit({
    videoDuration: vDur,
    videoSpeechSpan: vSpeech,
    videoMotionSpan: vMotion,
    dubDuration: dDur,
    dubSpeechSpan,
    minTempo,
    maxTempo
  });
}

export async function analyzeClipBlackBars(file, {
  width = null,
  height = null,
  fixHint = 'localRepair.cropBars',
  signal,
  step = 'black_bars_qc'
} = {}) {
  try {
    let w = Number(width);
    let h = Number(height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 64 || h < 64) {
      const info = await probe(file, { step, signal });
      w = Number(info.video?.width);
      h = Number(info.video?.height);
    }
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 64 || h < 64) {
      return { blackBars: null, issue: null };
    }
    const { stderr } = await run('ffmpeg', [
      '-nostdin', '-hide_banner', '-v', 'info', '-threads', '1',
      '-i', file, '-an', '-map', '0:v:0',
      '-vf', CROPDETECT_FILTER, '-f', 'null', '-'
    ], { step, signal, timeoutMs: 45_000 });
    const blackBars = parseBlackBars(stderr.toString('utf8'), w, h);
    if (!blackBars) return { blackBars: null, issue: null };
    return {
      blackBars,
      issue: { code: 'BLACK_BARS', bars: blackBars, msg: describeBlackBars(blackBars, { fixHint }) }
    };
  } catch {
    return { blackBars: null, issue: null };
  }
}
