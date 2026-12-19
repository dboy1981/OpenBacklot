import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildZip, readZip } from '../packages/media/zip.js';
import { serializeBlueprintMarkdown } from '../packages/production/blueprint.js';
import { createProject, openProject, ProjectError, createGlobalLibrary, contentTarget, shotSlot, episodeSlot } from '../packages/project/index.js';
import { ASSET_PACK_FORMAT, createAssetPackStore, resolveLibraryMotionTemplate } from '../packages/project/asset-pack.js';
import { PROJECT_PACK_FORMAT, exportProjectPack, importProjectPack, sanitizePolicies, sanitizeMetadata } from '../packages/project/project-pack.js';
import { validateMotionSpec } from '../apps/service/edit-motion.js';
import { startService } from '../apps/service/server.js';
import { handleMcp } from '../apps/service/mcp.js';
import { createUseCases } from '../apps/service/usecases.js';
import { openWorkspace } from '../apps/service/workspace.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64'
);
const TINY_WAV = (() => {
  const b = Buffer.alloc(44 + 16);
  b.write('RIFF', 0); b.writeUInt32LE(36 + 16, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(16, 40);
  return b;
})();

const SAMPLE_BLUEPRINT_MD = serializeBlueprintMarkdown({
  id: 'suspense_pack_bp',
  name: '悬疑反转 12 秒蓝图',
  category: 'trailer',
  aspectRatio: '9:16',
  theme: 'amber_noir',
  captionPreset: 'neon_highlight',
  shots: [
    { slot: 'hook', duration: 3, carrier: 'footage', role: '开场异常特写' },
    { slot: 'title', duration: 3, carrier: 'motion', template: 'title_card', title: '明日车票' },
    { slot: 'twist', duration: 6, carrier: 'footage', role: '玻璃倒影反转' }
  ]
});

const SAMPLE_MOTION_HTML = `<!doctype html>
<html><body style="margin:0;background:#111;color:#fff;display:grid;place-items:center;height:100vh">
<h1 id="t"></h1>
<script>window.__obRender = function(t, meta){ document.getElementById('t').textContent = (meta && meta.title) || 'Noir'; };</script>
</body></html>`;

function createSampleAssetPackZip({ wrapped = false } = {}) {
  const prefix = wrapped ? 'noir-rain-pack/' : '';
  const manifest = {
    format: ASSET_PACK_FORMAT,
    id: 'noir-rain-pack',
    name: '雨夜悬疑资源包',
    version: '1.2.0',
    description: '雨夜音效、片头动效、悬疑蓝图与字幕样式',
    author: 'OpenBacklot Test',
    license: 'MIT',
    tags: ['悬疑', '雨夜'],
    items: [
      { type: 'media', file: 'audio/rain-hit.wav', category: 'sfx', name: '雨夜打票声', tags: ['雨夜'] },
      { type: 'media', file: 'images/noir-ref.png', category: 'style', name: '雨夜冷暖画风卡' },
      { type: 'motion_template', file: 'motion/noir-card.html', id: 'noir-card', name: '雨夜片头卡', theme: 'amber_noir', defaultDuration: 4, tags: ['片头'] },
      { type: 'blueprint', file: 'blueprints/suspense-12s.md', id: 'suspense_pack_bp' },
      { type: 'caption_style', file: 'styles/amber-pop.json', id: 'amber-pop', name: '琥珀高亮字幕' }
    ]
  };
  return buildZip([
    { name: `${prefix}manifest.json`, data: Buffer.from(JSON.stringify(manifest, null, 2)) },
    { name: `${prefix}audio/rain-hit.wav`, data: TINY_WAV },
    { name: `${prefix}images/noir-ref.png`, data: TINY_PNG },
    { name: `${prefix}motion/noir-card.html`, data: Buffer.from(SAMPLE_MOTION_HTML, 'utf8') },
    { name: `${prefix}blueprints/suspense-12s.md`, data: Buffer.from(SAMPLE_BLUEPRINT_MD, 'utf8') },
    { name: `${prefix}styles/amber-pop.json`, data: Buffer.from(JSON.stringify({ preset: 'neon_highlight', position: 'lower_third', accentColor: '#f59e0b', maxCharsPerLine: 14 })) }
  ]);
}

function createSampleDramaProject(dir) {
  const created = createProject(dir, '雨夜回声');
  const p = openProject(dir);
  try {
    p.importOriginal('原稿.txt', Buffer.from('雨夜站台，林晚拾起写着明天日期的车票。', 'utf8'));
    const outRev = p.submit(contentTarget('outline'), Buffer.from(JSON.stringify({
      logline: '雨夜站台的明日车票谜团',
      hook: '一张日期是明天的车票',
      characters: [{ name: '林晚', role: '女主', description: '电车售票员' }],
      episodes: [{ no: 1, title: '明日车票', summary: '林晚捡到明日车票' }]
    }), 'utf8'), null, { actor: 'user:test', operationId: 'op-outline' });
    p.approve(outRev.id, { actor: 'user:test' });

    const assetsRev = p.submit(contentTarget('assets'), Buffer.from(JSON.stringify([
      { type: 'style', name: '整体画风', description: '雨夜冷蓝与暖黄钨丝灯对比' },
      { type: 'character', name: '林晚', appearance: '深蓝售票员制服' }
    ]), 'utf8'), null, { actor: 'user:test', operationId: 'op-assets' });
    p.approve(assetsRev.id, { actor: 'user:test' });

    const epRev = p.submit(contentTarget('episode', 1), Buffer.from('【场景1】站台\n林晚：谁掉的车票？', 'utf8'), null, { actor: 'user:test', operationId: 'op-ep1' });
    p.approve(epRev.id, { actor: 'user:test' });

    const boardRev = p.submit(contentTarget('storyboard', 1), Buffer.from(JSON.stringify({
      shots: [{ id: 'k3f9a2', seq: 1, duration: 5, scene: '站台', framing: '特写', camera: '固定', action: '林晚捡起车票', line: '谁掉的车票？', speaker: '林晚' }]
    }), 'utf8'), null, { actor: 'user:test', operationId: 'op-board1' });
    p.approve(boardRev.id, { actor: 'user:test' });

    p.preferences.save({ id: 'pref-1', stage: 'video', rule: '反转前留 0.5 秒呼吸停顿', condition: '悬疑', enabled: true, expectedVersion: 0 }, 'user:test');
    p.setPolicies({
      kickoff: { preset: 'managed_fast', localOnly: true },
      planDefaults: { aspectRatio: 'portrait', deliveryProfile: 'cn-microdrama-vertical' }
    }, 'user:test');

    // Attach media with deliberately sensitive inputs to verify sanitization!
    const ff = p.media.addMedia(shotSlot(1, 'k3f9a2', 'first_frame'), TINY_PNG, {
      kind: 'image', ext: 'png', mime: 'image/png', source: 'upload', actor: 'user:test',
      inputs: {
        use: 'first_frame',
        seq: 1,
        prompt: 'rainy tram ticket close-up',
        apiKey: 'sk-super-secret-token-123',
        host: 'cindy-private-host',
        jobId: 'job-999',
        filePath: '/Users/alice/private/secret.png',
        nested: { localPath: '/Users/alice/docs/key.pem', safeFlag: true }
      }
    });
    p.media.decide(ff.id, 'accepted', { actor: 'user:test' });

    const finalVid = p.media.addMedia(episodeSlot(1, 'final'), Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex'), {
      kind: 'video', ext: 'mp4', mime: 'video/mp4', source: 'upload', actor: 'user:test',
      sidecar: { ext: 'srt', bytes: Buffer.from('1\n00:00:00,000 --> 00:00:02,000\n谁掉的车票？\n', 'utf8') }
    });
    p.media.decide(finalVid.id, 'accepted', { actor: 'user:test' });
  } finally {
    p.close();
  }
  return created;
}

test('标准片种 Skills 存在且包含有效 frontmatter 与 MCP 边界声明', () => {
  const skillNames = ['openbacklot-vertical-suspense', 'openbacklot-oral-cut', 'openbacklot-lyric-mv'];
  for (const name of skillNames) {
    const file = path.join(ROOT_DIR, 'skills', name, 'SKILL.md');
    assert.equal(fs.existsSync(file), true, `missing skill: ${name}`);
    const content = fs.readFileSync(file, 'utf8');
    assert.match(content, new RegExp(`^---\\nname: ${name}\\n`), `${name} frontmatter`);
    assert.match(content, /license:\s*MIT/);
    assert.match(content, /Boundary|MCP/);
  }
});

test('Asset Pack 导入/解析/导出/移除闭环与动效模板 pack:<id> 集成', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-asset-pack-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const library = createGlobalLibrary(home, ProjectError);
  const store = createAssetPackStore({ homeDir: home, library, ProjectError });

  // Import wrapped .obpack.zip
  const res = store.importPack({ zipBytes: createSampleAssetPackZip({ wrapped: true }) });
  assert.equal(res.pack.id, 'noir-rain-pack');
  assert.equal(res.imported.media, 2);
  assert.equal(res.imported.motionTemplates, 1);
  assert.equal(res.imported.blueprints, 1);
  assert.equal(res.imported.captionStyles, 1);

  // Discover via list()
  const listed = store.list();
  assert.equal(listed.packs.length, 1);
  assert.equal(listed.motionTemplates[0].ref, 'pack:noir-card');
  assert.equal(listed.captionStyles[0].id, 'amber-pop');

  // Verify motion template resolves for renderer & validateMotionSpec
  const mt = resolveLibraryMotionTemplate(home, 'pack:noir-card');
  assert.ok(mt && mt.html.includes('window.__obRender'));
  const validated = validateMotionSpec({ template: 'pack:noir-card', title: '末班车' }, { homeDir: home });
  assert.equal(validated.template, 'custom_html');
  assert.equal(validated.packTemplate, 'pack:noir-card');
  assert.equal(validated.theme, 'amber_noir');
  assert.equal(validated.duration, 4);

  // Verify blueprint landed in ~/.openbacklot/library/blueprints
  assert.equal(fs.existsSync(path.join(home, 'library/blueprints/suspense_pack_bp.md')), true);

  // Export back into a fresh .obpack.zip and verify manifest
  const exported = store.exportPack({
    id: 'repackaged-noir',
    name: '重打包雨夜资源',
    itemIds: res.pack.mediaItemIds,
    motionTemplateIds: ['pack:noir-card'],
    blueprintIds: ['suspense_pack_bp'],
    captionStyleIds: ['amber-pop']
  });
  assert.equal(exported.filename, 'repackaged-noir.obpack.zip');
  assert.equal(exported.manifest.format, ASSET_PACK_FORMAT);
  assert.equal(exported.manifest.items.length, 5);
  assert.ok(readZip(exported.bytes).some(e => e.path === 'manifest.json'));

  // Remove pack including media
  const removed = store.removePack('noir-rain-pack', { removeMedia: true });
  assert.equal(removed.removed, true);
  assert.equal(removed.removedMediaCount, 2);
  assert.equal(resolveLibraryMotionTemplate(home, 'pack:noir-card'), null);
  assert.equal(store.list().packs.length, 0);
});

test('Asset Pack 拒绝可执行脚本文件与非法清单', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-asset-pack-sec-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const library = createGlobalLibrary(home, ProjectError);
  const store = createAssetPackStore({ homeDir: home, library, ProjectError });

  const maliciousZip = buildZip([
    { name: 'manifest.json', data: Buffer.from(JSON.stringify({ format: ASSET_PACK_FORMAT, id: 'bad-pack', name: 'bad', items: [{ type: 'motion_template', file: 'a.html' }] })) },
    { name: 'a.html', data: Buffer.from('<div>ok</div>') },
    { name: 'evil.js', data: Buffer.from('process.exit(1)') }
  ]);
  assert.throws(() => store.importPack({ zipBytes: maliciousZip }), /不允许包含脚本或可执行文件/);

  const badFormatZip = buildZip([
    { name: 'manifest.json', data: Buffer.from(JSON.stringify({ format: 'unknown/v9', id: 'x', items: [] })) }
  ]);
  assert.throws(() => store.importPack({ zipBytes: badFormatZip }), /不支持的资源包格式/);
});

test('Project Pack 脱敏导出与安全导入验证（剥离凭据、授权与本机路径）', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-proj-pack-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const projDir = path.join(root, 'src-project');
  const targetHome = path.join(root, 'target-home');
  createSampleDramaProject(projDir);

  const p = openProject(projDir);
  let pkg;
  try {
    pkg = exportProjectPack({ project: p, templateId: 'rainy-echo', includeMedia: true });
  } finally {
    p.close();
  }

  assert.equal(pkg.filename, 'rainy-echo.obproj.zip');
  assert.equal(pkg.manifest.format, PROJECT_PACK_FORMAT);
  assert.equal(pkg.manifest.sanitized, true);
  assert.equal(pkg.manifest.mediaCount, 2);

  // Inspect raw JSON inside zip: zero leaked secrets or local paths
  const entries = readZip(pkg.bytes);
  const templateJsonText = entries.find(e => e.path === 'template.json').data.toString('utf8');
  assert.doesNotMatch(templateJsonText, /sk-super-secret/);
  assert.doesNotMatch(templateJsonText, /cindy-private-host/);
  assert.doesNotMatch(templateJsonText, /\/Users\/alice/);
  assert.doesNotMatch(templateJsonText, /localOnly/);
  assert.match(templateJsonText, /cn-microdrama-vertical/);
  assert.ok(entries.some(e => e.path.endsWith('.srt')), 'should preserve SRT sidecar');

  // Verify sanitize helpers directly
  assert.deepEqual(sanitizePolicies({ kickoff: { preset: 'managed_fast', grantWorkspaceModels: true }, localOnly: true, deliveryProfile: 'cn-microdrama-vertical' }), {
    kickoff: { preset: 'managed_fast' },
    deliveryProfile: 'cn-microdrama-vertical'
  });
  assert.deepEqual(sanitizeMetadata({ prompt: 'ok', apiKey: 'secret', path: '/Users/bob/x.png', nested: { token: 'abc', keep: 1 } }), {
    prompt: 'ok',
    nested: { keep: 1 }
  });

  // Import into a clean workspace home
  const imported = importProjectPack({ zipBytes: pkg.bytes, homeDir: targetHome });
  assert.equal(imported.id, 'rainy-echo');
  assert.equal(imported.importedMediaCount, 2);
  assert.equal(fs.existsSync(path.join(targetHome, 'templates/rainy-echo/template.json')), true);

  // Malicious .obproj.zip containing sqlite/js must be rejected
  const badZip = buildZip([
    { name: 'manifest.json', data: Buffer.from(JSON.stringify({ format: PROJECT_PACK_FORMAT, id: 'evil' })) },
    { name: 'template.json', data: Buffer.from(JSON.stringify({ outline: {}, assets: [] })) },
    { name: 'project.sqlite', data: Buffer.from('fake') }
  ]);
  assert.throws(() => importProjectPack({ zipBytes: badZip, homeDir: targetHome }), /不允许包含脚本、数据库或可执行文件/);
});

test('HTTP API 与 MCP manage_project(asset_packs / project_pack) 端到端联调', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-pack-http-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const service = await startService({ home, port: 0 });
  t.after(() => service.close());

  const ticket = service.mintTicket();
  const r0 = await fetch(ticket.url, { redirect: 'manual' });
  const cookie = r0.headers.get('set-cookie').split(';')[0];
  const webHeaders = { cookie, origin: service.url };

  // 1) Upload Asset Pack via HTTP raw endpoint
  const packZip = createSampleAssetPackZip();
  const upPack = await fetch(`${service.url}/api/library/packs/import-raw`, {
    method: 'POST',
    headers: { ...webHeaders, 'content-type': 'application/zip' },
    body: packZip
  });
  assert.equal(upPack.status, 200);
  const upPackBody = await upPack.json();
  assert.equal(upPackBody.pack.id, 'noir-rain-pack');

  // List asset packs via HTTP
  const listPacks = await (await fetch(`${service.url}/api/library/packs`, { headers: { cookie } })).json();
  assert.equal(listPacks.packs.length, 1);
  assert.equal(listPacks.motionTemplates[0].ref, 'pack:noir-card');

  // 2) Export built-in template last-tram as .obproj.zip via HTTP
  const dlRes = await fetch(`${service.url}/api/templates/last-tram/export-pack`, { headers: { cookie } });
  assert.equal(dlRes.status, 200);
  const projPackBuf = Buffer.from(await dlRes.arrayBuffer());
  assert.ok(readZip(projPackBuf).some(e => e.path === 'manifest.json'));

  // 3) Import .obproj.zip with remixNow=1 via HTTP
  const impRes = await fetch(`${service.url}/api/templates/import-pack-raw?templateId=tram-shared&title=${encodeURIComponent('末班车共享版')}&remixNow=1`, {
    method: 'POST',
    headers: { ...webHeaders, 'content-type': 'application/zip' },
    body: projPackBuf
  });
  assert.equal(impRes.status, 200);
  const impBody = await impRes.json();
  assert.equal(impBody.template.id, 'tram-shared');
  assert.ok(impBody.project?.projectId, 'remixNow=1 should create a remix project immediately');

  // 4) Verify MCP manage_project actions (asset_packs + project_pack)
  const ws = openWorkspace(home);
  const useCases = createUseCases(ws);
  t.after(() => useCases.close());
  const mcpCall = async (name, args) => {
    const res = await handleMcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, {
      useCases,
      caller: { kind: 'host', actor: 'agent:cindy', canApprove: false },
      workbenchLink: () => ({ url: service.url })
    });
    assert.equal(res.result.isError, undefined, JSON.stringify(res));
    return res.result.structuredContent;
  };

  const mcpPacks = await mcpCall('manage_project', { action: 'asset_packs', mode: 'list' });
  assert.equal(mcpPacks.packs.length, 1);
  assert.equal(mcpPacks.motionTemplates[0].ref, 'pack:noir-card');

  const mcpTemplates = await mcpCall('manage_project', { action: 'project_pack', mode: 'list' });
  assert.ok(mcpTemplates.templates.some(x => x.id === 'tram-shared'));

  const exportedOut = path.join(home, 'mcp-exported.obproj.zip');
  const mcpExport = await mcpCall('manage_project', { action: 'project_pack', mode: 'export', templateId: 'tram-shared', path: exportedOut });
  assert.equal(mcpExport.path, exportedOut);
  assert.equal(fs.existsSync(exportedOut), true);
});

test('CLI pack 与 example 命令可离线导入资源包与导出/导入工程包', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-cli-pack-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, OPENBACKLOT_HOME: path.join(root, 'home') };
  const bin = path.join(ROOT_DIR, 'bin/openbacklot.js');

  // Write a test asset pack zip and import via CLI
  const packFile = path.join(root, 'noir.obpack.zip');
  fs.writeFileSync(packFile, createSampleAssetPackZip());
  const impOut = JSON.parse(execFileSync(process.execPath, [bin, 'pack', 'import', packFile], { env, encoding: 'utf8' }));
  assert.equal(impOut.pack.id, 'noir-rain-pack');
  const listOut = JSON.parse(execFileSync(process.execPath, [bin, 'pack', 'list'], { env, encoding: 'utf8' }));
  assert.equal(listOut.packs.length, 1);

  // Export & import a drama project via CLI
  const projDir = path.join(root, 'proj');
  createSampleDramaProject(projDir);
  const outPack = path.join(root, 'shared.obproj.zip');
  const expOut = JSON.parse(execFileSync(process.execPath, [bin, 'example', 'export', projDir, outPack], { env, encoding: 'utf8' }));
  assert.equal(expOut.manifest.format, PROJECT_PACK_FORMAT);
  assert.equal(fs.existsSync(outPack), true);

  const reimpOut = JSON.parse(execFileSync(process.execPath, [bin, 'example', 'import', outPack, '--id', 'cli-demo'], { env, encoding: 'utf8' }));
  assert.equal(reimpOut.id, 'cli-demo');
  assert.equal(reimpOut.importedMediaCount, 2);
});
