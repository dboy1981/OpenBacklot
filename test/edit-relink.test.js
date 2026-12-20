import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {startService} from '../apps/service/server.js';
import {run,locate} from '../packages/media/tools.js';
import {relinkPlan,relinkWarnings} from '../apps/service/edit-relink.js';
import {mappedCues} from '../apps/service/edit-sound.js';

const video=(id,duration)=>({id,kind:'video',digest:'d-'+id,duration,width:720,height:1280,hasAudio:true});

test('替换原片改绑片段、换画、叠加层和背景，时间差同步移到字幕映射上',()=>{
  const from=video('old',20),to=video('new',25),other=video('cam',30);
  const plan={clips:[
    {id:'old',start:2,end:6,speed:1,anchor:{from:0,start:2,end:6,speed:1},
      visualOverrides:[{id:'cam',digest:'d-cam',from:3,to:4,start:8,end:9,speed:1,baseSpeed:1}]},
    {id:'cam',start:0,end:5,speed:1,anchor:null,fx:{key:{background:'old'}},
      visualOverrides:[{id:'old',digest:'d-old',from:1,to:2,start:10,end:11,speed:1,baseSpeed:1}]},
    {id:'old',start:.5,end:3,speed:2,anchor:{from:4,start:.5,end:3,speed:2}}
  ],layers:[{assetId:'old',start:0,end:2,sourceStart:4},{assetId:'cam',start:0,end:2}],music:null,subtitle:null};
  const moved=relinkPlan(plan,from,to,1.5);
  assert.deepEqual(moved.rebound,{clips:2,overrides:1,pictures:0,backgrounds:1,layers:1});
  const [a,b,c]=moved.plan.clips;
  assert.deepEqual([a.id,a.start,a.end,a.anchor],['new',3.5,7.5,{from:0,start:3.5,end:7.5,speed:1}]);
  assert.deepEqual(a.visualOverrides[0],{id:'cam',digest:'d-cam',from:4.5,to:5.5,start:8,end:9,speed:1,baseSpeed:1});
  assert.deepEqual([b.id,b.start,b.fx.key.background],['cam',0,'new']);
  assert.deepEqual(b.visualOverrides[0],{id:'new',digest:'d-new',from:1,to:2,start:11.5,end:12.5,speed:1,baseSpeed:1});
  assert.deepEqual([c.start,c.end,c.anchor.start],[2,4.5,2]);
  assert.deepEqual(moved.plan.layers.map(l=>[l.assetId,l.sourceStart]),[['new',5.5],['cam',undefined]]);
  assert.equal(plan.clips[0].id,'old','原时间线不应被改动');

  // The new file starts later than the old one: a mapping that began before its head keeps the same subtitle clock.
  const late=relinkPlan({clips:[{id:'old',start:3,end:6,speed:2,anchor:{from:10,start:1,end:6,speed:2}}]},from,to,-2);
  assert.deepEqual(late.plan.clips[0],{id:'new',start:1,end:4,speed:2,anchor:{from:10.5,start:0,end:4,speed:2}});
  assert.throws(()=>relinkPlan(plan,from,video('short',6),0),e=>e.code==='CONFLICT'&&/第 1 段|换画/.test(e.message));
  assert.throws(()=>relinkPlan(plan,from,to,-1),e=>e.code==='CONFLICT'&&/第 3 段/.test(e.message));

  assert.deepEqual(relinkWarnings(from,to),[]);
  const notes=relinkWarnings(from,{...video('wide',20),width:640,height:360,hasAudio:false},{overlays:2,lyrics:true});
  assert.equal(notes.length,5,notes.join());
  assert.match(notes.join(),/画幅比例不同.*分辨率低于.*没有声音.*2 个动效层.*歌词/);

  const image=id=>({id,kind:'image',digest:'d-'+id,duration:3,width:800,height:800});
  const still=relinkPlan({clips:[{id:'pic',start:0,end:8},{id:'cam',start:0,end:2,picture:'pic'}]},image('pic'),image('sharp'));
  assert.deepEqual(still.plan.clips.map(c=>[c.id,c.end,c.picture]),[['sharp',8,undefined],['cam',2,'sharp']]);
});

async function setup(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ob-relink-')));
  const svc=await startService({home:path.join(dir,'home'),port:0});
  t.after(async()=>{await svc.close();fs.rmSync(dir,{recursive:true,force:true})});
  const token=svc.workspace.addHost('codex');
  const cookie=(await fetch(svc.mintTicket().url,{redirect:'manual'})).headers.get('set-cookie').split(';')[0];
  const agent=async(name,args)=>{
    const r=await fetch(svc.url+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    return JSON.parse((await r.json()).result.content[0].text);
  };
  const p=await agent('manage_project',{action:'create',mode:'edit',path:path.join(dir,'换原片'),title:'换原片',prompt:'剪个短片'});
  const projectId=p.projectId;
  const edit=(op,revision,params={},includeDetails=true)=>agent('compose_episode',{action:'edit',episode:1,projectId,revision,includeDetails,cutPlan:{op,...params}});
  const upload=(query,file)=>fetch(svc.url+'/api/projects/'+projectId+'/edit/upload?'+new URLSearchParams(query),
    {method:'POST',headers:{cookie,origin:svc.url,'content-type':'application/octet-stream'},body:fs.readFileSync(file)});
  return {dir,p,edit,upload};
}

test('按原声核对后把压缩素材换成原片，保留剪辑和字幕，可撤销，对不上时不改时间线',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,p,edit,upload}=await setup(t);
  const f=name=>path.join(dir,name);
  const ff=args=>run('ffmpeg',['-v','error',...args]);
  const voice=(seed,duration,out)=>ff(['-f','lavfi','-i','anoisesrc=color=pink:seed='+seed+':duration='+duration+':r=48000:amplitude=0.3',
    '-af',"volume='0.25+0.7*abs(sin(2*PI*t*1.1))':eval=frame",f(out)]);
  await voice(42137,12,'take.wav');
  await voice(977,12,'other.wav');
  // The transfer copy is small and starts 1.2 s into the camera original.
  await ff(['-f','lavfi','-i','testsrc2=s=180x320:r=25:d=12','-i',f('take.wav'),'-b:v','60k','-c:a','aac','-b:a','48k',f('small.mp4')]);
  await ff(['-f','lavfi','-i','testsrc2=s=360x640:r=25:d=13.2','-i',f('take.wav'),'-af','adelay=1200:all=1','-c:a','aac',f('original.mp4')]);
  await ff(['-f','lavfi','-i','testsrc2=s=640x360:r=25:d=12','-i',f('other.wav'),'-c:a','aac',f('other.mp4')]);
  await ff(['-f','lavfi','-i','testsrc2=s=360x640:r=25:d=6','-i',f('take.wav'),'-t','6','-c:a','aac',f('short.mp4')]);
  await ff(['-f','lavfi','-i','color=c=red:s=160x90','-frames:v','1',f('still.png')]);
  fs.writeFileSync(f('lines.srt'),'1\n00:00:01,000 --> 00:00:02,500\n第一句\n\n2\n00:00:06,000 --> 00:00:08,000\n第二句\n');

  let s=await edit('import',0,{sources:[f('small.mp4'),f('lines.srt')]});
  const small=s.assets.find(a=>a.kind==='video');
  s=await edit('patch',s.revision,{changes:[{op:'cut',start:3,end:5}]});
  assert.deepEqual(s.plan.clips.map(c=>[c.start,c.end]),[[0,3],[5,12]]);
  const before=s.revision,library=()=>fs.readdirSync(path.join(p.path,'剪辑','素材')).length;
  const files=library();

  // A different take, a still and a copy that lacks the tail must leave everything as it was.
  const wrong=await edit('relink',before,{id:small.id,source:f('still.png')});
  assert.equal(wrong.error.code,'INVALID',JSON.stringify(wrong).slice(0,300));
  const short=await edit('relink',before,{id:small.id,source:f('short.mp4')});
  assert.equal(short.error.code,'CONFLICT',JSON.stringify(short).slice(0,300));
  assert.match(short.error.message,/第 2 段/);
  assert.equal(library(),files,'失败的替换不应留下文件');
  const other=await edit('relink',before,{id:small.id,source:f('other.mp4')});
  assert.equal(other.relink.state,'uncertain',JSON.stringify(other.relink));
  assert.equal(other.revision,before);
  assert.deepEqual(other.plan.clips.map(c=>c.id),[small.id,small.id]);
  assert.equal(other.assets.some(a=>a.id===other.relink.to.id),true,'待核对的文件留在素材库');

  const done=await edit('relink',before,{id:small.id,source:f('original.mp4')});
  assert.equal(done.relink.state,'applied',JSON.stringify(done.relink??done.error));
  assert.equal(done.relink.sync.method,'sound');
  assert.ok(Math.abs(done.relink.sync.offsetSeconds-1.2)<=.01,JSON.stringify(done.relink.sync));
  assert.deepEqual(done.relink.rebound,{clips:2,overrides:0,pictures:0,backgrounds:0,layers:0});
  assert.deepEqual([done.relink.from.width,done.relink.to.width],[180,360]);
  assert.ok(done.relink.to.mbps>done.relink.from.mbps);
  assert.equal(done.revision,before+1);
  const fresh=done.relink.to.id,d=done.relink.sync.offsetSeconds;
  for(const [i,[start,end]] of [[0,3],[5,12]].entries()){
    const c=done.plan.clips[i];
    assert.equal(c.id,fresh);
    assert.ok(Math.abs(c.start-start-d)<.002&&Math.abs(c.end-end-d)<.002,JSON.stringify(c));
  }
  const cues=[{start:1,end:2.5,text:'第一句'},{start:6,end:8,text:'第二句'}];
  assert.deepEqual(mappedCues(done.plan,cues),mappedCues(s.plan,cues),'字幕应停在原来的成片时间');
  assert.deepEqual(mappedCues(done.plan,cues).map(q=>[q.start,q.end]),[[1,2.5],[4,6]]);
  assert.equal(done.duration,s.duration);
  assert.equal(done.assets.some(a=>a.id===small.id),true,'旧素材保留，撤销和旧版本仍可用');

  const undone=await edit('undo',done.revision);
  assert.deepEqual(undone.plan.clips.map(c=>[c.id,c.start,c.end]),[[small.id,0,3],[small.id,5,12]]);
  const again=await edit('relink',undone.revision,{id:small.id,withId:fresh});
  assert.equal(again.relink.state,'applied');
  assert.equal(again.assets.length,undone.assets.length);
  assert.equal((await edit('relink',again.revision,{id:small.id,withId:fresh})).error.code,'CONFLICT');
  assert.equal((await edit('relink',again.revision,{id:fresh,withId:fresh})).error.code,'INVALID');

  // A checked offset overrides sound, and the workbench can send a file straight from the browser.
  const back=await edit('relink',again.revision,{id:fresh,withId:small.id,offsetSeconds:-d});
  assert.equal(back.relink.sync.method,'manual');
  assert.deepEqual(back.plan.clips.map(c=>[c.id,c.start,c.end]),[[small.id,0,3],[small.id,5,12]]);
  const forced=await edit('relink',back.revision,{id:small.id,withId:other.relink.to.id,offsetSeconds:0});
  assert.equal(forced.relink.state,'applied');
  assert.match(forced.relink.warnings.join(),/画幅比例不同/);
  const restored=await edit('undo',forced.revision);
  fs.copyFileSync(f('original.mp4'),f('camera.mp4'));
  const sent=await upload({revision:restored.revision,name:'camera.mp4',replace:small.id},f('camera.mp4'));
  const viaWeb=await sent.json();
  assert.equal(sent.status,200,JSON.stringify(viaWeb).slice(0,300));
  assert.equal(viaWeb.relink.state,'applied');
  assert.deepEqual(viaWeb.plan.clips.map(c=>c.id),[fresh,fresh]);
});
