import {ProjectError} from '../../packages/project/index.js';
import {clipTimes} from './edit-timeline.js';

const need=(ok,msg)=>{if(!ok)throw new ProjectError('INVALID',msg)};
const ms=t=>Math.round(t*1000);
const norm=text=>text.normalize('NFKC').toLowerCase().trim();

// Treat overlapping captions and flagged changes of mind as indivisible.
function groupsFor(lines,pins,keywords){
  const groups=[];
  for(const [i,line] of lines.entries()){
    const prev=groups.at(-1);
    const joined=prev&&(line.start<prev.end||
      (line.start-prev.end<=1.8&&/改口|数字|否定|强调/.test(lines[i-1].review??'')));
    const group=joined?prev:{start:line.start,end:line.end,lines:[],score:0,required:false};
    if(!joined)groups.push(group);
    group.lines.push(line.line);
    group.end=Math.max(group.end,line.end);
    group.required||=pins.includes(line.line);
    const text=norm(line.text+' '+(line.visual??''));
    group.score+=line.suggestion?0:10+Math.min(20,text.length)+(i===0||i===lines.length-1?8:0)
      +keywords.filter(k=>text.includes(norm(k))).length*100;
  }
  return groups;
}

// Bound the search even for a feature-length source. Always compare exact
// millisecond costs with the requested limit and reserve pinned lines first.
function choose(groups,target){
  const required=groups.filter(g=>g.required);
  const budget=ms(target)-required.reduce((n,g)=>n+ms(g.end-g.start),0);
  need(budget>=0,'必留句和关联句已超过 '+target+' 秒，请延长目标时长');
  const bucket=Math.max(1,Math.ceil(budget/2000));
  const states=new Map([[0,{cost:0,score:0,items:[]}]]);
  for(const group of groups){
    if(group.required||!group.score)continue;
    for(const s of [...states.values()]){
      const cost=s.cost+ms(group.end-group.start);
      if(cost>budget)continue;
      const key=Math.ceil(cost/bucket),old=states.get(key),score=s.score+group.score;
      if(!old||score>old.score||score===old.score&&cost<old.cost)
        states.set(key,{cost,score,items:[...s.items,group]});
    }
  }
  const best=[...states.values()].sort((a,b)=>b.score-a.score||b.cost-a.cost)[0];
  const picked=[...required,...best.items].sort((a,b)=>a.start-b.start);
  need(picked.length,'目标 '+target+' 秒放不下完整语句，请增加时长或指定必留句');
  return picked;
}

function pictureTags(assets,labels){
  need(labels&&typeof labels==='object'&&!Array.isArray(labels),'配图标签应按图片编号提供');
  const images=assets.filter(a=>a.kind==='image');
  for(const [id,label] of Object.entries(labels)){
    need(images.some(a=>a.id===id)&&typeof label==='string'&&label.length<=120,'配图编号或标签无效');
  }
  return images.flatMap(a=>norm(labels[a.id]??a.name.replace(/\.[^.]+$/,''))
    .split(/[\s,，、_.-]+/u).filter(k=>k.length>=2&&!/^\d+$/.test(k))
    .map(k=>({word:k,id:a.id}))).sort((a,b)=>b.word.length-a.word.length);
}

export function planVariants(plan,assets,lines,spec){
  const {targets,pin=[],keywords=[],pictures=true,labels={}}=spec;
  need(lines.length,'请先导入 SRT 或在按文稿剪辑中完成本机转写');
  need(Array.isArray(targets)&&targets.length>=1&&targets.length<=3&&targets.every(n=>Number.isFinite(n)&&n>=.1&&n<=86400),'请提供 1–3 个目标秒数');
  need(Array.isArray(pin)&&pin.length<=120&&pin.every(n=>Number.isInteger(n)&&n>0&&n<=lines.length),'请按当前文稿填写必留句编号');
  need(Array.isArray(keywords)&&keywords.length<=20&&keywords.every(w=>typeof w==='string'&&w.trim()&&w.length<=50),'重点词最多 20 个，每个最多 50 字');
  need(typeof pictures==='boolean','配图选项无效');
  const tags=pictureTags(assets,labels);
  const groups=groupsFor(lines,pin,keywords),times=clipTimes(plan.clips);
  const variants=[];
  for(const target of new Set(targets)){
    const picked=choose(groups,target);
    const kept=picked.flatMap(g=>g.lines);
    const same=variants.find(v=>v.lines.join()===kept.join());
    if(same){same.targets.push(target);continue}
    const clips=[],used=new Set();
    for(const group of picked){
      const text=norm(group.lines.map(i=>lines[i-1].text+' '+(lines[i-1].visual??'')).join(' '));
      const image=pictures&&tags.find(t=>!used.has(t.id)&&text.includes(t.word));
      for(const [i,c] of plan.clips.entries()){
        const {from,to}=times[i];
        if(to<=group.start||from>=group.end)continue;
        const start=from>=group.start?c.start:ms(c.start+(group.start-from)*c.speed)/1000;
        const end=to<=group.end?c.end:ms(c.start+(group.end-from)*c.speed)/1000;
        need(end-start>=.04-1e-8,'句子边缘不足 40 毫秒，请调整时间码后重试');
        const piece={...c,start,end};
        if(start>c.start)delete piece.fadeIn;
        if(end<c.end)delete piece.fadeOut;
        if(image&&assets.some(a=>a.id===c.id&&a.kind==='video')){
          piece.picture=image.id;
          used.add(image.id);
        }
        clips.push(piece);
      }
    }
    const variant={...plan,clips};
    variants.push({plan:variant,targets:[target],lines:kept,pictures:[...used],duration:clipTimes(clips).at(-1).to});
  }
  return variants;
}

// One broad region per continuous block avoids a large nested filter graph.
export function voiceRanges(plan,cues,assets){
  const times=clipTimes(plan.clips),ranges=[];
  for(const [i,c] of plan.clips.entries()){
    if(!c.volume||!assets.find(a=>a.id===c.id)?.hasAudio)continue;
    const {from,to}=times[i];
    for(const cue of cues){
      const start=Math.max(cue.start,from),end=Math.min(cue.end,to);
      if(end>start)ranges.push({start,end});
    }
  }
  const merged=[];
  for(const r of ranges.sort((a,b)=>a.start-b.start)){
    const last=merged.at(-1);
    if(last&&r.start<=last.end+.2)last.end=Math.max(last.end,r.end);
    else merged.push({...r});
  }
  return merged;
}
