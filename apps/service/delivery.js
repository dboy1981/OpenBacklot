import { buildEditContactSheet } from './edit-inspect.js';
import { reviewAdvice, retakeAdvice, captionEvidence } from './craft-evidence.js';
import { comicSheets } from '../../packages/media/comic-preview.js';
import { comicSources } from './motion-comic.js';
import { speechTiming, comicChecks } from '../../packages/production/motion-comic.js';
import {localQC,localPair,localSeam,localJoin} from './video-tools.js';
import { actionGap, gapMessage } from './action-gap.js';
// 离线成片 (phase 3): machine review, review records, local voice, and composing an episode from adopted versions.
// Everything here runs on this computer with FFmpeg / ffprobe / macOS say; nothing is sent anywhere and nothing costs money.
import { shotIdOf } from './content.js';
import { audienceView, evaluateAudienceGate, readAudienceSummary, viewerCut } from './viewer-cut.js';
import { reviewFootage, focusFor } from './take-rescue.js';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProjectError, shotSlot, assetSlot, episodeSlot, parseSlot, contentTarget } from '../../packages/project/index.js';
import { directorTreatmentBrief } from '../../packages/production/guides.js';
import { EDGE_TTS_VOICES, measure, measureImage, measureAestheticTelemetry, detectTemporalArtifacts, measureRgbSeam, compareFramePair, frameAt, reviewStill, reviewStillEdge, lastVideoFrame, probe, sayToFile, sayVoices, synthesizeLocalVoice, versions, freeBytes as diskFree, locate, run as runMediaTool, MediaError } from '../../packages/media/tools.js';
import { KOKORO_DEFAULT_VOICE } from '../../packages/media/kokoro.js';
import { subtitleCraft, FORMATS, COLOR_GRADES, ROOM_TONE_PRESETS, SCENE_TRANSITIONS, formatFor, renderShot, joinShots, composeEpisodeMaster, remuxSubtitles, postProcessEpisode, buildSrt, buildJlCutPlan, inferAutoFoleyPsychoCues, shotLimit, usableSpan, usableSegments, encoderName } from '../../packages/media/compose.js';
import { resolveProjectSampleDir } from '../../packages/media/sound-bank.js';
import { VOICE_AUDITION_PRESETS, compileVoiceDirection, applyVoiceAdjustments, voiceAudioFilters, evaluatePostLipSyncNeed } from '../../packages/production/voice.js';
import { renderSlateCardImage, synthesizeScratchVoice } from '../../packages/media/animatic.js';
import { extractFilmstrip, buildFramesContactSheet, computeAutoTrim, measureShotColorProfile, computeColorMatch } from '../../packages/media/post-repair.js';
import { alignDialogueToAudio, buildDynamicAss, detectLocalAsr } from '../../packages/media/asr-align.js';
import { recognizer as localAsrRecognizer, transcribeOral } from '../../packages/media/oral-asr.js';
import { validateCutPlan, generateAutoCutPlan, recommendRoomTonePreset, resolveTimelineClips } from '../../packages/production/cut-plan.js';
import { resolveStageForShot } from '../../packages/production/visual-structure.js';
import { exportNlePackage } from '../../packages/media/nle-export.js';
import { analyzeClipBlackBars, analyzeClipIdentity, analyzeClipLipSync, describeBlackBars } from '../../packages/media/nano-qc.js';
import { verifyMaster, MASTER_QC_RULE_VERSION } from '../../packages/media/master-qc.js';
import { kokoroVoiceCatalog, auditionNarrationVoice } from '../../packages/media/narration.js';
import { listDeliveryProfiles, resolveDeliveryProfile } from '../../packages/production/delivery-profiles.js';
import { detectMedia } from '../../packages/production/media-format.js';
import { REVIEW_KIT_VERSION, judge, shotReviewContext, JUDGED_RULES, IMAGE_RULES, MACHINE_RULES, THRESHOLDS, dialogueAgreement, evaluateAestheticScorecard, AESTHETIC_DIMENSIONS, buildMinimalRepairPatch } from '../../packages/production/review-kit.js';
import { agreement, evaluateConfidenceGate } from '../../packages/production/autonomy.js';
import { evaluateAutoSalvage } from '../../packages/production/auto-salvage.js';
import { calibrate, shouldAskUser } from '../../packages/production/review-calibration.js';
import { summarizeImplicitDirectorTastes } from './feedback-learning.js';
import { pendingReviewTemplate, reviewTemplate } from './review-handoff.js';
import { REVIEW_ITEMS } from '../../packages/production/quality-guide.js';
import { shotInputs } from '../../packages/production/shot-inputs.js';
import { fingerprint } from '../../packages/production/frame-verdict.js';
import { batchView, batchSubtitleCues, batchReviewTimes } from '../../packages/production/scene-batch.js';
import { adjacentInScene } from './shot-context.js';
import { cutSlot, cutScopeMatches, continuityTake } from './cut-selection.js';
import { readStoryboard as storyboard } from './plan-storyboard.js';
import { createPortraitAssetCache, versionMatchesShot } from './shot-refs.js';
import { cutProblems } from './requirement-evidence.js';
import { repairCases, precedentFor } from './experience.js';
import { loadSongTimeline } from './song.js';
import { selectedLocalScore, scorePlan } from './local-score.js';
import { classifyShotRisk } from '../../packages/production/model-routing-matrix.js';
import { detectVideoModelFamily } from '../../packages/production/model-prompt.js';
import {
  buildPerceptualPacket,
  applyPerceptualGuardrails,
  readPerceptualBudgetState,
  recordPerceptualBudgetUsage
} from '../../packages/media/perceptual-packet.js';
import {
  selectPerceptionAgentRoute,
  computeReviewerAgreementStats
} from './perception-router.js';

const need = (ok, message, details) => { if (!ok) throw new ProjectError('INVALID', message, details); };
const hash = value => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
const COMPOSE_KIT = 'compose-1';
// Earlier measurements could omit freezes and silence continuing to the end.
const MEASURE_KIT = 'measure-2:' + REVIEW_KIT_VERSION;
const frameTimeKey = t => Number(t.toFixed(2)) === t ? t.toFixed(2) : t.toFixed(3);
const MODE_LABEL = { preview: '预览', trial: '试剪', final: '成片' };
const STEP_LABEL = { check_inputs: '核对素材', check_tools: '检查 FFmpeg', check_space: '检查磁盘空间', concat: '拼接', subtitles: '字幕', postprocess: '配乐/硬字幕/响度后期', register: '登记交付版本', voice: '本机配音' };
export const stepLabel = step => STEP_LABEL[step] ?? (/^shot:(\d+)$/.test(step ?? '') ? `第 ${step.slice(5)} 镜` : step ?? '');

// MediaError → ProjectError with the step, so HTTP, MCP and the page report the same thing.
const asProject = (error, fallbackStep) => {
  if (error instanceof ProjectError) return error;
  if (error instanceof MediaError) {
    const step = error.details?.step ?? fallbackStep;
    return new ProjectError(error.code, `${stepLabel(step)}：${error.message}`, { ...error.details, step, stepLabel: stepLabel(step) });
  }
  return new ProjectError('FAILED', `${stepLabel(fallbackStep)}：${error.message}`, { step: fallbackStep, stepLabel: stepLabel(fallbackStep) });
};

const VOICE_MIX_MODES = ['replace', 'duck', 'keep_ambient'];

export function analyzeAudioSeams(timeline = [], silences = [], voiceMix = 'replace') {
  if (!Array.isArray(timeline) || !timeline.length) return [];
  const seams = [];
  for (let i = 1; i < timeline.length; i++) {
    const prev = timeline[i - 1], curr = timeline[i];
    const prevVoice = Boolean(prev?.voice), currVoice = Boolean(curr?.voice);
    if (voiceMix === 'replace' && prevVoice !== currVoice) {
      seams.push({
        at: Number((curr.start ?? 0).toFixed(2)),
        fromSeq: prev.seq,
        toSeq: curr.seq,
        reason: prevVoice
          ? `第 ${prev.seq} 镜使用外挂配音（替换原声）切换至第 ${curr.seq} 镜原声，留意 ${Number(curr.start ?? 0).toFixed(1)}s 处底噪跳变`
          : `第 ${prev.seq} 镜使用原声切换至第 ${curr.seq} 镜外挂配音（替换原声），留意 ${Number(curr.start ?? 0).toFixed(1)}s 处底噪跳变`
      });
    } else if (Boolean(prev?.silent) !== Boolean(curr?.silent)) {
      seams.push({
        at: Number((curr.start ?? 0).toFixed(2)),
        fromSeq: prev.seq,
        toSeq: curr.seq,
        reason: `第 ${prev.seq} 镜与第 ${curr.seq} 镜之间存在静音与有声切换（${Number(curr.start ?? 0).toFixed(1)}s）`
      });
    }
  }
  if (Array.isArray(silences) && silences.length && voiceMix === 'replace') {
    for (const seg of timeline) {
      if (!seg?.voice) continue;
      const longGap = silences.find(([a, b]) => b - a >= 1.2 && a < (seg.end ?? Infinity) && b > (seg.start ?? 0));
      if (longGap) {
        seams.push({
          at: Number(longGap[0].toFixed(2)),
          fromSeq: seg.seq,
          toSeq: seg.seq,
          reason: `第 ${seg.seq} 镜外挂配音区间在 ${longGap[0].toFixed(1)}–${longGap[1].toFixed(1)}s 存在静音段`
        });
      }
    }
  }
  return seams;
}

// Source time is shared by the edit, sub-shot dialogue and the delayed dub.
// Concatenate intersections first. buildSrt applies the playback speed once.
// A clip that only catches the edge of a line must not flash the whole sentence again:
// drop a fragment that is too short to read and covers less than half of its cue.
export function cutBatchCues(batch, ranges) {
  const cues = [];
  let elapsed = 0;
  for (const range of ranges) {
    for (const cue of batch.cues) {
      const start = Math.max(range.start, cue.start);
      const end = Math.min(range.end, cue.end);
      const sliver = end - start < 0.5 && end - start < (cue.end - cue.start) / 2;
      if (end > start && !sliver) cues.push({
        ...cue,
        start: Number((elapsed + start - range.start).toFixed(3)),
        end: Number((elapsed + end - range.start).toFixed(3))
      });
    }
    elapsed += range.end - range.start;
  }
  return { plannedDuration: Number(elapsed.toFixed(3)), cues };
}

export function createDelivery({ handle, content, routing = null, resolveReviewRoute = null, resolveVoiceRoute = null, notifyRunner = null, resolveLibraryItem = null, listLibraryItems = null, workspaceTrustLog = () => [], now = () => Date.now(), hooks = {} }) {
  const free = hooks.freeBytes ?? diskFree;
  const jobs = new Map(); // renderId -> { controller, promise }
  const accepted = (project, slot) => { const l = project.media.listSlot(slot); return l.versions.find(v => v.id === l.accepted) ?? null; };
  const abs = (project, m) => path.join(project.root, m.file);
  const episodeOf = input => { const n = Number(input.episode); need(Number.isSafeInteger(n) && n >= 1, 'episode 须为正整数'); return n; };
  function voiceRouteSummary(project = null) {
    if (!resolveVoiceRoute) return null;
    const r = resolveVoiceRoute(project);
    if (!r) return null;
    const route = r.route ?? null;
    const isLocal = route?.method === 'local-engine';
    return {
      ok: Boolean(r.ok),
      source: r.source ?? null,
      chain: r.chain ?? null,
      method: route?.method ?? null,
      engine: isLocal ? route.engine : null,
      voice: isLocal && route.voice ? route.voice : null,
      canLocalSynthesize: Boolean(r.ok && isLocal),
      ...(r.ok ? {} : { code: r.code ?? null, reason: r.reason ?? null })
    };
  }

  const cutPlanPath = (project, episode) => path.join(project.root, '.openbacklot/cut-plans', `E${String(episode).padStart(3, '0')}.json`);
  function readCutPlan(project, episode) {
    const file = cutPlanPath(project, episode);
    if (!fs.existsSync(file)) return null;
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  }
  function writeCutPlan(project, episode, planObj) {
    const file = cutPlanPath(project, episode);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = JSON.stringify(planObj, null, 2) + '\n';
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, text, 'utf8');
      fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
    try { project.writeDerived(`03-分集/E${String(episode).padStart(3, '0')}/剪辑方案.json`, Buffer.from(text, 'utf8')); } catch {}
    return planObj;
  }
  function clearCutPlan(project, episode) {
    const file = cutPlanPath(project, episode);
    fs.rmSync(file, { force: true });
    try { fs.rmSync(path.join(project.root, `03-分集/E${String(episode).padStart(3, '0')}/剪辑方案.json`), { force: true }); } catch {}
  }

  // MV：配乐就是分析过的歌曲本身时，歌是主角，不做张力包络压低。
  function isSongMaster(project, episode, bgm) {
    const tl = loadSongTimeline(project, episode);
    return Boolean(tl?.source?.digest && bgm?.digest && tl.source.digest === bgm.digest);
  }

  function resolveAudioOptional(project, spec) {
    if (!spec) return null;
    try { return resolveBgmSource(project, spec); } catch { return null; }
  }

  function allowedBgmRoots(project) {
    const home = os.homedir();
    const extra = (process.env.OPENBACKLOT_MEDIA_DIRS ?? '').split(path.delimiter).filter(Boolean);
    return [project.root, os.tmpdir(), '/tmp', '/private/tmp', ...['Downloads', 'Desktop', 'Movies', 'Pictures', 'Music'].map(d => path.join(home, d)), ...extra]
      .map(p => { try { return fs.realpathSync(p); } catch { return null; } }).filter(Boolean);
  }

  function resolveBgmSource(project, bgmSpec) {
    if (!bgmSpec) return null;
    need(typeof bgmSpec === 'string' && bgmSpec.trim().length > 0 && bgmSpec.length <= 500, 'bgm 参数无效');
    const raw = bgmSpec.trim();
    if (resolveLibraryItem && !path.isAbsolute(raw) && !raw.includes('/') && !raw.includes('\\')) {
      try {
        const item = resolveLibraryItem(raw);
        const itemFile = item?.path ?? item?.absPath;
        if (itemFile && fs.existsSync(itemFile)) {
          return { file: itemFile, digest: item.digest || hash(fs.readFileSync(itemFile)), name: item.name, source: 'library:' + item.id };
        }
      } catch (err) {
        if (err?.code !== 'NOT_FOUND') throw err;
      }
    }
    const candidate = path.isAbsolute(raw) ? raw : path.join(project.root, raw);
    let real;
    try { real = fs.realpathSync(candidate); } catch { throw new ProjectError('NOT_FOUND', '找不到配乐文件或全局库条目：' + raw); }
    const roots = allowedBgmRoots(project);
    if (!roots.some(r => real === r || real.startsWith(r + path.sep))) {
      throw new ProjectError('FORBIDDEN', '配乐文件不在允许读取的目录中', { allowed: roots });
    }
    const fmt = detectMedia(fs.readFileSync(real));
    need(fmt?.kind === 'audio', '配乐须为音频文件（MP3/WAV/M4A/AAC/OGG）');
    return { file: real, digest: hash(fs.readFileSync(real)), name: path.basename(real), source: 'file' };
  }



  // Preview is read-only. Review outcomes do not change which versions the
  // user has actually rejected. Never use this fallback for a final render.
  function hasPicture(project, media) {
    if (!media) return false;
    try {
      const file = fs.statSync(project.media.mediaPath(media.id));
      return file.isFile() && file.size > 0;
    } catch { return false; }
  }

  function previewVideo(project, episode, shot, getAssets, cut) {
    const slot = project.media.listSlot(shotSlot(episode, shot.id, 'video'));
    const eligible = v => !cut?.spec?.sampleRejected?.includes(v.id) && hasPicture(project, v);
    const adopted = slot.versions.find(v => v.id === slot.accepted);
    if (adopted && eligible(adopted)) return adopted;
    // listSlot is in ascending version order. A manual import may have no fingerprint.
    return slot.versions.findLast(v => v.state === 'candidate' && eligible(v) &&
      versionMatchesShot(project, shot, v, getAssets) !== false);
  }

  // ── 合成计划：每镜用哪一版画面、哪一版配音；摘要相同 = 同一个交付版本 ──
  function plan(project, episode, mode, only = null, cut = null, voiceMixInput = undefined, composeOpts = {}) {
    const pd = project.policy?.('planDefaults') ?? {};
    const voiceMix = voiceMixInput ?? pd.voiceMix ?? 'replace';
    need(VOICE_MIX_MODES.includes(voiceMix), 'voiceMix 须为 replace、duck 或 keep_ambient');
    const subtitleModeExplicit = composeOpts.burnSubtitles === true || composeOpts.subtitleMode != null || pd.subtitleMode != null;
    const subtitleMode = composeOpts.burnSubtitles === true ? 'burn_in' : (composeOpts.subtitleMode ?? pd.subtitleMode ?? (mode === 'final' ? 'burn_in' : 'soft_srt'));
    need(['soft_srt', 'burn_in', 'srt_only', 'none'].includes(subtitleMode), 'subtitleMode 须为 soft_srt、burn_in、srt_only 或 none');
    const aspectFit = composeOpts.aspectFit ?? pd.aspectFit ?? 'pad';
    need(['pad', 'crop'].includes(aspectFit), 'aspectFit 须为 pad 或 crop');
    const loudnorm = Boolean(composeOpts.loudnorm ?? pd.loudnorm ?? false);
    const directorView = project.view(contentTarget('director'));
    let directorObj = null;
    let directorLc = null;
    if (directorView.accepted) {
      try {
        directorObj = JSON.parse(Buffer.from(project.read(directorView.accepted).bytes).toString('utf8'));
        directorLc = directorObj?.lighting_and_color ?? null;
      } catch {}
    }

    // Active Cut Plan: explicit composeOpts.cutPlan > saved episode cut plan (unless useCutPlan === false)
    const comicPreview = mode === 'preview' && cut?.spec.motionComic === true;
    if (comicPreview) composeOpts = { ...composeOpts, cutPlan: null, useCutPlan: false, animatic: true, animaticSlate: true };
    let activeCutPlan = null;
    if (composeOpts.cutPlan && typeof composeOpts.cutPlan === 'object') {
      activeCutPlan = validateCutPlan(composeOpts.cutPlan, { episode });
    } else if (composeOpts.useCutPlan !== false) {
      const saved = readCutPlan(project, episode);
      if (saved) {
        try { activeCutPlan = validateCutPlan(saved, { episode }); } catch (e) { if (saved.timeline) throw e; }
      }
    }
    const board = storyboard(project, episode, cut?.id);
    // Polling a pilot plan must produce the same manifest as the final render.
    // Defer media inspection until the render job, and never persist a generated
    // plan over a user's work. The generator's wall-clock timestamp is excluded.
    if (!activeCutPlan && composeOpts.useCutPlan !== false && cut?.spec?.directorPilot === true && mode === 'final') {
      activeCutPlan = generateAutoCutPlan({ episode, shots: board.shots, director: directorObj });
      delete activeCutPlan.updatedAt;
      activeCutPlan.autoMix = true;
    }
    const cutShotMap = new Map();
    for (const cs of activeCutPlan?.shots ?? []) {
      if (cs.shotId) cutShotMap.set(cs.shotId, cs);
      if (cs.seq != null) cutShotMap.set(String(cs.seq), cs);
    }

    const colorGradePreset = composeOpts.colorGradePreset ?? (pd.colorGradePreset && pd.colorGradePreset !== 'none' ? pd.colorGradePreset : null) ?? directorLc?.color_grade_preset ?? 'none';
    need(Object.hasOwn(COLOR_GRADES, colorGradePreset), 'colorGradePreset 无效，可选 ' + Object.keys(COLOR_GRADES).join('、'));
    const rawGrain = composeOpts.grainStrength ?? (Number(pd.grainStrength) > 0 ? pd.grainStrength : null) ?? directorLc?.grain_strength ?? 0;
    const grainStrength = Math.max(0, Math.min(15, Math.round(Number(rawGrain) || 0)));
    const vignette = Boolean(composeOpts.vignette ?? (pd.vignette ? true : null) ?? directorLc?.vignette ?? false);
    const animaticRequested = Boolean(composeOpts.animatic);
    const animaticActive = mode === 'preview' && (animaticRequested || Boolean(composeOpts.animaticMotion ?? pd.animaticMotion) || pd.animaticGate === 'before_video');
    const animaticMotion = mode === 'preview' && Boolean(composeOpts.animaticMotion ?? (animaticActive ? true : pd.animaticMotion ?? false));
    const animaticSlate = mode === 'preview' && Boolean(composeOpts.animaticSlate ?? animaticActive);
    const animaticScratchVoice = mode === 'preview' && Boolean(composeOpts.scratchVoice ?? (animaticActive ? (pd.animaticScratchVoice !== false) : false));
    const autoMix = (composeOpts.autoMix ?? activeCutPlan?.autoMix) === true;
    const autoTrim = Boolean(composeOpts.autoTrim ?? activeCutPlan?.autoTrim ?? pd.autoTrim ?? false);
    const colorMatch = Boolean(composeOpts.colorMatch ?? activeCutPlan?.colorMatch ?? pd.colorMatch ?? false);
    const alignSubtitles = Boolean(composeOpts.alignSubtitles ?? activeCutPlan?.alignSubtitles ?? pd.alignSubtitles ?? (mode === 'final'));
    const audioCrossfadeMs = Math.max(0, Math.min(80, Math.round(Number(composeOpts.audioCrossfadeMs ?? activeCutPlan?.audioCrossfadeMs ?? pd.audioCrossfadeMs ?? 0) || 0)));
    const hardwareAccel = composeOpts.hardwareAccel !== undefined ? Boolean(composeOpts.hardwareAccel) : (pd.hardwareAccel !== false);
    const sceneTransition = composeOpts.sceneTransition ?? pd.sceneTransition ?? 'none';
    need(SCENE_TRANSITIONS.includes(sceneTransition), 'sceneTransition 无效，可选 ' + SCENE_TRANSITIONS.join('、'));

    const bgmSpec = composeOpts.bgm !== undefined ? composeOpts.bgm : (pd.bgmLibraryId ?? null);
    const localScore = composeOpts.bgm === undefined && !activeCutPlan?.bgmTracks?.length
      ? selectedLocalScore(project, episode) : null;
    const bgm = localScore ?? (bgmSpec ? resolveBgmSource(project, bgmSpec) : null);
    const bgmVolume = composeOpts.bgmVolume != null ? Number(composeOpts.bgmVolume) : Number(localScore?.volume ?? pd.bgmVolume ?? 0.16);
    if (bgm) need(Number.isFinite(bgmVolume) && bgmVolume >= 0.02 && bgmVolume <= 1, 'bgmVolume 须在 0.02–1.0 之间');

    let shots = board.shots;
    if (mode === 'final' && cut?.spec.sampleSeq) {
      const sample = shots.find(s => s.id === cut.spec.sampleShot);
      const pick = sample && cutSlot(project, episode, sample, 'video', cut).selected;
      need(pick && cut.spec.sampleConfirmed === pick.id, '请先在制作单确认当前试拍版本');
    }
    if (cut && cut.template !== 'delivery') need(cutScopeMatches(project, cut, shots), '分镜范围已改变，请重新确认整集制作单');
    if (only?.length) {
      const want = new Set(only.map(String));
      shots = shots.filter(s => want.has(s.id) || want.has(String(s.seq)));
      need(shots.length, '试剪没有选中任何镜头');
    }

    const clips = activeCutPlan?.timeline ? resolveTimelineClips(activeCutPlan, board, only) : null;
    if (clips) shots = clips.map(entry => entry.shot);

    // Resolve Room Tone (composeOpts.roomTone > activeCutPlan.roomTone > pd.roomTonePreset)
    let roomTone = null;
    const rawRt = composeOpts.roomTone !== undefined
      ? composeOpts.roomTone
      : (activeCutPlan?.roomTone ?? (pd.roomTonePreset && pd.roomTonePreset !== 'none' ? pd.roomTonePreset : null));
    if (rawRt && rawRt !== 'none') {
      if (typeof rawRt === 'string') {
        const preset = rawRt === 'auto' ? recommendRoomTonePreset({ director: directorObj, shots }) : rawRt;
        if (Object.hasOwn(ROOM_TONE_PRESETS, preset) && preset !== 'none') {
          roomTone = { preset, volume: ROOM_TONE_PRESETS[preset].defaultVolume };
        }
      } else if (typeof rawRt === 'object') {
        const resolvedFile = rawRt.file ? resolveAudioOptional(project, rawRt.file) : null;
        const rawPreset = rawRt.preset === 'auto' ? recommendRoomTonePreset({ director: directorObj, shots }) : rawRt.preset;
        const preset = rawPreset && Object.hasOwn(ROOM_TONE_PRESETS, rawPreset) && rawPreset !== 'none' ? rawPreset : null;
        if (resolvedFile || preset) {
          roomTone = {
            ...(preset ? { preset } : {}),
            ...(resolvedFile ? { file: resolvedFile.file, digest: resolvedFile.digest, name: resolvedFile.name } : {}),
            volume: Number(rawRt.volume) || ROOM_TONE_PRESETS[preset]?.defaultVolume || 0.06
          };
        }
      }
    }

    // Resolve multi-track BGM & global SFX tracks from activeCutPlan
    const bgmTracks = [];
    for (const bt of activeCutPlan?.bgmTracks ?? []) {
      const src = resolveAudioOptional(project, bt.bgm);
      if (src) bgmTracks.push({ file: src.file, digest: src.digest, name: src.name, start: bt.start, ...(bt.end != null ? { end: bt.end } : {}), volume: bt.volume, fadeIn: bt.fadeIn, fadeOut: bt.fadeOut });
    }
    const bgmEnvelopes = activeCutPlan?.bgmEnvelopes?.length ? activeCutPlan.bgmEnvelopes : [];
    const sfxTracks = [];
    for (const st of activeCutPlan?.sfxTracks ?? []) {
      const src = resolveAudioOptional(project, st.sfx);
      if (src) sfxTracks.push({ file: src.file, digest: src.digest, name: src.name, at: st.at, volume: st.volume, ...(st.duration != null ? { duration: st.duration } : {}), ...(st.label ? { label: st.label } : {}) });
    }

    const missing = [], warnings = [];
    if (localScore && localScore.signature !== scorePlan(board, activeCutPlan).signature) {
      warnings.push('分镜或剪辑时序有变，仍沿用本集已选配乐，建议核对节拍。');
    }
    const getAssets = createPortraitAssetCache(project);
    const art = comicPreview ? comicSources(project, cut, shots) : null;
    const rows = shots.map((shot, idx) => {
      const prevShot = idx > 0 ? shots[idx - 1] : null;
      const cs = clips?.[idx].clip ?? cutShotMap.get(shot.id) ?? cutShotMap.get(String(shot.seq)) ?? null;
      const videoPick = cut && mode !== 'preview' ? cutSlot(project, episode, shot, 'video', cut) : null;
      const take = art ? art[idx].video : mode === 'preview' ? previewVideo(project, episode, shot, getAssets, cut)
        : videoPick ? videoPick.selected : accepted(project, shotSlot(episode, shot.id, 'video'));
      const candidate = mode === 'preview' && take?.state === 'candidate';
      const current = take && versionMatchesShot(project, shot, take, getAssets) !== false;
      const frame = art ? art[idx].frame : accepted(project, shotSlot(episode, shot.id, 'first_frame'));
      const voicePick = cut && cutSlot(project, episode, shot, 'voice');
      const voice = cut ? voicePick.selected : accepted(project, shotSlot(episode, shot.id, 'voice'));
      const overlaySlot = project.media.listSlot(shotSlot(episode, shot.id, 'motion_overlay'));
      const motionOverlay = mode === 'preview'
        ? (overlaySlot.versions.find(v => v.id === overlaySlot.accepted)
          ?? overlaySlot.versions.slice().reverse().find(v => v.state !== 'rejected')
          ?? null)
        : accepted(project, shotSlot(episode, shot.id, 'motion_overlay'));
      if (mode === 'final' && cut?.spec.voiceMode === 'local' && shot.line?.trim() && !voice) {
        missing.push({ seq: shot.seq, id: shot.id, reason: '尚缺审片通过的配音' });
        return null;
      }
      let source;
      if (take && (current || mode !== 'final')) {
        source = { kind: 'video', mediaId: take.id, digest: take.digest, number: take.number,
          ...(candidate ? { candidate: true } : {}) };
        if (candidate) warnings.push(`第 ${shot.seq} 镜使用候选视频第 ${take.number} 版，仅供预览，尚未采纳。`);
        if (!current) warnings.push(`第 ${shot.seq} 镜用的视频基于旧分镜`);
      } else if (mode === 'final') {
        missing.push({ seq: shot.seq, id: shot.id, reason: take ? '采纳的视频基于旧分镜' : '还没有采纳的视频' });
        return null;
      } else if (art && frame && !hasPicture(project, frame)) {
        throw new ProjectError('COMPOSE_BLOCKED', '第 ' + shot.seq + ' 镜原画文件缺失，请恢复或重新选择原画');
      } else if (hasPicture(project, frame)) {
        source = { kind: 'image', mediaId: frame.id, digest: frame.digest, number: frame.number, duration: Number(shot.duration) || 3 };
        if (!art) warnings.push(`第 ${shot.seq} 镜没有可用视频，用已采纳首帧占位`);
      } else {
        source = { kind: 'color', duration: Number(shot.duration) || 3 };
        warnings.push(animaticSlate
          ? `第 ${shot.seq} 镜尚无视频与首帧，使用 0 成本分镜场记卡占位`
          : `第 ${shot.seq} 镜没有视频也没有首帧，用灰色占位`);
      }
      let subCues = batchSubtitleCues(shot);
      const voiceOffset = voice && subCues?.cues?.[0]?.start > 0 ? subCues.cues[0].start : 0;

      // Range selection priority: Cut Plan keepSegments > Cut Plan in/out > multi-segment usableRanges > single usableSpan > shotLimit
      let rangeFields;
      if (clips) {
        const length = Number((cs.out - cs.in).toFixed(3));
        rangeFields = { start: cs.in, limit: length, timelineClip: true };
        if (source.kind !== 'video') source.duration = length / (cs.speed || 1);
      } else if (source.kind === 'video') {
        const explicitBounds = cs?.in != null || cs?.out != null;
        const ranges = cs?.keepSegments?.length ? cs.keepSegments : explicitBounds ? null : usableSegments(take?.usableRanges);
        if (ranges?.length) {
          rangeFields = ranges.length > 1 ? { keepSegments: ranges, limit: null } : usableSpan(ranges);
        } else if (explicitBounds) {
          const st = cs.in ?? 0;
          const lim = cs.out != null ? Math.max(0.2, Number((cs.out - st).toFixed(3))) : null;
          rangeFields = { ...(st > 0 ? { start: st } : {}), limit: lim };
        } else {
          rangeFields = { limit: voice ? null : shotLimit(shot) };
        }
        if (subCues && (ranges?.length || explicitBounds)) rangeFields.timelineClip = true;
      } else {
        rangeFields = { limit: voice ? null : shotLimit(shot) };
      }
      if (subCues && rangeFields.timelineClip) {
        const start = rangeFields.start ?? 0;
        const end = rangeFields.limit == null ? Math.max(start, subCues.plannedDuration) : start + rangeFields.limit;
        subCues = cutBatchCues(subCues, rangeFields.keepSegments ?? [{ start, end }]);
      }

      const audioLead = Number(cs?.audioLead ?? shot.audio_lead) || 0;
      const audioTail = Number(cs?.audioTail ?? shot.audio_tail) || 0;
      const speed = cs?.speed && Math.abs(cs.speed - 1) > 0.005 ? cs.speed : null;

      let transitionIn = idx ? cs?.transitionIn ?? null : null;
      if (!clips && !transitionIn && idx > 0 && sceneTransition !== 'none') {
        const sceneChanged = Boolean(shot.scene && prevShot?.scene && String(shot.scene).trim() !== String(prevShot.scene).trim());
        if (sceneChanged) transitionIn = { type: sceneTransition, duration: 0.35 };
      }

      const resolvedShotSfx = [];
      for (const sc of cs?.sfxCues ?? []) {
        if (sc.kind === 'foley_footsteps') { resolvedShotSfx.push(sc); continue; }
        const src = resolveAudioOptional(project, sc.sfx);
        if (src) resolvedShotSfx.push({ file: src.file, digest: src.digest, name: src.name, offset: sc.offset, volume: sc.volume, ...(sc.duration != null ? { duration: sc.duration } : {}), ...(sc.label ? { label: sc.label } : {}) });
      }

      const stageInfo = resolveStageForShot(shot, { index: idx, total: shots.length, director: directorObj });
      const shotColorGrade = cs?.colorGradePreset ?? (stageInfo.stage?.color_grade_override && stageInfo.stage.color_grade_override !== 'none' ? stageInfo.stage.color_grade_override : null);
      const voiceFilter = cs?.voiceFilter ?? null;
      const audioPan = cs?.audioPan ?? 0;

      return {
        seq: shot.seq,
        id: shot.id,
        ...(shot.scene && (comicPreview || colorMatch || sceneTransition !== 'none' || activeCutPlan) ? { scene: String(shot.scene).trim() } : {}),
        ...(cut ? { videoBasis: videoPick ? videoPick.basis : take?.state, voiceBasis: voicePick.basis ?? null } : {}),
        source,
        voice: voice ? { mediaId: voice.id, digest: voice.digest, number: voice.number } : null,
        ...(motionOverlay ? { motionOverlay: { mediaId: motionOverlay.id, digest: motionOverlay.digest, number: motionOverlay.number, start: Number(motionOverlay.inputs?.webMotion?.start) || 0 } } : {}),
        ...rangeFields,
        line: subCues && !subCues.cues.length ? '' : shot.line ?? '',
        ...(animaticMotion || animaticSlate ? { camera: shot.camera ?? '', framing: shot.framing ?? '' } : {}),
        ...(animaticScratchVoice && shot.line?.trim() && !voice && source.kind !== 'video' ? { speaker: shot.speaker ?? '' } : {}),
        ...(animaticSlate && source.kind === 'color' ? {
          slateMeta: {
            seq: shot.seq,
            duration: Number(shot.duration) || 3,
            framing: shot.framing ?? '',
            camera: shot.camera ?? '',
            scene: shot.scene ?? '',
            characters: Array.isArray(shot.characters) ? shot.characters : [],
            action: shot.action || shot.image_prompt || '',
            line: shot.line ?? '',
            speaker: shot.speaker ?? '',
            emotion: shot.emotion ?? ''
          }
        } : {}),
        ...(cs?.cues?.length ? { alignedCues: cs.cues } : (subCues ? { plannedDuration: subCues.plannedDuration, cues: subCues.cues } : {})),
        ...(voiceOffset > 0 ? { voiceOffset } : {}),
        ...(voiceFilter && voiceFilter !== 'none' ? { voiceFilter } : {}),
        ...(Math.abs(audioPan) >= 0.04 ? { audioPan } : {}),
        ...(speed ? { speed } : {}),
        ...(audioLead > 0 ? { audioLead } : {}),
        ...(audioTail > 0 ? { audioTail } : {}),
        ...(transitionIn ? { transitionIn } : {}),
        ...(autoMix ? { action: shot.action || '', sfx: [shot.sfx, shot.sfx_cues, shot.sound_design].filter(Boolean).join(' ') } : {}),
        ...(resolvedShotSfx.length ? { sfxCues: resolvedShotSfx } : {}),
        ...(shotColorGrade ? { colorGradePreset: shotColorGrade } : {}),
        ...(cs?.colorMatch === false ? { colorMatch: false } : {}),
        ...(cs?.note ? { note: cs.note } : {})
      };
    });
    if (missing.length) {
      throw new ProjectError('COMPOSE_BLOCKED', `成片需要每一镜都有对应当前分镜、已采纳的视频：${missing.map(m => `第 ${m.seq} 镜${m.reason}`).join('；')}。可以先合成“预览”看整体`,
        { step: 'check_inputs', stepLabel: stepLabel('check_inputs'), missing });
    }
    // A rendered animatic slate has actual storyboard content. Plain grey
    // spacers are only useful if at least one other shot has a picture.
    if (mode !== 'final' && !rows.some(r => r.source.kind !== 'color' || r.slateMeta)) {
      const nextStep = mode === 'preview'
        ? '请先为至少一镜添加视频（候选也可以）或采纳首帧。只想看分镜节奏，可用「动态故事板」。'
        : '请为所选镜头采纳视频或首帧，或用「合成预览」查看候选视频。';
      throw new ProjectError('COMPOSE_BLOCKED', (mode === 'preview' ? '本集没有可用画面，未生成预览。' : '所选镜头没有可用画面，未生成试剪。') + nextStep,
        { step: 'check_inputs', stepLabel: stepLabel('check_inputs'), reason: 'no_visual_source', nextStep });
    }
    if (voiceMix === 'replace' && !roomTone) {
      for (let i = 1; i < rows.length; i++) {
        if (Boolean(rows[i - 1].voice) !== Boolean(rows[i].voice)) {
          warnings.push(`第 ${rows[i - 1].seq} 镜与第 ${rows[i].seq} 镜音轨来源切换（外挂配音 ↔ 原声），建议留意接缝底噪、开启 Room Tone 底噪或改用 voiceMix=duck 混音`);
        }
      }
    }
    const deliveryResolution = pd.deliveryResolution ?? '720p';
    const effectiveAspect = pd.aspectRatio ?? 'portrait';
    const verticalOnlyProfile = ['cn-microdrama-vertical', 'global-vertical-ott'].includes(pd.deliveryProfile);
    const autoChannelId = mode === 'final' && composeOpts.channelProfile === undefined
      ? (effectiveAspect !== 'portrait' && (!pd.deliveryProfile || verticalOnlyProfile)
        ? 'broadcast-ebu-r128'
        : (pd.deliveryProfile ?? (effectiveAspect === 'portrait' ? 'cn-microdrama-vertical' : 'broadcast-ebu-r128')))
      : null;
    const channelId = (composeOpts.channelProfile === false || composeOpts.channelProfile === null)
      ? null
      : (composeOpts.channelProfile ?? autoChannelId);
    const resolvedChannel = channelId ? resolveDeliveryProfile(channelId) : null;
    const effectiveLoudnorm = resolvedChannel ? (composeOpts.loudnorm !== false) : Boolean(loudnorm);
    const effectiveLocale = composeOpts.locale ?? resolvedChannel?.subtitles?.language ?? 'zh-CN';
    const effectiveAiDisclosure = composeOpts.aiDisclosure !== undefined
      ? composeOpts.aiDisclosure
      : (resolvedChannel?.aiDisclosure?.requireImplicitMetadata ? { standard: resolvedChannel.aiDisclosure.standard, enabled: true } : null);
    const manifest = {
      kit: COMPOSE_KIT,
      ...(cut ? { planId: cut.id } : {}),
      ...(voiceMix !== 'replace' ? { voiceMix } : {}),
      ...(subtitleMode !== 'soft_srt' ? { subtitleMode } : {}),
      ...(subtitleMode === 'burn_in' && { subtitleLayoutVersion: 2 }),
      ...(!subtitleModeExplicit && subtitleMode === 'burn_in' ? { burnFallbackToSoft: true } : {}),
      ...(aspectFit !== 'pad' ? { aspectFit } : {}),
      ...(effectiveLoudnorm ? { loudnorm: true } : {}),
      ...(resolvedChannel ? {
        channelProfile: resolvedChannel.id,
        loudnormTargetI: resolvedChannel.audio.targetLufs,
        loudnormTargetTp: resolvedChannel.audio.maxTruePeak,
        loudnormLra: resolvedChannel.audio.lra
      } : (directorObj?.format?.mode === 'landscape_cinema' ? { loudnormLra: 14 } : {})),
      ...(effectiveLocale && effectiveLocale !== 'zh-CN' ? { locale: effectiveLocale } : {}),
      ...(effectiveAiDisclosure ? { aiDisclosure: effectiveAiDisclosure } : {}),
      ...(colorGradePreset !== 'none' ? { colorGradePreset } : {}),
      ...(grainStrength > 0 ? { grainStrength } : {}),
      ...(vignette ? { vignette: true } : {}),
      ...(art ? { motionComic: {
        assetsRevisionId: cut.spec.assetsRevisionId ?? null, checks: comicChecks(shots, art),
        refs: shots.map((shot, i) => ({ id: shot.id, duration: Number(shot.duration), frame: art[i].frame?.id ?? null,
          video: art[i].video?.id ?? null, voice: art[i].voice?.id ?? null }))
      } } : {}),
      ...(animaticActive ? { animatic: true } : {}),
      ...(animaticMotion && mode === 'preview' ? { animaticMotion: true } : {}),
      ...(animaticSlate && mode === 'preview' ? { animaticSlate: true } : {}),
      ...(animaticScratchVoice && mode === 'preview' ? { animaticScratchVoice: true } : {}),
      ...(autoMix ? { autoMix: true } : {}),
      ...(autoTrim ? { autoTrim: true } : {}),
      ...(audioCrossfadeMs > 0 ? { audioCrossfadeMs } : {}),
      ...(colorMatch ? { colorMatch: true } : {}),
      ...(alignSubtitles ? { alignSubtitles: true } : {}),
      ...(hardwareAccel === false ? { hardwareAccel: false } : {}),
      ...(roomTone ? { roomTone } : {}),
      ...(bgm ? { bgm: { file: bgm.file, digest: bgm.digest, name: bgm.name, ...(localScore ? { localScore: true } : {}), volume: Math.round(bgmVolume * 100) / 100 } } : {}),
      ...(bgmTracks.length ? { bgmTracks } : {}),
      ...(bgmEnvelopes.length ? { bgmEnvelopes } : {}),
      ...(sfxTracks.length ? { sfxTracks } : {}),
      ...(activeCutPlan?.psychoCues?.length ? { psychoCues: activeCutPlan.psychoCues } : {}),
      ...(activeCutPlan ? { cutPlanDigest: hash(activeCutPlan).slice(0, 16) } : {}),
      ...(deliveryResolution !== '720p' ? { deliveryResolution } : {}),
      episode, mode, storyboardRevision: board.revision,
      format: formatFor(mode, pd.aspectRatio ?? 'portrait', deliveryResolution),
      shots: rows
    };
    // With no subtitle source, none/soft/burn produce the same files. Keep the
    // requested mode in the manifest, but use the original soft-SRT cache key.
    // The delivery runner derives this key again without the caller's overrides.
    let renderKey = manifest;
    if (mode === 'final' && manifest.subtitleMode &&
        !rows.some(row => row.line || row.cues?.length || row.alignedCues?.length)) {
      const { subtitleMode: unusedMode, burnFallbackToSoft: unusedFallback, ...withoutSubtitles } = manifest;
      renderKey = withoutSubtitles;
    }
    return { manifest, digest: hash(renderKey), warnings, cutPlan: activeCutPlan };
  }

  // Segment cache key: the exact inputs of one normalized shot.
  const segmentKey = (row, format, {
    voiceMix = 'replace',
    aspectFit = 'pad',
    animaticMotion = false,
    animaticSlate = false,
    scratchVoiceKey = null,
    audioFadeSec = 0,
    colorGradePreset = 'none',
    grainStrength = 0,
    vignette = false,
    colorMatch = null,
    preferHardware = false
  } = {}) => hash([
    COMPOSE_KIT, row.source.digest ?? row.source.kind, row.source.kind, row.source.duration ?? null,
    row.voice?.digest ?? null, scratchVoiceKey, row.limit, format,
    ...(row.timelineClip ? ['timelineClip'] : []),
    ...(row.start ? ['start', row.start] : []),
    ...(row.keepSegments?.length ? ['keeps', row.keepSegments] : []),
    ...(row.speed ? ['speed', row.speed] : []),
    ...(row.voiceOffset ? [row.voiceOffset] : []),
    ...(row.voiceFilter && row.voiceFilter !== 'none' ? ['vfilter', row.voiceFilter] : []),
    ...(row.audioPan ? ['pan', row.audioPan] : []),
    ...(voiceMix !== 'replace' ? [voiceMix] : []),
    ...(aspectFit !== 'pad' ? [aspectFit] : []),
    ...(animaticMotion && (row.source.kind === 'image' || (animaticSlate && row.slateMeta)) ? ['animatic', row.camera ?? '', row.framing ?? ''] : []),
    ...(animaticSlate && row.source.kind === 'color' && row.slateMeta ? ['slate', row.slateMeta] : []),
    ...(audioFadeSec > 0 ? ['afade', audioFadeSec] : []),
    ...(colorGradePreset !== 'none' ? ['grade', colorGradePreset] : []),
    ...(grainStrength > 0 ? ['grain', grainStrength] : []),
    ...(vignette ? ['vignette'] : []),
    ...(colorMatch?.needed ? ['cm', colorMatch] : []),
    ...(row.motionOverlay ? ['movl', row.motionOverlay.digest, row.motionOverlay.start ?? 0] : []),
    ...(preferHardware ? ['hw'] : [])
  ]).slice(0, 32);

  async function runRender(project, render, controller) {
    const { manifest } = render;
    const format = manifest.format;
    const cache = path.join(project.root, '.openbacklot/cache/render');
    const progress = { total: manifest.shots.length, done: 0, reused: 0, shots: [] };
    let step = 'check_tools';
    const at = async next => { step = next; project.media.updateRender(render.id, { step: next, progress }); await hooks.beforeStep?.(next, render); };
    try {
      await at('check_tools');
      const localTools = locate({ refresh: true });
      const missingTools = ['ffmpeg', 'ffprobe'].filter(name => !localTools[name]);
      if (missingTools.length) throw new MediaError('TOOL_MISSING',
        `本机找不到 ${missingTools.join(' 和 ')}。请让 OB 重新扫描本机媒体工具，仍缺少时可授权自动配置。就绪后用原素材重新合成。`,
        { step, missingTools });
      await at('check_space');
      const inputBytes = manifest.shots.reduce((n, r) => n + [r.source.mediaId, r.voice?.mediaId, r.motionOverlay?.mediaId].filter(Boolean)
        .reduce((m, id) => m + (project.media.getMedia(id).size ?? 0), 0), 0);
      const needed = Math.round(inputBytes * 2.5) + 30 * 1024 * 1024;
      const avail = free(project.root);
      if (avail != null && avail < needed) {
        throw new MediaError('DISK_FULL', `作品所在磁盘剩余 ${(avail / 1024 ** 2).toFixed(0)} MB，合成约需 ${(needed / 1024 ** 2).toFixed(0)} MB。清理空间后重新合成，已完成的镜头不会重做`, { step: 'check_space', free: avail, needed });
      }
      fs.mkdirSync(cache, { recursive: true });
      const voiceMix = manifest.voiceMix ?? 'replace';
      const aspectFit = manifest.aspectFit ?? 'pad';
      const animaticMotion = Boolean(manifest.animaticMotion);
      const animaticSlate = Boolean(manifest.animaticSlate);
      const animaticScratchVoice = Boolean(manifest.animaticScratchVoice);
      const slateCacheDir = path.join(project.root, '.openbacklot/cache/animatic-slate');
      const scratchVoiceCacheDir = path.join(project.root, '.openbacklot/cache/animatic-voice');
      const pdVoice = project.policy?.('planDefaults') ?? {};
      let slateShots = 0;
      let scratchVoiceShots = 0;
      const animaticMoves = {};
      const comicTiming = [];
      const subtitleMode = manifest.subtitleMode ?? 'soft_srt';
      const preferHardware = manifest.mode !== 'final' && manifest.hardwareAccel !== false;
      const hasTransitions = manifest.shots.some((s, i) => i > 0 && s.transitionIn && s.transitionIn.type && s.transitionIn.type !== 'none');
      const willBurnIn = subtitleMode === 'burn_in' && manifest.shots.some(s => s.line || s.cues?.length || s.alignedCues?.length);
      const hasPerShotColorScript = manifest.shots.some(s => s.colorGradePreset && s.colorGradePreset !== 'none');
      // Single-pass optimization: when neither transitions nor burn-in need full-video re-encode,
      // OR when per-stage Pixar Color Script grading varies by shot, apply grade directly inside renderShot!
      const gradeInShot = hasPerShotColorScript || (!hasTransitions && !willBurnIn && (
        (manifest.colorGradePreset && manifest.colorGradePreset !== 'none')
        || Number(manifest.grainStrength) > 0
        || Boolean(manifest.vignette)
      ));

      // ── Optional pre-analysis: Auto-Trim, Shot-to-Shot Color Match, ASR/VAD Subtitle Alignment ──
      const effectiveRows = manifest.shots.map(r => ({ ...r }));
      const colorMatches = new Array(effectiveRows.length).fill(null);
      let autoTrimmedShots = 0;
      let colorMatchedShots = 0;
      let alignedSubtitleShots = 0;

      if (manifest.colorMatch) {
        const sceneAnchors = new Map();
        for (let i = 0; i < effectiveRows.length; i++) {
          const row = effectiveRows[i];
          if (row.source.kind !== 'video' || row.colorMatch === false) continue;
          const sceneKey = row.scene || '__default__';
          const srcFile = project.media.mediaPath(row.source.mediaId);
          const cpCache = path.join(cache, `cp-${row.source.digest ?? row.source.mediaId}.json`);
          let profile = null;
          if (fs.existsSync(cpCache)) { try { profile = JSON.parse(fs.readFileSync(cpCache, 'utf8')); } catch {} }
          if (!profile) {
            profile = await measureShotColorProfile(srcFile, { signal: controller.signal, step: 'color_profile' });
            if (profile) try { fs.writeFileSync(cpCache, JSON.stringify(profile)); } catch {}
          }
          if (!profile) continue;
          if (!sceneAnchors.has(sceneKey)) {
            sceneAnchors.set(sceneKey, profile);
          } else {
            const match = computeColorMatch(sceneAnchors.get(sceneKey), profile);
            if (match.needed) {
              colorMatches[i] = match;
              colorMatchedShots++;
            }
          }
        }
      }

      if (manifest.autoTrim || manifest.alignSubtitles) {
        for (let i = 0; i < effectiveRows.length; i++) {
          const row = effectiveRows[i];
          let speechRanges = null;
          if (manifest.alignSubtitles && row.line?.trim() && !row.cues?.length && !row.alignedCues?.length) {
            const audioFile = row.voice ? project.media.mediaPath(row.voice.mediaId)
              : (row.source.kind === 'video' ? project.media.mediaPath(row.source.mediaId) : null);
            if (audioFile) {
              const aligned = await alignDialogueToAudio({
                file: audioFile,
                line: row.line,
                offset: row.voiceOffset ?? 0,
                asrRunner: hooks.asrRunner ?? null,
                signal: controller.signal,
                step: 'asr_align'
              });
              if (aligned?.cues?.length) {
                row.alignedCues = row.timelineClip ? aligned.cues.map(c => ({
                  ...c,
                  start: Math.max(0, c.start - row.start) / (row.speed || 1),
                  end: Math.min(row.limit, c.end - row.start) / (row.speed || 1)
                })).filter(c => c.end > c.start) : aligned.cues;
                if (row.timelineClip && !row.alignedCues.length) row.line = '';
                speechRanges = aligned.speechRanges;
                alignedSubtitleShots++;
              }
            }
          }
          if (manifest.autoTrim && row.source.kind === 'video' && !row.timelineClip && !row.keepSegments?.length && !row.start && !row.cues?.length) {
            const srcFile = project.media.mediaPath(row.source.mediaId);
            const mCache = path.join(cache, `ms-${row.source.digest ?? row.source.mediaId}.json`);
            let report = null;
            if (fs.existsSync(mCache)) { try { report = JSON.parse(fs.readFileSync(mCache, 'utf8')); } catch {} }
            if (!report) {
              report = await measure(srcFile, { signal: controller.signal, step: 'measure' });
              try { fs.writeFileSync(mCache, JSON.stringify(report)); } catch {}
            }
            const trim = computeAutoTrim(report, {
              hasLine: Boolean(row.line?.trim()),
              targetDuration: row.limit,
              speechRanges
            });
            if (trim.trimmed) {
              row.start = trim.start;
              row.limit = trim.limit;
              autoTrimmedShots++;
              // Shift alignedCues relative to new trimmed head
              if (Array.isArray(row.alignedCues) && trim.start > 0 && !row.voice) {
                row.alignedCues = row.alignedCues
                  .map(c => ({ ...c, start: Math.max(0, Number((c.start - trim.start).toFixed(3))), end: Math.max(0.08, Number((c.end - trim.start).toFixed(3))) }))
                  .filter(c => c.end > c.start);
              }
            }
          }
        }
      }

      // ── Render shots (sequential when test hooks.beforeStep is active, concurrent pool otherwise) ──
      const segments = new Array(effectiveRows.length);
      const durations = new Array(effectiveRows.length);
      const shotProgress = new Array(effectiveRows.length);
      const hasComplexAudio = Boolean(
        manifest.audioCrossfadeMs > 0
        || manifest.roomTone
        || manifest.sfxTracks?.length
        || manifest.bgmTracks?.length
        || manifest.bgmEnvelopes?.length
        || effectiveRows.some(r => r.audioLead > 0 || r.audioTail > 0 || r.sfxCues?.length)
      );
      const shotEdgeFade = (!hasComplexAudio && !hasTransitions && manifest.audioCrossfadeMs > 0)
        ? manifest.audioCrossfadeMs / 1000
        : 0;

      const inFlight = new Map();
      const renderOne = async i => {
        const row = effectiveRows[i];
        await at('shot:' + row.seq);
        const shotColorGrade = gradeInShot ? (row.colorGradePreset ?? manifest.colorGradePreset ?? 'none') : 'none';
        const shotGrain = gradeInShot ? (manifest.grainStrength ?? 0) : 0;
        const shotVignette = gradeInShot ? Boolean(manifest.vignette) : false;
        const cm = colorMatches[i];
        let scratchVoiceFile = null;
        if (!row.voice && animaticScratchVoice && row.source.kind !== 'video' && row.line?.trim()) {
          const sv = await synthesizeScratchVoice({
            text: row.line,
            speaker: row.speaker ?? '',
            voiceCast: pdVoice.voiceCast ?? {},
            defaultVoice: pdVoice.voiceName ?? null,
            cacheDir: scratchVoiceCacheDir, offlineOnly: Boolean(manifest.motionComic),
            signal: controller.signal
          });
          if (sv.ok && sv.file) {
            scratchVoiceFile = sv.file;
            scratchVoiceShots++;
          }
        }
        const key = (manifest.motionComic ? 'comic-' : '') + segmentKey(row, format, {
          voiceMix, aspectFit, animaticMotion, animaticSlate,
          scratchVoiceKey: scratchVoiceFile ? path.basename(scratchVoiceFile) : null,
          audioFadeSec: shotEdgeFade,
          colorGradePreset: shotColorGrade, grainStrength: shotGrain, vignette: shotVignette,
          colorMatch: cm, preferHardware
        });
        const file = path.join(cache, key + '.mp4'), meta = path.join(cache, key + '.json');
        let info = null;
        if (inFlight.has(key)) {
          info = await inFlight.get(key);
          progress.reused++;
        } else {
          if (fs.existsSync(file) && fs.existsSync(meta)) { try { info = JSON.parse(fs.readFileSync(meta, 'utf8')); progress.reused++; } catch {} }
          if (!info) {
            const p = (async () => {
              let source;
              let usedSlate = false;
              if (row.source.kind === 'color' && animaticSlate && row.slateMeta) {
                const slate = await renderSlateCardImage({
                  shot: row.slateMeta,
                  format,
                  cacheDir: slateCacheDir,
                  signal: controller.signal,
                  step: 'shot:' + row.seq
                });
                source = { kind: 'image', file: slate.file, duration: row.source.duration };
                usedSlate = true;
              } else if (row.source.kind === 'color') {
                source = { kind: 'color', duration: row.source.duration };
              } else {
                source = { kind: row.source.kind, file: project.media.mediaPath(row.source.mediaId), duration: row.source.duration };
              }
              const rendered = await renderShot({
                source,
                voice: row.voice ? project.media.mediaPath(row.voice.mediaId) : scratchVoiceFile,
                voiceOffset: row.voiceOffset ?? 0,
                timelineClip: Boolean(row.timelineClip),
                voiceMix,
                voiceFilter: row.voiceFilter ?? 'none',
                audioPan: row.audioPan ?? 0,
                aspectFit,
                animaticMotion,
                animaticCamera: row.camera ?? '',
                animaticFraming: row.framing ?? '',
                limit: row.limit,
                start: row.start ?? 0,
                keepSegments: row.keepSegments ?? null,
                speed: row.speed ?? 1,
                audioFadeSec: shotEdgeFade,
                colorGradePreset: shotColorGrade,
                grainStrength: shotGrain,
                vignette: shotVignette,
                colorMatch: cm,
                motionOverlay: row.motionOverlay ? { file: project.media.mediaPath(row.motionOverlay.mediaId), start: row.motionOverlay.start ?? 0 } : null,
                preferHardware,
                format,
                output: file,
                signal: controller.signal,
                step: 'shot:' + row.seq
              });
              const outMeta = { ...rendered, ...(usedSlate ? { slateCard: true } : {}), ...(scratchVoiceFile ? { scratchVoice: true } : {}) };
              fs.writeFileSync(meta, JSON.stringify(outMeta));
              return outMeta;
            })();
            inFlight.set(key, p);
            try { info = await p; } finally { inFlight.delete(key); }
          }
        }
        if (manifest.motionComic && row.line?.trim()) {
          comicTiming[i] = speechTiming({ seq: row.seq, duration: manifest.motionComic.refs[i].duration },
            info.voiceSeconds, row.voice ? 'voice' : 'scratch', row.voiceOffset ?? 0);
        }
        if (info?.slateCard) slateShots++;
        if (info?.animaticMove) animaticMoves[row.seq] = info.animaticMove;
        segments[i] = file;
        durations[i] = info.duration;
        progress.done++;
        shotProgress[i] = {
          seq: row.seq,
          duration: info.duration,
          silent: info.silent,
          held: info.held,
          ...(info.stretched ? { stretched: info.stretched } : {}),
          ...(info.heldFrozen ? { heldFrozen: info.heldFrozen } : {}),
          ...(info.colorMatched ? { colorMatched: true } : {}),
          ...(info.multiSegmentCount ? { multiSegmentCount: info.multiSegmentCount } : {}),
          ...(info.speed ? { speed: info.speed } : {})
        };
      };

      const concurrency = hooks.beforeStep ? 1 : Math.min(3, Math.max(1, effectiveRows.length));
      if (concurrency <= 1) {
        for (let i = 0; i < effectiveRows.length; i++) await renderOne(i);
      } else {
        let nextIdx = 0;
        const worker = async () => {
          while (nextIdx < effectiveRows.length) {
            if (controller.signal.aborted) throw new MediaError('INTERRUPTED', '合成已中断', { step });
            const i = nextIdx++;
            await renderOne(i);
          }
        };
        await Promise.all(Array.from({ length: concurrency }, () => worker()));
      }
      progress.shots = shotProgress;

      // Compute exact timeline starts accounting for transitions so subtitles & per-shot SFX align!
      const transitionOverlaps = effectiveRows.map((r, i) => (i > 0 && r.transitionIn?.duration ? Number(r.transitionIn.duration) : 0));
      const jlPreview = buildJlCutPlan(effectiveRows, durations, transitionOverlaps);
      const startTimes = jlPreview.map(p => p.videoStart);

      await at('subtitles');
      const srt = subtitleMode === 'none' ? '' : buildSrt(effectiveRows, durations, { startTimes });
      const staging = path.join(project.root, '.openbacklot/staging', 'render-' + render.id);
      fs.mkdirSync(staging, { recursive: true });
      let sheets = null;
      if (manifest.motionComic) {
        const sheetTemp = path.join(staging, 'comic-frames');
        try {
          sheets = await comicSheets({ shots: effectiveRows, segments, staging: sheetTemp, cache,
            digest: render.digest, signal: controller.signal });
        } finally {
          fs.rmSync(sheetTemp, { recursive: true, force: true });
        }
      }
      const srtFile = path.join(staging, 'subs.srt');
      if (srt.trim()) fs.writeFileSync(srtFile, srt);

      // Build dynamic word-highlighted ASS if burn_in + aligned cues exist
      let assFile = null;
      if (subtitleMode === 'burn_in' && alignedSubtitleShots > 0) {
        const flatCues = [];
        effectiveRows.forEach((r, i) => {
          const st = startTimes[i] ?? 0;
          for (const c of r.alignedCues ?? []) {
            flatCues.push({
              start: st + c.start,
              end: st + c.end,
              text: c.text,
              words: (c.words ?? []).map(w => ({ ...w, start: st + w.start, end: st + w.end }))
            });
          }
        });
        if (flatCues.length) {
          assFile = path.join(staging, 'subs.ass');
          fs.writeFileSync(assFile, buildDynamicAss(flatCues, { width: format.width, height: format.height, layout: subtitleCraft(flatCues,format,manifest.channelProfile) }));
        }
      }

      // Collect global + per-shot SFX tracks with resolved timeline timestamps
      const allSfxTracks = [...(manifest.sfxTracks ?? [])], explicitFoley = [];
      effectiveRows.forEach((r, i) => {
        const baseT = startTimes[i] ?? 0;
        for (const sc of r.sfxCues ?? []) {
          if (sc.kind === 'foley_footsteps') {
            explicitFoley.push({ kind: sc.kind, at: Math.max(0, Number((baseT + sc.offset).toFixed(3))),
              duration: sc.duration ?? 0.88, volume: sc.volume, seq: r.seq });
            continue;
          }
          allSfxTracks.push({
            file: sc.file,
            at: Number((baseT + (Number(sc.offset) || 0)).toFixed(3)),
            volume: sc.volume ?? 0.65,
            ...(sc.duration != null ? { duration: sc.duration } : {}),
            ...(sc.label ? { label: sc.label } : {})
          });
        }
      });

      await at('concat');
      const finalOut = path.join(staging, 'out.mp4');
      const shotsForMaster = effectiveRows.map((r, i) => ({
        ...r,
        silent: shotProgress[i]?.silent ?? false
      }));
      const autoFoleyCues = (manifest.autoMix && !(manifest.psychoCues?.length))
        ? inferAutoFoleyPsychoCues(effectiveRows, startTimes, durations)
        : [];
      const mergedPsychoCues = [...explicitFoley, ...(manifest.psychoCues ?? []), ...autoFoleyCues];
      const loudnormLra = manifest.loudnormLra ?? 11;
      const masterStats = await composeEpisodeMaster({
        segments,
        durations,
        shots: shotsForMaster,
        format,
        output: finalOut,
        srt: subtitleMode === 'soft_srt' && srt.trim() ? srtFile : null,
        burnSrt: subtitleMode === 'burn_in' && srt.trim() ? srtFile : null,
        burnAss: assFile,
        deliveryProfile: manifest.channelProfile,
        burnFallbackToSoft: Boolean(manifest.burnFallbackToSoft),
        // Identical pixels may represent a draft or an adopted take. Keep their
        // provenance distinct when the media store deduplicates by file hash.
        manifestDigest: manifest.planId || manifest.mode === 'preview' ? render.digest : null,
        audioCrossfadeMs: manifest.audioCrossfadeMs ?? 0,
        roomTone: manifest.roomTone ?? null,
        sfxTracks: allSfxTracks,
        psychoCues: mergedPsychoCues,
        sampleDir: resolveProjectSampleDir(project.root),
        autoMix: manifest.autoMix === true,
        bgm: manifest.bgm?.file ?? null,
        localScore: manifest.bgm?.localScore === true,
        bgmVolume: manifest.bgm?.volume ?? 0.16,
        bgmEnvelopes: manifest.bgmEnvelopes ?? [],
        bgmTracks: manifest.bgmTracks ?? [],
        loudnorm: Boolean(manifest.loudnorm),
        loudnormTargetI: manifest.loudnormTargetI ?? -16,
        loudnormTargetTp: manifest.loudnormTargetTp ?? -1.5,
        loudnormLra,
        locale: manifest.locale ?? 'zh-CN',
        aiDisclosure: manifest.aiDisclosure ?? null,
        colorGradePreset: manifest.colorGradePreset ?? 'none',
        grainStrength: manifest.grainStrength ?? 0,
        vignette: Boolean(manifest.vignette),
        alreadyGraded: gradeInShot,
        preferHardware,
        signal: controller.signal,
        step: 'concat',
        subtitleRenderer: hooks.subtitleRenderer ?? null
      });

      await at('register');
      const finalStarts = masterStats.timelineStarts ?? startTimes;
      const timeline = effectiveRows.map((r, i) => {
        const st = finalStarts[i] ?? 0;
        const en = Number((st + durations[i]).toFixed(3));
        return {
          seq: r.seq, id: r.id, start: st, end: en, take: r.source, voice: r.voice,
          ...(subtitleMode !== 'none' && srt && st === startTimes[i] && captionEvidence(r, st, durations[i])),
          ...(r.timelineClip && r.keepSegments?.length ? { keepSegments: r.keepSegments, speed: r.speed ?? 1 }
            : r.timelineClip ? { sourceStart: r.start ?? 0, sourceEnd: (r.start ?? 0) + (r.limit ?? durations[i] * (r.speed ?? 1)), speed: r.speed ?? 1 }
            // Whole-shot rows still trim (usable ranges, auto-trim, in/out). Record what was used so evidence on the source can be traced into this cut.
            : r.source.kind === 'video' ? { sourceRanges: r.keepSegments?.length ? r.keepSegments.map(s => ({ start: s.start, end: s.end }))
              : [{ start: r.start ?? 0, end: Number(((r.start ?? 0) + durations[i] * (r.speed ?? 1)).toFixed(3)) }], ...(r.speed && r.speed !== 1 ? { speed: r.speed } : {}) } : {}),
          ...(manifest.planId ? { videoBasis: r.videoBasis, voiceBasis: r.voiceBasis } : {}),
          silent: shotProgress[i].silent,
          ...(r.audioLead ? { audioLead: r.audioLead } : {}),
          ...(r.audioTail ? { audioTail: r.audioTail } : {}),
          ...(r.transitionIn ? { transitionIn: r.transitionIn } : {})
        };
      });
      const totalDur = masterStats.duration ?? (timeline.at(-1)?.end ?? 0);
      const seams = manifest.roomTone ? [] : analyzeAudioSeams(timeline, [], voiceMix);
      const added = project.media.addMedia(episodeSlot(manifest.episode, manifest.mode), fs.readFileSync(finalOut), {
        kind: 'video', ext: 'mp4', mime: 'video/mp4',
        source: 'render', actor: render.actor,
        inputs: {
          manifestDigest: render.digest,
          ...(manifest.motionComic ? { motionComic: { ...manifest.motionComic, sheets, timing: comicTiming.filter(Boolean) } } : {}),
          ...(manifest.planId ? { planId: manifest.planId } : {}),
          ...(voiceMix !== 'replace' ? { voiceMix } : {}),
          ...(subtitleMode !== 'soft_srt' ? { subtitleMode } : {}),
          ...(aspectFit !== 'pad' ? { aspectFit } : {}),
          ...(masterStats.loudnormApplied ? { loudnorm: true } : {}),
          ...(masterStats.loudnormMode && masterStats.loudnormMode !== 'off' ? { loudnormMode: masterStats.loudnormMode } : {}),
          ...(manifest.channelProfile ? { channelProfile: manifest.channelProfile } : {}),
          ...(manifest.locale ? { locale: manifest.locale } : {}),
          ...(masterStats.aiMetadataApplied ? { aiMetadataApplied: true } : {}),
          ...(masterStats.colorGradeApplied && masterStats.colorGradeApplied !== 'none' ? { colorGradePreset: masterStats.colorGradeApplied } : {}),
          ...(masterStats.grainStrength ? { grainStrength: masterStats.grainStrength } : {}),
          ...(masterStats.vignetteApplied ? { vignette: true } : {}),
          ...(manifest.animaticMotion ? { animaticMotion: true } : {}),
          ...(manifest.animatic || manifest.animaticMotion || manifest.animaticSlate ? {
            animatic: {
              motion: Boolean(manifest.animaticMotion),
              slateShots,
              scratchVoiceShots,
              cameraMoves: animaticMoves
            }
          } : {}),
          ...(manifest.bgm ? { bgm: { name: manifest.bgm.name, digest: manifest.bgm.digest, volume: manifest.bgm.volume } } : {}),
          ...(masterStats.bgmTrackCount > 1 ? { bgmTrackCount: masterStats.bgmTrackCount } : {}),
          ...(masterStats.subtitleCraft && { subtitleCraft: masterStats.subtitleCraft }),
          ...(masterStats.burnedSubtitles ? { burnedSubtitles: masterStats.burnedSubtitles } : {}),
          ...(masterStats.jlCutApplied ? { jlCutCount: masterStats.jlCutCount } : {}),
          ...(masterStats.transitionsApplied ? { transitionsApplied: masterStats.transitionsApplied } : {}),
          ...(masterStats.roomToneApplied && masterStats.roomToneApplied !== 'none' ? { roomTone: masterStats.roomToneApplied } : {}),
          ...(masterStats.autoMix ? { autoMix: masterStats.autoMix } : {}),
          ...(masterStats.psychoCuesApplied ? { psychoCuesApplied: masterStats.psychoCuesApplied } : {}),
          ...(masterStats.sfxApplied ? { sfxApplied: masterStats.sfxApplied } : {}),
          ...(autoTrimmedShots ? { autoTrimmedShots } : {}),
          ...(colorMatchedShots ? { colorMatchedShots } : {}),
          ...(alignedSubtitleShots ? { alignedSubtitleShots } : {}),
          ...(manifest.cutPlanDigest ? { cutPlanDigest: manifest.cutPlanDigest } : {}),
          ...(seams.length ? { audioWarnings: seams.map(s => s.reason) } : {}),
          storyboardRevision: manifest.storyboardRevision,
          mode: manifest.mode,
          duration: totalDur,
          timeline,
          encoder: encoderName(),
          subtitles: Boolean(srt.trim()),
          render: render.id
        },
        sidecar: srt.trim() ? { ext: 'srt', bytes: Buffer.from(srt, 'utf8') } : null
      });
      fs.rmSync(staging, { recursive: true, force: true });
      return project.media.updateRender(render.id, { state: 'done', step: 'register', progress, media: added.id, error: null });
    } catch (error) {
      const e = asProject(error, step);
      const state = e.code === 'INTERRUPTED' ? 'interrupted' : 'failed';
      return project.media.updateRender(render.id, { state, progress, error: { code: e.code, message: e.message, step: e.details?.step ?? step, stepLabel: stepLabel(e.details?.step ?? step), ...(e.details?.missingTools && { missingTools: e.details.missingTools }), ...(e.details?.missing ? { missing: e.details.missing } : {}) } });
    } finally { jobs.delete(render.id); }
  }

  // How my past verdicts on shot videos compared with the user's, so this review is judged against what the user accepts.
  function reviewCalibration(project, m) {
    try {
      if (parseSlot(m.slot).scope !== 'shot' || m.kind !== 'video') return null;
      const cal = calibrate(project.media.calibrationLog('shot/'));
      if (!cal.pairs || (!cal.strict && !cal.lenient)) return null;
      return { calibration: { pairs: cal.pairs, agreed: cal.agreed, strict: cal.strict, lenient: cal.lenient,
        ...(cal.lenientItems.length && { askUserInsteadOfRetake: cal.lenientItems }),
        ...(cal.lenientNotes.length && { userRejectedDespitePass: cal.lenientNotes }),
        ...(cal.strictThemes?.length && { strictThemes: cal.strictThemes }),
        ...(cal.implicitPreferences?.length && { implicitPreferences: cal.implicitPreferences }),
        summary: cal.summary } };
    } catch { return null; }
  }
  function renderView(project, r) {
    if (!r) return null;
    return { ...r, manifest: undefined, label: MODE_LABEL[r.mode], stepLabel: stepLabel(r.step),
      shots: r.manifest.shots.length, media: r.media ? project.media.getMedia(r.media) : null };
  }

  async function waitFor(project, renderId, seconds) {
    const job = jobs.get(renderId);
    if (job && seconds > 0) {
      let timer;
      await Promise.race([job.promise, new Promise(r => { timer = setTimeout(r, seconds * 1000); })]);
      clearTimeout(timer);
    }
    return renderView(project, project.media.getRender(renderId));
  }

  // ── 审片 ──
  const ASPECT_MAP = { portrait: '9:16', landscape: '16:9', cinema_21_9: '21:9', square: '1:1' };
  const aspectForProject = project => ASPECT_MAP[project.policy?.('planDefaults')?.aspectRatio] ?? '9:16';
  function directorVisualSpec(project, characterNames = null) {
    try {
      const id = project.view?.(contentTarget('director'))?.accepted;
      if (!id) return null;
      const d = JSON.parse(project.read(id).bytes.toString('utf8'));
      if (!d || typeof d !== 'object') return null;
      const chars = Array.isArray(d.character_direction) ? d.character_direction : [];
      const wanted = Array.isArray(characterNames) && characterNames.length ? new Set(characterNames) : null;
      const matchedChars = (wanted ? chars.filter(c => wanted.has(c.name)) : chars).map(c => ({
        name: c.name,
        stance: c.stance,
        ...(c.role_arc ? { roleArc: c.role_arc } : {}),
        ...(c.visual_bias ? { visualBias: c.visual_bias } : {}),
        ...(Array.isArray(c.forbidden_acting) && c.forbidden_acting.length ? { forbiddenActing: c.forbidden_acting } : {}),
        ...(Array.isArray(c.signature_business) && c.signature_business.length ? { signatureBusiness: c.signature_business } : {})
      }));
      return {
        aspectRatio: d.format?.aspect_ratio ?? null,
        lightingStyle: d.lighting_and_color?.lighting_style ?? null,
        colorPalette: d.lighting_and_color?.color_palette ?? null,
        framingPhilosophy: d.cinematography?.framing_philosophy ?? null,
        forbiddenMoves: Array.isArray(d.cinematography?.forbidden_moves) ? d.cinematography.forbidden_moves : [],
        ...(matchedChars.length ? { characterDirection: matchedChars } : {}),
        brief: directorTreatmentBrief(d)
      };
    } catch { return null; }
  }

  function reviewContext(project, m) {
    const aspect = aspectForProject(project);
    const s = parseSlot(m.slot);
    if (s?.scope === 'shot' && s.use === 'video') {
      const board = storyboard(project, s.episode, m.inputs?.planId);
      const shot = board.shots.find(x => x.id === s.shotId);
      const batchDetail = shot ? batchView(shot) : null;
      const directorGuidelines = directorVisualSpec(project, shot?.characters ?? null);
      return { ...shotReviewContext(shot ?? {}, '', aspect), shot: shot ? { seq: shot.seq, id: shot.id, line: shot.line ?? '', duration: shot.duration ?? null } : null,
        ...(batchDetail ? { batchDetail } : {}),
        ...(directorGuidelines ? { directorGuidelines } : {}) };
    }
    const directorGuidelines = directorVisualSpec(project);
    if (s?.scope === 'episode') {
      let dialogue = false;
      try { dialogue = storyboard(project, s.episode, m.inputs?.planId).shots.some(x => x.line?.trim()); } catch {}
      return { kind: 'final', dialogue, aspect, ...(directorGuidelines ? { directorGuidelines } : {}) };
    }
    if (s?.scope === 'asset' || s?.use === 'first_frame' || s?.use === 'last_frame') return { kind: 'asset', ...(directorGuidelines ? { directorGuidelines } : {}) };
    return { kind: 'shot', dialogue: false, aspect, ...(directorGuidelines ? { directorGuidelines } : {}) };
  }
  async function measured(project, m) {
    const hit = project.media.measurement(m.digest, MEASURE_KIT);
    if (hit && (m.kind !== 'image' || hit.video?.fgBgLumaDelta !== undefined)
      && (m.kind !== 'video' || (hit.video?.temporal !== undefined && hit.video?.identity !== undefined && hit.video?.blackBars !== undefined))) return hit;
    try {
      const report = hit ?? await measure(abs(project, m), { step: 'measure' });
      if (m.kind === 'image') {
        const imgStats = await measureImage(abs(project, m), { step: 'measure_image' });
        report.video = { ...(report.video ?? {}), ...imgStats };
      } else if (m.kind === 'video' && report.video) {
        const videoFile = abs(project, m);
        if (report.video.temporal === undefined) {
          try {
            const temporal = await detectTemporalArtifacts(videoFile, { step: 'temporal_qc' });
            report.video = { ...report.video, temporal };
          } catch {
            report.video = { ...report.video, temporal: null };
          }
        }
        if (report.video.identity === undefined) {
          try {
            const idRes = await analyzeClipIdentity(videoFile, { duration: report.video.duration ?? report.duration ?? 0 });
            report.video = {
              ...report.video,
              identity: idRes.identity ? { ...idRes.identity, ...(idRes.issues?.length ? { issues: idRes.issues } : {}) } : null
            };
          } catch {
            report.video = { ...report.video, identity: null };
          }
        }
        if (report.video.blackBars === undefined) {
          try {
            const barRes = await analyzeClipBlackBars(videoFile, { width: report.video.width, height: report.video.height });
            report.video = { ...report.video, blackBars: barRes.blackBars ?? null };
          } catch {
            report.video = { ...report.video, blackBars: null };
          }
        }
        if (report.audio && report.audio.lipSync === undefined) {
          try {
            const size = report.video.width && report.video.height
              ? { width: report.video.width, height: report.video.height }
              : null;
            const lipRes = await analyzeClipLipSync(videoFile, { hasAudio: true, fixHint: 'localRepair', size });
            report.audio = {
              ...report.audio,
              lipSync: lipRes.lipSync ? { ...lipRes.lipSync, ...(lipRes.issues?.length ? { issues: lipRes.issues } : {}) } : null
            };
          } catch {
            report.audio = { ...report.audio, lipSync: null };
          }
        }
      }
      project.media.saveMeasurement(m.digest, MEASURE_KIT, report);
      return report;
    } catch (error) { throw asProject(error, 'measure'); }
  }
  const checklist = kind => kind === 'audio' ? { sound: { title: '台词、音色与清晰度', conclusions: ['pass','fail','unverified'], evidence: '记录本版音轨秒数' } } : kind === 'asset' ? { image: { title: IMAGE_RULES.title, conclusions: ['pass', 'fail', 'unverified'], evidence: '写明所见部位和对应设定' } } : Object.fromEntries(REVIEW_ITEMS.map(key => {
    const r = JUDGED_RULES[key];
    return [key, { title: r.title, look: r.look, failWhen: r.failWhen, evidence: r.evidence, conclusions: ['pass', 'fail', 'unverified', ...(['action', 'continuity', 'sound'].includes(key) ? ['not_applicable'] : [])] }];
  }));

  async function videoTail(project, m) {
    need(m.kind === 'video', '镜尾取证需要视频');
    const file = path.join(project.root, '.openbacklot/cache/frames', m.digest.slice(0, 24), 'last.png');
    let time = project.media.measurement(m.digest, 'last-video-frame-1')?.time;
    if (time == null || !fs.existsSync(file)) {
      const info = await probe(abs(project, m));
      time = await lastVideoFrame(abs(project, m), info.video?.duration ?? info.duration ?? 0, file);
      project.media.saveMeasurement(m.digest, 'last-video-frame-1', { time });
    }
    return { time, path: file, url: `/api/projects/${project.manifest.projectId}/media/${m.id}/frames/tail` };
  }

  function resolveMedia(project, input) {
    if (input.mediaId) return project.media.getMedia(input.mediaId);
    const episode = episodeOf(input);
    if (input.mode) { const m = accepted(project, episodeSlot(episode, input.mode)) ?? project.media.listSlot(episodeSlot(episode, input.mode)).versions.at(-1); if (!m) throw new ProjectError('NOT_FOUND', `第 ${episode} 集还没有${MODE_LABEL[input.mode]}`); return m; }
    const board = storyboard(project, episode, input.planId);
    const shot = board.shots.find(s => s.id === String(input.shot) || s.seq === Number(input.shot));
    if (!shot) throw new ProjectError('NOT_FOUND', '分镜里没有镜头 ' + input.shot);
    const list = project.media.listSlot(shotSlot(episode, shot.id, input.use ?? 'video'));
    const m = list.versions.find(v => v.id === list.accepted) ?? list.versions.at(-1);
    if (!m) throw new ProjectError('NOT_FOUND', `第 ${shot.seq} 镜还没有这类素材`);
    return m;
  }

  // Evidence must name where it was seen; a conclusion without it stays unverified, and so does the review.
  const SECONDS = /\d+(?:\.\d+)?\s*(?:秒|s\b|—|-|–)/;
  const TIME_VALUES = /(\d+(?:\.\d+)?)\s*(?:秒|s\b)/gi;
  function settle(kind, checks, findings, overrides, { duration = null, method = null, inheritedMethods = {}, denseFramesOk = false, transcriptCheck = null, expectedDialogue = '' } = {}) {
    const items = checklist(kind);
    const out = {}, reasons = [];
    for (const [key, rule] of Object.entries(items)) {
      const given = checks?.[key] ?? {};
      // Visual sampling and listening may take place in the same review.
      const soundMethod = key === 'sound' && ['frames','dense_frames','listening','playback','transcript'].includes(given.method)
        ? given.method : null;
      const checkMethod = Object.hasOwn(inheritedMethods, key) ? inheritedMethods[key] : soundMethod ?? method;
      let conclusion = rule.conclusions.includes(given.conclusion) ? given.conclusion : 'unverified';
      const evidence = typeof given.evidence === 'string' ? given.evidence.trim().slice(0, 2000) : '';
      if (conclusion === 'pass' || conclusion === 'fail') {
        if (!evidence) { reasons.push(`${rule.title}：没有写证据，按未核验处理`); conclusion = 'unverified'; }
        else if (kind !== 'asset' && !SECONDS.test(evidence)) { reasons.push(`${rule.title}：证据里没有本版素材的秒数，按未核验处理`); conclusion = 'unverified'; }
        else if (kind !== 'asset' && Number.isFinite(duration) && duration > 0) {
          const exceeded = [...evidence.matchAll(TIME_VALUES)].map(m => Number(m[1])).filter(t => Number.isFinite(t) && t > duration + 0.35);
          if (exceeded.length) {
            reasons.push(`${rule.title}：证据秒数 ${exceeded[0]}s 超出素材真实时长 ${duration.toFixed(2)}s，按未核验处理`);
            conclusion = 'unverified';
          }
        }
      }
      if (key === 'sound' && ['pass', 'fail'].includes(conclusion) && ['frames','dense_frames'].includes(checkMethod)) {
        reasons.push('仅抽帧无法核验声音，可用 listening 或可核对的 transcript 补证');
        conclusion = 'unverified';
      }
      if (conclusion === 'pass' && checkMethod === 'dense_frames' && key === 'pacing' && !denseFramesOk) {
        reasons.push('使用 method=dense_frames 须先通过 inspect_review_media 按 denseFrames=true 和 denseStart 分页取得整镜每秒 8 帧的不同原片画面，并逐页核验');
        conclusion = 'unverified';
      }
      if (conclusion === 'pass' && checkMethod === 'transcript' && key === 'sound' && expectedDialogue) {
        if (!transcriptCheck || !(transcriptCheck.agreement >= THRESHOLDS.transcriptAgreement)) {
          reasons.push(`使用 method=transcript 须先调用 inspect_review_media(transcribe=true) 且转写吻合度 >= ${THRESHOLDS.transcriptAgreement}`);
          conclusion = 'unverified';
        }
      }
      if (conclusion === 'not_applicable' && !evidence) { reasons.push(`${rule.title}：标为不适用须写依据，按未核验处理`); conclusion = 'unverified'; }
      if (conclusion === 'unverified' && !given.conclusion) reasons.push(`${rule.title}：没有结论`);
      out[key] = { conclusion, evidence, ...(checkMethod && { method: checkMethod }) };
    }
    const blockers = findings.filter(f => f.level === 'block');
    const waived = {};
    for (const f of blockers) {
      const why = overrides?.[f.id];
      if (typeof why === 'string' && why.trim().length >= 10) waived[f.id] = why.trim().slice(0, 300);
      else reasons.push(`初检阻断 ${f.id} ${f.title}：${f.detail}（属于剧本要求时在 machineOverrides 写不少于 10 个字的依据）`);
    }
    const values = Object.values(out).map(c => c.conclusion);
    const outcome = values.includes('fail') ? 'fail'
      : values.every(v => v === 'pass' || v === 'not_applicable') && Object.keys(waived).length === blockers.length ? 'pass' : 'pending';
    return { checks: out, overrides: Object.keys(waived).length ? waived : null, outcome, reasons };
  }

  function collectEpisodeDegradedMap(project, episode) {
    const byShot = new Map();
    const plans = (project.plans?.plans?.() ?? []).filter(p => p.spec?.episode === episode && Array.isArray(p.spec?.degradedShots));
    for (const p of plans) {
      for (const d of p.spec.degradedShots) {
        if (d?.shotId) byShot.set(d.shotId, d);
      }
    }
    return byShot;
  }

  function summarizeShotTrafficLight(project, episode) {
    let board = null;
    try { board = storyboard(project, episode); } catch { board = null; }
    const shots = board?.shots ?? [];
    if (!shots.length) return null;
    const degradedMap = collectEpisodeDegradedMap(project, episode);
    const IN_FLIGHT_FAIL = new Set(['unknown', 'failed']);
    const yellowShots = [];
    const redShots = [];
    const degradedShots = [];
    let greenCount = 0;
    for (let i = 0; i < shots.length; i++) {
      const shot = shots[i];
      const seq = shot.seq ?? (i + 1);
      const slot = shotSlot(episode, shot.id, 'video');
      const list = project.media.listSlot(slot);
      const acceptedVer = list.accepted ? list.versions.find(v => v.id === list.accepted) : null;
      const latestVer = list.versions.at(-1) ?? null;
      const gens = project.media.generationsForSlot?.(slot) ?? [];
      const latestGen = gens.at(-1) ?? null;
      if (acceptedVer) {
        const rev = project.media.reviewsFor([acceptedVer.id]).at(-1) ?? null;
        const stale = board.revision && acceptedVer.inputs?.storyboardRevision && acceptedVer.inputs.storyboardRevision !== board.revision;
        const planDegraded = degradedMap.get(shot.id);
        const isFallback = acceptedVer.decision?.actor === 'agent:one-click-fallback'
          || (planDegraded && planDegraded.mediaId === acceptedVer.id);
        if (stale) {
          yellowShots.push({ seq, shotId: shot.id, mediaId: acceptedVer.id, status: 'yellow', reason: '分镜已更新，建议确认是否重拍' });
        } else if (isFallback) {
          const failedItems = Object.entries(rev?.checks ?? {}).filter(([, c]) => c?.conclusion === 'fail').map(([k]) => k);
          const fallbackReason = planDegraded?.reason ?? 'limit_exhausted';
          const detailReason = `超限择优兜底（${fallbackReason}，第 ${acceptedVer.number} 版${failedItems.length ? `，未通过：${failedItems.join('、')}` : (rev?.note ? `，${rev.note}` : '')}）`;
          const entry = {
            seq, shotId: shot.id, mediaId: acceptedVer.id, number: acceptedVer.number,
            status: 'yellow', degraded: true, fallbackReason,
            ...(planDegraded?.score != null ? { score: planDegraded.score } : {}),
            ...(failedItems.length ? { failedItems } : {}),
            reason: detailReason
          };
          yellowShots.push(entry);
          degradedShots.push(entry);
        } else if (rev?.outcome === 'fail') {
          yellowShots.push({ seq, shotId: shot.id, mediaId: acceptedVer.id, status: 'yellow', reason: rev.note || '审片有待复核项' });
        } else {
          greenCount++;
        }
        continue;
      }
      if (latestVer) {
        const rev = project.media.reviewsFor([latestVer.id]).at(-1) ?? null;
        const reason = rev?.outcome === 'fail'
          ? (rev.note || '审片未通过，建议复核或重拍')
          : (latestVer.state === 'candidate' ? '已有候选待确认' : '待重新拍摄');
        yellowShots.push({ seq, shotId: shot.id, mediaId: latestVer.id, status: 'yellow', reason });
        continue;
      }
      if (latestGen && IN_FLIGHT_FAIL.has(latestGen.state)) {
        const reason = latestGen.state === 'unknown' ? '结果待核对' : '生成失败待处理';
        redShots.push({ seq, shotId: shot.id, mediaId: null, status: 'red', reason });
      } else {
        yellowShots.push({ seq, shotId: shot.id, mediaId: null, status: 'yellow', reason: '尚未出片' });
      }
    }
    const total = shots.length;
    const attention = [...redShots, ...yellowShots];
    const seqText = attention.slice(0, 6).map(s => `第 ${s.seq} 镜`).join('、') + (attention.length > 6 ? ` 等 ${attention.length} 镜` : '');
    const degradedNote = degradedShots.length ? `（其中 ${degradedShots.length} 镜为超限择优兜底）` : '';
    const summaryLine = attention.length === 0
      ? `共 ${total} 镜全部通过（绿灯 ${greenCount}/${total}）`
      : `共 ${total} 镜：${greenCount} 镜已通过，仅 ${seqText} 建议导演复核${degradedNote}`;
    return {
      total,
      greenCount,
      yellowCount: yellowShots.length,
      redCount: redShots.length,
      degradedCount: degradedShots.length,
      ...(degradedShots.length ? { degradedShots } : {}),
      yellowShots: attention,
      summaryLine
    };
  }

  return {
    stepLabel,
    readCutPlan,
    resolveAudioSource: (project, spec) => resolveAudioOptional(project, spec),
    async listMediaTools() {
      const v = await versions();
      return { ...v, ready: Boolean(v.ffmpeg && v.ffprobe), localVoice: Boolean(v.say),
        nextStep: v.ffmpeg && v.ffprobe ? null : '安装 FFmpeg（macOS：brew install ffmpeg；Windows：winget install ffmpeg），或用 OPENBACKLOT_FFMPEG / OPENBACKLOT_FFPROBE 指定路径' };
    },
    async localVoices(input = {}) {
      const project = input?.projectId ? handle(input.projectId) : null;
      const tools = locate();
      const list = await sayVoices();
      const systemEngine = tools.say ? 'macos-say' : tools.windowsSapi ? 'windows-sapi' : null;
      return {
        engine: systemEngine ?? 'macos-say',
        available: Boolean(systemEngine),
        systemEngine,
        voices: list.filter(v => /^zh_/.test(v.language)).map(v => ({ name: v.name, language: v.language })),
        kokoro: kokoroVoiceCatalog(),
        edgeTts: {
          available: Boolean(tools.edgeTts),
          defaultVoice: 'zh-CN-XiaoxiaoNeural',
          voices: EDGE_TTS_VOICES
        },
        voiceRoute: voiceRouteSummary(project)
      };
    },
    async auditionLocalVoice(input = {}) {
      const project = input?.projectId ? handle(input.projectId) : null;
      const vr = voiceRouteSummary(project);
      const routeVoice = vr?.canLocalSynthesize ? { engine: vr.engine, ...(vr.voice ? { voice: vr.voice } : {}) } : null;
      const engine = typeof input.engine === 'string' && input.engine.trim() ? input.engine.trim() : 'auto';
      const voice = typeof input.voice === 'string' && input.voice.trim() ? input.voice.trim() : undefined;
      const text = typeof input.text === 'string' ? input.text.slice(0, 120) : undefined;
      const sample = await auditionNarrationVoice({ engine, voice, text, routeVoice });
      return {
        ok: true,
        engine: sample.engine,
        voice: sample.voice,
        text: sample.text,
        dataUrl: `data:${sample.mime};base64,${sample.bytes.toString('base64')}`
      };
    },

    // 机器初检 + 抽帧 + 审片清单。读数按内容摘要缓存，同一份素材对所有审核方给出同样的结果。
    viewerCut(input, repair) {
      return viewerCut(handle(input.projectId), input, repair, { measured,readCutPlan,content });
    },
    async inspectReviewMedia(input) {
      const project = handle(input.projectId);
      need(input.sync===undefined||input.evidence==='pair','声音对齐仅用于两版画面对照');
      need(input.regions===undefined||input.evidence==='pair','regions 改区/保护区核对仅用于两版画面对照');
      if(input.evidence==='seam'&&input.compareMediaId!=null){
        need(!input.dispatchPerception&&!input.transcribe&&input.frames==null&&input.mediaIds==null&&input.crop==null&&!input.denseFrames,
          '找接缝只需两个版本、offsetSeconds 和可选的 window');
        const left=resolveMedia(project,input);
        const found=await localJoin(project,left.id,input.compareMediaId,id=>{
          const item=project.media.getMedia(id);
          return {kind:item.kind,digest:item.digest,file:project.media.mediaPath(id)};
        },{offsetSeconds:input.offsetSeconds,window:input.window});
        return {projectId:input.projectId,evidence:'seam',join:{...found,
          joins:found.joins.map(({score,...cut})=>({score,spliceTakes:{endingMediaId:input.compareMediaId,...cut}}))}};
      }
      if(input.evidence==='seam'){
        need(!input.dispatchPerception&&!input.transcribe&&input.frames==null&&input.mediaIds==null&&input.compareMediaId==null&&
          Array.isArray(input.window)&&input.window.length===2,'切点联看需要一个视频和 window=[起秒,止秒]');
        const m=resolveMedia(project,input);
        return {projectId:input.projectId,evidence:'seam',seam:await localSeam(project,
          {file:project.media.mediaPath(m.id),kind:m.kind,digest:m.digest},...input.window)};
      }
      if(['qc','pair'].includes(input.evidence)){
        need(!input.dispatchPerception&&!input.transcribe&&input.crop==null&&input.window==null&&!input.denseFrames&&
          input.denseStart==null&&input.frameCount==null,'本机技术核对不能同时请求模型、转写或其他取帧模式');
        const resolve=id=>{
          const item=project.media.getMedia(id);
          return {kind:item.kind,digest:item.digest,file:project.media.mediaPath(id),
            measured:()=>project.media.measurement(item.digest,MEASURE_KIT)};
        };
        const base={projectId:input.projectId,evidence:input.evidence};
        if(input.evidence==='qc'){
          need(input.frames==null&&input.compareMediaId==null&&input.offsetSeconds==null&&
            !(input.mediaIds!=null&&input.mediaId!=null),'技术检查请传单版或一组素材编号');
          const ids=input.mediaIds??[resolveMedia(project,input).id];
          return {...base,...await localQC(project,ids,resolve,{offset:input.intervalOffset,count:input.includeDetails?40:8})};
        }
        need(input.mediaIds==null&&input.intervalOffset==null,'画面对照只需两个版本和取帧时间');
        const left=resolveMedia(project,input);
        return {...base,...await localPair(project,left.id,input.compareMediaId,resolve,{times:input.frames,offsetSeconds:input.offsetSeconds,sync:input.sync,regions:input.regions})};
      }
      const m = resolveMedia(project, input);
      if (input.evidence === 'audience') return audienceView(project,m,input);
      need(input.compareMediaId == null,'匿名两版对照需使用 evidence=audience');
      if (input.evidence === 'tail') {
        need(!input.denseFrames && input.denseStart == null && input.frames == null && input.frameCount == null, '镜尾取证不能同时指定其他帧');
        return { projectId: input.projectId, kit: REVIEW_KIT_VERSION, media: { id: m.id, kind: m.kind }, frames: [await videoTail(project, m)] };
      }
      need(input.evidence !== 'blind' || !input.compareFindingId, '盲审不接受历史对照记录');
      const context = reviewContext(project, m);
      if (context.shot && input.evidence !== 'blind') {
        const revision = m.inputs?.storyboardRevision;
        if (revision) {
          const board = content.getRevisionContent(project, revision, null, {includeChecks:false}).value;
          const shot = board.shots.find((s,i)=>shotIdOf(s,i) === context.shot.id);
          Object.assign(context, focusFor(shot));
        }
      }
      if (m.kind === 'audio' || m.kind === 'image') context.kind = m.kind === 'image' ? 'asset' : 'audio';
      const report = await measured(project, m);
      const findings = m.kind === 'audio' ? [] : judge(report, context);
      const duration = report.video?.duration ?? report.duration ?? 0;
      const blind = input.evidence === 'blind';
      const followup = input.evidence === 'followup';
      const reviews = blind ? [] : project.media.reviewsFor([m.id]);
      const previous = reviews.at(-1);
      if (followup && previous?.outcome !== 'pending')
        throw new ProjectError('CONFLICT', '本版没有待补证的审片记录。如需重新审片，可用 evidence=blind。');
      const aestheticGate = m.kind === 'video' && project.policy?.('planDefaults')?.aestheticGate;
      const supplement = followup && pendingReviewTemplate(input.projectId, previous, aestheticGate);
      const missing = followup ? Object.keys(supplement.checks) : [];
      const soundOnly = input.evidence === 'sound' || (missing.length === 1 && missing[0] === 'sound');
      const dense = input.denseFrames === true || input.denseStart != null;
      need(!(dense && (input.frames != null || input.frameCount != null || soundOnly)), '密集分页不能同时指定抽帧时间点、帧数、声音或镜尾');
      if (dense) need(m.kind === 'video' && duration > 0, '尾帧和密集取证需要有时长的视频');
      const rate = THRESHOLDS.denseFps;
      const denseKey = 'dense-pages-2:' + rate;
      const total = Math.ceil(duration * rate);
      const start = input.denseStart ?? 0;
      if (dense) need(report.video?.fps >= rate, '本版原片帧率不足每秒 ' + rate + ' 帧，请通过实际播放核验节奏');
      if (dense) need(Number.isSafeInteger(start) && start >= 0 && start < total, 'denseStart 超出本版取样范围');
      let crop = null;
      if (input.crop != null) {
        need(Array.isArray(input.crop) && input.crop.length === 4, 'crop 须为源像素 [x, y, width, height]');
        const [cx, cy, cw, ch] = input.crop.map(n => Math.floor(Number(n)));
        need(cx >= 0 && cy >= 0 && cw >= 2 && ch >= 2, 'crop 坐标与宽高须为非负有效像素');
        if (report.video?.width && report.video?.height) {
          need(cx + cw <= report.video.width && cy + ch <= report.video.height, `crop 超出源画面尺寸 ${report.video.width}x${report.video.height}`);
        }
        crop = [cx, cy, cw, ch];
      }
      let winRange = null;
      if (input.window != null) {
        need(Array.isArray(input.window) && input.window.length === 2, 'window 须为时间区间 [start, end]');
        const [ws, we] = input.window.map(Number);
        need(Number.isFinite(ws) && Number.isFinite(we) && ws >= 0 && we > ws, 'window 起止秒数无效');
        winRange = [ws, duration > 0 ? Math.min(duration, we) : we];
      }
      const cropSuffix = crop ? `_crop_${crop.join('_')}` : '';
      const visualBlockers = findings.filter(f => f.level === 'block' && (f.id === 'M01' || f.id === 'M24'));
      const shortCircuit = Boolean(
        m.kind === 'video' &&
        visualBlockers.length > 0 &&
        !input.forceFrames &&
        !dense &&
        input.frames == null &&
        input.frameCount == null &&
        !soundOnly &&
        !crop &&
        !winRange
      );
      let times = Array.isArray(input.frames) ? [...new Set(input.frames.map(Number).filter(t => Number.isFinite(t) && t >= 0).map(t => Number(t.toFixed(2))))].slice(0, 24) : null;
      if (soundOnly || shortCircuit) times = [];
      else if (dense) times = Array.from({ length: Math.min(24, total - start) }, (_, i) => (start + i) / rate);
      if (!times && m.kind === 'video' && duration) {
        if (winRange) {
          const [ws, we] = winRange;
          const span = Math.max(0.05, we - ws);
          const count = Math.min(24, Math.max(2, Number(input.frameCount) || 6));
          // A marked interval is half-open. The end may already be a different shot.
          times = input.evidence === 'reuse'
            ? Array.from({length:count},(_,i)=>Math.ceil((ws + span * i / count)*1000)/1000)
            : Array.from({ length: count }, (_, i) => Math.round(Math.min(Math.max(0, duration - 0.02), ws + (span * i) / (count - 1)) * 100) / 100);
        } else {
          if (context.batchDetail && input.frameCount == null) times = batchReviewTimes(context.batchDetail, context.shot?.duration, duration, 24);
          if (!times) {
            const count = Math.min(24, Math.max(2, Number(input.frameCount) || 6));
            times = Array.from({ length: count }, (_, i) => Math.round(Math.min(Math.max(0, duration - 0.05), (duration * i) / (count - 1)) * 100) / 100);
          }
        }
      }
      // 点名看某一秒时给 720 宽的单帧，用来核对脸、表情和握点。多帧仍用小图拼接。
      const detail = m.kind === 'video' && !crop && !dense && input.evidence !== 'reuse' && Array.isArray(input.frames) && times?.length === 1;
      const frameSuffix = detail ? '_w720' : cropSuffix;
      const frames = [];
      let reviewImage = null;
      if (m.kind === 'image' && !crop && !soundOnly) {
        const edge = reviewStillEdge(parseSlot(m.slot)?.use);
        try {
          reviewImage = await reviewStill(abs(project, m), path.join(project.root, `.openbacklot/cache/frames/${m.digest.slice(0, 24)}/review-${edge}`), { maxEdge: edge });
        } catch { /* 缩小失败时直接看原图 */ }
      }
      let denseCoverage;
      if (m.kind === 'image' && crop) {
        const rel = `.openbacklot/cache/frames/${m.digest.slice(0, 24)}/still${cropSuffix}.png`;
        const file = path.join(project.root, rel);
        try {
          if (!fs.existsSync(file)) await frameAt(abs(project, m), 0, file, { crop });
          frames.push({ time: 0, crop, path: file });
        } catch (error) { frames.push({ time: 0, crop, error: asProject(error, 'frames').message }); }
      }
      if (m.kind === 'video') {
        const saved = dense && !crop ? project.media.measurement(m.digest, denseKey)?.samples ?? {} : {};
        const samples = {};
        for (const t of times ?? []) {
          const rel = `.openbacklot/cache/frames/${m.digest.slice(0, 24)}/${frameTimeKey(t)}${frameSuffix}.png`;
          const file = path.join(project.root, rel);
          try {
            if (input.evidence === 'reuse') {
              const actual = await frameAt(abs(project,m),t,file,{timestamp:true});
              if (!Number.isFinite(actual) || actual < winRange[0] || actual >= winRange[1] ||
                  frames.some(f=>f.time === actual && f.path)) {
                frames.push({time:t,error:'标记区间内没有独立画面'});
              } else frames.push({time:actual,path:file});
              continue;
            }
            let actual = saved[t * rate];
            if (dense && (actual == null || !fs.existsSync(file))) actual = await frameAt(abs(project, m), t, file, { timestamp: true, crop });
            else if (!fs.existsSync(file)) await frameAt(abs(project, m), t, file, { crop, ...(detail && { width: 720 }) });
            if (dense) {
              if (!(Number.isFinite(actual) && actual + 0.00001 >= t && actual < Math.min(duration, t + 1 / rate) - 0.00001))
                throw new Error('该取样区间没有独立的原片画面');
              if (!crop) samples[t * rate] = actual;
            }
            frames.push({ time: t, ...(crop ? { crop } : {}), path: file, ...(detail ? { width: 720 } : {}), ...(!crop ? { url: `/api/projects/${project.manifest.projectId}/media/${m.id}/frames/${frameTimeKey(t)}` } : {}) });
          } catch (error) { frames.push({ time: t, ...(crop ? { crop } : {}), error: asProject(error, 'frames').message }); }
        }
        if (dense && !crop) {
          const all = { ...project.media.measurement(m.digest, denseKey)?.samples, ...samples };
          const complete = Object.keys(all).length === total;
          project.media.saveMeasurement(m.digest, denseKey, { samples: all, complete });
          let nextStart = 0;
          while (nextStart < total && Object.hasOwn(all, nextStart)) nextStart++;
          const failed = frames.some(f => f.error);
          denseCoverage = { fps: rate, total, covered: Object.keys(all).length, complete,
            ...(failed && { incompletePage: start }), ...(!failed && !complete && { nextStart }) };
        }
      }
      if (input.evidence === 'reuse') {
        return {projectId:input.projectId,media:{id:m.id,kind:m.kind},frames,
          evidence:'reuse',hasAudio:Boolean(report.audio)};
      }
      let contactSheet = null;
      const validSheetFrames = !soundOnly && !crop && m.kind === 'video' ? frames.filter(f => f?.path && !f.error) : [];
      if (validSheetFrames.length >= 2) {
        const sheetHash = hash(validSheetFrames.map(f => [f.time, path.basename(f.path)])).slice(0, 12);
        const sheetPath = path.join(project.root, `.openbacklot/cache/frames/${m.digest.slice(0, 24)}/sheet-${sheetHash}.jpg`);
        try {
          if (fs.existsSync(sheetPath)) {
            const cols = Math.min(validSheetFrames.length, 4);
            contactSheet = {
              path: sheetPath,
              mime: 'image/jpeg',
              size: fs.statSync(sheetPath).size,
              columns: cols,
              rows: Math.ceil(validSheetFrames.length / cols),
              count: validSheetFrames.length,
              times: validSheetFrames.map(f => f.time)
            };
          } else {
            contactSheet = await buildFramesContactSheet({ frames: validSheetFrames, output: sheetPath, columns: 4, tileWidth: 300 });
          }
        } catch {}
      }
      let transcript = null;
      const shouldAutoTranscribe = (m.kind === 'audio' || m.kind === 'video') && !dense && input.evidence !== 'tail'
        && input.transcribe !== false && Boolean(report.audio) && !report.audio.silent
        && (input.evidence === 'sound' || Boolean(context.shot?.line?.trim()));
      if ((input.transcribe === true || shouldAutoTranscribe) && (m.kind === 'audio' || m.kind === 'video')) {
        const expected = context.shot?.line ?? '';
        const explicitText = typeof input.transcriptText === 'string' && input.transcriptText.trim() ? input.transcriptText.trim() : null;
        const cachedTranscript = !explicitText ? project.media.measurement(m.digest, 'transcript-1') : null;
        if (cachedTranscript?.available) {
          const agreement = expected ? Math.round(dialogueAgreement(expected, cachedTranscript.text ?? '') * 1000) / 1000 : 1;
          transcript = { ...cachedTranscript, expected, agreement, passed: agreement >= THRESHOLDS.transcriptAgreement, cached: true };
        } else {
          let textOut = explicitText;
          let engine = explicitText ? 'provided' : null;
          let segments = null;
          let emptySpeech = false;
          if (textOut == null && process.env.OPENBACKLOT_TRANSCRIBE_BIN) {
            try {
              const { execFileSync } = await import('node:child_process');
              textOut = execFileSync(process.env.OPENBACKLOT_TRANSCRIBE_BIN, [abs(project, m)], { encoding: 'utf8', timeout: 60_000 }).trim();
              engine = 'env-bin';
            } catch {}
          }
          if (textOut == null) {
            const asrTool = localAsrRecognizer();
            if (asrTool) {
              try {
                const asr = await transcribeOral(abs(project, m), { tool: asrTool, timeout: 45_000 });
                engine = asr.engine || asrTool.engine;
                segments = (asr.segments ?? []).map(({ start, end, text }) => ({ start, end, text }));
                textOut = segments.map(s => s.text).filter(Boolean).join(' ').trim();
              } catch (err) {
                if (err?.code === 'ASR_EMPTY') {
                  engine = asrTool.engine;
                  textOut = '';
                  segments = [];
                  emptySpeech = true;
                }
              }
            }
          }
          if (textOut != null) {
            const agreement = expected ? Math.round(dialogueAgreement(expected, textOut) * 1000) / 1000 : 1;
            transcript = {
              available: true,
              ...(engine ? { engine } : {}),
              text: textOut,
              expected,
              agreement,
              passed: agreement >= THRESHOLDS.transcriptAgreement,
              ...(emptySpeech ? { empty: true } : {}),
              ...(segments?.length ? { segments: segments.slice(0, 24) } : {})
            };
            project.media.saveMeasurement(m.digest, 'transcript-1', transcript);
          } else if (input.transcribe === true || input.evidence === 'sound') {
            transcript = { available: false, expected, reason: '未传 transcriptText 且本机未配置转写工具（whisper-cli 或 OPENBACKLOT_TRANSCRIBE_BIN）' };
          }
        }
      }
      const audioSummary = report.audio ? {
        meanDb: report.audio.meanDb ?? null,
        maxDb: report.audio.maxDb ?? null,
        silent: Boolean(report.audio.silent),
        duration: report.audio.duration ?? null,
        silenceCount: Array.isArray(report.audio.silences) ? report.audio.silences.length : 0
      } : null;
      const audioSeams = m.inputs?.timeline ? analyzeAudioSeams(m.inputs.timeline, report.audio?.silences, m.inputs.voiceMix ?? 'replace') : [];
      const audioWarnings = [...new Set([
        ...audioSeams.map(s => s.reason),
        ...findings.filter(f => f.item === 'sound').map(f => f.detail)
      ])];
      let framePairCheck = null;
      let continuityFrameCheck = null;
      let continuityAnchor = null;
      let suggestedLocalRepair = null;
      const parsedSlot = parseSlot(m.slot);
      if (m.kind === 'image' && parsedSlot?.scope === 'shot' && (parsedSlot.use === 'first_frame' || parsedSlot.use === 'last_frame')) {
        const otherUse = parsedSlot.use === 'first_frame' ? 'last_frame' : 'first_frame';
        const otherList = project.media.listSlot(shotSlot(parsedSlot.episode, parsedSlot.shotId, otherUse));
        const other = otherList.versions.find(v => v.id === otherList.accepted) ?? otherList.versions.at(-1);
        if (other) {
          const firstFile = parsedSlot.use === 'first_frame' ? abs(project, m) : abs(project, other);
          const lastFile = parsedSlot.use === 'last_frame' ? abs(project, m) : abs(project, other);
          try {
            framePairCheck = await compareFramePair(firstFile, lastFile);
            for (const w of framePairCheck.warnings) {
              findings.push({ id: 'M24', level: 'warn', item: 'visual', title: '首尾帧一致性', detail: w });
            }
          } catch {}
        }
      }
      if (!soundOnly && m.kind === 'video' && parsedSlot?.scope === 'shot' && parsedSlot.use === 'video' && duration > 0.4) {
        // 自动诊断是否可走 FFmpeg 本地微创修补
        const headFreeze = (report.video?.freezeIntervals || []).find(([a, b]) => a <= 0.08 && b - a >= 0.25 && duration - b >= 0.4);
        const tailFreeze = (report.video?.freezeIntervals || []).find(([a, b]) => b >= duration - 0.08 && b - a >= 0.25 && a >= 0.4);
        const headCutFlash = (report.video?.sceneChanges || []).find(t => t > 0.05 && t <= 0.32 && duration - t >= 0.4);
        const repairOps = {};
        if (headCutFlash) repairOps.headCut = Number((headCutFlash + 0.04).toFixed(2));
        else if (headFreeze) repairOps.headCut = Number(headFreeze[1].toFixed(2));
        if (tailFreeze) repairOps.tailCut = Number((duration - tailFreeze[0]).toFixed(2));
        if (report.video?.blackBars) {
          repairOps.cropBars = true;
          if (!findings.some(f => f.id === 'M26')) {
            findings.push({
              id: 'M26',
              level: 'warn',
              item: 'visual',
              title: '画面存在隐形黑边',
              detail: describeBlackBars(report.video.blackBars, { fixHint: 'localRepair.cropBars' })
            });
          }
        }
        if (frames[0]?.time === 0 && frames.at(-1)?.time >= duration - 0.1 && frames.length >= 2 && frames[0].path && frames.at(-1).path && fs.existsSync(frames[0].path) && fs.existsSync(frames.at(-1).path)) {
          try {
            const drift = await compareFramePair(frames[0].path, frames.at(-1).path);
            if ((drift.lumaDrift ?? 0) > 10 || (drift.chromaDrift ?? 0) > 6) {
              repairOps.colorAnchor = true;
              if (!findings.some(f => f.id === 'M25')) {
                findings.push({ id: 'M25', level: 'warn', item: 'visual', title: '段内首尾色差漂移', detail: `本镜首尾帧亮度偏移 ${drift.lumaDrift}、色度偏移 ${drift.chromaDrift}，建议用 localRepair.colorAnchor 拉回色调` });
              }
            }
          } catch {}
        }
        if (Object.keys(repairOps).length) suggestedLocalRepair = repairOps;

        // 跨镜接戏：同场前一镜视频末帧 vs 本镜首帧一致性比对（含 VibeVideoAgent 零落盘 RGB 像素接缝差）
        try {
          const board = storyboard(project, parsedSlot.episode, m.inputs?.planId);
          const idx = board.shots.findIndex(s => s.id === parsedSlot.shotId);
          const curShot = idx >= 0 ? board.shots[idx] : null;
          const prevShot = idx > 0 ? board.shots[idx - 1] : null;
          if (adjacentInScene(prevShot,curShot) && versionMatchesShot(project,curShot,m) !== false) {
            const plan = m.inputs?.planId ? project.plans.plan(m.inputs.planId) : null;
            const prevVid = continuityTake(project,parsedSlot.episode,prevShot,plan);
            if (prevVid) {
              const prevInfo = await probe(abs(project, prevVid));
              const prevDur = prevInfo.video?.duration ?? prevInfo.duration ?? 0;
              if (prevDur > 0.2) {
                const prevTailPng = path.join(project.root, `.openbacklot/cache/frames/${prevVid.digest.slice(0, 24)}/tail.png`);
                const curHeadPng = (frames[0]?.time === 0 && !crop && frames[0]?.path) || path.join(project.root, `.openbacklot/cache/frames/${m.digest.slice(0, 24)}/0.00.png`);
                if (!fs.existsSync(prevTailPng)) await frameAt(abs(project, prevVid), Math.max(0, prevDur - 0.08), prevTailPng, { step: 'frames' });
                if (!fs.existsSync(curHeadPng)) await frameAt(abs(project, m), 0, curHeadPng, { step: 'frames' });
                if (!crop && !winRange && fs.existsSync(prevTailPng))
                  continuityAnchor = { mediaId:prevVid.id, digest:prevVid.digest, path:prevTailPng };
                const [pairCheck, rgbSeam] = await Promise.all([
                  compareFramePair(prevTailPng, curHeadPng),
                  measureRgbSeam(abs(project, prevVid), abs(project, m), { timeA: Math.max(0, prevDur - 0.08), timeB: 0 }).catch(() => null)
                ]);
                continuityFrameCheck = rgbSeam ? { ...pairCheck, rgbSeam } : pairCheck;
                if (!continuityFrameCheck.ok && curShot.first_frame_source === 'previous_tail') {
                  findings.push({ id: 'M26', level: 'warn', item: 'continuity', title: '跨镜尾帧衔接偏差', detail: `与第 ${prevShot.seq} 镜末帧衔接存在偏移（亮度差 ${continuityFrameCheck.lumaDrift}、SSIM ${continuityFrameCheck.ssim}${rgbSeam ? `、RGB接缝差 ${rgbSeam.meanAbsDiff}` : ''}）` });
                }
              }
            }
          }
        } catch {}
      }
      let aestheticTelemetry = null;
      if (!soundOnly && m.kind === 'video') {
        try {
          aestheticTelemetry = project.media.measurement(m.digest, 'aesthetic-telemetry-1');
          if (!aestheticTelemetry) {
            aestheticTelemetry = await measureAestheticTelemetry(abs(project, m), { report });
            project.media.saveMeasurement(m.digest, 'aesthetic-telemetry-1', aestheticTelemetry);
          }
        } catch {}
      }
      try {
        if (!soundOnly && !dense && input.frames == null) project.media.saveMeasurement(m.digest, 'review-meta-1', {
          findings: findings.map(f => ({ id: f.id, level: f.level, title: f.title })),
          suggestedLocalRepair: suggestedLocalRepair ?? null,
          continuityOk: continuityFrameCheck?.ok ?? null,
          aestheticTelemetry: aestheticTelemetry ?? null
        });
      } catch {}
      let perception = null;
      if ((!shortCircuit || input.dispatchPerception === true) && !dense && input.evidence !== 'tail') {
        try {
          const slotVersions = input.evidence === 'blind' ? [] : project.media.listSlot(m.slot).versions.filter(v => v.number < m.number);
          const reference = input.compareFindingId ? project.lineage.getPerceptualFinding(input.compareFindingId) : null;
          const priorVersion = input.compareFindingId ? slotVersions.find(v => v.id === reference?.mediaId &&
            v.digest === reference.mediaSha256 && reference.slot === m.slot) : slotVersions.at(-1);
          if (input.compareFindingId && !priorVersion) throw new Error('对照记录不属于本镜头的较早版本。');
          const compareFinding = reference ?? project.lineage?.listPerceptualFindings?.(m.slot, 5)?.find(f =>
            f.mediaId === priorVersion?.id && f.mediaSha256 === priorVersion?.digest &&
            ['fail','persists','neighboring_regression'].includes(f.verdict)) ?? null;
          const previousReviews = new Map(project.media.reviewsFor(slotVersions.map(v=>v.id)).map(r=>[r.media,r.outcome]));
          const consecutiveFailures = slotVersions.filter(v => v.state === 'rejected' || previousReviews.get(v.id) === 'fail').length;
          const activeReviewRoute = resolveReviewRoute ? resolveReviewRoute(project)?.route ?? null : null;
          const isEpisodeScope = parsedSlot?.scope === 'episode';
          const needsAudio = soundOnly || m.kind === 'audio' || isEpisodeScope || Boolean(context.shot?.line || context.shot?.sfx);
          const modality = soundOnly || m.kind === 'audio' ? 'audio' : (needsAudio && m.kind === 'video' ? 'audiovisual' : 'visual');
          const hasChars = Boolean(Array.isArray(context.shot?.characters) ? context.shot.characters.length : context.shot?.characters);
          const isSimpleStaticShot = !isEpisodeScope && !needsAudio && !hasChars && !crop && !winRange && !compareFinding && !priorVersion && consecutiveFailures === 0;
          const shotTier = m.inputs?.costTier === 'hero_premium' || context.shot?.seq === 1
            ? 'hero_premium'
            : (m.inputs?.costTier ?? (isSimpleStaticShot ? 'simple_fast' : 'standard'));
          const selection = selectPerceptionAgentRoute({
            taskKind: isEpisodeScope ? 'episode_final_arbitration' : (crop || winRange ? 'revision_arbitration' : (isSimpleStaticShot ? 'coarse_scan' : 'shot_review')),
            modality,
            shotTier,
            isRevisionCompare: Boolean(compareFinding || priorVersion),
            consecutiveFailures,
            catalogModels: routing?.agentModels?.() ?? [],
            reviewerAgreementStats: computeReviewerAgreementStats(project),
            configuredRoute: activeReviewRoute,
            callOverrideRoute: input.perceptionRoute ?? null
          });
          const packet = await buildPerceptualPacket({
            project,
            media: m,
            sourcePath: abs(project, m),
            report,
            context,
            scope: parsedSlot?.scope ?? 'shot',
            window: winRange,
            crop,
            requestedFps: Number(input.excerptFps) > 0 ? Number(input.excerptFps) : null,
            maxLongEdge: Number(input.excerptMaxEdge) >= 240 ? Number(input.excerptMaxEdge) : null,
            soundOnly,
            transcript,
            compareFinding,
            continuityAnchor,
            previousMedia: priorVersion,
            previousSourcePath: priorVersion ? abs(project, priorVersion) : null,
            selectedModelId: selection.route?.modelId ?? 'agent-auto',
            decomposedForVisionOnly: selection.decomposedForVisionOnly,
            timelineOffset: Number(input.timelineOffset) || 0,
            trimStart: Number(m.inputs?.trimStart) || 0
          });
          const existingJob = !packet.cachedFinding && routing?.perception?.latestForMedia?.(input.projectId,m.id);
          let dispatchedJob = existingJob?.packet?.cacheKey === packet.cacheKey &&
            existingJob.phase !== 'done' && !existingJob.error ? existingJob : null;
          if (input.dispatchPerception === true && !dispatchedJob && !packet.cachedFinding && routing?.perception) {
            dispatchedJob = routing.perception.enqueue({
              project,
              packet,
              selection,
              context,
              notify: notifyRunner
            });
          }
          perception = {
            operation: packet.operation,
            cacheKey: packet.cacheKey,
            cachedHit: Boolean(packet.cachedFinding),
            finding: input.evidence === 'blind' ? null : packet.cachedFinding ?? null,
            selection,
            requiredModalities: packet.requiredModalities,
            sameMediaSha256: packet.sameMediaSha256,
            compareFindingId: packet.compareFindingId,
            clocks: packet.clocks,
            excerpt: {
              path: packet.currentExcerpt.path,
              mime: packet.currentExcerpt.mime,
              bytes: packet.currentExcerpt.bytes,
              sha256: packet.currentExcerpt.sha256,
              profile: packet.coverage.profile,
              maxLongEdge: packet.coverage.maxLongEdge,
              plan: packet.currentExcerpt.plan
            },
            ...(packet.beforeExcerpt ? {
              beforeExcerpt: {
                path: packet.beforeExcerpt.path,
                mime: packet.beforeExcerpt.mime,
                bytes: packet.beforeExcerpt.bytes,
                sha256: packet.beforeExcerpt.sha256
              }
            } : {}),
            ...(packet.decomposed ? { decomposed: packet.decomposed } : {}),
            budget: readPerceptualBudgetState(project, { slot: m.slot }),
            ...(packet.continuityAnchor && {previousMediaId:packet.continuityAnchor.mediaId}),
            ...(dispatchedJob ? { jobKey: dispatchedJob.key, jobPhase: dispatchedJob.phase } : {})
          };
        } catch (err) {
          if (input.dispatchPerception === true || input.compareFindingId) {
            perception = { error: err?.message || String(err) };
          }
        }
      }
      let craftAdvice = null;
      const fullReview = !blind && !crop && !winRange && !dense && !shortCircuit;
      if (fullReview && m.inputs?.timeline?.length && m.inputs.storyboardRevision && project.policy?.('planDefaults')?.craftAdvice !== false) {
        const slot = parseSlot(m.slot);
        const revision = m.inputs.storyboardRevision;
        if (slot?.scope === 'episode' && project.view(contentTarget('storyboard',slot.episode)).revisions.some(r=>r.id===revision)) {
          const board = content.getRevisionContent(project, revision, null, { includeChecks: false });
          craftAdvice = reviewAdvice(project, m, board.value?.shots ?? [], report.audio ? audioSeams : [], soundOnly, Boolean(report.audio));
        }
      }
      if (fullReview && !soundOnly && parsedSlot?.scope === 'shot' && parsedSlot.use === 'video' && m.kind === 'video' && previous?.outcome === 'fail')
        craftAdvice = retakeAdvice(project, m);
      const detailed = input.includeRubric ?? blind;
      const rules = checklist(soundOnly && !followup ? 'audio' : context.kind);
      if (followup) for (const key of Object.keys(rules)) if (!missing.includes(key)) delete rules[key];
      if (detailed && rules.image) Object.assign(rules.image, IMAGE_RULES);
      if (detailed && rules.sound) Object.assign(rules.sound, JUDGED_RULES.sound);
      const requiredScores = followup ? Object.keys(supplement.aestheticScores ?? {}) : aestheticGate ? Object.keys(AESTHETIC_DIMENSIONS) : [];
      return { projectId: project.manifest.projectId, media: { id: m.id, slot: m.slot, number: m.number, state: m.state, kind: m.kind, path: abs(project, m) },
        fileLocation: 'service_host',
        ...(blind && { reviewTemplate: reviewTemplate(input.projectId, m.id, Object.keys(rules)) }),
        ...(followup && { reviewTemplate: supplement, followup: {baseReviewId:previous.id, missing} }),
        kit: REVIEW_KIT_VERSION, context, report: { duration: report.duration, video: report.video, audio: report.audio }, findings, frames,
        ...(contactSheet ? { contactSheet } : {}),
        ...(reviewImage ? { reviewImage } : {}),
        ...(craftAdvice && { craftAdvice }),
        ...(perception ? { perception } : {}),
        ...(shortCircuit ? { shortCircuit: true, blockingFindings: visualBlockers, shortCircuitReason: 'L1 检出严重画面阻断硬伤（黑场/高频闪烁撕裂），已零抽帧短路拦截以节省视觉审片 Token；如需强制查看抽帧请传 forceFrames=true' } : {}),
        ...(crop ? { crop } : {}),
        ...(winRange ? { window: winRange } : {}),
        ...(denseCoverage && { denseCoverage }), ...(soundOnly && { evidence: 'sound' }),
        ...(aestheticTelemetry ? { aestheticTelemetry } : {}),
        ...(requiredScores.length && {requiredAestheticScores:requiredScores}),
        ...(input.evidence !== 'blind' && (reviewCalibration(project, m) ?? {})),
        ...(transcript ? { transcript } : {}),
        ...(audioSummary ? { audioSummary } : {}),
        ...(framePairCheck ? { framePairCheck } : {}),
        ...(continuityFrameCheck ? { continuityFrameCheck } : {}),
        ...(suggestedLocalRepair ? { suggestedLocalRepair } : {}),
        ...(audioSeams.length ? { audioSeams } : {}),
        ...(audioWarnings.length ? { audioWarnings } : {}),
        checklist: rules, machineRules: MACHINE_RULES.filter(r => r.applies.includes(context.kind)).map(({ id, level, title }) => ({ id, level, title })),
        thresholds: THRESHOLDS, ...(input.evidence !== 'blind' && { reviews }),
        next: followup ? '用 reviewTemplate 补交已核实的缺项。美学评分为 1–5 分，机器阻断项仅在确属创作要求时逐项说明至少十字依据。'
          : context.kind === 'asset' ? (reviewImage ? '看 reviewImage.path（原图的缩小副本，勿再读原图），细节不清时用 crop=[x,y,宽,高] 按原图像素放大一处，' : '看图后') + '用 record_review 提交 checks.image={conclusion,evidence}，按画面写证据，有阻断项须核对。'
          : context.kind === 'audio' || soundOnly ? '结合内置 transcript/audioSummary 核对音轨后用 record_review 提交 checks.sound={conclusion,evidence}，证据含实际秒数。'
          : '优先单次读取 contactSheet.path（脸、表情或握点看不清时，用 frames=[秒数] 补一张 720 宽单帧）并结合内置 transcript/audioSummary 核对，用 record_review 填检查项结论和证据。pass/fail 需本版秒数，未核验填 unverified。机器阻断例外在 machineOverrides 按编号说明至少十字。' };
    },
    async frameFile(input) {
      const project = handle(input.projectId);
      const m = project.media.getMedia(input.mediaId);
      if (input.time === 'tail') {
        const f = await videoTail(project, m);
        return { path: f.path, mime: 'image/png', size: fs.statSync(f.path).size };
      }
      const t = Number(input.time);
      need(Number.isFinite(t) && t >= 0, 'time 无效');
      const file = path.join(project.root, `.openbacklot/cache/frames/${m.digest.slice(0, 24)}/${frameTimeKey(t)}.png`);
      if (!fs.existsSync(file)) { try { await frameAt(abs(project, m), t, file); } catch (error) { throw asProject(error, 'frames'); } }
      return { path: file, mime: 'image/png', size: fs.statSync(file).size };
    },
    async filmstripInfo(input) {
      const project = handle(input.projectId);
      const m = project.media.getMedia(input.mediaId);
      need(m.kind === 'video', '仅视频支持胶片缩略图条');
      const count = Math.min(40, Math.max(4, Math.round(Number(input.count) || 20)));
      const dir = path.join(project.root, `.openbacklot/cache/frames/${m.digest.slice(0, 24)}`);
      const jpg = path.join(dir, `strip-${count}.jpg`);
      const metaPath = path.join(dir, `strip-${count}.json`);
      if (!fs.existsSync(jpg) || !fs.existsSync(metaPath)) {
        if (!locate().ffmpeg) {
          return {
            projectId: project.manifest.projectId,
            mediaId: m.id,
            ready: false,
            duration: m.inputs?.duration ?? null,
            fps: 24,
            count,
            imageUrl: null
          };
        }
        try {
          const info = await extractFilmstrip({ input: abs(project, m), output: jpg, count });
          fs.writeFileSync(metaPath, JSON.stringify({
            duration: info.duration, fps: info.fps, width: info.width, height: info.height,
            count: info.count, tileWidth: info.tileWidth, tileHeight: info.tileHeight
          }));
        } catch (error) { throw asProject(error, 'frames'); }
      }
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      return {
        projectId: project.manifest.projectId,
        mediaId: m.id,
        ready: true,
        ...meta,
        imageUrl: `/api/projects/${encodeURIComponent(project.manifest.projectId)}/media/${encodeURIComponent(m.id)}/filmstrip.jpg?count=${meta.count}`
      };
    },
    async filmstripFile(input) {
      const info = await this.filmstripInfo(input);
      if (!info.ready) throw new ProjectError('TOOL_MISSING', '本机缺少 FFmpeg，无法生成胶片缩略图条');
      const project = handle(input.projectId);
      const m = project.media.getMedia(input.mediaId);
      const file = path.join(project.root, `.openbacklot/cache/frames/${m.digest.slice(0, 24)}/strip-${info.count}.jpg`);
      return { path: file, mime: 'image/jpeg', size: fs.statSync(file).size };
    },
    async inlinePreviewFile(input) {
      const MAX_INLINE_BYTES = 2 * 1024 * 1024;
      const project = handle(input.projectId);
      const m = project.media.getMedia(input.mediaId);
      const src = abs(project, m);
      if (!fs.existsSync(src)) throw new ProjectError('NOT_FOUND', '素材原文件已不存在');
      const respond = (mime, buf) => ({
        mime,
        bytes: buf.length,
        dataUrl: `data:${mime};base64,${buf.toString('base64')}`
      });
      if ((m.kind === 'image' && m.size <= 450 * 1024) || (m.kind !== 'image' && m.size <= MAX_INLINE_BYTES)) {
        return respond(m.mime || 'application/octet-stream', fs.readFileSync(src));
      }
      const { ffmpeg } = locate();
      if (!ffmpeg) {
        if (m.size <= MAX_INLINE_BYTES) return respond(m.mime || 'application/octet-stream', fs.readFileSync(src));
        throw new ProjectError('INVALID', `该素材约 ${(m.size / 1048576).toFixed(1)} MB，超出手机直传上限，请在执行电脑查看。`);
      }
      const spec = m.kind === 'image'
        ? { ext: 'jpg', mime: 'image/jpeg', args: ['-vf', "scale='min(1280,iw)':-2", '-q:v', '3', '-frames:v', '1'] }
        : m.kind === 'audio'
          ? { ext: 'mp3', mime: 'audio/mpeg', args: ['-vn', '-c:a', 'libmp3lame', '-b:a', '64k'] }
          : { ext: 'mp4', mime: 'video/mp4', args: ['-vf', "scale='min(480,iw)':-2", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-c:a', 'aac', '-b:a', '48k'] };
      const cached = path.join(project.root, `.openbacklot/cache/inline/${m.digest.slice(0, 24)}.${spec.ext}`);
      if (!fs.existsSync(cached)) {
        fs.mkdirSync(path.dirname(cached), { recursive: true });
        const tmp = `${cached}.part.${spec.ext}`;
        try {
          await runMediaTool('ffmpeg', ['-v', 'error', '-y', '-i', src, ...spec.args, tmp], { step: 'inline_preview', timeoutMs: 60_000 });
          if (!fs.existsSync(tmp)) throw new ProjectError('INVALID', '无法生成手机预览文件');
          fs.renameSync(tmp, cached);
        } catch (error) {
          fs.rmSync(tmp, { force: true });
          if (m.size <= MAX_INLINE_BYTES) return respond(m.mime || 'application/octet-stream', fs.readFileSync(src));
          throw error instanceof ProjectError ? error : asProject(error, 'inline_preview');
        }
      }
      const buf = fs.readFileSync(cached);
      if (buf.length > MAX_INLINE_BYTES) {
        if (m.size <= MAX_INLINE_BYTES) return respond(m.mime || 'application/octet-stream', fs.readFileSync(src));
        throw new ProjectError('INVALID', `该素材约 ${(m.size / 1048576).toFixed(1)} MB，压缩后（${(buf.length / 1048576).toFixed(1)} MB）仍超出手机直传上限，请在执行电脑查看。`);
      }
      return respond(spec.mime, buf);
    },
    // A review record. Adopts automatically only when project autoAdopt is enabled and historical agreement meets AGREE_RATE.
    async recordReview(input, caller) {
      const project = handle(input.projectId);
      // A review without a single conclusion says nothing about the take and only uses up the review allowance.
      const concluded = Object.values(input.checks && typeof input.checks === 'object' ? input.checks : {})
        .some(c => c && typeof c === 'object' && typeof c.conclusion === 'string' && c.conclusion.trim());
      // Empty template fields leave existing evidence untouched.
      const filled = values => Object.fromEntries(Object.entries(values ?? {}).filter(([,value]) => value != null && value !== ''));
      const scores = filled(input.aestheticScores);
      const overrides = filled(input.machineOverrides);
      const hasScores = Object.keys(AESTHETIC_DIMENSIONS).some(key => Object.hasOwn(scores, key));
      if (!concluded && !(input.baseReviewId && (hasScores || Object.keys(overrides).length))) throw new ProjectError('INVALID', '审片结论是空的：每一项都没有 conclusion。先用 inspect_review_media 看抽帧或听音，至少对看得到的项写出 pass / fail 和证据秒数；确实看不到或听不到的项写 unverified。');
      let m = resolveMedia(project, input);
      const context = reviewContext(project, m);
      const report = m.kind === 'video' || m.kind === 'image' ? await measured(project, m) : null;
      let requestHash;
      if (input.tokenReceipt !== undefined) {
        const { returnNext, operationId, tokenReceipt, ...reviewRequest } = input;
        requestHash = hash([caller?.actor, reviewRequest]);
        const previous = project.media.replayReviewReceipt(m.id, tokenReceipt, requestHash);
        if (previous) return { projectId: input.projectId, media: m, review: previous, replayed: true };
      }
      const findings = report ? judge(report, m.kind === 'image' ? { ...context, kind: 'asset' } : context) : [];
      const duration = report?.video?.duration ?? report?.duration ?? null;
      const method = typeof input.method === 'string' ? input.method.slice(0, 40) : null;
      const denseFramesOk = project.media.measurement(m.digest, 'dense-pages-2:' + THRESHOLDS.denseFps)?.complete === true;
      const recordedTranscript = project.media.measurement(m.digest, 'transcript-1');
      // Older caches used unordered word matches. Reuse the transcription,
      // never its cached score, when validating new evidence.
      const transcriptCheck = recordedTranscript?.expected === (context.shot?.line ?? '') && typeof recordedTranscript?.text === 'string'
        ? { ...recordedTranscript, agreement: dialogueAgreement(recordedTranscript.expected, recordedTranscript.text) }
        : null;
      let base;
      const checks = {...input.checks};
      const inheritedMethods = {};
      if (input.baseReviewId != null) {
        base = project.media.reviewsFor([m.id]).at(-1);
        if (base?.id !== input.baseReviewId || base?.outcome !== 'pending')
          throw new ProjectError('CONFLICT', '补证基准已变更，读取本版最新待核验项');
        for (const key of Object.keys(input.checks ?? {})) need(base.checks[key]?.conclusion === 'unverified', '补证仅接受上次未核验项：' + key);
        for (const key of Object.keys(scores)) {
          need(base.aesthetic?.scores?.[key] == null, '补证不能修改已登记的美学评分：' + key);
        }
        for (const [id, why] of Object.entries(overrides)) {
          need(!base.overrides?.[id] && findings.some(f => f.level === 'block' && f.id === id), '补证仅接受未处理的机器阻断项：' + id);
          need(typeof why === 'string' && why.trim().length >= 10, '机器阻断项须提供不少于 10 个字的依据：' + id);
        }
        for (const [key, check] of Object.entries(base.checks)) {
          if (!checks[key]?.conclusion && !checks[key]?.evidence) {
            checks[key] = check;
            inheritedMethods[key] = check.method ?? base.method;
          }
        }
      }
      const settled = settle(m.kind === 'audio' ? 'audio' : m.kind === 'image' ? 'asset' : context.kind,
        checks, findings, { ...base?.overrides, ...overrides }, {
          duration, method, inheritedMethods, denseFramesOk, transcriptCheck, expectedDialogue: context.shot?.line ?? ''
        });
      const pd = project.policy?.('planDefaults') ?? {};
      const murchPriority = pd.murchPriority ?? 'balanced';
      const aestheticScorecard = hasScores || base?.aesthetic?.scores
        ? evaluateAestheticScorecard({ ...base?.aesthetic?.scores, ...scores }, { priority: murchPriority })
        : base?.aesthetic ?? null;
      const aestheticGateOn = Boolean(input.enforceAestheticGate ?? pd.aestheticGate);
      if (aestheticScorecard?.evaluated && !aestheticScorecard.pass && aestheticGateOn && settled.outcome === 'pass') {
        settled.outcome = 'fail';
        settled.reasons = [...(settled.reasons ?? []), ...aestheticScorecard.reasons];
      }
      if (aestheticGateOn && m.kind === 'video' && settled.outcome === 'pass' && !aestheticScorecard?.complete) {
        settled.outcome = 'pending';
        settled.reasons = [...(settled.reasons ?? []), '已开启美学复核。用 baseReviewId 和 aestheticScores 补评本版，无需重拍。待补项 ' +
          (aestheticScorecard?.missing ?? Object.keys(AESTHETIC_DIMENSIONS)).join('、')];
      }
      // Only an explicit failed review can turn full-video observations into
      // local edit proposals. User ranges and explicit highlights (including []) win.
      // An isolated observation is evidence available for this exact media version.
      // Its presence alone does not prove that the submitting agent reviewed independently.
      const visual = m.kind === 'video' && project.lineage?.shotObservation?.(m);
      const observation = settled.outcome === 'fail' && input.highlights === undefined &&
        !base?.highlights && !m.usableRanges?.length && visual;
      const suggested = observation?.highlights?.filter(r => r.end <= duration);
      const footageInput = suggested?.length ? {...input,highlights:suggested} : input;
      const checksToStore = { ...settled.checks, ...reviewFootage(m, footageInput, report, base),
        _provenance: { submittedBy: caller?.kind ?? 'unknown',
          ...(visual?.origin === 'isolated' && { isolatedObservationId: visual.findingId }),
          ...(base && { baseReviewId: base.id }) },
        ...(aestheticScorecard?.evaluated && { _aesthetic:aestheticScorecard }) };
      // Keep the actual ending independently from the bounded free-text note.
      // Long observations or a second marker in dialogue must not corrupt it.
      const observedAction = typeof input.observedAction === 'string' ? Array.from(input.observedAction.trim()).slice(0,400).join('') : '';
      if (observedAction || base?.observedAction) checksToStore._observedAction = observedAction || base.observedAction;
      if (typeof input.tailState === 'string' && input.tailState.trim())
        checksToStore._tailState=Array.from(input.tailState.trim()).slice(0,400).join('');
      else if (base?.tailState) checksToStore._tailState = base.tailState;
      const blindObs = [
        observedAction ? `实见动作：${observedAction}` : '',
        typeof input.heardLine === 'string' && input.heardLine.trim() ? `实听台词：${input.heardLine.trim().slice(0, 400)}` : '',
        typeof input.tailState === 'string' && input.tailState.trim() ? `实际镜尾：${input.tailState.trim().slice(0, 400)}` : ''
      ].filter(Boolean).join('；');
      const mergedNote = [typeof input.note === 'string' ? input.note.trim() : '', blindObs].filter(Boolean).join('\n').slice(0, 2000) || null;
      const reviewerTag = typeof input.reviewerModelId === 'string' && input.reviewerModelId.trim()
        ? 'model:' + input.reviewerModelId.trim().slice(0, 120)
        : (caller?.actor ?? null);
      const review = project.media.addReview(m.id, { reviewer: reviewerTag, method,
        baseReviewId: input.baseReviewId, tokenReceipt: input.tokenReceipt, requestHash, checks: checksToStore, overrides: settled.overrides, findings, outcome: settled.outcome, reasons: settled.reasons, note: mergedNote });
      let savedPerceptualFinding = null;
      if (project.lineage?.savePerceptualFinding && (input.perceptualFinding || settled.outcome === 'pass' || settled.outcome === 'fail')) {
        try {
          const priorVersion = project.media.listSlot(m.slot).versions.findLast(v => v.number < m.number);
          const priorFinding = project.lineage.listPerceptualFindings?.(m.slot, 5)?.find(f =>
            f.mediaId === priorVersion?.id && f.mediaSha256 === priorVersion?.digest) ?? null;
          const observedMods = [];
          if (m.kind === 'image' || m.kind === 'video') observedMods.push('visual');
          if ((m.kind === 'audio' || (m.kind === 'video' && report?.audio)) && (settled.checks?.sound?.conclusion === 'pass' || settled.checks?.sound?.conclusion === 'fail' || Boolean(input.heardLine))) {
            observedMods.push('audio');
          }
          const pseudoPacket = {
            operation: priorFinding || priorVersion ? 'compare_revision' : 'inspect',
            sameMediaSha256: Boolean(priorVersion && priorVersion.digest === m.digest),
            requiredModalities: m.kind === 'image' ? ['visual'] : (context.shot?.line ? ['visual', 'audio'] : ['visual']),
            currentExcerpt: { hasAudioStream: Boolean(report?.audio || m.kind === 'audio'), effectiveModality: report?.audio ? 'audiovisual' : 'visual', plan: { span: duration || 0 } },
            coverage: { start: 0, end: duration || 0, fps: 4, timelineOffset: 0, trimStart: 0 }
          };
          const rawPF = input.perceptualFinding && typeof input.perceptualFinding === 'object'
            ? input.perceptualFinding
            : {
                verdict: settled.outcome === 'pass' ? (priorFinding ? 'resolved' : 'pass') : 'fail',
                observedModalities: observedMods,
                summary: mergedNote || (settled.reasons || []).join('；') || settled.outcome,
                evidence: Object.entries(settled.checks || {})
                  .filter(([k, c]) => !k.startsWith('_') && c?.evidence)
                  .map(([k, c]) => ({ excerptRange: [0, Math.min(1, duration || 0)], issue: `${k}:${c.evidence}`, severity: c.conclusion === 'fail' ? 'fail' : 'info' }))
              };
          const guarded = applyPerceptualGuardrails(rawPF, pseudoPacket);
          savedPerceptualFinding = project.lineage.savePerceptualFinding({
            cacheKey: input.perceptualCacheKey || hash([m.id, m.digest, reviewerTag || 'agent', pseudoPacket.operation, REVIEW_KIT_VERSION]),
            slot: m.slot,
            mediaId: m.id,
            mediaSha256: m.digest,
            excerptSha256: m.digest,
            operation: pseudoPacket.operation,
            previousFinding: priorFinding?.id ?? null,
            verdict: guarded.verdict,
            modalities: guarded.observedModalities,
            coverage: { ...pseudoPacket.coverage, reviewer: reviewerTag, guardrailNotes: guarded.guardrailNotes },
            evidence: guarded.evidence,
            summary: guarded.summary
          });
          recordPerceptualBudgetUsage(project, { calls: 1, frames: m.kind === 'image' ? 1 : 6, audioSeconds: report?.audio ? (duration || 0) : 0, slot: m.slot });
        } catch {}
      }
      const slot = parseSlot(m.slot);
      if (settled.outcome === 'fail' && slot.use === 'first_frame' && !project.shotOptions().firstFrame) {
        return { projectId: project.manifest.projectId, media: m, review,
          ...(aestheticScorecard?.evaluated ? { aestheticScorecard } : {}),
          ...(aestheticScorecard?.repairPlan ? { aestheticRepairPlan: aestheticScorecard.repairPlan } : {}),
          next: '首帧图已关闭，读回本镜并继续准备视频。',
          decisionCall: {tool:'get_shot_media', args:{projectId:project.manifest.projectId, episode:slot.episode, shot:slot.shotId}} };
      }
      if (settled.outcome === 'pass' && m.state === 'candidate') {
        const runningDelivery = (slot.scope === 'shot' || slot.scope === 'episode')
          ? project.plans.plans().find(p => p.state === 'running' && p.template === 'delivery' && p.spec?.episode === slot.episode)
          : null;
        const oneClick = Boolean(project.policy?.('planDefaults')?.oneClickAuto);
        const isSampleShot = !oneClick && Boolean(runningDelivery?.spec?.sampleShot && runningDelivery.spec.sampleShot === slot.shotId && runningDelivery.spec.sampleConfirmed !== m.id);
        if (oneClick && !isSampleShot) {
          if (slot.scope === 'episode' && slot.use === 'final') {
            const audienceGate = evaluateAudienceGate(project, m, { plan: runningDelivery });
            if (!audienceGate.ready) {
              const decisionCall = audienceGate.step === 'viewer_cut'
                ? { tool: 'compose_episode', args: { projectId: project.manifest.projectId, episode: slot.episode, action: 'viewer_cut', mediaId: m.id, audience: { mode: 'preview', planKey: audienceGate.planKey } } }
                : audienceGate.step === 'compare'
                ? { tool: 'inspect_review_media', args: { projectId: project.manifest.projectId, episode: slot.episode, mediaId: m.id, compareMediaId: audienceGate.previewMediaId, evidence: 'audience' } }
                : { tool: 'inspect_review_media', args: { projectId: project.manifest.projectId, episode: slot.episode, mediaId: m.id, evidence: 'audience' } };
              return {
                projectId: project.manifest.projectId,
                media: m,
                review,
                autoAdopted: false,
                audienceGate,
                decisionCall,
                next: audienceGate.message
              };
            }
            project.media.decide(m.id, 'accepted', { actor: 'agent:one-click-auto', note: '一键成片已授权：常规审片与整片匿名观众盲看均通过，自动采纳交付' });
            m = project.media.getMedia(m.id);
            return {
              projectId: project.manifest.projectId,
              media: m,
              review,
              autoAdopted: true,
              ...(audienceGate.summary ? { audienceSummary: audienceGate.summary } : {}),
              next: '整集成片已通过常规审片与匿名观众盲看，并自动采纳交付。'
            };
          }
          project.media.decide(m.id, 'accepted', { actor: 'agent:one-click-auto', note: '一键成片已授权：审片通过自动采纳' });
          m = project.media.getMedia(m.id);
          if (slot.scope === 'asset' && ['portrait', 'sheet'].includes(slot.use)) {
            hooks.onAssetMediaAccepted?.(project, { slot, media: m, actor: 'agent:one-click-auto' });
          }
          let goldenAnchorsSaved = 0;
          if (slot.scope === 'shot' && (slot.use === 'first_frame' || slot.use === 'last_frame') && m.file && project.lineage?.saveVisualAnchor) {
            try {
              const b = storyboard(project, slot.episode, m.inputs?.planId);
              const tShot = (b?.shots ?? []).find(s => s.id === slot.shotId || String(s.seq) === String(slot.shotId)) ?? null;
              const cg = evaluateConfidenceGate({ review, aestheticScores: aestheticScorecard?.scores ?? null, shotTier: m.inputs?.costTier ?? 'standard_i2v', salvageEligible: false });
              if (tShot && cg?.autoAdopt) {
                const scoreAvg = aestheticScorecard?.evaluated ? aestheticScorecard.average : 4.5;
                const lightingTag = tShot.lighting ?? tShot.time_of_day ?? null;
                const angleTag = tShot.framing ?? null;
                for (const ch of tShot.characters ?? []) {
                  project.lineage.saveVisualAnchor({ assetName: ch, assetKind: 'character', angleTag, lightingTag, episode: slot.episode, shotId: tShot.id ?? String(slot.shotId), mediaId: m.id, frameFile: m.file, aestheticAvg: scoreAvg, actor: caller?.name ?? null });
                  goldenAnchorsSaved++;
                }
                if (tShot.scene) {
                  project.lineage.saveVisualAnchor({ assetName: tShot.scene, assetKind: 'scene', angleTag, lightingTag, episode: slot.episode, shotId: tShot.id ?? String(slot.shotId), mediaId: m.id, frameFile: m.file, aestheticAvg: scoreAvg, actor: caller?.name ?? null });
                  goldenAnchorsSaved++;
                }
              }
            } catch {}
          }
          return { projectId: project.manifest.projectId, media: m, review, autoAdopted: true,
            ...(goldenAnchorsSaved > 0 ? { goldenAnchorsSaved } : {}),
            next: slot.scope === 'episode' ? '整集成片已通过审片并自动采纳交付。' : '审片通过并已自动采纳，继续制作单或下一环节。' };
        }
        if (slot.scope === 'shot' && slot.use === 'video' && project.automationOptions().autoAdopt && !isSampleShot) {
          const projectLog = project.media.agreementLog();
          const wsLog = typeof workspaceTrustLog === 'function' ? (workspaceTrustLog() ?? []) : [];
          // 合并工作区级历史对照与当前项目对照（按 mediaId 去重，避免重复计数）。
          const seenMedia = new Set(projectLog.map(e => e.mediaId).filter(Boolean));
          const merged = [];
          let seqNo = 0;
          const pushPairs = (rows, skipSeen) => {
            const grouped = new Map();
            for (const e of rows) {
              const k = `${e.project}:${e.seq}`;
              if (!grouped.has(k)) grouped.set(k, {});
              const pair = grouped.get(k);
              if (e.self) pair.self = e;
              if (e.verdict) pair.verdict = e;
            }
            for (const pair of grouped.values()) {
              if (!pair.self || !pair.verdict) continue;
              const mid = pair.self.mediaId || pair.verdict.mediaId;
              if (skipSeen && mid && seenMedia.has(mid)) continue;
              seqNo++;
              merged.push({ project: 1, seq: seqNo, at: pair.self.at, self: pair.self.self });
              merged.push({ project: 1, seq: seqNo, at: pair.verdict.at, verdict: pair.verdict.verdict });
            }
          };
          pushPairs(wsLog, true);
          pushPairs(projectLog, false);
          const ag = agreement({ log: merged });
          if (ag.mayAdopt) {
            project.media.decide(m.id, 'accepted', { actor: 'agent:autonomy', note: `一致率 ${ag.rate}%（${ag.agreed}/${ag.pairs}），达到自主采纳标准并自动采纳` });
            m = project.media.getMedia(m.id);
            return { projectId: project.manifest.projectId, media: m, review, autoAdopted: true, agreement: ag,
              next: '审片通过且一致率达标，已自动采纳这一镜；继续下一镜。' };
          }
        }
      }
      // The user has repeatedly adopted takes that failed on exactly these items: show this take before paying for another.
      const oneClickFail = Boolean(project.policy?.('planDefaults')?.oneClickAuto);
      const cal = !oneClickFail && settled.outcome === 'fail' && slot.scope === 'shot' && slot.use === 'video' && m.state === 'candidate'
        ? calibrate(project.media.calibrationLog('shot/')) : null;
      const ask = cal && shouldAskUser(cal, settled.checks);
      if (ask) {
        return { projectId: project.manifest.projectId, media: m, review, askUser: ask, calibration: { summary: cal.summary },
          decisionCall: { tool: 'complete_task', args: { projectId: project.manifest.projectId, action: 'submit_for_review', type: 'media', versionId: m.id } },
          next: `这一版只在「${ask.labels.join('、')}」上未通过，而这类问题用户已 ${ask.overruled} 次照样采纳：先把这一版送审请用户定夺，不要直接重拍；用户退回再按意见返修。` };
      }
      const repair = settled.outcome === 'fail' && ['image', 'video'].includes(m.kind) && (slot.scope === 'asset' || slot.scope === 'shot') &&
        project.media.listSlot(m.slot).versions.at(-1)?.id === m.id && ['candidate','rejected'].includes(m.state)
        ? { projectId: project.manifest.projectId, repairMediaId: m.id, use: slot.use,
          ...(slot.scope === 'asset' ? { asset: slot.name, ...(m.inputs?.assetsRevisionId && { assetsRevisionId: m.inputs.assetsRevisionId }) }
            : { episode: slot.episode, shot: slot.shotId, ...(m.inputs?.planId && { planId: m.inputs.planId }) }) } : null;
      const failedShots = settled.outcome === 'fail' && slot.scope === 'episode'
        ? [...new Set([input.note, ...Object.values(settled.checks || {}).map(c => c.evidence)].filter(Boolean).join(' ').matchAll(/第\s*(\d+)\s*镜/g))].map(x => Number(x[1]))
        : [];
      const activeRedlines = (project.policy?.('planDefaults')?.redlines ?? []).filter(Boolean);
      let gap = null;
      let salvagePlan = null;
      let targetShot = null;
      if (slot.scope === 'shot') {
        try {
          const b = storyboard(project, slot.episode, m.inputs?.planId);
          const boardShots = b?.shots ?? [];
          targetShot = boardShots.find(s => s.id === slot.shotId || String(s.seq) === String(slot.shotId)) ?? null;
          if (repair && slot.use === 'video' && targetShot && versionMatchesShot(project,targetShot,m) === true)
            gap = actionGap(targetShot,review);
          if (repair && slot.use === 'video' && !gap) {
            const slotInfo = project.media.listSlot(m.slot);
            salvagePlan = evaluateAutoSalvage({
              projectId: project.manifest.projectId,
              media: m,
              episode: slot.episode,
              shot: targetShot,
              boardShots,
              checks: settled.checks,
              note: input.note ?? '',
              slotVersions: slotInfo.versions ?? []
            });
            // Timing and donor selection come from measured, marked footage.
            // Keyword estimates cannot authorize a cut or pick another version.
            if (['head_cut','tail_cut_zoom','splice_takes'].includes(salvagePlan?.strategy)) salvagePlan=null;
          }
        } catch {}
      }
      const confidenceGate = slot.scope === 'shot'
        ? evaluateConfidenceGate({
            review,
            aestheticScores: aestheticScorecard?.scores ?? null,
            shotTier: m.inputs?.costTier ?? 'standard_i2v',
            salvageEligible: Boolean(salvagePlan?.eligible)
          })
        : null;
      let goldenAnchorsSaved = 0;
      if (slot.scope === 'shot' && (slot.use === 'first_frame' || slot.use === 'last_frame') && settled.outcome === 'pass' && confidenceGate?.autoAdopt && targetShot && m.file && project.lineage?.saveVisualAnchor) {
        try {
          const scoreAvg = aestheticScorecard?.evaluated ? aestheticScorecard.average : 4.5;
          const lightingTag = targetShot.lighting ?? targetShot.time_of_day ?? null;
          const angleTag = targetShot.framing ?? null;
          for (const ch of targetShot.characters ?? []) {
            project.lineage.saveVisualAnchor({
              assetName: ch,
              assetKind: 'character',
              angleTag,
              lightingTag,
              episode: slot.episode,
              shotId: targetShot.id ?? String(slot.shotId),
              mediaId: m.id,
              frameFile: m.file,
              aestheticAvg: scoreAvg,
              actor: caller?.name ?? null
            });
            goldenAnchorsSaved++;
          }
          if (targetShot.scene) {
            project.lineage.saveVisualAnchor({
              assetName: targetShot.scene,
              assetKind: 'scene',
              angleTag,
              lightingTag,
              episode: slot.episode,
              shotId: targetShot.id ?? String(slot.shotId),
              mediaId: m.id,
              frameFile: m.file,
              aestheticAvg: scoreAvg,
              actor: caller?.name ?? null
            });
            goldenAnchorsSaved++;
          }
        } catch {}
      }
      const minimalRepairPatch = gap
        ? { faultType:'missing_action', preservePromptCore:true, suggestedAction:'restore_beat',
            minimalDelta:gap.target, sourceEvidence:gap.evidence }
        : settled.outcome === 'fail' && slot.scope === 'shot'
        ? buildMinimalRepairPatch({
            checks: settled.checks,
            note: input.note ?? '',
            shot: targetShot,
            salvagePlan
          })
        : null;
      const localRepairHint = !gap && repair && slot.scope === 'shot' && slot.use === 'video'
        ? {
          mediaId: m.id,
          tool: 'attach_media',
          ...(salvagePlan?.eligible ? { strategy: salvagePlan.strategy, salvageCall: salvagePlan.salvageCall ?? null } : {}),
          suggestion: salvagePlan?.eligible
            ? salvagePlan.reason
            : '首尾瑕疵、推镜或色偏可用 attach_media(repairFromMediaId, localRepair={headCut?, tailCut?, zoomEnd?, colorAnchor?}) 本地修补，不扣重拍额度。'
        }
        : null;
      return { projectId: project.manifest.projectId, media: m, review,
        ...(review.outcome === 'pending' && {reviewTemplate:pendingReviewTemplate(input.projectId, review, aestheticGateOn && m.kind === 'video')}),
        ...(savedPerceptualFinding ? { perceptualFinding: savedPerceptualFinding } : {}),
        ...(aestheticScorecard?.evaluated ? { aestheticScorecard } : {}),
        ...(aestheticScorecard?.repairPlan ? { aestheticRepairPlan: aestheticScorecard.repairPlan } : {}),
        ...(confidenceGate ? { confidenceGate } : {}),
        ...(goldenAnchorsSaved > 0 ? { goldenAnchorsSaved } : {}),
        ...(minimalRepairPatch ? { minimalRepairPatch } : {}),
        ...(salvagePlan?.eligible ? { salvagePlan, ...(salvagePlan.salvageCall ? { salvageCall: salvagePlan.salvageCall } : {}) } : {}),
        ...(repair && { repair }), ...(localRepairHint && { localRepairHint }), ...(activeRedlines.length && { activeRedlines }), ...(failedShots.length && { failedShots }),
        next: {
          pass: '审片通过：请用户在工作台采纳这一版',
          fail: gap ? gapMessage(gap) : salvagePlan?.eligible && salvagePlan.salvageCall
            ? `命中零费用自愈策略（${salvagePlan.strategy}）：${salvagePlan.reason}。可用 salvageCall 生成本地修补候选。`
            : salvagePlan?.eligible && salvagePlan.cutAdvice
              ? `${salvagePlan.reason}。建议保留本版进入剪辑覆画，避免重复消耗视频额度。`
              : localRepairHint ? '先判断是否可用 attach_media(repairFromMediaId, localRepair=...) 零费用修补；确需重拍再以 repair 参数调 prepare_generation。'
                : repair ? '本轮直接用 repair 参数调用 prepare_generation，按失败证据准备返修并展示下一步。'
                  : failedShots.length ? `成片未通过审片，涉及第 ${failedShots.join('、')} 镜；请按失败证据核对并返修对应镜头后重新合成。`
                    : '按失败证据和当前制作计划处理返修',
          pending: '证据不足，保持待审：' + settled.reasons.join('；')
        }[settled.outcome] };
    },

    // ── 本机配音与表演级角色试音台 (M5) ──
    async voiceCatalog() {
      const tools = locate();
      const sysVoices = await sayVoices();
      const kokoro = kokoroVoiceCatalog();
      const engines = [
        ...(kokoro.available ? ['kokoro'] : []),
        ...(tools.say ? ['macos-say'] : []),
        ...(tools.edgeTts ? ['edge-tts'] : []),
        ...(tools.windowsSapi ? ['windows-sapi'] : [])
      ];
      return {
        engines,
        defaultEngine: engines[0] ?? null,
        presets: VOICE_AUDITION_PRESETS,
        kokoro,
        edgeVoices: EDGE_TTS_VOICES,
        systemVoices: sysVoices.filter(v => /^zh_|^en_/.test(v.language)).map(v => ({ name: v.name, language: v.language }))
      };
    },
    async auditionCharacterVoice(input, caller) {
      const project = handle(input.projectId);
      const assetName = String(input.asset ?? '').trim();
      need(assetName, '缺少角色名称 asset');
      const preset = VOICE_AUDITION_PRESETS.find(p => p.id === input.presetId) ?? VOICE_AUDITION_PRESETS[0];
      const tools = locate();
      const kokoro = kokoroVoiceCatalog();
      const vr = voiceRouteSummary(project);
      const routedEngine = vr?.canLocalSynthesize ? vr.engine : null;
      const engine = input.engine ?? routedEngine ?? (kokoro.available ? 'kokoro' : tools.say ? 'macos-say' : tools.edgeTts ? 'edge-tts' : tools.windowsSapi ? 'windows-sapi' : null);
      if (!engine) throw new ProjectError('TOOL_MISSING', '本机没有可用离线语音引擎，请直接上传外部克隆音频作为角色声音样本');
      const sysVoices = engine === 'macos-say' ? await sayVoices() : [];
      const fallbackMac = sysVoices.find(v => v.language === 'zh_CN')?.name || sysVoices[0]?.name || 'Tingting';
      const routedVoice = vr?.canLocalSynthesize && vr.engine === engine ? vr.voice : null;
      const voice = input.voice || routedVoice || (engine === 'kokoro' ? KOKORO_DEFAULT_VOICE : engine === 'edge-tts' ? preset.edgeVoice : engine === 'macos-say' ? (sysVoices.some(v => v.name === preset.macVoice) ? preset.macVoice : fallbackMac) : 'default');
      const sampleText = (typeof input.sampleText === 'string' && input.sampleText.trim()) ? input.sampleText.trim().slice(0, 240) : preset.sampleLine;
      const extHint = engine === 'edge-tts' ? 'mp3' : 'wav';
      const rawOut = path.join(project.root, '.openbacklot/staging', `aud-raw-${randomUUID()}.${engine === 'macos-say' ? 'm4a' : extHint}`);
      const normWav = path.join(project.root, '.openbacklot/staging', `aud-${randomUUID()}.wav`);
      fs.mkdirSync(path.dirname(rawOut), { recursive: true });
      try {
        await synthesizeLocalVoice({ text: sampleText, voice, engine, output: rawOut });
        let bytes;
        let ext = 'wav';
        let mime = 'audio/wav';
        if (tools.ffmpeg) {
          // 规范化到 2.5–14 秒范围 WAV，满足 voiceSampleFormat（仅 MP3/WAV 且 2–15s）
          await runMediaTool('ffmpeg', [
            '-v', 'error', '-y', '-i', rawOut,
            '-af', 'apad=pad_dur=2.4,atrim=0:12',
            '-ar', '24000', '-ac', '1', normWav
          ], { step: 'voice_audition', timeoutMs: 30_000 });
          bytes = fs.readFileSync(normWav);
        } else {
          bytes = fs.readFileSync(rawOut);
          ext = engine === 'edge-tts' ? 'mp3' : 'wav';
          mime = engine === 'edge-tts' ? 'audio/mpeg' : 'audio/wav';
        }
        let media = null;
        if (input.bindToCast === true) {
          const pd = project.policy?.('planDefaults') ?? {};
          project.setPolicy?.('planDefaults', {
            voiceCast: { ...(pd.voiceCast ?? {}), [assetName]: voice },
            voiceCastEngines: { ...(pd.voiceCastEngines ?? {}), [assetName]: engine }
          }, caller?.actor ?? 'user:web');
        }
        if (input.attachAsSample === true) {
          const slot = assetSlot(assetName, 'voice_sample');
          media = project.media.addMedia(slot, bytes, {
            kind: 'audio', ext, mime, source: 'local-engine',
            actor: caller?.actor ?? 'user:web',
            inputs: { use: 'voice_sample', asset: assetName, engine, voice, presetId: preset.id, sampleText }
          });
        }
        return {
          ok: true,
          projectId: project.manifest.projectId,
          asset: assetName,
          engine,
          voice,
          presetId: preset.id,
          sampleText,
          boundToVoiceCast: input.bindToCast === true,
          ...(media ? { media } : {}),
          dataUrl: `data:${mime};base64,${bytes.toString('base64')}`
        };
      } finally {
        fs.rmSync(rawOut, { force: true });
        fs.rmSync(normWav, { force: true });
      }
    },
    async synthesizeVoice(input, caller) {
      const project = handle(input.projectId);
      const episode = episodeOf(input);
      const board = storyboard(project, episode, input.planId);
      const shot = board.shots.find(s => s.id === String(input.shot) || s.seq === Number(input.shot));
      if (!shot) throw new ProjectError('NOT_FOUND', '分镜里没有镜头 ' + input.shot);
      const rawText = typeof input.text === 'string' && input.text.trim() ? input.text.trim() : shot.line?.trim();
      need(rawText, `第 ${shot.seq} 镜没有台词，可传 text 指定要读的内容`);
      const directorObj = content.accepted(project, 'director')?.value ?? null;
      const tools = locate();
      const spokenShot = { ...shot, line: rawText };
      let voiceDirection = applyVoiceAdjustments(compileVoiceDirection(spokenShot, directorObj), input);
      const text = voiceDirection.cleanLine || rawText;
      let filters = voiceAudioFilters(voiceDirection);
      let warning = '';
      if (filters.length && !tools.ffmpeg) {
        if (input.speed != null || input.pauseBeforeMs != null || input.gainDb) {
          throw new ProjectError('TOOL_MISSING', '调整配音的语速、音量或停顿需要 FFmpeg，请先在媒体工具里配置。');
        }
        warning = '未检测到 FFmpeg，已按语音引擎原始节奏合成';
        voiceDirection = applyVoiceAdjustments(voiceDirection, { speed: 1, pauseBeforeMs: 0, gainDb: 0 });
        filters = [];
      }
      const voices = await sayVoices();
      const kokoro = kokoroVoiceCatalog();
      const vr = voiceRouteSummary(project);
      const pd = project.policy?.('planDefaults') ?? {};
      const castVoice = shot.speaker && Object.hasOwn(pd.voiceCast ?? {}, shot.speaker) ? pd.voiceCast[shot.speaker] : null;
      const castEngine = castVoice && Object.hasOwn(pd.voiceCastEngines ?? {}, shot.speaker) ? pd.voiceCastEngines[shot.speaker] : null;
      const routedEngine = vr?.canLocalSynthesize ? vr.engine : null;
      const explicitVoice = typeof input.voice === 'string' && input.voice.trim() ? input.voice.trim() : null;
      const voiceMatchesKokoro = Boolean(explicitVoice && (/^\d{1,5}$/.test(explicitVoice) || kokoro.voices.some(v => v.code === explicitVoice)));
      const voiceMatchesEdge = Boolean(explicitVoice && /^[a-z]{2,3}-[A-Z]{2}-/.test(explicitVoice));
      const inferredFromVoice = explicitVoice
        ? (voiceMatchesKokoro && kokoro.available ? 'kokoro'
          : voiceMatchesEdge && tools.edgeTts ? 'edge-tts'
          : tools.say ? 'macos-say' : tools.windowsSapi ? 'windows-sapi' : null)
        : null;
      const requestedEngine = input.engine
        ?? (explicitVoice == null ? (castEngine ?? routedEngine) : (routedEngine && ((routedEngine === 'kokoro' && voiceMatchesKokoro) || (routedEngine === 'edge-tts' && !/^\d{1,5}$/.test(explicitVoice)) || (routedEngine === 'macos-say' && !voiceMatchesKokoro && !voiceMatchesEdge) || (routedEngine === 'windows-sapi' && explicitVoice === 'default')) ? routedEngine : inferredFromVoice));
      const engine = requestedEngine ?? (kokoro.available ? 'kokoro' : tools.say ? 'macos-say' : tools.edgeTts ? 'edge-tts' : tools.windowsSapi ? 'windows-sapi' : null);
      if (!engine) throw new ProjectError('TOOL_MISSING', '本机没有可用的离线语音引擎（Kokoro / macOS say / edge-tts / Windows SAPI）；请导入录音，或在“Agent 与媒体工具”选择其他配音工具', { step: 'voice', stepLabel: stepLabel('voice') });
      const routedVoice = vr?.canLocalSynthesize && vr.engine === engine ? vr.voice : null;
      const voice = input.voice ?? (castEngine && engine !== castEngine ? null : castVoice) ?? routedVoice ?? pd.voiceName ?? (engine === 'kokoro' ? KOKORO_DEFAULT_VOICE : engine === 'macos-say' ? voices.find(v => v.language === 'zh_CN')?.name : engine === 'edge-tts' ? 'zh-CN-XiaoxiaoNeural' : 'default');
      // The system voice is not byte-for-byte repeatable, so the same engine, voice, text and emotion prosody count as one version.
      const slot = shotSlot(episode, shot.id, 'voice');
      const voiceKey = hash([engine, voice, text, voiceDirection.emotion, voiceDirection.speed, voiceDirection.pauseBeforeMs, voiceDirection.gainDb]);
      const prior = project.media.findByInput(slot, 'voiceKey', voiceKey);
      const postLipSync = evaluatePostLipSyncNeed(spokenShot, { voiceMode: 'replace' });
      if (prior && !input.force && prior.inputs?.fingerprint === fingerprint(shotInputs(shot))) {
        return { projectId: project.manifest.projectId, media: prior, duplicate: true, engine, voice, voiceDirection, postLipSync, ...(warning && { warning }), next: '同样的文字和音色已生成过，没有新建版本' };
      }
      const extHint = engine === 'edge-tts' ? 'mp3' : (engine === 'windows-sapi' || engine === 'kokoro') ? 'wav' : 'm4a';
      const out = path.join(project.root, '.openbacklot/staging', `say-${randomUUID()}.${extHint}`);
      const prosodyOut = path.join(project.root, '.openbacklot/staging', `say-prosody-${randomUUID()}.${extHint}`);
      try {
        const res = await synthesizeLocalVoice({ text, voice, engine, output: out });
        let finalAudioFile = out;
        if (filters.length) {
          const codecArgs = extHint === 'mp3' ? ['-c:a', 'libmp3lame', '-b:a', '128k'] : extHint === 'm4a' ? ['-c:a', 'aac', '-b:a', '128k'] : [];
          await runMediaTool('ffmpeg', ['-v', 'error', '-y', '-i', out, '-af', filters.join(','), ...codecArgs, prosodyOut], { step: 'voice_prosody', timeoutMs: 30_000 });
          finalAudioFile = prosodyOut;
        }
        const added = project.media.addMedia(slot, fs.readFileSync(finalAudioFile), { kind: 'audio', ext: res.ext, mime: res.mime, source: 'local-engine',
          actor: caller?.actor ?? null, inputs: { use: 'voice', ...(input.planId ? { planId: input.planId } : {}), engine: res.engine, voice: res.voice, text, voiceDirection, postLipSync, voiceKey, shotId: shot.id, seq: shot.seq, storyboardRevision: board.revision, fingerprint: fingerprint(shotInputs(shot)) },
          operationId: input.operationId });
        return { projectId: project.manifest.projectId, media: added, duplicate: added.duplicate, engine: res.engine, voice: res.voice, voiceDirection, postLipSync, ...(warning && { warning }),
          next: added.duplicate ? '同样的文字和音色已生成过，没有新建版本' : '已按情绪韵律生成配音候选，请在工作台试听后采纳' };
      } catch (error) { throw asProject(error, 'voice'); }
      finally { fs.rmSync(out, { force: true }); fs.rmSync(prosodyOut, { force: true }); }
    },

    // ── 合成 ──
    cutManifest(project, cut) { return plan(project, cut.spec.episode, 'final', null, cut); },
    async composeEpisode(input, caller) {
      const project = handle(input.projectId);
      const episode = episodeOf(input);
      const mode = input.mode ?? 'preview';
      need(Object.hasOwn(FORMATS, mode), 'mode 须为 preview（预览）/ trial（试剪）/ final（成片）');
      const cut = input.planId ? project.plans.plan(input.planId) : null;
      if (cut) {
        need(cut.template === 'delivery' && episode === cut.spec.episode && ['final', 'preview'].includes(mode) && (!input.force || mode === 'preview'), '制作单只支持本集 preview（Animatic）或 final 合成');
        if (cut.state !== 'running') throw new ProjectError('PLAN_NOT_RUNNING', '整集制作单未在运行');
      }
      let planned;
      try {
        planned = plan(project, episode, mode, mode === 'trial' ? input.shots : null, cut, input.voiceMix, {
          subtitleMode: input.subtitleMode,
          burnSubtitles: input.burnSubtitles,
          aspectFit: input.aspectFit,
          loudnorm: input.loudnorm,
          bgm: input.bgm,
          bgmVolume: input.bgmVolume,
          colorGradePreset: input.colorGradePreset,
          grainStrength: input.grainStrength,
          vignette: input.vignette,
          animatic: input.animatic,
          animaticMotion: input.animaticMotion,
          animaticSlate: input.animaticSlate,
          scratchVoice: input.scratchVoice,
          autoMix: input.autoMix,
          autoTrim: input.autoTrim,
          audioCrossfadeMs: input.audioCrossfadeMs,
          colorMatch: input.colorMatch,
          roomTone: input.roomTone,
          sceneTransition: input.sceneTransition,
          alignSubtitles: input.alignSubtitles,
          hardwareAccel: input.hardwareAccel,
          cutPlan: input.cutPlan,
          useCutPlan: input.useCutPlan,
          channelProfile: input.channelProfile,
          locale: input.locale,
          aiDisclosure: input.aiDisclosure
        });
      } catch (error) { throw asProject(error, 'check_inputs'); }
      const slot = episodeSlot(episode, mode);
      const existing = project.media.findByInput(slot, 'manifestDigest', planned.digest);
      // Actions already confirmed on source footage that this cut trimmed away. Read-only; absent when every one made it in.
      const cutCheck = media => {
        try {
          const [check] = media ? cutProblems(project, episode, storyboard(project, episode, cut?.id), media) : [];
          if (!check) return {};
          // 同一类剪辑问题本作品里以前是怎么处理的。没有先例、或用户关了“反馈整理”，就不附。
          let precedent = null;
          if (project.suggestions?.enabled?.() !== false) {
            try { precedent = precedentFor(repairCases(project, n => storyboard(project, n)), check.items?.[0]?.state, { skip: c => c.output === check.output && c.to === check.version }); } catch {}
          }
          return { cutCheck: { ...check, ...(precedent && { precedent }) } };
        } catch { return {}; }
      };
      const techSummaryOf = media => {
        if (!media?.inputs) return undefined;
        const inp = media.inputs;
        return {
          duration: inp.duration ?? null,
          channelProfile: inp.channelProfile ?? null,
          aiMetadataApplied: Boolean(inp.aiMetadataApplied),
          loudnormMode: inp.loudnormMode ?? (inp.loudnorm ? 'on' : 'off'),
          roomTone: inp.roomTone ?? 'none',
          subtitleMode: inp.subtitleMode ?? (inp.subtitles ? 'soft_srt' : 'none'),
          ...(inp.subtitleCraft && { subtitleCraft: inp.subtitleCraft }),
          burnedSubtitles: inp.burnedSubtitles ?? 0,
          alignedSubtitleShots: inp.alignedSubtitleShots ?? 0,
          shots: Array.isArray(inp.timeline) ? inp.timeline.length : null
        };
      };
      if (existing && !input.force) {
        return { projectId: project.manifest.projectId, reused: true, render: null, media: existing, warnings: planned.warnings,
          techSummary: techSummaryOf(existing), ...cutCheck(existing),
          message: `素材与上次${MODE_LABEL[mode]}完全相同，沿用第 ${existing.number} 版，没有重新生成` };
      }
      // The same inputs already rendering: join that job instead of starting another.
      const running = project.media.listRenders(episode).find(r => r.digest === planned.digest && r.state === 'running' && jobs.has(r.id));
      let render = running;
      if (!render) {
        render = project.media.createRender({ episode, mode, manifest: planned.manifest, digest: planned.digest, actor: caller?.actor ?? null });
        const controller = new AbortController();
        const promise = runRender(project, render, controller);
        jobs.set(render.id, { controller, promise });
      }
      const wait = Math.min(600, Math.max(0, Number(input.wait ?? 0)));
      const view = await waitFor(project, render.id, wait);
      return { projectId: project.manifest.projectId, reused: false, render: view, media: view.media, warnings: planned.warnings,
        ...(view.state === 'done' ? { techSummary: techSummaryOf(view.media), ...cutCheck(view.media) } : {}),
        message: view.state === 'done' ? `${MODE_LABEL[mode]}已生成第 ${view.media.number} 版` : view.state === 'running' ? `正在合成（${view.stepLabel}），可用 get_delivery 查看进度`
          : `合成停在“${view.error?.stepLabel ?? view.stepLabel}”：${view.error?.message ?? ''}` };
    },
    cancelRender(input, caller) {
      if (!caller?.canApprove && caller?.kind !== 'host') throw new ProjectError('FORBIDDEN', '无权中断渲染');
      const project = handle(input.projectId);
      const job = jobs.get(input.renderId);
      if (job) job.controller.abort();
      return { projectId: project.manifest.projectId, cancelled: Boolean(job), render: renderView(project, project.media.getRender(input.renderId)) };
    },
    getDelivery(input) {
      const project = handle(input.projectId);
      const episode = episodeOf(input);
      const receipts = project.lineage ? project.lineage.listQcReceipts({ targetType: 'delivery', episode, limit: 50 }) : [];
      const receiptByMedia = new Map();
      for (const r of receipts) if (!receiptByMedia.has(r.targetId)) receiptByMedia.set(r.targetId, r);
      const slots = Object.fromEntries(Object.keys(FORMATS).map(mode => {
        const list = project.media.listSlot(episodeSlot(episode, mode));
        return [mode, { label: MODE_LABEL[mode], accepted: list.accepted, versions: list.versions.map(v => ({ ...v,
          srt: v.inputs?.subtitles ? v.file.replace(/\.mp4$/, '.srt') : null,
          reviews: project.media.reviewsFor([v.id]).slice(-1),
          qcReceipt: receiptByMedia.get(v.id) ?? null })) }];
      }));
      const current = {};
      let previewNotice = null;
      for (const mode of ['preview', 'final']) {
        try {
          const planned = plan(project, episode, mode);
          current[mode] = planned.digest;
          if (mode === 'preview') {
            const candidates = [...new Set(planned.manifest.shots.filter(r => r.source.candidate).map(r => r.seq))];
            if (candidates.length) previewNotice = { candidates };
          }
        } catch (error) {
          if (mode === 'preview' && error.details?.reason === 'no_visual_source') previewNotice = { blocked: error.message };
        }
      }
      for (const [mode, s] of Object.entries(slots)) for (const v of s.versions) {
        let digest = current[mode];
        if (v.inputs?.planId) {
          try { digest = plan(project, episode, mode, null, project.plans.plan(v.inputs.planId)).digest; }
          catch { digest = null; }
        }
        v.upToDate = v.inputs?.oralCut || v.inputs?.viewerPlan ? null : digest ? v.inputs?.manifestDigest === digest : (v.inputs?.planId ? false : null);
      }
      const shotTrafficLight = summarizeShotTrafficLight(project, episode);
      const implicitDirectorTastes = summarizeImplicitDirectorTastes(project);
      let cutChecks = [];
      try { cutChecks = cutProblems(project, episode, storyboard(project, episode)); } catch {}
      const delivered = slots.final.accepted ? slots.final.versions.find(v => v.id === slots.final.accepted) : null;
      const audienceTarget = delivered ?? slots.final.versions.at(-1) ?? slots.preview.versions.at(-1) ?? null;
      const audienceSummary = audienceTarget ? readAudienceSummary(project, audienceTarget) : null;
      const degradedShots = shotTrafficLight?.degradedShots ?? [];
      return { projectId: project.manifest.projectId, episode, slots,
        ...(cutChecks.length ? { cutChecks } : {}),
        ...(previewNotice ? { previewNotice } : {}),
        // A failed or interrupted render only blocks while it still describes the current cut; once the inputs changed it is history.
        renders: project.media.listRenders(episode).map(r => ({ ...renderView(project, r),
          upToDate: current[r.mode] ? r.digest === current[r.mode] : null })),
        cutPlan: readCutPlan(project, episode),
        asrEngine: detectLocalAsr().engine,
        deliveryProfiles: listDeliveryProfiles(),
        qcReceipts: receipts.slice(0, 12),
        ...(shotTrafficLight ? { shotTrafficLight } : {}),
        ...(degradedShots.length ? { degradedShots } : {}),
        ...(audienceSummary ? { audienceSummary } : {}),
        ...(implicitDirectorTastes.length ? { implicitDirectorTastes } : {}),
        folder: `04-交付/E${String(episode).padStart(3, '0')}`,
        delivered };
    },
    getShotTrafficLight(project, episode) {
      return summarizeShotTrafficLight(project, episode);
    },
    readAudienceSummary(project, media) {
      return readAudienceSummary(project, media);
    },
    async verifyDelivery(input, caller = null) {
      const project = handle(input.projectId);
      const episode = episodeOf(input);
      let media = null;
      let mode = input.mode ?? null;
      if (input.mediaId) {
        media = project.media.getMedia(input.mediaId);
        const parsed = parseSlot(media.slot);
        need(parsed?.scope === 'episode' && parsed.episode === episode && (!mode || parsed.use === mode), '请指定本集对应模式的成片版本');
        mode = parsed.use;
      } else {
        const order = mode ? [mode] : ['final', 'trial', 'preview'];
        for (const m of order) {
          const list = project.media.listSlot(episodeSlot(episode, m));
          const hit = list.versions.find(v => v.id === list.accepted) ?? list.versions.at(-1);
          if (hit) { media = hit; mode = m; break; }
        }
      }
      if (!media) throw new ProjectError('NOT_FOUND', `第 ${episode} 集尚未找到可供质检的交付成片版本`);
      const videoFile = abs(project, media);
      const pdVerify = project.policy?.('planDefaults') ?? {};
      const defaultFinalProfile = (pdVerify.aspectRatio ?? 'portrait') !== 'portrait' ? 'broadcast-ebu-r128' : 'cn-microdrama-vertical';
      const defaultProfile = media.inputs?.channelProfile ?? (mode === 'final' ? defaultFinalProfile : 'preview-internal');
      const spec = resolveDeliveryProfile(input.channelProfile ?? defaultProfile, input.profileOverrides ?? null);
      const mobilePreview = async () => {
        try {
          const {contactSheet} = await buildEditContactSheet({ project, item:media, file:videoFile,
            plan:{motionOverlays:media.inputs?.timeline ?? [], subtitle:media.inputs?.subtitles},
            spec:{mode:'mobile_readability'}, safeAreaOverride:spec.safeArea });
          return {mobilePreview:contactSheet};
        } catch (error) {
          return {mobilePreview:{id:media.id,unavailable:true,reason:error.message}};
        }
      };
      const craft = media.inputs?.subtitleCraft;
      const review = async () => ({
        ...await mobilePreview(),
        ...(craft && {subtitleCraft:craft}),
        ...(media.inputs?.motionComic?.timing && {speechTiming:media.inputs.motionComic.timing})
      });
      const srtCandidate = media.inputs?.subtitles ? videoFile.replace(/\.mp4$/, '.srt') : null;
      const srtFile = input.srtFile ?? (srtCandidate && fs.existsSync(srtCandidate) ? srtCandidate : null);
      const persistedWaivers = [];
      const effectiveWaivers = [...persistedWaivers, ...(input.waivers ?? [])];
      const canUseCache = !input.force && !input.srtText && !input.srtFile && !effectiveWaivers.length && !input.profileOverrides && project.lineage;
      if (canUseCache) {
        const cached = project.lineage.findCachedQcReceipt({
          fileDigest: media.digest,
          profileId: spec.id,
          profileVersion: spec.version,
          ruleVersion: MASTER_QC_RULE_VERSION
        });
        if (cached?.targetId === media.id && cached.episode === episode && fs.existsSync(videoFile)) {
          return {
            projectId: project.manifest.projectId,
            episode,
            mode,
            mediaId: media.id,
            cached: true,
            receiptId: cached.id,
            ...await review(),
            receipt: cached.report
          };
        }
      }
      const receipt = await verifyMaster({
        videoFile,
        srtFile,
        srtText: input.srtText ?? null,
        profile: spec,
        waivers: effectiveWaivers,
        fileDigest: media.digest,
        fileVersion: `${MODE_LABEL[mode] ?? mode}第 ${media.number} 版 (${media.id})`
      });
      const saved = project.lineage
        ? project.lineage.saveQcReceipt({
            targetType: 'delivery',
            targetId: media.id,
            episode,
            fileDigest: receipt.file.digest ?? media.digest,
            profileId: receipt.profile.id,
            profileVersion: receipt.profile.version,
            ruleVersion: receipt.ruleVersion,
            verdict: receipt.verdict,
            report: receipt,
            actor: caller?.actor ?? null
          })
        : null;
      return {
        projectId: project.manifest.projectId,
        episode,
        mode,
        mediaId: media.id,
        cached: false,
        receiptId: saved?.id ?? null,
        ...await review(),
        receipt
      };
    },
    // Check both the board and accepted media at the point of saving. A
    // different take of the same duration can invalidate every earlier cut.
    chatCutHead(project, episode) {
      const board = storyboard(project, episode);
      const slots = board.shots.map(shot => ['video','voice','first_frame'].map(use => {
        const m = accepted(project, shotSlot(episode, shot.id, use));
        return m ? [m.id, m.digest, m.usableRanges] : null;
      }));
      const saved = readCutPlan(project, episode);
      if (!saved && fs.existsSync(cutPlanPath(project, episode))) throw new ProjectError('CONFLICT', '已有剪辑方案无法读取，本次不会覆盖。');
      const music = saved?.bgmTracks?.length ? null : selectedLocalScore(project, episode);
      const source = music ? [board.revision, slots, music.digest, music.volume] : [board.revision, slots];
      return { source: hash(source), plan: hash(saved) };
    },
    restoreChatCut(project, episode, original, expected) {
      const head = this.chatCutHead(project, episode);
      if (head.source !== expected.source || head.plan !== expected.plan) throw new ProjectError('CONFLICT', '素材或剪辑方案已变化，无法撤销。');
      if (original == null) clearCutPlan(project, episode);
      else {
        validateCutPlan(original, { episode });
        writeCutPlan(project, episode, original);
      }
      return hash(original);
    },
    async getCutPlan(input) {
      const project = handle(input.projectId);
      const episode = episodeOf(input);
      const cutPlan = readCutPlan(project, episode);
      const response = { projectId: project.manifest.projectId, episode, cutPlan, asrEngine: detectLocalAsr().engine };
      if (!input.timeline) return response;
      const board = storyboard(project, episode);
      const sources = [];
      let cursor = 0;
      const inspect = async () => {
        while (cursor < board.shots.length) {
          const i = cursor++;
          const shot = board.shots[i];
          if (input.alignSeq != null && Number(input.alignSeq) !== Number(shot.seq)) continue;
          const pick = use => accepted(project, shotSlot(episode, shot.id, use));
          const take = pick('video'), voice = pick('voice'), frame = pick('first_frame');
          let duration = Number(take?.inputs?.duration) || Number(shot.duration) || 3;
          let fps = 24, unavailable = false, hasAudio = false;
          if (take) {
            try {
              const info = await probe(project.media.mediaPath(take.id), { step: 'probe' });
              duration = info.video?.duration || info.duration || duration;
              fps = info.video?.fps || fps;
              hasAudio = Boolean(info.audio);
            } catch { unavailable = true; }
          }
          let alignment;
          if (input.alignSeq != null && shot.line && (voice || hasAudio)) {
            try {
              const offset = voice ? batchSubtitleCues(shot)?.cues?.[0]?.start || 0 : 0;
              const a = await alignDialogueToAudio({ file: project.media.mediaPath((voice || take).id),
                line: '', duration, offset, step: 'asr_align' });
              // VAD is acoustic evidence only. Never report proportional word guesses as ASR.
              if (a?.speechRanges?.length) alignment = { engine: a.engine, speechRanges: a.speechRanges,
                words: a.engine === 'ffmpeg-vad' ? [] : a.words };
            } catch { /* The editor flags a missing alignment and leaves the clip untouched. */ }
          }
          sources[i] = {
            ...(alignment ? { alignment } : {}),
            id: shot.id, seq: shot.seq, scene: shot.scene || '', line: shot.line || '', speaker: shot.speaker || '',
            duration: Number(duration.toFixed(3)), fps, hasAudio, unavailable,
            limit: voice ? null : shotLimit(shot), usableRanges: usableSegments(take?.usableRanges),
            audioLead: shot.audio_lead || 0, audioTail: shot.audio_tail || 0,
            videoId: take?.id ?? null, number: take?.number ?? null, voiceId: voice?.id ?? null, frameId: frame?.id ?? null
          };
        }
      };
      await Promise.all(Array.from({ length: Math.min(board.shots.length, 3) }, inspect));
      return { ...response, sources: sources.filter(Boolean), storyboardRevision: board.revision, planDigest: hash(cutPlan) };
    },
    async planCut(input, caller) {
      const project = handle(input.projectId);
      const episode = episodeOf(input);
      const board = storyboard(project, episode);
      const shots = board.shots;
      const directorView = project.view(contentTarget('director'));
      let directorObj = null;
      if (directorView.accepted) {
        try { directorObj = JSON.parse(Buffer.from(project.read(directorView.accepted).bytes).toString('utf8')); } catch {}
      }
      const cache = path.join(project.root, '.openbacklot/cache/render');
      fs.mkdirSync(cache, { recursive: true });
      const measurements = {};
      const speechAlignments = {};
      const usableRangesByShot = {};
      const diagnostics = [];

      const inspectOne = async shot => {
        const key = shot.id ?? String(shot.seq);
        const take = accepted(project, shotSlot(episode, shot.id, 'video'))
          ?? project.media.listSlot(shotSlot(episode, shot.id, 'video')).versions.at(-1) ?? null;
        const voice = accepted(project, shotSlot(episode, shot.id, 'voice'))
          ?? project.media.listSlot(shotSlot(episode, shot.id, 'voice')).versions.at(-1) ?? null;
        if (take?.usableRanges?.length) usableRangesByShot[key] = take.usableRanges;

        let report = null;
        if (take) {
          const srcFile = abs(project, take);
          if (fs.existsSync(srcFile)) {
            const mCache = path.join(cache, `ms-${take.digest ?? take.id}.json`);
            if (fs.existsSync(mCache)) { try { report = JSON.parse(fs.readFileSync(mCache, 'utf8')); } catch {} }
            if (!report) {
              try {
                report = await measure(srcFile, { step: 'measure' });
                fs.writeFileSync(mCache, JSON.stringify(report));
              } catch {}
            }
            if (report) measurements[key] = report;
          }
        }
        let align = null;
        const audioFile = voice ? abs(project, voice) : (take ? abs(project, take) : null);
        if (shot.line?.trim() && audioFile && fs.existsSync(audioFile)) {
          try {
            align = await alignDialogueToAudio({
              file: audioFile,
              line: shot.line,
              asrRunner: hooks.asrRunner ?? null,
              step: 'asr_align'
            });
            if (align) speechAlignments[key] = align;
          } catch {}
        }
        diagnostics.push({
          seq: shot.seq,
          shotId: shot.id,
          hasVideo: Boolean(take),
          hasVoice: Boolean(voice),
          duration: report?.video?.duration ?? report?.duration ?? Number(shot.duration) ?? null,
          blackCount: report?.video?.blackIntervals?.length ?? 0,
          freezeCount: report?.video?.freezeIntervals?.length ?? 0,
          silenceCount: report?.audio?.silences?.length ?? 0,
          speechRanges: align?.speechRanges ?? [],
          usableRanges: take?.usableRanges ?? []
        });
      };

      const conc = Math.min(3, Math.max(1, shots.length));
      let idx = 0;
      await Promise.all(Array.from({ length: conc }, async () => {
        while (idx < shots.length) {
          const i = idx++;
          await inspectOne(shots[i]);
        }
      }));
      diagnostics.sort((a, b) => a.seq - b.seq);

      const hasDubVoiceByShot = {};
      for (const d of diagnostics) hasDubVoiceByShot[d.shotId ?? String(d.seq)] = Boolean(d.hasVoice);
      const libItems = typeof listLibraryItems === 'function' ? (listLibraryItems({ category: 'sfx' }) ?? []) : [];
      const cutPlan = generateAutoCutPlan({
        episode,
        shots,
        measurements,
        speechAlignments,
        usableRangesByShot,
        director: directorObj,
        libraryItems: libItems,
        options: {
          autoTrim: input.autoTrim,
          jlCut: input.jlCut,
          hasDubVoiceByShot,
          transitions: input.transitions,
          sceneTransition: input.sceneTransition,
          colorMatch: input.colorMatch,
          roomTonePreset: input.roomTonePreset ?? input.roomTone,
          alignSubtitles: input.alignSubtitles,
          audioCrossfadeMs: input.audioCrossfadeMs
        }
      });
      if (input.save !== false) {
        writeCutPlan(project, episode, cutPlan);
      }
      return {
        projectId: project.manifest.projectId,
        episode,
        saved: input.save !== false,
        asrEngine: detectLocalAsr().engine,
        cutPlan,
        diagnostics,
        message: `已生成第 ${episode} 集 AI 粗剪方案：裁切 ${cutPlan.summary?.trimmedShots ?? 0} 镜（共省 ${cutPlan.summary?.totalTrimmedSeconds ?? 0}s）、J/L-Cut ${cutPlan.summary?.jlCutCount ?? 0} 处、转场 ${cutPlan.summary?.transitionCount ?? 0} 处、匹配音效 ${cutPlan.summary?.matchedSfxCount ?? 0} 条。`
      };
    },
    saveCutPlan(input) {
      const project = handle(input.projectId);
      const episode = episodeOf(input);
      if (input.clear) {
        clearCutPlan(project, episode);
        return { projectId: project.manifest.projectId, episode, cleared: true, cutPlan: null, message: `已清除第 ${episode} 集剪辑方案` };
      }
      let validated;
      try {
        validated = validateCutPlan(input.cutPlan ?? input, { episode });
        if (validated.timeline) {
          const board = storyboard(project, episode);
          if (validated.storyboardRevision && validated.storyboardRevision !== board.revision) throw new Error('分镜已经更新，请重新打开时间轴核对后保存');
          if (input.expectedDigest && input.expectedDigest !== hash(readCutPlan(project, episode))) throw new Error('剪辑方案已被其他窗口更新，本次没有覆盖。请先重新打开时间轴核对');
          resolveTimelineClips(validated, board);
          validated.updatedAt = new Date().toISOString();
        }
      } catch (err) {
        throw new ProjectError('INVALID', err.message);
      }
      writeCutPlan(project, episode, validated);
      return {
        projectId: project.manifest.projectId,
        episode,
        cutPlan: validated,
        planDigest: hash(validated),
        message: `已保存第 ${episode} 集剪辑方案（${validated.shots.length} 镜），后续合成与非编导出将自动应用。`
      };
    },
    async exportNle(input) {
      const project = handle(input.projectId);
      const episode = episodeOf(input);
      const formatName = input.format ?? 'fcpxml';
      need(['fcpxml', 'otio', 'jianying'].includes(formatName), '非编工程格式须为 fcpxml、otio 或 jianying');
      const mode = input.mode ?? 'preview';
      need(['preview', 'trial', 'final'].includes(mode), 'mode 须为 preview、trial 或 final');
      const planned = plan(project, episode, mode, mode === 'trial' ? input.shots : null, null, input.voiceMix);
      const format = formatFor(mode, project.policy?.('planDefaults')?.aspectRatio ?? 'portrait');

      const items = [];
      const durations = [];
      for (const row of planned.manifest.shots) {
        let sourceFile = null, sourceDuration = null, hasAudio = false, sourceWidth = null, sourceHeight = null;
        let duration = Number(row.source.duration) || Number(row.plannedDuration) || 3;
        if (row.source.kind === 'video') {
          const m = project.media.getMedia(row.source.mediaId);
          sourceFile = abs(project, m);
          if (fs.existsSync(sourceFile)) {
            try {
              const info = await probe(sourceFile, { step: 'probe' });
              sourceDuration = info.video?.duration ?? info.duration ?? duration;
              sourceWidth = info.video?.width ?? null;
              sourceHeight = info.video?.height ?? null;
              hasAudio = Boolean(info.audio);
              const left = sourceDuration - (row.start ?? 0);
              duration = row.limit && row.limit < left ? row.limit : left;
            } catch {}
          }
        } else if (row.source.kind === 'image') {
          const m = project.media.getMedia(row.source.mediaId);
          sourceFile = abs(project, m);
        }

        let voiceFile = null, voiceDuration = null;
        if (row.voice) {
          const vm = project.media.getMedia(row.voice.mediaId);
          voiceFile = abs(project, vm);
          if (fs.existsSync(voiceFile)) {
            try {
              const vi = await probe(voiceFile, { step: 'probe' });
              voiceDuration = vi.audio?.duration ?? vi.duration ?? duration;
              const off = Math.max(0, Number(row.voiceOffset) || 0);
              if (!row.timelineClip && off + voiceDuration + 0.25 > duration) duration = off + voiceDuration + 0.25;
            } catch {}
          }
        }

        const overlays = [];
        if (row.motionOverlay?.mediaId) {
          const om = project.media.getMedia(row.motionOverlay.mediaId);
          const ovFile = om ? abs(project, om) : null;
          if (ovFile && fs.existsSync(ovFile)) {
            let ovW = null, ovH = null, ovDur = null, ovStill = false, ovAudio = false;
            try {
              const oi = await probe(ovFile, { step: 'probe' });
              ovW = oi.video?.width ?? null;
              ovH = oi.video?.height ?? null;
              ovDur = oi.video?.duration ?? oi.duration ?? null;
              ovStill = oi.kind === 'image' || /\.(png|jpe?g|webp)$/i.test(ovFile);
              ovAudio = Boolean(oi.audio);
            } catch {}
            const ovStart = Math.max(0, Number(row.motionOverlay.start) || 0);
            overlays.push({
              absSrc: ovFile,
              still: ovStill,
              width: ovW,
              height: ovH,
              duration: ovDur,
              hasAudio: ovAudio,
              start: ovStart,
              end: ovDur ? Math.min(duration, ovStart + ovDur) : duration
            });
          }
        }

        durations.push(duration);
        items.push({
          seq: row.seq,
          id: row.id,
          duration: row.speed && row.source.kind === 'video' ? Number((duration / row.speed).toFixed(3)) : duration,
          sourceStart: row.start ?? 0,
          speed: row.speed ?? 1,
          audioLead: row.audioLead ?? 0,
          audioTail: row.audioTail ?? 0,
          transitionIn: row.transitionIn ?? null,
          note: row.note ?? '',
          sourceFile,
          sourceKind: row.source.kind,
          sourceDuration,
          width: sourceWidth,
          height: sourceHeight,
          hasAudio,
          voiceFile,
          voiceOffset: row.voiceOffset ?? 0,
          voiceDuration,
          overlays,
          line: row.line ?? '',
          cues: row.cues ?? null,
          alignedCues: row.alignedCues ?? null
        });
      }

      const effDurations = items.map(it => it.duration);
      const startTimes = [];
      let curT = 0;
      for (const d of effDurations) { startTimes.push(curT); curT += d; }
      const nleSfxTracks = [...(planned.manifest.sfxTracks ?? [])];
      planned.manifest.shots.forEach((row, i) => {
        for (const sc of row.sfxCues ?? []) {
          nleSfxTracks.push({ ...sc, at: Number(((startTimes[i] ?? 0) + (Number(sc.offset) || 0)).toFixed(3)) });
        }
      });
      const nleBgmTracks = planned.manifest.bgmTracks?.length
        ? planned.manifest.bgmTracks
        : (planned.manifest.bgm ? [{ ...planned.manifest.bgm, start: 0, end: curT }] : []);

      const srtText = buildSrt(planned.manifest.shots, effDurations);
      const pkg = exportNlePackage({
        projectTitle: project.manifest.title,
        episode,
        mode,
        formatName,
        format,
        items,
        srtText,
        sfxTracks: nleSfxTracks,
        bgmTracks: nleBgmTracks,
        cutPlan: planned.cutPlan ?? null,
        copyMedia: Boolean(input.copyMedia)
      });
      const savedPath = `04-交付/E${String(episode).padStart(3, '0')}/${pkg.filename}`;
      project.writeDerived(savedPath, pkg.bytes);
      return {
        projectId: project.manifest.projectId,
        episode,
        mode,
        savedPath,
        ...pkg
      };
    },
    async patchDeliverySubtitles(input, caller) {
      if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', '只有本机用户可以在工作台直接编辑交付字幕');
      const project = handle(input.projectId);
      const episode = episodeOf(input);
      const mode = input.mode ?? 'final';
      need(['preview', 'trial', 'final'].includes(mode), 'mode 须为 preview、trial 或 final');
      const slot = episodeSlot(episode, mode);
      const list = project.media.listSlot(slot);
      const base = input.mediaId
        ? list.versions.find(v => v.id === input.mediaId)
        : (list.versions.find(v => v.id === list.accepted) ?? list.versions.at(-1));
      if (!base) throw new ProjectError('NOT_FOUND', '找不到可编辑字幕的交付视频版本');

      const srcFile = abs(project, base);
      if (!fs.existsSync(srcFile)) throw new ProjectError('NOT_FOUND', '交付视频源文件不存在');

      let srtText = '';
      if (typeof input.srt === 'string') {
        need(input.srt.length <= 200_000, '字幕内容过长');
        srtText = input.srt.replace(/\r\n/g, '\n').trim();
      } else if (Array.isArray(input.cues)) {
        const stamp = sec => {
          const ms = Math.max(0, Math.round((Number(sec) || 0) * 1000));
          const pad = (n, w = 2) => String(n).padStart(w, '0');
          return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
        };
        const lines = [];
        input.cues.forEach((cue, i) => {
          const text = String(cue?.text ?? '').trim();
          if (!text) return;
          const start = Math.max(0, Number(cue.start) || 0);
          const end = Math.max(start + 0.1, Number(cue.end) || start + 1);
          lines.push(`${lines.length + 1}\n${stamp(start)} --> ${stamp(end)}\n${text}`);
        });
        srtText = lines.join('\n\n');
      } else {
        throw new ProjectError('INVALID', '请提供 srt 文本或 cues 字幕数组');
      }

      const style = input.style && typeof input.style === 'object'
        ? {
            fontSize: Math.min(96, Math.max(12, Number(input.style.fontSize) || 28)),
            position: ['bottom', 'middle', 'top'].includes(input.style.position) ? input.style.position : 'bottom',
            marginV: Math.min(300, Math.max(8, Number(input.style.marginV) || 48))
          }
        : (base.inputs?.subtitleStyle ?? null);

      const staging = path.join(project.root, '.openbacklot/staging', 'sub-' + randomUUID());
      fs.mkdirSync(staging, { recursive: true });
      try {
        const srtFile = path.join(staging, 'edited.srt');
        const outFile = path.join(staging, 'out.mp4');
        if (srtText) fs.writeFileSync(srtFile, srtText + '\n', 'utf8');
        try {
          await remuxSubtitles({ input: srcFile, srt: srtText ? srtFile : null, output: outFile, step: 'subtitles' });
        } catch (error) {
          throw asProject(error, 'subtitles');
        }
        const nextInputs = {
          ...(base.inputs ?? {}),
          subtitles: Boolean(srtText),
          subtitlesEdited: true,
          editedFromMediaId: base.id,
          ...(style ? { subtitleStyle: style } : {})
        };
        const added = project.media.addMedia(slot, fs.readFileSync(outFile), {
          kind: 'video',
          ext: 'mp4',
          mime: 'video/mp4',
          source: 'edit',
          actor: caller.actor ?? 'user:web',
          inputs: nextInputs,
          sidecar: srtText ? { ext: 'srt', bytes: Buffer.from(srtText + '\n', 'utf8') } : null,
          operationId: input.operationId
        });
        let autoAdopted = false;
        if (!added.duplicate && caller.kind === 'user' && caller.canApprove) {
          project.media.decide(added.id, 'accepted', { actor: caller.actor, expectedCurrent: list.accepted ?? null, note: '工作台字幕直改' });
          autoAdopted = true;
        }
        return {
          projectId: project.manifest.projectId,
          episode,
          mode,
          media: project.media.getMedia(added.id),
          srt: srtText,
          autoAdopted
        };
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    }
  };
}
