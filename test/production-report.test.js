import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { DatabaseSync } from 'node:sqlite';
import { createProject, openProject, episodeSlot } from '../packages/project/index.js';

test('完整工作台按制作单回放，补录可重试，导出只含指标，审片链接无权访问', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-trial-'));
  const svc = await startService({ home: path.join(dir,'home'), port:0 });
  t.after(async () => { await svc.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  async function cookie(scope) {
    const response = await fetch(svc.mintTicket({scope}).url,{redirect:'manual'});
    return response.headers.get('set-cookie').split(';')[0];
  }
  const owner = await cookie('full'), reviewer = await cookie('review_only');
  async function request(url, body, session = owner) {
    return fetch(svc.url + url,{method:body ? 'POST' : 'GET',headers:{cookie:session,origin:svc.url,'content-type':'application/json'},body:body && JSON.stringify(body)});
  }
  const root = path.join(dir,'private-title');
  const created = await (await request('/api/projects/create',{path:root,title:'private-title'})).json();
  const url = '/api/projects/' + created.projectId + '/production-report';
  const usageUrl = '/api/projects/' + created.projectId + '/token-usage';
  const readUsage = async () => (await request(usageUrl)).json();
  assert.deepEqual((await readUsage()).groups, []);
  const project = openProject(root);
  t.after(() => project.close());
  function make(state) {
    const plan = project.plans.createPlan({template:'delivery',title:'secret script',spec:{episode:1},steps:[],actor:'user:web'});
    project.plans.setPlan(plan.id,{state:'running',started:plan.created},{actor:'user:web'});
    project.plans.setPlan(plan.id,{state},{actor:'user:web'});
    return plan.id;
  }
  const done = make('completed'), cancelled = make('cancelled');
  project.plans.recordReportTiming(done,21,'user:web');
  const slot = 'shot/E001/abc/video';
  for (let i=0;i<2;i++) {
    const gen = project.media.reserve(slot,{capability:'video',inputs:{planId:done,prompt:'secret script'},route:{provider:'secret-provider'}});
    project.media.updateGeneration(gen.id,'submitted',{jobId:'private-order'});
    project.media.updateGeneration(gen.id,'failed',{reason:'private-error'});
  }
  project.media.reserve(slot,{capability:'video'});
  const media = project.media.addMedia(episodeSlot(1,'final'),Buffer.from('bytes'),{kind:'video',ext:'mp4',inputs:{planId:done,duration:40}});
  project.media.decide(media.id,'accepted',{actor:'user:web'});
  const qc = digest => project.lineage.saveQcReceipt({targetType:'delivery',targetId:media.id,episode:1,fileDigest:digest,profileId:'profile',profileVersion:'1',ruleVersion:'1',verdict:'pass',report:{}});
  qc('old-digest');
  const report = async () => (await request(url)).json();
  const old = await report();
  assert.equal(old.local.find(x => x.planId === done).row.final.qc,'unknown');
  qc(media.digest);
  const form = {revision:0,data:{inputTokens:100,cachedInputTokens:40,outputTokens:20,paidAmount:0,currency:'CNY',requiredInterventions:0,unwanted:'private-extra'}};
  const writeUrl = url + '/' + done;
  assert.equal((await request(writeUrl,form)).status,200);
  assert.equal((await request(writeUrl,form)).status,200);
  assert.equal((await request(writeUrl,{revision:0,data:{inputTokens:11}})).status,409);
  assert.equal((await request(writeUrl,{revision:1,data:{inputTokens:2,cachedInputTokens:3}})).status,400);
  assert.equal((await request(url,undefined,reviewer)).status,403);
  assert.equal((await request(writeUrl,form,reviewer)).status,403);
  assert.equal((await fetch(svc.url + url)).status,401);
  const {summary,local} = await report();
  assert.equal(summary.runs.length,2);
  assert.equal(summary.unassignedGenerations,1);
  const row = local.find(x => x.planId === done).row;
  assert.equal(row.final.qc,'pass');
  assert.equal(row.generations.failed,2);
  assert.equal(row.generations.withOrderId,1);
  assert.equal(row.kickoffPageSeconds,21);
  assert.equal(row.selfReported.paidAmount,0);
  const other = local.find(x => x.planId === cancelled).row;
  assert.equal(other.selfReported.inputTokens,null);
  assert.equal(other.final,null);
  assert.equal(other.observedUserControls,1);
  const serialized = JSON.stringify(summary);
  for (const value of [root,done,cancelled,media.id,'user:web','private-','secret','unwanted']) assert.ok(!serialized.includes(value));
  assert.ok(!JSON.stringify(project.plans.events(done)).includes('inputTokens'));
  const evaluated = {...form, revision:1, mediaId:media.id, data:{...form.data, blindReview:'pass'}};
  assert.equal((await request(writeUrl,evaluated)).status,200);
  assert.equal((await report()).local.find(p => p.planId === done).row.blindReview,'pass');
  const recut = project.media.addMedia(episodeSlot(1,'final'),Buffer.from('recut'),{kind:'video',ext:'mp4',inputs:{planId:done,duration:44}});
  project.media.decide(recut.id,'accepted',{actor:'user:web'});
  const updated = (await report()).local.find(p => p.planId === done);
  assert.equal(updated.row.blindReview,null);
  assert.equal(updated.row.final.qc,'unknown');
  assert.equal((await request(writeUrl,{...evaluated,revision:2})).status,409);
  assert.deepEqual((await readUsage()).total, {attempts:2, reported:0, agent:null, media:null, review:null, reviews:0, reviewsReported:0});
  const gen = project.media.listGenerations(slot)[0];
  const receipt = {source:'media', receiptId:'private-order', totalTokens:700};
  project.media.reportTokenReceipt(gen.id,receipt,'receipt-1');
  project.media.reportTokenReceipt(gen.id,receipt,'receipt-replay');
  const ep2 = project.media.reserve('shot/E002/abc/video',{capability:'video'});
  project.media.updateGeneration(ep2.id,'submitted',{jobId:'order-2'});
  project.media.reportTokenReceipt(ep2.id,{source:'agent',receiptId:'agent-2',totalTokens:0},'receipt-2');
  const asset = project.media.reserve('asset/主角/portrait',{capability:'image'});
  project.media.updateGeneration(asset.id,'submitted',{jobId:'order-3'});
  project.media.reportTokenReceipt(asset.id,{source:'agent',receiptId:'agent-3',totalTokens:150},'receipt-3');
  assert.deepEqual(await readUsage(), {
    total:{attempts:4,reported:3,agent:150,media:700,review:null,reviews:0,reviewsReported:0},
    groups:[{key:1,attempts:2,reported:1,agent:null,media:700,review:null,reviews:0,reviewsReported:0},
      {key:2,attempts:1,reported:1,agent:0,media:null,review:null,reviews:0,reviewsReported:0},
      {key:'assets',attempts:1,reported:1,agent:150,media:null,review:null,reviews:0,reviewsReported:0}]
  });
  const pending = project.media.addReview(media.id, {outcome:'pending',checks:{},reasons:[]});
  const second = project.media.addReview(media.id, {outcome:'pass',checks:{},reasons:[]});
  const reviewUrl = '/api/projects/' + created.projectId + '/reviews/' + pending.id + '/usage';
  const reviewReceipt = {source:'agent',receiptId:'vision-inference',totalTokens:730};
  assert.equal((await readUsage()).total.review, null);
  assert.equal((await request(reviewUrl,{tokenReceipt:{...reviewReceipt,totalTokens:-1}})).status,400);
  assert.equal((await request(reviewUrl,{tokenReceipt:reviewReceipt},reviewer)).status,403);
  for (let i=0;i<2;i++) assert.deepEqual(await (await request(reviewUrl,{tokenReceipt:reviewReceipt})).json(), {projectId:created.projectId,reviewUsage:{reviewId:pending.id,totalTokens:730}});
  assert.equal((await request(reviewUrl,{tokenReceipt:{...reviewReceipt,totalTokens:12}})).status,409);
  assert.throws(() => project.media.reportReviewUsage(second.id,reviewReceipt), /已绑定/);
  assert.throws(() => project.media.reportTokenReceipt(asset.id,reviewReceipt), /已计入审片/);
  assert.throws(() => project.media.reportReviewUsage(second.id,{source:'agent',receiptId:'agent-3',totalTokens:150}), /已计入生成/);
  project.media.reportReviewUsage(second.id,{source:'agent',receiptId:'free',totalTokens:0});
  const counts = await readUsage();
  assert.deepEqual(counts.total,{attempts:4,reported:3,agent:150,media:700,review:730,reviews:2,reviewsReported:2});
  assert.equal(counts.groups[0].review,730);
  assert.equal(counts.groups[2].review,null);
  assert.equal((await request(usageUrl,undefined,reviewer)).status,403);
  for (const script of ['production-report','plan-view']) assert.equal((await fetch(svc.url + '/' + script + '.js')).status,200);
});

import { summarizeTrial } from '../bin/summarize-trial.js';
test('整批替换重复导出，未知费用和缺失订单不被当作零，缓存输入只计一次', () => {
  const row = {sampleId:'sample',template:'delivery',state:'completed',started:true,degradedShots:0,generations:{records:3},
    final:{state:'accepted',qc:'pass',sampleId:'final',seconds:60},blindReview:'pass',
    selfReported:{inputTokens:100,cachedInputTokens:80,outputTokens:25,paidAmount:5,currency:'USD',requiredInterventions:0}};
  const sample = {schemaVersion:1,scope:'all_project_plans',batchId:'a'.repeat(24),unassignedGenerations:0,runs:[row]};
  const good = summarizeTrial([sample,sample]);
  assert.equal(good.projects,1); assert.equal(good.tokensPerQualifiedMinute,125);
  assert.equal(good.paidPerQualifiedMinuteByUnit.USD,5); assert.equal(good.confirmedZeroInterventionShare,1);
  const cancelled = {...row,state:'cancelled',final:null,selfReported:{}};
  const mixed = summarizeTrial([sample,{...sample,runs:[row,cancelled]}]);
  assert.equal(mixed.confirmedZeroInterventionShare,0.5);
  assert.equal(mixed.tokensPerQualifiedMinute,null); assert.equal(mixed.paidPerQualifiedMinuteByUnit,null);
  assert.equal(summarizeTrial([{...sample,unassignedGenerations:1}]).tokensPerQualifiedMinute,null);
});

test('已有 v23 作品升级后保留未开始的制作单，支持离线补录和重开',t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'ob-migrate-report-'));
  t.after(() => fs.rmSync(temp,{recursive:true,force:true}));
  const root = path.join(temp,'old');
  createProject(root);
  let project = openProject(root);
  const plan = project.plans.createPlan({template:'prepare',title:'old',spec:{},steps:[],actor:'user:web'});
  project.close();
  const db = new DatabaseSync(path.join(root,'.openbacklot','project.sqlite'));
  db.exec('ALTER TABLE generations DROP COLUMN token_receipts; DROP TABLE review_token_receipts; DROP TABLE plan_report_observations; PRAGMA user_version=23'); db.close();
  project = openProject(root);
  assert.equal(project.plans.reportObservation(plan.id),null);
  project.plans.saveReportObservation(plan.id,0,{paidAmount:1,currency:'TWD'});
  project.close();
  project = openProject(root);
  assert.equal(project.plans.reportObservation(plan.id).data.paidAmount,1);
  project.close();
});
