// Pro Editing Engine unit + real FFmpeg end-to-end integration tests:
// P0: Universal keyframes, Transitions & VFX library, Multi-layer compositor (PiP / masks / blend modes)
// P1: Curve speed ramp, Beat/drop analysis & sync, AI visual editing director (A/B/C variants)

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { run, probe } from '../packages/media/tools.js';
import {
  applyEasing,
  normalizeKeyframes,
  resolveKeyframes,
  evaluateKeyframes,
  compileClipKeyframeGraph,
  CAMERA_MOTION_NAMES
} from '../packages/media/keyframes.js';
import {
  TRANSITION_TYPES,
  VFX_TYPES,
  GRADE_NAMES,
  normalizeTransitionIn,
  normalizeClipVfx,
  compileClipVfxChain,
  computeTransitionOverlaps,
  buildTransitionJoinGraph
} from '../packages/media/effects-library.js';
import {
  BLEND_MODE_NAMES,
  MASK_SHAPE_NAMES,
  normalizeLayers,
  buildMaskAlphaFilter
} from '../packages/media/compositor.js';
import {
  SPEED_CURVE_NAMES,
  normalizeSpeedCurve,
  speedCurveDuration,
  sourceToOutputTime,
  outputToSourceTime,
  buildSpeedRampSlices,
  buildAtempoFilters
} from '../packages/media/speed-ramp.js';
import {
  evaluateCutBeatAlignment,
  planBeatSync
} from '../packages/media/beat-edit.js';
import { parseIntent } from '../apps/service/edit-intent.js';

test('P0 关键帧引擎：缓动插值精度、预设展开与边界校验', () => {
  assert.equal(applyEasing('linear', 0.5), 0.5);
  assert.equal(applyEasing('ease_in', 0.5), 0.25);
  assert.equal(applyEasing('ease_out', 0.5), 0.75);
  assert.equal(applyEasing('ease_in_out', 0.5), 0.5);
  assert.ok(Math.abs(applyEasing('spring', 1) - 1) < 1e-6);

  const kf = normalizeKeyframes([
    { t: 0, scale: 1.0, x: -0.1, rotate: 0, opacity: 0.5, ease: 'ease_out' },
    { t: 1, scale: 1.5, x: 0.1, rotate: 12, opacity: 1.0 }
  ]);
  const mid = evaluateKeyframes(kf, 0.5);
  assert.ok(Math.abs(mid.scale - 1.375) < 1e-3);
  assert.ok(Math.abs(mid.x - 0.05) < 1e-3);
  assert.ok(Math.abs(mid.rotate - 9) < 1e-3);
  assert.ok(Math.abs(mid.opacity - 0.875) < 1e-3);

  assert.ok(CAMERA_MOTION_NAMES.includes('punch_in'));
  const resolved = resolveKeyframes(null, 'ken_burns');
  assert.equal(resolved.length, 2);

  const compiled = compileClipKeyframeGraph({
    keyframes: kf, width: 320, height: 180, duration: 2.0
  });
  assert.ok(compiled && compiled.graph.includes('zoompan=') && compiled.graph.includes('rotate=') && compiled.graph.includes('geq='));

  assert.throws(() => normalizeKeyframes([{ t: 0, scale: 1 }]), /2–24/);
  assert.throws(() => normalizeKeyframes([{ t: 0, scale: 9 }, { t: 1, scale: 1 }]), /scale/);
  assert.throws(() => normalizeKeyframes([{ t: 0.5, scale: 1 }, { t: 0.5, scale: 1.2 }]), /严格递增/);
});

test('P0 特效与转场库：全部转场与 14 种 VFX 滤镜生成及重叠夹紧', () => {
  assert.ok(TRANSITION_TYPES.length >= 20);
  assert.ok(VFX_TYPES.length >= 14);
  assert.ok(GRADE_NAMES.includes('vivid_ad') && GRADE_NAMES.includes('teal_orange') && GRADE_NAMES.includes('cyber_neon'));

  assert.equal(normalizeTransitionIn({ type: 'zoomin', duration: 0.4 }, 0), null, '首段自动忽略入场转场');
  assert.deepEqual(normalizeTransitionIn({ type: 'fadewhite', duration: 0.3 }, 1), { type: 'fadewhite', duration: 0.3 });
  assert.throws(() => normalizeTransitionIn({ type: 'bad_tx', duration: 0.3 }, 1), /未知转场/);

  for (const type of VFX_TYPES) {
    const norm = normalizeClipVfx([{ type, intensity: 0.7 }]);
    const chain = compileClipVfxChain(norm, { width: 360, height: 640, duration: 2.5 });
    assert.ok(chain.length > 5 && chain.endsWith('format=yuv420p'), `VFX ${type} should compile cleanly`);
  }

  const overlaps = computeTransitionOverlaps(
    [{}, { transitionIn: { type: 'zoomin', duration: 1.5 } }],
    [2.0, 2.0]
  );
  assert.equal(overlaps[1], 0.8, '转场重叠安全夹紧至短边 40%');

  const join = buildTransitionJoinGraph([2.0, 2.0], [null, { type: 'zoomin', duration: 0.4 }]);
  assert.ok(join.filterComplex.includes('xfade=transition=zoomin:duration=0.400:offset=1.600'));
  assert.ok(join.filterComplex.includes('acrossfade=d=0.400'));
  assert.equal(join.totalDuration, 3.6);
});

test('P0 多层合成：参数校验、蒙版表达式与混合模式枚举', () => {
  assert.ok(BLEND_MODE_NAMES.includes('screen') && BLEND_MODE_NAMES.includes('multiply'));
  assert.ok(MASK_SHAPE_NAMES.includes('circle') && MASK_SHAPE_NAMES.includes('split_right'));

  const assets = [{ id: '11111111-1111-4111-8111-111111111111', kind: 'image', duration: 3 }];
  const layers = normalizeLayers([{
    assetId: assets[0].id,
    start: 0.5,
    end: 3.0,
    x: 0.8,
    y: 0.2,
    scale: 0.35,
    blend: 'screen',
    mask: { shape: 'circle', feather: 0.04, invert: true }
  }], assets);
  assert.equal(layers.length, 1);
  assert.equal(layers[0].blend, 'screen');
  assert.equal(layers[0].mask.invert, true);

  for (const shape of MASK_SHAPE_NAMES.filter(s => s !== 'none')) {
    const expr = buildMaskAlphaFilter({ shape, x: 0.5, y: 0.5, w: 0.8, h: 0.8, feather: 0.03 });
    assert.ok(expr.startsWith('geq='), `mask ${shape} should emit geq`);
  }
  assert.throws(() => normalizeLayers([{ assetId: assets[0].id, blend: 'invalid_blend' }], assets), /混合模式/);
});

test('P1 曲线变速：解析积分精确度、正反时间映射自反性与微切片时长守恒', () => {
  assert.equal(SPEED_CURVE_NAMES.length, 7);
  const curve = normalizeSpeedCurve('hero_time');
  const srcDur = 4.0;
  const exact = speedCurveDuration(curve, srcDur);

  // Numerical Riemann check (N=2000)
  let num = 0;
  const N = 2000;
  for (let i = 0; i < N; i++) {
    const u = (i + 0.5) / N;
    const pts = curve.points;
    let k = 0;
    while (k + 1 < pts.length && pts[k + 1].pos < u) k++;
    const a = pts[k], b = pts[k + 1];
    const v = a.speed + (b.speed - a.speed) * ((u - a.pos) / (b.pos - a.pos));
    num += (srcDur / N) / v;
  }
  assert.ok(Math.abs(exact - num) < 0.005, `exact=${exact} vs numerical=${num}`);

  // Round-trip sourceToOutputTime <-> outputToSourceTime
  for (const s of [0, 0.7, 1.5, 2.8, 4.0]) {
    const t = sourceToOutputTime(curve, srcDur, s);
    const back = outputToSourceTime(curve, srcDur, t);
    assert.ok(Math.abs(back - s) < 0.01, `round-trip ${s} -> ${t} -> ${back}`);
  }

  // Micro-slices harmonic speeds preserve exact duration
  const slices = buildSpeedRampSlices(curve, 0.5, 4.5);
  const sliceSum = slices.reduce((sum, sl) => sum + sl.outDuration, 0);
  assert.ok(Math.abs(sliceSum - exact) < 0.015, `sliceSum=${sliceSum} vs exact=${exact}`);

  // Chained atempo covers 0.25x and 4.0x
  assert.deepEqual(buildAtempoFilters(0.25), ['atempo=0.5', 'atempo=0.5']);
  assert.deepEqual(buildAtempoFilters(4.0), ['atempo=2.0', 'atempo=2']);
});

test('P1 节拍卡点与自然语言意图增强：切点吸附、爆点加特效与新中文词表', () => {
  const grid = {
    ok: true,
    bpm: 120,
    beats: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0].map((t, i) => ({ t, bar: Math.floor(i / 4) + 1, beat: (i % 4) + 1 })),
    downbeats: [0, 2.0, 4.0],
    drops: [{ t: 2.0, bar: 2, beat: 1, strength: 0.85, kind: 'drop' }]
  };
  const assets = [
    { id: 'a1', kind: 'video', duration: 4 },
    { id: 'a2', kind: 'video', duration: 4 }
  ];
  const plan = {
    clips: [
      { id: 'a1', start: 0, end: 1.82, speed: 1, volume: 1 },
      { id: 'a2', start: 0, end: 2.2, speed: 1, volume: 1 }
    ]
  };
  const before = evaluateCutBeatAlignment([{ from: 0, to: 1.82 }, { from: 1.82, to: 4.02 }], grid);
  assert.equal(before.onBeatCount, 0);

  const synced = planBeatSync({ plan, assets, clipRanges: [], timelineGrid: grid, mode: 'full' });
  assert.equal(synced.changed, true);
  assert.equal(synced.plan.clips[0].end, 2.0, '第一段切点吸附至 2.0s 重拍');
  assert.equal(synced.plan.clips[1].transitionIn?.type, 'fadewhite', '爆点切口加闪白转场');
  assert.ok(synced.plan.clips[1].vfx?.some(v => v.type === 'impact_zoom'), '爆点叠加冲击缩放');

  const rules = parseIntent('高饱和广告色调，加缩放转场，开场闪白和震动，英雄时刻曲线变速，冲击推近');
  assert.equal(rules.grade, 'vivid_ad');
  assert.equal(rules.transition, 'zoomin');
  assert.deepEqual(rules.vfx, ['flash_white', 'shake']);
  assert.equal(rules.speedCurve, 'hero_time');
  assert.equal(rules.cameraMotion, 'punch_in');
  assert.deepEqual(rules.unknown, []);
});

test('端到端 FFmpeg 集成：转场 + 关键帧 + 曲线变速 + VFX + 多层蒙版/混合模式 + 节拍卡点 + AI 导演', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-pro-edit-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => {
    await svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const token = svc.workspace.addHost('codex');

  // Create 2 synthetic videos, 1 synthetic PNG image, and 1 rhythmic 120 BPM audio track
  const vidA = path.join(dir, 'battle_clip.mp4');
  const vidB = path.join(dir, 'climax_clip.mp4');
  const imgC = path.join(dir, 'badge.png');
  const bgm = path.join(dir, 'beat_120bpm.wav');

  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=3', '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', vidA]);
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'smptebars=s=320x180:r=30:d=3', '-f', 'lavfi', '-i', 'sine=f=660:r=48000:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', vidB]);
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xff4422:s=160x160:d=0.1', '-frames:v', '1', imgC]);
  // 120 BPM percussive pulse audio (6 seconds, clear beat every 0.5s + loud drop at 2.0s)
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i',
    'aevalsrc=(0.3+0.6*gt(t\\,2.0))*sin(2*PI*90*t)*exp(-14*mod(t\\,0.5)):s=48000:d=6', bgm]);

  const callTool = async (name, args) => {
    const res = await fetch(`${svc.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await res.json();
    assert.equal(body.error, undefined, JSON.stringify(body.error));
    const text = body.result?.content?.[0]?.text;
    assert.ok(text, JSON.stringify(body));
    return JSON.parse(text);
  };

  const created = await callTool('manage_project', { action: 'create', mode: 'edit', path: path.join(dir, '专业剪辑试片'), title: '专业剪辑引擎实测' });
  const projectId = created.projectId;
  const edit = (cutPlan, revision, mode = 'preview') => callTool('compose_episode', {
    projectId, episode: 1, action: 'edit', revision, cutPlan, mode
  });

  // 1. Import all assets
  let state = await edit({ op: 'import', sources: [vidA, vidB, imgC, bgm] }, 0);
  const a1 = state.assets.find(a => a.name === 'battle_clip.mp4');
  const a2 = state.assets.find(a => a.name === 'climax_clip.mp4');
  const aImg = state.assets.find(a => a.name === 'badge.png');
  const aBgm = state.assets.find(a => a.name === 'beat_120bpm.wav');
  assert.ok(a1 && a2 && aImg && aBgm);

  // 2. Check effects_catalog
  const cat = await edit({ op: 'effects_catalog' });
  assert.ok(cat.catalog.transitions.zoomin && cat.catalog.vfx.glitch && cat.catalog.speedCurves.hero_time && cat.catalog.blendModes.screen);

  // 3. Patch full P0+P1 stack: speedCurve + cameraMotion + keyframes + VFX + xfade transition + 2 composite layers (circle mask & screen blend) + vivid_ad grade
  state = await edit({
    op: 'patch',
    changes: [
      { op: 'remove', clip: 3 }, // keep 2 video clips on main track, use image as composite layer
      {
        op: 'set', clip: 1, start: 0, end: 2.5,
        speedCurve: { preset: 'montage' },
        cameraMotion: 'punch_in',
        vfx: [{ type: 'flash_white', intensity: 0.8, start: 0, end: 0.3 }, { type: 'shake', intensity: 0.6, start: 0, end: 0.45 }]
      },
      {
        op: 'set', clip: 2, start: 0, end: 2.4,
        transitionIn: { type: 'zoomin', duration: 0.4 },
        keyframes: [
          { t: 0, scale: 1.0, x: -0.04, y: 0, rotate: -3, opacity: 0.85, ease: 'ease_out' },
          { t: 1, scale: 1.15, x: 0.04, y: 0, rotate: 2, opacity: 1.0 }
        ],
        vfx: [{ type: 'glitch', intensity: 0.65, start: 0.1, end: 0.5 }, { type: 'letterbox', intensity: 0.5 }]
      },
      { op: 'settings', ratio: '16:9', grade: 'vivid_ad', music: aBgm.id, volume: 0.25 },
      {
        op: 'layer_add',
        layer: {
          assetId: aImg.id, start: 0.3, end: 2.5, x: 0.82, y: 0.22, scale: 0.28, opacity: 0.95,
          mask: { shape: 'circle', feather: 0.04 },
          keyframes: [
            { t: 0, scale: 0.85, rotate: -10, ease: 'spring' },
            { t: 1, scale: 1.05, rotate: 8 }
          ]
        }
      },
      {
        op: 'layer_add',
        layer: {
          assetId: a2.id, start: 1.0, end: 2.8, x: 0.5, y: 0.5, scale: 0.9, opacity: 0.45,
          blend: 'screen',
          mask: { shape: 'split_right', x: 0.5, feather: 0.05 }
        }
      }
    ]
  }, state.revision);

  assert.equal(state.error, undefined, JSON.stringify(state));
  state = await edit({ op: 'read' });
  assert.equal(state.plan.clips.length, 2);
  assert.equal(state.plan.layers.length, 2);
  assert.equal(state.plan.grade, 'vivid_ad');

  // 4. Real FFmpeg render of the full P0+P1 stack
  const started = await edit({ op: 'render' }, state.revision, 'preview');
  const jobId = started.job.id;
  let brief = started;
  for (let i = 0; i < 20; i++) {
    brief = await edit({ op: 'read', jobId, waitMs: 3000 });
    if (brief.job?.state !== 'running') break;
  }
  assert.equal(brief.job.state, 'done', JSON.stringify(brief.job));
  const outInfo = brief.outputs[0];
  assert.ok(outInfo?.file);
  const fullState = await edit({ op: 'read' });
  const renderedOut = fullState.outputs.at(-1);
  assert.ok(renderedOut.duration > 3.0 && renderedOut.duration < 6.0, `unexpected rendered duration ${renderedOut.duration}`);
  assert.equal(renderedOut.width, 640);
  assert.equal(renderedOut.height, 360);

  // 5. Beat analysis + Beat Sync preview & apply
  const beatRes = await edit({ op: 'beats' });
  assert.equal(beatRes.beats.ok, true);
  assert.ok(beatRes.beats.bpm > 55 && beatRes.beats.beatCount >= 4);

  const syncPreview = await edit({ op: 'beat_sync', mode: 'full' }, fullState.revision);
  assert.ok(syncPreview.beatSync && Array.isArray(syncPreview.beatSync.notes));

  // 6. AI Visual Editing Director: generate 3 distinct game_ad variants, then apply variant 0 and render
  const dirPreview = await edit({
    op: 'direct',
    style: 'game_ad',
    targetDuration: 6,
    ratio: '9:16',
    variants: 3,
    beats: [
      { role: 'hook', duration: 2, query: 'battle', callout: '开局高燃连击' },
      { role: 'climax', duration: 2, query: 'climax', callout: '技能大招爆发' },
      { role: 'cta', duration: 2, callout: '立即下载体验' }
    ]
  }, fullState.revision);

  assert.equal(dirPreview.directed.variants.length, 3);
  assert.equal(dirPreview.directed.variants[0].key, 'punchy');
  assert.equal(dirPreview.directed.variants[1].key, 'dramatic');
  assert.equal(dirPreview.directed.variants[2].key, 'clean_impact');
  assert.ok(dirPreview.directed.highlights.length >= 2);

  const applied = await edit({
    op: 'direct',
    style: 'game_ad',
    targetDuration: 6,
    ratio: '9:16',
    variants: 3,
    apply: true,
    variantIndex: 0,
    beats: [
      { role: 'hook', duration: 2, query: 'battle' },
      { role: 'climax', duration: 2, query: 'climax' }
    ]
  }, fullState.revision);
  assert.equal(applied.directed.appliedVariant, 'punchy');
  assert.equal(applied.plan.ratio, '9:16');
  assert.equal(applied.plan.clips.length, 2);

  // Render the director-applied plan to prove end-to-end executability
  const dirRender = await edit({ op: 'render' }, applied.revision, 'preview');
  let dirDone = dirRender;
  for (let i = 0; i < 20; i++) {
    dirDone = await edit({ op: 'read', jobId: dirRender.job.id, waitMs: 3000 });
    if (dirDone.job?.state !== 'running') break;
  }
  assert.equal(dirDone.job.state, 'done', JSON.stringify(dirDone.job));
});
