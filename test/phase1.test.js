// 第一阶段验收（插件设计“交付剧本到分镜”）：导入原稿，Agent 经 MCP 写大纲、设定库、一集剧本与三镜分镜，
// 网页逐项采纳；MCP 与网页交替编辑同一镜：原稿保留、旧版冲突、一次提交只产生一份草稿；重启后读回同一版本。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';

async function boot(home) {
  const svc = await startService({ home, port: 0, pollMs: 50 });
  let rpc = 0;
  const host = token => async (name, args) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }) });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, { method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  return { svc, host, web };
}

test('剧本到分镜：Agent 写、网页采纳，交替改同一镜，原稿保留，重启读回', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-phase1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  let { svc, host, web } = await boot(home);
  const services = [svc];
  t.after(async () => { for (const s of services) await s.close().catch(() => {}); });
  const token = svc.workspace.addHost('codex');
  let agent = host(token);

  // 原稿：字节保留（含 BOM 与 CRLF）
  const episodeGuide = writingGuide('episode');
  const original = '﻿' + episodeGuide.example.script.replace(/\n/g, '\r\n');
  const { projectId } = (await web('/projects/create', { path: path.join(dir, '破狼'), title: '破狼' })).data;
  const P = `/projects/${projectId}`;
  assert.equal((await web(P + '/originals', { name: '来稿.txt', text: original })).status, 200);
  assert.equal((await agent('manage_project', { action: 'originals', subAction: 'list',  projectId })).originals[0].text, original);

  // 计划：先写大纲
  const plan0 = await agent('get_plan', { projectId });
  assert.equal(plan0.steps.find(s => s.key === 'outline').status, 'todo');
  assert.equal(plan0.next.key, 'outline');

  // 写作说明 → 交稿 → 网页采纳（大纲、设定库）
  const approve = async rev => {
    const r = await web(`${P}/revisions/${rev}/approve`, { operationId: 'web-' + rev });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };
  for (const kind of ['outline', 'assets']) {
    const guide = await agent('get_writing_guide', { kind, projectId });
    assert.ok(guide.instructions.length > 100 && guide.outputSchema);
    const sub = await agent('save_content', { kind, projectId, value: guide.example, expectedBase: null, operationId: `${kind}-1` });
    assert.equal(sub.state, 'candidate', JSON.stringify(sub.error));
    assert.equal(sub.autoApproved, false, 'Agent 交的稿要用户审核');
    assert.equal(sub.source, 'agent:codex');
    await approve(sub.id);
  }
  // 结构不符：逐字段错误
  const bad = await agent('save_content', { kind: 'outline',  projectId, value: writingGuide('outline').example, expectedBase: null, operationId: 'bad-1' });
  assert.equal(bad.error.code, 'CONFLICT', '已有采纳版本时 null 基准冲突');
  const bad2 = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots: [{ seq: 1 }] }, expectedBase: null, operationId: 'bad-2' });
  assert.equal(bad2.error.code, 'INVALID');
  assert.ok(bad2.error.details.errors.length > 0 && bad2.error.details.errors[0].path);

  // 剧本：改写稿以建议稿提交，原稿不变；带剧情状态一并登记
  const script = await agent('save_content', { kind: 'episode',  projectId, episode: 1, text: episodeGuide.example.script, expectedBase: null, operationId: 'ep1',
    value: { script: episodeGuide.example.script, narrative_state: writingGuide('story_state').example } });
  assert.equal(script.state, 'candidate', JSON.stringify(script.error));
  assert.ok(script.checks, '剧本带规则检查');
  await approve(script.id);
  assert.ok((await agent('get_content_unused', {})).error, '未知工具报错');
  const state = await web(`${P}/content/story_state?episode=1`);
  assert.equal(state.data.revisions.length, 1, '剧情状态随剧本登记为候选');
  assert.equal(state.data.revisions[0].state, 'candidate');

  // 三镜分镜
  const sbExample = writingGuide('storyboard').example;
  const three = { ...sbExample, shots: [0, 1, 2].map(i => ({ ...sbExample.shots[0], seq: i + 1, duration: 2, action: `第 ${i + 1} 镜动作` })) };
  const board = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: three, expectedBase: null, operationId: 'sb1' });
  assert.equal(board.state, 'candidate', JSON.stringify(board.error));
  assert.equal(board.value.shots.length, 3);
  assert.ok(board.checks && 'byShot' in board.checks);
  const v1 = await approve(board.id);
  assert.ok(fs.existsSync(path.join(dir, '破狼', '03-分集', 'E001', '分镜.md')), '采纳后生成可读分镜');

  // 交替编辑同一镜：Agent 与网页都基于 v1 改第 2 镜
  const agentEdit = await agent('edit_storyboard', { action: 'patch',  projectId, episode: 1, seq: 2, patch: { action: 'Agent 改的第 2 镜' }, expectedBase: v1.id, operationId: 'shot2-a' });
  const again = await agent('edit_storyboard', { action: 'patch',  projectId, episode: 1, seq: 2, patch: { action: 'Agent 改的第 2 镜' }, expectedBase: v1.id, operationId: 'shot2-a' });
  assert.equal(again.id, agentEdit.id, '一次提交只产生一份草稿');
  const webEdit = (await web(`${P}/episodes/1/shots/2`, { patch: { action: '网页改的第 2 镜' }, expectedBase: v1.id, operationId: 'shot2-w' })).data;
  assert.equal(webEdit.source, 'user:web');
  // 在 Agent 候选上继续改第 3 镜：链上包含已采纳版本，可采纳
  const chained = await agent('edit_storyboard', { action: 'patch',  projectId, episode: 1, seq: 3, patch: { action: '续改第 3 镜' }, expectedBase: agentEdit.id, operationId: 'shot3-a' });
  await approve(webEdit.id);
  const late = await web(`${P}/revisions/${chained.id}/approve`, { operationId: 'late' });
  assert.equal(late.status, 409, '基于旧版的修改冲突');
  const stale = await agent('edit_storyboard', { action: 'patch',  projectId, episode: 1, seq: 1, patch: { action: 'x' }, expectedBase: agentEdit.id, operationId: 'shot1-a' });
  assert.equal(stale.error.code, 'CONFLICT');
  const current = await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 });
  assert.equal(current.accepted.id, webEdit.id);
  assert.equal(current.accepted.value.shots[1].action, '网页改的第 2 镜');
  assert.equal(current.revisions.find(r => r.id === agentEdit.id).state, 'stale');

  // 退回：意见对 Agent 可见
  const redo = await agent('edit_storyboard', { action: 'patch',  projectId, episode: 1, seq: 1, patch: { action: '再改第 1 镜' }, expectedBase: webEdit.id, operationId: 'shot1-b' });
  assert.equal((await web(`${P}/revisions/${redo.id}/reject`, { note: '动作不要改' })).status, 200);
  assert.equal((await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 })).revisions.find(r => r.id === redo.id).review.note, '动作不要改');
  assert.equal((await agent('approve_revision', {})).error.code, 'RPC', '宿主没有采纳工具');

  // 结构化任务：网页发起分镜任务，Agent 交 JSON，校验后成为候选
  const task = (await web(`${P}/tasks`, { kind: 'storyboard', episode: 1, instructions: '把第 1 镜改成特写' })).data;
  assert.equal(task.kind, 'storyboard');
  const claim = await agent('manage_tasks', { action: 'claim',  projectId, taskId: task.id });
  assert.equal(claim.context.kind, 'storyboard');
  assert.ok(claim.context.related.script.text, '任务上下文带已采纳剧本');
  assert.match(claim.context.guide, /get_writing_guide/);
  const notJson = await agent('complete_task', { projectId, taskId: task.id, leaseToken: claim.leaseToken, inputBase: claim.context.inputBase, content: '不是 JSON', operationId: 't1' });
  assert.equal(notJson.error.code, 'INVALID');
  const done = await agent('complete_task', { projectId, taskId: task.id, leaseToken: claim.leaseToken, inputBase: claim.context.inputBase,
    content: JSON.stringify({ shots: current.accepted.value.shots.map(s => s.seq === 1 ? { ...s, framing: '特写' } : s) }), operationId: 't2' });
  assert.equal(done.receipt, 'accepted');

  // 原稿始终不变；重启后读回同一版本
  assert.equal(fs.readFileSync(path.join(dir, '破狼', '01-原稿', '来稿.txt'), 'latin1'), Buffer.from(original).toString('latin1'));
  await svc.close();
  services.length = 0;
  ({ svc, host, web } = await boot(home));
  services.push(svc);
  agent = host(token);
  const after = await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 });
  assert.equal(after.accepted.id, webEdit.id);
  const project = (await web(`/projects/${projectId}`)).data;
  assert.equal(project.overview.outline, 'done');
  assert.equal(project.overview.episodes[0].script, 'done');
  assert.equal(project.overview.episodes[0].storyboard, 'review', '任务交回的候选待审');
  const plan = await agent('get_plan', { projectId });
  assert.equal(plan.next.key, 'storyboard-1');
  assert.match(plan.next.message, /确认是否采纳/);
  assert.deepEqual(plan.next, project.next);
  assert.ok(plan.next.guidance.facts.some(fact => fact.includes('对白')));
  assert.ok(plan.next.guidance.button.send.includes(plan.next.versionId));
  assert.deepEqual((await agent('get_content', { kind: 'revision',  projectId, revisionId: plan.next.versionId })).next, plan.next);
});
