// Project kickoff & anti-interruption planning wizard service.
// Shared by the HTTP workbench (/api/projects/:id/kickoff) and MCP (manage_project kickoff_*).
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_POLICIES, KICKOFF_PRESETS, ProjectError, contentTarget, assetSlot } from '../../packages/project/index.js';
import { locate, inspectToolsRepair } from '../../packages/media/tools.js';
import { previzKit } from '../../packages/production/previz/kit.js';
import { originalEpisodes, looksLikeScreenplay, EPISODE_HEADING_RE, inspectScriptPreview } from '../../packages/production/original.js';
import { extractDocxText } from '../../packages/media/zip.js';
import { detectMedia } from '../../packages/production/media-format.js';
import { compileShotTiers } from '../../packages/production/shot-tier-compiler.js';

const need = (ok, message, details) => { if (!ok) throw new ProjectError('INVALID', message, details); };
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const AUDIO_CUE_RE = /听见|响起|响声|声音|台词|配乐|背景音|歌曲|沉默|静默|呼吸声|脚步声|雨声|雷声|打票机|钟声/u;
const BOILERPLATE_RE = /^(?:请|帮我)?(?:用开放片场|用\s*openbacklot|用\s*ob)?(?:新建|创建|做|拍)(?:一部|一集|个)?(?:短剧|漫剧|作品|视频)?/iu;

/**
 * 借鉴 VibeVideoAgent workflow.py：从用户开局原话中提取逐字可验证的硬约束锚点（Verbatim Prompt Anchors），
 * 每条锚点保证 100% 逐字出现在规范化原话中，防大纲→剧本→分镜多轮改写丢梗。
 */
export function extractVerbatimPromptAnchors(rawText = '', { maxAnchors = 8 } = {}) {
  const norm = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!norm) return [];
  const anchors = [];
  const seen = new Set();
  const addQuote = (q, observable = null) => {
    const clean = String(q || '').replace(/\s+/g, ' ').trim();
    if (clean.length < 3 || clean.length > 90 || seen.has(clean)) return;
    if (!norm.includes(clean)) return;
    seen.add(clean);
    const hasAudio = AUDIO_CUE_RE.test(clean);
    anchors.push({
      promptQuote: clean,
      observable: observable || clean,
      requiredModalities: hasAudio ? ['visual', 'audio'] : ['visual']
    });
  };

  // 1. 显式引号锚点（「...」、“...” ）与片长数字硬约束
  for (const m of norm.matchAll(/[「“"]([^」”"\n]{3,60})[」”"]/gu)) {
    if (anchors.length >= maxAnchors) break;
    addQuote(m[1]);
  }
  for (const m of norm.matchAll(/(?:片长|时长|约)\s*\d+(?:\s*[-–~到至]\s*\d+)?\s*(?:秒|分钟|分\d*秒?)/gu)) {
    if (anchors.length >= maxAnchors) break;
    addQuote(m[0], `成片时长符合「${m[0]}」`);
  }

  // 2. 剧情核心具象分句（剔除“请用开放片场新建短剧 / 交给我审核”等流程套话）
  const clauses = norm
    .split(/[。！？!?；;\n，,]+/u)
    .map(s => s.trim())
    .filter(s => s.length >= 4 && s.length <= 72);
  for (const clause of clauses) {
    if (anchors.length >= maxAnchors) break;
    if (/交给我审|作为候选|放在默认作品目录|拆分镜|先写一集/.test(clause)) continue;
    if (BOILERPLATE_RE.test(clause) && clause.length < 18) continue;
    addQuote(clause);
  }
  return anchors;
}

function discoverAutoBindableRouting(routing = {}, tools = {}) {
  const suggestions = [];
  const eff = routing?.effective ?? {};
  const catalogs = routing?.catalogs ?? {};
  const mcpCatalogs = routing?.mcpCatalogs ?? {};
  for (const cap of ['image', 'video', 'voice']) {
    const cur = eff[cap];
    const isUnsetOrFallback = !cur?.ok || cur.source === 'fallback';
    if (!isUnsetOrFallback) continue;
    let candidate = null;
    for (const [host, caps] of Object.entries(catalogs)) {
      const models = caps?.[cap]?.models;
      if (Array.isArray(models) && models.length > 0) {
        const first = models[0];
        const modelId = typeof first === 'string' ? first : (first?.id ?? first?.modelId ?? null);
        if (modelId) {
          candidate = {
            capability: cap,
            route: { method: 'host-model', host, modelId, ...(first?.providerId ? { providerId: first.providerId } : {}) },
            label: `${host} · ${first?.name || modelId}`
          };
          break;
        }
      }
    }
    if (!candidate) {
      for (const [server, entry] of Object.entries(mcpCatalogs)) {
        const models = entry?.[cap];
        if (Array.isArray(models) && models.length > 0) {
          candidate = { capability: cap, route: { method: 'agent-mcp', server }, label: `MCP · ${server}` };
          break;
        }
      }
    }
    if (!candidate && cap === 'voice' && tools?.say) {
      candidate = { capability: 'voice', route: { method: 'local-engine', engine: 'macos-say' }, label: '本机离线语音 (macOS say)' };
    }
    if (candidate) suggestions.push(candidate);
  }
  return suggestions;
}

function visualPreviewDataUrl(project, passed, full) {
  let st;
  try { st = fs.statSync(full); } catch { return null; }
  if (!st.isFile() || st.size <= 0) return null;
  if (st.size <= 256 * 1024) {
    return `data:${passed.mime || 'image/png'};base64,${fs.readFileSync(full).toString('base64')}`;
  }
  const cacheKey = String(passed.id || createHash('sha1').update(passed.file).digest('hex').slice(0, 16)).replace(/[^a-zA-Z0-9._-]/g, '_');
  const cachePath = path.join(project.root, '.openbacklot', 'cache', 'visual-previews', cacheKey + '.jpg');
  try {
    const cst = fs.statSync(cachePath);
    if (cst.isFile() && cst.size > 0 && cst.size <= 512 * 1024) {
      return `data:image/jpeg;base64,${fs.readFileSync(cachePath).toString('base64')}`;
    }
  } catch {}
  const tmpPath = `${cachePath}.${process.pid}.${Date.now()}.tmp.jpg`;
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const ffmpeg = locate().ffmpeg;
    let built = false;
    if (ffmpeg) {
      const r = spawnSync(ffmpeg, [
        '-v', 'error', '-y', '-i', full,
        '-vf', "scale='min(360\\,iw)':'min(480\\,ih)':force_original_aspect_ratio=decrease",
        '-frames:v', '1', '-q:v', '4', '-f', 'mjpeg', tmpPath
      ], { timeout: 10_000 });
      built = r.status === 0 && fs.existsSync(tmpPath);
    }
    if (!built && process.platform === 'darwin' && fs.existsSync('/usr/bin/sips')) {
      const r = spawnSync('/usr/bin/sips', [
        '-Z', '360', '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', full, '--out', tmpPath
      ], { timeout: 10_000 });
      built = r.status === 0 && fs.existsSync(tmpPath);
    }
    if (built) {
      const tst = fs.statSync(tmpPath);
      if (tst.isFile() && tst.size > 0 && tst.size <= 512 * 1024) {
        fs.renameSync(tmpPath, cachePath);
        return `data:image/jpeg;base64,${fs.readFileSync(cachePath).toString('base64')}`;
      }
    }
  } catch {} finally {
    try { fs.rmSync(tmpPath, { force: true }); } catch {}
  }
  if (st.size <= 1024 * 1024) {
    return `data:${passed.mime || 'image/png'};base64,${fs.readFileSync(full).toString('base64')}`;
  }
  return null;
}

function modelSupportsReferenceVideo(routeView) {
  const model = routeView?.route?.modelId || routeView?.modelName || '';
  if (!model) return true;
  return !/seedance[-_. ]*1(?:[._-]|$)/i.test(model);
}

function allowedRoots(project) {
  const home = os.homedir();
  const extra = (process.env.OPENBACKLOT_MEDIA_DIRS ?? '').split(path.delimiter).filter(Boolean);
  return [project.root, os.tmpdir(), '/tmp', '/private/tmp', ...['Downloads', 'Desktop', 'Movies', 'Pictures', 'Music'].map(d => path.join(home, d)), ...extra]
    .map(p => { try { return fs.realpathSync(p); } catch { return null; } }).filter(Boolean);
}

function readLocalBytes(project, item) {
  if (typeof item.base64 === 'string') return Buffer.from(item.base64, 'base64');
  need(typeof item.path === 'string' && path.isAbsolute(item.path), '本地文件须传 base64 或绝对路径 path');
  let real;
  try { real = fs.realpathSync(item.path); } catch { throw new ProjectError('NOT_FOUND', '找不到文件：' + item.path); }
  const roots = allowedRoots(project);
  if (!roots.some(r => real === r || real.startsWith(r + path.sep))) {
    throw new ProjectError('FORBIDDEN', '文件不在允许读取的目录中；其他目录请配置 OPENBACKLOT_MEDIA_DIRS', { allowed: roots });
  }
  return fs.readFileSync(real);
}

export function createKickoff({
  handle, describe, getRouting, setRouting, setGrant, savePreference,
  content, plans, controlPlan, claimSupplied, workspace = null, now = () => Date.now()
}) {
  function preflight() {
    const tools = locate({ refresh: true });
    const kit = previzKit(false);
    const repair = inspectToolsRepair({ workspace, refresh: false });
    const warnings = [];
    if (!tools.ffmpeg || !tools.ffprobe) {
      warnings.push({
        code: 'TOOL_MISSING',
        tool: !tools.ffmpeg ? 'ffmpeg' : 'ffprobe',
        message: '未检测到完整 FFmpeg / ffprobe，本机抽帧审片与合成成片将无法运行（写剧本/分镜与生图不受影响），可在「Agent 与媒体工具」一键检测安装。'
      });
    }
    if (!kit.blender) {
      warnings.push({
        code: 'BLENDER_MISSING',
        tool: 'blender',
        message: '未检测到 Blender 4.2+，如需使用白模预演请安装 Blender 或配置 OPENBACKLOT_BLENDER（也可导入外部白模）。'
      });
    }
    return {
      platform: process.platform,
      tools: {
        ffmpeg: Boolean(tools.ffmpeg),
        ffprobe: Boolean(tools.ffprobe),
        say: Boolean(tools.say),
        edgeTts: Boolean(tools.edgeTts),
        windowsSapi: Boolean(tools.windowsSapi),
        blender: Boolean(kit.blender),
        blenderPath: kit.blender ?? null
      },
      repair,
      warnings,
      presets: Object.values(KICKOFF_PRESETS),
      defaults: DEFAULT_POLICIES
    };
  }

  // What this computer and the chosen models can do; a tier's starting values are fitted to it.
  function missingDecisions({ routing, tools, policies, shotOptions, supplied, projectInfo }) {
    const issues = [];
    const eff = routing.effective ?? {};
    for (const cap of ['image', 'video', 'voice', 'review']) {
      const r = eff[cap];
      if (!r) continue;
      if (cap === 'review' && r.route?.method === 'manual') {
        issues.push({
          kind: 'review_manual', capability: 'review', severity: 'warning',
          label: r.label,
          message: '当前实片审查为「人工复核」，整集托管计划无法自动审片；建议在开局改为「当前 Agent 本机读片核验」或选定可看画面与听声音的审片模型。',
          nextStep: '可在开局规划或项目设置中切换实片审查为 host-evidence 或多模态审片模型。'
        });
        continue;
      }
      if (r.ok) continue;
      if (r.code === 'PRIVACY_BLOCKED') {
        if (policies.kickoff?.localOnly) continue;
        const provider = r.provider;
        issues.push({
          kind: 'grant', capability: cap, provider, severity: 'blocker',
          label: r.label, message: r.reason, nextStep: r.nextStep
        });
      } else if (cap === 'review' && r.code === 'ROUTE_MISSING' && policies.planDefaults?.allowHostEvidenceReview !== false) {
        // Host-evidence fallback covers unconfigured review when enabled.
        continue;
      } else {
        issues.push({
          kind: 'route', capability: cap, code: r.code, severity: (cap === 'voice' || cap === 'review') ? 'warning' : 'blocker',
          label: r.label, message: r.reason, nextStep: r.nextStep
        });
      }
    }
    if (!tools.ffmpeg || !tools.ffprobe) {
      issues.push({ kind: 'tool', severity: 'blocker', message: '本机缺少 FFmpeg 或 ffprobe，审片与成片合成阶段将停下。' });
    }
    const previzMode = policies.previzPolicy?.videoMode ?? 'on_failure';
    const stillMode = policies.firstFramePolicy?.stillMode ?? (shotOptions.previzStill ? 'on' : 'disabled');
    if (!tools.blender && (stillMode !== 'disabled' || ['complex_shots', 'always'].includes(previzMode))) {
      issues.push({ kind: 'previz_conflict', severity: 'warning', message: '已选择首帧白模图或主动视频白模，但本机未检测到 Blender 4.2+。' });
    }
    if (!modelSupportsReferenceVideo(eff.video) && ['complex_shots', 'always'].includes(previzMode)) {
      issues.push({ kind: 'previz_model_conflict', severity: 'blocker', message: `当前出片模型（${eff.video?.modelName ?? eff.video?.route?.modelId}）不支持白模参考视频，仅建议关闭视频白模或更换模型（首帧图与首帧白模图不受影响）。` });
    }
    if (supplied.length && !(policies.localAssetPolicy?.suppliedRules?.length)) {
      issues.push({ kind: 'supplied_untagged', severity: 'info', count: supplied.length, message: `有 ${supplied.length} 份已导入自带素材尚未标注用途或关联名称，可在此预设匹配规则。` });
    }
    const ov = projectInfo.overview;
    if (!ov.originals && ov.outline === 'todo' && !ov.episodes.some(e => e.script !== 'todo')) {
      issues.push({ kind: 'intake_missing', severity: 'info', message: '尚未导入剧本原稿、大纲或分集剧本。' });
    }
    return issues;
  }

  function validateOneClickPrereqs({ routing, tools, policies, shotOptions, projectInfo, intake = {}, requireIntake = false }) {
    const checks = [];
    const eff = routing.effective ?? {};
    const addCheck = (id, label, status, detail, extra = {}) => checks.push({ id, label, status, detail, ...extra });

    // 1. Cindy host & agent route readiness
    const agentRoute = eff.agent;
    const hasCindyRegistered = Boolean(routing.hosts?.some(h => h.name === 'cindy'));
    const hasCindyOnline = Boolean(routing.hostsOnline?.includes('cindy'));
    if (!agentRoute?.ok) {
      addCheck('agent_host', '创作 Agent 与续跑插件', 'blocker', agentRoute?.reason || '创作 Agent 路由不可用', { nextStep: agentRoute?.nextStep });
    } else if (agentRoute.route?.host && agentRoute.route.host !== 'cindy') {
      addCheck('agent_host', '创作 Agent 与续跑插件', 'blocker', `当前创作 Agent 固定为「${agentRoute.route.host}」，一键成片须使用 Cindy 主宿主或设为任一在线宿主`);
    } else if (!hasCindyRegistered) {
      addCheck('agent_host', '创作 Agent 与续跑插件', 'blocker', '尚未检测到已登记的 Cindy 插件宿主，请先连接 Cindy OpenBacklot 插件');
    } else if (!hasCindyOnline) {
      addCheck('agent_host', '创作 Agent 与续跑插件', 'warn', 'Cindy 插件已登记但近期未心跳；启动后请保持 Cindy 客户端在线以自动续跑', { chain: agentRoute.chain });
    } else {
      addCheck('agent_host', '创作 Agent 与续跑插件', 'pass', `Cindy 主宿主在线（${agentRoute.chain || 'cindy'}）`, { chain: agentRoute.chain });
    }

    // 2. Media routes (image, video, voice, review)
    const localOnly = policies.kickoff?.localOnly === true;
    for (const cap of ['image', 'video']) {
      const r = eff[cap];
      const lbl = cap === 'image' ? '定妆与分镜出图模型' : '镜头视频生成模型';
      if (!r?.ok && localOnly && r?.code === 'PRIVACY_BLOCKED') {
        addCheck(`route_${cap}`, lbl, 'warn', '已选择只用本地素材、不外发：缺的' + (cap === 'image' ? '图片' : '镜头视频') + '会停下等你导入本地文件');
      } else if (!r?.ok) {
        addCheck(`route_${cap}`, lbl, 'blocker', r?.reason || `${lbl}未配置可用模型`, {
          code: r?.code, fixable: r?.code === 'PRIVACY_BLOCKED' ? 'grant' : null, nextStep: r?.nextStep
        });
      } else {
        const mcpNote = r.route?.method === 'agent-mcp' ? `（需确保会话内 MCP「${r.route.server}」已连接）` : '';
        addCheck(`route_${cap}`, lbl, 'pass', `${r.chain}${mcpNote}`);
      }
    }

    const revRoute = eff.review;
    if (revRoute?.route?.method === 'manual') {
      addCheck('route_review', '实片审查方式', 'blocker', '当前实片审查为「人工复核」，会阻塞零中断成片，需切换为本机读片核验（host-evidence）或多模态审片模型', {
        code: 'manual_review', fixable: 'clear_manual_review'
      });
    } else if (!revRoute?.ok) {
      if (revRoute?.code === 'ROUTE_MISSING' && policies.planDefaults?.allowHostEvidenceReview !== false) {
        addCheck('route_review', '实片审查方式', 'pass', '由当前 Agent 在本机抽帧与听音核验（host-evidence 默认回退）');
      } else {
        addCheck('route_review', '实片审查方式', 'blocker', revRoute?.reason || '审片模型未就绪', {
          code: revRoute?.code, fixable: revRoute?.code === 'PRIVACY_BLOCKED' ? 'grant' : null
        });
      }
    } else {
      addCheck('route_review', '实片审查方式', 'pass', revRoute.chain);
    }

    const voiceRoute = eff.voice;
    const voiceMode = policies.planDefaults?.voiceMode ?? 'original';
    if (voiceMode === 'local' && !tools.say) {
      addCheck('route_voice', '对白配音方式', 'blocker', '已选择本机 macOS 系统语音补音，但当前系统缺少 say 工具');
    } else if (voiceRoute?.code === 'PRIVACY_BLOCKED' && voiceMode !== 'original') {
      addCheck('route_voice', '对白配音方式', 'blocker', voiceRoute.reason, { code: 'PRIVACY_BLOCKED', fixable: 'grant' });
    } else if (voiceMode === 'local') {
      addCheck('route_voice', '对白配音方式', 'pass', '本机 macOS 系统语音（缺配音台词镜自动补音）');
    } else if (voiceRoute?.ok) {
      addCheck('route_voice', '对白配音方式', 'pass', `${voiceRoute.chain} / 保留原声`);
    } else {
      addCheck('route_voice', '对白配音方式', 'warn', '未配置外部配音模型，将沿用镜头原声或已有配音');
    }

    // 3. Local FFmpeg / ffprobe + previz / local asset compatibility
    if (!tools.ffmpeg || !tools.ffprobe) {
      addCheck('local_tools', '本机 FFmpeg / ffprobe', 'blocker', '本机缺少 FFmpeg 或 ffprobe，无法自动抽帧审片与合成最终成片');
    } else {
      addCheck('local_tools', '本机 FFmpeg / ffprobe', 'pass', 'FFmpeg 与 ffprobe 已就绪');
    }

    const previzMode = policies.previzPolicy?.videoMode ?? 'on_failure';
    const stillMode = policies.firstFramePolicy?.stillMode ?? (shotOptions?.previzStill ? 'on' : 'disabled');
    if (policies.localAssetPolicy?.mode === 'strict_local_only' && localOnly) {
      addCheck('policy_compat', '素材与白模策略兼容', 'warn', '只用本地素材：缺图时会停下等你导入，其余步骤照常自动推进');
    } else if (policies.localAssetPolicy?.mode === 'strict_local_only') {
      addCheck('policy_compat', '素材与白模策略兼容', 'blocker', '「严格仅用本地素材（strict_local_only）」会在缺图时暂停等待手工上传，一键成片须设为「优先本地，缺则 AI 生成」', {
        fixable: 'prefer_local'
      });
    } else if (!modelSupportsReferenceVideo(eff.video) && ['complex_shots', 'always'].includes(previzMode)) {
      addCheck('policy_compat', '素材与白模策略兼容', 'blocker', `当前视频模型（${eff.video?.modelName ?? eff.video?.route?.modelId}）不支持白模参考视频，需关闭主动视频白模`, {
        fixable: 'disable_video_previz'
      });
    } else if (!tools.blender && (stillMode !== 'disabled' || ['complex_shots', 'always'].includes(previzMode))) {
      addCheck('policy_compat', '素材与白模策略兼容', 'blocker', '已开启主动白模，但本机未检测到 Blender 4.2+，需改为仅失败兜底或安装 Blender', {
        fixable: 'disable_blender_previz'
      });
    } else {
      addCheck('policy_compat', '素材与白模策略兼容', 'pass', '策略兼容（缺图自动生成、过审自动采纳）');
    }

    // 4. Budget & retries ceiling
    const shotChances = Number(policies.retryPolicy?.shotChances ?? 5);
    const episodeMaxCalls = Number(policies.planDefaults?.episodeMaxCalls ?? 60);
    const totalMaxCalls = Number(policies.planDefaults?.totalMaxCalls ?? 240);
    if (!Number.isSafeInteger(shotChances) || shotChances < 1 || shotChances > 10 || !Number.isSafeInteger(episodeMaxCalls) || episodeMaxCalls < 5 || !Number.isSafeInteger(totalMaxCalls) || totalMaxCalls < episodeMaxCalls) {
      addCheck('budget_ceiling', '单镜自愈与调用预算', 'blocker', `预算参数无效：单镜上限 1–10（当前 ${shotChances}），整剧上限（${totalMaxCalls}）须不少于单集上限（${episodeMaxCalls}）`);
    } else {
      addCheck('budget_ceiling', '单镜自愈与调用预算', 'pass', `单镜最多自愈 ${shotChances} 次 ｜ 单集上限 ${episodeMaxCalls} 次 ｜ 整剧上限 ${totalMaxCalls} 次（超限自动择优兜底）`);
    }

    // 5. Creative input presence
    const ov = projectInfo.overview;
    const hasIntake = Boolean(
      ov.originals > 0 || ov.outline !== 'todo' || ov.episodes.some(e => e.script !== 'todo') ||
      (Array.isArray(intake.originals) && intake.originals.length > 0) ||
      (typeof intake.guidedBrief?.concept === 'string' && intake.guidedBrief.concept.trim().length > 0) ||
      intake.outline !== undefined
    );
    if (hasIntake) {
      addCheck('creative_intake', '剧本 / 创意输入', 'pass', '已有创作输入（原稿 / 创意简报 / 大纲或分集剧本）');
    } else {
      addCheck('creative_intake', '剧本 / 创意输入', requireIntake ? 'blocker' : 'warn', '尚未导入剧本原稿、创意简报或大纲；启动一键成片前至少需提供一句核心创意或一份原稿');
    }

    const blockers = checks.filter(c => c.status === 'blocker');
    const warnings = checks.filter(c => c.status === 'warn');
    return { ready: blockers.length === 0, checks, blockers, warnings };
  }

  function getKickoff(input) {
    const project = handle(input.projectId);
    const projectId = project.manifest.projectId;
    const pre = preflight();
    const routing = getRouting({ projectId });
    const policies = project.policies();
    const shotOptions = project.shotOptions();
    const automationOptions = project.automationOptions();
    const originals = content.listOriginals({ projectId }).originals;
    const supplied = project.suppliedMedia();
    const projectInfo = describe(project);
    const openPlans = plans.planStatus({ projectId }, null, { readOnly: true }).plans ?? [];
    const preferences = project.preferences.list();
    const videoSupportsReference = modelSupportsReferenceVideo(routing.effective?.video);
    const ep1Board = content.getContent({ projectId, kind: 'storyboard', episode: 1 });
    const dirContent = content.getContent({ projectId, kind: 'director' });
    const assetsContent = content.getContent({ projectId, kind: 'assets' });
    const acceptedAssetList = assetsContent.accepted?.value ?? [];
    const ep1Shots = ep1Board.accepted?.value?.shots ?? [];
    const firstEpisodeShots = ep1Shots.length;
    const firstEpisodeTierReport = firstEpisodeShots
      ? compileShotTiers(ep1Shots, { director: dirContent.accepted?.value ?? null })
      : null;
    const inheritableProjects = [];
    if (workspace?.projects) {
      for (const entry of workspace.projects()) {
        if (inheritableProjects.length >= 12) break;
        if (!entry?.id || entry.id === projectId) continue;
        try {
          const sibling = handle(entry.id);
          const sAssets = content.getContent({ projectId: entry.id, kind: 'assets' }).accepted?.value ?? [];
          const hasDir = Boolean(sibling.view(contentTarget('director')).accepted);
          if (!sAssets.length && !hasDir) continue;
          const sPd = sibling.policy?.('planDefaults') ?? {};
          inheritableProjects.push({
            projectId: entry.id,
            title: sibling.manifest.title,
            assetCount: sAssets.length,
            hasDirector: hasDir,
            deliveryProfile: sPd.deliveryProfile ?? null
          });
        } catch {}
      }
    }
    const oneClickPrereqs = validateOneClickPrereqs({ routing, tools: pre.tools, policies, shotOptions, projectInfo });
    const calibrationPlan = openPlans.find(v => v.status?.reason === 'calibration_required') ?? null;
    const pd = policies.planDefaults ?? {};
    const visualPreviews = [];
    for (const a of acceptedAssetList) {
      if (visualPreviews.length >= 6) break;
      if (!a?.name || !['character', 'scene'].includes(a.type)) continue;
      let passed = null;
      for (const use of ['portrait', 'sheet']) {
        const slot = project.media.listSlot(assetSlot(a.name, use));
        const acc = slot.accepted ? slot.versions.find(v => v.id === slot.accepted) : null;
        passed = acc ?? slot.versions.filter(v => v.state === 'candidate').reverse().find(v => project.media.reviewsFor([v.id]).at(-1)?.outcome === 'pass') ?? null;
        if (passed?.file) break;
      }
      if (!passed?.file) continue;
      const dataUrl = visualPreviewDataUrl(project, passed, path.join(project.root, passed.file));
      visualPreviews.push({
        name: a.name,
        type: a.type,
        role: a.type === 'character' ? '角色定妆' : '场景主图',
        mediaId: passed.id,
        file: passed.file,
        ...(dataUrl && { dataUrl })
      });
    }
    return {
      projectId,
      title: project.manifest.title,
      path: project.root,
      ...pre,
      routing,
      textStageReady: true,
      mediaStageReady: Boolean(pre.tools.ffmpeg && pre.tools.ffprobe && routing.effective?.image?.ok && routing.effective?.video?.ok),
      videoSupportsReference,
      policies,
      shotOptions,
      automationOptions,
      originals: originals.map(o => ({
        name: o.name, revisionId: o.revisionId, bytes: o.bytes, screenplay: o.screenplay, episodes: o.episodes
      })),
      supplied,
      assets: acceptedAssetList,
      visualPreviews,
      inheritableProjects,
      overview: projectInfo.overview,
      episodes: projectInfo.episodes,
      firstEpisodeShots,
      firstEpisodeTierReport,
      preferences,
      awaitingCalibration: Boolean(calibrationPlan),
      calibrationPlanId: calibrationPlan?.plan?.id ?? null,
      calibrationMode: calibrationPlan?.status?.calibrationMode ?? pd.calibrationMode ?? 'none',
      openPlans: openPlans.map(v => ({ id: v.plan.id, template: v.plan.template, title: v.plan.title, state: v.plan.state, statusReason: v.status?.reason ?? null })),
      allowedDirs: allowedRoots(project),
      oneClickPrereqs,
      autoBindableRouting: discoverAutoBindableRouting(routing, pre.tools),
      promptAnchors: project.lineage?.listPromptAnchors ? project.lineage.listPromptAnchors() : [],
      workspaceTrust: workspace?.trustStatus?.() ?? null,
      recommendedPreset: (() => {
        const trust = workspace?.trustStatus?.() ?? null;
        const epCount = projectInfo.episodes?.length ?? 0;
        const isShortSingle = epCount <= 1 && (firstEpisodeShots === 0 || firstEpisodeShots <= 12);
        // 短片默认直推全自动导演（由预算上限 + 逐镜盲审 + 整片匿名观众盲看 + 兜底披露把关）；
        // 长片/多集或真实用户对照 >=10 组且一致率跌破 80% 时，降级推荐联合导演（开拍前 1 次定调）。
        const trustDropped = Boolean(trust && trust.pairs >= 10 && !trust.mayAdopt);
        return (isShortSingle && !trustDropped) ? 'one_click_auto' : 'managed_fast';
      })(),
      missingDecisions: missingDecisions({ routing, tools: pre.tools, policies, shotOptions, supplied, projectInfo })
    };
  }

  function scanLocalDir(input) {
    const project = handle(input.projectId);
    let rawDir = typeof input.dirPath === 'string' ? input.dirPath.trim() : '';
    need(rawDir.length > 0, '请输入要扫描的本机文件夹路径');
    if (rawDir.startsWith('~/')) rawDir = path.join(os.homedir(), rawDir.slice(2));
    need(path.isAbsolute(rawDir), '文件夹路径须为绝对路径（或 ~/ 开头）');
    let realDir;
    try { realDir = fs.realpathSync(rawDir); } catch { throw new ProjectError('NOT_FOUND', '找不到该文件夹：' + rawDir); }
    const roots = allowedRoots(project);
    if (!roots.some(r => realDir === r || realDir.startsWith(r + path.sep))) {
      throw new ProjectError('FORBIDDEN', '只允许扫描作品目录、下载、桌面、影片、图片、音乐或 OPENBACKLOT_MEDIA_DIRS 中的文件夹', { allowed: roots });
    }
    need(fs.statSync(realDir).isDirectory(), '路径不是文件夹：' + realDir);
    const originals = [];
    const supplied = [];
    const TEXT_EXT = new Set(['.txt', '.md', '.fountain', '.docx']);
    const MEDIA_EXT = {
      '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image',
      '.mp4': 'video', '.mov': 'video', '.webm': 'video',
      '.mp3': 'audio', '.wav': 'audio', '.m4a': 'audio'
    };
    const walk = (dir, depth) => {
      if (originals.length + supplied.length >= 100) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        if (originals.length + supplied.length >= 100) break;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth < 2) walk(full, depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;
        const parsed = path.parse(entry.name);
        const ext = parsed.ext.toLowerCase();
        const stat = fs.statSync(full);
        if (!stat.size) continue;
        if (TEXT_EXT.has(ext) && stat.size <= 20 * 1024 * 1024) {
          let rawText = '';
          let screenplay = false;
          let preview = null;
          try {
            const bytes = fs.readFileSync(full);
            rawText = ext === '.docx' ? extractDocxText(bytes) : decoder.decode(bytes);
            preview = inspectScriptPreview(rawText);
            screenplay = preview.isScreenplay;
          } catch {}
          originals.push({ name: entry.name, path: full, size: stat.size, screenplay, ...(preview ? { preview } : {}) });
        } else if (MEDIA_EXT[ext] && stat.size <= 200 * 1024 * 1024) {
          const kind = MEDIA_EXT[ext];
          const stem = parsed.name;
          let role = 'portrait';
          let assetName = stem.replace(/[_-]?(?:定妆照?|参考图?)$/u, '');
          if (kind === 'video') { role = 'video'; assetName = ''; }
          else if (kind === 'audio') { role = 'voice_sample'; assetName = stem.replace(/[_-]?(?:声音样本|音色|声音)$/u, ''); }
          else if (/多视图/u.test(stem)) { role = 'sheet'; assetName = stem.replace(/[_-]?多视图$/u, ''); }
          else if (/场景|机位|外景|内景/u.test(stem)) { role = 'scene'; assetName = stem.replace(/[_-]?(?:场景|机位|参考图?)$/u, ''); }
          supplied.push({ name: entry.name, path: full, kind, size: stat.size, role, assetName });
        }
      }
    };
    walk(realDir, 0);
    return { dirPath: realDir, originals, supplied };
  }

  function parseScriptFile(input = {}) {
    const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : '剧本.txt';
    const ext = path.extname(name).toLowerCase();
    let text = '';
    if (typeof input.text === 'string') {
      text = input.text;
    } else if (typeof input.base64 === 'string' && input.base64) {
      const buf = Buffer.from(input.base64, 'base64');
      need(buf.length > 0 && buf.length <= 20 * 1024 * 1024, `${name} 为空或超过 20 MB`);
      if (ext === '.docx') {
        try { text = extractDocxText(buf); }
        catch (err) { throw new ProjectError('INVALID', `解析 Word 文档失败：${err.message}`); }
      } else {
        text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
      }
    } else {
      throw new ProjectError('INVALID', '请提供剧本正文 text 或文件内容 base64');
    }
    const preview = inspectScriptPreview(text);
    const normalizedName = ext === '.docx' ? name.replace(/\.docx$/i, '.txt') : name;
    return { name: normalizedName, originalName: name, text, preview };
  }

  function applyKickoff(input, caller) {
    if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', '只有本机用户或经明确授权的宿主可以保存开局规划');
    if (input.calibrate === true) return calibrateProject(input, caller);
    const project = handle(input.projectId);
    const projectId = project.manifest.projectId;
    const actor = caller.actor ?? 'user:web';
    const LEGACY_TIER_PRESET = { beginner: 'one_click_auto', advanced: 'managed_fast', pro: 'precision_control' };
    const resolvedPresetId = input.preset ?? (input.tier ? LEGACY_TIER_PRESET[input.tier] : null);
    if (input.preset != null && !KICKOFF_PRESETS[input.preset]) throw new ProjectError('INVALID', '未知的开局预设：' + input.preset);
    if (input.tier != null && !LEGACY_TIER_PRESET[input.tier]) throw new ProjectError('INVALID', '未知的档位：' + input.tier);
    const priorKickoff = project.policy('kickoff') ?? {};
    const localOnly = input.localOnly != null ? Boolean(input.localOnly) : Boolean(priorKickoff.localOnly);
    if (localOnly && Array.isArray(input.grants) && input.grants.some(g => g?.allowed !== false))
      throw new ProjectError('PRIVACY_BLOCKED', '仅本机模式不能同时开启外发授权', { localOnly: true });
    const preset = resolvedPresetId ? KICKOFF_PRESETS[resolvedPresetId]
      : (input.localOnly != null ? { id: null, shotOptions: {}, automationOptions: {}, policies: {
          localAssetPolicy: { mode: localOnly ? 'strict_local_only' : 'prefer_local' } } } : null);
    // 1. Apply shotOptions / automationOptions (preset base -> explicit overrides)
    const optionPatch = {
      ...(preset?.shotOptions ?? {}),
      ...(preset?.automationOptions ?? {}),
      ...(input.shotOptions ?? {}),
      ...(input.automationOptions ?? {})
    };
    for (const [name, enabled] of Object.entries(optionPatch)) {
      if (typeof enabled === 'boolean') project.setShotOption(name, enabled, actor);
    }

    // 2. Apply structured policies (preset base -> explicit patches -> creative blueprint -> kickoff completion)
    const policyPatch = {};
    for (const key of ['localAssetPolicy', 'retryPolicy', 'firstFramePolicy', 'previzPolicy', 'assetPrepPolicy', 'planDefaults']) {
      if (preset?.policies?.[key] || input.policies?.[key]) {
        policyPatch[key] = { ...(preset?.policies?.[key] ?? {}), ...(input.policies?.[key] ?? {}) };
      }
    }
    const existingPd = project.policy('planDefaults') ?? {};
    let inheritSource = null;
    if (typeof input.inheritFromProjectId === 'string' && input.inheritFromProjectId.trim() && input.inheritFromProjectId.trim() !== projectId) {
      inheritSource = handle(input.inheritFromProjectId.trim());
    }
    const inheritPd = inheritSource ? (inheritSource.policy?.('planDefaults') ?? {}) : null;
    const topCreative = {};
    for (const f of ['deliveryProfile', 'multiModelRouting', 'autoDirector']) {
      if (input[f] !== undefined) topCreative[f] = input[f];
      else if (inheritPd && inheritPd[f] != null && input.policies?.planDefaults?.[f] === undefined && existingPd[f] == null) {
        topCreative[f] = inheritPd[f];
      }
    }
    const incomingPd = { ...(policyPatch.planDefaults ?? {}), ...topCreative };
    if (Object.keys(topCreative).length) policyPatch.planDefaults = { ...(policyPatch.planDefaults ?? {}), ...topCreative };
    if (policyPatch.planDefaults && input.policies?.planDefaults?.aspectRatio === undefined && input.aspectRatio === undefined && existingPd.aspectRatio && existingPd.aspectRatio !== 'portrait') policyPatch.planDefaults.aspectRatio = existingPd.aspectRatio;
    if (localOnly) policyPatch.localAssetPolicy = { ...(policyPatch.localAssetPolicy ?? {}), mode: 'strict_local_only' };
    const promptRaw = [input.intake?.guidedBrief?.concept, ...(Array.isArray(input.intake?.originals) ? input.intake.originals.map(o => o?.text) : [])].filter(Boolean).join("\n").trim();
    if (promptRaw && project.lineage?.savePromptAnchors) {
      const anchors = extractVerbatimPromptAnchors(promptRaw);
      if (anchors.length) project.lineage.savePromptAnchors({ scope: "project", sourcePrompt: promptRaw.slice(0, 600), anchors, replaceScope: false, actor });
    }
    const existingKickoff = project.policy('kickoff') ?? {};
    const willBeOneClick = Boolean(policyPatch.planDefaults?.oneClickAuto ?? existingPd.oneClickAuto);
    policyPatch.kickoff = {
      ...existingKickoff,
      ...(input.policies?.kickoff ?? {}),
      ...(preset?.id ? { preset: preset.id } : {}),
      ...(input.localOnly != null ? { localOnly } : {}),
      ...(!input.draft && !willBeOneClick ? { completed: true, completedAt: new Date(now()).toISOString() } : {})
    };
    project.setPolicies(policyPatch, actor);

    // 3. Project routing overrides & material grants
    if (input.routing && typeof input.routing === 'object') {
      for (const [capability, value] of Object.entries(input.routing)) {
        if (value === undefined) continue;
        setRouting({ scope: 'project', projectId, capability, value }, caller);
      }
    }
    const afterRouteCheck = getRouting({ projectId });
    const allowHostReview = project.policy('planDefaults')?.allowHostEvidenceReview !== false;
    if (
      input.routing?.review === undefined &&
      afterRouteCheck.effective?.review?.route?.method === 'manual' &&
      input.clearManualReview !== false &&
      (input.clearManualReview === true || (allowHostReview && ['managed_fast', 'first_frame_calibrated', 'precision_control', 'one_click_auto', 'quick_shoot'].includes(preset?.id)))
    ) {
      setRouting({ scope: 'project', projectId, capability: 'review', value: { method: 'host-evidence' } }, caller);
    }
    if (localOnly && input.localOnly === true) {
      // "Nothing leaves this computer": withdraw what was granted to cloud tools for this work.
      for (const g of getRouting({ projectId }).grants ?? []) {
        if (g?.capability && g?.provider) setGrant({ projectId, capability: g.capability, provider: g.provider, allowed: false }, caller);
      }
    }
    if (input.grantEffectiveDefaults === true && !localOnly) {
      const effRouting = getRouting({ projectId }).effective ?? {};
      for (const cap of ['image', 'video', 'voice', 'review']) {
        const item = effRouting[cap];
        if (!item?.route) continue;
        if (item.code !== 'PRIVACY_BLOCKED' && !item.needsGrant) continue;
        const provider = item.provider;
        if (provider) setGrant({ projectId, capability: cap, provider, allowed: true }, caller);
      }
    }
    if (Array.isArray(input.grants)) {
      need(input.grants.length <= 10, 'grants 一次最多设置 10 条');
      for (const g of input.grants) {
        need(g && typeof g === 'object', 'grants 每项须为对象');
        setGrant({ projectId, capability: g.capability, provider: g.provider, allowed: g.allowed !== false }, caller);
      }
    }
    if ((input.rememberAsWorkspaceDefault === true || input.saveAsWorkspaceDefault === true) && workspace?.setDefaultKickoff) {
      workspace.setDefaultKickoff({
        ...(preset?.id ? { preset: preset.id } : {}),
        ...(input.tier ? { tier: input.tier } : {}),
        ...(input.localOnly != null ? { localOnly } : {}),
        ...(input.grantEffectiveDefaults != null ? { grantWorkspaceModels: Boolean(input.grantEffectiveDefaults && !localOnly) } : {}),
        ...(input.clearManualReview != null ? { clearManualReview: Boolean(input.clearManualReview) } : {})
      });
    }

    // 3b. Strict one-click prerequisite check BEFORE intake/completion/plan creation
    const textOnlyStart = Boolean(input.initialPlan?.textOnly);
    if (willBeOneClick && !input.draft) {
      if (!textOnlyStart) {
        const pre = preflight();
        const postRouting = getRouting({ projectId });
        const postPolicies = project.policies();
        const prereqs = validateOneClickPrereqs({
          routing: postRouting,
          tools: pre.tools,
          policies: postPolicies,
          shotOptions: project.shotOptions(),
          projectInfo: describe(project),
          intake: input.intake ?? {},
          requireIntake: Boolean(input.initialPlan?.create && input.initialPlan?.start && !input.allowEmptyIntake)
        });
        if (!prereqs.ready) {
          throw new ProjectError(
            'PREFLIGHT_FAILED',
            '一键成片前置校验未通过：' + prereqs.blockers.map(b => `${b.label}（${b.detail}）`).join('；'),
            { prereqs, blockers: prereqs.blockers }
          );
        }
      }
      project.setPolicy('kickoff', { completed: true, completedAt: new Date(now()).toISOString() }, actor);
    }

    // 4. Initial creative preferences
    const savedPreferences = [];
    if (Array.isArray(input.preferences)) {
      need(input.preferences.length <= 20, '初始偏好最多 20 条');
      for (const pref of input.preferences) {
        if (!pref?.rule?.trim()) continue;
        savedPreferences.push(savePreference({
          id: pref.id || randomUUID(),
          projectId,
          scope: pref.scope ?? 'project',
          stage: pref.stage ?? 'all',
          rule: pref.rule.trim(),
          condition: pref.condition ?? '',
          expectedVersion: 0,
          enabled: true,
          userConfirmation: input.userConfirmation
        }, caller));
      }
    }

    const stylePreset = project.policy('planDefaults')?.mediaStylePreset;
    if (stylePreset && typeof stylePreset === 'object') {
      const styleParts = [
        stylePreset.medium && `媒介与画风：${stylePreset.medium}`,
        stylePreset.tone && `色调与光影基调：${stylePreset.tone}`,
        stylePreset.era && `时代背景与美术约束：${stylePreset.era}`,
        stylePreset.pacingArchetype && `镜头与叙事节奏：${stylePreset.pacingArchetype}`,
        stylePreset.costumeLock && `角色造型锁词约定：${stylePreset.costumeLock}`
      ].filter(Boolean);
      if (styleParts.length) {
        const ruleText = styleParts.join('；');
        const existingRules = new Set(project.preferences.list().map(p => p.rule));
        if (!existingRules.has(ruleText) && !savedPreferences.some(p => p.rule === ruleText)) {
          savedPreferences.push(savePreference({
            id: randomUUID(), projectId, scope: 'project', stage: 'all',
            rule: ruleText, condition: '', expectedVersion: 0, enabled: true,
            userConfirmation: input.userConfirmation
          }, caller));
        }
      }
    }

    // 5. Intake: guided brief, originals, episodes adoption, supplied media + tagging rules
    const intakeReceipts = { originals: [], episodes: [], supplied: [], content: [], claimed: [] };
    const intake = input.intake ?? {};
    if (intake.guidedBrief && typeof intake.guidedBrief === 'object' && typeof intake.guidedBrief.concept === 'string' && intake.guidedBrief.concept.trim()) {
      const gb = intake.guidedBrief;
      const clip = (v, max = 2000) => typeof v === 'string' ? v.trim().slice(0, max) : '';
      const concept = clip(gb.concept);
      const characters = clip(gb.characters);
      const style = clip(gb.style, 500);
      const pacing = clip(gb.pacing, 500);
      const episodesCount = clip(String(gb.episodesCount ?? ''), 40);
      const sections = [
        '# 创意简报',
        '',
        '## 核心概念与冲突',
        concept,
        characters ? '\n## 主要人物\n' + characters : '',
        style ? '\n## 视觉画风与基调\n' + style : '',
        pacing ? '\n## 镜头与节奏偏好\n' + pacing : '',
        episodesCount ? '\n## 预计集数\n' + episodesCount : ''
      ].filter(Boolean).join('\n');
      let briefOrig;
      try {
        briefOrig = content.importOriginal({ projectId, name: '创意简报.md', text: sections }, caller);
      } catch (err) {
        if (err.code === 'CONFLICT') {
          const existing = content.listOriginals({ projectId }).originals.find(o => o.name === '创意简报.md');
          if (!existing) throw err;
          briefOrig = { projectId, name: existing.name, revisionId: existing.revisionId, digest: existing.digest, locked: true, existing: true };
        } else throw err;
      }
      intakeReceipts.originals.push(briefOrig);
      const autoRule = [style, pacing].filter(Boolean).join('；');
      if (autoRule && !savedPreferences.some(p => p.rule === autoRule)) {
        savedPreferences.push(savePreference({
          id: randomUUID(), projectId, scope: 'project', stage: 'all',
          rule: autoRule, condition: '', expectedVersion: 0, enabled: true,
          userConfirmation: input.userConfirmation
        }, caller));
      }
    }
    if (Array.isArray(intake.originals)) {
      for (const item of intake.originals) {
        need(item && typeof item.name === 'string' && item.name.trim(), '原稿文件名无效');
        let origName = item.name.trim();
        let origText = item.text;
        let origBase64 = item.base64;
        if (typeof origText !== 'string' && typeof origBase64 !== 'string' && item.path) {
          origBase64 = readLocalBytes(project, item).toString('base64');
        }
        if (typeof origText !== 'string' && typeof origBase64 === 'string' && /\.docx$/i.test(origName)) {
          try {
            origText = extractDocxText(Buffer.from(origBase64, 'base64'));
            origBase64 = undefined;
            origName = origName.replace(/\.docx$/i, '.txt');
          } catch (err) {
            throw new ProjectError('INVALID', `解析 Word 文档 ${origName} 失败：${err.message}`);
          }
        }
        let orig;
        try {
          orig = content.importOriginal({ projectId, name: origName, text: origText, base64: origBase64 }, caller);
        } catch (err) {
          // Idempotent reuse when identical bytes already locked under this name
          if (err.code === 'CONFLICT') {
            const existing = content.listOriginals({ projectId }).originals.find(o => o.name === origName);
            if (!existing) throw err;
            orig = { projectId, name: existing.name, revisionId: existing.revisionId, digest: existing.digest, locked: true, existing: true };
          } else throw err;
        }
        intakeReceipts.originals.push(orig);
        if (item.adoptEpisodes) {
          const fullText = typeof origText === 'string' ? origText : decoder.decode(Buffer.from(origBase64, 'base64'));
          const headings = fullText.match(new RegExp(EPISODE_HEADING_RE.source, 'gim'))?.length || 1;
          const wanted = Array.isArray(item.adoptEpisodes) ? item.adoptEpisodes : null;
          const count = wanted ? Math.max(headings, ...wanted) : headings;
          const chunks = count > 1 && looksLikeScreenplay(fullText) ? originalEpisodes(fullText, count) : [fullText];
          for (let i = 0; i < chunks.length; i++) {
            const ep = i + 1;
            if (wanted && !wanted.includes(ep)) continue;
            const current = content.getContent({ projectId, kind: 'episode', episode: ep });
            if (current.accepted) continue;
            const sub = content.submitContent({ projectId, kind: 'episode', episode: ep, text: chunks[i], expectedBase: null, operationId: `kickoff-ep-${ep}-${orig.digest.slice(0, 12)}` }, caller);
            if (!sub.autoApproved) project.approve(sub.id, { actor, note: '开局引导采纳原稿分集剧本' });
            intakeReceipts.episodes.push({ episode: ep, revisionId: sub.id, adopted: true });
          }
        }
      }
    }

    if (Array.isArray(intake.supplied)) {
      const rules = [...(project.policy('localAssetPolicy').suppliedRules ?? [])];
      for (const item of intake.supplied) {
        need(item && typeof item.name === 'string' && item.name.trim(), '素材文件名无效');
        const bytes = readLocalBytes(project, item);
        const maxSize = item.path ? 200 * 1024 * 1024 : 20 * 1024 * 1024;
        need(bytes.length > 0 && bytes.length <= maxSize, `${item.name} 大小超出限制`);
        const fmt = detectMedia(bytes);
        need(fmt, `无法识别 ${item.name} 的图片/视频/音频格式`);
        const stored = project.storeSuppliedMedia(item.name.trim(), bytes, fmt.kind);
        intakeReceipts.supplied.push(stored);
        if (item.role || item.assetName || item.episode || item.shot) {
          const entry = {
            id: stored.id, name: stored.name, kind: stored.kind,
            role: item.role ?? 'reference',
            userUploaded: true,
            ...(item.assetName && { assetName: item.assetName }),
            ...(item.episode && { episode: item.episode }),
            ...(item.shot && { shot: item.shot })
          };
          const idx = rules.findIndex(r => r.id === stored.id || r.name === stored.name);
          if (idx >= 0) rules[idx] = entry; else rules.push(entry);
        }
      }
      if (rules.length) project.setPolicy('localAssetPolicy', { suppliedRules: rules }, actor);
    }

    for (const kind of ['outline', 'assets']) {
      if (intake[kind] !== undefined) {
        const cur = content.getContent({ projectId, kind });
        const sub = content.submitContent({
          projectId, kind,
          ...(typeof intake[kind] === 'string' ? { text: intake[kind] } : { value: intake[kind] }),
          expectedBase: cur.accepted?.id ?? null,
          operationId: `kickoff-${kind}-${randomUUID().slice(0, 8)}`
        }, caller);
        if (!sub.autoApproved && kind === 'assets') project.approve(sub.id, { actor, note: '开局引导导入设定库' });
        intakeReceipts.content.push({ kind, revisionId: sub.id });
      }
    }

    if (inheritSource) {
      const opBase = input.operationId || randomUUID().slice(0, 8);
      const srcAssets = content.getContent({ projectId: inheritSource.manifest.projectId, kind: 'assets' }).accepted?.value ?? [];
      const curAssets = content.getContent({ projectId, kind: 'assets' });
      const inheritedAssets = [];
      const inheritedMedia = [];
      if (srcAssets.length) {
        const merged = [...(curAssets.accepted?.value ?? [])];
        for (const item of srcAssets) {
          const idx = merged.findIndex(x => x.name === item.name);
          if (idx >= 0) merged[idx] = { ...item };
          else merged.push({ ...item });
          inheritedAssets.push(item.name);
        }
        const rev = content.submitContent({
          projectId, kind: 'assets', value: merged,
          expectedBase: curAssets.accepted?.id ?? null,
          operationId: `kickoff-inherit-assets-${opBase}`
        }, caller);
        if (!rev.autoApproved && rev.state === 'candidate') {
          project.approve(rev.id, { actor, note: `开局继承自作品《${inheritSource.manifest.title}》` });
        }
        for (const asset of srcAssets) {
          const uses = (asset.type ?? 'character') === 'character' ? ['portrait', 'sheet', 'voice_sample'] : ['portrait'];
          for (const use of uses) {
            let sSlot;
            try { sSlot = inheritSource.media.listSlot(assetSlot(asset.name, use)); } catch { continue; }
            const acc = sSlot.accepted ? sSlot.versions.find(v => v.id === sSlot.accepted) : null;
            if (!acc) continue;
            const srcFile = path.join(inheritSource.root, acc.file);
            if (!fs.existsSync(srcFile)) continue;
            const assetKey = createHash('sha256').update(String(asset.name)).digest('hex').slice(0, 12);
            const added = project.media.addMedia(assetSlot(asset.name, use), fs.readFileSync(srcFile), {
              kind: acc.kind,
              ext: path.extname(acc.file).slice(1) || (acc.kind === 'audio' ? 'mp3' : 'png'),
              mime: acc.mime,
              source: 'inherited',
              actor,
              origin: `${inheritSource.manifest.projectId}:${acc.id}`,
              operationId: `kickoff-inherit-media-${opBase}-${assetKey}-${use}`
            });
            try { project.media.decide(added.id, 'accepted', { actor }); } catch (err) { if (err.code !== 'CONFLICT') throw err; }
            inheritedMedia.push({ asset: asset.name, use, mediaId: added.id });
          }
        }
      }
      let directorInherited = false;
      if (input.inheritDirector !== false) {
        const srcDir = content.getContent({ projectId: inheritSource.manifest.projectId, kind: 'director' }).accepted?.value ?? null;
        const curDir = content.getContent({ projectId, kind: 'director' });
        if (srcDir && !curDir.accepted) {
          const dRev = content.submitContent({
            projectId, kind: 'director', value: srcDir,
            expectedBase: null,
            operationId: `kickoff-inherit-director-${opBase}`
          }, caller);
          if (!dRev.autoApproved && dRev.state === 'candidate') {
            project.approve(dRev.id, { actor, note: `开局继承自作品《${inheritSource.manifest.title}》导演总纲` });
          }
          directorInherited = true;
        }
      }
      intakeReceipts.inherited = {
        sourceProjectId: inheritSource.manifest.projectId,
        sourceTitle: inheritSource.manifest.title,
        assets: inheritedAssets,
        mediaCount: inheritedMedia.length,
        directorInherited
      };
    }

    if (claimSupplied) {
      intakeReceipts.claimed = claimSupplied(project, caller);
    }
    if (willBeOneClick && !input.draft) {
      content.syncStoryboardTags?.(project, { actor: 'agent:one-click-auto' });
    }

    // 6. Optional initial production plan creation & start
    let createdPlan = null;
    if (input.initialPlan?.create) {
      const ep = input.initialPlan.episode ?? 1;
      const ov = describe(project).overview;
      const epInfo = ov.episodes.find(e => e.no === ep);
      const hasDirector = Boolean(project.view(contentTarget('director')).accepted);
      const needsDirector = Boolean(project.policy('planDefaults')?.autoDirector) && !hasDirector;
      let template = input.initialPlan.textOnly ? 'prepare' : (input.initialPlan.template ?? 'auto');
      if (template === 'auto') {
        if (epInfo?.storyboard === 'done' && !needsDirector) template = 'delivery';
        else template = 'prepare';
      }
      try {
        const draft = plans.proposePlan({
          projectId, template, episode: ep,
          sampleSeq: willBeOneClick ? null : input.initialPlan.sampleSeq,
          voiceMode: input.initialPlan.voiceMode,
          maxInitial: input.initialPlan.maxInitial,
          maxRetakes: input.initialPlan.maxRetakes,
          maxCalls: input.initialPlan.maxCalls ?? (willBeOneClick ? project.policy('planDefaults')?.defaultMaxCalls : undefined),
          autoAdvance: willBeOneClick ? true : input.initialPlan.autoAdvance
        }, caller);
        createdPlan = draft;
        if (input.initialPlan.start) {
          const online = getRouting({ projectId }).hostsOnline ?? [];
          createdPlan = controlPlan({
            projectId, planId: draft.plan.id, action: 'start',
            // Stay in the conversation that started it unless the user asked for a background task.
            runner: input.initialPlan.runner ?? (project.policy('planDefaults')?.runMode === 'background' && online.includes('cindy') ? 'cindy' : 'chat'),
            ...(input._session ? { _session: input._session } : {}),
            maxInitial: input.initialPlan.maxInitial,
            maxRetakes: input.initialPlan.maxRetakes,
            maxCalls: input.initialPlan.maxCalls
          }, caller);
        }
      } catch (err) {
        if (!(template === 'prepare' && /文字素材都已齐全/.test(err.message))) throw err;
      }
    }

    if (createdPlan?.plan?.id && caller?.kind === 'user' && Number.isSafeInteger(input.kickoffPageSeconds) && input.kickoffPageSeconds >= 0) {
      project.plans.recordReportTiming(createdPlan.plan.id, input.kickoffPageSeconds, actor);
    }
    return {
      ...getKickoff({ projectId }),
      savedPreferences,
      intakeReceipts,
      createdPlan
    };
  }

  function calibrateProject(input, caller) {
    if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', '只有本机用户可以在工作台或经确认后执行开拍前校准');
    const projectId = input.projectId;
    const project = handle(projectId);
    const actor = caller.actor ?? 'user';

    // 1. Optional routing updates (e.g., pinned Mivo capabilityId / modelHint / qualityTier / nativeAudio / backups)
    if (input.routing && typeof input.routing === 'object') {
      for (const [capability, value] of Object.entries(input.routing)) {
        if (value === undefined) continue;
        setRouting({ scope: 'project', projectId, capability, value }, caller);
      }
    }
    if (input.grantEffectiveDefaults !== false && !project.policy('kickoff')?.localOnly) {
      const effRouting = getRouting({ projectId }).effective ?? {};
      for (const cap of ['image', 'video', 'voice', 'review']) {
        const item = effRouting[cap];
        if (!item?.route || (item.code !== 'PRIVACY_BLOCKED' && !item.needsGrant)) continue;
        const provider = item.provider;
        if (provider) setGrant({ projectId, capability: cap, provider, allowed: true }, caller);
      }
    }

    // 2. Apply policy updates & stamp calibratedAt
    const pd = project.policy('planDefaults') ?? {};
    const calTimestamp = new Date(now()).toISOString();
    const incomingPd = input.policies?.planDefaults ?? {};
    const calMode = input.calibrationMode ?? incomingPd.calibrationMode ?? (input.runSampleShot === true ? 'bible_and_sample' : pd.calibrationMode === 'none' ? 'bible_only' : pd.calibrationMode);
    const policyPatch = {};
    for (const key of ['localAssetPolicy', 'retryPolicy', 'firstFramePolicy', 'previzPolicy', 'assetPrepPolicy']) {
      if (input.policies?.[key]) policyPatch[key] = { ...input.policies[key] };
    }
    policyPatch.planDefaults = {
      ...incomingPd,
      ...(input.voiceCast !== undefined ? { voiceCast: input.voiceCast } : {}),
      ...(input.voiceMix !== undefined ? { voiceMix: input.voiceMix } : {}),
      ...(input.subtitleMode !== undefined ? { subtitleMode: input.subtitleMode } : {}),
      ...(input.batchPolicy !== undefined ? { batchPolicy: input.batchPolicy } : {}),
      ...(input.dialoguePolicy !== undefined ? { dialoguePolicy: input.dialoguePolicy } : {}),
      ...(input.sceneViewTemplate !== undefined ? { sceneViewTemplate: input.sceneViewTemplate } : {}),
      ...(input.mediaStylePreset !== undefined ? { mediaStylePreset: input.mediaStylePreset } : {}),
      ...(calMode ? { calibrationMode: calMode } : {}),
      ...(input.oneClickAuto !== undefined ? { oneClickAuto: Boolean(input.oneClickAuto) } : {}),
      calibratedAt: calTimestamp
    };
    project.setPolicies(policyPatch, actor);
    if (input.shotOptions && typeof input.shotOptions === 'object') {
      for (const [k, v] of Object.entries(input.shotOptions)) if (typeof v === 'boolean') project.setShotOption(k, v, actor);
    }
    if (input.automationOptions && typeof input.automationOptions === 'object') {
      for (const [k, v] of Object.entries(input.automationOptions)) if (typeof v === 'boolean') project.setShotOption(k, v, actor);
    }

    // 3. Optional character/scene asset edits (e.g., style description, appearance, views, voice)
    let updatedAssets = null;
    if (Array.isArray(input.assets) || Array.isArray(input.assetPatches)) {
      const cur = content.getContent({ projectId, kind: 'assets' });
      let nextList;
      if (Array.isArray(input.assets)) {
        nextList = input.assets;
      } else {
        const baseList = Array.isArray(cur.accepted?.value) ? structuredClone(cur.accepted.value) : [];
        for (const p of input.assetPatches) {
          if (!p?.name) continue;
          const idx = baseList.findIndex(a => a.name === p.name && (!p.type || a.type === p.type));
          if (idx >= 0) baseList[idx] = { ...baseList[idx], ...p };
          else baseList.push(p);
        }
        nextList = baseList;
      }
      const sub = content.submitContent({
        projectId, kind: 'assets', value: nextList,
        expectedBase: cur.accepted?.id ?? null,
        operationId: `calibrate-assets-${randomUUID().slice(0, 8)}`
      }, caller);
      if (sub.state !== 'accepted') project.approve(sub.id, { actor, note: '开拍前细粒度校准更新设定库' });
      updatedAssets = sub.id;
      if (claimSupplied) claimSupplied(project, caller);
    }

    // 4. Sync preferences for updated mediaStylePreset
    const stylePreset = project.policy('planDefaults')?.mediaStylePreset;
    if (stylePreset && typeof stylePreset === 'object') {
      const styleParts = [
        stylePreset.medium && `媒介与画风：${stylePreset.medium}`,
        stylePreset.tone && `色调与光影基调：${stylePreset.tone}`,
        stylePreset.era && `时代背景与美术约束：${stylePreset.era}`,
        stylePreset.pacingArchetype && `镜头与叙事节奏：${stylePreset.pacingArchetype}`,
        stylePreset.costumeLock && `角色造型锁词约定：${stylePreset.costumeLock}`
      ].filter(Boolean);
      if (styleParts.length) {
        const ruleText = styleParts.join('；');
        if (!project.preferences.list().some(p => p.rule === ruleText)) {
          savePreference({
            id: randomUUID(), projectId, scope: 'project', stage: 'all',
            rule: ruleText, condition: '', expectedVersion: 0, enabled: true,
            userConfirmation: input.userConfirmation ?? '开拍前细粒度校准写入画风偏好'
          }, caller);
        }
      }
    }

    // 5. Release prepare or visual_lock delivery plan awaiting calibration, or start delivery directly
    let chainedPlan = null;
    const allOpen = plans.planStatus({ projectId }, null, { readOnly: true }).plans ?? [];
    const openPrepare = allOpen.find(v => v.plan.template === 'prepare' && v.plan.state === 'running');
    const openDelivery = allOpen.find(v => v.plan.template === 'delivery' && v.plan.state === 'running');
    if (openPrepare) {
      const evaluated = plans.planStatus({ projectId, planId: openPrepare.plan.id }, caller);
      chainedPlan = evaluated.chainedPlan ?? null;
    } else if (openDelivery) {
      if (input.runSampleShot === true && !openDelivery.plan.spec?.sampleShot) {
        const firstShotId = openDelivery.plan.spec?.shotIds?.[0] ?? openDelivery.steps?.[0]?.key?.slice(5) ?? null;
        if (firstShotId) {
          project.plans.setPlan(openDelivery.plan.id, {
            spec: { ...openDelivery.plan.spec, sampleSeq: 1, sampleShot: firstShotId, calibratedSample: true }
          }, { actor });
        }
      }
      chainedPlan = plans.planStatus({ projectId, planId: openDelivery.plan.id }, caller).plan;
    } else if (input.startDelivery !== false) {
      const hasOpenDelivery = project.plans.plans().some(p => ['delivery', 'shots'].includes(p.template) && ['running', 'draft', 'paused'].includes(p.state));
      if (!hasOpenDelivery) {
        const ep = Number(input.episode ?? 1);
        const runSample = input.runSampleShot === true || calMode === 'bible_and_sample';
        try {
          const draft = plans.proposePlan({
            projectId, template: 'delivery', episode: ep,
            sampleSeq: runSample ? 1 : null,
            autoAdvance: true
          }, caller);
          const online = getRouting({ projectId }).hostsOnline ?? [];
          const started = controlPlan({
            projectId, planId: draft.plan.id, action: 'start',
            runner: input.runner ?? (project.policy('planDefaults')?.runMode === 'background' && online.includes('cindy') ? 'cindy' : 'chat')
          }, caller);
          if (runSample) {
            project.plans.setPlan(draft.plan.id, { spec: { ...started.plan.spec, calibratedSample: true } }, { actor });
          }
          chainedPlan = plans.planStatus({ projectId, planId: draft.plan.id }, caller).plan;
        } catch {}
      }
    }

    return {
      ...getKickoff({ projectId }),
      calibratedAt: calTimestamp,
      ...(updatedAssets && { updatedAssets }),
      chainedPlan
    };
  }

  return { preflight, getKickoff, applyKickoff, calibrateProject, scanLocalDir, parseScriptFile };
}
