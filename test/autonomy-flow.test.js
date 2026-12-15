import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startService } from '../apps/service/server.js';
import { locate } from '../packages/media/tools.js';
import { writingGuide } from '../packages/production/guides.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const mp4 = tag => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(12), Buffer.from('mdat-' + tag.repeat(64))]).toString('base64');

async function setup(t, name, opts = {}) {
  let clock = 1_700_000_000_000;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-' + name + '-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50, presenceMs: 400, now: () => clock, ...opts });
  t.after(() => svc.close().catch(() => {}));
  let rpc = 0;
  const token = svc.workspace.addHost('cindy');
  const agent = async (tool, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name: tool, arguments: args } })
    });
    const body = await res.json();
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
  const projectId = (await web('/projects/create', { path: path.join(dir, '作品'), title: '自主优化' })).data.projectId;
  return { dir, svc, token, agent, web, projectId, P: `/projects/${projectId}`, advance: ms => { clock += ms; } };
}

test('对话端授权与计划代办：批量授权、启动计划、退回版本、追加额度与重试 runner', async t => {
  const { agent, web, svc, token, projectId, P } = await setup(t, 'delegate');
  const value = kind => writingGuide(kind).example;

  // 1. 一次批量授权 image + video，不需去网页设置页点勾选
  const granted = await agent('manage_project', {
    projectId, action: 'grant_routing',
    grants: [
      { capability: 'image', provider: 'mcp:mivo-tool' },
      { capability: 'video', provider: 'mcp:mivo-tool' }
    ],
    userConfirmation: '允许把出图和出片材料发给 mivo-tool。',
    operationId: 'grant-both'
  });
  assert.equal(granted.effective.image.ok, true);
  assert.equal(granted.effective.video.ok, true);

  // 2. 起草计划并在对话里确认启动（含 runner=cindy）和调整额度
  const draft = await agent('production_plan', { projectId, action: 'propose', template: 'episode', episode: 1 });
  assert.equal(draft.plan.state, 'draft');
  assert.equal((await agent('production_plan', { projectId, action: 'confirm', controlAction: 'start', planId: draft.plan.id, operationId: 'missing-conf' })).error.code, 'INVALID');

  const started = await agent('production_plan', {
    projectId, action: 'confirm', controlAction: 'start', planId: draft.plan.id,
    runner: 'cindy', maxCalls: 6, userConfirmation: '按建议上限开始，交给 Cindy 自动续跑。', operationId: 'start-1'
  });
  assert.equal(started.plan.state, 'running');
  assert.equal(started.runner.enabled, true);

  const raised = await agent('production_plan', {
    projectId, action: 'confirm', controlAction: 'limits', planId: draft.plan.id,
    maxCalls: 8, userConfirmation: '上限加到 8。', operationId: 'limit-1'
  });
  assert.equal(raised.plan.maxCalls, 8);

  // Runner 卡住后也可以在对话确认重试
  const runner = body => fetch(svc.url + '/api/cindy-runner', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body)
  }).then(r => r.json());
  const [c1] = (await runner({ action: 'poll' })).commands;
  await runner({ ...c1, action: 'ack', error: '权限拒绝', code: 'FAILED' });
  assert.ok((await web(`${P}/plans/${draft.plan.id}`)).data.runner.error);
  const retried = await agent('production_plan', {
    projectId, action: 'confirm', controlAction: 'retry_runner', planId: draft.plan.id,
    userConfirmation: '问题已处理，重试当前步。', operationId: 'retry-1'
  });
  assert.equal(retried.runner.error, null);

  // 3. approve_version 支持 verdict=reject 退回文字版本
  const out = await agent('save_content', { kind: 'outline',  projectId, value: value('outline'), expectedBase: null, operationId: 'out-1' });
  const rejected = await agent('approve_version', {
    projectId, type: 'content', versionId: out.id, verdict: 'reject',
    note: '节奏太慢，第一集提前入题', userConfirmation: '这版先退回，第一集提前入题。', operationId: 'rej-out-1'
  });
  assert.equal(rejected.state, 'rejected');
  assert.equal(rejected.review.note, '节奏太慢，第一集提前入题');
});

test('规则通过自动推进（prepare）、瞬时失败豁免与视频返修上下文', { skip: !locate().ffmpeg || !locate().ffprobe }, async t => {
  const { dir, agent, web, projectId, P } = await setup(t, 'autoadvance');
  const value = kind => writingGuide(kind).example;

  // 开启 autoAdvance（自动推进 + 瞬时失败豁免）
  const auto = await agent('manage_project', {
    projectId, action: 'set_autonomy',
    options: { autoAdvance: true, exemptTransient: true },
    userConfirmation: '规则检查通过的中间环节自动推进，限流超时不扣次数。',
    operationId: 'auto-on'
  });
  assert.equal(auto.automationOptions.autoAdvance, true);
  assert.equal(auto.automationOptions.exemptTransient, true);

  // prepare 计划自动把大纲 -> 设定库 -> 第 1 集剧本推到待审分镜，不再每步卡住
  const prep = await agent('production_plan', { projectId, action: 'propose', template: 'prepare', autoAdvance: true });
  await agent('production_plan', {
    projectId, action: 'confirm', controlAction: 'start', planId: prep.plan.id, maxCalls: 10,
    userConfirmation: '开始补齐文字素材。', operationId: 'start-prep'
  });

  // 模拟 Agent 依次领取并交回大纲、设定库、剧本
  for (const [kind, payload] of [
    ['outline', JSON.stringify(value('outline'))],
    ['assets', JSON.stringify(value('assets'))],
    ['episode', value('episode').script]
  ]) {
    const claim = await agent('manage_tasks', { action: 'claim',  projectId });
    assert.equal(claim.task.kind, kind);
    await agent('complete_task', {
      projectId, taskId: claim.task.id, leaseToken: claim.leaseToken,
      inputBase: claim.context.inputBase, content: payload, operationId: 'done-' + kind
    });
    // status 触发 autoAdvance：规则通过的中间稿直接推进并派出下一步
    await agent('production_plan', { projectId, action: 'status', planId: prep.plan.id });
  }
  assert.ok((await agent('get_content', { kind: 'outline',  projectId })).accepted, '大纲应已自动推进');
  assert.ok((await agent('get_content', { kind: 'assets',  projectId })).accepted, '设定库应已自动推进');
  assert.ok((await agent('get_content', { kind: 'episode',  projectId, episode: 1 })).accepted, '第 1 集剧本应已自动推进');
  const nextClaim = await agent('manage_tasks', { action: 'claim',  projectId });
  assert.equal(nextClaim.task.kind, 'storyboard', '自动推进应直接派出分镜任务');

  // 准备分镜并测试瞬时重试豁免 + 视频失败返修
  const baseShot = value('storyboard').shots[0];
  for (const asset of baseShot.characters) {
    await web(P + '/media/attach', { asset, use: 'portrait', base64: png });
  }
  const sb = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots: [{ ...baseShot, seq: 1 }] }, expectedBase: null, operationId: 'sb-1' });
  await web(`${P}/revisions/${sb.id}/approve`, { operationId: 'ok-sb' });
  await agent('manage_project', {
    projectId, action: 'grant_routing', grants: [{ capability: 'video', provider: 'mcp:mivo-tool' }],
    userConfirmation: '允许出片。', operationId: 'grant-vid'
  });
  const shotId = (await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 })).accepted.value.shots[0].id;

  // 2 次瞬时失败（retryable=true）不消耗 3 次自主额度
  for (const n of [1, 2]) {
    const r = await agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: shotId, use: 'video', operationId: 'tr-' + n });
    const f = await agent('record_generation', { projectId, action: 'failed', generationId: r.generation.id, reason: '限流，请稍后重试', operationId: 'tf-' + n });
    assert.equal(f.generation.retryable, true);
    assert.equal(f.budget.remaining, 3);
    assert.equal(f.budget.transientRetries, n);
  }
  // 第 3 次瞬时失败封顶（最多豁免 2 次），开始扣减 1 次
  const r3 = await agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: shotId, use: 'video', operationId: 'tr-3' });
  const f3 = await agent('record_generation', { projectId, action: 'failed', generationId: r3.generation.id, reason: 'timeout', operationId: 'tf-3' });
  assert.equal(f3.budget.remaining, 2);

  // 视频审片失败也返回 repair，且 prepare_generation(repairMediaId) 带入失败意见
  const failFile = path.join(dir, 'fail.mp4');
  execFileSync(locate().ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=24:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', failFile]);
  const rOk = await agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: shotId, use: 'video', operationId: 'vr-1' });
  const att = await agent('attach_media', { projectId, generationId: rOk.generation.id, base64: fs.readFileSync(failFile).toString('base64'), operationId: 'va-1' });
  const checks = Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k, {
    conclusion: k === 'action' ? 'fail' : 'pass',
    evidence: k === 'action' ? '0.5 秒：人物动作僵硬未走过门槛' : '0.2 秒正常'
  }]));
  const rev = await agent('record_review', { projectId, mediaId: att.media.id, checks, note: '让角色真正跨过门槛' });
  assert.equal(rev.review.outcome, 'fail');
  assert.equal(rev.repair.repairMediaId, att.media.id);
  const repairPrep = await agent('prepare_generation', rev.repair);
  assert.match(repairPrep.request.prompt, /让角色真正跨过门槛/);
});

test('缺失定妆照与超时预留在计划内由 Agent 接力自愈，及备选路线降级', async t => {
  const { agent, web, svc, projectId, P, advance } = await setup(t, 'self-heal', { staleReserveMs: 1000 });
  await web(`${P}/policies`, { assetPrepPolicy: { ownAssets: 'ai', castReview: 'auto' } }); // 图片全部由 AI 生成，审片通过即用于出片
  const value = kind => writingGuide(kind).example;

  // 1. 路由备选与不可用自动降级
  const offToken = svc.workspace.addHost('offline-host');
  await agent('report_host', {
    host: 'cindy', executionLocation: 'local', supports: { sessionClaim: true },
    catalog: { image: [{ id: 'backup/img', providerId: 'bp', name: 'Backup Img', location: 'local' }] }
  });
  await web('/routing', {
    scope: 'project', projectId, capability: 'image',
    value: {
      method: 'host-model', host: 'offline-host', modelId: 'x', providerId: 'px',
      backups: [{ method: 'host-model', host: 'cindy', modelId: 'backup/img', providerId: 'bp' }]
    }
  });
  const resolved = await agent('manage_project', { action: 'routing',  projectId, capability: 'image' });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.source, 'backup');
  assert.equal(resolved.route.modelId, 'backup/img');
  assert.ok(resolved.fallbackFrom);
  assert.ok(offToken);

  // 2. 计划内缺定妆照时，不再硬阻塞，而是返回 next.action = prepare_reference；传入审片通过定妆照即自动放行
  for (const [tool, kind, extra] of [['save_content', 'outline', { kind: 'outline' }], ['save_content', 'assets', { kind: 'assets' }], ['save_content', 'episode', { kind: 'episode', episode: 1 }]]) {
    const r = await agent(tool, { projectId, ...extra, ...(kind === 'episode' ? { text: value('episode').script } : { value: value(kind) }), expectedBase: null, operationId: kind });
    await web(`${P}/revisions/${r.id}/approve`, { operationId: 'ok-' + kind });
  }
  const baseShot = value('storyboard').shots[0];
  const sb = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots: [{ ...baseShot, seq: 1 }] }, expectedBase: null, operationId: 'sb-1' });
  await web(`${P}/revisions/${sb.id}/approve`, { operationId: 'ok-sb' });
  await agent('manage_project', {
    projectId, action: 'grant_routing',
    grants: [{ capability: 'video', provider: 'mcp:mivo-tool' }, { capability: 'image', provider: 'mcp:mivo-tool' }],
    userConfirmation: '允许出图出片。', operationId: 'grant-all'
  });

  const deliv = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1 });
  await agent('production_plan', {
    projectId, action: 'confirm', controlAction: 'start', planId: deliv.plan.id,
    userConfirmation: '开始整集托管。', operationId: 'start-deliv'
  });
  const st1 = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(st1.next?.action, 'prepare_reference');
  assert.equal(st1.next?.tool, 'prepare_generation');

  // 给所有出场角色登记审片通过的定妆照候选（不点采纳），整集托管应直接继续到 generate
  for (const [idx, asset] of baseShot.characters.entries()) {
    const att = await agent('attach_media', { projectId, asset, use: 'portrait', base64: png, operationId: 'p-' + idx });
    await agent('record_review', { projectId, mediaId: att.media.id, checks: { image: { conclusion: 'pass', evidence: '定妆照符合设定' } } });
  }
  const st2 = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(st2.next?.action, 'generate');

  // 3. 超时预留归为 owner='agent'，Agent 自己 release 后即可退回额度并继续
  const shotId = (await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 })).accepted.value.shots[0].id;
  const gStale = (await agent('record_generation', { projectId, action: 'reserve', planId: deliv.plan.id, episode: 1, shot: shotId, use: 'video', operationId: 'stale-1' })).generation;
  advance(2000);
  const gPlan = await agent('get_plan', { projectId });
  const staleBlocker = gPlan.blockers.find(b => b.reason === 'stale_reserved');
  assert.equal(staleBlocker.owner, 'agent');
  const st3 = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(st3.next?.action, 'reconcile');
  assert.equal(st3.next?.generationId, gStale.id);

  const released = await agent('record_generation', { projectId, action: 'release', generationId: gStale.id, reason: '核对未下单', operationId: 'rel-1' });
  assert.equal(released.generation.state, 'released');
  assert.equal(released.budget.remaining, 3);
  assert.equal((await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id })).next?.action, 'generate');
});

test('一致率达标（>=10 组且 >=80%）后，autoAdopt 自动采纳常规审片通过镜头', { skip: !locate().ffmpeg || !locate().ffprobe }, async t => {
  const { dir, agent, web, projectId, P } = await setup(t, 'autoadopt');
  const value = kind => writingGuide(kind).example;
  for (const [tool, kind, extra] of [['save_content', 'outline', { kind: 'outline' }], ['save_content', 'assets', { kind: 'assets' }], ['save_content', 'episode', { kind: 'episode', episode: 1 }]]) {
    const r = await agent(tool, { projectId, ...extra, ...(kind === 'episode' ? { text: value('episode').script } : { value: value(kind) }), expectedBase: null, operationId: kind });
    await web(`${P}/revisions/${r.id}/approve`, { operationId: 'ok-' + kind });
  }
  const baseShot = value('storyboard').shots[0];
  for (const asset of baseShot.characters) await web(P + '/media/attach', { asset, use: 'portrait', base64: png });
  const shots = Array.from({ length: 12 }, (_, i) => ({ ...baseShot, seq: i + 1, duration: 1 }));
  const sb = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots }, expectedBase: null, operationId: 'sb-1' });
  await web(`${P}/revisions/${sb.id}/approve`, { operationId: 'ok-sb' });
  const ids = (await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 })).accepted.value.shots.map(s => s.id);

  await agent('manage_project', {
    projectId, action: 'set_autonomy', options: { autoAdopt: true },
    userConfirmation: '一致率达标后自动采纳常规镜头。', operationId: 'adopt-on'
  });

  const clip = tag => {
    const file = path.join(dir, tag + '.mp4');
    execFileSync(locate().ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=24:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', file]);
    return fs.readFileSync(file).toString('base64');
  };
  const b64 = clip('ok');
  const passChecks = Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k, { conclusion: 'pass', evidence: '0.3 秒测试画面与声音' }]));

  // 前 10 镜：Agent 审片 pass，用户全部采纳 -> 攒够 10 组 100% 一致率
  for (let i = 0; i < 10; i++) {
    const m = await agent('attach_media', { projectId, episode: 1, shot: ids[i], use: 'video', base64: b64, operationId: 'att-' + i });
    const rv = await agent('record_review', { projectId, mediaId: m.media.id, checks: passChecks });
    assert.equal(rv.autoAdopted, undefined, '未满 10 组时不自动采纳');
    await web(`${P}/media/${m.media.id}/decide`, { verdict: 'approve', operationId: 'user-' + i });
  }
  const routing = await agent('manage_project', { action: 'routing',  projectId });
  assert.equal(routing.autonomy.mayAdopt, true);
  assert.equal(routing.autonomy.rate, 100);

  // 第 11 镜：Agent 审片 pass 后自动采纳
  const m11 = await agent('attach_media', { projectId, episode: 1, shot: ids[10], use: 'video', base64: b64, operationId: 'att-10' });
  const rv11 = await agent('record_review', { projectId, mediaId: m11.media.id, checks: passChecks });
  assert.equal(rv11.autoAdopted, true);
  assert.equal(rv11.media.state, 'accepted');
  assert.equal(rv11.media.decision.actor, 'agent:autonomy');
});
