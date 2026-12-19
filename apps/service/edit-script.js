// Text edits always refer to the reviewed revision's current, mapped cues.
import {ProjectError} from '../../packages/project/index.js';
import {planOralCut} from '../../packages/production/oral-cut.js';
import {recognitionKey} from '../../packages/media/runtime/asr.js';
import {recognizer,oralAsrStatus,transcribeOral} from '../../packages/media/oral-asr.js';
import {clipTimes} from './edit-timeline.js';

const ms=n=>Math.round(n*1000)/1000;
const need=(ok,message)=>{if(!ok)throw new ProjectError('INVALID',message)};
const overlaps=(a,b)=>a.start<b.end&&a.end>b.start;

export function scriptLines(cues,duration){
  if(!cues.length)return [];
  const lines=cues.slice().sort((a,b)=>a.start-b.start||a.end-b.end);
  const {cuts,flags}=planOralCut({sources:[{id:'edit',duration,segments:lines}],
    options:{trimSilence:false,autoImages:false}});
  return lines.map((c,i)=>{
    const cut=cuts.find(r=>r.start<=c.start&&r.end>=c.end);
    const review=flags.find(r=>r.start===c.start&&r.end===c.end);
    return {line:i+1,...c,...(cut&&{suggestion:cut.reason}),...(review&&{review:review.reason})};
  });
}

export function scriptPage(lines,spec){
  const {query='',filter='all',offset=0,count=12}=spec;
  need(typeof query==='string'&&query.length<=200&&['all','suggested','review'].includes(filter),'搜索词或文稿筛选条件无效');
  need(Number.isInteger(offset)&&offset>=0&&Number.isInteger(count)&&count>=1&&count<=120,'文稿分页范围无效');
  const matches=lines.filter(c=>c.text.toLowerCase().includes(query.trim().toLowerCase())&&
    (filter==='all'||(filter==='suggested'?c.suggestion:c.review)));
  return {total:lines.length,matched:matches.length,suggested:lines.filter(c=>c.suggestion).map(c=>c.line),
    lines:matches.slice(offset,offset+count),...(!lines.length&&{asr:oralAsrStatus()})};
}

export function selectLines(lines,ids,duration){
  need(Array.isArray(ids)&&ids.length>0&&ids.length<=120&&ids.every(i=>Number.isInteger(i)&&i>=1&&i<=lines.length),
    '请按当前文稿的有效句子编号选择要剪掉的句子');
  const selected=new Set(ids);
  const ranges=[];
  for(const c of lines){
    if(!selected.has(c.line))continue;
    need(!lines.some(other=>!selected.has(other.line)&&overlaps(other,c)),'选中句子与保留句重叠，请先核对时间码');
    const last=ranges.at(-1);
    if(last&&last.end>=c.start)last.end=Math.max(last.end,c.end);
    else ranges.push({op:'cut',start:c.start,end:c.end});
  }
  const removed=ms(ranges.reduce((n,r)=>n+r.end-r.start,0));
  need(removed<duration,'不能剪掉整条时间线');
  need(ranges.length<=100,'每次最多剪掉 100 个不相连的区间');
  return {changes:ranges.reverse(),removed,count:selected.size};
}

export function replaceLineText(lines,line,text){
  need(Array.isArray(lines)&&lines.length>0,'当前时间线没有可编辑的文稿');
  need(Number.isInteger(line)&&line>=1&&line<=lines.length,'请按当前文稿的有效句子编号选择要编辑的句子');
  need(typeof text==='string'&&!/\0/.test(text),'请填写 1–500 字的文稿文字');
  const clean=text.replace(/\s*\r?\n\s*/g,' ').trim();
  need(clean.length>=1&&clean.length<=500,'每句文稿须为 1–500 字');
  const cues=lines.map((c,i)=>({start:c.start,end:c.end,text:i+1===line?clean:c.text}));
  return {cues,text:clean};
}

// Decode each audible source once. Repeated cuts reuse the same measured times.
// Ignore partial phrases at trim points rather than inventing words on a cut.
export async function recognizeTimeline(p,s,file,job,language){
  const {signal}=job.controller;
  const tool=recognizer(), status=oralAsrStatus(tool);
  if(!status.available)throw new ProjectError('ASR_UNAVAILABLE','请在「Agent 与媒体工具」配置 Whisper 和 FFmpeg，或导入带时间码的 SRT。');
  const times=clipTimes(s.plan.clips),seen=new Map(),cues=[];
  const key='edit-asr-v2-'+recognitionKey(tool)+'-'+language;
  for(const [i,c] of s.plan.clips.entries()){
    signal.throwIfAborted();
    const a=s.assets.find(a=>a.id===c.id);
    if(!a.hasAudio||!c.volume||a.kind!=='video')continue;
    job.step='本机转写 '+(i+1)+' / '+times.length;
    if(!seen.has(a.id)){
      let report=p.media.measurement(a.digest,key);
      if(!report){
        try{
          const result=await transcribeOral(file(a.id),{signal,language,tool});
          report={segments:result.segments};
        }catch(e){if(e.code!=='ASR_EMPTY')throw e;report={segments:[]}}
        signal.throwIfAborted();
        p.media.saveMeasurement(a.digest,key,report);
      }
      seen.set(a.id,report.segments);
    }
    const at=t=>ms(times[i].from+(t-c.start)/c.speed);
    for(const line of seen.get(a.id)){
      if(!overlaps(line,c))continue;
      const partial=line.start<c.start-.03||line.end>c.end+.03;
      const words=partial?line.words?.filter(w=>w.start>=c.start&&w.end<=c.end):null;
      if(partial&&!words?.length)continue;
      const start=at(Math.max(c.start,words?.[0]?.start??line.start));
      const end=Math.min(times[i].to,at(Math.min(c.end,words?.at(-1)?.end??line.end)));
      const text=(words?words.map(w=>w.text).join(''):line.text).replace(/\s+/g,' ').trim();
      if(end>start&&text)cues.push({start,end,text});
      need(cues.length<=120,'识别结果超过 120 条，请分段转写或导入精简 SRT');
    }
  }
  need(cues.length,'未找到时间完整的原声语句，请检查裁切点或导入 SRT');
  return cues;
}
