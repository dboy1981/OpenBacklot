// One loopback service: the web workbench over same-origin HTTP, hosts over MCP.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUseCases } from './usecases.js';
import { handleMcp } from './mcp.js';
import { openWorkspace } from './workspace.js';
import { APP_VERSION } from '../../packages/project/version.js';

const staticRoot = fileURLToPath(new URL('../workbench/', import.meta.url));
const staticFiles = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/production-labels.js': ['production-labels.js', 'text/javascript; charset=utf-8'],
  '/production-progress.js': ['production-progress.js', 'text/javascript; charset=utf-8'],
  '/service-labels.js': ['service-labels.js', 'text/javascript; charset=utf-8'],
  '/i18n.js': ['i18n.js', 'text/javascript; charset=utf-8'],
  ...Object.fromEntries(['zh-TW', 'en', 'ja', 'ko'].map(lang =>
    ['/locales/' + lang + '.json', ['locales/' + lang + '.json', 'application/json; charset=utf-8']])),
  '/edit-lyrics.js': ['edit-lyrics.js', 'text/javascript; charset=utf-8'],
  '/lyric-motion.js': ['lyric-motion.js', 'text/javascript; charset=utf-8'],
  '/caption-motion.js': ['../../packages/media/caption-motion.js', 'text/javascript; charset=utf-8'],
  '/motion-composer.js': ['motion-composer.js', 'text/javascript; charset=utf-8'],
  '/motion-composer.css': ['motion-composer.css', 'text/css; charset=utf-8'],
  '/motion-preview.js': ['motion-preview.js', 'text/javascript; charset=utf-8'],
  '/web-motion-schema.js': ['../../packages/media/web-motion-schema.js', 'text/javascript; charset=utf-8'],
  '/packages/media/brand-motion.js': ['../../packages/media/brand-motion.js', 'text/javascript; charset=utf-8'],
  '/packages/media/knowledge-stage.js': ['../../packages/media/knowledge-stage.js', 'text/javascript; charset=utf-8'],
  '/packages/media/lottie.js': ['../../packages/media/lottie.js', 'text/javascript; charset=utf-8'],
  '/packages/media/web-motion-templates.js': ['../../packages/media/web-motion-templates.js', 'text/javascript; charset=utf-8'],
  '/edit-motion-panel.js': ['edit-motion-panel.js', 'text/javascript; charset=utf-8'],
  '/edit-mv-ad.js': ['edit-mv-ad.js', 'text/javascript; charset=utf-8'],
  '/edit-asset-library.js': ['edit-asset-library.js', 'text/javascript; charset=utf-8'],
  '/library-suggest.js': ['library-suggest.js', 'text/javascript; charset=utf-8'],
  '/library-preview.js': ['library-preview.js', 'text/javascript; charset=utf-8'],
  '/library-grid.js': ['library-grid.js', 'text/javascript; charset=utf-8'],
  '/engine-setup.js': ['engine-setup.js', 'text/javascript; charset=utf-8'],
  '/edit-script.js': ['edit-script.js', 'text/javascript; charset=utf-8'],
  '/edit-picture.js': ['edit-picture.js', 'text/javascript; charset=utf-8'],
  '/edit-repair.js': ['edit-repair.js', 'text/javascript; charset=utf-8'],
  '/edit-tools.js': ['edit-tools.js', 'text/javascript; charset=utf-8'],
  '/stage-layer-model.js': ['stage-layer-model.js', 'text/javascript; charset=utf-8'],
  '/keyframes.js': ['../../packages/media/keyframes.js', 'text/javascript; charset=utf-8'],
  '/speed-ramp.js': ['../../packages/media/speed-ramp.js', 'text/javascript; charset=utf-8'],
  '/stage-preview-fx.js': ['stage-preview-fx.js', 'text/javascript; charset=utf-8'],
  '/brand-layout.js': ['../../packages/media/brand-layout.js', 'text/javascript; charset=utf-8'],
  '/motion-monitor.js': ['motion-monitor.js', 'text/javascript; charset=utf-8'],
  '/stage-layers.js': ['stage-layers.js', 'text/javascript; charset=utf-8'],
  '/edit-project.js': ['edit-project.js', 'text/javascript; charset=utf-8'],
  '/studio-panels.js': ['studio-panels.js', 'text/javascript; charset=utf-8'],
  '/studio-timeline.js': ['studio-timeline.js', 'text/javascript; charset=utf-8'],
  '/studio-drama.js': ['studio-drama.js', 'text/javascript; charset=utf-8'],
  '/studio-view.js': ['studio-view.js', 'text/javascript; charset=utf-8'],
  '/dom.js': ['dom.js', 'text/javascript; charset=utf-8'],
  '/stage-direction-panel.js': ['stage-direction-panel.js', 'text/javascript; charset=utf-8'],
  '/stage-direction.js': ['../../packages/production/stage-direction.js', 'text/javascript; charset=utf-8'],
  '/mask-tracker.js': ['mask-tracker.js', 'text/javascript; charset=utf-8'],
  '/director-pilot.js': ['director-pilot.js', 'text/javascript; charset=utf-8'],
  '/director-advisor.js': ['director-advisor.js', 'text/javascript; charset=utf-8'],
  '/episode-direction.js': ['episode-direction.js', 'text/javascript; charset=utf-8'],
  '/stage-math.js': ['../../packages/production/stage-math.js', 'text/javascript; charset=utf-8'],
  '/studio-drafts.js': ['studio-drafts.js', 'text/javascript; charset=utf-8'],
  '/episode-timeline.js': ['episode-timeline.js', 'text/javascript; charset=utf-8'],
  '/episode-edit-model.js': ['episode-edit-model.js', 'text/javascript; charset=utf-8'],
  '/director-studio-panes.js': ['director-studio-panes.js', 'text/javascript; charset=utf-8'],
  '/stage-editor.js': ['stage-editor.js', 'text/javascript; charset=utf-8'],
  '/media-panel.js': ['media-panel.js', 'text/javascript; charset=utf-8'],
  '/production-report.js': ['production-report.js', 'text/javascript; charset=utf-8'],
  '/production-floor.js': ['production-floor.js', 'text/javascript; charset=utf-8'],
  '/plan-view.js': ['plan-view.js', 'text/javascript; charset=utf-8'],
  '/settings-view.js': ['settings-view.js', 'text/javascript; charset=utf-8'],
  '/preset-drawer.js': ['preset-drawer.js', 'text/javascript; charset=utf-8'],
  '/lineage-graph.js': ['lineage-graph.js', 'text/javascript; charset=utf-8'],
  '/mention-picker.js': ['mention-picker.js', 'text/javascript; charset=utf-8'],
  '/guide-mode.js': ['guide-mode.js', 'text/javascript; charset=utf-8'],
  '/craft-trials.js': ['craft-trials.js', 'text/javascript; charset=utf-8'],
  '/delivery-view.js': ['delivery-view.js', 'text/javascript; charset=utf-8'],
  '/publish-panel.js': ['publish-panel.js', 'text/javascript; charset=utf-8'],
  '/publish-bridge': ['publish-bridge.html', 'text/html; charset=utf-8'],
  '/publish-bridge.js': ['publish-bridge.js', 'text/javascript; charset=utf-8'],
  '/score-panel.js': ['score-panel.js', 'text/javascript; charset=utf-8'],
  '/director-view.js': ['director-view.js', 'text/javascript; charset=utf-8'],
  '/import-wizard.js': ['import-wizard.js', 'text/javascript; charset=utf-8'],
  '/batch-upload.js': ['batch-upload.js', 'text/javascript; charset=utf-8'],
  '/kickoff-wizard.js': ['kickoff-wizard.js', 'text/javascript; charset=utf-8'],
  '/project-gallery.js': ['project-gallery.js', 'text/javascript; charset=utf-8'],
  '/posters.svg': ['posters.svg', 'image/svg+xml'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/manage.css': ['manage.css', 'text/css; charset=utf-8'],
  '/production-ui.css': ['production-ui.css', 'text/css; charset=utf-8'],
  '/studio.css': ['studio.css', 'text/css; charset=utf-8'],
  '/theme-boot.js': ['theme-boot.js', 'text/javascript; charset=utf-8'],
  '/backlot.svg': ['backlot.svg', 'image/svg+xml'],
  '/last-tram.svg': ['last-tram.svg', 'image/svg+xml'],
  '/next-door.svg': ['next-door.svg', 'image/svg+xml'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/favicon.ico': ['favicon.svg', 'image/svg+xml']
};
const statusOf = { PLAN_NOT_RUNNING: 409, PLAN_CURSOR: 409, PLAN_QUOTA: 409, COMPOSE_BLOCKED: 409, DISK_FULL: 507, TOOL_MISSING: 501, INVALID: 400, UNAUTHORIZED: 401, FORBIDDEN: 403, LEASE_INVALID: 403, NOT_FOUND: 404, PROJECT_MISSING: 404,
  CONFLICT: 409, OPERATION_REUSED: 409, TASK_TAKEN: 409, TASK_CLOSED: 409, LEASE_EXPIRED: 409,
  RESULT_UNKNOWN: 409, AUTONOMY_EXHAUSTED: 409, PREFLIGHT_FAILED: 409, ROUTE_MISSING: 409, ROUTE_UNVERIFIED: 409, ROUTE_UNAVAILABLE: 409, PRIVACY_BLOCKED: 409, ROUTE_OTHER_HOST: 409,
  UNAVAILABLE: 503, FETCH_FAILED: 502 };
const TICKET_TTL = 5 * 60_000;
const PUBLISH_BRIDGE_TTL = 15 * 60_000;
const PUBLISH_BRIDGE_MAX = 64;
const PUBLISH_BRIDGE_STATES = new Set(['pending', 'claimed', 'uploading', 'filled', 'ready_for_review', 'paused', 'published', 'error']);
const PUBLISH_COMPANION_DIR = fileURLToPath(new URL('../../extensions/publish-companion', import.meta.url));
const SESSION_TTL = 30 * 24 * 3600_000;

class HttpError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

async function readRaw(req, limit = 200 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError('INVALID', '上传文件过大（上限 200 MB）');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req, limit = 4 * 1024 * 1024) {
  const buf = await readRaw(req, limit);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); }
  catch { throw new HttpError('INVALID', '请求体不是有效的 JSON'); }
}

function send(res, status, body, headers = {}) {
  const data = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(data);
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0) out[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return out;
}

// Serve one registered media file; supports a single Range so <video> can seek.
function sendFile(req, res, { path: file, mime, size }, extraHeaders = {}) {
  const headers = { 'content-type': mime, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', ...extraHeaders };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    if (start < 0) start = 0;
    if (start >= size || end < start) { res.writeHead(416, { ...extraHeaders, 'content-range': `bytes */${size}` }); return res.end(); }
    end = Math.min(end, size - 1);
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'content-length': size });
  fs.createReadStream(file).pipe(res);
}

// “打开作品文件夹 / 显示当前版本”: the platform's file manager, never a shell.
function reveal(file, select) {
  if (process.platform === 'darwin') execFile('open', select ? ['-R', file] : [file], () => {});
  else if (process.platform === 'win32') execFile('explorer.exe', select ? ['/select,', file] : [file], () => {});
  else execFile('xdg-open', [select ? path.dirname(file) : file], () => {});
}

function ipPriority(name, address) {
  let score = 0;
  if (/^(en|eth|wlan|wl)\d*/i.test(name)) score += 100;
  else if (/^(bridge|utun|tun|tap|awdl|llw|vmnet|docker|veth)/i.test(name)) score -= 50;
  if (address.startsWith('192.168.')) score += 40;
  else if (address.startsWith('10.')) score += 30;
  else if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) score += 20;
  else if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address)) score += 10;
  return score;
}

/** Detect non-loopback local IPv4 addresses ordered with physical LAN interfaces first. */
export function detectLanIps(interfaces = os.networkInterfaces()) {
  const candidates = [];
  for (const [name, entries] of Object.entries(interfaces ?? {})) {
    for (const entry of entries ?? []) {
      if (!entry || entry.internal) continue;
      if (entry.family !== 'IPv4' && entry.family !== 4) continue;
      if (!entry.address || entry.address.startsWith('169.254.')) continue;
      candidates.push({ name, address: entry.address, score: ipPriority(name, entry.address) });
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name) || a.address.localeCompare(b.address));
  return [...new Set(candidates.map(c => c.address))];
}

export async function startService({
  home,
  port = 4870,
  lan = process.env.OPENBACKLOT_LAN === '1' || process.env.OPENBACKLOT_LAN === 'true',
  host = process.env.OPENBACKLOT_BIND || (lan ? '0.0.0.0' : '127.0.0.1'),
  publicOrigin = process.env.OPENBACKLOT_PUBLIC_ORIGIN || null,
  allowedHosts = [],
  lanIpsProvider = detectLanIps,
  adminKey = randomBytes(24).toString('base64url'),
  pollMs = 500,
  presenceMs,
  now,
  staleReserveMs,
  mediaHooks
} = {}) {
  const publicUrl = publicOrigin ? new URL(publicOrigin) : null;
  if (publicUrl && !['http:', 'https:'].includes(publicUrl.protocol)) {
    throw new HttpError('INVALID', 'publicOrigin 须为 http 或 https 地址');
  }
  const lanMode = Boolean(lan);
  const lanAccess = actualPort => {
    const portStr = String(actualPort);
    const dynamicHosts = [];
    const dynamicOrigins = [];
    if (lanMode) {
      for (const ip of lanIpsProvider()) {
        dynamicHosts.push(`${ip}:${portStr}`);
        dynamicOrigins.push(`http://${ip}:${portStr}`);
      }
    }
    const primaryRemote = publicUrl ? publicUrl.origin : (dynamicOrigins[0] ?? null);
    return { dynamicHosts, dynamicOrigins, primaryRemote };
  };
  const workspace = openWorkspace(home);
  const useCases = createUseCases(workspace, { presenceMs, now, staleReserveMs, mediaHooks });
  const tickets = new Map();   // ticket -> { expires, next }
  const publishBridgeTickets = new Map(); // ticket -> scoped single-pack handoff entry
  const streams = new Set();
  let origin = null;

  function resolveExtensionDir() {
    return fs.existsSync(path.join(PUBLISH_COMPANION_DIR, 'manifest.json')) ? PUBLISH_COMPANION_DIR : null;
  }

  function prunePublishBridgeTickets() {
    const t = Date.now();
    for (const [k, entry] of publishBridgeTickets) {
      if (entry.expires <= t) publishBridgeTickets.delete(k);
    }
    while (publishBridgeTickets.size >= PUBLISH_BRIDGE_MAX) {
      const oldest = publishBridgeTickets.keys().next().value;
      if (!oldest) break;
      publishBridgeTickets.delete(oldest);
    }
  }

  function mintPublishBridgeTicket({ projectId, packId, recordId = null } = {}) {
    const desc = useCases.publishBridgeDescriptor({ projectId, packId, recordId });
    prunePublishBridgeTickets();
    const t = Date.now();
    const ticket = 'obpb_' + randomBytes(24).toString('base64url');
    const entry = {
      ticket,
      ...desc,
      status: 'pending',
      statusNote: null,
      filledFields: [],
      missingFields: [],
      createdAt: t,
      updatedAt: t,
      expires: t + PUBLISH_BRIDGE_TTL
    };
    publishBridgeTickets.set(ticket, entry);
    const extDir = resolveExtensionDir();
    return {
      ticket,
      bridgeUrl: `${origin}/publish-bridge?ticket=${ticket}`,
      serviceUrl: origin,
      packId: desc.packId,
      recordId: desc.recordId,
      platform: desc.platform,
      platformName: desc.platformName,
      creatorUrl: desc.creatorUrl,
      expiresInSeconds: PUBLISH_BRIDGE_TTL / 1000,
      ...(extDir ? { extensionDir: extDir } : {}),
      note: '在已安装 OB 浏览器发布助手扩展的 Chrome / Edge 中打开 bridgeUrl，即可在用户日常登录态下自动注入视频、封面与表单（绝不自动点击最终发布）。'
    };
  }

  function checkPublishBridgeOrigin(req, { requireExtensionHeader = false } = {}) {
    const reqOrigin = String(req.headers.origin || '').trim();
    const actualPort = new URL(origin).port;
    const localOrigins = new Set([origin, `http://127.0.0.1:${actualPort}`, `http://localhost:${actualPort}`]);
    const isExtOrigin = /^(chrome-extension|moz-extension|extension):\/\/[a-zA-Z0-9._-]+$/i.test(reqOrigin);
    if (reqOrigin) {
      if (!isExtOrigin && !localOrigins.has(reqOrigin)) {
        throw new HttpError('FORBIDDEN', '仅允许本机工作台或已安装的 OB 浏览器发布助手扩展访问桥接接口');
      }
    } else if (req.headers['sec-fetch-site'] === 'cross-site') {
      throw new HttpError('FORBIDDEN', '拒绝跨站访问发布助手桥接接口');
    }
    if (requireExtensionHeader && req.headers['x-openbacklot-extension'] !== '1') {
      throw new HttpError('FORBIDDEN', '缺少扩展标识请求头');
    }
    if (isExtOrigin) {
      return {
        'access-control-allow-origin': reqOrigin,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type, range, x-openbacklot-extension',
        'access-control-expose-headers': 'content-length, content-range, accept-ranges',
        vary: 'Origin'
      };
    }
    return {};
  }

  function getPublishBridgeEntry(rawTicket) {
    prunePublishBridgeTickets();
    const ticket = String(rawTicket || '').trim();
    if (!/^obpb_[A-Za-z0-9_-]{16,80}$/.test(ticket)) throw new HttpError('NOT_FOUND', '发布桥接票据无效或已过期');
    const entry = publishBridgeTickets.get(ticket);
    if (!entry || entry.expires <= Date.now()) {
      publishBridgeTickets.delete(ticket);
      throw new HttpError('NOT_FOUND', '发布桥接票据无效或已过期，请从 OB 重新生成');
    }
    return entry;
  }
  // Cookies are shared by every port on 127.0.0.1; name the session after this service's port so two services never log each other out.
  const cookieName = () => 'ob_session_' + new URL(origin).port;

  function mintTicket({ projectId, episode, type, versionId, tab, localOnly, scope = 'full', internal = false } = {}) {
    if (projectId != null) useCases.getProject({ projectId });
    const ticketScope = scope === 'review_only' ? 'review_only' : 'full';
    if (scope != null && !['full', 'review_only'].includes(scope)) throw new HttpError('INVALID', 'scope 须为 full 或 review_only');
    const now = Date.now();
    for (const [key, entry] of tickets) {
      if (entry.expires >= now) break;
      tickets.delete(key);
    }
    const ticket = randomBytes(24).toString('base64url');
    const next = new URLSearchParams();
    if (projectId) next.set('project', projectId);
    else if (ticketScope === 'full' && tab === 'settings') next.set('view', 'routing');
    if (projectId && ticketScope === 'full' && ['settings','import','kickoff'].includes(tab)) next.set('tab', tab);
    if (versionId != null) {
      useCases.resultCard({ projectId, type, versionId });
      next.set('type', type); next.set('version', versionId);
    }
    if (episode != null) next.set('episode', String(Number(episode)));
    tickets.set(ticket, { expires: Date.now() + TICKET_TTL, next: next.toString(), scope: ticketScope, ...(internal ? { internal: true } : {}) });
    const { primaryRemote } = lanAccess(new URL(origin).port);
    const includeRemote = Boolean(primaryRemote && !localOnly);
    return {
      url: `${origin}/?ticket=${ticket}`,
      ...(includeRemote ? { remoteUrl: `${primaryRemote}/?ticket=${ticket}` } : {}),
      ...(ticketScope !== 'full' ? { scope: ticketScope } : {}),
      expiresInSeconds: TICKET_TTL / 1000,
      sessionTtlDays: Math.round(SESSION_TTL / 86400_000),
      note: ticketScope === 'review_only'
        ? '一次性只读审片链接（仅可看片与添加批注），打开后失效'
        : (includeRemote ? '一次性链接（含局域网访问地址），登录后 30 天免重复验证' : '一次性本机链接，登录后 30 天免重复验证')
    };
  }

  function caller(req) {
    const auth = req.headers.authorization ?? '';
    if (auth.startsWith('Bearer ')) {
      const token = auth.slice(7).trim();
      if (same(token, adminKey)) return { kind: 'admin', actor: 'launcher', canApprove: false };
      const host = workspace.verifyHost(token);
      if (!host) throw new HttpError('UNAUTHORIZED', '宿主凭据无效或已撤销');
      const who = { kind: 'host', actor: 'agent:' + host, canApprove: false };
      useCases.seen(who);
      return who;
    }
    // Any OpenBacklot session cookie this service issued counts, so a restart on another port keeps the page signed in.
    const matchedSession = Object.entries(cookies(req))
      .filter(([k]) => k.startsWith('ob_session'))
      .map(([, v]) => workspace.sessionInfo(v))
      .find(Boolean);
    if (matchedSession) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        // Cookie writes must come from our own page (local or configured remote origin).
        const { dynamicOrigins } = lanAccess(new URL(origin).port);
        const allowedOrigins = new Set([origin, ...(publicUrl ? [publicUrl.origin] : []), ...dynamicOrigins]);
        if (!allowedOrigins.has(req.headers.origin) && req.headers['sec-fetch-site'] !== 'same-origin') {
          throw new HttpError('FORBIDDEN', '拒绝跨站请求');
        }
      }
      if (matchedSession.scope === 'review_only') {
        return { kind: 'user', actor: 'user:reviewer', canApprove: false, reviewOnly: true };
      }
      return { kind: 'user', actor: 'user:web', canApprove: true };
    }
    throw new HttpError('UNAUTHORIZED', '请使用 openbacklot web 或宿主给出的一次性链接打开工作台');
  }

  function streamEvents(req, res, url, who) {
    const projectId = decodeURIComponent(url.pathname.split('/')[3]);
    const rawAfter = req.headers['last-event-id'] ?? url.searchParams.get('after');
    useCases.getProject({ projectId }, who);
    let after = rawAfter === 'latest' ? useCases.latestEventSeq(projectId) : Number(rawAfter ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) after = 0;
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(rawAfter === 'latest' && after > 0
      ? `retry: 2000\nid: ${after}\nevent: ready\ndata: ${JSON.stringify({ seq: after })}\n\n`
      : 'retry: 2000\n\n');
    // A workbench page names itself so hosts can ask it to show something (show_review / show_compare / focus).
    const pageId = url.searchParams.get('page');
    const unbind = who.kind === 'user' && pageId && /^[\w-]{8,64}$/.test(pageId)
      ? useCases.uiBind(projectId, pageId, command => res.write(`event: command\ndata: ${JSON.stringify(command)}\n\n`)) : () => {};
    const pump = () => {
      try {
        for (const event of useCases.events({ projectId, after })) {
          after = event.seq;
          res.write(`id: ${event.seq}\nevent: change\ndata: ${JSON.stringify(event)}\n\n`);
        }
      } catch (error) {
        res.write(`event: failure\ndata: ${JSON.stringify({ message: error.message })}\n\n`);
      }
    };
    pump();
    const timer = setInterval(pump, pollMs);
    const stream = { res, timer };
    streams.add(stream);
    req.on('close', () => { clearInterval(timer); streams.delete(stream); unbind(); });
  }

  async function route(req, res) {
    const url = new URL(req.url, origin);
    const actualPort = new URL(origin).port;
    const { dynamicHosts } = lanAccess(actualPort);
    const validHosts = new Set([
      new URL(origin).host,
      'localhost:' + actualPort,
      '127.0.0.1:' + actualPort,
      ...(publicUrl ? [publicUrl.host] : []),
      ...dynamicHosts,
      ...(Array.isArray(allowedHosts) ? allowedHosts : [])
    ]);
    if (!validHosts.has(req.headers.host)) throw new HttpError('FORBIDDEN', '仅接受本机或已授权远程地址访问');
    const { pathname } = url;

    if (req.method === 'GET' && pathname === '/api/health') return send(res, 200, { ok: true, name: 'openbacklot', version: APP_VERSION, pid: process.pid });

    if (req.method === 'GET' && Object.hasOwn(staticFiles, pathname)) {
      const ticket = url.searchParams.get('ticket');
      if (pathname === '/' && ticket) {
        const entry = tickets.get(ticket);
        tickets.delete(ticket);
        if (!entry || entry.expires < Date.now()) {
          res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
          return res.end('链接已失效。请重新运行 openbacklot web，或让宿主重新生成链接。');
        }
        const session = workspace.createSession(SESSION_TTL, { scope: entry.scope, ...(entry.internal ? { internal: true } : {}) });
        const sameSite = (publicUrl || lanMode) ? 'Lax' : 'Strict';
        res.writeHead(303, {
          location: '/' + (entry.next ? '?' + entry.next : ''),
          'set-cookie': `${cookieName()}=${session}; HttpOnly; SameSite=${sameSite}; Path=/; Max-Age=${SESSION_TTL / 1000}`,
          'cache-control': 'no-store'
        });
        return res.end();
      }
      const [file, type] = staticFiles[pathname];
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store',
        'content-security-policy': "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; frame-ancestors 'none'",
        'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
      return res.end(fs.readFileSync(path.join(staticRoot, file)));
    }

    if (pathname === '/mcp') {
      if (req.method !== 'POST') return send(res, 405, { error: { code: 'METHOD', message: '仅支持 POST' } }, { allow: 'POST' });
      const who = caller(req);
      if (who.kind !== 'host') throw new HttpError('FORBIDDEN', 'MCP 仅接受宿主凭据');
      const message = await readJson(req);
      const reply = await handleMcp(message, { useCases, caller: who, workbenchLink: mintTicket, publishBridge: mintPublishBridgeTicket });
      if (!reply) { res.writeHead(202); return res.end(); }
      return send(res, 200, reply);
    }

    // Scoped single-pack publish companion bridge (no full session/cookie access; loopback + extension origin only).
    if (pathname.startsWith('/api/publish-bridge/')) {
      const bParts = pathname.slice('/api/publish-bridge/'.length).split('/').map(decodeURIComponent);
      if (req.method === 'OPTIONS') {
        const corsHeaders = checkPublishBridgeOrigin(req);
        res.writeHead(204, corsHeaders);
        return res.end();
      }
      if (req.method === 'GET' && bParts.length === 1 && bParts[0] === 'pending') {
        const corsHeaders = checkPublishBridgeOrigin(req, { requireExtensionHeader: true });
        prunePublishBridgeTickets();
        const jobs = [...publishBridgeTickets.values()].map(e => ({
          ticket: e.ticket,
          projectId: e.projectId,
          projectTitle: e.projectTitle,
          packId: e.packId,
          recordId: e.recordId,
          platform: e.platform,
          platformName: e.platformName,
          platformEnName: e.platformEnName,
          creatorUrl: e.creatorUrl,
          title: e.title,
          videoFilename: e.videoFilename,
          videoSize: e.videoSize,
          hasCover: e.hasCover,
          coverFilename: e.coverFilename,
          status: e.status,
          statusNote: e.statusNote,
          filledFields: e.filledFields,
          missingFields: e.missingFields,
          createdAt: e.createdAt,
          updatedAt: e.updatedAt,
          expiresAt: e.expires
        })).sort((a, b) => b.createdAt - a.createdAt);
        return send(res, 200, {
          ok: true,
          version: APP_VERSION,
          serviceUrl: origin,
          extensionDir: resolveExtensionDir(),
          jobs
        }, corsHeaders);
      }
      const corsHeaders = checkPublishBridgeOrigin(req);
      if (bParts.length === 2 && bParts[1] === 'meta' && req.method === 'GET') {
        const entry = getPublishBridgeEntry(bParts[0]);
        return send(res, 200, {
          ok: true,
          ticket: entry.ticket,
          projectId: entry.projectId,
          projectTitle: entry.projectTitle,
          packId: entry.packId,
          recordId: entry.recordId,
          episode: entry.episode,
          platform: entry.platform,
          platformName: entry.platformName,
          platformEnName: entry.platformEnName,
          creatorUrl: entry.creatorUrl,
          title: entry.title,
          body: entry.body,
          packedBody: entry.packedBody,
          tags: entry.tags,
          aiDisclosure: entry.aiDisclosure,
          videoFilename: entry.videoFilename,
          videoSize: entry.videoSize,
          hasCover: entry.hasCover,
          coverFilename: entry.coverFilename,
          coverSize: entry.coverSize,
          hasSubtitle: entry.hasSubtitle,
          subtitleFilename: entry.subtitleFilename,
          formGuide: entry.formGuide,
          status: entry.status,
          statusNote: entry.statusNote,
          filledFields: entry.filledFields,
          missingFields: entry.missingFields,
          expiresAt: entry.expires,
          extensionDir: resolveExtensionDir()
        }, corsHeaders);
      }
      if (bParts.length === 3 && bParts[1] === 'file' && req.method === 'GET') {
        const entry = getPublishBridgeEntry(bParts[0]);
        const kind = bParts[2];
        if (!['video', 'cover', 'subtitle'].includes(kind)) {
          throw new HttpError('INVALID', '桥接文件类型仅支持 video / cover / subtitle');
        }
        const file = useCases.publishPackFile({ projectId: entry.projectId, packId: entry.packId, kind });
        return sendFile(req, res, file, { ...corsHeaders, 'cache-control': 'no-store' });
      }
      if (bParts.length === 2 && bParts[1] === 'status' && req.method === 'POST') {
        const entry = getPublishBridgeEntry(bParts[0]);
        const patch = await readJson(req, 256 * 1024);
        if (patch.status != null) {
          if (!PUBLISH_BRIDGE_STATES.has(String(patch.status))) {
            throw new HttpError('INVALID', '无效的桥接状态：' + patch.status);
          }
          entry.status = String(patch.status);
        }
        if (patch.statusNote !== undefined) entry.statusNote = patch.statusNote ? String(patch.statusNote).slice(0, 500) : null;
        if (Array.isArray(patch.filledFields)) entry.filledFields = patch.filledFields.slice(0, 20).map(s => String(s).slice(0, 60));
        if (Array.isArray(patch.missingFields)) entry.missingFields = patch.missingFields.slice(0, 20).map(s => String(s).slice(0, 60));
        entry.updatedAt = Date.now();
        let recorded = null;
        if (patch.action === 'record_published' && patch.workUrl && entry.recordId) {
          recorded = useCases.recordPublish({
            projectId: entry.projectId,
            recordId: entry.recordId,
            state: 'published',
            workUrl: String(patch.workUrl).trim()
          }, { kind: 'user', actor: 'user:publish-companion' });
          entry.status = 'published';
        }
        return send(res, 200, {
          ok: true,
          status: entry.status,
          statusNote: entry.statusNote,
          filledFields: entry.filledFields,
          missingFields: entry.missingFields,
          updatedAt: entry.updatedAt,
          ...(recorded ? { record: recorded.record } : {})
        }, corsHeaders);
      }
      if (bParts.length === 2 && bParts[1] === 'revoke' && req.method === 'POST') {
        const entry = getPublishBridgeEntry(bParts[0]);
        publishBridgeTickets.delete(entry.ticket);
        return send(res, 200, { ok: true, revoked: true }, corsHeaders);
      }
      throw new HttpError('NOT_FOUND', '没有这个桥接接口');
    }

    if (!pathname.startsWith('/api/')) throw new HttpError('NOT_FOUND', '没有这个地址');
    const who = caller(req);
    if (who.reviewOnly && req.method !== 'GET' && req.method !== 'HEAD') {
      const reviewNoteWrite = req.method === 'POST' && /^\/api\/projects\/[^/]+\/media\/[^/]+\/notes$/.test(pathname);
      const uiAckWrite = req.method === 'POST' && pathname === '/api/ui/ack';
      if (!reviewNoteWrite && !uiAckWrite) {
        throw new HttpError('FORBIDDEN', '只读审片链接仅支持查看与添加批注');
      }
    }

    if (req.method === 'POST' && pathname === '/api/tickets') {
      if (who.kind === 'user') throw new HttpError('FORBIDDEN', '网页会话不能签发链接');
      const reqBody = await readJson(req);
      return send(res, 200, mintTicket({ ...reqBody, internal: who.kind === 'admin' && reqBody.internal === true }));
    }
    if (req.method === 'GET' && pathname === '/api/sessions') {
      if (who.kind !== 'admin' && (who.kind !== 'user' || who.reviewOnly)) {
        throw new HttpError('FORBIDDEN', '仅工作台或本机启动器可查看会话状态');
      }
      return send(res, 200, { activeCount: workspace.sessionCount(), ttlDays: Math.round(SESSION_TTL / 86400_000) });
    }
    if (req.method === 'POST' && pathname === '/api/sessions/revoke') {
      if (who.kind !== 'admin' && (who.kind !== 'user' || who.reviewOnly)) {
        throw new HttpError('FORBIDDEN', '仅工作台或本机启动器可注销已登录设备');
      }
      const { revoked } = workspace.clearSessions();
      return send(res, 200, { ok: true, revoked, activeCount: 0 });
    }
    if (who.kind === 'admin') throw new HttpError('FORBIDDEN', '启动器凭据只能签发链接或管理会话');
    if (req.method === 'GET' && pathname === '/api/whoami') return send(res, 200, { actor: who.actor, canApprove: who.canApprove, reviewOnly: Boolean(who.reviewOnly), hostsOnline: useCases.hostsOnline(), platform: process.platform, lan: lanMode || Boolean(publicUrl) });
    if (req.method === 'GET' && pathname.startsWith('/api/writing-guide/')) {
      return send(res, 200, useCases.getWritingGuide({ kind: decodeURIComponent(pathname.split('/')[3]), projectId: url.searchParams.get('projectId') || undefined }));
    }
    if (req.method === 'GET' && pathname === '/api/hosts') {
      if (who.kind !== 'user') throw new HttpError('FORBIDDEN', '仅工作台可查看宿主列表');
      return send(res, 200, { hosts: useCases.listHosts(), online: useCases.hostsOnline() });
    }
    if (req.method === 'GET' && pathname === '/api/hosts/hub') {
      if (who.kind !== 'user') throw new HttpError('FORBIDDEN', '仅工作台可查看 Agent 接入中心');
      return send(res, 200, await useCases.hostHubSummary(who));
    }
    if (pathname === '/api/shot-options' && req.method === 'POST')
      return send(res, 200, useCases.setShotOption(await readJson(req), who));
    if (pathname === '/api/routing') {
      if (req.method === 'GET') return send(res, 200, useCases.getRouting({ projectId: url.searchParams.get('projectId') || null }, who));
      if (req.method === 'POST') {
        const body = await readJson(req);
        if (body?.mcpCapabilities != null && body.capability == null) {
          return send(res, 200, useCases.syncMcpCapabilities(body, who));
        }
        return send(res, 200, useCases.setRouting(body, who));
      }
    }
    if (pathname === '/api/routing/recommend' && req.method === 'POST') {
      return send(res, 200, useCases.recommendWorkspaceRouting(await readJson(req), who));
    }
    if (pathname === '/api/routing/voice-catalog' && req.method === 'GET') {
      return send(res, 200, await useCases.voiceCatalog());
    }
    if (pathname === '/api/local-voices') {
      if (req.method === 'GET') return send(res, 200, await useCases.localVoices({ projectId: url.searchParams.get('projectId') || null }));
      if (req.method === 'POST') return send(res, 200, await useCases.auditionLocalVoice(await readJson(req)));
    }
    if (pathname === '/api/perception/models' && req.method === 'POST') {
      return send(res, 200, useCases.reportAgentModels(await readJson(req), who));
    }
    if (pathname === '/api/perception/job' && req.method === 'GET') {
      return send(res, 200, useCases.getPerceptionJob({
        key: url.searchParams.get('key') || null,
        projectId: url.searchParams.get('projectId') || null,
        mediaId: url.searchParams.get('mediaId') || null
      }));
    }
    if (pathname === '/api/workspace/defaults' && req.method === 'POST') {
      return send(res, 200, useCases.setDefaultKickoff(await readJson(req), who));
    }
    if (pathname === '/api/tools/engine' && req.method === 'GET')
      return send(res,200,useCases.getEngineStatus(url.searchParams.get('tool')));
    if (pathname === '/api/tools' && req.method === 'GET') {
      return send(res, 200, await useCases.getToolsStatus());
    }
    if (pathname === '/api/tools/repair' && req.method === 'POST') {
      return send(res, 200, await useCases.repairLocalTool(await readJson(req), who));
    }
    if (pathname === '/api/cindy-runner' && req.method === 'POST') {
      if (who.actor !== 'agent:cindy') throw new HttpError('FORBIDDEN', '仅接受 Cindy 插件回执');
      const body = await readJson(req);
      if (body.action === 'ack') return send(res, 200, useCases.ackRunner(body));
      if (body.action === 'poll') return send(res, 200, await useCases.pollRunner(body));
      if (body.action === 'turn_usage') return send(res, 200, useCases.recordTurnUsage(body));
      if (body.action === 'delegate_gate') return send(res, 200, useCases.delegateGate(body));
      if (body.action === 'session') return send(res, 200, useCases.noteRunnerSession(body));
      throw new HttpError('INVALID', '未知的续跑操作');
    }
    if (pathname === '/api/workspace') {
      if (req.method === 'GET') return send(res, 200, useCases.getWorkspace());
      if (req.method === 'POST') return send(res, 200, useCases.setProjectsRoot(await readJson(req), who));
    }
    if (pathname === '/api/workspace/storage' && req.method === 'GET') {
      return send(res, 200, useCases.inspectWorkspaceStorage());
    }
    if (pathname === '/api/workspace/storage/gc' && req.method === 'POST') {
      return send(res, 200, useCases.cleanWorkspaceStorage(await readJson(req), who));
    }
    if (pathname === '/api/kickoff/preflight' && req.method === 'GET') return send(res, 200, useCases.kickoffPreflight());
    if (pathname === '/api/templates' && req.method === 'GET') return send(res, 200, useCases.listTemplates());
    if (pathname === '/api/presets' && req.method === 'GET') return send(res, 200, useCases.listCreativePresets({ category: url.searchParams.get('category') || null }));
    if (pathname === '/api/publish/platforms' && req.method === 'GET') {
      return send(res, 200, useCases.listPublishPlatforms({ region: url.searchParams.get('region') || null }));
    }
    if (pathname === '/api/adaptations' && req.method === 'GET') return send(res, 200, useCases.adaptListSources());
    if (pathname === '/api/adaptations/analyze' && req.method === 'POST') return send(res, 200, await useCases.adaptAnalyze(await readJson(req), who));
    if (pathname === '/api/projects/import-bundle' && req.method === 'POST') {
      if (who.kind !== 'user') throw new HttpError('FORBIDDEN', '仅工作台可导入分享包');
      return send(res, 200, useCases.importProjectBundle(await readJson(req), who));
    }
    if (req.method === 'GET' && pathname === '/api/tasks') return send(res, 200, useCases.listTasks({ status: url.searchParams.get('status') ?? 'all' }, who));

    const parts = pathname.split('/').slice(2).map(decodeURIComponent); // after /api/
    if (req.method === 'GET' && parts[0] === 'adaptations' && parts.length === 2) return send(res, 200, useCases.adaptGetSource({ sourceHash: parts[1] }));
    if (req.method === 'POST' && parts[0] === 'adaptations' && parts[2] === 'draft' && parts.length === 3) {
      return send(res, 200, useCases.adaptDraftRun({ ...(await readJson(req)), sourceHash: parts[1] }, who));
    }
    if (req.method === 'POST' && parts[0] === 'adaptations' && parts[2] === 'compile' && parts.length === 3) {
      return send(res, 200, useCases.adaptCompileRun({ ...(await readJson(req)), sourceHash: parts[1] }, who));
    }
    if (req.method === 'POST' && parts[0] === 'projects' && parts[2] === 'stage' && parts[3] === 'blockout' && parts.length === 4) {
      return send(res, 200, useCases.buildStageBlockout({ ...(await readJson(req)), projectId: parts[1] }));
    }
    if (parts[0]==='projects' && parts[2]==='craft-trials') {
      const base={projectId:parts[1],episode:Number(parts[3])};
      if (req.method==='GET' && parts.length===6) {
        const file=await useCases.craftTrial({...base,action:'file',input:{id:parts[4]},file:parts[5]},who);
        return sendFile(req,res,file,{'cache-control':'private, no-store'});
      }
      if (req.method==='GET' && parts.length===4)
        return send(res,200,await useCases.craftTrial({...base,action:'list'},who));
      if (req.method==='POST' && parts.length===5 && ['start','submit','cancel','assess','remove'].includes(parts[4]))
        return send(res,200,await useCases.craftTrial({...base,action:parts[4],input:await readJson(req)},who));
      throw new HttpError('NOT_FOUND','没有这个试片接口');
    }
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'cost' && parts.length === 3) {
      const ep = url.searchParams.get('episode');
      return send(res, 200, useCases.projectCostSummary({ projectId: parts[1], episode: ep ? Number(ep) : null }));
    }
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'episodes' && parts[4] === 'localize' && parts[5] === 'sheet' && parts.length === 6) {
      const langs = url.searchParams.get('langs')?.split(',').map(s => s.trim()).filter(Boolean);
      return send(res, 200, useCases.exportLocalizationSheet({ projectId: parts[1], episode: Number(parts[3]) || 1, targetLangs: langs?.length ? langs : undefined }));
    }
    if (req.method === 'POST' && parts[0] === 'projects' && parts[2] === 'episodes' && parts[4] === 'localize' && parts[5] === 'apply' && parts.length === 6) {
      return send(res, 200, useCases.applyLocalizationPack({ ...(await readJson(req)), projectId: parts[1], episode: Number(parts[3]) || 1 }));
    }
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'episodes' && parts[4] === 'lineage-graph' && parts.length === 5) {
      return send(res, 200, useCases.projectLineageGraph({ projectId: parts[1], episode: Number(parts[3]) || 1 }));
    }
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'share-bundle' && parts.length === 3) {
      if (who.kind !== 'user') throw new HttpError('FORBIDDEN', '仅工作台可导出分享包');
      const includeMedia = url.searchParams.get('media') !== '0';
      const out = useCases.exportProjectBundle({ projectId: parts[1], includeMedia }, who);
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(out.filename)}`,
        'cache-control': 'no-store'
      });
      return res.end(out.buffer);
    }
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'score' && parts.length === 5) {
      const format = url.searchParams.get('format') ?? 'wav';
      return sendFile(req, res, await useCases.scoreFile({ projectId: parts[1], episode: parts[3], id: parts[4], format }));
    }
    // Media files: streamed with Range so the browser can seek and play two takes side by side.
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'media' && parts[4] === 'file' && parts.length === 5) {
      return sendFile(req, res, useCases.mediaFile({ projectId: parts[1], mediaId: parts[3] }));
    }
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'media' && parts[4] === 'inline' && parts.length === 5) {
      return send(res, 200, await useCases.inlinePreviewFile({ projectId: parts[1], mediaId: parts[3] }));
    }
    // A delivery's subtitle file, saved next to the video.
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'media' && ['srt','vtt'].includes(parts[4]) && parts.length === 5) {
      const file = useCases.mediaFile({ projectId: parts[1], mediaId: parts[3] }).path.replace(/\.mp4$/, '.srt');
      if (!file.endsWith('.srt') || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new HttpError('NOT_FOUND', '这一版没有字幕');
      if (parts[4] === 'vtt') {
        const cues = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r/g, '')
          .replace(/^(\d+:\d{2}:\d{2}),(\d{3}) --> (\d+:\d{2}:\d{2}),(\d{3})/gm, '$1.$2 --> $3.$4');
        res.writeHead(200, { 'content-type': 'text/vtt; charset=utf-8', 'cache-control': 'no-store' });
        return res.end('WEBVTT\n\n' + cues);
      }
      return sendFile(req, res, { path: file, mime: 'application/x-subrip; charset=utf-8', size: fs.statSync(file).size });
    }
    // Review frames (PNG, extracted on demand), filmstrip sprite strips, and visual note overlays.
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'media' && parts[4] === 'frames' && parts.length === 6) {
      return sendFile(req, res, await useCases.frameFile({ projectId: parts[1], mediaId: parts[3], time: parts[5] }));
    }
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'media' && parts[4] === 'filmstrip' && parts.length === 5) {
      return send(res, 200, await useCases.filmstripInfo({ projectId: parts[1], mediaId: parts[3], count: url.searchParams.get('count') }));
    }
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'media' && parts[4] === 'filmstrip.jpg' && parts.length === 5) {
      return sendFile(req, res, await useCases.filmstripFile({ projectId: parts[1], mediaId: parts[3], count: url.searchParams.get('count') }));
    }
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'notes' && parts[4] === 'overlay' && parts.length === 5) {
      return sendFile(req, res, useCases.noteOverlayFile({ projectId: parts[1], noteId: parts[3] }));
    }
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'publish' && parts[3] === 'packs' && parts.length === 6) {
      return sendFile(req, res, useCases.publishPackFile({ projectId: parts[1], packId: parts[4], kind: parts[5] }));
    }
    if (req.method === 'GET' && parts[0] === 'templates' && parts[2] === 'media' && parts.length === 4) {
      return sendFile(req, res, useCases.templateMediaFile({ templateId: parts[1], fileKey: parts[3] }));
    }
    if (req.method === 'GET' && parts[0] === 'templates' && parts[2] === 'export-pack' && parts.length === 3) {
      const pkg = useCases.exportProjectPack({ templateId: parts[1], includeMedia: url.searchParams.get('includeMedia') !== '0' });
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-length': pkg.bytes.length,
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(pkg.filename)}`,
        'cache-control': 'no-store'
      });
      return res.end(pkg.bytes);
    }
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'export-pack' && parts.length === 3) {
      const pkg = useCases.exportProjectPack({ projectId: parts[1], includeMedia: url.searchParams.get('includeMedia') !== '0' });
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-length': pkg.bytes.length,
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(pkg.filename)}`,
        'cache-control': 'no-store'
      });
      return res.end(pkg.bytes);
    }
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'assets' && parts[3] === 'export' && parts.length === 4) {
      const file = useCases.exportAssetLibrary({ projectId: parts[1], revisionId: url.searchParams.get('revision'), format: url.searchParams.get('format') });
      res.writeHead(200, {
        'content-type': file.mime,
        'content-length': file.bytes.length,
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
        'cache-control': 'no-store'
      });
      return res.end(file.bytes);
    }
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'delivery' && parts[4] === 'nle' && parts.length === 5) {
      const copyMediaParam = url.searchParams.get('copyMedia');
      const pkg = await useCases.exportNle({
        projectId: parts[1],
        episode: parts[3],
        format: url.searchParams.get('format') || 'fcpxml',
        mode: url.searchParams.get('mode') || 'preview',
        copyMedia: copyMediaParam === '1' || copyMediaParam === 'true'
      });
      res.writeHead(200, {
        'content-type': pkg.mime,
        'content-length': pkg.bytes.length,
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(pkg.filename)}`,
        'cache-control': 'no-store'
      });
      return res.end(pkg.bytes);
    }
    if (req.method === 'GET' && parts[0] === 'library' && parts[1] === 'packs' && parts.length === 2) {
      return send(res, 200, useCases.listAssetPacks());
    }
    if (req.method === 'POST' && parts[0] === 'library' && parts[1] === 'packs' && parts[2] === 'import-raw' && parts.length === 3) {
      const buffer = await readRaw(req);
      return send(res, 200, useCases.importAssetPack({ buffer }, who));
    }
    if (req.method === 'POST' && parts[0] === 'templates' && parts[1] === 'import-pack-raw' && parts.length === 2) {
      const buffer = await readRaw(req);
      const sp = url.searchParams;
      return send(res, 200, useCases.importProjectPack({
        buffer,
        ...(sp.get('templateId') ? { templateId: sp.get('templateId') } : {}),
        ...(sp.get('title') ? { title: sp.get('title') } : {}),
        remixNow: sp.get('remixNow') === '1'
      }, who));
    }
    if (req.method === 'GET' && parts[0] === 'library' && parts[1] === 'items' && parts[3] === 'file' && parts.length === 4) {
      return sendFile(req, res, useCases.libraryItemFile({ itemId: parts[2] }));
    }
    if (req.method === 'GET' && parts[0] === 'library' && parts[1] === 'presets' && parts[4] === 'preview' && parts.length === 5) {
      // Pack files are third-party content. The sandbox keeps one opened directly from running in this origin.
      return sendFile(req, res, await useCases.libraryPresetPreviewFile({ category: parts[2], id: parts[3] }),
        { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
    }
    if (req.method === 'GET' && parts[0] === 'library' && parts.length === 1) {
      return send(res, 200, useCases.listLibrary({ category: url.searchParams.get('category') || null, q: url.searchParams.get('q') || '' }));
    }
    if (req.method === 'GET' && parts[0] === 'projects' && parts[2] === 'media' && parts[3] === 'zip-stage' && parts.length === 6) {
      return sendFile(req, res, useCases.getZipStageFile({ projectId: parts[1], zipId: parts[4], entryKey: parts[5] }));
    }
    if (req.method === 'POST' && parts[0] === 'projects' && parts[2] === 'media' && parts[3] === 'attach-raw' && parts.length === 4) {
      const buffer = await readRaw(req);
      const sp = url.searchParams;
      return send(res, 200, await useCases.attachMedia({
        projectId: parts[1],
        ...(sp.get('asset') ? { asset: sp.get('asset') } : {}),
        ...(sp.get('episode') ? { episode: Number(sp.get('episode')) } : {}),
        ...(sp.get('shot') ? { shot: sp.get('shot') } : {}),
        use: sp.get('use') || undefined,
        ...(sp.get('assetsRevisionId') ? { assetsRevisionId: sp.get('assetsRevisionId') } : {}),
        filename: sp.get('filename') || 'upload.bin',
        operationId: sp.get('operationId') || undefined,
        buffer
      }, who));
    }
    if (req.method === 'POST' && parts[0] === 'projects' && parts[2] === 'media' && parts[3] === 'unpack-zip' && parts.length === 4) {
      const buffer = await readRaw(req);
      return send(res, 200, await useCases.unpackMediaZip({
        projectId: parts[1],
        filename: url.searchParams.get('filename') || 'upload.zip',
        buffer
      }, who));
    }
    if(parts[0]==='projects' && parts[2]==='edit'){
      const projectId=parts[1];
      if(req.method==='GET' && parts.length===5 && parts[4]==='motion.png'){
        const png=await useCases.editMotionFrames({projectId,id:parts[3],revision:url.searchParams.get('revision'),block:url.searchParams.get('block')});
        res.writeHead(200,{'content-type':'image/png','content-length':png.length,'cache-control':'private, no-store'});
        return res.end(png);
      }
      if(req.method==='GET' && parts.length===5 && parts[4]==='filmstrip.jpg'){
        return sendFile(req,res,await useCases.editFilmstrip({projectId,id:parts[3],count:url.searchParams.get('count')}));
      }
      if(req.method==='GET' && parts.length===4)return sendFile(req,res,useCases.editFile({projectId,id:parts[3]}));
      if(req.method==='POST' && parts[3]==='upload' && parts.length===4){
        const replace=url.searchParams.get('replace');
        return send(res,200,await useCases.uploadEdit({projectId,revision:Number(url.searchParams.get('revision')),cutPlan:replace?{op:'relink',id:replace}:{op:'import'}},who,
          {name:url.searchParams.get('name')||'素材',stream:req}));
      }
      if(parts.length===3 && ['GET','POST'].includes(req.method)){
        const body=req.method==='POST'?await readJson(req):{};
        return send(res,200,await useCases.composeEpisode({...body,projectId,action:'edit'},who));
      }
    }
    if (req.method === 'POST' && parts[0] === 'projects' && parts[2] === 'imports-raw' && parts.length === 3) {
      const buffer = await readRaw(req);
      return send(res, 200, await useCases.storeSuppliedMedia({
        projectId: parts[1],
        name: url.searchParams.get('name') || 'upload.bin',
        buffer
      }, who));
    }
    const uploading = req.method === 'POST' && (
      (parts[0] === 'library' && (parts[1] === 'items' || (parts[1] === 'packs' && parts[2] === 'import'))) ||
      (parts[0] === 'templates' && parts[1] === 'import-pack') ||
      (parts[0] === 'projects' && (
        (parts[2] === 'media' && (parts[3] === 'attach' || parts[3] === 'unpack-zip' || parts[4] === 'notes' || parts[4] === 'mask-track' || parts[4] === 'mask')) ||
        (parts[2] === 'episodes' && parts[6] === 'stage') ||
        ['originals','imports','kickoff','delivery'].includes(parts[2])
      ))
    );
    const body = req.method === 'POST' ? await readJson(req, uploading ? 32 * 1024 * 1024 : undefined) : {};
    const call = async (name, input) => send(res, 200, await useCases[name](input, who));
    if (req.method === 'POST' && pathname === '/api/ui/ack') return call('uiAck', body);
    if (parts[0] === 'library') {
      if (parts.length === 2 && parts[1] === 'items' && req.method === 'POST') return call('saveToLibrary', body);
      if (parts.length === 4 && parts[1] === 'items' && parts[3] === 'delete' && req.method === 'POST') return call('removeLibraryItem', { itemId: parts[2] });
      if (parts.length === 2 && parts[1] === 'mounts' && req.method === 'POST') return call('addLibraryMount', body);
      if (parts.length === 4 && parts[1] === 'mounts' && parts[3] === 'delete' && req.method === 'POST') return call('removeLibraryMount', { mountId: parts[2] });
      if (parts.length === 5 && parts[1] === 'presets' && parts[4] === 'delete' && req.method === 'POST') return call('removeLibraryPreset', { category: parts[2], id: parts[3] });
      if (parts.length === 3 && parts[1] === 'packs' && parts[2] === 'import' && req.method === 'POST') return call('importAssetPack', body);
      if (parts.length === 4 && parts[1] === 'packs' && parts[3] === 'delete' && req.method === 'POST') return call('removeAssetPack', { packId: parts[2], removeMedia: Boolean(body.removeMedia) });
      if (parts.length === 3 && parts[1] === 'packs' && parts[2] === 'export' && req.method === 'POST') {
        const pkg = useCases.exportAssetPack(body, who);
        res.writeHead(200, {
          'content-type': 'application/zip',
          'content-length': pkg.bytes.length,
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(pkg.filename)}`,
          'cache-control': 'no-store'
        });
        return res.end(pkg.bytes);
      }
    }
    if (parts[0] === 'templates') {
      if (parts.length === 2 && parts[1] === 'from-project' && req.method === 'POST') return call('saveProjectAsTemplate', body);
      if (parts.length === 2 && parts[1] === 'import-pack' && req.method === 'POST') return call('importProjectPack', body);
      if (parts.length === 3 && parts[2] === 'delete' && req.method === 'POST') return call('deleteTemplate', { templateId: parts[1] });
    }

    if (parts[0] === 'projects') {
      if (parts.length === 1 && req.method === 'GET') return call('listProjects', {});
      if (parts.length === 2 && req.method === 'POST' && parts[1] === 'open') return call('openProject', body);
      if (parts.length === 2 && req.method === 'POST' && parts[1] === 'create') return call('createProject', body);
      if (parts.length === 2 && req.method === 'POST' && parts[1] === 'quick-create') return call('quickCreateProject', body);
      if (parts.length === 2 && req.method === 'POST' && parts[1] === 'remix') return call('remixProject', body);
      const projectId = parts[1];
      if (parts.length === 4 && parts[2] === 'score' && ['GET', 'POST'].includes(req.method)) {
        return call('localScore', { ...(req.method === 'GET' ? { mode: 'get' } : body), projectId, episode: parts[3] });
      }
      if (parts.length === 3 && parts[2] === 'kickoff') return call(req.method === 'POST' ? 'applyKickoff' : 'getKickoff', { ...body, projectId });
      if (parts.length === 4 && parts[2] === 'kickoff' && parts[3] === 'scan' && req.method === 'POST') return call('scanKickoffDir', { ...body, projectId });
      if (parts.length === 4 && parts[2] === 'kickoff' && parts[3] === 'parse-script' && req.method === 'POST') return call('parseKickoffScript', { ...body, projectId });
      if (parts.length === 3 && parts[2] === 'calibrate' && req.method === 'POST') return call('calibrateProject', { ...body, projectId });
      if (parts.length === 3 && parts[2] === 'policies' && req.method === 'POST') return call('setPolicies', { policies: body, projectId });
      if (parts.length === 3 && parts[2] === 'confirm-image' && req.method === 'POST') return call('confirmImage', { ...body, projectId });
      if (parts.length === 2 && req.method === 'GET') return call('getProject', { projectId });
      if (parts.length === 3 && parts[2] === 'move' && req.method === 'POST') return call('moveProject', { ...body, projectId });
      if (parts.length === 3 && parts[2] === 'delete' && req.method === 'POST') return call('deleteProject', { ...body, projectId });
      if (parts.length === 3 && parts[2] === 'storage' && req.method === 'GET') return call('inspectProjectStorage', { projectId });
      if (parts.length === 4 && parts[2] === 'storage' && parts[3] === 'gc' && req.method === 'POST') return call('cleanProjectStorage', { ...body, projectId });
      if (parts.length === 3 && parts[2] === 'pending' && req.method === 'GET') return call('listPending', { projectId });
      if (parts.length === 3 && parts[2] === 'events' && req.method === 'GET') {
        if ((req.headers.accept ?? '').includes('text/event-stream')) return streamEvents(req, res, url, who);
        return call('events', { projectId, after: url.searchParams.get('after') ?? 0 });
      }
      if (parts.length === 5 && parts[2] === 'episodes' && parts[4] === 'floor' && req.method === 'GET') return call('getProductionFloor', { projectId, episode: parts[3] });
      if (parts.length === 5 && parts[2] === 'episodes' && parts[4] === 'board') {
        if (req.method === 'GET') return call('getBoard', { projectId, episode: parts[3] });
        if (req.method === 'POST') return call('submitBoard', { ...body, projectId, episode: parts[3] });
      }
      if (parts.length === 6 && parts[2] === 'episodes' && parts[4] === 'board' && parts[5] === 'sync-tags' && req.method === 'POST') {
        return call('syncStoryboardTags', { ...body, projectId, episode: parts[3] });
      }
      if (parts.length === 7 && parts[2] === 'episodes' && parts[4] === 'shots' && parts[6] === 'stage') {
        if (req.method === 'GET') return call('getShotStage', { projectId, episode: parts[3], seq: parts[5] });
        if (req.method === 'POST') return call('saveShotStage', { ...body, projectId, episode: parts[3], seq: parts[5] });
      }
      if (parts.length === 8 && parts[2] === 'episodes' && parts[4] === 'shots' && parts[6] === 'stage' && parts[7] === 'capture' && req.method === 'POST') {
        return call('captureShotStage', { ...body, projectId, episode: parts[3], seq: parts[5] });
      }
      if (parts.length === 8 && parts[2] === 'episodes' && parts[4] === 'shots' && parts[6] === 'stage' && parts[7] === 'blender' && req.method === 'POST') {
        return call('renderShotStageBlender', { ...body, projectId, episode: parts[3], seq: parts[5] });
      }
      if (parts.length === 5 && parts[2] === 'results' && parts[4] === 'batch' && req.method === 'POST') {
        const input = { ...body, projectId, type: parts[3] };
        return call(body.verdict ? 'reviewBatchResult' : 'resultBatchCard', input);
      }
      if (parts.length === 5 && parts[2] === 'results') {
        const input = { ...body, projectId, type: parts[3], versionId: parts[4] };
        if (req.method === 'GET') return call('resultCard', input);
        if (req.method === 'POST') return call('reviewResult', input);
      }
      if (parts.length === 3 && parts[2] === 'grants' && req.method === 'POST') return call('setGrant', { ...body, projectId });
      if (parts.length === 3 && parts[2] === 'media-tools' && req.method === 'GET') return call('listMediaTools', {});
      if (parts.length === 4 && parts[2] === 'preferences' && parts[3] === 'suggestions') {
        if (req.method === 'GET') return call('preferenceSuggestions', { projectId });
        if (req.method === 'POST') return call('preferenceSuggestions', { ...body, projectId });
      }
      if (parts.length === 3 && parts[2] === 'preferences') {
        if (req.method === 'GET') return call('listPreferences', { projectId });
        if (req.method === 'POST' && who.kind === 'user') return call('savePreference', { ...body, projectId });
      }
      if (parts.length === 3 && parts[2] === 'local-voices') {
        if (req.method === 'GET') return call('localVoices', { projectId });
        if (req.method === 'POST') return call('auditionLocalVoice', { ...body, projectId });
      }
      if (parts.length === 5 && parts[2] === 'assets' && parts[4] === 'voice-audition' && req.method === 'POST') {
        return call('auditionCharacterVoice', { ...body, projectId, asset: parts[3] });
      }
      if (parts.length === 3 && parts[2] === 'review' && req.method === 'POST') return call(body.record ? 'recordReview' : 'inspectReviewMedia', { ...body, projectId });
      if (parts.length === 3 && parts[2] === 'voice' && req.method === 'POST') return call('synthesizeVoice', { ...body, projectId });
      if (parts[2] === 'delivery' && parts.length === 4) {
        if (req.method === 'GET') return call('getDelivery', { projectId, episode: parts[3] });
        if (req.method === 'POST') return call('composeEpisode', { ...body, projectId, episode: parts[3] });
      }
      if (parts[2] === 'delivery' && parts.length === 5 && parts[4] === 'subtitles' && req.method === 'POST') {
        return call('patchDeliverySubtitles', { ...body, projectId, episode: parts[3] });
      }
      if (parts[2] === 'delivery' && parts.length === 5 && parts[4] === 'handoff-studio' && req.method === 'POST') {
        return call('handoffDeliveryToStudio', { ...body, projectId, episode: parts[3] });
      }
      if (parts[2] === 'delivery' && parts.length === 5 && parts[4] === 'verify' && req.method === 'POST') {
        return call('verifyDelivery', { ...body, projectId, episode: parts[3] });
      }
      if (parts[2] === 'delivery' && parts.length === 5 && parts[4] === 'cut-plan') {
        if (req.method === 'GET') return call('getCutPlan', { projectId, episode: parts[3], timeline: url.searchParams.get('timeline') === '1', alignSeq: url.searchParams.get('alignSeq') });
        if (req.method === 'POST') return call(body.auto ? 'planCut' : 'saveCutPlan', { ...body, projectId, episode: parts[3] });
      }
      if (parts[2] === 'publish') {
        if (parts.length === 3 && req.method === 'GET') {
          return call('getPublishStatus', { projectId, episode: url.searchParams.get('episode') ?? 1 });
        }
        if (parts.length === 4 && parts[3] === 'matrix' && req.method === 'GET') {
          return call('getPublishMatrix', { projectId });
        }
        if (parts.length === 4 && parts[3] === 'packs' && req.method === 'POST') {
          return call('preparePublishPack', { ...body, projectId });
        }
        if (parts.length === 5 && parts[3] === 'packs' && req.method === 'DELETE') {
          return call('deletePublishPack', { projectId, packId: parts[4] });
        }
        if (parts.length === 6 && parts[3] === 'packs' && parts[5] === 'cover' && req.method === 'POST') {
          return call('regeneratePublishCover', { ...body, projectId, packId: parts[4] });
        }
        if (parts.length === 6 && parts[3] === 'packs' && parts[5] === 'stage' && req.method === 'POST') {
          return call('stagePublishPack', { ...body, projectId, packId: parts[4] });
        }
        if (parts.length === 6 && parts[3] === 'packs' && parts[5] === 'unstage' && req.method === 'POST') {
          return call('unstagePublishPack', { ...body, projectId, packId: parts[4] });
        }
        if (parts.length === 6 && parts[3] === 'packs' && parts[5] === 'extension-handoff' && req.method === 'POST') {
          return send(res, 200, mintPublishBridgeTicket({ projectId, packId: parts[4], recordId: body.recordId ?? null }));
        }
        if (parts.length === 6 && parts[3] === 'packs' && parts[5] === 'reveal' && req.method === 'POST') {
          if (who.kind !== 'user') throw new HttpError('FORBIDDEN', '仅工作台可打开文件夹');
          const dir = useCases.publishPackDirPath({ projectId, packId: parts[4] });
          reveal(dir, false);
          return send(res, 200, { ok: true, path: dir });
        }
        if (parts.length === 4 && parts[3] === 'reserve' && req.method === 'POST') {
          return call('reservePublish', { ...body, projectId });
        }
        if (parts.length === 5 && parts[3] === 'records' && req.method === 'POST') {
          return call('recordPublish', { ...body, projectId, recordId: parts[4] });
        }
      }
      if (parts.length === 5 && parts[2] === 'renders' && parts[4] === 'cancel' && req.method === 'POST') return call('cancelRender', { projectId, renderId: parts[3] });
      if (parts[2] === 'media') {
        if (parts.length === 5 && parts[3] === 'episodes' && req.method === 'GET') return call('getEpisodeMedia', { projectId, episode: parts[4] });
        if (parts.length === 7 && parts[3] === 'episodes' && parts[5] === 'shots' && req.method === 'GET') return call('getShotMedia', { projectId, episode: parts[4], shot: parts[6] });
        if (parts.length === 4 && parts[3] === 'assets' && req.method === 'GET') return call('getAssetMedia', { projectId });
        if (parts.length === 4 && req.method === 'POST') {
          const action = { attach: 'attachMedia', prepare: 'prepareGeneration', dispatch: 'dispatchMedia', grant: 'grantShot', external: 'registerExternalEdits', 'web-motion': 'renderWebMotion', 'from-library': 'importFromLibrary', 'commit-zip': 'commitMediaZip' }[parts[3]];
          if (action) return call(action, { ...body, projectId });
        }
        if (parts.length === 5 && parts[4] === 'decide' && req.method === 'POST') return call('decideMedia', { ...body, projectId, mediaId: parts[3] });
        if (parts.length === 5 && parts[4] === 'repair-local' && req.method === 'POST') return call('repairLocal', { ...body, projectId, mediaId: parts[3] });
        if (parts.length === 5 && parts[4] === 'usable-ranges' && req.method === 'POST') return call('setUsableRanges', { ...body, projectId, mediaId: parts[3] });
        if (parts.length === 5 && parts[4] === 'notes') return call(req.method === 'POST' ? 'addNote' : 'listNotes', { ...body, projectId, mediaId: parts[3] });
        if (parts.length === 5 && parts[4] === 'mask-track' && req.method === 'POST') return call('trackMediaMask', { ...body, projectId, mediaId: parts[3] });
        if (parts.length === 5 && parts[4] === 'mask' && req.method === 'GET') return call('getMaskFrames', { projectId, mediaId: parts[3], at: url.searchParams.get('at') });
        if (parts.length === 5 && parts[4] === 'mask' && req.method === 'POST') return call('saveMediaMaskOrVectors', { ...body, projectId, mediaId: parts[3] });
      }
      if (parts.length === 5 && parts[2] === 'notes' && parts[4] === 'resolve' && req.method === 'POST') return call('resolveNote', { projectId, noteId: parts[3] });
      if (parts.length === 5 && parts[2] === 'reviews' && parts[4] === 'usage' && req.method === 'POST') return call('recordReview', { projectId, reviewId: parts[3], tokenReceipt: body.tokenReceipt });
      if (parts.length === 5 && parts[2] === 'generations' && parts[4] === 'usage' && req.method === 'POST') return call('recordGeneration', { projectId, generationId: parts[3], action: 'usage', tokenReceipt: body.tokenReceipt, operationId: body.operationId });
      if (parts.length === 5 && parts[2] === 'generations' && parts[4] === 'settle' && req.method === 'POST') return call('settleGeneration', { ...body, projectId, generationId: parts[3] });
      if (parts.length === 3 && parts[2] === 'reveal' && req.method === 'POST') {
        if (who.kind !== 'user') throw new HttpError('FORBIDDEN', '仅工作台可打开文件夹');
        const project = useCases.getProject({ projectId });
        const file = body.mediaId ? useCases.mediaFile({ projectId, mediaId: body.mediaId }).path : project.path;
        reveal(file, Boolean(body.mediaId));
        return send(res, 200, { ok: true, path: file });
      }
      if (parts.length === 3 && parts[2] === 'director-advice') {
        if (req.method === 'POST') return call('requestDirectorAdvice', { ...body, projectId });
        if (req.method === 'GET') return call('getDirectorAdvice', { projectId, key: url.searchParams.get('key') });
      }
      if (parts.length === 3 && parts[2] === 'director-note' && req.method === 'POST') return call('dispatchDirectorNote', { ...body, projectId });
      if (parts.length === 3 && parts[2] === 'plan' && req.method === 'GET') return call('getPlan', { projectId, ...(url.searchParams.get('resume') === 'true' && { resume: true }) });
      if (parts.length === 3 && parts[2] === 'token-usage' && req.method === 'GET') return call('getProjectTokenUsage', { projectId });
      if (parts[2] === 'production-report') {
        if (parts.length === 3 && req.method === 'GET') return call('getProductionReport', { projectId });
        if (parts.length === 4 && req.method === 'POST') return call('saveTrialObservation', { projectId, planId: parts[3], revision: body.revision, data: body.data, mediaId: body.mediaId });
      }
      if (parts[2] === 'plans') {
        if (parts.length === 3 && req.method === 'GET') return call('planStatus', { projectId, all: url.searchParams.get('all') === '1' });
        if (parts.length === 3 && req.method === 'POST') return call('proposePlan', { ...body, projectId });
        if (parts.length === 4 && req.method === 'GET') return call('planStatus', { projectId, planId: parts[3] });
        if (parts.length === 5 && parts[4] === 'control' && req.method === 'POST') return call('controlPlan', { ...body, projectId, planId: parts[3] });
        if (parts.length === 5 && parts[4] === 'grant' && req.method === 'POST') return call('grantPlanShot', { ...body, projectId, planId: parts[3] });
      }
      if (parts.length === 3 && parts[2] === 'imports' && req.method === 'POST') return call('storeSuppliedMedia', { ...body, projectId });
      if (parts.length === 3 && parts[2] === 'originals') return call(req.method === 'POST' ? 'importOriginal' : 'listOriginals', { ...body, projectId });
      if (parts.length === 4 && parts[2] === 'content') {
        const input = { ...body, projectId, kind: parts[3], episode: url.searchParams.get('episode') ?? body.episode };
        return call(req.method === 'POST' ? 'submitContent' : 'getContent', input);
      }
      if (parts.length === 4 && parts[2] === 'inspect' && req.method === 'GET') return call('inspectStage', { projectId, kind: parts[3], episode: url.searchParams.get('episode'), revisionId: url.searchParams.get('revisionId') || undefined });
      if (parts.length === 6 && parts[2] === 'episodes' && parts[4] === 'shots' && req.method === 'POST') {
        return call('updateShot', { ...body, projectId, episode: parts[3], seq: Number(parts[5]) });
      }
      if (parts.length === 5 && parts[2] === 'revisions' && parts[4] === 'reject' && req.method === 'POST') return call('rejectRevision', { ...body, projectId, revisionId: parts[3] });
      if (parts.length === 3 && parts[2] === 'resolve' && req.method === 'POST') return call('resolveRoute', { ...body, projectId });
      if (parts.length === 5 && parts[2] === 'runs' && parts[4] === 'cancel' && req.method === 'POST') return call('cancelRun', { projectId, runId: parts[3] });
      if (parts[2] === 'tasks') {
        if (parts.length === 3 && req.method === 'GET') return call('listTasks', { projectId, status: url.searchParams.get('status') ?? 'all' });
        if (parts.length === 3 && req.method === 'POST') return call('createTask', { ...body, projectId });
        const taskId = parts[3];
        if (parts.length === 4 && req.method === 'GET') return call('getTask', { projectId, taskId });
        const action = { dispatch: 'dispatchTask', claim: 'claimTask', renew: 'renewTask', release: 'releaseTask', complete: 'completeTask', cancel: 'cancelTask' }[parts[4]];
        if (parts.length === 5 && req.method === 'POST' && action) return call(action, { ...body, projectId, taskId });
      }
      if (parts.length === 4 && parts[2] === 'revisions' && req.method === 'GET') return call('getRevision', { projectId, revisionId: parts[3] });
      if (parts.length === 5 && parts[2] === 'revisions' && parts[4] === 'approve' && req.method === 'POST') {
        return call('approveRevision', { ...body, projectId, revisionId: parts[3] });
      }
    }
    throw new HttpError('NOT_FOUND', '没有这个接口');
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch(error => {
      if (res.headersSent) return res.destroy();
      const status = statusOf[error.code] ?? 500;
      send(res, status, { error: { code: error.code && statusOf[error.code] ? error.code : 'FAILED', message: error.message, ...(error.details ? { details: error.details } : {}) } });
    });
  });

  const isLoopbackPortFree = targetPort => new Promise(resolve => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(targetPort, '127.0.0.1', () => probe.close(() => resolve(true)));
  });

  if (port !== 0 && (host === '0.0.0.0' || host === '::') && !(await isLoopbackPortFree(port))) {
    port = 0;
  }

  await new Promise((resolve, reject) => {
    const onError = error => {
      if (error.code === 'EADDRINUSE' && port !== 0) { port = 0; server.listen(0, host); return; }
      reject(error);
    };
    server.on('error', onError);
    server.listen(port, host, () => { server.off('error', onError); resolve(); });
  });
  const localHost = (host === '0.0.0.0' || host === '::') ? '127.0.0.1' : host;
  const actualPort = server.address().port;
  origin = `http://${localHost}:${actualPort}`;
  const { primaryRemote } = lanAccess(actualPort);

  return {
    url: origin,
    lan: lanMode || Boolean(publicUrl),
    ...(primaryRemote ? { remoteUrl: primaryRemote } : {}),
    getRemoteUrl: () => lanAccess(actualPort).primaryRemote,
    adminKey,
    workspace,
    mintTicket,
    mintPublishBridgeTicket,
    async close() {
      for (const { res, timer } of streams) { clearInterval(timer); res.end(); }
      streams.clear();
      useCases.abortRunnerWaiters?.();
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections?.();
      await closed;
      useCases.close();
    }
  };
}
