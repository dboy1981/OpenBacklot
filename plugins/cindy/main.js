// Forward every declared tool to the bundled OpenBacklot MCP worker.
// The worker answers with MCP results; structuredContent is handed to the Agent as-is.
// Settings page ↔ worker. The page cannot reach the network; it asks here over the plugin's own
// channel. Requests are retried by the page, so answers are cached by reqId.
var channel = new BroadcastChannel('openbacklot');
var answered = new Map();
var SETTINGS_ACTIONS = {
  load: '_settings_load',
  save: '_settings_save',
  catalog: '_catalog_report',
  agentModels: '_agent_models_report',
  openWorkbench: '_workbench_open',
  mintTicket: '_workbench_ticket',
  revokeSessions: '_sessions_revoke'
};
channel.onmessage = async function (event) {
  var m = event.data || {};
  if (m.type !== 'req' || !m.reqId || !SETTINGS_ACTIONS[m.action]) return;
  if (answered.has(m.reqId)) {
    var done = await answered.get(m.reqId);
    channel.postMessage(done);
    return;
  }
  var work = (async function () {
    var r = await cindy.node.request({ method: 'tools/call', params: { name: SETTINGS_ACTIONS[m.action], arguments: m.payload || {} }, timeoutMs: 30000 });
    if (!r.ok) return { type: 'res', reqId: m.reqId, ok: false, error: { code: r.errorCode || 'WORKER_UNAVAILABLE', message: r.message || '本机进程未响应' } };
    var res = r.result || {};
    if (res.isError) return { type: 'res', reqId: m.reqId, ok: false, error: (res.structuredContent || {}).error || { message: '失败' } };
    return { type: 'res', reqId: m.reqId, ok: true, result: res.structuredContent };
  })();
  answered.set(m.reqId, work);
  if (answered.size > 200) answered.delete(answered.keys().next().value);
  channel.postMessage(await work);
};

// Only opaque read digests. Never infer write bases, leases, permissions or order IDs.
// One key per conversation, project and requested slice. No disk persistence.
var readDigests = new Map();
function readDigestSlots(tool, args, session) {
  if (!session || !args.projectId) return [];
  if (tool === 'get_plan' && args.includeSteps === false && !args.includeOverview) {
    const slots = [{ key: JSON.stringify([session, args.projectId, 'plan_meta']), arg: 'knownPlanMetaDigest', read: b => b?.planMetaDigest }];
    if (args.resume && !args.knownRevisions)
      slots.push({ key: JSON.stringify([session, args.projectId, tool]), arg: 'knownShotContext', read: b => b?.shotContextKey });
    return slots;
  }
  if (tool === 'production_plan' && (args.action == null || args.action === 'status') && args.planId && args.includeDetails !== true)
    return [{ key: JSON.stringify([session, args.projectId, 'plan_snapshot', args.planId]), arg: 'knownPlanDigest', read: b => b?.planDigest }];
  if (tool === 'get_writing_guide' && args.includeStatic === false && !args.taskId && !args.includeSchema && !args.includeExample && !args.shot && !args.shots && !args.range && !args.mode)
    return [{ key: JSON.stringify([session, args.projectId, tool, args.kind, args.episode]), arg: 'knownGuideDigest', read: b => b?.guideDigest }];
  if (tool === 'prepare_generation' && args.includeDetails !== true)
    return [
      { key: JSON.stringify([session, args.projectId, 'gen_preferences']), arg: 'knownPreferenceKey', read: b => b?.preferenceKey },
      { key: JSON.stringify([session, args.projectId, 'gen_creative']), arg: 'knownCreativeDigest', read: b => b?.creativeDigest }
    ];
  if ((tool === 'inspect_review_media' || (tool === 'attach_media' && args.inspect)) && args.includeDetails !== true) {
    const slots = [];
    if (args.includeRubric !== true) {
      slots.push({
        key: JSON.stringify([session, args.projectId, 'review_checklist', args.use ?? (args.asset ? 'asset' : 'video')]),
        arg: 'knownChecklistDigest',
        read: b => tool === 'attach_media' ? b?.inspection?.checklistDigest : b?.checklistDigest
      });
    }
    if (args.includeGuidelines !== true) {
      slots.push({
        key: JSON.stringify([session, args.projectId, 'review_guidelines', args.asset ? ('asset:' + args.asset) : 'shot']),
        arg: 'knownGuidelinesDigest',
        read: b => tool === 'attach_media' ? b?.inspection?.guidelinesDigest : b?.guidelinesDigest
      });
    }
    return slots;
  }
  return [];
}

// Only keep references for successful OB calls or a dispatch made by this plugin.
// No message text, tool payloads or unrelated session history enter the usage ledger.
const usageTurns = new Map();
const pendingUsage = new Map();
const sessionHealth = new Map();
const HEAVY_SHOT_TOOLS = new Set(['prepare_generation', 'attach_media', 'inspect_review_media', 'compose_episode']);
const ALERT_TARGET_TOOLS = new Set(['prepare_generation', 'inspect_review_media', 'production_plan', 'get_media', 'compose_episode']);
function getSessionHealth(id) {
  if (!id) return null;
  let h = sessionHealth.get(id);
  if (!h) {
    if (sessionHealth.size >= 128) sessionHealth.delete(sessionHealth.keys().next().value);
    h = { lastCacheRead: 0, shotCalls: 0, lastAlertAtCall: null, contextTokens: 0, turnEdits: 0, turnShots: 0 };
    sessionHealth.set(id, h);
  }
  return h;
}
function isWorkerSessionContext(sessionContext) {
  return Boolean(sessionContext?.is_subagent || ['orca_worker', 'plugin_task', 'subagent'].includes(sessionContext?.task_kind));
}
// Reading state, collecting a result and stopping work always stay possible in the main conversation.
const LIGHT_EDIT_OPS = new Set(['read', 'delegate', 'cancel', 'learning', 'undo', 'redo', 'compare', 'adopt', 'discard', 'batch_status', 'visionStatus']);
const LONG_CONTEXT = 120000;
async function delegateRequired(tool, sessionContext, args) {
  const id = sessionContext?.session_id;
  if (!id || !args.projectId || isWorkerSessionContext(sessionContext) || ['worker', 'reviewer'].includes(usageTurns.get(id)?.role)) return null;
  const isEdit = tool === 'compose_episode' && args.action === 'edit' && !LIGHT_EDIT_OPS.has(args.cutPlan?.op ?? 'read');
  // Only new shots are held back. Delivering, checking or reviewing a paid result is never blocked.
  const isShot = tool === 'prepare_generation';
  if (!isEdit && !isShot) return null;
  const h = getSessionHealth(id);
  const long = h.contextTokens >= LONG_CONTEXT;
  const used = isEdit ? h.turnEdits : h.turnShots;
  const limit = isEdit ? (long ? 4 : 10) : (long ? 3 : 6);
  if (used >= limit) {
    // An older service or a lost connection must not stop the work.
    const gate = await runnerRequest('_delegate_gate', { projectId: args.projectId }).catch(() => null);
    if (gate?.enforce && gate.available) return {
      used,
      message: '这段对话已经较长，继续在这里' + (isEdit ? '剪辑' : '逐镜制作') + '会反复读取整段上下文。' + (gate.active
        ? '本作品已有独立任务在进行，用 compose_episode(action="edit", projectId, episode, cutPlan={op:"delegate", id:"' + gate.active + '", waitMs:45000}) 取回结果。'
        : '请改用 compose_episode(action="edit", projectId, episode, cutPlan={op:"delegate", brief:"剩余目标、用户的具体要求、素材或镜头编号"}) 交给独立任务，已保存的进度会接着用。') +
        '用户想留在当前对话时，可在工作台的作品设置把「长对话处理方式」改为只提醒。'
    };
  }
  if (isEdit) h.turnEdits++; else h.turnShots++;
  return null;
}
// The largest single request of the main conversation is its real context size. The turn total adds up every re-read.
function largestRequest(usage) {
  let max = 0;
  for (const row of Array.isArray(usage?.requests) ? usage.requests : []) {
    if (row?.agentRole === 'subagent' || row?.includedInTurnTotal === false) continue;
    const size = ['inputTokens', 'cacheReadTokens', 'cacheCreationTokens'].reduce((n, k) => n + (Number.isSafeInteger(row?.[k]) && row[k] > 0 ? row[k] : 0), 0);
    if (size > max) max = size;
  }
  return max;
}
function checkContextBudgetAlert(tool, sessionContext, args = {}) {
  const id = sessionContext?.session_id;
  if (!id || isWorkerSessionContext(sessionContext)) return null;
  // Handing work over, or collecting its result, is what the alert asks for.
  if (tool === 'compose_episode' && args.cutPlan?.op === 'delegate') return null;
  const h = getSessionHealth(id);
  const heavyMediaList = tool === 'get_media' && (args.scope === 'episode' || args.scope === 'asset' || (args.scope == null && args.shot == null));
  if (HEAVY_SHOT_TOOLS.has(tool) || heavyMediaList) h.shotCalls++;
  if (!ALERT_TARGET_TOOLS.has(tool)) return null;
  const critical = h.lastCacheRead >= 100000 || h.shotCalls >= 4;
  const bloated = critical || h.lastCacheRead >= 60000 || h.shotCalls >= 2;
  if (!bloated) return null;
  if (h.lastAlertAtCall != null && h.shotCalls - h.lastAlertAtCall < 3) return null;
  h.lastAlertAtCall = h.shotCalls;
  return {
    level: critical ? 'critical' : 'warn',
    code: 'MAIN_SESSION_BLOATED',
    ...(critical && { stopMainSessionLoop: true }),
    shotToolCalls: h.shotCalls,
    ...(h.lastCacheRead > 0 ? { lastCacheReadTokens: h.lastCacheRead } : {}),
    action: critical
      ? '主会话上下文已严重膨胀（继续逐镜执行会呈平方级浪费 cache_read Token）。立即停止在主会话内执行逐镜出图/出片、Read 抽帧图或原地轮询：改为按 1–3 镜委派全新短上下文子 Agent（仅回 ≤200 字 JSON，不回传原图或完整响应），剪辑和剩余镜头也可用 compose_episode(action="edit", cutPlan={op:"delegate", brief}) 交给独立任务，或在工作台将连续制作方式设为后台 runner="cindy"（现已按镜头自动轮换零历史隔离线程）。'
      : '当前主会话已累计多次逐镜操作或上下文已膨胀，严禁继续在主会话 Read 抽帧图或原地轮询出片。请将后续单镜生成、wait_result 阻塞等待与审片委派给独立短上下文子 Agent（仅回 ≤200 字 JSON 回执），或切后台 runner="cindy"（按镜头自动轮换零历史线程）。'
  };
}
function attachContextAlert(result, body, alert) {
  if (!alert) return null;
  if (result?.content?.length === 1 && result.content[0]?.type === 'text' && typeof result.content[0].text === 'string') {
    try {
      const parsed = JSON.parse(result.content[0].text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsed.contextBudgetAlert = alert;
        return { content: [{ type: 'text', text: JSON.stringify(parsed) }] };
      }
    } catch {}
  }
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    return { ...body, contextBudgetAlert: alert };
  }
  return null;
}
const usageFields = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens'];
function measuredUsage(usage) {
  const out = {};
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  const read = (row, key) => row?.[key] ?? (key === 'cacheCreationTokens' ? row?.cacheCreateTokens : undefined);
  // An aggregate can be partial. Never add its segments twice or count a
  // separately settled subagent as part of this turn.
  for (const key of usageFields) {
    const total = read(usage, key);
    if (valid(total)) out[key] = total;
    else if (Array.isArray(usage?.requests) && usage.segmentsComplete !== false) {
      for (const row of usage.requests) {
        const n = read(row, key);
        if (row?.includedInTurnTotal !== false && valid(n)) out[key] = (out[key] ?? 0) + n;
      }
    }
  }
  return out;
}
function usageStage(tool, args) {
  if (['record_review', 'inspect_review_media'].includes(tool)) return 'review';
  if (['record_generation', 'attach_media', 'prepare_generation'].includes(tool)) return 'generation';
  if (tool === 'compose_episode') return 'edit';
  if (tool === 'edit_storyboard' || ['storyboard', 'board', 'blocking', 'shot_prompt', 'shot_expression'].includes(args.kind)) return 'board';
  if (['episode', 'story_state', 'outline'].includes(args.kind)) return 'script';
  if (args.kind === 'assets' || args.scope === 'asset') return 'assets';
  if (args.kind === 'director') return 'director';
  return null;
}
function rememberUsage(map, id, item) {
  if (!id) return;
  if (!map.has(id) && map.size >= 512) map.delete(map.keys().next().value);
  map.set(id, item);
}
function takeDispatch(id) {
  const row = pendingUsage.get(id);
  pendingUsage.delete(id);
  return row && Date.now() - row.at < 300000 ? row : null;
}
async function noteUsageCall(msg, args, body, context, calledAt) {
  await usageRestored;
  const id = context?.session_id;
  const projectId = args.projectId || (msg.tool === 'manage_project' && ['open', 'create'].includes(args.action) && body?.projectId);
  if (!id || !projectId || context.workdir_is_read_only || !msg.callId) return;
  const turn = usageTurns.get(id) || takeDispatch(id) || {
    projectId, key: 'call-' + msg.callId, role: isWorkerSessionContext(context) ? 'worker' : 'chat',
    targets: [], at: calledAt
  };
  if (turn.projectId !== projectId) turn.mixed = true;
  const target = {
    stage: usageStage(msg.tool, args),
    episode: args.episode ?? body?.task?.episode ?? body?.plan?.spec?.episode,
    shot: args.shot ?? args.seq,
    asset: !!args.asset || args.scope === 'asset',
    mediaId: args.mediaId ?? body?.media?.id,
    generationId: args.generationId ?? body?.generationId ?? body?.generation?.id ?? body?.reservation?.generation?.id ?? body?.reservation?.id,
    reviewId: args.reviewId ?? body?.review?.id,
    slot: body?.generation?.slot ?? body?.media?.slot
  };
  // Long productions often poll the same shot hundreds of times.
  const fingerprint = JSON.stringify(target);
  if (!turn.seen) turn.seen = new Map();
  if (!turn.seen.has(fingerprint)) {
    if (turn.targets.length < 512) turn.seen.set(fingerprint, turn.targets.push(target) - 1);
    else turn.overflow = true;
  }
  // A subagent works alongside the main conversation, so its calls say nothing about the main requests.
  if (!context.is_subagent && turn.seen.has(fingerprint) && (turn.marks ??= []).length < 2000)
    turn.marks.push([calledAt, turn.seen.get(fingerprint)]);
  rememberUsage(usageTurns, id, turn);
  saveUsageTurns();
}
// Requests carry their start time. Each one is charged to the first OB call that followed it in the
// same conversation; requests without a time or a following call stay unassigned.
function usageParts(turn, usage) {
  const marks = [...(turn.marks || [])].sort((a, b) => a[0] - b[0]);
  const sums = new Map();
  for (const row of Array.isArray(usage?.requests) ? usage.requests : []) {
    if (!Number.isFinite(row?.requestStartedAt) || row.agentRole === 'subagent' || row.includedInTurnTotal === false) continue;
    const mark = marks.find(m => m[0] >= row.requestStartedAt);
    if (!mark) continue;
    const sum = sums.get(mark[1]) || {};
    for (const key of usageFields) if (Number.isSafeInteger(row[key]) && row[key] >= 0) sum[key] = (sum[key] ?? 0) + row[key];
    sums.set(mark[1], sum);
  }
  return [...sums].map(([target, sum]) => ({ target, usage: sum }));
}
// An update or a restart can replace this page in the middle of a long turn. Keep the open turns
// in the plugin's own settings store, so what was done before it still counts.
const usageRestored = (async () => {
  try {
    const saved = (await (await fetch('/kv')).json()).usageTurns;
    for (const [id, turn] of Array.isArray(saved) ? saved : []) {
      if (usageTurns.has(id) || !Array.isArray(turn?.targets) || !(Date.now() - turn.at < 86400000)) continue;
      usageTurns.set(id, { ...turn, seen: new Map(turn.targets.map((t, i) => [JSON.stringify(t), i])) });
    }
  } catch {}
})();
let usageSaving = Promise.resolve(), usageSaveQueued = false;
function saveUsageTurns() {
  if (usageSaveQueued) return;
  usageSaveQueued = true;
  usageSaving = usageSaving.then(async () => {
    usageSaveQueued = false;
    try {
      const kept = await (await fetch('/kv')).json();
      const rows = [...usageTurns].map(([id, { seen, ...turn }]) => [id, turn]);
      let body = JSON.stringify({ ...kept, usageTurns: rows });
      while (rows.length && new TextEncoder().encode(body).length > 60000) {
        rows.shift();
        body = JSON.stringify({ ...kept, usageTurns: rows });
      }
      await fetch('/kv', { method: 'PUT', body });
    } catch {}
  });
}
async function handleUsageEvent(msg) {
  await usageRestored;
  if (msg.dropped) { usageTurns.clear(); pendingUsage.clear(); saveUsageTurns(); }
  const data = msg.data || {}, id = data.sessionId;
  if (!id) return;
  if (msg.name === 'did-turn-start') {
    usageTurns.delete(id);
    const health = sessionHealth.get(id);
    if (health) health.turnEdits = health.turnShots = 0;
    const dispatch = takeDispatch(id);
    if (dispatch) rememberUsage(usageTurns, id, dispatch);
    saveUsageTurns();
    return;
  }
  if (msg.name !== 'did-turn-end') return;
  const measured = measuredUsage(data.usage);
  if (measured.cacheReadTokens != null) {
    const h = getSessionHealth(id);
    if (h) h.lastCacheRead = measured.cacheReadTokens;
  }
  const context = largestRequest(data.usage);
  if (context) getSessionHealth(id).contextTokens = context;
  const turn = usageTurns.get(id) || takeDispatch(id);
  usageTurns.delete(id);
  if (turn) saveUsageTurns();
  if (!turn || turn.mixed) return;
  const receipt = {
    projectId: turn.projectId, key: turn.key, role: turn.role,
    targets: turn.overflow ? [{ stage: 'mixed' }] : turn.targets,
    engine: data.agent, model: data.model, reason: data.endReason, usage: measured,
    parts: turn.overflow ? [] : usageParts(turn, data.usage)
  };
  // Idempotent even if the worker saved the row before a connection was lost.
  try { await runnerRequest('_turn_usage', receipt); }
  catch {
    try { await runnerRequest('_turn_usage', receipt); }
    catch { console.warn('OpenBacklot 本轮用量未能写入作品。'); }
  }
}

async function runHostToolCall(msg) {
  const calledAt = Date.now();
  if (['manage_project', 'open_workbench', 'prepare_generation', 'service_status'].includes(msg.tool)) {
    await syncMediaCatalog().catch(() => {});
  }
  // The host tells which conversation is calling. Remember it per work, so a plan started "in this conversation"
  // can be continued here instead of in a new task. The field itself never reaches the service.
  const { session_context: sessionContext, ...toolArgs } = msg.args || {};
  if ((msg.tool === 'inspect_review_media' || (msg.tool === 'attach_media' && toolArgs.inspect)) && toolArgs.compactFrames == null)
    toolArgs.compactFrames = true;
  // The workbench and other MCP clients retain their full default view.
  if (msg.tool === 'get_media' && toolArgs.generationId && toolArgs.includeDetails == null)
    toolArgs.includeDetails = false;
  if (msg.tool === 'get_plan' && toolArgs.includeSteps == null && !toolArgs.includeOverview)
    toolArgs.includeSteps = false;
  if (msg.tool === 'compose_episode' && toolArgs.includeDetails == null &&
      [undefined, 'compose', 'status', 'viewer_cut'].includes(toolArgs.action))
    toolArgs.includeDetails = false;
  await noteSession(toolArgs.projectId, sessionContext && sessionContext.session_id);
  const handover = await delegateRequired(msg.tool, sessionContext, toolArgs);
  if (handover) {
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: false, errorCode: 'DELEGATE_REQUIRED', message: handover.message });
    return;
  }
  // Cindy 插件随包内置了 manual/guide-* 静态写作手册；未显式要求全量时默认以 delta 模式调用，省去 80%+ 静态规则重复回传。
  const effectiveArgs = (msg.tool === 'get_writing_guide' &&
    toolArgs.includeStatic === undefined &&
    toolArgs.mode !== 'full' &&
    toolArgs.mode !== 'repair' &&
    toolArgs.includeSchema !== true &&
    toolArgs.includeExample !== true)
    ? { ...toolArgs, includeStatic: false }
    : toolArgs;
  const digestSlots = readDigestSlots(msg.tool, effectiveArgs, sessionContext?.session_id);
  for (const slot of digestSlots) {
    if (effectiveArgs[slot.arg] == null && readDigests.has(slot.key))
      effectiveArgs[slot.arg] = readDigests.get(slot.key);
  }
  const nodeTimeout = (() => {
    if (msg.tool === 'manage_project' && toolArgs.action === 'repair_tools' &&
      (toolArgs.repairAction ?? toolArgs.options?.repairAction) === 'install') {
      return { timeoutMs: 120000, maxTotalMs: 900000 };
    }
    if (msg.tool === 'compose_episode') {
      if (toolArgs.action === 'edit') {
        const editWait = Number(toolArgs.cutPlan?.waitMs);
        if (toolArgs.cutPlan?.op === 'pipeline') {
          const total = Number.isFinite(editWait) && editWait > 0 ? editWait : 120000;
          return { timeoutMs: Math.min(300000, Math.max(60000, total + 60000)) };
        }
        if (Number.isFinite(editWait) && editWait > 0) {
          return { timeoutMs: Math.min(240000, Math.max(60000, editWait + 45000)) };
        }
      } else if (Number.isFinite(Number(toolArgs.wait)) && Number(toolArgs.wait) > 0) {
        return { timeoutMs: Math.min(660000, Math.max(60000, Number(toolArgs.wait) * 1000 + 60000)) };
      }
    }
    return { timeoutMs: 60000 };
  })();
  const response = await cindy.node.request({
    method: 'tools/call',
    callId: msg.callId,
    params: { name: msg.tool, arguments: effectiveArgs },
    ...nodeTimeout
  });
  if (!response.ok) {
    await cindy.send({
      type: 'tool-result', callId: msg.callId, ok: false,
      errorCode: 'WORKER_UNAVAILABLE',
      message: 'OpenBacklot 本机进程未响应：' + (response.message || '未知原因') + '。先核对本机服务和原任务状态，再决定是否重试。'
    });
    return;
  }
  const result = response.result || {};
  let compactBody = null;
  if (result.content?.length) {
    const text = result.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
    try { compactBody = JSON.parse(text); } catch {}
  }
  let body = result.structuredContent;
  if (body === undefined) {
    body = compactBody ?? { text: (result.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n') };
  }
  if (result.isError) {
    const error = (body && body.error) || {};
    const details = error.details ? ' 详情：' + JSON.stringify(error.details) : '';
    await cindy.send({
      type: 'tool-result', callId: msg.callId, ok: false,
      errorCode: error.code || 'FAILED',
      message: (error.message || '调用失败') + details + (error.guidance ? '。下一步：' + JSON.stringify(error.guidance) : '')
    });
    return;
  }
  if (digestSlots.length) {
    for (const slot of digestSlots) {
      const digest = slot.read(compactBody) ?? slot.read(body);
      readDigests.delete(slot.key);
      if (typeof digest === 'string' && digest.length <= 256) readDigests.set(slot.key, digest);
      if (readDigests.size > 128) readDigests.delete(readDigests.keys().next().value);
    }
  }
  await noteUsageCall(msg, toolArgs, body, sessionContext, calledAt);
  const contextAlert = checkContextBudgetAlert(msg.tool, sessionContext, effectiveArgs);
  if (result.content?.length) {
    const patched = attachContextAlert(result, null, contextAlert);
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: patched || { content: result.content } });
    return;
  }
  const patchedBody = attachContextAlert(null, body, contextAlert);
  await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: patchedBody || body });
}

cindy.onHostMessage(async function (msg) {
  if (msg.type === 'event') return handleUsageEvent(msg);
  if (msg.type !== 'tool-call') return;
  if (String(msg.tool || '').charAt(0) === '_') {
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: false, errorCode: 'TOOL_NOT_FOUND', message: '未知工具' });
    return;
  }
  return runHostToolCall(msg);
});

// The resident worker wakes this bridge when an authorized workbench plan has work.
// Read live commands again: pause, approval and cancellation can race with a notification.
var pumpingPlans = false;
var repumpPlans = false;
var cachedTaskCaps = null;
var DISPATCH_PHASES = new Set(['create', 'get', 'send']);
async function runnerRequest(name, args) {
  const rpc = await cindy.node.request({ method: 'tools/call', params: { name, arguments: args }, timeoutMs: 15000 });
  if (!rpc.ok || rpc.result?.isError) throw Error(rpc.message || rpc.result?.structuredContent?.error?.message || '续跑服务未响应');
  return rpc.result.structuredContent;
}
async function feedbackOutput(tasks, taskId, outputMessageId) {
  if (!outputMessageId) throw Error('本轮没有最终回复编号，请在 Cindy 核对原任务。');
  const cursors = new Set();
  let after;
  do {
    const page = await tasks.readMessages({ taskId, limit: 50, ...(after && { after }) });
    const message = page.items.find(m => m.id === outputMessageId && m.role === 'assistant');
    if (message && typeof message.content === 'string' && message.content.length <= 32000) return message.content;
    after = page.nextCursor;
    if (cursors.has(after)) break;
    cursors.add(after);
  } while (after);
  throw Error('尚未读到本轮可用的最终回复，请在 Cindy 核对原任务后重试。');
}
var notedSessions = {};
async function noteSession(projectId, sessionId) {
  if (typeof projectId !== 'string' || typeof sessionId !== 'string' || !sessionId) return;
  const seen = notedSessions[projectId];
  if (seen && seen.id === sessionId && Date.now() - seen.at < 20000) return;
  notedSessions[projectId] = { id: sessionId, at: Date.now() };
  try { await runnerRequest('_runner_session', { projectId: projectId, sessionId: sessionId }); }
  catch (e) { delete notedSessions[projectId]; }
}
async function runCommand(cmd) {
  const tasks = cindy.tasks;
  if (!tasks) throw Error('当前 Cindy 没有普通任务接口');
  const caps = cachedTaskCaps || (cachedTaskCaps = await tasks.capabilities());
  const delegated = cmd.kind === 'delegate';
  const readBack = delegated || ['feedback', 'perception', 'director'].includes(cmd.kind);
  switch (cmd.phase) {
    case 'create': {
      if (!['create', 'get', 'send', 'getRun'].every(op => caps.operations?.includes(op))) throw Error('当前 Cindy 缺少续跑所需的任务接口');
      if (readBack && !caps.operations.includes('readMessages')) throw Error('当前 Cindy 无法读回任务结果');
      const createOpts = readBack
        ? {
            requestKey: cmd.requestKey || ('ob-' + cmd.kind + '-' + cmd.key),
            title: cmd.title,
            ...(!delegated && { isolatedWorkspace: true }),
            ...(cmd.route && { route: cmd.route })
          }
        : {
            requestKey: cmd.requestKey || ('ob-plan-' + cmd.planId),
            title: cmd.title,
            ...(cmd.route && { route: cmd.route })
          };
      const task = await tasks.create(createOpts);
      if (cmd.retireTaskId && caps.operations?.includes('archive')) {
        await tasks.archive({ taskId: cmd.retireTaskId }).catch(() => {});
      }
      if (cmd.hidden && caps.operations?.includes('setHidden')) {
        await tasks.setHidden({ taskId: task.taskId, hidden: true }).catch(() => {});
      }
      return { taskId: task.taskId };
    }
    case 'get': {
      const task = await tasks.get({ taskId: cmd.taskId });
      return { revision: task.revision };
    }
    case 'send': {
      const canAttach = cmd.attachments?.length && caps.messageAttachments && caps.messageAttachments.maxItems > 0;
      if (cmd.kind === 'perception' && cmd.requiredAttachments &&
          (!canAttach || cmd.attachments.length !== cmd.requiredAttachments || caps.messageAttachments.maxItems < cmd.requiredAttachments))
        throw Error('审片附件不完整或超过宿主上限，已停止派发。请使用本地抽帧核对。');
      const sendPayload = {
        taskId: cmd.taskId,
        expectedRevision: cmd.revision,
        requestKey: cmd.key,
        text: cmd.text,
        ...(cmd.context && { context: cmd.context }),
        ...(canAttach && { attachments: cmd.attachments.slice(0, caps.messageAttachments.maxItems || 10) })
      };
      // The start event may arrive before tasks.send resolves.
      const dispatch = {
        projectId: cmd.projectId, key: 'dispatch-' + cmd.key, at: Date.now(),
        role: cmd.kind === 'perception' ? 'reviewer' : 'worker',
        targets: [{ stage: ({ perception: 'review', director: 'director', feedback: 'feedback', media: 'generation' })[cmd.kind],
          episode: cmd.episode, shot: cmd.shot, mediaId: cmd.context?.mediaId }]
      };
      rememberUsage(pendingUsage, cmd.taskId, dispatch);
      try {
        const run = await tasks.send(sendPayload);
        return { runId: run.runId };
      } catch (error) {
        if (pendingUsage.get(cmd.taskId) === dispatch) pendingUsage.delete(cmd.taskId);
        if (usageTurns.get(cmd.taskId) === dispatch) usageTurns.delete(cmd.taskId);
        throw error;
      }
    }
    case 'watch': {
      const run = await tasks.getRun({ runId: cmd.runId });
      if (['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status) &&
          pendingUsage.get(cmd.taskId)?.key === 'dispatch-' + cmd.key) pendingUsage.delete(cmd.taskId);
      if (readBack && run.status === 'completed') {
        // Delegated work is already saved in the project. A missing summary does not undo it.
        const output = delegated ? await feedbackOutput(tasks, cmd.taskId, run.outputMessageId).catch(() => '')
          : await feedbackOutput(tasks, cmd.taskId, run.outputMessageId);
        if (cmd.archiveOnDone && caps.operations?.includes('archive')) {
          await tasks.archive({ taskId: cmd.taskId }).catch(() => {});
        }
        return { status: run.status, output };
      }
      return { status: run.status };
    }
  }
  throw Error('未知的计划指令');
}
async function driveCommand(initialCmd) {
  let cmd = initialCmd;
  for (let step = 0; step < 6 && cmd; step++) {
    let receipt;
    try { receipt = await runCommand(cmd); }
    catch (error) {
      if (error.code === 'TASK_BUSY') break;
      const errMsg = error.message || String(error);
      const code = /exceeds plugin dispatch policy/i.test(errMsg) ? 'DISPATCH_POLICY_EXCEEDED' : error.code;
      receipt = { error: errMsg, code };
    }
    const ackRes = await runnerRequest('_runner_ack', {
      kind: cmd.kind, projectId: cmd.projectId, planId: cmd.planId, key: cmd.key, phase: cmd.phase, ...receipt
    });
    if (ackRes?.next && DISPATCH_PHASES.has(ackRes.next.phase)) {
      cmd = ackRes.next;
      continue;
    }
    break;
  }
}
async function pumpPlans() {
  if (pumpingPlans) { repumpPlans = true; return; }
  pumpingPlans = true;
  try {
    do {
      repumpPlans = false;
      const { commands } = await runnerRequest('_runner_poll', {});
      await Promise.all(commands.map(cmd => driveCommand(cmd)));
    } while (repumpPlans);
  } catch (e) { console.warn('OpenBacklot 续跑连接：' + e.message); }
  finally { pumpingPlans = false; }
}
// Read only Cindy's same-origin catalog. Opening plugin settings is optional.
var mediaCatalogSync = null;
var mediaCatalogAt = 0;
async function syncMediaCatalog() {
  if (typeof fetch !== 'function' || Date.now() - mediaCatalogAt < 120000) return;
  if (mediaCatalogSync) return mediaCatalogSync;
  mediaCatalogSync = (async () => {
    const catalog = {};
    await Promise.all(['image', 'video'].map(async type => {
      try {
        const res = await fetch('/media-models?type=' + type);
        const body = await res.json();
        if (!res.ok || !body?.ok || !Array.isArray(body.models)) return;
        const preferred = m => Number(m.id === body.defaultModelId && (!body.defaultProviderId || m.providerId === body.defaultProviderId));
        catalog[type] = body.models.map(m => ({ id: m.id, providerId: m.providerId, name: m.name || m.id, location: 'cloud' }))
          .sort((a, b) => preferred(b) - preferred(a));
      } catch { /* Keep the last catalog for a temporarily unavailable endpoint. */ }
    }));
    if (Object.keys(catalog).length) await runnerRequest('_catalog_report', { catalog });
    mediaCatalogAt = Date.now();
  })();
  try { await mediaCatalogSync; } finally { mediaCatalogSync = null; }
}

var syncedAgentModelsAt = 0;
async function syncHostAgentModels() {
  if (Date.now() - syncedAgentModelsAt < 120000) return;
  try {
    // The UI catalog includes the actual model/provider IDs and effort options.
    // tasks.models() on older hosts may return only opaque task selection keys.
    let res;
    if (typeof fetch === 'function') {
      try {
        const response = await fetch('/agent-models');
        if (response.ok) res = await response.json();
      } catch {}
    }
    if (!Array.isArray(res?.models) && typeof cindy.tasks?.models === 'function') res = await cindy.tasks.models();
    const list = Array.isArray(res) ? res : (Array.isArray(res?.models) ? res.models : []);
    if (list.length) {
      await runnerRequest('_agent_models_report', { host: 'cindy', models: list });
      syncedAgentModelsAt = Date.now();
    }
  } catch {}
}
cindy.onHostMessage(async function (msg) {
  if (msg.type !== 'event' || msg.name !== 'node-notification') return;
  if (msg.method === 'openbacklot/ping') {
    runnerRequest('_runner_pong', {}).catch(() => {});
    syncHostAgentModels().catch(() => {});
    syncMediaCatalog().catch(() => {});
    return;
  }
  if (msg.method === 'openbacklot/plan-ready') return pumpPlans();
});
syncHostAgentModels().catch(() => {});
