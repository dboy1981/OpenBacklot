import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';
import { run, probe } from '../packages/media/tools.js';
import { renderShot, formatFor } from '../packages/media/compose.js';
import { validateCutPlan, resolveTimelineClips } from '../packages/production/cut-plan.js';
import { planEpisodeDirection } from '../apps/workbench/episode-direction.js';
import { buildEpisodeEdit, layoutEpisode, timelinePayload, splitClip, moveClip, trimClip } from '../apps/workbench/episode-edit-model.js';

test('整集时间轴保留旧方案中间删段，按片段时钟分割、拖边和重排，过渡不超限', () => {
  const sources = [{ id: 'a', seq: 1, duration: 6 }, { id: 'b', seq: 2, duration: 3, audioLead: 0.5 }];
  const plan = buildEpisodeEdit({ sources, episode: 1, cutPlan: { shots: [
    { seq: 1, keepSegments: [{ start: 1, end: 3 }, { start: 4, end: 6 }], speed: 2 }
  ] } });
  assert.deepEqual(plan.shots.map(c => [c.in, c.out]), [[1, 3], [4, 6], [0, 3]]);
  assert.equal(splitClip(plan, 1, 1.5), 2);
  assert.equal(plan.shots[2].in, 5);
  assert.throws(() => splitClip(plan, 2, 1.5), /分割/);
  moveClip(plan, 3, 1);
  trimClip(plan.shots[1], 'in', 0.2, 3);
  plan.shots[1].audioLead = 0;
  plan.shots[1].transitionIn = { type: 'fade', duration: 1 };
  const payload = validateCutPlan(timelinePayload(plan));
  assert.equal(payload.shots[1].transitionIn.duration, 0.4);
  assert.equal(payload.shots[1].audioLead, 0);
  assert.equal(layoutEpisode(plan).at(-1).end, 4.4);
  assert.deepEqual(resolveTimelineClips(payload, { shots: sources }).map(x => x.shot.seq), [1, 2, 1, 1]);
  assert.throws(() => resolveTimelineClips(payload, { shots: sources.slice(0, 1) }), /分镜/);
  assert.throws(() => validateCutPlan({ ...payload, shots: [] }), /时间轴/);
});

test('整集时间轴保存后重新读取，合成真实重排、变速和转场，拒绝陈旧方案覆盖', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-timeline-'));
  const svc = await startService({ home: path.join(root, 'home'), port: 0 });
  t.after(async () => { await svc.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const token = svc.workspace.addHost('timeline');
  const web = async (route, body, code = 200) => {
    const r = await fetch(svc.url + '/api' + route, { method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const v = await r.json();
    assert.equal(r.status, code, JSON.stringify(v).slice(0, 500));
    return v;
  };
  const { projectId } = await web('/projects/create', { title: '剪辑验收', path: path.join(root, 'demo') });
  const base = '/projects/' + projectId;
  const exemplar = writingGuide('storyboard').example.shots[0];
  const shots = [1, 2].map(seq => ({ ...exemplar, id: 's0' + seq, seq, line: seq === 1 ? '别走！' : '', speaker: seq === 1 ? (exemplar.speaker || '林夏') : '', duration: 3 }));
  let id = 0;
  for (const [kind, value] of [['assets', writingGuide('assets').example], ['episode', writingGuide('episode').example.script], ['storyboard', { shots }]]) {
    const args = { projectId, kind, expectedBase: null, operationId: kind, ...(kind !== 'assets' ? { episode: 1 } : {}), ...(kind === 'episode' ? { text: value } : { value }) };
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: 'save_content', arguments: args } }) });
    const r = (await res.json()).result.structuredContent;
    assert.ok(r.id, JSON.stringify(r.error));
    if (r.state !== 'accepted') await web(base + '/revisions/' + r.id + '/approve', { operationId: 'ok-' + kind });
  }
  for (const i of [1, 2]) {
    const file = path.join(root, i + '.mp4');
    await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=' + (i === 1 ? 'red' : 'blue') + ':s=180x320:r=30:d=3',
      '-f', 'lavfi', '-i', 'sine=duration=1.4', '-af', 'apad=whole_dur=3', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', file]);
    const { media } = await web(base + '/media/attach', { episode: 1, shot: i, use: 'video', base64: fs.readFileSync(file).toString('base64'), operationId: 'take' + i });
    if (media.state !== 'accepted') await web(base + '/media/' + media.id + '/decide', { verdict: 'approve', operationId: 'approve' + i });
  }
  const route = base + '/delivery/1';
  const data = await web(route + '/cut-plan?timeline=1');
  assert.equal(data.sources.length, 2);
  assert.equal(data.sources[0].fps, 30);
  const plan = buildEpisodeEdit(data);
  // A suggestion can be heard without committing it. Only the requested clip is analysed.
  const evidence = await web(route + '/cut-plan?timeline=1&alignSeq=1');
  assert.equal(evidence.sources.length, 1);
  assert.ok(evidence.sources[0].alignment.speechRanges.length);
  const proposal = planEpisodeDirection({ plan, sources: [evidence.sources[0], data.sources[1]],
    instruction: '第1镜说完“别走”后停半秒，第2镜的脚步声提前0.3秒进来，整集自动混音' });
  if (evidence.sources[0].alignment.engine === 'ffmpeg-vad') {
    assert.ok(Math.abs(proposal.plan.shots[0].out - 1.9) < 0.1, JSON.stringify(proposal));
  }
  const audition = await web(route, { mode: 'preview', cutPlan: timelinePayload(proposal.plan), wait: 60 });
  assert.equal(audition.render.state, 'done', JSON.stringify(audition.render.error));
  assert.equal(audition.media.inputs.autoMix.foley, 1);
  assert.deepEqual(audition.media.inputs.autoMix.ducked, ['psy']);
  assert.equal((await web(route + '/cut-plan?timeline=1')).planDigest, data.planDigest);
  splitClip(plan, 0, 1.5);
  moveClip(plan, 2, 1);
  plan.shots[1].speed = 1.5;
  plan.shots[1].transitionIn = { type: 'dissolve', duration: 0.25 };
  plan.shots[1].audioLead = 0.2;
  const body = { cutPlan: timelinePayload(plan), expectedDigest: data.planDigest };
  const saved = await web(route + '/cut-plan', body);
  assert.equal(saved.cutPlan.timeline, true);
  assert.deepEqual((await web(route + '/cut-plan')).cutPlan.shots.map(c => c.seq), [1, 2, 1]);
  await web(route + '/cut-plan', body, 400);
  const preview = await web(route, { mode: 'preview', wait: 60 });
  assert.equal(preview.render.state, 'done', JSON.stringify(preview.render.error));
  const tl = preview.media.inputs.timeline;
  assert.deepEqual(tl.map(x => x.seq), [1, 2, 1]);
  assert.equal(tl[2].sourceStart, 1.5);
  assert.equal(tl[1].speed, 1.5);
  assert.equal(preview.media.inputs.transitionsApplied, 1);
  assert.ok(Math.abs(tl.at(-1).end - 4.75) < 0.16, JSON.stringify(tl));

  const voice = path.join(root, 'dialogue.wav'), output = path.join(root, 'split-voice.mp4');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=3', '-c:a', 'pcm_s16le', voice]);
  await renderShot({ source: { kind: 'video', file: path.join(root, '1.mp4') }, voice, timelineClip: true,
    start: 1.5, limit: 1.5, speed: 1.5, output, format: formatFor('preview') });
  const info = await probe(output);
  assert.ok(Math.abs(info.duration - 1) < 0.15, '切开的配音不应再把全句时长加到每一段');
});
