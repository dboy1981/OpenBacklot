import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {startService} from '../apps/service/server.js';
import {run,probe,locate} from '../packages/media/tools.js';

async function setup(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ob-edits-')));
  const svc=await startService({home:path.join(dir,'home'),port:0});
  t.after(async()=>{await svc.close();fs.rmSync(dir,{recursive:true,force:true})});
  const token=svc.workspace.addHost('codex');
  const cookie=(await fetch(svc.mintTicket().url,{redirect:'manual'})).headers.get('set-cookie').split(';')[0];
  const agent=async(name,args)=>{
    const r=await fetch(svc.url+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    const body=await r.json();
    return JSON.parse(body.result.content[0].text);
  };
  const web=(url,body)=>fetch(svc.url+'/api'+url,{method:body?'POST':'GET',headers:{cookie,origin:svc.url,'content-type':'application/json'},body});
  const p=await agent('manage_project',{action:'create',mode:'edit',path:path.join(dir,'本地剪辑'),title:'本地剪辑',prompt:'剪个短片'});
  assert.equal(p.mode,'edit',JSON.stringify(p).slice(0,350));
  const projectId=p.projectId;
  const edit=(op,revision,params={},mode='preview')=>agent('compose_episode',{action:'edit',episode:1,projectId,mode,revision,cutPlan:{op,...params}});
  return {dir,agent,web,projectId,edit,p};
}

test('纯剪辑从空项目开始，恢复与重新打开都不引导创作或下单',async t=>{
  const {agent,web,projectId,edit,p}=await setup(t);
  assert.equal(p.revision,0);
  assert.equal((await agent('manage_project',{action:'open',path:p.path})).mode,'edit');
  assert.equal((await agent('manage_project',{action:'list'})).find(v=>v.projectId===projectId).mode,'edit');
  assert.equal((await (await web('/projects/'+projectId)).json()).mode,'edit');
  const plan=await agent('get_plan',{projectId,resume:true,includeSteps:false});
  assert.deepEqual(plan.plan.clips,[]);
  assert.equal(plan.guidance.tool,'compose_episode');
  assert.ok((await agent('prepare_generation',{projectId,use:'next',episode:1,shot:1})).error);
  assert.ok((await agent('record_generation',{projectId,action:'reserve',operationId:'no-generation'})).error);
  assert.ok((await edit('render',0)).error);
  assert.ok((await edit('save',0,{plan:{clips:[{id:'unknown'}]}})).error);
  assert.equal((await edit('read')).revision,0);
  const normal=await agent('manage_project',{action:'create',path:path.join(p.path,'..','常规项目'),title:'常规项目'});
  assert.ok((await agent('compose_episode',{projectId:normal.projectId,action:'edit',episode:1})).error);
});

test('导入、去重、重排、裁切、变速、配乐、静音片段、版本与播放器',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit,projectId,web,p}=await setup(t);
  const f=n=>path.join(dir,n);
  const ff=args=>run('ffmpeg',['-v','error',...args]);
  await ff(['-f','lavfi','-i','color=c=red:s=160x90:d=1.2','-an',f('red.mp4')]);
  await ff(['-f','lavfi','-i','color=c=blue:s=90x160:d=1','-f','lavfi','-i','sine=frequency=200:duration=1','-shortest',f('blue.mp4')]);
  await ff(['-f','lavfi','-i','sine=frequency=300:duration=1',f('music.wav')]);
  await ff(['-f','lavfi','-i','color=c=black:s=160x90','-frames:v','1',f('black.png')]);
  const url='/projects/'+projectId+'/edit';
  const uploaded=await web(url+'/upload?name=red.mp4&revision=0',fs.readFileSync(f('red.mp4')));
  const u=await uploaded.json();
  assert.equal(u.revision,1,JSON.stringify(u).slice(0,320));
  const imported=await edit('import',1,{sources:['blue.mp4','red.mp4','music.wav','black.png'].map(f)});
  assert.equal(imported.assets?.length,4,JSON.stringify(imported).slice(0,400));
  const [red,blue,image]=imported.plan.clips;
  assert.equal(imported.assets[0].hasAudio,false);
  assert.equal(imported.assets[1].hasAudio,true);
  assert.equal(imported.plan.music,imported.assets[2].id);
  assert.ok((await edit('save',1,{plan:{clips:[]}})).error);
  const revised=await edit('save',2,{plan:{ratio:'16:9',clips:[{...blue,start:.1,end:.9,speed:2},{...red,end:.5},{...image,end:.4}]}});
  assert.equal(revised.duration,1.3,JSON.stringify(revised).slice(0,400));
  const wait=async (mode)=>{
    let state=await edit('render',3,{},mode);
    for(let n=0; n<200 && state.job?.state==='running';n++){
      await new Promise(done=>setTimeout(done,100));state=await edit('read');
    }
    assert.equal(state.job?.state,'done',JSON.stringify(state.job??state.error));
    const out=state.outputs.at(-1),file=path.join(p.path,out.file);
    const info=await probe(file);
    assert.ok(info.video&&info.audio);
    assert.ok(Math.abs(info.duration-1.3)<.15,String(info.duration));
    assert.equal(info.video.width,mode==='preview'?640:1920);
    const res=await web(url+'/'+out.id);
    assert.equal(res.status,200);
    assert.equal((await res.arrayBuffer()).byteLength,fs.statSync(file).size);
    return out;
  };
  await wait('preview');
  const output=await wait('final');
  assert.equal((await edit('render',3,{},'final')).output.id,output.id);
  const restored=await edit('restore',3,{revision:2});
  assert.equal(restored.revision,4);
  assert.deepEqual(restored.plan,imported.plan);
  assert.equal(restored.outputs.length,2);
  const seam=(await edit('seam',4,{id:output.id,clip:1,radius:.2})).seam;
  assert.equal(seam.cutInPreview,.2);
  assert.deepEqual(seam.parts.map(c=>c.id),[blue.id,red.id]);
  const seamInfo=await probe(seam.preview);
  assert.ok(seamInfo.audio&&Math.abs(seamInfo.duration-.4)<.1);
  assert.ok((await edit('seam',4,{id:output.id,clip:3})).error);
  const trace=(await edit('trace',4,{id:output.id,start:.2,end:.6})).trace;
  assert.equal(trace.revision,3);
  assert.deepEqual(trace.parts.map(c=>[c.id,c.sourceStart,c.sourceEnd]),[[blue.id,.5,.9],[red.id,0,.2]]);
  assert.equal((await edit('trace',4,{id:output.id,start:.4,end:.9})).trace.total,1);
  assert.equal((await edit('trace',3,{start:0,end:1})).error.code,'CONFLICT');
  const batch=await edit('qc',4,{ids:[red.id,blue.id,output.id,red.id,image.id]});
  assert.equal(batch.qc?.items.length,4,JSON.stringify(batch).slice(0,480));
  assert.equal(batch.qc.failed,1);
  assert.equal(batch.qc.items[0].audio,null);
  assert.ok(batch.qc.items[0].intervals.some(r=>r.kind==='freeze'));
  assert.ok(Number.isFinite(batch.qc.items[1].audio.integratedLufs));
  assert.equal(batch.qc.items[2].outputRevision,3);
  assert.equal((await edit('qc',4,{id:blue.id})).qc.items[0].cached,true);
  const spec={id:red.id,compareId:blue.id,times:[.1,.4],offsetSeconds:.2};
  const result=await edit('pair',4,spec);
  assert.ok(result.pair?.preview,JSON.stringify(result).slice(0,420));
  const {video}=await probe(result.pair.preview);
  assert.deepEqual([video.width,video.height],[768,512]);
  assert.ok(Math.abs(result.pair.rows[0].right-.3)<.05);
  const {stdout}=await run('ffmpeg',['-v','error','-i',result.pair.preview,'-pix_fmt','rgb24','-f','rawvideo','-']);
  const sample=x=>Array.from(stdout.subarray((128*768+x)*3,(128*768+x)*3+3));
  assert.ok(sample(192)[0]>210 && sample(576)[2]>210);
  assert.equal((await edit('pair',4,spec)).pair.cached,true);
  fs.writeFileSync(result.pair.preview,'broken preview');
  const regenerated=(await edit('pair',4,spec)).pair;
  assert.equal(regenerated.cached,false);
  assert.equal((await probe(regenerated.preview)).video.width,768);
  const shifted=(await edit('pair',4,{...spec,times:[.4],offsetSeconds:-.2})).pair;
  assert.ok(Math.abs(shifted.rows[0].right-.2)<.05);
  assert.equal((await edit('pair',4,{...spec,times:[.9]})).error.code,'INVALID');
  assert.equal((await edit('read')).revision,4);
  assert.equal((await edit('qc',4,{ids:Array(13).fill(red.id)})).error.code,'INVALID');
  assert.ok((await edit('qc',4,{id:'../other'})).error);
  fs.appendFileSync(path.join(p.path,'剪辑','素材',blue.id+'.mp4'),'changed');
  assert.equal((await edit('qc',4,{id:blue.id})).error.code,'CONFLICT');
});

test('纯剪辑按时长粗剪、抽帧，固定时间字幕在试片本身可见',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit,p}=await setup(t);
  const file=path.join(dir,'原片.mp4'),subs=path.join(dir,'标题.srt');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=c=black:s=160x90:d=2',file]);
  fs.writeFileSync(subs,'1\n00:00:00,000 --> 00:00:00,900\n纯剪辑 TEST\n');
  const state=await edit('import',0,{sources:[file,subs]});
  assert.equal(state.assets.length,2);
  assert.equal(state.plan.subtitle,state.assets[1].id);
  const peek=await edit('sample',1,{id:state.assets[0].id,times:[.1,.8]});
  assert.equal(peek.sample.frames.length,2);
  await edit('patch',1,{changes:[{op:'settings',subtitleMode:'fixed'}]});
  const rough=await edit('rough',2,{seconds:1});
  assert.equal(rough.duration,1,JSON.stringify(rough.error));
  const filters=await run('ffmpeg',['-hide_banner','-filters']);
  if(!/\bsubtitles\b/.test(filters.stdout.toString())&&!fs.existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')&&!process.env.OPENBACKLOT_CHROME)return t.skip('缺少字幕渲染器');
  let r=await edit('render',3);
  for(let n=0;n<350&&r.job?.state==='running';n++){
    await new Promise(done=>setTimeout(done,100));r=await edit('read');
  }
  assert.equal(r.job?.state,'done',JSON.stringify(r.job));
  const {stdout}=await run('ffmpeg',['-v','error','-ss','0.45','-i',path.join(p.path,r.outputs[0].file),'-frames:v','1','-f','rawvideo','-pix_fmt','gray','-']);
  assert.ok(stdout.filter(x=>x>150).length>30,'黑底应出现实际的白色字幕像素');
});

test('按成片秒数跨变速片段删除，批量修改原子保存，连续撤销重做与冲突保护',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit,p}=await setup(t);
  const f=path.join(dir,'片段.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:d=6',f]);
  const imported=await edit('import',0,{sources:[f]});
  const patch=(revision,...changes)=>edit('patch',revision,{changes});
  const saved=await patch(1,{op:'copy',clip:1},{op:'set',clip:1,speed:2},{op:'set',clip:2,start:1,end:4});
  assert.equal(saved.revision,2);
  assert.equal(saved.duration,6);
  assert.equal(saved.plan,undefined);
  assert.equal(saved.assets,undefined);
  assert.equal((await edit('read',null,{at:1.5,count:1})).sourceTime,3);
  const boundary=await edit('read',null,{at:3,count:1});
  assert.equal(boundary.clip,2);
  assert.equal(boundary.sourceTime,1);
  assert.equal(boundary.clips.length,1);
  assert.equal((await patch(2,{op:'cut',start:2,end:4})).duration,4);
  assert.deepEqual((await edit('read')).plan.clips.map(c=>[c.start,c.end,c.speed]),[[0,4,2],[2,4,1]]);
  const bad=await patch(3,{op:'remove',clip:1},{op:'move',clip:5,to:1});
  assert.equal(bad.error.code,'INVALID');
  assert.equal((await edit('read')).revision,3);
  const undo=await edit('undo',3);
  assert.equal(undo.duration,6);
  assert.equal(undo.canRedo,true);
  assert.equal((await edit('undo',4)).clipCount,1);
  assert.equal((await edit('undo',5)).canUndo,false);
  assert.equal((await edit('read')).assets.length,1);
  assert.equal((await edit('redo',6)).clipCount,1);
  assert.equal((await edit('redo',7)).clipCount,2);
  assert.equal((await edit('redo',8)).duration,4);
  assert.equal((await edit('redo',9)).error.code,'INVALID');
  assert.equal((await edit('undo',4)).error.code,'CONFLICT');
  await edit('undo',9);
  const branch=await patch(10,{op:'split',at:1},{op:'move',clip:3,to:1},{op:'settings',ratio:'9:16'});
  assert.equal(branch.canRedo,false);
  assert.equal(branch.clipCount,3);
  assert.deepEqual((await edit('read')).plan.clips.map(c=>[c.start,c.end]),[[1,4],[0,2],[2,6]]);
  assert.equal((await edit('restore',11,{revision:3})).duration,4);
  assert.equal((await patch(12,{op:'set',clip:1,speed:2})).revision,12);
  assert.equal((await patch(12,{op:'insert',id:imported.assets[0].id,to:1})).clipCount,3);
  assert.equal(fs.existsSync(path.join(p.path,'剪辑','时间线.json')),true);
});

test('旧版时间线无撤销记录时恢复原顺序，重新打开后保留重做入口',async t=>{
  const {edit,p,agent}=await setup(t);
  await edit('save',0,{plan:{ratio:'9:16'}});
  await edit('save',1,{plan:{ratio:'1:1'}});
  const f=path.join(p.path,'剪辑','时间线.json');
  const legacy=JSON.parse(fs.readFileSync(f,'utf8'));
  delete legacy.navigation;
  fs.writeFileSync(f,JSON.stringify(legacy));
  await edit('undo',2);
  await agent('manage_project',{action:'open',path:p.path});
  assert.equal((await edit('read')).plan.ratio,'9:16');
  assert.equal((await edit('read')).canRedo,true);
  await edit('redo',3);
  assert.equal((await edit('read')).plan.ratio,'1:1');
});

test('百段剪辑只传修改项和摘要，按需取回完整时间线',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,agent,edit,projectId}=await setup(t);
  const f=path.join(dir,'图片.png');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=s=160x90','-frames:v','1',f]);
  const imported=await edit('import',0,{sources:[f]});
  const clip=imported.plan.clips[0];
  const plan={clips:Array.from({length:100},()=>({...clip}))};
  await edit('save',1,{plan});
  const full={op:'save',plan:structuredClone(plan)};
  full.plan.clips[49].end=2;
  const change={op:'patch',changes:[{op:'set',clip:50,end:2}]};
  const args={action:'edit',episode:1,projectId,revision:2};
  const request={...args,cutPlan:change};
  const compact=await agent('compose_episode',request);
  assert.equal(compact.clipCount,100);
  assert.equal(compact.duration,299);
  const detailed=await agent('compose_episode',{...request,revision:3,includeDetails:true});
  assert.deepEqual(detailed.plan.clips,full.plan.clips);
  assert.equal(detailed.revision,3);
  const bytes=v=>Buffer.byteLength(JSON.stringify(v));
  const small=bytes(request)+bytes(compact);
  const large=bytes({...args,cutPlan:full})+bytes(detailed);
  t.diagnostic('工具参数和回执 JSON 合计字节数（完整 / 局部） '+large+' / '+small);
  assert.ok(small<large/10);
  assert.equal((await edit('read',null,{at:148,count:1})).clip,50);
});

async function soundFixture(t){
  const ctx=await setup(t);
  const {dir,edit}=ctx;
  const file=path.join(dir,'停顿.mp4'),subs=path.join(dir,'时间.srt');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=c=black:s=160x90:d=5',
    '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=5','-af',"volume=0:enable='between(t,1.5,3.5)'",'-c:a','aac',file]);
  fs.writeFileSync(subs,'1\n00:00:00,200 --> 00:00:01,200\nBEFORE\n\n2\n00:00:03,800 --> 00:00:04,600\nAFTER\n');
  const state=await edit('import',0,{sources:[subs,file]});
  assert.equal(state.plan.subtitleMode,'follow');
  return ctx;
}

test('跟随字幕以启用时的时间线为准，跨段切除、移动、变速、复制和撤销不改动原文件',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir}=await soundFixture(t);
  const patch=(r,...changes)=>edit('patch',r,{changes});
  const cues=async()=> (await edit('captions')).cues.map(q=>[q.start,q.end,q.text]);
  const original=await cues();
  assert.deepEqual(original,[[.2,1.2,'BEFORE'],[3.8,4.6,'AFTER']]);
  await patch(1,{op:'split',at:.7});
  assert.deepEqual(await cues(),original);
  await patch(2,{op:'cut',start:.5,end:3.5},{op:'move',clip:2,to:1},{op:'set',clip:1,speed:2});
  assert.deepEqual(await cues(),[[.15,.55,'AFTER'],[.95,1.25,'BEFORE']]);
  await patch(3,{op:'copy',clip:1});
  assert.deepEqual(await cues(),[[.15,.55,'AFTER'],[.9,1.3,'AFTER'],[1.7,2,'BEFORE']]);
  await edit('undo',4);
  assert.equal((await edit('captions',null,{offset:1,count:1})).cues[0].text,'BEFORE');
  await patch(5,{op:'settings',subtitleMode:'fixed'});
  assert.deepEqual(await cues(),[[.2,1.2,'BEFORE']]);
  await patch(6,{op:'settings',subtitleMode:'follow'},{op:'cut',start:.1,end:1.2});
  assert.deepEqual(await cues(),[]);
  assert.equal((await edit('restore',7,{revision:1})).revision,8);
  assert.deepEqual(await cues(),original);
  assert.match(fs.readFileSync(path.join(dir,'时间.srt'),'utf8'),/03,800/);
});

test('检测内部静音先预览，应用后验证实际成片字幕像素、首尾音量与中间停顿',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,p}=await soundFixture(t);
  const patch=(r,...changes)=>edit('patch',r,{changes});
  assert.equal((await patch(1,{op:'set',clip:1,fadeOut:-1})).error.code,'INVALID');
  await patch(1,{op:'set',clip:1,fadeIn:.8,fadeOut:.8});
  assert.equal((await edit('pauses',2,{apply:'false'})).error.code,'INVALID');
  const preview=await edit('pauses',2);
  assert.equal(preview.pauses.count,1,JSON.stringify(preview).slice(0,400));
  assert.equal(preview.pauses.applied,false);
  assert.ok(Math.abs(preview.pauses.removed-1.7)<.05);
  assert.equal((await edit('read')).revision,2);
  assert.equal((await edit('pauses',1,{apply:true})).error.code,'CONFLICT');
  const applied=await edit('pauses',2,{apply:true});
  assert.equal(applied.pauses.applied,true);
  assert.equal(applied.clipCount,2);
  assert.equal(applied.revision,3);
  assert.equal((await edit('pauses',3,{apply:true})).revision,3);
  const clips=(await edit('read')).plan.clips;
  assert.deepEqual(clips.map(c=>[c.fadeIn,c.fadeOut]),[[.8,undefined],[undefined,.8]]);
  assert.ok(Math.abs((await edit('captions')).cues[1].start-2.1)<.05);
  const filters=await run('ffmpeg',['-hide_banner','-filters']);
  if(!/\bsubtitles\b/.test(filters.stdout.toString())&&!fs.existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')&&!process.env.OPENBACKLOT_CHROME)return t.skip('缺少字幕渲染器');
  let r=await edit('render',3,{},'final');
  for(let n=0;n<350&&r.job?.state==='running';n++){
    await new Promise(done=>setTimeout(done,100));r=await edit('read');
  }
  assert.equal(r.job?.state,'done',JSON.stringify(r.job));
  const out=r.outputs[0],file=path.join(p.path,out.file);
  assert.equal(out.subtitleCount,2);
  assert.ok(Math.abs(out.duration-3.3)<.1);
  const pixels=async at=>(await run('ffmpeg',['-v','error','-ss',String(at),'-i',file,'-frames:v','1','-vf','scale=640:360','-f','rawvideo','-pix_fmt','gray','-'])).stdout.filter(x=>x>150).length;
  assert.ok(await pixels(2.45)>30);
  assert.equal(await pixels(1.65),0);
  const {stdout}=await run('ffmpeg',['-v','error','-i',file,'-vn','-ar','8000','-ac','1','-f','s16le','-']);
  function level(start){
    let v=0;
    for(let j=Math.round(start*8000);j<Math.round(start*8000)+640;j++)v+=Math.abs(stdout.readInt16LE(j*2));
    return Math.round(v/640);
  }
  const levels=[.08,1,1.61,2.3,3.16].map(level);
  t.diagnostic(JSON.stringify({duration:out.duration,removed:applied.pauses.removed,levels}));
  assert.ok(levels[1]>500&&levels[3]>500&&levels[0]<levels[1]*.35&&levels[4]<levels[3]*.35&&levels[2]<100);
  assert.equal((await edit('undo',3)).duration,5);
  assert.equal((await edit('redo',4)).duration,applied.duration);
});

test('24 帧竖屏尾段变速，原声提前结束也能完成导出',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit,p}=await setup(t);
  const f=path.join(dir,'短音轨.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=180x320:r=24:d=6.04',
    '-f','lavfi','-i','sine=f=440:d=6','-c:v','libx264','-c:a','aac',f]);
  await edit('import',0,{sources:[f]});
  const cut=await edit('patch',1,{changes:[{op:'set',clip:1,start:3.356,speed:1.2,fadeOut:.4}]});
  let r=await edit('render',2);
  for(let n=0;n<150&&r.job?.state==='running';n++){
    await new Promise(done=>setTimeout(done,100));r=await edit('read');
  }
  if(r.job?.state==='running')await edit('cancel',2,{id:r.job.id});
  assert.equal(r.job?.state,'done',JSON.stringify(r.job));
  const info=await probe(path.join(p.path,r.outputs[0].file));
  assert.ok(info.video.height>info.video.width&&info.audio);
  assert.ok(Math.abs(info.duration-cut.duration)<.1);
});

test('按文稿搜索和剪辑，多选按原编号生效，数字、否定和改口仅提示复核',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit}=await setup(t);
  const f=path.join(dir,'口播.mp4'),srt=path.join(dir,'文稿.srt');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:d=9',f]);
  const text=['欢迎来到片场','欢迎来到片场。','今天只要20元','今天只要20元','请不要离开','请不要离开','不对，重说','谢谢观看'];
  fs.writeFileSync(srt,text.map((line,i)=>[i+1,'00:00:0'+i+',100 --> 00:00:0'+i+',900',line].join('\n')).join('\n\n'));
  await edit('import',0,{sources:[srt,f]});
  const suggestions=await edit('script',null,{filter:'suggested'});
  assert.deepEqual(suggestions.suggested,[1]);
  assert.equal(suggestions.matched,1);
  assert.equal((await edit('script',null,{query:'今天',offset:1})).lines[0].line,4);
  const review=await edit('script',null,{filter:'review'});
  for(const i of [3,5,7])assert.ok(review.lines.some(c=>c.line===i&&c.review&&!c.suggestion));
  assert.equal((await edit('cutLines',1,{lines:[1,0]})).error.code,'INVALID');
  assert.equal((await edit('patch',1,{changes:[{op:'settings',subtitleMode:'fixed'}]})).revision,2);
  const cut=await edit('cutLines',2,{lines:[7,1,7]});
  assert.deepEqual(cut.lineEdit,{count:2,removed:1.6});
  assert.equal(cut.duration,7.4);
  assert.equal(cut.plan,undefined);
  assert.equal((await edit('cutLines',2,{lines:[1]})).error.code,'CONFLICT');
  const after=await edit('script');
  assert.deepEqual(after.lines.map(c=>c.text),text.filter((_,i)=>i!==0&&i!==6));
  assert.equal(after.lines[0].start,.3);
  assert.equal((await edit('undo',3)).duration,9);
  assert.equal((await edit('read')).plan.subtitleMode,'fixed');
  assert.equal((await edit('redo',4)).duration,7.4);
});

test('按文稿单句编辑不覆盖原字幕且支持一步撤销，关联独立旁白同步更新文字',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit}=await setup(t);
  const f=path.join(dir,'画面.mp4'),srt=path.join(dir,'初稿.srt');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:d=6',f]);
  fs.writeFileSync(srt,'1\n00:00:00,500 --> 00:00:02,000\n第一句原稿\n\n2\n00:00:02,500 --> 00:00:04,500\n第二句错别字\n');
  const origRaw=fs.readFileSync(srt,'utf8');
  await edit('import',0,{sources:[srt,f]});
  assert.equal((await edit('editLine',1,{line:2,text:'   '})).error.code,'INVALID');
  assert.equal((await edit('editLine',1,{line:9,text:'越界'})).error.code,'INVALID');
  const edited=await edit('editLine',1,{line:2,text:'第二句已订正'});
  assert.equal(edited.revision,2);
  const after=await edit('script');
  assert.deepEqual(after.lines.map(c=>c.text),['第一句原稿','第二句已订正']);
  assert.equal(fs.readFileSync(srt,'utf8'),origRaw);
  await edit('undo',2);
  assert.deepEqual((await edit('script')).lines.map(c=>c.text),['第一句原稿','第二句错别字']);
});

test('拒绝误剪重叠句、全部内容和越界句子',async()=>{
  const {selectLines}=await import('../apps/service/edit-script.js');
  const lines=[{line:1,start:0,end:2},{line:2,start:1,end:3}];
  assert.throws(()=>selectLines(lines,[2],4),/重叠/);
  assert.throws(()=>selectLines(lines,[1,2],3),/整条/);
  assert.throws(()=>selectLines(lines,[3],4),/编号/);
  assert.deepEqual(selectLines(lines,[1,2],4).changes,[{op:'cut',start:0,end:3}]);
});

test('本机转写只分析一次原声，按倍速映射，默认不烧录，取消后不留半份稿件',async t=>{
  if(process.platform==='win32'||!locate().ffmpeg||!locate().ffprobe)return t.skip('需要本地命令行和 FFmpeg');
  const {edit,dir}=await soundFixture(t);
  const bin=path.join(dir,'test-whisper'),model=path.join(dir,'local.bin');
  for(const [key,value] of Object.entries({OPENBACKLOT_WHISPER_CLI:bin,OPENBACKLOT_WHISPER_MODEL:model})){
    const old=process.env[key];
    t.after(()=>{if(old==null)delete process.env[key];else process.env[key]=old});
    process.env[key]=value;
  }
  fs.writeFileSync(model,JSON.stringify({segments:[{start:.4,end:1.4,text:'试一试'}]}));
  fs.writeFileSync(bin,[
    '#!/usr/bin/env node',
    "const fs=require('node:fs'),args=process.argv,read=k=>args[args.indexOf(k)+1];",
    "fs.copyFileSync(read('-m'),read('-of')+'.json');",
    "fs.appendFileSync(__filename+'.count','x');"
  ].join('\n'),{mode:0o700});
  assert.equal((await edit('transcribe',1)).error.code,'INVALID');
  await edit('patch',1,{changes:[{op:'settings',subtitle:null},{op:'set',clip:1,speed:2},{op:'copy',clip:1}]});
  async function done(){
    for(let i=0;i<120;i++){
      const r=await edit('read');
      if(r.job?.state!=='running')return r;
      await new Promise(f=>setTimeout(f,50));
    }
    assert.fail('转写未结束');
  }
  const cancel=await edit('transcribe',2);
  await edit('cancel',2,{id:cancel.job.id});
  const stopped=await done();
  assert.equal(stopped.job.state,'cancelled');
  assert.equal(stopped.revision,2);
  assert.equal(stopped.assets.length,2);
  await edit('transcribe',2);
  const first=await done();
  assert.equal(first.job.state,'done',first.job.error);
  assert.equal(first.plan.burnCaptions,false);
  assert.equal(first.assets.length,3);
  assert.deepEqual((await edit('script')).lines.map(c=>[c.start,c.end]),[[.2,.7],[2.7,3.2]]);
  await edit('undo',3);
  await edit('transcribe',4);
  const again=await done();
  assert.equal(again.assets.length,3);
  assert.equal(fs.readFileSync(bin+'.count','utf8'),'x');
});

test('多版本整句试剪不改原片，配图写入画面，候选隔离并可采纳撤销',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit,p,agent}=await setup(t);
  const video=path.join(dir,'讲解.mp4'),picture=path.join(dir,'车站.png'),srt=path.join(dir,'口播.srt');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=c=black:s=320x180:d=8','-f','lavfi','-i','sine=f=440:d=8','-c:a','aac',video]);
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=c=white:s=160x100','-frames:v','1',picture]);
  fs.writeFileSync(srt,['欢迎来到片场','请看车站细节','这是末班车','今天就到这里'].map((line,i)=>
    [i+1,'00:00:0'+(i*2)+',200 --> 00:00:0'+(i*2+1)+',700',line].join('\n')).join('\n\n'));
  const initial=await edit('import',0,{sources:[video,picture,srt]});
  const pic=initial.assets[1].id;
  await edit('patch',1,{changes:[{op:'settings',burnCaptions:false}]});
  const args={targets:[1.6,3.1,3.2],keywords:['车站'],pin:[2]};
  const info=await edit('variants',2,{...args,planOnly:true});
  assert.equal(info.variants.length,2,JSON.stringify(info).slice(0,250));
  assert.deepEqual(info.variants[0].lines,[2]);
  assert.deepEqual(info.variants[0].pictures,[pic]);
  assert.deepEqual(info.variants[1].targets,[3.1,3.2]);
  assert.equal((await edit('variants',2,{targets:[1],pin:[2]})).error.code,'INVALID');
  assert.equal((await edit('variants',2,{targets:[2],labels:{bad:'车站'}})).error.code,'INVALID');
  assert.equal((await edit('read')).outputs.length,0);
  async function wait(){
    for(let i=0;i<220;i++){
      const r=await edit('read');
      if(r.job?.state!=='running'){assert.equal(r.job?.state,'done',JSON.stringify(r.job));return r}
      await new Promise(done=>setTimeout(done,100));
    }
    assert.fail('等待候选超时');
  }
  const start=await edit('variants',2,args);
  assert.equal(start.job.kind,'variants');
  const state=await wait();
  assert.equal(state.revision,2);
  assert.equal(state.drafts,undefined);
  assert.equal(state.plan.clips.length,2);
  assert.equal(state.outputs.length,2);
  const out=state.outputs[0];
  assert.ok(Math.abs(out.duration-1.5)<.1);
  const provenance=(await edit('trace',2,{id:out.id,at:.6})).trace;
  assert.equal(provenance.parts[0].picture,pic);
  assert.ok(provenance.parts[0].sourceStart>=2);
  assert.equal(provenance.duration,1.5);
  const {stdout}=await run('ffmpeg',['-v','error','-ss','0.4','-i',path.join(p.path,out.file),'-frames:v','1','-pix_fmt','gray','-f','rawvideo','-']);
  assert.ok(stdout[60*640+510]>200&&stdout[60*640+60]<20,'右上角应出现配图，左上角应保留原片');
  const normal=await edit('render',2);
  assert.equal(normal.job.kind,'render');
  assert.ok((await wait()).outputs.at(-1).duration>10);
  await agent('manage_project',{action:'open',path:p.path});
  const adopted=await edit('adopt',2,{id:out.id});
  assert.equal(adopted.duration,1.5);
  assert.equal((await edit('read')).plan.clips[0].picture,pic);
  assert.deepEqual((await edit('captions')).cues,[{start:0,end:1.5,text:'请看车站细节'}]);
  assert.equal((await edit('adopt',3,{id:state.outputs[1].id})).error.code,'CONFLICT');
  assert.equal((await edit('undo',3)).duration,11);
});

test('按文稿避让能在不烧字幕时独立压低有声段的配乐，关闭后保持原音量',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit,p}=await soundFixture(t);
  const music=path.join(dir,'音乐.wav');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=1000:duration=6',music]);
  await edit('import',1,{sources:[music]});
  const levels=[];
  for(const [i,ducking] of ['speech','off'].entries()){
    const revision=i+2;
    await edit('patch',revision,{changes:[{op:'settings',burnCaptions:false,ducking,volume:.8}]});
    let r=await edit('render',revision+1);
    for(let n=0;n<180&&r.job?.state==='running';n++){
      await new Promise(done=>setTimeout(done,100));r=await edit('read');
    }
    assert.equal(r.job?.state,'done',JSON.stringify(r.job));
    const out=r.outputs.at(-1);
    assert.equal(out.ducking,ducking);
    assert.equal(out.subtitleCount,0);
    const {stdout}=await run('ffmpeg',['-v','error','-i',path.join(p.path,out.file),'-vn','-ar','8000','-ac','1','-f','s16le','-']);
    const tone=t=>{
      let a=0,b=0;
      for(let j=0;j<1200;j++){
        const n=stdout.readInt16LE((t*8000+j)*2);
        a+=n*Math.cos(j*Math.PI/4);b+=n*Math.sin(j*Math.PI/4);
      }
      return Math.round(Math.hypot(a,b)/600);
    };
    levels.push([tone(.9),tone(2.2)]);
  }
  t.diagnostic('配乐频率分量，按文稿避让与关闭 '+JSON.stringify(levels));
  assert.ok(levels[0][0]<levels[1][0]*.45&&levels[1][0]>300);
  assert.ok(Math.abs(levels[0][1]-levels[1][1])<levels[1][1]*.1);
});

test('画面索引按素材缓存，校验帧号，自动映射裁切复制和变速的时间码，候选不改原片',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,p,agent}=await soundFixture(t);
  const id=(await edit('read')).plan.clips[0].id;
  const spec={id,start:0,end:2};
  const first=await edit('vision',1,spec);
  assert.equal(first.vision.frames.length,4);
  const key=first.vision.key;
  const rows=[{first:1,last:4,text:'走到站台',tags:['挥手','蓝衣']}];
  const wrong=await edit('vision',1,{...spec,key,observations:[{...rows[0],last:5}]});
  assert.equal(wrong.error.code,'INVALID');
  assert.equal((await edit('vision',1,{...spec,key:'wrong',observations:rows})).error.code,'CONFLICT');
  await edit('vision',1,{...spec,key,observations:rows});
  await agent('manage_project',{action:'open',path:p.path});
  const again=await edit('vision',1,spec);
  assert.equal(again.vision.cached,true);
  assert.equal(again.vision.frames,undefined);
  assert.equal((await edit('find',null,{query:'BEFORE',scope:'visual'})).total,0);
  assert.equal((await edit('find',null,{query:'BEFORE',scope:'speech'})).total,1);
  await edit('patch',1,{changes:[{op:'copy',clip:1},{op:'set',clip:1,start:1,speed:2}]});
  const r=await edit('find',null,{query:'蓝衣 挥手'});
  assert.deepEqual(r.hits.map(h=>[h.clip,h.from,h.to]),[[1,0,.5],[2,2,4]]);
  assert.equal((await edit('highlight',2,{query:'挥手',expected:r.hits[1]})).error.code,'CONFLICT');
  let preview=await edit('highlight',2,{query:'挥手',offset:1,expected:r.hits[1]});
  for(let i=0;i<200&&preview.job?.state==='running';i++){
    await new Promise(done=>setTimeout(done,100));preview=await edit('read');
  }
  assert.equal(preview.job.state,'done',JSON.stringify(preview.job));
  assert.equal(preview.revision,2);
  assert.equal(preview.outputs[0].variant.match.from,2);
  assert.equal((await edit('adopt',2,{id:preview.outputs[0].id})).duration,2);
  assert.equal((await edit('undo',3)).duration,7);
});

test('图片标注与视频画面共同参与选句和配图，未观察素材不推断内容',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit}=await soundFixture(t);
  const file=path.join(dir,'IMG_002.png');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=s=320x180','-frames:v','1',file]);
  const {assets}=await edit('import',1,{sources:[file]});
  assert.equal((await edit('find',null,{query:'雨伞'})).total,0);
  const img=assets.find(a=>a.kind==='image');
  for(const a of assets.filter(a=>['video','image'].includes(a.kind))){
    const opts=a===img?{id:a.id}:{id:a.id,start:3.8,end:4.6};
    const r=await edit('vision',2,opts);
    assert.ok(r.vision,JSON.stringify(r.error));
    const item={first:1,last:r.vision.frames.length,text:'红色雨伞',tags:['雨伞']};
    await edit('vision',2,{...opts,key:r.vision.key,observations:[item]});
  }
  const plan=await edit('variants',2,{targets:[1.1],keywords:['雨伞'],planOnly:true});
  assert.deepEqual(plan.variants[0].lines,[2]);
  assert.deepEqual(plan.variants[0].pictures,[img.id]);
});

test('隔离画面标注复用宿主队列，去重、验证附件与回执，异常输出不覆盖原索引',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {perceptionQueue}=await import('../apps/service/perception-router.js');
  const {createHash}=await import('node:crypto');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ob-vision-'));
  const db=new DatabaseSync(':memory:');
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true})});
  const q=perceptionQueue(db),store=new Map();
  const project={manifest:{projectId:'test'},media:{
    measurement:(d,k)=>structuredClone(store.get(d+k)),saveMeasurement:(d,k,v)=>store.set(d+k,v)}};
  const file=path.join(dir,'frame.png');
  fs.writeFileSync(file,'test-frame');
  const frame={time:.2,path:file,sha:createHash('sha256').update(fs.readFileSync(file)).digest('hex')};
  const packet={operation:'edit-vision',mediaId:'asset',mediaSha256:'digest',cacheKey:'key',coverage:{start:0,end:1},decomposed:{frames:[frame]}};
  const enqueue=()=>q.enqueue({project,packet,selection:{route:{modelId:'local-test'}}});
  const current=enqueue();
  assert.equal(enqueue().key,current.key);
  const ack=(phase,fields)=>q.ack({key:current.key,phase,...fields},project);
  ack('create',{taskId:'mock'});ack('get',{revision:1});
  const cmd=q.poll()[0];
  assert.equal(cmd.requiredAttachments,1);
  assert.equal(cmd.attachments.length,1);
  assert.match(cmd.text,/observations/);
  fs.writeFileSync(file,'changed');
  assert.equal(q.poll()[0].attachments.length,0);
  ack('send',{runId:'mock'});
  ack('watch',{status:'completed',output:JSON.stringify({observations:[{first:1,last:1,text:'窗边'}]})});
  assert.equal(q.getJob(current.key).result.count,1);
  const prior=store.get('digestedit-visual-index-v1');
  assert.equal(prior.key.observations[0].text,'窗边');
  const next=enqueue();
  for(const [phase,extra] of [['create',{taskId:'mock2'}],['get',{revision:2}],['send',{runId:'mock2'}],['watch',{status:'completed',output:'invalid'}]])
    q.ack({key:next.key,phase,...extra},project);
  assert.ok(q.getJob(next.key).error);
  assert.deepEqual(store.get('digestedit-visual-index-v1'),prior);
});

test('长片镜头扫描区分硬切和分析窗口，缓存切点并随标注更新覆盖情况',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit}=await setup(t);
  const f=path.join(dir,'长视频.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=160x90:r=10:d=25',
    '-f','lavfi','-i','color=white:s=160x90:r=10:d=4','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]','-map','[v]',f]);
  const id=(await edit('import',0,{sources:[f]})).assets[0].id;
  const {scan}=await edit('scenes',1,{id});
  assert.equal(scan.shots,2,JSON.stringify(scan));
  assert.equal(scan.cached,false);
  assert.equal(scan.total,4);
  assert.equal(scan.windows[3].start,25);
  assert.ok(scan.windows.every(w=>w.end-w.start<=12));
  const opts={id,start:25,end:29};
  const {vision}=await edit('vision',1,opts);
  await edit('vision',1,{...opts,key:vision.key,observations:[]});
  const next=await edit('scenes',1,{id,offset:3,count:1});
  assert.equal(next.scan.cached,true);
  assert.equal(next.scan.pending,3);
  assert.equal(next.scan.windows[0].indexed,true);
  assert.equal((await edit('read')).revision,1);
});

test('跨素材组接能查找时间线外的动作，按顺序出片，缺少步骤和过期方案不写入',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit,p}=await setup(t);
  const files=['white','black'].map(k=>path.join(dir,k+'.mp4'));
  for(const [i,k] of ['white','black'].entries())
    await run('ffmpeg',['-v','error','-f','lavfi','-i','color='+k+':s=160x90:r=25:d=3',files[i]]);
  const {assets}=await edit('import',0,{sources:files});
  for(const [i,a] of assets.entries()){
    const {vision}=await edit('vision',1,{id:a.id});
    await edit('vision',1,{id:a.id,key:vision.key,observations:[{first:2,last:5,text:i?'放下车票':'抬眼'}]});
  }
  await edit('patch',1,{changes:[{op:'remove',clip:1},{op:'remove',clip:1}]});
  assert.equal((await edit('find',null,{query:'抬眼'})).total,0);
  assert.equal((await edit('find',null,{scope:'library',query:'抬眼'})).hits[0].name,'white.mp4');
  const hit=(await edit('find',null,{scope:'library',query:'抬眼',forPicture:true})).hits[0];
  assert.deepEqual(hit.source,{assetId:assets[0].id,at:hit.start});
  assert.ok(hit.available>=hit.observed&&hit.observed>0);
  const steps=['放下车票','抬眼'];
  const plan=await edit('assemble',2,{steps,planOnly:true});
  assert.deepEqual(plan.assembly.sources.map(x=>x.name),['black.mp4','white.mp4']);
  assert.ok(plan.assembly.sources.every(x=>x.start<=.8&&x.end>2.24&&x.start>0));
  assert.equal((await edit('assemble',2,{steps,token:'stale'})).error.code,'CONFLICT');
  assert.equal((await edit('assemble',2,{steps:['抬眼','未知']})).error.code,'INVALID');
  assert.equal((await edit('read')).outputs.length,0);
  let r=await edit('assemble',2,{steps,token:plan.assembly.token});
  for(let i=0;i<200&&r.job?.state==='running';i++){
    await new Promise(done=>setTimeout(done,100));r=await edit('read');
  }
  assert.equal(r.job.state,'done',JSON.stringify(r.job));
  assert.equal(r.plan.clips.length,0);
  const out=r.outputs[0];
  assert.equal(out.variant.assembly.sources.length,2);
  const sample=async t=>(await run('ffmpeg',['-v','error','-ss',String(t),'-i',path.join(p.path,out.file),
    '-frames:v','1','-vf','scale=16:16','-pix_fmt','gray','-f','rawvideo','-'])).stdout[0];
  assert.ok(await sample(.3)<20);
  assert.ok(await sample(out.duration-.3)>230);
  assert.equal((await edit('adopt',2,{id:out.id})).clipCount,2);
  assert.equal((await edit('undo',3)).clipCount,0);
});

test('同源相邻动作共享采样帧只接一次，明确时间码保持原样',async()=>{
  const {assemble}=await import('../apps/service/edit-assembly.js');
  const a={id:'a',kind:'video',name:'同源',duration:6};
  const index=new Map([['a',[
    {start:0,end:3.5,firstTime:.3,lastTime:3,text:'放下车票',tags:[]},
    {start:2.5,end:6,firstTime:3,lastTime:5.6,text:'抬眼',tags:[]}
  ]]]);
  const s={revision:1,assets:[a]},base={clips:[]};
  const v=await assemble(null,s,base,index,{steps:['放下车票','抬眼'],refine:false});
  assert.deepEqual(v.plan.clips.map(c=>[c.start,c.end]),[[0,3],[3,6]]);
  const fixed=await assemble(null,s,base,index,{steps:[{id:'a',start:2,end:3.2}]});
  assert.deepEqual(fixed.plan.clips.map(c=>[c.start,c.end]),[[2,3.2]]);
});

test('智能精剪对照原剪辑，去除完全重复，比较同批版本，应用可撤销',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,p,agent}=await soundFixture(t);
  await edit('patch',1,{changes:[{op:'copy',clip:1},{op:'settings',burnCaptions:false}]});
  const estimate=await edit('polish',2,{planOnly:true});
  assert.equal(estimate.polish.length,3);
  assert.equal(estimate.polish[1].removed,1);
  assert.ok(estimate.polish[1].shortened>1.5);
  assert.equal((await edit('read')).outputs.length,0);
  assert.equal((await edit('polish',2,{pace:'bad'})).error.code,'INVALID');
  let r=await edit('polish',2,{pace:'balanced'});
  for(let i=0;i<400&&r.job?.state==='running';i++){
    await new Promise(done=>setTimeout(done,100));r=await edit('read');
  }
  assert.equal(r.job?.state,'done',JSON.stringify(r.job));
  assert.equal(r.revision,2);
  assert.equal(r.outputs.length,3);
  assert.equal(r.outputs[0].check.issues[0].kind,'repeat');
  assert.equal(r.outputs[0].check.issues[0].at,5);
  const chosen=r.outputs.find(o=>o.recommended);
  assert.equal(chosen?.variant.polish.style,'balanced');
  await agent('manage_project',{action:'open',path:p.path});
  const {comparison}=await edit('compare');
  assert.equal(comparison.recommended,chosen.id);
  assert.equal(comparison.ranks[0].check.dialogue,'mapped');
  assert.equal((await edit('compare',null,{target:0})).error.code,'INVALID');
  assert.equal((await edit('compare',null,{batch:'other'})).error.code,'INVALID');
  const result=await edit('adopt',2,{id:chosen.id});
  assert.ok(result.duration<3.6);
  assert.equal((await edit('compare')).error.code,'INVALID');
  assert.equal((await edit('undo',3)).duration,10);
});

test('精剪避开已标注语句，不合并不同音量或不同文稿的相同画面',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir}=await soundFixture(t);
  const srt=path.join(dir,'全长.srt');
  fs.writeFileSync(srt,'1\n00:00:00,100 --> 00:00:04,950\n不要剪开\n\n2\n00:00:05,100 --> 00:00:09,950\n不同的话\n');
  const imported=await edit('import',1,{sources:[srt]});
  await edit('patch',2,{changes:[{op:'copy',clip:1},{op:'settings',subtitle:imported.assets.at(-1).id}]});
  const plans=await edit('polish',3,{planOnly:true});
  assert.equal(plans.polish.length,1);
  assert.equal(plans.polish[0].duration,10);
  await edit('patch',3,{changes:[{op:'settings',subtitle:null},{op:'set',clip:2,volume:0}]});
  assert.ok((await edit('polish',4,{planOnly:true})).polish.every(v=>v.removed===0));
});

test('文稿保护识别句中切口，连续分割不误判，平分或存在断句不自动推荐',async()=>{
  const {dialogueChecks,compareCuts}=await import('../apps/service/edit-decisions.js');
  const {clipTimes}=await import('../apps/service/edit-timeline.js');
  const first={start:0,end:1,speed:1,anchor:{start:0,from:0,speed:1,end:3}};
  const plan={subtitle:'x',subtitleMode:'follow',clips:[first,{...first,start:1,end:3}]};
  const raw=[{start:.5,end:2,text:'一句话'}];
  assert.deepEqual(dialogueChecks(plan,raw,clipTimes(plan.clips)).risks,[]);
  plan.clips[1].start=1.5;
  const risks=dialogueChecks(plan,raw,clipTimes(plan.clips)).risks;
  assert.equal(risks[0].at,1);
  const outputs=[1,2].map(id=>({id,duration:id,variant:{},check:{score:90,issues:[]}}));
  assert.equal(compareCuts(outputs).recommended,null);
  assert.equal(compareCuts(outputs,1).recommended,1);
  outputs[0].check.issues=risks;
  assert.equal(compareCuts(outputs,1).recommended,null);
});

test('创作意图试剪以完整对白开场，预览方案不改时间线，旧方案拒绝，采纳与撤销保留色调',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit}=await soundFixture(t);
  const brief='悬疑感强一点，把“AFTER”放在开头，前两秒抓人，保留情绪停顿';
  const info=await edit('intent',1,{brief,planOnly:true});
  assert.equal(info.intent.changed,true);
  assert.equal(info.intent.opening.from,3.8);
  assert.equal(info.duration,5);
  assert.equal((await edit('read')).outputs.length,0);
  assert.equal((await edit('intent',1,{brief,token:'stale'})).error.code,'CONFLICT');
  let r=await edit('intent',1,{brief,token:info.intent.token});
  assert.equal(r.job.kind,'intent');
  for(let i=0;i<300&&r.job?.state==='running';i++){
    await new Promise(done=>setTimeout(done,100));r=await edit('read');
  }
  assert.equal(r.job.state,'done',r.job.error);
  assert.equal(r.outputs[0].variant.intent.brief,brief);
  assert.equal(r.revision,1);
  assert.equal(r.plan.grade,undefined);
  assert.equal(r.outputs[0].check.issues.some(v=>v.kind==='dialogue'),false);
  await edit('adopt',1,{id:r.outputs[0].id});
  const plan=(await edit('read')).plan;
  assert.equal(plan.grade,'cold_noir');
  assert.equal(plan.clips.length,3);
  assert.equal(plan.clips[0].start,3.8);
  assert.deepEqual((await edit('captions')).cues.map(c=>c.text),['AFTER','BEFORE']);
  assert.equal((await edit('undo',2)).duration,5);
  assert.equal((await edit('read')).plan.grade,undefined);
  assert.equal((await edit('intent',1,{brief})).error.code,'CONFLICT');
});

test('创作意图尊重禁止项与保留停顿，冲突要求和未匹配的描述不会偷偷渲染',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit}=await soundFixture(t);
  for(const brief of ['节奏紧凑，保留情绪停顿','不要调色，悬疑感强一点','保持原序，把“AFTER”放在开头','暖调，冷调','把“找不到”放在开头','添加雷声']){
    const r=await edit('intent',1,{brief});
    assert.equal(r.intent.changed,false,brief);
    assert.ok(r.intent.notes.length>0);
    assert.equal(r.job,undefined);
  }
  const quick=await edit('intent',1,{brief:'节奏紧凑，竖屏',planOnly:true});
  assert.ok(quick.duration<3.6);
  assert.equal(quick.intent.changes.length,2);
  assert.equal((await edit('read')).outputs.length,0);
});

test('创作意图用已标注动作选片头，跨段不重复，切点自动避开整句',async()=>{
  const {intentPlan}=await import('../apps/service/edit-intent.js');
  const plan={clips:[{id:'x',start:0,end:6,speed:1,volume:1,anchor:{from:0,start:0,end:6,speed:1}}],subtitle:'s',subtitleMode:'follow'};
  const raw=[{start:2.5,end:5.3,text:'不能截断'}];
  const visual=[{from:3,to:5.5,text:'她抬眼向外看',tags:['抬眼']}];
  const result=await intentPlan(null,{plan,revision:1},{brief:'前两秒抓人，保留情绪停顿'},raw,visual,null,r=>r);
  assert.equal(result.duration,6);
  assert.deepEqual(result.plan.clips.map(c=>[c.start,c.end]),[[2.5,5.3],[0,2.5],[5.3,6]]);
  assert.equal(plan.clips.length,1);
});

test('意图开场不会遗留闪帧，引号里的风格词仅作检索词',async()=>{
  const {intentPlan,parseIntent}=await import('../apps/service/edit-intent.js');
  assert.equal(parseIntent('把“温暖”放在开头').grade,undefined);
  const plan={clips:[{id:'a',start:0,end:6,speed:1,volume:1}]};
  const v=await intentPlan(null,{plan,revision:1},{brief:'前两秒抓人'},[],[
    {clip:1,from:3.75,to:6,text:'人物抬眼',tags:[]}],null,r=>r);
  assert.deepEqual(v.plan.clips.map(c=>[c.start,c.end]),[[4,6],[0,4]]);
});

test('无标注静音视频只用本机运动数据寻找开场，不把运动描述成人物动作',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir}=await setup(t);
  const f=path.join(dir,'运动.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=160x90:d=3','-f','lavfi','-i','testsrc2=s=160x90:d=3',
    '-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]','-map','[v]',f]);
  await edit('import',0,{sources:[f]});
  const r=await edit('intent',1,{brief:'前两秒抓人',planOnly:true});
  assert.ok(r.intent.opening.from>=1,JSON.stringify(r));
  assert.match(r.intent.opening.why,/运动/);
  assert.equal(r.duration,6);
});

test('反应开场优先选择问句后的动作，保留完整标注，指定问句时只移动整句',async()=>{
  const {intentPlan}=await import('../apps/service/edit-intent.js');
  const plan={clips:[{id:'x',start:0,end:10,speed:1,volume:1,anchor:{from:0,start:0,end:10,speed:1}}],subtitle:'s',subtitleMode:'follow'};
  const raw=[{start:2,end:3.2,text:'你回来吗？'},{start:7,end:8,text:'我在。'}];
  const visual=[{from:.5,to:1.5,text:'人物回头',tags:[]},{from:3.4,to:6.3,text:'她抬眼',tags:[]},{from:8,to:9,text:'点头',tags:[]}];
  const trial=(brief,rows=visual)=>intentPlan(null,{plan,revision:1},{brief},raw,rows,null,r=>r);
  const v=await trial('用反应镜头开场');
  assert.match(v.intent.opening.why,/问句后抬眼/);
  assert.deepEqual(v.plan.clips.map(c=>[c.start,c.end]),[[3.4,6.3],[0,3.4],[6.3,10]]);
  const q=await trial('用问句开场');
  assert.deepEqual([q.intent.opening.from,q.intent.opening.to],[2,3.2]);
  assert.equal((await trial('反应镜头开场',[{from:2,to:4,text:'没有抬眼',tags:[]}])).intent.changed,false);
  assert.equal((await trial('用问句开场，反应镜头开场')).intent.changed,false);
  assert.equal((await trial('不要用反应镜头开场')).intent.changed,false);
});

test('精剪保护问句、省略号和画面反应，保留情绪时无依据的无人机镜头不缩短',async()=>{
  const {paceEvidence}=await import('../apps/service/edit-beats.js');
  const cuts=[1,3,5,7,9].map(start=>({start,end:start+1}));
  const cues=[{end:.6,text:'真的？'},{end:2.7,text:'我想……'}];
  const visual=[{from:4.5,to:6,text:'她停下',tags:['皱眉']},{from:6,to:8,text:'车站空镜',tags:[]},{from:8,to:10,text:'无人机拍摄',tags:[]}];
  const v=paceEvidence(cuts,cues,visual,true);
  assert.deepEqual(v.safe,[cuts[3]]);
  assert.equal(v.beats.protectedCount,3);
  assert.equal(v.beats.unknown,1);
  assert.match(v.beats.examples[1].reason,/话音未落/);
  assert.deepEqual(paceEvidence(cuts,cues,visual,false).safe,cuts.slice(3));
});

test('实测两段静音只缩短空镜，标注更新后旧试剪失效，保留全部停顿优先',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir}=await setup(t);
  const f=path.join(dir,'双停顿.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:d=8','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=8',
    '-af',"volume=0:enable='between(t,1,3)+between(t,5,7)'",'-c:a','aac',f]);
  const id=(await edit('import',0,{sources:[f]})).plan.clips[0].id;
  const spec={id,start:0,end:8};
  const {key}= (await edit('vision',1,spec)).vision;
  const annotate=text=>edit('vision',1,{...spec,key,refresh:true,observations:[{first:1,last:4,text:'她抬眼望向窗外'},{first:5,last:8,text}]});
  await annotate('空镜，站台无人物');
  const brief='节奏紧凑，保留情绪停顿';
  const r=await edit('intent',1,{brief,planOnly:true});
  assert.ok(r.duration>6&&r.duration<6.5,JSON.stringify(r));
  assert.equal(r.intent.beats.protectedCount,1);
  assert.match(r.intent.notes.join(''),/抬眼/);
  assert.equal((await edit('intent',1,{brief:brief+'，保留全部停顿'})).intent.changed,false);
  const compare=await edit('polish',1,{pace:'brisk',planOnly:true});
  assert.equal(compare.polish[1].beats.protectedCount,1);
  assert.equal(compare.polish[1].duration,r.duration);
  let render=await edit('intent',1,{brief,token:r.intent.token});
  for(let i=0;i<150&&render.job?.state==='running';i++){
    await new Promise(done=>setTimeout(done,100));render=await edit('read');
  }
  assert.equal(render.job.state,'done',render.job.error);
  assert.equal(render.outputs[0].variant.intent.beats.protectedCount,1);
  assert.ok(Math.abs(render.outputs[0].duration-r.duration)<.12);
  await edit('adopt',1,{id:render.outputs[0].id});
  const clips=(await edit('read')).plan.clips;
  assert.equal(clips.length,2);
  assert.ok(clips[0].end>5&&clips[1].start>6.8);
  await edit('undo',2);
  const current=await edit('intent',3,{brief,planOnly:true});
  await edit('vision',3,{...spec,key,refresh:true,observations:[{first:1,last:4,text:'她抬眼望向窗外'},{first:5,last:8,text:'她低下头'}]});
  assert.equal((await edit('intent',3,{brief,token:current.intent.token})).error.code,'CONFLICT');
  const after=await edit('intent',3,{brief});
  assert.equal(after.intent.beats.protectedCount,2);
  assert.equal(after.intent.changed,false);
  assert.equal((await edit('read')).outputs.length,1);
});

test('自动粗剪合并同源区间，跳过已看空结果、移除的素材和空隙',async()=>{
  const {storyCoverage}=await import('../apps/service/edit-story.js');
  const p={media:{measurement(d){return d==='a'?{x:{start:0,end:3,observations:[]},y:{start:2,end:5,observations:[]}}:{}}}};
  const s={assets:['a','b'].map(id=>({id,digest:id,name:id,kind:'video'})),
    plan:{clips:[{id:'a',start:1,end:6},{id:'a',start:3,end:7},{id:'a',start:10,end:36}]}};
  assert.deepEqual(storyCoverage(p,s),{assets:1,seconds:32,reviewed:4,pending:4,next:{id:'a',name:'a',start:5,end:7}});
});

test('自动粗剪复用标注，先看再剪，候选去重，采纳及撤销保留原始剪辑',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir}=await setup(t);
  const f=path.join(dir,'场景.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:d=6',f]);
  await edit('import',0,{sources:[f]});
  const before=await edit('story',1,{sampleNext:true});
  assert.equal(before.story.ready,false,JSON.stringify(before.error));
  const {frames,...evidence}=before.story.sample;
  assert.equal(frames.length,8);
  assert.equal(before.story.coverage.pending,1);
  const rows=[{first:1,last:2,text:'她放下票'},{first:3,last:4,text:'车站空镜'},{first:5,last:6,text:'她抬眼'},{first:7,last:8,text:'她离开'}];
  await edit('vision',1,{...evidence,observations:rows});
  const preview=await edit('story',1,{sampleNext:true});
  assert.equal(preview.story.sample,undefined);
  assert.equal(preview.story.coverage.pending,0);
  assert.deepEqual(preview.story.steps.map(v=>v.role),['环境','动作','反应','收尾']);
  assert.equal((await edit('story',1,{order:'original'})).story.steps[0].role,'动作');
  assert.equal((await edit('story',1,{order:'hook'})).story.steps[0].role,'反应');
  assert.equal((await edit('story',1,{maxClips:2})).story.steps.at(-1).role,'收尾');
  assert.equal((await edit('story',1,{maxClips:25})).error.code,'INVALID');
  assert.equal((await edit('story',1,{order:'hook',token:preview.story.token})).error.code,'CONFLICT');
  assert.equal((await edit('read')).outputs.length,0);
  const {token}=preview.story;
  let r=await edit('story',1,{token});
  assert.equal(r.job.kind,'story');
  for(let i=0;i<200&&r.job?.state==='running';i++){
    await new Promise(done=>setTimeout(done,100));r=await edit('read');
  }
  assert.equal(r.job.state,'done',r.job.error);
  assert.equal(r.plan.clips.length,1);
  assert.equal(r.outputs[0].variant.story.steps.length,4);
  assert.ok(Math.abs(r.outputs[0].duration-6)<.15);
  const again=await edit('story',1,{token});
  assert.equal(again.reused,true);
  assert.equal(again.output.id,r.outputs[0].id);
  await edit('adopt',1,{id:again.output.id});
  const adopted=(await edit('read')).plan.clips;
  assert.equal(adopted.length,3);
  assert.equal(adopted.at(-1).start,preview.story.steps[2].sources[0].start);
  assert.equal(adopted.at(-1).end,6);
  await edit('undo',2);
  assert.equal((await edit('read')).plan.clips.length,1);
  assert.equal((await edit('story',1,{token})).error.code,'CONFLICT');
  const fresh=await edit('story',3);
  await edit('vision',3,{...evidence,refresh:true,observations:[]});
  assert.equal((await edit('story',3,{token:fresh.story.token})).error.code,'CONFLICT');
  const empty=await edit('story',3,{sampleNext:true});
  assert.equal(empty.story.coverage.pending,0);
  assert.equal(empty.story.ready,false);
  assert.equal(empty.story.sample,undefined);
});

test('自动粗剪保留跨切点整句、原始速度和音量，不重复采样同一原片',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit}=await soundFixture(t);
  await edit('patch',1,{changes:[{op:'split',at:.7},{op:'set',clip:1,speed:2,volume:.3},{op:'copy',clip:2}]});
  const r=await edit('story',2);
  assert.equal(r.story.ready,true);
  assert.equal(r.story.steps.length,2);
  assert.equal(r.story.steps[0].sources.length,2);
  assert.equal(r.story.coverage.seconds,5);
  assert.deepEqual(r.story.steps.map(v=>v.text),['BEFORE','AFTER']);
  assert.equal(r.duration,1.55);
});

test('粗剪回填后直接交出下一份画面，拒绝旧回执覆盖标注，不触发派发或渲染',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir}=await setup(t);
  const sources=[];
  for(const color of ['red','blue']){
    const f=path.join(dir,color+'.mp4');
    await run('ffmpeg',['-v','error','-f','lavfi','-i','color='+color+':s=160x90:d=1',f]);
    sources.push(f);
  }
  await edit('import',0,{sources});
  const first=await edit('story',1,{sampleNext:true});
  const answer={key:first.story.sample.key,observations:[{first:1,last:2,text:'红色画面'}]};
  assert.equal(first.story.coverage.pending,2);
  const second=await edit('story',1,{answer});
  assert.notEqual(second.story.sample.id,first.story.sample.id);
  assert.equal(second.story.coverage.pending,1);
  assert.equal((await edit('story',1,{answer})).error.code,'CONFLICT');
  const done=await edit('story',1,{answer:{key:second.story.sample.key,observations:[{first:1,last:2,text:'蓝色画面'}]}});
  assert.equal(done.story.coverage.pending,0);
  assert.equal(done.story.ready,true);
  assert.equal(done.story.sample,undefined);
  assert.equal(done.job,undefined);
  assert.deepEqual(done.story.steps.map(x=>x.text),['红色画面','蓝色画面']);
});

test('横屏转竖屏保留裁切锚点和虚化铺底，导出实帧、原片和撤销一致',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit,p,web,projectId}=await setup(t);
  const file=path.join(dir,'双区.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s=320x180:r=25:d=1',
    '-vf','drawbox=x=160:y=0:w=160:h=180:color=blue:t=fill',file]);
  const original=fs.readFileSync(file);
  const imported=await edit('import',0,{sources:[file]});
  const id=imported.assets[0].id;
  const patch=changes=>edit('patch',1,{changes});
  for(const c of [{fit:'other'},{fit:'crop',focusY:1.1},{fit:'crop',focusX:'0.4'}])
    assert.equal((await patch([{op:'set',clip:1,...c}])).error.code,'INVALID');
  const plan=await patch([{op:'settings',ratio:'9:16'},{op:'set',clip:1,fit:'crop',focusX:0},
    {op:'insert',id,fit:'crop',focusX:1},{op:'insert',id,fit:'blur'}]);
  assert.equal(plan.revision,2);
  let view=await edit('render',2);
  for(let i=0;i<100&&view.job?.state==='running';i++){
    await new Promise(r=>setTimeout(r,100));view=await edit('read');
  }
  assert.equal(view.job?.state,'done',view.job?.error);
  const out=view.outputs.at(-1);
  const trace=await edit('trace',2,{id:out.id});
  assert.deepEqual(trace.trace.parts.map(r=>r.fit),['crop','crop','blur']);
  const sample=async (at,x,y)=>{
    const {stdout}=await run('ffmpeg',['-v','error','-ss',String(at),'-i',path.join(p.path,out.file),
      '-vf','crop=8:8:'+x+':'+y+',scale=1:1','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-']);
    return Array.from(stdout);
  };
  assert.ok((await sample(.5,180,320))[0]>200);
  assert.ok((await sample(1.5,180,320))[2]>200);
  assert.ok((await sample(2.5,40,30))[0]>80);
  assert.ok((await sample(2.5,310,320))[2]>180);
  const body=JSON.stringify({revision:2,cutPlan:{op:'pair',id,compareId:out.id,times:[.1]}});
  const result=await (await web('/projects/'+projectId+'/edit',body)).json();
  assert.match(result.pair.image,/^data:image\/png;base64,/);
  assert.equal(result.pair.preview,undefined);
  const back=await edit('undo',2);
  assert.equal(back.revision,3);
  assert.deepEqual((await edit('read')).plan,imported.plan);
  assert.deepEqual(fs.readFileSync(file),original);
});

test('黑场、定格、静音按时间列出且支持分页，静音和无轨分开',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit}=await setup(t);
  const file=path.join(dir,'片头.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=180x320:d=2',
    '-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t','2',file]);
  const data=await edit('import',0,{sources:[file]});
  const id=data.assets[0].id;
  const get=async offset=>(await edit('qc',1,{id,count:1,offset})).qc.items[0];
  const first=await get(0);
  assert.equal(first.nextOffset,1);
  assert.equal(first.total,3);
  assert.equal(first.audio.integratedLufs,null);
  const rows=[first,await get(1),await get(2)].map(q=>q.intervals[0]);
  assert.deepEqual(rows.map(r=>r.kind).sort(),['black','freeze','silence']);
  assert.ok(rows.every(r=>r.from===0&&r.to>1.9));
  assert.equal((await edit('read')).revision,1);
});

async function waitForEdit(edit){
  for(let i=0;i<400;i++){
    const state=await edit('read');
    if(state.job?.state!=='running')return state;
    await new Promise(resolve=>setTimeout(resolve,75));
  }
  assert.fail('等待本机任务超时');
}

test('修复双版试播保留原稿，跟踪取景、遮罩、参考色、防抖及分离原声进入实片',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,p,edit}=await setup(t);
  const movie=path.join(dir,'move.mp4'),ref=path.join(dir,'ref.png');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=c=black:s=320x180:r=25:d=1.2',
    '-f','lavfi','-i','color=c=white:s=20x20:r=25:d=1.2','-f','lavfi','-i','aevalsrc=0.3*sin(880*2*PI*t)+0.1*sin(220*2*PI*t)|0.3*sin(880*2*PI*t)-0.1*sin(220*2*PI*t):d=1.2',
    '-filter_complex',"[0:v][1:v]overlay=x='60+t*110':y=80[v]",'-map','[v]','-map','2:a',movie]);
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=c=red:s=160x90','-frames:v','1',ref]);
  const {assets}=await edit('import',0,{sources:[movie,ref]});
  const box={x:60/320,y:80/180,w:20/320,h:20/180};
  await edit('patch',1,{changes:[{op:'remove',clip:2},{op:'settings',ratio:'9:16'}]});
  const invalid=await edit('repair',2,{clip:1,fx:{mask:{...box,x:1,mode:'blur'}}});
  assert.equal(invalid.error.code,'INVALID');
  const begin=await edit('repair',2,{clip:1,fx:{follow:box,match:assets[1].id,voice:'center',mask:{...box,mode:'brighten',track:true}}});
  assert.equal(begin.job?.state,'running',JSON.stringify(begin).slice(0,350));
  const state=await waitForEdit(edit);
  assert.equal(state.job.state,'done',JSON.stringify(state.job));
  assert.equal(state.revision,2);
  assert.equal(state.plan.clips[0].fx,undefined);
  const [before,after]=state.outputs;
  assert.equal(before.variant.repair.original,true);
  const repeated=await edit('repair',2,{clip:1,fx:after.variant.repair.fx});
  assert.ok(repeated.reused);
  assert.deepEqual(repeated.job.results,[before.id,after.id]);
  assert.equal((await edit('adopt',2,{id:before.id})).error.code,'INVALID');
  const rendered=path.join(p.path,after.file);
  for(const at of ['0.1','0.9']){
    const {stdout}=await run('ffmpeg',['-v','error','-ss',at,'-i',rendered,'-frames:v','1','-vf','scale=90:160','-pix_fmt','rgb24','-f','rawvideo','-']);
    assert.ok(stdout[(80*90+45)*3]>180,'移动目标应保持居中');
    assert.ok(stdout[0]>stdout[1]+15,'参考红色进入输出');
  }
  const {stdout}=await run('ffmpeg',['-v','error','-i',rendered,'-vn','-ac','1','-ar','8000','-f','f32le','-']);
  const samples=new Float32Array(stdout.buffer,stdout.byteOffset,stdout.length/4);
  const power=f=>Math.hypot(...[Math.sin,Math.cos].map(fn=>samples.reduce((a,v,i)=>a+v*fn(i*2*Math.PI*f/8000),0)));
  assert.ok(power(880)>power(220)*8,'中置模式应消除反相侧声');
  assert.equal((await edit('adopt',2,{id:after.id})).revision,3);
  assert.equal((await edit('read')).plan.clips[0].fx.voice,'center');
  assert.equal((await edit('undo',3)).revision,4);
  const next=await edit('patch',4,{changes:[{op:'set',clip:1,fx:{enhance:true,stabilize:true,voice:'dialogue',denoise:true,mask:{...box,mode:'blur'}}}]});
  assert.equal(next.revision,5);
  await edit('render',5);
  const done=await waitForEdit(edit);
  assert.equal(done.job.state,'done',JSON.stringify(done.job));
  assert.ok((await probe(path.join(p.path,done.outputs.at(-1).file))).audio);
});

test('批量检查按文件保存进度，取消后续查，失败重试不重复处理已完成项',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit,p}=await setup(t);
  const sources=[];
  for(const color of ['red','green','blue']){
    const file=path.join(dir,color+'.mp4');
    await run('ffmpeg',['-v','error','-f','lavfi','-i','color=c='+color+':s=160x90:d=3',file]);
    sources.push(file);
  }
  const {assets}=await edit('import',0,{sources});
  const first=await edit('batch_qc',1);
  assert.equal(first.job?.kind,'batch_qc',JSON.stringify(first).slice(0,320));
  const id=first.job.id;
  assert.equal((await edit('cancel',1,{id})).job.id,id);
  const paused=await waitForEdit(edit);
  assert.equal(paused.qcBatch.state,'cancelled');
  assert.ok(paused.qcBatch.canResume);
  assert.ok((await edit('batch_qc',1,{resumeId:'stale'})).error);
  const last=path.join(p.path,'剪辑','素材',assets[2].id+'.mp4');
  fs.renameSync(last,last+'.missing');
  await edit('batch_qc',1,{resumeId:id});
  const failed=await waitForEdit(edit);
  assert.equal(failed.qcBatch.failed,1,JSON.stringify(failed.qcBatch));
  assert.equal(failed.qcBatch.processed,3);
  const page=await edit('batch_status',1,{count:1});
  assert.equal(page.qcBatch.nextOffset,1);
  fs.renameSync(last+'.missing',last);
  await edit('batch_qc',1,{resumeId:id});
  const done=await waitForEdit(edit);
  assert.equal(done.qcBatch.failed,0);
  assert.equal(done.qcBatch.canResume,false);
  assert.equal(done.revision,1);
  assert.deepEqual(done.qcBatch.items.slice(0,2),failed.qcBatch.items.slice(0,2));
  assert.equal((await edit('qc',1,{id:assets[2].id})).qc.items[0].cached,true);
});

test('长片在片内检查中断后复用已完成的两分钟，跨段静音和定格各计一次',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {localQC}=await import('../apps/service/video-tools.js');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ob-section-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'long.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=c=black:s=96x64:r=5:d=123',
    '-f','lavfi','-i','anullsrc=r=8000:cl=mono:d=123','-c:a','aac',file]);
  const entries=new Map();
  const project={media:{measurement:(id,k)=>entries.get(k),saveMeasurement:(id,k,r)=>entries.set(k,r)}};
  const resolve=()=>({kind:'video',file});
  const ctrl=new AbortController();
  await assert.rejects(localQC(project,['long'],resolve,{signal:ctrl.signal,progress:w=>{
    if(w.start===120)ctrl.abort();
  }}));
  const spans=[];
  const {qc}=await localQC(project,['long'],resolve,{progress:w=>spans.push(w)});
  assert.deepEqual(spans.map(w=>w.cached),[true,false]);
  for(const kind of ['silence','freeze','black']){
    const hits=qc.items[0].intervals.filter(i=>i.kind===kind);
    assert.equal(hits.length,1,JSON.stringify(hits));
    assert.ok(hits[0].from<.1&&hits[0].to>122.5,JSON.stringify(hits));
  }
});

test('多方案用同一批标注，去重后试剪，比较、复用、应用与撤销',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir}=await setup(t);
  const f=path.join(dir,'试剪.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:d=6',f]);
  await edit('import',0,{sources:[f]});
  const order='compare';
  const before=await edit('story',1,{order,sampleNext:true});
  assert.equal(before.story.ready,false);
  const answer={key:before.story.sample.key,observations:[{first:1,last:3,text:'拿起车票'},{first:4,last:6,text:'她抬眼'},{first:7,last:8,text:'车灯闪烁'}]};
  const {story}=await edit('story',1,{order,answer});
  assert.deepEqual(story.options.map(v=>v.orders),[['original','natural'],['hook']]);
  assert.deepEqual(story.options.map(v=>v.metrics.linked),[1,0]);
  assert.equal((await edit('read')).outputs.length,0);
  const token=story.token;
  assert.equal((await edit('story',1,{order,token,maxClips:2})).error.code,'CONFLICT');
  assert.equal((await edit('story',1,{order:'original',token})).error.code,'CONFLICT');
  let r=await edit('story',1,{order,token});
  assert.equal(r.job.multiStory,true);
  const progress=await edit('compare',null,{batch:r.job.id});
  assert.ok(progress.job?.state==='running'||progress.comparison);
  assert.equal(progress.plan,undefined);
  for(let i=0;i<200&&r.job?.state==='running';i++){
    await new Promise(done=>setTimeout(done,100));r=await edit('read');
  }
  assert.equal(r.job.state,'done',r.job.error);
  assert.equal(r.outputs.length,2);
  const {comparison}=await edit('compare');
  assert.equal(comparison.recommended,r.outputs[0].id);
  assert.equal(r.outputs[0].storyReview.score,comparison.ranks[0].score);
  assert.match(comparison.reason,/拿起车票.*她抬眼/);
  assert.equal(comparison.ranks[1].metrics.linkExample.kept,false);
  const again=await edit('story',1,{order,token});
  assert.equal(again.reused,true);
  assert.equal(again.comparison.recommended,comparison.recommended);
  const batch=r.job.id;
  const rescore=async goal=>(await edit('compare',null,{batch,goal})).comparison;
  const suspense=await rescore('suspense');
  assert.equal(suspense.recommended,r.outputs[1].id);
  assert.equal((await rescore('emotion')).recommended,r.outputs[0].id);
  for(const goal of ['talk','ad']){
    const review=await rescore(goal);
    assert.equal(review.recommended,null);
    assert.ok(review.missing);
  }
  assert.equal((await edit('compare',null,{batch,goal:'invented'})).error.code,'INVALID');
  assert.equal((await edit('story',1,{order,token,goal:'suspense'})).error.code,'CONFLICT');
  assert.equal((await edit('read')).job.id,batch);
  assert.equal((await edit('compare')).comparison.recommended,comparison.recommended);
  assert.equal((await edit('read')).outputs.length,2);
  await edit('adopt',1,{id:r.outputs[1].id});
  assert.ok((await edit('read')).plan.clips[0].start>0);
  await edit('undo',2);
  assert.equal((await edit('read')).plan.clips[0].start,0);
});

test('多方案同剪法只生成一项，三种独立剪法保留各自的来源',async()=>{
  const {storyPlan}=await import('../apps/service/edit-story.js');
  const base={clips:[{id:'x',start:0,end:6,speed:1,volume:1}]};
  const s={projectId:'test',revision:1,plan:base,assets:[{id:'x',digest:'z',kind:'video',name:'demo',duration:6}]};
  const get=labels=>{
    const observations=labels.map((text,i)=>({start:2*i,end:2*i+2,first:i+1,last:i+1,text,tags:[]}));
    const p={media:{measurement:()=>({a:{start:0,end:6,times:[1,3,5],observations}})}};
    return storyPlan(p,s,base,[],{order:'compare'});
  };
  const same=get(['场地','红车','蓝车']);
  assert.equal(same.variants.length,1);
  assert.deepEqual(same.story.options[0].orders,['original','natural','hook']);
  const distinct=get(['放下票','雨夜空镜','她回头']);
  assert.deepEqual(distinct.story.options.map(x=>x.opening),['放下票','雨夜空镜','她回头']);
  assert.notEqual(distinct.story.token,same.story.token);
});

test('多方案分数接近或有句内切点时不推荐，文稿缺失不当作核对通过',async()=>{
  const {compareCuts}=await import('../apps/service/edit-decisions.js');
  const candidate=(id,score,issues=[])=>({id,duration:5,check:{score,issues,total:issues.length},
    variant:{story:{orders:[id],steps:[{text:'站台'}],groupToken:'g',
      metrics:{available:2,selected:2,lines:0,totalLines:0,short:0,pairs:0,linked:0}}}});
  const a=candidate('original',99),b=candidate('hook',97);
  const tied=compareCuts([a,b]);
  assert.equal(tied.recommended,null);
  assert.match(tied.ranks[0].reasons.join(''),/未核对对白/);
  assert.equal(compareCuts([candidate('original',75,[{kind:'dialogue'}]),candidate('hook',64)]).recommended,null);
  assert.equal(compareCuts([a]).recommended,null);
  b.variant.story.metrics.totalLines=2;
  assert.equal(compareCuts([a,b]).ranks[1].deductions.speech,15);
});

test('按目标选镜时广告只认有依据的产品标注，口播移动带时间的整句，情感保留动作对',async()=>{
  const {storyPlan}=await import('../apps/service/edit-story.js');
  const {compareCuts}=await import('../apps/service/edit-decisions.js');
  const base={clips:[{id:'x',start:0,end:10,speed:1,volume:1,anchor:{from:0,start:0,end:10,speed:1}}],subtitle:'s',subtitleMode:'follow'};
  const s={projectId:'demo',revision:1,plan:base,assets:[{id:'x',digest:'z',kind:'video',name:'demo',duration:10}]};
  const observations=['没有产品','女子打开盒子','她微笑','桌面上有瓶子','她离开'].map((text,i)=>({
    start:2*i,end:2*i+2,first:i+1,last:i+1,text,tags:i===3?['产品特写']:[]
  }));
  const p={media:{measurement:()=>({a:{start:0,end:10,times:[1,3,5,7,9],observations}})}};
  const plan=(goal,raw=[])=>storyPlan(p,s,base,raw,{goal,maxClips:2});
  const ad=plan('ad'),emotion=plan('emotion'),talk=plan('talk',[{start:6.1,end:7.8,text:'这一瓶是新款。'}]);
  assert.equal(ad.story.options.at(-1).opening,'桌面上有瓶子');
  assert.equal(ad.variants[0].story.steps[0].product,false);
  assert.deepEqual(emotion.story.options.at(-1).flow,['动作','反应']);
  assert.deepEqual(talk.variants.at(-1).plan.clips.slice(0,1).map(c=>[c.start,c.end]),[[6.1,7.8]]);
  for(const v of [ad,talk]){
    const candidates=v.variants.map(({story,duration},id)=>({id:String(id),duration,variant:{story},check:{score:100,issues:[],total:0}}));
    const review=compareCuts(candidates);
    assert.equal(review.goal,v.story.goal);
    assert.equal(review.recommended,candidates.at(-1).id);
    assert.equal(review.ranks[0].deductions.opening,0);
  }
  assert.throws(()=>plan('__proto__'),{code:'INVALID'});
});

test('旧试片没有目标证据时不自动推荐，切换目标不绕过句内切点检查',async()=>{
  const {compareCuts}=await import('../apps/service/edit-decisions.js');
  const row=(id,role,score,issues=[])=>({id,duration:6,check:{score,issues,total:issues.length},
    variant:{story:{orders:[id],steps:[{text:'台词中提到产品',role,product:false}],groupToken:'g',
      metrics:{available:2,selected:2,lines:1,totalLines:1,short:0,pairs:0,linked:0}}}});
  const candidates=[row('hook','反应',75,[{kind:'dialogue'}]),row('original','画面',60)];
  assert.equal(compareCuts(candidates,undefined,'suspense').recommended,null);
  assert.match(compareCuts(candidates,undefined,'ad').missing,/产品/);
  assert.equal(compareCuts(candidates,undefined,'talk').recommended,null);
});

test('返剪只接收明确的同批版本指令，拒绝否定、未知要求与相同版本',async()=>{
  const {recutRequest}=await import('../apps/service/edit-recut.js');
  assert.deepEqual(recutRequest('保留第二版开头，后面换成第一版，节奏再快一点'),{head:2,body:1,count:1,brisk:true});
  assert.deepEqual(recutRequest('用第 3 版前两段，后续接第 1 版，保留停顿'),{head:3,body:1,count:2,brisk:false});
  for(const text of ['不要用第一版开头，后面换成第二版','第一版开头接第一版','第一版开头接第二版，加雷声','第二版前六秒接第一版']){
    assert.throws(()=>recutRequest(text),{code:'INVALID'});
  }
});

test('跨版本返剪按生成顺序编号，复用已生成试片，不改变原时间线，可应用再撤销',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir}=await setup(t);
  const f=path.join(dir,'返剪.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:d=6',f]);
  await edit('import',0,{sources:[f]});
  const opts={order:'compare',goal:'suspense'};
  const before=await edit('story',1,{...opts,sampleNext:true});
  const answer={key:before.story.sample.key,observations:[{first:1,last:2,text:'低头看票'},{first:3,last:5,text:'放下车票'},{first:6,last:8,text:'抬眼'}]};
  const {story}=await edit('story',1,{...opts,answer});
  const done=async r=>{
    for(let i=0;i<200&&r.job?.state==='running';i++){
      await new Promise(resolve=>setTimeout(resolve,100));r=await edit('read');
    }
    assert.equal(r.job?.state,'done',r.job?.error);
    return r;
  };
  const base=await done(await edit('story',1,{...opts,token:story.token}));
  const batch=base.job.id,brief='保留第二版开头，后面换成第一版，节奏再快一点';
  const swap=await edit('recut',1,{batch,preview:'window',
    change:{kind:'picture',base:{version:1},source:{version:2,at:.3},range:[.1,.6]}});
  assert.equal(swap.state,'running',JSON.stringify(swap));
  const pair=await waitForEdit(edit);
  assert.equal(pair.job.state,'done',JSON.stringify(pair.job));
  assert.equal(pair.outputs.length,2);
  assert.equal(pair.picturePreview.sourceEnd,.8);
  await edit('discard',1,{previewId:swap.previewId});
  assert.equal((await edit('compare',null,{batch})).comparison.ranks[0].version,2);
  assert.equal((await edit('compare',null,{batch,goal:'emotion'})).comparison.ranks[0].version,1);
  const {recut,duration}=await edit('recut',1,{batch,brief});
  assert.deepEqual(recut.steps.map(x=>[x.version,x.text]),[[2,'抬眼'],[1,'放下车票']]);
  assert.deepEqual(recut.skipped,['抬眼']);
  assert.equal(recut.shortened,0);
  assert.equal((await edit('read')).outputs.length,2);
  assert.equal((await edit('recut',1,{batch:'missing',brief})).error.code,'CONFLICT');
  assert.equal((await edit('recut',1,{batch,brief,token:'obsolete'})).error.code,'CONFLICT');
  const request={batch,brief,token:recut.token};
  const r=await done(await edit('recut',1,request));
  assert.equal(r.revision,1);
  assert.equal(r.outputs.length,3);
  const out=r.outputs.at(-1);
  assert.ok(Math.abs(out.duration-duration)<.15);
  assert.equal(out.variant.recut.join,recut.join);
  const same=await edit('recut',1,request);
  assert.equal(same.reused,true);
  assert.equal(same.output.id,out.id);
  await edit('adopt',1,{id:out.id});
  const current=await edit('read');
  assert.equal(current.plan.clips.length,2);
  assert.equal(current.plan.clips[0].start,current.plan.clips[1].end);
  assert.equal((await edit('recut',2,request)).error.code,'CONFLICT');
  await edit('undo',2);
  assert.equal((await edit('read')).duration,6);
});

test('返剪保护片头和完整对白，只缩短后续内部静音，阻止部分重叠',async()=>{
  const {recutPlan}=await import('../apps/service/edit-recut.js');
  const clip={id:'x',start:0,end:10,speed:1,volume:1,anchor:{start:0,end:10,from:0,speed:1}};
  const base={clips:[clip],subtitle:'s',subtitleMode:'follow'};
  const step=(from,to)=>({from,to,text:String(from),sources:[{id:'x',start:from,end:to}]});
  const group=(id,steps)=>({id,revision:1,batch:'b',variant:{story:{groupToken:'g',steps}}});
  const s={revision:1,plan:base,assets:[{id:'x',kind:'video',hasAudio:true,digest:'x'}],
    outputs:[group('a',[step(0,2),step(2,7),step(7,10)]),group('b',[step(7,10),step(0,2),step(2,7)])]};
  const {sourceStamp}=await import('../apps/service/video-tools.js');
  const file=new URL(import.meta.url);
  const p={media:{measurement:(d,k)=>k==='edit-room-pauses-v1'?{stamp:sourceStamp(file),report:[[3,5],[8,9.5]]}:undefined}};
  const req={brief:'第二版开头接第一版，节奏再快一点'};
  const run=raw=>recutPlan(p,s,base,raw,req,()=>file,v=>v);
  const quick=await run([]);
  assert.ok(quick.recut.shortened>1.5);
  assert.deepEqual(quick.plan.clips.map(c=>c.start).slice(0,2),[7,2]);
  assert.equal(quick.plan.clips[0].end,10);
  const speech=await run([{start:2.8,end:5.3,text:'完整保留'}]);
  assert.equal(speech.recut.shortened,0);
  await assert.rejects(run([{start:6.8,end:7.6,text:'跨切点'}]),/对白/);
  s.outputs[0].variant.story.steps[1]=step(2,8);
  await assert.rejects(run([]),/部分重叠/);
});

test('定点替换按两版各自的播放时间裁切，保护内外字幕、速度、音量和区间边界',async()=>{
  const {recutPlan,recutRequest}=await import('../apps/service/edit-recut.js');
  const {mappedCues}=await import('../apps/service/edit-sound.js');
  const clip=(id,start,end,speed,from)=>({id,start,end,volume:.35,speed,anchor:{start,end,speed,from}});
  const base={clips:[clip('x',2,14,2,0)],subtitle:'s',subtitleMode:'follow'};
  const other={...base,clips:[clip('y',0,4,1,7),clip('z',0,2,1,11)]};
  const s={revision:1,outputs:['a','b'].map(id=>({id,batch:'b',revision:1,variant:{story:{groupToken:'same'}}})),drafts:{a:base,b:other}};
  const brief='第3秒到第5秒换成第二版，其他地方别动';
  const raw=[{start:1,end:2,text:'前'},{start:3.2,end:3.8,text:'旧'},{start:5.2,end:5.9,text:'后'},{start:10.2,end:11.6,text:'新'}];
  const run=(brief,lines=raw)=>recutPlan(null,s,base,lines,{brief},null,v=>v);
  const v=await run(brief);
  assert.equal(v.duration,6);
  assert.deepEqual(v.recut.joins,[3,5]);
  assert.deepEqual(v.plan.clips.map(c=>[c.id,c.start,c.end,c.speed,c.volume]),[
    ['x',2,8,2,.35],['y',3,4,1,.35],['z',0,1,1,.35],['x',12,14,2,.35]]);
  assert.deepEqual(mappedCues(v.plan,raw).map(c=>[c.start,c.end,c.text]),[[1,2,'前'],[3.2,4.6,'新'],[5.2,5.9,'后']]);
  assert.equal(base.clips.length,1);
  await assert.rejects(run('第3.5至5秒换成第二版'),/对白/);
  await assert.rejects(run('第3到4秒换成第二版'),/对白/);
  await assert.rejects(run('第3到7秒换成第二版'),/超出/);
  await assert.rejects(run('第3到5秒换成第三版'),/同批/);
  assert.throws(()=>recutRequest('第3到5秒换成第二版，删除其他片段'));
  assert.throws(()=>recutRequest('第5到3秒换成第二版'));
});

test('延长动作无需生成多版，重复标注按秒数定位，后续字幕顺延，保护对白与原时间线',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit}=await soundFixture(t);
  const id=(await edit('read')).plan.clips[0].id;
  const spec={id,start:0,end:5};
  const {key}=(await edit('vision',1,spec)).vision;
  await edit('vision',1,{...spec,key,observations:[{first:1,last:2,text:'她抬眼'}, {first:4,last:5,text:'她抬眼望向窗外'}]});
  const request=brief=>edit('recut',1,{brief});
  assert.match((await request('这个眼神多留半秒')).error.message,/多处/);
  assert.match((await request('第1秒的眼神多留半秒')).error.message,/对白/);
  assert.match((await request('第2秒的眼神多留3秒')).error.message,/半速/);
  assert.match((await request('微笑多留半秒')).error.message,/标注/);
  const brief='第2秒的眼神多留半秒';
  const v=await request(brief);
  assert.equal(v.duration,5.5,JSON.stringify(v));
  assert.equal(v.recut.joins.length,2);
  assert.equal((await edit('read')).outputs.length,0);
  assert.equal((await edit('recut',1,{brief,token:'old'})).error.code,'CONFLICT');
  let r=await edit('recut',1,{brief,token:v.recut.token});
  for(let i=0;i<200&&r.job?.state==='running';i++){
    await new Promise(done=>setTimeout(done,100));r=await edit('read');
  }
  assert.equal(r.job.state,'done',r.job.error);
  assert.ok(Math.abs(r.outputs[0].duration-5.5)<.12);
  assert.equal(r.plan.clips[0].speed,1);
  await edit('adopt',1,{id:r.outputs[0].id});
  assert.deepEqual((await edit('captions')).cues.map(c=>[c.start,c.end]),[[.2,1.2],[4.3,5.1]]);
  const clips=(await edit('read')).plan.clips;
  assert.equal(clips[0].speed,1);
  assert.ok(clips[1].speed<1);
  assert.equal(clips[2].speed,1);
  assert.equal((await edit('undo',2)).duration,5);
});

test('修复接点按同源时间去重，锁定区间外或对白覆盖时不裁剪，重复请求复用两版',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir}=await setup(t);
  const f=path.join(dir,'接点.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:d=6',f]);
  await edit('import',0,{sources:[f]});
  const order='compare';
  const first=await edit('story',1,{order,sampleNext:true});
  const answer={key:first.story.sample.key,observations:[{first:1,last:2,text:'低头看票'},{first:3,last:5,text:'放下车票'},{first:6,last:8,text:'她抬眼'}]};
  const {story}=await edit('story',1,{order,answer});
  async function done(r){
    for(let i=0;i<250&&r.job?.state==='running';i++){
      await new Promise(resolve=>setTimeout(resolve,100));r=await edit('read');
    }
    assert.equal(r.job?.state,'done',JSON.stringify(r.error??r.job?.error));return r;
  }
  const start=await done(await edit('story',1,{order,token:story.token}));
  const opts={brief:'第3到5秒换成第二版',batch:start.job.id,seam:true};
  const locked=await edit('recut',1,{...opts,brief:opts.brief+'，其他地方别动'});
  assert.equal(locked.recut.seam.locked,true);
  assert.equal(locked.recut.seam.changed,false);
  const exact=await edit('recut',1,{...opts,seam:false});
  const prior=await done(await edit('recut',1,{...opts,seam:false,token:exact.recut.token}));
  const {recut}=await edit('recut',1,opts);
  assert.equal(recut.seam.changed,true,JSON.stringify(recut));
  assert.equal(recut.seam.checks[0].overlap,2);
  assert.equal(recut.seam.checks[0].continuous,true);
  assert.equal((await edit('recut',1,{...opts,token:exact.recut.token})).error.code,'CONFLICT');
  const r=await done(await edit('recut',1,{...opts,token:recut.token}));
  assert.equal(r.outputs.length,4);
  assert.equal(r.job.results[0],prior.outputs.at(-1).id);
  const pair=await edit('compare',null,{batch:r.job.id});
  assert.deepEqual(pair.comparison.ranks.map(o=>o.edition).sort(),['smart','strict']);
  assert.equal(pair.comparison.recommended,null);
  assert.equal(r.revision,1);
  const again=await edit('recut',1,{...opts,token:recut.token});
  assert.deepEqual(again.recutResults,r.job.results);
  await edit('adopt',1,{id:r.job.results[1]});
  const clips=(await edit('read')).plan.clips;
  assert.equal(clips.length,2);
  assert.ok(clips[0].end<=clips[1].start);
  assert.equal((await edit('undo',2)).duration,6);
});

test('接点修复实测原声突变，锁定外侧，保护对白和已有淡化',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {seamOptions}=await import('../apps/service/edit-seams.js');
  const {dir}=await setup(t);
  const f=path.join(dir,'原声.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=white:s=160x90:d=4','-f','lavfi','-i','sine=frequency=440:duration=4','-c:a','aac',f]);
  const cache=new Map();
  const p={media:{measurement:(d,k)=>cache.get(k),saveMeasurement:(d,k,v)=>cache.set(k,v)}};
  const s={assets:[{id:'x',kind:'video',digest:'d',hasAudio:true}]};
  const clip=(start,end,volume)=>({id:'x',start,end,volume,speed:1,anchor:{start,end,from:start,speed:1}});
  const v={plan:{clips:[clip(0,2,0),clip(1,3,1)],subtitle:'s',subtitleMode:'follow'},recut:{kind:'range',token:'x',from:2,to:4,joins:[2]}};
  const call=(raw,lock)=>seamOptions(p,s,v,{brief:lock?'其他地方别动':''},raw,()=>f,x=>x);
  const options=await call([],true);
  assert.equal(options.length,2);
  assert.equal(options[1].plan.clips[1].fadeIn,.025);
  assert.deepEqual(options[1].plan.clips[0],v.plan.clips[0]);
  assert.equal(v.plan.clips[1].fadeIn,undefined);
  assert.equal((await call([{start:1.5,end:2.2,text:'保留原声'}],false)).length,1);
  v.plan.clips[1].fadeIn=.15;
  assert.equal((await call([],true)).length,1);
});

test('一句话剪辑按原意选择操作，冲突及未识别的指令不渲染',async()=>{
  const {editDirection}=await import('../apps/service/edit-auto.js');
  assert.equal(editDirection('请帮我按悬疑目标比较开场').goal,'suspense');
  assert.deepEqual(editDirection('按情感重新评分'),{op:'compare',goal:'emotion'});
  assert.equal(editDirection('第3到5秒换成第二版，修复接点').seam,true);
  assert.equal(editDirection('这个眼神多留半秒').op,'recut');
  assert.equal(editDirection('保留第二版开头，后面换成第一版').op,'recut');
  assert.deepEqual(editDirection('智能精剪，节奏紧凑，保留重复'),{op:'polish',pace:'brisk',dedupe:false});
  for(const text of ['暖色，冷色','竖屏，横屏','帮我删除素材','节奏紧凑，加雷声','不要自动粗剪','竖屏，自动发布']){
    assert.equal(editDirection(text).op,'unresolved',text);
  }
});

test('一句话剪辑一次查回本机候选，重发复用，进度按任务隔离且不改原时间线',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit}=await soundFixture(t);
  const brief='竖屏，悬疑感强一点，保留情绪停顿';
  const unchanged=await edit('auto',1,{brief:'竖屏，横屏'});
  assert.equal(unchanged.auto?.state,'blocked',JSON.stringify(unchanged.error));
  const plan=await edit('auto',1,{brief,planOnly:true});
  assert.equal(plan.auto.state,'planned');
  assert.equal((await edit('read')).outputs.length,0);
  assert.equal((await edit('auto',1,{brief:'暖调',token:plan.auto.token})).error.code,'CONFLICT');
  const a=await edit('auto',undefined,{brief,waitMs:10000});
  assert.equal(a.auto?.state,'done',JSON.stringify(a));
  assert.equal(a.auto.candidates.length,1);
  assert.equal(a.plan,undefined);
  const full=await edit('read');
  assert.equal(full.plan.grade,undefined);
  assert.equal(full.revision,1);
  assert.equal(a.auto.candidates[0].file,full.outputs[0].file);
  assert.equal((await edit('auto',1,{brief})).auto.reused,true);
  const next=await edit('auto',1,{brief:'暖调',waitMs:0});
  assert.equal(next.auto.state,'running');
  const done=await edit('auto',1,{jobId:next.auto.jobId,waitMs:10000});
  assert.equal(done.auto.state,'done');
  assert.equal((await edit('auto',1,{jobId:a.auto.jobId})).auto.candidates[0].id,full.outputs[0].id);
  assert.equal((await edit('auto',1,{jobId:'absent'})).error.code,'CONFLICT');
  assert.equal((await edit('read')).outputs.length,2);
  assert.equal((await edit('auto',1,{brief,dispatch:true})).error.code,'INVALID');
});

test('一句话比较与重评沿用同一批候选，反馈返剪保留原版本号',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir}=await setup(t);
  const f=path.join(dir,'片段.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:d=6',f]);
  await edit('import',0,{sources:[f]});
  const brief='悬疑风格比较开场';
  const blocked=await edit('auto',1,{brief});
  assert.equal(blocked.auto.state,'blocked');
  const {next}=blocked.auto;
  const {vision}=await edit('vision',1,next);
  const observations=[{first:1,last:2,text:'低头看票'},{first:3,last:5,text:'放下车票'},{first:6,last:8,text:'她抬眼'}];
  await edit('vision',1,{...next,key:vision.key,observations});
  const r=await edit('auto',1,{brief,waitMs:10000});
  assert.equal(r.auto?.state,'done',JSON.stringify(r));
  assert.equal(r.auto.candidates.length,2);
  assert.equal(r.auto.recommended,r.auto.candidates[1].id);
  const scored=await edit('auto',1,{brief:'按情感重新评分'});
  assert.equal(scored.auto.recommended,r.auto.candidates[0].id);
  assert.equal(scored.auto.reused,true);
  const again=await edit('auto',1,{brief});
  assert.equal(again.auto.reused,true);
  assert.equal((await edit('read')).outputs.length,2);
  const recut=await edit('auto',1,{brief:'保留第二版开头，后面换成第一版',waitMs:10000});
  assert.equal(recut.auto?.state,'done',JSON.stringify(recut));
  assert.equal(recut.auto.route,'recut');
  assert.equal((await edit('read')).revision,1);
});

test('推荐剪法保留真实的反应停顿，环境与问句开场遵循对白顺序',async()=>{
  const {storyPlan}=await import('../apps/service/edit-story.js');
  const base={clips:[{id:'x',start:0,end:10,speed:1,volume:1,anchor:{from:0,start:0,end:10,speed:1}}],subtitle:'s',subtitleMode:'follow'};
  const s={projectId:'demo',revision:1,plan:base,assets:[{id:'x',digest:'z',kind:'video',name:'demo',duration:10}]};
  const observations=[[0,1,'她放下车票'],[1.8,3,'她抬眼'],[5,7,'车站全景']].map(([start,end,text],i)=>({
    start,end,first:i+1,last:i+1,text,tags:[]}));
  const p={media:{measurement:()=>({a:{start:0,end:10,times:[.5,2,6],observations}})}};
  const suggest=(raw=[],extra={})=>storyPlan(p,s,base,raw,{order:'suggest',...extra});
  const v=suggest();
  assert.equal(v.story.suggestion.kept,.8);
  assert.deepEqual(v.plan.clips.map(x=>[x.start,x.end]),[[0,3],[5,7]]);
  assert.equal(v.story.steps[0].sources[0].end,1.8);
  assert.equal(v.duration,5);
  assert.match(v.story.suggestion.reason,/放下车票.*抬眼/);
  observations[1].text='站台';
  assert.throws(()=>suggest([],{token:v.story.token}),{code:'CONFLICT'});
  assert.equal(suggest().story.steps[0].role,'环境');
  const q={start:3.2,end:4.1,text:'还有车吗？'};
  assert.equal(suggest([q]).story.steps[0].text,q.text);
  const first={start:.1,end:.9,text:'等一下。'};
  const lines=suggest([first,q]);
  assert.equal(lines.story.order,'original');
  assert.equal(lines.story.metrics.lines,2);
  assert.equal(suggest([first,q],{maxClips:2}).story.ready,false);
  assert.equal(base.clips[0].end,10);
});

test('推荐剪法先返回建议和可核对区间，确认后只剪一版，复用并保留时间线',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit}=await soundFixture(t);
  const brief='你建议怎么剪？';
  const {auto:a}=await edit('auto',1,{brief,planOnly:false});
  assert.equal(a?.state,'planned');
  assert.match(a.suggestion.reason,/2 句/);
  assert.match(a.notes.join(' '),/BEFORE.*AFTER/);
  assert.equal((await edit('read')).outputs.length,0);
  assert.equal((await edit('auto',1,{brief,token:'过期'})).error.code,'CONFLICT');
  const request={brief,token:a.token,waitMs:10000};
  const {auto:r}=await edit('auto',1,request);
  assert.equal(r?.state,'done',JSON.stringify(r));
  assert.deepEqual(r.suggestion,a.suggestion);
  assert.equal(r.candidates.length,1);
  const again=await edit('auto',1,request);
  assert.equal(again.auto.reused,true);
  assert.deepEqual(again.auto.candidates,r.candidates);
  const state=await edit('read');
  assert.equal(state.outputs.length,1);
  assert.equal(state.revision,1);
  assert.equal(state.plan.clips.length,1);
});

test('推荐剪法没有观察和文稿时只返回待看范围，不自动派发',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir}=await setup(t);
  const f=path.join(dir,'空白.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=s=160x90:d=3',f]);
  const state=await edit('import',0,{sources:[f]});
  const {auto}=await edit('auto',1,{brief:'推荐剪法'});
  assert.equal(auto.state,'blocked');
  assert.equal(auto.next.id,state.plan.clips[0].id);
  assert.equal(auto.token,undefined);
  assert.equal((await edit('read')).job,undefined);
  const {vision}=await edit('vision',1,auto.next);
  await edit('vision',1,{...auto.next,key:vision.key,observations:[
    {first:1,last:4,text:'放下车票'},{first:5,last:vision.frames.length,text:'她抬眼'}]});
  const keep=await edit('auto',1,{brief:'推荐剪法'});
  assert.equal(keep.auto?.state,'unchanged',JSON.stringify(keep));
  assert.equal(keep.auto.token,undefined);
  assert.match(keep.auto.suggestion.reason,/放下车票/);
  assert.equal((await edit('read')).outputs.length,0);
});

test('推荐剪法按实际转场补看，单张图回填后续接，缓存复用且不重看空结果',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir,web,projectId}=await setup(t);
  const f=path.join(dir,'镜头.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=160x90:d=2',
    '-f','lavfi','-i','color=white:s=160x90:d=2','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0',f]);
  await edit('import',0,{sources:[f]});
  const ask=async()=> (await edit('auto',1,{brief:'推荐剪法'})).auto;
  const first=await ask();
  assert.equal(first.next.end,2);
  assert.equal(first.sample.times.length,4);
  assert.ok(first.sample.times.every(x=>x<2));
  assert.equal(first.sample.image,undefined);
  assert.equal(first.sample.columns,2);
  const file=first.sample.file;
  assert.equal((await probe(file)).video.width,724);
  const stamp=fs.statSync(file).mtimeMs;
  assert.deepEqual((await ask()).sample,first.sample);
  assert.equal(fs.statSync(file).mtimeMs,stamp);
  const body=JSON.stringify({revision:1,cutPlan:{op:'auto',brief:'推荐剪法'}});
  const ui=await (await web('/projects/'+projectId+'/edit',body)).json();
  assert.match(ui.auto.sample.image,/^data:image\/jpeg;base64,/);
  assert.equal(ui.auto.sample.file,undefined);
  const answer={key:first.sample.key,observations:[]};
  const reply=answer=>edit('auto',1,{answer});
  assert.equal((await reply({...answer,key:'旧帧'})).error.code,'CONFLICT');
  assert.equal((await reply({...answer,observations:[{first:1,last:5,text:'越界'}]})).error.code,'INVALID');
  const second=(await reply(answer)).auto;
  assert.equal(second.next.start,2);
  assert.equal(second.next.end,4);
  assert.notEqual(second.sample.key,answer.key);
  assert.equal((await reply(answer)).error.code,'CONFLICT');
  const done=await reply({key:second.sample.key,observations:[
    {first:1,last:2,text:'她放下车票'},{first:3,last:4,text:'她抬眼'}]});
  assert.equal(done.auto?.state,'planned',JSON.stringify(done));
  assert.equal(done.auto.sample,undefined);
  assert.equal((await ask()).token,done.auto.token);
  assert.equal((await edit('read')).outputs.length,0);
});

test('推荐剪法只看当前裁切范围，时间线变更使旧速览失效',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir}=await setup(t);
  const f=path.join(dir,'长镜头.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=160x90:d=30',f]);
  const {plan}=await edit('import',0,{sources:[f]});
  const brief='推荐剪法';
  const {auto}=await edit('auto',1,{brief});
  assert.ok(auto.next.end<=12&&auto.sample.times.length<=8);
  const trimmed={...plan,clips:[{...plan.clips[0],start:14,end:18}]};
  await edit('save',1,{plan:trimmed});
  const result=await edit('auto',2,{answer:{key:auto.sample.key,observations:[]}});
  assert.equal(result.error.code,'CONFLICT');
  const {auto:a}=await edit('auto',2,{brief});
  assert.equal(a.next.start,14);
  assert.equal(a.next.end,18);
  assert.ok(a.sample.times.every(t=>t>=14&&t<18));
  const b=await edit('auto',2,{answer:{key:a.sample.key,observations:[]}});
  assert.equal(b.auto.state,'blocked');
  assert.equal(b.auto.next,undefined);
  assert.equal(b.auto.sample,undefined);
});

test('长视频优先补看短暂变化，原片黑场仍未看，后续只展示相同画面的首尾',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir}=await setup(t);
  const file=path.join(dir,'短暂动作.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=160x90:d=36:r=25',
    '-vf',"drawbox=x=25:y=26:w=32:h=22:color=white:t=fill:enable='between(t,27.20,27.55)'",file]);
  const state=await edit('import',0,{sources:[file]});
  const ask=async()=> (await edit('auto',1,{brief:'推荐剪法'})).auto;
  const a=await ask();
  assert.equal(a.sample.priority.compared,3);
  assert.match(a.sample.priority.reason,/变化/);
  assert.ok(a.sample.times.some(t=>t>=27.2&&t<27.56),JSON.stringify(a));
  assert.ok(a.sample.times.some(t=>t<27.2)&&a.sample.times.some(t=>t>27.56));
  assert.equal(a.sample.times.length+a.sample.priority.collapsed,8);
  assert.deepEqual((await ask()).sample,a.sample);
  const coverage=async()=> (await edit('story',1,{order:'original'})).story.coverage;
  assert.equal((await coverage()).reviewed,0);
  const b=await edit('auto',1,{answer:{key:a.sample.key,observations:[]}});
  assert.equal(b.auto.next.start,0);
  assert.equal(b.auto.sample.times.length,2);
  assert.equal(b.auto.sample.priority.collapsed,6);
  assert.ok(Math.abs((await coverage()).reviewed-(a.next.end-a.next.start))<.001);
  assert.equal((await edit('auto',1,{answer:{key:a.sample.key,observations:[]}})).error.code,'CONFLICT');
  assert.deepEqual((await edit('read')).plan,state.plan);
});

test('长视频优先核对问句后的静止画面，不从技术抽样推断动作',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir}=await setup(t);
  const file=path.join(dir,'提问.mp4'),subs=path.join(dir,'问句.srt');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:d=12',
    '-f','lavfi','-i','color=black:s=160x90:d=12','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0',file]);
  fs.writeFileSync(subs,'1\n00:00:17,000 --> 00:00:18,000\n等一下吗？\n');
  await edit('import',0,{sources:[file,subs]});
  const {auto}=await edit('auto',1,{brief:'推荐剪法'});
  assert.match(auto.sample.priority.reason,/问句/);
  assert.equal(auto.next.start,12);
  assert.ok(auto.sample.times.some(t=>t>=18&&t<19));
  assert.ok(auto.sample.times.length<8);
  assert.equal(auto.sample.priority.collapsed,8-auto.sample.times.length);
  assert.equal((await edit('find',1,{scope:'visual'})).total,0);
});

test('超长视频探测分散到首尾，避开已看区间、时间线外素材和同源重复',async()=>{
  const {probeWindows}=await import('../apps/service/edit-priority.js');
  const asset={id:'a',name:'a',kind:'video',duration:1800};
  const clip={id:'a',start:60,end:1260};
  const p={media:{measurement:()=>({x:{start:500,end:800}})}};
  const s={assets:[asset],plan:{clips:[clip,{...clip}]}};
  const windows=probeWindows(p,s,asset);
  assert.equal(windows.length,6);
  assert.equal(windows[0].start,60);
  assert.equal(windows.at(-1).end,1260);
  assert.ok(windows.every(w=>w.end-w.start<=12&&(w.end<=500||w.start>=800)));
  const priority=probeWindows(p,s,asset,[{start:950,end:951}]);
  assert.equal(priority.length,6);
  assert.ok(priority.some(w=>w.start<=950&&w.end>=951));
});

test('速览图折叠同画面时保留边界、目标帧和只出现一次的变化',async()=>{
  const {compactFrames}=await import('../apps/service/edit-priority.js');
  const frames=[...'aaaabaaa'].map((sha,time)=>({sha,time}));
  assert.deepEqual(compactFrames(frames,1).map(f=>f.time),[0,1,3,4,5,7]);
  assert.equal(frames.length,8);
});

test('音频独立歌词项目支持对齐、校时、动效导出、复用与原片隔离',async t=>{
  const {findChrome}=await import('../packages/media/web-motion.js');
  if(!locate().ffmpeg||!locate().ffprobe||!findChrome())return t.skip('需要 FFmpeg 和 Chrome');
  const {dir,edit,p}=await setup(t);
  const file=path.join(dir,'歌曲.wav');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=360:duration=3',file]);
  const data=await edit('import',0,{sources:[file]});
  const lyrics=(action,args={})=>edit('lyrics',1,{action,...args});
  const wait=async()=>{
    for(let i=0;i<400;i++){
      const state=await edit('read');
      if(state.job?.state!=='running'){
        assert.equal(state.job?.state,'done',JSON.stringify(state.job));return state;
      }
      await new Promise(r=>setTimeout(r,100));
    }
    assert.fail('歌词任务超时');
  };
  const opts={audio:data.assets[0].id,text:'[00:00.40]<00:00.40>月<00:01.80>光<00:02.50>'};
  const a=await lyrics('analyze',opts);
  assert.ok(a.job,JSON.stringify(a).slice(0,350));
  await wait();
  const {lyrics:sheet}=await lyrics('read');
  assert.equal(sheet.words[1].start,1.8);
  const {lyrics:update}=await lyrics('correct',{token:sheet.token,changes:[{index:1,start:1.9,end:2.5}]});
  assert.notEqual(update.token,sheet.token);
  assert.equal((await lyrics('render',{token:sheet.token})).error.code,'CONFLICT');
  assert.equal((await lyrics('analyze',opts)).lyrics.token,update.token);
  const r=await lyrics('render',{token:update.token,style:'pop'});
  assert.equal(r.job.kind,'lyric_render');
  const state=await wait(),out=state.outputs[0];
  assert.equal(state.plan.clips.length,0);
  assert.equal(out.mode,'lyrics');
  const video=path.join(p.path,out.file);
  const info=await probe(video);
  assert.ok(info.video&&info.audio&&Math.abs(info.duration-3)<.1);
  async function light(t){
    const {stdout}=await run('ffmpeg',['-v','error','-ss',String(t),'-i',video,'-frames:v','1','-pix_fmt','gray','-f','rawvideo','pipe:1']);
    return stdout.filter(x=>x>155).length;
  }
  assert.equal(await light(.2),0);
  const one=await light(1.7);
  assert.ok(one>40);
  assert.ok(await light(2.1)>one*1.25);
  assert.equal(await light(2.7),0);
  assert.equal((await lyrics('render',{token:update.token,style:'pop'})).lyrics.output.id,out.id);
});

test('一键歌词出片使用原视频并复用同一素材的校时结果，重复执行不增加成片',async t=>{
  const {findChrome}=await import('../packages/media/web-motion.js');
  if(!locate().ffmpeg||!locate().ffprobe||!findChrome())return t.skip('需要 FFmpeg 和 Chrome');
  const {dir,edit,p}=await setup(t);
  const file=path.join(dir,'clip.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=320x180:duration=2','-f','lavfi','-i','sine=duration=2','-c:v','libx264','-c:a','aac',file]);
  const data=await edit('import',0,{sources:[file]});
  const auto=async params=>{
    const r=await edit('lyrics',1,{action:'auto',...params});
    assert.equal(r.job?.kind,'lyric_render',JSON.stringify(r.error));
    for(let i=0;i<400;i++){
      const state=await edit('read');
      if(state.job.state!=='running'){
        assert.equal(state.job.state,'done',JSON.stringify(state.job));
        return state;
      }
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.fail('歌词导出超时');
  };
  const cover={center:.4,height:.2};
  const first=await auto({text:'[00:00.50]<00:00.50>春<00:01.20>天<00:01.80>',cover});
  const out=first.outputs[0];
  assert.equal(out.lyrics.background,data.assets[0].id);
  assert.equal(out.lyrics.ratio,'16:9');
  assert.deepEqual(out.lyrics.cover,cover);
  assert.equal((await probe(path.join(p.path,out.file))).audio.codec,'aac');
  const second=await auto({cover});
  assert.equal(second.outputs.length,1);
  assert.deepEqual(second.job.results,[out.id]);
  assert.equal(second.activeLyrics,first.activeLyrics);
  assert.equal(second.revision,1);
});

test('只换画面按两版各自的速度跨越切点，保护底版字幕与声音',async()=>{
  const {picturePlan,normalizeOverrides}=await import('../apps/service/edit-picture.js');
  const {traceRange}=await import('../apps/service/edit-trace.js');
  const {timelineIndex}=await import('../apps/service/edit-vision.js');
  const {mappedCues}=await import('../apps/service/edit-sound.js');
  const clip=(id,start,end,speed,from)=>({id,start,end,speed,volume:.6,anchor:{start,end,speed,from}});
  const a={clips:[clip('red',1,9,2,0),clip('red',10,13,.5,4)],subtitle:'spoken',subtitleMode:'follow'};
  const b={clips:[clip('blue',0,15,2,10),clip('green',2,4,.5,17.5)]};
  const assets=['red','blue','green'].map(id=>({id,digest:id,kind:'video',duration:30,hasAudio:true}));
  const s={assets,revision:2,outputs:['a','b'].map(id=>({id,batch:'b',revision:2,variant:{story:{groupToken:'same'}}})),drafts:{a,b}};
  const spec={op:'recut',batch:'b',change:{kind:'picture',base:{version:1},range:[3,5],source:{version:2,at:7}}};
  const validate=p=>({...p,clips:p.clips.map(c=>({...c,...normalizeOverrides(c,assets)}))});
  const {candidate,summary}=picturePlan(s,spec,validate);
  assert.equal(summary.pieces,3);
  assert.deepEqual(summary.windows,[{start:1.5,end:6.5}]);
  assert.equal(candidate.clips.length,2);
  const raw=[{start:2.5,end:5.5,text:'底版原句'},{start:17,end:19,text:'另一句'}];
  assert.deepEqual(mappedCues(candidate,raw),raw.slice(0,1));
  const state={...s,plan:candidate};
  const parts=traceRange(state,{start:3,end:5}).parts;
  assert.deepEqual(parts.map(t=>[t.id,t.from,t.to,t.sourceStart,t.sourceEnd,t.audio.id]),
    [['blue',3,3.5,14,15,'red'],['green',3.5,4,2,2.25,'red'],['green',4,5,2.25,2.75,'red']]);
  const hits=timelineIndex(state,new Map(assets.map(a=>[a.id,[{start:0,end:30,text:a.id}]])));
  assert.deepEqual(hits.map(t=>t.text),['red','blue','green','green','red']);
  assert.throws(()=>picturePlan(s,{...spec,brief:'换画面'},validate));
  assert.throws(()=>picturePlan(s,{...spec,batch:'wrong'},validate));
  assert.throws(()=>picturePlan(s,{...spec,change:{...spec.change,source:{version:2,at:9.9}}},validate),/0.4 秒/);
  assert.throws(()=>picturePlan({...s,drafts:{a:candidate,b}},spec,validate),/重叠/);
  assert.equal(a.clips[0].visualOverrides,undefined);
  const long={clips:[clip('red',0,24,1,0)]};
  const longSpec={op:'recut',change:{kind:'picture',base:{timeline:true},range:[1,23],source:{assetId:'green',at:0}}};
  assert.deepEqual(picturePlan({...s,plan:long},longSpec,validate).summary.windows,[{start:0,end:2.5},{start:21.5,end:24}]);
});

test('只换画面局部试播和完整导出保留原声、配乐、字幕，重复应用幂等并可撤销',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit,p,web,projectId}=await setup(t);
  const f=name=>path.join(dir,name);
  const ff=async args=>(await run('ffmpeg',['-v','error',...args])).stdout;
  for(const [color,hz] of [['red',440],['blue',880]])await ff(['-f','lavfi','-i','color=c='+color+':s=160x90:d=10:r=30',
    '-f','lavfi','-i','sine=frequency='+hz+':duration=10','-shortest',f(color+'.mp4')]);
  await ff(['-f','lavfi','-i','sine=frequency=240:duration=10',f('music.wav')]);
  fs.writeFileSync(f('sub.srt'),'1\n00:00:02,500 --> 00:00:05,500\nBASE\n');
  const imported=await edit('import',0,{sources:['red.mp4','blue.mp4','music.wav','sub.srt'].map(f)});
  const [red,blue]=imported.plan.clips;
  const saved=await edit('save',1,{plan:{...imported.plan,clips:[{...red,fadeIn:2,fadeOut:2}],ducking:'speech',volume:.4}});
  assert.equal(saved.duration,10);
  const change={kind:'picture',base:{timeline:true},range:[3,5],source:{assetId:blue.id,at:7}};
  const args={change,preview:'window'};
  const estimate=await edit('recut',2,{change});
  assert.equal(estimate.state,'estimate',JSON.stringify(estimate));
  assert.equal(estimate.sourceEnd,9);
  assert.ok((await edit('recut',2,{...args,brief:'试剪'})).error);
  assert.ok((await edit('recut',2,{...args,change:{...change,source:{assetId:'foreign',at:1}}})).error);
  const [first,again]=await Promise.all([edit('recut',2,args),edit('recut',2,args)]);
  assert.ok(first.previewId,JSON.stringify(first));
  assert.equal(again.previewId,first.previewId,JSON.stringify(again));
  const {previewId}=first;
  const done=await waitForEdit(edit);
  assert.equal(done.job.state,'done',JSON.stringify(done.job));
  assert.equal(done.outputs.length,0);
  const ready=await edit('read',undefined,{previewId});
  const [w]=ready.windows;
  assert.deepEqual(w.joins,[{at:3,local:1.5},{at:5,local:3.5}]);
  assert.equal((await edit('recut',2,args)).reused,true);
  assert.ok(Math.abs((await probe(w.candidate.file)).duration-5)<.08);
  const resp=await web('/projects/'+projectId+'/edit/'+w.candidate.id);
  assert.equal(resp.status,200);await resp.arrayBuffer();
  async function color(file,at){
    const rgb=await ff(['-ss',String(at),'-i',file,'-frames:v','1','-vf','crop=40:20:10:10,scale=1:1,format=rgb24','-f','rawvideo','-']);
    return rgb[2]>180?'blue':rgb[0]>180?'red':'unknown';
  }
  async function sound(file,at){
    const bytes=await ff(['-ss',String(at),'-i',file,'-t','0.5','-vn','-ac','1','-ar','8000','-f','s16le','-']);
    return [240,440,880].map(hz=>{
      let a=0,b=0;
      for(let i=0;i<bytes.length/2;i++){
        const k=2*Math.PI*hz*i/8000,y=bytes.readInt16LE(i*2);
        a+=Math.sin(k)*y;b+=Math.cos(k)*y;
      }
      return Math.hypot(a,b)*4/bytes.length;
    });
  }
  assert.equal(await color(w.original.file,2),'red');
  assert.deepEqual(await Promise.all([1,2,4].map(t=>color(w.candidate.file,t))),['red','blue','red']);
  const tones=await sound(w.candidate.file,2);
  assert.ok(tones[0]>50&&tones[1]>1000&&tones[2]<20,JSON.stringify(tones));
  assert.deepEqual(await sound(w.original.file,2),tones);
  assert.ok((await edit('adopt',2,{id:'bad',previewId})).error);
  assert.equal((await edit('adopt',2,{previewId})).revision,3);
  assert.equal((await edit('adopt',2,{previewId})).reused,true);
  assert.deepEqual((await edit('captions')).cues,[{start:2.5,end:5.5,text:'BASE'}]);
  assert.ok((await edit('patch',3,{changes:[{op:'set',clip:1,speed:2}]})).error);
  await edit('render',3,{},'final');
  const full=await waitForEdit(edit);
  assert.equal(full.job.state,'done',JSON.stringify(full.job));
  const output=full.outputs.at(-1),file=path.join(p.path,output.file);
  assert.equal(output.subtitleCount,1);
  assert.ok(Math.abs(output.duration-10)<.08);
  assert.deepEqual(await Promise.all([2.9,3.1,4.9,5.1].map(t=>color(file,t))),['red','blue','blue','red']);
  const final=await sound(file,3.5);
  assert.ok(final.every((v,i)=>Math.abs(v-tones[i])<Math.max(18,tones[i]*.1)),JSON.stringify({tones,final}));
  await edit('undo',3);
  assert.equal((await edit('read')).plan.clips[0].visualOverrides,undefined);
  assert.ok((await edit('adopt',4,{previewId})).error);
  const trace=(await edit('trace',4,{id:output.id,start:3,end:5})).trace.parts[0];
  assert.equal(trace.audio.id,red.id);assert.equal(trace.id,blue.id);
  await edit('redo',4);
  await edit('patch',5,{changes:[{op:'split',at:4},{op:'copy',clip:2}]});
  assert.deepEqual((await edit('read')).plan.clips.map(c=>c.visualOverrides.map(o=>[o.start,o.end])),[[[7,8]],[[8,9]],[[8,9]]]);
});

test('换画试片重新打开可续看，损坏后重建，源文件变化、过期与放弃都不能覆盖时间线',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit,p,web,projectId}=await setup(t);
  const sources=['red','blue'].map(color=>path.join(dir,color+'.mp4'));
  for(const [i,color] of ['red','blue'].entries())
    await run('ffmpeg',['-v','error','-f','lavfi','-i','color='+color+':s=160x90:r=30:d=4',sources[i]]);
  const imported=await edit('import',0,{sources});
  const [base,donor]=imported.assets;
  const args={change:{kind:'picture',base:{timeline:true},range:[1,2],source:{assetId:donor.id,at:1}},preview:'window'};
  const start=async()=>{
    const r=await edit('recut',1,args);
    assert.equal(r.state,'running',JSON.stringify(r));
    const done=await waitForEdit(edit);
    assert.equal(done.job.state,'done',JSON.stringify(done.job));
    const ready=await edit('read',null,{previewId:r.previewId});
    return {previewId:r.previewId,file:ready.windows[0].candidate.file};
  };
  const first=await start();
  const state=await (await web('/projects/'+projectId+'/edit')).json();
  assert.equal(state.picturePreview.previewId,first.previewId);
  assert.equal(state.picturePreview.candidate,undefined);
  assert.ok(!JSON.stringify(state.picturePreview).includes(p.path));
  fs.writeFileSync(first.file,'broken');
  assert.equal((await edit('adopt',1,{previewId:first.previewId})).error.code,'CONFLICT');
  const second=await start();
  assert.notEqual(first.previewId,second.previewId);
  assert.equal(fs.existsSync(first.file),false);
  const source=path.join(p.path,'剪辑','素材',donor.id+donor.ext);
  fs.appendFileSync(source,'tamper');
  assert.equal((await edit('adopt',1,{previewId:second.previewId})).error.code,'CONFLICT');
  fs.copyFileSync(sources[1],source);
  assert.equal((await edit('discard',1,{previewId:second.previewId})).revision,1);
  assert.equal(fs.existsSync(second.file),false);
  const third=await start();
  await edit('patch',1,{changes:[{op:'set',clip:1,volume:.4}]});
  assert.equal((await edit('adopt',2,{previewId:third.previewId})).error.code,'CONFLICT');
  assert.equal(fs.existsSync(third.file),false);
  const after=await edit('read');
  assert.equal(after.plan.clips[0].id,base.id);
  assert.equal(after.revision,2);
  assert.equal(after.plan.clips[0].visualOverrides,undefined);
});

test('换画跨越两组不同速度的切点，解码帧边界误差不超过一帧',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,edit,p}=await setup(t);
  const {picturePlan}=await import('../apps/service/edit-picture.js');
  const sources=[];
  for(const color of ['red','blue','lime']){
    const file=path.join(dir,color+'.mp4');
    await run('ffmpeg',['-v','error','-f','lavfi','-i','color='+color+':s=160x90:d=16:r=30',file]);
    sources.push(file);
  }
  const {assets}=await edit('import',0,{sources});
  const clip=(i,start,end,speed)=>({id:assets[i].id,start,end,speed,volume:1});
  const state=JSON.parse(fs.readFileSync(path.join(p.path,'剪辑','时间线.json'),'utf8'));
  state.outputs=['a','b'].map(id=>({id,revision:1,batch:'b',variant:{story:{groupToken:'same'}}}));
  state.drafts={a:{clips:[clip(0,0,8,2),clip(0,0,3,.5)]},b:{clips:[clip(1,0,15,2),clip(2,2,4,.5)]}};
  const {candidate}=picturePlan(state,{op:'recut',batch:'b',change:{kind:'picture',base:{version:1},source:{version:2,at:7},range:[3,5]}},x=>x);
  const saved=await edit('save',1,{plan:candidate});
  assert.equal(saved.duration,10,JSON.stringify(saved).slice(0,250));
  await edit('render',2);
  const result=await waitForEdit(edit);
  assert.equal(result.job.state,'done',JSON.stringify(result.job));
  const {stdout}=await run('ffmpeg',['-v','error','-i',path.join(p.path,result.outputs[0].file),'-vf','scale=1:1,format=rgb24','-fps_mode','passthrough','-f','rawvideo','-']);
  const changes=[];
  for(let i=0;i<stdout.length;i+=3){
    const rgb=stdout.subarray(i,i+3),color=rgb.indexOf(Math.max(...rgb));
    if(color!==changes.at(-1)?.color)changes.push({color,frame:i/3});
  }
  assert.deepEqual(changes.map(c=>c.color),[0,2,1,0],JSON.stringify(changes));
  assert.ok(changes.every((c,i)=>Math.abs(c.frame-[0,90,105,150][i])<=1),JSON.stringify(changes));
  assert.ok(Math.abs(stdout.length/3-300)<=1);
});

test('双机位按声音自动对齐，一次试播保留底版，拒绝跨切点、偏移冲突和无声素材',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir,p}=await setup(t);
  const f=name=>path.join(dir,name);
  const ff=args=>run('ffmpeg',['-v','error',...args]);
  await ff(['-f','lavfi','-i','anoisesrc=color=pink:seed=42137:duration=9:r=48000:amplitude=0.3',
    '-af',"volume='0.25+0.7*abs(sin(2*PI*t*1.1))':eval=frame",f('base.wav')]);
  await ff(['-f','lavfi','-i','testsrc2=s=192x108:r=25:d=9','-i',f('base.wav'),'-c:a','aac',f('left.mp4')]);
  await ff(['-f','lavfi','-i','smptebars=s=240x132:r=30:d=10','-i',f('base.wav'),'-f','lavfi','-i',
    'anoisesrc=color=white:seed=7:duration=10:r=48000:amplitude=.003',
    '-filter_complex','[1:a]volume=0.4,lowpass=f=1450,adelay=437:all=1[d];[d][2:a]amix=inputs=2:normalize=0[a]',
    '-map','0:v','-map','[a]','-c:a','aac',f('right.mp4')]);
  await ff(['-f','lavfi','-i','color=c=blue:s=160x90:r=25:d=5',f('silent.mp4')]);
  const {assets}=await edit('import',0,{sources:['left.mp4','right.mp4','silent.mp4'].map(f)});
  const [left,right,silent]=assets.map(a=>a.id);
  const pair={id:left,compareId:right,sync:true};
  const result=await edit('pair',1,pair);
  assert.equal(result.sync?.state,'matched',JSON.stringify(result).slice(0,350));
  assert.ok(Math.abs(result.sync.offsetSeconds-.437)<=.002);
  assert.equal(result.pair.rows.length,3);
  for(const r of result.pair.rows)assert.ok(Math.abs(r.right-r.left-.437)<.05);
  assert.equal((await edit('pair',1,pair)).sync.cached,true);
  assert.equal((await edit('pair',1,{...pair,offsetSeconds:0})).error.code,'INVALID');
  const reversed=await edit('pair',1,{...pair,id:right,compareId:left});
  assert.ok(Math.abs(reversed.pair.offset+.437)<=.002);
  const change={kind:'picture',base:{timeline:true},range:[2,4],source:{assetId:right,sync:true}};
  const ambiguous=await edit('recut',1,{change:{...change,source:{...change.source,at:0}}});
  assert.equal(ambiguous.error.code,'INVALID');
  const noSync=await edit('recut',1,{preview:'window',change:{...change,source:{assetId:silent,sync:true}}});
  assert.equal(noSync.sync.state,'uncertain');
  assert.equal(noSync.previewId,undefined);
  assert.equal((await edit('recut',1,{change:{...change,range:[8,10]}})).error.code,'INVALID');
  await edit('patch',1,{changes:[{op:'set',clip:1,start:1},{op:'remove',clip:3},{op:'remove',clip:2}]});
  const first=await edit('recut',2,{change,preview:'window'});
  assert.equal(first.state,'running',JSON.stringify(first).slice(0,260));
  assert.equal(first.source.at,3.437);
  const ready=await edit('read',null,{jobId:first.previewId,waitMs:10000});
  assert.equal(ready.job.state,'done',JSON.stringify(ready));
  const trial=await edit('read',null,{previewId:first.previewId});
  assert.ok(fs.existsSync(trial.windows[0].candidate.file));
  assert.equal(trial.sync.windows,5);
  const manual=await edit('recut',2,{change:{...change,source:{assetId:right,at:first.source.at}},preview:'window'});
  assert.equal(manual.previewId,first.previewId);
  assert.equal(manual.sync,undefined);
  const again=await edit('recut',2,{change,preview:'window'});
  assert.equal(again.reused,true);
  assert.equal(again.sync.offsetSeconds,.437);
  assert.equal((await edit('adopt',2,{previewId:first.previewId})).revision,3);
  const trace=(await edit('trace',3,{start:2,end:4})).trace.parts[0];
  assert.equal(trace.sourceStart,3.437);
  assert.equal(trace.audio.sourceStart,3);
  assert.equal(trace.audio.id,left);
  const raw=JSON.parse(fs.readFileSync(path.join(p.path,'剪辑','时间线.json'),'utf8'));
  assert.equal(raw.outputs.length,0);
  assert.equal(raw.plan.clips.length,1);
});

test('画面相似检索不依赖文字标注，跨分辨率复用镜头扫描，回执不带特征及原始图像',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir,p}=await setup(t);
  const f=name=>path.join(dir,name);
  const ff=args=>run('ffmpeg',['-v','error',...args]);
  await ff(['-f','lavfi','-i','testsrc2=s=256x144:r=25:d=4',f('base.mp4')]);
  await ff(['-i',f('base.mp4'),'-vf','scale=192:108,eq=brightness=0.04','-crf','28',f('copy.mp4')]);
  await ff(['-f','lavfi','-i','smptebars=s=192x108:r=25:d=4',f('other.mp4')]);
  await ff(['-f','lavfi','-i','color=white:s=160x90:d=1',f('white.mp4')]);
  await ff(['-i',f('base.mp4'),'-ss','1.44','-frames:v','1',f('still.jpg')]);
  const {assets}=await edit('import',0,{sources:['base.mp4','copy.mp4','other.mp4','white.mp4','still.jpg'].map(f)});
  const [ref,copy,other,white,still]=assets;
  const r=await edit('scenes',1,{id:copy.id});
  assert.equal(r.scan.cached,false);
  const at=r.scan.windows[0].keyframe;
  assert.ok(at>0&&at<4);
  const args={scope:'similar',id:ref.id,at};
  const first=await edit('find',1,args);
  assert.equal(first.hits?.[0]?.id,copy.id,JSON.stringify(first).slice(0,350));
  assert.equal(first.cached,1);
  assert.ok(first.hits[0].score>.85);
  assert.equal(first.hits[0].source.assetId,copy.id);
  assert.ok(!first.hits.some(h=>[ref.id,white.id,other.id].includes(h.id)));
  assert.ok(!/signature|data:image|base64|\.mp4\//.test(JSON.stringify(first)));
  assert.equal((await edit('find',1,args)).cached,3);
  assert.equal((await edit('find',1,{...args,id:white.id,at:0})).hits.length,0);
  const frame=await edit('find',1,{scope:'similar',id:still.id});
  const exact=frame.hits?.find(h=>h.id===ref.id);
  assert.ok(exact&&Math.abs(exact.at-1.44)<.041,JSON.stringify(frame).slice(0,390));
  assert.equal((await edit('find',1,{...args,id:still.id,at:1})).error.code,'INVALID');
  assert.equal((await edit('find',1,{...args,id:'foreign'})).error.code,'INVALID');
  const page=await edit('read',null,{scope:'assets',kind:'video',count:2});
  assert.equal(page.nextOffset,2);
  assert.equal(page.total,4);
  assert.equal(page.assets[0].id,ref.id);
  assert.equal(page.plan,undefined);
  assert.equal(page.assets[0].digest,undefined);
  const tail=await edit('read',null,{scope:'assets',kind:'video',offset:page.nextOffset});
  assert.deepEqual(tail.assets.map(a=>a.id),[other.id,white.id]);
  assert.equal((await edit('read',null,{scope:'assets',query:'COPY'})).assets[0].id,copy.id);
  assert.ok((await edit('read',null,{scope:'assets',count:100})).error);
  assert.equal((await edit('find',0,args)).error.code,'CONFLICT');
  fs.appendFileSync(path.join(p.path,'剪辑','素材',copy.id+copy.ext),'changed');
  assert.equal((await edit('find',1,args)).error.code,'CONFLICT');
  assert.equal((await edit('read')).revision,1);
});

test('自适应停顿在底噪中保留完整字幕与固定字幕时间，严格模式可复现旧结果',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir,p}=await setup(t);
  const movie=path.join(dir,'room.mp4'),srt=path.join(dir,'room.srt');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=c=black:s=160x90:d=8:r=25',
    '-f','lavfi','-i','sine=frequency=566:sample_rate=48000:duration=8','-f','lavfi','-i','anoisesrc=seed=81:sample_rate=48000:duration=8:amplitude=0.02',
    '-filter_complex',"[1:a]volume=0:enable='between(t,2,4)+between(t,5,6.2)'[c];[c][2:a]amix=normalize=0:inputs=2[a]",'-map','0:v','-map','[a]','-c:a','aac',movie]);
  fs.writeFileSync(srt,'1\n00:00:01,800 --> 00:00:04,100\n整句保留\n\n2\n00:00:06,500 --> 00:00:07,500\n收尾\n');
  const {assets:[original]}=await edit('import',0,{sources:[movie,srt]});
  assert.equal((await edit('pauses',1,{detection:'strict'})).pauses.count,0);
  assert.ok((await edit('pauses',1,{detection:'bad'})).error);
  const a=await edit('pauses',1);
  assert.equal(a.pauses.count,1,JSON.stringify(a));
  assert.equal(a.pauses.protectedCount,1);
  assert.ok(Math.abs(a.pauses.removed-.9)<.05);
  assert.equal((await edit('pauses',1,{apply:true,token:a.pauses.token,keep:.4})).error.code,'CONFLICT');
  await edit('patch',1,{changes:[{op:'settings',subtitleMode:'fixed'}]});
  const b=await edit('pauses',2,{apply:true});
  assert.equal(b.pauses.fixed,2);
  assert.equal(b.revision,2);
  await edit('undo',2);
  const fresh=await edit('pauses',3);
  const c=await edit('pauses',3,{apply:true,token:fresh.pauses.token});
  assert.equal(c.pauses.applied,true);
  assert.equal(c.revision,4);
  assert.deepEqual((await edit('captions')).cues[0],{start:1.8,end:4.1,text:'整句保留'});
  fs.appendFileSync(path.join(p.path,'剪辑','素材',original.id+original.ext),'changed');
  assert.equal((await edit('pauses',4,{apply:true})).error.code,'CONFLICT');
  assert.equal((await edit('read')).revision,4);
});

test('精简剪辑进度按任务隔离，等待完成只返回本次结果并计量回执',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {edit,dir,agent,projectId}=await setup(t);
  const file=path.join(dir,'red.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s=160x90:r=30:d=2',file]);
  const state=await edit('import',0,{sources:[file]});
  const job=await edit('render',1);
  assert.equal(job.plan,undefined);
  const r=await edit('read',null,{jobId:job.job.id,waitMs:10000});
  assert.equal(r.job.state,'done',JSON.stringify(r).slice(0,300));
  assert.equal(r.outputs[0].id,job.job.id);
  assert.equal((await edit('read',null,{jobId:'old'})).error.code,'CONFLICT');
  assert.equal((await edit('read',null,{jobId:job.job.id,waitMs:120001})).error.code,'INVALID');
  const clips=Array.from({length:200},()=>state.plan.clips[0]);
  await edit('save',1,{plan:{clips}});
  assert.equal((await edit('read',null,{jobId:job.job.id})).error.code,'CONFLICT');
  const full=await edit('read'),brief=await edit('read',null,{brief:true});
  const size=x=>Buffer.byteLength(JSON.stringify(x));
  assert.equal(brief.clipCount,200);
  assert.equal(brief.job,undefined);
  assert.equal((await agent('get_plan',{projectId,includeSteps:false})).clipCount,200);
  assert.equal((await agent('get_plan',{projectId,includeSteps:true})).plan.clips.length,200);
  assert.equal(brief.plan,undefined);
  assert.equal(brief.assets,undefined);
  assert.equal(brief.history,undefined);
  assert.ok(size(brief)<size(full)/10);
  t.diagnostic('200 段工程的完整 / 精简回执 JSON 字节数 '+size(full)+' / '+size(brief));
});

test('稳定跟随通过 MCP 进入竖屏试播，主体小幅移动时不追着抖动',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {dir,p,edit}=await setup(t);
  const movie=path.join(dir,'跟随 主体.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=320x180:r=25:d=1.2',
    '-f','lavfi','-i','color=white:s=20x20:r=25:d=1.2',
    '-filter_complex',"[0:v][1:v]overlay=x='100+t*25':y=80",movie]);
  await edit('import',0,{sources:[movie]});
  const box={x:100/320,y:80/180,w:20/320,h:20/180};
  const patch=steady=>edit('patch',1,{changes:[{op:'settings',ratio:'9:16'},
    {op:'set',clip:1,fit:'crop',fx:{follow:{...box,steady}}}]});
  assert.equal((await patch('yes')).error.code,'INVALID');
  assert.equal((await patch(true)).revision,2);
  await edit('render',2);
  const state=await waitForEdit(edit);
  assert.equal(state.job.state,'done',JSON.stringify(state.job));
  const {stdout}=await run('ffmpeg',['-v','error','-ss','0.9','-i',path.join(p.path,state.outputs[0].file),
    '-frames:v','1','-vf','scale=90:160','-pix_fmt','gray','-f','rawvideo','-']);
  assert.ok(stdout[80*90+45]<50 && stdout[80*90+64]>180,'安全区内的移动应保持原取景');
});
