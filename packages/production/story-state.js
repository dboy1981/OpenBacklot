// 剧情状态表（每集结束时人物知道什么、事件因果）和单镜连续状态表（镜头首尾的姿态、位置、持物）。
// 不读数据库：集的行由调用方传入，字段名与原先 episodes 表一致（no、script、status、narrative_state、narrative_hash、narrative_confirmed）。
import {createHash} from 'node:crypto';
import {invalid as bad} from './errors.js';
import {shapeError} from './validate.js';

const text={type:'string'};
const num={type:'number'};
const bool={type:'boolean'};
const list=items=>({type:'array',items});
const obj=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
export const NARRATIVE_SCHEMA=obj({
  characters:list(obj({name:text,goal:text,knows:list(text),unaware:list(text)})),
  beats:list(obj({
    trigger:text,choice:text,consequence:text,
    scene:text,opening_value:text,closing_value:text,value_shift:num,tension:num,turning_point:bool,irony_fact:text,
    beat_id:text,reveal_fact_id:text,reveal_shot_seq:num,known_by:list(text),audience_learns_at:num,
  },['trigger','choice','consequence'])),
  open_threads:list(text),
  audience_knows:list(text),
},['characters','beats','open_threads']);
const frame=obj({characters:list(obj({name:text,posture:text,position:text,costume:text,injury:text})),
  props:list(obj({name:text,holder:text,position:text}))});
export const CONTINUITY_SCHEMA=obj({timeline:text,cut_reason:text,before:frame,after:frame,
  changes:list(obj({entity:text,field:{type:'string',enum:['posture','position','costume','injury','holder']},reason:text}))});
export const scriptHash=script=>createHash('sha256').update(script).digest('hex');

export function validateNarrative(state,assets=[]) {
  const error=shapeError(state,NARRATIVE_SCHEMA);
  if(error) throw bad(error);
  if(JSON.stringify(state).length>30000) throw bad('剧情状态表最多30000字');
  const names=new Set(assets.filter(a=>a.type==='character').map(a=>a.name));
  const issues=[];
  const seen=new Set();
  for(const c of state.characters) {
    if(seen.has(c.name)) issues.push(`人物「${c.name}」重复建档`);
    seen.add(c.name);
    if(names.size&&!names.has(c.name)) issues.push(`人物「${c.name}」不在设定库`);
    for(const fact of c.knows) if(c.unaware.includes(fact)) issues.push(`${c.name}对「${fact}」同时标记知情与不知情`);
  }
  state.beats.forEach((b,i)=>{
    if(!b.trigger.trim()||!b.choice.trim()||!b.consequence.trim()) issues.push(`第${i+1}个事件缺少触发、选择或可见后果`);
  });
  return issues;
}

// narrative_state 可以是存库的 JSON 文本，也可以是已解析的对象。
const parsed=state=>typeof state==='string' ? JSON.parse(state) : state;
const stored=state=>typeof state==='string' ? state : JSON.stringify(state);

export function narrativeView(ep) {
  if(!ep?.narrative_state) return null;
  return {data:parsed(ep.narrative_state),scriptHash:scriptHash(ep.script),stale:ep.narrative_hash!==scriptHash(ep.script),confirmed:Boolean(ep.narrative_confirmed)};
}

// 原先按项目编号查库；现在传入本项目的各集（任意顺序），只取第 no-1 和第 no 集。
export function narrativeContext(episodes,no) {
  const rows=(episodes || []).filter(ep=>ep.no>=Math.max(1,no-1) && ep.no<=no).sort((a,b)=>a.no-b.no);
  return rows.filter(ep=>ep.narrative_state && ep.narrative_confirmed && ep.status==='approved' && ep.narrative_hash===scriptHash(ep.script))
    .map(ep=>`第${ep.no}集已确认剧情状态：${stored(ep.narrative_state)}`).join('\n');
}

export function continuityError(value) {
  const error=shapeError(value,CONTINUITY_SCHEMA);
  if(error) return error;
  if(JSON.stringify(value).length>16000) return '单镜状态表最多16000字';
  for(const state of [value.before,value.after]) for(const key of ['characters','props']) {
    const names=state[key].map(x=>x.name);
    if(names.some(n=>!n.trim()) || new Set(names).size!==names.length) return '状态实体名称不能为空或重复';
  }
  return null;
}

// Only compare explicit states. Empty fields are unknown; do not invent facts from prose.
export function checkStateContinuity(shots) {
  const issues={};
  const add=(seq,msg)=>(issues[seq] ||= []).push('状态检查：'+msg);
  let previous=null;
  for(const [i,shot] of shots.entries()) {
    const seq=shot.seq ?? i+1,c=shot.continuity_state;
    if(!c) {previous=null;continue;}
    const malformed=continuityError(c);
    if(malformed) {add(seq,malformed);previous=null;continue;}
    for(const group of ['characters','props']) {
      const fields=group==='characters'?['posture','position','costume','injury']:['holder','position'];
      for(const start of c.before[group]) {
        const end=c.after[group].find(x=>x.name===start.name);
        for(const field of fields) {
          if(start[field]&&end?.[field]&&start[field]!==end[field] && !c.changes.some(x=>x.entity===start.name&&x.field===field&&x.reason.trim())) {
            add(seq,`${start.name}的${field}从「${start[field]}」变为「${end[field]}」，缺少变化原因`);
          }
        }
      }
      if(previous && c.timeline.trim() && previous.scene===shot.scene && previous.continuity_state.timeline===c.timeline && !c.cut_reason.trim()) {
        for(const start of c.before[group]) {
          const end=previous.continuity_state.after[group].find(x=>x.name===start.name);
          for(const field of fields) if(start[field]&&end?.[field]&&start[field]!==end[field]) {
            add(seq,`${start.name}的${field}与镜头${previous.seq}镜尾不一致（${end[field]} → ${start[field]}）；补交接或注明时间跳转依据`);
          }
        }
      }
    }
    previous={...shot,seq};
  }
  return issues;
}
