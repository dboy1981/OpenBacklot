import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startService } from '../apps/service/server.js';
import { validateMotionSpec } from '../apps/service/edit-motion.js';
import { createAssetPackStore, loadLottieRuntime } from '../packages/project/asset-pack.js';
import { createAssetPack, getAssetPack, readLottieSticker } from '../packages/project/asset-library.js';
import { ProjectError } from '../packages/project/index.js';
import { buildZip, readZip } from '../packages/media/zip.js';
import { findChrome, pagePool } from '../packages/media/headless-page.js';
import { describePackPreview, libraryPresetPreviewFile } from '../apps/service/library-preview.js';
import { wrapMotionDocument } from '../packages/media/web-motion-templates.js';
import { LOTTIE_BUNDLE } from '../packages/media/lottie.js';

const filePath = fileURLToPath(new URL('../resources/runtime-lottie-light.obpack.zip', import.meta.url));
function fixture(t) {
  const homeDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-lottie-')));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  return { homeDir, store: createAssetPackStore({ homeDir, ProjectError }) };
}

// A red square moves from left to right over one second, beginning at composition frame 6.
function square() {
  return { v: '5.12.0', w: 100, h: 100, fr: 12, ip: 6, op: 18, layers: [{
    ty: 1, ind: 1, sw: 20, sh: 20, sc: '#ff0000', ip: 6, op: 18, st: 0, sr: 1,
    ks: {
      o: { a: 0, k: 100, x: 'throw new Error("never run")' },
      r: { a: 0, k: 0 }, a: { a: 0, k: [10, 10, 0] }, s: { a: 0, k: [100, 100, 100] },
      p: { a: 1, k: [
        { t: 6, s: [20, 50, 0], e: [80, 50, 0], i: { x: 0.667, y: 0.667 }, o: { x: 0.333, y: 0.333 } },
        { t: 18, s: [80, 50, 0] }
      ] }
    }
  }] };
}

test('offline Lottie runtime accepts only pinned bytes and rechecks installed files', t => {
  const { homeDir, store } = fixture(t);
  const entries = readZip(fs.readFileSync(filePath));
  assert.throws(() => loadLottieRuntime(homeDir), /runtime-lottie-light.obpack.zip/);
  const altered = buildZip(entries.map(e => e.name === 'player.txt' ? { ...e, data: 'alert(1)' } : e));
  assert.throws(() => store.importPack({ zipBytes: altered }), /校验失败/);
  store.importPack({ filePath });
  assert.equal(store.list().packs[0].version, '5.13.0');
  assert.ok(loadLottieRuntime(homeDir).length > 100000);
  fs.appendFileSync(path.join(homeDir, 'library/runtime-lottie-light/player.txt'), '!');
  assert.throws(() => loadLottieRuntime(homeDir), /校验失败/);
  assert.ok(store.importPack({ filePath }).replaced);
  store.removePack('runtime-lottie-light');
  assert.throws(() => loadLottieRuntime(homeDir), /校验失败/);
});

test('Lottie references strip only expressions, preserve ordinary motion and reject damaged or external assets', t => {
  const { homeDir, store } = fixture(t);
  const create = data => createAssetPack({ home: homeDir, spec: { id: 'demo', name: 'demo', kind: 'sticker', lottieJson: data } });
  for (const patch of [{ fr: 0 }, { w: -1 }, { op: 6 }]) assert.throws(() => create({ ...square(), ...patch }), /Lottie/);
  const created = create(square());
  assert.match(created.lottie.warning, /已忽略表达式/);
  const resolve = () => validateMotionSpec({ template: 'pack:demo' }, { homeDir });
  assert.throws(resolve, /runtime-lottie-light/);
  store.importPack({ filePath });
  const spec = resolve();
  assert.equal(spec.duration, 1);
  assert.equal(spec.fps, 12);
  assert.ok(!JSON.stringify(spec).includes('never run'));
  const ks = spec[LOTTIE_BUNDLE].assets.sticker.layers[0].ks;
  assert.equal(ks.o.x, undefined);
  assert.equal(ks.p.k[0].i.x, 0.667);
  assert.doesNotMatch(wrapMotionDocument('<div/>'), /stickerClock|bodymovin/);
  fs.appendFileSync(created.entryPath, ' ');
  assert.throws(resolve, /校验失败/);
  create({ ...square(), assets: [{ id: 'pic', u: 'https://invalid.example/', p: 'pic.png' }] });
  assert.throws(resolve, /自包含/);
  const ref = { ty: 0, refId: 'self' };
  create({ ...square(), layers: [ref], assets: [{ id: 'self', layers: [ref] }] });
  assert.throws(() => readLottieSticker(getAssetPack({ home: homeDir, id: 'demo' })), /循环引用/);
});

test('two independent tabs seek a vector layer backwards and the library caches a playable preview', { skip: !findChrome() }, async t => {
  const { homeDir, store } = fixture(t);
  store.importPack({ filePath });
  const data = square();
  const layer = data.layers[0];
  layer.ty = 4;
  layer.shapes = [
    { ty: 'el', p: { a: 0, k: [10, 10] }, s: { a: 0, k: [18, 18] }, d: 1 },
    { ty: 'fl', c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 }, r: 1 }
  ];
  createAssetPack({ home: homeDir, spec: { id: 'vector', name: 'vector', kind: 'sticker', lottieJson: data } });
  const spec = validateMotionSpec({ template: 'pack:vector', lottie: { startAt: 0.25, speed: 2, loop: false } }, { homeDir });
  const pool = await pagePool(homeDir, { width: 160, height: 90, transparent: true, concurrency: 2 });
  try {
    const html = wrapMotionDocument(spec.html, { ...spec, transparent: true });
    await Promise.all(pool.pages.map(page => page.setHtml(html)));
    async function seek(tab, time) {
      const page = pool.pages[tab];
      await page.evaluate('window.__obStep(' + time + ')', { awaitPromise: true });
      return page.screenshot();
    }
    const mid = await seek(0, 0.5);
    const last = await seek(0, 2);
    assert.notDeepEqual(mid, last);
    assert.deepEqual(await seek(0, 0.5), mid);
    assert.deepEqual(await seek(1, 0.5), mid);
    assert.deepEqual(await seek(1, 0.74), last);
    assert.deepEqual(await seek(1, 0), await seek(0, 0.25));
    assert.deepEqual(pool.blockedRequests(), []);
  } finally {
    await pool.close();
  }
  const pack = getAssetPack({ home: homeDir, id: 'vector' });
  assert.equal(describePackPreview(pack).duration, 1);
  const options = { home: homeDir, category: 'sticker', id: 'vector' };
  const preview = await libraryPresetPreviewFile(options);
  assert.equal(preview.mime, 'video/webm');
  assert.ok(pixels(preview.path, 0.1).x < pixels(preview.path, 0.75).x);
  assert.equal((await libraryPresetPreviewFile(options)).path, preview.path);
});

function pixels(file, at = 0) {
  const bytes = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(at), '-i', file, '-frames:v', '1',
    '-vf', 'scale=160:90', '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1']);
  const positions = [];
  for (let i = 0; i < bytes.length; i += 4) {
    if (bytes[i] > 190 && bytes[i+1] < 60 && bytes[i+2] < 60 && bytes[i+3] > 180) positions.push((i/4) % 160);
  }
  assert.ok(positions.length > 20, 'expected a visible red sticker');
  return { x: positions.reduce((a, b) => a + b, 0) / positions.length, corner: [...bytes.subarray(0, 4)] };
}

test('MCP imports project Lottie, previews exact frames, applies transparent overlays and composites the movie', { skip: !findChrome() }, async t => {
  const { homeDir, store } = fixture(t);
  store.importPack({ filePath });
  const svc = await startService({ home: homeDir, port: 0 });
  t.after(() => svc.close());
  const token = svc.workspace.addHost('codex');
  const callTool = async (name, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await res.json();
    assert.equal(body.error, undefined, JSON.stringify(body.error));
    assert.ok(!body.result.isError, body.result.content[0].text.slice(0, 500));
    return JSON.parse(body.result.content[0].text);
  };
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-sticker-project-')));
  const root = path.join(parent, 'project');
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { projectId } = await callTool('manage_project', { action: 'create', mode: 'edit', path: root, title: '贴纸测试' });
  const edit = (cutPlan, revision) => callTool('compose_episode', { projectId, episode: 1, action: 'edit', revision, cutPlan, mode: 'preview' });
  const clip = path.join(homeDir, 'blue.mp4'), json = path.join(homeDir, 'square.json');
  fs.writeFileSync(json, JSON.stringify(square()));
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=320x180:r=24:d=2.5', '-c:v', 'libx264', clip]);
  const { revision } = await edit({ op: 'import', sources: [clip] }, 0);
  const imported = await edit({ op: 'library', action: 'import', scope: 'project', filePath: json, id: 'square' }, revision);
  assert.equal(imported.library.pack.lottie.expressions, 1);
  const motion = { op: 'motion', template: 'pack:square', mode: 'preview', concurrency: 2, checkSheet: false };
  const pre = await edit({ ...motion, action: 'preflight', mobilePreview: false }, revision);
  assert.equal(pre.motion.placement, 'overlay');
  assert.match(pre.motion.diagnostics.lottieWarnings[0].message, /已忽略/);
  const still = await edit({ ...motion, action: 'frame', at: 0.5 }, revision);
  const mid = pixels(still.motion.frame.path);
  assert.ok(Math.abs(mid.x - 80) < 2);
  assert.equal(mid.corner[3], 0);
  const custom = await edit({ op: 'motion', template: 'custom_html', placement: 'overlay', action: 'frame',
    lottieAssets: { logo: 'pack:square' }, mode: 'preview', at: 1.5,
    html: '<style>body{margin:0}</style><div id="box" style="width:100vw;height:100vh"></div><script>window.__obRender=t=>{ob.lottie("#box","logo",{t})}</script>' }, revision);
  assert.equal(pixels(custom.motion.frame.path).x, mid.x);
  const state = await edit({ ...motion, action: 'add' }, revision);
  const layer = state.plan.motionOverlays[0];
  assert.equal(layer.spec.template, 'pack:square');
  assert.ok(!JSON.stringify(layer.spec).includes('never run'));
  const mov = path.join(root, layer.file);
  assert.ok(pixels(mov, 0).x < 60);
  assert.ok(pixels(mov, 0.83).x > 94);
  assert.equal(pixels(mov).corner[3], 0);
  const updated = await edit({ op: 'motion', action: 'frame', placement: 'overlay', id: layer.id, at: 0.5,
    lottie: { x: 0.25 } }, state.revision);
  assert.ok(Math.abs(pixels(updated.motion.frame.path).x - 40) < 2);
  const applied = await edit({ op: 'library', action: 'apply', id: 'square', kind: 'sticker', start: 1, mode: 'preview' }, state.revision);
  assert.equal(applied.library.applied.end, 2);
  const start = await edit({ op: 'render' }, applied.revision);
  let done;
  for (let i = 0; i < 20; i++) {
    done = await edit({ op: 'read', jobId: start.job.id, waitMs: 3000 });
    if (done.job?.state !== 'running') break;
  }
  assert.equal(done.job.state, 'done', JSON.stringify(done.job));
  const file = path.join(root, done.outputs[0].file);
  assert.ok(pixels(file, 0.1).x < 65);
  assert.ok(pixels(file, 1.83).x > 90);
  assert.ok(pixels(file, 1.92).x > 95);
  assert.throws(() => pixels(file, 2.1), /expected a visible red sticker/);
  assert.ok(pixels(file, 0.5).corner[2] > 200, 'blue background must remain visible');
});
