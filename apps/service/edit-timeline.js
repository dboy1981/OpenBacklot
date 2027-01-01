// Positions in an edit request refer to the current cut, not to source time.
// A revision check at the storage boundary protects the entire batch.
import {randomUUID} from 'node:crypto';
import {ProjectError} from '../../packages/project/index.js';
import {clipOutputDuration,outputToSourceTime,sourceToOutputTime} from '../../packages/media/speed-ramp.js';
import {computeTransitionOverlaps} from '../../packages/media/effects-library.js';

const fail=msg=>{throw new ProjectError('INVALID',msg)};
const EPS=1e-3;
const ms=t=>Math.round(t*1000)/1000;
const span=c=>clipOutputDuration(c);
const TIMING_FIELDS=new Set(['start','end','speed','speedCurve','transitionIn']);
const hasTimelineLayers=plan=>Boolean(plan?.sfxCues?.length||plan?.callouts?.length||plan?.motionOverlays?.length);
const sfxTag=q=>`${q.kind} @ ${ms(q.at)}s`;
const calloutTag=c=>`「${String(c.title||'').slice(0,12)}${String(c.title||'').length>12?'…':''}」`;
const overlayTag=o=>`动效层 ${o.spec?.template||String(o.id||'').slice(0,8)} @ ${ms(o.start)}–${ms(o.end)}s`;

function ownerStart(times,t){
  const k=times.findLastIndex(it=>t>=it.from-EPS);
  return k<0?0:k;
}
function ownerEnd(times,ts,te){
  const sk=ownerStart(times,ts);
  if(te<=ts+EPS)return sk;
  const k=times.findLastIndex(it=>te>it.from+EPS);
  return k<sk?sk:k;
}

function clipOutToSrc(clip,localOut){
  const srcLen=Math.max(0,(Number(clip.end)||0)-(Number(clip.start)||0));
  if(clip.speedCurve?.points?.length)return clip.start+outputToSourceTime(clip.speedCurve,srcLen,localOut);
  return clip.start+localOut*(Number(clip.speed)||1);
}
function clipSrcToOut(clip,srcSec){
  const srcLen=Math.max(0,(Number(clip.end)||0)-(Number(clip.start)||0));
  if(clip.speedCurve?.points?.length)return sourceToOutputTime(clip.speedCurve,srcLen,srcSec-clip.start);
  return (srcSec-clip.start)/(Number(clip.speed)||1);
}

function mapInClip(oldClip,oldT,newClip,newT,t,{keepEntry=false,proportional=false}={}){
  const oldDur=Math.max(0,oldT.to-oldT.from);
  const newDur=Math.max(0,newT.to-newT.from);
  const local=t-oldT.from;
  if(proportional&&oldDur>EPS){
    const frac=Math.max(0,Math.min(1,local/oldDur));
    return {time:newT.from+frac*newDur,outOfTrim:false};
  }
  const sameTiming=
    Math.abs((oldClip.start??0)-(newClip.start??0))<=EPS&&
    Math.abs((oldClip.end??0)-(newClip.end??0))<=EPS&&
    (oldClip.speed??1)===(newClip.speed??1)&&
    !oldClip.speedCurve&&!newClip.speedCurve;
  if(sameTiming){
    return {time:newT.from+Math.max(0,Math.min(newDur,local)),outOfTrim:false};
  }
  if(keepEntry&&local<=EPS)return {time:newT.from,outOfTrim:false};
  const clampedLocal=Math.max(0,Math.min(oldDur,local));
  const srcSec=clipOutToSrc(oldClip,clampedLocal);
  if(srcSec<newClip.start-EPS)return {time:newT.from,outOfTrim:true};
  if(srcSec>newClip.end+EPS)return {time:newT.to,outOfTrim:true};
  const s=Math.max(newClip.start,Math.min(newClip.end,srcSec));
  return {time:newT.from+clipSrcToOut(newClip,s),outOfTrim:false};
}

function keptSpans(start,end,cuts){
  const out=[];
  for(const cut of cuts){
    if(cut.start>=end)break;
    if(cut.end<=start)continue;
    if(start<cut.start)out.push({start,end:cut.start});
    start=Math.max(start,cut.end);
  }
  if(start<end)out.push({start,end});
  return out;
}

function sliceOverlayRanges(overlay,cuts){
  const spans=overlay.sourceRanges??[{start:0,end:ms(overlay.end-overlay.start)}];
  let cursor=overlay.start;
  return spans.flatMap(s=>{
    const from=cursor;
    cursor=ms(from+s.end-s.start);
    return keptSpans(from,cursor,cuts).map(r=>({
      start:ms(s.start+r.start-from),
      end:ms(s.start+r.end-from)
    }));
  }).filter(r=>r.end>r.start);
}

function trimSourceRangesToDuration(ranges,targetDur){
  const out=[];
  let rem=ms(targetDur);
  for(const r of ranges){
    if(rem<=EPS)break;
    const len=ms(r.end-r.start);
    if(len<=rem+EPS){
      out.push({...r});
      rem=ms(rem-len);
    }else{
      out.push({start:r.start,end:ms(r.start+rem)});
      rem=0;
    }
  }
  return out.filter(r=>r.end>r.start);
}

function fitOverlay(o,nextStart,nextEnd,{cutSpans=null}={}){
  const outStart=Math.max(0,ms(nextStart));
  const outEnd=ms(nextEnd);
  const newDur=ms(outEnd-outStart);
  const oldDur=ms(o.end-o.start);
  if(newDur<=0.04)return null;
  const next={...o,start:outStart,end:outEnd};
  if(Math.abs(newDur-oldDur)<0.002)return next;
  if(cutSpans){
    const ranges=sliceOverlayRanges(o,cutSpans);
    const sum=ms(ranges.reduce((n,r)=>n+(r.end-r.start),0));
    if(ranges.length&&Math.abs(sum-newDur)<0.002){
      next.sourceRanges=ranges;
      return next;
    }
  }
  if(Array.isArray(o.sourceRanges)){
    const sum=ms(o.sourceRanges.reduce((n,r)=>n+(r.end-r.start),0));
    if(newDur<=sum+0.001){
      const trimmed=trimSourceRangesToDuration(o.sourceRanges,newDur);
      const tSum=ms(trimmed.reduce((n,r)=>n+(r.end-r.start),0));
      if(trimmed.length&&Math.abs(tSum-newDur)<0.002)next.sourceRanges=trimmed;
      else delete next.sourceRanges;
    }else{
      delete next.sourceRanges;
    }
  }
  return next;
}

function pushWarn(warnings,msg){
  if(Array.isArray(warnings))warnings.push(msg);
}

function syncLayersAfterCut(result,start,end,warnings){
  const removed=ms(end-start);
  const shift=t=>ms(t<=start?t:t>=end?t-removed:start);
  const cuts=[{start,end}];
  if(Array.isArray(result.sfxCues)&&result.sfxCues.length){
    const dropped=[];
    const next=[];
    for(const q of result.sfxCues){
      if(q.at>=start-EPS&&q.at<end-EPS){dropped.push(sfxTag(q));continue}
      next.push(q.at>=end-EPS?{...q,at:Math.max(0,ms(q.at-removed))}:q);
    }
    if(next.length)result.sfxCues=next; else delete result.sfxCues;
    if(dropped.length)pushWarn(warnings,`裁切 ${ms(start)}–${ms(end)}s 已移除区间内音效：${dropped.join('、')}`);
  }
  if(Array.isArray(result.callouts)&&result.callouts.length){
    const dropped=[],trimmed=[],next=[];
    for(const c of result.callouts){
      const touched=c.start<end-EPS&&c.end>start+EPS;
      const ns=shift(c.start),ne=shift(c.end);
      if(ne-ns<=0.04){dropped.push(calloutTag(c));continue}
      if(touched)trimmed.push(calloutTag(c));
      next.push({...c,start:Math.max(0,ns),end:ne});
    }
    if(next.length)result.callouts=next; else delete result.callouts;
    if(dropped.length)pushWarn(warnings,`裁切 ${ms(start)}–${ms(end)}s 已移除区间内弹卡：${dropped.join('、')}`);
    if(trimmed.length)pushWarn(warnings,`裁切 ${ms(start)}–${ms(end)}s 已截短跨区间弹卡，请核对：${trimmed.join('、')}`);
  }
  if(Array.isArray(result.motionOverlays)&&result.motionOverlays.length){
    const dropped=[],trimmed=[],next=[];
    for(const o of result.motionOverlays){
      const touched=o.start<end-EPS&&o.end>start+EPS;
      const ns=shift(o.start),ne=shift(o.end);
      const fitted=fitOverlay(o,ns,ne,{cutSpans:touched?cuts:null});
      if(!fitted){dropped.push(overlayTag(o));continue}
      if(touched)trimmed.push(overlayTag(o));
      next.push(fitted);
    }
    if(next.length)result.motionOverlays=next; else delete result.motionOverlays;
    if(dropped.length)pushWarn(warnings,`裁切 ${ms(start)}–${ms(end)}s 已移除区间内动效层：${dropped.join('、')}`);
    if(trimmed.length)pushWarn(warnings,`裁切 ${ms(start)}–${ms(end)}s 已截短跨区间动效层，请核对：${trimmed.join('、')}`);
  }
}

function groupByClip(entries){
  const map=new Map();
  for(const e of entries){
    if(!map.has(e.clip))map.set(e.clip,[]);
    map.get(e.clip).push(e.label);
  }
  return map;
}

function syncTimelineLayers(result,beforeClips,beforeTimes,afterClips,afterTimes,spec,warnings){
  if(!hasTimelineLayers(result)||!beforeTimes.length||!afterTimes.length)return;
  if(spec.kind==='cut'){
    syncLayersAfterCut(result,spec.start,spec.end,warnings);
    return;
  }
  const {oldToNew,removedIndex=-1,proportionalClips=null}=spec;
  const oldTotal=beforeTimes.at(-1).to;
  const newTotal=afterTimes.at(-1).to;
  const isProp=idx=>Boolean(proportionalClips?.has(idx));
  const droppedSfx=[],trimmedOutSfx=[];

  if(Array.isArray(result.sfxCues)&&result.sfxCues.length){
    const next=[];
    for(const q of result.sfxCues){
      const k=ownerStart(beforeTimes,q.at);
      const nk=oldToNew[k];
      if(nk<0){droppedSfx.push(sfxTag(q));continue}
      const m=mapInClip(beforeClips[k],beforeTimes[k],afterClips[nk],afterTimes[nk],q.at,{keepEntry:true,proportional:isProp(k)});
      if(m.outOfTrim){trimmedOutSfx.push({clip:k,label:sfxTag(q)});continue}
      next.push({...q,at:Math.max(0,ms(m.time))});
    }
    if(next.length)result.sfxCues=next; else delete result.sfxCues;
  }

  const syncSpanList=(items,labelOf,{isOverlay=false}={})=>{
    const dropped=[],trimmed=[],trimDropped=[],trimShortened=[],reordered=[],next=[];
    const removedSpan=removedIndex>=0?[{start:beforeTimes[removedIndex].from,end:beforeTimes[removedIndex].to}]:null;
    for(const item of items){
      const ts=item.start,te=item.end;
      const fullTail=te>oldTotal+EPS;
      const sk=ownerStart(beforeTimes,ts);
      const ek=ownerEnd(beforeTimes,ts,te);
      const nsk=oldToNew[sk],nek=oldToNew[ek];
      if(nsk<0&&nek<0){dropped.push(labelOf(item));continue}

      let ns,ne,touchedRemove=false,touchedTrim=false,trimClip=sk,didReorder=false;
      if(nsk<0){
        const firstSurv=oldToNew.slice(sk+1,ek+1).find(x=>x>=0);
        ns=afterTimes[firstSurv].from;
        ne=fullTail?te:mapInClip(beforeClips[ek],beforeTimes[ek],afterClips[nek],afterTimes[nek],te,{proportional:isProp(ek)}).time;
        touchedRemove=true;
      }else if(nek<0){
        ns=mapInClip(beforeClips[sk],beforeTimes[sk],afterClips[nsk],afterTimes[nsk],ts,{proportional:isProp(sk)}).time;
        let lastSurv=nsk;
        for(let idx=ek-1;idx>=sk;idx--){if(oldToNew[idx]>=0){lastSurv=oldToNew[idx];break}}
        ne=afterTimes[lastSurv].to;
        touchedRemove=true;
      }else{
        const mStart=mapInClip(beforeClips[sk],beforeTimes[sk],afterClips[nsk],afterTimes[nsk],ts,{proportional:isProp(sk)});
        const mEnd=fullTail?{time:te,outOfTrim:false}:mapInClip(beforeClips[ek],beforeTimes[ek],afterClips[nek],afterTimes[nek],te,{proportional:isProp(ek)});
        ns=mStart.time;
        ne=mEnd.time;
        if(mStart.outOfTrim||mEnd.outOfTrim){
          touchedTrim=true;
          trimClip=mEnd.outOfTrim?ek:sk;
        }
        if(sk<ek&&(nsk>nek||ne<=ns+0.04)){
          const dur=Math.max(0.1,te-ts);
          ne=Math.min(newTotal,ns+dur);
          if(ne-ns<=0.04){ns=Math.max(0,newTotal-dur);ne=newTotal}
          didReorder=true;
        }
      }

      if(ne-ns<=0.04){
        if(touchedRemove)dropped.push(labelOf(item));
        else if(touchedTrim)trimDropped.push({clip:trimClip,label:labelOf(item)});
        continue;
      }
      const cutSpans=isOverlay&&removedSpan&&sk<=removedIndex&&ek>=removedIndex?removedSpan:null;
      const out=isOverlay?fitOverlay(item,ns,ne,{cutSpans}):{...item,start:Math.max(0,ms(ns)),end:ms(ne)};
      if(!out){
        if(touchedRemove)dropped.push(labelOf(item));
        else if(touchedTrim)trimDropped.push({clip:trimClip,label:labelOf(item)});
        continue;
      }
      if(touchedRemove)trimmed.push(labelOf(item));
      else if(touchedTrim)trimShortened.push({clip:trimClip,label:labelOf(item)});
      if(didReorder)reordered.push(labelOf(item));
      next.push(out);
    }
    return {next,dropped,trimmed,trimDropped,trimShortened,reordered};
  };

  let calloutRes=null,overlayRes=null;
  if(Array.isArray(result.callouts)&&result.callouts.length){
    calloutRes=syncSpanList(result.callouts,calloutTag);
    if(calloutRes.next.length)result.callouts=calloutRes.next; else delete result.callouts;
  }
  if(Array.isArray(result.motionOverlays)&&result.motionOverlays.length){
    overlayRes=syncSpanList(result.motionOverlays,overlayTag,{isOverlay:true});
    if(overlayRes.next.length)result.motionOverlays=overlayRes.next; else delete result.motionOverlays;
  }

  if(removedIndex>=0){
    const tag=`第 ${removedIndex+1} 段`;
    if(droppedSfx.length)pushWarn(warnings,`${tag}已删除，随该段移除 ${droppedSfx.length} 条音效：${droppedSfx.join('、')}`);
    if(calloutRes?.dropped.length)pushWarn(warnings,`${tag}已删除，随该段移除 ${calloutRes.dropped.length} 条弹卡：${calloutRes.dropped.join('、')}`);
    if(calloutRes?.trimmed.length)pushWarn(warnings,`${tag}已删除，跨段弹卡已截短，请核对：${calloutRes.trimmed.join('、')}`);
    if(overlayRes?.dropped.length)pushWarn(warnings,`${tag}已删除，随该段移除 ${overlayRes.dropped.length} 个动效层：${overlayRes.dropped.join('、')}`);
    if(overlayRes?.trimmed.length)pushWarn(warnings,`${tag}已删除，跨段动效层已截短，请核对：${overlayRes.trimmed.join('、')}`);
  }
  for(const [k,labels] of groupByClip(trimmedOutSfx)){
    pushWarn(warnings,`第 ${k+1} 段裁剪后，移除落在裁掉区间内的音效：${labels.join('、')}`);
  }
  if(calloutRes){
    for(const [k,labels] of groupByClip(calloutRes.trimDropped))pushWarn(warnings,`第 ${k+1} 段裁剪后，移除落在裁掉区间内的弹卡：${labels.join('、')}`);
    for(const [k,labels] of groupByClip(calloutRes.trimShortened))pushWarn(warnings,`第 ${k+1} 段裁剪后，弹卡已截短，请核对：${labels.join('、')}`);
    if(calloutRes.reordered.length)pushWarn(warnings,`跨片段弹卡所跨片段顺序已变，已保留原时长，请核对位置：${calloutRes.reordered.join('、')}`);
  }
  if(overlayRes){
    for(const [k,labels] of groupByClip(overlayRes.trimDropped))pushWarn(warnings,`第 ${k+1} 段裁剪后，移除落在裁掉区间内的动效层：${labels.join('、')}`);
    for(const [k,labels] of groupByClip(overlayRes.trimShortened))pushWarn(warnings,`第 ${k+1} 段裁剪后，动效层已截短，请核对：${labels.join('、')}`);
    if(overlayRes.reordered.length)pushWarn(warnings,`跨片段动效层所跨片段顺序已变，已保留原时长，请核对位置：${overlayRes.reordered.join('、')}`);
  }
}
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

export function patchPlan(plan,changes,validate,assets=[],warnings=null){
  if(!Array.isArray(changes)||!changes.length||changes.length>100)fail('每次请提供 1–100 条剪辑指令');
  let result=structuredClone(plan);
  const assetOf=id=>assets.find(a=>a.id===id);
  for(const [i,change] of changes.entries()){
    try{
      const {op,clip,to,...values}=change??{};
      const clips=result.clips;
      const beforeClips=hasTimelineLayers(result)?structuredClone(clips):null;
      const beforeTimes=beforeClips?clipTimes(beforeClips):null;
      let syncSpec=null;
      switch(op){
        case 'cut':
          allowed(change,['op','start','end']);
          ensureNotLocked(result,[],'删减片段');
          if(!(values.end>values.start))fail('删除区间的结束时间须晚于开始时间');
          result.clips=spliceTime(clips,values.start,values.end);
          if(beforeClips)syncSpec={kind:'cut',start:values.start,end:values.end};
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
          if(beforeClips&&keys.some(k=>TIMING_FIELDS.has(k))){
            syncSpec={kind:'clips',oldToNew:beforeClips.map((_,k)=>k)};
          }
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
          if(beforeClips&&'speed' in propPatch){
            syncSpec={kind:'clips',oldToNew:beforeClips.map((_,k)=>k)};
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
          const proportionalClips=new Set();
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
          for(const {c,idx} of unlocked){
            const item=assetOf(c.id);
            if(item?.kind==='image'){
              c.end=ms(c.start+(c.end-c.start)/factor);
              proportionalClips.add(idx);
            }else{
              c.speed=ms((c.speed??1)*factor);
            }
          }
          if(beforeClips&&Math.abs(factor-1)>EPS){
            syncSpec={kind:'clips',oldToNew:beforeClips.map((_,k)=>k),proportionalClips};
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
        case 'insert': {
          allowed(change,['op','id','to','start','end','speed','speedCurve','volume','fadeIn','fadeOut','picture','pictureRect','fit','focusX','focusY','fx','transitionIn','cameraMotion','keyframes','vfx','locked']);
          ensureNotLocked(result,[],'插入片段');
          const pos=position(to??clips.length+1,clips.length+1);
          clips.splice(pos,0,{...values,anchor:null});
          if(beforeClips)syncSpec={kind:'clips',oldToNew:beforeClips.map((_,k)=>(k<pos?k:k+1))};
          break;
        }
        case 'move': {
          allowed(change,['op','clip','to']);
          const src=position(clip,clips.length);
          const dest=position(to,clips.length);
          ensureNotLocked(result,[src],'移动片段');
          const [item]=clips.splice(src,1);
          clips.splice(dest,0,item);
          if(beforeClips&&src!==dest){
            const order=beforeClips.map((_,k)=>k);
            const [m]=order.splice(src,1);
            order.splice(dest,0,m);
            const oldToNew=Array(beforeClips.length).fill(-1);
            order.forEach((oldIdx,newIdx)=>{oldToNew[oldIdx]=newIdx});
            syncSpec={kind:'clips',oldToNew};
          }
          break;
        }
        case 'copy': {
          allowed(change,['op','clip']);
          ensureNotLocked(result,[],'复制片段');
          const index=position(clip,clips.length);
          const clone={...clips[index]};
          delete clone.locked;
          clips.splice(index+1,0,clone);
          if(beforeClips)syncSpec={kind:'clips',oldToNew:beforeClips.map((_,k)=>(k<=index?k:k+1))};
          break;
        }
        case 'remove': {
          allowed(change,['op','clip']);
          const idx=position(clip,clips.length);
          ensureNotLocked(result,[idx],'删除片段');
          clips.splice(idx,1);
          if(beforeClips)syncSpec={kind:'clips',oldToNew:beforeClips.map((_,k)=>(k<idx?k:k===idx?-1:k-1)),removedIndex:idx};
          break;
        }
        default:fail('未知的时间线操作');
      }
      result=validate(result);
      if(syncSpec&&beforeClips){
        syncTimelineLayers(result,beforeClips,beforeTimes,result.clips,clipTimes(result.clips),syncSpec,warnings);
        result=validate(result);
      }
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

const DIFF_CLIP_KEYS=['id','start','end','speed','speedCurve','volume','fadeIn','fadeOut','fit','focusX','focusY','picture','pictureRect','fx','transitionIn','cameraMotion','keyframes','vfx'];
const clipPayload=c=>{
  const out={};
  for(const k of DIFF_CLIP_KEYS){
    if(c?.[k]!==undefined)out[k]=c[k];
  }
  return out;
};
const clipSig=c=>JSON.stringify(clipPayload(c));
const sameJson=(a,b)=>JSON.stringify(a??null)===JSON.stringify(b??null);

function summarizeClipDiff(before,after){
  const tags=[];
  if(!sameJson(before.start,after.start)||!sameJson(before.end,after.end))tags.push('起止时间');
  if(!sameJson(before.speed,after.speed)||!sameJson(before.speedCurve,after.speedCurve))tags.push('变速');
  if(!sameJson(before.volume,after.volume)||!sameJson(before.fadeIn,after.fadeIn)||!sameJson(before.fadeOut,after.fadeOut))tags.push('音量');
  if(!sameJson(before.fit,after.fit)||!sameJson(before.focusX,after.focusX)||!sameJson(before.focusY,after.focusY)||!sameJson(before.picture,after.picture)||!sameJson(before.pictureRect,after.pictureRect))tags.push('构图/画中画');
  if(!sameJson(before.fx,after.fx)||!sameJson(before.vfx,after.vfx))tags.push('特效/抠像');
  if(!sameJson(before.transitionIn,after.transitionIn))tags.push('转场');
  if(!sameJson(before.cameraMotion,after.cameraMotion)||!sameJson(before.keyframes,after.keyframes))tags.push('运镜');
  return tags.length?tags.join('、'):'参数调整';
}

const SETTING_DIFF_LABELS=[
  ['ratio','画幅'],
  ['grade','调色'],
  ['music','配乐'],
  ['subtitle','字幕'],
  ['captionStyle','字幕样式'],
  ['narration','旁白'],
  ['layers','叠层'],
  ['motionOverlays','动效层'],
  ['callouts','弹卡']
];

export function diffAgentChanges(basePlan,agentPlan,currentPlan=agentPlan){
  if(!basePlan||!agentPlan||!currentPlan)return null;
  const baseClips=Array.isArray(basePlan.clips)?basePlan.clips:[];
  const agentClips=Array.isArray(agentPlan.clips)?agentPlan.clips:[];
  const curClips=Array.isArray(currentPlan.clips)?currentPlan.clips:[];

  // Pair identical clips 1-to-1 first so untouched clips are never flagged.
  const usedBase=new Set();
  const agentMatchedBase=new Array(agentClips.length).fill(-1);
  for(let i=0;i<agentClips.length;i++){
    const sig=clipSig(agentClips[i]);
    let match=-1;
    for(let j=0;j<baseClips.length;j++){
      if(!usedBase.has(j)&&clipSig(baseClips[j])===sig){match=j;break;}
    }
    if(match>=0){usedBase.add(match);agentMatchedBase[i]=match;}
  }

  // Pair remaining same-asset clips by closest source interval overlap/distance.
  const agentEntries=[];
  for(let i=0;i<agentClips.length;i++){
    if(agentMatchedBase[i]>=0)continue;
    const ac=agentClips[i];
    let best=-1,bestScore=-Infinity;
    for(let j=0;j<baseClips.length;j++){
      if(usedBase.has(j)||baseClips[j].id!==ac.id)continue;
      const bc=baseClips[j];
      const overlap=Math.max(0,Math.min(ac.end,bc.end)-Math.max(ac.start,bc.start));
      const dist=Math.abs((ac.start??0)-(bc.start??0))+Math.abs((ac.end??0)-(bc.end??0));
      const score=overlap*10-dist-Math.abs(i-j)*0.05;
      if(score>bestScore){bestScore=score;best=j;}
    }
    if(best>=0){
      usedBase.add(best);
      agentEntries.push({
        agentIndex:i,
        sig:clipSig(ac),
        kind:'modified',
        summary:summarizeClipDiff(baseClips[best],ac),
        beforeClip:clipPayload(baseClips[best])
      });
    }else{
      agentEntries.push({
        agentIndex:i,
        sig:clipSig(ac),
        kind:'added',
        summary:'新增片段'
      });
    }
  }

  const removedCount=Math.max(0,baseClips.length-usedBase.size);

  // Project onto currentPlan: if the user already modified or reverted a clip,
  // it drops out of the unreviewed AI diff automatically.
  const remaining=[...agentEntries];
  const clips=[];
  for(let idx=0;idx<curClips.length;idx++){
    const sig=clipSig(curClips[idx]);
    const hit=remaining.findIndex(item=>item.sig===sig);
    if(hit>=0){
      const [entry]=remaining.splice(hit,1);
      clips.push({
        index:idx,
        kind:entry.kind,
        summary:entry.summary,
        ...(entry.beforeClip?{beforeClip:entry.beforeClip}:{})
      });
    }
  }

  const settingsChanged=[];
  for(const [key,label] of SETTING_DIFF_LABELS){
    if(!sameJson(basePlan[key],agentPlan[key])&&sameJson(currentPlan[key],agentPlan[key])){
      settingsChanged.push({key,label});
    }
  }

  const stillRemoved=removedCount>0&&curClips.length<baseClips.length?removedCount:0;
  if(!clips.length&&!stillRemoved&&!settingsChanged.length)return null;
  return {clips,removedCount:stillRemoved,settingsChanged};
}
