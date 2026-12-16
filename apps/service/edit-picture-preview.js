import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {ProjectError} from '../../packages/project/index.js';
import {syncClocks} from './video-tools.js';
import {clipTimes} from './edit-timeline.js';
import {picturePlan,windowPlan} from './edit-picture.js';

const conflict=message=>{throw new ProjectError('CONFLICT',message)};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function digest(file){
  const h=createHash('sha256');
  for await(const chunk of fs.createReadStream(file))h.update(chunk);
  return h.digest('hex');
}
const key=(s,spec)=>hash(['picture-v1',s.projectId,s.revision,spec]);
export function runningPicture(job,s,spec){
  return job?.kind==='picture'&&job.state==='running'&&job.key===key(s,spec);
}
export const pictureSearch=spec=>spec.forPicture?{...spec,count:Math.min(spec.count??3,3)}:spec;
export function pictureHits(s,spec,result){
  if(!spec.forPicture)return result;
  for(const h of result.hits){
    const a=s.assets.find(a=>a.id===h.id&&a.kind==='video');
    if(a)Object.assign(h,{source:{assetId:a.id,at:h.start},available:Math.round((a.duration-h.start)*1000)/1000,
      observed:Math.round((h.end-h.start)*1000)/1000});
  }
  return result;
}

export function pictureInfo(record,root){
  const {previewId,summary,files}=record;
  return {previewId,state:'done',...summary,windows:summary.windows.map((w,i)=>{
    const ref=role=>{
      const f=files.find(f=>f.index===i&&f.role===role);
      return {id:f.id,...(root&&{file:path.join(root,'剪辑','试剪',f.id+'.mp4')})};
    };
    return {...w,original:ref('original'),candidate:ref('candidate'),
      joins:summary.range.filter(t=>t>=w.start&&t<=w.end).map(t=>({at:t,local:Math.round((t-w.start)*1000)/1000}))};
  })};
}
export function pictureReceipt(p,s,id,job,host){
  let data;
  if(s.picturePreview?.previewId===id&&s.picturePreview.revision===s.revision)data=pictureInfo(s.picturePreview,host&&p.root);
  else if(job?.id===id&&job.kind==='picture'&&job.revision===s.revision&&job.state!=='done')
    data={previewId:id,state:job.state,step:job.step,error:job.error,...job.summary};
  else conflict('试片已过期，请按当前修订重新试播');
  return {mode:'edit',projectId:s.projectId,revision:s.revision,...data};
}

async function checkFiles(plan,s,file){
  const ids=new Set([plan.music,plan.subtitle]);
  for(const c of plan.clips){
    ids.add(c.id);ids.add(c.picture);ids.add(c.fx?.match);
    for(const o of c.visualOverrides??[]){ids.add(o.id);ids.add(o.fx?.match)}
  }
  for(const id of ids)if(id){
    const a=s.assets.find(a=>a.id===id);
    if(!a||await digest(file(id))!==a.digest)conflict('来源文件已变化，请重新导入并试播');
  }
}
export function removePictureFiles(dir,files){
  for(const f of files??[])if(/^[a-f0-9-]{36}$/.test(f.id))
    try{fs.rmSync(path.join(dir,f.id+'.mp4'),{force:true})}
    catch{/* The edit is already durable. Retry orphan cleanup on the next preview. */}
}
async function intact(record,file){
  try{
    if(record.files.length!==record.summary.windows.length*2)return false;
    for(const f of record.files)if(await digest(file(f.id))!==f.digest)return false;
    return true;
  }catch{return false}
}

// A single offset only describes a continuous interval at original speed.
// Resolve the clock once. Adoption replays the exact measured in-point.
async function alignPicture(p,s,spec,file){
  const {base,source,range}=spec.change;
  const invalid=msg=>{throw new ProjectError('INVALID',msg)};
  if(!base?.timeline||source.sync!==true||Object.keys(source).length!==2||!source.assetId||
     !Array.isArray(range)||range.length!==2||!range.every(Number.isFinite)||range[0]<0||range[1]<=range[0]||
     spec.change.kind!=='picture'||Object.keys(base).length!==1||base.timeline!==true||
     Object.keys(spec).some(k=>!['op','change','preview','batch'].includes(k)))
    invalid('声音对齐需要当前时间线、有效区间和单个来源视频，不能同时手填起点');
  const [start,end]=range;
  const times=clipTimes(s.plan.clips).filter(t=>t.from<end&&t.to>start);
  const first=times[0],clip=first&&s.plan.clips[first.clip-1];
  const a=s.assets.find(a=>a.id===clip?.id),b=s.assets.find(a=>a.id===source.assetId);
  if(!a||a.kind!=='video'||b?.kind!=='video'||a.id===b.id||end>times.at(-1).to)invalid('请选择底版视频范围和本作品的另一机位视频');
  if(times.some(t=>{
    const c=s.plan.clips[t.clip-1];
    return c.speed!==1||c.id!==a.id||Math.abs(c.start-t.from-clip.start+first.from)>.001;
  }))invalid('对齐区间须是连续原速视频，请分段对齐或手动指定来源起点');
  const original=clip.start+start-first.from;
  const sync=await syncClocks(p,{...a,file:file(a.id)},{...b,file:file(b.id)},original+(end-start)/2);
  if(sync.state!=='matched')return {sync};
  if(original<sync.checked[0]-.001||original+end-start>sync.checked[1]+.001)
    invalid('目标区间超出已校准的共同录音范围，请缩短范围或手动定位');
  const at=Math.max(0,Math.round((original+sync.offsetSeconds)*1000)/1000);
  return {sync,resolved:{...spec,change:{...spec.change,source:{assetId:b.id,at}}}};
}

// The preview is an expendable pair, never an export. Rebuild the plan from
// the current snapshot on adoption rather than trusting a client-supplied plan.
export async function pictureOperation({p,s,spec,validate,file,dir,render,save,commit,reload,start,host}){
  const {revision,projectId}=s,previous=s.picturePreview;
  if(spec.op==='adopt'||spec.op==='discard'){
    if(previous?.previewId!==spec.previewId||previous.revision!==revision)conflict('试片已过期，请重新试播');
    if(spec.op==='discard'){
      delete s.picturePreview;
      save();
    }else{
      const result=picturePlan(s,previous.spec,validate);
      if(hash(['picture-v1',s.projectId,revision,result])!==previous.digest||hash(previous.candidate)!==hash(result.candidate))conflict('换画计划已变化');
      await checkFiles(result.candidate,s,file);
      if(!await intact(previous,file))conflict('试片已损坏，请重新试播');
      if(reload().revision!==revision)conflict('剪辑已变化');
      delete s.picturePreview;
      s.pictureAdoption={id:spec.previewId,revision:revision+1};
      commit(result.candidate);
    }
    removePictureFiles(dir(),previous.files);
    return null;
  }
  const {sync,resolved}=spec.change?.source?.sync!==undefined?await alignPicture(p,s,spec,file):{resolved:spec};
  if(!resolved)return {mode:'edit',projectId,revision,state:'uncertain',sync};
  const result=picturePlan(s,resolved,validate);
  const {original,candidate}=result,summary={...result.summary,...(sync&&{sync})};
  if(!spec.preview)return {mode:'edit',projectId,revision,state:'estimate',...summary};
  for(const w of summary.windows)windowPlan(candidate,w,validate);
  const fingerprint=hash(['picture-v1',s.projectId,revision,result]);
  await checkFiles(candidate,s,file);
  if(previous?.revision===revision&&previous.digest===fingerprint&&hash(previous.candidate)===hash(candidate)&&await intact(previous,file)){
    // Identical in-points can come from either manual entry or alignment.
    // Reuse both movies while reporting only this request's sync evidence.
    if(Boolean(previous.summary.sync)!==Boolean(sync)){
      previous.summary=summary;
      save();
    }
    return {...pictureReceipt(p,s,previous.previewId,null,host),reused:true};
  }
  const job={id:randomUUID(),key:key(s,spec),kind:'picture',summary,revision,state:'running',step:'准备试播',controller:new AbortController()};
  const record={revision,spec:resolved,previewId:job.id,summary,candidate,digest:fingerprint,files:[]};
  start(job,async()=>{
    const temp=dir();
    // Only remove UUID files left by interrupted jobs in the private preview dir.
    const keep=new Set(previous?.files.map(f=>f.id+'.mp4'));
    for(const name of fs.readdirSync(temp)){
      if(/^[a-f0-9-]{36}\.mp4$/.test(name)&&!keep.has(name))fs.rmSync(path.join(temp,name),{force:true});
    }
    try{
      for(const [index,w] of summary.windows.entries()){
        for(const role of ['original','candidate']){
          const id=randomUUID(),label=(role==='original'?'底版':'换画')+' '+(index+1)+' · ';
          const child={id,controller:job.controller,set step(value){job.step=label+value}};
          await render(child,{plan:role==='original'?original:candidate,window:w,label});
          const f={id,index,role,kind:'preview',ext:'.mp4'};
          record.files.push(f);
          f.digest=await digest(path.join(temp,id+'.mp4'));
        }
      }
      await checkFiles(candidate,s,file);
      job.controller.signal.throwIfAborted();
      if(reload().revision!==revision)conflict('剪辑已变化，请重新试播');
      s.picturePreview=record;
      save();
    }catch(e){removePictureFiles(temp,record.files);throw e}
    removePictureFiles(temp,previous?.files);
  });
  return pictureReceipt(p,s,job.id,job,host);
}
