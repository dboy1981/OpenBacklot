import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { extractMentions } from '../apps/workbench/mention-picker.js';

test('projectLineageGraph builds asset-to-shot DAG edges, impactMap, and @mention targets', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-p1-1-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const useCases = createUseCases(openWorkspace(path.join(root, 'home')));
  const user = { kind: 'user', actor: 'user:web', canApprove: true };

  const proj = useCases.remixProject({
    templateId: 'reverse-hook-916',
    title: '血缘图测试剧',
    path: path.join(root, 'p')
  }, user);

  const graph = useCases.projectLineageGraph({ projectId: proj.projectId, episode: 1 });
  assert.equal(graph.episode, 1);
  assert.equal(graph.summary.shotCount, 3);
  assert.ok(graph.summary.assetCount >= 3);
  assert.ok(graph.summary.edgeCount >= 5);

  const linNode = graph.nodes.find(n => n.kind === 'asset' && n.label === '林栀');
  assert.ok(linNode);
  assert.deepEqual(graph.impactMap[linNode.id], ['shot:E1:S1', 'shot:E1:S3']);

  // @mention structured extraction
  const parsed = extractMentions('把 @S01 和 @S03 里 @林栀 的眼神稍微放慢半秒', graph.mentionTargets);
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed.map(m => m.token), ['@S01', '@S03', '@林栀']);
});
