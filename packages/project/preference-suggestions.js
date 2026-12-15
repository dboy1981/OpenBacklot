// Suggest only from people's recorded feedback. Rules are anchored so that a negation,
// exception or extra condition cannot silently turn into an unconditional recommendation.
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { parseSlot } from './media.js';
import { preferenceStage, preferenceStages, preferenceStore } from './preferences.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);
const clean = s => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '').replace(/[。！!，,、；;]+$/u, '');
const issue = /超时|逾時|重试|重試|限流|额度|余额|接口|订单|结果未知|生成失败|黑[场屏帧]|花屏|穿帮|接不上|左右手|不同步|音画错位|崩溃|报错|timeout|rate.limit|network.error|\b[45]\d\d\b/iu;
const directions = [
  [/^(?:镜头|画面)?(?:太[抖晃]了?|晃动太大|抖动太大|(?:请)?稳(?:一点|一些|点))$/u, '减少镜头晃动'], 
  [/^(?:(?:对白|对话)(?:时|镜头|戏|场景)?)(?:太[抖晃]了?|[别少]晃(?:动)?|不要(?:再)?[抖晃](?:动)?|(?:请|尽量|优先)?(?:用|使用|采用)?固定(?:机位|镜头))$/u, '对白镜头优先使用固定机位'],
  [/^(?:(?:对白|对话)(?:时|镜头|戏|场景)?)(?:请|优先)?(?:用|使用|采用)?手持(?:机位|镜头|拍摄)?$/u, '对白镜头优先使用手持拍摄'],
  [/^(?:剪辑|切镜|转场)(?:太快了?|(?:请|再)?慢(?:一点|一些|点)|放慢(?:节奏)?)$/u, '放慢切镜节奏'],
  [/^(?:剪辑|切镜|转场)(?:太慢了?|(?:请|再)?快(?:一点|一些|点)|加快(?:节奏)?)$/u, '加快切镜节奏'],
  [/^(?:配音|对白|旁白)(?:的)?语速(?:太快了?|(?:再)?慢(?:一点|一些|点))$/u, '放慢语速'],
  [/^(?:色彩)?饱和度(?:太高了?|(?:再)?低(?:一点|一些|点))$/u, '降低画面饱和度']
];
function classify(text) {
  const normalized = clean(text).replace(/^(?:这[一]?镜|第[0-9一二三四五六七八九十]+镜)[，,:：]?/u, '');
  if (issue.test(normalized)) return null;
  for (const [pattern, rule] of directions) if (pattern.test(normalized)) return { key: rule, rule };
  // For other directions, match only repeated wording and keep the original qualification intact.
  if (normalized.length < 4 || !/优先|喜欢|希望|保留|保持|尽量|请用|使用|少用|多用|不要|以后|留白|用固定|固定机位|减少|增加|避免|放慢|加快/u.test(normalized)) return null;
  return { key: normalized, rule: text.trim() };
}

export const suggestionSchema = `
  CREATE TABLE suggestion_reviews(key TEXT PRIMARY KEY, receipt TEXT NOT NULL, decision TEXT NOT NULL, evidence TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS receipts_by_revision ON receipts(revision);
  CREATE TABLE suggestion_receipts(id TEXT PRIMARY KEY, signature TEXT NOT NULL, result TEXT NOT NULL);
  CREATE TABLE suggestion_settings(id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL);
`;

function feedbackRows(db, targetInfo) {
  const rows = [];
  for (const r of db.prepare("SELECT r.seq,r.target,r.revision,r.note,r.created,t.id AS task,t.created_by AS creator FROM reviews r LEFT JOIN receipts c ON c.seq=(SELECT MIN(seq) FROM receipts WHERE revision=r.revision) LEFT JOIN tasks t ON t.id=c.task WHERE r.actor='user:web' AND r.note IS NOT NULL").all()) {
    const t = targetInfo(r.target);
    const stage = preferenceStage(t.kind);
    if (!Object.hasOwn(preferenceStages, stage)) continue;
    // A plan can dispatch another task ID for the same rejected step.
    const unit = !r.task ? r.target : r.creator?.startsWith('plan:') ? r.creator + '/' + r.target : 'task:' + r.task;
    rows.push({ id: 'review-' + r.seq, unit, label: [t.episode && '第 ' + t.episode + ' 集', preferenceStages[stage], r.task && '任务 ' + r.task.slice(0,8)].filter(Boolean).join(' · '),
      version: r.revision, stage, text: r.note, created: r.created });
  }
  const media = db.prepare(`SELECT e.*,m.slot,m.number,m.digest,m.inputs FROM (
    SELECT 'note-'||id AS id,media,text,created,start FROM notes WHERE actor='user:web'
    UNION ALL SELECT 'decision-'||seq,media,note,created,NULL FROM media_decisions WHERE actor='user:web' AND note IS NOT NULL
  ) e JOIN media m ON m.id=e.media`).all();
  for (const r of media) {
    const slot = parseSlot(r.slot);
    if (!slot?.kind) continue;
    const unit = r.slot.slice(0,r.slot.lastIndexOf('/'));
    const seq = r.inputs && JSON.parse(r.inputs)?.seq;
    const label = slot.scope === 'asset' ? slot.name : '第 ' + slot.episode + ' 集' +
      (slot.scope === 'shot' ? ' · 镜头 ' + (seq ?? slot.shotId) : ' · 成片');
    rows.push({ id: r.id, unit, digest: r.digest, label, version: r.media, number: r.number, start: r.start,
      stage: slot.kind === 'audio' ? 'voice' : slot.kind, text: r.text, created: r.created });
  }
  return rows.sort((a,b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
}

export function feedbackSuggestions(projectId, rows) {
  const groups = new Map();
  for (const row of rows) {
    const hit = classify(row.text);
    if (!hit) continue;
    const id = hash([projectId, row.stage, hit.key]);
    if (!groups.has(id)) groups.set(id, { id, stage: row.stage, rule: hit.rule, scope: 'project', evidence: [] });
    groups.get(id).evidence.push(row);
  }
  return [...groups.values()].flatMap(group => {
    const count = independentSources(group.evidence);
    return count >= 2 ? [{ ...group, count }] : [];
  });
}

export function independentSources(evidence) {
  // Any two counted units must also have independent source material. A shared
  // preview copied across three shots cannot supply three independent examples.
  const sourcesByUnit = new Map();
  for (const e of evidence) {
    if (!sourcesByUnit.has(e.unit)) sourcesByUnit.set(e.unit, new Set());
    sourcesByUnit.get(e.unit).add(e.digest ?? e.unit);
  }
  const assigned = new Map();
  function assign(unit, visited) {
    for (const source of sourcesByUnit.get(unit)) {
      if (visited.has(source)) continue;
      visited.add(source);
      if (!assigned.has(source) || assign(assigned.get(source), visited)) {
        assigned.set(source, unit);
        return true;
      }
    }
    return false;
  }
  for (const unit of sourcesByUnit.keys()) assign(unit, new Set());
  return assigned.size;
}

export const eligibleAgentFeedback = text => Boolean(text?.trim()) && !issue.test(text) &&
  !/仅限[本这][次镜]|只[有在限]?[本这][一]?次|只改这[一]?镜|仅这[一]?镜/u.test(text);

// Only read confirmed preferences in other registered works; do not open their runtime or migrate them.
export function promotionSuggestions(project, entries, globalRules) {
  const signature = p => hash(['promotion', p.stage, clean(p.rule), clean(p.condition)]);
  const saved = new Set(globalRules.flatMap(p => [signature(p), p.id]));
  const groups = new Map();
  const collect = (p, entry) => {
    const id = signature(p);
    if (!p.enabled || saved.has(id)) return;
    if (!groups.has(id)) groups.set(id, { id, stage: p.stage, rule: p.rule, condition: p.condition, scope: 'global', evidence: [] });
    const group = groups.get(id);
    if (!group.evidence.some(e => e.unit === entry.id)) group.evidence.push({ id: p.id, version: p.version, unit: entry.id, label: entry.title, text: p.rule });
  };
  const here = { id: project.manifest.projectId, title: project.manifest.title };
  for (const p of project.preferences.list()) collect(p, here);
  if (!groups.size) return [];
  for (const entry of entries) {
    if (entry.id === here.id) continue;
    let db;
    try {
      db = new DatabaseSync(path.join(entry.path, '.openbacklot/project.sqlite'), { readOnly: true });
      if (db.prepare('SELECT id FROM project').get()?.id !== entry.id || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='creative_preferences'").get()) continue;
      const hasSettings = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='suggestion_settings'").get();
      if (hasSettings && db.prepare('SELECT enabled FROM suggestion_settings').get()?.enabled === 0) continue;
      for (const p of preferenceStore(db).list()) if (groups.has(signature(p))) collect(p, entry);
    } catch (e) {
      if (!['ERR_SQLITE_ERROR','ENOENT','EACCES'].includes(e.code)) throw e;
    } finally { db?.close(); }
  }
  return [...groups.values()].filter(g => g.evidence.length >= 2).map(g => ({ ...g, count: g.evidence.length }));
}

export function suggestionStore(db, { targetInfo, ProjectError, transaction, emit }) {
  const enabled = () => db.prepare('SELECT enabled FROM suggestion_settings').get()?.enabled !== 0;
  return {
    enabled,
    receipt(id, signature) {
      const row = db.prepare('SELECT * FROM suggestion_receipts WHERE id=?').get(id);
      if (!row) return null;
      if (row.signature !== signature) throw new ProjectError('CONFLICT', '操作编号已用于其他修改');
      return JSON.parse(row.result);
    },
    configure(value) {
      if (typeof value !== 'boolean') throw new ProjectError('INVALID', '请指定是否整理反馈');
      db.prepare('INSERT OR REPLACE INTO suggestion_settings VALUES(1,?)').run(Number(value));
    },
    changed: () => emit('feedback-analysis', 'preferences', null, 'host:cindy'),
    handledEvidence: () => new Set(db.prepare('SELECT evidence FROM suggestion_reviews').all().flatMap(r => JSON.parse(r.evidence).map(e => e[1]))),
    analyses: () => db.prepare('SELECT * FROM feedback_analyses ORDER BY rowid').all().map(r => JSON.parse(r.result)),
    recordAnalysis(id, result) {
      db.prepare('INSERT OR IGNORE INTO feedback_analyses VALUES(?,?)').run(id, JSON.stringify(result));
    },
    rows: () => feedbackRows(db, targetInfo),
    dismissed: () => new Set(db.prepare('SELECT key FROM suggestion_reviews').all().map(r => r.key)),
    resolve({ items, preference, workspaceFile, actor, action, receipt, signature }) {
      // Both the preference and its evidence receipts commit on one SQLite connection.
      if (workspaceFile) db.prepare('ATTACH DATABASE ? AS pref_workspace').run(workspaceFile);
      try {
        return transaction(db, () => {
          const find = db.prepare('SELECT receipt FROM suggestion_reviews WHERE key=?');
          for (const item of items) if (find.get(item.id)) throw new ProjectError('CONFLICT','建议已处理，请刷新');
          if (!enabled()) throw new ProjectError('CONFLICT','本作品已关闭整理');
          const saved = preference ? preferenceStore(db, ProjectError, workspaceFile ? 'pref_workspace' : 'main').save(preference, actor) : null;
          const record = db.prepare('INSERT INTO suggestion_reviews VALUES(?,?,?,?)');
          for (const item of items) record.run(item.id, receipt, action, JSON.stringify(item.evidence.map(e => [e.unit,e.id,e.version])));
          const result = { action, preference: saved && { ...saved, scope: workspaceFile ? 'global' : 'project' } };
          db.prepare('INSERT INTO suggestion_receipts VALUES(?,?,?)').run(receipt, signature, JSON.stringify(result));
          return result;
        });
      } finally { if (workspaceFile) db.exec('DETACH DATABASE pref_workspace'); }
    }
  };
}
