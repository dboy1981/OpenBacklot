import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { planOralCut } from '../packages/production/oral-cut.js';
import {
  BUILTIN_BLUEPRINTS,
  draftBlueprintFromReference,
  parseBlueprintMarkdown,
  serializeBlueprintMarkdown
} from '../packages/production/blueprint.js';
import { renderWebMotion, findChrome } from '../packages/media/web-motion.js';
import { run, probe, frameAt } from '../packages/media/tools.js';

const hasChrome = Boolean(findChrome());

async function makeClip(file, { duration = 3, color = '0x1e293b', freq = 440, size = '320x180' } = {}) {
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:r=30:d=${duration}`,
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=48000:duration=${duration}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ac', '2', '-ar', '48000',
    file
  ]);
}

async function makeImage(file, { color = '0x2563eb', size = '320x200' } = {}) {
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=0.1`,
    '-frames:v', '1',
    file
  ]);
}

async function waitForEditDone(uc, projectId, caller, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await uc.composeEpisode({ action: 'edit', projectId, cutPlan: { op: 'read', brief: true } }, caller);
    if (!res.job || res.job.state !== 'running') return res;
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('等待纯剪辑任务超时');
}

async function waitForOralDone(uc, { projectId, episode, sessionId }, caller, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await uc.composeEpisode({ action: 'oral_cut', projectId, episode, sessionId, wait: 1, oral: { mode: 'status' } }, caller);
    if (res.state !== 'running') return res;
  }
  throw new Error('等待口播任务超时');
}

test('Phase 1：planOralCut 投影逐词时间、标记强调词、估算无逐词字幕并校验弹卡重叠', () => {
  const withWords = planOralCut({
    sources: [{
      id: 'v1',
      duration: 6,
      segments: [
        { start: 0.2, end: 1.8, text: '你好 OpenBacklot' },
        { start: 3.6, end: 5.5, text: '三倍提速完成剪辑' }
      ],
      silences: [[1.8, 3.6]],
      words: [
        { start: 0.2, end: 0.9, text: '你好' },
        { start: 0.9, end: 1.8, text: 'OpenBacklot' },
        { start: 3.6, end: 4.5, text: '三倍提速' },
        { start: 4.5, end: 5.5, text: '完成剪辑' }
      ]
    }],
    images: [{ id: 'i1', label: '提速' }],
    overlays: [{ imageId: 'i1', sourceId: 'v1', start: 3.6, end: 5.4 }],
    captionStyle: { preset: 'neon_highlight', emphasisWords: ['OpenBacklot', '三倍提速'] },
    callouts: [{ sourceId: 'v1', start: 3.8, end: 5.0, kind: 'stat', title: '3x 提速', body: '本地逐帧渲染' }]
  });

  assert.equal(withWords.captionWordsEstimated, false);
  assert.equal(withWords.captionStyle.preset, 'neon_highlight');
  assert.equal(withWords.captionWords.length, 4);
  assert.ok(withWords.captionWords.some(w => w.text === 'OpenBacklot' && w.emphasis === true));
  assert.ok(withWords.captionWords.some(w => w.text === '三倍提速' && w.emphasis === true));
  assert.equal(withWords.callouts.length, 1);
  assert.ok(withWords.callouts[0].start < withWords.callouts[0].end);
  assert.ok(withWords.flags.some(f => f.reason.includes('弹卡与全屏配图时间重叠')));

  const estimated = planOralCut({
    sources: [{
      id: 'v1',
      duration: 4,
      segments: [{ start: 0.2, end: 3.4, text: '没有逐词数据时按句自动估算' }]
    }],
    captionStyle: { preset: 'box_pop' }
  });
  assert.equal(estimated.captionWordsEstimated, true);
  assert.ok(estimated.captionWords.length > 3);
  assert.ok(estimated.captionWords.every(w => w.estimated === true));
});

test('Phase 1：口播精剪与纯剪辑项目端到端渲染荧光逐词字幕与要点弹卡', { skip: !hasChrome }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-phase1-'));
  const home = path.join(root, 'home');
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const ws = openWorkspace(home);
  const uc = createUseCases(ws);
  t.after(() => uc.close());
  const host = { kind: 'host', actor: 'agent:test', canApprove: false };

  // 1) Talking-head oral_cut with neon_highlight + callout
  const oralProj = uc.createProject({ title: '口播荧光字幕测试', path: path.join(projects, 'oral') }, host);
  const srcClip = path.join(oralProj.path, 'oral-src.mp4');
  await makeClip(srcClip, { duration: 2.4, color: '0x0f172a', size: '360x640' });

  const analyzed = await uc.composeEpisode({
    action: 'oral_cut',
    projectId: oralProj.projectId,
    episode: 1,
    wait: 10,
    oral: {
      mode: 'analyze',
      asr: false,
      sources: [{
        path: srcClip,
        segments: [
          { start: 0.1, end: 1.2, text: '荧光逐词字幕测试' },
          { start: 1.2, end: 2.3, text: '右上角弹出数据卡' }
        ]
      }],
      captionStyle: { preset: 'neon_highlight', emphasisWords: ['荧光'] },
      callouts: [{ sourceId: 'v1', start: 0.3, end: 2.0, kind: 'stat', title: '3x 提速', body: '零外包本机出片' }]
    }
  }, host);
  const ready = analyzed.state === 'running'
    ? await waitForOralDone(uc, { projectId: oralProj.projectId, episode: 1, sessionId: analyzed.sessionId }, host)
    : analyzed;
  assert.equal(ready.state, 'ready');
  assert.equal(ready.captionStyle.preset, 'neon_highlight');
  assert.equal(ready.callouts, 1);

  const renderedOral = await uc.composeEpisode({
    action: 'oral_cut',
    projectId: oralProj.projectId,
    episode: 1,
    sessionId: ready.sessionId,
    revision: ready.revision,
    mode: 'preview',
    wait: 15,
    oral: { mode: 'render' }
  }, host);
  const oralFinal = renderedOral.state === 'running'
    ? await waitForOralDone(uc, { projectId: oralProj.projectId, episode: 1, sessionId: ready.sessionId }, host)
    : renderedOral;
  assert.equal(oralFinal.state, 'ready', oralFinal.error?.message);
  assert.ok(oralFinal.output?.file && fs.existsSync(oralFinal.output.file));
  assert.ok(oralFinal.output?.srt && fs.existsSync(oralFinal.output.srt));
  const oralProbe = await probe(oralFinal.output.file);
  assert.ok(oralProbe.video && oralProbe.audio);
  assert.ok(Math.abs(oralProbe.duration - ready.duration) < 0.15);

  // 2) Pure-edit project with box_pop captionStyle + callouts
  const editProj = uc.createProject({ title: '纯剪荧光字幕测试', mode: 'edit', path: path.join(projects, 'edit') }, host);
  const editClip = path.join(editProj.path, 'edit-src.mp4');
  const editSrt = path.join(editProj.path, 'edit-src.srt');
  await makeClip(editClip, { duration: 2.0, color: '0x1e1b4b', size: '360x640' });
  fs.writeFileSync(editSrt, '1\n00:00:00,100 --> 00:00:01,900\n纯剪项目也支持荧光字幕\n');

  let state = await uc.composeEpisode({
    action: 'edit',
    projectId: editProj.projectId,
    revision: 0,
    cutPlan: { op: 'import', sources: [editClip, editSrt] }
  }, host);
  const sub = state.assets.find(a => a.kind === 'subtitle');
  assert.ok(sub);

  state = await uc.composeEpisode({
    action: 'edit',
    projectId: editProj.projectId,
    revision: state.revision,
    cutPlan: {
      op: 'patch',
      changes: [{
        op: 'settings',
        subtitle: sub.id,
        captionStyle: { preset: 'box_pop', accentColor: '#22c55e', emphasisWords: ['荧光字幕'] },
        callouts: [{ start: 0.2, end: 1.8, kind: 'badge', title: '纯剪直出', anchor: 'top_right' }]
      }]
    }
  }, host);
  assert.equal(state.plan.captionStyle.preset, 'box_pop');
  assert.equal(state.plan.callouts.length, 1);

  await uc.composeEpisode({
    action: 'edit',
    projectId: editProj.projectId,
    revision: state.revision,
    mode: 'preview',
    cutPlan: { op: 'render' }
  }, host);
  const editDone = await waitForEditDone(uc, editProj.projectId, host);
  assert.equal(editDone.job.state, 'done', editDone.job.error);
  const outMp4 = path.join(editProj.path, editDone.outputs[0].file);
  const editProbe = await probe(outMp4);
  assert.ok(editProbe.video && editProbe.audio && editProbe.duration > 1.7);
});

test('Phase 2：逐帧 Web Motion（母版动画、custom_html 离线沙箱与 3 帧联看图、纯剪独立镜与透明叠层）', { skip: !hasChrome }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-phase2-'));
  const home = path.join(root, 'home');
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // 1) Verify deterministic frame progression + CSP/network sandbox blocking + 3-frame checkSheet
  const outCustom = path.join(root, 'custom.mp4');
  const checkSheet = path.join(root, 'sheet.png');
  const res = await renderWebMotion({
    spec: {
      template: 'custom_html',
      mode: 'preview',
      fps: 12,
      duration: 1.5,
      aspectRatio: 'landscape',
      engine: 'chrome',
      html: `<!doctype html><html><head><meta charset="utf-8"><style>
        html,body{margin:0;width:100%;height:100%;background:#0a1020;overflow:hidden}
        #box{position:absolute;top:40%;width:120px;height:120px;background:#38bdf8;border-radius:16px}
      </style></head><body>
        <div id="box"></div>
        <img src="https://example.invalid/blocked.png" alt="">
        <script>
          fetch('https://example.invalid/leak').catch(()=>{});
          window.__obRender = (t) => {
            document.getElementById('box').style.left = Math.round(40 + t * 280) + 'px';
          };
        </script>
      </body></html>`
    },
    output: outCustom,
    previewSheet: checkSheet
  });

  assert.equal(res.engine, 'chrome');
  assert.ok(fs.existsSync(outCustom));
  assert.ok(fs.existsSync(checkSheet) && fs.statSync(checkSheet).size > 500);
  // Extract two frames at different timestamps to prove real frame-by-frame motion (not a static screenshot).
  const f1 = path.join(root, 'f1.png');
  const f2 = path.join(root, 'f2.png');
  await frameAt(outCustom, 0.1, f1);
  await frameAt(outCustom, 1.2, f2);
  assert.notEqual(
    fs.readFileSync(f1).compare(fs.readFileSync(f2)),
    0,
    '不同时间点的帧像素必须变化，证明为真实逐帧渲染'
  );

  // 2) Pure-edit op=motion: standalone clip + transparent overlay composited onto video
  const ws = openWorkspace(home);
  const uc = createUseCases(ws);
  t.after(() => uc.close());
  const host = { kind: 'host', actor: 'agent:test', canApprove: false };
  const editProj = uc.createProject({ title: '纯剪代码动效测试', mode: 'edit', path: path.join(projects, 'edit2') }, host);
  const baseClip = path.join(editProj.path, 'base.mp4');
  const uiImg = path.join(editProj.path, 'ui.png');
  await makeClip(baseClip, { duration: 2.0, color: '0x0f172a', size: '640x360' });
  await makeImage(uiImg, { color: '0x3b82f6', size: '480x300' });

  let s = await uc.composeEpisode({
    action: 'edit',
    projectId: editProj.projectId,
    revision: 0,
    cutPlan: { op: 'import', sources: [baseClip, uiImg] }
  }, host);
  const imgAsset = s.assets.find(a => a.kind === 'image');

  // Add standalone feature_showcase clip referencing project image
  const addedClip = await uc.composeEpisode({
    action: 'edit',
    projectId: editProj.projectId,
    revision: s.revision,
    cutPlan: {
      op: 'motion',
      action: 'add',
      placement: 'clip',
      template: 'feature_showcase',
      theme: 'apple_light',
      title: '产品核心界面',
      assetId: imgAsset.id,
      duration: 1.5,
      mode: 'preview',
      to: 1
    }
  }, host);
  assert.equal(addedClip.motion.placement, 'clip');
  assert.equal(addedClip.motion.engine, 'chrome');
  assert.equal(addedClip.plan.clips.length, 3);

  // Add transparent lower_third_callout overlay on top of timeline
  const addedOverlay = await uc.composeEpisode({
    action: 'edit',
    projectId: editProj.projectId,
    revision: addedClip.revision,
    cutPlan: {
      op: 'motion',
      action: 'add',
      placement: 'overlay',
      template: 'lower_third_callout',
      theme: 'terminal_dark',
      title: '本地透明叠层',
      subtitle: '不破坏实拍原片',
      start: 0.3,
      end: 1.8,
      mode: 'preview'
    }
  }, host);
  assert.equal(addedOverlay.motion.placement, 'overlay');
  assert.equal(addedOverlay.plan.motionOverlays.length, 1);

  await uc.composeEpisode({
    action: 'edit',
    projectId: editProj.projectId,
    revision: addedOverlay.revision,
    mode: 'preview',
    cutPlan: { op: 'render' }
  }, host);
  const done = await waitForEditDone(uc, editProj.projectId, host);
  assert.equal(done.job.state, 'done', done.job.error);
  const renderedInfo = await probe(path.join(editProj.path, done.outputs[0].file));
  assert.ok(renderedInfo.video && renderedInfo.duration > 3.0);
});

test('Phase 3：Blueprint.md 往返序列化、参考片拆解入库、跨作品复用与纯剪/短剧一键套用', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-phase3-'));
  const home = path.join(root, 'home');
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // 1) Built-in blueprints round-trip cleanly
  assert.ok(BUILTIN_BLUEPRINTS.length >= 5);
  for (const bp of BUILTIN_BLUEPRINTS) {
    const md = serializeBlueprintMarkdown(bp);
    const parsed = parseBlueprintMarkdown(md);
    assert.deepEqual(parsed.shots, bp.shots);
    assert.equal(parsed.id, bp.id);
    assert.equal(parsed.captionPreset, bp.captionPreset);
  }
  assert.throws(() => parseBlueprintMarkdown('# 缺少 frontmatter'), /Frontmatter/);

  const ws = openWorkspace(home);
  const uc = createUseCases(ws);
  t.after(() => uc.close());
  const host = { kind: 'host', actor: 'agent:test', canApprove: false };

  // 2) Reference film -> blueprint draft -> save to global library -> read in another project
  const projA = uc.createProject({ title: '参考片拆解作品', mode: 'edit', path: path.join(projects, 'projA') }, host);
  const refVideo = path.join(projA.path, 'ref-sample.mp4');
  await makeClip(refVideo, { duration: 3.0, color: '0x334155', size: '320x180' });

  const refRes = await uc.composeEpisode({
    action: 'edit',
    projectId: projA.projectId,
    cutPlan: { op: 'reference', path: refVideo }
  }, host);
  assert.ok(refRes.reference?.id);

  const draftRes = await uc.composeEpisode({
    action: 'edit',
    projectId: projA.projectId,
    cutPlan: {
      op: 'blueprint',
      action: 'from_reference',
      referenceId: refRes.reference.id,
      id: 'my_custom_launch',
      name: '我的产品发布节奏',
      category: 'launch',
      save: true,
      scope: 'library'
    }
  }, host);
  assert.equal(draftRes.blueprint.id, 'my_custom_launch');
  assert.ok(draftRes.saved?.scope === 'library');
  assert.ok(draftRes.markdown.includes('schema: openbacklot.blueprint/v1'));

  // Reference file must still be blocked from being imported as material
  await assert.rejects(
    () => uc.composeEpisode({ action: 'edit', projectId: projA.projectId, revision: 0, cutPlan: { op: 'import', sources: [refVideo] } }, host),
    /参考片/
  );

  // 3) Read saved library blueprint from a brand-new pure-edit project and apply it
  const projB = uc.createProject({ title: '套用蓝图纯剪作品', mode: 'edit', path: path.join(projects, 'projB') }, host);
  const listRes = await uc.composeEpisode({
    action: 'edit',
    projectId: projB.projectId,
    cutPlan: { op: 'blueprint', action: 'list', category: 'launch' }
  }, host);
  assert.ok(listRes.blueprints.some(b => b.id === 'my_custom_launch' && b.scope === 'library'));
  assert.ok(listRes.blueprints.some(b => b.id === 'builtin:product-launch-30s' && b.scope === 'builtin'));

  const ownClip = path.join(projB.path, 'own-footage.mp4');
  await makeClip(ownClip, { duration: 5.0, color: '0x0f766e', size: '320x180' });
  const imp = await uc.composeEpisode({
    action: 'edit',
    projectId: projB.projectId,
    revision: 0,
    cutPlan: { op: 'import', sources: [ownClip] }
  }, host);
  const clipAssetId = imp.assets.find(a => a.kind === 'video').id;

  const appliedEdit = await uc.composeEpisode({
    action: 'edit',
    projectId: projB.projectId,
    revision: imp.revision,
    cutPlan: {
      op: 'blueprint',
      action: 'apply',
      id: 'builtin:qa-split-45s',
      engine: 'builtin',
      bindings: {
        qa_question: { title: 'OB 支持蓝图复刻吗？', subtitle: '支持，已本地落地' },
        clip_answer_1: clipAssetId
      }
    }
  }, host);
  assert.equal(appliedEdit.applied, true);
  assert.equal(appliedEdit.clipCount, 4);
  assert.equal(appliedEdit.captionPreset, 'box_pop');
  assert.equal(appliedEdit.unboundSlots.length, 1);
  assert.equal(appliedEdit.unboundSlots[0].slot, 'clip_answer_2');

  // Verify single-step undo rolls back the entire blueprint application
  const undone = await uc.composeEpisode({
    action: 'edit',
    projectId: projB.projectId,
    revision: appliedEdit.revision,
    cutPlan: { op: 'undo' }
  }, host);
  assert.equal(undone.plan.clips.length, 1);

  // 4) Apply blueprint to a drama project -> snapshot + storyboardConstraints + oralPreset
  const dramaProj = uc.createProject({ title: '套用蓝图短剧作品', path: path.join(projects, 'drama') }, host);
  const appliedDrama = await uc.composeEpisode({
    action: 'edit',
    projectId: dramaProj.projectId,
    cutPlan: { op: 'blueprint', action: 'apply', id: 'builtin:drama-trailer-45s' }
  }, host);
  assert.equal(appliedDrama.applied, true);
  assert.ok(fs.existsSync(path.join(dramaProj.path, appliedDrama.snapshot)));
  assert.equal(appliedDrama.storyboardConstraints.shots.length, 8);
});

test('工作台 UI：包装/动效/蓝图面板模块无行内 style 且静态路由可读', async t => {
  const { startService } = await import('../apps/service/server.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-wb-ui-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // CSP compliance: edit-motion-panel.js must not set inline style attributes
  const panelSrc = fs.readFileSync(new URL('../apps/workbench/edit-motion-panel.js', import.meta.url), 'utf8');
  assert.doesNotMatch(panelSrc, /\bstyle\s*:/, '工作台模块不得使用行内 style 属性（CSP 约束）');

  const srv = await startService({ home: path.join(root, 'home'), port: 0, pollMs: 50 });
  t.after(() => srv.close());
  for (const assetPath of ['/edit-motion-panel.js', '/caption-motion.js', '/style.css']) {
    const res = await fetch(`${srv.url}${assetPath}`);
    assert.equal(res.status, 200, `${assetPath} 应返回 200`);
    const body = await res.text();
    assert.ok(body.length > 200);
  }
});

test('蓝图按绝对切点向下对齐毫秒，合并过短段且长镜拆分后总时长不变',()=>{
  const draft = record => parseBlueprintMarkdown(draftBlueprintFromReference({id:'demo',record}).markdown);
  const bp=draft({duration:4,cuts:[.3,1.067733,1.32,2.135466,3.2032,3.79]});
  assert.deepEqual(bp.shots.map(s=>s.duration),[1.067,1.068,1.068,.797]);
  const long=draft({duration:125,cuts:[1,2]});
  assert.ok(long.shots.every(s=>s.duration<=60));
  assert.equal(long.shots.reduce((sum,s)=>sum+s.duration,0),125);
});
