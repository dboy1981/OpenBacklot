// Plan against the active cut. Source coordinates are used for coverage and
// deduplication, timeline coordinates for dialogue and story order.
import {createHash} from 'node:crypto';
import {ProjectError} from '../../packages/project/index.js';
import {readIndex,timelineIndex,observations} from './edit-vision.js';
import {visualSegments} from './edit-picture.js';
import {clipTimes} from './edit-timeline.js';
import {mappedCues} from './edit-sound.js';
import {goalRule,hasProduct} from './edit-goals.js';
import {isQuestion,reactionOf} from './edit-beats.js';

const ms=n=>Math.round(n*1000)/1000;
const overlap=(a,b)=>a.start<b.end&&a.end>b.start;
function merge(rows){
  const ranges=[];
  for(const {start,end} of rows.sort((a,b)=>a.start-b.start)){
    if(ranges.length&&start<=ranges.at(-1).end)ranges.at(-1).end=Math.max(end,ranges.at(-1).end);
    else ranges.push({start,end});
  }
  return ranges;
}

// Empty observations still mean these frames have already been inspected.
export function storyCoverage(p,s,onGap){
  const active=new Map();
  for(const t of clipTimes(s.plan.clips))for(const {source:c} of visualSegments(s.plan.clips[t.clip-1],t)){
    if(!active.has(c.id))active.set(c.id,[]);
    active.get(c.id).push(c);
  }
  let seconds=0,missing=0,pending=0,next;
  for(const [id,clips] of active){
    const a=s.assets.find(a=>a.id===id);
    const seen=merge(Object.values(readIndex(p,a)));
    const ranges=a.kind==='image'?[{start:0,end:a.duration}]:merge(clips);
    const gap=(start,end)=>{
      const span=ms(end-start);
      if(span<.04)return;
      missing+=span;
      const parts=Math.ceil(span/12);
      pending+=parts;
      onGap?.(id,start,end,parts);
      next??={id,name:a.name,start,end:Math.min(end,ms(start+span/parts))};
    };
    for(const r of ranges){
      seconds+=r.end-r.start;
      let cursor=r.start;
      for(const row of seen){
        if(row.start>=r.end)break;
        if(row.end<=cursor)continue;
        gap(cursor,row.start);
        cursor=Math.max(cursor,row.end);
      }
      gap(cursor,r.end);
    }
  }
  return {assets:active.size,seconds:ms(seconds),reviewed:ms(seconds-missing),pending,next};
}

function roleOf(v){
  const label=[v.text,...v.tags].join(' ');
  if(reactionOf(v))return '反应';
  if(/离开|走远|消失|落幕|淡出|关上门|背影远去/.test(label))return '收尾';
  if(/空镜|全景|远景|环境镜头|建立镜头/.test(label))return '环境';
  if(/放下|递给|拿起|推开|走入|走进|打开|起身|伸手|转身|松手|接过|跑向|动作/.test(label))return '动作';
  return '画面';
}

// A cue may cross a split or another cue. Do not choose half a sentence.
function coverSpeech(from,to,cues){
  let first=from,last=to;
  for(let i=cues.length-1;i>=0;i--){
    const q=cues[i];
    if(q.start<first&&q.end>first)first=q.start;
  }
  for(const q of cues)if(q.start<last&&q.end>last)last=q.end;
  return {from:first,to:last};
}

export function storySlice(base,times,from,to){
  const out=[];
  for(const t of times){
    if(t.to<=from||t.from>=to)continue;
    const c=base.clips[t.clip-1],part={...c};
    if(t.from<from){part.start=ms(c.start+(from-t.from)*c.speed);delete part.fadeIn}
    if(t.to>to){part.end=ms(c.start+(to-t.from)*c.speed);delete part.fadeOut}
    if(part.end<part.start+.04)return [];
    out.push(part);
  }
  return out;
}

export function storyPlan(p,s,base,raw,spec){
  const {goal='balanced',order=goal==='balanced'?'natural':'compare',maxClips=8}=spec;
  goalRule(goal);
  if(order!=='compare'&&goal!=='balanced')throw new ProjectError('INVALID','指定创作目标时请使用多方案比较');
  if(!['natural','hook','original','compare','suggest'].includes(order)||!Number.isInteger(maxClips)||maxClips<2||maxClips>24)
    throw new ProjectError('INVALID','请选择叙事顺序，片段上限为 2–24');
  const times=clipTimes(base.clips),cues=mappedCues(base,raw);
  const coverage=storyCoverage(p,s);
  const visual=timelineIndex({...s,plan:base},observations(p,s));
  const products=visual.filter(hasProduct);
  const rows=visual.map(v=>({from:v.from,to:v.to,text:v.text,role:roleOf(v)}));
  for(const q of cues)rows.push({from:q.start,to:q.end,text:q.text,role:isQuestion(q.text)?'提问':'对白'});
  const priority={提问:6,反应:5,动作:4,收尾:3,对白:2,环境:1,画面:0};
  const picked=[],used=[];
  let overlaps=0;
  for(const row of rows.sort((a,b)=>priority[b.role]-priority[a.role]||a.from-b.from||a.to-b.to)){
    const {from,to}=coverSpeech(row.from,row.to,cues);
    if(to-from<.25)continue;
    const parts=storySlice(base,times,from,to);
    if(!parts.length)continue;
    const duplicate=(c,i)=>used.some(u=>u.id===c.id&&overlap(c,u))||
      parts.slice(0,i).some(u=>u.id===c.id&&overlap(c,u));
    if(parts.some(duplicate)){overlaps++;continue}
    const product=products.some(v=>v.from>=from&&v.to<=to&&v.from-from<.25);
    const spoken=cues.some(q=>q.start>=from&&q.end<=to&&q.start-from<.25);
    picked.push({...row,from,to,parts,product,spoken});
    used.push(...parts);
  }
  picked.sort((a,b)=>a.from-b.from);
  const arrange=order=>arrangeStory(s,base,{order,maxClips,picked,coverage,cues,overlaps});
  if(order==='suggest'){
    const v=suggestStory({arrange,picked,cues,base,times,assets:s.assets});
    verify(spec.token,v.story.token);
    return v;
  }
  if(order!=='compare'){
    const v=arrange(order);
    verify(spec.token,v.story.token);
    return v;
  }
  // One evidence snapshot. Merge equivalent cuts before spending time on video.
  const unique=new Map();
  const extra=goal==='ad'&&picked.some(v=>v.product)?'product':
    goal==='talk'&&picked.some(v=>v.spoken)?'speech':
    goal==='emotion'&&picked.some((v,i)=>isPair(picked,i))?'pair':'hook';
  for(const name of ['original','natural',extra]){
    const v=arrange(name);
    const key=JSON.stringify(v.plan);
    if(unique.has(key)){unique.get(key).story.orders.push(name);continue}
    v.story.orders=[name];
    unique.set(key,v);
  }
  const variants=[...unique.values()];
  const ready=variants.every(v=>v.story.ready);
  const token=ready?createHash('sha256').update(JSON.stringify([goal,variants.map(v=>[v.story.token,v.story.orders])])).digest('hex').slice(0,24):undefined;
  verify(spec.token,token);
  const notes=[...variants[0].story.notes];
  if(ready&&!picked.some(v=>v.role==='环境'))notes.push('没有独立环境镜头，环境开场沿用原顺序选片头');
  if(ready&&variants.length<3)notes.push('相同剪法已合并，只需试剪 '+variants.length+' 版');
  const options=variants.map(({story,duration})=>{
    story.groupToken=token;
    story.goal=goal;
    return {orders:story.orders,duration,flow:story.steps.map(x=>x.role),opening:story.steps[0]?.text,metrics:story.metrics};
  });
  if(goal==='ad'&&extra!=='product')notes.push('未找到明确的产品画面，无法按广告目标推荐');
  if(goal==='talk'&&extra!=='speech')notes.push('未找到完整语句开场，需核对文稿');
  if(goal==='emotion'&&extra!=='pair')notes.push('未找到相邻的动作与反应，无法按情感目标推荐');
  return {variants,story:{order,goal,maxClips,coverage,ready,token,options,notes}};
}

// Only move an opener when the evidence supports it. Never move a line
// ahead of earlier dialogue, or separate an action from its response.
function suggestStory({arrange,picked,cues,base,times,assets}){
  const original=arrange('original');
  const {story}=original;
  if(!story.ready)return original;
  if(story.metrics.lines!==cues.length||story.metrics.linked!==story.metrics.pairs){
    story.ready=false;
    delete story.token;
    story.notes.push('选段会漏掉对白或拆开动作与反应，请缩小时间线范围或手动选段');
    return original;
  }
  const pair=story.metrics.linkExample;
  let choice=original;
  let reason='按原顺序组织画面，没有足够依据调整开场';
  if(pair){
    reason='保留「'+pair.before+'」接「'+pair.after+'」的顺序，给反应留出时间';
  }else if(cues.length){
    const first=cues[0],hook=arrange('hook');
    const opener=hook.story.steps[0];
    if(isQuestion(first.text)&&opener.role==='提问'&&opener.from===first.start&&
        opener.to-opener.from>=.5&&hook.story.metrics.lines===cues.length&&
        hook.story.steps.filter(x=>cues.some(q=>q.start>=x.from&&q.end<=x.to))
          .every((x,i,rows)=>!i||x.from>rows[i-1].from)){
      choice=hook;
      reason='用首句「'+first.text.slice(0,28)+'」开场，后续对白保持原序';
    }else reason='保留 '+cues.length+' 句带时间的对白，不调换说话顺序';
  }else if(picked.some(v=>v.role==='环境'&&v.to-v.from>=.5)){
    const natural=arrange('natural');
    const opener=natural.story.steps[0];
    if(opener.to-opener.from>=.5){
      choice=natural;
      reason='先用「'+opener.text.slice(0,28)+'」交代环境，再接主要画面';
    }
  }
  const out=choice.story;
  // Keep real footage in short gaps, including the breath before a reaction.
  // Do not bridge a skipped beat or repeat an already selected source range.
  let kept=0;
  const occupied=out.steps.flatMap(x=>x.sources);
  for(let i=1;i<out.steps.length;i++){
    const a=out.steps[i-1],b=out.steps[i],gap=ms(b.from-a.to);
    if(gap<.04||gap>(isPair(out.steps,i)?1:.45)||picked.some(x=>x.from>=a.to&&x.to<=b.from))continue;
    const parts=storySlice(base,times,a.to,b.from);
    if(!parts.length||parts.some((c,j)=>[...occupied,...parts.slice(0,j)].some(u=>u.id===c.id&&overlap(c,u))))continue;
    occupied.push(...parts);
    a.to=b.from;
    kept=ms(kept+gap);
  }
  if(kept){
    const chosen=out.steps.map(step=>({parts:storySlice(base,times,step.from,step.to)}));
    choice.plan.clips=mergeStoryParts(chosen);
    const names=new Map(assets.map(v=>[v.id,v.name]));
    for(const [i,step] of out.steps.entries()){
      step.sources=chosen[i].parts.map(({id,start,end})=>({id,start,end,name:names.get(id)}));
    }
    out.metrics.short=out.steps.filter(x=>x.to-x.from<.5).length;
    choice.duration=clipTimes(choice.plan.clips).at(-1).to;
    choice.targets=[choice.duration];
  }
  const originalDuration=times.at(-1).to;
  const unchanged=out.steps.every((x,i)=>x.from===(out.steps[i-1]?.to??0))&&out.steps.at(-1).to===originalDuration;
  out.suggestion={reason,kept,originalDuration,unchanged};
  if(unchanged){
    out.ready=false;
    delete out.token;
    return choice;
  }
  out.token=createHash('sha256').update(JSON.stringify([out.token,out.suggestion,choice.plan])).digest('hex').slice(0,24);
  return choice;
}

function verify(supplied,token){
  if(supplied!==undefined&&supplied!==token)throw new ProjectError('CONFLICT','选段或标注有变化，请重新查看粗剪方案');
}

function isPair(rows,i){
  return rows[i]?.role==='反应'&&['动作','提问'].includes(rows[i-1]?.role)&&rows[i].from-rows[i-1].to<=1;
}

function arrangeStory(s,base,{order,maxClips,picked,coverage,cues,overlaps}){
  const scene=picked.find(v=>v.role==='环境');
  const ending=picked.findLast(v=>v.role==='收尾');
  const hook=picked.find(v=>v.role==='提问')??picked.find(v=>v.role==='反应');
  const pairAt=order==='pair'?picked.findIndex((v,i)=>isPair(picked,i)):-1;
  const first=order==='product'?picked.find(v=>v.product):order==='speech'?picked.find(v=>v.spoken):
    pairAt>0?picked[pairAt-1]:order==='hook'?hook:order==='natural'?scene:null;
  const second=pairAt>0?picked[pairAt]:null;
  const last=order==='original'||ending===first||second&&maxClips===2?null:ending;
  // Keep the middle chronological. Reserve space for the ending when capped.
  const body=picked.filter(v=>v!==first&&v!==second&&v!==last);
  const chosen=[...(first?[first]:[]),...(second?[second]:[]),...body.slice(0,maxClips-Number(!!first)-Number(!!second)-Number(!!last)),...(last?[last]:[])];
  const notes=[];
  if(coverage.pending)notes.push('还有 '+coverage.pending+' 个区间未看片，方案只用已有标注和文稿');
  if(order==='hook'&&!hook)notes.push('没有可用问句或反应，沿用原开场顺序');
  if(overlaps)notes.push('已跳过 '+overlaps+' 个重叠选段');
  if(picked.length>chosen.length)notes.push('已按上限选取 '+chosen.length+' 段');
  if(!cues.length)notes.push('缺少带时间的对白，请试听切点');
  const steps=chosen.map(({role,text,from,to,parts,product,spoken},i)=>({
    product,spoken,
    role,text:text.slice(0,80),from,to,
    reason:i===0&&first?({product:'先展示产品',speech:'从完整语句开始',pair:'先交代动作或提问',hook:'提前引出'+role,natural:'先交代环境'}[order]):last&&i===chosen.length-1?'以离场或结束动作收尾':
      role==='反应'&&chosen[i-1]?.role==='提问'?'接在问句之后':'沿用时间线顺序',
    sources:parts.map(({id,start,end})=>({id,name:s.assets.find(a=>a.id===id).name,start,end}))
  }));
  const clips=mergeStoryParts(chosen);
  const plan={...base,clips};
  const duration=clipTimes(plan.clips).at(-1)?.to??0;
  const ready=steps.length>=2;
  if(!ready)notes.push('至少需要两段互不重叠的画面或对白');
  // Compare observable continuity, never infer causality or audience response.
  const keptLines=cues.filter(q=>chosen.some(v=>v.from<=q.start&&v.to>=q.end)).length;
  const pairs=picked.flatMap((v,i)=>isPair(picked,i)?[ [picked[i-1],v] ]:[]);
  const adjacent=([a,b])=>chosen.includes(a)&&chosen.indexOf(b)===chosen.indexOf(a)+1;
  const linked=pairs.filter(adjacent).length;
  const example=pairs.find(pair=>!adjacent(pair))??pairs[0];
  const linkExample=example?{kept:adjacent(example),before:example[0].text.slice(0,22),after:example[1].text.slice(0,22)}:undefined;
  const metrics={selected:steps.length,available:picked.length,lines:keptLines,totalLines:cues.length,
    linked,linkExample,pairs:pairs.length,short:steps.filter(v=>v.to-v.from<.5).length};
  const token=ready?createHash('sha256').update(JSON.stringify([s.projectId,s.revision,order,maxClips,steps,plan,coverage,metrics])).digest('hex').slice(0,24):undefined;
  return {plan,duration,targets:[duration],lines:[],pictures:[],story:{order,maxClips,ready,token,steps,coverage,notes,metrics}};
}

export function mergeStoryParts(chosen){
  // Keep the narrative beats in the explanation, but do not re-encode
  // an artificial join between adjacent beats of one continuous take.
  const clips=[];
  for(const {parts} of chosen){
    for(const part of parts){
      const prev=clips.at(-1);
      if(prev&&!prev.visualOverrides&&!part.visualOverrides&&prev.id===part.id&&prev.end===part.start&&prev.speed===part.speed&&
          prev.volume===part.volume&&prev.picture===part.picture&&prev.fit===part.fit&&
          JSON.stringify(prev.fx)===JSON.stringify(part.fx)&&prev.focusX===part.focusX&&prev.focusY===part.focusY&&!prev.fadeOut&&!part.fadeIn&&
          prev.anchor===part.anchor){
        prev.end=part.end;
        if(part.fadeOut)prev.fadeOut=part.fadeOut;
      }else clips.push({...part});
    }
  }
  return clips;
}
