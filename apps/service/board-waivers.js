// A director's decision belongs to one immutable storyboard, never its parent or siblings.
export function isBoardWaived(project, revisionId) {
  if (!revisionId) return false;
  const record = project.media?.measurement?.(revisionId, 'director-waiver-v2');
  if (record?.revisionId === revisionId) return true;
  // Keep decisions recorded before per-revision receipts were introduced.
  const legacy = project.media?.measurement?.('director-waivers', 'board-v1')?.revisions;
  return Array.isArray(legacy) && legacy.includes(revisionId);
}

export function boardWaiver(revisionId, input) {
  return { revisionId, operationId: input.operationId, reason: input.userConfirmation.trim().slice(0, 300) };
}
