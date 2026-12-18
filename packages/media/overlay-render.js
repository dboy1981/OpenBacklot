// Deterministic transparent Canvas overlay renderer powered by headless Chrome + FFmpeg image2pipe.
// Reuses Dirty-Key frame deduplication so static intervals do not re-encode PNGs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { canvasSession, findChrome, removeDirWithRetry } from './headless-page.js';
import { locate, MediaError } from './tools.js';
import { overlayFrameKey, paintCaptionOverlay } from './caption-motion.js';

export function hasCaptionOrCalloutOverlay(captionStyle, callouts) {
  return Boolean((captionStyle && captionStyle.preset && captionStyle.preset !== 'none') || (Array.isArray(callouts) && callouts.length > 0));
}

export function overlayStripGeometry({ width, height, captionStyle, callouts }) {
  const hasCallouts = Array.isArray(callouts) && callouts.length > 0;
  if (hasCallouts) {
    return { stripMode: false, canvasW: width, canvasH: height, offsetY: 0 };
  }
  const pos = captionStyle?.position ?? 'bottom';
  const stripH = Math.max(2, Math.round((height * 0.28) / 2) * 2);
  let offsetY = Math.max(0, height - stripH - Math.round(height * 0.03));
  if (pos === 'center') offsetY = Math.max(0, Math.round((height - stripH) / 2));
  else if (pos === 'lower_third') offsetY = Math.max(0, Math.round(height * 0.62));
  return { stripMode: true, canvasW: width, canvasH: stripH, offsetY };
}

/**
 * Create an async generator of transparent PNG frames for caption + callout overlays.
 * Caller owns closing the returned session in a finally block.
 */
export async function openCaptionOverlayStream({
  dir, width, height, fps = 30, duration, captionStyle = null, words = [], callouts = [], signal, onProgress
}) {
  const chrome = findChrome();
  if (!chrome) {
    throw new MediaError('TOOL_MISSING', '荧光字幕与要点弹卡渲染需要本机 Chrome 或 Chromium', { step: 'overlay_render' });
  }
  const geom = overlayStripGeometry({ width, height, captionStyle, callouts });
  const session = await canvasSession(dir, signal, chrome);
  const payload = {
    fullWidth: width,
    fullHeight: height,
    stripMode: geom.stripMode,
    captionStyle,
    words,
    callouts
  };
  try {
    await session.evaluate(
      `const __paint=${paintCaptionOverlay.toString()};` +
      `const __c=document.createElement('canvas');__c.width=${geom.canvasW};__c.height=${geom.canvasH};` +
      `const __payload=${JSON.stringify(payload)};true`
    );
  } catch (e) {
    await session.close();
    throw e;
  }

  const totalFrames = Math.max(1, Math.ceil(duration * fps));
  async function* frames() {
    let prevKey = null;
    let prevBytes = null;
    for (let f = 0; f < totalFrames; f++) {
      signal?.throwIfAborted();
      const t = f / fps;
      if (f % fps === 0 && onProgress) onProgress(Math.floor(t), Math.ceil(duration));
      const key = overlayFrameKey(payload, t);
      if (key !== prevKey || !prevBytes) {
        const b64 = await session.evaluate(`__paint(__c,__payload,${t});__c.toDataURL('image/png').split(',')[1]`);
        prevBytes = Buffer.from(b64, 'base64');
        prevKey = key;
      }
      yield prevBytes;
    }
  }

  return {
    ...geom,
    frames,
    close: () => session.close()
  };
}

/**
 * Composite animated captions and/or callout cards on top of an existing MP4,
 * preserving audio and optional soft subtitles.
 */
export async function applyCaptionOverlayToVideo({
  input, output, width, height, fps = 30, duration,
  captionStyle = null, words = [], callouts = [],
  crf = 20, preset = 'veryfast', signal, onProgress
}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-overlay-'));
  const part = output + '.ovl.mp4';
  fs.rmSync(part, { force: true });
  let stream;
  try {
    stream = await openCaptionOverlayStream({
      dir: temp, width, height, fps, duration, captionStyle, words, callouts, signal, onProgress
    });
    const filter = `[0:v][1:v]overlay=0:${stream.offsetY}:shortest=1:format=auto,format=yuv420p[v]`;
    const encoder = spawn(locate().ffmpeg, [
      '-nostdin', '-v', 'error', '-y',
      '-i', path.resolve(input),
      '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', 'pipe:0',
      '-filter_complex', filter,
      '-map', '[v]', '-map', '0:a?', '-map', '0:s?',
      '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p',
      '-c:a', 'copy', '-c:s', 'copy',
      '-movflags', '+faststart',
      part
    ], { signal, stdio: ['pipe', 'ignore', 'pipe'] });

    let stderr = '';
    encoder.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-900); });
    const done = once(encoder, 'close');
    try {
      const [, [code]] = await Promise.all([
        pipeline(Readable.from(stream.frames()), encoder.stdin),
        done
      ]);
      if (code !== 0) {
        throw new MediaError('FFMPEG_FAILED', stderr || '荧光字幕/弹卡叠加合成失败', { step: 'overlay_render' });
      }
    } catch (e) {
      encoder.kill();
      await done.catch(() => {});
      throw e instanceof MediaError ? e : new MediaError('FFMPEG_FAILED', stderr || e.message, { step: 'overlay_render' });
    }
    fs.renameSync(part, output);
  } finally {
    if (stream) await stream.close().catch(() => {});
    try { fs.rmSync(part, { force: true }); } catch {}
    await removeDirWithRetry(temp);
  }
}
