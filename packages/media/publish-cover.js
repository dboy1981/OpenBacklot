// Styled poster cover renderer for multi-platform publishing release packs.
// Composites a high-resolution video frame with safe-area-aware bold typography,
// episode/category badges, and cinematic gradient framing using OpenBacklot's
// strictly offline sandboxed headless Chrome pool. Falls back cleanly to the raw
// aspect-matched FFmpeg frame when Chrome is unavailable.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { findChrome, pagePool, removeDirWithRetry } from './headless-page.js';

export const COVER_STYLES = Object.freeze([
  'drama_poster',
  'editorial',
  'bold_hook',
  'split_bottom',
  'cinematic',
  'raw'
]);

export const COVER_PLACEMENTS = Object.freeze([
  'auto',
  'lower_third',
  'bottom',
  'top'
]);

export function normalizeCoverStyle(raw) {
  const key = String(raw ?? 'drama_poster').trim().toLowerCase();
  if (!key || key === 'auto' || key === 'poster') return 'drama_poster';
  if (COVER_STYLES.includes(key)) return key;
  return 'drama_poster';
}

export function normalizeCoverPlacement(raw) {
  const key = String(raw ?? 'auto').trim().toLowerCase();
  if (!key || key === 'auto') return 'auto';
  if (COVER_PLACEMENTS.includes(key)) return key;
  return 'auto';
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cleanLine(text, maxLen) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length <= maxLen ? s : s.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
}

export function buildPublishCoverHtml({
  imageDataUri,
  width = 1080,
  height = 1920,
  style = 'drama_poster',
  placement = 'auto',
  title = '',
  subtitle = '',
  badge = '',
  accent = null
} = {}) {
  const cleanStyle = normalizeCoverStyle(style);
  const cleanPlacement = normalizeCoverPlacement(placement);
  const effectivePlacement = cleanPlacement === 'auto'
    ? (cleanStyle === 'split_bottom' ? 'bottom' : 'lower_third')
    : cleanPlacement;
  const portrait = height > width;
  const squareish = Math.abs(width / height - 0.75) < 0.12; // 3:4 Xiaohongshu
  const safeTitle = escapeHtml(cleanLine(title, portrait ? 26 : 34));
  const safeSub = escapeHtml(cleanLine(subtitle, portrait ? 34 : 44));
  const safeBadge = escapeHtml(cleanLine(badge, 18));

  const titleLen = cleanLine(title, 40).length;
  const baseTitlePx = portrait
    ? (squareish ? (titleLen <= 10 ? 94 : titleLen <= 16 ? 78 : 64) : (titleLen <= 10 ? 104 : titleLen <= 16 ? 86 : 70))
    : (titleLen <= 12 ? 84 : titleLen <= 20 ? 68 : 56);
  const subPx = Math.round(baseTitlePx * 0.42);
  const badgePx = Math.round(Math.min(width, height) * 0.032);
  const padX = Math.round(width * (cleanStyle === 'split_bottom' ? 0.052 : 0.075));
  const padTop = Math.round(height * (
    effectivePlacement === 'top'
      ? (portrait ? 0.065 : 0.06)
      : (portrait ? (squareish ? 0.065 : 0.145) : 0.08)
  ));
  const padBottom = Math.round(height * (
    effectivePlacement === 'bottom'
      ? (portrait ? (squareish ? 0.05 : 0.048) : 0.06)
      : (portrait ? (squareish ? 0.085 : 0.24) : 0.10)
  ));

  const accents = {
    drama_poster: accent || '#f59e0b',
    editorial: accent || '#ff2442',
    bold_hook: accent || '#facc15',
    split_bottom: accent || '#facc15',
    cinematic: accent || '#e2e8f0'
  };
  const primaryAccent = accents[cleanStyle] || '#f59e0b';

  const styleCss = {
    drama_poster: `
      .scrim {
        background:
          linear-gradient(180deg, rgba(8,10,18,0.52) 0%, rgba(8,10,18,0.06) 28%, rgba(8,10,18,0.12) 52%, rgba(8,10,18,0.88) 100%);
      }
      .badge {
        background: ${primaryAccent};
        color: #111827;
        font-weight: 800;
        padding: 10px 22px;
        border-radius: 999px;
        box-shadow: 0 8px 24px rgba(0,0,0,0.35);
      }
      .title {
        color: #ffffff;
        font-weight: 900;
        text-shadow: 0 6px 24px rgba(0,0,0,0.75), 0 2px 4px rgba(0,0,0,0.9);
        letter-spacing: -0.02em;
      }
      .accent-bar {
        width: 96px;
        height: 8px;
        border-radius: 999px;
        background: ${primaryAccent};
        margin-bottom: 22px;
        box-shadow: 0 4px 16px rgba(245,158,11,0.5);
      }
      .subtitle {
        color: rgba(255,255,255,0.92);
        font-weight: 600;
        text-shadow: 0 3px 12px rgba(0,0,0,0.8);
      }
    `,
    editorial: `
      .scrim {
        background:
          linear-gradient(180deg, rgba(15,23,42,0.45) 0%, rgba(15,23,42,0.08) 34%, rgba(15,23,42,0.15) 60%, rgba(15,23,42,0.78) 100%);
      }
      .badge {
        background: rgba(255,255,255,0.94);
        color: #0f172a;
        font-weight: 800;
        padding: 10px 22px;
        border-radius: 12px;
        border-left: 8px solid ${primaryAccent};
        box-shadow: 0 10px 28px rgba(0,0,0,0.28);
      }
      .card-wrap {
        background: rgba(255,255,255,0.95);
        color: #0f172a;
        padding: 28px 34px;
        border-radius: 24px;
        box-shadow: 0 18px 44px rgba(0,0,0,0.38);
        border-top: 8px solid ${primaryAccent};
      }
      .title {
        color: #0f172a;
        font-weight: 900;
        letter-spacing: -0.02em;
      }
      .subtitle {
        color: #334155;
        font-weight: 600;
      }
    `,
    bold_hook: `
      .scrim {
        background:
          radial-gradient(circle at 50% 42%, rgba(0,0,0,0.04) 0%, rgba(0,0,0,0.58) 100%),
          linear-gradient(180deg, rgba(0,0,0,0.55) 0%, rgba(0,0,0,0.08) 30%, rgba(0,0,0,0.82) 100%);
      }
      .badge {
        background: #ef4444;
        color: #ffffff;
        font-weight: 900;
        padding: 10px 24px;
        border-radius: 10px;
        transform: rotate(-2deg);
        box-shadow: 0 8px 22px rgba(239,68,68,0.45);
      }
      .title {
        color: ${primaryAccent};
        font-weight: 900;
        -webkit-text-stroke: ${Math.max(3, Math.round(baseTitlePx * 0.045))}px #0b0f19;
        paint-order: stroke fill;
        text-shadow: 0 10px 26px rgba(0,0,0,0.85);
        letter-spacing: -0.01em;
      }
      .subtitle {
        display: inline-block;
        background: rgba(11,15,25,0.86);
        color: #ffffff;
        padding: 10px 22px;
        border-radius: 12px;
        font-weight: 700;
        border: 2px solid rgba(250,204,21,0.55);
      }
    `,
    split_bottom: `
      .scrim {
        background:
          linear-gradient(180deg, rgba(10,8,6,0) 0%, rgba(10,8,6,0) 64%, rgba(10,8,6,0.62) 81%, rgba(10,8,6,0.92) 100%);
      }
      .content {
        align-items: center;
      }
      .bottom-block {
        text-align: center;
      }
      .badge {
        background: linear-gradient(135deg, #ef4444, #dc2626);
        color: #ffffff;
        font-weight: 900;
        padding: 9px 22px;
        border-radius: 10px;
        box-shadow: 0 8px 20px rgba(0,0,0,0.45);
      }
      .title {
        color: ${primaryAccent};
        font-weight: 900;
        -webkit-text-stroke: ${Math.max(3, Math.round(baseTitlePx * 0.05))}px #0c0a09;
        paint-order: stroke fill;
        text-shadow: 0 8px 24px rgba(0,0,0,0.9);
        letter-spacing: -0.01em;
      }
      .subtitle {
        display: inline-block;
        background: rgba(16,13,10,0.88);
        color: #fef3c7;
        padding: 11px 26px;
        border-radius: 999px;
        font-weight: 700;
        border: 2px solid rgba(250,204,21,0.65);
        box-shadow: 0 8px 20px rgba(0,0,0,0.55);
      }
    `,
    cinematic: `
      .scrim {
        background:
          linear-gradient(180deg, rgba(0,0,0,0.68) 0%, rgba(0,0,0,0.04) 26%, rgba(0,0,0,0.08) 60%, rgba(0,0,0,0.92) 100%);
      }
      .badge {
        background: rgba(15,23,42,0.62);
        color: rgba(248,250,252,0.92);
        border: 1.5px solid rgba(255,255,255,0.34);
        font-weight: 600;
        letter-spacing: 0.12em;
        padding: 9px 20px;
        border-radius: 6px;
      }
      .title {
        color: #f8fafc;
        font-family: "Songti SC", "STSong", "Noto Serif CJK SC", Georgia, serif;
        font-weight: 800;
        letter-spacing: 0.06em;
        text-shadow: 0 6px 26px rgba(0,0,0,0.88);
      }
      .accent-bar {
        width: 140px;
        height: 2px;
        background: rgba(248,250,252,0.55);
        margin-bottom: 20px;
      }
      .subtitle {
        color: rgba(226,232,240,0.88);
        font-weight: 500;
        letter-spacing: 0.05em;
        text-shadow: 0 3px 12px rgba(0,0,0,0.85);
      }
    `
  }[cleanStyle] || '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: #0b0f19;
    font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .frame {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }
  .bg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .scrim {
    position: absolute;
    inset: 0;
  }
  .content {
    position: relative;
    z-index: 2;
    width: 100%;
    height: 100%;
    padding: ${padTop}px ${padX}px ${padBottom}px;
    display: flex;
    flex-direction: ${effectivePlacement === 'top' ? 'column-reverse' : 'column'};
    justify-content: space-between;
    align-items: flex-start;
  }
  .top-row {
    display: flex;
    align-items: center;
    gap: 14px;
    width: 100%;
  }
  .badge {
    font-size: ${badgePx}px;
    line-height: 1.2;
    display: inline-block;
  }
  .bottom-block {
    width: 100%;
    max-width: 100%;
  }
  .title {
    font-size: ${baseTitlePx}px;
    line-height: 1.16;
    word-break: break-word;
    overflow-wrap: anywhere;
  }
  .subtitle {
    margin-top: 18px;
    font-size: ${subPx}px;
    line-height: 1.35;
    word-break: break-word;
  }
  ${styleCss}
</style>
</head>
<body>
  <div class="frame">
    <img class="bg" src="${imageDataUri}" alt="">
    <div class="scrim"></div>
    <div class="content">
      <div class="top-row">
        ${safeBadge ? `<span class="badge">${safeBadge}</span>` : ''}
      </div>
      <div class="bottom-block">
        ${cleanStyle === 'editorial'
          ? `<div class="card-wrap">${safeTitle ? `<div class="title">${safeTitle}</div>` : ''}${safeSub ? `<div class="subtitle">${safeSub}</div>` : ''}</div>`
          : `${cleanStyle === 'drama_poster' || cleanStyle === 'cinematic' ? '<div class="accent-bar"></div>' : ''}${safeTitle ? `<div class="title">${safeTitle}</div>` : ''}${safeSub ? `<div class="subtitle">${safeSub}</div>` : ''}`
        }
      </div>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Render a styled poster cover JPEG from a base aspect-matched image file.
 * Returns { rendered: true, engine: 'chrome', style } on styled render,
 * or { rendered: false, engine: 'raw_fallback', style: 'raw', reason } if Chrome is absent or style === 'raw'.
 */
export async function renderPublishCover({
  baseImagePath,
  outputPath,
  width = 1080,
  height = 1920,
  style = 'drama_poster',
  placement = 'auto',
  title = '',
  subtitle = '',
  badge = '',
  accent = null,
  signal
} = {}) {
  const cleanStyle = normalizeCoverStyle(style);
  const cleanPlacement = normalizeCoverPlacement(placement);
  if (cleanStyle === 'raw' || (!String(title || '').trim() && !String(badge || '').trim())) {
    if (path.resolve(baseImagePath) !== path.resolve(outputPath)) {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.copyFileSync(baseImagePath, outputPath);
    }
    return { rendered: false, engine: 'raw', style: 'raw' };
  }

  const chrome = findChrome();
  if (!chrome) {
    if (path.resolve(baseImagePath) !== path.resolve(outputPath)) {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.copyFileSync(baseImagePath, outputPath);
    }
    return { rendered: false, engine: 'raw_fallback', style: 'raw', reason: '未检测到本机 Chrome/Chromium，已回退为纯抽帧封面' };
  }

  const ext = path.extname(baseImagePath).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  const dataUri = `data:${mime};base64,${fs.readFileSync(baseImagePath).toString('base64')}`;
  const html = buildPublishCoverHtml({ imageDataUri: dataUri, width, height, style: cleanStyle, placement: cleanPlacement, title, subtitle, badge, accent });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-pub-cover-'));
  const tmpOut = outputPath + '.' + randomUUID().slice(0, 8) + '.jpg';
  let pool = null;
  try {
    pool = await pagePool(tmpDir, { concurrency: 1, width, height, signal, chrome });
    const page = pool.pages[0];
    await page.setHtml(html);
    const jpegBuf = await page.screenshot({ format: 'jpeg', quality: 92 });
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(tmpOut, jpegBuf);
    fs.renameSync(tmpOut, outputPath);
    return { rendered: true, engine: 'chrome', style: cleanStyle, width, height };
  } catch (err) {
    if (path.resolve(baseImagePath) !== path.resolve(outputPath)) {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.copyFileSync(baseImagePath, outputPath);
    }
    return { rendered: false, engine: 'raw_fallback', style: 'raw', reason: err?.message || '封面渲染失败，已回退为纯抽帧封面' };
  } finally {
    fs.rmSync(tmpOut, { force: true });
    if (pool) {
      try { await pool.close(); } catch {}
    }
    await removeDirWithRetry(tmpDir);
  }
}
