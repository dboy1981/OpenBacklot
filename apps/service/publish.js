// Multi-platform publishing service (CN + GLOBAL).
// Layer 1: Local release packs (video + cover + subtitles + publish.json + COPY.txt) & SQLite publish ledger.
// Layer 2: Pluggable channels — local_pack, browser_draft (stop-before-publish), and mcp_relay (AiToEarn & generic MCP)
// with strict outbound grant enforcement, idempotent reservation, and crash/timeout reconciliation.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProjectError } from '../../packages/project/index.js';
import { locate, probe, run } from '../../packages/media/tools.js';
import { COVER_STYLES, COVER_PLACEMENTS, normalizeCoverStyle, normalizeCoverPlacement, renderPublishCover } from '../../packages/media/publish-cover.js';
import {
  PUBLISH_CHANNELS,
  PUBLISH_PLATFORM_CATALOG_VERSION,
  PUBLISH_STATES,
  IN_FLIGHT_PUBLISH_STATES,
  buildBrowserHandoff,
  buildMcpAdapterPayload,
  evaluatePlatformPreflight,
  getPublishPlatform,
  listPublishPlatforms,
  normalizeTags,
  packBodyWithHashtags
} from '../../packages/production/publish-platforms.js';

const OP_ID_RE = /^[\w.:-]{1,200}$/;
const PROVIDER_RE = /^[\w.-]{1,64}:[^\s]{1,128}$/;
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const SAFE_HTTP_URL = /^https?:\/\/[^\s"'<>]+$/i;
const STAGE_ROOT_DIRNAME = '.ob-publish-stage';
const STAGE_MARKER_FILE = '.ob-stage.json';
const STAGE_MARKER_VALUE = 'openbacklot-publish-stage';
const BLOCKED_SANDBOX_SEGMENTS = new Set(['browser-runtime', '.cindy', '.openclaw']);
const BLOCKED_SENSITIVE_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.git']);

function normSlashesLower(p) {
  return path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() || '/';
}

function resolveStageBaseDir(rawTargetDir) {
  need(typeof rawTargetDir === 'string' && rawTargetDir.trim().length > 0, 'stage_upload 须提供当前已授权工作区的绝对目录路径（targetDir）');
  const trimmed = rawTargetDir.trim();
  need(path.isAbsolute(trimmed), 'targetDir 须为绝对路径');
  const resolved = path.resolve(trimmed);

  // Resolve realpath on targetDir (or its existing parent if targetDir is the leaf .ob-publish-stage folder).
  let canonical;
  if (fs.existsSync(resolved)) {
    need(fs.statSync(resolved).isDirectory(), 'targetDir 须为已存在的目录');
    canonical = fs.realpathSync(resolved);
  } else if (path.basename(resolved) === STAGE_ROOT_DIRNAME && fs.existsSync(path.dirname(resolved)) && fs.statSync(path.dirname(resolved)).isDirectory()) {
    canonical = path.join(fs.realpathSync(path.dirname(resolved)), STAGE_ROOT_DIRNAME);
  } else {
    throw new ProjectError('NOT_FOUND', '找不到指定的工作区目录 targetDir（请传入已存在的用户授权工作区目录）');
  }

  const lower = normSlashesLower(canonical);
  const rootLower = normSlashesLower(path.parse(canonical).root);
  const homeDir = os.homedir();
  const homeLower = homeDir ? normSlashesLower(fs.existsSync(homeDir) ? fs.realpathSync(homeDir) : homeDir) : '';
  const homeParentLower = homeDir ? normSlashesLower(path.dirname(homeDir)) : '';

  if (lower === rootLower || (homeLower && (lower === homeLower || lower === homeParentLower))) {
    throw new ProjectError('FORBIDDEN', 'targetDir 不能是系统根目录或用户主目录本身，请指定具体的已授权工作区子目录');
  }

  const segments = lower.split('/').filter(Boolean);
  const isHostSandbox =
    segments.some(s => BLOCKED_SANDBOX_SEGMENTS.has(s)) ||
    lower.includes('/library/application support') ||
    lower.includes('/library/containers') ||
    lower.includes('/library/group containers') ||
    lower.includes('/library/caches') ||
    lower.includes('/library/preferences') ||
    lower.includes('/appdata/roaming') ||
    lower.includes('/appdata/local') ||
    lower.includes('/programdata') ||
    lower.includes('/.config/cindy') ||
    lower.includes('/.config/openclaw') ||
    lower.includes('/.local/share/cindy') ||
    lower.includes('/.local/share/openclaw') ||
    lower.includes('/media/inbound');

  if (isHostSandbox) {
    throw new ProjectError(
      'FORBIDDEN',
      '禁止将发行包暂存到宿主或浏览器内部沙箱目录以绕过上传路径限制；stage_upload 仅允许暂存到用户已授权的普通工作区目录（如 Playwright MCP 所在工程目录）。若当前浏览器限制在宿主私有目录，请按 browserHandoff.uploadStrategy 的两阶段流程请用户拖入视频后继续自动填写表单。',
      { reason: 'HOST_SANDBOX_DIRECTORY_FORBIDDEN' }
    );
  }

  const isSystemOrSensitive =
    segments.some(s => BLOCKED_SENSITIVE_SEGMENTS.has(s)) ||
    /^\/(etc|private\/etc|system|library|usr|bin|sbin|var\/root|private\/var\/root)(\/|$)/.test(lower) ||
    /^[a-z]:\/windows(\/|$)/.test(lower);

  if (isSystemOrSensitive) {
    throw new ProjectError('FORBIDDEN', '禁止将发行包暂存到系统目录或敏感凭据目录，请指定普通工作区子目录', {
      reason: 'SYSTEM_DIRECTORY_FORBIDDEN'
    });
  }

  return canonical;
}

function cloneOrCopyFile(src, dst) {
  if (fs.existsSync(dst)) fs.rmSync(dst, { force: true });
  try {
    fs.copyFileSync(src, dst, fs.constants.COPYFILE_FICLONE);
  } catch {
    fs.copyFileSync(src, dst);
  }
}

function need(ok, message, code = 'INVALID', details) {
  if (!ok) throw new ProjectError(code, message, details);
}

function within(root, target) {
  const realRoot = path.resolve(root);
  const full = path.resolve(realRoot, target);
  const rel = path.relative(realRoot, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new ProjectError('INVALID', '路径超出作品目录边界');
  }
  return full;
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID().slice(0, 8) + '.tmp';
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function sha256File(file) {
  const h = createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex');
}

function normalizeProvider(raw) {
  const clean = String(raw ?? 'mcp:aitoearn').trim();
  if (!clean) return 'mcp:aitoearn';
  const normalized = clean.includes(':') ? clean : `mcp:${clean}`;
  need(PROVIDER_RE.test(normalized), 'provider 格式须为 mcp:服务名 或 宿主:providerId');
  return normalized;
}

function validateSafeUrl(value, label) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  need(text.length <= 2048 && SAFE_HTTP_URL.test(text), `${label} 须为有效的 http(s) 链接`);
  return text;
}

function truncateText(text, maxLen) {
  const s = String(text ?? '').trim();
  if (!maxLen || maxLen <= 0 || s.length <= maxLen) return s;
  return s.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
}

function extractEpisodeMeta(content, project, episode) {
  const meta = { episodeTitle: '', summary: '', tags: [] };
  if (!content || !episode) return meta;
  const pid = project.manifest.projectId;
  try {
    const out = content.getContent({ projectId: pid, kind: 'outline' });
    const val = out?.accepted?.value ?? out?.candidates?.[0]?.value ?? null;
    const eps = Array.isArray(val?.episodes) ? val.episodes : [];
    const hit = eps.find(e => Number(e?.episode ?? e?.number) === Number(episode));
    if (hit) {
      if (hit.title) meta.episodeTitle = String(hit.title).trim();
      if (hit.logline || hit.summary || hit.synopsis) {
        meta.summary = String(hit.logline || hit.summary || hit.synopsis).trim();
      }
    }
    if (val?.genre) meta.tags.push(String(val.genre).trim());
  } catch {}
  if (!meta.summary) {
    try {
      const ep = content.getContent({ projectId: pid, kind: 'episode', episode });
      const raw = ep?.accepted?.text ?? ep?.candidates?.[0]?.text ?? '';
      const lines = String(raw).split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
      if (lines.length) meta.summary = lines.slice(0, 2).join(' ').slice(0, 180);
    } catch {}
  }
  return meta;
}

function defaultCopy({ project, episode, platformSpec, content }) {
  const workTitle = String(project.manifest.title || '未命名作品').trim();
  const isDrama = project.manifest.mode !== 'edit';
  const epMeta = isDrama ? extractEpisodeMeta(content, project, episode) : { episodeTitle: '', summary: '', tags: [] };
  const rawTitle = isDrama
    ? (epMeta.episodeTitle ? `${workTitle} 第${episode}集：${epMeta.episodeTitle}` : `${workTitle} 第${episode}集`)
    : workTitle;
  const title = platformSpec.metadata.titleMaxLen > 0
    ? truncateText(rawTitle, platformSpec.metadata.titleMaxLen)
    : '';
  const baseBody = epMeta.summary || (isDrama ? `《${workTitle}》第 ${episode} 集完整成片。` : `《${workTitle}》成片发布。`);
  const defaultTags = platformSpec.region === 'CN'
    ? [isDrama ? 'AI短剧' : 'AI视频', ...epMeta.tags, workTitle.replace(/\s+/g, '')]
    : [
        ...(platformSpec.id === 'youtube_shorts' ? ['Shorts'] : []),
        isDrama ? 'ShortDrama' : 'AIVideo',
        'OpenBacklot',
        ...epMeta.tags
      ];
  const tags = normalizeTags(defaultTags, Math.min(platformSpec.metadata.maxTags || 5, 5));
  const bodyBudget = Math.max(20, platformSpec.metadata.bodyMaxLen - tags.reduce((n, t) => n + t.length + 2, 2));
  const body = truncateText(baseBody, bodyBudget);
  return { title, body, tags };
}

function renderCopySheet({ platformSpec, title, body, tags, aiDisclosure, preflight, videoFile, coverFile }) {
  const packedBody = packBodyWithHashtags(body, tags, { supportsTags: platformSpec.metadata.supportsTags });
  const lines = [
    `平台：${platformSpec.name} (${platformSpec.id} / ${platformSpec.region})`,
    `创作者后台：${platformSpec.creatorUrl}`,
    `视频文件：${videoFile}`,
    ...(coverFile ? [`封面文件：${coverFile}`] : []),
    `AI 生成声明：${aiDisclosure ? '开启（推荐）' : '未开启'}`,
    '',
    ...(platformSpec.metadata.titleMaxLen > 0 ? ['=== 标题 ===', title, ''] : []),
    '=== 正文与话题（可直接复制） ===',
    packedBody,
    '',
    '=== 规格预检 ===',
    `结论：${preflight.verdict}（错误 ${preflight.errorCount}，提示 ${preflight.warningCount}）`,
    ...(preflight.checks ?? []).map(c => `- [${c.verdict}] ${c.id}: 要求 ${c.requirement} / 实测 ${c.observed}${c.hint ? ' -> ' + c.hint : ''}`)
  ];
  return lines.join('\n') + '\n';
}

async function extractCoverImage(videoPath, outPath, { width = 1080, height = 1920, atSec = 1.0 } = {}) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmp = outPath + '.' + randomUUID().slice(0, 8) + '.jpg';
  const vf = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1`;
  try {
    await run('ffmpeg', [
      '-hide_banner', '-v', 'error', '-y',
      '-ss', String(Math.max(0, Number(atSec) || 0)),
      '-i', videoPath,
      '-map', '0:v:0',
      '-frames:v', '1',
      '-vf', vf,
      '-q:v', '2',
      tmp
    ], { step: 'publish_cover', timeoutMs: 60_000 });
    if (!fs.existsSync(tmp) || fs.statSync(tmp).size === 0) {
      throw new ProjectError('TOOL_FAILED', '未能从视频中抽取封面帧');
    }
    fs.renameSync(tmp, outPath);
    return outPath;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

async function adaptVideoForPlatform(srcPath, outPath, platformSpec, { fit = 'pad', hasAudio = true } = {}) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmp = outPath + '.' + randomUUID().slice(0, 8) + '.mp4';
  const { width, height } = platformSpec.video.adaptSize;
  const vf = fit === 'crop'
    ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1,format=yuv420p`
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p`;
  const args = [
    '-hide_banner', '-v', 'error', '-y',
    '-i', srcPath,
    '-map', '0:v:0',
    ...(hasAudio ? ['-map', '0:a:0?'] : ['-an']),
    '-vf', vf,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    ...(hasAudio ? ['-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2'] : []),
    '-movflags', '+faststart',
    tmp
  ];
  try {
    await run('ffmpeg', args, { step: 'publish_adapt', timeoutMs: 10 * 60_000 });
    if (!fs.existsSync(tmp) || fs.statSync(tmp).size === 0) {
      throw new ProjectError('TOOL_FAILED', '平台适配转码未生成有效视频');
    }
    fs.renameSync(tmp, outPath);
    return outPath;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function sanitizeMetrics(raw, nowMs) {
  if (raw === null) return null;
  if (raw === undefined) return undefined;
  need(typeof raw === 'object' && !Array.isArray(raw), 'metrics 须为对象');
  const num = (v, min = 0, max = 1e12) => {
    if (v == null || v === '') return undefined;
    const n = Number(v);
    need(Number.isFinite(n) && n >= min && n <= max, '无效的数据指标数值');
    return Math.round(n * 1000) / 1000;
  };
  const str = (v, max = 500) => v == null ? undefined : String(v).trim().slice(0, max);
  const out = {};
  for (const k of ['views', 'likes', 'comments', 'shares']) {
    const val = num(raw[k], 0, 1e12);
    if (val !== undefined) out[k] = Math.round(val);
  }
  for (const k of ['completionRate', 'ctr']) {
    const val = num(raw[k], 0, 100);
    if (val !== undefined) out[k] = val;
  }
  for (const k of ['avgWatchSec', 'dropOffSec']) {
    const val = num(raw[k], 0, 86400);
    if (val !== undefined) out[k] = val;
  }
  const commentsSummary = str(raw.commentsSummary, 600);
  if (commentsSummary) out.commentsSummary = commentsSummary;
  const lesson = str(raw.lesson, 600);
  if (lesson) out.lesson = lesson;
  out.recordedAt = new Date(nowMs).toISOString();
  return out;
}

export function createPublishService({ handle, delivery, edits, media, content, savePreference = null, onMetrics = null, now = () => Date.now() }) {
  function resolveScope(project, episodeInput) {
    if (project.manifest.mode === 'edit') return { isEdit: true, episode: null, scopeFolder: 'studio' };
    const ep = Number(episodeInput ?? 1);
    need(Number.isInteger(ep) && ep >= 1, '集数须为正整数');
    return { isEdit: false, episode: ep, scopeFolder: 'E' + String(ep).padStart(3, '0') };
  }

  function listSourceCandidates(project, episode) {
    const pid = project.manifest.projectId;
    if (project.manifest.mode === 'edit') {
      const st = edits.read(pid);
      const outputs = Array.isArray(st?.outputs) ? [...st.outputs].reverse() : [];
      const outputItems = outputs.map(o => ({
        mediaId: o.id,
        mode: o.mode || 'preview',
        state: o.variant ? 'candidate' : 'accepted',
        isFinal: o.mode === 'final' && !o.variant,
        label: `${o.mode === 'final' ? '成片' : '试播'} V${o.revision ?? ''}${o.variant ? '（候选）' : ''}`.trim(),
        duration: o.duration ?? null,
        created: o.created ?? null
      }));
      const videoAssets = Array.isArray(st?.assets) ? st.assets.filter(a => a.kind === 'video') : [];
      const assetItems = videoAssets.map(a => ({
        mediaId: a.id,
        mode: 'source',
        state: 'source',
        isFinal: false,
        label: `原片素材 · ${a.name || a.id}`,
        duration: a.duration ?? null,
        created: a.created ?? null
      }));
      return [...outputItems, ...assetItems];
    }
    const deliv = delivery.getDelivery({ projectId: pid, episode });
    const out = [];
    for (const mode of ['final', 'preview', 'trial']) {
      const slot = deliv.slots?.[mode];
      for (const v of [...(slot?.versions ?? [])].reverse()) {
        out.push({
          mediaId: v.id,
          mode,
          state: v.state,
          number: v.number,
          isFinal: mode === 'final' && v.id === slot.accepted,
          label: `${{ final: '成片', preview: '预览', trial: '试剪' }[mode] || mode} 第 ${v.number} 版`,
          duration: v.inputs?.duration ?? null,
          created: v.created ?? null
        });
      }
    }
    return out;
  }

  function resolveSourceVideo(project, { episode, mediaId = null, allowNonFinal = false }) {
    const pid = project.manifest.projectId;
    if (project.manifest.mode === 'edit') {
      const st = edits.read(pid);
      const outputs = Array.isArray(st?.outputs) ? st.outputs : [];
      const videoAssets = Array.isArray(st?.assets) ? st.assets.filter(a => a.kind === 'video') : [];
      let picked = null;
      let fromSourceAsset = false;
      if (mediaId) {
        picked = outputs.find(o => o.id === mediaId);
        if (!picked) {
          picked = videoAssets.find(a => a.id === mediaId);
          fromSourceAsset = Boolean(picked);
        }
        need(picked, '找不到指定的 Studio 导出版本或视频素材：' + mediaId, 'NOT_FOUND');
      } else {
        picked = outputs.findLast(o => !o.variant && o.mode === 'final')
          ?? outputs.findLast(o => !o.variant)
          ?? outputs.at(-1);
        if (!picked && allowNonFinal && videoAssets.length) {
          picked = videoAssets.at(-1);
          fromSourceAsset = true;
        }
        need(
          picked,
          videoAssets.length
            ? '当前视频 Studio 尚未导出成片。请先点击右上角「导出」，或显式指定 mediaId / 传 allowNonFinal=true 直接打包已导入原片'
            : '当前视频 Studio 还没有可发布的视频，请先导入视频或导出成片',
          videoAssets.length ? 'CONFLICT' : 'NOT_FOUND'
        );
      }
      const file = edits.file({ projectId: pid, id: picked.id });
      const srtPath = file.path.replace(/\.mp4$/i, '.srt');
      return {
        mediaId: picked.id,
        mode: fromSourceAsset ? 'source' : (picked.mode || 'final'),
        isAcceptedFinal: !fromSourceAsset && picked.mode === 'final' && !picked.variant,
        videoPath: file.path,
        subtitlePath: fs.existsSync(srtPath) && fs.statSync(srtPath).isFile() ? srtPath : null,
        digest: sha256File(file.path)
      };
    }

    const deliv = delivery.getDelivery({ projectId: pid, episode });
    const findAll = () => [
      ...(deliv.slots?.final?.versions ?? []).map(v => ({ mode: 'final', slot: deliv.slots.final, v })),
      ...(deliv.slots?.preview?.versions ?? []).map(v => ({ mode: 'preview', slot: deliv.slots.preview, v })),
      ...(deliv.slots?.trial?.versions ?? []).map(v => ({ mode: 'trial', slot: deliv.slots.trial, v }))
    ];

    let hit = null;
    if (mediaId) {
      hit = findAll().find(x => x.v.id === mediaId);
      need(hit, '找不到指定的成片版本：' + mediaId, 'NOT_FOUND');
    } else {
      const acceptedFinal = (deliv.slots?.final?.versions ?? []).find(v => v.id === deliv.slots.final.accepted);
      if (acceptedFinal) hit = { mode: 'final', slot: deliv.slots.final, v: acceptedFinal };
      else if (allowNonFinal) {
        const fallback = (deliv.slots?.final?.versions ?? []).at(-1)
          ?? (deliv.slots?.preview?.versions ?? []).at(-1)
          ?? (deliv.slots?.trial?.versions ?? []).at(-1);
        if (fallback) hit = findAll().find(x => x.v.id === fallback.id);
      }
      if (!hit) {
        const hasAny = findAll().length > 0;
        throw new ProjectError(
          'CONFLICT',
          hasAny
            ? `第 ${episode} 集尚未采纳正式成片；如要打包预览/未采纳版本，请传 allowNonFinal=true 或显式指定 mediaId`
            : `第 ${episode} 集还没有可发布的视频版本，请先合成成片或预览`,
          { episode, hasUnacceptedVersions: hasAny }
        );
      }
    }

    const isAcceptedFinal = hit.mode === 'final' && hit.v.id === hit.slot.accepted;
    if (!isAcceptedFinal && !allowNonFinal && !mediaId) {
      throw new ProjectError('CONFLICT', `第 ${episode} 集选中的版本不是已采纳成片，请传 allowNonFinal=true 确认`);
    }
    const mf = media.mediaFile({ projectId: pid, mediaId: hit.v.id });
    const srtPath = mf.path.replace(/\.mp4$/i, '.srt');
    return {
      mediaId: hit.v.id,
      mode: hit.mode,
      isAcceptedFinal,
      videoPath: mf.path,
      subtitlePath: fs.existsSync(srtPath) && fs.statSync(srtPath).isFile() ? srtPath : null,
      digest: hit.v.digest || sha256File(mf.path)
    };
  }

  function readManifestJson(absManifest) {
    try {
      if (!absManifest || !fs.existsSync(absManifest)) return null;
      return JSON.parse(fs.readFileSync(absManifest, 'utf8'));
    } catch {
      return null;
    }
  }

  function removePackDirectorySafe(project, packRelDir) {
    const publishRoot = within(project.root, path.posix.join('04-交付', '发布包'));
    const absPackDir = within(project.root, packRelDir);
    const rel = path.relative(publishRoot, absPackDir);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      fs.rmSync(absPackDir, { recursive: true, force: true });
    }
  }

  function pickCoverTimestamp(durationSec, { coverAtSec = null, randomFrame = false, previousAtSec = null } = {}) {
    const dur = Number(durationSec) || 0;
    if (coverAtSec != null && coverAtSec !== '' && Number.isFinite(Number(coverAtSec))) {
      const clamped = dur > 0 ? Math.min(Math.max(0, Number(coverAtSec)), Math.max(0, dur - 0.1)) : Math.max(0, Number(coverAtSec));
      return Number(clamped.toFixed(2));
    }
    if (randomFrame && dur > 0.2) {
      const lo = dur > 1.5 ? dur * 0.08 : 0.05;
      const hi = dur > 1.5 ? dur * 0.88 : Math.max(lo, dur - 0.1);
      const minGap = dur > 3 ? Math.min(2.0, dur * 0.12) : 0.2;
      let picked = lo + Math.random() * Math.max(0.05, hi - lo);
      if (previousAtSec != null && Number.isFinite(Number(previousAtSec))) {
        for (let i = 0; i < 6; i++) {
          const cand = lo + Math.random() * Math.max(0.05, hi - lo);
          if (Math.abs(cand - Number(previousAtSec)) >= minGap) {
            picked = cand;
            break;
          }
        }
      }
      return Number(Math.max(0, picked).toFixed(2));
    }
    const defaultAt = dur > 0 ? Math.min(Math.max(0.5, dur * 0.15), Math.max(0, dur - 0.15)) : 0;
    return Number(defaultAt.toFixed(2));
  }

  async function buildPackCover({
    project,
    platformSpec,
    scope,
    packRelDir,
    videoAbs,
    videoDurationSec = 0,
    finalTitle = '',
    finalBody = '',
    coverAtSec = null,
    coverPath = null,
    coverStyle = null,
    coverPlacement = null,
    coverTitle = null,
    coverSubtitle = null,
    coverBadge = null,
    coverAccent = null,
    randomFrame = false,
    previousAtSec = null,
    tools = locate(),
    requireSuccess = false
  }) {
    const requestedStyle = coverStyle != null
      ? normalizeCoverStyle(coverStyle)
      : (coverPath ? 'raw' : (platformSpec.id === 'xiaohongshu' ? 'editorial' : 'drama_poster'));
    const requestedPlacement = normalizeCoverPlacement(coverPlacement);

    const defaultBadge = scope.isEdit
      ? ({ mv: '音乐 MV', ad: '精选推荐', oral: '干货分享' }[project.manifest.specialty] ?? '精选短片')
      : (platformSpec.region === 'GLOBAL' ? `EP.${String(scope.episode).padStart(2, '0')}` : `第 ${scope.episode} 集`);
    const resolvedCoverTitle = (coverTitle != null && String(coverTitle).trim())
      ? String(coverTitle).trim()
      : (finalTitle || project.manifest.title || '');
    const resolvedCoverBadge = coverBadge !== null && coverBadge !== undefined
      ? String(coverBadge).trim()
      : (requestedStyle === 'split_bottom' ? '' : defaultBadge);
    const resolvedCoverSub = coverSubtitle != null
      ? String(coverSubtitle).trim()
      : (finalBody && finalBody !== resolvedCoverTitle ? finalBody.split(/[。\n!?！？]/)[0].trim().slice(0, 34) : '');

    if (coverPath) {
      const cleanCover = String(coverPath).trim();
      need(path.isAbsolute(cleanCover), 'coverPath 须为本机图片的绝对路径');
      const ext = path.extname(cleanCover).toLowerCase();
      need(IMAGE_EXTS.has(ext), '封面图仅支持 jpg/jpeg/png/webp');
      need(fs.existsSync(cleanCover) && fs.statSync(cleanCover).isFile(), '找不到指定的封面图文件', 'NOT_FOUND');
      const coverRel = path.posix.join(packRelDir, requestedStyle === 'raw' ? ('cover' + ext) : 'cover.jpg');
      const coverAbs = within(project.root, coverRel);
      const nextTmp = coverAbs + '.next-' + randomUUID().slice(0, 8) + (requestedStyle === 'raw' ? ext : '.jpg');
      let coverRender;
      try {
        if (requestedStyle === 'raw') {
          fs.copyFileSync(cleanCover, nextTmp);
          coverRender = { rendered: false, engine: 'custom_raw', style: 'raw' };
        } else {
          coverRender = await renderPublishCover({
            baseImagePath: cleanCover,
            outputPath: nextTmp,
            width: platformSpec.cover.width,
            height: platformSpec.cover.height,
            style: requestedStyle,
            placement: requestedPlacement,
            title: resolvedCoverTitle,
            subtitle: resolvedCoverSub,
            badge: resolvedCoverBadge,
            accent: coverAccent
          });
        }
        fs.renameSync(nextTmp, coverAbs);
      } catch (err) {
        fs.rmSync(nextTmp, { force: true });
        throw err;
      }
      return {
        coverRel,
        coverAbs,
        coverRender,
        coverConfig: {
          style: requestedStyle,
          placement: requestedPlacement,
          title: resolvedCoverTitle,
          subtitle: resolvedCoverSub,
          badge: resolvedCoverBadge,
          accent: coverAccent || null,
          atSec: null,
          engine: coverRender?.engine ?? null
        }
      };
    }

    if (!tools.ffmpeg) {
      if (requireSuccess) {
        throw new ProjectError('TOOL_MISSING', '重新抽帧生成封面需要本机 FFmpeg，或提供自定义封面图路径（coverPath）');
      }
      return { coverRel: null, coverAbs: null, coverRender: null, coverConfig: null };
    }

    const targetAt = pickCoverTimestamp(videoDurationSec, { coverAtSec, randomFrame, previousAtSec });
    const coverRel = path.posix.join(packRelDir, 'cover.jpg');
    const coverAbs = within(project.root, coverRel);
    const rawFrameTmp = coverAbs + '.raw-' + randomUUID().slice(0, 8) + '.jpg';
    const nextTmp = coverAbs + '.next-' + randomUUID().slice(0, 8) + '.jpg';
    try {
      await extractCoverImage(videoAbs, requestedStyle === 'raw' ? nextTmp : rawFrameTmp, {
        width: platformSpec.cover.width,
        height: platformSpec.cover.height,
        atSec: targetAt
      });
      let coverRender;
      if (requestedStyle === 'raw') {
        coverRender = { rendered: false, engine: 'raw', style: 'raw' };
      } else {
        coverRender = await renderPublishCover({
          baseImagePath: rawFrameTmp,
          outputPath: nextTmp,
          width: platformSpec.cover.width,
          height: platformSpec.cover.height,
          style: requestedStyle,
          placement: requestedPlacement,
          title: resolvedCoverTitle,
          subtitle: resolvedCoverSub,
          badge: resolvedCoverBadge,
          accent: coverAccent
        });
      }
      fs.renameSync(nextTmp, coverAbs);
      return {
        coverRel,
        coverAbs,
        coverRender,
        coverConfig: {
          style: requestedStyle,
          placement: requestedPlacement,
          title: resolvedCoverTitle,
          subtitle: resolvedCoverSub,
          badge: resolvedCoverBadge,
          accent: coverAccent || null,
          atSec: targetAt,
          engine: coverRender?.engine ?? null
        }
      };
    } catch (err) {
      fs.rmSync(nextTmp, { force: true });
      if (requireSuccess) throw err;
      return { coverRel: null, coverAbs: null, coverRender: null, coverConfig: null };
    } finally {
      fs.rmSync(rawFrameTmp, { force: true });
    }
  }

  function enrichPack(project, pack, currentDigests = null, blockingPackIds = null) {
    const platformSpec = getPublishPlatform(pack.platform);
    const absVideo = within(project.root, pack.videoFile);
    const absCover = pack.coverFile ? within(project.root, pack.coverFile) : null;
    const absSubtitle = pack.subtitleFile ? within(project.root, pack.subtitleFile) : null;
    const absPackDir = within(project.root, pack.packDir);
    const absManifest = within(project.root, pack.manifestFile);
    const manifest = readManifestJson(absManifest);
    const currentDigest = currentDigests?.get(pack.mediaId);
    const upToDate = currentDigest ? currentDigest === pack.mediaDigest : fs.existsSync(absVideo);
    const durationSec = Number.isFinite(Number(manifest?.probe?.duration)) ? Number(manifest.probe.duration) : null;
    return {
      ...pack,
      platformName: platformSpec?.name ?? pack.platform,
      region: platformSpec?.region ?? null,
      creatorUrl: platformSpec?.creatorUrl ?? null,
      defaultChannel: platformSpec?.defaultChannel ?? 'local_pack',
      upToDate,
      ...(durationSec != null ? { durationSec } : {}),
      ...(manifest?.cover ? { coverConfig: manifest.cover } : {}),
      ...(blockingPackIds ? { deletable: !blockingPackIds.has(pack.id) } : {}),
      paths: {
        packDir: absPackDir,
        video: absVideo,
        ...(absCover ? { cover: absCover } : {}),
        ...(absSubtitle ? { subtitle: absSubtitle } : {}),
        manifest: absManifest
      }
    };
  }

  function publishGrantsOf(project) {
    return project.grants().filter(g => g.capability === 'publish');
  }

  return {
    listPlatforms({ region = null } = {}) {
      const items = listPublishPlatforms({ region });
      return {
        catalogVersion: PUBLISH_PLATFORM_CATALOG_VERSION,
        channels: PUBLISH_CHANNELS,
        states: PUBLISH_STATES,
        coverStyles: COVER_STYLES,
        coverPlacements: COVER_PLACEMENTS,
        platforms: items
      };
    },

    matrix({ projectId }) {
      const project = handle(projectId);
      const pid = project.manifest.projectId;
      const isEdit = project.manifest.mode === 'edit';
      const allPlatforms = listPublishPlatforms();
      const allPacks = project.publish.listPacks({});
      const allRecords = project.publish.listRecords({});

      const buildRow = (ep, label, deliveryState) => {
        const packs = allPacks.filter(p => (ep == null ? p.episode == null : p.episode === ep));
        const recs = allRecords.filter(r => (ep == null ? r.episode == null : r.episode === ep));
        const cells = {};
        for (const plat of allPlatforms) {
          const pRecs = recs.filter(r => r.platform === plat.id);
          const pPacks = packs.filter(p => p.platform === plat.id);
          const best = pRecs.find(r => r.state === 'published')
            ?? pRecs.find(r => IN_FLIGHT_PUBLISH_STATES.includes(r.state))
            ?? pRecs[0]
            ?? null;
          if (best) {
            cells[plat.id] = {
              state: best.state,
              recordId: best.id,
              channel: best.channel,
              workUrl: best.workUrl ?? null,
              publishedAt: best.publishedAt ?? null,
              metrics: best.metrics ?? null
            };
          } else if (pPacks.length) {
            cells[plat.id] = { state: 'packed', packId: pPacks[0].id };
          }
        }
        return {
          episode: ep,
          label,
          deliveryState,
          packCount: packs.length,
          publishedCount: recs.filter(r => r.state === 'published').length,
          inFlightCount: recs.filter(r => IN_FLIGHT_PUBLISH_STATES.includes(r.state)).length,
          cells
        };
      };

      const rows = [];
      if (isEdit) {
        const st = edits.read(pid);
        const hasFinal = (st?.outputs ?? []).some(o => !o.variant && o.mode === 'final');
        const hasAny = (st?.outputs ?? []).length > 0 || (st?.assets ?? []).some(a => a.kind === 'video');
        rows.push(buildRow(null, project.manifest.title || 'Studio', hasFinal ? 'delivered' : hasAny ? 'preview' : 'none'));
      } else {
        const epNums = new Set([
          ...project.episodes().map(e => e.episode),
          ...allPacks.map(p => p.episode).filter(e => Number.isInteger(e) && e >= 1),
          ...allRecords.map(r => r.episode).filter(e => Number.isInteger(e) && e >= 1)
        ]);
        if (!epNums.size) epNums.add(1);
        for (const ep of [...epNums].sort((a, b) => a - b)) {
          let delivState = 'none';
          try {
            const d = delivery.getDelivery({ projectId: pid, episode: ep });
            if (d.delivered) delivState = 'delivered';
            else if (['final', 'preview', 'trial'].some(m => (d.slots?.[m]?.versions?.length ?? 0) > 0)) delivState = 'preview';
          } catch {}
          rows.push(buildRow(ep, `第 ${ep} 集`, delivState));
        }
      }

      const totals = {
        episodes: rows.length,
        packs: allPacks.length,
        records: allRecords.length,
        published: allRecords.filter(r => r.state === 'published').length,
        inFlight: allRecords.filter(r => IN_FLIGHT_PUBLISH_STATES.includes(r.state)).length,
        views: allRecords.reduce((sum, r) => sum + (Number(r.metrics?.views) || 0), 0),
        likes: allRecords.reduce((sum, r) => sum + (Number(r.metrics?.likes) || 0), 0)
      };

      return {
        projectId: pid,
        projectMode: project.manifest.mode || 'drama',
        platforms: allPlatforms.map(p => ({ id: p.id, name: p.name, region: p.region })),
        rows,
        totals
      };
    },

    status({ projectId, episode = 1 }) {
      const project = handle(projectId);
      const scope = resolveScope(project, episode);
      const packs = project.publish.listPacks({ episode: scope.episode });
      const records = project.publish.listRecords({ episode: scope.episode });
      const candidates = listSourceCandidates(project, scope.episode);
      const grants = publishGrantsOf(project);
      const localOnly = project.policy('kickoff')?.localOnly === true;

      const currentDigests = new Map();
      for (const p of packs) {
        if (currentDigests.has(p.mediaId)) continue;
        try {
          const src = resolveSourceVideo(project, { episode: scope.episode, mediaId: p.mediaId, allowNonFinal: true });
          currentDigests.set(p.mediaId, src.digest);
        } catch {}
      }

      const blockingPackIds = new Set(
        records
          .filter(r => r.state === 'published' || IN_FLIGHT_PUBLISH_STATES.includes(r.state))
          .map(r => r.packId)
      );
      const enrichedPacks = packs.map(p => enrichPack(project, p, currentDigests, blockingPackIds));
      const inFlight = records.filter(r => IN_FLIGHT_PUBLISH_STATES.includes(r.state));
      const published = records.filter(r => r.state === 'published');

      return {
        projectId: project.manifest.projectId,
        projectMode: project.manifest.mode || 'drama',
        episode: scope.episode,
        localOnly,
        publishGrants: grants,
        sourceCandidates: candidates,
        platforms: listPublishPlatforms(),
        packs: enrichedPacks,
        records,
        summary: {
          packCount: enrichedPacks.length,
          recordCount: records.length,
          inFlightCount: inFlight.length,
          publishedCount: published.length,
          needsReconcileCount: records.filter(r => r.state === 'unknown').length
        }
      };
    },

    async preparePack({
      projectId,
      episode = 1,
      mediaId = null,
      platform,
      title = null,
      body = null,
      tags = null,
      aiDisclosure = null,
      coverAtSec = null,
      coverPath = null,
      coverStyle = null,
      coverPlacement = null,
      coverTitle = null,
      coverSubtitle = null,
      coverBadge = null,
      coverAccent = null,
      adapt = false,
      adaptFit = 'pad',
      allowNonFinal = false,
      replacePackId = null,
      provider = 'mcp:aitoearn'
    }, caller = null) {
      const project = handle(projectId);
      const scope = resolveScope(project, episode);
      const platformSpec = getPublishPlatform(platform);
      need(platformSpec, `不支持的发布平台：${platform}。可选：${listPublishPlatforms().map(p => p.id).join('、')}`);

      const source = resolveSourceVideo(project, { episode: scope.episode, mediaId, allowNonFinal: Boolean(allowNonFinal) });
      need(fs.existsSync(source.videoPath) && fs.statSync(source.videoPath).isFile(), '源视频文件不存在', 'NOT_FOUND');

      const defaults = defaultCopy({ project, episode: scope.episode, platformSpec, content });
      const finalTitle = title != null ? String(title).trim() : defaults.title;
      const finalBody = body != null ? String(body).trim() : defaults.body;
      const finalTags = tags != null
        ? normalizeTags(tags, Math.max(platformSpec.metadata.maxTags || 15, 20))
        : defaults.tags;
      const finalAiDisclosure = aiDisclosure != null ? Boolean(aiDisclosure) : platformSpec.metadata.aiDisclosureDefault;

      const packId = 'pack_' + randomUUID().replace(/-/g, '').slice(0, 12);
      const packRelDir = path.posix.join('04-交付', '发布包', scope.scopeFolder, `${platformSpec.id}-${packId}`);
      const packAbsDir = within(project.root, packRelDir);
      fs.mkdirSync(packAbsDir, { recursive: true });

      const tools = locate();
      let srcProbe = null;
      if (tools.ffprobe) {
        try { srcProbe = await probe(source.videoPath, { step: 'publish_probe' }); } catch {}
      }

      const srcExt = path.extname(source.videoPath) || '.mp4';
      let adapted = false;
      const videoName = `${platformSpec.id}${adapt ? '-adapted' : ''}${srcExt.toLowerCase() === '.mp4' ? '.mp4' : srcExt}`;
      const videoRel = path.posix.join(packRelDir, videoName);
      const videoAbs = within(project.root, videoRel);

      if (adapt) {
        need(tools.ffmpeg, '开启平台画幅/规格适配（adapt=true）需要本机 FFmpeg，请先安装或配置 FFmpeg', 'TOOL_MISSING');
        await adaptVideoForPlatform(source.videoPath, videoAbs, platformSpec, {
          fit: adaptFit === 'crop' ? 'crop' : 'pad',
          hasAudio: srcProbe ? Boolean(srcProbe.audio) : true
        });
        adapted = true;
      } else {
        fs.copyFileSync(source.videoPath, videoAbs);
      }

      let finalProbe = srcProbe;
      if (adapted && tools.ffprobe) {
        try { finalProbe = await probe(videoAbs, { step: 'publish_probe_adapted' }); } catch {}
      }
      const videoSizeBytes = fs.statSync(videoAbs).size;

      // Cover image: user-provided image or auto-extracted aspect-matched frame via FFmpeg,
      // optionally composited with styled bold poster typography via offline headless Chrome.
      const { coverRel, coverAbs, coverRender, coverConfig } = await buildPackCover({
        project,
        platformSpec,
        scope,
        packRelDir,
        videoAbs,
        videoDurationSec: Number(finalProbe?.duration) || 0,
        finalTitle,
        finalBody,
        coverAtSec,
        coverPath,
        coverStyle,
        coverPlacement,
        coverTitle,
        coverSubtitle,
        coverBadge,
        coverAccent,
        tools
      });

      // Copy subtitle file alongside if present.
      let subtitleRel = null;
      let subtitleAbs = null;
      if (source.subtitlePath && fs.existsSync(source.subtitlePath)) {
        subtitleRel = path.posix.join(packRelDir, 'subtitles.srt');
        subtitleAbs = within(project.root, subtitleRel);
        fs.copyFileSync(source.subtitlePath, subtitleAbs);
      }

      const preflight = evaluatePlatformPreflight(platformSpec, {
        probeInfo: finalProbe,
        sizeBytes: videoSizeBytes,
        title: finalTitle,
        body: finalBody,
        tags: finalTags,
        hasCover: Boolean(coverRel),
        aiDisclosure: finalAiDisclosure
      });

      const browserHandoff = buildBrowserHandoff(platformSpec, {
        packId,
        packDir: within(project.root, packRelDir),
        videoPath: videoAbs,
        coverPath: coverAbs,
        subtitlePath: subtitleAbs,
        title: finalTitle,
        body: finalBody,
        tags: finalTags,
        aiDisclosure: finalAiDisclosure
      });

      const normalizedProvider = normalizeProvider(provider);
      const mcpAdapter = buildMcpAdapterPayload(platformSpec, {
        provider: normalizedProvider,
        title: finalTitle,
        body: finalBody,
        tags: finalTags,
        aiDisclosure: finalAiDisclosure,
        videoPath: videoAbs,
        coverPath: coverAbs
      });

      const manifestRel = path.posix.join(packRelDir, 'publish.json');
      const copyRel = path.posix.join(packRelDir, 'COPY.txt');
      const manifestData = {
        schemaVersion: 1,
        catalogVersion: PUBLISH_PLATFORM_CATALOG_VERSION,
        packId,
        projectId: project.manifest.projectId,
        projectTitle: project.manifest.title,
        episode: scope.episode,
        source: {
          mediaId: source.mediaId,
          mode: source.mode,
          isAcceptedFinal: source.isAcceptedFinal,
          digest: source.digest
        },
        platform: {
          id: platformSpec.id,
          name: platformSpec.name,
          region: platformSpec.region,
          defaultChannel: platformSpec.defaultChannel,
          creatorUrl: platformSpec.creatorUrl
        },
        metadata: {
          title: finalTitle,
          body: finalBody,
          tags: finalTags,
          packedBody: packBodyWithHashtags(finalBody, finalTags, { supportsTags: platformSpec.metadata.supportsTags }),
          aiDisclosure: finalAiDisclosure
        },
        files: {
          video: videoName,
          ...(coverRel ? { cover: path.posix.basename(coverRel) } : {}),
          ...(subtitleRel ? { subtitle: path.posix.basename(subtitleRel) } : {}),
          copySheet: 'COPY.txt'
        },
        ...(coverConfig ? { cover: coverConfig } : {}),
        adapted,
        probe: finalProbe ? {
          duration: finalProbe.duration ?? null,
          width: finalProbe.video?.width ?? null,
          height: finalProbe.video?.height ?? null,
          codec: finalProbe.video?.codec ?? null,
          sizeBytes: videoSizeBytes
        } : { sizeBytes: videoSizeBytes },
        preflight,
        createdAt: new Date(now()).toISOString()
      };

      writeAtomic(within(project.root, manifestRel), JSON.stringify(manifestData, null, 2) + '\n');
      writeAtomic(within(project.root, copyRel), renderCopySheet({
        platformSpec,
        title: finalTitle,
        body: finalBody,
        tags: finalTags,
        aiDisclosure: finalAiDisclosure,
        preflight,
        videoFile: videoAbs,
        coverFile: coverAbs
      }));

      const saved = project.publish.savePack({
        id: packId,
        episode: scope.episode,
        mediaId: source.mediaId,
        mediaDigest: source.digest,
        platform: platformSpec.id,
        title: finalTitle,
        body: finalBody,
        tags: finalTags,
        aiDisclosure: finalAiDisclosure,
        packDir: packRelDir,
        videoFile: videoRel,
        coverFile: coverRel,
        subtitleFile: subtitleRel,
        manifestFile: manifestRel,
        preflight,
        adapted
      }, caller?.actor ?? null);

      let replacedPackId = null;
      let replaceSkippedReason = null;
      if (replacePackId && String(replacePackId).trim() && String(replacePackId).trim() !== saved.id) {
        const oldId = String(replacePackId).trim();
        try {
          const del = project.publish.deletePack(oldId, { actor: caller?.actor ?? null });
          removePackDirectorySafe(project, del.pack.packDir);
          replacedPackId = oldId;
        } catch (err) {
          if (err?.code === 'CONFLICT' || err?.code === 'NOT_FOUND') {
            replaceSkippedReason = err.message;
          } else {
            throw err;
          }
        }
      }

      const grants = publishGrantsOf(project);
      const localOnly = project.policy('kickoff')?.localOnly === true;
      const relayGranted = !localOnly && grants.some(g => g.provider === normalizedProvider);

      return {
        pack: enrichPack(project, saved),
        coverRender,
        preflight,
        packedBody: manifestData.metadata.packedBody,
        copyFile: within(project.root, copyRel),
        browserHandoff,
        mcpAdapter,
        ...(replacedPackId ? { replacedPackId } : {}),
        ...(replaceSkippedReason ? { replaceSkippedReason } : {}),
        relayAccess: {
          provider: normalizedProvider,
          localOnly,
          granted: relayGranted,
          ...(localOnly ? { reason: '作品已开启仅本机模式，不可外发至第三方发布服务' }
            : !relayGranted ? { reason: `尚未授权向 ${normalizedProvider} 外发素材，经用户同意后调用 manage_project(action="grant_routing", grants=[{capability:"publish",provider:"${normalizedProvider}",allowed:true}])` } : {})
        }
      };
    },

    async regenerateCover({
      projectId,
      packId,
      coverAtSec = null,
      coverPath = null,
      coverStyle = null,
      coverPlacement = null,
      coverTitle = null,
      coverSubtitle = null,
      coverBadge = null,
      coverAccent = null,
      randomFrame = false
    }, caller = null) {
      const project = handle(projectId);
      const pack = project.publish.getPack(packId);
      need(pack, '找不到指定的发行包：' + packId, 'NOT_FOUND');

      const platformSpec = getPublishPlatform(pack.platform);
      need(platformSpec, '发行包对应平台无效：' + pack.platform);

      const videoAbs = within(project.root, pack.videoFile);
      need(fs.existsSync(videoAbs) && fs.statSync(videoAbs).isFile(), '发行包中的视频文件已缺失，请先重做发行包', 'NOT_FOUND');

      const absManifest = within(project.root, pack.manifestFile);
      const manifest = readManifestJson(absManifest) ?? {};
      const prevCover = manifest.cover ?? {};
      const tools = locate();
      let probeInfo = manifest.probe ?? null;
      if ((!probeInfo || !Number.isFinite(Number(probeInfo.duration))) && tools.ffprobe) {
        try {
          const p = await probe(videoAbs, { step: 'publish_cover_probe' });
          probeInfo = {
            duration: p?.duration ?? null,
            width: p?.video?.width ?? null,
            height: p?.video?.height ?? null,
            codec: p?.video?.codec ?? null,
            sizeBytes: fs.statSync(videoAbs).size
          };
        } catch {}
      }

      const scope = resolveScope(project, pack.episode ?? 1);
      const effectiveStyle = coverStyle === '' ? null : (coverStyle != null ? coverStyle : (prevCover.style ?? null));
      const effectivePlacement = coverPlacement === '' ? null : (coverPlacement != null ? coverPlacement : (prevCover.placement ?? null));
      const effectiveTitle = coverTitle !== undefined ? (String(coverTitle ?? '').trim() || null) : (prevCover.title ?? pack.title);
      const effectiveSub = coverSubtitle !== undefined ? String(coverSubtitle ?? '').trim() : (prevCover.subtitle ?? null);
      const effectiveBadge = coverBadge !== undefined ? (coverBadge === null ? null : String(coverBadge).trim()) : (prevCover.badge ?? null);
      const effectiveAccent = coverAccent !== undefined ? (String(coverAccent ?? '').trim() || null) : (prevCover.accent ?? null);
      const effectiveAtSec = coverAtSec !== undefined && coverAtSec !== null && coverAtSec !== ''
        ? coverAtSec
        : (randomFrame ? null : (prevCover.atSec ?? null));

      const { coverRel, coverAbs, coverRender, coverConfig } = await buildPackCover({
        project,
        platformSpec,
        scope,
        packRelDir: pack.packDir,
        videoAbs,
        videoDurationSec: Number(probeInfo?.duration) || 0,
        finalTitle: pack.title,
        finalBody: pack.body,
        coverAtSec: effectiveAtSec,
        coverPath: coverPath || null,
        coverStyle: effectiveStyle,
        coverPlacement: effectivePlacement,
        coverTitle: effectiveTitle,
        coverSubtitle: effectiveSub,
        coverBadge: effectiveBadge,
        coverAccent: effectiveAccent,
        randomFrame: Boolean(randomFrame),
        previousAtSec: prevCover.atSec ?? null,
        tools,
        requireSuccess: true
      });

      const videoSizeBytes = fs.statSync(videoAbs).size;
      const preflight = evaluatePlatformPreflight(platformSpec, {
        probeInfo: probeInfo ? {
          duration: probeInfo.duration,
          video: { width: probeInfo.width, height: probeInfo.height, codec: probeInfo.codec }
        } : null,
        sizeBytes: videoSizeBytes,
        title: pack.title,
        body: pack.body,
        tags: pack.tags,
        hasCover: Boolean(coverRel),
        aiDisclosure: pack.aiDisclosure
      });

      const updated = project.publish.updatePack(pack.id, {
        coverFile: coverRel,
        preflight
      }, caller?.actor ?? null);

      const nextManifest = {
        ...manifest,
        files: {
          ...(manifest.files ?? {}),
          ...(coverRel ? { cover: path.posix.basename(coverRel) } : {})
        },
        ...(coverConfig ? { cover: coverConfig } : {}),
        ...(probeInfo ? { probe: { ...probeInfo, sizeBytes: videoSizeBytes } } : {}),
        preflight,
        updatedAt: new Date(now()).toISOString()
      };
      writeAtomic(absManifest, JSON.stringify(nextManifest, null, 2) + '\n');
      writeAtomic(within(project.root, path.posix.join(pack.packDir, 'COPY.txt')), renderCopySheet({
        platformSpec,
        title: pack.title,
        body: pack.body,
        tags: pack.tags,
        aiDisclosure: pack.aiDisclosure,
        preflight,
        videoFile: videoAbs,
        coverFile: coverAbs
      }));

      // Clean up stale cover filename (e.g. cover.png replaced by cover.jpg) only after new cover is saved.
      if (pack.coverFile && coverRel && pack.coverFile !== coverRel) {
        try {
          const oldCoverAbs = within(project.root, pack.coverFile);
          fs.rmSync(oldCoverAbs, { force: true });
        } catch {}
      }

      return {
        pack: enrichPack(project, updated),
        coverRender,
        preflight
      };
    },

    deletePack({ projectId, packId }, caller = null) {
      const project = handle(projectId);
      const res = project.publish.deletePack(packId, { actor: caller?.actor ?? null });
      removePackDirectorySafe(project, res.pack.packDir);
      return {
        deleted: true,
        packId: res.pack.id,
        platform: res.pack.platform,
        removedRecordCount: res.removedRecordCount,
        removedDir: res.pack.packDir
      };
    },

    stageUpload({ projectId, packId, targetDir, includeCover = true, includeSubtitle = false }) {
      const project = handle(projectId);
      need(packId, '缺少 packId');
      const pack = project.publish.getPack(packId);
      need(pack, '找不到指定的发行包：' + packId, 'NOT_FOUND');
      need(/^[a-zA-Z0-9_-]{4,80}$/.test(pack.id), '发行包 ID 不合法');

      const baseDir = resolveStageBaseDir(targetDir);
      const stageRoot = path.basename(baseDir) === STAGE_ROOT_DIRNAME ? baseDir : path.join(baseDir, STAGE_ROOT_DIRNAME);
      const stageDir = path.join(stageRoot, pack.id);

      const absVideo = within(project.root, pack.videoFile);
      need(fs.existsSync(absVideo) && fs.statSync(absVideo).isFile(), '发行包中的视频文件已缺失，请重新打包', 'NOT_FOUND');

      fs.mkdirSync(stageDir, { recursive: true });
      const stagedFiles = [];
      const videoName = path.basename(absVideo);
      const stagedVideo = path.join(stageDir, videoName);
      cloneOrCopyFile(absVideo, stagedVideo);
      stagedFiles.push(videoName);

      let stagedCover = null;
      if (includeCover && pack.coverFile) {
        const absCover = within(project.root, pack.coverFile);
        if (fs.existsSync(absCover) && fs.statSync(absCover).isFile()) {
          const coverName = path.basename(absCover);
          stagedCover = path.join(stageDir, coverName);
          cloneOrCopyFile(absCover, stagedCover);
          stagedFiles.push(coverName);
        }
      }

      let stagedSubtitle = null;
      if (includeSubtitle && pack.subtitleFile) {
        const absSub = within(project.root, pack.subtitleFile);
        if (fs.existsSync(absSub) && fs.statSync(absSub).isFile()) {
          const subName = path.basename(absSub);
          stagedSubtitle = path.join(stageDir, subName);
          cloneOrCopyFile(absSub, stagedSubtitle);
          stagedFiles.push(subName);
        }
      }

      const markerPath = path.join(stageDir, STAGE_MARKER_FILE);
      writeAtomic(markerPath, JSON.stringify({
        marker: STAGE_MARKER_VALUE,
        projectId: project.manifest.projectId,
        packId: pack.id,
        platform: pack.platform,
        files: stagedFiles,
        createdAt: new Date(now()).toISOString()
      }, null, 2) + '\n');

      return {
        staged: true,
        packId: pack.id,
        platform: pack.platform,
        stageDir,
        videoPath: stagedVideo,
        ...(stagedCover ? { coverPath: stagedCover } : {}),
        ...(stagedSubtitle ? { subtitlePath: stagedSubtitle } : {}),
        cleanupHint: '上传完成后请立即调用 publish.mode="unstage_upload"（传 packId 与 stageDir）清理工作区临时文件。'
      };
    },

    unstageUpload({ projectId, packId, stageDir }) {
      const project = handle(projectId);
      need(packId, '缺少 packId');
      need(typeof stageDir === 'string' && stageDir.trim().length > 0 && path.isAbsolute(stageDir.trim()), 'unstage_upload 须提供 stage_upload 返回的 stageDir 绝对路径');

      const resolved = path.resolve(stageDir.trim());
      if (!fs.existsSync(resolved)) {
        return { unstaged: true, alreadyGone: true, packId, removedDir: resolved };
      }
      need(fs.statSync(resolved).isDirectory(), 'stageDir 须为目录');
      const realStage = fs.realpathSync(resolved);
      resolveStageBaseDir(path.dirname(realStage));

      const markerPath = path.join(realStage, STAGE_MARKER_FILE);
      need(fs.existsSync(markerPath) && fs.statSync(markerPath).isFile(), '目标目录缺少 OB 暂存标记，拒绝删除非 OB 暂存目录', 'FORBIDDEN');
      let marker;
      try {
        marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
      } catch {
        throw new ProjectError('FORBIDDEN', 'OB 暂存标记损坏，拒绝删除目录');
      }
      need(
        marker?.marker === STAGE_MARKER_VALUE &&
        marker?.projectId === project.manifest.projectId &&
        marker?.packId === String(packId).trim(),
        'OB 暂存标记与当前作品/发行包不匹配，拒绝删除目录',
        'FORBIDDEN'
      );

      fs.rmSync(realStage, { recursive: true, force: true });
      const parent = path.dirname(realStage);
      if (path.basename(parent) === STAGE_ROOT_DIRNAME) {
        try {
          if (fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
        } catch {}
      }
      return {
        unstaged: true,
        packId: String(packId).trim(),
        removedDir: realStage
      };
    },

    reserve({
      projectId,
      packId,
      channel = null,
      provider = 'mcp:aitoearn',
      accountId = null,
      accountName = null,
      scheduledAt = null,
      userConfirmation = null,
      operationId = null,
      allowRepublish = false,
      note = null
    }, caller = null) {
      const project = handle(projectId);
      const pack = project.publish.getPack(packId);
      need(pack, '找不到指定的发行包：' + packId, 'NOT_FOUND');

      const platformSpec = getPublishPlatform(pack.platform);
      need(platformSpec, '发行包对应平台无效：' + pack.platform);

      const chosenChannel = channel || platformSpec.defaultChannel || 'local_pack';
      need(PUBLISH_CHANNELS.includes(chosenChannel), 'channel 须为 local_pack / browser_draft / mcp_relay');

      if (!pack.preflight?.ok && chosenChannel !== 'local_pack') {
        throw new ProjectError(
          'PREFLIGHT_FAILED',
          `发行包未通过 ${platformSpec.name} 规格预检（${(pack.preflight?.errors ?? []).map(e => e.id + ': ' + e.observed).join('；')}），请先修正或重新打包`,
          { packId: pack.id, errors: pack.preflight?.errors ?? [] }
        );
      }

      const isUser = caller?.kind === 'user';
      const opId = operationId ? String(operationId).trim() : (isUser ? 'web_' + randomUUID().slice(0, 12) : null);
      if (chosenChannel !== 'local_pack') {
        need(opId && OP_ID_RE.test(opId), '预约对外发布须提供 1–200 位 operationId（用于幂等防重复发布）');
      }

      let normalizedProvider = null;
      let handoff = null;
      let mcpAdapter = null;
      let confirmText = isUser ? 'workbench:user' : null;

      const absVideo = within(project.root, pack.videoFile);
      const absCover = pack.coverFile ? within(project.root, pack.coverFile) : null;
      const absSubtitle = pack.subtitleFile ? within(project.root, pack.subtitleFile) : null;
      need(fs.existsSync(absVideo), '发行包中的视频文件已缺失，请重新打包', 'NOT_FOUND');

      if (chosenChannel === 'mcp_relay') {
        normalizedProvider = normalizeProvider(provider);
        if (project.policy('kickoff')?.localOnly === true) {
          throw new ProjectError(
            'PRIVACY_BLOCKED',
            '本作品已开启仅本机模式，禁止上传素材到外部发布服务。可改用 local_pack 本地手动上传或 browser_draft 本机浏览器草稿箱。',
            { localOnly: true, channel: chosenChannel, provider: normalizedProvider }
          );
        }
        const granted = publishGrantsOf(project).some(g => g.provider === normalizedProvider);
        if (!granted) {
          throw new ProjectError(
            'PRIVACY_BLOCKED',
            `尚未授权向外部发布服务 ${normalizedProvider} 外发成片与封面。请先说明成片将上传至该服务并征得用户明确同意，然后调用 manage_project(action="grant_routing", grants=[{capability:"publish",provider:"${normalizedProvider}",allowed:true}], userConfirmation=...) 授权。`,
            { needsGrant: true, capability: 'publish', provider: normalizedProvider }
          );
        }
        if (!isUser) {
          need(
            typeof userConfirmation === 'string' && userConfirmation.trim().length > 0 && userConfirmation.length <= 4000,
            '对外发布不可撤回，预约 mcp_relay 发布须附带用户明确确认本次发布的原话（userConfirmation）',
            'FORBIDDEN'
          );
          confirmText = userConfirmation.trim();
        }
        mcpAdapter = buildMcpAdapterPayload(platformSpec, {
          provider: normalizedProvider,
          title: pack.title,
          body: pack.body,
          tags: pack.tags,
          aiDisclosure: pack.aiDisclosure,
          videoPath: absVideo,
          coverPath: absCover,
          scheduledAt
        });
      } else if (chosenChannel === 'browser_draft') {
        if (!isUser && userConfirmation) {
          need(String(userConfirmation).length <= 4000, 'userConfirmation 过长');
          confirmText = String(userConfirmation).trim();
        }
        handoff = buildBrowserHandoff(platformSpec, {
          packId: pack.id,
          packDir: within(project.root, pack.packDir),
          videoPath: absVideo,
          coverPath: absCover,
          subtitlePath: absSubtitle,
          title: pack.title,
          body: pack.body,
          tags: pack.tags,
          aiDisclosure: pack.aiDisclosure
        });
      }

      const res = project.publish.reserve({
        packId: pack.id,
        channel: chosenChannel,
        provider: normalizedProvider,
        accountId: accountId ? String(accountId).trim() : null,
        accountName: accountName ? String(accountName).trim() : null,
        operationId: opId,
        userConfirmation: confirmText,
        scheduledAt: scheduledAt ? String(scheduledAt).trim() : null,
        handoff,
        note: note ? String(note).trim() : null,
        allowRepublish: Boolean(allowRepublish),
        actor: caller?.actor ?? null
      });

      return {
        ...res,
        pack: enrichPack(project, res.pack),
        ...(handoff ? { browserHandoff: handoff } : {}),
        ...(mcpAdapter ? { mcpAdapter } : {})
      };
    },

    record({
      projectId,
      recordId,
      state,
      externalFlowId,
      externalTaskId,
      externalRecordId,
      handoff,
      workUrl,
      externalWorkId,
      metrics,
      saveLessonToPreferences = false,
      lessonStage = 'all',
      userConfirmation = null,
      operationId = null,
      scheduledAt,
      errorMessage,
      note
    }, caller = null) {
      const project = handle(projectId);
      need(recordId, '缺少 recordId');
      if (state != null) need(PUBLISH_STATES.includes(state), '无效的发布状态：' + state);

      const safeWorkUrl = validateSafeUrl(workUrl, 'workUrl');
      const cleanMetrics = sanitizeMetrics(metrics, now());
      let cleanHandoff = undefined;
      if (handoff !== undefined) {
        if (handoff === null) cleanHandoff = null;
        else {
          need(typeof handoff === 'object' && !Array.isArray(handoff), 'handoff 须为对象');
          cleanHandoff = {
            ...handoff,
            ...(handoff.shortLink ? { shortLink: validateSafeUrl(handoff.shortLink, 'handoff.shortLink') } : {}),
            ...(handoff.qrImageUrl ? { qrImageUrl: validateSafeUrl(handoff.qrImageUrl, 'handoff.qrImageUrl') } : {}),
            ...(handoff.url ? { url: validateSafeUrl(handoff.url, 'handoff.url') } : {})
          };
        }
      }

      const updated = project.publish.updateRecord(recordId, {
        ...(state != null ? { state } : {}),
        ...(externalFlowId !== undefined ? { externalFlowId: externalFlowId ? String(externalFlowId).trim() : null } : {}),
        ...(externalTaskId !== undefined ? { externalTaskId: externalTaskId ? String(externalTaskId).trim() : null } : {}),
        ...(externalRecordId !== undefined ? { externalRecordId: externalRecordId ? String(externalRecordId).trim() : null } : {}),
        ...(cleanHandoff !== undefined ? { handoff: cleanHandoff } : {}),
        ...(workUrl !== undefined ? { workUrl: safeWorkUrl } : {}),
        ...(externalWorkId !== undefined ? { externalWorkId: externalWorkId ? String(externalWorkId).trim() : null } : {}),
        ...(cleanMetrics !== undefined ? { metrics: cleanMetrics } : {}),
        ...(scheduledAt !== undefined ? { scheduledAt: scheduledAt ? String(scheduledAt).trim() : null } : {}),
        ...(errorMessage !== undefined ? { errorMessage: errorMessage ? String(errorMessage).slice(0, 1000) : null } : {}),
        ...(note !== undefined ? { note: note ? String(note).slice(0, 1000) : null } : {})
      }, caller?.actor ?? null);

      if (project.manifest.mode === 'edit') { try { onMetrics?.(project); } catch {} }
      let savedPreference = null;
      const lesson = cleanMetrics?.lesson || updated.metrics?.lesson || '';
      if (saveLessonToPreferences && lesson && savePreference) {
        const platName = getPublishPlatform(updated.platform)?.name ?? updated.platform;
        const prefId = ('pub_lesson_' + updated.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
        const existingPref = project.preferences.list().find(p => p.id === prefId);
        savedPreference = savePreference({
          projectId: project.manifest.projectId,
          scope: 'project',
          id: prefId,
          stage: lessonStage || 'all',
          rule: lesson,
          condition: `发后复盘（${platName}${updated.episode ? ' · 第' + updated.episode + '集' : ''}）`,
          enabled: true,
          expectedVersion: existingPref ? existingPref.version : 0,
          source: { kind: 'publish', id: updated.id, platform: updated.platform },
          ...(userConfirmation ? { userConfirmation } : {}),
          ...(operationId ? { operationId } : {})
        }, caller);
      }

      return { record: updated, ...(savedPreference ? { savedPreference } : {}) };
    },

    packFile({ projectId, packId, kind }) {
      const project = handle(projectId);
      const pack = project.publish.getPack(packId);
      need(pack, '找不到指定的发行包：' + packId, 'NOT_FOUND');

      let rel = null;
      let mime = 'application/octet-stream';
      if (kind === 'video') { rel = pack.videoFile; mime = 'video/mp4'; }
      else if (kind === 'cover') {
        rel = pack.coverFile;
        const ext = path.extname(rel || '').toLowerCase();
        mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      } else if (kind === 'manifest') { rel = pack.manifestFile; mime = 'application/json; charset=utf-8'; }
      else if (kind === 'copy') { rel = path.posix.join(pack.packDir, 'COPY.txt'); mime = 'text/plain; charset=utf-8'; }
      else if (kind === 'subtitle') { rel = pack.subtitleFile; mime = 'application/x-subrip; charset=utf-8'; }
      else throw new ProjectError('INVALID', '未知的发行包文件类型：' + kind);

      need(rel, '该发行包不包含此文件', 'NOT_FOUND');
      const full = within(project.root, rel);
      need(fs.existsSync(full) && fs.statSync(full).isFile(), '发行包文件不存在', 'NOT_FOUND');
      return { path: full, mime, size: fs.statSync(full).size, filename: path.basename(full) };
    },

    packDirPath({ projectId, packId }) {
      const project = handle(projectId);
      const pack = project.publish.getPack(packId);
      need(pack, '找不到指定的发行包：' + packId, 'NOT_FOUND');
      const full = within(project.root, pack.packDir);
      need(fs.existsSync(full), '发行包目录不存在', 'NOT_FOUND');
      return full;
    },

    packBridgeDescriptor({ projectId, packId, recordId = null }) {
      const project = handle(projectId);
      need(packId, '缺少 packId');
      const pack = project.publish.getPack(packId);
      need(pack, '找不到指定的发行包：' + packId, 'NOT_FOUND');
      const platformSpec = getPublishPlatform(pack.platform);
      need(platformSpec, '发行包对应平台无效：' + pack.platform);

      const absVideo = within(project.root, pack.videoFile);
      need(fs.existsSync(absVideo) && fs.statSync(absVideo).isFile(), '发行包中的视频文件已缺失，请重新打包', 'NOT_FOUND');
      const absCover = pack.coverFile ? within(project.root, pack.coverFile) : null;
      const hasCover = Boolean(absCover && fs.existsSync(absCover) && fs.statSync(absCover).isFile());
      const absSubtitle = pack.subtitleFile ? within(project.root, pack.subtitleFile) : null;
      const hasSubtitle = Boolean(absSubtitle && fs.existsSync(absSubtitle) && fs.statSync(absSubtitle).isFile());

      const handoff = buildBrowserHandoff(platformSpec, {
        packId: pack.id,
        packDir: within(project.root, pack.packDir),
        videoPath: absVideo,
        coverPath: hasCover ? absCover : null,
        subtitlePath: hasSubtitle ? absSubtitle : null,
        title: pack.title || '',
        body: pack.body || '',
        tags: pack.tags ?? [],
        aiDisclosure: Boolean(pack.aiDisclosure)
      });

      return {
        projectId: project.manifest.projectId,
        projectTitle: project.manifest.title || '',
        packId: pack.id,
        recordId: recordId ? String(recordId).trim() : null,
        episode: pack.episode,
        platform: pack.platform,
        platformName: platformSpec.name,
        platformEnName: platformSpec.enName || platformSpec.name,
        creatorUrl: platformSpec.creatorUrl,
        title: pack.title || '',
        body: pack.body || '',
        packedBody: handoff.fields.body || '',
        tags: pack.tags ?? [],
        aiDisclosure: Boolean(pack.aiDisclosure),
        videoFilename: path.basename(absVideo),
        videoSize: fs.statSync(absVideo).size,
        hasCover,
        coverFilename: hasCover ? path.basename(absCover) : null,
        coverSize: hasCover ? fs.statSync(absCover).size : 0,
        hasSubtitle,
        subtitleFilename: hasSubtitle ? path.basename(absSubtitle) : null,
        formGuide: handoff.formGuide
      };
    },

    async run(input, caller) {
      const spec = (input?.publish && typeof input.publish === 'object') ? input.publish : {};
      const mode = String(spec.mode || 'status').trim();
      const projectId = input.projectId;
      const episode = spec.episode ?? input.episode ?? 1;
      const opId = spec.operationId ?? input.operationId ?? null;

      if (mode === 'platforms') return this.listPlatforms({ region: spec.region ?? null });
      need(projectId, '缺少 projectId');
      if (mode === 'matrix') return this.matrix({ projectId });
      if (mode === 'status') return this.status({ projectId, episode });
      if (mode === 'prepare') {
        return this.preparePack({
          projectId,
          episode,
          mediaId: spec.mediaId ?? input.mediaId ?? null,
          platform: spec.platform,
          title: spec.title ?? null,
          body: spec.body ?? null,
          tags: spec.tags ?? null,
          aiDisclosure: spec.aiDisclosure ?? null,
          coverAtSec: spec.coverAtSec ?? null,
          coverPath: spec.coverPath ?? null,
          coverStyle: spec.coverStyle ?? null,
          coverPlacement: spec.coverPlacement ?? null,
          coverTitle: spec.coverTitle ?? null,
          coverSubtitle: spec.coverSubtitle ?? null,
          coverBadge: spec.coverBadge ?? null,
          coverAccent: spec.coverAccent ?? null,
          adapt: Boolean(spec.adapt),
          adaptFit: spec.adaptFit ?? 'pad',
          allowNonFinal: Boolean(spec.allowNonFinal),
          replacePackId: spec.replacePackId ?? null,
          provider: spec.provider ?? 'mcp:aitoearn'
        }, caller);
      }
      if (mode === 'regenerate_cover') {
        return this.regenerateCover({
          projectId,
          packId: spec.packId,
          coverAtSec: spec.coverAtSec,
          coverPath: spec.coverPath ?? null,
          coverStyle: spec.coverStyle,
          coverPlacement: spec.coverPlacement,
          coverTitle: spec.coverTitle,
          coverSubtitle: spec.coverSubtitle,
          coverBadge: spec.coverBadge,
          coverAccent: spec.coverAccent,
          randomFrame: Boolean(spec.randomFrame)
        }, caller);
      }
      if (mode === 'delete_pack') {
        return this.deletePack({
          projectId,
          packId: spec.packId
        }, caller);
      }
      if (mode === 'stage_upload') {
        return this.stageUpload({
          projectId,
          packId: spec.packId,
          targetDir: spec.targetDir,
          includeCover: spec.includeCover !== false,
          includeSubtitle: Boolean(spec.includeSubtitle)
        });
      }
      if (mode === 'unstage_upload') {
        return this.unstageUpload({
          projectId,
          packId: spec.packId,
          stageDir: spec.stageDir
        });
      }
      if (mode === 'reserve') {
        return this.reserve({
          projectId,
          packId: spec.packId,
          channel: spec.channel ?? null,
          provider: spec.provider ?? 'mcp:aitoearn',
          accountId: spec.accountId ?? null,
          accountName: spec.accountName ?? null,
          scheduledAt: spec.scheduledAt ?? null,
          userConfirmation: spec.userConfirmation ?? null,
          operationId: opId,
          allowRepublish: Boolean(spec.allowRepublish),
          note: spec.note ?? null
        }, caller);
      }
      if (mode === 'record') {
        return this.record({
          projectId,
          recordId: spec.recordId,
          state: spec.state,
          externalFlowId: spec.externalFlowId,
          externalTaskId: spec.externalTaskId,
          externalRecordId: spec.externalRecordId,
          handoff: spec.handoff,
          workUrl: spec.workUrl,
          externalWorkId: spec.externalWorkId,
          metrics: spec.metrics,
          saveLessonToPreferences: Boolean(spec.saveLessonToPreferences),
          lessonStage: spec.lessonStage ?? 'all',
          userConfirmation: spec.userConfirmation ?? null,
          operationId: opId,
          scheduledAt: spec.scheduledAt,
          errorMessage: spec.errorMessage,
          note: spec.note
        }, caller);
      }
      throw new ProjectError('INVALID', 'publish.mode 须为 platforms / status / matrix / prepare / regenerate_cover / delete_pack / stage_upload / unstage_upload / reserve / record');
    }
  };
}
