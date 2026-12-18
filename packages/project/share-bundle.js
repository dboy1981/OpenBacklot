// Sanitized portable .ob.zip share bundle exporter & importer (zero external dependencies).
import fs from 'node:fs';
import path from 'node:path';
import { buildZip, readZip } from '../media/zip.js';
import { createProject, openProject, contentTarget, ProjectError } from './index.js';
import { APP_VERSION } from './version.js';

export const SHARE_BUNDLE_FORMAT = 'openbacklot.share-bundle';
export const SHARE_BUNDLE_SCHEMA = 1;

const ALLOWED_MEDIA_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.webm', '.wav', '.mp3', '.m4a', '.srt']);
const FORBIDDEN_PATH_RE = /(^|\/)(\.\.|__MACOSX|\.git|\.env|credentials|hosts\.json|workspace\.sqlite|sessions?\/)/i;
const SENSITIVE_KEY_RE = /(token|secret|apikey|api_key|password|authorization|cookie)/i;

function sanitizeValue(val) {
  if (val == null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(sanitizeValue);
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (SENSITIVE_KEY_RE.test(k)) continue;
    out[k] = sanitizeValue(v);
  }
  return out;
}

function safeSlug(title) {
  const s = String(title || 'openbacklot-project')
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return s || 'openbacklot-project';
}

function listProjectEpisodes(project) {
  const eps = new Set();
  try {
    const status = project.status?.();
    for (const ep of status?.episodes ?? []) {
      const n = Number(ep?.episode ?? ep);
      if (Number.isSafeInteger(n) && n >= 1) eps.add(n);
    }
  } catch {}
  if (!eps.size) eps.add(1);
  return [...eps].sort((a, b) => a - b);
}

/**
 * Export an OpenBacklot project into a sanitized `.ob.zip` share bundle.
 * Strictly strips tokens, absolute local paths, private agent conversations, rejected takes, and reference caches.
 */
export function exportShareBundle(project, { includeMedia = true, maxMediaBytes = 120 * 1024 * 1024 } = {}) {
  const manifest = project.manifest ?? {};
  const episodes = listProjectEpisodes(project);
  const entries = [];
  const exportedContent = [];
  const exportedMedia = [];
  let mediaBytes = 0;

  const tryReadAccepted = (kind, episode = null) => {
    try {
      const target = contentTarget(kind, episode);
      const view = project.view(target);
      if (!view?.accepted) return null;
      const rev = project.read(view.accepted);
      return rev?.bytes ? Buffer.from(rev.bytes) : null;
    } catch {
      return null;
    }
  };

  // Global accepted content
  for (const kind of ['director', 'outline', 'assets']) {
    const buf = tryReadAccepted(kind);
    if (!buf) continue;
    const rel = `content/${kind}.json`;
    entries.push({ name: rel, data: buf });
    exportedContent.push({ kind, episode: null, path: rel });
  }

  // Episodic accepted content
  for (const ep of episodes) {
    const epDir = `E${String(ep).padStart(3, '0')}`;
    for (const kind of ['episode', 'story_state', 'blocking', 'storyboard']) {
      const buf = tryReadAccepted(kind, ep);
      if (!buf) continue;
      const ext = kind === 'episode' ? 'txt' : 'json';
      const rel = `content/${epDir}/${kind}.${ext}`;
      entries.push({ name: rel, data: buf });
      exportedContent.push({ kind, episode: ep, path: rel });
    }
  }

  // Project-level enabled creative preferences (sanitized)
  try {
    const prefs = (project.preferences?.list?.() ?? [])
      .filter(p => p.enabled !== false)
      .map(({ stage, rule, condition }) => ({ stage, rule, condition: condition ?? '' }));
    if (prefs.length) {
      entries.push({ name: 'preferences.json', data: JSON.stringify(prefs, null, 2) });
    }
  } catch {}

  // 3D stages under .openbacklot/stages/*.json
  const stageDir = path.join(project.root, '.openbacklot', 'stages');
  if (fs.existsSync(stageDir)) {
    for (const file of fs.readdirSync(stageDir).sort()) {
      if (!/^E\d{3}_S\d{3}\.json$/.test(file)) continue;
      const full = path.join(stageDir, file);
      if (!fs.lstatSync(full).isFile()) continue;
      entries.push({ name: `stages/${file}`, data: fs.readFileSync(full) });
    }
  }

  // Accepted media only (skip rejected/candidate/reference cache)
  if (includeMedia && project.media?.listSlots) {
    try {
      const slots = project.media.listSlots('');
      for (const slot of slots) {
        if (!slot?.accepted) continue;
        const item = project.media.getMedia?.(slot.accepted);
        const filePath = item ? project.media.mediaPath?.(item) : null;
        if (!filePath || !fs.existsSync(filePath)) continue;
        const st = fs.lstatSync(filePath);
        if (!st.isFile() || st.size <= 0) continue;
        const ext = path.extname(filePath).toLowerCase();
        if (!ALLOWED_MEDIA_EXTS.has(ext)) continue;
        if (mediaBytes + st.size > maxMediaBytes) continue;
        const safeSlot = String(slot.slot).replace(/[^a-zA-Z0-9._-]+/g, '_');
        const rel = `media/${safeSlot}${ext}`;
        entries.push({ name: rel, data: fs.readFileSync(filePath), store: true });
        exportedMedia.push({
          slot: slot.slot,
          kind: item.kind ?? 'image',
          ext: ext.replace(/^\./, ''),
          path: rel,
          bytes: st.size,
          mime: item.mime ?? null
        });
        mediaBytes += st.size;
      }
    } catch {}
  }

  const meta = sanitizeValue({
    schemaVersion: SHARE_BUNDLE_SCHEMA,
    format: SHARE_BUNDLE_FORMAT,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    title: manifest.title || '未命名作品',
    mode: manifest.mode || 'drama',
    specialty: manifest.specialty || null,
    episodes,
    content: exportedContent,
    media: exportedMedia,
    sanitized: {
      tokensExcluded: true,
      localPathsExcluded: true,
      conversationsExcluded: true,
      rejectedTakesExcluded: true,
      referenceCacheExcluded: true
    }
  });

  entries.unshift({ name: 'bundle.json', data: JSON.stringify(meta, null, 2) });
  const buffer = buildZip(entries);
  return {
    buffer,
    filename: `${safeSlug(meta.title)}.ob.zip`,
    summary: {
      title: meta.title,
      bytes: buffer.length,
      contentCount: exportedContent.length,
      mediaCount: exportedMedia.length,
      episodes
    }
  };
}

/**
 * Import a sanitized `.ob.zip` share bundle into a brand-new project directory.
 * Enforces Zip Slip / Zip Bomb protection and assigns a fresh projectId.
 */
export function importShareBundle(zipBuffer, targetDirectory, { titleOverride = null, actor = 'user:bundle-import' } = {}) {
  const rawBuf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer);
  // Reject archives that contain explicit traversal tokens in ZIP entry headers before extraction.
  if (rawBuf.includes(Buffer.from('../')) || rawBuf.includes(Buffer.from('..\\'))) {
    throw new ProjectError('INVALID', '分享包包含不安全路径（检测到路径穿越）');
  }
  const files = readZip(rawBuf, { maxEntries: 300, maxTotalBytes: 250 * 1024 * 1024 });
  const byPath = new Map();
  for (const f of files) {
    const p = String(f.path ?? f.name ?? '').replace(/\\/g, '/');
    if (!p || p.startsWith('/') || FORBIDDEN_PATH_RE.test(p)) {
      throw new ProjectError('INVALID', `分享包包含不安全路径：${p}`);
    }
    byPath.set(p, f.data);
  }
  const metaBuf = byPath.get('bundle.json');
  if (!metaBuf) throw new ProjectError('INVALID', '分享包缺少 bundle.json 清单');

  let meta;
  try { meta = JSON.parse(metaBuf.toString('utf8')); }
  catch { throw new ProjectError('INVALID', 'bundle.json 不是合法 JSON'); }
  if (meta?.format !== SHARE_BUNDLE_FORMAT) {
    throw new ProjectError('INVALID', '不是有效的 OpenBacklot .ob.zip 分享包');
  }
  if (meta.schemaVersion !== SHARE_BUNDLE_SCHEMA) {
    throw new ProjectError('INVALID', `不支持的分享包版本：${meta.schemaVersion}`);
  }

  const title = (typeof titleOverride === 'string' && titleOverride.trim()) ? titleOverride.trim() : (meta.title || '导入的作品');
  const resolvedTarget = path.resolve(targetDirectory);
  const created = createProject(resolvedTarget, title, meta.mode || 'drama', meta.specialty || undefined);
  const projectPath = created?.path ?? created?.root ?? resolvedTarget;
  const project = openProject(projectPath);
  const projectId = created?.projectId ?? project.manifest.projectId;
  let restoredContent = 0;
  let restoredPreferences = 0;
  let restoredStages = 0;
  let restoredMedia = 0;

  try {
    for (const item of meta.content ?? []) {
      const data = byPath.get(item.path);
      if (!data) continue;
      const target = contentTarget(item.kind, item.episode ?? null);
      const rev = project.submit(target, data, null, { actor, note: '从 .ob.zip 分享包导入' });
      project.approve(rev.id, { actor });
      restoredContent++;
    }

    const prefBuf = byPath.get('preferences.json');
    if (prefBuf && project.preferences?.save) {
      try {
        const list = JSON.parse(prefBuf.toString('utf8'));
        for (const pref of Array.isArray(list) ? list : []) {
          if (!pref?.rule) continue;
          project.preferences.save({
            stage: pref.stage || 'all',
            rule: String(pref.rule),
            condition: String(pref.condition || ''),
            enabled: true,
            source: 'share-bundle'
          });
          restoredPreferences++;
        }
      } catch {}
    }

    for (const [p, data] of byPath) {
      if (!/^stages\/E\d{3}_S\d{3}\.json$/.test(p)) continue;
      const stageDir = path.join(project.root, '.openbacklot', 'stages');
      fs.mkdirSync(stageDir, { recursive: true });
      fs.writeFileSync(path.join(stageDir, path.basename(p)), data);
      restoredStages++;
    }

    for (const m of meta.media ?? []) {
      const data = byPath.get(m.path);
      if (!data || !m.slot || !project.media?.addMedia) continue;
      const ext = path.extname(m.path).toLowerCase();
      if (!ALLOWED_MEDIA_EXTS.has(ext)) continue;
      try {
        const res = project.media.addMedia(m.slot, data, {
          kind: m.kind || 'image',
          ext: m.ext || ext.replace(/^\./, ''),
          mime: m.mime || undefined,
          source: 'upload',
          actor,
          origin: 'share-bundle'
        });
        if (res?.id && !res.duplicate && project.media.decide) {
          project.media.decide(res.id, 'accepted', { actor, note: '从 .ob.zip 分享包导入' });
        }
        restoredMedia++;
      } catch {}
    }
  } finally {
    project.close();
  }

  return {
    projectId,
    path: projectPath,
    title,
    mode: meta.mode || 'drama',
    specialty: meta.specialty || null,
    restoredContent,
    restoredPreferences,
    restoredStages,
    restoredMedia
  };
}
