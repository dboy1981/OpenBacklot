import { receiptGuidance, errorGuidance } from './tool-guidance.js';
import { handInReview, reviewTool } from './result-cards.js';
import { compactMcpBody } from './mcp-compact.js';
import { listMcpResources, listMcpResourceTemplates, readMcpResource } from './mcp-resources.js';
import { APP_VERSION } from '../../packages/project/version.js';
// MCP tools for hosts. Approval requires an explicit user decision via approve_version.
export const protocolVersion = '2025-06-18';

const id = { type: 'string' };
const projectId = { type: 'string' };
const episode = { type: 'integer', minimum: 1 };
const expectedBase = { type: ['string', 'null'] };
const operationId = { type: 'string' };
const write = (props, required) => ({ type: 'object', properties: { projectId, ...props, expectedBase, operationId }, required: ['projectId', ...required, 'expectedBase', 'operationId'] });
const read = (props = {}, required = []) => ({ type: 'object', properties: { projectId, ...props }, required: ['projectId', ...required] });
const tokenReceipt = {
  type: 'object', description: 'Measured tokens for this attempt only. Media uses jobId; agent uses the individual call ID.',
  properties: { source: {enum:['agent','media'], type:'string'}, receiptId: id, totalTokens: {type:'integer', minimum:0} },
  required: ['source','receiptId','totalTokens']
};
const SHOT = { type: ['string', 'integer'] };
const usePrevizVideo = { type: 'boolean' };
const USE = { type: 'string', enum: ['first_frame', 'last_frame', 'video', 'voice', 'portrait', 'sheet', 'voice_sample'] };
const ASSET = { type: 'string' };
const ASSETS_REVISION = { type: 'string' };
const OVERRIDE = { type: 'object', description: '{method:"host-model",host,modelId,providerId}|{method:"agent-mcp",server}' };
const director = {type:'object',description:'{prompt,references?:mediaId[],duration?} Exact video prompt for this take.'};
const MODE = { type: 'string', enum: ['preview', 'trial', 'final'] };
const WRITE_NOTE = ' Submit via complete_task(submit_for_review).';

export const tools = [
  {
    name: 'approve_version', useCase: 'approveVersion',
    description: 'User-confirmed approve/reject/clear. Pass expectedCurrent & userConfirmation. waiveChecks requires explicit storyboard waiver.',
    inputSchema: read({
      type: { type: 'string', enum: ['media', 'content'] },
      versionId: id,
      verdict: { type: 'string', enum: ['approve', 'reject', 'clear'] },
      expectedCurrent: { type: ['string', 'null'] },
      note: { type: 'string', maxLength: 2000 },
      waiveChecks: { type: 'boolean' },
      planId: id,
      userConfirmation: { type: 'string', minLength: 1, maxLength: 4000 },
      operationId
    }, ['type', 'versionId', 'userConfirmation', 'operationId'])
  },
  {
    name: 'manage_project', useCase: 'manageProject',
    description: 'Projects & settings. create(title,mode=edit) for standalone cuts. create(prompt,mode=trial) for single-shot drafts. Read routing before set_routing. repair_tools: inspect/rescan, or set_path(customPath)/install(method=auto) with userConfirmation + operationId.',
    inputSchema: { type: 'object', properties: {
      action: { type: 'string', enum: ['list', 'open', 'create', 'routing', 'set_routing', 'originals', 'kickoff_inspect', 'kickoff_apply', 'repair_tools', 'grant_routing', 'set_own_assets', 'set_autonomy', 'remember_preference', 'confirm_suggestions', 'inherit_assets', 'set_checkpoint', 'move', 'delete', 'analyze_song', 'remix_template', 'export_bundle', 'import_bundle', 'presets', 'adapt_analyze', 'adapt_list', 'adapt_draft', 'adapt_compile', 'cost_summary'] },
      projectId,
      path: id,
      title: id,
      prompt: id,
      localOnly: { type: 'boolean' },
      deliveryProfile: id,
      choice: { type: 'string', enum: ['ai', 'own', 'mixed', 'ask'] },
      mode: id,
      specialty: { type: 'string', enum: ['comic', 'mv', 'ad', 'oral'] },
      template: { type: 'string', enum: ['ecommerce', 'gaming_montage', 'vlog', 'trailer'] },
      episode,
      includeCatalogs: { type: 'boolean' },
      routing: { type: 'object', description: 'Read routing with includeCatalogs=true. set_routing: {scope:workspace|project, capability:image|video|voice|review|fallback|grantWorkspaceModels, value:route object or null to clear}. Only change grantWorkspaceModels (boolean) on explicit consent. Project scope needs projectId.' },
      policies: { type: 'object' },
      grants: { type: 'array', items: { type: 'object' } },
      preference: { type: 'object' },
      options: { type: 'object' },
      repairAction: { type: 'string', enum: ['inspect', 'rescan', 'set_path', 'install'] },
      tool: { type: 'string', enum: ['ffmpeg', 'ffprobe', 'blender', 'whisper', 'avatar'] },
      method: id,
      customPath: { type: 'string', description: 'Trusted FFmpeg executable or bin folder. Use set_path with userConfirmation + operationId.' },
      userConfirmation: id,
      operationId,
      lyrics: { type: 'string' }
    }, required: ['action'] }
  },
  {
    name: 'get_plan', useCase: 'getPlan',
    description: 'Next step. includeSteps=false for brief, true for details. resume=true adds orders, permissions & shot.',
    inputSchema: read({
      resume: { type: 'boolean' }, knownShotContext: id,
      includeOverview: { type: 'boolean' },
      includeSteps: { type: 'boolean' },
      knownRevisions: { type: 'array', items: id }
    })
  },
  {
    name: 'get_writing_guide', useCase: 'getWritingGuide',
    description: 'Writing guide & context; knownGuideDigest skips static rules.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['director', 'outline', 'assets', 'episode', 'story_state', 'blocking', 'storyboard', 'shot_prompt', 'shot_expression'] },
        projectId,
        episode,
        taskId: id,
        mode: { type: 'string', enum: ['full', 'repair', 'delta'] },
        shot: SHOT,
        revisionId: id,
        knownGuideDigest: id, knownDirectorKey: id,
        includeStatic: { type: 'boolean' },
        includeSchema: { type: 'boolean' },
        includeExample: { type: 'boolean' }
      },
      required: ['kind']
    }
  },
  {
    name: 'get_content', useCase: 'getContent',
    description: 'Read content/revision (knownRevisionId skip, mode=slice|digest).',
    inputSchema: read({
      kind: { type: 'string', enum: ['director', 'outline', 'assets', 'episode', 'story_state', 'blocking', 'storyboard', 'board', 'revision'] },
      episode,
      revisionId: id,
      mode: { type: 'string', enum: ['full', 'slice', 'digest'] },
      knownRevisionId: id,
      shot: SHOT,
      shots: { type: 'array', items: SHOT },
      range: id,
      assetNames: { type: 'array', items: id },
      includeChecks: { type: 'boolean' },
      includeWarnings: { type: 'boolean' },
      includeAllRevisions: { type: 'boolean' }
    })
  },
  {
    name: 'save_content', useCase: 'saveContent',
    description: 'Save drafts or patches. kind=trial creates 4 drafts from one shot in a fresh work (workflow manual).' + WRITE_NOTE,
    inputSchema: write({
      kind: { type: 'string', enum: ['director', 'outline', 'assets', 'episode', 'story_state', 'blocking', 'storyboard', 'trial'] },
      episode,
      value: {},
      text: id,
      name: id,
      patch: { type: 'object' },
      patches: { type: 'array', items: { type: 'object' } },
      replacements: { type: 'array', items: { type: 'object', properties: { oldText: id, newText: id, replaceAll: { type: 'boolean' } } } },
      asset: { type: 'object' },
      includeWarnings: { type: 'boolean' }
    }, ['kind'])
  },
  {
    name: 'edit_storyboard', useCase: 'editStoryboard',
    description: 'Edit storyboard by shot or batch.' + WRITE_NOTE,
    inputSchema: write({
      action: { type: 'string', enum: ['patch', 'batch_patch', 'batch', 'prompt', 'expression', 'create', 'delete', 'reorder'] },
      episode,
      seq: { type: 'integer', minimum: 1 },
      patch: { type: 'object' },
      patches: { type: 'array', items: { type: 'object' } },
      prompts: { type: 'array', items: { type: 'object' } },
      shots: { type: 'array', items: { type: 'object' } },
      after: { type: 'integer' },
      order: { type: 'array', items: { type: 'integer' } },
      includeWarnings: { type: 'boolean' }
    }, ['action', 'episode'])
  },
  {
    name: 'inspect_stage', useCase: 'inspectStage',
    description: 'Inspect stages. Fix storyboard warnings or submit revisionId + warningResolutions with evidence.',
    inputSchema: read({
      kind: { type: 'string', enum: ['director', 'outline', 'assets', 'episode', 'story_state', 'blocking', 'storyboard', 'prompt', 'gate'] },
      episode,
      revisionId: id,
      assetsRevisionId: id,
      seq: { type: 'integer', minimum: 1 },
      fingerprint: id,
      warningResolutions: { type: 'array', items: { type: 'object', properties: { warningId: id, evidence: id }, required: ['warningId', 'evidence'] } },
      gateChecks: { type: 'object' },
      machineOverrides: { type: 'object' },
      note: id,
      includeFacts: { type: 'boolean' },
      includeWarnings: { type: 'boolean' }
    }, ['kind'])
  },
  {
    name: 'report_host', useCase: 'reportHost',
    description: 'Report host capabilities and model catalogs once per session.',
    inputSchema: {
      type: 'object',
      properties: {
        host: id,
        profile: id,
        sessionId: id,
        executionLocation: { type: 'string', enum: ['local', 'cloud'] },
        mediaInput: { type: 'array', items: id },
        mediaOutput: { type: 'array', items: id },
        supports: { type: 'object' },
        catalog: { type: 'object' },
        initializeDefaults: { type: 'boolean' },
        mcpServer: id,
        mcpCapabilities: {}
      },
      required: ['host', 'executionLocation', 'supports']
    }
  },
  {
    name: 'manage_tasks', useCase: 'manageTasks',
    description: 'Tasks: list, claim(takeover/knownRevisions), renew, or release.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'claim', 'renew', 'release'] },
        projectId,
        status: { type: 'string', enum: ['all', 'open'] },
        taskId: id,
        leaseToken: id,
        leaseSeconds: { type: 'integer', minimum: 30, maximum: 3600 },
        takeover: { type: 'boolean' },
        knownRevisions: { type: 'array', items: id },
        contextMode: { type: 'string', enum: ['manifest', 'full'] }
      },
      required: ['action']
    }
  },
  {
    name: 'complete_task', useCase: 'completeTask',
    description: 'Submit for review, request a user decision, or deliver a claimed task. Summarize returned choices or review links concisely in chat and direct detailed review or editing to open_workbench.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId,
        action: { enum: ['submit_for_review', 'show_choices', 'confirm_image', 'confirm_plan', 'ask_own_assets'] },
        allowWarnings: { type: 'boolean' },
        episode,
        use: USE,
        asset: ASSET,
        repairMediaId: id, repairMaskId: id,
        assetsRevisionId: ASSETS_REVISION,
        override: OVERRIDE,
        shot: SHOT,
        planId: id,
        type: { enum: ['content', 'media'] },
        versionId: id,
        versionIds: { type: 'array', items: id },
        items: { type: 'array', items: { type: 'object', properties: { type: { enum: ['content', 'media'] }, versionId: id } } },
        taskId: id,
        leaseToken: id,
        inputBase: expectedBase,
        content: id,
        patchOps: { type: 'object' },
        operationId
      },
      required: ['projectId']
    }
  },
  {
    name: 'get_media', useCase: 'getMedia',
    description: 'Read shot, episode or assets. scope=shot + generationId returns the video request history.',
    inputSchema: read({
      includeDetails: { type: 'boolean' },
      scope: { type: 'string', enum: ['shot', 'episode', 'asset'] }, generationId:id, query:id, audit:{type:'boolean'},
      packet: { type: 'boolean' },
      assetNames: { type: 'array', items: id },
      planId: id,
      episode,
      shot: SHOT,
      assetsRevisionId: ASSETS_REVISION,
      includePrevizKit: { type: 'boolean' },
      includePrevizSource: { type: 'boolean' },
      includeMotionSource: { type: 'boolean' },
      motionMediaId: id
    }, ['scope'])
  },
  {
    name: 'prepare_generation', useCase: 'prepareGeneration',
    description: 'use=next resolves one shot, including active orders and review. autoReserve only if authorized. director.prompt for exact text.',
    inputSchema: read({
      usePrevizVideo, episode, planId: id, shot: SHOT, use: {...USE,enum:[...USE.enum,'next']}, asset: ASSET,
      repairMediaId: id, repairMaskId: id, repairFocus: {type:'string',maxLength:260}, assetsRevisionId: ASSETS_REVISION, override: OVERRIDE,
      knownPreferenceKey: id, director, requestKey:id, includeDetails:{type:'boolean'},
      autoReserve: { type: 'boolean' },
      autonomous: { type: 'boolean' },
      operationId
    }, ['use'])
  },
  {
    name: 'record_generation', useCase: 'recordGeneration',
    description: 'Track orders. submitted with generationId and jobId needs no operationId. receipt adds a late report.',
    inputSchema: {
      type: 'object',
      properties: {
        includeDetails: { type: 'boolean' },
        projectId,
        action: { type: 'string', enum: ['reserve', 'submitted', 'failed', 'unknown', 'release', 'usage','receipt'] },
        director, requestKey:id, submission:{type:'object',description:'{asPrepared:true|prompt,params?}. Public fields only.'},
        preferenceKey: id,
        generationId: id,
        usePrevizVideo, episode, shot: SHOT, use: USE, asset: ASSET,
        repairMediaId: id, repairMaskId: id, repairFocus: {type:'string',maxLength:260}, assetsRevisionId: ASSETS_REVISION, override: OVERRIDE,
        autonomous: { type: 'boolean' },
        planId: id,
        jobId: id,
        reportedModel: id, tokenReceipt,
        reason: id,
        retryable: { type: 'boolean' },
        providerFailed: { type: 'boolean' },
        operationId
      },
      required: ['projectId', 'action']
    }
  },
  {
    name: 'attach_media', useCase: 'attachMedia',
    description: 'Attach media or local edits. With generationId, omit operationId. For synchronous results include jobId and optional reportedModel/submission.',
    inputSchema: {
      type: 'object',
      properties: {
        includeDetails: { type: 'boolean' },
        projectId, generationId: id, jobId:id, reportedModel:id, submission:{type:'object'}, tokenReceipt, episode, shot: SHOT,
        use: { type: 'string', enum: [...USE.enum, 'previz_still', 'previz_video', 'motion_overlay'] },
        legend: id, expectedPreviz: expectedBase, detach: { type: 'boolean' },
        planId: id, asset: ASSET, assetsRevisionId: ASSETS_REVISION,
        path: id, url: id, base64: id, filename: id,
        repairFromMediaId: id,
        localRepair: { type: 'object', description: '{autoTrim?,headCut?,tailCut?,cutRanges?,speed?,zoomEnd?,colorAnchor?,spliceTakes?,spliceProposal?,static25d?,sliceGrid?}' },
        static25d: { type: 'object' },
        sliceGrid: { type: 'object' },
        webMotion: { type: 'object', description: '{template?,title?,subtitle?,badge?,kicker?,lines?,beats?,metrics?,highlight?,assetId?,assets?,html?,theme?,duration?,start?,engine?,mode?,previewFrames?,basedOnMediaId?}' },
        inspect: { type: 'boolean' }, dispatchPerception: { type: 'boolean' }, compactFrames: { type: 'boolean' },
        frames: { type: 'array', items: { type: 'number' } },
        frameCount: { type: 'integer' },
        denseFrames: { type: 'boolean' },
        transcribe: { type: 'boolean' },
        transcriptText: id,
        includeRubric: { type: 'boolean' },
        includeGuidelines: { type: 'boolean' },
        knownChecklistDigest: id,
        knownGuidelinesDigest: id,
        operationId
      },
      required: ['projectId']
    }
  },
  {
    name: 'inspect_review_media', useCase: 'inspectReviewMedia',
    description: 'evidence=blind returns checklist and reviewTemplate. evidence=qc (mediaIds), pair (sync=true aligns audio), seam (window), audience (blind A/B).',
    inputSchema: read({
      mediaId: id, episode, shot: SHOT, use: USE, mode: MODE,
      frames: { type: 'array', items: { type: 'number' } },
      frameCount: { type: 'integer' },
      denseFrames: { type: 'boolean' },
      compactFrames: { type: 'boolean' },
      denseStart: { type: 'integer', minimum: 0 },
      crop: { type: 'array', items: { type: 'integer' } },
      window: { type: 'array', items: { type: 'number' } },
      forceFrames: { type: 'boolean' },
      dispatchPerception: { type: 'boolean' },
      compareFindingId: id, compareMediaId:id,
      mediaIds:{type:'array',items:id,maxItems:12},offsetSeconds:{type:'number'},sync:{type:'boolean'},intervalOffset:{type:'integer',minimum:0},
      evidence: { type: 'string', enum: ['blind', 'followup', 'sound', 'tail', 'audience', 'reuse', 'qc', 'pair', 'seam'] },
      includeDetails: { type: 'boolean' },
      transcribe: { type: 'boolean' },
      transcriptText: id,
      includeRubric: { type: 'boolean' },
      includeGuidelines: { type: 'boolean' },
      knownChecklistDigest: id,
      knownGuidelinesDigest: id
    })
  },
  {
    name: 'record_review', useCase: 'recordReview',
    description: 'Timed checks, optional highlights. reviewId + tokenReceipt adds usage only.',
    inputSchema: read({
      includeDetails: { type: 'boolean' },
      reviewId: id, tokenReceipt, baseReviewId: id, mediaId: id, episode, shot: SHOT, use: USE, mode: MODE,
      checks: { type: 'object' },
      highlights: { type:'array', maxItems:6, items:{ type:'object', required:['start','end','evidence'],
        properties:{ start:{type:'number'}, end:{type:'number'}, evidence:{type:'string',maxLength:240} } } },
      aestheticScores: { type: 'object' },
      machineOverrides: { type: 'object' },
      method: id,
      reviewerModelId: id,
      observedAction: id,
      heardLine: id,
      tailState: id,
      note: id,
      returnNext: { type: 'boolean' }
    })
  },
  {
    name: 'compose_episode', useCase: 'composeEpisode',
    description: 'edit cutPlan: promo(plan/generate brand + text, transitions), narration(generate text/cues/subtitleId, set/remove), score(local music), motion(1080p, frame, sequence), import(libraryOnly), auto+brief, read(jobId,waitMs), effects_catalog, patch(set transitionIn/cameraMotion/keyframes/speedCurve/vfx/fit/fadeIn/fadeOut/picture, settings grade/lut/layers, slip/retime/locked), beats/beat_sync, direct, mv/ad, loudness, note, find(scope=similar), pair(sync), pauses, recut, lyrics, qc, trace, music(fit to length), key(green screen), bundle. viewer_cut: audience feedback. action=avatar: local presenter. action=oral_cut: raw speech, oral.mode=analyze + sources (workflow manual). score: music, select id+expectedSelectedId. action=publish: release packs & publish ledger. Compose/verify/export. Direct interactive timeline editing to open_workbench.',
    inputSchema: read({
      action: { type: 'string', enum: ['compose', 'verify', 'status', 'voice', 'plan_cut', 'save_cut_plan', 'score', 'oral_cut', 'avatar', 'viewer_cut', 'edit', 'publish'] },
      includeDetails:{ type:'boolean' },
      publish: { type:'object', description:'mode: platforms|status|matrix|prepare|regenerate_cover|delete_pack|stage_upload|unstage_upload|extension_handoff|reserve|record. See openbacklot://skills/publish.' },
      audience:{ type:'object', description:'mode=plan(viewId,watched,story,emotion,issues),read,preview(planKey),compare(viewId,watched,prefer,evidence). See workflow/references/finishing.md.' },
      avatar: { type:'object', description:'Local presenter. mode: check/list/register/remove/plan/render/status/cancel. See workflow.' },
      oral: { type: 'object', description: 'mode: analyze(sources,images?), status, read, sample, revise, render or cancel. Reuse sessionId and revision.' },
      score: { type: 'object', additionalProperties: false, required: ['mode'],
        description: '本机纯音乐。get 查看，generate 按分镜生成试听，select 用 id 和 expectedSelectedId 选用或取消（无选曲填 null）。',
        properties: {
          mode: { type: 'string', enum: ['get', 'generate', 'select'] },
          style: { type: 'string', enum: ['auto', 'funk', 'lofi', 'suspense', 'cinematic', 'electronic'] },
          bpm: { type: 'number', minimum: 50, maximum: 200 }, duration: { type: 'number', minimum: 1, maximum: 600 },
          seed: { type: 'integer', minimum: 1, maximum: 2147483647 },
          id: { type: ['string','null'] }, expectedSelectedId: { type: ['string','null'] },
          volume: { type: 'number', minimum: 0.02, maximum: 1 }
        } },
      instruction: { type: 'string', maxLength: 2000 }, sessionId: id, revision: { type: 'integer' }, save: { type: 'boolean' },
      episode, planId: id, mode: MODE, mediaId: id, channelProfile: id,
      shots: { type: 'array', items: SHOT },
      shot: SHOT, voice: id, text: id, operationId,
      exportNle: { type: 'string', enum: ['fcpxml', 'otio', 'jianying'] },
      voiceMix: { type: 'string', enum: ['replace', 'duck', 'keep_ambient'] },
      bgm: id,
      bgmVolume: { type: 'number' },
      subtitleMode: { type: 'string', enum: ['soft_srt', 'burn_in', 'srt_only', 'none'] },
      animatic: { type: 'boolean' }, autoMix: { type: 'boolean' },
      cutPlan: { type: 'object' },
      wait: { type: 'number' },
      force: { type: 'boolean' }
    }, ['episode'])
  },
  {
    name: 'production_plan', useCase: 'productionPlan',
    description: 'Manage plans. delivery: motionComic previews art and speech before shooting. waiveChecks needs explicit consent for that revisionId.',
    inputSchema: read({
      action: { type: 'string', enum: ['propose', 'status', 'pause', 'reopen', 'bind_board', 'confirm'] },
      controlAction: { type: 'string', enum: ['start', 'resume', 'limits', 'cancel', 'confirm_sample', 'reject_sample', 'grant_shot', 'retry_runner'] },
      waiveChecks: { type: 'boolean' },
      runner: { type: 'string', enum: ['chat', 'cindy', 'manual'] },
      planId: id,
      template: { type: 'string', enum: ['prepare', 'episode', 'shots', 'delivery'] },
      episode, revisionId: id, assetsRevisionId: id, mediaId: id, shot: SHOT,
      extra: { type: 'integer', minimum: 1, maximum: 10 },
      sampleSeq: { type: 'integer', minimum: 1 },
      fromSeq: { type: 'integer' },
      throughSeq: { type: 'integer' },
      maxInitial: { type: 'integer' },
      maxRetakes: { type: 'integer' },
      directorPilot: { type: 'boolean' },
      motionComic: { type: 'boolean', description: 'Delivery only. Preview artwork and measured speech before routing stills, subtle motion and video.' },
      maxCalls: { type: 'integer' },
      includeDetails: { type: 'boolean' },
      userConfirmation: id,
      operationId
    }, ['action'])
  },
  {
    name: 'open_workbench', useCase: null,
    description: 'Open the browser workbench. Omit projectId for the home page. Provide projectId for a specific work, review, compare(a,b), focus or add_note.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['open', 'review', 'compare', 'focus', 'add_note'] },
        projectId, episode,
        tab: { enum: ['settings', 'import', 'kickoff'] },
        type: { enum: ['content', 'media', 'render'] },
        versionId: id,
        scope: { type: 'string', enum: ['full', 'review_only'] },
        shot: SHOT, use: USE, mediaId: id, a: id, b: id,
        at: { type: 'number' }, start: { type: 'number' }, end: { type: 'number' }, text: id
      }
    }
  }
];

const byName = new Map(tools.map(tool => [tool.name, tool]));

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

// Returns a JSON-RPC response, or null for notifications.
export async function handleMcp(message, { useCases, caller, workbenchLink, publishBridge }) {
  if (message?.method === 'initialize' || message?.method === 'tools/list') {
    useCases.recordDiscovery?.(caller, message.method, message.params ?? {});
  }
  if (Array.isArray(message)) return rpcError(null, -32600, '不支持批量请求');
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return rpcError(message?.id, -32600, '无效请求');
  const isNotification = !Object.hasOwn(message, 'id');
  const reply = result => isNotification ? null : { jsonrpc: '2.0', id: message.id, result };

  switch (message.method) {
    case 'initialize':
      return reply({
        protocolVersion: message.params?.protocolVersion === '2025-03-26' ? '2025-03-26' : protocolVersion,
        capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
        serverInfo: { name: 'openbacklot', version: APP_VERSION },
        instructions: 'OpenBacklot studio. get_plan(resume=true) returns orders and decisions. guidance and next are optional. get_writing_guide provides project context and schemas. Save drafts with expectedBase. complete_task submits candidates. Present choices, concise review summaries, and one-time workbench links in chat; direct interactive review and timeline editing to open_workbench. Approval and external sharing require authorization. Only a fresh reserved=true permits one submission. Reconcile pending orders by ID. inspect_review_media(evidence="blind") provides a checklist and reviewTemplate. Read openbacklot://skills/* and openbacklot://project/{id}/snapshot via MCP resources for vertical SOPs and live project state.' +
          (caller?.actor === 'agent:cindy'
            ? ' Grant handoffPreflight files via ghost_call(grant_only) before starting.'
            : ' Use runner="chat" for in-session work. Do not assume other hosts’ media tools are available.')
      });
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: tools.map(({ useCase, fixed, ...tool }) => tool) });
    case 'resources/list':
      return reply({ resources: await listMcpResources({ useCases, caller }) });
    case 'resources/templates/list':
      return reply({ resourceTemplates: listMcpResourceTemplates() });
    case 'resources/read': {
      try {
        const uri = message.params?.uri;
        return reply(await readMcpResource(uri, { useCases, caller }));
      } catch (error) {
        const code = error.code === 'NOT_FOUND' ? -32002 : -32602;
        return rpcError(message.id, code, error.message);
      }
    }
    case 'tools/call': {
      const tool = byName.get(message.params?.name);
      if (!tool) return rpcError(message.id, -32602, '未知工具：' + message.params?.name);
      const args = message.params?.arguments ?? {};
      useCases.noteActivity?.(args.projectId);
      try {
        let result;
        if (tool.name === 'record_generation' && args.action === 'reserve' && !args.operationId)
          throw Object.assign(new Error('分步预留须带 operationId。已授权的一步预留可用 prepare_generation(autoReserve=true)。'),{code:'INVALID'});
        if (tool.name === reviewTool) result = await handInReview(args, caller, useCases, workbenchLink);
        else if (tool.name === 'open_workbench') {
          if (args.action === 'add_note') result = await useCases.addNote(args, caller);
          else if (['review', 'compare', 'focus'].includes(args.action)) result = await useCases.workbenchUi(args, caller);
          else result = workbenchLink(args);
        }
        else if (tool.name === 'compose_episode' && args.action === 'publish' && args.publish?.mode === 'extension_handoff') {
          if (!publishBridge) throw Object.assign(new Error('当前运行环境未启用本地浏览器发布助手桥接服务'), { code: 'UNAVAILABLE' });
          result = publishBridge({
            projectId: args.projectId,
            packId: args.publish?.packId,
            recordId: args.publish?.recordId ?? null
          });
        }
        else {
          result = await useCases[tool.useCase]({ ...args, ...(tool.fixed ?? {}) }, caller);
          if (tool.name === 'compose_episode' && args.action === 'publish' && args.publish?.mode === 'reserve' && result?.record?.channel === 'browser_draft' && publishBridge) {
            try {
              result = {
                ...result,
                extensionBridge: publishBridge({
                  projectId: args.projectId,
                  packId: result.pack?.id || args.publish?.packId,
                  recordId: result.record?.id || null
                })
              };
            } catch {}
          }
        }
        const guidance = receiptGuidance(tool.name, args, result, { cindyHost: caller?.actor === 'agent:cindy' });
        const body = guidance ? { ...wrap(result), guidance } : wrap(result);
        const compact = Array.isArray(result) ? result : compactMcpBody(tool.name, args, body);
        const blocks = [{ type: 'text', text: JSON.stringify(compact) }];
        if (Array.isArray(result) && guidance) blocks.push({ type: 'text', text: JSON.stringify({ guidance }) });
        return reply({ content: blocks, structuredContent: body });
      } catch (error) {
        const body = { error: { code: error.code ?? 'FAILED', message: error.message, guidance: errorGuidance(error.code ?? 'FAILED', error.details), ...(error.details ? { details: error.details } : {}) } };
        return reply({ isError: true, content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body });
      }
    }
    default:
      return isNotification ? null : rpcError(message.id, -32601, '不支持的方法：' + message.method);
  }
}

// structuredContent must be an object.
const wrap = result => (result && typeof result === 'object' && !Array.isArray(result)) ? result : { items: result };
