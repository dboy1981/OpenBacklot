// Positions in an edit request refer to the current cut, not to source time.
// A revision check at the storage boundary protects the entire batch.
import {ProjectError} from '../../packages/project/index.js';

const fail=msg=>{throw new ProjectError('INVALID',msg)};
const ms=t=>Math.round(t*1000)/1000;
const span=c=>(c.end-c.start)/c.speed;
const allowed=(obj,keys)=>{
  if(!obj||typeof obj!=='object'||Array.isArray(obj)||Object.keys(obj).some(k=>!keys.includes(k)))
    fail('剪辑指令字段无效，请核对操作和参数');
};
const position=(n,len)=>{
  if(!Number.isInteger(n)||n<1||n>len)fail('片段序号超出范围，从 1 开始');
  return n-1;
};

export function clipTimes(clips){
  let t=0;
  return clips.map((c,i)=>{
    const from=ms(t);
    t+=span(c);
    return {clip:i+1,from,to:ms(t)};
  });
}

// Intervals are half open. Never remove unrequested material to make a
// sliver fit the renderer. Validation rejects such an edit as a whole.
function spliceTime(clips,start,end){
  const times=clipTimes(clips);
  if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<start||
     !times.length||end>times.at(-1).to)fail('请按成片秒数指定时间线内的区间');
  if(start===end && !times.some(t=>t.from<start&&t.to>start))fail('分割点应在片段内部');
  return clips.flatMap((c,i)=>{
    const {from,to}=times[i];
    if(to<=start||from>=end)return [c];
    const kept=[];
    if(from<start)kept.push({...c,fadeOut:0,end:ms(c.start+(start-from)*c.speed)});
    if(to>end)kept.push({...c,fadeIn:0,start:ms(c.start+(end-from)*c.speed)});
    return kept;
  });
}

export function patchPlan(plan,changes,validate){
  if(!Array.isArray(changes)||!changes.length||changes.length>100)fail('每次请提供 1–100 条剪辑指令');
  let result=structuredClone(plan);
  for(const [i,change] of changes.entries()){
    try{
      const {op,clip,to,...values}=change??{};
      const clips=result.clips;
      switch(op){
        case 'cut':
          allowed(change,['op','start','end']);
          if(!(values.end>values.start))fail('删除区间的结束时间须晚于开始时间');
          result.clips=spliceTime(clips,values.start,values.end);
          break;
        case 'split':
          allowed(change,['op','at']);
          result.clips=spliceTime(clips,values.at,values.at);
          break;
        case 'set':
          allowed(change,['op','clip','start','end','volume','speed','fadeIn','fadeOut','picture','fit','focusX','focusY','fx']);
          Object.assign(clips[position(clip,clips.length)],values);
          break;
        case 'settings':
          allowed(change,['op','ratio','music','musicStart','musicFit','musicSpeed','musicTone','sfxCues','subtitle','subtitleMode','burnCaptions','volume','ducking','grade','captionStyle','callouts','motionOverlays']);
          if('music' in values&&values.music!==result.music){
            delete result.musicStart;
            delete result.musicFit;
            delete result.musicSpeed;
            delete result.musicTone;
          }
          if('subtitle' in values&&values.subtitle!==result.subtitle){
            for(const c of clips)delete c.anchor;
            result.subtitleMode='follow';
            delete result.burnCaptions;
          }
          if(values.captionStyle===null){
            delete result.captionStyle;
            delete values.captionStyle;
          }
          if(values.callouts===null){
            delete result.callouts;
            delete values.callouts;
          }
          if(values.motionOverlays===null){
            delete result.motionOverlays;
            delete values.motionOverlays;
          }
          if(values.sfxCues===null){
            delete result.sfxCues;
            delete values.sfxCues;
          }
          Object.assign(result,values);
          break;
        case 'insert':
          allowed(change,['op','id','to','start','end','speed','volume','fadeIn','fadeOut','picture','fit','focusX','focusY','fx']);
          clips.splice(position(to??clips.length+1,clips.length+1),0,{...values,anchor:null});
          break;
        case 'move': {
          allowed(change,['op','clip','to']);
          const dest=position(to,clips.length);
          const [item]=clips.splice(position(clip,clips.length),1);
          clips.splice(dest,0,item);
          break;
        }
        case 'copy': {
          allowed(change,['op','clip']);
          const index=position(clip,clips.length);
          clips.splice(index+1,0,{...clips[index]});
          break;
        }
        case 'remove':
          allowed(change,['op','clip']);
          clips.splice(position(clip,clips.length),1);
          break;
        default:fail('未知的时间线操作');
      }
      result=validate(result);
    }catch(e){
      if(e.code==='INVALID')fail('第 '+(i+1)+' 条修改未应用，整组保持原样。'+e.message);
      throw e;
    }
  }
  return result;
}

// Older projects only have linear snapshots. Recover their order lazily.
// An undo/redo creates a fresh revision without pushing another normal edit.
export function navigation(s){
  return s.navigation??{undo:s.revision?[0,...s.history.slice(0,-1).map(h=>h.revision)]:[],redo:[]};
}
export function navigate(s,op,initial){
  const nav=navigation(s);
  const target=nav[op].pop();
  if(target==null)fail(op==='undo'?'没有可撤销的修改':'没有可重做的修改');
  const plan=target===0?initial():s.history.find(h=>h.revision===target)?.plan;
  if(!plan)fail('历史版本已缺失，请刷新');
  nav[op==='undo'?'redo':'undo'].push(s.revision);
  s.navigation=nav;
  return plan;
}
