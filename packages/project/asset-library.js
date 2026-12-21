// Open Asset Library 2.0 (schema: ob-asset/v1)
// Unified cross-project & project-local pack store for:
//   - lut        (.cube 3D LUTs: Agent-generated, DaVinci/LR/PS exported, or URL-imported)
//   - sticker    (parameterized Web Motion HTML, transparent PNG/WebP/SVG, or Lottie JSON)
//   - overlay_fx (black-bg light/particle/speedline MP4/MOV/WebM with blend mode, or Web Motion HTML)
//   - fx_preset  (reusable VFX + transition + speedCurve + cameraMotion + grade/LUT stacks)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { parseCubeLut, generateCubeLut } from '../media/lut-cube.js';
import {
  normalizeTransitionIn,
  normalizeClipVfx,
  GRADE_NAMES
} from '../media/effects-library.js';
import { normalizeSpeedCurve } from '../media/speed-ramp.js';
import { normalizeKeyframes, normalizeCameraMotion } from '../media/keyframes.js';
import { BLEND_MODE_NAMES, normalizeLayerMask } from '../media/compositor.js';
import { MORE_BUILTIN_PACKS } from './builtin-packs.js';

export const ASSET_PACK_SCHEMA = 'ob-asset/v1';

export const PACK_KINDS = Object.freeze({
  lut: { label: '3D LUT 滤镜 (.cube)', formats: ['cube'] },
  sticker: { label: '动态贴纸 / 花字', formats: ['web_motion', 'image', 'lottie'] },
  overlay_fx: { label: '光效 / 粒子叠层', formats: ['video_blend', 'web_motion'] },
  fx_preset: { label: '特效风格组合包', formats: ['vfx_stack'] }
});

export const PACK_KIND_NAMES = Object.freeze(Object.keys(PACK_KINDS));

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const MAX_TEXT_BYTES = 8 * 1024 * 1024;
const MAX_MEDIA_BYTES = 50 * 1024 * 1024;

const sha256 = data => createHash('sha256').update(data).digest('hex');

export function resolveHomeDir(explicit) {
  return path.resolve(explicit || process.env.OPENBACKLOT_HOME || path.join(os.homedir(), '.openbacklot'));
}

export function globalPacksDir(explicitHome) {
  return path.join(resolveHomeDir(explicitHome), 'library', 'packs');
}

export function projectPacksDir(projectRoot) {
  return path.join(path.resolve(projectRoot), '剪辑', '资源包');
}

function slugifyId(raw) {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  return cleaned.length >= 2 ? cleaned : `pack-${Date.now().toString(36)}`;
}

function assertValidSlug(id) {
  if (typeof id !== 'string' || !SLUG_RE.test(id)) {
    throw new Error('资源包 id 无效（仅允许 2–64 位小写字母、数字、连字符和下划线）');
  }
}

function validateSvgSafe(svgText) {
  if (typeof svgText !== 'string' || !/<svg[\s>]/i.test(svgText)) {
    throw new Error('SVG 内容无效，缺少 <svg> 根节点');
  }
  if (/<script\b|javascript:|on[a-z]+\s*=|<foreignObject\b|<iframe\b/i.test(svgText)) {
    throw new Error('SVG 包含不安全脚本或事件属性，已拒绝导入');
  }
}

function validateLottieJson(raw) {
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
  if (!text || Buffer.byteLength(text) > MAX_TEXT_BYTES) throw new Error('Lottie JSON 内容为空或超过 8 MiB');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Lottie JSON 语法无效'); }
  if (!Array.isArray(data?.layers) || !Number.isFinite(data.fr) || data.fr <= 0 || data.fr > 240) {
    throw new Error('不是有效的 Lottie 动效 JSON（请检查 fr 与 layers）');
  }
  for (const [key, fallback] of Object.entries({ w: 512, h: 512, ip: 0, op: 60 })) data[key] ??= fallback;
  if (![data.w, data.h].every(n => Number.isFinite(n) && n > 0 && n <= 16384) ||
      ![data.ip, data.op].every(Number.isFinite) || data.op - data.ip < 1 || data.op - data.ip > 1e6) {
    throw new Error('Lottie 画幅或帧区间无效');
  }
  let expressions = 0;
  function inspect(node, depth = 0) {
    if (!node || typeof node !== 'object') return;
    if (depth > 100 || Object.hasOwn(node, '__proto__') || Object.hasOwn(node, 'constructor')) throw new Error('Lottie 数据结构无效');
    // Preserve numeric x and easing handles. Only string x properties are expressions.
    if (typeof node.x === 'string') { delete node.x; expressions++; }
    for (const child of Object.values(node)) inspect(child, depth + 1);
  }
  inspect(data);
  const meta = { fps: data.fr, width: data.w, height: data.h, inPoint: data.ip, outPoint: data.op,
    layerCount: data.layers.length, ...(expressions && { expressions, warning: '已忽略表达式，仅渲染关键帧曲线' }) };
  return { data, meta, text };
}

// Resolve again for every render. Keep the imported JSON unchanged, never pass expressions to Chrome.
export function readLottieSticker(pack) {
  if (pack?.kind !== 'sticker' || pack.format !== 'lottie' || path.basename(pack.packDir) !== pack.id ||
      !['animation.json', 'asset.json'].includes(pack.entry) || pack.entryPath !== path.join(pack.packDir, pack.entry)) {
    throw new Error('Lottie 贴纸入口无效');
  }
  const st = fs.lstatSync(pack.entryPath, { throwIfNoEntry: false });
  if (!st?.isFile() || st.size > MAX_TEXT_BYTES) throw new Error('Lottie 贴纸文件缺失或超过 8 MiB');
  const bytes = fs.readFileSync(pack.entryPath);
  if (sha256(bytes) !== pack.sha256) throw new Error('Lottie 贴纸文件校验失败，请重新导入');
  const { data, meta } = validateLottieJson(bytes.toString('utf8'));
  if (data.segments?.length || (data.fonts?.list || []).some(font => font.fPath) ||
      (data.assets || []).some(asset => !Array.isArray(asset.layers) || asset.p || asset.u)) {
    throw new Error('离线 Lottie 仅支持自包含矢量贴纸，请移除图片、音频、外部字体和分段文件');
  }
  const comps = new Map((data.assets || []).map(asset => [asset.id, asset.layers]));
  let budget = 10000;
  function checkLayers(layers, depth) {
    if (depth > 32) throw new Error('Lottie 预合成嵌套过深或循环引用');
    for (const layer of layers) {
      if (--budget < 0 || ![0, 1, 3, 4, 5].includes(layer?.ty)) throw new Error('Lottie 图层类型不支持或数量超限');
      if (layer.ty === 0) {
        if (!comps.has(layer.refId)) throw new Error('Lottie 预合成素材缺失');
        checkLayers(comps.get(layer.refId), depth + 1);
      }
    }
  }
  checkLayers(data.layers, 0);
  return { data, meta, bytes: bytes.length };
}

function normalizeFxPreset(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('fxPreset 须为对象');
  }
  const allowed = new Set(['grade', 'lutId', 'lutIntensity', 'transitionIn', 'speedCurve', 'cameraMotion', 'keyframes', 'vfx']);
  for (const k of Object.keys(raw)) {
    if (!allowed.has(k)) throw new Error(`fxPreset 包含未知字段 ${k}`);
  }
  const out = {};
  if (raw.grade !== undefined) {
    if (!GRADE_NAMES.includes(raw.grade)) throw new Error('fxPreset.grade 无效');
    out.grade = raw.grade;
  }
  if (raw.lutId !== undefined && raw.lutId !== null) {
    assertValidSlug(raw.lutId);
    out.lutId = raw.lutId;
    if (raw.lutIntensity !== undefined) {
      const n = Number(raw.lutIntensity);
      if (!Number.isFinite(n) || n < 0 || n > 1) throw new Error('fxPreset.lutIntensity 须在 0–1 之间');
      out.lutIntensity = Math.round(n * 1000) / 1000;
    }
  }
  if (raw.transitionIn !== undefined && raw.transitionIn !== null) {
    out.transitionIn = normalizeTransitionIn(raw.transitionIn, 1);
  }
  if (raw.speedCurve !== undefined && raw.speedCurve !== null) {
    out.speedCurve = normalizeSpeedCurve(raw.speedCurve);
  }
  if (raw.cameraMotion !== undefined && raw.cameraMotion !== null) {
    out.cameraMotion = normalizeCameraMotion(raw.cameraMotion);
  }
  if (raw.keyframes !== undefined && raw.keyframes !== null) {
    out.keyframes = normalizeKeyframes(raw.keyframes);
  }
  if (raw.vfx !== undefined && raw.vfx !== null) {
    out.vfx = normalizeClipVfx(raw.vfx);
  }
  if (!Object.keys(out).length) throw new Error('fxPreset 至少需要包含一项有效效果配置');
  return out;
}

function normalizeDefaults(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  if (raw.blend !== undefined) {
    if (!BLEND_MODE_NAMES.includes(raw.blend)) throw new Error('defaults.blend 无效');
    out.blend = raw.blend;
  }
  if (raw.opacity !== undefined) {
    const n = Number(raw.opacity);
    if (!Number.isFinite(n) || n < 0 || n > 1) throw new Error('defaults.opacity 须在 0–1 之间');
    out.opacity = Math.round(n * 1000) / 1000;
  }
  if (raw.intensity !== undefined) {
    const n = Number(raw.intensity);
    if (!Number.isFinite(n) || n < 0 || n > 1) throw new Error('defaults.intensity 须在 0–1 之间');
    out.intensity = Math.round(n * 1000) / 1000;
  }
  if (raw.scale !== undefined) {
    const n = Number(raw.scale);
    if (!Number.isFinite(n) || n < 0.05 || n > 3) throw new Error('defaults.scale 须在 0.05–3 之间');
    out.scale = Math.round(n * 1000) / 1000;
  }
  if (raw.x !== undefined) {
    const n = Number(raw.x);
    if (!Number.isFinite(n) || n < -0.5 || n > 1.5) throw new Error('defaults.x 须在 -0.5–1.5 之间');
    out.x = Math.round(n * 1000) / 1000;
  }
  if (raw.y !== undefined) {
    const n = Number(raw.y);
    if (!Number.isFinite(n) || n < -0.5 || n > 1.5) throw new Error('defaults.y 须在 -0.5–1.5 之间');
    out.y = Math.round(n * 1000) / 1000;
  }
  if (raw.duration !== undefined) {
    const n = Number(raw.duration);
    if (!Number.isFinite(n) || n < 0.5 || n > 30) throw new Error('defaults.duration 须在 0.5–30 秒之间');
    out.duration = Math.round(n * 1000) / 1000;
  }
  if (raw.mask !== undefined && raw.mask !== null) {
    out.mask = normalizeLayerMask(raw.mask);
  }
  return out;
}

function normalizeTags(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map(t => String(t || '').trim().slice(0, 32)).filter(Boolean))].slice(0, 12);
}

// ───────────────────────── Built-in Starter Packs ─────────────────────────

const BUILTIN_STICKER_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Noto Sans SC",sans-serif}
.wrap{position:absolute;inset:0;display:flex;align-items:flex-start;justify-content:center;padding-top:10%}
.pill{padding:16px 34px;border-radius:18px;border:3px solid var(--accent,#ff3b30);background:linear-gradient(135deg,rgba(14,14,24,.9),rgba(36,12,24,.92));color:#fff;font-size:46px;font-weight:900;letter-spacing:2px;box-shadow:0 12px 36px rgba(0,0,0,.45),0 0 28px var(--accent,#ff3b30);transform-origin:center}
</style></head><body><div class="wrap"><div class="pill" id="lbl"></div></div><script>
const P = window.__obParams || {};
const el = document.getElementById('lbl');
el.textContent = P.title || '高燃爆点！';
if (P.accentColor) el.style.setProperty('--accent', P.accentColor);
window.__obRender = (t, meta) => {
  const dur = Math.max(0.5, meta?.duration || 2.5);
  const enter = Math.min(1, t / 0.25);
  const exit = t > dur - 0.25 ? Math.max(0, (dur - t) / 0.25) : 1;
  const bounce = enter < 1 ? (0.6 + 0.52 * Math.sin(enter * Math.PI * 0.7)) : (1 + 0.03 * Math.sin(t * 10));
  el.style.opacity = String(Math.min(enter, exit));
  el.style.transform = 'scale(' + bounce.toFixed(4) + ') rotate(' + (-2 * Math.sin(t * 6)).toFixed(2) + 'deg)';
};
</script></body></html>`;

const BUILTIN_SPEEDLINES_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><style>html,body,canvas{margin:0;width:100%;height:100%;background:transparent;display:block}</style></head>
<body><canvas id="c"></canvas><script>
const P = window.__obParams || {};
const c = document.getElementById('c');
const ctx = c.getContext('2d');
const color = P.accentColor || '#ffffff';
const count = Math.max(16, Math.min(80, Number(P.lines) || 44));
window.__obRender = (t) => {
  c.width = window.innerWidth || 720;
  c.height = window.innerHeight || 1280;
  const W = c.width, H = c.height, cx = W / 2, cy = H / 2;
  const maxR = Math.hypot(cx, cy);
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = color;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + Math.sin(t * 9 + i) * 0.03;
    const phase = (i * 1.618 + t * 5.2) % 1;
    const inner = maxR * (0.48 + 0.22 * phase);
    ctx.globalAlpha = 0.25 + 0.55 * (1 - phase);
    ctx.lineWidth = 2 + (i % 4) * 1.4;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    ctx.lineTo(cx + Math.cos(a) * maxR * 1.05, cy + Math.sin(a) * maxR * 1.05);
    ctx.stroke();
  }
};
</script></body></html>`;

export const BUILTIN_ASSET_PACKS = Object.freeze([
  {
    schema: ASSET_PACK_SCHEMA,
    id: 'builtin-cyber-teal-lut',
    kind: 'lut',
    name: '赛博青橙 3D LUT',
    description: '高对比青橙分离色调，强化霓虹与技能光效，适合电音 MV 与游戏买量',
    tags: ['mv', 'game_ad', 'lut', '青橙', '赛博'],
    format: 'cube',
    entry: 'asset.cube',
    defaults: { intensity: 0.9 },
    lutRecipe: {
      title: 'OB Cyber Teal',
      size: 17,
      contrast: 1.15,
      saturation: 1.18,
      brightness: -0.01,
      gamma: 0.96,
      temperature: -0.06,
      shadowTint: [-0.08, 0.03, 0.14],
      highlightTint: [0.12, 0.04, -0.08],
      fadeBlack: 0.01
    },
    source: { origin: 'builtin', license: 'MIT' }
  },
  {
    schema: ASSET_PACK_SCHEMA,
    id: 'builtin-kodak-warm-lut',
    kind: 'lut',
    name: '胶片暖阳 3D LUT',
    description: '柔和褪黑与暖金高光，适合抒情 MV、Vlog 与品牌预告片',
    tags: ['mv', 'cinematic', 'lut', '胶片', '暖调'],
    format: 'cube',
    entry: 'asset.cube',
    defaults: { intensity: 0.85 },
    lutRecipe: {
      title: 'OB Kodak Warm',
      size: 17,
      contrast: 1.06,
      saturation: 0.95,
      brightness: 0.01,
      gamma: 1.04,
      temperature: 0.16,
      shadowTint: [0.02, 0.01, -0.04],
      highlightTint: [0.09, 0.05, -0.06],
      fadeBlack: 0.04
    },
    source: { origin: 'builtin', license: 'MIT' }
  },
  {
    schema: ASSET_PACK_SCHEMA,
    id: 'builtin-ua-burst-sticker',
    kind: 'sticker',
    name: '高燃爆点花字徽章',
    description: '可自定义文案与霓虹边框颜色的弹性入场花字贴纸，适配游戏买量与 MV 爆点',
    tags: ['game_ad', 'ecommerce', 'mv', '花字', '贴纸'],
    format: 'web_motion',
    entry: 'index.html',
    defaults: { duration: 2.5, opacity: 1 },
    params: { title: '开局高燃一击清屏！', accentColor: '#ff3b30' },
    html: BUILTIN_STICKER_HTML,
    source: { origin: 'builtin', license: 'MIT' }
  },
  {
    schema: ASSET_PACK_SCHEMA,
    id: 'builtin-anime-speedlines',
    kind: 'overlay_fx',
    name: '漫画冲击速度线叠层',
    description: '四周径向高频速度线透明动效层，叠加在技能爆发/高潮卡点帧瞬间拉满张力',
    tags: ['game_ad', 'mv', '速度线', '冲击', '叠层'],
    format: 'web_motion',
    entry: 'index.html',
    defaults: { duration: 2.0, blend: 'screen', opacity: 0.85 },
    params: { accentColor: '#ffffff', lines: 48 },
    html: BUILTIN_SPEEDLINES_HTML,
    source: { origin: 'builtin', license: 'MIT' }
  },
  {
    schema: ASSET_PACK_SCHEMA,
    id: 'builtin-mv-drop-pack',
    kind: 'fx_preset',
    name: 'MV 副歌爆点三连套包',
    description: '闪白转场 + 英雄时刻慢放 + 冲击缩放与故障撕裂，一键套用至副歌高潮镜',
    tags: ['mv', 'drop', '副歌', '爆点'],
    format: 'vfx_stack',
    entry: 'manifest.json',
    fxPreset: {
      grade: 'cyber_neon',
      transitionIn: { type: 'fadewhite', duration: 0.28 },
      speedCurve: { preset: 'hero_time' },
      cameraMotion: 'punch_in',
      vfx: [
        { type: 'flash_white', intensity: 0.85, start: 0, end: 0.3 },
        { type: 'impact_zoom', intensity: 0.78, start: 0, end: 0.42 },
        { type: 'glitch', intensity: 0.62, start: 0.05, end: 0.35 }
      ]
    },
    source: { origin: 'builtin', license: 'MIT' }
  },
  {
    schema: ASSET_PACK_SCHEMA,
    id: 'builtin-ad-hook-pack',
    kind: 'fx_preset',
    name: '买量前 3 秒强冲击钩子套包',
    description: '高饱和广告调色 + 冲击推近运镜 + 画面震动与弹跳缩放，拉升前 3 秒完播率',
    tags: ['game_ad', 'ecommerce', 'hook', '买量'],
    format: 'vfx_stack',
    entry: 'manifest.json',
    fxPreset: {
      grade: 'vivid_ad',
      cameraMotion: 'punch_in',
      vfx: [
        { type: 'impact_zoom', intensity: 0.8, start: 0, end: 0.45 },
        { type: 'shake', intensity: 0.65, frequency: 18, start: 0, end: 0.5 }
      ]
    },
    source: { origin: 'builtin', license: 'MIT' }
  },
  ...MORE_BUILTIN_PACKS.map(pack => ({ schema: ASSET_PACK_SCHEMA, ...pack, source: { origin: 'builtin', license: 'MIT' } }))
]);

// Read directly from the catalogue. Discovery and stills never need a materialized HTML file.
export function builtinMotionPack(id) {
  return BUILTIN_ASSET_PACKS.find(pack => pack.id === id && pack.format === 'web_motion');
}

export function withMotionParams(html, params) {
  if (!params || !Object.keys(params).length) return html;
  const json = JSON.stringify(params).replace(/</g, '\\u003c');
  const script = '<script>window.__obParams=' + json + ';</script>';
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, m => m + script) : script + html;
}

// Materialize built-in .cube / .html files lazily into a cache directory under home when needed for FFmpeg rendering
function materializeBuiltinEntry(pack, home) {
  const cacheDir = path.join(resolveHomeDir(home), 'library', '.builtin-cache', pack.kind, pack.id);
  fs.mkdirSync(cacheDir, { recursive: true });
  const target = path.join(cacheDir, pack.entry);
  if (!fs.existsSync(target)) {
    if (pack.format === 'cube' && pack.lutRecipe) {
      fs.writeFileSync(target, generateCubeLut(pack.lutRecipe), 'utf8');
    } else if (pack.format === 'web_motion' && pack.html) {
      fs.writeFileSync(target, pack.html, 'utf8');
    }
  }
  return target;
}

function readDiskPacks(rootDir, scope) {
  const out = [];
  if (!rootDir || !fs.existsSync(rootDir)) return out;
  for (const kind of PACK_KIND_NAMES) {
    const kindDir = path.join(rootDir, kind);
    if (!fs.existsSync(kindDir)) continue;
    for (const ent of fs.readdirSync(kindDir, { withFileTypes: true })) {
      if (!ent.isDirectory() || !SLUG_RE.test(ent.name)) continue;
      const manifestPath = path.join(kindDir, ent.name, 'manifest.json');
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (m.schema !== ASSET_PACK_SCHEMA || m.kind !== kind) continue;
        const entryPath = m.entry && m.entry !== 'manifest.json'
          ? path.join(kindDir, ent.name, path.basename(m.entry))
          : manifestPath;
        if (!fs.existsSync(entryPath)) continue;
        out.push({ ...m, scope, packDir: path.join(kindDir, ent.name), entryPath });
      } catch {
        // Ignore corrupted packs gracefully
      }
    }
  }
  return out;
}

/**
 * List all available asset packs (project overrides global overrides builtin).
 */
export function listAssetPacks({ home, projectRoot = null, kind = null, tag = null, query = null, includePaths = false } = {}) {
  if (kind && !PACK_KIND_NAMES.includes(kind)) {
    throw new Error('未知资源包分类，可选 ' + PACK_KIND_NAMES.join(' / '));
  }
  const byId = new Map();
  for (const b of BUILTIN_ASSET_PACKS) {
    const { html: _h, lutRecipe: _r, ...meta } = b;
    byId.set(`${b.kind}:${b.id}`, { ...meta, scope: 'builtin' });
  }
  // Local paths stay inside the service unless a caller that never forwards them asks for them.
  for (const g of readDiskPacks(globalPacksDir(home), 'global')) {
    const { packDir: _d, entryPath: _e, ...meta } = g;
    byId.set(`${g.kind}:${g.id}`, includePaths ? g : meta);
  }
  if (projectRoot) {
    for (const p of readDiskPacks(projectPacksDir(projectRoot), 'project')) {
      const { packDir: _d, entryPath: _e, ...meta } = p;
      byId.set(`${p.kind}:${p.id}`, includePaths ? p : meta);
    }
  }

  let items = [...byId.values()];
  if (kind) items = items.filter(x => x.kind === kind);
  if (tag) {
    const t = String(tag).trim().toLowerCase();
    items = items.filter(x => (x.tags || []).some(k => k.toLowerCase() === t));
  }
  if (query) {
    const q = String(query).trim().toLowerCase();
    items = items.filter(x =>
      x.id.toLowerCase().includes(q) ||
      x.name.toLowerCase().includes(q) ||
      (x.description || '').toLowerCase().includes(q) ||
      (x.tags || []).some(k => k.toLowerCase().includes(q))
    );
  }
  return items.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

/**
 * Resolve a single pack by id (and optional kind) with materialized entryPath for rendering.
 */
export function getAssetPack({ home, projectRoot = null, id, kind = null } = {}) {
  assertValidSlug(id);
  const sources = [
    ...(projectRoot ? readDiskPacks(projectPacksDir(projectRoot), 'project') : []),
    ...readDiskPacks(globalPacksDir(home), 'global')
  ];
  const disk = sources.find(x => x.id === id && (!kind || x.kind === kind));
  if (disk) return disk;

  const built = BUILTIN_ASSET_PACKS.find(x => x.id === id && (!kind || x.kind === kind));
  if (!built) return null;
  const entryPath = built.entry !== 'manifest.json' ? materializeBuiltinEntry(built, home) : null;
  return { ...built, scope: 'builtin', entryPath };
}

function targetRootForScope({ home, projectRoot, scope }) {
  if (scope === 'project') {
    if (!projectRoot) throw new Error('project 作用域需要指定作品目录');
    return projectPacksDir(projectRoot);
  }
  return globalPacksDir(home);
}

/**
 * Create a new asset pack (designed by AI Agent or authored by user) and persist to library.
 */
export function createAssetPack({ home, projectRoot = null, scope = 'global', spec = {} }) {
  if (!['global', 'project'].includes(scope)) throw new Error('scope 须为 global 或 project');
  const kind = String(spec.kind || '');
  if (!PACK_KIND_NAMES.includes(kind)) throw new Error('kind 须为 ' + PACK_KIND_NAMES.join(' / '));

  const name = String(spec.name || '').trim().slice(0, 80);
  if (!name) throw new Error('请提供资源包名称 name');
  const id = spec.id ? String(spec.id) : slugifyId(name);
  assertValidSlug(id);
  if (BUILTIN_ASSET_PACKS.some(b => b.id === id)) {
    throw new Error('不能覆盖内置资源包 id：' + id);
  }

  const description = String(spec.description || '').trim().slice(0, 300);
  const tags = normalizeTags(spec.tags);
  const defaults = normalizeDefaults(spec.defaults);
  const params = spec.params && typeof spec.params === 'object' && !Array.isArray(spec.params) ? spec.params : {};
  const source = {
    origin: ['agent', 'user', 'imported'].includes(spec.origin) ? spec.origin : 'agent',
    license: String(spec.license || 'self').slice(0, 64),
    ...(spec.url ? { url: String(spec.url).slice(0, 500) } : {})
  };

  let format, entry, payloadBytes = null, extraMeta = {};

  if (kind === 'lut') {
    format = 'cube';
    entry = 'asset.cube';
    let cubeText;
    if (typeof spec.cubeText === 'string' && spec.cubeText.trim()) {
      cubeText = spec.cubeText;
    } else if (spec.lutRecipe) {
      cubeText = generateCubeLut({ title: name, ...spec.lutRecipe });
    } else {
      throw new Error('创建 lut 资源包须提供 cubeText 或 lutRecipe');
    }
    const parsed = parseCubeLut(cubeText);
    payloadBytes = Buffer.from(cubeText, 'utf8');
    extraMeta = { lutSize: parsed.size, ...(spec.lutRecipe ? { lutRecipe: spec.lutRecipe } : {}) };
  } else if (kind === 'sticker') {
    if (typeof spec.html === 'string' && spec.html.trim()) {
      if (Buffer.byteLength(spec.html, 'utf8') > MAX_TEXT_BYTES) throw new Error('HTML 内容超过 8 MiB');
      format = 'web_motion';
      entry = 'index.html';
      payloadBytes = Buffer.from(spec.html, 'utf8');
    } else if (typeof spec.svg === 'string' && spec.svg.trim()) {
      validateSvgSafe(spec.svg);
      format = 'image';
      entry = 'sticker.svg';
      payloadBytes = Buffer.from(spec.svg, 'utf8');
    } else if (spec.lottieJson !== undefined) {
      const info = validateLottieJson(spec.lottieJson);
      format = 'lottie';
      entry = 'animation.json';
      payloadBytes = Buffer.from(info.text, 'utf8');
      extraMeta = { lottie: info.meta };
    } else {
      throw new Error('创建 sticker 资源包须提供 html、svg 或 lottieJson');
    }
  } else if (kind === 'overlay_fx') {
    if (typeof spec.html === 'string' && spec.html.trim()) {
      if (Buffer.byteLength(spec.html, 'utf8') > MAX_TEXT_BYTES) throw new Error('HTML 内容超过 8 MiB');
      format = 'web_motion';
      entry = 'index.html';
      payloadBytes = Buffer.from(spec.html, 'utf8');
      defaults.blend ??= 'screen';
    } else {
      throw new Error('创建 overlay_fx 资源包须提供 html（或使用 import 导入本地光效视频）');
    }
  } else if (kind === 'fx_preset') {
    format = 'vfx_stack';
    entry = 'manifest.json';
    extraMeta = { fxPreset: normalizeFxPreset(spec.fxPreset) };
  }

  const rootDir = targetRootForScope({ home, projectRoot, scope });
  const packDir = path.join(rootDir, kind, id);
  fs.mkdirSync(packDir, { recursive: true });

  const now = new Date().toISOString();
  const digest = payloadBytes ? sha256(payloadBytes) : sha256(JSON.stringify(extraMeta));
  if (payloadBytes) {
    fs.writeFileSync(path.join(packDir, entry), payloadBytes);
  }

  const manifest = {
    schema: ASSET_PACK_SCHEMA,
    id,
    kind,
    name,
    description,
    tags,
    format,
    entry,
    defaults,
    ...(Object.keys(params).length ? { params } : {}),
    ...extraMeta,
    source,
    sha256: digest,
    createdAt: now,
    updatedAt: now
  };
  fs.writeFileSync(path.join(packDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return { ...manifest, scope, entryPath: path.join(packDir, entry) };
}

/**
 * Import a local standard file (.cube / .png / .webp / .svg / .json Lottie / .mp4 / .mov / .webm) into Open Asset Library.
 */
export function importLocalAssetPack({
  home,
  projectRoot = null,
  scope = 'global',
  filePath,
  kind = null,
  id = null,
  name = null,
  description = '',
  tags = [],
  defaults = {},
  license = 'user',
  origin = 'user',
  url = null
}) {
  if (!filePath || typeof filePath !== 'string') throw new Error('请提供本地文件路径 filePath');
  const abs = path.resolve(filePath);
  const st = fs.lstatSync(abs, { throwIfNoEntry: false });
  if (!st || !st.isFile() || st.size === 0) throw new Error('找不到有效文件：' + filePath);

  const ext = path.extname(abs).toLowerCase();
  const baseName = path.basename(abs, ext);
  const packName = String(name || baseName).trim().slice(0, 80);
  const packId = id ? String(id) : slugifyId(packName);
  assertValidSlug(packId);
  if (BUILTIN_ASSET_PACKS.some(b => b.id === packId)) throw new Error('不能覆盖内置资源包 id：' + packId);

  // Infer kind & format by extension when omitted
  let resolvedKind = kind;
  let format;
  if (ext === '.cube') {
    resolvedKind ??= 'lut';
    if (resolvedKind !== 'lut') throw new Error('.cube 文件只能导入为 lut 类型');
    format = 'cube';
  } else if (ext === '.json') {
    resolvedKind ??= 'sticker';
    if (resolvedKind !== 'sticker') throw new Error('Lottie .json 只能导入为 sticker 类型');
    format = 'lottie';
  } else if (ext === '.html' || ext === '.htm') {
    resolvedKind ??= 'sticker';
    if (!['sticker', 'overlay_fx'].includes(resolvedKind)) throw new Error('HTML 只能导入为 sticker 或 overlay_fx');
    format = 'web_motion';
  } else if (['.png', '.webp', '.svg', '.jpg', '.jpeg'].includes(ext)) {
    resolvedKind ??= 'sticker';
    if (resolvedKind !== 'sticker') throw new Error('图片素材只能导入为 sticker 类型');
    format = 'image';
  } else if (['.mp4', '.mov', '.webm'].includes(ext)) {
    resolvedKind ??= 'overlay_fx';
    if (resolvedKind !== 'overlay_fx') throw new Error('视频光效素材只能导入为 overlay_fx 类型');
    format = 'video_blend';
  } else {
    throw new Error(`不支持导入的扩展名 ${ext}，支持 .cube / .png / .webp / .svg / .json(Lottie) / .html / .mp4 / .mov / .webm`);
  }

  const maxLimit = ['cube', 'lottie', 'web_motion'].includes(format) || ext === '.svg' ? MAX_TEXT_BYTES : MAX_MEDIA_BYTES;
  if (st.size > maxLimit) throw new Error(`文件体积超限（上限 ${Math.round(maxLimit / (1024 * 1024))} MiB）`);

  const bytes = fs.readFileSync(abs);
  let extraMeta = {};
  if (format === 'cube') {
    const parsed = parseCubeLut(bytes.toString('utf8'));
    extraMeta = { lutSize: parsed.size };
  } else if (ext === '.svg') {
    validateSvgSafe(bytes.toString('utf8'));
  } else if (format === 'lottie') {
    const info = validateLottieJson(bytes.toString('utf8'));
    extraMeta = { lottie: info.meta };
  }

  const normDefaults = normalizeDefaults(defaults);
  if (format === 'video_blend' && !normDefaults.blend) normDefaults.blend = 'screen';

  const entry = format === 'cube' ? 'asset.cube' : format === 'web_motion' ? 'index.html' : `asset${ext}`;
  const rootDir = targetRootForScope({ home, projectRoot, scope });
  const packDir = path.join(rootDir, resolvedKind, packId);
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, entry), bytes);

  const now = new Date().toISOString();
  const manifest = {
    schema: ASSET_PACK_SCHEMA,
    id: packId,
    kind: resolvedKind,
    name: packName,
    description: String(description || '').trim().slice(0, 300),
    tags: normalizeTags(tags),
    format,
    entry,
    defaults: normDefaults,
    ...extraMeta,
    source: {
      origin,
      license: String(license || 'user').slice(0, 64),
      ...(url ? { url: String(url).slice(0, 500) } : {})
    },
    sha256: sha256(bytes),
    createdAt: now,
    updatedAt: now
  };
  fs.writeFileSync(path.join(packDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return { ...manifest, scope, entryPath: path.join(packDir, entry) };
}

export function isPrivateOrLoopbackIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  const lower = ip.toLowerCase();
  return lower === '::1' || lower === '::' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80') || lower.startsWith('::ffff:127.');
}

/**
 * Safely import an open-standard asset from a user-provided https:// URL with SSRF & size guards.
 */
export async function importUrlAssetPack({
  home,
  projectRoot = null,
  scope = 'global',
  url,
  kind = null,
  id = null,
  name = null,
  description = '',
  tags = [],
  defaults = {},
  license = 'imported',
  fetchImpl = globalThis.fetch,
  lookupImpl = dns.lookup
}) {
  let parsed;
  try {
    parsed = new URL(String(url || ''));
  } catch {
    throw new Error('无效的 URL 地址');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('网络导入仅允许安全的 https:// 链接');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('出于安全限制，禁止导入本机或内网地址');
  }
  if (net.isIP(host)) {
    if (isPrivateOrLoopbackIp(host)) throw new Error('出于安全限制，禁止导入内网或回环 IP');
  } else {
    const records = await lookupImpl(host, { all: true });
    if (!records?.length || records.some(r => isPrivateOrLoopbackIp(r.address))) {
      throw new Error('目标域名解析到内网或回环地址，已拒绝导入');
    }
  }

  const ext = path.extname(parsed.pathname).toLowerCase();
  if (!['.cube', '.png', '.webp', '.svg', '.json', '.html', '.mp4', '.mov', '.webm'].includes(ext)) {
    throw new Error('URL 文件后缀不受支持（支持 .cube / .png / .webp / .svg / .json / .html / .mp4 / .mov / .webm）');
  }

  const resp = await fetchImpl(parsed.href, { redirect: 'error' });
  if (!resp.ok) throw new Error(`下载资源失败：HTTP ${resp.status}`);
  const lenHeader = Number(resp.headers.get('content-length') || 0);
  if (lenHeader > MAX_MEDIA_BYTES) throw new Error('远端文件超过 50 MiB 上限');

  const buf = Buffer.from(await resp.arrayBuffer());
  if (!buf.length || buf.length > MAX_MEDIA_BYTES) throw new Error('下载的文件为空或超过 50 MiB 上限');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-url-pack-'));
  try {
    const tmpFile = path.join(tmpDir, (path.basename(parsed.pathname) || `asset${ext}`).replace(/[^\w.-]+/g, '_'));
    fs.writeFileSync(tmpFile, buf);
    return importLocalAssetPack({
      home, projectRoot, scope, filePath: tmpFile, kind, id, name, description, tags, defaults,
      license, origin: 'imported', url: parsed.href
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Remove a custom asset pack from global or project scope (built-in packs cannot be deleted).
 */
export function removeAssetPack({ home, projectRoot = null, scope = 'global', id, kind }) {
  assertValidSlug(id);
  if (!PACK_KIND_NAMES.includes(kind)) throw new Error('kind 无效');
  if (BUILTIN_ASSET_PACKS.some(b => b.id === id)) throw new Error('内置资源包不能删除');
  const rootDir = targetRootForScope({ home, projectRoot, scope });
  const packDir = path.join(rootDir, kind, id);
  if (!fs.existsSync(packDir)) throw new Error('找不到待删除的资源包');
  fs.rmSync(packDir, { recursive: true, force: true });
  return { removed: true, id, kind, scope };
}
