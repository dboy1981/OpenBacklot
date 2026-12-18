// Built-in 48 kHz drum & cinematic/editing stinger sound bank, with optional
// user/CC0 WAV sample pack overrides (<project>/00-音乐/采样包/<slot>.wav).
import fs from 'node:fs';
import path from 'node:path';

export const SAMPLE_RATE = 48000;
const TAU = Math.PI * 2;
const { sin, cos, exp, tanh, min, max, abs, PI } = Math;
const MAX_SAMPLE_BYTES = 4 * 1024 * 1024;
const ALLOWED_SLOTS = new Set(['kick', 'snare', 'hat', 'open', 'wood', 'boom', 'riser', 'whoosh', 'hit', 'pop', 'drop', 'slate', 'bell', 'rain', 'keypress', 'punch']);

export const STINGER_PRESETS = Object.freeze({
  slate: Object.freeze({ label:'场记板', defaultDuration:.45, defaultVolume:.65 }),
  bell: Object.freeze({ label:'电车铃', defaultDuration:1.55, defaultVolume:.36 }),
  rain: Object.freeze({ label:'雨声', defaultDuration:4, defaultVolume:.32 }),
  keypress: Object.freeze({ label:'键击', defaultDuration:.2, defaultVolume:.48 }),
  punch: Object.freeze({ label:'打票', defaultDuration:.36, defaultVolume:.6 }),
  boom: Object.freeze({ label: '低频重击 Boom', defaultDuration: 1.4, defaultVolume: 0.55 }),
  riser: Object.freeze({ label: '上升扫频 Riser', defaultDuration: 1.5, defaultVolume: 0.48 }),
  whoosh: Object.freeze({ label: '转场破空 Whoosh', defaultDuration: 0.65, defaultVolume: 0.5 }),
  hit: Object.freeze({ label: '卡点重音 Hit', defaultDuration: 0.45, defaultVolume: 0.58 }),
  pop: Object.freeze({ label: '弹卡提示 Pop', defaultDuration: 0.22, defaultVolume: 0.45 }),
  drop: Object.freeze({ label: '卡点切入 Drop', defaultDuration: 0.95, defaultVolume: 0.58 })
});
export const STINGER_KINDS = Object.freeze(Object.keys(STINGER_PRESETS));

export const BGM_TONES = Object.freeze({
  none: Object.freeze({ label: '原声', filter: '' }),
  bass_boost: Object.freeze({
    label: '重低音增强',
    filter: 'bass=g=5.5:f=95:w=0.65,acompressor=threshold=-14dB:ratio=2.2:attack=12:release=140'
  }),
  club_punch: Object.freeze({
    label: '动感鼓感',
    filter: 'bass=g=6.5:f=90:w=0.6,treble=g=2.8:f=6500:w=0.7,acompressor=threshold=-16dB:ratio=3:attack=8:release=110:makeup=1.5'
  }),
  warm_lofi: Object.freeze({
    label: '复古暖调',
    filter: 'highpass=f=45,lowpass=f=4800,equalizer=f=280:t=q:w=1.1:g=2.5'
  })
});
export const BGM_TONE_KEYS = Object.freeze(Object.keys(BGM_TONES));

export function bgmToneFilter(tone = 'none') {
  if (!tone || tone === 'none') return '';
  if (!Object.hasOwn(BGM_TONES, tone)) throw new RangeError('未知的配乐音色预设：' + tone);
  return BGM_TONES[tone].filter;
}

export function bgmSpeedFilter(speed = 1) {
  const s = Number(speed);
  if (!Number.isFinite(s) || s < 0.75 || s > 1.25) throw new RangeError('配乐速度须在 0.75 至 1.25 之间');
  return abs(s - 1) < 0.001 ? '' : `atempo=${s.toFixed(4)}`;
}

function rng(seed) {
  let state = Math.imul((seed >>> 0) ^ 0x517cc1b7, 0x27d4eb2d) || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

// State-variable filter helper for resonant sweeps (whoosh / riser / snare air).
function makeSvf() {
  let low = 0, band = 0;
  return (x, freq, q = 1.4) => {
    const f = min(0.85, 2 * sin(PI * min(freq, SAMPLE_RATE * 0.42) / SAMPLE_RATE));
    const damp = 1 / max(0.55, q);
    low += f * band;
    const high = x - low - damp * band;
    band += f * high;
    return { low, band, high };
  };
}

// ──────────────────────── Optional CC0 WAV Sample Pack ────────────────────────

export function resolveProjectSampleDir(projectRoot) {
  if (typeof projectRoot !== 'string' || !projectRoot) return null;
  try {
    let dir = fs.realpathSync(projectRoot);
    for (const part of ['00-音乐', '采样包']) {
      dir = path.join(dir, part);
      const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return null;
    }
    return dir;
  } catch {
    return null;
  }
}

function resampleLinear(src, fromRate, toRate) {
  if (fromRate === toRate) return src;
  const outLen = max(1, Math.round(src.length * toRate / fromRate));
  const dst = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = src[min(idx, src.length - 1)];
    const b = src[min(idx + 1, src.length - 1)];
    dst[i] = a + (b - a) * frac;
  }
  return dst;
}

export function readWaveSample(filePath) {
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return null;
  if (stat.size < 44 || stat.size > MAX_SAMPLE_BYTES) return null;
  const buf = fs.readFileSync(filePath);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;

  let fmt = null, dataOffset = -1, dataLength = 0;
  for (let pos = 12; pos + 8 <= buf.length;) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (body + size > buf.length) break;
    if (id === 'fmt ' && size >= 16) {
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14)
      };
    } else if (id === 'data') {
      dataOffset = body;
      dataLength = size;
      break;
    }
    pos = body + size + (size & 1);
  }
  if (!fmt || dataOffset < 0 || dataLength <= 0) return null;
  if (![1, 3].includes(fmt.audioFormat)) return null;
  if (![1, 2].includes(fmt.channels)) return null;
  if (fmt.sampleRate < 8000 || fmt.sampleRate > 192000) return null;
  const bytesPerSample = fmt.bitsPerSample / 8;
  if (!((fmt.audioFormat === 1 && (fmt.bitsPerSample === 16 || fmt.bitsPerSample === 24)) ||
      (fmt.audioFormat === 3 && fmt.bitsPerSample === 32))) return null;

  const frameBytes = bytesPerSample * fmt.channels;
  const frames = Math.floor(dataLength / frameBytes);
  if (frames < 8) return null;

  const rawL = new Float32Array(frames);
  const rawR = new Float32Array(frames);
  const readOne = off => {
    if (fmt.audioFormat === 3) return buf.readFloatLE(off);
    if (fmt.bitsPerSample === 16) return buf.readInt16LE(off) / 32768;
    const b0 = buf[off], b1 = buf[off + 1], b2 = buf[off + 2];
    const v = (b0 | (b1 << 8) | (b2 << 16)) << 8 >> 8;
    return v / 8388608;
  };
  let peak = 0;
  for (let i = 0; i < frames; i++) {
    const base = dataOffset + i * frameBytes;
    const l = readOne(base);
    const r = fmt.channels === 2 ? readOne(base + bytesPerSample) : l;
    rawL[i] = Number.isFinite(l) ? l : 0;
    rawR[i] = Number.isFinite(r) ? r : 0;
    peak = max(peak, abs(rawL[i]), abs(rawR[i]));
  }
  if (peak <= 1e-6) return null;
  const scale = peak > 0.98 ? 0.95 / peak : 1;
  if (scale !== 1) {
    for (let i = 0; i < frames; i++) { rawL[i] *= scale; rawR[i] *= scale; }
  }
  const left = resampleLinear(rawL, fmt.sampleRate, SAMPLE_RATE);
  const right = resampleLinear(rawR, fmt.sampleRate, SAMPLE_RATE);
  const mono = new Float32Array(left.length);
  for (let i = 0; i < left.length; i++) mono[i] = 0.5 * (left[i] + right[i]);
  return { left, right, mono };
}

export function loadSamplePack(dir) {
  if (typeof dir !== 'string' || !dir) return null;
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return null;
  const realDir = fs.realpathSync(dir);
  const pack = {};
  let loaded = 0;
  for (const slot of ALLOWED_SLOTS) {
    const candidate = path.join(realDir, slot + '.wav');
    const sample = readWaveSample(candidate);
    if (sample) {
      pack[slot] = sample;
      loaded++;
    }
  }
  return loaded > 0 ? pack : null;
}

// ───────────────────── High-Craft Procedural Drum Voices ──────────────────────

// Metallic 6-oscillator cluster modeled after classic analog hi-hat tone banks.
const HAT_RATIOS = [2255, 3344, 4070, 5753, 5940, 8800];

export function synthesizeDrumMono(kind, count, seed, style = 'electronic', samplePack = null) {
  const custom = samplePack?.[kind]?.mono;
  if (custom) {
    const out = new Float32Array(count);
    const len = min(count, custom.length);
    out.set(custom.subarray(0, len));
    const tail = min(Math.round(SAMPLE_RATE * 0.012), len);
    for (let i = 0; i < tail; i++) out[len - 1 - i] *= i / tail;
    return out;
  }

  const x = new Float32Array(count);
  const rnd = rng(seed + kind.charCodeAt(0) * 613 + (style ? style.charCodeAt(0) * 97 : 0));
  const svf = makeSvf();
  const lofi = style === 'lofi';
  const cinematic = style === 'cinematic' || style === 'suspense';
  let lp = 0, hp = 0;

  for (let i = 0; i < count; i++) {
    const t = i / SAMPLE_RATE;
    const n = rnd() * 2 - 1;
    const air = n - lp;
    lp += (n - lp) * 0.46;
    hp += (lp - hp) * 0.05;
    const mid = lp - hp;

    switch (kind) {
      case 'kick': {
        // Layered punchy 909/club kick: fast beater click + pitch-swept body + warm sub tail.
        const baseHz = cinematic ? 42 : lofi ? 48 : 50;
        const sweep = cinematic ? 2.5 : 2.35;
        const decay = cinematic ? 6.8 : style === 'electronic' ? 10.2 : 11.4;
        const phase = TAU * (baseHz * t + sweep * (1 - exp(-t * 54)) + 0.28 * (1 - exp(-t * 520)));
        const body = sin(phase) * exp(-t * decay);
        const sub = 0.34 * sin(TAU * (baseHz * 0.98) * t + 0.6 * (1 - exp(-t * 32))) * exp(-t * (decay * 0.65));
        const click = (lofi ? 0.14 : 0.32) * (air + 0.4 * sin(TAU * 2400 * t)) * exp(-t * 480);
        x[i] = tanh(1.62 * (body + sub) + click) * (1 - exp(-t * 2800));
        break;
      }
      case 'snare': {
        // Tight pitched shell + multi-tap stereo-like clap attack + sculpted snare wires.
        const shell = (0.58 * sin(TAU * (182 * t + 1.25 * (1 - exp(-t * 62)))) + 0.22 * sin(TAU * 342 * t)) * exp(-t * 23);
        const clapBurst = t < 0.032 ? exp(-((t % 0.0105) * 210)) * 0.62 : 0.44 * exp(-(t - 0.032) * 29);
        const wire = svf(n, lofi ? 1600 : 2800, 0.9);
        const rattle = (wire.band * 0.95 + wire.high * (lofi ? 0.25 : 0.58)) * exp(-t * (lofi ? 26 : 19));
        x[i] = tanh(1.25 * (shell + rattle + mid * clapBurst * 0.55));
        break;
      }
      case 'hat':
      case 'open': {
        let metal = 0;
        for (let m = 0; m < HAT_RATIOS.length; m++) {
          const sq = sin(TAU * HAT_RATIOS[m] * t);
          metal += sq >= 0 ? 0.16 : -0.16;
        }
        const f = svf(metal * 0.65 + n * 0.55, lofi ? 5400 : 7800, 1.15);
        const decay = kind === 'open' ? 14.5 : 56;
        x[i] = (f.high * (lofi ? 0.58 : 0.92) + f.band * 0.35) * exp(-t * decay);
        break;
      }
      case 'wood': {
        const tone = sin(TAU * 712 * t + 1.45 * sin(TAU * 348 * t)) + 0.35 * mid;
        x[i] = tone * exp(-t * 44);
        break;
      }
      case 'boom': {
        // Deep dramatic sub impact for cut points / reveals.
        const phase = TAU * (34 * t + 1.85 * (1 - exp(-t * 24)) + 0.42 * (1 - exp(-t * 160)));
        const sub = sin(phase) * exp(-t * 2.45);
        const harm = 0.28 * sin(phase * 2.01) * exp(-t * 5.8);
        const punch = svf(n, 360 * exp(-t * 4) + 120, 1.3).low * 0.75 * exp(-t * 14);
        x[i] = tanh(1.45 * (sub + harm + punch)) * (1 - exp(-t * 900));
        break;
      }
      case 'whoosh': {
        const u = i / max(1, count - 1);
        const env = sin(PI * u) ** 1.35;
        const sweepFreq = 260 + 1750 * (sin(PI * u) ** 1.8);
        const f = svf(n, sweepFreq, 2.2);
        x[i] = tanh(1.5 * (f.band * 0.95 + f.low * 0.22)) * env;
        break;
      }
      case 'swell':
      case 'riser': {
        const u = i / max(1, count - 1);
        const env = kind === 'swell' ? exp(-t * 6.8) : (u ** 2.15);
        const sweepFreq = kind === 'swell' ? 1400 * exp(-t * 2.4) + 320 : 240 + 3600 * (u ** 2.3);
        const f = svf(n, sweepFreq, 2.0);
        const pitch = kind === 'riser' ? 0.22 * sin(TAU * (110 * t + 165 * (u ** 2.4) * t)) * (u ** 1.6) : 0;
        x[i] = tanh(1.35 * (f.band * 0.88 + f.high * 0.22 + pitch)) * env;
        break;
      }
      default:
        x[i] = 0;
    }
  }
  return x;
}

// ───────────────────── Stereo Stinger Synthesis & Export ──────────────────────

export function synthesizeStingerStereo(kind, { duration, seed = 1337, samplePack = null } = {}) {
  if (!Object.hasOwn(STINGER_PRESETS, kind)) throw new RangeError('未知的转场音效类型：' + kind);
  const preset = STINGER_PRESETS[kind];
  const dur = Number.isFinite(duration) ? duration : preset.defaultDuration;
  if (!(dur >= 0.12 && dur <= 8)) throw new RangeError('音效时长须在 0.12 至 8 秒之间');
  const frames = Math.round(dur * SAMPLE_RATE);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);

  const custom = samplePack?.[kind];
  if (custom) {
    const len = min(frames, custom.left.length);
    left.set(custom.left.subarray(0, len));
    right.set(custom.right.subarray(0, len));
  } else {
    const rndL = rng(seed + kind.charCodeAt(0) * 911);
    const rndR = rng(seed + kind.charCodeAt(0) * 1777 + 7);
    const svfL = makeSvf();
    const svfR = makeSvf();

    for (let i = 0; i < frames; i++) {
      const t = i / SAMPLE_RATE;
      const u = i / max(1, frames - 1);
      const nL = rndL() * 2 - 1;
      const nR = rndR() * 2 - 1;
      let l = 0, r = 0;

      if (kind === 'slate' || kind === 'keypress' || kind === 'punch') {
        // Two linked impacts, with a shorter, higher rebound for the keyboard.
        const key = kind === 'keypress', metal = kind === 'punch';
        const dt = t - (key ? .043 : metal ? .092 : .018);
        const f = key ? 1100 : metal ? 1640 : 463;
        const attack = exp(-t * (key ? 130 : 92));
        const release = dt > 0 ? exp(-dt * (metal ? 69 : 120)) : 0;
        const body = sin(TAU*f*t)*exp(-t*54) + .44*sin(TAU*f*2.68*t)*exp(-t*91);
        const bounce = sin(TAU*f*1.38*dt)*release;
        const wood = body*.48 + bounce*.30 + (nL+nR)*.28*(attack+.67*release);
        l = tanh(wood+.37*nL*(attack+release));
        r = tanh(wood+.37*nR*(attack+release));
      } else if (kind === 'bell') {
        const ring = (sin(TAU*832*t)+.68*sin(TAU*1264*t)+.31*sin(TAU*2280*t)*exp(-t*4))*exp(-t*3.6);
        l = .44*ring+.12*sin(TAU*835*t)*exp(-t*4.2)+.22*nL*exp(-t*140);
        r = .44*ring+.12*sin(TAU*829*t)*exp(-t*4.2)+.22*nR*exp(-t*140);
      } else if (kind === 'rain') {
        const env = min(1,t*6,(dur-t)*4);
        l = env*(.22*svfL(nL,2400,1.2).low+.08*nL);
        r = env*(.22*svfR(nR,2700,1.2).low+.08*nR);
      } else if (kind === 'boom') {
        const phase = TAU * (34 * t + 1.9 * (1 - exp(-t * 22)) + 0.45 * (1 - exp(-t * 170)));
        const sub = sin(phase) * exp(-t * (2.2 / max(0.7, dur)));
        const body = 0.26 * sin(phase * 2.005) * exp(-t * 5.2);
        const tailL = svfL(nL, 280 * exp(-t * 2.4) + 95, 1.5).low * exp(-t * 3.8);
        const tailR = svfR(nR, 295 * exp(-t * 2.4) + 95, 1.5).low * exp(-t * 3.8);
        const crack = 0.22 * (nL + nR) * 0.5 * exp(-t * 95);
        l = tanh(1.42 * (sub + body + 0.55 * tailL + crack));
        r = tanh(1.42 * (sub + body + 0.55 * tailR + crack));
      } else if (kind === 'riser') {
        const env = (u ** 2.1) * (1 - 0.12 * (u > 0.96 ? (u - 0.96) / 0.04 : 0));
        const freq = 220 + 3900 * (u ** 2.35);
        const fL = svfL(nL, freq, 2.3);
        const fR = svfR(nR, freq * 1.03, 2.3);
        const tone = 0.28 * sin(TAU * (90 * t + 210 * (u ** 2.3) * t));
        const sub = 0.22 * sin(TAU * (45 * t + 75 * (u ** 2.0) * t));
        const shimmer = 0.12 * sin(TAU * (440 * t + 660 * (u ** 2.5) * t));
        l = tanh(1.35 * (fL.band * 0.78 + fL.high * 0.18 + tone + sub + shimmer)) * env;
        r = tanh(1.35 * (fR.band * 0.78 + fR.high * 0.18 + tone + sub - shimmer * 0.7)) * env;
      } else if (kind === 'whoosh') {
        const env = sin(PI * u) ** 1.3;
        const freq = 240 + 1950 * (sin(PI * u) ** 1.75);
        const fL = svfL(nL, freq, 2.25);
        const fR = svfR(nR, freq * 1.04, 2.25);
        // Subtle stereo motion left -> right across the transition.
        const pan = (u - 0.5) * 0.75;
        const gL = Math.sqrt(0.5 * (1 - pan));
        const gR = Math.sqrt(0.5 * (1 + pan));
        const coreL = tanh(1.48 * (fL.band * 0.92 + fL.low * 0.24)) * env;
        const coreR = tanh(1.48 * (fR.band * 0.92 + fR.low * 0.24)) * env;
        l = coreL * gL + coreR * 0.25;
        r = coreR * gR + coreL * 0.25;
      } else if (kind === 'hit') {
        const phase = TAU * (52 * t + 2.5 * (1 - exp(-t * 64)) + 0.35 * (1 - exp(-t * 540)));
        const punch = sin(phase) * exp(-t * 11.5);
        const snapL = svfL(nL, 2400, 1.1).band * 0.85 * exp(-t * 28);
        const snapR = svfR(nR, 2650, 1.1).band * 0.85 * exp(-t * 28);
        const metal = 0.18 * sin(TAU * 1380 * t) * exp(-t * 32);
        l = tanh(1.55 * (punch + snapL + metal));
        r = tanh(1.55 * (punch + snapR - metal * 0.6));
      } else if (kind === 'pop') {
        const phase = TAU * (260 * t + 1.25 * (1 - exp(-t * 85)));
        const body = sin(phase) * exp(-t * 32);
        const ping = 0.34 * sin(TAU * 980 * t) * exp(-t * 48);
        const click = 0.18 * svfL(nL, 3800, 1.2).high * exp(-t * 120);
        l = tanh(1.3 * (body + ping + click));
        r = tanh(1.3 * (body + ping * 0.96 + click * 0.9));
      } else if (kind === 'drop') {
        // Beat-entry drop: punchy 909 sub-hit + crisp wide noise crash splash.
        const phase = TAU * (44 * t + 2.4 * (1 - exp(-t * 48)) + 0.32 * (1 - exp(-t * 460)));
        const kick = sin(phase) * exp(-t * 7.2);
        const sub = 0.38 * sin(TAU * 42 * t) * exp(-t * 3.6);
        const splashL = svfL(nL, 5200, 0.85).high * 0.62 * exp(-t * 4.5);
        const splashR = svfR(nR, 5600, 0.85).high * 0.62 * exp(-t * 4.5);
        l = tanh(1.5 * (kick + sub + splashL));
        r = tanh(1.5 * (kick + sub + splashR));
      }
      left[i] = l;
      right[i] = r;
    }
  }

  // Click-free edges & safe ceiling (< 0.92 peak)
  const fadeIn = min(Math.round(SAMPLE_RATE * 0.002), Math.floor(frames * 0.1));
  const fadeOut = min(Math.round(SAMPLE_RATE * 0.025), Math.floor(frames * 0.25));
  let peak = 0;
  for (let i = 0; i < frames; i++) {
    const env = min(1, fadeIn > 0 ? i / fadeIn : 1, fadeOut > 0 ? (frames - 1 - i) / fadeOut : 1);
    left[i] *= env;
    right[i] *= env;
    peak = max(peak, abs(left[i]), abs(right[i]));
  }
  const scale = peak > 0.88 ? 0.88 / peak : 1;
  if (scale !== 1) {
    for (let i = 0; i < frames; i++) { left[i] *= scale; right[i] *= scale; }
  }
  left[0] = right[0] = left[frames - 1] = right[frames - 1] = 0;
  return { left, right, frames, duration: frames / SAMPLE_RATE, sampleRate: SAMPLE_RATE };
}

function makeWaveHeader(frames) {
  const b = Buffer.alloc(44);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + frames * 4, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(SAMPLE_RATE, 24);
  b.writeUInt32LE(SAMPLE_RATE * 4, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(frames * 4, 40);
  return b;
}

export function renderStingerWav(kind, outputPath, { duration, seed = 1337, sampleDir = null, samplePack = null } = {}) {
  const pack = samplePack ?? (sampleDir ? loadSamplePack(sampleDir) : null);
  const rendered = synthesizeStingerStereo(kind, { duration, seed, samplePack: pack });
  const pcm = Buffer.allocUnsafe(rendered.frames * 4);
  for (let i = 0; i < rendered.frames; i++) {
    pcm.writeInt16LE(Math.round(rendered.left[i] * 32767), i * 4);
    pcm.writeInt16LE(Math.round(rendered.right[i] * 32767), i * 4 + 2);
  }
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const part = outputPath + '.part';
  fs.rmSync(part, { force: true });
  try {
    fs.writeFileSync(part, Buffer.concat([makeWaveHeader(rendered.frames), pcm]));
    fs.renameSync(part, outputPath);
  } finally {
    fs.rmSync(part, { force: true });
  }
  return { file: outputPath, frames: rendered.frames, duration: rendered.duration };
}
