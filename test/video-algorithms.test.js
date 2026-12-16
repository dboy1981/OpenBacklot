import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {shotIndex,similarity,cutOptions} from '../packages/media/shot-index.js';
import {estimateOffset} from '../packages/media/audio-sync.js';
import {adaptivePauses} from '../packages/media/pause-detection.js';
import {run,locate} from '../packages/media/tools.js';
import {protectPauses} from '../apps/service/edit-sound.js';

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ob-analysis-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return name=>path.join(root,name);
}
const ff=args=>run('ffmpeg',['-v','error',...args]);
const mediaTest=(name,fn)=>test(name,{skip:!locate().ffmpeg&&'需要 FFmpeg'},fn);

mediaTest('切镜检测排除闪白，识别近似亮度的颜色切换并保留真实时码',async t=>{
  const file=fixture(t)('flash.mp4');
  await ff(['-f','lavfi','-i',"color=c=red:s=192x108:r=25:d=4,drawbox=color=white:w=iw:h=ih:t=fill:enable='eq(n,16)',drawbox=color=0x008200:w=iw:h=ih:t=fill:enable='gte(t,2)'",'-c:v','libx264','-crf','8',file]);
  const {cuts,samples}=await shotIndex(file,0,4);
  assert.deepEqual(cuts,[0,2]);
  assert.ok(samples.every(s=>s.time!==.64));
  const flash=await cutOptions(file,.64,4);
  assert.ok(flash.length>0&&flash.every(f=>!f.cut&&f.time!==.64&&f.time!==.68));
  assert.deepEqual((await cutOptions(file,1.82,4)).filter(f=>f.cut).map(f=>f.time),[2]);
  assert.deepEqual((await shotIndex(file,.413,3.7)).cuts,[.413,2]);
  assert.equal(similarity(samples[0].signature,samples[0].signature),0,'纯色不提供构图证据');
});

mediaTest('长镜跨解码块不重复计切点，连续渐变和正常运动不计硬切',async t=>{
  const f=fixture(t);
  await ff(['-f','lavfi','-i','color=black:s=160x90:r=12:d=30','-f','lavfi','-i','color=white:s=160x90:r=12:d=3',
    '-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]','-map','[v]',f('long.mp4')]);
  assert.deepEqual((await shotIndex(f('long.mp4'),0,33)).cuts,[0,30]);
  await ff(['-f','lavfi','-i','testsrc2=s=192x108:r=30:d=5','-vf','fade=in:st=0:d=1,fade=out:st=4:d=1',f('move.mp4')]);
  assert.deepEqual((await shotIndex(f('move.mp4'),0,5)).cuts,[0]);
});

test('双机位支持正负偏移、反相和增益差，拒绝重复节拍、变速和不同录音',()=>{
  let seed=1981;
  const noise=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/2**32-.5);
  const a=Float32Array.from({length:40000},noise);
  const b=Float32Array.from({length:42000},(_,i)=>-.2*(a[i-1748]??0)+noise()*.04);
  assert.equal(estimateOffset(a,b).offsetSeconds,.437);
  assert.equal(estimateOffset(b,a).offsetSeconds,-.437);
  const tone=Float32Array.from(a,(_,i)=>Math.sin(2*Math.PI*400*i/4000));
  const loop=Float32Array.from(a,(_,i)=>a[i%2000]);
  const drift=Float32Array.from(a,(_,i)=>a[Math.floor(i*.996)]);
  for(const [x,y] of [[tone,tone],[loop,loop],[a,drift],[a,Float32Array.from(a,noise)],[a,new Float32Array(a.length)],[a,a.slice(0,200)]]){
    const r=estimateOffset(x,y);
    assert.equal(r.state,'uncertain',JSON.stringify(r));
    assert.equal(r.offsetSeconds,undefined);
  }
});

mediaTest('底噪自适应能找到固定门限漏掉的停顿，左右声道反相不会误判静音',async t=>{
  const f=fixture(t);
  await ff(['-f','lavfi','-i','sine=frequency=566:sample_rate=48000:duration=8','-f','lavfi','-i','anoisesrc=seed=81:sample_rate=48000:duration=8:amplitude=0.02',
    '-filter_complex',"[0:a]volume=0:enable='between(t,2,4)+between(t,5,6.2)'[c];[c][1:a]amix=normalize=0:inputs=2[a]",'-map','[a]','-c:a','aac',f('room.m4a')]);
  const ranges=await adaptivePauses(f('room.m4a'),8);
  assert.equal(ranges.length,2);
  assert.ok(ranges.flat().every((v,i)=>Math.abs(v-[2,4,5,6.2][i])<.045),JSON.stringify(ranges));
  await ff(['-f','lavfi','-i','sine=frequency=511:duration=4','-af','pan=stereo|c0=c0|c1=-1*c0',f('phase.wav')]);
  assert.deepEqual(await adaptivePauses(f('phase.wav'),4),[]);
});

test('直接缩短停顿同样保护对白、反应、固定字幕和已经替换的主画面',()=>{
  const plan={clips:[{start:0,end:10,speed:1,visualOverrides:[{from:7.3,to:8}]}]};
  const cuts=[1,3,5,7,9].map(start=>({start,end:start+.6}));
  const cues=[{start:.8,end:1.9,text:'保留'},{start:2,end:2.7,text:'去哪？'}];
  const visual=[{from:4.8,to:5.9,text:'抬眼',tags:[]}];
  const r=protectPauses(plan,cuts,cues,visual);
  assert.deepEqual(r.cuts,[cuts[4]]);
  assert.equal(r.beats.protectedCount,2);
  assert.equal(r.protectedCount,2);
  assert.equal(protectPauses({...plan,subtitleMode:'fixed'},cuts,[{start:9.7,end:10,text:'最后'}],[]).fixed,5);
});

mediaTest('时间戳取自变帧率原片，黑场与静止区间跨解码边界只记录一次',async t=>{
  const f=fixture(t);
  await ff(['-f','lavfi','-i',"color=red:s=160x90:d=4:r=25,drawbox=color=blue:w=iw:h=ih:t=fill:enable='gte(t,2.4)'",
    '-vf',"select='lt(t,1)+gte(t,2.4)+not(mod(n,4))'",'-fps_mode','vfr',f('vfr.mp4')]);
  assert.deepEqual((await shotIndex(f('vfr.mp4'),0,4)).cuts,[0,2.4]);
  await ff(['-f','lavfi','-i',"color=black:s=160x90:r=15:d=32",f('hold.mp4')]);
  const scan=await shotIndex(f('hold.mp4'),0,32);
  assert.deepEqual(scan.black,[[0,32]]);
  assert.deepEqual(scan.freeze,[[0,32]]);
});

mediaTest('底噪窗口跨 120 秒仍为一个完整停顿，跳过首尾及持续弱声',async t=>{
  const f=fixture(t);
  await ff(['-f','lavfi','-i','sine=sample_rate=8000:duration=125','-af',
    "asetnsamples=n=160,volume=0:enable='lt(t,1)+between(t,119,120.99)+gte(t,124)'",f('long.wav')]);
  assert.deepEqual(await adaptivePauses(f('long.wav'),125),[[119,121]]);
  await ff(['-f','lavfi','-i','anoisesrc=sample_rate=8000:seed=86:duration=5:amplitude=.003',f('quiet.wav')]);
  assert.deepEqual(await adaptivePauses(f('quiet.wav'),5),[]);
});

test('粗剪比较窗口两侧，先避开半句字幕和场内硬切，再考虑黑场和静帧',async()=>{
  const {trimStart,roughCut}=await import('../apps/service/edit-trim.js');
  const clear={cuts:[],black:[],freeze:[]};
  assert.equal(trimStart(8,2,clear,[]),3);
  const speech=trimStart(8,3,clear,[[2,3.2],[4.8,6]]);
  assert.ok(speech<=1.8||speech>=3.2);
  assert.equal(trimStart(8,3,{...clear,black:[[0,1.8],[5,8]],cuts:[2,5]},[]),2);
  assert.equal(trimStart(8,3,{...clear,black:[[0,4]],freeze:[[4,5]]},[]),5);
  const clips=Array.from({length:300},()=>({id:'x',start:0,end:2,speed:1.5}));
  const s={assets:[{id:'x',kind:'image'}],plan:{clips}};
  const result=await roughCut({},s,100.1,[],()=>assert.fail('图片无需解码'));
  assert.ok(Math.abs(result.clips.reduce((n,c)=>n+(c.end-c.start)/c.speed,0)-100.1)<.001);
});

test('字幕时间按毫秒去重，在重叠、相邻和间隙处清除上一句',async()=>{
  const {captionTimeline}=await import('../packages/media/caption-track.js');
  assert.deepEqual(captionTimeline([{start:.023,end:.501,text:'A'},{start:.25,end:.59,text:'B'},
    {start:.59,end:1,text:'B'},{start:1.2,end:1.9,text:'A'}]),
    [{at:0,text:''},{at:23,text:'A'},{at:250,text:'A\nB'},{at:501,text:'B'},{at:1000,text:''},
      {at:1200,text:'A'},{at:1900,text:''}]);
});

mediaTest('无字幕滤镜时整条字幕共用单个输入，重复文字只绘一次，空白帧不残留',async t=>{
  const {findChrome}=await import('../packages/media/headless-page.js');
  if(!findChrome())return t.skip('需要本机 Chrome 或 Chromium');
  const {subtitleLayers}=await import('../packages/media/caption-track.js');
  const f=fixture(t);
  const cues=Array.from({length:120},(_,i)=>({start:.04+i*.12,end:.12+i*.12,text:i%2?'甲\n乙':'<文本> Hello'}));
  const layers=await subtitleLayers({cues,width:320,height:180,workDir:f(''),chrome:findChrome()});
  assert.equal(layers.length,1);
  assert.equal(fs.readdirSync(f('')).filter(n=>n.endsWith('.png')).length,3);
  const {stdout}=await ff(['-f','lavfi','-i','color=black:s=320x180:r=25:d=14.6',...layers[0].args,
    '-filter_complex','[0:v][1:v]'+layers[0].filter,'-pix_fmt','gray','-f','rawvideo','pipe:1']);
  const size=320*180;
  assert.equal(stdout.length,365*size);
  for(let i=0;i<365;i++)assert.equal(stdout.subarray(i*size,(i+1)*size).some(x=>x>100),i<360&&i%3!==0,'第 '+i+' 帧');
});

test('同一文件的并行分析只解码一次，读数期间被替换则不写缓存',async t=>{
  const {createHash}=await import('node:crypto');
  const {measureSource}=await import('../apps/service/video-tools.js');
  const file=fixture(t)('sample.bin');
  fs.writeFileSync(file,'original');
  const a={digest:createHash('sha256').update('original').digest('hex')};
  const saved=new Map();
  const p={media:{measurement:(d,k)=>saved.get(k),saveMeasurement:(d,k,v)=>saved.set(k,v)}};
  let calls=0;
  const query=()=>measureSource(p,a,file,'q',async()=>{calls++;return [3.2]});
  const jobs=await Promise.all([query(),query(),query()]);
  assert.equal(calls,1);
  assert.ok(jobs.every(r=>r.report[0]===3.2));
  assert.equal((await query()).cached,true);
  await assert.rejects(measureSource(p,a,file,'other',()=>{fs.writeFileSync(file,'a newer version');return []}),{code:'CONFLICT'});
  assert.equal(saved.has('other'),false);
  await assert.rejects(query(),{code:'CONFLICT'});
});

test('相似检索支持等亮度彩色构图，分页既不漏掉长片后半段也不越过八段上限',async t=>{
  const {similarShots}=await import('../apps/service/edit-shots.js');
  const {sourceStamp}=await import('../apps/service/video-tools.js');
  const file=fixture(t)('frame.bin');
  fs.writeFileSync(file,'cached');
  const stamp=sourceStamp(file),bytes=Buffer.alloc(72,120);
  bytes.fill(32,48,54);bytes.fill(216,54,60);
  const signature=bytes.toString('base64');
  assert.equal(similarity(signature,signature),1);
  assert.equal(similarity(signature,Buffer.alloc(72,120).toString('base64')),0);
  const assets=[{id:'ref',kind:'image',duration:3},...Array.from({length:10},(_,i)=>({
    id:'v'+i,digest:'d'+i,kind:'video',duration:i?1:359.5
  }))];
  const p={media:{measurement:(d,k)=>({stamp,report:k.includes('-ref-')?{time:0,signature}:
    {samples:(d==='d0'?[.1,182]:[.1]).map(time=>({time,signature})),cuts:[0]}})}};
  const page=offset=>similarShots(p,{assets},{id:'ref',offset},()=>file);
  const a=await page(0),b=await page(a.nextOffset),c=await page(b.nextOffset),end=await page(c.nextOffset);
  assert.deepEqual([a.scanned,b.scanned,c.scanned,end.scanned],[1,1,8,1]);
  assert.deepEqual([a.hits[0].at,b.hits[0].at,c.hits[0].id,end.hits[0].id],[.1,182,'v1','v9']);
  assert.equal(end.nextOffset,undefined);
  await assert.rejects(page(11),{code:'INVALID'});
});

test('换画以后只统计当前可见的原片范围，隐藏的底版不再索要重复标注',async()=>{
  const {storyCoverage}=await import('../apps/service/edit-story.js');
  const clip={id:'base',start:0,end:8,speed:1,visualOverrides:[{from:2,to:5,id:'other',start:4,end:7,speed:1}]};
  const assets=['base','other'].map(id=>({id,digest:id,kind:'video',duration:10}));
  const p={media:{measurement:d=>d==='base'?{a:{start:0,end:2},b:{start:5,end:8}}:{}}};
  const r=storyCoverage(p,{plan:{clips:[clip]},assets});
  assert.equal(r.seconds,8);
  assert.equal(r.reviewed,5);
  assert.deepEqual([r.next.id,r.next.start,r.next.end],['other',4,7]);
});
