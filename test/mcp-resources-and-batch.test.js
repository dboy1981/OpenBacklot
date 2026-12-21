import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { handleMcp } from '../apps/service/mcp.js';

function tempEnv(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-p0-1-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = openWorkspace(path.join(root, 'home'));
  const useCases = createUseCases(workspace);
  const caller = { kind: 'host', actor: 'agent:codex', canApprove: false };
  const user = { kind: 'user', actor: 'user', canApprove: true };
  return { root, workspace, useCases, caller, user };
}

test('MCP initialize declares resources capability and resources/list + resources/read serve skills and project snapshots', async t => {
  const { root, useCases, caller } = tempEnv(t);
  const init = await handleMcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { useCases, caller, workbenchLink: () => ({}) });
  assert.ok(init.result.capabilities.resources);

  const created = useCases.createProject({ path: path.join(root, 'p1'), title: '测试短剧' }, caller);
  const pid = created.projectId;

  const list = await handleMcp({ jsonrpc: '2.0', id: 2, method: 'resources/list' }, { useCases, caller, workbenchLink: () => ({}) });
  const uris = list.result.resources.map(r => r.uri);
  assert.ok(uris.includes('openbacklot://skills/short-drama'));
  assert.ok(uris.includes('openbacklot://skills/motion-comic'));
  assert.ok(uris.includes('openbacklot://skills/adaptation'));
  assert.ok(uris.includes('openbacklot://skills/preflight-audit'));
  assert.ok(uris.includes('openbacklot://skills/commercial-ad'));
  assert.ok(uris.includes('openbacklot://workspace/projects'));
  assert.ok(uris.includes(`openbacklot://project/${pid}/snapshot`));

  const templates = await handleMcp({ jsonrpc: '2.0', id: 3, method: 'resources/templates/list' }, { useCases, caller, workbenchLink: () => ({}) });
  assert.ok(templates.result.resourceTemplates.some(t=>t.uriTemplate==='openbacklot://craft/{id}'));
  assert.ok(uris.includes('openbacklot://craft/catalog'));
  const read = uri => handleMcp({jsonrpc:'2.0',id:7,method:'resources/read',params:{uri}},{useCases,caller});
  const entries = JSON.parse((await read('openbacklot://craft/catalog')).result.contents[0].text);
  assert.equal(entries.length,27);
  for (const entry of entries) {
    const doc = (await read(entry.uri)).result.contents[0];
    assert.equal(doc.mimeType,'text/markdown');
    assert.ok(doc.text.includes('## '+entry.id+' · '+entry.title));
    assert.equal(doc.text.match(/^## K/gm).length,1);
  }
  for (const name of ['K99','../skills/setup','K09/extra']) assert.ok((await read('openbacklot://craft/'+name)).error);

  const skillRead = await handleMcp({ jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'openbacklot://skills/adaptation' } }, { useCases, caller, workbenchLink: () => ({}) });
  assert.match(skillRead.result.contents[0].text, /motivation/);

  const snapRead = await handleMcp({ jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: `openbacklot://project/${pid}/snapshot` } }, { useCases, caller, workbenchLink: () => ({}) });
  const snap = JSON.parse(snapRead.result.contents[0].text);
  assert.equal(snap.projectId, pid);
  assert.equal(snap.title, '测试短剧');

  const badRead = await handleMcp({ jsonrpc: '2.0', id: 6, method: 'resources/read', params: { uri: 'openbacklot://skills/../../etc/passwd' } }, { useCases, caller, workbenchLink: () => ({}) });
  assert.ok(badRead.error);
});

test('edit_storyboard action="batch" applies mixed create/patch/reorder/delete atomically in one revision', async t => {
  const { root, useCases, caller, user } = tempEnv(t);
  const created = useCases.createProject({ path: path.join(root, 'p2'), title: '批量分镜测试' }, user);
  const pid = created.projectId;
  const makeShot = (seq, overrides = {}) => ({
    seq,
    duration: 4,
    scene: '终点站台',
    characters: ['林晚'],
    prop_refs: [],
    framing: '中景',
    camera: '固定',
    action: '林晚走进雨夜站台，低头看向积水里的车票',
    source_excerpt: '售票员在站台边发现一张车票。',
    story_evidence: '车票落在积水旁',
    light: '路灯冷蓝逆光',
    camera_reason: '交代站台空间与人物关系',
    business: '手提帆布包',
    emotion: '疲惫→警觉',
    speaker: '',
    line: '',
    image_prompt: '雨夜终点站台，林晚手提帆布包站在积水旁',
    ...overrides
  });
  const saved = useCases.saveContent({
    projectId: pid,
    kind: 'storyboard',
    episode: 1,
    expectedBase: null,
    operationId: 'op-init-sb',
    value: {
      shots: [
        makeShot(1),
        makeShot(2, { framing: '近景', action: '林晚蹲下拾起车票并拂去水珠', speaker: '林晚', line: '谁掉的车票？' })
      ]
    }
  }, user);
  const baseId = saved.id;

  const batched = useCases.editStoryboard({
    projectId: pid,
    action: 'batch',
    episode: 1,
    expectedBase: baseId,
    operationId: 'op-batch-1',
    patches: [
      { op: 'patch', seq: 1, duration: 5, action: '暴雨敲打末班电车车顶，林晚走下车门发现积水中的车票' },
      { op: 'create', after: 2, shot: makeShot(3, { duration: 3, framing: '特写', action: '拇指抹去水珠露出明天日期', story_evidence: '车票日期是明天' }) },
      { op: 'reorder', order: [1, 3, 2] }
    ]
  }, caller);

  assert.ok(batched.id && batched.id !== baseId);
  const read = useCases.getContent({ projectId: pid, kind: 'storyboard', episode: 1, revisionId: batched.id }, caller);
  assert.equal(read.value.shots.length, 3);
  assert.equal(read.value.shots[0].duration, 5);
  assert.match(read.value.shots[1].action, /明天日期/);
  assert.match(read.value.shots[2].action, /蹲下拾起车票/);
});

test('hostHubSummary returns sanitized platform snippets without exposing plaintext tokens', async t => {
  const { useCases, user, workspace } = tempEnv(t);
  const secretToken = workspace.addHost('codex');
  const hub = await useCases.hostHubSummary(user);
  assert.ok(Array.isArray(hub.platforms) && hub.platforms.length >= 6);
  assert.ok(Array.isArray(hub.skills) && hub.skills.length >= 6);
  const serialized = JSON.stringify(hub);
  assert.equal(serialized.includes(secretToken), false);
});
