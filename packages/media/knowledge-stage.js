// Split-screen knowledge exhibition stage Web Motion template (`knowledge_stage`).
// Renders a full-bleed upper visual stage (default 53.5% height) over a transparent lower region
// so a downward-shifted talking-head portrait remains unobstructed below.
// Supports presenter comparisons, notes and classic layouts: `loupe` (magnifier callout), `compare` (side-by-side VS),
// and `checklist` (timed numbered pins + synchronized right-side knowledge cards).

const safeJson = obj => JSON.stringify(obj ?? null).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');

export function normalizeStageSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  if (raw.heightRatio != null) {
    const hr = Number(raw.heightRatio);
    if (Number.isFinite(hr)) out.heightRatio = Math.max(0.25, Math.min(0.75, Math.round(hr * 1000) / 1000));
  }
  if (typeof raw.layout === 'string' && ['loupe', 'compare', 'checklist', 'host_compare', 'host_note'].includes(raw.layout.trim())) {
    out.layout = raw.layout.trim();
  }
  if (typeof raw.cropShape === 'string' && ['circle', 'rect'].includes(raw.cropShape.trim())) {
    out.cropShape = raw.cropShape.trim();
  }
  const cleanCrop = c => {
    if (Array.isArray(c) && c.length === 4 && c.every(n => Number.isFinite(Number(n)))) {
      return { x: Number(c[0]), y: Number(c[1]), w: Number(c[2]), h: Number(c[3]) };
    }
    if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
    const res = {};
    for (const k of ['x', 'y', 'w', 'h', 'nx', 'ny', 'nw', 'nh']) {
      if (c[k] != null && Number.isFinite(Number(c[k]))) res[k] = Number(c[k]);
    }
    return Object.keys(res).length ? res : null;
  };
  const pc = cleanCrop(raw.primaryCrop);
  if (pc) out.primaryCrop = pc;
  const sc = cleanCrop(raw.secondaryCrop);
  if (sc) out.secondaryCrop = sc;

  if (out.layout === 'host_compare' && raw.details != null) {
    if (!Array.isArray(raw.details) || raw.details.length > 12) throw new Error('请提供不超过 12 段特写');
    out.details = raw.details.map(d => {
      if (!Number.isFinite(d?.start) || !Number.isFinite(d.end) || d.start < 0 || d.end <= d.start ||
          d.end > 30 || !['left', 'right'].includes(d.side)) throw new Error('特写须指定有效 start、end 和 left/right');
      return { start: d.start, end: d.end, side: d.side, label: String(d.label ?? '').slice(0, 60), crop: cleanCrop(d.crop) };
    }).sort((a, b) => a.start - b.start);
    if (out.details.some((d, i, all) => i && all[i - 1].end > d.start)) throw new Error('特写时间不能重叠');
  }
  const cleanFocus = f => {
    if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
    const res = {};
    for (const k of ['x', 'y', 'r', 'nx', 'ny', 'nr', 'at']) {
      if (f[k] != null && Number.isFinite(Number(f[k]))) res[k] = Number(f[k]);
    }
    if (typeof f.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(f.color.trim())) res.color = f.color.trim();
    if (typeof f.dashed === 'boolean') res.dashed = f.dashed;
    return Object.keys(res).length ? res : null;
  };
  const focus = cleanFocus(raw.focus);
  if (focus) out.focus = focus;
  const leftFocus = cleanFocus(raw.leftFocus);
  if (leftFocus) out.leftFocus = leftFocus;
  const rightFocus = cleanFocus(raw.rightFocus);
  if (rightFocus) out.rightFocus = rightFocus;

  if (raw.guideFrom && typeof raw.guideFrom === 'object' && !Array.isArray(raw.guideFrom)) {
    const gx = Number(raw.guideFrom.nx), gy = Number(raw.guideFrom.ny);
    if (Number.isFinite(gx) && Number.isFinite(gy)) {
      out.guideFrom = { nx: Math.max(-1, Math.min(1, gx)), ny: Math.max(-1, Math.min(1, gy)) };
    }
  }
  for (const k of ['leftLabel', 'leftSub', 'rightLabel', 'rightSub', 'vsText']) {
    if (raw[k] !== undefined) out[k] = String(raw[k]).slice(0, 80);
  }
  if (Array.isArray(raw.items)) {
    out.items = raw.items.slice(0, 4).filter(it => it && typeof it === 'object').map((it, idx) => ({
      title: String(it.title ?? `要点 ${idx + 1}`).slice(0, 60),
      sub: String(it.sub ?? it.subtitle ?? '').slice(0, 80),
      at: Number.isFinite(Number(it.at)) ? Math.max(0, Number(it.at)) : idx * 1.2,
      ...(Number.isFinite(Number(it.nx)) && Number.isFinite(Number(it.ny))
        ? { nx: Math.max(-1, Math.min(1, Number(it.nx))), ny: Math.max(-1, Math.min(1, Number(it.ny))) }
        : {}),
      ...(typeof it.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(it.color.trim()) ? { color: it.color.trim() } : {})
    }));
  }
  return out;
}

export function knowledgeStageHtml(spec, format, theme) {
  const stage = normalizeStageSpec(spec.stage);
  const cfg = {
    title: String(spec.title ?? '知识拆解').slice(0, 120),
    subtitle: String(spec.subtitle ?? '').slice(0, 180),
    badge: String(spec.badge ?? '').slice(0, 60),
    themeName: String(spec.theme ?? 'amber_noir'),
    accent: theme?.cssAccent || '#facc15',
    bg1: theme?.bg1 || [30, 24, 18],
    bg2: theme?.bg2 || [18, 15, 13],
    text: theme?.text || '#fef3c7',
    muted: theme?.muted || '#cbd5e1',
    stage
  };

  return `<!doctype html>
<html>
<head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:100%;height:100%;background:transparent;overflow:hidden}
canvas{display:block;width:100%;height:100%}
</style></head>
<body>
<canvas id="c"></canvas>
<script>
const CFG = ${safeJson(cfg)};
const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const imgs = {};
let bgCanvas = null;

const loadPromise = Promise.all(Object.entries(window.__obAssets || {}).map(([k, url]) => new Promise(res => {
  const im = new Image();
  im.onload = () => { imgs[k] = im; res(); };
  im.onerror = () => res();
  im.src = url;
})));

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const easeOut = t => 1 - Math.pow(1 - clamp(t), 3);
const easeSpring = t => { t = clamp(t); return 1 - Math.pow(2, -10 * t) * Math.cos(t * Math.PI * 2.5); };
const mix = (a, b, t) => a + (b - a) * t;
const rgb = (a, alpha) => alpha == null ? 'rgb(' + a[0] + ',' + a[1] + ',' + a[2] + ')' : 'rgba(' + a[0] + ',' + a[1] + ',' + a[2] + ',' + alpha + ')';

function roundRect(c, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + rr, y);
  c.arcTo(x + w, y, x + w, y + h, rr);
  c.arcTo(x + w, y + h, x, y + h, rr);
  c.arcTo(x, y + h, x, y, rr);
  c.arcTo(x, y, x + w, y, rr);
  c.closePath();
}

function resolveCrop(im, crop) {
  if (!im) return { sx: 0, sy: 0, sw: 1, sh: 1 };
  const iw = im.naturalWidth || im.width || 1;
  const ih = im.naturalHeight || im.height || 1;
  if (!crop) return { sx: 0, sy: 0, sw: iw, sh: ih };
  if (crop.nx != null || crop.ny != null || crop.nw != null || crop.nh != null) {
    const sx = clamp(crop.nx ?? 0, 0, 0.99) * iw;
    const sy = clamp(crop.ny ?? 0, 0, 0.99) * ih;
    const sw = clamp(crop.nw ?? (1 - (crop.nx ?? 0)), 0.01, 1) * iw;
    const sh = clamp(crop.nh ?? (1 - (crop.ny ?? 0)), 0.01, 1) * ih;
    return { sx, sy, sw: Math.min(sw, iw - sx), sh: Math.min(sh, ih - sy) };
  }
  const sx = clamp(crop.x ?? 0, 0, iw - 1);
  const sy = clamp(crop.y ?? 0, 0, ih - 1);
  const sw = clamp(crop.w ?? (iw - sx), 1, iw - sx);
  const sh = clamp(crop.h ?? (ih - sy), 1, ih - sy);
  return { sx, sy, sw, sh };
}

function getStage(W, H, heightRatio) {
  const stageH = Math.round(H * heightRatio);
  if (bgCanvas && bgCanvas.width === W && bgCanvas.height === H) return { bg: bgCanvas, stageH };
  bgCanvas = document.createElement('canvas');
  bgCanvas.width = W;
  bgCanvas.height = H;
  const b = bgCanvas.getContext('2d');
  const isLight = CFG.themeName === 'clean_paper' || CFG.themeName === 'apple_light';
  const topColor = isLight ? rgb(CFG.bg1) : '#120f0d';
  const midColor = isLight ? rgb(CFG.bg2) : rgb(CFG.bg1);
  const botColor = isLight ? rgb(CFG.bg2) : rgb(CFG.bg2);

  const sh = b.createLinearGradient(0, stageH, 0, stageH + Math.round(H * 0.032));
  sh.addColorStop(0, 'rgba(0,0,0,0.60)');
  sh.addColorStop(1, 'rgba(0,0,0,0)');
  b.fillStyle = sh;
  b.fillRect(0, stageH, W, Math.round(H * 0.032));

  const g = b.createLinearGradient(0, 0, 0, stageH);
  g.addColorStop(0, topColor);
  g.addColorStop(0.55, midColor);
  g.addColorStop(1, botColor);
  b.fillStyle = g;
  b.fillRect(0, 0, W, stageH);

  const rg = b.createRadialGradient(W * 0.5, stageH * 0.54, W * 0.04, W * 0.5, stageH * 0.54, W * 0.62);
  rg.addColorStop(0, isLight ? 'rgba(37,99,235,0.08)' : 'rgba(245, 200, 76, 0.11)');
  rg.addColorStop(1, 'rgba(245, 200, 76, 0)');
  b.fillStyle = rg;
  b.fillRect(0, 0, W, stageH);

  const lg = b.createLinearGradient(0, 0, W, 0);
  lg.addColorStop(0, 'rgba(245,200,76,0.18)');
  lg.addColorStop(0.5, CFG.accent);
  lg.addColorStop(1, 'rgba(245,200,76,0.18)');
  b.fillStyle = lg;
  b.fillRect(0, stageH - 3, W, 3);
  return { bg: bgCanvas, stageH };
}

function drawSubject(im, cropSpec, cx, cy, R, shape, borderColor) {
  const c = resolveCrop(im, cropSpec);
  ctx.save();
  if (shape === 'rect') {
    const rw = R * 2, rh = R * 2;
    roundRect(ctx, cx - R - 3, cy - R - 3, rw + 6, rh + 6, 18);
    ctx.fillStyle = 'rgba(0,0,0,0.42)';
    ctx.fill();
    roundRect(ctx, cx - R, cy - R, rw, rh, 16);
    ctx.clip();
    if (im) {
      ctx.drawImage(im, c.sx, c.sy, c.sw, c.sh, cx - R, cy - R, rw, rh);
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(cx - R, cy - R, rw, rh);
    }
    ctx.restore();
    ctx.save();
    roundRect(ctx, cx - R, cy - R, rw, rh, 16);
    ctx.strokeStyle = borderColor || CFG.accent;
    ctx.lineWidth = Math.max(3, R * 0.022);
    ctx.stroke();
    ctx.restore();
  } else {
    ctx.beginPath();
    ctx.arc(cx, cy, R + 4, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    if (im) {
      ctx.drawImage(im, c.sx, c.sy, c.sw, c.sh, cx - R, cy - R, R * 2, R * 2);
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
    }
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.strokeStyle = borderColor || CFG.accent;
    ctx.lineWidth = Math.max(3, R * 0.022);
    ctx.stroke();
    ctx.restore();
  }
  return c;
}

function drawLoupe(im, srcCx, srcCy, srcR, dstCx, dstCy, dstR, borderColor) {
  if (!im || dstR <= 2) return;
  ctx.save();
  ctx.beginPath();
  ctx.arc(dstCx, dstCy, dstR + 4, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(dstCx, dstCy, dstR, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(im, srcCx - srcR, srcCy - srcR, srcR * 2, srcR * 2, dstCx - dstR, dstCy - dstR, dstR * 2, dstR * 2);
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.arc(dstCx, dstCy, dstR, 0, Math.PI * 2);
  ctx.strokeStyle = borderColor || '#ef4444';
  ctx.lineWidth = Math.max(4, dstR * 0.048);
  ctx.stroke();
  ctx.restore();
}

function drawTopPill(W, H, text, accentColor) {
  if (!text) return;
  const pillY = H * 0.055;
  ctx.save();
  ctx.font = '700 ' + Math.round(W * 0.035) + 'px "PingFang SC","Noto Sans SC",sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const tw = Math.min(W * 0.90, ctx.measureText(text).width + W * 0.08);
  const th = H * 0.040;
  roundRect(ctx, W / 2 - tw / 2, pillY, tw, th, th / 2);
  ctx.fillStyle = 'rgba(255,255,255,0.09)';
  ctx.fill();
  ctx.strokeStyle = accentColor || CFG.accent;
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.fillStyle = CFG.text;
  ctx.fillText(text, W / 2, pillY + th / 2 + 1, tw - 20);
  ctx.restore();
}

window.__obRender = async (t, meta) => {
  await loadPromise;
  const W = meta.width || 720, H = meta.height || 1280;
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  ctx.clearRect(0, 0, W, H);
  const lt = meta.localTime != null ? meta.localTime : t;
  const st = CFG.stage || {};
  // Top-only graphics leave the presenter and the lower subtitle band clear.
  if (st.layout === 'host_compare' || st.layout === 'host_note') {
    const detail = st.details?.find(d => lt >= d.start && lt < d.end);
    const h = Math.round(H * (st.heightRatio || .29));
    const label = (str, x, y, px, color, maxWidth) => {
      ctx.fillStyle = color; ctx.font = '700 ' + Math.round(px) + 'px "PingFang SC",sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(str, x, y, maxWidth);
    };
    ctx.save();
    if (st.layout === 'host_note') {
      const active = st.items?.filter(it => lt >= it.at).at(-1);
      roundRect(ctx, W*.05, h*.14, W*.9, h*.72, W*.035);
      ctx.fillStyle = 'rgba(25,21,18,.95)'; ctx.fill();
      ctx.strokeStyle = CFG.accent; ctx.lineWidth = 2; ctx.stroke();
      label(CFG.badge, W*.24, h*.5, Math.min(W*.11,h*.32), CFG.accent, W*.28);
      const x = CFG.badge ? W*.65 : W*.5, max = W*(CFG.badge ? .51 : .8);
      label(active?.title || CFG.title, x, h*.4, Math.min(W*.055,h*.2), '#fff7e8', max);
      label(active?.sub || CFG.subtitle, x, h*.63, Math.min(W*.04,h*.16), '#eed7ad', max);
    } else {
      const left = imgs.primary, right = imgs.secondary || imgs.img2 || left;
      const g = ctx.createLinearGradient(0,0,0,h);
      g.addColorStop(0,'rgba(22,19,17,.98)'); g.addColorStop(.75,'rgba(22,19,17,.86)'); g.addColorStop(1,'rgba(22,19,17,0)');
      ctx.fillStyle = detail ? '#171412' : g; ctx.fillRect(0,0,W,detail ? H : h);
      const radius = Math.min(W*.208,h*.365);
      const cy = h*.52;
      for (const [side, im, crop, x] of [['left',left,st.primaryCrop,W*.265],['right',right,st.secondaryCrop,W*.735]]) {
        const active = !detail || detail.side === side;
        ctx.globalAlpha = active ? 1 : .48;
        drawSubject(im,crop,x,cy,radius,st.cropShape || 'circle',active ? CFG.accent : '#978971');
      }
      ctx.globalAlpha = 1;
      if (detail) {
        const isLeft = detail.side === 'left', im = isLeft ? left : right;
        const c = resolveCrop(im, detail.crop || (isLeft ? st.primaryCrop : st.secondaryCrop));
        const scale = Math.min(W*.88/c.sw, H*.39/c.sh);
        const w = c.sw * scale, height = c.sh * scale;
        const mid = H*.54;
        roundRect(ctx,(W-w)/2,mid-height/2,w,height,W*.025); ctx.save(); ctx.clip();
        if (im) ctx.drawImage(im,c.sx,c.sy,c.sw,c.sh,(W-w)/2,mid-height/2,w,height);
        ctx.restore(); ctx.strokeStyle = CFG.accent; ctx.lineWidth = 2; ctx.stroke();
        label(detail.label || CFG.title,W*.5,H*.79,W*.045,'#fff5df',W*.9);
      }
    }
    ctx.restore();
    return;
  }
  const heightRatio = st.heightRatio || 0.535;
  const shape = st.cropShape || 'circle';
  const { bg, stageH } = getStage(W, H, heightRatio);
  ctx.drawImage(bg, 0, 0);

  const primaryIm = imgs.primary || Object.values(imgs)[0] || null;
  const secondaryIm = imgs.secondary || imgs.img2 || primaryIm;
  const layout = st.layout || (Array.isArray(st.items) && st.items.length ? 'checklist' : (imgs.secondary || st.secondaryCrop ? 'compare' : 'loupe'));
  const enter = easeOut(lt / 0.35);

  ctx.save();
  ctx.globalAlpha = enter;
  drawTopPill(W, H, CFG.title, CFG.accent);

  if (layout === 'compare') {
    const R = Math.min(W * 0.214, stageH * 0.27);
    const cy = stageH * 0.515;
    const x1 = W * 0.265, x2 = W * 0.735;
    const c1 = drawSubject(primaryIm, st.primaryCrop, x1, cy, R, shape, '#facc15');
    const c2 = drawSubject(secondaryIm, st.secondaryCrop, x2, cy, R, shape, '#38bdf8');

    const drawSpot = (focus, cx, cy0, cropBox, defaultColor) => {
      if (!focus) return;
      const fx = focus.x != null ? (cx - R + ((focus.x - cropBox.sx) / cropBox.sw) * R * 2) : (cx + R * (focus.nx ?? 0));
      const fy = focus.y != null ? (cy0 - R + ((focus.y - cropBox.sy) / cropBox.sh) * R * 2) : (cy0 + R * (focus.ny ?? 0));
      const fr = R * (focus.nr || 0.21);
      ctx.save();
      ctx.strokeStyle = focus.color || defaultColor;
      ctx.lineWidth = 3.8;
      if (focus.dashed) ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.arc(fx, fy, fr, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    };
    drawSpot(st.leftFocus, x1, cy, c1, '#f59e0b');
    drawSpot(st.rightFocus, x2, cy, c2, '#38bdf8');

    const vs = st.vsText !== undefined ? st.vsText : 'VS';
    if (vs) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(W * 0.5, cy, W * 0.044, 0, Math.PI * 2);
      ctx.fillStyle = '#241b13';
      ctx.fill();
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '800 ' + Math.round(W * 0.032) + 'px "PingFang SC",sans-serif';
      ctx.fillStyle = '#fef08a';
      ctx.fillText(vs, W * 0.5, cy + 1);
      ctx.restore();
    }

    const ly = cy + R + stageH * 0.040;
    const bw = W * 0.435, bh = stageH * 0.148;
    const cards = [
      { cx: x1, t: st.leftLabel || '对比项 A', s: st.leftSub || '', col: '#f59e0b', bg: 'rgba(245, 158, 11, 0.18)' },
      { cx: x2, t: st.rightLabel || '对比项 B', s: st.rightSub || '', col: '#38bdf8', bg: 'rgba(56, 189, 248, 0.18)' }
    ];
    cards.forEach(b => {
      roundRect(ctx, b.cx - bw / 2, ly, bw, bh, 12);
      ctx.fillStyle = b.bg;
      ctx.fill();
      ctx.strokeStyle = b.col;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '800 ' + Math.round(W * 0.030) + 'px "PingFang SC",sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(b.t, b.cx, b.s ? ly + bh * 0.36 : ly + bh * 0.50, bw - 18);
      if (b.s) {
        ctx.font = '600 ' + Math.round(W * 0.024) + 'px "PingFang SC",sans-serif';
        ctx.fillStyle = '#e2e8f0';
        ctx.fillText(b.s, b.cx, ly + bh * 0.72, bw - 18);
      }
    });
  } else if (layout === 'checklist') {
    const coinR = Math.min(W * 0.245, stageH * 0.31);
    const coinCx = W * 0.295, coinCy = stageH * 0.575;
    drawSubject(primaryIm, st.primaryCrop, coinCx, coinCy, coinR, shape, '#facc15');

    const palette = ['#ef4444', '#38bdf8', '#facc15', '#4ade80'];
    const items = (Array.isArray(st.items) && st.items.length ? st.items : [
      { title: CFG.badge || '要点 1', sub: CFG.subtitle || '', at: 0.4 }
    ]).slice(0, 4);
    const nums = ['①', '②', '③', '④'];

    items.forEach((it, idx) => {
      const col = it.color || palette[idx % palette.length];
      if (it.nx != null && it.ny != null) {
        const px = coinCx + coinR * it.nx;
        const py = coinCy + coinR * it.ny;
        if (lt < it.at) {
          ctx.save();
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = 'rgba(255,255,255,0.45)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(px, py, coinR * 0.13, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else {
          const sp = easeSpring((lt - it.at) / 0.35);
          const pulse = 1 + 0.06 * Math.sin((lt - it.at) * 6);
          ctx.save();
          ctx.strokeStyle = col;
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.arc(px, py, coinR * 0.16 * (0.75 + 0.25 * sp) * pulse, 0, Math.PI * 2);
          ctx.stroke();
          const bx = px + (it.nx < 0 ? -coinR * 0.20 : coinR * 0.20);
          const by = py + (it.ny > 0.5 ? coinR * 0.08 : -coinR * 0.06);
          const br = W * 0.028 * (0.7 + 0.3 * sp);
          ctx.beginPath();
          ctx.arc(bx, by, br, 0, Math.PI * 2);
          ctx.fillStyle = col;
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = '800 ' + Math.round(W * 0.029) + 'px "PingFang SC",sans-serif';
          ctx.fillStyle = col === '#facc15' || col === '#4ade80' ? '#1c1917' : '#ffffff';
          ctx.fillText(String(idx + 1), bx, by + 1);
          ctx.restore();
        }
      }
    });

    const rx = W * 0.575, rw = W * 0.385;
    const count = items.length;
    const availH = stageH * 0.64;
    const gap = stageH * 0.028;
    const bh = Math.min(stageH * 0.19, (availH - gap * (count - 1)) / count);
    const startY = stageH * 0.255 + Math.max(0, (availH - (bh * count + gap * (count - 1))) / 2);

    items.forEach((it, idx) => {
      const col = it.color || palette[idx % palette.length];
      const by = startY + idx * (bh + gap);
      const active = lt >= it.at;
      const p = active ? easeSpring((lt - it.at) / 0.35) : 0;
      const sc = active ? 0.95 + 0.05 * p : 1;
      ctx.save();
      ctx.translate(rx + rw / 2, by + bh / 2);
      ctx.scale(sc, sc);
      ctx.translate(-(rx + rw / 2), -(by + bh / 2));
      roundRect(ctx, rx, by, rw, bh, 14);
      ctx.fillStyle = active ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.04)';
      ctx.fill();
      ctx.strokeStyle = active ? col : 'rgba(255,255,255,0.16)';
      ctx.lineWidth = active ? 2.4 : 1.5;
      ctx.stroke();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = '800 ' + Math.round(W * 0.035) + 'px "PingFang SC",sans-serif';
      ctx.fillStyle = active ? '#ffffff' : '#94a3b8';
      ctx.fillText(nums[idx] + ' ' + it.title, rx + 16, it.sub ? by + bh * 0.36 : by + bh * 0.50, rw - 52);
      if (it.sub) {
        ctx.font = '600 ' + Math.round(W * 0.025) + 'px "PingFang SC",sans-serif';
        ctx.fillStyle = active ? '#f1f5f9' : '#64748b';
        ctx.fillText(it.sub, rx + 16, by + bh * 0.72, rw - 52);
      }
      if (active) {
        ctx.textAlign = 'right';
        ctx.font = '800 ' + Math.round(W * 0.038) + 'px "PingFang SC",sans-serif';
        ctx.fillStyle = col;
        ctx.fillText('✓', rx + rw - 14, by + bh * 0.52);
      }
      ctx.restore();
    });
  } else {
    // Loupe layout
    const coinR = Math.min(W * 0.245, stageH * 0.31);
    const coinCx = W * 0.295, coinCy = stageH * 0.575;
    const cropBox = drawSubject(primaryIm, st.primaryCrop, coinCx, coinCy, coinR, shape, '#facc15');
    const focus = st.focus || { nx: 0, ny: 0, nr: 0.16, at: 0.6, color: '#ef4444' };
    const fCol = focus.color || '#ef4444';
    const focusAt = focus.at != null ? focus.at : 0.6;

    const srcFx = focus.x != null ? focus.x : (cropBox.sx + cropBox.sw * (0.5 + (focus.nx ?? 0) * 0.5));
    const srcFy = focus.y != null ? focus.y : (cropBox.sy + cropBox.sh * (0.5 + (focus.ny ?? 0) * 0.5));
    const srcFr = focus.r != null ? focus.r : Math.max(12, Math.min(cropBox.sw, cropBox.sh) * (focus.nr ?? 0.08));

    const tx = coinCx - coinR + ((srcFx - cropBox.sx) / cropBox.sw) * coinR * 2;
    const ty = coinCy - coinR + ((srcFy - cropBox.sy) / cropBox.sh) * coinR * 2;

    if (st.guideFrom && lt >= Math.max(0, focusAt - 0.8)) {
      const gx = coinCx + coinR * st.guideFrom.nx;
      const gy = coinCy + coinR * st.guideFrom.ny;
      const gp = easeOut((lt - Math.max(0, focusAt - 0.8)) / 0.8);
      ctx.save();
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 3.8;
      ctx.setLineDash([8, 5]);
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.lineTo(mix(gx, tx, gp), mix(gy, ty, gp));
      ctx.stroke();
      ctx.restore();
    }

    if (lt >= focusAt) {
      const rp = easeSpring((lt - focusAt) / 0.4);
      ctx.save();
      ctx.strokeStyle = fCol;
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.arc(tx, ty, coinR * 0.175 * (0.75 + 0.25 * rp), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      const lp = easeOut((lt - focusAt - 0.15) / 0.45);
      const loupeCx = W * 0.76, loupeCy = stageH * 0.46, loupeR = Math.min(W * 0.175, stageH * 0.22) * lp;
      if (lp > 0.02) {
        ctx.save();
        ctx.globalAlpha = lp;
        ctx.strokeStyle = fCol;
        ctx.setLineDash([7, 5]);
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(tx + coinR * 0.16, ty);
        ctx.lineTo(loupeCx - loupeR, loupeCy);
        ctx.stroke();
        ctx.restore();
        drawLoupe(primaryIm, srcFx, srcFy, srcFr, loupeCx, loupeCy, loupeR, fCol);

        const cardTitle = CFG.badge || '细节放大';
        const cardSub = CFG.subtitle || '';
        const bw = W * 0.39, bh = stageH * 0.18;
        ctx.save();
        ctx.globalAlpha = Math.max(0.25, lp);
        roundRect(ctx, loupeCx - bw / 2, stageH * 0.72, bw, bh, 14);
        ctx.fillStyle = 'rgba(255,255,255,0.10)';
        ctx.fill();
        ctx.strokeStyle = fCol;
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '800 ' + Math.round(W * 0.038) + 'px "PingFang SC",sans-serif';
        ctx.fillStyle = '#fde047';
        ctx.fillText(cardTitle, loupeCx, cardSub ? stageH * 0.785 : stageH * 0.81, bw - 20);
        if (cardSub) {
          ctx.font = '600 ' + Math.round(W * 0.025) + 'px "PingFang SC",sans-serif';
          ctx.fillStyle = '#f1f5f9';
          ctx.fillText(cardSub, loupeCx, stageH * 0.855, bw - 20);
        }
        ctx.restore();
      }
    }
  }

  ctx.restore();
};
</script>
</body>
</html>`;
}
