// Advisory evidence belongs to one exact board and its current writing context.
// This ledger never grants approval, clears an error, or changes a shot fingerprint.
import { fingerprint } from '../../packages/production/frame-verdict.js';
import { ProjectError } from '../../packages/project/index.js';

const KIT = 'storyboard-warnings-v1';
export const WARNING_REPAIR = '逐条核对待处理警告和创作要求。能修的用 save_content 或 edit_storyboard 修订并复检，保留指定时长、原意和在途订单。误报须按本版 warningId 用 inspect_stage(kind="storyboard", revisionId, warningResolutions=[{warningId,evidence}]) 逐条写明可核对的原句、时间码或动作依据。禁止用补字凑时长或笼统忽略。两次实质修订仍未解决或必须改变原意时，再用 allowWarnings=true 带差异和方案请用户决定。';

export function pendingWarnings(checks, { includeAdvisory = false } = {}) {
  return (checks?.warnings ?? []).filter(w => w.warningId && !w.resolution && !w.creativeAdvice && (includeAdvisory || !w.advisoryOnly));
}

export function annotateWarnings(project, revisionId, contextKey, warnings, enabled = true) {
  if (!revisionId || !warnings.length) return;
  const records = project.media.measurement(revisionId, KIT)?.items ?? {};
  const counts = new Map();
  for (const w of warnings) {
    const key = fingerprint([revisionId, contextKey, w.code, w.seq, w.message]);
    const ordinal = (counts.get(key) ?? 0) + 1;
    counts.set(key, ordinal);
    if (!enabled) w.advisoryOnly = true;
    w.warningId = key + '-' + ordinal;
    if (w.resolution) w.resolution = { ...w.resolution, source: 'rule' };
    else if (records[w.warningId]) w.resolution = records[w.warningId];
  }
}

export function recordWarningEvidence(project, revision, rows, caller) {
  const { id, checks } = revision;
  if (!['candidate','accepted'].includes(revision.state)) throw new ProjectError('CONFLICT', '该版已失效，请读取当前分镜重新核对。');
  if (!Array.isArray(rows) || !rows.length || rows.length > 200) throw new ProjectError('INVALID', '请逐条提供本版警告编号和核对依据，每次最多 200 项。');
  const warnings = new Map(checks.warnings.map(w => [w.warningId, w]));
  const items = project.media.measurement(id, KIT)?.items ?? {};
  const seen = new Set();
  for (const row of rows) {
    const key = row?.warningId;
    const w = warnings.get(key);
    if (!key || !w || w.resolution?.source === 'rule') throw new ProjectError('CONFLICT', '警告已变化或已有自动核验依据，请复检当前分镜。');
    if (seen.has(key)) throw new ProjectError('INVALID', '每条警告在同一批中只提交一次。');
    seen.add(key);
    const evidence = typeof row.evidence === 'string' ? row.evidence.trim() : '';
    if (evidence.replace(/[^\p{L}\p{N}]/gu, '').length < 10 || evidence.length > 1200)
      throw new ProjectError('INVALID', '依据应具体写明原句、时间码或动作，与该警告逐条对应，至少 10 个有效字符。', { warningId: key });
    if (items[key]?.evidence === evidence) continue;
    items[key] = { kind: 'justified', source: 'agent', evidence, actor: caller.actor, recordedAt: new Date().toISOString() };
  }
  project.media.saveMeasurement(id, KIT, { items });
}

export function warningGuidance(projectId, episode, revisionId, warnings, assetsRevisionId) {
  return { owner: 'agent', message: '本版还有 ' + warnings.length + ' 条分镜警告待处理。' + WARNING_REPAIR,
    tool: 'inspect_stage', args: { projectId, kind: 'storyboard', episode, revisionId, ...(assetsRevisionId && { assetsRevisionId }) } };
}
