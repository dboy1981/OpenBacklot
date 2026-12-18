// 配乐适配：让一首现成的音乐贴合成片时长，而不是从 0 秒硬放、放完再从头循环。
// 只做三件本机能量出来的事：
//   - 入点：按整曲自己的响度找出前奏里几乎听不见的部分，以及整曲最响的一段；
//   - 循环：音乐比成片短时，在小节线上接回去，接点做很短的交叉淡化；
//   - 收尾：音乐比成片长时，跳过中间若干小节，让原曲的结尾落在成片结尾。
// 小节线来自 song-analysis 的节拍推断。推断不可靠时退回普通循环并写明原因，不硬接。
import { run } from './tools.js';
import { analyzeSong } from './song-analysis.js';
import { bgmSpeedFilter, bgmToneFilter } from './sound-bank.js';

export const MUSIC_FIT_VERSION = 2;
export const MUSIC_FITS = Object.freeze(['loop', 'bars', 'ending']);
const JOIN_SEC = 0.08;
// 小节线按能量峰推断，常比重音真正的起音晚一二十毫秒。接点两侧一起提前这么多，
// 交叉淡化在起音之前做完：重音完整地来自接入的那一段，循环长度和拍子相位都不变。
const JOIN_LEAD = 0.09;
const LEAD_SEC = 0.08;
const MAX_SEGMENTS = 80;
const r3 = v => Math.round(v * 1000) / 1000;
const r1 = v => Math.round(v * 10) / 10;

/** ebur128 每 100ms 一个瞬时响度，按秒在功率域取平均。没有读数的秒记 null。 */
export function loudnessPerSecond(stderr, duration) {
  const power = [], count = [];
  for (const m of String(stderr).matchAll(/\bt:\s*([\d.]+)\s+TARGET:.*?\bM:\s*(-?[\d.]+|-?inf|nan)/g)) {
    const t = Number(m[1]), lufs = Number(m[2]);
    if (!Number.isFinite(t) || !Number.isFinite(lufs) || lufs <= -100) continue;
    const i = Math.max(0, Math.ceil(t) - 1);
    power[i] = (power[i] ?? 0) + 10 ** (lufs / 10);
    count[i] = (count[i] ?? 0) + 1;
  }
  const n = Math.max(power.length, Math.ceil(duration || 0));
  return Array.from({ length: n }, (_, i) => count[i] ? r1(10 * Math.log10(power[i] / count[i])) : null);
}

/** 开头那段静音到哪一秒结束（silencedetect 的读数）。开头不是静音时返回 0，量不出来返回 null。 */
export function firstSoundAt(stderr) {
  const text = String(stderr);
  const start = text.match(/silence_start:\s*(-?[\d.]+)/);
  if (!start) return 0;
  if (Number(start[1]) > 0.05) return 0;
  const end = text.match(/silence_end:\s*([\d.]+)/);
  return end ? r3(Number(end[1])) : null;
}

/** 量一首音乐：逐秒响度、第一声出现的时间，外加小节线（量得出来时）。 */
export async function measureMusic(file, { duration, signal } = {}) {
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-map', '0:a:0', '-af', 'silencedetect=noise=-50dB:d=0.1,ebur128', '-f', 'null', '-'],
    { step: 'music_loudness', signal, timeoutMs: 10 * 60_000 });
  const loudness = loudnessPerSecond(stderr, duration);
  const firstSound = firstSoundAt(stderr);
  let song = null, reason = null;
  if (!(duration >= 4)) reason = '音乐不足 4 秒，量不出节拍';
  else if (duration > 15 * 60) reason = '音乐超过 15 分钟，没有分析节拍';
  else {
    try {
      const tl = await analyzeSong(file, { transcribe: 'never', signal });
      song = {
        bpm: tl.tempo.bpm, tempoConfidence: tl.tempo.confidence, downbeatConfidence: tl.meter.downbeatConfidence,
        barSec: tl.tempo.barSec, bars: tl.bars.map(b => [b.start, b.end, b.energy ?? 0])
      };
    } catch (e) {
      if (signal?.aborted) throw e;
      reason = '节拍分析没有完成';
    }
  }
  return { version: MUSIC_FIT_VERSION, duration: r3(duration), loudness, ...(firstSound != null && { firstSound }), song, ...(reason && { reason }) };
}

const percentile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];

/**
 * 小节线能不能拿来接：速度要量得稳，小节长度要整齐。
 * 强拍相位猜错时接点仍落在拍子上，只是不在小节头，所以不把强拍置信度当硬条件。
 */
export function usableBars(song) {
  if (!song || song.bars.length < 4) return { ok: false, reason: '小节太少，接不出循环' };
  if (!(song.tempoConfidence >= 0.2)) return { ok: false, reason: '速度量得不稳' };
  const lengths = song.bars.slice(0, -1).map(b => b[1] - b[0]).sort((a, b) => a - b);
  const mid = percentile(lengths, 0.5);
  const even = lengths.filter(x => Math.abs(x - mid) <= mid * 0.12).length / lengths.length;
  if (even < 0.8) return { ok: false, reason: '小节长短不齐（可能是自由速度或变速）' };
  return { ok: true, barSec: r3(mid) };
}

/** 入点建议：跳过听不见的前奏；另给出整曲最响的一段供参考。都不替用户决定。 */
export function suggestStart(measure, target) {
  const { loudness, duration, song } = measure;
  const heard = loudness.filter(x => x != null).sort((a, b) => a - b);
  if (!heard.length) return { silent: true, quietIntro: 0, start: 0 };
  const floor = Math.max(-60, percentile(heard, 0.9) - 24);
  const first = Math.max(0, loudness.findIndex(x => x != null && x >= floor));
  // 逐秒响度只能说出第几秒开始有声。第一声正好落在这一秒里时，用它的准确时间，并留一点起音的余量。
  const exact = measure.firstSound;
  const quietIntro = exact > first && exact < first + 1 ? r1(Math.max(first, exact - LEAD_SEC)) : first;
  const snap = t => {
    if (!song || !usableBars(song).ok) return r3(t);
    const near = song.bars.map(b => b[0]).filter(b => b <= t + 0.05 && t - b <= song.barSec).at(-1);
    return r3(near ?? t);
  };
  // 不到一秒的空白不值得挪入点。
  const start = quietIntro >= 1 && duration - quietIntro > 2 ? snap(quietIntro) : 0;
  const out = { silent: false, quietIntro, start, floorLufs: r1(floor) };
  const span = Math.ceil(target);
  if (span >= 2 && loudness.length > span + 1) {
    let best = -1, bestSum = -Infinity;
    for (let i = 0; i + span <= loudness.length; i++) {
      let sum = 0;
      for (let k = i; k < i + span; k++) sum += 10 ** ((loudness[k] ?? -70) / 10);
      if (sum > bestSum) { bestSum = sum; best = i; }
    }
    if (best >= 0) out.loudest = { at: snap(best), lufs: r1(10 * Math.log10(bestSum / span)) };
  }
  return out;
}

/** 原曲是不是真的收了尾：最后至少一秒已经轻到几乎听不见。无缝循环素材通常满音量直接结束。 */
export function endsQuietly(measure) {
  const heard = measure.loudness.filter(x => x != null).sort((a, b) => a - b);
  if (!heard.length) return false;
  const floor = Math.max(-60, percentile(heard, 0.9) - 24);
  const last = measure.loudness.at(-1);
  return measure.loudness.length >= 4 && (last == null || last < floor);
}

function loopRegion(song, start, duration, ended) {
  const starts = song.bars.map(b => b[0]);
  const from = starts.find(b => b >= start - 0.03);
  // 结尾渐弱的小节不进循环，否则每一圈都会塌一下。
  let last = song.bars.length - 1;
  while (last > 0 && (song.bars[last][2] < 0.15 || song.bars[last][1] > duration - 0.05)) last--;
  // 原曲有收尾时，最后一个响着的小节是结束和弦，循环进去听起来像放完又重来。
  const cadence = ended && last > 0 && song.bars[last - 1][1] - (from ?? 0) >= song.barSec * 2 - 0.05;
  if (cadence) last--;
  const to = song.bars[last][1];
  if (from == null || to - from < song.barSec * 2 - 0.05) return null;
  // 回接点贴着 0 秒时前面没有可借的声音，只能接在小节线上。
  const lead = Math.min(JOIN_LEAD, from);
  return { from: r3(from - lead), to: r3(to - lead), cadence };
}

/**
 * 排出要播的音乐区间，首尾相接正好等于成片时长。
 * 返回 { fit, start, segments:[{from,to}], joins:[成片秒数], notes:[] }。fit 是实际采用的方式。
 */
export function planMusicFit({ measure, target, start = 0, fit = 'loop' }) {
  const { duration, song } = measure;
  const notes = [];
  const bars = usableBars(song);
  let mode = fit;
  if (mode !== 'loop' && !bars.ok) {
    notes.push((measure.reason ?? bars.reason) + '，按普通循环处理');
    mode = 'loop';
  }
  const span = duration - start;
  let segments;
  if (span >= target - 0.02) {
    segments = [{ from: start, to: start + target }];
    if (mode === 'ending' && span > target + bars.barSec) {
      const cut = endingSplice(song, bars.barSec, { duration, target, start });
      if (cut) {
        start = cut.start;
        segments = [{ from: cut.start, to: cut.out }, { from: cut.back, to: duration }];
        if (cut.shift) notes.push('入点挪了 ' + cut.shift + ' 秒，让接点落在小节线上');
      } else notes.push('找不到合适的小节接点，结尾按淡出处理');
    } else if (mode === 'ending') notes.push('音乐与成片差不多长，原曲结尾本来就在片尾');
    if (mode === 'bars') notes.push('音乐比成片长，不需要循环');
  } else {
    const region = mode === 'loop' ? null : loopRegion(song, start, duration, endsQuietly(measure));
    if (mode !== 'loop' && !region) {
      notes.push('可循环的小节不足两小节，按普通循环处理');
      mode = 'loop';
    }
    if (mode === 'ending') notes.push('音乐比成片短，先按小节循环，结尾按淡出处理');
    if (region?.cadence) notes.push('原曲有收尾，结束和弦那一小节不进循环');
    const first = region ? { from: start, to: region.to } : { from: start, to: duration };
    // 普通循环也回到所选入点，不把跳过的前奏再放一遍。
    const again = region ?? { from: duration - start >= 1 ? start : 0, to: duration };
    segments = [first];
    let total = first.to - first.from;
    while (total < target - 0.001) {
      if (segments.length >= MAX_SEGMENTS) {
        // 交回 FFmpeg 的无限循环：从 0 秒放，入点不生效，如实写回。
        return { fit: 'loop', start: 0, segments: null, joins: [], notes: [...notes, '音乐太短，需要循环 ' + MAX_SEGMENTS + ' 次以上，按从头循环处理' + (start ? '，入点未生效' : '')] };
      }
      const len = Math.min(again.to - again.from, target - total);
      segments.push({ from: again.from, to: again.from + len });
      total += len;
    }
    const over = total - target;
    if (over > 0) segments.at(-1).to -= over;
  }
  segments = segments.map(s => ({ from: r3(s.from), to: r3(s.to) })).filter(s => s.to - s.from >= 0.02);
  const joins = [];
  let at = 0;
  for (const s of segments.slice(0, -1)) { at += s.to - s.from; joins.push(r3(at)); }
  // 入点落在第一声之前的静音里时，起音是干净的，混音时不必再做长淡入。
  const clean = start > 0 && measure.firstSound != null && start <= measure.firstSound + 0.02;
  return { fit: mode, start: r3(start), segments, joins, notes, ...(clean && { cleanStart: true }) };
}

// 跳过中间的小节：片头从 start 播到小节线 out，接到小节线 back，一直播到原曲结束。
// 两段加起来正好是成片时长。为了让接点落在小节线上，入点最多挪一小节。
function endingSplice(song, barSec, { duration, target, start }) {
  const starts = song.bars.map(b => b[0]);
  const energy = t => song.bars.find(b => b[1] > t - 0.01)?.[2] ?? 0;
  let best = null;
  for (const back of starts) {
    const tail = duration - back;
    if (tail < barSec - 0.05 || tail > target - barSec + 0.05) continue;
    const ideal = start + target - tail;
    // 理想出点前后的小节线都试：入点在 0 秒时只能往后挪。
    for (const out of starts) {
      const shift = out - ideal, from = start + shift;
      if (Math.abs(shift) > barSec + 0.01 || from < 0 || back - out < barSec - 0.05 || out - from < barSec - 0.05) continue;
      // 入点挪得少、接点两侧能量接近时听感最顺。
      const cost = Math.abs(shift) / barSec + 2 * Math.abs(energy(out - barSec / 2) - energy(back - barSec / 2));
      if (!best || cost < best.cost) best = { cost, start: r3(from), out: r3(out), back: r3(back), shift: r3(shift) };
    }
  }
  if (!best) return null;
  const lead = Math.min(JOIN_LEAD, (best.out - best.start) / 2);
  return { ...best, out: r3(best.out - lead), back: r3(best.back - lead), shift: Math.abs(best.shift) >= 0.01 ? best.shift : 0 };
}

/**
 * 按排好的区间渲染一条正好等于成片时长的配乐（48 kHz 立体声浮点 WAV，压得很满的原曲解码后略过 0 dB 的峰值不被削平）。
 * 接点两侧各借半个淡化长度，交叉点仍落在计划的时间上，总长不变。
 */
export async function renderMusicBed(file, plan, output, { duration, target, speed = 1, tone = 'none', signal } = {}) {
  const segs = plan.segments;
  const fades = segs.slice(0, -1).map((s, i) => {
    const next = segs[i + 1];
    const room = Math.min(duration - s.to, next.from, (s.to - s.from) / 2, (next.to - next.from) / 2);
    const d = Math.min(JOIN_SEC, 2 * room);
    return d >= 0.01 ? r3(d) : 0;
  });
  const graph = [segs.length > 1 ? `[0:a:0]asplit=${segs.length}${segs.map((_, i) => `[i${i}]`).join('')}` : '[0:a:0]anull[i0]'];
  segs.forEach((s, i) => {
    const from = s.from - (fades[i - 1] ?? 0) / 2, to = s.to + (fades[i] ?? 0) / 2;
    graph.push(`[i${i}]atrim=start=${Math.max(0, from).toFixed(4)}:end=${to.toFixed(4)},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[s${i}]`);
  });
  let label = 's0';
  for (let i = 1; i < segs.length; i++) {
    const d = fades[i - 1];
    graph.push(d ? `[${label}][s${i}]acrossfade=d=${d}:c1=qsin:c2=qsin[j${i}]` : `[${label}][s${i}]concat=n=2:v=0:a=1[j${i}]`);
    label = 'j' + i;
  }
  const fx = [bgmSpeedFilter(speed), bgmToneFilter(tone)].filter(Boolean);
  const fxChain = fx.length ? fx.join(',') + ',' : '';
  graph.push(`[${label}]${fxChain}apad=whole_dur=${target.toFixed(4)},atrim=duration=${target.toFixed(4)}[out]`);
  await run('ffmpeg', ['-y', '-v', 'error', '-i', file, '-filter_complex', graph.join(';'), '-map', '[out]',
    '-c:a', 'pcm_f32le', '-ar', '48000', '-ac', '2', output], { step: 'music_fit', signal, timeoutMs: 10 * 60_000 });
  return { fades };
}
