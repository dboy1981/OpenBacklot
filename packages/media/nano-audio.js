// Local OB adapter. Source-time math, effects and output encoders come from the locked Nano module.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { audioEffects, audioEncoder, keptAudioRanges } from './nano/audio-edit.js';
import { buildAtempoFilters } from './speed-ramp.js';
import { MediaError, probe, run } from './tools.js';

function check(ok, message) {
  if (!ok) throw new MediaError('INVALID', message, { step: 'audio_edit' });
}

function fields(value, keys, where) {
  check(value && typeof value === 'object' && !Array.isArray(value), where + ' 须为对象');
  for (const k of Object.keys(value)) check(keys.includes(k), where + ' 不支持 ' + k);
}

const effects = ['volume', 'denoise', 'fadeIn', 'fadeOut'];
const seconds = n => n.toFixed(6);

export async function editAudio(out, options, { signal } = {}) {
  const encoder = audioEncoder(out);
  check(encoder && path.isAbsolute(out), 'path 须为 MP3、WAV、FLAC、M4A 或 AAC 绝对输出路径');
  fields(options, ['src', 'trim', 'cuts', 'splice', 'clips', 'speed', 'audio', 'sfx', 'dryRun'], 'options');
  const { src, trim, cuts, splice, clips, speed = 1, audio = {}, sfx = [], dryRun = false } = options;
  check([src, splice, clips].filter(x => x !== undefined).length === 1, 'src、splice、clips 须三选一');
  check(src !== undefined || (trim === undefined && cuts === undefined), 'trim 和 cuts 请配合 src 使用');
  check(clips === undefined || options.speed === undefined, 'clips 请在片段内设置 speed');
  check(Array.isArray(sfx) && typeof dryRun === 'boolean', 'sfx 须为数组，dryRun 须为布尔值');
  fields(audio, [...effects, 'bgm'], 'audio');
  let parts;
  if (src !== undefined) parts = [{ src, trim, cuts, speed }];
  else if (splice !== undefined) {
    check(Array.isArray(splice), 'splice 须为数组');
    parts = splice.map(p => {
      fields(p, ['src', 'start', 'end'], 'splice');
      return { src: p.src, trim: [p.start ?? 0, p.end], speed };
    });
  } else parts = clips;
  check(Array.isArray(parts) && parts.length, '音频片段不能为空');

  const inputs = [], graph = [], main = [], mix = ['[main]'];
  const files = new Map();
  async function source(file) {
    check(typeof file === 'string' && path.isAbsolute(file), '音频输入须为绝对路径');
    check(fs.existsSync(file) && fs.statSync(file).isFile(), '找不到音频文件：' + file);
    const real = fs.realpathSync(file);
    const key = process.platform === 'win32' ? real.toLowerCase() : real;
    if (!files.has(key)) {
      const { audio } = await probe(real, { signal });
      check(audio?.duration > 0, '找不到有效音轨：' + file);
      files.set(key, { real, duration: audio.duration });
    }
    return files.get(key);
  }
  function add(file, loop = false) {
    inputs.push([...(loop ? ['-stream_loop', '-1'] : []), '-vn', '-i', file]);
    return '[' + (inputs.length - 1) + ':a:0]';
  }
  const format = 'aresample=48000,aformat=channel_layouts=stereo';
  let total = 0;
  try {
    for (const part of parts) {
      fields(part, ['src', 'trim', 'cuts', 'speed', 'audio'], 'clip');
      const { real, duration } = await source(part.src);
      const { speed: rate = 1, audio: local = {} } = part;
      check(Number.isFinite(rate) && rate >= 0.25 && rate <= 4, 'speed 须为 0.25–4');
      fields(local, [...effects, 'mode'], 'clip.audio');
      check(['original', 'mute'].includes(local.mode ?? 'original'), '音轨模式须为 original 或 mute');
      const range = Array.isArray(part.trim) && part.trim.length === 2 && part.trim[1] == null
        ? [part.trim[0], duration] : part.trim;
      for (const [start, end] of keptAudioRanges(duration, range, part.cuts)) {
        const len = Number(((end - start) / rate).toFixed(3));
        check(len > 0, '音频片段过短');
        const label = '[part' + main.length + ']';
        const chain = [`atrim=start=${seconds(start)}:end=${seconds(end)}`, 'asetpts=PTS-STARTPTS', format,
          ...buildAtempoFilters(rate), ...audioEffects(local, len), 'apad=whole_dur=' + seconds(len), 'atrim=duration=' + seconds(len)];
        if (local.mode === 'mute') chain.push('volume=0');
        graph.push(add(real) + chain.join(',') + label);
        main.push(label);
        total += len;
      }
    }
    total = Number(total.toFixed(3));
    graph.push(main.join('') + `concat=n=${main.length}:v=0:a=1[main]`);
    if (audio.bgm != null) {
      fields(audio.bgm, ['src', 'volume', 'fadeIn', 'fadeOut', 'from', 'ducking'], 'audio.bgm');
      const { real, duration } = await source(audio.bgm.src);
      const { from = 0, volume = 0.14, fadeIn = 0, fadeOut = Math.min(1, total / 2), ducking = true } = audio.bgm;
      check(Number.isFinite(from) && from >= 0 && from < duration && typeof ducking === 'boolean', '无效的 bgm.from 或 ducking');
      const bed = [`atrim=start=${seconds(from)}:duration=${seconds(total)}`, 'asetpts=PTS-STARTPTS', format,
        ...audioEffects({ volume, fadeIn, fadeOut }, total)];
      graph.push(add(real, true) + bed.join(',') + '[bed]');
      if (ducking) {
        graph.push('[main]asplit=2[voice][key]', '[bed][key]sidechaincompress=threshold=0.04:ratio=6:attack=25:release=260[duck]');
        mix[0] = '[voice]';
      }
      mix.push(ducking ? '[duck]' : '[bed]');
    }
    for (const s of sfx) {
      fields(s, ['src', 'at', 'volume'], 'sfx');
      const { real } = await source(s.src);
      const { at = 0, volume = 0.7 } = s;
      check(Number.isFinite(at) && at >= 0 && at < total, 'sfx.at 须在主音轨时长内');
      const label = '[fx' + mix.length + ']';
      const chain = [format, ...audioEffects({ volume }, total), 'adelay=' + Math.round(at * 1000) + ':all=1'];
      graph.push(add(real) + chain.join(',') + label);
      mix.push(label);
    }
    const bus = mix.length === 1 ? 'anull' : `amix=inputs=${mix.length}:duration=first:normalize=0`;
    graph.push(mix.join('') + [bus, ...audioEffects(audio, total), 'asetpts=N/SR/TB'].join(',') + '[out]');
  } catch (err) {
    if (err instanceof RangeError) throw new MediaError('INVALID', err.message, { step: 'audio_edit' });
    throw err;
  }

  function protectSources() {
    if (!fs.existsSync(out)) return;
    const dest = fs.statSync(out, { bigint: true });
    const target = fs.realpathSync(out);
    for (const { real } of files.values()) {
      const stat = fs.statSync(real, { bigint: true });
      check(path.relative(real, target) !== '' && !(stat.ino && stat.ino === dest.ino && stat.dev === dest.dev), '禁止覆盖输入原件');
    }
  }
  protectSources();
  if (dryRun) return { dryRun: true, path: out, duration: total, clipCount: main.length };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = path.join(path.dirname(out), '.audio-' + randomUUID() + path.extname(out));
  try {
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-n', ...inputs.flat(), '-filter_complex', graph.join(';'),
      '-map', '[out]', '-t', seconds(total), ...encoder, '-ar', '48000', '-ac', '2', tmp], { step: 'audio_edit', signal });
    const result = await probe(tmp, { signal });
    check(!result.video && result.audio && result.duration > 0, '成品音轨检查失败');
    signal?.throwIfAborted();
    protectSources();
    fs.renameSync(tmp, out);
    return { path: out, duration: result.duration, codec: result.audio.codec, verified: true };
  } finally {
    fs.rmSync(tmp, { force: true, maxRetries: 3 });
  }
}
