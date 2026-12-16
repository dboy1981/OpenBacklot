// Forward every declared tool to the bundled OpenBacklot MCP worker.
// The worker answers with MCP results; structuredContent is handed to the Agent as-is.
// Settings page ↔ worker. The page cannot reach the network; it asks here over the plugin's own
// channel. Requests are retried by the page, so answers are cached by reqId.
var channel = new BroadcastChannel('openbacklot');
var answered = new Map();
var SETTINGS_ACTIONS = { load: '_settings_load', save: '_settings_save', catalog: '_catalog_report', agentModels: '_agent_models_report' };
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

async function resultAction(args) {
  const slowEdit = args.cardAction === 'chat_edit' && ['preview', 'play', 'revise'].includes(args.editAction);
  const rpc = await cindy.node.request({ method: 'tools/call', params: { name: '_result_action', arguments: args }, timeoutMs: slowEdit ? 100000 : 30000 });
  if (!rpc.ok || rpc.result?.isError) throw Error(rpc.result?.structuredContent?.error?.message || rpc.message || '无法读取结果卡');
  return rpc.result.structuredContent;
}

var previewWrites = new Map();
async function previewFile(args, file) {
  if (!/^[a-f0-9]{64}$/.test(file.digest)) throw Error('素材摘要无效');
  const ext = (file.name.match(/\.[a-z0-9]{1,8}$/i)?.[0] || '').toLowerCase();
  // Cindy library limits each path segment to 64 chars (1 + 63); a full 64-char sha256 + ext would exceed it.
  const path = 'reviews/' + file.digest.slice(0, 48) + ext;
  if (previewWrites.has(path)) return previewWrites.get(path);
  const save = async () => {
    const library = async request => {
      const r = await cindy.library(request);
      if (!r.ok) throw Error(r.message || '无法准备媒体预览');
      return r;
    };
    await library({ op: 'open' });
    const stat = await cindy.library({ op: 'stat', path });
    if (!(stat.ok && (stat.size ?? stat.bytes) === file.size)) {
      const { streamId } = await library({ op: 'writeBegin', path, totalBytes: file.size, sha256: file.digest });
      try {
        // Cindy library writeChunk expects 1-based contiguous seq numbers starting from 1.
        let offset = 0, seq = 1;
        while (offset < file.size) {
          const chunk = await resultAction({ ...args, cardAction: 'chunk', offset });
          if (chunk.next <= offset) throw Error('读取素材中断');
          await library({ op: 'writeChunk', streamId, seq: seq++, encoding: 'base64', content: chunk.data });
          offset = chunk.next;
        }
        await library({ op: 'writeCommit', streamId });
      } catch (e) { await cindy.library({ op: 'writeAbort', streamId }); throw e; }
    }
    return { type: 'resource_link', uri: 'library:' + path, name: file.name, mimeType: file.mime };
  };
  previewWrites.set(path, save());
  try { return await previewWrites.get(path); } finally { previewWrites.delete(path); }
}

// Each work has its own pending card and serial hand-in queue. Reads and
// callbacks that finish late must never release a newer card in that work.
// Only opaque read digests. Never infer write bases, leases, permissions or order IDs.
// One key per conversation, project and requested slice. No disk persistence.
var readDigests = new Map();
function readCacheKey(tool, args, session) {
  if (!session || !args.projectId) return null;
  if (tool === 'get_plan' && args.resume && args.includeSteps === false && !args.includeOverview && !args.knownRevisions)
    return JSON.stringify([session,args.projectId,tool]);
  if (tool === 'get_writing_guide' && args.includeStatic === false && !args.taskId && !args.includeSchema && !args.includeExample && !args.shot && !args.shots && !args.range && !args.mode)
    return JSON.stringify([session,args.projectId,tool,args.kind,args.episode]);
  if ((tool === 'inspect_review_media' || (tool === 'attach_media' && args.inspect)) && args.includeRubric !== true && args.includeDetails !== true)
    return JSON.stringify([session,args.projectId,'review_checklist',args.use ?? (args.asset ? 'asset' : 'video')]);
  return null;
}
var activeCards = new Map();
var completeTaskChains = new Map();
var deliveredChoices = new Map();
var choiceSeq = 0;
var choicePrefix = 'choice-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + '-';
const staleChoice = '这张选择卡已过期。请使用本作品最新的卡片，找不到时回复「重发卡片」。';

function releaseCard(active) {
  if (active && activeCards.get(active.projectId) === active) activeCards.delete(active.projectId);
}

function resultVersions(card) {
  // A batch may have the same first version as an earlier, different batch.
  return JSON.stringify((card.items || [card]).map(item => [item.type || card.type || (item.file ? 'media' : 'content'), item.versionId]));
}

function syncResultCard(active, result) {
  const card = result?.card;
  if (active?.kind !== 'result' || !card?.state || activeCards.get(active.projectId) !== active ||
      card.projectId !== active.projectId || resultVersions(card) !== active.versions) return;
  if (card.state !== 'candidate') releaseCard(active);
  else if (result.cardKey) active.cardKey = result.cardKey;
}

function resolvesChoice(active, tool, args) {
  if (active?.kind !== 'choice') return false;
  if (active.action === 'ask_own_assets') return tool === 'manage_project' && args.action === 'set_own_assets';
  if (tool === 'production_plan' && args.action === 'confirm' && active.planId && args.planId === active.planId) {
    if (active.action === 'confirm_plan') return ['start', 'resume', 'cancel', 'confirm_sample', 'reject_sample'].includes(args.controlAction);
    if (active.action === 'show_choices') return args.controlAction === 'limits' ||
      (args.controlAction === 'grant_shot' && active.shot != null && args.shot === active.shot);
  }
  if (active.action === 'confirm_plan') return tool === 'manage_project' && args.action === 'kickoff_apply';
  if (active.action === 'confirm_image' || active.action === 'show_choices') {
    return ['attach_media', 'record_generation'].includes(tool) && (tool !== 'record_generation' || args.action === 'reserve') &&
      (active.asset != null || active.shot != null) && active.asset === args.asset && active.shot === args.shot &&
      active.episode === args.episode && active.use === args.use;
  }
  return false;
}

function choiceSignature(choice) {
  return JSON.stringify([choice.title, choice.message, choice.reason, choice.options, choice.sample?.mediaId ?? choice.sample?.versionId, choice.sample?.file?.digest]);
}

async function resolveActiveCard(projectId, checkingChoice = false) {
  const active = activeCards.get(projectId);
  if (!active) return null;
  if (active.kind === 'result') {
    try {
      syncResultCard(active, await resultAction({ projectId, cardAction: 'refresh', cardKey: active.cardKey }));
    } catch {} // Temporarily unavailable. Keep the review until a new receipt or explicit reissue.
  } else if (active.action === 'confirm_plan' || active.action === 'ask_own_assets') {
    try {
      const check = await cindy.node.request({
        method: 'tools/call',
        params: { name: 'complete_task', arguments: { projectId, action: active.action, ...(active.planId && { planId: active.planId }) } },
        timeoutMs: 15000
      });
      const body = check?.result?.structuredContent;
      if (!check?.ok || check.result?.isError || !body || body.projectId !== projectId) throw Error('无法核对选择卡');
      if (!body.choiceCard || choiceSignature(body.choiceCard) !== active.signature) releaseCard(active);
    } catch {
      if (checkingChoice) throw Error('暂时无法核对本作品的最新选项，请稍后重试。');
    }
  }
  return activeCards.get(projectId);
}

async function handleReviewClick(msg) {
  const { session_context: ignoredSession, ...args } = msg.args;
  const active = activeCards.get(args.projectId);
  try {
    // Edit cards can coexist with a pending approval. Editing the timeline must
    // never consume a review card, release a choice, or approve a video.
    if (args.cardAction === 'chat_edit') {
      if (!args.cardKey || !Number.isSafeInteger(args.revision)) throw Error('请在剪辑卡内操作');
      const meta = await resultAction(args);
      await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: {
        content: [{ type: 'text', text: '剪辑卡已更新' }], _meta: meta
      } });
      return;
    }
    if (args.cardAction === 'ack_choice') {
      const checking = args.choicePhase === 'check';
      const delivered = args.choicePhase === 'sent' && Boolean(args.choiceId) && deliveredChoices.get(args.choiceId) === args.projectId;
      let acknowledged = active?.kind === 'choice' && active.choiceId === args.choiceId &&
        (checking || args.choicePhase === 'sent' || args.choicePhase == null);
      if (acknowledged && checking) acknowledged = (await resolveActiveCard(args.projectId, true)) === active;
      // Old clients acknowledge once. New clients check before sending, then
      // acknowledge delivery so a failed send can be retried on this card.
      if (acknowledged && !checking) {
        releaseCard(active);
        deliveredChoices.set(args.choiceId, args.projectId);
        if (deliveredChoices.size > 128) deliveredChoices.delete(deliveredChoices.keys().next().value);
      }
      // If the previous receipt was lost, confirm the same delivery without
      // releasing the newer card that may now occupy this work.
      acknowledged ||= delivered;
      await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: {
        content: [{ type: 'text', text: acknowledged ? (checking ? '选择卡已核对' : '已确认选择') : staleChoice }],
        _meta: { acknowledged }
      } });
      return;
    }
    if (args.cardAction === 'confirm_image') {
      if (active?.kind !== 'choice' || active.choiceId !== args.choiceId || !active.consentKey ||
          active.consentKey !== args.cardKey || args.choicePhase !== 'check') throw Error(staleChoice);
      const rpc = await cindy.node.request({ method: 'tools/call', params: { name: '_confirm_image', arguments: args }, timeoutMs: 30000 });
      if (!rpc.ok || rpc.result?.isError || !rpc.result?.structuredContent?.confirmed) throw Error(rpc.result?.structuredContent?.error?.message || '本次许可未登记');
      if (activeCards.get(args.projectId) !== active) throw Error('出图许可已登记，但卡片刚刚更新。请核对最新卡片。');
      await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: { content: [{ type: 'text', text: '本次出图已确认' }], _meta: { confirmed: true } } });
      return;
    }
    const preview = args.cardAction === 'preview';
    if (!['refresh','preview','inline_preview','approve','reject','link'].includes(args.cardAction)) throw Error('未知的结果卡操作');
    const result = await resultAction(preview ? { ...args, cardAction: 'refresh' } : args);
    syncResultCard(active, result);
    const content = [{ type: 'text', text: result.card?.title || '控制台链接已生成' }];
    const previewTarget = (args.versionId && (result.card?.items?.find(i => i.versionId === args.versionId) || result.card?.alternatives?.find(a => a.versionId === args.versionId))) || result.card;
    if (preview && previewTarget?.file) content.push(await previewFile(args, previewTarget.file));
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: { content, _meta: result } });
  } catch (e) {
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: false, errorCode: 'REVIEW_FAILED', message: e.message });
  }
}

const RECEIPT_KIND_LABELS = {
  outline: '分集大纲',
  director: '导演设定',
  assets: '设定库',
  episode: '剧本',
  storyboard: '分镜',
  blocking: '全场统筹',
  story_state: '剧情状态',
  original: '原稿'
};

function buildReceiptCardPayload(body, args) {
  const kind = typeof body?.task?.kind === 'string' ? body.task.kind : '';
  const episode = body?.revision?.episode ?? body?.task?.episode ?? null;
  const kindLabel = RECEIPT_KIND_LABELS[kind] || '';
  const target = typeof body?.task?.target === 'string' ? body.task.target : '';
  const fallbackTitle = body?.checksFailed
    ? '规则检查未通过'
    : body?.autoApproved
      ? '已自动采纳'
      : '执行回执';
  const baseTitle = kindLabel || target || fallbackTitle;
  const title = episode != null && kindLabel && !/^\s*第/.test(baseTitle)
    ? `第 ${episode} 集 · ${baseTitle}`
    : baseTitle;
  const rawContent = typeof body?.revision?.content === 'string'
    ? body.revision.content
    : (typeof body?.text === 'string' ? body.text : null);
  const text = rawContent != null ? rawContent.slice(0, 12000) : null;
  const checks = body?.checks && typeof body.checks === 'object'
    ? {
        errors: Array.isArray(body.checks.errors) ? body.checks.errors : [],
        warnings: Array.isArray(body.checks.warnings) ? body.checks.warnings : []
      }
    : null;
  const guidance = body?.guidance && typeof body.guidance === 'object'
    ? {
        owner: body.guidance.owner || '',
        message: body.guidance.message || '',
        tool: body.guidance.tool || ''
      }
    : null;
  return {
    projectId: body?.projectId || args?.projectId || '',
    projectTitle: body?.projectTitle || target || '',
    type: 'content',
    kind,
    episode,
    title,
    target,
    versionId: body?.revision?.id || '',
    receipt: body?.receipt || '',
    state: body?.revision?.state || '',
    autoApproved: Boolean(body?.autoApproved),
    checksFailed: Boolean(body?.checksFailed),
    ...(checks && { checks }),
    ...(guidance && { guidance }),
    ...(text != null && { text, truncated: rawContent.length > 12000 })
  };
}

// Only keep references for successful OB calls or a dispatch made by this plugin.
// No message text, tool payloads or unrelated session history enter the usage ledger.
const usageTurns = new Map();
const pendingUsage = new Map();
const sessionHealth = new Map();
const HEAVY_SHOT_TOOLS = new Set(['prepare_generation', 'attach_media', 'inspect_review_media']);
const ALERT_TARGET_TOOLS = new Set(['prepare_generation', 'inspect_review_media', 'production_plan']);
function getSessionHealth(id) {
  if (!id) return null;
  let h = sessionHealth.get(id);
  if (!h) {
    if (sessionHealth.size >= 128) sessionHealth.delete(sessionHealth.keys().next().value);
    h = { lastCacheRead: 0, shotCalls: 0, lastAlertAtCall: null };
    sessionHealth.set(id, h);
  }
  return h;
}
function checkContextBudgetAlert(tool, sessionContext) {
  const id = sessionContext?.session_id;
  if (!id || ['orca_worker', 'plugin_task'].includes(sessionContext?.task_kind)) return null;
  const h = getSessionHealth(id);
  if (HEAVY_SHOT_TOOLS.has(tool)) h.shotCalls++;
  if (!ALERT_TARGET_TOOLS.has(tool)) return null;
  const bloated = h.lastCacheRead >= 80000 || h.shotCalls >= 4;
  if (!bloated) return null;
  if (h.lastAlertAtCall != null && h.shotCalls - h.lastAlertAtCall < 3) return null;
  h.lastAlertAtCall = h.shotCalls;
  return {
    level: 'warn',
    code: 'MAIN_SESSION_BLOATED',
    shotToolCalls: h.shotCalls,
    ...(h.lastCacheRead > 0 ? { lastCacheReadTokens: h.lastCacheRead } : {}),
    action: '当前主会话已累计多次逐镜操作或上下文已膨胀，严禁继续在主会话 Read 抽帧图或原地轮询出片。请将后续单镜生成、mivo-local wait_result 阻塞等待与审片委派给独立短上下文子 Agent（仅回 ≤300 字 JSON 回执），或在设置中切后台 runner="cindy"。'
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
  for (const key of usageFields) if (valid(usage?.[key])) out[key] = usage[key];
  // Request segments describe the same tokens. Fall back only if the total is absent.
  if (!Object.keys(out).length && Array.isArray(usage?.requests)) {
    for (const row of usage.requests) for (const key of usageFields) {
      if (valid(row?.[key])) out[key] = (out[key] ?? 0) + row[key];
    }
  }
  return out;
}
function usageStage(tool, args) {
  if (['record_review','inspect_review_media'].includes(tool)) return 'review';
  if (['record_generation','attach_media','prepare_generation'].includes(tool)) return 'generation';
  if (tool === 'compose_episode' || args.action === 'chat_edit') return 'edit';
  if (tool === 'edit_storyboard' || ['storyboard','board','blocking','shot_prompt','shot_expression'].includes(args.kind)) return 'board';
  if (['episode','story_state','outline'].includes(args.kind)) return 'script';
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
function noteUsageCall(msg, args, body, context) {
  const id = context?.session_id;
  const projectId = args.projectId || (msg.tool === 'manage_project' && ['open','create'].includes(args.action) && body?.projectId);
  if (!id || !projectId || context.workdir_is_read_only || !msg.callId) return;
  const turn = usageTurns.get(id) || takeDispatch(id) || {
    projectId, key: 'call-' + msg.callId, role: ['orca_worker','plugin_task'].includes(context.task_kind) ? 'worker' : 'chat',
    targets: [], at: Date.now()
  };
  if (turn.projectId !== projectId) turn.mixed = true;
  const target = {
    stage: usageStage(msg.tool, args),
    episode: args.episode ?? body?.task?.episode,
    shot: args.shot ?? args.seq,
    asset: !!args.asset || args.scope === 'asset',
    mediaId: args.mediaId ?? body?.media?.id,
    generationId: args.generationId ?? body?.generation?.id ?? body?.reservation?.generation?.id ?? body?.reservation?.id,
    reviewId: args.reviewId ?? body?.review?.id,
    slot: body?.generation?.slot ?? body?.media?.slot
  };
  // Long productions often poll the same shot hundreds of times.
  const fingerprint = JSON.stringify(target);
  if (!turn.seen) turn.seen = new Set();
  if (!turn.seen.has(fingerprint)) {
    if (turn.targets.length < 128) {
      turn.seen.add(fingerprint);
      turn.targets.push(target);
    } else turn.overflow = true;
  }
  rememberUsage(usageTurns, id, turn);
}
async function handleUsageEvent(msg) {
  if (msg.dropped) { usageTurns.clear(); pendingUsage.clear(); }
  const data = msg.data || {}, id = data.sessionId;
  if (!id) return;
  if (msg.name === 'did-turn-start') {
    usageTurns.delete(id);
    const dispatch = takeDispatch(id);
    if (dispatch) rememberUsage(usageTurns, id, dispatch);
    return;
  }
  if (msg.name !== 'did-turn-end') return;
  const measured = measuredUsage(data.usage);
  if (measured.cacheReadTokens != null) {
    const h = getSessionHealth(id);
    if (h) h.lastCacheRead = measured.cacheReadTokens;
  }
  const turn = usageTurns.get(id) || takeDispatch(id);
  usageTurns.delete(id);
  if (!turn || turn.mixed) return;
  const receipt = {
    projectId: turn.projectId, key: turn.key, role: turn.role,
    targets: turn.overflow ? [{stage:'mixed'}] : turn.targets,
    engine: data.agent, model: data.model, reason: data.endReason, usage: measured
  };
  // Idempotent even if the worker saved the row before a connection was lost.
  try { await runnerRequest('_turn_usage', receipt); }
  catch {
    try { await runnerRequest('_turn_usage', receipt); }
    catch { console.warn('OpenBacklot 本轮用量未能写入作品。'); }
  }
}

async function runHostToolCall(msg) {
  if (['manage_project', 'open_workbench', 'prepare_generation', 'service_status'].includes(msg.tool)) {
    await syncMediaCatalog().catch(() => {});
  }
  const projectId = msg.args?.projectId;
  const chatEdit = msg.tool === 'complete_task' && msg.args?.action === 'chat_edit';
  if (msg.tool === 'compose_episode' && msg.args?.action === 'chat_edit') {
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: false, errorCode: 'INVALID',
      message: '请改用 complete_task(action=chat_edit)，沿用原 projectId、episode 和已有 sessionId 打开剪辑卡。' });
    return;
  }
  if (chatEdit && (msg.args.editAction != null || msg.args.cardAction != null || msg.args.cardKey != null)) {
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: false, errorCode: 'FORBIDDEN',
      message: '聊天工具只生成剪辑建议。请在剪辑卡内预览、保存或撤销。' });
    return;
  }
  const pending = activeCards.get(projectId);
  if (msg.tool === 'complete_task' && !chatEdit && msg.args?.reissue !== true) {
    const blocking = await resolveActiveCard(projectId);
    if (blocking) {
      await cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: false,
        errorCode: 'CARD_QUEUE_ACTIVE',
        message: '本作品的「' + blocking.title + '」还在等你处理。' +
          (blocking.kind === 'result' ? '请先在原卡采纳或退回。' : '请先在原卡选择下一步。') +
          '找不到原卡时，回复「重发卡片」，由 Agent 用原参数和 reissue:true 重新展示。多份待审内容可用 items 合并送审。'
      });
      return;
    }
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
      [undefined,'compose','status','viewer_cut'].includes(toolArgs.action))
    toolArgs.includeDetails = false;
  await noteSession(toolArgs.projectId, sessionContext && sessionContext.session_id);
  // Cindy 插件随包内置了 manual/guide-* 静态写作手册；未显式要求全量时默认以 delta 模式调用，省去 80%+ 静态规则重复回传。
  const effectiveArgs = (msg.tool === 'get_writing_guide' &&
    toolArgs.includeStatic === undefined &&
    toolArgs.mode !== 'full' &&
    toolArgs.mode !== 'repair' &&
    toolArgs.includeSchema !== true &&
    toolArgs.includeExample !== true)
    ? { ...toolArgs, includeStatic: false }
    : toolArgs;
  const readKey = readCacheKey(msg.tool,effectiveArgs,sessionContext?.session_id);
  const known = msg.tool === 'get_plan' ? 'knownShotContext'
    : (msg.tool === 'inspect_review_media' || msg.tool === 'attach_media') ? 'knownChecklistDigest'
    : 'knownGuideDigest';
  if (readKey && effectiveArgs[known] == null && readDigests.has(readKey))
    effectiveArgs[known] = readDigests.get(readKey);
  const response = await cindy.node.request({
    method: 'tools/call',
    callId: msg.callId,
    params: { name: chatEdit ? 'compose_episode' : msg.tool, arguments: effectiveArgs },
    ...(msg.tool === 'manage_project' && toolArgs.action === 'repair_tools' &&
      (toolArgs.repairAction ?? toolArgs.options?.repairAction) === 'install'
      ? { timeoutMs: 120000, maxTotalMs: 900000 }
      : { timeoutMs: chatEdit ? 100000 : 60000 })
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
  let body = result.structuredContent;
  if (body === undefined) {
    const text = (result.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
    try { body = JSON.parse(text); } catch (e) { body = { text: text }; }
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
  if (readKey) {
    const digest = msg.tool === 'get_plan' ? body?.shotContextKey
      : msg.tool === 'inspect_review_media' ? body?.checklistDigest
      : msg.tool === 'attach_media' ? body?.inspection?.checklistDigest
      : body?.guideDigest;
    readDigests.delete(readKey);
    if (typeof digest === 'string' && digest.length <= 256) readDigests.set(readKey,digest);
    if (readDigests.size > 128) readDigests.delete(readDigests.keys().next().value);
  }
  noteUsageCall(msg, toolArgs, body, sessionContext);
  if (resolvesChoice(pending, msg.tool, toolArgs)) releaseCard(pending);
  if (chatEdit) {
    const card = body?.editCard;
    if (!card || !result._meta?.cardKey || card.projectId !== projectId) {
      await cindy.send({ type: 'tool-result', callId: msg.callId, ok: false, errorCode: 'EDIT_CARD_UNAVAILABLE',
        message: '没有收到可用的剪辑卡，请核对本机服务版本后重试。' });
      return;
    }
    const receipt = {
      cardShown: true, projectId, episode: card.episode, sessionId: card.sessionId, revision: card.revision,
      state: card.state, count: card.changes.length,
      summary: card.changes.slice(0, 5).map(change => String(change.label || '').slice(0, 80)),
      warnings: (card.warnings || []).slice(0, 3).map(w => String(w).slice(0, 120)),
      replyRule: '剪辑卡已显示。简短说明调整和需核对的部分，提醒用户在卡片预览、保存。继续调整时用 complete_task(action=chat_edit) 带本次 sessionId 和新要求，勿直接保存或合成。'
    };
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: {
      content: [{ type: 'text', text: JSON.stringify(receipt) }],
      _meta: { cardKey: result._meta.cardKey, cardPayload: { projectId, editCard: card } }
    } });
    return;
  }
  if (body?.choiceCard) {
    const choiceId = choicePrefix + (++choiceSeq);
    const owner = body.projectId || projectId;
    activeCards.set(owner, {
      kind: 'choice', projectId: owner, choiceId,
      action: toolArgs.action, planId: body.planId || toolArgs.planId,
      episode: toolArgs.episode, shot: toolArgs.shot, asset: toolArgs.asset, use: toolArgs.use,
      title: body.choiceCard.title || '确认选择',
      signature: choiceSignature(body.choiceCard), consentKey: result._meta?.consentKey
    });
    const compact = {
      cardShown: true,
      title: body.choiceCard.title,
      summary: body.choiceCard.message,
      ...(body.guidance && { guidance: body.guidance }),
      replyRule: '确认/选择卡已在界面弹出（含选项与控制台入口）。最终回复仅用 1 句话引导用户点击卡片确认，不要复述选项列表、参数明细或长链接。'
    };
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: {
      content: [{ type: 'text', text: JSON.stringify(compact) }],
      _meta: {
        ...(result._meta?.consentKey && { consentKey: result._meta.consentKey }),
        ...(body.choiceCard.sample && result._meta?.cardKey && { cardKey: result._meta.cardKey }),
        choiceId, cardPayload: { projectId: owner, choiceCard: body.choiceCard }
      }
    } });
    return;
  }
  if (body?.resultCard && result._meta?.cardKey) {
    const card = body.resultCard;
    if (card.state === 'candidate') {
      activeCards.set(card.projectId, {
        kind: 'result', projectId: card.projectId, versions: resultVersions(card),
        title: card.title, cardKey: result._meta.cardKey
      });
    } else syncResultCard(pending, { card });
    // Keep large writing receipts out of the persistent page snapshot. The full
    // version remains addressable via get_revision and the card's paging action.
    const large = JSON.stringify(body).length > 80000;
    const cardPayload = {
      projectId: card.projectId,
      ...(body.receipt && { receipt: body.receipt }),
      ...(body.review && { review: body.review }),
      resultCard: large ? { ...card, text: typeof card.text === 'string' ? card.text.slice(0, 16000) : card.text } : card
    };
    const modelReceipt = {
      cardShown: true,
      projectId: card.projectId,
      title: card.title,
      state: card.state,
      versionId: card.versionId,
      ...(card.items?.length && { count: card.items.length, versionIds: card.versionIds || card.items.map(i => i.versionId) }),
      ...(body.receipt && { receipt: body.receipt }),
      guidance: body.guidance,
      replyRule: '结果卡已在聊天界面完整渲染（含正文预览、采纳/退回按钮与控制台链接）。最终回复仅用 1 句话说明改动要点或唯一待决策点，禁止复述卡片正文、版本号、按钮或控制台链接。'
    };
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: {
      content: [{ type: 'text', text: JSON.stringify(modelReceipt) }], _meta: { cardKey: result._meta.cardKey, cardPayload }
    } });
    return;
  }
  if (msg.tool === 'complete_task' && body && typeof body === 'object') {
    const receiptCard = buildReceiptCardPayload(body, msg.args);
    const fallbackContent = result.content?.length ? result.content : [{ type: 'text', text: JSON.stringify(body) }];
    await cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: true,
      result: {
        content: fallbackContent,
        _meta: { cardPayload: { projectId: receiptCard.projectId || null, receiptCard } }
      }
    });
    return;
  }
  const contextAlert = checkContextBudgetAlert(msg.tool, sessionContext);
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
  if (msg.tool === 'open_workbench' && msg.args?.cardAction) return handleReviewClick(msg);
  if (String(msg.tool || '').charAt(0) === '_') {
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: false, errorCode: 'TOOL_NOT_FOUND', message: '未知工具' });
    return;
  }
  if (msg.tool === 'complete_task') {
    const projectId = msg.args?.projectId;
    const previous = completeTaskChains.get(projectId) || Promise.resolve();
    const run = previous.then(() => runHostToolCall(msg));
    const done = () => { if (completeTaskChains.get(projectId) === queued) completeTaskChains.delete(projectId); };
    const queued = run.then(done, done);
    completeTaskChains.set(projectId, queued);
    return run;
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
  const readBack = ['feedback', 'perception', 'director'].includes(cmd.kind);
  switch (cmd.phase) {
    case 'create': {
      if (!['create','get','send','getRun'].every(op => caps.operations?.includes(op))) throw Error('当前 Cindy 缺少续跑所需的任务接口');
      if (readBack && !caps.operations.includes('readMessages')) throw Error('当前 Cindy 无法读回任务结果');
      const createOpts = readBack
        ? {
            requestKey: cmd.requestKey || ('ob-' + cmd.kind + '-' + cmd.key),
            title: cmd.title,
            isolatedWorkspace: true,
            ...(cmd.route && { route: cmd.route })
          }
        : { requestKey: cmd.requestKey || ('ob-plan-' + cmd.planId), title: cmd.title };
      const task = await tasks.create(createOpts);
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
        targets: [{stage: ({perception:'review', director:'director', feedback:'feedback', media:'generation'})[cmd.kind],
          episode: cmd.episode, shot: cmd.shot, mediaId: cmd.context?.mediaId}]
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
      if (['completed','failed','cancelled','interrupted'].includes(run.status) &&
          pendingUsage.get(cmd.taskId)?.key === 'dispatch-' + cmd.key) pendingUsage.delete(cmd.taskId);
      if (readBack && run.status === 'completed') {
        const output = await feedbackOutput(tasks, cmd.taskId, run.outputMessageId);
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
