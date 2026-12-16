import fs from 'node:fs';
import path from 'node:path';
import { contentTarget, shotSlot } from '../../packages/project/index.js';
import { comicRoutes, comicChecks } from '../../packages/production/motion-comic.js';
import { cutSlot } from './cut-selection.js';

export function comicSources(project, plan, shots) {
  return shots.map(shot => {
    const pick = use => cutSlot(project, plan.spec.episode, shot, use, plan);
    const video = pick('video');
    const frame = pick('first_frame').selected;
    const voice = pick('voice').selected;
    const rejected = frame && project.media.listSlot(shotSlot(plan.spec.episode, shot.id, 'video')).versions.some(v =>
      v.inputs?.comicOperation && v.inputs.firstFrame === frame.id && v.inputs.voiceId === (voice?.id ?? null)
      && (v.state === 'rejected' || plan.spec.sampleRejected?.includes(v.id)));
    return { video: video.selected, failed: Boolean(video.failed || rejected), frame, voice };
  });
}

// Finishing a new take must not invalidate the preview that authorized that take.
// A replaced drawing, voice, or previously reused video does invalidate it.
export function currentComicPreview(media, plan, shots, sources) {
  const inputs = media.inputs;
  const refs = inputs?.motionComic?.refs;
  return inputs?.planId === plan.id && inputs.storyboardRevision === plan.spec.boardRevision
    && inputs.motionComic?.assetsRevisionId === (plan.spec.assetsRevisionId ?? null)
    && Array.isArray(refs) && refs.length === shots.length && refs.every((ref, i) => {
      const src = sources[i];
      return ref.id === shots[i].id && ref.voice === (src.voice?.id ?? null)
        && (ref.video ? ref.video === src.video?.id : ref.frame === (src.frame?.id ?? null));
    });
}

export function comicReport(project, shots, sources, preview) {
  const directorId = project.view(contentTarget('director')).accepted;
  const director = directorId ? JSON.parse(project.read(directorId).bytes.toString()) : null;
  const routes = comicRoutes(shots, sources, director);
  const checks = preview?.inputs.motionComic.checks ?? comicChecks(shots, sources);
  const timing = preview?.inputs.motionComic.timing ?? [];
  const sheets = preview?.inputs.motionComic.sheets;
  const digest = preview?.inputs.manifestDigest;
  const pages = (sheets?.pages ?? []).map(({ page, seqs }) => {
    const file = /^[a-f0-9]+$/.test(digest) && Number.isSafeInteger(page)
      ? path.join(project.root, '.openbacklot/cache/render', 'comic-' + digest + '-' + page + '.jpg') : null;
    return { page, seqs, ...(file && fs.existsSync(file) ? { path: file } : { unavailable: true }) };
  });
  return { ...(sheets && { sheets: { ...sheets, pages } }), previewId: preview?.id ?? null, routes, checks, timing,
    estimatedVideoCalls: routes.filter(r => ['video', 'hero'].includes(r.route)).length };
}
