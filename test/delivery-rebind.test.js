import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startService } from '../apps/service/server.js';
import { locate } from '../packages/media/tools.js';
import { writingGuide } from '../packages/production/guides.js';
import { syncPromptImageTags, submissionMark } from '../packages/production/shot-prompt-template.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function setup(t, name) {
  let clock = 1_700_000_000_000;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-' + name + '-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50, presenceMs: 400, now: () => clock });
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
  const runner = async body => {
    const r = await fetch(svc.url + '/api/cindy-runner', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    return r.json();
  };
  const poll = async () => (await runner({ action: 'poll' })).commands;
  const projectId = (await web('/projects/create', { path: path.join(dir, '作品'), title: '绑定自愈' })).data.projectId;
  return { dir, svc, token, agent, web, runner, poll, projectId, P: `/projects/${projectId}` };
}

test('整集托管绑定候选设定过期、采纳或增补条目后自动修正，不触发 board_changed', async t => {
  const { agent, web, projectId, P } = await setup(t, 'rebind-assets');
  await web(`${P}/policies`, { assetPrepPolicy: { ownAssets: 'ai', castReview: 'auto' } }); // 图片全部由 AI 生成，审片通过即用于出片
  const value = kind => writingGuide(kind).example;

  const outline = await agent('save_content', { kind: 'outline',  projectId, value: value('outline'), expectedBase: null, operationId: 'out-1' });
  await web(`${P}/revisions/${outline.id}/approve`, { operationId: 'ok-out' });
  const ep = await agent('save_content', { kind: 'episode',  projectId, episode: 1, text: value('episode').script, expectedBase: null, operationId: 'ep-1' });
  await web(`${P}/revisions/${ep.id}/approve`, { operationId: 'ok-ep' });
  await agent('manage_project', {
    projectId, action: 'grant_routing',
    grants: [{ capability: 'video', provider: 'mcp:mivo-tool' }, { capability: 'image', provider: 'mcp:mivo-tool' }],
    userConfirmation: '允许出图出片。', operationId: 'grants'
  });

  // 设定候选 a1，之后采纳另一个候选 a2（导致 a1 变为 stale）
  const baseAssets = value('assets');
  const a1 = await agent('save_content', { kind: 'assets',  projectId, value: baseAssets, expectedBase: null, operationId: 'a1' });
  const deliv = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1 });
  await agent('production_plan', {
    projectId, action: 'confirm', controlAction: 'start', planId: deliv.plan.id,
    userConfirmation: '启动托管。', operationId: 'start'
  });
  const baseShot = value('storyboard').shots[0];
  const sb = await agent('save_content', { kind: 'storyboard', 
    projectId, episode: 1, value: { shots: [{ ...baseShot, seq: 1 }] },
    expectedBase: null, operationId: 'sb-1'
  });
  await agent('production_plan', {
    projectId, action: 'bind_board', planId: deliv.plan.id,
    scriptRevision: ep.id, revisionId: sb.id, assetsRevisionId: a1.id
  });

  // 模拟用户先提交并采纳新设定 a2（原 a1 变为 stale）
  const updatedAssets = baseAssets.map((a, i) => i === 0 ? { ...a, description: a.description + '（正式修订版）' } : a);
  const a2 = await agent('save_content', { kind: 'assets',  projectId, value: updatedAssets, expectedBase: null, operationId: 'a2' });
  await web(`${P}/revisions/${a2.id}/approve`, { operationId: 'ok-a2' });
  assert.equal((await agent('get_content', { kind: 'revision',  projectId, revisionId: a1.id })).state, 'stale');

  // 刷新状态：应自动重绑到 a2，不再报 board_changed
  const st = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(st.blockers.length, 0);
  assert.equal(st.plan.spec.assetsRevisionId, a2.id);
  assert.equal(st.next?.action, 'prepare_reference');
  assert.equal(st.next?.args?.assetsRevisionId, a2.id);

  // 候选分镜依赖缺失人物条目时先导回 storyboard 修订，补回条目后自动恢复出图；
  // 若分镜已采纳，缺失设定条目则直接进入 prepare_reference(get_assets) 并携带最新 assetsRevisionId
  const missingChar = baseShot.characters[0];
  const a3 = await agent('save_content', { kind: 'assets', 
    projectId, value: baseAssets.filter(x => x.name !== missingChar), expectedBase: a2.id, operationId: 'a3'
  });
  const stNeedBoardFix = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(stNeedBoardFix.plan.spec.assetsRevisionId, a3.id);
  assert.equal(stNeedBoardFix.next?.action, 'storyboard');
  assert.equal(stNeedBoardFix.next?.assetsRevisionId, a3.id);

  // 采纳当前分镜 sb 并保持缺少人物的设定 a3：此时走向 prepare_reference(get_assets)
  await web(`${P}/revisions/${sb.id}/approve`, { operationId: 'ok-sb' });
  const stMissing = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(stMissing.plan.spec.assetsRevisionId, a3.id);
  assert.equal(stMissing.next?.action, 'prepare_reference');
  assert.equal(stMissing.next?.tool, 'get_content', { kind: 'assets' });
  assert.equal(stMissing.next?.args?.assetsRevisionId, a3.id);

  const missingAssetDef = baseAssets.find(x => x.name === missingChar);
  const a4 = await agent('save_content', { kind: 'assets',  projectId, asset: missingAssetDef, expectedBase: a3.id, operationId: 'a4' });
  const stHealed = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(stHealed.plan.spec.assetsRevisionId, a4.id);
  assert.equal(stHealed.next?.tool, 'prepare_generation');
  assert.notEqual(stHealed.next?.key, stMissing.next?.key);
});

test('托管续跑中修改分镜与增删镜头自动重绑且保留已成片镜头，prepare_reference 多阶段 key 不冲突', async t => {
  const { dir, agent, web, runner, poll, projectId, P } = await setup(t, 'rebind-board');
  await web(`${P}/policies`, { assetPrepPolicy: { ownAssets: 'ai', castReview: 'auto' } }); // 图片全部由 AI 生成，审片通过即用于出片
  const value = kind => writingGuide(kind).example;

  await agent('report_host', {
    host: 'cindy', executionLocation: 'local', supports: { sessionClaim: true, autoClaim: true },
    catalog: { video: [{ id: 'vid', providerId: 'p', name: 'Vid', location: 'local' }] }
  });
  const outline = await agent('save_content', { kind: 'outline',  projectId, value: value('outline'), expectedBase: null, operationId: 'out-1' });
  await web(`${P}/revisions/${outline.id}/approve`, { operationId: 'ok-out' });
  const baseAssets = value('assets');
  const assetsRev = await agent('save_content', { kind: 'assets',  projectId, value: baseAssets, expectedBase: null, operationId: 'a1' });
  await web(`${P}/revisions/${assetsRev.id}/approve`, { operationId: 'ok-a1' });
  const ep = await agent('save_content', { kind: 'episode',  projectId, episode: 1, text: value('episode').script, expectedBase: null, operationId: 'ep-1' });
  await web(`${P}/revisions/${ep.id}/approve`, { operationId: 'ok-ep' });
  await agent('manage_project', {
    projectId, action: 'grant_routing',
    grants: [{ capability: 'video', provider: 'mcp:mivo-tool' }, { capability: 'image', provider: 'mcp:mivo-tool' }],
    userConfirmation: '允许出图出片。', operationId: 'grants'
  });

  const deliv = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1 });
  await agent('production_plan', {
    projectId, action: 'confirm', controlAction: 'start', planId: deliv.plan.id,
    runner: 'cindy', userConfirmation: '启动 Cindy 托管。', operationId: 'start-cindy'
  });

  const shots = value('storyboard').shots;
  const sb1 = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots }, expectedBase: null, operationId: 'sb-1' });
  await agent('production_plan', {
    projectId, action: 'bind_board', planId: deliv.plan.id,
    scriptRevision: ep.id, revisionId: sb1.id, assetsRevisionId: assetsRev.id
  });

  // 验证 prepare_reference 子阶段 key 各不相同：generate -> review -> repair -> review
  const runTurn = async workFn => {
    const [cmd] = await poll();
    if (cmd.phase === 'create') {
      await runner({ ...cmd, action: 'ack', taskId: 't1' });
      const [g] = await poll();
      await runner({ ...g, action: 'ack', revision: 1 });
    } else {
      assert.equal(cmd.phase, 'get');
      await runner({ ...cmd, action: 'ack', revision: 2 });
    }
    const [s] = await poll();
    await runner({ ...s, action: 'ack', runId: 'r-' + s.key });
    await workFn();
    const [w] = await poll();
    await runner({ ...w, action: 'ack', status: 'completed' });
  };
  const charName = shots[0].characters[0];

  // 回合1：登记一张候选图（未审片）并结束本轮；下一轮应拿到 inspect_review_media 且 key 不同，不报 runner_error
  let pAtt1;
  await runTurn(async () => {
    const pGen1 = await agent('record_generation', { projectId, asset: charName, use: 'portrait', action: 'reserve', operationId: 'pg1' });
    pAtt1 = await agent('attach_media', { projectId, generationId: pGen1.generation.id, base64: png, operationId: 'pa1' });
  });

  const stReviewRef = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(stReviewRef.next?.action, 'prepare_reference');
  assert.equal(stReviewRef.next?.tool, 'inspect_review_media');

  // 回合2：审片不通过；下一轮应拿到 repair 准备且 key 不同，仍不报 runner_error
  await runTurn(async () => {
    await agent('record_review', {
      projectId, mediaId: pAtt1.media.id,
      checks: { image: { conclusion: 'fail', evidence: '定妆照比例不对' } }, note: '重做定妆照'
    });
  });

  const [c3] = await poll();
  assert.equal(c3.phase, 'get');
  const stRepairRef = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(stRepairRef.next?.action, 'prepare_reference');
  assert.equal(stRepairRef.next?.tool, 'prepare_generation');
  assert.ok(stRepairRef.next?.args?.repairMediaId);
  assert.notEqual(stRepairRef.next?.key, stReviewRef.next?.key);
  assert.equal((await web(`${P}/plans/${deliv.plan.id}`)).data.runner.error, null);

  // 为所有需要定妆照的角色补齐审片通过的图片
  for (const [idx, name] of [...new Set(shots.flatMap(s => s.characters || []))].entries()) {
    const g = await agent('record_generation', { projectId, asset: name, use: 'portrait', action: 'reserve', operationId: 'okp-g-' + idx });
    const a = await agent('attach_media', { projectId, generationId: g.generation.id, base64: png, operationId: 'okp-a-' + idx });
    await agent('record_review', { projectId, mediaId: a.media.id, checks: { image: { conclusion: 'pass', evidence: '定妆照通过' } } });
  }

  // 第 1 镜生成一段通过审片的视频
  const validMp4 = path.join(dir, 'ok.mp4');
  execFileSync(locate().ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=24:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', validMp4]);
  const s1Id = (await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id })).next.shot;
  const vRes = await agent('record_generation', { projectId, planId: deliv.plan.id, episode: 1, shot: s1Id, use: 'video', action: 'reserve', operationId: 'v1' });
  const vAtt = await agent('attach_media', { projectId, generationId: vRes.generation.id, base64: fs.readFileSync(validMp4).toString('base64'), operationId: 'va1' });
  await agent('record_review', {
    projectId, mediaId: vAtt.media.id,
    checks: Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(k => [k, { conclusion: 'pass', evidence: '0.2 秒画面和动作符合' }]))
  });

  // 在自动续跑过程中，Agent 自己修改了后续镜头的分镜内容并新增一镜（或改第 2 镜动作）
  const targetSeq = shots.length >= 2 ? 2 : 1;
  const sbEdited = await agent('edit_storyboard', { action: 'patch', 
    projectId, episode: 1, seq: targetSeq,
    patch: { action: shots[targetSeq - 1].action + '（镜头微调细节）' },
    expectedBase: sb1.id, operationId: 'sb-edit-1'
  });
  assert.ok(sbEdited.id && sbEdited.id !== sb1.id);

  // 查询 status：应自动重绑到 sbEdited.id，不报 board_changed/scope 阻断，且第 1 镜仍保持 done（若改的是第 2 镜）
  const stAfterEdit = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(stAfterEdit.blockers.length, 0);
  assert.equal(stAfterEdit.plan.spec.boardRevision, sbEdited.id);
  if (shots.length >= 2) assert.equal(stAfterEdit.steps[0].state, 'done');

  // 如果原本绑定的是旧分镜，之后用户直接采纳了更新版分镜 sb3（使 sbEdited 变为 stale），也会自动切换到 sb3
  const sb3 = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots: [...shots, { ...shots[0], seq: shots.length + 1, action: '新增尾声镜头' }] }, expectedBase: null, operationId: 'sb-3' });
  await web(`${P}/revisions/${sb3.id}/approve`, { operationId: 'ok-sb3' });
  const stAdopted = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(stAdopted.blockers.length, 0);
  assert.equal(stAdopted.plan.spec.boardRevision, sb3.id);
  assert.equal(stAdopted.plan.spec.throughSeq, shots.length + 1);
  assert.equal(stAdopted.steps.length, shots.length + 1);
  if (shots.length >= 2) assert.equal(stAdopted.steps[0].state, 'done');

  // 在已采纳 sb3 上调用 bind_board 显式重绑新候选 sb4 也应成功
  const sb4 = await agent('edit_storyboard', { action: 'patch', 
    projectId, episode: 1, seq: 2, patch: { action: shots[1]?.action ? shots[1].action + '（再次微调）' : '第2镜微调' },
    expectedBase: sb3.id, operationId: 'sb-4'
  });
  const rebound = await agent('production_plan', {
    projectId, action: 'bind_board', planId: deliv.plan.id, scriptRevision: ep.id, revisionId: sb4.id
  });
  assert.equal(rebound.plan.spec.boardRevision, sb4.id);
});

test('分镜候选被退回时托管计划交回 storyboard 修复，重提有效候选后自动接续', async t => {
  const { agent, web, projectId, P } = await setup(t, 'rebind-rejected-board');
  await web(`${P}/policies`, { assetPrepPolicy: { ownAssets: 'ai', castReview: 'auto' } }); // 图片全部由 AI 生成，审片通过即用于出片
  const value = kind => writingGuide(kind).example;

  const outline = await agent('save_content', { kind: 'outline',  projectId, value: value('outline'), expectedBase: null, operationId: 'out-1' });
  await web(`${P}/revisions/${outline.id}/approve`, { operationId: 'ok-out' });
  const assets = await agent('save_content', { kind: 'assets',  projectId, value: value('assets'), expectedBase: null, operationId: 'a1' });
  await web(`${P}/revisions/${assets.id}/approve`, { operationId: 'ok-a1' });
  const ep = await agent('save_content', { kind: 'episode',  projectId, episode: 1, text: value('episode').script, expectedBase: null, operationId: 'ep-1' });
  await web(`${P}/revisions/${ep.id}/approve`, { operationId: 'ok-ep' });
  await agent('manage_project', {
    projectId, action: 'grant_routing',
    grants: [{ capability: 'video', provider: 'mcp:mivo-tool' }, { capability: 'image', provider: 'mcp:mivo-tool' }],
    userConfirmation: '允许出图出片。', operationId: 'grants'
  });

  const deliv = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1 });
  await agent('production_plan', {
    projectId, action: 'confirm', controlAction: 'start', planId: deliv.plan.id,
    userConfirmation: '启动。', operationId: 'start'
  });
  const shots = value('storyboard').shots;
  const sb1 = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots }, expectedBase: null, operationId: 'sb-1' });
  await agent('production_plan', {
    projectId, action: 'bind_board', planId: deliv.plan.id, scriptRevision: ep.id, revisionId: sb1.id
  });

  // 用户退回分镜候选 sb1
  await web(`${P}/revisions/${sb1.id}/reject`, { note: '调整第一镜景别', operationId: 'rej-sb1' });
  const stRejected = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(stRejected.blockers.length, 0);
  assert.equal(stRejected.next?.action, 'storyboard');
  assert.equal(stRejected.next?.revisionId, sb1.id);

  // Agent 提交有效新候选 sb2 后自动恢复
  const sb2 = await agent('save_content', { kind: 'storyboard', 
    projectId, episode: 1, value: { shots: [{ ...shots[0], framing: '近景' }, ...shots.slice(1)] },
    expectedBase: null, operationId: 'sb-2'
  });
  const stRecovered = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(stRecovered.blockers.length, 0);
  assert.equal(stRecovered.plan.spec.boardRevision, sb2.id);
  assert.equal(stRecovered.next?.action, 'prepare_reference');
});

test('定妆照事后采纳引发分镜图号错误：不重复计错、开拍前自动派修并在出片时自动补全与剥离图号', async t => {
  const { agent, web, projectId, P } = await setup(t, 'auto-fix-submission-tag');
  const value = kind => writingGuide(kind).example;

  const outline = await agent('save_content', { kind: 'outline',  projectId, value: value('outline'), expectedBase: null, operationId: 'out-1' });
  await web(`${P}/revisions/${outline.id}/approve`, { operationId: 'ok-out' });
  const assets = await agent('save_content', { kind: 'assets',  projectId, value: value('assets'), expectedBase: null, operationId: 'a1' });
  await web(`${P}/revisions/${assets.id}/approve`, { operationId: 'ok-a1' });
  const ep = await agent('save_content', { kind: 'episode',  projectId, episode: 1, text: value('episode').script, expectedBase: null, operationId: 'ep-1' });
  await web(`${P}/revisions/${ep.id}/approve`, { operationId: 'ok-ep' });
  await agent('complete_task', { projectId, action: 'confirm_plan' }); // 开局确认卡先给用户看过
  await agent('manage_project', {
    projectId, action: 'kickoff_apply',
    policies: { retryPolicy: { faceRejectFallback: 'retry_no_face' } },
    grants: [{ capability: 'video', provider: 'mcp:mivo-tool', allowed: true }, { capability: 'image', provider: 'mcp:mivo-tool', allowed: true }],
    userConfirmation: '允许出图出片并开启人脸隐私拦截降级重试。', operationId: 'grants'
  });

  // 尚无定妆照时写入不含 @图片1 的提交稿：checks 应无错误，分镜得以采纳
  const shots = value('storyboard').shots;
  const charName = shots[0].characters[0];
  const tailText = shots[0].line ? `${charName} 开口说{${shots[0].line}}。` : '';
  const tailTagged = shots[0].line ? `${charName}@图片1 开口说{${shots[0].line}}。` : '';
  const barePrompt = `【Seedance提交稿】\n起幅：${charName} 站在门厅。\n${tailText}镜头停在${charName} 的脸上直到结束，门帘被风吹动。`;
  const fixedPrompt = `【Seedance提交稿】\n起幅：${charName}@图片1 站在门厅。\n${tailTagged}镜头停在${charName}@图片1 的脸上直到结束，门帘被风吹动。`;
  const sbBare = await agent('save_content', { kind: 'storyboard', 
    projectId, episode: 1, value: { shots: [{ ...shots[0], video_prompt: barePrompt }, ...shots.slice(1)] },
    expectedBase: null, operationId: 'sb-bare'
  });
  assert.equal(sbBare.checks.errors.filter(e => e.seq === 1).length, 0);
  await web(`${P}/revisions/${sbBare.id}/approve`, { operationId: 'ok-sb-bare' });

  // 事后采纳定妆照：第 1 镜应仅报 1 条 B14 错误（不再 SUBMISSION_TAG + B14 重复成 2 条）
  for (const name of shots[0].characters) {
    await web(`${P}/media/attach`, { asset: name, use: 'portrait', base64: png });
  }
  const boardAfter = await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 });
  const seq1Errors = boardAfter.checks.byShot['1']?.errors ?? [];
  assert.equal(seq1Errors.length, 1);
  assert.equal(seq1Errors[0].code, 'B14');

  // 直接准备第 1 镜出片请求时：即使分镜未改，request.prompt 也自动补全 @图片1
  const prepBare = await agent('prepare_generation', { projectId, episode: 1, shot: 1, use: 'video' });
  assert.match(prepBare.request.prompt, new RegExp(`${charName}@图片1`));

  // 启动整集托管计划：应先派给 Agent 自动修复分镜错误，不直接带着错误去拍片
  const deliv = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1 });
  await agent('production_plan', {
    projectId, action: 'confirm', controlAction: 'start', planId: deliv.plan.id,
    userConfirmation: '启动托管。', operationId: 'start'
  });
  const stNeedsFix = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(stNeedsFix.next?.action, 'storyboard');
  assert.match(stNeedsFix.next?.key ?? '', /^storyboard:auto-fix:/);

  // Agent 修复第 1 镜提示词后，计划自动重绑并继续到 generate
  const fixed = await agent('edit_storyboard', { action: 'prompt', 
    projectId, episode: 1, prompts: [{ seq: 1, video_prompt: fixedPrompt }],
    expectedBase: sbBare.id, operationId: 'fix-s1'
  });
  assert.equal(fixed.checks.byShot['1']?.errors?.length ?? 0, 0);
  const stReady = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.equal(stReady.plan.spec.boardRevision, fixed.id);
  assert.equal(stReady.next?.action, 'generate');

  // 触发人脸隐私降级 retry_no_face 时，已加的 @图片1 标记应被干净剥离
  const g1 = await agent('record_generation', {
    projectId, action: 'reserve', planId: deliv.plan.id, episode: 1, shot: 1, use: 'video', operationId: 'g-face'
  });
  await agent('record_generation', {
    projectId, action: 'failed', generationId: g1.generation.id,
    reason: 'InputImageSensitiveContentDetected.PrivacyInformation: may contain real person',
    operationId: 'g-face-fail'
  });
  const prepNoFace = await agent('prepare_generation', { projectId, episode: 1, shot: 1, use: 'video', planId: deliv.plan.id });
  assert.equal(prepNoFace.request.faceFallbackApplied, true);
  assert.equal(/@图片\d+/.test(prepNoFace.request.prompt), false);
});

test('syncPromptImageTags 保护引号对白与声源写法，并在增加多视图导致序号变化时同步重排图号', () => {
  const refs = [
    { name: '苏敏', role: 'portrait' },
    { name: '苏敏', role: 'sheet' },
    { name: '老陈', role: 'portrait' }
  ];
  const prompt = `${submissionMark}\n起幅：苏敏@图片1坐在桌边，老陈@图片2坐在对面。苏敏的笑声响起，老陈说“苏敏别动”并用{苏敏看过来}接话。`;
  const synced = syncPromptImageTags(prompt, refs);
  assert.equal(
    synced,
    `${submissionMark}\n起幅：苏敏@图片1坐在桌边，老陈@图片3坐在对面。苏敏的笑声响起，老陈@图片3说“苏敏别动”并用{苏敏看过来}接话。`
  );
});

test('一键成片（oneClickAuto）：写分镜、事后定妆照采纳与托管执行均自动补全图号且不误伤已出片镜头', { skip: !locate().ffmpeg }, async t => {
  const { dir, agent, web, projectId, P } = await setup(t, 'one-click-auto-tag-sync');
  const value = kind => writingGuide(kind).example;

  await agent('complete_task', { projectId, action: 'confirm_plan' }); // 开局确认卡先给用户看过
  await agent('manage_project', {
    projectId,
    action: 'kickoff_apply',
    draft: true,
    clearManualReview: true,
    grantEffectiveDefaults: true,
    policies: { planDefaults: { oneClickAuto: true, reviewMode: 'auto_all' } },
    grants: [
      { capability: 'video', provider: 'mcp:mivo-tool', allowed: true },
      { capability: 'image', provider: 'mcp:mivo-tool', allowed: true }
    ],
    userConfirmation: '开启一键成片全自动。',
    operationId: 'ok-one-click'
  });

  const outline = await agent('save_content', { kind: 'outline',  projectId, value: value('outline'), expectedBase: null, operationId: 'out-1' });
  assert.equal(outline.autoApproved, true);
  const assets = await agent('save_content', { kind: 'assets',  projectId, value: value('assets'), expectedBase: null, operationId: 'a1' });
  assert.equal(assets.autoApproved, true);
  const ep = await agent('save_content', { kind: 'episode',  projectId, episode: 1, text: value('episode').script, expectedBase: null, operationId: 'ep-1' });
  assert.equal(ep.autoApproved, true);

  // 1) 定妆照未就绪时提交裸角色名提交稿：无 B14 错误并自动采纳
  const shots = value('storyboard').shots;
  const charName = shots[0].characters[0];
  const tailText = shots[0].line ? `${charName} 开口说{${shots[0].line}}。` : '';
  const barePrompt = `${submissionMark}\n起幅：${charName} 站在门厅。\n${tailText}镜头停在${charName} 的脸上直到结束，门帘被风吹动。`;
  const sbBare = await agent('save_content', { kind: 'storyboard', 
    projectId,
    episode: 1,
    value: { shots: [{ ...shots[0], video_prompt: barePrompt }, ...shots.slice(1)] },
    expectedBase: null,
    operationId: 'sb-bare'
  });
  assert.equal(sbBare.autoApproved, true);
  assert.equal(sbBare.checks.errors.length, 0);

  // 2) 事后经 record_review 自动采纳定妆照/场景图：自动给分镜补齐 @图片N 并自动采纳新分镜，B14 零报错
  const portAssets = [...new Set([...(shots[0].characters ?? []), shots[0].scene].filter(Boolean))];
  for (const [idx, assetName] of portAssets.entries()) {
    const portCand = await agent('attach_media', { projectId, asset: assetName, use: 'portrait', base64: png, operationId: 'port-' + idx });
    const portRev = await agent('record_review', {
      projectId,
      mediaId: portCand.media.id,
      method: 'host-evidence',
      checks: { image: { conclusion: 'pass', evidence: '0.0s 五官清晰自然，符合设定' } },
      operationId: 'port-rev-' + idx
    });
    assert.equal(portRev.autoAdopted, true, JSON.stringify(portRev));
  }

  const boardAfterPortrait = await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 });
  assert.equal(boardAfterPortrait.checks.errors.length, 0);
  assert.match(boardAfterPortrait.accepted.value.shots[0].video_prompt, new RegExp(`${charName}@图片1`));

  // 3) 定妆照已存在时，再写裸角色名（set_shot_prompt）：自动在保存前补全 @图片1 并直接自动采纳
  const barePrompt2 = `${submissionMark}\n起幅：${charName} 站在窗边。\n${tailText}镜头停在${charName} 的脸上直到结束，风吹着窗帘。`;
  const edited = await agent('edit_storyboard', { action: 'prompt', 
    projectId,
    episode: 1,
    prompts: [{ seq: 1, video_prompt: barePrompt2 }],
    expectedBase: boardAfterPortrait.accepted.id,
    operationId: 'edit-bare-2'
  });
  assert.equal(edited.autoApproved, true);
  assert.equal(edited.checks.errors.length, 0);
  assert.match(edited.value.shots[0].video_prompt, new RegExp(`${charName}@图片1`));

  // 4) 若分镜在非 oneClickAuto 时仍处于裸名且某镜已带着同一批参考图拍完并采纳，启用 oneClickAuto 并启动托管时自动补齐图号且保留该镜视频为 current（不标旧稿）
  await agent('manage_project', {
    projectId,
    action: 'kickoff_apply',
    draft: true,
    policies: { planDefaults: { oneClickAuto: false } },
    userConfirmation: '暂时切回人工确认模式写入历史裸稿。',
    operationId: 'pause-one-click'
  });
  const bareManual = await agent('edit_storyboard', { action: 'prompt', 
    projectId,
    episode: 1,
    prompts: [{ seq: 1, video_prompt: barePrompt }],
    expectedBase: edited.id,
    operationId: 'manual-bare'
  });
  assert.equal(bareManual.checks.byShot['1']?.errors?.some(e => e.code === 'B14'), true);
  await web(`${P}/revisions/${bareManual.id}/approve`, { operationId: 'ok-manual-bare' });

  const validMp4 = path.join(dir, 'retro.mp4');
  execFileSync(locate().ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=24:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', validMp4]);
  const gen1 = await agent('record_generation', {
    projectId, action: 'reserve', episode: 1, shot: 1, use: 'video', operationId: 'g-retro-1'
  });
  assert.ok(gen1.generation, JSON.stringify(gen1));
  const take1 = await agent('attach_media', {
    projectId, generationId: gen1.generation.id, base64: fs.readFileSync(validMp4).toString('base64'), operationId: 'a-retro-1'
  });
  assert.ok(take1.media, JSON.stringify(take1));
  await web(`${P}/media/${take1.media.id}/approve`, { operationId: 'ok-take-retro' });

  await agent('manage_project', {
    projectId,
    action: 'kickoff_apply',
    draft: true,
    policies: { planDefaults: { oneClickAuto: true, reviewMode: 'auto_all' } },
    userConfirmation: '重新开启一键成片全自动。',
    operationId: 'resume-one-click'
  });

  // 触发整集托管计划状态推进 -> 自动清除 B14 并跳过 storyboard:auto-fix 直接进入下一环节
  const deliv = await agent('production_plan', { projectId, action: 'propose', template: 'delivery', episode: 1 });
  await agent('production_plan', {
    projectId, action: 'confirm', controlAction: 'start', planId: deliv.plan.id,
    userConfirmation: '启动整集托管。', operationId: 'start-deliv-1click'
  });
  const stAfter = await agent('production_plan', { projectId, action: 'status', planId: deliv.plan.id });
  assert.notEqual(stAfter.next?.key?.startsWith('storyboard:auto-fix:'), true);

  const boardFixed = await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 });
  assert.equal(boardFixed.checks.byShot['1']?.errors?.length ?? 0, 0);
  const s1Media = await agent('get_media', { scope: 'shot',  projectId, episode: 1, shot: 1 });
  const v1 = s1Media.uses.video.versions.find(v => v.id === take1.media.id);
  assert.equal(v1.current, true, '同步补全 @图片N 后，已携同一批参考图拍完的成片不应被误判为旧分镜');

  // 5) 非 oneClickAuto 下，网页端点击「自动补齐 @图片N」直接清理 B14 且保留已采纳视频 current=true
  await agent('manage_project', {
    projectId,
    action: 'kickoff_apply',
    draft: true,
    policies: { planDefaults: { oneClickAuto: false } },
    userConfirmation: '切回普通模式测试网页端一键补齐。',
    operationId: 'manual-sync-test'
  });
  const bareAgain = await agent('edit_storyboard', { action: 'prompt', 
    projectId,
    episode: 1,
    prompts: [{ seq: 1, video_prompt: barePrompt }],
    expectedBase: boardFixed.revisionId,
    operationId: 'manual-bare-2'
  });
  assert.equal(bareAgain.checks.byShot['1']?.errors?.some(e => e.code === 'B14'), true);
  await web(`${P}/revisions/${bareAgain.id}/approve`, { operationId: 'ok-manual-bare-2' });

  const syncRes = await web(`${P}/episodes/1/board/sync-tags`, { seq: 1 });
  assert.equal(syncRes.status, 200, JSON.stringify(syncRes.data));
  assert.deepEqual(syncRes.data.syncedShots, [1]);
  assert.equal(syncRes.data.updated[0]?.autoApproved, true);

  const boardAfterSync = await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 });
  assert.equal(boardAfterSync.checks.byShot['1']?.errors?.length ?? 0, 0, '手动补齐图号后 B14 应清零');
  const s1AfterSync = await agent('get_media', { scope: 'shot',  projectId, episode: 1, shot: 1 });
  assert.equal(s1AfterSync.uses.video.versions.find(v => v.id === take1.media.id)?.current, true);

  // 6) 已全部带图号时返回明确诊断 reason；且当存在已补齐的 candidate 候选稿时，针对 accepted 或缺省调用仍能补齐 accepted（含【场景：...】中的角色名）
  const noopRes = await web(`${P}/episodes/1/board/sync-tags`, { seq: 1, revisionId: boardAfterSync.revisionId });
  assert.equal(noopRes.status, 200);
  assert.deepEqual(noopRes.data.syncedShots, []);
  assert.equal(noopRes.data.reason, 'already_tagged');
  assert.ok(noopRes.data.message);

  const sceneHeaderPrompt = `${submissionMark}\n【场景：书房内，${charName}坐在窗边】\n起幅：${charName}抬头看向门口。\n${tailText}`;
  const bareAccepted = await agent('edit_storyboard', { action: 'prompt', 
    projectId,
    episode: 1,
    prompts: [{ seq: 1, video_prompt: sceneHeaderPrompt }],
    expectedBase: boardAfterSync.revisionId,
    operationId: 'manual-bare-scene-header'
  });
  assert.equal(bareAccepted.checks.byShot['1']?.errors?.some(e => e.code === 'B14'), true);
  await web(`${P}/revisions/${bareAccepted.id}/approve`, { operationId: 'ok-manual-bare-scene' });

  // 提交一个已带图号的 candidate 候选稿，但不采纳
  const cleanCand = await agent('edit_storyboard', { action: 'prompt', 
    projectId,
    episode: 1,
    prompts: [{ seq: 1, video_prompt: `${submissionMark}\n【场景：书房内，${charName}@图片1坐在窗边】\n起幅：${charName}@图片1抬头看向门口。\n${tailText}` }],
    expectedBase: bareAccepted.id,
    operationId: 'cand-already-clean'
  });
  assert.equal(cleanCand.autoApproved, false);

  const fallbackSync = await web(`${P}/episodes/1/board/sync-tags`, { seq: 1, revisionId: bareAccepted.id });
  assert.equal(fallbackSync.status, 200, JSON.stringify(fallbackSync.data));
  assert.deepEqual(fallbackSync.data.syncedShots, [1]);
  assert.equal(fallbackSync.data.updated[0]?.autoApproved, true);

  const boardFinal = await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 });
  assert.equal(boardFinal.checks.byShot['1']?.errors?.some(e => e.code === 'B14') ?? false, false);
  assert.match(boardFinal.accepted.value.shots[0].video_prompt, new RegExp(`【场景：书房内，${charName}@图片1`));
});
