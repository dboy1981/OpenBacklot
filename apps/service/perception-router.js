// M2 宿主 Agent 平台双层大模型自主路由器与隔离感知任务队列（零独立 HTTP 端点、零外部 API Key 配置）
// 职责：
// 1. 解析宿主上报的大模型目录（GET /agent-models 或 cindy.tasks.models()），识别音视频原生多模态能力、智力档位与推理强度（effort / fast）；
// 2. 支持「用户指定 route（agent-route）」与「引擎按任务风险×模态亲和度×导演历史一致率自主动态选模（agent-auto）」；
// 3. 驱动 Cindy 原生隐藏隔离任务（cindy.tasks.create + setHidden + attachments -> cindy-media + archive）异步完成看片听音，结果经代码护栏落库 perceptual_findings。
import { randomUUID, createHash } from 'node:crypto';
import {visualPrompt,storeVisual} from './edit-vision.js';
import fs from 'node:fs';
import {
  applyPerceptualGuardrails,
  buildIsolatedPerceptionPrompt,
  perceptualBudgetKey,
  readPerceptualBudgetState,
  recordPerceptualBudgetUsage
} from '../../packages/media/perceptual-packet.js';

const round3 = n => Math.round((Number(n) || 0) * 1000) / 1000;

const NATIVE_AV_FAMILY_RE = /gemini|keye|qwen2\.5-omni|qwen-omni|gpt-4o-audio|gpt-4o-realtime|gpt-6(?:[.-]\d+)?|astra|seed-omni|doubao-.*omni/i;
const VISION_FAMILY_RE = /gemini|claude-3|claude-sonnet|claude-opus|claude-haiku|gpt-4o|gpt-4\.1|gpt-5|gpt-6(?:[.-]\d+)?|astra|o1|o3|o4|qwen-vl|qwen2\.5-vl|doubao.*vision|doubao-1[.-]5|doubao-seed|pixtral|llama-3\.2.*vision/i;
const FAST_TIER_RE = /\b(flash|haiku|mini|nano|lite|fast|turbo|instant)\b/i;
const ARBITRATOR_TIER_RE = /\b(pro|opus|ultra|max|thinking|o1|o3|r1|sonnet-4|gpt-5|gpt-6(?:[.-]\d+)?|astra)\b/i;

/**
 * 归一化单条宿主 Agent 模型目录项，推断模态支持与三级智力分流标签。
 */
export function classifyAgentModelCapabilities(raw = {}) {
  const modelId = String(raw.modelId ?? raw.id ?? '').trim();
  const providerId = String(raw.providerId ?? raw.provider ?? 'default').trim();
  const label = String(raw.label ?? raw.displayName ?? raw.name ?? modelId).trim();
  const agent = raw.agent ? String(raw.agent).trim() : undefined;
  const efforts = Array.isArray(raw.efforts)
    ? raw.efforts.map(e => (typeof e === 'string' ? e : e?.id || e?.value)).filter(Boolean)
    : [];
  const supportsFastMode = Boolean(raw.supportsFastMode ?? raw.fastMode);

  const explicitMods = new Set(
    [
      ...(Array.isArray(raw.modalities) ? raw.modalities : []),
      ...(Array.isArray(raw.inputModalities) ? raw.inputModalities : []),
      ...(Array.isArray(raw.capabilities) ? raw.capabilities : [])
    ].map(x => String(x).toLowerCase())
  );

  const probeText = `${providerId} ${modelId} ${label}`;
  const supportsVideo = explicitMods.has('video') || explicitMods.has('audiovisual') || NATIVE_AV_FAMILY_RE.test(probeText);
  const supportsAudio = explicitMods.has('audio') || explicitMods.has('audiovisual') || NATIVE_AV_FAMILY_RE.test(probeText);
  const supportsImage = supportsVideo || explicitMods.has('image') || explicitMods.has('vision') || VISION_FAMILY_RE.test(probeText) || explicitMods.size === 0;

  let baseTier = 'balanced';
  if (FAST_TIER_RE.test(probeText) && !/\bpro\b/i.test(modelId)) baseTier = 'fast';
  else if (ARBITRATOR_TIER_RE.test(probeText)) baseTier = 'arbitrator';

  return {
    providerId,
    modelId,
    label,
    ...(agent ? { agent } : {}),
    ...(raw.agentDeviceId ? { agentDeviceId: String(raw.agentDeviceId) } : {}),
    efforts,
    supportsFastMode,
    supportsImage,
    supportsAudio,
    supportsVideo,
    supportsNativeAudiovisual: supportsVideo && supportsAudio,
    baseTier
  };
}

/**
 * 统计当前作品内各审片大模型与人类导演最终采纳/退回决定的一致率（Beta(3, 1) 贝叶斯平滑：初始先验 0.75）。
 * 频繁误杀（模型判 fail 但导演强行采纳）或漏放（模型判 pass 但导演退回）的模型会自动被降权。
 */
export function computeReviewerAgreementStats(project, priorAlpha = 3, priorBeta = 1) {
  const byModel = new Map();
  if (!project?.media?.agreementLog) return {};
  let log = [];
  try { log = project.media.agreementLog() || []; } catch { log = []; }
  for (const row of log) {
    const reviewer = String(row.reviewer ?? row.actor ?? '').trim();
    const modelKey = reviewer.startsWith('model:') ? reviewer.slice(6) : reviewer;
    if (!modelKey || modelKey === 'user') continue;
    const stat = byModel.get(modelKey) ?? { matches: 0, overrules: 0, total: 0 };
    const modelPassed = row.reviewOutcome === 'pass' || row.outcome === 'pass';
    const userAccepted = row.decision === 'accepted' || row.userOutcome === 'accepted' || row.agreed === true;
    const agreed = typeof row.agreed === 'boolean' ? row.agreed : (modelPassed === userAccepted);
    stat.total += 1;
    if (agreed) stat.matches += 1;
    else stat.overrules += 1;
    byModel.set(modelKey, stat);
  }
  const out = {};
  for (const [modelId, s] of byModel.entries()) {
    out[modelId] = {
      ...s,
      rawRate: s.total > 0 ? round3(s.matches / s.total) : null,
      bayesianAgreement: round3((s.matches + priorAlpha) / (s.total + priorAlpha + priorBeta))
    };
  }
  return out;
}

/**
 * 确定当前感知任务所需的智力档位：Tier-Fast / Tier-Balanced / Tier-Arbitrator。
 */
export function resolveTargetPerceptionTier({
  taskKind = 'shot_review',
  shotTier = 'standard',
  isRevisionCompare = false,
  consecutiveFailures = 0,
  tierPolicy = 'balanced'
} = {}) {
  if (tierPolicy === 'quality_first') return 'arbitrator';
  if (
    isRevisionCompare ||
    shotTier === 'hero_premium' ||
    Number(consecutiveFailures) >= 1 ||
    ['revision_arbitration', 'episode_final_arbitration', 'character_lock_arbitration'].includes(taskKind)
  ) {
    return 'arbitrator';
  }
  if (
    tierPolicy === 'cost_first' ||
    shotTier === 'simple_fast' ||
    ['coarse_scan', 'grid_triage', 'subtitle_collision', 'static_25d_check', 'comic_overlay_check'].includes(taskKind)
  ) {
    return 'fast';
  }
  return 'balanced';
}

function pickEffortForTier(capabilities, targetTier) {
  const efforts = capabilities.efforts || [];
  if (!efforts.length) return undefined;
  if (targetTier === 'arbitrator') {
    return efforts.find(e => /high|max|xhigh|deep/i.test(e)) || efforts.at(-1);
  }
  if (targetTier === 'fast') {
    return efforts.find(e => /low|minimal|none|fast/i.test(e)) || efforts[0];
  }
  return efforts.find(e => /medium|normal|standard|default/i.test(e)) || undefined;
}

/**
 * 双层大模型路由器：
 * - 第一层（用户指定 agent-route 或单次调用显式指定 route）：直接使用用户挑选的模型，并自动判断是否需要做图文模态拆解；
 * - 第二层（默认自主选模 agent-auto）：按「模态亲和度 × 三级风险复杂度 × 历史人机审片一致率」从宿主模型池挑选最优 route。
 */
export function selectPerceptionAgentRoute({
  taskKind = 'shot_review',
  modality = 'audiovisual',
  shotTier = 'standard',
  isRevisionCompare = false,
  consecutiveFailures = 0,
  catalogModels = [],
  reviewerAgreementStats = {},
  configuredRoute = null,
  callOverrideRoute = null
} = {}) {
  const normalizedCatalog = (Array.isArray(catalogModels) ? catalogModels : [])
    .map(classifyAgentModelCapabilities)
    .filter(m => m.modelId);

  const targetTier = resolveTargetPerceptionTier({
    taskKind,
    shotTier,
    isRevisionCompare,
    consecutiveFailures,
    tierPolicy: configuredRoute?.tierPolicy || 'balanced'
  });

  // 1. 单次显式覆盖或用户通过 window.cindyUI.pickModel / 设置页锁定的 agent-route
  const explicit = callOverrideRoute?.modelId
    ? callOverrideRoute
    : (configuredRoute?.method === 'agent-route' && configuredRoute.modelId ? configuredRoute : null);

  if (explicit) {
    const matched = normalizedCatalog.find(
      m => m.modelId === explicit.modelId && (!explicit.providerId || m.providerId === explicit.providerId)
    ) || classifyAgentModelCapabilities(explicit);
    const needsDecomposition = modality === 'visual' ? !matched.supportsVideo : !matched.supportsNativeAudiovisual;
    const route = {
      providerId: explicit.providerId || matched.providerId || 'default',
      modelId: explicit.modelId,
      ...(explicit.agent || matched.agent ? { agent: explicit.agent || matched.agent } : {}),
      ...(explicit.effort ? { effort: explicit.effort } : {}),
      ...(typeof explicit.fast === 'boolean' ? { fast: explicit.fast } : {}),
      ...(explicit.agentDeviceId || matched.agentDeviceId ? { agentDeviceId: explicit.agentDeviceId || matched.agentDeviceId } : {})
    };
    return {
      mode: 'user_selected',
      tier: targetTier,
      route,
      label: explicit.label || matched.label || explicit.modelId,
      modalityMode: needsDecomposition ? 'decomposed_frames_audio' : 'native_audiovisual',
      decomposedForVisionOnly: needsDecomposition,
      reason: `采用用户指定审片模型 ${explicit.label || explicit.modelId}${needsDecomposition ? '（图文模型，自动启用 8fps 连拍帧+音轨包络拆解）' : ''}`
    };
  }

  // 2. 宿主尚未同步模型目录时：允许不传 route，交由宿主默认会话模型执行，同时提供档位提示
  if (!normalizedCatalog.length) {
    return {
      mode: 'host_default_auto',
      tier: targetTier,
      route: null,
      label: '宿主当前默认大模型（自动继承）',
      modalityMode: 'native_audiovisual',
      decomposedForVisionOnly: false,
      subagentModelTier: targetTier === 'arbitrator' ? 'pro' : targetTier === 'fast' ? 'flash' : 'inherit',
      reason: `按 ${targetTier} 档位调度宿主默认 Agent 模型（打开 Cindy 设置页后可同步完整模型池）`
    };
  }

  // 3. agent-auto：在宿主真实可用模型池中按「模态亲和度 + 档位匹配 + 导演一致率」打分竞选
  const candidates = normalizedCatalog.filter(m => m.supportsImage || m.supportsVideo || m.supportsAudio);
  const pool = candidates.length ? candidates : normalizedCatalog;

  const scored = pool.map(m => {
    let score = 0;
    // (a) 模态亲和度：需听音看嘴的镜头强烈优先原生音视频模型
    if (modality === 'audiovisual') {
      score += m.supportsNativeAudiovisual ? 4.5 : (m.supportsImage ? 1.2 : 0);
    } else if (modality === 'audio') {
      score += m.supportsAudio ? 4.5 : 0.5;
    } else {
      score += m.supportsImage ? 3.0 : 0;
    }

    // (b) 智力档位契合度
    if (m.baseTier === targetTier) score += 3.2;
    else if (targetTier === 'arbitrator' && m.baseTier === 'balanced') score += 1.6;
    else if (targetTier === 'balanced' && m.baseTier === 'arbitrator') score += 2.0;
    else if (targetTier === 'fast' && m.supportsFastMode) score += 2.4;

    // (c) 历史人机审片一致率校准（默认先验 0.75，范围 0..1 -> 权重 0..3.0）
    const ag = reviewerAgreementStats?.[m.modelId]?.bayesianAgreement ?? 0.75;
    score += ag * 3.0;

    return { model: m, score: round3(score), bayesianAgreement: ag };
  }).sort((a, b) => b.score - a.score);

  const winner = scored[0].model;
  const effort = pickEffortForTier(winner, targetTier);
  const fast = targetTier === 'fast' && winner.supportsFastMode ? true : undefined;
  const needsDecomposition = modality === 'visual' ? !winner.supportsVideo : !winner.supportsNativeAudiovisual;

  const route = {
    providerId: winner.providerId,
    modelId: winner.modelId,
    ...(winner.agent ? { agent: winner.agent } : {}),
    ...(effort ? { effort } : {}),
    ...(fast !== undefined ? { fast } : {}),
    ...(winner.agentDeviceId ? { agentDeviceId: winner.agentDeviceId } : {})
  };

  return {
    mode: 'agent_auto',
    tier: targetTier,
    route,
    label: winner.label,
    score: scored[0].score,
    bayesianAgreement: scored[0].bayesianAgreement,
    modalityMode: needsDecomposition ? 'decomposed_frames_audio' : 'native_audiovisual',
    decomposedForVisionOnly: needsDecomposition,
    subagentModelTier: targetTier === 'arbitrator' ? 'pro' : targetTier === 'fast' ? 'flash' : 'inherit',
    alternatives: scored.slice(1, 4).map(s => ({ modelId: s.model.modelId, label: s.model.label, score: s.score })),
    reason: `agent-auto 按「${targetTier}」档位与${modality === 'audiovisual' ? '音画双模态' : '视觉'}亲和度自动选定 ${winner.label}${effort ? `（effort=${effort}）` : ''}${fast ? '（fast）' : ''}（人机一致率权重 ${Math.round(scored[0].bayesianAgreement * 100)}%）`
  };
}

/**
 * 后台计划工作线程（plan-runner）分级模型路由器（Tiered Worker Model Routing）：
 * - 机械执行搬运类步骤（首帧/初拍下单、批量首帧、在途查询、本机运镜、预演、合成）路由到 Fast/Light 档位（低 effort / fast mode），
 *   大幅削减无意义的旗舰思维链输出与冷启动费用；
 * - 常规单镜初审与首次返修路由到 Balanced 档位（中低 effort）；
 * - 仅连续重拍 >=2 次的高难动作、整片观众盲看或分镜修订才升级到 Arbitrator 档位。
 */
export function selectWorkerModelRoute({
  action = 'generate',
  use = 'video',
  isRetake = false,
  retries = 0,
  complexShot = false,
  catalogModels = [],
  routingMode = 'tiered'
} = {}) {
  if (routingMode !== 'tiered') return null;
  const normalized = (Array.isArray(catalogModels) ? catalogModels : [])
    .map(classifyAgentModelCapabilities)
    .filter(m => m.modelId);
  if (!normalized.length) return null;

  let targetTier = 'fast';
  if (['audience_review', 'audience_cut', 'audience_compare', 'storyboard'].includes(action)) {
    targetTier = 'arbitrator';
  } else if (action === 'generate' && isRetake && retries >= 2) {
    targetTier = 'arbitrator';
  } else if (action === 'review' || action === 'review_batch') {
    targetTier = (use === 'first_frame' || use === 'last_frame' || use === 'portrait') ? 'fast' : (action === 'review_batch' || complexShot ? 'balanced' : 'fast');
  } else if (action === 'generate' && isRetake) {
    targetTier = 'balanced';
  } else if (['generate', 'generate_batch', 'reconcile', 'local_motion', 'web_motion', 'animatic', 'compose', 'voice', 'prepare_reference', 'auto_trim'].includes(action)) {
    targetTier = 'fast';
  } else {
    targetTier = 'balanced';
  }

  const needsVision = action === 'review' || action === 'review_batch' || action === 'generate_batch' || action === 'audience_review' || action === 'audience_compare';
  const pool = needsVision ? normalized.filter(m => m.supportsImage || m.supportsVideo) : normalized;
  const candidates = pool.length ? pool : normalized;

  const scored = candidates.map(m => {
    let score = 0;
    if (targetTier === 'fast') {
      if (m.baseTier === 'fast') score += 5.0;
      else if (m.baseTier === 'balanced') score += 3.0;
      else score += 1.0;
      if (m.supportsFastMode) score += 1.5;
    } else if (targetTier === 'balanced') {
      if (m.baseTier === 'balanced') score += 4.5;
      else if (m.baseTier === 'fast') score += 3.2;
      else score += 2.2;
      if (/\b(sonnet|gpt-4o|gpt-4\.1)\b/i.test(m.modelId)) score += 0.4;
    } else {
      if (m.baseTier === 'arbitrator') score += 4.5;
      else if (m.baseTier === 'balanced') score += 3.2;
      else score += 1.0;
      if (/\b(opus|pro|ultra|max|astra|o3|o1)\b/i.test(m.modelId)) score += 0.4;
    }
    if (needsVision && m.supportsNativeAudiovisual && action === 'review' && use === 'video') score += 2.0;
    else if (needsVision && m.supportsImage) score += 1.0;
    return { model: m, score: round3(score) };
  }).sort((a, b) => b.score - a.score);

  const winner = scored[0].model;
  const pickWorkerEffort = (m, tier) => {
    const list = m.efforts || [];
    if (!list.length) return undefined;
    if (tier === 'fast') {
      for (const cand of ['low', 'minimal', 'medium']) if (list.includes(cand)) return cand;
      return list[0];
    }
    if (tier === 'balanced') {
      for (const cand of ['low', 'medium']) if (list.includes(cand)) return cand;
      return list[0];
    }
    for (const cand of ['medium', 'high']) if (list.includes(cand)) return cand;
    return list[0];
  };
  const effort = pickWorkerEffort(winner, targetTier);
  const fast = targetTier === 'fast' && winner.supportsFastMode ? true : undefined;
  const route = {
    providerId: winner.providerId,
    modelId: winner.modelId,
    ...(winner.agent ? { agent: winner.agent } : {}),
    ...(effort ? { effort } : {}),
    ...(fast !== undefined ? { fast } : {}),
    ...(winner.agentDeviceId ? { agentDeviceId: winner.agentDeviceId } : {})
  };
  return {
    tier: targetTier,
    route,
    label: winner.label,
    reason: `tiered-worker 按「${targetTier}」档位路由到 ${winner.label}${effort ? `（effort=${effort}）` : ''}${fast ? '（fast）' : ''}`
  };
}

const MAX_ATTACHMENT_BYTES = 28 * 1024 * 1024; // Cindy 单附件 30 MiB 上限以内留安全余量

// 旧任务没有拼图，拼图也可能已被清理，此时逐帧发送。
function sheetPath(packet) {
  const file = packet.operation === 'edit-vision' ? null : packet.decomposed?.contactSheet?.path;
  return file && fs.existsSync(file) ? file : null;
}

function buildTaskAttachmentsFromPacket(packet) {
  const attachments = [];
  let totalBytes = 0;
  const pushFile = (filePath, name) => {
    if (!filePath || !fs.existsSync(filePath)) return;
    const stat = fs.statSync(filePath);
    if (stat.size <= 0 || stat.size > MAX_ATTACHMENT_BYTES || totalBytes + stat.size > 46 * 1024 * 1024) return;
    attachments.push({
      name,
      base64: fs.readFileSync(filePath).toString('base64')
    });
    totalBytes += stat.size;
  };

  const sheet = sheetPath(packet);
  if (sheet) {
    pushFile(sheet, 'contact_sheet.jpg');
  } else if (packet.decomposed) {
    packet.decomposed.frames.slice(0, 8).forEach((f, idx) => {
      if(packet.operation==='edit-vision'){
        const stat=fs.lstatSync(f.path,{throwIfNoEntry:false});
        if(!stat?.isFile()||stat.nlink!==1||stat.size>MAX_ATTACHMENT_BYTES||totalBytes+stat.size>46*1024*1024)return;
        const bytes=fs.readFileSync(f.path);
        if(createHash('sha256').update(bytes).digest('hex')!==f.sha)return;
        totalBytes+=stat.size;
        attachments.push({name:'frame_'+(idx+1)+'.png',base64:bytes.toString('base64')});
        return;
      }
      pushFile(f.path, `frame_${idx + 1}_${Math.round(f.time * 100)}cs.png`);
    });
  } else {
    if (packet.beforeExcerpt?.path) pushFile(packet.beforeExcerpt.path, 'before_' + (packet.beforeExcerpt.name || 'excerpt.mp4'));
    if (packet.currentExcerpt?.path) pushFile(packet.currentExcerpt.path,
      (packet.beforeExcerpt ? 'after_' : '') + (packet.currentExcerpt.name || 'excerpt.mp4'));
  }
  if (packet.continuityAnchor) pushFile(packet.continuityAnchor.path,'previous_tail.png');
  return attachments;
}

function observationCost(packet) {
  const before = packet.beforeExcerpt?.plan;
  return {calls:1, frames:(packet.decomposed?.frames?.length ?? packet.coverage?.estimatedFrames ?? 0)
    + (before?.estimatedFrames ?? 0) + (packet.continuityAnchor ? 1 : 0),
    audioSeconds:packet.decomposed ? 0 : (packet.coverage?.audioSeconds ?? 0) + (before?.audioSeconds ?? 0)};
}

/**
 * 宿主隔离感知任务队列（持久化在 workspace.sqlite，通过 main.js _runner_poll / _runner_ack 驱动 Cindy 隐藏隔离任务）。
 */
export function perceptionQueue(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS perception_queue(
      key TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      media TEXT NOT NULL,
      job TEXT NOT NULL,
      active INTEGER NOT NULL,
      updated TEXT NOT NULL
    )
  `);
  const read = key => {
    const row = db.prepare('SELECT job FROM perception_queue WHERE key=?').get(String(key));
    return row ? JSON.parse(row.job) : null;
  };
  const write = j => {
    const active = Number(!j.error && j.phase !== 'done');
    db.prepare('INSERT OR REPLACE INTO perception_queue(key, project, media, job, active, updated) VALUES (?,?,?,?,?,?)')
      .run(j.key, j.projectId, j.mediaId, JSON.stringify(j), active, new Date().toISOString());
  };

  const toCommand = j => {
    const base = {
      kind: 'perception',
      projectId: j.projectId,
      key: j.key,
      phase: j.phase,
      taskId: j.taskId ?? null,
      runId: j.runId ?? null,
      revision: j.revision ?? null,
      hidden: true,
      archiveOnDone: true,
      title: j.packet.operation==='edit-vision'?'开放片场 · 剪辑素材标注':`开放片场 · 隔离盲审 (${j.mediaId})`,
      ...(j.selection?.route ? { route: j.selection.route } : {})
    };
    if (j.phase === 'send') {
      return {
        ...base,
        text: j.prompt,
        attachments: buildTaskAttachmentsFromPacket(j.packet),
        requiredAttachments: (sheetPath(j.packet) ? 1 : j.packet.decomposed ? Math.max(1,j.packet.decomposed.frames.length)
          : 1 + Number(Boolean(j.packet.beforeExcerpt))) + Number(Boolean(j.packet.continuityAnchor)),
        context: {
          source: 'openbacklot-perception',
          projectId: j.projectId,
          mediaId: j.mediaId,
          operation: j.packet.operation,
          tier: j.selection?.tier ?? 'balanced'
        }
      };
    }
    return base;
  };

  return {
    forgetProject: projectId => db.prepare('DELETE FROM perception_queue WHERE project=?').run(String(projectId)),
    getJob: key => read(key),
    latestForMedia(projectId, mediaId) {
      const row = db.prepare('SELECT job FROM perception_queue WHERE project=? AND media=? ORDER BY updated DESC LIMIT 1')
        .get(String(projectId), String(mediaId));
      return row ? JSON.parse(row.job) : null;
    },
    enqueue({ project, packet, selection, context, notify = null }) {
      const active = db.prepare('SELECT job FROM perception_queue WHERE project=? AND active=1').all(project.manifest.projectId)
        .map(r => JSON.parse(r.job));
      const existing = active.find(j => j.packet?.cacheKey === packet.cacheKey);
      if (existing) return existing;
      const scopeKey = perceptualBudgetKey({ slot: packet.slot });
      const {limits,used} = readPerceptualBudgetState(project, { slot: packet.slot });
      for (const item of [...active.filter(a => perceptualBudgetKey({ slot: a.slot ?? a.packet?.slot }) === scopeKey), { packet }]) {
        const cost = observationCost(item.packet);
        for (const key of ['calls','frames','audioSeconds']) used[key] += cost[key];
      }
      if (used.calls > limits.maxObservationCalls || used.frames > limits.maxSampledFrames ||
          used.audioSeconds > limits.maxAudioSeconds) throw new Error('含在途任务已超出审片预算。保留本地初检，未派发新任务。');

      const job = {
        key: 'pjob_' + randomUUID().replace(/-/g, '').slice(0, 14),
        projectId: project.manifest.projectId,
        mediaId: packet.mediaId,
        slot: packet.slot,
        phase: 'create',
        selection,
        packet,
        prompt: packet.operation==='edit-vision'?visualPrompt(packet):buildIsolatedPerceptionPrompt({ packet, context }),
        created: new Date().toISOString()
      };
      write(job);
      notify?.();
      return job;
    },
    poll() {
      return db.prepare('SELECT job FROM perception_queue WHERE active=1 ORDER BY updated ASC LIMIT 4').all()
        .map(r => toCommand(JSON.parse(r.job)));
    },
    ack(input, project) {
      const j = read(input.key);
      if (!j || j.projectId !== project?.manifest?.projectId || j.error || j.phase !== input.phase || j.phase === 'done') return null;
      if (input.error) {
        j.error = String(input.error).slice(0, 400);
        j.code = input.code || 'TASK_ERROR';
      } else if (j.phase === 'create' && input.taskId) {
        j.taskId = input.taskId;
        j.phase = 'get';
      } else if (j.phase === 'get' && input.revision != null) {
        j.revision = input.revision;
        j.phase = 'send';
      } else if (j.phase === 'send' && input.runId) {
        j.runId = input.runId;
        j.phase = 'watch';
      } else if (j.phase === 'watch' && input.status === 'completed') {
        if(j.packet.operation==='edit-vision'){
          recordPerceptualBudgetUsage(project,{...observationCost(j.packet),slot:j.packet.slot});
          try{
            const saved=storeVisual(project,j.packet,input.output,'isolated');
            j.result={count:saved.observations.length};
          }catch{j.error='画面标注格式或帧号无效，未写入索引'}
          j.phase='done';
          write(j);
          return null;
        }
        const guarded = applyPerceptualGuardrails(input.output || '', j.packet);
        if (project?.lineage?.savePerceptualFinding) {
          const saved = project.lineage.savePerceptualFinding({
            cacheKey: j.packet.cacheKey,
            slot: j.packet.slot,
            mediaId: j.packet.mediaId,
            mediaSha256: j.packet.mediaSha256,
            excerptSha256: j.packet.currentExcerpt?.sha256 ?? '',
            operation: j.packet.operation,
            previousFinding: j.packet.compareFindingId ?? null,
            verdict: guarded.verdict,
            modalities: guarded.observedModalities,
            coverage: {
              ...j.packet.coverage, origin: 'isolated',
              ...(j.packet.shotVideo && !j.packet.coverage.crop && !j.packet.coverage.window && {fullShot:true}),
              ...(guarded.visual && {visual:guarded.visual}),
              selectedModel: j.selection?.route?.modelId ?? 'host-default',
              tier: j.selection?.tier ?? 'balanced',
              guardrailNotes: guarded.guardrailNotes
            },
            evidence: guarded.evidence,
            summary: guarded.summary
          });
          recordPerceptualBudgetUsage(project, { ...observationCost(j.packet), slot: j.packet.slot });
          j.findingId = saved.id;
          j.result = guarded;
        }
        j.phase = 'done';
      } else if (j.phase === 'watch' && ['failed', 'cancelled', 'interrupted'].includes(input.status)) {
        j.phase = 'done';
        j.error = `宿主隔离感知任务未完成（${input.status}）`;
      } else {
        return null;
      }
      write(j);
      if (!j.error && ['create', 'get', 'send'].includes(j.phase)) {
        return { next: toCommand(j) };
      }
      return null;
    }
  };
}
