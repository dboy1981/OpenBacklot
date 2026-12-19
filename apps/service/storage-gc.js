// 工程存储盘点与安全垃圾回收（Storage GC）：
// 严格区分 4 类空间：受保护资产（原片/定稿/当前候选/被引用素材）、残留临时目录（staging）、
// 可重建缓存（cache）与未被引用的废弃历史候选（retiredMedia）。
// 所有删除操作均做路径边界、符号链接与多源引用校验；不确定时一律视作受保护资产，宁可留存也不误删。
import fs from 'node:fs';
import path from 'node:path';
import { ProjectError } from '../../packages/project/index.js';
import { freeBytes as diskFree } from '../../packages/media/tools.js';

export const DEFAULT_STALE_STAGING_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_CACHE_QUOTA_BYTES = 2 * 1024 * 1024 * 1024;
export const DEFAULT_MIN_CACHE_AGE_MS = 10 * 60 * 1000;

const PROTECTED_TOP_DIRS = ['00-收件箱', '01-原稿'];
const PROTECTED_META_DIRS = ['.openbacklot/history', '.openbacklot/stages', '.openbacklot/masks', '.openbacklot/annotations'];
const RETIRED_ALLOWED_PREFIXES = ['02-设定库/', '03-分集/', '04-交付/'];

function safeWithin(root, rel) {
  const base = path.resolve(root);
  const full = path.resolve(base, rel);
  if (full !== base && !full.startsWith(base + path.sep)) return null;
  return full;
}

function normalizeRel(rel) {
  return String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function lstatSafe(filePath) {
  try { return fs.lstatSync(filePath); }
  catch { return null; }
}

function scanDirectory(dirPath, rootBase = dirPath) {
  const stat = lstatSafe(dirPath);
  if (!stat || stat.isSymbolicLink()) return { bytes: 0, files: 0, items: [] };
  if (stat.isFile()) {
    return {
      bytes: stat.size,
      files: 1,
      items: [{ path: dirPath, rel: normalizeRel(path.relative(rootBase, dirPath)), bytes: stat.size, mtimeMs: stat.mtimeMs }]
    };
  }
  if (!stat.isDirectory()) return { bytes: 0, files: 0, items: [] };
  let bytes = 0;
  let files = 0;
  const items = [];
  const stack = [dirPath];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); }
    catch { continue; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        const s = lstatSafe(full);
        if (!s || s.isSymbolicLink() || !s.isFile()) continue;
        bytes += s.size;
        files += 1;
        items.push({ path: full, rel: normalizeRel(path.relative(rootBase, full)), bytes: s.size, mtimeMs: s.mtimeMs });
      }
    }
  }
  return { bytes, files, items };
}

function collectExternalJsonText(projectRoot) {
  const blobs = [];
  const metaDir = path.join(projectRoot, '.openbacklot');
  const seen = new Set();
  const walk = (dir, depth = 0) => {
    if (depth > 4) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        // Cache and staging never hold authoritative user references.
        if (depth === 0 && ['cache', 'staging', 'history'].includes(entry.name)) continue;
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.json') && !seen.has(full)) {
        seen.add(full);
        const s = lstatSafe(full);
        if (!s || s.size > 20 * 1024 * 1024) continue;
        try { blobs.push(fs.readFileSync(full, 'utf8')); }
        catch {}
      }
    }
  };
  walk(metaDir, 0);
  return blobs;
}

function buildReferenceIndex(project) {
  const slots = typeof project?.media?.listSlots === 'function' ? project.media.listSlots('') : [];
  const protectedIds = new Set();
  const protectedPaths = new Set();
  const previzIds = new Set();
  const allVersions = [];
  const inputBlobs = [];

  for (const slot of slots) {
    const versions = Array.isArray(slot?.versions) ? slot.versions : [];
    if (slot?.accepted) protectedIds.add(slot.accepted);
    try {
      const pv = project.media.getPreviz?.(slot.slot);
      if (pv?.media) {
        previzIds.add(pv.media);
        protectedIds.add(pv.media);
      }
    } catch {}
    const latest = versions.at(-1) ?? null;
    for (const v of versions) {
      allVersions.push({ slot, version: v });
      const keep = v.id === slot.accepted
        || v.state === 'accepted'
        || v.state === 'candidate'
        || previzIds.has(v.id)
        || (!slot.accepted && latest && v.id === latest.id);
      if (keep) {
        protectedIds.add(v.id);
        if (v.file) protectedPaths.add(normalizeRel(v.file));
      }
      if (v.inputs) {
        try { inputBlobs.push({ ownerId: v.id, text: JSON.stringify(v.inputs) }); }
        catch {}
      }
    }
  }

  // Plans may reference sampleConfirmed, deliveryId, degradedShots, etc.
  const planBlobs = [];
  try {
    const plans = typeof project?.plans?.plans === 'function' ? project.plans.plans() : [];
    for (const p of plans) {
      if (p?.spec) planBlobs.push(JSON.stringify(p.spec));
    }
  } catch {}

  // External state files under .openbacklot (edit projects, stages, masks, annotations).
  const externalBlobs = collectExternalJsonText(project.root);

  const isReferencedElsewhere = (v) => {
    const rel = normalizeRel(v.file);
    if (protectedPaths.has(rel)) return true;
    for (const blob of inputBlobs) {
      if (blob.ownerId === v.id) continue;
      if (blob.text.includes(v.id) || (rel && blob.text.includes(rel))) return true;
    }
    for (const text of planBlobs) {
      if (text.includes(v.id) || (rel && text.includes(rel))) return true;
    }
    for (const text of externalBlobs) {
      if (text.includes(v.id) || (rel && text.includes(rel))) return true;
    }
    return false;
  };

  const retiredMedia = [];
  const retiredPaths = new Set();
  for (const { slot, version: v } of allVersions) {
    if (protectedIds.has(v.id)) continue;
    if (!['rejected', 'superseded'].includes(v.state)) continue;
    const rel = normalizeRel(v.file);
    if (!rel || !RETIRED_ALLOWED_PREFIXES.some(p => rel.startsWith(p))) continue;
    if (retiredPaths.has(rel)) continue;
    if (isReferencedElsewhere(v)) {
      protectedIds.add(v.id);
      protectedPaths.add(rel);
      continue;
    }
    const full = safeWithin(project.root, rel);
    if (!full) continue;
    const stat = lstatSafe(full);
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) continue;
    retiredPaths.add(rel);
    retiredMedia.push({
      mediaId: v.id,
      slot: slot.slot,
      file: rel,
      path: full,
      bytes: stat.size,
      state: v.state,
      number: v.number ?? null,
      created: v.created ?? null
    });
  }

  return { retiredMedia, retiredPaths, protectedPaths };
}

function inspectStaging(projectRoot, nowMs, staleStagingAgeMs) {
  const stagingRoot = path.join(projectRoot, '.openbacklot/staging');
  const out = { bytes: 0, files: 0, staleBytes: 0, staleFiles: 0, activeBytes: 0, activeFiles: 0, staleEntries: [] };
  let entries;
  try { entries = fs.readdirSync(stagingRoot, { withFileTypes: true }); }
  catch { return out; }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(stagingRoot, entry.name);
    const stat = lstatSafe(full);
    if (!stat || stat.isSymbolicLink()) continue;
    const scanned = scanDirectory(full, stagingRoot);
    const latestMtime = scanned.items.length
      ? Math.max(stat.mtimeMs, ...scanned.items.map(i => i.mtimeMs))
      : stat.mtimeMs;
    const ageMs = Math.max(0, nowMs - latestMtime);
    const isStale = ageMs >= staleStagingAgeMs;
    out.bytes += scanned.bytes;
    out.files += scanned.files;
    if (isStale) {
      out.staleBytes += scanned.bytes;
      out.staleFiles += scanned.files;
      out.staleEntries.push({ name: entry.name, path: full, bytes: scanned.bytes, files: scanned.files, ageMs: Math.round(ageMs) });
    } else {
      out.activeBytes += scanned.bytes;
      out.activeFiles += scanned.files;
    }
  }
  out.staleEntries.sort((a, b) => b.bytes - a.bytes);
  return out;
}

function inspectCache(projectRoot, cacheQuotaBytes) {
  const cacheRoot = path.join(projectRoot, '.openbacklot/cache');
  const out = { bytes: 0, files: 0, quotaBytes: cacheQuotaBytes, overQuotaBytes: 0, buckets: [], items: [] };
  let entries;
  try { entries = fs.readdirSync(cacheRoot, { withFileTypes: true }); }
  catch { return out; }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(cacheRoot, entry.name);
    const scanned = scanDirectory(full, cacheRoot);
    out.bytes += scanned.bytes;
    out.files += scanned.files;
    out.buckets.push({ name: entry.name, bytes: scanned.bytes, files: scanned.files });
    for (const item of scanned.items) out.items.push(item);
  }
  out.buckets.sort((a, b) => b.bytes - a.bytes);
  out.overQuotaBytes = Math.max(0, out.bytes - cacheQuotaBytes);
  return out;
}

function pruneEmptyDirs(dirPath, stopAt) {
  const base = path.resolve(stopAt);
  let cur = path.resolve(dirPath);
  while (cur !== base && cur.startsWith(base + path.sep)) {
    try {
      const list = fs.readdirSync(cur);
      if (list.length > 0) break;
      fs.rmdirSync(cur);
      cur = path.dirname(cur);
    } catch {
      break;
    }
  }
}

export function inspectProjectStorage(project, {
  now = Date.now(),
  staleStagingAgeMs = DEFAULT_STALE_STAGING_MS,
  cacheQuotaBytes = DEFAULT_CACHE_QUOTA_BYTES
} = {}) {
  const root = project.root;
  const staging = inspectStaging(root, now, staleStagingAgeMs);
  const cache = inspectCache(root, cacheQuotaBytes);
  const { retiredMedia, retiredPaths } = buildReferenceIndex(project);

  // Measure protected areas cleanly without double-counting staging/cache/retiredMedia.
  const inbox = scanDirectory(path.join(root, PROTECTED_TOP_DIRS[0]), root);
  const originals = scanDirectory(path.join(root, PROTECTED_TOP_DIRS[1]), root);
  const metaTree = scanDirectory(path.join(root, '.openbacklot'), root);
  const metadataBytes = Math.max(0, metaTree.bytes - staging.bytes - cache.bytes);
  const metadataFiles = Math.max(0, metaTree.files - staging.files - cache.files);

  let contentAndActiveBytes = 0;
  let contentAndActiveFiles = 0;
  for (const dirName of ['02-设定库', '03-分集', '04-交付']) {
    const scanned = scanDirectory(path.join(root, dirName), root);
    for (const item of scanned.items) {
      if (retiredPaths.has(item.rel)) continue;
      contentAndActiveBytes += item.bytes;
      contentAndActiveFiles += 1;
    }
  }
  const manifestStat = lstatSafe(path.join(root, 'openbacklot.json'));
  const manifestBytes = manifestStat?.isFile() ? manifestStat.size : 0;
  const manifestFiles = manifestStat?.isFile() ? 1 : 0;

  const protectedBytes = inbox.bytes + originals.bytes + metadataBytes + contentAndActiveBytes + manifestBytes;
  const protectedFiles = inbox.files + originals.files + metadataFiles + contentAndActiveFiles + manifestFiles;
  const retiredBytes = retiredMedia.reduce((sum, item) => sum + item.bytes, 0);
  const totalBytes = protectedBytes + staging.bytes + cache.bytes + retiredBytes;
  const reclaimableBytes = staging.staleBytes + cache.bytes;
  const deepReclaimableBytes = reclaimableBytes + retiredBytes;

  let diskFreeBytes = null;
  try {
    const free = diskFree(root);
    if (Number.isFinite(free)) diskFreeBytes = free;
  } catch {}

  return {
    projectId: project.manifest?.projectId ?? null,
    title: project.manifest?.title ?? null,
    root,
    totalBytes,
    diskFreeBytes,
    reclaimableBytes,
    deepReclaimableBytes,
    protected: {
      bytes: protectedBytes,
      files: protectedFiles,
      breakdown: {
        inboxBytes: inbox.bytes,
        originalsBytes: originals.bytes,
        contentAndMediaBytes: contentAndActiveBytes,
        metadataBytes: metadataBytes + manifestBytes
      }
    },
    staging: {
      bytes: staging.bytes,
      files: staging.files,
      staleBytes: staging.staleBytes,
      staleFiles: staging.staleFiles,
      activeBytes: staging.activeBytes,
      activeFiles: staging.activeFiles,
      staleEntries: staging.staleEntries.map(({ name, bytes, files, ageMs }) => ({ name, bytes, files, ageMs }))
    },
    cache: {
      bytes: cache.bytes,
      files: cache.files,
      quotaBytes: cache.quotaBytes,
      overQuotaBytes: cache.overQuotaBytes,
      buckets: cache.buckets
    },
    retiredMedia: {
      bytes: retiredBytes,
      files: retiredMedia.length,
      items: retiredMedia.map(({ mediaId, slot, file, bytes, state, number, created }) => ({ mediaId, slot, file, bytes, state, number, created }))
    },
    _internal: {
      stagingStaleEntries: staging.staleEntries,
      cacheItems: cache.items,
      retiredMedia
    }
  };
}

export function runProjectStorageGC(project, {
  dryRun = true,
  cleanStaleStaging = true,
  cleanCache = false,
  enforceCacheQuota = true,
  cleanRetiredMedia = false,
  staleStagingAgeMs = DEFAULT_STALE_STAGING_MS,
  cacheQuotaBytes = DEFAULT_CACHE_QUOTA_BYTES,
  minCacheAgeMs = DEFAULT_MIN_CACHE_AGE_MS,
  now = Date.now(),
  caller = null
} = {}) {
  if (!dryRun && cleanRetiredMedia && caller && !caller.canApprove) {
    throw new ProjectError('FORBIDDEN', '只有本机用户可以在确认后清理历史废弃候选素材');
  }

  const before = inspectProjectStorage(project, { now, staleStagingAgeMs, cacheQuotaBytes });
  const stagingRoot = path.join(project.root, '.openbacklot/staging');
  const cacheRoot = path.join(project.root, '.openbacklot/cache');
  const removed = { staging: [], cache: [], retiredMedia: [] };
  const skipped = { recentCache: 0, errors: [] };
  let freedBytes = 0;
  let freedFiles = 0;

  // 1. Stale staging directories / files
  if (cleanStaleStaging) {
    for (const entry of before._internal.stagingStaleEntries) {
      const target = safeWithin(stagingRoot, entry.name);
      if (!target) continue;
      if (!dryRun) {
        try {
          fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
        } catch (err) {
          skipped.errors.push({ target: entry.name, message: err.message });
          continue;
        }
      }
      removed.staging.push({ name: entry.name, bytes: entry.bytes, files: entry.files });
      freedBytes += entry.bytes;
      freedFiles += entry.files;
    }
  }

  // 2. Cache: full wipe (explicit) OR LRU quota trim
  if (cleanCache || (enforceCacheQuota && before.cache.overQuotaBytes > 0)) {
    const items = [...before._internal.cacheItems].sort((a, b) => a.mtimeMs - b.mtimeMs);
    let remainingOver = cleanCache ? Infinity : before.cache.overQuotaBytes;
    for (const item of items) {
      if (remainingOver <= 0) break;
      const ageMs = Math.max(0, now - item.mtimeMs);
      if (ageMs < minCacheAgeMs) {
        skipped.recentCache += 1;
        continue;
      }
      const target = safeWithin(cacheRoot, item.rel);
      if (!target) continue;
      if (!dryRun) {
        try {
          const st = lstatSafe(target);
          if (!st || st.isSymbolicLink() || !st.isFile()) continue;
          fs.unlinkSync(target);
          pruneEmptyDirs(path.dirname(target), cacheRoot);
        } catch (err) {
          skipped.errors.push({ target: item.rel, message: err.message });
          continue;
        }
      }
      removed.cache.push({ file: item.rel, bytes: item.bytes });
      freedBytes += item.bytes;
      freedFiles += 1;
      remainingOver -= item.bytes;
    }
  }

  // 3. Unreferenced retired media (only when explicitly requested)
  if (cleanRetiredMedia) {
    for (const item of before._internal.retiredMedia) {
      const target = safeWithin(project.root, item.file);
      if (!target) continue;
      if (!dryRun) {
        try {
          const st = lstatSafe(target);
          if (!st || st.isSymbolicLink() || !st.isFile()) continue;
          fs.unlinkSync(target);
          // Also remove matching sidecar .srt if present next to retired video
          if (item.file.endsWith('.mp4')) {
            const srt = safeWithin(project.root, item.file.replace(/\.mp4$/, '.srt'));
            if (srt) {
              const srtStat = lstatSafe(srt);
              if (srtStat && !srtStat.isSymbolicLink() && srtStat.isFile()) fs.unlinkSync(srt);
            }
          }
        } catch (err) {
          skipped.errors.push({ target: item.file, message: err.message });
          continue;
        }
      }
      removed.retiredMedia.push({ mediaId: item.mediaId, slot: item.slot, file: item.file, bytes: item.bytes });
      freedBytes += item.bytes;
      freedFiles += 1;
    }
  }

  const strip = (s) => { const { _internal, ...pub } = s; return pub; };
  const after = dryRun ? null : strip(inspectProjectStorage(project, { now, staleStagingAgeMs, cacheQuotaBytes }));
  return {
    projectId: project.manifest?.projectId ?? null,
    dryRun: Boolean(dryRun),
    freedBytes,
    freedFiles,
    removed: {
      stagingCount: removed.staging.length,
      stagingBytes: removed.staging.reduce((n, x) => n + x.bytes, 0),
      cacheCount: removed.cache.length,
      cacheBytes: removed.cache.reduce((n, x) => n + x.bytes, 0),
      retiredMediaCount: removed.retiredMedia.length,
      retiredMediaBytes: removed.retiredMedia.reduce((n, x) => n + x.bytes, 0),
      ...(dryRun ? { preview: removed } : {})
    },
    skipped,
    before: strip(before),
    ...(after ? { after } : {})
  };
}

/**
 * 静默后台安全巡检：只清理超期 staging 和超出配额的旧缓存（保护近 10 分钟活跃文件），
 * 永不碰原片、候选与历史媒体。出错静默吞掉，不影响主渲染流程。
 */
export function autoSweepProjectStorage(project, options = {}) {
  try {
    return runProjectStorageGC(project, {
      dryRun: false,
      cleanStaleStaging: true,
      cleanCache: false,
      enforceCacheQuota: true,
      cleanRetiredMedia: false,
      ...options
    });
  } catch {
    return null;
  }
}

export function publicStorageSummary(report) {
  const { _internal, ...pub } = report;
  return pub;
}

export function inspectWorkspaceStorage(workspace, openProject, options = {}) {
  const known = typeof workspace?.projects === 'function' ? workspace.projects() : [];
  const projects = [];
  let totalBytes = 0;
  let protectedBytes = 0;
  let stagingBytes = 0;
  let cacheBytes = 0;
  let retiredMediaBytes = 0;
  let reclaimableBytes = 0;
  let deepReclaimableBytes = 0;

  for (const entry of known) {
    let proj = null;
    try {
      proj = openProject(entry.id ?? entry.projectId);
    } catch {
      continue;
    }
    if (!proj) continue;
    const raw = inspectProjectStorage(proj, options);
    const pub = publicStorageSummary(raw);
    projects.push({
      projectId: pub.projectId,
      title: pub.title ?? entry.title ?? pub.projectId,
      root: pub.root,
      totalBytes: pub.totalBytes,
      protectedBytes: pub.protected.bytes,
      stagingBytes: pub.staging.bytes,
      staleStagingBytes: pub.staging.staleBytes,
      cacheBytes: pub.cache.bytes,
      retiredMediaBytes: pub.retiredMedia.bytes,
      reclaimableBytes: pub.reclaimableBytes,
      deepReclaimableBytes: pub.deepReclaimableBytes
    });
    totalBytes += pub.totalBytes;
    protectedBytes += pub.protected.bytes;
    stagingBytes += pub.staging.bytes;
    cacheBytes += pub.cache.bytes;
    retiredMediaBytes += pub.retiredMedia.bytes;
    reclaimableBytes += pub.reclaimableBytes;
    deepReclaimableBytes += pub.deepReclaimableBytes;
  }

  projects.sort((a, b) => b.totalBytes - a.totalBytes);
  let diskFreeBytes = null;
  try {
    const free = diskFree(workspace.projectsRoot?.() || workspace.home);
    if (Number.isFinite(free)) diskFreeBytes = free;
  } catch {}

  return {
    projectCount: projects.length,
    totalBytes,
    protectedBytes,
    stagingBytes,
    cacheBytes,
    retiredMediaBytes,
    reclaimableBytes,
    deepReclaimableBytes,
    diskFreeBytes,
    projects
  };
}

export function runWorkspaceStorageGC(workspace, openProject, options = {}) {
  const dryRun = options.dryRun !== false;
  if (!dryRun && options.cleanRetiredMedia && options.caller && !options.caller.canApprove) {
    throw new ProjectError('FORBIDDEN', '只有本机用户可以在确认后清理历史废弃候选素材');
  }
  const known = typeof workspace?.projects === 'function' ? workspace.projects() : [];
  const results = [];
  let freedBytes = 0;
  let freedFiles = 0;
  let cleanedProjects = 0;
  const skippedProjects = [];

  for (const entry of known) {
    const pid = entry.id ?? entry.projectId;
    let proj = null;
    try {
      proj = openProject(pid);
    } catch (err) {
      skippedProjects.push({ projectId: pid, message: err.message });
      continue;
    }
    if (!proj) continue;
    const res = runProjectStorageGC(proj, options);
    if (res.freedFiles > 0) cleanedProjects += 1;
    freedBytes += res.freedBytes;
    freedFiles += res.freedFiles;
    results.push({
      projectId: proj.manifest?.projectId ?? pid,
      title: proj.manifest?.title ?? entry.title ?? pid,
      freedBytes: res.freedBytes,
      freedFiles: res.freedFiles,
      stagingBytes: res.removed.stagingBytes,
      cacheBytes: res.removed.cacheBytes,
      retiredMediaBytes: res.removed.retiredMediaBytes
    });
  }

  return {
    dryRun,
    projectCount: results.length,
    cleanedProjects,
    freedBytes,
    freedFiles,
    projects: results,
    skippedProjects,
    ...(dryRun ? {} : { after: inspectWorkspaceStorage(workspace, openProject, options) })
  };
}
