// Narration lives on the edit clock. It does not replace background music,
// imported dialogue, the active subtitle file or previously exported versions.
import fs from 'node:fs';
import path from 'node:path';
import {ProjectError} from '../../packages/project/index.js';
import {parseSrtCues} from '../../packages/media/compose.js';
import {renderNarration} from '../../packages/media/narration.js';
import {toSrt} from './edit-sound.js';

const need=(ok,msg)=>{if(!ok)throw new ProjectError('INVALID',msg)};
const round=x=>Math.round(x*1000)/1000;
const range=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
function settings({volume=1,duckDb=8,enabled=true}){
  need(range(volume,0,2)&&range(duckDb,0,24)&&typeof enabled==='boolean','旁白音量须为 0–2，避让须为 0–24 dB，启用标记须为布尔值');
  return {volume,duckDb,enabled};
}

function validateCues(list,duration){
  need(Array.isArray(list)&&list.length&&list.length<=120,'请提供 1–120 句旁白');
  let prev=0,total=0;
  return list.map((q,i)=>{
    const label='第 '+(i+1)+' 句旁白';
    need(q&&typeof q.text==='string'&&q.text.trim()&&q.text.length<=500&&!/[\0\r\n]/.test(q.text),label+'须为 1–500 字的单行文字');
    total+=q.text.length;
    need(total<=12000,'单次旁白文案最多 12000 字');
    need(range(q.start,0,duration)&&range(q.end,0,duration)&&q.start>=prev&&round(q.end)-round(q.start)>=.0399,
      label+'时间窗无效，请按顺序排列，不重叠、不超出成片');
    prev=q.end;
    return {start:round(q.start),end:round(q.end),text:q.text.trim()};
  });
}

export function normalizeNarration(n,assets){
  if(n==null)return null;
  const audio=assets.find(a=>a.id===n.assetId&&a.kind==='audio');
  need(audio&&assets.some(a=>a.id===n.subtitleId&&a.kind==='subtitle'),'找不到本作品的旁白音频或字幕');
  const cues=validateCues(n.cues,audio.duration+.002);
  return {assetId:audio.id,subtitleId:n.subtitleId,...settings(n),cues,
    engine:String(n.engine??'imported').slice(0,40),...(n.voice!=null&&{voice:String(n.voice).slice(0,120)})};
}

export function narrationBrief(n,duration){
  if(!n)return {};
  const {assetId,subtitleId,volume,duckDb,enabled,engine}=n;
  return {narration:{assetId,subtitleId,volume,duckDb,enabled,engine,count:n.cues.length,
    ...(n.cues.at(-1).end>duration+.002&&{overrun:true})}};
}

// Proportional windows give short punctuation-delimited sentences breathing room.
// Explicit cues are left alone, including any intentional holes for sound effects.
export function splitNarration(text,duration){
  need(typeof text==='string'&&text.trim()&&text.length<=12000,'请提供 1–12000 字的文案');
  const lines=text.trim().split(/\r?\n|(?<=[。！？!?；;])\s*|(?<=\.)\s+/u).map(x=>x.trim()).filter(Boolean);
  need(lines.length>0&&lines.length<=120,'文案请分为 1–120 句');
  const weights=lines.map(x=>Math.max(2,Array.from(x.replace(/\s/g,'')).length));
  const total=weights.reduce((a,b)=>a+b,0);
  let pos=0;
  return lines.map((text,i)=>{
    const start=round(duration*pos/total);
    pos+=weights[i];
    return {start,end:round(duration*pos/total),text};
  });
}

export function prepareNarration(spec,s,duration,file,{routeVoice=null}={}){
  need(duration>0&&duration<=3600,'请先添加画面，单次旁白支持最长 60 分钟');
  need(['text','cues','subtitleId'].filter(k=>spec[k]!=null).length===1,'请选择文案、定时旁白或一个字幕文件');
  const {voice,engine='auto',speed=1,maxSpeed=1.25}=spec;
  need(['auto','system','kokoro','edge-tts','macos-say','windows-sapi'].includes(engine),'请选择受支持的配音引擎');
  need(voice==null||typeof voice==='string'&&voice.length<=100&&!/[\x00-\x1f/\\]/.test(voice),'请用本机音色名或编号');
  need(range(speed,.5,2)&&range(maxSpeed,1,2)&&speed<=maxSpeed,'旁白语速须为 0.5–2 倍，最大语速须为 1–2 倍且不小于初始语速');
  let lines=spec.cues;
  if(spec.text!=null)lines=splitNarration(spec.text,duration);
  if(spec.subtitleId!=null){
    need(s.assets.some(a=>a.kind==='subtitle'&&a.id===spec.subtitleId),'请选择本作品中已导入的 SRT 字幕');
    lines=parseSrtCues(fs.readFileSync(file(spec.subtitleId),'utf8')).map(q=>({...q,text:q.text.replace(/\s*\r?\n\s*/g,' ')}));
  }
  const cues=validateCues(lines,duration).map((q,i)=>{
    const {assetId,speed:rate}=lines[i];
    need(!Object.hasOwn(lines[i],'path'),'外部录音须先导入，再使用 assetId');
    if(assetId!=null){
      need(s.assets.some(a=>a.kind==='audio'&&a.id===assetId),'第 '+(i+1)+' 句须引用本作品内的录音');
      need(assetId!==s.plan.music||s.plan.volume===0,'这份录音正在作为配乐循环播放，请先更换或关闭配乐。录音可使用 libraryOnly 单独入库');
      q.path=file(assetId);
    }
    if(rate!=null){
      need(range(rate,.5,maxSpeed),'第 '+(i+1)+' 句语速无效');
      q.speed=rate;
    }
    return q;
  });
  return {cues,duration,voice:voice||undefined,engine,routeVoice,speed,maxSpeed,settings:settings(spec)};
}

export function changeNarration(spec,plan){
  const n=plan.narration;
  need(n,'当前时间线没有旁白');
  need(['set','remove'].includes(spec.action),'请使用 generate、set 或 remove');
  if(spec.action==='remove'){
    const {narration,...rest}=plan;
    return rest;
  }
  return {...plan,narration:{...n,...settings({...n,...spec})}};
}

export async function createNarration({request,tmp,signal,store,save}){
  const {settings:mix,...options}=request;
  const output=path.join(tmp,'voice.wav');
  const result=await renderNarration({...options,output,signal});
  signal.throwIfAborted();
  const cues=validateCues(result.cues,request.duration+.002);
  fs.writeFileSync(path.join(tmp,'voice.srt'),toSrt(cues),{flag:'wx'});
  const audio=await store(output,'旁白.wav');
  const sub=await store(path.join(tmp,'voice.srt'),'旁白.srt');
  signal.throwIfAborted();
  save({assetId:audio.id,subtitleId:sub.id,engine:result.engine,voice:result.voice,cues,...mix});
}
