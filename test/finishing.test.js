import test from 'node:test';
import assert from 'node:assert/strict';
import { assessIssues } from '../apps/service/viewer-cut.js';
import { rescueFor } from '../apps/service/take-rescue.js';

test('盲看只删除观众明确指出的镜内停顿，保护对白、字幕、音轨、转场和镜头两端',()=>{
  const row = {id:'s001',seq:1,start:0,end:6,take:{kind:'video'}};
  const options = { timeline:[row], shots:new Map([[row.id,{}]]),audio:{silences:[[1,4]]},cues:[] };
  const drag = { kind:'drag',start:2,end:3,evidence:'动作重复' };
  const assess = (opts={},issues=[drag])=>assessIssues({watched:'full',issues},{...options,...opts});
  assert.deepEqual(assess().cuts,[{start:2,end:3}]);
  for (const opts of [
    {audio:{silences:[]}}, {audio:{silences:[[2,3]]}}, {cues:[{start:2.8,end:5}]},
    {shots:new Map([[row.id,{line:'等一等'}]])},{shots:new Map()},
    {timeline:[{...row,voice:{mediaId:'v'}}]}, {timeline:[{...row,take:{kind:'image'}}]},
    {timeline:[{...row,audioLead:.2}]},{timeline:[{...row,transitionIn:'fade'}]},
    {timeline:[row,{id:'s002',start:2.9,end:7}]},{timeline:[row,{id:'s002',start:6,end:7,audioLead:.1}]},
    {unsafe:'原版已送审'}
  ]) {
    const r = assess(opts);
    assert.equal(r.cuts.length,0,JSON.stringify(opts));
    assert.ok(r.issues[0].reason);
  }
  for (const extra of [{start:.1,end:.5},{start:5,end:5.95},{end:3.6},{kind:'sound'},{kind:'performance'}])
    assert.equal(assess({audio:null},[{...drag,...extra}]).cuts.length,0);
  assert.equal(assess({},[drag,{...drag,kind:'unclear'}]).cuts.length,0);
  assert.equal(assess({audio:null},[drag,{...drag,start:4,end:4.5}]).cuts.length,1);
  assert.equal(assess({},[]).cuts.length,0);
});

test('拼镜不跨过在途单、采纳、送审、旧分镜、失败声音和机器阻断',()=>{
  const make = (id,start,end)=>({id,state:'candidate',current:true,usableRanges:[{start,end,evidence:id}],
    reviews:[{id:'r'+id,outcome:'fail',checks:{sound:{conclusion:'pass'}},footage:{duration:6,hasAudio:true}}]});
  const a = make('a',0,3), b = make('b',2.5,6);
  const result = (other={},slot={},shot={})=>rescueFor({versions:[a,{...b,...other}],...slot},shot,'storyboard').splicePreview;
  assert.equal(result().spliceTakes.audioMode,'opening');
  assert.equal(result().spliceTakes.endingStart,3);
  for (const v of [{current:false},{current:null},{submitted:true},{state:'rejected'},{inputs:{repairedFrom:'x'}},
    {reviews:[{...b.reviews[0],findings:[{level:'block'}]}]}, {usableRanges:[{start:4,end:6,evidence:'不足'}]}])
    assert.equal(result(v),undefined);
  for (const state of ['unknown','submitted','reserved']) assert.equal(result({},{generations:[{state}]}),undefined);
  assert.equal(result({},{accepted:'x'}),undefined);
  assert.equal(result({},{},{line:'再见'}),undefined);
  a.reviews[0].checks.sound.conclusion='fail';
  assert.equal(result(),undefined);
});

import { compactMcpBody } from '../apps/service/mcp-compact.js';

test('成片状态简报保留每个版本、渲染错误、进行中的进度、未通过的质检和导出路径',()=>{
  const qc = {id:'q',targetId:'v',verdict:'fail',report:{summary:{failed:1},items:[
    {ruleId:'qc1',verdict:'pass'},{ruleId:'qc2',verdict:'fail',severity:'block',observed:'-20 LUFS',repairHint:'混音'},
    {ruleId:'qc3',verdict:'unknown'},{ruleId:'qc4',verdict:'waived'}]}};
  const v = {id:'v',number:1,state:'accepted',submitted:true,upToDate:false,file:'approved.mp4',srt:'approved.srt',
    inputs:{timeline:[{id:'x'}],duration:9},qcReceipt:qc,reviews:[{id:'r',outcome:'fail',reasons:['断句']}]};
  const status = {slots:{final:{accepted:v.id,versions:[v,{id:'c',state:'candidate',submitted:true}]}},
    renders:[{state:'failed',id:'r1',error:{code:'DISK_FULL'}},{state:'running',id:'r2',progress:{shot:3}}],
    delivered:v,qcReceipts:[qc],nleExport:{savedPath:'edit.xml'},shotTrafficLight:{yellowShots:[{seq:2}]},
    guidance:{owner:'user',message:'核对交付'}};
  const call = args=>compactMcpBody('compose_episode',{action:'status',...args},status);
  assert.equal(call({includeDetails:true}),status);
  const slim = call({});
  assert.deepEqual(call({includeDetails:false}),slim);
  assert.deepEqual(slim.guidance,status.guidance);
  assert.deepEqual(slim.shotTrafficLight,status.shotTrafficLight);
  assert.equal(slim.delivered.upToDate,false);
  assert.equal(slim.delivered.srt,v.srt);
  assert.equal(slim.delivered.inputs,undefined);
  assert.deepEqual(slim.slots.final.versions.map(m=>m.id),['v','c']);
  assert.equal(slim.slots.final.versions[1].submitted,true);
  assert.deepEqual(slim.delivered.review.reasons,['断句']);
  assert.equal(slim.qcReceipts.length,1);
  assert.deepEqual(slim.qcReceipts[0].flags.map(i=>i.verdict),['fail','unknown','waived']);
  assert.equal(slim.qcReceipts[0].flags[0].repairHint,'混音');
  assert.equal(slim.renders[0].error.code,'DISK_FULL');
  assert.equal(slim.renders[1].progress.shot,3);
  assert.equal(slim.nleExport.savedPath,'edit.xml');
});

test('单版试剪只用实测无声短边缘，不凭猜测切掉对白、缺陷时间不明或有冲突的片段',()=>{
  const a={id:'m',state:'candidate',current:true,digest:'v1',reviews:[{id:'r1',outcome:'fail',
    checks:{visual:{conclusion:'fail',evidence:'5.6–5.9 秒画面虚焦'}},footage:{duration:6,hasAudio:false},
    highlights:[{start:0,end:5.5,evidence:'已松手'}]}]};
  const get=(v={},review={},slot={},shot={})=>rescueFor({versions:[{...a,reviews:[{...a.reviews[0],...review}],...v}],...slot},shot,'board').trimPreview;
  assert.equal(get().end,5.5);
  const issue=evidence=>({checks:{visual:{conclusion:'fail',evidence}}});
  assert.ok(get({},issue('最后0.4秒画面虚焦')));
  assert.ok(get({usableRanges:[{start:0.5,end:6,evidence:'稳'}]},issue('开头0.3秒模糊')));
  for(const s of ['末尾变形','2秒手部变形','2–5.8 秒糊','7 秒异常','2秒和5.7秒均有问题'])
    assert.equal(get({},issue(s)),undefined,s);
  for(const v of [{current:false},{submitted:true},{state:'rejected'},{inputs:{repairedFrom:'x'}},
    {usableRanges:[{start:0,end:4.1,evidence:'不够长'}]}]) assert.equal(get(v),undefined);
  for(const r of [{findings:[{level:'block'}]},{footage:{duration:6,hasAudio:true}},{highlights:[]},{footage:{duration:5}}])
    assert.equal(get({},r),undefined);
  for(const s of [{line:'再见。'},{speaker:'林夏'}]) assert.equal(get({},{},{},s),undefined);
  for(const slot of [{accepted:'old'},{generations:[{state:'submitted'}]}]) assert.equal(get({},{},slot),undefined);
});
