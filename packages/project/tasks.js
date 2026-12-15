// Tasks: created by the user, claimed by a host under a lease, closed by a receipt.
// Every claim is an attempt; a receipt names its attempt's lease and the task's input version.
import { randomBytes, randomUUID } from 'node:crypto';

export const taskSchema = `
  CREATE TABLE IF NOT EXISTS tasks(
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, target TEXT NOT NULL, input_base TEXT REFERENCES revisions(id),
    instructions TEXT NOT NULL, capability TEXT NOT NULL, created TEXT NOT NULL, created_by TEXT,
    cancelled TEXT, cancelled_by TEXT
  );
  CREATE TABLE IF NOT EXISTS attempts(
    task TEXT NOT NULL REFERENCES tasks(id), attempt INTEGER NOT NULL, holder TEXT NOT NULL,
    lease TEXT NOT NULL UNIQUE, started TEXT NOT NULL, expires INTEGER NOT NULL, ended TEXT,
    PRIMARY KEY(task, attempt)
  );
  CREATE TABLE IF NOT EXISTS receipts(
    seq INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL REFERENCES tasks(id), attempt INTEGER NOT NULL,
    holder TEXT NOT NULL, revision TEXT NOT NULL REFERENCES revisions(id), status TEXT NOT NULL,
    operation TEXT, request TEXT NOT NULL, created TEXT NOT NULL, UNIQUE(task, operation)
  );
`;

const LEASE_MIN = 30, LEASE_MAX = 3600, LEASE_DEFAULT = 600;

export function createTaskStore({ db, transaction, record, current, emit, boardTarget, hash, now, ProjectError, contentTarget }) {
  const task = id => db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
  const latestAttempt = id => db.prepare('SELECT * FROM attempts WHERE task=? ORDER BY attempt DESC LIMIT 1').get(id);
  const liveAttempt = id => {
    const a = latestAttempt(id);
    return a && !a.ended && a.expires > now() ? a : null;
  };
  const leaseSeconds = value => {
    const s = value == null ? LEASE_DEFAULT : Number(value);
    if (!Number.isSafeInteger(s) || s < LEASE_MIN || s > LEASE_MAX) throw new ProjectError('INVALID', `租约时长须为 ${LEASE_MIN}–${LEASE_MAX} 秒`);
    return s;
  };
  const need = (row, id) => { if (!row) throw new ProjectError('NOT_FOUND', '找不到任务：' + id); return row; };

  function view(row) {
    const accepted = current(row.target);
    const ever = new Set(db.prepare('SELECT revision FROM approvals WHERE target=?').all(row.target).map(r => r.revision));
    const receipts = db.prepare('SELECT seq, attempt, holder, revision, status, created FROM receipts WHERE task=? ORDER BY seq').all(row.id)
      .map(r => ({ ...r, revisionState: r.revision === accepted ? 'accepted' : ever.has(r.revision) ? 'superseded' : 'candidate' }));
    const attempt = latestAttempt(row.id);
    const live = attempt && !attempt.ended && attempt.expires > now();
    const delivered = receipts.find(r => r.status === 'accepted');
    let status;
    if (receipts.some(r => r.revisionState !== 'candidate')) status = 'done';
    else if (row.cancelled) status = 'cancelled';
    else if (delivered) status = 'waiting_author';
    else if (live) status = 'claimed';
    else status = 'queued';
    return {
      id: row.id, kind: row.kind, target: row.target, inputBase: row.input_base, inputIsCurrent: row.input_base === accepted,
      instructions: row.instructions, capability: row.capability, created: row.created, createdBy: row.created_by,
      cancelled: row.cancelled, status, assignee: row.assignee ?? null,
      // Routing fixed when the latest attempt was claimed; later settings changes do not touch it.
      preferences: row.preferences ? JSON.parse(row.preferences) : null, skipPreferences: Boolean(row.skip_preferences),
      routing: attempt?.snapshot ? JSON.parse(attempt.snapshot) : null,
      attempts: attempt?.attempt ?? 0,
      lease: live ? { holder: attempt.holder, attempt: attempt.attempt, expires: new Date(attempt.expires).toISOString() } : null,
      result: delivered?.revision ?? null,
      receipts
    };
  }

  return {
    // kind: which content the task produces (outline, assets, episode, story_state, blocking, storyboard; board = legacy Markdown).
    createTask({ episode = null, kind = 'board', instructions, capability = 'text', actor = null, assignee = null, skipPreferences = false }) {
      if (typeof instructions !== 'string' || !instructions.trim() || instructions.length > 20000) {
        throw new ProjectError('INVALID', '任务说明须为 1–20000 字的文本');
      }
      const target = kind === 'board' ? boardTarget(episode) : contentTarget(kind, episode);
      return transaction(db, () => {
        const id = randomUUID();
        db.prepare('INSERT INTO tasks(id,kind,target,input_base,instructions,capability,created,created_by,assignee,skip_preferences) VALUES (?,?,?,?,?,?,?,?,?,?)')
          .run(id, kind, target, current(target), instructions, capability, new Date(now()).toISOString(), actor, assignee, Number(skipPreferences));
        emit('task-created', target, null, actor, id);
        return view(task(id));
      });
    },
    task: id => view(need(task(id), id)),
    tasks: ({ open = false } = {}) => {
      const all = db.prepare('SELECT * FROM tasks ORDER BY rowid').all().map(view);
      return open ? all.filter(t => t.status === 'queued' || t.status === 'claimed') : all;
    },
    // Same holder re-claiming a live lease gets the same lease back, extended.
    claimTask(id, { holder, leaseSeconds: seconds, snapshot = null, preferencesFor = null, takeover = false } = {}) {
      if (!holder) throw new ProjectError('FORBIDDEN', '只有宿主可以领取任务');
      const span = leaseSeconds(seconds) * 1000;
      return transaction(db, () => {
        let row;
        if (id) row = need(task(id), id);
        else {
          row = db.prepare('SELECT * FROM tasks WHERE cancelled IS NULL ORDER BY rowid').all()
            .find(t => {
              if (t.assignee && 'agent:' + t.assignee !== holder) return false;
              const v = view(t);
              return v.status === 'queued' || (v.status === 'claimed' && (v.lease.holder === holder || takeover));
            });
          if (!row) return null;
        }
        const status = view(row).status;
        if (row.assignee && 'agent:' + row.assignee !== holder) {
          throw new ProjectError('TASK_ROUTED', `这个任务指定由 ${row.assignee} 处理，请回到 ${row.assignee} 继续`, { assignee: row.assignee });
        }
        if (status === 'cancelled') throw new ProjectError('TASK_CLOSED', '任务已取消');
        if (status === 'done' || status === 'waiting_author') throw new ProjectError('TASK_CLOSED', '任务已交付，等待或已完成采纳');
        const live = liveAttempt(row.id);
        let attempt;
        if (live && live.holder === holder) {
          db.prepare('UPDATE attempts SET expires=? WHERE task=? AND attempt=?').run(now() + span, row.id, live.attempt);
          attempt = { ...live, expires: now() + span };
        } else {
          if (live && live.holder !== holder && !takeover) {
            throw new ProjectError('TASK_TAKEN', '任务已被其他宿主领取', { holder: live.holder, expires: new Date(live.expires).toISOString() });
          }
          const prev = latestAttempt(row.id);
          if (prev && !prev.ended) db.prepare('UPDATE attempts SET ended=? WHERE task=? AND attempt=?').run(live && takeover ? 'takeover' : 'expired', row.id, prev.attempt);
          attempt = { task: row.id, attempt: (prev?.attempt ?? 0) + 1, holder, lease: 'obl_' + randomBytes(24).toString('base64url'),
            started: new Date(now()).toISOString(), expires: now() + span };
          db.prepare('INSERT INTO attempts(task,attempt,holder,lease,started,expires,snapshot) VALUES (?,?,?,?,?,?,?)')
            .run(attempt.task, attempt.attempt, attempt.holder, attempt.lease, attempt.started, attempt.expires,
              snapshot ? JSON.stringify(snapshot) : null);
          emit(live && takeover ? 'task-takeover' : 'task-claimed', row.target, null, holder, row.id);
        }
        if (row.preferences == null && preferencesFor) {
          row.preferences = JSON.stringify(row.skip_preferences ? [] : preferencesFor(row.kind));
          db.prepare('UPDATE tasks SET preferences=? WHERE id=?').run(row.preferences, row.id);
        }
        return { task: view(row), leaseToken: attempt.lease, attempt: attempt.attempt, leaseExpires: new Date(attempt.expires).toISOString() };
      });
    },
    renewTask(id, { holder, leaseToken, leaseSeconds: seconds }) {
      const span = leaseSeconds(seconds) * 1000;
      return transaction(db, () => {
        const row = need(task(id), id);
        const live = liveAttempt(id);
        if (!live || live.lease !== leaseToken || live.holder !== holder) throw new ProjectError('LEASE_EXPIRED', '租约已失效，请重新领取');
        if (row.cancelled) throw new ProjectError('TASK_CLOSED', '任务已取消');
        db.prepare('UPDATE attempts SET expires=? WHERE task=? AND attempt=?').run(now() + span, id, live.attempt);
        return { task: view(row), leaseExpires: new Date(now() + span).toISOString() };
      });
    },
    releaseTask(id, { holder, leaseToken }) {
      return transaction(db, () => {
        const row = need(task(id), id);
        const live = liveAttempt(id);
        if (!live || live.lease !== leaseToken || live.holder !== holder) throw new ProjectError('LEASE_EXPIRED', '租约已失效');
        db.prepare("UPDATE attempts SET ended='released' WHERE task=? AND attempt=?").run(id, live.attempt);
        emit('task-released', row.target, null, holder, id);
        return view(row);
      });
    },
    cancelTask(id, { actor }) {
      return transaction(db, () => {
        const row = need(task(id), id);
        if (row.cancelled) return view(row);
        if (view(row).status === 'done') throw new ProjectError('TASK_CLOSED', '任务已完成，不能取消');
        db.prepare('UPDATE tasks SET cancelled=?, cancelled_by=? WHERE id=?').run(new Date(now()).toISOString(), actor, id);
        db.prepare("UPDATE attempts SET ended='cancelled' WHERE task=? AND ended IS NULL").run(id);
        emit('task-cancelled', row.target, null, actor, id);
        return view(task(id));
      });
    },
    // A receipt from a live lease delivers the task. A receipt from an expired or
    // superseded lease of the same task is kept as a candidate marked "late" for checking.
    // Neither can change the accepted version.
    completeTask(id, { holder, leaseToken, inputBase = null, bytes, operationId, validate }) {
      return transaction(db, () => {
        const row = need(task(id), id);
        const request = hash(JSON.stringify([leaseToken, inputBase, hash(bytes)]));
        if (operationId != null) {
          if (typeof operationId !== 'string' || !/^[\w.:-]{1,200}$/.test(operationId)) throw new ProjectError('INVALID', '操作编号格式无效');
          const prior = db.prepare('SELECT * FROM receipts WHERE task=? AND operation=?').get(id, operationId);
          if (prior) {
            if (prior.request !== request) throw new ProjectError('OPERATION_REUSED', '同一操作编号已用于不同回执');
            return { task: view(row), revision: prior.revision, receipt: prior.status };
          }
        }
        if (inputBase !== row.input_base) {
          throw new ProjectError('INVALID', '回执的输入版本与任务不符', { expected: row.input_base, received: inputBase });
        }
        const attempt = db.prepare('SELECT * FROM attempts WHERE task=? AND lease=?').get(id, leaseToken);
        if (!attempt || attempt.holder !== holder) throw new ProjectError('LEASE_INVALID', '租约不属于这个任务或这个宿主');
        if (row.cancelled) throw new ProjectError('TASK_CLOSED', '任务已取消，回执未登记');
        const status = view(row).status;
        const live = !attempt.ended && attempt.expires > now() && status === 'claimed';
        validate?.();
        const revision = record(row.target, row.input_base, bytes, holder);
        const receipt = live ? 'accepted' : 'late';
        db.prepare('INSERT INTO receipts(task,attempt,holder,revision,status,operation,request,created) VALUES (?,?,?,?,?,?,?,?)')
          .run(id, attempt.attempt, holder, revision.id, receipt, operationId ?? null, request, new Date(now()).toISOString());
        if (live) db.prepare("UPDATE attempts SET ended='delivered' WHERE task=? AND attempt=?").run(id, attempt.attempt);
        emit(live ? 'task-delivered' : 'task-late-receipt', row.target, revision.id, holder, id);
        return { task: view(task(id)), revision: revision.id, receipt };
      });
    }
  };
}
