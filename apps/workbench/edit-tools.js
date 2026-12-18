import { msg } from './i18n.js';
import { h, toast } from './dom.js';
import { formatClock } from './studio-timeline.js';

const round3 = n => Math.round(n * 1000) / 1000;
const round2 = n => Math.round(n * 100) / 100;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function formatNoteReference(note, projectTitle = '') {
  const parts = [];
  if (projectTitle) parts.push(projectTitle);
  if (note.clip != null) parts.push(msg`片段 #${note.clip}`);
  const span = note.endTime != null && note.endTime > note.time
    ? `${formatClock(note.time)}–${formatClock(note.endTime)}`
    : `${formatClock(note.time)} (${round2(note.time)}s)`;
  parts.push(span);
  if (note.sourceTime != null) parts.push(msg`原片 ${round2(note.sourceTime)}s`);
  if (note.layer?.label) parts.push(msg`图层 ${note.layer.label}`);
  if (note.box) {
    const p = v => `${Math.round(v * 100)}%`;
    parts.push(msg`画面区域 x=${p(note.box.x)} y=${p(note.box.y)} w=${p(note.box.w)} h=${p(note.box.h)}`);
  }
  return `[${parts.join(' · ')}]\n${note.text}`;
}

export function retimeBounds(plan, assets) {
  const clips = plan?.clips ?? [];
  let minFactor = 0.25;
  let maxFactor = 4;
  let unlockedCount = 0;
  let lockedCount = 0;
  let lockedDur = 0;
  let unlockedDur = 0;
  for (const c of clips) {
    const dur = (c.end - c.start) / (c.speed || 1);
    if (c.locked) {
      lockedCount++;
      lockedDur += dur;
      continue;
    }
    unlockedCount++;
    unlockedDur += dur;
    const item = assets.find(a => a.id === c.id);
    if (item?.kind === 'image') {
      const curLen = c.end - c.start;
      minFactor = Math.max(minFactor, curLen / 3600);
      maxFactor = Math.min(maxFactor, curLen / 0.04);
    } else {
      const spd = c.speed || 1;
      minFactor = Math.max(minFactor, 0.5 / spd);
      maxFactor = Math.min(maxFactor, 2 / spd);
    }
  }
  const valid = unlockedCount > 0 && minFactor <= maxFactor + 1e-6;
  return {
    valid,
    minFactor: Math.ceil(minFactor * 1000) / 1000,
    maxFactor: Math.floor(maxFactor * 1000) / 1000,
    unlockedCount,
    lockedCount,
    lockedDur,
    unlockedDur,
    estimateDuration: factor => round2(lockedDur + unlockedDur / factor)
  };
}

export function copyClipAttrs(clip, asset) {
  return {
    kind: asset?.kind ?? 'video',
    hasAudio: Boolean(asset?.hasAudio),
    fit: clip.fit ?? 'pad',
    focusX: clip.focusX ?? 0.5,
    focusY: clip.focusY ?? 0.5,
    speed: clip.speed ?? 1,
    volume: clip.volume ?? 1,
    fadeIn: clip.fadeIn ?? 0,
    fadeOut: clip.fadeOut ?? 0,
    fx: clip.fx ? structuredClone(clip.fx) : null
  };
}

export function openSlipDialog({ clip, clipIndex, asset, url, onApply }) {
  return new Promise(resolve => {
    const duration = asset?.duration ?? clip.end;
    const winLen = round3(clip.end - clip.start);
    const maxStart = round3(Math.max(0, duration - winLen));
    let curStart = clamp(clip.start, 0, maxStart);
    let playing = false;
    let raf = 0;

    const dialog = h('dialog', { class: 'vs-tool-dialog' });
    const video = h('video', {
      class: 'vs-slip-video',
      src: url(clip.id),
      preload: 'metadata',
      playsInline: true
    });
    const readout = h('div', { class: 'vs-slip-readout mono small' });
    const winBar = h('div', { class: 'vs-slip-window' });
    const headLine = h('div', { class: 'vs-slip-playhead' });
    const rail = h('div', { class: 'vs-slip-rail', role: 'slider', tabindex: 0, 'aria-label': msg('滑窗重选区间') }, winBar, headLine);
    const playBtn = h('button', { type: 'button', class: 'small', text: msg('试播区间 (Space)') });
    const applyBtn = h('button', { type: 'button', class: 'primary', text: msg('应用滑窗') });
    const cancelBtn = h('button', { type: 'button', text: msg('取消') });

    const syncUI = (seekVideo = true) => {
      const end = round3(Math.min(duration, curStart + winLen));
      const leftPct = duration > 0 ? (curStart / duration) * 100 : 0;
      const widthPct = duration > 0 ? Math.max(2, (winLen / duration) * 100) : 100;
      winBar.style.left = `${leftPct}%`;
      winBar.style.width = `${widthPct}%`;
      headLine.style.left = `${duration > 0 ? (clamp(video.currentTime || curStart, 0, duration) / duration) * 100 : leftPct}%`;
      readout.textContent = msg`原片 ${formatClock(curStart)} – ${formatClock(end)}（保留时长 ${round2(winLen / (clip.speed || 1))}s / 原片共 ${formatClock(duration)}）`;
      applyBtn.disabled = Math.abs(curStart - clip.start) < 0.005;
      if (seekVideo && video.readyState >= 1) {
        try { video.currentTime = curStart; } catch {}
      }
    };

    const stopPlay = () => {
      playing = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      video.pause();
      playBtn.textContent = msg('试播区间 (Space)');
    };

    const togglePlay = () => {
      if (playing) { stopPlay(); return; }
      playing = true;
      playBtn.textContent = msg('暂停试播');
      try { video.currentTime = curStart; } catch {}
      video.playbackRate = clip.speed || 1;
      video.play().catch(() => stopPlay());
      const tick = () => {
        if (!playing || !dialog.isConnected) { stopPlay(); return; }
        const end = curStart + winLen;
        if (video.currentTime >= end - 0.02) {
          try { video.currentTime = curStart; } catch {}
        }
        headLine.style.left = `${duration > 0 ? (clamp(video.currentTime, 0, duration) / duration) * 100 : 0}%`;
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    };

    video.onloadedmetadata = () => syncUI(true);
    playBtn.onclick = togglePlay;

    let dragging = null;
    rail.addEventListener('pointerdown', e => {
      if (e.button !== 0 || maxStart <= 0) return;
      stopPlay();
      rail.setPointerCapture(e.pointerId);
      const rect = rail.getBoundingClientRect();
      const clickSec = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1) * duration;
      const inside = clickSec >= curStart && clickSec <= curStart + winLen;
      dragging = { startX: e.clientX, baseStart: inside ? curStart : clamp(clickSec - winLen / 2, 0, maxStart) };
      curStart = round3(dragging.baseStart);
      syncUI(true);
    });
    rail.addEventListener('pointermove', e => {
      if (!dragging) return;
      const rect = rail.getBoundingClientRect();
      const dt = ((e.clientX - dragging.startX) / Math.max(1, rect.width)) * duration;
      curStart = round3(clamp(dragging.baseStart + dt, 0, maxStart));
      syncUI(true);
    });
    const endDrag = () => { dragging = null; };
    rail.addEventListener('pointerup', endDrag);
    rail.addEventListener('pointercancel', endDrag);

    const stepBy = delta => {
      stopPlay();
      curStart = round3(clamp(curStart + delta, 0, maxStart));
      syncUI(true);
    };

    const onKey = e => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepBy(e.shiftKey ? -1 : -1 / 30); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepBy(e.shiftKey ? 1 : 1 / 30); }
      else if (e.key === ' ') { e.preventDefault(); togglePlay(); }
      else if (e.key === 'Enter' && !applyBtn.disabled) { e.preventDefault(); applyBtn.click(); }
    };
    dialog.addEventListener('keydown', onKey);

    let done = false;
    cancelBtn.onclick = () => dialog.close();
    applyBtn.onclick = async () => {
      stopPlay();
      done = true;
      const next = curStart;
      dialog.close();
      await onApply?.(next);
      resolve(next);
    };
    dialog.addEventListener('close', () => {
      stopPlay();
      dialog.remove();
      if (!done) resolve(null);
    });

    const stepBar = h('div', { class: 'vs-slip-controls' },
      playBtn,
      h('button', { type: 'button', class: 'small', text: '−1s', onclick: () => stepBy(-1) }),
      h('button', { type: 'button', class: 'small', text: msg('−1帧'), onclick: () => stepBy(-1 / 30) }),
      h('button', { type: 'button', class: 'small', text: msg('+1帧'), onclick: () => stepBy(1 / 30) }),
      h('button', { type: 'button', class: 'small', text: '+1s', onclick: () => stepBy(1) })
    );

    dialog.append(
      h('div', { class: 'stack' },
        h('h2', { text: msg`滑窗重选 · 第 ${clipIndex + 1} 段（${asset?.name || ''}）` }),
        h('p', { class: 'muted small', text: msg('拖动窗口或用方向键（Shift 按秒）在原片内左右平移取景区间，时间线位置与时长保持不变。') }),
        video,
        rail,
        readout,
        stepBar,
        h('div', { class: 'dialog-actions' }, cancelBtn, applyBtn)
      )
    );

    document.body.append(dialog);
    syncUI(false);
    dialog.showModal();
  });
}

export function openRetimeDialog({ plan, assets, total, onApply }) {
  return new Promise(resolve => {
    const info = retimeBounds(plan, assets);
    if (!info.valid) {
      toast(msg('没有可变速的未锁定片段'));
      resolve(null);
      return;
    }
    const dialog = h('dialog', { class: 'vs-tool-dialog' });
    let factor = 1;
    const factorInput = h('input', {
      type: 'number', step: 0.05, min: info.minFactor, max: info.maxFactor, value: '1'
    });
    const targetInput = h('input', {
      type: 'number', step: 0.5, min: round2(info.estimateDuration(info.maxFactor)), max: round2(info.estimateDuration(info.minFactor)),
      value: String(round2(total))
    });
    const preview = h('p', { class: 'small mono' });
    const applyBtn = h('button', { type: 'button', class: 'primary', text: msg('应用变速') });
    const cancelBtn = h('button', { type: 'button', text: msg('取消') });

    const presets = [0.8, 0.9, 1.1, 1.25, 1.5];
    const chipRow = h('div', { class: 'row' }, presets.map(v => {
      const disabled = v < info.minFactor || v > info.maxFactor;
      return h('button', {
        type: 'button', class: 'small chip', text: `${v}x`, disabled,
        onclick: () => { factor = v; factorInput.value = String(v); sync(true); }
      });
    }));

    const sync = (updateTarget = true) => {
      const ok = Number.isFinite(factor) && factor >= info.minFactor && factor <= info.maxFactor;
      const nextDur = ok ? info.estimateDuration(factor) : total;
      if (updateTarget && ok) targetInput.value = String(nextDur);
      const lockedNote = info.lockedCount ? msg`（已跳过 ${info.lockedCount} 段锁定片段）` : '';
      preview.textContent = ok
        ? msg`预计总时长：${round2(total)} 秒 → ${nextDur} 秒${lockedNote}`
        : msg`允许倍率范围：${info.minFactor}x – ${info.maxFactor}x`;
      applyBtn.disabled = !ok || Math.abs(factor - 1) < 0.005;
    };

    factorInput.oninput = () => { factor = Number(factorInput.value); sync(true); };
    targetInput.oninput = () => {
      const targetSec = Number(targetInput.value);
      if (Number.isFinite(targetSec) && targetSec > info.lockedDur + 0.04) {
        factor = round3(info.unlockedDur / (targetSec - info.lockedDur));
        factorInput.value = String(factor);
      } else {
        factor = NaN;
      }
      sync(false);
    };

    let done = false;
    cancelBtn.onclick = () => dialog.close();
    applyBtn.onclick = async () => {
      done = true;
      const next = round3(factor);
      dialog.close();
      await onApply?.(next);
      resolve(next);
    };
    dialog.addEventListener('close', () => { dialog.remove(); if (!done) resolve(null); });

    dialog.append(
      h('div', { class: 'stack' },
        h('h2', { text: msg('全片等比变速') }),
        h('p', { class: 'muted small', text: msg`统一缩放全部未锁定片段的速度，一次提交可单步撤销。当前允许 ${info.minFactor}x – ${info.maxFactor}x。` }),
        chipRow,
        h('div', { class: 'vs-retime-grid' },
          h('label', { class: 'field' }, h('span', { text: msg('倍率 / x') }), factorInput),
          h('label', { class: 'field' }, h('span', { text: msg('目标总时长 / 秒') }), targetInput)
        ),
        preview,
        h('div', { class: 'dialog-actions' }, cancelBtn, applyBtn)
      )
    );
    document.body.append(dialog);
    sync(true);
    dialog.showModal();
  });
}

export function openPasteAttrsDialog({ source, targetIndex, targetAsset, onApply }) {
  return new Promise(resolve => {
    if (!source) {
      toast(msg('请先复制某个片段的属性'));
      resolve(null);
      return;
    }
    const isVideo = targetAsset?.kind === 'video';
    const hasAudio = Boolean(targetAsset?.hasAudio && source.hasAudio);
    const items = [
      ['framing', msg('画面适配与裁切焦点'), true],
      ...(isVideo ? [['speed', msg`播放速度 (${source.speed}x)`, true]] : []),
      ...(hasAudio ? [['audio', msg`原声音量与淡入淡出 (${Math.round(source.volume * 100)}%)`, true]] : []),
      ...(source.fx ? [['fx', msg('画面修复效果 (fx)'), false]] : [])
    ];
    const checks = new Map();
    const dialog = h('dialog', { class: 'vs-tool-dialog' });
    const applyBtn = h('button', { type: 'button', class: 'primary', text: msg`粘贴到第 ${targetIndex + 1} 段` });
    const cancelBtn = h('button', { type: 'button', text: msg('取消') });

    const list = h('div', { class: 'stack' }, items.map(([key, label, def]) => {
      const box = h('input', { type: 'checkbox', checked: def });
      checks.set(key, box);
      return h('label', { class: 'vs-check-row' }, box, h('span', { text: label }));
    }));

    let done = false;
    cancelBtn.onclick = () => dialog.close();
    applyBtn.onclick = async () => {
      const patch = {};
      if (checks.get('framing')?.checked) {
        patch.fit = source.fit;
        if (source.fit === 'crop') { patch.focusX = source.focusX; patch.focusY = source.focusY; }
      }
      if (checks.get('speed')?.checked) patch.speed = source.speed;
      if (checks.get('audio')?.checked) {
        patch.volume = source.volume;
        patch.fadeIn = source.fadeIn;
        patch.fadeOut = source.fadeOut;
      }
      if (checks.get('fx')?.checked && source.fx) patch.fx = structuredClone(source.fx);
      if (!Object.keys(patch).length) { toast(msg('请至少勾选一项属性')); return; }
      done = true;
      dialog.close();
      await onApply?.(patch);
      resolve(patch);
    };
    dialog.addEventListener('close', () => { dialog.remove(); if (!done) resolve(null); });

    dialog.append(
      h('div', { class: 'stack' },
        h('h2', { text: msg('选择性粘贴属性') }),
        h('p', { class: 'muted small', text: msg`勾选要应用到第 ${targetIndex + 1} 段（${targetAsset?.name || ''}）的属性：` }),
        list,
        h('div', { class: 'dialog-actions' }, cancelBtn, applyBtn)
      )
    );
    document.body.append(dialog);
    dialog.showModal();
  });
}

export function attachPointOverlay({ frame, active, highlightNote, getContext, onCapture }) {
  const canvas = h('canvas', { class: 'vs-point-canvas' + (active ? ' is-picking' : '') });
  frame.append(canvas);

  let drag = null;

  const mediaRect = () => {
    const fRect = frame.getBoundingClientRect();
    const media = frame.querySelector('video:not([hidden]), img:not([hidden])');
    if (!media) return { left: 0, top: 0, width: Math.max(1, fRect.width), height: Math.max(1, fRect.height), fRect };
    const mRect = media.getBoundingClientRect();
    const natW = media.videoWidth || media.naturalWidth || 0;
    const natH = media.videoHeight || media.naturalHeight || 0;
    let left = mRect.left - fRect.left;
    let top = mRect.top - fRect.top;
    let width = Math.max(1, mRect.width);
    let height = Math.max(1, mRect.height);
    if (natW > 0 && natH > 0 && width > 0 && height > 0) {
      const mediaAr = natW / natH;
      const boxAr = width / height;
      if (mediaAr > boxAr) {
        const fittedH = width / mediaAr;
        top += (height - fittedH) / 2;
        height = fittedH;
      } else {
        const fittedW = height * mediaAr;
        left += (width - fittedW) / 2;
        width = fittedW;
      }
    }
    return { left, top, width, height, fRect };
  };

  const paint = () => {
    const fRect = frame.getBoundingClientRect();
    const cssW = Math.max(1, Math.floor(fRect.width));
    const cssH = Math.max(1, Math.floor(fRect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
      canvas.width = cssW * dpr;
      canvas.height = cssH * dpr;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const drawBox = (box, color, fill, label) => {
      if (!box) return;
      const m = mediaRect();
      const x = m.left + box.x * m.width;
      const y = m.top + box.y * m.height;
      const w = box.w * m.width;
      const hPx = box.h * m.height;
      ctx.fillStyle = fill;
      ctx.fillRect(x, y, w, hPx);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), Math.max(1, hPx - 1));
      if (label) {
        ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        const tw = Math.min(cssW - 12, ctx.measureText(label).width + 12);
        const ly = y > 24 ? y - 22 : y + 4;
        ctx.fillStyle = color;
        ctx.fillRect(x, ly, tw, 18);
        ctx.fillStyle = '#ffffff';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, x + 6, ly + 9, tw - 10);
      }
    };

    if (highlightNote?.box) {
      drawBox(highlightNote.box, '#f59e0b', 'rgba(245,158,11,0.16)', highlightNote.text.slice(0, 22));
    }
    if (drag?.box) {
      drawBox(drag.box, '#0fa596', 'rgba(15,165,150,0.18)', `${Math.round(drag.box.w * 100)}% × ${Math.round(drag.box.h * 100)}%`);
    }
  };

  const toNorm = (clientX, clientY) => {
    const m = mediaRect();
    return {
      x: clamp((clientX - m.fRect.left - m.left) / m.width, 0, 1),
      y: clamp((clientY - m.fRect.top - m.top) / m.height, 0, 1)
    };
  };

  if (active) {
    canvas.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      const p = toNorm(e.clientX, e.clientY);
      drag = { x0: p.x, y0: p.y, box: { x: p.x, y: p.y, w: 0.01, h: 0.01 } };
      paint();
    });
    canvas.addEventListener('pointermove', e => {
      if (!drag) return;
      const p = toNorm(e.clientX, e.clientY);
      const x = Math.min(drag.x0, p.x);
      const y = Math.min(drag.y0, p.y);
      const w = Math.max(0.01, Math.abs(p.x - drag.x0));
      const hVal = Math.max(0.01, Math.abs(p.y - drag.y0));
      drag.box = { x: round3(x), y: round3(y), w: round3(Math.min(w, 1 - x)), h: round3(Math.min(hVal, 1 - y)) };
      paint();
    });
    const finish = () => {
      if (!drag) return;
      const raw = drag.box;
      drag = null;
      const box = raw.w < 0.025 && raw.h < 0.025
        ? { x: round3(clamp(raw.x - 0.04, 0, 0.92)), y: round3(clamp(raw.y - 0.04, 0, 0.92)), w: 0.08, h: 0.08 }
        : raw;
      paint();
      onCapture?.({ ...getContext(), box });
    };
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', () => { drag = null; paint(); });
  }

  const ro = new ResizeObserver(paint);
  ro.observe(frame);
  requestAnimationFrame(paint);
  return {
    canvas,
    paint,
    destroy: () => { ro.disconnect(); canvas.remove(); }
  };
}
