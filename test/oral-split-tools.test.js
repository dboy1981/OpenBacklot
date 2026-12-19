import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  COVER_PLACEMENTS,
  COVER_STYLES,
  buildPublishCoverHtml,
  normalizeCoverPlacement,
  normalizeCoverStyle
} from '../packages/media/publish-cover.js';
import {
  buildGridFilter,
  detectImageBounds,
  locate,
  probe,
  resolvePixelCrop,
  run,
  sampleImageRegion
} from '../packages/media/tools.js';
import { patchPlan } from '../apps/service/edit-timeline.js';
import {
  WEB_MOTION_TEMPLATES,
  buildWebMotionHtml
} from '../packages/media/web-motion-templates.js';
import { WEB_MOTION_SCHEMA_BY_ID } from '../packages/media/web-motion-schema.js';
import { normalizeStageSpec } from '../packages/media/knowledge-stage.js';
import { validateMotionSpec } from '../apps/service/edit-motion.js';
import { renderWebMotionFrame } from '../packages/media/web-motion.js';
import { startService } from '../apps/service/server.js';

const hasFfmpeg = Boolean(locate().ffmpeg && locate().ffprobe);

test('publish-cover: split_bottom style and coverPlacement control avoid face band', () => {
  assert.ok(COVER_STYLES.includes('split_bottom'));
  assert.deepEqual(COVER_PLACEMENTS, ['auto', 'lower_third', 'bottom', 'top']);
  assert.equal(normalizeCoverStyle('split_bottom'), 'split_bottom');
  assert.equal(normalizeCoverPlacement('bottom'), 'bottom');
  assert.equal(normalizeCoverPlacement('unknown'), 'auto');

  const splitHtml = buildPublishCoverHtml({
    imageDataUri: 'data:image/png;base64,AA==',
    width: 1080,
    height: 1920,
    style: 'split_bottom',
    title: '英国银元，为什么把一圆写了三遍？',
    subtitle: '三语面额 + 孟买B/加尔各答C',
    badge: ''
  });
  // Bottom safe padding (~4.8% of 1920 = 92px), not lower_third (461px)
  assert.match(splitHtml, /padding:\s*278px 56px 92px;/);
  assert.match(splitHtml, /rgba\(10,8,6,0\) 64%/);
  assert.doesNotMatch(splitHtml, /<span class="badge">/);

  const bottomEditorial = buildPublishCoverHtml({
    imageDataUri: 'data:image/png;base64,AA==',
    width: 1080,
    height: 1920,
    style: 'editorial',
    placement: 'bottom',
    title: '测试底部标题'
  });
  assert.match(bottomEditorial, /padding:\s*278px 81px 92px;/);

  const topBold = buildPublishCoverHtml({
    imageDataUri: 'data:image/png;base64,AA==',
    width: 1080,
    height: 1920,
    style: 'bold_hook',
    placement: 'top',
    title: '顶部标题'
  });
  assert.match(topBold, /flex-direction:\s*column-reverse;/);
});

test('patchPlan set_all: bulk portrait shift, per-asset volume, locked skip, and captionPosition', () => {
  const assets = [
    { id: 'v1', kind: 'video', duration: 20 },
    { id: 'v2', kind: 'video', duration: 15 },
    { id: 'i1', kind: 'image', duration: 3 }
  ];
  const basePlan = {
    ratio: '9:16',
    clips: [
      { id: 'v1', start: 0, end: 5, speed: 1, volume: 1 },
      { id: 'v2', start: 1, end: 6, speed: 1, volume: 1 },
      { id: 'v2', start: 7, end: 10, speed: 1, volume: 1, locked: true },
      { id: 'i1', start: 0, end: 3, speed: 1, volume: 1 }
    ],
    captionStyle: { preset: 'brand_gold', position: 'lower_third' }
  };

  const shifted = patchPlan(basePlan, [
    { op: 'set_all', kind: 'video', shiftY: 0.21, captionPosition: 'bottom' },
    { op: 'set_all', assetId: 'v2', volume: 1.85 }
  ], p => p, assets);

  assert.deepEqual(shifted.clips[0].keyframes, [
    { t: 0, x: 0, y: 0.21, scale: 1 },
    { t: 1, x: 0, y: 0.21, scale: 1 }
  ]);
  assert.equal(shifted.clips[0].volume, 1);
  assert.equal(shifted.clips[1].volume, 1.85);
  assert.deepEqual(shifted.clips[1].keyframes, shifted.clips[0].keyframes);
  // Locked clip untouched
  assert.equal(shifted.clips[2].volume, 1);
  assert.equal(shifted.clips[2].keyframes, undefined);
  // Image clip untouched by kind:'video'
  assert.equal(shifted.clips[3].keyframes, undefined);
  assert.equal(shifted.captionStyle.position, 'bottom');

  // Clear keyframes cleanly
  const cleared = patchPlan(shifted, [{ op: 'set_all', kind: 'video', keyframes: null }], p => p, assets);
  assert.equal(cleared.clips[0].keyframes, undefined);
  assert.equal(cleared.clips[1].keyframes, undefined);

  // Guard rails
  assert.throws(
    () => patchPlan({ ...basePlan, lockedTrack: true }, [{ op: 'set_all', shiftY: 0.1 }], p => p, assets),
    /已锁定/
  );
  assert.throws(
    () => patchPlan(basePlan, [{ op: 'set_all', shiftY: 0.8 }], p => p, assets),
    /shiftY/
  );
  assert.throws(
    () => patchPlan(basePlan, [{ op: 'set_all', shiftY: 0.2, keyframes: [{ t: 0, x: 0, y: 0, scale: 1 }, { t: 1, x: 0, y: 0, scale: 1 }] }], p => p, assets),
    /不能同时传/
  );
});

test('knowledge_stage template: schema, validation, HTML generation, and transparent frame render', async () => {
  assert.ok(WEB_MOTION_TEMPLATES.includes('knowledge_stage'));
  assert.equal(WEB_MOTION_SCHEMA_BY_ID.knowledge_stage?.transparent, true);

  const normalized = validateMotionSpec({
    template: 'knowledge_stage',
    theme: 'amber_noir',
    duration: 8,
    title: '图 16 · 1900 B（孟买造币厂）',
    badge: 'B · 孟买造币厂',
    subtitle: '三叉戟中齿尖端可见 B 厂记',
    stage: {
      heightRatio: 0.535,
      layout: 'loupe',
      cropShape: 'circle',
      primaryCrop: { x: 3, y: 3, w: 632, h: 632 },
      focus: { x: 199, y: 95, r: 42, at: 1.0, color: '#ef4444' },
      guideFrom: { nx: -0.22, ny: 0.52 }
    }
  });
  assert.equal(normalized.template, 'knowledge_stage');
  assert.equal(normalized.stage.heightRatio, 0.535);
  assert.equal(normalized.stage.layout, 'loupe');
  assert.deepEqual(normalized.stage.primaryCrop, { x: 3, y: 3, w: 632, h: 632 });

  // Checklist & compare HTML generation
  for (const layout of ['loupe', 'compare', 'checklist']) {
    const html = buildWebMotionHtml({
      template: 'knowledge_stage',
      theme: 'amber_noir',
      title: `测试-${layout}`,
      stage: normalizeStageSpec({
        layout,
        items: [{ title: '戟尖', sub: '查孟买 B', at: 1, nx: -0.38, ny: -0.71 }]
      })
    }, { width: 720, height: 1280 });
    assert.match(html, /window\.__obRender/);
    assert.match(html, /background:transparent/);
  }

  // Render one real single frame when Chrome/FFmpeg is present
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-ks-frame-'));
  try {
    const frameOut = path.join(tmpDir, 'ks.png');
    const rendered = await renderWebMotionFrame({
      spec: normalized,
      aspectRatio: 'portrait',
      resolution: '720p',
      time: 2.0,
      output: frameOut
    });
    assert.equal(fs.existsSync(frameOut), true);
    assert.ok(fs.statSync(frameOut).size > 2000);
    assert.ok(['chrome', 'builtin'].includes(rendered.engine));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sample grid, image region crop, dual-half bounds detection, and split_bottom publish pack', { skip: !hasFfmpeg }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-oral-tools-'));
  try {
    // Build a synthetic 640x320 dual-subject image (two dark squares on a pure white studio background)
    const dualImg = path.join(root, 'dual_coin.png');
    await run('ffmpeg', [
      '-hide_banner', '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=white:s=640x320:d=1',
      '-vf', 'drawbox=x=40:y=30:w=240:h=240:color=0x334455:t=fill,drawbox=x=360:y=40:w=220:h=220:color=0x664422:t=fill',
      '-frames:v', '1', dualImg
    ], { step: 'test_fixture' });

    // Unit test resolvePixelCrop & buildGridFilter
    assert.match(buildGridFilter(10), /drawgrid=w=iw\/10/);
    const normCrop = resolvePixelCrop({ nx: 0, ny: 0, nw: 0.5, nh: 1 }, 640, 320);
    assert.deepEqual(normCrop, { x: 0, y: 0, w: 320, h: 320, nx: 0, ny: 0, nw: 0.5, nh: 1 });

    // Bounds detection on dual-subject image
    const bounds = await detectImageBounds(dualImg, { splitHalves: true });
    assert.equal(bounds.width, 640);
    assert.equal(bounds.height, 320);
    assert.ok(Math.abs(bounds.left.cx - 160) <= 6, `left cx=${bounds.left.cx}`);
    assert.ok(Math.abs(bounds.left.cy - 150) <= 6, `left cy=${bounds.left.cy}`);
    assert.ok(Math.abs(bounds.left.r - 120) <= 6, `left r=${bounds.left.r}`);
    assert.ok(Math.abs(bounds.right.cx - 470) <= 6, `right cx=${bounds.right.cx}`);
    assert.ok(Math.abs(bounds.right.cy - 150) <= 6, `right cy=${bounds.right.cy}`);
    assert.ok(Math.abs(bounds.right.r - 110) <= 6, `right r=${bounds.right.r}`);

    // Cropped + gridded inspection PNG
    const cropOut = path.join(root, 'crop_grid.png');
    const reg = await sampleImageRegion(dualImg, cropOut, {
      crop: { nx: 0, ny: 0, nw: 0.5, nh: 1 },
      grid: true,
      width: 320
    });
    assert.equal(fs.existsSync(cropOut), true);
    assert.equal(reg.grid, 10);
    assert.equal(reg.crop.w, 320);
    const cropProbe = await probe(cropOut);
    assert.equal(cropProbe.video.width, 320);

    // End-to-end MCP test via startService: sample grid/bounds, patch set_all, and split_bottom publish cover
    const home = path.join(root, 'home');
    const service = await startService({ home, port: 0, pollMs: 50 });
    try {
      const token = service.workspace.addHost('test-agent');
      let rpcId = 0;
      const callTool = async (name, args) => {
        const res = await fetch(service.url + '/mcp', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } })
        });
        assert.equal(res.status, 200);
        const out = (await res.json()).result;
        assert.equal(out.isError, undefined, JSON.stringify(out));
        return out.structuredContent;
      };

      const projectDir = path.join(root, 'proj-split');
      const created = await callTool('manage_project', {
        action: 'create',
        title: '分屏科普测试',
        path: projectDir,
        mode: 'edit',
        specialty: 'oral'
      });
      const projectId = created.projectId;

      const testVid = path.join(projectDir, 'take1.mp4');
      const testImgInRoot = path.join(projectDir, 'dual_coin.png');
      fs.copyFileSync(dualImg, testImgInRoot);
      await run('ffmpeg', [
        '-hide_banner', '-v', 'error', '-y',
        '-f', 'lavfi', '-i', 'color=c=0x223344:s=360x640:d=2:r=24',
        '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=2',
        '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
        testVid
      ], { step: 'test_video' });

      const imported = await callTool('compose_episode', {
        projectId,
        episode: 1,
        action: 'edit',
        revision: 0,
        cutPlan: { op: 'import', sources: [testVid, testImgInRoot] }
      });
      const vidAsset = imported.assets.find(a => a.kind === 'video');
      const imgAsset = imported.assets.find(a => a.kind === 'image');

      // Video sample with grid:true
      const vidSample = await callTool('compose_episode', {
        projectId,
        episode: 1,
        action: 'edit',
        cutPlan: { op: 'sample', id: vidAsset.id, times: [0.5], grid: true, width: 360 }
      });
      assert.equal(vidSample.sample.grid, 10);
      assert.equal(vidSample.sample.frames.length, 1);
      assert.equal(fs.existsSync(vidSample.sample.frames[0].file), true);

      // Image sample with detectBounds + splitHalves + crop + grid
      const imgSample = await callTool('compose_episode', {
        projectId,
        episode: 1,
        action: 'edit',
        cutPlan: {
          op: 'sample',
          id: imgAsset.id,
          crop: { nx: 0, ny: 0, nw: 0.5, nh: 1 },
          grid: true,
          detectBounds: true,
          splitHalves: true
        }
      });
      assert.equal(imgSample.sample.grid, 10);
      assert.equal(imgSample.sample.bounds.left.w > 200, true);
      assert.equal(fs.existsSync(imgSample.sample.file), true);

      // Bulk set_all via MCP patch
      const patched = await callTool('compose_episode', {
        projectId,
        episode: 1,
        action: 'edit',
        revision: imported.revision,
        includeDetails: true,
        cutPlan: {
          op: 'patch',
          changes: [{ op: 'set_all', kind: 'video', shiftY: 0.21, volume: 1.8, captionPosition: 'bottom' }]
        }
      });
      assert.equal(patched.plan.clips[0].volume, 1.8);
      assert.deepEqual(patched.plan.clips[0].keyframes, [
        { t: 0, x: 0, y: 0.21, scale: 1 },
        { t: 1, x: 0, y: 0.21, scale: 1 }
      ]);
      assert.equal(patched.plan.captionStyle.position, 'bottom');

      // Publish pack with split_bottom cover & default empty badge
      const prepared = await callTool('compose_episode', {
        projectId,
        episode: 1,
        action: 'publish',
        publish: {
          mode: 'prepare',
          mediaId: vidAsset.id,
          platform: 'douyin',
          title: '分屏科普测试标题',
          body: '测试正文',
          coverStyle: 'split_bottom',
          coverTitle: '底部防遮脸封面',
          coverSubtitle: '安全区大字'
        }
      });
      assert.equal(prepared.pack.coverConfig.style, 'split_bottom');
      assert.equal(prepared.pack.coverConfig.placement, 'auto');
      assert.equal(prepared.pack.coverConfig.badge, '');
      assert.equal(fs.existsSync(prepared.pack.paths.cover), true);

      // Explicit coverBadge: "" suppresses badge even on bold_hook
      const preparedNoBadge = await callTool('compose_episode', {
        projectId,
        episode: 1,
        action: 'publish',
        publish: {
          mode: 'prepare',
          mediaId: vidAsset.id,
          platform: 'douyin',
          title: '无角标测试',
          body: '测试正文',
          coverStyle: 'bold_hook',
          coverPlacement: 'bottom',
          coverBadge: '',
          replacePackId: prepared.pack.id
        }
      });
      assert.equal(preparedNoBadge.pack.coverConfig.badge, '');
      assert.equal(preparedNoBadge.pack.coverConfig.placement, 'bottom');
    } finally {
      await service.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
