// Declarative, zero-code-execution local Asset Pack protocol (openbacklot-asset-pack/v1).
// Supports importing/exporting portable .obpack.zip archives or local directories containing:
// - media assets (sfx, bgm, voice, reference, style) -> ~/.openbacklot/library
// - HTML motion templates (.html, rendered strictly under STRICT_CSP_META) -> ~/.openbacklot/library/motion-templates
// - rhythm blueprints (.md, validated via parseBlueprintMarkdown) -> ~/.openbacklot/library/blueprints
// - caption style presets (.json, validated via normalizeCaptionStyle) -> ~/.openbacklot/library/caption-styles
import fs from 'node:fs';
import os from 'node:os';
import { LOTTIE_RUNTIME_ID, LOTTIE_VERSION, verifiedRuntime, verifiedPlayer } from './lottie-runtime.js';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { buildZip, readZip } from '../media/zip.js';
import { WEB_MOTION_THEMES } from '../media/web-motion-templates.js';
import { normalizeCaptionStyle } from '../media/caption-motion.js';
import { parseBlueprintMarkdown } from '../production/blueprint.js';
import { builtinMotionPack, withMotionParams } from './asset-library.js';
import { LIBRARY_CATEGORIES } from './library.js';

export const ASSET_PACK_FORMAT = 'openbacklot-asset-pack/v1';

const SAFE_ID = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const MAX_PACK_ITEMS = 120;
const MAX_TEXT_ASSET_BYTES = 200 * 1024;
const MAX_STYLE_BYTES = 32 * 1024;
const MEDIA_CATEGORIES = new Set(['sfx', 'bgm', 'voice', 'reference', 'style']);
const MEDIA_EXTS = new Map([
  ['.png', { kind: 'image', mime: 'image/png' }],
  ['.jpg', { kind: 'image', mime: 'image/jpeg' }],
  ['.jpeg', { kind: 'image', mime: 'image/jpeg' }],
  ['.webp', { kind: 'image', mime: 'image/webp' }],
  ['.mp4', { kind: 'video', mime: 'video/mp4' }],
  ['.mov', { kind: 'video', mime: 'video/quicktime' }],
  ['.webm', { kind: 'video', mime: 'video/webm' }],
  ['.mp3', { kind: 'audio', mime: 'audio/mpeg' }],
  ['.wav', { kind: 'audio', mime: 'audio/wav' }],
  ['.m4a', { kind: 'audio', mime: 'audio/mp4' }],
  ['.aac', { kind: 'audio', mime: 'audio/aac' }],
  ['.ogg', { kind: 'audio', mime: 'audio/ogg' }]
]);
const BLOCKED_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.sh', '.bash', '.zsh', '.py', '.rb', '.php', '.exe', '.dll', '.so', '.dylib', '.bat', '.cmd', '.ps1', '.app', '.dmg']);

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function resolveHome(homeDir) {
  return path.resolve(homeDir || process.env.OPENBACKLOT_HOME || path.join(os.homedir(), '.openbacklot'));
}

function slugify(text, fallback = 'pack') {
  const raw = String(text || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  if (raw && SAFE_ID.test(raw)) return raw;
  const h = createHash('sha1').update(String(text || fallback)).digest('hex').slice(0, 8);
  return `${fallback}-${h}`;
}

function cleanRelPath(raw) {
  const norm = String(raw || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!norm || norm.endsWith('/')) return null;
  const parts = norm.split('/').filter(Boolean);
  if (!parts.length || parts.some(p => p === '.' || p === '..')) return null;
  return parts.join('/');
}

function cleanTags(list, max = 12) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map(t => String(t ?? '').trim()).filter(Boolean).map(t => t.slice(0, 40)))].slice(0, max);
}

function writeAtomic(file, content, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  fs.writeFileSync(tmp, content, { mode, flush: true });
  fs.renameSync(tmp, file);
}

function packsMetaPaths(homeDir) {
  const root = path.join(resolveHome(homeDir), 'library');
  return {
    root,
    registryFile: path.join(root, 'packs.json'),
    player: path.join(root, 'runtime-lottie-light', 'player.txt'),
    playerLicense: path.join(root, 'runtime-lottie-light', 'LICENSE.md'),
    motionDir: path.join(root, 'motion-templates'),
    captionDir: path.join(root, 'caption-styles'),
    blueprintsDir: path.join(root, 'blueprints')
  };
}

// Runtime packs never supply arbitrary executable code. Verify the pinned bytes again on use.
export function loadLottieRuntime(homeDir) {
  const paths = packsMetaPaths(homeDir);
  const st = fs.lstatSync(paths.player, { throwIfNoEntry: false });
  const player = st?.isFile() && st.size <= MAX_TEXT_ASSET_BYTES && fs.readFileSync(paths.player);
  if (!verifiedPlayer(player) || !loadRegistry(paths.registryFile).packs.some(p => p.id === LOTTIE_RUNTIME_ID && p.version === LOTTIE_VERSION)) {
    throw new Error('Lottie 离线播放器缺失或校验失败，请在工作台资源库导入官方 runtime-lottie-light.obpack.zip 后重试');
  }
  return player.toString('utf8');
}

function loadRegistry(registryFile) {
  try {
    const data = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
    return {
      version: 1,
      packs: Array.isArray(data.packs) ? data.packs : []
    };
  } catch (err) {
    if (err.code === 'ENOENT') return { version: 1, packs: [] };
    throw err;
  }
}

/**
 * Resolve an installed Asset Pack HTML motion template by `pack:<id>` (or bare `<id>`).
 * Returns null if not found. Safe for use inside motion renderers.
 */
export function resolveLibraryMotionTemplate(homeDir, templateRef, { params, builtinOnly = false } = {}) {
  if (typeof templateRef !== 'string') return null;
  const trimmed = templateRef.trim();
  const id = trimmed.startsWith('pack:') ? trimmed.slice(5) : trimmed;
  if (!SAFE_ID.test(id)) return null;
  const paths = packsMetaPaths(homeDir);
  const file = path.join(paths.motionDir, `${id}.html`);
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (builtinOnly || !st?.isFile() || st.size <= 0 || st.size > MAX_TEXT_ASSET_BYTES) {
    const pack = builtinMotionPack(id);
    if (!pack) return null;
    const values = { ...pack.params, ...params };
    return {
      id, ref: 'pack:' + id, name: pack.name, kind: pack.kind, builtin: true, params: values,
      defaultDuration: pack.defaults.duration, transparent: true, tags: pack.tags, theme: 'midnight',
      html: withMotionParams(pack.html, values)
    };
  }
  const reg = loadRegistry(paths.registryFile);
  let meta = null;
  for (const pack of reg.packs) {
    const hit = (pack.motionTemplates || []).find(t => t.id === id);
    if (hit) {
      meta = { ...hit, packId: pack.id, packName: pack.name };
      break;
    }
  }
  const html = fs.readFileSync(file, 'utf8');
  return {
    id,
    ref: `pack:${id}`,
    name: meta?.name || id,
    packId: meta?.packId || null,
    packName: meta?.packName || null,
    theme: meta?.theme && Object.hasOwn(WEB_MOTION_THEMES, meta.theme) ? meta.theme : 'midnight',
    defaultDuration: Number.isFinite(meta?.defaultDuration) ? meta.defaultDuration : 3,
    transparent: Boolean(meta?.transparent),
    tags: meta?.tags || [],
    html
  };
}

function readZipAsMap(zipBuf, fail) {
  let entries;
  try {
    entries = readZip(zipBuf, { maxEntries: 250, maxTotalBytes: 250 * 1024 * 1024, maxEntryBytes: 100 * 1024 * 1024 });
  } catch (err) {
    fail('INVALID', `资源包压缩文件无效：${err.message}`);
  }
  if (!entries.length) fail('INVALID', '资源包压缩文件为空');
  // Strip single top-level directory wrapper if manifest.json lives one level down
  let prefix = '';
  if (!entries.some(e => e.path === 'manifest.json')) {
    const topManifests = entries.filter(e => /^[^/]+\/manifest\.json$/.test(e.path));
    if (topManifests.length === 1) {
      prefix = topManifests[0].path.slice(0, -'manifest.json'.length);
    }
  }
  const map = new Map();
  for (const e of entries) {
    const rel = prefix && e.path.startsWith(prefix) ? e.path.slice(prefix.length) : e.path;
    const clean = cleanRelPath(rel);
    if (!clean) continue;
    map.set(clean, e.data);
  }
  return map;
}

function readDirAsMap(dirPath, fail) {
  let realRoot;
  try {
    realRoot = fs.realpathSync(dirPath);
  } catch {
    fail('NOT_FOUND', `找不到资源包目录：${dirPath}`);
  }
  const st = fs.statSync(realRoot);
  if (!st.isDirectory()) fail('INVALID', `不是有效的资源包目录：${dirPath}`);

  const map = new Map();
  let totalBytes = 0;
  const walk = (cur, depth) => {
    if (depth > 4 || map.size >= 250) return;
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) fail('INVALID', `资源包不允许包含符号链接：${entry.name}`);
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        const fstat = fs.statSync(full);
        if (fstat.size > 100 * 1024 * 1024) fail('INVALID', `资源包单文件过大：${entry.name}`);
        totalBytes += fstat.size;
        if (totalBytes > 250 * 1024 * 1024) fail('INVALID', '资源包总体积不能超过 250 MB');
        const rel = cleanRelPath(path.relative(realRoot, full));
        if (rel) map.set(rel, fs.readFileSync(full));
      }
    }
  };
  walk(realRoot, 0);
  return map;
}

export function createAssetPackStore({ homeDir, library, ProjectError }) {
  const paths = packsMetaPaths(homeDir);
  const fail = (code, msg) => { throw new ProjectError(code, msg); };

  const saveRegistry = reg => writeAtomic(paths.registryFile, JSON.stringify(reg, null, 2) + '\n', 0o600);

  return {
    format: ASSET_PACK_FORMAT,

    list() {
      const reg = loadRegistry(paths.registryFile);
      const motionTemplates = [];
      const captionStyles = [];
      const packs = reg.packs.map(pack => {
        const mts = (pack.motionTemplates || []).filter(t => fs.existsSync(path.join(paths.motionDir, `${t.id}.html`)));
        const css = (pack.captionStyles || []).filter(s => fs.existsSync(path.join(paths.captionDir, `${s.id}.json`)));
        const bps = (pack.blueprints || []).filter(b => fs.existsSync(path.join(paths.blueprintsDir, `${b.id}.md`)));
        for (const mt of mts) motionTemplates.push({ ...mt, ref: `pack:${mt.id}`, packId: pack.id, packName: pack.name });
        for (const cs of css) captionStyles.push({ ...cs, packId: pack.id, packName: pack.name });
        return {
          ...pack,
          motionTemplates: mts,
          captionStyles: css,
          blueprints: bps,
          counts: {
            media: (pack.mediaItemIds || []).length,
            motionTemplates: mts.length,
            blueprints: bps.length,
            captionStyles: css.length
          }
        };
      });
      return { format: ASSET_PACK_FORMAT, packs, motionTemplates, captionStyles };
    },

    getMotionTemplate: idOrRef => resolveLibraryMotionTemplate(homeDir, idOrRef),

    getCaptionStyle(id) {
      if (typeof id !== 'string' || !SAFE_ID.test(id.trim())) return null;
      const cleanId = id.trim();
      const file = path.join(paths.captionDir, `${cleanId}.json`);
      const st = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!st?.isFile() || st.size <= 0 || st.size > MAX_STYLE_BYTES) return null;
      const style = normalizeCaptionStyle(JSON.parse(fs.readFileSync(file, 'utf8')));
      const reg = loadRegistry(paths.registryFile);
      let meta = null;
      for (const p of reg.packs) {
        const hit = (p.captionStyles || []).find(c => c.id === cleanId);
        if (hit) { meta = { ...hit, packId: p.id, packName: p.name }; break; }
      }
      return { id: cleanId, name: meta?.name || cleanId, packId: meta?.packId || null, tags: meta?.tags || [], style };
    },

    importPack({ zipBytes = null, filePath = null, dirPath = null } = {}) {
      let fileMap;
      if (Buffer.isBuffer(zipBytes) && zipBytes.length > 0) {
        fileMap = readZipAsMap(zipBytes, fail);
      } else if (typeof dirPath === 'string' && dirPath.trim()) {
        if (!path.isAbsolute(dirPath.trim())) fail('INVALID', '资源包目录须为绝对路径');
        fileMap = readDirAsMap(dirPath.trim(), fail);
      } else if (typeof filePath === 'string' && filePath.trim()) {
        const target = filePath.trim();
        if (!path.isAbsolute(target)) fail('INVALID', '资源包路径须为绝对路径');
        let st;
        try { st = fs.statSync(target); } catch { fail('NOT_FOUND', `找不到资源包：${target}`); }
        if (st.isDirectory()) fileMap = readDirAsMap(target, fail);
        else fileMap = readZipAsMap(fs.readFileSync(target), fail);
      } else {
        fail('INVALID', '请提供资源包内容（zipBytes、filePath 或 dirPath）');
      }

      // Reject any executable / script files anywhere in the pack
      for (const rel of fileMap.keys()) {
        const ext = path.extname(rel).toLowerCase();
        if (BLOCKED_EXTS.has(ext)) {
          fail('INVALID', `资源包只支持声明式素材与模板，不允许包含脚本或可执行文件：${rel}`);
        }
      }

      const manifestBuf = fileMap.get('manifest.json');
      if (!manifestBuf) fail('INVALID', '资源包缺少 manifest.json');
      let manifest;
      try {
        manifest = JSON.parse(manifestBuf.toString('utf8'));
      } catch {
        fail('INVALID', 'manifest.json 不是合法的 JSON');
      }
      if (!manifest || typeof manifest !== 'object' || manifest.format !== ASSET_PACK_FORMAT) {
        fail('INVALID', `不支持的资源包格式（需要 format="${ASSET_PACK_FORMAT}"）`);
      }

      const packId = manifest.id ? String(manifest.id).trim() : slugify(manifest.name, 'pack');
      if (!SAFE_ID.test(packId)) fail('INVALID', '资源包 id 须为小写字母、数字、- 或 _（2–64 字）');
      const packName = String(manifest.name || packId).trim().slice(0, 80);
      const packVersion = String(manifest.version || '1.0.0').trim().slice(0, 32);
      const description = String(manifest.description || '').trim().slice(0, 400);
      const author = String(manifest.author || '').trim().slice(0, 80);
      const license = String(manifest.license || '').trim().slice(0, 60);
      const packTags = cleanTags(manifest.tags, 8);

      if (!Array.isArray(manifest.items) || manifest.items.length === 0) {
        fail('INVALID', 'manifest.items 须为非空数组');
      }
      if (manifest.items.length > MAX_PACK_ITEMS) {
        fail('INVALID', `单个资源包最多包含 ${MAX_PACK_ITEMS} 项`);
      }

      const runtime = packId === LOTTIE_RUNTIME_ID;
      if (runtime && (packVersion !== LOTTIE_VERSION || license !== 'MIT' || fileMap.size !== 3 ||
          manifest.items.length !== 1 || manifest.items[0]?.type !== 'lottie_runtime' ||
          manifest.items[0].file !== 'player.txt' || !verifiedRuntime(fileMap.get('player.txt'), fileMap.get('LICENSE.md')))) {
        fail('INVALID', 'Lottie 官方运行时包版本、文件或摘要校验失败');
      }
      // Phase 1: Validate every item completely before writing anything to disk
      const stagedMedia = [];
      const stagedMotion = [];
      const stagedBlueprints = [];
      const stagedCaptions = [];
      const seenMotionIds = new Set();
      const seenBlueprintIds = new Set();
      const seenCaptionIds = new Set();

      for (let i = 0; i < manifest.items.length; i++) {
        const raw = manifest.items[i];
        if (!raw || typeof raw !== 'object') fail('INVALID', `第 ${i + 1} 项配置无效`);
        const rel = cleanRelPath(raw.file);
        if (!rel) fail('INVALID', `第 ${i + 1} 项文件路径无效：${raw.file}`);
        const buf = fileMap.get(rel);
        if (!buf || buf.length === 0) fail('INVALID', `资源包缺少文件：${rel}`);
        const ext = path.extname(rel).toLowerCase();
        const itemTags = cleanTags([...packTags, ...(raw.tags || []), `pack:${packId}`]);

        if (runtime) continue;
        if (raw.type === 'media') {
          const meta = MEDIA_EXTS.get(ext);
          if (!meta) fail('INVALID', `不支持的媒体文件扩展名：${rel}`);
          const category = String(raw.category || (meta.kind === 'audio' ? 'sfx' : 'reference')).trim();
          if (!MEDIA_CATEGORIES.has(category)) fail('INVALID', `媒体项分类无效：${category}`);
          stagedMedia.push({
            bytes: buf,
            name: String(raw.name || path.basename(rel)).trim().slice(0, 120),
            category,
            kind: meta.kind,
            ext: ext.slice(1),
            mime: meta.mime,
            tags: itemTags
          });
        } else if (raw.type === 'motion_template') {
          if (ext !== '.html' && ext !== '.htm') fail('INVALID', `动效模板须为 .html 文件：${rel}`);
          if (buf.length > MAX_TEXT_ASSET_BYTES) fail('INVALID', `动效模板文件超过 200 KB：${rel}`);
          const html = buf.toString('utf8');
          if (!html.trim()) fail('INVALID', `动效模板内容为空：${rel}`);
          const id = raw.id ? String(raw.id).trim() : slugify(raw.name || path.basename(rel, ext), 'motion');
          if (!SAFE_ID.test(id)) fail('INVALID', `动效模板 id 无效：${id}`);
          if (seenMotionIds.has(id)) fail('INVALID', `资源包内存在重复动效模板 id：${id}`);
          seenMotionIds.add(id);
          const theme = raw.theme ? String(raw.theme).trim() : 'midnight';
          if (!Object.hasOwn(WEB_MOTION_THEMES, theme)) fail('INVALID', `动效模板主题无效：${theme}`);
          const defaultDuration = raw.defaultDuration != null ? Number(raw.defaultDuration) : 3;
          if (!Number.isFinite(defaultDuration) || defaultDuration < 1 || defaultDuration > 30) {
            fail('INVALID', `动效模板默认时长须为 1–30 秒：${id}`);
          }
          stagedMotion.push({
            id,
            name: String(raw.name || id).trim().slice(0, 80),
            description: String(raw.description || '').trim().slice(0, 240),
            theme,
            defaultDuration,
            transparent: Boolean(raw.transparent),
            tags: cleanTags([...packTags, ...(raw.tags || [])]),
            digest: sha256(buf),
            html
          });
        } else if (raw.type === 'blueprint') {
          if (ext !== '.md') fail('INVALID', `节奏蓝图须为 .md 文件：${rel}`);
          if (buf.length > MAX_TEXT_ASSET_BYTES) fail('INVALID', `节奏蓝图文件超过 200 KB：${rel}`);
          const md = buf.toString('utf8');
          let parsed;
          try {
            parsed = parseBlueprintMarkdown(md);
          } catch (err) {
            fail('INVALID', `节奏蓝图解析失败（${rel}）：${err.message}`);
          }
          const id = raw.id ? String(raw.id).trim() : parsed.id;
          if (!SAFE_ID.test(id)) fail('INVALID', `节奏蓝图 id 无效：${id}`);
          if (seenBlueprintIds.has(id)) fail('INVALID', `资源包内存在重复蓝图 id：${id}`);
          seenBlueprintIds.add(id);
          stagedBlueprints.push({
            id,
            name: String(raw.name || parsed.name || id).trim().slice(0, 80),
            category: parsed.category || 'custom',
            shots: parsed.shots.length,
            tags: cleanTags([...packTags, ...(raw.tags || [])]),
            markdown: md
          });
        } else if (raw.type === 'caption_style') {
          if (ext !== '.json') fail('INVALID', `字幕样式预设须为 .json 文件：${rel}`);
          if (buf.length > MAX_STYLE_BYTES) fail('INVALID', `字幕样式预设文件超过 32 KB：${rel}`);
          let style;
          try {
            style = normalizeCaptionStyle(JSON.parse(buf.toString('utf8')));
          } catch (err) {
            fail('INVALID', `字幕样式预设无效（${rel}）：${err.message}`);
          }
          if (!style || style.preset === 'none') fail('INVALID', `字幕样式预设不能为 none：${rel}`);
          const id = raw.id ? String(raw.id).trim() : slugify(raw.name || path.basename(rel, ext), 'caption');
          if (!SAFE_ID.test(id)) fail('INVALID', `字幕样式 id 无效：${id}`);
          if (seenCaptionIds.has(id)) fail('INVALID', `资源包内存在重复字幕样式 id：${id}`);
          seenCaptionIds.add(id);
          stagedCaptions.push({
            id,
            name: String(raw.name || id).trim().slice(0, 80),
            preset: style.preset,
            tags: cleanTags([...packTags, ...(raw.tags || [])]),
            style
          });
        } else {
          fail('INVALID', `不支持的资源项类型：${raw.type}（支持 media / motion_template / blueprint / caption_style）`);
        }
      }

      // Phase 2: Commit validated artifacts atomically
      if (runtime) {
        writeAtomic(paths.playerLicense, fileMap.get('LICENSE.md'));
        writeAtomic(paths.player, fileMap.get('player.txt'));
      }
      const importedMedia = [];
      for (const m of stagedMedia) {
        const added = library.addItem(m);
        importedMedia.push(added);
      }
      for (const mt of stagedMotion) {
        writeAtomic(path.join(paths.motionDir, `${mt.id}.html`), mt.html, 0o644);
      }
      for (const bp of stagedBlueprints) {
        writeAtomic(path.join(paths.blueprintsDir, `${bp.id}.md`), bp.markdown, 0o644);
      }
      for (const cs of stagedCaptions) {
        writeAtomic(path.join(paths.captionDir, `${cs.id}.json`), JSON.stringify(cs.style, null, 2) + '\n', 0o644);
      }

      const reg = loadRegistry(paths.registryFile);
      const prevIdx = reg.packs.findIndex(p => p.id === packId);
      const record = {
        id: packId,
        name: packName,
        version: packVersion,
        description,
        author,
        license,
        tags: packTags,
        mediaItemIds: [...new Set(importedMedia.map(m => m.id))],
        motionTemplates: stagedMotion.map(({ html, ...meta }) => meta),
        blueprints: stagedBlueprints.map(({ markdown, ...meta }) => meta),
        captionStyles: stagedCaptions.map(({ style, ...meta }) => ({ ...meta, style })),
        importedAt: new Date().toISOString()
      };
      if (prevIdx >= 0) reg.packs[prevIdx] = record;
      else reg.packs.unshift(record);
      saveRegistry(reg);

      return {
        pack: {
          ...record,
          counts: {
            media: record.mediaItemIds.length,
            motionTemplates: record.motionTemplates.length,
            blueprints: record.blueprints.length,
            captionStyles: record.captionStyles.length
          }
        },
        replaced: prevIdx >= 0,
        imported: {
          media: importedMedia.length,
          motionTemplates: stagedMotion.length,
          blueprints: stagedBlueprints.length,
          captionStyles: stagedCaptions.length
        }
      };
    },

    exportPack({
      id = null,
      name = 'OpenBacklot Asset Pack',
      description = '',
      version = '1.0.0',
      author = '',
      license = 'MIT',
      tags = [],
      itemIds = [],
      motionTemplateIds = [],
      blueprintIds = [],
      captionStyleIds = []
    } = {}) {
      const packId = id ? String(id).trim() : slugify(name, 'pack');
      if (!SAFE_ID.test(packId)) fail('INVALID', '资源包 id 须为小写字母、数字、- 或 _');
      const entries = [];
      const manifestItems = [];

      for (const itemId of itemIds || []) {
        const resolved = library.resolveItem(itemId);
        const bytes = fs.readFileSync(resolved.path);
        const ext = resolved.ext ? `.${resolved.ext.replace(/^\./, '')}` : path.extname(resolved.path).toLowerCase();
        const safeFile = `media/${slugify(path.basename(resolved.name, ext), 'item')}-${manifestItems.length + 1}${ext}`;
        const category = MEDIA_CATEGORIES.has(resolved.category) ? resolved.category : (resolved.kind === 'audio' ? 'sfx' : 'reference');
        entries.push({ name: safeFile, data: bytes });
        manifestItems.push({
          type: 'media',
          file: safeFile,
          category,
          name: resolved.name,
          tags: cleanTags((resolved.tags || []).filter(t => !t.startsWith('pack:')))
        });
      }

      for (const rawMtId of motionTemplateIds || []) {
        const mt = resolveLibraryMotionTemplate(homeDir, rawMtId);
        if (!mt) fail('NOT_FOUND', `找不到已安装的动效模板：${rawMtId}`);
        const safeFile = `motion/${mt.id}.html`;
        entries.push({ name: safeFile, data: Buffer.from(mt.html, 'utf8') });
        manifestItems.push({
          type: 'motion_template',
          id: mt.id,
          file: safeFile,
          name: mt.name,
          theme: mt.theme,
          defaultDuration: mt.defaultDuration,
          transparent: mt.transparent,
          tags: mt.tags
        });
      }

      for (const rawBpId of blueprintIds || []) {
        const bpId = String(rawBpId || '').trim();
        if (!SAFE_ID.test(bpId)) fail('INVALID', `蓝图 id 无效：${bpId}`);
        const bpFile = path.join(paths.blueprintsDir, `${bpId}.md`);
        if (!fs.existsSync(bpFile)) fail('NOT_FOUND', `找不到全局蓝图：${bpId}`);
        const md = fs.readFileSync(bpFile, 'utf8');
        const parsed = parseBlueprintMarkdown(md);
        const safeFile = `blueprints/${bpId}.md`;
        entries.push({ name: safeFile, data: Buffer.from(md, 'utf8') });
        manifestItems.push({
          type: 'blueprint',
          id: bpId,
          file: safeFile,
          name: parsed.name
        });
      }

      for (const rawCsId of captionStyleIds || []) {
        const cs = this.getCaptionStyle(rawCsId);
        if (!cs) fail('NOT_FOUND', `找不到字幕样式预设：${rawCsId}`);
        const safeFile = `styles/${cs.id}.json`;
        entries.push({ name: safeFile, data: Buffer.from(JSON.stringify(cs.style, null, 2) + '\n', 'utf8') });
        manifestItems.push({
          type: 'caption_style',
          id: cs.id,
          file: safeFile,
          name: cs.name,
          tags: cs.tags
        });
      }

      if (!manifestItems.length) fail('INVALID', '请至少选择一项素材、动效模板、蓝图或字幕样式进行打包');

      const manifest = {
        format: ASSET_PACK_FORMAT,
        id: packId,
        name: String(name || packId).trim().slice(0, 80),
        version: String(version || '1.0.0').trim().slice(0, 32),
        description: String(description || '').trim().slice(0, 400),
        ...(author ? { author: String(author).trim().slice(0, 80) } : {}),
        ...(license ? { license: String(license).trim().slice(0, 60) } : {}),
        tags: cleanTags(tags, 8),
        items: manifestItems
      };

      const zipEntries = [
        { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8') },
        ...entries
      ];
      return {
        filename: `${packId}.obpack.zip`,
        manifest,
        bytes: buildZip(zipEntries)
      };
    },

    removePack(packId, { removeMedia = false } = {}) {
      if (typeof packId !== 'string' || !SAFE_ID.test(packId.trim())) {
        fail('INVALID', '资源包 id 无效');
      }
      const cleanId = packId.trim();
      const reg = loadRegistry(paths.registryFile);
      const idx = reg.packs.findIndex(p => p.id === cleanId);
      if (idx < 0) fail('NOT_FOUND', `找不到资源包：${cleanId}`);
      const [removed] = reg.packs.splice(idx, 1);

      if (cleanId === LOTTIE_RUNTIME_ID) {
        fs.rmSync(paths.player, { force: true });
        fs.rmSync(paths.playerLicense, { force: true });
      }
      const stillUsedMotion = new Set(reg.packs.flatMap(p => (p.motionTemplates || []).map(t => t.id)));
      const stillUsedCaption = new Set(reg.packs.flatMap(p => (p.captionStyles || []).map(c => c.id)));
      const stillUsedBlueprints = new Set(reg.packs.flatMap(p => (p.blueprints || []).map(b => b.id)));
      const stillUsedMedia = new Set(reg.packs.flatMap(p => p.mediaItemIds || []));

      for (const mt of removed.motionTemplates || []) {
        if (!stillUsedMotion.has(mt.id)) fs.rmSync(path.join(paths.motionDir, `${mt.id}.html`), { force: true });
      }
      for (const cs of removed.captionStyles || []) {
        if (!stillUsedCaption.has(cs.id)) fs.rmSync(path.join(paths.captionDir, `${cs.id}.json`), { force: true });
      }
      for (const bp of removed.blueprints || []) {
        if (!stillUsedBlueprints.has(bp.id)) fs.rmSync(path.join(paths.blueprintsDir, `${bp.id}.md`), { force: true });
      }
      let removedMediaCount = 0;
      if (removeMedia) {
        for (const mid of removed.mediaItemIds || []) {
          if (stillUsedMedia.has(mid)) continue;
          try { library.removeItem(mid); removedMediaCount++; } catch {}
        }
      }
      saveRegistry(reg);
      return { removed: true, id: cleanId, removedMediaCount };
    }
  };
}
