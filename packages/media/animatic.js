// 0-cost Storyboard Animatic helpers:
// 1) Camera-aware Ken Burns motion mapping for still first-frame / slate images
// 2) Storyboard Slate Card PNG renderer (headless Chrome with zero-dep RGBA fallback; never needs FFmpeg drawtext)
// 3) Cached 0-cost local Scratch VO synthesis (language-aware macOS say / edge-tts / Windows SAPI with graceful fallback)
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findChrome } from './web-motion.js';
import { locate, run, sayVoices, synthesizeLocalVoice } from './tools.js';

const execFileAsync = promisify(execFile);
const sha = val => createHash('sha256').update(typeof val === 'string' ? val : JSON.stringify(val)).digest('hex');

const escapeHtml = s => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/**
 * Classify shot camera/framing metadata into an Animatic Ken Burns motion directive.
 */
export function classifyAnimaticMove(camera = '', framing = '') {
  const text = `${String(camera ?? '')} ${String(framing ?? '')}`.toLowerCase();
  if (/拉远|后拉|拉镜|后退|拉出|pull\s*back|zoom\s*out|dolly\s*out|crane\s*out/u.test(text)) return 'zoom_out';
  if (/左摇|向左|左移|左推|pan\s*left|truck\s*left|track\s*left/u.test(text)) return 'pan_left';
  if (/右摇|向右|右移|右推|pan\s*right|truck\s*right|track\s*right/u.test(text)) return 'pan_right';
  if (/上摇|向上|升镜|仰摇|tilt\s*up|pedestal\s*up|crane\s*up/u.test(text)) return 'tilt_up';
  if (/下摇|向下|降镜|俯摇|tilt\s*down|pedestal\s*down|crane\s*down/u.test(text)) return 'tilt_down';
  if (/固定|静止|三脚架|定机|黑场|static|locked|still/u.test(text) && !/推|拉|摇|跟|手持/u.test(text)) return 'static';
  return 'zoom_in';
}

/**
 * Build an FFmpeg zoompan filter string that matches the shot's camera direction.
 */
export function buildAnimaticMotionFilter({ camera = '', framing = '', frames = 48, width = 720, height = 1280, fps = 24 } = {}) {
  const n = Math.max(2, Math.round(Number(frames) || 48));
  const move = classifyAnimaticMove(camera, framing);
  let zExpr, xExpr, yExpr;
  switch (move) {
    case 'zoom_out':
      zExpr = `max(1.0,1.08-0.08*on/${n})`;
      xExpr = 'iw/2-(iw/zoom/2)';
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
    case 'pan_left':
      zExpr = '1.08';
      xExpr = `(iw-iw/zoom)*max(0.08,0.92-0.84*on/${n})`;
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
    case 'pan_right':
      zExpr = '1.08';
      xExpr = `(iw-iw/zoom)*min(0.92,0.08+0.84*on/${n})`;
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
    case 'tilt_up':
      zExpr = '1.08';
      xExpr = 'iw/2-(iw/zoom/2)';
      yExpr = `(ih-ih/zoom)*max(0.08,0.92-0.84*on/${n})`;
      break;
    case 'tilt_down':
      zExpr = '1.08';
      xExpr = 'iw/2-(iw/zoom/2)';
      yExpr = `(ih-ih/zoom)*min(0.92,0.08+0.84*on/${n})`;
      break;
    case 'static':
      zExpr = `min(1.02,1+0.02*on/${n})`;
      xExpr = 'iw/2-(iw/zoom/2)';
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
    case 'zoom_in':
    default:
      zExpr = `min(1.07,1+0.07*on/${n})`;
      xExpr = 'iw/2-(iw/zoom/2)';
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
  }
  return {
    move,
    filter: `zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=1:s=${width}x${height}:fps=${fps}`
  };
}

const MOVE_BADGE = {
  zoom_in: '↗ PUSH IN',
  zoom_out: '↙ PULL OUT',
  pan_left: '← PAN LEFT',
  pan_right: '→ PAN RIGHT',
  tilt_up: '↑ TILT UP',
  tilt_down: '↓ TILT DOWN',
  static: '■ LOCKED'
};

/**
 * Build a legible production-style Storyboard Slate Card HTML for shots lacking first_frame/video.
 */
export function buildSlateCardHtml(shot = {}, format = { width: 1280, height: 720 }) {
  const w = format.width || 1280;
  const h = format.height || 720;
  const isPortrait = h > w;
  const isUltraWide = w / h >= 2.0;
  const seq = shot.seq ?? 1;
  const duration = Number(shot.duration) || 3;
  const framing = String(shot.framing || '中景').trim();
  const camera = String(shot.camera || '固定').trim();
  const scene = String(shot.scene || '').trim();
  const action = String(shot.action || shot.image_prompt || '').trim().slice(0, isPortrait ? 180 : 220);
  const line = String(shot.line || '').trim().slice(0, 140);
  const speaker = String(shot.speaker || '').trim();
  const emotion = String(shot.emotion || '').trim().slice(0, 64);
  const characters = Array.isArray(shot.characters) ? shot.characters.filter(Boolean).slice(0, 6) : [];
  const move = classifyAnimaticMove(camera, framing);
  const isBlackCard = /黑场|黑屏/u.test(framing);

  const unit = Math.min(w, h);
  const padX = Math.round(w * (isUltraWide ? 0.055 : 0.07));
  const padY = Math.round(h * (isUltraWide ? 0.07 : 0.065));
  const titleSize = Math.max(18, Math.round(unit * (isPortrait ? 0.048 : 0.052)));
  const bodySize = Math.max(15, Math.round(unit * (isPortrait ? 0.040 : 0.044)));
  const metaSize = Math.max(12, Math.round(unit * (isPortrait ? 0.028 : 0.030)));

  const charHtml = characters.length
    ? characters.map(c => `<span class="pill">${escapeHtml(c)}</span>`).join('')
    : `<span class="pill muted">${isBlackCard ? '纯黑场' : '无人物入画'}</span>`;

  const dialogueHtml = line
    ? `<div class="dialogue"><span class="spk">${escapeHtml(speaker || '台词')}</span><span class="txt">“${escapeHtml(line)}”</span></div>`
    : '';

  return `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${w}px; height: ${h}px; overflow: hidden;
      background: ${isBlackCard ? '#050507' : 'radial-gradient(circle at 20% 15%, #1f2636 0%, #10131a 62%, #0a0c10 100%)'};
      color: #f4f6fb;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif;
    }
    .frame {
      position: relative; width: 100%; height: 100%;
      padding: ${padY}px ${padX}px;
      display: flex; flex-direction: column; justify-content: space-between;
    }
    .safe-box {
      position: absolute; inset: ${Math.round(padY * 0.45)}px ${Math.round(padX * 0.45)}px;
      border: 1px dashed rgba(148, 163, 184, 0.28); border-radius: 10px; pointer-events: none;
    }
    .header {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      border-bottom: 1px solid rgba(148, 163, 184, 0.22); padding-bottom: ${Math.round(metaSize * 0.6)}px;
    }
    .shot-badge {
      display: inline-flex; align-items: center; gap: 10px;
      font-size: ${titleSize}px; font-weight: 800; letter-spacing: 0.04em; color: #f8fafc;
    }
    .tag {
      display: inline-block; padding: 4px 10px; border-radius: 6px;
      background: #f59e0b; color: #09090b; font-size: ${metaSize}px; font-weight: 700;
    }
    .move-tag {
      padding: 4px 10px; border-radius: 6px;
      background: rgba(56, 189, 248, 0.18); border: 1px solid rgba(56, 189, 248, 0.45);
      color: #7dd3fc; font-size: ${metaSize}px; font-weight: 700; letter-spacing: 0.04em;
    }
    .center {
      flex: 1; display: flex; flex-direction: column; justify-content: center; gap: ${Math.round(metaSize * 0.8)}px;
      padding: ${Math.round(metaSize * 0.7)}px 0;
    }
    .meta-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .scene { font-size: ${metaSize}px; color: #fbbf24; font-weight: 600; margin-right: 6px; }
    .pill {
      padding: 3px 10px; border-radius: 999px; font-size: ${metaSize}px;
      background: rgba(255, 255, 255, 0.1); border: 1px solid rgba(255, 255, 255, 0.16); color: #e2e8f0;
    }
    .pill.muted { color: #94a3b8; }
    .action {
      font-size: ${bodySize}px; line-height: 1.5; color: #f1f5f9; font-weight: 500;
      border-left: 4px solid #f59e0b; padding-left: ${Math.round(bodySize * 0.65)}px;
    }
    .dialogue {
      padding: ${Math.round(metaSize * 0.65)}px ${Math.round(metaSize * 0.9)}px;
      border-radius: 10px; background: rgba(15, 23, 42, 0.72); border: 1px solid rgba(248, 250, 252, 0.18);
      font-size: ${Math.round(bodySize * 0.94)}px; line-height: 1.45;
    }
    .spk { color: #38bdf8; font-weight: 700; margin-right: 8px; }
    .txt { color: #fef08a; }
    .footer {
      display: flex; align-items: center; justify-content: space-between;
      font-size: ${metaSize}px; color: #94a3b8;
      border-top: 1px solid rgba(148, 163, 184, 0.18); padding-top: ${Math.round(metaSize * 0.5)}px;
    }
  </style></head><body>
    <div class="frame">
      <div class="safe-box"></div>
      <div class="header">
        <div class="shot-badge">
          <span class="tag">ANIMATIC</span>
          <span>#${String(seq).padStart(2, '0')} · ${escapeHtml(framing)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="move-tag">${escapeHtml(MOVE_BADGE[move] || 'ANIMATIC')}</span>
          <span class="pill">${duration.toFixed(1)}s</span>
        </div>
      </div>
      <div class="center">
        <div class="meta-row">
          ${scene ? `<span class="scene">【${escapeHtml(scene)}】</span>` : ''}
          ${charHtml}
        </div>
        <div class="action">${escapeHtml(action || '（分镜占位：待补充画面动作）')}</div>
        ${dialogueHtml}
      </div>
      <div class="footer">
        <span>运镜：${escapeHtml(camera)}</span>
        <span>${emotion ? '情绪：' + escapeHtml(emotion) : '0 成本动态故事板预演'}</span>
      </div>
    </div>
  </body></html>`;
}

// 5x7 ASCII glyphs for zero-dep builtin slate PNG fallback.
const GLYPHS = {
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
  '#': [0x0a, 0x0a, 0x1f, 0x0a, 0x1f, 0x0a, 0x0a],
  'S': [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  'H': [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  'O': [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  'T': [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
};

function fillRect(buf, w, h, x0, y0, rw, rh, [r, g, b], alpha = 1) {
  const sx = Math.max(0, Math.floor(x0)), sy = Math.max(0, Math.floor(y0));
  const ex = Math.min(w, Math.ceil(x0 + rw)), ey = Math.min(h, Math.ceil(y0 + rh));
  for (let y = sy; y < ey; y++) {
    for (let x = sx; x < ex; x++) {
      const idx = (y * w + x) * 4;
      buf[idx] = Math.round(buf[idx] * (1 - alpha) + r * alpha);
      buf[idx + 1] = Math.round(buf[idx + 1] * (1 - alpha) + g * alpha);
      buf[idx + 2] = Math.round(buf[idx + 2] * (1 - alpha) + b * alpha);
      buf[idx + 3] = 255;
    }
  }
}

async function renderBuiltinSlatePng({ shot, format, output, signal, step }) {
  const w = format.width || 1280;
  const h = format.height || 720;
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const t = y / Math.max(1, h - 1);
    const r = Math.round(28 * (1 - t) + 12 * t);
    const g = Math.round(33 * (1 - t) + 15 * t);
    const b = Math.round(46 * (1 - t) + 22 * t);
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      buf[idx] = r; buf[idx + 1] = g; buf[idx + 2] = b; buf[idx + 3] = 255;
    }
  }
  const marginX = Math.round(w * 0.06);
  const marginY = Math.round(h * 0.08);
  // Subtle safe-frame border & amber clapper accent bar
  fillRect(buf, w, h, marginX, marginY, w - marginX * 2, 6, [245, 158, 11], 0.92);
  fillRect(buf, w, h, marginX, h - marginY - 4, w - marginX * 2, 4, [148, 163, 184], 0.35);
  fillRect(buf, w, h, marginX, Math.round(h * 0.28), Math.round(w * 0.88), Math.round(h * 0.44), [255, 255, 255], 0.07);
  // Draw "SHOT #NN" in center-top
  const label = `SHOT #${String(shot.seq ?? 1).padStart(2, '0')}`;
  const scale = Math.max(4, Math.round(Math.min(w, h) / 72));
  const cw = 6 * scale;
  const startX = Math.round((w - label.length * cw) / 2);
  const startY = Math.round(h * 0.44);
  label.split('').forEach((ch, ci) => {
    const rows = GLYPHS[ch];
    if (!rows) return;
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 5; c++) {
        if ((rows[r] >> (4 - c)) & 1) {
          fillRect(buf, w, h, startX + ci * cw + c * scale, startY + r * scale, scale, scale, [248, 250, 252], 0.95);
        }
      }
    }
  });
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const part = `${output}.${process.pid}.${Math.random().toString(36).slice(2, 6)}.part.png`;
  try {
    await run('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${h}`, '-i', 'pipe:0',
      '-frames:v', '1', part
    ], { step, signal, input: buf });
    fs.renameSync(part, output);
  } finally {
    fs.rmSync(part, { force: true });
  }
  return { engine: 'builtin', file: output, width: w, height: h };
}

/**
 * Render a cached PNG storyboard slate card for a shot (Chrome headless when available, builtin fallback otherwise).
 */
export async function renderSlateCardImage({ shot = {}, format = { width: 1280, height: 720 }, cacheDir, engine = 'auto', signal, step = 'animatic_slate' }) {
  const key = sha({
    v: 1,
    seq: shot.seq ?? 1,
    duration: Number(shot.duration) || 3,
    framing: shot.framing ?? '',
    camera: shot.camera ?? '',
    scene: shot.scene ?? '',
    characters: shot.characters ?? [],
    action: shot.action ?? '',
    line: shot.line ?? '',
    speaker: shot.speaker ?? '',
    emotion: shot.emotion ?? '',
    w: format.width,
    h: format.height,
    engine
  }).slice(0, 24);
  fs.mkdirSync(cacheDir, { recursive: true });
  const outFile = path.join(cacheDir, `slate-${key}.png`);
  if (fs.existsSync(outFile) && fs.statSync(outFile).size > 200) {
    return { engine: 'cached', file: outFile, reused: true };
  }
  const chromePath = engine === 'builtin' ? null : findChrome();
  if (chromePath) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-slate-'));
    try {
      const htmlFile = path.join(tmpDir, 'slate.html');
      const tmpPng = path.join(tmpDir, 'slate.png');
      fs.writeFileSync(htmlFile, buildSlateCardHtml(shot, format), 'utf8');
      await execFileAsync(chromePath, [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--hide-scrollbars',
        `--window-size=${format.width},${format.height}`,
        `--screenshot=${tmpPng}`,
        'file://' + htmlFile
      ], { timeout: 30_000, signal });
      if (fs.existsSync(tmpPng) && fs.statSync(tmpPng).size > 200) {
        fs.copyFileSync(tmpPng, outFile);
        return { engine: 'chrome', file: outFile, reused: false };
      }
    } catch {
      // Fall back cleanly to zero-dependency builtin slate card.
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
  return renderBuiltinSlatePng({ shot, format, output: outFile, signal, step });
}

let cachedSayVoices = null;

async function pickScratchVoiceName({ text, speaker, voiceCast = {}, defaultVoice = null }) {
  if (speaker && voiceCast && typeof voiceCast[speaker] === 'string' && voiceCast[speaker].trim()) {
    return voiceCast[speaker].trim();
  }
  if (defaultVoice && String(defaultVoice).trim()) return String(defaultVoice).trim();
  const tools = locate();
  if (!tools.say) return null;
  if (!cachedSayVoices) {
    try { cachedSayVoices = await sayVoices(); } catch { cachedSayVoices = []; }
  }
  if (!cachedSayVoices.length) return null;
  const asciiLetters = (String(text).match(/[A-Za-z]/g) || []).length;
  const cjkChars = (String(text).match(/[\u4e00-\u9fff]/g) || []).length;
  const isEnglish = asciiLetters > cjkChars * 2 && asciiLetters >= 3;
  if (isEnglish) {
    const preferredEn = cachedSayVoices.find(v => /^(Samantha|Daniel|Alex|Karen|Moira)$/i.test(v.name))
      || cachedSayVoices.find(v => /^en_/i.test(v.language));
    if (preferredEn) return preferredEn.name;
  }
  const preferredZh = cachedSayVoices.find(v => /^zh_CN$/i.test(v.language) && /Tingting|Meijia|Sinji/i.test(v.name))
    || cachedSayVoices.find(v => /^zh_CN$/i.test(v.language));
  return preferredZh?.name ?? cachedSayVoices[0]?.name ?? null;
}

/**
 * Synthesize a cached 0-cost local scratch voiceover file for Animatic preview.
 * Never throws on missing TTS engine; returns { ok: false, reason } for clean fallback.
 */
export async function synthesizeScratchVoice({ text, speaker = '', voiceCast = {}, defaultVoice = null, cacheDir, signal, offlineOnly = false }) {
  const cleanText = String(text ?? '').trim();
  if (!cleanText) return { ok: false, reason: 'empty_line' };
  const tools = locate();
  if (offlineOnly && !tools.say && !tools.windowsSapi) return { ok: false, reason: 'no_offline_tts' };
  if (!tools.say && !tools.edgeTts && process.platform !== 'win32') {
    return { ok: false, reason: 'no_local_tts' };
  }
  const pickedVoice = await pickScratchVoiceName({ text: cleanText, speaker, voiceCast, defaultVoice });
  const ext = tools.say ? 'm4a' : !offlineOnly && tools.edgeTts ? 'mp3' : 'wav';
  const key = sha({ v: 1, text: cleanText, voice: pickedVoice || 'auto', ext }).slice(0, 24);
  fs.mkdirSync(cacheDir, { recursive: true });
  const outFile = path.join(cacheDir, `vo-${key}.${ext}`);
  if (fs.existsSync(outFile) && fs.statSync(outFile).size > 200) {
    return { ok: true, file: outFile, voice: pickedVoice, reused: true };
  }
  try {
    const res = await synthesizeLocalVoice({
      text: cleanText,
      voice: pickedVoice || null,
      engine: offlineOnly ? (tools.say ? 'macos-say' : 'windows-sapi') : 'auto',
      output: outFile,
      signal
    });
    return { ok: true, file: res.file, voice: res.voice, engine: res.engine, reused: false };
  } catch (err) {
    return { ok: false, reason: err?.code || 'tts_failed', message: err?.message || String(err) };
  }
}
