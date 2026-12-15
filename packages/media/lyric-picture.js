import {panelFilters} from './lyric-panels.js';
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {run} from './tools.js';
import {findBin} from './song-analysis.js';
import {draftText,scanLyrics} from './lyric-auto.js';
const execute=promisify(execFile);
const round=t=>Math.round(t*1000)/1000;
const key=text=>text.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'').replace(/(?<=[a-z])0/g,'o');
const phonetic=text=>key(text).replace(/^(ooh|oo)$/,'u');

// Read the original crop and a high-contrast warm highlight mask. The mask
// helps separate animated lettering from menus. Never send frames off device.
async function readBand(file,a,scan,tmp,signal){
  const bin=process.env.OPENBACKLOT_TESSERACT||findBin(['tesseract']);
  if(!bin)return null;
  const available=(await execute(bin,['--list-langs'],{signal,timeout:8000})).stdout.split(/\s+/);
  const language=['eng','chi_sim','chi_tra'].filter(l=>available.includes(l)).join('+');
  if(!language)return null;
  const fps=Math.min(6,192/a.duration);
  const H=Math.round(270*a.height/a.width)*2,W=458,h=Math.min(H,Math.round(H*.105)*2,300);
  const y=Math.max(0,Math.min(H-h,Math.round((H*scan.center-h/2)/2)*2));
  if(H>2400||h<40)return null;
  const raw=path.join(tmp,'letters.rgb');
  await run('ffmpeg',['-v','error','-i',file,'-an','-vf','fps='+fps+',scale=540:'+H+',crop='+W+':'+h+':40:'+y,
    '-frames:v','192','-pix_fmt','rgb24','-f','rawvideo',raw],{signal,timeoutMs:120000});
  const images=[],rgb=Buffer.alloc(W*h*3),mask=Buffer.alloc(W*h);
  const fd=fs.openSync(raw,'r');
  try{
    for(let i=0;i<192&&fs.readSync(fd,rgb)===rgb.length;i++){
      signal.throwIfAborted();
      for(let j=0;j<mask.length;j++){
        const r=rgb[j*3],g=rgb[j*3+1],b=rgb[j*3+2];
        mask[j]=r>178&&g>132&&r-b>62&&g-b>42?0:255;
      }
      for(const [format,data] of [['P6',rgb],['P5',mask]]){
        const name='word'+images.length+'.pnm';
        fs.writeFileSync(path.join(tmp,name),Buffer.concat([Buffer.from(format+'\n'+W+' '+h+'\n255\n'),data]));
        images.push(name);
      }
    }
  }finally{fs.closeSync(fd);fs.rmSync(raw,{force:true})}
  if(!images.length)return null;
  fs.writeFileSync(path.join(tmp,'words.txt'),images.join('\n')+'\n');
  const {stdout}=await execute(bin,['words.txt','stdout','-l',language,'--psm','11','tsv'],
    {cwd:tmp,signal,timeout:150000,maxBuffer:16*1024*1024,env:{...process.env,OMP_THREAD_LIMIT:'1'}});
  const hits=[];
  for(const row of stdout.split('\n')){
    const f=row.split('\t'),x=(+f[6]+f[8]/2)/W;
    if(f[0]!=='5'||+f[10]<28||+f[9]<H*.026||x<.14||x>.86||!f[11])continue;
    const text=key(f[11]);
    if(text.length>32||!/[\p{L}]/u.test(text))continue;
    const frame=Math.floor((+f[1]-1)/2);
    hits.push({text,frame,time:round((frame+.5)/fps),x:round(x),confidence:Math.round(+f[10])});
  }
  return {fps,hits};
}

export async function pictureEvidence(file,a,words,tmp,signal,media){
  const scan=await scanLyrics(file,a,words,tmp,signal,media);
  if(scan.status!=='detected'||a.duration>96)return {scan};
  const kit='lyric-motion-v1-'+scan.center;
  let evidence=media.measurement(a.digest,kit);
  if(!evidence){
    try{evidence=await readBand(file,a,scan,tmp,signal)}
    catch{signal.throwIfAborted()}
    if(evidence)media.saveMeasurement(a.digest,kit,evidence);
  }
  return {scan,evidence};
}

// Only join adjacent syllables when their combined pronunciation is
// corroborated by the same written word in multiple independent frames.
export function reconcileDraft(data,evidence){
  if(!evidence)return data;
  const words=data.words.map(w=>({...w}));
  let corrections=0;
  for(let i=0;i<words.length;i++){
    for(let n=Math.min(5,words.length-i);n>=2;n--){
      const group=words.slice(i,i+n);
      if(group.some(w=>w.line!==group[0].line||w.source==='user'||!w.review))continue;
      const units=group.map(w=>phonetic(w.text)),label=units.join('');
      if(label.length<4||!units.every(u=>/^[a-z]+$/.test(u))||group.at(-1).end-group[0].start>2)continue;
      const matching=evidence.hits.filter(h=>h.text===label);
      if(new Set(matching.map(h=>h.frame)).size<3||!matching.some(h=>h.confidence>=60)||
         !matching.some(h=>Math.abs(h.time-group[0].start)<1.7))continue;
      if(group.map(w=>key(w.text)).join('')===label&&!group.slice(0,-1).some(w=>/\s$/.test(w.text)))continue;
      for(const [j,w] of group.entries()){
        w.heard=w.text;
        w.text=units[j].toUpperCase()+(j===n-1&&/\s$/.test(w.text)?' ':'');
        w.picture=label;
      }
      corrections++;i+=n-1;break;
    }
  }
  return {...data,words,text:draftText(words),corrections};
}

// Keep first appearances, not every frame for which a word is held.
function appearances({hits,fps},until){
  const runs=[];
  for(const h of hits){
    if((until&&h.time>=until)||h.confidence<30)continue;
    // A repeated word can enter to the right while its predecessor stays on screen.
    const prev=runs.findLast(r=>r.text===h.text&&Math.abs((r.x??.5)-(h.x??.5))<.16);
    if(prev&&h.time-prev.last<=Math.max(.51,1.6/fps)){
      prev.last=h.time;prev.confidence=Math.max(prev.confidence,h.confidence);
      prev.frames.add(h.frame);continue;
    }
    const r={...h,last:h.time,frames:new Set([h.frame])};
    runs.push(r);
  }
  return runs.filter(r=>r.frames.size>1||r.confidence>=65);
}

export function motionPlan(words,evidence,duration,until){
  if(!evidence||evidence.fps<2)return null;
  const labels=[];
  for(const [index,w] of words.entries()){
    let text='';
    for(let j=index;j<Math.min(words.length,index+5)&&words[j].line===w.line;j++){
      text+=key(words[j].text);
      if(text.length>=2||/\p{Script=Han}/u.test(text))labels.push({text,index,target:w.start});
    }
  }
  const candidates=[];
  for(const r of appearances(evidence,until)){
    const source=round(Math.max(0,r.time-.5/evidence.fps-.065));
    for(const l of labels){
      if(l.text!==r.text||Math.abs(l.target-source)>2.1||l.target>=duration-.15||source>=duration-.15)continue;
      candidates.push({...l,source,weight:1+Math.min(3,r.frames.size)*.15+r.confidence*.004});
    }
  }
  // Maximum-weight ordered matches avoid swapping repeated choruses.
  if(candidates.length>1200)return null;
  let best;
  for(const [i,c] of candidates.entries()){
    c.score=c.weight-.18*Math.abs(c.target-c.source);
    for(let j=0;j<i;j++){
      const p=candidates[j],dx=c.source-p.source,dy=c.target-p.target;
      const afterRest=words[c.index-1]&&c.target-words[c.index-1].end>=.7;
      if(dx<.16||dy<.14||dy/dx<.32||dy/dx>(afterRest?3:2.5))continue;
      const score=p.score+c.weight-.3*Math.abs(Math.log(dy/dx));
      if(score>c.score){c.score=score;c.prev=p}
    }
    if(!best||c.score>best.score)best=c;
  }
  const anchors=[];
  for(let a=best;a;a=a.prev)anchors.unshift({index:a.index,source:a.source,target:a.target});
  if(anchors.length<4||new Set(anchors.map(a=>key(words[a.index].text))).size<3||
    anchors.at(-1).target-anchors[0].target<duration*.38)return null;
  const first=anchors[0],last=anchors.at(-1);
  const lead=round(Math.max(0,first.target-first.source));
  const points=[...anchors];
  // A long instrumental break can end in two closely spaced syllables.
  // Insert a boundary inside the masked interval so we can return to
  // normal playback speed for the next visible entrance.
  for(let i=anchors.length-1;i>=1;i--){
    const l=anchors[i-1],r=anchors[i];
    if(r.index===0||words[r.index].start-words[r.index-1].end<.7)continue;
    const x=r.source-l.source,y=r.target-l.target;
    if(x>.4&&y>.4&&(y-.15)/(x-.15)<2.95&&(y-.15)/(x-.15)>.3)
      points.splice(i,0,{source:round(r.source-.15),target:round(r.target-.15)});
  }
  if(first.source>.01)points.unshift({source:0,target:lead});
  if(until&&until>last.source+.15&&until>last.target+.15&&until<duration-.2){
    const target=Math.max(until,Math.min(duration-.25,words.at(-1).end));
    points.push({source:until,target});
  }
  points.push({source:duration,target:duration});
  for(let i=1;i<points.length;i++){
    const rate=(points[i].target-points[i-1].target)/(points[i].source-points[i-1].source);
    if(rate<.22||rate>3)return null;
  }
  return {anchors,points,lead};
}

// Piecewise linear source-to-presentation mapping. FFmpeg samples one
// continuous stream, keeping the audio packets on their original clock.
export function clockExpression(points){
  let lastRate=0,expr=String(points[0].target);
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i],rate=(b.target-a.target)/(b.source-a.source);
    expr+='+('+Number((rate-lastRate).toFixed(8))+')*max(0,T-'+a.source+')';
    lastRate=rate;
  }
  return '('+expr+')/TB';
}

export async function renderOriginal({file,output,job,plan,scan,words,width,height,duration,copyAudio}){
  job.step='按人声重排原片动效，保留原声';
  const gaps=[];
  if(words[0].start>.03)gaps.push([0,words[0].start]);
  for(let i=1;i<words.length;i++){
    const start=words[i-1].end,end=words[i].start;
    if(end-start>=.7)gaps.push([start,end]);
  }
  const {signal}=job.controller;
  const time=clockExpression(plan.points);
  const filters=["[0:v]settb=AVTB,setpts=PTS-STARTPTS,setpts='"+time+"',fps=30:start_time=0,tpad=stop_mode=clone:stop_duration=1[warped]"];
  const args=['-v','error','-i',file];
  let source='warped';
  if(gaps.length){
    const enabled=gaps.map(([a,b])=>'gte(t,'+a+')*lt(t,'+b+')').join('+');
    // Take the other panel from a different moment in the same clip.
    args.push('-i',file,'-stream_loop','-1','-ss',String(Math.min(5.5,duration*.33)),'-i',file);
    filters.push('[1:v]setpts=PTS-STARTPTS,fps=30[front]','[2:v]setpts=PTS-STARTPTS,fps=30[back]',
      ...panelFilters({width,height,scan,upper:'front',lower:'back',audio:'0:a:0',output:'instrumental',dual:true}),
      "[warped][instrumental]overlay=enable='"+enabled+"'[combined]");
    source='combined';
  }
  filters.push('['+source+']scale='+width+':'+height+',setsar=1[v]');
  await run('ffmpeg',[...args,'-filter_complex',filters.join(';'),'-map','[v]','-map','0:a:0',
    '-t',String(duration),'-c:v','libx264','-preset','veryfast','-crf','18','-pix_fmt','yuv420p',
    '-c:a',...(copyAudio?['copy']:['aac','-b:a','192k']),'-movflags','+faststart',output],{signal});
}
