// Open Asset Library 2.0 (ob-asset/v1) unit + security + real FFmpeg lut3d / overlay_fx / fx_preset integration tests.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { run } from '../packages/media/tools.js';
import { parseCubeLut, generateCubeLut, buildLut3dFilter } from '../packages/media/lut-cube.js';
import {
  BUILTIN_ASSET_PACKS,
  listAssetPacks,
  getAssetPack,
  createAssetPack,
  importLocalAssetPack,
  importUrlAssetPack,
  removeAssetPack,
  isPrivateOrLoopbackIp
} from '../packages/project/asset-library.js';

test('Adobe .cube 3D LUT 生成、解析校验与 FFmpeg lut3d 滤镜构建', () => {
  const cubeText = generateCubeLut({
    title: 'Test Teal Orange',
    size: 9,
    contrast: 1.15,
    saturation: 1.2,
    temperature: -0.05,
    shadowTint: [-0.08, 0.02, 0.1],
    highlightTint: [0.1, 0.04, -0.06],
    fadeBlack: 0.02
  });
  const parsed = parseCubeLut(cubeText);
  assert.equal(parsed.title, 'Test Teal Orange');
  assert.equal(parsed.size, 9);
  assert.equal(parsed.entryCount, 9 * 9 * 9);

  assert.throws(() => parseCubeLut('TITLE "bad"\nLUT_3D_SIZE 4\n0 0 0\n'), /数据行数不匹配/);
  assert.throws(() => parseCubeLut('LUT_1D_SIZE 16\n'), /仅支持 3D LUT/);

  const fullFilter = buildLut3dFilter('/tmp/my lut.cube', 1.0);
  assert.match(fullFilter, /^lut3d=file='\/tmp\/my lut\.cube':interp=tetrahedral,format=yuv420p$/);
  const partialFilter = buildLut3dFilter('/tmp/my lut.cube', 0.65);
  assert.match(partialFilter, /blend=all_mode=normal:all_opacity=0\.6500/);
});

test('开放资源库存储、安全校验（SVG XSS 拦截、SSRF 防护）与本地/URL 导入', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-lib-unit-')));
  const home = path.join(dir, 'home');
  const proj = path.join(dir, 'proj');
  fs.mkdirSync(proj, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Built-in starter packs available immediately
  const initial = listAssetPacks({ home, projectRoot: proj });
  assert.equal(initial.length, BUILTIN_ASSET_PACKS.length);

  // Agent creates a custom .cube LUT + Lottie sticker + fx_preset
  const lut = createAssetPack({
    home, projectRoot: proj, scope: 'global',
    spec: { kind: 'lut', id: 'agent-neon-lut', name: 'Agent 霓虹 LUT', tags: ['mv', 'cyber'], lutRecipe: { size: 9, contrast: 1.2, saturation: 1.3 } }
  });
  assert.equal(lut.kind, 'lut');
  assert.equal(lut.lutSize, 9);

  const lottie = createAssetPack({
    home, projectRoot: proj, scope: 'project',
    spec: { kind: 'sticker', id: 'spark-lottie', name: '火花 Lottie', lottieJson: { v: '5.9.0', fr: 30, ip: 0, op: 60, w: 512, h: 512, layers: [{ ty: 4 }] } }
  });
  assert.equal(lottie.format, 'lottie');
  assert.equal(lottie.lottie.layerCount, 1);

  // Reject unsafe SVG with <script> or onclick
  assert.throws(() => createAssetPack({
    home, scope: 'global',
    spec: { kind: 'sticker', name: 'bad-svg', svg: '<svg><script>alert(1)</script></svg>' }
  }), /不安全脚本/);

  // Cannot delete built-in pack
  assert.throws(() => removeAssetPack({ home, scope: 'global', id: 'builtin-cyber-teal-lut', kind: 'lut' }), /内置资源包不能删除/);

  // SSRF protection on importUrlAssetPack
  assert.equal(isPrivateOrLoopbackIp('127.0.0.1'), true);
  assert.equal(isPrivateOrLoopbackIp('10.0.0.5'), true);
  assert.equal(isPrivateOrLoopbackIp('192.168.1.8'), true);
  assert.equal(isPrivateOrLoopbackIp('169.254.169.254'), true);
  assert.equal(isPrivateOrLoopbackIp('::1'), true);
  assert.equal(isPrivateOrLoopbackIp('93.184.216.34'), false);

  await assert.rejects(() => importUrlAssetPack({ home, url: 'http://example.com/a.cube' }), /https/);
  await assert.rejects(() => importUrlAssetPack({ home, url: 'https://localhost/a.cube' }), /本机或内网/);
  await assert.rejects(() => importUrlAssetPack({
    home, url: 'https://evil.example/a.cube',
    lookupImpl: async () => [{ address: '127.0.0.1', family: 4 }]
  }), /内网或回环/);

  // Safe mocked HTTPS import of a valid .cube LUT
  const remoteCube = generateCubeLut({ title: 'Remote Film', size: 7, temperature: 0.2 });
  const imported = await importUrlAssetPack({
    home,
    url: 'https://cdn.example.org/luts/remote-film.cube',
    name: '远端胶片 LUT',
    tags: ['film'],
    license: 'CC0',
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    fetchImpl: async () => new Response(remoteCube, { status: 200, headers: { 'content-length': String(remoteCube.length) } })
  });
  assert.equal(imported.kind, 'lut');
  assert.equal(imported.source.origin, 'imported');
  assert.equal(imported.source.license, 'CC0');

  // Local .cube import + remove
  const localCubePath = path.join(dir, 'custom.cube');
  fs.writeFileSync(localCubePath, remoteCube, 'utf8');
  const loc = importLocalAssetPack({ home, filePath: localCubePath, name: '本地胶片' });
  assert.equal(loc.kind, 'lut');
  const got = getAssetPack({ home, id: loc.id, kind: 'lut' });
  assert.ok(got && fs.existsSync(got.entryPath));
  const rem = removeAssetPack({ home, scope: 'global', id: loc.id, kind: 'lut' });
  assert.equal(rem.removed, true);
});

test('端到端 FFmpeg 集成：Agent 设计 .cube LUT + 本地导入黑底光效叠层 + 保存/应用特效预设 + 真实 lut3d & screen 混合渲染', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-lib-e2e-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => {
    await svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Verify /edit-asset-library.js is served by workbench server
  const jsRes = await fetch(`${svc.url}/edit-asset-library.js`);
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get('content-type'), /javascript/);

  const token = svc.workspace.addHost('codex');
  const callTool = async (name, args) => {
    const res = await fetch(`${svc.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await res.json();
    assert.equal(body.error, undefined, JSON.stringify(body.error));
    return JSON.parse(body.result.content[0].text);
  };

  // Synthetic main clip + black-bg light-flare overlay video
  const mainVid = path.join(dir, 'scene.mp4');
  const flareVid = path.join(dir, 'light_flare.mp4');
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=3', '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', mainVid]);
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x112244:s=320x180:r=30:d=2', '-vf', 'drawbox=x=120:y=60:w=80:h=60:color=white@0.8:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', flareVid]);

  const created = await callTool('manage_project', { action: 'create', mode: 'edit', path: path.join(dir, '开放资源库试片'), title: '开放资源库试片' });
  const projectId = created.projectId;
  const edit = (cutPlan, revision, mode = 'preview') => callTool('compose_episode', {
    projectId, episode: 1, action: 'edit', revision, cutPlan, mode
  });

  let state = await edit({ op: 'import', sources: [mainVid] }, 0);

  // 1. List built-in packs
  const listed = await edit({ op: 'library', action: 'list' });
  assert.ok(listed.library.total >= 6);

  // 2. Agent designs a custom .cube 3D LUT and saves to global library
  const createdLut = await edit({
    op: 'library', action: 'create', kind: 'lut', id: 'my-cyber-gold', name: '赛博黑金 LUT',
    tags: ['mv', 'game_ad'],
    lutRecipe: { size: 9, contrast: 1.18, saturation: 1.25, highlightTint: [0.12, 0.08, -0.05] }
  }, state.revision);
  assert.equal(createdLut.library.pack.id, 'my-cyber-gold');

  // 3. Import local black-bg light flare MP4 as overlay_fx (default blend: screen)
  const importedFlare = await edit({
    op: 'library', action: 'import', filePath: flareVid, kind: 'overlay_fx',
    id: 'light-flare-fx', name: '白色光斑叠层', defaults: { blend: 'screen', opacity: 0.75 }
  }, state.revision);
  assert.equal(importedFlare.library.pack.format, 'video_blend');
  assert.equal(importedFlare.library.pack.defaults.blend, 'screen');

  // 4. Apply built-in fx_preset + custom .cube LUT (partial 0.75 intensity!) + light flare screen overlay
  state = await edit({ op: 'library', action: 'apply', id: 'builtin-ad-hook-pack', clip: 1 }, state.revision);
  state = await edit({ op: 'library', action: 'apply', id: 'my-cyber-gold', intensity: 0.75 }, state.revision);
  state = await edit({ op: 'library', action: 'apply', id: 'light-flare-fx', start: 0.2, duration: 1.8 }, state.revision);

  const cur = await edit({ op: 'read' });
  assert.equal(cur.plan.lut?.id, 'my-cyber-gold');
  assert.equal(cur.plan.lut?.intensity, 0.75);
  assert.equal(cur.plan.layers?.length, 1);
  assert.equal(cur.plan.layers[0].blend, 'screen');
  assert.ok(cur.plan.clips[0].vfx?.length >= 2);

  // 5. Save current clip back into global library as a reusable fx_preset
  const savedPreset = await edit({
    op: 'library', action: 'save_from_clip', clip: 1, id: 'my-saved-hook', name: '我的复刻钩子预设'
  }, cur.revision);
  assert.equal(savedPreset.library.pack.fxPreset.lutId, 'my-cyber-gold');

  // 6. Real FFmpeg render with .cube lut3d (partial intensity blend!) + screen overlay + VFX + cameraMotion!
  const renderStart = await edit({ op: 'render' }, cur.revision, 'preview');
  let brief = renderStart;
  for (let i = 0; i < 20; i++) {
    brief = await edit({ op: 'read', jobId: renderStart.job.id, waitMs: 3000 });
    if (brief.job?.state !== 'running') break;
  }
  assert.equal(brief.job.state, 'done', JSON.stringify(brief.job));

  // 7. Verify UA Ad Studio accepts custom library lutId end-to-end
  const adPlan = await edit({ op: 'ad', action: 'plan', template: 'game_ua', lutId: 'my-cyber-gold', lutIntensity: 0.85, variants: 1 });
  assert.equal(adPlan.ad.variants[0].plan.lut?.id, 'my-cyber-gold');
});
