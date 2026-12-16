import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startService } from '../apps/service/server.js';
import { run, probe } from '../packages/media/tools.js';
import { openProject } from '../packages/project/index.js';
import { createDirectorAdvisor } from '../apps/service/director-advisor.js';
import { pilotDirection, pilotRepair } from '../apps/service/director-pilot.js';
import { nextPlanCall } from '../apps/service/tool-guidance.js';
import { askDirector } from '../apps/workbench/director-advisor.js';

test('导演指令只返回可预览文本，重复点击、过期、跨作品和异常回复均有保护', async () => {
  let time = 0;
  const q = createDirectorAdvisor({ now: () => time });
  const req = { projectId: 'a', episode: 2, seq: 5, instruction: '第五镜慢一点', area: 'edit' };
  const j = q.request(req);
  assert.deepEqual(q.request(req), j);
  assert.equal(q.poll().length, 1);
  assert.throws(() => q.read({ ...j, projectId: 'b' }), /失效/);
  const reply = (phase, data) => q.ack({ ...j, projectId: 'a', phase, ...data });
  assert.equal(reply('create', { taskId: 'x', projectId: 'b' }), null);
  assert.equal(reply('create', { taskId: 'test' }).next.phase, 'get');
  const send = reply('get', { revision: 0 }).next;
  assert.match(send.text, /第五镜慢一点/);
  assert.equal(send.kind, 'director');
  assert.equal(reply('get', { revision: 20 }), null);
  assert.equal(reply('send', { runId: 'r' }).next.phase, 'watch');
  reply('watch', { status: 'completed', output: JSON.stringify({ instruction: '第5镜变速为0.8倍', note: '先试听', action: 'approve' }) });
  const result = q.read({ ...j, projectId: 'a' });
  assert.deepEqual(result.result, { instruction: '第5镜变速为0.8倍', note: '先试听' });
  assert.deepEqual(q.poll(), []);
  await assert.rejects(askDirector({ ...req, api: async () => result, active: () => false }), /关闭/);
  const timeout = q.request(req);
  time = 120001;
  assert.match(q.read({ ...timeout, projectId: 'a' }).error, /超时/);
  assert.deepEqual(q.poll(), []);
  assert.throws(() => q.request({ ...req, instruction: '' }), /请写下/);
  const other = q.request({ ...req, area: 'stage' });
  for (const phase of ['create','get','send','watch']) q.ack({ ...other, projectId: 'a', phase, taskId: 't', revision: 1, runId: 'r', status: 'completed', output: '{"action":"confirm"}' });
  assert.match(q.read({ ...other, projectId: 'a' }).error, /未能识别/);
});

const shot = { seq: 1, id: 's1', scene: '巷口', duration: 3, characters: ['小晴'], action: '小晴向前走两步。',
  framing: '中景', camera: '跟拍', line: '', image_prompt: '中景，巷口的小晴。', video_prompt: '中景跟拍，小晴走到巷口。' };
test('自动调度不会改动分镜、空镜、旧手工舞台或重复修剪失败候选', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-direction-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = { root };
  const original = structuredClone(shot);
  assert.match(pilotDirection(project, 1, shot).summary, /小晴.*步行/);
  assert.deepEqual(shot, original);
  assert.equal(pilotDirection(project, 1, { ...shot, characters: [] }), null);
  fs.mkdirSync(path.join(root, '.openbacklot/stages'), { recursive: true });
  fs.writeFileSync(path.join(root, '.openbacklot/stages/E001_S001.json'), '{}');
  assert.equal(pilotDirection(project, 1, shot), null);
  const media = { id: 'v1', state: 'candidate' };
  project.media = { getMedia: () => media, listSlot: () => ({ versions: [media] }) };
  project.manifest = { projectId: 'p' };
  const review = { outcome: 'fail', reasons: ['开头有黑帧'], media: 'v1' };
  const plan = { id: 'plan', state: 'running', spec: { directorPilot: true, episode: 1 } };
  const next = pilotRepair(project, plan, review);
  assert.equal(nextPlanCall({ plan, next }, 'p').tool, 'attach_media');
  assert.equal(next.args.repairFromMediaId, 'v1');
  media.inputs = { repairedFrom: 'previous' };
  assert.equal(pilotRepair(project, plan, review), null);
});

test('导演托管在本机生成预演，确认前停住，暂停和续跑后自动粗剪混音，复核后交付', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-pilot-e2e-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const token = svc.workspace.addHost('cindy');
  const web = async (endpoint, body) => {
    const res = await fetch(svc.url + '/api' + endpoint, { method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const data = await res.json();
    assert.ok(res.ok, JSON.stringify(data).slice(0, 350));
    return data;
  };
  for (const f of ['director-advisor', 'director-pilot', 'stage-direction', 'stage-direction-panel', 'episode-direction', 'mask-tracker']) {
    const res = await fetch(svc.url + '/' + f + '.js');
    assert.equal(res.status, 200, f);
    assert.match(res.headers.get('content-type'), /javascript/);
  }
  const folder = path.join(dir, 'demo');
  const { projectId } = await web('/projects/create', { title: '托管测试', path: folder });
  const project = openProject(folder);
  t.after(() => project.close());
  const base = '/projects/' + projectId;
  const mcp = async (name, args) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { projectId, ...args } } }) });
    const r = await res.json();
    assert.ok(!r.error && !r.result.isError, JSON.stringify(r).slice(0, 500));
    return r.result.structuredContent;
  };
  // Simulate the trusted plugin transports, never start an actual model task.
  const runner = async payload => {
    const r = await fetch(svc.url + '/api/cindy-runner', { method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    assert.ok(r.ok, 'runner ' + r.status);
    return r.json();
  };
  await runner({ action: 'poll' });
  const advice = await web(base + '/director-advice', { area: 'stage', episode: 1, seq: 1, instruction: '小晴走向前方' });
  const cmd = (await runner({ action: 'poll' })).commands.find(c => c.key === advice.key);
  assert.equal(cmd?.phase, 'create');
  for (const phase of ['create','get','send','watch']) await runner({ action: 'ack', phase, key: cmd.key, kind: cmd.kind,
    projectId, taskId: 'task', revision: 0, runId: 'run', status: 'completed', output: '{"instruction":"小晴向前走两步","note":"先看走位"}' });
  assert.equal((await web(base + '/director-advice?key=' + advice.key)).result.instruction, '小晴向前走两步');
  const sb = await mcp('save_content', { kind: 'storyboard', episode: 1, expectedBase: null, operationId: 'board', value: { shots: [shot] } });
  if (sb.state !== 'accepted') await web(base + '/revisions/' + sb.id + '/approve', { operationId: 'accept' });
  const draft = await web(base + '/plans', { directorPilot: true, template: 'delivery', episode: 1 });
  const planId = draft.plan.id, url = base + '/plans/' + planId;
  assert.equal(draft.plan.spec.directorPilot, true);
  assert.equal(draft.plan.state, 'draft');
  const control = action => web(url + '/control', { action, ...(action !== 'pause' && { runner: 'chat' }) });
  await control('start');
  const state = await web(url);
  assert.equal(state.next?.action, 'animatic', JSON.stringify(state.status).slice(0, 360));
  const preview = await web(base + '/delivery/1', { planId, mode: 'preview', animatic: true, wait: 60 });
  assert.ok(preview.media?.inputs.animatic, JSON.stringify(preview.render));
  const waiting = await web(url);
  assert.equal(waiting.status.reason, 'animatic_review');
  assert.equal(waiting.next, null);
  assert.equal(waiting.pilot.previewId, preview.media.id);
  await control('pause');
  assert.equal((await web(url)).plan.state, 'paused');
  await control('resume');
  assert.equal((await web(url)).status.mediaId, preview.media.id);
  await web(base + '/media/' + preview.media.id + '/decide', { verdict: 'reject' });
  const rejected = await web(url);
  assert.equal(rejected.status.reason, 'animatic_rejected');
  assert.equal(rejected.next, null);
  const still = path.join(dir, 'changed.png');
  await run('ffmpeg', ['-v', 'error', '-f','lavfi', '-i','color=c=blue:s=180x320', '-frames:v','1', still]);
  const boundId = JSON.parse(project.read(sb.id).bytes.toString()).shots[0].id;
  const first = project.media.addMedia('shot/E001/' + boundId + '/first_frame', fs.readFileSync(still), {
    kind:'image', ext:'png', mime:'image/png', source:'user', actor:'user:test'
  });
  project.media.decide(first.id, 'accepted', { actor:'user:test' });
  const revised = await web(base + '/delivery/1', { planId, mode: 'preview', animatic: true, force: true, wait: 60 });
  assert.notEqual(revised.media.id, preview.media.id);
  assert.equal((await web(url)).status.mediaId, revised.media.id);
  await web(base + '/media/' + revised.media.id + '/decide', { verdict: 'approve' });
  assert.equal((await web(url)).pilot.previewAccepted, true);
  const file = path.join(dir, 'source.mp4');
  await run('ffmpeg', ['-v','error','-f','lavfi','-i','testsrc2=s=180x320:r=24:d=3','-f','lavfi','-i','sine=duration=3','-c:v','libx264','-preset','ultrafast','-c:a','aac',file]);
  const blackHead = path.join(dir, 'raw.mp4');
  await run('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'drawbox=color=black:t=fill:enable=lt(t\\,0.6)',
    '-af', 'volume=0:enable=lt(t\\,1.0)', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', blackHead]);
  const source = await mcp('attach_media', { episode: 1, shot: 1, use: 'video', path: blackHead, planId, operationId: 'take1' });
  assert.equal(source.media.state, 'candidate');
  project.media.addReview(source.media.id, { reviewer: 'fixture', method: 'manual', checks: {}, findings: [], outcome: 'fail', reasons: ['开头黑帧'], note: '前 0.6 秒黑场' });
  const repair = await web(url);
  assert.equal(repair.next?.action, 'repair', JSON.stringify(repair.status).slice(0,280));
  const { media } = await mcp('attach_media', repair.next.args);
  assert.equal(media.state, 'candidate');
  assert.equal(media.inputs.repairedFrom, source.media.id);
  assert.equal((await web(url)).next?.mediaId, media.id);
  project.media.addReview(media.id, { reviewer: 'fixture', method: 'manual', checks: {}, findings: [], outcome: 'pass', reasons: [], note: '修剪版通过复核' });
  const compose = await web(url);
  assert.equal(compose.next?.action, 'compose', JSON.stringify(compose.status));
  assert.equal(compose.next.key, (await web(url)).next.key);
  const out = await web(base + '/delivery/1', { mode: 'final', planId, wait: 60 });
  assert.ok(out.media?.inputs.cutPlanDigest, JSON.stringify(out.render));
  assert.ok(out.media.inputs.autoMix);
  assert.ok((await probe(project.media.mediaPath(out.media.id))).duration > 1);
  assert.equal((await web(base + '/delivery/1/cut-plan')).cutPlan, null);
  const review = await web(url);
  assert.equal(review.next?.action, 'review', JSON.stringify(review.status));
  assert.equal(review.next.mediaId, out.media.id);
  assert.equal(review.next.evidence, 'blind');
  project.media.addReview(out.media.id, { reviewer:'fixture', method:'manual', checks:{sound:{conclusion:'unverified'}}, findings:[], outcome:'pending', reasons:[] });
  const follow = await web(url);
  assert.equal(follow.next.evidence, 'followup');
  assert.equal(follow.next.mediaId, out.media.id);
  assert.equal(follow.next.inspectionFile, undefined);
  project.media.addReview(out.media.id, { reviewer: 'fixture', method: 'manual', checks: {}, findings: [], outcome: 'pass', reasons: [], note: '隔离测试回执' });
  const result = await web(url);
  assert.equal(result.plan.state, 'completed');
  assert.equal(result.plan.spec.deliveryId, out.media.id);
  assert.equal(project.media.listGenerations('').length, 0);
});
