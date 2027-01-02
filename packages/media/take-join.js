// Join two takes that overlap in time, such as two generated halves of one dance. The search itself is the locked
// OB-Nano module packages/media/nano/take-seam.js; this file decodes the frames, draws the comparison sheet and
// turns `align` into FFmpeg filters. Made for one person on a plain backdrop; anything else comes back as unreliable.
import { findSeams } from './nano/take-seam.js';
import { MediaError, probe, run } from './tools.js';

const LONG_SIDE = 192;
const MAX_FRAMES = 96;
const TILE = 270;
// Shortest pieces that spliceTakesLocal accepts on either side of the cut.
const HEAD = 0.2, TAIL_A = 0.1, TAIL_B = 0.2;
const RANGES = { zoom: [0.8, 1.25, 1], x: [-0.2, 0.2, 0], y: [-0.2, 0.2, 0], brightness: [0.7, 1.4, 1], cb: [-24, 24, 0], cr: [-24, 24, 0], ease: [0.2, 10, 2.5] };

const need = (ok, message) => { if (!ok) throw new MediaError('INPUT_INVALID', message, { step: 'take_join' }); };
const round = v => Math.round(v * 1000) / 1000;

// zoom about the picture centre, x/y as fractions of the picture (right/down positive), ease = seconds back to its own framing.
export function normalizeAlign(align) {
  if (align == null) return null;
  need(typeof align === 'object' && !Array.isArray(align), 'align 须为对象，如 {zoom:1.05,x:-0.04,y:-0.04,ease:2.5}');
  for (const key of Object.keys(align)) need(Object.hasOwn(RANGES, key), `align 不支持字段 ${key}，可用 ${Object.keys(RANGES).join('、')}`);
  const out = {};
  for (const [key, [lo, hi, fallback]] of Object.entries(RANGES)) {
    out[key] = align[key] ?? fallback;
    need(Number.isFinite(out[key]) && out[key] >= lo && out[key] <= hi, `align.${key} 须在 ${lo}–${hi} 之间`);
  }
  return Object.entries(RANGES).every(([key, [, , fallback]]) => key === 'ease' || out[key] === fallback) ? null : out;
}

// Filters for a clip of W x H that starts lined up with the take before it and eases back to its own framing.
export function alignFilters(align, { fps }) {
  const a = normalizeAlign(align);
  if (!a) return [];
  const left = clock => {
    const p = `clip((${clock})/${a.ease.toFixed(3)},0,1)`;
    return `(1-${p}*${p}*(3-2*${p}))`;
  };
  const out = [];
  if (a.zoom !== 1 || a.x || a.y) {
    // perspective samples between pixels and repeats the outermost ones: a slow move neither shakes nor shows a gap.
    const e = left(`(on-1)/${fps}`);
    const axis = (size, shift) => sign => `${size}/2+(${sign}${size}/2-(${shift.toFixed(6)}*${size})*${e})/(1+${(a.zoom - 1).toFixed(6)}*${e})`;
    const x = axis('W', a.x), y = axis('H', a.y);
    out.push(`perspective=x0='${x('-')}':y0='${y('-')}':x1='${x('')}':y1='${y('-')}':x2='${x('-')}':y2='${y('')}':x3='${x('')}':y3='${y('')}':interpolation=cubic:eval=frame`);
  }
  if (a.brightness !== 1 || a.cb || a.cr) {
    const e = left('t');
    // Contrast plus a matching offset scales luma from black; gamma_b/gamma_r bend only the chroma planes. A gamma a hair
    // off 1 selects eq's exact lookup table (its fast path rounds brightness to whole percents); 255/256 makes it round.
    const k = (a.brightness - 1).toFixed(6);
    const chroma = offset => `pow(log(128/255)/log((128.5+(${offset})*${e})/256),2)`;
    out.push(`eq=contrast='(1+(${k})*${e})*255/256':brightness='(${k})*${e}*111.5/256':gamma=1.000001:gamma_b='${chroma(a.cb)}':gamma_r='${chroma(a.cr)}':eval=frame`);
  }
  return out;
}

async function yuvFrames(file, from, { fps, count, width, height }, signal) {
  const { stdout } = await run('ffmpeg', ['-v', 'error', ...(from > 0 ? ['-ss', from.toFixed(4)] : []), '-i', file, '-an', '-map', '0:v:0',
    '-vf', `fps=${fps}:start_time=0,scale=${width}:${height}:flags=area:out_range=tv,format=yuv444p`, '-frames:v', String(count), '-f', 'rawvideo', '-'],
  { step: 'take_join', signal, timeoutMs: 90_000 });
  const size = width * height * 3;
  return Array.from({ length: Math.floor(stdout.length / size) }, (_, i) => stdout.subarray(i * size, (i + 1) * size));
}

// One row per candidate, best first: the first take, the second take lined up with it, both on top of each other.
async function sheet(openingFile, endingFile, joins, video, signal) {
  const H = Math.max(2, Math.round((TILE * video.height) / video.width / 2) * 2);
  const inputs = [], graph = [];
  // Times are rounded to the millisecond: step back a little, or the last frame could be missed.
  const seek = s => Math.max(0, s - 0.002).toFixed(4);
  joins.forEach(({ cutSeconds, endingStart, align }, k) => {
    inputs.push('-ss', seek(cutSeconds), '-i', openingFile, '-ss', seek(endingStart), '-i', endingFile);
    const still = `scale=${TILE}:${H},setsar=1,format=yuv420p,trim=end_frame=1,setpts=0`;
    graph.push(`[${2 * k}:v]${still},split[a${k}][a${k}x]`,
      `[${2 * k + 1}:v]${[still, ...alignFilters(align, { fps: 1 }), 'format=yuv420p'].join(',')},split[b${k}][b${k}x]`,
      `[a${k}x][b${k}x]blend=all_mode=average[m${k}]`, `[a${k}][b${k}][m${k}]hstack=inputs=3[r${k}]`);
  });
  const rows = joins.map((_, k) => `[r${k}]`).join('');
  graph.push(joins.length > 1 ? `${rows}vstack=inputs=${joins.length}[out]` : `${rows}null[out]`);
  const { stdout } = await run('ffmpeg', ['-v', 'error', ...inputs, '-filter_complex', graph.join(';'), '-map', '[out]', '-frames:v', '1',
    '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], { step: 'take_join_sheet', signal, timeoutMs: 60_000 });
  return stdout;
}

/**
 * Best cuts from `openingFile` to `endingFile`. Second T of the first take is second T + offset of the second one
 * (the same meaning as in paired frames), so a second take that starts 9.1 s into the first has offset -9.1.
 * `window` limits the search to [from, to] seconds of the first take.
 */
export async function findTakeJoin(openingFile, endingFile, { offset = 0, window, signal } = {}) {
  const [a, b] = await Promise.all([probe(openingFile, { signal, step: 'take_join' }), probe(endingFile, { signal, step: 'take_join' })]);
  need(a.video && b.video, '找接缝需要两段视频');
  need(Number.isFinite(offset), '偏移量须为秒数');
  need(Math.abs((a.video.width / a.video.height) / (b.video.width / b.video.height) - 1) < 0.02, '两段画幅不同，无法比较人物位置');
  const da = a.video.duration ?? a.duration ?? 0, db = b.video.duration ?? b.duration ?? 0;
  let from = Math.max(HEAD, -offset), to = Math.min(da - TAIL_A, db - offset - TAIL_B);
  if (window !== undefined) {
    need(Array.isArray(window) && window.length === 2 && window.every(Number.isFinite) && window[0] < window[1], 'window 须为前一段的 [起秒, 止秒]');
    from = Math.max(from, window[0]); to = Math.min(to, window[1]);
  }
  need(to - from >= 0.2, '两段可用的重叠不足 0.2 秒，请核对偏移秒数。后一段从前一段第 9.1 秒开始时填 -9.1');
  const fps = round(Math.min(b.video.fps || 24, 30, MAX_FRAMES / (to - from)));
  const scale = LONG_SIDE / Math.max(a.video.width, a.video.height);
  const frame = { fps, count: Math.max(1, Math.floor((to - from) * fps)),
    width: Math.max(32, Math.round(a.video.width * scale)), height: Math.max(32, Math.round(a.video.height * scale)) };
  const [fa, fb] = await Promise.all([yuvFrames(openingFile, from, frame, signal), yuvFrames(endingFile, from + offset, frame, signal)]);
  need(fa.length && fb.length, '无法读取重叠处的画面');
  const { reliable, reasons, seams } = findSeams({ a: fa, b: fb, width: frame.width, height: frame.height });
  const joins = seams.map(({ index, score, align }) => {
    const cut = from + index / fps;
    return { cutSeconds: round(cut), endingStart: round(Math.max(0, cut + offset)), score, ...(align && { align: { ...align, ease: RANGES.ease[2] } }) };
  });
  return { png: await sheet(openingFile, endingFile, joins, a.video, signal), offset: round(offset), overlap: [round(from), round(to)], reliable, joins,
    ...(!reliable && { warnings: [`结果不可靠：${reasons.map(r => r.message).join('；')}。请看图决定接缝`] }) };
}
