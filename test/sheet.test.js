// 角色多视图：以已采纳的定妆照为准生成（带参考图），记下基于哪一版定妆照；定妆照换了，旧多视图标为过期。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');
const png = n => { const b = Buffer.from(PNG); b[45] ^= n; return b.toString('base64'); };

test('多视图：先有定妆照才能出；带定妆照作参考；换了定妆照旧多视图过期；只给角色', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-sheet-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50 });
  t.after(async () => { await svc.close().catch(() => {}); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('codex');
  let rpc = 0;
  const agent = async (name, args) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }) });
    const body = await res.json();
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => (await fetch(svc.url + '/api' + route, { method: body ? 'POST' : 'GET',
    headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();

  const { projectId } = await agent('manage_project', { action: 'create',  path: path.join(dir, '作品'), title: '多视图' });
  const P = `/projects/${projectId}`;
  const assets = await agent('save_content', { kind: 'assets',  projectId, value: writingGuide('assets').example, expectedBase: null, operationId: 'a1' });
  await web(`${P}/revisions/${assets.id}/approve`, { operationId: 'wa' });

  assert.equal((await agent('prepare_generation', { projectId, use: 'sheet', asset: '林夏' })).error.code, 'NOT_FOUND', '没有采纳的定妆照不能出多视图');
  assert.equal((await agent('prepare_generation', { projectId, use: 'sheet', asset: '客厅' })).error.code, 'INVALID', '多视图只给角色');

  const p1 = (await web(`${P}/media/attach`, { asset: '林夏', use: 'portrait', base64: png(1), filename: 'p1.png', operationId: 'p1' })).media;
  assert.equal(p1.state, 'accepted');
  const prep = await agent('prepare_generation', { projectId, use: 'sheet', asset: '林夏' });
  assert.equal(prep.label, '多视图');
  assert.equal(prep.request.ratio, '16:9');
  assert.match(prep.request.prompt, /定妆照/);
  assert.equal(prep.request.references.length, 1);
  assert.equal(prep.request.references[0].mediaId, p1.id);
  assert.ok(fs.existsSync(prep.request.references[0].path), '参考图给的是本机可读的文件');

  await web(`${P}/grants`, { capability: 'image', provider: 'mcp:mivo-tool', allowed: true });
  const reserved = await agent('record_generation', { projectId, action: 'reserve', use: 'sheet', asset: '林夏', autonomous: false, operationId: 'r1' });
  const g = reserved.generation;
  assert.ok(g, JSON.stringify(reserved));
  assert.equal(g.inputs.portrait, p1.id, '生成记录记下基于哪一版定妆照');
  const sheet = (await agent('attach_media', { projectId, generationId: g.id, base64: png(2), operationId: 's1' })).media;
  assert.equal(sheet.state, 'candidate');
  assert.ok(sheet.file.endsWith('多视图-v001.png'));
  await web(`${P}/media/${sheet.id}/decide`, { verdict: 'approve', operationId: 'd1' });

  const view = async () => (await agent('get_media', { scope: 'asset',  projectId })).assets;
  const lin = (await view()).find(a => a.name === '林夏');
  assert.ok(lin.uses.sheet, '角色有多视图');
  assert.equal(lin.uses.sheet.versions[0].current, true);
  assert.ok(!(await view()).find(a => a.name === '客厅').uses.sheet, '场景没有多视图');

  await web(`${P}/media/attach`, { asset: '林夏', use: 'portrait', base64: png(3), filename: 'p2.png', operationId: 'p2' });
  assert.equal((await view()).find(a => a.name === '林夏').uses.sheet.versions[0].current, false, '定妆照换了，旧多视图过期');
});
