// Build the Cindy plugin from this repository.
// Copies the service runtime into plugins/cindy/node/openbacklot and generates the
// tool list in ghost.json and locales from apps/service/mcp.js, so the plugin and
// the service never disagree about tools or version.
//   node distribution/build-cindy-plugin.mjs [--bump patch|minor|major] [--no-bump] [--notes "..."]
import fs from 'node:fs';
import { publicSkills } from './skill-files.mjs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tools } from '../apps/service/mcp.js';
import { stripSchemaDescriptions, slimDirectorExample } from '../apps/service/mcp-compact.js';
import { writingGuide } from '../packages/production/guides.js';
import { REVIEW_KIT_VERSION, MACHINE_RULES, JUDGED_RULES, rubricText } from '../packages/production/review-kit.js';
import { craftKnowledgeManual } from '../packages/production/craft-knowledge.js';
import { modelKnowledgeManual } from '../packages/production/model-prompt.js';
import { validateCindyPlugin, TOOLS_BUDGET_BYTES as MAX_TOOLS_BYTES } from './cindy-manifest-check.mjs';
import { jaLocale, koLocale } from './locale-translations.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const plugin = path.join(repo, 'plugins/cindy');
const runtime = path.join(plugin, 'node/openbacklot');
const pkgFile = path.join(repo, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));

const argv = process.argv.slice(2);
const noBump = argv.includes('--no-bump');
const flagVal = name => {
  const idx = argv.indexOf(name);
  return idx >= 0 && argv[idx + 1] && !argv[idx + 1].startsWith('--') ? argv[idx + 1] : null;
};
const explicitBump = flagVal('--bump') || process.env.OPENBACKLOT_BUMP || null;
const explicitNotes = flagVal('--notes');

function bumpSemver(ver, kind = 'patch') {
  const m = String(ver).match(/^(\d+)\.(\d+)\.(\d+)(.*)$/);
  if (!m) throw Error('package.json version 不是合法 SemVer：' + ver);
  let [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (kind === 'major') { maj++; min = 0; pat = 0; }
  else if (kind === 'minor') { min++; pat = 0; }
  else if (kind === 'patch') { pat++; }
  else throw Error('未知的版本递增类型：' + kind + '（须为 patch / minor / major）');
  return `${maj}.${min}.${pat}`;
}

const dirs = ['apps/service', 'apps/workbench', 'packages/project', 'packages/production', 'packages/media', 'extensions/publish-companion'];
const excludedDirectories = new Set(['doc', 'docs', '__pycache__', 'node_modules']);
function listFiles(rootDir) {
  if (!fs.existsSync(rootDir)) return [];
  const files = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const name = entry.name;
    if (name.startsWith('.') || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (excludedDirectories.has(name.toLowerCase())) continue;
      for (const file of listFiles(path.join(rootDir, name))) files.push(path.join(name, file));
    } else if (entry.isFile() && !/\.(?:cindy|py[co]|log|sqlite|db|key|pem|p12)$/i.test(name)) {
      files.push(name);
    }
  }
  return files.sort();
}

const GENERATED_MANUALS = new Set(['guide-script', 'guide-director', 'guide-storyboard', 'review-rubric', 'craft-knowledge', 'model-knowledge']);
const skills = publicSkills(repo);
const indexFile = path.join(plugin, 'manual/workflow/references/skills.md');
const skillIndex = skills.catalog.map(s => [
  '## ' + s.slug + ' · ' + s.boundary, s.whenToUse.join(' / '), s.costHint,
  '跳过情形为' + s.skipWhen.join(' / '), '可用工具 ' + s.tools.join(', '), s.starterPrompt
].join('\n\n')).join('\n\n');
fs.writeFileSync(indexFile, '# OB 内置技能索引\n\n由 skills/catalog.json 生成。按当前授权和工具返回执行。\n\n' + skillIndex + '\n');
const runtimeFiles = [
  ...skills.files,
  'LICENSE',
  ...dirs.flatMap(dir => listFiles(path.join(repo, dir)).map(f => path.join(dir, f)))
];
const pluginShellFiles = [
  'main.js', 'settings.html', 'settings.js', 'settings.css', 'node/worker.cjs',
  ...listFiles(path.join(plugin, 'ui')).map(f => path.join('ui', f)),
  ...listFiles(path.join(plugin, 'manual')).filter(f => !GENERATED_MANUALS.has(f.split(/[\\/]/)[0])).map(f => path.join('manual', f)),
].filter(f => fs.existsSync(path.join(plugin, f))).sort();

function computeSourceHash() {
  const h = createHash('sha256');
  for (const rel of runtimeFiles) {
    if (rel === 'packages/project/version.js') continue;
    h.update('rt:' + rel + '\0').update(fs.readFileSync(path.join(repo, rel))).update('\0');
  }
  for (const rel of pluginShellFiles) {
    h.update('pl:' + rel + '\0').update(fs.readFileSync(path.join(plugin, rel))).update('\0');
  }
  for (const rel of ['distribution/build-cindy-plugin.mjs', 'distribution/skill-files.mjs', 'distribution/locale-translations.mjs']) {
    h.update('dist:' + rel + '\0').update(fs.readFileSync(path.join(repo, rel))).update('\0');
  }
  return h.digest('hex');
}

const historyFile = path.join(repo, 'dist/.build-history.json');
let history = null;
try { history = JSON.parse(fs.readFileSync(historyFile, 'utf8')); } catch {}
const contentHash = computeSourceHash();
const archiveDir = path.join(repo, 'dist/releases');
const alreadyReleased = ver =>
  fs.existsSync(path.join(archiveDir, `openbacklot-${ver}.cindy`)) ||
  (history?.lastVersion === ver);

if (explicitBump) {
  const nextVer = bumpSemver(pkg.version, explicitBump);
  console.log(`版本号显式递增（${explicitBump}）：${pkg.version} → ${nextVer}`);
  pkg.version = nextVer;
  fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
} else if (!noBump && alreadyReleased(pkg.version) && history?.lastContentHash && history.lastContentHash !== contentHash) {
  const nextVer = bumpSemver(pkg.version, 'patch');
  console.log(`检测到源码变更且 ${pkg.version} 已构建过，版本号自动递增：${pkg.version} → ${nextVer}`);
  pkg.version = nextVer;
  fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
}

// Keep direct downloads aligned with version bumps. Prereleases keep the stable links.
if (/^\d+\.\d+\.\d+$/.test(pkg.version)) {
  for (const name of ['README.md', 'README.zh-CN.md']) {
    const file = path.join(repo, name);
    if (!fs.existsSync(file)) continue;
    const current = fs.readFileSync(file, 'utf8');
    const next = current.replace(
      /OpenBacklot\/releases\/download\/v[\d.]+\/(openbacklot|dsh-plugin-openbacklot)-[\d.]+\.(cindy|zip)/g,
      `OpenBacklot/releases/download/v${pkg.version}/$1-${pkg.version}.$2`
    );
    if (next !== current) fs.writeFileSync(file, next);
  }
}

// Sync single version source-of-truth into packages/project/version.js before copying runtime.
const versionJsFile = path.join(repo, 'packages/project/version.js');
if (fs.existsSync(versionJsFile)) {
  const cur = fs.readFileSync(versionJsFile, 'utf8');
  const next = cur.replace(/export const FALLBACK_VERSION = '[^']+';/, `export const FALLBACK_VERSION = '${pkg.version}';`);
  if (next !== cur) fs.writeFileSync(versionJsFile, next, 'utf8');
}
// 1. Runtime copy: only what the service needs at run time.
// Whole runtime directories: the service, the workbench and packages. Tests and docs stay out.
fs.rmSync(runtime, { recursive: true, force: true });
for (const file of runtimeFiles) {
  const to = path.join(runtime, file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(path.join(repo, file), to);
}
fs.writeFileSync(path.join(runtime, 'package.json'), JSON.stringify({ type: 'module', private: true, version: pkg.version, license: pkg.license }, null, 2) + '\n');

// 1b. Single-source-of-truth static manuals (auto-generated from packages/production so runtime delta calls stay tiny).
const STATIC_GUIDE_MANUALS = [
  {
    name: 'guide-script',
    title: '大纲、剧本与剧情状态静态写作规范',
    description: '大纲（outline）、分集剧本（episode）与剧情状态（story_state）的静态写作规范、输出结构与范例',
    kinds: ['outline', 'episode', 'story_state']
  },
  {
    name: 'guide-director',
    title: '导演阐述、设定库与全场调度静态写作规范',
    description: '导演阐述（director）、角色场景设定（assets）与全场调度（blocking）的静态写作规范、输出结构与范例',
    kinds: ['director', 'assets', 'blocking']
  },
  {
    name: 'guide-storyboard',
    title: '分镜、提示词与表现力静态写作规范',
    description: '分镜（storyboard）、镜头提示词（shot_prompt）与表现力四栏（shot_expression）的静态写作规范、输出结构与范例',
    kinds: ['storyboard', 'shot_prompt', 'shot_expression']
  }
];

function renderStaticGuideManual(spec) {
  const sections = [
    `# ${spec.title}`,
    '',
    '> 由 `packages/production/guides.js` + `schemas.js` 单一数据源构建生成。写稿时结合 `get_writing_guide(kind, projectId, episode)` 返回的动态增量（创作简报、导演总纲、项目策略、偏好与情境规则）使用；已读过相同 `staticGuideHash` 无需重复读取。',
    ''
  ];
  for (const kind of spec.kinds) {
    const g = writingGuide(kind, {});
    const cleanInstructions = (g.instructions || '')
      .replace(/\n?交稿后系统自动检查，以下是必须修正或写明依据的阻断项：[^\n]*/g, '')
      .replace(/\n?先读服务层给的创作简报（片长、对白、结尾）；作者指定的要求优先。/g, '')
      .trim();
    const compactSchema = stripSchemaDescriptions(g.outputSchema, true);
    const compactExample = kind === 'director' ? slimDirectorExample(g.example) : g.example;
    sections.push(`## ${g.title}（\`${kind}\`）`, '');
    sections.push(`- \`staticGuideHash\`: \`${g.staticGuideHash}\``, '');
    if (cleanInstructions) sections.push(cleanInstructions, '');
    if (compactSchema) sections.push('### 输出结构（精简 Schema）', '```json', JSON.stringify(compactSchema), '```', '');
    if (compactExample) sections.push('### 最小范例', '```json', JSON.stringify(compactExample), '```', '');
  }
  return sections.join('\n').trimEnd() + '\n';
}

function renderReviewRubricManual() {
  const blockRules = MACHINE_RULES.filter(r => r.level === 'block')
    .map(r => `- **${r.id}**（${r.item} / ${r.applies.join(',')}）：${r.title}`)
    .join('\n');
  return [
    '# OpenBacklot 审片标准与阻断规范',
    '',
    `> 由 \`packages/production/review-kit.js\`（\`REVIEW_KIT_VERSION=${REVIEW_KIT_VERSION}\`）单一数据源构建生成。`,
    '',
    '## 一、镜头视频审片标准（shot）',
    '',
    rubricText('shot'),
    '',
    '## 二、设定图审片标准（asset）',
    '',
    rubricText('asset'),
    '',
    '## 三、机器阻断项（需在 machineOverrides 中按编号写明 >=10 字依据）',
    '',
    blockRules,
    ''
  ].join('\n');
}

for (const spec of STATIC_GUIDE_MANUALS) {
  const dir = path.join(plugin, 'manual', spec.name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'MANUAL.md'), renderStaticGuideManual(spec), 'utf8');
}
{
  const dir = path.join(plugin, 'manual', 'craft-knowledge');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'MANUAL.md'), craftKnowledgeManual(), 'utf8');
}
{
  const dir = path.join(plugin, 'manual', 'model-knowledge');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'MANUAL.md'), modelKnowledgeManual(), 'utf8');
}
{
  const dir = path.join(plugin, 'manual', 'review-rubric');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'MANUAL.md'), renderReviewRubricManual(), 'utf8');
  const references = path.join(dir, 'references');
  fs.mkdirSync(references, { recursive: true });
  const sound = JUDGED_RULES.sound;
  const sections = { video: rubricText('shot'), asset: rubricText('asset'),
    sound: [...sound.look, ...sound.failWhen.map(r => '判退：' + r), sound.evidence].join('\n') };
  for (const [kind, rules] of Object.entries(sections)) {
    fs.writeFileSync(path.join(references, kind + '.md'), `# ${kind} · ${REVIEW_KIT_VERSION}\n\n${rules}\n\n机器阻断项按编号提供至少十字依据；证据不足记 unverified。\n`);
  }
}

// 2. Tools. report_host is called by the plugin itself, not by the Agent.
// Cindy allows at most 48 tools per plugin. Every tool stays on the MCP endpoint for other hosts; in Cindy we leave out
// the legacy Markdown-board tools and those whose work another tool already does:
// get_shot_media returns notes and registers 外部编辑 files; prepare_generation resolves the route; inspect_stage covers the rules.
// Phase 3 adds review, voice and compose tools; whole-library and whole-storyboard saves cover the per-item editors,
// compose_episode reports renders (cancel from the workbench) and service_status covers the tool check.
const CINDY_OMIT = new Set(['report_host']);
const exposed = tools.filter(t => !CINDY_OMIT.has(t.name));
if (exposed.length + 1 > 48) throw Error(`Cindy 插件最多 48 个工具，现在 ${exposed.length + 1} 个`);
const startup = new Set(['manage_tasks', 'complete_task']);

const en = {
  approve_version: 'Apply user-confirmed approve, reject (+note), or clear (media only); pass expectedCurrent (null if none) and verbatim userConfirmation. Never self-approve.',
  list_projects: 'List OpenBacklot works sorted by recent activity.',
  open_project: 'Register an existing work folder and return projectId + episode overview.',
  create_project: 'Create a new work, then call complete_task(confirm_plan) when setup or authorization needs user confirmation.',
  manage_project: 'Project config, kickoff, repair_tools, checkpoint, preferences, grants, snapshots, inherit_assets, move/delete.',
  get_plan: 'Brief progress. includeSteps=true expands. resume=true adds permissions, orders and shot context.',
  originals: 'Manage locked author originals: list (mode=list|episode|full) or import (idempotent).',
  get_writing_guide: 'Read writing rules, schema, example, and project policies; pass knownGuideDigest to skip unchanged static rules.',
  get_content: 'Read content or revision; supports knownRevisionId skip and mode=slice|digest.',
  save_content: 'Save drafts or patches. kind=trial saves four drafts for a new single-shot work. See workflow/references/trial.md.',
  edit_storyboard: 'Targeted storyboard edits (patch|prompt|expression|create|delete|reorder) saving a candidate.',
  inspect_stage: 'Check stages, submit text gates or justify individual storyboard warnings with revisionId + warningResolutions.',
  manage_tasks: 'Workbench tasks: list (status=open), claim (takeover=true, knownRevisions), renew, or release.',
  complete_task: 'Submit for review, fetch user decision options (confirm_plan, ask_own_assets, confirm_image, show_choices, submit_for_review), or deliver a claimed task. Summarize concisely in chat and share the workbench link.',
  get_routing: 'Read effective agent/image/video/voice/review routes and readiness.',
  get_media: 'Read media state: scope=shot (auto-scans 外部编辑/), episode, or asset. scope=library lists the shared library (ids for bgm/sfx).',
  prepare_generation: 'Use next for one shot with episode and shot. autoReserve only when authorized. director.prompt sets exact video text.',
  record_generation: 'Reserve and report jobs. submitted accepts submission={asPrepared:true or prompt,params?}. receipt adds a late report.',
  attach_media: 'Attach file, webMotion, localRepair or previz. inspect=true includes a blind reviewTemplate. With generationId omit operationId. Synchronous file and jobId may include submission.',
  add_shot_note: 'Add a time-anchored note to a media version.',
  workbench_ui: 'Drive open workbench: review, compare(a,b), or focus.',
  inspect_review_media: 'evidence=blind returns checklist and reviewTemplate. followup returns missing items. evidence=qc (mediaIds), pair (sync=true aligns shared audio), seam (window), audience (blind A/B).',
  record_review: 'Record timed checks, optional usable highlights and tokenReceipt. Pending reviews return a reviewTemplate for missing evidence. Use reviewId with tokenReceipt for late usage.',
  synthesize_voice: 'Synthesize offline macOS TTS candidate for a shot.',
  compose_episode: 'Local FFmpeg compose (preview/trial/final), editing, local score, oral cut, avatar, and multi-platform publishing packs/ledger (action=publish).',
  get_delivery: 'Read episode delivery versions/renders and optionally export fcpxml/otio/jianying.',
  production_plan: 'Propose, inspect status, bind_board, pause, reopen, or confirm production plans. For delivery, motionComic previews artwork and speech before shooting.',
  open_workbench: 'Generate a one-time local workbench URL (supports tab=kickoff|import).'
};
const enParams = {
  usePrevizVideo: 'Video only. Omit to use an attached blockout, false to skip this time, true to require it.',
  preferenceKey: 'Key from prepare_generation to reserve with the same creative preferences.',
  type: 'media for a media version, content for a text revision',
  versionId: 'The exact version ID confirmed by the user: media.id or revision.id',
  expectedCurrent: 'Current accepted ID at this same slot or text target; null if none',
  userConfirmation: 'The user wording explicitly confirming this action; audit note only',
  assetsRevisionId: 'Optional asset-library candidate or accepted revision ID',
  projectId: 'Work ID (projectId from list_projects / open_project)',
  episode: 'Episode number, starting at 1',
  path: 'Absolute path of the work folder',
  title: 'Work title; required when path is omitted',
  action: 'Operation action',
  mode: 'Mode parameter (full/slice/digest, preview/trial/final, or trash/forget)',
  specialty: 'Optional project specialty category: comic (Motion Comic), mv (Music MV), ad (UA Ad), or oral (Talking Head)',
  voiceMix: 'Voice mixing mode: replace, duck, or keep_ambient',
  confirmTitle: 'For delete with mode=trash: must equal the work title',
  content: 'Submitted content text',
  operationId: 'Idempotency key chosen by the caller (reuse on retry)',
  status: 'all or open',
  capability: 'Step: image, video, voice, review or agent',
  expectedBase: 'Base version ID (accepted or pending candidate; null if none)',
  name: 'File name or option name',
  text: 'Full text',
  kind: 'Content kind',
  planId: 'Production plan ID',
  template: 'prepare / episode / shots / delivery',
  checks: 'Five items (visual, action, continuity, pacing, sound), each {conclusion, evidence}',
  machineOverrides: 'Reason per blocking machine finding ID (at least 10 characters)',
  shot: 'Shot ID or shot number',
  use: 'Shot: first_frame / last_frame / video / voice; asset: portrait / sheet / voice_sample',
  asset: 'Asset name in the library',
  override: 'One-time tool override: {method:"host-model", ...} or {method:"agent-mcp", server}',
  verdict: 'approve (default), reject, or clear',
  note: 'Note or revision feedback',
  controlAction: 'Control action: start / resume / limits / cancel / confirm_sample / reject_sample / grant_shot / retry_runner',
  runner: 'chat (default: keep working in the current conversation), cindy (background task, only when the user chose it) or manual (stop after each shot)',
  autoAdvance: 'Auto-advance rules-clean intermediate steps',
  grants: 'Array of {capability, provider, allowed?}',
  grantEffectiveDefaults: 'Automatically grant external transfer for effective cloud routes or fallback MCP',
  clearManualReview: 'Switch manual footage review to local host-evidence review',
  options: 'Autonomy options object',
  preset: 'Legacy kickoff preset (prefer tier)',
  tier: 'Production tier: beginner (one stop before shooting, otherwise autonomous) / advanced (stops at cast, storyboard, first shot and final cut) / pro (the user accepts every step and shot)',
  localOnly: 'Independent switch: local material only, nothing is sent to outside services',
  policies: 'Kickoff policies object',
  intake: 'Kickoff intake object',
  initialPlan: 'Kickoff initial plan object',
  prompt: 'Optional one-line creative pitch for quick project creation',
  snapshotId: 'Project snapshot ID',
  webMotion: 'Deterministic local Web/Code Motion shot or transparent overlay specification',
  includeMotionSource: 'Include persisted web-motion source HTML and spec for this shot',
  motionMediaId: 'Optional specific web-motion mediaId whose persisted source to return',
  localRepair: 'Zero-cost local FFmpeg micro-repair options: {headCut?, tailCut?, zoomStart?, zoomEnd?, focusX?, focusY?, colorAnchor?, sharpen?}',
  seq: 'Optional shot sequence number (for prompt or gate inspection)',
  fingerprint: 'Revision or gate checklist fingerprint returned by preview',
  warningResolutions: 'Storyboard evidence per warning: [{warningId,evidence}]. Fix real issues first.',
  gateChecks: 'Per-item shot text gate answers: {T1:{result,seen}, ...}',
  transcribe: 'Verify dialogue agreement via transcription when audio playback is unavailable',
  transcriptText: 'Optional transcript text to score against the expected dialogue line',
  denseFrames: 'Extract high-density continuous frames (>= 8) required by method=dense_frames',
  observedAction: 'Blind observation of actual visible action in the media',
  heardLine: 'Blind observation of actual spoken line heard in the media',
  tailState: 'Actual end-frame posture, position and held props of the shot',
  exportNle: 'Optional NLE export format: fcpxml, otio, or jianying',
  resume: 'Enable breakpoint resume mode returning checkpoint, acceptedRefs, reconcileQueue and shotContext',
  includeOverview: 'Include project title, path and episode overview',
  repairFocus: 'Optional change request for a video repair (up to 260 characters).',
  knownShotContext: 'Reuse the unchanged shot slice in a brief resume. Orders and permissions stay live.',
  knownRevisions: 'List of already-read finalized revisionIds in this session to skip resending full content',
  knownRevisionId: 'Already-read revisionId to skip resending unchanged finalized content',
  takeover: 'Allow claiming a task lease from an interrupted session',
  scope: 'Scope: shot/episode/asset/library (for get_media) or full/review_only (for open_workbench)',
  summary: 'One-line checkpoint summary for set_checkpoint',
  assetNames: 'Filter asset names when mode=slice and kind=assets, or when action=inherit_assets',
  sourceProjectId: 'Source project ID to inherit accepted assets and portrait/voice samples from',
  includeMedia: 'Whether inherit_assets should also copy accepted portrait, sheet and voice_sample files (default true)',
  bgm: 'Optional background music track: library item ID (lib-*) or allowed audio file path',
  bgmVolume: 'Background music mix level (0.02-1.0, default 0.16; auto-ducks under dialogue)',
  subtitleMode: 'Subtitle mode: soft (default), burn_in (hard subtitles), or off',
  burnSubtitles: 'Burn hard subtitles into composed video (equivalent to subtitleMode=burn_in)',
  aspectFit: 'Frame aspect fitting: pad (letterbox/pillarbox, default) or crop (fill without black bars)',
  loudnorm: 'Normalize final episode loudness to EBU R128 broadcast standard',
  publish: 'Multi-platform release packs, browser draft handoff, and external MCP relay ledger (mode=platforms|status|prepare|reserve|record)'
};

// manage_project already describes set_path consent. Keep the full path guidance in the locales.
const KEEP_PARAM_DESC = new Set(['localRepair', 'webMotion', 'audience']);
const OMIT_CINDY_PROPS = {
  attach_media: new Set(['frames', 'frameCount', 'denseFrames', 'transcribe', 'transcriptText', 'includeRubric', 'knownChecklistDigest']),
  inspect_review_media: new Set(['knownChecklistDigest'])
};
function slimSchemaForCindy(toolName, schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const props = schema.properties;
  if (!props || typeof props !== 'object') return schema;
  const omit = OMIT_CINDY_PROPS[toolName];
  const slimProps = {};
  for (const [name, def] of Object.entries(props)) {
    if (omit?.has(name)) continue;
    if (name === 'score') {
      // Keep typed fields and enums for Cindy. The service validates numeric bounds.
      slimProps[name] = slimSchemaForCindy('score', def);
      delete slimProps[name].description;
      delete slimProps[name].additionalProperties;
      continue;
    }
    if (name === 'audience') {
      slimProps[name] = { type: 'object', description: 'mode=plan|read|preview|compare.' };
      continue;
    }
    if (name === 'tokenReceipt') {
      // The workflow manual specifies the same receipt fields for all three tools.
      slimProps[name] = { type: 'object' };
      continue;
    }
    if (name === 'replacements' || name === 'items') {
      slimProps[name] = { type: 'array', items: { type: 'object' } };
      continue;
    }
    if (!def || typeof def !== 'object') { slimProps[name] = def; continue; }
    const { minimum: _min, maximum: _max, minLength: _ml, maxLength: _xl, minItems: _mi, maxItems: _xi, description, ...rest } = def;
    // Strip verbose nested item descriptions from Cindy's compact manifest; full docs stay in MCP tools/list & locales.
    if (rest.items && typeof rest.items === 'object') {
      const { description: _id, ...itemRest } = rest.items;
      rest.items = itemRest.properties ? slimSchemaForCindy(name, itemRest) : itemRest;
    }
    // A nonempty list of string literals already excludes all other JSON types.
    if (rest.type === 'string' && Array.isArray(rest.enum) && rest.enum.length && rest.enum.every(v => typeof v === 'string')) {
      delete rest.type;
    }
    slimProps[name] = (KEEP_PARAM_DESC.has(name) && description) ? { ...rest, description } : rest;
  }
  return { ...schema, properties: slimProps };
}

// Keep the base tool list compact. Locales and manuals retain the detailed
// instructions and the parameter schemas remain identical across languages.
const shortDescriptions = {
  approve_version: 'Explicit user consent + expectedCurrent.',
  manage_project: 'audio_edit: path + options(src/trim/cuts/speed or splice/clips, audio, sfx). mode=edit: pass edit request in prompt for local learning. repair_tools set_path/install need userConfirmation + operationId.',
  get_plan: 'Progress/resume.',
  get_writing_guide: 'Reuse knownGuideDigest.',
  get_content: 'Drafts or slices.',
  save_content: 'Drafts, patches, shot trial.',
  edit_storyboard: 'Submit via complete_task.',
  inspect_stage: 'Check or resolve warnings.',
  manage_tasks: 'Task leases.',
  complete_task: 'Submit review, request user decision, or deliver task.',
  get_media: 'Media, audit, trace.',
  prepare_generation: 'use=next. Authorized autoReserve.',
  record_generation: 'generationId + jobId.',
  attach_media: 'inspect=true. Authorized dispatchPerception.',
  inspect_review_media: 'blind/followup: reviewTemplate. qc/pair/seam.',
  record_review: 'Checks or usage receipt.',
  compose_episode: 'Compose/export; edit instruction=user feedback, cutPlan(learning,promo,narration,score,motion,relink,patch,listen,speech_edit,beat_sync,direct); viewer_cut/oral_cut/avatar/publish.',
  production_plan: 'Manage plans. delivery: motionComic previews art and speech before shooting. waiveChecks needs explicit consent for that revisionId.',
  open_workbench: 'Workbench for review, timeline & annotations.'
};
const manifestTools = exposed.map(t => {
  const tool = { name: t.name, description: shortDescriptions[t.name] ?? t.description, parameters: slimSchemaForCindy(t.name, t.inputSchema) };
  if (startup.has(t.name)) tool.exposure = 'startup';
  return tool;
});

// Answered by the plugin worker itself: where the service runs and whether the credential works.
manifestTools.push({
  name: 'service_status',
  description: 'Local status.',
  parameters: { type: 'object', properties: {} }
});
en.service_status = 'Show local OpenBacklot service status, workspace dir, host credential file, and Node version (starts service if stopped).';
en.manage_project = 'audio_edit: absolute path + options (src, trim, cuts, speed or splice/clips, audio, sfx, dryRun). Projects & config: list, open, create(title,mode=edit,prompt=user editing request for local preference suggestions), create(prompt,mode=trial for one shot), routing, set_routing (userConfirmation + operationId), originals(list|import), kickoff_inspect/apply, repair_tools (set_path: exe or bin dir, install: auto, both need userConfirmation + operationId), grants, set_own_assets, set_autonomy, remember_preference, snapshot/diff/restore, inherit_assets, set_checkpoint, move/delete.';
en.compose_episode = 'edit: pass user feedback via instruction. cutPlan.op=learning (read/feedback/collect/apply_style), promo (brand + text, plan/generate, transitions), narration (local voice from text, timed cues or SRT), score, motion (1080p, still frames, sequence), import (libraryOnly), relink (swap in the original file, cuts kept), auto + brief, read(jobId,waitMs), effects_catalog, patch (set transitionIn/cameraMotion/keyframes/speedCurve/vfx/fit/fadeIn/fadeOut/picture, settings grade/lut/layers), beats/beat_sync, direct, mv/ad, find(scope=similar), pair(sync), pauses, recut, lyrics, qc, trace, music (fit to length), key (green screen) and bundle. viewer_cut for blind reviews, avatar for presenters, oral_cut with oral.mode=analyze for local talking heads. Interactive edits use open_workbench. Delivery & audio: action=compose(default, FFmpeg preview/trial/final), status(renders & NLE export fcpxml/otio/jianying), voice(offline TTS), or score(local instrumental, score.mode=get/generate/select).';
en.open_workbench = 'Workbench link & UI: action=open(default, tab=settings|import|kickoff, scope=full|review_only), review|compare(a,b)|focus, or add_note(mediaId+text).';
en.get_media = 'Use scope=shot + generationId for the video trace. Read media state: scope=shot (packet=true returns shot context; scans 外部编辑/), episode (format=toon|json), or asset. scope=library (query?: a category id such as bgm/sfx/voice, or a keyword) lists the shared cross-project library read-only: item ids for compose bgm and cutPlan sfx, plus built-in presets.';

const allTools = manifestTools.map(t => ({ name: t.name, inputSchema: t.parameters }));
function buildLocaleTools(descMap, paramMap, lang) {
  const out = {};
  for (const t of allTools) {
    const parameters = {};
    for (const [name, schema] of Object.entries(t.inputSchema.properties ?? {})) {
      if (schema.description && paramMap[name]) parameters['/properties/' + name] = { description: paramMap[name] };
    }
    if (!descMap[t.name]) throw Error(`缺少 ${lang} 说明：${t.name}`);
    out[t.name] = Object.keys(parameters).length ? { description: descMap[t.name], parameters } : { description: descMap[t.name] };
  }
  return out;
}

const ghostFile = path.join(plugin, 'ghost.json');
const ghost = JSON.parse(fs.readFileSync(ghostFile, 'utf8'));
ghost.version = pkg.version;
ghost.githubRelease = process.env.OPENBACKLOT_GITHUB_RELEASE || 'dboy1981/OpenBacklot';
if (explicitNotes) ghost.releaseNotes = explicitNotes;
else if (pkg.version === '0.30.0') {
  ghost.releaseNotes = '新增 P0–P2 创作效率与工程生态升级：支持导出 FCPXML/OTIO/剪映草稿工程、一句话极速起盘、本地网页代码渲染镜头、工作台交付字幕无损直改与 @ 上下文引用、跨项目全局资源库（含本地/NAS 挂载），以及作品级轻量快照对比与恢复；并统一服务/插件/MCP 版本校验机制。';
}
ghost.locales = {
  en: 'locales/en.json',
  'zh-CN': 'locales/zh-CN.json',
  ja: 'locales/ja.json',
  ko: 'locales/ko.json'
};
const toolsBytes = Buffer.byteLength(JSON.stringify(manifestTools));
if (toolsBytes >= MAX_TOOLS_BYTES) {
  const largest = manifestTools.map(t => [t.name, Buffer.byteLength(JSON.stringify(t))]).sort((a, b) => b[1] - a[1]).slice(0, 5);
  throw Error(`Cindy 工具清单 ${toolsBytes} B，须小于 ${MAX_TOOLS_BYTES} B。最大的几个工具：${largest.map(([n, b]) => `${n} ${b} B`).join('、')}。` +
    '先精简参数或说明（见 slimSchemaForCindy 与 shortDescriptions），再重新构建。');
}
ghost.tools = manifestTools;
ghost.manual = {
  items: [
    {
      dir: 'manual/workflow',
      name: 'workflow',
      description: '作品、任务、订单与审核的操作索引，含试拍、导演稿、纯剪辑、匿名看片、拼镜、主播、口播和配乐专题'
    },
    ...STATIC_GUIDE_MANUALS.map(s => ({ dir: `manual/${s.name}`, name: s.name, description: s.description })),
    {
      dir: 'manual/model-knowledge',
      name: 'model-knowledge',
      description: '各视频模型家族的提示词写法依据、适用版本、最近核对日期，以及哪些家族不带站位图和道具图；出片时自动适配，模型升级或排查写法是否过期时再读'
    },
    {
      dir: 'manual/craft-knowledge',
      name: 'craft-knowledge',
      description: '剧本、分镜、剪辑、字幕与审片建议的适用条件、两种做法、出处和试片状态。按返回的 K 编号查阅'
    },
    {
      dir: 'manual/review-rubric',
      name: 'review-rubric',
      description: '审片五项检查标准、秒数证据规范与机器阻断项（machineOverrides）手册'
    }
  ]
};
delete ghost.skill;
// Continue a plan in the conversation that started it: the host tells which conversation is calling
// (sessionContext) and lets the plugin queue a message into it (agent.targets).
ghost.sessionContext = true;
ghost.launch = 'resident';
ghost.subscribe = { topics: ['turn'] };
ghost.agent = { ...(ghost.agent ?? {}), tasks: true, targets: true };
delete ghost.library;
delete ghost.mcpApps;
fs.writeFileSync(ghostFile, JSON.stringify(ghost, null, 2) + '\n');

const enLocale = JSON.parse(fs.readFileSync(path.join(plugin, 'locales/en.json'), 'utf8'));
enLocale.tools = buildLocaleTools(en, enParams, 'en');
fs.writeFileSync(path.join(plugin, 'locales/en.json'), JSON.stringify(enLocale, null, 2) + '\n');

for (const [lang, pack] of [['ja', jaLocale], ['ko', koLocale]]) {
  const file = path.join(plugin, `locales/${lang}.json`);
  const existing = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const next = { ...existing, ...pack.meta, tools: buildLocaleTools(pack.tools, pack.params, lang) };
  fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
}

// Archive any historical .cindy packages older than current version to dist/releases/.
const currentArchive = `openbacklot-${pkg.version}.cindy`;
for (const entry of fs.readdirSync(plugin)) {
  if (/^openbacklot-.*\.cindy$/.test(entry) && entry !== currentArchive) {
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.renameSync(path.join(plugin, entry), path.join(archiveDir, entry));
  }
}

const check = validateCindyPlugin(plugin);
for (const warning of check.warnings) console.warn('提示：' + warning);
if (!check.ok) throw Error('Cindy 插件静态校验未通过：\n- ' + check.errors.join('\n- '));

const archivePath = path.join(plugin, currentArchive);
fs.rmSync(archivePath, { force: true });
const archiveFiles = listFiles(plugin).filter(file =>
  /^(?:assets|locales|manual|node|ui)[\\/]/.test(file) ||
  /^(?:ghost\.json|main\.js|settings\.(?:html|css|js)|(?:README|GUIDE)(?:\.zh-CN)?\.md)$/.test(file)
);
execFileSync('zip', ['-q', currentArchive, ...archiveFiles], { cwd: plugin });
fs.mkdirSync(path.dirname(historyFile), { recursive: true });
fs.writeFileSync(historyFile, JSON.stringify({ lastVersion: pkg.version, lastContentHash: contentHash, builtAt: new Date().toISOString() }, null, 2) + '\n');
console.log(`已生成：${runtimeFiles.length} 个运行文件，${manifestTools.length} 个工具（清单 ${toolsBytes} / ${MAX_TOOLS_BYTES} B），版本 ${pkg.version}，打包 ${currentArchive}，任务启动即可用：${[...startup].join('、')}`);
