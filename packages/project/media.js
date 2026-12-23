// Media versions (first frames, takes, voice tracks, portraits) and the generation records that produce them.
// Files live in the work folder as ordinary files; the project database links slot, version number, digest and inputs.
// A slot holds the versions of one thing (e.g. shot k3f9a2's video). One version per slot is accepted, by the user only.
// The same bytes in the same slot are one version: an interrupted hand-back that is retried never registers twice.
import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import fs from 'node:fs';
import path from 'node:path';

export const mediaSchema = `
  CREATE TABLE media(id TEXT PRIMARY KEY, slot TEXT NOT NULL, kind TEXT NOT NULL, file TEXT NOT NULL, digest TEXT NOT NULL,
    size INTEGER NOT NULL, mime TEXT, ext TEXT, number INTEGER NOT NULL, source TEXT NOT NULL, actor TEXT, generation TEXT,
    inputs TEXT, origin TEXT, created TEXT NOT NULL, usable_ranges TEXT, UNIQUE(slot, digest));
  CREATE TABLE media_accepted(slot TEXT PRIMARY KEY, media TEXT NOT NULL REFERENCES media(id));
  CREATE TABLE media_decisions(seq INTEGER PRIMARY KEY AUTOINCREMENT, slot TEXT NOT NULL, media TEXT NOT NULL REFERENCES media(id),
    verdict TEXT NOT NULL, note TEXT, actor TEXT, created TEXT NOT NULL);
  CREATE TABLE generations(id TEXT PRIMARY KEY, slot TEXT NOT NULL, capability TEXT NOT NULL, state TEXT NOT NULL,
    autonomous INTEGER NOT NULL, route TEXT, once INTEGER NOT NULL DEFAULT 0, inputs TEXT, job_id TEXT, reported_model TEXT,
    media TEXT REFERENCES media(id), reason TEXT, retryable INTEGER, actor TEXT, created TEXT NOT NULL, updated TEXT NOT NULL);
  CREATE TABLE slot_grants(seq INTEGER PRIMARY KEY AUTOINCREMENT, slot TEXT NOT NULL, extra INTEGER NOT NULL, note TEXT, actor TEXT, created TEXT NOT NULL);
  CREATE TABLE notes(id TEXT PRIMARY KEY, media TEXT NOT NULL REFERENCES media(id), start REAL, end REAL, at REAL, text TEXT NOT NULL,
    strokes TEXT, overlay_file TEXT, actor TEXT, created TEXT NOT NULL, resolved TEXT);
  CREATE TABLE media_ops(id TEXT PRIMARY KEY, request TEXT NOT NULL, result TEXT NOT NULL, created TEXT NOT NULL);
`;
// Phase 3: machine measurements by content digest, review records, and render jobs (resumable after a restart).
export const reviewSchema = `
  CREATE TABLE measurements(digest TEXT NOT NULL, kit TEXT NOT NULL, report TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY(digest, kit));
  CREATE TABLE media_reviews(id TEXT PRIMARY KEY, media TEXT NOT NULL REFERENCES media(id), reviewer TEXT, method TEXT, checks TEXT NOT NULL,
    overrides TEXT, findings TEXT, outcome TEXT NOT NULL, reasons TEXT, note TEXT, created TEXT NOT NULL);
  CREATE TABLE renders(id TEXT PRIMARY KEY, episode INTEGER NOT NULL, mode TEXT NOT NULL, manifest TEXT NOT NULL, digest TEXT NOT NULL,
    state TEXT NOT NULL, step TEXT, progress TEXT, error TEXT, media TEXT, actor TEXT, created TEXT NOT NULL, updated TEXT NOT NULL);
`;

// Reference films are studied for their editing only. The registry keeps the observation, never the film,
// and its digests (film and sampled frames) are refused wherever media enters the work.
export const referenceSchema = `CREATE TABLE IF NOT EXISTS reference_films(
  digest TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, record TEXT NOT NULL, frames TEXT NOT NULL,
  actor TEXT, created TEXT NOT NULL, updated TEXT NOT NULL)`;
export const REFERENCE_ONLY = '这条已登记为仅供分析的参考片，不能作为素材入片。确实要直接剪它时，先取消参考登记。';

// Slots: shot/E001/<shotId>/<first_frame|video|voice>, asset/<name>/<portrait|sheet|voice_sample>
// sheet: a character's multi-view (front, three-quarter, side, back, full body), drawn from the accepted portrait.
export const SHOT_SLOTS = { first_frame: 'image', last_frame: 'image', video: 'video', voice: 'audio', previz_still: 'image', previz_video: 'video', motion_overlay: 'video' };
export const ASSET_SLOTS = { portrait: 'image', sheet: 'image', voice_sample: 'audio' };
// episode/E001/<preview|trial|final>: rendered cuts of a whole episode.
export const EPISODE_SLOTS = { preview: 'video', trial: 'video', final: 'video' };
const SHOT_ID = /^[a-z][0-9a-z]{2,15}$/;
const pad = (n, w = 3) => String(n).padStart(w, '0');

export function shotSlot(episode, shotId, use) {
  if (!Number.isSafeInteger(episode) || episode < 1) throw Error('集数必须是正整数');
  if (!SHOT_ID.test(String(shotId))) throw Error('镜头编号无效：' + shotId);
  if (!Object.hasOwn(SHOT_SLOTS, use)) throw Error('镜头素材用途须为 ' + Object.keys(SHOT_SLOTS).join(' / '));
  return `shot/E${pad(episode)}/${shotId}/${use}`;
}
export function assetSlot(name, use) {
  if (typeof name !== 'string' || !name.trim() || name.length > 60 || /[<>:"/\\|?*\x00-\x1f]/u.test(name) || /^\.|[. ]$/.test(name)) throw Error('设定名称不能用作文件夹：' + name);
  if (!Object.hasOwn(ASSET_SLOTS, use)) throw Error('设定素材用途须为 ' + Object.keys(ASSET_SLOTS).join(' / '));
  return `asset/${name}/${use}`;
}
export function episodeSlot(episode, use) {
  if (!Number.isSafeInteger(episode) || episode < 1) throw Error('集数必须是正整数');
  if (!Object.hasOwn(EPISODE_SLOTS, use)) throw Error('成片用途须为 preview / trial / final');
  return `episode/E${pad(episode)}/${use}`;
}
export function parseSlot(slot) {
  let m = /^episode\/E(\d{3,})\/(preview|trial|final)$/.exec(slot);
  if (m) return { scope: 'episode', episode: Number(m[1]), use: m[2], kind: 'video' };
  m = /^shot\/E(\d{3,})\/([^/]+)\/([a-z_]+)$/.exec(slot);
  if (m) return { scope: 'shot', episode: Number(m[1]), shotId: m[2], use: m[3], kind: SHOT_SLOTS[m[3]] };
  m = /^asset\/(.+)\/([a-z_]+)$/u.exec(slot);
  if (m) return { scope: 'asset', name: m[1], use: m[2], kind: ASSET_SLOTS[m[2]] };
  return null;
}
// Where each version is written, readable for someone opening the folder.
export function shotFolder(episode, shotId) { return `03-分集/E${pad(episode)}/镜头/${shotId}`; }

/**
 * 返回槽位中尚未被已采纳版本取代的待审候选。
 * 已采纳较新版本后，旧的未采纳（含曾失败）候选不再视作待审。
 */
export function activeSlotCandidates(slot, extraFilter = () => true) {
  const versions = slot?.versions ?? [];
  const acceptedIdx = slot?.accepted ? versions.findIndex(v => v.id === slot.accepted) : -1;
  const accepted = acceptedIdx >= 0 ? versions[acceptedIdx] : null;
  const acceptedAt = accepted?.decision?.created ?? null;
  return versions.filter((v, idx) => {
    if (v.state !== 'candidate' || !extraFilter(v)) return false;
    if (!accepted) return true;
    if (acceptedAt && v.created && v.created !== acceptedAt) return v.created > acceptedAt;
    return idx > acceptedIdx;
  });
}
function mediaFile(slot, number, ext, title = '作品') {
  const s = parseSlot(slot);
  if (s.scope === 'episode') {
    const ep = `E${pad(s.episode)}`;
    if (s.use === 'final') return `04-交付/${ep}/${title.replace(/[<>:"/\\|?*\x00-\x1f]/gu, '_')}-${ep}-v${pad(number)}.${ext}`;
    return `03-分集/${ep}/剪辑/${s.use === 'preview' ? '预览' : '试剪'}-v${pad(number)}.${ext}`;
  }
  if (s.scope === 'shot') {
    const dir = shotFolder(s.episode, s.shotId);
    if (s.use.startsWith('previz_')) return `${dir}/白模/${s.use === 'previz_still' ? '构图' : '预演'}-v${pad(number)}.${ext}`;
    if (s.use === 'video') return `${dir}/原片/take-${pad(number)}.${ext}`;
    if (s.use === 'motion_overlay') return `${dir}/动效层/overlay-v${pad(number)}.${ext}`;
    if (s.use === 'first_frame') return `${dir}/首帧/frame-${pad(number)}.${ext}`;
    if (s.use === 'last_frame') return `${dir}/尾帧/last-frame-${pad(number)}.${ext}`;
    return `${dir}/配音/对白-v${pad(number)}.${ext}`;
  }
  return `02-设定库/素材/${s.name}/${{ portrait: '定妆', sheet: '多视图', voice_sample: '声音' }[s.use]}-v${pad(number)}.${ext}`;
}

export function createMediaStore({ db, root, transaction, emit, hash, within, ProjectError, now, title = '作品' }) {
  const stamp = () => new Date(now()).toISOString();
  const conflict = (message, details) => new ProjectError('CONFLICT', message, details);
  const media = id => db.prepare('SELECT * FROM media WHERE id=?').get(id);
  const generation = id => db.prepare('SELECT * FROM generations WHERE id=?').get(id);

  db.exec(referenceSchema);
  const referenceShape = r => r && ({ digest: r.digest, id: r.digest.slice(0, 16), name: r.name, kind: r.kind,
    record: JSON.parse(r.record), frames: JSON.parse(r.frames), actor: r.actor, created: r.created, updated: r.updated });
  const referenceFilms = () => db.prepare('SELECT * FROM reference_films ORDER BY created, rowid').all().map(referenceShape);
  const referenceFilm = key => referenceShape(db.prepare('SELECT * FROM reference_films WHERE digest=? OR substr(digest,1,16)=?').get(key, key)) ?? null;
  // A sampled frame is still the reference film's picture.
  const referenceOwner = digest => referenceFilms().find(f => f.digest === digest || f.frames.some(x => x.digest === digest)) ?? null;
  function saveReferenceFilm({ digest, name, kind, record, frames = [], actor = null }) {
    const at = stamp();
    db.prepare(`INSERT INTO reference_films VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(digest) DO UPDATE SET name=excluded.name, kind=excluded.kind, record=excluded.record, frames=excluded.frames, updated=excluded.updated`)
      .run(digest, name, kind, JSON.stringify(record), JSON.stringify(frames), actor, at, at);
    return referenceFilm(digest);
  }
  const releaseReferenceFilm = digest => db.prepare('DELETE FROM reference_films WHERE digest=?').run(digest).changes > 0;

  // Idempotent operation: the same ID and request return the first result; a different request is refused.
  function once(operationId, kind, request, work, replay = null) {
    if (operationId == null) return work();
    if (typeof operationId !== 'string' || !/^[\w.:-]{1,200}$/.test(operationId)) throw new ProjectError('INVALID', '操作编号须为 1–200 位字母、数字或 ._:-');
    const digest = hash(JSON.stringify([kind, request]));
    const prior = db.prepare('SELECT * FROM media_ops WHERE id=?').get(operationId);
    if (prior) {
      if (prior.request !== digest) throw new ProjectError('OPERATION_REUSED', '同一操作编号已用于不同请求');
      const saved = JSON.parse(prior.result);
      return replay ? replay(saved) : saved;
    }
    const out = work();
    db.prepare('INSERT INTO media_ops VALUES (?,?,?,?)').run(operationId, digest, JSON.stringify(out), stamp());
    return out;
  }

  function slotState(slot) {
    const accepted = db.prepare('SELECT media FROM media_accepted WHERE slot=?').get(slot)?.media ?? null;
    const decisions = db.prepare('SELECT * FROM media_decisions WHERE slot=? ORDER BY seq').all(slot);
    const last = new Map(), everAccepted = new Set();
    for (const d of decisions) { last.set(d.media, d); if (d.verdict === 'accepted') everAccepted.add(d.media); }
    const stateOf = row => {
      if (row.id === accepted) return 'accepted';
      const d = last.get(row.id);
      if (d?.verdict === 'rejected') return 'rejected';
      if (everAccepted.has(row.id)) return 'superseded';
      return 'candidate';
    };
    return { accepted, stateOf, last };
  }
  const submitted = id => Boolean(db.prepare("SELECT 1 FROM events WHERE type='media-review-submitted' AND revision=? LIMIT 1").get(id));
  function submitReview(id, actor) {
    return transaction(db, () => {
      const item = getMedia(id);
      if (item.state !== 'candidate') throw conflict('素材状态已变化，请重新读取这一版');
      if (!submitted(id)) emit('media-review-submitted', item.slot, id, actor);
    });
  }
  const shape = (row, state) => {
    const d = state.last.get(row.id);
    return { id: row.id, slot: row.slot, kind: row.kind, number: row.number, file: row.file, digest: row.digest, size: row.size, mime: row.mime,
      submitted: submitted(row.id), source: row.source, actor: row.actor, generation: row.generation, inputs: row.inputs ? JSON.parse(row.inputs) : null,
      origin: row.origin, created: row.created, state: state.stateOf(row),
      usableRanges: row.usable_ranges ? JSON.parse(row.usable_ranges) : [],
      decision: d ? { verdict: d.verdict, note: d.note, actor: d.actor, created: d.created } : null };
  };

  function validateMedia(slot, { kind, ext }) {
    const s = parseSlot(slot);
    if (!s) throw new ProjectError('INVALID', '素材位置无效：' + slot);
    if (kind !== s.kind) throw new ProjectError('INVALID', `这个位置只接受${{ image: '图片', video: '视频', audio: '音频' }[s.kind]}，收到的是${{ image: '图片', video: '视频', audio: '音频' }[kind] ?? '无法识别的文件'}`);
    if (!/^[a-z0-9]{2,5}$/.test(ext)) throw new ProjectError('INVALID', '文件扩展名无效');
  }

  function addMedia(slot, bytes, options = {}) {
    validateMedia(slot, options);
    return registerMedia(slot, { bytes, size: bytes.length, digest: hash(bytes) }, options);
  }

  // For completed, trusted local renders only. Copy and hash the same chunks before acquiring
  // the SQLite write lock. Never hard-link the original, which its owner may edit or remove later.
  async function addMediaFile(slot, absoluteFile, options = {}) {
    validateMedia(slot, options);
    const { signal } = options;
    signal?.throwIfAborted();
    if (typeof absoluteFile !== 'string' || !path.isAbsolute(absoluteFile)) throw new ProjectError('INVALID', '渲染文件须为绝对路径');
    const info = fs.lstatSync(absoluteFile);
    if (!info.isFile() || !info.size) throw new ProjectError('INVALID', '渲染结果须为非空普通文件');
    const staged = within(root, '.openbacklot/staging/' + randomUUID());
    const sha = createHash('sha256');
    let size = 0;
    try {
      await pipeline(fs.createReadStream(absoluteFile, { highWaterMark: 1024 * 1024 }), async function* (chunks) {
        for await (const chunk of chunks) {
          sha.update(chunk);
          size += chunk.length;
          yield chunk;
        }
      }, fs.createWriteStream(staged, { flags: 'wx', flush: true }), { signal });
      signal?.throwIfAborted();
      const after = fs.lstatSync(absoluteFile);
      if (size !== info.size || after.size !== info.size || after.ino !== info.ino || after.mtimeMs !== info.mtimeMs) {
        throw conflict('渲染文件在入库时被修改，请重新导出');
      }
      return registerMedia(slot, { staged, digest: sha.digest('hex'), size }, options);
    } finally { fs.rmSync(staged, { force: true }); }
  }

  // The byte and file APIs share operation replay, digest de-duplication and version allocation.
  function registerMedia(slot, { bytes, digest, size, staged }, { kind, ext, mime, source = 'agent', actor = null, generation: genId = null, inputs = null, origin = null, tokenReceipt, operationId, sidecar = null }) {
    if (referenceOwner(digest)) throw new ProjectError('FORBIDDEN', REFERENCE_ONLY);
    const published = [];
    function publish(tmp, target) {
      const occupied = () => conflict('作品目录里已有同名文件，未覆盖：' + path.relative(root, target));
      if (staged) {
        // The project-local staging file and its destination share a volume. A link publishes
        // all bytes at once and fails if a competing writer already claimed the filename.
        try { fs.linkSync(tmp, target); }
        catch (error) {
          if (error.code === 'EEXIST') throw occupied();
          throw error;
        }
      } else {
        // Preserve the existing byte API's rename path on volumes without hard link support.
        if (fs.existsSync(target)) throw occupied();
        fs.renameSync(tmp, target);
      }
      published.push(target);
    }
    const attach = () => {
      if (tokenReceipt !== undefined) {
        const g = generation(genId ?? null);
        if (!g) throw new ProjectError('INVALID', '用量回执须绑定生成记录');
        saveTokenReceipt(g, tokenReceipt);
      }
      const existing = db.prepare('SELECT * FROM media WHERE slot=? AND digest=?').get(slot, digest);
      if (existing) {
        if (genId) linkGeneration(genId, existing.id);
        return { id: existing.id, duplicate: true };
      }
      const number = (db.prepare('SELECT MAX(number) AS n FROM media WHERE slot=?').get(slot).n ?? 0) + 1;
      const file = mediaFile(slot, number, ext, title);
      const target = within(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (sidecar) {
        if (!/^[a-z0-9]{2,5}$/.test(sidecar.ext) || sidecar.ext === ext) throw new ProjectError('INVALID', '附属文件扩展名无效');
        const side = within(root, file.replace(/\.[^.]+$/, '.' + sidecar.ext));
        const tmpSide = within(root, '.openbacklot/staging/' + randomUUID());
        try {
          fs.writeFileSync(tmpSide, sidecar.bytes, { flag: 'wx', flush: true });
          publish(tmpSide, side);
        } finally { fs.rmSync(tmpSide, { force: true }); }
      }
      if (staged) publish(staged, target);
      else {
        const tmp = within(root, '.openbacklot/staging/' + randomUUID());
        try {
          fs.writeFileSync(tmp, bytes, { flag: 'wx', flush: true });
          publish(tmp, target);
        } finally { fs.rmSync(tmp, { force: true }); }
      }
      const id = randomUUID();
      db.prepare('INSERT INTO media(id,slot,kind,file,digest,size,mime,ext,number,source,actor,generation,inputs,origin,created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, slot, kind, file, digest, size, mime ?? null, ext,
        number, source, actor, genId, inputs ? JSON.stringify(inputs) : null, origin, stamp());
      if (genId) linkGeneration(genId, id);
      emit('media-candidate', slot, id, actor);
      return { id, duplicate: false };
    };
    let result;
    try {
      result = transaction(db, () => once(operationId, 'attach', [slot, digest, genId, ...(tokenReceipt === undefined ? [] : [tokenReceipt])], attach));
    } catch (error) {
      for (const file of published.reverse()) fs.rmSync(file, { force: true });
      throw error;
    }
    return { ...getMedia(result.id), duplicate: result.duplicate };
  }

  function linkGeneration(genId, mediaId) {
    const g = generation(genId);
    if (!g) throw new ProjectError('NOT_FOUND', '找不到这条生成记录');
    const m = media(mediaId);
    if (g.slot !== m.slot) throw conflict('生成记录属于另一个素材位置', { generation: g.slot, media: m.slot });
    if (g.media && g.media !== mediaId) throw conflict('这条生成记录已登记过另一份结果', { media: g.media });
    if (g.state === 'released') throw conflict('这条生成记录已撤销');
    db.prepare("UPDATE generations SET state='succeeded', media=?, updated=? WHERE id=?").run(mediaId, stamp(), genId);
    if (!m.generation) db.prepare('UPDATE media SET generation=? WHERE id=?').run(genId, mediaId);
  }

  function getMedia(id) {
    const row = media(id);
    if (!row) throw new ProjectError('NOT_FOUND', '找不到这个素材版本');
    return shape(row, slotState(row.slot));
  }
  function listSlot(slot) {
    const state = slotState(slot);
    return { slot, accepted: state.accepted, versions: db.prepare('SELECT * FROM media WHERE slot=? ORDER BY number').all(slot).map(r => shape(r, state)) };
  }
  function listSlots(prefix) {
    const slots = db.prepare('SELECT DISTINCT slot FROM media WHERE slot LIKE ? UNION SELECT DISTINCT slot FROM generations WHERE slot LIKE ?').all(prefix + '%', prefix + '%').map(r => r.slot);
    return slots.map(listSlot);
  }
  function mediaPath(id) {
    const row = media(id);
    if (!row) throw new ProjectError('NOT_FOUND', '找不到这个素材版本');
    return within(root, row.file);
  }

  // The user decides. Approve a candidate or a superseded version (restore); clear an accepted version; reject a candidate or accepted version; reopen a rejected one.
  function decide(id, verdict, { note = null, actor = null, operationId, expectedCurrent } = {}) {
    return transaction(db, () => once(operationId, 'media-' + verdict, [id, note], () => {
      const row = media(id);
      if (!row) throw new ProjectError('NOT_FOUND', '找不到这个素材版本');
      const state = slotState(row.slot);
      const s = state.stateOf(row);
      if (verdict === 'accepted') {
        if (s === 'accepted') return { id };
        if (expectedCurrent !== undefined && state.accepted !== expectedCurrent) throw conflict('这个位置已采纳了另一版，请刷新后再决定', { current: state.accepted });
        if (s === 'rejected') throw conflict('这一版已退回，先“恢复”再采纳', { state: s });
        db.prepare('INSERT OR REPLACE INTO media_accepted VALUES (?,?)').run(row.slot, id);
      } else if (verdict === 'cleared') {
        if (expectedCurrent !== undefined && state.accepted !== expectedCurrent) throw conflict('这个位置已采纳了另一版，请刷新后再决定', { current: state.accepted });
        if (s !== 'accepted') {
          if (state.accepted === null && state.last.get(id)?.verdict === 'cleared') return { id };
          throw conflict('只有当前已采纳的版本可以取消采纳', { state: s });
        }
        db.prepare('DELETE FROM media_accepted WHERE slot=? AND media=?').run(row.slot, id);
      } else if (verdict === 'rejected') {
        if (s === 'rejected') return { id };
        if (expectedCurrent !== undefined && state.accepted !== expectedCurrent) throw conflict('这个位置已采纳了另一版，请刷新后再决定', { current: state.accepted });
        if (!['candidate', 'accepted'].includes(s)) throw conflict('只能退回待审或已采纳的版本', { state: s });
        if (s === 'accepted') db.prepare('DELETE FROM media_accepted WHERE slot=? AND media=?').run(row.slot, id);
      } else if (verdict === 'reopened') {
        if (s !== 'rejected') throw conflict('只有已退回的版本可以恢复', { state: s });
      } else throw Error('unknown verdict');
      db.prepare('INSERT INTO media_decisions(slot,media,verdict,note,actor,created) VALUES (?,?,?,?,?,?)').run(row.slot, id, verdict, note, actor, stamp());
      emit('media-' + verdict, row.slot, id, actor);
      return { id };
    }));
  }

  // ── Generation records ──
  // Each receipt represents one measured request. Polling/replaying it must never add tokens twice.
  function validateTokenReceipt(receipt) {
    const {source, receiptId, totalTokens} = receipt ?? {};
    if (!['agent', 'media'].includes(source) || typeof receiptId !== 'string' || !receiptId.trim() ||
        receiptId.length > 200 || !Number.isSafeInteger(totalTokens) || totalTokens < 0) {
      throw new ProjectError('INVALID', '用量回执须含来源、原调用编号及非负整数 totalTokens');
    }
    return {source, receiptId, totalTokens};
  }

  function saveTokenReceipt(g, receipt) {
    const {source, receiptId, totalTokens} = validateTokenReceipt(receipt);
    if (reviewReceipt(source, receiptId)) throw conflict('这张调用回执已计入审片用量');
    if (source === 'media' && g.job_id && receiptId !== g.job_id) throw conflict('媒体回执编号与已登记的任务编号不符');
    const entries = JSON.parse(g.token_receipts ?? '[]');
    const previous = entries.find(r => r.source === source && r.receiptId === receiptId);
    if (previous) {
      if (previous.totalTokens !== totalTokens) throw conflict('同一回执已有不同的 Token 数，请核对原始账单');
      return;
    }
    entries.push({source, receiptId, totalTokens});
    db.prepare('UPDATE generations SET token_receipts=? WHERE id=?').run(JSON.stringify(entries), g.id);
    emit('generation-usage', g.slot, g.id, null);
  }

  function usageOf(g) {
    const totals = {agent: null, media: null};
    for (const r of JSON.parse(g.token_receipts ?? '[]')) totals[r.source] = (totals[r.source] ?? 0) + r.totalTokens;
    return totals;
  }

  // A Cindy turn can cover several orders or none. Keep this ledger independent
  // of generation/review receipts so overlapping measurements are never summed.
  function recordTurnUsage({ key, role, reason, targets, usage, engine, model, parts = [] }) {
    const validCount = n => n == null || (Number.isSafeInteger(n) && n >= 0);
    const fields = ['inputTokens','outputTokens','cacheReadTokens','cacheCreationTokens'];
    const countsOf = u => fields.map(k => u?.[k] ?? null);
    const counts = countsOf(usage);
    if (typeof key !== 'string' || !key || key.length > 512 ||
        !['chat','worker','reviewer'].includes(role) || !['completed','interrupted','error'].includes(reason) ||
        !Array.isArray(targets) || !targets.length || targets.length > 512 ||
        !counts.every(validCount) || !Number.isSafeInteger(counts.reduce((a,b) => a + (b ?? 0), 0)))
      throw new ProjectError('INVALID', 'Cindy 轮次用量格式无效');
    const episodes = new Set(), shots = new Set(), stages = new Set();
    const orderIds = new Set(), reviewIds = new Set();
    const knownStages = ['script','board','director','review','assets','generation','edit','feedback','mixed'];
    const places = targets.map(t => {
      const stage = knownStages.includes(t?.stage) ? t.stage : null;
      if (stage) stages.add(stage);
      const order = typeof t?.generationId === 'string' && generation(t.generationId);
      const review = typeof t?.reviewId === 'string' &&
        db.prepare('SELECT media FROM media_reviews WHERE id=?').get(t.reviewId);
      if (order) orderIds.add(order.id);
      if (review) reviewIds.add(t.reviewId);
      const mediaId = review?.media ?? t?.mediaId;
      const slot = parseSlot((typeof mediaId === 'string' && media(mediaId)?.slot) || order?.slot || t?.slot);
      const asset = slot?.scope === 'asset' || (!slot && (t?.asset || t?.stage === 'assets'));
      const ep = asset ? null : slot?.episode ?? t?.episode;
      if (Number.isSafeInteger(ep) && ep > 0) episodes.add(ep);
      if (asset) episodes.add('assets');
      const rawShot = slot?.shotId ?? t?.shot;
      const shot = ep && rawShot != null && /^[a-zA-Z0-9_-]{1,40}$/.test(String(rawShot)) ? String(rawShot) : null;
      if (shot) shots.add(shot);
      return { episode: Number.isSafeInteger(ep) && ep > 0 ? ep : null, shot, stage: asset ? 'assets' : stage ?? 'general' };
    });
    // Requests of this turn, grouped by the operation they led to. They are part of the turn
    // total, so a breakdown that exceeds it cannot be trusted and is left out.
    const shares = new Map();
    for (const part of Array.isArray(parts) ? parts : []) {
      const place = places[part?.target];
      const values = countsOf(part?.usage);
      if (!place || !values.every(validCount)) { shares.clear(); break; }
      const id = JSON.stringify(place);
      const share = shares.get(id) ?? { ...place, values: [null, null, null, null] };
      values.forEach((n, i) => { if (n != null) share.values[i] = (share.values[i] ?? 0) + n; });
      shares.set(id, share);
    }
    if (counts.some((total, i) => [...shares.values()].reduce((sum, s) => sum + (s.values[i] ?? 0), 0) > (total ?? 0))) shares.clear();
    const only = set => set.size === 1 ? set.values().next().value : null;
    const scope = only(episodes) === 'assets' ? 'assets' : only(episodes) ? 'episode' : 'project';
    const episode = scope === 'episode' ? only(episodes) : null;
    const stage = only(stages) ?? (stages.size ? 'mixed' : 'general');
    const label = x => typeof x === 'string' ? x.trim().slice(0,120) || null : null;
    const id = hash(key);
    return transaction(db, () => {
      const saved = db.prepare(`INSERT INTO cindy_turn_usage
        (id,episode,shot,stage,role,engine,model,reason,created,input,output,cache_read,cache_write)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
        .run(id, episode, episode ? only(shots) : null, stage, role, label(engine), label(model), reason, stamp(), ...counts);
      if (saved.changes) {
        db.prepare('INSERT INTO cindy_turn_context(turn_id,scope,generations,reviews) VALUES (?,?,?,?)')
          .run(id, scope, orderIds.size, reviewIds.size);
        const addPart = db.prepare(`INSERT INTO cindy_turn_parts
          (turn_id,episode,shot,stage,input,output,cache_read,cache_write) VALUES (?,?,?,?,?,?,?,?)`);
        for (const s of shares.values()) addPart.run(id, s.episode, s.shot, s.stage, ...s.values);
        emit('turn-usage', 'cindy', id, 'agent:cindy');
      }
      return { recorded: !!saved.changes };
    });
  }

  // Episode-only turns may include writing and editing. Never add them to
  // per-order receipts, or allocate project-wide and mixed turns by guesswork.
  function episodeUsage(episode) {
    const epPrefix = 'shot/E' + pad(episode) + '/%';
    const rawTurns = db.prepare(`SELECT COUNT(*) AS turns, COUNT(COALESCE(u.input,u.output,u.cache_read,u.cache_write)) AS reported,
      SUM(u.input) AS input, SUM(u.output) AS output, SUM(u.cache_read) AS cacheRead, SUM(u.cache_write) AS cacheWrite,
      MAX(u.cache_read) AS maxSingleTurnCacheRead,
      COALESCE(SUM(c.generations), 0) AS linkedGenerations,
      COALESCE(SUM(c.reviews), 0) AS linkedReviews
      FROM cindy_turn_usage u LEFT JOIN cindy_turn_context c ON c.turn_id=u.id
      WHERE u.episode=?`).get(episode);
    const turns = {
      turns: rawTurns.turns,
      reported: rawTurns.reported,
      input: rawTurns.input,
      output: rawTurns.output,
      cacheRead: rawTurns.cacheRead,
      cacheWrite: rawTurns.cacheWrite,
      maxSingleTurnCacheRead: rawTurns.maxSingleTurnCacheRead ?? 0,
      tokens: rawTurns.reported
        ? (rawTurns.input ?? 0) + (rawTurns.output ?? 0) + (rawTurns.cacheRead ?? 0) + (rawTurns.cacheWrite ?? 0)
        : null,
      linkedGenerations: rawTurns.linkedGenerations ?? 0,
      linkedReviews: rawTurns.linkedReviews ?? 0
    };
    const episodeOps = {
      generations: db.prepare(`SELECT COUNT(*) AS cnt FROM generations
        WHERE slot LIKE ? AND (state NOT IN ('reserved', 'released') OR token_receipts IS NOT NULL)`).get(epPrefix)?.cnt ?? 0,
      reviews: db.prepare(`SELECT COUNT(*) AS cnt FROM media_reviews r JOIN media m ON m.id=r.media
        WHERE m.slot LIKE ?`).get(epPrefix)?.cnt ?? 0
    };
    const review = db.prepare(`SELECT COUNT(DISTINCT u.review_id) AS reported, SUM(u.total_tokens) AS tokens
      FROM review_token_receipts u JOIN media_reviews r ON u.review_id=r.id
      JOIN media m ON m.id=r.media WHERE m.slot LIKE ?`).get(epPrefix);
    const receipts = {agent:{reported:0,tokens:null},media:{reported:0,tokens:null},review};
    for (const row of db.prepare('SELECT token_receipts FROM generations WHERE slot LIKE ? AND token_receipts IS NOT NULL').iterate(epPrefix)) {
      for (const [kind,count] of Object.entries(usageOf(row))) {
        if (count == null) continue;
        receipts[kind].reported++;
        receipts[kind].tokens = (receipts[kind].tokens ?? 0) + count;
      }
    }
    // Query the full ledger, not the 30-row UI history. SUM stays NULL when
    // no turn reported a value. Project totals overlap the episode breakdown.
    const stages = db.prepare(`SELECT stage, COUNT(*) AS turns,
      COUNT(COALESCE(input,output,cache_read,cache_write)) AS reported,
      SUM(input) AS input, SUM(output) AS output, SUM(cache_read) AS cacheRead,
      SUM(cache_write) AS cacheWrite, MAX(cache_read) AS peak
      FROM cindy_turn_usage GROUP BY stage`).all();
    const byStage = {};
    let maxSingleTurnCacheRead = null;
    for (const { stage, peak, ...row } of stages) {
      if (peak != null) maxSingleTurnCacheRead = Math.max(maxSingleTurnCacheRead ?? 0, peak);
      byStage[stage] = { ...row, tokens: row.reported
        ? (row.input ?? 0) + (row.output ?? 0) + (row.cacheRead ?? 0) + (row.cacheWrite ?? 0) : null };
    }
    const projectTurns = stages.length ? {
      total: turnUsage(true),
      byStage,
      maxSingleTurnCacheRead
    } : null;
    return { turns, episodeOps, receipts, ...(projectTurns ? { projectTurns } : {}) };
  }

  function turnUsage(totalOnly = false) {
    const aggregate = `COUNT(*) AS turns,
      COUNT(COALESCE(input,output,cache_read,cache_write)) AS reported,
      SUM(input) AS inputTokens, SUM(output) AS outputTokens,
      SUM(cache_read) AS cacheReadTokens, SUM(cache_write) AS cacheCreationTokens,
      SUM(CASE WHEN reason='interrupted' THEN 1 ELSE 0 END) AS interrupted,
      SUM(CASE WHEN reason='error' THEN 1 ELSE 0 END) AS errors`;
    const withTotal = row => ({...row, tokens: row.reported ? (row.inputTokens ?? 0) + (row.outputTokens ?? 0) +
      (row.cacheReadTokens ?? 0) + (row.cacheCreationTokens ?? 0) : null});
    const total = db.prepare('SELECT ' + aggregate + ' FROM cindy_turn_usage').get();
    if (!total.turns) return null;
    if (totalOnly) return withTotal(total);
    // Pre-v29 rows have no reliable operation list. Never infer attribution from time alone.
    // When a mixed turn has verified per-request parts in cindy_turn_parts, credit each part to
    // its episode/assets bucket and keep only the unattributed remainder on the turn's own scope.
    const scope = `COALESCE(c.scope, CASE WHEN u.episode IS NOT NULL THEN 'episode' ELSE 'project' END)`;
    const source = 'FROM cindy_turn_usage u LEFT JOIN cindy_turn_context c ON c.turn_id=u.id';
    const partsByTurn = new Map();
    for (const p of db.prepare('SELECT * FROM cindy_turn_parts').all()) {
      const list = partsByTurn.get(p.turn_id) ?? [];
      list.push(p);
      partsByTurn.set(p.turn_id, list);
    }
    const grouped = new Map();
    const addToGroup = ({ workScope, episode, shot, stage, role, engine, model }, counts, { countTurn = false, reported = false, reason = null } = {}) => {
      const key = JSON.stringify([workScope, episode ?? null, shot ?? null, stage ?? 'general', role ?? null, engine ?? null, model ?? null]);
      const g = grouped.get(key) ?? {
        workScope, episode: episode ?? null, shot: shot ?? null, stage: stage ?? 'general', role: role ?? null,
        engine: engine ?? null, model: model ?? null,
        turns: 0, reported: 0, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheCreationTokens: null,
        interrupted: 0, errors: 0
      };
      if (countTurn) {
        g.turns++;
        if (reported) g.reported++;
        if (reason === 'interrupted') g.interrupted++;
        if (reason === 'error') g.errors++;
      } else if (reported && !g.reported) {
        g.reported = 1;
      }
      const map = [['inputTokens', counts.input], ['outputTokens', counts.output], ['cacheReadTokens', counts.cache_read], ['cacheCreationTokens', counts.cache_write]];
      for (const [k, v] of map) if (v != null) g[k] = (g[k] ?? 0) + v;
      grouped.set(key, g);
    };
    const allRows = db.prepare(`SELECT u.id, ${scope} AS workScope, u.episode, u.shot, u.stage, u.role, u.engine, u.model,
      u.reason, u.input, u.output, u.cache_read, u.cache_write ${source}`).all();
    for (const u of allRows) {
      const hasCounts = [u.input, u.output, u.cache_read, u.cache_write].some(v => v != null);
      const parts = partsByTurn.get(u.id);
      if (!parts?.length || !hasCounts) {
        addToGroup(u, u, { countTurn: true, reported: hasCounts, reason: u.reason });
        continue;
      }
      const rem = { input: u.input, output: u.output, cache_read: u.cache_read, cache_write: u.cache_write };
      for (const p of parts) {
        const partReported = [p.input, p.output, p.cache_read, p.cache_write].some(v => v != null);
        const partScope = p.episode != null ? 'episode' : p.stage === 'assets' ? 'assets' : 'project';
        addToGroup({ workScope: partScope, episode: p.episode, shot: p.shot, stage: p.stage, role: u.role, engine: u.engine, model: u.model }, p, { reported: partReported });
        for (const k of ['input', 'output', 'cache_read', 'cache_write']) {
          if (p[k] != null && rem[k] != null) rem[k] = Math.max(0, rem[k] - p[k]);
        }
      }
      const remSum = (rem.input ?? 0) + (rem.output ?? 0) + (rem.cache_read ?? 0) + (rem.cache_write ?? 0);
      addToGroup(u, remSum > 0 ? rem : { input: null, output: null, cache_read: null, cache_write: null },
        { countTurn: true, reported: remSum > 0, reason: u.reason });
    }
    const groups = [...grouped.values()]
      .filter(g => g.turns > 0 || [g.inputTokens, g.outputTokens, g.cacheReadTokens, g.cacheCreationTokens].some(v => v != null && v > 0))
      .map(g => ({ ...withTotal(g), turns: Math.max(1, g.turns) }))
      .sort((a, b) => (a.episode == null) - (b.episode == null) || (a.episode ?? 0) - (b.episode ?? 0) || String(a.shot ?? '').localeCompare(String(b.shot ?? '')) || String(a.stage).localeCompare(String(b.stage)));
    const recent = db.prepare(`SELECT ${scope} AS workScope, episode, shot, stage, role, engine, model, reason, created,
      c.generations, c.reviews, input AS inputTokens, output AS outputTokens, cache_read AS cacheReadTokens,
      cache_write AS cacheCreationTokens, COALESCE(input,output,cache_read,cache_write) IS NOT NULL AS reported
      ${source} ORDER BY u.created DESC, u.rowid DESC LIMIT 30`).all().map(withTotal);
    return { total: withTotal(total), groups, recent };
  }

  function projectTokenUsage() {
    const bucket = () => ({ attempts: 0, reported: 0, agent: null, media: null, review: null, reviews: 0, reviewsReported: 0 });
    const total = bucket();
    const groups = new Map();
    function group(rawSlot) {
      const slot = parseSlot(rawSlot);
      const key = slot?.episode ?? (slot?.scope === 'asset' ? 'assets' : 'other');
      if (!groups.has(key)) groups.set(key, { key, ...bucket() });
      return groups.get(key);
    }
    const rows = db.prepare(`SELECT slot, token_receipts FROM generations
      WHERE state NOT IN ('reserved', 'released') OR token_receipts IS NOT NULL`).iterate();
    for (const row of rows) {
      const usage = usageOf(row);
      for (const item of [group(row.slot), total]) {
        item.attempts++;
        if (usage.agent !== null || usage.media !== null) item.reported++;
        for (const source of ['agent', 'media']) {
          if (usage[source] !== null) item[source] = (item[source] ?? 0) + usage[source];
        }
      }
    }
    const reviews = db.prepare(`SELECT m.slot, COUNT(*) AS attempts, COUNT(u.tokens) AS reported, SUM(u.tokens) AS tokens
      FROM media_reviews r JOIN media m ON m.id=r.media
      LEFT JOIN (SELECT review_id, SUM(total_tokens) AS tokens FROM review_token_receipts GROUP BY review_id) u ON u.review_id=r.id
      GROUP BY m.slot`).iterate();
    for (const r of reviews) {
      for (const item of [group(r.slot), total]) {
        item.reviews += r.attempts;
        item.reviewsReported += r.reported;
        if (r.tokens !== null) item.review = (item.review ?? 0) + r.tokens;
      }
    }
    const rank = key => typeof key === 'number' ? key : (key === 'assets' ? Infinity : Number.MAX_VALUE);
    const turns = turnUsage();
    return { ...(turns && { turns }), total, groups: [...groups.values()].sort((a, b) => rank(a.key) - rank(b.key)) };
  }

  function reportTokenReceipt(id, receipt, operationId) {
    return transaction(db, () => {
      const g = generation(id);
      if (!g) throw new ProjectError('NOT_FOUND', '找不到这条生成记录');
      once(operationId, 'generation-usage', [id, receipt], () => {
        saveTokenReceipt(g, receipt);
        return {id};
      });
      return genShape(generation(id));
    });
  }

  const genShape = g => g && ({ id: g.id, slot: g.slot, capability: g.capability, state: g.state, autonomous: !!g.autonomous,
    route: g.route ? JSON.parse(g.route) : null, once: !!g.once, inputs: g.inputs ? JSON.parse(g.inputs) : null,
    jobId: g.job_id, reportedModel: g.reported_model, media: g.media, reason: g.reason, retryable: g.retryable == null ? null : !!g.retryable,
    ...(g.token_receipts && { tokenUsage: usageOf(g) }), actor: g.actor, created: g.created, updated: g.updated });
  // Attempts that count against the slot's autonomous budget: every order that reached the provider, or may have.
  const COUNTED = "('submitted','succeeded','failed','unknown','reserved')";
  const RETRYABLE_EXEMPT = 2;
  function budget(slot, limit, exemptLimit = RETRYABLE_EXEMPT) {
    const rawUsed = db.prepare(`SELECT COUNT(*) AS n FROM generations WHERE slot=? AND autonomous=1 AND state IN ${COUNTED}`).get(slot).n;
    const exemptEnabled = Boolean(db.prepare("SELECT MAX(enabled) AS e FROM shot_options WHERE name IN ('exemptTransient','autoAdvance')").get()?.e);
    const transient = exemptEnabled ? db.prepare("SELECT COUNT(*) AS n FROM generations WHERE slot=? AND autonomous=1 AND state='failed' AND retryable=1").get(slot).n : 0;
    const transientRetries = Math.min(transient, Math.max(0, Number(exemptLimit) || 0));
    const used = Math.max(0, rawUsed - transientRetries);
    const granted = db.prepare('SELECT COALESCE(SUM(extra),0) AS n FROM slot_grants WHERE slot=?').get(slot).n;
    // used 只算自主出片；用户点名的出片不占自主额度，但同样花了钱，另报 total 免得看上去像“没拍过”。
    const total = db.prepare(`SELECT COUNT(*) AS n FROM generations WHERE slot=? AND state IN ${COUNTED}`).get(slot).n;
    return { used, limit, granted, remaining: Math.max(0, limit + granted - used), transientRetries, total };
  }
  // An operation ID identifies a specific order. Its original reply can be
  // obsolete after submission, a restart, a release, or delivery of the media.
  function latestOrder(saved) {
    const row = generation(saved.id);
    if (!row) throw conflict('原订单已不存在，请先核对生成记录');
    return { ...genShape(row), replayed:true };
  }

  function reserve(slot, { capability, videoRequest, autonomous = true, route = null, once: onlyOnce = false, inputs = null, runtimeMeta = null, preferenceKey, resolvePreferences, actor = null, operationId, limit = null, exemptLimit = RETRYABLE_EXEMPT }) {
    if (!parseSlot(slot)) throw new ProjectError('INVALID', '素材位置无效：' + slot);
    return transaction(db, () => once(operationId, 'reserve', [slot, capability, route, inputs, ...(preferenceKey == null ? [] : [preferenceKey])], () => {
      const baseInputs = resolvePreferences ? { ...inputs, preferences: resolvePreferences() } : inputs;
      const savedInputs = runtimeMeta ? { ...(baseInputs || {}), ...runtimeMeta } : baseInputs;
      const unknown = db.prepare("SELECT * FROM generations WHERE slot=? AND state='unknown' ORDER BY created LIMIT 1").get(slot);
      if (unknown) throw new ProjectError('RESULT_UNKNOWN', '这个位置有一次生成结果未知，先核对供应商结果再继续，避免重复付费', { generation: unknown.id, generationId: unknown.id, jobId: unknown.job_id, state: unknown.state });
      if (savedInputs?.requestKey) {
        const active = db.prepare(`SELECT id,job_id,state FROM generations
          WHERE slot=? AND state IN ('reserved','submitted') AND (json_extract(inputs,'$.requestKey')=? OR json_extract(inputs,'$.requestKey') IS NULL)
          ORDER BY CASE state WHEN 'submitted' THEN 0 ELSE 1 END, created LIMIT 1`).get(slot,savedInputs.requestKey);
        if (active) throw new ProjectError('ORDER_IN_PROGRESS','这个位置已有相同请求或旧版未结订单，未重复预留',
          { generationId:active.id, jobId:active.job_id, state:active.state });
      }
      if (limit != null && autonomous) {
        const b = budget(slot, limit, exemptLimit);
        if (b.remaining <= 0) throw new ProjectError('AUTONOMY_EXHAUSTED', `这一镜已自主生成 ${b.used} 次，达到上限；需要用户在工作台为这一镜追加授权`, b);
      }
      const id = randomUUID();
      db.prepare('INSERT INTO generations(id,slot,capability,state,autonomous,route,once,inputs,actor,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, slot, capability, 'reserved', autonomous ? 1 : 0, route ? JSON.stringify(route) : null, onlyOnce ? 1 : 0,
          savedInputs ? JSON.stringify(savedInputs) : null, actor, stamp(), stamp());
      if (videoRequest) saveMeasurement(id,'video-request-1',videoRequest);
      emit('generation-reserved', slot, id, actor);
      return genShape(generation(id));
    }, latestOrder));
  }
  // Order metadata lives apart from the inputs copied to every derived media version.
  const videoTrace = id => measurement(id,'video-request-1');
  function logSubmission(id,jobId,receipt) {
    return transaction(db,()=>{
      const g = generation(id);
      const trace = videoTrace(id);
      if (!trace || !g?.job_id || g.job_id !== jobId) throw conflict('请核对本次预留与实际订单编号');
      if (trace.submitted) {
        if (JSON.stringify(trace.submitted)!==JSON.stringify(receipt)) throw conflict('本单已有不同的提交回执，未覆盖原记录');
        return { duplicate:true,differences:receipt.differences };
      }
      saveMeasurement(id,'video-request-1',{...trace,submitted:receipt});
      return { duplicate:false,differences:receipt.differences };
    });
  }
  const TRANSITIONS = {
    submitted: ['reserved', 'submitted'],
    failed: ['reserved', 'submitted', 'unknown'],
    unknown: ['reserved', 'submitted', 'unknown'],
    released: ['reserved']
  };
  function updateGeneration(id, next, { jobId, reportedModel, reason, retryable, tokenReceipt, actor = null, operationId } = {}) {
    return transaction(db, () => once(operationId, 'generation-' + next, [id, jobId ?? null, reason ?? null, ...(tokenReceipt === undefined ? [] : [tokenReceipt])], () => {
      const g = generation(id);
      if (!g) throw new ProjectError('NOT_FOUND', '找不到这条生成记录');
      if (g.job_id && jobId && g.job_id !== jobId) throw conflict('这条记录已登记了另一个任务编号', { jobId: g.job_id });
      if (tokenReceipt !== undefined) saveTokenReceipt({ ...g, job_id: g.job_id ?? jobId }, tokenReceipt);
      if (g.state === next && next !== 'submitted') return genShape(generation(id));
      if (!TRANSITIONS[next].includes(g.state)) throw conflict(`生成记录当前为 ${g.state}，不能改为 ${next}`, { state: g.state });
      db.prepare('UPDATE generations SET state=?, job_id=COALESCE(?,job_id), reported_model=COALESCE(?,reported_model), reason=COALESCE(?,reason), retryable=COALESCE(?,retryable), updated=? WHERE id=?')
        .run(next, jobId ?? null, reportedModel ?? null, reason ?? null, retryable == null ? null : (retryable ? 1 : 0), stamp(), id);
      emit('generation-' + next, g.slot, id, actor);
      return genShape(generation(id));
    }, latestOrder));
  }
  function listGenerations(prefix) {
    return db.prepare('SELECT * FROM generations WHERE slot LIKE ? ORDER BY created, rowid').all(prefix + '%').map(genShape);
  }
  function grantSlot(slot, extra, { note = null, actor = null } = {}) {
    if (!Number.isSafeInteger(extra) || extra < 1 || extra > 10) throw new ProjectError('INVALID', '追加次数须为 1–10');
    transaction(db, () => {
      db.prepare('INSERT INTO slot_grants(slot,extra,note,actor,created) VALUES (?,?,?,?,?)').run(slot, extra, note, actor, stamp());
      emit('slot-granted', slot, null, actor);
    });
  }

  // ── Timecoded & visual notes, bound to one media version ──
  const noteShape = n => n ? {
    id: n.id, media: n.media, start: n.start, end: n.end, at: n.at ?? null, text: n.text,
    strokes: n.strokes ? JSON.parse(n.strokes) : null, overlayFile: n.overlay_file ?? null,
    hasOverlay: Boolean(n.overlay_file), actor: n.actor, created: n.created, resolved: n.resolved
  } : null;

  function addNote(mediaId, { start = null, end = null, at = null, strokes = null, overlayBytes = null, text, actor = null }) {
    const row = media(mediaId);
    if (!row) throw new ProjectError('NOT_FOUND', '找不到这个素材版本');
    const id = randomUUID();
    let overlayRel = null;
    if (overlayBytes && Buffer.isBuffer(overlayBytes) && overlayBytes.length) {
      overlayRel = `.openbacklot/annotations/${id}.png`;
      const absFile = within(root, overlayRel);
      fs.mkdirSync(path.dirname(absFile), { recursive: true });
      fs.writeFileSync(absFile, overlayBytes, { flush: true });
    }
    transaction(db, () => {
      db.prepare('INSERT INTO notes(id,media,start,end,at,text,strokes,overlay_file,actor,created) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(id, mediaId, start, end, at, text, strokes ? JSON.stringify(strokes) : null, overlayRel, actor, stamp());
      emit('note-added', row.slot, mediaId, actor);
    });
    return noteShape(db.prepare('SELECT * FROM notes WHERE id=?').get(id));
  }
  const getNote = id => noteShape(db.prepare('SELECT * FROM notes WHERE id=?').get(id));
  const noteOverlayPath = id => {
    const n = db.prepare('SELECT overlay_file FROM notes WHERE id=?').get(id);
    if (!n?.overlay_file) throw new ProjectError('NOT_FOUND', '这条批注没有画面标注图');
    return within(root, n.overlay_file);
  };
  const notesFor = mediaIds => mediaIds.length
    ? db.prepare(`SELECT * FROM notes WHERE media IN (${mediaIds.map(() => '?').join(',')}) ORDER BY COALESCE(start, at) IS NULL, COALESCE(start, at), created`).all(...mediaIds).map(noteShape) : [];
  function resolveNote(id, actor = null) {
    const n = db.prepare('SELECT * FROM notes WHERE id=?').get(id);
    if (!n) throw new ProjectError('NOT_FOUND', '找不到这条批注');
    db.prepare('UPDATE notes SET resolved=? WHERE id=?').run(stamp(), id);
    emit('note-resolved', media(n.media).slot, n.media, actor);
  }
  function setUsableRanges(mediaId, ranges, actor = null) {
    const row = media(mediaId);
    if (!row) throw new ProjectError('NOT_FOUND', '找不到这个素材版本');
    transaction(db, () => {
      db.prepare('UPDATE media SET usable_ranges=? WHERE id=?').run(JSON.stringify(ranges), mediaId);
      emit('usable-ranges-updated', row.slot, mediaId, actor);
    });
    return getMedia(mediaId);
  }

  // ── Measurements, reviews, renders ──
  const measurement = (digest, kit) => { const r = db.prepare('SELECT report FROM measurements WHERE digest=? AND kit=?').get(digest, kit); return r ? JSON.parse(r.report) : null; };
  const saveMeasurement = (digest, kit, report) => db.prepare('INSERT OR REPLACE INTO measurements VALUES (?,?,?,?)').run(digest, kit, JSON.stringify(report), stamp());
  // One immutable ballot per anonymous screening. Author assessment is separate
  // from the viewer's choice and uses compare-and-swap across open workbenches.
  const craftTrials = {
    list(episode) {
      return db.prepare('SELECT record FROM craft_trials WHERE episode=? ORDER BY rowid DESC')
        .all(episode).map(row => JSON.parse(row.record));
    },
    get(episode,id) {
      const row = db.prepare('SELECT record FROM craft_trials WHERE episode=? AND id=?').get(episode,id);
      return row && JSON.parse(row.record);
    },
    insert(record) {
      const {changes} = db.prepare('INSERT OR IGNORE INTO craft_trials VALUES (?,?,?)')
        .run(record.id,record.episode,JSON.stringify(record));
      if (!changes) throw conflict('本轮已提交，请刷新试片记录');
    },
    update(episode,id,revision,assessment) {
      return transaction(db,()=>{
        const old = craftTrials.get(episode,id);
        if (!old || old.revision!==revision) throw conflict('试片记录已变更，请刷新后核对');
        if (assessment===null) {
          db.prepare('DELETE FROM craft_trials WHERE episode=? AND id=?').run(episode,id);
          return {removed:true};
        }
        const next = {...old,assessment,revision:revision+1};
        db.prepare('UPDATE craft_trials SET record=? WHERE episode=? AND id=?').run(JSON.stringify(next),episode,id);
        return next;
      });
    }
  };
  const reviewShape = r => {
    const rawChecks = JSON.parse(r.checks);
    const { _aesthetic, _highlights, _footage, _tailState, _observedAction, _provenance, ...cleanChecks } = rawChecks && typeof rawChecks === 'object' ? rawChecks : {};
    return {
      id: r.id, media: r.media, reviewer: r.reviewer, method: r.method, checks: cleanChecks,
      ...(_provenance && { provenance:_provenance }),
      ...(_aesthetic ? { aesthetic: _aesthetic } : {}),
      ...(_highlights && { highlights:_highlights }),
      ...(_footage && { footage:_footage }),
      ...(_tailState && { tailState:_tailState }),
      ...(_observedAction && { observedAction:_observedAction }),
      overrides: r.overrides ? JSON.parse(r.overrides) : null,
      findings: r.findings ? JSON.parse(r.findings) : [], outcome: r.outcome, reasons: r.reasons ? JSON.parse(r.reasons) : [], note: r.note, created: r.created
    };
  };
  function reviewReceipt(source, receiptId) {
    return db.prepare('SELECT * FROM review_token_receipts WHERE source=? AND receipt_id=?').get(source, receiptId);
  }

  function saveReviewTokenReceipt(reviewId, receipt, requestHash = null) {
    const {source, receiptId, totalTokens} = validateTokenReceipt(receipt);
    const previous = reviewReceipt(source, receiptId);
    if (previous) {
      if (previous.review_id !== reviewId || previous.total_tokens !== totalTokens)
        throw conflict('同一调用回执已绑定不同的审片记录或用量', { reviewId: previous.review_id });
      return;
    }
    const generationEntry = db.prepare(`SELECT 1 FROM generations g, json_each(g.token_receipts) e
      WHERE e.value->>'$.source'=? AND e.value->>'$.receiptId'=? LIMIT 1`).get(source, receiptId);
    if (generationEntry) throw conflict('这张调用回执已计入生成用量');
    db.prepare('INSERT INTO review_token_receipts(source,receipt_id,review_id,total_tokens,request_hash) VALUES (?,?,?,?,?)')
      .run(source, receiptId, reviewId, totalTokens, requestHash);
  }

  function reportReviewUsage(reviewId, receipt) {
    return transaction(db, () => {
      if (!db.prepare('SELECT 1 FROM media_reviews WHERE id=?').get(reviewId)) throw new ProjectError('NOT_FOUND', '找不到本作品的这次审片记录');
      saveReviewTokenReceipt(reviewId, receipt);
      return { reviewId, totalTokens: db.prepare('SELECT SUM(total_tokens) AS n FROM review_token_receipts WHERE review_id=?').get(reviewId).n };
    });
  }

  function replayReviewReceipt(mediaId, receipt, requestHash) {
    const {source, receiptId, totalTokens} = validateTokenReceipt(receipt);
    const prior = reviewReceipt(source, receiptId);
    if (!prior) return null;
    const row = db.prepare('SELECT * FROM media_reviews WHERE id=?').get(prior.review_id);
    if (row.media !== mediaId || prior.total_tokens !== totalTokens || prior.request_hash !== requestHash)
      throw conflict('同一调用回执已用于其他审片请求', { reviewId: prior.review_id });
    return reviewShape(row);
  }

  function addReview(mediaId, { reviewer, method, checks, overrides, findings, outcome, reasons, note, baseReviewId, tokenReceipt, requestHash }) {
    const row = media(mediaId);
    if (!row) throw new ProjectError('NOT_FOUND', '找不到这个素材版本');
    const id = randomUUID();
    transaction(db, () => {
      if (baseReviewId != null && db.prepare('SELECT id FROM media_reviews WHERE media=? ORDER BY created DESC, rowid DESC LIMIT 1').get(mediaId)?.id !== baseReviewId)
        throw conflict('补证基准已变更，请读取本版最新待核验项');
      db.prepare('INSERT INTO media_reviews VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(id, mediaId, reviewer ?? null, method ?? null, JSON.stringify(checks),
        overrides ? JSON.stringify(overrides) : null, JSON.stringify(findings ?? []), outcome, JSON.stringify(reasons ?? []), note ?? null, stamp());
      if (tokenReceipt !== undefined) saveReviewTokenReceipt(id, tokenReceipt, requestHash);
      emit('review-recorded', row.slot, mediaId, reviewer);
    });
    return reviewShape(db.prepare('SELECT * FROM media_reviews WHERE id=?').get(id));
  }
  const reviewsFor = ids => ids.length ? db.prepare(`SELECT * FROM media_reviews WHERE media IN (${ids.map(() => '?').join(',')}) ORDER BY created, rowid`).all(...ids).map(reviewShape) : [];
  const recentReviews = (limit = 200) => db.prepare(`
    SELECT r.*, m.slot AS media_slot
    FROM media_reviews r
    JOIN media m ON m.id = r.media
    ORDER BY r.created DESC
    LIMIT ?
  `).all(Math.max(1, Math.min(500, Number(limit) || 200))).map(r => ({ ...reviewShape(r), slot: r.media_slot }));
  // Every accept, clear, reject and reopen under a slot prefix, in the order they happened. Replayed operations never add a row.
  function decisionLog(prefix) {
    return db.prepare('SELECT seq, slot, media, verdict, note, actor, created FROM media_decisions WHERE slot LIKE ? ORDER BY seq').all(prefix + '%');
  }
  // One row per version the user decided on: my last conclusive review of it and what the user then said.
  function calibrationLog(prefix = 'shot/') {
    return db.prepare(`
      SELECT m.slot, r.outcome, r.checks, d.verdict, d.note
      FROM media_decisions d
      JOIN media m ON m.id = d.media
      JOIN media_reviews r ON r.media = d.media
      WHERE d.verdict IN ('accepted', 'rejected') AND (d.actor IS NULL OR d.actor NOT IN ('agent:autonomy', 'agent:one-click-auto', 'agent:one-click-fallback', 'agent:autoadvance'))
        AND m.slot LIKE ? AND r.outcome IN ('pass', 'fail') AND r.created <= d.created
        AND r.rowid = (SELECT MAX(r2.rowid) FROM media_reviews r2 WHERE r2.media = d.media AND r2.outcome IN ('pass', 'fail') AND r2.created <= d.created)
        AND d.seq = (SELECT MAX(d2.seq) FROM media_decisions d2 WHERE d2.media = d.media AND d2.verdict IN ('accepted', 'rejected'))
      ORDER BY d.seq ASC
    `).all(prefix + '%').map(row => ({ slot: row.slot, outcome: row.outcome, verdict: row.verdict, note: row.note, checks: JSON.parse(row.checks) }));
  }
  function agreementLog() {
    const rows = db.prepare(`
      SELECT d.media AS media_id, r.outcome, r.created AS review_at, d.verdict, d.created AS decision_at
      FROM media_decisions d
      JOIN media_reviews r ON r.media = d.media
      WHERE d.verdict IN ('accepted', 'rejected')
        AND (d.actor IS NULL OR d.actor NOT IN ('agent:autonomy', 'agent:one-click-auto', 'agent:one-click-fallback', 'agent:autoadvance'))
        AND r.outcome IN ('pass', 'fail')
        AND r.created <= d.created
        AND r.rowid = (SELECT MAX(r2.rowid) FROM media_reviews r2 WHERE r2.media = d.media AND r2.outcome IN ('pass', 'fail') AND r2.created <= d.created)
        AND d.seq = (SELECT MAX(d2.seq) FROM media_decisions d2 WHERE d2.media = d.media AND d2.verdict IN ('accepted', 'rejected') AND (d2.actor IS NULL OR d2.actor NOT IN ('agent:autonomy', 'agent:one-click-auto', 'agent:one-click-fallback', 'agent:autoadvance')))
      ORDER BY d.seq ASC
    `).all();
    const log = [];
    rows.forEach((row, i) => {
      const seq = i + 1;
      log.push({ project: 1, seq, mediaId: row.media_id, at: row.review_at, self: row.outcome === 'pass' ? 'ok' : 'no' });
      log.push({ project: 1, seq, mediaId: row.media_id, at: row.decision_at, verdict: row.verdict === 'accepted' ? 'ok' : 'no' });
    });
    return log;
  }
  const renderShape = r => r && ({ id: r.id, episode: r.episode, mode: r.mode, digest: r.digest, manifest: JSON.parse(r.manifest), state: r.state, step: r.step,
    progress: r.progress ? JSON.parse(r.progress) : null, error: r.error ? JSON.parse(r.error) : null, media: r.media, actor: r.actor, created: r.created, updated: r.updated });
  function createRender({ episode, mode, manifest, digest, actor }) {
    const id = randomUUID();
    transaction(db, () => {
      db.prepare('INSERT INTO renders(id,episode,mode,manifest,digest,state,actor,created,updated) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, episode, mode, JSON.stringify(manifest), digest, 'running', actor ?? null, stamp(), stamp());
      emit('render-started', `episode/E${pad(episode)}/${mode}`, id, actor);
    });
    return renderShape(db.prepare('SELECT * FROM renders WHERE id=?').get(id));
  }
  function updateRender(id, patch) {
    const r = db.prepare('SELECT * FROM renders WHERE id=?').get(id);
    if (!r) return null;
    const next = { state: patch.state ?? r.state, step: patch.step ?? r.step, progress: patch.progress !== undefined ? JSON.stringify(patch.progress) : r.progress,
      error: patch.error !== undefined ? (patch.error ? JSON.stringify(patch.error) : null) : r.error, media: patch.media ?? r.media };
    db.prepare('UPDATE renders SET state=?, step=?, progress=?, error=?, media=?, updated=? WHERE id=?').run(next.state, next.step, next.progress, next.error, next.media, stamp(), id);
    if (patch.state && patch.state !== r.state) emit('render-' + patch.state, `episode/E${pad(r.episode)}/${r.mode}`, id, r.actor);
    return renderShape(db.prepare('SELECT * FROM renders WHERE id=?').get(id));
  }
  const getRender = id => renderShape(db.prepare('SELECT * FROM renders WHERE id=?').get(id));
  const listRenders = (episode, limit = 20) => db.prepare('SELECT * FROM renders WHERE episode=? ORDER BY created DESC, rowid DESC LIMIT ?').all(episode, limit).map(renderShape);
  // A restart leaves running renders without a process: mark them so the page and Agent can resume.
  const interruptStale = () => db.prepare("UPDATE renders SET state='interrupted', error=?, updated=? WHERE state='running'")
    .run(JSON.stringify({ code: 'INTERRUPTED', message: '服务重启时渲染被中断，重新合成会接着已完成的镜头继续' }), stamp());
  const findByInput = (slot, key, value) => {
    for (const row of db.prepare('SELECT * FROM media WHERE slot=? ORDER BY number DESC').all(slot)) {
      if (row.inputs && JSON.parse(row.inputs)[key] === value) return getMedia(row.id);
    }
    return null;
  };

  function getPreviz(slot) {
    const row = db.prepare('SELECT * FROM shot_previz WHERE slot=?').get(slot);
    return row ? {...row, version:getMedia(row.media)} : null;
  }
  function bindPreviz(slot, id, fingerprint, legend, expected, operationId, actor) {
    return transaction(db, () => once(operationId, 'bind-previz', [slot,id,fingerprint,legend,expected], () => {
      const current = getPreviz(slot);
      if ((current?.media ?? null) !== expected) throw conflict('白模已被修改，请重新读取本镜', { current:current?.media ?? null });
      if (id) db.prepare('INSERT OR REPLACE INTO shot_previz VALUES (?,?,?,?)').run(slot,id,fingerprint,legend);
      else db.prepare('DELETE FROM shot_previz WHERE slot=?').run(slot);
      emit(id ? 'previz-bound' : 'previz-detached',slot,id,actor);
      return { slot,mediaId:id };
    }));
  }
  return { craftTrials, decisionLog, referenceFilms, referenceFilm, referenceOwner, saveReferenceFilm, releaseReferenceFilm, getPreviz, bindPreviz, submitReview, hasOperation: id => Boolean(db.prepare('SELECT 1 FROM media_ops WHERE id=?').get(id)), measurement, saveMeasurement, addReview, reviewsFor, recentReviews, agreementLog, calibrationLog, createRender, updateRender, getRender, listRenders, interruptStale, findByInput,
    addMedia, addMediaFile, getMedia, listSlot, listSlots, mediaPath, decide, reserve, updateGeneration, videoTrace, logSubmission, reportTokenReceipt, reportReviewUsage, replayReviewReceipt, recordTurnUsage, projectTokenUsage, episodeUsage, generation: id => genShape(generation(id)),
    reportGenerations: () => db.prepare(`SELECT capability,state,job_id AS jobId,
      json_extract(inputs,'$.planId') AS planId, COALESCE(json_extract(route,'$.provider'),json_extract(route,'$.host')) AS provider
      FROM generations ORDER BY rowid`).all(),
    listGenerations, budget, grantSlot, addNote, getNote, noteOverlayPath, notesFor, resolveNote, setUsableRanges, mediaDigests: slot => new Set(db.prepare('SELECT digest FROM media WHERE slot=?').all(slot).map(r => r.digest)) };
}
