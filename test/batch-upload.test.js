// 批量素材上传测试：ZIP 读取、路径+文件名智能匹配、二进制直传与压缩包预览提交闭环
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildZip, readZip } from '../packages/media/zip.js';
import { inferBatchTarget } from '../apps/service/media.js';
import { startService } from '../apps/service/server.js';

// Minimal valid 1x1 PNG & valid minimal MP3 header? Let's use real minimal 1x1 PNG (67 bytes)
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
  '0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

// Distinct second PNG (red pixel) so duplicate detection triggers only on identical bytes
const TINY_PNG_2 = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de' +
  '0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082',
  'hex'
);

async function boot(home) {
  const svc = await startService({ home, port: 0, pollMs: 50 });
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body = null, method = body ? 'POST' : 'GET') => {
    const r = await fetch(svc.url + '/api' + route, {
      method,
      headers: { cookie, origin: svc.url, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, headers: r.headers, data };
  };
  const webRaw = async (route, bin) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: 'POST',
      headers: { cookie, origin: svc.url, 'content-type': 'application/octet-stream' },
      body: bin
    });
    return { status: r.status, data: await r.json() };
  };
  return { svc, cookie, web, webRaw };
}

test('readZip 解析压缩包并过滤系统垃圾与目录穿越，inferBatchTarget 支持文件夹+文件名双维度匹配', () => {
  const buf = buildZip([
    { name: '__MACOSX/林浅/._定妆照.png', data: Buffer.from('junk') },
    { name: '../evil.png', data: TINY_PNG },
    { name: '林浅/front.png', data: TINY_PNG },
    { name: '角色设定/林浅_多视图.png', data: TINY_PNG_2, store: false },
    { name: 'notes.txt', data: Buffer.from('hello world', 'utf8'), store: false }
  ]);
  const entries = readZip(buf);
  assert.deepEqual(entries.map(e => e.path), ['林浅/front.png', '角色设定/林浅_多视图.png', 'notes.txt']);
  assert.ok(entries[0].data.equals(TINY_PNG));
  assert.ok(entries[1].data.equals(TINY_PNG_2));

  const assets = [
    { name: '林浅', type: 'character' },
    { name: '龙门客栈', type: 'scene' },
    { name: '国风', type: 'style' }
  ];
  const boards = [{ episode: 1, shots: [{ id: 's1', seq: 1 }, { id: 's2', seq: 2 }] }];

  assert.deepEqual(inferBatchTarget({ relPath: '林浅/001.png', kind: 'image', assets, boards }), { asset: '林浅', use: 'portrait' });
  assert.deepEqual(inferBatchTarget({ relPath: '角色/林浅/多视图.png', kind: 'image', assets, boards }), { asset: '林浅', use: 'sheet' });
  assert.deepEqual(inferBatchTarget({ relPath: '龙门客栈/全景.png', kind: 'image', assets, boards }), { asset: '龙门客栈', use: 'portrait' });
  assert.deepEqual(inferBatchTarget({ relPath: 'E01/shot_02.mp4', kind: 'video', assets, boards }), { episode: 1, shot: 's2', seq: 2, use: 'video' });
});

test('二进制直传 attach-raw、压缩包 unpack-zip / preview / commit-zip 与静态资源 batch-upload.js', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-batch-upload-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const projectsDir = path.join(dir, 'projects');
  fs.mkdirSync(projectsDir, { recursive: true });

  const { svc, cookie, web, webRaw } = await boot(path.join(dir, 'ws'));
  t.after(() => svc.close());
  await web('/workspace', { path: projectsDir });

  // Static module served cleanly
  const jsRes = await fetch(svc.url + '/batch-upload.js');
  assert.equal(jsRes.status, 200);
  assert.match(await jsRes.text(), /openBatchUploadDialog/);

  const created = await web('/projects/create', { title: '批量素材测试剧' });
  const pid = created.data.projectId;
  const assets = [
    { type: 'style', name: '武侠风格', description: '写实武侠电影感，胶片质感，自然冷暖对比' },
    { type: 'character', name: '林浅', appearance: '女，24岁，鹅蛋脸、右眼角浅疤，黑发高马尾，穿绯红劲装束袖配铁护腕' },
    { type: 'scene', name: '竹林小筑', description: '清晨薄雾竹林深处的原木孤亭与石阶小径，光线自右侧竹隙斜射' }
  ];
  const savedAssets = await web(`/projects/${pid}/content/assets`, { value: assets, expectedBase: null, operationId: 'assets-1' });
  assert.equal(savedAssets.status, 200, JSON.stringify(savedAssets.data));
  if (savedAssets.data.state !== 'accepted') {
    const appRes = await web(`/projects/${pid}/revisions/${savedAssets.data.id}/approve`, { expectedCurrent: null, operationId: 'assets-app-1' });
    assert.equal(appRes.status, 200, JSON.stringify(appRes.data));
  }

  // 1. Raw binary upload for 竹林小筑 portrait
  const qs = new URLSearchParams({ asset: '竹林小筑', use: 'portrait', filename: '竹林.png', operationId: 'raw-1' });
  const rawUp = await webRaw(`/projects/${pid}/media/attach-raw?${qs}`, TINY_PNG);
  assert.equal(rawUp.status, 200, JSON.stringify(rawUp.data));
  assert.equal(rawUp.data.autoApproved, true);

  // 2. ZIP unpack + preview URL + commit-zip
  const zipBuf = buildZip([
    { name: '林浅/定妆照.png', data: TINY_PNG },
    { name: '林浅_多视图.png', data: TINY_PNG_2 },
    { name: 'unmatched.png', data: TINY_PNG }
  ]);
  const unpacked = await webRaw(`/projects/${pid}/media/unpack-zip?filename=${encodeURIComponent('设定素材包.zip')}`, zipBuf);
  assert.equal(unpacked.status, 200, JSON.stringify(unpacked.data));
  assert.equal(unpacked.data.entries.length, 3);
  const portraitEntry = unpacked.data.entries.find(e => e.name === '定妆照.png');
  const sheetEntry = unpacked.data.entries.find(e => e.name === '林浅_多视图.png');
  const extraEntry = unpacked.data.entries.find(e => e.name === 'unmatched.png');
  assert.deepEqual(portraitEntry.suggested, { asset: '林浅', use: 'portrait' });
  assert.deepEqual(sheetEntry.suggested, { asset: '林浅', use: 'sheet' });
  assert.equal(extraEntry.suggested, null);

  // Preview endpoint serves image bytes
  const prevRes = await fetch(svc.url + portraitEntry.previewUrl, { headers: { cookie } });
  assert.equal(prevRes.status, 200);
  assert.equal(Buffer.from(await prevRes.arrayBuffer()).equals(TINY_PNG), true);

  // Commit ZIP: portrait + sheet -> accepted media, unmatched -> supplied
  const commitRes = await web(`/projects/${pid}/media/commit-zip`, {
    zipId: unpacked.data.zipId,
    items: [
      { entryKey: portraitEntry.entryKey, asset: '林浅', use: 'portrait', operationId: 'zip-1' },
      { entryKey: sheetEntry.entryKey, asset: '林浅', use: 'sheet', operationId: 'zip-2' },
      { entryKey: extraEntry.entryKey }
    ]
  });
  assert.equal(commitRes.status, 200, JSON.stringify(commitRes.data));
  assert.equal(commitRes.data.succeeded, 3);
  assert.equal(commitRes.data.failed, 0);

  const assetMedia = await web(`/projects/${pid}/media/assets`);
  const lin = assetMedia.data.assets.find(a => a.name === '林浅');
  assert.ok(lin.uses.portrait.accepted, '林浅定妆照应已自动采纳');
  assert.ok(lin.uses.sheet.accepted, '林浅多视图应已自动采纳');
  assert.equal(assetMedia.data.supplied.length, 1, '未分配条目应进入自带素材库');
});
