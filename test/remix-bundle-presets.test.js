import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { buildZip } from '../packages/media/zip.js';
import { importShareBundle } from '../packages/project/share-bundle.js';

function tempEnv(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-p0-2-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = openWorkspace(path.join(root, 'home'));
  const useCases = createUseCases(workspace);
  const user = { kind: 'user', actor: 'user:web', canApprove: true };
  return { root, workspace, useCases, user };
}

test('listTemplates exposes builtin remix templates with remixSlots and remixProject swaps cast/scene/style while keeping pacing', t => {
  const { root, useCases, user } = tempEnv(t);
  const { templates } = useCases.listTemplates();
  const rev = templates.find(item => item.id === 'reverse-hook-916');
  assert.ok(rev, 'reverse-hook-916 builtin template should exist');
  assert.ok(rev.remixSlots.castSlots.length >= 2);
  assert.equal(rev.remixSlots.beatSkeleton.length, 3);

  const remixed = useCases.remixProject({
    templateId: 'reverse-hook-916',
    title: '古风反转·误呈密信',
    path: path.join(root, 'remixed-project'),
    styleOverride: '水墨古风宫廷权谋，玄黑与朱砂红点缀',
    castOverrides: {
      林栀: { name: '沈青禾', appearance: '女，24岁，玄青官袍女官' },
      周明: { name: '赵太傅' }
    },
    sceneOverrides: {
      玻璃会议室: { name: '太和殿偏殿' }
    }
  }, user);

  assert.equal(remixed.remixed, true);
  const assets = useCases.getContent({ projectId: remixed.projectId, kind: 'assets' }, user);
  const names = assets.accepted.value.map(a => a.name);
  assert.ok(names.includes('沈青禾'));
  assert.ok(names.includes('赵太傅'));
  assert.ok(names.includes('太和殿偏殿'));
  assert.equal(names.includes('林栀'), false);

  const board = useCases.getContent({ projectId: remixed.projectId, kind: 'storyboard', episode: 1 }, user);
  assert.equal(board.accepted.value.shots.length, 3);
  assert.deepEqual(board.accepted.value.shots.map(s => s.duration), [3, 4, 5]);
  assert.equal(board.accepted.value.shots[0].scene, '太和殿偏殿');
  assert.equal(board.accepted.value.shots[1].speaker, '赵太傅');
});

test('exportProjectBundle & importProjectBundle produce sanitized .ob.zip and reject Zip Slip', t => {
  const { root, workspace, useCases, user } = tempEnv(t);
  const secretToken = workspace.addHost('codex');
  const remixed = useCases.remixProject({
    templateId: 'cyber-comic-ep',
    title: '赛博分享包测试',
    path: path.join(root, 'src-proj')
  }, user);

  const bundle = useCases.exportProjectBundle({ projectId: remixed.projectId }, user);
  assert.ok(Buffer.isBuffer(bundle.buffer) && bundle.buffer.length > 100);
  assert.match(bundle.filename, /\.ob\.zip$/);
  assert.equal(bundle.buffer.toString('latin1').includes(secretToken), false);
  assert.equal(bundle.buffer.toString('latin1').includes(root), false);

  const imported = useCases.importProjectBundle({
    base64: bundle.buffer.toString('base64'),
    title: '导入后的赛博漫剧',
    path: path.join(root, 'imported-proj')
  }, user);
  assert.notEqual(imported.projectId, remixed.projectId);
  assert.ok(imported.restoredContent >= 3);

  const board = useCases.getContent({ projectId: imported.projectId, kind: 'storyboard', episode: 1 }, user);
  assert.equal(board.accepted.value.shots.length, 2);

  // Zip Slip guard
  const evilZip = buildZip([
    { name: '../evil.txt', data: 'nope' },
    { name: 'bundle.json', data: JSON.stringify({ format: 'openbacklot.share-bundle', schemaVersion: 1, title: 'x' }) }
  ]);
  assert.throws(() => importShareBundle(evilZip, path.join(root, 'evil-target')), /不安全路径|无效|缺少/);
});

test('listCreativePresets exposes 6 categories and supports category filtering', t => {
  const { useCases } = tempEnv(t);
  const all = useCases.listCreativePresets();
  assert.equal(all.categories.length, 6);
  assert.ok(all.presets.length >= 18);
  const cam = useCases.listCreativePresets({ category: 'camera' });
  assert.ok(cam.presets.length >= 3);
  assert.ok(cam.presets.every(p => p.category === 'camera'));
});
