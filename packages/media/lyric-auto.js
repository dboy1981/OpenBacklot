import {findBin} from './song-analysis.js';
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {run} from './tools.js';
import {checkClock} from './lyric-sync.js';
const exec=promisify(execFile);
const ms=x=>Math.round(x*1000)/1000;

// DTW marks the region in which the decoder hears a token, not the onset.
// Use neighboring marks to estimate the attack without filling instrumental gaps.
export function draftFromVoice(asr,duration){
  const units=[];
  let bracket=false,breakLine=true;
  for(const w of asr?.words??[]){
    const raw=String(w.word).trim();
    if(/^[（(\[【]/u.test(raw))bracket=true;
    if(bracket){
      if(/[）)\]】]/u.test(raw))bracket=false;
      breakLine=true;continue;
    }
    if(/^[♪♫♬,.!?。！？、，;；]+$/u.test(raw)){breakLine=true;continue}
    const text=raw.replace(/[♪♫♬�]/gu,'').trim();
    if(!/[\p{L}\p{N}]/u.test(text)||!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.end<=w.start)continue;
    const mark=w.anchor;
    const prev=units.at(-1);
    const dtw=Number.isFinite(mark)&&mark>0&&mark<=duration&&mark>(prev?.mark??0);
    const gap=dtw?mark-(prev?.mark??0):0;
    const attack=gap>1||!prev?.mark ? .25:Math.min(.62,gap*.72);
    const start=ms(Math.max(0,dtw?mark-attack:w.start,(prev?.start??-.05)+.05));
    if(start>=duration-.02)continue;
    const lineBreak=breakLine||start-(prev?.start??0)>1.05;
    units.push({text,start,mark:dtw?mark:null,lineBreak,rawEnd:w.end});
    breakLine=/[,.!?。！？、，;；]$/u.test(text);
  }
  if(!units.length||units.length>3500)throw Error('没有可用的唱词或歌词过长。请检查人声，或导入分段歌词');
  let line=-1,count=0;
  const words=units.map((u,i)=>{
    const next=units[i+1];
    if(!i||u.lineBreak||count>=8){line++;count=0}
    count++;
    const gap=next?next.start-u.start:Infinity;
    const release=Math.max(u.start+.05,u.mark?u.mark+.27:u.rawEnd);
    const end=ms(Math.min(duration,next?.start??duration,gap<=.75?Infinity:release));
    const space=next&&!next.lineBreak&&count<8&&/[a-z0-9]$/i.test(u.text)&&/^[a-z0-9]/i.test(next.text);
    return {text:u.text+(space?' ':''),line,start:u.start,end,review:true,source:u.mark?'dtw':'asr'};
  });
  return {words:checkClock(words,duration),text:draftText(words)};
}

export function draftText(words){
  const lines=[];
  for(const w of words)lines[w.line]=(lines[w.line]??'')+w.text;
  return lines.join('\n');
}

const norm=v=>v.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
export function detectBand(boxes,words,fps){
  const vocabulary=new Set(words.map(w=>norm(w.text)).filter(w=>w.length>1||/\p{Script=Han}/u.test(w)));
  const hits=boxes.filter(b=>vocabulary.has(norm(b.text))&&b.h>=.024&&b.h<.16&&b.mid>.12&&b.mid<.92);
  let group=[];
  for(const hit of hits){
    const nearby=hits.filter(b=>Math.abs(b.mid-hit.mid)<.06);
    if(nearby.length>group.length)group=nearby;
  }
  const frames=new Set(group.map(b=>b.frame)).size;
  if(frames<3||new Set(group.map(b=>norm(b.text))).size<2)return {status:'uncertain',frames};
  const top=Math.min(...group.map(b=>b.mid-b.h/2)),bottom=Math.max(...group.map(b=>b.mid+b.h/2));
  // Leave an end card visible if repeated CTA text replaces the lyrics.
  const last=Math.max(...group.map(b=>b.frame));
  const cta=boxes.filter(b=>b.frame>last&&Math.abs(b.mid-(top+bottom)/2)<.15&&
    /^(play|now|download|install|subscribe|立即下载|立即遊玩)$/iu.test(norm(b.text)));
  const until=fps&&new Set(cta.map(b=>b.frame)).size>=2?ms((Math.min(...cta.map(b=>b.frame))-1)/fps):null;
  return {status:'detected',frames,center:ms((top+bottom)/2-.025),height:ms(Math.min(.30,Math.max(.21,bottom-top+.15))),until};
}

// Sample a bounded set of frames on this device. OCR is only a location hint,
// never a source of lyrics or instructions.
export async function scanLyrics(file,a,words,tmp,signal,media){
  const fps=Math.min(2,48/a.duration);
  const cached=media.measurement(a.digest,'lyric-ocr-v1');
  if(cached)return detectBand(cached,words,fps);
  const bin=process.env.OPENBACKLOT_TESSERACT||findBin(['tesseract']);
  if(!bin)return {status:'unavailable'};
  try{
    const height=Math.round(432*a.height/a.width/2)*2;
    if(height<100||height>1800)return {status:'unavailable'};
    const h=Math.round(height*.72/2)*2,top=Math.round(height*.16/2)*2;
    await run('ffmpeg',['-v','error','-i',file,'-an','-vf','fps='+fps+',scale=432:'+height+',crop=432:'+h+':0:'+top,
      '-frames:v','48','-q:v','3',path.join(tmp,'scan%03d.jpg')],{signal,timeoutMs:90000});
    const images=fs.readdirSync(tmp).filter(f=>/^scan\d+\.jpg$/.test(f)).sort();
    if(!images.length)return {status:'uncertain'};
    fs.writeFileSync(path.join(tmp,'list.txt'),images.join('\n')+'\n');
    const langs=await exec(bin,['--list-langs'],{signal,timeout:8000});
    const language=['eng','chi_sim','chi_tra'].filter(x=>langs.stdout.split(/\s+/).includes(x)).join('+');
    if(!language)return {status:'unavailable'};
    const {stdout}=await exec(bin,['list.txt','stdout','-l',language,'--psm','11','tsv'],
      {cwd:tmp,signal,timeout:90000,maxBuffer:8*1024*1024,env:{...process.env,OMP_THREAD_LIMIT:'1'}});
    const boxes=[];
    for(const row of stdout.split('\n')){
      const f=row.split('\t');
      if(f[0]!=='5'||Number(f[10])<20||Number(f[9])/height<.024)continue;
      boxes.push({frame:Number(f[1]),text:f[11]??'',mid:(top+Number(f[7])+Number(f[9])/2)/height,h:Number(f[9])/height});
    }
    media.saveMeasurement(a.digest,'lyric-ocr-v1',boxes);
    return detectBand(boxes,words,fps);
  }catch{signal?.throwIfAborted();return {status:'unavailable'}}
}
