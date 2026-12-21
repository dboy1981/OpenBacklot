// Cross-project shared global asset library (~/.openbacklot/library) with safe external directory mounts.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_AUDIO, builtinAudio, builtinAudioFile } from '../media/builtin-audio.js';

export const LIBRARY_CATEGORIES = {
  sfx: '音效',
  bgm: '配乐',
  voice: '音色样本',
  reference: '参考图/视频',
  style: '画风基准',
  blueprint: '节奏蓝图',
  lut: '3D LUT 滤镜',
  sticker: '动态贴纸 / 花字',
  overlay_fx: '光效 / 粒子叠层',
  fx_preset: '特效风格组合包'
};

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

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function isSensitiveDir(realDir, homeDir) {
  const normalized = realDir.replace(/\/+$/, '') || '/';
  const blocked = [
    '/', '/System', '/bin', '/sbin', '/usr', '/etc', '/var', '/private/etc', '/private/var',
    'C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)'
  ];
  if (blocked.some(b => normalized.toLowerCase() === b.toLowerCase())) return true;
  const userHome = os.homedir();
  const sensitiveHome = ['.ssh', '.gnupg', '.aws', '.kube', '.config', '.openbacklot'].map(s => path.join(userHome, s));
  if (homeDir) sensitiveHome.push(path.resolve(homeDir));
  return sensitiveHome.some(s => normalized === s || normalized.startsWith(s + path.sep));
}

function scanMountFiles(mount, maxFiles = 300, maxDepth = 3) {
  const out = [];
  let rootReal;
  try {
    rootReal = fs.realpathSync(mount.path);
    if (!fs.statSync(rootReal).isDirectory()) return { available: false, files: [] };
  } catch {
    return { available: false, files: [] };
  }

  const walk = (dir, depth) => {
    if (depth > maxDepth || out.length >= maxFiles) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= maxFiles) break;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      const meta = MEDIA_EXTS.get(ext);
      if (!meta) continue;
      let stat;
      try { stat = fs.statSync(full); } catch { continue; }
      if (stat.size <= 0 || stat.size > 200 * 1024 * 1024) continue;
      const rel = path.relative(rootReal, full);
      const id = 'mount:' + mount.id + ':' + Buffer.from(rel, 'utf8').toString('base64url');
      out.push({
        id,
        mountId: mount.id,
        mountLabel: mount.label,
        name: entry.name,
        relPath: rel,
        filePath: full,
        kind: meta.kind,
        ext: ext.slice(1),
        mime: meta.mime,
        category: mount.defaultCategory || (meta.kind === 'audio' ? 'sfx' : 'reference'),
        size: stat.size,
        tags: [mount.label],
        source: 'mount',
        created: stat.mtime.toISOString()
      });
    }
  };
  walk(rootReal, 0);
  return { available: true, files: out };
}

export function createGlobalLibrary(homeDir, ProjectError) {
  const root = path.join(homeDir, 'library');
  const filesDir = path.join(root, 'files');
  const indexFile = path.join(root, 'index.json');

  const ensure = () => fs.mkdirSync(filesDir, { recursive: true, mode: 0o700 });

  const load = () => {
    try {
      const data = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
      return {
        version: 1,
        items: Array.isArray(data.items) ? data.items : [],
        mounts: Array.isArray(data.mounts) ? data.mounts : []
      };
    } catch (error) {
      if (error.code === 'ENOENT') return { version: 1, items: [], mounts: [] };
      throw error;
    }
  };

  const save = data => {
    ensure();
    const tmp = indexFile + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flush: true });
    fs.renameSync(tmp, indexFile);
  };

  const update = fn => {
    const data = load();
    const res = fn(data);
    save(data);
    return res;
  };

  const fileFor = item => path.join(filesDir, item.storedName);
  // Built-in sounds and music are synthesized on first use and kept here. Listing never renders them.
  const builtinDir = path.join(root, '.builtin-cache', 'audio');

  return {
    root,
    categories: LIBRARY_CATEGORIES,

    list({ category = null, q = '' } = {}) {
      const data = load();
      const query = String(q || '').trim().toLowerCase();
      const ownItems = data.items.map(it => ({
        ...it,
        source: 'library',
        available: fs.existsSync(fileFor(it))
      }));

      const mountSummaries = [];
      const mountItems = [];
      for (const m of data.mounts) {
        const scan = scanMountFiles(m);
        mountSummaries.push({ ...m, available: scan.available, count: scan.files.length });
        mountItems.push(...scan.files);
      }

      const filterItem = it => {
        if (category && Object.hasOwn(LIBRARY_CATEGORIES, category) && it.category !== category) return false;
        if (query) {
          const hay = `${it.name || ''} ${(it.tags || []).join(' ')} ${it.mountLabel || ''} ${it.description || ''}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      };

      return {
        categories: LIBRARY_CATEGORIES,
        // The user's own files come first: pickers and auto-match prefer them over built-ins.
        items: [...ownItems, ...mountItems, ...BUILTIN_AUDIO.map(it => ({ ...it, available: true }))].filter(filterItem),
        mounts: mountSummaries
      };
    },

    addItem({ bytes, filePath, name, category = 'reference', kind = null, ext = null, mime = null, tags = [], sourceProjectId = null, sourceMediaId = null }) {
      if (!Object.hasOwn(LIBRARY_CATEGORIES, category)) {
        throw new ProjectError('INVALID', '不支持的资源分类：' + category);
      }
      let buf = bytes;
      let resolvedName = name;
      let resolvedExt = ext ? String(ext).replace(/^\./, '').toLowerCase() : '';
      if (!buf && filePath) {
        if (!path.isAbsolute(filePath) || !fs.existsSync(filePath)) {
          throw new ProjectError('NOT_FOUND', '找不到源文件：' + filePath);
        }
        buf = fs.readFileSync(filePath);
        if (!resolvedName) resolvedName = path.basename(filePath);
        if (!resolvedExt) resolvedExt = path.extname(filePath).replace(/^\./, '').toLowerCase();
      }
      if (!Buffer.isBuffer(buf) || buf.length === 0) {
        throw new ProjectError('INVALID', '资源内容不能为空');
      }
      if (buf.length > 100 * 1024 * 1024) {
        throw new ProjectError('INVALID', '单个资源不能超过 100 MB');
      }
      const extKey = resolvedExt ? '.' + resolvedExt : '';
      const meta = MEDIA_EXTS.get(extKey);
      const finalKind = kind || meta?.kind || (category === 'sfx' || category === 'bgm' || category === 'voice' ? 'audio' : 'image');
      const finalMime = mime || meta?.mime || 'application/octet-stream';
      const finalExt = resolvedExt || (finalKind === 'audio' ? 'mp3' : finalKind === 'video' ? 'mp4' : 'png');
      const digest = hash(buf);
      const cleanName = String(resolvedName || `asset-${digest.slice(0, 8)}.${finalExt}`).trim().slice(0, 120);
      const cleanTags = Array.isArray(tags)
        ? [...new Set(tags.map(t => String(t).trim()).filter(Boolean))].slice(0, 12)
        : [];

      return update(data => {
        const dup = data.items.find(it => it.digest === digest && it.category === category);
        if (dup) {
          if (!fs.existsSync(fileFor(dup))) {
            ensure();
            fs.writeFileSync(fileFor(dup), buf);
          }
          return { ...dup, duplicate: true, source: 'library' };
        }
        ensure();
        const id = 'lib_' + randomUUID().replace(/-/g, '').slice(0, 12);
        const storedName = `${digest.slice(0, 20)}.${finalExt}`;
        const dest = path.join(filesDir, storedName);
        if (!fs.existsSync(dest)) fs.writeFileSync(dest, buf);
        const record = {
          id,
          name: cleanName,
          category,
          kind: finalKind,
          ext: finalExt,
          mime: finalMime,
          size: buf.length,
          digest,
          storedName,
          tags: cleanTags,
          sourceProjectId,
          sourceMediaId,
          created: new Date().toISOString()
        };
        data.items.unshift(record);
        return { ...record, duplicate: false, source: 'library' };
      });
    },

    removeItem(itemId) {
      if (builtinAudio(itemId)) throw new ProjectError('INVALID', '内置音效和配乐不能移除');
      if (typeof itemId !== 'string' || !itemId.startsWith('lib_')) {
        throw new ProjectError('INVALID', '只能移除全局库自有资源（外部挂载请移除挂载目录）');
      }
      return update(data => {
        const idx = data.items.findIndex(it => it.id === itemId);
        if (idx === -1) throw new ProjectError('NOT_FOUND', '找不到该全局资源：' + itemId);
        const [removed] = data.items.splice(idx, 1);
        const stillReferenced = data.items.some(it => it.storedName === removed.storedName);
        if (!stillReferenced) {
          fs.rmSync(fileFor(removed), { force: true });
        }
        return { removed: true, id: itemId };
      });
    },

    addMount({ dirPath, label = '', defaultCategory = 'reference' }) {
      if (typeof dirPath !== 'string' || !path.isAbsolute(dirPath.trim())) {
        throw new ProjectError('INVALID', '挂载目录必须是绝对路径');
      }
      if (!Object.hasOwn(LIBRARY_CATEGORIES, defaultCategory)) {
        throw new ProjectError('INVALID', '不支持的默认分类：' + defaultCategory);
      }
      let real;
      try {
        real = fs.realpathSync(dirPath.trim());
      } catch {
        throw new ProjectError('NOT_FOUND', '找不到目录：' + dirPath);
      }
      if (!fs.statSync(real).isDirectory()) {
        throw new ProjectError('INVALID', '挂载路径不是文件夹：' + dirPath);
      }
      if (isSensitiveDir(real, homeDir)) {
        throw new ProjectError('FORBIDDEN', '不允许挂载系统目录或凭据目录：' + real);
      }
      return update(data => {
        const existing = data.mounts.find(m => m.path === real);
        if (existing) return existing;
        const mount = {
          id: 'mnt_' + randomUUID().replace(/-/g, '').slice(0, 10),
          path: real,
          label: (String(label || '').trim() || path.basename(real) || '外部目录').slice(0, 60),
          defaultCategory,
          created: new Date().toISOString()
        };
        data.mounts.push(mount);
        return mount;
      });
    },

    removeMount(mountId) {
      return update(data => {
        const idx = data.mounts.findIndex(m => m.id === mountId);
        if (idx === -1) throw new ProjectError('NOT_FOUND', '找不到该挂载目录：' + mountId);
        data.mounts.splice(idx, 1);
        return { removed: true, id: mountId };
      });
    },

    resolveItem(itemId) {
      const data = load();
      if (typeof itemId === 'string' && itemId.startsWith('mount:')) {
        const [, mountId, b64] = itemId.split(':');
        const mount = data.mounts.find(m => m.id === mountId);
        if (!mount || !b64) throw new ProjectError('NOT_FOUND', '找不到外部挂载文件');
        const rel = Buffer.from(b64, 'base64url').toString('utf8');
        const rootReal = fs.realpathSync(mount.path);
        const abs = path.resolve(rootReal, rel);
        if (!abs.startsWith(rootReal + path.sep) || !fs.existsSync(abs)) {
          throw new ProjectError('NOT_FOUND', '挂载文件已移动或不存在');
        }
        const ext = path.extname(abs).toLowerCase();
        const meta = MEDIA_EXTS.get(ext);
        if (!meta) throw new ProjectError('INVALID', '不支持的媒体扩展名');
        const stat = fs.statSync(abs);
        return {
          id: itemId,
          name: path.basename(abs),
          path: abs,
          kind: meta.kind,
          ext: ext.slice(1),
          mime: meta.mime,
          size: stat.size,
          category: mount.defaultCategory || 'reference',
          source: 'mount'
        };
      }
      const builtin = builtinAudio(itemId);
      if (builtin) {
        const file = builtinAudioFile(itemId, builtinDir);
        return { ...builtin, path: file, size: fs.statSync(file).size };
      }
      const item = data.items.find(it => it.id === itemId);
      if (!item) throw new ProjectError('NOT_FOUND', '找不到该全局资源：' + itemId);
      const file = fileFor(item);
      if (!fs.existsSync(file)) throw new ProjectError('NOT_FOUND', '全局资源文件已丢失：' + item.name);
      return { ...item, path: file, source: 'library' };
    }
  };
}
