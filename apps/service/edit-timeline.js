// Positions in an edit request refer to the current cut, not to source time.
// A revision check at the storage boundary protects the entire batch.
import {randomUUID} from 'node:crypto';
import {ProjectError} from '../../packages/project/index.js';
import {clipOutputDuration} from '../../packages/media/speed-ramp.js';
import {computeTransitionOverlaps} from '../../packages/media/effects-library.js';

const fail=msg=>{throw new ProjectError('INVALID',msg)};
const ms=t=>Math.round(t*1000)/1000;
const span=c=>clipOutputDuration(c);
const allowed=(obj,keys)=>{
  if(!obj||typeof obj!=='object'||Array.isArray(obj)||Object.keys(obj).some(k=>!keys.includes(k)))
    fail('剪辑指令字段无效，请核对操作和参数');
};
const position=(n,len)=>{
  if(!Number.isInteger(n)||n<1||n>len)fail('片段序号超出范围，从 1 开始');
  return n-1;
};

export function clipTimes(clips){
  const durs=clips.map(span);
  const overlaps=computeTransitionOverlaps(clips,durs);
  let t=0;
  return clips.map((c,i)=>{
    const overlapIn=overlaps[i]??0;
    const from=ms(Math.max(0,t-overlapIn));
    t=from+durs[i];
    return {clip:i+1,from,to:ms(t),...(overlapIn?{transitionOverlapIn:overlapIn}:{})};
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
          allowed(change,['op','clip','start','end','volume','speed','speedCurve','fadeIn','fadeOut','picture','pictureRect','fit','focusX','focusY','fx','transitionIn','cameraMotion','keyframes','vfx','locked']);
          const idx=position(clip,clips.length);
          const keys=Object.keys(values);
          if('locked' in values&&typeof values.locked!=='boolean')fail('locked 须为布尔值');
          const toggleLockOnly=keys.length===1&&keys[0]==='locked';
          if(result.lockedTrack&&!toggleLockOnly)lockedConflict('主画面轨已锁定，请先解锁再修改片段');
          if(clips[idx].locked&&!(toggleLockOnly&&values.locked===false))
            lockedConflict('第 '+(idx+1)+' 段已锁定，请先解锁再修改');
          const target=clips[idx];
          for(const [k,v] of Object.entries(values)){
            if(k==='locked'&&v===false)delete target.locked;
            else if(v===null&&['transitionIn','speedCurve','cameraMotion','keyframes','vfx','fx','picture','pictureRect'].includes(k))delete target[k];
            else target[k]=v;
          }
          if(!target.picture)delete target.pictureRect;
          break;
        }
        case 'set_all': {
          allowed(change,['op','assetId','kind','clips','volume','speed','fadeIn','fadeOut','fit','focusX','focusY','cameraMotion','keyframes','vfx','shiftX','shiftY','scale','captionPosition']);
          if(result.lockedTrack)lockedConflict('主画面轨已锁定，请先解锁再批量修改片段');
          const {assetId,kind,clips:clipFilter,shiftX,shiftY,scale,captionPosition,...propPatch}=values;
          const hasShift=shiftX!==undefined||shiftY!==undefined||scale!==undefined;
          if(hasShift&&'keyframes' in propPatch)fail('set_all 不能同时传 shiftX/shiftY/scale 与 keyframes');
          if(kind!==undefined&&!['video','image'].includes(kind))fail('set_all.kind 须为 video 或 image');
          if(assetId!==undefined&&typeof assetId!=='string')fail('set_all.assetId 须为有效素材编号');
          let indexSet=null;
          if(clipFilter!==undefined){
            if(!Array.isArray(clipFilter)||!clipFilter.length)fail('set_all.clips 须为非空片段序号数组');
            indexSet=new Set(clipFilter.map(idx=>position(idx,clips.length)));
          }
          let synthesizedKeyframes;
          if(hasShift){
            if(shiftX===null&&shiftY===null&&(scale===null||scale===undefined)){
              synthesizedKeyframes=null;
            }else{
              const sx=shiftX==null?0:Number(shiftX);
              const sy=shiftY==null?0:Number(shiftY);
              const sc=scale==null?1:Number(scale);
              if(!Number.isFinite(sx)||sx<-0.5||sx>0.5)fail('set_all.shiftX 须在 -0.5 至 0.5 之间');
              if(!Number.isFinite(sy)||sy<-0.5||sy>0.5)fail('set_all.shiftY 须在 -0.5 至 0.5 之间');
              if(!Number.isFinite(sc)||sc<0.5||sc>2.5)fail('set_all.scale 须在 0.5 至 2.5 之间');
              synthesizedKeyframes=[
                {t:0,x:ms(sx),y:ms(sy),scale:ms(sc)},
                {t:1,x:ms(sx),y:ms(sy),scale:ms(sc)}
              ];
            }
          }
          const matched=[];
          for(let idx=0;idx<clips.length;idx++){
            const c=clips[idx];
            if(c.locked)continue;
            if(indexSet&&!indexSet.has(idx))continue;
            if(assetId!==undefined&&c.id!==assetId)continue;
            if(kind!==undefined){
              const item=assetOf(c.id);
              if(!item||item.kind!==kind)continue;
            }
            matched.push(c);
          }
          if(!matched.length)lockedConflict('没有符合条件且未锁定的片段可供批量修改');
          for(const target of matched){
            for(const [k,v] of Object.entries(propPatch)){
              if(v===null&&['cameraMotion','keyframes','vfx'].includes(k))delete target[k];
              else target[k]=v;
            }
            if(synthesizedKeyframes===null)delete target.keyframes;
            else if(synthesizedKeyframes)target.keyframes=structuredClone(synthesizedKeyframes);
          }
          if(captionPosition!==undefined){
            if(typeof captionPosition!=='string'||!['bottom','lower_third','center','top'].includes(captionPosition)){
              fail('set_all.captionPosition 须为 bottom、lower_third、center 或 top');
            }
            const curPreset=result.captionStyle?.preset;
            const preset=curPreset&&curPreset!=='none'?curPreset:(captionPosition==='center'?'neon_highlight':'brand_gold');
            result.captionStyle={...(result.captionStyle??{}),preset,position:captionPosition};
          }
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
          allowed(change,['op','ratio','music','musicStart','musicFit','musicSpeed','musicTone','sfxCues','subtitle','subtitleMode','burnCaptions','volume','ducking','grade','lut','captionStyle','callouts','motionOverlays','layers','lockedTrack']);
          if('lockedTrack' in values&&typeof values.lockedTrack!=='boolean')fail('lockedTrack 须为布尔值');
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
          if(values.layers===null){
            delete result.layers;
            delete values.layers;
          }
          if(values.lut===null){
            delete result.lut;
            delete values.lut;
          }
          if(values.sfxCues===null){
            delete result.sfxCues;
            delete values.sfxCues;
          }
          Object.assign(result,values);
          if(values.lockedTrack===false)delete result.lockedTrack;
          break;
        case 'layer_add': {
          allowed(change,['op','layer']);
          if(!values.layer||typeof values.layer!=='object'||Array.isArray(values.layer))fail('layer_add 须提供 layer 对象');
          const nextLayers=[...(result.layers??[]),{id:randomUUID(),...values.layer}];
          result.layers=nextLayers;
          break;
        }
        case 'layer_update': {
          allowed(change,['op','id','assetId','start','end','sourceStart','speed','volume','zIndex','x','y','scale','rotate','opacity','blend','mask','keyframes']);
          const {id,...layerPatch}=values;
          const idx=(result.layers??[]).findIndex(l=>l.id===id);
          if(idx<0)fail('未找到指定的叠加层');
          const updated={...result.layers[idx]};
          for(const [k,v] of Object.entries(layerPatch)){
            if(v===null&&['mask','keyframes','blend'].includes(k))delete updated[k];
            else updated[k]=v;
          }
          result.layers=result.layers.map((l,j)=>j===idx?updated:l);
          break;
        }
        case 'layer_remove': {
          allowed(change,['op','id']);
          const before=(result.layers??[]).length;
          result.layers=(result.layers??[]).filter(l=>l.id!==values.id);
          if(result.layers.length===before)fail('未找到待删除的叠加层');
          if(!result.layers.length)delete result.layers;
          break;
        }
        case 'insert':
          allowed(change,['op','id','to','start','end','speed','speedCurve','volume','fadeIn','fadeOut','picture','pictureRect','fit','focusX','focusY','fx','transitionIn','cameraMotion','keyframes','vfx','locked']);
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
