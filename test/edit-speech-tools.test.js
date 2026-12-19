import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { run, locate } from '../packages/media/tools.js';
import { renderWebMotionFrame } from '../packages/media/web-motion.js';
import { normalizeStageSpec } from '../packages/media/knowledge-stage.js';
import { applyMotionOverlaysToVideo, normalizeMotionOverlays } from '../apps/service/edit-motion.js';
import { motionSpans, planSpeechEdit } from '../apps/service/edit-speech.js';
import { listen } from '../apps/service/edit-listen.js';

const needsMedia = { skip: !locate().ffmpeg || !locate().ffprobe };
function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-speech-'));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  return root;
}

test('speech_edit uses one clock and keeps original animation frames through successive cuts', () => {
  const id = randomUUID(), file = '剪辑/动效层/' + id + '.mov';
  const state = { assets:[], plan:{clips:[{start:0,end:10,speed:1}],
    motionOverlays:[{id,file,start:2,end:7},{id:randomUUID(),file,start:8,end:9}],
    callouts:[{start:1,end:2}],sfxCues:[{at:1.1},{at:6.5}] }};
  const cuts=[{start:1,end:2},{start:3,end:4},{start:6,end:6.5}];
  const {plan,speechEdit}=planSpeechEdit(state,{cuts},[{start:0,end:5,text:'保留'}],p=>p);
  assert.deepEqual(speechEdit.reviewLines,[1]);
  assert.deepEqual(plan.callouts,[]);
  assert.deepEqual(plan.sfxCues,[{at:4}]);
  assert.equal(plan.motionOverlays[1].start,5.5);
  assert.deepEqual(plan.motionOverlays[0].sourceRanges,[{start:0,end:1},{start:2,end:4},{start:4.5,end:5}]);
  const [ov]=normalizeMotionOverlays(plan.motionOverlays);
  assert.deepEqual(motionSpans(ov,[{start:1.5,end:3}]),[{start:0,end:.5},{start:3,end:4},{start:4.5,end:5}]);
  assert.equal(state.plan.motionOverlays[0].start,2);
  assert.throws(()=>normalizeMotionOverlays([{...ov,sourceRanges:[{start:0,end:'1,split'}]}]));
  state.plan.clips[0].locked=true;
  assert.throws(()=>planSpeechEdit(state,{cuts},[],p=>p),/锁定/);
});

test('listen matches a short interval to the actual take and refuses false certainty at a seam',needsMedia,async t=>{
  const dir=temp(t);
  const file=id=>path.join(dir,id+'.wav');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','anoisesrc=color=pink:sample_rate=16000:duration=6:seed=120',file('raw')]);
  await run('ffmpeg',['-v','error','-ss','1.17','-i',file('raw'),'-t','4',file('out')]);
  const plan={clips:[{id:'raw',start:1,end:4,volume:1,speed:1},{id:'raw',start:4,end:5,volume:1,speed:1}]};
  const s={assets:[{id:'raw',kind:'video',duration:6,hasAudio:true}],outputs:[{id:'out',kind:'output',duration:4,revision:5}],history:[{revision:5,plan}]};
  const sample=(start,end)=>listen(s,{id:'out',start,end,align:true},file);
  const {listening:{alignment:a}}=await sample(.8,1.3);
  assert.equal(a.state,'matched');
  assert.ok(Math.abs(a.sourceStart-1.97)<.003 && Math.abs(a.timelineStart-.97)<.003);
  assert.equal((await sample(2.7,3.2)).listening.alignment.state,'uncertain');
  await run('ffmpeg',['-v','error','-y','-f','lavfi','-i','anullsrc=sample_rate=16000:duration=4',file('out')]);
  assert.equal((await sample(.5,1)).listening.alignment.state,'uncertain');
});

test('rendering a speech cut skips the deleted motion frames',needsMedia,async t=>{
  const root=temp(t),input=path.join(root,'base.mp4'),output=path.join(root,'result.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=96x96:r=25:d=2',input]);
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s=96x96:r=25:d=1[a];color=green:s=96x96:r=25:d=1[b];color=blue:s=96x96:r=25:d=1[c];[a][b][c]concat=n=3:v=1:a=0','-c:v','qtrle',path.join(root,'layer.mov')]);
  await applyMotionOverlaysToVideo({p:{root},input,output,width:96,height:96,duration:2,
    overlays:[{start:0,end:2,file:'layer.mov',sourceRanges:[{start:0,end:1},{start:2,end:3}]}]});
  const pixel=async at=>(await run('ffmpeg',['-v','error','-ss',String(at),'-i',output,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'])).stdout;
  assert.ok((await pixel(.5))[0]>200);
  assert.ok((await pixel(1.5))[2]>200);
});

test('host_compare and host_note leave the face clear except during explicit detail shots',needsMedia,async t=>{
  const dir=temp(t);
  assert.throws(()=>normalizeStageSpec({layout:'host_compare',details:[{start:0,end:2,side:'left'},{start:1,end:3,side:'right'}]}),/重叠/);
  const {stdout:png}=await run('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s=96x96','-frames:v','1','-c:v','png','-f','image2pipe','pipe:1']);
  const img='data:image/png;base64,'+png.toString('base64');
  for(const [layout,at,visible] of [['host_compare',0,true],['host_compare',1.5,false],['host_compare',2.2,true],['host_note',1,true]]){
    const output=path.join(dir,layout+at+'.png');
    const stage={layout,details:[{start:1,end:2,side:'left',label:'细节'}],items:[{at:.5,title:'提示'}]};
    await renderWebMotionFrame({at,output,spec:{template:'knowledge_stage',transparent:true,aspectRatio:'portrait',resolution:'720p',duration:3,stage},assets:{primary:img,secondary:img}});
    const {stdout}=await run('ffmpeg',['-v','error','-i',output,'-vf','format=rgba,alphaextract,scale=100:100','-pix_fmt','gray','-f','rawvideo','pipe:1']);
    assert.equal(stdout[5050]===0,visible);
    assert.ok(stdout[1525]>200);
  }
});
