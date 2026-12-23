// 第三阶段验收（插件设计“离线成片”）：三镜本地素材完成审片、配音、合成和导出。
// 覆盖：没有任何生成模型、镜头没有音轨、渲染中断（含服务重启）、磁盘空间不足；错误能定位步骤；恢复后不重复生成版本；
// 换一条音轨即新交付版本。需要本机 FFmpeg；没有时跳过。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';
import { locate, probe } from '../packages/media/tools.js';

const tools = locate();
const make = (file, args) => execFileSync(tools.ffmpeg, ['-v', 'error', '-y', ...args, file]);

async function boot(home, mediaHooks) {
  const svc = await startService({ home, port: 0, pollMs: 50, mediaHooks });
  let rpc = 0;
  const host = token => async (name, args) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }) });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, { method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  return { svc, host, web };
}

test('离线成片：审片、配音、合成、导出；无模型、无音轨、中断、空间不足；恢复不重复生成', { skip: !tools.ffmpeg || !tools.ffprobe ? '本机没有 FFmpeg' : false }, async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-phase3-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  // Test switches: a tiny free-space reading, and a step where the render stops as if the process died.
  const sw = { lowDisk: false, freezeAt: null };
  const hooks = {
    freeBytes: () => (sw.lowDisk ? 1024 : null),
    beforeStep: step => (step === sw.freezeAt ? new Promise(() => {}) : undefined)
  };
  let { svc, host, web } = await boot(home, hooks);
  const services = [svc];
  t.after(async () => { for (const s of services) await s.close().catch(() => {}); });
  let agent = host(svc.workspace.addHost('codex'));

  // 作品：设定库、剧本、三镜分镜（只有第 2 镜有台词），没有配置任何出图、出片、配音模型
  const { projectId } = (await web('/projects/create', { path: path.join(dir, '破狼'), title: '破狼' })).data;
  const P = `/projects/${projectId}`;
  const approve = async id => { const r = await web(`${P}/revisions/${id}/approve`, { operationId: 'ok-' + id }); if (r.status !== 200) assert.equal(r.data.error?.code, 'CONFLICT'); };
  for (const [tool, kind, extra] of [['save_content', 'assets', { kind: 'assets' }], ['save_content', 'episode', { kind: 'episode', episode: 1 }]]) {
    const ex = writingGuide(kind).example;
    const r = await agent(tool, { projectId, ...extra, ...(kind === 'episode' ? { text: ex.script } : { value: ex }), expectedBase: null, operationId: kind });
    assert.ok(r.id, JSON.stringify(r.error));
    await approve(r.id);
  }
  const sb = writingGuide('storyboard').example.shots[0];
  const shots = [1, 2, 3].map(n => ({ ...sb, seq: n, duration: 3, action: `第 ${n} 镜动作`, ...(n === 2 ? {} : { line: '', speaker: '' }) }));
  const board = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots }, expectedBase: null, operationId: 'sb' });
  assert.ok(board.id, JSON.stringify(board.error));
  await approve(board.id);
  const routing = await agent('manage_project', { action: 'routing',  projectId });
  assert.equal(routing.effective.video.source, 'fallback', '没有配置任何出片模型');

  // 本地素材：第 1、3 镜带声音，第 2 镜没有音轨
  const media = path.join(dir, 'in');
  fs.mkdirSync(media);
  make(path.join(media, '1.mp4'), ['-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=24:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest']);
  make(path.join(media, '2.mp4'), ['-f', 'lavfi', '-i', 'testsrc=size=360x640:rate=24:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p']);
  make(path.join(media, '3.mp4'), ['-f', 'lavfi', '-i', 'mandelbrot=size=360x640:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=550:duration=4', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);
  const ids = (await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 })).accepted.value.shots.map(s => s.id);
  const takes = [];
  for (const n of [1, 2, 3]) {
    const r = await web(`${P}/media/attach`, { episode: 1, shot: ids[n - 1], use: 'video', base64: fs.readFileSync(path.join(media, n + '.mp4')).toString('base64'), operationId: 'take' + n });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    if (r.data.media.state !== 'accepted') await web(`${P}/media/${r.data.media.id}/decide`, { verdict: 'approve', operationId: 'pick' + n });
    takes.push(r.data.media);
  }

  // 审片：机器初检、抽帧；证据没写秒数时保持待审，写了才通过；结论不等于采纳
  const inspected = await agent('inspect_review_media', { projectId, episode: 1, shot: 2, use: 'video' });
  assert.equal(inspected.report.audio, null, '第 2 镜没有音轨');
  assert.ok(inspected.findings.some(f => f.id === 'M05' && f.level === 'block'), '对白镜没有音轨是阻断项');
  assert.equal(inspected.frames.length, 6);
  assert.ok(inspected.frames.every(f => fs.existsSync(f.path)));
  assert.deepEqual(Object.keys(inspected.checklist), ['visual', 'action', 'continuity', 'pacing', 'sound']);
  const frame = await fetch(svc.url + '/api' + inspected.frames[0].url.slice(4), { headers: { cookie: (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0] } });
  assert.equal(frame.headers.get('content-type'), 'image/png');
  const vague = await agent('record_review', { projectId, episode: 1, shot: 1, use: 'video', checks: Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k, { conclusion: 'pass', evidence: '看过了，没问题' }])) });
  assert.equal(vague.review.outcome, 'pending');
  assert.ok(vague.review.reasons.some(r => r.includes('秒数')));
  const blind = await agent('inspect_review_media',{projectId,mediaId:takes[0].id,evidence:'blind',includeDetails:true});
  assert.equal(blind.reviews,undefined);
  assert.equal(blind.calibration,undefined);
  assert.equal(blind.fileLocation,'service_host');
  assert.deepEqual(Object.keys(blind.reviewTemplate.checks),Object.keys(blind.checklist));
  const frameOnly = await agent('record_review',{...blind.reviewTemplate,method:'frames',checks:{
    ...blind.reviewTemplate.checks,sound:{conclusion:'pass',evidence:'1 秒听到声音'}
  }});
  assert.equal(frameOnly.review.checks.sound.conclusion,'unverified');
  assert.equal(frameOnly.review.provenance.submittedBy,'host');
  assert.equal(frameOnly.review.provenance.isolatedObservationId,undefined);
  const follow = await agent('inspect_review_media',{projectId,mediaId:takes[0].id,evidence:'followup'});
  assert.equal(follow.reviewTemplate.baseReviewId,frameOnly.review.id);
  const pass = await agent('record_review', { ...follow.reviewTemplate, method: 'playback', checks: {
    visual: { conclusion: 'pass', evidence: '0—4 秒画面完整，无畸变' }, action: { conclusion: 'pass', evidence: '1.0 秒起动作完成' },
    continuity: { conclusion: 'not_applicable', evidence: '第一镜，没有前镜' }, pacing: { conclusion: 'pass', evidence: '0—4 秒节奏均匀' }, sound: { conclusion: 'not_applicable', evidence: '无对白，0—4 秒环境声正常' } } });
  assert.equal(pass.review.outcome, 'pass', JSON.stringify(pass.review?.reasons ?? pass.error));
  const blocked = await agent('record_review', { projectId, episode: 1, shot: 2, use: 'video', checks: Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k, { conclusion: 'pass', evidence: '0—3 秒正常' }])) });
  assert.equal(blocked.review.outcome, 'pending', '阻断项没写依据不能通过');
  const delta = blocked.reviewTemplate;
  assert.deepEqual(delta.checks, {});
  assert.equal(delta.machineOverrides.M05, '');
  const onlyBlock = await agent('inspect_review_media', blocked.guidance.args);
  assert.deepEqual(onlyBlock.reviewTemplate, delta);
  assert.deepEqual(onlyBlock.checklist, {});
  assert.equal(onlyBlock.guidance.args.baseReviewId, blocked.review.id);
  for (const machineOverrides of [{}, {M05:'太短'}, {fake:'该编号并不属于本版的机器阻断项'}]) {
    assert.equal((await agent('record_review',{...delta,machineOverrides})).error.code,'INVALID');
  }
  const completed = await agent('record_review',{...delta,machineOverrides:{M05:'此处为有意静音的回忆画面，台词由字幕呈现'}});
  assert.equal(completed.review.outcome,'pass',JSON.stringify(completed.review.reasons));
  assert.deepEqual(completed.review.checks,blocked.review.checks);
  assert.equal((await agent('inspect_review_media', blocked.guidance.args)).error.code,'CONFLICT');

  // Windows 会忽略不存在的环境变量并自动找回可用工具，其他平台可据此模拟缺一个程序。
  if (process.platform !== 'win32') {
    const originalProbe = process.env.OPENBACKLOT_FFPROBE;
    try {
      process.env.OPENBACKLOT_FFPROBE = path.join(dir, 'unavailable', 'ffprobe');
      const missing = await agent('compose_episode', { projectId, episode: 1, mode: 'preview', wait: 10 });
      assert.deepEqual(missing.render.error.missingTools, ['ffprobe']);
      assert.equal(missing.guidance.args.repairAction, 'rescan');
      assert.doesNotMatch(missing.message, /brew install/);
      const status = await agent('compose_episode', { projectId, episode: 1, action: 'status' });
      assert.equal(status.guidance.args.repairAction, 'rescan');
    } finally {
      if (originalProbe === undefined) delete process.env.OPENBACKLOT_FFPROBE;
      else process.env.OPENBACKLOT_FFPROBE = originalProbe;
    }
    const repaired = await agent('manage_project', { action: 'repair_tools', repairAction: 'rescan' });
    assert.equal(repaired.ffmpegReady, true);
  }

  // 无音轨：预览照样合成，该镜补静音
  const preview = await agent('compose_episode', { projectId, episode: 1, mode: 'preview', wait: 120 });
  assert.equal(preview.render.state, 'done', JSON.stringify(preview.render?.error ?? preview.error));
  assert.equal(preview.render.progress.shots[1].silent, true);
  const again = await agent('compose_episode', { projectId, episode: 1, mode: 'preview', wait: 120 });
  assert.equal(again.reused, true, '素材相同不重复生成');
  assert.equal(again.media.id, preview.media.id);

  // 配音：本机系统语音（只在 macOS）或导入录音；同样内容只登记一次
  let voice;
  if (tools.say) {
    voice = await agent('compose_episode', { action: 'voice',  projectId, episode: 1, shot: 2, operationId: 'v1' });
    assert.equal(voice.media.state, 'candidate', JSON.stringify(voice.error));
    assert.equal((await agent('compose_episode', { action: 'voice',  projectId, episode: 1, shot: 2, operationId: 'v1b' })).duplicate, true);
    await web(`${P}/media/${voice.media.id}/decide`, { verdict: 'approve', operationId: 'pick-voice' });
  } else {
    make(path.join(media, 'line.m4a'), ['-f', 'lavfi', '-i', 'sine=frequency=220:duration=2', '-c:a', 'aac']);
    voice = (await web(`${P}/media/attach`, { episode: 1, shot: ids[1], use: 'voice', base64: fs.readFileSync(path.join(media, 'line.m4a')).toString('base64'), operationId: 'v1' })).data;
  }

  // 空间不足：停在“检查磁盘空间”，不登记版本
  sw.lowDisk = true;
  const full = await agent('compose_episode', { projectId, episode: 1, mode: 'final', wait: 60 });
  assert.equal(full.render.state, 'failed');
  assert.equal(full.render.error.code, 'DISK_FULL');
  assert.equal(full.render.error.step, 'check_space');
  sw.lowDisk = false;

  // 渲染中断：第 3 镜时进程“卡死”，服务重启后标为中断；重新合成接着做，前两镜不重做，只出一个版本
  sw.freezeAt = 'shot:3';
  let stuck = await agent('compose_episode', { projectId, episode: 1, mode: 'final', wait: 1 });
  for (let i = 0; i < 40 && stuck.render.step !== 'shot:3'; i++) {
    await new Promise(r => setTimeout(r, 150));
    const cur = await agent('compose_episode', { action: 'status',  projectId, episode: 1 });
    stuck = { ...stuck, render: cur.renders.find(r => r.id === stuck.render.id) };
  }
  assert.equal(stuck.render.state, 'running');
  assert.equal(stuck.render.step, 'shot:3');
  await svc.close();
  sw.freezeAt = null;
  ({ svc, host, web } = await boot(home, hooks));
  services.push(svc);
  agent = host(svc.workspace.addHost('codex-2'));
  const after = await agent('compose_episode', { action: 'status',  projectId, episode: 1 });
  assert.equal(after.renders.find(r => r.id === stuck.render.id).state, 'interrupted');
  assert.equal(after.slots.final.versions.length, 0);
  const resumed = await agent('compose_episode', { projectId, episode: 1, mode: 'final', wait: 120 });
  assert.equal(resumed.render.state, 'done', JSON.stringify(resumed.render?.error));
  assert.ok(resumed.render.progress.reused >= 2, '中断前完成的镜头直接沿用');
  assert.equal(resumed.media.number, 1);
  assert.equal((await agent('compose_episode', { projectId, episode: 1, mode: 'final', wait: 30 })).reused, true);

  // 导出：成片与字幕在 04-交付，带软字幕；交付清单列出每镜实际用的视频和配音版本
  const final = path.join(dir, '破狼', resumed.media.file);
  assert.match(resumed.media.file, /^04-交付\/E001\/破狼-E001-v001\.mp4$/);
  assert.ok(fs.existsSync(final.replace(/\.mp4$/, '.srt')));
  assert.match(fs.readFileSync(final.replace(/\.mp4$/, '.srt'), 'utf8'), /你怎么还在这里/);
  const streams = execFileSync(tools.ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', final]).toString().trim().split('\n');
  assert.deepEqual(streams.sort(), ['audio', 'subtitle', 'video']);
  const info = await probe(final);
  assert.ok(Math.abs(info.duration - resumed.media.inputs.duration) < 0.3);
  const timeline = resumed.media.inputs.timeline;
  assert.deepEqual(timeline.map(s => s.take.mediaId), takes.map(m => m.id));
  assert.equal(timeline[1].voice.mediaId, voice.media.id);
  assert.equal((await web(`${P}/media/${resumed.media.id}/decide`, { verdict: 'approve', operationId: 'deliver' })).data.media.state, 'accepted');
  assert.equal((await agent('compose_episode', { action: 'status',  projectId, episode: 1 })).delivered.id, resumed.media.id);

  // 换一条音轨 = 新交付版本
  make(path.join(media, 'line2.m4a'), ['-f', 'lavfi', '-i', 'sine=frequency=262:duration=2.5', '-c:a', 'aac']);
  const voice2 = (await web(`${P}/media/attach`, { episode: 1, shot: ids[1], use: 'voice', base64: fs.readFileSync(path.join(media, 'line2.m4a')).toString('base64'), operationId: 'v2' })).data;
  if (voice2.media.state !== 'accepted') await web(`${P}/media/${voice2.media.id}/decide`, { verdict: 'approve', operationId: 'pick-voice2' });
  const stale = await agent('compose_episode', { action: 'status',  projectId, episode: 1 });
  assert.equal(stale.slots.final.versions[0].upToDate, false, '已交付版本与当前采纳素材不一致');
  const v2 = await agent('compose_episode', { projectId, episode: 1, mode: 'final', wait: 120 });
  assert.equal(v2.media.number, 2);
  assert.ok(v2.render.progress.reused >= 2, '只重做换了音轨的那一镜');

  // 出错能定位步骤：成片缺采纳视频的镜头
  const more = await agent('edit_storyboard', { action: 'create',  projectId, episode: 1, shots: [{ ...shots[0], action: '新加的第 4 镜' }], expectedBase: board.id, operationId: 'add4' });
  await approve(more.id);
  const missing = await agent('compose_episode', { projectId, episode: 1, mode: 'final' });
  assert.equal(missing.error.code, 'COMPOSE_BLOCKED');
  assert.equal(missing.error.details.step, 'check_inputs');
  assert.equal(missing.error.details.missing[0].seq, 4);
});

test('合成预览优先已采纳，其次候选，拦截整集灰屏且不放宽正式成片', {skip: !tools.ffmpeg || !tools.ffprobe}, async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-preview-')));
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const agent = host(svc.workspace.addHost('test-preview'));
  const { projectId } = (await web('/projects/create', { path: path.join(dir, 'demo'), title: '候选预览' })).data;
  const P = '/projects/' + projectId, route = P + '/delivery/1';
  const call = (name, args) => agent(name, { projectId, episode: 1, ...args });
  const shot = { ...writingGuide('storyboard').example.shots[0], seq: 1, duration: 2, line: '', speaker: '' };
  const board = await call('save_content', {kind:'storyboard', value:{shots:[shot]}, expectedBase:null, operationId:'sb'});
  if (board.state !== 'accepted') await web(P + '/revisions/' + board.id + '/approve', { operationId:'approve-sb' });
  const preview = () => web(route, { mode:'preview', wait:60 });
  const status = async () => (await web(route)).data;
  const empty = await preview();
  assert.equal(empty.status, 409);
  assert.equal(empty.data.error.code, 'COMPOSE_BLOCKED');
  assert.match(empty.data.error.message, /没有可用画面.*候选.*首帧/);
  assert.equal((await status()).renders.length, 0);
  assert.ok((await status()).previewNotice.blocked);
  const attach = async (name, source, use='video') => {
    const file = path.join(dir, name + (use === 'video' ? '.mp4' : '.png'));
    make(file, ['-f','lavfi','-i',source, ...(use === 'video' ? ['-c:v','libx264','-pix_fmt','yuv420p'] : ['-frames:v','1'])]);
    const out = await call('attach_media',{ shot:1, use, path:file, operationId:name });
    assert.equal(out.media?.state, 'candidate', JSON.stringify(out.error));
    return out.media;
  };
  const decide = async (m, verdict) => {
    const r = await web(P + '/media/' + m.id + '/decide', { verdict, operationId: verdict + m.id });
    assert.equal(r.status,200,JSON.stringify(r.data.error));
  };
  const frame = await attach('frame','color=c=red:s=180x320','first_frame');
  await decide(frame, 'approve');
  const first = await attach('first','testsrc2=s=180x320:r=24:d=2');
  const second = await attach('second','testsrc=s=180x320:r=24:d=2');
  const reviewed = await call('record_review', {mediaId:second.id, method:'frames', checks:{
    action:{conclusion:'fail',evidence:'0.5 秒显示测试色条，缺少分镜要求的人物动作。'}
  }});
  assert.equal(reviewed.review?.outcome,'fail',JSON.stringify(reviewed.error));
  const candidate = (await preview()).data;
  assert.equal(candidate.media?.inputs.timeline[0].take.mediaId,second.id,JSON.stringify(candidate.error ?? candidate.render?.error));
  assert.equal(candidate.media.inputs.timeline[0].take.candidate,true);
  assert.match(candidate.warnings.join(' '),/候选视频第 2 版/);
  assert.deepEqual((await status()).previewNotice.candidates,[1]);
  assert.equal((await call('get_media',{scope:'shot',shot:1})).uses.video.accepted,null);
  assert.equal((await call('compose_episode',{mode:'final'})).error.code,'COMPOSE_BLOCKED');
  assert.equal((await preview()).data.reused,true);
  await decide(second,'reject');
  assert.equal((await status()).slots.preview.versions.at(-1).upToDate,false);
  assert.equal((await preview()).data.media.inputs.timeline[0].take.mediaId,first.id);
  await decide(first,'approve');
  const third = await attach('third','color=c=blue:s=180x320:r=24:d=2');
  const adopted = (await preview()).data.media.inputs.timeline[0].take;
  assert.equal(adopted.mediaId,first.id);
  assert.ok(!adopted.candidate);
  assert.ok(!(await status()).previewNotice);
  await decide(first,'reject');
  fs.truncateSync(path.join(dir,'demo',third.file),0);
  const fallback = (await preview()).data.media.inputs.timeline[0].take;
  assert.equal(fallback.mediaId,frame.id);
  await decide(frame,'reject');
  assert.equal((await preview()).status,409);
});
