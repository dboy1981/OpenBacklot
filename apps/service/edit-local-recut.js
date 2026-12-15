// Local edits use each draft's own playback clock. Never splice the preview files.
import {createHash} from 'node:crypto';
import {ProjectError} from '../../packages/project/index.js';
import {storySlice} from './edit-story.js';
import {clipTimes} from './edit-timeline.js';
import {mappedCues} from './edit-sound.js';
import {reactionOf} from './edit-beats.js';
import {observations,timelineIndex} from './edit-vision.js';

const need=(ok,msg,code='INVALID')=>{if(!ok)throw new ProjectError(code,msg)};
const ms=t=>Math.round(t*1000)/1000;
const num=t=>({一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10,半:.5})[t]??Number(t);
const length=plan=>clipTimes(plan.clips).at(-1)?.to??0;

export function localRequest(text){
  const range=text.match(/^(?:把)?(?:第?([123一二三])版的?)?第?(\d+(?:\.\d{1,3})?|[一二两三四五六七八九十])秒?(?:到|至|[-–~])第?(\d+(?:\.\d{1,3})?|[一二两三四五六七八九十])秒(?:的?画面)?(?:换成|替换为|换用|改成)第?([123一二三])版(?:的?同一时段)?(?:其他(?:地方|部分)?(?:别动|不变))?$/u);
  if(range){
    const from=num(range[2]),to=num(range[3]),base=num(range[1]??1),donor=num(range[4]);
    need(base!==donor,'请注明不同的底版和替换版本，例如“第二版第3到5秒换成第一版”');
    need(to>from,'结束时间必须晚于起点');
    return {kind:'range',base,donor,from,to};
  }
  const hold=text.match(/^(?:把)?(?:第?([123一二三])版的?)?(?:第?(\d+(?:\.\d{1,3})?)秒(?:的|处的?)?)?(?:这个|这段)?(眼神|抬眼|回头|微笑|反应|对视|低下头|落泪)(?:镜头)?(?:再?多留|延长|多停留)(半|[一二两三]|\d+(?:\.\d{1,3})?)秒$/u);
  if(!hold)return null;
  const extra=num(hold[4]);
  need(extra>=.1&&extra<=3,'延长时间请选择 0.1–3 秒');
  return {kind:'hold',base:hold[1]?num(hold[1]):0,at:hold[2]?num(hold[2]):undefined,action:hold[3],extra};
}
function take(plan,from,to){
  if(from===to)return [];
  need(from>=0&&to<=length(plan)&&to>from,'区间超出试片时长，请核对起止秒数');
  const pieces=storySlice(plan,clipTimes(plan.clips),from,to);
  need(pieces.length,'切点会留下过短的片段，请微调时间');
  return pieces;
}
function speech(plan,raw,from,to,hold=false){
  const cues=mappedCues(plan,raw);
  need(!cues.some(q=>hold?q.start<to&&q.end>from:[from,to].some(t=>t>q.start&&t<q.end)),
    hold?'这段动作和对白重叠，不能单独放慢':'切点落在对白句内，请调整到句子边界');
}

export function localRecut(p,s,base,raw,spec,request,candidates,batch,validate){
  const {kind,donor,action,extra,at}=request;
  const draft=n=>{
    const o=candidates[n-1],plan=s.drafts?.[o?.id];
    need(plan&&o.variant.story.groupToken===candidates[0].variant.story.groupToken,'未找到当前修订的同批试片，请核对版本编号','CONFLICT');
    return plan;
  };
  const original=request.base?draft(request.base):base;
  const end=length(original),notes=[],steps=[];
  let {from,to}=request,middle;
  if(kind==='hold'){
    const visual=timelineIndex({...s,plan:original},observations(p,s));
    const hits=visual.filter(v=>{
      if(at!==undefined&&(v.from>at||v.to<=at))return false;
      const label=reactionOf(v);
      return action==='眼神'?/抬眼|抬眸|垂眼|垂眸|移开视线|目光转向|对视/.test(label):
        action==='反应'?!!label:label===action;
    });
    const unique=[...new Map(hits.map(v=>[v.from+'-'+v.to,v])).values()];
    need(unique.length,'没有找到对应的画面标注，请先核对原片动作');
    need(unique.length===1,'有多处符合条件的动作，请加上秒数，例如“第5秒的眼神多留半秒”');
    ({from,to}=unique[0]);
    speech(original,raw,from,to,true);
    middle=take(original,from,to);
    const c=middle[0];
    need(middle.length===1&&s.assets.find(a=>a.id===c.id)?.kind==='video','请选择单个视频镜头里的动作');
    const speed=(c.end-c.start)/(to-from+extra);
    need(speed>=.5&&speed<c.speed,'延长后会低于半速，请缩短延长时间');
    c.speed=speed;
    notes.push('仅将这段动作调至原素材的 '+ms(speed)+' 倍速，后续顺延 '+extra+' 秒');
    steps.push({version:request.base,text:unique[0].text});
  }else{
    const other=draft(donor);
    middle=take(other,from,to);
    speech(original,raw,from,to);
    speech(other,raw,from,to);
    const before=take(original,from,to);
    need(JSON.stringify(before)!==JSON.stringify(middle),'两版在此区间剪法相同，不需要返剪');
    notes.push('以第 '+request.base+' 版为底，替换同一时段的画面与原声，区间外不动');
    steps.push({version:donor,text:from+'–'+to+' 秒'});
  }
  const left=take(original,0,from),right=take(original,to,end);
  if(kind==='range'&&middle.some(c=>[...left,...right].some(v=>v.id===c.id&&v.start<c.end&&v.end>c.start)))
    notes.push('替换段与区间外有重复画面，为保留其他部分未自动删除');
  const plan=validate({...original,clips:[...left,...middle,...right]});
  const duration=length(plan);
  need(Math.abs(duration-end-(extra??0))<=.002,'切点无法精确对齐，请微调区间');
  if(!original.subtitle||!raw.length||plan.clips.some(c=>!c.anchor))notes.push('没有完整文稿映射，请试听原声');
  const joins=[from,ms(to+(extra??0))].filter(t=>t>0&&t<duration);
  const ref=request.base?batch:undefined;
  const token=createHash('sha256').update(JSON.stringify([s.projectId,s.revision,ref,spec.brief,plan,steps,notes])).digest('hex').slice(0,24);
  need(spec.token===undefined||spec.token===token,'局部返剪内容已变化，请重新预览','CONFLICT');
  return {plan,duration,targets:[duration],lines:[],pictures:[],
    recut:{...request,from,to,batch:ref,brief:spec.brief,steps,notes,token,joins,join:joins[0]??0}};
}
