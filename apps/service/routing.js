// "Agent 与媒体工具": who writes, and which tool and model each media step uses.
// Workspace defaults and host-reported catalogs live in workspace.sqlite; project overrides
// and material grants live in the project's own database. Priority: this call > project > workspace.
import { preferenceStore, preferenceSchema } from '../../packages/project/preferences.js';
import path from 'node:path';
import { openEditLearning } from './edit-learning.js';
import { feedbackQueue } from './feedback-learning.js';
import { classifyAgentModelCapabilities, perceptionQueue } from './perception-router.js';
import { DatabaseSync } from 'node:sqlite';
import { ProjectError } from '../../packages/project/index.js';
import { kokoroVoiceCatalog } from '../../packages/media/kokoro.js';

export const capabilities = {
  agent: { label: '默认创作 Agent', en: 'Default writing Agent' },
  image: { label: '出图', en: 'Images', operation: 'image.generate' },
  video: { label: '出片', en: 'Video', operation: 'video.generate' },
  voice: { label: '配音', en: 'Voice' },
  review: { label: '实片审查', en: 'Footage review' }
};
// 扩展生态能力契约（视频生成拟音 V2A 与正脸口型同步 Post Lip-Sync 槽位，不影响 5 项核心必配路由）
export const OPTIONAL_AUDIO_CAPABILITIES = Object.freeze({
  foley: { label: '视频生成拟音（Foley / V2A）', en: 'Video-to-Audio Foley', operation: 'audio.foley', compatibleModels: ['mmaudio', 'thinksound', 'hunyuan-foley'] },
  lipsync: { label: '正脸口型同步（Post Lip-Sync）', en: 'Post Lip-Sync', operation: 'video.lipsync', compatibleModels: ['musetalk', 'latentsync', 'wav2lip'] }
});
const media = ['image', 'video', 'voice', 'review'];
// When a step has no model configured, the Agent may use an MCP server from its own session.
// Default: Mivo's MCP (mivo-tool). Footage review has no fallback: it must watch and listen.
export const FALLBACK_STEPS = ['image', 'video', 'voice'];
export const DEFAULT_FALLBACK = { server: 'mivo-tool' };
const MCP_SERVER = /^[A-Za-z0-9][\w.-]{0,63}$/;
const mivoMedia = { image: 'image', video: 'video', voice: 'audio' };
// Steps a person can do instead of a tool. Only where the doc allows it.
const manual = { voice: '人工导入音轨', review: '人工复核' };
const locationName = { local: '本机执行', cloud: '云端生成', unknown: '执行位置未知' };

const need = (ok, message) => { if (!ok) throw new ProjectError('INVALID', message); };
const short = (s, n = 200) => String(s ?? '').slice(0, n);

export function openRouting(home) {
  const db = new DatabaseSync(path.join(home, 'workspace.sqlite'));
  db.exec(`
    PRAGMA busy_timeout=5000;
    ${preferenceSchema};
    CREATE TABLE IF NOT EXISTS settings(capability TEXT PRIMARY KEY, value TEXT NOT NULL, updated TEXT NOT NULL, updated_by TEXT);
    CREATE TABLE IF NOT EXISTS cleared_defaults(capability TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS catalogs(host TEXT NOT NULL, capability TEXT NOT NULL, models TEXT NOT NULL, reported TEXT NOT NULL,
      PRIMARY KEY(host, capability));
    CREATE TABLE IF NOT EXISTS mcp_capabilities(server TEXT NOT NULL, capability TEXT NOT NULL, models TEXT NOT NULL,
      reported TEXT NOT NULL, reported_by TEXT, PRIMARY KEY(server, capability));
    CREATE TABLE IF NOT EXISTS agent_models(host TEXT PRIMARY KEY, models TEXT NOT NULL, reported TEXT NOT NULL);
  `);
  const preferences = preferenceStore(db, ProjectError);
  return {
    editLearning: openEditLearning(db, home, preferences),
    feedback: feedbackQueue(db),
    perception: perceptionQueue(db),
    preferences,
    close: () => db.close(),
    defaults() {
      return Object.fromEntries(db.prepare('SELECT * FROM settings').all()
        .map(r => [r.capability, { value: JSON.parse(r.value), updated: r.updated, updatedBy: r.updated_by }]));
    },
    setDefault(capability, value, actor) {
      if (value == null) {
        // Keep an explicit opt-out even after a catalog refresh or a restart.
        db.prepare('INSERT OR IGNORE INTO cleared_defaults VALUES (?)').run(capability);
        db.prepare('DELETE FROM settings WHERE capability=?').run(capability);
      }
      else db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?,?,?)').run(capability, JSON.stringify(value), new Date().toISOString(), actor);
    },
    seedDefault(capability, value) {
      db.prepare(`INSERT OR IGNORE INTO settings SELECT ?, ?, ?, 'auto:cindy'
        WHERE NOT EXISTS (SELECT 1 FROM cleared_defaults WHERE capability=?)`)
        .run(capability, JSON.stringify(value), new Date().toISOString(), capability);
    },
    catalogs() {
      const out = {};
      for (const r of db.prepare('SELECT * FROM catalogs').all()) {
        (out[r.host] ??= {})[r.capability] = { models: JSON.parse(r.models), reported: r.reported };
      }
      return out;
    },
    // A report replaces that host's list for the capabilities it includes.
    setCatalog(host, catalog) {
      const now = new Date().toISOString();
      for (const [capability, models] of Object.entries(catalog)) {
        db.prepare('INSERT OR REPLACE INTO catalogs VALUES (?,?,?,?)').run(host, capability, JSON.stringify(models), now);
      }
    },
    mcpCatalogs() {
      const out = {};
      for (const r of db.prepare('SELECT * FROM mcp_capabilities').all()) {
        const entry = (out[r.server] ??= { reported: r.reported, reportedBy: r.reported_by ?? null });
        entry[r.capability] = JSON.parse(r.models);
        if (!entry.reported || r.reported > entry.reported) {
          entry.reported = r.reported;
          if (r.reported_by) entry.reportedBy = r.reported_by;
        }
      }
      return out;
    },
    setMcpCatalog(server, catalog, actor = null) {
      const now = new Date().toISOString();
      for (const [capability, models] of Object.entries(catalog)) {
        db.prepare('INSERT OR REPLACE INTO mcp_capabilities VALUES (?,?,?,?,?)')
          .run(server, capability, JSON.stringify(models), now, actor ?? null);
      }
    },
    agentModels(host = null) {
      if (host) {
        const row = db.prepare('SELECT * FROM agent_models WHERE host=?').get(String(host));
        return row ? JSON.parse(row.models) : [];
      }
      const all = [];
      const seen = new Set();
      for (const r of db.prepare('SELECT * FROM agent_models ORDER BY reported DESC').all()) {
        for (const m of JSON.parse(r.models)) {
          const key = `${m.providerId || ''}|${m.modelId}`;
          if (seen.has(key)) continue;
          seen.add(key);
          all.push({ ...m, host: r.host });
        }
      }
      return all;
    },
    setAgentModels(host, list = []) {
      const h = short(String(host || 'cindy').trim() || 'cindy', 64);
      need(Array.isArray(list) && list.length <= 500, 'agentModels 须为不超过 500 项的数组');
      const normalized = list
        .filter(m => m && typeof (m.modelId ?? m.id) === 'string' && String(m.modelId ?? m.id).trim())
        .map(m => classifyAgentModelCapabilities(m));
      db.prepare('INSERT OR REPLACE INTO agent_models(host, models, reported) VALUES (?,?,?)')
        .run(h, JSON.stringify(normalized), new Date().toISOString());
      return normalized;
    }
  };
}

export function cleanMcpServer(server = 'mivo-tool') {
  const s = String(server ?? '').trim() || 'mivo-tool';
  need(MCP_SERVER.test(s), 'MCP 服务名须为 1–64 位字母、数字或 ._-');
  return s;
}

const normalizeMcpStep = raw => (raw === 'audio' ? 'voice' : raw);

function cleanMcpModelEntry(m, labelPrefix) {
  if (typeof m === 'string') {
    const id = m.trim();
    need(id, `${labelPrefix} 存在空字符串条目`);
    return { id: short(id, 160), label: short(id, 120), modelHint: short(id, 120) };
  }
  need(m && typeof m === 'object' && !Array.isArray(m), `${labelPrefix} 每项须为对象或字符串`);
  const rawId = m.id ?? m.capabilityId ?? m.modelHint ?? m.model ?? m.name;
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  need(id, `${labelPrefix} 每项须有 id / capabilityId / name`);
  const rawLabel = m.label ?? m.displayName ?? m.title ?? m.name ?? id;
  const rawHint = m.modelHint ?? m.model ?? id;
  const rawDesc = typeof m.description === 'string' ? m.description.trim() : '';
  const pickRatios = v => Array.isArray(v) ? v.map(r => String(r).trim()).filter(Boolean).slice(0, 16) : null;
  const supportedRatios = pickRatios(m.supportedRatios ?? m.ratios ?? m.imgRatio ?? m.videoRatio);
  return {
    id: short(id, 160),
    label: short(String(rawLabel).trim() || id, 120),
    ...(typeof rawHint === 'string' && rawHint.trim() ? { modelHint: short(rawHint.trim(), 120) } : {}),
    ...(rawDesc ? { description: short(rawDesc, 160) } : {}),
    ...(supportedRatios?.length ? { supportedRatios } : {})
  };
}

// Normalize MCP capabilities reported from discover_capabilities (grouped object or flat array).
export function cleanMcpCapabilities(input) {
  const rawList = Array.isArray(input) ? input : Array.isArray(input?.capabilities) ? input.capabilities : null;
  if (rawList) {
    need(rawList.length <= 400, 'mcpCapabilities 数组不能超过 400 项');
    const grouped = {};
    for (const item of rawList) {
      need(item && typeof item === 'object' && !Array.isArray(item), 'mcpCapabilities 每项须为对象');
      const step = normalizeMcpStep(item.capability ?? item.mediaType ?? item.type);
      need(FALLBACK_STEPS.includes(step), `mcpCapabilities 每项须标注 mediaType/capability 为 image、video、voice 或 audio（收到：${item.mediaType ?? item.capability ?? '空'}）`);
      (grouped[step] ??= []).push(item);
    }
    return cleanMcpCapabilities(grouped);
  }
  need(input && typeof input === 'object' && !Array.isArray(input), 'mcpCapabilities 须为对象或数组');
  const out = {};
  for (const [rawStep, list] of Object.entries(input)) {
    const step = normalizeMcpStep(rawStep);
    need(FALLBACK_STEPS.includes(step), 'mcpCapabilities 只接受 ' + FALLBACK_STEPS.join('/'));
    need(Array.isArray(list) && list.length <= 200, `mcpCapabilities.${rawStep} 须为不超过 200 项的数组`);
    const seen = new Set();
    out[step] = [];
    for (const item of list) {
      const normalized = cleanMcpModelEntry(item, `mcpCapabilities.${rawStep}`);
      if (seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      out[step].push(normalized);
    }
  }
  return out;
}

// Normalize what a host says it can do. Only image/video lists come from real host catalogs today.
export function cleanCatalog(input) {
  need(input && typeof input === 'object' && !Array.isArray(input), 'catalog 须为对象');
  const out = {};
  for (const [capability, list] of Object.entries(input)) {
    need(media.includes(capability), 'catalog 只接受 ' + media.join('/'));
    need(Array.isArray(list) && list.length <= 200, `catalog.${capability} 须为不超过 200 项的数组`);
    out[capability] = list.map(m => {
      need(m && typeof m.id === 'string' && m.id && typeof m.providerId === 'string' && m.providerId, `catalog.${capability} 每项须有 id 与 providerId`);
      return {
        id: short(m.id, 256), providerId: short(m.providerId, 128), name: short(m.name ?? m.id, 120),
        location: ['local', 'cloud'].includes(m.location) ? m.location : 'unknown'
      };
    });
  }
  return out;
}

// Validate a value the user picked. null clears the setting.
export function cleanChoice(capability, value, allowBackups = true) {
  if (capability === 'fallback') {
    // null restores the default; {disabled:true} turns the fallback off.
    if (value == null) return null;
    need(typeof value === 'object' && !Array.isArray(value), '回退设置须为对象');
    if (value.disabled === true) return { disabled: true };
    need(typeof value.server === 'string' && MCP_SERVER.test(value.server), 'MCP 服务名须为 1–64 位字母、数字或 ._-');
    return { server: value.server, ...(value.onUnavailable === true ? { onUnavailable: true } : {}) };
  }
  need(Object.hasOwn(capabilities, capability), '未知的环节：' + capability);
  if (value == null) return null;
  need(typeof value === 'object' && !Array.isArray(value), '选择须为对象');
  let backups;
  if (allowBackups && value.backups != null) {
    need(Array.isArray(value.backups) && value.backups.length <= 3, '备选路线最多配置 3 条');
    backups = value.backups.map(b => cleanChoice(capability, b, false)).filter(Boolean);
  }
  const withBackups = base => (backups?.length ? { ...base, backups } : base);
  if (value.method === 'agent-mcp') {
    need(FALLBACK_STEPS.includes(capability), `${capabilities[capability].label}不能交给 Agent 的 MCP`);
    need(typeof value.server === 'string' && MCP_SERVER.test(value.server), 'MCP 服务名须为 1–64 位字母、数字或 ._-');
    const extra = {};
    if (value.capabilityId != null && String(value.capabilityId).trim()) {
      extra.capabilityId = String(value.capabilityId).trim().slice(0, 160);
    }
    if (value.modelHint != null && String(value.modelHint).trim()) {
      extra.modelHint = String(value.modelHint).trim().slice(0, 120);
    }
    if (value.qualityTier != null && value.qualityTier !== '') {
      need(['auto', 'standard', '720p', '1080p'].includes(value.qualityTier), 'qualityTier 须为 auto、standard、720p 或 1080p');
      if (value.qualityTier !== 'auto') extra.qualityTier = value.qualityTier;
    }
    if (typeof value.nativeAudio === 'boolean') extra.nativeAudio = value.nativeAudio;
    if (value.clipDuration != null && value.clipDuration !== '') {
      need(['auto', 'short', 'long'].includes(value.clipDuration), 'clipDuration 须为 auto、short 或 long');
      if (value.clipDuration !== 'auto') extra.clipDuration = value.clipDuration;
    }
    return withBackups({ method: 'agent-mcp', server: value.server, ...extra });
  }
  if (capability === 'agent') {
    need(typeof value.host === 'string' && /^[\w.-]{1,64}$/.test(value.host), '默认创作 Agent 须指定宿主名称');
    return withBackups({ host: value.host });
  }
  if (value.method === 'manual') {
    need(Object.hasOwn(manual, capability), `${capabilities[capability].label}不支持人工方式`);
    return withBackups({ method: 'manual' });
  }
  if (value.method === 'host-evidence') {
    need(capability === 'review', 'host-evidence 仅用于实片审查');
    return withBackups({ method: 'host-evidence' });
  }
  if (value.method === 'agent-auto') {
    need(capability === 'review', 'agent-auto 仅用于实片审查');
    const tierPolicy = value.tierPolicy ? String(value.tierPolicy).trim() : 'balanced';
    need(['balanced', 'quality_first', 'cost_first'].includes(tierPolicy), 'tierPolicy 须为 balanced、quality_first 或 cost_first');
    return withBackups({ method: 'agent-auto', ...(tierPolicy !== 'balanced' ? { tierPolicy } : {}) });
  }
  if (value.method === 'agent-route') {
    need(capability === 'review', 'agent-route 仅用于实片审查');
    need(typeof value.modelId === 'string' && value.modelId.trim() && value.modelId.length <= 256, 'agent-route 须指定 modelId');
    const providerId = typeof value.providerId === 'string' && value.providerId.trim() ? short(value.providerId.trim(), 128) : 'default';
    const extra = {};
    if (typeof value.agent === 'string' && value.agent.trim()) extra.agent = short(value.agent.trim(), 64);
    if (typeof value.effort === 'string' && value.effort.trim()) extra.effort = short(value.effort.trim(), 32);
    if (typeof value.fast === 'boolean') extra.fast = value.fast;
    if (typeof value.agentDeviceId === 'string' && value.agentDeviceId.trim()) extra.agentDeviceId = short(value.agentDeviceId.trim(), 128);
    if (typeof value.label === 'string' && value.label.trim()) extra.label = short(value.label.trim(), 120);
    return withBackups({ method: 'agent-route', providerId, modelId: value.modelId.trim(), ...extra });
  }
  // A registered engine on this computer (kokoro / macos-say / edge-tts / windows-sapi for 配音).
  if (value.method === 'local-engine') {
    const engines = ['kokoro', 'macos-say', 'edge-tts', 'windows-sapi'];
    need(capability === 'voice' && engines.includes(value.engine), `本机引擎目前支持配音：${engines.join(' / ')}`);
    const voice = typeof value.voice === 'string' ? value.voice.trim() : '';
    need(value.voice == null || (typeof value.voice === 'string' && voice.length <= 80 && !/[\x00-\x1f/\\]/.test(voice)), '音色名称无效或过长');
    return withBackups({ method: 'local-engine', engine: value.engine, ...(voice ? { voice } : {}) });
  }
  // Custom local or remote HTTP endpoint (e.g. local ComfyUI or OpenAI-compatible bridge).
  if (value.method === 'http-endpoint') {
    need(FALLBACK_STEPS.includes(capability), `${capabilities[capability].label}不支持自定义 HTTP 端点`);
    need(typeof value.url === 'string' && value.url.trim().length > 0 && value.url.length <= 500, '须提供有效的 http/https 端点 url');
    let parsed;
    try { parsed = new URL(value.url.trim()); } catch { need(false, '端点 url 格式无效'); }
    need(['http:', 'https:'].includes(parsed.protocol), '端点 url 须为 http 或 https');
    const isLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
    const location = value.location ? pickEnum(value.location, ['local', 'cloud'], 'location', invalid => { throw new ProjectError('INVALID', invalid); }) : (isLoopback ? 'local' : 'cloud');
    const preset = value.preset ? (['comfyui', 'openai-compat'].includes(value.preset) ? value.preset : (() => { need(false, 'preset 须为 comfyui 或 openai-compat'); })()) : 'openai-compat';
    const model = value.model != null && String(value.model).trim() ? short(String(value.model).trim(), 120) : null;
    return withBackups({ method: 'http-endpoint', url: parsed.toString(), preset, location, ...(model ? { model } : {}) });
  }
  need(value.method === 'host-model', 'method 须为 host-model、local-engine、http-endpoint、host-evidence 或 manual');
  need(typeof value.host === 'string' && /^[\w.-]{1,64}$/.test(value.host), '须指定提供该模型的宿主');
  need(typeof value.modelId === 'string' && value.modelId && value.modelId.length <= 256, '须指定 modelId');
  need(typeof value.providerId === 'string' && value.providerId && value.providerId.length <= 128, '须同时指定 providerId');
  return withBackups({ method: 'host-model', host: value.host, modelId: value.modelId, providerId: value.providerId });
}

export const providerKey = route => `${route.host}:${route.providerId}`;

function describe(capability, route, model) {
  if (capability === 'agent') return route.host;
  if (route.method === 'agent-mcp') {
    const tags = [
      route.modelHint || route.capabilityId,
      route.qualityTier,
      route.nativeAudio === true ? '原生配音' : route.nativeAudio === false ? '无声画面' : null
    ].filter(Boolean);
    return `当前 Agent → MCP ${route.server}${tags.length ? '（' + tags.join(' · ') + '）' : ''} → 云端生成`;
  }
  if (route.method === 'manual') return manual[capability];
  if (route.method === 'host-evidence') return '当前 Agent → 本机读片核验（host-evidence）→ 不外发';
  if (route.method === 'agent-auto') {
    const policyTag = route.tierPolicy === 'quality_first' ? '高推理优先' : route.tierPolicy === 'cost_first' ? '轻量低耗优先' : '按模态与镜头风险三级自主选模';
    return `宿主 Agent 平台隔离感知（agent-auto · ${policyTag}）`;
  }
  if (route.method === 'agent-route') {
    const tags = [route.label || route.modelId, route.effort && `effort=${route.effort}`, route.fast && 'fast'].filter(Boolean);
    return `宿主 Agent 平台隔离感知 → ${tags.join(' · ')}`;
  }
  if (route.method === 'local-engine') {
    const labelMap = {
      kokoro: 'Kokoro 本机神经语音',
      'macos-say': 'macOS 系统语音',
      'edge-tts': 'edge-tts 本地语音',
      'windows-sapi': 'Windows 系统语音'
    };
    return `本机 → ${labelMap[route.engine] ?? route.engine}${route.voice ? '（' + route.voice + '）' : ''} → ${route.engine === 'edge-tts' ? '微软语音合成' : '不外发'}`;
  }
  if (route.method === 'http-endpoint') {
    return `HTTP 端点（${route.preset ?? 'openai-compat'}）→ ${route.model ?? new URL(route.url).host} → ${locationName[route.location ?? 'unknown']}`;
  }
  const name = model?.name ?? route.modelId;
  return `${route.host} → ${name} → ${locationName[model?.location ?? 'unknown']}`;
}

// Which video model families advice may name for this project. It reads the
// same route and catalogs as resolve(), so a suggestion never points outside
// what a real call could use.
//   families: array → rank only inside it (an empty array means the catalog is known and empty)
//   families: null  → catalog not verified; callers keep the current route and offer no switch
// A missing MCP capability list is "not verified", never "nothing available".
export function videoFamilyScope({ resolved, catalogs = {}, mcpCatalogs = {}, grants = null, localOnly = false, ratio = null, familyOf }) {
  const route = resolved?.route ?? null;
  const current = resolved ? familyOf(resolved) : null;
  if (!resolved?.ok || !route) return { families: null, current, locked: false, note: '出片路线尚未就绪' };
  const allowed = provider => !localOnly && (grants == null || grants.some(g => g.capability === 'video' && g.provider === provider));
  const fits = m => !ratio || !Array.isArray(m.supportedRatios) || !m.supportedRatios.length || m.supportedRatios.includes(ratio);
  const mcpFamilies = server => {
    const list = mcpCatalogs?.[server]?.video;
    if (!Array.isArray(list)) return null;
    return list.filter(fits).map(m => familyOf({ route: { capabilityId: m.id, modelHint: [m.modelHint, m.label].filter(Boolean).join(' ') } }));
  };
  const hostFamilies = host => {
    const entry = catalogs?.[host]?.video;
    if (!entry) return null;
    return entry.models
      .filter(m => m.location === 'local' || allowed(providerKey({ host, providerId: m.providerId })))
      .map(m => familyOf({ route: { modelId: m.id, modelHint: m.name } }));
  };
  // A model chosen in this work's own settings is a lock. A workspace default
  // or a bare MCP server still leaves the rest of that catalog selectable per call.
  const specific = route.method === 'host-model' || route.method === 'http-endpoint' ||
    (route.method === 'agent-mcp' && Boolean(route.capabilityId || route.modelHint));
  const locked = specific && ['project', 'task'].includes(resolved.source);
  let found = null, note = null;
  if (locked || route.method === 'http-endpoint') {
    found = current ? [current] : null;
    note = locked ? '本作品已指定出片模型' : '当前端点只提供一个模型';
  } else if (route.method === 'agent-mcp') {
    found = mcpFamilies(route.server);
    note = found ? `MCP ${route.server} 已同步的能力清单` : `MCP ${route.server} 还没有同步能力清单`;
  } else if (route.method === 'host-model') {
    found = hostFamilies(route.host);
    note = `${route.host} 最近上报的模型目录`;
  } else {
    note = '当前出片方式没有模型目录';
  }
  if (!found) return { families: null, current, locked, note };
  // Configured backups are also callable when the primary is unavailable.
  for (const b of locked ? [] : route.backups ?? []) {
    if (b?.method === 'host-model' && catalogs?.[b.host]?.video?.models.some(m => m.id === b.modelId && m.providerId === b.providerId))
      found.push(familyOf({ route: b }));
    else if (b?.method === 'agent-mcp' && (b.capabilityId || b.modelHint) && allowed('mcp:' + b.server))
      found.push(familyOf({ route: b }));
  }
  const unrated = found.filter(f => !f).length;
  return { families: [...new Set(found.filter(Boolean))], current, locked, note, ...(unrated ? { unrated } : {}) };
}

// Resolve one capability for one project. Returns { ok:true, ... } or a structured blocking reason
// with the setting entry to fix it. Never falls back silently to another tool.
export function resolve({ capability, override, project, workspace, catalogs, mcpCatalogs = {}, hosts, grants, localOnly = false, caller, taskId, snapshot, fallback = DEFAULT_FALLBACK }) {
  need(Object.hasOwn(capabilities, capability), '未知的环节：' + capability);
  const label = capabilities[capability].label;
  const settings = {
    cindy: 'Cindy → 插件 → OpenBacklot 开放片场 → 设置',
    workbench: '工作台 → Agent 与媒体工具',
    project: '工作台 → 项目设置 → 材料去向'
  };
  let route = null, source = null;
  const blocked = (routeObj, sourceObj, code, reason, nextStep, extra = {}) => ({
    ok: false, capability, label, code, reason, nextStep, settings, route: routeObj, source: sourceObj, ...(taskId ? { taskId } : {}), ...extra
  });

  const needsPermission = provider => localOnly || (grants != null &&
    !grants.some(g => g.capability === capability && g.provider === provider));
  function privacyBlock(cand, source, provider, recipient, extra) {
    if (localOnly) return blocked(cand, source, 'PRIVACY_BLOCKED',
      '本作品已选择仅本机制作，不能把材料发送给 ' + recipient,
      '请导入已有素材，或明确同意关闭仅本机模式后再选择外部工具。', { ...extra, provider, localOnly: true });
    return blocked(cand, source, 'PRIVACY_BLOCKED',
      label + '需要将本作品的材料发给 ' + recipient + '，尚未授权',
      '在对话中说明材料和用途，用户同意后调用 manage_project(action="grant_routing", grants=' +
        JSON.stringify([{ capability, provider, allowed: true }]) + ', userConfirmation=用户原话, operationId=新操作编号)。',
      { ...extra, provider });
  }

  // A claimed task uses only its snapshot, including "nothing configured" and its fallback setting.
  if (snapshot) fallback = Object.hasOwn(snapshot, 'fallback') ? snapshot.fallback : fallback;
  if (override) { route = cleanChoice(capability, override); source = 'call'; }
  else if (snapshot) { if (snapshot[capability]) { route = snapshot[capability]; source = 'task'; } }
  else if (project[capability]) { route = project[capability].value; source = 'project'; }
  else if (workspace[capability]) { route = workspace[capability].value; source = 'workspace'; }
  if (!route && FALLBACK_STEPS.includes(capability) && fallback?.server) {
    route = { method: 'agent-mcp', server: fallback.server }; source = 'fallback';
  }

  function resolveCandidate(cand, candSource) {
    if (!cand) {
      const nextStep = `调用 open_workbench(tab="settings") 打开「${settings.workbench}」，或按用户的明确指示用 manage_project(action="set_routing") 设置“${label}”`;
      return blocked(cand, candSource, 'ROUTE_MISSING', `${label}尚未配置`, nextStep);
    }
    if (capability === 'agent') {
      const host = hosts.find(h => h.name === cand.host);
      if (!host) return blocked(cand, candSource, 'ROUTE_UNAVAILABLE', `指定的创作 Agent ${cand.host} 已撤销或未登记`, '在设置中另选创作 Agent');
      return { ok: true, capability, label, source: candSource, route: cand, chain: cand.host };
    }
    if (cand.method === 'manual') return { ok: true, capability, label, source: candSource, route: cand, chain: manual[capability] };
    if (cand.method === 'host-evidence') return { ok: true, capability, label, source: candSource, route: cand, method: 'host-evidence', localOnly: true, chain: describe(capability, cand) };
    if (cand.method === 'agent-auto' || cand.method === 'agent-route') {
      return {
        ok: true,
        capability,
        label,
        source: candSource,
        route: cand,
        method: cand.method,
        localOnly: true,
        chain: describe(capability, cand)
      };
    }
    if (cand.method === 'local-engine') {
      if (cand.engine === 'kokoro' && !kokoroVoiceCatalog().available) {
        return blocked(cand, candSource, 'ROUTE_UNAVAILABLE', '本机尚未安装 Kokoro 语音模型', '请先配置 Kokoro 本机语音模型，或在设置中为配音另选系统语音、edge-tts 或导入录音');
      }
      if (cand.engine === 'macos-say' && process.platform !== 'darwin') {
        return blocked(cand, candSource, 'ROUTE_UNAVAILABLE', 'macOS 系统语音只在 macOS 上可用', '在设置中为配音另选工具或 edge-tts，或导入录音');
      }
      if (cand.engine === 'windows-sapi' && process.platform !== 'win32') {
        return blocked(cand, candSource, 'ROUTE_UNAVAILABLE', 'Windows SAPI 只在 Windows 上可用', '在设置中为配音另选工具或 edge-tts');
      }
      return { ok: true, capability, label, source: candSource, route: cand, chain: describe(capability, cand),
        call: { kind: 'local-engine', engine: cand.engine, ...(cand.voice ? { voice: cand.voice } : {}), tool: 'synthesize_voice', note: `由 OpenBacklot 在本机执行：调用 synthesize_voice（episode、shot，可选 voice）` } };
    }
    if (cand.method === 'http-endpoint') {
      const hostTag = new URL(cand.url).host;
      const provider = 'http:' + hostTag;
      const external = cand.location !== 'local';
      const chain = describe(capability, cand);
      if (external && needsPermission(provider)) return privacyBlock(cand, candSource, provider, 'HTTP 端点 ' + hostTag, { chain });
      return {
        ok: true, capability, label, source: candSource, route: cand, chain,
        ...(external && grants === null ? { needsGrant: true } : {}),
        call: {
          kind: 'http-endpoint',
          preset: cand.preset ?? 'openai-compat',
          url: cand.url,
          ...(cand.model ? { model: cand.model } : {}),
          steps: [`按 ${cand.preset ?? 'openai-compat'} 协议向 ${cand.url} 提交${label}请求，拿到结果后调用 attach_media 交回`]
        }
      };
    }

    if (cand.method === 'agent-mcp') {
      const provider = 'mcp:' + cand.server;
      const chain = describe(capability, cand);
      if (needsPermission(provider)) return privacyBlock(cand, candSource, provider, 'MCP ' + cand.server + '（云端生成）', { chain });
      const modelLabel = cand.capabilityId || cand.modelHint || null;
      const specNotes = [
        modelLabel && `优先锁定模型/能力「${modelLabel}」`,
        cand.qualityTier && `画质档位 ${cand.qualityTier}`,
        cand.nativeAudio === true ? '优先开启原生对白/音频' : cand.nativeAudio === false ? '生成无声画面（后续外挂配音）' : null,
        cand.clipDuration === 'long' ? '优先长段（8–15s+）' : cand.clipDuration === 'short' ? '优先单镜短段（4–5s）' : null
      ].filter(Boolean);
      const hasCachedMcp = Boolean(mcpCatalogs?.[cand.server]?.[capability]?.length);
      const call = {
        kind: 'agent-mcp', server: cand.server,
        ...(cand.capabilityId ? { preferredCapability: cand.capabilityId } : {}),
        ...(cand.modelHint ? { modelHint: cand.modelHint } : {}),
        ...(cand.qualityTier ? { qualityTier: cand.qualityTier } : {}),
        ...(typeof cand.nativeAudio === 'boolean' ? { nativeAudio: cand.nativeAudio } : {}),
        ...(cand.clipDuration ? { clipDuration: cand.clipDuration } : {}),
        ...(cand.server === 'mivo-tool' ? {
          mediaType: mivoMedia[capability],
          steps: [
            `discover_capabilities：找 mediaType=${mivoMedia[capability]} 的能力` + (specNotes.length ? `；必须按用户配置：${specNotes.join('，')}` : '，按用户要求选一项') + (hasCachedMcp ? '' : '；若工作台下拉还未缓存真实清单，可顺便调 get_routing(mcpServer="mivo-tool", mcpCapabilities=...) 同步'),
            'get_capability：读该能力的参数与限制',
            'invoke_capability：提交生成（付费），记下返回的 jobId',
            'wait_result / poll_result：视频或异步长任务优先调 wait_result(jobId, workspaceDir, maxWaitSeconds=360, autoDownload=true) 在插件内部等待至终态并下载，严禁在重上下文主会话反复短调 poll_result 或每 5 分钟定时唤醒；仅即时探活或排障按原 jobId 调 poll_result，结果未知时只查询，不重新提交'
          ]
        } : { steps: [`使用会话中 MCP ${cand.server} 提供的生成工具` + (specNotes.length ? `（${specNotes.join('，')}）` : '')] }),
        ifMissing: `如果当前会话没有 MCP ${cand.server}，暂停这一步，请用户在宿主中接入它，或在“Agent 与媒体工具”为${label}选择模型`
      };
      return { ok: true, capability, label, source: candSource, route: cand, chain, call, ...(grants === null ? { needsGrant: true } : {}) };
    }

    const host = hosts.find(h => h.name === cand.host);
    if (!host) return blocked(cand, candSource, 'ROUTE_UNAVAILABLE', `提供${label}的宿主 ${cand.host} 已撤销或未登记`, '重新启用该宿主或在设置中另选');
    const entry = catalogs[cand.host]?.[capability];
    if (!entry) {
      const nextStep = cand.host === 'cindy'
        ? `打开 ${settings.cindy} 刷新模型目录后重试`
        : `请宿主 ${cand.host} 上报模型目录，或在 ${settings.workbench} 另选工具`;
      return blocked(cand, candSource, 'ROUTE_UNVERIFIED', `${cand.host} 还没有上报${label}模型目录`, nextStep);
    }
    const model = entry.models.find(m => m.id === cand.modelId && m.providerId === cand.providerId);
    if (!model) {
      return blocked(cand, candSource, 'ROUTE_UNAVAILABLE', `已选的 ${cand.modelId} 不在 ${cand.host} 最近上报的${label}模型目录中（${entry.reported}）`,
        '在设置中另选模型，或在宿主中恢复该模型连接');
    }
    const external = model.location !== 'local';
    if (external && needsPermission(providerKey(cand))) return privacyBlock(cand, candSource, providerKey(cand),
      model.name + '（' + locationName[model.location] + '）', { model, chain: describe(capability, cand, model) });
    if (caller?.kind === 'host' && caller.actor !== 'agent:' + cand.host) {
      return blocked(cand, candSource, 'ROUTE_OTHER_HOST', `${label}已指定由 ${cand.host} 调用`, `回到 ${cand.host} 的会话继续这一步`);
    }
    const call = cand.host === 'cindy' && capabilities[capability].operation
      ? { tool: 'mcp__cindy__media', action: 'prepare', capability: capabilities[capability].operation, model_id: cand.modelId, provider_id: cand.providerId }
      : null;
    return { ok: true, capability, label, source: candSource, route: cand, model, chain: describe(capability, cand, model),
      ...(external && grants === null ? { needsGrant: true } : {}), ...(call ? { call } : {}) };
  }

  // Not choosing a writing Agent is a valid choice: any online host may claim.
  if (!route && capability === 'agent') return { ok: true, capability, label, source: null, route: null, chain: '任一在线宿主' };
  const primary = resolveCandidate(route, source);
  if (primary.ok || !['ROUTE_UNAVAILABLE', 'ROUTE_UNVERIFIED', 'ROUTE_OTHER_HOST'].includes(primary.code)) return primary;

  const candidates = (route?.backups ?? []).map(b => [b, 'backup']);
  if (fallback?.onUnavailable && fallback?.server && FALLBACK_STEPS.includes(capability) && !(route?.method === 'agent-mcp' && route?.server === fallback.server)) {
    candidates.push([{ method: 'agent-mcp', server: fallback.server }, 'fallback']);
  }
  for (const [alt, altSource] of candidates) {
    const res = resolveCandidate(alt, altSource);
    if (res.ok) return { ...res, fallbackFrom: primary.reason };
  }
  return primary;
}
