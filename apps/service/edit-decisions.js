// Local cut diagnostics. Sample the actual preview, and keep visual similarity
// separate from proof that two adjacent edits repeat the same source range.
import {run} from '../../packages/media/tools.js';
import {ProjectError} from '../../packages/project/index.js';
import {clipTimes,patchPlan} from './edit-timeline.js';
import {pauseReport,mappedCues} from './edit-sound.js';

import {goalRule,goalEvidence} from './edit-goals.js';
import {paceEvidence} from './edit-beats.js';
import {timelineIndex,observations} from './edit-vision.js';

const ms=t=>Math.round(t*1000)/1000;
const paceRules={calm:{keep:.65,min:1.05,short:.8},balanced:{keep:.4,min:.85,short:.5},brisk:{keep:.23,min:.6,short:.3}};
const need=(ok,message)=>{if(!ok)throw new ProjectError('INVALID',message)};
const length=plan=>clipTimes(plan.clips).at(-1)?.to??0;
const intersects=(a,b)=>a.start<b.end&&a.end>b.start;

function sameEdit(a,b){
  if(a.visualOverrides||b.visualOverrides)return false;
  return JSON.stringify(a.fx)===JSON.stringify(b.fx)&&['id','start','end','volume','speed','picture','fadeIn','fadeOut','fit','focusX','focusY'].every(k=>a[k]===b[k]);
}
function repeated(plan,times,cues){
  const repeats=new Set();
  const words=t=>cues.filter(q=>q.start<t.to&&q.end>t.from).map(q=>
    [ms(q.start-t.from),ms(q.end-t.from),q.text]);
  for(let i=1;i<times.length;i++){
    if(!sameEdit(plan.clips[i-1],plan.clips[i]))continue;
    const before=words(times[i-1]),after=words(times[i]);
    if(JSON.stringify(before)===JSON.stringify(after)&&!after.some(([a,b])=>a<0||b>ms(times[i].to-times[i].from)))
      repeats.add(i);
  }
  return repeats;
}

export async function polishPlans(p,s,spec,raw,file,validate,{selective=false,index,protectUntil=0}={}){
  const {pace='balanced',dedupe=true}=spec;
  need(Object.hasOwn(paceRules,pace)&&typeof dedupe==='boolean','节奏请选择 calm、balanced 或 brisk，dedupe 须为布尔值');
  const base=validate({...s.plan,subtitleMode:'follow'});
  const times=clipTimes(base.clips);
  need(times.length,'请先添加素材');
  const copied=dedupe?repeated(base,times,mappedCues(base,raw)):new Set();
  const clean={...base,clips:base.clips.filter((_,i)=>!copied.has(i))};
  const cues=mappedCues(clean,raw);
  const visual=timelineIndex({...s,plan:clean},index??observations(p,s));
  const versions=[];
  function add(plan,style,removed,shortened,protectedCount,beats){
    if(versions.some(v=>JSON.stringify(v.plan.clips)===JSON.stringify(plan.clips)))return;
    const duration=length(plan);
    versions.push({plan,targets:[duration],pictures:[],lines:[],duration,
      polish:{style,pace,removed,shortened,protectedCount,...(beats&&{beats})}});
  }
  add(s.plan,'original',0,0,0);
  const styles=pace==='brisk'?['brisk','balanced']:pace==='calm'?['calm','balanced']:['balanced','brisk'];
  for(const style of styles){
    const {keep,min}=paceRules[style];
    const report=await pauseReport(p,{...s,plan:clean},{keep,min},file);
    // Preserve a guard interval for soft consonants and imprecise SRT times.
    const cuts=[];
    let protectedCount=0;
    const {safe:eligible,beats}=paceEvidence(report.cuts.filter(r=>r.start>=protectUntil),cues,visual,selective);
    // If all cuts are protected there is no distinct version. Keep the
    // explanation on the original so planOnly still explains the outcome.
    if(style===pace)versions[0].polish.beats=beats;
    for(const r of eligible){
      let safe=[r];
      for(const cue of cues){
        const guard={start:ms(cue.start-.12),end:ms(cue.end+.12)};
        safe=safe.flatMap(part=>{
          if(!intersects(part,guard))return [part];
          return [{start:part.start,end:guard.start},{start:guard.end,end:part.end}]
            .filter(x=>x.end-x.start>=.15);
        });
      }
      if(safe.length!==1||safe[0]!==r)protectedCount++;
      cuts.push(...safe);
    }
    const changes=cuts.slice(0,Math.min(100,500-clean.clips.length)).reverse().map(r=>({op:'cut',...r}));
    const plan=changes.length?patchPlan(clean,changes,validate):clean;
    add(plan,style,copied.size,ms(length(clean)-length(plan)),protectedCount,beats);
  }
  return versions;
}

export function dialogueChecks(plan,raw,times){
  const risks=[];
  if(!plan.subtitle||!raw.length)return {status:'unknown',risks};
  if(plan.subtitleMode!=='follow')return {status:'fixed',risks};
  const clock=(c,t)=>c.anchor.from+(t-c.anchor.start)/c.anchor.speed;
  let unknown=false;
  for(let i=0;i<=plan.clips.length;i++){
    const a=plan.clips[i-1],b=plan.clips[i];
    if(a&&!a.anchor||b&&!b.anchor)unknown=true;
    const left=a?.anchor?clock(a,a.end):null,right=b?.anchor?clock(b,b.start):null;
    if(left!=null&&right!=null&&Math.abs(left-right)<.005)continue;
    const cut=raw.find(q=>[left,right].some(t=>t!=null&&t>q.start+.025&&t<q.end-.025));
    if(cut)risks.push({at:times[i]?.from??times.at(-1).to,kind:'dialogue',note:'切点落在文稿句内，请试听「'+cut.text.slice(0,30)+'」'});
  }
  return {status:unknown?'partial':'mapped',risks};
}

const size=24*14*3;
const distance=(a,b)=>{
  let diff=0;
  for(let j=0;j<size;j++)diff+=Math.abs(a[j]-b[j]);
  return diff/(size*255);
};
async function samples(file,duration,signal){
  // At most about 12 MB of thumbnails per candidate, even for long videos.
  const fps=Math.min(12,11000/Math.max(1,duration));
  const {stdout}=await run('ffmpeg',['-v','error','-i',file,'-map','0:v:0','-an','-vf',
    'fps='+fps+',scale=24:14:flags=area,format=rgb24','-frames:v','11002','-f','rawvideo','-'],{signal});
  const total=Math.floor(stdout.length/size);
  if(!total)return null;
  return {fps,at(t){
    const i=Math.max(0,Math.min(total-1,Math.floor(t*fps)));
    return stdout.subarray(i*size,(i+1)*size);
  }};
}

export async function inspectCut(file,plan,raw,signal,pace='balanced'){
  const times=clipTimes(plan.clips),duration=times.at(-1).to;
  const sample=await samples(file,duration,signal);
  const dialogue=dialogueChecks(plan,raw,times);
  const issues=[...dialogue.risks];
  const copies=repeated(plan,times,mappedCues(plan,raw));
  let inspected=0;
  for(const [i,t] of times.entries()){
    const prev=times[i-1];
    if(t.to-t.from<paceRules[pace].short)issues.push({kind:'brief',at:t.from,note:'第 '+(i+1)+' 段仅 '+ms(t.to-t.from)+' 秒，检查是否太快'});
    if(!prev)continue;
    if(copies.has(i))issues.push({kind:'repeat',at:t.from,note:'相邻两段使用了相同素材、区间和设置'});
    const span=Math.min(prev.to-prev.from,t.to-t.from);
    if(!sample||span<2/sample.fps)continue;
    inspected++;
    const gap=1/sample.fps;
    const delta=distance(sample.at(t.from-gap),sample.at(t.from+gap));
    if(delta>.38)issues.push({kind:'jump',at:t.from,note:'切点前后颜色或明暗变化大，请确认是否有意跳切'});
    if(copies.has(i)||span<5/sample.fps)continue;
    const compare=[.15,.5,.85].map(f=>distance(sample.at(prev.from+(prev.to-prev.from)*f),sample.at(t.from+(t.to-t.from)*f)));
    if(Math.max(...compare)<.025)issues.push({kind:'similar',at:t.from,note:'相邻片段的三组抽帧相似，保留原声供核对'});
  }
  const penalties={dialogue:25,repeat:16,jump:6,brief:4,similar:3};
  const score=Math.max(0,100-issues.reduce((n,r)=>n+penalties[r.kind],0));
  return {score,dialogue:dialogue.status,inspected,joins:times.length-1,total:issues.length,
    issues:issues.sort((a,b)=>penalties[b.kind]-penalties[a.kind]||a.at-b.at).slice(0,12)};
}

export function compareCuts(outputs,target,goal){
  if(goal!==undefined)goalRule(goal);
  need(target===undefined||Number.isFinite(target)&&target>0&&target<=86400,'比较目标应为有效秒数');
  if(outputs.length&&outputs.every(o=>o.variant?.story?.groupToken&&o.check))return storyComparison(outputs,target,goal??outputs[0].variant.story.goal??'balanced');
  need(goal===undefined,'按创作目标比较需要同批多方案粗剪试片');
  const ranks=outputs.filter(o=>o.check).map(o=>{
    const {polish}=o.variant;
    const pacePenalty=polish&&polish.style!==polish.pace&&polish.style!=='original'?3:0;
    const durationPenalty=target?Math.min(20,Math.round(20*Math.abs(o.duration-target)/target)):0;
    const score=Math.max(0,o.check.score-pacePenalty-durationPenalty);
    return {id:o.id,duration:o.duration,score,pacePenalty,durationPenalty,check:o.check,...(polish&&{polish})};
  }).sort((a,b)=>b.score-a.score||(b.polish?.shortened??0)-(a.polish?.shortened??0));
  need(ranks.length,'当前版本没有已检查的候选，请先试剪');
  const best=ranks[0];
  const tied=ranks.length>1&&ranks[1].score===best.score&&
    (ranks[1].polish?.shortened??0)===(best.polish?.shortened??0);
  const blocked=best.check.issues.some(i=>i.kind==='dialogue');
  const recommended=ranks.length>1&&!tied&&!blocked?best.id:null;
  const reason=blocked?'最高分版本仍有句内切点，请先试听':ranks.length===1?'仅有一个版本可供核对':tied?'候选技术表现相近，请按内容选择':
    best.polish?.style==='original'?'原剪辑的技术风险更低，建议保留原版':
    best.polish?'按节奏偏好和切点风险，建议先看这版。去掉 '+best.polish.removed+' 段相邻重复，缩短停顿 '+best.polish.shortened+' 秒':
    target?'综合切点风险和目标时长，建议先看这版':'这版的切点检查扣分较少，建议先看';
  return {recommended,reason,ranks};
}

// These penalties compare editing trade-offs on the same source, not artistic merit.
function storyComparison(outputs,target,goal){
  const rule=goalRule(goal);
  const evidence=outputs.map(o=>goalEvidence(goal,o.variant.story));
  const missing=!evidence.some(e=>e.available)?evidence[0].missing:
    !evidence.some(e=>e.fit)&&evidence[0].weight?'本组没有符合「'+evidence[0].criterion+'」的试片，可重新规划':null;
  const applicable=missing?goalRule('balanced'):rule;
  const ranks=outputs.map((o,i)=>{
    const {orders,metrics:m,steps}=o.variant.story;
    const speech=m.totalLines?Math.round(applicable.speech*(1-m.lines/m.totalLines)):0;
    const continuity=m.pairs?Math.round(applicable.pair*(1-m.linked/m.pairs)):0;
    const pace=Math.min(8,m.short*applicable.short);
    const e=evidence[i];
    const opening=missing||e.fit?0:e.weight;
    const length=target?Math.min(20,Math.round(20*Math.abs(o.duration-target)/target)):0;
    const score=Math.max(0,o.check.score-speech-continuity-pace-length-opening);
    const reasons=[...(missing?[missing]:e.criterion?[(e.fit?'符合':'未满足')+'「'+e.criterion+'」']:[]),'保留 '+m.selected+'/'+m.available+' 段',
      m.totalLines?'完整对白 '+m.lines+'/'+m.totalLines+' 句':'无文稿，未核对对白',
      ...(m.pairs?['保持动作或提问与反应相邻 '+m.linked+'/'+m.pairs+' 组']:[]),
      ...(m.linkExample?[(m.linkExample.kept?'保留':'未保留')+'「'+m.linkExample.before+'」接「'+m.linkExample.after+'」']:[]),
      ...(m.short?[m.short+' 段不足半秒']:[]),'切点提示 '+o.check.total+' 项'];
    return {id:o.id,version:i+1,duration:o.duration,orders,opening:steps[0].text,metrics:m,score,
      deductions:{speech,continuity,pace,length,opening},check:o.check,reasons};
  }).sort((a,b)=>b.score-a.score);
  const best=ranks[0];
  const blocked=best.check.issues.some(i=>i.kind==='dialogue');
  const close=ranks.length>1&&best.score-ranks[1].score<3;
  const recommended=ranks.length>1&&!blocked&&!close&&!missing?best.id:null;
  const reason=missing?missing+'，暂不推荐。仅展示均衡评分':blocked?'有句内切点，请先试听':ranks.length===1?'三种顺序剪法相同，只保留一版':
    close?'前两版差距不足 3 分，请按开场选择':'建议先看「'+best.opening.slice(0,24)+'」开场版。'+best.reasons.join('，');
  return {goal,goalLabel:rule.label,missing,recommended,reason:rule.label+' · '+reason,ranks};
}
