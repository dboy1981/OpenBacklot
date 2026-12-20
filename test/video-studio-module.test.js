import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { run, locate } from '../packages/media/tools.js';
import { writingGuide } from '../packages/production/guides.js';

async function boot(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-studio-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => {
    await svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const token = svc.workspace.addHost('codex');
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const agent = async (name, args) => {
    const r = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await r.json();
    return JSON.parse(body.result.content[0].text);
  };
  const web = async (urlPath, body) => {
    const r = await fetch(svc.url + '/api' + urlPath, {
      method: body !== undefined ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  return { dir, svc, agent, web };
}

test('视频 Studio 独立模块静态文件与前端路由/解耦边界', async t => {
  const { svc } = await boot(t);
  for (const asset of [
    '/motion-composer.js', '/motion-preview.js', '/packages/media/web-motion-templates.js',
    '/packages/media/brand-motion.js', '/packages/media/knowledge-stage.js',
    '/studio-view.js', '/studio-drama.js', '/studio-timeline.js', '/studio-panels.js', '/edit-project.js',
    '/delivery-view.js', '/media-panel.js', '/app.js', '/dom.js'
  ]) {
    const r = await fetch(svc.url + asset);
    assert.equal(r.status, 200, `${asset} should be served`);
    assert.match(r.headers.get('content-type'), /^(text|application)\/javascript\b/i, asset);
    const text = await r.text();
    assert.ok(text.length > 100, `${asset} should be non-empty`);
  }

  const domSrc = fs.readFileSync(path.resolve('apps/workbench/dom.js'), 'utf8');
  assert.match(domSrc, /parts\[0\] === 'studio'/);
  assert.match(domSrc, /parts\[1\] === 'drama'/);

  const appSrc = fs.readFileSync(path.resolve('apps/workbench/app.js'), 'utf8');
  assert.match(appSrc, /import \{ studioView \} from '\.\/studio-view\.js'/);
  assert.match(appSrc, /dramaData = data\.filter\(p => p\.mode !== 'edit'\)/);
  assert.match(appSrc, /#\/studio\/drama\//);
  assert.doesNotMatch(appSrc, /openStageEditorDialog/);

  const mediaPanelSrc = fs.readFileSync(path.resolve('apps/workbench/media-panel.js'), 'utf8');
  assert.match(mediaPanelSrc, /#\/studio\/drama\//);
  assert.doesNotMatch(mediaPanelSrc, /openStageEditorDialog/);

  const delivSrc = fs.readFileSync(path.resolve('apps/workbench/delivery-view.js'), 'utf8');
  assert.match(delivSrc, /#\/studio\/drama\//);
  assert.match(delivSrc, /在视频 Studio 编辑/);
  assert.doesNotMatch(delivSrc, /openEpisodeTimeline/);
  assert.doesNotMatch(delivSrc, /scorePanel/);
  assert.doesNotMatch(delivSrc, /AI 自动粗剪/);
  assert.doesNotMatch(delivSrc, /编辑字幕…/);

  const studioDramaSrc = fs.readFileSync(path.resolve('apps/workbench/studio-drama.js'), 'utf8');
  assert.match(studioDramaSrc, /scorePanel/);
  assert.match(studioDramaSrc, /embedInto:\s*hostEl/);
  assert.match(studioDramaSrc, /vs-mode-seg/);
  assert.match(studioDramaSrc, /vs-embed-host/);
  assert.match(studioDramaSrc, /AI 自动粗剪/);
  assert.match(studioDramaSrc, /保存字幕并无损重封/);

  const stageEditorSrc = fs.readFileSync(path.resolve('apps/workbench/stage-editor.js'), 'utf8');
  assert.match(stageEditorSrc, /embedInto = null/);
  assert.match(stageEditorSrc, /is-embedded/);
});

test('视频 Studio 支持渲染并插入 HTML 动效片段且支持撤销', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const { dir, svc, agent, web } = await boot(t);
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const created = await agent('manage_project', {
    action: 'create',
    mode: 'edit',
    title: '动效测试工程',
    path: path.join(dir, '动效测试工程')
  });
  assert.equal(created.mode, 'edit');

  const res = await web(`/projects/${created.projectId}/edit`, {
    revision: 0,
    cutPlan: {
      op: 'webMotion',
      template: 'title_card',
      theme: 'midnight',
      title: '第一章 雨夜站台',
      subtitle: 'OpenBacklot Studio',
      duration: 2,
      engine: 'builtin',
      insert: true
    }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.revision, 1);
  assert.equal(res.data.plan.clips.length, 1);
  assert.ok(res.data.created?.webMotion);
  assert.equal(res.data.created.webMotion.template, 'title_card');
  assert.equal(res.data.created.webMotion.title, '第一章 雨夜站台');

  // Verify edit filmstrip.jpg endpoint generates a multi-frame JPEG sprite strip
  const stripRes = await fetch(`${svc.url}/api/projects/${encodeURIComponent(created.projectId)}/edit/${encodeURIComponent(res.data.created.id)}/filmstrip.jpg?count=8`, {
    headers: { cookie }
  });
  assert.equal(stripRes.status, 200);
  assert.equal(stripRes.headers.get('content-type'), 'image/jpeg');
  const stripBuf = Buffer.from(await stripRes.arrayBuffer());
  assert.ok(stripBuf.length > 500 && stripBuf[0] === 0xff && stripBuf[1] === 0xd8, 'should return valid JPEG filmstrip');

  const first = await web(`/projects/${created.projectId}/edit`, {
    revision: 1,
    cutPlan: { op: 'webMotion', template: 'countdown', title: '开场', duration: 1, engine: 'builtin', insert: true, at: 0 }
  });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.deepEqual(first.data.plan.clips.map(clip => clip.id), [first.data.created.id, res.data.created.id]);
  const revert = await web(`/projects/${created.projectId}/edit`, {
    revision: first.data.revision, cutPlan: { op: 'undo' }
  });
  assert.deepEqual(revert.data.plan.clips, res.data.plan.clips);
  const undone = await web(`/projects/${created.projectId}/edit`, {
    revision: revert.data.revision,
    cutPlan: { op: 'undo' }
  });
  assert.equal(undone.status, 200, JSON.stringify(undone.data));
  assert.equal(undone.data.plan.clips.length, 0);
});

test('剧集成片页可一键将成片与字幕转交到独立视频 Studio 工程', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const { dir, agent, web } = await boot(t);
  const drama = await agent('manage_project', {
    action: 'create',
    title: '末班车剧集',
    path: path.join(dir, '末班车剧集')
  });
  const pid = drama.projectId;

  // Create assets + episode + 1-shot storyboard, attach video, compose preview (with SRT), then test handoff
  const exemplar = writingGuide('storyboard').example.shots[0];
  const shots = [{ ...exemplar, id: 's01', seq: 1, line: '末班车到了', speaker: exemplar.speaker || '林夏', duration: 2 }];
  for (const [kind, value] of [
    ['assets', writingGuide('assets').example],
    ['episode', writingGuide('episode').example.script],
    ['storyboard', { shots }]
  ]) {
    const args = {
      projectId: pid, kind, expectedBase: null, operationId: 'vs-' + kind,
      ...(kind !== 'assets' ? { episode: 1 } : {}),
      ...(kind === 'episode' ? { text: value } : { value })
    };
    const sub = await agent('save_content', args);
    assert.ok(sub.id, JSON.stringify(sub));
    if (sub.state !== 'accepted') {
      const appr = await web(`/projects/${pid}/revisions/${sub.id}/approve`, { operationId: 'ok-' + kind });
      assert.equal(appr.status, 200, JSON.stringify(appr.data));
    }
  }

  const clipPath = path.join(dir, 'shot1.mp4');
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=navy:s=320x240:d=1.5:r=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clipPath
  ]);
  const b64 = fs.readFileSync(clipPath).toString('base64');
  const attached = await web(`/projects/${pid}/media/attach`, {
    episode: 1,
    shot: 1,
    use: 'video',
    filename: 'shot1.mp4',
    base64: b64,
    operationId: 'vs-attach-1'
  });
  assert.equal(attached.status, 200, JSON.stringify(attached.data));
  if (attached.data.media.state !== 'accepted') {
    const dec = await web(`/projects/${pid}/media/${attached.data.media.id}/decide`, { verdict: 'approve', operationId: 'vs-approve-1' });
    assert.equal(dec.status, 200, JSON.stringify(dec.data));
  }

  // Compose a preview delivery so both final+SRT handoff and shots handoff can be verified
  const composed = await web(`/projects/${pid}/delivery/1`, { mode: 'preview', wait: 60 });
  assert.equal(composed.status, 200, JSON.stringify(composed.data));
  assert.equal(composed.data.render.state, 'done', JSON.stringify(composed.data.render));

  // 1) Handoff final/preview delivery + SRT to Video Studio
  const handoffFinal = await web(`/projects/${pid}/delivery/1/handoff-studio`, {
    scope: 'final',
    mediaId: composed.data.media.id
  });
  assert.equal(handoffFinal.status, 200, JSON.stringify(handoffFinal.data));
  assert.equal(handoffFinal.data.scope, 'final');
  assert.ok(handoffFinal.data.importedCount >= 1);
  assert.match(handoffFinal.data.url, /^#\/studio\//);
  assert.equal(handoffFinal.data.sourceDrama.projectId, pid);
  assert.equal(handoffFinal.data.sourceDrama.episode, 1);

  const finalStudio = await web(`/projects/${handoffFinal.data.projectId}/edit`);
  assert.equal(finalStudio.status, 200, JSON.stringify(finalStudio.data));
  assert.equal(finalStudio.data.mode, 'edit');
  assert.equal(finalStudio.data.plan.clips.length, 1);
  assert.ok(finalStudio.data.plan.subtitle, 'delivery SRT should be imported into Studio');
  assert.equal(finalStudio.data.sourceDrama.title, '末班车剧集');

  // 2) Handoff episode shots directly to Video Studio
  const handoffShots = await web(`/projects/${pid}/delivery/1/handoff-studio`, { scope: 'shots' });
  assert.equal(handoffShots.status, 200, JSON.stringify(handoffShots.data));
  assert.equal(handoffShots.data.scope, 'shots');
  assert.ok(handoffShots.data.importedCount >= 1);
  assert.match(handoffShots.data.url, /^#\/studio\//);

  const studioState = await web(`/projects/${handoffShots.data.projectId}/edit`);
  assert.equal(studioState.status, 200, JSON.stringify(studioState.data));
  assert.equal(studioState.data.mode, 'edit');
  assert.equal(studioState.data.plan.clips.length, 1);
  assert.equal(studioState.data.sourceDrama.title, '末班车剧集');
});
