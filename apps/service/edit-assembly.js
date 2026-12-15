// Source-library edits are independent of the current timeline, including
// footage removed from it. Never infer an action from a shot change alone.
import {createHash} from 'node:crypto';
import {ProjectError} from '../../packages/project/index.js';
import {run} from '../../packages/media/tools.js';
import {readIndex} from './edit-vision.js';
import {compileFootageQuery,matchFootage} from '../../packages/production/footage-query.js';

const need=(ok,msg,code='INVALID')=>{if(!ok)throw new ProjectError(code,msg)};
const ms=n=>Math.round(n*1000)/1000;
const norm=v=>v.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu,'');
function page(spec){
  const {offset=0,count=12}=spec;
  need(Number.isInteger(offset)&&offset>=0&&Number.isInteger(count)&&count>0&&count<=50,'请指定有效分页范围');
  return {offset,count};
}

// Only decode the missing window for advice. Reuse a full source scan when available.
async function sceneCuts(p,a,file,start,end){
  const full='edit-scenes-v1';
  const kit=start===0&&end===a.duration?full:full+'-'+start+'-'+end;
  const saved=p.media.measurement(a.digest,full)??(kit!==full&&p.media.measurement(a.digest,kit));
  if(saved)return {report:saved,cached:true};
  const range=kit===full?[]:['-ss',String(start),'-t',String(ms(end-start))];
  const {stdout}=await run('ffmpeg',['-v','error',...range,'-i',file,'-map','0:v:0','-an','-vf',
    'setpts=PTS-STARTPTS,scale=256:-2,scdet=threshold=10,metadata=mode=print:key=lavfi.scd.time:file=-',
    '-f','null','-']);
  const cuts=[start];
  for(const m of stdout.toString().matchAll(/lavfi\.scd\.time=([\d.]+)/g)){
    const t=ms(start+Number(m[1]));
    if(t-cuts.at(-1)>=.12&&end-t>=.12)cuts.push(t);
  }
  const report={cuts};
  p.media.saveMeasurement(a.digest,kit,report);
  return {report,cached:false};
}

export async function nextShot(p,a,file,window,focus){
  if(a.kind!=='video')return window;
  const {start,end}=window;
  const {report}=await sceneCuts(p,a,file,start,end);
  const cuts=report.cuts.filter(t=>t-start>=.12&&end-t>=.12);
  const target=focus??start;
  return {...window,start:cuts.findLast(t=>t<=target)??start,end:cuts.find(t=>t>target)??end};
}

// Scene changes are cached separately from the 12s maximum observation
// windows: a long, continuous take must not be reported as several shots.
export async function scanShots(p,a,file,spec){
  const {offset,count}=page(spec);
  const {report,cached}=await sceneCuts(p,a,file,0,a.duration);
  const seen=[];
  for(const e of Object.values(readIndex(p,a)).sort((x,y)=>x.start-y.start)){
    if(seen.length&&seen.at(-1).end>=e.start)seen.at(-1).end=Math.max(seen.at(-1).end,e.end);
    else seen.push({start:e.start,end:e.end});
  }
  const windows=[];
  let cursor=0;
  for(const [i,from] of report.cuts.entries()){
    const to=report.cuts[i+1]??a.duration;
    const parts=Math.ceil(ms(to-from)/12);
    for(let j=0;j<parts;j++){
      const start=ms(from+(to-from)*j/parts),end=ms(from+(to-from)*(j+1)/parts);
      while(cursor<seen.length&&seen[cursor].end<=start)cursor++;
      const e=seen[cursor];
      windows.push({shot:i+1,start,end,indexed:!!e&&e.start<=start&&e.end>=end});
    }
  }
  return {id:a.id,cached,shots:report.cuts.length,total:windows.length,
    pending:windows.filter(w=>!w.indexed).length,windows:windows.slice(offset,offset+count)};
}

function candidates(s,index,query,id,exact=false){
  need(typeof query==='string'&&query.length<=100,'查询关键词无效');
  const terms=query.split(/[,，、\s]+/).map(norm).filter(Boolean);
  const compiled=compileFootageQuery(query,{exact});
  const hits=[];
  for(const a of s.assets){
    if(id&&id!==a.id)continue;
    for(const row of index.get(a.id)??[]){
      const m=matchFootage([row.text,...row.tags].join('，'),compiled);
      if(!m||m.ruledOut)continue;
      const rank=terms.filter(t=>row.tags.some(tag=>norm(tag)===t)).length;
      hits.push({id:a.id,name:a.name,kind:a.kind,start:row.start,end:row.end,text:row.text,
        tags:row.tags,...(m.via&&{via:m.via}),rank,level:m.level,firstTime:row.firstTime,lastTime:row.lastTime});
    }
  }
  // 原词命中在前，其次是标签命中多的。
  return hits.sort((a,b)=>a.level-b.level||b.rank-a.rank||a.start-b.start);
}

export function searchLibrary(s,index,spec){
  const {offset,count}=page(spec);
  const rows=candidates(s,index,spec.query??'',spec.id,spec.exact===true);
  return {total:rows.length,indexed:index.size,assets:s.assets.filter(a=>['video','image'].includes(a.kind)).length,
    hits:rows.slice(offset,offset+count).map(({rank,level,firstTime,lastTime,...hit})=>hit)};
}

// Measure real adjacent-frame luma changes around the sampled boundary.
// Prefer a hard edit or a nearby quiet frame. Never trim observed evidence.
async function edge(p,a,file,t,from,to){
  if(t===0||t===a.duration||to-from<.04)return t;
  const kit='edit-edge-v1-'+t;
  let frames=p.media.measurement(a.digest,kit);
  if(!frames){
    const left=Math.max(0,t-.5);
    const {stdout}=await run('ffmpeg',['-v','error','-copyts','-start_at_zero','-ss',String(left),'-t','1',
      '-i',file,'-map','0:v:0','-an','-vf','scale=160:-2,signalstats,metadata=mode=print:key=lavfi.signalstats.YDIF:file=-','-f','null','-']);
    frames=[...stdout.toString().matchAll(/pts_time:([\d.e+-]+)\s+lavfi\.signalstats\.YDIF=([\d.e+-]+)/g)]
      .slice(1).map(m=>({time:ms(Number(m[1])),motion:Number(m[2])}));
    p.media.saveMeasurement(a.digest,kit,frames);
  }
  const score=f=>Math.abs(f.time-t)*3+(f.motion>28?-10:Math.min(f.motion,12));
  return frames.filter(f=>f.time>=from&&f.time<=to&&Math.abs(f.time-t)<=.32)
    .sort((x,y)=>score(x)-score(y))[0]?.time??t;
}

export async function assemble(p,s,base,index,spec,file){
  const {steps,refine=true}=spec;
  need(Array.isArray(steps)&&steps.length>0&&steps.length<=24&&typeof refine==='boolean','请按顺序填写 1–24 个动作或素材区间');
  const picked=[];
  for(const [i,step] of steps.entries()){
    const item=typeof step==='string'?{query:step}:step;
    need(item&&typeof item==='object'&&!Array.isArray(item),'组接步骤无效');
    let hit;
    if(item.start!==undefined||item.end!==undefined){
      const a=s.assets.find(a=>a.id===item.id&&['video','image'].includes(a.kind));
      need(a&&Number.isFinite(item.start)&&Number.isFinite(item.end)&&item.start>=0&&item.end<=a.duration&&
        item.end-item.start>=.04-1e-8,'第 '+(i+1)+' 步的原素材区间无效');
      hit={id:a.id,name:a.name,kind:a.kind,start:item.start,end:item.end,text:item.text??a.name,exact:true};
      need(typeof hit.text==='string'&&hit.text.length<=200,'选段说明无效');
    }else{
      need(typeof item.query==='string'&&norm(item.query),'请提供有效的动作关键词');
      // 这里选中就直接进粗剪，没有人核对，所以只按原词找。
      const rows=candidates(s,index,item.query,item.id,true);
      const usable=rows.filter(r=>!picked.some(q=>q.id===r.id&&r.start<q.end&&r.end>q.start));
      hit=usable.find(r=>!picked.some(q=>q.id===r.id))??usable[0];
      if(!hit){
        const prev=picked.at(-1);
        const next=rows.find(r=>prev&&prev.id===r.id&&r.start>prev.start&&r.end>prev.end&&
          !picked.slice(0,-1).some(q=>q.id===r.id&&r.start<q.end&&r.end>q.start));
        if(next&&!prev.exact&&prev.lastTime<=next.firstTime){
          const seam=ms((prev.lastTime+next.firstTime)/2);
          prev.end=seam;prev.lockEnd=true;
          hit={...next,start:seam,lockStart:true};
        }
      }
      need(hit,'第 '+(i+1)+' 步「'+item.query+'」没有可用的独立片段，请补充标注或指定原片区间');
      hit={...hit,text:item.query};
    }
    picked.push(hit);
  }
  const clips=[],sources=[];
  for(const [i,r] of picked.entries()){
    const a=s.assets.find(a=>a.id===r.id);
    let {start,end}=r;
    if(refine&&!r.exact&&a.kind==='video'){
      const prior=picked.filter(q=>q.id===r.id&&q.end<=start);
      const next=picked.filter(q=>q.id===r.id&&q.start>=end);
      const min=Math.max(0,...prior.map(q=>ms((q.end+start)/2)));
      const max=Math.min(a.duration,...next.map(q=>ms((q.start+end)/2)));
      if(!r.lockStart)start=await edge(p,a,file(a.id),start,min,Math.min(end-.04,r.firstTime??start));
      if(!r.lockEnd)end=await edge(p,a,file(a.id),end,Math.max(start+.04,(r.lastTime??end)+.001),max);
    }
    need(end-start>=.04-1e-8,'第 '+(i+1)+' 段太短，无法安全组接');
    const existing=base.clips.filter(c=>c.id===r.id&&start>=c.start&&end<=c.end);
    const anchor=existing.length===1?existing[0].anchor:null;
    clips.push({id:r.id,start,end,speed:1,volume:existing[0]?.volume??1,anchor:anchor??null});
    sources.push({id:r.id,name:a.name,start,end,text:r.text,adjusted:start!==r.start||end!==r.end});
  }
  const duration=ms(clips.reduce((n,c)=>n+c.end-c.start,0));
  const token=createHash('sha256').update(JSON.stringify([s.revision,sources])).digest('hex').slice(0,24);
  need(spec.token===undefined||spec.token===token,'选段已变化，请重新查看组接方案','CONFLICT');
  return {plan:{...base,clips},duration,targets:[duration],pictures:[],lines:[],assembly:{token,sources}};
}
