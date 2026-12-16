import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openProject, shotSlot } from '../packages/project/index.js';
import { startService } from '../apps/service/server.js';
import { run, probe } from '../packages/media/tools.js';
import { comicRoutes, comicChecks, speechTiming } from '../packages/production/motion-comic.js';
import { currentComicPreview } from '../apps/service/motion-comic.js';

const opening = { seq: 1, id: 's1', scene: '巷口', duration: 3, characters: ['小晴'], action: '小晴向前走两步。',
  framing: '中景', camera: '跟拍', line: '', image_prompt: '中景，巷口的小晴。', video_prompt: '中景跟拍，小晴走到巷口。' };
const insert = { seq: 2, id: 's2', scene: '巷口', duration: 2, characters: [], action: '空镜，窗台一张车票。',
  framing: '特写', camera: '微推', line: '', image_prompt: '窗台一张车票。', video_prompt: '空镜，镜头微推向窗台的车票。' };

test('漫剧分级保留开场、对白和接戏，区分轻微运镜、静物、已审版与待补图', () => {
  const src = { frame: { id: 'f', digest: 'img' } };
  const choose = (patch, source = src) => comicRoutes([opening, { ...insert, ...patch }], [{}, source])[1].route;
  assert.equal(comicRoutes([opening], [src])[0].route, 'hero');
  assert.equal(choose({}), 'still');
  assert.equal(choose({ characters: ['小晴'], camera: '固定' }), 'micro');
  assert.equal(choose({ first_frame_source: 'previous_tail' }), 'video');
  assert.equal(choose({ line: '等等。' }), 'video');
  assert.equal(choose({ characters: ['小晴'], action: '小晴抬头，眼角落泪。' }), 'video');
  const run = [opening, insert, { ...insert, seq: 3, id: 's3' }, { ...insert, seq: 4, id: 's4' }];
  const local = { video: { source: 'local-static-25d' } };
  assert.equal(comicRoutes(run, [{}, local, local, src])[3].route, 'video');
  assert.equal(choose({ line: '等等。', speech_mode: 'voiceover' }), 'video');
  assert.equal(choose({}, { video: { id: 'v' } }), 'reuse');
  assert.equal(choose({}, {}), 'video');
  assert.equal(choose({}, { ...src, failed: true }), 'video');
  const checks = comicChecks([opening, insert, { ...insert, seq: 3 }], [src, src, {}]);
  assert.equal(checks.repeats[0].reason, 'same_image');
  assert.deepEqual(checks.slates, [3]);
  assert.equal(speechTiming(insert, 1.9, 'scratch', 0.2).overrun, true);
  assert.equal(speechTiming(insert, null, 'scratch').source, 'unmeasured');
});

test('预演绑定本单、本版、图和声音，后续生成视频不会反复要求预演', () => {
  const plan = { id: 'p', spec: { boardRevision: 'r' } };
  const media = { inputs: { planId: 'p', storyboardRevision: 'r',
    motionComic: { assetsRevisionId: null, refs: [{ id: 's1', frame: 'img', voice: null }] } } };
  const current = src => currentComicPreview(media, plan, [opening], [src]);
  const source = { frame: { id: 'img' } };
  assert.ok(current({ ...source, video: { id: 'v' } }));
  assert.ok(!current({ frame: { id: 'new' } }));
  assert.ok(!current({ ...source, voice: { id: 'new' } }));
  plan.spec.boardRevision = 'different';
  assert.ok(!current(source));
});

test('整集漫剧通过 MCP 建单和预演，超时先修，换图重审，本机成片只生成一版候选', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-comic-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  const folder = path.join(dir, 'demo');
  let project;
  t.after(async () => { project?.close(); await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const token = svc.workspace.addHost('comic-test');
  const web = async (endpoint, body) => {
    const res = await fetch(svc.url + '/api' + endpoint, { method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const data = await res.json();
    assert.ok(res.ok, JSON.stringify(data).slice(0, 500));
    return data;
  };
  const { projectId } = await web('/projects/create', { title: '漫剧测试', path: folder });
  project = openProject(folder);
  const base = '/projects/' + projectId;
  const mcp = async (name, args) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { projectId, ...args } } }) });
    const r = await res.json();
    assert.ok(!r.error && !r.result.isError, JSON.stringify(r).slice(0, 600));
    return r.result.structuredContent;
  };
  const shots = [opening, { ...insert, speaker: '小晴', line: '车票。', speech_mode: 'voiceover' }];
  const sb = await mcp('save_content', { kind: 'storyboard', episode: 1, expectedBase: null, operationId: 'board', value: { shots } });
  if (sb.state !== 'accepted') await web(base + '/revisions/' + sb.id + '/approve', { operationId: 'accept' });
  const board = JSON.parse(project.read(sb.id).bytes.toString()).shots;
  const add = async (i, use, kind, ext, args) => {
    const file = path.join(dir, use + '.' + ext);
    await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', ...args, file]);
    const m = project.media.addMedia(shotSlot(1, board[i].id, use), fs.readFileSync(file), {
      kind, ext, mime: kind + '/' + ext, source: 'user', actor: 'user:test' });
    project.media.decide(m.id, 'accepted', { actor: 'user:test' });
    return m;
  };
  await add(0, 'video', 'video', 'mp4', ['testsrc2=s=180x320:r=24:d=3', '-c:v', 'libx264', '-preset', 'ultrafast']);
  const image = color => add(1, 'first_frame', 'image', 'png', ['color=c=' + color + ':s=180x320', '-frames:v', '1']);
  const voice = seconds => add(1, 'voice', 'audio', 'wav', ['sine=duration=' + seconds]);
  await voice(2.6);
  const draft = await mcp('production_plan', { action: 'propose', template: 'delivery', episode: 1, motionComic: true });
  assert.equal(draft.plan.spec.motionComic, true);
  assert.match(draft.motionComic.artworkHint ?? '', /firstFrame=false.*kickoff_apply/);
  await image('red');
  const planId = draft.plan.id;
  const control = action => web(base + '/plans/' + planId + '/control', { action, ...(action !== 'pause' && { runner: 'chat' }) });
  const status = () => mcp('production_plan', { action: 'status', planId });
  const preview = () => mcp('compose_episode', { planId, mode: 'preview', episode: 1, animatic: true, wait: 60 });
  const decide = (id, verdict) => web(base + '/media/' + id + '/decide', { verdict });
  await control('start');
  const initial = await status();
  assert.equal(initial.next?.action, 'animatic', JSON.stringify(initial.status));
  assert.equal(initial.estimate.videoCallsMin, 0);
  assert.equal(initial.motionComic.artworkHint, undefined);
  await preview();
  const overtime = await status();
  assert.equal(overtime.status.reason, 'comic_timing', JSON.stringify(overtime.status));
  assert.equal(overtime.next.action, 'storyboard');
  assert.equal(overtime.next.suggestedPatches[0].patch.duration, 2.9);
  const sheet = overtime.motionComic.sheets.pages[0];
  assert.deepEqual(sheet.seqs, [1, 2]);
  assert.ok(fs.statSync(sheet.path).size > 0);
  assert.equal(overtime.motionComic.timing[0].seconds, 2.6);
  assert.equal(overtime.motionComic.timing[0].source, 'voice');
  await voice(1.2);
  assert.equal((await status()).next.action, 'animatic');
  await preview();
  const waiting = await status();
  assert.equal(waiting.status.reason, 'animatic_review', JSON.stringify(waiting.status));
  await decide(waiting.status.mediaId, 'reject');
  assert.equal((await status()).status.reason, 'animatic_rejected');
  const changed = await image('blue');
  assert.equal((await status()).next.action, 'animatic');
  await preview();
  await decide((await status()).status.mediaId, 'approve');
  const local = await status();
  assert.equal(local.next?.action, 'local_motion', JSON.stringify(local.status));
  assert.equal(local.next.args.static25d.fromMediaId, changed.id);
  assert.equal(local.guidance.tool, 'attach_media');
  await control('pause');
  await assert.rejects(mcp('attach_media', local.next.args), /CONFLICT|PLAN_NOT_RUNNING/);
  await control('resume');
  const result = await mcp('attach_media', local.next.args);
  assert.equal(result.media.state, 'candidate');
  assert.equal(result.media.inputs.planId, planId);
  assert.ok((await probe(project.media.mediaPath(result.media.id))).duration >= 1.9);
  assert.equal((await mcp('attach_media', local.next.args)).media.id, result.media.id);
  assert.equal((await status()).next?.mediaId, result.media.id);
  project.media.addReview(result.media.id, { reviewer: 'fixture', method: 'manual', checks: {}, findings: [], outcome: 'pass', reasons: [], note: '测试复核' });
  const ready = await status();
  assert.equal(ready.next?.action, 'compose', JSON.stringify(ready.status));
  const final = await web(base + '/delivery/1', { planId, mode: 'final', wait: 60 });
  assert.ok(final.media?.inputs.timeline.some(r => r.take.mediaId === result.media.id));
  assert.equal(final.media.inputs.motionComic, undefined);
  await image('green');
  assert.equal((await status()).next?.action, 'animatic', '换图后不应沿用原图渲染的候选');
  assert.equal(project.media.listGenerations('shot/').length, 0);
  assert.equal(project.media.listSlot(shotSlot(1, board[1].id, 'video')).versions.length, 1);
});

test('相邻原画按镜号联看，真实画面重复和同场光色跳变有像素依据', async t => {
  const { comicSheets } = await import('../packages/media/comic-preview.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comic-sheets-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const solid = async color => {
    const file = path.join(dir, color + '.png');
    await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=160x90', '-frames:v', '1', file]);
    return file;
  };
  const white = await solid('white'), black = await solid('black');
  const shots = [1, 2, 3].map(seq => ({ seq, scene: '车站', source: { kind: 'image' } }));
  const report = await comicSheets({ shots, segments: [white, white, black], staging: dir, cache: dir, digest: 'cafe' });
  assert.deepEqual(report.unavailable, []);
  assert.deepEqual(report.pages[0].seqs, [1, 2, 3]);
  assert.ok(report.comparisons[0].flags.includes('near_duplicate'));
  assert.ok(report.comparisons[1].flags.includes('lighting_change'));
});
