// 作品位置：不选文件夹时建在默认作品目录；不能建在程序目录；迁移与删除（回收站 / 只从列表移除）。
// 以及大纲、设定库、剧本在通过规则检查时自动采纳，有阻断问题时留作候选。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';

const repo = fileURLToPath(new URL('../', import.meta.url));

async function boot(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-location-')));
  const prior = process.env.OPENBACKLOT_PROJECTS;
  process.env.OPENBACKLOT_PROJECTS = path.join(dir, '作品库');
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50 });
  t.after(async () => {
    await svc.close().catch(() => {});
    if (prior == null) delete process.env.OPENBACKLOT_PROJECTS; else process.env.OPENBACKLOT_PROJECTS = prior;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const token = svc.workspace.addHost('codex');
  let rpc = 0;
  const agent = async (name, args) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }) });
    const body = await res.json();
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, { method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  return { dir, agent, web, svc };
}

test('新建作品：不选文件夹建在默认作品目录的同名新文件夹；程序目录与设置目录拒绝', async t => {
  const { dir, agent, web } = await boot(t);
  const root = path.join(dir, '作品库');
  const a = await agent('manage_project', { action: 'create',  title: '好车' });
  assert.equal(a.path, path.join(root, '好车'));
  assert.equal(a.location, 'default');
  const b = await agent('manage_project', { action: 'create',  title: '好车' });
  assert.equal(b.path, path.join(root, '好车 (2)'), '同名时另建新文件夹，不覆盖');
  assert.equal((await agent('manage_project', { action: 'create',  title: 'a/b:c' })).path, path.join(root, 'a-b-c'), '文件名里的非法字符换掉');
  assert.equal((await agent('manage_project', { action: 'create', })).error.code, 'INVALID', '不选文件夹时须给作品名');

  const chosen = await agent('manage_project', { action: 'create',  path: path.join(dir, '破狼') });
  assert.equal(chosen.location, 'chosen');

  for (const bad of [path.join(repo, '不该建在这里'), path.join(repo, 'test', '不该建在这里'), path.join(dir, 'home', '不该建在这里')]) {
    const r = await agent('manage_project', { action: 'create',  path: bad, title: '好车' });
    assert.equal(r.error?.code, 'INVALID', bad);
    assert.ok(!fs.existsSync(bad), '没有留下文件夹：' + bad);
  }
  // 别处的一份 OpenBacklot 源码也算程序目录
  const checkout = path.join(dir, 'checkout');
  fs.mkdirSync(checkout);
  fs.writeFileSync(path.join(checkout, 'package.json'), JSON.stringify({ name: 'openbacklot' }));
  assert.equal((await agent('manage_project', { action: 'create',  path: path.join(checkout, '好车') })).error.code, 'INVALID');

  // 默认作品目录只有本机用户能改
  assert.equal((await web('/workspace')).data.projectsRoot, root);
  const other = path.join(dir, '新作品库');
  assert.equal((await web('/workspace', { path: other })).data.projectsRoot, other);
  assert.equal((await agent('manage_project', { action: 'create',  title: '换了目录' })).path, path.join(other, '换了目录'));
  assert.equal((await web('/workspace', { path: path.join(repo, 'x') })).status, 400);
  assert.equal((await web('/workspace', { path: null })).data.isDefault, true);
});

test('迁移与删除：整目录搬走、ID 不变；删除进回收站可恢复；只从列表移除保留文件夹', async t => {
  const { dir, agent, web } = await boot(t);
  const p = await agent('manage_project', { action: 'create',  title: '破狼' });
  const projectId = p.projectId;
  await agent('manage_project', { action: 'originals', subAction: 'import',  projectId, name: '来稿.txt', text: '原稿' });

  const to = path.join(dir, '移动硬盘', '破狼');
  assert.equal((await agent('manage_project', { projectId, action: 'move', path: to })).error.code, 'INVALID', '父目录须已存在');
  fs.mkdirSync(path.dirname(to));
  assert.equal((await agent('manage_project', { projectId, action: 'move', path: path.join(repo, '破狼') })).error.code, 'INVALID');
  const moved = await agent('manage_project', { projectId, action: 'move', path: to });
  assert.equal(moved.projectId, projectId);
  assert.equal(moved.path, to);
  assert.ok(!fs.existsSync(p.path) && fs.existsSync(path.join(to, '01-原稿', '来稿.txt')));
  assert.equal((await agent('manage_project', { action: 'originals', subAction: 'list',  projectId })).originals[0].text, '原稿', '迁移后照常读写');
  assert.equal((await agent('manage_project', { projectId, action: 'move', path: to })).error.code, 'CONFLICT', '目标已存在');

  // 有 Agent 正在处理的任务时不迁移、不删除
  const task = (await web(`/projects/${projectId}/tasks`, { kind: 'outline', instructions: '写大纲' })).data;
  const claim = await agent('manage_tasks', { action: 'claim',  projectId, taskId: task.id });
  assert.equal((await agent('manage_project', { projectId, action: 'move', path: path.join(dir, 'x') })).error.code, 'CONFLICT');
  assert.equal((await agent('manage_project', { projectId, action: 'delete', confirmTitle: '破狼' })).error.code, 'CONFLICT');
  await agent('manage_tasks', { action: 'release',  projectId, taskId: task.id, leaseToken: claim.leaseToken });

  assert.equal((await agent('manage_project', { projectId, action: 'delete', confirmTitle: '破' })).error.code, 'INVALID', '须确认作品名');
  const del = (await web(`/projects/${projectId}/delete`, { confirmTitle: '破狼' })).data;
  assert.ok(del.trashedTo.startsWith(path.join(dir, 'home', 'trash')));
  assert.ok(!fs.existsSync(to) && fs.existsSync(path.join(del.trashedTo, 'openbacklot.json')));
  assert.equal((await web('/projects')).data.length, 0);
  const back = await agent('manage_project', { action: 'open',  path: del.trashedTo });
  assert.equal(back.projectId, projectId, '从回收站打开即恢复');

  const forgot = await agent('manage_project', { projectId, action: 'delete', mode: 'forget' });
  assert.equal(forgot.mode, 'forget');
  assert.ok(fs.existsSync(del.trashedTo), '只从列表移除时文件夹保留');
  assert.equal((await agent('manage_project', { action: 'list', })).items.length, 0);
});

test('审核：Agent 交的一律待审；用户自己上传或编辑的大纲、剧本和导入的素材直接生效', async t => {
  const { agent, web } = await boot(t);
  const { projectId } = await agent('manage_project', { action: 'create',  title: '审核' });
  const P = `/projects/${projectId}`;
  const outline = writingGuide('outline').example;

  // Agent 交的大纲、设定库、剧本：候选
  const byAgent = await agent('save_content', { kind: 'outline',  projectId, value: outline, expectedBase: null, operationId: 'o1' });
  assert.equal(byAgent.state, 'candidate');
  assert.equal(byAgent.autoApproved, false);
  const assets = await agent('save_content', { kind: 'assets',  projectId, value: writingGuide('assets').example, expectedBase: null, operationId: 'a1' });
  assert.equal(assets.state, 'candidate', '设定库由用户审核');
  assert.equal((await web(`${P}/revisions/${assets.id}/approve`, { operationId: 'wa1' })).status, 200);

  // 用户在网页上传大纲：基于 Agent 的候选也行，直接生效
  const own = (await web(`${P}/content/outline`, { value: { ...outline, logline: '我自己写的一句话故事' }, expectedBase: byAgent.id, operationId: 'w1' })).data;
  assert.equal(own.state, 'accepted', JSON.stringify(own));
  assert.equal(own.autoApproved, true);
  assert.equal((await agent('get_content', { kind: 'outline',  projectId })).accepted.value.logline, '我自己写的一句话故事');

  // 用户上传剧本（带剧情状态）直接生效；Agent 再改剧本仍是候选
  const script = writingGuide('episode').example.script;
  const ownScript = (await web(`${P}/content/episode`, { episode: 1, text: script, expectedBase: null, operationId: 'w2',
    value: { script, narrative_state: writingGuide('story_state').example } })).data;
  assert.equal(ownScript.state, 'accepted');
  assert.equal((await web(`${P}/content/story_state?episode=1`)).data.accepted != null, true, '随剧本的剧情状态一并生效');
  const agentScript = await agent('save_content', { kind: 'episode',  projectId, episode: 1, text: script + '\n△周衡起身。', expectedBase: ownScript.id, operationId: 'e2' });
  assert.equal(agentScript.state, 'candidate');

  // 分镜即便是用户自己交的，也还是候选（不在直接生效之列）
  const board = (await web(`${P}/content/storyboard`, { episode: 1, value: writingGuide('storyboard').example, expectedBase: null, operationId: 'w3' })).data;
  assert.equal(board.state, 'candidate');
  assert.equal((await web(`${P}/revisions/${board.id}/approve`, { operationId: 'wb' })).status, 200);
  const shot = (await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 })).accepted.value.shots[0].id;

  // 素材：用户导入的直接采纳，Agent 交回的待审
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');
  const mine = (await web(`${P}/media/attach`, { episode: 1, shot, use: 'first_frame', base64: png.toString('base64'), filename: 'a.png', operationId: 'm1' })).data;
  assert.equal(mine.autoApproved, true, JSON.stringify(mine));
  assert.equal(mine.media.state, 'accepted');
  const theirs = await agent('attach_media', { projectId, episode: 1, shot, use: 'first_frame', base64: (() => { const b = Buffer.from(png); b[45] ^= 1; return b; })().toString('base64'), operationId: 'm2' });
  assert.equal(theirs.autoApproved, false, JSON.stringify(theirs));
  assert.equal(theirs.media.state, 'candidate');

  // Agent 完成的任务：仍等用户采纳
  const task = (await web(`${P}/tasks`, { kind: 'outline', instructions: '改一下' })).data;
  const claim = await agent('manage_tasks', { action: 'claim',  projectId, taskId: task.id });
  const done = await agent('complete_task', { projectId, taskId: task.id, leaseToken: claim.leaseToken, inputBase: claim.context.inputBase,
    content: JSON.stringify({ ...outline, logline: 'Agent 改的' }), operationId: 't1' });
  assert.equal(done.task.status, 'waiting_author');
  assert.equal((await agent('get_content', { kind: 'outline',  projectId })).accepted.value.logline, '我自己写的一句话故事');
});
