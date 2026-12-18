// Narration is a dry, full-length local stem. The service resolves imported
// media IDs before calling this module. No model or executable comes from a cue.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { avatarPython, runtimeRoot } from './runtime/paths.js';
import { locate, measure, MediaError, probe, run, synthesizeLocalVoice } from './tools.js';

const execute = promisify(execFile);
const adapter = fileURLToPath(new URL('./narration.py', import.meta.url));
const rate = 48000;
const samples = seconds => Math.round(seconds * rate);
const pcm = ['-f', 's16le', '-ar', String(rate), '-ac', '1'];
const step = 'narration';
const fail = (code, message, details) => new MediaError(code, message, { step, ...details });
const validTime = n => Number.isFinite(n) && n > 0 && samples(n) > 0 && samples(n) * 2 + 36 <= 0xffffffff;
const validSpeed = n => Number.isFinite(n) && n >= .5 && n <= 2;

function check(signal) {
  if (signal?.aborted) throw fail('INTERRUPTED', '旁白制作已中断。');
}

async function stage(output, extension, signal, render) {
  check(signal);
  const parent = path.dirname(output);
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, '.ob-narration-'));
  const target = path.join(dir, 'result.' + extension);
  try {
    const result = await render(dir, target);
    check(signal);
    fs.renameSync(target, output);
    return result;
  } catch (error) {
    check(signal);
    throw error;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

function localEngine(engine, voice) {
  const model = process.env.OPENBACKLOT_KOKORO_DIR || path.join(runtimeRoot(), 'models', 'kokoro-int8-multi-lang-v1_1');
  const installed = avatarPython();
  const python = process.env.OPENBACKLOT_KOKORO_PYTHON ||
    (fs.existsSync(installed) ? installed : path.join(runtimeRoot(), 'avatar-v1', 'env', 'bin', 'python3'));
  const ready = fs.existsSync(python) && ['model.int8.onnx', 'tokens.txt', 'voices.bin', 'espeak-ng-data',
    'lexicon-zh.txt', 'lexicon-us-en.txt'].every(file => fs.existsSync(path.join(model, file)));
  const sid = String(voice ?? '').trim() || '3';
  const numeric = /^\d{1,5}$/.test(sid);
  if (engine === 'kokoro' || (engine === 'auto' && ready && numeric)) {
    if (!ready) throw fail('TOOL_MISSING', '本机没有配置完整的 Kokoro 模型和 Python 环境。可选系统语音或导入录音。');
    if (!numeric) throw fail('VOICE_MISSING', 'Kokoro 音色须为本机模型的数字编号。');
    return { engine: 'kokoro', voice: sid, model, python };
  }
  // Never delegate "auto" to synthesizeLocalVoice, which also supports online engines.
  const tools = locate();
  if (engine === 'auto' || engine === 'system') engine = tools.say ? 'macos-say' : tools.windowsSapi ? 'windows-sapi' : null;
  if (!(engine === 'macos-say' && tools.say || engine === 'windows-sapi' && tools.windowsSapi)) {
    throw fail('TOOL_MISSING', '没有可用的离线系统语音。请导入录音，或配置本机 Kokoro。');
  }
  if (engine === 'windows-sapi' && voice && voice !== 'default') throw fail('VOICE_MISSING', 'Windows 旁白使用系统默认音色。');
  return { engine, voice: voice || null };
}

async function kokoro(dir, cues, { python, model, voice }, signal) {
  fs.writeFileSync(path.join(dir, 'lines.json'), JSON.stringify(cues.map(c => c.path ? null : c.text.trim())));
  try {
    await execute(python, ['-I', '-B', adapter, model, dir, voice], {
      signal, windowsHide: true, timeout: 15 * 60_000, maxBuffer: 1024 * 1024
    });
  } catch (error) {
    check(signal);
    if (error.code === 2) throw fail('VOICE_MISSING', 'Kokoro 模型中没有该音色。');
    const file = path.join(dir, 'current');
    const cue = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : null;
    throw fail('TOOL_FAILED', (cue ? '第 ' + cue + ' 句' : '') +
      (error.killed ? '本机 Kokoro 合成超时。' : '本机 Kokoro 合成失败，请检查模型、sherpa_onnx 和 soundfile。'), { cue });
  }
}

// Trim only the outer silence. Preserve breaths, tails, and pauses between words.
function activeSamples(data, cue) {
  const audio = new Int16Array(data.buffer, data.byteOffset, data.byteLength / 2);
  let peak = 0;
  for (const v of audio) peak = Math.max(peak, Math.abs(v));
  if (peak < 16) throw fail('NARRATION_SILENT', '第 ' + cue + ' 句没有可用的声音。', { cue });
  const gate = Math.max(8, peak * .004);
  let left = 0, right = audio.length;
  while (Math.abs(audio[left]) < gate) left++;
  while (Math.abs(audio[right - 1]) < gate) right--;
  return audio.subarray(Math.max(0, left - samples(.012)), right + samples(.024));
}

function normalize(audio) {
  let energy = 0, peak = 0;
  for (const v of audio) { energy += v * v; peak = Math.max(peak, Math.abs(v)); }
  // Nominal -18 dBFS mono RMS with a -2 dBFS peak ceiling and click-safe edges.
  const gain = Math.min(4125 / Math.sqrt(energy / audio.length), 26028 / peak);
  for (let i = 0; i < audio.length; i++) {
    const edge = Math.min(1, i / 120, (audio.length - 1 - i) / 120);
    audio[i] = Math.round(audio[i] * gain * edge);
  }
  return Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength);
}

async function fit(file, cue, budget, speed, maxSpeed, signal, dir) {
  const options = { step, signal, timeoutMs: 120_000 };
  // Bound each decode, including malformed or unbounded inputs. Reaching the
  // guard is an error, never permission to deliver an incomplete sentence.
  const guard = 600;
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file',
    '-i', file, '-map', '0:a:0', '-vn', '-t', String(guard), '-af', 'highpass=f=55', ...pcm, 'pipe:1'], options);
  if (stdout.length >= samples(guard) * 2) throw fail('NARRATION_TOO_LONG', '第 ' + cue + ' 句录音过长，请拆分为短句。', { cue });
  const original = activeSamples(stdout, cue);
  let tempo = Math.min(maxSpeed, Math.max(speed, original.length / budget));
  let audio = original;
  // atempo works in overlapping blocks. Verify its output and, if necessary,
  // retry from the original waveform rather than trimming the last phoneme.
  for (let pass = 0; pass < 3; pass++) {
    if (tempo !== 1) {
      const input = path.join(dir, 'sentence.pcm');
      if (pass === 0) {
        fs.writeFileSync(input, Buffer.from(original.buffer, original.byteOffset, original.byteLength));
        fs.appendFileSync(input, Buffer.alloc(samples(.06) * 2));
      }
      const res = await run('ffmpeg', ['-v', 'error', ...pcm, '-i', input, '-af', 'atempo=' + tempo,
        ...pcm, 'pipe:1'], options);
      audio = activeSamples(res.stdout, cue);
    }
    if (audio.length < samples(.04)) throw fail('NARRATION_SILENT', '第 ' + cue + ' 句的有效声音不足 40 毫秒。', { cue });
    if (audio.length <= budget) return { data: normalize(audio), speed: Number(tempo.toFixed(5)) };
    if (tempo >= maxSpeed) break;
    tempo = Math.min(maxSpeed, tempo * (audio.length + samples(.012)) / budget);
  }
  const requiredDuration = Math.ceil(audio.length / rate * 1000) / 1000;
  throw fail('NARRATION_TOO_LONG', '第 ' + cue + ' 句需要约 ' + requiredDuration + ' 秒，请缩短台词或延长时间窗。',
    { cue, requiredDuration, windowDuration: budget / rate });
}

export async function renderNarration({ cues, duration, output, voice, engine = 'auto', speed = 1, maxSpeed = 1.25, signal }) {
  check(signal);
  if (!Array.isArray(cues) || !cues.length || !validTime(duration) || !validSpeed(speed) || !validSpeed(maxSpeed)
      || maxSpeed < 1 || speed > maxSpeed
      || !['auto', 'system', 'macos-say', 'windows-sapi', 'kokoro', 'imported'].includes(engine)) {
    throw fail('INVALID_INPUT', '请检查旁白引擎、时长、语速和逐句时间窗。');
  }
  for (const [i, c] of cues.entries()) {
    if (!Number.isFinite(c?.start) || !Number.isFinite(c?.end) || c.start < (cues[i - 1]?.end ?? 0) ||
        samples(c.end) <= samples(c.start) || c.end > duration + .0005 || !validSpeed(c.speed ?? speed) || c.speed > maxSpeed ||
        (c.path ? typeof c.path !== 'string' || path.resolve(c.path) === path.resolve(output)
          : typeof c.text !== 'string' || !c.text.trim() || engine === 'imported')) {
      throw fail('INVALID_INPUT', '请检查第 ' + (i + 1) + ' 句的时间窗、语速和内容，句子不能重叠或超出成片。', { cue: i + 1 });
    }
  }
  const picked = cues.every(c => c.path) ? { engine: 'imported', voice: null } : localEngine(engine, voice);
  return stage(output, 'wav', signal, async (dir, target) => {
    if (picked.engine === 'kokoro') await kokoro(dir, cues, picked, signal);
    const raw = path.join(dir, 'timeline.pcm'), results = [];
    const fd = fs.openSync(raw, 'wx');
    try {
      fs.ftruncateSync(fd, samples(duration) * 2);
      for (const [i, c] of cues.entries()) {
        check(signal);
        const from = samples(c.start);
        const file = c.path || path.join(dir, i + (picked.engine === 'macos-say' ? '.m4a' : '.wav'));
        if (!c.path && picked.engine !== 'kokoro') {
          const result = await synthesizeLocalVoice({ ...picked, text: c.text.trim(), output: file, signal });
          picked.voice = result.voice;
        }
        const end = Math.min(samples(c.end), samples(duration));
        const line = await fit(file, i + 1, end - from, c.speed ?? speed, maxSpeed, signal, dir);
        for (let written = 0; written < line.data.length;) {
          written += fs.writeSync(fd, line.data, written, line.data.length - written, from * 2 + written);
        }
        results.push({ start: from / rate, end: (from + line.data.length / 2) / rate,
          text: typeof c.text === 'string' ? c.text.trim() : '', speed: line.speed });
      }
    } finally {
      fs.closeSync(fd);
    }
    await run('ffmpeg', ['-v', 'error', ...pcm, '-i', raw, '-c:a', 'pcm_s16le', target], { step, signal });
    return { duration, engine: picked.engine, voice: picked.voice, cues: results };
  });
}

// A single imported line may contain long intentional gaps. Restore the bed
// there too, keeping a little context outside either end of a preview.
async function speechWindows(voicePath, cues, offset, duration, signal) {
  const start = Math.max(0, offset - .8), end = offset + duration + .8;
  const { audio } = await measure(voicePath, { step, signal, window: { start, end } });
  const windows = [];
  for (const cue of cues) {
    if (cue.end < start || cue.start > end) continue;
    let cursor = cue.start;
    for (const [from, to] of audio?.silences ?? []) {
      if (start + to <= cursor) continue;
      if (start + from >= cue.end) break;
      if (start + from > cursor) windows.push({ start: cursor, end: start + from });
      cursor = start + to;
    }
    if (cursor < cue.end) windows.push({ start: cursor, end: cue.end });
  }
  return windows;
}

// A compact control track avoids a large, deeply nested FFmpeg expression.
// Build on the global clock, including transitions crossing preview boundaries.
function gainTrack(cues, offset, duration, duckDb) {
  const values = new Float32Array(Math.ceil(duration * 1000) + 64).fill(1);
  const low = 10 ** (-Math.abs(duckDb) / 20);
  const windows = [];
  for (const { start, end } of cues) {
    const from = Math.round((start - offset) * 1000), to = Math.round((end - offset) * 1000);
    if (windows.length && from - windows.at(-1).to <= 180) windows.at(-1).to = Math.max(windows.at(-1).to, to);
    else windows.push({ from, to });
  }
  for (const { from, to } of windows) {
    for (let i = Math.max(0, from - 80); i < Math.min(values.length, to + 240); i++) {
      const phase = Math.max(0, (from - i) / 80, (i - to) / 240);
      values[i] = Math.min(values[i], low + (1 - low) * (.5 - .5 * Math.cos(Math.PI * phase)));
    }
  }
  return values;
}

export async function mixNarration({ input, output, voicePath, cues, volume = 1, duckDb = 8, offset = 0, duration, signal }) {
  check(signal);
  if (!Number.isFinite(offset) || offset < 0 || !Number.isFinite(volume) || volume < 0 || volume > 10 ||
      !Number.isFinite(duckDb) || Math.abs(duckDb) > 80 || !Array.isArray(cues) ||
      cues.some(c => !Number.isFinite(c?.start) || !Number.isFinite(c.end) || c.start < 0 || c.end <= c.start) ||
      [input, voicePath].some(file => path.resolve(file) === path.resolve(output))) {
    throw fail('INVALID_INPUT', '旁白混音参数无效，输出须与原片和干声分开。');
  }
  const media = await probe(input, { step, signal });
  duration ??= media.video?.duration ?? media.duration;
  if (!media.video || !validTime(duration)) throw fail('INVALID_INPUT', '混音需要有效的视频和时长。');
  return stage(output, 'mp4', signal, async (dir, target) => {
    const count = samples(duration);
    const args = ['-v', 'error', '-nostdin', '-i', input, '-ss', String(offset), '-i', voicePath];
    const pad = 'apad=whole_len=' + count + ',atrim=end_sample=' + count + ',asetpts=N/SR/TB';
    const graph = ['[1:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=mono,pan=stereo|c0=c0|c1=c0,' +
      'volume=' + volume + ',' + pad + '[voice]'];
    if (media.audio) {
      const gain = path.join(dir, 'gain.f32');
      const windows = volume && duckDb ? await speechWindows(voicePath, cues, offset, duration, signal) : [];
      fs.writeFileSync(gain, gainTrack(windows, offset, duration, duckDb));
      args.push('-f', 'f32le', '-ar', '1000', '-ac', '1', '-i', gain);
      graph.push('[2:a]aresample=48000,pan=stereo|c0=c0|c1=c0,' + pad + '[gain]',
        '[0:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,' + pad + '[bed]',
        '[bed][gain]amultiply[ducked]', '[ducked][voice]amix=inputs=2:normalize=0[mix]');
    }
    graph.push((media.audio ? '[mix]' : '[voice]') + 'alimiter=limit=0.87:level=0:latency=1,' + pad + '[out]');
    await run('ffmpeg', [...args, '-filter_complex', graph.join(';'), '-map', '0:v:0', '-map', '[out]',
      '-map', '0:s?', '-c:v', 'copy', '-c:s', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', target],
    { step, signal, timeoutMs: 30 * 60_000 });
    return { duration, volume, duckDb };
  });
}
