// Deterministic local Web/Code Motion Shot renderer.
// Supports built-in declarative templates and custom_html via frame-by-frame sandboxed headless Chrome
// (with alpha channel support for overlays) or zero-dependency RGBA+FFmpeg builtin fallback.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { findChrome, pagePool, removeDirWithRetry } from './headless-page.js';
import { LOTTIE_BUNDLE } from './lottie.js';
import { inspectMotion, installMotionStyles } from './motion-inspect.js';
import { formatFor } from './compose.js';
import { locate, run, MediaError } from './tools.js';
import {
  WEB_MOTION_TEMPLATES,
  WEB_MOTION_THEMES,
  buildWebMotionHtml,
  wrapMotionDocument
} from './web-motion-templates.js';

export { findChrome, WEB_MOTION_TEMPLATES, WEB_MOTION_THEMES, buildWebMotionHtml };

const GLYPHS_5X7 = {
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  ':': [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x04]
};

function drawRect(buf, w, h, rx, ry, rw, rh, [r, g, b], alpha = 1) {
  const x0 = Math.max(0, Math.floor(rx)), y0 = Math.max(0, Math.floor(ry));
  const x1 = Math.min(w, Math.ceil(rx + rw)), y1 = Math.min(h, Math.ceil(ry + rh));
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * w + x) * 4;
      buf[idx] = Math.round(buf[idx] * (1 - alpha) + r * alpha);
      buf[idx + 1] = Math.round(buf[idx + 1] * (1 - alpha) + g * alpha);
      buf[idx + 2] = Math.round(buf[idx + 2] * (1 - alpha) + b * alpha);
    }
  }
}

function drawGlyphText(buf, w, h, text, cx, cy, scale, color, alpha = 1) {
  const chars = String(text).split('');
  const cw = 6 * scale;
  const startX = Math.round(cx - (chars.length * cw) / 2);
  const startY = Math.round(cy - (7 * scale) / 2);
  chars.forEach((ch, ci) => {
    const rows = GLYPHS_5X7[ch];
    if (!rows) return;
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 5; c++) {
        if ((rows[r] >> (4 - c)) & 1) {
          drawRect(buf, w, h, startX + ci * cw + c * scale, startY + r * scale, scale, scale, color, alpha);
        }
      }
    }
  });
}

async function renderBuiltinFrames({ spec, format, duration, output, signal, step, frameAt }) {
  const w = format.width;
  const h = format.height;
  const fps = format.fps || 24;
  const totalFrames = Math.max(12, Math.round(duration * fps));
  const theme = WEB_MOTION_THEMES[spec.theme] ?? WEB_MOTION_THEMES.midnight;
  const tpl = WEB_MOTION_TEMPLATES.includes(spec.template) ? spec.template : 'title_card';
  const particles = Array.from({ length: 18 }, (_, i) => ({
    x: ((i * 73 + 19) % 100) / 100,
    y: ((i * 41 + 37) % 100) / 100,
    speed: 0.04 + (i % 5) * 0.015,
    size: 2 + (i % 3) * 2
  }));

  const baseBg = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const t = y / Math.max(1, h - 1);
    const r = Math.round(theme.bg1[0] * (1 - t) + theme.bg2[0] * t);
    const g = Math.round(theme.bg1[1] * (1 - t) + theme.bg2[1] * t);
    const b = Math.round(theme.bg1[2] * (1 - t) + theme.bg2[2] * t);
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      baseBg[idx] = r; baseBg[idx + 1] = g; baseBg[idx + 2] = b; baseBg[idx + 3] = 255;
    }
  }

  fs.mkdirSync(path.dirname(output), { recursive: true });
  const still = frameAt != null;
  const part = output + (still ? '.part.png' : '.part.mp4');
  fs.rmSync(part, { force: true });

  const frameBytes = w * h * 4;
  const encoder = spawn(locate().ffmpeg, [
    '-nostdin', '-y', '-v', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${h}`, '-r', String(fps), '-i', 'pipe:0',
    ...(still ? ['-frames:v', '1', '-update', '1', part] : [
    '-f', 'lavfi', '-t', duration.toFixed(3), '-i', 'anullsrc=r=44100:cl=stereo',
    '-map', '0:v', '-map', '1:a',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(format.crf ?? 22), '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
    '-movflags', '+faststart', part])
  ], { signal, stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  encoder.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-900); });
  const done = once(encoder, 'close');

  function* streamFrames() {
    for (let f = 0; f < (still ? 1 : totalFrames); f++) {
      signal?.throwIfAborted();
      const tSec = still ? frameAt : f / fps;
      const progress = Math.min(1, (still ? frameAt * fps : f) / Math.max(1, totalFrames - 1));
      const fadeIn = Math.min(1, tSec / 0.5);
      const fadeOut = Math.min(1, (duration - tSec) / 0.5);
      const vis = Math.max(0, Math.min(fadeIn, fadeOut));

      const frame = Buffer.allocUnsafe(frameBytes);
      baseBg.copy(frame);

      for (const p of particles) {
        const py = ((p.y - tSec * p.speed) % 1 + 1) % 1;
        const px = p.x + Math.sin(tSec * 1.4 + p.x * 6) * 0.015;
        drawRect(frame, w, h, px * w, py * h, p.size, p.size, theme.accent, 0.35 * vis);
      }

      const barW = Math.round(w * 0.22 * Math.min(1, progress * 2.5));
      if (tpl === 'chat_bubble') {
        const count = Math.min(4, Math.max(2, (spec.lines?.length ?? 2)));
        for (let i = 0; i < count; i++) {
          const appear = Math.max(0, Math.min(1, (progress * (count + 0.6) - i * 0.7)));
          if (appear <= 0) continue;
          const isRight = i % 2 === 1;
          const bw = Math.round(w * 0.62);
          const bh = Math.round(h * 0.08);
          const bx = isRight ? w - Math.round(w * 0.08) - bw : Math.round(w * 0.08);
          const by = Math.round(h * 0.2 + i * (bh + h * 0.04));
          drawRect(frame, w, h, bx, by, bw, bh, isRight ? theme.accent : [255, 255, 255], (isRight ? 0.75 : 0.16) * appear * vis);
        }
      } else if (tpl === 'countdown') {
        const startSec = Math.max(1, Number(spec.startSeconds) || Math.ceil(duration));
        const rem = Math.max(0, Math.ceil(startSec - tSec));
        const label = `00:${String(rem).padStart(2, '0')}`;
        drawGlyphText(frame, w, h, label, w / 2, h * 0.46, Math.max(6, Math.round(w / 70)), theme.accent, vis);
        drawRect(frame, w, h, (w - barW) / 2, h * 0.58, barW, 5, theme.accent, 0.85 * vis);
      } else {
        const cardW = Math.round(w * 0.76);
        const cardH = Math.round(h * 0.22);
        const cardX = tpl === 'chapter_card' ? Math.round(w * 0.1) : Math.round((w - cardW) / 2);
        const cardY = Math.round((h - cardH) / 2);
        drawRect(frame, w, h, cardX, cardY, cardW, cardH, [255, 255, 255], 0.08 * vis);
        drawRect(frame, w, h, cardX, cardY, barW, 5, theme.accent, 0.9 * vis);
      }

      if (vis < 1) {
        for (let i = 0; i < frame.length; i += 4) {
          frame[i] = Math.round(frame[i] * vis);
          frame[i + 1] = Math.round(frame[i + 1] * vis);
          frame[i + 2] = Math.round(frame[i + 2] * vis);
        }
      }
      yield frame;
    }
  }

  try {
    const [, [code]] = await Promise.all([
      pipeline(Readable.from(streamFrames()), encoder.stdin),
      done
    ]);
    if (code !== 0) {
      throw new MediaError('FFMPEG_FAILED', stderr || '内置动效编码失败', { step });
    }
  } catch (e) {
    encoder.kill();
    await done.catch(() => {});
    fs.rmSync(part, { force: true });
    throw e instanceof MediaError ? e : new MediaError('FFMPEG_FAILED', stderr || e.message, { step });
  }
  try { fs.renameSync(part, output); } finally { fs.rmSync(part, { force: true }); }
  return { engine: 'builtin', duration, width: w, height: h, fps, transparent: false, blockedRequests: [] };
}

async function buildCheckSheet(samples, sheetPath, { signal, step, ext = 'png' }) {
  if (!sheetPath || !samples.length) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-wm-sheet-'));
  try {
    const files = samples.map((buf, i) => {
      const f = path.join(tmp, `s${i}.${ext}`);
      fs.writeFileSync(f, buf);
      return f;
    });
    fs.mkdirSync(path.dirname(sheetPath), { recursive: true });
    const inputs = files.flatMap(f => ['-i', f]);
    const scaleChain = files.map((_, i) => `[${i}:v]scale=360:-2:flags=lanczos[s${i}]`).join(';');
    const stack = files.length > 1
      ? `;${files.map((_, i) => `[s${i}]`).join('')}hstack=inputs=${files.length}[out]`
      : '';
    await run('ffmpeg', [
      '-nostdin', '-v', 'error', '-y',
      ...inputs,
      '-filter_complex', scaleChain + stack,
      '-map', stack ? '[out]' : '[s0]',
      '-frames:v', '1',
      sheetPath
    ], { step, signal });
    return sheetPath;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function resolveMotionBlur(raw) {
  if (!raw) return null;
  if (raw === true) return { samples: 3, shutterAngle: 180 };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MediaError('INPUT_INVALID', 'motionBlur 须为布尔值或 { samples, shutterAngle } 对象');
  }
  const samples = Math.max(1, Math.min(4, Math.round(Number(raw.samples ?? 3))));
  if (samples <= 1) return null;
  const shutterAngle = Math.max(30, Math.min(360, Number(raw.shutterAngle ?? 180) || 180));
  return { samples, shutterAngle };
}

function resolveConcurrency({ still, template, html, renderFrames, requested }) {
  if (still || renderFrames <= 1) return 1;
  const envVal = process.env.OPENBACKLOT_WEB_MOTION_CONCURRENCY;
  const explicit = requested != null ? Number(requested) : (envVal != null && envVal !== '' ? Number(envVal) : null);
  let target;
  if (explicit != null && Number.isFinite(explicit)) {
    target = Math.max(1, Math.min(4, Math.round(explicit)));
  } else if (template === 'custom_html') {
    const isPure = /\b__obPure\s*=\s*true\b/.test(String(html || ''));
    target = isPure ? Math.min(4, Math.max(1, Math.floor((os.cpus()?.length || 2) / 2))) : 1;
  } else {
    target = Math.min(4, Math.max(1, Math.floor((os.cpus()?.length || 2) / 2)));
  }
  return Math.max(1, Math.min(target, Math.ceil(renderFrames / 6)));
}

function buildSampleIndices(totalFrames, count = 5) {
  const n = Math.min(totalFrames, Math.max(1, Math.min(8, Math.round(Number(count) || 5))));
  if (n === 1) return new Set([Math.floor(totalFrames / 2)]);
  if (n === 3) {
    return new Set([
      Math.min(totalFrames - 1, Math.floor(totalFrames * 0.15)),
      Math.min(totalFrames - 1, Math.floor(totalFrames * 0.5)),
      Math.min(totalFrames - 1, Math.floor(totalFrames * 0.85))
    ]);
  }
  const set = new Set();
  const minP = 0.05;
  const maxP = 0.95;
  for (let i = 0; i < n; i++) {
    const p = minP + ((maxP - minP) * i) / (n - 1);
    set.add(Math.min(totalFrames - 1, Math.max(0, Math.floor((totalFrames - 1) * p))));
  }
  return set;
}

async function renderViaChromeFrames({
  chromePath, html, format, duration, output, spec, preflight, transparent = false, frameAt, startSeconds,
  assets = {}, audio = null, template = 'title_card', previewSheet = null, previewFrames = 5,
  concurrency: requestedConcurrency = null, motionBlur = null, signal, step, onProgress
}) {
  const still = frameAt != null;
  const fps = format.fps || 24;
  const totalFrames = Math.max(1, Math.round(duration * fps));
  const blur = still ? null : resolveMotionBlur(motionBlur);
  const subSamples = blur ? blur.samples : 1;
  const renderFrames = still ? 1 : totalFrames * subSamples;
  const concurrency = resolveConcurrency({ still: still || preflight, template, html, renderFrames, requested: requestedConcurrency });
  const captureFormat = !transparent && !still ? 'jpeg' : 'png';
  const captureOpts = captureFormat === 'jpeg' ? { format: 'jpeg', quality: 95 } : { format: 'png' };

  const ext = path.extname(output).toLowerCase();
  const isMov = ext === '.mov';
  const isWebm = ext === '.webm';
  const part = output + '.part' + (ext || '.mp4');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.rmSync(part, { force: true });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-web-motion-'));
  const sampleLogical = still ? new Set([0]) : buildSampleIndices(totalFrames, previewFrames);
  const sampleMap = new Map();
  const overflowFrames = [];
  let hasMotionDriver = true;

  const frameTiming = idx => {
    if (still) {
      const localTime = frameAt;
      return { logicalFrame: 0, isSample: true, localTime, t: startSeconds + localTime };
    }
    const logicalFrame = Math.floor(idx / subSamples);
    const subIdx = idx % subSamples;
    let localTime = logicalFrame / fps;
    if (blur && subSamples > 1) {
      const shutterSec = (blur.shutterAngle / 360) / fps;
      const offset = ((subIdx / (subSamples - 1)) - 0.5) * shutterSec;
      localTime = Math.max(0, Math.min(duration, localTime + offset));
    }
    const isSample = subIdx === Math.floor(subSamples / 2) && sampleLogical.has(logicalFrame);
    return { logicalFrame, isSample, localTime, t: startSeconds + localTime };
  };

  let pool;
  try {
    pool = await pagePool(tmpDir, {
      concurrency: concurrency + (still || preflight ? 0 : 1),
      width: format.width,
      height: format.height,
      transparent,
      signal,
      chrome: chromePath
    });
    const wrapped = wrapMotionDocument(html, {
      [LOTTIE_BUNDLE]: spec[LOTTIE_BUNDLE],
      meta: { duration, fps, width: format.width, height: format.height, template, startSeconds, localTime: 0 },
      assets,
      audio,
      transparent
    });
    await Promise.all(pool.pages.map(p => p.setHtml(wrapped)));
    const primaryPage = pool.pages[0];
    const hasKeyFn = Boolean(await primaryPage.evaluate('typeof window.__obFrameKey === "function"'));
    if (template === 'custom_html') {
      hasMotionDriver = Boolean(await primaryPage.evaluate(
        'typeof window.__obRender === "function" || typeof window.__obSeek === "function" || typeof window.__seek === "function" || (typeof document.getAnimations === "function" && document.getAnimations({ subtree: true }).length > 0)'
      ));
    }

    const stepAt = async (page, localTime) => {
      const t = startSeconds + localTime;
      try {
        await page.evaluate(`window.__obStep(${t}, ${localTime})`, { awaitPromise: true });
      } catch (error) {
        if (error.code === 'OB_CANVAS_CLOSED') throw error;
        throw new MediaError('MOTION_SCRIPT_FAILED', `动效脚本在 ${t.toFixed(3)} 秒执行失败：${error.message.slice(0, 400)}`, { step, time: t });
      }
    };
    // A separate probe tab keeps stateful legacy scripts off the encoding clock.
    const probePage = still || preflight ? primaryPage : pool.pages.pop();
    const craft = await inspectMotion(probePage, {
      spec: { ...spec, template }, format, duration, transparent, frameAt, stepAt,
      signal, sourceRanges: preflight ? spec.sourceRanges : null, preview: preflight && spec.mobilePreview !== false
    });
    if (preflight) {
      if (craft.strip) {
        fs.writeFileSync(part, craft.strip, { flag: 'wx', mode: 0o600 });
        signal?.throwIfAborted();
        fs.renameSync(part, output);
      }
      const raw = pool.diagnostics();
      return { engine: 'chrome', width: format.width, height: format.height, duration, transparent,
        ...(craft.strip && { mobilePreview: output }),
        diagnostics: { ...Object.fromEntries(Object.entries(raw).filter(([, v]) => v?.length)), ...craft.diagnostics } };
    }
    if (!still && craft.styles.length) await Promise.all(pool.pages.map(p => installMotionStyles(p, craft.styles)));

    const renderOneFrame = async (page, idx, keyCache) => {
      signal?.throwIfAborted();
      const { logicalFrame, isSample, localTime, t } = frameTiming(idx);
      let key = null;
      if (!still && hasKeyFn) {
        key = await page.evaluate(`String(window.__obFrameKey(${t}))`);
        if (keyCache.has(key)) {
          const cached = keyCache.get(key);
          if (isSample) sampleMap.set(logicalFrame, cached);
          return cached;
        }
      }
      if (!still) await stepAt(page, localTime);
      const buf = await page.screenshot(captureOpts);
      if (key !== null) {
        if (keyCache.size >= 16) keyCache.delete(keyCache.keys().next().value);
        keyCache.set(key, buf);
      }
      if (isSample) {
        sampleMap.set(logicalFrame, buf);
        if (template === 'custom_html') {
          try {
            const ov = await page.evaluate(
              '(()=>{const e=document.documentElement;const b=document.body;const sw=Math.max(e?e.scrollWidth:0,b?b.scrollWidth:0);const sh=Math.max(e?e.scrollHeight:0,b?b.scrollHeight:0);return {x:sw>window.innerWidth+2,y:sh>window.innerHeight+2,sw,sh};})()'
            );
            if (ov && (ov.x || ov.y)) {
              overflowFrames.push({ frame: logicalFrame, t: Math.round(t * 100) / 100, overflowX: ov.x, overflowY: ov.y });
            }
          } catch {}
        }
      }
      return buf;
    };

    async function* frames() {
      const keyCache = new Map();
      if (pool.pages.length === 1) {
        const page = pool.pages[0];
        for (let idx = 0; idx < renderFrames; idx++) {
          const { logicalFrame, localTime } = frameTiming(idx);
          if (idx % (fps * subSamples) === 0 && onProgress) onProgress(Math.floor(localTime), Math.ceil(duration));
          yield await renderOneFrame(page, idx, keyCache);
          void logicalFrame;
        }
        return;
      }

      // Bounded parallel render pool with strict in-order frame emission.
      const maxInFlight = pool.pages.length * 2;
      const ready = new Map();
      let nextDispatch = 0;
      let nextEmit = 0;
      let firstError = null;
      let notify = null;
      const wake = () => {
        if (notify) {
          const fn = notify;
          notify = null;
          fn();
        }
      };

      const worker = async page => {
        while (!firstError) {
          if (signal?.aborted) return;
          while (!firstError && !signal?.aborted && (nextDispatch - nextEmit) >= maxInFlight) {
            await new Promise(resolve => {
              const prev = notify;
              notify = () => { prev?.(); resolve(); };
            });
          }
          if (firstError || signal?.aborted) return;
          const idx = nextDispatch++;
          if (idx >= renderFrames) return;
          try {
            const buf = await renderOneFrame(page, idx, keyCache);
            ready.set(idx, buf);
            wake();
          } catch (err) {
            if (!firstError) firstError = err;
            wake();
            return;
          }
        }
      };

      const workers = Promise.all(pool.pages.map(page => worker(page)));
      try {
        while (nextEmit < renderFrames) {
          signal?.throwIfAborted();
          if (firstError) throw firstError;
          if (!ready.has(nextEmit)) {
            await new Promise(resolve => {
              const prev = notify;
              notify = () => { prev?.(); resolve(); };
            });
            continue;
          }
          const buf = ready.get(nextEmit);
          ready.delete(nextEmit);
          const { localTime } = frameTiming(nextEmit);
          if (nextEmit % (fps * subSamples) === 0 && onProgress) onProgress(Math.floor(localTime), Math.ceil(duration));
          nextEmit++;
          wake();
          yield buf;
        }
      } finally {
        firstError ??= new Error('stopped');
        wake();
        await workers.catch(() => {});
      }
    }

    if (still) {
      const { value } = await frames().next();
      fs.writeFileSync(part, value, { flag: 'wx', mode: 0o600 });
    } else {
      const inputFps = fps * subSamples;
      const inputCodec = captureFormat === 'jpeg' ? 'mjpeg' : 'png';
      const blurVf = blur
        ? ['-vf', `tmix=frames=${subSamples},select='eq(mod(n\\,${subSamples})\\,${subSamples - 1})',setpts=N/(${fps}*TB)`]
        : [];
      const ffArgs = ['-nostdin', '-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(inputFps), '-c:v', inputCodec, '-i', 'pipe:0'];
      if (transparent) {
        if (isWebm) {
          ffArgs.push('-map', '0:v', ...blurVf, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '26', '-auto-alt-ref', '0', part);
        } else if (isMov) {
          if (spec.alphaCodec === 'qtrle') {
            ffArgs.push('-map', '0:v', ...blurVf, '-c:v', 'qtrle', '-pix_fmt', 'argb', part);
          } else {
            ffArgs.push('-map', '0:v', ...blurVf, '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', part);
          }
        } else {
          ffArgs.push('-map', '0:v', ...blurVf, '-c:v', 'png', '-pix_fmt', 'rgba', part);
        }
      } else {
        ffArgs.push(
          '-f', 'lavfi', '-t', duration.toFixed(3), '-i', 'anullsrc=r=44100:cl=stereo',
          '-map', '0:v', '-map', '1:a', ...blurVf,
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(format.crf ?? 20), '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
          '-movflags', '+faststart', part
        );
      }

      const encoder = spawn(locate().ffmpeg, ffArgs, { signal, stdio: ['pipe', 'ignore', 'pipe'] });
      let stderr = '';
      encoder.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-900); });
      const done = once(encoder, 'close');

      try {
        const [, [code]] = await Promise.all([
          pipeline(Readable.from(frames()), encoder.stdin),
          done
        ]);
        if (code !== 0) {
          throw new MediaError('FFMPEG_FAILED', stderr || '网页动效编码失败', { step });
        }
      } catch (e) {
        encoder.kill();
        await done.catch(() => {});
        throw e instanceof MediaError ? e : new MediaError('FFMPEG_FAILED', stderr || e.message, { step });
      }
    }

    const samples = [...sampleMap.entries()].sort((a, b) => a[0] - b[0]).map(([, buf]) => buf);
    overflowFrames.sort((a, b) => a.frame - b.frame);
    const diagRaw = pool.diagnostics();
    const blockedRequests = diagRaw.blockedRequests || [];
    const allSamplesIdentical = template === 'custom_html' && samples.length >= 2 && samples.every(buf => buf.compare(samples[0]) === 0);
    const staticWarning = Boolean(!still && template === 'custom_html' && (!hasMotionDriver || allSamplesIdentical));
    const diagnostics = {
      ...craft.diagnostics,
      ...(diagRaw.runtimeErrors?.length ? { runtimeErrors: diagRaw.runtimeErrors } : {}),
      ...(diagRaw.consoleWarnings?.length ? { consoleWarnings: diagRaw.consoleWarnings } : {}),
      ...(diagRaw.delayedHandles?.length ? { delayedHandles: diagRaw.delayedHandles } : {}),
      ...(blockedRequests.length ? { blockedRequests } : {}),
      ...(overflowFrames.length ? { overflowFrames } : {}),
      ...(staticWarning ? { staticWarning: true, staticHint: 'custom_html 采样帧画面无变化，建议实现 window.__obRender(t, meta)、window.__obSeek(t, frame, total, fps) 或使用 CSS @keyframes 驱动逐帧动画' } : {})
    };
    const checkSheet = !still && previewSheet
      ? await buildCheckSheet(samples, previewSheet, { signal, step, ext: captureFormat === 'jpeg' ? 'jpg' : 'png' })
      : null;
    signal?.throwIfAborted();
    fs.renameSync(part, output);
    return {
      engine: 'chrome',
      duration,
      width: format.width,
      height: format.height,
      fps,
      transparent,
      concurrency,
      captureFormat,
      ...(blur && { motionBlur: blur }),
      blockedRequests,
      ...(Object.keys(diagnostics).length ? { diagnostics } : {}),
      ...(checkSheet && { checkSheet, checkSheetFrames: samples.length })
    };
  } finally {
    if (pool) await pool.close().catch(() => {});
    try { fs.rmSync(part, { force: true }); } catch {}
    await removeDirWithRetry(tmpDir);
  }
}

/**
 * Render a deterministic Web/Code Motion video locally.
 * Supports opaque MP4 shots and transparent overlay layers (MOV qtrle / WebM VP9 alpha).
 */
export async function renderWebMotion(options) {
  return renderMotion(options);
}

/** Render just one deterministic PNG. at is relative to the start of this clip. */
export async function renderWebMotionFrame({ at = 0, ...options }) {
  if (!Number.isFinite(at) || at < 0 || at > 86400 || path.extname(options.output).toLowerCase() !== '.png') {
    throw new MediaError('INPUT_INVALID', '动效静帧需要 PNG 路径及 0–86400 秒内的取帧时间');
  }
  return renderMotion(options, at);
}

export async function preflightWebMotion(options) {
  const runCheck = () => renderMotion({ ...options, preflight: true });
  try {
    return await runCheck();
  } catch (error) {
    // Only retry a lost local browser process. Never replay scripts, renders or cancellations.
    const template = options.spec?.template ?? 'title_card';
    if (error.code !== 'OB_CANVAS_CLOSED' || options.signal?.aborted ||
        template === 'custom_html' || !WEB_MOTION_TEMPLATES.includes(template)) throw error;
    const result = await runCheck();
    result.diagnostics.browserRestarts = 1;
    return result;
  }
}

async function renderMotion({
  preflight = false, spec = {}, output, signal, step = 'web_motion', assets = {}, audio = null, previewSheet = null, onProgress = null
}, frameAt = null) {
  signal?.throwIfAborted();
  if (spec.resolution != null && !['720p', '1080p'].includes(spec.resolution)) {
    throw new MediaError('INPUT_INVALID', '动效分辨率须为 720p 或 1080p', { step });
  }
  // Library overlays can be half-second accents. Their clock must match the timeline span.
  const duration = Math.min(30, Math.max(spec.libraryPackId ? 0.5 : 1, Number(spec.duration) || 3));
  const mode = spec.mode === 'preview' ? 'preview' : 'final';
  const aspectRatio = spec.aspectRatio || 'portrait';
  // Reuse the delivery dimensions only. Both renderers draw these pixels natively.
  const baseFmt = formatFor(mode, aspectRatio, spec.resolution === '1080p' ? '1080p_upscale' : '720p');
  const fps = Math.min(60, Math.max(12, Math.round(Number(spec.fps) || (mode === 'preview' ? 24 : 30))));
  const format = { ...baseFmt, fps };
  const template = WEB_MOTION_TEMPLATES.includes(spec.template) ? spec.template : 'title_card';
  const transparent = Boolean(spec.transparent ?? (template === 'lower_third_callout' || template === 'knowledge_stage'));
  const previewFrames = spec.previewFrames != null ? Number(spec.previewFrames) : 5;
  const startSeconds = template === 'custom_html' ? Number(spec.startSeconds ?? 0) : 0;
  if (!Number.isFinite(startSeconds) || startSeconds < 0 || startSeconds > 86400) {
    throw new MediaError('INPUT_INVALID', '动效起始时间须为 0–86400 秒', { step });
  }
  if (frameAt != null && template !== 'custom_html' && frameAt > duration) {
    throw new MediaError('INPUT_INVALID', '模板取帧时间超出片段时长', { step });
  }
  if (preflight && spec.engine === 'builtin') throw new MediaError('INPUT_INVALID', '动效预检需要 Chrome 引擎', { step });
  const requested = preflight ? 'chrome' : spec.engine || process.env.OPENBACKLOT_WEB_MOTION_ENGINE || 'auto';
  if (!['auto', 'builtin', 'chrome'].includes(requested)) {
    throw new MediaError('INPUT_INVALID', 'engine 须为 auto、builtin 或 chrome', { step });
  }
  const html = buildWebMotionHtml({ ...spec, template, transparent }, format);
  const chromePath = findChrome();

  if (template === 'custom_html' && requested === 'builtin') {
    throw new MediaError('INPUT_INVALID', 'custom_html 动效仅支持 chrome 引擎', { step });
  }
  if (transparent && requested === 'builtin') {
    throw new MediaError('INPUT_INVALID', '透明叠加动效仅支持 chrome 引擎', { step });
  }
  if(template.startsWith('brand_')&&requested==='builtin')throw new MediaError('INPUT_INVALID','品牌动效需要 Chrome',{step});
  const mustChrome = template.startsWith('brand_') || requested === 'chrome' || transparent || template === 'custom_html';
  if (mustChrome && !chromePath) {
    throw new MediaError('TOOL_MISSING', '未检测到本机 Chrome/Chromium，请安装 Chrome/Chromium 或设置 OPENBACKLOT_CHROME', { step });
  }
  const useChrome = requested === 'chrome' || (requested === 'auto' && Boolean(chromePath));
  if (useChrome && chromePath) {
    try {
      const res = await renderViaChromeFrames({
        chromePath, html, format, duration, output, spec, preflight, transparent, assets, audio, template,
        previewSheet, previewFrames, concurrency: spec.concurrency, motionBlur: spec.motionBlur,
        signal, step, onProgress, startSeconds, frameAt
      });
      const warnings = spec[LOTTIE_BUNDLE]?.warnings;
      if (warnings?.length) res.diagnostics = { ...res.diagnostics, lottieWarnings: warnings };
      return { ...res, html };
    } catch (error) {
      if (mustChrome || signal?.aborted) throw error;
    }
  }
  const res = await renderBuiltinFrames({ spec: { ...spec, template }, format, duration, output, signal, step, frameAt });
  return { ...res, html };
}
