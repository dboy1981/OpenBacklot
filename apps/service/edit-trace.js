import {ProjectError} from '../../packages/project/index.js';
import {visualSegments} from './edit-picture.js';
import {clipTimes} from './edit-timeline.js';
const ms=n=>Math.round(n*1000)/1000;

// Resolve the plan that actually produced this export. A candidate cut may
// have different timings from both its base revision and the current timeline.
export function outputPlan(state,id,optional=false){
  const output=id==null?null:state.outputs.find(o=>o.id===id);
  if(id!=null&&!output)throw new ProjectError('NOT_FOUND','请指定导出版本编号，或省略编号查看当前时间线');
  const plan=!output?state.plan:output.variant?state.drafts?.[id]:
    state.history.find(h=>h.revision===output.revision)?.plan;
  if(!plan){
    if(optional)return null;
    throw new ProjectError('CONFLICT','缺少该版本的剪辑记录，无法从当前时间线推断');
  }
  return {plan,output};
}
export function traceRange(state,{id,start,end,at,offset=0,count=12},optional=false){
  const source=outputPlan(state,id,optional);
  if(!source)return null;
  const {plan,output}=source;
  const times=clipTimes(plan.clips);
  const duration=times.at(-1)?.to??0;
  if(at!==undefined){
    if(start!==undefined||end!==undefined||!Number.isFinite(at)||at<0||at>(output?.duration??duration))
      throw new ProjectError('INVALID','播放头超出范围或同时指定了区间');
    start=ms(Math.max(0,at-.5));
    end=ms(Math.min(duration,at+.5));
  }
  if(start===undefined)start=0;
  if(end===undefined)end=duration;
  if(optional)end=Math.min(end,duration);
  if(!(Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&end>start&&end<=duration&&
    Number.isSafeInteger(offset)&&offset>=0&&Number.isInteger(count)&&count>=1&&count<=40)){
    if(optional)return null;
    throw new ProjectError('INVALID','请在时间线内选择有效起止秒数，分页每次 1–40 段');
  }
  const hits=times.flatMap(t=>visualSegments(plan.clips[t.clip-1],t)).filter(t=>t.to>start&&t.from<end);
  const parts=hits.slice(offset,offset+count).map(t=>{
    const c=t.source,base=plan.clips[t.clip-1],asset=state.assets.find(a=>a.id===c.id);
    const from=Math.max(t.from,start),to=Math.min(t.to,end);
    const pos=x=>x===t.to?c.end:ms(Math.min(c.end,c.start+(x-t.from)*c.speed));
    return {clip:t.clip,id:c.id,name:asset?.name,kind:asset?.kind,from,to,
      ...(asset?.kind==='video'?{sourceStart:pos(from),sourceEnd:pos(to),speed:c.speed}:{}),
      ...(base.picture&&{picture:base.picture}),
      ...(base.visualOverrides&&{visual:{id:c.id,replaced:!!t.replaced,version:c.version},
        audio:{id:base.id,name:state.assets.find(a=>a.id===base.id)?.name,sourceStart:ms(base.start+(from-times[t.clip-1].from)*base.speed),
          sourceEnd:ms(base.start+(to-times[t.clip-1].from)*base.speed),speed:base.speed,volume:base.volume,
          hasAudio:state.assets.find(a=>a.id===base.id)?.hasAudio},
        music:plan.music,subtitle:plan.subtitle?{id:plan.subtitle,mode:plan.subtitleMode,anchor:base.anchor}:null}),
      ...(c.fit&&{fit:c.fit,focusX:c.focusX,focusY:c.focusY})};
  });
  return {outputId:id,revision:output?.revision??state.revision,duration,start,end,total:hits.length,parts,
    ...(offset+count<hits.length&&{nextOffset:offset+count})};
}
