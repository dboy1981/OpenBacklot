import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');

async function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-chat-approve-')));
  const service = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => { await service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = service.workspace.addHost('chat-test');
  let id = 0;
  const call = async (name, args) => {
    const res = await fetch(service.url + '/mcp', { method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }) });
    const r = (await res.json()).result;
    return r.structuredContent;
  };
  const project = await call('manage_project', { action: 'create',  path: path.join(dir, '作品'), title: '对话采纳' });
  const approve = args => call('approve_version', { projectId: project.projectId, expectedCurrent: null,
    userConfirmation: '请采纳我看过的这个第1版。', ...args });
  return { dir, service, token, call, approve, project };
}

test('对话采纳文字：确认必填、审计与幂等；基准变化和退回不覆盖', async t => {
  const { service, call, approve, project } = await setup(t);
  const projectId = project.projectId;
  const value = writingGuide('outline').example;
  const r1 = await call('save_content', { kind: 'outline',  projectId, value, expectedBase: null, operationId: 'outline1' });
  const request = { type: 'content', versionId: r1.id, operationId: 'adopt-text' };
  for (const invalid of [{ userConfirmation: '' }, { userConfirmation: null }, { expectedCurrent: undefined }, { expectedCurrent: '' }, { operationId: '' }, { type: 'other' }]) {
    assert.equal((await approve({ ...request, ...invalid })).error.code, 'INVALID');
  }
  assert.equal((await call('get_content', { kind: 'outline',  projectId })).accepted, null);
  const accepted = await approve(request);
  assert.equal(accepted.state, 'accepted');
  assert.equal(accepted.review.actor, 'agent:chat-test');
  assert.match(accepted.review.note, /请采纳我看过的这个第1版/);
  assert.equal((await approve(request)).id, r1.id);
  assert.equal((await approve({ ...request, userConfirmation: '另一条确认' })).error.code, 'OPERATION_REUSED');
  const r2 = await call('save_content', { kind: 'outline',  projectId, value: { ...value, logline: '另一版大纲' }, expectedBase: r1.id, operationId: 'outline2' });
  const conflict = await approve({ type: 'content', versionId: r2.id, operationId: 'text-conflict' });
  assert.equal(conflict.error.code, 'CONFLICT');
  assert.equal((await call('get_content', { kind: 'outline',  projectId })).accepted.id, r1.id);
  const cookie = (await fetch(service.mintTicket({ projectId }).url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  // The ordinary web path can reject; the delegated tool must respect that decision.
  const rejected = await fetch(service.url + `/api/projects/${projectId}/revisions/${r2.id}/reject`, {
    method: 'POST', headers: { cookie, origin: service.url, 'content-type': 'application/json' },
    body: JSON.stringify({ note: '用户退回这一版', operationId: 'reject-text' }) });
  assert.equal(rejected.status, 200);
  assert.equal((await approve({ type: 'content', versionId: r2.id, expectedCurrent: r1.id, operationId: 'text-rejected' })).error.code, 'CONFLICT');
});

test('对话采纳素材：具体版本、并发、跨作品、审计与幂等；普通网页入口不提权', async t => {
  const { dir, service, token, call, approve, project } = await setup(t);
  const projectId = project.projectId;
  const assets = await call('save_content', { kind: 'assets',  projectId, value: writingGuide('assets').example, expectedBase: null, operationId: 'assets' });
  await approve({ type: 'content', versionId: assets.id, operationId: 'adopt-assets' });
  const add = async n => { const b = Buffer.from(PNG); b[45] ^= n;
    return (await call('attach_media', { projectId, asset: '林夏', use: 'portrait', base64: b.toString('base64'), filename: 'test.png', operationId: 'image' + n })).media; };
  const a = await add(1), b = await add(2);
  const request = { type: 'media', versionId: a.id, operationId: 'adopt-media' };
  const adopted = await approve(request);
  assert.equal(adopted.media.state, 'accepted');
  assert.equal(adopted.media.decision.actor, 'agent:chat-test');
  assert.match(adopted.media.decision.note, /请采纳我看过的这个第1版/);
  await approve(request);
  assert.equal((await approve({ type: 'media', versionId: b.id, operationId: 'media-conflict' })).error.code, 'CONFLICT');
  const other = await call('manage_project', { action: 'create',  path: path.join(dir, '另一部'), title: '另一部' });
  assert.equal((await approve({ ...request, projectId: other.projectId, operationId: 'wrong-project' })).error.code, 'NOT_FOUND');
  const db = new DatabaseSync(path.join(project.path, '.openbacklot', 'project.sqlite'), { readOnly: true });
  try { assert.equal(db.prepare('SELECT COUNT(*) AS n FROM media_decisions WHERE media=?').get(a.id).n, 1); }
  finally { db.close(); }
  const response = await fetch(service.url + `/api/projects/${projectId}/media/${b.id}/decide`, {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ verdict: 'approve' }) });
  assert.equal(response.status, 403, '普通网页入口仍不允许宿主采纳');
  const readback = (await call('get_media', { scope: 'asset',  projectId })).assets.find(a => a.name === '林夏');
  assert.equal(readback.uses.portrait.accepted, a.id);

  // 对话与网页均可取消采纳（verdict=clear）或退回已采纳素材
  assert.equal((await approve({ type: 'content', versionId: assets.id, verdict: 'clear', expectedCurrent: assets.id, operationId: 'clear-text-err' })).error.code, 'INVALID');
  assert.equal((await approve({ type: 'media', versionId: a.id, verdict: 'clear', expectedCurrent: b.id, operationId: 'clear-wrong-cur' })).error.code, 'CONFLICT');
  const cleared = await approve({ type: 'media', versionId: a.id, verdict: 'clear', expectedCurrent: a.id, userConfirmation: '取消定妆照', operationId: 'clear-media' });
  assert.equal(cleared.media.state, 'superseded');
  assert.equal((await call('get_media', { scope: 'asset',  projectId })).assets.find(x => x.name === '林夏').uses.portrait.accepted, null);
  const reAdopted = await approve({ type: 'media', versionId: a.id, expectedCurrent: null, operationId: 'readopt-media' });
  assert.equal(reAdopted.media.state, 'accepted');
  const cookie = (await fetch(service.mintTicket({ projectId }).url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const rejAccepted = await fetch(service.url + `/api/projects/${projectId}/media/${a.id}/decide`, {
    method: 'POST', headers: { cookie, origin: service.url, 'content-type': 'application/json' },
    body: JSON.stringify({ verdict: 'reject', expectedCurrent: a.id, note: '已采纳但效果不满意', operationId: 'reject-accepted' })
  });
  assert.equal(rejAccepted.status, 200);
  const afterRej = await rejAccepted.json();
  assert.equal(afterRej.media.state, 'rejected');
  assert.equal((await call('get_media', { scope: 'asset',  projectId })).assets.find(x => x.name === '林夏').uses.portrait.accepted, null);
});
