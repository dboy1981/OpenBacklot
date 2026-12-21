import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTaskStore, taskSchema } from './tasks.js';
import { createMediaStore, mediaSchema, reviewSchema } from './media.js';
import { suggestionStore, suggestionSchema } from './preference-suggestions.js';
import { preferenceStore, preferenceSchema } from './preferences.js';
import { createPlanStore, planSchema } from './plans.js';
import { createProductionCost } from './production-cost.js';
import { createLineageStore, lineageSchema, lineageV21Schema, lineageV22Schema, lineageV23Schema, lineageV26Schema } from './lineage.js';
import { createPublishStore, publishSchema } from './publish.js';
import { POLICY_KEYS, normalizePolicy, validatePolicyPatch } from './policies.js';
export { createGlobalLibrary, LIBRARY_CATEGORIES } from './library.js';
export { shotSlot, assetSlot, episodeSlot, parseSlot, shotFolder, activeSlotCandidates, SHOT_SLOTS, ASSET_SLOTS, EPISODE_SLOTS, REFERENCE_ONLY } from './media.js';
export { DEFAULT_POLICIES, KICKOFF_PRESETS, POLICY_KEYS, computeDefaultMaxRetakes } from './policies.js';

const manifestName = 'openbacklot.json';
const databaseName = '.openbacklot/project.sqlite';
const folders = ['00-收件箱', '01-原稿', '02-设定库', '03-分集', '04-交付',
  '.openbacklot/history', '.openbacklot/staging', '.openbacklot/cache', '.openbacklot/annotations'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

// Errors carry a stable code so HTTP and MCP can report the same outcome.
export class ProjectError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    if (details) this.details = details;
  }
}
const conflict = (message, details) => new ProjectError('CONFLICT', message, details);

export function boardEpisode(target) {
  const match = /^03-分集\/E(\d{3,})\/分镜\.md$/u.exec(target);
  return match ? Number(match[1]) : null;
}

// Every versioned content kind and the file that holds its current version.
// Per-episode kinds live under 03-分集/E###/; whole-work kinds have one file.
const episodeFiles = { episode: '剧本.md', story_state: '剧情状态.json', blocking: '场面调度.json', storyboard: '分镜.json', board: '分镜.md' };
const workFiles = { director: '02-设定库/导演设定.json', outline: '03-分集/大纲.json', assets: '02-设定库/设定库.json' };
export const contentKinds = [...Object.keys(workFiles), ...Object.keys(episodeFiles)];

export function contentTarget(kind, episode) {
  if (Object.hasOwn(workFiles, kind)) return workFiles[kind];
  if (!Object.hasOwn(episodeFiles, kind)) throw new ProjectError('INVALID', '未知的内容类型：' + kind);
  if (!Number.isSafeInteger(episode) || episode < 1) throw new ProjectError('INVALID', '集数必须是正整数');
  return '03-分集/E' + String(episode).padStart(3, '0') + '/' + episodeFiles[kind];
}

export function targetInfo(target) {
  for (const [kind, file] of Object.entries(workFiles)) if (target === file) return { kind, episode: null };
  const match = /^03-分集\/E(\d{3,})\/(.+)$/u.exec(target);
  if (match) {
    const kind = Object.keys(episodeFiles).find(k => episodeFiles[k] === match[2]);
    if (kind) return { kind, episode: Number(match[1]) };
  }
  if (target.startsWith('01-原稿/')) return { kind: 'original', episode: null };
  return { kind: null, episode: null };
}

// Additive schema for format 1. Projects written by 0.1.0 gain these on open.
const schemaVersion = 33;
function migrate(db) {
  const version = () => db.prepare('PRAGMA user_version').get().user_version;
  if (version() >= schemaVersion) return;
  transaction(db, () => {
    if (version() < 2) migrateTo2(db);
    if (version() < 3) {
      db.exec('ALTER TABLE events ADD COLUMN task TEXT');
      db.exec(taskSchema);
      db.exec('PRAGMA user_version=3');
    }
    if (version() < 4) {
      // Routing: project overrides, material grants, task assignee and the snapshot taken at claim.
      db.exec(`
        ALTER TABLE tasks ADD COLUMN assignee TEXT;
        ALTER TABLE attempts ADD COLUMN snapshot TEXT;
        CREATE TABLE routing(capability TEXT PRIMARY KEY, value TEXT NOT NULL, updated TEXT NOT NULL, updated_by TEXT);
        CREATE TABLE grants(capability TEXT NOT NULL, provider TEXT NOT NULL, created TEXT NOT NULL, created_by TEXT,
          PRIMARY KEY(capability, provider));
        PRAGMA user_version=4;
      `);
    }
    if (version() < 5) {
      // Author decisions other than adoption: sending a version back with a note.
      db.exec(`
        CREATE TABLE reviews(seq INTEGER PRIMARY KEY AUTOINCREMENT, target TEXT NOT NULL, revision TEXT NOT NULL REFERENCES revisions(id),
          verdict TEXT NOT NULL, note TEXT, actor TEXT, created TEXT NOT NULL);
        PRAGMA user_version=5;
      `);
    }
    if (version() < 6) {
      // Media versions, generation records, per-slot grants and timecoded notes.
      db.exec(mediaSchema);
      db.exec('PRAGMA user_version=6');
    }
    if (version() < 7) {
      // Machine measurements, review records and resumable render jobs.
      db.exec(reviewSchema);
      db.exec('PRAGMA user_version=7');
    }
    if (version() < 8) {
      // Production plans: steps with dependencies, dispatched tasks, plan events.
      db.exec(planSchema);
      db.exec('PRAGMA user_version=8');
    }
    if (version() < 9) {
      db.exec(preferenceSchema);
      db.exec('ALTER TABLE tasks ADD COLUMN preferences TEXT; ALTER TABLE tasks ADD COLUMN skip_preferences INTEGER NOT NULL DEFAULT 0; PRAGMA user_version=9');
    }
    if (version() < 10) {
      db.exec(suggestionSchema);
      db.exec('PRAGMA user_version=10');
    }
    if (version() < 11) db.exec('CREATE TABLE feedback_analyses(id TEXT PRIMARY KEY, result TEXT NOT NULL); PRAGMA user_version=11');
    if (version() < 12) db.exec('CREATE TABLE supplied_media(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, file TEXT NOT NULL, size INTEGER NOT NULL); PRAGMA user_version=12');
    if (version() < 13) db.exec('CREATE TABLE image_permissions(id TEXT PRIMARY KEY, scope TEXT NOT NULL, created INTEGER NOT NULL); PRAGMA user_version=13');
    if (version() < 14) db.exec('CREATE TABLE shot_previz(slot TEXT PRIMARY KEY, media TEXT REFERENCES media(id), fingerprint TEXT NOT NULL, legend TEXT NOT NULL); PRAGMA user_version=14');
    if (version() < 15) db.exec('CREATE TABLE shot_options(name TEXT PRIMARY KEY, enabled INTEGER NOT NULL); PRAGMA user_version=15');
    if (version() < 16) db.exec('CREATE TABLE project_policies(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated TEXT NOT NULL, actor TEXT); PRAGMA user_version=16');
    if (version() < 17) {
      const noteCols = db.prepare('PRAGMA table_info(notes)').all().map(c => c.name);
      if (!noteCols.includes('at')) db.exec('ALTER TABLE notes ADD COLUMN at REAL');
      if (!noteCols.includes('strokes')) db.exec('ALTER TABLE notes ADD COLUMN strokes TEXT');
      if (!noteCols.includes('overlay_file')) db.exec('ALTER TABLE notes ADD COLUMN overlay_file TEXT');
      const mediaCols = db.prepare('PRAGMA table_info(media)').all().map(c => c.name);
      if (!mediaCols.includes('usable_ranges')) db.exec('ALTER TABLE media ADD COLUMN usable_ranges TEXT');
      db.exec('PRAGMA user_version=17');
    }
    if (version() < 18) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS checkpoints(
          scope TEXT PRIMARY KEY,
          episode INTEGER,
          plan_id TEXT,
          shot_id TEXT,
          seq INTEGER,
          use TEXT,
          stage TEXT NOT NULL,
          last_tool TEXT,
          task_id TEXT,
          generation_id TEXT,
          job_id TEXT,
          media_id TEXT,
          revision_id TEXT,
          session_id TEXT,
          boot_id TEXT,
          handoff_note TEXT,
          pending_card TEXT,
          summary TEXT,
          updated TEXT NOT NULL,
          updated_by TEXT
        );
        PRAGMA user_version=18;
      `);
    }
    if (version() < 19) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS gate_reviews(
          scope TEXT PRIMARY KEY,
          record TEXT NOT NULL,
          updated TEXT NOT NULL,
          actor TEXT
        );
        PRAGMA user_version=19;
      `);
    }
    if (version() < 20) {
      db.exec(lineageSchema);
      db.exec('PRAGMA user_version=20');
    }
    if (version() < 21) {
      db.exec(lineageV21Schema);
      db.exec('PRAGMA user_version=21');
    }
    if (version() < 22) {
      db.exec(lineageV22Schema);
      db.exec('PRAGMA user_version=22');
    }
    if (version() < 23) {
      db.exec(lineageV23Schema);
      db.exec('PRAGMA user_version=23');
    }
    if (version() < 24) db.exec(`
      CREATE TABLE plan_report_observations(plan TEXT PRIMARY KEY REFERENCES plans(id), revision INTEGER NOT NULL, data TEXT NOT NULL);
      PRAGMA user_version=24;
    `);
    if (version() < 25) db.exec(`
      ALTER TABLE generations ADD COLUMN token_receipts TEXT;
      PRAGMA user_version=25;
    `);
    if (version() < 26) {
      db.exec(lineageV26Schema);
      db.exec('PRAGMA user_version=26');
    }
    if (version() < 27) db.exec(`
      CREATE TABLE review_token_receipts (
        source TEXT NOT NULL, receipt_id TEXT NOT NULL, review_id TEXT NOT NULL REFERENCES media_reviews(id),
        total_tokens INTEGER NOT NULL CHECK(total_tokens >= 0), request_hash TEXT,
        PRIMARY KEY(source, receipt_id)
      );
      CREATE INDEX review_token_receipts_by_review ON review_token_receipts(review_id);
      PRAGMA user_version=27;
    `);
    if (version() < 28) db.exec(`
      CREATE TABLE IF NOT EXISTS cindy_turn_usage (
        id TEXT PRIMARY KEY, episode INTEGER, shot TEXT, stage TEXT NOT NULL, role TEXT NOT NULL,
        engine TEXT, model TEXT, reason TEXT NOT NULL, created TEXT NOT NULL,
        input INTEGER, output INTEGER, cache_read INTEGER, cache_write INTEGER
      );
      PRAGMA user_version=28;
    `);
    if (version() < 29) db.exec(`
      CREATE TABLE IF NOT EXISTS cindy_turn_context (
        turn_id TEXT PRIMARY KEY REFERENCES cindy_turn_usage(id), scope TEXT NOT NULL,
        generations INTEGER NOT NULL, reviews INTEGER NOT NULL
      );
      PRAGMA user_version=29;
    `);
    if (version() < 30) {
      db.exec(publishSchema);
      db.exec('PRAGMA user_version=30');
    }
    if (version() < 31) {
      const pubCols = db.prepare('PRAGMA table_info(publish_records)').all().map(c => c.name);
      if (!pubCols.includes('metrics')) db.exec('ALTER TABLE publish_records ADD COLUMN metrics TEXT');
      db.exec('PRAGMA user_version=31');
    }
    if (version() < 32) db.exec(`
      CREATE TABLE IF NOT EXISTS craft_trials(id TEXT PRIMARY KEY, episode INTEGER NOT NULL, record TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS craft_trials_episode ON craft_trials(episode);
      PRAGMA user_version=32;
    `);
    if (version() < 33) db.exec(`
      CREATE TABLE IF NOT EXISTS cindy_turn_parts (
        turn_id TEXT NOT NULL REFERENCES cindy_turn_usage(id), episode INTEGER, shot TEXT, stage TEXT NOT NULL,
        input INTEGER, output INTEGER, cache_read INTEGER, cache_write INTEGER
      );
      CREATE INDEX IF NOT EXISTS cindy_turn_parts_episode ON cindy_turn_parts(episode);
      PRAGMA user_version=33;
    `);
  });
}

function migrateTo2(db) {
  const columns = db.prepare('PRAGMA table_info(revisions)').all().map(c => c.name);
  if (!columns.includes('source')) db.exec('ALTER TABLE revisions ADD COLUMN source TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS operations(
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, request TEXT NOT NULL,
      revision TEXT NOT NULL REFERENCES revisions(id), created TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, target TEXT NOT NULL,
      revision TEXT, actor TEXT, created TEXT NOT NULL
    );
    PRAGMA user_version=2;
  `);
}

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function within(root, relative) {
  if (!relative || path.isAbsolute(relative) || /[\\:]/.test(relative)) throw Error('无效的作品相对路径');
  let current = root;
  for (const part of relative.split('/')) {
    if (!part || part === '.' || part === '..') throw Error('无效的路径段');
    current = path.join(current, part);
    const info = fs.lstatSync(current, { throwIfNoEntry: false });
    if (info?.isSymbolicLink()) throw Error('项目文件不能通过链接指向其他位置');
  }
  return current;
}

function immutableFile(root, relative, bytes) {
  const file = within(root, relative);
  if (fs.existsSync(file)) {
    if (!fs.readFileSync(file).equals(bytes)) throw Error('历史文件校验失败：' + relative);
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = within(root, '.openbacklot/staging/' + randomUUID());
  try {
    fs.writeFileSync(tmp, bytes, { flag: 'wx', flush: true });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export const PROJECT_SPECIALTIES = Object.freeze(['comic', 'mv', 'ad', 'oral']);
export const EDIT_SPECIALTIES = Object.freeze(['mv', 'ad', 'oral']);
export const PROJECT_TEMPLATES = Object.freeze(['ecommerce', 'gaming_montage', 'vlog', 'trailer']);

export function createProject(directory, title = path.basename(path.resolve(directory)), mode, specialty, template) {
  if (typeof title !== 'string' || !title.trim()) throw Error('作品名称不能为空');
  const root = path.resolve(directory);
  // Claim a fresh directory first. Never initialize over another creator's files.
  fs.mkdirSync(root);
  const normSpec = mode === 'edit'
    ? (EDIT_SPECIALTIES.includes(specialty) ? specialty : null)
    : (specialty === 'comic' ? 'comic' : null);
  const normTpl = mode === 'edit' && PROJECT_TEMPLATES.includes(template) ? template : null;
  const manifest = {
    formatVersion: 1, projectId: randomUUID(), title,
    ...(mode === 'edit' && { mode }),
    ...(normSpec && { specialty: normSpec }),
    ...(normTpl && { template: normTpl })
  };
  try {
    for (const sub of folders) fs.mkdirSync(path.join(root, sub), { recursive: true });
    const db = new DatabaseSync(path.join(root, databaseName));
    try {
      db.exec(`
        CREATE TABLE project(id TEXT PRIMARY KEY);
        CREATE TABLE revisions(
          id TEXT PRIMARY KEY, target TEXT NOT NULL, base TEXT REFERENCES revisions(id),
          digest TEXT NOT NULL, file TEXT NOT NULL, created TEXT NOT NULL
        );
        CREATE TABLE accepted(target TEXT PRIMARY KEY, revision TEXT NOT NULL REFERENCES revisions(id));
        CREATE TABLE approvals(seq INTEGER PRIMARY KEY, target TEXT NOT NULL, revision TEXT NOT NULL REFERENCES revisions(id), created TEXT NOT NULL);
        CREATE TABLE pending(target TEXT PRIMARY KEY, revision TEXT NOT NULL REFERENCES revisions(id), previous_digest TEXT);
      `);
      db.prepare('INSERT INTO project VALUES (?)').run(manifest.projectId);
    } finally { db.close(); }
    fs.writeFileSync(path.join(root, manifestName), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', flush: true });
  } catch (error) {
    // Only initialized children are ours; retain the directory for inspection.
    throw new Error('新作品初始化未完成：' + root, { cause: error });
  }
  return manifest;
}

function originalTarget(name) {
  if (!name || name === '.' || name === '..' || /[<>:"/\\|?*\x00-\x1f]/u.test(name) ||
      /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) throw Error('原稿文件名无效');
  return '01-原稿/' + name;
}

function boardTarget(episode) {
  if (!Number.isSafeInteger(episode) || episode < 1) throw Error('集数必须是正整数');
  return '03-分集/E' + String(episode).padStart(3, '0') + '/分镜.md';
}

export function openProject(directory, { now = () => Date.now() } = {}) {
  const root = fs.realpathSync(directory);
  const manifest = JSON.parse(fs.readFileSync(within(root, manifestName), 'utf8'));
  if (manifest.formatVersion !== 1) throw Error('不支持这个项目格式版本');
  const dbFile = within(root, databaseName);
  if (!fs.statSync(dbFile).isFile()) throw Error('找不到项目库');
  const db = new DatabaseSync(dbFile);

  const revision = id => id == null ? undefined : db.prepare('SELECT * FROM revisions WHERE id=?').get(id);
  const current = target => db.prepare('SELECT revision FROM accepted WHERE target=?').get(target)?.revision ?? null;

  function emit(type, target, id, actor, task = null) {
    db.prepare('INSERT INTO events(type,target,revision,actor,created,task) VALUES (?,?,?,?,?,?)')
      .run(type, target, id ?? null, actor ?? null, new Date().toISOString(), task);
  }

  function record(target, base, bytes, source = null, type = 'candidate') {
    const digest = hash(bytes);
    const existing = db.prepare('SELECT * FROM revisions WHERE target=? AND base IS ? AND digest=?').get(target, base, digest);
    const ext = path.extname(target);
    const file = '.openbacklot/history/' + digest + ext;
    immutableFile(root, file, bytes);
    if (existing) return existing;
    const id = randomUUID();
    db.prepare('INSERT INTO revisions(id,target,base,digest,file,created,source) VALUES (?,?,?,?,?,?,?)')
      .run(id, target, base, digest, file, new Date().toISOString(), source);
    emit(type, target, id, source);
    return revision(id);
  }

  function accept(row, previous, actor = null) {
    db.prepare('INSERT OR REPLACE INTO accepted VALUES (?,?)').run(row.target, row.id);
    db.prepare('INSERT INTO approvals(target,revision,created) VALUES (?,?,?)').run(row.target, row.id, new Date().toISOString());
    db.prepare('INSERT INTO pending VALUES (?,?,?)').run(row.target, row.id, previous?.digest ?? null);
    emit('accepted', row.target, row.id, actor);
  }

  // A repeated operation ID returns the revision of its first success.
  function once(operationId, kind, request, work) {
    if (operationId == null) return work();
    if (typeof operationId !== 'string' || !/^[\w.:-]{1,200}$/.test(operationId)) {
      throw new ProjectError('INVALID', '操作编号须为 1–200 位字母、数字或 ._:-');
    }
    const digest = hash(JSON.stringify([kind, request]));
    const prior = db.prepare('SELECT * FROM operations WHERE id=?').get(operationId);
    if (prior) {
      if (prior.request !== digest) throw new ProjectError('OPERATION_REUSED', '同一操作编号已用于不同请求');
      return revision(prior.revision);
    }
    const row = work();
    db.prepare('INSERT INTO operations VALUES (?,?,?,?,?)').run(operationId, kind, digest, row.id, new Date().toISOString());
    return row;
  }

  // A version is a candidate while the accepted version is in its ancestry (or nothing is accepted yet),
  // so edits can build on a candidate. Accepting one candidate makes its siblings stale.
  function targetState(target) {
    const rows = db.prepare('SELECT * FROM revisions WHERE target=? ORDER BY rowid').all(target);
    const byId = new Map(rows.map(r => [r.id, r]));
    const acceptedId = current(target);
    const ever = new Set(db.prepare('SELECT revision FROM approvals WHERE target=?').all(target).map(r => r.revision));
    const reviews = new Map();
    for (const r of db.prepare('SELECT * FROM reviews WHERE target=? ORDER BY seq').all(target)) reviews.set(r.revision, r);
    const descends = row => {
      if (acceptedId == null) return true;
      for (let at = row.base, guard = 0; at != null && guard < 10000; at = byId.get(at)?.base, guard++) if (at === acceptedId) return true;
      return false;
    };
    const stateOf = row => {
      if (row.id === acceptedId) return 'accepted';
      if (ever.has(row.id)) return 'superseded';
      if (reviews.get(row.id)?.verdict === 'rejected') return 'rejected';
      return descends(row) ? 'candidate' : 'stale';
    };
    return { rows, byId, acceptedId, stateOf, reviews };
  }
  function stateOf(row) { return targetState(row.target).stateOf(row); }

  // A committed revision survives interruption before its visible copy is installed.
  // Preserve external edits as candidates before replacing the visible copy.
  function materialize() {
    transaction(db, () => {
      for (const item of db.prepare('SELECT * FROM pending').all()) {
        const row = revision(item.revision);
        const bytes = fs.readFileSync(within(root, row.file));
        if (hash(bytes) !== row.digest) throw Error('版本摘要不符');
        const file = within(root, row.target);
        const previous = fs.existsSync(file) ? fs.readFileSync(file) : null;
        const digest = previous && hash(previous);
        if (digest !== row.digest) {
          if (previous && digest !== item.previous_digest) record(row.target, row.id, previous, 'external', 'external-edit');
          fs.mkdirSync(path.dirname(file), { recursive: true });
          const tmp = within(root, '.openbacklot/staging/' + randomUUID());
          try {
            fs.writeFileSync(tmp, bytes, { flag: 'wx', flush: true });
            fs.renameSync(tmp, file);
          } finally { fs.rmSync(tmp, { force: true }); }
        }
        db.prepare('DELETE FROM pending WHERE target=?').run(item.target);
      }
    });
  }

  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
    if (db.prepare('SELECT id FROM project').get()?.id !== manifest.projectId) throw Error('清单和项目库标识不同');
    migrate(db);
    materialize();
  } catch (error) { db.close(); throw error; }

  const tasks = createTaskStore({ db, transaction, record, current, emit, boardTarget, hash, now, ProjectError, contentTarget });
  const media = createMediaStore({ db, root, transaction, emit, hash, within, ProjectError, now, title: manifest.title });
  media.interruptStale();
  // Always called inside the same transaction as the user's decision.
  function applyConsent({ grants = [], waiver, confirmation } = {}, actor) {
    if (confirmation) {
      if (media.measurement(confirmation.operationId, 'plan-confirm-v1'))
        throw new ProjectError('OPERATION_REUSED', '这次制作单确认已处理，请刷新状态');
      media.saveMeasurement(confirmation.operationId, 'plan-confirm-v1', {
        ...confirmation, grants, revisionId: waiver?.revisionId ?? null, actor, updatedAt: new Date(now()).toISOString()
      });
    }
    for (const { capability, provider, allowed = true } of grants) {
      const result = allowed
        ? db.prepare('INSERT OR IGNORE INTO grants VALUES (?,?,?,?)').run(capability, provider, new Date(now()).toISOString(), actor)
        : db.prepare('DELETE FROM grants WHERE capability=? AND provider=?').run(capability, provider);
      if (result.changes) emit(allowed ? 'grant-added' : 'grant-removed', 'grants/' + capability, null, actor);
    }
    if (waiver) {
      const row = revision(waiver.revisionId);
      if (!row || targetInfo(row.target).kind !== 'storyboard' || !['candidate', 'accepted'].includes(stateOf(row)))
        throw conflict('分镜已变更，请重新核对当前版本');
      media.saveMeasurement(row.id, 'director-waiver-v2', { ...waiver, actor, updatedAt: new Date(now()).toISOString() });
      emit('board-checks-waived', row.target, row.id, actor);
    }
  }
  const plans = createPlanStore({ db, transaction, emit, ProjectError, now, applyConsent });
  const productionCost = createProductionCost({ db, now });

  // Submit a new version of any content target. expectedBase must be the accepted version or a current candidate
  // (null only when nothing is accepted yet).
  function submit(target, bytes, expectedBase = null, { operationId, actor = null, kind = 'submit', draft = false } = {}) {
    return transaction(db, () => once(operationId, kind, [target, expectedBase, hash(bytes)], () => {
      const state = targetState(target);
      if (expectedBase == null) {
        if (state.acceptedId != null) throw conflict('已有采纳版本，请基于当前版本修改', { current: state.acceptedId, expectedBase: null });
      } else {
        const base = state.byId.get(expectedBase);
        if (!base) throw conflict('基准版本不属于这份内容，请读取当前版本', { current: state.acceptedId, expectedBase });
        const s = state.stateOf(base);
        if (s !== 'accepted' && s !== 'candidate') {
          throw conflict(`基准版本已${{ stale: '过期', superseded: '被替换', rejected: '退回' }[s] ?? '失效'}，请读取当前版本`, { current: state.acceptedId, expectedBase, baseState: s });
        }
      }
      return record(target, expectedBase, bytes, actor, draft ? 'draft-saved' : 'candidate');
    }));
  }

  function approve(id, { operationId, actor = null, expectedCurrent, note = null, waiver = null } = {}) {
    materialize();
    const row = transaction(db, () => once(operationId, 'approve', waiver ? [id, note, 'waive'] : note == null ? [id] : [id, note], () => {
      const next = revision(id);
      if (!next || targetInfo(next.target).kind == null || targetInfo(next.target).kind === 'original') {
        throw new ProjectError('NOT_FOUND', '找不到可采纳的版本');
      }
      const state = targetState(next.target);
      const previous = state.acceptedId;
      if (waiver && waiver.revisionId !== id) throw conflict('只能放行这次确认的分镜版本');
      if (previous === next.id) {
        if (waiver) applyConsent({ waiver }, actor);
        return next;
      }
      if (expectedCurrent !== undefined && previous !== expectedCurrent) {
        throw conflict('已被他人采纳为新版本，请刷新后再决定', { current: previous, candidate: next.id, candidateBase: next.base });
      }
      const s = state.stateOf(next);
      if (s === 'rejected') throw conflict('这一版已退回，请提交新版本', { current: previous, candidate: next.id });
      if (s !== 'candidate') throw conflict('基准版本已变化，请重新提交', { current: previous, candidate: next.id, candidateBase: next.base });
      accept(next, revision(previous), actor);
      if (waiver) applyConsent({ waiver }, actor);
      if (note != null) db.prepare('INSERT INTO reviews(target,revision,verdict,note,actor,created) VALUES (?,?,?,?,?,?)')
        .run(next.target, next.id, 'accepted', note, actor, new Date().toISOString());
      return next;
    }));
    materialize();
    return row;
  }

  function reject(id, { note = null, actor = null, operationId } = {}) {
    return transaction(db, () => once(operationId, 'reject', [id, note], () => {
      const row = revision(id);
      if (!row || targetInfo(row.target).kind == null || targetInfo(row.target).kind === 'original') throw new ProjectError('NOT_FOUND', '找不到可退回的版本');
      const s = targetState(row.target).stateOf(row);
      if (s === 'rejected') return row;
      if (s !== 'candidate') throw conflict('只能退回待采纳的版本', { state: s });
      db.prepare('INSERT INTO reviews(target,revision,verdict,note,actor,created) VALUES (?,?,?,?,?,?)')
        .run(row.target, row.id, 'rejected', note, actor, new Date().toISOString());
      emit('rejected', row.target, row.id, actor);
      return row;
    }));
  }

  function view(target) {
    const state = targetState(target);
    return {
      target, ...targetInfo(target), accepted: state.acceptedId,
      revisions: state.rows.map(row => ({ ...row, state: state.stateOf(row),
        review: state.reviews.get(row.id) ? { verdict: state.reviews.get(row.id).verdict, note: state.reviews.get(row.id).note,
          actor: state.reviews.get(row.id).actor, created: state.reviews.get(row.id).created } : null }))
    };
  }

  function read(id) {
    const row = revision(id);
    if (!row) throw new ProjectError('NOT_FOUND', '找不到这个版本');
    const bytes = fs.readFileSync(within(root, row.file));
    if (hash(bytes) !== row.digest) throw Error('版本摘要不符：' + row.id);
    return { ...row, ...targetInfo(row.target), state: stateOf(row), bytes };
  }

  const checkpointShape = row => row ? ({
    scope: row.scope, episode: row.episode ?? null, planId: row.plan_id ?? null,
    shotId: row.shot_id ?? null, seq: row.seq ?? null, use: row.use ?? null,
    stage: row.stage, lastTool: row.last_tool ?? null, taskId: row.task_id ?? null,
    generationId: row.generation_id ?? null, jobId: row.job_id ?? null,
    mediaId: row.media_id ?? null, revisionId: row.revision_id ?? null,
    sessionId: row.session_id ?? null, bootId: row.boot_id ?? null,
    handoffNote: row.handoff_note ?? null,
    pendingCard: row.pending_card ? JSON.parse(row.pending_card) : null,
    summary: row.summary ?? null, updated: row.updated, updatedBy: row.updated_by ?? null
  }) : null;

  const checkpoints = {
    get(scope = 'project') {
      return checkpointShape(db.prepare('SELECT * FROM checkpoints WHERE scope=?').get(scope));
    },
    list() {
      return db.prepare('SELECT * FROM checkpoints ORDER BY updated DESC').all().map(checkpointShape);
    },
    save(patch = {}) {
      const scope = String(patch.scope || 'project');
      const stamp = new Date(now()).toISOString();
      const upsert = targetScope => {
        const prev = db.prepare('SELECT * FROM checkpoints WHERE scope=?').get(targetScope);
        const val = (key, col) => (Object.hasOwn(patch, key) ? (patch[key] ?? null) : (prev?.[col] ?? null));
        const pendingCard = Object.hasOwn(patch, 'pendingCard')
          ? (patch.pendingCard ? JSON.stringify(patch.pendingCard) : null)
          : (prev?.pending_card ?? null);
        db.prepare(`INSERT OR REPLACE INTO checkpoints(
          scope, episode, plan_id, shot_id, seq, use, stage, last_tool, task_id,
          generation_id, job_id, media_id, revision_id, session_id, boot_id,
          handoff_note, pending_card, summary, updated, updated_by
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          targetScope,
          val('episode', 'episode'), val('planId', 'plan_id'), val('shotId', 'shot_id'),
          val('seq', 'seq'), val('use', 'use'), patch.stage ?? prev?.stage ?? 'active',
          val('lastTool', 'last_tool'), val('taskId', 'task_id'),
          val('generationId', 'generation_id'), val('jobId', 'job_id'),
          val('mediaId', 'media_id'), val('revisionId', 'revision_id'),
          val('sessionId', 'session_id'), val('bootId', 'boot_id'),
          val('handoffNote', 'handoff_note'), pendingCard, val('summary', 'summary'),
          stamp, patch.updatedBy ?? prev?.updated_by ?? null
        );
      };
      transaction(db, () => {
        upsert(scope);
        if (scope !== 'project' && patch.updateProject !== false) upsert('project');
      });
      return checkpointShape(db.prepare('SELECT * FROM checkpoints WHERE scope=?').get(scope));
    },
    clear(scope = 'project') {
      db.prepare('DELETE FROM checkpoints WHERE scope=?').run(scope);
    }
  };

  const projectHandle = {
    ...tasks,
    checkpoints,
    preferences: preferenceStore(db, ProjectError),
    suggestions: suggestionStore(db, { targetInfo, ProjectError, transaction, emit }),
    media,
    plans,
    productionCost,
    manifest,
    root,
    close: () => db.close(),
    submit, approve, reject, view, read,
    // The four drafts share a transaction and a single idempotency key. Replay
    // reads the original versions even if some have since been reviewed.
    submitTrial(entries, operationId, actor) {
      const targets = ['outline', 'assets', 'episode', 'storyboard'].map(k => contentTarget(k, 1));
      if (!operationId || entries.length !== targets.length || targets.some((t, i) => entries[i].target !== t))
        throw new ProjectError('INVALID', '单镜试拍缺少完整文稿或操作编号');
      return transaction(db, () => {
        const keys = entries.map(({ target, bytes }) => [target, hash(bytes)]);
        let inserted = false;
        const board = once(operationId, 'trial', keys, () => {
          if (db.prepare("SELECT 1 FROM revisions WHERE target NOT LIKE '01-原稿/%' LIMIT 1").get() ||
              projectHandle.contentEpisodes().length || tasks.tasks({ open: true }).length ||
              plans.plans().some(p => ['draft', 'running', 'paused'].includes(p.state)))
            throw conflict('作品已有文稿、制作单或任务。请用普通写稿流程修改，或在新作品试拍');
          inserted = true;
          const rows = entries.map(e => record(e.target, null, e.bytes, actor, 'draft-saved'));
          media.saveMeasurement(rows.at(-1).id, 'trial-drafts-v1', { ids: rows.map(r => r.id) });
          return rows.at(-1);
        });
        return { ids: media.measurement(board.id, 'trial-drafts-v1').ids, replayed: !inserted };
      });
    },
    confirmImagePermission(id, scope) {
      db.prepare('INSERT OR IGNORE INTO image_permissions VALUES (?,?,?)').run(id, scope, now());
    },
    hasImagePermission(id, scope) {
      return !!db.prepare('SELECT 1 FROM image_permissions WHERE id=? AND scope=?').get(id, scope);
    },
    suppliedMedia() {
      return db.prepare('SELECT * FROM supplied_media ORDER BY rowid DESC').all();
    },
    storeSuppliedMedia(name, bytes, kind) {
      originalTarget(name);
      const id = hash(Buffer.from(JSON.stringify([name, hash(bytes)])));
      const file = '00-自带素材/' + id + '/' + name;
      return transaction(db, () => {
        immutableFile(root, file, bytes);
        db.prepare('INSERT OR IGNORE INTO supplied_media VALUES (?,?,?,?,?)').run(id, name, kind, file, bytes.length);
        return { id, name, kind, file, size: bytes.length };
      });
    },
    markReviewSubmitted(id, actor) {
      const row = revision(id);
      if (!row) throw new ProjectError('NOT_FOUND', '找不到送审版本');
      transaction(db, () => {
        if (!db.prepare("SELECT 1 FROM events WHERE type='review-submitted' AND revision=?").get(id))
          emit('review-submitted', row.target, id, actor);
      });
    },
    reviewCandidate(target, candidates) {
      const available = new Set(candidates.map(r => r.id));
      const history = db.prepare("SELECT type, revision FROM events WHERE target=? AND type IN ('review-submitted','task-delivered','task-late-receipt','candidate','external-edit') ORDER BY seq DESC").all(target);
      const submitted = history.filter(e => ['review-submitted','task-delivered','task-late-receipt'].includes(e.type));
      if (submitted.length) {
        const id = submitted[0].revision;
        return available.has(id) ? { id, submitted: true } : null;
      }
      // Old releases recorded candidate creation but did not persist explicit hand-ins.
      const legacy = history.find(e => ['candidate','external-edit'].includes(e.type) && available.has(e.revision));
      return legacy ? { id: legacy.revision, submitted: null } : null;
    },
    // Write a derived, unversioned file (e.g. a readable copy) next to the content.
    writeDerived(relative, bytes) {
      const file = within(root, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = within(root, '.openbacklot/staging/' + randomUUID());
      try { fs.writeFileSync(tmp, bytes, { flag: 'wx', flush: true }); fs.renameSync(tmp, file); }
      finally { fs.rmSync(tmp, { force: true }); }
    },
    contentEpisodes() {
      const nums = new Set();
      // Imported talking-head edits can have a delivery without a script.
      for (const row of db.prepare("SELECT DISTINCT slot FROM media WHERE slot LIKE 'episode/E%'").all()) {
        const match = /^episode\/E(\d+)\//.exec(row.slot);
        if (match) nums.add(Number(match[1]));
      }
      for (const r of db.prepare("SELECT DISTINCT target FROM revisions WHERE target LIKE '03-分集/E%'").all()) {
        const info = targetInfo(r.target);
        if (info.episode) nums.add(info.episode);
      }
      return [...nums].sort((a, b) => a - b);
    },
    importOriginal(name, bytes) {
      const target = originalTarget(name);
      const row = transaction(db, () => {
        const old = revision(current(target));
        if (old && old.digest !== hash(bytes)) throw Error('同名原稿已锁定');
        if (old) return old;
        const nameKey = target.normalize('NFC').toLowerCase();
        const collision = db.prepare("SELECT target FROM accepted WHERE target LIKE '01-原稿/%'").all()
          .some(item => item.target.normalize('NFC').toLowerCase() === nameKey);
        if (collision || fs.existsSync(within(root, target))) throw Error('同名原稿路径已存在');
        const original = record(target, null, bytes);
        accept(original, null);
        return original;
      });
      materialize();
      return row;
    },
    // Legacy Markdown storyboard (0.1–0.4). Same rules as every other content kind.
    submitBoard(episode, bytes, expectedBase = null, { operationId, actor = null } = {}) {
      return submit(boardTarget(episode), bytes, expectedBase, { operationId, actor });
    },
    approveBoard(id, options = {}) {
      const row = revision(id);
      if (!row || boardEpisode(row.target) == null) throw new ProjectError('NOT_FOUND', '找不到分镜候选');
      return approve(id, options);
    },
    revision(id) {
      const out = read(id);
      return { ...out, episode: boardEpisode(out.target) ?? out.episode };
    },
    board(episode) {
      const v = view(boardTarget(episode));
      return { episode, target: v.target, accepted: v.accepted, revisions: v.revisions };
    },
    shotOptions() {
      const options = { firstFrame: false, previzStill: false };
      for (const row of db.prepare("SELECT name, enabled FROM shot_options WHERE name IN ('firstFrame','previzStill')").all()) options[row.name] = Boolean(row.enabled);
      return options;
    },
    automationOptions() {
      const options = { autoAdvance: false, autoAdopt: false, exemptTransient: false };
      for (const row of db.prepare("SELECT name, enabled FROM shot_options WHERE name IN ('autoAdvance','autoAdopt','exemptTransient')").all()) options[row.name] = Boolean(row.enabled);
      return options;
    },
    setShotOption(name, enabled, actor) {
      if (!['firstFrame', 'previzStill', 'autoAdvance', 'autoAdopt', 'exemptTransient'].includes(name) || typeof enabled !== 'boolean')
        throw new ProjectError('INVALID', '请选择有效的制作开关，并指定开启或关闭');
      transaction(db, () => {
        db.prepare('INSERT OR REPLACE INTO shot_options VALUES (?,?)').run(name, Number(enabled));
        if (name === 'firstFrame' || name === 'previzStill') {
          const row = db.prepare('SELECT value FROM project_policies WHERE key=?').get('firstFramePolicy');
          const cur = row ? JSON.parse(row.value) : {};
          const patch = name === 'firstFrame'
            ? { mode: enabled ? (cur.mode === 'independent_only' ? 'independent_only' : 'on') : 'off' }
            : { stillMode: enabled ? (cur.stillMode === 'complex_shots' ? 'complex_shots' : 'on') : 'disabled' };
          db.prepare('INSERT OR REPLACE INTO project_policies VALUES (?,?,?,?)')
            .run('firstFramePolicy', JSON.stringify({ ...cur, ...patch }), new Date(now()).toISOString(), actor ?? null);
        }
        emit('shot-option-changed', 'shot-options/' + name, null, actor);
      });
      return { ...this.shotOptions(), ...this.automationOptions() };
    },
    policies() {
      const shotOpts = this.shotOptions();
      const stored = Object.fromEntries(db.prepare('SELECT key, value FROM project_policies').all()
        .map(r => [r.key, JSON.parse(r.value)]));
      return Object.fromEntries(POLICY_KEYS.map(key => [key, normalizePolicy(key, stored[key], shotOpts)]));
    },
    policy(key) {
      if (!POLICY_KEYS.includes(key)) throw new ProjectError('INVALID', '未知的策略键：' + key);
      const row = db.prepare('SELECT value FROM project_policies WHERE key=?').get(key);
      return normalizePolicy(key, row ? JSON.parse(row.value) : null, this.shotOptions());
    },
    setPolicy(key, patch, actor = null) {
      return this.setPolicies({ [key]: patch }, actor)[key];
    },
    setPolicies(patches, actor = null) {
      if (!patches || typeof patches !== 'object' || Array.isArray(patches))
        throw new ProjectError('INVALID', 'policies 须为对象');
      const invalid = message => { throw new ProjectError('INVALID', message); };
      transaction(db, () => {
        const stamp = new Date(now()).toISOString();
        for (const [key, patch] of Object.entries(patches)) {
          if (patch === undefined) continue;
          const current = this.policy(key);
          const next = validatePolicyPatch(key, patch, current, invalid);
          db.prepare('INSERT OR REPLACE INTO project_policies VALUES (?,?,?,?)')
            .run(key, JSON.stringify(next), stamp, actor ?? null);
          if (key === 'firstFramePolicy') {
            db.prepare('INSERT OR REPLACE INTO shot_options VALUES (?,?)').run('firstFrame', Number(next.mode !== 'off'));
            db.prepare('INSERT OR REPLACE INTO shot_options VALUES (?,?)').run('previzStill', Number((next.stillMode ?? 'disabled') !== 'disabled'));
          }
          emit('policy-changed', 'policies/' + key, null, actor);
        }
      });
      return this.policies();
    },
    // Project-level routing overrides; value null removes the override.
    routing() {
      return Object.fromEntries(db.prepare('SELECT * FROM routing').all()
        .map(r => [r.capability, { value: JSON.parse(r.value), updated: r.updated, updatedBy: r.updated_by }]));
    },
    setRouting(capability, value, actor = null) {
      transaction(db, () => {
        if (value == null) db.prepare('DELETE FROM routing WHERE capability=?').run(capability);
        else db.prepare('INSERT OR REPLACE INTO routing VALUES (?,?,?,?)').run(capability, JSON.stringify(value), new Date().toISOString(), actor);
        emit('routing-changed', 'routing/' + capability, null, actor);
      });
      return this.routing();
    },
    gateReview(scope) {
      const row = db.prepare('SELECT record FROM gate_reviews WHERE scope=?').get(scope);
      return row ? JSON.parse(row.record) : null;
    },
    gateReviewsForEpisode(episode) {
      const prefix = `E${String(episode).padStart(3, '0')}/`;
      const out = {};
      for (const row of db.prepare('SELECT scope, record FROM gate_reviews WHERE scope LIKE ?').all(prefix + '%')) {
        const seq = Number(row.scope.slice(prefix.length));
        if (Number.isSafeInteger(seq)) out[seq] = JSON.parse(row.record);
      }
      return out;
    },
    saveGateReview(scope, record, actor = null) {
      transaction(db, () => {
        db.prepare('INSERT OR REPLACE INTO gate_reviews VALUES (?,?,?,?)')
          .run(scope, JSON.stringify(record), new Date(now()).toISOString(), actor);
        emit('gate-review-saved', 'gate/' + scope, null, actor);
      });
      return record;
    },
    // Which providers may receive this project's material, per use. Strict local when empty.
    grants() {
      return db.prepare('SELECT * FROM grants ORDER BY capability, provider').all()
        .map(g => ({ capability: g.capability, provider: g.provider, created: g.created, createdBy: g.created_by }));
    },
    setGrant(capability, provider, allowed, actor = null) {
      return this.setGrants([{ capability, provider, allowed }], actor);
    },
    setGrants(grants, actor = null) {
      transaction(db, () => applyConsent({ grants }, actor));
      return this.grants();
    },
    originals() {
      return db.prepare("SELECT r.* FROM accepted a JOIN revisions r ON r.id=a.revision WHERE a.target LIKE '01-原稿/%' ORDER BY r.rowid").all()
        .map(row => ({ ...row, bytes: fs.readFileSync(within(root, row.file)) }));
    },
    episodes() {
      const rows = db.prepare(`SELECT r.target, COUNT(*) AS revisions, MAX(a.revision) AS accepted
        FROM revisions r LEFT JOIN accepted a ON a.target=r.target
        WHERE r.target LIKE '03-分集/%' GROUP BY r.target`).all();
      return rows.map(row => ({ episode: boardEpisode(row.target), target: row.target,
        revisions: row.revisions, accepted: row.accepted ?? null }))
        .filter(row => row.episode != null).sort((a, b) => a.episode - b.episode);
    },
    events(after = 0, limit = 200) {
      return db.prepare('SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT ?').all(after, limit);
    },
    latestEventSeq() {
      return db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events').get().seq;
    },
    status() {
      return { ...manifest, revisions: db.prepare(`SELECT r.*, a.revision = r.id AS accepted
        FROM revisions r LEFT JOIN accepted a ON a.target=r.target ORDER BY r.rowid`).all() };
    }
  };
  projectHandle.lineage = createLineageStore({ db, transaction, emit, now });
  projectHandle.publish = createPublishStore({ db, transaction, emit, ProjectError, now });
  return projectHandle;
}
