// Core evidence & anchor store: qc_receipts, visual_anchors, prompt_anchors, perceptual_findings.
import { randomUUID } from 'node:crypto';

export const lineageSchema = `
  CREATE TABLE IF NOT EXISTS qc_receipts(
    id TEXT PRIMARY KEY,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    episode INTEGER,
    file_digest TEXT,
    profile_id TEXT NOT NULL,
    profile_version TEXT NOT NULL,
    rule_version TEXT NOT NULL,
    verdict TEXT NOT NULL,
    report TEXT NOT NULL,
    created TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_qc_receipts_lookup ON qc_receipts(target_type, target_id, profile_id);
  CREATE INDEX IF NOT EXISTS idx_qc_receipts_digest ON qc_receipts(file_digest, profile_id, profile_version, rule_version);
`;

export const lineageV21Schema = '';
export const lineageV22Schema = '';

export const lineageV23Schema = `
  CREATE TABLE IF NOT EXISTS visual_anchors(
    id TEXT PRIMARY KEY,
    asset_name TEXT NOT NULL,
    asset_kind TEXT NOT NULL,
    angle_tag TEXT,
    lighting_tag TEXT,
    episode INTEGER NOT NULL,
    shot_id TEXT,
    media_id TEXT,
    frame_file TEXT NOT NULL,
    aesthetic_avg REAL,
    created TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_visual_anchors_lookup ON visual_anchors(asset_name, asset_kind, aesthetic_avg DESC);
`;

export const lineageV26Schema = `
  CREATE TABLE IF NOT EXISTS prompt_anchors(
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    prompt_quote TEXT NOT NULL,
    observable TEXT NOT NULL,
    required_modalities TEXT NOT NULL,
    created TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_prompt_anchors_scope ON prompt_anchors(scope);

  CREATE TABLE IF NOT EXISTS perceptual_findings(
    id TEXT PRIMARY KEY,
    cache_key TEXT UNIQUE NOT NULL,
    slot TEXT NOT NULL,
    media TEXT NOT NULL,
    media_sha256 TEXT NOT NULL,
    excerpt_sha256 TEXT NOT NULL,
    operation TEXT NOT NULL,
    previous_finding TEXT,
    verdict TEXT NOT NULL,
    modalities TEXT NOT NULL,
    coverage TEXT NOT NULL,
    evidence TEXT NOT NULL,
    summary TEXT NOT NULL,
    created TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_perceptual_findings_slot ON perceptual_findings(slot, created DESC);
  CREATE INDEX IF NOT EXISTS idx_perceptual_media ON perceptual_findings(media, created DESC);
`;

const parseJson = s => { if (!s) return null; try { return JSON.parse(s); } catch { return null; } };

export function createLineageStore({ db, transaction, emit, now = () => Date.now() }) {
  const iso = () => new Date(now()).toISOString();

  const rowToReceipt = r => r ? {
    id: r.id,
    targetType: r.target_type,
    targetId: r.target_id,
    episode: r.episode ?? null,
    fileDigest: r.file_digest ?? null,
    profileId: r.profile_id,
    profileVersion: r.profile_version,
    ruleVersion: r.rule_version,
    verdict: r.verdict,
    report: parseJson(r.report),
    created: r.created
  } : null;

  return {
    findCachedQcReceipt({ fileDigest, profileId, profileVersion, ruleVersion }) {
      if (!fileDigest) return null;
      const row = db.prepare(`SELECT * FROM qc_receipts
        WHERE file_digest=? AND profile_id=? AND profile_version=? AND rule_version=?
        ORDER BY created DESC LIMIT 1`).get(fileDigest, profileId, profileVersion, ruleVersion);
      return rowToReceipt(row);
    },

    saveQcReceipt({ targetType, targetId, episode = null, fileDigest = null, profileId, profileVersion, ruleVersion, verdict, report, actor = null }) {
      const id = 'qc_' + randomUUID().replace(/-/g, '').slice(0, 12);
      const ts = iso();
      transaction(db, () => {
        db.prepare(`INSERT INTO qc_receipts(id, target_type, target_id, episode, file_digest, profile_id, profile_version, rule_version, verdict, report, created)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
          id, targetType, targetId, episode ?? null, fileDigest ?? null,
          profileId, profileVersion, ruleVersion, verdict, JSON.stringify(report), ts
        );
        emit('qc-receipt-saved', `qc/${targetType}/${targetId}`, null, actor);
      });
      return rowToReceipt(db.prepare('SELECT * FROM qc_receipts WHERE id=?').get(id));
    },

    listQcReceipts({ targetType = null, targetId = null, episode = null, profileId = null, limit = 20 } = {}) {
      const clauses = [];
      const params = [];
      if (targetType != null) { clauses.push('target_type=?'); params.push(targetType); }
      if (targetId != null) { clauses.push('target_id=?'); params.push(targetId); }
      if (episode != null) { clauses.push('episode=?'); params.push(episode); }
      if (profileId != null) { clauses.push('profile_id=?'); params.push(profileId); }
      const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
      return db.prepare(`SELECT * FROM qc_receipts${where} ORDER BY created DESC LIMIT ?`)
        .all(...params, Math.max(1, Math.min(200, Number(limit) || 20))).map(rowToReceipt);
    },

    latestQcReceipt({ targetType, targetId, profileId = null }) {
      return this.listQcReceipts({ targetType, targetId, profileId, limit: 1 })[0] ?? null;
    },

    saveVisualAnchor({ assetName, assetKind = 'character', angleTag = null, lightingTag = null, episode, shotId = null, mediaId = null, frameFile, aestheticAvg = null, actor = null }) {
      if (!assetName || !frameFile) throw Error('黄金视觉锚点须提供 assetName 与 frameFile');
      const id = 'anc_' + randomUUID().replace(/-/g, '').slice(0, 12);
      const ts = iso();
      transaction(db, () => {
        db.prepare(`INSERT INTO visual_anchors(id, asset_name, asset_kind, angle_tag, lighting_tag, episode, shot_id, media_id, frame_file, aesthetic_avg, created)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
          id, String(assetName), String(assetKind), angleTag ?? null, lightingTag ?? null,
          Number(episode) || 1, shotId ?? null, mediaId ?? null, String(frameFile),
          aestheticAvg != null && Number.isFinite(Number(aestheticAvg)) ? Number(aestheticAvg) : null, ts
        );
        emit('visual-anchor-saved', `anchor/${assetKind}/${assetName}`, null, actor);
      });
      return this.getVisualAnchor(id);
    },

    getVisualAnchor(id) {
      const r = db.prepare('SELECT * FROM visual_anchors WHERE id=?').get(id);
      return r ? {
        id: r.id, assetName: r.asset_name, assetKind: r.asset_kind, angleTag: r.angle_tag ?? null,
        lightingTag: r.lighting_tag ?? null, episode: r.episode, shotId: r.shot_id ?? null,
        mediaId: r.media_id ?? null, frameFile: r.frame_file, aestheticAvg: r.aesthetic_avg ?? null, created: r.created
      } : null;
    },

    findVisualAnchors({ assetName = null, assetKind = null, lightingTag = null, minScore = null, beforeEpisode = null, limit = 10 } = {}) {
      const clauses = [];
      const params = [];
      if (assetName != null) { clauses.push('asset_name=?'); params.push(assetName); }
      if (assetKind != null) { clauses.push('asset_kind=?'); params.push(assetKind); }
      if (lightingTag != null) { clauses.push('lighting_tag=?'); params.push(lightingTag); }
      if (minScore != null) { clauses.push('aesthetic_avg >= ?'); params.push(Number(minScore)); }
      if (beforeEpisode != null) { clauses.push('episode <= ?'); params.push(Number(beforeEpisode)); }
      const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
      return db.prepare(`SELECT * FROM visual_anchors${where} ORDER BY COALESCE(aesthetic_avg, 0) DESC, episode DESC, created DESC LIMIT ?`)
        .all(...params, Math.max(1, Math.min(100, Number(limit) || 10)))
        .map(r => ({
          id: r.id, assetName: r.asset_name, assetKind: r.asset_kind, angleTag: r.angle_tag ?? null,
          lightingTag: r.lighting_tag ?? null, episode: r.episode, shotId: r.shot_id ?? null,
          mediaId: r.media_id ?? null, frameFile: r.frame_file, aestheticAvg: r.aesthetic_avg ?? null, created: r.created
        }));
    },

    savePromptAnchors({ scope = 'project', sourcePrompt = '', anchors = [], replaceScope = false, actor = null } = {}) {
      const normPrompt = String(sourcePrompt || '').replace(/\s+/g, ' ').trim();
      const valid = [];
      for (const item of anchors ?? []) {
        const quote = String(item?.promptQuote ?? item?.quote ?? '').replace(/\s+/g, ' ').trim();
        if (!quote) continue;
        if (normPrompt && !normPrompt.includes(quote)) {
          throw Error(`原话锚点「${quote}」未逐字出现在用户输入中`);
        }
        const modalities = Array.isArray(item?.requiredModalities) && item.requiredModalities.length
          ? item.requiredModalities.filter(m => m === 'visual' || m === 'audio')
          : ['visual'];
        valid.push({
          id: item?.id ? String(item.id) : ('pa_' + randomUUID().replace(/-/g, '').slice(0, 12)),
          scope: String(scope || 'project'),
          promptQuote: quote,
          observable: String(item?.observable || quote).trim(),
          requiredModalities: modalities.length ? modalities : ['visual']
        });
      }
      const ts = iso();
      transaction(db, () => {
        if (replaceScope) db.prepare('DELETE FROM prompt_anchors WHERE scope=?').run(String(scope || 'project'));
        const stmt = db.prepare(`INSERT OR REPLACE INTO prompt_anchors(id, scope, prompt_quote, observable, required_modalities, created)
          VALUES (?,?,?,?,?,?)`);
        for (const a of valid) {
          stmt.run(a.id, a.scope, a.promptQuote, a.observable, JSON.stringify(a.requiredModalities), ts);
        }
        if (valid.length) emit('prompt-anchors-saved', `anchors/${scope}`, null, actor);
      });
      return this.listPromptAnchors({ scope });
    },

    listPromptAnchors({ scope = null } = {}) {
      const rows = scope
        ? db.prepare('SELECT * FROM prompt_anchors WHERE scope=? ORDER BY created ASC, id ASC').all(String(scope))
        : db.prepare('SELECT * FROM prompt_anchors ORDER BY scope ASC, created ASC, id ASC').all();
      return rows.map(r => ({
        id: r.id, scope: r.scope, promptQuote: r.prompt_quote, observable: r.observable,
        requiredModalities: parseJson(r.required_modalities) ?? ['visual'], created: r.created
      }));
    },

    savePerceptualFinding({
      id = null, cacheKey, slot, mediaId, mediaSha256, excerptSha256,
      operation = 'inspect', previousFinding = null, verdict = 'observed',
      modalities = ['visual'], coverage = {}, evidence = [], summary = ''
    }) {
      if (!cacheKey || !slot || !mediaId) throw Error('保存感知证据须提供 cacheKey、slot 与 mediaId');
      const fid = id || ('pf_' + randomUUID().replace(/-/g, '').slice(0, 12));
      const ts = iso();
      db.prepare(`INSERT OR REPLACE INTO perceptual_findings(
        id, cache_key, slot, media, media_sha256, excerpt_sha256, operation,
        previous_finding, verdict, modalities, coverage, evidence, summary, created
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        fid, String(cacheKey), String(slot), String(mediaId), String(mediaSha256 || ''), String(excerptSha256 || ''),
        String(operation), previousFinding ?? null, String(verdict),
        JSON.stringify(modalities), JSON.stringify(coverage), JSON.stringify(evidence), String(summary), ts
      );
      return this.getPerceptualFinding(fid);
    },

    getPerceptualFinding(id) {
      const r = db.prepare('SELECT * FROM perceptual_findings WHERE id=?').get(id);
      return r ? {
        id: r.id, cacheKey: r.cache_key, slot: r.slot, mediaId: r.media,
        mediaSha256: r.media_sha256, excerptSha256: r.excerpt_sha256,
        operation: r.operation, previousFinding: r.previous_finding ?? null,
        verdict: r.verdict, modalities: parseJson(r.modalities) ?? [],
        coverage: parseJson(r.coverage) ?? {}, evidence: parseJson(r.evidence) ?? [],
        summary: r.summary, created: r.created
      } : null;
    },

    shotObservation(media) {
      if (!media?.id || !media.digest || !media.slot) return null;
      const row = db.prepare(`SELECT id FROM perceptual_findings WHERE media=? AND media_sha256=? AND slot=?
        AND json_extract(coverage,'$.fullShot')=1 ORDER BY created DESC, rowid DESC LIMIT 1`)
        .get(media.id,media.digest,media.slot);
      const finding = row && this.getPerceptualFinding(row.id);
      if (!finding?.coverage.visual) return null;
      const issues = finding.evidence.filter(e => ['warn','fail'].includes(e.severity) && e.issue).slice(0,3)
        .map(({sourceRange,issue}) => ({sourceRange,issue:Array.from(issue).slice(0,120).join('')}));
      return {findingId:finding.id, mediaId:media.id, verdict:finding.verdict,
        ...(issues.length && {issues}), ...finding.coverage.visual,
        ...(finding.coverage.origin === 'isolated' && {origin:'isolated'})};
    },

    findCachedFinding(cacheKey) {
      const r = db.prepare('SELECT id FROM perceptual_findings WHERE cache_key=?').get(String(cacheKey));
      return r ? this.getPerceptualFinding(r.id) : null;
    },

    listPerceptualFindings(slot, limit = 10) {
      const lim = Math.min(50, Math.max(1, Number(limit) || 10));
      return db.prepare('SELECT id FROM perceptual_findings WHERE slot=? ORDER BY created DESC, rowid DESC LIMIT ?')
        .all(String(slot), lim)
        .map(r => this.getPerceptualFinding(r.id))
        .filter(Boolean);
    }
  };
}
