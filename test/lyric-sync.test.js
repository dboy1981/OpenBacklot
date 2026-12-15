import test from 'node:test';
import assert from 'node:assert/strict';
import {parseKaraoke,alignKaraoke,changeClock} from '../packages/media/lyric-sync.js';
import {foreground} from '../packages/media/lyric-voice.js';
import {paintLyrics,lyricStyles} from '../apps/workbench/lyric-motion.js';
test('逐词 LRC 保留拖音、停顿、分词、偏移和重复副歌',()=>{
  const rows=parseKaraoke('[offset:100]\n[00:00.50][00:04.50]<00:00.50>轻轻<00:01.72>飞<00:02.50>\n[00:08.00]',9);
  const words=alignKaraoke(rows,9);
  assert.deepEqual(words.map(w=>[w.text,w.start,w.end]),[['轻轻',.4,1.62],['飞',1.62,2.4],['轻轻',4.4,5.62],['飞',5.62,6.4]]);
  assert.throws(()=>parseKaraoke('[00:00]<00:02>风<00:01>停',3));
  assert.throws(()=>parseKaraoke('[00:10]风',3));
});
test('纯文本仅锚定识别到的词，未匹配和多字拆分标记待核对，修正防止重叠',()=>{
  const rows=parseKaraoke('Hello, 风起了！',6);
  const words=alignKaraoke(rows,6,[{word:'hello',start:.1,end:.7},{word:'风起',start:2,end:4}]);
  assert.equal(words.map(w=>w.text).join(''),'Hello, 风起了！');
  assert.equal(words[1].start,2);
  assert.equal(words[1].end,3);
  assert.deepEqual(words.map(w=>w.review),[false,true,true,true]);
  assert.throws(()=>changeClock(words,[{index:1,start:.2,end:3}],6));
  const revised=changeClock(words,[{index:1,start:1.1,end:2.8}],6);
  assert.equal(revised[1].review,false);
  assert.equal(words[1].start,2);
  assert.throws(()=>alignKaraoke(rows,6,[]));
  assert.ok(alignKaraoke(parseKaraoke('[00:01]晚风\n[00:03]',4),4).every(w=>w.review));
});
test('本地人声预处理保留采样长度，不移动脉冲',async()=>{
  const x=new Float32Array(32000);
  x[18301]=.75;
  const y=await foreground(x);
  assert.equal(y.length,x.length);
  assert.equal(y.indexOf(Math.max(...y)),18301);
});
test('六种动效共用绝对时间，长停顿不会让下一词提前出现',()=>{
  const words=[{text:'晨',start:.2,end:.5,line:0},{text:'光',start:2,end:3,line:0}];
  for(const style of Object.keys(lyricStyles)){
    const drawn=[];
    const ctx=new Proxy({measureText:()=>({width:40}),fillText:t=>drawn.push(t)},{get:(o,k)=>o[k]??(()=>{})});
    const canvas={width:720,height:160,getContext:()=>ctx};
    paintLyrics(canvas,words,style,.1);assert.deepEqual(drawn,[]);
    paintLyrics(canvas,words,style,1.9);
    if(!['color','karaoke'].includes(style))assert.deepEqual(drawn,['晨']);
    drawn.length=0;paintLyrics(canvas,words,style,2.02);assert.ok(drawn.includes('光'));
    drawn.length=0;paintLyrics(canvas,words,style,3);assert.deepEqual(drawn,[]);
  }
});

import {draftFromVoice,detectBand,draftText} from '../packages/media/lyric-auto.js';
test('无歌词时过滤非唱词，保持前奏、间奏和逐词待核对状态',()=>{
  const words=['(upbeat','music)','♪','Hey','there','♪','归来'].map((word,i)=>({word,start:i*.3,end:i*.3+.2,anchor:[0,0,0,1.84,2.18,3,7.25][i]}));
  const draft=draftFromVoice({words},9);
  assert.equal(draft.text,'Hey there\n归来');
  assert.deepEqual(draft.words.map(w=>w.start),[1.59,1.935,7]);
  assert.ok(draft.words[1].end<3&&draft.words.every(w=>w.review));
  assert.throws(()=>draftFromVoice({words:words.slice(0,3)},2),/唱词/);
  const fixed=changeClock(draft.words,[{index:1,text:'you'}],9);
  assert.equal(draftText(fixed),'Hey you\n归来');
  assert.equal(fixed[1].start,1.935);
  assert.equal(fixed[1].review,false);
  assert.equal(draft.words[1].review,true);
  assert.throws(()=>changeClock(fixed,[{index:1,text:' '}],9),/单词/);
  assert.throws(()=>changeClock(fixed,[{index:1,text:'a\nb'}],9),/单词/);
});
test('画面检测需要多个词和多帧，片尾按钮重复出现时停止覆盖',()=>{
  const words=[{text:'go '},{text:'wild!'}];
  const boxes=['GO','go','Wild','PLAY','NOW'].map((text,i)=>({frame:i+1,mid:.56,h:.05,text}));
  assert.equal(detectBand(boxes.slice(0,2),words).status,'uncertain');
  assert.equal(detectBand(boxes.map(b=>({...b,frame:1})),words).status,'uncertain');
  assert.equal(detectBand(boxes,[words[0]]).status,'uncertain');
  const hit=detectBand(boxes,words,2);
  assert.equal(hit.status,'detected');
  assert.equal(hit.until,1.5);
  assert.equal(hit.frames,3);
  assert.ok(hit.center-hit.height/2<.52&&hit.center+hit.height/2>.59);
});
test('无文本分析可复用本机识别，保存后的改字不因再次读取而丢失',async()=>{
  const {lyricOperation}=await import('../apps/service/edit-lyrics.js');
  const s={assets:[{id:'v',hasAudio:true,duration:4,digest:'x',kind:'video'}]};
  const call=spec=>lyricOperation({s,spec,file:()=>'',save(){},media:{measurement(digest,kit){if(kit==='lyric-ocr-v1')return [];return {engine:'test',words:[{word:'花',start:.3,end:.9}]}}},
    start:(kind,work)=>work({controller:new AbortController()},'')});
  await call({action:'analyze'});
  const t=call({action:'read'}).lyrics;
  assert.equal(t.draft,true);
  assert.equal(t.words[0].source,'asr');
  const updated=call({action:'correct',token:t.token,changes:[{index:0,text:'画'}]}).lyrics;
  assert.equal(call({action:'analyze'}).lyrics.token,updated.token);
  assert.equal(call({action:'read',includeText:true}).lyrics.text,'画');
  assert.throws(()=>call({action:'auto',cover:{height:.37,center:.92}}),/覆盖/);
  assert.throws(()=>call({action:'auto',id:'missing'}),/不匹配/);
  s.assets.push({...s.assets[0],id:'other'});
  assert.throws(()=>call({action:'auto'}),/选择/);
  assert.throws(()=>call({action:'auto',audio:'other',id:t.id}),/不匹配/);
});

import {reconcileDraft,motionPlan,clockExpression} from '../packages/media/lyric-picture.js';
test('多帧原词可修正连续音节，保留逐词时间、原听写和待核对标记',()=>{
  const words=['ooh ','la ','la'].map((text,i)=>({start:1+i*.2,end:1.2+i*.2,source:'dtw',line:1,text,review:true}));
  const hits=[0,1,2].map(frame=>({text:'ulala',frame,time:1+frame*.1,confidence:82}));
  const fixed=reconcileDraft({words},{hits});
  assert.equal(fixed.corrections,1);
  assert.equal(fixed.text.trim(),'ULALA');
  assert.deepEqual(fixed.words.map(w=>w.start),words.map(w=>w.start));
  assert.ok(fixed.words.every(w=>w.review&&w.heard));
  for(const bad of [hits.slice(0,2),hits.map(h=>({...h,frame:1})),hits.map(h=>({...h,time:12})),hits.map(h=>({...h,confidence:20}))])
    assert.equal(reconcileDraft({words},{hits:bad}).corrections,0);
  words[0].source='user';
  assert.equal(reconcileDraft({words},{hits}).corrections,0);
});
test('原动效按时序匹配重复副歌，稀疏和错误证据均拒绝变速',()=>{
  const words=['light','your','way','light','your','way'].map((text,i)=>({text,start:i+1,end:i+1.6,line:Math.floor(i/3)}));
  const hits=words.map(({text,start},frame)=>({text,time:start-.25,frame,confidence:90}));
  const plan=motionPlan(words,{hits,fps:6},7);
  assert.deepEqual(plan.anchors.map(a=>a.index),[0,1,2,3,4,5]);
  assert.equal(plan.points.at(-1).target,7);
  assert.ok(plan.points.every((p,i)=>!i||p.source>plan.points[i-1].source&&p.target>plan.points[i-1].target));
  assert.ok(!/NaN|Infinity/.test(clockExpression(plan.points)));
  assert.equal(motionPlan(words,{hits:hits.slice(0,3),fps:6},7),null);
  assert.equal(motionPlan(words,{hits,fps:1},7),null);
  assert.equal(motionPlan(words,{hits,fps:6},7,2),null);
  assert.equal(motionPlan(words,undefined,7),null);
});
test('原动效仅接受原视频，证据不足时保留已校时间轴，不生成替代成片',async()=>{
  const {lyricOperation}=await import('../apps/service/edit-lyrics.js');
  const s={assets:[{id:'v',hasAudio:true,duration:4,digest:'x',kind:'video'}],outputs:[]};
  const call=spec=>lyricOperation({s,spec,file:()=>'',save(){},media:{measurement:()=>[]},
    start:(kind,work)=>work({controller:new AbortController()},'')});
  const spec={action:'auto',preserveMotion:true,text:'[00:00.50]<00:00.50>春<00:01.20>天<00:01.80>'};
  assert.throws(()=>call({...spec,background:null}),/原视频/);
  assert.throws(()=>call({...spec,ratio:'1:1'}),/原视频/);
  await assert.rejects(call(spec),/匹配不足/);
  assert.equal(call({action:'read'}).lyrics.count,2);
  assert.equal(s.outputs.length,0);
});
