import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startService } from '../apps/service/server.js';
import { run, locate, probe } from '../packages/media/tools.js';
import {brandStyle,focusWord,safeBand} from '../packages/media/brand-captions.js';
import {promoPlan} from '../apps/service/edit-promo.js';
import {clipTimes} from '../apps/service/edit-timeline.js';
import {findChrome} from '../packages/media/headless-page.js';
import {brandHtml} from '../packages/media/brand-motion.js';

test('字幕自动摘词，优先遵守手工高亮及保护区，逐句选择干净的画面',()=>{
  const s=brandStyle();
  assert.equal(focusWord('对比两个版本，挑出最好的镜头。',s),'镜头');
  assert.equal(focusWord('AI 帮你拆分镜',s),'分镜');
  assert.equal(focusWord('高清 1080p 视频',s),'1080p');
  assert.equal(focusWord('高清 1080p 视频',{...s,emphasisWords:['高清']}),'高清');
  const cue={start:0,end:1};
  const pixels=Buffer.alloc(128*72);
  assert.equal(safeBand(cue,s,pixels,1),.904);
  for(let i=128*60;i<pixels.length;i++)pixels[i]=i%2*255;
  assert.equal(safeBand(cue,s,pixels,1),.105);
  const area=brandStyle({avoid:[{x:0,y:0,w:1,h:.25,end:1}]});
  assert.equal(safeBand(cue,area,pixels,1),.713);
  assert.throws(()=>brandStyle({avoid:[{x:-1,y:0,w:2,h:2}]}));
});

test('品牌编排按文字识别对比，约束素材与模板输入',()=>{
  const scene={assets:['a','b'].map(id=>({id,kind:'image'}))};
  const args={brand:'OB',text:'开场。对比两个版本。收尾！',images:['a','b']};
  const result=promoPlan(args,scene);
  assert.deepEqual(result.shots.map(s=>s.template),['brand_intro','brand_compare','brand_outro']);
  assert.equal(result.shots[1].assets.secondary,'b');
  assert.equal(result.shots[0].transitionIn,undefined);
  assert.deepEqual(result.shots[1].transitionIn,{type:'fade',duration:0.3});
  assert.deepEqual(promoPlan({...args,look:'pulse'},scene).shots[1].transitionIn,{type:'smoothleft',duration:0.3});
  assert.deepEqual(promoPlan({...args,look:'paper'},scene).shots[1].transitionIn,{type:'dissolve',duration:0.3});
  assert.equal(promoPlan({...args,transitions:false},scene).shots[1].transitionIn,undefined);
  assert.deepEqual(promoPlan({...args,transitions:'fadewhite'},scene).shots[1].transitionIn,{type:'fadewhite',duration:0.35});
  assert.throws(()=>promoPlan({...args,transitions:'bad_transition'},scene));
  assert.throws(()=>promoPlan({...args,images:['other']},scene));
  assert.throws(()=>promoPlan({...args,look:'bad'},scene));
  assert.ok(!brandHtml({title:'</script><script>alert(1)'},{width:100,height:100}).includes('</script><script>'));
});

test('MCP 宣传片只读编排、原生镜头和字幕、背景音乐、导出与撤销',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe||!findChrome())return t.skip('需要 FFmpeg、ffprobe 和 Chrome');
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ob-edit-voice-')));
  const svc=await startService({home:path.join(dir,'home'),port:0});
  t.after(async()=>{await svc.close();fs.rmSync(dir,{recursive:true,force:true})});
  const token=svc.workspace.addHost('codex');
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
    for(let i=0;i<60&&r.job.state==='running';i++)r=await edit(r.revision,{op:'read',jobId:r.job.id,waitMs:5000});
    assert.equal(r.job.state,'done',r.job.error);
    return r;
  };

  const args={op:'promo',brand:'OB',look:'pulse',text:'开拍。试剪。出片。',speak:false};
  const plan=await edit(0,args);
  assert.equal(plan.promo?.shots.length,3,JSON.stringify(plan.error));
  assert.equal((await edit(0,{op:'read'})).assets.length,0);
  const built=await wait(await edit(0,{...args,action:'generate'}));
  assert.equal(built.revision,1);
  const read=await edit(1,{op:'read'});
  assert.equal(read.plan.clips.length,3);
  assert.equal(read.plan.clips[0].transitionIn,undefined);
  assert.deepEqual(read.plan.clips[1].transitionIn,{type:'smoothleft',duration:0.3});
  assert.deepEqual(read.plan.clips[2].transitionIn,{type:'smoothleft',duration:0.3});
  const times=clipTimes(read.plan.clips);
  for(let i=0;i<times.length;i++){
    assert.ok(Math.abs(times[i].from-plan.promo.shots[i].start)<0.05,`第 ${i+1} 段起始对齐：${times[i].from} vs ${plan.promo.shots[i].start}`);
  }
  assert.ok(Math.abs(times.at(-1).to-plan.promo.duration)<0.05,`总时长对齐：${times.at(-1).to} vs ${plan.promo.duration}`);
  const brief=await edit(1,{op:'read',brief:true});
  assert.equal(brief.styling?.transitions,2);
  assert.equal(read.plan.captionStyle.preset,'brand_ice');
  assert.equal(read.plan.sfxCues.length,3);
  assert.ok(read.plan.music&&read.plan.subtitle);
  assert.ok(read.assets.filter(a=>a.kind==='video').every(a=>a.motionSpec.template.startsWith('brand_')&&!a.motionSpec.html));
  assert.ok((await edit(1,{...args,action:'generate'})).error);
  const result=await wait(await edit(1,{op:'render'}));
  assert.equal(result.outputs.length,1);
  const saved=await edit(1,{op:'read'});
  assert.equal(saved.outputs[0].captionLayout.length,3);
  assert.ok((await probe(path.join(root,saved.outputs[0].file))).audio);
  assert.equal((await edit(1,{op:'undo'})).plan.clips.length,0);
});
