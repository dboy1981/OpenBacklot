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

const lockedConflict=msg=>{throw new ProjectError('CONFLICT',msg)};

function ensureNotLocked(result,indices,actionLabel){
  if(result.lockedTrack)lockedConflict('主画面轨已锁定，请先解锁再'+actionLabel);
  for(const idx of indices){
    if(result.clips[idx]?.locked)lockedConflict('第 '+(idx+1)+' 段已锁定，请先解锁再'+actionLabel);
  }
}

// Intervals are half open. Never remove unrequested material to make a
// sliver fit the renderer. Validation rejects such an edit as a whole.
function spliceTime(clips,start,end){
  const times=clipTimes(clips);
  if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<start||
     !times.length||end>times.at(-1).to)fail('请按成片秒数指定时间线内的区间');
  if(start===end && !times.some(t=>t.from<start&&t.to>start))fail('分割点应在片段内部');
  for(const [i,c] of clips.entries()){
    if(!c.locked)continue;
    const {from,to}=times[i];
    if(start===end?(from<start&&to>start):(to>start&&from<end))
      lockedConflict('第 '+(i+1)+' 段已锁定，请先解锁再裁切或分割');
  }
  return clips.flatMap((c,i)=>{
    const {from,to}=times[i];
    if(to<=start||from>=end)return [c];
    const kept=[];
    if(from<start)kept.push({...c,fadeOut:0,end:ms(c.start+(start-from)*c.speed)});
    if(to>end)kept.push({...c,fadeIn:0,start:ms(c.start+(end-from)*c.speed)});
    return kept;
  });
}

export function patchPlan(plan,changes,validate,assets=[]){
  if(!Array.isArray(changes)||!changes.length||changes.length>100)fail('每次请提供 1–100 条剪辑指令');
  let result=structuredClone(plan);
  const assetOf=id=>assets.find(a=>a.id===id);
  for(const [i,change] of changes.entries()){
    try{
      const {op,clip,to,...values}=change??{};
      const clips=result.clips;
      switch(op){
        case 'cut':
          allowed(change,['op','start','end']);
          ensureNotLocked(result,[],'删减片段');
          if(!(values.end>values.start))fail('删除区间的结束时间须晚于开始时间');
          result.clips=spliceTime(clips,values.start,values.end);
          break;
        case 'split':
          allowed(change,['op','at']);
          ensureNotLocked(result,[],'分割片段');
          result.clips=spliceTime(clips,values.at,values.at);
          break;
        case 'set': {
          allowed(change,['op','clip','start','end','volume','speed','fadeIn','fadeOut','picture','fit','focusX','focusY','fx','locked']);
          const idx=position(clip,clips.length);
          const keys=Object.keys(values);
          if('locked' in values&&typeof values.locked!=='boolean')fail('locked 须为布尔值');
          const toggleLockOnly=keys.length===1&&keys[0]==='locked';
          if(result.lockedTrack&&!toggleLockOnly)lockedConflict('主画面轨已锁定，请先解锁再修改片段');
          if(clips[idx].locked&&!(toggleLockOnly&&values.locked===false))
            lockedConflict('第 '+(idx+1)+' 段已锁定，请先解锁再修改');
          Object.assign(clips[idx],values);
          if(values.locked===false)delete clips[idx].locked;
          break;
        }
        case 'slip': {
          allowed(change,['op','clip','start','delta']);
          if(('start' in values)===('delta' in values))fail('滑窗重选请提供 start 或 delta 其中一项');
          const idx=position(clip,clips.length);
          ensureNotLocked(result,[idx],'滑窗重选');
          const target=clips[idx];
          const item=assetOf(target.id);
          if(item&&item.kind!=='video')fail('只有视频片段支持滑窗重选');
          const len=ms(target.end-target.start);
          const nextStart='start' in values?values.start:ms(target.start+values.delta);
          if(!Number.isFinite(nextStart))fail('滑窗入点无效');
          const maxStart=item?ms(Math.max(0,item.duration-len)):86400;
          if(nextStart<0||nextStart>maxStart+1e-6)fail('滑窗范围超出原视频时长（允许入点 0–'+maxStart+' 秒）');
          const clampedStart=ms(Math.min(maxStart,Math.max(0,nextStart)));
          const clampedEnd=ms(Math.min(item?item.duration:clampedStart+len,clampedStart+len));
          target.start=clampedStart;
          target.end=clampedEnd;
          break;
        }
        case 'retime': {
          allowed(change,['op','factor']);
          if(result.lockedTrack)lockedConflict('主画面轨已锁定，请先解锁再全片变速');
          const factor=values.factor;
          if(!Number.isFinite(factor)||factor<0.25||factor>4)fail('全片变速倍率须在 0.25–4 倍之间');
          const unlocked=clips.map((c,idx)=>({c,idx})).filter(x=>!x.c.locked);
          if(!unlocked.length)lockedConflict('所有片段均已锁定，没有可变速的片段');
          for(const {c,idx} of unlocked){
            const item=assetOf(c.id);
            if(item?.kind==='image'){
              const nextDur=ms((c.end-c.start)/factor);
              if(nextDur<0.04||nextDur>3600)fail('第 '+(idx+1)+' 段图片缩放后时长超出范围');
            }else{
              const nextSpeed=ms((c.speed??1)*factor);
              if(nextSpeed<0.5||nextSpeed>2)fail('第 '+(idx+1)+' 段变速后为 '+nextSpeed+'x，超出 0.5–2x 限制');
            }
          }
          for(const {c} of unlocked){
            const item=assetOf(c.id);
            if(item?.kind==='image'){
              c.end=ms(c.start+(c.end-c.start)/factor);
            }else{
              c.speed=ms((c.speed??1)*factor);
            }
          }
          break;
        }
        case 'settings':
          allowed(change,['op','ratio','music','musicStart','musicFit','subtitle','subtitleMode','burnCaptions','volume','ducking','grade','captionStyle','callouts','motionOverlays','lockedTrack']);
          if('lockedTrack' in values&&typeof values.lockedTrack!=='boolean')fail('lockedTrack 须为布尔值');
          if('music' in values&&values.music!==result.music){
            delete result.musicStart;
            delete result.musicFit;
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
          Object.assign(result,values);
          if(values.lockedTrack===false)delete result.lockedTrack;
          break;
        case 'insert':
          allowed(change,['op','id','to','start','end','speed','volume','fadeIn','fadeOut','picture','fit','focusX','focusY','fx','locked']);
          ensureNotLocked(result,[],'插入片段');
          clips.splice(position(to??clips.length+1,clips.length+1),0,{...values,anchor:null});
          break;
        case 'move': {
          allowed(change,['op','clip','to']);
          const src=position(clip,clips.length);
          const dest=position(to,clips.length);
          ensureNotLocked(result,[src],'移动片段');
          const [item]=clips.splice(src,1);
          clips.splice(dest,0,item);
          break;
        }
        case 'copy': {
          allowed(change,['op','clip']);
          ensureNotLocked(result,[],'复制片段');
          const index=position(clip,clips.length);
          const clone={...clips[index]};
          delete clone.locked;
          clips.splice(index+1,0,clone);
          break;
        }
        case 'remove': {
          allowed(change,['op','clip']);
          const idx=position(clip,clips.length);
          ensureNotLocked(result,[idx],'删除片段');
          clips.splice(idx,1);
          break;
        }
        default:fail('未知的时间线操作');
      }
      result=validate(result);
    }catch(e){
      if(e.code==='INVALID'||e.code==='CONFLICT')throw new ProjectError(e.code,'第 '+(i+1)+' 条修改未应用，整组保持原样。'+e.message);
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
