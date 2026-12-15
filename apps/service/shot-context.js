// A director's reading aid. Never append these notes or review evidence to a provider request.
import { appearanceFor, explicitLock, lockFor } from '../../packages/production/characters.js';
import { parseBlocking, planEntries } from '../../packages/production/scene-plan.js';

export function adjacentInScene(left, right) {
  if (!left?.scene || left.scene !== right?.scene || left.seq + 1 !== right.seq) return false;
  const a = left.continuity_state?.timeline?.trim();
  const b = right.continuity_state?.timeline?.trim();
  return !right.continuity_state?.cut_reason?.trim() && !(a && b && a !== b);
}

// Reviews are ordered oldest first. A later pass, withdrawal or recheck replaces the old verdict.
export function priorIssues(versions, reviews, matches) {
  const latest = new Map(reviews.map(r => [r.media, r]));
  const groups = new Map();
  // The accepted cut closes all earlier issues in this slot.
  const lastAccepted = versions.findLastIndex(v => v.state === 'accepted' || v.decision?.verdict === 'accepted');
  for (const v of versions.slice(lastAccepted + 1)) {
    const review = latest.get(v.id);
    if (review?.outcome !== 'fail' || !matches(v)) continue;
    for (const [check, item] of Object.entries(review.checks ?? {})) {
      if (item?.conclusion !== 'fail' || !item.evidence?.trim()) continue;
      const old = groups.get(check);
      const issue = { check, count: (old?.count ?? 0) + 1, take: v.number, evidence: item.evidence.trim() };
      if (old && old.take > v.number) groups.set(check, { ...old, count:issue.count });
      else groups.set(check, issue);
    }
  }
  return [...groups.values()].sort((a,b) => b.count - a.count || b.take - a.take);
}

const filled = value => value != null && value !== '' && (!Array.isArray(value) || value.length > 0);
const clean = obj => Object.fromEntries(Object.entries(obj).filter(([,v]) => filled(v)));
const named = (items, name) => items?.find(item => item.name === name);
const state = item => {
  if (!item) return;
  const { name, ...fields } = item;
  const result = clean(fields);
  if (Object.keys(result).length) return result;
};

// Keep whole entities together. Never truncate an identifier or silently drop a long field.
export function creativeContextFor({ shot, shots, episode, assets, blocking, priorStory, observed, issues = [] }) {
  const result = {};
  const limit = 2600; // UTF-8 bytes, including the truncation marker
  const clip = (text, max = 72) => {
    if (typeof text !== 'string') return;
    const chars = Array.from(text.trim());
    if (chars.length <= max) return chars.join('');
    result.truncated = true;
    return chars.slice(0, max - 1).join('') + '…';
  };
  function add(key, value, list = false) {
    if (!filled(value)) return;
    const next = list ? [...(result[key] ?? []), value] : value;
    if (Buffer.byteLength(JSON.stringify({ ...result, [key]:next, truncated:true })) <= limit)
      result[key] = next;
    else result.truncated = true;
  }
  const fields = obj => clean(Object.fromEntries(Object.entries(obj ?? {}).map(([k,v]) => [k,clip(v,36)])));
  const c = shot.continuity_state;
  const scenes = parseBlocking(blocking);
  const entry = scenes.length ? planEntries(scenes,shots)[shots.findIndex(s => s.seq === shot.seq)] : null;
  const previous = shots.find(s => s.seq === shot.seq - 1);
  const next = shots.find(s => s.seq === shot.seq + 1);
  const cast = new Set(shot.characters ?? []);
  const props = new Set(shot.prop_refs ?? []);
  for (const frame of [c?.before, c?.after]) {
    for (const p of frame?.props ?? []) props.add(p.name);
  }
  const library = new Map(assets.map(a => [a.name,a]));
  add('scene', shot.scene);
  add('view', shot.scene_view);
  add('timeline', clip(c?.timeline));
  add('cutReason', clip(c?.cut_reason));
  add('action', clip(shot.action, 100));
  add('business', clip(shot.business));
  if (adjacentInScene(previous,shot) && !observed && previous.end_state?.trim())
    add('previousPlannedEnd', { seq:previous.seq, text:clip(previous.end_state,120) });
  if (adjacentInScene(shot,next)) {
    const opening = next.image_prompt?.trim() || next.action?.trim();
    if (opening) add('nextPlanned', { seq:next.seq, [next.image_prompt?.trim() ? 'opening' : 'action']:clip(opening) });
  }
  for (const issue of issues.slice(0,2)) add('priorIssues', { ...issue, evidence:clip(issue.evidence,80) },true);
  if (issues.length > 2) result.truncated = true;
  const location = library.get(shot.scene);
  add('layout', clip(entry?.layout || (location?.type === 'scene' ? location.description : null),90));
  add('sceneProps', clip(entry?.props));
  function movement(group,name) {
    const start = state(named(c?.before?.[group],name));
    const end = state(named(c?.after?.[group],name));
    const changed = Object.entries(end ?? {}).filter(([k,v]) => v !== start?.[k]);
    return { ...(start && {start:fields(start)}), ...(changed.length && {end:fields(Object.fromEntries(changed))}) };
  }
  for (const name of cast) {
    const asset = library.get(name);
    const person = named(entry?.characters,name);
    const look = asset?.type === 'character' ? asset : null;
    const costume = look && lockFor(look.costume && !explicitLock(look)
      ? { ...look, description:'锁定词：' + look.costume.replace(/\s*\n\s*/g,'；') } : look, episode);
    const start = person && fields({position:person.start, facing:person.facing, hands:person.hands, support:person.support});
    const item = clean({ name, costume:clip(costume), ...movement('characters',name),
      sceneStart:start, sceneChanges:clip(person?.changes),
      appearance:look && !costume ? clip(appearanceFor(look,episode),44) : undefined });
    if (Object.keys(item).length > 1) add('cast',item,true);
  }
  for (const name of props) {
    const asset = library.get(name);
    add('props',clean({name, ...movement('props',name),
      description:asset?.type === 'prop' ? clip(asset.description,48) : undefined}),true);
  }
  for (const change of c?.changes ?? []) {
    if (cast.has(change.entity) || props.has(change.entity))
      add('changes',{...change,reason:clip(change.reason,48)},true);
  }
  for (const person of entry?.characters ?? []) {
    if (!cast.has(person.name)) add('offscreen',clean({name:person.name,sceneStart:clip(person.start,36)}),true);
  }
  for (const person of priorStory?.characters ?? []) {
    if (!cast.has(person.name)) continue;
    const facts = list => list?.slice(0,2).map(f => clip(f,36)).filter(Boolean);
    if (person.knows?.length > 2 || person.unaware?.length > 2) result.truncated = true;
    add('previousEpisode',clean({name:person.name,goal:clip(person.goal,48),
      knows:facts(person.knows),unaware:facts(person.unaware)}),true);
  }
  return Object.keys(result).length ? result : undefined;
}
