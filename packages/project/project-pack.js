// Portable, sanitized Example / Project Pack (.obproj.zip, format: openbacklot-project-pack/v1).
// Exports a drama project or template with all credentials, grants, routing, and local filesystem paths stripped,
// and safely imports a .obproj.zip into ~/.openbacklot/templates/<id> ready for preview and one-click Remix.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { buildZip, readZip } from '../media/zip.js';
import { APP_VERSION } from './version.js';
import { ProjectError, contentTarget, parseSlot } from './index.js';

export const PROJECT_PACK_FORMAT = 'openbacklot-project-pack/v1';

const SAFE_ID = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const ALLOWED_MEDIA_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.webm', '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.srt']);
const BLOCKED_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.sh', '.bash', '.zsh', '.py', '.rb', '.php', '.exe', '.dll', '.so', '.dylib', '.bat', '.cmd', '.ps1', '.sqlite', '.db', '.key', '.pem', '.p12']);
const SENSITIVE_KEY_RE = /(?:token|secret|api[-_]?key|password|passwd|auth|cookie|credential|grant|permission|endpoint|host|provider|jobid|receipt|actor|email|filepath|sourcepath|abspath|localpath|fromlibrary|webhook|session)/i;
const ABS_PATH_RE = /^(?:\/(?:Users|home|var|tmp|private|etc|Volumes|opt|root|mnt|srv)\/|[A-Za-z]:\\|\\\\)/;

function slugifyId(title, fallback = 'example') {
  const ascii = String(title || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (ascii && SAFE_ID.test(ascii)) return ascii;
  return `${fallback}-${createHash('sha1').update(String(title || Date.now())).digest('hex').slice(0, 8)}`;
}

function cleanRelPath(raw) {
  const norm = String(raw || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!norm || norm.endsWith('/')) return null;
  const parts = norm.split('/').filter(Boolean);
  if (!parts.length || parts.some(p => p === '.' || p === '..')) return null;
  return parts.join('/');
}

function cleanTags(tags, max = 12) {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags.map(t => String(t ?? '').trim()).filter(Boolean).map(t => t.slice(0, 40)))].slice(0, max);
}

/**
 * Keep only safe creative/production policies; strip grants, routing, localOnly, hosts, and paths.
 */
export function sanitizePolicies(policies) {
  if (!policies || typeof policies !== 'object' || Array.isArray(policies)) return {};
  const out = {};
  if (policies.kickoff && typeof policies.kickoff === 'object') {
    const k = {};
    if (typeof policies.kickoff.preset === 'string') k.preset = policies.kickoff.preset.slice(0, 60);
    if (typeof policies.kickoff.tier === 'string') k.tier = policies.kickoff.tier.slice(0, 60);
    if (Object.keys(k).length) out.kickoff = k;
  }
  if (typeof policies.deliveryProfile === 'string' && policies.deliveryProfile.trim()) {
    out.deliveryProfile = policies.deliveryProfile.trim().slice(0, 80);
  }
  if (policies.planDefaults && typeof policies.planDefaults === 'object') {
    const pd = {};
    for (const key of ['aspectRatio', 'deliveryProfile', 'colorGrade', 'roomTone', 'sceneTransition', 'pacing', 'durationTarget', 'motionComic']) {
      if (policies.planDefaults[key] !== undefined) pd[key] = policies.planDefaults[key];
    }
    if (Object.keys(pd).length) out.planDefaults = pd;
  }
  return out;
}

/**
 * Recursively strip credentials, host metadata, and local absolute filesystem paths from metadata objects.
 */
export function sanitizeMetadata(value, depth = 0) {
  if (depth > 8 || value == null) return null;
  if (typeof value === 'boolean' || typeof value === 'number') return Number.isFinite(value) || typeof value === 'boolean' ? value : null;
  if (typeof value === 'string') {
    if (ABS_PATH_RE.test(value.trim())) return null;
    if (/^(?:sk-|ghp_|gho_|Bearer\s+)/i.test(value.trim())) return null;
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 100).map(v => sanitizeMetadata(v, depth + 1)).filter(v => v !== null);
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(k)) continue;
      const clean = sanitizeMetadata(v, depth + 1);
      if (clean !== null) out[k] = clean;
    }
    return Object.keys(out).length ? out : null;
  }
  return null;
}

function readZipAsMap(zipBuf) {
  let entries;
  try {
    entries = readZip(zipBuf, { maxEntries: 400, maxTotalBytes: 250 * 1024 * 1024, maxEntryBytes: 100 * 1024 * 1024 });
  } catch (err) {
    throw new ProjectError('INVALID', `工程包压缩文件无效：${err.message}`);
  }
  if (!entries.length) throw new ProjectError('INVALID', '工程包压缩文件为空');
  let prefix = '';
  if (!entries.some(e => e.path === 'manifest.json')) {
    const topManifests = entries.filter(e => /^[^/]+\/manifest\.json$/.test(e.path));
    if (topManifests.length === 1) prefix = topManifests[0].path.slice(0, -'manifest.json'.length);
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

/**
 * Export an existing OpenBacklot drama project as a sanitized portable .obproj.zip buffer.
 */
export function exportProjectPack({
  project,
  templateId = null,
  title = null,
  genre = null,
  durationText = null,
  logline = null,
  tags = null,
  includeMedia = true
}) {
  if (!project) throw new ProjectError('INVALID', '缺少待导出作品');
  if (project.manifest?.mode === 'edit') {
    throw new ProjectError('CONFLICT', '纯剪辑项目请使用时间线导出或资源包功能；工程包目前面向短剧/分镜作品');
  }

  const id = templateId ? String(templateId).trim() : slugifyId(title || project.manifest.title, 'example');
  if (!SAFE_ID.test(id)) throw new ProjectError('INVALID', '工程包 ID 须为小写字母、数字、- 或 _（2–64 字）');

  const readJsonTarget = (kind, episode = null) => {
    const target = contentTarget(kind, episode);
    const v = project.view(target);
    const revId = v.accepted ?? v.revisions?.at(-1)?.id ?? null;
    if (!revId) return null;
    const raw = project.read(revId).bytes.toString('utf8');
    return kind === 'episode' ? raw : JSON.parse(raw);
  };

  const outline = readJsonTarget('outline');
  const assets = readJsonTarget('assets');
  if (!outline || !assets) {
    throw new ProjectError('CONFLICT', '请至少先完成该作品的「大纲」和「设定库」后再导出工程包');
  }

  const origs = project.originals().map(o => ({
    name: path.basename(o.target),
    text: o.bytes.toString('utf8')
  }));

  const epNums = project.contentEpisodes().length ? project.contentEpisodes() : [1];
  const episodes = {};
  const shotSeqById = new Map();
  for (const epNo of epNums) {
    const epScript = readJsonTarget('episode', epNo);
    const blocking = readJsonTarget('blocking', epNo);
    const storyboard = readJsonTarget('storyboard', epNo);
    if (epScript || blocking || storyboard) {
      const epMeta = outline.episodes?.find(e => e.no === epNo);
      episodes[epNo] = {
        episode: epScript ? { title: epMeta?.title || `第 ${epNo} 集`, summary: epMeta?.summary || '', script: epScript } : null,
        blocking: blocking || null,
        storyboard: storyboard ? {
          shots: (storyboard.shots ?? []).map((s, idx) => {
            const seq = s.seq ?? idx + 1;
            if (s.id) shotSeqById.set(`${epNo}:${s.id}`, seq);
            const clean = { ...s, seq };
            delete clean.id;
            return clean;
          })
        } : null
      };
    }
  }

  const ep1 = episodes[1] ?? Object.values(episodes)[0] ?? null;
  if (!ep1?.episode || !ep1?.storyboard) {
    throw new ProjectError('CONFLICT', '请至少先完成第 1 集的「剧本」和「分镜」后再导出工程包');
  }

  const mediaFiles = {};
  const zipEntries = [];
  let mediaTotalBytes = 0;
  const MAX_PACK_MEDIA_BYTES = 200 * 1024 * 1024;

  if (includeMedia) {
    const slots = project.media.listSlots('');
    let idx = 0;
    for (const s of slots) {
      const parsed = parseSlot(s.slot);
      if (!parsed) continue;
      const chosen = s.versions.find(v => v.id === s.accepted) ?? s.versions.at(-1);
      if (!chosen) continue;
      const src = path.join(project.root, chosen.file);
      if (!fs.existsSync(src)) continue;

      const seq = parsed.scope === 'shot' ? (shotSeqById.get(`${parsed.episode}:${parsed.shotId}`) ?? chosen.inputs?.seq ?? null) : null;
      if (parsed.scope === 'shot' && !seq) continue;

      const ext = (path.extname(chosen.file) || (chosen.ext ? '.' + chosen.ext : '')).toLowerCase();
      if (!ALLOWED_MEDIA_EXTS.has(ext)) continue;
      const bytes = fs.readFileSync(src);
      mediaTotalBytes += bytes.length;
      if (mediaTotalBytes > MAX_PACK_MEDIA_BYTES) {
        throw new ProjectError('CONFLICT', '媒体文件总体积超过 200 MB，请改用 includeMedia=false 导出纯剧本与分镜工程包');
      }

      const key = `m${++idx}`;
      const relPath = `media/${key}${ext}`;
      zipEntries.push({ name: relPath, data: bytes });

      let sidecarPath = null;
      const scCandidates = [
        ...(chosen.sidecar ? [path.join(project.root, chosen.sidecar)] : []),
        ...(parsed.scope === 'episode' && ext === '.mp4' ? [src.replace(/\.mp4$/i, '.srt')] : [])
      ];
      const scSrc = scCandidates.find(c => fs.existsSync(c));
      if (scSrc) {
        sidecarPath = `media/${key}.srt`;
        zipEntries.push({ name: sidecarPath, data: fs.readFileSync(scSrc) });
      }

      mediaFiles[key] = {
        slot: s.slot,
        scope: parsed.scope,
        use: parsed.use,
        ...(parsed.scope === 'asset' ? { assetName: parsed.name } : {}),
        ...(parsed.scope === 'shot' ? { episode: parsed.episode, seq } : {}),
        ...(parsed.scope === 'episode' ? { episode: parsed.episode } : {}),
        kind: chosen.kind,
        ext: ext.replace(/^\./, '') || chosen.ext,
        mime: chosen.mime,
        accepted: Boolean(s.accepted && chosen.id === s.accepted),
        inputs: sanitizeMetadata(chosen.inputs),
        relPath,
        sidecarPath
      };
    }
  }

  const totalSec = (ep1.storyboard.shots ?? []).reduce((n, s) => n + (Number(s.duration) || 0), 0);
  const safePolicies = sanitizePolicies(project.policies());
  const shotOptions = sanitizeMetadata(project.shotOptions()) || {};
  const preferences = project.preferences.list().filter(p => p.enabled).map(({ stage, rule, condition }) => ({ stage, rule, condition }));

  const templateRecord = {
    id,
    title: (title || project.manifest.title).trim(),
    genre: (genre || '短剧工程包').trim(),
    durationText: durationText || `${totalSec ? `约 ${Math.round(totalSec)} 秒 · ` : ''}${ep1.storyboard.shots.length} 镜${Object.keys(mediaFiles).length ? ' · 含素材' : ''}`,
    logline: (logline || outline.logline || '').trim(),
    tags: Array.isArray(tags) && tags.length ? cleanTags(tags) : cleanTags([Object.keys(mediaFiles).length ? '完整工程包' : '剧本分镜包', `${ep1.storyboard.shots.length} 镜`]),
    preset: safePolicies.kickoff?.preset || 'managed_fast',
    policies: safePolicies,
    shotOptions,
    preferences,
    originalName: origs[0]?.name ?? `${project.manifest.title}-原稿.txt`,
    originalText: origs[0]?.text ?? ep1.episode.script,
    originals: origs,
    outline,
    assets,
    episode: ep1.episode,
    blocking: ep1.blocking,
    storyboard: ep1.storyboard,
    episodes,
    mediaFiles,
    savedAt: new Date().toISOString()
  };

  const manifest = {
    format: PROJECT_PACK_FORMAT,
    id,
    title: templateRecord.title,
    genre: templateRecord.genre,
    durationText: templateRecord.durationText,
    logline: templateRecord.logline,
    tags: templateRecord.tags,
    includeMedia: Boolean(includeMedia),
    mediaCount: Object.keys(mediaFiles).length,
    episodeCount: Object.keys(episodes).length,
    shotCount: ep1.storyboard.shots.length,
    sanitized: true,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString()
  };

  const allEntries = [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8') },
    { name: 'template.json', data: Buffer.from(JSON.stringify(templateRecord, null, 2) + '\n', 'utf8') },
    ...zipEntries
  ];

  return {
    filename: `${id}.obproj.zip`,
    manifest,
    template: templateRecord,
    bytes: buildZip(allEntries)
  };
}

/**
 * Export an existing built-in or local custom template as a sanitized .obproj.zip buffer.
 */
export function exportTemplatePack({ tmpl, includeMedia = true }) {
  if (!tmpl) throw new ProjectError('NOT_FOUND', '找不到可导出的样板工程');
  const id = SAFE_ID.test(String(tmpl.id || '')) ? tmpl.id : slugifyId(tmpl.title, 'example');

  const zipEntries = [];
  const mediaFiles = {};
  if (includeMedia && tmpl.dir && tmpl.mediaFiles) {
    const rootReal = fs.realpathSync(tmpl.dir);
    for (const [key, item] of Object.entries(tmpl.mediaFiles)) {
      const cleanRel = cleanRelPath(item.relPath);
      if (!cleanRel || !cleanRel.startsWith('media/')) continue;
      const abs = path.resolve(rootReal, cleanRel);
      if (!abs.startsWith(rootReal + path.sep) || !fs.existsSync(abs)) continue;
      const ext = path.extname(cleanRel).toLowerCase();
      if (!ALLOWED_MEDIA_EXTS.has(ext)) continue;
      zipEntries.push({ name: cleanRel, data: fs.readFileSync(abs) });

      let sidecarPath = null;
      if (item.sidecarPath) {
        const cleanSc = cleanRelPath(item.sidecarPath);
        if (cleanSc && cleanSc.startsWith('media/')) {
          const absSc = path.resolve(rootReal, cleanSc);
          if (absSc.startsWith(rootReal + path.sep) && fs.existsSync(absSc)) {
            sidecarPath = cleanSc;
            zipEntries.push({ name: cleanSc, data: fs.readFileSync(absSc) });
          }
        }
      }
      mediaFiles[key] = {
        ...item,
        inputs: sanitizeMetadata(item.inputs),
        relPath: cleanRel,
        sidecarPath
      };
    }
  }

  const epMap = tmpl.episodes ?? { 1: { episode: tmpl.episode, blocking: tmpl.blocking, storyboard: tmpl.storyboard } };
  const ep1 = epMap[1] ?? epMap['1'] ?? Object.values(epMap)[0];
  const shots = ep1?.storyboard?.shots ?? tmpl.storyboard?.shots ?? [];

  const templateRecord = {
    id,
    title: String(tmpl.title || id).trim(),
    genre: String(tmpl.genre || '短剧样板').trim(),
    durationText: String(tmpl.durationText || `${shots.length} 镜样板`),
    logline: String(tmpl.logline || tmpl.outline?.logline || '').trim(),
    tags: cleanTags(tmpl.tags),
    preset: tmpl.preset || 'managed_fast',
    policies: sanitizePolicies(tmpl.policies),
    shotOptions: sanitizeMetadata(tmpl.shotOptions) || {},
    preferences: Array.isArray(tmpl.preferences) ? tmpl.preferences.map(({ stage, rule, condition }) => ({ stage, rule, condition: condition || '' })) : [],
    originalName: tmpl.originalName || `${tmpl.title || id}-原稿.txt`,
    originalText: tmpl.originalText || ep1?.episode?.script || '',
    originals: tmpl.originals?.length ? tmpl.originals : [{ name: tmpl.originalName || `${tmpl.title || id}-原稿.txt`, text: tmpl.originalText || ep1?.episode?.script || '' }],
    outline: tmpl.outline,
    assets: tmpl.assets,
    episode: ep1?.episode ?? tmpl.episode,
    blocking: ep1?.blocking ?? tmpl.blocking ?? null,
    storyboard: ep1?.storyboard ?? tmpl.storyboard,
    episodes: epMap,
    mediaFiles,
    savedAt: new Date().toISOString()
  };

  const manifest = {
    format: PROJECT_PACK_FORMAT,
    id,
    title: templateRecord.title,
    genre: templateRecord.genre,
    durationText: templateRecord.durationText,
    logline: templateRecord.logline,
    tags: templateRecord.tags,
    includeMedia: Boolean(includeMedia && Object.keys(mediaFiles).length > 0),
    mediaCount: Object.keys(mediaFiles).length,
    episodeCount: Object.keys(epMap).length,
    shotCount: shots.length,
    sanitized: true,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString()
  };

  const allEntries = [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8') },
    { name: 'template.json', data: Buffer.from(JSON.stringify(templateRecord, null, 2) + '\n', 'utf8') },
    ...zipEntries
  ];

  return {
    filename: `${id}.obproj.zip`,
    manifest,
    template: templateRecord,
    bytes: buildZip(allEntries)
  };
}

/**
 * Validate and install a portable .obproj.zip into ~/.openbacklot/templates/<id> so it can be previewed & Remixed.
 */
export function importProjectPack({ zipBytes = null, filePath = null, homeDir, templateId = null, title = null }) {
  if (!homeDir) throw new ProjectError('INVALID', '缺少工作区目录');
  let buf = zipBytes;
  if (!buf && typeof filePath === 'string' && filePath.trim()) {
    const abs = filePath.trim();
    if (!path.isAbsolute(abs)) throw new ProjectError('INVALID', '工程包路径须为绝对路径');
    if (!fs.existsSync(abs)) throw new ProjectError('NOT_FOUND', `找不到工程包：${abs}`);
    buf = fs.readFileSync(abs);
  }
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new ProjectError('INVALID', '请提供工程包文件（.obproj.zip）');
  }

  const fileMap = readZipAsMap(buf);
  for (const rel of fileMap.keys()) {
    const ext = path.extname(rel).toLowerCase();
    if (BLOCKED_EXTS.has(ext)) {
      throw new ProjectError('INVALID', `工程包不允许包含脚本、数据库或可执行文件：${rel}`);
    }
  }

  const manifestRaw = fileMap.get('manifest.json');
  const templateRaw = fileMap.get('template.json');
  if (!manifestRaw || !templateRaw) {
    throw new ProjectError('INVALID', '工程包缺少 manifest.json 或 template.json');
  }
  let manifest, tmpl;
  try {
    manifest = JSON.parse(manifestRaw.toString('utf8'));
    tmpl = JSON.parse(templateRaw.toString('utf8'));
  } catch {
    throw new ProjectError('INVALID', '工程包内的 JSON 清单解析失败');
  }
  if (!manifest || manifest.format !== PROJECT_PACK_FORMAT) {
    throw new ProjectError('INVALID', `不支持的工程包格式（需要 format="${PROJECT_PACK_FORMAT}"）`);
  }
  if (!tmpl || typeof tmpl !== 'object' || !tmpl.outline || !Array.isArray(tmpl.assets)) {
    throw new ProjectError('INVALID', '工程包缺少有效的大纲（outline）或设定库（assets）');
  }
  const epMap = tmpl.episodes && typeof tmpl.episodes === 'object'
    ? tmpl.episodes
    : { 1: { episode: tmpl.episode, blocking: tmpl.blocking ?? null, storyboard: tmpl.storyboard } };
  const ep1 = epMap[1] ?? epMap['1'] ?? Object.values(epMap)[0];
  if (!ep1?.episode?.script || !Array.isArray(ep1?.storyboard?.shots)) {
    throw new ProjectError('INVALID', '工程包缺少有效的剧本或分镜数据');
  }

  const id = templateId ? String(templateId).trim() : (SAFE_ID.test(String(tmpl.id || '')) ? tmpl.id : slugifyId(title || tmpl.title, 'example'));
  if (!SAFE_ID.test(id)) throw new ProjectError('INVALID', '样板 ID 须为小写字母、数字、- 或 _（2–64 字）');

  // Defense-in-depth: validate every referenced media file & re-sanitize metadata on import
  const cleanMediaFiles = {};
  const stagedFiles = [];
  if (tmpl.mediaFiles && typeof tmpl.mediaFiles === 'object') {
    for (const [key, item] of Object.entries(tmpl.mediaFiles)) {
      if (!/^[a-zA-Z0-9_-]{1,32}$/.test(key) || !item || typeof item !== 'object') continue;
      const rel = cleanRelPath(item.relPath);
      if (!rel || !rel.startsWith('media/')) throw new ProjectError('INVALID', `工程包媒体路径非法：${item.relPath}`);
      const ext = path.extname(rel).toLowerCase();
      if (!ALLOWED_MEDIA_EXTS.has(ext) || ext === '.srt') throw new ProjectError('INVALID', `不支持的工程包媒体扩展名：${rel}`);
      const mediaBuf = fileMap.get(rel);
      if (!mediaBuf || mediaBuf.length === 0) throw new ProjectError('INVALID', `工程包缺少声明的媒体文件：${rel}`);
      stagedFiles.push({ rel, data: mediaBuf });

      let sidecarPath = null;
      if (item.sidecarPath) {
        const scRel = cleanRelPath(item.sidecarPath);
        if (!scRel || !scRel.startsWith('media/') || path.extname(scRel).toLowerCase() !== '.srt') {
          throw new ProjectError('INVALID', `工程包字幕路径非法：${item.sidecarPath}`);
        }
        const scBuf = fileMap.get(scRel);
        if (scBuf && scBuf.length > 0) {
          sidecarPath = scRel;
          stagedFiles.push({ rel: scRel, data: scBuf });
        }
      }

      cleanMediaFiles[key] = {
        slot: String(item.slot || ''),
        scope: item.scope,
        use: item.use,
        ...(item.assetName ? { assetName: String(item.assetName) } : {}),
        ...(Number.isSafeInteger(item.episode) ? { episode: item.episode } : {}),
        ...(Number.isSafeInteger(item.seq) ? { seq: item.seq } : {}),
        kind: item.kind,
        ext: ext.slice(1),
        mime: String(item.mime || 'application/octet-stream'),
        accepted: Boolean(item.accepted),
        inputs: sanitizeMetadata(item.inputs),
        relPath: rel,
        sidecarPath
      };
    }
  }

  const sanitizedRecord = {
    id,
    title: String(title || tmpl.title || id).trim().slice(0, 120),
    genre: String(tmpl.genre || '导入工程包').trim().slice(0, 60),
    durationText: String(tmpl.durationText || `${ep1.storyboard.shots.length} 镜`).slice(0, 80),
    logline: String(tmpl.logline || tmpl.outline?.logline || '').trim().slice(0, 500),
    tags: cleanTags(tmpl.tags),
    preset: typeof tmpl.preset === 'string' ? tmpl.preset.slice(0, 60) : 'managed_fast',
    policies: sanitizePolicies(tmpl.policies),
    shotOptions: sanitizeMetadata(tmpl.shotOptions) || {},
    preferences: Array.isArray(tmpl.preferences)
      ? tmpl.preferences.filter(p => p && typeof p.rule === 'string').slice(0, 40).map(p => ({
        stage: String(p.stage || 'all').slice(0, 40),
        rule: String(p.rule).slice(0, 400),
        condition: String(p.condition || '').slice(0, 200)
      }))
      : [],
    originalName: String(tmpl.originalName || `${id}-原稿.txt`).slice(0, 120),
    originalText: String(tmpl.originalText || ep1.episode.script),
    originals: Array.isArray(tmpl.originals) && tmpl.originals.length
      ? tmpl.originals.slice(0, 20).map(o => ({ name: path.basename(String(o?.name || '原稿.txt')), text: String(o?.text || '') }))
      : [{ name: path.basename(String(tmpl.originalName || `${id}-原稿.txt`)), text: String(tmpl.originalText || ep1.episode.script) }],
    outline: tmpl.outline,
    assets: tmpl.assets,
    episode: ep1.episode,
    blocking: ep1.blocking ?? null,
    storyboard: ep1.storyboard,
    episodes: epMap,
    mediaFiles: cleanMediaFiles,
    importedAt: new Date().toISOString(),
    packFormat: PROJECT_PACK_FORMAT
  };

  // Stage to a temporary directory before replacing the target template directory
  const root = path.join(homeDir, 'templates');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const stageDir = path.join(root, `.stage-${id}-${randomUUID().slice(0, 8)}`);
  const targetDir = path.join(root, id);
  try {
    fs.mkdirSync(path.join(stageDir, 'media'), { recursive: true });
    for (const f of stagedFiles) {
      const dest = path.resolve(stageDir, f.rel);
      if (!dest.startsWith(path.resolve(stageDir, 'media') + path.sep)) {
        throw new ProjectError('INVALID', `工程包文件路径越界：${f.rel}`);
      }
      fs.writeFileSync(dest, f.data);
    }
    fs.writeFileSync(path.join(stageDir, 'template.json'), JSON.stringify(sanitizedRecord, null, 2) + '\n', 'utf8');
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.renameSync(stageDir, targetDir);
  } catch (err) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }

  return {
    id,
    dir: targetDir,
    record: { ...sanitizedRecord, custom: true, dir: targetDir },
    manifest,
    importedMediaCount: Object.keys(cleanMediaFiles).length
  };
}
