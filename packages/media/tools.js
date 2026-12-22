// 本机媒体工具：FFmpeg / ffprobe 与 macOS 系统语音。只在本机运行，不联网、不花钱。
// 每个调用都可取消（AbortSignal），失败时抛出带 code 与 step 的 MediaError，网页和 Agent 能定位到具体步骤。
// 机器初检的测量改用 FFmpeg 滤镜（aiduanju 用 Python 驱动）；读数的形状与 review-kit 的 judge() 一致。
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { synthesizeKokoroLine } from './kokoro.js';

export const EDGE_TTS_VOICES = Object.freeze([
  { name: 'zh-CN-XiaoxiaoNeural', label: '晓晓（中文女声 · 温和自然）', language: 'zh-CN', gender: 'female' },
  { name: 'zh-CN-YunxiNeural', label: '云希（中文男声 · 阳光叙述）', language: 'zh-CN', gender: 'male' },
  { name: 'zh-CN-YunjianNeural', label: '云健（中文男声 · 沉稳解说）', language: 'zh-CN', gender: 'male' },
  { name: 'zh-CN-XiaoyiNeural', label: '晓伊（中文女声 · 活泼灵动）', language: 'zh-CN', gender: 'female' },
  { name: 'zh-CN-YunyangNeural', label: '云扬（中文男声 · 新闻播报）', language: 'zh-CN', gender: 'male' },
  { name: 'zh-CN-liaoning-XiaobeiNeural', label: '晓北（东北女声）', language: 'zh-CN', gender: 'female' },
  { name: 'zh-TW-HsiaoChenNeural', label: '曉臻（台湾女声）', language: 'zh-TW', gender: 'female' },
  { name: 'zh-HK-HiuMaanNeural', label: '曉曼（粤语女声）', language: 'zh-HK', gender: 'female' },
  { name: 'en-US-AriaNeural', label: 'Aria (English Female)', language: 'en-US', gender: 'female' },
  { name: 'en-US-GuyNeural', label: 'Guy (English Male)', language: 'en-US', gender: 'male' },
  { name: 'ja-JP-NanamiNeural', label: 'Nanami (日本語女性)', language: 'ja-JP', gender: 'female' }
]);

export class MediaError extends Error {
  constructor(code, message, details = {}) { super(message); this.code = code; this.details = details; }
}

const ffTools = ['ffmpeg', 'ffprobe'];

// Where the tools are: explicit env, then PATH, then OS-specific package-manager folders.
export function candidateDirs({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const dirs = [];
  if (platform === 'darwin') {
    dirs.push(
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/opt/local/bin',
      path.join(home, '.local', 'bin'),
      path.join(home, 'bin'),
      path.join(home, '.openbacklot', 'bin')
    );
  } else if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    dirs.push(
      path.join(localAppData, 'Microsoft', 'WindowsApps'),
      path.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
      path.join(localAppData, 'Programs', 'ffmpeg', 'bin'),
      path.join(programFiles, 'ffmpeg', 'bin'),
      path.join(programFilesX86, 'ffmpeg', 'bin'),
      path.join(home, 'scoop', 'shims'),
      path.join(home, 'scoop', 'apps', 'ffmpeg', 'current', 'bin'),
      'C:\\ffmpeg\\bin',
      'C:\\ProgramData\\chocolatey\\bin',
      path.join(home, '.openbacklot', 'bin')
    );
    // WinGet stores portable archives under Packages/Gyan.FFmpeg.../*/bin
    const wingetPkgs = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
    try {
      for (const pkg of fs.readdirSync(wingetPkgs, { withFileTypes: true })) {
        if (!pkg.isDirectory() || !/ffmpeg/i.test(pkg.name)) continue;
        const pkgDir = path.join(wingetPkgs, pkg.name);
        dirs.push(pkgDir, path.join(pkgDir, 'bin'));
        try {
          for (const sub of fs.readdirSync(pkgDir, { withFileTypes: true })) {
            if (sub.isDirectory()) dirs.push(path.join(pkgDir, sub.name, 'bin'));
          }
        } catch {}
      }
    } catch {}
  } else {
    dirs.push(
      '/usr/local/bin',
      '/usr/bin',
      '/snap/bin',
      '/home/linuxbrew/.linuxbrew/bin',
      path.join(home, '.linuxbrew', 'bin'),
      path.join(home, '.local', 'bin'),
      path.join(home, 'bin'),
      path.join(home, '.openbacklot', 'bin')
    );
  }
  return [...new Set(dirs.filter(Boolean))];
}

function findBinaryInDirs(name, dirs, platform = process.platform) {
  const exe = platform === 'win32' && !/\.exe$/i.test(name) ? name + '.exe' : name;
  for (const dir of dirs) {
    if (!dir) continue;
    const file = path.join(dir, exe);
    try { if (fs.statSync(file).isFile()) return file; } catch {}
  }
  return null;
}

function findTool(name, envName, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.home ?? os.homedir();
  const given = env[envName];
  if (given) {
    try { if (fs.statSync(given).isFile()) return given; } catch {}
    if (platform !== 'win32' || !ffTools.includes(name)) return null;
  }
  const pathDirs = (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  return findBinaryInDirs(name, [...pathDirs, ...candidateDirs({ platform, env, home })], platform);
}
let cached = null;
let cachedEnvKey = '';
export function locate({ refresh = false } = {}) {
  const envKey = [process.env.OPENBACKLOT_FFMPEG, process.env.OPENBACKLOT_FFPROBE, process.env.OPENBACKLOT_SAY, process.env.OPENBACKLOT_EDGE_TTS].map(x => x || '').join('|');
  if (cached && !refresh && cachedEnvKey === envKey) return cached;
  cachedEnvKey = envKey;
  cached = { ffmpeg: findTool('ffmpeg', 'OPENBACKLOT_FFMPEG'), ffprobe: findTool('ffprobe', 'OPENBACKLOT_FFPROBE'),
    say: process.platform === 'darwin' ? findTool('say', 'OPENBACKLOT_SAY') : null,
    edgeTts: findTool('edge-tts', 'OPENBACKLOT_EDGE_TTS'),
    windowsSapi: process.platform === 'win32' };
  return cached;
}
function need(tool, step) {
  const bin = locate()[tool];
  if (!bin) {
    const message = tool === 'say' ? '本机没有系统语音（say 只在 macOS 上有）'
      : ffTools.includes(tool) ? '本机没有找到 ' + tool + '。可直接让 OB 自动配置 FFmpeg 与 ffprobe，或提供已有工具的 bin 目录。'
        : '本机没有找到 ' + tool;
    throw new MediaError('TOOL_MISSING', message, { tool, step });
  }
  return bin;
}

// Run a tool; resolve with {stdout, stderr}. Errors keep the last lines of stderr.
export function run(tool, args, { step = tool, signal, timeoutMs = 30 * 60_000, input } = {}) {
  const bin = need(tool, step);
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new MediaError('INTERRUPTED', '已中断', { step }));
    const child = spawn(bin, args, { stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    let errSize = 0, timedOut = false, aborted = false, killTimer = null, timeoutTimer = null;
    const terminate = () => {
      try { child.kill('SIGTERM'); } catch {}
      if (!killTimer) {
        killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 3000);
        killTimer.unref?.();
      }
    };
    const onAbort = () => { aborted = true; terminate(); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timeoutTimer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
      timeoutTimer.unref?.();
    }
    const cleanup = () => {
      if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null; }
      if (killTimer) { clearTimeout(killTimer); killTimer = null; }
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => { errSize += d.length; err.push(d); while (errSize > 4 * 1024 * 1024 && err.length > 1) errSize -= err.shift().length; });
    if (input != null) child.stdin.end(input);
    child.on('error', error => {
      cleanup();
      reject(error.name === 'AbortError' || aborted
        ? new MediaError('INTERRUPTED', '已中断', { step })
        : new MediaError('TOOL_FAILED', `${tool} 无法启动：${error.message}`, { step }));
    });
    child.on('close', (code, sig) => {
      cleanup();
      const stderr = Buffer.concat(err).toString('utf8');
      if (aborted || signal?.aborted || sig === 'SIGTERM' && signal) return reject(new MediaError('INTERRUPTED', '已中断', { step }));
      if (timedOut) return reject(new MediaError('TIMEOUT', `${tool} 超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）`, { step, timeoutMs }));
      if (code === 0) return resolve({ stdout: Buffer.concat(out), stderr });
      const tail = stderr.trim().split('\n').slice(-3).join(' ').slice(0, 600);
      const full = /No space left on device|ENOSPC/i.test(stderr);
      reject(new MediaError(full ? 'DISK_FULL' : 'TOOL_FAILED', full ? '磁盘空间不足' : `${tool} 失败：${tail || '退出码 ' + code}`, { step, exitCode: code }));
    });
  });
}

export async function versions() {
  const tools = locate({ refresh: true });
  const first = async tool => { try { return (await run(tool, ['-version'], { timeoutMs: 10_000 })).stdout.toString().split('\n')[0]; } catch { return null; } };
  return {
    ffmpeg: tools.ffmpeg ? { path: tools.ffmpeg, version: await first('ffmpeg') } : null,
    ffprobe: tools.ffprobe ? { path: tools.ffprobe, version: await first('ffprobe') } : null,
    say: tools.say ? { path: tools.say, voices: await sayVoices() } : null
  };
}

// ── 探测 ──
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const rate = r => { if (!r) return null; const [a, b] = String(r).split('/').map(Number); return b ? a / b : a || null; };
export async function probe(file, { step = 'probe', signal } = {}) {
  const { stdout } = await run('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration,size,format_name,bit_rate:format_tags:stream=codec_type,codec_name,width,height,r_frame_rate,duration,sample_rate,channels,pix_fmt,color_space,color_primaries,color_transfer,bit_rate:stream_tags',
    '-of', 'json', file
  ], { step, signal, timeoutMs: 60_000 });
  let info;
  try { info = JSON.parse(stdout.toString('utf8')); } catch { throw new MediaError('TOOL_FAILED', 'ffprobe 输出无法解析', { step }); }
  const v = info.streams?.find(s => s.codec_type === 'video'), a = info.streams?.find(s => s.codec_type === 'audio');
  const subs = (info.streams ?? []).filter(s => s.codec_type === 'subtitle').map(s => ({
    codec: s.codec_name ?? null,
    language: s.tags?.language ?? null
  }));
  const duration = num(info.format?.duration);
  return {
    duration, size: num(info.format?.size), format: info.format?.format_name ?? null,
    bitRate: num(info.format?.bit_rate),
    tags: info.format?.tags ?? {},
    video: v ? {
      codec: v.codec_name, width: v.width, height: v.height, fps: rate(v.r_frame_rate),
      duration: num(v.duration) ?? duration,
      pixFmt: v.pix_fmt ?? null, colorSpace: v.color_space ?? null,
      colorPrimaries: v.color_primaries ?? null, colorTransfer: v.color_transfer ?? null,
      bitRate: num(v.bit_rate)
    } : null,
    audio: a ? {
      codec: a.codec_name, sampleRate: num(a.sample_rate), channels: a.channels ?? null,
      duration: num(a.duration) ?? duration, bitRate: num(a.bit_rate)
    } : null,
    subtitles: subs
  };
}

// ── EBU R128 / ITU-R BS.1770 实测响度与真实峰值（母版 QC 零成本核验） ──
export async function measureLoudness(file, { signal, step = 'loudness', timeoutMs = 120_000 } = {}) {
  const { stderr } = await run('ffmpeg', [
    '-hide_banner', '-nostats', '-i', file,
    '-map', '0:a:0', '-af', 'ebur128=peak=true', '-f', 'null', '-'
  ], { step, signal, timeoutMs });
  const summaryIdx = stderr.lastIndexOf('Summary:');
  const block = summaryIdx >= 0 ? stderr.slice(summaryIdx) : stderr;
  const pick = re => {
    const m = re.exec(block);
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  };
  const integratedLufs = pick(/Integrated loudness:[\s\S]*?\bI:\s*(-?[\d.]+)\s*LUFS/);
  const thresholdLufs = pick(/Integrated loudness:[\s\S]*?Threshold:\s*(-?[\d.]+)\s*LUFS/);
  const lra = pick(/Loudness range:[\s\S]*?\bLRA:\s*(-?[\d.]+)\s*LU/);
  const truePeakDbtp = pick(/True peak:[\s\S]*?Peak:\s*(-?[\d.]+)\s*dBFS/);
  const silent = integratedLufs == null || integratedLufs <= -69.5;
  return { integratedLufs, thresholdLufs, lra, truePeakDbtp, silent };
}

// ── Two-Pass Linear Loudnorm Pass-1 测量（避免单遍动态压缩抽吸感） ──
export async function measureLoudnormPass1(file, { targetI = -16, targetTp = -1.5, targetLra = 11, signal, step = 'loudnorm_pass1' } = {}) {
  const { stderr } = await run('ffmpeg', [
    '-hide_banner', '-nostats', '-i', file,
    '-map', '0:a:0',
    '-af', `loudnorm=I=${targetI}:TP=${targetTp}:LRA=${targetLra}:print_format=json`,
    '-f', 'null', '-'
  ], { step, signal, timeoutMs: 120_000 });
  const match = /\{[\s\S]*"input_i"[\s\S]*?\}/.exec(stderr);
  if (!match) return null;
  let data;
  try { data = JSON.parse(match[0]); } catch { return null; }
  const inputI = Number(data.input_i), inputTp = Number(data.input_tp), inputLra = Number(data.input_lra),
    inputThresh = Number(data.input_thresh), offset = Number(data.target_offset);
  if (![inputI, inputTp, inputLra, inputThresh, offset].every(Number.isFinite)) return null;
  if (inputI <= -69) return null;
  return { inputI, inputTp, inputLra, inputThresh, offset };
}

// ── 机器初检（读数交给 review-kit 判定） ──
const pairs = (text, startKey, endKey, until) => {
  const out = [], starts = [];
  for (const line of text.split('\n')) {
    const s = new RegExp(startKey + '[:=]\\s*([\\d.]+)').exec(line);
    if (s) starts.push(Number(s[1]));
    const e = new RegExp(endKey + '[:=]\\s*([\\d.]+)').exec(line);
    if (e && starts.length) out.push([starts.shift(), Number(e[1])]);
  }
  if(starts.length&&until>starts[0])out.push([starts[0],until]);
  return out;
};
// Only the reference scan requests frame metadata. Use the decoded PTS rather
// than the rounded scdet log or frame / nominal FPS (wrong for VFR).
function referenceScenes(buffer, step) {
  const frames = [];
  for (const block of buffer.toString('utf8').split(/^frame:/m).slice(1)) {
    const pts = /\bpts:\s*(-?\d+)/.exec(block);
    const score = /lavfi\.scd\.score=([\d.]+)/.exec(block);
    const delta = /lavfi\.scd\.mafd=([\d.]+)/.exec(block);
    if (!pts || !score || !delta) throw new MediaError('TOOL_FAILED', '无法核对参考片帧时间或画面变化', { step });
    frames.push({ time: Math.floor(Number(pts[1]) / 1000) / 1e6, score: Number(score[1]),
      delta: Number(delta[1]), hard: block.includes('lavfi.scd.time=') });
  }
  if (!frames.length) throw new MediaError('TOOL_FAILED', '参考片未解码到有效画面', { step });
  const sceneChanges = [], candidates = [];
  for (const [i, f] of frames.entries()) {
    if (f.hard) {
      if (f.time > .05) sceneChanges.push(f.time);
      continue;
    }
    // A weaker impulse above the local motion floor can be a same-camera
    // jump. Suppress sustained motion and flashes, never promote it to a cut.
    if (f.score < 6 || i < 3 || i + 3 >= frames.length) continue;
    const nearby = frames.slice(i - 3, i + 4).filter(row => row !== f).map(row => row.delta);
    if (Math.max(...nearby) * 2 >= f.delta || nearby.sort((a,b) => a-b)[3] * 4 + 2 > f.delta) continue;
    candidates.push(f.time);
  }
  return { sceneChanges, sceneCandidates: candidates };
}

export async function measure(file, { signal, step = 'measure', window, metadata, reference = false } = {}) {
  const info = metadata ?? await probe(file, { signal, step });
  const input = window ? ['-ss', String(window.start), '-t', String(window.end-window.start), '-i', file] : ['-i',file];
  const until = stream => window ? Math.max(0, Math.min(window.end, stream.duration ?? info.duration)-window.start) : stream.duration ?? info.duration;
  const report = { duration: info.duration, probe: info, video: null, audio: null };
  if (info.video) {
    const sceneFilter = reference
      ? 'metadata=mode=delete,scdet=threshold=12,settb=1/1000000000,metadata=mode=print:file=-'
      : 'scdet=threshold=12';
    const graph = `[0:v]scale=320:-2,split=2[a][b];[a]blackdetect=d=0.1:pix_th=0.1,freezedetect=n=0.003:d=0.5,${sceneFilter}[o1];[b]format=gray,blurdetect[o2]`;
    const { stdout, stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', ...input, '-filter_complex', graph, '-map', '[o1]', '-map', '[o2]', '-f', 'null', '-'], { step, signal });
    const black = [];
    for (const m of stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)) black.push([Number(m[1]), Number(m[2])]);
    const freeze = pairs(stderr, 'freezedetect\\.freeze_start', 'freezedetect\\.freeze_end', until(info.video));
    const scenes = reference ? referenceScenes(stdout, step) : { sceneChanges: [...stderr.matchAll(/lavfi\.scd\.time: ([\d.]+)/g)].map(m => Number(m[1])).filter(t => t > 0.05) };
    const blur = /blur mean: ([\d.]+)/.exec(stderr);
    const frames = [...stderr.matchAll(/frame=\s*(\d+)/g)].map(m => Number(m[1])).pop() ?? null;
    report.video = { ...info.video, duration: info.video.duration ?? info.duration, framesAnalyzed: frames ?? Math.round((info.video.fps ?? 24) * (info.duration ?? 0)),
      blackIntervals: black, freezeIntervals: freeze, ...scenes, blur: blur ? { mean: Math.round(Number(blur[1]) * 100) / 100 } : null };
  }
  if (info.audio) {
    const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', ...input, '-map', '0:a:0', '-af', 'volumedetect,silencedetect=n=-50dB:d=0.5', '-f', 'null', '-'], { step, signal });
    const mean = /mean_volume: (-?[\d.]+) dB/.exec(stderr), max = /max_volume: (-?[\d.]+) dB/.exec(stderr);
    const silences = pairs(stderr, 'silence_start', 'silence_end', until(info.audio));
    report.audio = { ...info.audio, meanDb: mean ? Number(mean[1]) : null, maxDb: max ? Number(max[1]) : null, silences };
  }
  return report;
}

function parseSignalStats(text) {
  const get = key => {
    const m = new RegExp(`lavfi\\.signalstats\\.${key}=([-\\d.]+)`).exec(text);
    return m ? Number(m[1]) : null;
  };
  return {
    yMin: get('YMIN'), yLow: get('YLOW'), yAvg: get('YAVG'), yHigh: get('YHIGH'), yMax: get('YMAX'),
    uAvg: get('UAVG'), vAvg: get('VAVG'), satAvg: get('SATAVG')
  };
}

/**
 * 图片灰阶与明暗分离度预检：计算亮度跨度 tonalRange 与前景/全局灰阶反差 fgBgLumaDelta。
 */
export async function measureImage(file, { signal, step = 'measure_image' } = {}) {
  const info = await probe(file, { signal, step });
  if (!info.video) throw new MediaError('INPUT_INVALID', '图片无法解码', { step });
  const [fullOut, centerOut] = await Promise.all([
    run('ffmpeg', ['-hide_banner', '-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'scale=320:-2,format=gray,signalstats,metadata=mode=print:file=-', '-f', 'null', '-'], { step, signal, timeoutMs: 30_000 }),
    run('ffmpeg', ['-hide_banner', '-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'scale=320:-2,crop=iw*0.44:ih*0.56:iw*0.28:ih*0.22,format=gray,signalstats,metadata=mode=print:file=-', '-f', 'null', '-'], { step, signal, timeoutMs: 30_000 })
  ]);
  const full = parseSignalStats(fullOut.stdout.toString('utf8'));
  const center = parseSignalStats(centerOut.stdout.toString('utf8'));
  const tonalRange = full.yHigh != null && full.yLow != null ? Math.round((full.yHigh - full.yLow) * 100) / 100 : null;
  const fgBgLumaDelta = full.yAvg != null && center.yAvg != null ? Math.round(Math.abs(center.yAvg - full.yAvg) * 100) / 100 : null;
  return {
    width: info.video.width,
    height: info.video.height,
    tonalRange,
    yAvg: full.yAvg,
    centerYAvg: center.yAvg,
    fgBgLumaDelta
  };
}

/**
 * 首尾帧叠图一致度比对：防止首尾帧背景色差造成视频中间渐变褪色。
 */
export async function compareFramePair(firstFile, lastFile, { signal, step = 'compare_frames' } = {}) {
  const [aStatsRes, bStatsRes, simRes] = await Promise.all([
    run('ffmpeg', ['-hide_banner', '-v', 'error', '-i', firstFile, '-frames:v', '1', '-vf', 'scale=320:320:force_original_aspect_ratio=decrease,signalstats,metadata=mode=print:file=-', '-f', 'null', '-'], { step, signal, timeoutMs: 30_000 }),
    run('ffmpeg', ['-hide_banner', '-v', 'error', '-i', lastFile, '-frames:v', '1', '-vf', 'scale=320:320:force_original_aspect_ratio=decrease,signalstats,metadata=mode=print:file=-', '-f', 'null', '-'], { step, signal, timeoutMs: 30_000 }),
    run('ffmpeg', ['-hide_banner', '-i', firstFile, '-i', lastFile, '-filter_complex', '[0:v]scale=320:320:flags=bilinear,setsar=1[a];[1:v]scale=320:320:flags=bilinear,setsar=1[b];[a][b]ssim', '-f', 'null', '-'], { step, signal, timeoutMs: 30_000 })
  ]);
  const a = parseSignalStats(aStatsRes.stdout.toString('utf8'));
  const b = parseSignalStats(bStatsRes.stdout.toString('utf8'));
  const ssimMatch = /All:([\d.]+)/.exec(simRes.stderr);
  const ssim = ssimMatch ? Math.round(Number(ssimMatch[1]) * 1000) / 1000 : null;
  const lumaDrift = a.yAvg != null && b.yAvg != null ? Math.round(Math.abs(a.yAvg - b.yAvg) * 100) / 100 : null;
  const chromaDrift = (a.uAvg != null && b.uAvg != null && a.vAvg != null && b.vAvg != null)
    ? Math.round(Math.max(Math.abs(a.uAvg - b.uAvg), Math.abs(a.vAvg - b.vAvg)) * 100) / 100
    : null;
  const warnings = [];
  if (lumaDrift != null && lumaDrift > 14) warnings.push(`首尾帧整体亮度漂移 ${lumaDrift}（建议 ≤ 14），视频生成易出现背景渐变明暗`);
  if (chromaDrift != null && chromaDrift > 8) warnings.push(`首尾帧色度偏移 ${chromaDrift}（建议 ≤ 8），视频生成易出现背景褪色偏色`);
  if (ssim != null && ssim < 0.35) warnings.push(`首尾帧结构相似度 SSIM=${ssim} 偏低，请核对机位与背景是否一致`);
  return { ssim, lumaDrift, chromaDrift, ok: warnings.length === 0, warnings };
}

/**
 * 零 API 成本客观美学遥测（James Cutting 亮度/视觉活跃度 + Bruce Block 光比跨度 + 声学动态范围）：
 * 按 1fps 抽样低分辨率统计，轻量快速。
 */
export async function measureAestheticTelemetry(file, { report = null, signal, step = 'aesthetic_telemetry' } = {}) {
  const info = report?.probe ?? await probe(file, { signal, step });
  const out = { video: null, audio: null };
  if (info.video) {
    try {
      const res = await run('ffmpeg', [
        '-hide_banner', '-v', 'error', '-i', file,
        '-vf', 'fps=1,scale=160:-2,signalstats,metadata=mode=print:file=-',
        '-f', 'null', '-'
      ], { step, signal, timeoutMs: 30_000 });
      const text = res.stdout.toString('utf8');
      const yAvgs = [...text.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)].map(m => Number(m[1]));
      const yLows = [...text.matchAll(/lavfi\.signalstats\.YLOW=([\d.]+)/g)].map(m => Number(m[1]));
      const yHighs = [...text.matchAll(/lavfi\.signalstats\.YHIGH=([\d.]+)/g)].map(m => Number(m[1]));
      const satAvgs = [...text.matchAll(/lavfi\.signalstats\.SATAVG=([\d.]+)/g)].map(m => Number(m[1]));
      const avg = arr => arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 100) / 100 : null;
      const meanLuma = avg(yAvgs);
      const p10Luma = avg(yLows);
      const p90Luma = avg(yHighs);
      const lumaRange = p90Luma != null && p10Luma != null ? Math.round((p90Luma - p10Luma) * 100) / 100 : null;
      const satAvg = avg(satAvgs);
      let visualActivityIndex = 0;
      if (yAvgs.length >= 2) {
        let diffs = 0;
        for (let i = 1; i < yAvgs.length; i++) diffs += Math.abs(yAvgs[i] - yAvgs[i - 1]);
        visualActivityIndex = Math.round((diffs / (yAvgs.length - 1)) * 100) / 100;
      }
      const keyTone = meanLuma == null ? null : meanLuma < 75 ? 'low_key_dark' : meanLuma > 165 ? 'high_key_bright' : 'mid_key';
      out.video = { meanLuma, p10Luma, p90Luma, lumaRange, satAvg, visualActivityIndex, keyTone, samples: yAvgs.length };
    } catch {}
  }
  const meanDb = report?.audio?.meanDb;
  const maxDb = report?.audio?.maxDb;
  if (meanDb != null && maxDb != null) {
    const dynamicRangeDb = Math.round((maxDb - meanDb) * 100) / 100;
    out.audio = {
      meanDb,
      maxDb,
      dynamicRangeDb,
      dynamicGrade: dynamicRangeDb >= 14 ? 'cinematic_wide' : dynamicRangeDb >= 8 ? 'balanced' : 'compressed_flat',
    };
  }
  return out;
}

// ── 百分比坐标网格滤镜（纯 core drawgrid，无字体依赖） ──
export function buildGridFilter(divisions = 10) {
  const n = Math.max(2, Math.min(20, Math.round(Number(divisions) || 10)));
  return `drawgrid=w=iw/${n}:h=ih/${n}:t=1:c=yellow@0.6,drawgrid=w=iw/2:h=ih/2:t=2:c=cyan@0.85`;
}

export function resolvePixelCrop(crop, srcWidth, srcHeight, step = 'frames') {
  if (crop == null) return null;
  let x, y, w, h;
  if (Array.isArray(crop) && crop.length === 4) {
    [x, y, w, h] = crop.map(Number);
  } else if (crop && typeof crop === 'object' && !Array.isArray(crop)) {
    const hasNorm = ['nx', 'ny', 'nw', 'nh'].some(k => crop[k] != null);
    if (hasNorm) {
      if (!(srcWidth > 0 && srcHeight > 0)) {
        throw new MediaError('INPUT_INVALID', '使用归一化裁剪需要已知素材宽高', { step });
      }
      const nx = Number(crop.nx ?? 0), ny = Number(crop.ny ?? 0);
      const nw = Number(crop.nw ?? 0), nh = Number(crop.nh ?? 0);
      if (!(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nw) && Number.isFinite(nh) &&
        nx >= 0 && ny >= 0 && nw > 0 && nh > 0 && nx + nw <= 1.0001 && ny + nh <= 1.0001)) {
        throw new MediaError('INPUT_INVALID', '归一化 crop 须满足 nx/ny ∈ [0,1)、nw/nh > 0 且不超出 1', { step });
      }
      x = Math.round(nx * srcWidth);
      y = Math.round(ny * srcHeight);
      w = Math.round(nw * srcWidth);
      h = Math.round(nh * srcHeight);
    } else {
      x = Number(crop.x); y = Number(crop.y);
      w = Number(crop.w ?? crop.width); h = Number(crop.h ?? crop.height);
    }
  } else {
    throw new MediaError('INPUT_INVALID', 'crop 须为 [x,y,w,h]、{x,y,w,h} 或 {nx,ny,nw,nh}', { step });
  }
  x = Math.floor(x); y = Math.floor(y); w = Math.floor(w); h = Math.floor(h);
  if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h) && x >= 0 && y >= 0 && w >= 2 && h >= 2)) {
    throw new MediaError('INPUT_INVALID', 'crop 须为源像素正整数 [x, y, width, height]', { step });
  }
  if (srcWidth > 0 && srcHeight > 0) {
    if (x >= srcWidth || y >= srcHeight) {
      throw new MediaError('INPUT_INVALID', `crop 起点 (${x},${y}) 超出素材尺寸 ${srcWidth}×${srcHeight}`, { step });
    }
    w = Math.min(w, srcWidth - x);
    h = Math.min(h, srcHeight - y);
    if (w < 2 || h < 2) throw new MediaError('INPUT_INVALID', 'crop 有效区域过小', { step });
  }
  const r4 = v => Math.round(v * 10000) / 10000;
  return {
    x, y, w, h,
    ...(srcWidth > 0 && srcHeight > 0 ? {
      nx: r4(x / srcWidth), ny: r4(y / srcHeight),
      nw: r4(w / srcWidth), nh: r4(h / srcHeight)
    } : {})
  };
}

// ── 抽帧：按原片时间点取 PNG ──
export async function frameAt(file, seconds, output, { width = 360, crop = null, grid = false, signal, step = 'frames', timestamp = false } = {}) {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const tmp = output + '.' + randomUUID() + '.png';
  let vf = '';
  const pxCrop = Array.isArray(crop) ? resolvePixelCrop(crop, 0, 0, step)
    : (crop && typeof crop === 'object' ? resolvePixelCrop(crop, crop.srcWidth || 0, crop.srcHeight || 0, step) : null);
  if (pxCrop) {
    const maxW = Math.max(width, 960);
    // VibeVideoAgent Crop-Before-Scale：先原尺寸裁切局部再保真限制最大边，避免微距文字/手部/口型被压糊
    vf = `${timestamp ? 'showinfo,' : ''}crop=${pxCrop.w}:${pxCrop.h}:${pxCrop.x}:${pxCrop.y}:exact=1,scale='min(${maxW}\\,iw)':-2`;
  } else {
    vf = (timestamp ? 'showinfo,' : '') + `scale=${width}:-2`;
  }
  if (grid) vf += ',' + buildGridFilter(typeof grid === 'number' ? grid : 10);
  try {
    const { stderr } = await run('ffmpeg', ['-v', timestamp ? 'info' : 'error', '-y',
      ...(timestamp ? ['-copyts', '-start_at_zero'] : []), '-ss', String(Math.max(0, seconds)), '-i', file, '-map', '0:v:0',
      '-frames:v', '1', '-vf', vf, tmp], { step, signal, timeoutMs: 60_000 });
    if (!fs.existsSync(tmp)) throw new MediaError('TOOL_FAILED', `${seconds} 秒处没有画面`, { step });
    fs.renameSync(tmp, output);
    return timestamp ? Number(stderr.match(/\bn:\s*0\s+pts:\s*-?\d+\s+pts_time:([^\s]+)/)?.[1]) : output;
  } finally { fs.rmSync(tmp, { force: true }); }
}

// ── 审图用缩小副本：Token 按像素计，首帧和定妆照无需整张原图。原文件不动，带透明通道的图保留 PNG ──
export const reviewStillEdge = use => (use === 'sheet' ? 1536 : 1024);
const STILL_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
export async function reviewStill(file, outputBase, { maxEdge = 1024, signal, step = 'review_still' } = {}) {
  const info = await probe(file, { signal, step });
  const srcW = info.video?.width || 0;
  const srcH = info.video?.height || 0;
  if (!(srcW > 0 && srcH > 0)) throw new MediaError('TOOL_FAILED', '无法读取图片尺寸', { step });
  const edge = Math.max(240, Math.round(Number(maxEdge) || 1024));
  const source = { sourceWidth: srcW, sourceHeight: srcH };
  const mime = STILL_MIME[path.extname(file).toLowerCase()];
  if (Math.max(srcW, srcH) <= edge && mime) {
    return { path: file, mime, width: srcW, height: srcH, size: fs.statSync(file).size, resized: false, ...source };
  }
  const alpha = /rgba|bgra|argb|abgr|yuva|gbrap|^ya\d|pal8/i.test(info.video.pixFmt ?? '');
  const ext = alpha ? '.png' : '.jpg';
  const output = outputBase + ext;
  if (!fs.existsSync(output)) {
    fs.mkdirSync(path.dirname(output), { recursive: true });
    const tmp = output + '.' + randomUUID() + ext;
    try {
      await run('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-i', file, '-frames:v', '1',
        '-vf', `scale='min(${edge}\\,iw)':'min(${edge}\\,ih)':force_original_aspect_ratio=decrease:flags=lanczos`,
        ...(alpha ? [] : ['-q:v', '3']), tmp], { step, signal, timeoutMs: 30_000 });
      if (!fs.existsSync(tmp)) throw new MediaError('TOOL_FAILED', '无法生成审图副本', { step });
      fs.renameSync(tmp, output);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  const made = await probe(output, { signal, step });
  return { path: output, mime: STILL_MIME[ext], width: made.video?.width ?? null, height: made.video?.height ?? null,
    size: fs.statSync(output).size, resized: true, ...source };
}

// ── 图片细节检视：局部裁切放大 + 坐标网格叠加（零外部依赖，纯 FFmpeg） ──
export async function sampleImageRegion(file, output, { crop = null, grid = false, width = 720, signal, step = 'inspect_image' } = {}) {
  const info = await probe(file, { signal, step });
  const srcW = info.video?.width || 0;
  const srcH = info.video?.height || 0;
  if (!(srcW > 0 && srcH > 0)) throw new MediaError('TOOL_FAILED', '无法读取图片尺寸', { step });
  const pxCrop = resolvePixelCrop(crop, srcW, srcH, step);
  const targetW = Math.max(160, Math.min(1440, Math.round(Number(width) || 720)));
  const filters = [];
  if (pxCrop) {
    filters.push(`crop=${pxCrop.w}:${pxCrop.h}:${pxCrop.x}:${pxCrop.y}:exact=1`);
    filters.push(`scale=${targetW}:-2:flags=lanczos`);
  } else {
    filters.push(`scale='min(${targetW}\\,iw)':-2:flags=lanczos`);
  }
  if (grid) filters.push(buildGridFilter(typeof grid === 'number' ? grid : 10));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const tmp = output + '.' + randomUUID() + '.png';
  try {
    await run('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-i', file, '-frames:v', '1', '-vf', filters.join(','), tmp], { step, signal, timeoutMs: 30_000 });
    if (!fs.existsSync(tmp)) throw new MediaError('TOOL_FAILED', '无法导出图片检视图', { step });
    fs.renameSync(tmp, output);
    return { file: output, width: srcW, height: srcH, ...(pxCrop ? { crop: pxCrop } : {}), ...(grid ? { grid: typeof grid === 'number' ? grid : 10 } : {}) };
  } finally { fs.rmSync(tmp, { force: true }); }
}

// ── 图片主体包围盒与圆心/半径自动检测（支持双面图左右拆半，纯 FFmpeg + Node，无 Python 依赖） ──
export async function detectImageBounds(file, { splitHalves = false, threshold = 28, signal, step = 'inspect_image' } = {}) {
  const info = await probe(file, { signal, step });
  const srcW = info.video?.width || 0;
  const srcH = info.video?.height || 0;
  if (!(srcW > 0 && srcH > 0)) throw new MediaError('TOOL_FAILED', '无法读取图片尺寸', { step });
  const maxDim = 320;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const dw = Math.max(8, Math.round(srcW * scale));
  const dh = Math.max(8, Math.round(srcH * scale));
  const { stdout } = await run('ffmpeg', [
    '-hide_banner', '-v', 'error', '-i', file,
    '-frames:v', '1', '-vf', `scale=${dw}:${dh}:flags=area`,
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'
  ], { step, signal, timeoutMs: 30_000 });
  if (!Buffer.isBuffer(stdout) || stdout.length < dw * dh * 3) {
    throw new MediaError('TOOL_FAILED', '无法解码图片像素进行主体检测', { step });
  }
  const px = (x, y) => {
    const i = (y * dw + x) * 3;
    return [stdout[i], stdout[i + 1], stdout[i + 2]];
  };
  const corners = [
    px(0, 0), px(dw - 1, 0), px(0, dh - 1), px(dw - 1, dh - 1),
    px(Math.min(2, dw - 1), Math.min(2, dh - 1)),
    px(Math.max(0, dw - 3), Math.min(2, dh - 1))
  ];
  const bg = [0, 1, 2].map(c => Math.round(corners.reduce((a, v) => a + v[c], 0) / corners.length));
  const threshSq = Math.max(8, Number(threshold) || 28) ** 2;
  const r4 = v => Math.round(v * 10000) / 10000;
  const scanRange = (x0, x1) => {
    let minX = x1, maxX = -1, minY = dh, maxY = -1;
    for (let y = 0; y < dh; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * dw + x) * 3;
        const dr = stdout[i] - bg[0], dg = stdout[i + 1] - bg[1], db = stdout[i + 2] - bg[2];
        if (dr * dr + dg * dg + db * db > threshSq) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    const bx = Math.max(0, Math.round((minX / dw) * srcW));
    const by = Math.max(0, Math.round((minY / dh) * srcH));
    const bx2 = Math.min(srcW, Math.round(((maxX + 1) / dw) * srcW));
    const by2 = Math.min(srcH, Math.round(((maxY + 1) / dh) * srcH));
    const bw = Math.max(1, bx2 - bx), bh = Math.max(1, by2 - by);
    return {
      x: bx, y: by, w: bw, h: bh,
      cx: Math.round((bx + bw / 2) * 10) / 10,
      cy: Math.round((by + bh / 2) * 10) / 10,
      r: Math.round((Math.min(bw, bh) / 2) * 10) / 10,
      nx: r4(bx / srcW), ny: r4(by / srcH), nw: r4(bw / srcW), nh: r4(bh / srcH)
    };
  };
  const full = scanRange(0, dw);
  if (!splitHalves) return { width: srcW, height: srcH, backgroundRgb: bg, full };
  const mid = Math.floor(dw / 2);
  return {
    width: srcW,
    height: srcH,
    backgroundRgb: bg,
    full,
    left: scanRange(0, mid),
    right: scanRange(mid, dw)
  };
}

// Read to the end of the video stream so VFR footage and an audio tail cannot move the selected frame.
export async function lastVideoFrame(file, duration, output) {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const tmp = output + '.' + randomUUID() + '.png';
  try {
    const { stderr } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'info', '-y', '-copyts', '-start_at_zero',
      '-noaccurate_seek', '-ss', String(Math.max(0, duration - 1)), '-i', file, '-map', '0:v:0', '-vf', 'scale=360:-2,showinfo',
      '-fps_mode', 'passthrough', '-update', '1', tmp], { step: 'frames', timeoutMs: 60000 });
    const times = [...stderr.matchAll(/\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:([^\s]+)/g)];
    const time = Number(times.at(-1)?.[1]);
    if (!Number.isFinite(time) || !fs.existsSync(tmp)) throw new MediaError('TOOL_FAILED', '无法读取本版最后一个视频帧', { step: 'frames' });
    fs.renameSync(tmp, output);
    return time;
  } finally { fs.rmSync(tmp, { force: true }); }
}

// ── macOS 系统语音 ──
export async function sayVoices() {
  if (!locate().say) return [];
  try {
    const { stdout } = await run('say', ['-v', '?'], { timeoutMs: 10_000 });
    return stdout.toString('utf8').split('\n').map(line => /^(.+?)\s{2,}([a-z]{2}_[A-Z0-9]+)\s/.exec(line)).filter(Boolean)
      .map(m => ({ name: m[1].trim(), language: m[2] }));
  } catch { return []; }
}
// Text goes through a file so dialogue punctuation is never read as an argument. Output: m4a (AAC).
export async function sayToFile({ text, voice, output, signal }) {
  const voices = await sayVoices();
  const name = voice || voices.find(v => v.language === 'zh_CN')?.name;
  if (!name || !voices.some(v => v.name === name)) throw new MediaError('VOICE_MISSING', `系统里没有名为“${voice}”的语音，请换一个音色`, { step: 'voice' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-say-'));
  const input = path.join(dir, 'line.txt'), raw = path.join(dir, 'line.m4a');
  try {
    fs.writeFileSync(input, text);
    await run('say', ['-v', name, '-o', raw, '--data-format=aac', '-f', input], { step: 'voice', signal, timeoutMs: 120_000 });
    if (!fs.existsSync(raw) || fs.statSync(raw).size < 200) throw new MediaError('TOOL_FAILED', '系统语音没有生成音频', { step: 'voice' });
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.copyFileSync(raw, output);
    return { voice: name, file: output };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// Cross-platform local voice synthesis: Kokoro, macos-say, edge-tts CLI, or Windows SAPI.
export async function synthesizeLocalVoice({ text, voice = null, engine = 'auto', output, signal }) {
  const tools = locate();
  const picked = engine === 'auto'
    ? (tools.say ? 'macos-say' : tools.edgeTts ? 'edge-tts' : tools.windowsSapi ? 'windows-sapi' : null)
    : engine;
  if (!picked) {
    throw new MediaError('TOOL_MISSING', '本机没有可用的离线语音引擎（Kokoro / macOS say / edge-tts / Windows SAPI）', { step: 'voice' });
  }
  if (picked === 'kokoro') {
    return synthesizeKokoroLine({
      text,
      voice,
      output,
      signal,
      makeError: (code, message, details) => new MediaError(code, message, { step: 'voice', ...details })
    });
  }
  if (picked === 'macos-say') {
    const res = await sayToFile({ text, voice, output, signal });
    return { ...res, engine: 'macos-say', ext: 'm4a', mime: 'audio/mp4' };
  }
  if (picked === 'edge-tts') {
    if (!tools.edgeTts) throw new MediaError('TOOL_MISSING', '未找到 edge-tts，请安装 edge-tts 或配置 OPENBACKLOT_EDGE_TTS', { step: 'voice' });
    const name = voice || 'zh-CN-XiaoxiaoNeural';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-edge-'));
    const raw = path.join(dir, 'line.mp3');
    try {
      await run('edgeTts', ['--voice', name, '--text', text, '--write-media', raw], { step: 'voice', signal, timeoutMs: 120_000 });
      if (!fs.existsSync(raw) || fs.statSync(raw).size < 200) throw new MediaError('TOOL_FAILED', 'edge-tts 没有生成音频', { step: 'voice' });
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.copyFileSync(raw, output);
      return { engine: 'edge-tts', voice: name, file: output, ext: 'mp3', mime: 'audio/mpeg' };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  if (picked === 'windows-sapi') {
    if (process.platform !== 'win32') throw new MediaError('TOOL_MISSING', 'Windows SAPI 仅在 Windows 上可用', { step: 'voice' });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-sapi-'));
    const txt = path.join(dir, 'line.txt');
    const wav = path.join(dir, 'line.wav');
    const ps1 = path.join(dir, 'say.ps1');
    try {
      fs.writeFileSync(txt, text, 'utf8');
      fs.writeFileSync(ps1, `Add-Type -AssemblyName System.Speech\n$s = New-Object System.Speech.Synthesis.SpeechSynthesizer\n$s.SetOutputToWaveFile('${wav.replace(/'/g, "''")}')\n$s.Speak([System.IO.File]::ReadAllText('${txt.replace(/'/g, "''")}', [System.Text.Encoding]::UTF8))\n$s.Dispose()\n`, 'utf8');
      await new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { signal, timeout: 120_000 }, err => err ? reject(new MediaError('TOOL_FAILED', err.message, { step: 'voice' })) : resolve()));
      if (!fs.existsSync(wav) || fs.statSync(wav).size < 200) throw new MediaError('TOOL_FAILED', 'Windows SAPI 没有生成音频', { step: 'voice' });
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.copyFileSync(wav, output);
      return { engine: 'windows-sapi', voice: voice || 'default', file: output, ext: 'wav', mime: 'audio/wav' };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  throw new MediaError('INVALID', '不支持的本机语音引擎：' + picked, { step: 'voice' });
}

// Free bytes on the volume holding dir (statfs); null when the platform cannot tell.
export function freeBytes(dir) {
  try { const s = fs.statfsSync(dir); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}

function platformLabel(platform) {
  if (platform === 'darwin') return 'macOS';
  if (platform === 'win32') return 'Windows';
  return 'Linux';
}

function detectPackageManagers({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const dirs = [...(env.PATH ?? '').split(path.delimiter).filter(Boolean), ...candidateDirs({ platform, env, home })];
  const probe = (id, bin, argsForFfmpeg, command, needsPrivilege = false) => {
    const binPath = findBinaryInDirs(bin, dirs, platform);
    if (!binPath) return null;
    return { id, bin, binPath, argsForFfmpeg, command, needsPrivilege };
  };
  if (platform === 'darwin') {
    return [
      probe('brew', 'brew', ['install', 'ffmpeg'], 'brew install ffmpeg', false),
      probe('port', 'port', ['install', 'ffmpeg'], 'sudo port install ffmpeg', true)
    ].filter(Boolean);
  }
  if (platform === 'win32') {
    return [
      probe('winget', 'winget', ['install', '-e', '--id', 'Gyan.FFmpeg', '--accept-package-agreements', '--accept-source-agreements'], 'winget install -e --id Gyan.FFmpeg', false),
      probe('scoop', 'scoop', ['install', 'ffmpeg'], 'scoop install ffmpeg', false),
      probe('choco', 'choco', ['install', 'ffmpeg', '-y'], 'choco install ffmpeg -y', true)
    ].filter(Boolean);
  }
  return [
    probe('apt-get', 'apt-get', ['install', '-y', 'ffmpeg'], 'sudo apt-get update && sudo apt-get install -y ffmpeg', true),
    probe('dnf', 'dnf', ['install', '-y', 'ffmpeg'], 'sudo dnf install -y ffmpeg', true),
    probe('pacman', 'pacman', ['-S', '--noconfirm', 'ffmpeg'], 'sudo pacman -S --noconfirm ffmpeg', true),
    probe('brew', 'brew', ['install', 'ffmpeg'], 'brew install ffmpeg', false)
  ].filter(Boolean);
}

function defaultManualCommands(platform) {
  if (platform === 'darwin') return ['brew install ffmpeg'];
  if (platform === 'win32') return ['winget install -e --id Gyan.FFmpeg', 'scoop install ffmpeg'];
  return ['sudo apt-get update && sudo apt-get install -y ffmpeg', 'sudo dnf install -y ffmpeg'];
}

function execAsync(exec, bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    exec(bin, args, opts, (error, stdout = '', stderr = '') => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      } else {
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      }
    });
  });
}

function applyToolEnvPatch(saved = {}) {
  if (saved.ffmpeg) process.env.OPENBACKLOT_FFMPEG = saved.ffmpeg;
  if (saved.ffprobe) process.env.OPENBACKLOT_FFPROBE = saved.ffprobe;
  if (saved.blender) process.env.OPENBACKLOT_BLENDER = saved.blender;
  locate({ refresh: true });
}

function portableSourceFor({ platform = process.platform, arch = process.arch } = {}) {
  if (platform === 'win32') {
    const urls = arch === 'arm64'
      ? ['https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip', 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip']
      : ['https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip', 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'];
    return { archiveType: 'zip', entries: [{ bin: 'ffmpeg.exe', urls }] };
  }
  if (platform === 'linux') {
    const target = arch === 'arm64' ? 'linuxarm64' : 'linux64';
    return {
      archiveType: 'tar.xz',
      entries: [{ bin: 'ffmpeg', urls: [`https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-${target}-gpl.tar.xz`] }]
    };
  }
  if (platform === 'darwin') {
    return {
      archiveType: 'zip',
      entries: [
        { bin: 'ffmpeg', urls: ['https://evermeet.cx/ffmpeg/getrelease/zip'] },
        { bin: 'ffprobe', urls: ['https://evermeet.cx/ffmpeg/getrelease/ffprobe/zip'] }
      ]
    };
  }
  return null;
}

function findExtractedFiles(rootDir, names, depth = 0) {
  const want = new Set(names.map(n => n.toLowerCase()));
  const found = {};
  if (depth > 4) return found;
  let entries = [];
  try { entries = fs.readdirSync(rootDir, { withFileTypes: true }); } catch { return found; }
  for (const e of entries) {
    const full = path.join(rootDir, e.name);
    if (e.isFile() && want.has(e.name.toLowerCase())) {
      const canonical = names.find(n => n.toLowerCase() === e.name.toLowerCase()) || e.name;
      if (!found[canonical]) found[canonical] = full;
    } else if (e.isDirectory()) {
      Object.assign(found, findExtractedFiles(full, names, depth + 1));
    }
  }
  return found;
}

async function downloadArchive(url, outFile, fetchImpl = fetch) {
  const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(3 * 60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1024) throw new Error('下载内容为空或损坏');
  fs.writeFileSync(outFile, buf);
}

async function extractArchive(archiveFile, archiveType, destDir, { platform, exec }) {
  fs.mkdirSync(destDir, { recursive: true });
  if (platform === 'win32') {
    try {
      await execAsync(exec, 'tar.exe', ['-xf', archiveFile, '-C', destDir], { timeout: 2 * 60_000 });
      return;
    } catch {
      await execAsync(exec, 'powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
        `Expand-Archive -LiteralPath '${archiveFile.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`
      ], { timeout: 2 * 60_000 });
      return;
    }
  }
  if (archiveType === 'tar.xz') {
    await execAsync(exec, 'tar', ['-xJf', archiveFile, '-C', destDir], { timeout: 2 * 60_000 });
    return;
  }
  try {
    await execAsync(exec, 'ditto', ['-x', '-k', archiveFile, destDir], { timeout: 2 * 60_000 });
  } catch {
    await execAsync(exec, 'unzip', ['-o', '-q', archiveFile, '-d', destDir], { timeout: 2 * 60_000 });
  }
}

async function verifyBinary(exec, file, name) {
  try {
    const { stdout } = await execAsync(exec, file, ['-version'], { timeout: 10_000, windowsHide: true });
    if (!stdout.trimStart().toLowerCase().startsWith(name + ' version ')) throw new Error('版本信息不匹配');
  } catch (err) {
    throw new MediaError('INVALID', name + ' 校验失败：' + err.message, { tool: name });
  }
}

function windowsPair(dir) {
  return { ffmpeg: path.join(dir, 'ffmpeg.exe'), ffprobe: path.join(dir, 'ffprobe.exe') };
}

function inTemp(file, env, home) {
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const roots = [env.TEMP, env.TMP, path.join(local, 'Temp')];
  if (process.platform === 'win32') roots.push(os.tmpdir());
  return roots.filter(Boolean).some(root => {
    const rel = path.relative(path.resolve(root), path.resolve(file));
    return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  });
}

// Only import explicitly selected files or a package we just downloaded. Never hunt
// for executables in Temp. Validate the copies before switching either saved path.
async function stageWindowsPair(source, baseDir, exec) {
  const parent = path.join(baseDir, 'bin');
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, 'ffmpeg-'));
  const pair = windowsPair(path.join(dir, 'bin'));
  try {
    fs.mkdirSync(path.dirname(pair.ffmpeg));
    for (const name of ffTools) {
      if (!source[name] || !fs.statSync(source[name], { throwIfNoEntry: false })?.isFile())
        throw new MediaError('NOT_FOUND', '缺少 ' + name + '.exe，请指定同时包含两个工具的 bin 目录。');
      fs.copyFileSync(source[name], pair[name], fs.constants.COPYFILE_EXCL);
    }
    for (const name of ffTools) await verifyBinary(exec, pair[name], name);
    return pair;
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

async function installPortableFfmpeg({ workspace, platform, arch, home, exec, fetchImpl }) {
  const source = portableSourceFor({ platform, arch });
  if (!source) throw new MediaError('INVALID', `当前平台 ${platform}/${arch} 暂不支持免包管理器便携版自动下载`);
  const baseDir = workspace?.home || path.join(home, '.openbacklot');
  const binDir = path.join(baseDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-ffmpeg-dl-'));
  const wantedNames = platform === 'win32' ? ['ffmpeg.exe', 'ffprobe.exe'] : ['ffmpeg', 'ffprobe'];
  try {
    for (let idx = 0; idx < source.entries.length; idx++) {
      const entry = source.entries[idx];
      const ext = source.archiveType === 'tar.xz' ? '.tar.xz' : '.zip';
      const archiveFile = path.join(workDir, `pkg-${idx}${ext}`);
      let downloaded = false;
      let lastErr = null;
      for (const url of entry.urls) {
        try {
          await downloadArchive(url, archiveFile, fetchImpl);
          downloaded = true;
          break;
        } catch (err) {
          lastErr = err;
        }
      }
      if (!downloaded) throw new MediaError('FETCH_FAILED', `下载 FFmpeg 便携包失败：${lastErr?.message || '网络不可达'}`);
      const extractDir = path.join(workDir, `ext-${idx}`);
      await extractArchive(archiveFile, source.archiveType, extractDir, { platform, exec });
      const found = findExtractedFiles(extractDir, wantedNames);
      if (platform === 'win32') {
        return await stageWindowsPair({ ffmpeg: found['ffmpeg.exe'], ffprobe: found['ffprobe.exe'] }, baseDir, exec);
      }
      for (const [name, srcPath] of Object.entries(found)) {
        const target = path.join(binDir, name);
        fs.copyFileSync(srcPath, target);
        if (platform !== 'win32') fs.chmodSync(target, 0o755);
      }
    }
    const ffmpegBin = path.join(binDir, platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    const ffprobeBin = path.join(binDir, platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
    if (!fs.existsSync(ffmpegBin) || !fs.existsSync(ffprobeBin)) {
      throw new MediaError('TOOL_FAILED', '解压后未在便携包内找到完整的 ffmpeg 与 ffprobe');
    }
    await execAsync(exec, ffmpegBin, ['-version'], { timeout: 10_000 });
    await execAsync(exec, ffprobeBin, ['-version'], { timeout: 10_000 });
    return { ffmpeg: ffmpegBin, ffprobe: ffprobeBin };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

export function inspectToolsRepair({ workspace = null, refresh = true, platform = process.platform, arch = process.arch, env = process.env, home = os.homedir() } = {}) {
  const isHostPlatform = platform === process.platform && env === process.env && home === os.homedir();
  const savedPaths = workspace?.toolPaths?.() ?? {};
  // The service hydrates saved paths on startup. Mirror that for isolated callers.
  const toolEnv = isHostPlatform ? env : {
    ...env,
    OPENBACKLOT_FFMPEG: env.OPENBACKLOT_FFMPEG || savedPaths.ffmpeg,
    OPENBACKLOT_FFPROBE: env.OPENBACKLOT_FFPROBE || savedPaths.ffprobe
  };
  const found = isHostPlatform
    ? locate({ refresh })
    : {
      ffmpeg: findTool('ffmpeg', 'OPENBACKLOT_FFMPEG', { platform, env: toolEnv, home }),
      ffprobe: findTool('ffprobe', 'OPENBACKLOT_FFPROBE', { platform, env: toolEnv, home }),
      say: platform === 'darwin' ? findTool('say', 'OPENBACKLOT_SAY', { platform, env, home }) : null,
      edgeTts: findTool('edge-tts', 'OPENBACKLOT_EDGE_TTS', { platform, env, home }),
      windowsSapi: platform === 'win32'
    };
  const managers = detectPackageManagers({ platform, env, home });
  const autoManager = managers.find(m => !m.needsPrivilege || (platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0)) ?? null;
  const hasPortable = Boolean(portableSourceFor({ platform, arch }));
  const preferredMethod = autoManager?.id ?? (hasPortable ? 'portable' : managers[0]?.id ?? null);
  const manualCommands = managers.length ? managers.map(m => m.command) : defaultManualCommands(platform);
  const pathExample = platform === 'win32'
    ? '例如 C:\\ffmpeg\\bin\\ffmpeg.exe'
    : platform === 'darwin'
      ? '例如 /opt/homebrew/bin/ffmpeg'
      : '例如 /usr/bin/ffmpeg';
  return {
    platform,
    platformLabel: platformLabel(platform),
    arch,
    ffmpegReady: Boolean(found.ffmpeg && found.ffprobe),
    tools: found,
    savedPaths,
    packageManagers: managers.map(m => ({ id: m.id, command: m.command, needsPrivilege: m.needsPrivilege })),
    canAutoInstall: Boolean(autoManager || hasPortable),
    portableSupported: hasPortable,
    preferredMethod,
    autoInstallLabel: autoManager ? autoManager.id : '便携版自动下载',
    recommendedCommands: manualCommands,
    downloadUrl: 'https://ffmpeg.org/download.html',
    pathExample
  };
}

export async function repairTool(input = {}, deps = {}) {
  const action = input.action ?? 'rescan';
  const tool = input.tool ?? 'ffmpeg';
  const workspace = deps.workspace ?? null;
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const env = deps.env ?? process.env;
  const home = deps.home ?? os.homedir();
  const exec = deps.exec ?? execFile;
  const fetchImpl = deps.fetch ?? fetch;

  if (!['inspect', 'rescan', 'set_path', 'install'].includes(action)) {
    throw new MediaError('INVALID', '工具修复 action 须为 inspect、rescan、set_path 或 install');
  }
  if (!['ffmpeg', 'ffprobe', 'blender'].includes(tool)) {
    throw new MediaError('INVALID', '仅支持修复或定位 ffmpeg、ffprobe 或 blender');
  }

  const persistFound = (patch) => {
    const clean = {};
    for (const [k, v] of Object.entries(patch)) {
      if (typeof v === 'string' && v.trim()) clean[k] = v.trim();
    }
    if (!Object.keys(clean).length) return {};
    const saved = workspace?.setToolPaths ? workspace.setToolPaths(clean) : clean;
    if (platform === process.platform && env === process.env && home === os.homedir()) applyToolEnvPatch(saved);
    return saved;
  };

  const inspect = () => inspectToolsRepair({ workspace, refresh: true, platform, arch, env, home });
  const reportWith = (report, patch) => {
    const tools = { ...report.tools, ...patch };
    return { ...report, tools, ffmpegReady: Boolean(tools.ffmpeg && tools.ffprobe) };
  };
  const baseDir = workspace?.home || path.join(home, '.openbacklot');
  const verifyFound = async report => {
    const checked = {};
    const errors = [];
    for (const name of ffTools) {
      const file = report.tools[name];
      if (!file) continue;
      try { await verifyBinary(exec, file, name); }
      catch (error) { checked[name] = null; errors.push(error.message); }
    }
    const result = reportWith(report, checked);
    return { ...result, message: errors.join('；') || (result.ffmpegReady
      ? 'FFmpeg 与 ffprobe 已通过运行校验。' : '未找到完整的 FFmpeg 与 ffprobe。') };
  };
  if (action === 'inspect') return verifyFound(inspect());

  if (action === 'set_path' || (action === 'install' && input.customPath)) {
    let raw = typeof input.customPath === 'string' ? input.customPath.trim().replace(/^["']|["']$/g, '') : '';
    if (!raw) throw new MediaError('INVALID', '请填写可执行的工具路径');
    let st;
    try { st = fs.statSync(raw); } catch { throw new MediaError('NOT_FOUND', '找不到文件：' + raw); }
    if (tool !== 'blender' && platform === 'win32') {
      const dir = st.isDirectory() ? raw : path.dirname(raw);
      const pair = windowsPair(dir);
      if (!st.isDirectory()) {
        if (!st.isFile() || !/^ff(?:mpeg|probe)\.exe$/i.test(path.basename(raw)))
          throw new MediaError('INVALID', '请指定 ffmpeg.exe、ffprobe.exe 或它们所在的 bin 目录。');
        pair[path.basename(raw).toLowerCase().split('.')[0]] = raw;
      }
      const temporary = inTemp(dir, env, home);
      const patch = temporary ? await stageWindowsPair(pair, baseDir, exec) : pair;
      if (!temporary) {
        for (const name of ffTools) {
          if (!fs.statSync(patch[name], { throwIfNoEntry: false })?.isFile())
            throw new MediaError('NOT_FOUND', '目录中缺少 ' + name + '.exe，请指定包含两个工具的 bin 目录。');
          await verifyBinary(exec, patch[name], name);
        }
      }
      const savedPaths = persistFound(patch);
      return { ...reportWith(inspect(), patch), ok: true, action, tool, savedPaths,
        method: temporary ? 'import' : 'existing', message: temporary
          ? '已将 FFmpeg 与 ffprobe 复制到工作区，校验通过并保存。' : '已校验并保存 FFmpeg 与 ffprobe。' };
    }
    if (st.isDirectory() && tool !== 'blender') {
      raw = path.join(raw, tool);
      st = fs.statSync(raw, { throwIfNoEntry: false });
    }
    if (!st?.isFile()) throw new MediaError('INVALID', '指定路径不是可执行文件：' + raw);
    const verFlag = tool === 'blender' ? '--version' : '-version';
    try {
      await execAsync(exec, raw, [verFlag], { timeout: 10_000 });
    } catch (e) {
      throw new MediaError('INVALID', `${tool} 校验未通过，无法运行该可执行文件：${e.message}`);
    }
    const patch = { [tool]: raw };
    if (tool === 'ffmpeg') {
      const sibling = path.join(path.dirname(raw), platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
      try { if (fs.statSync(sibling).isFile()) patch.ffprobe = sibling; } catch {}
    } else if (tool === 'ffprobe') {
      const sibling = path.join(path.dirname(raw), platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
      try { if (fs.statSync(sibling).isFile()) patch.ffmpeg = sibling; } catch {}
    }
    const saved = persistFound(patch);
    const report = inspectToolsRepair({ workspace, refresh: true, platform, arch, env, home });
    return { ...reportWith(report, patch), ok: true, action, tool, message: '已验证并保存 ' + tool + ' 路径', savedPaths: saved };
  }

  const rescan = async () => {
    const report = inspect();
    const candidates = {};
    for (const name of ffTools) {
      if (report.tools[name] || platform !== 'win32') continue;
      try {
        // Restrict where to PATH. Its default search also includes the working directory.
        const { stdout } = await execAsync(exec, 'where.exe', ['$PATH:' + name + '.exe'], { timeout: 5_000, windowsHide: true });
        const hit = stdout.split(/\r?\n/).map(s => s.trim()).find(file =>
          path.isAbsolute(file) && path.basename(file).toLowerCase() === name + '.exe' && fs.existsSync(file));
        if (hit) candidates[name] = hit;
      } catch {}
    }
    const result = await verifyFound(reportWith(report, candidates));
    if (!result.ffmpegReady) return { ...result, ok: false, action, tool };
    const { ffmpeg, ffprobe } = result.tools;
    if (platform === 'win32' && [ffmpeg, ffprobe].some(file => inTemp(file, env, home))) {
      if (action === 'rescan') return { ...result, ok: true, action, tool, method: 'temporary',
        message: '工具仅位于临时目录，请用 set_path 指定可信目录以保存到工作区。' };
      const patch = await stageWindowsPair({ ffmpeg, ffprobe }, baseDir, exec);
      const savedPaths = persistFound(patch);
      return { ...reportWith(result, patch), ok: true, action, tool, savedPaths, method: 'import',
        message: '已将临时工具复制到工作区并通过运行校验。' };
    }
    const savedPaths = persistFound({ ffmpeg, ffprobe });
    return { ...result, ok: true, action, tool, savedPaths, method: 'existing' };
  };

  if (action === 'rescan') return rescan();

  // action === 'install' (currently focused on ffmpeg/ffprobe)
  if (tool === 'blender') {
    const cmd = platform === 'darwin' ? 'brew install --cask blender' : platform === 'win32' ? 'winget install -e --id BlenderFoundation.Blender' : 'sudo apt-get install -y blender';
    return {
      ok: false, action, tool, manualRequired: true, command: cmd,
      message: `Blender 体积较大，建议在终端执行「${cmd}」或从 blender.org 安装后点重新扫描`,
      ...inspectToolsRepair({ workspace, refresh: true, platform, arch, env, home })
    };
  }

  const finishPortableInstall = async () => {
    const downloaded = await installPortableFfmpeg({ workspace, platform, arch, home, exec, fetchImpl });
    const saved = persistFound(downloaded);
    return {
      ...reportWith(inspect(), downloaded), ok: true, action, tool, method: 'portable', savedPaths: saved,
      message: '已自动下载便携版 FFmpeg 与 ffprobe 并绑定到工作区（无需终端与管理员权限）'
    };
  };

  if (input.method === 'portable') return finishPortableInstall();

  const managers = detectPackageManagers({ platform, env, home });
  const isAuto = !input.method || input.method === 'auto';
  if (isAuto && platform === 'win32') {
    const existing = await rescan();
    if (existing.ok) return existing;
  }
  const autoMgr = managers.find(m => !m.needsPrivilege || (platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0)) ?? null;
  const picked = isAuto ? autoMgr : (managers.find(m => m.id === input.method) ?? null);

  if (!picked) {
    if (isAuto && portableSourceFor({ platform, arch })) return finishPortableInstall();
    const cmds = defaultManualCommands(platform);
    return {
      ok: false, action, tool, manualRequired: true, command: cmds[0],
      message: `当前 ${platformLabel(platform)} 环境未检测到可直接调用的包管理器，请手动执行「${cmds[0]}」安装或填写 FFmpeg 路径`,
      ...inspectToolsRepair({ workspace, refresh: true, platform, arch, env, home })
    };
  }

  let runBin = picked.binPath;
  let runArgs = picked.argsForFfmpeg;
  if (picked.needsPrivilege) {
    if (platform === 'linux') {
      const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
      if (!isRoot) {
        let canPasswordlessSudo = false;
        try {
          await execAsync(exec, 'sudo', ['-n', 'true'], { timeout: 5_000 });
          canPasswordlessSudo = true;
        } catch {}
        if (!canPasswordlessSudo) {
          return {
            ok: false, action, tool, manualRequired: true, command: picked.command,
            message: `Linux 安装需要管理员权限，请在终端执行「${picked.command}」或改用便携版自动安装`,
            ...inspectToolsRepair({ workspace, refresh: true, platform, arch, env, home })
          };
        }
        runBin = 'sudo';
        runArgs = ['-n', picked.bin, ...picked.argsForFfmpeg];
      }
    } else {
      return {
        ok: false, action, tool, manualRequired: true, command: picked.command,
        message: `${picked.id} 安装需要管理员权限，请以管理员身份执行「${picked.command}」或改用便携版自动安装`,
        ...inspectToolsRepair({ workspace, refresh: true, platform, arch, env, home })
      };
    }
  }

  try {
    await execAsync(exec, runBin, runArgs, { timeout: 10 * 60_000 });
  } catch (e) {
    if (isAuto && portableSourceFor({ platform, arch })) return finishPortableInstall();
    const tail = String(e.stderr || e.message || '').trim().split('\n').slice(-3).join(' ').slice(0, 300);
    throw new MediaError('TOOL_FAILED', `通过 ${picked.id} 安装 FFmpeg 失败：${tail || e.message}`, { tool, method: picked.id, command: picked.command });
  }

  const installed = await rescan();
  if (!installed.ok && isAuto && portableSourceFor({ platform, arch })) return finishPortableInstall();
  return { ...installed, method: picked.id };
}

// ── 可选 C2PA Content Credentials 工具探测与签名钩子（未安装时安全降级） ──
let cachedC2pa = null;
export function detectC2paTool({ refresh = false } = {}) {
  if (cachedC2pa && !refresh) return cachedC2pa;
  const binName = process.platform === 'win32' ? 'c2patool.exe' : 'c2patool';
  const dirs = [
    ...candidateDirs(),
    path.join(os.homedir(), '.cargo', 'bin')
  ];
  let found = null;
  if (process.env.OPENBACKLOT_C2PATOOL && fs.existsSync(process.env.OPENBACKLOT_C2PATOOL)) {
    found = process.env.OPENBACKLOT_C2PATOOL;
  } else {
    for (const d of dirs) {
      const p = path.join(d, binName);
      try { if (fs.existsSync(p) && fs.statSync(p).isFile()) { found = p; break; } } catch {}
    }
  }
  cachedC2pa = {
    available: Boolean(found),
    path: found,
    note: found ? '已检测到本机 c2patool，可用于国际渠道 C2PA 加密溯源签名' : '未安装 c2patool（可选工具）；默认使用零依赖 MP4 元数据隐式标识'
  };
  return cachedC2pa;
}

export async function signC2pa({ inputFile, outputFile, manifest, c2paPath = null, signal } = {}) {
  const tool = c2paPath || detectC2paTool().path;
  if (!tool) throw new MediaError('TOOL_MISSING', '未检测到本机 c2patool，无法执行 C2PA 签名', { step: 'c2pa_sign' });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-c2pa-'));
  const manifestPath = path.join(tmpDir, 'manifest.json');
  try {
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    await new Promise((resolve, reject) => {
      const child = spawn(tool, [inputFile, '-m', manifestPath, '-o', outputFile, '-f'], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', c => { stderr += c.toString(); });
      if (signal) signal.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
      child.on('error', reject);
      child.on('close', code => code === 0 ? resolve() : reject(new MediaError('TOOL_FAILED', `c2patool 签名失败：${stderr.trim() || code}`, { step: 'c2pa_sign' })));
    });
    return { signed: true, outputFile, tool };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ── L1 零 API 成本时序伪影初检（镜内闪烁/亮度跳变/色温漂移，先于 VLM 审片拦截硬伤） ──
export async function detectTemporalArtifacts(file, { sampleFps = 2, signal, step = 'temporal_qc' } = {}) {
  const fps = Math.max(1, Math.min(4, Number(sampleFps) || 2));
  const { stdout } = await run('ffmpeg', [
    '-hide_banner', '-v', 'error', '-i', file,
    '-vf', `fps=${fps},scale=240:-2,signalstats,metadata=mode=print:file=-`,
    '-f', 'null', '-'
  ], { step, signal, timeoutMs: 45_000 });

  const text = stdout.toString('utf8');
  const frames = [];
  let cur = null;
  for (const line of text.split('\n')) {
    if (/^frame:\d+/.test(line)) {
      if (cur && cur.yAvg != null) frames.push(cur);
      cur = { yAvg: null, uAvg: null, vAvg: null };
      continue;
    }
    if (!cur) continue;
    const my = /lavfi\.signalstats\.YAVG=([-\d.]+)/.exec(line);
    if (my) cur.yAvg = Number(my[1]);
    const mu = /lavfi\.signalstats\.UAVG=([-\d.]+)/.exec(line);
    if (mu) cur.uAvg = Number(mu[1]);
    const mv = /lavfi\.signalstats\.VAVG=([-\d.]+)/.exec(line);
    if (mv) cur.vAvg = Number(mv[1]);
  }
  if (cur && cur.yAvg != null) frames.push(cur);

  if (frames.length < 2) {
    return { sampledFrames: frames.length, maxLumaJump: 0, lumaRange: 0, maxChromaDrift: 0, flickerAlert: false, driftAlert: false };
  }

  let maxLumaJump = 0;
  let minY = Infinity, maxY = -Infinity;
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (f.yAvg < minY) minY = f.yAvg;
    if (f.yAvg > maxY) maxY = f.yAvg;
    if (f.uAvg != null) { if (f.uAvg < minU) minU = f.uAvg; if (f.uAvg > maxU) maxU = f.uAvg; }
    if (f.vAvg != null) { if (f.vAvg < minV) minV = f.vAvg; if (f.vAvg > maxV) maxV = f.vAvg; }
    if (i > 0) {
      const jump = Math.abs(f.yAvg - frames[i - 1].yAvg);
      if (jump > maxLumaJump) maxLumaJump = jump;
    }
  }
  const lumaRange = Number.isFinite(maxY - minY) ? Math.round((maxY - minY) * 100) / 100 : 0;
  const uSpan = Number.isFinite(maxU - minU) ? maxU - minU : 0;
  const vSpan = Number.isFinite(maxV - minV) ? maxV - minV : 0;
  const maxChromaDrift = Math.round(Math.max(uSpan, vSpan) * 100) / 100;
  maxLumaJump = Math.round(maxLumaJump * 100) / 100;

  return {
    sampledFrames: frames.length,
    maxLumaJump,
    lumaRange,
    maxChromaDrift,
    flickerAlert: maxLumaJump >= 38,
    driftAlert: maxChromaDrift >= 16
  };
}

// ── VibeVideoAgent 零落盘信号探针：framemd5 精确相同帧连续游程、rawvideo 首尾/跨镜 RGB 像素接缝差、-xerror 严格全流解码 ──
export async function measureIdenticalFrameRun(file, { fps = null, signal, step = 'frame_run_qc' } = {}) {
  let streamFps = Number(fps) || 0;
  if (!(streamFps > 0)) {
    const info = await probe(file, { step, signal });
    streamFps = Number(info.video?.fps) || 24;
  }
  const { stdout } = await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-threads', '1', '-i', file,
    '-an', '-map', '0:v:0', '-threads', '1', '-f', 'framemd5', '-'
  ], { step, signal, timeoutMs: 60_000 });
  const hashes = stdout.toString('utf8')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'))
    .map(l => l.split(',').at(-1)?.trim())
    .filter(Boolean);
  let longest = 0, runLen = 0, prev = null;
  for (const h of hashes) {
    runLen = h === prev ? runLen + 1 : 1;
    if (runLen > longest) longest = runLen;
    prev = h;
  }
  return {
    decodedFrameCount: hashes.length,
    longestIdenticalFrameRun: longest,
    longestIdenticalFrameRunSeconds: streamFps > 0 ? Math.round((longest / streamFps) * 1000) / 1000 : 0
  };
}

async function extractRawRgbPatch(file, seconds, { side = 240, signal, step = 'rgb_seam_qc' } = {}) {
  const args = [
    '-nostdin', '-v', 'error', '-threads', '1',
    ...(seconds != null && seconds > 0 ? ['-ss', String(Math.max(0, seconds))] : []),
    '-i', file, '-an', '-map', '0:v:0',
    '-vf', `scale=${side}:${side}:flags=bilinear,format=rgb24`,
    '-frames:v', '1', '-f', 'rawvideo', '-'
  ];
  const { stdout } = await run('ffmpeg', args, { step, signal, binary: true, timeoutMs: 30_000 });
  const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout, 'binary');
  const expected = side * side * 3;
  return buf.length >= expected ? buf.subarray(0, expected) : null;
}

export async function measureRgbSeam(fileA, fileB = null, { timeA = null, timeB = 0, side = 240, signal, step = 'rgb_seam_qc' } = {}) {
  let bufA = null, bufB = null;
  if (fileB == null) {
    const info = await probe(fileA, { step, signal });
    const dur = info.video?.duration ?? info.duration ?? 0;
    bufA = await extractRawRgbPatch(fileA, 0, { side, signal, step });
    bufB = await extractRawRgbPatch(fileA, Math.max(0, dur - 0.06), { side, signal, step });
  } else {
    let tA = timeA;
    if (tA == null) {
      const info = await probe(fileA, { step, signal });
      const dur = info.video?.duration ?? info.duration ?? 0;
      tA = Math.max(0, dur - 0.06);
    }
    [bufA, bufB] = await Promise.all([
      extractRawRgbPatch(fileA, tA, { side, signal, step }),
      extractRawRgbPatch(fileB, Math.max(0, Number(timeB) || 0), { side, signal, step })
    ]);
  }
  if (!bufA || !bufB || bufA.length !== bufB.length || bufA.length === 0) {
    return null;
  }
  let sumDiff = 0, gt8 = 0;
  const len = bufA.length;
  for (let i = 0; i < len; i++) {
    const d = Math.abs(bufA[i] - bufB[i]);
    sumDiff += d;
    if (d > 8) gt8++;
  }
  const meanAbsDiff = Math.round((sumDiff / len) * 100) / 100;
  const changedFractionGt8 = Math.round((gt8 / len) * 1000) / 1000;
  return {
    meanAbsDiff,
    changedFractionGt8,
    normalizedDiff: Math.round((meanAbsDiff / 255) * 1000) / 1000,
    seamless: meanAbsDiff <= 26
  };
}

export async function verifyBitstreamDecode(file, { signal, step = 'bitstream_decode_qc' } = {}) {
  try {
    await run('ffmpeg', [
      '-nostdin', '-v', 'error', '-xerror', '-threads', '1',
      '-i', file, '-map', '0:v:0', '-map', '0:a?', '-f', 'null', '-'
    ], { step, signal, timeoutMs: 120_000 });
    return { passed: true, error: null };
  } catch (err) {
    return { passed: false, error: String(err?.message || err).slice(0, 300) };
  }
}
