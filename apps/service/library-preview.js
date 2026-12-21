// What the global library page needs to show a preset before it is used:
// a small colour table for LUTs, the effect stack for style packs, and a playable file for stickers and overlays.
// Pack HTML never reaches the page. It is rendered here, offline, into a short transparent loop.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { ProjectError } from '../../packages/project/index.js';
import { BUILTIN_ASSET_PACKS, getAssetPack, globalPacksDir, resolveHomeDir } from '../../packages/project/asset-library.js';
import { generateCubeLut, sampleCubeLut } from '../../packages/media/lut-cube.js';
import { stickerMotion } from './edit-lottie.js';
import { LOTTIE_VERSION } from '../../packages/project/lottie-runtime.js';
import { renderWebMotion } from '../../packages/media/web-motion.js';

const LUT_GRID = 9;
const MOTION_PREVIEW_VERSION = 1;
const FILE_TYPES = {
  image: { '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' },
  video_blend: { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime' }
};

const digest = (...parts) => createHash('sha256').update(parts.map(String).join('\0')).digest('hex').slice(0, 24);
const builtinPack = pack => pack.scope === 'builtin' ? BUILTIN_ASSET_PACKS.find(b => b.id === pack.id && b.kind === pack.kind) : null;

// Sampling a 65³ table costs a few megabytes of parsing, so each file is read once per change.
const lutTables = new Map();
function lutTable(pack) {
  try {
    const recipe = builtinPack(pack)?.lutRecipe;
    let key, read;
    if (recipe) {
      key = 'builtin:' + pack.id;
      read = () => generateCubeLut(recipe);
    } else {
      const stat = fs.statSync(pack.entryPath);
      key = [pack.entryPath, stat.mtimeMs, stat.size].join('|');
      read = () => fs.readFileSync(pack.entryPath, 'utf8');
    }
    if (!lutTables.has(key)) {
      if (lutTables.size >= 200) lutTables.clear();
      lutTables.set(key, sampleCubeLut(read(), LUT_GRID).toString('base64'));
    }
    return { grid: LUT_GRID, table: lutTables.get(key) };
  } catch {
    return null;
  }
}

function fileRevision(pack) {
  const html = builtinPack(pack)?.html;
  if (html) return digest(pack.id, html, JSON.stringify(pack.params ?? {}));
  try {
    const stat = fs.statSync(pack.entryPath);
    return digest(pack.id, stat.mtimeMs, stat.size, JSON.stringify(pack.params ?? {}), pack.defaults?.duration ?? '');
  } catch {
    return null;
  }
}

/**
 * Preview description for one pack. `packs` is the full list the pack came from, with local paths,
 * so a style pack can show the LUT it refers to. Returns null when there is nothing to show.
 */
export function describePackPreview(pack, packs = []) {
  if (pack.kind === 'lut') {
    const lut = lutTable(pack);
    return lut && { type: 'lut', ...lut, intensity: pack.defaults?.intensity ?? 1 };
  }
  if (pack.kind === 'fx_preset') {
    if (!pack.fxPreset) return null;
    const lutPack = pack.fxPreset.lutId ? packs.find(x => x.kind === 'lut' && x.id === pack.fxPreset.lutId) : null;
    const lut = lutPack ? lutTable(lutPack) : null;
    return { type: 'fx', fx: pack.fxPreset, ...(lut && { lut: { ...lut, intensity: pack.fxPreset.lutIntensity ?? 1 } }) };
  }
  const layer = {
    blend: pack.defaults?.blend ?? (pack.kind === 'overlay_fx' ? 'screen' : 'normal'),
    opacity: pack.defaults?.opacity ?? 1
  };
  const rev = fileRevision(pack);
  if (!rev) return null;
  if (pack.format === 'web_motion' || pack.format === 'lottie') return { type: 'motion', rev, ...layer, duration: motionDuration(pack) };
  if (pack.format === 'image') return { type: 'image', rev, ...layer, scale: pack.defaults?.scale ?? 0.35 };
  if (pack.format === 'video_blend') return { type: 'video', rev, ...layer };
  return null;
}

function motionDuration(pack) {
  const info = pack.lottie;
  const native = info && (info.outPoint - info.inPoint) / info.fps;
  return Math.max(1, Math.min(6, Number(pack.defaults?.duration) || native || 2.5));
}

function withParams(html, params) {
  if (!params || typeof params !== 'object' || !Object.keys(params).length) return html;
  const script = `<script>window.__obParams=${JSON.stringify(params).replace(/</g, '\\u003c')};</script>`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, m => m + script) : script + html;
}

// One headless render at a time. A page full of stickers asks for all of them at once.
let renderQueue = Promise.resolve();
const rendering = new Map();
function renderOnce(file, work) {
  if (!rendering.has(file)) {
    const job = renderQueue.then(() => fs.existsSync(file) ? null : work());
    renderQueue = job.catch(() => {});
    rendering.set(file, job.finally(() => rendering.delete(file)));
  }
  return rendering.get(file);
}

// Loops for packs that were edited or removed are never asked for again. Keep the newest and drop the rest.
function pruneCache(dir, keep = 120) {
  try {
    const files = fs.readdirSync(dir).filter(n => n.endsWith('.webm'))
      .map(name => ({ name, at: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
    for (const { name } of files.slice(keep)) fs.rmSync(path.join(dir, name), { force: true });
  } catch {
    // Housekeeping only. The preview that was just rendered is already in place.
  }
}

function insidePacks(home, file) {
  const root = fs.realpathSync(globalPacksDir(home));
  const real = fs.realpathSync(file);
  return real.startsWith(root + path.sep) && fs.statSync(real).isFile() ? real : null;
}

/** The file behind a sticker or overlay preview: the pack's own media, or a cached loop rendered from its HTML. */
export async function libraryPresetPreviewFile({ home, category, id, signal } = {}) {
  if (!['sticker', 'overlay_fx'].includes(category)) throw new ProjectError('NOT_FOUND', '该分类没有可播放的预览');
  let pack;
  try { pack = getAssetPack({ home, id, kind: category }); } catch { pack = null; }
  if (!pack) throw new ProjectError('NOT_FOUND', '找不到资源包：' + id);

  if (pack.format === 'image' || pack.format === 'video_blend') {
    const mime = FILE_TYPES[pack.format][path.extname(pack.entryPath || '').toLowerCase()];
    let file = null;
    try { file = mime ? insidePacks(home, pack.entryPath) : null; } catch { file = null; }
    if (!file) throw new ProjectError('NOT_FOUND', '资源包媒体文件缺失');
    return { path: file, mime, size: fs.statSync(file).size };
  }
  const sticker = pack.format === 'lottie' ? stickerMotion({ template: 'pack:' + id }, { homeDir: home }) : null;
  if (!sticker && pack.format !== 'web_motion') throw new ProjectError('NOT_FOUND', '该资源包暂无预览');

  let html = sticker?.html ?? pack.html;
  if (!html) {
    let file = null;
    try { file = insidePacks(home, pack.entryPath); } catch { file = null; }
    if (!file) throw new ProjectError('NOT_FOUND', '动效资源包缺少 HTML 入口');
    html = fs.readFileSync(file, 'utf8');
  }
  if (!sticker) html = withParams(html, pack.params);
  const duration = motionDuration(pack);
  const dir = path.join(resolveHomeDir(home), 'library', '.preview-cache');
  const content = sticker ? digest(LOTTIE_VERSION, pack.sha256, html) : html;
  const out = path.join(dir, digest(MOTION_PREVIEW_VERSION, content, duration) + '.webm');
  if (!fs.existsSync(out)) {
    await renderOnce(out, async () => {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = path.join(dir, randomUUID() + '.webm');
      try {
        await renderWebMotion({
          spec: { ...sticker, template: 'custom_html', html, duration, aspectRatio: 'landscape', mode: 'preview', transparent: true },
          output: tmp, step: 'library_preview', signal
        });
        fs.renameSync(tmp, out);
        pruneCache(dir);
      } catch (error) {
        throw error instanceof ProjectError ? error
          : new ProjectError(error?.code === 'TOOL_MISSING' ? 'TOOL_MISSING' : 'INVALID', '预览渲染失败：' + (error?.message || error));
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    });
  }
  return { path: out, mime: 'video/webm', size: fs.statSync(out).size };
}
