// Previews for the presets on the global library page.
// A preset has no picture of its own, so each kind is shown doing its job on the same drawn sample scene:
// a LUT as a before/after split, a style pack played with the Studio's live effect maths,
// a sticker or overlay as a loop laid over the scene, a pacing blueprint as its cut.
import { msg } from './i18n.js';
import { h, icon } from './dom.js';
import { evaluateStageEffects, evaluateClipPlayback } from './stage-preview-fx.js';
import { clipOutputDuration } from './speed-ramp.js';

const PRESET_ICON = { lut: 'sliders', sticker: 'spark', overlay_fx: 'layers', fx_preset: 'studio', blueprint: 'board' };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const seconds = n => String(Math.round(n * 10) / 10);

// ───────────────────────── Sample scene ─────────────────────────

const PALETTES = {
  dusk: { sky: ['#1b2a6b', '#5b4b9a', '#f08a5d', '#ffd27a'], sun: ['#fff6cf', '#ffb347'], far: '#3d3a78', mid: '#1f6f6b', near: '#2e8b57', ground: '#1d3a2b', cloud: 'rgba(255,232,220,.8)', balloon: '#e63946' },
  day: { sky: ['#2f7fd1', '#6db5f0', '#bfe3fb', '#eef8ff'], sun: ['#ffffff', '#ffe9a8'], far: '#6f8fb8', mid: '#4f9a6a', near: '#7fb850', ground: '#3f6b34', cloud: 'rgba(255,255,255,.9)', balloon: '#f4a300' }
};
const RIDGES = {
  far: [0.58, 0.5, 0.56, 0.44, 0.52, 0.47, 0.57, 0.49, 0.6],
  mid: [0.7, 0.66, 0.72, 0.63, 0.69, 0.74, 0.66, 0.71, 0.68],
  near: [0.84, 0.8, 0.86, 0.79, 0.83, 0.88, 0.81, 0.85, 0.82]
};

/** Draw the sample scene at source time t. Clouds and the balloon move with t so speed changes are visible. */
function drawScene(ctx, W, H, t = 0, palette = 'dusk') {
  const c = PALETTES[palette];
  const sky = ctx.createLinearGradient(0, 0, 0, H * 0.72);
  c.sky.forEach((color, i) => sky.addColorStop(i / (c.sky.length - 1), color));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);

  const sx = W * 0.7, sy = H * 0.46, sr = H * 0.13;
  const sun = ctx.createRadialGradient(sx, sy, 0, sx, sy, sr * 2.4);
  sun.addColorStop(0, c.sun[0]);
  sun.addColorStop(0.38, c.sun[1]);
  sun.addColorStop(1, 'rgba(255,180,80,0)');
  ctx.fillStyle = sun;
  ctx.fillRect(sx - sr * 2.4, sy - sr * 2.4, sr * 4.8, sr * 4.8);

  ctx.fillStyle = c.cloud;
  for (const [base, y, size, speed] of [[0.1, 0.2, 0.11, 0.035], [0.55, 0.13, 0.08, 0.05], [0.85, 0.28, 0.13, 0.028]]) {
    const x = (((base + t * speed) % 1.3) - 0.15) * W;
    for (const [dx, dy, r] of [[0, 0, 1], [0.9, 0.12, 0.8], [-0.85, 0.16, 0.72], [0.2, -0.35, 0.7]]) {
      ctx.beginPath();
      ctx.ellipse(x + dx * size * H, y * H + dy * size * H, r * size * H, r * size * H * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const bx = (((0.12 + t * 0.085) % 1.2) - 0.1) * W, by = H * (0.36 - 0.05 * Math.sin(t * 1.4)), br = H * 0.055;
  ctx.fillStyle = c.balloon;
  ctx.beginPath();
  ctx.ellipse(bx, by, br, br * 1.2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(40,24,16,.9)';
  ctx.fillRect(bx - br * 0.22, by + br * 1.5, br * 0.44, br * 0.34);

  for (const layer of ['far', 'mid', 'near']) {
    const ridge = RIDGES[layer];
    ctx.fillStyle = c[layer];
    ctx.beginPath();
    ctx.moveTo(0, H);
    ridge.forEach((y, i) => ctx.lineTo((i / (ridge.length - 1)) * W, y * H));
    ctx.lineTo(W, H);
    ctx.fill();
  }
  ctx.fillStyle = c.ground;
  ctx.fillRect(0, H * 0.93, W, H * 0.07);
}

// A grey ramp, primaries and two skin tones: where a grade shows its character first.
function drawChips(ctx, W, H) {
  const top = H * 0.86, height = H * 0.14;
  const ramp = ctx.createLinearGradient(0, 0, W * 0.5, 0);
  ramp.addColorStop(0, '#000');
  ramp.addColorStop(1, '#fff');
  ctx.fillStyle = ramp;
  ctx.fillRect(0, top, W * 0.5, height);
  const chips = ['#e03131', '#f08c00', '#ffd43b', '#2f9e44', '#1098ad', '#1c7ed6', '#ae3ec9', '#f1c9a5', '#8d5a3b'];
  chips.forEach((color, i) => {
    ctx.fillStyle = color;
    ctx.fillRect(W * 0.5 + (i / chips.length) * W * 0.5, top, Math.ceil(W * 0.5 / chips.length), height);
  });
}

// ───────────────────────── LUT ─────────────────────────

function decodeLut(lut) {
  if (!lut?.table || !lut.grid) return null;
  const table = Uint8Array.from(atob(lut.table), ch => ch.charCodeAt(0));
  return table.length === lut.grid ** 3 * 3 ? { grid: lut.grid, table, intensity: clamp(Number(lut.intensity ?? 1), 0, 1) } : null;
}

/** Grade pixels in place through the sampled table, blended by the pack's default intensity. */
function applyLut(image, lut) {
  const { grid, table, intensity } = lut;
  const px = image.data, last = grid - 1, step = last / 255;
  for (let i = 0; i < px.length; i += 4) {
    const rp = px[i] * step, gp = px[i + 1] * step, bp = px[i + 2] * step;
    const r0 = Math.min(last - 1, rp | 0), g0 = Math.min(last - 1, gp | 0), b0 = Math.min(last - 1, bp | 0);
    const rf = rp - r0, gf = gp - g0, bf = bp - b0;
    const base = ((b0 * grid + g0) * grid + r0) * 3, dg = grid * 3, db = grid * grid * 3;
    for (let ch = 0; ch < 3; ch++) {
      const o = base + ch;
      const near = (table[o] * (1 - rf) + table[o + 3] * rf) * (1 - gf) + (table[o + dg] * (1 - rf) + table[o + dg + 3] * rf) * gf;
      const far = (table[o + db] * (1 - rf) + table[o + db + 3] * rf) * (1 - gf) + (table[o + db + dg] * (1 - rf) + table[o + db + dg + 3] * rf) * gf;
      px[i + ch] += (near * (1 - bf) + far * bf - px[i + ch]) * intensity;
    }
  }
  return image;
}

function lutPreview(preview, large) {
  const lut = decodeLut(preview);
  if (!lut) return null;
  const W = large ? 960 : 480, H = W * 9 / 16;
  const canvas = h('canvas', { width: W, height: H, class: 'lp-canvas' });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  drawScene(ctx, W, H, 1.6);
  drawChips(ctx, W, H);
  const before = ctx.getImageData(0, 0, W, H);
  const after = applyLut(ctx.getImageData(0, 0, W, H), lut);
  const divider = h('i', { class: 'lp-divider' });
  const paint = split => {
    const x = Math.round(clamp(split, 0, 1) * W);
    ctx.putImageData(after, 0, 0);
    if (x > 0) ctx.putImageData(before, 0, 0, 0, 0, x, H);
    divider.style.left = (x / W) * 100 + '%';
  };
  paint(0.5);
  const stage = h('div', { class: 'lp-stage lp-compare', title: msg('左右移动，对比套用前后') }, canvas, divider,
    h('span', { class: 'lp-tag is-left', text: msg('原片') }), h('span', { class: 'lp-tag is-right', text: msg('套用后') }));
  stage.addEventListener('pointermove', e => {
    const box = stage.getBoundingClientRect();
    if (box.width > 0) paint((e.clientX - box.left) / box.width);
  });
  stage.addEventListener('pointerleave', () => paint(0.5));
  return stage;
}

// ───────────────────────── Style pack ─────────────────────────

const SOURCE_SECONDS = 3, LEAD_IN = 0.6, HOLD = 0.4;

function fxPreview(preview, large) {
  const { grade, lutId: _l, lutIntensity: _i, ...clipFx } = preview.fx ?? {};
  const lut = decodeLut(preview.lut);
  const W = large ? 640 : 320, H = W * 9 / 16;
  const sceneCanvas = h('canvas', { width: W, height: H, class: 'lp-canvas' });
  const prevCanvas = h('canvas', { width: W, height: H, class: 'lp-canvas' });
  const ctx = sceneCanvas.getContext('2d', { willReadFrequently: Boolean(lut) });
  const paintScene = (target, t, palette) => {
    drawScene(target, W, H, t, palette);
    if (lut) target.putImageData(applyLut(target.getImageData(0, 0, W, H), lut), 0, 0);
  };
  paintScene(prevCanvas.getContext('2d', { willReadFrequently: Boolean(lut) }), 0.8, 'day');

  const clip = { id: 'sample', start: 0, end: SOURCE_SECONDS, ...clipFx };
  const duration = Math.max(0.5, clipOutputDuration(clip));
  const overlap = clamp(Number(clipFx.transitionIn?.duration) || 0, 0, duration * 0.6);
  const row = { clip, from: LEAD_IN, duration, transitionOverlapIn: overlap };
  const prevRow = { clip: { id: 'previous', start: 0, end: LEAD_IN + overlap }, from: 0, duration: LEAD_IN + overlap };
  const total = LEAD_IN + duration + HOLD;

  const outLayer = h('div', { class: 'lp-layer lp-out' }, prevCanvas);
  const inLayer = h('div', { class: 'lp-layer lp-in' }, sceneCanvas);
  const tint = h('i', { class: 'lp-fx lp-tint', hidden: true });
  const vignette = h('i', { class: 'lp-fx lp-vignette', hidden: true });
  const scan = h('i', { class: 'lp-fx lp-scan', hidden: true });
  const flash = h('i', { class: 'lp-fx lp-flash', hidden: true });
  const barTop = h('i', { class: 'lp-bar is-top', hidden: true });
  const barBottom = h('i', { class: 'lp-bar is-bottom', hidden: true });
  const hint = h('span', { class: 'lp-hint' }, icon('play'));
  const stage = h('div', { class: 'lp-stage lp-playable', title: large ? null : msg('移到上面播放效果') },
    outLayer, inLayer, tint, vignette, scan, flash, barTop, barBottom, large ? null : hint);

  const show = (playhead, playing) => {
    const before = playhead < LEAD_IN;
    const local = clamp(playhead - LEAD_IN, 0, duration);
    paintScene(ctx, evaluateClipPlayback(clip, local).sourceTime, 'dusk');
    const fx = evaluateStageEffects({ plan: { grade: grade ?? 'none' }, row, prevRow, playhead: Math.max(playhead, LEAD_IN), playing });
    inLayer.hidden = before;
    inLayer.style.transform = fx.primaryTransform;
    inLayer.style.opacity = String(fx.primaryOpacity);
    inLayer.style.filter = fx.primaryFilter;
    inLayer.style.clipPath = fx.primaryClipPath;
    const tr = before ? null : fx.transition;
    outLayer.hidden = !before && !tr;
    outLayer.classList.toggle('is-on-top', Boolean(tr?.outgoingOnTop));
    outLayer.style.transform = tr?.outgoing.transform ?? '';
    outLayer.style.opacity = String(tr ? clamp(tr.outgoing.opacity, 0, 1) : 1);
    outLayer.style.clipPath = tr?.outgoing.clipPath ?? '';
    outLayer.style.filter = [fx.gradeFilter, tr?.outgoing.filter].filter(Boolean).join(' ');
    tint.hidden = !fx.gradeTint;
    tint.style.background = fx.gradeTint || '';
    vignette.hidden = !(fx.vignette > 0.01);
    vignette.style.opacity = String(fx.vignette);
    const lines = !before && (fx.scanlines > 0.01 || fx.chromatic > 0.01);
    scan.hidden = !lines;
    scan.classList.toggle('has-scanlines', fx.scanlines > 0.01);
    scan.classList.toggle('has-chromatic', fx.chromatic > 0.01);
    scan.style.opacity = String(clamp(Math.max(fx.scanlines, fx.chromatic), 0.15, 0.95));
    const flashing = !before && fx.flashOpacity > 0.01 && fx.flashColor;
    flash.hidden = !flashing;
    flash.style.backgroundColor = fx.flashColor || '';
    flash.style.opacity = String(fx.flashOpacity);
    const bars = !before && fx.letterboxPct > 0.1;
    barTop.hidden = barBottom.hidden = !bars;
    barTop.style.height = barBottom.style.height = fx.letterboxPct + '%';
  };

  // At rest the card holds a calm frame from the middle of the clip. Flashes and shakes only run when asked for.
  const rest = () => show(LEAD_IN + Math.max(overlap, duration * 0.62), false);
  let frame = 0, startedAt = 0;
  const tick = now => {
    if (!stage.isConnected) { frame = 0; return; }
    show(((now - startedAt) / 1000) % total, true);
    frame = requestAnimationFrame(tick);
  };
  const play = () => {
    if (frame) return;
    startedAt = performance.now();
    stage.classList.add('is-playing');
    frame = requestAnimationFrame(tick);
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    stage.classList.remove('is-playing');
    rest();
  };
  rest();
  if (large) {
    // The dialog plays on its own once it is on screen.
    requestAnimationFrame(() => requestAnimationFrame(play));
  } else {
    stage.addEventListener('pointerenter', play);
    stage.addEventListener('pointerleave', stop);
  }
  return stage;
}

// ───────────────────────── Sticker / overlay ─────────────────────────

function whenVisible(node, run) {
  if (typeof IntersectionObserver !== 'function') { run(); return; }
  const watch = new IntersectionObserver(entries => {
    if (!entries.some(e => e.isIntersecting)) return;
    watch.disconnect();
    run();
  }, { rootMargin: '200px' });
  watch.observe(node);
}

function layerPreview(p, large) {
  const preview = p.preview;
  const W = large ? 960 : 480, H = W * 9 / 16;
  const backdrop = h('canvas', { width: W, height: H, class: 'lp-canvas' });
  drawScene(backdrop.getContext('2d'), W, H, 1.6);
  const src = `/api/library/presets/${encodeURIComponent(p.category)}/${encodeURIComponent(p.id)}/preview?v=${encodeURIComponent(preview.rev)}`;
  const status = h('span', { class: 'lp-status', hidden: true, text: msg('正在生成预览…') });
  const stage = h('div', { class: 'lp-stage' + (preview.type === 'image' ? '' : ' lp-playable'),
    title: preview.type === 'image' || large ? null : msg('移到上面播放效果') }, backdrop, status);
  const fail = () => {
    status.hidden = true;
    stage.classList.add('is-unavailable');
    stage.append(h('span', { class: 'lp-fallback' }, icon(PRESET_ICON[p.category] ?? 'layers')));
  };
  const dress = media => {
    media.style.mixBlendMode = preview.blend && preview.blend !== 'normal' ? preview.blend : '';
    media.style.opacity = String(clamp(Number(preview.opacity ?? 1), 0.1, 1));
    return media;
  };

  if (preview.type === 'image') {
    const img = dress(h('img', { class: 'lp-media lp-sticker', alt: '', loading: 'lazy', src }));
    img.style.width = clamp(Number(preview.scale) || 0.35, 0.3, 1) * 100 + '%';
    img.addEventListener('error', () => { img.remove(); fail(); });
    stage.append(img);
    return stage;
  }

  const video = dress(h('video', { class: 'lp-media', muted: true, loop: true, playsInline: true, preload: 'auto' }));
  video.muted = true;
  const hint = large ? null : h('span', { class: 'lp-hint' }, icon('play'));
  // Paused, the card holds a frame from the middle: the first frame of an entrance animation is usually empty.
  const poster = () => { if (Number.isFinite(video.duration)) video.currentTime = video.duration * 0.45; };
  let wanted = large;
  video.addEventListener('loadeddata', () => {
    status.hidden = true;
    if (wanted) video.play().catch(() => {});
    else poster();
  });
  video.addEventListener('error', () => { video.remove(); hint?.remove(); fail(); });
  stage.append(video, hint);
  if (!large) {
    stage.addEventListener('pointerenter', () => {
      wanted = true;
      if (video.readyState < 2) return;
      video.currentTime = 0;
      stage.classList.add('is-playing');
      video.play().catch(() => {});
    });
    stage.addEventListener('pointerleave', () => {
      wanted = false;
      stage.classList.remove('is-playing');
      video.pause();
      if (video.readyState >= 2) poster();
    });
  }
  // The first request renders the loop, which takes a few seconds, so cards off screen wait their turn.
  whenVisible(stage, () => { status.hidden = false; video.src = src; });
  return stage;
}

// ───────────────────────── Pacing blueprint ─────────────────────────

const carrierNames = () => ({ footage: msg('实拍素材'), motion: msg('代码动效'), ai_shot: msg('AI 分镜') });

function blueprintStrip(beats) {
  const names = carrierNames();
  let at = 0;
  const segments = beats.map((b, i) => {
    const from = at;
    at += b.duration;
    return h('i', { class: 'bp-seg', 'data-carrier': b.carrier, style: { flexGrow: String(b.duration) },
      title: `${i + 1} · ${b.role} · ${seconds(from)}–${seconds(at)}s · ${names[b.carrier] ?? b.carrier}` });
  });
  return { total: at, segments, node: h('div', { class: 'bp-strip', role: 'img', 'aria-label': msg('节奏结构比例条') }, segments) };
}

function blueprintLegend(beats) {
  const names = carrierNames();
  return h('div', { class: 'bp-legend' }, Object.keys(names).filter(c => beats.some(b => b.carrier === c)).map(c =>
    h('span', {}, h('i', { class: 'bp-dot', 'data-carrier': c }), `${names[c]} ${beats.filter(b => b.carrier === c).length}`)));
}

const blueprintAxis = total => h('div', { class: 'bp-axis' }, [0, total / 2, total].map(t => h('span', { text: seconds(t) + 's' })));

function blueprintDetail(p) {
  const names = carrierNames();
  const strip = blueprintStrip(p.beats);
  let at = 0;
  const rows = p.beats.map((b, i) => {
    const from = at;
    at += b.duration;
    const graphics = [b.template, b.overlay].filter(v => v && v !== '-' && v !== 'none').join(' · ');
    const light = on => () => strip.segments[i].classList.toggle('is-on', on);
    return h('tr', { onmouseenter: light(true), onmouseleave: light(false) },
      h('td', { text: String(i + 1) }),
      h('td', { class: 'bp-time', text: `${seconds(from)}–${seconds(at)}s` }),
      h('td', { class: 'bp-time', text: seconds(b.duration) + 's' }),
      h('td', { text: b.role }),
      h('td', {}, h('span', { class: 'bp-carrier' }, h('i', { class: 'bp-dot', 'data-carrier': b.carrier }), names[b.carrier] ?? b.carrier)),
      h('td', { text: graphics || '—' }),
      h('td', { text: b.audioCue && b.audioCue !== '-' ? b.audioCue : '—' }));
  });
  return [
    h('div', { class: 'bp-preview bp-preview-large' }, strip.node, blueprintAxis(strip.total), blueprintLegend(p.beats)),
    p.rules?.length ? h('section', { class: 'card flat stack' },
      h('b', { class: 'small', text: msg('节奏与声画规则') }),
      h('ul', { class: 'bp-rules small' }, p.rules.map(rule => h('li', { text: rule })))) : null,
    h('div', { class: 'table-wrap' }, h('table', { class: 'bp-table' },
      h('thead', {}, h('tr', {}, ['#', msg('时间'), msg('时长'), msg('段落'), msg('画面来源'), msg('包装'), msg('声音落点')].map(text => h('th', { text })))),
      h('tbody', {}, rows)))
  ];
}

// ───────────────────────── Card and dialog ─────────────────────────

function visual(p, large) {
  const type = p.preview?.type;
  try {
    if (type === 'lut') return lutPreview(p.preview, large);
    if (type === 'fx') return fxPreview(p.preview, large);
    if (type === 'motion' || type === 'image' || type === 'video') return layerPreview(p, large);
  } catch {
    // A pack this page cannot draw keeps its icon. The card and its actions still work.
  }
  return null;
}

// What a style pack is made of, in the words the Studio uses for each control.
function fxFacts(fx) {
  const span = v => v.start != null && v.end != null ? ` ${seconds(v.start)}–${seconds(v.end)}s` : '';
  return [
    fx.grade ? [msg('调色'), fx.grade] : null,
    fx.lutId ? [msg('LUT 滤镜'), fx.lutId + (fx.lutIntensity != null ? ` · ${Math.round(fx.lutIntensity * 100)}%` : '')] : null,
    fx.transitionIn?.type ? [msg('入场转场'), `${fx.transitionIn.type} · ${seconds(fx.transitionIn.duration ?? 0)}s`] : null,
    fx.speedCurve ? [msg('变速'), fx.speedCurve.preset ?? msg('自定义曲线')] : null,
    fx.cameraMotion ? [msg('运镜'), String(fx.cameraMotion)] : null,
    fx.keyframes ? [msg('运镜'), msg('自定义关键帧')] : null,
    ...(fx.vfx ?? []).map(v => [msg('画面特效'), (typeof v === 'string' ? v : v.type) + (typeof v === 'string' ? '' : span(v))])
  ].filter(Boolean);
}

function presetFacts(p) {
  const preview = p.preview ?? {};
  if (preview.type === 'lut') return [[msg('默认强度'), Math.round((preview.intensity ?? 1) * 100) + '%']];
  if (preview.type === 'fx') return fxFacts(preview.fx ?? {});
  if (['motion', 'image', 'video'].includes(preview.type)) {
    return [
      [msg('混合模式'), preview.blend ?? 'normal'],
      preview.opacity != null && preview.opacity < 1 ? [msg('不透明度'), Math.round(preview.opacity * 100) + '%'] : null,
      preview.duration ? [msg('时长'), seconds(preview.duration) + 's'] : null
    ].filter(Boolean);
  }
  return [];
}

function openPresetPreview(p, categoryLabel) {
  const isBlueprint = p.category === 'blueprint';
  const facts = presetFacts(p);
  const body = isBlueprint ? blueprintDetail(p) : [
    h('div', { class: 'lp-large' }, visual(p, true)),
    p.description ? h('p', { text: p.description }) : null,
    facts.length ? h('dl', { class: 'lp-facts small' }, facts.map(([name, value]) => [h('dt', { class: 'muted', text: name }), h('dd', { text: value })])) : null
  ];
  const lead = isBlueprint ? [categoryLabel, p.aspectRatio, msg`${p.shots} 镜 · 约 ${p.targetDuration} 秒`] : [categoryLabel, ...(p.tags ?? []).slice(0, 4)];
  const dlg = h('dialog', { class: isBlueprint ? 'wide' : 'wide lp-dialog' },
    h('div', { class: 'stack' },
      h('div', { class: 'row between' },
        h('div', {}, h('small', { class: 'muted', text: lead.filter(Boolean).join(' · ') }), h('h2', { text: p.name })),
        h('button', { class: 'small', text: msg('关闭'), onclick: () => dlg.close() })),
      body,
      h('p', { class: 'muted small', text: isBlueprint
        ? msg('在视频 Studio 的「包装、代码动效与节奏蓝图」里套用，或让 Agent 按它来剪。')
        : msg('在视频 Studio 的「开放资源库」里应用到时间线。') })));
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

/** The preview area at the top of a preset card. Opens a larger view with the details when activated. */
export function presetPreviewCard(p, categoryLabel) {
  const open = () => openPresetPreview(p, categoryLabel);
  const label = msg`放大预览：${p.name}`;
  if (p.category === 'blueprint' && Array.isArray(p.beats) && p.beats.length) {
    const strip = blueprintStrip(p.beats);
    return h('button', { type: 'button', class: 'library-preview bp-preview', title: msg('查看每一段的时长与包装'), 'aria-label': label, onclick: open },
      strip.node, blueprintAxis(strip.total), blueprintLegend(p.beats));
  }
  const stage = visual(p, false);
  if (!stage) return h('div', { class: 'library-preview' }, icon(PRESET_ICON[p.category] ?? 'layers'));
  return h('button', { type: 'button', class: 'library-preview lp-card', 'aria-label': label, onclick: open }, stage);
}
