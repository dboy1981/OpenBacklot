// Trim every clip to the same cap, keeping shorter clips intact. All
// measurements and cue boundaries are converted to playback seconds first.
import {ProjectError} from '../../packages/project/index.js';
import {clipTimes} from './edit-timeline.js';
import {visualSegments} from './edit-picture.js';
import {sceneCuts} from './edit-shots.js';

const ms=t=>Math.round(t*1000)/1000;
const sorted=(a,b)=>a-b;
function lower(times,t){
  let lo=0,hi=times.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(times[mid]<t)lo=mid+1;
    else hi=mid;
  }
  return lo;
}

// Integral over sorted, disjoint intervals. Evaluating each candidate
// against the complete list of freezes or cuts made dense footage quadratic.
function coverage(ranges){
  const ends=[],area=[0];
  for(const [a,b] of ranges){
    ends.push(b);
    area.push(area.at(-1)+b-a);
  }
  return t=>{
    const k=lower(ends,t);
    return area[k]+(k<ends.length?Math.max(0,t-ranges[k][0]):0);
  };
}

export function trimStart(duration,length,{black,freeze,cuts},speech){
  const max=duration-length,center=max/2;
  const points=new Set([center,0,max]);
  const edge=t=>{
    if(t>0&&t<max)points.add(t);
    if(t>length&&t<duration)points.add(t-length);
  };
  for(const t of cuts)edge(t);
  for(const [a,b] of [...black,...freeze]){edge(a);edge(b)}
  for(const [a,b] of speech){edge(a);edge(b)}
  const dark=coverage(black),still=coverage(freeze);
  const starts=speech.map(r=>r[0]).sort(sorted),ends=speech.map(r=>r[1]).sort(sorted);
  const split=t=>lower(starts,t-.0005)-lower(ends,t+.0005);
  let best,partial=Infinity,cost=Infinity;
  for(const t of points){
    const to=t+length;
    const broken=(t>.0005?split(t):0)+(to<duration-.0005?split(to):0);
    if(broken>partial)continue;
    const changes=length>.1?lower(cuts,to-.05)-lower(cuts,t+.05):0;
    const loss=3*(dark(to)-dark(t))+still(to)-still(t)+changes*.15+
      .01*Math.abs(t-center)/Math.max(1,duration);
    if(broken<partial||loss<cost-1e-8){best=t;partial=broken;cost=loss}
  }
  return best;
}

async function visibleMetrics(clip,t,read){
  const metrics={cuts:[],black:[],freeze:[]};
  for(const {from,source} of visualSegments(clip,t)){
    const scan=await read(source.id);
    if(!scan)continue;
    const local=x=>from-t.from+(x-source.start)/source.speed;
    if(from>t.from)metrics.cuts.push(from-t.from);
    for(const cut of scan.cuts)if(cut>source.start&&cut<source.end)metrics.cuts.push(local(cut));
    for(const name of ['black','freeze'])for(const [a,b] of scan[name]){
      const start=Math.max(a,source.start),end=Math.min(b,source.end);
      if(start<end)metrics[name].push([local(start),local(end)]);
    }
  }
  return metrics;
}

export async function roughCut(p,s,target,cues,file){
  const {clips,subtitleMode}=s.plan;
  const lengths=clips.map(c=>(c.end-c.start)/c.speed);
  if(!clips.length||!Number.isFinite(target)||target<.1||target>ms(lengths.reduce((a,b)=>a+b,0)))
    throw new ProjectError('INVALID','目标时长应在 0.1 秒与当前时长之间');
  let remaining=target,cap=0;
  for(const [i,len] of [...lengths].sort(sorted).entries()){
    cap=remaining/(lengths.length-i);
    if(len>=cap)break;
    remaining-=len;
  }
  if(cap<.1)throw new ProjectError('INVALID','目标太短，请先移除部分片段');
  const cache=new Map(),out=[];
  async function read(id){
    const a=s.assets.find(x=>x.id===id);
    if(a.kind!=='video')return null;
    if(!cache.has(id))cache.set(id,(await sceneCuts(p,a,file(id),0,a.duration)).report);
    return cache.get(id);
  }
  // Carry rounding into the next trim instead of losing up to 1 ms per clip.
  let residual=0;
  for(const [i,t] of clipTimes(clips).entries()){
    const c=clips[i],duration=lengths[i];
    if(duration<=cap){out.push(c);continue}
    const len=Math.min(duration,cap+residual);
    const speech=subtitleMode==='follow'?cues.filter(q=>q.start<t.to&&q.end>t.from)
      .map(q=>[q.start-t.from,q.end-t.from]):[];
    const metrics=await visibleMetrics(c,t,read);
    const at=s.assets.find(a=>a.id===c.id).kind==='image'?0:trimStart(duration,len,metrics,speech);
    const start=Math.max(c.start,ms(c.start+at*c.speed)),end=Math.min(c.end,ms(start+len*c.speed));
    residual+=cap-(end-start)/c.speed;
    out.push({...c,start,end});
  }
  return {...s.plan,clips:out};
}
