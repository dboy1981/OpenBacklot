// Shared caption & callout motion validation, word timing estimation, and Canvas painter.
// Pure JS with zero Node dependencies so both the headless Chrome encoder and workbench preview share it.

export const CAPTION_PRESETS = ['none', 'neon_highlight', 'box_pop', 'clean_karaoke', 'minimal_bar'];
export const CAPTION_POSITIONS = ['bottom', 'lower_third', 'center'];
export const CAPTION_PAGING_MODES = ['cue', 'rhythm'];
export const CALLOUT_KINDS = ['badge', 'stat', 'quote', 'bullet_list', 'chapter'];
export const CALLOUT_ANCHORS = ['top_right', 'top_left', 'lower_third', 'center_card'];

export const CALLOUT_THEMES = {
  midnight: { bg: 'rgba(12, 20, 44, 0.88)', border: 'rgba(96, 165, 250, 0.55)', accent: '#60a5fa', text: '#f8fafc', muted: '#cbd5e1' },
  amber_noir: { bg: 'rgba(32, 21, 12, 0.88)', border: 'rgba(245, 158, 11, 0.55)', accent: '#f59e0b', text: '#fef3c7', muted: '#d6d3d1' },
  crimson_alert: { bg: 'rgba(44, 10, 18, 0.9)', border: 'rgba(239, 68, 68, 0.6)', accent: '#ef4444', text: '#fef2f2', muted: '#fecaca' },
  clean_paper: { bg: 'rgba(248, 245, 238, 0.94)', border: 'rgba(24, 24, 27, 0.16)', accent: '#18181b', text: '#18181b', muted: '#52525b' },
  apple_light: { bg: 'rgba(255, 255, 255, 0.92)', border: 'rgba(15, 23, 42, 0.12)', accent: '#2563eb', text: '#0f172a', muted: '#475569' },
  terminal_dark: { bg: 'rgba(9, 13, 18, 0.92)', border: 'rgba(34, 197, 94, 0.5)', accent: '#22c55e', text: '#ecfdf5', muted: '#86efac' }
};

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const round3 = n => Math.round(n * 1000) / 1000;

function check(ok, message) {
  if (!ok) {
    const err = new Error(message);
    err.code = 'INVALID';
    throw err;
  }
}

export function normalizeCaptionStyle(raw) {
  if (raw == null) return null;
  check(typeof raw === 'object' && !Array.isArray(raw), 'captionStyle 须为对象');
  const allowed = ['preset', 'position', 'accentColor', 'maxCharsPerLine', 'emphasisWords', 'paging', 'combineGapMs'];
  for (const k of Object.keys(raw)) check(allowed.includes(k), 'captionStyle 包含未知字段：' + k);
  const preset = raw.preset ?? 'none';
  check(CAPTION_PRESETS.includes(preset), 'captionStyle.preset 须为 ' + CAPTION_PRESETS.join(' / '));
  if (preset === 'none') return { preset: 'none' };
  const position = raw.position ?? 'bottom';
  check(CAPTION_POSITIONS.includes(position), 'captionStyle.position 须为 ' + CAPTION_POSITIONS.join(' / '));
  const accentColor = raw.accentColor ?? (preset === 'neon_highlight' ? '#facc15' : preset === 'box_pop' ? '#22c55e' : '#38bdf8');
  check(typeof accentColor === 'string' && HEX_COLOR.test(accentColor), 'captionStyle.accentColor 须为 #RRGGBB');
  const maxCharsPerLine = raw.maxCharsPerLine ?? 16;
  check(Number.isInteger(maxCharsPerLine) && maxCharsPerLine >= 6 && maxCharsPerLine <= 36, 'captionStyle.maxCharsPerLine 须为 6–36 的整数');
  const paging = raw.paging ?? 'cue';
  check(CAPTION_PAGING_MODES.includes(paging), 'captionStyle.paging 须为 ' + CAPTION_PAGING_MODES.join(' / '));
  let combineGapMs;
  if (raw.combineGapMs !== undefined) {
    check(Number.isInteger(raw.combineGapMs) && raw.combineGapMs >= 100 && raw.combineGapMs <= 2000, 'captionStyle.combineGapMs 须为 100–2000 的整数');
    combineGapMs = raw.combineGapMs;
  }
  let emphasisWords = [];
  if (raw.emphasisWords !== undefined) {
    check(Array.isArray(raw.emphasisWords) && raw.emphasisWords.length <= 60, 'captionStyle.emphasisWords 须为数组，最多 60 项');
    emphasisWords = raw.emphasisWords.map(w => {
      check(typeof w === 'string' && w.trim().length > 0 && w.trim().length <= 40, 'emphasisWords 每项须为 1–40 字');
      return w.trim();
    });
  }
  return {
    preset,
    position,
    accentColor,
    maxCharsPerLine,
    ...(paging !== 'cue' ? { paging } : {}),
    ...(combineGapMs != null ? { combineGapMs } : {}),
    ...(emphasisWords.length ? { emphasisWords } : {})
  };
}

export function normalizeCallouts(raw, { requireSourceId = false, maxDuration = null } = {}) {
  if (raw == null) return [];
  check(Array.isArray(raw) && raw.length <= 100, 'callouts 须为数组，最多 100 条');
  const allowed = ['id', 'sourceId', 'start', 'end', 'kind', 'title', 'body', 'items', 'anchor', 'theme'];
  return raw.map((c, i) => {
    check(c && typeof c === 'object' && !Array.isArray(c), `第 ${i + 1} 条弹卡须为对象`);
    for (const k of Object.keys(c)) check(allowed.includes(k), `第 ${i + 1} 条弹卡包含未知字段：${k}`);
    if (requireSourceId) check(typeof c.sourceId === 'string' && c.sourceId.trim(), `第 ${i + 1} 条弹卡缺少 sourceId`);
    check(Number.isFinite(c.start) && Number.isFinite(c.end) && c.start >= 0 && c.end > c.start, `第 ${i + 1} 条弹卡时间无效`);
    if (maxDuration != null) check(c.end <= maxDuration + 0.05, `第 ${i + 1} 条弹卡结束时间超出成片时长`);
    const kind = c.kind ?? 'badge';
    check(CALLOUT_KINDS.includes(kind), `第 ${i + 1} 条弹卡 kind 须为 ${CALLOUT_KINDS.join(' / ')}`);
    const title = typeof c.title === 'string' ? c.title.trim() : '';
    check(title.length > 0 && title.length <= 80, `第 ${i + 1} 条弹卡 title 须为 1–80 字`);
    let body = '';
    if (c.body !== undefined) {
      check(typeof c.body === 'string' && c.body.trim().length <= 200, `第 ${i + 1} 条弹卡 body 最长 200 字`);
      body = c.body.trim();
    }
    let items = [];
    if (c.items !== undefined) {
      check(Array.isArray(c.items) && c.items.length <= 6, `第 ${i + 1} 条弹卡 items 最多 6 项`);
      items = c.items.map(x => {
        check(typeof x === 'string' && x.trim().length > 0 && x.trim().length <= 60, `第 ${i + 1} 条弹卡 items 每项须为 1–60 字`);
        return x.trim();
      });
    }
    const anchor = c.anchor ?? (kind === 'chapter' ? 'center_card' : kind === 'quote' ? 'lower_third' : 'top_right');
    check(CALLOUT_ANCHORS.includes(anchor), `第 ${i + 1} 条弹卡 anchor 须为 ${CALLOUT_ANCHORS.join(' / ')}`);
    const theme = c.theme ?? 'midnight';
    check(Object.hasOwn(CALLOUT_THEMES, theme), `第 ${i + 1} 条弹卡 theme 须为 ${Object.keys(CALLOUT_THEMES).join(' / ')}`);
    return {
      ...(c.id && typeof c.id === 'string' ? { id: c.id.slice(0, 64) } : {}),
      ...(requireSourceId ? { sourceId: c.sourceId.trim() } : {}),
      start: round3(c.start),
      end: round3(c.end),
      kind,
      title,
      ...(body ? { body } : {}),
      ...(items.length ? { items } : {}),
      anchor,
      theme
    };
  });
}

// Tokenize CJK into 1-2 char rhythm units and Latin/numbers by word boundaries.
export function tokenizeCaptionText(text) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  const tokens = [];
  const re = /[A-Za-z0-9][A-Za-z0-9'._+-]*|[\u4e00-\u9fff]|[^\s]/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const piece = m[0];
    if (/^[.,!?;:，。！？；：、…—\-)\]】》"'”’]$/.test(piece) && tokens.length) {
      tokens[tokens.length - 1] += piece;
    } else {
      tokens.push(piece);
    }
  }
  return tokens;
}

export function estimateWordsFromCues(cues = []) {
  const words = [];
  cues.forEach((cue, lineIndex) => {
    const start = Number(cue.start), end = Number(cue.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
    const tokens = tokenizeCaptionText(cue.text);
    if (!tokens.length) return;
    const weights = tokens.map(t => Math.max(1, t.replace(/[^\w\u4e00-\u9fff]/g, '').length * (/[A-Za-z0-9]/.test(t) ? 0.55 : 1)));
    const totalW = weights.reduce((a, b) => a + b, 0) || tokens.length;
    let cursor = start;
    const dur = end - start;
    tokens.forEach((tok, idx) => {
      const wEnd = idx === tokens.length - 1 ? end : round3(cursor + dur * (weights[idx] / totalW));
      if (wEnd > cursor) {
        words.push({ text: tok, start: round3(cursor), end: wEnd, lineIndex, estimated: true });
        cursor = wEnd;
      }
    });
  });
  return words;
}

export function markEmphasisWords(words = [], emphasisWords = []) {
  if (!emphasisWords?.length || !words.length) return words;
  const targets = emphasisWords.map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!targets.length) return words;
  const out = words.map(w => ({ ...w }));
  // Match both single-token and multi-token CJK/Latin spans within each line.
  const byLine = new Map();
  out.forEach((w, idx) => {
    const key = w.lineIndex ?? 0;
    if (!byLine.has(key)) byLine.set(key, []);
    byLine.get(key).push(idx);
  });
  for (const idxs of byLine.values()) {
    const joined = idxs.map(i => out[i].text.toLowerCase());
    for (let a = 0; a < idxs.length; a++) {
      let acc = '';
      for (let b = a; b < Math.min(idxs.length, a + 10); b++) {
        acc += (acc && /^[a-z0-9]/.test(joined[b]) && /[a-z0-9]$/.test(acc) ? ' ' : '') + joined[b];
        const clean = acc.replace(/[.,!?;:，。！？；：、"'“”‘’()（）]/g, '');
        if (targets.some(t => clean === t || (b === a && clean.includes(t)))) {
          for (let k = a; k <= b; k++) out[idxs[k]].emphasis = true;
        }
      }
    }
  }
  return out;
}

/**
 * Group word-level timestamps into kinetic rhythm pages by pause gap, char budget, and max duration.
 */
export function groupWordsIntoRhythmPages(words = [], {
  combineGapMs = 420, maxCharsPerLine = 16, maxPageDurationSec = 3.2
} = {}) {
  if (!Array.isArray(words) || !words.length) return [];
  const gapSec = Math.max(0.1, Math.min(2.0, (Number(combineGapMs) || 420) / 1000));
  const maxChars = Math.max(6, Math.min(36, Math.round(Number(maxCharsPerLine) || 16)));
  const maxDur = Math.max(0.8, Number(maxPageDurationSec) || 3.2);
  const pages = [];
  let cur = [];
  let chars = 0;

  const flush = () => {
    if (!cur.length) return;
    pages.push({
      index: pages.length,
      start: cur[0].start,
      end: cur[cur.length - 1].end,
      words: cur
    });
    cur = [];
    chars = 0;
  };

  for (const w of words) {
    const len = String(w.text ?? '').length;
    if (cur.length) {
      const prev = cur[cur.length - 1];
      const pause = w.start - prev.end;
      const span = w.end - cur[0].start;
      const sentEnd = /[。！？.!?]$/.test(String(prev.text ?? '')) && chars >= Math.max(4, Math.floor(maxChars * 0.45));
      if (pause > gapSec || chars + len > maxChars || span > maxDur || sentEnd) {
        flush();
      }
    }
    cur.push(w);
    chars += len;
  }
  flush();
  return pages;
}

export function overlayFrameKey({ words = [], callouts = [], captionStyle = null }, t) {
  const parts = [];
  if (captionStyle && captionStyle.preset !== 'none' && words.length) {
    const active = words.findLastIndex(w => w.start <= t);
    if (active < 0) parts.push('c:none');
    else {
      const w = words[active];
      let groupEnd;
      let groupTag;
      if (captionStyle.paging === 'rhythm') {
        const rPages = groupWordsIntoRhythmPages(words, {
          combineGapMs: captionStyle.combineGapMs ?? 420,
          maxCharsPerLine: captionStyle.maxCharsPerLine ?? 16
        });
        const rp = rPages.find(p => p.words.includes(w));
        groupEnd = rp ? rp.end : w.end;
        groupTag = 'r' + (rp ? rp.index : 0);
      } else {
        const lineIdx = w.lineIndex ?? 0;
        groupEnd = words.reduce((m, x) => ((x.lineIndex ?? 0) === lineIdx ? Math.max(m, x.end) : m), w.end);
        groupTag = String(lineIdx);
      }
      if (t >= groupEnd) parts.push('c:end:' + groupTag);
      else {
        const dt = t - w.start;
        if (captionStyle.preset === 'clean_karaoke' || dt < 0.24) {
          parts.push('c:anim:' + active + ':' + Math.round(t * 30));
        } else {
          parts.push('c:hold:' + active);
        }
      }
    }
  }
  if (callouts.length) {
    const visible = [];
    for (let i = 0; i < callouts.length; i++) {
      const c = callouts[i];
      if (t < c.start || t >= c.end) continue;
      const inAnim = t - c.start < 0.28;
      const outAnim = c.end - t < 0.22;
      visible.push(inAnim || outAnim ? `${i}:${Math.round(t * 30)}` : `${i}:hold`);
    }
    parts.push('k:' + (visible.length ? visible.join(',') : 'none'));
  }
  return parts.join('|');
}

// Self-contained Canvas 2D painter (serialized via Function.prototype.toString into headless Chrome).
export function paintCaptionOverlay(canvas, payload, t) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const fullW = payload.fullWidth || W;
  const fullH = payload.fullHeight || H;
  const stripMode = Boolean(payload.stripMode);
  const style = payload.captionStyle;
  const words = payload.words || [];
  const callouts = payload.callouts || [];
  const FONT_FAMILY = '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif';

  const roundRect = (x, y, w, h, r) => {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  };

  const easeOutBack = p => {
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
  };
  const easeOutCubic = p => 1 - Math.pow(1 - p, 3);

  // 1) Draw Callout cards (only in full-frame mode)
  if (!stripMode && callouts.length) {
    const THEMES = {
      midnight: { bg: 'rgba(12, 20, 44, 0.88)', border: 'rgba(96, 165, 250, 0.55)', accent: '#60a5fa', text: '#f8fafc', muted: '#cbd5e1' },
      amber_noir: { bg: 'rgba(32, 21, 12, 0.88)', border: 'rgba(245, 158, 11, 0.55)', accent: '#f59e0b', text: '#fef3c7', muted: '#d6d3d1' },
      crimson_alert: { bg: 'rgba(44, 10, 18, 0.90)', border: 'rgba(239, 68, 68, 0.60)', accent: '#ef4444', text: '#fef2f2', muted: '#fecaca' },
      clean_paper: { bg: 'rgba(248, 245, 238, 0.94)', border: 'rgba(24, 24, 27, 0.16)', accent: '#18181b', text: '#18181b', muted: '#52525b' },
      apple_light: { bg: 'rgba(255, 255, 255, 0.92)', border: 'rgba(15, 23, 42, 0.12)', accent: '#2563eb', text: '#0f172a', muted: '#475569' },
      terminal_dark: { bg: 'rgba(9, 13, 18, 0.92)', border: 'rgba(34, 197, 94, 0.50)', accent: '#22c55e', text: '#ecfdf5', muted: '#86efac' }
    };
    const wrapLines = (text, maxW, fontStr) => {
      ctx.font = fontStr;
      const out = [];
      let cur = '';
      for (const ch of String(text || '')) {
        if (ch === '\n') { out.push(cur); cur = ''; continue; }
        if (ctx.measureText(cur + ch).width > maxW && cur) { out.push(cur); cur = ch; }
        else cur += ch;
      }
      if (cur) out.push(cur);
      return out.slice(0, 4);
    };
    const unit = Math.min(W, H);
    const hasBottomCaption = Boolean(style && style.preset !== 'none' && style.position !== 'center');

    for (const c of callouts) {
      if (t < c.start || t >= c.end) continue;
      const theme = THEMES[c.theme] || THEMES.midnight;
      const inP = Math.max(0, Math.min(1, (t - c.start) / 0.26));
      const outP = Math.max(0, Math.min(1, (c.end - t) / 0.20));
      const alpha = Math.min(easeOutCubic(inP), easeOutCubic(outP));
      const slide = (1 - easeOutCubic(inP)) * Math.round(unit * 0.035);

      const isWide = c.anchor === 'center_card' || c.anchor === 'lower_third' || c.kind === 'quote' || c.kind === 'chapter';
      const padX = Math.round(unit * 0.032);
      const padY = Math.round(unit * 0.024);
      const cardW = Math.round(isWide ? Math.min(W * 0.82, unit * 0.96) : Math.min(W * 0.48, unit * 0.56));
      const titleSize = Math.round(unit * (c.kind === 'stat' ? 0.064 : c.kind === 'chapter' ? 0.048 : 0.036));
      const bodySize = Math.round(unit * 0.026);
      const titleFont = `800 ${titleSize}px ${FONT_FAMILY}`;
      const bodyFont = `500 ${bodySize}px ${FONT_FAMILY}`;
      const innerW = cardW - padX * 2 - 12;

      const titleLines = wrapLines(c.title, innerW, titleFont);
      const bodyLines = c.body ? wrapLines(c.body, innerW, bodyFont) : [];
      const bulletItems = (c.items || []).slice(0, 5);
      const lineGap = Math.round(titleSize * 1.24);
      const bodyGap = Math.round(bodySize * 1.38);

      const contentH =
        titleLines.length * lineGap +
        (bodyLines.length ? Math.round(padY * 0.45) + bodyLines.length * bodyGap : 0) +
        (bulletItems.length ? Math.round(padY * 0.45) + bulletItems.length * bodyGap : 0);
      const cardH = padY * 2 + contentH;

      const marginX = Math.round(W * 0.045);
      const marginY = Math.round(H * 0.06);
      let x = marginX, y = marginY;
      if (c.anchor === 'top_right') { x = W - cardW - marginX; y = marginY; }
      else if (c.anchor === 'top_left') { x = marginX; y = marginY; }
      else if (c.anchor === 'center_card') { x = Math.round((W - cardW) / 2); y = Math.round((H - cardH) * 0.42); }
      else { // lower_third
        x = marginX;
        const safeBottom = hasBottomCaption ? Math.round(H * 0.25) : Math.round(H * 0.10);
        y = Math.max(marginY, H - cardH - safeBottom);
      }

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(0, slide);
      ctx.shadowColor = 'rgba(0, 0, 0, 0.36)';
      ctx.shadowBlur = Math.round(unit * 0.025);
      ctx.shadowOffsetY = Math.round(unit * 0.01);
      roundRect(x, y, cardW, cardH, Math.round(unit * 0.022));
      ctx.fillStyle = theme.bg;
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.lineWidth = Math.max(1.5, Math.round(unit * 0.0025));
      ctx.strokeStyle = theme.border;
      ctx.stroke();

      // Left accent bar
      const barW = Math.max(4, Math.round(unit * 0.008));
      roundRect(x + padX * 0.45, y + padY * 0.75, barW, cardH - padY * 1.5, barW / 2);
      ctx.fillStyle = theme.accent;
      ctx.fill();

      const tx = x + padX + barW * 0.6;
      let ty = y + padY + Math.round(titleSize * 0.85);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.font = titleFont;
      ctx.fillStyle = c.kind === 'stat' ? theme.accent : theme.text;
      for (const ln of titleLines) {
        ctx.fillText(ln, tx, ty, innerW);
        ty += lineGap;
      }
      if (bodyLines.length) {
        ty += Math.round(padY * 0.25);
        ctx.font = bodyFont;
        ctx.fillStyle = theme.muted;
        for (const ln of bodyLines) {
          ctx.fillText(ln, tx, ty, innerW);
          ty += bodyGap;
        }
      }
      if (bulletItems.length) {
        ty += Math.round(padY * 0.25);
        ctx.font = bodyFont;
        for (const item of bulletItems) {
          ctx.fillStyle = theme.accent;
          ctx.fillText('•', tx, ty);
          ctx.fillStyle = theme.text;
          ctx.fillText(item, tx + Math.round(bodySize * 0.85), ty, innerW - bodySize);
          ty += bodyGap;
        }
      }
      ctx.restore();
    }
  }

  // 2) Draw Word-Level Animated Captions
  if (!style || style.preset === 'none' || !words.length) return;
  const active = words.findLastIndex(w => w.start <= t);
  if (active < 0) return;
  const cur = words[active];
  const maxChars = style.maxCharsPerLine || 16;
  let line;
  if (style.paging === 'rhythm') {
    const gapSec = Math.max(0.1, Math.min(2.0, (Number(style.combineGapMs) || 420) / 1000));
    const groups = [];
    let bucket = [];
    let chars = 0;
    for (const w of words) {
      const len = String(w.text ?? '').length;
      if (bucket.length) {
        const prev = bucket[bucket.length - 1];
        const sentEnd = /[。！？.!?]$/.test(String(prev.text ?? '')) && chars >= Math.max(4, Math.floor(maxChars * 0.45));
        if (w.start - prev.end > gapSec || chars + len > maxChars || w.end - bucket[0].start > 3.2 || sentEnd) {
          groups.push(bucket);
          bucket = [];
          chars = 0;
        }
      }
      bucket.push(w);
      chars += len;
    }
    if (bucket.length) groups.push(bucket);
    line = groups.find(g => g.includes(cur)) || [cur];
  } else {
    const lineIndex = cur.lineIndex ?? 0;
    line = words.filter(w => (w.lineIndex ?? 0) === lineIndex);
  }
  if (!line.length || t >= line[line.length - 1].end) return;

  const isPortrait = fullH > fullW;
  const baseUnit = Math.min(fullW, fullH);
  let fontSize = Math.round(baseUnit * (isPortrait ? 0.056 : 0.052));
  ctx.font = `800 ${fontSize}px ${FONT_FAMILY}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';

  const maxLineW = fullW * 0.86;
  const measureLine = size => {
    ctx.font = `800 ${size}px ${FONT_FAMILY}`;
    const pages = [[]];
    let spanW = 0, charCount = 0;
    for (const w of line) {
      const gap = /^[A-Za-z0-9]/.test(w.text) ? size * 0.22 : size * 0.05;
      const width = ctx.measureText(w.text).width + gap;
      const wChars = w.text.length;
      if ((spanW + width > maxLineW || charCount + wChars > maxChars) && spanW > 0) {
        pages.push([]);
        spanW = 0;
        charCount = 0;
      }
      pages[pages.length - 1].push({ w, width });
      spanW += width;
      charCount += wChars;
    }
    const page = pages.find(p => p.some(v => v.w === cur)) || pages[0];
    const totalW = page.reduce((acc, v) => acc + v.width, 0);
    return { page, totalW };
  };

  let { page, totalW } = measureLine(fontSize);
  // Auto fitText shrink when a single token or page exceeds the safe width.
  if (totalW > maxLineW && totalW > 0) {
    fontSize = Math.max(18, Math.floor(fontSize * (maxLineW / totalW)));
    ({ page, totalW } = measureLine(fontSize));
  }

  let centerY;
  if (stripMode) {
    centerY = Math.round(H * 0.54);
  } else if (style.position === 'center') {
    centerY = Math.round(H * 0.52);
  } else if (style.position === 'lower_third') {
    centerY = Math.round(H * 0.76);
  } else {
    centerY = Math.round(H * (isPortrait ? 0.83 : 0.87));
  }

  const accent = style.accentColor || '#facc15';
  const preset = style.preset;

  // Minimal bar background pill for whole line
  if (preset === 'minimal_bar') {
    const padX = Math.round(fontSize * 0.55);
    const padY = Math.round(fontSize * 0.38);
    ctx.save();
    roundRect(Math.round((W - totalW) / 2 - padX), Math.round(centerY - fontSize / 2 - padY),
      Math.round(totalW + padX * 2), Math.round(fontSize + padY * 2), Math.round(fontSize * 0.32));
    ctx.fillStyle = 'rgba(8, 12, 22, 0.76)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = Math.max(1, Math.round(fontSize * 0.03));
    ctx.stroke();
    ctx.restore();
  }

  let x = (W - totalW) / 2;
  for (const { w, width } of page) {
    const dt = t - w.start;
    const live = dt >= 0 && t < w.end;
    const spoken = t >= w.end;
    const animDur = Math.min(0.22, Math.max(0.06, (w.end - w.start) * 0.75));
    const p = Math.max(0, Math.min(1, dt / animDur));
    const cx = x + width / 2;

    ctx.save();
    ctx.translate(cx, centerY);

    if (preset === 'box_pop' && live) {
      const s = 0.84 + 0.16 * easeOutBack(p);
      ctx.scale(s, s);
      const bw = width + fontSize * 0.24;
      const bh = fontSize * 1.34;
      roundRect(-bw / 2, -bh / 2, bw, bh, Math.round(fontSize * 0.26));
      ctx.fillStyle = accent;
      ctx.fill();
    } else if (preset === 'neon_highlight' && live) {
      const s = 1 + 0.14 * Math.sin(Math.min(1, p) * Math.PI * 0.5) * (1 - 0.35 * p);
      ctx.scale(s, s);
      const bw = width + fontSize * 0.2;
      const bh = fontSize * 1.24;
      roundRect(-bw / 2, -bh / 2, bw, bh, Math.round(fontSize * 0.22));
      ctx.fillStyle = accent + '38';
      ctx.fill();
    } else if (w.emphasis && (live || spoken)) {
      ctx.scale(1.06, 1.06);
    }

    // Outline & shadow for crisp readability over real footage
    if (preset !== 'box_pop' || !live) {
      ctx.strokeStyle = 'rgba(6, 10, 22, 0.92)';
      ctx.lineWidth = Math.max(3, Math.round(fontSize * 0.14));
      ctx.shadowColor = live && preset === 'neon_highlight' ? accent : 'rgba(0, 0, 0, 0.65)';
      ctx.shadowBlur = live && preset === 'neon_highlight' ? Math.round(fontSize * 0.35) : Math.round(fontSize * 0.12);
      ctx.shadowOffsetY = live && preset === 'neon_highlight' ? 0 : Math.round(fontSize * 0.06);
      ctx.strokeText(w.text, 0, 0, maxLineW);
      ctx.shadowColor = 'transparent';
    }

    if (preset === 'box_pop' && live) {
      ctx.fillStyle = '#090d16';
      ctx.fillText(w.text, 0, 0, maxLineW);
    } else if (preset === 'clean_karaoke') {
      ctx.fillStyle = dt < 0 ? 'rgba(226, 232, 240, 0.78)' : '#ffffff';
      ctx.fillText(w.text, 0, 0, maxLineW);
      if (dt >= 0) {
        const fillRatio = Math.max(0, Math.min(1, dt / Math.max(0.03, w.end - w.start)));
        ctx.beginPath();
        ctx.rect(-width / 2, -fontSize, width * fillRatio, fontSize * 2);
        ctx.clip();
        ctx.fillStyle = accent;
        ctx.fillText(w.text, 0, 0, maxLineW);
      }
    } else if (preset === 'neon_highlight') {
      ctx.fillStyle = live ? accent : w.emphasis ? accent : dt < 0 ? 'rgba(226, 232, 240, 0.85)' : '#ffffff';
      ctx.fillText(w.text, 0, 0, maxLineW);
    } else {
      // minimal_bar / default
      ctx.fillStyle = live ? accent : w.emphasis ? accent : '#ffffff';
      ctx.fillText(w.text, 0, 0, maxLineW);
    }

    ctx.restore();
    x += width;
  }
}
