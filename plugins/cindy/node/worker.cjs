// OpenBacklot stdio MCP worker for Cindy.
// Reuses a running OpenBacklot service for the workspace, or runs one in this process,
// then forwards MCP calls to it with this plugin's own revocable host credential.
// stdout carries only JSON-RPC lines; diagnostics go to stderr.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { pathToFileURL } = require('node:url');

const VERSION = require('../ghost.json').version;
const { createHmac, timingSafeEqual } = require('node:crypto');
const HOST_NAME = 'cindy';
const runtime = path.join(__dirname, 'openbacklot');
const load = file => import(pathToFileURL(path.join(runtime, file)).href);

const write = message => process.stdout.write(JSON.stringify(message) + '\n');
const log = (...args) => process.stderr.write('[openbacklot] ' + args.join(' ') + '\n');

class WorkerError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

let modules = null;   // { workspace, launcher, server }
let owned = null;     // service started in this process
let link = null;      // { url, token }
let reported = false;
let serviceVersion = null;

async function boot() {
  if (modules) return modules;
  try { require('node:sqlite'); }
  catch {
    throw new WorkerError('NODE_SQLITE_UNAVAILABLE', `Cindy 随包的 Node ${process.version} 不提供 node:sqlite，OpenBacklot 需要 Node 22.13 或更高版本`);
  }
  const [{ openWorkspace }, launcher, server, oral] = await Promise.all([
    load('apps/service/workspace.js'), load('apps/service/launcher.js'), load('apps/service/server.js'), load('packages/media/oral-asr.js')
  ]);
  modules = { workspace: openWorkspace(), launcher, server, oral };
  return modules;
}

// The token is written once and kept beside the workspace settings, readable only by this user.
// A revoked credential is never silently replaced.
function credential(workspace) {
  const file = path.join(workspace.home, 'hosts', HOST_NAME + '.token');
  if (fs.existsSync(file)) return { token: fs.readFileSync(file, 'utf8').trim(), file };
  if (workspace.hosts().some(h => h.name === HOST_NAME && !h.revoked)) {
    throw new WorkerError('CREDENTIAL_LOST', `工作区已有名为 ${HOST_NAME} 的宿主凭据，但插件保存的令牌不在 ${file}。请运行 openbacklot host revoke ${HOST_NAME} 后重新启用插件`);
  }
  const token = workspace.addHost(HOST_NAME);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, token + '\n', { mode: 0o600 });
  return { token, file };
}

function resolveLanEnabled(workspace) {
  if (process.env.OPENBACKLOT_BIND === '127.0.0.1' || process.env.OPENBACKLOT_BIND === 'localhost') return false;
  if (process.env.OPENBACKLOT_BIND === '0.0.0.0' || process.env.OPENBACKLOT_LAN === '1' || process.env.OPENBACKLOT_LAN === 'true') return true;
  return workspace.lanAccess() !== false;
}

async function startOwnedService(workspace, launcher, server) {
  const lanEnabled = resolveLanEnabled(workspace);
  const svc = await server.startService({ home: workspace.home, port: 4870, lan: lanEnabled });
  launcher.writeServiceFile(workspace, {
    url: svc.url,
    ...(svc.remoteUrl ? { remoteUrl: svc.remoteUrl } : {}),
    pid: process.pid,
    adminKey: svc.adminKey,
    started: new Date().toISOString()
  });
  log('service started at', svc.url, svc.remoteUrl ? `(lan ${svc.remoteUrl})` : '');
  return svc;
}

async function ensure() {
  if (link) return link;
  const { workspace, launcher, server } = await boot();
  let info = await launcher.runningService(workspace);
  if (!info) {
    if (!owned) owned = await startOwnedService(workspace, launcher, server);
    info = { url: owned.url, remoteUrl: owned.getRemoteUrl?.() ?? owned.remoteUrl ?? null };
  }
  const { token, file } = credential(workspace);
  link = { url: info.url, remoteUrl: info.remoteUrl ?? null, token, tokenFile: file };
  return link;
}

async function post(target, message) {
  const res = await fetch(target.url + '/mcp', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + target.token, 'content-type': 'application/json' },
    body: JSON.stringify(message)
  });
  if (res.status === 202) return null;
  const body = await res.json().catch(() => null);
  if (res.ok) return body;
  if (res.status === 401) {
    throw new WorkerError('CREDENTIAL_REVOKED', `Cindy 的 OpenBacklot 宿主凭据已被撤销。如需恢复，删除 ${target.tokenFile} 后重新启用插件`);
  }
  throw new WorkerError('SERVICE_REJECTED', body?.error?.message ?? `OpenBacklot 服务返回 HTTP ${res.status}`);
}

async function forward(message) {
  let target = await ensure();
  try { return await post(target, message); }
  catch (error) {
    if (error instanceof WorkerError) throw error;
    // Connection failed: the service may have stopped. Rediscover or start it once.
    link = null;
    reported = false;
    serviceVersion = null;
    target = await ensure();
    return post(target, message);
  }
}

// Record the handshake and this adapter's capabilities once per process.
async function introduce() {
  if (reported) return;
  const handshake = await forward({ jsonrpc: '2.0', id: 'hs-1', method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: { experimental: { 'openbacklot/board-warning-review': { version: 1 } } }, clientInfo: { name: 'cindy-openbacklot-plugin', title: 'Cindy', version: VERSION } } });
  serviceVersion = handshake?.result?.serverInfo?.version ?? null;
  await forward({ jsonrpc: '2.0', id: 'hs-2', method: 'tools/list', params: {} });
  const result = await forward({ jsonrpc: '2.0', id: 'hs-3', method: 'tools/call', params: { name: 'report_host', arguments: baseReport } });
  if (result?.result?.isError) throw new WorkerError('REPORT_FAILED', result.result.structuredContent?.error?.message ?? '上报宿主能力失败');
  reported = true;
}

// Settings changes come from the user in Cindy's plugin settings page, not from the Agent.
// The worker acts as the local launcher: it trades a one-time ticket for a user session.
let session = null;
async function userSession(target) {
  if (session) return session;
  const info = owned ? { adminKey: owned.adminKey } : modules.launcher.readServiceFile(modules.workspace);
  if (!info?.adminKey) throw new WorkerError('SERVICE_REJECTED', '找不到本机服务的启动凭据');
  const minted = await fetch(target.url + '/api/tickets', { method: 'POST', headers: { authorization: 'Bearer ' + info.adminKey }, body: '{}' });
  if (!minted.ok) throw new WorkerError('SERVICE_REJECTED', '本机服务拒绝签发会话');
  const { url } = await minted.json();
  const res = await fetch(url, { redirect: 'manual' });
  session = (res.headers.get('set-cookie') ?? '').split(';')[0];
  if (!session) throw new WorkerError('SERVICE_REJECTED', '未取得本机会话');
  return session;
}

async function asUser(route, body) {
  const target = await ensure();
  for (let attempt = 0; attempt < 2; attempt++) {
    const cookie = await userSession(target);
    const res = await fetch(target.url + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: target.url, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    if (res.status === 401) { session = null; continue; }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new WorkerError(data?.error?.code ?? 'SERVICE_REJECTED', data?.error?.message ?? 'HTTP ' + res.status);
    return data;
  }
  throw new WorkerError('SERVICE_REJECTED', '本机会话无效');
}

const baseReport = { host: 'Cindy', initializeDefaults: true, executionLocation: 'local', mediaInput: ['text'], mediaOutput: ['text'],
  supports: { sessionClaim: true, autoClaim: true, query: true, cancel: false } };

let lastRunnerPoll = 0;
let lastBridgeSeen = 0;
let pendingReadySince = 0;
let bridgeTimedOut = false;
let lastPingAt = 0;
let knownEpoch = null;
const noteBridge = () => {
  lastBridgeSeen = Date.now();
  pendingReadySince = 0;
  bridgeTimedOut = false;
};
const isBridgeAlive = () => !bridgeTimedOut && lastBridgeSeen > 0 && Date.now() - lastBridgeSeen < 35000;
async function runnerApi(payload) {
  const target = await ensure();
  let res;
  try {
    res = await fetch(target.url + '/api/cindy-runner', { method: 'POST', headers: {
      authorization: 'Bearer ' + target.token, 'content-type': 'application/json'
    }, body: JSON.stringify(payload), signal: AbortSignal.timeout(8000) });
  } catch (error) { link = null; throw error; }
  if (!res.ok) throw new WorkerError('RUNNER_UNAVAILABLE', 'Cindy 续跑服务返回 HTTP ' + res.status);
  return res.json();
}

// The signed reference is page-private MCP metadata. A model cannot choose an
// arbitrary version or change the accepted baseline through the page action.
function sealCard(card, token) {
  const altIds = card.alternatives?.length > 1 ? card.alternatives.map(a => a.versionId) : null;
  const payload = card.items?.length > 1
    ? [card.projectId, card.type, null, null, card.state, card.items.map(i => ({ type: i.type || card.type, versionId: i.versionId, expectedCurrent: i.expectedCurrent ?? null }))]
    : [card.projectId, card.type, card.versionId, card.expectedCurrent ?? null, card.state, null, ...(altIds ? [altIds] : [])];
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return data + '.' + createHmac('sha256', token).update('result-card:' + data).digest('base64url');
}

// The edit session ID can appear in a follow-up conversation. Only the app's
// private metadata carries the authority for a particular draft revision.
function sealEditCard(card, token) {
  const { projectId, episode, sessionId, revision } = card;
  if (typeof projectId !== 'string' || !projectId || !Number.isSafeInteger(episode) || episode < 1 ||
      typeof sessionId !== 'string' || !sessionId || !Number.isSafeInteger(revision) || revision < 0)
    throw new WorkerError('INVALID', '剪辑卡缺少作品、集数或草稿版本');
  const data = Buffer.from(JSON.stringify([projectId, episode, sessionId, revision])).toString('base64url');
  return data + '.' + createHmac('sha256', token).update('chat-edit:' + data).digest('base64url');
}

async function editCardAction(args, target) {
  const parts = typeof args.cardKey === 'string' && args.cardKey.length <= 6000 ? args.cardKey.split('.') : [];
  const [data, mac] = parts;
  const expected = createHmac('sha256', target.token).update('chat-edit:' + data).digest('base64url');
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]{43}$/.test(mac) ||
      !timingSafeEqual(Buffer.from(mac), Buffer.from(expected)))
    throw new WorkerError('FORBIDDEN', '剪辑卡凭据无效，请重新打开卡片');
  const [projectId, episode, sessionId, revision] = JSON.parse(Buffer.from(data, 'base64url'));
  if (args.projectId !== projectId || args.revision !== revision ||
      (args.episode !== undefined && args.episode !== episode) ||
      (args.sessionId !== undefined && args.sessionId !== sessionId))
    throw new WorkerError('FORBIDDEN', '剪辑卡与作品或草稿版本不一致，请刷新');
  const { editAction, side, selected, instruction, at } = args;
  if (!['refresh','select','revise','preview','poll','play','apply','undo','redo'].includes(editAction))
    throw new WorkerError('INVALID', '未知的剪辑卡操作');
  const payload = { episode, sessionId, revision, editAction };
  if (editAction === 'select') {
    if (!Array.isArray(selected) || selected.some(id => typeof id !== 'string' || !id))
      throw new WorkerError('INVALID', '请重新选择剪辑建议');
    payload.selected = selected;
  }
  if (editAction === 'revise') {
    if (typeof instruction !== 'string' || !instruction.trim()) throw new WorkerError('INVALID', '请填写调整要求');
    payload.instruction = instruction.trim();
  }
  if (['preview','poll','play'].includes(editAction)) {
    if (side !== 'before' && side !== 'after') throw new WorkerError('INVALID', '请选择原版或剪辑版');
    payload.side = side;
    if (editAction === 'play' && at !== undefined) {
      if (!Number.isFinite(at) || at < 0) throw new WorkerError('INVALID', '播放位置无效');
      payload.at = at;
    }
  }
  // Avoid retries on a failed transport. A refresh reconciles any late save.
  const res = await fetch(target.url + '/api/projects/' + encodeURIComponent(projectId) + '/chat-edit', {
    method: 'POST', headers: { authorization: 'Bearer ' + target.token, 'content-type': 'application/json' },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(90000)
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new WorkerError(body?.error?.code || 'SERVICE_REJECTED', body?.error?.message || '剪辑卡操作失败，请刷新后核对');
  const card = body?.editCard;
  if (!card || card.projectId !== projectId || card.episode !== episode ||
      card.sessionId !== sessionId || card.revision < revision)
    throw new WorkerError('CONFLICT', '剪辑草稿已改变，请刷新或重新打开');
  const result = { editCard: card, cardKey: sealEditCard(card, target.token) };
  if (body.pending === true) result.pending = true;
  if (editAction === 'play' && body.inlineUrl) {
    if (typeof body.inlineUrl !== 'string' || !body.inlineUrl.startsWith('data:video/mp4;base64,'))
      throw new WorkerError('INVALID', '未收到可播放的本机视频');
    result.inlineUrl = body.inlineUrl;
    for (const field of ['inlineStart', 'inlineEnd', 'inlineTotal']) {
      if (Number.isFinite(body[field])) result[field] = body[field];
    }
  }
  return result;
}

async function cardAction(args) {
  const target = await ensure();
  if (args.cardAction === 'chat_edit') return editCardAction(args, target);
  const [data, mac, extra] = String(args.cardKey || '').split('.');
  const expected = createHmac('sha256', target.token).update('result-card:' + data).digest('base64url');
  if (extra !== undefined || !mac || mac.length !== expected.length || !/^[A-Za-z0-9_-]+$/.test(mac) ||
      !timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) throw new WorkerError('FORBIDDEN', '结果卡凭据无效');
  const [projectId, type, versionId, expectedCurrent, initialState, batchItems, altIds] = JSON.parse(Buffer.from(data, 'base64url'));
  if (args.projectId !== projectId) throw new WorkerError('FORBIDDEN', '作品与结果卡不符');
  const isBatch = Array.isArray(batchItems) && batchItems.length > 0;
  const authVersionId = isBatch ? batchItems[0].versionId : versionId;
  const authType = isBatch ? (batchItems[0].type || type) : type;
  const route = '/api/projects/' + encodeURIComponent(projectId) + '/results/' + authType + '/' + encodeURIComponent(authVersionId);
  const batchRoute = '/api/projects/' + encodeURIComponent(projectId) + '/results/' + type + '/batch';
  const batchRefPayload = isBatch ? { items: batchItems.map(i => ({ type: i.type || type, versionId: i.versionId })) } : null;
  const itemResultRoute = (vid, itemType = type) => '/api/projects/' + encodeURIComponent(projectId) + '/results/' + itemType + '/' + encodeURIComponent(vid);
  const targetBatchItem = isBatch && args.versionId ? batchItems.find(i => i.versionId === args.versionId) : null;
  const targetAltAllowed = !isBatch && args.versionId && Array.isArray(altIds) && altIds.includes(args.versionId);
  if (isBatch && args.versionId && !targetBatchItem) throw new WorkerError('FORBIDDEN', '结果版本与卡片不符');
  if (!isBatch && args.versionId && args.versionId !== versionId && !targetAltAllowed) throw new WorkerError('FORBIDDEN', '结果版本与卡片不符');
  // Verify the live host credential even if a prior local user session is cached.
  const get = await fetch(target.url + route, { headers: { authorization: 'Bearer ' + target.token } });
  if (!get.ok) throw new WorkerError('UNAVAILABLE', '无法读取这个作品版本，请核对连接');
  let card = isBatch ? await asUser(batchRoute, batchRefPayload) : await get.json();
  let itemCard = null;
  let inlineUrl = null;
  const sliceText = (targetCard, textOffset) => {
    if (targetCard?.text == null) return targetCard;
    const offset = Number(textOffset ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new WorkerError('INVALID', '正文位置无效');
    const full = targetCard.text;
    targetCard.text = full.slice(offset, offset + 16000);
    targetCard.nextOffset = offset + targetCard.text.length < full.length ? offset + targetCard.text.length : null;
    return targetCard;
  };
  const fetchItemCard = async (vid, itemType = type) => {
    const res = await fetch(target.url + itemResultRoute(vid, itemType), { headers: { authorization: 'Bearer ' + target.token } });
    if (!res.ok) throw new WorkerError('UNAVAILABLE', '无法读取该条目详情');
    return sliceText(await res.json(), args.textOffset);
  };
  const action = args.cardAction;
  if (action === 'approve' || action === 'reject') {
    if (isBatch && targetBatchItem) {
      const targetType = targetBatchItem.type || type;
      const liveItem = card.items?.find(i => i.versionId === targetBatchItem.versionId);
      if (!liveItem || liveItem.state !== 'candidate') throw new WorkerError('CONFLICT', '该条目的状态已变化，请刷新核对');
      itemCard = sliceText(await asUser(itemResultRoute(targetBatchItem.versionId, targetType), {
        verdict: action, expectedCurrent: liveItem.expectedCurrent ?? targetBatchItem.expectedCurrent ?? null,
        note: action === 'reject' ? args.note : undefined, operationId: 'card-' + mac + '-' + targetBatchItem.versionId + '-' + action
      }), args.textOffset);
      card = await asUser(batchRoute, batchRefPayload);
    } else {
      if (initialState !== 'candidate') throw new WorkerError('CONFLICT', '请刷新卡片后核对当前版本');
      if (isBatch) {
        const pendingItems = batchItems
          .map(bi => ({ type: bi.type || type, versionId: bi.versionId, expectedCurrent: card.items?.find(ci => ci.versionId === bi.versionId)?.expectedCurrent ?? bi.expectedCurrent ?? null, state: card.items?.find(ci => ci.versionId === bi.versionId)?.state }))
          .filter(i => i.state === 'candidate')
          .map(({ type: itemType, versionId: v, expectedCurrent: e }) => ({ type: itemType, versionId: v, expectedCurrent: e }));
        if (!pendingItems.length) throw new WorkerError('CONFLICT', '没有待审核的条目，请刷新核对');
        await asUser(batchRoute, { verdict: action, items: pendingItems, note: action === 'reject' ? args.note : undefined, operationId: 'card-' + mac + '-' + action });
        card = await asUser(batchRoute, batchRefPayload);
      } else {
        card = await asUser(route, { verdict: action, expectedCurrent, note: action === 'reject' ? args.note : undefined, operationId: 'card-' + mac + '-' + action });
      }
    }
  } else if (action === 'link') {
    const linkItem = (args.versionId && card.items?.find(i => i.versionId === args.versionId)) || card.items?.[0] || card;
    const res = await post(target, { jsonrpc: '2.0', id: 'card-link', method: 'tools/call', params: { name: 'open_workbench', arguments: { projectId, type: linkItem.type || card.type, versionId: linkItem.versionId } } });
    if (res?.result?.isError || !res?.result?.structuredContent?.url) throw new WorkerError('UNAVAILABLE','打开链接失败');
    return res.result.structuredContent;
  } else if (action === 'chunk') {
    const targetItem = (args.versionId && (card.items?.find(i => i.versionId === args.versionId) || card.alternatives?.find(a => a.versionId === args.versionId))) || card;
    const offset = args.offset;
    if (!targetItem.file || !Number.isSafeInteger(offset) || offset < 0 || offset >= targetItem.file.size) throw new WorkerError('INVALID', '素材读取位置无效');
    const end = Math.min(offset + 192 * 1024, targetItem.file.size) - 1;
    const res = await fetch(target.url + '/api/projects/' + projectId + '/media/' + targetItem.versionId + '/file', {
      headers: { authorization: 'Bearer ' + target.token, range: 'bytes=' + offset + '-' + end } });
    if (res.status !== 206 || Number(res.headers.get('content-length')) !== end-offset+1) throw new WorkerError('UNAVAILABLE', '素材读取失败');
    return { data: Buffer.from(await res.arrayBuffer()).toString('base64'), next: end + 1 };
  } else if (action === 'inline_preview') {
    const targetItem = (args.versionId && (card.items?.find(i => i.versionId === args.versionId) || card.alternatives?.find(a => a.versionId === args.versionId))) || card;
    if (targetItem.file) {
      const res = await fetch(target.url + '/api/projects/' + encodeURIComponent(projectId) + '/media/' + encodeURIComponent(targetItem.versionId) + '/inline', {
        headers: { authorization: 'Bearer ' + target.token }
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.dataUrl) throw new WorkerError('UNAVAILABLE', body?.error?.message || '无法准备手机预览');
      inlineUrl = body.dataUrl;
    } else if (isBatch && targetBatchItem) {
      itemCard = await fetchItemCard(targetBatchItem.versionId, targetBatchItem.type || type);
    }
  } else if (action === 'refresh') {
    if (isBatch && targetBatchItem) itemCard = await fetchItemCard(targetBatchItem.versionId, targetBatchItem.type || type);
  } else throw new WorkerError('INVALID', '未知的结果卡操作');
  sliceText(card, args.textOffset);
  return { card, ...(itemCard && { itemCard }), ...(inlineUrl && { inlineUrl }), cardKey: initialState === 'preview_only' ? args.cardKey : sealCard(card, target.token) };
}

function signPermission(value, token) {
  const data = Buffer.from(JSON.stringify(value)).toString('base64url');
  return data + '.' + createHmac('sha256', token).update('image-consent:' + data).digest('base64url');
}
async function confirmImage(args) {
  const target = await ensure();
  const [data, mac, extra] = String(args.cardKey || '').split('.');
  const expected = createHmac('sha256', target.token).update('image-consent:' + data).digest('base64url');
  if (extra !== undefined || !mac || !/^[A-Za-z0-9_-]{43}$/.test(mac) || !timingSafeEqual(Buffer.from(mac), Buffer.from(expected)))
    throw new WorkerError('FORBIDDEN','出图确认卡无效');
  const signed = JSON.parse(Buffer.from(data, 'base64url'));
  if (signed.projectId !== args.projectId) throw new WorkerError('FORBIDDEN','作品与出图确认卡不符');
  return asUser('/api/projects/' + encodeURIComponent(signed.projectId) + '/confirm-image', signed);
}
const internal = {
  _confirm_image: confirmImage,
  _result_action: cardAction,
  _runner_pong: () => { noteBridge(); return { ok: true, ts: lastBridgeSeen }; },
  _runner_poll: () => { noteBridge(); return runnerApi({ action: 'poll' }); },
  _runner_ack: args => { noteBridge(); return runnerApi({ ...args, action: 'ack' }); },
  _turn_usage: args => runnerApi({ ...args, action: 'turn_usage' }),
  _runner_session: args => runnerApi({ projectId: args.projectId, sessionId: args.sessionId, action: 'session' }),
  async _settings_load(args) {
    const query = args.projectId ? '?projectId=' + encodeURIComponent(args.projectId) : '';
    const routing = await asUser('/api/routing' + query);
    const liveInfo = owned ? null : modules.launcher.readServiceFile(modules.workspace);
    return {
      ...routing,
      service: link.url,
      lanAccess: resolveLanEnabled(modules.workspace),
      remoteService: owned?.getRemoteUrl?.() ?? owned?.remoteUrl ?? liveInfo?.remoteUrl ?? null,
      runsService: Boolean(owned)
    };
  },
  async _settings_save(args) {
    if (args.capability === 'lanAccess') {
      modules.workspace.setLanAccess(Boolean(args.value));
      if (owned) {
        await owned.close().catch(() => {});
        owned = await startOwnedService(modules.workspace, modules.launcher, modules.server);
        session = null;
        const { token, file } = credential(modules.workspace);
        link = { url: owned.url, remoteUrl: owned.getRemoteUrl?.() ?? owned.remoteUrl ?? null, token, tokenFile: file };
        reported = false;
        await introduce();
      }
      return internal._settings_load(args);
    }
    if (args.capability === 'defaultKickoff') {
      await asUser('/api/workspace/defaults', args.value || {});
      return internal._settings_load(args);
    }
    if (args.capability === 'recommendRouting') {
      await asUser('/api/routing/recommend', args.value || { enableAutoGrant: true });
      return internal._settings_load(args);
    }
    if (args.capability === 'repairTool') {
      const repairRes = await asUser('/api/tools/repair', args.value || { action: 'rescan', tool: 'ffmpeg' });
      const loaded = await internal._settings_load(args);
      return { ...loaded, lastRepair: repairRes };
    }
    const saved = await asUser('/api/routing', { scope: 'workspace', capability: args.capability, value: args.value ?? null });
    const liveInfo = owned ? null : modules.launcher.readServiceFile(modules.workspace);
    return {
      ...saved,
      service: link.url,
      lanAccess: resolveLanEnabled(modules.workspace),
      remoteService: owned?.getRemoteUrl?.() ?? owned?.remoteUrl ?? liveInfo?.remoteUrl ?? null,
      runsService: Boolean(owned)
    };
  },
  // The plugin runtime and its settings page both report Cindy's media catalog.
  async _catalog_report(args) {
    await introduce();
    const result = await forward({ jsonrpc: '2.0', id: 'cat', method: 'tools/call',
      params: { name: 'report_host', arguments: { ...baseReport, catalog: args.catalog ?? {} } } });
    if (result?.result?.isError) throw new WorkerError(result.result.structuredContent.error.code, result.result.structuredContent.error.message);
    return result.result.structuredContent;
  },
  async _agent_models_report(args) {
    await ensure();
    return asUser('/api/perception/models', { host: args.host || 'cindy', models: Array.isArray(args.models) ? args.models : [] });
  }
};

function status() {
  return {
    pluginVersion: VERSION, serviceVersion,
    oralAsr: modules?.oral.oralAsrStatus(),
    service: link ? link.url : null,
    remoteService: owned?.getRemoteUrl?.() ?? owned?.remoteUrl ?? link?.remoteUrl ?? null,
    lanAccess: modules ? resolveLanEnabled(modules.workspace) : null,
    runsService: Boolean(owned),
    runnerConnected: Date.now() - lastRunnerPoll < 30000,
    bridgeConnected: isBridgeAlive(),
    workspace: modules ? modules.workspace.home : null,
    credentialFile: link ? link.tokenFile : null,
    node: process.version,
    reported
  };
}

const toolError = (code, message) => ({
  isError: true,
  content: [{ type: 'text', text: JSON.stringify({ error: { code, message } }) }],
  structuredContent: { error: { code, message } }
});

async function handle(message) {
  const { id, method } = message;
  const isRequest = Object.hasOwn(message, 'id');
  const reply = result => isRequest && write({ jsonrpc: '2.0', id, result });
  switch (method) {
    case 'initialize':
      return reply({ protocolVersion: message.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} },
        serverInfo: { name: 'openbacklot-cindy', version: VERSION } });
    case 'ping':
      return reply({});
    case 'tools/list': {
      try {
        const listed = await forward(message);
        const tools = (listed?.result?.tools ?? []).filter(t => t.name !== 'report_host');
        return reply({ tools });
      } catch (error) {
        return isRequest && write({ jsonrpc: '2.0', id, error: { code: -32001, message: error.message } });
      }
    }
    case 'tools/call': {
      const name = message.params?.name;
      if (name === 'service_status') {
        try { await ensure(); await introduce(); } catch (error) { return reply({ ...toolError(error.code ?? 'FAILED', error.message), structuredContent: { error: { code: error.code ?? 'FAILED', message: error.message }, ...status() } }); }
        if (!isBridgeAlive()) pingBridge();
        const mismatch = serviceVersion && serviceVersion !== VERSION;
        const body = { ...status(), guidance: mismatch
          ? { owner: 'agent', message: '插件版本 ' + VERSION + '，当前连接的服务版本 ' + serviceVersion + '。请先核对运行中的服务，避免按新版规则操作旧服务。' }
          : { owner: 'done', message: '本机服务已连接，可继续原任务。' } };
        return reply({ content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body });
      }
      if (name === 'report_host') return reply(toolError('FORBIDDEN', '宿主能力由插件自动上报'));
      if (Object.hasOwn(internal, name)) {
        try {
          await ensure();
          const body = await internal[name](message.params?.arguments ?? {});
          // Keep private keys and video data out of the text channel.
          const text = name === '_result_action' && message.params?.arguments?.cardAction === 'chat_edit'
            ? '剪辑卡已更新' : JSON.stringify(body);
          return reply({ content: [{ type: 'text', text }], structuredContent: body });
        } catch (error) { return reply(toolError(error.code ?? 'FAILED', error.message)); }
      }
      try {
        await introduce();
        const args = message.params.arguments ?? {};
        const installing = name === 'manage_project' && args.action === 'repair_tools' &&
          (args.repairAction ?? args.options?.repairAction) === 'install';
        const progress = installing ? setInterval(() => log('正在配置本机媒体工具…'), 45000) : null;
        let answer;
        try { answer = await forward(message); }
        finally { if (progress) clearInterval(progress); }
        if (answer?.error) return reply(toolError('MCP_ERROR', answer.error.message));
        if (name === 'compose_episode' && message.params.arguments?.action === 'chat_edit' && !answer.result?.isError) {
          const args = message.params.arguments;
          const card = answer.result?.structuredContent?.editCard;
          if (!card || card.projectId !== args.projectId || card.episode !== Number(args.episode) ||
              (args.sessionId && args.sessionId !== card.sessionId))
            throw new WorkerError('CONFLICT', '剪辑建议与请求的作品、集数或草稿不一致');
          answer.result._meta = { cardKey: sealEditCard(card, (await ensure()).token) };
          return reply(answer.result);
        }
        if (!answer.result?.isError && answer.result?.structuredContent?.resultCard) {
          const card = answer.result.structuredContent.resultCard;
          answer.result._meta = { cardKey: sealCard(card, (await ensure()).token) };
        }
        // Sample decisions belong to the plan. This key grants playback, never ordinary media approval.
        const choiceBody = answer.result?.structuredContent;
        if (name === 'complete_task' && choiceBody?.choiceCard?.sample?.mediaId && !answer.result.isError) {
          answer.result._meta = { cardKey: sealCard({ projectId: choiceBody.projectId, type: 'media',
            versionId: choiceBody.choiceCard.sample.mediaId, state: 'preview_only' }, (await ensure()).token) };
        }
        const p = answer.result?.structuredContent?.choiceCard?.permission;
        if (p && name === 'complete_task') {
          answer.result._meta = { consentKey: signPermission({ ...p.address, id: p.id, scope: p.scope }, (await ensure()).token) };
        }
        return reply(answer.result);
      } catch (error) {
        return reply(toolError(error.code ?? 'SERVICE_UNAVAILABLE', error.message));
      }
    }
    default:
      if (method?.startsWith('notifications/')) return;
      return isRequest && write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } });
  }
}

async function shutdown() {
  if (owned && modules) {
    try {
      const info = modules.launcher.readServiceFile(modules.workspace);
      if (info?.pid === process.pid) fs.rmSync(modules.workspace.serviceFile, { force: true });
    } catch {}
    await owned.close().catch(() => {});
  }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

readline.createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); }
  catch { return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  handle(message).catch(error => {
    log('unexpected', error?.stack ?? error);
    if (Object.hasOwn(message, 'id')) write({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: String(error?.message ?? error) } });
  });
}).on('close', shutdown);

// Resident: bring the service up as soon as the plugin is enabled, so the workbench is reachable.
function pingBridge() {
  lastPingAt = Date.now();
  try { write({ jsonrpc: '2.0', method: 'openbacklot/ping', params: {} }); } catch {}
}
async function pollPlans() {
  let nextDelay = 3000;
  try {
    const started = Date.now();
    const { commands = [], epoch } = await runnerApi({
      action: 'poll', source: 'worker', waitMs: 3000, knownEpoch,
      bridgeAlive: isBridgeAlive(), bridgeTimedOut
    });
    lastRunnerPoll = Date.now();
    if (epoch != null) knownEpoch = epoch;
    const hasActionable = commands.some(c => c.phase !== 'watch');
    if (pendingReadySince && Date.now() - pendingReadySince > 4000) bridgeTimedOut = true;
    if (commands.length) {
      if (hasActionable && !pendingReadySince) pendingReadySince = Date.now();
      write({ jsonrpc: '2.0', method: 'openbacklot/plan-ready', params: {} });
      if (bridgeTimedOut) nextDelay = 3000;
      else if (hasActionable) nextDelay = 250;
      else nextDelay = Date.now() - started >= 1500 ? 50 : 2500;
    } else {
      pendingReadySince = 0;
      const pingInterval = lastBridgeSeen === 0 ? 1500 : 15000;
      if (Date.now() - lastPingAt >= pingInterval) pingBridge();
      nextDelay = Date.now() - started >= 500 ? 50 : 2500;
    }
  } catch (error) { /* A stopped service or revoked host cannot dispatch. Recheck on the next tick. */ }
  setTimeout(pollPlans, nextDelay).unref();
}
ensure().then(introduce).catch(error => log('startup:', error.code ?? '', error.message)).finally(() => {
  pingBridge();
  pollPlans();
});
