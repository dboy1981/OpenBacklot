import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { locate } from '../packages/media/tools.js';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';
import { missingLocalTools } from '../apps/service/project-status.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const mp4 = tag => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(12), Buffer.from('mdat-' + tag.repeat(64))]).toString('base64');

async function setup(t, name) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-' + name + '-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50, presenceMs: 400 });
  t.after(() => svc.close().catch(() => {}));
  let rpc = 0;
  const token = svc.workspace.addHost('codex');
  const agent = async (tool, args, textOnly = false) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name: tool, arguments: args } })
    });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    if (textOnly) return JSON.parse(body.result.content[0].text);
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
  const projectId = (await web('/projects/create', { path: path.join(dir, '破狼'), title: '破狼' })).data.projectId;
  return { svc, agent, web, projectId, root:path.join(dir,'破狼'), P: `/projects/${projectId}` };
}

test('缺少本机媒体工具返回明确提示，齐全时为空', () => {
  assert.equal(missingLocalTools({ ffmpeg: '/usr/bin/ffmpeg', ffprobe: '/usr/bin/ffprobe' }).length, 0);
  const both = missingLocalTools({ ffmpeg: null, ffprobe: null });
  assert.equal(both.length, 1);
  assert.match(both[0].message, /FFmpeg.*ffprobe/);
  assert.match(missingLocalTools({ ffmpeg: null, ffprobe: '/usr/bin/ffprobe' })[0].message, /FFmpeg/);
  assert.match(missingLocalTools({ ffmpeg: '/usr/bin/ffmpeg', ffprobe: null })[0].message, /ffprobe/);
});

test('get_plan 统一汇总未知订单、接上一镜尾帧、设定候选与运行中计划阻塞，并保持只读', async t => {
  const { agent, web, projectId, P } = await setup(t, 'unified-status');
  const value = kind => writingGuide(kind).example;

  // 1. 运行中的文字计划：调用 get_plan 只读返回状态，不自动派发新任务
  const prep = await agent('production_plan', { projectId, action: 'propose', template: 'prepare' });
  await web(`${P}/plans/${prep.plan.id}/control`, { action: 'start', maxCalls: 5 });
  const tasksBefore = (await agent('manage_tasks', { action: 'list',  projectId, status: 'open' })).tasks.length;
  const planDuringPrepare = await agent('get_plan', { projectId });
  const tasksAfter = (await agent('manage_tasks', { action: 'list',  projectId, status: 'open' })).tasks.length;
  assert.equal(tasksAfter, tasksBefore, 'get_plan 查进度不应派发新任务');
  assert.equal(planDuringPrepare.next.kind, 'production_plan');
  assert.match(planDuringPrepare.next.message, /分集大纲|等待/);
  await web(`${P}/plans/${prep.plan.id}/control`, { action: 'cancel' });

  // 2. 完成大纲、设定库、第 1 集剧本，准备 5 个镜头（第 5 镜接第 4 镜尾帧）
  for (const [tool, kind, extra] of [['save_content', 'outline', { kind: 'outline' }], ['save_content', 'assets', { kind: 'assets' }], ['save_content', 'episode', { kind: 'episode', episode: 1 }]]) {
    const r = await agent(tool, { projectId, ...extra, ...(kind === 'episode' ? { text: value('episode').script } : { value: value(kind) }), expectedBase: null, operationId: kind });
    await web(`${P}/revisions/${r.id}/approve`, { operationId: 'ok-' + kind });
  }
  const baseShot = value('storyboard').shots[0];
  for (const asset of baseShot.characters) {
    await web(P + '/media/attach', { asset, use: 'portrait', base64: png });
  }
  const shots = [1, 2, 3, 4, 5].map(n => ({
    ...baseShot,
    seq: n,
    action: `第 ${n} 镜动作`,
    first_frame_source: n === 5 ? 'previous_tail' : baseShot.first_frame_source
  }));
  const sb = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots }, expectedBase: null, operationId: 'sb-1' });
  await web(`${P}/revisions/${sb.id}/approve`, { operationId: 'ok-sb' });
  await web(`${P}/grants`, { capability: 'video', provider: 'mcp:mivo-tool' });
  const ids = (await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 })).accepted.value.shots.map(s => s.id);

  // 前 3 镜先拍完采纳
  for (const n of [1, 2, 3]) {
    const g = (await agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: ids[n - 1], use: 'video', operationId: 'res-' + n })).generation;
    await agent('record_generation', { projectId, action: 'submitted', generationId: g.id, jobId: 'job-' + n, operationId: 'sub-' + n });
    const m = await agent('attach_media', { projectId, generationId: g.id, base64: mp4('ok-' + n), operationId: 'att-' + n });
    await web(`${P}/media/${m.media.id}/decide`, { verdict: 'approve', operationId: 'app-' + n });
  }

  const fourth=()=>agent('get_media',{projectId,scope:'shot',episode:1,shot:ids[3],packet:true});
  const packet4=await fourth();
  assert.ok(packet4.acceptedRefs.some(r=>r.mediaId && r.use==='portrait'));
  const [tail,head]=packet4.facts.adjacent;
  assert.equal(tail.shot,ids[2]);
  assert.equal(tail.edge,'tail');
  assert.ok(tail.mediaId);
  assert.equal(head.shot,ids[4]);
  assert.equal(head.edge,'head');
  assert.equal(head.missing,true);
  assert.equal(head.mediaId,undefined);

  // 第 4 镜下单后结果未知；同时给一个设定留一份待审定妆照候选
  const g4 = (await agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: ids[3], use: 'video', operationId: 'res-4' })).generation;
  await agent('record_generation', { projectId, action: 'submitted', generationId: g4.id, jobId: 'job-4', operationId: 'sub-4' });
  await agent('record_generation', { projectId, action: 'unknown', generationId: g4.id, reason: '查询超时', operationId: 'unk-4' });

  const held = await fourth();
  assert.equal(held.activeOrders[0].id,g4.id);
  assert.equal(held.facts.generation,undefined);
  const live = await agent('get_plan',{projectId});
  assert.equal(live.next.shot,ids[3]);
  assert.equal(live.next.hasOpenOrder,true);
  const extraAsset = value('assets').find(a => a.type === 'character' && !baseShot.characters.includes(a.name))?.name ?? value('assets')[0].name;
  const assetCand = await agent('attach_media', { projectId, asset: extraAsset, use: 'portrait', base64: png, operationId: 'asset-cand' });
  await agent('complete_task', { projectId, action: 'submit_for_review', type: 'media', versionId: assetCand.media.id });

  // 启动逐镜出片计划（到第 5 镜）
  const shotPlan = await agent('production_plan', { projectId, action: 'propose', template: 'shots', episode: 1, fromSeq: 1, throughSeq: 5, maxInitial: 5, maxRetakes: 1 });
  await web(`${P}/plans/${shotPlan.plan.id}/control`, { action: 'start' });

  const plan = await agent('get_plan', { projectId });
  const proj = (await web(`/projects/${projectId}`)).data;

  const brief = await agent('get_plan', { projectId, includeSteps: false }, true);
  assert.equal(brief.steps, undefined);
  assert.equal(brief.brief, true);
  assert.equal(brief.next.guidance, undefined);
  assert.deepEqual(brief.guidance, plan.guidance);
  assert.ok(brief.blockers.some(b => b.jobId === 'job-4' && b.generationId), JSON.stringify(brief.blockers.filter(b => b.seq === 4)));
  assert.ok(brief.blockers.some(b => b.mediaId === assetCand.media.id && b.owner === 'user'));
  const resume = await agent('get_plan', { projectId, resume: true, includeSteps: false }, true);
  assert.ok(resume.reconcileQueue.some(row => row.jobId === 'job-4'));
  assert.ok(resume.authorization.plan && resume.acceptedRefs && resume.pendingDecisions.length);
  assert.equal(resume.steps, undefined);
  assert.equal((await agent('get_plan', {projectId,includeSteps:false})).steps, undefined);
  assert.deepEqual((await agent('get_plan', {projectId,includeSteps:true}, true)).steps, plan.steps);

  assert.equal(plan.summary, proj.summary);
  assert.deepEqual(plan.next, proj.next);
  assert.match(plan.summary, /第 4 镜.*(核对原单|结果未知).*job-4/);
  assert.match(plan.summary, /第 5 镜等待第 4 镜尾帧/);
  assert.match(plan.summary, new RegExp(`设定「${extraAsset}」定妆照.*待你审核`));

  // 第 4 镜在计划和镜头扫描里应去重为一条，且带 planId
  const s4Blockers = plan.blockers.filter(b => b.seq === 4 && b.reason === 'reconcile');
  assert.equal(s4Blockers.length, 1);
  assert.equal(s4Blockers[0].planId, shotPlan.plan.id);
  assert.equal(s4Blockers[0].owner, 'agent');

  // 运行中计划阻塞的 next 不再是笼统文案，而是具体卡点与正确的 owner
  assert.equal(plan.next.kind, 'production_plan');
  assert.equal(plan.next.action, 'blocked');
  assert.equal(plan.next.guidance.owner, 'agent');
  assert.equal(plan.next.guidance.tool, 'production_plan');
  assert.match(plan.next.message, /第 4 镜.*job-4/);

  // 网页 /api/projects/:id/plan 返回同样的数据
  const webPlan = (await web(`${P}/plan`)).data;
  assert.equal(webPlan.summary, plan.summary);
  assert.equal(webPlan.blockers.length, plan.blockers.length);
  assert.equal(webPlan.productionPlans[0].id, shotPlan.plan.id);
  assert.match(webPlan.productionPlans[0].status, /第 4 镜/);

  // 取消计划后，直接从镜头与素材台账仍能汇总同一卡点与下一镜尾帧依赖
  await web(`${P}/plans/${shotPlan.plan.id}/control`, { action: 'cancel' });
  const standalone = await agent('get_plan', { projectId });
  assert.match(standalone.summary, /第 4 镜已下单（任务 job-4），正在核对原单/);
  assert.match(standalone.summary, /第 5 镜等待第 4 镜尾帧/);

  // 曾审片未通过的旧候选在较新候选被采纳后，不应再显示为 review_fail 阻塞
  await agent('record_review', { projectId, mediaId: assetCand.media.id, checks: { image: { conclusion: 'fail', evidence: '定妆照比例偏差' } } });
  const failBeforeApprove = await agent('get_plan', { projectId });
  assert.ok(failBeforeApprove.blockers.some(b => b.id === `asset:${extraAsset}:portrait` && b.reason === 'review_fail'));
  const png2 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const assetCand2 = await agent('attach_media', { projectId, asset: extraAsset, use: 'portrait', base64: png2, operationId: 'asset-cand-2' });
  assert.notEqual(assetCand2.media.id, assetCand.media.id);
  await web(`${P}/media/${assetCand2.media.id}/decide`, { verdict: 'approve', operationId: 'app-asset-2' });
  const afterApproveNewer = await agent('get_plan', { projectId });
  assert.equal(afterApproveNewer.blockers.some(b => b.id === `asset:${extraAsset}:portrait`), false);

  // 已采纳较新版本后，slotStatus.waiting 也不能再显示为 waiting_author（“1 版待你审核”）
  const assetMedia = await agent('get_media', { scope: 'asset',  projectId });
  const targetAssetMedia = assetMedia.assets.find(a => a.name === extraAsset);
  assert.equal(targetAssetMedia.uses.portrait.accepted, assetCand2.media.id);
  assert.equal(targetAssetMedia.uses.portrait.waiting, null);

  // 若之后再交回更新的第 3 版候选，则恢复为 active pending candidate 与 waiting_author
  const png3 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mNk+M9QzwAEjDAGACcRAwV9d72KAAAAAElFTkSuQmCC';
  const assetCand3 = await agent('attach_media', { projectId, asset: extraAsset, use: 'portrait', base64: png3, operationId: 'asset-cand-3' });
  const afterNewerCand = await agent('get_media', { scope: 'asset',  projectId });
  const refreshedSlot = afterNewerCand.assets.find(a => a.name === extraAsset).uses.portrait;
  assert.equal(refreshedSlot.waiting?.reason, 'waiting_author');
  const { activeSlotCandidates } = await import('../packages/project/index.js');
  assert.deepEqual(activeSlotCandidates(refreshedSlot).map(v => v.id), [assetCand3.media.id]);
});

test('单镜试拍一次落四稿，失败不残留，重放不重建，合并送审后沿用原试拍与订单流程', async t => {
  const { agent, web, projectId, P } = await setup(t, 'trial');
  const shot = {
    duration: 6, scene: '候车室', framing: '中景', camera: '固定',
    action: '林夏把手里的车票放在窗台上，转身走出画面。', story_evidence: '车票留在窗台，人离开',
    emotion: '攥紧车票到松手离去', end_state: '窗台上的车票被风掀起一角',
    image_prompt: '林夏站在窗边，右手捏着一张车票，左侧晨光落在窗台上。',
    video_prompt: '中景固定机位，左侧晨光照亮窗台。林夏把手里的车票放在窗台上，转身走出画面。窗台上的车票被风掀起一角。'
  };
  const value = { shot, cast: [{ name: '林夏', description: '女，约三十岁，齐肩黑发，穿灰色风衣。' }], style: '自然光写实电影' };
  const args = { projectId, kind: 'trial', expectedBase: null, operationId: 'trial-1', value };
  for (const bad of [{duration: 99}, {first_frame_source:'previous_tail'}, {line:'再见。'}, {characters:['张三']}]) {
    const got = await agent('save_content', { ...args, value: { ...value, shot: { ...shot, ...bad } } });
    assert.equal(got.error?.code, 'INVALID', JSON.stringify(got));
  }
  const before = await agent('get_plan', {projectId});
  assert.equal(before.next.action, 'todo');
  const first = await agent('save_content', args);
  assert.equal(first.drafts?.length, 4, JSON.stringify(first));
  assert.ok(first.advice?.some(s => s.includes('主光')));
  assert.deepEqual(first.drafts.map(d => d.kind), ['outline','assets','episode','storyboard']);
  assert.ok(first.drafts.every(d => d.state === 'candidate'));
  assert.equal(first.guidance.tool, 'complete_task', JSON.stringify(first));
  const replay = await agent('save_content', args);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.drafts, first.drafts);
  assert.equal(replay.guidance.tool, 'get_plan');
  assert.equal((await agent('save_content', {...args, value: {...value, style:'水墨'}})).error.code, 'OPERATION_REUSED');
  assert.equal((await agent('save_content', {...args, operationId:'other'})).error.code, 'CONFLICT');
  const plan = await agent('get_plan', {projectId});
  assert.equal(plan.pending.length, 0);
  assert.equal(plan.steps.filter(s => s.status === 'draft').length, 4);
  const card = await agent('complete_task', first.guidance.args);
  assert.equal(card.resultCard?.items.length, 4, JSON.stringify(card.error));
  for (const d of first.drafts) {
    const approved = await web(P + '/revisions/' + d.id + '/approve', { operationId:'approve-' + d.kind });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
  }
  const configured = await web(P + '/kickoff', { preset:'quick_shoot', grantEffectiveDefaults:true });
  assert.equal(configured.status, 200);
  const packet = await agent('get_media', {projectId,scope:'shot',episode:1,shot:1,packet:true});
  assert.equal(packet.shot.story_evidence, shot.story_evidence);
  assert.equal(packet.shot.end_state, shot.end_state);
  assert.equal(packet.shot.emotion, shot.emotion);
  assert.equal(packet.activeOrders, undefined);
  const prep = await agent('prepare_generation', {projectId,episode:1,shot:1,use:'video'});
  assert.equal(prep.request?.quickShootFallback, true, JSON.stringify(prep.error));
  assert.ok(prep.request.prompt.includes('林夏'));
  assert.equal(prep.shot.directorFocus.mustSee,shot.story_evidence);
  const { ffmpeg, ffprobe } = locate();
  if (ffmpeg && ffprobe) {
    const clip = execFileSync(ffmpeg, ['-v','error','-f','lavfi','-i','testsrc2=s=180x320:r=12:d=4',
      '-c:v','libx264','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
    const take = await agent('attach_media', {projectId, episode:1, shot:1, use:'video', base64:clip.toString('base64'), operationId:'trial-movie'});
    const mediaId = take.media.id;
    await web(P + '/media/' + mediaId + '/usable-ranges', {ranges:[{ start:0, end:2, evidence:'车票落在窗台的动作完整' }]});
    const failed = await agent('record_review', {projectId, mediaId, method:'frames', checks:{action:{conclusion:'fail',evidence:'3 秒后没有转身离开'}}});
    assert.equal(failed.review?.outcome, 'fail', JSON.stringify(failed.error));
    const retry = await agent('get_media', {projectId,scope:'shot',episode:1,shot:1,packet:true});
    assert.equal(retry.reusable?.[0].mediaId, mediaId, JSON.stringify(retry));
    assert.match(retry.guidance.message, /可本地试剪/);
    assert.equal(retry.facts.lastVideoReview.mediaId,mediaId);
  }
  const after = await agent('save_content', args);
  assert.ok(after.replayed && after.drafts.every(d => d.state === 'accepted'));
});

test('试拍手册示例能从创意简述起稿，普通分镜修改保留同批检查依据，已有作品不改写', async t => {
  const { agent, projectId: other } = await setup(t, 'trial-guide');
  const manual = fs.readFileSync(new URL('../plugins/cindy/manual/workflow/references/trial.md', import.meta.url),'utf8');
  const args = JSON.parse(manual.split('```json')[1].split('```')[0]);
  const work = await agent('manage_project', {action:'create', mode:'trial', title:'窗台', prompt:'林夏把车票放在窗台上，转身离开。'});
  assert.equal(work.guidance?.args?.kind, 'trial', JSON.stringify(work.error));
  const projectId = work.projectId;
  const trial = await agent('save_content', {...args,projectId});
  assert.equal(trial.guidance?.tool, 'complete_task', JSON.stringify(trial));
  const edit = await agent('edit_storyboard', {projectId,episode:1,action:'patch',seq:1,
    patch:{emotion:'松开手，克制地走远'}, expectedBase:trial.id, operationId:'edit-trial'});
  assert.ok(edit.id, JSON.stringify(edit.error));
  assert.deepEqual(edit.checks.errors, []);
  const outline = await agent('save_content', {projectId:other,kind:'outline',expectedBase:null,operationId:'first',value:writingGuide('outline').example});
  assert.ok(outline.id);
  const conflict = await agent('save_content', {...args,projectId:other});
  assert.equal(conflict.error.code, 'CONFLICT');
  const existing = await agent('get_plan',{projectId:other});
  assert.deepEqual(existing.steps.filter(x => x.status === 'draft').map(x => x.kind), ['outline']);
});

test('单镜试拍不会把对白过长当成可忽略的节奏建议，也不能在采纳前出片', async t => {
  const { agent, projectId } = await setup(t, 'trial-blocked');
  const args = {projectId, kind:'trial', expectedBase:null, operationId:'trial-long-line', value:{
    cast:[{name:'林夏', description:'女，约三十岁，穿灰色风衣。'}],
    shot:{scene:'车站', duration:4, speaker:'林夏', line:'早上第一班列车已经错过了，我们只能等到今天晚上再出发，别忘了先找前台把昨天买的票改签。'.repeat(3),
      action:'林夏站在窗前说话。', framing:'中景', camera:'固定', image_prompt:'林夏站在窗边。', video_prompt:'林夏站在窗前说话。'}
  }};
  const r = await agent('save_content', args);
  assert.ok(r.errors?.some(e => /台词/.test(e.message)), JSON.stringify(r));
  assert.equal(r.guidance.tool, 'inspect_stage');
  const card = await agent('complete_task', {projectId,action:'submit_for_review',type:'content',versionIds:r.drafts.map(d => d.id)});
  assert.equal(card.error?.code, 'STORYBOARD_REPAIR_REQUIRED');
  const prep = await agent('prepare_generation', {projectId,episode:1,shot:1,use:'video'});
  assert.ok(prep.error && !prep.request);
  const plan = await agent('get_plan', {projectId,resume:true,includeSteps:false},true);
  assert.equal(plan.reconcileQueue.length,0);
  assert.equal(plan.authorization.mode,'none');
});

async function finishingFixture(t, changeShot = null) {
  const setupResult = await setup(t,'finishing');
  const { agent, web, projectId, P } = setupResult;
  const trial = JSON.parse(fs.readFileSync(new URL('../plugins/cindy/manual/workflow/references/trial.md',import.meta.url),'utf8').split('```json')[1].split('```')[0]);
  if (changeShot) Object.assign(trial.value.shot,changeShot);
  const saved = await agent('save_content',{ ...trial, projectId });
  for (const d of saved.drafts) assert.equal((await web(P + '/revisions/' + d.id + '/approve', { operationId:'accept-' + d.kind })).status,200);
  assert.equal((await web(P+'/kickoff',{preset:'quick_shoot',grantEffectiveDefaults:true})).status,200);
  const { ffmpeg } = locate();
  const attach = async (filter, op) => {
    const clip = execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=s=360x640:r=24:d=6','-vf',filter,
      '-c:v','libx264','-preset','ultrafast','-crf','32','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
    const res = await agent('attach_media',{projectId, episode:1, shot:1, use:'video', base64:clip.toString('base64'),operationId:op});
    assert.ok(res.media?.id,JSON.stringify(res.error));
    return res.media;
  };
  return { ...setupResult, attach, shot:trial.value.shot };
}

test('两版失败镜头按实测时间先走本机拼镜，旧方案失效，重放不重复出片', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('本机没有 FFmpeg');
  const {agent,web,P,projectId,attach,root} = await finishingFixture(t);
  const packet = () => agent('get_media',{projectId,episode:1,shot:1,scope:'shot',packet:true});
  const review = (mediaId, highlights) => agent('record_review',{projectId,mediaId,method:'frames',highlights,
    checks:{action:{conclusion:'fail',evidence:'第 3 秒右手动作偏移'}}});
  const a = await attach('hue=s=0','a');
  const b = await attach('negate','b');
  const inspect=args=>agent('inspect_review_media',{projectId,...args});
  const technical=await inspect({evidence:'qc',mediaIds:[a.id,b.id]});
  assert.equal(technical.qc?.failed,0,JSON.stringify(technical).slice(0,300));
  assert.equal(technical.qc.items.length,2);
  assert.equal((await inspect({evidence:'qc',mediaId:b.id})).qc.items[0].cached,true);
  assert.ok((await inspect({evidence:'qc',mediaId:a.id,dispatchPerception:true})).error);
  const seam=await inspect({evidence:'seam',mediaId:a.id,window:[.1,.7]});
  assert.ok(seam.seam?.preview&&seam.seam.duration>.5,JSON.stringify(seam).slice(0,260));
  assert.ok((await inspect({evidence:'seam',mediaId:a.id,window:[0,22]})).error);
  const noAudio=await inspect({evidence:'pair',mediaId:a.id,compareMediaId:b.id,sync:true});
  assert.equal(noAudio.sync?.state,'uncertain',JSON.stringify(noAudio).slice(0,350));
  assert.equal(noAudio.pair,undefined);
  const paired=await inspect({evidence:'pair',mediaId:a.id,compareMediaId:b.id,frames:[.5,1.5],offsetSeconds:-.2});
  assert.equal(paired.pair?.rows.length,2,JSON.stringify(paired).slice(0,350));
  assert.ok(fs.existsSync(paired.pair.preview));
  assert.equal((await packet()).facts.lastVideoReview,undefined);
  for (const bad of [{start:0,end:7,evidence:'超长'},{start:1,end:1,evidence:'空段'},{start:0,end:1,evidence:' '}])
    assert.equal((await review(a.id,[bad])).error?.code,'INVALID');
  const ra = await review(a.id,[{start:0,end:2,evidence:'灰阶起幅'}, {start:4,end:6,evidence:'灰阶收尾'}]);
  assert.equal(ra.review?.outcome,'fail',JSON.stringify(ra.error));
  assert.equal(ra.review.checks._highlights,undefined);
  assert.equal(ra.review.highlights.length,2);
  assert.equal((await packet()).splicePreview,undefined);
  const rb = await review(b.id,[{start:1.5,end:4.5,evidence:'彩色转身完整'}]);
  assert.equal(rb.review?.outcome,'fail',JSON.stringify(rb.error));
  const p = await packet();
  assert.equal(rb.guidance.tool,'attach_media');
  assert.deepEqual(rb.guidance.args,p.guidance.args);
  assert.equal(rb.splicePreview.key,p.splicePreview.key);
  assert.ok(rb.availableActions.includes('splice'));
  assert.equal(rb.remainingAttempts,p.facts.remaining);
  assert.deepEqual(rb.availableActions,p.facts.availableActions);
  assert.deepEqual(p.creativeContext.priorIssues,[{check:'action',count:2,take:2,evidence:'第 3 秒右手动作偏移'}]);
  assert.equal(rb.guidance.args.inspect,true);
  assert.equal(p.guidance.tool,'attach_media',JSON.stringify([p.guidance,p.uses,ra.review.findings,rb.review.findings,ra.review.footage]));
  const next=await agent('prepare_generation',{projectId,episode:1,shot:1,use:'next',autoReserve:true},true);
  assert.deepEqual(next.guidance.args,p.guidance.args);
  assert.equal(next.reserved,false);
  assert.equal(next.request,undefined);
  assert.equal(p.splicePreview.spliceTakes.returnSeconds,4);
  assert.equal(p.splicePreview.spliceTakes.endingMediaId,b.id);
  const mark = await web(P+'/media/'+a.id+'/usable-ranges',{ranges:[{start:0,end:2.25,evidence:'保留起幅'},{start:4,end:6,evidence:'保留收尾'}]});
  assert.equal(mark.status,200);
  assert.equal((await agent('attach_media',p.guidance.args)).error?.code,'CONFLICT');
  const plan = await packet();
  assert.notEqual(plan.splicePreview.key,p.splicePreview.key);
  const donorFile = path.join(root,b.file);
  const donorBytes = fs.readFileSync(donorFile);
  fs.appendFileSync(donorFile,'external change');
  assert.equal((await agent('attach_media',plan.guidance.args)).error?.code,'CONFLICT');
  fs.writeFileSync(donorFile,donorBytes);
  const output = await agent('attach_media',plan.guidance.args);
  assert.ok(output.media?.id,JSON.stringify(output.error));
  assert.equal(output.media.state,'candidate');
  assert.equal(output.media.inputs.splicedWith,b.id);
  assert.equal(output.media.inputs.spliceSegments.length,3);
  assert.ok(Math.abs(output.media.inputs.duration-6)<.12);
  assert.equal(output.autoApproved,false);
  // Decode the actual file: gray A, colorful B, gray A on either side of both cuts.
  const color = time => {
    const rgb = execFileSync(locate().ffmpeg,['-v','error','-ss',String(time),'-i',path.join(root,output.media.file),
      '-frames:v','1','-vf','scale=64:64','-pix_fmt','rgb24','-f','rawvideo','pipe:1']);
    assert.equal(rgb.length,64*64*3);
    let delta = 0;
    for (let i=0;i<rgb.length;i+=3) delta += Math.abs(rgb[i]-rgb[i+1]);
    return delta/(64*64) > 20;
  };
  assert.deepEqual([2.12,2.4,3.85,4.12].map(color),[false,true,true,false]);
  assert.equal((await packet()).guidance.tool,'inspect_review_media');
  const repeat = await agent('attach_media',plan.guidance.args);
  assert.ok(repeat.duplicate && repeat.media.id === output.media.id);
});

test('整片盲看先隐藏意图，再把有依据的拖沓段剪成独立预览，允许不揭晓身份的 A/B 对照', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('本机没有 FFmpeg');
  const {agent,web,P,projectId,attach,shot} = await finishingFixture(t);
  const take = await attach('null','film');
  assert.equal((await web(P+'/media/'+take.id+'/decide',{verdict:'approve',operationId:'pick-take'})).status,200);
  const compose = {projectId,episode:1,mode:'preview',wait:30};
  const original = await agent('compose_episode',compose);
  assert.ok(original.media?.id,JSON.stringify(original.error ?? original.render));
  const mediaId = original.media.id;
  assert.equal(original.guidance.args.evidence,'audience');
  const full = await agent('compose_episode',{...compose,includeDetails:true},true);
  const compact = await agent('compose_episode',{...compose,includeDetails:false},true);
  const count = v=>JSON.stringify(v).length;
  t.diagnostic('同次合成缓存回执，完整 ' + count(full) + ' 字符，精简 ' + count(compact) + ' 字符');
  assert.ok(count(compact)<count(full));
  assert.deepEqual(compact.guidance,full.guidance);
  assert.equal(compact.media.id,mediaId);
  assert.ok(compact.media.duration && !compact.media.inputs?.timeline);
  const audience = {projectId,episode:1,mediaId,evidence:'audience'};
  const blind = await agent('inspect_review_media',{...audience,includeDetails:true,includeGuidelines:true});
  assert.equal(blind.files?.length,1,JSON.stringify(blind));
  assert.doesNotMatch(JSON.stringify(blind),/破狼|林夏|车票|storyboard|context|timeline|perception|reviewer|\.openbacklot/);
  assert.ok(fs.statSync(blind.files[0].file).size>0);
  const viewId = blind.viewId;
  const viewer = (a,changes={})=>agent('compose_episode',{projectId,episode:1,action:'viewer_cut',mediaId,audience:a,...changes});
  const observation = {mode:'plan',viewId,watched:'full',story:'一串测试图案',emotion:'没有人物',
    issues:[{kind:'drag',start:2,end:2.75,evidence:'图案反复'}, {kind:'unclear',start:4,end:5,evidence:'没有情节'}]};
  assert.equal((await viewer({...observation,viewId:'bogus'})).error?.code,'INVALID');
  assert.equal((await viewer(observation,{episode:2})).error?.code,'INVALID');
  assert.equal((await viewer({...observation,issues:[{...observation.issues[0],end:10}]})).error?.code,'INVALID');
  const samples = await viewer({...observation,watched:'samples'});
  assert.deepEqual(samples.cuts,[],JSON.stringify(samples.error));
  assert.equal((await viewer({mode:'preview',planKey:samples.planKey})).error?.code,'INVALID');
  const plan = await viewer(observation);
  assert.deepEqual(plan.cuts,[{start:2,end:2.75}],JSON.stringify(plan));
  assert.equal(plan.issues[0].focus[0].mustSee,shot.story_evidence);
  assert.equal(plan.issues[1].preview,undefined);
  assert.equal((await viewer({mode:'preview',planKey:samples.planKey})).error?.code,'CONFLICT');
  const read = await viewer({mode:'read'});
  assert.deepEqual(read.cuts,plan.cuts);
  const [candidate,parallel] = await Promise.all([agent('compose_episode',read.guidance.args),agent('compose_episode',read.guidance.args)]);
  assert.ok(candidate.media?.id,JSON.stringify(candidate.error));
  assert.equal(parallel.media?.id,candidate.media.id,JSON.stringify(parallel.error));
  assert.equal(candidate.media.state,'candidate');
  assert.equal(candidate.media.inputs.editedFromMediaId,mediaId);
  assert.equal(candidate.media.inputs.manifestDigest,undefined);
  assert.ok(Math.abs(original.media.inputs.duration-candidate.media.inputs.duration-.75)<.12);
  assert.ok(Math.abs(original.media.inputs.timeline[0].end-candidate.media.inputs.timeline[0].end-.75)<.12);
  assert.equal((await agent('compose_episode',compose)).media.id,mediaId);
  assert.equal((await viewer({mode:'preview',planKey:plan.planKey})).media.id,candidate.media.id);
  const pair = await agent('inspect_review_media',candidate.guidance.args);
  assert.deepEqual(pair.files?.map(f=>f.label),['A','B'],JSON.stringify(pair.error));
  assert.ok(pair.files.every(f=>fs.existsSync(f.file)));
  assert.ok(!JSON.stringify(pair).includes(mediaId) && !JSON.stringify(pair).includes(candidate.media.id));
  const pref = {mode:'compare',viewId:pair.viewId,watched:'full',prefer:'B',evidence:'节奏更紧凑'};
  const revealed = await viewer(pref);
  assert.deepEqual(Object.values(revealed.comparison.versions).sort(),[mediaId,candidate.media.id].sort());
  assert.equal((await viewer({...pref,prefer:'A'})).error?.code,'CONFLICT');
  assert.deepEqual((await viewer({mode:'read'})).comparison,revealed.comparison);
  const status = await agent('compose_episode',{projectId,episode:1,action:'status'});
  assert.equal(status.slots.preview.versions.length,2);
  assert.equal(status.slots.preview.accepted,null);
});

test('已交付成片的盲看剪辑只落入预览栏，选片改变后停用旧方案',async t=>{
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('本机没有 FFmpeg');
  const {agent,web,P,projectId,attach} = await finishingFixture(t);
  const pick = async (id,operationId)=> {
    const r = await web(P+'/media/'+id+'/decide',{verdict:'approve',operationId});
    assert.equal(r.status,200,JSON.stringify(r.data));
  };
  const take = await attach('null','source');
  await pick(take.id,'choose-source');
  const original = await agent('compose_episode',{projectId,episode:1,mode:'final',wait:40});
  assert.ok(original.media?.id,JSON.stringify(original.error ?? original.render?.error));
  const mediaId = original.media.id;
  await pick(mediaId,'choose-final');
  const scope = {projectId,episode:1,mediaId};
  const {viewId} = await agent('inspect_review_media',{...scope,evidence:'audience'});
  const viewer = audience=>agent('compose_episode',{...scope,action:'viewer_cut',audience});
  const a = {mode:'plan',viewId,watched:'full',story:'图形移动',emotion:'平淡',
    issues:[{kind:'drag',start:2,end:2.75,evidence:'动作重复'}]};
  const old = await viewer(a);
  assert.equal(old.cuts?.length,1,JSON.stringify(old));
  const other = await attach('negate','other');
  await pick(other.id,'change-take');
  assert.equal((await viewer({mode:'read'})).stale,true);
  assert.equal((await viewer({mode:'preview',planKey:old.planKey})).error?.code,'CONFLICT');
  assert.equal((await viewer(a)).cuts.length,0);
  await pick(take.id,'restore-source');
  const plan = await viewer(a);
  const cut = await viewer({mode:'preview',planKey:plan.planKey});
  assert.equal(cut.media?.slot,'episode/E001/preview',JSON.stringify(cut.error));
  assert.equal(cut.media.inputs.mode,'preview');
  assert.equal(cut.media.state,'candidate');
  assert.equal(cut.media.inputs.render,undefined);
  const status = await agent('compose_episode',{projectId,episode:1,action:'status'});
  assert.equal(status.slots.final.accepted,mediaId);
  assert.equal(status.slots.final.versions.length,1);
  assert.equal(status.slots.preview.versions.length,1);
  assert.equal(status.slots.preview.accepted,null);
});

test('逐镜导演稿逐字直传，按订单回查三份稿件，保留真实回报和参考顺序，不改分镜',async t=>{
  const {agent,projectId,shot} = await finishingFixture(t);
  const scope={projectId,episode:1,shot:1,use:'video'};
  const director={prompt:'  固定镜头。林夏把车票放在窗台上。\n最后停在车票上。  ',duration:5};
  const prep=await agent('prepare_generation',{...scope,director,includeDetails:true});
  assert.equal(prep.request?.prompt,director.prompt,JSON.stringify(prep.error));
  assert.equal(prep.request.duration,5);
  assert.equal(prep.direction.choice,'direct');
  assert.equal(prep.direction.original,shot.video_prompt);
  const adapted=await agent('prepare_generation',scope);
  assert.equal(adapted.request.prompt,prep.direction.compiled.prompt);
  assert.equal(adapted.request.duration,shot.duration);
  assert.ok(!adapted.direction.compiled);
  const requestKey=prep.direction.requestKey;
  const args={...scope,action:'reserve',director,requestKey,operationId:'take1'};
  assert.equal((await agent('record_generation',{...args,director:{prompt:'变更了导演意图'}})).error?.code,'CONFLICT');
  const saved=await agent('record_generation',args);
  assert.ok(saved.generation?.id,JSON.stringify([saved.error,prep.route,prep.waiting]));
  const generationId=saved.generation.id;
  assert.equal((await agent('record_generation',args)).generation.id,generationId);
  const read=()=>agent('get_media',{projectId,scope:'shot',generationId},true);
  const trace=await read();
  assert.equal(trace.videoTrace?.submitted,null,JSON.stringify(trace.error));
  assert.equal(trace.videoTrace.direct.prompt,director.prompt);
  assert.equal(trace.videoTrace.compiled.prompt,adapted.request.prompt);
  assert.equal(trace.videoTrace.original,shot.video_prompt);
  assert.equal((await agent('get_media',{projectId,scope:'shot',episode:2,generationId})).error?.code,'INVALID');
  const meta={projectId,action:'submitted',generationId,jobId:'fixture-1',operationId:'submitted-1',reportedModel:'fixture-video',
    submission:{prompt:'实际送出的镜头文字',params:{model:'fixture-video',duration:4,seed:0,audio:false,referenceIds:[]}}};
  const posted=await agent('record_generation',meta);
  assert.ok(posted.submission?.differences.includes('prompt'),JSON.stringify(posted.error ?? posted.submissionError));
  assert.ok(posted.submission.differences.includes('duration'));
  assert.equal((await agent('record_generation',meta)).submission.duplicate,true);
  const received=(await read()).videoTrace;
  assert.equal(received.submitted.prompt,meta.submission.prompt);
  assert.equal(received.submitted.params.seed,0);
  assert.equal(received.submitted.params.audio,false);
  const brief=await agent('get_media',{projectId,scope:'shot',generationId,includeDetails:false},true);
  assert.equal(brief.videoTrace.brief,true);
  assert.equal(brief.videoTrace.changed.duration.prepared,5);
  assert.equal(brief.videoTrace.changed.duration.reported,4);
  assert.equal(brief.videoTrace.changed.prompt.reported.text,meta.submission.prompt);
  assert.ok(brief.videoTrace.unreported.includes('ratio'));
  assert.ok(brief.videoTrace.submitted.differences.includes('prompt'));
  assert.equal(brief.videoTrace.original,undefined);
  assert.deepEqual((await read()).videoTrace,received);
  const receipt={projectId,generationId,jobId:meta.jobId,action:'receipt',operationId:'other',submission:{asPrepared:true}};
  assert.equal((await agent('record_generation',receipt)).error?.code,'CONFLICT');
  assert.deepEqual((await read()).videoTrace,received);
  assert.equal((await agent('record_generation',{...receipt,submission:{asPrepared:true,params:{authorization:'no'}}})).error?.code,'INVALID');
  assert.equal(JSON.stringify(await agent('get_media',{projectId,episode:1,shot:1,scope:'shot',packet:true},true)).includes('实际送出的镜头文字'),false);
});

test('实际订单优先落账，回报错误可以补记，不会捏造未回报的参数',async t=>{
  const {agent,projectId}=await finishingFixture(t);
  const scope={projectId,episode:1,shot:1,use:'video'};
  const director={prompt:'车票留在窗台。'};
  const pre=await agent('prepare_generation',{...scope,director,autoReserve:true,operationId:'auto-take'});
  const order=pre.reservation || await agent('record_generation',{...scope,director,action:'reserve',requestKey:pre.direction.requestKey,operationId:'manual-take'});
  const generationId=order.generation?.id;
  assert.ok(generationId,JSON.stringify(order.error));
  const base={projectId,generationId,jobId:'external-1'};
  const posted=await agent('record_generation',{...base,action:'submitted',operationId:'submitted-2',submission:{asPrepared:true,params:{token:'sensitive'}}});
  assert.equal(posted.generation?.state,'submitted');
  assert.equal(posted.submissionError.code,'INVALID');
  const read=()=>agent('get_media',{projectId,generationId,scope:'shot'});
  const before=await read();
  assert.equal(before.videoTrace.submitted,null);
  assert.equal(before.jobId,base.jobId);
  assert.equal(before.videoTrace.direct.prompt,director.prompt);
  assert.ok(!JSON.stringify(before).includes('sensitive'));
  const retry={...base,action:'receipt',operationId:'receipt-2',submission:{asPrepared:true}};
  assert.equal((await agent('record_generation',{...retry,jobId:'bad'})).error?.code,'CONFLICT');
  const success=await agent('record_generation',retry);
  assert.deepEqual(success.submission?.differences,[]);
  const after=await read();
  assert.equal(after.videoTrace.submitted.prompt,director.prompt);
  assert.deepEqual(after.videoTrace.submitted.params,{});
  assert.equal(after.state,'submitted');
});

test('分步预留只传校验码，重试查原单，长导演稿按需展开',async t=>{
  const {agent,projectId}=await finishingFixture(t);
  const scope={projectId,episode:1,shot:1,use:'video'};
  const director={prompt:'林夏把车票放在窗台上。'+'窗外的晨光扫过玻璃，倒影逐渐淡去。'.repeat(45)};
  const prep=await agent('prepare_generation',{...scope,director});
  const requestKey=prep.direction.requestKey;
  const operation={...scope,action:'reserve',requestKey,operationId:'key-only'};
  const order=await agent('record_generation',operation);
  assert.ok(order.generation?.id,JSON.stringify(order.error));
  const generationId=order.generation.id;
  await agent('record_generation',{projectId,action:'submitted',generationId,jobId:'job-a',operationId:'sent',submission:{asPrepared:true,params:{duration:6}}});
  const again=await agent('record_generation',operation);
  assert.equal(again.generation.state,'submitted');
  assert.equal(again.replayed,true);
  const wait=await agent('prepare_generation',{...scope,requestKey,autoReserve:true,operationId:'dup'},true);
  assert.equal(wait.reserved,false,JSON.stringify(wait.reserveError));
  assert.match(wait.guidance.message,/job-a/);
  const read=includeDetails=>agent('get_media',{projectId,generationId,scope:'shot',includeDetails},true);
  const full=await read(true), brief=await read(false);
  assert.equal(full.videoTrace.submitted.prompt,director.prompt);
  assert.equal(brief.videoTrace.submitted.promptMatches,true);
  assert.equal(JSON.stringify(brief).includes(director.prompt),false);
  const size=o=>Buffer.byteLength(JSON.stringify(o));
  assert.ok(size(brief)<size(full));
  t.diagnostic('长稿查单 JSON 字节数 '+size(full)+' → '+size(brief));
});

const shotRoute={method:'agent-mcp',server:'mivo-tool',modelHint:'video.seedance-2.5'};
test('已知镜号一次取得可执行请求，同步结果一次交回；重试识别原单与待审素材',async t=>{
  const {agent,projectId}=await finishingFixture(t);
  const shot={projectId,episode:1,shot:1};
  const args={...shot,use:'next',autoReserve:true,override:shotRoute};
  const run=(extra={})=>agent('prepare_generation',{...args,...extra},true);
  const initial=await run({override:undefined});
  assert.equal(initial.reserved,false);
  assert.ok(initial.modelChoice);
  assert.equal(initial.request,undefined);
  const preview=await run({autoReserve:false});
  assert.ok(preview.request?.prompt,JSON.stringify(preview.error));
  assert.equal(preview.generationId,undefined);
  const packet=await agent('get_media',{...shot,scope:'shot',packet:true},true);
  const oldPrep=await agent('prepare_generation',{...shot,use:'video',override:shotRoute,autoReserve:true,operationId:'before'},true);
  assert.equal(oldPrep.reserved,true);
  await agent('record_generation',{projectId,action:'release',generationId:oldPrep.generationId,operationId:'clear'});
  const ready=await run();
  assert.equal(ready.reserved,true,JSON.stringify(ready.error ?? ready.guidance));
  assert.equal(ready.use,'video');
  assert.deepEqual(ready.request,oldPrep.request);
  assert.deepEqual(ready.creativeContext,packet.creativeContext);
  assert.deepEqual(ready.creativeContext,oldPrep.creativeContext);
  assert.equal(ready.creativeContext.cast[0].costume,'穿灰色风衣');
  assert.equal(ready.creativeContext.scene,'候车室');
  assert.equal(ready.request.creativeContext,undefined);
  t.diagnostic('试拍创作上下文 JSON 字节数 '+Buffer.byteLength(JSON.stringify(ready.creativeContext)));
  assert.deepEqual(ready.route.route,oldPrep.route.route);
  assert.equal(ready.direction.requestKey,oldPrep.direction.requestKey);
  assert.equal(ready.budget.used,1);
  assert.equal(ready.next,undefined);
  const bytes=obj=>Buffer.byteLength(JSON.stringify(obj));
  const before=bytes(packet)+bytes(oldPrep),after=bytes(ready);
  t.diagnostic('开拍回包 JSON 字节数 '+before+' → '+after);
  assert.ok(after<before*.7);
  const generationId=ready.generationId;
  const again=await run();
  assert.equal(again.reserved,false);
  assert.equal(again.activeOrders[0].id,generationId);
  assert.equal(again.creativeContext,undefined);
  assert.equal(again.request,undefined);
  assert.match(again.guidance.message,/不要重提/);
  const result={projectId,generationId,jobId:'sync-A',reportedModel:'fixture-video',submission:{asPrepared:true,params:{duration:6}},base64:mp4('sync')};
  const attached=await agent('attach_media',result,true);
  assert.ok(attached.media?.id,JSON.stringify(attached.error));
  assert.equal(attached.jobId,result.jobId);
  const trace=await agent('get_media',{projectId,scope:'shot',generationId});
  assert.equal(trace.state,'succeeded');
  assert.equal(trace.reportedModel,result.reportedModel);
  assert.equal(trace.videoTrace.submitted.prompt,ready.request.prompt);
  const replay=await agent('attach_media',result);
  assert.equal(replay.media.id,attached.media.id);
  assert.equal(replay.replayed,true);
  assert.ok((await agent('attach_media',{...result,jobId:'other'})).error);
  assert.ok((await agent('attach_media',{...result,base64:mp4('different')})).error);
  const review=await run();
  assert.equal(review.reserved,false);
  assert.equal(review.guidance.tool,'inspect_review_media');
  assert.equal(review.guidance.args.mediaId,attached.media.id);
});

test('交回文件损坏时先保住真实任务编号，重试只交文件',async t=>{
  const {agent,projectId}=await finishingFixture(t);
  const args={projectId,episode:1,shot:1,use:'next',autoReserve:true,override:shotRoute};
  const {generationId}=await agent('prepare_generation',args);
  assert.ok(generationId);
  const common={projectId,generationId,jobId:'sync-B'};
  const bad=await agent('attach_media',{...common,base64:'YWJj',submission:{asPrepared:true}});
  assert.equal(bad.error.guidance.tool,'attach_media');
  const retry=await agent('prepare_generation',args,true);
  assert.equal(retry.reserved,false);
  assert.equal(retry.activeOrders[0].jobId,common.jobId);
  assert.match(retry.guidance.message,/sync-B/);
  const ok=await agent('attach_media',{...bad.error.guidance.args,base64:mp4('good')});
  assert.ok(ok.media?.id);
  const first=await agent('get_media',{projectId,scope:'shot',generationId});
  assert.equal(first.state,'succeeded');
  assert.ok(first.videoTrace.submitted.prompt);
  assert.equal((await agent('attach_media',{projectId,base64:mp4('extra'),jobId:'fake'})).error.code,'INVALID');
});

test('异步下单自动生成操作号，复查只查原单，未知结果不预留',async t=>{
  const {agent,projectId}=await finishingFixture(t);
  const args={projectId,episode:1,shot:1,use:'next',autoReserve:true,override:shotRoute};
  const {generationId}=await agent('prepare_generation',args);
  const submit={projectId,generationId,action:'submitted',jobId:'async-C'};
  assert.equal((await agent('record_generation',submit)).generation.state,'submitted');
  assert.equal((await agent('record_generation',submit)).replayed,true);
  await agent('record_generation',{projectId,generationId,action:'unknown',operationId:'unknown-C'});
  const retry=await agent('prepare_generation',args,true);
  assert.equal(retry.reserved,false);
  assert.equal(retry.activeOrders[0].state,'unknown');
  assert.match(retry.guidance.message,/async-C/);
  assert.equal((await agent('record_generation',submit)).generation.state,'unknown');
  const late=await agent('attach_media',{projectId,generationId,jobId:submit.jobId,base64:mp4('late')});
  assert.ok(late.media?.id,JSON.stringify(late.error));
  assert.equal((await agent('record_generation',submit)).generation.state,'succeeded');
});

test('同步交回不猜测实际参数，回执无效仍保留候选和真实任务',async t=>{
  const {agent,projectId}=await finishingFixture(t);
  const args={projectId,episode:1,shot:1,use:'next',autoReserve:true,override:shotRoute};
  const {generationId}=await agent('prepare_generation',args);
  const file={projectId,generationId,jobId:'job-D',base64:mp4('sync-D')};
  const wrong=await agent('attach_media',{...file,localRepair:{autoTrim:true}});
  assert.equal(wrong.error.code,'INVALID');
  const trace=()=>agent('get_media',{projectId,scope:'shot',generationId});
  assert.equal((await trace()).state,'reserved');
  const attached=await agent('attach_media',{...file,submission:{asPrepared:true,params:{authorization:'no'}}},true);
  assert.ok(attached.media?.id);
  assert.equal(attached.submissionError.code,'INVALID');
  assert.equal(attached.guidance.args.action,'receipt');
  assert.equal((await trace()).videoTrace.submitted,null);
  const receipt=await agent('record_generation',{...attached.guidance.args,submission:{asPrepared:true}});
  assert.equal(receipt.submission.duplicate,false);
  assert.deepEqual((await trace()).videoTrace.submitted.params,{});
});

test('短坏尾一次审片即给出有证据的试剪，重新标记后旧方案失效，剪完自动初检',async t=>{
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('本机没有 FFmpeg');
  const {agent,web,P,projectId,attach,root}=await finishingFixture(t);
  const original=await attach('hue=s=0','trim-original');
  const clip=path.join(root,original.file);
  const originalBytes=fs.readFileSync(clip);
  const review=await agent('record_review',{projectId,mediaId:original.id,method:'frames',
    checks:{visual:{conclusion:'fail',evidence:'5.6 秒以后末尾画面扭曲'}},
    highlights:[{start:0,end:5.5,evidence:'车票已放稳并松手'}]},true);
  assert.equal(review.guidance.tool,'attach_media',JSON.stringify(review.guidance));
  assert.equal(review.trimPreview.end,5.5);
  assert.ok(review.availableActions.includes('trim'));
  assert.ok(!review.availableActions.includes('splice'));
  assert.equal(review.salvageCall,undefined);
  const args={projectId,episode:1,shot:1,use:'next',autoReserve:true};
  const peek=()=>agent('prepare_generation',args,true);
  assert.deepEqual((await peek()).guidance.args,review.guidance.args);
  const mark=await web(P+'/media/'+original.id+'/usable-ranges',{ranges:[{start:0,end:5.25,evidence:'手已经离开画面'}]});
  assert.equal(mark.status,200);
  assert.equal((await agent('attach_media',review.guidance.args)).error.code,'CONFLICT');
  const plan=await peek();
  assert.equal(plan.reserved,false);
  assert.equal(plan.trimPreview.end,5.25);
  const run=()=>agent('attach_media',plan.guidance.args,true);
  const candidate=await run();
  assert.ok(candidate.media?.id,JSON.stringify(candidate.error));
  assert.equal(candidate.media.state,'candidate');
  assert.ok(candidate.inspection.frames.length>0);
  assert.equal(candidate.guidance.tool,'record_review');
  const measured=Number(execFileSync(locate().ffprobe,['-v','error','-show_entries','format=duration','-of','csv=p=0',path.join(root,candidate.media.file)]));
  assert.ok(Math.abs(measured-5.25)<.09);
  assert.deepEqual(fs.readFileSync(clip),originalBytes);
  assert.equal((await run()).media.id,candidate.media.id);
  assert.equal((await peek()).guidance.args.mediaId,candidate.media.id);
});

test('返修准备传递实测问题和保留段，排除错误镜尾描述，直传仍逐字保留',async t=>{
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('本机没有 FFmpeg');
  const {agent,projectId,attach,web,P}=await finishingFixture(t);
  const m=await attach('hue=s=0','focus');
  const mark=await web(P+'/media/'+m.id+'/usable-ranges',{ranges:[{start:0,end:2,evidence:'车票放稳'}]});
  assert.equal(mark.status,200);
  const rev=await agent('record_review',{projectId,mediaId:m.id,method:'frames',note:'保留表情',
    observedAction:'窗外下雨',tailState:'车票消失\n窗台空了',
    checks:{action:{conclusion:'fail',evidence:'第3秒手部穿模'},visual:{conclusion:'fail',evidence:'第4秒手指扭曲'}}});
  assert.ok(rev.repair);
  const args={...rev.repair,override:shotRoute};
  const prep=await agent('prepare_generation',args,true);
  assert.match(prep.request.prompt,/第3秒手部穿模/);
  assert.match(prep.request.prompt,/第4秒手指扭曲/);
  assert.match(prep.request.prompt,/0–2秒.*车票放稳/);
  assert.doesNotMatch(prep.request.prompt,/窗台空了|车票消失/);
  assert.match(prep.request.repair.feedback,/车票消失/);
  const repairFocus='只调整松手时机，保留眼神';
  const chosen=await agent('prepare_generation',{...args,repairFocus},true);
  assert.ok(chosen.request.prompt.includes(repairFocus));
  assert.match(chosen.request.repair.feedback,/车票消失/);
  assert.notEqual(prep.direction.requestKey,chosen.direction.requestKey);
  const changed=await agent('record_generation',{...args,repairFocus:'另一种表演',action:'reserve',operationId:'changed-focus',requestKey:chosen.direction.requestKey});
  assert.equal(changed.error?.code,'CONFLICT');
  const director={prompt:'  她松开手，车票留在窗台上。  '};
  const exact=await agent('prepare_generation',{...args,director});
  assert.equal(exact.request.prompt,director.prompt);
  await web(P+'/media/'+m.id+'/usable-ranges',{ranges:[{start:0,end:2.1,evidence:'留住车票'}]});
  const stale=await agent('record_generation',{...args,action:'reserve',operationId:'obsolete',requestKey:exact.direction.requestKey});
  assert.equal(stale.error?.code,'CONFLICT');
});

test('拍摄复盘按原单核对已采纳来源，重复查单不增加重拍或审片数',async t=>{
  const {agent,projectId,web,P}=await finishingFixture(t);
  const shot={projectId,episode:1,shot:1};
  const audit=()=>agent('get_media',{projectId,episode:1,scope:'episode',audit:true},true);
  const ready=await agent('prepare_generation',{...shot,use:'next',override:shotRoute,autoReserve:true},true);
  assert.equal(ready.reserved,true);
  assert.equal((await audit()).audit.orders.reserved,1);
  const generationId=ready.generationId;
  const clip=await agent('attach_media',{projectId,generationId,jobId:'one-shot',base64:mp4('made'),inspect:false});
  assert.ok(clip.media?.id,JSON.stringify(clip.error));
  const approved=await web(P+'/media/'+clip.media.id+'/decide',{verdict:'approve',operationId:'ok-shot'});
  assert.equal(approved.status,200);
  const first=await audit();
  assert.equal(first.audit.orders.first,1);
  assert.equal(first.audit.orders.retakes,0);
  assert.equal(first.audit.accepted.fromOrder,1);
  assert.equal(first.audit.reuseRate,0);
  assert.equal(first.audit.reviews.records,0);
  assert.equal(first.audit.receipts.media.tokens,null);
  assert.equal(first.shots,undefined);
  assert.deepEqual(await audit(),first);
  assert.equal((await agent('get_media',{...shot,scope:'shot',audit:true})).error.code,'INVALID');
});

test('漏拍动作在审片、续拍和准备稿中一致，保留标记但不把缺失动作当作坏尾裁掉',async t=>{
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('本机没有 FFmpeg');
  const {agent,projectId,attach}=await finishingFixture(t);
  const original=await attach('hue=s=0','missing-beat');
  const review=await agent('record_review',{projectId,mediaId:original.id,method:'frames',
    checks:{action:{conclusion:'fail',evidence:'5.8 秒仍在窗前，缺少转身走出画面。'}},
    highlights:[{start:0,end:5.5,evidence:'已经放好票'}]},true);
  assert.equal(review.guidance?.actionGap?.beat,'转身走出画面',JSON.stringify(review.guidance));
  assert.equal(review.guidance.args.repairMediaId,original.id);
  assert.equal(review.reusable.length,1);
  for (const k of ['trimPreview','splicePreview','salvageCall','localRepairHint','minimalRepairPatch']) assert.equal(review[k],undefined,k);
  const packet=await agent('get_media',{projectId,scope:'shot',episode:1,shot:1,packet:true},true);
  assert.deepEqual(packet.guidance,review.guidance);
  const prep=await agent('prepare_generation',review.guidance.args);
  assert.deepEqual(prep.request?.repair?.actionGap,review.guidance.actionGap,JSON.stringify(prep.error));
  assert.ok(prep.request.prompt.includes(review.guidance.actionGap.target),prep.request.prompt);
  assert.equal(prep.localRepairFirst,undefined);
  const audit=await agent('get_media',{projectId,scope:'episode',episode:1,audit:true});
  assert.equal(audit.audit.orders.reserved,0);
  assert.equal(audit.audit.reviews.records,1);
});

test('漏松手没有可用片段时，接着拍只返回原审片和补拍目标，不预留',async t=>{
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('本机没有 FFmpeg');
  const {agent,projectId,attach}=await finishingFixture(t,{
    action:'林夏放平车票，松开手，抬眼看窗外。',video_prompt:'林夏放平车票，手指松开并收回，抬眼看向雨窗。'});
  const original=await attach('negate','hold-ticket');
  const rev=await agent('record_review',{projectId,mediaId:original.id,method:'frames',
    checks:{action:{conclusion:'fail',evidence:'5.9 秒指尖还压票，缺少分镜要求的松手收回。'}}},true);
  const next=await agent('prepare_generation',{projectId,episode:1,shot:1,use:'next',autoReserve:true},true);
  assert.equal(next.reserved,false);
  assert.equal(next.request,undefined);
  assert.match(next.guidance.actionGap.target,/指尖.*空隙.*收回/);
  assert.deepEqual(next.guidance,rev.guidance);
  const prep=await agent('prepare_generation',rev.guidance.args);
  assert.match(prep.request.prompt,/指尖.*空隙.*收回/);
  const r=await agent('get_media',{projectId,scope:'episode',episode:1,audit:true});
  assert.equal(r.audit.orders.reserved,0);
  assert.equal(r.audit.orders.retakes,0);
});

test('漏拍自动定位另一版动作，局部取帧不登记、不派发、不预留，改标后旧入口失效',async t=>{
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('本机没有 FFmpeg');
  const {agent,projectId,attach,web,P,root}=await finishingFixture(t,{
    action:'林夏放平车票，松开手，抬眼看窗外。',video_prompt:'林夏放平车票，手指松开并收回，抬眼看向雨窗。'});
  const a=await attach('negate','donor'), b=await attach('hue=s=0','current');
  await agent('record_review',{projectId,mediaId:a.id,method:'frames',
    checks:{visual:{conclusion:'fail',evidence:'5.8 秒镜尾失焦'},action:{conclusion:'pass',evidence:'2 秒已松手'}},
    highlights:[{start:1.2,end:2.7,evidence:'松手后手已收回'}]});
  const rev=await agent('record_review',{projectId,mediaId:b.id,method:'frames',
    checks:{action:{conclusion:'fail',evidence:'5.9 秒指尖还压票，缺少分镜要求的松手收回。'}}},true);
  assert.equal(rev.guidance?.tool,'inspect_review_media',JSON.stringify(rev.guidance));
  assert.equal(rev.reusable.length,1);
  assert.equal(rev.repair,undefined);
  const {args}=rev.guidance;
  assert.equal(args.mediaId,a.id);
  assert.equal(args.compareMediaId,b.id);
  assert.deepEqual(args.window,[1.2,2.7]);
  const next=await agent('prepare_generation',{projectId,episode:1,shot:1,use:'next',autoReserve:true},true);
  assert.equal(next.reserved,false);
  assert.deepEqual(next.guidance,rev.guidance);
  const inspect=extra=>agent('inspect_review_media',{...args,compactFrames:true,...extra},true);
  const read=await inspect();
  assert.equal(read.frames?.length,6,JSON.stringify(read).slice(0,370));
  assert.ok(read.frames.every(f=>f.time>=1.2 && f.time<2.7 && fs.existsSync(path.join(read.frameDirectory,f.file))));
  assert.equal(new Set(read.frames.map(f=>f.time)).size,6);
  assert.equal(read.guidance.tool,undefined);
  assert.equal(read.perception,undefined);
  assert.equal(read.context,undefined);
  assert.deepEqual(read.comparison.joins.map(j=>j.side),['切入','切出']);
  assert.ok(read.comparison.joins.every(j=>j.flags.length>0 && j.times[1]<j.at && j.times[2]>=j.at));
  assert.ok(fs.existsSync(read.comparison.preview));
  assert.deepEqual((await inspect()).comparison,read.comparison);
  const baseFile=path.join(root,b.file), originalBase=fs.readFileSync(baseFile);
  fs.appendFileSync(baseFile,'change');
  assert.equal((await inspect()).error.code,'CONFLICT');
  fs.writeFileSync(baseFile,originalBase);
  assert.equal((await inspect({dispatchPerception:true})).error.code,'INVALID');
  assert.equal((await inspect({window:[0,6]})).error.code,'CONFLICT');
  const file=path.join(root,a.file), saved=fs.readFileSync(file);
  fs.appendFileSync(file,'change');
  assert.equal((await inspect()).error.code,'CONFLICT');
  fs.writeFileSync(file,saved);
  await web(P+'/media/'+a.id+'/usable-ranges',{ranges:[{start:1.2,end:1.31,evidence:'松手动作完整'}]});
  const short=await inspect({window:[1.2,1.31]});
  const shown=short.frames.filter(f=>!f.error);
  assert.ok(shown.length>0 && shown.length<6);
  assert.equal(new Set(shown.map(f=>f.time)).size,shown.length);
  assert.ok(shown.every(f=>f.time>=1.2 && f.time<1.31));
  assert.match(short.guidance.message,/不完整/);
  const mark=await web(P+'/media/'+a.id+'/usable-ranges',{ranges:[{start:0,end:1,evidence:'仅低头'}]});
  assert.equal(mark.status,200);
  assert.equal((await inspect()).error.code,'CONFLICT');
  const after=await agent('get_media',{projectId,scope:'shot',episode:1,shot:1,packet:true},true);
  assert.equal(after.guidance.tool,'prepare_generation');
  const audit=(await agent('get_media',{projectId,scope:'episode',episode:1,audit:true})).audit;
  assert.equal(audit.orders.reserved,0);
  assert.equal(audit.reviews.records,2);
  assert.equal(audit.versions,2);
});
