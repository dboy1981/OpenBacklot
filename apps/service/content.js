// Content use cases for the writing roles (项目主管 / 策划设定编剧 / 调度分镜提示词), shared by HTTP and MCP.
// The Agent writes; this layer validates structure, runs the ported rules, stores versions and reports checks.
import { annotateWarnings, pendingWarnings, recordWarningEvidence, warningGuidance, WARNING_REPAIR } from './board-warnings.js';
import { trialDrafts } from './trial-drafts.js';
import { fingerprint } from '../../packages/production/frame-verdict.js';
import { contentTarget, ProjectError, shotSlot, targetInfo } from '../../packages/project/index.js';
import { aspectRatioFromString } from '../../packages/project/policies.js';
import { assetSlot } from '../../packages/project/media.js';
import { validate, SHOT_FIELDS, characterDescription } from '../../packages/production/schemas.js';
import { writingGuide } from '../../packages/production/guides.js';
import { checkScript, checkBoard, boardReadiness } from '../../packages/production/qc-rules.js';
import { inspectStage } from '../../packages/production/stage-kits.js';
import { previewGate, submitGate } from '../../packages/production/shot-gates.js';
import { segmentLimit } from '../../packages/production/scene-batch.js';
import { timeBudget } from '../../packages/production/time-budget.js';
import { creativeBrief } from '../../packages/production/creative-brief.js';
import { originalEpisodes, looksLikeScreenplay } from '../../packages/production/original.js';
import { analyzeContentImpact } from './change-impact.js';
import { withAcceptedPortraits, syncShotPromptTags, buildCharacterRefs, enrichGateShots } from './shot-refs.js';
import { submissionMark } from '../../packages/production/shot-prompt-template.js';
import { summarizeAestheticBiases, summarizeImplicitDirectorTastes } from './feedback-learning.js';
import { compileShotTiers } from '../../packages/production/shot-tier-compiler.js';
import { selectCraftAdvice } from '../../packages/production/craft-knowledge.js';
import { planStoryboardGrids } from '../../packages/production/grid-storyboard.js';

export const CONTENT_KINDS = ['director', 'outline', 'assets', 'episode', 'story_state', 'blocking', 'storyboard'];
export const KIND_LABEL = { director: '导演设定', outline: '大纲', assets: '设定库', episode: '剧本', story_state: '剧情状态', blocking: '场面调度', storyboard: '分镜' };
const EPISODIC = new Set(['episode', 'story_state', 'blocking', 'storyboard']);
// What the user writes or uploads themselves needs no review by themselves: outlines and scripts (with the story state
// that rides along) submitted from the workbench take effect at once. Agent submissions stay candidates for the user.
export const USER_AUTO_APPROVE = new Set(['outline', 'episode', 'story_state']);
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const text = bytes => { try { return decoder.decode(bytes); } catch { return null; } };
const need = (ok, message, details) => { if (!ok) throw new ProjectError('INVALID', message, details); };

// Stable shot IDs: media (takes, first frames, voice) hang off the shot, not its position, so reordering keeps them.
// Storyboards written before 0.6 have no IDs; their shots are known as s001, s002… by position until resubmitted.
const SHOT_ID = /^[a-z][0-9a-z]{2,15}$/;
export const shotIdOf = (shot, i) => (shot && SHOT_ID.test(shot.id ?? '') ? shot.id : 's' + String(shot?.seq ?? i + 1).padStart(3, '0'));
const newShotId = used => { for (;;) { const id = 'k' + Math.random().toString(36).slice(2, 8).padEnd(6, '0'); if (!used.has(id)) return id; } };
export function assignShotIds(given, clean, baseShots = []) {
  const used = new Set();
  return clean.map((shot, i) => {
    let id = given[i];
    if (!(typeof id === 'string' && SHOT_ID.test(id)) || used.has(id)) {
      // No usable ID: a shot at the same position in the base keeps its identity, otherwise it is new.
      const fromBase = given[i] == null && baseShots[i] ? shotIdOf(baseShots[i], i) : null;
      id = fromBase && !used.has(fromBase) && !given.includes(fromBase) ? fromBase : newShotId(new Set([...used, ...given]));
    }
    used.add(id);
    return { seq: shot.seq, id, ...Object.fromEntries(Object.entries(shot).filter(([k]) => k !== 'seq' && k !== 'id')) };
  });
}

export function kindOf(input) {
  need(CONTENT_KINDS.includes(input.kind), 'kind 须为 ' + CONTENT_KINDS.join(' / '));
  if (!EPISODIC.has(input.kind)) return { kind: input.kind, episode: null };
  const episode = Number(input.episode);
  need(Number.isSafeInteger(episode) && episode >= 1, 'episode 须为正整数');
  return { kind: input.kind, episode };
}

// Bytes on disk: scripts stay verbatim text; everything else is normalized JSON.
export const STORYBOARD_REPAIR = '请本地 Agent 按镜号自行返修并复检。台词超时就同步调整时长、提示词时间码或拆镜；可合并的连场镜头保留原对白、说话人、动作顺序和参考素材。中间稿只保存。若修订两次仍未通过或涉及改动原意，用 allowWarnings=true 展示分镜和问题，请用户决定。';
export function requireReviewableStoryboard(checks) {
  if (checks.errors.length) throw new ProjectError('STORYBOARD_REPAIR_REQUIRED', STORYBOARD_REPAIR, { errors: checks.errors });
  const pending = pendingWarnings(checks);
  if (pending.length) throw new ProjectError('STORYBOARD_REPAIR_REQUIRED', WARNING_REPAIR, { errors: [], warnings: pending });
}

function decode(kind, bytes) {
  const t = text(bytes);
  if (kind === 'episode') return { text: t };
  try { return { value: JSON.parse(t) }; } catch { return { text: t, invalid: true }; }
}

export function createContent({ handle, warningReviewEnabled = () => true, videoModelFor = null, routingFor = null }) {
  const accepted = (project, kind, episode) => {
    const view = project.view(contentTarget(kind, episode));
    return view.accepted ? { id: view.accepted, ...decode(kind, project.read(view.accepted).bytes) } : null;
  };
  const directorOf = project => accepted(project, 'director')?.value ?? null;
  const activeDirector = project => {
    const acc = directorOf(project);
    if (acc) return acc;
    try {
      const view = project.view(contentTarget('director'));
      const latest = view.revisions?.filter(r => r.state !== 'rejected').at(-1);
      return latest ? decode('director', project.read(latest.id).bytes)?.value ?? null : null;
    } catch { return null; }
  };
  const syncDirectorPolicies = (project, revisionId, actor = 'agent:director-sync') => {
    try {
      const row = project.read(revisionId);
      if (targetInfo(row.target).kind !== 'director') return null;
      const val = JSON.parse(text(row.bytes) || 'null');
      if (!val || typeof val !== 'object') return null;
      const current = project.policy?.('planDefaults') ?? {};
      const patch = {};
      const mappedRatio = aspectRatioFromString(val.format?.aspect_ratio);
      if (mappedRatio) {
        patch.aspectRatio = mappedRatio;
        if (mappedRatio !== 'portrait' && ['cn-microdrama-vertical', 'global-vertical-ott'].includes(current.deliveryProfile ?? 'cn-microdrama-vertical')) {
          patch.deliveryProfile = 'broadcast-ebu-r128';
        }
      }
      const curPreset = current.mediaStylePreset ?? {};
      const presetPatch = {};
      if (val.format?.mode) presetPatch.medium = String(val.format.mode).trim().slice(0, 80);
      if (val.lighting_and_color?.color_palette) presetPatch.tone = String(val.lighting_and_color.color_palette).trim().slice(0, 100);
      if (val.format?.cutting_rhythm) presetPatch.pacingArchetype = String(val.format.cutting_rhythm).trim().slice(0, 100);
      if (Object.keys(presetPatch).length) patch.mediaStylePreset = { ...curPreset, ...presetPatch };
      if (['emotion_first', 'balanced', 'continuity_strict'].includes(val.tension_profile?.murch_priority)) {
        patch.murchPriority = val.tension_profile.murch_priority;
      }
      if (Object.keys(patch).length && project.setPolicy) {
        return project.setPolicy('planDefaults', patch, actor);
      }
    } catch {}
    return null;
  };
  const acceptedAssets = project => {
    const a = accepted(project, 'assets');
    return Array.isArray(a?.value) ? a.value : [];
  };
  const outlineOf = project => accepted(project, 'outline')?.value ?? null;
  const projectInfo = project => {
    const outline = outlineOf(project);
    // 片长预算要对照用户原稿：只取看起来是剧本的原稿，创作要求之类的说明文件不算篇幅。
    let original = '';
    try { original = project.originals().map(o => text(o.bytes)).filter(t => t != null && looksLikeScreenplay(t)).join('\n'); } catch {}
    return { name: project.manifest.title, premise: outline?.logline ?? '', episode_count: outline?.episodes?.length ?? null, original };
  };

  // Normalize what the Agent or the web submitted into bytes for this kind.
  function encode(project, kind, episode, input, { freshTrial = false } = {}) {
    if (kind === 'episode') {
      let script = input.text;
      if (script == null && input.value != null) script = input.value.script;
      need(typeof script === 'string' && script.length, '剧本须为非空文本（text，或 value.script）');
      // Titles belong to the outline; default to it so a bare script still validates.
      const title = input.value?.title || outlineOf(project)?.episodes?.find(e => e.no === episode)?.title || `第 ${episode} 集`;
      const v = validate('episode', { title, script, summary: input.value?.summary ?? '' });
      if (!v.ok) throw new ProjectError('INVALID', '剧本结构不符', { errors: v.errors });
      return { bytes: Buffer.from(script, 'utf8'), warnings: v.warnings ?? [], narrative: input.value?.narrative_state ?? null };
    }
    let value = input.value;
    if (value === undefined && typeof input.text === 'string') {
      try { value = JSON.parse(input.text); } catch { throw new ProjectError('INVALID', '内容须为 JSON（value 对象，或可解析的 text）'); }
    }
    const options = {};
    if (kind === 'storyboard' || kind === 'blocking') options.assets = freshTrial ? [] : acceptedAssets(project);
    let givenIds = null;
    if (kind === 'storyboard') {
      const raw = Array.isArray(value) ? value : value?.shots;
      if (Array.isArray(raw)) {
        const oneClick = Boolean(project.policy?.('planDefaults')?.oneClickAuto);
        const portraitAssets = oneClick && !freshTrial ? withAcceptedPortraits(project, options.assets) : null;
        const syncedRaw = portraitAssets
          ? raw.map(s => (s && typeof s === 'object' ? syncShotPromptTags(project, s, portraitAssets) : s))
          : raw;
        givenIds = syncedRaw.map(s => (s && typeof s === 'object' ? s.id : undefined));
        const stripped = syncedRaw.map(s => (s && typeof s === 'object' ? Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'id')) : s));
        value = Array.isArray(value) ? stripped : { ...value, shots: stripped };
      }
    }
    const v = validate(kind, value, options);
    if (!v.ok) throw new ProjectError('INVALID', `${KIND_LABEL[kind]}结构不符，共 ${v.errors.length} 处`, { errors: v.errors.slice(0, 50) });
    if (givenIds) {
      const baseId = input.expectedBase ?? project.view(contentTarget('storyboard', episode)).accepted;
      let baseShots = [];
      if (baseId) { try { baseShots = JSON.parse(text(project.read(baseId).bytes)).shots ?? []; } catch {} }
      v.value.shots = assignShotIds(givenIds, v.value.shots, baseShots);
    }
    return { bytes: Buffer.from(JSON.stringify(v.value, null, 2) + '\n', 'utf8'), warnings: v.warnings ?? [] };
  }

  // Rule checks for one version. errors block approval in spirit (the author decides); warnings are advice.
  function checks(project, kind, episode, decoded, assetLibrary = null, revisionId = decoded.id) {
    const errors = [], warnings = [], byShot = {};
    const shotBucket = seq => (byShot[seq] ??= { errors: [], warnings: [] });
    const add = (list, item) => { list.push(item); if (item.seq != null) (list === errors ? shotBucket(item.seq).errors : shotBucket(item.seq).warnings).push(item); };
    const fromFindings = report => {
      for (const f of report.findings ?? []) {
        const advice = kind === 'storyboard' && f.level === 'warn' && !f.userConstraint &&
          (f.creativeAdvice || ['B20','B21','B22','B28','B29','B31','D03','D04','D05'].includes(f.id));
        const item = { ...(advice && {creativeAdvice:true,advisoryOnly:true}), code: f.id, message: (f.title ? f.title + '：' : '') + (f.detail ?? ''), seq: f.seq ?? null, where: f.seq != null ? `#${f.seq}` : null, fix: f.fix ?? null };
        add(f.level === 'block' ? errors : warnings, item);
      }
    };
    try {
      let trialScript = null;
      if (kind === 'storyboard' && revisionId && decoded.value?.shots?.length === 1) {
        // Only a trial and its single-shot edits inherit these draft references.
        // They are scoped to review and are never passed to the generation path.
        const versions = project.view(contentTarget(kind, episode)).revisions;
        const byId = new Map(versions.map(row => [row.id, row]));
        const version = byId.get(revisionId);
        let root = version;
        while (root?.base) root = byId.get(root.base);
        const batch = root && project.media.measurement(root.id, 'trial-drafts-v1');
        if (batch && version.state === 'candidate') {
          const [, assetsId, scriptId] = batch.ids;
          const library = project.read(assetsId);
          if (library.state === 'candidate' && !project.view(library.target).accepted)
            assetLibrary ??= decode('assets', library.bytes).value;
          const script = project.read(scriptId);
          if (script.state === 'candidate') trialScript = { id: script.id, text: text(script.bytes) };
        }
      }
      const assets = withAcceptedPortraits(project, assetLibrary ?? acceptedAssets(project));
      const director = directorOf(project);
      const routing = routingFor ? routingFor(project) : null;
      if (kind === 'director' && decoded.value) {
        fromFindings(inspectStage('director', {
          director: decoded.value,
          routing,
          assets: assetLibrary ?? acceptedAssets(project),
          outline: outlineOf(project),
          project: projectInfo(project)
        }));
      }
      if (kind === 'episode' && decoded.text != null) {
        // 带编号的检查项由下面的 inspectStage 统一给出；这里只留它不收的“结尾意图”。
        for (const c of checkScript(decoded.text, assets, creativeBrief(projectInfo(project), episode))) if (c.item === '结尾意图') add(warnings, { code: c.item, message: c.comment });
        fromFindings(inspectStage('script', { project: projectInfo(project), episode: { no: episode, script: decoded.text, script_locked: 0 }, assets }));
      }
      if (kind === 'storyboard' && Array.isArray(decoded.value?.shots)) {
        const videoModel = videoModelFor ? videoModelFor(project) : '';
        const shots = decoded.value.shots.map((s, i) => {
          const slot = shotSlot(episode, shotIdOf(s, i), 'video');
          const hasTake = Boolean(s.hasTake || project.media.listSlot(slot).versions.length || project.media.listGenerations(slot).some(g => ['reserved', 'submitted', 'unknown'].includes(g.state)));
          return hasTake ? { ...s, hasTake: true } : s;
        });
        const scriptRev = accepted(project, 'episode', episode) ?? trialScript;
        const script = scriptRev?.text ?? '';
        const blocking = accepted(project, 'blocking', episode)?.value ?? null;
        const advisories = [], technical = [];
        const checkBoardSet = new Set();
        for (const [seq, list] of Object.entries(checkBoard(shots, assets, { advisories, technical, creative:[], maxSeconds: segmentLimit(videoModel), skipFramingRun: Boolean(director) }))) for (const message of list) {
          checkBoardSet.add(`${seq}:${message}`);
          add(errors, { seq: Number(seq), where: `#${seq}`, message });
        }
        for (const item of technical) {
          checkBoardSet.add(`${item.seq}:${item.message}`);
          add(errors,{...item,where:`#${item.seq}`});
        }
        for (const item of advisories) add(warnings, { ...item, creativeAdvice:true, advisoryOnly:true, code: 'LIP_SYNC_REVIEW', where: `#${item.seq}` });
        const redlines = Array.isArray(project.policy?.('planDefaults')?.redlines) ? project.policy('planDefaults').redlines : [];
        const batchPolicy = project.policy?.('planDefaults')?.batchPolicy ?? 'auto';
        // checkBoard 的提示上面已经逐条记过，仅去重同一批 B20/B21，保留 stage-kits 自身的同机位/尾帧冲突/红线等 B21 检查。
        const board = inspectStage('storyboard', { project: projectInfo(project), episode: { no: episode, script, board_locked: 0, blocking }, shots, assets, videoModel, redlines, director, routing, batchPolicy });
        fromFindings({ findings: (board.findings ?? []).filter(f => !((f.id === 'B20' || f.id === 'B21') && checkBoardSet.has(`${f.seq ?? ''}:${f.detail}`))) });
        const runtime = creativeBrief(projectInfo(project), episode).runtime;
        if (script) for (const f of timeBudget(script, shots, { runtime, maxSeconds: segmentLimit(videoModel) }).findings ?? []) {
          // 整集合计由 B13 把关，这里只报到段和镜；偏短这类 info 只在工作台的预算表里看。
          if (f.level !== 'warn' || f.where === '整集' && /^分镜合计/.test(f.text)) continue;
          add(warnings, { ...(f.estimateOnly && { creativeAdvice:true, advisoryOnly:true }), ...(f.resolution && { resolution: f.resolution }), code: 'TIME_BUDGET', message: f.where + '：' + f.text, seq: f.seq ?? null, where: f.seq != null ? `#${f.seq}` : null });
        }
        if (warnings.length && revisionId) {
          const contextKey = fingerprint([scriptRev?.id, assets, blocking, director, videoModel, redlines, batchPolicy, runtime]);
          annotateWarnings(project, revisionId, contextKey, warnings, warningReviewEnabled(project));
        }
      }
      if (kind === 'assets' && Array.isArray(decoded.value)) {
        const episodes = project.contentEpisodes().map(no => ({ script: accepted(project, 'episode', no)?.text ?? '', script_locked: 0, board_locked: 0,
          shots: accepted(project, 'storyboard', no)?.value?.shots ?? [] }));
        // 带上已采纳的图片再查，否则存稿回执会把所有设定都报成“还没有图片”。
        fromFindings(inspectStage('assets', { assets: withAcceptedPortraits(project, decoded.value), episodes, director }));
      }
    } catch (error) {
      (kind === 'storyboard' ? errors : warnings).push({ code: 'INSPECTION_FAILED', message: '规则检查未完成：' + error.message });
    }
    if (decoded.invalid) errors.push({ message: '文件不是有效的 JSON（可能被外部编辑过）' });
    return { errors, warnings, byShot };
  }

  const summary = row => ({ id: row.id, state: row.state, base: row.base, digest: row.digest, source: row.source ?? null, created: row.created, review: row.review ?? null });

  function parseShotSelectors({ shot = null, shots = null, range = null } = {}) {
    const ids = new Set();
    const seqs = new Set();
    const addToken = tok => {
      if (tok == null || tok === '') return;
      const n = Number(tok);
      if (Number.isSafeInteger(n) && n >= 1) seqs.add(n);
      ids.add(String(tok));
    };
    if (shot != null) addToken(shot);
    if (Array.isArray(shots)) {
      for (const s of shots) addToken(s);
    }
    if (typeof range === 'string' && range.trim()) {
      for (const part of range.split(',').map(p => p.trim()).filter(Boolean)) {
        const m = part.match(/^(\d+)\s*[-–~:]\s*(\d+)$/);
        if (m) {
          const start = Number(m[1]);
          const end = Number(m[2]);
          need(start >= 1 && end >= start && end - start <= 200, `range 无效：${part}`);
          for (let k = start; k <= end; k++) seqs.add(k);
        } else {
          need(/^\d+$/.test(part) && Number(part) >= 1, `range 无效：${part}`);
          seqs.add(Number(part));
        }
      }
    }
    return { hasFilter: ids.size > 0 || seqs.size > 0, ids, seqs };
  }

  function sliceDecoded(kind, decoded, { mode = 'full', shot = null, shots = null, range = null, assetNames = null } = {}) {
    if (mode !== 'slice' || !decoded?.value) return { decoded, slicedSeq: null, slicedSeqs: null };
    if (kind === 'storyboard' && Array.isArray(decoded.value?.shots)) {
      const sel = parseShotSelectors({ shot, shots, range });
      if (sel.hasFilter) {
        const hits = decoded.value.shots.filter((s, i) => sel.seqs.has(s.seq) || sel.ids.has(shotIdOf(s, i)));
        const hitSeqs = new Set(hits.map(s => s.seq));
        for (const q of sel.seqs) hitSeqs.add(q);
        const isSingle = shot != null && !Array.isArray(shots) && !range;
        return {
          decoded: {
            ...decoded,
            value: { ...decoded.value, shots: hits },
            ...(isSingle ? { slicedToShot: shot } : { slicedToShots: hits.map(s => s.seq) })
          },
          slicedSeq: isSingle ? (hits[0]?.seq ?? (Number.isSafeInteger(Number(shot)) ? Number(shot) : null)) : null,
          slicedSeqs: hitSeqs.size ? hitSeqs : null
        };
      }
    }
    if (kind === 'assets' && Array.isArray(decoded.value) && Array.isArray(assetNames)) {
      const allow = new Set(assetNames);
      return {
        decoded: { ...decoded, value: decoded.value.filter(a => a.type === 'style' || allow.has(a.name)), slicedToAssets: [...allow] },
        slicedSeq: null,
        slicedSeqs: null
      };
    }
    return { decoded, slicedSeq: null, slicedSeqs: null };
  }

  function filterChecksToSeq(checkReport, seqOrSet) {
    if (!checkReport || seqOrSet == null) return checkReport;
    const seqSet = seqOrSet instanceof Set ? seqOrSet : new Set([seqOrSet]);
    const keep = item => item.seq == null || seqSet.has(item.seq);
    const byShot = {};
    if (checkReport.byShot) {
      for (const s of seqSet) {
        if (checkReport.byShot[s]) byShot[s] = checkReport.byShot[s];
      }
    }
    return {
      errors: (checkReport.errors ?? []).filter(keep),
      warnings: (checkReport.warnings ?? []).filter(keep),
      byShot
    };
  }

  function getContent(input) {
    const project = handle(input.projectId);
    if (input.kind === 'revision' || input.revisionId) {
      need(typeof input.revisionId === 'string' && input.revisionId, '缺少 revisionId');
      const rev = getRevisionContent(project, input.revisionId, null, {
        mode: input.mode ?? 'full', shot: input.shot, shots: input.shots, range: input.range, assetNames: input.assetNames, includeChecks: input.includeChecks
      });
      if (input.kind && input.kind !== 'revision') need(rev.kind === input.kind, '版本与内容类别不符');
      return rev;
    }
    if (input.kind === 'board') {
      const ep = Number(input.episode);
      need(Number.isSafeInteger(ep) && ep >= 1, 'episode 须为正整数');
      const board = project.board(ep);
      if (input.knownRevisionId && board.accepted && input.knownRevisionId === board.accepted) {
        return { projectId: project.manifest.projectId, kind: 'board', episode: ep, revisionId: board.accepted, unchanged: true, locked: true };
      }
      return {
        projectId: project.manifest.projectId, kind: 'board', episode: ep, target: board.target,
        accepted: board.accepted ? { ...summary({ ...project.read(board.accepted), state: 'accepted' }), text: text(project.read(board.accepted).bytes) } : null,
        revisions: board.revisions.map(summary)
      };
    }
    const { kind, episode } = kindOf(input);
    const target = contentTarget(kind, episode);
    const view = project.view(target);
    const mode = input.mode ?? 'full';
    if (input.knownRevisionId && view.accepted && input.knownRevisionId === view.accepted && !view.revisions.some(r => r.state === 'candidate')) {
      return { projectId: project.manifest.projectId, kind, label: KIND_LABEL[kind], episode, target, revisionId: view.accepted, unchanged: true, locked: true };
    }
    if (mode === 'digest') {
      const accRow = view.accepted ? project.read(view.accepted) : null;
      let digestSummary = {};
      if (accRow) {
        const dec = decode(kind, accRow.bytes);
        if (kind === 'assets' && Array.isArray(dec?.value)) {
          digestSummary = {
            assetIndex: dec.value.map(a => ({
              type: a.type,
              name: a.name,
              ...(a.look_from ? { hasLook: true } : {})
            }))
          };
        } else if (kind === 'outline' && Array.isArray(dec?.value?.episodes)) {
          digestSummary = {
            episodes: dec.value.episodes.map((e, i) => ({ no: e.no ?? i + 1, title: e.title }))
          };
        } else if (kind === 'storyboard' && Array.isArray(dec?.value?.shots)) {
          digestSummary = { shotCount: dec.value.shots.length };
        }
      }
      return {
        projectId: project.manifest.projectId, kind, label: KIND_LABEL[kind], episode, target,
        accepted: accRow ? { id: accRow.id, digest: accRow.digest, locked: true, ...digestSummary } : null,
        revisions: view.revisions.map(summary)
      };
    }
    let acc = view.accepted ? (() => { const r = project.read(view.accepted); return { ...summary({ ...r, state: 'accepted' }), ...decode(kind, r.bytes) }; })() : null;
    if (mode === 'slice' && acc) {
      acc = sliceDecoded(kind, acc, { mode, shot: input.shot, shots: input.shots, range: input.range, assetNames: input.assetNames }).decoded;
    }
    const out = { projectId: project.manifest.projectId, kind, label: KIND_LABEL[kind], episode, target,
      accepted: acc, revisions: view.revisions.map(summary),
      checks: acc && input.includeChecks !== false && mode === 'full' ? checks(project, kind, episode, acc) : null };
    if (kind === 'storyboard' && mode === 'full') {
      const legacy = project.view(contentTarget('board', episode));
      if (legacy.accepted) out.legacy = { id: legacy.accepted, text: text(project.read(legacy.accepted).bytes) };
    }
    return out;
  }

  function getRevisionContent(project, id, assetLibrary = null, options = {}) {
    const r = project.read(id);
    const info = targetInfo(r.target);
    const kind = info.kind === 'board' ? 'board' : info.kind;
    const mode = options.mode ?? 'full';
    const v = project.view(r.target).revisions.find(x => x.id === id);
    if (mode === 'digest') {
      return { projectId: project.manifest.projectId, kind, episode: info.episode, target: r.target, ...summary(v ?? r), digestMode: true };
    }
    const rawDecoded = kind === 'board' || kind === 'original' ? { text: text(r.bytes) } : decode(kind, r.bytes);
    const fullChecks = CONTENT_KINDS.includes(kind) && options.includeChecks !== false
      ? checks(project, kind, info.episode, rawDecoded, assetLibrary, id)
      : null;
    const { decoded, slicedSeq, slicedSeqs } = sliceDecoded(kind, rawDecoded, { mode, shot: options.shot, shots: options.shots, range: options.range, assetNames: options.assetNames });
    const scopedChecks = mode === 'slice' && (slicedSeqs ?? slicedSeq) != null ? filterChecksToSeq(fullChecks, slicedSeqs ?? slicedSeq) : fullChecks;
    return { projectId: project.manifest.projectId, kind, episode: info.episode, target: r.target, ...summary(v ?? r), ...decoded,
      checks: scopedChecks };
  }

  // Single source of truth for whether a text/storyboard stage auto-approves when rule checks pass.
  function shouldAutoApproveContent(project, kind, { planAutoAdvance = false } = {}) {
    if (!CONTENT_KINDS.includes(kind)) return false;
    const pd = project.policy?.('planDefaults') ?? {};
    if (pd.oneClickAuto) return true;
    const kickoffDone = Boolean(project.policy?.('kickoff')?.completed);
    const autoAdvance = Boolean(planAutoAdvance || (kickoffDone && project.automationOptions?.().autoAdvance));
    if (!autoAdvance) return false;
    const reviewMode = pd.reviewMode ?? 'minimal';
    if (reviewMode === 'every_step') return false;
    if (reviewMode === 'auto_all') return true;
    if (reviewMode === 'milestones') return !['outline', 'assets', 'storyboard'].includes(kind);
    return kind !== 'storyboard';
  }

  // The user's own outline or script is adopted on submission; under oneClickAuto or autoAdvance reviewMode, clean rule-checked revisions auto-adopt too.
  function autoApprove(project, id, caller, { planAutoAdvance = false } = {}) {
    const row = project.read(id);
    const { kind, episode } = targetInfo(row.target);
    if (shouldAutoApproveContent(project, kind, { planAutoAdvance })) {
      const check = getRevisionContent(project, id)?.checks;
      if (check && !check.errors.length && !pendingWarnings(check).length && !check.warnings.some(w => w.message.startsWith('规则检查未完成'))) {
        const oneClick = Boolean(project.policy?.('planDefaults')?.oneClickAuto);
        const actor = oneClick ? 'agent:one-click-auto' : 'agent:autoadvance';
        const note = oneClick
          ? `一键成片已授权：${KIND_LABEL[kind] || kind}${episode ? ` 第 ${episode} 集` : ''}规则检查通过自动采纳`
          : `已开启自动推进：${KIND_LABEL[kind] || kind}${episode ? ` 第 ${episode} 集` : ''}规则检查通过自动采纳`;
        try {
          project.approve(id, { actor, note });
          if (kind === 'director') syncDirectorPolicies(project, id, actor);
          return { approved: true };
        } catch (error) {
          if (error.code !== 'CONFLICT') throw error;
          return { approved: false, reason: '未能直接生效：' + error.message };
        }
      }
      return { approved: false, checksFailed: true, errors: check?.errors ?? [] };
    }
    if (caller?.kind !== 'user' || !caller.canApprove) return null;
    if (!USER_AUTO_APPROVE.has(kind)) return null;
    try { project.approve(id, { actor: caller.actor }); if (kind === 'director') syncDirectorPolicies(project, id, caller.actor); return { approved: true }; }
    catch (error) { if (error.code !== 'CONFLICT') throw error; return { approved: false, reason: '未能直接生效：' + error.message }; }
  }

  function submitTrial(input, caller) {
    const project = handle(input.projectId);
    const drafts = trialDrafts(input, project.manifest.title);
    // Validate all inputs before writing the first revision.
    const entries = drafts.map(d => ({ target: contentTarget(d.kind, d.episode),
      bytes: encode(project, d.kind, d.episode, d, { freshTrial: true }).bytes }));
    const { ids, replayed } = project.submitTrial(entries, input.operationId, caller?.actor ?? null);
    const versions = ids.map(id => getRevisionContent(project, id));
    const board = versions.at(-1);
    const issues = versions.flatMap(v => v.checks.errors.map(e => ({ kind: v.kind, ...e })));
    const warnings = pendingWarnings(board.checks, { includeAdvisory: true });
    const advice = board.checks.warnings.filter(w => w.creativeAdvice).map(w => w.message);
    const ready = !issues.length && !warnings.length && versions.every(v => v.state === 'candidate');
    const projectId = input.projectId;
    const guidance = replayed || versions.some(v => v.state !== 'candidate')
      ? { owner: 'agent', tool: 'get_plan', args: { projectId, resume: true }, message: '这是已保存的试拍稿。先核对当前状态，不要重复送审。' }
      : ready ? { owner: 'agent', tool: 'complete_task', args: { projectId, action: 'submit_for_review', type: 'content', versionIds: ids },
          message: '四份草稿已保存。定稿后合并送审一次，采纳后再按制作单核对授权。' }
        : { owner: 'agent', tool: 'inspect_stage', args: { projectId, kind: issues[0]?.kind ?? 'storyboard',
            episode: 1, revisionId: versions.find(v => v.kind === issues[0]?.kind)?.id ?? board.id },
            message: '根据检查结果修改对应草稿或逐条核验警告。复检后合并送审最新版本。' };
    return { projectId, episode: 1, kind: 'trial', id: board.id, replayed, guidance,
      drafts: versions.map(({ kind, id, state }) => ({ kind, id, state })),
      ...(issues.length && { errors: issues }), ...(warnings.length && { warnings }), ...(advice.length && { advice }) };
  }

  const LOCK_FIELD_LABELS = {
    line: '台词', speaker: '说话人', action: '动作', framing: '景别', camera: '运镜',
    duration: '时长', scene: '场景', image_prompt: '首帧提示词', last_frame_prompt: '尾帧提示词',
    video_prompt: '视频提示词', emotion: '情绪', business: '微动作', light: '光线'
  };
  function enforceManualLocks(project, episode, nextValue, expectedBase, caller) {
    if (caller?.kind === 'user') return nextValue;
    const baseId = expectedBase ?? project.view(contentTarget('storyboard', episode)).accepted;
    if (!baseId) return nextValue;
    let baseShots;
    try { baseShots = JSON.parse(text(project.read(baseId).bytes))?.shots ?? []; } catch { return nextValue; }
    const nextShots = Array.isArray(nextValue?.shots) ? nextValue.shots : [];
    const nextById = new Map(nextShots.map((s, i) => [shotIdOf(s, i), s]));
    const lockedBase = baseShots
      .map((s, i) => ({ shot: s, id: shotIdOf(s, i), seq: s.seq ?? i + 1, locks: [...new Set((s.locked_fields ?? []).filter(Boolean))] }))
      .filter(entry => entry.locks.length > 0);
    if (!lockedBase.length) return nextValue;
    const violations = [];
    const preserved = nextShots.map(s => ({ ...s }));
    const preservedById = new Map(preserved.map((s, i) => [shotIdOf(s, i), s]));
    for (const entry of lockedBase) {
      const target = preservedById.get(entry.id)
        ?? preserved.find(s => Array.isArray(s.lineage_shot_ids) && s.lineage_shot_ids.includes(entry.id));
      if (!target) {
        violations.push(`第 ${entry.seq} 镜（已锁定：${entry.locks.map(f => LOCK_FIELD_LABELS[f] ?? f).join('、')}）被删除`);
        continue;
      }
      const changed = [];
      for (const field of entry.locks) {
        const beforeVal = entry.shot[field] ?? '';
        const afterVal = target[field] ?? '';
        if (JSON.stringify(beforeVal) !== JSON.stringify(afterVal)) changed.push(LOCK_FIELD_LABELS[field] ?? field);
      }
      if (changed.length) {
        violations.push(`第 ${target.seq ?? entry.seq} 镜的「${changed.join('、')}」已由用户手动锁定`);
        continue;
      }
      if (Array.isArray(target.locked_fields)) {
        const missing = entry.locks.filter(f => !target.locked_fields.includes(f));
        if (missing.length) {
          violations.push(`第 ${target.seq ?? entry.seq} 镜不可由 Agent 解除用户锁定的「${missing.map(f => LOCK_FIELD_LABELS[f] ?? f).join('、')}」`);
          continue;
        }
      } else {
        target.locked_fields = entry.locks;
      }
    }
    if (violations.length) {
      throw new ProjectError('CONFLICT', `人工锁定保护已阻止覆盖：${violations.join('；')}。请保留原值或向用户说明修改建议由用户在工作台解锁。`, { lockedViolations: violations });
    }
    return { ...nextValue, shots: preserved };
  }

  function submitContent(input, caller) {
    const project = handle(input.projectId);
    const { kind, episode } = kindOf(input);
    const target = contentTarget(kind, episode);
    let { bytes, warnings, narrative } = encode(project, kind, episode, input);
    if (kind === 'storyboard' && caller?.kind !== 'user') {
      const parsed = JSON.parse(text(bytes));
      const guarded = enforceManualLocks(project, episode, parsed, input.expectedBase ?? null, caller);
      if (guarded !== parsed) bytes = Buffer.from(JSON.stringify(guarded, null, 2) + '\n', 'utf8');
    }
    const row = project.submit(target, bytes, input.expectedBase ?? null, { operationId: input.operationId ?? undefined, actor: caller?.actor ?? null, draft: caller?.kind === 'host' });
    const extra = [];
    const auto = autoApprove(project, row.id, caller);
    if (kind === 'episode' && narrative) {
      // narrative_state rides along with the script as its own version.
      try {
        const st = project.view(contentTarget('story_state', episode));
        const v = validate('story_state', narrative);
        if (!v.ok) extra.push({ message: '剧情状态未登记：' + v.errors.map(e => e.path + ' ' + e.message).join('；') });
        else {
          const stRow = project.submit(contentTarget('story_state', episode), Buffer.from(JSON.stringify(v.value, null, 2) + '\n'), st.accepted,
            { operationId: input.operationId ? input.operationId + ':state' : undefined, actor: caller?.actor ?? null });
          const stAuto = autoApprove(project, stRow.id, caller);
          if (stAuto && !stAuto.approved) extra.push({ message: '剧情状态' + stAuto.reason });
        }
      } catch (error) { extra.push({ message: '剧情状态未登记：' + error.message }); }
    }
    if (kind === 'episode' && (input.value?.title || input.value?.summary)) extra.push({ message: '剧本标题与简介以大纲为准；需要修改请更新大纲' });
    if (auto && !auto.approved && auto.reason) extra.push({ message: auto.reason });
    if (kind === 'assets' && auto?.approved) syncStoryboardTags(project, { actor: caller?.actor || 'agent:one-click-auto' });
    const revision = getRevisionContent(project, row.id);
    return { ...revision, ...(kind === 'storyboard' && (revision.checks.errors.length ? { next: STORYBOARD_REPAIR } : pendingWarnings(revision.checks).length ? { next: WARNING_REPAIR } : {})), autoApproved: auto ? auto.approved : false, warnings: [...warnings, ...extra] };
  }

  // Sync missing or stale @图片N character tags across episode storyboards (always when force=true, or under oneClickAuto).
  function syncStoryboardTags(project, { episode = null, seq = null, revisionId = null, actor = 'agent:one-click-auto', force = false, approve = false, details = null } = {}) {
    const setDiag = (reason, message, extra = {}) => {
      if (!details) return;
      details.reason = reason;
      details.message = message;
      Object.assign(details, extra);
    };
    if (!force && !project.policy?.('planDefaults')?.oneClickAuto) {
      setDiag('policy_disabled', '当前未开启一键自动补齐策略');
      return [];
    }
    const portraitAssets = withAcceptedPortraits(project, acceptedAssets(project));
    if (!portraitAssets.some(a => a.type === 'character' && (a.image_file || a.image_media))) {
      setDiag('no_portraits', '设定库中还没有已采纳的角色定妆照，请先采纳角色定妆照后再补齐');
      return [];
    }
    const episodes = episode != null ? [Number(episode)] : project.contentEpisodes();
    const targetSeq = seq != null ? Number(seq) : null;
    const updated = [];
    let lastDiag = null;
    const diagnoseNoChange = (shots) => {
      const scoped = targetSeq != null ? shots.filter((s, i) => Number(s?.seq ?? i + 1) === targetSeq) : shots;
      if (!scoped.length) return { reason: 'missing_shot', message: targetSeq != null ? `未找到第 #${targetSeq} 镜，请刷新页面后重试` : '当前分镜版本中没有镜头' };
      const withMark = scoped.filter(s => typeof s?.video_prompt === 'string' && s.video_prompt.trimStart().startsWith(submissionMark));
      if (!withMark.length) return { reason: 'missing_submission_mark', message: '当前分镜提交稿未以【Seedance提交稿】开头，无法自动匹配 @图片N' };
      const withRefs = withMark.filter(s => buildCharacterRefs(project, s, portraitAssets).length > 0);
      if (!withRefs.length) {
        const chars = [...new Set(withMark.flatMap(s => Array.isArray(s.characters) ? s.characters : []).filter(Boolean))];
        return chars.length
          ? { reason: 'shot_missing_portraits', message: `本镜角色（${chars.join('、')}）尚未采纳定妆照，请先在设定库采纳后再补齐` }
          : { reason: 'no_characters', message: '当前镜头尚未填写出场角色，无法自动匹配 @图片N' };
      }
      return { reason: 'already_tagged', message: '当前分镜提交稿中的角色 @图片N 已是最新，无需补齐' };
    };
    for (const ep of episodes) {
      if (!Number.isSafeInteger(ep) || ep < 1) continue;
      const target = contentTarget('storyboard', ep);
      const view = project.view(target);
      let candidateIds;
      if (revisionId) {
        const reqRev = view.revisions.find(r => r.id === revisionId);
        if (!reqRev) {
          lastDiag = { reason: 'revision_not_found', message: '未找到对应的分镜版本，请刷新页面后重试' };
          continue;
        }
        candidateIds = [reqRev.id];
      } else {
        const latestCand = view.revisions.filter(r => r.state === 'candidate').at(-1) ?? null;
        candidateIds = [latestCand?.id, view.accepted].filter((id, i, arr) => id && arr.indexOf(id) === i);
      }
      if (!candidateIds.length) {
        lastDiag = { reason: 'no_revision', message: '当前分镜还没有保存任何版本' };
        continue;
      }
      for (const sourceId of candidateIds) {
        const decoded = decode('storyboard', project.read(sourceId).bytes);
        const shots = decoded.value?.shots;
        if (!Array.isArray(shots) || !shots.length) {
          lastDiag = { reason: 'missing_shot', message: '当前分镜版本中没有镜头' };
          continue;
        }
        let changed = false;
        const fixedSeqs = [];
        const nextShots = shots.map((shot, i) => {
          const sSeq = Number(shot?.seq ?? i + 1);
          if (targetSeq != null && sSeq !== targetSeq) return shot;
          const synced = syncShotPromptTags(project, shot, portraitAssets);
          if (synced !== shot) { changed = true; fixedSeqs.push(sSeq); }
          return synced;
        });
        if (!changed) {
          lastDiag = diagnoseNoChange(shots);
          continue;
        }
        const nextValue = { ...decoded.value, shots: nextShots };
        const bytes = Buffer.from(JSON.stringify(nextValue, null, 2) + '\n', 'utf8');
        const row = project.submit(target, bytes, sourceId, { actor, kind: 'sync-image-tags' });
        let approved = false;
        if (approve && sourceId === view.accepted) {
          project.approve(row.id, actor, { expectTarget: target, expectBase: sourceId });
          approved = true;
        } else {
          const auto = autoApprove(project, row.id, { kind: 'host', actor });
          approved = Boolean(auto?.approved);
        }
        setDiag('updated', null, { revisionId: row.id });
        updated.push({ episode: ep, revisionId: row.id, seqs: fixedSeqs, autoApproved: approved });
        break;
      }
    }
    if (!updated.length && details && !details.reason) {
      const d = lastDiag ?? { reason: 'no_revision', message: '当前分镜没有可自动补齐图号的提交稿' };
      setDiag(d.reason, d.message);
    }
    return updated;
  }

  // Shot-level edits build a new storyboard candidate from the given base (default: the accepted version).
  function editStoryboard(input, caller, change) {
    const project = handle(input.projectId);
    const episode = Number(input.episode);
    need(Number.isSafeInteger(episode) && episode >= 1, 'episode 须为正整数');
    const target = contentTarget('storyboard', episode);
    const view = project.view(target);
    const baseId = input.expectedBase ?? view.accepted;
    if (baseId == null) throw new ProjectError('NOT_FOUND', '这一集还没有分镜，请先用 save_storyboard 提交整集分镜');
    const base = project.read(baseId);
    if (base.target !== target) throw new ProjectError('CONFLICT', '基准版本不属于这一集的分镜', { current: view.accepted, expectedBase: baseId });
    const value = JSON.parse(text(base.bytes));
    const shots = change(structuredClone(value.shots ?? []));
    return submitContent({ projectId: input.projectId, kind: 'storyboard', episode, value: { ...value, shots },
      expectedBase: baseId, operationId: input.operationId }, caller);
  }
  const findShot = (shots, seq) => {
    const i = shots.findIndex(s => s.seq === Number(seq));
    if (i < 0) throw new ProjectError('NOT_FOUND', `第 ${seq} 镜不存在`);
    return i;
  };
  const renumber = shots => shots.map((s, i) => ({ ...s, seq: i + 1 }));
  const known = new Set(Object.keys(SHOT_FIELDS));
  const cleanPatch = patch => {
    need(patch && typeof patch === 'object' && !Array.isArray(patch), 'patch 须为对象');
    const bad = Object.keys(patch).filter(k => !known.has(k));
    need(!bad.length, '未知的镜头字段：' + bad.join('、'), { allowed: [...known] });
    return patch;
  };

  const applyStoryboardPatches = (shots, patches) => {
    need(Array.isArray(patches) && patches.length > 0, 'patches 须为非空数组');
    const seen = new Set();
    for (const item of patches) {
      need(item && typeof item === 'object' && !Array.isArray(item), '每项 patch 须为对象');
      const seq = Number(item.seq);
      need(Number.isSafeInteger(seq) && seq >= 1, '每项 patch 须指定正整数 seq');
      need(!seen.has(seq), `patches 中重复包含第 ${seq} 镜`);
      seen.add(seq);
      const rawPatch = item.patch && typeof item.patch === 'object' && !Array.isArray(item.patch)
        ? item.patch
        : Object.fromEntries(Object.entries(item).filter(([k]) => k !== 'seq'));
      const i = findShot(shots, seq);
      shots[i] = { ...shots[i], ...cleanPatch(rawPatch) };
    }
    return shots;
  };

  const applyAssetPatches = (list, patches) => {
    need(Array.isArray(patches) && patches.length > 0, 'patches 须为非空数组');
    const parts = ['appearance', 'costume', 'personality', 'voice', 'catchphrase'];
    for (const item of patches) {
      need(item && typeof item === 'object' && !Array.isArray(item), '每项 asset patch 须为对象');
      if (item.asset && typeof item.asset === 'object') {
        const idx = list.findIndex(a => a.name === item.asset.name);
        if (idx >= 0) {
          need(item.upsert === true, '设定库已有同名条目：' + item.asset.name);
          list[idx] = { ...list[idx], ...item.asset };
        } else {
          list.push(item.asset);
        }
        continue;
      }
      const i = list.findIndex(a => a.name === item.name);
      if (i < 0) throw new ProjectError('NOT_FOUND', '设定库里没有：' + item.name);
      need(item.patch && typeof item.patch === 'object' && !Array.isArray(item.patch), 'patch 须为对象');
      list[i] = { ...list[i], ...item.patch };
      if (list[i].type === 'character' && list[i].appearance && !('description' in item.patch) && parts.some(k => k in item.patch)) {
        list[i].description = characterDescription(list[i]);
      }
    }
    return list;
  };

  const applyTextReplacements = (sourceText, replacements) => {
    need(typeof sourceText === 'string', '缺少可替换的基准文本');
    need(Array.isArray(replacements) && replacements.length > 0, 'replacements 须为非空数组');
    let out = sourceText;
    for (const item of replacements) {
      need(item && typeof item === 'object', '每项替换须为对象');
      const { oldText, newText, replaceAll } = item;
      need(typeof oldText === 'string' && oldText.length > 0, 'oldText 须为非空字符串');
      need(typeof newText === 'string', 'newText 须为字符串');
      const first = out.indexOf(oldText);
      if (first < 0) throw new ProjectError('CONFLICT', '基准文本中未找到要替换的片段：' + oldText.slice(0, 40));
      if (!replaceAll && out.indexOf(oldText, first + oldText.length) >= 0) {
        throw new ProjectError('CONFLICT', '要替换的片段出现多处，请扩大上下文或传 replaceAll=true：' + oldText.slice(0, 40));
      }
      out = replaceAll ? out.split(oldText).join(newText) : out.slice(0, first) + newText + out.slice(first + oldText.length);
    }
    return out;
  };

  function applyTaskPatchOps(kind, baseBytes, patchOps) {
    need(patchOps && typeof patchOps === 'object' && !Array.isArray(patchOps), 'patchOps 须为对象');
    if (!baseBytes) throw new ProjectError('CONFLICT', 'patchOps 需要基于已有的基准版本（inputBase），首次写稿请传完整 content');
    if (kind === 'episode') {
      const updated = applyTextReplacements(text(baseBytes), patchOps.replacements);
      return { text: updated };
    }
    const base = JSON.parse(text(baseBytes));
    if (kind === 'storyboard') {
      let shots = structuredClone(base.shots ?? []);
      let touched = false;
      if (Array.isArray(patchOps.patches) && patchOps.patches.length) {
        shots = applyStoryboardPatches(shots, patchOps.patches);
        touched = true;
      }
      if (Array.isArray(patchOps.delete) && patchOps.delete.length) {
        const delSet = new Set(patchOps.delete.map(Number));
        for (const seq of delSet) findShot(shots, seq);
        shots = renumber(shots.filter(s => !delSet.has(s.seq)));
        touched = true;
      }
      if (Array.isArray(patchOps.create) && patchOps.create.length) {
        for (const c of patchOps.create) {
          const shotObj = c?.shot && typeof c.shot === 'object' ? c.shot : c;
          const after = c?.after == null ? shots.length : findShot(shots, c.after) + 1;
          const added = cleanPatch(Object.fromEntries(Object.entries(shotObj).filter(([k]) => k !== 'seq')));
          shots = renumber([...shots.slice(0, after), added, ...shots.slice(after)]);
        }
        touched = true;
      }
      if (Array.isArray(patchOps.reorder) && patchOps.reorder.length) {
        need(patchOps.reorder.length === shots.length && new Set(patchOps.reorder).size === shots.length, 'reorder 须列出全部镜号且不重复');
        shots = renumber(patchOps.reorder.map(seq => shots[findShot(shots, seq)]));
        touched = true;
      }
      need(touched, '分镜 patchOps 须至少包含 patches / delete / create / reorder 之一');
      return { value: { ...base, shots } };
    }
    if (kind === 'assets') {
      const list = applyAssetPatches(structuredClone(Array.isArray(base) ? base : []), patchOps.patches);
      return { value: list };
    }
    const merge = patchOps.merge ?? patchOps.patch;
    need(merge && typeof merge === 'object' && !Array.isArray(merge), `${KIND_LABEL[kind] ?? kind} 的 patchOps 须提供 merge 或 patch 对象`);
    return { value: { ...base, ...merge } };
  }

  const shotOps = {
    updateShot: (input, caller) => editStoryboard(input, caller, shots => {
      const i = findShot(shots, input.seq);
      const cleaned = cleanPatch(input.patch);
      const next = { ...shots[i], ...cleaned };
      if (caller?.kind === 'user' && input.autoLock === true && !('locked_fields' in cleaned)) {
        const prevLocks = Array.isArray(shots[i].locked_fields) ? shots[i].locked_fields : [];
        const editedKeys = Object.keys(cleaned).filter(k => k !== 'locked_fields' && k !== 'lineage_shot_ids' && JSON.stringify(shots[i][k] ?? '') !== JSON.stringify(cleaned[k] ?? ''));
        if (editedKeys.length) next.locked_fields = [...new Set([...prevLocks, ...editedKeys])];
      }
      shots[i] = next;
      return shots;
    }),
    batchPatchShots: (input, caller) => editStoryboard(input, caller, shots => applyStoryboardPatches(shots, input.patches)),
    batchStoryboardOps: (input, caller) => editStoryboard(input, caller, shots => {
      const ops = Array.isArray(input.patches) && input.patches.length ? input.patches : null;
      need(ops, 'batch 操作须通过 patches 传入非空操作数组');
      let next = shots;
      for (const item of ops) {
        need(item && typeof item === 'object' && !Array.isArray(item), '每项批量操作须为对象');
        const op = item.op ?? (item.order ? 'reorder' : (item.shots || item.shot ? 'create' : 'patch'));
        if (op === 'patch') {
          const seq = Number(item.seq);
          need(Number.isSafeInteger(seq) && seq >= 1, 'patch 须指定正整数 seq');
          const rawPatch = item.patch && typeof item.patch === 'object' && !Array.isArray(item.patch)
            ? item.patch
            : Object.fromEntries(Object.entries(item).filter(([k]) => k !== 'op' && k !== 'seq'));
          const i = findShot(next, seq);
          next[i] = { ...next[i], ...cleanPatch(rawPatch) };
        } else if (op === 'create') {
          const list = Array.isArray(item.shots) ? item.shots : (item.shot ? [item.shot] : null);
          need(Array.isArray(list) && list.length, 'create 须提供 shot 或 shots');
          const after = item.after == null ? next.length : findShot(next, item.after) + 1;
          const added = list.map(s => cleanPatch(Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'seq'))));
          next = renumber([...next.slice(0, after), ...added, ...next.slice(after)]);
        } else if (op === 'delete') {
          const seqs = Array.isArray(item.seqs) ? item.seqs : [item.seq];
          need(seqs.length > 0, 'delete 须提供 seq 或 seqs');
          const remove = new Set(seqs.map(s => Number(s)));
          for (const s of remove) findShot(next, s);
          next = renumber(next.filter(s => !remove.has(s.seq)));
        } else if (op === 'reorder') {
          need(Array.isArray(item.order) && item.order.length === next.length && new Set(item.order).size === next.length, 'reorder 须列出全部镜号且不重复');
          next = renumber(item.order.map(seq => next[findShot(next, seq)]));
        } else if (op === 'prompt') {
          const prompts = Array.isArray(item.prompts) ? item.prompts : [Object.fromEntries(Object.entries(item).filter(([k]) => k !== 'op'))];
          const v = validate('shot_prompt', { prompts });
          if (!v.ok) throw new ProjectError('INVALID', '提示词结构不符', { errors: v.errors });
          for (const p of v.value.prompts) {
            const i = findShot(next, p.seq);
            const { seq, ...fields } = p;
            next[i] = { ...next[i], ...fields };
          }
        } else if (op === 'expression') {
          const exprs = Array.isArray(item.shots) ? item.shots : [Object.fromEntries(Object.entries(item).filter(([k]) => k !== 'op'))];
          const v = validate('shot_expression', { shots: exprs });
          if (!v.ok) throw new ProjectError('INVALID', '表现力四栏结构不符', { errors: v.errors });
          for (const e of v.value.shots) {
            const i = findShot(next, e.seq);
            const { seq, shotId, ...fields } = e;
            next[i] = { ...next[i], ...fields };
          }
        } else {
          throw new ProjectError('INVALID', '不支持的批量分镜操作：' + op);
        }
      }
      return next;
    }),
    createShots: (input, caller) => editStoryboard(input, caller, shots => {
      need(Array.isArray(input.shots) && input.shots.length, 'shots 须为非空数组');
      const after = input.after == null ? shots.length : findShot(shots, input.after) + 1;
      const added = input.shots.map(s => cleanPatch(Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'seq'))));
      return renumber([...shots.slice(0, after), ...added, ...shots.slice(after)]);
    }),
    deleteShot: (input, caller) => editStoryboard(input, caller, shots => {
      const i = findShot(shots, input.seq); shots.splice(i, 1); return renumber(shots);
    }),
    reorderShots: (input, caller) => editStoryboard(input, caller, shots => {
      need(Array.isArray(input.order) && input.order.length === shots.length && new Set(input.order).size === shots.length, 'order 须列出全部镜号且不重复');
      return renumber(input.order.map(seq => shots[findShot(shots, seq)]));
    }),
    // Prompts and expression fields are part of the shot; the Agent writes them, rules check them.
    setShotPrompts: (input, caller) => {
      const v = validate('shot_prompt', { prompts: input.prompts });
      if (!v.ok) throw new ProjectError('INVALID', '提示词结构不符', { errors: v.errors });
      return editStoryboard(input, caller, shots => {
        for (const p of v.value.prompts) { const i = findShot(shots, p.seq); const { seq, ...fields } = p; shots[i] = { ...shots[i], ...fields }; }
        return shots;
      });
    },
    setShotExpression: (input, caller) => {
      const v = validate('shot_expression', { shots: input.shots });
      if (!v.ok) throw new ProjectError('INVALID', '表现力四栏结构不符', { errors: v.errors });
      return editStoryboard(input, caller, shots => {
        for (const e of v.value.shots) { const i = findShot(shots, e.seq); const { seq, shotId, ...fields } = e; shots[i] = { ...shots[i], ...fields }; }
        return shots;
      });
    }
  };

  // Asset-level edits produce a new candidate of the whole library (default base: the accepted version).
  function editAssets(input, caller, change) {
    const project = handle(input.projectId);
    const target = contentTarget('assets');
    const view = project.view(target);
    const baseId = input.expectedBase ?? view.accepted;
    const list = baseId ? JSON.parse(text(project.read(baseId).bytes)) : [];
    return submitContent({ projectId: input.projectId, kind: 'assets', value: change(structuredClone(list)),
      expectedBase: baseId ?? null, operationId: input.operationId }, caller);
  }
  const assetOps = {
    // 顶层对象字段增量更新（大纲/导演/调度/剧情状态）：其余字段沿用基准版，不必重交全文。
    patchObjectContent: (input, caller) => {
      need(input.patch && typeof input.patch === 'object' && !Array.isArray(input.patch), 'patch 须为对象');
      const { kind, episode } = kindOf(input);
      const project = handle(input.projectId);
      const target = contentTarget(kind, episode);
      const baseId = input.expectedBase ?? project.view(target).accepted;
      if (!baseId) throw new ProjectError('NOT_FOUND', `还没有已采纳的${KIND_LABEL[kind] ?? kind}，请提交整份内容`);
      const base = JSON.parse(text(project.read(baseId).bytes));
      return submitContent({ projectId: input.projectId, kind, episode, value: { ...base, ...input.patch },
        expectedBase: baseId, operationId: input.operationId }, caller);
    },
    patchOutline: (input, caller) => assetOps.patchObjectContent({ ...input, kind: 'outline' }, caller),
    patchEpisode: (input, caller) => {
      const { episode } = kindOf({ ...input, kind: 'episode' });
      const project = handle(input.projectId);
      const target = contentTarget('episode', episode);
      const baseId = input.expectedBase ?? project.view(target).accepted;
      if (!baseId) throw new ProjectError('NOT_FOUND', `第 ${episode} 集还没有已采纳的剧本，请提交完整剧本`);
      const updated = applyTextReplacements(text(project.read(baseId).bytes), input.replacements);
      return submitContent({ projectId: input.projectId, kind: 'episode', episode, text: updated,
        expectedBase: baseId, operationId: input.operationId }, caller);
    },
    patchAssets: (input, caller) => editAssets(input, caller, list => applyAssetPatches(list, input.patches)),
    createAsset: (input, caller) => editAssets(input, caller, list => {
      need(input.asset && typeof input.asset === 'object', 'asset 须为对象');
      need(!list.some(a => a.name === input.asset.name), '设定库已有同名条目：' + input.asset.name);
      return [...list, input.asset];
    }),
    updateAsset: (input, caller) => editAssets(input, caller, list => {
      const i = list.findIndex(a => a.name === input.name);
      if (i < 0) throw new ProjectError('NOT_FOUND', '设定库里没有：' + input.name);
      need(input.patch && typeof input.patch === 'object', 'patch 须为对象');
      list[i] = { ...list[i], ...input.patch };
      // 分项改了而正文没给：正文跟着分项重拼，否则出图出片读到的还是旧外貌。
      const parts = ['appearance', 'costume', 'personality', 'voice', 'catchphrase'];
      if (list[i].type === 'character' && list[i].appearance && !('description' in input.patch) && parts.some(k => k in input.patch))
        list[i].description = characterDescription(list[i]);
      return list;
    })
  };

  // Readable copy of an accepted storyboard, regenerated after each adoption.
  function storyboardMarkdown(title, value) {
    const lines = [`# ${title}`, ''];
    for (const s of value.shots ?? []) {
      lines.push(`## #${s.seq}　${s.framing ?? ''}　${s.duration ?? ''}秒`.trimEnd(), '');
      if (s.scene) lines.push(`- 场景：${s.scene}`);
      if (s.characters?.length) lines.push(`- 人物：${s.characters.join('、')}`);
      if (s.camera) lines.push(`- 运镜：${s.camera}`);
      if (s.action) lines.push(`- 动作：${s.action}`);
      if (s.line) lines.push(`- 台词：${s.speaker ? s.speaker + '：' : ''}${s.line}`);
      if (s.source_excerpt) lines.push(`- 剧本原句：${s.source_excerpt}`);
      lines.push('');
    }
    return lines.join('\n');
  }

  function approveRevision(input, caller, waiver = null) {
    if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', '只有作品的用户可以在工作台采纳');
    const project = handle(input.projectId);
    need(typeof input.revisionId === 'string' && input.revisionId, '缺少 revisionId');
    const options = { operationId: input.operationId ?? undefined, actor: caller.actor, note: input.note ?? null };
    if (input.expectedCurrent !== undefined) options.expectedCurrent = input.expectedCurrent ?? null;
    const row = project.approve(input.revisionId, { ...options, waiver });
    const info = targetInfo(row.target);
    if (info.kind === 'director') syncDirectorPolicies(project, row.id, caller.actor);
    if (info.kind === 'storyboard') {
      try {
        const value = JSON.parse(text(project.read(row.id).bytes));
        const legacy = project.view(contentTarget('board', info.episode)).accepted;
        if (!legacy) project.writeDerived(contentTarget('board', info.episode), Buffer.from(storyboardMarkdown(`${project.manifest.title} · 第 ${info.episode} 集分镜`, value)));
      } catch {}
    }
    return getRevisionContent(project, row.id);
  }

  function rejectRevision(input, caller) {
    if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', '只有作品的用户可以退回');
    const project = handle(input.projectId);
    need(typeof input.note === 'string' && input.note.trim() && input.note.length <= 2000, '请写明退回意见（1–2000 字）');
    project.reject(input.revisionId, { note: input.note.trim(), actor: caller.actor, operationId: input.operationId ?? undefined });
    return getRevisionContent(project, input.revisionId);
  }

  // ── 原稿 ──
  function listOriginals(input = {}) {
    const project = handle(input.projectId);
    const outline = outlineOf(project);
    const mode = input.mode ?? null;
    if (mode != null) need(['list', 'episode', 'full'].includes(mode), 'mode 须为 list / episode / full');
    let rows = project.originals();
    if (input.revisionId) {
      rows = rows.filter(o => o.id === input.revisionId);
      if (!rows.length) throw new ProjectError('NOT_FOUND', '找不到原稿版本：' + input.revisionId);
    }
    const epNo = input.episode != null ? Number(input.episode) : null;
    if (mode === 'episode') need(Number.isSafeInteger(epNo) && epNo >= 1, 'mode=episode 须传正整数 episode');
    return { projectId: project.manifest.projectId, ...(mode ? { mode } : {}), originals: rows.map(o => {
      const t = text(o.bytes);
      let episodeBodies = [];
      let episodes = [];
      if (t != null) {
        const count = outline?.episodes?.length ?? (t.match(/^[ \t]*(?:#{1,6}[ \t]+)?[【\[]?第[ \t]*[\d一二三四五六七八九十百零两]+[ \t]*集/gm)?.length || 1);
        try {
          episodeBodies = originalEpisodes(t, count);
          episodes = episodeBodies.map((body, i) => ({ no: i + 1, title: (body.match(/^[^\n]*第[^\n]*集[^\n]*/m)?.[0] ?? '').trim().slice(0, 40), chars: body.length }));
        } catch { episodeBodies = []; episodes = []; }
      }
      const base = {
        name: o.target.slice('01-原稿/'.length),
        revisionId: o.id,
        digest: o.digest,
        bytes: o.bytes.length,
        screenplay: t != null && looksLikeScreenplay(t),
        episodes
      };
      if (mode === 'list') return base;
      if (mode === 'episode') return { ...base, episode: epNo, episodeExcerpt: episodeBodies[epNo - 1] ?? null };
      return { ...base, text: t };
    }) };
  }
  function importOriginal(input, caller) {
    const project = handle(input.projectId);
    need(typeof input.name === 'string' && input.name.length <= 200, 'name 须为原稿文件名');
    let bytes;
    if (typeof input.base64 === 'string') bytes = Buffer.from(input.base64, 'base64');
    else { need(typeof input.text === 'string', '须提供 text 或 base64'); bytes = Buffer.from(input.text, 'utf8'); }
    need(bytes.length > 0 && bytes.length <= 20 * 1024 * 1024, '原稿须为 1 字节–20 MB');
    let row;
    try { row = project.importOriginal(input.name, bytes); }
    catch (error) { throw new ProjectError(/锁定|已存在/.test(error.message) ? 'CONFLICT' : 'INVALID', error.message); }
    return { projectId: project.manifest.projectId, name: input.name, revisionId: row.id, digest: row.digest, locked: true };
  }

  // ── 项目主管：概况与计划 ──
  const stateOfTarget = (project, target) => {
    const v = project.view(target);
    if (v.accepted) return v.revisions.some(r => r.state === 'candidate') ? 'review' : 'done';
    if (v.revisions.some(r => r.state === 'candidate')) return 'review';
    if (v.revisions.some(r => r.state === 'rejected')) return 'rejected';
    return 'todo';
  };
  function episodeNumbers(project) {
    const outline = outlineOf(project);
    const nums = new Set(project.contentEpisodes());
    for (const e of outline?.episodes ?? []) if (Number.isSafeInteger(e.no)) nums.add(e.no);
    return [...nums].sort((a, b) => a - b);
  }
  function getOverview(project) {
    const outline = outlineOf(project);
    return {
      originals: project.originals().length,
      director: stateOfTarget(project, contentTarget('director')),
      outline: stateOfTarget(project, contentTarget('outline')),
      assets: stateOfTarget(project, contentTarget('assets')),
      episodes: episodeNumbers(project).map(no => ({ no, title: outline?.episodes?.find(e => e.no === no)?.title ?? '',
        script: stateOfTarget(project, contentTarget('episode', no)), storyboard: stateOfTarget(project, contentTarget('storyboard', no)) }))
    };
  }
  function reviewGuidance(project, step, version, impact) {
    const current = accepted(project, step.kind, step.episode);
    const title = '《' + project.manifest.title + '》' + step.label;
    const facts = [];
    if (step.kind === 'storyboard') {
      const before = current?.value?.shots;
      const after = version.value?.shots;
      if (Array.isArray(after)) {
        facts.push(before ? `已采纳版 ${before.length} 镜，修订版 ${after.length} 镜。` : `候选分镜共 ${after.length} 镜。`);
        if (before) {
          const dialogue = shots => shots.map(s => s.line || '').join('').replace(/\s+/g, '');
          facts.push(dialogue(before) === dialogue(after) ? '对白文字及顺序一致。' : '对白文字或顺序有改动。');
          const timing = new Map(before.map(s => [s.id, s.duration]));
          const change = after.find(s => s.id && timing.has(s.id) && s.duration !== timing.get(s.id));
          if (change) facts.push(`新版第 ${change.seq} 镜从 ${timing.get(change.id)} 秒调整到 ${change.duration} 秒。`);
        }
      }
      const errors = version.checks.errors.length;
      facts.push(`分镜复检有 ${errors} 个错误。`);
      if (impact?.changed?.length) facts.push(`采纳此版${impact.summary}。`);
      if (errors) return { owner: 'agent', facts, ...(impact?.changed?.length ? { impact } : {}), message: `${title}有 ${errors} 个错误，下一步由 Agent 返修并复检。`, agentInstruction: STORYBOARD_REPAIR };
      const pending = pendingWarnings(version.checks);
      if (pending.length) return { ...warningGuidance(project.manifest.projectId, step.episode, version.id, pending), facts };
      const follow = '再检查本集第一段试拍所需的素材和模型配置';
      return { owner: 'user', facts, ...(impact?.changed?.length ? { impact } : {}), message: `下一步请确认是否采纳${title}这一版。`,
        button: { label: '采纳' + step.label, send: `请采纳${title}（版本 ${version.id}），${follow}。` },
        agentInstruction: '查进度或对比版本时，用 facts 直接说明关键差异，再展示此确认按钮。用户点击发送后才办理采纳。' };
    }
    if (impact?.changed?.length) facts.push(`采纳此版${impact.summary}。`);
    const follow = '再检查下一道制作工序的准备情况';
    return { owner: 'user', facts, ...(impact?.changed?.length ? { impact } : {}), message: `下一步请确认是否采纳${title}这一版。`,
      button: { label: '采纳' + step.label, send: `请采纳${title}（版本 ${version.id}），${follow}。` },
      agentInstruction: '查进度或对比版本时，用 facts 直接说明关键差异，再展示此确认按钮。用户点击发送后才办理采纳。' };
  }

  function getPlan(input) {
    const project = handle(input.projectId);
    const pid = project.manifest.projectId;
    const open = project.tasks({ open: true });
    const waiting = (kind, episode) => open.some(t => t.kind === kind && (episode == null || targetInfo(t.target).episode === episode));
    const steps = [];
    const step = (key, label, kind, episode, deps, href) => {
      const target = kind === 'original' ? null : contentTarget(kind, episode);
      const versions = target && project.view(target).revisions.filter(r => r.state === 'candidate');
      const review = versions?.length ? project.reviewCandidate(target, versions) : null;
      let status = kind === 'original' ? (project.originals().length ? 'done' : 'todo') : stateOfTarget(project, target);
      if (status === 'review' && !review) status = 'draft';
      if (status === 'rejected') status = 'todo';
      const depsDone = deps.every(d => steps.find(s => s.key === d)?.status === 'done' || steps.find(s => s.key === d)?.optional);
      if (status === 'todo' && kind !== 'original' && waiting(kind, episode)) status = 'waiting';
      if (status === 'todo' && !depsDone) status = 'blocked';
      const s = { key, label, kind, episode, status, review, dependsOn: deps.map(d => steps.find(x => x.key === d)?.label ?? d), href,
        detail: { done: '已采纳', review: '待你审核', draft: 'Agent 已保存中间稿', waiting: 'Agent 正在处理或等待领取', blocked: '前置步骤未完成', todo: '可以开始' }[status] };
      steps.push(s);
      return s;
    };
    step('original', '导入原稿', 'original', null, [], `#/p/${pid}/originals`);
    step('outline', '分集大纲', 'outline', null, [], `#/p/${pid}/outline`);
    step('assets', '设定库', 'assets', null, ['outline'], `#/p/${pid}/assets`);
    for (const no of episodeNumbers(project).length ? episodeNumbers(project) : [1]) {
      step(`episode-${no}`, `第 ${no} 集剧本`, 'episode', no, ['outline'], `#/p/${pid}/script/${no}`);
      step(`storyboard-${no}`, `第 ${no} 集分镜`, 'storyboard', no, [`episode-${no}`, 'assets'], `#/p/${pid}/board/${no}`);
    }
    steps.find(s => s.key === 'original').optional = true;
    const pending = steps.filter(s => s.status === 'review');
    const nextStep = pending[0] ?? steps.find(s => s.status === 'draft' || s.status === 'waiting') ?? steps.find(s => s.status === 'todo' && s.kind !== 'original') ?? null;
    const next = nextStep ? {
      kind: nextStep.kind, episode: nextStep.episode, key: nextStep.key,
      action: nextStep.status === 'review' ? 'review' : nextStep.status,
      versionId: nextStep.review?.id ?? null,
      href: nextStep.review ? `#/p/${pid}/result/content/${nextStep.review.id}` : nextStep.href,
      label: nextStep.review ? '查看' + nextStep.label : nextStep.status === 'todo' ? '交给 Agent' : '查看' + nextStep.label,
      message: nextStep.review ? `${nextStep.label}待你审核。打开这一版，满意就采纳，需要调整就退回并写下意见。`
        : nextStep.status === 'draft' ? `${nextStep.label}已保存中间稿，下一步由 Agent 复检并送审。`
        : nextStep.status === 'waiting' ? `${nextStep.label}已派给 Agent，可在任务列表查看领取和交稿进度。`
        : `请交给 Agent 编写${nextStep.label}。`
    } : null;
    if (nextStep?.kind === 'storyboard' && nextStep.status === 'draft') {
      const draft = project.view(contentTarget('storyboard', nextStep.episode)).revisions.filter(r => r.state === 'candidate').at(-1);
      if (draft) {
        const pending = pendingWarnings(getRevisionContent(project, draft.id).checks);
        if (pending.length) {
          next.versionId = draft.id;
          next.guidance = warningGuidance(pid, nextStep.episode, draft.id, pending);
          next.message = next.guidance.message;
        }
      }
    }
    for (const item of pending) {
      if (item !== nextStep && item.kind !== 'storyboard') continue;
      const version = getRevisionContent(project,item.review.id);
      if (item.kind === 'storyboard') {
        const errors = version.checks.errors.length, unresolved = pendingWarnings(version.checks).length;
        if (errors || unresolved) item.repair = {errors,unresolved};
      }
      if (item !== nextStep) continue;
      const impact = ['storyboard','assets'].includes(nextStep.kind)
        ? analyzeContentImpact(project,nextStep.kind,nextStep.episode,version.value) : null;
      if (impact?.changed?.length) nextStep.impactSummary = impact.summary;
      next.guidance = reviewGuidance(project, nextStep, version, impact);
      next.message = next.guidance.message;
    }
    return { projectId: pid, steps, pending: pending.map(s => s.key), next, missing: [] };
  }

  // 专业创作建议的输入：作者原话锚点是明确要求，已采纳分镜用来指出具体镜头。开关和暂停名单在作品策略里。
  function gateContext(project) {
    const pd = project.policy?.('planDefaults') ?? {};
    const instructions = [...(pd.redlines ?? []), ...(project.lineage?.listPromptAnchors?.() ?? []).map(a => a.promptQuote)];
    return {
      aspectRatio: pd.aspectRatio ?? aspectRatioFromString(directorOf(project)?.format?.aspect_ratio) ?? 'portrait',
      dialogueLocks: instructions.filter(t => typeof t === 'string' && /锁定台词|锁定对白|原话不改|逐字保留|台词不得改|对白不得改/u.test(t))
    };
  }

  function craftContext(project, episode, kind) {
    const pd = project.policy?.('planDefaults') ?? {};
    const anchors = project.lineage?.listPromptAnchors ? project.lineage.listPromptAnchors() : [];
    const director = accepted(project, 'director')?.value ?? null;
    const previousEpisodes = [];
    if (kind === 'episode' && pd.craftAdvice !== false && Number.isInteger(episode)) {
      for (let n = episode - 1; n >= Math.max(1, episode - 2); n--) {
        const prior = accepted(project, 'episode', n);
        if (!prior?.text) break;
        previousEpisodes.unshift({ episode: n, revision: prior.id, text: prior.text.slice(-1600) });
      }
    }
    return {
      previousEpisodes,
      aspectRatio: pd.aspectRatio ?? aspectRatioFromString(director?.format?.aspect_ratio) ?? 'portrait',
      enabled: pd.craftAdvice !== false,
      paused: Array.isArray(pd.craftPaused) ? pd.craftPaused : [],
      intentTexts: [...anchors.map(a => a.promptQuote), ...(pd.redlines ?? [])].filter(Boolean),
      shots: episode && kind !== 'episode' ? accepted(project, 'storyboard', episode)?.value?.shots ?? [] : [],
      hasMusic: /配乐|音乐/u.test(JSON.stringify(director?.sound ?? director?.audio ?? '')) && !/无配乐|不用配乐/u.test(JSON.stringify(director ?? ''))
    };
  }

  function guide(input) {
    const kind = input.kind;
    need(['director', 'outline', 'assets', 'episode', 'story_state', 'blocking', 'storyboard', 'shot_prompt', 'shot_expression'].includes(kind), '未知的写作环节：' + kind);
    let ctx = {};
    let productionPolicies = null;
    if (input.projectId) {
      const project = handle(input.projectId);
      const director = kind === 'director' ? null : activeDirector(project);
      let storyContext = null;
      if (kind === 'director') {
        const latestContent = (k, ep = null) => {
          const acc = accepted(project, k, ep);
          if (acc) return acc;
          const revs = project.view(contentTarget(k, ep)).revisions?.filter(r => r.state !== 'rejected') ?? [];
          const last = revs.at(-1);
          return last ? decode(k, project.read(last.id).bytes) : null;
        };
        const outVal = latestContent('outline')?.value ?? null;
        const epNos = project.contentEpisodes?.() ?? [];
        const episodes = epNos.slice(0, 3).map(no => {
          const epDoc = latestContent('episode', no);
          return epDoc?.text ? { episode: no, script: String(epDoc.text).slice(0, 3500) } : null;
        }).filter(Boolean);
        const charAssets = (latestContent('assets')?.value ?? []).filter(a => a.type === 'character').map(a => ({ name: a.name, description: a.description }));
        if (outVal || episodes.length || charAssets.length) {
          storyContext = {
            ...(outVal ? { outline: { logline: outVal.logline, characters: outVal.characters ?? [], episodes: outVal.episodes ?? [] } } : {}),
            ...(charAssets.length ? { characters: charAssets } : {}),
            ...(episodes.length ? { scripts: episodes } : {})
          };
        }
      }
      // 分镜和提示词规范按本集剧本的内容决定带哪几节（接触与悬挂、打斗等）；设定库参考当前媒介判断写实/动画规则。
      const pd = project.policy?.('planDefaults') ?? {};
      const episodeText = input.episode && ['episode', 'storyboard', 'shot_prompt', 'blocking', 'shot_expression'].includes(kind) ? (accepted(project, 'episode', Number(input.episode))?.text ?? '') : '';
      const assetStyleText = kind === 'assets'
        ? [pd.mediaStylePreset?.medium, director?.format?.visual_style, accepted(project, 'assets')?.value?.find?.(a => a?.type === 'style')?.description].filter(Boolean).join('\n')
        : '';
      const guideText = episodeText || assetStyleText;
      ctx = {
        project: projectInfo(project),
        episodeNo: input.episode ? Number(input.episode) : undefined,
        ...(input.mode ? { mode: input.mode } : {}),
        knownDirectorKey: input.knownDirectorKey,
        ...(guideText ? { text: guideText } : {}),
        ...(['episode', 'storyboard', 'shot_prompt'].includes(kind) && { craft: {
          ...craftContext(project, input.episode ? Number(input.episode) : null, kind),
          revision: input.episode ? project.view(contentTarget(kind === 'episode' ? 'episode' : 'storyboard', Number(input.episode))).accepted : null
        } }),
        ...(director ? { director } : {}),
        ...(storyContext ? { storyContext } : {})
      };
      const ap = project.policy?.('assetPrepPolicy') ?? {};
      const notes = [];
      const sp = pd.mediaStylePreset ?? {};
      if (sp.medium || sp.tone || sp.era || sp.pacingArchetype || sp.costumeLock) {
        notes.push({ key: 'mediaStylePreset', value: sp, instruction: '设定画风条目、角色服装与提示词须严格遵循本项目视觉媒介、色调与时代锁词。' });
      }
      if (pd.sceneViewTemplate && pd.sceneViewTemplate !== 'auto') {
        notes.push({ key: 'sceneViewTemplate', value: pd.sceneViewTemplate,
          instruction: { master_only: '每个场景只设 1 个主场景视图，不拆多机位', shot_reverse: '关键对话场景需在 views 中列出「正打」「反打」机位描述', full_coverage: '关键场景需在 views 中规划主母版、正打、反打与俯瞰平面布局机位' }[pd.sceneViewTemplate] });
      }
      if (ap.sheetMode && ap.sheetMode !== 'off') {
        notes.push({ key: 'sheetMode', value: ap.sheetMode, instruction: ap.sheetMode === 'all' ? '所有角色全景镜头前须备齐三视图' : '主角全景镜头前须备齐三视图' });
      }
      if (pd.batchPolicy && pd.batchPolicy !== 'auto') {
        notes.push({ key: 'batchPolicy', value: pd.batchPolicy,
          instruction: pd.batchPolicy === 'force_single' ? '保持逐镜独立短片（每镜 4–8 秒），不做长段连场合并' : '同场对白可分拍或合拍，合拍时核对单次生成时长上限' });
      }
      if (pd.dialoguePolicy && pd.dialoguePolicy !== 'auto') {
        notes.push({ key: 'dialoguePolicy', value: pd.dialoguePolicy,
          instruction: pd.dialoguePolicy === 'native_audio' ? '有台词镜头优先设为 speech_mode="onscreen" 由视频模型原生开口直出' : '优先出纯净画面并用外挂配音/TTS（支持 voiceCast 分角色音色）' });
      }
      const vm = videoModelFor ? videoModelFor(project) : '';
      const redlines = Array.isArray(pd.redlines) ? pd.redlines.filter(Boolean) : [];
      if (redlines.length) {
        notes.push({ key: 'redlines', value: redlines,
          instruction: '【项目红线（Supervisor 守护）】写稿、改稿与自查时须逐条遵守，严禁违背：' + redlines.join('；') });
      }
      if (['director', 'episode', 'storyboard', 'shot_prompt'].includes(kind)) {
        const aestheticBiases = ['director', 'storyboard', 'shot_prompt'].includes(kind) ? summarizeAestheticBiases(project) : [];
        if (aestheticBiases.length) {
          notes.push({
            key: 'aestheticBiases',
            value: aestheticBiases.map(b => b.key),
            instruction: '【历史美学审片演化纠偏】' + aestheticBiases.map(b => b.guidance).join('；')
          });
        }
        const implicitTastes = summarizeImplicitDirectorTastes(project);
        if (implicitTastes.length) {
          notes.push({
            key: 'implicitDirectorTastes',
            value: implicitTastes.map(t => t.key),
            instruction: '【隐式导演口味自动校准】' + implicitTastes.map(t => t.guidance).join('；')
          });
        }
      }
      if (notes.length || vm) {
        productionPolicies = {
          ...(sp.medium || sp.tone || sp.era || sp.pacingArchetype || sp.costumeLock ? { mediaStylePreset: sp } : {}),
          ...(pd.deliveryProfile ? { deliveryProfile: pd.deliveryProfile } : {}),
          ...(pd.sceneViewTemplate && pd.sceneViewTemplate !== 'auto' ? { sceneViewTemplate: pd.sceneViewTemplate } : {}),
          ...(ap.sheetMode && ap.sheetMode !== 'off' ? { sheetMode: ap.sheetMode } : {}),
          ...(pd.batchPolicy && pd.batchPolicy !== 'auto' ? { batchPolicy: pd.batchPolicy } : {}),
          ...(pd.dialoguePolicy && pd.dialoguePolicy !== 'auto' ? { dialoguePolicy: pd.dialoguePolicy } : {}),
          ...(redlines.length ? { redlines } : {}),
          ...(vm ? { videoModel: vm } : {}),
          rules: notes
        };
      }
    }
    const base = writingGuide(kind, ctx);
    let shotSlice = null;
    if (input.projectId && input.shot != null && input.episode != null && ['storyboard', 'shot_prompt', 'shot_expression'].includes(kind)) {
      try {
        const project = handle(input.projectId);
        const revId = input.revisionId ?? project.view(contentTarget('storyboard', Number(input.episode))).accepted;
        if (revId) {
          const rev = getRevisionContent(project, revId, null, { mode: 'slice', shot: input.shot, includeChecks: true });
          shotSlice = { revisionId: revId, shot: rev.value?.shots?.[0] ?? null, checks: rev.checks };
        }
      } catch {}
    }
    return {
      ...base,
      ...(productionPolicies ? { productionPolicies } : {}),
      ...(shotSlice ? { shotSlice } : {})
    };
  }

  // inspect_stage: rules over the accepted (or given) version, without writing anything (except gate submission).
  function inspect(input, caller = null, preShoot = null) {
    if (input.warningResolutions != null) {
      need(input.kind === 'storyboard' && input.revisionId && !input.gateChecks, '登记警告依据请指定分镜 revisionId。');
      if (caller?.kind !== 'host') throw new ProjectError('FORBIDDEN', '仅当前宿主 Agent 可登记分镜警告依据');
    }
    const project = handle(input.projectId);
    const pd = project.policy?.('planDefaults') ?? {};
    const redlines = Array.isArray(pd.redlines) ? pd.redlines.filter(Boolean) : [];
    if (input.kind === 'gate' || input.kind === 'prompt') {
      const episode = Number(input.episode ?? 1);
      need(Number.isSafeInteger(episode) && episode >= 1, 'episode 须为正整数');
      const sbView = project.view(contentTarget('storyboard', episode));
      const sbId = input.revisionId ?? sbView.accepted ?? sbView.revisions?.at(-1)?.id ?? null;
      if (!sbId) return { projectId: project.manifest.projectId, kind: input.kind, episode, revisionId: null, checks: null, message: '还没有分镜版本可检查' };
      need(sbView.revisions.some(r => r.id === sbId), '请使用本集的分镜版本做检查');
      const sbRev = preShoot?.board ?? JSON.parse(text(project.read(sbId).bytes) || '{}');
      const rawShots = Array.isArray(sbRev.shots) ? sbRev.shots : [];
      const shots = enrichGateShots(project, episode, rawShots, shotIdOf);
      const assetsRev = !preShoot && input.assetsRevisionId ? getRevisionContent(project, input.assetsRevisionId, null, { includeChecks: false }) : null;
      if (assetsRev) need(assetsRev.kind === 'assets', '检查需要设定库版本');
      const assets = withAcceptedPortraits(project, preShoot?.assets ?? assetsRev?.value ?? acceptedAssets(project));
      const script = accepted(project, 'episode', episode)?.text ?? '';
      const blocking = accepted(project, 'blocking', episode)?.value ?? null;
      const splitReport = report => {
        const errors = [], warnings = [];
        for (const f of report?.findings ?? []) {
          const item = { ...(input.kind === 'gate' && f.level === 'warn' && {advisoryOnly:true}), code: f.id, message: (f.title ? f.title + '：' : '') + (f.detail ?? ''), seq: f.seq ?? null, where: f.seq != null ? `#${f.seq}` : null, fix: f.fix ?? null };
          (f.level === 'block' ? errors : warnings).push(item);
        }
        return { ...report, errors, warnings };
      };
      if (input.kind === 'prompt') {
        const checks = splitReport(inspectStage('prompt', {
          project: project.manifest, episode: { no: episode, script }, shots, assets,
          videoModel: videoModelFor ? videoModelFor(project) : '',
          seq: input.seq != null ? Number(input.seq) : undefined,
          redlines,
          director: directorOf(project),
          firstFrameEnabled: Boolean(project.shotOptions?.().firstFrame)
        }));
        if (preShoot) {
          // Both checks see the same shot history, previous tails and asset library.
          const reviews = project.gateReviewsForEpisode(episode);
          const gate = splitReport(inspectStage('gate', { ...gateContext(project), episode: { no: episode, blocking }, shots, assets, blocking, reviews }));
          const assetReport = splitReport(inspectStage('assets', {assets, director:directorOf(project)}));
          return { promptReport: checks, gateReport: gate, assetReport, portraits: assets };
        }
        return { projectId: project.manifest.projectId, kind: 'prompt', episode, revisionId: sbId, checks };
      }
      const reviews = project.gateReviewsForEpisode(episode);
      const gateInput = { ...gateContext(project), episode: { no: episode, blocking }, shots, assets, blocking, reviews };
      if (input.seq != null) {
        const seq = Number(input.seq);
        need(Number.isSafeInteger(seq) && seq >= 1, 'seq 须为正整数');
        const existing = reviews[seq] ?? null;
        if (input.gateChecks != null) {
          const out = submitGate(gateInput, seq, {
            gate: 'text',
            fingerprint: input.fingerprint,
            checks: input.gateChecks,
            note: input.note,
            overrides: input.machineOverrides
          }, { record: existing, userId: caller?.actor ?? null });
          const scope = `E${String(episode).padStart(3, '0')}/${seq}`;
          project.saveGateReview(scope, out.record, caller?.actor ?? null);
          return { projectId: project.manifest.projectId, kind: 'gate', episode, revisionId: sbId, ...out.receipt };
        }
        return { projectId: project.manifest.projectId, kind: 'gate', episode, revisionId: sbId, ...previewGate(gateInput, seq, 'text', existing) };
      }
      const checks = splitReport(inspectStage('gate', gateInput));
      return { projectId: project.manifest.projectId, kind: 'gate', episode, revisionId: sbId, checks };
    }
    const { kind, episode } = kindOf(input);
    const id = input.revisionId ?? project.view(contentTarget(kind, episode)).accepted;
    if (!id) return { projectId: project.manifest.projectId, kind, episode, revisionId: null, checks: null, message: '还没有版本可检查' };
    const assets = input.assetsRevisionId && getRevisionContent(project, input.assetsRevisionId);
    if (assets) need(kind === 'storyboard' && assets.kind === 'assets' && ['candidate','accepted'].includes(assets.state), '请选择有效的设定库版本检查分镜');
    let rev = getRevisionContent(project, id, assets?.value);
    need(rev.kind === kind && rev.episode === episode, '版本与检查环节或集数不符');
    let autoApproved = false;
    if (input.warningResolutions != null) {
      const view = project.view(rev.target);
      const latest = view.revisions.filter(r => r.state === 'candidate').at(-1);
      if (rev.state === 'candidate' && latest?.id !== id) throw new ProjectError('CONFLICT', '已有新版分镜，请在最新候选核对警告。');
      recordWarningEvidence(project, rev, input.warningResolutions, caller);
      if (rev.state === 'candidate' && !assets && rev.base === view.accepted)
        autoApproved = Boolean(autoApprove(project, id, caller)?.approved);
      rev = getRevisionContent(project, id, assets?.value);
    }
    if (kind === 'storyboard' && redlines.length && Array.isArray(rev.checks?.warnings)) {
      const extra = inspectStage('storyboard', { project: project.manifest, episode: { no: episode, script: accepted(project, 'episode', episode)?.text ?? '' }, shots: rev.value?.shots ?? [], assets: assets?.value ?? acceptedAssets(project), redlines }).findings.filter(f => f.detail?.includes('触碰项目红线'));
      for (const v of extra) {
        const msg = (v.title ? v.title + '：' : '') + (v.detail ?? '');
        if (!rev.checks.warnings.some(w => w.seq === v.seq && w.message === msg)) {
          rev.checks.warnings.push({ code: v.id, message: msg, seq: v.seq ?? null, where: v.seq != null ? `#${v.seq}` : null, fix: v.fix ?? null });
        }
      }
    }
    const firstFrameEnabled = Boolean(project.shotOptions?.().firstFrame);
    const directorVal = accepted(project, 'director')?.value ?? null;
    const shotTierReport = kind === 'storyboard'
      ? compileShotTiers(rev.value?.shots ?? [], { director: directorVal })
      : null;
    const storyboardGridPlan = kind === 'storyboard'
      ? {
          ...planStoryboardGrids(rev.value?.shots ?? [], {
            assets: assets?.value ?? acceptedAssets(project),
            director: directorVal,
            aspectRatio: pd.aspectRatio ?? aspectRatioFromString(directorVal?.format?.aspect_ratio) ?? 'portrait',
            episode
          }),
          firstFrameEnabled
        }
      : null;
    const promptAnchors = project.lineage?.listPromptAnchors ? project.lineage.listPromptAnchors() : [];
    // 检查的是这一版分镜本身，所以用它的镜头来指出冲突位置，而不是已采纳的那一版。
    const adviceContext = ['episode','storyboard'].includes(kind) ? craftContext(project, kind === 'episode' ? episode : null, kind) : null;
    const craft = adviceContext ? selectCraftAdvice({
      ...adviceContext, stage: kind,
      intentTexts: [projectInfo(project)?.premise, ...adviceContext.intentTexts],
      script: kind === 'episode' ? rev.text : accepted(project, 'episode', episode)?.text ?? '',
      shots: kind === 'storyboard' ? rev.value?.shots ?? [] : []
    }) : null;
    return {
      projectId: project.manifest.projectId, kind, episode, revisionId: id, state: rev.state, checks: rev.checks, ...(input.warningResolutions != null && { autoApproved }),
      ...(craft ? { craftAdvice: { primary: craft.primary, ...(craft.more && { more: craft.more }) } } : {}),
      ...(shotTierReport ? { shotTierReport } : {}),
      ...(storyboardGridPlan ? { storyboardGridPlan } : {}),
      ...(promptAnchors.length ? { promptAnchors } : {})
    };
  }

  function timeBudgetFor(input) {
    const project = handle(input.projectId);
    const episode = Number(input.episode);
    need(Number.isSafeInteger(episode) && episode >= 1, 'episode 须为正整数');
    const script = accepted(project, 'episode', episode)?.text;
    if (!script) throw new ProjectError('NOT_FOUND', `第 ${episode} 集还没有采纳的剧本`);
    const shots = accepted(project, 'storyboard', episode)?.value?.shots ?? [];
    return { projectId: project.manifest.projectId, episode, ...timeBudget(script, shots, { runtime: creativeBrief(projectInfo(project), episode).runtime }) };
  }

  // Lightweight fingerprints of finalized (accepted) content so resume/follow-up turns avoid re-sending full bodies.
  function acceptedRefs(project, episode = null) {
    const ref = (k, e) => {
      const view = project.view(contentTarget(k, e));
      if (!view.accepted) return null;
      const row = project.revision(view.accepted);
      const out = { revisionId: row.id, digest: row.digest, locked: true };
      if (k === 'outline') {
        try { out.episodes = JSON.parse(text(project.read(row.id).bytes))?.episodes?.length ?? 0; } catch {}
      } else if (k === 'assets') {
        try { out.count = JSON.parse(text(project.read(row.id).bytes))?.length ?? 0; } catch {}
      } else if (k === 'storyboard') {
        try { out.shots = JSON.parse(text(project.read(row.id).bytes))?.shots?.length ?? 0; } catch {}
      }
      return out;
    };
    const refs = {};
    const d = ref('director'); if (d) refs.director = d;
    const o = ref('outline'); if (o) refs.outline = o;
    const a = ref('assets'); if (a) refs.assets = a;
    const eps = episode != null ? [Number(episode)] : episodeNumbers(project);
    for (const no of eps) {
      if (!Number.isSafeInteger(no) || no < 1) continue;
      for (const k of ['episode', 'story_state', 'blocking', 'storyboard']) {
        const r = ref(k, no);
        if (r) refs[`${k}:${no}`] = r;
      }
    }
    return refs;
  }

  // Everything an Agent needs to write one kind of content, in one read.
  // When knownRevisions is provided, unchanged accepted items collapse to lightweight refs to save tokens.
  function context(project, kind, episode, { knownRevisions = null } = {}) {
    const known = knownRevisions ? new Set(knownRevisions) : null;
    const out = {};
    const pick = (k, e) => {
      const a = accepted(project, k, e);
      if (!a) return null;
      if (known?.has(a.id)) return { revisionId: a.id, unchanged: true, locked: true };
      return { revisionId: a.id, ...(a.value !== undefined ? { value: a.value } : { text: a.text }) };
    };
    if (kind !== 'director') {
      const d = pick('director');
      if (d) {
        if (d.value && typeof d.value === 'object') {
          const { analysis_rationale: _, ...treatment } = d.value;
          out.director = { ...d, value: treatment };
        } else {
          out.director = d;
        }
      }
    }
    if (kind !== 'outline') out.outline = pick('outline');
    if (kind !== 'assets') out.assets = pick('assets');
    if (EPISODIC.has(kind)) {
      if (kind !== 'episode') out.script = pick('episode', episode);
      if (episode > 1) out.previousStoryState = pick('story_state', episode - 1);
      if (kind === 'storyboard') out.blocking = pick('blocking', episode);
    }
    return out;
  }

  return { shouldAutoApproveContent, autoApprove, syncDirectorPolicies, syncStoryboardTags, getContent, getRevisionContent, submitContent, submitTrial, approveRevision, rejectRevision, listOriginals, importOriginal,
    getOverview, getPlan, guide, inspect, gateContext, timeBudgetFor, context, acceptedRefs, encode, checks, accepted, acceptedAssets, applyTaskPatchOps, ...shotOps, ...assetOps };
}
