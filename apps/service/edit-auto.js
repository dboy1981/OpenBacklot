// One bounded entry for local previews. No accepting, importing, dispatching,
// exporting or deleting by interpreting free text.
import {createHash} from 'node:crypto';
import {ProjectError} from '../../packages/project/index.js';
import {parseIntent} from './edit-intent.js';
import {recutRequest} from './edit-recut.js';
import {compareCuts} from './edit-decisions.js';

const need=(ok,msg,code='INVALID')=>{if(!ok)throw new ProjectError(code,msg)};
const goals={悬疑:'suspense',情感:'emotion',广告:'ad',口播:'talk',均衡:'balanced'};
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0,24);

export function editDirection(input){
  need(typeof input==='string'&&input.trim()&&input.length<=500,'请用一句话说明剪辑要求');
  const brief=input.normalize('NFKC').trim().replace(/^(?:请)?(?:帮我)?(?:直接)?(?:试剪一下|试剪|试试)?[,\s]*/,'').replace(/[。！!]+$/,'');
  if(!brief||/只看方案|只预览方案|先别剪|不要剪|不试剪|不要生成|禁止生成|暂不生成/.test(brief))return {op:'unresolved',notes:['没有执行试剪，请用 planOnly 查看方案']};
  const text=brief.replace(/[\s,、；;]/g,'');
  if(/^(?:根据素材|按素材)?(?:推荐剪法|推荐一个剪法|怎么剪|给个剪辑建议|给我一个剪辑建议|你建议怎么剪)[?]?$/.test(text))
    return {op:'story',order:'suggest',maxClips:24};
  const score=text.match(/^(?:按|用|换成|改用)?(悬疑|情感|广告|口播|均衡)(?:目标|风格)?(?:重新|再|重)?(?:评分|打分|评估|比较已有版本|重评)$/);
  if(score)return {op:'compare',goal:goals[score[1]]};
  const story=text.match(/^(?:按|用)?(悬疑|情感|广告|口播|均衡)?(?:风格|目标|片)?(?:自动粗剪|比较三种顺序|比较开场|多方案试剪|比较三种开场|多版粗剪|比较不同开场)$/);
  if(story)return {op:'story',order:'compare',goal:goals[story[1]]??'balanced'};
  const pace=text.match(/^(?:智能)?精剪(?:节奏)?(紧凑|舒缓|自然)?(保留重复)?$/);
  if(pace)return {op:'polish',pace:({紧凑:'brisk',舒缓:'calm'})[pace[1]]??'balanced',dedupe:!pace[2]};
  const seam=/(?:比较接点修复版|对照接点修复版|修复接点|智能接点修复)$/.test(text);
  const request=seam?text.replace(/(?:比较接点修复版|对照接点修复版|修复接点|智能接点修复)$/,''):brief;
  if(seam||/第?[一二三123]版|多留|延长|多停留/.test(text)){
    const r=recutRequest(request);
    need(!seam||r.kind==='range','接点修复需要指定替换时间段');
    return {op:'recut',brief:request,...(seam&&{seam:true})};
  }
  const rules=parseIntent(brief);
  if(rules.unknown.length||/自动粗剪|精剪|评分|导出|发布|删除|采纳|覆盖|重拍|生成视频|上传|派发|不要试剪|不渲染/.test(text)||
    rules.reaction&&rules.question||rules.vertical&&rules.horizontal)
    return {op:'unresolved',notes:rules.unknown.length?rules.unknown:['请拆开不同操作或互相冲突的要求']};
  return {op:'intent',brief};
}

const row=(o,i)=>({id:o.id,file:o.file,duration:o.duration,issues:o.check?.total,
  ...(o.variant?.story?.groupToken&&{version:i+1}),
  ...(o.variant?.recut?.edition&&{edition:o.variant.recut.edition}),
  ...(o.variant?.polish&&{style:o.variant.polish.style}),
  ...(o.variant?.story&&{opening:o.variant.story.steps[0]?.text})});

function summary(result){
  if(result.intent)return [...result.intent.changes,...result.intent.notes];
  if(result.recut)return [...result.recut.steps.map(x=>x.text),...result.recut.notes,...(result.recut.seam?.notes??[])];
  if(result.story&&!result.story.options){
    const {suggestion:d,steps,notes}=result.story;
    if(!d)return notes;
    return [d.reason,(d.unchanged?'保留当前剪辑 · '+d.originalDuration+' 秒':d.originalDuration+' 秒 → '+result.duration+' 秒')+(d.kept?'，其中保留 '+d.kept+' 秒原片停顿':''),
      steps.slice(0,5).map(x=>x.from+'–'+x.to+' 秒「'+x.text.slice(0,18)+'」').join(' → ')+
        (steps.length>5?'… 共 '+steps.length+' 段':''),...notes];
  }
  if(result.story)return [...result.story.options.map(v=>v.flow.join(' → ')+' · '+v.duration+' 秒'),...result.story.notes];
  return result.polish.map(v=>({original:'原剪辑',balanced:'自然',brisk:'紧凑',calm:'舒缓'})[v.style]+' · '+v.duration+' 秒');
}

async function waitFor(job,ms){
  if(!job?.completion||!ms||job.state!=='running')return;
  let timer;
  try{await Promise.race([job.completion,new Promise(resolve=>{timer=setTimeout(resolve,ms)})])}
  finally{clearTimeout(timer)}
}

export async function autoEdit({s,spec,revision,invoke,current,reload,defaultPace}){
  const {projectId}=s;
  const reply=auto=>({mode:'edit',projectId,revision:s.revision,auto});
  const {waitMs=3500}=spec;
  need(Number.isInteger(waitMs)&&waitMs>=0&&waitMs<=10000,'等待时间应在 0–10000 毫秒内');
  need(Object.keys(spec).every(k=>['op','brief','batch','planOnly','token','waitMs','jobId','answer'].includes(k)),'一句话剪辑只接受剪辑要求、批次、预览和续查参数');
  need(spec.planOnly===undefined||typeof spec.planOnly==='boolean','planOnly 须为布尔值');
  need(spec.batch===undefined||typeof spec.batch==='string'&&spec.batch,'请使用有效的试片批次');
  need(revision===undefined||revision===null||revision===s.revision,'剪辑已变化，请按最新版本重试','CONFLICT');
  const finish=(outputs,extra={})=>{
    need(outputs.length&&outputs.every(o=>o&&o.revision===s.revision),'找不到当前版本的试片，请重新核对批次','CONFLICT');
    const review=extra.comparison??(outputs.length>1&&!outputs.some(o=>o.variant?.recut)?compareCuts(outputs):undefined);
    const {comparison,...info}=extra;
    const suggestion=outputs[0].variant?.story?.suggestion;
    return reply({state:'done',...info,candidates:outputs.map(row),...(suggestion&&{suggestion}),
      ...(review&&{recommended:review.recommended,reason:review.reason})});
  };
  async function result(id){
    const job=current();
    if(job?.id===id)await waitFor(job,waitMs);
    if(job?.id===id&&job.state!=='done')return reply({state:job.state,jobId:id,route:job.kind,step:job.step,error:job.error});
    const data=reload();
    need(data.revision===s.revision,'时间线已更新，请核对最新版本','CONFLICT');
    const group=data.outputs.filter(o=>o.batch===id&&o.revision===s.revision&&o.variant);
    const ids=group[0]?.recutResults??group.map(o=>o.id);
    return finish(ids.map(key=>data.outputs.find(o=>o.id===key)),{jobId:id});
  }
  if(spec.answer!==undefined)need(!spec.token&&!spec.jobId&&!spec.batch&&spec.answer?.key&&Array.isArray(spec.answer.observations),
    '请用速览图的 key 和 observations 单独回填');
  if(spec.jobId!==undefined){
    need(typeof spec.jobId==='string'&&spec.jobId&&!spec.brief&&!spec.token&&!spec.batch,'仅用 jobId 查回原试片');
    return result(spec.jobId);
  }
  const route=editDirection(spec.brief??(spec.answer?'推荐剪法':''));
  if(route.op==='polish'&&defaultPace&&!/紧凑|舒缓|自然/.test(spec.brief))route.pace=defaultPace;
  if(spec.answer)need(route.order==='suggest','只在推荐剪法时回填速览图');
  if(route.op==='unresolved')return reply({state:'blocked',notes:route.notes});
  if(spec.batch!==undefined)need(['compare','recut'].includes(route.op),'这个要求不使用已有批次');
  if(route.op==='compare'){
    const batch=spec.batch??s.outputs.findLast(o=>o.revision===s.revision&&o.variant?.story?.groupToken)?.batch;
    need(batch,'还没有可重评的多方案试片');
    const group=s.outputs.filter(o=>o.revision===s.revision&&o.batch===batch);
    const comparison=compareCuts(group,undefined,route.goal);
    return finish(group,{batch,route:'compare',goal:route.goal,reused:true,comparison});
  }
  if(route.op==='recut'&&spec.batch)route.batch=spec.batch;
  if(!s.plan.clips.length)return reply({state:'blocked',notes:['请先添加本机视频或图片']});
  const preview=await invoke({...route,planOnly:true,...(spec.answer&&{answer:spec.answer})});
  const notes=summary(preview);
  if(preview.story?.suggestion?.unchanged){
    need(spec.token===undefined,'试剪方案已变化，请重新预览','CONFLICT');
    return reply({state:'unchanged',route:'story',notes,suggestion:preview.story.suggestion});
  }
  if(preview.story&&!preview.story.ready||preview.intent&&!preview.intent.changed){
    need(spec.token===undefined,'试剪方案已变化，请重新预览','CONFLICT');
    return reply({state:'blocked',route:route.op,notes,next:preview.story?.coverage.next,...(preview.story?.sample&&{sample:preview.story.sample})});
  }
  const key=preview.intent?.token??preview.story?.token??preview.recut?.token;
  const token=hash([projectId,s.revision,route,key??preview.polish]);
  need(spec.token===undefined||spec.token===token,'试剪方案已变化，请重新预览','CONFLICT');
  // Asking for advice alone never starts a render, even with planOnly:false.
  if(spec.planOnly||route.order==='suggest'&&spec.token===undefined)
    return reply({state:'planned',route:route.op,token,notes,...(preview.story?.suggestion&&{suggestion:preview.story.suggestion})});
  const out=await invoke({...route,...(key&&{token:key})});
  if(out.reused){
    const ids=out.recutResults??(out.comparison?out.outputs.filter(o=>o.batch===out.batch).map(o=>o.id):[out.output.id]);
    return finish(ids.map(id=>out.outputs.find(o=>o.id===id)),{route:route.op,reused:true,comparison:out.comparison});
  }
  need(out.job?.state==='running','试剪未启动，请核对当前方案','CONFLICT');
  const response=await result(out.job.id);
  response.auto.route=route.op;
  if(route.op==='recut'||route.op==='intent')response.auto.notes=notes;
  return response;
}
