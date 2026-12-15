// Production plans (主管计划): an ordered set of steps with dependencies, drafted by the Agent or the user,
// started only by the user with an explicit limit. Steps dispatch ordinary tasks; per-shot plans drive the media ledger.
// Everything lives in the project database, so after a restart the same plan, step and task are found again.
import { randomUUID } from 'node:crypto';

export const planSchema = `
  CREATE TABLE plans(id TEXT PRIMARY KEY, template TEXT NOT NULL, title TEXT NOT NULL, spec TEXT NOT NULL, state TEXT NOT NULL,
    reason TEXT, max_calls INTEGER, created TEXT NOT NULL, created_by TEXT, started TEXT, started_by TEXT, updated TEXT NOT NULL);
  CREATE TABLE plan_steps(plan TEXT NOT NULL REFERENCES plans(id), seq INTEGER NOT NULL, key TEXT NOT NULL, kind TEXT NOT NULL,
    episode INTEGER, label TEXT NOT NULL, depends TEXT NOT NULL, PRIMARY KEY(plan, seq));
  CREATE TABLE plan_dispatches(seq INTEGER PRIMARY KEY AUTOINCREMENT, plan TEXT NOT NULL REFERENCES plans(id), step INTEGER NOT NULL,
    task TEXT NOT NULL REFERENCES tasks(id), note TEXT, created TEXT NOT NULL);
  CREATE TABLE plan_events(seq INTEGER PRIMARY KEY AUTOINCREMENT, plan TEXT NOT NULL REFERENCES plans(id), type TEXT NOT NULL,
    detail TEXT, actor TEXT, created TEXT NOT NULL);
`;

export function createPlanStore({ db, transaction, emit, ProjectError, now, applyConsent }) {
  const stamp = () => new Date(now()).toISOString();
  const row = id => db.prepare('SELECT * FROM plans WHERE id=?').get(id);
  const shape = p => p && ({ id: p.id, template: p.template, title: p.title, spec: JSON.parse(p.spec), state: p.state, reason: p.reason,
    maxCalls: p.max_calls, created: p.created, createdBy: p.created_by, started: p.started, startedBy: p.started_by, updated: p.updated });
  const event = (plan, type, detail = null, actor = null) => {
    db.prepare('INSERT INTO plan_events(plan,type,detail,actor,created) VALUES (?,?,?,?,?)').run(plan, type, detail ? JSON.stringify(detail) : null, actor, stamp());
    emit('plan-' + type, 'plans/' + plan, null, actor);
  };
  const reportObservation = id => {
    const saved = db.prepare('SELECT revision, data FROM plan_report_observations WHERE plan=?').get(id);
    return saved ? {revision: saved.revision, data: JSON.parse(saved.data)} : null;
  };
  return {
    reportObservation,
    recordReportTiming(id, seconds, actor) {
      event(id, 'kickoff-page-time', {seconds}, actor);
    },
    saveReportObservation(id, expected, data) {
      return transaction(db, () => {
        if (!row(id)) throw new ProjectError('NOT_FOUND', '找不到这张制作单');
        const last = reportObservation(id);
        if (JSON.stringify(last?.data) === JSON.stringify(data)) return last;
        if ((last?.revision ?? 0) !== expected) throw new ProjectError('CONFLICT', '补录已由另一窗口更新，请重新打开报告');
        db.prepare(`INSERT INTO plan_report_observations(plan,revision,data) VALUES (?,1,?)
          ON CONFLICT(plan) DO UPDATE SET revision=revision+1, data=excluded.data`).run(id, JSON.stringify(data));
        return reportObservation(id);
      });
    },
    runnerChanged(id) { emit('plan-runner', 'plans/' + id, null, 'host:cindy'); },
    createPlan({ template, title, spec, steps, actor }) {
      return transaction(db, () => {
        const id = randomUUID();
        db.prepare('INSERT INTO plans(id,template,title,spec,state,created,created_by,updated) VALUES (?,?,?,?,?,?,?,?)')
          .run(id, template, title, JSON.stringify(spec), 'draft', stamp(), actor, stamp());
        steps.forEach((s, i) => db.prepare('INSERT INTO plan_steps VALUES (?,?,?,?,?,?,?)')
          .run(id, i + 1, s.key, s.kind, s.episode ?? null, s.label, JSON.stringify(s.depends ?? [])));
        event(id, 'drafted', { steps: steps.length }, actor);
        return shape(row(id));
      });
    },
    plan(id) {
      const p = row(id);
      if (!p) throw new ProjectError('NOT_FOUND', '找不到这个计划');
      return shape(p);
    },
    plans: () => db.prepare('SELECT * FROM plans ORDER BY created DESC, rowid DESC').all().map(shape),
    steps: id => db.prepare('SELECT * FROM plan_steps WHERE plan=? ORDER BY seq').all(id)
      .map(s => ({ seq: s.seq, key: s.key, kind: s.kind, episode: s.episode, label: s.label, depends: JSON.parse(s.depends) })),
    dispatches: id => db.prepare('SELECT * FROM plan_dispatches WHERE plan=? ORDER BY seq').all(id),
    events: (id, limit = 50) => db.prepare('SELECT * FROM plan_events WHERE plan=? ORDER BY seq DESC LIMIT ?').all(id, limit)
      .map(e => ({ type: e.type, detail: e.detail ? JSON.parse(e.detail) : null, actor: e.actor, created: e.created })),
    setPlan(id, patch, { event: type = null, detail = null, actor = null, consent = null } = {}) {
      return transaction(db, () => {
        const p = row(id);
        if (!p) throw new ProjectError('NOT_FOUND', '找不到这个计划');
        const next = { state: patch.state ?? p.state, reason: patch.reason !== undefined ? patch.reason : p.reason, max_calls: patch.maxCalls ?? p.max_calls,
          spec: patch.spec ? JSON.stringify(patch.spec) : p.spec, started: patch.started ?? p.started, started_by: patch.startedBy ?? p.started_by };
        const changed = next.state !== p.state || next.reason !== p.reason || next.max_calls !== p.max_calls || next.spec !== p.spec;
        if (consent) applyConsent(consent, actor);
        if (!changed && !type) return shape(p);
        db.prepare('UPDATE plans SET state=?, reason=?, max_calls=?, spec=?, started=?, started_by=?, updated=? WHERE id=?')
          .run(next.state, next.reason, next.max_calls, next.spec, next.started, next.started_by, stamp(), id);
        if (type) event(id, type, detail, actor);
        else if (next.state !== p.state) event(id, next.state, next.reason ? { reason: next.reason } : null, actor);
        return shape(row(id));
      });
    },
    // Record that a step handed out a task (one call against the plan's limit).
    dispatch(id, step, taskId, note = null) {
      db.prepare('INSERT INTO plan_dispatches(plan,step,task,note,created) VALUES (?,?,?,?,?)').run(id, step, taskId, note, stamp());
      event(id, 'dispatched', { step, task: taskId });
    }
  };
}
