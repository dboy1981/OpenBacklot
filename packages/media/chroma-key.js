// 绿幕 / 蓝幕抠像：先在本机判断这段素材抠不抠得干净，再给出可以直接用的参数。
// 判断只看采样帧的像素：幕布占画面多少、铺没铺到画面边、打光匀不匀、主体里有没有接近幕布的颜色。
// 结论是筛查，不是保证：头发丝、半透明物件、运动模糊要看预览图再决定。
import { run } from './tools.js';

export const CHROMA_KEY_VERSION = 1;
const W = 64, H = 36;
const r3 = v => Math.round(v * 1000) / 1000;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const hex = rgb => '#' + rgb.map(x => Math.round(clamp(x, 0, 255)).toString(16).padStart(2, '0')).join('');
export const parseHex = text => /^#[0-9a-f]{6}$/i.test(text ?? '') ? [1, 3, 5].map(i => parseInt(text.slice(i, i + 2), 16)) : null;
const NAMED = { green: '#00d000', blue: '#0040d0' };
export const keyColor = color => parseHex(NAMED[color] ?? color);

// 与 FFmpeg chromakey 同一把尺：BT.601 色度平面上的距离，归一到 0–1。
const chroma = ([r, g, b]) => [-0.148 * r - 0.291 * g + 0.439 * b + 128, 0.439 * r - 0.368 * g - 0.071 * b + 128];
const distance = (a, b) => Math.sqrt(((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) / (255 * 255 * 2));
const quantile = (list, q) => { const s = [...list].sort((a, b) => a - b); return s[Math.round(q * (s.length - 1))]; };
const median = list => quantile(list, 0.5);

// 幕布色：某一原色明显压过另外两个，并且够亮。
const screenKind = ([r, g, b]) => g - Math.max(r, b) >= 40 && g >= 80 ? 'green' : b - Math.max(r, g) >= 40 && b >= 80 ? 'blue' : null;

async function smallFrame(file, at, signal) {
  const { stdout } = await run('ffmpeg', ['-v', 'error', ...(at == null ? [] : ['-ss', String(at)]), '-i', file, '-frames:v', '1',
    '-vf', `scale=${W}:${H}:flags=area,format=rgb24`, '-f', 'rawvideo', '-'], { step: 'key_probe', signal, timeoutMs: 60_000 });
  return stdout.length === W * H * 3 ? stdout : null;
}

/** 纯函数：一组小帧（rgb24，64×36）→ 抠像可行性。 */
export function judgeFrames(frames) {
  const stats = { green: [], blue: [] };
  for (const f of frames) {
    const n = { green: 0, blue: 0 }, edge = { green: 0, blue: 0 };
    let border = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3, kind = screenKind([f[i], f[i + 1], f[i + 2]]);
      const onEdge = x === 0 || y === 0 || x === W - 1 || y === H - 1;
      if (onEdge) border++;
      if (!kind) continue;
      n[kind]++;
      if (onEdge) edge[kind]++;
    }
    for (const k of ['green', 'blue']) stats[k].push({ cover: n[k] / (W * H), edge: edge[k] / border });
  }
  const kind = median(stats.green.map(s => s.cover)) >= median(stats.blue.map(s => s.cover)) ? 'green' : 'blue';
  const covers = stats[kind].map(s => s.cover);
  const votes = covers.filter(c => c >= 0.25).length;
  const base = { frames: frames.length, screen: kind, coverage: r3(median(covers)), edge: r3(median(stats[kind].map(s => s.edge))) };
  if (!frames.length || votes < Math.ceil(frames.length * 0.6)) {
    return { ...base, usable: false, reason: base.coverage < 0.05 ? '采样帧里没有看到成片的绿色或蓝色幕布' : '幕布只占画面一小部分，或只在部分时间出现' };
  }
  // 幕布像素的中位色当键色；再量幕布自身的色度散布和主体离键色有多远。
  const screenPx = [], subjectPx = [], lumas = [];
  for (const f of frames) for (let i = 0; i < f.length; i += 3) {
    const px = [f[i], f[i + 1], f[i + 2]];
    if (screenKind(px) === kind) { screenPx.push(px); lumas.push(0.299 * px[0] + 0.587 * px[1] + 0.114 * px[2]); }
    else subjectPx.push(px);
  }
  const key = [0, 1, 2].map(c => median(screenPx.map(p => p[c])));
  const k = chroma(key);
  const spread = quantile(screenPx.map(p => distance(chroma(p), k)), 0.97);
  // 很暗的像素色度不可靠，FFmpeg 也基本不会把它们抠掉，不计入主体距离。
  const lit = subjectPx.filter(p => Math.max(...p) >= 48);
  const nearest = lit.length ? quantile(lit.map(p => distance(chroma(p), k)), 0.03) : 1;
  const meanLuma = lumas.reduce((a, b) => a + b, 0) / lumas.length;
  const uneven = Math.sqrt(lumas.reduce((a, b) => a + (b - meanLuma) ** 2, 0) / lumas.length);
  const want = spread * 1.15 + 0.03;
  const similarity = r3(clamp(Math.min(want, nearest * 0.85), 0.05, 0.45));
  const warnings = [];
  if (nearest * 0.85 < want) warnings.push('主体里有接近幕布的颜色，可能被抠穿；已把容差压低，幕布边角可能残留');
  if (uneven > 28) warnings.push('幕布明暗不匀，暗处可能抠不干净');
  if (base.edge < 0.5) warnings.push('幕布没有铺满画面四周，边上会露出原场景，需要先裁切');
  return { ...base, usable: true, color: hex(key), similarity, blend: r3(clamp(similarity * 0.3, 0.03, 0.12)),
    spread: r3(spread), subjectDistance: r3(nearest), unevenLuma: Math.round(uneven), warnings };
}

/** 在片段里均匀取 5 帧（图片取 1 帧）判断。 */
export async function inspectKey(file, { start = 0, end = 0, still = false, signal } = {}) {
  const times = still ? [null] : [0.1, 0.3, 0.5, 0.7, 0.9].map(k => r3(start + (end - start) * k));
  const frames = [];
  for (const at of times) {
    const f = await smallFrame(file, at, signal);
    if (f) frames.push(f);
  }
  return { ...judgeFrames(frames), sampled: still ? [0] : times.slice(0, frames.length) };
}

/** 抠像滤镜串：输入任意像素格式，输出带透明通道的 RGBA，并压掉主体边缘的溢色。 */
// 去溢色会把主体上偏绿（或偏蓝）的颜色一起压掉，黄色会偏橙、青色会偏蓝；主体穿这些颜色时关掉它。
export function keyFilter({ color, similarity, blend, despill = true }) {
  const rgb = keyColor(color);
  const type = rgb[2] > rgb[1] ? 'blue' : 'green';
  return `chromakey=color=0x${hex(rgb).slice(1)}:similarity=${similarity}:blend=${blend},format=rgba` + (despill ? `,despill=type=${type}` : '');
}

/** 对照图：左边原画，右边抠像后叠在背景上。没给背景时用洋红底，残留的幕布色和抠穿的洞都显眼。 */
export async function keyPreview(file, output, key, { at = null, background = null, backdrop = '#b04090', signal } = {}) {
  const w = 480;
  const size = `scale=${w}:-2:flags=bicubic,setsar=1`;
  const back = background
    ? ['-i', background.file]
    : ['-f', 'lavfi', '-i', `color=c=0x${hex(parseHex(backdrop)).slice(1)}:s=16x16`];
  const graph = [
    // 定位后的第一帧时间戳未必是 0，不归零的话叠加会先输出一帧只有背景的画面。
    `[0:v]setpts=PTS-STARTPTS,${size},split[left][src]`,
    `[src]${keyFilter(key)}[fg]`,
    `[1:v][fg]scale2ref=flags=bicubic[bg0][fg1]`,
    `[bg0]setsar=1[bg]`,
    `[bg][fg1]overlay=format=auto[right0]`,
    `[right0]format=rgb24[right]`,
    `[left]format=rgb24[l]`,
    `[l][right]hstack=inputs=2[out]`
  ];
  await run('ffmpeg', ['-y', '-v', 'error', ...(at == null ? [] : ['-ss', String(at)]), '-i', file, ...back,
    '-filter_complex', graph.join(';'), '-map', '[out]', '-frames:v', '1', '-f', 'image2', '-c:v', 'png', output],
    { step: 'key_preview', signal, timeoutMs: 60_000 });
}
