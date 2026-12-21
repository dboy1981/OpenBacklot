// Independent-shot bounded parallel execution:
// - delivery plans expose parallelNext for ready independent shots up to parallelShots (default 3)
// - tail-dependent shots (previous_tail) stay strictly ordered until their predecessor finishes
// - concurrency window, maxInitial/maxRetakes quotas, force_single and manual/sample gates are never bypassed
// - background plan-runner dispatches independent shots into concurrent isolated zero-history Cindy tasks and archives completed tasks
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';
import { DEFAULT_POLICIES, KICKOFF_PRESETS, validatePolicyPatch } from '../packages/project/policies.js';
import { locate } from '../packages/media/tools.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const value = kind => writingGuide(kind).example;

function makeMp4(dir, tag, hz = 440) {
  const file = path.join(dir, tag + '.mp4');
  execFileSync(locate().ffmpeg, [
    '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=24:duration=1',
    '-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=1`,
    '-c:v', 'libx264', '-c:a', 'aac', '-shortest', file
  ]);
  return fs.readFileSync(file).toString('base64');
}

async function setup(t, name, host = 'cindy') {
  let clock = 1_700_000_000_000;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-' + name + '-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50, presenceMs: 400, now: () => clock });
  t.after(() => svc.close().catch(() => {}));
  let rpc = 0;
  const token = svc.workspace.addHost(host);
  const agentRaw = async (tool, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name: tool, arguments: args } })
    });
    return res.json();
  };
  const agent = async (tool, args) => {
    const body = await agentRaw(tool, args);
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' },
      body: body && JSON.stringify(body)
    });
    return { status: r.status, data: await r.json() };
  };
  const projectId = (await web('/projects/create', { path: path.join(dir, '并发剧'), title: '并发剧' })).data.projectId;
  return { dir, svc, token, agent, agentRaw, web, projectId, P: `/projects/${projectId}`, advance: ms => { clock += ms; } };
}

async function seedEpisode(c, shotsSpec) {
  const { agent, web, projectId, P } = c;
  const outline = { ...value('outline'), episodes: [value('outline').episodes[0]] };
  for (const [kind, extra, v] of [
    ['outline', {}, outline],
    ['assets', {}, value('assets')],
    ['episode', { episode: 1 }, null]
  ]) {
    const r = await agent('save_content', {
      projectId, kind, ...extra,
      ...(kind === 'episode' ? { text: value('episode').script } : { value: v }),
      expectedBase: null, operationId: 'seed-' + kind
    });
    assert.ok(r.id, JSON.stringify(r.error));
    await web(`${P}/revisions/${r.id}/approve`, { operationId: 'ok-' + kind });
  }
  const baseShot = value('storyboard').shots[0];
  for (const asset of baseShot.characters) {
    await web(P + '/media/attach', { asset, use: 'portrait', base64: png });
  }
  const shots = shotsSpec.map((spec, idx) => ({
    ...baseShot,
    id: `s${idx + 1}`,
    seq: idx + 1,
    action: `第 ${idx + 1} 镜独立动作`,
    first_frame_source: spec.first_frame_source ?? 'independent',
    ...(spec.scene ? { scene: spec.scene } : {})
  }));
  const sb = await agent('save_content', {
    projectId, kind: 'storyboard', episode: 1,
    value: { shots }, expectedBase: null, operationId: 'seed-sb'
  });
  assert.ok(sb.id, JSON.stringify(sb.error));
  await web(`${P}/revisions/${sb.id}/approve`, { operationId: 'ok-sb' });
  await web(`${P}/grants`, { capability: 'video', provider: 'mcp:mivo-tool' });
  return (await agent('get_content', { projectId, kind: 'storyboard', episode: 1 })).accepted.value.shots.map(s => s.id);
}

test('parallelShots 策略默认值与范围校验正确，cinema_quality 保持严格单镜', () => {
  assert.equal(DEFAULT_POLICIES.planDefaults.parallelShots, 3);
  assert.equal(KICKOFF_PRESETS.cinema_quality.policies.planDefaults.parallelShots, 1);
  const ok = validatePolicyPatch('planDefaults', { parallelShots: 4 }, DEFAULT_POLICIES.planDefaults, m => { throw new Error(m); });
  assert.equal(ok.parallelShots, 4);
  assert.throws(() => validatePolicyPatch('planDefaults', { parallelShots: 0 }, DEFAULT_POLICIES.planDefaults, m => { throw new Error(m); }));
  assert.throws(() => validatePolicyPatch('planDefaults', { parallelShots: 7 }, DEFAULT_POLICIES.planDefaults, m => { throw new Error(m); }));
});

test('独立镜头按 parallelShots 并发预留，尾帧依赖镜与超窗/超额镜严格拦截', async t => {
  const c = await setup(t, 'parallel-guard', 'codex');
  const { agent, web, projectId, P } = c;
  // s1, s2, s3 independent; s4 depends on s3 previous_tail; s5 independent
  const ids = await seedEpisode(c, [
    { first_frame_source: 'independent' },
    { first_frame_source: 'independent' },
    { first_frame_source: 'independent' },
    { first_frame_source: 'previous_tail' },
    { first_frame_source: 'independent' }
  ]);

  const draft = await agent('production_plan', {
    projectId, action: 'propose', template: 'delivery', episode: 1, maxInitial: 5, maxRetakes: 2
  });
  const planId = draft.plan.id;
  await web(`${P}/plans/${planId}/control`, { action: 'start', runner: 'chat' });

  const st1Raw = await c.agentRaw('production_plan', { projectId, action: 'status', planId });
  const st1 = st1Raw.result.structuredContent;
  const st1Compact = JSON.parse(st1Raw.result.content[0].text);
  assert.equal(st1.maxParallel, 3);
  assert.deepEqual(st1.parallelNext.map(x => x.shot), [ids[0], ids[1], ids[2]], JSON.stringify(st1.parallelNext));
  // Compact MCP payload strips duplicated verbose instruction from parallelNext entries.
  assert.equal(st1Compact.parallelNext[0].instruction, undefined);
  assert.match(st1.guidance.message, /独立镜头并发窗口已开放/);

  const reserve = (shot, op) => agent('record_generation', {
    projectId, action: 'reserve', planId, episode: 1, shot, use: 'video', operationId: op
  });

  // 1. Shots 1, 2, 3 can all reserve concurrently
  const g1 = await reserve(ids[0], 'res-s1');
  const g2 = await reserve(ids[1], 'res-s2');
  const g3 = await reserve(ids[2], 'res-s3');
  assert.ok(g1.generation?.id, JSON.stringify(g1));
  assert.ok(g2.generation?.id, JSON.stringify(g2));
  assert.ok(g3.generation?.id, JSON.stringify(g3));

  // 2. Shot 4 (tail-dependent on s3) and Shot 5 (exceeds maxParallel=3 in-flight window) must both be blocked
  const bad4 = await reserve(ids[3], 'res-s4-early');
  const bad5 = await reserve(ids[4], 'res-s5-over-window');
  assert.equal(bad4.error?.code, 'PLAN_CURSOR', JSON.stringify(bad4));
  assert.equal(bad5.error?.code, 'PLAN_CURSOR', JSON.stringify(bad5));

  // 3. Complete s1 (attach + pass review) -> frees 1 slot -> s5 enters parallelNext and can reserve,
  //    while s4 is STILL blocked waiting for s3's tail frame
  const passShot = async (genId, tag, hz) => {
    const clip = makeMp4(c.dir, tag, hz);
    await agent('record_generation', { projectId, action: 'submitted', generationId: genId, jobId: 'job-' + tag, operationId: 'sub-' + tag });
    const m = await agent('attach_media', { projectId, generationId: genId, base64: clip, operationId: 'att-' + tag });
    const rv = await agent('record_review', {
      projectId, mediaId: m.media.id,
      checks: Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k, { conclusion: 'pass', evidence: '0.5 秒测试通过' }])),
      operationId: 'rv-' + tag
    });
    assert.equal(rv.review?.outcome, 'pass', JSON.stringify(rv));
  };
  await passShot(g1.generation.id, 's1', 330);
  const g5 = await reserve(ids[4], 'res-s5-ok');
  assert.ok(g5.generation?.id, JSON.stringify(g5));
  const stillBad4 = await reserve(ids[3], 'res-s4-still-blocked');
  assert.equal(stillBad4.error?.code, 'PLAN_CURSOR', JSON.stringify(stillBad4));

  // 4. Finish s3 -> s3 tail becomes available and 1 slot frees -> s4 can now reserve!
  await passShot(g3.generation.id, 's3', 440);
  const g4 = await reserve(ids[3], 'res-s4-unlocked');
  assert.ok(g4.generation?.id, JSON.stringify(g4));
});

test('并发窗口绝不突破 maxInitial 预算上限，且 force_single 与 parallelShots=1 强制串行', async t => {
  const c = await setup(t, 'parallel-budget', 'codex');
  const { agent, web, projectId, P } = c;
  const ids = await seedEpisode(c, [
    { first_frame_source: 'independent' },
    { first_frame_source: 'independent' },
    { first_frame_source: 'independent' }
  ]);

  // Budget maxInitial=2 while parallelShots=3 -> only 2 shots offered & reservable
  const draft = await agent('production_plan', {
    projectId, action: 'propose', template: 'delivery', episode: 1, maxInitial: 2, maxRetakes: 0
  });
  const planId = draft.plan.id;
  await web(`${P}/plans/${planId}/control`, { action: 'start', runner: 'chat' });

  const st = await agent('production_plan', { projectId, action: 'status', planId });
  assert.deepEqual(st.parallelNext.map(x => x.shot), [ids[0], ids[1]]);
  const r1 = await agent('record_generation', { projectId, action: 'reserve', planId, episode: 1, shot: ids[0], use: 'video', operationId: 'b-r1' });
  const r2 = await agent('record_generation', { projectId, action: 'reserve', planId, episode: 1, shot: ids[1], use: 'video', operationId: 'b-r2' });
  const r3 = await agent('record_generation', { projectId, action: 'reserve', planId, episode: 1, shot: ids[2], use: 'video', operationId: 'b-r3' });
  assert.ok(r1.generation?.id);
  assert.ok(r2.generation?.id);
  assert.equal(r3.error?.code, 'PLAN_CURSOR', 'maxInitial=2 时第 3 镜不得并发预留');

  // Release both and switch to force_single -> strictly 1-at-a-time
  await agent('record_generation', { projectId, action: 'release', generationId: r1.generation.id, operationId: 'b-rel1' });
  await agent('record_generation', { projectId, action: 'release', generationId: r2.generation.id, operationId: 'b-rel2' });
  const pRes = await web(`${P}/policies`, { planDefaults: { batchPolicy: 'force_single' } });
  assert.equal(pRes.status, 200, JSON.stringify(pRes.data));

  const stSingle = await agent('production_plan', { projectId, action: 'status', planId });
  assert.equal(stSingle.parallelNext, undefined);
  const badSkip = await agent('record_generation', { projectId, action: 'reserve', planId, episode: 1, shot: ids[1], use: 'video', operationId: 'b-skip-single' });
  assert.equal(badSkip.error?.code, 'PLAN_CURSOR', 'force_single 必须强制串行');
});

test('后台 plan-runner 并发派发多镜隔离零历史任务，完成后归档旧任务并补位下一镜', async t => {
  const c = await setup(t, 'parallel-runner', 'cindy');
  const { agent, web, token, projectId, P } = c;
  const runner = body => fetch(c.svc.url + '/api/cindy-runner', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }).then(r => r.json());
  const ids = await seedEpisode(c, [
    { first_frame_source: 'independent' },
    { first_frame_source: 'independent' },
    { first_frame_source: 'independent' }
  ]);
  const pRes = await web(`${P}/policies`, { planDefaults: { parallelShots: 2, runMode: 'background' } });
  assert.equal(pRes.status, 200, JSON.stringify(pRes.data));

  const draft = await agent('production_plan', {
    projectId, action: 'propose', template: 'delivery', episode: 1, maxInitial: 3, maxRetakes: 1
  });
  const planId = draft.plan.id;
  await runner({ action: 'poll' });
  await web(`${P}/plans/${planId}/control`, { action: 'start', runner: 'cindy' });

  // 1. Poll yields 2 concurrent create commands for shot 1 and shot 2 with distinct requestKeys & keys
  const poll1 = await runner({ action: 'poll' });
  assert.equal(poll1.commands.length, 2, JSON.stringify(poll1.commands));
  assert.deepEqual(poll1.commands.map(cmd => cmd.shot), [ids[0], ids[1]]);
  assert.equal(poll1.commands[0].phase, 'create');
  assert.equal(poll1.commands[1].phase, 'create');
  assert.notEqual(poll1.commands[0].requestKey, poll1.commands[1].requestKey);
  assert.notEqual(poll1.commands[0].key, poll1.commands[1].key);

  // 2. Drive both workers through create -> get -> send -> watch
  const driveToWatch = async (cmd, idx) => {
    const a1 = await runner({ action: 'ack', projectId, planId, key: cmd.key, phase: 'create', taskId: `task-${idx}` });
    assert.equal(a1.next?.phase, 'get');
    const a2 = await runner({ action: 'ack', projectId, planId, key: a1.next.key, phase: 'get', revision: 1 });
    assert.equal(a2.next?.phase, 'send');
    const a3 = await runner({ action: 'ack', projectId, planId, key: a2.next.key, phase: 'send', runId: `run-${idx}` });
    assert.equal(a3.next, undefined);
    return a2.next.key;
  };
  const key1 = await driveToWatch(poll1.commands[0], 1);
  const key2 = await driveToWatch(poll1.commands[1], 2);

  const statusRunning = await agent('production_plan', { projectId, action: 'status', planId, includeDetails: true });
  assert.equal(statusRunning.runner.activeWorkers, 2);
  assert.match(statusRunning.runner.message, /2 镜并行/);

  // 3. Finish shot 1 completely (reserve -> submit -> attach -> pass review) and complete worker 1
  const clip1 = makeMp4(c.dir, 'run-s1', 330);
  const g1 = await agent('record_generation', { projectId, action: 'reserve', planId, episode: 1, shot: ids[0], use: 'video', operationId: 'pr-r1' });
  await agent('record_generation', { projectId, action: 'submitted', generationId: g1.generation.id, jobId: 'job-pr1', operationId: 'pr-sub1' });
  const m1 = await agent('attach_media', { projectId, generationId: g1.generation.id, base64: clip1, operationId: 'pr-att1' });
  await agent('record_review', {
    projectId, mediaId: m1.media.id,
    checks: Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k, { conclusion: 'pass', evidence: '0.5 秒测试通过' }])),
    operationId: 'pr-rv1'
  });
  await runner({ action: 'ack', projectId, planId, key: key1, phase: 'watch', status: 'completed' });

  // 4. Next poll keeps worker 2 in watch AND dispatches shot 3 into a fresh worker while retiring task-1!
  const poll2 = await runner({ action: 'poll' });
  assert.equal(poll2.commands.length, 2, JSON.stringify(poll2.commands));
  const w2Cmd = poll2.commands.find(cmd => cmd.shot === ids[1]);
  const w3Cmd = poll2.commands.find(cmd => cmd.shot === ids[2]);
  assert.equal(w2Cmd?.phase, 'watch');
  assert.equal(w2Cmd?.key, key2);
  assert.equal(w3Cmd?.phase, 'create');
  assert.equal(w3Cmd?.retireTaskId, 'task-1', '已完成的并发 worker 任务应随新派发一起归档');
  assert.notEqual(w3Cmd?.requestKey, poll1.commands[0].requestKey);
  assert.notEqual(w3Cmd?.requestKey, poll1.commands[1].requestKey);
});
