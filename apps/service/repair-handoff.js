import { WARNING_REPAIR } from './board-warnings.js';
import { fingerprint } from '../../packages/production/frame-verdict.js';
import { batchQuotes, isBatch } from '../../packages/production/scene-batch.js';

const kit = 'pre-shoot-repairs-v2';

// Sequence numbers are display positions. Follow the shot when it moves and
// count edits to its content, never edits to the rest of the episode.
function repairInput(shot, issue) {
  if (!shot) return issue.message;
  if (issue.code === 'B11') return [shot.speaker, shot.line,
    isBatch(shot.video_prompt) ? batchQuotes(shot.video_prompt) : null];
  if (issue.code === 'G06') return [shot.action, shot.video_prompt];
  const { id, seq, ...fields } = shot;
  return fields;
}

// Project only the failed inputs from an unbound candidate. These snapshots are
// for the repair conversation and cannot be passed to the generation resolver.
export function repairSnapshot(rev, issues = rev.checks.errors) {
  const shots = new Map(rev.value.shots.map(s => [s.seq, s]));
  return { id: rev.id, entries: issues.map(issue => {
    const shot = shots.get(issue.seq);
    const key = (shot?.id ?? (issue.seq == null ? '@episode' : '#' + issue.seq)) + ':' + issue.code;
    return { key, digest: fingerprint(repairInput(shot, issue)), shot: shot?.id, issue };
  }) };
}

export function clearRepairs(project, plan) {
  if (project.media.measurement(plan.id, kit)?.seen) project.media.saveMeasurement(plan.id, kit, {});
}

function record(seen, entry) {
  const list = seen[entry.key] ??= [];
  if (list.length < 3 && !list.includes(entry.digest)) list.push(entry.digest);
}

// Save only the bound board's failed inputs. Rebuild the unapproved attempts
// from live candidates, newest first, even if status wasn't read between saves.
// Rejecting a draft therefore removes it from consideration on the next read.
export function repairHandoff(project, plan, base, readOnly, { drafts = [], expectedCurrent, invalidBase = false } = {}) {
  const prior = project.media.measurement(plan.id, kit)?.seen ?? {};
  const seen = {};
  for (const entry of base.entries) {
    seen[entry.key] ??= [...(prior[entry.key] ?? [])];
    record(seen, entry);
  }
  if (!readOnly && JSON.stringify(prior) !== JSON.stringify(seen)) {
    project.media.saveMeasurement(plan.id, kit, { seen });
  }

  let current = base;
  const latest = drafts[0];
  if (latest && latest.entries.some(e => seen[e.key])) {
    current = latest;
    for (const draft of drafts) {
      for (const entry of draft.entries) if (seen[entry.key]) record(seen, entry);
    }
  }
  const attemptsFor = e => (seen[e.key]?.length ?? 1) - 1;
  const first = current.entries.reduce((a, b) => attemptsFor(b) > attemptsFor(a) ? b : a);
  const attempts = attemptsFor(first);
  const { seq, message } = first.issue;
  const title = seq != null ? '第 ' + seq + ' 镜' : '整集';
  const count = current.entries.length;
  const summary = title + ' · ' + message + (count > 1 ? '（共 ' + count + ' 处）' : '');
  const decision = attempts >= 2;
  const requiresApproval = invalidBase || current !== base;
  const instruction = decision
    ? '同一问题改了两版仍未通过。向用户展示原文差异，询问具体改法。' +
      (requiresApproval ? '候选尚未采纳，只有用户明确同意采纳并跳过本版文字检查后才可继续。'
        : '也可回复“按这版继续”，明确同意后仅跳过本版文字检查。')
    : first.issue.warningId ? WARNING_REPAIR : '按镜号修订分镜或提示词，用 inspect_stage 复检。遇到原意冲突请展示原句，询问用户要如何改。';
  const signature = current.entries.map(e => e.key + ':' + e.digest).sort();
  return {
    status: {
      kind: decision ? 'waiting_author' : 'waiting_claim', reason: 'pre_shoot_repair',
      ...(seq != null && { seq }), message: summary, repairAttempts: attempts,
      ...(decision && { nextStep: instruction, requiresDecision: true })
    },
    next: {
      action: 'storyboard', key: 'storyboard:auto-fix:' + fingerprint(signature),
      episode: plan.spec.episode, revisionId: current.id, planId: plan.id,
      ...(plan.spec.assetsRevisionId && { assetsRevisionId: plan.spec.assetsRevisionId }),
      ...(plan.spec.scriptRevision && { scriptRevision: plan.spec.scriptRevision }),
      ...(seq != null && { seq, shot: first.shot }),
      ...(decision && { requiresDecision: true }),
      ...(requiresApproval && { requiresApproval: true, expectedCurrent }),
      issueCount: count, issues: [first, ...current.entries.filter(e => e !== first)].slice(0, 12).map(e => e.issue),
      instruction: summary + '。' + instruction
    }
  };
}
