// One checkpoint per completed file. Persist only IDs and summaries alongside
// the edit state. Full interval pages stay in the content-addressed QC cache.
import {randomUUID} from 'node:crypto';
import {ProjectError} from '../../packages/project/index.js';
import {localQC} from './video-tools.js';

const need=(ok,msg)=>{if(!ok)throw new ProjectError('INVALID',msg)};
export function startBatch(s,spec){
  if(spec.resumeId!==undefined){
    need(spec.ids===undefined&&s.qcBatch?.id===spec.resumeId,'找不到这批检查记录，续查时只传 resumeId');
    const prior=s.qcBatch;
    need(prior.items.length<prior.ids.length||prior.items.some(i=>i.error),'本批已全部完成');
    return {...prior,current:undefined,items:prior.items.filter(i=>!i.error),state:'running'};
  }
  const media=[...s.assets,...s.outputs].filter(a=>['video','audio','output'].includes(a.kind));
  const ids=spec.ids===undefined?media.map(a=>a.id):spec.ids;
  need(Array.isArray(ids)&&ids.length>0&&ids.length<=500&&ids.every(id=>media.some(a=>a.id===id)),'请选择项目中的 1–500 份视频、声音或成片');
  return {id:randomUUID(),ids:[...new Set(ids)],items:[],state:'running'};
}
export function batchPage(batch,running,{offset=0,count=12}={}){
  need(batch,'没有批量检查记录');
  need(Number.isSafeInteger(offset)&&offset>=0&&Number.isInteger(count)&&count>0&&count<=50,'请按 1–50 份分页');
  const {id,items,ids}=batch;
  const failed=items.filter(i=>i.error).length;
  const state=batch.state==='running'&&!running?'interrupted':batch.state;
  return {id,state,current:batch.current,total:ids.length,processed:items.length,failed,canResume:!running&&(items.length<ids.length||failed>0),
    items:items.slice(offset,offset+count),...(offset+count<items.length&&{nextOffset:offset+count})};
}
export async function runBatch(project,batch,job,resolve,save){
  const signal=job.controller.signal;
  const completed=new Set(batch.items.map(i=>i.id));
  try{
    save();
    for(const id of batch.ids){
      if(completed.has(id))continue;
      signal.throwIfAborted();
      const label='本机检查 '+(batch.items.length+1)+' / '+batch.ids.length;
      job.step=label;
      const progress=window=>{
        batch.current={id,...window};
        job.step=label+' · '+window.start+'–'+Math.round(window.end)+' 秒 / '+Math.round(window.duration)+' 秒';
        save();
      };
      try{
        const {qc}=await localQC(project,[id],resolve,{signal,count:1,progress});
        signal.throwIfAborted();
        const item=qc.items[0];
        batch.items.push({id,intervals:item.total,duration:item.duration,hasAudio:!!item.audio,cached:item.cached});
      }catch(e){
        signal.throwIfAborted();
        batch.items.push({id,error:e.code??'FAILED'});
      }
      delete batch.current;
      save();
    }
    batch.state='done';
  }catch(e){
    batch.state=signal.aborted?'cancelled':'failed';
    throw e;
  }finally{save()}
}
