// Put one subject filmed on a plain backdrop in front of another picture or video, keeping the floor shadow and the sound.
// The cut-out itself is the locked OB-Nano module packages/media/nano/backdrop-core.js; this file moves frames between
// FFmpeg and worker threads. Green and blue screens are handled by chroma-key.js, as an effect on the timeline.
import { spawn } from 'node:child_process';
import os from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Worker } from 'node:worker_threads';
import { analyseBackdrop, createKeyer } from './nano/backdrop-core.js';
import { videoEncoder } from './post-repair.js';
import { MediaError, locate, probe, run } from './tools.js';

export const BACKDROP_MAX_SECONDS = 300;
const SAMPLES = 24;
const TILE = 640;
const REASONS = {
  dark: '原背景太暗，分不清人物和背景。请用中等亮度以上的纯色背景重新生成',
  not_plain: '原背景不是干净的纯色（有景物、渐变过大或人物占满画面），不能这样换',
  empty: '没有在纯色背景前找到人物'
};
const BT709 = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];

const need = (ok, message, details = {}) => { if (!ok) throw new MediaError('INPUT_INVALID', message, { step: 'backdrop', ...details }); };

// FFmpeg with open pipes. `done` settles once the process has ended.
function open(args, stdin, { signal, step }) {
  const bin = locate().ffmpeg;
  if (!bin) throw new MediaError('TOOL_MISSING', '本机没有找到 ffmpeg', { tool: 'ffmpeg', step });
  if (signal?.aborted) throw new MediaError('INTERRUPTED', '已中断', { step });
  const child = spawn(bin, ['-v', 'error', ...args], { stdio: [stdin, 'pipe', 'pipe'] });
  const stop = () => { try { child.kill('SIGKILL'); } catch {} };
  let log = '';
  child.stderr.on('data', d => { log = (log + d).slice(-4000); });
  signal?.addEventListener('abort', stop, { once: true });
  const done = new Promise((resolve, reject) => {
    child.on('error', e => reject(new MediaError('TOOL_FAILED', 'ffmpeg 无法启动：' + e.message, { step })));
    child.on('close', code => {
      if (signal?.aborted) reject(new MediaError('INTERRUPTED', '已中断', { step }));
      else if (code === 0) resolve();
      else if (/No space left on device|ENOSPC/i.test(log)) reject(new MediaError('DISK_FULL', '磁盘空间不足', { step }));
      else reject(new MediaError('TOOL_FAILED', 'ffmpeg 失败：' + (log.trim().split('\n').slice(-3).join(' ').slice(0, 600) || '退出码 ' + code), { step, exitCode: code }));
    });
  }).finally(() => signal?.removeEventListener('abort', stop));
  done.catch(() => {}); // callers await it later
  return { child, done, stop };
}

// Whole raw frames, decoded only as fast as they are used.
async function* rawFrames(args, bytes, options) {
  const ff = open([...args, '-f', 'rawvideo', 'pipe:1'], 'ignore', options);
  let frame = new Uint8Array(bytes), filled = 0;
  try {
    for await (const chunk of ff.child.stdout) {
      for (let at = 0; at < chunk.length;) {
        const n = Math.min(chunk.length - at, bytes - filled);
        frame.set(chunk.subarray(at, at + n), filled);
        at += n;
        filled += n;
        if (filled < bytes) continue;
        yield frame;
        frame = new Uint8Array(bytes); // the last one may have moved to a worker
        filled = 0;
      }
    }
    await ff.done;
  } finally {
    ff.stop();
    await ff.done.catch(() => {});
  }
}

function keyerPool(options, size) {
  const jobs = new Map();
  let seq = 0, failure = null;
  const fail = err => {
    failure = err;
    for (const { reject } of jobs.values()) reject(err);
    jobs.clear();
  };
  const workers = Array.from({ length: size }, () => {
    const worker = new Worker(new URL('./backdrop-worker.js', import.meta.url), { workerData: options });
    worker.on('message', ({ id, rgba, weak }) => {
      jobs.get(id)?.resolve({ rgba: Buffer.from(rgba), weak });
      jobs.delete(id);
    });
    worker.on('error', fail);
    return worker;
  });
  return {
    size,
    run: frame => new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      const id = seq++;
      jobs.set(id, { resolve, reject });
      workers[id % size].postMessage({ id, frame: frame.buffer }, [frame.buffer]);
    }),
    close: () => Promise.all(workers.map(w => w.terminate()))
  };
}

const edgeWarning = weak => weak > 0.3
  ? { warnings: [`人物边缘约 ${Math.round(weak * 100)}% 和原背景颜色接近，请放大检查是否缺边或残留背景`] } : {};

// Everything both the preview and the full run need: size, colour handling, the learned backdrop and the new scene's tint.
async function prepare(file, scene, { shadow = 0.6, match = 0.4, signal }) {
  need([shadow, match].every(v => Number.isFinite(v) && v >= 0 && v <= 1), 'shadow 与 match 取 0–1');
  const [info, sceneInfo] = await Promise.all([file, scene.file].map(f => probe(f, { signal, step: 'backdrop' })));
  need(info.video && sceneInfo.video, '换背景需要一段视频，以及一张图片或一段视频作新背景');
  const seconds = info.video.duration ?? info.duration;
  need(seconds > 0 && seconds <= BACKDROP_MAX_SECONDS, `换背景一次最多处理 ${BACKDROP_MAX_SECONDS} 秒，请先导出需要的一段再导入`);
  const fps = Math.min(60, Math.max(1, info.video.fps || 24));
  // Phones store portrait footage sideways, so take the size from a decoded picture.
  const upright = 'scale=trunc(iw*max(sar\\,0.01)/2)*2:trunc(ih/2)*2,setsar=1';
  const { stdout: head } = await run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v:0', '-frames:v', '1', '-vf', upright,
    '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], { step: 'backdrop', signal, timeoutMs: 60_000 });
  need(head.length > 24, '读不出这段视频的画面');
  const w = head.readUInt32BE(16), h = head.readUInt32BE(20);
  need(w >= 64 && h >= 64 && w * h <= 3840 * 2160, '换背景支持 64 像素至 4K 的画面');
  // Untagged HD is BT.709, while FFmpeg would read it as BT.601.
  const tagged = info.video.colorSpace && info.video.colorSpace !== 'unknown';
  const matrix = tagged || Math.min(w, h) < 720 ? '' : ':in_color_matrix=bt709';
  const pixels = `${upright},scale=${w}:${h}${matrix},format=rgb24`;

  const sw = Math.max(32, Math.round(w / 4)), sh = Math.max(32, Math.round(h / 4));
  const small = [];
  for await (const f of rawFrames(['-i', file, '-map', '0:v:0', '-an', '-vf',
    `fps=${(SAMPLES / Math.max(seconds, 0.5)).toFixed(4)},scale=${sw}:${sh}:flags=area${matrix},format=rgb24`], sw * sh * 3, { signal, step: 'backdrop_sample' })) small.push(f);
  const backdrop = analyseBackdrop(small, sw, sh);
  need(backdrop.ok, REASONS[backdrop.reason], { reason: backdrop.reason });

  const cover = (cw, ch) => `scale=${cw}:${ch}:force_original_aspect_ratio=increase:flags=lanczos,crop=${cw}:${ch},setsar=1`;
  const { stdout: tint } = await run('ffmpeg', ['-v', 'error', '-i', scene.file, '-map', '0:v:0', '-vf', `${cover(sw, sh)},format=rgb24`,
    '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'], { step: 'backdrop_scene', signal, timeoutMs: 60_000 });
  need(tint.length === sw * sh * 3, '读不出新背景的画面');
  return { w, h, fps, seconds, pixels, hasAudio: !!info.audio,
    options: { width: w, height: h, backdrop, shadow, match, scene: { data: new Uint8Array(tint), width: sw, height: sh } },
    layer: ['-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${w}x${h}`, '-framerate', String(fps), '-i', 'pipe:0'],
    compose: `[1:v]${scene.still ? '' : `fps=${fps},`}${cover(w, h)},format=gbrp[b];[b][0:v]overlay=format=gbrp:shortest=1` };
}

/** One moment before and after, side by side. `scene` is { file, still }. Nothing is saved. */
export async function previewBackdrop(file, scene, { at, signal, ...look } = {}) {
  const p = await prepare(file, scene, { ...look, signal });
  const time = Math.min(at ?? p.seconds / 2, Math.max(0, p.seconds - 1 / p.fps));
  need(time >= 0, '预览时间须在视频范围内');
  const seek = ['-ss', time.toFixed(3), '-i', file];
  const { stdout } = await run('ffmpeg', ['-v', 'error', ...seek, '-map', '0:v:0', '-vf', p.pixels, '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'],
    { step: 'backdrop', signal, timeoutMs: 60_000 });
  need(stdout.length === p.w * p.h * 3, '读不出该时刻的画面');
  const stats = {};
  const rgba = createKeyer(p.options)(stdout, stats);
  const tile = `scale=${Math.min(TILE, p.w)}:-2:flags=area,setsar=1,format=rgb24`;
  const { stdout: png } = await run('ffmpeg', ['-v', 'error', ...p.layer, '-i', scene.file, ...seek, '-filter_complex',
    `${p.compose},${tile}[r];[2:v]${p.pixels},${tile}[l];[l][r]hstack=inputs=2[out]`, '-map', '[out]', '-frames:v', '1',
    '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], { input: Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), step: 'backdrop', signal, timeoutMs: 60_000 });
  return { png, at: Math.round(time * 1000) / 1000, ...edgeWarning(stats.weak) };
}

/** The whole clip with its own sound, written to `output` (.mp4). The source is only read. */
export async function replaceBackdrop(file, scene, output, { signal, onProgress, ...look } = {}) {
  const p = await prepare(file, scene, { ...look, signal });
  const codec = await videoEncoder(signal);
  const cpus = os.availableParallelism?.() ?? os.cpus().length;
  const pool = keyerPool(p.options, Math.max(1, Math.min(p.w * p.h > 2_200_000 ? 2 : 4, cpus - 1)));
  const total = Math.max(1, Math.round(p.seconds * p.fps));
  let frames = 0, weak = 0;
  async function* keyed() {
    const pending = [];
    const next = async () => {
      const done = await pending.shift();
      weak += done.weak;
      frames++;
      onProgress?.(Math.min(1, frames / total));
      return done.rgba;
    };
    for await (const frame of rawFrames(['-i', file, '-map', '0:v:0', '-an', '-vf', `fps=${p.fps},${p.pixels}`], p.w * p.h * 3, { signal, step: 'backdrop_decode' })) {
      const job = pool.run(frame);
      job.catch(() => {}); // reported when its turn comes
      pending.push(job);
      if (pending.length >= pool.size * 2) yield await next();
    }
    while (pending.length) yield await next();
  }
  try {
    const ff = open(['-y', ...p.layer, ...(scene.still ? ['-loop', '1', '-framerate', String(p.fps)] : ['-stream_loop', '-1']), '-i', scene.file,
      ...(p.hasAudio ? ['-i', file] : []), '-filter_complex',
      `${p.compose},scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709[v]`, '-map', '[v]',
      ...(p.hasAudio ? ['-map', '2:a:0', '-af', 'aresample=async=1:first_pts=0', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'] : []),
      ...codec, ...BT709, '-t', p.seconds.toFixed(3), '-movflags', '+faststart', '-f', 'mp4', output], 'pipe', { signal, step: 'backdrop_encode' });
    const fed = await pipeline(Readable.from(keyed(), { objectMode: false }), ff.child.stdin).then(() => null, e => e);
    // A closed pipe only says that FFmpeg stopped reading; its own exit tells why. Anything else came from the frames.
    if (fed && !['EPIPE', 'EOF', 'ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED'].includes(fed.code)) {
      ff.stop();
      await ff.done.catch(() => {});
      throw fed;
    }
    await ff.done;
  } finally {
    await pool.close();
  }
  const made = await probe(output, { signal, step: 'backdrop' });
  if (!made.video || !frames || Math.abs((made.video.duration ?? made.duration ?? 0) - frames / p.fps) > 0.15) {
    throw new MediaError('TOOL_FAILED', '换背景的结果不完整，请重试', { step: 'backdrop' });
  }
  return { frames, width: p.w, height: p.h, ...edgeWarning(weak / frames) };
}
