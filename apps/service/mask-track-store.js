import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProjectError } from '../../packages/project/index.js';
import { trackVideoMask } from './mask-motion.js';

const need = (ok, msg) => { if (!ok) throw new ProjectError('INVALID', msg); };
const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const frameKey = (id, at) => id + '_t' + Math.round(at * 1e6);
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const directory = root => path.join(root, '.openbacklot/masks');

export function maskTracks(dir, mediaId) {
  const prefix = mediaId + '_track_';
  return fs.readdirSync(dir).filter(name => name.startsWith(prefix) && name.endsWith('.json'))
    .flatMap(name => {
      try {
        const record = read(path.join(dir, name));
        return record.mediaId === mediaId && Array.isArray(record.frames) ? [record] : [];
      } catch { return []; }
    }).sort((a,b) => a.start-b.start);
}

export function getMaskTrack(root, mediaId, id, at) {
  const file = path.join(directory(root), mediaId + '_track_' + id + '.json');
  need(uuid(id) && fs.existsSync(file), '该底片没有选中的跟踪记录');
  const track = read(file);
  need(track.id === id && track.mediaId === mediaId && track.frames.some(f => f.at === at), '当前源帧不在所选跟踪范围');
  return track;
}

export function createMaskTracker(handle) {
  const previews = new Map();
  return async function trackMediaMask({ projectId, mediaId, action = 'preview', start, end, bounds, previewId, frames, prompt }, caller) {
    const project = handle(projectId), media = project.media.getMedia(mediaId);
    need(media?.kind === 'video' && media.id === mediaId, '跟踪需要选择视频底片');
    const dir = directory(project.root);
    if (action === 'preview') {
      const result = await trackVideoMask(path.join(project.root, media.file), start, end, bounds);
      const id = randomUUID();
      while (previews.size >= 32) previews.delete(previews.keys().next().value);
      const key = path.join(dir, frameKey(mediaId, start) + '_meta.json');
      previews.set(id, { mediaId, root: project.root, result, expires: Date.now()+15*60000,
        base: fs.existsSync(key) ? fs.readFileSync(key, 'utf8') : null });
      return { previewId: id, ...result };
    }
    const stage = previews.get(previewId);
    need(action === 'save' && stage && stage.root === project.root && stage.mediaId === mediaId &&
      Date.now() < stage.expires, '跟踪预览失效或底片已切换，请重新跟踪');
    need(Array.isArray(frames) && frames.length >= 2 && frames.length <= stage.result.frames.length, '请选择至少两个有效跟踪帧');
    const track = { id: previewId, mediaId, start: frames[0]?.at, end: frames.at(-1)?.at, frames: stage.result.frames.slice(0,frames.length) };
    const files = new Map();
    for (const [i, frame] of frames.entries()) {
      need(frame?.at === track.frames[i].at && Array.isArray(frame.strokes) && frame.strokes.length && frame.strokes.length <= 5000 &&
        typeof frame.maskBase64 === 'string', '跟踪帧与预览不符');
      const png = Buffer.from(frame.maskBase64, 'base64');
      need(png.length >= 24 && png.subarray(0,8).toString('hex') === '89504e470d0a1a0a', '跟踪遮罩需要 PNG 图片');
      const key = frameKey(mediaId, frame.at);
      const jsonFile = path.join(dir, key + '_meta.json');
      const existing = fs.existsSync(jsonFile) ? fs.readFileSync(jsonFile, 'utf8') : null;
      need(i ? existing === null : existing === stage.base, '已有标注或源帧发生变化，请缩短范围并重新跟踪');
      const mask = path.join(dir, key + '_mask.png');
      const meta = { mediaId, slot: media.slot, at: frame.at, mode: 'inpaint_mask', maskPath: path.relative(project.root, mask),
        prompt: String(prompt || '').slice(0,600), actor: caller?.actor ?? 'user:web', updated: new Date().toISOString(),
        ...(i === 0 && existing ? { motionVectors: JSON.parse(existing).motionVectors ?? null } : {}) };
      files.set(mask, png);
      files.set(jsonFile, JSON.stringify({ ...meta, strokes: frame.strokes }));
      if (i === 0) files.set(path.join(dir, mediaId + '_meta.json'), JSON.stringify({ ...meta, track }));
    }
    files.set(path.join(dir, mediaId + '_track_' + previewId + '.json'), JSON.stringify(track));
    fs.mkdirSync(dir, { recursive: true });
    // Publish only after all inputs have been checked. Restore the original
    // manual seed and compatibility pointer if any filesystem write fails.
    const tmp = fs.mkdtempSync(path.join(dir, '.tracking-')), changes = [];
    try {
      for (const [dest, data] of files) fs.writeFileSync(path.join(tmp, path.basename(dest)), data);
      for (const dest of files.keys()) {
        const backup = path.join(tmp, path.basename(dest) + '.bak');
        if (fs.existsSync(dest)) fs.renameSync(dest, backup);
        changes.push({dest,backup});
        fs.renameSync(path.join(tmp, path.basename(dest)), dest);
      }
    } catch (error) {
      for (const {dest,backup} of changes.reverse()) {
        if (fs.existsSync(backup)) fs.renameSync(backup, dest);
        else fs.rmSync(dest, {force:true});
      }
      throw error;
    } finally { fs.rmSync(tmp, {recursive:true,force:true}); }
    previews.delete(previewId);
    return { ok:true, track };
  };
}

// A queued job must read the selected revision, even after another tab saves
// a different annotation or re-edits one of the same timestamps.
export function snapshotRepairMask(root, meta) {
  const dir = directory(root), id = randomUUID(), target = path.join(dir, 'jobs', id);
  fs.mkdirSync(target, { recursive:true });
  try {
    const copy = name => {
      const file = path.join(dir, name), dest = path.join(target, name);
      need(fs.existsSync(file), '选中的跟踪帧已缺失，请检查遮罩后重试');
      fs.copyFileSync(file, dest);
      return path.relative(root, dest);
    };
    const snap = { ...meta, repairMaskId:id };
    if (meta.maskPath) snap.maskPath = copy(path.basename(meta.maskPath));
    if (meta.overlayPath) snap.overlayPath = copy(path.basename(meta.overlayPath));
    if (meta.track) {
      snap.track = { ...meta.track, frames:meta.track.frames.map(({at, confidence}) => {
        const key = frameKey(meta.mediaId, at);
        const f = read(path.join(dir, key + '_meta.json'));
        need(f.mediaId === meta.mediaId && f.at === at && f.maskPath, '跟踪区间存在空遮罩，请重新标注该帧');
        return { at, confidence, maskPath:copy(key + '_mask.png') };
      }) };
    }
    fs.writeFileSync(path.join(target, 'meta.json'), JSON.stringify(snap));
    return id;
  } catch (error) { fs.rmSync(target, {recursive:true,force:true}); throw error; }
}

export function readRepairMask(root, mediaId, id) {
  const dir = directory(root);
  if (id == null) {
    try { return read(path.join(dir, mediaId + '_meta.json')); } catch { return null; }
  }
  need(uuid(id), '无效的返修快照');
  const file = path.join(dir, 'jobs', id, 'meta.json');
  need(fs.existsSync(file), '找不到选定的返修快照，请重新派发');
  const snap = read(file);
  need(snap.repairMaskId === id && snap.mediaId === mediaId, '返修快照与所选底片不一致');
  return snap;
}

export function repairMaskTrack(root, mediaId, meta) {
  if (!meta?.track) return null;
  const { id, start, end, frames } = meta.track;
  need(meta.mediaId === mediaId && meta.track.mediaId === mediaId && uuid(id) && frames?.length >= 2 &&
    frames[0].at === start && frames.at(-1).at === end && frames.some(f => f.at === meta.at), '返修区间与底片不一致');
  return { id, start, end, frames:frames.map(({ at, confidence }) => {
    const name = frameKey(mediaId, at) + '_mask.png';
    const file = meta.repairMaskId ? path.join(directory(root), 'jobs', meta.repairMaskId, name) : path.join(directory(root), name);
    need(fs.existsSync(file), '缺少跟踪遮罩，请重新标注后派发');
    return { at, confidence, path:file };
  }) };
}
