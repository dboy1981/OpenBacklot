import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { contentTarget, createProject, openProject, targetInfo } from '../packages/project/index.js';

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-content-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, '作品');
  createProject(root);
  const p = openProject(root);
  t.after(() => p.close());
  return { p, root };
}
const json = v => Buffer.from(JSON.stringify(v));

test('内容目标：每类内容一个文件，可反查类型与集数', () => {
  assert.equal(contentTarget('outline'), '03-分集/大纲.json');
  assert.equal(contentTarget('assets'), '02-设定库/设定库.json');
  assert.equal(contentTarget('storyboard', 3), '03-分集/E003/分镜.json');
  assert.equal(contentTarget('episode', 12), '03-分集/E012/剧本.md');
  assert.deepEqual(targetInfo('03-分集/E003/场面调度.json'), { kind: 'blocking', episode: 3 });
  assert.deepEqual(targetInfo('02-设定库/设定库.json'), { kind: 'assets', episode: null });
  assert.throws(() => contentTarget('storyboard'), /集数/);
});

test('在候选上继续改：链上包含已采纳版本即可采纳；采纳一支后兄弟分支过期', t => {
  const { p, root } = project(t);
  const target = contentTarget('storyboard', 1);
  const v1 = p.submit(target, json({ shots: [1] }), null);
  p.approve(v1.id);
  const a = p.submit(target, json({ shots: [1, 2] }), v1.id);
  const a2 = p.submit(target, json({ shots: [1, 2, 3] }), a.id, { operationId: 'edit-a2' });
  assert.equal(p.submit(target, json({ shots: [1, 2, 3] }), a.id, { operationId: 'edit-a2' }).id, a2.id, '同一操作只产生一份草稿');
  const b = p.submit(target, json({ shots: ['b'] }), v1.id);
  assert.deepEqual(Object.fromEntries(p.view(target).revisions.map(r => [r.id, r.state])),
    { [v1.id]: 'accepted', [a.id]: 'candidate', [a2.id]: 'candidate', [b.id]: 'candidate' });

  p.approve(a2.id);
  const states = Object.fromEntries(p.view(target).revisions.map(r => [r.id, r.state]));
  assert.equal(states[a2.id], 'accepted');
  assert.equal(states[v1.id], 'superseded');
  assert.equal(states[b.id], 'stale');
  assert.equal(states[a.id], 'stale', '被跳过的中间稿不能再采纳');
  assert.throws(() => p.approve(b.id), e => e.code === 'CONFLICT');
  assert.throws(() => p.submit(target, json({ x: 1 }), b.id), e => e.code === 'CONFLICT' && e.details.baseState === 'stale');
  assert.throws(() => p.submit(target, json({ x: 1 }), null), e => e.code === 'CONFLICT', '已有采纳版本时不能从空白开始');
  assert.equal(fs.readFileSync(path.join(root, target), 'utf8'), JSON.stringify({ shots: [1, 2, 3] }));
});

test('退回：带意见，退回的版本不能采纳也不能作为基准；可以重交', t => {
  const { p } = project(t);
  const target = contentTarget('outline');
  const v = p.submit(target, json({ episodes: [] }), null, { actor: 'agent:codex' });
  p.reject(v.id, { note: '主角动机不清楚', actor: 'user:web' });
  const row = p.view(target).revisions[0];
  assert.equal(row.state, 'rejected');
  assert.equal(row.review.note, '主角动机不清楚');
  assert.throws(() => p.approve(v.id), /退回/);
  assert.throws(() => p.submit(target, json({ episodes: [1] }), v.id), e => e.details.baseState === 'rejected');
  const again = p.submit(target, json({ episodes: [1] }), null);
  assert.equal(p.approve(again.id).id, again.id);
  assert.deepEqual(p.events().filter(e => e.target === target).map(e => e.type), ['candidate', 'rejected', 'candidate', 'accepted']);
});

test('外部编辑 JSON 内容在下一次采纳前被保留为候选', t => {
  const { p, root } = project(t);
  const target = contentTarget('assets');
  const v1 = p.approve(p.submit(target, json([{ name: '林岚' }]), null).id);
  fs.writeFileSync(path.join(root, target), JSON.stringify([{ name: '林岚（外部改）' }]));
  const v2 = p.submit(target, json([{ name: '林岚', age: 28 }]), v1.id);
  p.approve(v2.id);
  const external = p.view(target).revisions.find(r => r.source === 'external');
  assert.ok(external, '外部修改保留为一版');
  assert.equal(p.read(external.id).bytes.toString(), JSON.stringify([{ name: '林岚（外部改）' }]));
});
