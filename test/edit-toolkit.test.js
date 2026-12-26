// 纯剪辑的三件本机工具：配乐按片长适配、绿幕抠像、发布包。
// 前半只测排片和判断的纯函数；后半用合成素材从 MCP 入口走一遍真实渲染。没有拿真人绿幕或真实歌曲测过听感和抠像质量。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {startService} from '../apps/service/server.js';
import {run,probe,locate} from '../packages/media/tools.js';
import {loudnessPerSecond,firstSoundAt,endsQuietly,planMusicFit,suggestStart,usableBars} from '../packages/media/music-fit.js';
import {judgeFrames,keyFilter} from '../packages/media/chroma-key.js';
import {chapterText,chapterClock} from '../apps/service/edit-bundle.js';

const sum=segments=>Math.round(segments.reduce((n,s)=>n+s.to-s.from,0)*1000)/1000;
// 一首 40 秒、每小节 2 秒的歌：最后一小节渐弱。
const song=(bars=20,barSec=2,extra={})=>({bpm:120,tempoConfidence:.6,downbeatConfidence:.5,barSec,
  bars:Array.from({length:bars},(_,i)=>[i*barSec,(i+1)*barSec,i===bars-1?.05:.8]),...extra});
const measure=(duration=40,s=song())=>({duration,song:s,loudness:Array.from({length:Math.ceil(duration)},(_,i)=>i<3?-62:-18)});

test('逐秒响度在功率域取平均，没有读数的秒不记成 0',()=>{
  const line=(t,m)=>'[Parsed_ebur128_0 @ 0x1] t: '+t+'  TARGET:-23 LUFS    M: '+m+' S:-120.7     I: -20.0 LUFS       LRA:   0.0 LU';
  const out=loudnessPerSecond([line(0.4,'-20.0'),line(0.9,'-20.0'),line(1.5,'-120.7'),line(2.5,'-30.0'),line(3.0,'-10.0'),line(3.5,'nan')].join('\n'),5);
  assert.deepEqual(out,[-20,null,-13,null,null]);
});

test('入点建议跳过听不见的前奏并落在小节线上，全静音时不给建议',()=>{
  const hint=suggestStart(measure(),12);
  assert.equal(hint.quietIntro,3);
  assert.equal(hint.start,2,'3 秒之前最近的小节线');
  assert.ok(hint.loudest.at>=2);
  assert.deepEqual(suggestStart({...measure(),loudness:Array(40).fill(null)},12),{silent:true,quietIntro:0,start:0});
  assert.equal(suggestStart({...measure(),loudness:Array(40).fill(-18)},12).start,0,'没有安静前奏时从头放');
});

test('音乐比成片短：按小节循环，接点赶在小节线的重音之前，渐弱的结尾小节不进循环',()=>{
  const plan=planMusicFit({measure:measure(),target:95,start:2,fit:'bars'});
  assert.equal(plan.fit,'bars');
  assert.equal(sum(plan.segments),95);
  // 出点和回接点一起比小节线提前 0.09 秒：每圈仍是整 18 小节，重音完整地来自接入的一段。
  assert.deepEqual(plan.segments[0],{from:2,to:37.91});
  assert.deepEqual(plan.segments[1],{from:1.91,to:37.91});
  assert.deepEqual(plan.joins,[35.91,71.91]);
  assert.ok(plan.segments.every(s=>s.to<=38),'最后一小节在渐弱');
});

test('第一声的准确时间：入点贴着起音，不留半秒空白，也不把起音淡掉',()=>{
  const log=at=>'[silencedetect @ 0x1] silence_start: 0\n[silencedetect @ 0x1] silence_end: '+at+' | silence_duration: '+at+'\n[silencedetect @ 0x1] silence_start: 47.9';
  assert.equal(firstSoundAt(log(1.68)),1.68);
  assert.equal(firstSoundAt('[silencedetect @ 0x1] silence_start: 12.5\n[silencedetect @ 0x1] silence_end: 13'),0,'开头不是静音');
  assert.equal(firstSoundAt(''),0);
  assert.equal(firstSoundAt('[silencedetect @ 0x1] silence_start: 0'),null,'整首都没出声');
  // 逐秒响度只能说"第 1 秒开始有声"，实际在 1.68 秒。小节线在 2.1 秒，前面是弱起。
  const bars=Array.from({length:20},(_,i)=>[2.1+i*2,4.1+i*2,.8]);
  const m={duration:44,firstSound:1.68,song:song(20,2,{bars}),loudness:Array.from({length:44},(_,i)=>i<1?null:-18)};
  const hint=suggestStart(m,20);
  assert.equal(hint.quietIntro,1.6);
  assert.equal(hint.start,1.6,'不吸到 2.1 秒的小节线上，弱起要保留');
  assert.equal(planMusicFit({measure:m,target:20,start:hint.start}).cleanStart,true);
  assert.equal(planMusicFit({measure:m,target:20,start:8}).cleanStart,undefined,'从曲子中间进仍然淡入');
  assert.equal(planMusicFit({measure:m,target:20,start:0}).cleanStart,undefined);
  // 渐强的前奏：很早就有极轻的声音，仍按听得见的那一秒算。
  assert.equal(suggestStart({...measure(),firstSound:.4},12).quietIntro,3);
});

test('原曲有收尾时，结束和弦那一小节不进循环；满音量直接结束的循环素材不受影响',()=>{
  // 40 秒的小节之后还有 3 秒余音，最后一小节是响着的结束和弦。
  const loud=song(20,2,{bars:Array.from({length:20},(_,i)=>[i*2,(i+1)*2,.8])});
  const ended={duration:43,song:loud,loudness:Array.from({length:43},(_,i)=>i>=41?-62:-18)};
  assert.equal(endsQuietly(ended),true);
  const plan=planMusicFit({measure:ended,target:100,start:0,fit:'bars'});
  assert.deepEqual(plan.segments[0],{from:0,to:38});
  assert.deepEqual(plan.segments[1],{from:0,to:38});
  assert.ok(plan.notes.some(n=>/收尾/.test(n)),JSON.stringify(plan.notes));
  assert.equal(sum(plan.segments),100);
  const seamless={duration:40,song:loud,loudness:Array(40).fill(-18)};
  assert.equal(endsQuietly(seamless),false);
  const kept=planMusicFit({measure:seamless,target:100,start:0,fit:'bars'});
  assert.deepEqual(kept.segments[0],{from:0,to:38},'末小节贴着文件结尾，本来就不进循环');
  assert.deepEqual(kept.notes,[]);
});

test('音乐比成片长：跳过中间小节，让原曲结尾落在片尾，两段相加正好等于成片',()=>{
  const plan=planMusicFit({measure:measure(),target:12.5,start:0,fit:'ending'});
  assert.equal(plan.fit,'ending');
  assert.equal(plan.segments.length,2);
  assert.equal(sum(plan.segments),12.5);
  assert.equal(plan.segments[1].to,40,'播到原曲结束');
  const ahead=t=>Math.round((Math.ceil(t/2)*2-t)*1000)/1000;
  assert.equal(ahead(plan.segments[0].to),.09,'出点赶在小节线的重音之前');
  assert.equal(ahead(plan.segments[1].from),.09,'回接点提前同样多，拍子相位不变');
  assert.ok(plan.start>=0&&plan.start<=2,'入点最多挪一小节');
  assert.match(plan.notes.join(),/入点挪了/);
  const same=planMusicFit({measure:measure(),target:39.5,start:0,fit:'ending'});
  assert.equal(same.segments.length,1);
  assert.match(same.notes.join(),/差不多长/);
});

test('节拍不可靠时退回普通循环并写明原因，循环回到所选入点',()=>{
  assert.equal(usableBars(song(20,2,{tempoConfidence:.05})).ok,false);
  const uneven=song();
  uneven.bars=uneven.bars.map((b,i)=>[b[0],b[0]+(i%2?2.9:1.1),b[2]]);
  assert.match(usableBars(uneven).reason,/长短不齐/);
  const plan=planMusicFit({measure:measure(40,song(20,2,{tempoConfidence:.05})),target:90,start:5,fit:'bars'});
  assert.equal(plan.fit,'loop');
  assert.match(plan.notes[0],/速度量得不稳，按普通循环处理/);
  assert.deepEqual(plan.segments.slice(0,2),[{from:5,to:40},{from:5,to:40}]);
  assert.equal(sum(plan.segments),90);
  const none=planMusicFit({measure:{duration:3,song:null,reason:'音乐不足 4 秒，量不出节拍',loudness:[]},target:900,start:0,fit:'bars'});
  assert.equal(none.segments,null,'循环次数太多时交回普通循环');
  assert.match(none.notes.at(-1),/太短/);
  assert.equal(planMusicFit({measure:{duration:3,song:null,loudness:[]},target:900,start:1.5,fit:'loop'}).start,0,'入点没生效时不写成已生效');
});

const frame=paint=>{
  const f=Buffer.alloc(64*36*3);
  for(let y=0;y<36;y++)for(let x=0;x<64;x++)f.set(paint(x,y),(y*64+x)*3);
  return f;
};
const boxed=(screen,subject)=>frame((x,y)=>x>=24&&x<40&&y>=8&&y<30?subject:screen);

test('抠像判断：铺满的绿幕可用并给出键色，普通画面和只占一角的幕布不可用',()=>{
  const ok=judgeFrames(Array.from({length:5},()=>boxed([30,180,60],[200,60,50])));
  assert.equal(ok.usable,true);
  assert.equal(ok.screen,'green');
  assert.equal(ok.color,'#1eb43c');
  assert.ok(ok.coverage>.8&&ok.edge===1);
  assert.ok(ok.similarity>=.05&&ok.similarity<ok.subjectDistance);
  assert.deepEqual(ok.warnings,[]);
  assert.equal(judgeFrames(Array.from({length:5},()=>boxed([35,60,200],[200,180,150]))).screen,'blue');
  const plain=judgeFrames(Array.from({length:5},()=>boxed([120,110,100],[200,60,50])));
  assert.equal(plain.usable,false);
  assert.match(plain.reason,/没有看到/);
  const corner=judgeFrames(Array.from({length:5},()=>frame((x,y)=>x<16&&y<12?[30,180,60]:[120,110,100])));
  assert.equal(corner.usable,false);
  const partTime=judgeFrames([boxed([30,180,60],[200,60,50]),...Array.from({length:4},()=>boxed([120,110,100],[200,60,50]))]);
  assert.equal(partTime.usable,false,'只有个别帧是幕布');
});

test('抠像判断如实提醒：主体带幕布色、幕布没铺到边、明暗不匀',()=>{
  // 幕布有明有暗时容差要放宽，偏绿的灰色主体就会落进容差里。
  const spill=judgeFrames(Array.from({length:5},()=>frame((x,y)=>x>=24&&x<40&&y>=8&&y<30?[105,140,100]:(x+y)%2?[30,180,60]:[20,100,30])));
  assert.match(spill.warnings.join(),/抠穿/);
  const framed=judgeFrames(Array.from({length:5},()=>frame((x,y)=>x<4||x>=60||y<3||y>=33?[90,80,70]:x>=24&&x<40&&y>=8&&y<30?[200,60,50]:[30,180,60])));
  assert.equal(framed.usable,true);
  assert.match(framed.warnings.join(),/没有铺满/);
  const uneven=judgeFrames(Array.from({length:5},()=>frame((x,y)=>x>=24&&x<40&&y>=8&&y<30?[200,60,50]:x<32?[20,120,40]:[60,240,90])));
  assert.match(uneven.warnings.join(),/明暗不匀/);
  assert.match(keyFilter({color:'#1eb43c',similarity:.1,blend:.05}),/^chromakey=color=0x1eb43c:similarity=0\.1:blend=0\.05,format=rgba,despill=type=green$/);
  assert.doesNotMatch(keyFilter({color:'blue',similarity:.1,blend:.05,despill:false}),/despill/);
});

test('章节按平台通用写法排版，规则只提醒不拦',()=>{
  assert.equal(chapterClock(75),'1:15');
  assert.equal(chapterClock(3675,true),'1:01:15');
  const ok=chapterText([{at:0,title:'开场'},{at:20,title:' 车票 '},{at:45.5,title:'结尾'}],60);
  assert.deepEqual(ok.lines,['0:00 开场','0:20 车票','0:45 结尾']);
  assert.deepEqual(ok.notes,[]);
  const notes=chapterText([{at:3,title:'开场'},{at:8,title:'车票'}],60).notes.join();
  assert.match(notes,/0:00/);assert.match(notes,/不足 3 条/);assert.match(notes,/短于 10 秒/);
  assert.throws(()=>chapterText([{at:5,title:'后'},{at:1,title:'前'}],60),/从前到后/);
  assert.throws(()=>chapterText([{at:70,title:'越界'}],60),/无效/);
  assert.throws(()=>chapterText([{at:0,title:'两行\n标题'}],60),/无效/);
  assert.deepEqual(chapterText([],60),{rows:[],notes:[],lines:[]});
});

async function setup(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ob-toolkit-')));
  const svc=await startService({home:path.join(dir,'home'),port:0});
  t.after(async()=>{await svc.close();fs.rmSync(dir,{recursive:true,force:true})});
  const token=svc.workspace.addHost('codex');
  const agent=async(name,args)=>{
    const r=await fetch(svc.url+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    return JSON.parse((await r.json()).result.content[0].text);
  };
  const p=await agent('manage_project',{action:'create',mode:'edit',path:path.join(dir,'工具试片'),title:'工具试片',prompt:'试工具'});
  const projectId=p.projectId;
  const edit=(op,revision,params={},mode='preview')=>agent('compose_episode',{action:'edit',episode:1,projectId,mode,revision,cutPlan:{op,...params}});
  const render=async(revision,mode)=>{
    let state=await edit('render',revision,{},mode);
    for(let n=0;n<600&&state.job?.state==='running';n++){
      await new Promise(done=>setTimeout(done,100));state=await edit('read');
    }
    assert.equal(state.job?.state,'done',JSON.stringify(state.job??state.error));
    return state.outputs.at(-1);
  };
  const f=n=>path.join(dir,n);
  const ff=args=>run('ffmpeg',['-v','error','-y',...args]);
  return {dir,p,projectId,edit,render,f,ff};
}
// 把画面分成 8×8 格，读指定格子的平均色。
async function pixel(file,at,x,y){
  // 先裁出格子再缩成一个像素，避免色度抽样把相邻格子的颜色带进来。
  const {stdout}=await run('ffmpeg',['-v','error','-ss',String(at),'-i',file,'-frames:v','1',
    '-vf','crop=iw/8:ih/8:iw*'+x+'/8:ih*'+y+'/8,scale=1:1:flags=area,format=rgb24','-f','rawvideo','-']);
  return [stdout[0],stdout[1],stdout[2]];
}

test('配乐适配：先看报告，再用设置改入点和方式，导出的成片时长不变并记下接点',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {p,edit,render,f,ff}=await setup(t);
  await ff(['-f','lavfi','-i','color=c=red:s=160x90:d=14:r=30','-an',f('red.mp4')]);
  // 120 BPM，前 2 秒无声，24 秒，结尾渐弱。
  await ff(['-f','lavfi','-i',"aevalsrc='(0.6*sin(2*PI*90*t)*exp(-18*mod(t,0.5))*(1+0.8*lt(mod(t,2),0.5))+0.12*sin(2*PI*(220+110*floor(mod(t,8)/2))*t))*gte(t,2)*min(1,(24-t)/3)':s=44100:d=24",'-ac','2',f('song.wav')]);
  await ff(['-f','lavfi','-i','sine=frequency=330:duration=6','-ac','2',f('other.wav')]);
  const imported=await edit('import',0,{sources:[f('red.mp4'),f('song.wav'),f('other.wav')]});
  assert.equal(imported.revision,1,JSON.stringify(imported).slice(0,300));
  const [,songAsset,other]=imported.assets;
  assert.equal(imported.plan.music,songAsset.id);

  const long=(await edit('music',1)).music;
  assert.equal(long.timeline,14);
  assert.equal(long.quietIntro,2);
  assert.equal(long.needsLoop,false);
  assert.deepEqual(long.now,{musicStart:0,musicFit:'loop',selected:true});
  assert.equal(long.suggest.musicStart,2);
  assert.ok(long.beat.bars>=4,JSON.stringify(long.beat));
  assert.equal((await edit('read')).revision,1,'报告不改时间线');

  // 时间线拉长到 28 秒，音乐不够长。
  const longer=await edit('patch',1,{changes:[{op:'copy',clip:1}]});
  assert.equal(longer.duration,28);
  const short=(await edit('music',2)).music;
  assert.equal(short.needsLoop,true);
  assert.equal(short.suggest.musicFit,'bars');
  assert.match(short.suggest.reason,/小节线上循环/);
  assert.ok(short.plan.joins.length>=1);
  const set=await edit('patch',2,{changes:[{op:'settings',musicStart:short.suggest.musicStart,musicFit:short.suggest.musicFit}]});
  assert.equal(set.revision,3,JSON.stringify(set).slice(0,300));
  const plan=(await edit('read')).plan;
  assert.equal(plan.musicStart,2);assert.equal(plan.musicFit,'bars');

  const out=await render(3,'preview');
  const info=await probe(path.join(p.path,out.file));
  assert.ok(Math.abs(info.duration-28)<.2,String(info.duration));
  assert.equal(out.music.fit,'bars');
  assert.equal(out.music.start,2);
  assert.deepEqual(out.music.joins,short.plan.joins,'导出用的接点与报告一致');
  // 片头就有音乐：入点已跳过 2 秒无声前奏。
  const {stderr}=await run('ffmpeg',['-hide_banner','-nostats','-t','1','-i',path.join(p.path,out.file),'-af','volumedetect','-f','null','-']);
  assert.ok(Number(stderr.match(/max_volume:\s*(-?[\d.]+)/)[1])>-40,stderr.slice(-200));

  assert.ok((await edit('patch',3,{changes:[{op:'settings',musicStart:23.5}]})).error,'入点不能贴着音乐结尾');
  assert.ok((await edit('patch',3,{changes:[{op:'settings',musicFit:'stretch'}]})).error);
  // 换曲后入点和方式回到默认；也可以先看另一首再决定。
  const candidate=(await edit('music',3,{id:other.id})).music;
  assert.equal(candidate.now.selected,false);
  assert.equal(candidate.needsLoop,true);
  const swapped=await edit('patch',3,{changes:[{op:'settings',music:other.id}]});
  assert.equal(swapped.revision,4);
  const after=(await edit('read')).plan;
  assert.equal(after.musicStart,undefined);assert.equal(after.musicFit,undefined);
  assert.equal((await edit('undo',4)).revision,5);
  assert.equal((await edit('read')).plan.musicFit,'bars','撤销后恢复');
});

test('绿幕抠像：先查可行性和对照图，再换上背景，原片不动',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {p,edit,render,f,ff}=await setup(t);
  await ff(['-f','lavfi','-i','color=c=0x1fb53a:s=320x180:d=2:r=30','-f','lavfi','-i','color=c=0xc83c32:s=80x100:d=2:r=30',
    '-filter_complex','[0:v][1:v]overlay=120:40','-an','-pix_fmt','yuv420p',f('green.mp4')]);
  await ff(['-f','lavfi','-i','testsrc=s=320x180:d=2:r=30','-an','-pix_fmt','yuv420p',f('plain.mp4')]);
  await ff(['-f','lavfi','-i','color=c=0x2040c0:s=200x200','-frames:v','1',f('sky.png')]);
  const imported=await edit('import',0,{sources:[f('green.mp4'),f('plain.mp4'),f('sky.png')]});
  const [green,plain,sky]=imported.assets;
  const before=fs.readFileSync(path.join(p.path,'剪辑','素材',green.id+'.mp4'));

  const found=(await edit('key',1,{clip:1})).key;
  assert.equal(found.usable,true,JSON.stringify(found));
  assert.equal(found.screen,'green');
  assert.ok(found.coverage>.7);
  assert.ok(fs.statSync(found.preview).size>500);
  const shape=await probe(found.preview);
  assert.equal(shape.video.width,960,'左右各 480');
  // 不在帧边界上取样时，对照图右半边也要有抠出来的主体，而不是只剩垫底色。
  const between=(await edit('key',1,{clip:1,at:1.01})).key;
  const dot=async(x,y)=>{
    const {stdout}=await run('ffmpeg',['-v','error','-i',between.preview,'-vf','crop=2:2:'+x+':'+y+',scale=1:1:flags=area,format=rgb24','-f','rawvideo','-']);
    return [stdout[0],stdout[1],stdout[2]];
  };
  const kept=await dot(720,135),pad=await dot(500,10);
  assert.ok(kept[0]>kept[1]+60&&kept[0]>kept[2]+60,'右半边主体还在 '+kept);
  assert.ok(pad[0]>pad[1]+60&&pad[2]>pad[1]+40,'幕布处是洋红垫底 '+pad);
  assert.deepEqual(Object.keys(found.suggest.fx.key).sort(),['blend','color','similarity']);
  const no=(await edit('key',1,{id:plain.id})).key;
  assert.equal(no.usable,false);
  assert.equal(no.preview,undefined,'不像幕布拍摄时不猜键色');
  assert.equal(no.suggest,undefined);
  assert.ok((await edit('key',1,{clip:1,id:green.id})).error);
  assert.ok((await edit('key',1,{id:green.id,background:green.id})).error,'背景不能是自己');

  const key=found.suggest.fx.key;
  assert.ok((await edit('patch',1,{changes:[{op:'set',clip:1,fx:{key}}]})).error,'要选背景');
  assert.ok((await edit('patch',1,{changes:[{op:'set',clip:1,fx:{key:{...key,background:sky.id,backdrop:'#000000'}}}]})).error);
  assert.ok((await edit('patch',1,{changes:[{op:'set',clip:1,fit:'blur',fx:{key:{...key,background:sky.id}}}]})).error);
  const applied=await edit('patch',1,{changes:[{op:'remove',clip:3},{op:'remove',clip:2},{op:'settings',ratio:'16:9'},{op:'set',clip:1,fx:{key:{...key,background:sky.id}}}]});
  assert.equal(applied.revision,2,JSON.stringify(applied).slice(0,300));
  const out=await render(2,'preview');
  const file=path.join(p.path,out.file);
  const corner=await pixel(file,1,0,0),centre=await pixel(file,1,3,4);
  assert.ok(corner[2]>corner[1]+60&&corner[2]>120,'幕布处换成了蓝色背景 '+corner);
  assert.ok(centre[0]>centre[1]+60&&centre[0]>120,'主体保留 '+centre);
  assert.deepEqual(fs.readFileSync(path.join(p.path,'剪辑','素材',green.id+'.mp4')),before,'原片不变');

  // 纯色背景，撤销后回到原画。
  const flat=await edit('patch',2,{changes:[{op:'set',clip:1,fx:{key:{...key,backdrop:'#f0f0f0'}}}]});
  assert.equal(flat.revision,3);
  const white=await pixel(path.join(p.path,(await render(3,'preview')).file),1,0,0);
  assert.ok(white.every(v=>v>200),'纯色背景 '+white);
  assert.equal((await edit('patch',3,{changes:[{op:'set',clip:1,fx:null}]})).revision,4);
  const raw=await pixel(path.join(p.path,(await render(4,'preview')).file),1,0,0);
  assert.ok(raw[1]>raw[0]+60&&raw[1]>raw[2]+60,'清除后还是绿幕 '+raw);
});

test('发布包：只收正式导出，带字幕、章节、说明和封面，并按规格核对',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {p,edit,render,f,ff}=await setup(t);
  await ff(['-f','lavfi','-i','testsrc2=s=320x180:d=4:r=30','-f','lavfi','-i','sine=frequency=220:duration=4','-shortest','-pix_fmt','yuv420p',f('clip.mp4')]);
  fs.writeFileSync(f('lines.srt'),'1\n00:00:00,500 --> 00:00:01,500\n末班车到站了\n\n2\n00:00:02,000 --> 00:00:03,200\n车票是明天的\n');
  const imported=await edit('import',0,{sources:[f('clip.mp4'),f('lines.srt')]});
  assert.equal(imported.revision,1,JSON.stringify(imported).slice(0,300));
  assert.match((await edit('bundle',1,{title:'末班车'})).error.message,/还没有正式导出/);
  const preview=await render(1,'preview');
  assert.match((await edit('bundle',1,{id:preview.id,title:'末班车'})).error.message,/只收正式导出/);
  const final=await render(1,'final');
  assert.ok((await edit('bundle',1,{title:''})).error);
  assert.ok((await edit('bundle',1,{title:'末班车',profile:'unknown'})).error);
  assert.ok((await edit('bundle',1,{title:'末班车',tags:['有 空格']})).error);
  assert.ok((await edit('bundle',1,{title:'末班车',upload:true})).error,'不接受未知字段');

  assert.equal((await edit('bundle',1,{title:'无效',delivery:{fps:0}})).error.code,'INVALID');
  const made=await edit('bundle',1,{title:'末班车: 预告/一',delivery:{width:1920,height:1080,fps:30,duration:4,maxSeconds:3,maxMB:10},description:'雨夜的终点站。',tags:['短剧','悬疑'],
    chapters:[{at:0,title:'到站'},{at:2,title:'车票'}],coverAt:1});
  const b=made.bundle;
  assert.ok(b,JSON.stringify(made).slice(0,400));
  assert.equal(b.dir,path.join('剪辑','发布包','末班车 预告 一-V1'));
  assert.deepEqual(b.files,['成片.mp4','字幕.srt','章节.txt','说明.txt','封面.png','发布信息.json']);
  assert.deepEqual(b.output,{id:final.id,revision:1,duration:final.duration,current:true});
  const dir=path.join(p.path,b.dir);
  assert.deepEqual(fs.readFileSync(path.join(dir,'成片.mp4')),fs.readFileSync(path.join(p.path,final.file)));
  assert.match(fs.readFileSync(path.join(dir,'字幕.srt'),'utf8'),/00:00:02,000 --> 00:00:03,200\n车票是明天的/);
  assert.equal(fs.readFileSync(path.join(dir,'章节.txt'),'utf8'),'0:00 到站\n0:02 车票\n');
  assert.equal(fs.readFileSync(path.join(dir,'说明.txt'),'utf8'),'末班车: 预告/一\n\n雨夜的终点站。\n\n0:00 到站\n0:02 车票\n\n#短剧 #悬疑\n');
  assert.equal((await probe(path.join(dir,'封面.png'))).video.width,1920,'封面按成片原尺寸');
  assert.match(b.notes.join(),/不足 3 条/);
  assert.equal(b.check.profile.id,'preview-internal');
  assert.ok(['pass','fail','unknown'].includes(b.check.verdict));
  assert.equal(b.check.failed.length,b.check.summary.failed+b.check.summary.unknown);
  const info=JSON.parse(fs.readFileSync(path.join(dir,'发布信息.json'),'utf8'));
  assert.deepEqual(b.check.delivery,{result:'fail',failed:['maxSeconds'],unmeasured:[]});
  assert.equal(b.check.deliveryChecks.find(c=>c.name==='maxBytes').actual,fs.statSync(path.join(dir,'成片.mp4')).size);
  assert.deepEqual(info.check.delivery,b.check.delivery);
  assert.equal(info.source.outputId,final.id);
  assert.equal(info.subtitles,2);
  assert.equal(info.source.width,1920);

  // 同名重做只换自己的文件；时间线改了以后旧版仍按它自己的剪辑记录出字幕。
  fs.writeFileSync(path.join(dir,'备注.txt'),'用户自己的');
  const cut=await edit('patch',1,{changes:[{op:'cut',start:0,end:1.8}]});
  assert.equal(cut.revision,2);
  const again=(await edit('bundle',2,{id:final.id,title:'末班车: 预告/一'})).bundle;
  assert.equal(again.output.current,false);
  assert.equal(again.subtitles,2);
  assert.deepEqual(again.files,['成片.mp4','字幕.srt','说明.txt','封面.png','发布信息.json']);
  assert.equal(fs.existsSync(path.join(dir,'章节.txt')),false);
  assert.equal(fs.readFileSync(path.join(dir,'备注.txt'),'utf8'),'用户自己的');
  assert.equal((await edit('read')).revision,2,'打包不改时间线');
});

test('各段色彩标记不同时，后期合成不丢后面的字幕、不跳配乐',async t=>{
  if(!locate().ffmpeg||!locate().ffprobe)return t.skip('需要 FFmpeg');
  const {p,edit,render,f,ff}=await setup(t);
  const tagged=(color,space,name)=>ff(['-f','lavfi','-i','color=c='+color+':s=160x90:d=5:r=30','-an','-pix_fmt','yuv420p',
    '-colorspace',space,'-color_primaries',space,'-color_trc',space==='bt709'?'bt709':'gamma28',f(name)]);
  await tagged('red','bt470bg','a.mp4');await tagged('blue','bt709','b.mp4');
  assert.notEqual((await probe(f('a.mp4'))).video.colorSpace??'a',(await probe(f('b.mp4'))).video.colorSpace??'b');
  // 配乐只在第 8 秒响一声，落在第二段里。
  await ff(['-f','lavfi','-i',"aevalsrc='0.8*sin(2*PI*880*t)*between(t,8,8.3)':s=44100:d=10",'-ac','2',f('beep.wav')]);
  const imported=await edit('import',0,{sources:[f('a.mp4'),f('b.mp4'),f('beep.wav')]});
  assert.equal(imported.duration,10,JSON.stringify(imported).slice(0,300));
  // 调色让画面进滤镜图，不依赖本机有没有字幕滤镜或浏览器。
  const graded=await edit('save',1,{plan:{grade:'natural_film',volume:1}});
  assert.equal(graded.revision,2,JSON.stringify(graded).slice(0,300));
  const file=path.join(p.path,(await render(2,'preview')).file);
  const peak=async(from,len)=>{
    const {stderr}=await run('ffmpeg',['-hide_banner','-nostats','-ss',String(from),'-t',String(len),'-i',file,'-af','volumedetect','-f','null','-']);
    return Number(stderr.match(/max_volume:\s*(-?[\d.]+)/)[1]);
  };
  const on=await peak(8.05,.2),early=await peak(7.2,.6);
  assert.ok(on>-20,'那一声还在第 8 秒 '+on);
  assert.ok(on-early>20,'没有被提前 '+on+' / '+early);
});
