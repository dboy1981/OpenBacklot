// Project-level kickoff and anti-interruption policies stored in project_policies.
export const ASPECT_RATIO_OPTIONS = ['portrait', 'landscape', 'cinema_21_9', 'square'];
export const DELIVERY_PROFILE_OPTIONS = ['cn-microdrama-vertical', 'global-vertical-ott', 'broadcast-ebu-r128', 'preview-internal'];
export const COLOR_GRADE_PRESETS = ['none', 'natural_film', 'cold_noir', 'warm_cinema', 'amber_teal', 'desaturated_realism'];
export const ROOM_TONE_OPTIONS = ['none', 'auto', 'indoor_quiet', 'warm_room', 'night_wind', 'rain_soft', 'city_distant'];
export const SCENE_TRANSITION_OPTIONS = ['none', 'fadeblack', 'dissolve', 'fade', 'wipeleft', 'smoothleft', 'wipeup'];
export const ANIMATIC_GATE_OPTIONS = ['off', 'optional', 'before_video'];

export function ratioStringOf(aspectRatio = 'portrait') {
  if (aspectRatio === 'landscape') return '16:9';
  if (aspectRatio === 'cinema_21_9') return '21:9';
  if (aspectRatio === 'square') return '1:1';
  return '9:16';
}

export function aspectRatioFromString(value) {
  const raw = String(value ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!raw) return null;
  if (['portrait', '9:16', '9/16'].includes(raw) || raw.includes('竖屏') || raw.includes('竖构图')) return 'portrait';
  if (['landscape', '16:9', '16/9'].includes(raw) || (raw.includes('横屏') && !raw.includes('21:9') && !raw.includes('宽银幕'))) return 'landscape';
  if (['cinema_21_9', '21:9', '21/9', '2.39:1', '2.35:1', '2.4:1'].includes(raw) || raw.includes('21:9') || raw.includes('宽银幕') || raw.includes('变形宽')) return 'cinema_21_9';
  if (['square', '1:1', '1/1'].includes(raw) || raw.includes('方形')) return 'square';
  return null;
}

export const POLICY_KEYS = [
  'kickoff',
  'localAssetPolicy',
  'retryPolicy',
  'firstFramePolicy',
  'previzPolicy',
  'assetPrepPolicy',
  'planDefaults'
];

export const DEFAULT_POLICIES = {
  kickoff: {
    completed: false,
    preset: null,
    tier: null, // 'beginner' | 'advanced' | 'pro' — the one choice the kickoff asks for
    localOnly: false, // independent switch: local material only, nothing leaves this computer
    completedAt: null,
    notes: ''
  },
  localAssetPolicy: {
    mode: 'prefer_local', // 'prefer_local' | 'strict_local_only' | 'ai_always'
    conflict: 'ask', // 'ask' | 'latest'
    autoClaimSupplied: true,
    suppliedRules: [] // [{ id, name, kind, role, assetName?, episode?, shot? }]
  },
  retryPolicy: {
    shotChances: 3, // 1..10
    exemptTransientCount: 2, // 0..5
    faceRejectFallback: 'ask', // 'ask' | 'retry_no_face'
    fallbackToBestOnExhaust: false // auto-select highest-scoring playable candidate on exhaust
  },
  firstFramePolicy: {
    mode: 'off', // 'off' | 'independent_only' | 'on'
    stillMode: 'disabled', // 'disabled' | 'complex_shots' | 'on' (independent of previzPolicy.videoMode)
    tailFrameMode: 'off', // 'off' | 'complex_shots' | 'on' (First-Last Frame I2V)
    frameOrder: 'tail_first', // 'first_only' | 'tail_first' (draw last_frame first, then peel first_frame)
    autoAdvanceAfterPass: false
  },
  previzPolicy: {
    videoMode: 'disabled', // 'disabled' | 'on_failure' | 'complex_shots' | 'always'
    spatialFailThreshold: 2, // 1..5
    maxPrevizPerShot: 1 // 1..3 hard cap per shot to prevent multi-pass Blender token loops
  },
  assetPrepPolicy: {
    sheetMode: 'off', // 'off' | 'lead_only' | 'all'
    sceneViewMode: 'by_shot', // 'by_shot' | 'main_only'
    missingRefMode: 'block', // 'block' | 'text_fallback'
    ownAssets: 'ask', // 'ask'（设定库定稿后问一次）| 'ai' | 'own' | 'mixed'
    castReview: 'user' // 'user'（角色与场景图须用户确认后才用于出片）| 'auto'（审片通过即用）
  },
  planDefaults: {
    maxInitialMode: 'match_board', // 'match_board' | 'custom'
    maxInitialCustom: 8, // 1..1000
    maxRetakesMode: 'default', // 'default' | 'none' | 'quarter' | 'half' | 'full' | 'custom'
    maxRetakesCustom: 0, // 0..1000
    sampleMode: 'none', // 'none' | 'first' | 'smart' | 'custom'
    sampleSeqCustom: 1, // 1..999
    defaultMaxCalls: 6, // 1..200
    episodeMaxCalls: 60, // 5..1000 per-episode media call ceiling in autonomous mode
    totalMaxCalls: 240, // 5..5000 total project media call ceiling in autonomous mode
    voiceMode: 'original', // 'original' | 'local'
    voiceName: null, // optional default voice name (e.g. macOS say voice)
    voiceMix: 'replace', // 'replace' | 'duck' | 'keep_ambient'
    voiceCast: {}, // { [characterName]: voiceName }
    voiceCastEngines: {}, // 旧作品只存音色名，未指定的角色沿用默认引擎。
    subtitleMode: 'soft_srt', // 'soft_srt' | 'burn_in' | 'srt_only' | 'none'
    aspectFit: 'pad', // 'pad' | 'crop'
    loudnorm: false, // EBU R128 loudness normalization on episode audio
    colorGradePreset: 'none', // 'none' | 'natural_film' | 'cold_noir' | 'warm_cinema' | 'amber_teal' | 'desaturated_realism'
    grainStrength: 0, // 0..15 subtle film grain applied during episode post-processing
    vignette: false, // gentle lens vignette to reduce flat AI lighting
    animaticMotion: false, // apply camera-aware Ken Burns motion to still first-frame / slate previews (Animatic)
    animaticGate: 'off', // 'off' | 'optional' | 'before_video' (require 0-cost Animatic preview before paid video generation)
    animaticScratchVoice: true, // synthesize cached 0-cost local scratch voiceover for unvoiced dialogue shots in Animatic preview
    autoTrim: false, // automatically trim head/tail black frames, freezes, and excess silence
    audioCrossfadeMs: 0, // 0..80ms micro audio fade at shot edges to eliminate clicks/pops
    colorMatch: false, // shot-to-shot color matching within each scene
    roomTonePreset: 'none', // 'none' | 'auto' | 'indoor_quiet' | 'warm_room' | 'night_wind' | 'rain_soft' | 'city_distant'
    sceneTransition: 'none', // 'none' | 'fadeblack' | 'dissolve' | 'fade' | 'wipeleft' | 'smoothleft' | 'wipeup'
    alignSubtitles: false, // align subtitles to detected speech intervals (local Whisper / FFmpeg VAD)
    hardwareAccel: true, // prefer VideoToolbox hardware encoder on preview/trial renders
    bgmLibraryId: null, // optional global library bgm itemId
    bgmVolume: 0.16, // 0.02..1.0 background music level before ducking
    batchPolicy: 'auto', // 'auto' | 'force_single' | 'prefer_batch'
    parallelShots: 3, // 1..6 bounded concurrent execution for independent shots (tail-dependent shots stay sequential)
    firstFrameBatchSize: 4, // 1..6 pack independent first-frame/last-frame shots into a single batch worker
    reviewBatchSize: 3, // 1..6 pack multiple pending blind reviews of the same use into one isolated review worker
    workerModelRouting: 'tiered', // 'tiered' (fast/balanced/arbitrator by step complexity) | 'inherit'
    reviewMaxFollowups: 1, // 0..3 hard cap on followup frame zooms per shot review
    machineAutoFail: true, // zero-token L1 deterministic fail on black/flicker shortCircuit without spawning LLM reviewer
    mainChatGuard: 'delegate', // 'delegate' (long chats must hand heavy steps to a fresh task) | 'warn'
    maxTokensPerShot: 3000000, // 0..100000000 per-shot LLM token circuit-breaker on retakes (0 = unlimited)
    maxTokensPerEpisode: 25000000, // 0..500000000 per-episode LLM token guardrail (0 = unlimited)
    dialoguePolicy: 'auto', // 'auto' | 'native_audio' | 'tts_dub'
    sceneViewTemplate: 'auto', // 'auto' | 'master_only' | 'shot_reverse' | 'full_coverage'
    mediaStylePreset: { medium: '', tone: '', era: '', pacingArchetype: '', costumeLock: '' },
    deliveryProfile: 'cn-microdrama-vertical', // 'cn-microdrama-vertical' | 'global-vertical-ott' | 'broadcast-ebu-r128' | 'preview-internal'
    tensionArchetype: null, // optional override from TENSION_ARCHETYPE_OPTIONS
    seriesArcPreset: null, // optional id from SERIES_ARC_OPTIONS
    audioTensionPreset: null, // optional id from AUDIO_TENSION_OPTIONS
    multiModelRouting: false, // enable shot-risk multi-model routing matrix recommendations
    craftAdvice: true, // send matching craft advice (K01…) with writing guides and stage inspection
    craftPaused: [], // craft knowledge ids withdrawn for this work, e.g. ['K02']
    autoDirector: false, // include AV-DTE director step automatically in prepare plans
    calibrationMode: 'none', // 'none' | 'bible_only' | 'visual_lock' | 'bible_and_sample'
    calibratedAt: null,
    discoveredCapabilities: null,
    aspectRatio: 'portrait', // 'portrait' | 'landscape' | 'cinema_21_9' | 'square'
    deliveryResolution: '720p', // '720p' | '1080p_upscale'
    budgetWarnRatio: 0.8, // 0.5..0.99
    enforceTextGate: false, // require submitGate pass on high-risk shots before reserve
    aestheticGate: false, // require 6-dim aesthetic scorecard pass in record_review
    audienceGate: 'advisory', // 'off' | 'advisory' | 'required' (whole-film anonymous audience review before final auto-delivery)
    murchPriority: 'balanced', // 'emotion_first' | 'balanced' | 'continuity_strict'
    redlines: [], // project-level hard constraints / supervisor redlines
    reviewMode: 'minimal', // 'minimal' | 'milestones' | 'every_step' | 'auto_all'
    allowHostEvidenceReview: true,
    autoChainEpisodes: false, // auto start delivery Ep 1 -> N after previous finishes
    oneClickAuto: false, // full zero-touch end-to-end autonomy after prerequisite check
    runMode: 'chat' // 'chat'（在发起的对话里连续制作）| 'background'（另开一个 Cindy 任务后台挂机）
  }
};

export const KICKOFF_PRESETS = {
  cinema_quality: {
    id: 'cinema_quality',
    label: '影视精品版（首帧即实拍 + 电影级后期）',
    summary: '质量优先推荐：强制单镜首帧图锁定构图与光影、复杂镜启用首尾帧、主角配三视图、取消强制长连场保留剪辑造演技、开启全片统一调色/微胶片颗粒/暗角与响度统一，拒绝烂片兜底。',
    policies: {
      localAssetPolicy: { mode: 'prefer_local', conflict: 'latest', autoClaimSupplied: true },
      retryPolicy: { shotChances: 4, exemptTransientCount: 2, faceRejectFallback: 'ask', fallbackToBestOnExhaust: false },
      firstFramePolicy: { mode: 'on', stillMode: 'disabled', tailFrameMode: 'complex_shots', frameOrder: 'tail_first', autoAdvanceAfterPass: true },
      previzPolicy: { videoMode: 'disabled', spatialFailThreshold: 2, maxPrevizPerShot: 1 },
      assetPrepPolicy: { sheetMode: 'lead_only', sceneViewMode: 'by_shot', missingRefMode: 'block', ownAssets: 'ask', castReview: 'user' },
      planDefaults: {
        maxInitialMode: 'match_board', maxInitialCustom: 8,
        maxRetakesMode: 'half', maxRetakesCustom: 0,
        sampleMode: 'first', sampleSeqCustom: 1,
        defaultMaxCalls: 12, episodeMaxCalls: 80, totalMaxCalls: 300,
        voiceMode: 'original', voiceName: null, voiceMix: 'duck',
        aspectFit: 'crop', loudnorm: true,
        colorGradePreset: 'natural_film', grainStrength: 4, vignette: true, animaticMotion: true, animaticGate: 'before_video', animaticScratchVoice: true,
        autoTrim: true, audioCrossfadeMs: 20, colorMatch: true, roomTonePreset: 'auto', sceneTransition: 'fadeblack', alignSubtitles: true,
        batchPolicy: 'force_single', parallelShots: 1, sceneViewTemplate: 'shot_reverse',
        aestheticGate: true, murchPriority: 'emotion_first',
        aspectRatio: 'portrait', reviewMode: 'milestones', allowHostEvidenceReview: true,
        autoChainEpisodes: false, oneClickAuto: false
      }
    },
    shotOptions: { firstFrame: true, previzStill: false },
    automationOptions: { autoAdvance: true, autoAdopt: false, exemptTransient: true }
  },
  one_click_auto: {
    id: 'one_click_auto',
    label: '全自动导演（0 中途确认直出成片）',
    summary: '授权与预算确认后全程静默：由 Agent 自主完成剧本、分镜、定妆、逐镜盲审与整片匿名观众看片，遇阻预算内自愈、超限择优兜底并在成片卡如实披露。',
    policies: {
      localAssetPolicy: { mode: 'prefer_local', conflict: 'latest', autoClaimSupplied: true },
      retryPolicy: { shotChances: 5, exemptTransientCount: 2, faceRejectFallback: 'retry_no_face', fallbackToBestOnExhaust: true },
      firstFramePolicy: { mode: 'off', stillMode: 'disabled', autoAdvanceAfterPass: true },
      previzPolicy: { videoMode: 'disabled', spatialFailThreshold: 2, maxPrevizPerShot: 1 },
      assetPrepPolicy: { sheetMode: 'off', sceneViewMode: 'by_shot', missingRefMode: 'block', ownAssets: 'ai', castReview: 'auto' },
      planDefaults: {
        maxInitialMode: 'match_board', maxInitialCustom: 8,
        maxRetakesMode: 'half', maxRetakesCustom: 0,
        sampleMode: 'none', sampleSeqCustom: 1,
        defaultMaxCalls: 24, episodeMaxCalls: 60, totalMaxCalls: 240,
        voiceMode: 'original', voiceName: null,
        calibrationMode: 'none', audienceGate: 'required',
        aspectRatio: 'portrait', reviewMode: 'auto_all', allowHostEvidenceReview: true,
        autoChainEpisodes: true, oneClickAuto: true
      }
    },
    shotOptions: { firstFrame: false, previzStill: false },
    automationOptions: { autoAdvance: true, autoAdopt: true, exemptTransient: true }
  },
  managed_fast: {
    id: 'managed_fast',
    label: '联合导演（开拍前 1 次定调后自动出片）',
    summary: '文字阶段自动推进，仅在批量下单视频前停 1 次确认角色定妆与画风（可选零费用预演），通过后全自动拍完、整片盲看并交付成片。',
    policies: {
      localAssetPolicy: { mode: 'prefer_local', conflict: 'latest', autoClaimSupplied: true },
      retryPolicy: { shotChances: 3, exemptTransientCount: 2, faceRejectFallback: 'retry_no_face', fallbackToBestOnExhaust: false },
      firstFramePolicy: { mode: 'off', stillMode: 'disabled', autoAdvanceAfterPass: true },
      previzPolicy: { videoMode: 'disabled', spatialFailThreshold: 2, maxPrevizPerShot: 1 },
      assetPrepPolicy: { sheetMode: 'off', sceneViewMode: 'by_shot', missingRefMode: 'block' },
      planDefaults: {
        maxInitialMode: 'match_board', maxInitialCustom: 8,
        maxRetakesMode: 'quarter', maxRetakesCustom: 0,
        sampleMode: 'none', sampleSeqCustom: 1,
        defaultMaxCalls: 8, episodeMaxCalls: 60, totalMaxCalls: 240, voiceMode: 'original', voiceName: null,
        calibrationMode: 'none', audienceGate: 'required',
        aspectRatio: 'portrait', reviewMode: 'minimal', allowHostEvidenceReview: true,
        autoChainEpisodes: false, oneClickAuto: false
      }
    },
    shotOptions: { firstFrame: false, previzStill: false },
    automationOptions: { autoAdvance: true, autoAdopt: false, exemptTransient: true }
  },
  first_frame_calibrated: {
    id: 'first_frame_calibrated',
    label: '首帧构图锁位版',
    summary: '独立镜生成首帧并用首帧白模锁位构图，关闭视频白模（不受参考视频限制，适配各类图生视频模型）。',
    policies: {
      localAssetPolicy: { mode: 'prefer_local', conflict: 'latest', autoClaimSupplied: true },
      retryPolicy: { shotChances: 4, exemptTransientCount: 2, faceRejectFallback: 'retry_no_face' },
      firstFramePolicy: { mode: 'independent_only', stillMode: 'on', autoAdvanceAfterPass: true },
      previzPolicy: { videoMode: 'disabled', spatialFailThreshold: 2 },
      assetPrepPolicy: { sheetMode: 'lead_only', sceneViewMode: 'by_shot', missingRefMode: 'block' },
      planDefaults: {
        maxInitialMode: 'match_board', maxInitialCustom: 8,
        maxRetakesMode: 'quarter', maxRetakesCustom: 0,
        sampleMode: 'first', sampleSeqCustom: 1,
        defaultMaxCalls: 8, voiceMode: 'original', voiceName: null,
        aspectRatio: 'portrait', reviewMode: 'minimal', allowHostEvidenceReview: true,
        autoChainEpisodes: false, oneClickAuto: false
      }
    },
    shotOptions: { firstFrame: true, previzStill: true },
    automationOptions: { autoAdvance: true, autoAdopt: false, exemptTransient: true }
  },
  precision_control: {
    id: 'precision_control',
    label: '精修把控版',
    summary: '开拍前先试拍第 1 镜，独立镜出首帧、复杂镜出静态与视频白模，保留关键里程碑人工审核。',
    policies: {
      localAssetPolicy: { mode: 'prefer_local', conflict: 'ask', autoClaimSupplied: true },
      retryPolicy: { shotChances: 5, exemptTransientCount: 2, faceRejectFallback: 'ask' },
      firstFramePolicy: { mode: 'independent_only', stillMode: 'complex_shots', autoAdvanceAfterPass: false },
      previzPolicy: { videoMode: 'complex_shots', spatialFailThreshold: 1 },
      assetPrepPolicy: { sheetMode: 'lead_only', sceneViewMode: 'by_shot', missingRefMode: 'block' },
      planDefaults: {
        maxInitialMode: 'match_board', maxInitialCustom: 8,
        maxRetakesMode: 'half', maxRetakesCustom: 0,
        sampleMode: 'first', sampleSeqCustom: 1,
        defaultMaxCalls: 10, voiceMode: 'original', voiceName: null,
        aspectRatio: 'portrait', reviewMode: 'milestones', allowHostEvidenceReview: true,
        autoChainEpisodes: false, oneClickAuto: false
      }
    },
    shotOptions: { firstFrame: true, previzStill: true },
    automationOptions: { autoAdvance: false, autoAdopt: false, exemptTransient: true }
  },
  quick_shoot: {
    id: 'quick_shoot',
    label: '快速试拍（跳过设定阻塞，先看样片）',
    summary: '缺定妆照或场景图时自动改用设定文字锚定出片，不阻塞试拍进度；混音默认保留环境底噪，适合手机端快速看样片。',
    policies: {
      localAssetPolicy: { mode: 'prefer_local', conflict: 'latest', autoClaimSupplied: true },
      retryPolicy: { shotChances: 3, exemptTransientCount: 2, faceRejectFallback: 'retry_no_face', fallbackToBestOnExhaust: true },
      firstFramePolicy: { mode: 'off', stillMode: 'disabled', autoAdvanceAfterPass: true },
      previzPolicy: { videoMode: 'disabled', spatialFailThreshold: 2, maxPrevizPerShot: 1 },
      assetPrepPolicy: { sheetMode: 'off', sceneViewMode: 'main_only', missingRefMode: 'text_fallback' },
      planDefaults: {
        maxInitialMode: 'match_board', maxInitialCustom: 8,
        maxRetakesMode: 'quarter', maxRetakesCustom: 0,
        sampleMode: 'none', sampleSeqCustom: 1,
        defaultMaxCalls: 12, episodeMaxCalls: 40, totalMaxCalls: 120,
        voiceMode: 'original', voiceName: null, voiceMix: 'duck',
        aspectRatio: 'portrait', reviewMode: 'milestones', allowHostEvidenceReview: true,
        autoChainEpisodes: false, oneClickAuto: false
      }
    },
    shotOptions: { firstFrame: false, previzStill: false },
    automationOptions: { autoAdvance: true, autoAdopt: false, exemptTransient: true }
  },
  strict_local: {
    id: 'strict_local',
    label: '严格本地隐私版',
    summary: '严格使用本地素材与本机工具，缺图时暂停等待导入，不自动触发云端生成。',
    policies: {
      localAssetPolicy: { mode: 'strict_local_only', conflict: 'ask', autoClaimSupplied: true },
      retryPolicy: { shotChances: 3, exemptTransientCount: 2, faceRejectFallback: 'ask' },
      firstFramePolicy: { mode: 'off', stillMode: 'disabled', autoAdvanceAfterPass: false },
      previzPolicy: { videoMode: 'disabled', spatialFailThreshold: 2, maxPrevizPerShot: 1 },
      assetPrepPolicy: { sheetMode: 'off', sceneViewMode: 'by_shot', missingRefMode: 'block' },
      planDefaults: {
        maxInitialMode: 'match_board', maxInitialCustom: 8,
        maxRetakesMode: 'quarter', maxRetakesCustom: 0,
        sampleMode: 'none', sampleSeqCustom: 1,
        defaultMaxCalls: 6, voiceMode: 'local', voiceName: null,
        aspectRatio: 'portrait', reviewMode: 'every_step', allowHostEvidenceReview: true,
        autoChainEpisodes: false, oneClickAuto: false
      }
    },
    shotOptions: { firstFrame: false, previzStill: false },
    automationOptions: { autoAdvance: false, autoAdopt: false, exemptTransient: true }
  }
};

function intIn(value, min, max, label, invalid) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) invalid(`${label}须为 ${min}–${max} 的整数`);
  return n;
}

function pickEnum(value, allowed, label, invalid) {
  if (!allowed.includes(value)) invalid(`${label}无效，可选：${allowed.join(' / ')}`);
  return value;
}

const SUPPLIED_ROLES = ['portrait', 'sheet', 'scene', 'voice_sample', 'first_frame', 'video', 'reference', 'bgm'];

function cleanSuppliedRules(list, invalid) {
  if (!Array.isArray(list) || list.length > 200) invalid('suppliedRules 须为不超过 200 项的数组');
  return list.map((item, i) => {
    if (!item || typeof item !== 'object') invalid(`suppliedRules[${i}] 须为对象`);
    const name = String(item.name ?? '').trim();
    if (!name || name.length > 200) invalid(`suppliedRules[${i}].name 无效`);
    const role = pickEnum(item.role ?? 'reference', SUPPLIED_ROLES, `suppliedRules[${i}].role`, invalid);
    const out = { name, role };
    if (item.id != null) out.id = String(item.id).slice(0, 128);
    if (item.kind != null) out.kind = String(item.kind).slice(0, 20);
    if (item.assetName != null && String(item.assetName).trim()) out.assetName = String(item.assetName).trim().slice(0, 60);
    if (item.episode != null) out.episode = intIn(item.episode, 1, 999, `suppliedRules[${i}].episode`, invalid);
    if (item.shot != null && String(item.shot).trim()) out.shot = String(item.shot).trim().slice(0, 32);
    if (item.userUploaded !== undefined) out.userUploaded = Boolean(item.userUploaded);
    return out;
  });
}

function cleanVoiceCast(obj, invalid) {
  if (obj == null) return {};
  if (typeof obj !== 'object' || Array.isArray(obj)) invalid('voiceCast 须为 {角色名: 音色名} 对象');
  const entries = Object.entries(obj);
  if (entries.length > 100) invalid('voiceCast 最多设置 100 个角色');
  const out = {};
  for (const [rawKey, rawVal] of entries) {
    const k = String(rawKey ?? '').trim().slice(0, 60);
    const v = rawVal == null ? '' : String(rawVal).trim().slice(0, 120);
    if (k && v) out[k] = v;
  }
  return out;
}

function cleanStylePreset(obj, invalid) {
  if (obj == null) return { medium: '', tone: '', era: '', pacingArchetype: '', costumeLock: '' };
  if (typeof obj !== 'object' || Array.isArray(obj)) invalid('mediaStylePreset 须为对象');
  const trim = (v, max = 120) => (v == null ? '' : String(v).trim().slice(0, max));
  const rawLock = obj.costumeLock;
  const costumeLock = rawLock === false || rawLock === 'false' || rawLock == null
    ? ''
    : rawLock === true || rawLock === 'true'
      ? '严格锁定主要角色服装、发型与外貌特征不飘'
      : trim(rawLock, 120);
  return {
    medium: trim(obj.medium, 80),
    tone: trim(obj.tone, 100),
    era: trim(obj.era, 80),
    pacingArchetype: trim(obj.pacingArchetype, 100),
    costumeLock
  };
}

function cleanDiscoveredCaps(obj, invalid) {
  if (obj == null) return null;
  if (typeof obj !== 'object' || Array.isArray(obj)) invalid('discoveredCapabilities 须为对象');
  const out = {};
  for (const cap of ['image', 'video', 'voice']) {
    if (obj[cap] == null) continue;
    if (!Array.isArray(obj[cap]) || obj[cap].length > 100) invalid(`discoveredCapabilities.${cap} 须为不超过 100 项的数组`);
    out[cap] = obj[cap]
      .filter(it => it && typeof it === 'object' && String(it.id ?? '').trim())
      .map(it => ({
        id: String(it.id).trim().slice(0, 160),
        name: String(it.name ?? it.id).trim().slice(0, 120),
        ...(it.description != null ? { description: String(it.description).trim().slice(0, 200) } : {}),
        ...(Array.isArray(it.supportedRatios) ? { supportedRatios: it.supportedRatios.map(r => String(r).trim()).filter(Boolean).slice(0, 12) } : {}),
        ...(Array.isArray(it.ratios) ? { ratios: it.ratios.map(r => String(r).trim()).filter(Boolean).slice(0, 12) } : {}),
        ...(Array.isArray(it.imgRatio) ? { imgRatio: it.imgRatio.map(r => String(r).trim()).filter(Boolean).slice(0, 12) } : {}),
        ...(Array.isArray(it.videoRatio) ? { videoRatio: it.videoRatio.map(r => String(r).trim()).filter(Boolean).slice(0, 12) } : {})
      }));
  }
  return out;
}

/**
 * Merge stored row with defaults, honoring shot_options where applicable.
 */
export function normalizePolicy(key, stored, shotOptions = {}) {
  const base = structuredClone(DEFAULT_POLICIES[key]);
  if (!base) return null;
  const merged = stored && typeof stored === 'object' ? { ...base, ...stored } : base;
  if (key === 'firstFramePolicy') {
    if (shotOptions.firstFrame === false) merged.mode = 'off';
    else if (shotOptions.firstFrame === true && merged.mode === 'off') merged.mode = 'on';
    if (shotOptions.previzStill === false) merged.stillMode = 'disabled';
    else if (shotOptions.previzStill === true && merged.stillMode === 'disabled') merged.stillMode = 'on';
  }
  return merged;
}

/**
 * Validate and normalize an incoming patch for a single policy key.
 */
export function validatePolicyPatch(key, patch, current, invalid) {
  if (!POLICY_KEYS.includes(key)) invalid('未知的策略键：' + key);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) invalid(`${key} 须为对象`);
  const next = { ...current };
  switch (key) {
    case 'kickoff':
      if (patch.completed !== undefined) next.completed = Boolean(patch.completed);
      if (patch.preset !== undefined) {
        if (patch.preset !== null && !Object.hasOwn(KICKOFF_PRESETS, patch.preset)) invalid('未知的开局预设：' + patch.preset);
        next.preset = patch.preset;
      }
      if (patch.localOnly !== undefined) next.localOnly = Boolean(patch.localOnly);
      if (patch.completedAt !== undefined) next.completedAt = patch.completedAt == null ? null : String(patch.completedAt).slice(0, 64);
      if (patch.cardShownAt !== undefined) next.cardShownAt = patch.cardShownAt == null ? null : String(patch.cardShownAt).slice(0, 64);
      if (patch.notes !== undefined) next.notes = String(patch.notes ?? '').slice(0, 2000);
      return next;
    case 'localAssetPolicy':
      if (patch.mode !== undefined) next.mode = pickEnum(patch.mode, ['prefer_local', 'strict_local_only', 'ai_always'], '本地素材策略', invalid);
      if (patch.conflict !== undefined) next.conflict = pickEnum(patch.conflict, ['ask', 'latest'], '同名文件冲突处理', invalid);
      if (patch.autoClaimSupplied !== undefined) next.autoClaimSupplied = Boolean(patch.autoClaimSupplied);
      if (patch.suppliedRules !== undefined) next.suppliedRules = cleanSuppliedRules(patch.suppliedRules, invalid);
      return next;
    case 'retryPolicy':
      if (patch.shotChances !== undefined) next.shotChances = intIn(patch.shotChances, 1, 10, '单镜自主出片上限', invalid);
      if (patch.exemptTransientCount !== undefined) next.exemptTransientCount = intIn(patch.exemptTransientCount, 0, 5, '瞬时失败豁免次数', invalid);
      if (patch.faceRejectFallback !== undefined) next.faceRejectFallback = pickEnum(patch.faceRejectFallback, ['ask', 'retry_no_face'], '人脸拦截回退策略', invalid);
      if (patch.fallbackToBestOnExhaust !== undefined) next.fallbackToBestOnExhaust = Boolean(patch.fallbackToBestOnExhaust);
      return next;
    case 'firstFramePolicy':
      if (patch.mode !== undefined) next.mode = pickEnum(patch.mode, ['off', 'on', 'independent_only'], '首帧图模式', invalid);
      if (patch.stillMode !== undefined) next.stillMode = pickEnum(patch.stillMode, ['disabled', 'complex_shots', 'on'], '首帧白模图策略', invalid);
      if (patch.tailFrameMode !== undefined) next.tailFrameMode = pickEnum(patch.tailFrameMode, ['off', 'complex_shots', 'on'], '尾帧协同模式', invalid);
      if (patch.frameOrder !== undefined) next.frameOrder = pickEnum(patch.frameOrder, ['first_only', 'tail_first'], '首尾帧绘制顺序', invalid);
      if (patch.autoAdvanceAfterPass !== undefined) next.autoAdvanceAfterPass = Boolean(patch.autoAdvanceAfterPass);
      return next;
    case 'previzPolicy':
      if (patch.videoMode !== undefined) next.videoMode = pickEnum(patch.videoMode, ['disabled', 'on_failure', 'complex_shots', 'always'], '白模视频触发条件', invalid);
      if (patch.spatialFailThreshold !== undefined) next.spatialFailThreshold = intIn(patch.spatialFailThreshold, 1, 5, '空间失败触发白模阈值', invalid);
      if (patch.maxPrevizPerShot !== undefined) next.maxPrevizPerShot = intIn(patch.maxPrevizPerShot, 1, 3, '单镜白模预演上限', invalid);
      return next;
    case 'assetPrepPolicy':
      if (patch.sheetMode !== undefined) next.sheetMode = pickEnum(patch.sheetMode, ['off', 'lead_only', 'all'], '角色多视图策略', invalid);
      if (patch.sceneViewMode !== undefined) next.sceneViewMode = pickEnum(patch.sceneViewMode, ['by_shot', 'main_only'], '分机位参考图策略', invalid);
      if (patch.missingRefMode !== undefined) next.missingRefMode = pickEnum(patch.missingRefMode, ['block', 'text_fallback'], '缺设定图处理策略', invalid);
      if (patch.ownAssets !== undefined) next.ownAssets = pickEnum(patch.ownAssets, ['ask', 'ai', 'own', 'mixed'], '自带素材选择', invalid);
      if (patch.castReview !== undefined) next.castReview = pickEnum(patch.castReview, ['user', 'auto'], '定妆确认方式', invalid);
      return next;
    case 'planDefaults':
      if (patch.maxInitialMode !== undefined) next.maxInitialMode = pickEnum(patch.maxInitialMode, ['match_board', 'custom'], '首拍额度策略', invalid);
      if (patch.maxInitialCustom !== undefined) next.maxInitialCustom = intIn(patch.maxInitialCustom, 1, 1000, '自定义首拍额度', invalid);
      if (patch.maxRetakesMode !== undefined) next.maxRetakesMode = pickEnum(patch.maxRetakesMode, ['default', 'none', 'quarter', 'half', 'full', 'custom'], '默认重拍额度策略', invalid);
      if (patch.maxRetakesCustom !== undefined) next.maxRetakesCustom = intIn(patch.maxRetakesCustom, 0, 1000, '自定义重拍额度', invalid);
      if (patch.sampleMode !== undefined) next.sampleMode = pickEnum(patch.sampleMode, ['none', 'first', 'smart', 'custom'], '开拍前试拍策略', invalid);
      if (patch.sampleSeqCustom !== undefined) next.sampleSeqCustom = intIn(patch.sampleSeqCustom, 1, 999, '自定义试拍镜号', invalid);
      if (patch.defaultMaxCalls !== undefined) next.defaultMaxCalls = intIn(patch.defaultMaxCalls, 1, 200, '默认任务上限', invalid);
      if (patch.episodeMaxCalls !== undefined) next.episodeMaxCalls = intIn(patch.episodeMaxCalls, 5, 1000, '单集最高调用预算', invalid);
      if (patch.totalMaxCalls !== undefined) next.totalMaxCalls = intIn(patch.totalMaxCalls, 5, 5000, '整剧最高调用预算', invalid);
      if (patch.voiceMode !== undefined) next.voiceMode = pickEnum(patch.voiceMode, ['original', 'local'], '默认配音模式', invalid);
      if (patch.voiceName !== undefined) next.voiceName = patch.voiceName == null || !String(patch.voiceName).trim() ? null : String(patch.voiceName).trim().slice(0, 120);
      if (patch.voiceMix !== undefined) next.voiceMix = pickEnum(patch.voiceMix, ['replace', 'duck', 'keep_ambient'], '配音混音策略', invalid);
      if (patch.voiceCast !== undefined) next.voiceCast = cleanVoiceCast(patch.voiceCast, invalid);
      if (patch.voiceCast !== undefined || patch.voiceCastEngines !== undefined) {
        const engines = patch.voiceCastEngines === undefined ? current.voiceCastEngines ?? {} : cleanVoiceCast(patch.voiceCastEngines, invalid);
        next.voiceCastEngines = Object.fromEntries(Object.entries(engines)
          .filter(([name]) => Object.hasOwn(next.voiceCast ?? {}, name)
            && (patch.voiceCastEngines !== undefined || current.voiceCast?.[name] === next.voiceCast[name]))
          .map(([name, engine]) => [name, pickEnum(engine, ['kokoro', 'macos-say', 'edge-tts', 'windows-sapi'], '角色配音引擎', invalid)]));
      }
      if (patch.subtitleMode !== undefined) next.subtitleMode = pickEnum(patch.subtitleMode, ['soft_srt', 'burn_in', 'srt_only', 'none'], '字幕封装方式', invalid);
      if (patch.aspectFit !== undefined) next.aspectFit = pickEnum(patch.aspectFit, ['pad', 'crop'], '画幅裁切适配', invalid);
      if (patch.loudnorm !== undefined) next.loudnorm = Boolean(patch.loudnorm);
      if (patch.colorGradePreset !== undefined) next.colorGradePreset = pickEnum(patch.colorGradePreset, COLOR_GRADE_PRESETS, '统一电影调色预设', invalid);
      if (patch.grainStrength !== undefined) {
        const gs = Number(patch.grainStrength);
        if (!Number.isFinite(gs) || gs < 0 || gs > 15) invalid('胶片颗粒强度须在 0–15 之间');
        next.grainStrength = Math.round(gs);
      }
      if (patch.vignette !== undefined) next.vignette = Boolean(patch.vignette);
      if (patch.animaticMotion !== undefined) next.animaticMotion = Boolean(patch.animaticMotion);
      if (patch.animaticGate !== undefined) next.animaticGate = pickEnum(patch.animaticGate, ANIMATIC_GATE_OPTIONS, '开拍前动态故事板预演门禁', invalid);
      if (patch.animaticScratchVoice !== undefined) next.animaticScratchVoice = Boolean(patch.animaticScratchVoice);
      if (patch.autoTrim !== undefined) next.autoTrim = Boolean(patch.autoTrim);
      if (patch.audioCrossfadeMs !== undefined) next.audioCrossfadeMs = intIn(patch.audioCrossfadeMs, 0, 80, '镜间音频微淡时长(ms)', invalid);
      if (patch.colorMatch !== undefined) next.colorMatch = Boolean(patch.colorMatch);
      if (patch.roomTonePreset !== undefined) next.roomTonePreset = pickEnum(patch.roomTonePreset, ROOM_TONE_OPTIONS, '环境底噪预设', invalid);
      if (patch.sceneTransition !== undefined) next.sceneTransition = pickEnum(patch.sceneTransition, SCENE_TRANSITION_OPTIONS, '场次切换转场', invalid);
      if (patch.alignSubtitles !== undefined) next.alignSubtitles = Boolean(patch.alignSubtitles);
      if (patch.hardwareAccel !== undefined) next.hardwareAccel = Boolean(patch.hardwareAccel);
      if (patch.bgmLibraryId !== undefined) next.bgmLibraryId = patch.bgmLibraryId == null || !String(patch.bgmLibraryId).trim() ? null : String(patch.bgmLibraryId).trim().slice(0, 128);
      if (patch.bgmVolume !== undefined) {
        const bv = Number(patch.bgmVolume);
        if (!Number.isFinite(bv) || bv < 0.02 || bv > 1) invalid('配乐音量须在 0.02–1.0 之间');
        next.bgmVolume = Math.round(bv * 100) / 100;
      }
      if (patch.batchPolicy !== undefined) next.batchPolicy = pickEnum(patch.batchPolicy, ['auto', 'force_single', 'prefer_batch'], '连场合并出片策略', invalid);
      if (patch.parallelShots !== undefined) next.parallelShots = intIn(patch.parallelShots, 1, 6, '独立镜头并发数', invalid);
      if (patch.firstFrameBatchSize !== undefined) next.firstFrameBatchSize = intIn(patch.firstFrameBatchSize, 1, 6, '首帧合批数', invalid);
      if (patch.reviewBatchSize !== undefined) next.reviewBatchSize = intIn(patch.reviewBatchSize, 1, 6, '盲审合批数', invalid);
      if (patch.workerModelRouting !== undefined) next.workerModelRouting = pickEnum(patch.workerModelRouting, ['tiered', 'inherit'], '后台工作线程模型分流策略', invalid);
      if (patch.reviewMaxFollowups !== undefined) next.reviewMaxFollowups = intIn(patch.reviewMaxFollowups, 0, 3, '单镜审片最大补证次数', invalid);
      if (patch.machineAutoFail !== undefined) next.machineAutoFail = Boolean(patch.machineAutoFail);
      if (patch.mainChatGuard !== undefined) next.mainChatGuard = pickEnum(patch.mainChatGuard, ['delegate', 'warn'], '长对话处理方式', invalid);
      if (patch.maxTokensPerShot !== undefined) next.maxTokensPerShot = intIn(patch.maxTokensPerShot, 0, 100000000, '单镜 Token 熔断阈值', invalid);
      if (patch.maxTokensPerEpisode !== undefined) next.maxTokensPerEpisode = intIn(patch.maxTokensPerEpisode, 0, 500000000, '单集 Token 预算上限', invalid);
      if (patch.dialoguePolicy !== undefined) next.dialoguePolicy = pickEnum(patch.dialoguePolicy, ['auto', 'native_audio', 'tts_dub'], '对白声轨生成偏好', invalid);
      if (patch.sceneViewTemplate !== undefined) next.sceneViewTemplate = pickEnum(patch.sceneViewTemplate, ['auto', 'master_only', 'shot_reverse', 'full_coverage'], '场景分机位规划策略', invalid);
      if (patch.mediaStylePreset !== undefined) next.mediaStylePreset = cleanStylePreset({ ...(current.mediaStylePreset ?? {}), ...patch.mediaStylePreset }, invalid);
      if (patch.deliveryProfile !== undefined) next.deliveryProfile = pickEnum(patch.deliveryProfile, DELIVERY_PROFILE_OPTIONS, '交付渠道规格', invalid);
      if (patch.multiModelRouting !== undefined) next.multiModelRouting = Boolean(patch.multiModelRouting);
      if (patch.craftAdvice !== undefined) next.craftAdvice = Boolean(patch.craftAdvice);
      if (patch.craftPaused !== undefined) {
        if (!Array.isArray(patch.craftPaused) || patch.craftPaused.length > 40 || !patch.craftPaused.every(id => /^K\d{2,4}$/.test(id)))
          invalid('craftPaused 须为创作知识编号数组，例如 ["K02"]');
        next.craftPaused = [...new Set(patch.craftPaused)];
      }
      if (patch.autoDirector !== undefined) next.autoDirector = Boolean(patch.autoDirector);
      if (patch.calibrationMode !== undefined) next.calibrationMode = pickEnum(patch.calibrationMode, ['none', 'bible_only', 'visual_lock', 'bible_and_sample'], '开拍前校准模式', invalid);
      if (patch.calibratedAt !== undefined) next.calibratedAt = patch.calibratedAt == null ? null : String(patch.calibratedAt).slice(0, 64);
      if (patch.discoveredCapabilities !== undefined) next.discoveredCapabilities = cleanDiscoveredCaps(patch.discoveredCapabilities, invalid);
      if (patch.aspectRatio !== undefined) next.aspectRatio = pickEnum(patch.aspectRatio, ASPECT_RATIO_OPTIONS, '默认成片画幅', invalid);
      if (patch.deliveryResolution !== undefined) next.deliveryResolution = pickEnum(patch.deliveryResolution, ['720p', '1080p_upscale'], '成片交付分辨率策略', invalid);
      if (patch.enforceTextGate !== undefined) next.enforceTextGate = Boolean(patch.enforceTextGate);
      if (patch.aestheticGate !== undefined) next.aestheticGate = Boolean(patch.aestheticGate);
      if (patch.audienceGate !== undefined) next.audienceGate = pickEnum(patch.audienceGate, ['off', 'advisory', 'required'], '整片观众盲看门禁', invalid);
      if (patch.murchPriority !== undefined) next.murchPriority = pickEnum(patch.murchPriority, ['emotion_first', 'balanced', 'continuity_strict'], 'Murch 剪辑选片权重', invalid);
      if (patch.budgetWarnRatio !== undefined) {
        const r = Number(patch.budgetWarnRatio);
        if (!Number.isFinite(r) || r < 0.5 || r > 0.99) invalid('预算预警比例须为 0.5–0.99');
        next.budgetWarnRatio = Math.round(r * 100) / 100;
      }
      if (patch.redlines !== undefined) {
        if (!Array.isArray(patch.redlines) || patch.redlines.length > 30) invalid('项目红线清单须为不超过 30 条的数组');
        next.redlines = [...new Set(patch.redlines.map(x => String(x ?? '').trim().slice(0, 200)).filter(Boolean))];
      }
      if (patch.reviewMode !== undefined) next.reviewMode = pickEnum(patch.reviewMode, ['minimal', 'milestones', 'every_step', 'auto_all'], '文稿审核把关粒度', invalid);
      if (patch.allowHostEvidenceReview !== undefined) next.allowHostEvidenceReview = Boolean(patch.allowHostEvidenceReview);
      if (patch.autoChainEpisodes !== undefined) next.autoChainEpisodes = Boolean(patch.autoChainEpisodes);
      if (patch.oneClickAuto !== undefined) next.oneClickAuto = Boolean(patch.oneClickAuto);
      if (patch.runMode !== undefined) next.runMode = pickEnum(patch.runMode, ['chat', 'background'], '连续制作方式', invalid);
      return next;
  }
}

export function computeDefaultMaxRetakes(planDefaults, shotCount, template) {
  const count = Math.max(0, Number(shotCount) || 0);
  const mode = planDefaults?.maxRetakesMode ?? 'default';
  if (mode === 'none') return 0;
  if (mode === 'quarter') return Math.ceil(count / 4);
  if (mode === 'half') return Math.ceil(count / 2);
  if (mode === 'full') return count;
  if (mode === 'custom') return Math.max(0, Number(planDefaults?.maxRetakesCustom ?? 0));
  return template === 'delivery' ? Math.ceil(count / 4) : 0;
}
