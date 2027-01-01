import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startService } from '../apps/service/server.js';
import { planSpeedPad, padShortClipForGeneration, restorePaddedClip } from '../packages/media/speed-pad.js';
import { shotState } from '../apps/service/production-floor.js';

function makeSyntheticClip(outFile, { duration = 0.8, color = '0x2a6fdb', freq = 440 } = {}) {
  execFileSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=320x180:r=24:d=${duration}`,
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=44100:duration=${duration}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k',
    '-shortest', outFile
  ], { stdio: 'pipe' });
}

function makePng(outFile, color = '0x3366cc') {
  execFileSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=64x64:d=0.1`,
    '-frames:v', '1', outFile
  ], { stdio: 'pipe' });
  return outFile;
}

function minimalShot(seq, overrides = {}) {
  return {
    seq,
    duration: 4,
    scene: '雨夜车站',
    characters: ['林小满'],
    framing: '中近景',
    camera: '固定',
    action: '林小满抬头看车票',
    image_prompt: '雨夜车站站台，林小满拿着车票抬头，电影质感',
    video_prompt: '林小满在雨夜站台低头看车票后缓慢抬头',
    speaker: '林小满',
    line: '这张车票日期不对。',
    ...overrides
  };
}

async function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-upgrades-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('codex');
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const agent = async (name, args) => {
    const r = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await r.json();
    const text = body.result?.content?.[0]?.text ?? '{}';
    return { isError: Boolean(body.result?.isError), data: JSON.parse(text) };
  };
  const webJson = async (url, body) => {
    const r = await fetch(svc.url + '/api' + url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: r.status, ok: r.ok, data: await r.json() };
  };
  return { dir, svc, agent, webJson };
}

async function seedDrama({ dir, webJson }) {
  const created = await webJson('/projects/create', { title: '测试短剧', path: path.join(dir, '测试短剧') });
  assert.equal(created.ok, true, JSON.stringify(created.data));
  const projectId = created.data.projectId;

  const assets = await webJson(`/projects/${projectId}/content/assets`, {
    value: [
      { type: 'style', name: '画风', description: '冷青电影质感，雨夜写实摄影' },
      { type: 'character', name: '林小满', description: '年轻女售票员，深蓝制服' },
      { type: 'scene', name: '雨夜车站', description: '老式电车站台，雨夜霓虹' }
    ],
    operationId: 'op-assets-1'
  });
  assert.equal(assets.ok, true, JSON.stringify(assets.data));
  await webJson(`/projects/${projectId}/revisions/${assets.data.id}/approve`, {});

  const board = await webJson(`/projects/${projectId}/content/storyboard`, {
    episode: 1,
    value: {
      shots: [
        minimalShot(1, { line: '第一镜台词。' }),
        minimalShot(2, { line: '第二镜台词。' }),
        minimalShot(3, { line: '第三镜台词。' })
      ]
    },
    operationId: 'op-board-1'
  });
  assert.equal(board.ok, true, JSON.stringify(board.data));
  await webJson(`/projects/${projectId}/revisions/${board.data.id}/approve`, {});
  return { projectId, boardRevId: board.data.id, shots: board.data.value.shots };
}

test('1. Note-return comparison loop: add -> edit -> resolve(summary) -> revert -> accept', async t => {
  const { dir, agent, webJson } = await setup(t);
  const clipFile = path.join(dir, 'clip.mp4');
  makeSyntheticClip(clipFile, { duration: 2.0 });

  const created = await agent('manage_project', { action: 'create', mode: 'edit', path: path.join(dir, '批注闭环'), title: '批注闭环', prompt: '剪辑' });
  const projectId = created.data.projectId;
  const edit = (op, revision, params = {}) => agent('compose_episode', { action: 'edit', episode: 1, projectId, revision, cutPlan: { op, ...params } });
  const webEdit = (op, revision, params = {}) => webJson(`/projects/${projectId}/edit`, { revision, cutPlan: { op, ...params } });

  const imp = await edit('import', 0, { sources: [clipFile] });
  assert.equal(imp.isError, false, JSON.stringify(imp.data));
  const baselineRev = imp.data.revision;

  // User adds point note at baselineRev
  const noted = await webEdit('note', baselineRev, { action: 'add', time: 0.5, clip: 1, text: '把第一段截短到 1 秒' });
  assert.equal(noted.ok, true, JSON.stringify(noted.data));
  const noteId = noted.data.note.id;
  assert.equal(noted.data.note.beforeRevision, baselineRev);
  assert.equal(noted.data.note.resolved, false);

  // Agent edits the timeline and resolves the note with summary
  const edited = await edit('patch', noted.data.revision, { changes: [{ op: 'set', clip: 1, end: 1.0 }] });
  assert.equal(edited.isError, false, JSON.stringify(edited.data));
  assert.equal(edited.data.plan?.clips?.[0]?.end ?? edited.data.duration, 1.0, JSON.stringify(edited.data));

  const resolved = await edit('note', edited.data.revision, { action: 'resolve', id: noteId, summary: '已将第 1 段裁剪至 1.0 秒' });
  assert.equal(resolved.data.note.resolved, true);
  assert.equal(resolved.data.note.resolution.beforeRevision, baselineRev);
  assert.equal(resolved.data.note.resolution.afterRevision, edited.data.revision);
  assert.equal(resolved.data.note.resolution.summary, '已将第 1 段裁剪至 1.0 秒');
  assert.equal(resolved.data.note.resolution.accepted, false);

  // User reverts directly from the note back to baselineRev
  const reverted = await webEdit('note', resolved.data.revision, { action: 'revert', id: noteId });
  assert.equal(reverted.ok, true, JSON.stringify(reverted.data));
  assert.equal(reverted.data.revertedToRevision, baselineRev);
  assert.equal(reverted.data.plan.clips[0].end, 2.0);
  assert.equal(reverted.data.note.resolved, false);
  assert.equal(reverted.data.note.resolution, undefined);

  // Agent re-edits, resolves, and user explicitly accepts
  const edited2 = await edit('patch', reverted.data.revision, { changes: [{ op: 'set', clip: 1, end: 1.2 }] });
  const resolved2 = await edit('note', edited2.data.revision, { action: 'resolve', id: noteId, summary: '裁剪至 1.2 秒' });
  const accepted = await webEdit('note', resolved2.data.revision, { action: 'accept', id: noteId });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.data.note.resolved, true);
  assert.equal(accepted.data.note.resolution.accepted, true);
});

test('2. Manual lock protects user-edited shot fields from Agent overwrite & allows user unlock', async t => {
  const ctx = await setup(t);
  const { agent, webJson } = ctx;
  const { projectId, boardRevId } = await seedDrama(ctx);

  // User edits shot 1 via workbench with autoLock: true
  const userEdit = await webJson(`/projects/${projectId}/episodes/1/shots/1`, {
    patch: { line: '用户手改的精确台词。', video_prompt: '用户手调的精确提示词' },
    autoLock: true,
    expectedBase: boardRevId,
    operationId: 'op-user-lock-1'
  });
  assert.equal(userEdit.ok, true, JSON.stringify(userEdit.data));
  await webJson(`/projects/${projectId}/revisions/${userEdit.data.id}/approve`, {});
  assert.deepEqual([...userEdit.data.value.shots[0].locked_fields].sort(), ['line', 'video_prompt']);

  // Agent tries to overwrite locked `line` -> CONFLICT
  const blocked = await agent('edit_storyboard', {
    projectId, episode: 1, action: 'patch', seq: 1,
    patch: { line: 'Agent 擅自改写的台词' },
    expectedBase: userEdit.data.id,
    operationId: 'op-agent-blocked-1'
  });
  assert.equal(blocked.isError, true);
  assert.equal(blocked.data.error?.code ?? blocked.data.code, 'CONFLICT');
  assert.match(blocked.data.error?.message ?? blocked.data.message, /人工锁定保护/);

  // Agent tries to unlock `locked_fields: []` -> CONFLICT
  const unlockBlocked = await agent('edit_storyboard', {
    projectId, episode: 1, action: 'patch', seq: 1,
    patch: { locked_fields: [] },
    expectedBase: userEdit.data.id,
    operationId: 'op-agent-unlock-blocked'
  });
  assert.equal(unlockBlocked.isError, true);
  assert.equal(unlockBlocked.data.error?.code ?? unlockBlocked.data.code, 'CONFLICT');
  assert.match(unlockBlocked.data.error?.message ?? unlockBlocked.data.message, /解除用户锁定/);

  // Agent edits an UNLOCKED field (`light`) -> succeeds & preserves locked_fields
  const safeEdit = await agent('edit_storyboard', {
    projectId, episode: 1, action: 'patch', seq: 1,
    patch: { light: '冷蓝雨夜逆光' },
    expectedBase: userEdit.data.id,
    operationId: 'op-agent-safe-1'
  });
  assert.equal(safeEdit.isError, false, JSON.stringify(safeEdit.data));
  const safeRev = await webJson(`/projects/${projectId}/revisions/${safeEdit.data.id}`);
  assert.equal(safeRev.data.value.shots[0].light, '冷蓝雨夜逆光');
  assert.deepEqual([...safeRev.data.value.shots[0].locked_fields].sort(), ['line', 'video_prompt']);

  // User unlocks the shot -> Agent can now edit line
  const unlocked = await webJson(`/projects/${projectId}/episodes/1/shots/1`, {
    patch: { locked_fields: [] },
    expectedBase: userEdit.data.id,
    operationId: 'op-user-unlock-1'
  });
  assert.equal(unlocked.ok, true);
  await webJson(`/projects/${projectId}/revisions/${unlocked.data.id}/approve`, {});

  const afterUnlock = await agent('edit_storyboard', {
    projectId, episode: 1, action: 'patch', seq: 1,
    patch: { line: '解锁后 Agent 修改的台词' },
    expectedBase: unlocked.data.id,
    operationId: 'op-agent-after-unlock'
  });
  assert.equal(afterUnlock.isError, false, JSON.stringify(afterUnlock.data));
  const afterUnlockRev = await webJson(`/projects/${projectId}/revisions/${afterUnlock.data.id}`);
  assert.equal(afterUnlockRev.data.value.shots[0].line, '解锁后 Agent 修改的台词');
});

test('3. Stale impact detects replaced character portrait and exposes lineageHistory on split shots', async t => {
  const ctx = await setup(t);
  const { dir, agent, webJson } = ctx;
  const { projectId, boardRevId, shots } = await seedDrama(ctx);
  const s1Id = shots[0].id;

  const png1 = makePng(path.join(dir, 'p1.png'), '0x3366cc');
  const png2 = makePng(path.join(dir, 'p2.png'), '0xcc3366');
  const clip = path.join(dir, 's1.mp4');
  makeSyntheticClip(clip, { duration: 1.5 });

  // Attach & accept initial portrait for 林小满
  const p1 = await agent('attach_media', { projectId, asset: '林小满', use: 'portrait', path: png1 });
  assert.equal(p1.isError, false, JSON.stringify(p1.data));
  assert.equal((await webJson(`/projects/${projectId}/media/${p1.data.media.id}/decide`, { verdict: 'approve' })).ok, true);

  // Attach & accept video for shot 1 referencing p1
  const v1 = await agent('attach_media', {
    projectId, episode: 1, shot: s1Id, use: 'video', path: clip
  });
  assert.equal(v1.isError, false, JSON.stringify(v1.data));
  assert.equal((await webJson(`/projects/${projectId}/media/${v1.data.media.id}/decide`, { verdict: 'approve' })).ok, true);

  // Before portrait change: no staleImpact
  const before = await webJson(`/projects/${projectId}/media/episodes/1`);
  const beforeS1 = before.data.shots.find(s => s.id === s1Id);
  assert.equal(beforeS1.uses.video.staleImpact, undefined);

  // Replace portrait with p2
  const p2 = await agent('attach_media', { projectId, asset: '林小满', use: 'portrait', path: png2 });
  assert.equal(p2.isError, false, JSON.stringify(p2.data));
  assert.equal((await webJson(`/projects/${projectId}/media/${p2.data.media.id}/decide`, { verdict: 'approve' })).ok, true);

  // After replacement: shotView & production-floor report stale!
  const after = await webJson(`/projects/${projectId}/media/episodes/1`);
  const afterS1 = after.data.shots.find(s => s.id === s1Id);
  assert.ok(afterS1.uses.video.staleImpact, 'expected staleImpact on video slot');
  assert.ok(afterS1.uses.video.staleImpact.reasons.some(r => r.includes('定妆照')), JSON.stringify(afterS1.uses.video.staleImpact));
  const state = shotState(afterS1);
  assert.equal(state.state, 'stale');
  assert.equal(state.bucket, 'trouble');

  // Split shot: new shot with lineage_shot_ids preserves lineageHistory of s1Id
  const split = await agent('edit_storyboard', {
    projectId, episode: 1, action: 'create', after: 1,
    shots: [minimalShot(2, { line: '拆分后的子镜。', lineage_shot_ids: [s1Id] })],
    expectedBase: boardRevId,
    operationId: 'op-split-lineage'
  });
  assert.equal(split.isError, false, JSON.stringify(split.data));
  await webJson(`/projects/${projectId}/revisions/${split.data.id}/approve`, {});
  const splitView = await webJson(`/projects/${projectId}/media/episodes/1`);
  const child = splitView.data.shots.find(s => s.seq === 2);
  assert.ok(Array.isArray(child.lineageHistory) && child.lineageHistory.some(h => h.mediaId === v1.data.media.id && h.sourceShotId === s1Id));
});

test('4. Selectable execution plan checklist skips excludedShots and excludedSteps', async t => {
  const ctx = await setup(t);
  const { dir, webJson } = ctx;
  const { projectId } = await seedDrama(ctx);

  // Propose shots plan (1..3), then start while excluding shot #1
  const draft = await webJson(`/projects/${projectId}/plans`, { template: 'shots', episode: 1, fromSeq: 1, throughSeq: 3 });
  assert.equal(draft.ok, true, JSON.stringify(draft.data));
  const planId = draft.data.plan.id;

  const started = await webJson(`/projects/${projectId}/plans/${planId}/control`, {
    action: 'start', excludedShots: [1], maxInitial: 2, maxRetakes: 1
  });
  assert.equal(started.ok, true, JSON.stringify(started.data));
  assert.equal(started.data.steps[0].state, 'skipped');
  assert.equal(started.data.steps[0].skipped, true);
  assert.equal(started.data.cursor.seq, 2);
  assert.equal(started.data.estimate.excludedCount, 1);
  assert.equal(started.data.estimate.pendingShots, 2);

  // Pause & update scope via limits to also exclude shot #2
  await webJson(`/projects/${projectId}/plans/${planId}/control`, { action: 'pause' });
  const updated = await webJson(`/projects/${projectId}/plans/${planId}/control`, {
    action: 'limits', excludedShots: [1, 2]
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.data.steps[0].state, 'skipped');
  assert.equal(updated.data.steps[1].state, 'skipped');
  assert.equal(updated.data.estimate.excludedCount, 2);
  assert.equal(updated.data.estimate.pendingShots, 1);
  await webJson(`/projects/${projectId}/plans/${planId}/control`, { action: 'cancel' });

  // Prepare plan with excludedSteps
  const p2 = await webJson('/projects/create', { title: '文字计划裁剪测试', path: path.join(dir, '文字计划裁剪测试') });
  const prep = await webJson(`/projects/${p2.data.projectId}/plans`, { template: 'prepare', excludedSteps: ['outline'] });
  assert.equal(prep.ok, true, JSON.stringify(prep.data));
  assert.equal(prep.data.steps.find(s => s.key === 'outline').state, 'skipped');
  assert.equal(prep.data.estimate.excludedCount, 1);
});

test('5. Short-clip speed-pad planner, FFmpeg pad -> restore round-trip, and edit-project speed_pad op', async t => {
  const { dir, agent } = await setup(t);

  // Pure math checks
  const p = planSpeedPad({ sourceDuration: 0.8, minTargetDuration: 4.0 });
  assert.equal(p.needed, true);
  assert.equal(p.factor, 5);
  assert.equal(p.paddedDuration, 4);
  assert.equal(p.restoreSpeed, 5);
  assert.equal(p.clamped, false);

  const longPlan = planSpeedPad({ sourceDuration: 4.5, minTargetDuration: 4.0 });
  assert.equal(longPlan.needed, false);
  assert.equal(longPlan.factor, 1);

  const clampedPlan = planSpeedPad({ sourceDuration: 0.3, minTargetDuration: 4.0, maxSlowFactor: 6 });
  assert.equal(clampedPlan.clamped, true);
  assert.equal(clampedPlan.factor, 6);

  // Real FFmpeg round-trip
  const origFile = path.join(dir, 'short-0.8s.mp4');
  const paddedFile = path.join(dir, 'padded-4s.mp4');
  const restoredFile = path.join(dir, 'restored-0.8s.mp4');
  makeSyntheticClip(origFile, { duration: 0.8, color: '0x1e88e5', freq: 520 });

  const padRes = await padShortClipForGeneration(origFile, paddedFile, { minTargetDuration: 4.0, fps: 24, muteAudio: true });
  assert.equal(padRes.needed, true);
  assert.equal(padRes.audioMuted, true);
  assert.ok(padRes.actualDuration >= 3.8 && padRes.actualDuration <= 4.3, `expected ~4s padded duration, got ${padRes.actualDuration}`);

  const restoreRes = await restorePaddedClip({
    generatedVideo: paddedFile,
    originalClip: origFile,
    output: restoredFile,
    restoreOriginalAudio: true,
    fps: 24
  });
  assert.equal(restoreRes.audioSource, 'original');
  assert.ok(Math.abs(restoreRes.actualDuration - 0.8) <= 0.12, `expected ~0.8s restored duration, got ${restoreRes.actualDuration}`);

  // edit-project speed_pad integration via MCP
  const created = await agent('manage_project', { action: 'create', mode: 'edit', path: path.join(dir, '变速补长'), title: '变速补长', prompt: '短镜头变速补长' });
  const projectId = created.data.projectId;
  const edit = (op, revision, params = {}) => agent('compose_episode', { action: 'edit', episode: 1, projectId, revision, cutPlan: { op, ...params } });

  const imp = await edit('import', 0, { sources: [origFile] });
  assert.equal(imp.isError, false, JSON.stringify(imp.data));
  const srcAssetId = imp.data.assets[0].id;

  const planned = await edit('speed_pad', imp.data.revision, { action: 'plan', assetId: srcAssetId });
  assert.equal(planned.data.speedPad.needed, true);
  assert.ok(planned.data.speedPad.factor >= 4.5);

  const padded = await edit('speed_pad', imp.data.revision, { action: 'pad', assetId: srcAssetId });
  assert.ok(padded.data.speedPad.assetId);
  assert.ok(padded.data.speedPad.actualDuration >= 3.8);

  const restored = await edit('speed_pad', padded.data.revision, {
    action: 'restore',
    generatedAssetId: padded.data.speedPad.assetId,
    originalAssetId: srcAssetId
  });
  assert.equal(restored.data.speedPad.audioSource, 'original');
  assert.ok(Math.abs(restored.data.speedPad.actualDuration - 0.8) <= 0.12);
});
