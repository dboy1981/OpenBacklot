// Local SQLite ledger for multi-platform release packs and publishing records.
// Tracks packed release kits, outbound reservations (idempotent via operationId),
// in-flight/unknown reconciliation states, user handoff details (QR / browser draft), and live work URLs.
import { randomUUID } from 'node:crypto';
import { IN_FLIGHT_PUBLISH_STATES, PUBLISH_CHANNELS, PUBLISH_STATES } from '../production/publish-platforms.js';

export const publishSchema = `
CREATE TABLE IF NOT EXISTS publish_packs(
  id TEXT PRIMARY KEY,
  episode INTEGER,
  media_id TEXT NOT NULL,
  media_digest TEXT,
  platform TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT NOT NULL,
  ai_disclosure INTEGER NOT NULL DEFAULT 1,
  pack_dir TEXT NOT NULL,
  video_file TEXT NOT NULL,
  cover_file TEXT,
  subtitle_file TEXT,
  manifest_file TEXT NOT NULL,
  preflight TEXT NOT NULL,
  adapted INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL,
  updated TEXT NOT NULL,
  actor TEXT
);
CREATE INDEX IF NOT EXISTS publish_packs_by_ep ON publish_packs(episode, created);
CREATE INDEX IF NOT EXISTS publish_packs_by_media ON publish_packs(media_id, platform);

CREATE TABLE IF NOT EXISTS publish_records(
  id TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL REFERENCES publish_packs(id),
  episode INTEGER,
  media_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  channel TEXT NOT NULL,
  provider TEXT,
  account_key TEXT NOT NULL DEFAULT 'default',
  account_id TEXT,
  account_name TEXT,
  state TEXT NOT NULL,
  operation_id TEXT UNIQUE,
  user_confirmation TEXT,
  scheduled_at TEXT,
  external_flow_id TEXT,
  external_task_id TEXT,
  external_record_id TEXT,
  handoff TEXT,
  work_url TEXT,
  external_work_id TEXT,
  metrics TEXT,
  error_message TEXT,
  note TEXT,
  created TEXT NOT NULL,
  updated TEXT NOT NULL,
  published_at TEXT,
  actor TEXT
);
CREATE INDEX IF NOT EXISTS publish_records_by_ep ON publish_records(episode, platform, updated);
CREATE INDEX IF NOT EXISTS publish_records_by_pack ON publish_records(pack_id);
CREATE INDEX IF NOT EXISTS publish_records_by_dedup ON publish_records(media_id, platform, account_key, state);
`;

const ALLOWED_TRANSITIONS = Object.freeze({
  packed: new Set(['reserved', 'submitted', 'awaiting_user', 'published', 'failed', 'cancelled']),
  reserved: new Set(['submitted', 'awaiting_user', 'unknown', 'published', 'failed', 'cancelled']),
  submitted: new Set(['submitted', 'awaiting_user', 'unknown', 'published', 'failed', 'cancelled']),
  awaiting_user: new Set(['awaiting_user', 'submitted', 'unknown', 'published', 'failed', 'cancelled']),
  unknown: new Set(['submitted', 'awaiting_user', 'unknown', 'published', 'failed', 'cancelled']),
  published: new Set(['published']),
  failed: new Set(['failed']),
  cancelled: new Set(['cancelled'])
});

function parseJson(raw, fallback = null) {
  if (raw == null || raw === '') return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

function hydratePack(row) {
  if (!row) return null;
  return {
    id: row.id,
    episode: row.episode ?? null,
    mediaId: row.media_id,
    mediaDigest: row.media_digest ?? null,
    platform: row.platform,
    title: row.title,
    body: row.body,
    tags: parseJson(row.tags, []),
    aiDisclosure: Boolean(row.ai_disclosure),
    packDir: row.pack_dir,
    videoFile: row.video_file,
    coverFile: row.cover_file ?? null,
    subtitleFile: row.subtitle_file ?? null,
    manifestFile: row.manifest_file,
    preflight: parseJson(row.preflight, { ok: false, checks: [] }),
    adapted: Boolean(row.adapted),
    created: row.created,
    updated: row.updated,
    actor: row.actor ?? null
  };
}

function hydrateRecord(row) {
  if (!row) return null;
  return {
    id: row.id,
    packId: row.pack_id,
    episode: row.episode ?? null,
    mediaId: row.media_id,
    platform: row.platform,
    channel: row.channel,
    provider: row.provider ?? null,
    accountKey: row.account_key,
    accountId: row.account_id ?? null,
    accountName: row.account_name ?? null,
    state: row.state,
    operationId: row.operation_id ?? null,
    userConfirmation: row.user_confirmation ?? null,
    scheduledAt: row.scheduled_at ?? null,
    externalFlowId: row.external_flow_id ?? null,
    externalTaskId: row.external_task_id ?? null,
    externalRecordId: row.external_record_id ?? null,
    handoff: parseJson(row.handoff, null),
    workUrl: row.work_url ?? null,
    externalWorkId: row.external_work_id ?? null,
    metrics: parseJson(row.metrics, null),
    errorMessage: row.error_message ?? null,
    note: row.note ?? null,
    created: row.created,
    updated: row.updated,
    publishedAt: row.published_at ?? null,
    actor: row.actor ?? null
  };
}

export function normalizeAccountKey(accountId, accountName) {
  const raw = String(accountId ?? accountName ?? 'default').trim().toLowerCase();
  return raw ? raw.slice(0, 120) : 'default';
}

export function createPublishStore({ db, transaction, emit, ProjectError, now = () => Date.now() }) {
  const need = (ok, msg, code = 'INVALID', details) => {
    if (!ok) throw new ProjectError(code, msg, details);
  };
  const stamp = () => new Date(now()).toISOString();

  return {
    savePack(input, actor = null) {
      const id = input.id || ('pack_' + randomUUID().replace(/-/g, '').slice(0, 12));
      const ts = stamp();
      return transaction(db, () => {
        db.prepare(`INSERT OR REPLACE INTO publish_packs(
          id, episode, media_id, media_digest, platform, title, body, tags, ai_disclosure,
          pack_dir, video_file, cover_file, subtitle_file, manifest_file, preflight, adapted, created, updated, actor
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          id,
          input.episode ?? null,
          String(input.mediaId),
          input.mediaDigest ?? null,
          String(input.platform),
          String(input.title ?? ''),
          String(input.body ?? ''),
          JSON.stringify(Array.isArray(input.tags) ? input.tags : []),
          input.aiDisclosure === false ? 0 : 1,
          String(input.packDir),
          String(input.videoFile),
          input.coverFile ?? null,
          input.subtitleFile ?? null,
          String(input.manifestFile),
          JSON.stringify(input.preflight ?? {}),
          input.adapted ? 1 : 0,
          input.created ?? ts,
          ts,
          actor ?? null
        );
        emit('publish-pack-saved', `publish/${input.platform}/${id}`, null, actor);
        return hydratePack(db.prepare('SELECT * FROM publish_packs WHERE id=?').get(id));
      });
    },

    getPack(packId) {
      if (!packId) return null;
      return hydratePack(db.prepare('SELECT * FROM publish_packs WHERE id=?').get(String(packId)));
    },

    updatePack(packId, patch = {}, actor = null) {
      return transaction(db, () => {
        const current = hydratePack(db.prepare('SELECT * FROM publish_packs WHERE id=?').get(String(packId ?? '')));
        need(current, '找不到指定的发行包：' + packId, 'NOT_FOUND');

        const ts = stamp();
        const title = patch.title !== undefined ? String(patch.title ?? '') : current.title;
        const body = patch.body !== undefined ? String(patch.body ?? '') : current.body;
        const tags = patch.tags !== undefined ? (Array.isArray(patch.tags) ? patch.tags : []) : current.tags;
        const aiDisclosure = patch.aiDisclosure !== undefined ? (patch.aiDisclosure === false ? 0 : 1) : (current.aiDisclosure ? 1 : 0);
        const coverFile = patch.coverFile !== undefined ? (patch.coverFile ?? null) : current.coverFile;
        const preflight = patch.preflight !== undefined ? patch.preflight : current.preflight;

        db.prepare(`UPDATE publish_packs SET
          title=?, body=?, tags=?, ai_disclosure=?, cover_file=?, preflight=?, updated=?
          WHERE id=?`).run(
          title,
          body,
          JSON.stringify(tags),
          aiDisclosure,
          coverFile,
          JSON.stringify(preflight ?? {}),
          ts,
          current.id
        );
        emit('publish-pack-updated', `publish/${current.platform}/${current.id}`, null, actor);
        return hydratePack(db.prepare('SELECT * FROM publish_packs WHERE id=?').get(current.id));
      });
    },

    deletePack(packId, { actor = null } = {}) {
      return transaction(db, () => {
        const current = hydratePack(db.prepare('SELECT * FROM publish_packs WHERE id=?').get(String(packId ?? '')));
        need(current, '找不到指定的发行包：' + packId, 'NOT_FOUND');

        const linked = db.prepare('SELECT * FROM publish_records WHERE pack_id=?').all(current.id).map(hydrateRecord);
        const blocking = linked.filter(r => r.state === 'published' || IN_FLIGHT_PUBLISH_STATES.includes(r.state));
        if (blocking.length) {
          throw new ProjectError(
            'CONFLICT',
            `该发行包关联了 ${blocking.length} 条进行中或已发布的记录（${blocking.map(r => `${r.id}:${r.state}`).join('、')}），为避免丢失发布台账不能删除；请先取消未发布任务或直接重做生成新包。`,
            {
              packId: current.id,
              blockingRecords: blocking.map(r => ({ id: r.id, state: r.state, workUrl: r.workUrl }))
            }
          );
        }

        if (linked.length) {
          db.prepare('DELETE FROM publish_records WHERE pack_id=?').run(current.id);
        }
        db.prepare('DELETE FROM publish_packs WHERE id=?').run(current.id);
        emit('publish-pack-deleted', `publish/${current.platform}/${current.id}`, null, actor);
        return { deleted: true, pack: current, removedRecordCount: linked.length };
      });
    },

    listPacks({ episode = undefined, platform = null, mediaId = null } = {}) {
      const clauses = [];
      const params = [];
      if (episode !== undefined) {
        if (episode === null) clauses.push('episode IS NULL');
        else { clauses.push('episode=?'); params.push(Number(episode)); }
      }
      if (platform) { clauses.push('platform=?'); params.push(String(platform)); }
      if (mediaId) { clauses.push('media_id=?'); params.push(String(mediaId)); }
      const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
      return db.prepare(`SELECT * FROM publish_packs${where} ORDER BY created DESC, rowid DESC`).all(...params).map(hydratePack);
    },

    getRecord(recordId) {
      if (!recordId) return null;
      return hydrateRecord(db.prepare('SELECT * FROM publish_records WHERE id=?').get(String(recordId)));
    },

    listRecords({ episode = undefined, platform = null, packId = null, mediaId = null, states = null } = {}) {
      const clauses = [];
      const params = [];
      if (episode !== undefined) {
        if (episode === null) clauses.push('episode IS NULL');
        else { clauses.push('episode=?'); params.push(Number(episode)); }
      }
      if (platform) { clauses.push('platform=?'); params.push(String(platform)); }
      if (packId) { clauses.push('pack_id=?'); params.push(String(packId)); }
      if (mediaId) { clauses.push('media_id=?'); params.push(String(mediaId)); }
      if (Array.isArray(states) && states.length) {
        clauses.push(`state IN (${states.map(() => '?').join(',')})`);
        params.push(...states);
      }
      const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
      return db.prepare(`SELECT * FROM publish_records${where} ORDER BY updated DESC, rowid DESC`).all(...params).map(hydrateRecord);
    },

    reserve({
      packId,
      channel,
      provider = null,
      accountId = null,
      accountName = null,
      initialState = null,
      operationId = null,
      userConfirmation = null,
      scheduledAt = null,
      handoff = null,
      note = null,
      allowRepublish = false,
      actor = null
    }) {
      need(PUBLISH_CHANNELS.includes(channel), 'channel 须为 local_pack / browser_draft / mcp_relay');
      const state = initialState ?? (channel === 'mcp_relay' ? 'reserved' : channel === 'browser_draft' ? 'awaiting_user' : 'packed');
      need(PUBLISH_STATES.includes(state), '无效的初始发布状态：' + state);

      return transaction(db, () => {
        const pack = hydratePack(db.prepare('SELECT * FROM publish_packs WHERE id=?').get(String(packId ?? '')));
        need(pack, '找不到指定的发行包：' + packId, 'NOT_FOUND');

        const accountKey = normalizeAccountKey(accountId, accountName);

        // Idempotent replay by operationId.
        if (operationId) {
          const existingOp = hydrateRecord(db.prepare('SELECT * FROM publish_records WHERE operation_id=?').get(String(operationId)));
          if (existingOp) {
            if (existingOp.packId !== pack.id || existingOp.channel !== channel || existingOp.platform !== pack.platform || existingOp.accountKey !== accountKey) {
              throw new ProjectError('OPERATION_REUSED', '该 operationId 已用于不同的发布目标，请更换新的 operationId', { existingRecordId: existingOp.id });
            }
            return { duplicate: true, reserved: false, record: existingOp, pack };
          }
        }

        // Anti-duplicate protection: never allow concurrent in-flight/unknown publish for same media+platform+account.
        const inFlight = db.prepare(
          `SELECT * FROM publish_records WHERE media_id=? AND platform=? AND account_key=? AND state IN (${IN_FLIGHT_PUBLISH_STATES.map(() => '?').join(',')}) ORDER BY updated DESC LIMIT 1`
        ).get(pack.mediaId, pack.platform, accountKey, ...IN_FLIGHT_PUBLISH_STATES);
        if (inFlight) {
          const rec = hydrateRecord(inFlight);
          throw new ProjectError(
            'CONFLICT',
            `该版本在 ${pack.platform}（账号：${rec.accountName || rec.accountId || '默认'}）已有进行中/待核对的发布记录（${rec.id}，状态：${rec.state}）。请先回查或结束原记录，禁止重复发布。`,
            { existingRecord: rec }
          );
        }

        if (!allowRepublish && channel !== 'local_pack') {
          const alreadyPublished = db.prepare(
            `SELECT * FROM publish_records WHERE media_id=? AND platform=? AND account_key=? AND state='published' ORDER BY updated DESC LIMIT 1`
          ).get(pack.mediaId, pack.platform, accountKey);
          if (alreadyPublished) {
            const rec = hydrateRecord(alreadyPublished);
            throw new ProjectError(
              'CONFLICT',
              `该版本已在 ${pack.platform}（账号：${rec.accountName || rec.accountId || '默认'}）发布过（${rec.workUrl || rec.id}）。如确需重发，请显式传 allowRepublish=true。`,
              { existingRecord: rec }
            );
          }
        }

        const id = 'pub_' + randomUUID().replace(/-/g, '').slice(0, 12);
        const ts = stamp();
        db.prepare(`INSERT INTO publish_records(
          id, pack_id, episode, media_id, platform, channel, provider, account_key, account_id, account_name,
          state, operation_id, user_confirmation, scheduled_at, handoff, note, created, updated, actor
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          id,
          pack.id,
          pack.episode ?? null,
          pack.mediaId,
          pack.platform,
          channel,
          provider ?? null,
          accountKey,
          accountId ?? null,
          accountName ?? null,
          state,
          operationId ?? null,
          userConfirmation ?? null,
          scheduledAt ?? null,
          handoff ? JSON.stringify(handoff) : null,
          note ?? null,
          ts,
          ts,
          actor ?? null
        );
        emit('publish-reserved', `publish/${pack.platform}/${id}`, null, actor);
        return {
          duplicate: false,
          reserved: state === 'reserved' || state === 'awaiting_user',
          record: hydrateRecord(db.prepare('SELECT * FROM publish_records WHERE id=?').get(id)),
          pack
        };
      });
    },

    updateRecord(recordId, patch = {}, actor = null) {
      return transaction(db, () => {
        const current = hydrateRecord(db.prepare('SELECT * FROM publish_records WHERE id=?').get(String(recordId ?? '')));
        need(current, '找不到指定的发布记录：' + recordId, 'NOT_FOUND');

        const nextState = patch.state ?? current.state;
        need(PUBLISH_STATES.includes(nextState), '无效的发布状态：' + nextState);
        const allowed = ALLOWED_TRANSITIONS[current.state];
        if (!allowed?.has(nextState)) {
          throw new ProjectError(
            'CONFLICT',
            `发布记录 ${current.id} 当前为 ${current.state}，不能直接转为 ${nextState}`,
            { recordId: current.id, currentState: current.state, requestedState: nextState }
          );
        }

        const ts = stamp();
        const externalFlowId = patch.externalFlowId !== undefined ? (patch.externalFlowId || null) : current.externalFlowId;
        const externalTaskId = patch.externalTaskId !== undefined ? (patch.externalTaskId || null) : current.externalTaskId;
        const externalRecordId = patch.externalRecordId !== undefined ? (patch.externalRecordId || null) : current.externalRecordId;
        const scheduledAt = patch.scheduledAt !== undefined ? (patch.scheduledAt || null) : current.scheduledAt;
        const handoff = patch.handoff !== undefined ? patch.handoff : current.handoff;
        const workUrl = patch.workUrl !== undefined ? (patch.workUrl || null) : current.workUrl;
        const externalWorkId = patch.externalWorkId !== undefined ? (patch.externalWorkId || null) : current.externalWorkId;
        const metrics = patch.metrics !== undefined ? patch.metrics : current.metrics;
        const errorMessage = patch.errorMessage !== undefined ? (patch.errorMessage || null) : current.errorMessage;
        const note = patch.note !== undefined ? (patch.note || null) : current.note;
        const publishedAt = nextState === 'published' ? (current.publishedAt || patch.publishedAt || ts) : current.publishedAt;

        db.prepare(`UPDATE publish_records SET
          state=?, scheduled_at=?, external_flow_id=?, external_task_id=?, external_record_id=?,
          handoff=?, work_url=?, external_work_id=?, metrics=?, error_message=?, note=?, updated=?, published_at=?
          WHERE id=?`).run(
          nextState,
          scheduledAt,
          externalFlowId,
          externalTaskId,
          externalRecordId,
          handoff ? JSON.stringify(handoff) : null,
          workUrl,
          externalWorkId,
          metrics ? JSON.stringify(metrics) : null,
          errorMessage,
          note,
          ts,
          publishedAt,
          current.id
        );
        emit('publish-updated', `publish/${current.platform}/${current.id}`, null, actor);
        return hydrateRecord(db.prepare('SELECT * FROM publish_records WHERE id=?').get(current.id));
      });
    }
  };
}
