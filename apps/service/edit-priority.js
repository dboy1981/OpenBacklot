// Choose what to show next, never what to remove. Only an answered sheet
// contributes to visual coverage. Low-resolution motion is not an action label.
import {run} from '../../packages/media/tools.js';
import {storyCoverage} from './edit-story.js';
import {clipTimes} from './edit-timeline.js';
import {visualSegments} from './edit-picture.js';
import {measureSource} from './video-tools.js';
import {mappedCues} from './edit-sound.js';
import {isQuestion} from './edit-beats.js';

const ms=n=>Math.round(n*1000)/1000;
const size=64*36,rate=8,limit=6;

// Spread the probe budget across the remaining source, including both ends.
// Keep ranges disjoint even if the timeline repeats or trims a clip.
export function probeWindows(p,s,a,questions=[]){
  const spans=[];
  let total=0;
  storyCoverage(p,s,(id,start,end,parts)=>{
    if(id===a.id){spans.push({start,end,parts,offset:total});total+=parts}
  });
  const count=Math.min(limit,total);
  const indices=Array.from({length:count},(_,i)=>count===1?0:Math.round(i*(total-1)/(count-1)));
  // Reserve an interior slot for the first unreviewed question, even on long takes.
  if(total>limit)for(const q of questions){
    const span=spans.find(v=>v.start<q.end&&v.end>q.start);
    if(!span)continue;
    const center=(Math.max(span.start,q.start)+Math.min(span.end,q.end))/2;
    const index=span.offset+Math.floor((center-span.start)*span.parts/(span.end-span.start));
    if(!indices.includes(index)){
      const nearest=indices.slice(1,-1).sort((a,b)=>Math.abs(a-index)-Math.abs(b-index))[0];
      indices[indices.indexOf(nearest)]=index;
    }
    break;
  }
  return indices.map(index=>{
    const span=spans.findLast(v=>v.offset<=index);
    const at=j=>ms(span.start+(span.end-span.start)*(index-span.offset+j)/span.parts);
    return {id:a.id,name:a.name,start:at(0),end:at(1)};
  });
}

async function measure(p,a,file,{start,end}){
  const kit='edit-priority-v2-'+start+'-'+end;
  const {report}=await measureSource(p,a,file,kit,()=>sampleMotion(file,start,end));
  return report;
}
async function sampleMotion(file,start,end){
  const {stdout}=await run('ffmpeg',['-v','error','-ss',String(start),'-t',String(ms(end-start)),
    '-i',file,'-map','0:v:0','-an','-vf','fps='+rate+',scale=64:36,format=gray',
    '-frames:v','96','-f','rawvideo','pipe:1']);
  const n=Math.floor(stdout.length/size);
  let dark=0,peak=0,at=0,moving=0;
  for(let i=0;i<n;i++){
    let bright=0,delta=0;
    for(let j=i*size;j<(i+1)*size;j++){
      if(stdout[j]>22)bright++;
      if(i)delta+=Math.max(0,Math.abs(stdout[j]-stdout[j-size])-5);
    }
    if(bright<size*.01)dark++;
    const change=delta/size;
    if(change>.3)moving++;
    // A flash back to black should not displace the visible frame.
    if(change>peak&&bright>=size*.01){peak=change;at=i}
  }
  return {dark:n>0&&dark===n,moving,peak:ms(peak),
    focus:peak>.3?ms(start+(at+.5)/rate):null};
}

// Align a question and its response to source time after trims or speed changes.
function questionRanges(base,raw,id){
  const cues=mappedCues(base,raw).filter(q=>isQuestion(q.text));
  if(!cues.length)return [];
  const ranges=[];
  for(const t of clipTimes(base.clips))for(const v of visualSegments(base.clips[t.clip-1],t)){
    const c=v.source;
    if(c.id!==id)continue;
    for(const q of cues){
      const from=Math.max(v.from,q.end-.2),to=Math.min(v.to,q.end+1);
      if(from<to)ranges.push({start:c.start+(from-v.from)*c.speed,end:c.start+(to-v.from)*c.speed});
    }
  }
  return ranges;
}

export async function prioritize(p,s,a,file,base,raw,next){
  if(a.kind!=='video'||a.duration<=12)return {window:next};
  const questions=questionRanges(base,raw,a.id);
  const windows=probeWindows(p,s,a,questions);
  if(!windows.length)return {window:next};
  const rows=[];
  for(const window of windows){
    const m=await measure(p,a,file,window);
    const q=questions.find(q=>q.start<window.end&&q.end>window.start);
    const score=(q?100:0)+(m.dark?-30:0)+(m.peak>.3?10:0)+Math.min(8,m.moving);
    rows.push({window,m,q,score});
  }
  const {window,m,q}=rows.sort((a,b)=>b.score-a.score)[0];
  const focus=q?ms((Math.max(window.start,q.start)+Math.min(window.end,q.end))/2):m.focus;
  const reason=q?'优先核对问句结尾和反应':m.peak>.3?'优先核对画面变化':
    m.dark?'抽样画面偏暗，保留首尾供核对':'按原片顺序核对画面';
  return {window,focus,priority:{compared:rows.length,reason}};
}

// Keep both boundaries of every identical run so movement is never inferred
// across the omitted interval. Also retain the focused frame for timed speech.
export function compactFrames(frames,focus){
  const anchor=Number.isFinite(focus)?frames.findIndex(f=>f.time>=focus): -1;
  return frames.filter((f,i)=>i===anchor||frames[i-1]?.sha!==f.sha||frames[i+1]?.sha!==f.sha);
}
