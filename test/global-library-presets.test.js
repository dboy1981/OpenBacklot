// Global library page: built-in presets beside user media, preset removal, the agent's read-only listing,
// and the one-time "save to library" offer after adoption.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { BUILTIN_ASSET_PACKS, createAssetPack } from '../packages/project/asset-library.js';
import { BUILTIN_BLUEPRINTS } from '../packages/production/blueprint.js';
import { globalBlueprintsDir } from '../apps/service/blueprint-studio.js';
import { serializeBlueprintMarkdown } from '../packages/production/blueprint.js';

async function boot(home) {
  const svc = await startService({ home, port: 0, pollMs: 50 });
  let rpc = 0;
  const host = token => async (name, args = {}) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body = null) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: r.status, data: await r.json() };
  };
  return { svc, host, web };
}

// 1 s of silence, 8 kHz mono 16-bit PCM.
function wavBytes() {
  const data = Buffer.alloc(16000);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8000, 24); head.writeUInt32LE(16000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

test('全新安装的全局资源库直接列出内置预设，可按分类和关键词筛选，用户素材列表不受影响', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-lib-presets-')));
  const { svc, web } = await boot(path.join(dir, 'home'));
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const fresh = await web('/library');
  assert.equal(fresh.status, 200);
  assert.deepEqual(fresh.data.items, [], 'no user media on a fresh install');
  const builtinCount = BUILTIN_ASSET_PACKS.length + BUILTIN_BLUEPRINTS.length;
  assert.equal(fresh.data.presets.length, builtinCount);
  assert.ok(fresh.data.presets.every(p => p.scope === 'builtin' && p.source === 'preset'));
  for (const p of fresh.data.presets) assert.ok(Object.hasOwn(fresh.data.categories, p.category), p.category);
  const bp = fresh.data.presets.find(p => p.category === 'blueprint');
  assert.ok(bp.shots > 0 && bp.targetDuration > 0);

  // Tab counts: every category is present, zero where empty, and they add up to the total.
  assert.deepEqual(Object.keys(fresh.data.counts).sort(), Object.keys(fresh.data.categories).sort());
  assert.equal(fresh.data.total, builtinCount);
  assert.equal(fresh.data.counts.sfx, 0);
  assert.equal(fresh.data.counts.blueprint, BUILTIN_BLUEPRINTS.length);
  assert.equal(fresh.data.counts.lut, BUILTIN_ASSET_PACKS.filter(p => p.kind === 'lut').length);
  assert.equal(Object.values(fresh.data.counts).reduce((a, b) => a + b, 0), fresh.data.total);

  const luts = await web('/library?category=lut');
  assert.ok(luts.data.presets.length > 0 && luts.data.presets.every(p => p.category === 'lut'));
  assert.equal(luts.data.presets.length, fresh.data.counts.lut);
  assert.deepEqual(luts.data.counts, fresh.data.counts, 'selecting a tab does not change the other tabs\' counts');
  const blueprints = await web('/library?category=blueprint');
  assert.equal(blueprints.data.presets.length, BUILTIN_BLUEPRINTS.length);
  const sfx = await web('/library?category=sfx');
  assert.deepEqual(sfx.data.presets, [], 'media-only category shows no presets');

  const hit = await web('/library?q=' + encodeURIComponent('赛博'));
  assert.ok(hit.data.presets.some(p => p.id === 'builtin-cyber-teal-lut'));
  assert.equal(hit.data.total, hit.data.presets.length, 'counts follow the search text');
  assert.ok(hit.data.total < builtinCount);
  const miss = await web('/library?q=zzz-no-such-thing');
  assert.deepEqual(miss.data.presets, []);
  assert.equal(miss.data.total, 0);

  // User media is counted in its own category alongside presets.
  const saved = await web('/library/items', { name: '开门.wav', category: 'sfx', base64: wavBytes().toString('base64') });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const withMedia = await web('/library?category=bgm');
  assert.equal(withMedia.data.counts.sfx, 1);
  assert.equal(withMedia.data.total, builtinCount + 1);
  assert.deepEqual(withMedia.data.items, [], 'the bgm tab itself stays empty');
});

test('用户保存的全局资源包和蓝图出现在资源库页并可由用户移除，内置条目与 Agent 不能删除', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-lib-presets-rm-')));
  const home = path.join(dir, 'home');
  const { svc, web } = await boot(home);
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const lut = createAssetPack({ home, scope: 'global',
    spec: { kind: 'lut', id: 'my-night-lut', name: '我的夜景', tags: ['mv'], lutRecipe: { size: 9, contrast: 1.1, saturation: 1.1 } } });
  const custom = { ...BUILTIN_BLUEPRINTS[0], id: 'my_house_style', name: '我的常用节奏' };
  fs.mkdirSync(globalBlueprintsDir(home), { recursive: true });
  fs.writeFileSync(path.join(globalBlueprintsDir(home), 'my_house_style.md'), serializeBlueprintMarkdown(custom));

  const listed = await web('/library');
  const mine = listed.data.presets.filter(p => p.scope === 'global');
  assert.deepEqual(mine.map(p => p.category).sort(), ['blueprint', 'lut']);
  assert.equal(listed.data.presets[0].scope, 'global', "user's own presets come first");

  const builtinPack = await web('/library/presets/lut/builtin-cyber-teal-lut/delete', {});
  assert.equal(builtinPack.status, 403);
  const builtinBp = await web('/library/presets/blueprint/' + encodeURIComponent(BUILTIN_BLUEPRINTS[0].id) + '/delete', {});
  assert.equal(builtinBp.status, 400);
  const badCategory = await web('/library/presets/sfx/whatever/delete', {});
  assert.equal(badCategory.status, 400);
  const traversal = await web('/library/presets/blueprint/' + encodeURIComponent('../index') + '/delete', {});
  assert.equal(traversal.status, 400);

  // An agent session (bearer token, no browser cookie) cannot remove presets.
  const token = svc.workspace.addHost('cindy');
  const asAgent = await fetch(svc.url + '/api/library/presets/lut/' + lut.id + '/delete', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: '{}'
  });
  assert.ok(asAgent.status === 401 || asAgent.status === 403, 'agent delete rejected: ' + asAgent.status);

  const rmLut = await web('/library/presets/lut/' + lut.id + '/delete', {});
  assert.equal(rmLut.status, 200, JSON.stringify(rmLut.data));
  const rmBp = await web('/library/presets/blueprint/my_house_style/delete', {});
  assert.equal(rmBp.status, 200, JSON.stringify(rmBp.data));
  const again = await web('/library/presets/lut/' + lut.id + '/delete', {});
  assert.equal(again.status, 404);
  const after = await web('/library');
  assert.ok(after.data.presets.every(p => p.scope === 'builtin'));
});

test('Agent 用 get_media scope=library 只读查看资源库：拿到可用于 bgm/sfx 的条目 id，不含本机路径', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-lib-agent-')));
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const agent = host(svc.workspace.addHost('cindy'));

  const mountDir = path.join(dir, 'nas');
  fs.mkdirSync(mountDir, { recursive: true });
  fs.writeFileSync(path.join(mountDir, 'door-slam.wav'), wavBytes());
  assert.equal((await web('/library/mounts', { path: mountDir, label: '外接音效', defaultCategory: 'sfx' })).status, 200);
  const saved = await web('/library/items', { name: '片头曲.wav', category: 'bgm', base64: wavBytes().toString('base64'), tags: ['热血'] });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));

  const created = await agent('manage_project', { action: 'create', path: path.join(dir, 'work'), title: '资源库测试' });
  const projectId = created.projectId;
  assert.ok(projectId, JSON.stringify(created));

  const all = await agent('get_media', { projectId, scope: 'library' });
  assert.ok(!all.error, JSON.stringify(all.error));
  assert.equal(all.library.total, 2);
  const bgm = all.library.items.find(it => it.category === 'bgm');
  assert.equal(bgm.id, saved.data.item.id);
  assert.deepEqual(bgm.tags, ['热血']);
  const mounted = all.library.items.find(it => it.source === 'mount');
  assert.equal(mounted.name, 'door-slam.wav');
  assert.equal(mounted.mount, '外接音效');
  assert.ok(!JSON.stringify(all.library).includes(dir), 'no absolute paths reach the agent');
  assert.ok(all.library.presets.some(p => p.id === 'builtin-cyber-teal-lut'));
  assert.match(all.library.use.bgm, /bgm=/);

  const onlySfx = await agent('get_media', { projectId, scope: 'library', query: 'sfx' });
  assert.deepEqual(onlySfx.library.items.map(it => it.name), ['door-slam.wav']);
  assert.deepEqual(onlySfx.library.presets, []);
  const search = await agent('get_media', { projectId, scope: 'library', query: '热血' });
  assert.deepEqual(search.library.items.map(it => it.id), [saved.data.item.id]);

  const noMatch = await agent('get_media', { projectId, scope: 'library', query: 'nope-nothing' });
  assert.equal(noMatch.library.total, 0);
  const tooLong = await agent('get_media', { projectId, scope: 'library', query: 'x'.repeat(121) });
  assert.equal(tooLong.error?.code, 'INVALID');
  const noProject = await agent('get_media', { projectId: 'missing-project', scope: 'library' });
  assert.ok(noProject.error, 'unknown project is rejected');

  // Listing never writes: the agent still cannot save into the library.
  const agentSave = await fetch(svc.url + '/api/library/items', {
    method: 'POST', headers: { authorization: 'Bearer ' + svc.workspace.addHost('codex'), 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'x.wav', category: 'sfx', base64: wavBytes().toString('base64') })
  });
  assert.ok(agentSave.status === 401 || agentSave.status === 403);
});

test('采纳后的收藏提示每个素材只出现一次，点击才保存，可一键关闭', async t => {
  const saved = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: k => saved.has(k) ? saved.get(k) : null, setItem: (k, v) => saved.set(k, String(v)), removeItem: k => saved.delete(k)
  } });
  t.after(() => { if (original) Object.defineProperty(globalThis, 'localStorage', original); else delete globalThis.localStorage; });
  const { suggestSaveToLibrary, librarySuggestEnabled } = await import('../apps/workbench/library-suggest.js');

  const shown = [], posts = [];
  const notify = (text, opts) => shown.push({ text, actions: opts?.actions ?? [] });
  const request = async (route, opts) => { posts.push({ route, body: opts.body }); return { item: { duplicate: false } }; };
  const body = { projectId: 'p1', mediaId: 'm1', category: 'voice', name: '样本' };

  assert.equal(suggestSaveToLibrary({ key: 'media:m1', text: '收藏？', body, request, notify }), true);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].actions.length, 2);
  assert.equal(posts.length, 0, 'nothing is saved until the user clicks');
  await shown[0].actions[0].onclick();
  assert.deepEqual(posts, [{ route: '/library/items', body }]);
  assert.equal(shown.length, 2, 'confirmation shown after saving');

  assert.equal(suggestSaveToLibrary({ key: 'media:m1', text: '收藏？', body, request, notify }), false, 'same item is not offered twice');
  assert.equal(suggestSaveToLibrary({ key: 'score:s1', text: '收藏？', body, request, notify }), true);
  shown.at(-1).actions[1].onclick();
  assert.equal(librarySuggestEnabled(), false);
  const before = shown.length;
  assert.equal(suggestSaveToLibrary({ key: 'media:m2', text: '收藏？', body, request, notify }), false, 'turned off');
  assert.equal(shown.length, before);
  assert.equal(posts.length, 1);
});
