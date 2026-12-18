import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startService } from '../apps/service/server.js';
import { run, locate, probe } from '../packages/media/tools.js';
import { prepareNarration, splitNarration } from '../apps/service/edit-narration.js';

test('旁白可以按文案分句，拒绝跨作品引用、重叠、任意路径和云端引擎',()=>{
  const lines=splitNarration('一张车票。清晨出发！\nWhat now?',6);
  assert.equal(lines.length,3);
  assert.equal(lines[0].start,0);
  assert.equal(lines.at(-1).end,6);
  const cue={start:.15,end:.8,text:'入场。'};
  const prepare=spec=>prepareNarration(spec,{assets:[]},2,()=>assert.fail('must not resolve other files'));
  for(const spec of [{cues:[cue,cue]},{cues:[{...cue,assetId:'other'}]},{cues:[{...cue,path:'bad'}]},
    {subtitleId:'foreign'},{text:'ok',engine:'cloud'},{text:'ok',cues:[cue]},{text:'ok',voice:'../voice'},
    {text:'ok',volume:-.3},{text:'ok',duckDb:80},{cues:[{...cue,start:1,end:3}]}])assert.throws(()=>prepare(spec));
  assert.deepEqual(prepare({cues:[cue]}).cues,[cue]);
});

test('纯剪辑工作台与通用 MCP 共享独立旁白、指定版交付、配乐和可撤销历史',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg 和 ffprobe');
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ob-edit-voice-')));
  const svc=await startService({home:path.join(dir,'home'),port:0});
  t.after(async()=>{await svc.close();fs.rmSync(dir,{recursive:true,force:true})});
  const token=svc.workspace.addHost('codex');
  const cookie=(await fetch(svc.mintTicket().url,{redirect:'manual'})).headers.get('set-cookie').split(';')[0];
  const call=async(name,args)=>{
    const res=await fetch(svc.url+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    const raw=await res.json();
    assert.ok(raw.result,JSON.stringify(raw.error));
    return JSON.parse(raw.result.content[0].text);
  };
  const root=path.join(dir,'short');
  const {projectId}=await call('manage_project',{action:'create',title:'品牌片',mode:'edit',path:root});
  const edit=(revision,cutPlan,mode='preview')=>call('compose_episode',{projectId,episode:1,action:'edit',mode,revision,cutPlan,includeDetails:true});
  const wait=async r=>{
    assert.ok(r.job,r.error?.message);
    for(let i=0;i<8&&r.job.state==='running';i++)r=await edit(r.revision,{op:'read',jobId:r.job.id,waitMs:5000});
    assert.equal(r.job.state,'done',r.job.error);
    return r;
  };
  const footage=path.join(dir,'picture.mp4'),voice=path.join(dir,'sample.wav');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=c=navy:s=320x180:d=3:r=30','-an','-c:v','libx264',footage]);
  await run('ffmpeg',['-v','error','-f','lavfi','-i','sine=f=440:d=0.6:r=48000',voice]);
  const bin=await edit(0,{op:'import',sources:[voice],libraryOnly:true});
  assert.equal(bin.plan.music,null);
  assert.equal(bin.duration,0);
  const imported=await edit(1,{op:'import',sources:[footage]});
  assert.equal(imported.duration,3);
  const scored=await wait(await edit(2,{op:'score',style:'electronic',bpm:120,seed:3}));
  assert.equal(scored.revision,3);
  const base=await edit(3,{op:'read'});
  const assetId=bin.assets[0].id;
  assert.notEqual(base.plan.music,assetId);
  const web=await fetch(svc.url+'/api/projects/'+projectId+'/edit',{method:'POST',headers:{cookie,origin:svc.url,'content-type':'application/json'},
    body:JSON.stringify({revision:3,cutPlan:{op:'narration',action:'generate',cues:[{start:.22,end:1,text:'测试一句',assetId},{start:1.82,end:2.95,text:'再来一句',assetId}]}})});
  const speech=await wait(await web.json());
  assert.equal(speech.revision,4);
  assert.equal(speech.narration.count,2);
  const saved=await edit(4,{op:'read'});
  assert.equal(saved.plan.music,base.plan.music);
  assert.equal(saved.plan.subtitle,null);
  assert.equal(saved.plan.narration.engine,'imported');
  const {subtitleId,assetId:stem}=saved.plan.narration;
  const file=id=>path.join(root,'剪辑','素材',id+saved.assets.find(a=>a.id===id).ext);
  assert.equal((await probe(file(stem))).duration,3);
  assert.match(fs.readFileSync(file(subtitleId),'utf8'),/00:00:01,820/);
  assert.ok((await edit(3,{op:'narration',action:'remove'})).error);
  const out=await wait(await edit(4,{op:'render'},'final'));
  assert.ok(out.outputs[0].file);
  const muted=await edit(4,{op:'narration',action:'set',enabled:false,volume:.92,duckDb:11});
  assert.equal(muted.plan.narration.enabled,false);
  const removed=await edit(5,{op:'narration',action:'remove'});
  assert.ok(!removed.plan.narration);
  assert.equal(removed.plan.music,base.plan.music);
  const pack=await edit(6,{op:'bundle',title:'保留旧版旁白',id:out.outputs[0].id,includeNarration:true});
  assert.ok(pack.bundle,pack.error?.message);
  for(const name of ['旁白.wav','旁白.srt','旁白.txt'])assert.ok(pack.bundle.files.includes(name));
  assert.equal(fs.readFileSync(path.join(root,pack.bundle.dir,'旁白.txt'),'utf8'),'测试一句\n再来一句\n');
  const restored=await edit(6,{op:'undo'});
  assert.equal(restored.plan.narration.assetId,stem);
  assert.equal(restored.plan.narration.duckDb,11);
  const failure=await edit(7,{op:'narration',cues:[{start:0,end:.12,text:'来不及',assetId}]});
  const bad=await edit(7,{op:'read',jobId:failure.job.id,waitMs:10000});
  assert.equal(bad.job.state,'failed');
  assert.equal(bad.revision,7);
  assert.equal(bad.narration.assetId,stem);
  assert.equal(bad.assetCount,saved.assets.length);
  assert.equal(fs.readdirSync(path.join(root,'剪辑')).some(n=>n.startsWith('narration-')),false);
});
