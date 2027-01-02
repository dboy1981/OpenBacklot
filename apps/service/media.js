import { preferenceContext } from '../../packages/project/preferences.js';
import { actionGap, gapMessage } from './action-gap.js';
import { episodeAudit } from './episode-audit.js';
import { searchFootage } from './footage-search.js';
import { requirementReport } from './requirement-evidence.js';
import { decisionTrail } from './decision-trail.js';
import { findBeatSource, rescueFor, previewCommit, focusFor, guardSource, renderOnce } from './take-rescue.js';
import { createDirectorCache, submittedVideo, readVideoTrace } from './video-direction.js';
import { addPilotDirection } from './director-pilot.js';
import { readRepairMask, repairMaskTrack } from './mask-track-store.js';
import { isPreviz, previzRef, validatePreviz } from './previz.js';
import { previzKit } from '../../packages/production/previz/kit.js';
import { shotStateOf } from './production-state.js';
import { candidateGuidance, shotStep } from './tool-guidance.js';
import { cutSlot, continuityTake } from './cut-selection.js';
// 素材与逐镜制作 (phase 2): what to generate, the record of each generation, media handed back, external edits,
// notes and the user's decisions. Generation itself runs in the tool the user chose (host media tool, the Agent's MCP,
// or a local engine); this layer prepares the request, keeps the ledger and registers the result.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildZip, readZip } from '../../packages/media/zip.js';
import { probe as probeMediaFile, run as runMediaCmd } from '../../packages/media/tools.js';
import { ProjectError, shotSlot, assetSlot, parseSlot, shotFolder, activeSlotCandidates } from '../../packages/project/index.js';
import { ratioStringOf } from '../../packages/project/policies.js';
import { detectMedia } from '../../packages/production/media-format.js';
import { buildPrompt as framePrompt } from '../../packages/production/frame-prompt.js';
import { assetImagePrompt } from '../../packages/production/portrait-prompt.js';
import { shotBody } from '../../packages/production/prompt-preflight.js';
import { shotInputs } from '../../packages/production/shot-inputs.js';
import { fingerprint } from '../../packages/production/frame-verdict.js';
import { faceReviewRejected, retryableVideoFailure, handoffBlocked } from '../../packages/production/video-retry.js';
import { SHOT_CHANCES } from '../../packages/production/autonomy.js';
import { readStoryboard, shotNeedsFirstFrame, shotNeedsTailFrame, isComplexShot } from './plan-storyboard.js';
import { pendingWarnings, warningGuidance } from './board-warnings.js';
import { isBoardWaived } from './board-waivers.js';
import { viewFor, sceneLock } from '../../packages/production/scene-look.js';
import { isBatch, bracedDialogue } from '../../packages/production/scene-batch.js';
import { recommendModelRoute } from '../../packages/production/model-routing-matrix.js';
import { classifySingleShotTier } from '../../packages/production/shot-tier-compiler.js';
import { syncPromptImageTags, stripPromptImageTags, videoRequestText, withoutSubmissionMark } from '../../packages/production/shot-prompt-template.js';
import { renderWebMotion as renderWebMotionVideo, WEB_MOTION_TEMPLATES } from '../../packages/media/web-motion.js';
import { resolveLibraryMotionTemplate } from '../../packages/project/asset-pack.js';
import { normalizeAssetRefs } from './edit-motion.js';
import { renderStatic25D } from '../../packages/media/static-25d.js';
import { remuxSubtitles } from '../../packages/media/compose.js';
import { createPilotTrimmer, pilotCommit } from './pilot-trim.js';
import { repairTakeLocal, spliceTakesLocal, sliceStoryboardGrid, retimeSrtText, retimeTimeline } from '../../packages/media/post-repair.js';
import { inspectGate } from '../../packages/production/shot-gates.js';
import { compactRepairNote, compileVideoPrompt, detectVideoModelFamily, VIDEO_FAMILY_KNOWLEDGE } from '../../packages/production/model-prompt.js';
import { submissionExpression } from '../../packages/production/shot-prompt-template.js';
import { adjacentInScene, creativeContextFor, priorIssues } from './shot-context.js';
import { stagingAnchor, stagingFrame } from './staging-frame.js';
import { previzTrigger, actingFailTrigger, recommendFailureStrategy } from './take-failures.js';
import { modelOutcomes, matrixStats, repairCases, precedentFor } from './experience.js';
import { buildCharacterRefs, createPortraitAssetCache, enrichGateShots, extractTailState, versionMatchesShot, shotBindingMark, pickGoldenAnchors } from './shot-refs.js';
import { shotMediaImpact } from './change-impact.js';

const need = (ok, message, details) => { if (!ok) throw new ProjectError('INVALID', message, details); };
const userOnly = (caller, what) => { if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', `只有本机用户可以在工作台${what}`); };
const USE_CAPABILITY = { first_frame: 'image', last_frame: 'image', video: 'video', voice: 'voice', portrait: 'image', sheet: 'image', voice_sample: 'voice' };
const USE_LABEL = { first_frame: '首帧', last_frame: '尾帧', video: '镜头视频', voice: '配音', motion_overlay: '动效层', portrait: '定妆照', sheet: '多视图', voice_sample: '声音样本' };
const MAX_MOTION_ASSET_BYTES = 8 * 1024 * 1024;
const MAX_MOTION_TOTAL_BYTES = 24 * 1024 * 1024;
const MOTION_SOURCE_REF_RE = /^\.openbacklot\/motion-sources\/[a-f0-9]{16,64}\.json$/;

function saveMotionSource(project, payload) {
  const dir = path.join(project.root, '.openbacklot/motion-sources');
  fs.mkdirSync(dir, { recursive: true });
  const raw = JSON.stringify(payload);
  const digest = createHash('sha256').update(raw).digest('hex').slice(0, 24);
  const rel = `.openbacklot/motion-sources/${digest}.json`;
  const abs = path.join(project.root, rel);
  if (!fs.existsSync(abs)) {
    const tmp = `${abs}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmp, raw, 'utf8');
    fs.renameSync(tmp, abs);
  }
  return rel;
}

function loadMotionSource(project, sourceRef) {
  if (typeof sourceRef !== 'string' || !MOTION_SOURCE_REF_RE.test(sourceRef)) return null;
  const root = path.resolve(project.root);
  const abs = path.resolve(root, sourceRef);
  if (!abs.startsWith(root + path.sep)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(abs, 'utf8'));
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

function readMotionSourceOfMedia(project, mediaObj) {
  const wm = mediaObj?.inputs?.webMotion;
  if (!wm || typeof wm !== 'object') return null;
  const stored = loadMotionSource(project, wm.sourceRef);
  const spec = stored?.spec ?? wm.spec ?? {
    template: wm.template,
    theme: wm.theme,
    duration: wm.duration,
    ...(wm.aspectRatio && { aspectRatio: wm.aspectRatio }),
    ...(wm.mode && { mode: wm.mode }),
    ...(wm.start != null && { start: wm.start }),
    ...(wm.assets && { assets: wm.assets })
  };
  const slot = parseSlot(mediaObj.slot);
  return {
    mediaId: mediaObj.id,
    use: slot?.use ?? 'video',
    number: mediaObj.number,
    state: mediaObj.state,
    sourceRef: wm.sourceRef ?? null,
    spec,
    ...(stored?.html != null ? { html: stored.html } : {})
  };
}
const ASSET_USES = ['portrait', 'sheet', 'voice_sample'];
const MAX_BYTES = { image: 50 * 1024 ** 2, audio: 200 * 1024 ** 2, video: 2 * 1024 ** 3 };

// Local files the Agent may hand over: the work folder, temp and the usual download folders, plus OPENBACKLOT_MEDIA_DIRS.
export function allowedRoots(project) {
  const home = os.homedir();
  const extra = (process.env.OPENBACKLOT_MEDIA_DIRS ?? '').split(path.delimiter).filter(Boolean);
  return [project.root, os.tmpdir(), '/tmp', '/private/tmp', ...['Downloads', 'Desktop', 'Movies', 'Pictures', 'Music'].map(d => path.join(home, d)), ...extra]
    .map(p => { try { return fs.realpathSync(p); } catch { return null; } }).filter(Boolean);
}

// A failure reason claiming that nothing was ordered.
const NOT_ORDERED_CLAIM = /未(调用|下单|提交|产生|执行)|没有(下单|提交|调用)|尚未(下单|提交)|not (submitted|ordered|invoked)|no (job|order)/i;

export function createMedia({ handle, resolveFor, content, homeDir = null, now = () => Date.now(), staleReserveMs = 10 * 60_000, guardReserve = null, comicStatus = null, matchingPreferences = () => [], hooks = {}, runtimeContext = null, perception = null, videoScopeFor = null, workspaceModelOutcomes = () => [] }) {
  const pilotTrim = createPilotTrimmer();
  const prepareVideo = createDirectorCache(now);
  const storyboard = (project, episode, planId) => readStoryboard(project, episode, planId, { content });
  const notifyAssetAccepted = (project, slotStr, mediaObj, actor) => {
    const parsed = parseSlot(slotStr);
    if (parsed?.scope === 'asset' && ['portrait', 'sheet'].includes(parsed.use)) {
      hooks.onAssetMediaAccepted?.(project, { slot: parsed, media: mediaObj, actor });
    }
  };
  // The accepted storyboard of an episode, with stable IDs, and one shot found by ID or by number.

  function findShot(board, ref) {
    need(ref != null && ref !== '', '缺少 shot（镜头编号 id 或镜号）');
    const byId = board.shots.find(s => s.id === String(ref));
    const shot = byId ?? (Number.isSafeInteger(Number(ref)) ? board.shots.find(s => s.seq === Number(ref)) : null);
    if (!shot) throw new ProjectError('NOT_FOUND', `分镜里没有镜头 ${ref}`);
    return shot;
  }
  const episodeOf = input => { const n = Number(input.episode); need(Number.isSafeInteger(n) && n >= 1, 'episode 须为正整数'); return n; };
  const shotPrint = shot => fingerprint(shotInputs(shot));
  const previzPrint = shot => fingerprint([shotInputs(shot),shot.scene_view ?? null,shot.first_frame_source ?? null]);
  const assetsOf = (project, revisionId = null) => {
    if (revisionId == null) return content.acceptedAssets(project);
    need(typeof revisionId === 'string' && revisionId.length > 0, 'assetsRevisionId 须为设定库版本 ID');
    const revision = content.getRevisionContent(project, revisionId);
    need(revision.kind === 'assets', 'assetsRevisionId 须指向设定库版本');
    if (!['candidate', 'accepted'].includes(revision.state)) throw new ProjectError('CONFLICT', '这份设定库候选已失效或退回，请重新读取版本', { state: revision.state });
    return revision.value;
  };

  function acceptedVersion(project, slot) {
    const list = project.media.listSlot(slot);
    return list.versions.find(v => v.id === list.accepted) ?? null;
  }
  // Accepted portraits stand in for aiduanju's approved image_file so the ported prompt builders pick them up.
  // Inside a running delivery plan, review-passed portrait candidates may also serve the cut without stalling for manual click-approve.
  // Character and scene pictures decide how every later shot looks: by default only a picture the user accepted is used
  // for shooting. One-click projects (or castReview=auto) keep using review-passed candidates without stopping.
  const castAuto = project => Boolean(project.policy?.('planDefaults')?.oneClickAuto || project.policy?.('assetPrepPolicy')?.castReview === 'auto');
  function assetsWithImages(project, revisionId = null, allowPassedCandidates = false, passed = null) {
    return assetsOf(project, revisionId).map(a => {
      let slot; try { slot = assetSlot(a.name, 'portrait'); } catch { return a; }
      const list = project.media.listSlot(slot);
      let hit = list.versions.find(v => v.id === list.accepted);
      if (!hit && allowPassedCandidates) {
        const cand = list.versions.filter(v => v.state === 'candidate').at(-1);
        if (cand && project.media.reviewsFor([cand.id]).at(-1)?.outcome === 'pass') hit = cand;
      }
      if (hit && hit.id !== list.accepted) passed?.add(hit.id);
      return hit ? { ...a, id: a.id ?? a.name, status: 'approved', image_file: hit.file, image_media: hit.id } : { ...a, image_media: null, image_file: null };
    });
  }

  // Hash only the resolved provider request. Transport IDs and session metadata
  // must not turn a retry into a new order.
  function orderKey(direction, request, route) {
    return direction?.summary.requestKey ?? createHash('sha256')
      .update(JSON.stringify([route.route, request])).digest('hex');
  }
  function preferenceSnapshot(project, capability) {
    const preferences = matchingPreferences(project, capability);
    const preferenceKey = createHash('sha256').update(JSON.stringify(preferences)).digest('hex');
    return { ...preferenceContext(preferences), preferenceKey };
  }
  // Resolve a shot or asset use.
  function slotOf(project, input) {
    const use = input.use;
    if (input.asset != null) {
      need(input.repairFocus === undefined, '返修重点仅用于镜头视频');
      need(ASSET_USES.includes(use), '设定素材 use 须为 portrait、sheet 或 voice_sample');
      const asset = assetsOf(project, input.assetsRevisionId).find(a => a.name === input.asset);
      if (!asset) throw new ProjectError('NOT_FOUND', '指定的设定库里没有：' + input.asset);
      need(use !== 'sheet' || (asset.type ?? 'character') === 'character', '多视图只用于角色设定');
      return { slot: assetSlot(asset.name, use), repairMediaId: input.repairMediaId, repairMaskId: input.repairMaskId, use, asset, assetsRevisionId: input.assetsRevisionId ?? null };
    }
    need(input.assetsRevisionId == null, 'assetsRevisionId 仅用于设定素材，镜头仍以已采纳设定为准');
    need(['first_frame', 'last_frame', 'video', 'voice'].includes(use), '镜头素材 use 须为 first_frame / last_frame / video / voice');
    const episode = episodeOf(input);
    const board = storyboard(project, episode, input.planId);
    const shot = findShot(board, input.shot);
    const assetsRevisionId = board.assetsRevisionId ?? (input.planId ? project.plans.plan(input.planId).spec.assetsRevisionId : null);
    if (input.repairFocus !== undefined) {
      need(use === 'video' && input.repairMediaId && typeof input.repairFocus === 'string' &&
        input.repairFocus.trim() && input.repairFocus.length <= 260, '返修重点限指定来源的镜头视频，填写 1–260 字');
    }
    return { slot: shotSlot(episode, shot.id, use), repairFocus:input.repairFocus?.trim(), repairMediaId: input.repairMediaId, repairMaskId: input.repairMaskId, use, episode, board, shot, assetsRevisionId, usePrevizVideo: input.usePrevizVideo, planId: input.planId };
  }

  function boardWarningReview(project, target) {
    if (!target.shot || !['video','first_frame','last_frame'].includes(target.use) || isBoardWaived(project, target.board.revision)) return null;
    const assets = target.assetsRevisionId ? assetsOf(project, target.assetsRevisionId) : null;
    const rev = content.getRevisionContent(project, target.board.revision, assets);
    const issues = pendingWarnings(rev.checks).filter(w => w.seq == null || w.seq === target.shot.seq);
    if (!issues.length) return null;
    return { issues, guidance: warningGuidance(project.manifest.projectId, target.episode, rev.id, issues, target.assetsRevisionId) };
  }

  function shotGateCheck(project, target, warnings = null) {
    if (target.use !== 'video' || !target.shot || target.shot.code || target.shot.code_template) return null;
    const { episode, assetsRevisionId, board, shot: { seq } } = target;
    if (isBoardWaived(project, board.revision)) return null;
    const assets = assetsWithImages(project, assetsRevisionId, true);
    const blocking = content.accepted(project, 'blocking', episode)?.value ?? null;
    const reviews = project.gateReviewsForEpisode(episode);
    // The blocking plan uses the whole board. Only this shot and its predecessor
    // need media lookups for take counts and continuity with the previous tail.
    const shots = board.shots.slice();
    const index = shots.indexOf(target.shot);
    const start = Math.max(0, index - 1);
    const adjacent = enrichGateShots(project, episode, shots.slice(start, index + 1));
    shots.splice(start, adjacent.length, ...adjacent);
    const report = inspectGate({ ...content.gateContext(project), episode: { no: episode, blocking }, seq, shots, assets, blocking, reviews });
    if (warnings) warnings.push(...report.findings.filter(f => f.level === 'warn' && /^G(?:1[6-9]|2[01])$/.test(f.id)));
    const [current] = report.facts.perShot;
    if (!current.gates?.text?.required || current.ready) return null;
    return {
      seq, why: current.gates.text.why,
      enforced: project.policy?.('planDefaults')?.enforceTextGate === true,
      tool: 'inspect_stage',
      args: { projectId: project.manifest.projectId, kind: 'gate', episode, seq, revisionId: board.revision,
        ...(assetsRevisionId && { assetsRevisionId }) },
      reason: current.next?.reason || '高风险镜头需先完成出片前文字关核对'
    };
  }
  const shotChancesFor = project => project.policy?.('retryPolicy')?.shotChances ?? SHOT_CHANCES;
  const exemptLimitFor = project => project.policy?.('retryPolicy')?.exemptTransientCount ?? 2;
  const activeTailFrame = (project, target, shot, assets, plan) => {
    const allowPassedFrame = Boolean((plan && plan.state === 'running' && plan.template === 'delivery') || project.automationOptions().autoAdvance || project.policy?.('firstFramePolicy')?.autoAdvanceAfterPass);
    const tailSlot = project.media.listSlot(shotSlot(target.episode, shot.id, 'last_frame'));
    const acceptedTail = tailSlot.versions.find(v => v.id === tailSlot.accepted && versionMatchesShot(project, shot, v, assets) !== false);
    if (acceptedTail) return acceptedTail;
    return allowPassedFrame ? cutSlot(project, target.episode, shot, 'last_frame', plan).selected : null;
  };

  // Only look for exact-name images (and kickoff-tagged supplied media) in the work's own import locations.
  function matchingReferences(project, name, use = 'portrait') {
    const matches = [];
    const seen = new Set();
    const push = filePath => {
      try {
        const real = fs.realpathSync(filePath);
        if (!seen.has(real) && fs.statSync(real).isFile()) { seen.add(real); matches.push(filePath); }
      } catch {}
    };
    const localPolicy = project.policy?.('localAssetPolicy') ?? {};
    const stem = name.normalize('NFC');
    const suffixes = use === 'sheet' ? ['_多视图', '-多视图', ' 多视图'] : ['', '_定妆', '-定妆', '_定妆照', '-定妆照', '_参考', '-参考'];
    const nameMatches = fileStem => suffixes.some(sfx => fileStem.normalize('NFC') === stem + sfx);
    if (localPolicy.autoClaimSupplied !== false) {
      const rules = localPolicy.suppliedRules ?? [];
      for (const file of project.suppliedMedia()) {
        if (file.kind !== 'image') continue;
        const rule = rules.find(r => (r.id && r.id === file.id) || r.name === file.name);
        if (rule?.assetName === name && (!rule.role || rule.role === use || (use === 'portrait' && ['scene', 'reference'].includes(rule.role)))) {
          const source = path.join(project.root, file.file);
          if (fs.existsSync(source) && fs.realpathSync(source) === source) push(source);
        }
      }
    }
    for (const relative of ['', '参考图', '02-设定库', '02-设定库/参考图']) {
      const directory = path.join(project.root, relative);
      if (!fs.statSync(directory, { throwIfNoEntry: false })?.isDirectory() || fs.realpathSync(directory) !== directory) continue;
      for (const file of fs.readdirSync(directory, { withFileTypes: true })) {
        const parsed = path.parse(file.name);
        if (file.isFile() && nameMatches(parsed.name) && /^\.(png|jpe?g|webp)$/i.test(parsed.ext))
          push(path.join(directory, file.name));
      }
    }
    for (const file of project.suppliedMedia()) {
      if (file.kind === 'image' && nameMatches(path.parse(file.name).name)) {
        const source = path.join(project.root, file.file);
        if (fs.existsSync(source) && fs.realpathSync(source) === source) push(source);
      }
    }
    return matches;
  }

  // One permission names one immutable reservation operation. All receiving-model,
  // material and revision changes produce a different scope.
  function imagePermission(project, target, request, route, input, caller) {
    if (route.localOnly || route.code !== 'PRIVACY_BLOCKED' || route.capability !== 'image' || route.route?.method !== 'host-model') return null;
    if (caller?.kind === 'host' && caller.actor !== 'agent:' + route.route.host) return null;
    const address = { projectId: project.manifest.projectId, use: target.use, ...(target.repairMediaId && { repairMediaId: target.repairMediaId }), ...(target.repairMaskId && { repairMaskId: target.repairMaskId }),
      ...(target.asset ? { asset: target.asset.name, ...(target.assetsRevisionId && { assetsRevisionId: target.assetsRevisionId }) }
        : { episode: target.episode, shot: target.shot.id }),
      ...(input.planId && { planId: input.planId }), ...(input.override && { override: input.override }) };
    const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const scope = hash([address, route.route, route.model?.name, target.board?.revision ?? null, request, preferenceSnapshot(project, 'image').preferenceKey]);
    const history = project.media.listGenerations(target.slot).filter(g => g.slot === target.slot);
    const latest = history.at(-1);
    // A retry of an active, confirmed job must return its original reservation.
    const id = latest?.inputs?.imagePermission?.scope === scope && latest.state === 'reserved'
      ? latest.inputs.imagePermission.id : 'image-' + hash([scope, latest?.id ?? null]);
    const recipient = route.route.host + ' → ' + (route.model?.name || route.route.modelId);
    const title = target.asset?.name || `第 ${target.episode} 集第 ${target.shot.seq} 镜首帧`;
    const references = (request.references || []).map(r => r.name || r.mediaId);
    const materials = '本次出图提示词' + (references.length ? '及参考图「' + references.join('、') + '」' : '（无参考图）');
    return { id, scope, address, recipient, title, materials, prompt: request.prompt, references, confirmed: project.hasImagePermission(id, scope) };
  }

  function permittedRoute(project, route, caller, input) {
    return resolveFor(project, 'image', { caller, override: input.override ?? null,
      grants: [{ capability: 'image', provider: route.provider }] });
  }

  const stillPrevizNeeded = (project, shot) => {
    const mode = project?.policy?.('firstFramePolicy')?.stillMode ?? (project?.shotOptions?.().previzStill ? 'on' : 'disabled');
    return mode === 'on' || (mode === 'complex_shots' && isComplexShot(shot));
  };

  function hasAcceptedOrPassed(project, slot, allowPassed = false) {
    const list = project.media.listSlot(slot);
    if (list.accepted && list.versions.some(v => v.id === list.accepted)) return true;
    if (!allowPassed) return false;
    const cand = list.versions.filter(v => v.state === 'candidate').at(-1);
    return Boolean(cand && project.media.reviewsFor([cand.id]).at(-1)?.outcome === 'pass');
  }

  function missingReferences(shot, assets, project = null, allowPassed = false) {
    const result = [];
    const prepPolicy = project?.policy?.('assetPrepPolicy') ?? { sheetMode: 'off', sceneViewMode: 'by_shot' };
    const wideShot = /全景|远景|中景|全身/.test(shot.framing ?? '');
    const chars = assets.filter(a => (a.type ?? 'character') === 'character');
    for (const name of new Set(shot.characters || [])) {
      const entry = chars.find(a => a.name === name);
      if (!entry?.image_media) {
        result.push({ name, use: 'portrait', entry, label: '定妆照' });
        continue;
      }
      const needSheet = project && wideShot && (
        prepPolicy.sheetMode === 'all'
        || (prepPolicy.sheetMode === 'lead_only' && (/主角|核心|第一/.test(entry.role || '') || chars[0]?.name === entry.name))
      );
      if (needSheet && !hasAcceptedOrPassed(project, assetSlot(name, 'sheet'), allowPassed)) {
        result.push({ name, use: 'sheet', entry, label: '多视图' });
      }
    }
    const view = viewFor(assets, shot);
    if (view?.chosen && !view.asset?.image_media) {
      const mainScene = prepPolicy.sceneViewMode === 'main_only' && assets.find(a => a.type === 'scene' && a.name === shot.scene && a.image_media);
      if (!mainScene) result.push({ name: shot.scene + '·' + view.name, use: 'portrait', entry: view.asset, label: '机位图' });
    }
    return result;
  }

  // Asked once, right after the asset library is settled and before the first image is paid for:
  // does the user bring their own pictures? Null when the question does not apply (any more).
  // 已采纳的设定里有没有任何一条已经有定妆图或场景图（生成的、上传的都算）。
  function hasAssetImages(project) {
    return content.acceptedAssets(project).filter(a => ['character', 'scene'].includes(a.type))
      .some(a => project.media.listSlot(assetSlot(a.name, 'portrait')).versions.length || matchingReferences(project, a.name, 'portrait').length);
  }
  function ownAssetsAsk(project) {
    const prep = project.policy?.('assetPrepPolicy') ?? {};
    if ((prep.ownAssets ?? 'ask') !== 'ask') return null;
    if (project.policy?.('planDefaults')?.oneClickAuto) return null;
    if ((project.policy?.('localAssetPolicy')?.mode ?? 'prefer_local') !== 'prefer_local') return null;
    if (project.suppliedMedia().length) return null;
    const assets = content.acceptedAssets(project).filter(a => ['character', 'scene'].includes(a.type));
    if (!assets.length) return null;
    for (const a of assets) {
      if (project.media.listSlot(assetSlot(a.name, 'portrait')).versions.length) return null;
      if (matchingReferences(project, a.name, 'portrait').length) return null;
    }
    const names = type => assets.filter(a => a.type === type).map(a => a.name);
    const pid = project.manifest.projectId, title = project.manifest.title;
    const characters = names('character'), scenes = names('scene');
    const list = [characters.length && '角色：' + characters.join('、'), scenes.length && '场景：' + scenes.join('、')].filter(Boolean).join('；');
    const record = choice => `请调用 manage_project(projectId="${pid}", action="set_own_assets", choice="${choice}")，把我这句话作为 userConfirmation，记下这个选择`;
    const upload = `再调用 open_workbench(projectId="${pid}", tab="import") 打开导入向导。图片文件名与角色或场景同名（如「${assets[0].name}.png」）会自动对上`;
    return {
      characters, scenes,
      decisionCall: { tool: 'complete_task', args: { projectId: pid, action: 'ask_own_assets' } },
      message: `《${title}》的设定库已定稿，还没有任何角色或场景图片（${list}）。出图前先请用户决定是否使用自己的素材。`,
      choiceCard: {
        title: `《${title}》· 角色与场景图片用谁的`,
        message: `设定库已定稿，接下来要给 ${characters.length} 个角色、${scenes.length} 个场景准备图片。${list}`,
        reason: '这些图会用在后面每一个镜头里。现在定下来，之后就不用为换图重拍镜头。',
        options: [
          { label: '全部由 AI 生成', send: `《${title}》的角色和场景图片全部由 AI 生成，我没有自己的素材。${record('ai')}，然后继续制作。` },
          { label: '我有自己的素材，全部自己提供', send: `《${title}》的角色和场景图片我自己提供。${record('own')}，${upload}。我传完会告诉你，在那之前不要生成这些图片。` },
          { label: '部分自己提供，其余 AI 生成', send: `《${title}》的角色和场景图片我提供一部分。${record('mixed')}，${upload}。我传完会告诉你，没传的再由 AI 生成，在那之前不要生成这些图片。` }
        ]
      }
    };
  }

  function referencePrep(project, target, missing, caller) {
    const { shot, episode, assetsRevisionId } = target;
    const { name: asset, label, entry } = missing;
    const use = missing.use ?? 'portrait';
    const subject = shot && `《${project.manifest.title}》第 ${episode} 集第 ${shot.seq} 镜的「${asset}」${label}`;
    const args = { projectId: project.manifest.projectId, asset, use, ...(assetsRevisionId && { assetsRevisionId }) };
    const decision = shot && { projectId: args.projectId, episode, shot: shot.id, ...(target.planId && { planId: target.planId }) };
    if (!entry) return {
      asset,
      stepKey: 'missing:' + use + ':' + asset,
      owner: 'agent',
      message: `设定库缺少「${asset}」。先核对本镜和设定库${assetsRevisionId ? `（${assetsRevisionId}）` : ''}，补齐对应条目并继续。`,
      tool: 'get_content',
      args: { kind: 'assets', projectId: args.projectId, ...(assetsRevisionId && { assetsRevisionId }) }
    };
    const route = resolveFor(project, 'image', { caller });
    const slot = slotStatus(project, assetSlot(asset, use), route);
    const order = slot.generations.find(g => ['unknown','submitted','reserved'].includes(g.state));
    if (order) return { owner: 'agent', asset, use, stepKey: 'order:' + use + ':' + asset + ':' + order.id + ':' + order.state + ':' + (order.jobId ?? ''), generationId: order.id, jobId: order.jobId, message: '核对已有的参考图生成单，取得结果后交回原单。' };
    const candidate = slot.versions.filter(v => v.state === 'candidate').at(-1);
    if (candidate && project.media.reviewsFor([candidate.id]).at(-1)?.outcome === 'fail')
      return { owner: 'agent', asset, use, stepKey: 'repair:' + use + ':' + asset + ':' + candidate.id + ':' + slot.generations.length, tool: 'prepare_generation', args: { ...args, repairMediaId: candidate.id },
        message: '这张参考图已审片未通过。本轮直接准备返修提示词；云端需要单次许可时，立即展示返修确认卡。' };
    if (candidate?.submitted || candidate?.reviews?.at(-1)?.outcome === 'pass')
      return { asset, use, stepKey: 'submit:' + use + ':' + asset + ':' + candidate.id + ':' + (candidate.submitted ? '1' : '0'), ...candidateGuidance(args, candidate) };
    if (candidate) return { owner: 'agent', asset, use, stepKey: 'review:' + use + ':' + asset + ':' + candidate.id, tool: 'inspect_review_media', args: {projectId: args.projectId, mediaId: candidate.id},
      message: '已有这张图的候选。直接核对原候选和审片记录，通过后提交该版本审核。' };
    const localPolicy = project.policy?.('localAssetPolicy') ?? {};
    let files = localPolicy.mode === 'ai_always' ? [] : matchingReferences(project, asset, use);
    if (files.length > 1 && localPolicy.conflict === 'latest') {
      files = [files.slice().sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]];
    }
    if (files.length === 1) return { owner: 'agent', asset, use, stepKey: 'attach:' + use + ':' + asset + ':' + path.basename(files[0]), tool: 'attach_media', args: { ...args, path: files[0] },
      message: '作品内已有匹配参考图。核对内容与设定，制作任务中直接登记为候选并审片。' };
    if (!shot) return { owner: 'agent', asset, use, stepKey: 'master:' + asset, tool: 'prepare_generation',
      args: { ...args, ...(target.planId && { planId: target.planId }) }, message: '先准备场景主图，通过审核并可用后再生成机位图。' };
    // 已有候选、订单或本地素材时不为机位图补造主图。缺图时沿用原镜头的素材决策和授权路径。
    const request = requestFor(project, { asset: entry, use, assetsRevisionId, shotTarget: target, localChoices: files.length > 0 }, target.planId, caller);
    if (request.missingMaster) return referencePrep(project, target, request.missingMaster, caller);
    const shotBrief = shot.image_prompt || shot.action;
    if (localPolicy.mode === 'strict_local_only') {
      const options = files.length
        ? files.map(file => ({ label: '使用 ' + path.relative(project.root, file), send: `请核对 ${file} 是否符合${subject}，符合就登记并提交审核。` }))
        : [
            { label: '使用我提供的图片', send: `我会提供${subject}的图片或本机路径。收到后请核对构图、登记并送审。` },
            { label: '查看素材与出图设置', send: `请打开${subject}对应作品的设置页，查看或调整本地素材策略与出图权限。先不生成。` }
          ];
      return { asset, label, route: { ok: false, reason: '当前项目设为严格使用本地素材，不自动调用 AI 生成缺图', nextStep: '请提供本地图片或调整本地素材策略' },
        request, shotBrief, owner: 'user', options,
        message: subject + (files.length ? '有多份同名文件，请选择。' : '缺少参考图（当前项目严格使用本地素材，不自动调用 AI 生图）。'),
        decisionCall: { tool: 'complete_task', args: { action: 'show_choices', ...decision } } };
    }
    const permission = imagePermission(project, { ...target, asset: entry, shot: null, board: null, use, slot: assetSlot(asset, use) }, request, route, args, caller);
    if (permission?.confirmed) return { owner: 'agent', asset, use, stepKey: 'gen-perm:' + use + ':' + asset + ':' + permission.id + ':' + slot.generations.length, tool: 'prepare_generation', args, message: '本张参考图已获单次授权。读回准备结果，用指定操作编号继续。' };
    // (a picture the user already allowed by name is past this question)
    const ask = !files.length ? ownAssetsAsk(project) : null;
    if (ask) return { asset, label, owner: 'user', stepKey: 'own-assets', message: ask.message, decisionCall: ask.decisionCall,
      route: { ok: false, reason: '还没确认是否使用自己的素材', nextStep: '在对话中先确认图片来源' } };
    if (target.planId && route.ok && !files.length && project.policy?.('assetPrepPolicy')?.ownAssets !== 'own') {
      return { owner: 'agent', asset, use, stepKey: 'gen:' + use + ':' + asset + ':' + slot.generations.length, tool: 'prepare_generation', args,
        message: castAuto(project)
          ? `制作计划已就绪且出图工具可用，先准备并生成缺少的「${asset}」${label}，审片通过后继续当前镜头。`
          : `制作计划已就绪且出图工具可用，先准备并生成缺少的「${asset}」${label}；同批缺的图一起出，审片后合并送审，用户采纳后才用于出片。` };
    }
    const options = files.map(file => ({ label: '使用 ' + path.relative(project.root, file), send: `请核对 ${file} 是否符合${subject}，符合就登记并提交审核。` }));
    if (!options.length) {
      if (permission) options.push({ label: '仅允许本次出图', consent: true, send: `请按本次已确认的范围，将${permission.materials}交给 ${permission.recipient} 生成「${asset}」，登记并审片。` });
      if (route.ok) options.push({ label: '生成' + label, send: `请按作品已配置的出图方式为${subject}生成一版，完成后审片并提交审核。` });
      options.push({ label: '使用我提供的图片', send: `我会提供${subject}的图片或本机路径。收到后请核对构图、登记并送审。` });
      if (!route.ok && !permission) options.push({ label: '查看出图设置', send: `请打开${subject}对应作品的出图设置，说明当前模型需要哪些权限，由我选择。先不生成。` });
    }
    return { asset, label, permission, route: { ok: route.ok, reason: permission ? permission.materials + ' → ' + permission.recipient : route.reason, nextStep: route.nextStep }, request, shotBrief, owner: 'user', options,
      message: subject + (files.length ? '有多份同名文件，请选择。' : '缺少参考图。已核对候选、在途订单和作品内的同名文件，并准备了出图描述。'),
      decisionCall: { tool: 'complete_task', args: { action: 'show_choices', ...decision } } };
  }

  // What a generation would send: prompt text and the exact media versions to attach as references.
  function requestFor(project, target, planId, caller) {
    if (target.use === 'first_frame' && !shotNeedsFirstFrame(project, target.shot)) {
      const reason = !project.shotOptions().firstFrame
        ? '本作品已关闭首帧图。可直接准备镜头视频，需要出首帧时在项目设置开启。'
        : isBatch(target.shot?.video_prompt)
          ? '连场镜头跳过独立首帧绘制，请直接准备镜头视频。'
          : '本作品仅对独立起幅镜头生成首帧图，当前镜头沿用上一镜尾帧，请直接准备镜头视频。';
      throw new ProjectError('CONFLICT', reason,
        { preparation: { owner: 'agent', tool: 'get_shot_media', message: '按作品设置继续准备视频。', args: {
          projectId: project.manifest.projectId, episode: target.episode, shot: target.shot.id, ...(planId && {planId})
        } } });
    }
    const request = baseRequest(project, target, planId, caller);
    if (!target.repairMediaId) return request;
    const previous = project.media.getMedia(target.repairMediaId);
    const latest = project.media.listSlot(target.slot).versions.at(-1);
    const review = project.media.reviewsFor([previous.id]).at(-1);
    const unresolvedNotes = project.media.notesFor([previous.id]).filter(n => !n.resolved);
    if (!['image', 'video'].includes(previous.kind) || previous.slot !== target.slot || previous.id !== latest?.id ||
        !['candidate', 'rejected'].includes(previous.state) ||
        (previous.state !== 'rejected' && review?.outcome !== 'fail' && unresolvedNotes.length === 0))
      throw new ProjectError('CONFLICT', '返修来源、审片结论或当前版本已变化，请重新读取该位置的素材。');
    const name = (target.asset?.name || `第 ${target.shot.seq} 镜${previous.kind === 'video' ? '视频' : '首帧'}`) + ' v' + String(previous.number).padStart(3,'0');
    const evidence = review ? Object.values(review.checks || {}).filter(c => c.conclusion === 'fail').map(c => c.evidence) : [];
    const noteLines = unresolvedNotes.map(n => {
      const t = n.start != null ? `${n.start}${n.end != null ? '–' + n.end : ''}秒` : n.at != null ? `${n.at}秒` : '';
      return `${t ? `[${t}] ` : ''}${n.text}${n.hasOverlay ? '（见画面圈画批注图）' : ''}`;
    });
    const usableText = previous.usableRanges?.length
      ? '已标定可用区间（尽量保留）：' + previous.usableRanges.map(r => `${r.start}–${r.end}秒（${r.evidence}）`).join('；')
      : '';
    const feedback = [...new Set([previous.decision?.note, review?.note, ...evidence, ...(review?.reasons || []), ...noteLines, usableText].filter(Boolean))].join('\n');
    const visualRefs = unresolvedNotes.filter(n => n.hasOverlay).slice(-3).flatMap((n, idx) => {
      try {
        const p = project.media.noteOverlayPath(n.id);
        return fs.existsSync(p) ? [{ name: `批注图${idx + 1}`, role: 'repair_annotation', noteId: n.id, ...(n.at != null && { at: n.at }), text: n.text, path: p }] : [];
      } catch { return []; }
    });
    const baseRefs = previous.kind === 'image'
      ? [...(request.references || []).filter(ref => ref.mediaId !== previous.id),
          { name, role: 'repair_source', mediaId: previous.id, path: path.join(project.root, previous.file) }]
      : [...(request.references || [])];
    const references = [...baseRefs, ...visualRefs];
    const visualInstruction = visualRefs.length
      ? '；并对照批注图（role=repair_annotation）中圈画/箭头标出的位置做定点局部修改，未圈画区域的构图与细节保持不变'
      : '';
    // Keep raw feedback for inspection. Model adapters receive only the change
    // request, timecoded evidence and explicit keep ranges from this version.
    const gap = previous.kind === 'video' && target.shot && versionMatchesShot(project,target.shot,previous) === true
      ? actionGap(target.shot,review) : null;
    const priorities = [previous.decision?.note, noteLines.at(-1), gap?.target, evidence[0], usableText,
      ...evidence.slice(1), ...noteLines.slice(0,-1).reverse(),
      review?.note?.split(/(?:^|\n)(?:实见动作|实听台词|实际镜尾)[：:]/u)[0], ...(review?.reasons || [])].filter(Boolean);
    const focus = target.repairFocus ?? (previous.kind==='video' ? compactRepairNote({priorities}) : feedback);
    const maskMeta = readRepairMask(project.root, previous.id, target.repairMaskId);
    const maskTrack = repairMaskTrack(project.root, previous.id, maskMeta);
    const rangeInstruction = maskTrack
      ? '\n【局部跟踪区间】仅处理原片 ' + maskTrack.start + '–' + maskTrack.end + ' 秒，按 repair.maskTrack.frames 中的时间与遮罩定位，区间外保留原片。若当前工具不支持时序遮罩请停下说明。'
      : '';
    if (maskMeta?.maskPath) {
      const absMask = path.join(project.root, maskMeta.maskPath);
      if (fs.existsSync(absMask)) {
        references.push({ name: '局部重绘黑白二值遮罩（白色区域重绘，黑色区域严禁改动）', role: 'inpaint_mask', mediaId: previous.id, path: absMask, ...(maskMeta.at != null && { at: maskMeta.at }) });
      }
    }
    const maskInstruction = maskMeta?.maskPath
      ? `\n【Inpaint 局部重绘遮罩约束】仅重绘 role=inpaint_mask 白色区域（${maskMeta.prompt || '局部瑕疵修复'}），黑色遮罩覆盖的面部、服饰与背景像素必须保持一致。`
      : '';
    const vectorInstruction = maskMeta?.motionVectors?.promptDirective
      ? `\n${maskMeta.motionVectors.promptDirective}`
      : '';
    const repairSpec = {
      ...(gap && { actionGap:gap }),
      ...(target.repairFocus && {focus:target.repairFocus}),
      mediaId: previous.id,
      reviewId: review?.id ?? null,
      name,
      feedback,
      ...(maskMeta?.at != null && { maskAt: maskMeta.at }),
      ...(target.repairMaskId && { repairMaskId: target.repairMaskId }),
      ...(maskTrack && { maskTrack }),
      ...(maskMeta?.maskPath ? { inpaintMaskPath: path.join(project.root, maskMeta.maskPath), inpaintPrompt: maskMeta.prompt || '' } : {}),
      ...(maskMeta?.motionVectors ? { motionVectors: maskMeta.motionVectors } : {}),
      ...(visualRefs.length && { visualNotes: visualRefs.length }),
      ...(previous.usableRanges?.length && { usableRanges: previous.usableRanges })
    };
    const repaired = { ...request, repair: repairSpec,
      prompt: request.prompt + '\n\n参考「' + name + '」返修。保留符合上文设定的构图与细节' + visualInstruction + '。' +
        (focus ? '\n返修重点：' + focus : '') + (maskMeta?.at != null && previous.kind === 'video' ? '\n返修标注对应原片第 ' + maskMeta.at + ' 秒。' : '') + maskInstruction + rangeInstruction + vectorInstruction,
      references };
    return withParts(repaired, request.promptParts ? { ...request.promptParts, repair: {feedback:focus} } : null);
  }

  function creativeContext(project, target, previous, versions, reviews, assets) {
    const { shot, board, episode } = target;
    const portraits = createPortraitAssetCache(project);
    const issues = priorIssues(versions, reviews, v =>
      (v.current ?? versionMatchesShot(project, shot, v, portraits)) === true);
    return creativeContextFor({ shot, shots:board.shots, episode, assets, issues,
      blocking:content.accepted(project, 'blocking', episode)?.value,
      priorStory:episode > 1 ? content.accepted(project, 'story_state', episode - 1)?.value : null,
      observed:previous?.previousTailState });
  }

  function visualFor(project, target, source) {
    const visual = project.lineage?.shotObservation?.(source);
    if (!visual?.continuity) return visual;
    const { board, shot, episode, planId } = target;
    const prior = board.shots.find(s => s.seq === shot.seq - 1);
    const selected = adjacentInScene(prior,shot) &&
      continuityTake(project,episode,prior,planId ? project.plans.plan(planId) : null);
    if (selected?.id === visual.continuity.previousMediaId) return visual;
    // Re-cut or changed time line: the old comparison no longer describes this join.
    const { continuity, minimalDelta, issues, verdict, ...intrinsic } = visual;
    return { ...intrinsic, recheckContinuity:true };
  }
  function previousTailFor(project,episode,board,shot,plan) {
    if (shot.seq <= 1 || !shot.scene) return null;
    const previous=board.shots.find(s=>s.seq===shot.seq-1);
    if (!adjacentInScene(previous, shot)) return null;
    const take=continuityTake(project,episode,previous,plan);
    if (!take) return null;
    const reviewed = extractTailState(project.media.reviewsFor([take.id]));
    const observed = !reviewed && project.lineage?.shotObservation?.(take);
    const tailState = reviewed || observed?.tailState;
    if (tailState) return {previousTailState:{seq:previous.seq,mediaId:take.id,tailState,
      ...(observed && {findingId:observed.findingId})}};
    if (!['previous_tail','previous_reference'].includes(shot.first_frame_source)) return null;
    return {previousTailCheck:{tool:'inspect_review_media',
      args:{projectId:project.manifest.projectId,mediaId:take.id,evidence:'tail'}}};
  }
  const missingRefFallbackAllowed = project => project?.policy?.('assetPrepPolicy')?.missingRefMode === 'text_fallback';
  function textAnchorLines(missing, assets) {
    const lines = [];
    for (const m of missing) {
      const a = m.entry ?? assets.find(x => x.name === m.name);
      const bits = [a?.appearance, a?.costume, a?.description, a?.layout].map(v => String(v ?? '').trim()).filter(Boolean);
      lines.push(`- ${m.label}「${m.name}」：${bits.length ? bits.join('；') : '按剧本设定保持一致外观'}`);
    }
    return lines.length ? '【快速试拍文字锚定（尚无定妆/场景图，按设定文字生成）】\n' + lines.join('\n') : '';
  }

  function baseRequest(project, target, planId, caller) {
    const plan = planId ? project.plans.plan(planId) : null;
    const allowPassedRefs = Boolean(castAuto(project) && plan && plan.state === 'running' && (plan.template === 'delivery' || project.automationOptions().autoAdvance));
    const aspectRatio = project.policy?.('planDefaults')?.aspectRatio ?? 'portrait';
    const projectRatio = ratioStringOf(aspectRatio);
    const assets = assetsWithImages(project, target.assetsRevisionId, allowPassedRefs);
    const refMedia = refs => refs.filter(r => r.file).map(r => {
      const a = assets.find(x => x.name === r.name);
      return { name: r.name, role: r.role ?? (a?.type === 'scene' ? 'scene' : 'portrait'), mediaId: a?.image_media ?? null, path: path.join(project.root, r.file) };
    });
    if (target.asset) {
      if (target.use === 'sheet') {
        // Multi-view is drawn from the accepted portrait: same face and costume, only the viewing angle changes.
        const withImage = assets.find(a => a.name === target.asset.name);
        if (!withImage?.image_media) throw new ProjectError('NOT_FOUND', `「${target.asset.name}」还没有采纳的定妆照：多视图以定妆照为准，先在工作台采纳定妆照`);
        const out = assetImagePrompt({ ...withImage, type: 'character' }, assets, { kind: 'sheet' });
        return { prompt: out.prompt, references: refMedia(out.references ?? []), ratio: out.ratio ?? '16:9', portrait: withImage.image_media,
          note: '必须把所附定妆照作为参考图一起发送（图生图 / 参考图编辑），不能只发文字' };
      }
      const assetType = target.asset.type ?? 'character';
      const assetAspect = assetType === 'character' ? 'portrait' : aspectRatio;
      const assetDirector = assetType === 'scene' ? (content.accepted(project, 'director')?.value ?? null) : null;
      const out = assetImagePrompt({ ...target.asset, type: assetType }, assets, { kind: 'image', aspectRatio: assetAspect, director: assetDirector });
      // Only derived views with a known parent need this dependency. An approved
      // layout, a repair reference or explicit text fallback already suffices.
      if (assetType === 'scene' && target.use === 'portrait' && !out.references.length && !target.repairMediaId &&
          !target.localChoices && !missingRefFallbackAllowed(project)) {
        const parent = /^(.+)·.+$/.exec(target.asset.name)?.[1];
        const entry = parent && assets.find(a => a.type === 'scene' && a.name === parent);
        if (entry) {
          const missingMaster = { name: parent, use: 'portrait', entry, label: '场景主图' };
          if (target.shotTarget) return { missingMaster };
          const preparation = referencePrep(project, { ...target, planId }, missingMaster, caller);
          throw new ProjectError('NOT_FOUND', `「${target.asset.name}」须先有可用的场景主图「${parent}」，未预留机位图。`, { preparation });
        }
      }
      return { prompt: out.prompt, references: refMedia(out.references ?? []), ratio: out.ratio ?? ratioStringOf(assetAspect) };
    }
    const { shot, use, board } = target;
    const selectedView = viewFor(assets, shot);
    let fallbackMissing = [];
    if (use !== 'voice') {
      const missing = missingReferences(shot, assets, project, allowPassedRefs);
      if (missing.length) {
        if (missingRefFallbackAllowed(project)) {
          fallbackMissing = missing;
        } else {
          const first = missing[0];
          throw new ProjectError('NOT_FOUND', '第 ' + shot.seq + ' 镜缺少已采纳的' + first.label + '「' + first.name + '」', {
            missing:missing.map(({name,label}) => ({name,label})), preparation:referencePrep(project,target,first,caller)
          });
        }
      }
    }
    const anchorBlock = fallbackMissing.length ? textAnchorLines(fallbackMissing, assets) : '';
    const fallbackMeta = fallbackMissing.length
      ? { quickShootFallback: true, missingReferences: fallbackMissing.map(({ name, label }) => ({ name, label })) }
      : {};
    const previzUse = use === 'video' && target.usePrevizVideo !== false ? 'previz_video'
      : use === 'first_frame' && stillPrevizNeeded(project, shot) ? 'previz_still' : null;
    const binding = previzUse && previzRef(project, target.episode, shot, previzUse, previzPrint(shot));
    const previz = use === 'video' && target.usePrevizVideo == null && binding?.current === false ? null : binding;
    if (use === 'video' && target.usePrevizVideo === true && !previz)
      throw new ProjectError('NOT_FOUND', '本镜尚未挂载所选白模视频，请先用本地 Blender 预演并挂载');
    if (previz && !previz.current)
      throw new ProjectError('CONFLICT','分镜已改，须核对白模后重新挂载，或取下再准备',{nextStep:'读取 get_shot_media 的 previz，并用 attach_media 更新对应白模'});
    const frameDirector = content.accepted(project, 'director')?.value ?? null;
    if (use === 'last_frame') {
      const tailShot = {
        ...shot,
        image_prompt: shot.last_frame_prompt?.trim() || shot.end_state?.trim() || shot.action || shot.image_prompt || ''
      };
      const out = framePrompt(tailShot, assets, target.episode, { aspectRatio, director: frameDirector, tail: true });
      const references = refMedia((out.references ?? []).map(a => ({ name: a.name, file: a.file ?? a.image_file, role: a.type })));
      return {
        prompt: [
          '【尾帧锁定画面】这是本镜动作完成后的定格尾帧（先尾后首流程）。请画清终态站位、道具归属与全部环境细节，机位、焦段与光源严格稳定，作为后续剥离首帧的构图基准。',
          out.prompt,
          anchorBlock
        ].filter(Boolean).join('\n'),
        ratio: projectRatio,
        references, condensed: out.condensed ?? [], frameRole: 'last_frame', ...fallbackMeta
      };
    }
    if (use === 'first_frame') {
      const plan = planId ? project.plans.plan(planId) : null;
      const frameOrder = project.policy?.('firstFramePolicy')?.frameOrder ?? 'tail_first';
      const tailAnchor = frameOrder === 'tail_first' ? activeTailFrame(project, target, shot, assets, plan) : null;
      const out = framePrompt(shot, assets, target.episode, { aspectRatio, director: frameDirector, referenceOffset: tailAnchor ? 1 : 0 });
      const references = refMedia((out.references ?? []).map(a => ({ name: a.name, file: a.file ?? a.image_file, role: a.type })));
      if (previz) references.push(previz);
      if (tailAnchor) {
        references.unshift({
          name: '尾帧锚点',
          role: 'tail_anchor',
          mediaId: tailAnchor.id,
          path: path.join(project.root, tailAnchor.file)
        });
      }
      if (target.episode > 1 && references.length < 6) {
        const golden = pickGoldenAnchors(project, {
          names: shot.characters,
          scene: shot.scene,
          lightingTag: shot.lighting ?? shot.time_of_day ?? null,
          beforeEpisode: target.episode - 1,
          minScore: 4.0,
          limit: Math.min(2, 6 - references.length)
        });
        for (const g of golden) {
          if (!references.some(r => r.path === g.path || (r.mediaId && r.mediaId === g.mediaId))) {
            references.push({ name: `${g.assetName}跨集实拍锚点`, role: 'golden_anchor', mediaId: g.mediaId, path: g.path, fromEpisode: g.episode });
          }
        }
      }
      return { prompt: [
        tailAnchor ? '【先尾后首剥离约束】参考图1「尾帧锚点」为本镜已定型的尾帧画面。严格锁定其机位高度、焦段透视、光源方向与背景静态物体像素结构完全不变，仅将动作主体与动态道具回退剥离至本镜起始姿态。' : '',
        out.prompt,
        anchorBlock,
        previz ? '参考图' + (references.indexOf(previz) + 1) + '为本镜白模，只复现相机透视、站位、遮挡和持物关系。人物造型、材质与光影按定妆和场景参考。' + previz.legend : ''
      ].filter(Boolean).join('\n'),
        ratio: projectRatio,
        references, ...(tailAnchor && { tailAnchor: { mediaId: tailAnchor.id, path: path.join(project.root, tailAnchor.file) } }), condensed: out.condensed ?? [], ...fallbackMeta };
    }
    if (use === 'voice') {
      return { prompt: shot.line ?? '', speaker: shot.speaker ?? null, speechMode: shot.speech_mode ?? 'auto',
        references: [], note: shot.line ? '按 speaker 的声音样本合成这句台词；台词逐字使用' : '这一镜没有台词' };
    }
    // Video: the shot body plus portraits of visible characters, the scene image and, for previous_tail, the last take.
    const refs = buildCharacterRefs(project, shot, assets);
    const scene = selectedView?.asset?.image_media ? selectedView.asset
      : assets.find(x => x.type === 'scene' && x.name === shot.scene && x.image_media);
    if (scene && (selectedView?.asset?.image_media || !/特写|近景/.test(shot.framing ?? ''))) refs.push({ name: scene.name, role: 'scene', mediaId: scene.image_media, path: path.join(project.root, scene.image_file) });
    // 出镜道具有参考图就带上；没有图的在开拍前检查里提醒。视频模型一次最多收 9 张图，角色和场景优先。
    const MAX_VIDEO_REFS = 9;
    for (const name of shot.prop_refs ?? []) {
      const prop = assets.find(x => x.type === 'prop' && x.name === name && x.image_file);
      if (prop && refs.length < MAX_VIDEO_REFS) refs.push({ name: prop.name, role: 'prop', ...(prop.image_media ? { mediaId: prop.image_media } : {}), path: path.join(project.root, prop.image_file) });
    }
    // 站位参考：同场最近一条已采纳成片的最后一帧（见 staging-frame.js）。白模预演自带站位，不重复带。
    if (!previz && refs.length < MAX_VIDEO_REFS) {
      const anchor = stagingAnchor(board.shots, shot, before => continuityTake(project, target.episode, before, plan));
      const file = anchor && stagingFrame(project.root, shotFolder(target.episode, shot.id), anchor);
      if (file) refs.push({ name: '第 ' + anchor.shot.seq + ' 镜成片的最后一帧', role: 'staging', mediaId: anchor.media.id, path: file, fromShot: anchor.shot.seq });
    }
    // 跨集黄金实拍锚点（Visual Memory Bank）：第 2 集起在参考槽位有余量时自动召回同光效高分实拍首帧，抑制跨集漂移。
    if (!previz && target.episode > 1 && refs.length < MAX_VIDEO_REFS) {
      const golden = pickGoldenAnchors(project, {
        names: shot.characters,
        scene: shot.scene,
        lightingTag: shot.lighting ?? shot.time_of_day ?? null,
        beforeEpisode: target.episode - 1,
        minScore: 4.0,
        limit: Math.min(2, MAX_VIDEO_REFS - refs.length)
      });
      for (const g of golden) {
        if (refs.length < MAX_VIDEO_REFS && !refs.some(r => r.path === g.path || (r.mediaId && r.mediaId === g.mediaId))) {
          refs.push({ name: `${g.assetName}跨集实拍锚点`, role: 'golden_anchor', mediaId: g.mediaId, path: g.path, fromEpisode: g.episode });
        }
      }
    }
    let previous = null;
    const before = board.shots.find(s => s.seq === shot.seq - 1);
    if (!previz && shot.first_frame_source === 'previous_tail' && (!before || adjacentInScene(before,shot))) {
      const hit = before && continuityTake(project, target.episode, before, plan);
      previous = hit ? { shot: before.seq, mediaId: hit.id, path: path.join(project.root, hit.file), use: '取最后一帧作起幅' }
        : { shot: before?.seq ?? null, missing: true, message: '接上一镜尾帧：上一镜还没有采纳的视频，先完成上一镜' };
    }
    const allowPassedFrame = Boolean((plan && plan.state === 'running' && plan.template === 'delivery') || project.automationOptions().autoAdvance || project.policy?.('firstFramePolicy')?.autoAdvanceAfterPass);
    const own = project.media.listSlot(shotSlot(target.episode, shot.id, 'first_frame'));
    const acceptedFrame = own.versions.find(v => v.id === own.accepted && versionMatchesShot(project, shot, v, assets) !== false);
    const frame = shotNeedsFirstFrame(project, shot) ? (acceptedFrame ?? (allowPassedFrame ? cutSlot(project, target.episode, shot, 'first_frame', plan).selected : null)) : null;
    const tailFrame = (shotNeedsTailFrame(project, shot) || project.media.listSlot(shotSlot(target.episode, shot.id, 'last_frame')).accepted)
      ? activeTailFrame(project, target, shot, assets, plan) : null;

    let finalRefs = refs;
    let finalPrevious = previous;
    const authored = bracedDialogue(shotBody(shot), shot.line ?? '');
    const endState = shot.end_state?.trim();
    const videoBody = endState && !authored.includes('【落幅】') && !authored.includes(endState)
      ? authored + '\n【落幅】' + endState : authored;
    let finalPrompt = (previz ? '视频1为白模预演，按其站位、相机和动作时间拍摄；人物外观参考定妆照。' + previz.legend + '\n' : '')
      // 写作规范让作者把光线、表演和场景锁定词留给平台接上；这里就是接上的地方。
      + videoRequestText(videoBody, shot, { sceneLock: sceneLock(assets.find(x => x.type === 'scene' && x.name === shot.scene)) });
    let faceFallbackApplied = false;
    if (project.policy?.('retryPolicy')?.faceRejectFallback === 'retry_no_face') {
      const lastGen = project.media.listGenerations(target.slot).at(-1);
      if (lastGen?.state === 'failed' && faceReviewRejected(lastGen.reason)) {
        const strippedNames = refs.filter(r => r.role !== 'scene').map(r => r.name);
        finalRefs = refs.filter(r => r.role === 'scene');
        finalPrevious = null;
        finalPrompt = '【安全降级重拍】移除写实人物参考图与尾帧参考，仅保留场景参考并按文字设定描摹人物外貌与服饰。\n'
          + stripPromptImageTags(finalPrompt, strippedNames);
        faceFallbackApplied = true;
      }
    }
    if (!faceFallbackApplied && finalRefs.length) {
      finalPrompt = syncPromptImageTags(finalPrompt, finalRefs);
    }
    if (anchorBlock) finalPrompt = finalPrompt + '\n' + anchorBlock;
    finalPrompt = withoutSubmissionMark(finalPrompt);
    // 透传已采纳的导演总纲光学/影调摘要与画风核心词到视频编译器，避免美学总纲在出片前中途丢失。
    const acceptedDirector = content.accepted(project, 'director')?.value ?? null;
    const styleAsset = assets.find(x => x.type === 'style');
    const directorOptics = [
      acceptedDirector?.cinematography?.lens_strategy && String(acceptedDirector.cinematography.lens_strategy).trim().slice(0, 48),
      acceptedDirector?.lighting_and_color?.contrast_and_grain && String(acceptedDirector.lighting_and_color.contrast_and_grain).trim().slice(0, 48),
      !acceptedDirector && styleAsset?.description && String(styleAsset.description).trim().slice(0, 64),
    ].filter(Boolean).join('；');
    // 模型路由要等这里返回之后才定；把还没套格式的正文留着，定了路由再按模型换格式（见 formatForModel）。
    const plainParts = !previz && !anchorBlock && !faceFallbackApplied ? {
      body: withoutSubmissionMark(finalRefs.length ? syncPromptImageTags(videoBody, finalRefs) : videoBody),
      shot, extras: submissionExpression(shot, shotBody(shot)),
      sceneLock: sceneLock(assets.find(x => x.type === 'scene' && x.name === shot.scene)),
      directorOptics,
    } : null;
    return withParts({ prompt: finalPrompt, ratio: projectRatio,
      ...(previz && {referenceVideo:previz, referenceMode:'video_reference'}), references: finalRefs, previousTail: finalPrevious,
      ...(faceFallbackApplied && { faceFallbackApplied: true }),
      ...fallbackMeta,
      firstFrame: frame && !previz ? { mediaId: frame.id, path: path.join(project.root, frame.file), use: '构图参考' } : null,
      lastFrame: tailFrame && !previz && !faceFallbackApplied ? { mediaId: tailFrame.id, path: path.join(project.root, tailFrame.file), use: '尾帧约束' } : null,
      duration: shot.duration ?? null, speaker: shot.speaker ?? null, line: shot.line ?? null }, plainParts);
  }

  // promptParts 不进回执（不可枚举），只给 formatForModel 用。
  function withParts(request, parts) {
    if (parts) Object.defineProperty(request, 'promptParts', { value: parts, enumerable: false });
    return request;
  }
  // 分镜正文是与模型无关的写法；这里按实际路由换成该模型官方要求的格式（支持 H3 / Hailuo / Seedance / Kling / Wan / Veo / Vidu）。
  // 站位帧和道具图要在提示词里说明用途才有用，说明不了就不带。真的去掉了才留记录，让 Agent 看得到这次少了什么。
  function dropUnexplainedRefs(request, reason) {
    if (!Array.isArray(request?.references)) return;
    const removed = request.references.filter(r => r.role === 'staging' || r.role === 'prop');
    if (!removed.length) return;
    request.references = request.references.filter(r => !removed.includes(r));
    request.referencesRemoved = removed.map(r => ({ mediaId: r.mediaId, name: r.name, role: r.role,
      use: r.role === 'staging' ? '延续上一镜的站位和间距' : '道具造型', reason }));
  }
  function formatForModel(request, route) {
    const parts = request?.promptParts;
    if (!parts || !route?.ok) {
      // 白模预演、人脸降级和缺参考图时的文字补位都沿用通用提示词。
      dropUnexplainedRefs(request, parts ? '还没有可用的出片路线，提示词没有按型号重写'
        : request?.referenceVideo ? '这次用白模预演定站位和动作，提示词没有按型号重写'
        : request?.faceFallbackApplied ? '这次是人脸拦截后的降级稿，只保留场景参考'
        : '有角色缺参考图，改用文字描述补位，提示词没有按型号重写');
      return request;
    }
    const compiled = compileVideoPrompt(route, { ...parts, references: request.references ?? [], firstFrame: request.firstFrame ?? null, lastFrame: request.lastFrame ?? null });
    if (!compiled) {
      dropUnexplainedRefs(request, '当前路线的型号没有对应的写法，沿用通用提示词，没有位置交代这类参考的用途');
      return request;
    }
    if (!compiled.keepStagingPropRefs)
      dropUnexplainedRefs(request, (VIDEO_FAMILY_KNOWLEDGE[compiled.promptFormat]?.label ?? compiled.promptFormat) + ' 的写法不交代这类参考的用途');
    request.prompt = compiled.prompt;
    // Named model compilers rebuild the prompt. Preserve precisely the pinned
    // source interval and its local mask constraints through that rewrite.
    if (request.repair?.maskTrack) {
      const { start, end } = request.repair.maskTrack;
      request.prompt += '\n【局部跟踪区间】仅处理原片 ' + start + '–' + end + ' 秒，按 repair.maskTrack.frames 各时刻遮罩重绘白色区域。黑色区域和区间外保持原样。' +
        (request.repair.inpaintPrompt || '') + '。若当前工具不支持时序遮罩请停下说明。';
    }
    request.promptFormat = compiled.promptFormat;
    if (compiled.promptMode) request.promptMode = compiled.promptMode;
    if (compiled.modelParams) request.modelParams = { ...(request.modelParams || {}), ...compiled.modelParams };
    return request;
  }

  function routeForRequest(route, request) {
    if (!route.ok || !request.referenceVideo) return route;
    const model = route.model?.id || route.route?.modelId || '';
    if (/seedance[-_. ]*1(?:[._-]|$)/i.test(model))
      return {...route,ok:false,code:'REFERENCE_VIDEO_UNSUPPORTED',reason:'当前模型不能使用白模参考视频',nextStep:'选支持参考视频的模型，或取下本镜白模参考片'};
    if (!route.call) return route;
    return { ...route,call:{...route.call,requiredInput:'reference_video',
      steps:['查看所选模型的输入说明，确认支持参考视频。把 request.referenceVideo.path 作为第一段参考视频，人物和场景图按 references 添加。缺少参考视频输入时停下并告知用户，不可改为文本生成。',...(route.call.steps || [])]} };
  }

  const isInterruptedReserved = (g, caller = null) => {
    if (g.state !== 'reserved' || g.jobId) return false;
    if (runtimeContext?.bootId && g.inputs?.bootId && g.inputs.bootId !== runtimeContext.bootId) return true;
    const curSession = caller ? runtimeContext?.sessionFor?.(caller) : null;
    if (curSession && g.inputs?.sessionId && g.inputs.sessionId !== curSession) return true;
    return false;
  };
  const isStaleReserved = (g, caller = null) => g.state === 'reserved' && !g.jobId && (
    isInterruptedReserved(g, caller) ||
    (Number.isFinite(Date.parse(g.updated || g.created)) && (now() - Date.parse(g.updated || g.created) >= staleReserveMs))
  );

  // Status for one slot, named the same way on task cards and in MCP replies.
  function slotStatus(project, slot, route, caller = null) {
    const list = project.media.listSlot(slot);
    const gens = project.media.listGenerations(slot).map(g => isStaleReserved(g, caller)
      ? { ...g, stale: true, ...(isInterruptedReserved(g, caller) && { interruptedReserved: true }) }
      : g);
    const s = parseSlot(slot);
    const unknown = gens.find(g => g.state === 'unknown');
    const running = gens.filter(g => g.state === 'submitted' || (g.state === 'reserved' && !g.stale));
    const staleReserved = gens.filter(g => g.stale);
    const candidates = activeSlotCandidates(list);
    const budget = s.use === 'video' ? project.media.budget(slot, shotChancesFor(project), exemptLimitFor(project)) : null;
    let waiting = null;
    if (unknown) waiting = { reason: 'provider_unknown', message: `供应商结果待核对（任务 ${unknown.jobId ?? '未登记编号'}）`, nextStep: unknown.jobId ? '由提交它的 Agent 用原工具按任务编号查询，再用 record_generation 登记结果；查不到时保留 unknown，供应商明确失败才登记 failed' : '先核对会话与生成工具历史任务；确认未下单或失效时用 record_generation(action="failed") 结算' };
    else if (running.length) waiting = { reason: 'in_progress', message: `生成中（${running.length} 次）`, nextStep: '等待 Agent 交回结果' };
    else if (staleReserved.length) waiting = { reason: 'stale_reserved', generationId: staleReserved[0].id, message: `预留未提交（超时，${staleReserved.length} 次）`, nextStep: 'Agent 核对外部工具未下单后可调用 record_generation(action="release") 释放预留并退回自主额度；也可在工作台释放' };
    else if (candidates.length) waiting = { reason: 'waiting_author', message: `${candidates.length} 版待你审核`, nextStep: '打开这一镜的素材面板，对照后采纳或退回' };
    else if (route && !route.ok && !list.accepted) waiting = { reason: 'waiting_config', message: route.reason, nextStep: route.nextStep };
    else if (budget && budget.remaining <= 0 && !list.accepted) waiting = { reason: 'waiting_grant', message: `这一镜已自主出片 ${budget.used} 次`, nextStep: '在工作台为这一镜追加授权' };
    const reviewCandidates = list.versions.filter(v => v.state === 'candidate');
    if (reviewCandidates.length) {
      const latest = new Map(project.media.reviewsFor(reviewCandidates.map(v => v.id)).map(r => [r.media,r]));
      for (const item of reviewCandidates) item.reviews = latest.has(item.id) ? [latest.get(item.id)] : [];
    }
    return { slot, use: s.use, accepted: list.accepted, versions: list.versions, generations: gens, budget, waiting };
  }

  // Files the user saved into a shot's 外部编辑/ folder become candidates (same bytes only once).
  const scanned = new Map(); // file -> size:mtime already registered
  function scanExternal(project, episode, shotId) {
    const dir = path.join(project.root, shotFolder(episode, shotId), '外部编辑');
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return []; }
    const added = [];
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const file = path.join(dir, name);
      const info = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!info?.isFile() || info.size > MAX_BYTES.video) continue;
      const key = `${info.size}:${info.mtimeMs}`;
      if (scanned.get(file) === key) continue;
      const bytes = fs.readFileSync(file);
      const type = detectMedia(bytes);
      scanned.set(file, key);
      if (!type) continue;
      const use = { image: 'first_frame', video: 'video', audio: 'voice' }[type.kind];
      const out = project.media.addMedia(shotSlot(episode, shotId, use), bytes, { kind: type.kind, ext: type.ext.slice(1), mime: type.mime,
        source: 'external', actor: 'user:external', origin: path.relative(project.root, file).split(path.sep).join('/') });
      if (!out.duplicate) { adoptOwn(project, out, 'user:external'); added.push(project.media.getMedia(out.id)); }
    }
    return added;
  }

  // Media the user brings in themselves (workbench import, files dropped into 外部编辑/) is adopted at once.
  function adoptOwn(project, out, actor) {
    try { project.media.decide(out.id, 'accepted', { actor }); return true; }
    catch (error) { if (error.code !== 'CONFLICT') throw error; return false; }
  }

  function shotView(project, episode, board, shot, routes) {
    const uses = {};
    const options = project.shotOptions();
    const firstFrameRequired = shotNeedsFirstFrame(project, shot);
    const tailFrameRequired = shotNeedsTailFrame(project, shot);
    const getAssets = createPortraitAssetCache(project);
    for (const use of ['first_frame', 'last_frame', 'video', 'voice', 'motion_overlay']) {
      const st = slotStatus(project, shotSlot(episode, shot.id, use), USE_CAPABILITY[use] ? routes[USE_CAPABILITY[use]] : null);
      for (const v of st.versions) v.current = v.inputs?.fingerprint ? versionMatchesShot(project, shot, v, getAssets) : null;
      if (['video', 'first_frame', 'voice'].includes(use) && st.accepted) {
        const acc = st.versions.find(v => v.id === st.accepted);
        if (acc) {
          const impact = shotMediaImpact(project, episode, shot, acc, { boardShots: board?.shots ?? null });
          if (impact.reasons.length) {
            st.staleImpact = { mediaId: acc.id, reasons: impact.reasons };
            acc.staleReasons = impact.reasons;
          }
        }
      }
      if (use === 'first_frame' && !firstFrameRequired && !['provider_unknown', 'in_progress', 'stale_reserved'].includes(st.waiting?.reason)) st.waiting = null;
      if (use === 'last_frame') {
        if (!tailFrameRequired && !st.versions.length && !st.generations.length) continue;
        if (!tailFrameRequired && !['provider_unknown', 'in_progress', 'stale_reserved'].includes(st.waiting?.reason)) st.waiting = null;
      }
      if (use === 'motion_overlay' && !st.versions.length && !st.generations.length) continue;
      uses[use] = st;
    }
    let lineageHistory = null;
    const lineageIds = Array.isArray(shot.lineage_shot_ids) ? [...new Set(shot.lineage_shot_ids.filter(id => typeof id === 'string' && id && id !== shot.id))] : [];
    if (lineageIds.length) {
      const items = [];
      for (const oldId of lineageIds) {
        for (const use of ['video', 'first_frame', 'voice']) {
          const oldSlot = project.media.listSlot(shotSlot(episode, oldId, use));
          for (const v of oldSlot.versions) {
            items.push({ sourceShotId: oldId, use, mediaId: v.id, number: v.number, state: v.state, accepted: v.id === oldSlot.accepted, created: v.created ?? null });
          }
        }
      }
      if (items.length) lineageHistory = items;
    }
    return { id: shot.id, seq: shot.seq, folder: shotFolder(episode, shot.id), shotOptions: options,
      complexShot: isComplexShot(shot),
      ...(Array.isArray(shot.locked_fields) && shot.locked_fields.length ? { lockedFields: shot.locked_fields } : {}),
      ...(lineageHistory ? { lineageHistory } : {}),
      firstFramePolicy: project.policy?.('firstFramePolicy'), previzPolicy: project.policy?.('previzPolicy'),
      hasCurrentPrevizVideo: Boolean(previzRef(project, episode, shot, 'previz_video', previzPrint(shot))?.current), uses };
  }
  const routesFor = project => Object.fromEntries(['image', 'video', 'voice'].map(c => [c, resolveFor(project, c)]));
  function reportedFamily(project, versions) {
    for (const v of versions.toReversed()) {
      const raw = (v.generation && project.media.generation(v.generation)?.reportedModel) || v.inputs?.reportedModel || '';
      const family = raw && detectVideoModelFamily({ route: { modelId: raw } });
      if (family) return family;
    }
    return null;
  }

  async function readSource(project, input) {
    const sources = ['path', 'url', 'base64', 'buffer'].filter(k => input[k] != null);
    need(sources.length === 1, '交回素材须且只能给 path（本机文件）、url（https 地址）、base64 或二进制流其中之一');
    if (input.buffer != null) {
      const buf = Buffer.isBuffer(input.buffer) ? input.buffer : Buffer.from(input.buffer);
      need(buf.length > 0 && buf.length <= MAX_BYTES.video, '上传文件内容为空或过大');
      return { bytes: buf, origin: input.filename ? 'upload:' + String(input.filename).slice(0, 120) : 'upload' };
    }
    if (input.path != null) {
      need(typeof input.path === 'string' && path.isAbsolute(input.path), 'path 须为本机文件的绝对路径');
      let real;
      try { real = fs.realpathSync(input.path); } catch { throw new ProjectError('NOT_FOUND', '找不到文件：' + input.path); }
      const roots = allowedRoots(project);
      if (!roots.some(r => real === r || real.startsWith(r + path.sep))) {
        throw new ProjectError('FORBIDDEN', '只接收作品目录、临时目录、下载/桌面/影片/图片/音乐目录里的文件；其他位置请设置 OPENBACKLOT_MEDIA_DIRS', { allowed: roots });
      }
      const info = fs.statSync(real);
      need(info.isFile(), 'path 不是文件');
      need(info.size <= MAX_BYTES.video, '文件过大');
      return { bytes: fs.readFileSync(real), origin: real };
    }
    if (input.base64 != null) {
      need(typeof input.base64 === 'string' && input.base64.length <= 28 * 1024 * 1024, 'base64 内容不能超过约 20 MB，大文件请给 path 或 url');
      return { bytes: Buffer.from(input.base64, 'base64'), origin: input.filename ? 'upload:' + String(input.filename).slice(0, 120) : 'upload' };
    }
    let url;
    try { url = new URL(input.url); } catch { throw new ProjectError('INVALID', 'url 无效'); }
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    need(url.protocol === 'https:' || (url.protocol === 'http:' && loopback), 'url 须为 https 地址');
    let res;
    try { res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(10 * 60_000) }); }
    catch (error) { throw new ProjectError('FETCH_FAILED', '下载失败：' + error.message); }
    if (!res.ok) throw new ProjectError('FETCH_FAILED', `下载失败：HTTP ${res.status}`);
    const chunks = []; let size = 0;
    for await (const chunk of res.body) { size += chunk.length; if (size > MAX_BYTES.video) throw new ProjectError('INVALID', '文件过大'); chunks.push(chunk); }
    return { bytes: Buffer.concat(chunks), origin: url.origin + url.pathname };
  }

  return {
    // One shot: every use with its versions, generations, budget and waiting reason, plus the next request to send.
    getShotMedia(input, caller, scan = true) {
      const project = handle(input.projectId);
      const episode = episodeOf(input);
      const board = storyboard(project, episode, input.planId);
      const shot = findShot(board, input.shot);
      const external = scan ? scanExternal(project, episode, shot.id) : [];
      const routes = routesFor(project);
      const view = shotView(project, episode, board, shot, routes);
      const target = slotOf(project, { ...input, use: 'first_frame' });
      const plan = input.planId ? project.plans.plan(input.planId) : null;
      const allowPassedRefs = Boolean(castAuto(project) && plan && plan.state === 'running' && (plan.template === 'delivery' || project.automationOptions().autoAdvance));
      const passed = new Set();
      const assetMap = assetsWithImages(project, target.assetsRevisionId, allowPassedRefs, passed);
      const missing = missingReferences(shot, assetMap, project, allowPassedRefs);
      const textFallback = missingRefFallbackAllowed(project);
      const preparation = missing.length && !textFallback ? referencePrep(project, target, missing[0], caller) : null;
      const resolveShotMotionSource = () => {
        if (input.includeMotionSource !== true && !input.motionMediaId) return null;
        if (input.motionMediaId) {
          const m = project.media.getMedia(String(input.motionMediaId));
          const at = parseSlot(m.slot);
          need(at?.scope === 'shot' && at.episode === episode && at.shotId === shot.id, '指定的 motionMediaId 不属于当前镜头');
          return readMotionSourceOfMedia(project, m);
        }
        for (const u of ['video', 'motion_overlay']) {
          const slot = view.uses[u];
          if (!slot?.versions?.length) continue;
          const picked = (slot.accepted && slot.versions.find(v => v.id === slot.accepted && v.source === 'web-motion'))
            || slot.versions.slice().reverse().find(v => v.source === 'web-motion');
          if (picked) {
            const src = readMotionSourceOfMedia(project, picked);
            if (src) return src;
          }
        }
        return null;
      };
      const webMotionSource = resolveShotMotionSource();
      const shotState = { ...view, shot, preparation, firstFrameRequired: shotNeedsFirstFrame(project, shot),
        missingReferences: missing.map(({ name, label }) => ({ name, label })),
        ...(webMotionSource && { webMotionSource }),
        previz: { still: previzRef(project, episode, shot, 'previz_still', previzPrint(shot)),
          video: previzRef(project, episode, shot, 'previz_video', previzPrint(shot)), kit: previzKit(input.includePrevizKit === true) } };
      if (input.packet === true) {
        const wantedChars = new Set(Array.isArray(shot.characters) ? shot.characters : []);
        const acceptedRefs = [], passedRefs = [];
        const viewName = viewFor(assetMap,shot)?.asset?.name;
        const props = new Set(shot.prop_refs ?? []);
        const conflicts = new Set();
        const seenRefs = new Set();
        for (const a of assetMap) {
          const relevant = (a.type === 'character' && wantedChars.has(a.name)) ||
            (a.type === 'scene' && (a.name === shot.scene || a.name === viewName)) || (a.type === 'prop' && props.has(a.name));
          if (!relevant) continue;
          const key = a.type + '/' + a.name;
          if (seenRefs.has(key)) conflicts.add(a.name);
          seenRefs.add(key);
          if (a.image_file && a.image_media) {
            const list = passed.has(a.image_media) ? passedRefs : acceptedRefs;
            list.push({name:a.name,use:a.type === 'prop' ? 'prop' : 'portrait',mediaId:a.image_media,file:a.image_file});
          }
          if (a.type === 'character') {
            const sheet = acceptedVersion(project,assetSlot(a.name,'sheet'));
            if (sheet) acceptedRefs.push({name:a.name,use:'sheet',mediaId:sheet.id,file:sheet.file});
          }
        }
        const previous = previousTailFor(project,episode,board,shot,plan);
        const activeOrders = [];
        const compactUses = {};
        for (const [u, slot] of Object.entries(view.uses || {})) {
          for (const g of slot.generations || []) {
            if (['reserved', 'submitted', 'unknown'].includes(g.state)) {
              activeOrders.push({ id: g.id, use: u, state: g.state, ...(g.jobId && { jobId: g.jobId }) });
            }
          }
          const cands = activeSlotCandidates(slot, v => v.current !== false).map(v => ({ id: v.id, number: v.number, review: v.reviews?.at(-1)?.outcome ?? null }));
          if (slot.accepted || cands.length || slot.waiting) {
            compactUses[u] = {
              ...(slot.accepted && { accepted: slot.accepted }),
              ...(slot.accepted && slot.versions.some(v => v.id === slot.accepted && v.current === false) && { acceptedCurrent: false }),
              ...(cands.length && { candidates: cands }),
              ...(slot.waiting?.reason && { waiting: slot.waiting.reason })
            };
          }
        }
        const routeSummary = Object.fromEntries(
          ['image', 'video'].filter(k => routes[k]).map(k => [k, routes[k].ok
            ? { ok: true, chain: routes[k].chain }
            : { ok: false, code: routes[k].code, reason: routes[k].reason }])
        );
        const slimShot = {};
        for (const k of ['id', 'seq', 'duration', 'scene', 'characters', 'framing', 'camera', 'action', 'line', 'speaker', 'speech_mode', 'scene_view', 'code_template', 'first_frame_source', 'image_prompt', 'video_prompt', 'story_evidence', 'emotion', 'micro_acting', 'end_state']) {
          if (shot[k] !== undefined && shot[k] !== null && shot[k] !== '' && !(Array.isArray(shot[k]) && shot[k].length === 0)) {
            slimShot[k] = shot[k];
          }
        }
        const state = shotStateOf(shotState);
        const candidate = activeSlotCandidates(view.uses.video,v=>v.current !== false).at(-1);
        const review = candidate?.reviews?.at(-1);
        const failed = review?.outcome === 'fail' && !candidate.submitted;
        const adjacent = [];
        for (const offset of [-1,1]) {
          const other = board.shots.find(s=>s.seq === shot.seq + offset);
          if (!other) continue;
          const take = continuityTake(project,episode,other,plan);
          const duration = take && project.media.reviewsFor([take.id]).at(-1)?.footage?.duration;
          adjacent.push({seq:other.seq,shot:other.id,edge:offset<0?'tail':'head',
            ...(other.line && {line:other.line}),...(take ? {mediaId:take.id,state:take.state,
              ...(Number.isFinite(duration) && {duration})} : {missing:true})});
        }
        const facts = {kind:state.kind,use:state.use,remaining:view.uses.video.budget?.remaining,
          ...(state.candidate && {mediaId:state.candidate.id}),
          ...(review && {lastVideoReview:{mediaId:candidate.id,reviewId:review.id,outcome:review.outcome}}),
          ...(adjacent.length && {adjacent}),...(conflicts.size && {ambiguousRefs:[...conflicts]})};
        let guidance = shotStep(input, shotState, state);
        let visualObservation;
        if (scan && candidate?.current === true && !activeOrders.length) {
          const job = perception?.latestForMedia(input.projectId,candidate.id);
          if (job && !job.error && job.phase !== 'done' && job.packet?.mediaSha256 === candidate.digest &&
              job.packet.shotVideo && !job.packet.coverage.crop && !job.packet.coverage.window) {
            visualObservation = {mediaId:candidate.id,jobKey:job.key,phase:job.phase};
            if (state.kind === 'candidate' && state.use === 'video' && !candidate.submitted && review?.outcome !== 'pass')
              guidance = {owner:'agent',message:'本版正在隔离审片，无需重复派发。完成后按镜号续查。'};
          } else {
            visualObservation = visualFor(project,target,candidate);
          }
        }
        let reusable = [], splicePreview, trimPreview;
        if (!activeOrders.length && failed) {
          ({ reusable, splicePreview, trimPreview } = rescueFor(view.uses.video, shot, board.revision));
          const originalGuidance = guidance;
          const gap = candidate.current === true && actionGap(shot,review);
          if (gap) {
            facts.actionGap = gap;
            splicePreview = trimPreview = undefined;
            const match = findBeatSource(view.uses.video,candidate,gap);
            if (match) {
              reusable = [match];
              facts.reuseTarget = candidate.id;
              guidance = {owner:'agent', tool:'inspect_review_media', actionGap:gap,
                message:'先看第 ' + match.number + ' 版标记区间，核对“' + gap.beat + '”是否完整以及前后能否接上。仅本机抽帧，未试剪。',
                args:{projectId:input.projectId,mediaId:match.mediaId,compareMediaId:candidate.id,
                  evidence:'reuse',window:[match.start,match.end]}};
            } else {
              reusable = reusable.filter(r=>r.mediaId===candidate.id);
              guidance = {...guidance,actionGap:gap,message:gapMessage(gap) + '同镜其他版本未找到明确匹配的标记。'};
            }
          } else if (reusable.length) guidance = {...guidance,message:'已标记可用区间。动作与声画接点尚未核实，可本地试剪。'};
          if (splicePreview) guidance = {
            owner:'agent', tool:'attach_media', message:'两版标记区间覆盖本镜。可本地拼出候选，切点动作、光色和声音待复核。',
            args:{ projectId:input.projectId, episode, shot:shot.id, ...(input.planId && { planId:input.planId }),
              repairFromMediaId:splicePreview.openingMediaId, localRepair:{ spliceProposal:splicePreview.key },
              operationId:'splice-' + splicePreview.key, inspect:true }
          };
          if (trimPreview) guidance = {
            owner:'agent', tool:'attach_media', message:'核对保留段的动作与落幅。需要试剪时仅截取已标记区间，另存候选并初检。',
            args:{projectId:input.projectId,episode,shot:shot.id,...(input.planId && {planId:input.planId}),
              repairFromMediaId:trimPreview.mediaId,localRepair:{trimProposal:trimPreview.key},
              operationId:'trim-'+trimPreview.key,inspect:true}
          };
          if (state.kind === 'reference') guidance = originalGuidance;
        }
        // Generation and proposal validation share the resolved storyboard and asset library.
        // Resume can surface a local alternative without starting a new paid take.
        if (state.kind === 'missing' || (state.kind === 'failed' && !state.candidate.submitted &&
            !state.optionalPreviz && !reusable.length && !facts.actionGap && !preparation)) {
          facts.generation = {use:state.use,...(state.candidate && {repairMediaId:state.candidate.id})};
        }
        if (failed) {
          // Only propose edits backed by an actual, version-bound preview.
          facts.availableActions = activeOrders.length ? ['reconcile_order'] : [
            ...(trimPreview ? ['trim'] : []), ...(splicePreview ? ['splice'] : []),
            ...(reusable.length ? ['inspect_ranges'] : []),
            ...(facts.remaining > 0 && routes.video?.ok && candidate.current !== false ? ['prepare_repair'] : []),
            'review_storyboard'
          ];
        }
        const contextUse = state.use === 'first_frame' ? 'first_frame' : 'video';
        const versions = view.uses[contextUse].versions;
        let context;
        if (scan && !activeOrders.length) {
          const rejected = versions.filter(v => v.state === 'rejected').map(v => v.id);
          const reviews = versions.flatMap(v => v.reviews ?? []);
          if (rejected.length) reviews.push(...project.media.reviewsFor(rejected));
          context = creativeContext(project,target,previous,versions,reviews,assetMap);
        }
        return {
          workerPacket: true, facts,
          ...(context && { creativeContext:context }),
          ...(visualObservation && {visualObservation}),
          guidance,
          ...(reusable.length && { reusable }),
          ...(splicePreview && { splicePreview }),
          ...(trimPreview && { trimPreview }),
          ...(input.includePrevizKit === true && { previz: shotState.previz }),
          ...(webMotionSource && { webMotionSource }),
          projectId: project.manifest.projectId,
          episode,
          storyboardRevision: board.revision,
          shot: slimShot,
          ...(acceptedRefs.length && { acceptedRefs:acceptedRefs.filter(ref=>!conflicts.has(ref.name)) }),
          ...(passedRefs.length && { passedRefs:passedRefs.filter(ref=>!conflicts.has(ref.name)) }),
          ...previous,
          ...(activeOrders.length && { activeOrders }),
          ...(Object.keys(compactUses).length && { uses: compactUses }),
          ...(missing.length && { missingReferences: shotState.missingReferences }),
          routes: routeSummary,
          ...(preparation && { preparation }),
          ...(textFallback && missing.length ? { quickShootFallback: true } : {})
        };
      }
      const ids = Object.values(view.uses).flatMap(u => u.versions.map(v => v.id));
      return { projectId: project.manifest.projectId, episode, storyboardRevision: board.revision, ...shotState, shot: { ...shot },
        ...(textFallback && missing.length ? { quickShootFallback: true } : {}),
        notes: project.media.notesFor(ids), externalAdded: external.map(m => m.id) };
    },
    // The whole episode at a glance, for the storyboard page and the plan.
    getEpisodeMedia(input, scan = true) {
      const project = handle(input.projectId);
      const episode = episodeOf(input);
      const board = storyboard(project, episode, input.planId);
      const routes = routesFor(project);
      const shots = board.shots.map(shot => { if (scan) scanExternal(project, episode, shot.id); return shotView(project, episode, board, shot, routes); });
      return { projectId: project.manifest.projectId, episode, storyboardRevision: board.revision, shots,
        routes: Object.fromEntries(Object.entries(routes).map(([k, r]) => [k, { ok: r.ok, chain: r.chain ?? null, source: r.source ?? null, code: r.code ?? null, reason: r.reason ?? null, nextStep: r.nextStep ?? null }])) };
    },
    getMedia(input, caller) {
      if (input.audit === true) {
        need((!input.scope || input.scope === 'episode') && input.shot == null && input.generationId == null &&
          input.query == null && input.planId == null,'制作复盘按整集统计，使用 scope=episode 和 episode。');
        const project = handle(input.projectId);
        const episode = episodeOf(input);
        const board = storyboard(project,episode);
        // 必须看见的动作有没有原片证据。只读；没有明确要求的作品不出现这一段。
        const requirements = requirementReport(project,episode,board);
        // 换过哪些版本、当时记下的原因。只读；没换过版的不出现。
        const decisions = decisionTrail(project,episode,board);
        // 经验的依据：各型号在本作品里实际拍出的结果，和已经做过的返修。按整部作品算，只读；用户关了“反馈整理”就不出现。
        let experience = null;
        if (project.suggestions?.enabled?.() !== false) {
          try {
            const boardOf = n => n === episode ? board : storyboard(project,n);
            const models = modelOutcomes(project,boardOf), repairs = repairCases(project,boardOf);
            if (models || repairs.length) experience = {scope:'project',...(models && {models}),...(repairs.length && {repairs:repairs.slice(-12)})};
          } catch {}
        }
        return {projectId:input.projectId,episode,storyboardRevision:board.revision,
          audit:{...episodeAudit(project,episode,board),...(requirements && {requirements}),...(decisions && {decisions}),...(experience && {experience})}};
      }
      if (input.query !== undefined) {
        need(typeof input.query === 'string' && input.query.trim() && input.query.length <= 120 &&
          (!input.scope || input.scope === 'episode') && input.shot == null && input.generationId == null,
          '按画面查素材请提供 episode 和 1–120 字关键词，多个关键词用空格分隔。');
        const project = handle(input.projectId);
        const episode = episodeOf(input);
        const board = storyboard(project,episode,input.planId);
        return {projectId:input.projectId,episode,storyboardRevision:board.revision,
          footageSearch:searchFootage(project,episode,board,input.query.trim())};
      }
      if (input.generationId !== undefined) return readVideoTrace(handle(input.projectId),input);
      const scope = input.scope ?? (input.shot != null ? 'shot' : input.episode != null ? 'episode' : 'asset');
      if (scope === 'shot') return this.getShotMedia(input, caller);
      if (scope === 'episode') return this.getEpisodeMedia(input);
      if (scope === 'asset') return this.getAssetMedia(input);
      throw new ProjectError('INVALID', 'scope 须为 shot / episode / asset');
    },
    storeSuppliedMedia(input, caller) {
      userOnly(caller, '导入自带素材');
      need(typeof input.name === 'string' && input.name.length > 0 && input.name.length <= 200, '请选择有效文件名');
      const bytes = Buffer.isBuffer(input.buffer) ? input.buffer
        : typeof input.base64 === 'string' ? Buffer.from(input.base64, 'base64') : null;
      need(bytes, '缺少文件内容');
      need(bytes.length > 0 && bytes.length <= 200 * 1024 * 1024, '每份文件限 200 MB');
      const format = detectMedia(bytes);
      need(format, '无法识别图片、视频或音频格式');
      return handle(input.projectId).storeSuppliedMedia(input.name, bytes, format.kind);
    },
    exportAssetLibrary({ projectId, revisionId, format }) {
      need(format === 'zip' || format === 'json', '请选择 ZIP 或 JSON');
      need(typeof revisionId === 'string' && revisionId.length > 0, '缺少设定库版本');
      const project = handle(projectId);
      const revision = content.getRevisionContent(project, revisionId, null, { includeChecks: false });
      need(revision.kind === 'assets', '所选版本须为设定库');
      const assets = Array.isArray(revision.value) ? revision.value : revision.value?.assets;
      need(Array.isArray(assets), '设定库内容不是有效的设定列表');
      const title = project.manifest.title.replace(/[<>:"/\\|?*\x00-\x1f]/gu, '_');
      const state = { accepted: '已采纳', candidate: '候选' }[revision.state] ?? '历史版';
      const base = title + '-设定库-' + state + '-' + revision.id.slice(0, 8);
      const json = Buffer.from(JSON.stringify(assets, null, 2) + '\n');
      if (format === 'json') return { filename: base + '.json', mime: 'application/json; charset=utf-8', bytes: json };
      if (revision.state !== 'accepted') throw new ProjectError('CONFLICT', '素材包只对应当前已采纳的设定库，请刷新后重试');

      const entries = [{ name: '设定库.json', data: json }];
      const names = new Set(assets.map(asset => asset.name));
      for (const slot of project.media.listSlots('asset/')) {
        const target = parseSlot(slot.slot);
        if (!slot.accepted || !names.has(target?.name)) continue;
        const file = project.media.mediaPath(slot.accepted);
        if (!fs.existsSync(file)) throw new ProjectError('NOT_FOUND', '已采纳素材文件缺失：' + target.name + ' · ' + USE_LABEL[target.use]);
        entries.push({ name: '素材/' + target.name + '/' + path.basename(file), data: fs.readFileSync(file) });
      }
      return { filename: base + '.zip', mime: 'application/zip', bytes: buildZip(entries) };
    },
    getAssetMedia(input) {
      const project = handle(input.projectId);
      const names = Array.isArray(input.assetNames) && input.assetNames.length ? new Set(input.assetNames) : null;
      const assets = assetsOf(project, input.assetsRevisionId).filter(asset => !names || names.has(asset.name));
      const routes = routesFor(project);
      const supplied = project.suppliedMedia();
      const localPolicy = project.policy?.('localAssetPolicy') ?? {};
      const rules = localPolicy.suppliedRules ?? [];
      return { projectId: project.manifest.projectId, assetsRevisionId: input.assetsRevisionId ?? null, supplied, assets: assets.map(a => {
        let uses = {};
        const kinds = (a.type ?? 'character') === 'character' ? ASSET_USES : ASSET_USES.filter(u => u !== 'sheet');
        try { uses = Object.fromEntries(kinds.map(u => [u, slotStatus(project, assetSlot(a.name, u), routes[USE_CAPABILITY[u]])])); } catch {}
        // A multi-view drawn from a portrait that is no longer the accepted one is out of date.
        if (uses.sheet) {
          const portrait = uses.portrait?.accepted ?? null;
          uses.sheet.versions = uses.sheet.versions.map(v => ({ ...v, current: !v.inputs?.portrait || v.inputs.portrait === portrait }));
          if (!portrait && !uses.sheet.waiting) uses.sheet.waiting = { reason: 'waiting_portrait', message: '先采纳定妆照，多视图以它为准', nextStep: '在“定妆照”里采纳一版' };
        }
        const suppliedMatches = {};
        if (localPolicy.autoClaimSupplied !== false && localPolicy.mode !== 'ai_always') {
          for (const use of kinds) {
            if (use === 'voice_sample') {
              const hit = supplied.find(s => s.kind === 'audio' && (
                rules.find(r => (r.id && r.id === s.id) || r.name === s.name)?.assetName === a.name ||
                path.parse(s.name).name.normalize('NFC').replace(/[_-]?(声音样本|音色|声音)$/u, '') === a.name.normalize('NFC')
              ));
              if (hit) suppliedMatches.voice_sample = path.join(project.root, hit.file);
            } else {
              const hits = matchingReferences(project, a.name, use);
              if (hits.length) suppliedMatches[use] = hits[0];
            }
          }
        }
        return { name: a.name, type: a.type, uses, ...(Object.keys(suppliedMatches).length && { suppliedMatches }) };
      }) };
    },

    // Before generating: the route (optionally "仅本次使用" another model), the request text and references, the budget.
    confirmImage(input, caller) {
      userOnly(caller, '确认本次出图');
      const project = handle(input.projectId);
      const target = slotOf(project, input);
      const route = resolveFor(project, USE_CAPABILITY[target.use], { override: input.override ?? null });
      const request = requestFor(project, target, input.planId);
      const permission = imagePermission(project, target, request, route, input);
      if (!permission || permission.id !== input.id || permission.scope !== input.scope)
        throw new ProjectError('CONFLICT', '模型、材料或生成单已变化，请重新核对本次出图');
      project.confirmImagePermission(permission.id, permission.scope);
      return { confirmed: true, operationId: permission.id };
    },
    prepareGeneration(input, caller, packet = null) {
      const project = handle(input.projectId);
      const target = slotOf(project, input);
      const capability = USE_CAPABILITY[target.use];
      const request = requestFor(project, target, input.planId, caller);
      let route = routeForRequest(resolveFor(project, capability, { override: input.override ?? null, caller }),request);
      formatForModel(request, route);
      addPilotDirection(project, target, request);
      const direction = prepareVideo(project,target,request,route,input,caller?.actor);
      const permission = imagePermission(project, target, request, route, input, caller);
      if (permission?.confirmed) route = permittedRoute(project, route, caller, input);
      // With reference images the host call is an edit, not a text-only generation.
      if (route.ok && route.call?.capability === 'image.generate' && request.references?.length) route.call = { ...route.call, capability: 'image.edit' };
      const st = slotStatus(project, target.slot, route, caller);
      const requestKey = orderKey(direction, request, route);
      const activeOrders = st.generations.filter(g => ['reserved','submitted','unknown'].includes(g.state))
        .map(g => ({generationId:g.id, state:g.state, ...(g.jobId && {jobId:g.jobId}), ...(g.stale && {stale:true}),
          ...(g.inputs?.requestKey && {sameRequest:g.inputs.requestKey === requestKey})}));
      if (request.repair && st.waiting?.reason === 'waiting_author') st.waiting = null;
      const previzPolicy = project.policy?.('previzPolicy') ?? { videoMode: 'disabled', spatialFailThreshold: 2, maxPrevizPerShot: 1 };
      const slotVersions = target.use === 'video' && target.shot ? st.versions : [];
      const slotReviews = slotVersions.length ? project.media.reviewsFor(slotVersions.map(v => v.id)) : [];
      const previzCount = target.use === 'video' && target.shot
        ? project.media.listSlot(shotSlot(target.episode, target.shot.id, 'previz_video')).versions.length
        : 0;
      const failed = previzTrigger({ versions: slotVersions, reviews: slotReviews,
        complex: Boolean(target.shot && isComplexShot(target.shot)), policy: previzPolicy, previzCount });
      const actingFallback = input.includeDetails === true && target.use === 'video' && target.shot
        ? actingFailTrigger({
            versions: slotVersions,
            reviews: slotReviews,
            hasDialogue: Boolean(target.shot.line?.trim()),
            multiCast: (target.shot.characters?.length ?? 0) >= 2,
          })
        : null;
      // 常规推荐和失败分流共用同一个候选范围：已选路线加当前目录，和真实下单的检查同源。
      const wantsModelAdvice = target.use === 'video' && target.shot &&
        ((input.includeDetails === true && failed.total >= 2) || project.policy?.('planDefaults')?.multiModelRouting === true);
      let videoScope = null;
      if (wantsModelAdvice) { try { videoScope = videoScopeFor?.(project, route) ?? null; } catch {} }
      const adviceScope = {
        availableFamilies: videoScope?.families ?? null,
        scopeNote: videoScope?.note ?? null,
        // 路线没有指定型号时，以最近一版登记的实际型号为准，免得把刚失败的型号当成“可换的另一个”。
        currentFamily: videoScope?.current ?? detectVideoModelFamily(route) ?? (wantsModelAdvice ? reportedFamily(project, slotVersions) : null),
        requirements: {
          refImages: Array.isArray(request.references) ? request.references.length : 0,
          nativeAudio: route?.route?.nativeAudio === true && Boolean(target.shot?.line?.trim()) && target.shot?.speech_mode !== 'voiceover'
        }
      };
      // 经验只在用得上的时候才算：连续失败要分流，或开了按镜头选型号。用户关掉“反馈整理”后一概不用，流程照旧。
      const boardOf = n => storyboard(project, n);
      const useExperience = wantsModelAdvice && project.suggestions?.enabled?.() !== false;
      let outcomeStats = [];
      let workspaceOutcomeStats = [];
      if (useExperience) {
        try { outcomeStats = matrixStats(modelOutcomes(project, boardOf)); } catch {}
        try { workspaceOutcomeStats = workspaceModelOutcomes(project.manifest.projectId) ?? []; } catch {}
      }
      let failureStrategy = input.includeDetails === true && target.use === 'video' && target.shot && failed.total >= 2
        ? recommendFailureStrategy({
            shot: target.shot,
            versions: slotVersions,
            reviews: slotReviews,
            ...adviceScope,
            outcomeStats,
            workspaceOutcomeStats,
            policy: previzPolicy,
            previzCount,
            hasUsablePartial: slotVersions.some(v => Array.isArray(v.usableRanges) && v.usableRanges.length > 0)
          })
        : null;
      if (failureStrategy && useExperience) {
        // 这一镜反复出的是哪类问题，本作品里同类问题上次是怎么处理的。没有先例就不附。
        const kind = Object.entries(failureStrategy.counts).sort((a, b) => b[1] - a[1]).find(([, n]) => n > 0)?.[0];
        try { const precedent = kind && precedentFor(repairCases(project, boardOf), kind); if (precedent) failureStrategy = { ...failureStrategy, precedent }; } catch {}
      }
      const maxPreviz = Math.max(1, Number(previzPolicy.maxPrevizPerShot ?? 1) || 1);
      const policyPreviz = previzCount < maxPreviz && (previzPolicy.videoMode === 'always' ||
        (previzPolicy.videoMode === 'complex_shots' && target.shot && isComplexShot(target.shot)));
      const previzDecisionMode = previzPolicy.videoMode === 'disabled' ? 'disabled'
        : policyPreviz || failed.triggered ? 'recommended'
        : 'disabled';
      const previzInstruction = previzDecisionMode === 'disabled'
        ? (failed.capped
          ? '本镜白模预演已达上限（不重复渲染 Blender），请直接基于已有参考优化提示词出片。'
          : '当前镜头无需白模视频预演，请直接按分镜出片。')
        : failed.triggered && !request.referenceVideo
          ? `本镜有 ${failed.count} 版未通过且触发白模阈值。可对照失败证据决定是否做 1 次白模预演（get_media(scope="shot", includePrevizKit=true)），否则直接修订出片。`
          : '按本项目白模触发策略，当前镜头符合前置预演条件：可调 get_media(scope="shot", includePrevizKit=true) 做 1 次等长白模预演并挂载后再出片。';
      const pd = project.policy?.('planDefaults') ?? {};
      const activeRedlines = Array.isArray(pd.redlines) ? pd.redlines.filter(Boolean) : [];
      const warnRatio = Number(pd.budgetWarnRatio ?? 0.8);
      let budgetWarning = null;
      if (target.use === 'video' && st.budget?.limit > 0 && st.budget.used / st.budget.limit >= warnRatio) {
        budgetWarning = `第 ${target.shot?.seq ?? ''} 镜自主额度已使用 ${st.budget.used}/${st.budget.limit}，优先尝试本地 FFmpeg 微创修补（attach_media.localRepair），无效再消耗付费额度重拍。`;
      } else if (target.episode != null && pd.episodeMaxCalls > 0) {
        const epUsed = project.media.listGenerations(`shot/E${String(target.episode).padStart(3, '0')}/`).filter(g => g.state !== 'released').length;
        if (epUsed / pd.episodeMaxCalls >= warnRatio) {
          budgetWarning = `第 ${target.episode} 集生成调用已达单集预算 ${epUsed}/${pd.episodeMaxCalls}，注意优先本地代码修补与复用已有素材。`;
        }
      }
      if (budgetWarning && request.repair?.actionGap)
        budgetWarning = budgetWarning.split('，')[0] + '。核对已有素材能否补足动作，未授权不补拍。';
      const localRepairFirst = Boolean(request.repair && !request.repair.actionGap && target.use === 'video');
      const framingWarnings = [];
      const gateRequired = shotGateCheck(project, target, framingWarnings);
      const warningReview = boardWarningReview(project, target);
      const ownAssets = target.asset && target.use === 'portrait' && !request.repair && !permission?.confirmed ? ownAssetsAsk(project) : null;
      let modelMatrixAdvice = null;
      if (target.use === 'video' && target.shot && pd.multiModelRouting === true) {
        try {
          modelMatrixAdvice = recommendModelRoute({
            shot: target.shot,
            ...adviceScope,
            outcomeStats,
            workspaceOutcomeStats
          });
        } catch {}
      }
      let shotTier = null;
      let localRenderCall = null;
      if (target.use === 'video' && target.shot) {
        try {
          const dir = content.accepted(project, 'director')?.value ?? null;
          shotTier = classifySingleShotTier(target.board?.shots ?? [target.shot], target.shot.id ?? target.shot.seq, { director: dir }).shotTier;
          if (shotTier?.tierId === 'static_25d' && !request.repair?.actionGap) {
            const ffList = project.media.listSlot(shotSlot(target.episode, target.shot.id, 'first_frame'));
            const ff = ffList.versions.find(v => v.id === ffList.accepted) ?? ffList.versions.at(-1) ?? null;
            localRenderCall = {
              eligible: true,
              ready: Boolean(ff),
              firstFrameMediaId: ff?.id ?? null,
              tool: 'attach_media',
              args: {
                projectId: project.manifest.projectId,
                episode: target.episode,
                shot: target.shot.seq,
                use: 'video',
                ...(ff ? { repairFromMediaId: ff.id } : {}),
                static25d: { motionPreset: 'auto' }
              },
              note: ff
                ? '本镜属于 Tier 1 低动态镜且已有首帧图，可直接调用 attach_media(static25d={...}) 本机零视频 API 费用直出 2.5D 成片'
                : '本镜属于 Tier 1 低动态镜，可先出首帧图再用 attach_media(static25d={...}) 零视频 API 费用直出'
            };
          }
        } catch {}
      }
      const previous = packet ? {previousTailState:packet.previousTailState,previousTailCheck:packet.previousTailCheck}
        : target.use !== 'voice' && target.shot &&
        previousTailFor(project,target.episode,target.board,target.shot,input.planId ? project.plans.plan(input.planId) : null);
      const repairSource = target.use === 'video' && target.repairMediaId && st.versions.find(v => v.id === target.repairMediaId);
      const visualObservation = repairSource && versionMatchesShot(project,target.shot,repairSource) === true &&
        (packet?.visualObservation ?? visualFor(project,target,repairSource));
      const context = target.shot && target.use !== 'voice' && !activeOrders.length &&
        (packet?.creativeContext ?? creativeContext(project,target,previous,st.versions,
          target.use === 'video' ? slotReviews : project.media.reviewsFor(st.versions.map(v => v.id)),
          assetsOf(project,target.assetsRevisionId)));
      let modelBlockHint = null;
      if (target.use === 'video' && route?.ok && !request.faceFallbackApplied) {
        const curFamily = detectVideoModelFamily(route);
        if (curFamily && curFamily !== 'generic') {
          const priorFaceBlock = project.media.listGenerations('shot/').find(g =>
            g.state === 'failed' && faceReviewRejected(g.reason)
            && detectVideoModelFamily(g.reportedModel || g.route) === curFamily
          );
          if (priorFaceBlock) {
            modelBlockHint = {
              blockedFamily: curFamily,
              generationId: priorFaceBlock.id,
              reason: `本作定妆参考图曾在 ${curFamily} 触发真人隐私风控拒单，建议优先改用已验证的备选模型（如 MiniMax），避免再次拒单消耗重试额度与上下文。`
            };
          }
        }
      }
      return { projectId: project.manifest.projectId, slot: target.slot, use: target.use, label: USE_LABEL[target.use], capability,
        ...previous,
        ...(context && { creativeContext:context }),
        ...(visualObservation && {visualObservation}),
        ...(direction && { direction:direction.summary }),
        ...(activeOrders.length && { activeOrders }),
        ...(ownAssets && { ownAssets: { message: ownAssets.message, decisionCall: ownAssets.decisionCall } }),
        shot: target.shot ? { id: target.shot.id, seq: target.shot.seq,
          ...(target.use === 'video' && focusFor(target.shot)) } : null, asset: target.asset?.name ?? null,
        ...preferenceSnapshot(project, capability), ...(permission && { permission }), assetsRevisionId: target.assetsRevisionId ?? null, route, onlyThisTime: Boolean(input.override), request, budget: st.budget, waiting: st.waiting,
        ...(activeRedlines.length ? { activeRedlines } : {}),
        ...(budgetWarning ? { budgetWarning } : {}),
        ...(localRepairFirst ? { localRepairFirst: true } : {}),
        ...(gateRequired ? { gateRequired } : {}),
        ...(framingWarnings.length ? { framingWarnings } : {}),
        ...(warningReview && { warningReview }),
        ...(shotTier ? { shotTier } : {}),
        ...(localRenderCall ? { localRenderCall } : {}),
        ...(modelMatrixAdvice ? { modelMatrixAdvice } : {}),
        ...(modelBlockHint ? { modelBlockHint } : {}),
        ...(target.use === 'video' && { previzDecision: {
          owner: 'agent', mode: previzDecisionMode, usingReference: Boolean(request.referenceVideo),
          instruction: previzInstruction,
          ...(policyPreviz && {byPolicy:true}),
          ...(failed.total ? { failedTakes: failed.total } : {})
        } }),
        ...(actingFallback?.triggered ? { actingFallback: {
          count: actingFallback.count,
          message: `本镜已连续 ${actingFallback.count} 次因表演/口型/审美问题未通过，可对照历史版本评估其他拍法`,
          alternatives: actingFallback.alternatives
        } } : {}),
        ...(failureStrategy ? { failureStrategy } : {}),
        next: warningReview ? warningReview.guidance.message : gateRequired?.enforced
          ? `第 ${gateRequired.seq} 镜须先按 gateRequired.args 调用 inspect_stage 核对文字，提交通过后再预留。`
          : route.ok
          ? '先 record_generation(action="reserve") 预留并拿到 generationId；提交到所选工具后 action="submitted" 登记 jobId 与回报型号；拿到结果用 attach_media 带 generationId 交回；若有 tokenReceipt 一并传入；失败用 action="failed"；不确定是否提交成功或结果丢失用 action="unknown"（之后只查询，不重提）'
          : `暂停：${route.reason}。${route.nextStep}` };
    },
    // The generation ledger. Reserve before ordering, record the job ID after, then the outcome.
    recordGeneration(input, caller) {
      const project = handle(input.projectId);
      const actor = caller?.actor ?? null;
      const action = input.action;
      if (action === 'receipt') {
        need(typeof input.generationId === 'string' && typeof input.jobId === 'string','补记须提供原 generationId 和 jobId');
        const trace = project.media.videoTrace(input.generationId);
        const submission = project.media.logSubmission(input.generationId,input.jobId,submittedVideo(input.submission,trace));
        return { projectId:input.projectId,generationId:input.generationId,submission };
      }
      need(input.submission === undefined || action === 'submitted','提交回执须用 submitted 或 receipt');
      if (action === 'usage') {
        need(typeof input.generationId === 'string', '缺少 generationId');
        return { projectId: input.projectId, generation: project.media.reportTokenReceipt(input.generationId, input.tokenReceipt, input.operationId) };
      }
      need(action !== 'reserve' || input.tokenReceipt === undefined, '请在下单后绑定用量回执');
      need(['reserve', 'submitted', 'failed', 'unknown', 'release'].includes(action), 'action 须为 reserve / submitted / failed / unknown / release');
      if (action === 'reserve') {
        const target = slotOf(project, input);
        const capability = USE_CAPABILITY[target.use];
        const request = requestFor(project, target, input.planId, caller);
        let route = routeForRequest(resolveFor(project, capability, { override: input.override ?? null, caller }),request);
        formatForModel(request, route);
        addPilotDirection(project, target, request);
        const direction = prepareVideo(project,target,request,route,input,caller?.actor);
        const permission = imagePermission(project, target, request, route, input, caller);
        if (permission?.confirmed && permission.id === input.operationId) route = permittedRoute(project, route, caller, input);
        if (!route.ok) throw new ProjectError(route.code, route.reason, { nextStep: route.nextStep, settings: route.settings,
          ...(route.localOnly && { localOnly: true }), ...(route.provider && { provider: route.provider, capability }) });
        if (project.policy?.('planDefaults')?.enforceTextGate === true) {
          const gateRequired = shotGateCheck(project, target);
          if (gateRequired) {
            throw new ProjectError('CONFLICT', `第 ${gateRequired.seq} 镜命中出片前文字关（${gateRequired.why.join('、')}），请先用 inspect_stage(kind="gate", episode=${target.episode}, seq=${gateRequired.seq}) 核对并提交后下单`, { gateRequired });
          }
        }
        const warningReview = boardWarningReview(project, target);
        if (warningReview && caller?.kind === 'host' && !(input.operationId && project.media.hasOperation(input.operationId)))
          throw new ProjectError('STORYBOARD_REPAIR_REQUIRED', warningReview.guidance.message, { warnings: warningReview.issues, guidance: warningReview.guidance });
        const inputs = { use: target.use, ...(target.shot ? { storyboardRevision: target.board.revision, shotId: target.shot.id, seq: target.shot.seq, fingerprint: shotPrint(target.shot), shotInputs: shotInputs(target.shot) } : { asset: target.asset.name }) };
        if (request.repair) {
          const { mediaId, reviewId, repairMaskId, maskAt, maskTrack } = request.repair;
          inputs.repair = { mediaId, reviewId, ...(repairMaskId && { repairMaskId }),
            ...(maskAt != null && { maskAt }),
            ...(maskTrack && { maskTrack: { id: maskTrack.id, start: maskTrack.start, end: maskTrack.end } }) };
        }
        if (direction) {
          inputs.requestKey = direction.summary.requestKey;
          inputs.promptChoice = direction.summary.choice;
        }
        if (permission?.confirmed) inputs.imagePermission = { id: permission.id, scope: permission.scope };
        if (target.assetsRevisionId) inputs.assetsRevisionId = target.assetsRevisionId;
        inputs.references = (request.references ?? []).map(r => r.mediaId).filter(Boolean);
        if (request.referenceVideo) inputs.referenceVideo = request.referenceVideo.mediaId;
        if (request.firstFrame?.mediaId) inputs.firstFrame = request.firstFrame.mediaId;
        if (request.lastFrame?.mediaId) inputs.lastFrame = request.lastFrame.mediaId;
        if (request.previousTail?.mediaId) inputs.previousTail = request.previousTail.mediaId;
        if (request.portrait) inputs.portrait = request.portrait;
        // An order under a per-shot plan: the plan must be running, on this shot, with allowance left.
        // A retried reservation (same operationId) is answered from the ledger without checking again.
        if (input.planId != null) {
          need(typeof input.planId === 'string', 'planId 无效');
          if (!(input.operationId && project.media.hasOperation(input.operationId))) guardReserve?.(project, input.planId, target.slot, input.usePrevizVideo);
          inputs.planId = input.planId;
        } else if (target.shot && target.use !== 'voice') {
          // An order placed without naming a plan while this episode's plan is running still belongs to that plan:
          // the result leads back into it instead of opening a second, plan-less track.
          const plan = project.plans.plans().find(p => p.state === 'running' && ['shots', 'delivery'].includes(p.template)
            && p.spec?.episode === target.episode
            && (p.spec.shotIds ? p.spec.shotIds.includes(target.shot.id) : (target.shot.seq >= (p.spec.fromSeq ?? 1) && target.shot.seq <= (p.spec.throughSeq ?? Infinity)))
            && (!p.spec.boardRevision || p.spec.boardRevision === target.board.revision));
          if (plan && input.autonomous === false) {
            // The user asked for this take by name: it rides along with the plan without using the plan's own allowance.
            inputs.planId = plan.id;
            inputs.planAttached = 'user';
          } else if (plan) {
            // A missing planId is not a way to bypass the running plan's cursor or budget.
            // Keep the same plan binding on replay so the ledger sees identical inputs.
            if (!(input.operationId && project.media.hasOperation(input.operationId))) guardReserve?.(project, plan.id, target.slot, input.usePrevizVideo);
            inputs.planId = plan.id;
            inputs.planAttached = 'auto';
          }
        }
        const chances = shotChancesFor(project);
        const exemptLimit = exemptLimitFor(project);
        const curSession = runtimeContext?.sessionFor?.(caller) ?? null;
        const runtimeMeta = {
          // Existing image and voice operation IDs predate request keys. Preserve their replay digest.
          ...(!direction && { requestKey: orderKey(direction, request, route) }),
          ...(runtimeContext?.bootId && { bootId: runtimeContext.bootId }),
          ...(curSession && { sessionId: curSession })
        };
        const g = project.media.reserve(target.slot, { capability, videoRequest:direction?.trace, autonomous: input.autonomous !== false, route: { ...route.route, source: route.source, chain: route.chain ?? null },
          once: Boolean(input.override || permission?.confirmed), inputs, runtimeMeta, preferenceKey: input.preferenceKey,
          resolvePreferences: () => {
            const snapshot = preferenceSnapshot(project, capability);
            if (input.preferenceKey != null && input.preferenceKey !== snapshot.preferenceKey) throw new ProjectError('CONFLICT', '创作偏好已有更新，请重新准备生成');
            return snapshot.preferences;
          }, actor, operationId: input.operationId, limit: target.use === 'video' ? chances : null, exemptLimit });
        return { projectId: project.manifest.projectId, generation: g, reserved: g.state === 'reserved' && !g.replayed, ...(g.replayed && {replayed:true}), ...(direction && { direction:direction.summary }), budget: target.use === 'video' ? project.media.budget(target.slot, chances, exemptLimit) : null,
          ...(g.inputs?.planAttached && { attachedPlan: { id: g.inputs.planId, title: project.plans.plan(g.inputs.planId).title, counted: g.inputs.planAttached !== 'user' } }) };
      }
      need(typeof input.generationId === 'string', '缺少 generationId');
      let next = { submitted: 'submitted', failed: 'failed', unknown: 'unknown', release: 'released' }[action];
      // Stopped at the host's file-handoff prompt before anything was ordered: the attempt is given back, not counted as a failed take.
      const prior = action === 'failed' && handoffBlocked(input.reason) ? project.media.generation(input.generationId) : null;
      const notOrdered = Boolean(prior && prior.state === 'reserved' && !prior.jobId);
      if (notOrdered) next = 'released';
      if (action === 'failed') {
        const cur = project.media.generation(input.generationId);
        if (cur?.state === 'submitted' && cur.jobId && NOT_ORDERED_CLAIM.test(String(input.reason ?? '')) && input.providerFailed !== true) {
          throw new ProjectError('CONFLICT', `这条记录已登记任务编号 ${cur.jobId}，说明已经下单，不能按“没有下单”记失败。`, {
            jobId: cur.jobId, generationId: cur.id,
            preparation: { owner: 'agent', generationId: cur.id, jobId: cur.jobId,
              message: `先用原生成工具按任务编号 ${cur.jobId} 查询：出了结果就用原 generationId 交回；供应商确认失败再带 providerFailed=true 登记 failed；查不到就登记 unknown。不要重新下单。` } });
        }
      }
      if (action === 'submitted') need(typeof input.jobId === 'string' && input.jobId.trim() && input.jobId.length <= 200, '登记提交须给 jobId');
      const retryable = action === 'failed' ? (input.retryable ?? retryableVideoFailure(String(input.reason ?? ''))) : undefined;
      const g = project.media.updateGeneration(input.generationId, next, { jobId: input.jobId, reportedModel: input.reportedModel, reason: input.reason, retryable, tokenReceipt: input.tokenReceipt, actor, operationId: input.operationId });
      // The external job already exists. A bad optional receipt must never lose that job ID.
      let submission,submissionError;
      if (action === 'submitted' && input.submission !== undefined) {
        try {
          const trace = project.media.videoTrace(g.id);
          submission = project.media.logSubmission(g.id,g.jobId,submittedVideo(input.submission,trace));
        } catch (error) {
          submissionError = {code:error.code ?? 'FAILED',message:error.message};
        }
      }
      const parsed = parseSlot(g.slot);
      const faceHint = action === 'failed' && faceReviewRejected(input.reason) && project.policy?.('retryPolicy')?.faceRejectFallback === 'retry_no_face'
        ? '已命中人脸拦截回退策略：可改用纯文字描述与非写实造型重试，或移除写实人物参考。' : null;
      return { projectId: project.manifest.projectId, generation: g, ...(g.replayed && {replayed:true}), ...(submission && {submission}), ...(submissionError && {submissionError}), ...(notOrdered && { notOrdered: true }), ...(faceHint && { next: faceHint }),
        ...(parsed?.use === 'video' ? { budget: project.media.budget(g.slot, shotChancesFor(project), exemptLimitFor(project)) } : {}) };
    },
    // A result or an existing file handed back as a candidate. Same bytes in the same place register once.
    async attachMedia(input, caller) {
      const project = handle(input.projectId);
      if (input.localRepair?.spliceProposal !== undefined || input.localRepair?.trimProposal !== undefined) {
        const trim = input.localRepair.trimProposal !== undefined;
        const field = trim ? 'trimProposal' : 'spliceProposal';
        const key = input.localRepair[field];
        need(typeof key === 'string' && /^[a-f0-9]{32}$/.test(key) && Object.keys(input.localRepair).length === 1 &&
          !input.generationId && !input.asset && !input.webMotion && !input.detach && !input.path && !input.base64 && !input.url &&
          !input.static25d && !input.sliceGrid && !input.buffer && (!input.use || input.use === 'video'),
          '试剪须单独使用本镜给出的 ' + field);
        const src = project.media.getMedia(input.repairFromMediaId);
        const parsed = parseSlot(src.slot);
        need(parsed?.scope === 'shot' && parsed.use === 'video' && parsed.episode === input.episode && parsed.shotId === input.shot,
          '试剪原片和镜号不一致，请重新读取镜头包');
        const prior = project.media.findByInput(src.slot,field,key);
        if (prior && prior.inputs.repairedFrom === src.id) return {
          projectId:input.projectId, sourceMediaId:src.id, media:prior, duplicate:true, autoApproved:false, applied:prior.inputs.applied
        };
        const validate = () => {
          const packet = this.getShotMedia({projectId:input.projectId, episode:parsed.episode, shot:parsed.shotId,
            planId:input.planId, packet:true},caller,false);
          const proposal = trim ? packet.trimPreview : packet.splicePreview;
          if (proposal?.key !== key || (trim ? proposal.mediaId : proposal.openingMediaId) !== src.id)
            throw new ProjectError('CONFLICT','试剪依据已变化，请按镜号重新核对。');
          return trim ? {headCut:proposal.start,tailCut:proposal.duration-proposal.end} : {spliceTakes:proposal.spliceTakes};
        };
        const localRepair = validate();
        const operationId = (trim ? 'trim-' : 'splice-') + key;
        return renderOnce(project,operationId,()=>this.repairLocal({ projectId:input.projectId, mediaId:src.id, keepCandidate:true,
          operationId,localRepair,[previewCommit]:{ validate, inputs:{ [field]:key } } },caller));
      }
      if (input.localRepair?.autoTrim === true) {
        need(input.repairFromMediaId && !input.generationId && !input.asset && !input.webMotion &&
          !input.static25d && !input.sliceGrid && (!input.use || input.use === 'video'),
          '导演托管自动裁切须指定原始视频 repairFromMediaId');
        return this.repairLocal({ ...input, mediaId:input.repairFromMediaId }, caller);
      }
      if (isPreviz(input.use)) {
        need(!input.asset && !input.generationId && typeof input.operationId === 'string' && input.operationId.length > 0,'白模请指定集、镜号和 operationId');
        need(Object.hasOwn(input,'expectedPreviz') && (input.expectedPreviz === null || typeof input.expectedPreviz === 'string'),'先读本镜白模，用 expectedPreviz 传当前版本编号，首次挂载传 null');
        const episode = episodeOf(input);
        const readShot = () => findShot(storyboard(project,episode,input.planId),input.shot);
        const shot = readShot();
        const print = previzPrint(shot);
        const slot = shotSlot(episode,shot.id,input.use);
        let id = null, legend = '';
        if (!input.detach) {
          const checkEnabled = () => {
            if (input.use === 'previz_still' && !project.shotOptions().previzStill)
              throw new ProjectError('CONFLICT', '本作品已关闭首帧白模图，请先在项目设置开启');
          };
          checkEnabled();
          legend = input.legend?.trim();
          need(typeof legend === 'string' && legend.length >= 10 && legend.length <= 600,'白模需 10–600 字图例，指明人物与地标');
          need(!input.url,'白模请导入已核对的本机文件');
          const {bytes,origin} = await readSource(project,input);
          const type = await validatePreviz(bytes,input.use,shot.duration);
          checkEnabled();
          const latest = readShot();
          if (latest.id !== shot.id || previzPrint(latest) !== print) throw new ProjectError('CONFLICT','导入期间分镜已变，请重新核对');
          id = project.media.addMedia(slot,bytes,{kind:type.kind,ext:type.ext.slice(1),mime:type.mime,source:'previz',origin,actor:caller?.actor}).id;
        }
        const bound = project.media.bindPreviz(slot,id,print,legend,input.expectedPreviz,input.operationId,caller?.actor);
        return {projectId:input.projectId,episode,shot:shot.id,previz:bound,guidance:{owner:'agent',tool:'get_shot_media',args:{projectId:input.projectId,episode,shot:shot.id,...(input.planId && {planId:input.planId})},message:'读回本镜白模和依赖，构图确认后再准备生成。'}};
      }
      if (input.webMotion && typeof input.webMotion === 'object' && (!input.use || input.use === 'video' || input.use === 'motion_overlay')) {
        return this.renderWebMotion({
          projectId: input.projectId,
          episode: input.episode,
          shot: input.shot,
          use: input.use || 'video',
          planId: input.planId,
          operationId: input.operationId,
          ...input.webMotion
        }, caller);
      }
      const static25dSpec = (input.static25d && typeof input.static25d === 'object' ? input.static25d : null)
        ?? (input.localRepair?.static25d && typeof input.localRepair.static25d === 'object' ? input.localRepair.static25d : null);
      if (static25dSpec) {
        const episode = episodeOf(input);
        const board = storyboard(project, episode, input.planId);
        const shot = findShot(board, input.shot);
        const comic = input.planId && project.plans.plan(input.planId).spec.motionComic;
        const vSlot = shotSlot(episode, shot.id, 'video');
        const validate = () => {
          const current = comicStatus(input, caller);
          const expected = current.next?.args;
          if (current.plan.state !== 'running' || current.next?.action !== 'local_motion'
              || expected.episode !== episode || expected.shot !== shot.id || expected.operationId !== input.operationId
              || expected.static25d.fromMediaId !== static25dSpec.fromMediaId
              || expected.static25d.motionPreset !== static25dSpec.motionPreset)
            throw new ProjectError('CONFLICT', '漫剧制作单或原画已变化，请按制作单当前步骤继续');
        };
        if (comic) {
          need(input.operationId && static25dSpec.fromMediaId && !input.generationId && !input.repairFromMediaId
            && !input.localRepair && !input.path && !input.url && !input.base64 && (!input.use || input.use === 'video')
            && Object.keys(static25dSpec).every(k => ['fromMediaId', 'motionPreset'].includes(k)), '请直接使用制作单给出的漫剧运镜参数');
          const prior = project.media.findByInput(vSlot, 'comicOperation', input.operationId);
          if (prior && prior.inputs.planId === input.planId && prior.inputs.firstFrame === static25dSpec.fromMediaId)
            return { projectId: input.projectId, media: prior, duplicate: true };
          validate();
        }
        const fromId = static25dSpec.fromMediaId ?? input.repairFromMediaId ?? null;
        let srcMedia = fromId ? project.media.getMedia(fromId) : null;
        if (!srcMedia) {
          const ffList = project.media.listSlot(shotSlot(episode, shot.id, 'first_frame'));
          srcMedia = ffList.versions.find(v => v.id === ffList.accepted) ?? ffList.versions.at(-1) ?? null;
        }
        if (!srcMedia || srcMedia.kind !== 'image') {
          throw new ProjectError('NOT_FOUND', `第 ${shot.seq} 镜还没有可用于 static_25d 渲染的首帧图片`);
        }
        const voiceList = project.media.listSlot(shotSlot(episode, shot.id, 'voice'));
        const voiceMedia = comic ? cutSlot(project, episode, shot, 'voice').selected
          : voiceList.versions.find(v => v.id === voiceList.accepted) ?? voiceList.versions.at(-1) ?? null;
        const render = async () => {
          const checkFrame = comic ? await guardSource(project, srcMedia) : null;
          const checkVoice = comic && voiceMedia ? await guardSource(project, voiceMedia) : null;
          const aspectRatio = project.policy?.('planDefaults')?.aspectRatio ?? 'portrait';
          const staging = path.join(project.root, '.openbacklot/staging', 's25d-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
          fs.mkdirSync(staging, { recursive: true });
          const outFile = path.join(staging, 'static25d.mp4');
          try {
            const rendered = await renderStatic25D({
              inputFile: project.media.mediaPath(srcMedia.id),
              outputFile: outFile,
              duration: Number(static25dSpec.duration ?? shot.duration) || 3,
              aspectRatio,
              motionPreset: static25dSpec.motionPreset ?? 'auto',
              framing: shot.framing ?? '',
              camera: shot.camera ?? '',
              audioFile: voiceMedia ? project.media.mediaPath(voiceMedia.id) : null,
              addRoomTone: static25dSpec.addRoomTone !== false
            });
            const bytes = fs.readFileSync(outFile);
            if (comic) {
              checkFrame();
              checkVoice?.();
              validate();
            }
            const out = project.media.addMedia(vSlot, bytes, {
              kind: 'video',
              ext: 'mp4',
              mime: 'video/mp4',
              source: 'local-static-25d',
              actor: caller?.actor ?? null,
              inputs: {
                use: 'video',
                storyboardRevision: board.revision,
                shotId: shot.id,
                seq: shot.seq,
                fingerprint: shotPrint(shot),
                shotInputs: shotInputs(shot),
                firstFrame: srcMedia.id,
                ...(comic ? { planId: input.planId, comicOperation: input.operationId, voiceId: voiceMedia?.id ?? null } : {}),
                costTier: 'static_25d',
                static25d: { engine: rendered.engine, motion: rendered.motion, duration: rendered.duration }
              },
              origin: `static25d:${srcMedia.id}`,
              operationId: input.operationId
            });
            return {
              projectId: project.manifest.projectId,
              media: out,
              duplicate: out.duplicate,
              static25d: { engine: rendered.engine, motion: rendered.motion, duration: rendered.duration, fromMediaId: srcMedia.id, zeroPaidVideoCall: true },
              next: '本机 2.5D 镜头已零费用直出并存为候选；可调用 inspect_review_media 核验或交用户采纳'
            };
          } finally {
            fs.rmSync(staging, { recursive: true, force: true });
          }
        };
        return comic ? renderOnce(project, input.operationId, render) : render();
      }
      const sliceGridSpec = (input.sliceGrid && typeof input.sliceGrid === 'object' ? input.sliceGrid : null)
        ?? (input.localRepair?.sliceGrid && typeof input.localRepair.sliceGrid === 'object' ? input.localRepair.sliceGrid : null);
      if (sliceGridSpec) {
        const episode = episodeOf(input);
        const board = storyboard(project, episode, input.planId);
        const shotRefs = Array.isArray(sliceGridSpec.shots) ? sliceGridSpec.shots : [];
        need(shotRefs.length >= 2, 'sliceGrid 须提供至少 2 个目标镜头编号 shots: [seq1, seq2, ...]');
        const targetShots = shotRefs.map(s => findShot(board, s));
        const staging = path.join(project.root, '.openbacklot/staging', 'grid-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
        fs.mkdirSync(staging, { recursive: true });
        try {
          let gridFile;
          if (input.repairFromMediaId) {
            const gridMedia = project.media.getMedia(input.repairFromMediaId);
            need(gridMedia.kind === 'image', 'sliceGrid 的 repairFromMediaId 须为联画图片');
            gridFile = project.media.mediaPath(gridMedia.id);
          } else {
            const { bytes } = await readSource(project, input);
            const fmt = detectMedia(bytes);
            need(fmt?.kind === 'image', 'sliceGrid 输入须为 PNG/JPEG/WebP 联画图片');
            gridFile = path.join(staging, 'grid-input' + fmt.ext);
            fs.writeFileSync(gridFile, bytes);
          }
          const gridOutDir = path.join(staging, 'panels');
          const sliced = await sliceStoryboardGrid({
            gridFile,
            rows: Number(sliceGridSpec.rows) || 2,
            cols: Number(sliceGridSpec.cols) || 2,
            insetRatio: sliceGridSpec.insetRatio != null ? Number(sliceGridSpec.insetRatio) : 0.012,
            outputDir: gridOutDir
          });
          const attached = [];
          const retrySingles = [];
          for (let i = 0; i < targetShots.length && i < sliced.panels.length; i++) {
            const sh = targetShots[i];
            const panel = sliced.panels[i];
            if (!panel.ok) {
              retrySingles.push({ seq: sh.seq, shotId: sh.id, panelIndex: i, reason: panel.reason });
              continue;
            }
            const panelBytes = fs.readFileSync(panel.file);
            const ffSlot = shotSlot(episode, sh.id, 'first_frame');
            const opId = `${input.operationId}:panel:${i}`;
            const saved = project.media.addMedia(ffSlot, panelBytes, {
              kind: 'image',
              ext: 'png',
              mime: 'image/png',
              source: 'grid-slice',
              actor: caller?.actor ?? null,
              inputs: {
                use: 'first_frame',
                storyboardRevision: board.revision,
                shotId: sh.id,
                seq: sh.seq,
                fingerprint: shotPrint(sh),
                shotInputs: shotInputs(sh),
                gridPanel: { rows: sliced.rows, cols: sliced.cols, index: i }
              },
              origin: `grid-panel:${i + 1}`,
              operationId: opId
            });
            attached.push({ seq: sh.seq, shotId: sh.id, mediaId: saved.id, width: panel.width, height: panel.height });
          }
          return {
            projectId: project.manifest.projectId,
            episode,
            grid: { rows: sliced.rows, cols: sliced.cols, totalPanels: sliced.totalPanels, passedCount: attached.length },
            attached,
            retrySingles,
            next: retrySingles.length
              ? `已自动切格入库 ${attached.length} 镜首帧；第 ${retrySingles.map(r => r.seq).join('、')} 镜单格质检未过，仅需单独补出该镜首帧`
              : `联画全部 ${attached.length} 镜首帧切格质检通过并已挂载入库`
          };
        } finally {
          fs.rmSync(staging, { recursive: true, force: true });
        }
      }
      if (input.localRepair && typeof input.localRepair === 'object') {
        const mediaId = input.repairFromMediaId ?? input.mediaId;
        need(typeof mediaId === 'string' && mediaId, '本地微创修补须提供 repairFromMediaId');
        return this.repairLocal({
          projectId: input.projectId,
          mediaId,
          localRepair: input.localRepair,
          operationId: input.operationId
        }, caller);
      }
      if (input.extractAudio && typeof input.extractAudio === 'object') {
        const srcId = String(input.extractAudio.mediaId ?? input.repairFromMediaId ?? '').trim();
        need(srcId, 'extractAudio 须提供来源素材 mediaId');
        const srcMedia = project.media.getMedia(srcId);
        need(['video', 'audio'].includes(srcMedia.kind), '只能从视频或音频素材中抽取音色/人声片段');
        const srcPath = project.media.mediaPath(srcMedia.id);
        need(fs.existsSync(srcPath), '来源素材文件不存在');
        const t = slotOf(project, input);
        need(['voice_sample', 'voice'].includes(t.use), 'extractAudio 仅用于挂载 voice_sample 或 voice 音频槽位');
        const info = await probeMediaFile(srcPath, { step: 'extract_audio' });
        need(info.audio, '来源素材没有音轨，无法抽取音频参考');
        const totalDur = Number(info.audio.duration ?? info.duration) || 0;
        const startSec = input.extractAudio.start != null ? Math.max(0, Number(input.extractAudio.start)) : 0;
        const endSec = input.extractAudio.end != null ? Number(input.extractAudio.end) : null;
        need(Number.isFinite(startSec) && (endSec == null || (Number.isFinite(endSec) && endSec > startSec + 0.1)), 'extractAudio 的 start/end 秒数无效');
        const durSec = endSec != null ? Math.min(endSec - startSec, Math.max(0.1, totalDur - startSec)) : null;
        const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-extract-audio-'));
        try {
          const outFile = path.join(staging, 'voice-ref.m4a');
          const ffArgs = [
            '-y', '-v', 'error',
            ...(startSec > 0 ? ['-ss', startSec.toFixed(3)] : []),
            '-i', srcPath,
            ...(durSec != null && durSec > 0 ? ['-t', durSec.toFixed(3)] : []),
            '-vn', '-ac', '1', '-ar', '24000', '-c:a', 'aac', '-b:a', '128k',
            outFile
          ];
          await runMediaCmd('ffmpeg', ffArgs, { step: 'extract_audio', timeoutMs: 30_000 });
          const bytes = fs.readFileSync(outFile);
          const outInfo = await probeMediaFile(outFile, { step: 'extract_audio' });
          const inputs = {
            ...(t.shot ? { use: t.use, storyboardRevision: t.board.revision, shotId: t.shot.id, seq: t.shot.seq } : { use: t.use, asset: t.asset.name }),
            extractedFrom: srcMedia.id,
            ...(startSec > 0 ? { start: Number(startSec.toFixed(3)) } : {}),
            ...(endSec != null ? { end: Number(endSec.toFixed(3)) } : {}),
            duration: Number((outInfo.audio?.duration ?? outInfo.duration ?? 0).toFixed(3))
          };
          const out = project.media.addMedia(t.slot, bytes, {
            kind: 'audio', ext: 'm4a', mime: 'audio/mp4',
            source: 'extract-audio', actor: caller?.actor ?? null,
            inputs, origin: `extract:${srcMedia.id}`, operationId: input.operationId
          });
          const mediaObj = project.media.getMedia(out.id);
          return {
            projectId: project.manifest.projectId,
            media: mediaObj,
            path: project.media.mediaPath(mediaObj.id),
            duration: inputs.duration,
            duplicate: out.duplicate,
            next: out.duplicate ? '这段音频参考已抽取过' : `已从素材 ${srcMedia.id} 抽取 ${inputs.duration} 秒音频并存入 ${t.slot}`
          };
        } finally {
          fs.rmSync(staging, { recursive: true, force: true });
        }
      }
      let target;
      if (input.generationId) {
        const g = project.media.generation(input.generationId);
        if (!g) throw new ProjectError('NOT_FOUND', '找不到这条生成记录');
        target = { slot: g.slot, use: parseSlot(g.slot).use, inputs: g.inputs };
      } else {
        const t = slotOf(project, input);
        let snapRefs = null;
        if (t.shot && ['video', 'first_frame', 'last_frame', 'voice'].includes(t.use)) {
          const refs = [];
          if (t.use !== 'voice') {
            for (const name of new Set(t.shot.characters ?? [])) {
              const pAcc = acceptedVersion(project, assetSlot(name, 'portrait'));
              if (pAcc) refs.push(pAcc.id);
            }
          }
          if (t.shot.speaker && t.shot.line?.trim() && ['video', 'voice'].includes(t.use)) {
            const vAcc = acceptedVersion(project, assetSlot(t.shot.speaker, 'voice_sample'));
            if (vAcc) refs.push(vAcc.id);
          }
          snapRefs = refs;
        }
        target = { slot: t.slot, use: t.use, inputs: t.shot ? { use: t.use, storyboardRevision: t.board.revision, shotId: t.shot.id, seq: t.shot.seq, fingerprint: shotPrint(t.shot), shotInputs: shotInputs(t.shot), ...(snapRefs && { references: snapRefs }) } : { use: t.use, asset: t.asset.name } };
        if (t.assetsRevisionId) target.inputs.assetsRevisionId = t.assetsRevisionId;
        if (t.use === 'sheet') { const p = acceptedVersion(project, assetSlot(t.asset.name, 'portrait')); if (p) target.inputs.portrait = p.id; }
      }
      const { bytes, origin } = await readSource(project, input);
      const type = detectMedia(bytes);
      if (!type) throw new ProjectError('INVALID', '认不出文件格式：图片收 PNG/JPEG/WebP，视频收 MP4/MOV/WebM，音频收 WAV/MP3/M4A');
      need(bytes.length <= MAX_BYTES[type.kind], '文件过大');
      const out = project.media.addMedia(target.slot, bytes, { kind: type.kind, ext: type.ext.slice(1), mime: type.mime,
        source: caller?.kind === 'user' ? 'upload' : 'agent', actor: caller?.actor ?? null, generation: input.generationId ?? null,
        inputs: target.inputs, origin, tokenReceipt: input.tokenReceipt, operationId: input.operationId });
      const own = !target.inputs?.assetsRevisionId && caller?.kind === 'user' && caller.canApprove && !out.duplicate && adoptOwn(project, out, caller.actor);
      const mediaObj = own ? project.media.getMedia(out.id) : out;
      if (own) notifyAssetAccepted(project, target.slot, mediaObj, caller.actor);
      return { projectId: project.manifest.projectId, media: mediaObj, duplicate: out.duplicate, autoApproved: !!own,
        next: out.duplicate ? '这份结果已登记过，没有新建版本' : own ? '用户自己导入的素材，已直接采纳' : '已存为候选；请用户在工作台对照后采纳（可用 show_review 定位）' };
    },
    registerExternalEdits(input) {
      const project = handle(input.projectId);
      const episode = episodeOf(input);
      const board = storyboard(project, episode, input.planId);
      const shots = input.shot != null ? [findShot(board, input.shot)] : board.shots;
      const added = shots.flatMap(s => scanExternal(project, episode, s.id));
      return { projectId: project.manifest.projectId, added, folders: shots.map(s => shotFolder(episode, s.id) + '/外部编辑') };
    },
    decideMedia(input, caller) {
      userOnly(caller, '采纳或退回素材');
      const project = handle(input.projectId);
      need(['approve', 'reject', 'reopen', 'clear'].includes(input.verdict), 'verdict 须为 approve / reject / reopen / clear');
      const verdict = { approve: 'accepted', reject: 'rejected', reopen: 'reopened', clear: 'cleared' }[input.verdict];
      const options = { note: input.note ?? null, actor: caller.actor, operationId: input.operationId };
      if (input.expectedCurrent !== undefined) options.expectedCurrent = input.expectedCurrent;
      if (verdict === 'accepted') {
        // 采纳镜头素材时记下对照的分镜版本，见 shotBindingMark。
        try {
          const at = parseSlot(project.media.getMedia(input.mediaId)?.slot ?? '');
          const shot = at?.scope === 'shot' ? storyboard(project, at.episode).shots.find(x => x.id === at.shotId) : null;
          if (shot) options.note = [options.note, shotBindingMark(shot)].filter(Boolean).join(' ');
        } catch {}
      }
      project.media.decide(input.mediaId, verdict, options);
      const updated = project.media.getMedia(input.mediaId);
      if (verdict === 'accepted') notifyAssetAccepted(project, updated.slot, updated, caller.actor);
      if (verdict === 'accepted' || verdict === 'rejected') {
        hooks.onUserMediaDecision?.(project, { media: updated, verdict, actor: caller.actor });
      }
      return { projectId: project.manifest.projectId, media: updated };
    },
    // The user resolves a generation whose outcome stayed unknown (e.g. the provider has no record of it)
    // or releases a timed-out reserved order to refund the shot's autonomous budget.
    settleGeneration(input, caller) {
      userOnly(caller, '核对生成结果');
      const project = handle(input.projectId);
      need(['failed', 'release'].includes(input.outcome), 'outcome 须为 failed 或 release');
      const g = project.media.generation(input.generationId);
      if (!g) throw new ProjectError('NOT_FOUND', '找不到这条生成记录');
      const next = input.outcome === 'release' && g.state === 'reserved' ? 'released' : 'failed';
      const generation = project.media.updateGeneration(input.generationId, next, {
        reason: input.note ?? (next === 'released' ? '用户释放超时预留' : '用户核对：供应商无此结果'),
        actor: caller.actor
      });
      const slot = parseSlot(g.slot);
      return { projectId: project.manifest.projectId, generation,
        ...(slot?.use === 'video' ? { budget: project.media.budget(g.slot, shotChancesFor(project), exemptLimitFor(project)) } : {}) };
    },
    grantShot(input, caller) {
      userOnly(caller, '追加出片次数');
      const project = handle(input.projectId);
      const target = slotOf(project, { ...input, use: 'video' });
      project.media.grantSlot(target.slot, Number(input.extra ?? 1), { note: input.note ?? null, actor: caller.actor });
      return { projectId: project.manifest.projectId, slot: target.slot, budget: project.media.budget(target.slot, shotChancesFor(project), exemptLimitFor(project)) };
    },
    addNote(input, caller) {
      const project = handle(input.projectId);
      const media = project.media.getMedia(input.mediaId);
      const num = v => (v == null || v === '' ? null : Number(v));
      const start = num(input.start), end = num(input.end), at = num(input.at);
      need(start == null || (Number.isFinite(start) && start >= 0), 'start 须为非负秒数');
      need(end == null || (Number.isFinite(end) && end >= (start ?? 0)), 'end 须不小于 start');
      need(at == null || (Number.isFinite(at) && at >= 0), 'at 须为非负秒数');
      need(typeof input.text === 'string' && input.text.trim() && input.text.length <= 2000, '批注须为 1–2000 字');
      let strokes = null;
      if (input.strokes != null) {
        need(Array.isArray(input.strokes) && input.strokes.length <= 200, 'strokes 须为不超过 200 笔的数组');
        need(Buffer.byteLength(JSON.stringify(input.strokes)) <= 200 * 1024, 'strokes 数据过大');
        strokes = input.strokes;
      }
      let overlayBytes = null;
      if (input.overlayBase64 != null && input.overlayBase64 !== '') {
        need(typeof input.overlayBase64 === 'string' && input.overlayBase64.length <= 15 * 1024 * 1024, '画面标注图不能超过 10 MB');
        const cleaned = input.overlayBase64.replace(/^data:image\/png;base64,/, '');
        overlayBytes = Buffer.from(cleaned, 'base64');
        const fmt = detectMedia(overlayBytes);
        need(fmt?.ext === '.png', '画面标注图须为 PNG 格式');
      }
      const note = project.media.addNote(media.id, { start, end, at, strokes, overlayBytes, text: input.text.trim(), actor: caller?.actor ?? null });
      return { projectId: project.manifest.projectId, note };
    },
    resolveNote(input, caller) {
      const project = handle(input.projectId);
      project.media.resolveNote(input.noteId, caller?.actor ?? null);
      return { ok: true };
    },
    listNotes(input) {
      const project = handle(input.projectId);
      return { projectId: project.manifest.projectId, notes: project.media.notesFor([project.media.getMedia(input.mediaId).id]) };
    },
    noteOverlayFile(input) {
      const project = handle(input.projectId);
      const file = project.media.noteOverlayPath(input.noteId);
      if (!fs.existsSync(file)) throw new ProjectError('NOT_FOUND', '找不到批注画面图');
      return { path: file, mime: 'image/png', size: fs.statSync(file).size };
    },
    setUsableRanges(input, caller) {
      userOnly(caller, '标定可用区间');
      const project = handle(input.projectId);
      const media = project.media.getMedia(input.mediaId);
      need(media.kind === 'video', '仅视频素材支持标定可用区间');
      need(Array.isArray(input.ranges) && input.ranges.length <= 64, '可用区间须为不超过 64 段的列表');
      const normalized = input.ranges.map(r => {
        const start = Number(r?.start), end = Number(r?.end);
        const evidence = typeof r?.evidence === 'string' ? r.evidence.trim() : '';
        need(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start, '可用区间起止秒数无效');
        need(evidence.length > 0 && evidence.length <= 500, '请为可用区间填写画面依据（1–500 字）');
        return { start: Math.round(start * 100) / 100, end: Math.round(end * 100) / 100, evidence };
      });
      const updated = project.media.setUsableRanges(media.id, normalized, caller?.actor ?? null);
      return { projectId: project.manifest.projectId, media: updated };
    },
    mediaFile(input) {
      const project = handle(input.projectId);
      const m = project.media.getMedia(input.mediaId);
      return { path: project.media.mediaPath(m.id), mime: m.mime ?? 'application/octet-stream', size: m.size };
    },
    ownAssetsAsk: project => ownAssetsAsk(project),
    hasAssetImages: project => hasAssetImages(project),
    claimSupplied(project, caller = null) {
      const localPolicy = project.policy?.('localAssetPolicy') ?? {};
      if (localPolicy.autoClaimSupplied === false || localPolicy.mode === 'ai_always') return [];
      const supplied = project.suppliedMedia();
      if (!supplied.length) return [];
      const rules = localPolicy.suppliedRules ?? [];
      const actor = caller?.actor ?? 'user:kickoff';
      const claimed = [];
      const findRule = item => rules.find(r => (r.id && r.id === item.id) || r.name === item.name);
      const claimInto = (slot, item, inputs) => {
        const list = project.media.listSlot(slot);
        if (list.accepted || list.versions.length) return null;
        const file = path.join(project.root, item.file);
        if (!fs.existsSync(file)) return null;
        const bytes = fs.readFileSync(file);
        const fmt = detectMedia(bytes);
        if (!fmt) return null;
        const s = parseSlot(slot);
        if (!s || fmt.kind !== s.kind) return null;
        const opId = 'auto-claim.' + createHash('sha256').update(`${slot}:${item.id}`).digest('hex').slice(0, 32);
        const out = project.media.addMedia(slot, bytes, {
          kind: fmt.kind, ext: fmt.ext.slice(1), mime: fmt.mime,
          source: 'upload', actor, inputs, origin: 'supplied:' + item.name,
          operationId: opId
        });
        const adopted = !out.duplicate && adoptOwn(project, out, actor);
        const mediaObj = project.media.getMedia(out.id);
        claimed.push({ slot, mediaId: mediaObj.id, state: mediaObj.state, adopted, name: item.name });
        return mediaObj;
      };

      const assets = content.acceptedAssets(project);
      if (assets.length) {
        const matchAssetSupplied = (asset, use) => {
          const stem = asset.name.normalize('NFC');
          for (const item of supplied) {
            const rule = findRule(item);
            if (rule) {
              if (rule.assetName !== asset.name) continue;
              if (use === 'portrait' && ['portrait', 'scene', 'reference'].includes(rule.role)) return item;
              if (rule.role === use) return item;
              continue;
            }
            const fileStem = path.parse(item.name).name.normalize('NFC');
            if (use === 'portrait' && item.kind === 'image' && ['', '_定妆', '-定妆', '_定妆照', '-定妆照', '_参考', '-参考'].some(sfx => fileStem === stem + sfx)) return item;
            if (use === 'sheet' && item.kind === 'image' && ['_多视图', '-多视图', ' 多视图'].some(sfx => fileStem === stem + sfx)) return item;
            if (use === 'voice_sample' && item.kind === 'audio' && ['', '_声音样本', '-声音样本', '_音色', '-音色', '_声音', '-声音'].some(sfx => fileStem === stem + sfx)) return item;
          }
          return null;
        };
        for (const a of assets) {
          for (const use of ['portrait', 'voice_sample']) {
            if (use === 'voice_sample' && (a.type ?? 'character') !== 'character') continue;
            const hit = matchAssetSupplied(a, use);
            if (hit) {
              try { claimInto(assetSlot(a.name, use), hit, { use, asset: a.name }); } catch {}
            }
          }
        }
        for (const a of assets) {
          if ((a.type ?? 'character') !== 'character') continue;
          const hit = matchAssetSupplied(a, 'sheet');
          if (!hit) continue;
          try {
            const portrait = acceptedVersion(project, assetSlot(a.name, 'portrait'));
            if (portrait) claimInto(assetSlot(a.name, 'sheet'), hit, { use: 'sheet', asset: a.name, portrait: portrait.id });
          } catch {}
        }
      }

      for (const ep of project.contentEpisodes()) {
        let board;
        try { board = storyboard(project, ep); } catch { continue; }
        for (const item of supplied) {
          const rule = findRule(item);
          if (!rule || rule.episode !== ep || !['first_frame', 'video', 'voice'].includes(rule.role)) continue;
          const shot = board.shots.find(s => s.id === String(rule.shot) || s.seq === Number(rule.shot));
          if (!shot) continue;
          try {
            claimInto(shotSlot(ep, shot.id, rule.role), item, {
              use: rule.role, storyboardRevision: board.revision, shotId: shot.id, seq: shot.seq,
              fingerprint: shotPrint(shot), shotInputs: shotInputs(shot)
            });
          } catch {}
        }
      }
      if (claimed.some(c => {
        if (!c.adopted) return false;
        const p = parseSlot(c.slot);
        return p?.scope === 'asset' && ['portrait', 'sheet'].includes(p.use);
      })) {
        hooks.onAssetMediaAccepted?.(project, { actor });
      }
      return claimed;
    },
    async renderWebMotion(input, caller) {
      const project = handle(input.projectId);
      const episode = episodeOf(input);
      const board = storyboard(project, episode, input.planId);
      const shot = findShot(board, input.shot);
      const use = input.use === 'motion_overlay' ? 'motion_overlay' : 'video';
      const isOverlay = use === 'motion_overlay';

      // Allow partial overrides based on a previously rendered web-motion candidate/accepted version.
      let baseSpec = null;
      let baseHtml = null;
      const basedOnMediaId = typeof input.basedOnMediaId === 'string' && input.basedOnMediaId.trim() ? input.basedOnMediaId.trim() : null;
      if (basedOnMediaId) {
        const prev = project.media.getMedia(basedOnMediaId);
        need(prev?.source === 'web-motion', 'basedOnMediaId 须为本作品中由 web-motion 生成的素材');
        const prevSrc = readMotionSourceOfMedia(project, prev);
        need(prevSrc, '未找到该版本保存的动效源码或参数');
        baseSpec = prevSrc.spec || {};
        baseHtml = prevSrc.html ?? null;
      }

      const merged = { ...(baseSpec || {}), ...input };
      if (input.assetId && !input.assets && baseSpec?.assets) {
        merged.assets = { ...baseSpec.assets, primary: String(input.assetId) };
      }
      if (merged.html === undefined && baseHtml != null) merged.html = baseHtml;
      const rawTemplate = merged.template || (isOverlay ? 'lower_third_callout' : 'title_card');
      let template = rawTemplate;
      let packTemplate = null;
      if (typeof rawTemplate === 'string' && rawTemplate.startsWith('pack:')) {
        packTemplate = resolveLibraryMotionTemplate(homeDir, rawTemplate, { params: merged.params });
        if (!packTemplate) throw new ProjectError('NOT_FOUND', `找不到已安装的资源包动效模板：${rawTemplate}`);
        template = 'custom_html';
        merged.html = packTemplate.html;
        if (!merged.theme && packTemplate.theme) merged.theme = packTemplate.theme;
        if (merged.duration == null && packTemplate.defaultDuration) merged.duration = packTemplate.defaultDuration;
      }
      need(WEB_MOTION_TEMPLATES.includes(template), '网页动效模板须为 ' + WEB_MOTION_TEMPLATES.join(' / ') + ' 或已安装的 pack:<id>');
      if (template === 'custom_html') {
        need(typeof merged.html === 'string' && merged.html.trim().length > 0 && merged.html.length <= 200_000, 'custom_html 须提供 1–200000 字的 HTML 内容');
      }
      const start = isOverlay ? Math.max(0, Math.min(30, Number(merged.start ?? 0) || 0)) : 0;
      const defaultDur = isOverlay ? Math.max(1, (Number(shot.duration) || 3) - start) : (Number(shot.duration) || 3);
      const duration = Math.min(30, Math.max(1, Number(merged.duration ?? defaultDur) || 3));
      const aspectRatio = merged.aspectRatio || project.policy?.('planDefaults')?.aspectRatio || 'portrait';
      const mode = merged.mode === 'preview' ? 'preview' : 'final';
      const previewFrames = merged.previewFrames != null ? Math.max(1, Math.min(8, Math.round(Number(merged.previewFrames) || 5))) : 5;
      const requestedEngine = isOverlay && merged.engine === 'builtin' ? 'chrome' : (merged.engine || 'auto');

      const assetRefs = normalizeAssetRefs(merged.assetId, merged.assets);
      const inlineAssets = {};
      if (assetRefs) {
        let totalBytes = 0;
        const dataById = new Map();
        for (const [key, refId] of Object.entries(assetRefs)) {
          if (dataById.has(refId)) {
            inlineAssets[key] = dataById.get(refId);
            continue;
          }
          const ref = project.media.getMedia(String(refId));
          need(ref?.kind === 'image', `动效引用的图片素材无效（${key}: ${refId}）`);
          const abs = path.join(project.root, ref.file);
          const st = fs.lstatSync(abs, { throwIfNoEntry: false });
          need(st?.isFile() && st.size > 0 && st.size <= MAX_MOTION_ASSET_BYTES, '动效引用图片不存在或超过 8 MiB');
          totalBytes += st.size;
          need(totalBytes <= MAX_MOTION_TOTAL_BYTES, '动效引用图片总大小不能超过 24 MiB');
          const uri = `data:${ref.mime || 'image/png'};base64,${fs.readFileSync(abs).toString('base64')}`;
          dataById.set(refId, uri);
          inlineAssets[key] = uri;
        }
      }

      const specToSave = {
        template,
        title: merged.title ?? shot.line ?? shot.action ?? `第 ${shot.seq} 镜`,
        subtitle: merged.subtitle ?? '',
        ...(merged.badge !== undefined && { badge: merged.badge }),
        ...(merged.kicker !== undefined && { kicker: merged.kicker }),
        ...(merged.anchor !== undefined && { anchor: merged.anchor }),
        ...(merged.lines !== undefined && { lines: merged.lines }),
        ...(merged.beats !== undefined && { beats: merged.beats }),
        ...(merged.metrics !== undefined && { metrics: merged.metrics }),
        ...(merged.highlight !== undefined && { highlight: merged.highlight }),
        theme: merged.theme || 'midnight',
        ...(merged.countdownText !== undefined && { countdownText: merged.countdownText }),
        ...(merged.startSeconds !== undefined && { startSeconds: merged.startSeconds }),
        ...(assetRefs && { assets: assetRefs }),
        ...(isOverlay && { start, transparent: true }),
        mode,
        duration,
        aspectRatio,
        ...(merged.fps != null && { fps: Number(merged.fps) }),
        previewFrames,
        engine: requestedEngine
      };

      const staging = path.join(project.root, '.openbacklot/staging', 'wm-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
      fs.mkdirSync(staging, { recursive: true });
      const outExt = isOverlay ? 'mov' : 'mp4';
      const outMime = isOverlay ? 'video/quicktime' : 'video/mp4';
      const outFile = path.join(staging, `motion.${outExt}`);
      const wantSheet = template === 'custom_html' || mode === 'preview' || merged.checkSheet === true;
      const previewSheet = wantSheet
        ? path.join(project.root, '.openbacklot/cache', `wm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.png`)
        : null;
      try {
        const rendered = await renderWebMotionVideo({
          spec: {
            ...specToSave,
            ...(template === 'custom_html' ? { html: merged.html } : {}),
            transparent: isOverlay
          },
          assets: inlineAssets,
          previewSheet,
          output: outFile
        });
        const sourceRef = saveMotionSource(project, {
          spec: specToSave,
          ...(template === 'custom_html' ? { html: merged.html } : {})
        });
        const bytes = fs.readFileSync(outFile);
        const slot = shotSlot(episode, shot.id, use);
        const inputs = {
          use,
          ...(input.planId && { planId: input.planId }),
          storyboardRevision: board.revision,
          shotId: shot.id,
          seq: shot.seq,
          fingerprint: shotPrint(shot),
          shotInputs: shotInputs(shot),
          webMotion: {
            template,
            theme: specToSave.theme,
            engine: rendered.engine,
            mode,
            duration: rendered.duration,
            aspectRatio,
            ...(isOverlay && { transparent: true, start }),
            ...(assetRefs && { assets: assetRefs }),
            ...(basedOnMediaId && { basedOnMediaId }),
            sourceRef,
            ...(rendered.checkSheet && { checkSheet: path.relative(project.root, rendered.checkSheet) }),
            ...(rendered.diagnostics && { diagnostics: rendered.diagnostics })
          }
        };
        const out = project.media.addMedia(slot, bytes, {
          kind: 'video',
          ext: outExt,
          mime: outMime,
          source: 'web-motion',
          actor: caller?.actor ?? 'user:web',
          inputs,
          origin: `web-motion:${use}:${template}:${rendered.engine}`,
          operationId: input.operationId
        });
        const own = caller?.kind === 'user' && caller.canApprove && !out.duplicate && adoptOwn(project, out, caller.actor);
        return {
          projectId: project.manifest.projectId,
          episode,
          shot: shot.id,
          seq: shot.seq,
          use,
          engine: rendered.engine,
          mode,
          ...(isOverlay && { motionOverlay: true, start, duration: rendered.duration }),
          ...(basedOnMediaId && { basedOnMediaId }),
          sourceRef,
          media: own ? project.media.getMedia(out.id) : out,
          duplicate: out.duplicate,
          autoApproved: !!own,
          ...(rendered.checkSheet && { checkSheet: rendered.checkSheet, checkSheetFrames: rendered.checkSheetFrames }),
          ...(rendered.diagnostics && { diagnostics: rendered.diagnostics }),
          ...(rendered.blockedRequests?.length && { blockedRequests: rendered.blockedRequests }),
          next: isOverlay
            ? (own ? '镜头透明动效叠层已渲染并自动采纳，合成该集时将自动叠在镜头画面上。' : '镜头透明动效叠层已渲染为候选，可在工作台预览或采纳；合成预览会自动叠加。')
            : (own ? '网页代码镜头已渲染并自动采纳。' : '网页代码镜头已渲染为候选，可在工作台预览或采纳；微调可传 basedOnMediaId 复用本次源码。')
        };
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    },
    async repairLocal(input, caller) {
      const project = handle(input.projectId);
      const mediaId = input.mediaId ?? input.repairFromMediaId;
      need(typeof mediaId === 'string' && mediaId, '缺少待修补的素材编号 mediaId');
      const src = project.media.getMedia(mediaId);
      need(src.kind === 'video', '仅视频素材支持本地微创修补');
      const parsed = parseSlot(src.slot);
      const isShot = parsed?.scope === 'shot' && parsed.use === 'video';
      const isEpisode = parsed?.scope === 'episode' && ['preview', 'trial', 'final'].includes(parsed.use);
      need(isShot || isEpisode, '仅镜头视频或已合成剧集视频（预览/试剪/成片）支持本地剪辑修补');
      if (input.localRepair?.autoTrim === true)
        return pilotTrim(project,input,src,parsed,job => this.repairLocal(job,caller));
      const rawOps = input.localRepair && typeof input.localRepair === 'object' ? input.localRepair : input;
      const spliceSpec = rawOps.spliceTakes && typeof rawOps.spliceTakes === 'object' ? rawOps.spliceTakes : null;
      const cutRanges = Array.isArray(rawOps.cutRanges)
        ? rawOps.cutRanges.map(r => ({ start: Number(r?.start), end: Number(r?.end) }))
        : undefined;
      const operations = {
        ...(rawOps.headCut != null && { headCut: Number(rawOps.headCut) }),
        ...(rawOps.tailCut != null && { tailCut: Number(rawOps.tailCut) }),
        ...(cutRanges?.length && { cutRanges }),
        ...(rawOps.speed != null && { speed: Number(rawOps.speed) }),
        ...(rawOps.zoomStart != null && { zoomStart: Number(rawOps.zoomStart) }),
        ...(rawOps.zoomEnd != null && { zoomEnd: Number(rawOps.zoomEnd) }),
        ...(rawOps.focusX != null && { focusX: Number(rawOps.focusX) }),
        ...(rawOps.focusY != null && { focusY: Number(rawOps.focusY) }),
        ...(rawOps.colorAnchor != null && { colorAnchor: rawOps.colorAnchor }),
        ...(rawOps.cropBars != null && { cropBars: Boolean(rawOps.cropBars) }),
        ...(rawOps.sharpen != null && { sharpen: rawOps.sharpen }),
        ...(rawOps.audioShift != null && { audioShift: Number(rawOps.audioShift) }),
        ...(spliceSpec && { spliceTakes: spliceSpec })
      };
      const staging = path.join(project.root, '.openbacklot/staging', 'lr-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
      fs.mkdirSync(staging, { recursive: true });
      const outFile = path.join(staging, 'repaired.mp4');
      try {
        const srcFile = project.media.mediaPath(src.id);
        const guard = input[previewCommit] ? await guardSource(project,src) : null;
        let result, guardDonor;
        if (spliceSpec) {
          need(typeof spliceSpec.endingMediaId === 'string' && spliceSpec.endingMediaId, 'spliceTakes 须提供结尾版素材编号 endingMediaId');
          const endMedia = project.media.getMedia(spliceSpec.endingMediaId);
          need(endMedia.kind === 'video', 'spliceTakes 的结尾版素材须为视频');
          const endFile = project.media.mediaPath(endMedia.id);
          if (guard) guardDonor = await guardSource(project,endMedia);
          result = await spliceTakesLocal({
            openingFile: srcFile,
            endingFile: endFile,
            cutSeconds: Number(spliceSpec.cutSeconds),
            ...(spliceSpec.endingStart != null ? { endingStart: Number(spliceSpec.endingStart) } : {}),
            ...(spliceSpec.returnSeconds != null ? { returnSeconds: Number(spliceSpec.returnSeconds) } : {}),
            ...(spliceSpec.align != null ? { align: spliceSpec.align } : {}),
            audioMode: spliceSpec.audioMode ?? 'follow_video',
            operations,
            output: outFile
          });
        } else {
          result = await repairTakeLocal({
            input: srcFile,
            output: outFile,
            operations
          });
        }
        let finalFile = outFile;
        let retimedSrt = '';
        let hasSubtitles = false;
        if (isEpisode && !spliceSpec) {
          const srcSrt = srcFile.replace(/\.mp4$/, '.srt');
          if (srcSrt !== srcFile && fs.existsSync(srcSrt)) {
            retimedSrt = retimeSrtText(fs.readFileSync(srcSrt, 'utf8'), result.keepSegments, result.speed);
            if (retimedSrt.trim()) {
              const srtTmp = path.join(staging, 'retimed.srt');
              const muxedOut = path.join(staging, 'repaired-sub.mp4');
              fs.writeFileSync(srtTmp, retimedSrt + '\n', 'utf8');
              await remuxSubtitles({ input: outFile, srt: srtTmp, output: muxedOut, step: 'subtitles' });
              finalFile = muxedOut;
              hasSubtitles = true;
            }
          }
        }
        const bytes = fs.readFileSync(finalFile);
        const preview = input[previewCommit];
        const inputs = {
          ...(src.inputs || {}),
          ...preview?.inputs,
          repairedFrom: src.id,
          ...(input[pilotCommit] && { pilotTrim:{ planId:input.planId, operationId:input.operationId } }),
          duration: result.duration,
          ...(isEpisode && !spliceSpec ? {
            editedFromMediaId: src.id,
            subtitles: hasSubtitles,
            ...(Array.isArray(src.inputs?.timeline) ? { timeline: retimeTimeline(src.inputs.timeline, result.keepSegments, result.speed) } : {})
          } : {}),
          ...(spliceSpec ? { splicedWith: spliceSpec.endingMediaId, spliceSegments: result.segments } : {}),
          localRepair: operations,
          applied: result.applied
        };
        input[pilotCommit]?.();
        if (preview?.slot) {
          for (const key of ['manifestDigest','render','planId','cutPlanDigest','audioWarnings']) delete inputs[key];
        }
        guard?.();
        guardDonor?.();
        preview?.validate();
        const out = project.media.addMedia(preview?.slot ?? src.slot, bytes, {
          kind: 'video',
          ext: 'mp4',
          mime: 'video/mp4',
          source: 'local_repair',
          actor: caller?.actor ?? 'user:web',
          inputs,
          ...(hasSubtitles ? { sidecar: { ext: 'srt', bytes: Buffer.from(retimedSrt + '\n', 'utf8') } } : {}),
          origin: 'local_repair:' + src.id,
          operationId: input.operationId
        });
        const own = !input.keepCandidate && caller?.kind === 'user' && caller.canApprove && !out.duplicate && adoptOwn(project, out, caller.actor);
        return {
          projectId: project.manifest.projectId,
          sourceMediaId: src.id,
          episode: parsed.episode,
          ...(isShot ? { shot: parsed.shotId } : { mode: preview?.inputs?.mode ?? parsed.use, ...(hasSubtitles ? { srt: retimedSrt } : {}) }),
          media: own ? project.media.getMedia(out.id) : out,
          duplicate: out.duplicate,
          autoApproved: !!own,
          applied: result.applied,
          colorDrift: result.colorDrift,
          next: own
            ? 'FFmpeg 本地剪辑完成并已自动采纳（零模型费用、不扣重拍额度）。'
            : 'FFmpeg 本地剪辑完成，已登记为新候选版本（零模型费用、不扣重拍额度），可审片或对比原版后采纳。'
        };
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    },
    unpackMediaZip(input, caller) {
      userOnly(caller, '上传并解析压缩包素材');
      const project = handle(input.projectId);
      const buf = Buffer.isBuffer(input.buffer) ? input.buffer
        : typeof input.base64 === 'string' ? Buffer.from(input.base64, 'base64') : null;
      need(buf && buf.length > 0, '请上传有效的 .zip 压缩包');
      let rawEntries;
      try { rawEntries = readZip(buf); } catch (e) { throw new ProjectError('INVALID', e.message); }

      const stageRoot = path.join(os.tmpdir(), 'openbacklot-zip-stage');
      fs.mkdirSync(stageRoot, { recursive: true });
      try {
        const cutoff = now() - 2 * 3600_000;
        for (const old of fs.readdirSync(stageRoot, { withFileTypes: true })) {
          if (!old.isDirectory()) continue;
          const full = path.join(stageRoot, old.name);
          try { if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { recursive: true, force: true }); } catch {}
        }
      } catch {}

      const zipId = randomUUID();
      const stageDir = path.join(stageRoot, zipId);
      fs.mkdirSync(stageDir, { recursive: true });

      const assets = assetsOf(project);
      const boards = project.episodes().map(ep => {
        try { return { episode: ep.episode, shots: storyboard(project, ep.episode).shots }; }
        catch { return { episode: ep.episode, shots: [] }; }
      });

      const entries = [];
      const skipped = [];
      const manifest = { projectId: project.manifest.projectId, files: {} };

      for (let i = 0; i < rawEntries.length; i++) {
        const item = rawEntries[i];
        const fmt = detectMedia(item.data);
        if (!fmt) {
          skipped.push({ path: item.path, reason: '非支持的图片/视频/音频格式' });
          continue;
        }
        if (item.data.length > MAX_BYTES[fmt.kind]) {
          skipped.push({ path: item.path, reason: '单文件超过体积上限' });
          continue;
        }
        const entryKey = String(entries.length);
        const stageFile = path.join(stageDir, entryKey + fmt.ext);
        fs.writeFileSync(stageFile, item.data);
        manifest.files[entryKey] = { path: stageFile, name: item.name, relPath: item.path, kind: fmt.kind, mime: fmt.mime, size: item.data.length };

        const suggested = inferBatchTarget({ relPath: item.path, kind: fmt.kind, assets, boards });
        entries.push({
          entryKey,
          relPath: item.path,
          name: item.name,
          kind: fmt.kind,
          mime: fmt.mime,
          size: item.data.length,
          previewUrl: `/api/projects/${encodeURIComponent(project.manifest.projectId)}/media/zip-stage/${zipId}/${entryKey}`,
          suggested
        });
      }

      if (!entries.length) {
        fs.rmSync(stageDir, { recursive: true, force: true });
        throw new ProjectError('INVALID', '压缩包内未找到可用的图片、视频或音频文件', { skipped });
      }
      fs.writeFileSync(path.join(stageDir, 'manifest.json'), JSON.stringify(manifest));
      return { projectId: project.manifest.projectId, zipId, filename: input.filename ?? 'upload.zip', entries, skipped };
    },
    getZipStageFile({ projectId, zipId, entryKey }) {
      need(typeof zipId === 'string' && /^[0-9a-f-]{36}$/i.test(zipId), 'zipId 无效');
      need(typeof entryKey === 'string' && /^\d{1,4}$/.test(entryKey), 'entryKey 无效');
      const metaFile = path.join(os.tmpdir(), 'openbacklot-zip-stage', zipId, 'manifest.json');
      let manifest;
      try { manifest = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch { throw new ProjectError('NOT_FOUND', '压缩包缓存已过期，请重新上传'); }
      need(manifest.projectId === projectId, 'zipId 不属于当前作品');
      const item = manifest.files?.[entryKey];
      if (!item || !fs.existsSync(item.path)) throw new ProjectError('NOT_FOUND', '找不到压缩包中的该条目');
      return { path: item.path, mime: item.mime, size: item.size };
    },
    async commitMediaZip(input, caller) {
      userOnly(caller, '批量导入压缩包素材');
      const project = handle(input.projectId);
      need(typeof input.zipId === 'string' && /^[0-9a-f-]{36}$/i.test(input.zipId), 'zipId 无效');
      need(Array.isArray(input.items) && input.items.length > 0 && input.items.length <= 300, 'items 须为 1–300 条分配记录');
      const stageDir = path.join(os.tmpdir(), 'openbacklot-zip-stage', input.zipId);
      const metaFile = path.join(stageDir, 'manifest.json');
      let manifest;
      try { manifest = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch { throw new ProjectError('NOT_FOUND', '压缩包缓存已过期，请重新上传'); }
      need(manifest.projectId === project.manifest.projectId, 'zipId 不属于当前作品');

      const results = [];
      let failed = 0;
      for (const item of input.items) {
        const entry = manifest.files?.[String(item.entryKey)];
        if (!entry || !fs.existsSync(entry.path)) {
          failed++;
          results.push({ entryKey: item.entryKey, ok: false, error: '压缩包条目不存在或已过期' });
          continue;
        }
        try {
          const bytes = fs.readFileSync(entry.path);
          if (!item.use) {
            const stored = project.storeSuppliedMedia(entry.name, bytes, entry.kind);
            results.push({ entryKey: item.entryKey, ok: true, storedOnly: true, id: stored.id, name: stored.name });
          } else {
            const attached = await this.attachMedia({
              projectId: project.manifest.projectId,
              ...(item.asset ? { asset: item.asset } : { episode: item.episode, shot: item.shot }),
              use: item.use,
              ...(item.assetsRevisionId ? { assetsRevisionId: item.assetsRevisionId } : {}),
              buffer: bytes,
              filename: entry.name,
              operationId: item.operationId || randomUUID()
            }, caller);
            results.push({ entryKey: item.entryKey, ok: true, media: attached.media, duplicate: attached.duplicate, autoApproved: attached.autoApproved });
          }
        } catch (e) {
          failed++;
          results.push({ entryKey: item.entryKey, ok: false, error: e.message });
        }
      }
      if (failed === 0) fs.rmSync(stageDir, { recursive: true, force: true });
      return { projectId: project.manifest.projectId, total: results.length, succeeded: results.length - failed, failed, results };
    }
  };
}

export function inferBatchTarget({ relPath, kind, assets = [], boards = [] }) {
  const clean = String(relPath || '').replace(/\\/g, '/');
  const parts = clean.split('/').filter(Boolean);
  const dirs = parts.slice(0, -1).join('/');
  const base = (parts.at(-1) || '').replace(/\.[^.]+$/, '');
  const sortedAssets = [...assets]
    .filter(a => a && a.name && a.type !== 'style')
    .sort((a, b) => b.name.length - a.name.length);

  // Match parent directory segment exactly first, then substring in folder/filename.
  const dirSegments = parts.slice(0, -1);
  let matchedAsset = sortedAssets.find(a => dirSegments.some(seg => seg === a.name || seg.includes(a.name)))
    ?? sortedAssets.find(a => base === a.name || base.includes(a.name));

  if (matchedAsset) {
    if (kind === 'audio' && matchedAsset.type === 'character') {
      return { asset: matchedAsset.name, use: 'voice_sample' };
    }
    if (kind === 'image') {
      if (matchedAsset.type === 'character' && /(?:多视图|三视图|四视图|设定图|sheet)/iu.test(dirs + '/' + base)) {
        return { asset: matchedAsset.name, use: 'sheet' };
      }
      return { asset: matchedAsset.name, use: 'portrait' };
    }
  }

  // Shot matching: E01 / 第1集 + shot seq
  const epMatch = /(?:^|[/_\s-])(?:e|ep|episode|第\s*)0*(\d{1,3})\s*集?/iu.exec(dirs + '/' + base);
  const targetEp = epMatch ? Number(epMatch[1]) : (boards[0]?.episode ?? 1);
  const board = boards.find(b => b.episode === targetEp) ?? boards[0];
  if (board?.shots?.length) {
    const shotMatch = /(?:shot|s|镜(?:头)?|第)[\s_-]*0*(\d{1,4})|^0*(\d{1,4})(?:[_\s-]|$)/iu.exec(base);
    const seq = shotMatch ? Number(shotMatch[1] ?? shotMatch[2]) : null;
    const hit = seq != null ? board.shots.find(s => Number(s.seq) === seq) : null;
    if (hit) {
      const use = kind === 'video' ? 'video' : kind === 'audio' ? 'voice' : 'first_frame';
      return { episode: board.episode, shot: hit.id, seq: hit.seq, use };
    }
  }
  return null;
}
