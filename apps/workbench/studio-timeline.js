import { msg } from './i18n.js';
// Video Studio multi-track Canvas timeline (OpenMotion-inspired).
// Zero external dependencies, strict CSP (no inline style attributes).
import { h, icon } from './dom.js';

const studioPaths = {
  unlock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0M12 15v2',
  person: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 7 0 0 1 16 0',
  tree: 'M12 2 5 10h3l-5 7h18l-5-7h3zM12 17v5',
  mic: 'M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0zM5 10v1a7 7 0 1 0 14 0v-1M12 18v4',
  brush: 'm9 13 9-10a2 2 0 0 1 3 3L11 16M10 14c-6-2-4 5-8 6 3 2 12 1 8-6z',
  contrast: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 3v18m4-15v12',
  prev: 'M6 5v14M18 5 8 12l10 7z',
  next: 'M18 5v14M6 5l10 7-10 7z',
  forward: 'M5 12h14m-6-6 6 6-6 6',
  copy: 'M9 9h11v11H9zM15 5V3H3v12h2',
  remove: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  focus: 'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5',
  restore: 'M8 4v5H3m18 0h-5V4m0 16v-5h5M3 15h5v5',
  loop: 'M4 11V9a3 3 0 0 1 3-3h12m-3-3 3 3-3 3m4 4v2a3 3 0 0 1-3 3H5m3 3-3-3 3-3',
  snap: 'M4 4v9a8 8 0 0 0 16 0V4h-5v9a3 3 0 0 1-6 0V4zM4 9h5m6 0h5',
  trimLeft: 'M5 4v16M19 12H9m4-4-4 4 4 4',
  trimRight: 'M19 4v16M5 12h10m-4-4 4 4-4 4',
  razor: 'M4 20 19 5M14 5h5v5M7 13l4 4',
  compare: 'M12 3v18M4 6h5v12H4zM15 6h5v12h-5z'
};

export function studioIcon(name) {
  const svg = icon(name);
  if (studioPaths[name]) svg.querySelector('path').setAttribute('d', studioPaths[name]);
  return svg;
}

// Mutate only panel visibility. An inspector toggle should never interrupt playback,
// drop a draft, or recreate a WebGL scene.
export function studioPanes(root, leftName) {
  const compact = window.matchMedia('(max-width: 880px)').matches;
  if (compact) root.classList.add('vs-hide-left', 'vs-hide-right');
  const labels = { left: leftName, right: msg('检查器') };
  const sync = (key, btn) => {
    const focus = root.classList.contains('vs-focus');
    const shown = key === 'focus' ? focus : !focus && !root.classList.contains('vs-hide-' + key);
    btn.title = key === 'focus' ? (focus ? msg('退出专注预览') : msg('专注预览')) : (shown ? msg('收起') : msg('展开')) + labels[key];
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute(key === 'focus' ? 'aria-pressed' : 'aria-expanded', String(shown));
    if (key === 'focus') btn.replaceChildren(studioIcon(focus ? 'restore' : 'focus'));
  };
  const refresh = () => root.querySelectorAll('[data-studio-control]').forEach(b => sync(b.dataset.studioControl, b));
  const reveal = key => {
    root.classList.remove('vs-focus', 'vs-hide-' + key);
    refresh();
  };
  const button = key => {
    const b = h('button', {
      type: 'button', class: 'vs-icon-btn', 'data-studio-control': key,
      onclick: () => {
        if (key === 'focus') root.classList.toggle('vs-focus');
        else if (root.classList.contains('vs-focus')) reveal(key);
        else root.classList.toggle('vs-hide-' + key);
        refresh();
      }
    }, icon(key === 'left' ? 'panel' : 'sliders'));
    sync(key, b);
    return b;
  };
  root.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.defaultPrevented && root.classList.contains('vs-focus')) {
      root.classList.remove('vs-focus');
      refresh();
    }
  });
  return { button, reveal };
}

export function timelineColors() {
  const dark = document.documentElement.dataset.theme === 'dark' ||
    (!document.documentElement.dataset.theme && window.matchMedia('(prefers-color-scheme: dark)').matches);
  return dark
    ? { dark, bg: '#17181a', rulerBg: '#1e2023', trackBg: '#24262a', lineCol: '#383b40', textCol: '#f0f0f1', mutedCol: '#a1a4ad', activeCol: '#f8c557' }
    : { dark, bg: '#f6f6f5', rulerBg: '#fcfcfb', trackBg: '#ececeb', lineCol: '#d8d8d6', textCol: '#262729', mutedCol: '#67686b', activeCol: '#af6500' };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round3 = v => Math.round((Number(v) || 0) * 1000) / 1000;

export function formatTimecode(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = (s - m * 60).toFixed(2).padStart(5, '0');
  return `${String(m).padStart(2, '0')}:${rem}`;
}

export function formatClock(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = String(s % 60).padStart(2, '0');
  return `${String(m).padStart(2, '0')}:${rem}`;
}

const thumbCache = new Map();
const waveCache = new Map();
const videoExtractQueue = [];
let activeVideoExtracts = 0;

export function filmstripFrameIndex(srcTime, assetDuration, frameCount, readyCount = frameCount) {
  const count = Math.max(1, Math.floor(Number(frameCount) || 1));
  const avail = Math.max(1, Math.min(count, Math.floor(Number(readyCount) || count)));
  const dur = Math.max(0.04, Number(assetDuration) || 1);
  const ratio = clamp((Number(srcTime) || 0) / dur, 0, 0.999999);
  return Math.min(avail - 1, Math.floor(ratio * count));
}

export function drawFilmstripTiles(ctx, strip, { x, y, w, h: hPx, srcStart = 0, srcEnd = 0, assetDuration = 1 }) {
  if (!strip?.img || strip.readyCount <= 0) return false;
  const imgW = strip.img.naturalWidth || strip.img.width || 0;
  const imgH = strip.img.naturalHeight || strip.img.height || 0;
  if (imgW <= 0 || imgH <= 0) return false;
  const count = Math.max(1, strip.count || 1);
  const frameW = imgW / count;
  const frameH = imgH;
  const tileW = Math.max(24, Math.round(hPx * (16 / 9)));
  const coverScale = Math.max(tileW / frameW, hPx / frameH);
  const cropW = tileW / coverScale;
  const cropH = hPx / coverScale;
  const cropX = (frameW - cropW) / 2;
  const cropY = (frameH - cropH) / 2;
  const span = Math.max(0, (Number(srcEnd) || 0) - (Number(srcStart) || 0));

  ctx.globalAlpha = 0.78;
  for (let tx = x; tx < x + w; tx += tileW) {
    const frac = clamp((tx + tileW * 0.5 - x) / Math.max(1, w), 0, 1);
    const srcTime = (Number(srcStart) || 0) + frac * span;
    const idx = count === 1 ? 0 : filmstripFrameIndex(srcTime, assetDuration, count, strip.readyCount);
    ctx.drawImage(strip.img, idx * frameW + cropX, cropY, cropW, cropH, tx, y, tileW, hPx);
  }
  ctx.globalAlpha = 1;
  return true;
}

function notifyStripWaiters(entry) {
  for (const fn of [...entry.waiters]) {
    try { fn(); } catch {}
  }
  if (!entry.loading) entry.waiters.clear();
}

function pumpVideoExtractQueue() {
  while (activeVideoExtracts < 2 && videoExtractQueue.length) {
    const job = videoExtractQueue.shift();
    activeVideoExtracts++;
    extractVideoFilmstrip(job).finally(() => {
      activeVideoExtracts--;
      pumpVideoExtractQueue();
    });
  }
}

function extractVideoFilmstrip({ entry, mediaUrl, duration, count }) {
  return new Promise(resolve => {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    v.src = mediaUrl;
    const tileW = 120, tileH = 68;
    const off = document.createElement('canvas');
    off.width = tileW * count;
    off.height = tileH;
    const ctx = off.getContext('2d');
    let idx = 0, done = false, stepTimer = null;

    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(stepTimer);
      entry.loading = false;
      if (entry.readyCount > 0) entry.img = off;
      notifyStripWaiters(entry);
      v.removeAttribute('src');
      v.load();
      resolve();
    };

    const targetTime = i => {
      const dur = Math.max(0.1, Number(v.duration) && Number.isFinite(v.duration) ? v.duration : (duration || 1));
      return clamp(((i + 0.5) / count) * dur, 0.04, Math.max(0.04, dur - 0.04));
    };

    const seekNext = () => {
      if (done || idx >= count) return finish();
      clearTimeout(stepTimer);
      stepTimer = setTimeout(() => {
        if (done) return;
        idx++;
        seekNext();
      }, 2500);
      const t = targetTime(idx);
      if (Math.abs(v.currentTime - t) < 0.04) {
        captureCurrent();
      } else {
        try { v.currentTime = t; } catch { finish(); }
      }
    };

    const captureCurrent = () => {
      if (done) return;
      clearTimeout(stepTimer);
      try {
        const vw = v.videoWidth || tileW, vh = v.videoHeight || tileH;
        const scale = Math.max(tileW / vw, tileH / vh);
        const dw = vw * scale, dh = vh * scale;
        ctx.save();
        ctx.beginPath();
        ctx.rect(idx * tileW, 0, tileW, tileH);
        ctx.clip();
        ctx.drawImage(v, idx * tileW + (tileW - dw) / 2, (tileH - dh) / 2, dw, dh);
        ctx.restore();
        entry.img = off;
        entry.readyCount = idx + 1;
        if (idx === 0 || idx === count - 1 || idx % 4 === 3) notifyStripWaiters(entry);
      } catch {
        return finish();
      }
      idx++;
      if (idx < count) seekNext();
      else finish();
    };

    v.onloadeddata = () => seekNext();
    v.onseeked = captureCurrent;
    v.onerror = finish;
    stepTimer = setTimeout(finish, 6000);
  });
}

export function loadFilmstrip(asset, mediaUrl, onReady) {
  if (!asset || !['video', 'image'].includes(asset.kind)) return null;
  const cached = thumbCache.get(mediaUrl);
  if (cached) {
    if (cached.loading && onReady) cached.waiters.add(onReady);
    return cached.img ? cached : null;
  }
  const count = asset.kind === 'video' ? clamp(Math.ceil((asset.duration || 8) / 2), 8, 24) : 1;
  const entry = { loading: true, img: null, count, readyCount: 0, waiters: new Set(onReady ? [onReady] : []) };
  thumbCache.set(mediaUrl, entry);
  if (asset.kind === 'image') {
    const img = new Image();
    img.crossOrigin = 'same-origin';
    img.onload = () => { entry.loading = false; entry.img = img; entry.readyCount = 1; notifyStripWaiters(entry); };
    img.onerror = () => { entry.loading = false; entry.waiters.clear(); };
    img.src = mediaUrl;
    return null;
  }
  const img = new Image();
  img.crossOrigin = 'same-origin';
  img.onload = () => {
    entry.loading = false;
    entry.img = img;
    entry.readyCount = count;
    notifyStripWaiters(entry);
  };
  img.onerror = () => {
    videoExtractQueue.push({ entry, mediaUrl, duration: asset.duration || 1, count });
    pumpVideoExtractQueue();
  };
  img.src = `${mediaUrl}/filmstrip.jpg?count=${count}`;
  return null;
}

function loadWaveform(asset, mediaUrl, onReady) {
  if (!asset || asset.kind !== 'audio') return null;
  const cached = waveCache.get(asset.id);
  if (cached) return cached.peaks || null;
  const entry = { loading: true, peaks: null };
  waveCache.set(asset.id, entry);
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) { entry.loading = false; return null; }
  fetch(mediaUrl, { credentials: 'same-origin' })
    .then(r => (r.ok ? r.arrayBuffer() : null))
    .then(async buf => {
      if (!buf || buf.byteLength > 60 * 1024 * 1024) { entry.loading = false; return; }
      const actx = new AudioCtx();
      try {
        const decoded = await actx.decodeAudioData(buf);
        const ch = decoded.getChannelData(0);
        const bins = 240;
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
        entry.peaks = peaks;
        entry.loading = false;
        onReady();
      } finally {
        await actx.close().catch(() => {});
      }
    })
    .catch(() => { entry.loading = false; });
  return null;
}

function roundRect(ctx, x, y, w, hPx, r) {
  const rad = Math.min(r, w / 2, hPx / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + hPx, rad);
  ctx.arcTo(x + w, y + hPx, x, y + hPx, rad);
  ctx.arcTo(x, y + hPx, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function curveClipDuration(clip) {
  const srcDur = Math.max(0.04, (Number(clip.end) || 0) - (Number(clip.start) || 0));
  const pts = clip.speedCurve?.points;
  if (!Array.isArray(pts) || pts.length < 2) return Math.max(0.04, srcDur / (clip.speed || 1));
  let integral = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const dp = Math.max(0, b.pos - a.pos);
    if (dp <= 0) continue;
    integral += Math.abs(b.speed - a.speed) < 1e-6
      ? dp / a.speed
      : dp * Math.log(b.speed / a.speed) / (b.speed - a.speed);
  }
  return Math.max(0.04, srcDur * integral);
}

export function buildClipLayout(plan, assets) {
  const byId = new Map(assets.map(a => [a.id, a]));
  const durs = plan.clips.map(curveClipDuration);
  const rows = [];
  let cursor = 0;
  for (let i = 0; i < plan.clips.length; i++) {
    const clip = plan.clips[i];
    const asset = byId.get(clip.id);
    const len = durs[i];
    const tr = i > 0 && clip.transitionIn?.type && clip.transitionIn.type !== 'none' ? clip.transitionIn : null;
    const overlapIn = tr ? round3(Math.min(Number(tr.duration) || 0.35, Math.min(durs[i - 1], len) * 0.4)) : 0;
    const from = round3(Math.max(0, cursor - (overlapIn >= 0.05 ? overlapIn : 0)));
    const to = round3(from + len);
    rows.push({
      index: i,
      clip,
      asset,
      from,
      to,
      duration: round3(len),
      ...(overlapIn >= 0.05 && { transitionOverlapIn: overlapIn })
    });
    cursor = to;
  }
  return { rows, total: round3(cursor) };
}

export function findClipForAsset(plan, layout, assetId, currentActive = -1, { cycle = false } = {}) {
  if (!assetId || !plan?.clips?.length || !layout?.rows?.length) return null;
  const direct = [];
  const refs = [];
  for (let i = 0; i < layout.rows.length; i++) {
    const row = layout.rows[i];
    const clip = row.clip;
    if (!clip) continue;
    if (clip.id === assetId) {
      direct.push({ index: i, time: row.from, source: 'direct' });
    } else if (
      clip.fx?.key?.background === assetId ||
      clip.picture === assetId ||
      clip.fx?.match === assetId ||
      (Array.isArray(clip.visualOverrides) && clip.visualOverrides.some(o => o?.id === assetId))
    ) {
      refs.push({ index: i, time: row.from, source: 'ref' });
    }
  }
  const layers = [];
  if (!direct.length && !refs.length && Array.isArray(plan.layers)) {
    for (const ly of plan.layers) {
      if (ly?.assetId !== assetId) continue;
      const start = Math.max(0, Number(ly.start) || 0);
      const row = layout.rows.find(r => start >= r.from && start < r.to) ?? layout.rows.at(-1);
      if (row) layers.push({ index: row.index, time: clamp(start, row.from, row.to), source: 'layer' });
    }
  }
  const raw = direct.length ? direct : refs.length ? refs : layers;
  if (!raw.length) return null;
  const seen = new Set();
  const matches = raw.filter(m => !seen.has(m.index) && seen.add(m.index));
  const curPos = matches.findIndex(m => m.index === currentActive);
  const picked = curPos >= 0
    ? matches[cycle && matches.length > 1 ? (curPos + 1) % matches.length : curPos]
    : matches[0];
  return { ...picked, matchCount: matches.length };
}

export function computeFastTrim(row, playhead, side) {
  if (!row || !row.clip || !row.asset) return null;
  if (side !== 'left' && side !== 'right') return null;
  const t = Number(playhead);
  if (!Number.isFinite(t) || !(t > row.from + 0.05 && t < row.to - 0.05)) return null;
  const speed = row.asset.kind === 'video' ? (Number(row.clip.speed) || 1) : 1;
  const offsetOut = t - row.from;
  if (side === 'left') {
    if (row.asset.kind === 'video') {
      const nextStart = round3(row.clip.start + offsetOut * speed);
      if (!(nextStart <= row.clip.end - 0.08 && nextStart > row.clip.start + 0.01)) return null;
      return { index: row.index, patch: { start: nextStart }, nextPlayhead: row.from };
    }
    const nextEnd = round3(row.clip.end - offsetOut);
    if (!(nextEnd >= row.clip.start + 0.08 && nextEnd < row.clip.end - 0.01)) return null;
    return { index: row.index, patch: { end: nextEnd }, nextPlayhead: row.from };
  }
  const nextEnd = round3(row.clip.start + offsetOut * speed);
  if (!(nextEnd >= row.clip.start + 0.08 && nextEnd < row.clip.end - 0.01)) return null;
  return { index: row.index, patch: { end: nextEnd }, nextPlayhead: round3(row.from + offsetOut) };
}

export function createStudioTimeline({
  state,
  url,
  active,
  playhead,
  running,
  dimSelection = false,
  onSelectClip,
  onSelectTrack,
  onSeek,
  onSeekEnd,
  onSplit,
  onFastTrim,
  onMove,
  onTrim,
  onDuplicate,
  onRemove,
  onSlip,
  onRetime,
  onCopyAttrs,
  onPasteAttrs,
  hasCopiedAttrs,
  onToggleTrackLock,
  onNarration,
  onEditNarrationCue,
  onDropFiles,
  onDropAsset,
  getDraggedAsset,
  trackPrefs
}) {
  const prefs = trackPrefs || { lockedV: false, mutedA: false, snap: true, zoom: 1, scroll: 0, tool: 'select' };
  const { plan, assets } = state;
  const lockedV = Boolean(plan.lockedTrack);
  prefs.lockedV = lockedV;
  const layout = buildClipLayout(plan, assets);
  const total = Math.max(layout.total, 0.1);
  let activeIndex = active;
  let curTime = clamp(playhead ?? 0, 0, Math.max(layout.total, 0));
  let zoom = clamp(prefs.zoom ?? 1, 0.4, 8);
  let scrollSec = Math.max(0, prefs.scroll ?? 0);
  let snap = prefs.snap !== false;
  let tool = prefs.tool === 'razor' ? 'razor' : 'select';
  let drag = null;
  let hoverBlade = null;
  let assetDrop = null;
  const agentDiffMap = new Map((state.agentDiff?.clips ?? []).map(item => [item.index, item]));

  const musicAsset = plan.music ? assets.find(a => a.id === plan.music) : null;
  const subAsset = plan.subtitle ? assets.find(a => a.id === plan.subtitle) : null;

  const RULER_H = 26;
  const V_Y = 34, V_H = 52;
  const A_Y = 94, A_H = 38;
  const narration = plan.narration;
  const N_Y = 140, N_H = 24;
  const T_Y = N_Y + (narration ? 30 : 0), T_H = 24;
  const CANVAS_H = T_Y + (subAsset ? 32 : 2);

  const timecodeEl = h('span', { class: 'vs-tl-timecode mono', text: `${formatTimecode(curTime)} / ${formatTimecode(layout.total)}` });
  const zoomInput = h('input', {
    type: 'range',
    class: 'vs-tl-zoom',
    min: 0.4,
    max: 6,
    step: 0.1,
    value: zoom,
    'aria-label': msg('缩放时间轴'),
    oninput: () => {
      zoom = Number(zoomInput.value);
      prefs.zoom = zoom;
      syncScrollRange();
      paint();
    }
  });
  const scrollInput = h('input', {
    type: 'range',
    class: 'vs-tl-scroll',
    min: 0,
    max: 0,
    step: 0.05,
    value: 0,
    'aria-label': msg('滚动时间轴'),
    oninput: () => {
      scrollSec = Number(scrollInput.value);
      prefs.scroll = scrollSec;
      paint();
    }
  });

  const snapBtn = h('button', {
    type: 'button',
    class: 'vs-icon-btn' + (snap ? ' is-active' : ''),
    title: msg('片段边缘吸附'),
    'aria-label': msg('片段边缘吸附'),
    onclick: () => {
      snap = !snap;
      prefs.snap = snap;
      snapBtn.classList.toggle('is-active', snap);
      snapBtn.setAttribute('aria-pressed', String(snap));
    }
  }, studioIcon('snap'));
  snapBtn.setAttribute('aria-pressed', String(snap));

  const hasClips = layout.rows.length > 0;
  const curRow = layout.rows[activeIndex] ?? null;
  const curLocked = Boolean(lockedV || curRow?.clip?.locked);
  const canSplit = Boolean(curRow && !curLocked && curRow.asset?.kind === 'video' && curTime > curRow.from + 0.05 && curTime < curRow.to - 0.05);
  const canTrimLeft = Boolean(curRow && !curLocked && computeFastTrim(curRow, curTime, 'left'));
  const canTrimRight = Boolean(curRow && !curLocked && computeFastTrim(curRow, curTime, 'right'));
  const canSlip = Boolean(curRow && !curLocked && curRow.asset?.kind === 'video' && (curRow.asset.duration - (curRow.clip.end - curRow.clip.start)) > 0.05);

  const setTool = next => {
    tool = next === 'razor' ? 'razor' : 'select';
    prefs.tool = tool;
    if (tool !== 'razor') hoverBlade = null;
    razorBtn.classList.toggle('is-active', tool === 'razor');
    razorBtn.setAttribute('aria-pressed', String(tool === 'razor'));
    canvas.dataset.cursor = tool === 'razor' ? 'crosshair' : '';
    paint();
  };

  const razorBtn = h('button', {
    type: 'button',
    class: 'vs-icon-btn' + (tool === 'razor' ? ' is-active' : ''),
    disabled: running || !hasClips || lockedV,
    title: msg('剃刀工具：点击视频片段任意帧直接切开 (B 切换 / V 退出)'),
    'aria-pressed': String(tool === 'razor'),
    onclick: () => setTool(tool === 'razor' ? 'select' : 'razor')
  }, studioIcon('razor'), h('span', { text: msg('剃刀') }));

  const splitBtn = h('button', {
    type: 'button',
    class: 'vs-icon-btn',
    disabled: running || !canSplit,
    title: msg('在播放头处分割当前视频片段 (S / ⌘B)'),
    onclick: () => onSplit?.(curTime)
  }, icon('scissors'), h('span', { text: msg('分割') }));

  const triggerFastTrim = side => {
    const row = layout.rows.find(r => curTime > r.from + 0.05 && curTime < r.to - 0.05) ?? layout.rows[activeIndex];
    if (!row || running || lockedV || row.clip?.locked) return false;
    const planTrim = computeFastTrim(row, curTime, side);
    if (!planTrim) return false;
    if (onFastTrim) onFastTrim(planTrim, side);
    else onTrim?.(planTrim.index, planTrim.patch);
    return true;
  };

  const trimLeftBtn = h('button', {
    type: 'button',
    class: 'vs-icon-btn',
    disabled: running || !canTrimLeft,
    title: msg('裁掉播放头左侧并自动前移 (Q)'),
    onclick: () => triggerFastTrim('left')
  }, studioIcon('trimLeft'), h('span', { text: msg('裁左') }));

  const trimRightBtn = h('button', {
    type: 'button',
    class: 'vs-icon-btn',
    disabled: running || !canTrimRight,
    title: msg('裁掉播放头右侧并自动前移 (W)'),
    onclick: () => triggerFastTrim('right')
  }, studioIcon('trimRight'), h('span', { text: msg('裁右') }));

  const slipBtn = h('button', { type: 'button', class: 'vs-icon-btn', disabled: running || !canSlip, title: msg('滑窗重选：不改时长，在原片内平移取景区间'), onclick: () => onSlip?.(activeIndex) }, h('span', { text: msg('滑窗') }));
  const retimeBtn = h('button', { type: 'button', class: 'vs-icon-btn', disabled: running || !hasClips || lockedV, title: msg('全片等比变速'), onclick: () => onRetime?.() }, h('span', { text: msg('变速') }));
  const moveLeftBtn = h('button', { type: 'button', class: 'vs-icon-btn', disabled: running || !hasClips || curLocked || activeIndex <= 0, title: msg('前移片段'), onclick: () => onMove?.(activeIndex, activeIndex - 1) }, icon('back'));
  const moveRightBtn = h('button', { type: 'button', class: 'vs-icon-btn', disabled: running || !hasClips || curLocked || activeIndex >= layout.rows.length - 1, title: msg('后移片段'), onclick: () => onMove?.(activeIndex, activeIndex + 1) }, studioIcon('forward'));
  const copyBtn = h('button', { type: 'button', class: 'vs-icon-btn', disabled: running || !hasClips || lockedV, title: msg('复制选中片段'), onclick: () => onDuplicate?.(activeIndex) }, studioIcon('copy'));
  const copyAttrsBtn = h('button', { type: 'button', class: 'vs-icon-btn', disabled: running || !hasClips, title: msg('复制片段属性 (⌘⇧C)'), onclick: () => onCopyAttrs?.(activeIndex) }, h('span', { text: msg('复属性') }));
  const pasteAttrsBtn = h('button', { type: 'button', class: 'vs-icon-btn', disabled: running || !hasClips || curLocked || !hasCopiedAttrs, title: msg('粘贴片段属性 (⌘⇧V)'), onclick: () => onPasteAttrs?.(activeIndex) }, h('span', { text: msg('贴属性') }));
  const removeBtn = h('button', { type: 'button', class: 'vs-icon-btn is-danger', disabled: running || !hasClips || curLocked, title: msg('移出选中片段'), onclick: () => onRemove?.(activeIndex) }, studioIcon('remove'));

  const toolbar = h('div', { class: 'vs-tl-toolbar' },
    h('div', { class: 'vs-tl-tools-left' },
      timecodeEl,
      razorBtn,
      splitBtn,
      trimLeftBtn,
      trimRightBtn,
      slipBtn,
      retimeBtn,
      moveLeftBtn,
      moveRightBtn,
      copyBtn,
      copyAttrsBtn,
      pasteAttrsBtn,
      removeBtn
    ),
    h('div', { class: 'vs-tl-tools-right' },
      snapBtn,
      h('button', { type: 'button', class: 'vs-icon-btn', title: msg('缩小'), text: '−', onclick: () => setZoom(zoom / 1.3) }),
      zoomInput,
      h('button', { type: 'button', class: 'vs-icon-btn', title: msg('放大'), text: '+', onclick: () => setZoom(zoom * 1.3) }),
      h('button', { type: 'button', class: 'vs-icon-btn', title: msg('适配全片'), text: msg('全片'), onclick: () => { scrollSec = 0; prefs.scroll = 0; setZoom(1); } })
    )
  );

  const lockBtn = h('button', {
    type: 'button',
    class: 'vs-track-ctrl' + (lockedV ? ' is-active' : ''),
    disabled: running,
    title: lockedV ? msg('解锁主画面轨（已持久化保护，Agent 不可改）') : msg('锁定主画面轨（持久化保护，防误拖与 Agent 改写）'),
    onclick: () => {
      if (onToggleTrackLock) onToggleTrackLock(!lockedV);
      else {
        prefs.lockedV = !prefs.lockedV;
        lockBtn.classList.toggle('is-active', prefs.lockedV);
        paint();
      }
    }
  }, icon('lock'));

  const headers = h('div', { class: 'vs-tl-headers' },
    h('div', { class: 'vs-tl-ruler-pad', text: msg('轨道') }),
    h('div', { class: 'vs-tl-head vs-tl-head-v' },
      h('span', { class: 'vs-tl-head-label' }, icon('final'), h('span', { text: msg('V1 画面') })),
      lockBtn
    ),
    h('div', { class: 'vs-tl-head vs-tl-head-a' },
      h('span', { class: 'vs-tl-head-label' }, icon('music'), h('span', { text: musicAsset ? msg('A1 配乐') : msg('A1 音频') })),
      h('span', { class: 'vs-tl-head-meta', text: musicAsset ? `${Math.round((plan.volume ?? 0.18) * 100)}%` : msg('空') })
    ),
    narration ? h('button', { type: 'button', class: 'vs-tl-head vs-tl-head-t vs-narration-head',
      title: msg('管理旁白'), onclick: onNarration },
      h('span', { class: 'vs-tl-head-label' }, studioIcon('mic'), h('span', { text: msg('A2 旁白') })),
      h('span', { class: 'vs-tl-head-meta', text: narration.enabled === false ? msg('已停用') : Math.round((narration.volume ?? 1) * 100) + '%' })
    ) : null,
    subAsset ? h('div', { class: 'vs-tl-head vs-tl-head-t' },
      h('span', { class: 'vs-tl-head-label' }, icon('captions'), h('span', { text: msg('T1 字幕') })),
      h('span', { class: 'vs-tl-head-meta', text: plan.subtitleMode === 'follow' ? msg('跟随') : msg('固定') })
    ) : null
  );

  const canvas = h('canvas', {
    class: 'vs-tl-canvas',
    tabIndex: 0,
    'aria-label': msg('多轨时间轴：点击标尺定位播放头，拖动片段重排，拖动左右手柄裁切入出点')
  });

  function setZoom(next) {
    zoom = clamp(next, 0.4, 6);
    prefs.zoom = zoom;
    zoomInput.value = String(Number(zoom.toFixed(2)));
    syncScrollRange();
    paint();
  }

  function metrics() {
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(1, Math.floor(rect.width || 640));
    const basePxPerSec = Math.max(0.01, (cssW - 36) / Math.max(total, 6));
    const pxPerSec = basePxPerSec * zoom;
    const contentW = Math.max(cssW, total * pxPerSec + 36);
    const maxScrollSec = Math.max(0, (contentW - cssW) / pxPerSec);
    return { cssW, pxPerSec, maxScrollSec };
  }

  function syncScrollRange() {
    const { maxScrollSec } = metrics();
    scrollSec = clamp(scrollSec, 0, maxScrollSec);
    prefs.scroll = scrollSec;
    scrollInput.max = String(Number(maxScrollSec.toFixed(2)));
    scrollInput.value = String(Number(scrollSec.toFixed(2)));
    scrollInput.hidden = maxScrollSec <= 0.05;
  }

  function ensureTimeVisible(t) {
    const { cssW, pxPerSec, maxScrollSec } = metrics();
    if (maxScrollSec <= 0.05) return;
    const visibleSpan = Math.max(0.1, (cssW - 24) / pxPerSec);
    const pad = Math.min(visibleSpan * 0.05, 0.5);
    if (t < scrollSec + pad || t > scrollSec + visibleSpan - pad) {
      scrollSec = clamp(t - visibleSpan * 0.25, 0, maxScrollSec);
      prefs.scroll = scrollSec;
      scrollInput.value = String(Number(scrollSec.toFixed(2)));
    }
  }

  const timeToX = (t, pxPerSec) => 12 + (t - scrollSec) * pxPerSec;
  const xToTime = (x, pxPerSec) => clamp(scrollSec + (x - 12) / pxPerSec, 0, Math.max(layout.total, 0));

  function updateSplitButton() {
    const row = layout.rows.find(r => curTime > r.from + 0.05 && curTime < r.to - 0.05) ?? layout.rows[activeIndex];
    const rowLocked = Boolean(lockedV || row?.clip?.locked);
    splitBtn.disabled = running || !row || rowLocked || row.asset?.kind !== 'video' || !(curTime > row.from + 0.05 && curTime < row.to - 0.05);
    trimLeftBtn.disabled = running || !row || rowLocked || !computeFastTrim(row, curTime, 'left');
    trimRightBtn.disabled = running || !row || rowLocked || !computeFastTrim(row, curTime, 'right');
  }

  function syncActiveControls() {
    const row = layout.rows[activeIndex];
    const rowLocked = Boolean(lockedV || row?.clip?.locked);
    slipBtn.disabled = running || !row || rowLocked || row.asset?.kind !== 'video' || !((row.asset.duration - (row.clip.end - row.clip.start)) > 0.05);
    moveLeftBtn.disabled = running || !hasClips || rowLocked || activeIndex <= 0;
    moveRightBtn.disabled = running || !hasClips || rowLocked || activeIndex >= layout.rows.length - 1;
    copyBtn.disabled = running || !hasClips || lockedV;
    copyAttrsBtn.disabled = running || !hasClips;
    pasteAttrsBtn.disabled = running || !hasClips || rowLocked || !hasCopiedAttrs;
    removeBtn.disabled = running || !hasClips || rowLocked;
    updateSplitButton();
  }

  function paint() {
    const { cssW, pxPerSec } = metrics();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.floor(cssW * dpr);
    const targetH = Math.floor(CANVAS_H * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const { dark, bg, rulerBg, trackBg, lineCol, textCol, mutedCol, activeCol } = timelineColors();

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, cssW, CANVAS_H);

    // Ruler
    ctx.fillStyle = rulerBg;
    ctx.fillRect(0, 0, cssW, RULER_H);
    ctx.strokeStyle = lineCol;
    ctx.beginPath();
    ctx.moveTo(0, RULER_H + 0.5);
    ctx.lineTo(cssW, RULER_H + 0.5);
    ctx.stroke();

    const rawStep = 80 / pxPerSec;
    const steps = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];
    const major = steps.find(s => s >= rawStep) || Math.ceil(rawStep / 60) * 60;
    const minor = major / 5;
    const startTick = Math.floor(scrollSec / minor) * minor;
    const endTick = scrollSec + cssW / pxPerSec + major;
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'top';
    for (let t = Math.max(0, startTick); t <= endTick; t = round3(t + minor)) {
      const x = timeToX(t, pxPerSec);
      if (x < -20 || x > cssW + 20) continue;
      const isMajor = Math.abs(t / major - Math.round(t / major)) < 0.01;
      ctx.strokeStyle = isMajor ? mutedCol : lineCol;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, isMajor ? 14 : 20);
      ctx.lineTo(x + 0.5, RULER_H);
      ctx.stroke();
      if (isMajor) {
        ctx.fillStyle = mutedCol;
        ctx.fillText(formatClock(t), x + 3, 4);
      }
    }

    // Track lane backgrounds
    ctx.fillStyle = trackBg;
    roundRect(ctx, 6, V_Y, cssW - 12, V_H, 7); ctx.fill();
    roundRect(ctx, 6, A_Y, cssW - 12, A_H, 7); ctx.fill();
    if (narration) { roundRect(ctx, 6, N_Y, cssW - 12, N_H, 6); ctx.fill(); }
    if (subAsset) { roundRect(ctx, 6, T_Y, cssW - 12, T_H, 6); ctx.fill(); }

    // V1 Clips
    if (!layout.rows.length) {
      ctx.fillStyle = mutedCol;
      ctx.font = '12px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(msg('拖入素材开始剪辑'), 20, V_Y + V_H / 2);
    } else {
      for (const row of layout.rows) {
        let from = row.from, to = row.to;
        if (drag && drag.index === row.index && drag.kind === 'trim-left') from = drag.previewFrom;
        if (drag && drag.index === row.index && drag.kind === 'trim-right') to = drag.previewTo;
        const x = timeToX(from, pxPerSec);
        const w = Math.max(18, (to - from) * pxPerSec - 2);
        if (x + w < 0 || x > cssW) continue;
        const isSel = !dimSelection && row.index === activeIndex;
        const isMotion = Boolean(row.asset?.webMotion);

        const isDraggingSelf = drag?.kind === 'move' && drag.index === row.index;
        ctx.save();
        if (isDraggingSelf) ctx.globalAlpha = 0.42;
        roundRect(ctx, x, V_Y + 2, w, V_H - 4, 6);
        ctx.clip();

        // Background fill
        ctx.fillStyle = isMotion ? (dark ? '#304254' : '#d7e2ef') : (dark ? '#383d47' : '#dae0e8');
        ctx.fillRect(x, V_Y + 2, w, V_H - 4);

        // Filmstrip / multi-frame time-mapped tiling
        const speed = row.clip.speed || 1;
        const srcStart = clamp(row.clip.start + (from - row.from) * speed, 0, row.clip.end);
        const srcEnd = clamp(row.clip.end + (to - row.to) * speed, srcStart, row.asset?.kind === 'image' ? row.clip.end : (row.asset?.duration ?? row.clip.end));
        const strip = loadFilmstrip(row.asset, url(row.clip.id), paint);
        const hasThumb = drawFilmstripTiles(ctx, strip, {
          x, y: V_Y + 2, w, h: V_H - 4,
          srcStart, srcEnd, assetDuration: row.asset?.duration || Math.max(srcEnd, 1)
        });
        if (hasThumb) {
          const grad = ctx.createLinearGradient(0, V_Y + 2, 0, V_Y + V_H - 2);
          grad.addColorStop(0, 'rgba(9,13,20,0.58)');
          grad.addColorStop(0.55, 'rgba(9,13,20,0.12)');
          grad.addColorStop(1, 'rgba(9,13,20,0.72)');
          ctx.fillStyle = grad;
          ctx.fillRect(x, V_Y + 2, w, V_H - 4);
        }

        // Labels
        const aiChange = agentDiffMap.get(row.index) ?? null;
        if (aiChange) {
          ctx.fillStyle = dark ? '#22d3ee' : '#0891b2';
          ctx.fillRect(x, V_Y + 2, w, 3);
        }
        ctx.fillStyle = hasThumb ? '#f8fafc' : textCol;
        ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        ctx.textBaseline = 'top';
        const title = `${row.index + 1}. ${row.asset?.name || msg('片段')}`;
        const aiBadgeW = aiChange && w > 54 ? 34 : 0;
        ctx.fillText(title, x + 8, V_Y + 6, Math.max(10, w - 16 - aiBadgeW));

        if (aiBadgeW) {
          const bx = x + w - aiBadgeW - 4;
          const by = V_Y + 6;
          ctx.fillStyle = dark ? 'rgba(8, 145, 178, 0.92)' : 'rgba(14, 116, 144, 0.92)';
          roundRect(ctx, bx, by, aiBadgeW, 14, 4);
          ctx.fill();
          ctx.fillStyle = '#f0fdfa';
          ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.textBaseline = 'middle';
          ctx.fillText(aiChange.kind === 'added' ? '+AI' : '✦AI', bx + 5, by + 7.5);
        }

        ctx.fillStyle = hasThumb ? 'rgba(241,245,249,0.85)' : mutedCol;
        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textBaseline = 'bottom';
        const bgAsset = row.clip.fx?.key?.background ? assets.find(a => a.id === row.clip.fx.key.background) : null;
        const tags = [
          `${(to - from).toFixed(1)}s`,
          row.clip.speed !== 1 ? `${row.clip.speed}x` : '',
          row.clip.locked ? msg('已锁') : '',
          isMotion ? 'HTML' : '',
          bgAsset ? `fx · ${bgAsset.name}` : (row.clip.fx ? 'fx' : ''),
          row.clip.picture ? 'PIP' : ''
        ].filter(Boolean).join(' · ');
        ctx.fillText(tags, x + 8, V_Y + V_H - 5, Math.max(10, w - 16));
        ctx.restore();

        // Clip border (amber dashed if locked, cyan accent if changed by Agent)
        const isLockedClip = Boolean(lockedV || row.clip.locked);
        ctx.save();
        ctx.strokeStyle = isSel
          ? activeCol
          : (row.clip.locked ? '#f59e0b' : (aiChange ? (dark ? '#22d3ee' : '#0891b2') : (dark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.18)')));
        ctx.lineWidth = isSel ? 2 : ((row.clip.locked || aiChange) ? 1.5 : 1);
        if (row.clip.locked && !isSel) ctx.setLineDash([4, 3]);
        roundRect(ctx, x + 0.5, V_Y + 2.5, w - 1, V_H - 5, 6);
        ctx.stroke();
        ctx.restore();

        // Trim handles on selected unlocked clip
        if (isSel && !isLockedClip && !running) {
          ctx.fillStyle = activeCol;
          if (row.asset?.kind === 'video') {
            roundRect(ctx, x, V_Y + 2, 6, V_H - 4, 3); ctx.fill();
          }
          roundRect(ctx, x + w - 6, V_Y + 2, 6, V_H - 4, 3); ctx.fill();
        }
      }

      // Drop indicator and ghost pill while reordering
      if (drag?.kind === 'move' && Number.isInteger(drag.targetSlot)) {
        if (drag.targetSlot !== drag.index && drag.targetSlot !== drag.index + 1) {
          const dropTime = drag.targetSlot < layout.rows.length ? layout.rows[drag.targetSlot].from : layout.total;
          const dropX = clamp(timeToX(dropTime, pxPerSec), 4, cssW - 4);
          ctx.save();
          ctx.fillStyle = activeCol;
          ctx.fillRect(dropX - 1.5, V_Y - 3, 3, V_H + 6);
          ctx.beginPath();
          ctx.moveTo(dropX - 6, V_Y - 5);
          ctx.lineTo(dropX + 6, V_Y - 5);
          ctx.lineTo(dropX, V_Y + 2);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
        const draggedRow = layout.rows[drag.index];
        if (draggedRow && Number.isFinite(drag.curX)) {
          const label = `${draggedRow.index + 1}. ${draggedRow.asset?.name || msg('片段')}`;
          ctx.save();
          ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
          const pillW = Math.min(180, Math.max(64, ctx.measureText(label).width + 18));
          const pillX = clamp(drag.curX - pillW / 2, 6, Math.max(6, cssW - pillW - 6));
          const pillY = V_Y + 12;
          ctx.fillStyle = dark ? 'rgba(15,23,42,0.9)' : 'rgba(255,255,255,0.95)';
          ctx.strokeStyle = activeCol;
          ctx.lineWidth = 1.5;
          roundRect(ctx, pillX, pillY, pillW, 24, 6);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = textCol;
          ctx.textBaseline = 'middle';
          ctx.fillText(label, pillX + 9, pillY + 12, pillW - 18);
          ctx.restore();
        }
      }
    }

    // A1 Music Track with real WebAudio waveform
    if (musicAsset && layout.total > 0) {
      const ax = timeToX(0, pxPerSec);
      const aw = Math.max(24, layout.total * pxPerSec);
      ctx.save();
      roundRect(ctx, ax, A_Y + 2, aw, A_H - 4, 6);
      ctx.clip();
      ctx.fillStyle = dark ? '#49466c' : '#59558c';
      ctx.fillRect(ax, A_Y + 2, aw, A_H - 4);
      const peaks = loadWaveform(musicAsset, url(musicAsset.id), paint);
      const barCount = Math.max(20, Math.min(360, Math.floor(aw / 3)));
      ctx.fillStyle = dark ? 'rgba(199,210,254,0.78)' : 'rgba(224,231,255,0.88)';
      for (let i = 0; i < barCount; i++) {
        const bx = ax + (i / barCount) * aw;
        if (bx < 0 || bx > cssW) continue;
        const p = peaks ? peaks[Math.floor((i / barCount) * peaks.length)] : (0.25 + 0.45 * Math.abs(Math.sin(i * 0.42)));
        const bh = Math.max(3, p * (A_H - 12));
        ctx.fillRect(bx, A_Y + A_H - 4 - bh, Math.max(1.5, (aw / barCount) * 0.65), bh);
      }
      ctx.fillStyle = '#eef2ff';
      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillText(`♪ ${musicAsset.name}`, ax + 8, A_Y + 5, Math.max(20, aw - 16));
      ctx.restore();
    } else {
      ctx.fillStyle = mutedCol;
      ctx.font = '11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(msg('暂无背景音乐（可在右侧「成片设置」选择或拖入音频）'), 20, A_Y + A_H / 2);
    }

    // A2 follows absolute output times, independently of clips and T1.
    if (narration && layout.total > 0) {
      ctx.save();
      ctx.font = '11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      ctx.textBaseline = 'middle';
      for (const cue of narration.cues ?? []) {
        const x = timeToX(cue.start, pxPerSec);
        const end = timeToX(Math.min(layout.total, cue.end), pxPerSec);
        if (end <= 0 || x >= cssW || end <= x) continue;
        const width = Math.max(1, end - x - 1);
        ctx.fillStyle = narration.enabled === false || narration.volume === 0 ? mutedCol : (dark ? '#824e31' : '#97481e');
        roundRect(ctx, x, N_Y + 2, width, N_H - 4, 5);
        ctx.fill();
        if (width > 22) {
          ctx.fillStyle = '#fff5eb';
          ctx.fillText(cue.text, x + 6, N_Y + N_H / 2, width - 12);
        }
      }
      ctx.restore();
    }

    // T1 Subtitle Track
    if (subAsset && layout.total > 0) {
      const tx = timeToX(0, pxPerSec);
      const tw = Math.max(24, layout.total * pxPerSec);
      ctx.fillStyle = dark ? '#254f4c' : '#316c63';
      roundRect(ctx, tx, T_Y + 2, tw, T_H - 4, 5);
      ctx.fill();
      ctx.fillStyle = '#ccfbf1';
      ctx.font = '10px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(msg`字幕 · ${subAsset.name} (${subAsset.count ?? 0} 条)`, tx + 8, T_Y + T_H / 2, Math.max(20, tw - 16));
    }

    // Open point-and-say note markers on the ruler
    for (const note of state.notes ?? []) {
      if (note.resolved) continue;
      const nx = timeToX(note.time, pxPerSec);
      if (nx < 0 || nx > cssW) continue;
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(nx, RULER_H - 5, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Razor hover guide line
    if (tool === 'razor' && hoverBlade && !drag) {
      const bx = clamp(hoverBlade.x, 6, cssW - 6);
      ctx.save();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(bx + 0.5, V_Y);
      ctx.lineTo(bx + 0.5, V_Y + V_H);
      ctx.stroke();
      ctx.restore();
    }

    // Library asset drag-and-drop preview indicator
    if (assetDrop && assetDrop.asset) {
      ctx.save();
      if (assetDrop.lane === 'audio') {
        ctx.strokeStyle = activeCol;
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 3]);
        roundRect(ctx, 7, A_Y + 1, cssW - 14, A_H - 2, 7);
        ctx.stroke();
        ctx.setLineDash([]);
        const tip = msg`松开设为背景音乐 · ${assetDrop.asset.name}`;
        ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        const pillW = Math.min(cssW - 24, Math.max(120, ctx.measureText(tip).width + 18));
        ctx.fillStyle = dark ? 'rgba(15,23,42,0.92)' : 'rgba(255,255,255,0.96)';
        roundRect(ctx, 14, A_Y + 7, pillW, 24, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = textCol;
        ctx.textBaseline = 'middle';
        ctx.fillText(tip, 23, A_Y + 19, pillW - 18);
      } else if (assetDrop.lane === 'subtitle') {
        const sy = subAsset ? T_Y : A_Y;
        const sh = subAsset ? T_H : A_H;
        ctx.strokeStyle = activeCol;
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 3]);
        roundRect(ctx, 7, sy + 1, cssW - 14, sh - 2, 6);
        ctx.stroke();
      } else {
        const slot = clamp(assetDrop.slot ?? layout.rows.length, 0, layout.rows.length);
        const dropTime = slot < layout.rows.length ? layout.rows[slot].from : layout.total;
        const dropX = clamp(timeToX(dropTime, pxPerSec), 8, cssW - 8);
        ctx.fillStyle = activeCol;
        ctx.fillRect(dropX - 1.5, V_Y - 3, 3, V_H + 6);
        ctx.beginPath();
        ctx.moveTo(dropX - 6, V_Y - 5);
        ctx.lineTo(dropX + 6, V_Y - 5);
        ctx.lineTo(dropX, V_Y + 2);
        ctx.closePath();
        ctx.fill();
        const tip = `+ ${assetDrop.asset.name || msg('插入素材')}`;
        ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        const pillW = Math.min(200, Math.max(76, ctx.measureText(tip).width + 18));
        const pillX = clamp(dropX - pillW / 2, 6, Math.max(6, cssW - pillW - 6));
        ctx.fillStyle = dark ? 'rgba(15,23,42,0.92)' : 'rgba(255,255,255,0.96)';
        ctx.strokeStyle = activeCol;
        ctx.lineWidth = 1.5;
        roundRect(ctx, pillX, V_Y + 13, pillW, 24, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = textCol;
        ctx.textBaseline = 'middle';
        ctx.fillText(tip, pillX + 9, V_Y + 25, pillW - 18);
      }
      ctx.restore();
    }

    // Playhead (OpenMotion green vertical line + triangle cap)
    const px = timeToX(curTime, pxPerSec);
    if (px >= 0 && px <= cssW) {
      ctx.fillStyle = activeCol;
      ctx.beginPath();
      ctx.moveTo(px - 6, 2);
      ctx.lineTo(px + 6, 2);
      ctx.lineTo(px, 12);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = activeCol;
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.moveTo(px + 0.5, 11);
      ctx.lineTo(px + 0.5, CANVAS_H);
      ctx.stroke();
    }
  }

  function hitTest(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const { pxPerSec } = metrics();
    const t = xToTime(x, pxPerSec);
    if (y <= RULER_H) return { zone: 'ruler', x, y, t };
    if (y >= V_Y && y <= V_Y + V_H) {
      for (const row of layout.rows) {
        const rx = timeToX(row.from, pxPerSec);
        const rw = Math.max(18, row.duration * pxPerSec - 2);
        if (x >= rx && x <= rx + rw) {
          const edge = 9;
          if (tool !== 'razor' && !lockedV && !row.clip.locked && !running && !dimSelection && row.index === activeIndex) {
            if (row.asset?.kind === 'video' && x - rx <= edge) return { zone: 'trim-left', row, x, y, t };
            if (rx + rw - x <= edge) return { zone: 'trim-right', row, x, y, t };
          }
          return { zone: 'clip', row, x, y, t };
        }
      }
      return { zone: 'empty-v', x, y, t };
    }
    if (y >= A_Y && y <= A_Y + A_H) return { zone: 'music-lane', x, y, t };
    if (narration && layout.total > 0 && y >= N_Y && y <= N_Y + N_H) {
      for (const [index, cue] of (narration.cues ?? []).entries()) {
        const rx = timeToX(cue.start, pxPerSec);
        const end = timeToX(Math.min(layout.total, cue.end), pxPerSec);
        if (end <= rx) continue;
        const rw = Math.max(1, end - rx - 1);
        if (x >= rx && x <= rx + rw) return { zone: 'narration-cue', index, cue, x, y, t };
      }
    }
    if (subAsset && layout.total > 0 && y >= T_Y && y <= T_Y + T_H) return { zone: 'subtitle-lane', x, y, t };
    return { zone: 'empty', x, y, t };
  }

  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    const hit = hitTest(e.clientX, e.clientY);
    if (hit.zone === 'music-lane' || hit.zone === 'subtitle-lane' || hit.zone === 'empty-v') {
      drag = { kind: 'scrub' };
      curTime = hit.t;
      timecodeEl.textContent = `${formatTimecode(curTime)} / ${formatTimecode(layout.total)}`;
      updateSplitButton();
      onSeek?.(curTime);
      onSelectTrack?.(hit.zone === 'music-lane' ? 'music' : hit.zone === 'subtitle-lane' ? 'subtitle' : 'empty', curTime);
      paint();
      return;
    }
    if (hit.zone === 'ruler' || hit.zone === 'empty' || hit.zone === 'narration-cue') {
      drag = { kind: 'scrub' };
      curTime = hit.t;
      timecodeEl.textContent = `${formatTimecode(curTime)} / ${formatTimecode(layout.total)}`;
      updateSplitButton();
      onSeek?.(curTime);
      paint();
      return;
    }
    if (hit.zone === 'trim-left' || hit.zone === 'trim-right') {
      drag = {
        kind: hit.zone,
        index: hit.row.index,
        row: hit.row,
        startX: hit.x,
        previewFrom: hit.row.from,
        previewTo: hit.row.to
      };
      return;
    }
    if (hit.zone === 'clip') {
      if (tool === 'razor' && !running && !lockedV && !hit.row.clip.locked && hit.row.asset?.kind === 'video') {
        if (hit.t > hit.row.from + 0.05 && hit.t < hit.row.to - 0.05) {
          hoverBlade = null;
          onSplit?.(hit.t);
          return;
        }
      }
      const needsSelect = hit.row.index !== activeIndex || dimSelection;
      if (!lockedV && !hit.row.clip.locked && !running) {
        activeIndex = hit.row.index;
        curTime = hit.t;
        timecodeEl.textContent = `${formatTimecode(curTime)} / ${formatTimecode(layout.total)}`;
        updateSplitButton();
        drag = {
          kind: 'maybe-move',
          index: hit.row.index,
          startX: hit.x,
          curX: hit.x,
          targetSlot: hit.row.index,
          selectOnUp: needsSelect,
          clickTime: hit.t
        };
        paint();
        return;
      }
      if (needsSelect) onSelectClip?.(hit.row.index, hit.t);
      else {
        curTime = hit.t;
        timecodeEl.textContent = `${formatTimecode(curTime)} / ${formatTimecode(layout.total)}`;
        updateSplitButton();
        onSeek?.(curTime);
      }
      paint();
    }
  });

  canvas.addEventListener('pointermove', e => {
    const { pxPerSec } = metrics();
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (!drag) {
      const hit = hitTest(e.clientX, e.clientY);
      if (tool === 'razor') {
        const validBlade = hit.zone === 'clip' && !lockedV && !hit.row.clip.locked && hit.row.asset?.kind === 'video'
          && hit.t > hit.row.from + 0.05 && hit.t < hit.row.to - 0.05;
        const nextBlade = validBlade ? { x: hit.x, t: hit.t, row: hit.row } : null;
        if (Boolean(hoverBlade) !== Boolean(nextBlade) || (hoverBlade && nextBlade && Math.abs(hoverBlade.x - nextBlade.x) >= 1)) {
          hoverBlade = nextBlade;
          paint();
        }
        canvas.dataset.cursor = validBlade ? 'crosshair' : 'not-allowed';
        return;
      }
      canvas.dataset.cursor = (hit.zone === 'trim-left' || hit.zone === 'trim-right') ? 'ew-resize'
        : hit.zone === 'clip' ? 'grab'
        : (hit.zone === 'ruler' || hit.zone === 'narration-cue' || hit.zone === 'music-lane' || hit.zone === 'subtitle-lane') ? 'pointer' : '';
      return;
    }
    if (drag.kind === 'scrub') {
      curTime = xToTime(x, pxPerSec);
      if (snap) {
        for (const r of layout.rows) {
          if (Math.abs(curTime - r.from) * pxPerSec < 8) { curTime = r.from; break; }
          if (Math.abs(curTime - r.to) * pxPerSec < 8) { curTime = r.to; break; }
        }
      }
      timecodeEl.textContent = `${formatTimecode(curTime)} / ${formatTimecode(layout.total)}`;
      updateSplitButton();
      onSeek?.(curTime);
      paint();
      return;
    }
    if (drag.kind === 'trim-left') {
      const dt = (x - drag.startX) / pxPerSec;
      const maxLeft = drag.row.to - 0.08;
      const minLeft = drag.row.from - drag.row.clip.start / drag.row.clip.speed;
      drag.previewFrom = clamp(round3(drag.row.from + dt), minLeft, maxLeft);
      paint();
      return;
    }
    if (drag.kind === 'trim-right') {
      const dt = (x - drag.startX) / pxPerSec;
      const minRight = drag.row.from + 0.08;
      const maxSourceEnd = drag.row.asset?.kind === 'image' ? 3600 : (drag.row.asset?.duration ?? drag.row.clip.end);
      const maxRight = drag.row.from + (maxSourceEnd - drag.row.clip.start) / drag.row.clip.speed;
      drag.previewTo = clamp(round3(drag.row.to + dt), minRight, maxRight);
      paint();
      return;
    }
    if (drag.kind === 'maybe-move' && Math.abs(x - drag.startX) > 6) {
      drag.kind = 'move';
      canvas.dataset.cursor = 'grabbing';
    }
    if (drag.kind === 'move') {
      drag.curX = x;
      const t = xToTime(x, pxPerSec);
      const hitIdx = layout.rows.findIndex(r => t <= (r.from + r.to) / 2);
      drag.targetSlot = hitIdx === -1 ? layout.rows.length : hitIdx;
      paint();
    }
  });

  const finishDrag = () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    canvas.dataset.cursor = '';
    if (d.kind === 'scrub') {
      onSeekEnd?.(curTime);
    } else if (d.kind === 'maybe-move') {
      if (d.selectOnUp) onSelectClip?.(d.index, d.clickTime);
      else {
        onSeek?.(d.clickTime);
        onSeekEnd?.(d.clickTime);
      }
    } else if (d.kind === 'trim-left') {
      const deltaTimeline = d.previewFrom - d.row.from;
      const nextStart = round3(clamp(d.row.clip.start + deltaTimeline * d.row.clip.speed, 0, d.row.clip.end - 0.05));
      if (Math.abs(nextStart - d.row.clip.start) >= 0.02) onTrim?.(d.index, { start: nextStart });
    } else if (d.kind === 'trim-right') {
      const deltaTimeline = d.previewTo - d.row.to;
      const maxEnd = d.row.asset?.kind === 'image' ? 3600 : (d.row.asset?.duration ?? d.row.clip.end);
      const nextEnd = round3(clamp(d.row.clip.end + deltaTimeline * d.row.clip.speed, d.row.clip.start + 0.05, maxEnd));
      if (Math.abs(nextEnd - d.row.clip.end) >= 0.02) onTrim?.(d.index, { end: nextEnd });
    } else if (d.kind === 'move') {
      if (d.targetSlot !== d.index && d.targetSlot !== d.index + 1) {
        const dest = d.targetSlot > d.index ? d.targetSlot - 1 : d.targetSlot;
        onMove?.(d.index, dest);
      } else if (d.selectOnUp) {
        onSelectClip?.(d.index, d.clickTime);
      }
    }
    paint();
  };
  canvas.addEventListener('pointerup', finishDrag);
  canvas.addEventListener('pointercancel', finishDrag);
  canvas.addEventListener('dblclick', e => {
    if (running) return;
    const hit = hitTest(e.clientX, e.clientY);
    if (hit.zone === 'narration-cue') onEditNarrationCue?.(hit.index, hit.cue);
  });

  canvas.addEventListener('wheel', e => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setZoom(zoom * (e.deltaY > 0 ? 0.88 : 1.14));
    } else if (Math.abs(e.deltaX) > 0 || e.shiftKey) {
      const { maxScrollSec, pxPerSec } = metrics();
      if (maxScrollSec > 0) {
        e.preventDefault();
        scrollSec = clamp(scrollSec + (e.deltaX || e.deltaY) / pxPerSec, 0, maxScrollSec);
        prefs.scroll = scrollSec;
        scrollInput.value = String(Number(scrollSec.toFixed(2)));
        paint();
      }
    }
  }, { passive: false });

  canvas.addEventListener('pointerleave', () => {
    if (hoverBlade) {
      hoverBlade = null;
      paint();
    }
  });

  canvas.addEventListener('keydown', e => {
    const k = e.key.toLowerCase();
    if ((k === 's' && !e.metaKey && !e.ctrlKey) || ((e.metaKey || e.ctrlKey) && k === 'b')) {
      if (!splitBtn.disabled) { e.preventDefault(); onSplit?.(curTime); }
    } else if (k === 'q' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (!trimLeftBtn.disabled) { e.preventDefault(); triggerFastTrim('left'); }
    } else if (k === 'w' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (!trimRightBtn.disabled) { e.preventDefault(); triggerFastTrim('right'); }
    } else if (k === 'b' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (!razorBtn.disabled) { e.preventDefault(); setTool(tool === 'razor' ? 'select' : 'razor'); }
    } else if ((k === 'v' && !e.metaKey && !e.ctrlKey && !e.altKey) || (e.key === 'Escape' && tool === 'razor')) {
      if (tool === 'razor') { e.preventDefault(); setTool('select'); }
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (hasClips && !running) { e.preventDefault(); onRemove?.(activeIndex); }
    }
  });

  const trackWrap = h('div', { class: 'vs-tl-stage' }, canvas, scrollInput);
  const body = h('div', { class: 'vs-tl-body' }, headers, trackWrap);
  const el = h('section', { class: 'vs-timeline' }, toolbar, body);

  const computeAssetDrop = (e, dragged) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const { pxPerSec } = metrics();
    const t = xToTime(x, pxPerSec);
    const lane = dragged.kind === 'audio' ? 'audio' : dragged.kind === 'subtitle' ? 'subtitle' : 'video';
    let slot = layout.rows.length;
    if (lane === 'video' && layout.rows.length) {
      const hitIdx = layout.rows.findIndex(r => t <= (r.from + r.to) / 2);
      slot = hitIdx === -1 ? layout.rows.length : hitIdx;
    }
    return { asset: dragged, lane, slot, time: t };
  };

  el.addEventListener('dragover', e => {
    e.preventDefault();
    el.classList.add('is-drop');
    if (running) return;
    const dragged = getDraggedAsset?.();
    if (dragged) {
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      const next = computeAssetDrop(e, dragged);
      const changed = !assetDrop || assetDrop.slot !== next.slot || assetDrop.lane !== next.lane || assetDrop.asset?.id !== next.asset?.id;
      assetDrop = next;
      if (changed) paint();
    }
  });
  el.addEventListener('dragleave', e => {
    if (e.relatedTarget && el.contains(e.relatedTarget)) return;
    el.classList.remove('is-drop');
    if (assetDrop) { assetDrop = null; paint(); }
  });
  el.addEventListener('drop', e => {
    e.preventDefault();
    el.classList.remove('is-drop');
    const prevDrop = assetDrop;
    assetDrop = null;
    if (prevDrop) paint();
    if (running) return;
    let dragged = getDraggedAsset?.() ?? null;
    if (!dragged) {
      const raw = e.dataTransfer?.getData('application/x-ob-asset');
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          dragged = assets.find(a => a.id === parsed?.id) ?? parsed;
        } catch {}
      }
    }
    if (dragged && onDropAsset) {
      e.stopPropagation();
      const target = prevDrop ?? computeAssetDrop(e, dragged);
      onDropAsset(dragged, target);
      return;
    }
    if (e.dataTransfer?.files?.length) {
      e.stopPropagation();
      onDropFiles?.(e.dataTransfer.files);
    }
  });

  canvas.addEventListener('studio-theme', paint);
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { syncScrollRange(); paint(); }) : null;
  ro?.observe(trackWrap);

  queueMicrotask(() => { syncScrollRange(); ensureTimeVisible(curTime); paint(); });

  return {
    el,
    layout,
    getActive() { return activeIndex; },
    getTool() { return tool; },
    setTool,
    triggerFastTrim,
    canSplit: () => !splitBtn.disabled,
    splitAtPlayhead: () => { if (!splitBtn.disabled) { onSplit?.(curTime); return true; } return false; },
    setActive(idx) {
      const next = hasClips ? clamp(Number(idx) || 0, 0, layout.rows.length - 1) : 0;
      if (next === activeIndex) return;
      activeIndex = next;
      syncActiveControls();
      paint();
    },
    setPlayhead(t, { follow = false } = {}) {
      curTime = clamp(Number(t) || 0, 0, Math.max(layout.total, 0));
      timecodeEl.textContent = `${formatTimecode(curTime)} / ${formatTimecode(layout.total)}`;
      updateSplitButton();
      if (follow) ensureTimeVisible(curTime);
      paint();
    },
    destroy() { ro?.disconnect(); }
  };
}
