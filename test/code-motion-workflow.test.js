import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';
import { findChrome } from '../packages/media/web-motion.js';
import { run } from '../packages/media/tools.js';

const hasChrome = Boolean(findChrome());

async function makeImage(out, { color = '0x1e293b', size = '320x240' } = {}) {
  await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=0.1`,
    '-frames:v', '1', out
  ]);
}

async function makeClip(out, { duration = 2.0, color = '0x080c14', size = '640x360' } = {}) {
  await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:r=24:d=${duration}`,
    '-f', 'lavfi', '-i', `anullsrc=r=44100:cl=stereo:d=${duration}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', out
  ]);
}

async function frameAt(video, sec, out) {
  await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-y',
    '-ss', String(sec), '-i', video, '-frames:v', '1', out
  ]);
}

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
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, headers: r.headers, data };
  };
  return { svc, host, web };
}

test('代码动效闭环 1 & 4：多图注入、源码持久化与 basedOnMediaId 微调、5 帧联看图及运行时/溢出/静态诊断', { skip: !hasChrome }, async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-cm-src-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(() => svc.close());
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  const created = await agent('manage_project', { action: 'create', path: path.join(dir, 'work'), title: '源码持久化测试' });
  const pid = created.projectId;
  const approve = async id => assert.equal((await web(`/projects/${pid}/revisions/${id}/approve`, { operationId: 'ok-' + id })).status, 200);

  for (const [kind, extra] of [['outline', {}], ['assets', {}], ['episode', { episode: 1 }]]) {
    const ex = writingGuide(kind).example;
    const r = await agent('save_content', { projectId: pid, kind, ...extra, ...(kind === 'episode' ? { text: ex.script } : { value: ex }), expectedBase: null, operationId: kind });
    assert.ok(r.id, JSON.stringify(r));
    await approve(r.id);
  }
  const sbEx = writingGuide('storyboard').example;
  const boardRes = await agent('save_content', {
    projectId: pid,
    kind: 'storyboard',
    episode: 1,
    value: {
      shots: [
        { ...sbEx.shots[0], seq: 1, duration: 2, code_template: 'motion', action: '手机弹出神秘短信', line: '' }
      ]
    },
    expectedBase: null,
    operationId: 'sb'
  });
  assert.ok(boardRes.id, JSON.stringify(boardRes));
  await approve(boardRes.id);

  // Attach two project images to inject via assets map
  const img1Path = path.join(dir, 'work', 'img1.png');
  const img2Path = path.join(dir, 'work', 'img2.png');
  await makeImage(img1Path, { color: '0x1d4ed8', size: '320x240' });
  await makeImage(img2Path, { color: '0xf59e0b', size: '320x240' });
  const mImg1 = await agent('attach_media', { projectId: pid, episode: 1, shot: 1, use: 'first_frame', path: img1Path, operationId: 'img-1' });
  const mImg2 = await agent('attach_media', { projectId: pid, episode: 1, shot: 1, use: 'last_frame', path: img2Path, operationId: 'img-2' });
  assert.ok(mImg1.media?.id && mImg2.media?.id);

  // 1) Render preview with intentional console.error + horizontal overflow + multi-image assets
  const brokenHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:100%;height:100%;background:#0a1020}
    #wide{position:absolute;left:0;top:40px;width:2400px;height:80px;background:#38bdf8}
    #a,#b{position:absolute;width:120px;height:120px;object-fit:cover}
  </style></head><body>
    <div id="wide"></div>
    <img id="a"><img id="b">
    <script>
      console.error('TEST_RUNTIME_ERR');
      document.getElementById('a').src = window.__obAssets.bg || '';
      document.getElementById('b').src = window.__obAssets.card || '';
      window.__obRender = (t) => {
        document.getElementById('b').style.left = Math.round(40 + t * 200) + 'px';
      };
    </script>
  </body></html>`;

  const v1 = await agent('attach_media', {
    projectId: pid,
    episode: 1,
    shot: 1,
    use: 'video',
    webMotion: {
      template: 'custom_html',
      mode: 'preview',
      fps: 12,
      duration: 1.5,
      aspectRatio: 'landscape',
      assets: { bg: mImg1.media.id, card: mImg2.media.id },
      html: brokenHtml
    },
    operationId: 'wm-v1'
  });
  assert.ok(v1.media?.id, JSON.stringify(v1));
  assert.equal(v1.checkSheetFrames, 5, '默认应输出 5 帧联看图');
  assert.ok(fs.existsSync(v1.checkSheet));
  assert.ok(v1.diagnostics?.runtimeErrors?.some(e => e.includes('TEST_RUNTIME_ERR')), JSON.stringify(v1.diagnostics));
  assert.ok(v1.diagnostics?.overflowFrames?.length > 0, JSON.stringify(v1.diagnostics));
  assert.ok(v1.sourceRef?.startsWith('.openbacklot/motion-sources/'));

  // 2) Read persisted source back via get_media(includeMotionSource=true)
  const shotRead = await agent('get_media', {
    projectId: pid,
    scope: 'shot',
    episode: 1,
    shot: 1,
    includeMotionSource: true
  });
  assert.equal(shotRead.webMotionSource?.mediaId, v1.media.id);
  assert.equal(shotRead.webMotionSource?.html, brokenHtml);
  assert.deepEqual(shotRead.webMotionSource?.spec?.assets, { bg: mImg1.media.id, card: mImg2.media.id, primary: mImg1.media.id });

  // 3) Re-render using basedOnMediaId (only patching html + mode=final, inheriting assets & duration)
  const fixedHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:100%;height:100%;background:#0a1020;overflow:hidden}
    #a,#b{position:absolute;top:60px;width:140px;height:140px;object-fit:cover;border-radius:12px}
    #a{left:30px}
  </style></head><body>
    <img id="a"><img id="b">
    <script>
      document.getElementById('a').src = window.__obAssets.bg || '';
      document.getElementById('b').src = window.__obAssets.card || '';
      window.__obRender = (t) => {
        document.getElementById('b').style.left = Math.round(200 + t * 180) + 'px';
      };
    </script>
  </body></html>`;

  const v2 = await agent('attach_media', {
    projectId: pid,
    episode: 1,
    shot: 1,
    use: 'video',
    webMotion: {
      basedOnMediaId: v1.media.id,
      html: fixedHtml,
      mode: 'final',
      fps: 12
    },
    operationId: 'wm-v2'
  });
  assert.ok(v2.media?.id && v2.media.id !== v1.media.id);
  assert.equal(v2.basedOnMediaId, v1.media.id);
  assert.equal(v2.mode, 'final');
  assert.ok(!v2.diagnostics?.runtimeErrors?.length, JSON.stringify(v2.diagnostics));
  assert.ok(!v2.diagnostics?.overflowFrames?.length, JSON.stringify(v2.diagnostics));

  const shotReadV2 = await agent('get_media', {
    projectId: pid,
    scope: 'shot',
    episode: 1,
    shot: 1,
    includeMotionSource: true,
    motionMediaId: v2.media.id
  });
  assert.equal(shotReadV2.webMotionSource?.html, fixedHtml);
  assert.equal(shotReadV2.webMotionSource?.spec?.assets?.card, mImg2.media.id, 'basedOnMediaId 应继承原多图素材');

  // 4) Verify staticWarning when custom_html has no animation driver
  const vStatic = await agent('attach_media', {
    projectId: pid,
    episode: 1,
    shot: 1,
    use: 'video',
    webMotion: {
      template: 'custom_html',
      mode: 'preview',
      fps: 12,
      duration: 1.0,
      aspectRatio: 'landscape',
      html: '<!doctype html><html><body style="margin:0;background:#111;color:#fff">STATIC</body></html>'
    },
    operationId: 'wm-static'
  });
  assert.equal(vStatic.diagnostics?.staticWarning, true, JSON.stringify(vStatic.diagnostics));
});

test('代码动效闭环 2：分镜 code_template="motion" 自动走制作单 web_motion 路由且不占付费预算', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-cm-plan-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(() => svc.close());
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  const created = await agent('manage_project', { action: 'create', path: path.join(dir, 'work'), title: '制作单代码动效测试' });
  const pid = created.projectId;
  const approve = async id => assert.equal((await web(`/projects/${pid}/revisions/${id}/approve`, { operationId: 'ok-' + id })).status, 200);

  for (const [kind, extra] of [['outline', {}], ['assets', {}], ['episode', { episode: 1 }]]) {
    const ex = writingGuide(kind).example;
    const r = await agent('save_content', { projectId: pid, kind, ...extra, ...(kind === 'episode' ? { text: ex.script } : { value: ex }), expectedBase: null, operationId: kind });
    await approve(r.id);
  }
  const sbEx = writingGuide('storyboard').example;
  const boardRes = await agent('save_content', {
    projectId: pid,
    kind: 'storyboard',
    episode: 1,
    value: {
      shots: [
        { ...sbEx.shots[0], seq: 1, duration: 2, code_template: 'motion', action: '手机亮屏显示倒计时', line: '', speaker: '' },
        { ...sbEx.shots[0], seq: 2, duration: 3, code_template: '', action: '女主抬头望向门外', line: '', speaker: '' }
      ]
    },
    expectedBase: null,
    operationId: 'sb'
  });
  await approve(boardRes.id);

  // Enable firstFrame to prove motion shot still skips first_frame generation!
  await web(`/projects/${pid}/settings`, { shotOptions: { firstFrame: true } });

  // 1) Propose delivery plan: 2 total shots, 1 motion + 1 paid -> maxInitial should default to 1, estimate.localMotionShots=1, videoCallsMin=1
  const proposed = await agent('production_plan', {
    projectId: pid,
    action: 'propose',
    template: 'delivery',
    episode: 1,
    includeDetails: true
  });
  assert.ok(proposed.plan?.id, JSON.stringify(proposed));
  assert.equal(proposed.plan.spec.maxInitial, 1, '默认首拍额度应排除 code_template=motion 的免费本机镜头');
  assert.equal(proposed.estimate?.localMotionShots, 1);
  assert.equal(proposed.estimate?.videoCallsMin, 1);

  // Start the delivery plan even with maxInitial=0 to verify Shot 1 (motion) is NOT blocked by paid budget or missing cloud video route!
  const started = await web(`/projects/${pid}/plans/${proposed.plan.id}/control`, { action: 'start', maxInitial: 0, maxRetakes: 0 });
  assert.equal(started.status, 200, JSON.stringify(started.data));

  const status1 = await agent('production_plan', { projectId: pid, action: 'status', planId: proposed.plan.id, includeDetails: true });
  assert.equal(status1.next?.action, 'web_motion', JSON.stringify(status1.next));
  assert.equal(status1.next?.seq, 1);
  assert.equal(status1.next?.tool, 'attach_media');

  // Attach built-in webMotion video for Shot 1 with planId -> advances Shot 1 to review
  const attached = await agent('attach_media', {
    projectId: pid,
    planId: proposed.plan.id,
    episode: 1,
    shot: 1,
    use: 'video',
    webMotion: { template: 'countdown', startSeconds: 2, duration: 2, engine: 'builtin' },
    operationId: 'plan-wm-1'
  });
  assert.ok(attached.media?.id, JSON.stringify(attached));

  const status2 = await agent('production_plan', { projectId: pid, action: 'status', planId: proposed.plan.id, includeDetails: true });
  assert.equal(status2.next?.action, 'review', JSON.stringify(status2.next));
  assert.equal(status2.next?.mediaId, attached.media.id);

  // 2) Also verify shots template routes motion shot without paid quota
  const shotsPlan = await agent('production_plan', {
    projectId: pid,
    action: 'propose',
    template: 'shots',
    episode: 1,
    fromSeq: 1,
    throughSeq: 1,
    maxInitial: 0,
    maxRetakes: 0,
    includeDetails: true
  });
  assert.equal(shotsPlan.estimate?.localMotionShots, 1);
  assert.equal(shotsPlan.estimate?.videoCallsMin, 0);
});

test('代码动效闭环 3：短剧单镜透明动效叠层 (motion_overlay) 与纯剪局部更新合并', { skip: !hasChrome }, async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-cm-ovl-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(() => svc.close());
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  const created = await agent('manage_project', { action: 'create', path: path.join(dir, 'work'), title: '短剧透明叠层测试' });
  const pid = created.projectId;
  const approve = async id => assert.equal((await web(`/projects/${pid}/revisions/${id}/approve`, { operationId: 'ok-' + id })).status, 200);

  for (const [kind, extra] of [['outline', {}], ['assets', {}], ['episode', { episode: 1 }]]) {
    const ex = writingGuide(kind).example;
    const r = await agent('save_content', { projectId: pid, kind, ...extra, ...(kind === 'episode' ? { text: ex.script } : { value: ex }), expectedBase: null, operationId: kind });
    await approve(r.id);
  }
  const sbEx = writingGuide('storyboard').example;
  const boardRes = await agent('save_content', {
    projectId: pid,
    kind: 'storyboard',
    episode: 1,
    value: {
      shots: [
        { ...sbEx.shots[0], seq: 1, duration: 2.2, action: '暗色夜景镜头', line: '', speaker: '' }
      ]
    },
    expectedBase: null,
    operationId: 'sb'
  });
  await approve(boardRes.id);

  // Attach dark base video for Shot 1
  const baseVid = path.join(dir, 'work', 'base.mp4');
  await makeClip(baseVid, { duration: 2.2, color: '0x080c14', size: '640x360' });
  const mVid = await agent('attach_media', { projectId: pid, episode: 1, shot: 1, use: 'video', path: baseVid, operationId: 'vid-1' });
  assert.ok(mVid.media?.id);
  await web(`/projects/${pid}/media/${mVid.media.id}/decide`, { verdict: 'approve', expectedCurrent: null, operationId: 'acc-vid-1' });

  // Attach transparent motion_overlay starting at 0.5s for 1.0s (bright cyan block on transparent bg)
  const ovHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden}
    #hud{position:absolute;left:15%;top:30%;width:70%;height:40%;background:#00f5ff;border-radius:18px}
  </style></head><body><div id="hud"></div><script>
    window.__obRender = (t) => {
      document.getElementById('hud').style.transform = 'translateX(' + Math.round(t * 20) + 'px)';
    };
  </script></body></html>`;

  const ovRes = await agent('attach_media', {
    projectId: pid,
    episode: 1,
    shot: 1,
    use: 'motion_overlay',
    webMotion: {
      template: 'custom_html',
      start: 0.5,
      duration: 1.0,
      mode: 'preview',
      fps: 12,
      aspectRatio: 'landscape',
      html: ovHtml
    },
    operationId: 'ov-1'
  });
  assert.ok(ovRes.media?.id, JSON.stringify(ovRes));
  assert.equal(ovRes.motionOverlay, true);
  assert.match(ovRes.media.file, /动效层\/overlay-v001\.mov$/);

  // Verify get_media(scope="shot") exposes motion_overlay slot
  const shotView = await agent('get_media', { projectId: pid, scope: 'shot', episode: 1, shot: 1, includeMotionSource: true, motionMediaId: ovRes.media.id });
  assert.ok(shotView.uses?.motion_overlay, 'get_media 应展示已挂载的 motion_overlay 槽位');
  assert.equal(shotView.webMotionSource?.use, 'motion_overlay');
  assert.equal(shotView.webMotionSource?.html, ovHtml);

  // Approve overlay and compose final cut
  await web(`/projects/${pid}/media/${ovRes.media.id}/decide`, { verdict: 'approve', expectedCurrent: null, operationId: 'acc-ov-1' });
  const comp = await web(`/projects/${pid}/delivery/1`, { mode: 'final' });
  assert.equal(comp.status, 200, JSON.stringify(comp.data));
  let finalMedia = comp.data.media;
  for (let i = 0; i < 40 && !finalMedia; i++) {
    await new Promise(r => setTimeout(r, 150));
    const d = await web(`/projects/${pid}/delivery/1`);
    finalMedia = d.data.slots?.final?.versions?.at(-1);
  }
  assert.ok(finalMedia, '带透明动效叠层的成片应完成合成');
  const finalFile = path.join(dir, 'work', finalMedia.file);
  const fBefore = path.join(dir, 'before.png');
  const fDuring = path.join(dir, 'during.png');
  const fAfter = path.join(dir, 'after.png');
  await frameAt(finalFile, 0.15, fBefore);
  await frameAt(finalFile, 0.9, fDuring);
  await frameAt(finalFile, 1.85, fAfter);
  assert.notEqual(fs.readFileSync(fBefore).compare(fs.readFileSync(fDuring)), 0, '叠层生效时段画面应发生明显变化');
  assert.notEqual(fs.readFileSync(fDuring).compare(fs.readFileSync(fAfter)), 0, '叠层结束后应通过 eof_action=pass 恢复底片');

  // Verify pure-edit partial update merging + multi-asset array
  const ws = openWorkspace(path.join(dir, 'home-edit'));
  const uc = createUseCases(ws);
  t.after(() => uc.close());
  const caller = { kind: 'host', actor: 'agent:test', canApprove: false };
  const editProj = uc.createProject({ title: '纯剪多图局部更新测试', mode: 'edit', path: path.join(dir, 'edit-work') }, caller);
  const eClip = path.join(editProj.path, 'base.mp4');
  const eImg1 = path.join(editProj.path, 'a.png');
  const eImg2 = path.join(editProj.path, 'b.png');
  await makeClip(eClip, { duration: 2.0 });
  await makeImage(eImg1, { color: '0x2563eb' });
  await makeImage(eImg2, { color: '0x10b981' });
  const imp = await uc.composeEpisode({ action: 'edit', projectId: editProj.projectId, revision: 0, cutPlan: { op: 'import', sources: [eClip, eImg1, eImg2] } }, caller);
  const imgs = imp.assets.filter(a => a.kind === 'image');
  assert.equal(imgs.length, 2);

  const added = await uc.composeEpisode({
    action: 'edit',
    projectId: editProj.projectId,
    revision: imp.revision,
    cutPlan: {
      op: 'motion',
      action: 'add',
      placement: 'overlay',
      template: 'lower_third_callout',
      title: '初始标题',
      subtitle: '保留副标题',
      assets: [imgs[0].id, imgs[1].id],
      start: 0.2,
      end: 1.5,
      mode: 'preview'
    }
  }, caller);
  const ovId = added.motion.overlay.id;
  assert.equal(added.motion.overlay.spec.assets.img2, imgs[1].id);

  // Update only title -> subtitle, assets, start/end should be preserved
  const updated = await uc.composeEpisode({
    action: 'edit',
    projectId: editProj.projectId,
    revision: added.revision,
    cutPlan: {
      op: 'motion',
      action: 'update',
      placement: 'overlay',
      id: ovId,
      title: '微调后的标题'
    }
  }, caller);
  assert.equal(updated.motion.overlay.spec.title, '微调后的标题');
  assert.equal(updated.motion.overlay.spec.subtitle, '保留副标题');
  assert.equal(updated.motion.overlay.spec.assets.img2, imgs[1].id);
  assert.equal(updated.motion.overlay.start, 0.2);
});
