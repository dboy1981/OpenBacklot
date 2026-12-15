// Observations are evidence, never approval. Only a full, uncropped shot can
// contribute continuity or usable footage. Ranges use seconds on the source.
const note = (value, max = 180) => typeof value === 'string' ? Array.from(value.trim()).slice(0,max).join('') : '';

export function shotObservation(raw, packet, modalities, verdict) {
  const { coverage, currentExcerpt, decomposed, continuityAnchor } = packet;
  if (!packet.shotVideo || coverage?.crop || coverage?.window || coverage?.start !== 0 ||
      currentExcerpt?.mime !== 'video/mp4' || !modalities.includes('visual') ||
      !['pass','fail','resolved','persists','neighboring_regression'].includes(verdict)) return null;
  const duration = currentExcerpt.plan.span;
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const frames = decomposed?.frames;
  const headSeen = !decomposed || frames?.[0]?.time === 0;
  const tailSeen = !decomposed || frames?.at(-1)?.time >= duration - .1;
  const visual = {};
  const put = (key, value) => { const text = note(value); if (text) visual[key] = text; };
  if (headSeen) put('openingState',raw.openingState);
  if (tailSeen) put('tailState',raw.tailState);
  put('observedAction',raw.observedAction);
  if (['fail','persists','neighboring_regression'].includes(verdict)) put('minimalDelta',raw.minimalDelta);
  if (continuityAnchor && headSeen && ['match','mismatch','uncertain'].includes(raw.continuity?.verdict)
      && note(raw.continuity.evidence)) {
    visual.continuity = { previousMediaId:continuityAnchor.mediaId, verdict:raw.continuity.verdict, evidence:note(raw.continuity.evidence) };
  }
  // Still frames cannot certify motion between samples. Do not infer good
  // footage by subtracting failure windows from the duration.
  const valid = (a,b) => Number.isFinite(a) && Number.isFinite(b) && a >= 0 && a < b && b <= duration;
  const defects = (Array.isArray(raw.evidence) ? raw.evidence : [])
    .filter(e => e?.severity === 'fail' || e?.severity === 'warn').map(e => e.excerptRange);
  if (!decomposed && Array.isArray(raw.highlights) && defects.every(r => Array.isArray(r) && valid(r[0],r[1]))) {
    const marks = [];
    for (const r of raw.highlights.slice(0,16)) {
      if (!valid(r?.start,r?.end) || !note(r.evidence) || defects.some(([a,b]) => r.start < b && a < r.end) ||
          marks.some(m => r.start < m.end && m.start < r.end)) continue;
      marks.push({start:r.start,end:r.end,evidence:note(r.evidence,120)});
      if (marks.length === 6) break;
    }
    if (marks.length) visual.highlights = marks.sort((a,b) => a.start - b.start);
  }
  return Object.keys(visual).length ? visual : null;
}
