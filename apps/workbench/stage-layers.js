import { isBrandStyle, focusWord, safeBand, painter, W, H } from './brand-layout.js';
import { motionMonitor } from './motion-monitor.js';
import { msg } from './i18n.js';
import { h } from './dom.js';
import { formatClock } from './studio-timeline.js';
import { estimateWordsFromCues, markEmphasisWords, paintCaptionOverlay } from './caption-motion.js';
import {
  stageAspectRatio,
  collectStageLayers,
  hitTestStageLayer,
  nearestAnchor,
  nearestCaptionPosition,
  layerQuickChips,
  applyChromaKeyRgba
} from './stage-layer-model.js';
import {
  evaluateStageEffects,
  evaluateClipCamera,
  evaluateClipPlayback
} from './stage-preview-fx.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round3 = n => Math.round(n * 1000) / 1000;
const round2 = n => Math.round(n * 100) / 100;

const ANCHOR_LABELS = {
  top_left: msg('左上角'),
  top_right: msg('右上角'),
  lower_third: msg('下三分之一'),
  center_card: msg('画面居中')
};
const POS_LABELS = {
  center: msg('画面居中'),
  lower_third: msg('下三分之一'),
  bottom: msg('画面底部')
};

function paintPlainCaption(canvas, cue, position = 'bottom') {
  if (!cue?.text) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const hPx = canvas.height;
  const fontSize = Math.max(15, Math.round(Math.min(w, hPx) * 0.044));
  ctx.save();
  ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const maxW = w * 0.86;
  const text = cue.text.trim();
  const tw = Math.min(maxW, ctx.measureText(text).width + fontSize * 1.1);
  const padY = Math.round(fontSize * 0.55);
  const boxH = fontSize + padY;
  const cy = position === 'center' ? hPx * 0.5 : position === 'lower_third' ? hPx * 0.74 : hPx * 0.87;
  const rx = (w - tw) / 2;
  const ry = cy - boxH / 2;
  ctx.fillStyle = 'rgba(10, 14, 22, 0.76)';
  ctx.beginPath();
  ctx.roundRect(rx, ry, tw, boxH, 8);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(text, w / 2, cy, maxW);
  ctx.restore();
}

export function createLayeredStage({
  frame,
  stageVideo,
  stageImg,
  plan,
  revision,
  captionLayout = [],
  assets,
  url,
  cues = [],
  notes = [],
  focusedNoteId = null,
  selectedLayerKey = null,
  hiddenKinds = new Set(),
  pointMode = false,
  compareOriginal = false,
  running = false,
  getPlayhead,
  getRow,
  callbacks = {}
}) {
  let bypassFx = Boolean(compareOriginal);
  const stageAr = stageAspectRatio(plan, assets);
  const stageBox = h('div', { class: 'vs-stage-box' });
  const comparePill = h('span', { class: 'vs-stage-compare-pill', text: msg('原片对比'), hidden: !bypassFx });
  const transOutVideo = h('video', { class: 'vs-stage-trans-media', muted: true, playsInline: true, preload: 'auto', hidden: true });
  const transOutImg = h('img', { class: 'vs-stage-trans-media', alt: '', hidden: true });
  const transOutLayer = h('div', { class: 'vs-stage-trans-out', hidden: true }, transOutVideo, transOutImg);
  const blurBgImg = h('img', { class: 'vs-stage-blur-bg', alt: '', hidden: true });
  const keyBgSolid = h('div', { class: 'vs-stage-key-solid', hidden: true });
  const keyBgImg = h('img', { class: 'vs-stage-key-bg', alt: '', hidden: true });
  const keyBgVideo = h('video', { class: 'vs-stage-key-bg', muted: true, loop: true, playsInline: true, preload: 'auto', hidden: true });
  const keyCanvas = h('canvas', { class: 'vs-stage-key-canvas', hidden: true });
  const primaryLayer = h('div', { class: 'vs-stage-primary' }, blurBgImg, keyBgSolid, keyBgImg, keyBgVideo, stageVideo, stageImg, keyCanvas);
  const fxGradeTint = h('div', { class: 'vs-stage-fx-tint', hidden: true });
  const fxVignette = h('div', { class: 'vs-stage-fx-vignette', hidden: true });
  const fxScanlines = h('div', { class: 'vs-stage-fx-scanlines', hidden: true });
  const fxFlash = h('div', { class: 'vs-stage-fx-flash', hidden: true });
  const fxLetterboxTop = h('div', { class: 'vs-stage-fx-letterbox is-top', hidden: true });
  const fxLetterboxBot = h('div', { class: 'vs-stage-fx-letterbox is-bottom', hidden: true });
  const mediaWrap = h('div', { class: 'vs-stage-media-wrap' }, transOutLayer, primaryLayer, fxGradeTint, fxVignette, fxScanlines, fxFlash, fxLetterboxTop, fxLetterboxBot);
  const overlayHost = h('div', { class: 'vs-stage-overlays' });
  const captionCanvas = h('canvas', { class: 'vs-stage-caption-canvas' });
  const interactCanvas = h('canvas', { class: 'vs-stage-interact-canvas' + (pointMode ? ' is-pointing' : '') });
  const popoverHost = h('div', { class: 'vs-stage-popover-host' });

  stageBox.append(mediaWrap, overlayHost, captionCanvas, interactCanvas, comparePill);
  frame.append(stageBox, popoverHost);

  let currentCues = Array.isArray(cues) ? cues : [];
  let words = currentCues.length
    ? markEmphasisWords(estimateWordsFromCues(currentCues), plan.captionStyle?.emphasisWords)
    : [];

  let currentLayers = [];
  let hoveredKey = null;
  let activeSelectedKey = selectedLayerKey;
  let drag = null;
  let pendingPointBox = null;
  let activePopover = null;
  let currentTime = getPlayhead?.() ?? 0;
  let currentRow = getRow?.() ?? null;
  let keyRaf = 0;
  let destroyed = false;
  const overlayDomMap = new Map();

  const paintChromaKeyFrame = () => {
    const key = currentRow?.clip?.fx?.key;
    const activeKey = Boolean(key && !hiddenKinds.has('backdrop'));
    if (!activeKey) return;
    const isVideo = currentRow?.asset?.kind === 'video';
    const srcEl = isVideo ? stageVideo : stageImg;
    if (isVideo && srcEl.readyState < 2) return;
    if (!isVideo && (!srcEl.complete || !srcEl.naturalWidth)) return;
    const natW = isVideo ? srcEl.videoWidth : srcEl.naturalWidth;
    const natH = isVideo ? srcEl.videoHeight : srcEl.naturalHeight;
    if (!natW || !natH) return;
    // Key at crisp preview resolution (up to 480px wide) for smooth 60fps real-time scrubbing & playback
    const targetW = Math.min(480, Math.max(120, Math.round(stageBox.clientWidth || 480)));
    const targetH = Math.max(68, Math.round(targetW / stageAr));
    if (keyCanvas.width !== targetW || keyCanvas.height !== targetH) {
      keyCanvas.width = targetW;
      keyCanvas.height = targetH;
    }
    const ctx = keyCanvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, targetW, targetH);
    const fit = currentRow?.clip?.fit ?? 'pad';
    const srcAr = natW / natH;
    const dstAr = targetW / targetH;
    let dx = 0, dy = 0, dw = targetW, dh = targetH;
    if (fit === 'crop') {
      const fx = currentRow?.clip?.focusX ?? 0.5;
      const fy = currentRow?.clip?.focusY ?? 0.5;
      if (srcAr > dstAr) {
        dw = targetH * srcAr;
        dx = -(dw - targetW) * fx;
      } else {
        dh = targetW / srcAr;
        dy = -(dh - targetH) * fy;
      }
    } else if (srcAr > dstAr) {
      dh = targetW / srcAr;
      dy = (targetH - dh) / 2;
    } else {
      dw = targetH * srcAr;
      dx = (targetW - dw) / 2;
    }
    try {
      ctx.drawImage(srcEl, dx, dy, dw, dh);
      const frameData = ctx.getImageData(0, 0, targetW, targetH);
      applyChromaKeyRgba(frameData.data, key);
      ctx.putImageData(frameData, 0, 0);
    } catch {}
  };

  const stopKeyLoop = () => {
    if (keyRaf) { cancelAnimationFrame(keyRaf); keyRaf = 0; }
  };

  const ensureKeyLoop = () => {
    if (keyRaf || destroyed) return;
    const step = () => {
      keyRaf = 0;
      if (destroyed || !currentRow?.clip?.fx?.key || hiddenKinds.has('backdrop')) return;
      paintChromaKeyFrame();
      if (!stageVideo.paused) keyRaf = requestAnimationFrame(step);
    };
    keyRaf = requestAnimationFrame(step);
  };

  const syncChromaBackdrop = (time, row) => {
    const key = row?.clip?.fx?.key;
    const activeKey = Boolean(key && !hiddenKinds.has('backdrop'));
    stageVideo.classList.toggle('is-key-source', activeKey);
    stageImg.classList.toggle('is-key-source', activeKey);
    keyCanvas.hidden = !activeKey;
    if (!activeKey) {
      keyBgSolid.hidden = true;
      keyBgImg.hidden = true;
      keyBgVideo.hidden = true;
      keyBgVideo.pause();
      stopKeyLoop();
      return;
    }
    const bgAsset = key.background ? assets.find(a => a.id === key.background) : null;
    if (bgAsset?.kind === 'video') {
      keyBgSolid.hidden = true;
      keyBgImg.hidden = true;
      keyBgVideo.hidden = false;
      if (keyBgVideo.dataset.bgId !== bgAsset.id) {
        keyBgVideo.dataset.bgId = bgAsset.id;
        keyBgVideo.src = url(bgAsset.id);
      }
      const elapsed = Math.max(0, time - (row.from ?? 0));
      const bgDur = Number.isFinite(keyBgVideo.duration) && keyBgVideo.duration > 0 ? keyBgVideo.duration : (bgAsset.duration || 0);
      const targetT = bgDur > 0 ? (elapsed % bgDur) : elapsed;
      if (keyBgVideo.readyState >= 1 && Math.abs(keyBgVideo.currentTime - targetT) > 0.35) {
        try { keyBgVideo.currentTime = targetT; } catch {}
      }
      if (!stageVideo.paused) {
        if (keyBgVideo.paused) keyBgVideo.play().catch(() => {});
        ensureKeyLoop();
      } else {
        if (!keyBgVideo.paused) keyBgVideo.pause();
      }
    } else if (bgAsset?.kind === 'image') {
      keyBgSolid.hidden = true;
      keyBgVideo.hidden = true;
      keyBgVideo.pause();
      keyBgImg.hidden = false;
      if (keyBgImg.dataset.bgId !== bgAsset.id) {
        keyBgImg.dataset.bgId = bgAsset.id;
        keyBgImg.src = url(bgAsset.id);
      }
    } else {
      keyBgImg.hidden = true;
      keyBgVideo.hidden = true;
      keyBgVideo.pause();
      keyBgSolid.hidden = false;
      keyBgSolid.style.backgroundColor = key.backdrop || '#101828';
    }
    paintChromaKeyFrame();
  };

  const onStageFrameReady = () => {
    if (currentRow?.clip?.fx?.key && !hiddenKinds.has('backdrop')) {
      paintChromaKeyFrame();
      if (!stageVideo.paused) ensureKeyLoop();
    }
  };
  stageVideo.addEventListener('loadeddata', onStageFrameReady);
  stageVideo.addEventListener('seeked', onStageFrameReady);
  stageVideo.addEventListener('play', onStageFrameReady);
  stageImg.addEventListener('load', onStageFrameReady);

  const closePopover = () => {
    if (activePopover) {
      activePopover.remove();
      activePopover = null;
    }
    pendingPointBox = null;
    paintInteract();
  };

  const sizeStageBox = () => {
    const fRect = frame.getBoundingClientRect();
    const availW = Math.max(1, fRect.width);
    const availH = Math.max(1, fRect.height);
    let w = availW;
    let hPx = availW / stageAr;
    if (hPx > availH) {
      hPx = availH;
      w = availH * stageAr;
    }
    stageBox.style.width = `${Math.max(1, Math.floor(w))}px`;
    stageBox.style.height = `${Math.max(1, Math.floor(hPx))}px`;
    syncCanvasSizes();
  };

  const syncCanvasSizes = () => {
    const rect = stageBox.getBoundingClientRect();
    const cssW = Math.max(1, Math.floor(rect.width));
    const cssH = Math.max(1, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const cv of [captionCanvas, interactCanvas]) {
      const tw = Math.floor(cssW * dpr);
      const th = Math.floor(cssH * dpr);
      if (cv.width !== tw || cv.height !== th) {
        cv.width = tw;
        cv.height = th;
      }
    }
  };

  const applyBaseFraming = (row, previewFocus = null) => {
    const fit = row?.clip?.fit ?? 'pad';
    const fx = previewFocus?.x ?? row?.clip?.focusX ?? 0.5;
    const fy = previewFocus?.y ?? row?.clip?.focusY ?? 0.5;
    for (const el of [stageVideo, stageImg]) {
      el.classList.toggle('is-fit-crop', fit === 'crop');
      el.classList.toggle('is-fit-pad', fit !== 'crop');
      el.style.objectPosition = `${round2(fx * 100)}% ${round2(fy * 100)}%`;
    }
    if (fit === 'blur' && row?.asset?.kind === 'image') {
      blurBgImg.hidden = false;
      const srcUrl = url(row.clip.id);
      if (blurBgImg.dataset.key !== row.clip.id) {
        blurBgImg.dataset.key = row.clip.id;
        blurBgImg.src = srcUrl;
      }
    } else {
      blurBgImg.hidden = true;
    }
  };

  const syncMediaOverlays = (layers, previewRects = null) => {
    const wanted = new Set();
    for (const l of layers) {
      if (l.hidden) continue;
      if (l.kind !== 'picture' && l.kind !== 'layer' && l.kind !== 'motion') continue;
      wanted.add(l.key);
      let node = overlayDomMap.get(l.key);
      if (!node) {
        if (l.kind === 'picture') {
          node = h('img', { class: 'vs-stage-pic-el', src: url(l.id), alt: l.label });
        } else if (l.kind === 'layer') {
          const asset = l.data.asset;
          node = asset?.kind === 'video'
            ? h('video', { class: 'vs-stage-layer-el', src: url(asset.id), muted: true, playsInline: true, preload: 'metadata' })
            : h('img', { class: 'vs-stage-layer-el', src: url(l.data.layer.assetId), alt: l.label });
        } else {
          const canvas=h('canvas',{class:'vs-stage-motion-pixels','aria-label':l.label});
          const warning=h('span',{hidden:true,text:msg('动效暂时无法预览')});
          node=h('div',{class:'vs-stage-motion'},canvas,warning);
          node.monitor=motionMonitor(canvas,{motion:l.data.motion,url,revision,onError:bad=>{warning.hidden=!bad}});
        }
        overlayDomMap.set(l.key, node);
        overlayHost.append(node);
      }
      if(l.kind==='motion'){
        node.monitor.sync(currentTime);
        l.visibleAt=node.monitor.hit;
        l.box={x:0,y:0,w:1,h:1};
        continue;
      }
      const b = previewRects?.get(l.key) ?? l.box;
      node.style.left = `${round2(b.x * 100)}%`;
      node.style.top = `${round2(b.y * 100)}%`;
      node.style.width = `${round2(b.w * 100)}%`;
      node.style.height = `${round2(b.h * 100)}%`;
      if (l.kind === 'layer') {
        const ld = l.data.layer;
        node.style.opacity = String(ld.opacity ?? 1);
        node.style.transform = ld.rotate ? `rotate(${ld.rotate}deg)` : '';
        node.style.mixBlendMode = ld.blend && ld.blend !== 'normal' ? ld.blend : '';
        if (node.tagName === 'VIDEO' && node.readyState >= 1) {
          const local = (ld.sourceStart ?? 0) + (currentTime - ld.start) * (ld.speed ?? 1);
          if (Math.abs(node.currentTime - local) > 0.35) {
            try { node.currentTime = Math.max(0, local); } catch {}
          }
        }
      }
    }
    for (const [k, node] of overlayDomMap.entries()) {
      if (!wanted.has(k)) {
        node.monitor?.dispose();
        node.remove();
        overlayDomMap.delete(k);
      }
    }
  };

  const brandCache=new Map();
  let brandPaint=null,brandSize='';
  function paintBrand(cue,layer){
    const style=plan.captionStyle;
    const size=captionCanvas.width+'x'+captionCanvas.height;
    if(size!==brandSize){
      brandSize=size;
      brandPaint=painter(captionCanvas.width,captionCanvas.height,captionCanvas);
    }
    const saved=captionLayout.find(c=>Math.abs(c.start-cue.start)<.002);
    let center=saved?.center??brandCache.get(cue.start);
    if(center==null){
      // Before the first export estimate placement once per cue from the
      // current source frame. A completed render records the full-cue result.
      const source=currentRow?.asset?.kind==='image'?stageImg:stageVideo;
      let pixels=new Uint8Array();
      if(source.videoWidth||source.naturalWidth){
        const small=document.createElement('canvas');small.width=W;small.height=H;
        const c=small.getContext('2d');
        c.drawImage(source,0,0,W,H);
        const rgba=c.getImageData(0,0,W,H).data;
        pixels=Uint8Array.from({length:W*H},(_,i)=>(rgba[i*4]+2*rgba[i*4+1]+rgba[i*4+2])/4);
      }
      center=safeBand(cue,style,pixels,1);
      if(pixels.length)brandCache.set(cue.start,center);
    }
    layer.box={...layer.box,y:center-layer.box.h/2};
    brandPaint({text:cue.text,focus:saved?.focus??focusWord(cue.text,style),center,accent:style.accentColor,paper:style.preset==='brand_paper'});
  }
  const paintCaptionsAndCallouts = (time, layers) => {
    const ctx = captionCanvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, captionCanvas.width, captionCanvas.height);

    const showCaptions = !hiddenKinds.has('caption') && plan.subtitle && plan.burnCaptions !== false;
    const showCallouts = !hiddenKinds.has('callout') && (plan.callouts?.length > 0);
    const brand=showCaptions&&isBrandStyle(plan.captionStyle);
    const useRichCaption = showCaptions && !brand && plan.captionStyle?.preset && plan.captionStyle.preset !== 'none';

    if (useRichCaption || showCallouts) {
      paintCaptionOverlay(captionCanvas, {
        words: useRichCaption ? words : [],
        callouts: showCallouts ? (plan.callouts ?? []) : [],
        captionStyle: useRichCaption ? plan.captionStyle : null
      }, time);
    }
    if (showCaptions && !useRichCaption) {
      const capLayer = layers.find(l => l.kind === 'caption');
      if (capLayer?.data?.cue) {
        if(brand)paintBrand(capLayer.data.cue,capLayer);
        else paintPlainCaption(captionCanvas, capLayer.data.cue, plan.captionStyle?.position ?? 'bottom');
      }
    }
  };

  const visiblePinsAt = time => (notes ?? [])
    .map((n, idx) => ({ note: n, number: idx + 1 }))
    .filter(({ note }) => !note.resolved && note.box && (Math.abs(note.time - time) <= 0.65 || note.id === focusedNoteId));

  const paintInteract = () => {
    const rect = stageBox.getBoundingClientRect();
    const cssW = Math.max(1, Math.floor(rect.width));
    const cssH = Math.max(1, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const ctx = interactCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const drawRect = (box, { stroke, fill, dashed = false, label = '', handles = false }) => {
      if (!box) return;
      const x = box.x * cssW;
      const y = box.y * cssH;
      const w = box.w * cssW;
      const hPx = box.h * cssH;
      ctx.save();
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fillRect(x, y, w, hPx);
      }
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.75;
      if (dashed) ctx.setLineDash([5, 4]);
      ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), Math.max(1, hPx - 1));
      ctx.setLineDash([]);
      if (label) {
        ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        const tw = Math.min(cssW - 10, ctx.measureText(label).width + 12);
        const lx = clamp(x, 4, Math.max(4, cssW - tw - 4));
        const ly = y > 24 ? y - 22 : y + 4;
        ctx.fillStyle = stroke;
        ctx.beginPath();
        ctx.roundRect(lx, ly, tw, 18, 4);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, lx + 6, ly + 9, tw - 10);
      }
      if (handles) {
        const hs = 8;
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.5;
        for (const [hx, hy] of [[x, y], [x + w, y], [x, y + hPx], [x + w, y + hPx]]) {
          ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
          ctx.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs);
        }
      }
      ctx.restore();
    };

    // Highlight hovered layer (skip full-frame base clip unless crop-draggable or pointing)
    if (!drag && hoveredKey && hoveredKey !== activeSelectedKey) {
      const hl = currentLayers.find(l => l.key === hoveredKey && !l.hidden);
      if (hl && hl.kind !== 'motion' && (hl.level > 1 || hl.editableText || hl.draggable)) {
        drawRect(hl.box, {
          stroke: pointMode ? '#0fa596' : 'rgba(15,165,150,0.85)',
          fill: pointMode ? 'rgba(15,165,150,0.12)' : 'rgba(15,165,150,0.06)',
          dashed: true,
          label: hl.label
        });
      }
    }

    // Selected layer frame & handles
    const sel = activeSelectedKey ? currentLayers.find(l => l.key === activeSelectedKey && !l.hidden) : null;
    if (sel && !pointMode && (!drag || drag.kind !== 'point-box')) {
      const liveBox = drag?.previewBox ?? sel.box;
      const hint = drag?.hint || (sel.kind === 'clip' && sel.draggable
        ? msg`拖动取景焦点 · ${Math.round((drag?.previewFocus?.x ?? sel.data.clip.focusX ?? 0.5) * 100)}%, ${Math.round((drag?.previewFocus?.y ?? sel.data.clip.focusY ?? 0.5) * 100)}%`
        : sel.label);
      if (sel.level > 1 || sel.draggable || sel.editableText) {
        drawRect(liveBox, {
          stroke: '#0fa596',
          fill: drag ? 'rgba(15,165,150,0.12)' : null,
          label: hint,
          handles: Boolean(sel.resizable && !sel.locked && !running)
        });
      }
    }

    // Pending point-and-say box (stays highlighted while floating popover is open!)
    if (pendingPointBox) {
      drawRect(pendingPointBox.box, {
        stroke: '#0fa596',
        fill: 'rgba(15,165,150,0.16)',
        label: pendingPointBox.label
      });
    }

    // Active drag box in point-and-say mode
    if (drag?.kind === 'point-box' && drag.box) {
      drawRect(drag.box, {
        stroke: '#0fa596',
        fill: 'rgba(15,165,150,0.18)',
        label: `${Math.round(drag.box.w * 100)}% × ${Math.round(drag.box.h * 100)}%`
      });
    }

    // Render clickable numbered pins for nearby open notes
    const pins = visiblePinsAt(currentTime);
    for (const { note, number } of pins) {
      const isFocused = note.id === focusedNoteId;
      if (isFocused) {
        drawRect(note.box, {
          stroke: '#f59e0b',
          fill: 'rgba(245,158,11,0.14)',
          label: `#${number} · ${note.text.slice(0, 18)}`
        });
      } else {
        const px = clamp((note.box.x + note.box.w) * cssW, 12, cssW - 12);
        const py = clamp(note.box.y * cssH, 12, cssH - 12);
        ctx.save();
        ctx.fillStyle = '#f59e0b';
        ctx.beginPath();
        ctx.arc(px, py, 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 10px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(number), px, py + 0.5);
        ctx.restore();
      }
    }
  };

  const toNorm = (clientX, clientY) => {
    const rect = stageBox.getBoundingClientRect();
    return {
      x: clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1),
      y: clamp((clientY - rect.top) / Math.max(1, rect.height), 0, 1),
      rect
    };
  };

  const hitCorner = (box, nx, ny, rect) => {
    const tolX = 12 / Math.max(1, rect.width);
    const tolY = 12 / Math.max(1, rect.height);
    const corners = [
      ['nw', box.x, box.y],
      ['ne', box.x + box.w, box.y],
      ['sw', box.x, box.y + box.h],
      ['se', box.x + box.w, box.y + box.h]
    ];
    for (const [id, cx, cy] of corners) {
      if (Math.abs(nx - cx) <= tolX && Math.abs(ny - cy) <= tolY) return id;
    }
    return null;
  };

  const hitPin = (clientX, clientY) => {
    const rect = stageBox.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    for (const { note } of visiblePinsAt(currentTime)) {
      if (note.id === focusedNoteId) continue;
      const cx = clamp((note.box.x + note.box.w) * rect.width, 12, rect.width - 12);
      const cy = clamp(note.box.y * rect.height, 12, rect.height - 12);
      if (Math.hypot(px - cx, py - cy) <= 13) return note;
    }
    return null;
  };

  // Position a non-blocking floating popover inside previewFrame avoiding the highlighted box
  const placePopover = (el, box) => {
    popoverHost.replaceChildren(el);
    activePopover = el;
    const fRect = frame.getBoundingClientRect();
    const sRect = stageBox.getBoundingClientRect();
    const boxLeft = (sRect.left - fRect.left) + box.x * sRect.width;
    const boxTop = (sRect.top - fRect.top) + box.y * sRect.height;
    const boxBottom = boxTop + box.h * sRect.height;
    const popW = Math.min(340, Math.max(220, fRect.width - 16));
    el.style.width = `${popW}px`;
    const popH = el.offsetHeight || 156;
    const left = clamp(boxLeft, 8, Math.max(8, fRect.width - popW - 8));
    let top = boxBottom + 8;
    if (top + popH > fRect.height - 8) {
      top = boxTop - popH - 8;
    }
    if (top < 8) {
      top = Math.max(8, fRect.height - popH - 8);
    }
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  };

  const openPointPopover = ({ box, layer }) => {
    callbacks.onPause?.();
    const row = currentRow;
    const time = round3(currentTime);
    const clip = row ? row.index + 1 : null;
    const sourceTime = row ? round3(row.clip.start + (time - row.from) * (row.clip.speed || 1)) : null;
    const layerMeta = layer
      ? { kind: layer.kind, ...(layer.id ? { id: String(layer.id) } : {}), label: layer.label, ...(layer.text ? { text: layer.text } : {}) }
      : { kind: 'region', label: msg`区域 ${Math.round(box.w * 100)}%×${Math.round(box.h * 100)}%` };

    pendingPointBox = { box, label: layer ? layer.label : layerMeta.label };
    paintInteract();

    const headText = [
      clip != null ? msg`片段 #${clip}` : null,
      formatClock(time),
      layer ? layer.label : msg`区域 ${Math.round(box.w * 100)}%×${Math.round(box.h * 100)}%`
    ].filter(Boolean).join(' · ');

    const textarea = h('textarea', {
      class: 'vs-pop-input',
      rows: 2,
      placeholder: msg('说一下这里想怎么改（Enter 直接交给 Agent，Esc 取消）')
    });

    const chips = h('div', { class: 'vs-pop-chips' }, layerQuickChips(layer).map(tag =>
      h('button', {
        type: 'button', class: 'small chip', text: tag,
        onclick: () => {
          const cur = textarea.value.trim();
          textarea.value = cur ? `${cur}；${tag}` : tag;
          textarea.focus();
        }
      })
    ));

    const submit = async dispatch => {
      const text = textarea.value.trim();
      if (!text) { textarea.focus(); return; }
      closePopover();
      await callbacks.onSubmitPointNote?.({
        clip, time, sourceTime, box, layer: layerMeta, text, dispatch
      });
    };

    textarea.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePopover(); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(true); }
    });

    const pop = h('div', { class: 'vs-stage-popover', role: 'dialog', 'aria-label': msg('指着说批注') },
      h('div', { class: 'vs-pop-head' },
        h('span', { class: 'vs-pop-badge', text: headText }),
        h('button', { type: 'button', class: 'vs-pop-close', title: msg('关闭 (Esc)'), text: '×', onclick: closePopover })
      ),
      chips,
      textarea,
      h('div', { class: 'vs-pop-actions' },
        h('button', { type: 'button', class: 'small', text: msg('保存并复制'), onclick: () => submit(false) }),
        h('button', { type: 'button', class: 'small primary', text: msg('直接交给 Agent'), onclick: () => submit(true) })
      )
    );
    placePopover(pop, box);
    textarea.focus();
  };

  const openInlineTextPopover = layer => {
    if (!layer || layer.locked || running) return;
    callbacks.onPause?.();
    if (layer.kind === 'callout') {
      const c = layer.data.callout;
      const titleInput = h('input', { type: 'text', value: c.title || '', placeholder: msg('弹卡标题') });
      const bodyInput = h('input', { type: 'text', value: c.body || '', placeholder: msg('补充正文（可选）') });
      const save = async () => {
        const title = titleInput.value.trim();
        if (!title) { titleInput.focus(); return; }
        const body = bodyInput.value.trim();
        closePopover();
        await callbacks.onSaveCalloutText?.(layer.data.index, { title, body });
      };
      const onKey = e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePopover(); }
        else if (e.key === 'Enter') { e.preventDefault(); save(); }
      };
      titleInput.addEventListener('keydown', onKey);
      bodyInput.addEventListener('keydown', onKey);
      const pop = h('div', { class: 'vs-stage-popover', role: 'dialog', 'aria-label': msg('编辑弹卡文字') },
        h('div', { class: 'vs-pop-head' },
          h('span', { class: 'vs-pop-badge', text: msg('原位编辑弹卡') }),
          h('button', { type: 'button', class: 'vs-pop-close', text: '×', onclick: closePopover })
        ),
        titleInput,
        bodyInput,
        h('div', { class: 'vs-pop-actions' },
          h('button', { type: 'button', class: 'small', text: msg('取消'), onclick: closePopover }),
          h('button', { type: 'button', class: 'small primary', text: msg('保存'), onclick: save })
        )
      );
      placePopover(pop, layer.box);
      titleInput.focus();
      titleInput.select();
      return;
    }
    if (layer.kind === 'webMotion') {
      const wm = layer.data.asset?.webMotion;
      if (!wm || wm.template === 'custom_html') return;
      const titleInput = h('input', { type: 'text', value: wm.title || '', placeholder: msg('主标题') });
      const subInput = h('input', { type: 'text', value: wm.subtitle || '', placeholder: msg('副标题（可选）') });
      const save = async () => {
        const title = titleInput.value.trim();
        if (!title) { titleInput.focus(); return; }
        const subtitle = subInput.value.trim();
        closePopover();
        await callbacks.onSaveWebMotionText?.(layer.clipIndex, { ...wm, title, subtitle });
      };
      const onKey = e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePopover(); }
        else if (e.key === 'Enter') { e.preventDefault(); save(); }
      };
      titleInput.addEventListener('keydown', onKey);
      subInput.addEventListener('keydown', onKey);
      const pop = h('div', { class: 'vs-stage-popover', role: 'dialog', 'aria-label': msg('编辑动效标题') },
        h('div', { class: 'vs-pop-head' },
          h('span', { class: 'vs-pop-badge', text: msg('原位修改 HTML 动效标题') }),
          h('button', { type: 'button', class: 'vs-pop-close', text: '×', onclick: closePopover })
        ),
        titleInput,
        subInput,
        h('div', { class: 'vs-pop-actions' },
          h('button', { type: 'button', class: 'small', text: msg('取消'), onclick: closePopover }),
          h('button', { type: 'button', class: 'small primary', text: msg('重新渲染替换'), onclick: save })
        )
      );
      placePopover(pop, { x: 0.2, y: 0.35, w: 0.6, h: 0.25 });
      titleInput.focus();
      titleInput.select();
    }
  };

  interactCanvas.addEventListener('pointerdown', e => {
    if (e.button !== 0 || running) return;
    closePopover();

    // Clicking a numbered pin jumps/focuses that note
    if (!pointMode) {
      const pin = hitPin(e.clientX, e.clientY);
      if (pin) {
        callbacks.onFocusNote?.(pin);
        return;
      }
    }

    const { x: nx, y: ny, rect } = toNorm(e.clientX, e.clientY);
    interactCanvas.setPointerCapture(e.pointerId);

    if (pointMode) {
      const hitLayer = hitTestStageLayer(currentLayers, nx, ny, { includeBase: false });
      drag = {
        kind: 'point-box',
        x0: nx, y0: ny,
        moved: false,
        hitLayer,
        box: { x: nx, y: ny, w: 0.01, h: 0.01 }
      };
      paintInteract();
      return;
    }

    // Check resize corner on currently selected resizable layer first
    const curSel = activeSelectedKey ? currentLayers.find(l => l.key === activeSelectedKey && !l.hidden) : null;
    if (curSel?.resizable && !curSel.locked) {
      const corner = hitCorner(curSel.box, nx, ny, rect);
      if (corner) {
        drag = {
          kind: 'resize',
          layer: curSel,
          corner,
          x0: nx, y0: ny,
          origBox: { ...curSel.box },
          previewBox: { ...curSel.box }
        };
        paintInteract();
        return;
      }
    }

    const hit = hitTestStageLayer(currentLayers, nx, ny, { includeBase: true });
    if (!hit) return;
    activeSelectedKey = hit.key;
    callbacks.onSelectLayer?.(hit);

    if (hit.draggable && !hit.locked) {
      if (hit.kind === 'clip') {
        drag = {
          kind: 'crop-focus',
          layer: hit,
          x0: nx, y0: ny,
          moved: false,
          origFocus: { x: hit.data.clip.focusX ?? 0.5, y: hit.data.clip.focusY ?? 0.5 },
          previewFocus: { x: hit.data.clip.focusX ?? 0.5, y: hit.data.clip.focusY ?? 0.5 }
        };
      } else {
        drag = {
          kind: 'move',
          layer: hit,
          x0: nx, y0: ny,
          moved: false,
          origBox: { ...hit.box },
          previewBox: { ...hit.box }
        };
      }
    }
    paintInteract();
  });

  interactCanvas.addEventListener('pointermove', e => {
    const { x: nx, y: ny, rect } = toNorm(e.clientX, e.clientY);
    if (!drag) {
      if (pointMode) {
        const hit = hitTestStageLayer(currentLayers, nx, ny, { includeBase: false });
        hoveredKey = hit?.key ?? null;
        interactCanvas.dataset.cursor = 'crosshair';
        paintInteract();
        return;
      }
      const curSel = activeSelectedKey ? currentLayers.find(l => l.key === activeSelectedKey && !l.hidden) : null;
      if (curSel?.resizable && !curSel.locked && hitCorner(curSel.box, nx, ny, rect)) {
        interactCanvas.dataset.cursor = 'nwse-resize';
        return;
      }
      const hit = hitTestStageLayer(currentLayers, nx, ny, { includeBase: true });
      const nextHover = hit?.key ?? null;
      interactCanvas.dataset.cursor = hit?.draggable && !hit.locked ? 'move' : (hit && hit.level > 1 ? 'pointer' : '');
      if (nextHover !== hoveredKey) {
        hoveredKey = nextHover;
        paintInteract();
      }
      return;
    }

    const dx = nx - drag.x0;
    const dy = ny - drag.y0;

    if (drag.kind === 'point-box') {
      if (Math.hypot(dx, dy) > 0.02) drag.moved = true;
      const x = Math.min(drag.x0, nx);
      const y = Math.min(drag.y0, ny);
      const w = Math.max(0.01, Math.abs(nx - drag.x0));
      const hVal = Math.max(0.01, Math.abs(ny - drag.y0));
      drag.box = { x: round3(x), y: round3(y), w: round3(Math.min(w, 1 - x)), h: round3(Math.min(hVal, 1 - y)) };
      paintInteract();
      return;
    }

    if (drag.kind === 'crop-focus') {
      if (Math.hypot(dx, dy) > 0.008) drag.moved = true;
      drag.previewFocus = {
        x: round3(clamp(drag.origFocus.x - dx, 0, 1)),
        y: round3(clamp(drag.origFocus.y - dy, 0, 1))
      };
      applyBaseFraming(currentRow, drag.previewFocus);
      paintInteract();
      return;
    }

    if (drag.kind === 'move') {
      if (Math.hypot(dx, dy) > 0.008) drag.moved = true;
      const b = drag.origBox;
      const nextX = round3(clamp(b.x + dx, 0, 1 - b.w));
      const nextY = round3(clamp(b.y + dy, 0, 1 - b.h));
      drag.previewBox = { x: nextX, y: nextY, w: b.w, h: b.h };
      if (drag.layer.kind === 'callout') {
        const snap = nearestAnchor(nextX + b.w / 2, nextY + b.h / 2);
        drag.snapAnchor = snap;
        drag.hint = msg`松手吸附：${ANCHOR_LABELS[snap]}`;
      } else if (drag.layer.kind === 'caption') {
        const pos = nearestCaptionPosition(nextY + b.h / 2);
        drag.snapPos = pos;
        drag.hint = msg`松手吸附：${POS_LABELS[pos]}`;
      } else {
        drag.hint = `${Math.round(nextX * 100)}%, ${Math.round(nextY * 100)}%`;
        syncMediaOverlays(currentLayers, new Map([[drag.layer.key, drag.previewBox]]));
      }
      paintInteract();
      return;
    }

    if (drag.kind === 'resize') {
      const b = drag.origBox;
      let left = b.x, top = b.y, right = b.x + b.w, bottom = b.y + b.h;
      if (drag.corner.includes('w')) left = clamp(nx, 0, right - 0.08);
      if (drag.corner.includes('e')) right = clamp(nx, left + 0.08, 1);
      if (drag.corner.includes('n')) top = clamp(ny, 0, bottom - 0.08);
      if (drag.corner.includes('s')) bottom = clamp(ny, top + 0.08, 1);
      drag.previewBox = {
        x: round3(left),
        y: round3(top),
        w: round3(clamp(right - left, 0.08, 0.95)),
        h: round3(clamp(bottom - top, 0.08, 0.95))
      };
      drag.hint = `${Math.round(drag.previewBox.w * 100)}% × ${Math.round(drag.previewBox.h * 100)}%`;
      syncMediaOverlays(currentLayers, new Map([[drag.layer.key, drag.previewBox]]));
      paintInteract();
    }
  });

  const finishDrag = () => {
    if (!drag) return;
    const d = drag;
    drag = null;

    if (d.kind === 'point-box') {
      if (!d.moved && d.hitLayer) {
        openPointPopover({ box: d.hitLayer.box, layer: d.hitLayer });
      } else {
        const box = d.moved
          ? d.box
          : { x: round3(clamp(d.x0 - 0.05, 0, 0.9)), y: round3(clamp(d.y0 - 0.05, 0, 0.9)), w: 0.1, h: 0.1 };
        const centerLayer = d.moved ? null : d.hitLayer;
        openPointPopover({ box, layer: centerLayer });
      }
      return;
    }

    if (d.kind === 'crop-focus' && d.moved) {
      callbacks.onCommitCropFocus?.(d.layer.clipIndex, d.previewFocus.x, d.previewFocus.y);
      return;
    }

    if (d.kind === 'move' && d.moved) {
      if (d.layer.kind === 'picture') {
        callbacks.onCommitPictureRect?.(d.layer.clipIndex, d.previewBox);
      } else if (d.layer.kind === 'layer') {
        const b = d.previewBox;
        callbacks.onCommitLayer?.(d.layer.id, {
          x: round3(b.x + b.w / 2),
          y: round3(b.y + b.h / 2)
        });
      } else if (d.layer.kind === 'callout' && d.snapAnchor && d.snapAnchor !== d.layer.data.callout.anchor) {
        callbacks.onCommitCalloutAnchor?.(d.layer.data.index, d.snapAnchor);
      } else if (d.layer.kind === 'caption' && d.snapPos && d.snapPos !== d.layer.data.position) {
        callbacks.onCommitCaptionPosition?.(d.snapPos);
      }
      paintInteract();
      return;
    }

    if (d.kind === 'resize') {
      const b = d.previewBox;
      if (d.layer.kind === 'picture') {
        callbacks.onCommitPictureRect?.(d.layer.clipIndex, b);
      } else if (d.layer.kind === 'layer') {
        callbacks.onCommitLayer?.(d.layer.id, {
          x: round3(b.x + b.w / 2),
          y: round3(b.y + b.h / 2),
          scale: round3(clamp(b.w, 0.08, 1))
        });
      }
      paintInteract();
    }
  };

  interactCanvas.addEventListener('pointerup', finishDrag);
  interactCanvas.addEventListener('pointercancel', () => { drag = null; paintInteract(); });
  interactCanvas.addEventListener('pointerleave', () => {
    if (!drag && hoveredKey) { hoveredKey = null; paintInteract(); }
  });

  interactCanvas.addEventListener('dblclick', e => {
    if (pointMode || running) return;
    const { x: nx, y: ny } = toNorm(e.clientX, e.clientY);
    const hit = hitTestStageLayer(currentLayers, nx, ny, { includeBase: true });
    if (!hit) return;
    if (hit.kind === 'callout' || hit.kind === 'webMotion') {
      openInlineTextPopover(hit);
    } else if (hit.kind === 'caption') {
      callbacks.onEditCaption?.(hit);
    }
  });

  const applyStagePreviewFx = (time, row, { prevRow = null, playing = false } = {}) => {
    comparePill.hidden = !bypassFx;
    stageBox.dataset.compareOriginal = bypassFx ? '1' : '0';
    if (bypassFx) {
      primaryLayer.style.transform = '';
      primaryLayer.style.opacity = '1';
      primaryLayer.style.filter = '';
      primaryLayer.style.clipPath = '';
      transOutLayer.hidden = true;
      if (!transOutVideo.paused) transOutVideo.pause();
      fxGradeTint.hidden = true;
      fxVignette.hidden = true;
      fxScanlines.hidden = true;
      fxFlash.hidden = true;
      fxLetterboxTop.hidden = true;
      fxLetterboxBot.hidden = true;
      overlayHost.hidden = true;
      captionCanvas.hidden = true;
      stageBox.dataset.fxGrade = 'bypass';
      stageBox.dataset.fxCamera = 'bypass';
      stageBox.dataset.fxTransition = 'none';
      stageBox.dataset.fxVfx = 'bypass';
      stageBox.dataset.fxSpeedCurve = 'none';
      return;
    }
    overlayHost.hidden = false;
    captionCanvas.hidden = false;
    const fx = evaluateStageEffects({ plan, row, prevRow, playhead: time, playing });
    primaryLayer.style.transform = fx.primaryTransform;
    primaryLayer.style.opacity = String(fx.primaryOpacity);
    primaryLayer.style.filter = fx.primaryFilter;
    primaryLayer.style.clipPath = fx.primaryClipPath;

    const tr = fx.transition;
    if (tr && prevRow?.asset && prevRow?.clip) {
      transOutLayer.hidden = false;
      transOutLayer.classList.toggle('is-on-top', Boolean(tr.outgoingOnTop));
      const pDur = Math.max(0.04, Number(prevRow.duration) || 1);
      const pLocal = clamp(time - (Number(prevRow.from) || 0), 0, pDur);
      const pCam = evaluateClipCamera(prevRow.clip, pLocal, pDur);
      const pParts = [];
      if (tr.outgoing.transform) pParts.push(tr.outgoing.transform);
      if (Math.abs(pCam.x) > 0.0001 || Math.abs(pCam.y) > 0.0001) pParts.push(`translate3d(${round2(pCam.x * 100)}%, ${round2(pCam.y * 100)}%, 0)`);
      if (Math.abs(pCam.scale - 1) > 0.001) pParts.push(`scale(${pCam.scale})`);
      if (Math.abs(pCam.rotate) > 0.01) pParts.push(`rotate(${pCam.rotate}deg)`);
      transOutLayer.style.transform = pParts.join(' ');
      transOutLayer.style.opacity = String(clamp(pCam.opacity * tr.outgoing.opacity, 0, 1));
      transOutLayer.style.clipPath = tr.outgoing.clipPath;
      transOutLayer.style.filter = [fx.gradeFilter, tr.outgoing.filter].filter(Boolean).join(' ');

      const pFit = prevRow.clip.fit ?? 'pad';
      const pFx = prevRow.clip.focusX ?? 0.5;
      const pFy = prevRow.clip.focusY ?? 0.5;
      for (const el of [transOutVideo, transOutImg]) {
        el.classList.toggle('is-fit-crop', pFit === 'crop');
        el.classList.toggle('is-fit-pad', pFit !== 'crop');
        el.style.objectPosition = `${round2(pFx * 100)}% ${round2(pFy * 100)}%`;
      }
      const pUrl = url(prevRow.clip.id);
      if (prevRow.asset.kind === 'video') {
        transOutImg.hidden = true;
        transOutVideo.hidden = false;
        const pPb = evaluateClipPlayback(prevRow.clip, pLocal);
        if (transOutVideo.dataset.clipKey !== prevRow.clip.id) {
          transOutVideo.dataset.clipKey = prevRow.clip.id;
          transOutVideo.src = pUrl;
        }
        transOutVideo.playbackRate = clamp(pPb.instantSpeed, 0.25, 4);
        if (transOutVideo.readyState >= 1) {
          const cap = Number.isFinite(transOutVideo.duration) && transOutVideo.duration > 0 ? Math.max(0, transOutVideo.duration - 0.02) : pPb.sourceTime;
          const targetT = Math.min(pPb.sourceTime, cap);
          if (!playing || Math.abs(transOutVideo.currentTime - targetT) > 0.18) {
            try { transOutVideo.currentTime = targetT; } catch {}
          }
        }
        if (playing && transOutVideo.paused) transOutVideo.play().catch(() => {});
        else if (!playing && !transOutVideo.paused) transOutVideo.pause();
      } else {
        transOutVideo.pause();
        transOutVideo.hidden = true;
        transOutImg.hidden = false;
        if (transOutImg.dataset.clipKey !== prevRow.clip.id) {
          transOutImg.dataset.clipKey = prevRow.clip.id;
          transOutImg.src = pUrl;
        }
      }
    } else {
      transOutLayer.hidden = true;
      if (!transOutVideo.paused) transOutVideo.pause();
    }

    if (fx.gradeTint) {
      fxGradeTint.hidden = false;
      fxGradeTint.style.background = fx.gradeTint;
    } else {
      fxGradeTint.hidden = true;
    }

    if (fx.vignette > 0.01) {
      fxVignette.hidden = false;
      fxVignette.style.opacity = String(fx.vignette);
    } else {
      fxVignette.hidden = true;
    }

    if (fx.scanlines > 0.01 || fx.chromatic > 0.01) {
      fxScanlines.hidden = false;
      fxScanlines.classList.toggle('has-scanlines', fx.scanlines > 0.01);
      fxScanlines.classList.toggle('has-chromatic', fx.chromatic > 0.01);
      fxScanlines.style.opacity = String(clamp(Math.max(fx.scanlines, fx.chromatic), 0.15, 0.95));
    } else {
      fxScanlines.hidden = true;
    }

    if (fx.flashOpacity > 0.01 && fx.flashColor) {
      fxFlash.hidden = false;
      fxFlash.style.backgroundColor = fx.flashColor;
      fxFlash.style.opacity = String(fx.flashOpacity);
    } else {
      fxFlash.hidden = true;
    }

    if (fx.letterboxPct > 0.1) {
      fxLetterboxTop.hidden = false;
      fxLetterboxBot.hidden = false;
      fxLetterboxTop.style.height = `${fx.letterboxPct}%`;
      fxLetterboxBot.style.height = `${fx.letterboxPct}%`;
    } else {
      fxLetterboxTop.hidden = true;
      fxLetterboxBot.hidden = true;
    }

    stageBox.dataset.fxGrade = fx.gradeName;
    stageBox.dataset.fxCamera = fx.camera.active ? (row?.clip?.cameraMotion || 'keyframes') : 'none';
    stageBox.dataset.fxTransition = tr ? tr.type : 'none';
    stageBox.dataset.fxVfx = fx.vfx.activeTypes.join(',') || 'none';
    stageBox.dataset.fxSpeedCurve = row?.clip?.speedCurve?.preset || (row?.clip?.speedCurve?.points?.length ? 'custom' : 'none');
  };

  const sync = (time, row, opts = {}) => {
    currentTime = time;
    currentRow = row;
    currentLayers = collectStageLayers({ plan, assets, row, time, cues: currentCues, hiddenKinds });
    applyBaseFraming(row);
    applyStagePreviewFx(time, row, opts);
    syncChromaBackdrop(time, row);
    syncMediaOverlays(currentLayers);
    paintCaptionsAndCallouts(time, currentLayers);
    paintInteract();
    callbacks.onLayersChange?.(currentLayers);
  };

  const setCues = nextCues => {
    currentCues = Array.isArray(nextCues) ? nextCues : [];
    words = currentCues.length
      ? markEmphasisWords(estimateWordsFromCues(currentCues), plan.captionStyle?.emphasisWords)
      : [];
    currentLayers = collectStageLayers({ plan, assets, row: currentRow, time: currentTime, cues: currentCues, hiddenKinds });
    paintCaptionsAndCallouts(currentTime, currentLayers);
    paintInteract();
    callbacks.onLayersChange?.(currentLayers);
  };

  const ro = new ResizeObserver(() => {
    sizeStageBox();
    paintChromaKeyFrame();
    paintCaptionsAndCallouts(currentTime, currentLayers);
    paintInteract();
  });
  ro.observe(frame);
  sizeStageBox();

  return {
    sync,
    setCues,
    setCompareOriginal: enabled => {
      bypassFx = Boolean(enabled);
      applyStagePreviewFx(currentTime, currentRow);
    },
    pause: () => {
      if (!transOutVideo.paused) transOutVideo.pause();
      if (!keyBgVideo.paused) keyBgVideo.pause();
    },
    setSelectedLayerKey: key => { activeSelectedKey = key; paintInteract(); },
    closePopover,
    getLayers: () => currentLayers,
    destroy: () => {
      destroyed = true;
      for(const node of overlayDomMap.values())node.monitor?.dispose();
      overlayDomMap.clear();
      stopKeyLoop();
      stageVideo.removeEventListener('loadeddata', onStageFrameReady);
      stageVideo.removeEventListener('seeked', onStageFrameReady);
      stageVideo.removeEventListener('play', onStageFrameReady);
      stageImg.removeEventListener('load', onStageFrameReady);
      stageVideo.classList.remove('is-key-source');
      stageImg.classList.remove('is-key-source');
      keyBgVideo.pause();
      transOutVideo.pause();
      ro.disconnect();
      closePopover();
      stageBox.remove();
      popoverHost.remove();
    }
  };
}
