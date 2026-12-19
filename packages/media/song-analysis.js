// 歌曲分析：把一首歌（MP3/WAV/M4A…）拆成 Agent 可以直接拿来设计镜头的音乐时间线。
// 全部在本机离线完成，只依赖 FFmpeg 解码：
//   - 节拍：谱通量起音包络 → 自相关估速（对数正态先验，Ellis 2007 / librosa 同思路）→ 动态规划逐拍追踪，
//     输出每一拍在原曲里的真实秒数，变速也能跟住；
//   - 小节与强拍：按低频起音强度推断 4/4 强拍相位（标注置信度，供人工核对）；
//   - 段落：小节级音色 + 色度（和声）特征自相似矩阵 + 棋盘核新颖度切分，相似段落归同一字母，
//     结合能量给出“前奏 / 主歌 / 副歌候选 / 间奏 / 尾奏”等候选角色；
//   - 能量与留白：小节能量曲线、能量突升（进鼓 / 副歌入口候选）与骤降（留白 / 断奏）；
//   - 歌词：LRC 直接取时间；纯文本歌词 + 本机 Whisper 识别时逐字对齐；
//     只有识别结果时整句标成待核对；无识别引擎时保留文本并标“待打轴”。
// 所有“推断”都带置信度或 needsReview，避免 Agent 围绕听错的词或猜错的副歌设计剧情。
import { recognizer } from './runtime/asr.js';
import { runRecognizer } from './runtime/transcribe.js';
import { readTranscript, isCaptionCredit } from './oral-asr.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, probe } from './tools.js';



export const SONG_ANALYSIS_VERSION = 1;
const SR = 22050;
const N_FFT = 2048;
const HOP = 512;
// 谱通量在 2048 点窗口刚“看到”起音时就上升，峰值系统性早于真实起音约 1.3 帧；实测补偿 30ms。
const ONSET_LATENCY = 0.03;
const r3 = v => Math.round(v * 1000) / 1000;
const r2 = v => Math.round(v * 100) / 100;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ───────────────────────── 解码 ─────────────────────────

export async function decodeMono(file, { sampleRate = SR, signal, step = 'song_decode' } = {}) {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', '-'], { step, signal, timeoutMs: 5 * 60_000 });
  const buf = Buffer.from(stdout);
  const samples = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4));
  return { samples: Float32Array.from(samples), sampleRate };
}

// ───────────────────────── 频谱 ─────────────────────────

export function fftInPlace(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

function bandEdges(sampleRate, nBands = 48, fMin = 40, fMax = 8000) {
  const bins = N_FFT / 2 + 1;
  const hz = b => b * sampleRate / N_FFT;
  const edges = [];
  for (let i = 0; i <= nBands; i++) edges.push(fMin * Math.pow(fMax / fMin, i / nBands));
  const out = [];
  for (let i = 0; i < nBands; i++) {
    let lo = Math.max(1, Math.floor(edges[i] * N_FFT / sampleRate));
    let hi = Math.min(bins - 1, Math.ceil(edges[i + 1] * N_FFT / sampleRate));
    if (hi <= lo) hi = lo + 1;
    out.push([lo, hi, hz(lo)]);
  }
  return out;
}

/**
 * 逐帧（hop=512）计算：起音强度、低频起音、RMS、频谱质心、12 维色度。
 * 帧 i 的中心时刻 = i*HOP/sampleRate（首尾补零）。
 */
export function spectralFeatures(samples, sampleRate = SR) {
  const pad = N_FFT / 2;
  const padded = new Float32Array(samples.length + 2 * pad);
  padded.set(samples, pad);
  const nFrames = Math.max(1, Math.floor((padded.length - N_FFT) / HOP) + 1);
  const win = new Float32Array(N_FFT);
  for (let i = 0; i < N_FFT; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N_FFT);
  const bands = bandEdges(sampleRate);
  const lowBandCount = bands.filter(b => b[2] < 200).length;
  const bins = N_FFT / 2 + 1;
  const pitchClass = new Int8Array(bins).fill(-1);
  for (let b = 1; b < bins; b++) {
    const f = b * sampleRate / N_FFT;
    if (f < 55 || f > 4200) continue;
    pitchClass[b] = ((Math.round(12 * Math.log2(f / 440)) % 12) + 12 + 9) % 12; // 0 = C
  }
  const onset = new Float32Array(nFrames);
  const lowOnset = new Float32Array(nFrames);
  const rms = new Float32Array(nFrames);
  const centroid = new Float32Array(nFrames);
  const chroma = Array.from({ length: nFrames }, () => new Float32Array(12));
  let prev = new Float32Array(bands.length);
  const re = new Float64Array(N_FFT), im = new Float64Array(N_FFT);
  const mag = new Float64Array(bins);
  for (let f = 0; f < nFrames; f++) {
    const off = f * HOP;
    let energy = 0;
    for (let i = 0; i < N_FFT; i++) { const s = padded[off + i]; energy += s * s; re[i] = s * win[i]; im[i] = 0; }
    rms[f] = Math.sqrt(energy / N_FFT);
    fftInPlace(re, im);
    let num = 0, den = 0;
    for (let b = 0; b < bins; b++) {
      const m = Math.hypot(re[b], im[b]);
      mag[b] = m;
      num += m * b; den += m;
      if (pitchClass[b] >= 0) chroma[f][pitchClass[b]] += m * m;
    }
    centroid[f] = den > 0 ? (num / den) * sampleRate / N_FFT : 0;
    const cur = new Float32Array(bands.length);
    let flux = 0, lowFlux = 0;
    for (let k = 0; k < bands.length; k++) {
      const [lo, hi] = bands[k];
      let s = 0;
      for (let b = lo; b < hi; b++) s += mag[b];
      cur[k] = Math.log1p(1000 * s / (hi - lo));
      const d = cur[k] - prev[k];
      if (d > 0) { flux += d; if (k < lowBandCount) lowFlux += d; }
    }
    onset[f] = f === 0 ? 0 : flux;
    lowOnset[f] = f === 0 ? 0 : lowFlux;
    prev = cur;
  }
  // 去掉缓慢起伏（局部均值），只留瞬态
  const hp = (arr, w = 16) => {
    const out = new Float32Array(arr.length);
    let acc = 0;
    const q = [];
    for (let i = 0; i < arr.length; i++) {
      q.push(arr[i]); acc += arr[i];
      if (q.length > w) acc -= q.shift();
      out[i] = Math.max(0, arr[i] - acc / q.length);
    }
    const max = out.reduce((m, v) => Math.max(m, v), 0) || 1;
    for (let i = 0; i < out.length; i++) out[i] /= max;
    return out;
  };
  return { fps: sampleRate / HOP, onset: hp(onset), lowOnset: hp(lowOnset), rms, centroid, chroma, nFrames };
}

// ───────────────────────── 速度与节拍 ─────────────────────────

/** 起音包络自相关 + 以 120 BPM 为中心的对数正态先验，返回主速度与候选。 */
export function estimateTempo(onset, fps, { minBpm = 55, maxBpm = 215, startBpm = 120, stdOctaves = 1 } = {}) {
  const n = onset.length;
  const minLag = Math.max(1, Math.floor(60 * fps / maxBpm));
  const maxLag = Math.min(n - 1, Math.ceil(60 * fps / minBpm));
  // 自相关算到 8 倍最长周期：好的拍速在 2 拍、1 小节、2 小节处也应高度自相关（梳状打分），
  // 这样能压住切分节奏（如 3+3+2）带来的伪周期。
  const acLen = Math.min(n - 1, maxLag * 8 + 2);
  const ac = new Float64Array(acLen + 1);
  for (let lag = 1; lag <= acLen; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += onset[i] * onset[i - lag];
    ac[lag] = s / (n - lag);
  }
  const at = l => (l >= 1 && l <= acLen ? ac[l] : 0);
  const scored = [];
  for (let lag = minLag + 1; lag <= maxLag; lag++) {
    const bpm = 60 * fps / lag;
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / startBpm) / stdOctaves, 2));
    const comb = at(lag) + at(2 * lag) + at(4 * lag) + at(8 * lag) + (lag % 2 === 0 ? 0.5 * at(lag / 2) : 0);
    scored.push({ lag, score: comb * prior, raw: at(lag) });
  }
  if (!scored.length) return { bpm: 120, confidence: 0, candidates: [] };
  const peaks = scored.filter((s, i) => (i === 0 || s.score >= scored[i - 1].score) && (i === scored.length - 1 || s.score >= scored[i + 1].score))
    .sort((a, b) => b.score - a.score);
  const best = peaks[0] ?? scored[0];
  // 抛物线插值得到亚帧精度
  const y0 = at(best.lag - 1), y1 = at(best.lag), y2 = at(best.lag + 1);
  const denom = y0 - 2 * y1 + y2;
  const shift = denom !== 0 ? clamp(0.5 * (y0 - y2) / denom, -0.5, 0.5) : 0;
  const bpm = 60 * fps / (best.lag + shift);
  const second = peaks.find(p => Math.abs(p.lag - best.lag) > 2);
  const confidence = second ? clamp(1 - second.score / best.score, 0, 1) : 1;
  return {
    bpm: r2(bpm),
    confidence: r2(confidence),
    candidates: peaks.slice(0, 3).map(p => r2(60 * fps / p.lag))
  };
}

/** Ellis 2007 动态规划节拍追踪：在“贴着起音”与“节拍间隔接近主速度”之间求最优。 */
export function trackBeats(onset, fps, bpm, { tightness = 100 } = {}) {
  const n = onset.length;
  const period = 60 * fps / bpm;
  if (!(period > 1) || n < period * 2) return [];
  // 局部得分：起音包络与高斯窗卷积
  const wHalf = Math.max(1, Math.round(period / 2));
  const kern = [];
  for (let k = -wHalf; k <= wHalf; k++) kern.push(Math.exp(-0.5 * Math.pow((k * 32) / period, 2)));
  const local = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = -wHalf; k <= wHalf; k++) { const j = i + k; if (j >= 0 && j < n) s += onset[j] * kern[k + wHalf]; }
    local[i] = s;
  }
  const cum = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const lo = Math.round(2 * period), hi = Math.max(1, Math.round(period / 2));
  for (let i = 0; i < n; i++) {
    let best = -Infinity, arg = -1;
    for (let lag = lo; lag >= hi; lag--) {
      const j = i - lag;
      if (j < 0) continue;
      const score = cum[j] - tightness * Math.pow(Math.log(lag / period), 2);
      if (score > best) { best = score; arg = j; }
    }
    cum[i] = local[i] + (arg >= 0 ? Math.max(0, best) : 0);
    back[i] = arg >= 0 && best > 0 ? arg : -1;
  }
  // 末拍：最后一个周期内累计得分足够高的局部极大
  const localMax = [];
  for (let i = 1; i < n - 1; i++) if (cum[i] > cum[i - 1] && cum[i] >= cum[i + 1]) localMax.push(cum[i]);
  const sorted = [...localMax].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  // 末拍取最后一个周期窗口内的真正局部极大（不能把末帧本身当成峰，否则尾部几拍会被拉弯）
  let last = -1;
  for (let i = n - 2; i >= 1; i--) {
    if (cum[i] >= 0.5 * median && cum[i] > cum[i + 1] && cum[i] >= cum[i - 1]) { last = i; break; }
  }
  if (last < 0) last = n - 1;
  const beats = [];
  for (let i = last; i >= 0; i = back[i]) { beats.push(i); if (back[i] < 0) break; }
  beats.reverse();
  // 去掉首尾静音区的弱拍
  const strength = beats.map(b => local[b]);
  const rmsS = Math.sqrt(strength.reduce((s, v) => s + v * v, 0) / Math.max(1, strength.length));
  let a = 0, z = beats.length - 1;
  while (a < z && strength[a] < 0.35 * rmsS) a++;
  while (z > a && strength[z] < 0.35 * rmsS) z--;
  return beats.slice(a, z + 1);
}

/** 按 4/4 推断强拍相位：每小节第一拍的低频起音（底鼓 / 贝斯进入）最强。 */
export function inferDownbeats(beatFrames, lowOnset, onset, { beatsPerBar = 4, rms = null } = {}) {
  if (beatFrames.length < beatsPerBar * 2) return { phase: 0, confidence: 0 };
  // 只看低频起音明显的拍（前奏里只有高频镲片的拍不参与投票）
  // 起音包络会饱和，重音主要体现在拍后几帧的响度峰值上
  const peak = i => { let p = 0; if (rms) for (let d = 0; d <= 3; d++) p = Math.max(p, rms[beatFrames[i] + d] ?? 0); return p; };
  const peaks = beatFrames.map((_, i) => peak(i));
  const pMax = peaks.reduce((a, v) => Math.max(a, v), 0) || 1;
  const val = i => Math.max(lowOnset[beatFrames[i]] ?? 0, lowOnset[beatFrames[i] + 1] ?? 0) + (onset[beatFrames[i]] ?? 0) * 0.3 + 3 * peaks[i] / pMax;
  const all = beatFrames.map((_, i) => val(i));
  const sorted = [...all].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.4)] ?? 0;
  const scores = [];
  for (let p = 0; p < beatsPerBar; p++) {
    let s = 0, c = 0;
    // 与同小节其它拍对比：强拍应比相邻拍更“重”
    for (let i = p; i + beatsPerBar - 1 < beatFrames.length + p && i < beatFrames.length; i += beatsPerBar) {
      if (all[i] <= floor) continue;
      let others = 0, k = 0;
      for (let d = 1; d < beatsPerBar; d++) if (all[i + d] != null) { others += all[i + d]; k++; }
      s += all[i] - (k ? others / k : 0); c++;
    }
    scores.push(c ? s / c : -Infinity);
  }
  const order = scores.map((s, p) => [s, p]).sort((a, b) => b[0] - a[0]);
  const top = order[0][0], second = order[1][0];
  const confidence = Number.isFinite(top) && top > 0 ? clamp((top - Math.max(0, second)) / (Math.abs(top) + 1e-6), 0, 1) : 0;
  return { phase: order[0][1], confidence: r2(confidence) };
}

// ───────────────────────── 段落与能量 ─────────────────────────

function normalizeVec(v) {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map(x => x / n);
}
const cosine = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

function percentileNorm(values, lo = 0.05, hi = 0.95) {
  const sorted = [...values].sort((a, b) => a - b);
  const pLo = sorted[Math.floor(lo * (sorted.length - 1))] ?? 0;
  const pHi = sorted[Math.floor(hi * (sorted.length - 1))] ?? 1;
  const span = pHi - pLo || 1;
  return values.map(v => clamp((v - pLo) / span, 0, 1));
}

/** 小节级特征：能量（dB）、质心、起音密度、色度。 */
export function barFeatures(bars, feats) {
  const { rms, centroid, chroma, onset, fps } = feats;
  return bars.map(bar => {
    const a = Math.max(0, Math.floor(bar.start * fps)), b = Math.max(a + 1, Math.floor(bar.end * fps));
    let e = 0, c = 0, o = 0, n = 0;
    const ch = new Array(12).fill(0);
    for (let f = a; f < b && f < rms.length; f++) {
      e += rms[f] * rms[f]; c += centroid[f]; o += onset[f]; n++;
      for (let k = 0; k < 12; k++) ch[k] += chroma[f][k];
    }
    n = Math.max(1, n);
    return { db: 10 * Math.log10(e / n + 1e-10), centroid: c / n, density: o / n, chroma: normalizeVec(ch) };
  });
}

/** 棋盘核新颖度切分（Foote 2000），返回段落边界（小节序号）。 */
export function segmentBars(barFeats, { kernel = 4, minLen = 4, maxLen = 16 } = {}) {
  const n = barFeats.length;
  if (n < minLen * 2) return [0];
  const energy = percentileNorm(barFeats.map(b => b.db));
  const bright = percentileNorm(barFeats.map(b => b.centroid));
  const dens = percentileNorm(barFeats.map(b => b.density));
  const vecs = barFeats.map((b, i) => normalizeVec([...b.chroma.map(x => x * 0.8), energy[i] * 1.6, bright[i], dens[i]]));
  const sim = (i, j) => cosine(vecs[i], vecs[j]);
  const nov = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    let s = 0;
    for (let u = -kernel; u < kernel; u++) for (let v = -kernel; v < kernel; v++) {
      const a = i + u, b = i + v;
      if (a < 0 || b < 0 || a >= n || b >= n) continue;
      const sign = (u < 0) === (v < 0) ? 1 : -1;
      s += sign * sim(a, b);
    }
    nov[i] = Math.max(0, s);
  }
  const mean = nov.reduce((s, v) => s + v, 0) / n;
  const sd = Math.sqrt(nov.reduce((s, v) => s + (v - mean) ** 2, 0) / n);
  const cands = [];
  for (let i = 1; i < n; i++) {
    if (nov[i] >= nov[i - 1] && nov[i] >= (nov[i + 1] ?? 0) && nov[i] > mean + 0.5 * sd) cands.push(i);
    // 能量阶跃也算边界（进鼓 / 断奏）
    else if (i >= 2 && Math.abs(energy[i] - (energy[i - 1] + energy[i - 2]) / 2) > 0.35) cands.push(i);
  }
  // 偏好落在 4 小节乐句线上的候选
  const phraseBonus = i => (i % 4 === 0 ? 1.25 : 1);
  const bounds = [0];
  for (const c of [...new Set(cands)].sort((a, b) => nov[b] * phraseBonus(b) - nov[a] * phraseBonus(a))) {
    if (bounds.every(b => Math.abs(b - c) >= minLen) && n - c >= Math.min(minLen, 2)) bounds.push(c);
  }
  bounds.sort((a, b) => a - b);
  // 超过 maxLen 小节的段落在内部新颖度最高处再切（流行歌一段通常 8–16 小节）
  for (let guard = 0; guard < 64; guard++) {
    const k = bounds.findIndex((b, i) => (bounds[i + 1] ?? n) - b > maxLen);
    if (k < 0) break;
    const a = bounds[k], z = bounds[k + 1] ?? n;
    let best = -1, arg = a + Math.round((z - a) / 2 / 4) * 4;
    for (let i = a + minLen; i <= z - minLen; i++) {
      const v = nov[i] * (((i - a) % 4 === 0) ? 1.5 : 1);
      if (v > best) { best = v; arg = i; }
    }
    if (arg <= a || arg >= z) break;
    bounds.splice(k + 1, 0, arg);
  }
  return bounds;
}

function labelSections(sections, barFeats) {
  const energy = percentileNorm(barFeats.map(b => b.db));
  const means = sections.map(s => {
    const idx = []; for (let i = s.barStart; i < s.barEnd; i++) idx.push(i);
    const e = idx.reduce((sum, i) => sum + energy[i], 0) / Math.max(1, idx.length);
    const ch = normalizeVec(new Array(12).fill(0).map((_, k) => idx.reduce((sum, i) => sum + barFeats[i].chroma[k], 0)));
    return { energy: e, chroma: ch };
  });
  const letters = [];
  const reps = [];
  means.forEach((m, i) => {
    let found = -1;
    reps.forEach((r, k) => { if (found < 0 && cosine(r.chroma, m.chroma) > 0.96 && Math.abs(r.energy - m.energy) < 0.15) found = k; });
    if (found < 0) { reps.push(m); found = reps.length - 1; }
    letters[i] = String.fromCharCode(65 + Math.min(found, 25));
  });
  const counts = letters.reduce((acc, l) => ({ ...acc, [l]: (acc[l] ?? 0) + 1 }), {});
  const maxE = Math.max(...means.map(m => m.energy));
  // 副歌门槛：段落能量的上 30% 分位，且不低于 0.55（避免全曲响度相近时满屏“副歌”）
  const sortedE = means.map(m => m.energy).sort((a, b) => a - b);
  const chorusFloor = Math.max(0.55, sortedE[Math.floor(0.7 * (sortedE.length - 1))] ?? maxE, maxE - 0.15);
  return sections.map((s, i) => {
    const m = means[i];
    let role = 'verse_candidate', confidence = 0.4;
    if (i === 0 && m.energy < 0.45 && sections.length > 2) { role = 'intro'; confidence = 0.6; }
    else if (i === sections.length - 1 && m.energy < 0.5 && sections.length > 2) { role = 'outro'; confidence = 0.6; }
    else if (m.energy >= chorusFloor - 1e-9) { role = 'chorus_candidate'; confidence = counts[letters[i]] > 1 ? 0.65 : 0.45; }
    else if (means[i + 1] && means[i + 1].energy >= chorusFloor - 1e-9 && m.energy < means[i + 1].energy - 0.08) { role = 'build_candidate'; confidence = 0.4; }
    else if (m.energy < 0.3 && i > 0) { role = 'breakdown_candidate'; confidence = 0.45; }
    return { ...s, label: letters[i], role, energy: r2(m.energy), repeats: counts[letters[i]], confidence };
  });
}

/** 相邻同字母、能量接近的段落合并（总长不超过 16 小节）。 */
function mergeSimilar(sections, maxBars = 16) {
  const out = [];
  for (const s of sections) {
    const prev = out.at(-1);
    if (prev && prev.label === s.label && prev.role === s.role && Math.abs(prev.energy - s.energy) < 0.12 && s.barEnd - prev.barStart <= maxBars) {
      prev.barEnd = s.barEnd; prev.end = s.end; prev.energy = r2((prev.energy + s.energy) / 2);
    } else out.push({ ...s });
  }
  return out;
}

// ───────────────────────── 歌词 ─────────────────────────

const LRC_TAG = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;

/** 解析 LRC（支持多时间标签、[offset:]、逐字 <mm:ss.xx> 标签）；不是 LRC 时返回 null。 */
export function parseLrc(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  let offset = 0;
  const out = [];
  let tagged = 0;
  for (const raw of lines) {
    const off = raw.match(/^\[offset:\s*([+-]?\d+)\]/i);
    if (off) { offset = Number(off[1]) / 1000; continue; }
    if (/^\[(ar|ti|al|by|au|length|re|ve):/i.test(raw)) continue;
    const times = [...raw.matchAll(LRC_TAG)].map(m => Number(m[1]) * 60 + Number(m[2].replace(':', '.')));
    if (!times.length) continue;
    tagged++;
    const textPart = raw.replace(LRC_TAG, '').replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').trim();
    for (const t of times) out.push({ start: Math.max(0, t - offset), text: textPart });
  }
  if (!tagged) return null;
  out.sort((a, b) => a.start - b.start);
  return out;
}

const isCjk = ch => /[㐀-鿿豈-﫿぀-ヿ가-힯]/u.test(ch);
/** 歌词切成对齐单元：中日韩按字，拉丁文按词，忽略标点。 */
export function lyricUnits(text) {
  const units = [];
  const re = /[\p{L}\p{N}']+/gu;
  for (const m of String(text ?? '').toLowerCase().matchAll(re)) {
    const tok = m[0];
    if ([...tok].some(isCjk)) {
      let buf = '';
      for (const ch of tok) {
        if (isCjk(ch)) { if (buf) { units.push(buf); buf = ''; } units.push(ch); } else buf += ch;
      }
      if (buf) units.push(buf);
    } else units.push(tok);
  }
  return units;
}

/** ASR 词串 → 单元级时间（中文 token 可能含多个字，按字均分 token 时长）。 */
function asrUnits(words) {
  const out = [];
  for (const w of words) {
    const units = lyricUnits(w.word);
    if (!units.length) continue;
    const step = (w.end - w.start) / units.length;
    units.forEach((u, i) => out.push({ u, split:units.length>1, start: w.start + i * step, end: w.start + (i + 1) * step }));
  }
  return out;
}

/** 已知歌词与识别结果逐单元对齐（编辑距离回溯），每行给出起止秒与匹配率。 */
export function matchLyricUnits(lyricLines, words) {
  const lineUnits = lyricLines.map(l => lyricUnits(l));
  const flat = [];
  lineUnits.forEach((us, li) => us.forEach(u => flat.push({ u, li })));
  const hyp = asrUnits(words);
  const n = flat.length, m = hyp.length;
  if (!n || !m) return {flat, hyp, pairs: new Array(n).fill(null)};
  if ((n+1)*(m+1)>16000000) throw Error("歌词过长，请分段对齐");
  // DP（O(n·m)，歌曲规模 ≤ ~1500×1500，可接受）
  const W = m + 1;
  const cost = new Uint16Array((n + 1) * W);
  const move = new Uint8Array((n + 1) * W); // 0 diag,1 up(删歌词),2 left(插识别)
  for (let i = 1; i <= n; i++) { cost[i * W] = i; move[i * W] = 1; }
  for (let j = 1; j <= m; j++) { cost[j] = j; move[j] = 2; }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const sub = cost[(i - 1) * W + j - 1] + (flat[i - 1].u === hyp[j - 1].u ? 0 : 1);
      const del = cost[(i - 1) * W + j] + 1;
      const ins = cost[i * W + j - 1] + 1;
      let best = sub, mv = 0;
      if (del < best) { best = del; mv = 1; }
      if (ins < best) { best = ins; mv = 2; }
      cost[i * W + j] = best; move[i * W + j] = mv;
    }
  }
  const pairs = new Array(n).fill(null); // lyric unit → {hyp index, exact}
  for (let i = n, j = m; i > 0 || j > 0;) {
    const mv = move[i * W + j];
    if (i > 0 && j > 0 && mv === 0) { pairs[i - 1] = { j: j - 1, exact: flat[i - 1].u === hyp[j - 1].u }; i--; j--; }
    else if (i > 0 && (mv === 1 || j === 0)) i--;
    else j--;
  }
  return {flat,hyp,pairs};
}

export function alignLyricsToWords(lyricLines, words) {
  const {flat,hyp,pairs}=matchLyricUnits(lyricLines,words);
  if (!flat.length) return [];
  return lyricLines.map((text, li) => {
    const idx = flat.map((f, k) => (f.li === li ? k : -1)).filter(k => k >= 0);
    const matched = idx.map(k => pairs[k]).filter(Boolean);
    const exact = matched.filter(p => p.exact);
    const anchor = exact.length ? exact : matched;
    if (!anchor.length) return { text, start: null, end: null, matchRate: 0 };
    return {
      text,
      start: hyp[anchor[0].j].start,
      end: hyp[anchor.at(-1).j].end,
      matchRate: idx.length ? exact.length / idx.length : 0
    };
  });
}

/** 未对齐的行插值到相邻已对齐行之间，并标为待核对。 */
function fillGaps(lines, duration) {
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].start != null) continue;
    let j = i; while (j < lines.length && lines[j].start == null) j++;
    const from = i > 0 ? lines[i - 1].end : 0;
    const to = j < lines.length ? lines[j].start : duration;
    const span = Math.max(0, to - from) / (j - i);
    for (let k = i; k < j; k++) {
      lines[k].start = from + (k - i) * span;
      lines[k].end = from + (k - i + 1) * span;
      lines[k].interpolated = true;
    }
    i = j;
  }
  return lines;
}

// ───────────────────────── 识别引擎 ─────────────────────────

export function findBin(names) {
  const dirs = (process.env.PATH || '').split(path.delimiter).concat([path.join(os.homedir(), '.local/bin'), path.join(os.homedir(), '.openbacklot/bin'), '/opt/homebrew/bin', '/usr/local/bin']);
  for (const name of names) for (const d of dirs) {
    const p = path.join(d, name);
    try { if (fs.statSync(p).isFile()) return p; } catch {}
  }
  return null;
}
export function detectLyricsAsr() {
  return recognizer() ?? {engine:'none'};
}

export async function transcribeSong(file, { language='zh', signal, tool=detectLyricsAsr(), precise=false, wordClock=false }={}) {
  if(tool.engine==='none')return null;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ob-song-asr-'));
  try {
    const wav=path.join(dir,'audio.wav');
    await run('ffmpeg',['-nostdin','-v','error','-i',file,'-map','0:a:0','-vn','-ar','16000','-ac','1','-c:a','pcm_s16le',wav],
      {step:'song_asr',signal,timeoutMs:120000});
    const parsed=readTranscript(await runRecognizer(tool,wav,{signal,language,precise,wordClock}));
    const words=[],segments=[];
    const times=v=>v.offsets?{start:v.offsets.from/1000,end:v.offsets.to/1000}:{start:v.start,end:v.end};
    for(const seg of parsed.transcription??parsed.segments??[]){
      const {start,end}=times(seg),text=String(seg.text??'').trim();
      if(!text||isCaptionCredit(text)||/^\[.*\]$/.test(text))continue;
      if(end>start)segments.push({text,start,end});
      for(const tok of seg.words??seg.tokens??[]){
        const word=String(tok.word??tok.text??'').trim(),t=times(tok);
        if(word&&!/^(?:\[.*\]|<\|.*\|>)$/.test(word)&&t.end>t.start)
          words.push({word,...t,...(wordClock&&tok.t_dtw>0&&{anchor:tok.t_dtw/100})});
      }
    }
    return {engine:tool.engine,words,segments};
  }catch{
    signal?.throwIfAborted();
    return null;
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
}

/**
 * 组装歌词时间线。
 * source：lrc（LRC 自带时间，可信）/ aligned（已知歌词对齐到识别）/ asr（只有识别，整句待核对）/ untimed（无时间）/ none。
 */
export function buildLyricTimeline({ lyrics = '', asr = null, duration = 0 }) {
  const lrc = lyrics ? parseLrc(lyrics) : null;
  if (lrc?.length) {
    // 只有起点时间：句尾取下一个时间标签（含空白行——LRC 常用空白时间行标记一句唱完）
    const lines = lrc.filter(l => l.text).map((l, i) => {
      const next = lrc.find(x => x.start > l.start);
      const end = Math.min(next ? next.start : duration, l.start + 12);
      return { index: i, start: r3(l.start), end: r3(Math.max(l.start + 0.3, end)), text: l.text, source: 'lrc', needsReview: false };
    });
    return { source: 'lrc', lines };
  }
  const plain = String(lyrics ?? '').split(/\r?\n/).map(s => s.trim()).filter(s => s && !/^\[.*\]$/.test(s));
  if (plain.length && asr?.words?.length) {
    const aligned = fillGaps(alignLyricsToWords(plain, asr.words), duration);
    return {
      source: 'aligned',
      engine: asr.engine,
      lines: aligned.map((l, i) => ({
        index: i, start: r3(l.start), end: r3(Math.max(l.start + 0.3, l.end)), text: l.text, source: 'aligned',
        matchRate: r2(l.matchRate ?? 0),
        needsReview: Boolean(l.interpolated) || (l.matchRate ?? 0) < 0.6,
        ...(l.interpolated ? { reviewReason: '这句没在识别结果里找到，时间是按前后句估的' } : (l.matchRate ?? 0) < 0.6 ? { reviewReason: '和识别结果只对上一部分（可能有和声或伴奏遮挡）' } : {})
      }))
    };
  }
  if (plain.length) {
    return { source: 'untimed', lines: plain.map((text, i) => ({ index: i, start: null, end: null, text, source: 'untimed', needsReview: true, reviewReason: '本机没有识别引擎，这句还没打时间' })) };
  }
  if (asr?.segments?.length) {
    return {
      source: 'asr', engine: asr.engine,
      lines: asr.segments.map((s, i) => ({ index: i, start: r3(s.start), end: r3(s.end), text: s.text, source: 'asr', needsReview: true, reviewReason: '歌词是机器听写的，请核对' }))
    };
  }
  return { source: 'none', lines: [] };
}

// ───────────────────────── 汇总 ─────────────────────────

export const fmtTime = s => {
  if (s == null || !Number.isFinite(s)) return '--:--';
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
};

/** 在已有特征上生成完整时间线（纯函数，便于测试）。 */
export function buildSongTimeline({ feats, duration, lyrics = '', asr = null, beatsPerBar = 4, tempoHint = null }) {
  const tempo = tempoHint ? { bpm: tempoHint, confidence: 1, candidates: [tempoHint] } : estimateTempo(feats.onset, feats.fps);
  let beatFrames = trackBeats(feats.onset, feats.fps, tempo.bpm);
  // 二次精修：自相关受整数帧分辨率限制（±0.5 BPM 会在 4 分钟里累积成半拍漂移），
  // 用已追踪拍点的稳健周期（四分位内均值）重估速度再追一次。
  if (!tempoHint && beatFrames.length > 16) {
    // 拍位置对拍序号做最小二乘直线拟合，斜率即亚帧精度的周期；剔除残差大的拍后再拟合一次
    const fit = pts => {
      const n = pts.length, mx = pts.reduce((s, p) => s + p[0], 0) / n, my = pts.reduce((s, p) => s + p[1], 0) / n;
      let sxy = 0, sxx = 0;
      for (const [x, y] of pts) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; }
      const k = sxy / sxx; return { k, b: my - k * mx };
    };
    let pts = beatFrames.map((f, i) => [i, f]);
    let line = fit(pts);
    pts = pts.filter(([x, y]) => Math.abs(y - (line.k * x + line.b)) < line.k * 0.25);
    if (pts.length > 16) line = fit(pts);
    const refined = 60 * feats.fps / line.k;
    if (Math.abs(refined - tempo.bpm) > 0.05 && Math.abs(refined - tempo.bpm) / tempo.bpm < 0.04) {
      tempo.bpm = r2(refined);
      beatFrames = trackBeats(feats.onset, feats.fps, tempo.bpm);
    }
  }
  const beatTimes = beatFrames.map(f => r3(f / feats.fps + ONSET_LATENCY)).filter(t => t <= duration);
  const down = inferDownbeats(beatFrames, feats.lowOnset, feats.onset, { beatsPerBar, rms: feats.rms });
  // 小节：从首个强拍开始；之前的拍记为弱起（pickup）
  const bars = [];
  for (let i = down.phase; i < beatTimes.length; i += beatsPerBar) {
    const start = beatTimes[i];
    const end = beatTimes[i + beatsPerBar] ?? Math.min(duration, start + (beatTimes[i + 1] != null ? (beatTimes[i + 1] - start) * beatsPerBar : 2));
    bars.push({ index: bars.length + 1, start, end: r3(end) });
  }
  const beats = beatTimes.map((t, i) => {
    const rel = i - down.phase;
    return { t, bar: rel >= 0 ? Math.floor(rel / beatsPerBar) + 1 : 0, beat: ((rel % beatsPerBar) + beatsPerBar) % beatsPerBar + 1 };
  });
  const bf = barFeatures(bars, feats);
  const energyNorm = percentileNorm(bf.map(b => b.db));
  bars.forEach((b, i) => { b.energy = r2(energyNorm[i]); });

  const bounds = segmentBars(bf);
  const rawSections = bounds.map((b, k) => ({ barStart: b, barEnd: bounds[k + 1] ?? bars.length }))
    .filter(s => s.barEnd > s.barStart)
    .map(s => ({ ...s, start: bars[s.barStart].start, end: bars[s.barEnd - 1].end }));
  const sections = mergeSimilar(labelSections(rawSections, bf)).map((s, i) => ({
    index: i + 1, label: s.label, role: s.role, confidence: s.confidence,
    start: s.start, end: s.end, bars: [s.barStart + 1, s.barEnd], energy: s.energy, repeats: s.repeats
  }));
  if (sections.length && sections[0].start > 0.5) {
    sections.unshift({ index: 0, label: '-', role: 'pickup', confidence: 0.8, start: 0, end: sections[0].start, bars: [0, 0], energy: 0, repeats: 1 });
    sections.forEach((s, i) => { s.index = i + 1; });
  }

  const lyricTl = buildLyricTimeline({ lyrics, asr, duration });

  // 关键时刻：段落起点、能量突升、骤降留白、人声首次进入、句间器乐空隙
  const moments = [];
  for (const s of sections) if (s.role !== 'pickup') moments.push({ t: s.start, kind: 'section_start', bar: s.bars[0], note: `${s.label} 段开始（${roleLabel(s.role)}）`, strength: s.confidence });
  for (let i = 2; i < bars.length; i++) {
    if (bars[i].end - bars[i].start < tl0BarSec(bars) * 0.75 || bars[i].start > duration - 1) continue;
    const prevAvg = (bars[i - 1].energy + bars[i - 2].energy) / 2;
    if (bars[i].energy - prevAvg >= 0.3) moments.push({ t: bars[i].start, kind: 'energy_jump', bar: bars[i].index, note: `能量突升 ${prevAvg.toFixed(2)}→${bars[i].energy}（进鼓 / 副歌入口候选）`, strength: r2(bars[i].energy - prevAvg) });
    if (prevAvg - bars[i].energy >= 0.35) moments.push({ t: bars[i].start, kind: 'energy_drop', bar: bars[i].index, note: `能量骤降 ${prevAvg.toFixed(2)}→${bars[i].energy}（留白 / 断奏）`, strength: r2(prevAvg - bars[i].energy) });
  }
  const timed = lyricTl.lines.filter(l => l.start != null);
  if (timed.length) moments.push({ t: timed[0].start, kind: 'vocal_in', note: `人声进入：「${timed[0].text.slice(0, 20)}」`, strength: timed[0].needsReview ? 0.5 : 0.9 });
  const beatLen = 60 / tempo.bpm;
  for (let i = 0; i + 1 < timed.length; i++) {
    const gap = timed[i + 1].start - timed[i].end;
    if (gap >= beatLen * 2) moments.push({ t: r3(timed[i].end), end: r3(timed[i + 1].start), kind: 'instrumental_gap', note: `句间空隙 ${gap.toFixed(1)}s（约 ${Math.round(gap / beatLen)} 拍）`, strength: r2(Math.min(1, gap / (beatLen * 8))) });
  }
  moments.sort((a, b) => a.t - b.t);
  for (const mo of moments) mo.label = fmtTime(mo.t);

  return {
    version: SONG_ANALYSIS_VERSION,
    duration: r3(duration),
    tempo: { bpm: tempo.bpm, confidence: tempo.confidence, candidates: tempo.candidates, beatSec: r3(beatLen), barSec: r3(beatLen * beatsPerBar) },
    meter: { beatsPerBar, downbeatConfidence: down.confidence, pickupBeats: down.phase, assumed: true },
    beats,
    bars,
    sections,
    lyrics: lyricTl,
    moments
  };
}

const tl0BarSec = bars => { const d = bars.slice(0, -1).map(b => b.end - b.start).sort((a, b) => a - b); return d[Math.floor(d.length / 2)] ?? 2; };

const ROLE_LABELS = {
  pickup: '弱起', intro: '前奏', outro: '尾奏', verse_candidate: '主歌候选', chorus_candidate: '副歌候选',
  build_candidate: '铺垫 / 导歌候选', breakdown_candidate: '间奏 / 断奏候选'
};
export const roleLabel = r => ROLE_LABELS[r] ?? r;

/** 端到端：音频文件 → 歌曲时间线。 */
export async function analyzeSong(file, { lyrics = '', language = 'zh', transcribe = 'auto', asrRunner = null, tempoHint = null, signal } = {}) {
  const info = await probe(file, { signal, step: 'song_probe' });
  const { samples, sampleRate } = await decodeMono(file, { signal });
  const duration = samples.length / sampleRate || Number(info.audio?.duration ?? info.duration) || 0;
  if (duration < 4) throw Object.assign(new Error('音频太短（不足 4 秒），无法分析节奏'), { code: 'INVALID' });
  if (duration > 15 * 60) throw Object.assign(new Error('音频超过 15 分钟，请先剪出要拍 MV 的段落'), { code: 'INVALID' });
  const feats = spectralFeatures(samples, sampleRate);
  const isLrc = Boolean(lyrics && parseLrc(lyrics)?.length);
  let asr = null, asrTool = null;
  if (!isLrc && transcribe !== 'never') {
    if (asrRunner) asr = await asrRunner({ file, language, signal });
    else {
      asrTool = detectLyricsAsr();
      if (asrTool.engine !== 'none') asr = await transcribeSong(file, { language, signal, tool: asrTool });
    }
  }
  const timeline = buildSongTimeline({ feats, duration, lyrics, asr, tempoHint });
  timeline.analysis = {
    decoder: 'ffmpeg', sampleRate,
    lyricsEngine: isLrc ? 'lrc' : (asr?.engine ?? (asrTool?.engine === 'none' ? 'unavailable' : (transcribe === 'never' ? 'skipped' : 'failed')))
  };
  return timeline;
}

// ───────────────────────── 面向 Agent 的摘要 ─────────────────────────

/** 紧凑文本时间线：每段一行 + 关键时刻 + 歌词，供写分镜时直接引用。 */
export function songDigest(tl, { maxLyricLines = 80, maxMoments = 40 } = {}) {
  const lines = [];
  lines.push(`时长 ${fmtTime(tl.duration)}｜${tl.tempo.bpm} BPM（每拍 ${tl.tempo.beatSec}s，每小节 ${tl.tempo.barSec}s，${tl.meter.beatsPerBar}/4 拍为推断；${tl.tempo.confidence < 0.3 ? '速度置信度低，' : ''}其它可能的速度 ${tl.tempo.candidates.filter(c => Math.abs(c - tl.tempo.bpm) > 1.5).join('/') || '无'}，用节拍核对音轨听一遍再定）`);
  lines.push('段落：');
  for (const s of tl.sections) lines.push(`  ${fmtTime(s.start)}–${fmtTime(s.end)} ${s.label} ${roleLabel(s.role)} · 小节 ${s.bars[0]}–${s.bars[1]} · 能量 ${s.energy}`);
  const mo = tl.moments.filter(m => m.kind !== 'section_start').slice(0, maxMoments);
  if (mo.length) {
    lines.push('关键时刻：');
    for (const m of mo) lines.push(`  ${fmtTime(m.t)}${m.end ? '–' + fmtTime(m.end) : ''} ${m.note}`);
  }
  const ly = tl.lyrics?.lines ?? [];
  if (ly.length) {
    lines.push(`歌词（${({ lrc: 'LRC 时间', aligned: '已对齐', asr: '机器听写', untimed: '未打轴' })[tl.lyrics.source] ?? tl.lyrics.source}）：`);
    for (const l of ly.slice(0, maxLyricLines)) lines.push(`  ${l.start != null ? fmtTime(l.start) + '–' + fmtTime(l.end) : '  未定时  '} ${l.needsReview ? '⚠ ' : ''}${l.text}`);
    if (ly.length > maxLyricLines) lines.push(`  …其余 ${ly.length - maxLyricLines} 句略`);
  }
  return lines.join('\n');
}

/**
 * 检查分镜切点与音乐的贴合度：每个切点离最近拍点/强拍多远、段落入口有没有切点、总时长差多少。
 * shots：[{seq, duration}]，按顺序首尾相接。
 */
export function checkCutsAgainstSong(tl, shots, { startOffset = 0, toleranceSec = 0.08 } = {}) {
  const beatT = tl.beats.map(b => b.t);
  const barT = tl.bars.map(b => b.start);
  const nearest = (arr, t) => {
    let lo = 0, hi = arr.length - 1;
    if (!arr.length) return null;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (arr[mid] < t) lo = mid; else hi = mid; }
    return Math.abs(arr[lo] - t) <= Math.abs(arr[hi] - t) ? arr[lo] : arr[hi];
  };
  let t = startOffset;
  const cuts = [];
  for (let i = 0; i < shots.length; i++) {
    const d = Number(shots[i].duration) || 0;
    t += d;
    if (i === shots.length - 1) break;
    const nb = nearest(beatT, t), nd = nearest(barT, t);
    const off = nb == null ? null : r3(t - nb);
    const lyric = (tl.lyrics?.lines ?? []).find(l => l.start != null && t > l.start + 0.15 && t < l.end - 0.15);
    cuts.push({
      afterShot: shots[i].seq ?? i + 1, t: r3(t), label: fmtTime(t),
      beatOffset: off, onBeat: off != null && Math.abs(off) <= toleranceSec,
      onDownbeat: nd != null && Math.abs(t - nd) <= toleranceSec,
      ...(lyric ? { insideLyric: lyric.text.slice(0, 24) } : {}),
      ...(off != null && Math.abs(off) > toleranceSec ? { suggestDuration: r3(d - off) } : {})
    });
  }
  const total = r3(t - startOffset);
  const sectionHits = tl.sections.filter(s => s.role !== 'pickup' && s.start > startOffset + 0.2 && s.start < t).map(s => {
    const hit = cuts.find(c => Math.abs(c.t - s.start) <= Math.max(toleranceSec, 0.12));
    return { section: s.label, role: s.role, t: s.start, label: fmtTime(s.start), hasCut: Boolean(hit) };
  });
  const off = cuts.filter(c => !c.onBeat);
  return {
    totalDuration: total,
    songDuration: tl.duration,
    durationGap: r3(tl.duration - startOffset - total),
    cutCount: cuts.length,
    onBeatRate: cuts.length ? r2(cuts.filter(c => c.onBeat).length / cuts.length) : 1,
    cuts,
    offBeat: off.map(c => ({ afterShot: c.afterShot, label: c.label, beatOffset: c.beatOffset, suggestDuration: c.suggestDuration })),
    sectionEntrances: sectionHits,
    note: '切点不必都卡拍：拖拍、跨拍长镜和故意错拍都是可选手法；这里只报告事实，由分镜设计决定取舍。'
  };
}

// ───────────────────────── 节拍核对音轨 ─────────────────────────

/**
 * 原曲 + 节拍嘀嗒（强拍高音、其余拍低音）+ 歌词行起点轻提示，输出 m4a。
 * 用来让人耳确认 BPM、强拍和歌词时间有没有偏，避免 Agent 在错的节拍网格上设计切点。
 */
export async function renderBeatCheck(file, tl, output, { signal, songVolume = 0.55 } = {}) {
  const sr = 44100;
  const total = Math.ceil((tl.duration + 0.5) * sr);
  const pcm = new Int16Array(total);
  const blip = (t, freq, amp, len = 0.045) => {
    const a = Math.floor(t * sr), n = Math.floor(len * sr);
    for (let i = 0; i < n && a + i < total; i++) {
      if (a + i < 0) continue;
      const v = Math.sin(2 * Math.PI * freq * i / sr) * Math.exp(-i / (n / 5)) * amp;
      pcm[a + i] = clamp(pcm[a + i] + Math.round(v * 32767), -32768, 32767);
    }
  };
  for (const b of tl.beats) blip(b.t, b.beat === 1 && b.bar > 0 ? 1760 : 880, b.beat === 1 && b.bar > 0 ? 0.55 : 0.32);
  for (const l of tl.lyrics?.lines ?? []) if (l.start != null) blip(l.start, 3520, 0.18, 0.02);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-beatcheck-'));
  const wav = path.join(dir, 'clicks.wav');
  try {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.byteLength, 4); header.write('WAVE', 8);
    header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
    header.writeUInt32LE(sr, 24); header.writeUInt32LE(sr * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
    header.write('data', 36); header.writeUInt32LE(pcm.byteLength, 40);
    fs.writeFileSync(wav, Buffer.concat([header, Buffer.from(pcm.buffer)]));
    fs.mkdirSync(path.dirname(output), { recursive: true });
    await run('ffmpeg', ['-y', '-v', 'error', '-i', file, '-i', wav, '-filter_complex',
      `[0:a]aformat=channel_layouts=stereo,volume=${songVolume}[s];[1:a]aformat=channel_layouts=stereo[c];[s][c]amix=inputs=2:duration=first:normalize=0[a]`,
      '-map', '[a]', '-c:a', 'aac', '-b:a', '160k', output], { step: 'song_beatcheck', signal, timeoutMs: 5 * 60_000 });
    return output;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Extract lightweight frame-aligned audio amplitude (rms/peak) and beat timestamps
 * for deterministic Web Motion injection (window.__obAudio / window.ob.audioLevel).
 */
export async function extractMotionAudioProfile(file, {
  fps = 30, duration = 3, startSeconds = 0, sampleRate = SR, signal
} = {}) {
  const rate = Math.max(12, Math.min(60, Math.round(Number(fps) || 30)));
  const dur = Math.max(0.2, Math.min(60, Number(duration) || 3));
  const start = Math.max(0, Number(startSeconds) || 0);
  const args = ['-v', 'error', '-nostdin'];
  if (start > 0) args.push('-ss', start.toFixed(3));
  args.push('-t', dur.toFixed(3), '-i', file, '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', '-');
  const { stdout } = await run('ffmpeg', args, { step: 'motion_audio_profile', signal, timeoutMs: 60_000 });
  const buf = Buffer.from(stdout);
  const samples = Float32Array.from(new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4)));
  const frames = Math.max(1, Math.round(dur * rate));
  const rawRms = new Float32Array(frames);
  const rawPeak = new Float32Array(frames);
  const winSize = Math.max(1, Math.floor(sampleRate / rate));
  let maxRms = 0;
  let maxPeak = 0;
  for (let f = 0; f < frames; f++) {
    const s0 = Math.min(samples.length, Math.floor((f * sampleRate) / rate));
    const s1 = Math.min(samples.length, s0 + winSize);
    let sumSq = 0;
    let peak = 0;
    for (let i = s0; i < s1; i++) {
      const v = Math.abs(samples[i]);
      sumSq += v * v;
      if (v > peak) peak = v;
    }
    const count = Math.max(1, s1 - s0);
    const valRms = Math.sqrt(sumSq / count);
    rawRms[f] = valRms;
    rawPeak[f] = peak;
    if (valRms > maxRms) maxRms = valRms;
    if (peak > maxPeak) maxPeak = peak;
  }
  const rmsScale = maxRms > 1e-5 ? maxRms : 1;
  const peakScale = maxPeak > 1e-5 ? maxPeak : 1;
  const rms = Array.from(rawRms, v => r3(clamp(v / rmsScale, 0, 1)));
  const peak = Array.from(rawPeak, v => r3(clamp(v / peakScale, 0, 1)));

  let bpm = null;
  let beats = [];
  if (samples.length >= N_FFT) {
    try {
      const feats = spectralFeatures(samples, sampleRate);
      const tempo = estimateTempo(feats.onset, feats.fps);
      bpm = r2(tempo.bpm);
      const beatFrames = trackBeats(feats.onset, feats.fps, tempo.bpm);
      beats = beatFrames
        .map(bf => r3(Math.max(0, bf / feats.fps + ONSET_LATENCY)))
        .filter(sec => sec >= 0 && sec <= dur);
    } catch {}
  }
  return { sampleRateHz: rate, duration: r3(dur), bpm, rms, peak, beats };
}
