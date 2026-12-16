// Inputs shared by planning, continuity references and final composition.
import fs from 'node:fs';
import path from 'node:path';
import { shotSlot } from '../../packages/project/index.js';
import { scoreCandidateMurch } from '../../packages/production/review-kit.js';
import { createPortraitAssetCache, versionMatchesShot } from './shot-refs.js';

// A failed/pending review cannot override a machine block just by providing a
// truthy flag. Use the same evidence requirement as the normal review gate.
const blocked = review => (review?.findings ?? []).some(f => f.level === 'block' &&
  !(typeof review.overrides?.[f.id] === 'string' && review.overrides[f.id].trim().length >= 10));

// Outside a running delivery only the adopted, still applicable take may anchor continuity.
export function continuityTake(project, episode, shot, plan) {
  if (plan?.template === 'delivery' && plan.state === 'running' && plan.spec.episode === episode)
    return cutSlot(project, episode, shot, 'video', plan).selected ?? null;
  const slot = project.media.listSlot(shotSlot(episode, shot.id, 'video'));
  return slot.versions.find(v => v.id === slot.accepted && versionMatchesShot(project, shot, v) !== false) ?? null;
}

export function cutSlot(project, episode, shot, use, plan = null) {
  const slot = project.media.listSlot(shotSlot(episode, shot.id, use));
  if (use === 'video' && plan?.spec.motionComic && slot.versions.some(v => v.inputs?.comicOperation)) {
    // A local derivative is valid only while its source art and voice are current.
    const frame = cutSlot(project, episode, shot, 'first_frame').selected;
    const voice = cutSlot(project, episode, shot, 'voice').selected;
    slot.versions = slot.versions.filter(v => !v.inputs?.comicOperation ||
      (v.inputs.firstFrame === frame?.id && v.inputs.voiceId === (voice?.id ?? null)));
  }
  if (use === 'video' && plan?.spec.sampleRejected?.length) {
    slot.versions = slot.versions.filter(v => !plan.spec.sampleRejected.includes(v.id));
  }
  const getAssets = createPortraitAssetCache(project);
  const adopted = slot.versions.find(v => v.id === slot.accepted && versionMatchesShot(project, shot, v, getAssets) !== false);
  if (adopted) return { selected: adopted, basis: 'accepted' };
  const candidates = slot.versions.filter(v => v.state === 'candidate' && versionMatchesShot(project, shot, v, getAssets) === true).reverse();
  const reviews = project.media.reviewsFor(candidates.map(v => v.id));
  const items = candidates.map(media => {
    const history = reviews.filter(r => r.media === media.id);
    return { media, review: history.at(-1), attempts: history.length };
  });
  const passedItems = items.filter(item => item.review?.outcome === 'pass' && !blocked(item.review));
  // Keep an explicit adoption above all other choices. Among unadopted video
  // takes compare review evidence, using newest first only to break ties.
  if (use === 'video' && passedItems.length > 1) {
    const priority = plan?.spec?.murchPriority ?? project.policy?.('planDefaults')?.murchPriority ?? 'balanced';
    const rank = item => scoreCandidateMurch({ ...item, priority, includeRecency: false });
    passedItems.sort((a, b) => rank(b) - rank(a));
  }
  const passed = passedItems[0];
  if (passed) {
    if (use === 'video' && plan?.spec?.runnerMode === 'manual') {
      return { pendingApproval: passed.media, review: passed.review };
    }
    return { selected: passed.media, basis: passed.review.id };
  }
  const pending = items.find(item => !item.review || item.review.outcome === 'pending');
  return { pending, failed: items.find(item => item.review?.outcome === 'fail')?.review };
}

export function selectBestDegradedCandidate(project, episode, shot, use = 'video', plan = null) {
  const slot = project.media.listSlot(shotSlot(episode, shot.id, use));
  if (use === 'video' && plan?.spec.sampleRejected?.length) {
    slot.versions = slot.versions.filter(v => !plan.spec.sampleRejected.includes(v.id));
  }
  const getAssets = createPortraitAssetCache(project);
  const eligible = slot.versions.filter(v => {
    if (v.state !== 'candidate' || v.submitted) return false;
    if (versionMatchesShot(project, shot, v, getAssets) === false) return false;
    try {
      const full = path.join(project.root, v.file);
      return fs.existsSync(full) && fs.statSync(full).size > 0;
    } catch {
      return false;
    }
  });
  if (!eligible.length) return null;
  const reviews = project.media.reviewsFor(eligible.map(v => v.id));
  const priority = plan?.spec?.murchPriority ?? project.policy?.('planDefaults')?.murchPriority ?? 'balanced';
  const scored = [];
  for (const media of eligible) {
    const rev = reviews.filter(r => r.media === media.id).at(-1) ?? null;
    if (!['pass', 'fail'].includes(rev?.outcome) || blocked(rev)) continue;
    const score = scoreCandidateMurch({ media, review: rev, priority });
    scored.push({ media, review: rev, score });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score || (b.media.number ?? 0) - (a.media.number ?? 0));
  return scored[0];
}

export function cutScopeMatches(project, plan, shots) {
  if (plan.spec.shotIds) return shots.length === plan.spec.shotIds.length && shots.every((shot, i) => shot.id === plan.spec.shotIds[i]);
  const ids = new Set(project.plans.steps(plan.id).map(s => s.key));
  return shots.length > 0 && shots.length === ids.size && shots.every(s => ids.has('shot:' + s.id));
}
