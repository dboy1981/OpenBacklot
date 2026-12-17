import { msg } from './i18n.js';
// 片场导演工作站（Director Studio）融合子工作区：
// - 试音 (voice)：角色试音台 + 句级情绪韵律 TTS + 口型同步门控 + 程序化动作拟音 + 实时频谱波形与画面同屏对戏
// - 剪辑 (edit)：全屏剧院监视器 + 胶片帧条/WebAudio波形多轨时间轴 + 首尾入出点拖拽手柄 + 中段删帧 + 跨版拼镜 (spliceTakes) + A/B 同屏对比
// - 返修 (mask)：画面定格局部重绘黑白二值遮罩 (Inpaint Mask) + 蓝绿双角色运镜/主体动势画笔 + 一键派发 Agent 返修
// 严格遵循 CSP（无任何行内 style 属性）。
import { timelineColors } from './studio-timeline.js';
import { h, opId, toast, mediaUrl, copyText } from './dom.js';
import { compileMotionVectors } from '/stage-math.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round2 = v => Math.round((Number(v) || 0) * 100) / 100;

const filmstripImgCache = new Map();
const waveformPeaksCache = new Map();

const DEFAULT_VOICE_PRESETS = [
  ['ceo_baritone', msg('沉稳霸总 / 冷峻男主')],
  ['aloof_heroine', msg('清冷御姐 / 决绝女主')],
  ['passionate_youth', msg('热血少年 / 剑客')],
  ['sweet_girl', msg('灵动少女 / 甜妹')],
  ['gentle_scholar', msg('古风温润公子')],
  ['stern_elder', msg('威严长者 / 家主')],
  ['villain_cold', msg('阴冷反派')],
  ['narrator_epic', msg('电影感旁白')]
];

function fmtTimecode(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = (s - m * 60).toFixed(2).padStart(5, '0');
  return `${String(m).padStart(2, '0')}:${rem}`;
}

function drawPill(ctx, x, y, w, hPx, r) {
  const rad = Math.min(r, w / 2, hPx / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + hPx, rad);
  ctx.arcTo(x + w, y + hPx, x, y + hPx, rad);
  ctx.arcTo(x, y + hPx, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export async function decodeMediaWaveform(mediaId, bins = 360) {
  if (!mediaId) return null;
  if (waveformPeaksCache.has(mediaId)) return waveformPeaksCache.get(mediaId);
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    const res = await fetch(mediaUrl(mediaId), { credentials: 'same-origin' });
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength > 80 * 1024 * 1024) return null;
    const actx = new AudioCtx();
    try {
      const decoded = await actx.decodeAudioData(buf);
      const ch = decoded.getChannelData(0);
      const peaks = new Float32Array(bins);
      const step = Math.max(1, Math.floor(ch.length / bins));
      for (let i = 0; i < bins; i++) {
        let mx = 0;
        const s = i * step, e = Math.min(ch.length, s + step);
        for (let j = s; j < e; j++) {
          const a = Math.abs(ch[j]);
          if (a > mx) mx = a;
        }
        peaks[i] = mx;
      }
      const out = { peaks, duration: decoded.duration };
      waveformPeaksCache.set(mediaId, out);
      return out;
    } finally {
      await actx.close().catch(() => {});
    }
  } catch {
    return null;
  }
}

export async function loadMediaFilmstrip(api, projectId, mediaId) {
  if (!mediaId) return null;
  if (filmstripImgCache.has(mediaId)) return filmstripImgCache.get(mediaId);
  try {
    const info = await api(`/projects/${projectId}/media/${mediaId}/filmstrip?count=12`);
    if (!info?.ready || !info?.imageUrl) return null;
    const img = await new Promise(resolve => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => resolve(null);
      el.src = info.imageUrl;
    });
    const out = { ...info, img };
    filmstripImgCache.set(mediaId, out);
    return out;
  } catch {
    return null;
  }
}

/**
 * 绘制剪辑与试音模式下的专业多轨 NLE 时间轴（含胶片帧缩略图轨、黄柄入出点、中段红框删帧、跨版拼镜轨、WebAudio真实波形轨与配音轨）。
 */
export function drawMediaNleTimeline({
  canvas,
  duration = 5,
  playhead = 0,
  fps = 24,
  editDraft,
  filmstrip,
  videoWave,
  voiceWave,
  activeVideo,
  secondVideo,
  activeVoice,
  shotMeta,
  autoFoleyCues = []
}) {
  const { dark, bg, rulerBg, trackBg, lineCol, textCol, mutedCol, activeCol } = timelineColors();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cssW = canvas.clientWidth || 960;
  const dur = Math.max(0.5, Number(duration) || 5);
  const hasSplice = Boolean(editDraft?.spliceEnabled && secondVideo);
  const headerH = 24;
  const filmH = 44;
  const spliceH = hasSplice ? 26 : 0;
  const waveH = 34;
  const voiceH = 28;
  const foleyH = autoFoleyCues.length ? 22 : 0;
  const cssH = headerH + filmH + spliceH + waveH + voiceH + foleyH + 8;

  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssW, cssH);

  const labelColW = cssW < 500 ? 90 : 164;
  const trackW = Math.max(140, cssW - labelColW - 20);
  const timeToX = t => labelColW + (clamp(t, 0, dur) / dur) * trackW;

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, cssW, cssH);
  ctx.fillStyle = rulerBg;
  ctx.fillRect(0, 0, labelColW, cssH);

  // 顶部时间刻度尺
  ctx.fillStyle = mutedCol;
  ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText(msg`轨道 · ${fps}fps`, 12, 16);
  ctx.strokeStyle = lineCol;
  ctx.beginPath(); ctx.moveTo(0, headerH); ctx.lineTo(cssW, headerH); ctx.stroke();

  const stepSec = dur <= 6 ? 1 : dur <= 16 ? 2 : 5;
  for (let s = 0; s <= dur + 0.001; s += stepSec * 0.25) {
    const x = timeToX(s);
    const major = Math.abs(s % stepSec) < 0.01 || Math.abs((s % stepSec) - stepSec) < 0.01;
    ctx.strokeStyle = major ? mutedCol : lineCol;
    ctx.beginPath(); ctx.moveTo(x, major ? 13 : 19); ctx.lineTo(x, cssH); ctx.stroke();
    if (major) {
      ctx.fillStyle = mutedCol;
      ctx.font = '500 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(`${s.toFixed(dur < 4 ? 1 : 0)}s`, x + 3, 14);
    }
  }

  let curY = headerH;
  const headCut = clamp(Number(editDraft?.headCut) || 0, 0, dur);
  const tailCut = clamp(Number(editDraft?.tailCut) || 0, 0, Math.max(0, dur - headCut));
  const outTime = Math.max(headCut, dur - tailCut);
  const cutRanges = Array.isArray(editDraft?.cutRanges) ? editDraft.cutRanges : [];

  // ── 轨道 1：胶片帧条 + 黄柄入出点裁切手柄 ────────────────────────
  ctx.fillStyle = textCol;
  ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText(msg`V1  画面${activeVideo ? ` · v${activeVideo.number}` : ''}`, 12, curY + 26);

  drawPill(ctx, labelColW, curY + 3, trackW, filmH - 6, 6);
  ctx.save();
  ctx.clip();
  if (filmstrip?.img) {
    ctx.drawImage(filmstrip.img, labelColW, curY + 3, trackW, filmH - 6);
  } else {
    ctx.fillStyle = trackBg;
    ctx.fillRect(labelColW, curY + 3, trackW, filmH - 6);
    ctx.fillStyle = textCol;
    ctx.font = '500 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.fillText(activeVideo ? msg`视频 第 ${activeVideo.number} 版（拖动下方黄柄裁首尾，按 I/O 设入出点）` : msg('等待本镜视频'), labelColW + 10, curY + 26);
  }
  // 首尾裁掉暗区遮罩
  const inX = timeToX(headCut);
  const outX = timeToX(outTime);
  if (inX > labelColW + 0.5) {
    ctx.fillStyle = 'rgba(15, 23, 42, 0.62)';
    ctx.fillRect(labelColW, curY + 3, inX - labelColW, filmH - 6);
  }
  if (outX < labelColW + trackW - 0.5) {
    ctx.fillStyle = 'rgba(15, 23, 42, 0.62)';
    ctx.fillRect(outX, curY + 3, labelColW + trackW - outX, filmH - 6);
  }
  // 中段删帧红斜纹区
  for (const cr of cutRanges) {
    const cx1 = timeToX(cr.start), cx2 = timeToX(cr.end);
    if (cx2 > cx1 + 1) {
      ctx.fillStyle = 'rgba(239, 68, 68, 0.52)';
      ctx.fillRect(cx1, curY + 3, cx2 - cx1, filmH - 6);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(cx1, curY + 4, cx2 - cx1, filmH - 8);
    }
  }
  ctx.restore();

  // 黄色专业 NLE 入出点边框与拖拽手柄
  ctx.strokeStyle = activeCol;
  ctx.lineWidth = 2;
  ctx.strokeRect(inX, curY + 3, Math.max(4, outX - inX), filmH - 6);
  ctx.fillStyle = activeCol;
  drawPill(ctx, inX - 4, curY + 2, 8, filmH - 4, 3); ctx.fill();
  drawPill(ctx, outX - 4, curY + 2, 8, filmH - 4, 3); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(inX - 1, curY + 13, 2, filmH - 26);
  ctx.fillRect(outX - 1, curY + 13, 2, filmH - 26);

  const handles = {
    inHandle: { x: inX, yTop: curY, yBot: curY + filmH },
    outHandle: { x: outX, yTop: curY, yBot: curY + filmH }
  };
  curY += filmH;
  ctx.strokeStyle = lineCol;
  ctx.beginPath(); ctx.moveTo(0, curY); ctx.lineTo(cssW, curY); ctx.stroke();

  // ── 轨道 2（可选）：跨版本拼镜轨 (spliceTakes) ───────────────────
  if (hasSplice) {
    const cutSec = clamp(Number(editDraft.spliceCutSeconds) || dur * 0.5, 0.2, dur - 0.2);
    const sx = timeToX(cutSec);
    ctx.fillStyle = textCol;
    ctx.font = '500 11.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.fillText(msg('🔀  跨版拼镜'), 12, curY + 17);

    drawPill(ctx, labelColW, curY + 3, Math.max(12, sx - labelColW - 1), spliceH - 6, 4);
    ctx.fillStyle = '#dbeafe'; ctx.fill();
    ctx.fillStyle = '#1e40af';
    ctx.font = '600 10.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.fillText(msg`前段 v${activeVideo?.number ?? 1} (0 → ${cutSec.toFixed(2)}s)`, labelColW + 6, curY + 16);

    drawPill(ctx, sx + 1, curY + 3, Math.max(12, labelColW + trackW - sx - 1), spliceH - 6, 4);
    ctx.fillStyle = '#fce7f3'; ctx.fill();
    ctx.fillStyle = '#9d174d';
    ctx.fillText(msg`后段 v${secondVideo.number} (接自 ${(Number(editDraft.spliceEndingStart) || cutSec).toFixed(2)}s)`, sx + 7, curY + 16);

    handles.spliceHandle = { x: sx, yTop: curY, yBot: curY + spliceH };
    curY += spliceH;
    ctx.strokeStyle = lineCol;
    ctx.beginPath(); ctx.moveTo(0, curY); ctx.lineTo(cssW, curY); ctx.stroke();
  }

  // ── 轨道 3：原片音频真实波形轨 ──────────────────────────────────
  ctx.fillStyle = textCol;
  ctx.font = '500 11.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText(msg('A1  原片'), 12, curY + 21);
  const midY = curY + waveH / 2;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
  ctx.beginPath(); ctx.moveTo(labelColW, midY); ctx.lineTo(labelColW + trackW, midY); ctx.stroke();
  if (videoWave?.peaks?.length) {
    const peaks = videoWave.peaks;
    const barW = trackW / peaks.length;
    for (let i = 0; i < peaks.length; i++) {
      const t = ((i + 0.5) / peaks.length) * dur;
      const trimmed = t < headCut || t > outTime || cutRanges.some(c => t >= c.start && t <= c.end);
      const amp = Math.max(0.05, Math.min(1, peaks[i])) * (waveH * 0.42);
      ctx.fillStyle = trimmed ? 'rgba(148, 163, 184, 0.30)' : '#0ea5e9';
      ctx.fillRect(labelColW + i * barW, midY - amp, Math.max(1, barW * 0.76), amp * 2);
    }
  } else {
    ctx.fillStyle = mutedCol;
    ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.fillText(activeVideo ? msg('原片音轨包络已就绪') : msg('尚无原片音轨'), labelColW + 8, curY + 20);
  }
  curY += waveH;
  ctx.strokeStyle = lineCol;
  ctx.beginPath(); ctx.moveTo(0, curY); ctx.lineTo(cssW, curY); ctx.stroke();

  // ── 轨道 4：角色台词与情绪配音轨 ─────────────────────────────────
  ctx.fillStyle = textCol;
  ctx.font = '500 11.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText(`A2  ${shotMeta?.speaker ? shotMeta.speaker + msg('配音') : msg('角色配音')}`, 12, curY + 18);
  const vDur = voiceWave?.duration ? Math.min(dur, voiceWave.duration) : dur;
  drawPill(ctx, labelColW, curY + 4, Math.max(36, timeToX(vDur) - labelColW), voiceH - 8, 5);
  ctx.fillStyle = activeVoice ? (dark ? '#25514b' : '#dcfce7') : trackBg;
  ctx.fill();
  if (voiceWave?.peaks?.length) {
    const vMid = curY + voiceH / 2;
    const vW = Math.max(36, timeToX(vDur) - labelColW);
    const bW = vW / voiceWave.peaks.length;
    for (let i = 0; i < voiceWave.peaks.length; i++) {
      const amp = Math.max(0.06, Math.min(1, voiceWave.peaks[i])) * (voiceH * 0.34);
      ctx.fillStyle = 'rgba(22, 163, 74, 0.55)';
      ctx.fillRect(labelColW + i * bW, vMid - amp, Math.max(1, bW * 0.75), amp * 2);
    }
  }
  ctx.fillStyle = activeVoice ? textCol : mutedCol;
  ctx.font = '500 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  const lineSummary = activeVoice
    ? msg`配音 v${activeVoice.number} (${({ accepted: msg('已采纳'), rejected: msg('已退回'), superseded: msg('历史版') })[activeVoice.state] || msg('候选')}) · ${activeVoice.inputs?.text || msg('外部配音')}`
    : (shotMeta?.line ? msg`原声 · ${shotMeta.line.slice(0, 28)}` : msg('本镜无对白'));
  ctx.fillText(lineSummary.slice(0, 52), labelColW + 8, curY + 18);
  curY += voiceH;

  // ── 轨道 5（可选）：程序化动作拟音轨 (V2A Foley) ──────────────────
  if (foleyH > 0) {
    ctx.strokeStyle = lineCol;
    ctx.beginPath(); ctx.moveTo(0, curY); ctx.lineTo(cssW, curY); ctx.stroke();
    ctx.fillStyle = textCol;
    ctx.font = '500 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.fillText(msg('A3  拟音'), 12, curY + 15);
    for (const cue of autoFoleyCues) {
      const fx = timeToX(cue.at ?? 0.4);
      drawPill(ctx, fx, curY + 3, 118, foleyH - 6, 4);
      ctx.fillStyle = '#fef3c7'; ctx.fill();
      ctx.fillStyle = '#92400e';
      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      ctx.fillText(msg`拟音 · ${cue.kind.replace('foley_', '')}`, fx + 6, curY + 14);
    }
  }

  // 左列分隔线与红色播放头指针
  ctx.strokeStyle = lineCol;
  ctx.beginPath(); ctx.moveTo(labelColW, 0); ctx.lineTo(labelColW, cssH); ctx.stroke();

  const px = timeToX(playhead);
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = 1.8;
  ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, cssH); ctx.stroke();
  ctx.fillStyle = '#ef4444';
  ctx.beginPath();
  ctx.moveTo(px - 5, 0); ctx.lineTo(px + 5, 0); ctx.lineTo(px, 8);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
  return { labelColW, trackW, dur, handles };
}

/**
 * 绘制试音模式下的实时声纹波形与情绪韵律可视化条。
 */
export function drawVoiceVisualizerCanvas(canvas, waveData, progress01 = 0, speaker = '', cleanLine = '', emotion = '') {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 540;
  const hPx = canvas.clientHeight || 86;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hPx * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hPx * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, hPx);

  drawPill(ctx, 0, 0, w, hPx, 14);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.76)';
  ctx.fill();

  const bars = 64;
  const padX = 20;
  const availW = w - padX * 2;
  const step = availW / bars;
  const midY = 34;
  for (let i = 0; i < bars; i++) {
    const frac = i / bars;
    let amp = 0.05;
    if (waveData?.peaks?.length) {
      const idx = Math.min(waveData.peaks.length - 1, Math.floor(frac * waveData.peaks.length));
      amp = Math.max(0.08, Math.min(1, waveData.peaks[idx]));
    }
    const bh = amp * 22;
    ctx.fillStyle = frac <= progress01 ? '#38bdf8' : 'rgba(226, 232, 240, 0.35)';
    drawPill(ctx, padX + i * step, midY - bh, Math.max(2.5, step * 0.62), bh * 2, 2);
    ctx.fill();
  }

  ctx.fillStyle = '#f8fafc';
  ctx.font = '600 13px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  const subText = cleanLine
    ? `${speaker ? speaker + '：' : ''}${cleanLine}${emotion ? `  [${emotion}]` : ''}`
    : msg('在右侧输入试音台词或点击「试听声线」预览角色配音表现');
  ctx.textAlign = 'center';
  ctx.fillText(subText.slice(0, 48), w / 2, hPx - 13);
  ctx.restore();
}

/**
 * 绘制返修模式下的局部重绘遮罩（Inpaint Mask）与蓝绿双角色运镜轨迹画板，并支持导出纯净黑白二值 PNG。
 */
export function renderMaskRepairCanvas({
  canvas,
  bgSourceEl,
  strokes = [],
  showGoldenGuides = true
}) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, hPx = canvas.height;
  ctx.clearRect(0, 0, w, hPx);

  if (bgSourceEl && ((bgSourceEl.videoWidth > 0) || (bgSourceEl.naturalWidth > 0) || bgSourceEl.tagName === 'CANVAS')) {
    ctx.drawImage(bgSourceEl, 0, 0, w, hPx);
  } else {
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, 0, w, hPx);
  }

  if (showGoldenGuides) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.20)';
    ctx.lineWidth = 1;
    for (const r of [1 / 3, 2 / 3]) {
      ctx.beginPath(); ctx.moveTo(w * r, 0); ctx.lineTo(w * r, hPx); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, hPx * r); ctx.lineTo(w, hPx * r); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.36)';
    ctx.setLineDash([6, 4]);
    for (const g of [0.382, 0.618]) {
      ctx.beginPath(); ctx.moveTo(w * g, 0); ctx.lineTo(w * g, hPx); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, hPx * g); ctx.lineTo(w, hPx * g); ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  for (const s of strokes) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (s.kind === 'inpaint') {
      // 半透明洋红+亮白双层描边，在亮暗背景上都清晰可见
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.52)';
      ctx.lineWidth = (s.brushSize || 34) * (w / 720);
      ctx.beginPath();
      (s.pts || []).forEach(([nx, ny], i) => {
        if (i === 0) ctx.moveTo(nx * w, ny * hPx);
        else ctx.lineTo(nx * w, ny * hPx);
      });
      ctx.stroke();
    } else if (s.kind === 'cam_vec' || s.kind === 'sub_vec') {
      const col = s.kind === 'cam_vec' ? '#2563eb' : '#10b981';
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = 4;
      const [x1, y1] = [s.x1 * w, s.y1 * hPx];
      const [x2, y2] = [s.x2 * w, s.y2 * hPx];
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      const ang = Math.atan2(y2 - y1, x2 - x1);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - 14 * Math.cos(ang - Math.PI / 6), y2 - 14 * Math.sin(ang - Math.PI / 6));
      ctx.lineTo(x2 - 14 * Math.cos(ang + Math.PI / 6), y2 - 14 * Math.sin(ang + Math.PI / 6));
      ctx.closePath();
      ctx.fill();
    } else if (s.kind === 'note_box') {
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 3;
      const rx = Math.min(s.x1, s.x2) * w, ry = Math.min(s.y1, s.y2) * hPx;
      const rw = Math.abs(s.x2 - s.x1) * w, rh = Math.abs(s.y2 - s.y1) * hPx;
      ctx.strokeRect(rx, ry, rw, rh);
    }
    ctx.restore();
  }
}

export function exportBinaryInpaintMaskBase64(width, height, strokes = []) {
  const off = document.createElement('canvas');
  off.width = width;
  off.height = height;
  const ctx = off.getContext('2d');
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const s of strokes) {
    if (s.kind === 'inpaint' && s.pts?.length) {
      ctx.lineWidth = (s.brushSize || 34) * (width / 720);
      ctx.beginPath();
      s.pts.forEach(([nx, ny], i) => {
        if (i === 0) ctx.moveTo(nx * width, ny * height);
        else ctx.lineTo(nx * width, ny * height);
      });
      ctx.stroke();
    } else if (s.kind === 'note_box') {
      const rx = Math.min(s.x1, s.x2) * width, ry = Math.min(s.y1, s.y2) * height;
      const rw = Math.abs(s.x2 - s.x1) * width, rh = Math.abs(s.y2 - s.y1) * height;
      ctx.fillRect(rx, ry, rw, rh);
    }
  }
  return off.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
}

export function compileRepairStrokesToVectors(strokes = []) {
  const mapped = strokes
    .filter(s => s.kind === 'cam_vec' || s.kind === 'sub_vec')
    .map(s => ({
      tool: 'arrow',
      vectorRole: s.kind === 'cam_vec' ? 'camera' : 'subject',
      x1: s.x1,
      y1: s.y1,
      x2: s.x2,
      y2: s.y2
    }));
  return compileMotionVectors(mapped);
}

export { DEFAULT_VOICE_PRESETS, fmtTimecode, round2, clamp };
