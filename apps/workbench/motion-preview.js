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
  } else {
    const chapter = spec.template === 'chapter_card', x = w * (chapter ? .13 : .5);
    const width = w * (chapter ? .74 : .82), size = chapter ? 78 : 82;
    const mainFont = font(size, 800), subFont = font(38);
    ctx.font = mainFont;
    const title = wrap(ctx, spec.title, width, 4);
    ctx.font = subFont;
    const sub = wrap(ctx, spec.subtitle, width * .86, 4);
    const mainHeight = title.length * size * 1.22;
    let y = (h - mainHeight - (sub.length ? sub.length * 57 + 22 : 0) - 34 - (chapter ? 52 : 0)) / 2;
    ctx.textAlign = chapter ? 'left' : 'center';
    ctx.fillStyle = p.cssAccent;
    ctx.globalAlpha = opacity;
    if (chapter) {
      ctx.font = font(26, 700);
      ctx.fillText('C H A P T E R', x, y + 16);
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
