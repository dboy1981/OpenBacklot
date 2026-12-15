// Deterministic local Web/Code Motion Shot renderer.
// Supports built-in declarative templates (title_card, chapter_card, chat_bubble, countdown)
// and custom_html via headless Chrome (when available) or zero-dependency RGBA+FFmpeg builtin fallback.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { formatFor } from './compose.js';
import { run, MediaError } from './tools.js';

const execFileAsync = promisify(execFile);

export const WEB_MOTION_TEMPLATES = ['title_card', 'chapter_card', 'chat_bubble', 'countdown', 'custom_html'];

export const WEB_MOTION_THEMES = {
  midnight: { bg1: [10, 18, 42], bg2: [3, 6, 16], accent: [96, 165, 250], text: '#f8fafc', muted: '#94a3b8', cssBg: 'linear-gradient(160deg, #0a122a 0%, #030610 100%)', cssAccent: '#60a5fa' },
  amber_noir: { bg1: [34, 22, 12], bg2: [8, 8, 12], accent: [245, 158, 11], text: '#fef3c7', muted: '#d6d3d1', cssBg: 'linear-gradient(160deg, #22160c 0%, #08080c 100%)', cssAccent: '#f59e0b' },
  crimson_alert: { bg1: [48, 10, 18], bg2: [10, 4, 8], accent: [239, 68, 68], text: '#fef2f2', muted: '#fca5a5', cssBg: 'linear-gradient(160deg, #300a12 0%, #0a0408 100%)', cssAccent: '#ef4444' },
  clean_paper: { bg1: [244, 241, 234], bg2: [226, 221, 212], accent: [24, 24, 27], text: '#18181b', muted: '#52525b', cssBg: 'linear-gradient(160deg, #f4f1ea 0%, #e2ddd4 100%)', cssAccent: '#18181b' }
};

const escapeHtml = s => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

export function findChrome() {
  const candidates = [
    process.env.OPENBACKLOT_CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  return null;
}

export function buildWebMotionHtml(spec = {}, format = formatFor('final', spec.aspectRatio || 'portrait')) {
  if (spec.template === 'custom_html' && typeof spec.html === 'string' && spec.html.trim()) {
    return spec.html;
  }
  const theme = WEB_MOTION_THEMES[spec.theme] ?? WEB_MOTION_THEMES.midnight;
  const title = escapeHtml(spec.title || 'OpenBacklot');
  const subtitle = escapeHtml(spec.subtitle || '');
  const lines = Array.isArray(spec.lines) ? spec.lines : [];
  const tpl = WEB_MOTION_TEMPLATES.includes(spec.template) ? spec.template : 'title_card';

  const baseCss = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: ${format.width}px; height: ${format.height}px; overflow: hidden; background: ${theme.cssBg}; color: ${theme.text}; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif; }
    .stage { position: relative; width: 100%; height: 100%; display: flex; flex-direction: column; justify-content: center; align-items: center; padding: 10%; }
    .glow { position: absolute; width: 65%; aspect-ratio: 1; border-radius: 50%; background: radial-gradient(circle, ${theme.cssAccent}33 0%, transparent 70%); top: 18%; left: 18%; filter: blur(28px); }
    .bar { width: 72px; height: 5px; border-radius: 999px; background: ${theme.cssAccent}; margin-bottom: 24px; }
    h1 { font-size: ${Math.round(format.width * 0.072)}px; line-height: 1.25; font-weight: 700; text-align: center; letter-spacing: 0.03em; z-index: 1; }
    p.sub { margin-top: 18px; font-size: ${Math.round(format.width * 0.036)}px; line-height: 1.5; color: ${theme.muted}; text-align: center; max-width: 86%; z-index: 1; }
  `;

  if (tpl === 'chapter_card') {
    return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}
      .stage { align-items: flex-start; padding: 14%; }
      h1 { text-align: left; font-size: ${Math.round(format.width * 0.068)}px; }
      p.sub { text-align: left; }
    </style></head><body><div class="stage"><div class="glow"></div><div class="bar"></div><h1>${title}</h1>${subtitle ? `<p class="sub">${subtitle}</p>` : ''}</div></body></html>`;
  }

  if (tpl === 'chat_bubble') {
    const bubbles = (lines.length ? lines : [
      { sender: '对方', text: title || '今晚末班车见', side: 'left' },
      ...(subtitle ? [{ sender: '我', text: subtitle, side: 'right' }] : [])
    ]).slice(0, 8).map(item => {
      const side = item.side === 'right' ? 'right' : 'left';
      const sender = item.sender ? `<div class="sender">${escapeHtml(item.sender)}</div>` : '';
      return `<div class="msg ${side}">${sender}<div class="bubble">${escapeHtml(item.text ?? item)}</div></div>`;
    }).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}
      .stage { justify-content: flex-start; padding: 10% 7%; gap: 18px; }
      .phone-head { width: 100%; text-align: center; padding-bottom: 14px; border-bottom: 1px solid rgba(255,255,255,0.14); font-size: ${Math.round(format.width * 0.038)}px; font-weight: 600; color: ${theme.muted}; }
      .chat { width: 100%; display: flex; flex-direction: column; gap: 16px; margin-top: 10px; z-index: 1; }
      .msg { display: flex; flex-direction: column; max-width: 80%; }
      .msg.left { align-self: flex-start; align-items: flex-start; }
      .msg.right { align-self: flex-end; align-items: flex-end; }
      .sender { font-size: ${Math.round(format.width * 0.026)}px; color: ${theme.muted}; margin-bottom: 5px; }
      .bubble { padding: 14px 18px; border-radius: 18px; font-size: ${Math.round(format.width * 0.036)}px; line-height: 1.45; background: rgba(255,255,255,0.12); color: ${theme.text}; }
      .msg.right .bubble { background: ${theme.cssAccent}; color: #09090b; font-weight: 500; }
    </style></head><body><div class="stage"><div class="phone-head">${title}</div><div class="chat">${bubbles}</div></div></body></html>`;
  }

  if (tpl === 'countdown') {
    const countText = escapeHtml(spec.countdownText || spec.startSeconds || '00:03');
    return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}
      .timer { font-size: ${Math.round(format.width * 0.16)}px; font-weight: 800; letter-spacing: 0.06em; color: ${theme.cssAccent}; font-variant-numeric: tabular-nums; z-index: 1; }
    </style></head><body><div class="stage"><div class="glow"></div><div class="timer">${countText}</div>${title ? `<p class="sub">${title}</p>` : ''}</div></body></html>`;
  }

  return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}</style></head><body><div class="stage"><div class="glow"></div><div class="bar"></div><h1>${title}</h1>${subtitle ? `<p class="sub">${subtitle}</p>` : ''}</div></body></html>`;
}

// Minimal 5x7 bitmap glyphs for builtin fallback (digits, uppercase/ASCII punctuation).
const GLYPHS_5X7 = {
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  ':': [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x04]
};

function drawRect(buf, w, h, rx, ry, rw, rh, [r, g, b], alpha = 1) {
  const x0 = Math.max(0, Math.floor(rx)), y0 = Math.max(0, Math.floor(ry));
  const x1 = Math.min(w, Math.ceil(rx + rw)), y1 = Math.min(h, Math.ceil(ry + rh));
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * w + x) * 4;
      buf[idx] = Math.round(buf[idx] * (1 - alpha) + r * alpha);
      buf[idx + 1] = Math.round(buf[idx + 1] * (1 - alpha) + g * alpha);
      buf[idx + 2] = Math.round(buf[idx + 2] * (1 - alpha) + b * alpha);
    }
  }
}

function drawGlyphText(buf, w, h, text, cx, cy, scale, color, alpha = 1) {
  const chars = String(text).split('');
  const cw = 6 * scale;
  const startX = Math.round(cx - (chars.length * cw) / 2);
  const startY = Math.round(cy - (7 * scale) / 2);
  chars.forEach((ch, ci) => {
    const rows = GLYPHS_5X7[ch];
    if (!rows) return;
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 5; c++) {
        if ((rows[r] >> (4 - c)) & 1) {
          drawRect(buf, w, h, startX + ci * cw + c * scale, startY + r * scale, scale, scale, color, alpha);
        }
      }
    }
  });
}

async function renderBuiltinFrames({ spec, format, duration, output, signal, step }) {
  const w = format.width;
  const h = format.height;
  const fps = format.fps || 24;
  const totalFrames = Math.max(12, Math.round(duration * fps));
  const theme = WEB_MOTION_THEMES[spec.theme] ?? WEB_MOTION_THEMES.midnight;
  const tpl = WEB_MOTION_TEMPLATES.includes(spec.template) ? spec.template : 'title_card';
  const particles = Array.from({ length: 18 }, (_, i) => ({
    x: ((i * 73 + 19) % 100) / 100,
    y: ((i * 41 + 37) % 100) / 100,
    speed: 0.04 + (i % 5) * 0.015,
    size: 2 + (i % 3) * 2
  }));

  // Precompute static gradient background for speed.
  const baseBg = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const t = y / Math.max(1, h - 1);
    const r = Math.round(theme.bg1[0] * (1 - t) + theme.bg2[0] * t);
    const g = Math.round(theme.bg1[1] * (1 - t) + theme.bg2[1] * t);
    const b = Math.round(theme.bg1[2] * (1 - t) + theme.bg2[2] * t);
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      baseBg[idx] = r; baseBg[idx + 1] = g; baseBg[idx + 2] = b; baseBg[idx + 3] = 255;
    }
  }

  fs.mkdirSync(path.dirname(output), { recursive: true });
  const part = output + '.part.mp4';
  fs.rmSync(part, { force: true });

  const frameBytes = w * h * 4;
  const rawFrames = Buffer.alloc(frameBytes * totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    const tSec = f / fps;
    const progress = f / Math.max(1, totalFrames - 1);
    const fadeIn = Math.min(1, tSec / 0.5);
    const fadeOut = Math.min(1, (duration - tSec) / 0.5);
    const vis = Math.max(0, Math.min(fadeIn, fadeOut));

    const frame = rawFrames.subarray(f * frameBytes, (f + 1) * frameBytes);
    baseBg.copy(frame);

    // Floating light particles
    for (const p of particles) {
      const py = ((p.y - tSec * p.speed) % 1 + 1) % 1;
      const px = p.x + Math.sin(tSec * 1.4 + p.x * 6) * 0.015;
      drawRect(frame, w, h, px * w, py * h, p.size, p.size, theme.accent, 0.35 * vis);
    }

    // Accent reveal bar and stylized layout blocks
    const barW = Math.round(w * 0.22 * Math.min(1, progress * 2.5));
    if (tpl === 'chat_bubble') {
      const count = Math.min(4, Math.max(2, (spec.lines?.length ?? 2)));
      for (let i = 0; i < count; i++) {
        const appear = Math.max(0, Math.min(1, (progress * (count + 0.6) - i * 0.7)));
        if (appear <= 0) continue;
        const isRight = i % 2 === 1;
        const bw = Math.round(w * 0.62);
        const bh = Math.round(h * 0.08);
        const bx = isRight ? w - Math.round(w * 0.08) - bw : Math.round(w * 0.08);
        const by = Math.round(h * 0.2 + i * (bh + h * 0.04));
        drawRect(frame, w, h, bx, by, bw, bh, isRight ? theme.accent : [255, 255, 255], (isRight ? 0.75 : 0.16) * appear * vis);
      }
    } else if (tpl === 'countdown') {
      const startSec = Math.max(1, Number(spec.startSeconds) || Math.ceil(duration));
      const rem = Math.max(0, Math.ceil(startSec - tSec));
      const label = `00:${String(rem).padStart(2, '0')}`;
      drawGlyphText(frame, w, h, label, w / 2, h * 0.46, Math.max(6, Math.round(w / 70)), theme.accent, vis);
      drawRect(frame, w, h, (w - barW) / 2, h * 0.58, barW, 5, theme.accent, 0.85 * vis);
    } else {
      // title_card / chapter_card / custom_html fallback card
      const cardW = Math.round(w * 0.76);
      const cardH = Math.round(h * 0.22);
      const cardX = tpl === 'chapter_card' ? Math.round(w * 0.1) : Math.round((w - cardW) / 2);
      const cardY = Math.round((h - cardH) / 2);
      drawRect(frame, w, h, cardX, cardY, cardW, cardH, [255, 255, 255], 0.08 * vis);
      drawRect(frame, w, h, cardX, cardY, barW, 5, theme.accent, 0.9 * vis);
    }

    // Subtle overall fade to black at boundaries
    if (vis < 1) {
      for (let i = 0; i < frame.length; i += 4) {
        frame[i] = Math.round(frame[i] * vis);
        frame[i + 1] = Math.round(frame[i + 1] * vis);
        frame[i + 2] = Math.round(frame[i + 2] * vis);
      }
    }
  }

  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${h}`, '-r', String(fps), '-i', 'pipe:0',
    '-f', 'lavfi', '-t', duration.toFixed(3), '-i', 'anullsrc=r=44100:cl=stereo',
    '-map', '0:v', '-map', '1:a',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(format.crf ?? 22), '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
    '-movflags', '+faststart', part
  ], { step, signal, input: rawFrames });
  fs.renameSync(part, output);
  return { engine: 'builtin', duration, width: w, height: h, fps };
}

async function renderViaChrome({ chromePath, html, format, duration, output, signal, step }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-web-motion-'));
  try {
    const htmlFile = path.join(tmpDir, 'scene.html');
    const pngFile = path.join(tmpDir, 'frame.png');
    fs.writeFileSync(htmlFile, html, 'utf8');
    await execFileAsync(chromePath, [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--hide-scrollbars',
      `--window-size=${format.width},${format.height}`,
      `--screenshot=${pngFile}`,
      'file://' + htmlFile
    ], { timeout: 45_000, signal });
    if (!fs.existsSync(pngFile)) throw new Error('Chrome 未生成截图');

    fs.mkdirSync(path.dirname(output), { recursive: true });
    const part = output + '.part.mp4';
    fs.rmSync(part, { force: true });
    const fadeOutSt = Math.max(0, duration - 0.45).toFixed(3);
    const vf = `scale=${format.width}:${format.height}:force_original_aspect_ratio=decrease,pad=${format.width}:${format.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fade=t=in:st=0:d=0.4,fade=t=out:st=${fadeOutSt}:d=0.45,format=yuv420p`;
    await run('ffmpeg', [
      '-y', '-v', 'error',
      '-loop', '1', '-t', duration.toFixed(3), '-i', pngFile,
      '-f', 'lavfi', '-t', duration.toFixed(3), '-i', 'anullsrc=r=44100:cl=stereo',
      '-vf', vf, '-map', '0:v', '-map', '1:a',
      '-r', String(format.fps || 24),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(format.crf ?? 20), '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
      '-movflags', '+faststart', part
    ], { step, signal });
    fs.renameSync(part, output);
    return { engine: 'chrome', duration, width: format.width, height: format.height, fps: format.fps || 24 };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Render a deterministic Web/Code Motion MP4 locally.
 */
export async function renderWebMotion({ spec = {}, output, signal, step = 'web_motion' }) {
  const duration = Math.min(15, Math.max(1, Number(spec.duration) || 3));
  const format = formatFor(spec.mode || 'final', spec.aspectRatio || 'portrait');
  const requested = spec.engine || process.env.OPENBACKLOT_WEB_MOTION_ENGINE || 'auto';
  if (!['auto', 'builtin', 'chrome'].includes(requested)) {
    throw new MediaError('INPUT_INVALID', 'engine 须为 auto、builtin 或 chrome', { step });
  }
  const html = buildWebMotionHtml(spec, format);
  const chromePath = findChrome();
  const useChrome = requested === 'chrome' || (requested === 'auto' && spec.template === 'custom_html' && Boolean(chromePath));
  if (requested === 'chrome' && !chromePath) {
    throw new MediaError('TOOL_MISSING', '未检测到本机 Chrome/Chromium，请改用 builtin 引擎或设置 OPENBACKLOT_CHROME', { step });
  }
  if (useChrome && chromePath) {
    try {
      const res = await renderViaChrome({ chromePath, html, format, duration, output, signal, step });
      return { ...res, html };
    } catch (error) {
      if (requested === 'chrome') throw error;
    }
  }
  const res = await renderBuiltinFrames({ spec, format, duration, output, signal, step });
  return { ...res, html };
}
