// Replacement ranges live on the base source clock so a split or move keeps the sound intact.
import {ProjectError} from '../../packages/project/index.js';
import {clipTimes} from './edit-timeline.js';
import {effectsFor} from './edit-effects.js';

const check=(ok,msg,code='INVALID')=>{if(!ok)throw new ProjectError(code,msg)};
const fixed=x=>Math.round(x*1e6)/1e6;
const keys=(x,allowed)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>allowed.includes(k));
const tracked=c=>c.fx?.follow||c.fx?.mask?.track||c.fx?.stabilize;
const clock=(c,t,x)=>x===t.to?c.end:fixed(c.start+(x-t.from)*c.speed);
const total=plan=>clipTimes(plan.clips).at(-1)?.to??0;

export function normalizeOverrides(c,assets){
  if(c.visualOverrides===undefined)return {};
  check(Array.isArray(c.visualOverrides)&&c.visualOverrides.length<=64,'每段最多支持 64 个换画区间');
  const rows=[];
  let last=-1;
  for(const o of c.visualOverrides){
    const a=assets.find(a=>a.id===o?.id);
    check(a?.kind==='video'&&a.digest===o.digest,'换画来源已变化或不在本作品中','CONFLICT');
    check([o.from,o.to,o.start,o.end,o.speed,o.baseSpeed].every(Number.isFinite)&&o.from>=0&&o.from>=last&&o.to>o.from&&
      o.start>=0&&o.end>o.start&&o.end<=a.duration+.00001&&o.speed>=.5&&o.speed<=2,'换画区间重叠或超出原片');
    last=o.to;
    const from=Math.max(c.start,o.from),to=Math.min(c.end,o.to);
    if(to<=from)continue;
    check(o.baseSpeed===c.speed&&Math.abs((o.to-o.from)/c.speed-(o.end-o.start)/o.speed)<.0011,'换画片段变速需先撤销换画并重新选择范围');
    const start=fixed(o.start+(from-o.from)*o.speed/c.speed),end=fixed(o.end-(o.to-to)*o.speed/c.speed);
    const {fit='pad',focusX=.5,focusY=.5}=o;
    check(start<end&&['pad','crop','blur'].includes(fit)&&[focusX,focusY].every(x=>Number.isFinite(x)&&x>=0&&x<=1),'换画取景参数无效');
    check(!tracked(o)&&!o.fx?.voice&&!o.fx?.denoise&&!o.fx?.key,'不支持带跟踪、防抖、抠像或声音处理的换画层');
    check(o.version===undefined||Number.isSafeInteger(o.version)&&o.version>0,'来源版本无效');
    rows.push({id:a.id,digest:a.digest,from,to,start,end,speed:o.speed,baseSpeed:c.speed,
      ...(o.version&&{version:o.version}),...(fit!=='pad'&&{fit,focusX,focusY}),...effectsFor(o,a,assets)});
  }
  return rows.length?{visualOverrides:rows}:{};
}

// Both reverse lookup and search must skip the covered portions of the original.
export function visualSegments(c,t){
  if(!c.visualOverrides?.length)return [{...t,source:c}];
  const at=x=>x===c.end?t.to:fixed(t.from+(x-c.start)/c.speed);
  const result=[];
  let cursor=c.start;
  function gap(end){
    if(cursor<end)result.push({...t,from:at(cursor),to:at(end),source:{...c,start:cursor,end}});
  }
  for(const o of c.visualOverrides){
    gap(o.from);
    result.push({...t,from:at(o.from),to:at(o.to),source:o,replaced:true});
    cursor=o.to;
  }
  gap(c.end);
  return result;
}

export function picturePlan(s,spec,validate){
  const change=spec.change;
  check(keys(spec,['op','change','batch','preview'])&&keys(change,['kind','base','source','range'])&&change.kind==='picture'&&
    [undefined,'window','full'].includes(spec.preview),'只换画面请单独指定 change，不与 brief、token 或接点微调混用');
  const {base,source,range}=change;
  check(keys(base,['timeline','version'])&&Object.keys(base).length===1&&
    keys(source,['assetId','version','at'])&&Object.keys(source).length===2&&Number.isFinite(source.at)&&source.at>=0,
    '请选择一个底版、一个画面来源和来源起点');
  check(spec.batch===undefined||typeof spec.batch==='string'&&spec.batch.length>0,'批次编号无效');
  const group=s.outputs.filter(o=>o.revision===s.revision&&o.batch===spec.batch&&o.variant?.story?.groupToken);
  function draft(v){
    check(Number.isSafeInteger(v)&&v>0&&typeof spec.batch==='string'&&spec.batch&&group[v-1]&&
      group[v-1].variant.story.groupToken===group[0].variant.story.groupToken&&s.drafts?.[group[v-1].id],
      '找不到本次修订的同批版本，请核对批次和生成顺序','CONFLICT');
    return validate(s.drafts[group[v-1].id]);
  }
  const original=base.timeline===true?validate(s.plan):draft(base.version);
  const duration=total(original);
  check(Array.isArray(range)&&range.length===2&&range.every(Number.isFinite)&&range[0]>=0&&range[1]<=duration&&range[1]-range[0]>=1/30,
    '目标区间须在底版内且至少一帧');
  const [left,right]=range,at=source.at,until=fixed(at+right-left);
  check(at<=86400000,'来源起点超出可用范围');
  let donor;
  if(source.assetId!==undefined){
    const a=s.assets.find(a=>a.id===source.assetId);
    check(a?.kind==='video','请使用本作品已导入的视频');
    donor={clips:[{id:a.id,start:0,end:a.duration,speed:1}]};
  }else donor=draft(source.version);
  check(until<=total(donor),'来源还缺 '+fixed(until-total(donor))+' 秒，请缩短区间或更换来源');
  const plan=structuredClone(original),srcTimes=clipTimes(donor.clips);
  let pieces=0;
  for(const t of clipTimes(plan.clips)){
    if(t.to<=left||t.from>=right)continue;
    const c=plan.clips[t.clip-1];
    check(!tracked(c),'底版第 '+t.clip+' 段有跟踪或防抖，请先处理后再换画');
    for(const d of srcTimes){
      const a=Math.max(t.from,left,fixed(left+d.from-at)),b=Math.min(t.to,right,fixed(left+d.to-at));
      if(b<=a)continue;
      const v=donor.clips[d.clip-1],asset=s.assets.find(x=>x.id===v.id);
      check(asset?.kind==='video'&&!tracked(v)&&!v.visualOverrides?.length,'来源第 '+d.clip+' 段不是普通视频或已有跟踪、防抖、嵌套换画');
      const from=clock(c,t,a),to=clock(c,t,b);
      check(!c.visualOverrides?.some(o=>from<o.to&&to>o.from),'底版第 '+t.clip+' 段已有重叠换画，请先撤销或调整区间');
      const {voice,denoise,...fx}=v.fx??{};
      (c.visualOverrides??=[]).push({from,to,baseSpeed:c.speed,id:v.id,digest:asset.digest,
        start:clock(v,d,fixed(at+a-left)),end:clock(v,d,fixed(at+b-left)),speed:v.speed,
        fit:v.fit,focusX:v.focusX,focusY:v.focusY,fx,version:source.version});
      pieces++;
    }
    c.visualOverrides.sort((a,b)=>a.from-b.from);
  }
  check(pieces>0,'未找到可替换画面');
  const window=(a,b)=>({start:Math.max(0,fixed(a-1.5)),end:Math.min(duration,fixed(b+1.5))});
  const span=window(left,right);
  const windows=spec.preview==='full'?[{start:0,end:duration}]:span.end-span.start>12?[window(left,left),window(right,right)]:[span];
  const candidate=validate(plan);
  const protectedPlan=p=>JSON.stringify({...p,clips:p.clips.map(({visualOverrides,...c})=>c)});
  check(protectedPlan(candidate)===protectedPlan(original),'换画会影响底版声音或字幕，已停止','CONFLICT');
  return {original,candidate,summary:{base,range,source,sourceEnd:until,duration,pieces,windows,
    ...(spec.batch&&{batch:spec.batch}),...(windows.length>1&&{middleUnseen:true}),
    preserved:['原声','配乐','字幕','画中画','画幅','整片调色','时长'],
    note:'已核对计划。口型与接点需看片判断，原片烧入文字随画面保留。'}};
}

export function windowPlan(full,w,validate){
  const clips=[],audio=[];
  for(const t of clipTimes(full.clips)){
    const a=Math.max(t.from,w.start),b=Math.min(t.to,w.end);
    if(a>=b)continue;
    const c=full.clips[t.clip-1];
    check(!tracked(c)||a===t.from&&b===t.to,'窗口截断跟踪或防抖片段，请使用完整试播');
    const part={...c,start:clock(c,t,a),end:clock(c,t,b)};
    check(part.end-part.start>=.039999,'窗口边界留下不足 0.04 秒的片段，请使用完整试播');
    clips.push(part);
    audio.push({clip:c,offset:fixed(a-t.from),duration:(c.end-c.start)/c.speed});
  }
  return {plan:validate({...full,clips}),audio};
}
