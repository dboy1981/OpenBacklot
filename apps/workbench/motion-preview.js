import { msg } from './i18n.js';
// Local style preview only. The editor never executes template or user HTML.
import { WEB_MOTION_THEMES } from '../../packages/media/web-motion-templates.js';

const clamp = n => Math.max(0, Math.min(1, n));
const ease = n => 1 - (1 - clamp(n)) ** 3;
const back = n => 1 + 2.70158 * (clamp(n) - 1) ** 3 + 1.70158 * (clamp(n) - 1) ** 2;
const font = (size, weight = 400) => weight + ' ' + size + 'px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';

function wrap(ctx, text, maxWidth, limit) {
  const rows = [];
  let line = '';
  for (const word of String(text || '').trim().match(/[a-zA-Z0-9]+|./gu) || []) {
    for (const token of ctx.measureText(word).width > maxWidth ? [...word] : [word]) {
      if (ctx.measureText(line + token).width > maxWidth) {
        if (rows.length === limit - 1) {
          while (line && ctx.measureText(line + '…').width > maxWidth) line = [...line].slice(0, -1).join('');
          return [...rows, line + '…'];
        }
        rows.push(line.trimEnd());
        line = '';
      }
      if (line || token.trim()) line += token;
    }
  }
  if (line) rows.push(line);
  return rows;
}

function background(ctx, palette, w, h, glow) {
  // Read the same color stops as the built-in HTML templates.
  const pos = palette.cssBg.match(/circle at (\d+)% (\d+)%/);
  const x = pos && w * pos[1] / 100, y = pos && h * pos[2] / 100;
  const bg = pos
    ? ctx.createRadialGradient(x, y, 0, x, y, Math.hypot(Math.max(x, w - x), Math.max(y, h - y)))
    : ctx.createLinearGradient(w * .4, 0, w * .6, h);
  for (const [, color, stop] of palette.cssBg.matchAll(/(#[\da-f]{6}) (\d+)%/gi)) bg.addColorStop(stop / 100, color);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  if (!glow) return;
  const light = ctx.createRadialGradient(w / 2, h * .18 + w * .31, 0, w / 2, h * .18 + w * .31, w * .36);
  light.addColorStop(0, palette.cssAccent + '36');
  light.addColorStop(1, palette.cssAccent + '00');
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, w, h);
}

function chat(ctx, spec, p, w, t, duration, opacity) {
  const messages = spec.lines?.length ? spec.lines : [
    { sender: msg('对方'), text: spec.title },
    ...(spec.subtitle ? [{ sender: msg('我'), text: spec.subtitle, side: 'right' }] : [])
  ];
  const step = Math.min(1.1, Math.max(.42, (duration - .8) / messages.length));
  let y = w * .09;
  ctx.font = font(32, 700);
  ctx.fillStyle = p.muted;
  for (const line of wrap(ctx, spec.title, w * .86, 2)) {
    ctx.fillText(line, w / 2, y + 19);
    y += 38;
  }
  ctx.fillStyle = p.border;
  ctx.fillRect(.07 * w, y + 18, .86 * w, 2);
  y += 42;
  for (const [i, msg] of messages.entries()) {
    const age = t - .25 - i * step;
    if (age < 0) {
      if (age > -.55 && t > 0) {
        ctx.fillStyle = p.muted;
        ctx.globalAlpha = opacity;
        for (let j = 0; j < 3; j++) {
          ctx.beginPath();
          ctx.arc(w * .07 + 24 + 18 * j, y + 20 + 4 * Math.sin(t * 12 + j * 1.3), 5, 0, 2 * Math.PI);
          ctx.fill();
        }
      }
      break;
    }
    const right = msg.side === 'right', edge = w * (right ? .93 : .07);
    ctx.globalAlpha = opacity * clamp(age / .16);
    const offset = (1 - back(age / .34)) * 24;
    if (msg.sender) {
      ctx.font = font(24);
      ctx.fillStyle = p.muted;
      ctx.textAlign = right ? 'right' : 'left';
      ctx.fillText(msg.sender, edge, y + 15 + offset);
      y += 35;
    }
    ctx.font = font(34, right ? 600 : 400);
    const rows = wrap(ctx, msg.text, w * .67 - 52, 4);
    const width = Math.max(0, ...rows.map(row => ctx.measureText(row).width)) + 52;
    const height = 40 + 49 * rows.length, x = right ? edge - width : edge;
    ctx.fillStyle = right ? p.cssAccent : p.surface;
    ctx.beginPath();
    ctx.roundRect(x, y + offset, width, height, 24);
    ctx.fill();
    ctx.textAlign = 'left';
    ctx.fillStyle = right ? (p.replyText || '#0b1020') : p.text;
    rows.forEach((row, j) => ctx.fillText(row, x + 26, y + offset + 45 + 49 * j));
    y += height + 22;
  }
}

// Layout is normalized to 1000 units on the short side for thumbnails and every project ratio.
export function drawMotionPreview(canvas, spec, seconds = 0) {
  const ctx = canvas.getContext('2d');
  if (!ctx || !canvas.width || !canvas.height) return;
  const scale = Math.min(canvas.width, canvas.height) / 1000;
  const w = canvas.width / scale, h = canvas.height / scale;
  const p = WEB_MOTION_THEMES[spec.theme] ?? WEB_MOTION_THEMES.midnight;
  const duration = Number(spec.duration) || 3, t = seconds;
  const opacity = Math.min(ease(t / .35), ease((duration - t) / .38));
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  background(ctx, p, w, h, spec.template !== 'chat_bubble');
  if (spec.template === 'chat_bubble') {
    chat(ctx, spec, p, w, t, duration, opacity);
  } else if (spec.template === 'countdown') {
    const number = Math.max(1, Math.round(spec.startSeconds || duration) - Math.floor(t));
    ctx.font = font(38);
    const rows = wrap(ctx, spec.title, .7 * w, 3);
    const cy = h / 2 - (rows.length ? (rows.length * 57 + 32) / 2 : 0);
    ctx.fillStyle = p.muted;
    rows.forEach((row, i) => ctx.fillText(row, w / 2, cy + 280 + i * 57));
    const pulse = 1 + .16 * (1 - ease((t % 1) / .35));
    ctx.translate(w / 2, cy);
    ctx.scale(pulse, pulse);
    ctx.globalAlpha = opacity;
    ctx.strokeStyle = p.cssAccent;
    ctx.shadowColor = p.cssAccent + '55';
    ctx.shadowBlur = 60 * scale;
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.arc(0, 0, 214, 0, Math.PI * 2);
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.font = font(220, 900);
    ctx.fillStyle = p.text;
    ctx.fillText(String(number), 0, 0);
  } else if (spec.template === 'kinetic_title') {
    const items = (spec.lines?.length ? spec.lines.map(x => typeof x === 'string' ? x : String(x?.text || '')) : [spec.title, spec.subtitle].filter(Boolean)).slice(0, 8);
    const size = items.length > 3 ? 72 : 92;
    const step = Math.min(0.85, Math.max(0.24, (duration - 0.7) / Math.max(1, items.length)));
    const totalH = items.length * size * 1.24;
    let y = (h - totalH) / 2 + size * 0.6;
    items.forEach((line, i) => {
      const at = 0.12 + i * step;
      const enter = back((t - at) / 0.36);
      const vis = t >= at ? clamp((t - at) / 0.14) : 0;
      ctx.globalAlpha = opacity * vis;
      ctx.font = font(size, 900);
      ctx.fillStyle = i % 2 === 1 ? p.cssAccent : p.text;
      ctx.fillText(wrap(ctx, line, w * 0.86, 1)[0] || '', w / 2, y + (1 - enter) * 34);
      y += size * 1.24;
    });
  } else if (spec.template === 'metric_counter') {
    const item = spec.metrics?.[0] || { label: spec.subtitle || msg('核心指标'), value: 3, suffix: 'x' };
    const pNum = ease((t - 0.15) / Math.min(1.2, duration * 0.55));
    const target = Number(item.value) || 0;
    const cur = target * pNum;
    const display = (item.prefix || '') + (Math.abs(target % 1) > 1e-6 ? cur.toFixed(1) : Math.round(cur)) + (item.suffix || '');
    ctx.globalAlpha = opacity * ease(t / 0.4);
    ctx.font = font(64, 800);
    ctx.fillStyle = p.text;
    ctx.fillText(wrap(ctx, spec.title, w * 0.82, 1)[0] || '', w / 2, h * 0.28);
    const cw = w * 0.72, ch = 260, cx = (w - cw) / 2, cy = h * 0.4;
    ctx.fillStyle = p.surface;
    ctx.beginPath();
    ctx.roundRect(cx, cy, cw, ch, 24);
    ctx.fill();
    ctx.strokeStyle = p.border;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.font = font(110, 900);
    ctx.fillStyle = p.cssAccent;
    ctx.fillText(display, w / 2, cy + 95);
    ctx.font = font(32, 600);
    ctx.fillStyle = p.muted;
    ctx.fillText(wrap(ctx, item.label, cw - 60, 1)[0] || '', w / 2, cy + 178);
    ctx.fillStyle = 'rgba(148,163,184,0.22)';
    ctx.beginPath();
    ctx.roundRect(cx + 42, cy + 218, cw - 84, 12, 6);
    ctx.fill();
    ctx.fillStyle = p.cssAccent;
    ctx.beginPath();
    ctx.roundRect(cx + 42, cy + 218, (cw - 84) * 0.85 * pNum, 12, 6);
    ctx.fill();
  } else if (spec.template === 'lower_third_callout') {
    const pIn = ease(t / 0.32);
    const anchor = spec.anchor || 'lower_third';
    const pw = Math.min(w * 0.74, 680), ph = spec.subtitle ? 132 : 96;
    const px = anchor === 'top_right' ? w - pw - w * 0.05 : w * 0.06;
    const py = anchor === 'lower_third' ? h - ph - h * 0.14 : h * 0.06;
    ctx.globalAlpha = opacity * pIn;
    ctx.fillStyle = p.surface;
    ctx.beginPath();
    ctx.roundRect(px - (1 - pIn) * 24, py, pw, ph, 20);
    ctx.fill();
    ctx.fillStyle = p.cssAccent;
    ctx.fillRect(px - (1 - pIn) * 24 + 24, py + 22, 8, (ph - 44) * pIn);
    ctx.textAlign = 'left';
    ctx.font = font(42, 800);
    ctx.fillStyle = p.text;
    ctx.fillText(wrap(ctx, spec.title, pw - 74, 1)[0] || '', px - (1 - pIn) * 24 + 48, py + (spec.subtitle ? 48 : ph / 2));
    if (spec.subtitle) {
      ctx.font = font(28, 500);
      ctx.fillStyle = p.muted;
      ctx.fillText(wrap(ctx, spec.subtitle, pw - 74, 1)[0] || '', px - (1 - pIn) * 24 + 48, py + 94);
    }
  } else {
    const chapter = spec.template === 'chapter_card' || spec.template === 'brand_feature' || spec.template === 'brand_compare';
    const x = w * (chapter ? .13 : .5);
    const width = w * (chapter ? .74 : .82), size = chapter ? 78 : 82;
    const mainFont = font(size, 800), subFont = font(38);
    ctx.font = mainFont;
    const title = wrap(ctx, spec.title, width, 4);
    ctx.font = subFont;
    const sub = wrap(ctx, spec.subtitle, width * .86, 4);
    const mainHeight = title.length * size * 1.22;
    const kickerText = spec.kicker || spec.badge || (spec.template === 'chapter_card' ? 'C H A P T E R' : '');
    let y = (h - mainHeight - (sub.length ? sub.length * 57 + 22 : 0) - 34 - (kickerText ? 52 : 0)) / 2;
    ctx.textAlign = chapter ? 'left' : 'center';
    ctx.fillStyle = p.cssAccent;
    ctx.globalAlpha = opacity;
    if (kickerText) {
      ctx.font = font(26, 700);
      ctx.fillText(String(kickerText).toUpperCase().slice(0, 32), x, y + 16);
      y += 52;
    }
    ctx.fillRect(chapter ? x : x - 45, y, 90 * ease(t / (chapter ? .45 : .4)), 6);
    y += 34;
    const enter = chapter ? ease((t - .1) / .5) : back((t - .08) / .48);
    ctx.globalAlpha = opacity * (chapter ? enter : clamp((t - .05) / .22));
    ctx.font = mainFont;
    ctx.fillStyle = p.text;
    title.forEach((row, i) => ctx.fillText(row, x, y + size * 1.22 * (i + .5) + (1 - enter) * 30));
    const reveal = ease((t - .24) / .45);
    ctx.globalAlpha = opacity * reveal;
    ctx.font = subFont;
    ctx.fillStyle = p.muted;
    sub.forEach((row, i) => ctx.fillText(row, x, y + mainHeight + 50 + i * 57 + (1 - reveal) * 18));
  }
  ctx.restore();
}
