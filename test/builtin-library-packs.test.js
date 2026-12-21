// Built-in library catalogue: every pack must pass the checks a user's own pack goes through,
// motion packs must be repeatable frame by frame, and looks must apply at the strength they state.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateMotionSpec, planMotionBatchUpdate } from '../apps/service/edit-motion.js';
import { resolveLibraryMotionTemplate } from '../packages/project/asset-pack.js';
import { run } from '../packages/media/tools.js';
import { findChrome } from '../packages/media/headless-page.js';
import { renderWebMotionFrame } from '../packages/media/web-motion.js';
import { parseCubeLut, generateCubeLut, buildLut3dFilter } from '../packages/media/lut-cube.js';
import { compileClipVfxChain } from '../packages/media/effects-library.js';
import { BUILTIN_ASSET_PACKS, PACK_KIND_NAMES, createAssetPack, getAssetPack, listAssetPacks } from '../packages/project/asset-library.js';
import { BUILTIN_BLUEPRINTS, parseBlueprintMarkdown, serializeBlueprintMarkdown } from '../packages/production/blueprint.js';

const tmp = prefix => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const withParams = (html, params) => html.replace(/<head[^>]*>/i, m => `${m}<script>window.__obParams=${JSON.stringify(params ?? {})};</script>`);

test('内置资源包：id 唯一、分类齐全，并通过与用户资源包相同的校验', t => {
  const home = tmp('ob-builtin-packs-');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const ids = BUILTIN_ASSET_PACKS.map(p => p.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique across kinds');
  for (const kind of PACK_KIND_NAMES) {
    assert.ok(BUILTIN_ASSET_PACKS.filter(p => p.kind === kind).length >= 10, `${kind} has a useful starter set`);
  }

  for (const pack of BUILTIN_ASSET_PACKS) {
    assert.match(pack.id, /^builtin-[a-z0-9-]{2,56}$/, pack.id);
    assert.ok(pack.name && pack.description, `${pack.id} has a name and a description`);
    assert.ok(pack.tags.length >= 2 && pack.tags.length <= 12, `${pack.id} tags`);
    assert.deepEqual(pack.source, { origin: 'builtin', license: 'MIT' });

    // A copy under a user id runs the same normalisation as anything an Agent or user saves.
    const id = 'copy-' + pack.id.slice('builtin-'.length);
    const copy = createAssetPack({
      home, scope: 'global',
      spec: {
        kind: pack.kind, id, name: pack.name, tags: pack.tags, defaults: pack.defaults, params: pack.params,
        ...(pack.lutRecipe && { lutRecipe: pack.lutRecipe }),
        ...(pack.html && { html: pack.html }),
        ...(pack.fxPreset && { fxPreset: pack.fxPreset })
      }
    });
    assert.equal(copy.format, pack.format, pack.id);

    const resolved = getAssetPack({ home, id: pack.id, kind: pack.kind });
    assert.equal(resolved.scope, 'builtin');
    if (pack.kind === 'lut') {
      const parsed = parseCubeLut(fs.readFileSync(resolved.entryPath, 'utf8'));
      assert.equal(parsed.entryCount, parsed.size ** 3, pack.id);
    }
    if (pack.fxPreset?.lutId) {
      assert.ok(BUILTIN_ASSET_PACKS.some(p => p.kind === 'lut' && p.id === pack.fxPreset.lutId), `${pack.id} refers to a built-in look`);
    }
    if (pack.fxPreset?.vfx) {
      assert.ok(compileClipVfxChain(pack.fxPreset.vfx, { width: 360, height: 640, duration: 3 }).length > 0, pack.id);
    }
  }

  assert.equal(listAssetPacks({ home, tag: '短剧' }).filter(p => p.scope === 'builtin').length >= 20, true, 'short-drama packs are easy to find by tag');
  assert.ok(listAssetPacks({ home, query: '回忆' }).some(p => p.id === 'builtin-memory-sepia-lut'));
});

test('资源库动效可按编号解析、局部改参并保留旧图层，文案无法结束参数脚本', t => {
  const homeDir = tmp('ob-builtins-');
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  for (const pack of BUILTIN_ASSET_PACKS.filter(p => p.format === 'web_motion')) {
    const template = 'pack:' + pack.id;
    const result = resolveLibraryMotionTemplate(homeDir, template);
    assert.ok(result.transparent && result.builtin);
    assert.deepEqual(result.params, pack.params);
    assert.equal(validateMotionSpec({ template }, { homeDir }).duration, pack.defaults.duration);
  }
  const title = '</script><script>throw Error("unsafe")</script>';
  const legacy = { libraryPackId: 'builtin-step-list', kind: 'sticker', params: { title, items: ['第一步'] } };
  const resolved = validateMotionSpec(legacy, { homeDir });
  assert.ok(!resolved.html.includes(title));
  assert.equal(resolved.params.title, title);
  const old = { id: 'overlay', spec: legacy, start: 1, end: 4 };
  const tasks = planMotionBatchUpdate({ plan: { motionOverlays: [old] } }, { patch: { params: { title: '新标题' } } }, { homeDir });
  assert.deepEqual(tasks[0].spec.params, { title: '新标题', items: ['第一步'] });
  assert.throws(() => validateMotionSpec({ template: 'pack:builtin-danmaku', params: { messages: [] } }, { homeDir }), /messages/);
  assert.throws(() => validateMotionSpec({ template: 'pack:builtin-growth-card', params: { to: '百分之十' } }, { homeDir }), /数字/);
  assert.throws(() => validateMotionSpec({ template: 'pack:builtin-cut-wipe', params: { direction: 'diagonal' } }, { homeDir }), /方向/);
});

test('内置动效包：只依赖时间、不联网、不用计时器', () => {
  const motion = BUILTIN_ASSET_PACKS.filter(p => p.format === 'web_motion');
  assert.ok(motion.length >= 20);
  for (const pack of motion) {
    assert.match(pack.html, /window\.__obRender\s*=/, `${pack.id} draws from __obRender`);
    assert.doesNotMatch(pack.html, /Math\.random|Date\.now|new Date|setTimeout|setInterval|requestAnimationFrame/, `${pack.id} must be repeatable`);
    assert.doesNotMatch(pack.html, /https?:|\bfetch\(|XMLHttpRequest|<link\b|@import|\bsrc=|url\(/i, `${pack.id} must not load anything`);
    assert.doesNotMatch(pack.html, /innerHTML|document\.write|\beval\(/, `${pack.id} writes text as text`);
    assert.ok(Buffer.byteLength(pack.html) < 16 * 1024, `${pack.id} stays small`);
    assert.doesNotThrow(() => JSON.stringify(pack.params));
  }
});

test('内置动效包：每个都能在本机渲染出非空画面，且同一时刻两次渲染一致', { skip: !findChrome() && '需要 Chrome 或 Chromium' }, async t => {
  const dir = tmp('ob-builtin-motion-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const frame = async (pack, name, aspectRatio = 'portrait', progress = 0.5) => {
    const output = path.join(dir, name + '.png');
    const duration = Math.max(1, Number(pack.defaults?.duration) || 2.5);
    const res = await renderWebMotionFrame({
      at: duration * progress,
      spec: { template: 'custom_html', html: withParams(pack.html, pack.params), duration, aspectRatio, mode: 'preview', transparent: true },
      output, step: 'builtin_pack_test'
    });
    assert.equal(res.blockedRequests?.length ?? 0, 0, `${pack.id} asked for nothing outside the page`);
    return fs.readFileSync(output);
  };
  // Alpha of the layer on a coarse grid, 0–255: the strongest cell and the average.
  const coverage = async file => {
    const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'format=rgba,alphaextract,scale=36:64:flags=area,format=gray', '-f', 'rawvideo', '-']);
    return { peak: Math.max(...stdout), mean: stdout.reduce((sum, v) => sum + v, 0) / stdout.length };
  };

  const motion = BUILTIN_ASSET_PACKS.filter(p => p.format === 'web_motion' && p.id !== 'builtin-ua-burst-sticker' && p.id !== 'builtin-anime-speedlines');
  for (const pack of motion) {
    const first = await frame(pack, pack.id);
    assert.ok(first.length > 200, pack.id);
    const { peak, mean } = await coverage(path.join(dir, pack.id + '.png'));
    assert.ok(peak >= 12, `${pack.id} draws something at mid-life (peak alpha ${peak})`);
    if (pack.id === 'builtin-cut-wipe') {
      // Chrome can omit the PNG alpha channel on the fully opaque frame.
      assert.equal(mean, 255, 'the cut must be fully hidden at the midpoint');
      for (const part of [0, 0.98]) {
        await frame(pack, 'wipe-edge', 'portrait', part);
        assert.equal((await coverage(path.join(dir, 'wipe-edge.png'))).peak, 0);
      }
    } else {
      assert.ok(mean < 200, `${pack.id} leaves the picture visible (mean alpha ${mean.toFixed(1)})`);
    }
  }

  // Frames are rendered on several pages at once, so the same instant must always give the same picture.
  for (const id of ['builtin-snowfall', 'builtin-shock-word']) {
    const pack = motion.find(p => p.id === id);
    assert.ok((await frame(pack, id + '-a')).equals(await frame(pack, id + '-b')), `${id} is repeatable`);
  }
  // One layout serves every timeline shape.
  const landscape = await frame(motion.find(p => p.id === 'builtin-name-lower-third'), 'lower-third-wide', 'landscape');
  assert.ok(landscape.length > 200);
});

test('LUT 强度按标称比例生效：0.9 接近完整效果，0.2 接近原片', async t => {
  const dir = tmp('ob-lut-intensity-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mono = BUILTIN_ASSET_PACKS.find(p => p.id === 'builtin-mono-film-lut');
  const cube = path.join(dir, 'mono.cube');
  fs.writeFileSync(cube, generateCubeLut(mono.lutRecipe));

  // Red in, black-and-white look on top: the stronger the look, the smaller the gap between channels.
  const spread = async intensity => {
    const { stdout } = await run('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xB4352E:s=16x16:d=1',
      '-vf', buildLut3dFilter(cube, intensity) + ',format=rgb24', '-frames:v', '1', '-f', 'rawvideo', '-'
    ]);
    return stdout[0] - stdout[2];
  };
  const [weak, strong, full] = [await spread(0.2), await spread(0.9), await spread(1)];
  assert.ok(full <= 6, `full strength is neutral grey (spread ${full})`);
  assert.ok(strong < weak, `0.9 (${strong}) is closer to the look than 0.2 (${weak})`);
  assert.ok(strong <= 30 && weak >= 80, `strength follows the stated share (${weak} → ${strong})`);
});

test('内置蓝图：时长与分段吻合，可写成 Blueprint.md 再读回', () => {
  assert.ok(BUILTIN_BLUEPRINTS.length >= 13);
  assert.equal(new Set(BUILTIN_BLUEPRINTS.map(b => b.id)).size, BUILTIN_BLUEPRINTS.length);
  for (const bp of BUILTIN_BLUEPRINTS) {
    assert.match(bp.id, /^builtin:/);
    const total = bp.shots.reduce((sum, s) => sum + s.duration, 0);
    assert.ok(Math.abs(total - bp.targetDuration) < 0.01, `${bp.id}: segments add up to ${total}, target ${bp.targetDuration}`);
    assert.equal(new Set(bp.shots.map(s => s.slot)).size, bp.shots.length, `${bp.id} slots are unique`);
    assert.ok(bp.rules.length >= 2, `${bp.id} explains how to use it`);
    const back = parseBlueprintMarkdown(serializeBlueprintMarkdown(bp));
    assert.deepEqual(back.shots, bp.shots);
    assert.deepEqual(back.rules, bp.rules);
  }
});

test('内置花字套用到时间线后导出仍能看到原片，滤镜按默认强度生效', { skip: !findChrome() && '需要 Chrome 或 Chromium' }, async t => {
  const { startService } = await import('../apps/service/server.js');
  const dir = tmp('ob-builtin-export-');
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const token = svc.workspace.addHost('codex');
  const callTool = async (name, args) => {
    const res = await fetch(`${svc.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await res.json();
    assert.equal(body.error, undefined, JSON.stringify(body.error));
    assert.notEqual(body.result.isError, true, body.result.content[0].text);
    return JSON.parse(body.result.content[0].text);
  };

  // A flat bright red clip: a hidden film reads as near black, a working black-and-white look as grey.
  const clip = path.join(dir, 'scene.mp4');
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xC8403A:s=360x640:r=30:d=3', '-f', 'lavfi', '-i', 'sine=f=330:r=48000:d=3',
    '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip]);

  const pid = (await callTool('manage_project', { action: 'create', mode: 'edit', path: path.join(dir, 'overlay'), title: '清单' })).projectId;
  const apply = (cutPlan, revision) => callTool('compose_episode', { projectId: pid, episode: 1, action: 'edit', revision, cutPlan });
  const base = await apply({ op: 'import', sources: [clip] }, 0);
  const params = { title: '流程', items: ['剪辑', '导出'] };
  const draft = { op: 'motion', template: 'pack:builtin-step-list', params, mode: 'preview', duration: 2 };
  const preview = await apply({ ...draft, action: 'frame', at: 1 }, base.revision);
  assert.equal(preview.motion.placement, 'overlay');
  assert.ok(preview.motion.frame.transparent);
  const added = await apply({ op: 'library', action: 'apply', id: 'builtin-step-list', params, start: 0.2, duration: 2, mode: 'preview' }, base.revision);
  const id = added.library.applied.overlayId;
  const updated = await apply({ op: 'motion', action: 'update', id, placement: 'overlay', params: { title: '剪辑流程' }, checkSheet: false }, added.revision);
  assert.equal(updated.motion.overlay.id, id);
  assert.equal(updated.plan.motionOverlays.length, 1);
  const entry = updated.plan.motionOverlays[0];
  assert.equal(entry.start, 0.2);
  assert.equal(entry.spec.params.title, '剪辑流程');
  assert.deepEqual(entry.spec.params.items, params.items);
  assert.ok(!entry.spec.html);
  const after = await apply({ op: 'motion', action: 'frame', placement: 'overlay', id, at: 1 }, updated.revision);
  assert.notDeepEqual(fs.readFileSync(after.motion.frame.path), fs.readFileSync(preview.motion.frame.path));

  const exportMean = async (title, ops) => {
    const { projectId } = await callTool('manage_project', { action: 'create', mode: 'edit', path: path.join(dir, title), title });
    const edit = (cutPlan, revision) => callTool('compose_episode', { projectId, episode: 1, action: 'edit', revision, cutPlan, mode: 'preview' });
    let state = await edit({ op: 'import', sources: [clip] }, 0);
    for (const op of ops) state = await edit(op, state.revision);
    const current = await edit({ op: 'read' });
    const started = await edit({ op: 'render' }, current.revision);
    let brief = started;
    for (let i = 0; i < 30 && (i === 0 || brief.job?.state === 'running'); i++) brief = await edit({ op: 'read', jobId: started.job.id, waitMs: 3000 });
    assert.equal(brief.job.state, 'done', JSON.stringify(brief.job));
    const outDir = path.join(dir, title, '剪辑', '导出');
    const file = path.join(outDir, fs.readdirSync(outDir).find(name => name.endsWith('.mp4')));
    const { stdout } = await run('ffmpeg', ['-v', 'error', '-ss', '1.5', '-i', file, '-frames:v', '1', '-vf', 'scale=1:1:flags=area,format=rgb24', '-f', 'rawvideo', '-']);
    return [...stdout];
  };

  const [r, g, b] = await exportMean('花字试片', [
    { op: 'library', action: 'apply', id: 'builtin-name-lower-third', start: 0.2, duration: 2.6, params: { name: '沈知意', title: '法医' } }
  ]);
  assert.ok(r > 150 && r - b > 80, `the film shows through the sticker layer (mean ${[r, g, b]})`);

  const [wr, wg, wb] = await exportMean('转场试片', [
    { op: 'library', action: 'apply', id: 'builtin-cut-wipe', start: 1.2, duration: 0.6, params: { accentColor: '#0033cc' } }
  ]);
  assert.ok(wb > 170 && wr < 30, 'the wipe hides the red film at the cut ' + [wr, wg, wb]);
  const [mr, mg, mb] = await exportMean('滤镜试片', [{ op: 'library', action: 'apply', id: 'builtin-memory-sepia-lut' }]);
  assert.ok(mr - mb < 70 && mr - mb > 8, `the faded warm look is applied at its default strength (mean ${[mr, mg, mb]})`);
});
