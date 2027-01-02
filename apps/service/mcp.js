import { receiptGuidance, errorGuidance } from './tool-guidance.js';
import { handInReview, reviewTool } from './result-cards.js';
import { compactMcpBody } from './mcp-compact.js';
import { listMcpResources, listMcpResourceTemplates, readMcpResource } from './mcp-resources.js';
import { APP_VERSION } from '../../packages/project/version.js';
// MCP tools for hosts. Approval requires an explicit user decision via approve_version.
export const protocolVersion = '2025-06-18';

const d = (schema, description) => ({ ...schema, description });
const str = description => ({ type: 'string', description });
const bool = description => ({ type: 'boolean', description });
const int = (description, extra = {}) => ({ type: 'integer', ...extra, description });
const num = (description, extra = {}) => ({ type: 'number', ...extra, description });
const obj = (description, extra = {}) => ({ type: 'object', ...extra, description });
const arr = (items, description, extra = {}) => ({ type: 'array', items, ...extra, description });
const id = { type: 'string' };
const projectId = str('Target project identifier returned by manage_project.');
const episode = int('1-based episode number within the project.', { minimum: 1 });
const expectedBase = { type: ['string', 'null'], description: 'Expected current draft or accepted revision ID for optimistic concurrency; pass null when creating the first revision.' };
const operationId = str('Caller-supplied idempotency key; reuse the same value when retrying a write.');
const write = (props, required) => ({ type: 'object', properties: { projectId, ...props, expectedBase, operationId }, required: ['projectId', ...required, 'expectedBase', 'operationId'] });
const read = (props = {}, required = []) => ({ type: 'object', properties: { projectId, ...props }, required: ['projectId', ...required] });
const tokenReceipt = {
  type: 'object', description: 'Measured token usage for this attempt only; media uses jobId and agent uses the individual call ID.',
  properties: {
    source: { enum: ['agent', 'media'], type: 'string', description: 'Whether tokens were spent by the agent or a media model.' },
    receiptId: str('Provider job ID (media) or individual LLM call ID (agent).'),
    totalTokens: int('Total tokens consumed by this attempt.', { minimum: 0 })
  },
  required: ['source', 'receiptId', 'totalTokens']
};
const SHOT = { type: ['string', 'integer'], description: 'Shot identifier or 1-based shot sequence number.' };
const usePrevizVideo = bool('Video only: omit to use an attached blockout, false to skip it once, or true to require one.');
const USE = { type: 'string', enum: ['first_frame', 'last_frame', 'video', 'voice', 'portrait', 'sheet', 'voice_sample'], description: 'Media slot: first_frame, last_frame, video, or voice for shots; portrait, sheet, or voice_sample for assets.' };
const ASSET = str('Asset name in the project asset library.');
const ASSETS_REVISION = str('Optional asset-library revision ID to pin references against.');
const OVERRIDE = { type: 'object', description: 'One-time routing override: {method:"host-model",host,modelId,providerId} or {method:"agent-mcp",server}.' };
const director = { type: 'object', description: '{prompt,references?:mediaId[],duration?} Exact director prompt and references for this take.' };
const MODE = { type: 'string', enum: ['preview', 'trial', 'final'], description: 'Render quality tier: preview, trial, or final.' };
const WRITE_NOTE = ' Saves a local draft only; use complete_task(action="submit_for_review") to submit for approval.';
const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const tools = [
  {
    name: 'approve_version', useCase: 'approveVersion',
    title: 'Approve or Reject Content and Media Versions',
    description: 'Record a user-confirmed approve, reject, or clear verdict on a single content revision or media version. Use only after explicit user confirmation; for submitting drafts without approval, use complete_task instead. Requires expectedCurrent for optimistic concurrency and operationId for idempotency; reversible via verdict="clear".',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: read({
      type: { type: 'string', enum: ['media', 'content'], description: 'Target kind: media for a media version or content for a text/storyboard revision.' },
      versionId: str('Exact media ID or content revision ID confirmed by the user.'),
      verdict: { type: 'string', enum: ['approve', 'reject', 'clear'], description: 'Decision to apply: approve (default), reject, or clear an existing verdict.' },
      expectedCurrent: { type: ['string', 'null'], description: 'Currently accepted version ID at this slot or content target; pass null if none is accepted yet.' },
      note: { type: 'string', maxLength: 2000, description: 'Optional approval note or revision feedback.' },
      waiveChecks: bool('Override blocking storyboard warnings when the user explicitly waived them.'),
      planId: str('Optional production plan ID associated with this approval.'),
      userConfirmation: { type: 'string', minLength: 1, maxLength: 4000, description: 'Audit quote of the user statement explicitly confirming this decision.' },
      operationId
    }, ['type', 'versionId', 'userConfirmation', 'operationId'])
  },
  {
    name: 'manage_project', useCase: 'manageProject',
    title: 'Manage Projects, PPT Decks, Routing, and Workspace Tools',
    description: 'Create, open, list, configure, export, move, or delete OpenBacklot projects, model routing, external sharing grants, local asset/project packs, local audio editing (action="audio_edit"), PPT decks & narrated slide videos (action="ppt"), adaptation pipelines, and local media tool paths. Use get_plan for episode execution progress and save_content for scripts or assets. action="delete" permanently removes or unregisters a project, and repair_tools(set_path|install) requires userConfirmation and operationId.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    inputSchema: { type: 'object', properties: {
      action: { type: 'string', enum: ['list', 'open', 'create', 'routing', 'set_routing', 'originals', 'kickoff_inspect', 'kickoff_apply', 'repair_tools', 'grant_routing', 'set_own_assets', 'set_autonomy', 'remember_preference', 'confirm_suggestions', 'inherit_assets', 'set_checkpoint', 'move', 'delete', 'analyze_song', 'remix_template', 'export_bundle', 'import_bundle', 'presets', 'adapt_analyze', 'adapt_list', 'adapt_draft', 'adapt_compile', 'cost_summary', 'asset_packs', 'project_pack', 'ppt', 'audio_edit'], description: 'Project or workspace management operation to execute.' },
      projectId,
      path: str('Absolute local folder or file path for open, create, move, originals, or bundle actions.'),
      title: str('Human-readable project title; required when creating a project without path.'),
      prompt: str('Creative pitch. In edit mode pass the user’s editing request for local preference suggestions.'),
      localOnly: bool('Block all external cloud transfers for this project when true.'),
      deliveryProfile: str('Target delivery aspect/platform profile identifier.'),
      choice: { type: 'string', enum: ['ai', 'own', 'mixed', 'ask'], description: 'Asset source preference: ai, own, mixed, or ask.' },
      mode: str('Action-specific mode (e.g. edit or trial for create; trash or forget for delete).'),
      specialty: { type: 'string', enum: ['comic', 'mv', 'ad', 'oral'], description: 'Project specialty template: comic, mv, ad, or oral.' },
      template: { type: 'string', enum: ['ecommerce', 'gaming_montage', 'vlog', 'trailer'], description: 'Starter template preset for create or remix_template.' },
      episode,
      includeCatalogs: bool('Include discovered host model catalogs when action="routing".'),
      routing: { type: 'object', description: 'Routing patch for set_routing: {scope:"workspace"|"project", capability:"image"|"video"|"voice"|"review"|"fallback"|"grantWorkspaceModels", value:routeObject|null}. Project scope requires projectId; change grantWorkspaceModels only on explicit consent.' },
      policies: obj('Kickoff or autonomy policy settings object.'),
      grants: arr({ type: 'object' }, 'External transfer grant entries ({capability, provider, allowed?}) for grant_routing.'),
      preference: obj('Creative or model preference payload for remember_preference.'),
      options: obj('audio_edit: path is the absolute output. Supply options {src,trim?,cuts?,speed?} or {splice} or {clips}, plus audio:{volume,denoise,fadeIn,fadeOut,bgm}, sfx and dryRun. Use absolute source paths. Other actions take their own options.'),
      repairAction: { type: 'string', enum: ['inspect', 'rescan', 'set_path', 'install'], description: 'Sub-action for repair_tools: inspect, rescan, set_path, or install.' },
      tool: { type: 'string', enum: ['ffmpeg', 'ffprobe', 'blender', 'whisper', 'avatar'], description: 'Local media tool targeted by repair_tools.' },
      method: str('Install method for repair_tools (e.g. "auto").'),
      customPath: { type: 'string', description: 'Trusted FFmpeg executable or bin folder. Use with repairAction="set_path", userConfirmation, and operationId.' },
      userConfirmation: str('User statement explicitly confirming destructive or tool-installation actions.'),
      operationId,
      lyrics: str('Optional song lyrics text for action="analyze_song".')
    }, required: ['action'] }
  },
  {
    name: 'get_plan', useCase: 'getPlan',
    title: 'Read Project Progress and Next Step',
    description: 'Read current production progress, active orders, permissions, and next recommended step for a project. Read-only; use production_plan to create, pause, or confirm plans, and get_content to read full script or storyboard text. Pass resume=true when resuming work in a new chat.',
    annotations: RO,
    inputSchema: read({
      resume: bool('Include pending generation orders, active permissions, and current shot context for session resume.'),
      knownShotContext: str('Digest of previously read shot context to omit unchanged shot slices.'),
      knownPlanMetaDigest: str('Digest of previously seen plan metadata to omit unchanged blocks.'),
      includeOverview: bool('Include project title, path, and episode summary.'),
      includeSteps: bool('Include detailed step checklist (true) or compact summary only (false).'),
      knownRevisions: arr(id, 'Already-read finalized revision IDs in this session to skip resending unchanged content.')
    })
  },
  {
    name: 'get_writing_guide', useCase: 'getWritingGuide',
    title: 'Read Writing Guide and Content Schema',
    description: 'Fetch project-aware writing rules, JSON schemas, and examples for a specific stage before drafting with save_content or edit_storyboard. Read-only; does not return saved drafts (use get_content for existing drafts). Pass knownGuideDigest to avoid repeating unchanged static rules.',
    annotations: RO,
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['director', 'outline', 'assets', 'episode', 'story_state', 'blocking', 'storyboard', 'shot_prompt', 'shot_expression'], description: 'Production stage whose writing guide and schema to fetch.' },
        projectId,
        episode,
        taskId: str('Optional claimed task ID to scope context.'),
        mode: { type: 'string', enum: ['full', 'repair', 'delta'], description: 'Guide scope: full, repair (fix warnings), or delta.' },
        shot: SHOT,
        revisionId: str('Optional target revision ID when mode="repair".'),
        knownGuideDigest: str('Digest of static guide rules already seen in this session to omit duplicates.'),
        knownDirectorKey: str('Digest of director treatment already seen in this session.'),
        includeStatic: bool('Include static stage writing rules when true.'),
        includeSchema: bool('Include formal JSON schema definition when true.'),
        includeExample: bool('Include a minimal valid example payload when true.')
      },
      required: ['kind']
    }
  },
  {
    name: 'get_content', useCase: 'getContent',
    title: 'Read Saved Script, Assets, and Storyboard Content',
    description: 'Read accepted versions or candidate drafts for scripts, outlines, asset libraries, blocking, or storyboards. Read-only; use get_media for images/videos/audio and get_writing_guide for drafting schemas. Use mode="slice" or mode="digest" and knownRevisionId to minimize payload size.',
    annotations: RO,
    inputSchema: read({
      kind: { type: 'string', enum: ['director', 'outline', 'assets', 'episode', 'story_state', 'blocking', 'storyboard', 'board', 'revision'], description: 'Content artifact kind to read; use "revision" with revisionId for a specific revision.' },
      episode,
      revisionId: str('Specific content revision ID to fetch.'),
      mode: { type: 'string', enum: ['full', 'slice', 'digest'], description: 'Detail level: full document, filtered slice, or compact digest.' },
      knownRevisionId: str('Already-read finalized revision ID to skip resending if unchanged.'),
      shot: SHOT,
      shots: arr(SHOT, 'List of shot numbers or IDs to return when mode="slice".'),
      range: str('Shot range expression (e.g. "1-6") when mode="slice".'),
      assetNames: arr(id, 'Filter specific asset names when kind="assets" and mode="slice".'),
      includeChecks: bool('Include structural validation checks in the response.'),
      includeWarnings: bool('Include non-blocking storyboard or content warnings.'),
      includeAllRevisions: bool('Include historical revisions alongside current draft and accepted versions.')
    })
  },
  {
    name: 'save_content', useCase: 'saveContent',
    title: 'Save Script, Asset, or Storyboard Drafts',
    description: 'Create or patch a versioned local draft for director treatment, outline, assets, episode script, story state, blocking, full storyboard, or a single-shot trial bundle (kind="trial"). For shot-level storyboard edits, use edit_storyboard instead; to submit a draft for approval, use complete_task. Requires expectedBase and operationId.' + WRITE_NOTE,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: write({
      kind: { type: 'string', enum: ['director', 'outline', 'assets', 'episode', 'story_state', 'blocking', 'storyboard', 'trial'], description: 'Content artifact kind to create or patch; kind="trial" creates four starter drafts for a single-shot trial.' },
      episode,
      value: { description: 'Structured JSON payload for structured kinds (outline, assets, director, blocking, storyboard, story_state).' },
      text: str('Plain text or Markdown content (used for episode scripts or full text replacement).'),
      name: str('Optional draft label or single asset name when patching one asset.'),
      patch: obj('Single JSON patch object to merge into the existing draft.'),
      patches: arr({ type: 'object' }, 'Ordered list of patch objects to apply atomically.'),
      replacements: arr({
        type: 'object',
        properties: {
          oldText: str('Exact substring to find in the current text.'),
          newText: str('Replacement substring.'),
          replaceAll: bool('Replace all matching occurrences when true; default replaces the first unique match.')
        }
      }, 'Exact text search-and-replace operations for text drafts.'),
      asset: obj('Single asset definition object to upsert in the asset library.'),
      includeWarnings: bool('Return validation warnings for the newly saved draft.')
    }, ['kind'])
  },
  {
    name: 'edit_storyboard', useCase: 'editStoryboard',
    title: 'Edit Storyboard Shots and Prompts',
    description: 'Modify an episode storyboard at shot granularity: patch fields, apply atomic batch edits, update prompts or expressions, create, reorder, or delete shots. Use save_content for whole-document drafts of other stages. action="delete" removes shots from the new draft revision (previous revisions stay in version history). Requires expectedBase and operationId.' + WRITE_NOTE,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: write({
      action: { type: 'string', enum: ['patch', 'batch_patch', 'batch', 'prompt', 'expression', 'create', 'delete', 'reorder'], description: 'Shot-level storyboard operation to perform.' },
      episode,
      seq: int('1-based target shot sequence number.', { minimum: 1 }),
      patch: obj('Field updates for a single shot (action="patch", "prompt", or "expression").'),
      patches: arr({ type: 'object' }, 'List of per-shot patch objects for action="batch_patch" or "batch".'),
      prompts: arr({ type: 'object' }, 'Per-shot visual/video prompt updates.'),
      shots: arr({ type: 'object' }, 'New shot objects to insert when action="create".'),
      after: int('Shot sequence number after which new shots are inserted (0 inserts at start).'),
      order: arr({ type: 'integer' }, 'New complete ordering of shot sequence numbers for action="reorder".'),
      includeWarnings: bool('Include storyboard continuity and pacing warnings after editing.')
    }, ['action', 'episode'])
  },
  {
    name: 'inspect_stage', useCase: 'inspectStage',
    title: 'Inspect Stage Checks and Resolve Warnings',
    description: 'Run automated quality checks and gate audits on a stage revision, or record evidence-backed warningResolutions, gateChecks, or machineOverrides for a revisionId. Use inspect_review_media for video/audio/image takes; inspect_stage handles script, asset, blocking, and storyboard stages. Writes resolution records when resolution fields are supplied.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: read({
      kind: { type: 'string', enum: ['director', 'outline', 'assets', 'episode', 'story_state', 'blocking', 'storyboard', 'prompt', 'gate'], description: 'Stage or gate target to inspect.' },
      episode,
      revisionId: str('Target content revision ID to inspect or resolve warnings on.'),
      assetsRevisionId: str('Optional asset-library revision ID to cross-check references against.'),
      seq: int('Optional 1-based shot number when kind="prompt" or kind="gate".', { minimum: 1 }),
      fingerprint: str('Revision fingerprint returned by a prior check when submitting overrides.'),
      warningResolutions: arr({
        type: 'object',
        properties: {
          warningId: str('Warning identifier to resolve.'),
          evidence: str('Concrete justification or verification evidence for resolving the warning.')
        },
        required: ['warningId', 'evidence']
      }, 'Evidence-backed resolutions for non-blocking warnings.'),
      gateChecks: obj('Structured gate check outcomes keyed by check ID.'),
      machineOverrides: obj('Override reasons keyed by blocking machine finding ID (at least 10 characters each).'),
      note: str('Optional audit note stored alongside stage check records.'),
      includeFacts: bool('Include extracted stage continuity facts in the response.'),
      includeWarnings: bool('Include full warning details in the response.')
    }, ['kind'])
  },
  {
    name: 'report_host', useCase: 'reportHost',
    title: 'Report Host Capabilities and Model Catalog',
    description: 'Register the connected MCP host environment, media capabilities, and available model catalog with the local OpenBacklot service once per session. Use only to report host capabilities; to change selected project or workspace model routes, use manage_project(action="set_routing").',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        host: str('Host client identifier (e.g. claude-code, codex, cursor, cindy).'),
        profile: str('Optional host profile or environment name.'),
        sessionId: str('Current host session identifier.'),
        executionLocation: { type: 'string', enum: ['local', 'cloud'], description: 'Whether the host runs locally on the user machine or in the cloud.' },
        mediaInput: arr(id, 'Supported media input types (e.g. image, audio, video).'),
        mediaOutput: arr(id, 'Supported media output types the host can generate.'),
        supports: obj('Feature flags object describing host capabilities.'),
        catalog: obj('Available image, video, voice, and review model catalog from the host.'),
        initializeDefaults: bool('Populate default workspace routes from this catalog when none are set.'),
        mcpServer: str('Optional companion MCP server name providing media tools.'),
        mcpCapabilities: { description: 'Capabilities advertised by the companion MCP server.' }
      },
      required: ['host', 'executionLocation', 'supports']
    }
  },
  {
    name: 'manage_tasks', useCase: 'manageTasks',
    title: 'List, Claim, Renew, or Release Studio Tasks',
    description: 'Manage work-queue task leases across agents: list open tasks, claim a task lease, renew an active lease, or release it without delivering. Use complete_task to deliver a claimed task or submit drafts for review.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'claim', 'renew', 'release'], description: 'Task lease operation: list, claim, renew, or release.' },
        projectId,
        status: { type: 'string', enum: ['all', 'open'], description: 'Filter for action="list": open tasks only or all tasks.' },
        taskId: str('Task identifier for claim, renew, or release.'),
        leaseToken: str('Active lease token returned by claim; required for renew and release.'),
        leaseSeconds: int('Requested lease duration in seconds (30 to 3600).', { minimum: 30, maximum: 3600 }),
        takeover: bool('Allow taking over an active lease from an interrupted session when action="claim".'),
        knownRevisions: arr(id, 'Already-read finalized revision IDs to omit unchanged content in claim context.'),
        contextMode: { type: 'string', enum: ['manifest', 'full'], description: 'Amount of task context returned on claim: manifest or full.' }
      },
      required: ['action']
    }
  },
  {
    name: 'complete_task', useCase: 'completeTask',
    title: 'Submit Candidates for Review or Complete a Task',
    description: 'Submit saved drafts or media candidates for user review, present structured decision choices, or complete a claimed task lease. Does not approve versions itself (approval requires explicit user confirmation via approve_version). Present returned choices and one-time links concisely in chat and direct interactive review to open_workbench.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        projectId,
        action: { type: 'string', enum: ['submit_for_review', 'show_choices', 'confirm_image', 'confirm_plan', 'ask_own_assets'], description: 'Handoff action: submit_for_review, show_choices, confirm_image, confirm_plan, or ask_own_assets.' },
        allowWarnings: bool('Permit submitting a draft that has non-blocking warnings.'),
        episode,
        use: USE,
        asset: ASSET,
        repairMediaId: str('Optional existing media ID being repaired.'),
        repairMaskId: str('Optional mask media ID for localized image repair.'),
        assetsRevisionId: ASSETS_REVISION,
        override: OVERRIDE,
        shot: SHOT,
        planId: str('Optional production plan ID for confirm_plan or review submission.'),
        type: { type: 'string', enum: ['content', 'media'], description: 'Candidate type: content or media.' },
        versionId: str('Single content revision ID or media version ID to submit.'),
        versionIds: arr(id, 'Multiple candidate version IDs to present for comparison.'),
        items: arr({
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['content', 'media'], description: 'Item candidate type: content or media.' },
            versionId: str('Candidate revision or media ID.')
          }
        }, 'Batch list of content/media items to submit together.'),
        taskId: str('Claimed task ID when completing a task lease.'),
        leaseToken: str('Lease token for the claimed task.'),
        inputBase: expectedBase,
        content: str('Optional final text payload when completing a text task directly.'),
        patchOps: obj('Optional structured patch payload when completing a task.'),
        operationId
      },
      required: ['projectId']
    }
  },
  {
    name: 'get_media', useCase: 'getMedia',
    title: 'Read Shot, Episode, and Asset Media State',
    description: 'Read attached media versions, active generation orders, reference packets, and trace history for a shot, episode, or asset. Read-only; use attach_media to import files and inspect_review_media to extract review frames or audio metrics. Pass scope="shot" with packet=true for a compact worker packet, or with generationId for full order history. Pass scope="library" to list the shared cross-project library (item ids usable as compose bgm and cutPlan sfx, plus built-in presets); saving into it stays with the user.',
    annotations: RO,
    inputSchema: read({
      includeDetails: bool('Return full metadata fields instead of compact summaries.'),
      scope: { type: 'string', enum: ['shot', 'episode', 'asset', 'library'], description: 'Target level to query: shot, episode, or asset; library lists the shared cross-project library.' },
      generationId: str('Specific generation order ID to retrieve full request/trace history.'),
      query: str('Optional semantic or text query to search logged takes and moments. With scope="library": a category id (sfx, bgm, voice, reference, style...) or a keyword.'),
      audit: bool('Include missing slots and readiness audit diagnostics.'),
      packet: bool('When scope="shot", return a self-contained compact shot worker packet with accepted references and routes.'),
      assetNames: arr(id, 'Filter specific asset names when scope="asset".'),
      planId: str('Optional production plan ID to filter active orders.'),
      episode,
      shot: SHOT,
      assetsRevisionId: ASSETS_REVISION,
      includePrevizKit: bool('Include 3D/blockout previz kit metadata when available.'),
      includeMotionSource: bool('Include persisted Web Motion HTML and spec source for a motion shot.'),
      motionMediaId: str('Specific Web Motion media ID whose persisted source to return.')
    }, ['scope'])
  },
  {
    name: 'prepare_generation', useCase: 'prepareGeneration',
    title: 'Prepare Shot or Asset Generation Request',
    description: 'Resolve exact prompts, accepted reference files, active model route, and cost/permission checks for one shot or asset generation, and optionally reserve a budget slot when autoReserve=true. Does not call external generation APIs itself; use record_generation to track submitted jobs and attach_media to save returned files. Pass use="next" to pick the next pending shot automatically.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: read({
      usePrevizVideo,
      episode,
      planId: str('Optional production plan ID governing permissions and budget limits.'),
      shot: SHOT,
      use: { type: 'string', enum: [...USE.enum, 'next'], description: 'Target media slot to prepare, or "next" to resolve the next unfinished shot.' },
      asset: ASSET,
      repairMediaId: str('Existing media ID to repair or regenerate from.'),
      repairMaskId: str('Mask media ID restricting localized image edits.'),
      repairFocus: { type: 'string', maxLength: 260, description: 'Short description of the specific defect to fix in a repair attempt.' },
      assetsRevisionId: ASSETS_REVISION,
      override: OVERRIDE,
      knownPreferenceKey: str('Previously seen creative preference key to skip repeating unchanged guidance.'),
      knownCreativeDigest: str('Previously seen scene creativeDigest to skip repeating static layout/cast.'),
      director,
      requestKey: str('Caller-defined deduplication key for this generation request.'),
      includeDetails: bool('Include full resolved route and reference details.'),
      autoReserve: bool('Immediately reserve a generation slot in the same call when authorized.'),
      autonomous: bool('Indicate execution inside an authorized autonomous plan run.'),
      operationId
    }, ['use'])
  },
  {
    name: 'record_generation', useCase: 'recordGeneration',
    title: 'Track Media Generation Order Lifecycle',
    description: 'Record local lifecycle transitions for an external media generation order: reserve a budget slot, mark submitted with provider jobId, log failed/unknown status, release an unused reservation, or append late token usage/receipts. Use prepare_generation to build prompts and attach_media to store finished output files. action="reserve" requires operationId; action="submitted" with generationId and jobId does not.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        includeDetails: bool('Include full order record in the response.'),
        projectId,
        action: { type: 'string', enum: ['reserve', 'submitted', 'failed', 'unknown', 'release', 'usage', 'receipt'], description: 'Lifecycle transition to record for the generation order.' },
        director,
        requestKey: str('Request deduplication key matching prepare_generation.'),
        submission: { type: 'object', description: 'Submitted prompt/params summary ({asPrepared:true|prompt,params?}); public fields only, no credentials.' },
        preferenceKey: str('Preference key returned by prepare_generation to bind creative preferences.'),
        generationId: str('Existing generation order ID returned by reserve or prepare_generation(autoReserve=true).'),
        usePrevizVideo,
        episode,
        shot: SHOT,
        use: USE,
        asset: ASSET,
        repairMediaId: str('Media ID targeted by a repair order.'),
        repairMaskId: str('Mask media ID for a localized repair order.'),
        repairFocus: { type: 'string', maxLength: 260, description: 'Concise defect focus for a repair order.' },
        assetsRevisionId: ASSETS_REVISION,
        override: OVERRIDE,
        autonomous: bool('Indicate execution inside an authorized autonomous plan run.'),
        planId: str('Production plan ID associated with this order.'),
        jobId: str('External provider job ID returned upon submission.'),
        reportedModel: str('Actual model ID reported by the provider.'),
        tokenReceipt,
        reason: str('Failure, unknown-state, or release explanation.'),
        retryable: bool('Whether a failed generation may be safely retried.'),
        providerFailed: bool('True when the external provider confirmed failure rather than a local transport error.'),
        operationId
      },
      required: ['projectId', 'action']
    }
  },
  {
    name: 'attach_media', useCase: 'attachMedia',
    title: 'Attach, Generate Locally, or Detach Media Files',
    description: 'Attach generated or user-supplied image, video, or audio files to a shot or asset slot, create zero-cost local FFmpeg repairs/2.5D motion/Web Motion overlays, or detach an unapproved file (detach=true). inspect=true returns a blind inspection and reviewTemplate. For full episode timeline editing and export, use compose_episode instead. Can fetch a remote url when supplied; omit operationId when reconciling an existing generationId.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        includeDetails: bool('Return full media metadata and inspection summary.'),
        projectId,
        generationId: str('Generation order ID this output fulfills; omit operationId when provided.'),
        jobId: str('Provider job ID for synchronous generation results.'),
        reportedModel: str('Model identifier reported by the generation provider.'),
        submission: obj('Public prompt and parameter summary used to produce this media.'),
        tokenReceipt,
        episode,
        shot: SHOT,
        waitResult: obj('Completed wait_result with jobId, downloaded.savedPath and optional tokenReceipt.'),
        use: { type: 'string', enum: [...USE.enum, 'previz_still', 'previz_video', 'motion_overlay'], description: 'Target media slot including previz_still, previz_video, and motion_overlay.' },
        legend: str('Optional short caption or slate label for the attached take.'),
        expectedPreviz: expectedBase,
        detach: bool('Detach the referenced media item from its slot when true.'),
        planId: str('Optional production plan ID associated with this attachment.'),
        asset: ASSET,
        assetsRevisionId: ASSETS_REVISION,
        path: str('Absolute local path to an image, video, or audio file to attach.'),
        url: str('Remote HTTP(S) media URL to download and attach when authorized.'),
        base64: str('Base64-encoded media payload (use with filename).'),
        filename: str('Suggested filename with extension when attaching via base64 or url.'),
        repairFromMediaId: str('Source media ID for localRepair or derivative generation.'),
        extractAudio: { type: 'object', description: 'Extract voice_sample/voice clip natively from an existing mediaId: {mediaId,start?,end?}.' },
        localRepair: { type: 'object', description: '{autoTrim?,cropBars?,headCut?,tailCut?,cutRanges?,speed?,zoomEnd?,colorAnchor?,audioShift?,spliceTakes?,spliceProposal?,static25d?,sliceGrid?}' },
        static25d: obj('2.5D Ken Burns / camera motion specification applied to a still image.'),
        sliceGrid: obj('Grid slicing parameters to split a multi-panel contact sheet into individual frames.'),
        webMotion: { type: 'object', description: '{template?,title?,subtitle?,badge?,kicker?,lines?,beats?,metrics?,highlight?,assetId?,assets?,html?,theme?,duration?,start?,engine?,mode?,previewFrames?,basedOnMediaId?}' },
        inspect: bool('Run immediate local frame/audio inspection after attaching.'),
        handoffOnly: bool('When inspect=true for a separate blind reviewer, save the review handoff packet on disk and return only a compact summary to avoid bloating the generation worker context.'),
        dispatchPerception: bool('Request host multimodal perception alongside local inspection when authorized.'),
        compactFrames: bool('Return compact contact-sheet preview frames to save tokens.'),
        frames: arr({ type: 'number' }, 'Explicit timestamps in seconds to extract preview frames.'),
        frameCount: int('Number of evenly spaced frames to extract when inspecting.'),
        denseFrames: bool('Extract high-frequency frames for fine motion checks.'),
        transcribe: bool('Run local Whisper transcription on attached audio/video.'),
        transcriptText: str('Caller-supplied transcript text to store with the media.'),
        includeRubric: bool('Include detailed visual/audio review rubric in inspection output.'),
        includeGuidelines: bool('Include review guidelines in inspection output.'),
        knownChecklistDigest: str('Digest of previously seen checklist to omit unchanged text.'),
        knownGuidelinesDigest: str('Digest of previously seen guidelines to omit unchanged text.'),
        operationId
      },
      required: ['projectId']
    }
  },
  {
    name: 'inspect_review_media', useCase: 'inspectReviewMedia',
    title: 'Inspect Media Frames, Audio, and QC Evidence',
    description: 'Extract contact sheets, keyframes, audio waveforms, transcripts, QC metrics, sync pairs, cut seams, or blind A/B review templates for a media version or rendered cut. Read-only inspection that writes no verdict; submit review conclusions with record_review afterward.',
    annotations: RO,
    inputSchema: read({
      mediaId: str('Target media version ID to inspect.'),
      episode,
      shot: SHOT,
      use: USE,
      mode: MODE,
      frames: arr({ type: 'number' }, 'Specific timestamps in seconds to extract frames. A single timestamp returns one 720px-wide frame for checking faces and hands.'),
      frameCount: int('Number of frames to sample across the clip.'),
      denseFrames: bool('Extract dense frame intervals around motion or cuts.'),
      compactFrames: bool('Return compact contact-sheet layout to minimize image count.'),
      denseStart: int('Start offset in milliseconds or frame index for dense sampling.', { minimum: 0 }),
      crop: arr({ type: 'integer' }, 'Crop rectangle [x, y, width, height] in pixels for detail zoom.'),
      regions: obj('pair: {edit?, protect?} boxes [x, y, width, height] in source pixels to verify targeted edits vs untouched areas.'),
      window: arr({ type: 'number' }, 'Time window [startSeconds, endSeconds] to inspect around a cut seam or clip segment.'),
      forceFrames: bool('Force fresh frame extraction even if cached previews exist.'),
      dispatchPerception: bool('Prepare payload for host multimodal perception.'),
      compareFindingId: str('Prior finding ID to verify whether a retake fixed the issue.'),
      compareMediaId: str('Second media ID to compare side by side.'),
      mediaIds: arr(id, 'Up to 12 media IDs for batch QC or A/B comparison.', { maxItems: 12 }),
      offsetSeconds: num('pair / seam with compareMediaId: second media time minus first media time, in seconds.'),
      sync: bool('Check audio-visual sync alignment when evidence="pair".'),
      intervalOffset: int('Frame sampling interval offset index.', { minimum: 0 }),
      evidence: { type: 'string', enum: ['blind', 'followup', 'sound', 'tail', 'audience', 'reuse', 'qc', 'pair', 'seam'], description: 'Inspection mode: blind (checklist + reviewTemplate), followup, sound, tail, audience (blind A/B), reuse, qc, pair, or seam (with compareMediaId: best cuts between two overlapping takes of one dancer, ready for localRepair.spliceTakes).' },
      includeDetails: bool('Include extended technical FFprobe and loudness metrics.'),
      transcribe: bool('Transcribe clip speech locally using Whisper when available.'),
      transcriptText: str('Caller-supplied transcript text to compare against expected dialogue.'),
      includeRubric: bool('Include scoring rubric text in the response.'),
      includeGuidelines: bool('Include review guidelines in the response.'),
      knownChecklistDigest: str('Digest of already-read checklist to avoid repetition.'),
      knownGuidelinesDigest: str('Digest of already-read guidelines to avoid repetition.')
    })
  },
  {
    name: 'record_review', useCase: 'recordReview',
    title: 'Record Structured Media Review Verdict',
    description: 'Save timed quality checks, usable clip highlights, aesthetic scores, and optional token receipts for a media version or render. Pending results return a reviewTemplate for missing evidence. Use inspect_review_media first to gather evidence, and approve_version for user-confirmed final approval. Pass reviewId with tokenReceipt alone to append late usage to an existing review.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: read({
      includeDetails: bool('Include full stored review record in the response.'),
      reviewId: str('Existing review ID when appending a late tokenReceipt.'),
      tokenReceipt,
      baseReviewId: str('Prior review ID that this follow-up review supersedes.'),
      mediaId: str('Reviewed media version ID.'),
      episode,
      shot: SHOT,
      use: USE,
      mode: MODE,
      checks: obj('Check results keyed by dimension (visual, action, continuity, pacing, sound, or image), each {conclusion, evidence}.'),
      highlights: arr({
        type: 'object',
        required: ['start', 'end', 'evidence'],
        properties: {
          start: num('Usable range start time in seconds.'),
          end: num('Usable range end time in seconds.'),
          evidence: { type: 'string', maxLength: 240, description: 'Short note describing why this range is usable.' }
        }
      }, 'Up to 6 usable timestamp ranges within the take.', { maxItems: 6 }),
      aestheticScores: obj('Optional aesthetic sub-scores object.'),
      machineOverrides: obj('Override justifications keyed by blocking machine finding ID (at least 10 characters each).'),
      method: str('Review method identifier (e.g. host-vision, blind).'),
      reviewerModelId: str('Model ID that performed the visual/audio review.'),
      observedAction: str('Concise summary of the physical action observed in the take.'),
      heardLine: str('Spoken dialogue actually heard in the audio track.'),
      tailState: str('Visual/audio state of the final frames for cut-seam continuity.'),
      note: str('Additional reviewer note or retake advice.'),
      returnNext: bool('Include the next recommended production action in the response.')
    })
  },
  {
    name: 'compose_episode', useCase: 'composeEpisode',
    title: 'Edit Timelines, Render Episodes, Score Music, and Publish',
    description: 'Edit multi-track episode timelines (cutPlan), render FFmpeg previews/finals, synthesize offline voiceovers, generate local instrumental scores, run talking-head oral cuts or local avatars, export NLE timelines (FCPXML/OTIO/Jianying), and manage multi-platform release packs and publishing ledgers (action="publish"). For single-shot file imports use attach_media; for interactive human timeline UI editing open open_workbench. action="publish" can delete release packs or hand off uploads to external platforms.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    inputSchema: read({
      action: { type: 'string', enum: ['compose', 'verify', 'status', 'voice', 'plan_cut', 'save_cut_plan', 'score', 'oral_cut', 'avatar', 'viewer_cut', 'edit', 'publish'], description: 'Episode finishing action: compose (default), verify, status, voice, plan_cut, save_cut_plan, score, oral_cut, avatar, viewer_cut, edit, or publish.' },
      includeDetails: bool('Include full render, timeline, or pack metadata in the response.'),
      publish: { type: 'object', description: 'Publishing payload for action="publish". mode: platforms|status|matrix|prepare|regenerate_cover|delete_pack|stage_upload|unstage_upload|extension_handoff|reserve|record. See openbacklot://skills/publish.' },
      audience: { type: 'object', description: 'mode=plan(viewId,watched,story,emotion,issues),read,preview(planKey),compare(viewId,watched,prefer,evidence),craft_report (episode screening counts only, no mediaId). See workflow/references/finishing.md.' },
      avatar: { type: 'object', description: 'Local presenter payload for action="avatar". mode: check|list|register|remove|plan|render|status|cancel.' },
      oral: { type: 'object', description: 'Talking-head cut payload for action="oral_cut". mode: analyze(sources,images?)|status|read|sample|revise|render|cancel; reuse sessionId and revision.' },
      score: {
        type: 'object', additionalProperties: false, required: ['mode'],
        description: 'Local instrumental soundtrack options: get current state, generate audition tracks from storyboard, or select/clear a track using id and expectedSelectedId (null clears).',
        properties: {
          mode: { type: 'string', enum: ['get', 'generate', 'select'], description: 'Score operation: get, generate, or select.' },
          style: { type: 'string', enum: ['auto', 'funk', 'lofi', 'suspense', 'cinematic', 'electronic', 'guofeng', 'piano', 'upbeat'], description: 'Musical genre preset or auto. guofeng is Chinese period style (plucked strings and flute), piano is a solo ballad, upbeat is light pop.' },
          bpm: num('Tempo in beats per minute (50 to 200).', { minimum: 50, maximum: 200 }),
          duration: num('Target music duration in seconds (1 to 600).', { minimum: 1, maximum: 600 }),
          seed: int('Deterministic random seed for reproducible synthesis.', { minimum: 1, maximum: 2147483647 }),
          id: { type: ['string', 'null'], description: 'Generated score track ID to select, or null to clear selection.' },
          expectedSelectedId: { type: ['string', 'null'], description: 'Currently selected track ID for optimistic concurrency; null if none selected.' },
          volume: num('Background score mix level (0.02 to 1.0).', { minimum: 0.02, maximum: 1 })
        }
      },
      instruction: { type: 'string', maxLength: 2000, description: 'User feedback for the current edit. Import, patch, motion, speech_edit, polish, intent and adopt extract local suggestions.' },
      sessionId: str('Active oral_cut or edit session identifier to continue.'),
      revision: int('Session revision number for optimistic concurrency.'),
      save: bool('Persist proposed cut plan or edit changes when true.'),
      episode,
      planId: str('Optional production plan ID associated with this render.'),
      mode: MODE,
      mediaId: str('Specific rendered media ID to verify, inspect, or export.'),
      channelProfile: str('Target delivery aspect/platform channel profile.'),
      shots: arr(SHOT, 'Subset of shot numbers or IDs to compose or synthesize.'),
      shot: SHOT,
      voice: str('Voice identifier for offline TTS synthesis (action="voice").'),
      text: str('Explicit dialogue or narration text override.'),
      operationId,
      exportNle: { type: 'string', enum: ['fcpxml', 'otio', 'jianying'], description: 'Export editable timeline package in fcpxml, otio, or jianying format.' },
      voiceMix: { type: 'string', enum: ['replace', 'duck', 'keep_ambient'], description: 'How dialogue mixes with clip audio: replace, duck, or keep_ambient.' },
      bgm: str('Background music library item ID (the user\'s lib_* or a built-in builtin-bgm-*, listed by get_media scope="library") or allowed local audio path.'),
      bgmVolume: num('Background music volume level (0.02 to 1.0).'),
      subtitleMode: { type: 'string', enum: ['soft_srt', 'burn_in', 'srt_only', 'none'], description: 'Subtitle output mode: soft_srt, burn_in, srt_only, or none.' },
      animatic: bool('Render a storyboard animatic using stills and timing before video takes exist.'),
      autoMix: bool('Automatically balance dialogue, SFX, and background music levels.'),
      cutPlan: obj('Structured Video Studio edit operation or timeline patch payload (pipeline (run 1-12 deterministic steps locally in one call), learning: read/feedback/collect/apply_style, promo, narration, score, motion (action=preflight checks layout and timing without changing the timeline, autoFix=safe|off), contact_sheet (mode=mobile_readability), import, relink (swap a source for its original file, cuts kept), auto, read, effects_catalog, patch, beats, beat_sync, direct, mv, ad, loudness, note, find, pair, join (best cut between two overlapping takes, pick=1 makes the joined clip), backdrop (another scene behind one person on a plain backdrop; apply=true processes the clip), listen (WAV excerpts, silences, source alignment), speech_edit (cuts and line corrections), pauses, recut, lyrics, qc, trace, music, key, bundle; async edit ops accept waitMs 0-120000).'),
      wait: num('Optional wait timeout in seconds (0–600) for episode compose renders. For action="edit", use cutPlan.waitMs (0–120000 ms).'),
      force: bool('Force re-render even when cached outputs are up to date.')
    }, ['episode'])
  },
  {
    name: 'production_plan', useCase: 'productionPlan',
    title: 'Create and Control Production Plans',
    description: 'Propose, inspect status, confirm, bind storyboard revisions, pause, reopen, adjust retry/call limits, or cancel autonomous production plans. Use get_plan for a quick read-only snapshot of current next steps. Confirming or waiving checks (waiveChecks=true) requires explicit userConfirmation and operationId.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: read({
      action: { type: 'string', enum: ['propose', 'status', 'pause', 'reopen', 'bind_board', 'confirm'], description: 'Plan lifecycle action: propose, status, pause, reopen, bind_board, or confirm.' },
      controlAction: { type: 'string', enum: ['start', 'resume', 'limits', 'cancel', 'confirm_sample', 'reject_sample', 'grant_shot', 'retry_runner'], description: 'Runtime control action on an active plan.' },
      waiveChecks: bool('Explicitly waive blocking storyboard checks for the bound revisionId when confirmed by the user.'),
      runner: { type: 'string', enum: ['chat', 'cindy', 'manual'], description: 'Execution runner: chat (in-session default), cindy (background worker), or manual (stop after each shot).' },
      planId: str('Target production plan identifier.'),
      template: { type: 'string', enum: ['prepare', 'episode', 'shots', 'delivery'], description: 'Plan scope template: prepare, episode, shots, or delivery.' },
      episode,
      revisionId: str('Storyboard or content revision ID to bind to this plan.'),
      assetsRevisionId: str('Asset-library revision ID to bind to this plan.'),
      mediaId: str('Sample take media ID for confirm_sample or reject_sample.'),
      shot: SHOT,
      extra: int('Additional retry or budget slots to grant (1 to 10).', { minimum: 1, maximum: 10 }),
      sampleSeq: int('1-based shot number selected as the pilot sample take.', { minimum: 1 }),
      fromSeq: int('Starting shot sequence number for a partial-episode plan.'),
      throughSeq: int('Ending shot sequence number for a partial-episode plan.'),
      excludedShots: arr(str('Shot ID or 1-based sequence number'), 'Optional shots unchecked/excluded by the user so the plan skips generating them.'),
      excludedSteps: arr(str('Content step key such as outline or episode:2'), 'Optional content steps unchecked/excluded by the user.'),
      maxInitial: int('Maximum initial generation calls per shot.'),
      maxRetakes: int('Maximum automated retake attempts per shot.'),
      directorPilot: bool('Run a single pilot shot for user style approval before batch filming.'),
      motionComic: { type: 'boolean', description: 'Delivery only: preview artwork and measured speech before routing stills, subtle motion, and video.' },
      maxCalls: int('Hard upper limit on total generation calls for this plan.'),
      includeDetails: bool('Include full per-shot plan ledger in the response.'),
      knownPlanDigest: str('Previously seen planDigest to omit unchanged steps and audit blocks.'),
      userConfirmation: str('User statement explicitly confirming plan start, budget, or check waivers.'),
      operationId
    }, ['action'])
  },
  {
    name: 'open_workbench', useCase: null,
    title: 'Open Local Browser Workbench or Add Timeline Note',
    description: 'Generate a one-time local browser Video Studio URL for the home gallery, a project workspace, a specific review/compare view, or focus target, or add a timestamped review note (action="add_note"). Omit projectId to open the home page; use approve_version for formal approval decisions and compose_episode for programmatic edits.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['open', 'review', 'compare', 'focus', 'add_note'], description: 'Workbench action: open (default), review, compare, focus, or add_note.' },
        projectId,
        episode,
        tab: { type: 'string', enum: ['settings', 'import', 'kickoff'], description: 'Optional initial workbench tab: settings, import, or kickoff.' },
        type: { type: 'string', enum: ['content', 'media', 'render'], description: 'Target item type for review or focus: content, media, or render.' },
        versionId: str('Specific revision or media version ID to open in review view.'),
        scope: { type: 'string', enum: ['full', 'review_only'], description: 'Workbench access scope: full studio or review_only.' },
        shot: SHOT,
        use: USE,
        mediaId: str('Media item ID to focus or attach a timestamped note to.'),
        a: str('First media or version ID for action="compare".'),
        b: str('Second media or version ID for action="compare".'),
        at: num('Single timestamp in seconds for focus or add_note.'),
        start: num('Range start timestamp in seconds for add_note.'),
        end: num('Range end timestamp in seconds for add_note.'),
        text: str('Note text content for action="add_note".')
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
        instructions: 'OpenBacklot studio. get_plan(resume=true) returns orders and decisions. guidance and next are optional. get_writing_guide provides project context and schemas. Save drafts with expectedBase. complete_task submits candidates. Present choices, concise review summaries, and one-time workbench links in chat; direct interactive review and timeline editing to open_workbench. Approval and external sharing require authorization. Only a fresh reserved=true permits one submission. Reconcile pending orders by ID. attach_media(inspect=true) or inspect_review_media(evidence="blind") returns a checklist and reviewTemplate. Pending reviews return a template for missing evidence. Read openbacklot://skills/* and openbacklot://project/{id}/snapshot via MCP resources for vertical SOPs and live project state.' +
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
        const audio = tool.name === 'compose_episode' && args.action === 'edit' && args.cutPlan?.op === 'listen'
          ? result?.audioBlock : null;
        if (audio) delete result.audioBlock;
        const guidance = receiptGuidance(tool.name, args, result, { cindyHost: caller?.actor === 'agent:cindy' });
        const body = guidance ? { ...wrap(result), guidance } : wrap(result);
        const compact = Array.isArray(result) ? result : compactMcpBody(tool.name, args, body);
        const blocks = [{ type: 'text', text: JSON.stringify(compact) }];
        if (Array.isArray(result) && guidance) blocks.push({ type: 'text', text: JSON.stringify({ guidance }) });
        if (audio) blocks.push(audio);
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
