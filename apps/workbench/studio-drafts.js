import { msg } from './i18n.js';
// Undo stacks live in this dialog. Only the current snapshot is persisted per browser.
export function studioDraftKey(project, episode, shot, area, media = '', frame = '') {
  return 'ob.studio.v1:' + JSON.stringify([project, episode, shot, area, media, frame]);
}

export function createDraftBook(getStorage = () => globalThis.localStorage) {
  const entries = new Map();
  function open(key, initial) {
    if (entries.has(key)) return entries.get(key);
    const base = JSON.stringify(initial);
    let data = base;
    try {
      const value = JSON.parse(getStorage().getItem(key));
      if (value?.data && typeof value.data === 'object' && !Array.isArray(value.data))
        data = JSON.stringify({ ...initial, ...value.data });
    } catch { /* A blocked browser store must not prevent editing. */ }
    const entry = { key, base, stack: data === base ? [base] : [base, data], index: Number(data !== base), failed: false };
    entries.set(key, entry);
    return entry;
  }
  function write(entry) {
    const data = entry.stack[entry.index];
    try {
      if (data === entry.base) getStorage().removeItem(entry.key);
      else getStorage().setItem(entry.key, JSON.stringify({ data: JSON.parse(data), savedAt: Date.now() }));
      entry.failed = false;
    } catch { entry.failed = true; }
    return !entry.failed;
  }
  function record(entry, data, merge = false) {
    const snapshot = JSON.stringify(data);
    if (snapshot === entry.stack[entry.index]) return !entry.failed;
    entry.stack.splice(entry.index + 1);
    if (merge && entry.index > 0) entry.stack[entry.index] = snapshot;
    else entry.stack.push(snapshot);
    if (entry.stack.length > 40) entry.stack.shift();
    entry.index = entry.stack.length - 1;
    return write(entry);
  }
  const read = entry => JSON.parse(entry.stack[entry.index]);
  function move(entry, delta) {
    const next = entry.index + delta;
    if (next < 0 || next >= entry.stack.length) return null;
    entry.index = next;
    write(entry);
    return read(entry);
  }
  function retry() {
    for (const e of entries.values()) if (e.failed) write(e);
    return !failed();
  }
  const failed = () => [...entries.values()].some(e => e.failed);
  function frames(prefix) {
    const keys = new Set(entries.keys());
    try {
      const storage = getStorage();
      for (let i = 0; i < storage.length; i++) keys.add(storage.key(i));
    } catch { /* Still show this session's annotations. */ }
    const out = [];
    for (const key of keys) {
      if (!key?.startsWith(prefix)) continue;
      try {
        const data = entries.has(key) ? read(entries.get(key)) : JSON.parse(getStorage().getItem(key))?.data;
        if (data?.strokes?.length) out.push(data.at);
      } catch {}
    }
    return out.filter(Number.isFinite).sort((a, b) => a - b);
  }
  return { open, read, record, move, retry, failed, frames, write };
}

export function editRequest(draft, ending) {
  if (draft.spliceEnabled && (!ending || ending.id !== draft.spliceEndingMediaId))
    throw new Error(msg('选中的后段素材已不可用，请重新选择拼镜版本'));
  const ops = {};
  if (draft.spliceEnabled) ops.spliceTakes = {
    endingMediaId: ending.id, cutSeconds: draft.spliceCutSeconds,
    endingStart: draft.spliceEndingStart, audioMode: 'follow_video'
  };
  if (draft.headCut > 0.005) ops.headCut = draft.headCut;
  if (draft.tailCut > 0.005) ops.tailCut = draft.tailCut;
  if (draft.cutRanges.length) ops.cutRanges = structuredClone(draft.cutRanges);
  if (Math.abs(draft.speed - 1) > 0.005) ops.speed = draft.speed;
  if (draft.zoomEnd > 1.005) Object.assign(ops, { zoomStart: 1, zoomEnd: draft.zoomEnd });
  if (draft.sharpen > 0.005) ops.sharpen = draft.sharpen;
  if (draft.colorAnchor) ops.colorAnchor = true;
  return ops;
}

export function frameStep(time, dir, fps) {
  const rate = Number(fps) > 0 ? Number(fps) : 24;
  return Math.max(0, (Math.round(time * rate) + dir) / rate);
}
