import { createCraftTrials, trialReport } from './craft-trials.js';
import { fromWaitResult, generationWait } from './generation-handoff.js';
import { compareReplacement } from '../../packages/media/reuse-seams.js';
import { guardSource } from './take-rescue.js';
import { createEditStudio } from './edit-project.js';
import { createLocalEngines, optionalTool } from './local-engines.js';
import { createAvatarStudio } from './avatar.js';
import { boardWaiver } from './board-waivers.js';
import { saveReviewHandoff } from './review-handoff.js';
// Application use cases shared by the web workbench (HTTP) and hosts (MCP).
// Both entries pass the same input shapes and get the same results and errors.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { openProject, ProjectError, parseSlot, shotSlot, assetSlot, contentTarget, createGlobalLibrary } from '../../packages/project/index.js';
import { listLibraryPresets, removeLibraryPreset } from './library-catalog.js';
import { libraryPresetPreviewFile } from './library-preview.js';
import { builtinMotionPack } from '../../packages/project/asset-library.js';
import { createAssetPackStore } from '../../packages/project/asset-pack.js';
import { exportProjectPack as buildProjectPack, exportTemplatePack as buildTemplatePack, importProjectPack as unpackProjectPack } from '../../packages/project/project-pack.js';
import { detectMedia } from '../../packages/production/media-format.js';
import { capabilities, cleanChoice, cleanMcpCapabilities, cleanMcpServer, DEFAULT_FALLBACK, openRouting, resolve, videoFamilyScope } from './routing.js';
import { ratioStringOf } from '../../packages/project/policies.js';
import { detectVideoModelFamily } from '../../packages/production/model-prompt.js';
import { classifyShotRisk, MODEL_FAMILY_PROFILES } from '../../packages/production/model-routing-matrix.js';
import { createContent, KIND_LABEL } from './content.js';
import { storyboardReviewFields } from './result-cards.js';
import { createMedia } from './media.js';
import { productionNext, reopenablePlan } from './production-next.js';
import { authorizationBrief, cardHandoff } from './authorization.js';
import { currentVideo } from './production-state.js';
import { readStoryboard } from './plan-storyboard.js';
import { selectBestDegradedCandidate } from './cut-selection.js';
import { collectProjectStatus, enrichProductionNext } from './project-status.js';
import { productionReport, saveObservation } from './production-report.js';
import { floorView } from './production-floor.js';
import { createDelivery } from './delivery.js';
import { createPublishService } from './publish.js';
import { createSongService } from './song.js';
import { createOralEditor } from './oral-edit.js';
import { createScoreService } from './local-score.js';
import { createDirectorAdvisor } from './director-advisor.js';
import { createStageService } from './stage-service.js';
import { locate, inspectToolsRepair, repairTool } from '../../packages/media/tools.js';
import { editAudio } from '../../packages/media/nano-audio.js';
import { buildDeckFromOpenBacklotProject, parsePptxBuffer, renderPptOutput } from '../../packages/media/nano-ppt.js';
import { kokoroVoiceCatalog } from '../../packages/media/kokoro.js';
import { preferenceStage, preferenceContext } from '../../packages/project/preferences.js';
import { agreement } from '../../packages/production/autonomy.js';
import { scoreCandidateMurch } from '../../packages/production/review-kit.js';
import { createPlanRunner } from './plan-runner.js';
import { createPlans } from './plans.js';
import { analyzeContentImpact } from './change-impact.js';
import {
  inspectProjectStorage as scanProjectStorage,
  runProjectStorageGC,
  autoSweepProjectStorage,
  inspectWorkspaceStorage as scanWorkspaceStorage,
  runWorkspaceStorageGC,
  publicStorageSummary
} from './storage-gc.js';
import { createUiBridge } from './ui-bridge.js';
import { createTaskService, describeHost } from './task-service.js';
import { createProjectStore } from './project-store.js';
import { createKickoff } from './kickoff.js';
import { listTemplates, getTemplate, templateMediaFile, saveTemplateFromProject, deleteTemplate, cloneTemplateMediaToProject, summarizeTemplate, buildRemixTemplate } from './templates.js';
import { exportShareBundle, importShareBundle } from '../../packages/project/share-bundle.js';
import { listCreativePresets } from '../../packages/production/creative-presets.js';
import { createAdaptationService } from './adaptation.js';
import { buildProjectLineageGraph } from './lineage-graph.js';
import { summarizeProjectCost } from '../../packages/production/cost-ledger.js';
import { exportLocalizationSheet, applyLocalizationPack } from './localize.js';
import { generateProjectBlockout } from '../../packages/production/stage-blockout.js';
import { supportedPlatforms, formatHostConfig, runHostDoctor } from './host-cli.js';
import { listBuiltInSkills, listMcpResourceTemplates } from './mcp-resources.js';
import { fileURLToPath } from 'node:url';

// The service code (a checkout, or the runtime bundled in a plugin). Works never live inside it.
const CODE_ROOT = fs.realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const inside = (child, parent) => { const rel = path.relative(parent, child); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };
function realTarget(dir) {
  let existing = dir; const rest = [];
  while (!fs.existsSync(existing)) { rest.unshift(path.basename(existing)); const up = path.dirname(existing); if (up === existing) break; existing = up; }
  return path.join(fs.realpathSync(existing), ...rest);
}
function codeFolder(dir) {
  for (let at = dir; ; at = path.dirname(at)) {
    try { if (JSON.parse(fs.readFileSync(path.join(at, 'package.json'), 'utf8')).name === 'openbacklot') return at; } catch {}
    try { if (JSON.parse(fs.readFileSync(path.join(at, 'ghost.json'), 'utf8')).id === 'openbacklot') return at; } catch {}
    if (path.dirname(at) === at) return null;
  }
}
function folderName(title) {
  const name = String(title ?? '').replace(/[<>:"/\\|?*\x00-\x1f]/gu, '-').replace(/[. ]+$/u, '').trim().slice(0, 80);
  return !name || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name) ? '未命名作品' : name;
}
function freeChild(parent, name) {
  for (let i = 1; ; i++) {
    const dir = path.join(parent, i === 1 ? name : `${name} (${i})`);
    if (!fs.existsSync(dir)) return dir;
  }
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const text = bytes => { try { return decoder.decode(bytes); } catch { return null; } };
const need = (condition, message) => { if (!condition) throw new ProjectError('INVALID', message); };
const episodeOf = input => { const episode = Number(input.episode); need(Number.isSafeInteger(episode) && episode >= 1, 'episode 必须是正整数'); return episode; };
const optionalId = (value, name) => { need(value == null || (typeof value === 'string' && value.length <= 100), name + ' 格式无效'); return value ?? null; };
const summary = row => ({ id: row.id, state: row.state, base: row.base, digest: row.digest, source: row.source ?? null, created: row.created });
const hostName = actor => actor?.startsWith('agent:') ? actor.slice(6) : actor;

export function createUseCases(workspace, { presenceMs = 120_000, now = () => Date.now(), staleReserveMs = 10 * 60_000, mediaHooks = {} } = {}) {
  const handles = new Map();
  const moving = new Set(); // projects being moved: no reopening at the old place meanwhile
  const routing = openRouting(workspace.home);
  const liveHosts = () => workspace.hosts().filter(h => !h.revoked);
  const userOnly = caller => { if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', '只有本机用户可以修改 Agent 与媒体工具设置'); };
  const getAutonomy = project => agreement({ log: project.media.agreementLog() });
  function delegatedCaller(caller, input, what) {
    if (caller?.kind !== 'host' || !caller.actor?.startsWith('agent:')) throw new ProjectError('FORBIDDEN', `对话${what}须由已登记的宿主执行`);
    need(typeof input.userConfirmation === 'string' && input.userConfirmation.trim().length > 0 && input.userConfirmation.length <= 4000, `请提供用户明确确认${what}的原话`);
    need(typeof input.operationId === 'string' && /^[\w.:-]{1,200}$/.test(input.operationId), '操作编号须为 1–200 位字母、数字或 ._:-');
    return { ...caller, canApprove: true };
  }

  function fallbackSetting() {
    const saved = routing.defaults().fallback?.value;
    if (!saved) return DEFAULT_FALLBACK;
    return saved.disabled ? null : saved;
  }
  function effective(project) {
    const overrides = project ? project.routing() : {};
    const defaults = routing.defaults();
    const out = {};
    for (const capability of Object.keys(capabilities)) {
      const hit = overrides[capability] ?? defaults[capability];
      if (hit) out[capability] = hit.value;
    }
    out.fallback = fallbackSetting();
    return out;
  }
  function resolveFor(project, capability, extra = {}) {
    return resolve({
      capability, project: project ? project.routing() : {}, workspace: routing.defaults(),
      catalogs: routing.catalogs(), mcpCatalogs: routing.mcpCatalogs(), hosts: liveHosts(), grants: project ? project.grants() : null, localOnly: project?.policy('kickoff')?.localOnly === true, fallback: fallbackSetting(), ...extra
    });
  }

  const presence = new Map();
  const onlineHosts = () => [...presence].filter(([, at]) => now() - at < presenceMs).map(([actor]) => hostName(actor));
  const bootId = randomUUID();
  const hostSessions = new Map();
  const runtimeContext = {
    bootId,
    sessionFor: caller => caller?.actor ? (hostSessions.get(hostName(caller.actor))?.sessionId ?? null) : null
  };

  function checkLocation(dir) {
    need(typeof dir === 'string' && path.isAbsolute(dir), 'path 须为作品目录的绝对路径');
    const real = realTarget(path.resolve(dir));
    const home = realTarget(workspace.home);
    const code = codeFolder(real);
    if (inside(real, CODE_ROOT) || code) {
      throw new ProjectError('INVALID', '作品不能放在 OpenBacklot 的程序目录里，请另选一个文件夹，或不传 path 使用默认作品目录：' + workspace.projectsRoot(),
        { path: real, codeRoot: code ?? CODE_ROOT, projectsRoot: workspace.projectsRoot() });
    }
    if (inside(real, home)) throw new ProjectError('INVALID', '作品不能放在工作区设置目录里：' + workspace.home, { path: real });
    return real;
  }

  function handle(projectId) {
    need(typeof projectId === 'string' && projectId, '缺少 projectId');
    if (moving.has(projectId)) throw new ProjectError('CONFLICT', '作品正在迁移，请稍后再试');
    if (handles.has(projectId)) return handles.get(projectId);
    const entry = workspace.projects().find(p => p.id === projectId);
    if (!entry) throw new ProjectError('NOT_FOUND', '工作区里没有这个作品，请先打开作品目录');
    let project;
    try { project = openProject(entry.path, { now }); }
    catch (error) { throw new ProjectError('PROJECT_MISSING', '作品不在记录的位置，请重新打开作品目录：' + entry.path, { path: entry.path, cause: error.message }); }
    if (project.manifest.projectId !== projectId) {
      project.close();
      throw new ProjectError('PROJECT_MISSING', '记录位置上是另一部作品，请重新打开作品目录', { path: entry.path });
    }
    handles.set(projectId, project);
    return project;
  }

  const craftTrials = createCraftTrials(handle,now);
  const content = createContent({
    // An older adapter cannot return evidence. Never strand its active plans on a new protocol.
    warningReviewEnabled: project => {
      const host = resolveFor(project, 'agent')?.route?.host;
      return liveHosts().some(h => (!host || h.name === host) && h.handshake?.boardWarningReview);
    },
    handle: id => handle(id),
    videoModelFor: project => { const r = resolveFor(project, 'video'); return r.model?.id || r.model?.name || r.route?.modelId || r.route?.capabilityId || r.route?.modelHint || ''; },
    routingFor: project => ({ image: resolveFor(project, 'image'), video: resolveFor(project, 'video') })
  });

  function describe(project) {
    if(project.manifest.mode==='edit')return {...project.manifest,path:project.root,episodeNumbers:[],revision:edits.read(project.manifest.projectId).revision};
    const overview = content.getOverview(project);
    return {
      projectId: project.manifest.projectId, title: project.manifest.title,
      ...(project.manifest.specialty ? { specialty: project.manifest.specialty } : {}),
      path: project.root, formatVersion: project.manifest.formatVersion, episodes: project.episodes(),
      episodeNumbers: overview.episodes.map(e => e.no), overview,
      kickoffCompleted: Boolean(project.policy?.('kickoff')?.completed)
    };
  }
  function register(project) {
    const prior = handles.get(project.manifest.projectId);
    if (prior && prior !== project) prior.close();
    handles.set(project.manifest.projectId, project);
    workspace.rememberProject(project.manifest, project.root, new Date(now()).toISOString());
    return describe(project);
  }
  function revisionView(project, id) {
    const row = project.revision(id);
    const body = text(row.bytes);
    return { projectId: project.manifest.projectId, episode: row.episode, ...summary(row), content: body, encoding: body == null ? 'binary' : 'utf-8', bytes: row.bytes.length };
  }

  const engines = createLocalEngines();
  const avatars = createAvatarStudio({home:workspace.home,handle});
  const edits=createEditStudio(handle,{home:workspace.home,routing,resolveReview:p=>resolveFor(p,'review'),resolveVoice:p=>resolveFor(p,'voice'),notify:()=>runner?.wake?.()});
  const oralEditor = createOralEditor({ handle });
  const store = createProjectStore({
    busyEditing: id => edits.busy(id) || oralEditor.busy(id) || avatars.busy(id),
    workspace, routing, handles, moving, handle, describe, register, checkLocation,
    folderName, freeChild, inside, need, userOnly, now
  });
  const library = createGlobalLibrary(workspace.home, ProjectError);
  // Read-only library view for agents: ids usable as compose bgm / cutPlan sfx. No absolute paths, capped size.
  const LIBRARY_AGENT_LIMIT = 80;
  function libraryForAgent(input) {
    const project = handle(input.projectId);
    need(input.query === undefined || (typeof input.query === 'string' && input.query.length <= 120), 'query 须为 120 字以内的文字');
    // One optional `query`: a category id (sfx, bgm, voice, ...) narrows by category, anything else searches names and tags.
    const query = (input.query ?? '').trim();
    const filter = Object.hasOwn(library.categories, query) ? { category: query, q: '' } : { category: null, q: query };
    const listed = library.list(filter);
    const usable = listed.items.filter(it => it.available !== false);
    // The cap applies to the user's own entries. Built-ins are a fixed, compact set listed after them.
    const own = usable.filter(it => it.source !== 'builtin');
    const builtin = usable.filter(it => it.source === 'builtin');
    const presets = listLibraryPresets({ home: workspace.home, ...filter });
    return {
      projectId: project.manifest.projectId,
      library: {
        categories: listed.categories,
        total: usable.length,
        ...(own.length > LIBRARY_AGENT_LIMIT ? { truncated: true } : {}),
        items: [
          ...own.slice(0, LIBRARY_AGENT_LIMIT).map(it => ({
            id: it.id, name: it.name, category: it.category, kind: it.kind,
            ...(it.tags?.length ? { tags: it.tags } : {}),
            source: it.source, ...(it.mountLabel ? { mount: it.mountLabel } : {})
          })),
          ...builtin.map(it => ({
            id: it.id, name: it.name, category: it.category, source: 'builtin', for: it.description, seconds: it.duration,
            ...(it.stinger ? { sfxKind: it.stinger, volume: it.volume } : {})
          }))
        ],
        presets: presets.map(x => {
          const summary = { id: x.id, name: x.name, category: x.category, scope: x.scope };
          // Keep a full-library listing compact. Only targeted searches need example values.
          const pack = (query || input.includeDetails === true) && x.scope === 'builtin' && builtinMotionPack(x.id);
          return pack ? { ...summary, template: 'pack:' + x.id, duration: pack.defaults.duration,
            params: pack.params, description: pack.description } : summary;
        }),
        use: {
          bgm: 'compose_episode bgm=<item id>',
          sfx: 'cutPlan shots[].sfxCues[].sfx=<item id>; plan_cut 会按分镜 sfx_cues 自动匹配音效名称与标签，先匹配用户自有音效',
          builtin: 'source=builtin 为本机合成的内置条目，随时可用；音效的 volume 是建议音量，写进 sfxCues[].volume；纯剪辑项目把 sfxKind 写入 settings.sfxCues[].kind',
          presets: 'lut/sticker/overlay_fx/fx_preset 用 cutPlan op=library action=apply；blueprint 用 op=blueprint action=apply',
          motion: '用 query 搜花字、指标、清单、弹幕、通知或转场遮罩，查看内置动效参数。纯剪用 op=motion action=frame 传 template、params 和 at 预览，op=library action=apply 传 id、params 和 start 应用',
          write: '收藏、上传、挂载和导入到作品槽位由用户在工作台完成'
        }
      }
    };
  }
  const assetPacks = createAssetPackStore({ homeDir: workspace.home, library, ProjectError });

  function deriveTitleFromPrompt(prompt) {
    let clean = String(prompt || '').trim().split(/[\n。！？!?；;]/)[0] || '';
    clean = clean.replace(/^(?:请|帮我|用开放片场|用\s*openbacklot|新建短剧|新建|做一部|做一支|拍一部|创作一部|我想做|制作)\s*/iu, '');
    clean = clean.replace(/[《》「」"'`]/g, '').trim();
    return clean ? clean.slice(0, 24) : '未命名短剧';
  }

  function quickCreateProject(input, caller) {
    const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : '';
    need(prompt.length > 0 && prompt.length <= 8000, '一句话创意 prompt 须为 1–8000 字');
    const title = (typeof input.title === 'string' && input.title.trim()) ? input.title.trim() : deriveTitleFromPrompt(prompt);
    const specialty = input.specialty === 'comic' ? 'comic' : undefined;
    const created = store.createProject({ title, ...(specialty ? { specialty } : {}), ...(input.path ? { path: input.path } : {}) });
    const defaults = workspace.defaultKickoff?.() ?? { preset: 'one_click_auto', grantWorkspaceModels: false, clearManualReview: true };
    // A tier (this call's, or the one saved for new works) takes the place of the older presets.
    const tier = ['beginner', 'advanced', 'pro'].includes(input.tier) ? input.tier : (!input.preset && defaults.tier) || null;
    const localOnly = input.localOnly != null ? Boolean(input.localOnly) : Boolean(tier && defaults.localOnly);
    const preset = tier ? null : (input.preset || (input.mode === 'trial' ? 'quick_shoot' : (defaults.preset || 'one_click_auto')));
    const shouldGrant = localOnly ? false : input.grantEffectiveDefaults != null
      ? Boolean(input.grantEffectiveDefaults)
      : Boolean(defaults.grantWorkspaceModels);
    const effectiveCaller = caller?.canApprove
      ? caller
      : { actor: caller?.actor ?? 'user:quick-create', kind: 'user', canApprove: true };
    kickoff.applyKickoff({
      projectId: created.projectId,
      ...(tier ? { tier, localOnly } : { preset }),
      clearManualReview: defaults.clearManualReview !== false,
      grantEffectiveDefaults: shouldGrant,
      draft: true,
      intake: { originals: [{ name: '创意简述.txt', text: prompt }] },
      userConfirmation: '一句话极速起盘'
    }, effectiveCaller);
    const postRouting = getRouting({ projectId: created.projectId });
    const tools = locate();
    const ffmpegReady = Boolean(tools.ffmpeg && tools.ffprobe);
    const eff = postRouting.effective ?? {};
    const missing = [];
    for (const cap of ['image', 'video']) {
      if (!eff[cap]?.ok) missing.push(`${eff[cap]?.code === 'PRIVACY_BLOCKED' ? 'grant' : 'route'}:${cap}`);
    }
    if (!ffmpegReady) missing.push('tool:ffmpeg');
    const readiness = {
      textReady: true,
      ffmpegReady,
      mediaReady: missing.length === 0,
      needUserSetup: missing.length > 0,
      missing
    };
    const isOneClick = Boolean(handle(created.projectId).policy('planDefaults')?.oneClickAuto);
    // The user already chose "apply my workspace models and grants to new projects": mark kickoff ready and skip redundant cards.
    if (!readiness.needUserSetup && shouldGrant) {
      const ts = new Date(now()).toISOString();
      try {
        handle(created.projectId).setPolicy('kickoff', {
          cardShownAt: ts,
          ...(isOneClick ? { completed: true, completedAt: ts } : {})
        }, effectiveCaller.actor);
      } catch {}
    }
    return {
      ...created,
      ...(tier ? { tier, localOnly } : { preset }),
      originalTarget: '01-原稿/创意简述.txt',
      quickCreated: true,
      readiness,
      ...(input.mode === 'trial' && { trial: true }),
      next: input.mode === 'trial'
        ? '创意简述已保存。按 workflow/references/trial.md 用 save_content(kind="trial") 一次起草单镜试拍。授权、素材和预算沿用现有设置。'
        : isOneClick && !readiness.needUserSetup
        ? '项目已按全自动导演（one_click_auto）就绪，工作区默认模型、外发授权与 FFmpeg 均已齐备。请按全自动静默直出流程推进：大纲、设定库、剧本、分镜规则通过即自动采纳（禁止调用 submit_for_review 送审中间文字稿）；角色/场景定妆照直接 AI 生成并盲审通过自动采纳（无需问 ownAssets 或停下确认定妆）；直接起草并自动启动第 1 集托管出片，逐镜盲审并完成整片匿名观众盲看后，仅交付最终成片摘要、成片路径与控制台链接。'
        : isOneClick
        ? '项目已按全自动导演（one_click_auto）创建并落盘创意简述。文案阶段可静默自动推进并自动采纳大纲、设定、剧本与第 1 集分镜（禁止送审中间文字稿）；仅在首次出图/出片前调用一次 complete_task(confirm_plan) 补齐外发授权、模型或 FFmpeg，确认后全程 0 中途停顿直至整片盲看并交付成片。'
        : readiness.needUserSetup
        ? '项目已创建并落盘创意简述。文案阶段已就绪（无需等待出片模型或 FFmpeg），请按四步精简流程先静默推进大纲与剧本直至完成第 1 集分镜，送审一次请用户拍板；出片前再通过 complete_task(confirm_plan) 一次完成定妆、授权、模型或 FFmpeg 补齐。'
        : '项目已创建、创意简述已落盘且媒体工具与默认授权就绪，请按四步精简流程直接推进大纲、剧本至第 1 集分镜并合并送审，减少中间打断。'
    };
  }
  const syncOneClickBoards = (project, info = {}) => {
    try { content.syncStoryboardTags?.(project, { actor: info.actor || 'agent:one-click-auto' }); } catch {}
  };
  const recordWorkspaceTrustFromDecision = (project, info = {}) => {
    try {
      const m = info.media;
      const verdict = info.verdict;
      if (!m || !['accepted', 'rejected'].includes(verdict) || typeof workspace.recordTrustPair !== 'function') return;
      const slot = parseSlot(m.slot);
      if (!slot) return;
      const isShotVideo = slot.scope === 'shot' && slot.use === 'video';
      const isEpisodeFilm = slot.scope === 'episode' && ['final', 'preview'].includes(slot.use);
      if (!isShotVideo && !isEpisodeFilm) return;
      const reviews = project.media.reviewsFor([m.id]).filter(r => r.outcome === 'pass' || r.outcome === 'fail');
      const lastReview = reviews.at(-1);
      if (!lastReview) return;
      const self = lastReview.outcome === 'pass' ? 'ok' : 'no';
      const userVerdict = verdict === 'accepted' ? 'ok' : 'no';
      // 整集采纳按单集去重记 1 组，避免一集多镜虚刷一致率；显式单镜或退回按 mediaId 记录。
      const source = isShotVideo ? 'shot_decision' : (verdict === 'accepted' ? 'episode_accept' : 'episode_reject');
      const key = source === 'episode_accept'
        ? `${project.manifest.projectId}:ep:${slot.episode}:accept`
        : `${project.manifest.projectId}:${m.id}`;
      workspace.recordTrustPair({
        key,
        projectId: project.manifest.projectId,
        mediaId: m.id,
        episode: slot.episode ?? null,
        source,
        self,
        verdict: userVerdict,
        reviewAt: lastReview.created,
        at: m.decision?.created ?? new Date(now()).toISOString()
      });
    } catch {}
  };
  const recordWorkspaceModelOutcomeFromMedia = (project, m, passed) => {
    try {
      if (!m || typeof passed !== 'boolean' || typeof workspace.recordModelOutcome !== 'function') return;
      if (String(m.source ?? '').startsWith('local')) return;
      const slot = parseSlot(m.slot);
      if (!slot || slot.scope !== 'shot' || slot.use !== 'video') return;
      const order = m.generation ? project.media.generation(m.generation) : null;
      if (!order?.jobId) return;
      const model = order.reportedModel || m.inputs?.reportedModel || null;
      if (!model) return;
      const family = detectVideoModelFamily({ route: { modelId: model } });
      if (!family || !MODEL_FAMILY_PROFILES[family]) return;
      let shot = null;
      try {
        const board = readStoryboard(project, slot.episode, m.inputs?.planId ?? null, { content });
        shot = board?.shots?.find(s => s.id === slot.shotId) ?? null;
      } catch {}
      const r = order.route ?? {};
      const orderKey = JSON.stringify([r.provider ?? r.server ?? r.host ?? r.method ?? null, order.jobId]);
      workspace.recordModelOutcome({
        key: `${project.manifest.projectId}:${orderKey}`,
        projectId: project.manifest.projectId,
        family,
        shotRisk: classifyShotRisk(shot ?? {}),
        passed,
        at: new Date(now()).toISOString()
      });
    } catch {}
  };
  const mergedMediaHooks = {
    ...mediaHooks,
    onAssetMediaAccepted: (project, info) => {
      syncOneClickBoards(project, info);
      mediaHooks.onAssetMediaAccepted?.(project, info);
    },
    onUserMediaDecision: (project, info) => {
      recordWorkspaceTrustFromDecision(project, info);
      if (info?.verdict === 'accepted' || info?.verdict === 'rejected') {
        recordWorkspaceModelOutcomeFromMedia(project, info.media, info.verdict === 'accepted');
        plans.tick(project, info.actor ? { actor: info.actor } : null);
        runner?.wake?.();
      }
      mediaHooks.onUserMediaDecision?.(project, info);
    }
  };
  const media = createMedia({
    handle: id => handle(id), resolveFor, content, homeDir: workspace.home, now, staleReserveMs,
    comicStatus: (input, caller) => plans.planStatus(input, caller, { readOnly: true }),
    matchingPreferences: store.matchingPreferences, guardReserve: (...args) => plans.guardReserve(...args),
    hooks: mergedMediaHooks, runtimeContext, perception:routing.perception,
    workspaceModelOutcomes: projectId => workspace.modelOutcomeStats?.({ excludeProjectId: projectId }) ?? [],
    videoScopeFor: (project, resolved) => videoFamilyScope({
      resolved, catalogs: routing.catalogs(), mcpCatalogs: routing.mcpCatalogs(), grants: project.grants(),
      localOnly: project.policy('kickoff')?.localOnly === true,
      ratio: ratioStringOf(project.policy('planDefaults')?.aspectRatio), familyOf: detectVideoModelFamily
    })
  });
  let runner;
  const delivery = createDelivery({
    handle: id => handle(id),
    content,
    routing,
    resolveReviewRoute: project => resolveFor(project, 'review'),
    resolveVoiceRoute: project => resolveFor(project, 'voice'),
    notifyRunner: () => runner?.wake?.(),
    resolveLibraryItem: id => library.resolveItem(id),
    listLibraryItems: opts => library.list(opts)?.items ?? [],
    workspaceTrustLog: () => workspace.trustLog?.() ?? [],
    now,
    hooks: mergedMediaHooks
  });
  const songs = createSongService({ handle: id => handle(id), resolveAudio: (project, spec) => delivery.resolveAudioSource?.(project, spec) ?? null, now });
  const scores = createScoreService({ handle: id => handle(id), readCutPlan: delivery.readCutPlan, now });
  const publisher = createPublishService({ handle: id => handle(id), delivery, edits, media, content, savePreference: store.savePreference, onMetrics: p => routing.editLearning.sync(p), now });
  const advisor = createDirectorAdvisor({ now });
  const stageService = createStageService({
    handle: id => handle(id),
    content,
    attachMedia: (inp, who) => media.attachMedia(inp, who),
    saveBlocking: (inp, who) => content.submitContent({ ...inp, kind: 'blocking' }, who),
    setShotPrompts: (inp, who) => content.setShotPrompts(inp, who)
  });
  const tasks = createTaskService({
    workspace, handle, routing, runner: () => runner, plans: { tick: (...a) => plans.tick(...a) }, content,
    resolveFor, effective, matchingPreferences: store.matchingPreferences, onlineHosts, hostName, revisionView,
    need, episodeOf, optionalId, text, now,
    onHostReport: (caller, input) => {
      const h = hostName(caller.actor);
      if (h === 'cindy' && input.initializeDefaults === true) {
        // Only use a freshly reported Cindy catalog. Missing catalogs leave MCP fallback intact.
        const catalog = routing.catalogs().cindy;
        for (const capability of ['image', 'video']) {
          if (!input.catalog?.[capability]?.length) continue;
          const model = catalog[capability].models[0];
          routing.seedDefault(capability, { method: 'host-model', host: h, providerId: model.providerId, modelId: model.id });
        }
        const tools = locate();
        const engine = kokoroVoiceCatalog().available ? 'kokoro' : tools.say ? 'macos-say' : tools.windowsSapi ? 'windows-sapi' : null;
        if (engine) routing.seedDefault('voice', { method: 'local-engine', engine });
        routing.seedDefault('review', { method: 'agent-auto' });
        // Catalog refreshes are part of the current worker session.
        if (input.catalog && hostSessions.has(h)) return hostSessions.get(h);
      }
      const sessionId = (typeof input.sessionId === 'string' && input.sessionId.trim()) ? input.sessionId.trim().slice(0, 120) : randomUUID();
      hostSessions.set(h, { sessionId, startedAt: new Date(now()).toISOString() });
      return { sessionId };
    }
  });
  const plans = createPlans({
    resolveFor, cutManifest: delivery.cutManifest, prepareGeneration: media.prepareGeneration,
    handle: id => handle(id), content, explainTask: task => tasks.explain(task), onlineHosts,
    assigneeFor: project => { const a = resolveFor(project, 'agent'); return a.ok && a.route ? a.route.host : null; },
    onPlanChained: (project, fromPlan, nextPlan) => runner.inheritRunner(project.manifest.projectId, fromPlan.id, nextPlan),
    now, staleReserveMs, runtimeContext
  });
  runner = createPlanRunner({ workspace, plans, handle, routeFor: project => resolveFor(project, 'agent'), agentModelsFor: () => routing.agentModels(), now });
  const ui = createUiBridge({ handle, need, hostName, now });

  function recordCheckpoint(project, patch = {}, caller = null) {
    if (!project?.checkpoints) return null;
    try {
      const sessionId = runtimeContext.sessionFor(caller);
      const saved = project.checkpoints.save({
        ...patch,
        ...(sessionId && { sessionId }),
        bootId,
        updatedBy: caller?.actor ?? patch.updatedBy ?? null
      });
      const openPlan = project.plans.plans().find(p => ['running', 'paused', 'draft'].includes(p.state)) ?? null;
      workspace.touchProject(project.manifest.projectId, {
        lastActiveAt: saved.updated,
        ...(saved.summary ? { checkpointSummary: saved.summary, checkpointSource: saved.lastTool } : {}),
        activePlan: openPlan ? { id: openPlan.id, title: openPlan.title, state: openPlan.state } : null
      });
      return saved;
    } catch { return null; }
  }

  function syncMcpCapabilities(input = {}, caller = null) {
    const server = cleanMcpServer(input.mcpServer ?? input.server ?? input.mcpCapabilities?.server ?? 'mivo-tool');
    const cleaned = cleanMcpCapabilities(input.mcpCapabilities ?? input.capabilities);
    routing.setMcpCatalog(server, cleaned, caller?.actor ?? null);
    return server;
  }

  function getRouting(input = {}, caller = null) {
    if (input.mcpCapabilities != null) syncMcpCapabilities(input, caller);
    const project = input.projectId ? handle(input.projectId) : null;
    const view = {};
    for (const [capability, meta] of Object.entries(capabilities)) {
      const r = resolveFor(project, capability);
      view[capability] = {
        label: meta.label, en: meta.en, ok: r.ok, chain: r.chain ?? null, source: r.source ?? null, needsGrant: r.needsGrant ?? false,
        modelName: r.model?.name ?? null, route: r.route ?? null, ...(r.provider && { provider: r.provider }), ...(r.localOnly && { localOnly: true }), ...(r.ok ? {} : { code: r.code, reason: r.reason, nextStep: r.nextStep })
      };
    }
    return {
      projectId: project?.manifest.projectId ?? null,
      shotOptions: project?.shotOptions() ?? null,
      automationOptions: project?.automationOptions() ?? null,
      policies: project?.policies() ?? null,
      autonomy: project ? getAutonomy(project) : null,
      workspace: routing.defaults(),
      project: project ? project.routing() : null,
      grants: project ? project.grants() : null,
      effective: view,
      fallback: { value: fallbackSetting(), isDefault: !routing.defaults().fallback, steps: ['image', 'video', 'voice'] },
      catalogs: routing.catalogs(),
      mcpCatalogs: routing.mcpCatalogs(),
      agentModels: routing.agentModels(),
      localEngines: {
        voice: [
          ...(kokoroVoiceCatalog().available ? [{ method: 'local-engine', engine: 'kokoro', label: '本机 Kokoro 神经语音（免费不外发）' }] : []),
          ...(locate().say ? [{ method: 'local-engine', engine: 'macos-say', label: '本机 macOS 系统语音（免费不外发）' }] : []),
          ...(locate().edgeTts ? [{ method: 'local-engine', engine: 'edge-tts', label: '本机 edge-tts 语音引擎（免费）' }] : []),
          ...(locate().windowsSapi ? [{ method: 'local-engine', engine: 'windows-sapi', label: '本机 Windows 系统语音（免费不外发）' }] : [])
        ]
      },
      defaultKickoff: workspace.defaultKickoff?.() ?? null,
      workspaceModelOutcomes: workspace.modelOutcomeStats?.() ?? [],
      tools: inspectToolsRepair({ workspace, refresh: false }),
      hosts: liveHosts().map(describeHost),
      hostsOnline: onlineHosts(),
      cindyRunner: runner ? runner.isAvailable(project) : { online: false, allowed: false, available: false, host: null }
    };
  }
  function setRouting(input, caller) {
    userOnly(caller);
    need(['workspace', 'project'].includes(input.scope), 'scope 须为 workspace 或 project');
    need(input.capability !== 'fallback' || input.scope === 'workspace', '回退设置只在工作区一级');
    const value = cleanChoice(input.capability, input.value);
    if (value?.host) need(liveHosts().some(h => h.name === value.host), '宿主未登记或已撤销：' + value.host);
    for (const b of value?.backups ?? []) {
      if (b.host) need(liveHosts().some(h => h.name === b.host), '宿主未登记或已撤销：' + b.host);
    }
    if (input.scope === 'workspace') routing.setDefault(input.capability, value, caller.actor);
    else handle(input.projectId).setRouting(input.capability, value, caller.actor);
    return getRouting({ projectId: input.scope === 'project' ? input.projectId : input.projectId ?? null });
  }
  function validateGrant(project, input) {
    need(input && typeof input === 'object', '无效的授权项');
    need(input.allowed == null || typeof input.allowed === 'boolean', 'allowed 须为布尔值');
    if (input.allowed !== false && project.policy('kickoff')?.localOnly)
      throw new ProjectError('PRIVACY_BLOCKED', '本作品只用本机素材，不能开启外发。', { localOnly: true, nextStep: '可以直接导入已有素材。如需使用云端工具，请先明确确认关闭本作品的仅本机模式。' });
    need((Object.hasOwn(capabilities, input.capability) && input.capability !== 'agent') || input.capability === 'publish', 'capability 须为出图/出片/配音/实片审查/发布（publish）之一');
    need(typeof input.provider === 'string' && /^[\w.-]{1,64}:[^\s]{1,128}$/.test(input.provider), 'provider 格式为 宿主:providerId 或 mcp:服务名');
    return { capability: input.capability, provider: input.provider, allowed: input.allowed !== false };
  }
  function setGrant(input, caller) {
    userOnly(caller);
    const project = handle(input.projectId);
    project.setGrants([validateGrant(project, input)], caller.actor);
    return getRouting({ projectId: input.projectId });
  }
  const kickoff = createKickoff({
    handle, describe, getRouting, setRouting, setGrant,
    savePreference: store.savePreference, content, plans, controlPlan: runner.control,
    claimSupplied: (project, caller) => media.claimSupplied(project, caller), workspace, now
  });
  const adaptation = createAdaptationService({
    homeDir: workspace.home,
    createProjectFromAdaptation(spec, caller) {
      const created = store.createProject({ title: spec.title, path: spec.path, specialty: spec.specialty });
      const projectId = created.projectId;
      const project = handle(projectId);
      const actor = caller?.actor ?? 'user:adaptation';
      const applyCaller = caller?.kind === 'user' ? caller : { kind: 'user', actor, canApprove: true };
      kickoff.applyKickoff({
        projectId,
        preset: spec.preset ?? 'managed_fast',
        preferences: spec.preferences ?? [],
        intake: {
          originals: [{ name: spec.originalName, text: spec.originalText }],
          outline: spec.outline,
          assets: spec.assets
        },
        userConfirmation: `参考片拉片改编编译：${spec.title}`
      }, applyCaller);
      const outRev = content.getContent({ projectId, kind: 'outline' }).revisions.at(-1);
      if (outRev && outRev.state === 'candidate') project.approve(outRev.id, { actor, note: '改编编译自动采纳大纲' });
      const assetRev = content.getContent({ projectId, kind: 'assets' }).revisions.at(-1);
      if (assetRev && assetRev.state === 'candidate') project.approve(assetRev.id, { actor, note: '改编编译自动采纳设定库' });
      const epSub = content.submitContent({
        projectId, kind: 'episode', episode: 1, value: spec.episode,
        expectedBase: null, operationId: `adapt-ep1-${randomUUID().slice(0, 8)}`
      }, applyCaller);
      if (!epSub.autoApproved) project.approve(epSub.id, { actor, note: '改编编译自动采纳第 1 集剧本' });
      const boardSub = content.submitContent({
        projectId, kind: 'storyboard', episode: 1, value: spec.storyboard,
        expectedBase: null, operationId: `adapt-sb1-${randomUUID().slice(0, 8)}`
      }, applyCaller);
      if (!boardSub.autoApproved) project.approve(boardSub.id, { actor, note: '改编编译自动采纳第 1 集分镜骨架' });
      const metaDir = path.join(project.root, '.openbacklot');
      fs.mkdirSync(metaDir, { recursive: true });
      fs.writeFileSync(path.join(metaDir, 'adaptation-meta.json'), JSON.stringify(spec.adaptationMeta, null, 2) + '\n');
      return { ...created, adaptationMeta: spec.adaptationMeta };
    }
  });
  function approveAndClaim(args, caller, waiver = null) {
    const out = content.approveRevision(args, caller, waiver);
    const project = handle(args.projectId);
    if (['assets', 'storyboard'].includes(out.kind)) media.claimSupplied(project, caller);
    if (out.kind === 'assets') syncOneClickBoards(project, { actor: caller?.actor });
    return out;
  }

  function buildResumeBrief(project, out, openViews, caller) {
    const pid = project.manifest.projectId;
    const cp = project.checkpoints?.get('project') ?? null;
    const elapsedSeconds = cp?.updated ? Math.max(0, Math.round((now() - Date.parse(cp.updated)) / 1000)) : null;
    const knownSet = new Set(Array.isArray(out._knownRevisions) ? out._knownRevisions : []);
    const acceptedRefs = content.acceptedRefs(project);
    const reconcileQueue = [];
    const curSession = runtimeContext.sessionFor(caller);

    const checkGens = (gens, ctx, versions = []) => {
      for (const g of gens) {
        // The slot already received a result after this order was placed: the order is most likely a duplicate.
        const slotHasResult = g.state === 'submitted' && versions.some(v => v.created && v.created > g.created);
        if (g.state === 'unknown') {
          reconcileQueue.push({ kind: 'generation', status: 'unknown', generationId: g.id, jobId: g.jobId ?? null, ...generationWait(project, g), ...ctx });
        } else if (g.state === 'submitted') {
          reconcileQueue.push({ kind: 'generation', status: 'submitted', generationId: g.id, jobId: g.jobId ?? null, route: g.route ?? null, ...(!slotHasResult && generationWait(project, g)), ...ctx, ...(slotHasResult && { slotHasResult: true }) });
        } else if (g.state === 'reserved' && !g.jobId) {
          const interrupted = (g.inputs?.bootId && g.inputs.bootId !== bootId)
            || (curSession && g.inputs?.sessionId && g.inputs.sessionId !== curSession);
          const ageMs = now() - Date.parse(g.updated || g.created);
          if (interrupted || ageMs >= staleReserveMs) {
            reconcileQueue.push({ kind: 'generation', status: interrupted ? 'interrupted_reserved' : 'stale_reserved', generationId: g.id, ...ctx });
          }
        }
      }
    };

    try {
      for (const a of media.getAssetMedia({ projectId: pid }).assets ?? []) {
        for (const [use, slot] of Object.entries(a.uses ?? {})) {
          checkGens(slot.generations ?? [], { asset: a.name, use }, slot.versions ?? []);
        }
      }
    } catch {}

    const episodes = [...new Set([
      ...(out.steps ?? []).filter(s => s.episode != null).map(s => s.episode),
      ...openViews.map(v => v.plan?.spec?.episode).filter(Boolean),
      ...(cp?.episode ? [cp.episode] : [])
    ])].sort((a, b) => a - b);

    for (const ep of episodes) {
      try {
        const listing = media.getEpisodeMedia({ projectId: pid, episode: ep }, false);
        for (const s of listing.shots ?? []) {
          for (const [use, slot] of Object.entries(s.uses ?? {})) {
            checkGens(slot.generations ?? [], { episode: ep, shot: s.id, seq: s.seq, use }, slot.versions ?? []);
          }
        }
      } catch {}
      try {
        const cut = delivery.getDelivery({ projectId: pid, episode: ep });
        for (const r of cut.renders ?? []) {
          if (r.state === 'running' || (['interrupted', 'failed'].includes(r.state) && r.upToDate !== false && r === cut.renders[0])) {
            reconcileQueue.push({ kind: 'render', status: r.state, renderId: r.id, episode: ep, mode: r.mode, step: r.step ?? null });
          }
        }
      } catch {}
    }

    for (const t of project.tasks({ open: true })) {
      if (t.status === 'claimed') {
        reconcileQueue.push({ kind: 'task', status: 'claimed', taskId: t.id, contentKind: t.kind, holder: t.lease?.holder ?? null });
      }
    }

    const pendingDecisions = [];
    for (const b of out.blockers ?? []) {
      if (b.reason === 'waiting_author' && (b.versionId || b.mediaId)) {
        pendingDecisions.push({
          type: b.versionId ? 'content' : 'media',
          versionId: b.versionId ?? b.mediaId,
          title: b.title, summary: b.summary, episode: b.episode ?? null, shot: b.shot ?? null, seq: b.seq ?? null
        });
      }
    }
    for (const v of openViews) {
      if (['draft', 'paused'].includes(v.plan?.state)) {
        pendingDecisions.push({ type: 'plan', planId: v.plan.id, state: v.plan.state, title: v.plan.title });
      }
    }

    let shotContext = null;
    const focusEp = out.next?.episode ?? cp?.episode ?? episodes[0] ?? null;
    const focusShotRef = out.next?.shot ?? cp?.shotId ?? cp?.seq ?? null;
    if (focusEp && focusShotRef) {
      try {
        const board = content.getContent({ projectId: pid, kind: 'storyboard', episode: focusEp, mode: 'slice', shot: focusShotRef });
        const shotDef = board.accepted?.value?.shots?.[0] ?? null;
        if (shotDef) {
          const allAssets = content.acceptedAssets(project);
          const wanted = new Set([...(shotDef.characters ?? []), ...(shotDef.scene ? [shotDef.scene] : []), ...(shotDef.prop_refs ?? [])]);
          const assetsSlice = allAssets.filter(a => a.type === 'style' || wanted.has(a.name))
            .map(a => ({ name: a.name, type: a.type, appearance: a.appearance ?? a.description ?? '', costume_lock: a.costume_lock ?? null }));
          const shotMedia = media.getShotMedia({ projectId: pid, episode: focusEp, shot: shotDef.id }, caller, false);
          shotContext = {
            episode: focusEp,
            shot: shotDef,
            assets: knownSet.has(acceptedRefs.assets?.revisionId) ? { unchanged: true, revisionId: acceptedRefs.assets.revisionId } : assetsSlice,
            missingReferences: shotMedia.missingReferences ?? [],
            budget: shotMedia.uses?.video?.budget,
            candidates: Object.entries(shotMedia.uses ?? {}).flatMap(([use,slot]) =>
              slot.versions.filter(v=>v.state==='candidate' && v.current!==false)
                .map(v=>({use,mediaId:v.id,review:v.reviews?.at(-1)?.outcome,submitted:v.submitted}))),
            previz: { still: Boolean(shotMedia.previz?.still), video: Boolean(shotMedia.previz?.video) },
            latestNotes: (shotMedia.notes ?? []).slice(-3)
          };
        }
      } catch {}
    }

    return {
      checkpoint: cp ? { ...cp, elapsedSeconds } : null,
      acceptedRefs,
      reconcileQueue,
      pendingDecisions,
      ...(shotContext ? { shotContext } : {})
    };
  }

  // After the asset library is accepted: ask once about the user's own pictures before anything is generated.
  function ownAssetsHandoff(project, revision) {
    const pending = revision.state === 'accepted' ? media.ownAssetsAsk(project)
      // 候选稿也按同一个判断：设定已经有图（生成的或自己传的）就不再问“图片用谁的”。
      : (revision.state === 'candidate' && (project.policy('assetPrepPolicy')?.ownAssets ?? 'ask') === 'ask' && !project.suppliedMedia().length && !media.hasAssetImages(project) ? {} : null);
    if (!pending) return null;
    return { runner: false, text: '设定库已采纳，角色和场景还没有图片：请先通过 complete_task(action="ask_own_assets") 在对话中询问“图片用谁的”，我选完再继续下一步；等我选择期间不要生成任何图片。' };
  }

  // Collect accepted references here so each host can use its own file permission flow.
  function prepareReferenceHandoff(project, caller) {
    try {
      const files = [];
      for (const a of media.getAssetMedia({ projectId: project.manifest.projectId }).assets ?? []) {
        for (const use of ['portrait', 'sheet', 'voice_sample']) {
          const slot = a.uses?.[use];
          const v = slot?.versions?.find(x => x.id === slot.accepted);
          if (v?.file) files.push(path.join(project.root, v.file));
        }
      }
      const accepted = [...new Set(files)].filter(f => fs.existsSync(f)).slice(0, 32);
      if (!accepted.length) return;
      const message = caller?.actor === 'agent:cindy'
        ? `开拍前先用 ghost_call(grant_only=true, attachments=handoffPreflight.files) 把 ${accepted.length} 个已采纳的参考文件一次性交给实际出片的插件，请用户确认一次（本机工具或 MCP 直连、不经插件交接文件时跳过）。`
        : `出片前核对 ${accepted.length} 个已采纳的参考文件。只在授权范围内通过当前平台交接所需文件，缺少文件权限时先征得用户同意，交接成功后再下单。`;
      return { files: accepted, message };
    } catch { return undefined; }
  }

  // 开拍前定妆: the character and scene pictures an episode still lacks, as one step before its plan.
  function castStep(project, episode, missingAssets, blockers) {
    const missing = missingAssets.filter(m => m.episode === episode || m.episode == null);
    if (!missing.length) return null;
    const pid = project.manifest.projectId;
    const chars = missing.filter(m => m.use === 'portrait');
    const scenes = missing.filter(m => m.use !== 'portrait');
    const names = [chars.length && '角色定妆照：' + chars.map(m => m.name).join('、'), scenes.length && '场景机位图：' + scenes.map(m => m.name).join('、')].filter(Boolean).join('；');
    const state = name => blockers.find(b => b.scope === 'asset' && b.asset === name && b.use === 'portrait')?.reason ?? null;
    const fresh = chars.filter(m => !state(m.name));
    const inWork = chars.filter(m => ['needs_review', 'review_pass', 'review_fail', 'in_progress', 'reconcile', 'stale_reserved'].includes(state(m.name)));
    const base = { key: 'cast-' + episode, kind: 'assets_media', episode, label: '开拍前定妆', action: 'cast', href: '#/p/' + pid + '/assets',
      missingAssets: missing.map(m => ({ name: m.name, use: m.use, shots: m.shots })) };
    const merge = '同批选定的候选可用 complete_task(action="submit_for_review", items=[…]) 合并成一张卡，用户逐项决定。';
    let guidance;
    if (project.policy('assetPrepPolicy')?.ownAssets === 'own' && (fresh.length || scenes.length)) {
      const message = `第 ${episode} 集开拍前还缺这些图片（${names}）。你选择了全部自己提供，请上传后告诉我。`;
      guidance = { owner: 'user', message, button: { label: '打开导入向导', send: `请调用 open_workbench(projectId="${pid}", tab="import") 打开导入向导，我来上传第 ${episode} 集还缺的图片：${names}。` } };
    } else if (fresh.length) {
      guidance = { owner: 'agent', tool: 'prepare_generation', args: { projectId: pid, asset: fresh[0].name, use: 'portrait' },
        message: `第 ${episode} 集待补${names}。可用已有素材，生成前核对外发授权和预算。${merge}` };
    } else if (inWork.length) {
      guidance = { owner: 'agent', tool: 'get_media', args: { projectId: pid, scope: 'asset' },
        message: `第 ${episode} 集的定妆图正在准备（${names}）：查回在途订单、审完候选，${merge}` };
    } else if (chars.length) {
      const message = `第 ${episode} 集的定妆照已送审（${chars.map(m => m.name).join('、')}），等你确认后再开拍。`;
      guidance = { owner: 'user', message };
    } else {
      guidance = { owner: 'agent', tool: 'get_media', args: { projectId: pid, scope: 'shot', episode, shot: scenes[0].shots?.[0] ?? 1 },
        message: `第 ${episode} 集开拍前还缺${names}。可查看该镜已有素材。${merge}` };
    }
    return { ...base, message: '第 ' + episode + ' 集 · ' + guidance.message, guidance };
  }

  const endedPlansOf = project => project.plans.plans().filter(p => ['cancelled', 'completed'].includes(p.state));

  // How a result card for a shot's media continues once the user has decided.
  function shotCardHandoff(project, episode) {
    try {
      const pid = project.manifest.projectId;
      const openViews = project.plans.plans().filter(p => ['running', 'paused', 'draft'].includes(p.state)).map(p => {
        try { return runner.describe(plans.planStatus({ projectId: pid, planId: p.id }, null, { readOnly: true }), pid); }
        catch { return { plan: p }; }
      });
      const shots = media.getEpisodeMedia({ projectId: pid, episode }, false).shots ?? [];
      const missing = shots.filter(s => !currentVideo(s));
      const ordered = missing.find(s => s.uses?.video?.generations?.some(g => ['unknown', 'submitted', 'reserved'].includes(g.state))) ?? null;
      return cardHandoff({ episode, openViews, endedPlans: endedPlansOf(project), missing, ordered });
    } catch { return null; }
  }

  function projectPlan(input, caller) {
    if(handle(input.projectId).manifest.mode==='edit')return edits.read(input.projectId,input.includeSteps===false,caller);
    const out = content.getPlan(input);
    const project = handle(input.projectId);
    const open = project.plans.plans().filter(p => ['running', 'paused', 'draft'].includes(p.state));
    const openViews = open.map(p => {
      try {
        return runner.describe(plans.planStatus({ projectId: input.projectId, planId: p.id }, caller, { readOnly: true }), input.projectId);
      } catch {
        return { plan: p, steps: [], blockers: [], status: { kind: p.state, message: p.title } };
      }
    });
    out.productionPlans = openViews.map(({ plan, status }) => ({ id: plan.id, title: plan.title, state: plan.state, status: status?.message ?? null }));
    const endedPlans = endedPlansOf(project);
    // Plans that ended recently stay visible: a new session must be able to see the plan it is picking up from.
    if (endedPlans.length) out.recentPlans = endedPlans.slice(0, 3).map(p => {
      const ended = project.plans.events(p.id, 10).find(e => e.type === p.state);
      return { id: p.id, title: p.title, template: p.template, episode: p.spec?.episode ?? null, state: p.state,
        endedAt: ended?.created ?? p.updated, endedBy: ended?.actor ?? null, ...(p.reason && { reason: p.reason }),
        reopenable: p.state === 'cancelled' && reopenablePlan(endedPlans, p.spec?.episode)?.id === p.id && !open.some(o => o.spec?.episode === p.spec?.episode && ['shots', 'delivery'].includes(o.template)) };
    });
    const activeView = openViews.find(v => v.plan.state === 'running') || openViews.find(v => v.plan.state === 'paused') || openViews[0];
    if (activeView?.preShootChecks?.audit) out.productionAudit = activeView.preShootChecks.audit;
    // Writing that is still open for later episodes; shooting an episode whose storyboard is settled comes first.
    const textNext = out.next ?? null;
    const perShotDraft = activeView?.plan.state === 'draft' && ['shots', 'delivery'].includes(activeView.plan.template);
    if (activeView && (activeView.plan.state !== 'draft' || !out.next || perShotDraft)) {
      out.next = enrichProductionNext(input.projectId, activeView);
    } else if (!out.next) {
      out.next = productionNext(input.projectId, out.steps, media, delivery, caller, { endedPlans }) ?? null;
    } else if (!activeView && textNext.episode != null) {
      let ready = null;
      try { ready = productionNext(input.projectId, out.steps, media, delivery, caller, { endedPlans }); } catch {}
      if (ready && ready.action !== 'done' && ready.episode < textNext.episode) out.next = ready;
    }
    if (textNext && out.next !== textNext && textNext.message) {
      out.alsoPending = { kind: textNext.kind, episode: textNext.episode ?? null, action: textNext.action, message: textNext.message };
    }
    const unified = collectProjectStatus({
      project, basePlan: out, openPlanViews: openViews, media, delivery, content,
      feedbackHint: store.feedbackHint(project)
    });
    out.missing = unified.missing;
    out.blockers = unified.blockers;
    out.summary = unified.summary;
    if (unified.missingAssets?.length) out.missingAssets = unified.missingAssets;
    // Never replace an open order with a prompt to obtain missing assets.
    if (!activeView && out.next?.episode != null && (out.next.action === 'propose_plan' || (out.next.kind === 'shot' && !out.next.hasOpenOrder))) {
      const cast = castStep(project, out.next.episode, unified.missingAssets ?? [], unified.blockers ?? []);
      if (cast) out.next = cast;
    }
    if (out.alsoPending && out.next?.action === 'cast' && out.next.guidance?.owner === 'agent' && out.next.guidance.message) {
      out.next = { ...out.next, guidance: { ...out.next.guidance, message: out.next.guidance.message + ` 等用户确认期间可以继续：${out.alsoPending.message}` } };
    }
    // Kickoff status is exposed as structured context for the Agent to guide conversationally
    // without hijacking the workflow with a mandatory multi-button kickoff popup.
    const kick = project.policy('kickoff') ?? {};
    if (!kick.completed) {
      out.kickoff = { completed: false, cardShown: Boolean(kick.cardShownAt) };
      out.blockers = [...out.blockers, { id: 'kickoff', scope: 'project', owner: 'agent', severity: 'waiting', reason: 'kickoff_pending',
        title: '开局与授权待确认', summary: '尚未完成外发授权与协作节奏确认（写稿不受影响；开拍前由 Agent 用自然语言说明模型并征得用户同意后直接调用 kickoff_apply）',
        detail: null, episode: null, shot: null, seq: null, use: null, mediaId: null, versionId: null, generationId: null, jobId: null, planId: null,
        href: '#/p/' + input.projectId + '/settings' }];
    }
    if (input.includeOverview) {
      const desc = describe(project);
      out.title = desc.title;
      out.path = desc.path;
      out.overview = desc.overview;
      out.kickoffCompleted = desc.kickoffCompleted;
    }
    if (input.resume) {
      out._knownRevisions = input.knownRevisions;
      Object.assign(out, buildResumeBrief(project, out, openViews, caller));
      out.authorization = authorizationBrief(project, openViews, endedPlans, out.next);
      delete out._knownRevisions;
      // Only the shot slice can be elided. Orders, approvals, grants and blockers
      // must always be read live, even on a cache hit.
      if (out.shotContext && input.includeSteps === false) {
        const key = createHash('sha256').update(JSON.stringify([input.projectId,out.acceptedRefs,out.shotContext])).digest('hex');
        out.shotContextKey = key;
        if (input.knownShotContext === key) {
          const {episode,shot} = out.shotContext;
          out.shotContext = {unchanged:true,episode,shot:{id:shot.id,seq:shot.seq}};
        }
      }
    }
    // Build all episode and order dependencies before projecting a brief response.
    if (input.includeSteps === false) delete out.steps;
    return out;
  }

  function resultCard({ projectId, versionId, type, requireCleanStoryboard = false }) {
    const project = handle(projectId);
    need(['media', 'content', 'render'].includes(type) && typeof versionId === 'string' && versionId.length <= 100, '结果版本无效');
    const base = { projectId, projectTitle: project.manifest.title, versionId, type };
    if (type === 'render') {
      const render = project.media.getRender(versionId);
      if (!render) throw new ProjectError('NOT_FOUND', '找不到这次合成');
      if (render.media) return resultCard({ projectId, type: 'media', versionId: render.media });
      return { ...base, episode: render.episode, title: '第 ' + render.episode + ' 集 · 合成', state: render.state, text: render.error?.message || '正在合成，完成后可审核成片。' };
    }
    if (type === 'media') {
      const m = project.media.getMedia(versionId);
      const slot = parseSlot(m.slot);
      const slotList = project.media.listSlot(m.slot);
      const label = { video: '镜头视频', first_frame: '首帧', voice: '配音', portrait: '定妆照', sheet: '多视图',
        voice_sample: '声音样本', preview: '预览片', trial: '试剪', final: '成片' }[slot.use] || slot.use;
      const murchPriority = project.policy?.('planDefaults')?.murchPriority ?? 'balanced';
      const recentVersions = slotList.versions.slice(-4);
      const altReviews = project.media.reviewsFor(recentVersions.map(v => v.id));
      const alternatives = slotList.versions.length > 1
        ? recentVersions.map(v => {
            const rev = altReviews.filter(r => r.media === v.id).at(-1) ?? null;
            const murchScore = rev ? scoreCandidateMurch({ media: v, review: rev, priority: murchPriority }) : null;
            return {
              versionId: v.id, number: v.number, state: v.state,
              ...(murchScore != null ? { murchScore } : {}),
              ...(rev?.aesthetic?.evaluated ? { aestheticAverage: rev.aesthetic.average, weightedMurch: rev.aesthetic.weightedMurch } : {}),
              file: { kind: v.kind, name: path.basename(v.file), mime: v.mime, size: v.size, digest: v.digest }
            };
          })
        : undefined;
      const latestReview = project.media.reviewsFor([m.id]).at(-1);
      const reviewSoundFindings = (latestReview?.findings || []).filter(f => f.item === 'sound').map(f => f.detail);
      const audioWarnings = [...new Set([...(m.inputs?.audioWarnings || []), ...reviewSoundFindings])];
      const aestheticTelemetry = project.media.measurement(m.digest, 'aesthetic-telemetry-1');
      const aestheticSummary = latestReview?.aesthetic?.evaluated
        ? {
            average: latestReview.aesthetic.average,
            weightedMurch: latestReview.aesthetic.weightedMurch,
            pass: latestReview.aesthetic.pass,
            lowItems: (latestReview.aesthetic.lowItems || []).map(x => `${x.label}(${x.score})`),
          }
        : null;
      const handoff = slot.episode && slot.shotId ? shotCardHandoff(project, slot.episode) : null;
      const isEpisodeFilm = Boolean(slot.episode && ['final', 'preview', 'trial'].includes(slot.use));
      const shotTrafficLight = isEpisodeFilm
        ? delivery.getShotTrafficLight?.(project, slot.episode) ?? null
        : null;
      const relatedPlan = isEpisodeFilm
        ? (m.inputs?.planId
            ? (() => { try { return project.plans.plan(m.inputs.planId); } catch { return null; } })()
            : project.plans.plans().find(p => p.template === 'delivery' && p.spec?.episode === slot.episode) ?? null)
        : null;
      const degradedShots = isEpisodeFilm
        ? (() => {
            const merged = new Map();
            for (const d of relatedPlan?.spec?.degradedShots ?? []) {
              if (d?.shotId) merged.set(d.shotId, { seq: d.seq, shotId: d.shotId, mediaId: d.mediaId, number: d.number, reason: d.reason, ...(d.score != null ? { score: d.score } : {}), ...(d.message ? { message: d.message } : {}) });
            }
            for (const d of shotTrafficLight?.degradedShots ?? []) {
              const prev = merged.get(d.shotId) ?? {};
              merged.set(d.shotId, { ...prev, seq: d.seq, shotId: d.shotId, mediaId: d.mediaId, number: d.number ?? prev.number, reason: d.fallbackReason ?? prev.reason ?? 'limit_exhausted', detail: d.reason, ...(d.failedItems ? { failedItems: d.failedItems } : {}), ...(d.score != null ? { score: d.score } : {}) });
            }
            return [...merged.values()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
          })()
        : [];
      const audienceSummary = isEpisodeFilm ? delivery.readAudienceSummary?.(project, m) ?? null : null;
      const budgetSummary = relatedPlan
        ? (() => {
            const epPrefix = `shot/E${String(slot.episode).padStart(3, '0')}/`;
            const gens = project.media.listGenerations?.(epPrefix) ?? [];
            const usedCalls = gens.filter(g => g.state !== 'released').length;
            const maxInitial = Number(relatedPlan.spec?.maxInitial ?? 0);
            const maxRetakes = Number(relatedPlan.spec?.maxRetakes ?? 0);
            const maxCalls = Number(relatedPlan.spec?.episodeMaxCalls ?? (maxInitial + maxRetakes)) || null;
            return { planId: relatedPlan.id, usedCalls, ...(maxCalls ? { maxCalls } : {}), maxInitial, maxRetakes };
          })()
        : null;
      return {
        ...(handoff && { handoff }),
        ...base, use: slot.use, episode: slot.episode, title: [slot.episode && '第 ' + slot.episode + ' 集', slot.shotId && '镜头 ' + (m.inputs?.seq || slot.shotId),
          slot.name, label].filter(Boolean).join(' · '), state: m.state, expectedCurrent: slotList.accepted ?? null,
        number: m.number, reviewNote: m.decision?.note,
        ...(shotTrafficLight ? { shotTrafficLight } : {}),
        ...(degradedShots.length ? { degradedShots } : {}),
        ...(audienceSummary ? { audienceSummary } : {}),
        ...(budgetSummary ? { budgetSummary } : {}),
        ...(aestheticSummary ? { aestheticSummary } : {}),
        ...(aestheticTelemetry ? { aestheticTelemetry } : {}),
        ...(audioWarnings.length ? { audioWarnings } : {}),
        ...(alternatives ? { alternatives } : {}),
        file: { kind: m.kind, name: path.basename(m.file), mime: m.mime, size: m.size, digest: m.digest }
      };
    }
    const r = content.getRevisionContent(project, versionId);
    const body = r.text ?? JSON.stringify(r.value, null, 2) ?? '';
    let assetsHandoff = null;
    if (r.kind === 'assets') { try { assetsHandoff = ownAssetsHandoff(project, r); } catch {} }
    return {
      ...(assetsHandoff && { handoff: assetsHandoff }),
      ...storyboardReviewFields(r, requireCleanStoryboard),
      ...base, kind: r.kind, episode: r.episode, title: [r.episode && '第 ' + r.episode + ' 集', KIND_LABEL[r.kind] || (r.kind === 'original' ? '原稿' : '分镜')].filter(Boolean).join(' · '),
      state: r.kind === 'original' ? 'locked' : r.state, expectedCurrent: project.view(r.target).accepted ?? null,
      text: body, reviewNote: r.review?.note
    };
  }

  function resultBatchCard({ projectId, type, versionIds, items, requireCleanStoryboard = false }) {
    const entries = Array.isArray(items) && items.length
      ? items.map(it => ({ type: it?.type, versionId: it?.versionId }))
      : (Array.isArray(versionIds) ? versionIds.map(versionId => ({ type, versionId })) : []);
    need(entries.length >= 1 && entries.length <= 50, 'versionIds 或 items 须为 1–50 个有效项');
    const seen = new Set();
    const deduped = [];
    for (const entry of entries) {
      need(['media', 'content'].includes(entry.type) && typeof entry.versionId === 'string' && entry.versionId.trim() && entry.versionId.length <= 100,
        '批量结果卡仅支持有效的 media 或 content 版本');
      const k = `${entry.type}:${entry.versionId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      deduped.push({ type: entry.type, versionId: entry.versionId });
    }
    const cards = deduped.map(({ type: itemType, versionId }) => resultCard({ projectId, type: itemType, versionId, requireCleanStoryboard }));
    if (cards.length === 1) return cards[0];
    const itemTypes = [...new Set(cards.map(c => c.type))];
    const batchType = itemTypes.length === 1 ? itemTypes[0] : 'mixed';
    const uses = [...new Set(cards.map(c => c.use).filter(Boolean))];
    const kinds = [...new Set(cards.map(c => c.kind).filter(Boolean))];
    const use = uses.length === 1 ? uses[0] : null;
    const kind = kinds.length === 1 ? kinds[0] : null;
    const labelMap = { video: '镜头视频', first_frame: '首帧', voice: '配音', portrait: '定妆照', sheet: '多视图',
      voice_sample: '声音样本', preview: '预览片', trial: '试剪', final: '成片' };
    const groupLabel = batchType === 'mixed'
      ? '待审交付'
      : (use && labelMap[use]) || (kind && KIND_LABEL[kind]) || (batchType === 'media' ? '素材' : '文稿');
    const states = cards.map(c => c.state);
    const state = states.every(s => s === states[0]) ? states[0] : (states.includes('candidate') ? 'candidate' : states[0]);
    const notes = [...new Set(cards.map(c => c.reviewNote).filter(Boolean))];
    return {
      projectId,
      projectTitle: cards[0].projectTitle,
      type: batchType,
      ...(use && { use }),
      ...(kind && { kind }),
      versionId: cards[0].versionId,
      versionIds: cards.map(c => c.versionId),
      title: `${groupLabel}（共 ${cards.length} 项）`,
      state,
      ...(notes.length && { reviewNote: notes.join('；') }),
      ...(cards.find(c => c.handoff) && { handoff: cards.find(c => c.handoff).handoff }),
      items: cards.map(({ projectId: _p, projectTitle: _pt, text: _t, ...item }) => item)
    };
  }

  return {
    resultCard,
    resultBatchCard,
    recordTurnUsage(input) {
      return handle(input.projectId).media.recordTurnUsage(input);
    },
    getProjectTokenUsage({ projectId }, caller) {
      userOnly(caller);
      return handle(projectId).media.projectTokenUsage();
    },
    craftTrial(input,caller) {
      if (caller?.kind!=='user' || !caller.canApprove || caller.reviewOnly)
        throw new ProjectError('FORBIDDEN','请在作品工作台中管理试片');
      return craftTrials.request(input);
    },
    getProductionReport({ projectId }, caller) {
      userOnly(caller);
      return productionReport(handle(projectId), now());
    },
    // 制作现场：一集的只读快照。含订单次数，所以只给本机用户；审片链接和宿主都读不到。
    getProductionFloor(input, caller) {
      if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', '制作现场只对本机用户开放');
      const projectId = handle(input.projectId).manifest.projectId;
      const episode = Number(input.episode);
      if (!Number.isSafeInteger(episode) || episode < 1) throw new ProjectError('INVALID', 'episode 须为正整数');
      let listing;
      // 分镜还没采纳时没有镜头可列：照常返回一张空的现场，不当成错误。
      try { listing = media.getEpisodeMedia({ projectId, episode }, false); }
      catch (error) { if (error instanceof ProjectError) return floorView({ projectId, episode }); throw error; }
      let audit = null, cut = null;
      try { audit = media.getMedia({ projectId, episode, scope: 'episode', audit: true }, caller).audit; } catch {}
      try { cut = delivery.getDelivery({ projectId, episode }); } catch {}
      return floorView({ projectId, episode, storyboardRevision: listing.storyboardRevision, shots: listing.shots, audit, delivery: cut });
    },
    saveTrialObservation(input, caller) {
      userOnly(caller);
      return saveObservation(handle(input.projectId), input);
    },
    markReviewSubmitted: ({ projectId, versionId, type }, caller) => type === 'media'
      ? handle(projectId).media.submitReview(versionId, caller?.actor)
      : handle(projectId).markReviewSubmitted(versionId, caller?.actor),
    reviewResult(input, caller) {
      userOnly(caller);
      need(input.type !== 'render', '请先读回已生成的素材版本');
      const card = resultCard(input);
      need(['approve', 'reject'].includes(input.verdict), '审核操作无效');
      if (card.state !== 'candidate' || card.expectedCurrent !== input.expectedCurrent)
        throw new ProjectError('CONFLICT', '该版本或当前采纳版已变化，请刷新后核对。');
      if (input.verdict === 'reject') need(typeof input.note === 'string' && input.note.trim() && input.note.length <= 2000, '请填写退回意见（1–2000 字）');
      const args = { ...input, revisionId: card.versionId, mediaId: card.versionId };
      if (card.type === 'media') media.decideMedia(args, caller);
      else if (input.verdict === 'approve') approveAndClaim(args, caller);
      else content.rejectRevision(args, caller);
      return resultCard(input);
    },
    reviewBatchResult(input, caller) {
      userOnly(caller);
      need(['media', 'content', 'mixed'].includes(input.type), '批量审核仅支持 media、content 或 mixed');
      need(['approve', 'reject'].includes(input.verdict), '审核操作无效');
      need(Array.isArray(input.items) && input.items.length >= 1 && input.items.length <= 50, '审核列表无效');
      if (input.verdict === 'reject') need(typeof input.note === 'string' && input.note.trim() && input.note.length <= 2000, '请填写退回意见（1–2000 字）');
      const checked = input.items.map(item => {
        const itemType = item.type || (input.type === 'mixed' ? null : input.type);
        need(['media', 'content'].includes(itemType), '批量审核仅支持 media 或 content');
        const card = resultCard({ projectId: input.projectId, type: itemType, versionId: item.versionId });
        if (card.state !== 'candidate' || card.expectedCurrent !== (item.expectedCurrent ?? null))
          throw new ProjectError('CONFLICT', `「${card.title}」或当前采纳版已变化，请刷新后核对。`);
        return card;
      });
      for (const [idx, card] of checked.entries()) {
        const args = {
          projectId: input.projectId, type: card.type, versionId: card.versionId, revisionId: card.versionId, mediaId: card.versionId,
          expectedCurrent: card.expectedCurrent, verdict: input.verdict, note: input.note, operationId: `${input.operationId}-${idx}`
        };
        if (card.type === 'media') media.decideMedia(args, caller);
        else if (input.verdict === 'approve') approveAndClaim(args, caller);
        else content.rejectRevision(args, caller);
      }
      return resultBatchCard({ projectId: input.projectId, items: checked.map(c => ({ type: c.type, versionId: c.versionId })) });
    },
    listProjects: () => store.listProjects(),
    createProject: (input, caller) => (input.mode!=='edit' && !input.template && (!input.specialty || input.specialty === 'comic') && typeof input?.prompt === 'string' && input.prompt.trim() ? quickCreateProject(input, caller) : store.createProject(input)),
    quickCreateProject,
    listTemplates: () => ({ templates: listTemplates(workspace.home) }),
    templateMediaFile: ({ templateId, fileKey }) => templateMediaFile(templateId, fileKey, workspace.home),
    saveProjectAsTemplate(input, caller) {
      userOnly(caller, '将作品保存为样板');
      const project = handle(input.projectId);
      const template = saveTemplateFromProject({
        project,
        homeDir: workspace.home,
        templateId: input.templateId || null,
        title: input.title || null,
        genre: input.genre || null,
        durationText: input.durationText || null,
        logline: input.logline || null,
        tags: input.tags || null
      });
      return { template };
    },
    deleteTemplate(input, caller) {
      userOnly(caller, '删除自定义样板');
      return deleteTemplate(input.templateId, workspace.home);
    },
    exportProjectPack(input = {}) {
      if (input.templateId) {
        const tmpl = getTemplate(input.templateId, workspace.home);
        if (!tmpl) throw new ProjectError('NOT_FOUND', '找不到该样板工程：' + input.templateId);
        return buildTemplatePack({ tmpl, includeMedia: input.includeMedia !== false });
      }
      const project = handle(input.projectId);
      return buildProjectPack({
        project,
        templateId: input.id || null,
        title: input.title || null,
        genre: input.genre || null,
        durationText: input.durationText || null,
        logline: input.logline || null,
        tags: input.tags || null,
        includeMedia: input.includeMedia !== false
      });
    },
    importProjectPack(input = {}, caller) {
      userOnly(caller, '导入工程包');
      const zipBytes = Buffer.isBuffer(input.buffer)
        ? input.buffer
        : (typeof input.base64 === 'string' && input.base64 ? Buffer.from(input.base64, 'base64') : null);
      const imported = unpackProjectPack({
        zipBytes,
        filePath: typeof input.path === 'string' ? input.path : null,
        homeDir: workspace.home,
        templateId: input.templateId || null,
        title: input.title || null
      });
      const template = summarizeTemplate(imported.record);
      if (input.remixNow) {
        const remixed = this.remixProject({
          templateId: imported.id,
          title: input.projectTitle || input.title || `${template.title}（二创）`,
          ...(input.destPath ? { path: input.destPath } : {}),
          mode: input.remixMode || (imported.importedMediaCount > 0 ? 'full_media' : 'full')
        }, caller);
        return { template, manifest: imported.manifest, importedMediaCount: imported.importedMediaCount, project: remixed };
      }
      return { template, manifest: imported.manifest, importedMediaCount: imported.importedMediaCount };
    },
    remixProject(input, caller) {
      if (caller?.kind !== 'host') userOnly(caller, '基于样板新建作品');
      const rawTmpl = getTemplate(input.templateId, workspace.home);
      if (!rawTmpl) throw new ProjectError('NOT_FOUND', '找不到该样板工程：' + input.templateId);
      const hasRemixOverrides = Boolean(
        input.styleOverride || input.logline ||
        (input.castOverrides && Object.keys(input.castOverrides).length) ||
        (input.sceneOverrides && Object.keys(input.sceneOverrides).length)
      );
      const tmpl = hasRemixOverrides
        ? buildRemixTemplate(rawTmpl, {
          title: input.title,
          logline: input.logline,
          styleOverride: input.styleOverride,
          castOverrides: input.castOverrides,
          sceneOverrides: input.sceneOverrides
        })
        : rawTmpl;
      const hasMedia = Boolean(tmpl.dir && tmpl.mediaFiles && Object.keys(tmpl.mediaFiles).length > 0 && !hasRemixOverrides);
      const mode = input.mode === 'style_only'
        ? 'style_only'
        : ((input.mode === 'full_media' || !input.mode) && hasMedia ? 'full_media' : 'full');
      const created = store.createProject({ title: input.title || `${tmpl.title}（二创）`, path: input.path, specialty: input.specialty || tmpl.specialty });
      const projectId = created.projectId;
      const project = handle(projectId);
      const actor = caller?.actor ?? 'user:web';
      const applyCaller = caller?.kind === 'user' ? caller : { kind: 'user', actor, canApprove: true };
      const styleAssets = (tmpl.assets ?? []).filter(a => a.type === 'style');
      const extraPrefs = mode === 'style_only'
        ? styleAssets.map(s => ({ stage: 'assets', rule: `画风基准：${s.description}`, condition: '' }))
        : [];
      const originals = tmpl.originals?.length ? tmpl.originals : [{ name: tmpl.originalName, text: tmpl.originalText }];
      const intake = mode === 'style_only'
        ? {}
        : {
          originals,
          outline: tmpl.outline,
          assets: tmpl.assets
        };
      kickoff.applyKickoff({
        projectId,
        preset: tmpl.preset,
        preferences: [...(tmpl.preferences ?? []), ...extraPrefs],
        intake,
        userConfirmation: `样板 Remix：${tmpl.title}（${mode}）`,
        draft: mode === 'style_only'
      }, applyCaller);
      let mediaCount = 0;
      if (mode !== 'style_only') {
        const outRev = content.getContent({ projectId, kind: 'outline' }).revisions.at(-1);
        if (outRev && outRev.state === 'candidate') project.approve(outRev.id, { actor, note: '样板 Remix 导入大纲' });
        const assetRev = content.getContent({ projectId, kind: 'assets' }).revisions.at(-1);
        if (assetRev && assetRev.state === 'candidate') project.approve(assetRev.id, { actor, note: '样板 Remix 导入设定库' });
        const epMap = tmpl.episodes ?? { 1: { episode: tmpl.episode, blocking: tmpl.blocking, storyboard: tmpl.storyboard } };
        const epNos = Object.keys(epMap).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
        for (const epNo of epNos) {
          const epData = epMap[epNo] ?? epMap[String(epNo)];
          if (!epData) continue;
          if (epData.episode) {
            const epSub = content.submitContent({
              projectId, kind: 'episode', episode: epNo, value: epData.episode,
              expectedBase: null, operationId: `remix-ep${epNo}-${randomUUID().slice(0, 8)}`
            }, applyCaller);
            if (!epSub.autoApproved) project.approve(epSub.id, { actor, note: `样板 Remix 导入第 ${epNo} 集剧本` });
          }
          if (epData.blocking) {
            const blockSub = content.submitContent({
              projectId, kind: 'blocking', episode: epNo, value: epData.blocking,
              expectedBase: null, operationId: `remix-block${epNo}-${randomUUID().slice(0, 8)}`
            }, applyCaller);
            if (!blockSub.autoApproved) project.approve(blockSub.id, { actor, note: `样板 Remix 导入第 ${epNo} 集全场统筹` });
          }
          if (epData.storyboard) {
            const boardSub = content.submitContent({
              projectId, kind: 'storyboard', episode: epNo, value: epData.storyboard,
              expectedBase: null, operationId: `remix-board${epNo}-${randomUUID().slice(0, 8)}`
            }, applyCaller);
            if (!boardSub.autoApproved) project.approve(boardSub.id, { actor, note: `样板 Remix 导入第 ${epNo} 集分镜` });
          }
        }
        if (mode === 'full_media') {
          mediaCount = cloneTemplateMediaToProject({ tmpl, project, content, actor });
        }
      }
      return { ...created, templateId: tmpl.id, templateTitle: tmpl.title, mode, mediaCount, remixed: hasRemixOverrides };
    },
    listCreativePresets: (input = {}) => listCreativePresets({ category: input?.category ?? null }),
    exportProjectBundle(input, caller) {
      const project = handle(input.projectId);
      const res = exportShareBundle(project, {
        includeMedia: input.includeMedia !== false,
        ...(Number.isFinite(Number(input.maxMediaBytes)) ? { maxMediaBytes: Number(input.maxMediaBytes) } : {})
      });
      if (input.outputPath) {
        const dest = path.resolve(String(input.outputPath));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, res.buffer);
        return { filename: res.filename, path: dest, summary: res.summary };
      }
      return res;
    },
    importProjectBundle(input, caller) {
      let zipBuf = null;
      if (Buffer.isBuffer(input.buffer)) zipBuf = input.buffer;
      else if (typeof input.base64 === 'string' && input.base64.trim()) zipBuf = Buffer.from(input.base64.trim(), 'base64');
      else if (typeof input.bundlePath === 'string' && input.bundlePath.trim()) {
        const src = path.resolve(input.bundlePath.trim());
        need(fs.existsSync(src) && fs.lstatSync(src).isFile(), '找不到指定的 .ob.zip 分享包文件');
        zipBuf = fs.readFileSync(src);
      }
      need(zipBuf && zipBuf.length > 0, '请提供 .ob.zip 分享包（base64 或 bundlePath）');
      const targetDir = input.path
        ? path.resolve(String(input.path))
        : path.join(workspace.projectsRoot(), `imported-${Date.now()}-${randomUUID().slice(0, 6)}`);
      const imported = importShareBundle(zipBuf, targetDir, {
        titleOverride: input.title ?? null,
        actor: caller?.actor ?? 'user:bundle-import'
      });
      store.openProject({ path: imported.path });
      return imported;
    },
    async adaptAnalyze(input) {
      return adaptation.analyze(input);
    },
    adaptListSources() {
      return adaptation.listSources();
    },
    adaptGetSource(input) {
      return adaptation.getSource(input.sourceHash);
    },
    adaptDraftRun(input) {
      return adaptation.draftRun(input);
    },
    adaptCompileRun(input, caller) {
      return adaptation.compileRun(input, caller);
    },
    projectLineageGraph(input) {
      const project = handle(input.projectId);
      return buildProjectLineageGraph(project, { episode: input.episode ?? 1 });
    },
    projectCostSummary(input) {
      const project = handle(input.projectId);
      return summarizeProjectCost(project, { episode: input.episode ?? null, rates: input.rates ?? {} });
    },
    exportLocalizationSheet(input) {
      const project = handle(input.projectId);
      return exportLocalizationSheet(project, { episode: input.episode ?? 1, targetLangs: input.targetLangs });
    },
    applyLocalizationPack(input) {
      const project = handle(input.projectId);
      return applyLocalizationPack(project, { episode: input.episode ?? 1, lang: input.lang, translations: input.translations });
    },
    buildStageBlockout(input) {
      const project = handle(input.projectId);
      return generateProjectBlockout(project, {
        name: input.name,
        unit: input.unit,
        primitives: input.primitives
      }, { views: input.views });
    },
    listPreferences: (input, caller) => store.listPreferences(input, caller),
    preferenceSuggestions(input, caller) {
      const out = store.preferenceSuggestions(input, caller);
      if (['analyze', 'retry_analysis'].includes(input?.action)) runner.wake(true);
      return out;
    },
    savePreference: (input, caller) => store.savePreference(input, caller),
    async manageProject(rawInput, caller) {
      const input = (rawInput?.options && typeof rawInput.options === 'object' && !Array.isArray(rawInput.options) && rawInput.action !== 'set_autonomy')
        ? { ...rawInput.options, ...rawInput }
        : rawInput;
      if (input.action === 'list') return this.listProjects();
      if (input.action === 'open') return this.openProject(input, caller);
      if (input.action === 'create') return this.createProject(input, caller);
      if (input.action === 'remix_template') return this.remixProject({ ...input, templateId: input.templateId ?? input.template }, caller);
      if (input.action === 'export_bundle') {
        const res = this.exportProjectBundle(input, caller);
        return res.path ? res : { filename: res.filename, summary: res.summary, base64Bytes: res.buffer.length };
      }
      if (input.action === 'import_bundle') return this.importProjectBundle(input, caller);
      if (input.action === 'presets') return this.listCreativePresets(input);
      if (input.action === 'adapt_analyze') return this.adaptAnalyze(input, caller);
      if (input.action === 'adapt_list') return input.sourceHash ? this.adaptGetSource(input) : this.adaptListSources();
      if (input.action === 'adapt_draft') return this.adaptDraftRun(input, caller);
      if (input.action === 'adapt_compile') return this.adaptCompileRun(input, caller);
      if (input.action === 'cost_summary') return this.projectCostSummary(input);
      if (input.action === 'routing') return input.capability ? this.resolveRoute(input, caller) : this.getRouting(input);
      if (input.action === 'set_routing') {
        const delegated = delegatedCaller(caller, input, '修改媒体设置');
        const { scope, capability, value } = input.routing ?? {};
        need(['workspace', 'project'].includes(scope), 'routing.scope 须为 workspace 或 project');
        need(scope === 'workspace' ? input.projectId == null : Boolean(input.projectId), '项目设置须指定 projectId，工作区设置请省略 projectId');
        need(Object.hasOwn(input.routing, 'value') && value !== undefined, '请指定 routing.value，传 null 清除选择');
        if (scope === 'workspace' && caller.actor !== 'agent:cindy') {
          throw new ProjectError('FORBIDDEN', '工作区默认设置只能由本机 Cindy 对话或控制台修改');
        }
        if (capability === 'grantWorkspaceModels') {
          need(scope === 'workspace' && typeof value === 'boolean', '新建作品默认外发授权须为工作区布尔设置');
          return { scope, capability, defaultKickoff: this.setDefaultKickoff({ grantWorkspaceModels: value }, delegated).defaultKickoff };
        }
        need(['image', 'video', 'voice', 'review', 'fallback'].includes(capability), '仅支持媒体环节与回退设置');
        const choice = cleanChoice(capability, value);
        for (const route of [choice, ...(choice?.backups ?? [])]) {
          need(route?.method !== 'http-endpoint', '对话不能添加自定义 HTTP 端点');
          if (route?.method === 'agent-route') {
            const match = routing.agentModels().find(m => m.modelId === route.modelId && m.providerId === route.providerId);
            need(match && (!route.effort || match.efforts.includes(route.effort)), '请从当前审片目录选择可用的模型与推理强度');
          }
          if (route?.method === 'local-engine') {
            need(getRouting().localEngines.voice.some(m => m.engine === route.engine), '本机未检测到所选配音引擎');
          }
          if (route?.method === 'host-model') {
            const models = routing.catalogs()[route.host]?.[capability]?.models ?? [];
            need(models.some(m => m.id === route.modelId && m.providerId === route.providerId), '请先查询 routing 并从当前目录选择模型');
          }
        }
        const view = setRouting({ scope, capability, value: choice, projectId: input.projectId }, delegated);
        return { scope, capability, projectId: view.projectId, saved: view[scope]?.[capability]?.value ?? null,
          effective: capability === 'fallback' ? view.fallback : view.effective[capability] };
      }
      if (input.action === 'originals') {
        const subAction = input.subAction ?? (input.text != null || input.base64 != null ? 'import' : 'list');
        return this.originals({ ...input, action: subAction }, caller);
      }
      if (input.action === 'audio_edit') {
        if (caller?.kind !== 'host' || caller.reviewOnly) throw new ProjectError('FORBIDDEN', '音频剪辑仅供已登记的本地宿主使用');
        return editAudio(rawInput.path, rawInput.options);
      }
      if (input.action === 'analyze_song') {
        const songAction = input.songAction ?? input.mode ?? (input.path || input.file ? 'analyze' : 'get');
        if (songAction === 'analyze') return songs.analyze(input);
        if (songAction === 'get') return songs.get(input);
        if (songAction === 'correct_lyrics') return songs.correctLyrics(input);
        if (songAction === 'check_cuts') return songs.checkCuts(input);
        throw new ProjectError('INVALID', 'analyze_song 的 mode 须为 analyze、get、correct_lyrics 或 check_cuts');
      }
      if (input.action === 'repair_tools') {
        const repairAction = input.repairAction ?? (input.customPath ? 'set_path' : 'inspect');
        if (optionalTool(input.tool)) {
          if (repairAction==='inspect') return engines.inspect(input.tool,input.options?.wait===true);
          if (caller?.reviewOnly) throw new ProjectError('FORBIDDEN','审片链接不能配置本机工具');
          if (repairAction==='install' && !caller?.canApprove) delegatedCaller(caller,input,'安装'+(input.tool==='avatar'?'数字人环境':'Whisper'));
          return engines.start(input.tool,repairAction,input.options?.modelId);
        }
        if (repairAction === 'inspect') return this.getToolsStatus();
        if (repairAction === 'rescan') return repairTool({ action: 'rescan', tool: input.tool ?? 'ffmpeg' }, { workspace });
        const delegated = caller?.canApprove ? caller : delegatedCaller(caller, input, '安装或配置本机媒体工具（FFmpeg）');
        return repairTool({
          action: repairAction,
          tool: input.tool ?? 'ffmpeg',
          method: input.method ?? 'auto',
          customPath: input.customPath ?? (repairAction === 'set_path' ? input.path : '')
        }, { workspace, actor: delegated.actor });
      }
      if (input.action === 'remember_preference') return store.savePreference({
        ...input.preference, projectId: input.projectId, expectedVersion: 0, enabled: true, userConfirmation: input.userConfirmation
      }, caller);
      if (input.action === 'grant_routing') {
        const delegated = delegatedCaller(caller, input, '授权材料发送');
        const list = Array.isArray(input.grants) ? input.grants
          : (input.capability && input.provider ? [{ capability: input.capability, provider: input.provider, allowed: input.allowed }] : []);
        need(list.length > 0 && list.length <= 5, 'grants 须提供 1–5 条授权项');
        const project = handle(input.projectId);
        const grants = list.map(item => {
          need(item && (!item.projectId || item.projectId === input.projectId), '授权项须属于当前作品');
          return validateGrant(project, item);
        });
        project.setGrants(grants, delegated.actor);
        return this.getRouting({ projectId: input.projectId });
      }
      if (input.action === 'set_own_assets') {
        const delegated = delegatedCaller(caller, input, '确定角色与场景图片的来源');
        const project = handle(input.projectId);
        need(['ai', 'own', 'mixed', 'ask'].includes(input.choice), 'choice 须为 ai（全部 AI 生成）、own（全部自备）、mixed（部分自备）或 ask（重新询问）');
        project.setPolicy('assetPrepPolicy', { ownAssets: input.choice }, delegated.actor);
        const claimed = input.choice === 'ai' ? [] : media.claimSupplied(project, delegated);
        return { projectId: project.manifest.projectId, ownAssets: input.choice, ...(claimed.length && { claimed }),
          guidance: input.choice === 'ai'
            ? { owner: 'agent', tool: 'get_plan', message: '已记下：角色与场景图片全部由 AI 生成。读取制作单继续下一步。' }
            : { owner: 'agent', tool: 'open_workbench', args: { projectId: project.manifest.projectId, tab: 'import' },
              message: '已记下：用户要自己提供' + (input.choice === 'own' ? '全部' : '部分') + '角色与场景图片。打开导入向导并等用户说传完；在那之前不要生成这些图片，可以先做不需要图片的工作（如写分镜）。' } };
      }
      if (input.action === 'set_autonomy') {
        const delegated = delegatedCaller(caller, input, '设置制作自动化选项');
        const project = handle(input.projectId);
        const entries = input.options && typeof input.options === 'object' ? Object.entries(input.options)
          : (input.name != null ? [[input.name, input.enabled]] : []);
        need(entries.length > 0, '请提供要调整的自动化选项');
        for (const [name, enabled] of entries) project.setShotOption(name, enabled, delegated.actor);
        return { projectId: project.manifest.projectId, shotOptions: project.shotOptions(), automationOptions: project.automationOptions(), autonomy: getAutonomy(project) };
      }
      if (input.action === 'confirm_suggestions') {
        const delegated = delegatedCaller(caller, input, '处理创作偏好建议');
        return store.preferenceSuggestions({ ...input, action: input.suggestionAction ?? 'confirm' }, delegated);
      }
      if (input.action === 'kickoff_inspect') return kickoff.getKickoff(input);
      if (input.action === 'kickoff_apply') {
        // Explicit userConfirmation (enforced by delegatedCaller) is the safety gate;
        // Agent may obtain consent conversationally without first popping a rigid kickoff card.
        const delegated = delegatedCaller(caller, input, '应用项目开局规划');
        return kickoff.applyKickoff(input, delegated);
      }
      if (input.action === 'move') return store.moveProject(input, caller);
      if (input.action === 'delete') return store.deleteProject(input, caller);
      if (input.action === 'inherit_assets') {
        need(typeof input.sourceProjectId === 'string' && input.sourceProjectId.trim(), '请指定源作品 sourceProjectId');
        need(input.sourceProjectId !== input.projectId, '源作品与当前作品不能相同');
        const delegated = caller?.canApprove ? caller : delegatedCaller(caller, input, '继承系列设定与素材');
        const sourceProject = handle(input.sourceProjectId);
        const targetProject = handle(input.projectId);
        const sourceAssets = content.acceptedAssets(sourceProject);
        if (!sourceAssets.length) throw new ProjectError('NOT_FOUND', '源作品还没有已采纳设定库');
        const wanted = Array.isArray(input.assetNames) && input.assetNames.length
          ? new Set(input.assetNames.map(x => String(x || '').trim()).filter(Boolean))
          : null;
        const picked = wanted ? sourceAssets.filter(a => wanted.has(a.name)) : sourceAssets;
        if (!picked.length) throw new ProjectError('NOT_FOUND', '源作品设定库中未找到指定的资产条目');
        const currentAssets = content.acceptedAssets(targetProject);
        const merged = [...currentAssets];
        for (const item of picked) {
          const idx = merged.findIndex(x => x.name === item.name);
          if (idx >= 0) merged[idx] = { ...item };
          else merged.push({ ...item });
        }
        const currentRev = targetProject.view(contentTarget('assets')).accepted ?? null;
        const opBase = input.operationId || randomUUID();
        const rev = content.submitContent({
          projectId: input.projectId,
          kind: 'assets',
          value: merged,
          expectedBase: currentRev,
          operationId: `inherit-assets-${opBase}`
        }, delegated);
        if (!rev.autoApproved && rev.state === 'candidate') {
          targetProject.approve(rev.id, { actor: delegated.actor, note: `继承自作品 ${sourceProject.manifest.title}` });
        }
        const inheritedMedia = [];
        if (input.includeMedia !== false) {
          for (const asset of picked) {
            const uses = (asset.type ?? 'character') === 'character' ? ['portrait', 'sheet', 'voice_sample'] : ['portrait'];
            for (const use of uses) {
              let sSlot;
              try { sSlot = sourceProject.media.listSlot(assetSlot(asset.name, use)); } catch { continue; }
              const acc = sSlot.accepted ? sSlot.versions.find(v => v.id === sSlot.accepted) : null;
              if (!acc) continue;
              const srcFile = path.join(sourceProject.root, acc.file);
              if (!fs.existsSync(srcFile)) continue;
              const tSlot = assetSlot(asset.name, use);
              const assetKey = createHash('sha256').update(String(asset.name)).digest('hex').slice(0, 12);
              const added = targetProject.media.addMedia(tSlot, fs.readFileSync(srcFile), {
                kind: acc.kind,
                ext: path.extname(acc.file).slice(1) || (acc.kind === 'audio' ? 'mp3' : 'png'),
                mime: acc.mime,
                source: 'inherited',
                actor: delegated.actor,
                origin: `${input.sourceProjectId}:${acc.id}`,
                operationId: `inherit-media-${opBase}-${assetKey}-${use}`
              });
              try { targetProject.media.decide(added.id, 'accepted', { actor: delegated.actor }); } catch (err) { if (err.code !== 'CONFLICT') throw err; }
              inheritedMedia.push({ asset: asset.name, use, mediaId: added.id });
            }
          }
        }
        return {
          projectId: input.projectId,
          sourceProjectId: input.sourceProjectId,
          revisionId: rev.id,
          inheritedAssets: picked.map(a => a.name),
          inheritedMedia
        };
      }
      if (input.action === 'set_checkpoint') {
        const project = handle(input.projectId);
        const cp = recordCheckpoint(project, {
          scope: 'project',
          ...(input.episode != null && { episode: episodeOf(input) }),
          ...(input.planId !== undefined && { planId: input.planId }),
          ...(input.shot != null && { shotId: typeof input.shot === 'string' ? input.shot : null, seq: Number.isSafeInteger(Number(input.shot)) ? Number(input.shot) : null }),
          ...(input.use !== undefined && { use: input.use }),
          stage: input.stage || 'waiting_user',
          lastTool: 'manage_project:set_checkpoint',
          handoffNote: typeof input.note === 'string' ? input.note.slice(0, 1000) : null,
          summary: typeof input.summary === 'string' ? input.summary.slice(0, 300) : (typeof input.note === 'string' ? input.note.slice(0, 200) : undefined)
        }, caller);
        return { projectId: project.manifest.projectId, checkpoint: cp };
      }
      if (input.action === 'asset_packs') {
        const op = input.mode || 'list';
        if (op === 'list') return this.listAssetPacks();
        if (op === 'import') {
          const delegated = delegatedCaller(caller, input, '导入本地资源包');
          need(typeof input.path === 'string' && input.path.trim(), '导入资源包请提供本机 .obpack.zip 或文件夹绝对路径 path');
          return this.importAssetPack({ path: input.path.trim() }, delegated);
        }
        if (op === 'remove') {
          const delegated = delegatedCaller(caller, input, '移除本地资源包');
          const packId = input.packId || input.id || input.options?.packId;
          need(typeof packId === 'string' && packId.trim(), '移除资源包请提供 packId');
          return this.removeAssetPack({ packId: packId.trim(), removeMedia: Boolean(input.removeMedia) }, delegated);
        }
        throw new ProjectError('INVALID', 'asset_packs.mode 须为 list、import 或 remove');
      }
      if (input.action === 'project_pack') {
        const op = input.mode || 'list';
        if (op === 'list') return this.listTemplates();
        if (op === 'export') {
          const pkg = this.exportProjectPack({
            projectId: input.projectId,
            templateId: input.templateId || input.options?.templateId,
            title: input.title,
            includeMedia: input.includeMedia !== false
          });
          let savedPath = null;
          if (typeof input.path === 'string' && input.path.trim()) {
            need(path.isAbsolute(input.path.trim()), '导出路径须为绝对路径');
            savedPath = input.path.trim();
          } else {
            const exportsDir = path.join(store.getWorkspace().projectsRoot, 'exports');
            fs.mkdirSync(exportsDir, { recursive: true });
            savedPath = path.join(exportsDir, pkg.filename);
          }
          fs.mkdirSync(path.dirname(savedPath), { recursive: true });
          fs.writeFileSync(savedPath, pkg.bytes);
          return { path: savedPath, filename: pkg.filename, size: pkg.bytes.length, manifest: pkg.manifest };
        }
        if (op === 'import') {
          const delegated = delegatedCaller(caller, input, '导入工程包');
          need(typeof input.path === 'string' && input.path.trim(), '导入工程包请提供 .obproj.zip 绝对路径 path');
          return this.importProjectPack({
            path: input.path.trim(),
            templateId: input.templateId || input.options?.templateId,
            title: input.title,
            remixNow: Boolean(input.remixNow || input.options?.remixNow),
            remixMode: input.remixMode || input.options?.remixMode
          }, delegated);
        }
        if (op === 'remix') {
          const delegated = delegatedCaller(caller, input, '基于样板新建作品');
          const templateId = input.templateId || input.options?.templateId;
          need(typeof templateId === 'string' && templateId.trim(), '请提供样板 templateId');
          return this.remixProject({
            templateId: templateId.trim(),
            title: input.title,
            path: input.path,
            mode: input.remixMode || input.options?.remixMode
          }, delegated);
        }
        throw new ProjectError('INVALID', 'project_pack.mode 须为 list、export、import 或 remix');
      }
      if (input.action === 'ppt') {
        const opts = input.options && typeof input.options === 'object' ? input.options : {};
        const op = String(input.mode || opts.mode || '').trim().toLowerCase();
        if (op === 'inspect') {
          const srcPath = typeof (opts.deckPath || input.path) === 'string' ? (opts.deckPath || input.path).trim() : '';
          need(srcPath, 'inspect 模式请提供 .pptx 文件路径（options.deckPath 或 path）');
          const absSrc = path.resolve(srcPath);
          need(fs.existsSync(absSrc), `找不到 .pptx 文件：${srcPath}`);
          const parsed = parsePptxBuffer(fs.readFileSync(absSrc));
          return { mode: 'inspect', path: absSrc, slideCount: parsed.slides.length, ...parsed };
        }

        let deck = opts.deck && typeof opts.deck === 'object' ? opts.deck : null;
        const deckPath = !deck && typeof opts.deckPath === 'string' && opts.deckPath.trim()
          ? path.resolve(opts.deckPath.trim())
          : null;
        let projectObj = null;
        if (!deck && !deckPath && input.projectId) {
          projectObj = handle(input.projectId);
          deck = buildDeckFromOpenBacklotProject(projectObj, {
            contentTarget,
            parseSlot,
            episode: input.episode ?? opts.episode ?? 1,
            title: input.title ?? opts.title ?? null,
            theme: opts.theme || 'cinema',
            aspect: opts.aspect || '16:9',
            perShot: Boolean(opts.perShot)
          });
        }
        need(deck || deckPath, 'ppt 操作请提供 options.deck、options.deckPath（deck.json / shots.json / .pptx）或 projectId');

        const rawOut = typeof (input.path || opts.out) === 'string' ? (input.path || opts.out).trim() : '';
        const wantedExt = op === 'html' ? '.html'
          : ((op === 'mp4' || op === 'video') ? '.mp4'
            : ((op === 'preview' || op === 'sheet' || op === 'contact_sheet' || op === 'jpg') ? '.jpg'
              : (op === 'png' ? '.png' : '.pptx')));
        let outPath;
        if (rawOut) {
          if (path.isAbsolute(rawOut)) outPath = rawOut;
          else if (projectObj) outPath = path.resolve(projectObj.root, rawOut);
          else throw new ProjectError('INVALID', '导出 PPT 请提供绝对路径 path（或传 projectId 使用作品目录）');
        } else {
          const exportsDir = projectObj
            ? path.join(projectObj.root, 'exports')
            : path.join(store.getWorkspace().projectsRoot, 'exports');
          fs.mkdirSync(exportsDir, { recursive: true });
          const rawStem = String(input.title || opts.title || deck?.title || (deckPath ? path.basename(deckPath, path.extname(deckPath)) : 'presentation')).trim();
          const safeStem = rawStem.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').slice(0, 64) || 'presentation';
          outPath = path.join(exportsDir, `${safeStem}${wantedExt}`);
        }
        const baseDir = deckPath ? path.dirname(deckPath) : (projectObj ? projectObj.root : path.dirname(outPath));
        return renderPptOutput({
          deck,
          deckPath,
          outPath,
          baseDir,
          aspect: opts.aspect || null,
          resolution: opts.resolution || '1080p',
          fps: opts.fps || 24,
          duration: opts.duration || null,
          voice: opts.voice || null,
          ttsEngine: opts.ttsEngine || 'auto',
          narrate: opts.narrate
        });
      }
      throw new ProjectError('INVALID', 'action 须为 move、delete、remember_preference、grant_routing、set_own_assets、set_autonomy、confirm_suggestions、kickoff_inspect、kickoff_apply、inherit_assets、set_checkpoint、asset_packs、project_pack、audio_edit 或 ppt');
    },
    getWorkspace: () => store.getWorkspace(),
    setProjectsRoot: (input, caller) => store.setProjectsRoot(input, caller),
    moveProject: input => store.moveProject(input),
    deleteProject: input => store.deleteProject(input),
    openProject: input => store.openProject(input),
    getProject(input, caller) {
      if(handle(input.projectId).manifest.mode==='edit') return describe(handle(input.projectId));
      const plan = projectPlan(input, caller);
      const tabBadges = {};
      for (const b of plan.blockers ?? []) {
        if (b.owner !== 'user' && b.severity !== 'blocked' && b.severity !== 'review') continue;
        const m = /#\/p\/[^/]+\/([^/?#]+)/.exec(String(b.href || ''));
        const tab = m?.[1];
        if (!tab) continue;
        const cur = (tabBadges[tab] ??= { count: 0, tone: 'warn' });
        cur.count += 1;
        if (b.severity === 'blocked') cur.tone = 'bad';
        if (['script', 'outline', 'director', 'originals'].includes(tab)) {
          const storyBadge = (tabBadges.story ??= { count: 0, tone: 'warn' });
          storyBadge.count += 1;
          if (b.severity === 'blocked') storyBadge.tone = 'bad';
        }
      }
      return { ...describe(handle(input.projectId)), next: plan.next, summary: plan.summary, tabBadges };
    },
    getBoard(input) {
      const project = handle(input.projectId);
      const board = project.board(episodeOf(input));
      return {
        projectId: project.manifest.projectId, episode: board.episode, target: board.target,
        accepted: board.accepted ? revisionView(project, board.accepted) : null,
        revisions: board.revisions.map(summary)
      };
    },
    getRevision(input) {
      need(typeof input.revisionId === 'string' && input.revisionId, '缺少 revisionId');
      const project = handle(input.projectId);
      const mode = input.mode ?? 'full';
      const revContent = content.getRevisionContent(project, input.revisionId, null, {
        mode, shot: input.shot, shots: input.shots, range: input.range, assetNames: input.assetNames, includeChecks: input.includeChecks
      });
      if (input.kind && input.kind !== 'revision') need(revContent.kind === input.kind, '版本与内容类别不符');
      const result = mode === 'full'
        ? { ...revisionView(project, input.revisionId), ...revContent }
        : revContent;
      if (mode === 'full' && result.state === 'candidate' && ['storyboard', 'assets'].includes(result.kind)) {
        result.impact = analyzeContentImpact(project, result.kind, result.episode, result.value);
      }
      if (result.state === 'candidate' || result.state === 'accepted') {
        const next = content.getPlan(input).next;
        if (next?.kind === result.kind && next.episode === result.episode) result.next = next;
      }
      return result;
    },
    submitBoard(input, caller) {
      const project = handle(input.projectId);
      need(typeof input.content === 'string' && input.content.length, 'content 须为非空文本');
      need(Buffer.byteLength(input.content) <= 2 * 1024 * 1024, '分镜文本不能超过 2 MB');
      const row = project.submitBoard(episodeOf(input), Buffer.from(input.content, 'utf8'),
        optionalId(input.expectedBase, 'expectedBase'), { operationId: input.operationId ?? undefined, actor: caller?.actor ?? null });
      return revisionView(project, row.id);
    },
    approveBoard(input, caller) {
      if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', '只有作品的用户可以在工作台采纳分镜');
      const project = handle(input.projectId);
      need(typeof input.revisionId === 'string' && input.revisionId, '缺少 revisionId');
      const options = { operationId: input.operationId ?? undefined, actor: caller.actor };
      if (input.expectedCurrent !== undefined) options.expectedCurrent = optionalId(input.expectedCurrent, 'expectedCurrent');
      const row = project.approveBoard(input.revisionId, options);
      return revisionView(project, row.id);
    },
    // A narrow, audited delegation. Ordinary host calls still cannot approve via web routes.
    approveVersion(input, caller) {
      const verdict = input.verdict ?? 'approve';
      need(['approve', 'reject', 'clear'].includes(verdict), 'verdict 须为 approve、reject 或 clear');
      need(['media', 'content'].includes(input.type), 'type 须为 media / content');
      if (verdict === 'clear') need(input.type === 'media', '文字版本不支持 clear，请使用 reject 或提交新版本');
      need(typeof input.versionId === 'string' && input.versionId.trim().length > 0 && input.versionId.length <= 100, '缺少有效的 versionId');
      if (verdict === 'approve') {
        need(Object.hasOwn(input, 'expectedCurrent') && (input.expectedCurrent === null || (typeof input.expectedCurrent === 'string' && input.expectedCurrent.length > 0 && input.expectedCurrent.length <= 100)), 'expectedCurrent 必填：当前采纳版 ID 或 null');
      } else if (verdict === 'clear') {
        need(Object.hasOwn(input, 'expectedCurrent') && typeof input.expectedCurrent === 'string' && input.expectedCurrent.length > 0 && input.expectedCurrent.length <= 100, '取消采纳时 expectedCurrent 必填当前已采纳版 ID');
      }
      const actionLabel = verdict === 'reject' ? '退回此版本' : verdict === 'clear' ? '取消采纳此版本' : '采纳此版本';
      const delegated = delegatedCaller(caller, input, actionLabel);
      if (input.waiveChecks === true) {
        need(verdict === 'approve' && input.type === 'content' && handle(input.projectId).read(input.versionId).kind === 'storyboard',
          '只有采纳分镜时才能确认跳过这版的文字检查');
        if (input.planId != null) {
          need(typeof input.planId === 'string' && input.planId.trim(), '请指定待确认的制作单');
          // The accepted base can stay unchanged while a later repair candidate supersedes the card.
          const receipt = handle(input.projectId).media.measurement(input.versionId, 'director-waiver-v2');
          if (receipt?.operationId !== input.operationId || receipt?.planId !== input.planId) {
            const current = plans.planStatus({ projectId: input.projectId, planId: input.planId }, caller, { readOnly: true });
            if (current.plan.state !== 'running' || !current.status?.requiresDecision || !current.next?.requiresApproval ||
                current.next.revisionId !== input.versionId || current.next.expectedCurrent !== input.expectedCurrent)
              throw new ProjectError('CONFLICT', '分镜或制作单已更新。请读取最新制作单，让用户核对新稿后再决定。');
          }
        }
      }
      const note = verdict === 'reject'
        ? (typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 2000) : '用户对话退回：' + input.userConfirmation.trim().slice(0, 1980))
        : verdict === 'clear'
          ? '用户对话取消采纳：' + input.userConfirmation.trim().slice(0, 1980)
          : '用户对话确认：' + input.userConfirmation.trim();
      let out;
      if (input.type === 'media') {
        out = media.decideMedia({
          projectId: input.projectId, mediaId: input.versionId, verdict,
          ...(input.expectedCurrent !== undefined && { expectedCurrent: input.expectedCurrent }),
          note, operationId: input.operationId
        }, delegated);
      } else if (verdict === 'reject') {
        out = content.rejectRevision({ projectId: input.projectId, revisionId: input.versionId, note, operationId: input.operationId }, delegated);
      } else {
        const waiver = input.waiveChecks === true ? boardWaiver(input.versionId, input) : null;
        if (waiver && input.planId) waiver.planId = input.planId;
        out = approveAndClaim({ projectId: input.projectId, revisionId: input.versionId, expectedCurrent: input.expectedCurrent, note, operationId: input.operationId }, delegated, waiver);
        if (waiver) out.boardWaived = true;
      }
      try {
        const project = handle(input.projectId);
        const stage = verdict === 'reject' ? 'writing' : 'ready';
        recordCheckpoint(project, {
          ...(out.episode != null && { episode: out.episode }),
          stage, lastTool: 'approve_version',
          ...(input.type === 'media' ? { mediaId: input.versionId } : { revisionId: input.versionId }),
          summary: `${verdict === 'reject' ? '已退回' : verdict === 'clear' ? '已取消采纳' : '已采纳'} ${input.type === 'media' ? '素材' : '文稿'}（${input.versionId}）`
        }, caller);
      } catch {}
      runner.wake(true);
      return out;
    },
    approveRevision(input, caller) {
      const project = handle(input.projectId);
      const out = approveAndClaim(input, caller);
      runner.wake(true);
      return { ...revisionView(project, out.id), ...out };
    },
    rejectRevision(input, caller) {
      const out = content.rejectRevision(input, caller);
      runner.wake(true);
      return out;
    },
    getShotMedia: (input, caller) => media.getShotMedia(input, caller),
    ownAssetsAsk: input => media.ownAssetsAsk(handle(input.projectId)),
    markKickoffCardShown(input) {
      try {
        const project = handle(input.projectId);
        if (!project.policy('kickoff')?.cardShownAt) project.setPolicy('kickoff', { cardShownAt: new Date(now()).toISOString() }, 'host:card');
      } catch {}
    },
    // The choice a user makes for a shot that used up its attempts under a running plan; null when that is not the case.
    shotExhaustChoices(input, caller) {
      const project = handle(input.projectId);
      const episode = Number(input.episode);
      const plan = input.planId ? project.plans.plan(input.planId)
        : project.plans.plans().find(p => p.state === 'running' && ['shots', 'delivery'].includes(p.template) && p.spec?.episode === episode);
      if (!plan || plan.state !== 'running' || !['shots', 'delivery'].includes(plan.template) || plan.spec?.episode !== episode) return null;
      const view = plans.planStatus({ projectId: input.projectId, planId: plan.id }, caller, { readOnly: true });
      const shot = readStoryboard(project, episode, plan.id).shots.find(s => s.id === String(input.shot) || s.seq === Number(input.shot));
      if (!shot) return null;
      const stuck = [...(view.blockers ?? []), ...(view.status?.kind === 'blocked' ? [{ ...view.status, shot: view.status.shot ?? view.cursor?.id }] : [])]
        .find(b => ['needs_grant', 'quota_retake'].includes(b.reason) && b.shot === shot.id);
      if (!stuck) return null;
      const pid = project.manifest.projectId;
      const title = project.manifest.title;
      const where = `第 ${episode} 集第 ${shot.seq} 镜`;
      const slot = project.media.listSlot(shotSlot(episode, shot.id, 'video'));
      const best = selectBestDegradedCandidate(project, episode, shot, 'video', plan);
      const lastReview = slot.versions.length ? project.media.reviewsFor([slot.versions.at(-1).id]).at(-1) : null;
      const why = lastReview?.outcome === 'fail'
        ? Object.values(lastReview.checks ?? {}).filter(c => c?.conclusion === 'fail').map(c => String(c.evidence ?? '').slice(0, 120)).filter(Boolean).join('；') : '';
      const options = [];
      if (best?.media.state === 'candidate') options.push({
        label: `采纳第 ${best.media.number} 版（现有版本里审片最好）`,
        send: `我确认采纳《${title}》${where}视频第 ${best.media.number} 版（素材 ${best.media.id}）用于成片。请核对当前采纳版后调用 approve_version(projectId="${pid}", type="media", versionId="${best.media.id}") 代办采纳，然后继续制作单。`
      });
      options.push(stuck.reason === 'quota_retake'
        ? { label: '重拍额度加 1 次，再拍一版',
          send: `我确认把制作单「${plan.title}」的重拍额度提高到 ${(plan.spec.maxRetakes ?? 0) + 1} 次。请调用 production_plan(projectId="${pid}", planId="${plan.id}", action="confirm", controlAction="limits", maxRetakes=${(plan.spec.maxRetakes ?? 0) + 1})，再按上次审片意见重拍${where}。` }
        : { label: '再给这一镜 1 次机会',
          send: `我确认为《${title}》${where}再追加 1 次出片机会。请调用 production_plan(projectId="${pid}", planId="${plan.id}", action="confirm", controlAction="grant_shot", shot="${shot.id}", extra=1)，再按上次审片意见重拍。` });
      options.push({ label: '先改这一镜的分镜再拍',
        send: `《${title}》${where}先不重拍。请根据前几版审片未通过的原因修改这一镜的分镜和提示词并送审，我采纳后再拍。` });
      if (view.next && view.next.shot !== shot.id) options.push({ label: '先放着，继续拍其他镜头',
        send: `《${title}》${where}先放着，请继续制作单「${plan.title}」里的其他镜头，全部拍完后再回来处理它。` });
      return { projectId: pid, planId: plan.id, choiceCard: {
        title: `${where} · 出片次数已用完`,
        message: stuck.message + (slot.versions.length ? `。已有 ${slot.versions.length} 版` : '') + (why ? `；最近一版未通过：${why}` : ''),
        reason: view.next && view.next.shot !== shot.id ? '其他镜头不受影响，会继续按制作单推进。' : '这一镜需要你定一下怎么处理。',
        options } };
    },
    getEpisodeMedia: input => media.getEpisodeMedia(input),
    getMedia: (input, caller) => input?.scope === 'library' ? libraryForAgent(input) : media.getMedia(input, caller),
    storeSuppliedMedia: (input, caller) => media.storeSuppliedMedia(input, caller),
    exportAssetLibrary: input => media.exportAssetLibrary(input),
    getAssetMedia: input => media.getAssetMedia(input),
    confirmImage: (input, caller) => media.confirmImage(input, caller),
    prepareGeneration(input, caller, nextShot = null) {
      if(input.projectId && handle(input.projectId).manifest.mode==='edit')throw new ProjectError('INVALID','纯剪辑项目只使用本机素材，不生成或预留订单');
      if (input.use === 'next') {
        if (input.shot == null || input.episode == null || input.asset != null || input.assetsRevisionId != null)
          throw new ProjectError('INVALID','自动选择下一步须指定集和镜号。设定请指定实际用途。');
        const packet = media.getShotMedia({projectId:input.projectId,episode:input.episode,shot:input.shot,
          planId:input.planId,packet:true},caller);
        const target = packet.facts?.generation;
        if (!target || packet.activeOrders?.length || !['video','first_frame'].includes(target.use))
          return {...packet,reserved:false};
        if (input.repairMediaId != null && input.repairMediaId !== target.repairMediaId)
          throw new ProjectError('CONFLICT','返修目标已变化。请按当前候选核对，未预留。');
        if (target.use === 'first_frame' && (input.director || input.requestKey || input.override || input.usePrevizVideo != null))
          return {...packet,reserved:false};
        const out = this.prepareGeneration({...input,...target,shot:packet.shot.id},caller,packet);
        out.episode = packet.episode;
        out.storyboardRevision = packet.storyboardRevision;
        if (target.repairMediaId) out.repairMediaId = target.repairMediaId;
        if (input.includeDetails === true) out.packet = packet;
        return out;
      }
      const out = media.prepareGeneration(input, caller, nextShot);
      const project = handle(input.projectId);
      try {
        const capability = out.capability;
        const route = out.route?.route;
        const oneClick = Boolean(project.policy?.('planDefaults')?.oneClickAuto);
        const first = ['image', 'video'].includes(capability) && !project.media.listGenerations('').some(g => g.capability === capability);
        // No concrete model was chosen for this project: ask once before the first order, unless full-auto director is enabled.
        if (!oneClick && first && out.route?.ok && !input.override && route?.method === 'agent-mcp' && !route.capabilityId && !route.modelHint && !out.ownAssets) {
          const what = capability === 'video' ? '出片' : '出图';
          out.modelChoice = { capability, message: `这部作品还没有指定具体的${what}型号（当前只定了走 MCP ${route.server}）。下第一单之前先问用户一次：用 ${route.server} 的 discover_capabilities 列出可用的${what}型号，给出 2–4 个选项请用户选；用户选定后调用 manage_project(action="kickoff_apply", routing={${capability}:{method:"agent-mcp",server:"${route.server}",modelHint:"<所选型号>"}}, userConfirmation=用户原话) 记到作品，再重新 prepare_generation。用户明确说由你决定时，直接预留并在回报里写明实际型号。` };
        }
        // The first video order of a project: hand over the accepted reference files in one go while the user is here.
        if (first && capability === 'video' && out.route?.ok) {
          const handoff = prepareReferenceHandoff(project, caller);
          if (handoff) out.handoffPreflight = handoff;
        }
      } catch {}
      const shotId = out.shot?.id ?? null;
      const seq = out.shot?.seq ?? null;
      // A retry while an order is in flight must not rewind the resume point.
      if (!out.activeOrders?.length && !(input.operationId && project.media.hasOperation(input.operationId))) {
        recordCheckpoint(project, {
          episode: input.episode ?? null, planId: input.planId ?? null, shotId, seq, use: input.use ?? null,
          stage: 'prep', lastTool: 'prepare_generation',
          summary: seq ? `第 ${input.episode} 集 · 第 ${seq} 镜${input.use ? ' ' + input.use : ''}已准备生成` : `设定「${input.asset ?? ''}」已准备生成`
        }, caller);
      }
      if (input.autoReserve === true) {
        const blocked = (nextShot && (out.localRepairFirst || out.localRenderCall?.ready || out.activeOrders?.length)) ||
          !out.route?.ok || out.warningReview || out.gateRequired?.enforced || Boolean(out.waiting) || Boolean(out.ownAssets?.decisionCall) ||
          Boolean(out.modelChoice) || Boolean(out.handoffPreflight) ||
          Boolean(out.permission && !out.permission.confirmed) ||
          Boolean(out.previzDecision?.mode === 'recommended' && out.previzDecision.failedTakes &&
            (out.previzDecision.byPolicy || input.usePrevizVideo !== false));
        if (blocked) {
          out.reserved = false;
        } else {
          const opId = input.operationId || (out.permission?.confirmed ? out.permission.id : `auto-res-${now()}-${Math.random().toString(36).slice(2, 8)}`);
          try {
            const reserved = this.recordGeneration({
              projectId: input.projectId,
              action: 'reserve',
              preferenceKey: out.preferenceKey,
              director: input.director, requestKey: out.direction?.requestKey,
              usePrevizVideo: input.usePrevizVideo,
              episode: input.episode,
              shot: input.shot,
              use: input.use,
              asset: input.asset,
              repairMediaId: input.repairMediaId, repairMaskId: input.repairMaskId, repairFocus:input.repairFocus,
              assetsRevisionId: input.assetsRevisionId,
              override: input.override,
              autonomous: input.autonomous,
              planId: input.planId,
              operationId: opId
            }, caller);
            out.reserved = reserved.generation?.state === 'reserved' && !reserved.replayed;
            if (reserved.replayed) out.replayed = true;
            out.generationId = reserved.generation?.id ?? null;
            out.reservation = reserved;
            if (reserved.budget) out.budget = reserved.budget;
            if (out.reserved) out.next = '已预留。核对请求后只提交一次，异步任务立即登记，文件和任务号同时返回时可一起交回。';
            else if (out.replayed) out.next = '沿用原订单，按当前状态核对，勿重新下单。';
          } catch (error) {
            out.reserved = false;
            out.reserveError = {
              code: error.code || 'FAILED',
              message: error.message,
              ...(error.details && { details: error.details })
            };
          }
        }
      }
      return out;
    },
    requestDirectorAdvice(input, caller) {
      userOnly(caller);
      const project = handle(input.projectId);
      if (!runner.isAvailable(project).available) throw new ProjectError('CONFLICT', 'Cindy 未连接或未选作创作助手，可先用本地预览。');
      const result = advisor.request({ ...input, episode: episodeOf(input) });
      runner.wake(true);
      return result;
    },
    getDirectorAdvice(input, caller) {
      userOnly(caller);
      handle(input.projectId);
      return advisor.read(input);
    },
    dispatchMedia(input, caller) {
      userOnly(caller, '直接发给 Agent 生成素材');
      const prep = media.prepareGeneration(input, caller);
      const project = handle(input.projectId);
      const where = prep.shot ? `第 ${input.episode ?? 1} 集第 ${prep.shot.seq} 镜（镜头编号 ${prep.shot.id}）` : `设定「${prep.asset}」`;
      const verb = input.repairMediaId ? '按批注局部返修' : '生成';
      const title = `${project.manifest.title} · ${prep.shot ? `E${input.episode ?? 1}S${prep.shot.seq}` : prep.asset} ${verb}${prep.label}`;
      const promptText = (typeof input.text === 'string' && input.text.trim())
        ? input.text.trim().slice(0, 8000)
        : `使用 OpenBacklot 开放片场插件（projectId="${prep.projectId}"）。请为作品《${project.manifest.title}》${where}${verb}${prep.label}。${input.override ? `本次仅本次指定使用路由 ${JSON.stringify(input.override)}。` : ''}先调用 prepare_generation（projectId="${prep.projectId}", ${prep.shot ? `episode=${input.episode ?? 1}, shot="${prep.shot.id}"` : `asset="${prep.asset}"`}, use="${prep.use}"${input.repairMediaId ? `, repairMediaId="${input.repairMediaId}"` : ''}${input.repairMaskId ? `, repairMaskId=${JSON.stringify(input.repairMaskId)}` : ''}）查看提示词与参考素材，再按 record_generation → 生成 → attach_media 交回。${input.note ? '补充要求：' + String(input.note).trim() : ''}`;
      return { projectId: prep.projectId, ...runner.dispatchMedia({ projectId: prep.projectId, title, text: promptText }) };
    },
    dispatchDirectorNote(input, caller) {
      userOnly(caller, '直接发给 Agent 修改');
      const project = handle(input.projectId);
      const pid = project.manifest.projectId;
      if (project.manifest.mode === 'edit') {
        const note = typeof input.note === 'string' ? input.note.trim().slice(0, 2000) : '';
        need(Boolean(note), '请填写具体修改意见');
        const clip = Number.isInteger(Number(input.clip)) && Number(input.clip) >= 1 ? Number(input.clip) : null;
        const time = Number.isFinite(Number(input.time)) && Number(input.time) >= 0 ? Math.round(Number(input.time) * 1000) / 1000 : null;
        const sourceTime = Number.isFinite(Number(input.sourceTime)) && Number(input.sourceTime) >= 0 ? Math.round(Number(input.sourceTime) * 1000) / 1000 : null;
        const noteId = typeof input.noteId === 'string' && input.noteId.trim() ? input.noteId.trim().slice(0, 64) : null;
        const layer = input.layer && typeof input.layer === 'object' ? input.layer : null;
        const box = input.box && typeof input.box === 'object' ? input.box : null;
        const locParts = [
          clip != null ? `片段 #${clip}` : null,
          time != null ? `成片 ${time}s` : null,
          sourceTime != null ? `原片 ${sourceTime}s` : null,
          layer?.label ? `图层「${String(layer.label).slice(0, 80)}」(${layer.kind || 'layer'})` : (layer?.kind ? `图层(${layer.kind})` : null),
          box && Number.isFinite(box.x) ? `画面区域 x=${Math.round(box.x * 100)}% y=${Math.round(box.y * 100)}% w=${Math.round(box.w * 100)}% h=${Math.round(box.h * 100)}%` : null
        ].filter(Boolean);
        const targetLabel = locParts.join(' · ') || '当前时间线';
        const title = `${project.manifest.title} · ${clip != null ? `片段 #${clip}` : '画面批注'} 指着说`;
        const text = `使用 OpenBacklot 开放片场插件（projectId="${pid}"，纯剪辑作品《${project.manifest.title}》）。\n定位：${targetLabel}${noteId ? `\n批注编号：${noteId}` : ''}\n用户修改要求：${note}\n执行要求：先调用 compose_episode(projectId="${pid}", episode=1, action="edit", cutPlan={op:"read", brief:true}) 核对最新修订与未处理批注，再按定位执行精准剪辑/图层/字幕/修复修改（尊重已锁定片段与轨道）；完成后${noteId ? `调用 cutPlan={op:"note", action:"resolve", id:"${noteId}", summary:"简述改了什么"[, outputId:"若生成了试播或成片可附编号"]} 将修改结果挂回该批注供用户对比采纳或撤回，并` : ''}回报结果。`;
        try {
          return {
            projectId: pid,
            mode: 'edit',
            target: targetLabel,
            dispatched: true,
            ...runner.dispatchMedia({ projectId: pid, title, text })
          };
        } catch (err) {
          if (err?.code !== 'UNAVAILABLE') throw err;
          return {
            projectId: pid,
            mode: 'edit',
            target: targetLabel,
            dispatched: false,
            fallbackCopyText: text,
            message: '当前未检测到 Cindy 自动接单连接，已生成完整指令供直接发给对话中的 Agent。'
          };
        }
      }
      const ep = Number.isSafeInteger(Number(input.episode)) && Number(input.episode) >= 1 ? Number(input.episode) : 1;
      const seq = Number.isSafeInteger(Number(input.seq)) && Number(input.seq) >= 1 ? Number(input.seq) : null;
      const shotId = typeof input.shot === 'string' && input.shot.trim() ? input.shot.trim() : null;
      const asset = typeof input.asset === 'string' && input.asset.trim() ? input.asset.trim() : null;
      const action = ['retake_video', 'edit_dialogue', 'fix_shot', 'edit_story', 'custom'].includes(input.action) ? input.action : 'custom';
      const note = typeof input.note === 'string' ? input.note.trim().slice(0, 2000) : '';
      need(Boolean(note || action !== 'custom'), '请填写具体修改意见');
      const targetLabel = shotId || seq
        ? `第 ${ep} 集第 ${seq ?? shotId} 镜${shotId ? `（镜头编号 ${shotId}）` : ''}`
        : (asset ? `设定「${asset}」` : `第 ${ep} 集`);
      const actionGuide = {
        retake_video: `请针对${targetLabel}按导演意见重新拍摄一版视频：先用 get_media(projectId="${pid}", scope="shot", episode=${ep}, shot="${shotId ?? seq}", packet=true) 检查当前版本与分镜提示词；如提示词需微调先局部 edit_storyboard，再按 prepare_generation → record_generation → 生成 → attach_media → 盲审 流程交回新版本。`,
        edit_dialogue: `请修改${targetLabel}的台词并重新生成本机/指定配音：先用 get_content(projectId="${pid}", kind="storyboard", episode=${ep}, mode="slice", shot=${seq ?? `"${shotId}"`}) 读本镜，再局部 edit_storyboard 更新台词，并调用 compose_episode(action="voice") 重新配音。`,
        fix_shot: `请针对${targetLabel}局部修改分镜与提示词（勿重写整集）：先用 get_content(projectId="${pid}", kind="storyboard", episode=${ep}, mode="slice", shot=${seq ?? `"${shotId}"`}) 读取本镜，再用 edit_storyboard(patch) 提交修订并送审。`,
        edit_story: `请按导演意见修改第 ${ep} 集剧本/故事并同步核对分镜，修改完成后送审。`,
        custom: `请按导演意见处理${targetLabel}的修改，并按 OpenBacklot 工作流完成核验与送审。`
      }[action];
      const title = `${project.manifest.title} · ${seq ? `E${ep}S${seq}` : (asset || `E${ep}`)} 导演微调`;
      const text = `使用 OpenBacklot 开放片场插件（projectId="${pid}"，作品《${project.manifest.title}》）。\n定位：${targetLabel}\n导演意见：${note || '按上述要求重新制作一版'}\n执行要求：${actionGuide}`;
      try {
        return {
          projectId: pid,
          target: targetLabel,
          action,
          dispatched: true,
          ...runner.dispatchMedia({ projectId: pid, title, text })
        };
      } catch (err) {
        if (err?.code !== 'UNAVAILABLE') throw err;
        return {
          projectId: pid,
          target: targetLabel,
          action,
          dispatched: false,
          fallbackCopyText: text,
          message: '当前未检测到 Cindy 自动接单连接，已生成完整指令供直接发给对话中的 Agent。'
        };
      }
    },
    recordGeneration(input, caller) {
      if(input.projectId && handle(input.projectId).manifest.mode==='edit')throw new ProjectError('INVALID','纯剪辑项目只使用本机素材，不生成或预留订单');
      if (input.action === 'submitted' && input.generationId && input.operationId == null)
        input = {...input,operationId:'submitted:' + input.generationId};
      const out = media.recordGeneration(input, caller);
      if (out.generation?.jobId && ['submitted', 'unknown'].includes(input.action)) {
        const project = handle(input.projectId);
        Object.assign(out, generationWait(project, out.generation));
      }
      if (input.action === 'usage' || input.action === 'receipt' || out.replayed) return out;
      const project = handle(input.projectId);
      const g = out.generation;
      const parsed = g?.slot ? parseSlot(g.slot) : null;
      const ep = parsed?.episode ?? input.episode ?? null;
      const seq = g?.inputs?.seq ?? (Number.isSafeInteger(Number(input.shot)) ? Number(input.shot) : null);
      const shotId = parsed?.shotId ?? g?.inputs?.shotId ?? null;
      const use = parsed?.use ?? input.use ?? null;
      const stage = g?.state === 'released' ? 'prep' : g?.state;
      const label = seq ? `第 ${ep} 集 · 第 ${seq} 镜${use ? ' ' + use : ''}` : (parsed?.name ? `设定「${parsed.name}」` : '生成任务');
      const stateHint = { reserved: '已预留待下单', submitted: `已下单待查回（${g?.jobId ?? ''}）`, unknown: `结果未知待核对（${g?.jobId ?? '未记单号'}）`, failed: '生成失败待重试', released: '已释放预留' }[g?.state] ?? g?.state;
      recordCheckpoint(project, {
        episode: ep, planId: g?.inputs?.planId ?? input.planId ?? null, shotId, seq, use,
        stage, lastTool: 'record_generation', generationId: g?.id ?? null, jobId: g?.jobId ?? null,
        summary: `${label} ${stateHint}`
      }, caller);
      return out;
    },
    async attachMedia(input, caller) {
      const project = handle(input.projectId);
      const prior = input.generationId ? project.media.generation(input.generationId) : null;
      if (input.waitResult !== undefined) input = fromWaitResult(project, prior, input);
      const priorMedia = prior?.media;
      let posted;
      if (input.jobId !== undefined || input.submission !== undefined || input.reportedModel !== undefined) {
        const {projectId,generationId,jobId,reportedModel,submission} = input;
        if (!generationId || typeof jobId !== 'string' || !jobId.trim() ||
            [input.path,input.url,input.base64].filter(Boolean).length !== 1 ||
            input.localRepair || input.repairFromMediaId || input.webMotion || input.static25d || input.sliceGrid ||
            input.detach || input.buffer != null || (typeof input.use === 'string' && input.use.startsWith('previz')))
          throw new ProjectError('INVALID','同步交回须提供 generationId、实际 jobId 和一份结果文件，不能混用本地处理。');
        // Persist the real provider job before reading the file. Failed imports
        // can then resume without placing a new order.
        if (prior?.jobId && prior.jobId !== jobId)
          throw new ProjectError('CONFLICT','任务编号与已登记的订单不符，请核对原单。');
        if (prior?.reportedModel && reportedModel && prior.reportedModel !== reportedModel)
          throw new ProjectError('CONFLICT','回报型号与原订单不符，请核对原单。');
        if (prior?.jobId && ['unknown','succeeded'].includes(prior.state)) {
          // A late file can settle an unknown job, without rewinding it to "submitted".
          posted = {generation:{jobId}};
          if (submission !== undefined) {
            try { posted.submission = this.recordGeneration({projectId,generationId,action:'receipt',jobId,submission},caller).submission; }
            catch (error) { posted.submissionError = {code:error.code || 'FAILED',message:error.message}; }
          }
        } else posted = this.recordGeneration({projectId,generationId,action:'submitted',jobId,reportedModel,submission},caller);
      }
      if (input.generationId && input.operationId == null)
        input = {...input,operationId:'attach:' + input.generationId};
      let out;
      try {
        out = await media.attachMedia(input, caller);
      } catch (error) {
        if (!posted) throw error;
        throw new ProjectError(error.code || 'FAILED','原任务已登记，交回文件失败。只重试交回，勿重新下单。' + error.message,
          {generationId:input.generationId,jobId:input.jobId,submissionError:posted.submissionError,
            preparation:{owner:'agent',tool:'attach_media',message:'修正结果文件后按原 generationId 交回，勿重提。',
              args:{projectId:input.projectId,generationId:input.generationId}}});
      }
      if (posted) {
        out.jobId = posted.generation.jobId;
        if (posted.submission) out.submission = posted.submission;
        if (posted.submissionError) out.submissionError = posted.submissionError;
      }
      const m = out.media ?? null;
      const parsed = m?.slot ? parseSlot(m.slot) : null;
      const ep = parsed?.episode ?? out.episode ?? input.episode ?? null;
      const seq = m?.inputs?.seq ?? (Number.isSafeInteger(Number(input.shot)) ? Number(input.shot) : null);
      const shotId = parsed?.shotId ?? out.shot ?? m?.inputs?.shotId ?? null;
      const use = parsed?.use ?? input.use ?? null;
      if (priorMedia && priorMedia === m?.id) {
        out.replayed = true;
        out.duplicate = true;
        out.next = '该订单已交回，复用已有素材。';
      } else recordCheckpoint(project, {
        episode: ep, planId: m?.inputs?.planId ?? input.planId ?? null, shotId, seq, use,
        stage: 'review', lastTool: 'attach_media', mediaId: m?.id ?? null, generationId: input.generationId ?? null,
        summary: seq ? `第 ${ep} 集 · 第 ${seq} 镜${use ? ' ' + use : ''}已交回待审片` : `素材已交回（${m?.id ?? ''}）`
      }, caller);
      if ((input.inspect === true || input.dispatchPerception === true) && !input.detach && m?.id) {
        try {
          const seqBeforeInspect = project.latestEventSeq();
          out.inspection = await delivery.inspectReviewMedia({
            projectId: input.projectId,
            mediaId: m.id,
            ...(input.dispatchPerception === true ? { dispatchPerception:true } : { evidence:'blind' }),
            ...(input.frames != null && { frames: input.frames }),
            ...(input.frameCount != null && { frameCount: input.frameCount }),
            ...(input.denseFrames != null && { denseFrames: input.denseFrames }),
            ...(input.transcribe != null && { transcribe: input.transcribe }),
            ...(input.transcriptText != null && { transcriptText: input.transcriptText }),
            ...(input.includeRubric != null && { includeRubric: input.includeRubric }),
            ...(input.includeGuidelines != null && { includeGuidelines: input.includeGuidelines })
          });
          if (out.inspection.shortCircuit === true
              && Array.isArray(out.inspection.blockingFindings)
              && out.inspection.blockingFindings.length > 0
              && m.state === 'candidate'
              && project.policy?.('planDefaults')?.machineAutoFail !== false
              && !project.media.reviewsFor([m.id]).length) {
            const reasons = out.inspection.blockingFindings.map(f => `[${f.id}] ${f.message || f.title || '严重画面硬伤'}`);
            const evidence = reasons.join('；').slice(0, 220);
            const autoRev = project.media.addReview(m.id, {
              reviewer: 'machine:l1-short-circuit',
              method: 'machine-l1-short-circuit',
              checks: { visual: { conclusion: 'fail', evidence } },
              findings: out.inspection.blockingFindings,
              outcome: 'fail',
              reasons,
              note: 'L1 机器质检检出严重画面硬伤（黑场/高频闪烁撕裂），零 Token 自动判退，跳过盲审直接进入返修。'
            });
            out.machineAutoFailed = true;
            out.review = autoRev;
            out.next = 'L1 机器质检已自动判退（' + reasons.join('；') + '），已跳过盲审轮次节省 Token，请直接按失败原因返修。';
          } else if (!out.inspection.perception?.jobKey && input.frames == null && input.frameCount == null && !input.denseFrames && !input.transcribe) {
            try {
              const handoffPath = saveReviewHandoff(project, out.inspection, seqBeforeInspect);
              if (handoffPath) out.reviewHandoffFile = handoffPath;
            } catch { /* Optional cache; the inline receipt remains usable. */ }
          }
        } catch (error) {
          out.inspectionError = { code: error.code || 'FAILED', message: error.message };
        }
      }
      return out;
    },
    registerExternalEdits: input => media.registerExternalEdits(input),
    unpackMediaZip: (input, caller) => media.unpackMediaZip(input, caller),
    getZipStageFile: input => media.getZipStageFile(input),
    commitMediaZip: (input, caller) => media.commitMediaZip(input, caller),
    decideMedia: (input, caller) => media.decideMedia(input, caller),
    settleGeneration: (input, caller) => media.settleGeneration(input, caller),
    grantShot: (input, caller) => media.grantShot(input, caller),
    addNote: (input, caller) => media.addNote(input, caller),
    resolveNote: (input, caller) => media.resolveNote(input, caller),
    listNotes: input => media.listNotes(input),
    noteOverlayFile: input => media.noteOverlayFile(input),
    setUsableRanges: (input, caller) => media.setUsableRanges(input, caller),
    mediaFile: input => media.mediaFile(input),
    uiCommand: ui.uiCommand,
    uiAck: ui.uiAck,
    uiBind: ui.uiBind,
    workbenchUi(input, caller) {
      const actionMap = { review: 'show_review', compare: 'show_compare', focus: 'focus' };
      const mapped = actionMap[input.action] ?? input.action;
      need(['show_review', 'show_compare', 'focus'].includes(mapped), 'action 须为 review / compare / focus');
      return ui.uiCommand({ ...input, action: mapped }, caller);
    },
    listMediaTools: () => delivery.listMediaTools(),
    localVoices: input => delivery.localVoices(input),
    auditionLocalVoice: input => delivery.auditionLocalVoice(input),
    async inspectReviewMedia(input,caller) {
      if (input.evidence !== 'reuse') return delivery.inspectReviewMedia(input);
      const {projectId,mediaId,compareMediaId,window} = input;
      need(mediaId && compareMediaId && Array.isArray(window) && window.length === 2 &&
        !input.dispatchPerception && !input.transcribe && !input.denseFrames && input.denseStart == null &&
        input.crop == null && input.frames == null && input.frameCount == null,
        '复用核对仅按当前推荐的时间段在本地抽帧');
      const project = handle(projectId);
      const current = project.media.getMedia(compareMediaId);
      const slot = parseSlot(current.slot);
      need(slot?.scope === 'shot' && slot.use === 'video', '复用核对仅用于镜头视频');
      const check = () => {
        const packet = media.getShotMedia({projectId,episode:slot.episode,shot:slot.shotId,
          planId:current.inputs?.planId,packet:true},caller,false);
        const match = packet.reusable?.[0];
        if (packet.facts?.reuseTarget !== compareMediaId || match?.mediaId !== mediaId ||
            match.start !== window[0] || match.end !== window[1])
          throw new ProjectError('CONFLICT','复用片段或返修目标已变化，请重新读取本镜资料');
        return packet;
      };
      check();
      const donor = project.media.getMedia(mediaId);
      const guards = await Promise.all([guardSource(project,donor),guardSource(project,current)]);
      const result = await delivery.inspectReviewMedia({projectId,mediaId,window,evidence:'reuse'});
      const duration = project.media.reviewsFor([current.id]).at(-1)?.footage?.duration;
      const key = createHash('sha256').update(JSON.stringify(['joins-v1',current.digest,donor.digest,window,duration])).digest('hex');
      const sheet = '.openbacklot/cache/joins/'+key+'.png';
      const preview = path.join(project.root,sheet);
      const cached = project.media.measurement(key,'joins-v1');
      const hit = cached && fs.existsSync(preview);
      const {png,...comparison} = hit ? cached : await compareReplacement(
        project.media.mediaPath(current.id),project.media.mediaPath(donor.id),window,duration);
      for (const verify of guards) verify();
      const packet = check();
      if (png) {
        project.writeDerived(sheet,png);
        if (!comparison.joins.some(j=>j.unknown)) project.media.saveMeasurement(key,'joins-v1',comparison);
      }
      return {...result,match:packet.reusable[0],target:packet.facts.actionGap.target,
        comparison:{basis:'同时间段替换预览',...comparison,...((png || hit) && {preview})}};
    },
    frameFile: input => delivery.frameFile(input),
    inlinePreviewFile: input => delivery.inlinePreviewFile(input),
    async recordReview(input, caller) {
      if (input.reviewId != null) {
        if (input.checks != null || input.baseReviewId != null || input.mediaId != null)
          throw new ProjectError('INVALID', '补录用量只需 reviewId 和 tokenReceipt');
        return { projectId: input.projectId, reviewUsage: handle(input.projectId).media.reportReviewUsage(input.reviewId, input.tokenReceipt) };
      }
      const result = await delivery.recordReview(input, caller);
      if (result.replayed) return result;
      try {
        const project = handle(input.projectId);
        const m = result.media ?? null;
        if (m && (result.review?.outcome === 'pass' || result.review?.outcome === 'fail')) {
          recordWorkspaceModelOutcomeFromMedia(project, m, result.review.outcome === 'pass');
        }
        const parsed = m?.slot ? parseSlot(m.slot) : null;
        const ep = parsed?.episode ?? input.episode ?? null;
        const seq = m?.inputs?.seq ?? null;
        recordCheckpoint(project, {
          episode: ep, planId: m?.inputs?.planId ?? input.planId ?? null,
          shotId: parsed?.shotId ?? null, seq, use: parsed?.use ?? input.use ?? null,
          stage: result.review?.outcome === 'fail' ? 'blocked' : 'review',
          lastTool: 'record_review', mediaId: m?.id ?? input.mediaId ?? null,
          summary: seq ? `第 ${ep} 集 · 第 ${seq} 镜审片：${result.review?.outcome ?? 'recorded'}` : `素材审片：${result.review?.outcome ?? 'recorded'}`
        }, caller);
      } catch {}
      if (!result.repair) {
        const autoNext = input.returnNext == null && caller?.actor === 'agent:cindy' &&
          result.review?.outcome === 'pass' && result.media?.inputs?.planId;
        if ((input.returnNext === true || autoNext) && !result.askUser && !result.decisionCall) {
          try {
            const project = handle(input.projectId);
            const m = result.media ?? null;
            const parsed = m?.slot ? parseSlot(m.slot) : null;
            const ep = parsed?.episode ?? input.episode ?? null;
            const planId = m?.inputs?.planId ?? input.planId ?? null;
            if (planId) {
              const view = plans.planStatus({ projectId: input.projectId, planId }, caller, { readOnly: true });
              // The step list includes parked shots. Only the live cursor may
              // suggest a reservation, and only the chat runner owns this step.
              const next = view.next;
              const chatReady = view.plan?.state === 'running' && view.plan.spec?.runnerMode === 'chat' &&
                !view.runner?.enabled && !view.status?.requiresDecision && !view.blockers?.length &&
                !['blocked','waiting_author','waiting_host','needs_grant','waiting_config'].includes(view.status?.kind) &&
                result.review?.outcome === 'pass' && m?.inputs?.planId === planId &&
                !next?.manualMode && !next?.needsPreviz && !next?.sampleNote;
              const activeStep = chatReady && next?.action === 'generate' && next.shot &&
                ['video','first_frame','last_frame'].includes(next.use) && !next.feedback && !next.repairMediaId
                ? { id: next.shot, seq: next.seq, shot: next.shot, use: next.use, state: 'ready' } : null;
              result.nextStep = {
                planId,
                episode: view.plan?.spec?.episode ?? ep,
                ...(chatReady && next?.action === 'compose' && { compose: true }),
                planState: view.plan?.state ?? null,
                ...(view.status?.kind && { status: view.status.kind }),
                ...(view.cursor && { cursor: view.cursor }),
                ...(activeStep && { step: activeStep })
              };
            } else if (ep != null) {
              const epMedia = media.getEpisodeMedia({ projectId: input.projectId, episode: ep });
              const pendingShot = (epMedia.shots ?? []).find(s => !currentVideo(s));
              if (pendingShot) {
                result.nextStep = {
                  episode: ep,
                  nextShot: {
                    seq: pendingShot.seq,
                    id: pendingShot.id,
                    use: 'next'
                  }
                };
              }
            }
          } catch {}
        }
        return result;
      }
      // The just-recorded evidence is already in the ledger. Resolve the same
      // guarded local proposal as a resume call, without scanning or reserving.
      if (result.repair.use === 'video' && !result.repair.planId && !input.planId) {
        try {
          const {projectId,episode,shot}=result.repair;
          const packet=media.getShotMedia({projectId,episode,shot,packet:true},caller,false);
          if (packet.facts?.lastVideoReview?.reviewId === result.review.id) {
            result.availableActions = packet.facts.availableActions;
            result.remainingAttempts = packet.facts.remaining;
          }
          if (packet.activeOrders?.length) {
            result.activeOrders=packet.activeOrders;
          } else if (packet.facts?.actionGap && packet.facts.lastVideoReview?.mediaId === result.media.id) {
            result.actionGap=packet.facts.actionGap;
            result.guidance=packet.guidance;
            if (packet.reusable?.length) result.reusable=packet.reusable;
            delete result.localRepairHint;
            delete result.salvageCall;
            delete result.salvagePlan;
            delete result.next;
            return result;
          } else if (packet.splicePreview || packet.trimPreview) {
            if (packet.splicePreview) result.splicePreview=packet.splicePreview;
            if (packet.trimPreview) result.trimPreview=packet.trimPreview;
            result.guidance=packet.guidance;
          } else if (packet.reusable?.length) {
            result.reusable=packet.reusable;
            result.guidance=packet.guidance;
          }
          if (packet.splicePreview || packet.trimPreview || packet.reusable?.length || result.activeOrders) {
            // Do not simultaneously suggest an unverified keyword-based cut.
            delete result.salvageCall;
            delete result.salvagePlan;
            delete result.minimalRepairPatch;
            result.next=result.guidance?.message ?? '先核对本镜已有订单，勿重复提交。';
            result.localRepairHint={mediaId:result.media.id,suggestion:result.next};
          }
        } catch (error) { result.preparationError={code:error.code || 'FAILED',message:error.message}; }
        return result;
      }
      try {
        const prep = media.prepareGeneration(result.repair, caller);
        const p = prep.permission;
        if (p && !p.confirmed && (!prep.waiting || prep.waiting.reason === 'waiting_config')) {
          result.decisionCall = { tool: 'complete_task', args: { ...p.address, action: 'confirm_image' } };
          result.next = '返修提示词和参考图已准备好。现在调用 decisionCall 在本对话展示返修按钮，等待本次授权。';
        }
      } catch (error) { result.preparationError = { code: error.code || 'FAILED', message: error.message }; }
      return result;
    },
    synthesizeVoice: (input, caller) => delivery.synthesizeVoice(input, caller),
    localScore: input => scores.run(input),
    scoreFile: input => scores.file(input),
    editFile: input=>edits.file(input),
    editMotionFrames: input=>edits.motionFrames(input),
    editFilmstrip: input=>edits.filmstrip(input),
    uploadEdit: (input,caller,upload)=>edits.edit(input,caller,upload),
    async composeEpisode(input, caller) {
      if (input?.action === 'publish') return publisher.run(input, caller);
      if (input?.publish != null) throw new ProjectError('INVALID', '多平台发布请指定 action=publish');
      if(input.action==='edit'&&input.cutPlan?.op==='delegate'){
        if(caller?.reviewOnly)throw new ProjectError('FORBIDDEN','审片会话不能派发剪辑任务');
        const {brief,id,waitMs,cancel}=input.cutPlan;
        return id==null?runner.delegateWork({projectId:input.projectId,episode:episodeOf(input),brief})
          :runner.delegateStatus({projectId:input.projectId,id,waitMs,cancel:cancel===true});
      }
      if(input.action==='edit'){
        const result=await edits.edit(input,caller);
        if(input.instruction && !caller?.reviewOnly && !input.cutPlan?.planOnly &&
            ['import','patch','motion','speech_edit','polish','intent','adopt'].includes(input.cutPlan?.op)){
          const p=handle(input.projectId);
          routing.editLearning.capture(p,input.instruction,'request',input.revision);
          result.learning=routing.editLearning.read(p);
        }
        return result;
      }
      if(input.projectId && handle(input.projectId).manifest.mode==='edit')
        throw new ProjectError('INVALID','纯剪辑项目请使用 compose_episode(action=edit)');
      if (input?.action==='viewer_cut' && input.audience?.mode==='craft_report')
        return {projectId:input.projectId,craftReport:trialReport(handle(input.projectId),input.episode)};
      if (input?.action === 'viewer_cut') return delivery.viewerCut(input, job => media.repairLocal(job,caller));
      if (input?.audience != null) throw new ProjectError('INVALID','盲看剪辑请指定 action=viewer_cut');
      if (input?.action === 'avatar') return avatars.run(input, caller);
      if (input?.avatar != null) throw new ProjectError('INVALID','数字人请指定 action=avatar');
      if (input?.action === 'oral_cut') return oralEditor.run(input, caller);
      if (input?.oral != null) throw new ProjectError('INVALID', '口播精剪请指定 action=oral_cut');
      if (input?.action === 'score') return scores.run({ ...input.score, projectId: input.projectId, episode: input.episode, operationId: input.operationId });
      if (input?.score != null) throw new ProjectError('INVALID', '本地配乐请指定 action=score');
      if (input?.action === 'status' || input?.action === 'delivery') return this.getDelivery(input);
      if (input?.action === 'verify') return delivery.verifyDelivery(input, caller);
      if (input?.action === 'voice') return this.synthesizeVoice(input, caller);
      if (input?.action === 'plan_cut') return delivery.planCut(input, caller);
      if (input?.action === 'save_cut_plan') return delivery.saveCutPlan(input, caller);
      const out = await delivery.composeEpisode(input, caller);
      try {
        const project = handle(input.projectId);
        recordCheckpoint(project, {
          episode: input.episode, planId: input.planId ?? null, stage: 'compose', lastTool: 'compose_episode',
          mediaId: out.media?.id ?? null,
          summary: `第 ${input.episode} 集 · 合成${out.render?.state ?? 'done'}`
        }, caller);
        autoSweepProjectStorage(project);
      } catch {}
      return out;
    },
    verifyDelivery: (input, caller) => delivery.verifyDelivery(input, caller),
    listPublishPlatforms: input => publisher.listPlatforms(input ?? {}),
    getPublishStatus: input => publisher.status(input),
    getPublishMatrix: input => publisher.matrix(input),
    preparePublishPack: (input, caller) => publisher.preparePack(input, caller),
    regeneratePublishCover: (input, caller) => publisher.regenerateCover(input, caller),
    deletePublishPack: (input, caller) => publisher.deletePack(input, caller),
    stagePublishPack: input => publisher.stageUpload(input),
    unstagePublishPack: input => publisher.unstageUpload(input),
    reservePublish: (input, caller) => publisher.reserve(input, caller),
    recordPublish: (input, caller) => publisher.record(input, caller),
    publishPackFile: input => publisher.packFile(input),
    publishPackDirPath: input => publisher.packDirPath(input),
    publishBridgeDescriptor: input => publisher.packBridgeDescriptor(input),
    cancelRender: (input, caller) => delivery.cancelRender(input, caller),
    getDelivery(input) {
      const out = delivery.getDelivery(input);
      if (input?.exportNle) {
        return delivery.exportNle({ projectId: input.projectId, episode: input.episode, format: input.exportNle, mode: input.mode ?? 'preview' })
          .then(pkg => ({ ...out, nleExport: { format: pkg.format, filename: pkg.filename, savedPath: pkg.savedPath, shotCount: pkg.shotCount } }));
      }
      return out;
    },
    exportNle: input => delivery.exportNle(input),
    getCutPlan: input => delivery.getCutPlan(input),
    planCut: (input, caller) => delivery.planCut(input, caller),
    saveCutPlan: (input, caller) => delivery.saveCutPlan(input, caller),
    patchDeliverySubtitles: (input, caller) => delivery.patchDeliverySubtitles(input, caller),
    async handoffDeliveryToStudio(input, caller) {
      userOnly(caller, '发送到视频 Studio 精剪');
      const project = handle(input.projectId);
      const ep = Number(input.episode);
      need(Number.isInteger(ep) && ep >= 1, '集数须为正整数');
      const requestedScope = input.scope === 'shots' ? 'shots' : 'final';
      const deliv = delivery.getDelivery({ projectId: project.manifest.projectId, episode: ep });
      const files = [];
      let actualScope = requestedScope;
      let burnCaptions = false;

      const pickDeliveryVersion = () => {
        const all = [
          ...(deliv.slots?.final?.versions ?? []).map(v => ({ mode: 'final', slot: deliv.slots.final, v })),
          ...(deliv.slots?.preview?.versions ?? []).map(v => ({ mode: 'preview', slot: deliv.slots.preview, v })),
          ...(deliv.slots?.trial?.versions ?? []).map(v => ({ mode: 'trial', slot: deliv.slots.trial, v }))
        ];
        if (input.mediaId) {
          const hit = all.find(x => x.v.id === input.mediaId);
          need(hit, '找不到指定的成片版本', 'NOT_FOUND');
          return hit;
        }
        const acceptedFinal = (deliv.slots?.final?.versions ?? []).find(v => v.id === deliv.slots.final.accepted);
        if (acceptedFinal) return { mode: 'final', slot: deliv.slots.final, v: acceptedFinal };
        const latestFinal = (deliv.slots?.final?.versions ?? []).at(-1);
        if (latestFinal) return { mode: 'final', slot: deliv.slots.final, v: latestFinal };
        const latestPreview = (deliv.slots?.preview?.versions ?? []).at(-1);
        if (latestPreview) return { mode: 'preview', slot: deliv.slots.preview, v: latestPreview };
        const latestTrial = (deliv.slots?.trial?.versions ?? []).at(-1);
        if (latestTrial) return { mode: 'trial', slot: deliv.slots.trial, v: latestTrial };
        return null;
      };

      const picked = pickDeliveryVersion();
      if (requestedScope === 'final' && picked) {
        const mf = media.mediaFile({ projectId: project.manifest.projectId, mediaId: picked.v.id });
        files.push({ path: mf.path, name: path.basename(picked.v.file || mf.path) });
        const srtPath = mf.path.replace(/\.mp4$/i, '.srt');
        if (fs.existsSync(srtPath) && fs.statSync(srtPath).isFile()) {
          files.push({ path: srtPath, name: path.basename(srtPath) });
        }
        burnCaptions = false;
      } else {
        actualScope = 'shots';
        let epMedia = null;
        try { epMedia = media.getEpisodeMedia({ projectId: project.manifest.projectId, episode: ep }, false); } catch {}
        const shots = epMedia?.shots ?? [];
        for (const s of shots) {
          const vSlot = s.uses?.video;
          const imgSlot = s.uses?.first_frame;
          const chosen = (vSlot?.versions ?? []).find(v => v.id === vSlot.accepted)
            ?? (vSlot?.versions ?? []).at(-1)
            ?? (imgSlot?.versions ?? []).find(v => v.id === imgSlot.accepted)
            ?? (imgSlot?.versions ?? []).at(-1);
          if (!chosen) continue;
          try {
            const mf = media.mediaFile({ projectId: project.manifest.projectId, mediaId: chosen.id });
            const ext = path.extname(mf.path) || '.mp4';
            files.push({ path: mf.path, name: `第${String(s.seq).padStart(2, '0')}镜-${path.basename(chosen.file || (chosen.id + ext))}` });
          } catch {}
        }
        if (picked) {
          try {
            const mf = media.mediaFile({ projectId: project.manifest.projectId, mediaId: picked.v.id });
            const srtPath = mf.path.replace(/\.mp4$/i, '.srt');
            if (fs.existsSync(srtPath) && fs.statSync(srtPath).isFile()) {
              files.push({ path: srtPath, name: path.basename(srtPath) });
            }
          } catch {}
        }
        burnCaptions = true;
      }

      need(files.length > 0, '本集还没有可用的成片或镜头素材，请先合成成片或生成镜头视频');
      const scopeLabel = actualScope === 'shots' ? '分镜精剪' : '成片精剪';
      const studioTitle = (typeof input.title === 'string' && input.title.trim())
        ? input.title.trim().slice(0, 80)
        : `${project.manifest.title} · 第 ${ep} 集${scopeLabel}`;
      const created = store.createProject({ title: studioTitle, mode: 'edit' });
      const sourceDrama = {
        projectId: project.manifest.projectId,
        title: project.manifest.title,
        episode: ep,
        scope: actualScope,
        ...(picked && actualScope === 'final' ? { mediaId: picked.v.id, mode: picked.mode, versionNumber: picked.v.number } : {})
      };
      try {
        const imported = await edits.importLocalFiles({
          projectId: created.projectId,
          files,
          sourceDrama,
          burnCaptions
        });
        return {
          projectId: created.projectId,
          title: created.title,
          url: '#/studio/' + created.projectId,
          importedCount: imported.importedCount,
          scope: actualScope,
          sourceDrama
        };
      } catch (err) {
        try { store.deleteProject({ projectId: created.projectId, mode: 'trash', confirmTitle: created.title }); } catch {}
        throw err;
      }
    },
    renderWebMotion: (input, caller) => media.renderWebMotion(input, caller),
    repairLocal: (input, caller) => media.repairLocal(input, caller),
    filmstripInfo: input => delivery.filmstripInfo(input),
    filmstripFile: input => delivery.filmstripFile(input),
    getContent(input) {
      if (input.kind === 'revision' || input.revisionId) return this.getRevision(input);
      if (input.kind === 'board') return this.getBoard(input);
      return content.getContent(input);
    },
    saveContent(input, caller) {
      if (input.kind === 'trial') {
        const out = content.submitTrial(input, caller);
        if (!out.replayed) recordCheckpoint(handle(input.projectId), { episode: 1, stage: 'writing',
          lastTool: 'save_content', revisionId: out.id, summary: '第 1 集单镜试拍的四份草稿已保存' }, caller);
        return out;
      }
      if (input.kind === 'board') return this.submitBoard(input, caller);
      // 增量写入：支持设定单条/批量 patch、剧本段落 replacements、大纲/导演/调度/剧情状态字段 merge patch，
      // 不必为局部改动重吐整份内容。
      const noBody = input.value == null && input.text == null;
      const singleAsset = input.kind === 'assets' && noBody;
      const objectPatch = ['outline', 'director', 'blocking', 'story_state'].includes(input.kind) && noBody && input.patch;
      const episodePatch = input.kind === 'episode' && noBody && Array.isArray(input.replacements);
      const out = objectPatch ? content.patchObjectContent(input, caller)
        : episodePatch ? content.patchEpisode(input, caller)
        : singleAsset && Array.isArray(input.patches) ? content.patchAssets(input, caller)
        : singleAsset && input.patch ? content.updateAsset(input, caller)
        : singleAsset && input.asset ? content.createAsset(input, caller)
        : content.submitContent(input, caller);
      try {
        recordCheckpoint(handle(input.projectId), {
          episode: out.episode ?? null, stage: out.autoApproved ? 'ready' : 'review',
          lastTool: 'save_content', revisionId: out.id,
          summary: `${KIND_LABEL[out.kind] || out.kind}${out.episode ? ` 第 ${out.episode} 集` : ''}已保存${out.autoApproved ? '并生效' : '待审核'}`
        }, caller);
      } catch {}
      return out;
    },
    editStoryboard(input, caller) {
      const action = input.action ?? 'patch';
      const fn = { patch: 'updateShot', batch_patch: 'batchPatchShots', batch: 'batchStoryboardOps', prompt: 'setShotPrompts', expression: 'setShotExpression', create: 'createShots', delete: 'deleteShot', reorder: 'reorderShots' }[action];
      need(fn, 'action 须为 patch / batch_patch / batch / prompt / expression / create / delete / reorder');
      const out = content[fn](input, caller);
      try {
        recordCheckpoint(handle(input.projectId), {
          episode: out.episode ?? input.episode ?? null,
          seq: Number.isSafeInteger(Number(input.seq)) ? Number(input.seq) : null,
          stage: 'writing', lastTool: 'edit_storyboard', revisionId: out.id,
          summary: `第 ${out.episode ?? input.episode ?? ''} 集分镜局部修订（${action}）`
        }, caller);
      } catch {}
      return out;
    },
    submitContent: (input, caller) => content.submitContent(input, caller),
    syncStoryboardTags(input, caller) {
      userOnly(caller, '自动补齐分镜图号');
      const project = handle(input.projectId);
      const ep = Number(input.episode);
      need(Number.isSafeInteger(ep) && ep >= 1, 'episode 须为正整数');
      const seq = input.seq != null ? Number(input.seq) : null;
      if (seq != null) need(Number.isSafeInteger(seq) && seq >= 1, 'seq 须为正整数');
      const revisionId = typeof input.revisionId === 'string' && input.revisionId.trim() ? input.revisionId.trim() : null;
      const details = {};
      const updated = content.syncStoryboardTags(project, { episode: ep, seq, revisionId, actor: caller.actor, force: true, approve: true, details });
      const syncedShots = updated.flatMap(u => u.seqs ?? []);
      return {
        projectId: project.manifest.projectId,
        episode: ep,
        revisionId: details.revisionId ?? revisionId,
        updated,
        syncedShots,
        reason: details.reason ?? null,
        message: details.message ?? null
      };
    },
    originals(input, caller) {
      const action = input.action ?? (input.name && (input.text != null || input.base64 != null) ? 'import' : 'list');
      if (action === 'list') return content.listOriginals(input);
      if (action === 'import') return content.importOriginal(input, caller);
      throw new ProjectError('INVALID', 'action 须为 list 或 import');
    },
    listOriginals: input => content.listOriginals(input),
    importOriginal: (input, caller) => content.importOriginal(input, caller),
    getPlan: projectPlan,
    proposePlan: (input, caller) => plans.proposePlan(input, caller),
    planStatus(input, caller) {
      const result = plans.planStatus(input, caller);
      if (result.plans) result.plans.forEach(view => runner.describe(view, input.projectId));
      else runner.describe(result, input.projectId);
      return result;
    },
    controlPlan: runner.control,
    async pollRunner(input = {}) {
      const snapshot = () => {
        const available = new Set(workspace.projects().map(p => p.id));
        return [
          ...runner.poll(input).commands,
          ...advisor.poll().filter(c => available.has(c.projectId)),
          ...routing.feedback.poll().filter(c => available.has(c.projectId)),
          ...routing.perception.poll().filter(c => available.has(c.projectId))
        ];
      };
      let commands = snapshot();
      const waitMs = Math.min(Math.max(0, Number(input?.waitMs) || 0), 10000);
      if (waitMs > 0) {
        const hasDispatch = commands.some(c => c.phase !== 'watch');
        if (!hasDispatch && (input.knownEpoch == null || input.knownEpoch === runner.epoch())) {
          await runner.waitForChange(waitMs);
          commands = snapshot();
        }
      }
      return input?.source === 'worker' ? { commands, epoch: runner.epoch() } : { commands };
    },
    // Which Cindy conversation is working on a project; a plan run "in the conversation" reminds that one.
    noteRunnerSession(input = {}) {
      if (workspace.projects().some(p => p.id === input.projectId)) runner.noteSession(input.projectId, input.sessionId);
      return { ok: true };
    },
    delegateGate(input = {}) {
      if (!workspace.projects().some(p => p.id === input.projectId)) return { enforce: false, available: false, active: null };
      return runner.delegateGate(input.projectId);
    },
    noteActivity(projectId) { if (typeof projectId === 'string') runner.touch(projectId); },
    ackRunner(input) {
      let res = null;
      if (input.kind === 'director') {
        if (workspace.projects().some(p => p.id === input.projectId)) res = advisor.ack(input);
      } else if (input.kind === 'perception') {
        if (workspace.projects().some(p => p.id === input.projectId)) res = routing.perception.ack(input, handle(input.projectId));
      } else if (input.kind !== 'feedback') {
        res = runner.ack(input);
      } else if (workspace.projects().some(p => p.id === input.projectId)) {
        res = routing.feedback.ack(input, handle(input.projectId));
      }
      return { ok: true, ...(res?.next && { next: res.next }) };
    },
    reportAgentModels(input = {}) {
      const host = String(input.host || 'cindy').trim() || 'cindy';
      const models = routing.setAgentModels(host, Array.isArray(input.models) ? input.models : []);
      return { ok: true, host, count: models.length, models };
    },
    getPerceptionJob(input = {}) {
      const job = input.key
        ? routing.perception.getJob(input.key)
        : (input.projectId && input.mediaId ? routing.perception.latestForMedia(input.projectId, input.mediaId) : null);
      if (!job) return { found: false };
      const project = workspace.projects().some(p => p.id === job.projectId) ? handle(job.projectId) : null;
      const finding = job.findingId && project?.lineage?.getPerceptualFinding ? project.lineage.getPerceptualFinding(job.findingId) : null;
      return {
        found: true,
        key: job.key,
        projectId: job.projectId,
        mediaId: job.mediaId,
        phase: job.phase,
        error: job.error ?? null,
        selection: job.selection ?? null,
        finding: finding ?? job.result ?? null
      };
    },
    grantPlanShot: (input, caller) => plans.grantPlanShot(input, caller),
    productionPlan(input, caller) {
      const action = input.action ?? 'status';
      let out;
      if (action === 'bind_board') out = plans.bindBoard(input, caller);
      else if (action === 'propose') {
        out = plans.proposePlan(input, caller);
        // 全自动导演（oneClickAuto）且已完成授权确认与前置就绪时，起草制作单后直接自动启动（runner="chat"），免除多余的 draft 确认卡。
        if (input.autoStart !== false && out?.plan?.state === 'draft' && ['prepare', 'delivery'].includes(out.plan.template)) {
          const project = handle(input.projectId);
          const pd = project.policy?.('planDefaults') ?? {};
          const ko = project.policy?.('kickoff') ?? {};
          const tools = locate();
          const eff = getRouting({ projectId: input.projectId }).effective ?? {};
          const mediaReady = out.plan.template === 'prepare'
            || (Boolean(tools.ffmpeg && tools.ffprobe) && eff.image?.ok && eff.video?.ok && eff.review?.ok);
          const hasBlockers = Array.isArray(out.blockers) && out.blockers.length > 0;
          if (pd.oneClickAuto && ko.completed && mediaReady && !hasBlockers) {
            const autoCaller = { actor: 'agent:one-click-auto', kind: 'user', canApprove: true };
            const defaultRunner = pd.runMode === 'background' && runner.isAvailable(project).available ? 'cindy' : 'chat';
            out = {
              ...runner.control({ projectId: input.projectId, planId: out.plan.id, action: 'start', runner: input.runner ?? defaultRunner }, autoCaller),
              autoStarted: true
            };
          }
        }
      }
      else if (action === 'status') out = this.planStatus(input, caller);
      else if (action === 'pause') out = runner.control({ projectId: input.projectId, planId: input.planId, action: 'pause', reason: input.reason }, caller);
      else if (action === 'reopen') out = runner.describe(plans.controlPlan({ ...input, action: 'reopen' }, caller), input.projectId);
      else if (action === 'confirm') {
        const controlAction = input.controlAction;
        need(['start', 'resume', 'limits', 'cancel', 'confirm_sample', 'reject_sample', 'grant_shot', 'retry_runner'].includes(controlAction),
          'controlAction 须为 start / resume / limits / cancel / confirm_sample / reject_sample / grant_shot / retry_runner');
        const delegated = delegatedCaller(caller, input, '操作制作计划');
        const starting = ['start', 'resume'].includes(controlAction);
        if (input.waiveChecks === true) need(starting, '只在启动或恢复制作单时可以跳过分镜检查');
        if (controlAction === 'grant_shot') {
          out = plans.grantPlanShot({
            projectId: input.projectId, planId: input.planId, shot: input.shot, extra: input.extra ?? 1,
            note: '用户对话确认：' + input.userConfirmation.trim()
          }, delegated);
        } else {
          let confirmation;
          if (starting) {
            // A retry must never start a paused plan again, waive a newer draft, or restore a revoked grant.
            const project = handle(input.projectId);
            const digest = createHash('sha256').update(JSON.stringify([input.planId, controlAction, input.runner, input.maxCalls,
              input.maxInitial, input.maxRetakes, input.excludedShots ?? null, input.excludedSteps ?? null, input.waiveChecks === true, input.revisionId, input.userConfirmation])).digest('hex');
            const prior = project.media.measurement(input.operationId, 'plan-confirm-v1');
            if (prior) {
              if (prior.digest !== digest) throw new ProjectError('OPERATION_REUSED', '同一操作编号已用于不同的制作单确认');
              return { ...this.planStatus({ projectId: input.projectId, planId: input.planId }, caller), replayed: true };
            }
            confirmation = { operationId: input.operationId, digest };
          }
          out = runner.control({
            ...input, action: controlAction,
            ...(controlAction === 'reject_sample' && !input.note && { note: input.userConfirmation.trim() })
          }, delegated, confirmation);
        }
      } else {
        throw new ProjectError('INVALID', 'action 须为 propose / status / pause / reopen / bind_board / confirm');
      }
      // Starting a per-shot plan: hand the accepted reference files to the generating plugin once, while the user
      // is here to confirm, so a background run does not stall on the host's file-handoff prompt.
      if (action === 'confirm' && ['start', 'resume'].includes(input.controlAction) && out?.plan?.state === 'running' && ['shots', 'delivery'].includes(out.plan.template) &&
        !handle(input.projectId).policy('kickoff')?.localOnly && !out.status?.requiresDecision) {
        const handoff = prepareReferenceHandoff(handle(input.projectId), caller);
        if (handoff) out.handoffPreflight = handoff;
      }
      if (action !== 'status' && out?.plan) {
        try {
          recordCheckpoint(handle(input.projectId), {
            planId: out.plan.id, episode: out.plan.spec?.episode ?? null,
            stage: out.plan.state === 'running' ? 'active' : out.plan.state,
            lastTool: 'production_plan:' + action,
            summary: `制作计划「${out.plan.title}」：${out.status?.message ?? out.plan.state}`
          }, caller);
        } catch {}
      }
      return out;
    },
    getWritingGuide(input) {
      const explicitGuide = input.mode === 'full' || input.includeStatic === true || input.includeSchema === true || input.includeExample === true;
      const knownDigest = explicitGuide ? null : input.knownGuideDigest;
      let guide = content.guide(explicitGuide ? { ...input, knownDirectorKey: undefined } : input);
      if (!input.projectId) {
        if (knownDigest && knownDigest === guide.guideDigest) {
          return { kind: guide.kind, title: guide.title, guideDigest: guide.guideDigest, staticGuideHash: guide.staticGuideHash, contextHash: guide.contextHash, unchanged: true };
        }
        return guide;
      }
      const project = handle(input.projectId);
      const task = input.taskId ? project.task(input.taskId) : null;
      if (task && preferenceStage(task.kind) !== preferenceStage(input.kind)) throw new ProjectError('INVALID', '写作环节与任务不符');
      const preferences = task?.preferences ?? (task?.skipPreferences ? [] : store.matchingPreferences(project, input.kind));
      const music = ['storyboard', 'shot_prompt', 'blocking'].includes(input.kind)
        ? songs.guideContext(project, input.episode ?? null) ?? scores.guideContext(project, input.episode) : null;
      if (music) guide = { ...guide, musicTimeline: music };
      const fullContextHash = createHash('sha256').update(JSON.stringify([guide.contextHash, guide.productionPolicies ?? null, preferences, guide.shotSlice ?? null, music ?? null])).digest('hex').slice(0, 12);
      const guideDigest = `${guide.staticGuideHash}:${fullContextHash}`;
      if (knownDigest === guideDigest) {
        return { kind: guide.kind, title: guide.title, guideDigest, staticGuideHash: guide.staticGuideHash, contextHash: fullContextHash,
          ...(guide.directorKey && { directorKey: guide.directorKey }), unchanged: true };
      }
      if (typeof knownDigest === 'string' && knownDigest.startsWith(guide.staticGuideHash + ':')) {
        // Only the static part is cached. Keep all dynamic fields, including
        // situational rules, the director brief, project policies and music.
        const { instructions, outputSchema, example, rules, ...dynamic } = guide;
        return { ...dynamic, mode: 'delta', staticUnchanged: true, contextHash: fullContextHash, guideDigest, ...preferenceContext(preferences) };
      }
      return { ...guide, contextHash: fullContextHash, guideDigest, ...preferenceContext(preferences) };
    },
    inspectStage: (input, caller) => content.inspect(input, caller),
    getTimeBudget: input => content.timeBudgetFor(input),
    getOutline: input => content.getContent({ ...input, kind: 'outline' }),
    updateOutline: (input, caller) => content.submitContent({ ...input, kind: 'outline' }, caller),
    getAssets: input => content.getContent({ ...input, kind: 'assets' }),
    saveAssets: (input, caller) => content.submitContent({ ...input, kind: 'assets' }, caller),
    createAsset: (input, caller) => content.createAsset(input, caller),
    updateAsset: (input, caller) => content.updateAsset(input, caller),
    getEpisode: input => content.getContent({ ...input, kind: 'episode' }),
    updateEpisode: (input, caller) => content.submitContent({ ...input, kind: 'episode' }, caller),
    saveStoryState: (input, caller) => content.submitContent({ ...input, kind: 'story_state' }, caller),
    getBlocking: input => content.getContent({ ...input, kind: 'blocking' }),
    saveBlocking: (input, caller) => content.submitContent({ ...input, kind: 'blocking' }, caller),
    getStoryboard: input => content.getContent({ ...input, kind: 'storyboard' }),
    saveStoryboard: (input, caller) => content.submitContent({ ...input, kind: 'storyboard' }, caller),
    updateShot: (input, caller) => content.updateShot(input, caller),
    createShots: (input, caller) => content.createShots(input, caller),
    deleteShot: (input, caller) => content.deleteShot(input, caller),
    reorderShots: (input, caller) => content.reorderShots(input, caller),
    setShotPrompts: (input, caller) => content.setShotPrompts(input, caller),
    setShotExpression: (input, caller) => content.setShotExpression(input, caller),
    listPending(input) {
      const project = handle(input.projectId);
      const pending = [];
      for (const { episode } of project.episodes()) {
        for (const row of project.board(episode).revisions) {
          if (row.state === 'candidate') pending.push({ episode, ...summary(row) });
        }
      }
      return { projectId: project.manifest.projectId, pending };
    },
    seen(caller) { if (caller?.kind === 'host') presence.set(caller.actor, now()); },
    recordDiscovery: tasks.recordDiscovery,
    reportHost: tasks.reportHost,
    listHosts: tasks.listHosts,
    async hostHubSummary(caller) {
      userOnly(caller, '查看 Agent 接入中心');
      const doctor = await runHostDoctor({ workspace });
      const platforms = Object.entries(supportedPlatforms()).map(([id, spec]) => {
        const detected = doctor.detectedConfigs?.find(c => c.platform === id) ?? null;
        return {
          id,
          title: spec.title,
          format: spec.format,
          detected: Boolean(detected?.exists),
          configured: Boolean(detected?.configured),
          setupCommand: id === 'stdio' ? 'openbacklot host config stdio' : `openbacklot host setup ${id}`,
          snippet: formatHostConfig({ platform: id, token: '<OPENBACKLOT_TOKEN>' })
        };
      });
      const skills = listBuiltInSkills().map(({ slug, uri, name, description }) => ({ slug, uri, name, description }));
      return {
        ok: doctor.ok,
        runtime: doctor.runtime,
        media: doctor.media,
        hosts: tasks.listHosts(),
        online: onlineHosts(),
        platforms,
        skills,
        resourceTemplates: listMcpResourceTemplates()
      };
    },
    hostsOnline: onlineHosts,
    createTask: tasks.createTask,
    dispatchTask: tasks.dispatchTask,
    cancelRun(input, caller) {
      userOnly(caller, '停止运行中的任务');
      return runner.cancelRun(input.projectId, input.runId);
    },
    listTasks: tasks.listTasks,
    getTask: tasks.getTask,
    claimTask(input, caller) {
      const out = tasks.claimTask(input, caller);
      if (out?.task) {
        try {
          recordCheckpoint(handle(input.projectId), {
            episode: out.context?.episode ?? null, stage: 'writing', lastTool: 'claim_task',
            taskId: out.task.id, revisionId: out.context?.inputBase ?? null,
            summary: `正在编写${out.context?.label ?? out.task.kind}${out.context?.episode ? `（第 ${out.context.episode} 集）` : ''}`
          }, caller);
        } catch {}
      }
      return out;
    },
    renewTask: tasks.renewTask,
    releaseTask: tasks.releaseTask,
    manageTasks(input, caller) {
      const action = input.action ?? 'list';
      if (action === 'claim') return this.claimTask(input, caller);
      return tasks.manageTasks(input, caller);
    },
    completeTask(input, caller) {
      const out = tasks.completeTask(input, caller);
      try {
        recordCheckpoint(handle(input.projectId), {
          episode: out.revision?.episode ?? null, stage: out.autoApproved ? 'plan' : 'review', lastTool: 'complete_task',
          taskId: out.task?.id ?? input.taskId ?? null, revisionId: out.revision?.id ?? null,
          summary: out.autoApproved ? `任务已交回并自动采纳（${out.revision?.id ?? ''}）` : `任务已交回待审核（${out.revision?.id ?? ''}）`
        }, caller);
      } catch {}
      runner.wake(true);
      return out;
    },
    cancelTask: tasks.cancelTask,
    events(input) {
      const after = Number(input.after ?? 0);
      need(Number.isSafeInteger(after) && after >= 0, 'after 须为非负整数');
      return handle(input.projectId).events(after);
    },
    latestEventSeq(projectId) {
      return handle(projectId).latestEventSeq();
    },
    getRouting,
    setShotOption(input, caller) {
      userOnly(caller);
      return handle(input.projectId).setShotOption(input.name, input.enabled, caller.actor);
    },
    setPolicies(input, caller) {
      userOnly(caller);
      return handle(input.projectId).setPolicies(input.policies, caller.actor);
    },
    kickoffPreflight: () => kickoff.preflight(),
    getKickoff: input => kickoff.getKickoff(input),
    applyKickoff: (input, caller) => kickoff.applyKickoff(input, caller),
    calibrateProject: (input, caller) => kickoff.calibrateProject(input, caller),
    scanKickoffDir: input => kickoff.scanLocalDir(input),
    parseKickoffScript: input => kickoff.parseScriptFile(input),
    // One scan serves both the visible list and the per-category counts; counts follow the search text
    // but ignore the selected category, so every tab shows how many entries it would hold.
    listLibrary(input = {}) {
      const q = input.q || '';
      const all = library.list({ category: null, q });
      const allPresets = listLibraryPresets({ home: workspace.home, category: null, q, previews: true });
      const counts = Object.fromEntries(Object.keys(all.categories).map(k => [k, 0]));
      for (const it of [...all.items, ...allPresets]) if (Object.hasOwn(counts, it.category)) counts[it.category] += 1;
      const category = Object.hasOwn(all.categories, input.category ?? '') ? input.category : null;
      const pick = list => category ? list.filter(it => it.category === category) : list;
      return { ...all, items: pick(all.items), presets: pick(allPresets), counts, total: all.items.length + allPresets.length };
    },
    removeLibraryPreset(input, caller) {
      userOnly(caller, '移除全局资源库预设');
      return removeLibraryPreset({ home: workspace.home, category: input.category, id: input.id });
    },
    libraryPresetPreviewFile: input => libraryPresetPreviewFile({ home: workspace.home, category: input.category, id: input.id }),
    libraryItemFile(input) {
      const item = library.resolveItem(input.itemId);
      return { path: item.path, mime: item.mime || 'application/octet-stream', size: item.size };
    },
    saveToLibrary(input, caller) {
      userOnly(caller, '保存到全局资源库');
      const category = input.category || 'reference';
      if (input.projectId && input.mediaId) {
        const project = handle(input.projectId);
        const m = project.media.getMedia(input.mediaId);
        const filePath = project.media.mediaPath(m.id);
        return {
          item: library.addItem({
            filePath,
            name: input.name || path.basename(m.file),
            category,
            kind: m.kind,
            ext: m.ext,
            mime: m.mime,
            tags: input.tags || [project.manifest.title],
            sourceProjectId: project.manifest.projectId,
            sourceMediaId: m.id
          })
        };
      }
      if (typeof input.base64 === 'string' && input.base64) {
        const bytes = Buffer.from(input.base64, 'base64');
        const fmt = detectMedia(bytes);
        const ext = fmt ? fmt.ext.slice(1) : (input.ext || path.extname(input.name || '').replace(/^\./, ''));
        return {
          item: library.addItem({
            bytes,
            name: input.name,
            category,
            kind: fmt?.kind || input.kind,
            ext,
            mime: fmt?.mime || input.mime,
            tags: input.tags || []
          })
        };
      }
      if (typeof input.path === 'string' && input.path) {
        return {
          item: library.addItem({
            filePath: input.path,
            name: input.name,
            category,
            tags: input.tags || []
          })
        };
      }
      throw new ProjectError('INVALID', '请提供要保存的素材（projectId+mediaId、base64 或 path）');
    },
    removeLibraryItem(input, caller) {
      userOnly(caller, '移除全局资源库条目');
      return library.removeItem(input.itemId);
    },
    addLibraryMount(input, caller) {
      userOnly(caller, '挂载外部资源文件夹');
      return { mount: library.addMount({ dirPath: input.path, label: input.label, defaultCategory: input.defaultCategory || 'reference' }) };
    },
    removeLibraryMount(input, caller) {
      userOnly(caller, '取消挂载外部文件夹');
      return library.removeMount(input.mountId);
    },
    listAssetPacks: () => assetPacks.list(),
    importAssetPack(input = {}, caller) {
      userOnly(caller, '导入本地资源包');
      const zipBytes = Buffer.isBuffer(input.buffer)
        ? input.buffer
        : (typeof input.base64 === 'string' && input.base64 ? Buffer.from(input.base64, 'base64') : null);
      return assetPacks.importPack({
        zipBytes,
        filePath: typeof input.path === 'string' ? input.path : null,
        dirPath: typeof input.dirPath === 'string' ? input.dirPath : null
      });
    },
    exportAssetPack(input = {}, caller) {
      userOnly(caller, '导出资源包');
      return assetPacks.exportPack(input);
    },
    removeAssetPack(input = {}, caller) {
      userOnly(caller, '移除本地资源包');
      return assetPacks.removePack(input.packId, { removeMedia: Boolean(input.removeMedia) });
    },
    importFromLibrary(input, caller) {
      userOnly(caller, '从全局资源库导入素材');
      const project = handle(input.projectId);
      const resolved = library.resolveItem(input.itemId);
      const bytes = fs.readFileSync(resolved.path);
      const fmt = detectMedia(bytes);
      const kind = fmt?.kind || resolved.kind;
      const ext = fmt ? fmt.ext.slice(1) : resolved.ext;
      const mime = fmt?.mime || resolved.mime;
      let slot;
      const inputs = { use: input.use, fromLibrary: resolved.id, name: resolved.name };
      if (input.asset) {
        slot = assetSlot(input.asset, input.use || 'portrait');
        inputs.asset = input.asset;
      } else {
        const ep = Number(input.episode);
        need(Number.isSafeInteger(ep) && ep >= 1, '请指定 episode 或 asset');
        const board = content.getContent({ projectId: project.manifest.projectId, kind: 'storyboard', episode: ep });
        const shots = board.accepted?.value?.shots ?? [];
        const shot = shots.find(s => s.id === String(input.shot) || s.seq === Number(input.shot));
        if (!shot) throw new ProjectError('NOT_FOUND', '找不到目标镜头');
        slot = shotSlot(ep, shot.id, input.use || 'video');
        inputs.shotId = shot.id;
        inputs.seq = shot.seq;
      }
      const out = project.media.addMedia(slot, bytes, {
        kind,
        ext,
        mime,
        source: 'upload',
        actor: caller.actor,
        inputs,
        origin: `library:${resolved.name}`,
        operationId: input.operationId
      });
      if (!out.duplicate) {
        project.media.decide(out.id, 'accepted', { actor: caller.actor, note: '从全局资源库导入并采纳' });
      }
      return {
        projectId: project.manifest.projectId,
        media: project.media.getMedia(out.id),
        duplicate: out.duplicate,
        autoApproved: !out.duplicate
      };
    },
    setRouting,
    setDefaultKickoff(input = {}, caller) {
      userOnly(caller, '保存新建作品默认自动化策略');
      const saved = workspace.setDefaultKickoff({
        ...(Object.hasOwn(input, 'preset') ? { preset: input.preset } : {}),
        ...(Object.hasOwn(input, 'tier') ? { tier: input.tier } : {}),
        ...(Object.hasOwn(input, 'localOnly') ? { localOnly: Boolean(input.localOnly) } : {}),
        ...(Object.hasOwn(input, 'grantWorkspaceModels') ? { grantWorkspaceModels: Boolean(input.grantWorkspaceModels) } : {}),
        ...(Object.hasOwn(input, 'clearManualReview') ? { clearManualReview: Boolean(input.clearManualReview) } : {})
      });
      return { defaultKickoff: saved, routing: getRouting({ projectId: input.projectId ?? null }) };
    },
    recommendWorkspaceRouting(input = {}, caller) {
      userOnly(caller, '一键应用推荐工作区配置');
      const cur = getRouting({});
      const applied = [];
      const firstModelFor = cap => {
        for (const [host, caps] of Object.entries(cur.catalogs ?? {})) {
          if (!cur.hosts.some(h => h.name === host)) continue;
          const list = caps?.[cap]?.models;
          if (Array.isArray(list) && list.length) {
            const m = list[0];
            return { method: 'host-model', host, modelId: m.id, providerId: m.providerId };
          }
        }
        return null;
      };
      for (const cap of ['image', 'video']) {
        if (cur.workspace?.[cap]?.value) continue;
        const server = cur.fallback?.value?.server;
        const value = firstModelFor(cap) ?? (server ? { method: 'agent-mcp', server } : null);
        if (!value) continue;
        routing.setDefault(cap, value, caller.actor);
        applied.push(cap);
      }
      if (!cur.workspace?.review?.value) {
        routing.setDefault('review', { method: 'host-evidence' }, caller.actor);
        applied.push('review');
      }
      if (!cur.workspace?.voice?.value) {
        const locVoice = cur.localEngines?.voice?.find(v => v.engine !== 'edge-tts');
        if (locVoice) {
          routing.setDefault('voice', { method: 'local-engine', engine: locVoice.engine }, caller.actor);
          applied.push('voice');
        }
      }
      if (input.enableAutoGrant === true) {
        workspace.setDefaultKickoff({ grantWorkspaceModels: true });
      }
      return { applied, ...getRouting({ projectId: input.projectId ?? null }) };
    },
    async getToolsStatus() {
      const pre = kickoff.preflight();
      const repair = await repairTool({ action: 'inspect' }, { workspace });
      const tools = { ...pre.tools, ffmpeg: Boolean(repair.tools.ffmpeg), ffprobe: Boolean(repair.tools.ffprobe) };
      const warnings = pre.warnings.filter(w => w.code !== 'TOOL_MISSING');
      if (!repair.ffmpegReady) warnings.push({ code: 'TOOL_MISSING', tool: !tools.ffmpeg ? 'ffmpeg' : 'ffprobe', message: repair.message });
      return { platform: pre.platform, tools, warnings, ffmpegReady: repair.ffmpegReady, repair, engines: engines.list() };
    },
    getEngineStatus(tool) {
      return engines.status(tool);
    },
    async repairLocalTool(input = {}, caller) {
      userOnly(caller, '配置或安装本机媒体工具');
      if(optionalTool(input.tool)) {
        if(input.action==='install'&&input.confirmed!==true)throw new ProjectError('FORBIDDEN','请先确认要下载的本机环境');
        return engines.start(input.tool,input.action,input.modelId);
      }
      return repairTool(input, { workspace });
    },
    syncMcpCapabilities(input, caller) {
      userOnly(caller);
      syncMcpCapabilities(input, caller);
      return getRouting({ projectId: input.projectId ?? null });
    },
    trackMediaMask: (input, caller) => stageService.trackMediaMask(input, caller),
    getShotStage: (input, caller) => stageService.getShotStage(input, caller),
    saveShotStage: (input, caller) => stageService.saveShotStage(input, caller),
    captureShotStage: (input, caller) => stageService.captureShotStage(input, caller),
    renderShotStageBlender: (input, caller) => stageService.renderShotStageBlender(input, caller),
    getMaskFrames: (input, caller) => stageService.getMaskFrames(input, caller),
    saveMediaMaskOrVectors: (input, caller) => stageService.saveMediaMaskOrVectors(input, caller),
    voiceCatalog: () => delivery.voiceCatalog(),
    auditionCharacterVoice: (input, caller) => delivery.auditionCharacterVoice(input, caller),
    setGrant,
    resolveRoute(input, caller) {
      const project = handle(input.projectId);
      let snapshot = null;
      if (input.taskId) snapshot = project.task(input.taskId).routing;
      return {
        projectId: project.manifest.projectId,
        ...resolveFor(project, input.capability, { override: input.override ?? null, caller, taskId: input.taskId ?? null, snapshot })
      };
    },
    inspectProjectStorage(input) {
      const project = handle(input.projectId);
      return publicStorageSummary(scanProjectStorage(project));
    },
    cleanProjectStorage(input = {}, caller) {
      const dryRun = input.dryRun !== false;
      if (!dryRun) userOnly(caller, '清理工程存储与缓存');
      const project = handle(input.projectId);
      return runProjectStorageGC(project, {
        dryRun,
        cleanStaleStaging: input.cleanStaleStaging !== false,
        cleanCache: input.cleanCache === true,
        enforceCacheQuota: input.enforceCacheQuota !== false,
        cleanRetiredMedia: input.cleanRetiredMedia === true,
        ...(Number.isFinite(Number(input.cacheQuotaBytes)) && Number(input.cacheQuotaBytes) >= 0 ? { cacheQuotaBytes: Number(input.cacheQuotaBytes) } : {}),
        ...(Number.isFinite(Number(input.staleStagingAgeMs)) && Number(input.staleStagingAgeMs) >= 0 ? { staleStagingAgeMs: Number(input.staleStagingAgeMs) } : {}),
        ...(Number.isFinite(Number(input.minCacheAgeMs)) && Number(input.minCacheAgeMs) >= 0 ? { minCacheAgeMs: Number(input.minCacheAgeMs) } : {}),
        caller
      });
    },
    inspectWorkspaceStorage() {
      return scanWorkspaceStorage(workspace, id => handle(id));
    },
    cleanWorkspaceStorage(input = {}, caller) {
      const dryRun = input.dryRun !== false;
      if (!dryRun) userOnly(caller, '清理工作区存储与缓存');
      return runWorkspaceStorageGC(workspace, id => handle(id), {
        dryRun,
        cleanStaleStaging: input.cleanStaleStaging !== false,
        cleanCache: input.cleanCache === true,
        enforceCacheQuota: input.enforceCacheQuota !== false,
        cleanRetiredMedia: input.cleanRetiredMedia === true,
        ...(Number.isFinite(Number(input.cacheQuotaBytes)) && Number(input.cacheQuotaBytes) >= 0 ? { cacheQuotaBytes: Number(input.cacheQuotaBytes) } : {}),
        ...(Number.isFinite(Number(input.staleStagingAgeMs)) && Number(input.staleStagingAgeMs) >= 0 ? { staleStagingAgeMs: Number(input.staleStagingAgeMs) } : {}),
        ...(Number.isFinite(Number(input.minCacheAgeMs)) && Number(input.minCacheAgeMs) >= 0 ? { minCacheAgeMs: Number(input.minCacheAgeMs) } : {}),
        caller
      });
    },
    abortRunnerWaiters() { runner.close(); },
    close() { craftTrials.close(); engines.close(); edits.close(); avatars.close(); oralEditor.close(); runner.close(); for (const project of handles.values()) project.close(); handles.clear(); routing.close(); }
  };
}
