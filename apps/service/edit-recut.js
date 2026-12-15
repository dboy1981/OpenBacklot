// Story numbers are stable within a batch, independent of ranking and display order.
// Rebuild the selected beats on the source timeline, never splice encoded previews.
import {localRecut,localRequest} from './edit-local-recut.js';
import {createHash} from 'node:crypto';
import {ProjectError} from '../../packages/project/index.js';
import {storySlice,mergeStoryParts} from './edit-story.js';
import {clipTimes} from './edit-timeline.js';
import {mappedCues} from './edit-sound.js';
import {polishPlans,dialogueChecks} from './edit-decisions.js';

const need=(ok,message,code='INVALID')=>{if(!ok)throw new ProjectError(code,message)};
const number=n=>({一:1,二:2,两:2,三:3})[n]??Number(n);
const duration=clips=>clipTimes(clips).at(-1)?.to??0;
export function recutRequest(brief){
  need(typeof brief==='string'&&brief.trim()&&brief.length<=240,'请说明用哪一版的开头、哪一版的后续');
  const text=brief.normalize('NFKC').replace(/[\s,。；;、]/gu,'');
  const local=localRequest(text);
  if(local)return local;
  const m=text.match(/^(?:保留|用|换成|采用)?第?([一二三123])版的?(?:开头|片头|开场|前([一二两三123])段)(?:后面|后半段|后续|剩下的|其余)?(?:换成|换用|接上?|沿用|用|采用|改成)第?([一二三123])版(?:的?(?:后面|后续|后半段|剩余部分))?(节奏再?快(?:一点|些)?|快一点|节奏紧凑|缩短停顿|保留停顿|保持原节奏)?$/u);
  need(m,'请按“保留第二版开头，后面换成第一版，节奏再快一点”描述，也可指定前两段。未执行其他要求。');
  const head=number(m[1]),count=number(m[2]??1),body=number(m[3]);
  need(head!==body,'请选择两个不同的版本');
  return {head,count,body,brisk:!!m[4]&&!/保留|保持/.test(m[4])};
}

export async function recutPlan(p,s,base,raw,spec,file,validate){
  const request=recutRequest(spec.brief);
  const {head,count,body,brisk}=request;
  const eligible=s.outputs.filter(o=>o.revision===s.revision&&o.variant?.story?.groupToken);
  const batch=spec.batch??eligible.at(-1)?.batch;
  const candidates=eligible.filter(o=>o.batch===batch);
  if(request.kind)return localRecut(p,s,base,raw,spec,request,candidates,batch,validate);
  const a=candidates[head-1],b=candidates[body-1];
  need(a&&b&&a.variant.story.groupToken===b.variant.story.groupToken,'当前批次没有这两个版本，请核对本组编号','CONFLICT');
  const prefix=a.variant.story.steps.slice(0,count),rest=b.variant.story.steps.slice(count);
  need(prefix.length===count&&rest.length,'指定的开头太长，请给后续保留至少一段');
  const times=clipTimes(base.clips),cues=mappedCues(base,raw);
  const used=[],chosen=[],skipped=[];
  for(const step of [...prefix,...rest]){
    const parts=storySlice(base,times,step.from,step.to);
    need(parts.length&&parts.length===step.sources.length&&parts.every((part,i)=>{
      const q=step.sources[i];
      return part.id===q.id&&part.start===q.start&&part.end===q.end;
    }),'原素材与试片来源不一致，请重新规划','CONFLICT');
    const overlaps=parts.some(c=>used.some(u=>u.id===c.id&&u.start<c.end&&u.end>c.start));
    if(overlaps){
      need(parts.every(c=>used.some(u=>u.id===c.id&&u.start<=c.start&&u.end>=c.end)),'两版选段部分重叠，无法安全合并');
      skipped.push(step.text);
      continue;
    }
    need(!cues.some(q=>[step.from,step.to].some(at=>q.start<at&&q.end>at)),'切点在对白句内，请选择其他开头');
    used.push(...parts);
    chosen.push({parts,text:step.text,version:chosen.length<count?head:body});
  }
  need(chosen.length>count,'后续与保留的开头完全重复，请换一个版本');
  const opening=mergeStoryParts(chosen.slice(0,count));
  let plan=validate({...base,clips:mergeStoryParts(chosen)});
  let shortened=0;
  if(brisk){
    // Only the tail is eligible for silence trimming. Preserve the exact opening.
    // Retain the preceding line as evidence for pauses after a question.
    const clips=[...opening,...mergeStoryParts(chosen.slice(count))];
    const versions=await polishPlans(p,{...s,plan:{...base,clips}},{pace:'brisk',dedupe:false},raw,file,validate,
      {protectUntil:duration(opening)});
    const quick=versions.find(v=>v.polish.style==='brisk');
    if(quick){
      shortened=quick.polish.shortened;
      plan=quick.plan;
    }
  }
  const risks=dialogueChecks(plan,raw,clipTimes(plan.clips));
  need(!risks.risks.length,'返剪将截断对白，请调整保留段数');
  const notes=['替换第 '+body+' 版前 '+count+' 段，后续从第 '+(count+1)+' 段开始'];
  if(skipped.length)notes.push('跳过与片头重复的「'+skipped.join('」「')+'」');
  if(brisk)notes.push(shortened?'只缩短后续静音 '+shortened+' 秒':'后续没有可安全缩短的静音，保留原节奏');
  if(risks.status!=='mapped')notes.push('缺少完整文稿映射，请试听接点');
  const token=createHash('sha256').update(JSON.stringify([s.projectId,s.revision,batch,a.id,b.id,spec.brief,plan])).digest('hex').slice(0,24);
  need(spec.token===undefined||spec.token===token,'返剪方案已变化，请重新预览','CONFLICT');
  const recut={brief:spec.brief,batch,head,body,count,token,shortened,skipped,notes,join:duration(opening),
    steps:chosen.map(({text,version})=>({text,version}))};
  const seconds=duration(plan.clips);
  return {recut,plan,duration:seconds,targets:[seconds],lines:[],pictures:[]};
}
