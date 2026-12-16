import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import { createProject, openProject } from '../packages/project/index.js';

const main = readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8');
function bridge(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ob-turn-'));
  const root = path.join(dir, 'work');
  createProject(root);
  const project = openProject(root), pid = project.manifest.projectId;
  t.after(() => { project.close(); rmSync(dir,{recursive:true,force:true}); });
  let handler, callNo = 0;
  const writes = [];
  const event = (name, sessionId, data = {}, extra = {}) =>
    handler({type:'event',name:'did-turn-' + name,data:{sessionId,endReason:'completed',...data},...extra});
  const call = (id,args,tool='get_content') => handler({type:'tool-call',callId:'id-' + ++callNo,tool,
    args:{projectId:pid,session_context:{session_id:id},...args}});
  const context = {BroadcastChannel:class {}, cindy:{
    onHostMessage(fn) { handler ??= fn; }, async send() {},
    tasks:{capabilities:async () => ({}),send:async cmd => {await event('start',cmd.taskId);return {runId:'run'};}},
    node:{async request({params:{name,arguments:args}}) {
      if (name === '_turn_usage') {
        writes.push(args);
        assert.equal(args.projectId,pid);
        project.media.recordTurnUsage(args);
      }
      return {ok:true,result:{structuredContent:{projectId:args.projectId}}};
    }}
  }};
  runInNewContext(main,context);
  return {event,call,project,pid,context,writes,read:()=>project.media.projectTokenUsage().turns};
}

test('只有本轮唯一作品可计入，缓存和分段不重复，工具正文和会话编号不落账',async t=>{
  const {event,call,project,pid,writes,read} = bridge(t);
  await event('start','private-session');
  await call('private-session',{episode:2,kind:'episode',text:'private content'},'save_content');
  await call('private-session',{episode:2,kind:'episode'});
  await event('end','private-session',{agent:'codex',model:'test',usage:{
    inputTokens:12,outputTokens:3,cacheReadTokens:8,cacheCreationTokens:2,requests:[{inputTokens:99}]}});
  await event('end','private-session',{usage:{inputTokens:200}});
  await event('start','private-session');
  await event('end','private-session',{usage:{inputTokens:500}});
  await call('other',{projectId:pid});
  await call('other',{projectId:'another'});
  await event('end','other',{usage:{inputTokens:1000}});
  await call('lost',{});
  await event('end','lost',{usage:{inputTokens:400}},{dropped:1});
  assert.equal(writes.length,1);
  assert.doesNotMatch(JSON.stringify(writes),/private-session|private content/);
  assert.equal(project.media.recordTurnUsage(writes[0]).recorded,false);
  assert.equal(read().total.tokens,25);
  assert.equal(read().groups[0].stage,'script');
  assert.equal(read().groups[0].episode,2);
  assert.equal(project.media.projectTokenUsage().total.agent,null);
  assert.throws(()=>project.media.recordTurnUsage({...writes[0],key:'bad',usage:{inputTokens:-1}}),/格式无效/);
});

test('独立审片即使没调用工具也按原素材归属，异常和中断保留已回报量',async t=>{
  const {context,pid,project,read,event,call} = bridge(t);
  const media = project.media.addMedia('shot/E003/abc/video',Buffer.from('test'),{kind:'video',ext:'mp4'});
  await context.runCommand({phase:'send',projectId:pid,kind:'perception',key:'dispatch1',taskId:'blind',
    context:{mediaId:media.id}});
  await event('end','blind',{endReason:'error',usage:{requests:[{inputTokens:5},{outputTokens:4,cacheReadTokens:2}]}});
  await call('s',{episode:3,shot:2},'prepare_generation');
  await call('s',{episode:3,shot:3},'record_review');
  await event('end','s',{endReason:'interrupted',usage:{outputTokens:0}});
  await call('s',{episode:4});
  await event('end','s');
  const {total,groups} = read();
  assert.equal(total.turns,3);
  assert.equal(total.reported,2);
  assert.equal(total.errors,1);
  assert.equal(total.interrupted,1);
  assert.equal(total.tokens,11);
  const review = groups.find(g=>g.role==='reviewer');
  assert.deepEqual([review.episode,review.shot,review.stage,review.tokens],[3,'abc','review',11]);
  assert.equal(groups.find(g=>g.stage==='mixed').shot,null);
  assert.equal(groups.find(g=>g.episode===4).tokens,null);
  assert.equal(groups.find(g=>g.stage==='mixed').tokens,0);
});

test('并发轮次各自计算，跨集不分摊，空闲会话不沿用过去的作品',async t=>{
  const {event,call,read} = bridge(t);
  await call('one',{episode:1,shot:1},'prepare_generation');
  await call('two',{episode:2,seq:3},'edit_storyboard');
  await call('one',{episode:3,shot:1},'prepare_generation');
  await event('end','two',{usage:{inputTokens:21}});
  await event('end','one',{usage:{outputTokens:9}});
  await call('three',{episode:1});
  await event('start','three');
  await event('end','three',{usage:{inputTokens:33}});
  assert.equal(read().total.turns,2);
  assert.deepEqual(read().groups.map(g=>[g.episode,g.shot,g.tokens]),[[2,'3',21],[null,null,9]]);
});

test('长轮次重复查询不丢素材归属，生成和审片关联仅按实际编号去重', async t => {
  const {project,call,event,read} = bridge(t);
  const slot = 'asset/主角/portrait';
  const order = project.media.reserve(slot,{capability:'image'});
  project.media.updateGeneration(order.id,'submitted',{jobId:'job1'});
  const media = project.media.addMedia(slot,Buffer.from('image'),{kind:'image',ext:'png',generation:order.id});
  const review = project.media.addReview(media.id,{outcome:'pass',checks:{},reasons:[]});
  for (let i=0;i<135;i++) await call('long',{generationId:order.id},'record_generation');
  await call('long',{reviewId:review.id},'record_review');
  await call('long',{reviewId:review.id},'record_review');
  await event('end','long',{usage:{inputTokens:10,cacheReadTokens:2}});
  const {groups,recent} = read();
  assert.equal(groups[0].workScope,'assets');
  assert.equal(recent[0].generations,1);
  assert.equal(recent[0].reviews,1);
  assert.equal(recent[0].tokens,12);
  assert.equal(recent[0].stage,'mixed');
  assert.equal(project.media.projectTokenUsage().total.reported,0);
  assert.equal(project.media.projectTokenUsage().total.reviewsReported,0);
  assert.ok(!JSON.stringify(recent).includes(order.id));
});

test('v28 作品升级后可见历史轮次，缺失的关联不猜测，逐轮列表有界',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const root=mkdtempSync(path.join(os.tmpdir(),'ob-usage-v28-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'project');
  createProject(dir);
  openProject(dir).close();
  const db=new DatabaseSync(path.join(dir,'.openbacklot','project.sqlite'));
  db.exec("DROP TABLE cindy_turn_context; PRAGMA user_version=28; INSERT INTO cindy_turn_usage(id,stage,role,reason,created,input,output,cache_read) VALUES ('old','mixed','chat','completed','2026-01-01T00:00:00Z',12,3,41)");
  db.close();
  const p=openProject(dir);
  t.after(()=>p.close());
  const old=p.media.projectTokenUsage().turns;
  assert.equal(old.total.tokens,56);
  assert.equal(old.recent[0].workScope,'project');
  assert.equal(old.recent[0].reviews,null);
  for(let i=0;i<32;i++)p.media.recordTurnUsage({key:'turn-'+i,role:'chat',reason:'completed',targets:[{episode:2,stage:'review'}],usage:{inputTokens:1}});
  const {total,recent}=p.media.projectTokenUsage().turns;
  assert.equal(total.tokens,88);
  assert.equal(recent.length,30);
});

test('项目有整轮数据但无单笔回执时显示真实用量与工作量，不渲染空白柱状图',async t=>{
  const saved = globalThis.document;
  t.after(()=>{ if(saved)globalThis.document=saved;else delete globalThis.document; });
  globalThis.document={createElement:()=>({children:[],append(child){this.children.push(child);},setAttribute(){}})};
  const {projectTokenChart}=await import('../apps/workbench/production-report.js');
  const extract=node=>typeof node==='string'?node:[node.textContent,...node.children.map(extract)].filter(Boolean).join(' ');
  const row={attempts:3,reported:0,reviews:7,reviewsReported:0,agent:null,review:null,media:null};
  const g={stage:'mixed',role:'chat',turns:3,reported:3,tokens:16871740,inputTokens:616497,outputTokens:40971,cacheReadTokens:16214272};
  const chart={total:{...row,attempts:6,reviews:10},groups:[{...row,key:1},{...row,key:'assets',reviews:3}],
    turns:{total:g,groups:[g],recent:[{...g,created:'2026-12-14T04:01:41Z'}]}};
  const text=extract(projectTokenChart('project',chart));
  assert.match(text,/16,871,740 Token/);
  assert.match(text,/生成 6 次.*审片 10 次/);
  assert.match(text,/作品共用或跨集/);
  assert.doesNotMatch(text,/未回报|回执合计/);
  chart.total.media=chart.groups[0].media=0;
  chart.total.reported=chart.groups[0].reported=1;
  const withReceipt=extract(projectTokenChart('project',chart));
  assert.match(withReceipt,/媒体模型 0 Token/);
  assert.match(withReceipt,/独立回执合计 0 Token/);
});

test('宿主不支持整组审片附件时不能只发送提示词或遗漏接戏参考',async t=>{
  const {context,pid}=bridge(t);
  await assert.rejects(context.runCommand({phase:'send',projectId:pid,kind:'perception',key:'dispatch2',taskId:'blind',
    requiredAttachments:2,attachments:[{name:'excerpt.mp4',base64:'QQ=='}]}),/附件不完整/);
});

test('续拍与写作只在同会话同作品复用摘要，展开、写入与新会话不继承',async t=>{
  const {call,context}=bridge(t);
  const seen=[];
  context.cindy.node.request=async ({params:{name,arguments:args}})=>{
    if (!name.startsWith('_')) seen.push(args);
    return {ok:true,result:{structuredContent:{projectId:args.projectId,shotContextKey:'shotA',guideDigest:'g1'}}};
  };
  for (const [session,options] of [['a',{}],['a',{}],['b',{}],['a',{projectId:'other'}],['a',{includeSteps:true}]])
    await call(session,{resume:true,...options},'get_plan');
  for (const episode of [1,1,2]) await call('a',{kind:'episode',episode},'get_writing_guide');
  await call('a',{kind:'episode',episode:1},'save_content');
  assert.deepEqual(seen.map(s=>s.knownShotContext || s.knownGuideDigest || '-'),['-','shotA','-','-','-','-','g1','-','-']);
});

test('部分用量按字段回退，独立结算分段不叠加，缺失值不会伪装成零',async t=>{
  const {event,call,read,project}=bridge(t);
  await call('s',{episode:1},'record_review');
  await event('end','s',{usage:{inputTokens:5,cacheCreateTokens:4,requests:[
    {inputTokens:5,outputTokens:2,cacheReadTokens:41},
    {outputTokens:9,cacheReadTokens:200,includedInTurnTotal:false}
  ]}});
  assert.equal(read().total.tokens,52);
  await call('s',{episode:1,kind:'episode'},'save_content');
  await event('end','s',{usage:{segmentsComplete:false,requests:[{inputTokens:110}]}});
  const {byStage}=project.media.episodeUsage(1).projectTurns;
  assert.equal(byStage.script.reported,0);
  assert.equal(byStage.script.tokens,null);
  assert.equal(byStage.review.cacheWrite,4);
  assert.equal(byStage.review.cacheRead,41);
});
