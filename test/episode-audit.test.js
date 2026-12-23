import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createProject,openProject,shotSlot } from '../packages/project/index.js';
import { episodeAudit } from '../apps/service/episode-audit.js';

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ob-audit-'));
  const root=path.join(dir,'work');
  createProject(root);
  const p=openProject(root);
  t.after(()=>{ p.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  const slot=shotSlot(1,'s01','video');
  const board={shots:[{id:'s01',seq:1}]};
  const read=()=>episodeAudit(p,1,board);
  return {p,slot,read};
}

test('整集复盘分开记订单和版本，隔离其他集、图片、未提交预留及跨集用量',t=>{
  const {p,slot,read}=fixture(t);
  const order=(jobId,target=slot,server='mivo')=>{
    const g=p.media.reserve(target,{capability:'video',route:{server}});
    p.media.updateGeneration(g.id,'submitted',{jobId});
    p.media.updateGeneration(g.id,'failed',{reason:'test'});
    return g;
  };
  const first=order('a');
  order('a');
  order('b');
  order('b',slot,'different');
  order('other',shotSlot(2,'s01','video'));
  order('image',shotSlot(1,'s01','first_frame'));
  p.media.reserve(slot,{capability:'video'});
  p.media.reportTokenReceipt(first.id,{source:'media',receiptId:'a',totalTokens:240},'usage');
  p.media.recordTurnUsage({key:'one',role:'chat',reason:'completed',targets:[{episode:1,stage:'review'}],usage:{inputTokens:32,cacheReadTokens:60}});
  p.media.recordTurnUsage({key:'both',role:'chat',reason:'completed',targets:[{episode:1},{episode:2}],usage:{inputTokens:1000}});
  const seq=p.latestEventSeq();
  const a=read();
  assert.deepEqual(a.orders,{first:1,retakes:2,reserved:1,inFlight:0,unknown:0,missingJobId:0});
  assert.equal(a.receipts.media.tokens,240);
  assert.equal(a.receipts.agent.tokens,null);
  assert.equal(a.turns.turns,1);
  assert.equal(a.turns.input,32);
  assert.equal(a.turns.cacheRead,60);
  assert.equal(a.turns.output,null);
  assert.equal(a.reuseRate,null);
  assert.equal(p.latestEventSeq(),seq);
  assert.deepEqual(read(),a);
});

test('复审、补证与新版分开计，未关联原单的采纳版本不计入已证实复用',t=>{
  const {p,slot,read}=fixture(t);
  const add=(n,extra={})=>p.media.addMedia(slot,Buffer.from('video'+n),{kind:'video',ext:'mp4',...extra});
  const v1=add(1), v2=add(2);
  const review=(id,outcome)=>p.media.addReview(id,{outcome,method:'frames',checks:{},findings:[],reasons:[]});
  review(v1.id,'pending');review(v1.id,'fail');review(v1.id,'fail');
  const pass=review(v2.id,'pass');
  p.media.reportReviewUsage(pass.id,{source:'agent',receiptId:'review',totalTokens:0},'receipt');
  p.media.decide(v2.id,'accepted',{actor:'user:web'});
  const a=read();
  assert.equal(a.orders.retakes,0);
  assert.equal(a.versions,2);
  assert.deepEqual(a.reviews,{records:4,versions:2,rechecks:1,afterPending:1,passed:1,failed:1});
  assert.equal(a.receipts.review.tokens,0);
  assert.equal(a.receipts.review.reported,1);
  assert.equal(a.accepted.unlinked,1);
  assert.equal(a.reuseRate,null);
  const v3=add(3,{source:'local_repair',inputs:{repairedFrom:v2.id}});
  p.media.decide(v3.id,'accepted',{actor:'user:web'});
  assert.equal(read().reuseRate,1);
  assert.equal(read().localVersions,1);
});

test('全作品缓存峰值可追溯到最近三十轮以前，不把跨集用量分摊至当前集', t=>{
  const {p,read}=fixture(t);
  p.media.recordTurnUsage({key:'peak',role:'chat',reason:'completed',targets:[{episode:1},{episode:2}],usage:{cacheReadTokens:9534140}});
  for(let i=0;i<31;i++) p.media.recordTurnUsage({key:'short-'+i,role:'worker',reason:'completed',targets:[{episode:1}],usage:{outputTokens:1}});
  const audit=read();
  assert.equal(audit.projectTurns.maxSingleTurnCacheRead,9534140);
  assert.equal(audit.projectTurns.total.tokens,9534171);
  assert.equal(audit.turns.cacheRead,null);
  assert.equal(audit.turns.output,31);
  assert.equal(audit.tokenAlerts.find(x=>x.code==='HISTORICAL_SINGLE_TURN_CACHE_READ').observed,9534140);
});
