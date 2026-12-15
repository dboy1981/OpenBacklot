import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProject, openProject } from '../packages/project/index.js';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, '短剧 甲');
  createProject(root);
  return root;
}

test('原稿保留 BOM、空格及 CRLF，重复导入可重试，移动后可回读', t => {
  const root = fixture(t);
  const bytes = Buffer.from('\uFEFF第一集  \r\n  别动。\r\n');
  const project = openProject(root);
  const original = project.importOriginal('来稿.txt', bytes);
  assert.equal(project.importOriginal('来稿.txt', bytes).id, original.id);
  assert.throws(() => project.importOriginal('来稿.txt', Buffer.from('修改')), /锁定/);
  assert.throws(() => project.importOriginal('../来稿.txt', bytes), /无效/);
  project.close();
  const moved = root + ' 移动';
  fs.renameSync(root, moved);
  const reopened = openProject(moved);
  try {
    assert.equal(reopened.status().revisions.length, 1);
    assert.deepEqual(fs.readFileSync(path.join(moved, original.target)), bytes);
  } finally { reopened.close(); }
});

test('两个调用者只采纳同一基准的一份候选，保留外部文件修改', t => {
  const root = fixture(t);
  const a = openProject(root), b = openProject(root);
  try {
    const x = a.submitBoard(1, Buffer.from('初稿'));
    assert.equal(b.submitBoard(1, Buffer.from('初稿')).id, x.id);
    const y = b.submitBoard(1, Buffer.from('另稿'));
    a.approveBoard(x.id);
    assert.equal(b.approveBoard(x.id).id, x.id);
    assert.throws(() => b.approveBoard(y.id), /基准/);
    const next = b.submitBoard(1, Buffer.from('二稿'), x.id);
    fs.writeFileSync(path.join(root, x.target), '外部修改');
    b.approveBoard(next.id);
    assert.equal(fs.readFileSync(path.join(root, x.target), 'utf8'), '二稿');
    assert.ok(a.status().revisions.some(r => fs.readFileSync(path.join(root, r.file),'utf8') === '外部修改'));
  } finally { a.close(); b.close(); }
});

test('素材落盘失败可重开恢复，历史版本保持可读', t => {
  const root = fixture(t);
  const project = openProject(root);
  const candidate = project.submitBoard(1, Buffer.from('镜头一'));
  const obstacle = path.join(root, '03-分集', 'E001');
  fs.writeFileSync(obstacle, '已有文件');
  assert.throws(() => project.approveBoard(candidate.id));
  project.close();
  fs.renameSync(obstacle, obstacle + '.saved');
  const recovered = openProject(root);
  try {
    assert.equal(fs.readFileSync(path.join(root, candidate.target), 'utf8'), '镜头一');
    assert.equal(recovered.status().revisions[0].accepted, 1);
  } finally { recovered.close(); }
});
