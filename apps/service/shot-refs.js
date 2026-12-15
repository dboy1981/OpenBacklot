// Shared helpers for per-shot character reference ordering, prompt @图片N syncing,
// and shot version staleness checks across content, media, plans, cuts, and delivery.
import fs from 'node:fs';
import { adjacentInScene } from './shot-context.js';
import path from 'node:path';
import { assetSlot, contentTarget, shotSlot } from '../../packages/project/index.js';
import { syncPromptImageTags, stripPromptImageTags } from '../../packages/production/shot-prompt-template.js';
import { shotInputs } from '../../packages/production/shot-inputs.js';
import { fingerprint } from '../../packages/production/frame-verdict.js';

export function acceptedAssetVersion(project, name, use) {
  try {
    const list = project.media.listSlot(assetSlot(name, use));
    return list.versions.find(v => v.id === list.accepted) ?? null;
  } catch {
    return null;
  }
}

export function withAcceptedPortraits(project, assetList = []) {
  return assetList.map(asset => {
    const image = acceptedAssetVersion(project, asset.name, 'portrait');
    return image ? { ...asset, status: 'approved', image_file: image.file, image_media: image.id } : asset;
  });
}

export function buildCharacterRefs(project, shot, assets = []) {
  const refs = [];
  const body = /全景|远景|中景|全身/.test(shot?.framing ?? '');
  for (const name of shot?.characters ?? []) {
    const a = assets.find(x => x.type === 'character' && x.name === name && (x.image_media || x.image_file));
    if (!a) continue;
    refs.push({
      name,
      role: 'portrait',
      ...(a.image_media ? { mediaId: a.image_media } : {}),
      ...(a.image_file ? { path: path.join(project.root, a.image_file) } : {})
    });
    // Wide shots show the whole body, often from the side or back: add the accepted multi-view when there is one.
    const sheet = body ? acceptedAssetVersion(project, name, 'sheet') : null;
    if (sheet) {
      refs.push({
        name,
        role: 'sheet',
        mediaId: sheet.id,
        path: path.join(project.root, sheet.file)
      });
    }
  }
  return refs;
}

export function syncShotPromptTags(project, shot, assets) {
  if (!shot || typeof shot.video_prompt !== 'string') return shot;
  const refs = buildCharacterRefs(project, shot, assets);
  if (!refs.length) return shot;
  const nextPrompt = syncPromptImageTags(shot.video_prompt, refs);
  return nextPrompt === shot.video_prompt ? shot : { ...shot, video_prompt: nextPrompt };
}

export function acceptedPortraitAssetsForProject(project) {
  const view = project.view(contentTarget('assets'));
  if (!view.accepted) return [];
  try {
    const list = JSON.parse(Buffer.from(project.read(view.accepted).bytes).toString('utf8'));
    return Array.isArray(list) ? withAcceptedPortraits(project, list) : [];
  } catch {
    return [];
  }
}

export function createPortraitAssetCache(project) {
  let cached = null;
  return () => (cached ??= acceptedPortraitAssetsForProject(project));
}

// 作者采纳一条片时，记下采纳时对照的是哪一版镜头内容。之后只要这一镜的分镜没再改，这条片就算数：
// 作者看过成片点了采纳，比“这条片当初是按哪段文字生成的”更说明问题（例如从旧稿成片里裁出来留用的一段）。
// 分镜这一镜再改，记号对不上，采纳自动失效，需要重新出片或重新采纳。
export const shotBindingMark = (shot) => '［对照分镜 ' + fingerprint(shotInputs(shot)) + '］';
export function versionMatchesShot(project, shot, version, getPortraitAssets = null) {
  if (version?.decision?.verdict === 'accepted' && String(version.decision.note ?? '').includes(shotBindingMark(shot))) return true;
  const fp = version?.inputs?.fingerprint;
  if (!fp) return null;
  if (fp === fingerprint(shotInputs(shot))) return true;
  const recorded = version?.inputs?.shotInputs;
  if (!recorded) return false;
  if (version.inputs.use === 'video') {
    const assets = typeof getPortraitAssets === 'function' ? getPortraitAssets() : (getPortraitAssets ?? acceptedPortraitAssetsForProject(project));
    const charRefs = buildCharacterRefs(project, shot, assets);
    if (!charRefs.length) return false;
    const refIds = version.inputs.references;
    if (!Array.isArray(refIds) || !charRefs.every(r => r.mediaId && refIds.includes(r.mediaId))) return false;
    const names = charRefs.map(r => r.name);
    const cur = shotInputs(shot);
    const rec = shotInputs(recorded);
    return JSON.stringify({ ...cur, video_prompt: stripPromptImageTags(cur.video_prompt, names) })
      === JSON.stringify({ ...rec, video_prompt: stripPromptImageTags(rec.video_prompt, names) });
  }
  const names = [...new Set([...(shot?.characters ?? []), ...(recorded?.characters ?? [])])];
  if (!names.length) return false;
  const cur = shotInputs(shot);
  const rec = shotInputs(recorded);
  return JSON.stringify({ ...cur, video_prompt: stripPromptImageTags(cur.video_prompt, names) })
    === JSON.stringify({ ...rec, video_prompt: stripPromptImageTags(rec.video_prompt, names) });
}

export function extractTailState(reviews = []) {
  for (let i = reviews.length - 1; i >= 0; i--) {
    if (reviews[i]?.tailState?.trim()) return reviews[i].tailState.trim();
    const note = String(reviews[i]?.note ?? '');
    // record_review writes the tail last. Semicolons and line breaks within it
    // separate blocking, props and sound, not additional review fields.
    const marker = [...note.matchAll(/实际镜尾[：:]/gu)].at(-1);
    const tail = marker && note.slice(marker.index + marker[0].length).trim();
    if (tail) return tail;
  }
  return '';
}

export function enrichGateShots(project, episode, rawShots = [], resolveId = (s, i) => s.id ?? 's' + String(s?.seq ?? i + 1).padStart(3, '0')) {
  const getAssets = createPortraitAssetCache(project);
  const base = rawShots.map((s, i) => {
    const sid = resolveId(s, i);
    const slot = shotSlot(episode, sid, 'video');
    const list = project.media.listSlot(slot);
    const gens = project.media.listGenerations(slot).filter(g => g.state !== 'released');
    const acceptedTake = list.versions.find(v => v.id === list.accepted && versionMatchesShot(project, s, v, getAssets) !== false) ?? null;
    const videoStatus = acceptedTake ? 'approved' : list.versions.length ? 'done' : gens.some(g => g.state === 'submitted' || g.state === 'reserved') ? 'running' : undefined;
    return {
      shot: { ...s, id: sid, seq: s.seq ?? i + 1, ...(videoStatus && { videoStatus }), takes: list.versions.length },
      list,
      acceptedTake
    };
  });
  return base.map((entry, i) => {
    if (i === 0) return entry.shot;
    const prev = base[i - 1];
    if (!adjacentInScene(prev?.shot, entry.shot)) return entry.shot;
    if (prev.acceptedTake) {
      const tail = extractTailState(project.media.reviewsFor([prev.acceptedTake.id])) ||
        project.lineage?.shotObservation?.(prev.acceptedTake)?.tailState;
      return {
        ...entry.shot,
        previousReady: true,
        previousMediaId: prev.acceptedTake.id,
        ...(tail
          ? { previousTail: tail }
          : { previousReason: `上一镜已采纳视频（mediaId="${prev.acceptedTake.id}"），但尚未记录文字镜尾；请直接调用 inspect_review_media(evidence="tail") 查看尾帧亲自核对 T2，不要停下等用户补录` })
      };
    }
    const latestCand = prev.list.versions.findLast(v => v.state === 'candidate' && versionMatchesShot(project, prev.shot, v, getAssets) !== false) ?? null;
    return {
      ...entry.shot,
      previousReady: false,
      ...(latestCand ? {
        previousMediaId: latestCand.id,
        previousReason: `上一镜尚有候选视频（mediaId="${latestCand.id}"）待采纳，可先用 inspect_review_media 查看参考或等待上一镜采纳`
      } : {
        previousReason: '上一镜尚未出片'
      })
    };
  });
}

/**
 * 跨集黄金实拍锚点检索（Visual Memory Bank，Schema v23）。
 * 优先匹配同光效标签（lightingTag）且美学均分最高的前集实拍锚点，并核验文件存在，
 * 作为定妆照/场景图之后的补充参考，抑制多集连拍的角色五官与场景材质漂移。
 */
export function pickGoldenAnchors(project, {
  names = [],
  scene = null,
  lightingTag = null,
  minScore = 4.0,
  beforeEpisode = null,
  limit = 3
} = {}) {
  if (!project?.lineage?.findVisualAnchors) return [];
  const cap = Math.max(1, Math.min(12, Number(limit) || 3));
  const picked = [];
  const seenFiles = new Set();

  const resolveExisting = (frameFile) => {
    if (!frameFile) return null;
    const abs = path.isAbsolute(frameFile) ? frameFile : path.join(project.root, frameFile);
    try {
      return fs.existsSync(abs) ? abs : null;
    } catch {
      return null;
    }
  };

  const pickOne = (assetName, assetKind) => {
    if (!assetName || picked.length >= cap) return;
    const candidates = [
      ...(lightingTag ? project.lineage.findVisualAnchors({ assetName, assetKind, lightingTag, minScore, beforeEpisode, limit: 4 }) : []),
      ...project.lineage.findVisualAnchors({ assetName, assetKind, minScore, beforeEpisode, limit: 4 })
    ];
    for (const c of candidates) {
      const abs = resolveExisting(c.frameFile);
      if (!abs || seenFiles.has(abs)) continue;
      seenFiles.add(abs);
      picked.push({
        id: c.id,
        assetName: c.assetName,
        assetKind: c.assetKind,
        role: 'golden_anchor',
        episode: c.episode,
        shotId: c.shotId,
        mediaId: c.mediaId,
        frameFile: c.frameFile,
        path: abs,
        aestheticAvg: c.aestheticAvg,
        lightingTag: c.lightingTag,
        angleTag: c.angleTag
      });
      break;
    }
  };

  for (const name of names ?? []) pickOne(name, 'character');
  if (scene && picked.length < cap) pickOne(scene, 'scene');
  return picked;
}
