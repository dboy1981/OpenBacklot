import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { compactMcpBody } from '../apps/service/mcp-compact.js';
import { writingGuide } from '../packages/production/guides.js';

const user = { kind: 'user', actor: 'user:web', canApprove: true };
const host = { kind: 'host', actor: 'agent:cindy', canApprove: false };

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-guide-reuse-'));
  const svc = createUseCases(openWorkspace(path.join(dir, 'home')));
  t.after(() => { svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { projectId } = svc.createProject({ path: path.join(dir, 'project'), title: '追逐' }, user);
  const get = (kind, args = {}) => svc.getWritingGuide({ projectId, kind, episode: 1, ...args });
  let base = null;
  function setDirector(value) {
    const rev = svc.saveContent({ projectId, kind: 'director', value, expectedBase: base, operationId: 'save-' + (base ?? 'initial') }, host);
    svc.approveRevision({ projectId, revisionId: rev.id, operationId: 'accept-' + rev.id }, user);
    base = rev.id;
  }
  return { get, setDirector };
}

test('Writing guide reuses only an explicitly known brief across stages, without changing the digest', t => {
  const { get, setDirector } = setup(t);
  assert.equal(get('assets').directorKey, undefined);
  setDirector(writingGuide('director').example);
  const assets = get('assets');
  assert.match(assets.dynamicInstructions, /【导演总纲/);
  assert.ok(assets.directorKey);
  const fresh = get('storyboard');
  const knownDirectorKey = assets.directorKey;
  const reused = get('storyboard', { knownDirectorKey });
  assert.equal(reused.directorKey, knownDirectorKey);
  assert.equal(reused.directorUnchanged, true);
  assert.equal(reused.guideDigest, fresh.guideDigest);
  assert.match(reused.dynamicInstructions, /创作简报/);
  assert.doesNotMatch(reused.instructions, /【导演总纲/);
  assert.doesNotMatch(reused.dynamicInstructions, /【导演总纲/);
  const delta = body => compactMcpBody('get_writing_guide', { includeStatic: false }, body);
  assert.equal(delta(reused).directorUnchanged, true);
  assert.equal(delta(reused).directorKey, knownDirectorKey);
  assert.ok(Buffer.byteLength(JSON.stringify(delta(reused))) < Buffer.byteLength(JSON.stringify(delta(fresh))) * 0.6);
  assert.match(get('storyboard').instructions, /【导演总纲/);
  const knownGuideDigest = reused.guideDigest;
  const unchanged = get('storyboard', { knownGuideDigest });
  assert.equal(unchanged.unchanged, true);
  assert.equal(unchanged.directorKey, knownDirectorKey);
  assert.equal(unchanged.dynamicInstructions, undefined);
  const full = get('storyboard', { knownGuideDigest, knownDirectorKey, mode: 'full' });
  assert.match(full.instructions, /【导演总纲/);
  assert.ok(full.outputSchema);
});

test('A changed director invalidates both keys and returns all dynamic rules on a static hit', t => {
  const { get, setDirector } = setup(t);
  const d = writingGuide('director').example;
  setDirector(d);
  const initial = get('storyboard');
  const known = { knownGuideDigest: initial.guideDigest, knownDirectorKey: initial.directorKey };
  setDirector({ ...d, lighting_and_color: { ...d.lighting_and_color, color_palette: '雾蓝配琥珀金' } });
  const changed = get('storyboard', known);
  const fresh = get('storyboard');
  assert.equal(changed.staticUnchanged, true);
  assert.equal(changed.guideDigest, fresh.guideDigest);
  assert.notEqual(changed.guideDigest, initial.guideDigest);
  assert.notEqual(changed.directorKey, initial.directorKey);
  assert.equal(changed.example, undefined);
  assert.equal(changed.dynamicInstructions, fresh.dynamicInstructions);
  assert.match(changed.dynamicInstructions, /雾蓝配琥珀金/);
  assert.deepEqual(changed.productionPolicies, fresh.productionPolicies);
  assert.deepEqual(changed.preferences, fresh.preferences);
  const projected = compactMcpBody('get_writing_guide', known, changed);
  assert.equal(projected.dynamicInstructions, fresh.dynamicInstructions);
  assert.equal(projected.manualRef, fresh.manualRef);
  assert.equal(projected.staticUnchanged, true);
  assert.equal(projected.directorKey, fresh.directorKey);
  assert.equal(get('storyboard', { knownGuideDigest: changed.guideDigest }).unchanged, true);
});

test('Delta preserves situational rules and music while the director brief is reused', () => {
  const director = writingGuide('director').example;
  const { directorKey } = writingGuide('assets', { director });
  const guide = writingGuide('storyboard', { director, knownDirectorKey: directorKey, text: '雨夜，两人在屋顶追逐打斗。' });
  const musicTimeline = { bpm: 100, rules: ['跟随鼓点切镜'] };
  const projected = compactMcpBody('get_writing_guide', { mode: 'delta' }, { ...guide, musicTimeline });
  assert.ok(guide.situationalInstructions);
  assert.equal(projected.situationalInstructions, guide.situationalInstructions);
  assert.deepEqual(projected.musicTimeline, musicTimeline);
  assert.doesNotMatch(projected.dynamicInstructions, /【导演总纲/);
});
