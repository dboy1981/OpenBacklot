import test from 'node:test';
import assert from 'node:assert/strict';
import {layerTime,separateLetters,packLetters} from '../packages/media/lyric-layer.js';
import {lyricOperation} from '../apps/service/edit-lyrics.js';

test('独立歌词层按逆映射取帧，前奏、间奏、尾奏均无歌词',()=>{
  const points=[{source:0,target:.5},{source:1,target:2.5},{source:3,target:3.5}];
  const words=[{start:.5,end:1.2},{start:2.5,end:3.4}];
  assert.equal(layerTime(points,.25,words),null);
  assert.equal(layerTime(points,1,words),.25);
  assert.equal(layerTime(points,1.5,words),null);
  assert.equal(layerTime(points,3,words),2);
  assert.equal(layerTime(points,3.4,words),null);
});
test('原词打包为独立透明图层，不将源背景或修补色带入新画面',()=>{
  const w=360,h=200;
  function layer(v,x){
    const rgb=Buffer.alloc(w*h*3,v);
    if(x)for(let y=82;y<118;y++)for(let j=x-4;j<x+20;j++){
      const i=(y*w+j)*3;
      if(y>=86&&y<114&&j>=x&&j<x+16)rgb.set([245,205,45],i);
      else rgb.set([22,17,32],i);
    }
    return separateLetters(rgb,w,h);
  }
  const base=layer(128,110),letters=layer(155,230),clean=layer(140);
  const current=Buffer.from(base.rgb);
  const result=packLetters(letters,w,h);
  assert.equal(clean.count,0);
  assert.equal(result[(100*w+115)*4+3],0);
  assert.deepEqual([...result.subarray((100*w+235)*4,(100*w+235)*4+4)],[245,205,45,255]);
  assert.equal(result[(100*w+180)*4+3],0);
  assert.deepEqual(base.rgb,current);
  assert.deepEqual(packLetters(null,w,h),Buffer.alloc(w*h*4));
});
test('原片分层与整幅变速互斥，证据不足不会擅自选择其他效果',async()=>{
  const s={assets:[{id:'v',hasAudio:true,duration:3,kind:'video'}],outputs:[]};
  const call=params=>lyricOperation({s,spec:{action:'auto',layerOnly:true,text:'[00:00]<00:00>花<00:01>开<00:02>',...params},
    file:()=>'',save(){},media:{measurement:()=>[]},start:(kind,work)=>work({controller:new AbortController()},'')});
  assert.throws(()=>call({preserveMotion:true}),/只选/);
  assert.throws(()=>call({background:null}),/原视频/);
  await assert.rejects(call({}),/匹配不足/);
  assert.equal(s.outputs.length,0);
  assert.equal(s.lyricTracks[s.activeLyrics].words.length,2);
});

import {panelLayout,panelFilters} from '../packages/media/lyric-panels.js';
import {renderOriginal} from '../packages/media/lyric-picture.js';
import {locate,run,probe} from '../packages/media/tools.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('上下分屏安全边界避开原词区，原词靠边时只选有足够空间的一侧',()=>{
  const size={width:720,height:1280,scan:{center:.53,height:.24}};
  const a=panelLayout(size);
  assert.ok(a.top<1280*.41&&1280-a.bottom>1280*.65&&a.split);
  for(const center of [.13,.9]){
    const spec={...size,scan:{center,height:.2}};
    const graph=panelFilters({...spec,upper:'a',lower:'b',audio:'0:a',output:'out'}).join(';');
    assert.equal(panelLayout(spec).split,false);
    assert.doesNotMatch(graph,/blur|crop=iw:-/);
  }
});

test('清晰卡点用上下实拍像素替换间奏，演唱时仍可见完整原片，保留 AAC 音轨',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ob-panels-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'source.mp4'),output=path.join(dir,'result.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=blue:size=320x480:r=30:d=3,drawbox=x=0:y=180:w=iw:h=120:color=red:t=fill',
    '-f','lavfi','-i','sine=frequency=300:duration=3','-c:v','libx264','-c:a','aac',file]);
  await renderOriginal({file,output,job:{controller:new AbortController()},plan:{lead:0,points:[{target:0,source:0},{target:3,source:3}]},
    words:[{start:.5,end:1},{start:2,end:2.8}],width:320,height:480,duration:3,copyAudio:true,scan:{center:.5,height:.25}});
  const info=await probe(output);
  assert.equal(info.audio.codec,'aac');
  assert.ok(Math.abs(info.duration-3)<.05);
  const sample=async time=>(await run('ffmpeg',['-v','error','-ss',String(time),'-i',output,'-vf','crop=8:8:152:196','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'])).stdout;
  for(const time of [.25,1.4])assert.ok((await sample(time))[2]>200);
  assert.ok((await sample(.8))[0]>200);
});
