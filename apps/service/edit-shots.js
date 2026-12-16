import {ProjectError} from '../../packages/project/index.js';
import {shotIndex,referenceFrame,similarity,refineVisualMatch} from '../../packages/media/shot-index.js';
import {sourceStamp,measureSource} from './video-tools.js';

const check=(ok,msg)=>{if(!ok)throw new ProjectError('INVALID',msg)};
const ms=t=>Math.round(t*1000)/1000;
const schema='edit-shots-v3';

// Reuse a full scan for any subrange, never the reverse.
export async function sceneCuts(p,a,file,start,end){
  const kit=start===0&&end===a.duration?schema:schema+'-'+start+'-'+end;
  if(kit!==schema){
    const full=p.media.measurement(a.digest,schema);
    if(full?.stamp===sourceStamp(file))return {report:full.report,cached:true};
  }
  return measureSource(p,a,file,kit,()=>shotIndex(file,start,end));
}

export function nearestSample(samples,start,end){
  const middle=(start+end)/2;
  let lo=0,hi=samples.length;
  while(lo<hi){
    const mid=(lo+hi)>>1;
    if(samples[mid].time<middle)lo=mid+1;
    else hi=mid;
  }
  return [samples[lo-1],samples[lo]].filter(s=>s&&s.time>=start&&s.time<end)
    .sort((a,b)=>Math.abs(a.time-middle)-Math.abs(b.time-middle))[0]?.time;
}

// A query never labels, edits, or submits a clip. Pages cover disjoint
// source intervals. Scan at most 180s across at most 8 files per page,
// then compare nearby frames for only the top few candidates.
export async function similarShots(p,s,spec,file){
  const {id,at=0,count=3,offset=0}=spec;
  const ref=s.assets.find(a=>a.id===id&&['video','image'].includes(a.kind));
  check(ref&&Number.isFinite(at)&&at>=0&&at<ref.duration&&(ref.kind==='video'||at===0),'请选择本作品内的参考图片或视频时间点');
  check(Number.isInteger(offset)&&offset>=0&&Number.isInteger(count)&&count>=1&&count<=5,'请使用有效页码，每次可取 1–5 个相似镜头');
  const rows=[];
  let cursor=0;
  for(const a of s.assets)if(a.kind==='video'&&a.id!==id){
    const blocks=Math.ceil(a.duration/180);
    for(let i=Math.max(0,offset-cursor);i<blocks&&rows.length<9;i++)
      rows.push({a,start:i*180,end:Math.min(a.duration,(i+1)*180)});
    cursor+=blocks;
    if(rows.length===9)break;
  }
  check(offset===0||rows.length,'查询页已过期，请从头查找');
  const refPath=file(id);
  const {report:query}=await measureSource(p,ref,refPath,schema+'-ref-'+ms(at),()=>referenceFrame(refPath,at,ref.duration,ref.kind==='image'));
  if(!similarity(query.signature,query.signature))
    return {similar:true,at:query.time,hits:[],reason:'参考画面缺少可区分的明暗结构，请换一帧'};
  let span=0,scanned=0,cached=0;
  const hits=[];
  for(const {a,start,end} of rows){
    if(scanned===8||span+end-start>180.001)break;
    const scan=await sceneCuts(p,a,file(a.id),start,end);
    const {samples,cuts}=scan.report;
    scanned++;
    if(scan.cached)cached++;
    span+=end-start;
    let shot=0,best;
    for(const sample of samples){
      if(sample.time<start||sample.time>=end)continue;
      while(shot+1<cuts.length&&sample.time>=cuts[shot+1]){
        if(best)hits.push(best);
        best=null;shot++;
      }
      const score=similarity(query.signature,sample.signature);
      if(score<.62||best&&score<=best.score)continue;
      const from=Math.max(start,cuts[shot]),to=Math.min(end,cuts[shot+1]??end);
      best={id:a.id,name:a.name,start:from,end:to,at:sample.time,score};
    }
    if(best)hits.push(best);
  }
  const rank=(a,b)=>b.score-a.score||a.at-b.at;
  const matches=[];
  for(const hit of hits.sort(rank).slice(0,count+2)){
    if(hit.score<.995){
      const a=s.assets.find(a=>a.id===hit.id),path=file(hit.id);
      const key=[schema,'match',ref.digest,query.time,hit.start,hit.end,hit.at].join('-');
      const {report}=await measureSource(p,a,path,key,()=>refineVisualMatch(path,query.signature,hit));
      Object.assign(hit,report);
    }
    if(hit.score>=.73)matches.push(hit);
  }
  return {similar:true,at:query.time,scanned,cached,...(scanned<rows.length&&{nextOffset:offset+scanned}),
    hits:matches.sort(rank).slice(0,count).map(h=>({...h,score:ms(h.score),source:{assetId:h.id,at:h.at},available:ms(h.end-h.at)}))};
}
