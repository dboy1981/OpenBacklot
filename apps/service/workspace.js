// Workspace settings live outside every work: known project locations and host credentials.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agreement } from '../../packages/production/autonomy.js';

export function workspaceHome(explicit) {
  return path.resolve(explicit || process.env.OPENBACKLOT_HOME || path.join(os.homedir(), '.openbacklot'));
}

// Where new works go when the user does not pick a folder: a dedicated folder in the user's home,
// never next to the service code or the workspace settings.
export function defaultProjectsRoot() {
  return path.resolve(process.env.OPENBACKLOT_PROJECTS || path.join(os.homedir(), 'OpenBacklot'));
}

const digest = token => createHash('sha256').update(token).digest();

export function openWorkspace(home = workspaceHome()) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const file = path.join(home, 'workspace.json');

  const load = () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return { version: 1, projects: [], hosts: [] };
      throw error;
    }
  };
  const save = data => {
    const tmp = file + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flush: true });
    fs.renameSync(tmp, file);
  };
  const update = change => { const data = load(); const result = change(data); save(data); return result; };

  const hydrateToolEnv = () => {
    const saved = load().toolPaths;
    if (!saved || typeof saved !== 'object') return;
    const map = { ffmpeg: 'OPENBACKLOT_FFMPEG', ffprobe: 'OPENBACKLOT_FFPROBE', blender: 'OPENBACKLOT_BLENDER' };
    for (const [k, envKey] of Object.entries(map)) {
      if (!process.env[envKey] && typeof saved[k] === 'string' && saved[k] && fs.existsSync(saved[k])) {
        process.env[envKey] = saved[k];
      }
    }
  };
  hydrateToolEnv();

  const VALID_TIERS = new Set(['beginner', 'advanced', 'pro']);
  const VALID_PRESETS = new Set(['one_click_auto', 'quick_shoot', 'managed_fast', 'first_frame_calibrated', 'precision_control', 'strict_local']);

  return {
    home,
    projects: () => load().projects,
    runners: () => load().planRunners ?? [],
    toolPaths: () => ({ ...(load().toolPaths ?? {}) }),
    setToolPaths(patch = {}) {
      return update(data => {
        const next = { ...(data.toolPaths ?? {}) };
        for (const key of ['ffmpeg', 'ffprobe', 'blender']) {
          if (!Object.hasOwn(patch, key)) continue;
          const v = patch[key];
          if (typeof v === 'string' && v.trim()) next[key] = v.trim();
          else delete next[key];
        }
        data.toolPaths = next;
        return { ...next };
      });
    },
    defaultKickoff() {
      const raw = load().defaultKickoff;
      const preset = VALID_PRESETS.has(raw?.preset) ? raw.preset : 'one_click_auto';
      return {
        preset,
        tier: VALID_TIERS.has(raw?.tier) ? raw.tier : null,
        localOnly: Boolean(raw?.localOnly),
        grantWorkspaceModels: Boolean(raw?.grantWorkspaceModels),
        clearManualReview: raw?.clearManualReview !== false
      };
    },
    setDefaultKickoff(patch = {}) {
      return update(data => {
        const prev = data.defaultKickoff && typeof data.defaultKickoff === 'object' ? data.defaultKickoff : {};
        const nextPreset = Object.hasOwn(patch, 'preset')
          ? (VALID_PRESETS.has(patch.preset) ? patch.preset : 'one_click_auto')
          : (VALID_PRESETS.has(prev.preset) ? prev.preset : 'one_click_auto');
        const next = {
          preset: nextPreset,
          tier: Object.hasOwn(patch, 'tier') ? (VALID_TIERS.has(patch.tier) ? patch.tier : null) : (VALID_TIERS.has(prev.tier) ? prev.tier : null),
          localOnly: Object.hasOwn(patch, 'localOnly') ? Boolean(patch.localOnly) : Boolean(prev.localOnly),
          grantWorkspaceModels: Object.hasOwn(patch, 'grantWorkspaceModels')
            ? Boolean(patch.grantWorkspaceModels)
            : Boolean(prev.grantWorkspaceModels),
          clearManualReview: Object.hasOwn(patch, 'clearManualReview')
            ? Boolean(patch.clearManualReview)
            : (prev.clearManualReview !== false)
        };
        data.defaultKickoff = next;
        return { ...next };
      });
    },
    trustPairs() {
      const rows = load().autonomyTrust;
      return Array.isArray(rows) ? rows.slice(-100) : [];
    },
    trustLog() {
      const rows = this.trustPairs();
      const log = [];
      rows.forEach((row, i) => {
        const seq = i + 1;
        log.push({ project: 1, seq, projectId: row.projectId, mediaId: row.mediaId, source: row.source ?? 'shot', at: row.reviewAt || row.at, self: row.self });
        log.push({ project: 1, seq, projectId: row.projectId, mediaId: row.mediaId, source: row.source ?? 'shot', at: row.at, verdict: row.verdict });
      });
      return log;
    },
    recordTrustPair(entry) {
      if (!entry || !['ok', 'no'].includes(entry.self) || !['ok', 'no'].includes(entry.verdict)) return null;
      return update(data => {
        const prev = Array.isArray(data.autonomyTrust) ? data.autonomyTrust : [];
        const dedupKey = entry.key || `${entry.projectId || ''}:${entry.mediaId || ''}`;
        const row = {
          key: dedupKey,
          projectId: entry.projectId ?? null,
          mediaId: entry.mediaId ?? null,
          episode: entry.episode ?? null,
          source: entry.source ?? 'shot',
          self: entry.self,
          verdict: entry.verdict,
          reviewAt: entry.reviewAt ?? entry.at ?? new Date().toISOString(),
          at: entry.at ?? new Date().toISOString()
        };
        const next = [...prev.filter(r => r.key !== dedupKey), row].slice(-100);
        data.autonomyTrust = next;
        return row;
      });
    },
    trustStatus() {
      return agreement({ log: this.trustLog() });
    },
    modelOutcomes() {
      const rows = load().modelOutcomes;
      return Array.isArray(rows) ? rows.slice(-500) : [];
    },
    recordModelOutcome(entry) {
      const VALID_RISKS = new Set(['physics_action', 'multi_dialogue', 'multi_shot_batch', 'dialogue_closeup', 'multi_ref_consistency', 'general']);
      if (!entry || typeof entry.key !== 'string' || !entry.key.trim()
        || typeof entry.family !== 'string' || !entry.family.trim()
        || !VALID_RISKS.has(entry.shotRisk)
        || typeof entry.passed !== 'boolean') return null;
      return update(data => {
        const prev = Array.isArray(data.modelOutcomes) ? data.modelOutcomes : [];
        const row = {
          key: entry.key.trim().slice(0, 180),
          projectId: typeof entry.projectId === 'string' ? entry.projectId.slice(0, 80) : null,
          family: entry.family.trim().slice(0, 40),
          shotRisk: entry.shotRisk,
          passed: entry.passed,
          at: entry.at ?? new Date().toISOString()
        };
        data.modelOutcomes = [...prev.filter(r => r.key !== row.key), row].slice(-500);
        return row;
      });
    },
    modelOutcomeStats({ excludeProjectId = null } = {}) {
      const rows = this.modelOutcomes();
      const map = new Map();
      for (const r of rows) {
        if (excludeProjectId && r.projectId === excludeProjectId) continue;
        const k = `${r.family}\0${r.shotRisk}`;
        let cur = map.get(k);
        if (!cur) {
          cur = { family: r.family, shotRisk: r.shotRisk, passed: 0, total: 0, projects: new Set() };
          map.set(k, cur);
        }
        cur.total += 1;
        if (r.passed) cur.passed += 1;
        if (r.projectId) cur.projects.add(r.projectId);
      }
      return [...map.values()].map(c => ({
        family: c.family,
        shotRisk: c.shotRisk,
        passed: c.passed,
        total: c.total,
        passRate: c.total > 0 ? Math.round((c.passed / c.total) * 1000) / 1000 : null,
        projectCount: c.projects.size
      }));
    },
    saveRunner(record) {
      update(data => {
        const rows = data.planRunners ?? [];
        data.planRunners = [...rows.filter(r => r.planId !== record.planId || r.projectId !== record.projectId), record];
      });
    },
    rememberProject(manifest, root, nowIso = new Date().toISOString()) {
      return update(data => {
        const prev = data.projects.find(p => p.id === manifest.projectId);
        const entry = {
          ...(prev || {}),
          id: manifest.projectId, title: manifest.title, path: root, ...(manifest.mode==='edit' && {mode:'edit'}),
          ...((manifest.mode==='edit' ? ['mv','ad','oral'].includes(manifest.specialty) : manifest.specialty==='comic') ? {specialty:manifest.specialty} : {}),
          ...(manifest.mode==='edit' && ['ecommerce','gaming_montage','vlog','trailer'].includes(manifest.template) ? {template:manifest.template} : {}),
          opened: nowIso, lastActiveAt: prev?.lastActiveAt ?? nowIso
        };
        data.projects = [entry, ...data.projects.filter(p => p.id !== entry.id)];
        return entry;
      });
    },
    touchProject(id, patch = {}) {
      return update(data => {
        const idx = data.projects.findIndex(p => p.id === id);
        if (idx < 0) return null;
        const prev = data.projects[idx];
        const next = {
          ...prev,
          lastActiveAt: patch.lastActiveAt ?? new Date().toISOString(),
          ...(Object.hasOwn(patch, 'checkpointSummary') ? { checkpointSummary: patch.checkpointSummary, checkpointSource: patch.checkpointSource } : {}),
          ...(Object.hasOwn(patch, 'activePlan') ? { activePlan: patch.activePlan } : {})
        };
        data.projects = [next, ...data.projects.filter((_, i) => i !== idx)];
        return next;
      });
    },
    forgetProject: id => update(data => { data.projects = data.projects.filter(p => p.id !== id); data.planRunners = data.planRunners?.filter(r => r.projectId !== id); }),
    // Default folder for new works; the user can change it in the workbench.
    projectsRoot: () => load().projectsRoot ?? defaultProjectsRoot(),
    projectsRootIsDefault: () => !load().projectsRoot,
    setProjectsRoot: dir => update(data => { if (dir) data.projectsRoot = dir; else delete data.projectsRoot; return data.projectsRoot ?? defaultProjectsRoot(); }),
    lanAccess: () => load().lanAccess,
    setLanAccess: enabled => update(data => { data.lanAccess = Boolean(enabled); return data.lanAccess; }),
    // Deleted works are moved here, not erased, so a mistaken delete can be undone by opening the folder again.
    trashDir: path.join(home, 'trash'),
    hosts: () => load().hosts.map(({ tokenHash, ...rest }) => rest),
    addHost(name) {
      if (typeof name !== 'string' || !/^[\w.-]{1,64}$/.test(name)) throw Error('宿主名称须为 1–64 位字母、数字或 ._-');
      const token = 'obh_' + randomBytes(24).toString('base64url');
      update(data => {
        if (data.hosts.some(h => h.name === name && !h.revoked)) throw Error('已有同名宿主凭据，请先撤销：' + name);
        data.hosts.push({ name, tokenHash: digest(token).toString('hex'), created: new Date().toISOString(), revoked: null });
      });
      return token;
    },
    // Handshake facts per live credential: what the host said, and what it has proved.
    recordHost(name, change) {
      return update(data => {
        const host = data.hosts.find(h => h.name === name && !h.revoked);
        if (!host) return null;
        change(host);
        const { tokenHash, ...rest } = host;
        return rest;
      });
    },
    revokeHost(name) {
      return update(data => {
        const live = data.hosts.filter(h => h.name === name && !h.revoked);
        if (!live.length) throw Error('找不到有效的宿主凭据：' + name);
        for (const host of live) host.revoked = new Date().toISOString();
        return live.length;
      });
    },
    // Read on every request so revocation takes effect without restarting.
    verifyHost(token) {
      if (typeof token !== 'string' || !token) return null;
      const presented = digest(token);
      for (const host of load().hosts) {
        if (host.revoked) continue;
        const stored = Buffer.from(host.tokenHash, 'hex');
        if (stored.length === presented.length && timingSafeEqual(stored, presented)) return host.name;
      }
      return null;
    },
    // Browser sessions survive a service restart; only hashes are stored.
    createSession(ttlMs, meta = {}) {
      const token = randomBytes(32).toString('base64url');
      const file = path.join(home, 'sessions.json');
      let list = [];
      try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
      list = list.filter(s => s.expires > Date.now());
      const scope = meta?.scope === 'review_only' ? 'review_only' : 'full';
      const internal = meta?.internal === true;
      list.push({
        hash: digest(token).toString('hex'),
        expires: Date.now() + ttlMs,
        ...(scope !== 'full' ? { scope } : {}),
        ...(internal ? { internal: true } : {})
      });
      const tmp = file + '.' + randomUUID() + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(list) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, file);
      return token;
    },
    sessionInfo(token) {
      if (typeof token !== 'string' || !token) return null;
      let list = [];
      try { list = JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')); } catch { return null; }
      const presented = digest(token);
      const hit = list.find(s => s.expires > Date.now() && (() => {
        const stored = Buffer.from(s.hash, 'hex');
        return stored.length === presented.length && timingSafeEqual(stored, presented);
      })());
      return hit ? { scope: hit.scope ?? 'full', ...(hit.internal ? { internal: true } : {}) } : null;
    },
    sessionCount() {
      let list = [];
      try { list = JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')); } catch { return 0; }
      return list.filter(s => s.expires > Date.now() && !s.internal).length;
    },
    clearSessions() {
      const file = path.join(home, 'sessions.json');
      let list = [];
      try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
      const revoked = list.filter(s => s.expires > Date.now() && !s.internal).length;
      const tmp = file + '.' + randomUUID() + '.tmp';
      fs.writeFileSync(tmp, '[]\n', { mode: 0o600 });
      fs.renameSync(tmp, file);
      return { revoked };
    },
    verifySession(token) {
      return Boolean(this.sessionInfo(token));
    },
    serviceFile: path.join(home, 'service.json')
  };
}
