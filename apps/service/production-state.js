// Business state only. No tool names, UI ownership, messages or side effects.
import { activeSlotCandidates } from '../../packages/project/index.js';
import { previzTrigger } from './take-failures.js';

const inFlight = g => ['unknown','submitted','reserved'].includes(g.state);
export const currentTake = slot => slot?.versions?.find(v => v.id === slot.accepted && v.current !== false);
export const currentVideo = shot => Boolean(currentTake(shot.uses?.video));
export const openOrders = shot => Object.values(shot.uses ?? {}).flatMap(s => s.generations ?? []).filter(inFlight);

export function shotStateOf(r) {
  const orders = openOrders(r);
  const needsFrame = r.firstFrameRequired ?? (Boolean(r.shotOptions?.firstFrame) &&
    !(r.firstFramePolicy?.mode === 'independent_only' && r.shot?.first_frame_source === 'previous_tail'));
  const policy = r.previzPolicy ?? { videoMode:'disabled', spatialFailThreshold:2, maxPrevizPerShot:1 };
  const reference = r.preparation && !currentVideo(r) && r.missingReferences?.some(ref => ref.label === '定妆照');
  if (reference) return {kind:'reference',orders};
  if (orders.length) return {kind:'order',orders};
  for (const use of ['video','first_frame']) {
    if (use === 'first_frame' && !needsFrame) continue;
    const slot = r.uses?.[use];
    const candidate = activeSlotCandidates(slot, v => v.current !== false).at(-1);
    if (candidate) {
      const failed = candidate.reviews?.at(-1)?.outcome === 'fail';
      const allowed = use === 'video' ? policy.videoMode !== 'disabled' : r.shotOptions?.previzStill;
      const optionalPreviz = failed && allowed && !r.preparation && r.previz?.kit &&
        !r.previz[use === 'video' ? 'video' : 'still'] &&
        previzTrigger({versions:slot.versions,complex:Boolean(r.complexShot),policy:{...policy,videoMode:'on_failure'}}).triggered;
      return {kind:failed ? 'failed' : 'candidate',use,candidate,optionalPreviz:Boolean(optionalPreviz)};
    }
    if (use === 'video' && currentVideo(r)) return {kind:'accepted',use};
  }
  if (r.preparation) return {kind:'reference',orders};
  const use = needsFrame && !currentTake(r.uses?.first_frame) ? 'first_frame' : 'video';
  const mode = use === 'video' ? policy.videoMode : r.firstFramePolicy?.stillMode ?? (r.shotOptions?.previzStill ? 'on' : 'disabled');
  const wantsPreviz = mode === 'always' || mode === 'on' || (mode === 'complex_shots' && r.complexShot);
  if (wantsPreviz && r.previz?.kit?.blender && !r.previz[use === 'video' ? 'video' : 'still']) return {kind:'previz',use};
  return {kind:'missing',use};
}

export function deliveryStateOf(cut) {
  if (cut.renders?.some(v => v.state === 'running')) return {kind:'rendering'};
  const final = cut.slots?.final?.versions?.findLast(v => v.state === 'candidate' && v.upToDate !== false);
  if (final) return {kind:'candidate',candidate:final};
  if (cut.delivered && cut.delivered.upToDate !== false) return {kind:'delivered'};
  const last = cut.renders?.[0];
  if (['completed','succeeded','done'].includes(last?.state)) {
    const candidate = cut.slots?.[last.mode]?.versions?.find(v => v.id === (last.media?.id ?? last.media));
    if (candidate?.state === 'candidate' && candidate.upToDate !== false) return {kind:'candidate',candidate};
  }
  if (['failed','interrupted'].includes(last?.state) && last.upToDate !== false) return {kind:'interrupted',last};
  return {kind:'unrendered'};
}
