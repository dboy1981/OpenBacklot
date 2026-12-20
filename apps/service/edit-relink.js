// Swap one source for another copy of the same recording, such as the camera
// original behind a compressed transfer. Every cut keeps its picture and sound;
// only the file behind it changes. The old file stays in the library, so undo
// and earlier versions still resolve.
import {ProjectError} from '../../packages/project/index.js';
import {syncClocks} from './video-tools.js';

const need=(ok,msg,code='INVALID')=>{if(!ok)throw new ProjectError(code,msg)};
const ms=n=>Math.round(n*1000)/1000;
// One frame at 25 fps. A copy that drifts further is a different cut or a retimed file.
const drift=.04,slack=.05;

// Head, middle and tail of the shared range, one minute each.
function spots(duration){
  const last=Math.max(0,duration-60);
  return [...new Set([0,last/2,last].map(Math.floor))].map(t=>t+30);
}

// Sound decides whether two files are the same take, and how far apart they start.
export async function matchSources(p,from,to,file){
  if(!from.hasAudio||!to.hasAudio)return {state:'uncertain',reason:'至少一份没有声音，无法用原声核对'};
  const checks=[];
  for(const at of spots(Math.min(from.duration,to.duration))){
    checks.push(await syncClocks(p,{...from,file:file(from.id)},{...to,file:file(to.id)},at));
  }
  const hits=checks.filter(c=>c.state==='matched').map(c=>c.offsetSeconds).sort((a,b)=>a-b);
  const windows={checked:checks.length,matched:hits.length};
  if(!hits.length)return {state:'uncertain',reason:checks[0].reason,windows};
  const steady=hits.at(-1)-hits[0]<=drift,offsetSeconds=hits[Math.floor(hits.length/2)];
  if(!steady)return {state:'uncertain',reason:'前后段的时间差不一致，可能是另一次录制、剪过的版本或改过帧率',windows};
  if(hits.length<checks.length){
    return {state:'uncertain',reason:'只有部分段落的原声对得上，请先对照画面',windows,suggestedOffsetSeconds:offsetSeconds};
  }
  return {state:'matched',offsetSeconds,windows};
}

// Positive offset: the same moment sits later in the new file.
export function relinkPlan(plan,from,to,offset=0){
  const next=structuredClone(plan),timed=from.kind==='video';
  const rebound={clips:0,overrides:0,pictures:0,backgrounds:0,layers:0};
  const move=(start,end,what)=>{
    const a=start+offset,b=end+offset;
    need(a>=-slack&&b<=to.duration+slack,
      what+'用到 '+ms(Math.max(0,a))+'–'+ms(b)+' 秒，新文件只有 '+to.duration+' 秒，缺少这段内容','CONFLICT');
    return [ms(Math.max(0,a)),ms(Math.min(to.duration,b))];
  };
  const fx=item=>{
    if(item.fx?.key?.background===from.id){item.fx.key.background=to.id;rebound.backgrounds++}
    if(item.fx?.match===from.id){item.fx.match=to.id;rebound.backgrounds++}
  };
  for(const [i,c] of (next.clips??[]).entries()){
    const label='第 '+(i+1)+' 段';
    if(c.id===from.id){
      c.id=to.id;rebound.clips++;
      if(timed){
        [c.start,c.end]=move(c.start??0,c.end??from.duration,label);
        if(c.anchor){
          // Subtitles follow the source clock. Keep their mapping when the head moves.
          const head=c.anchor.start+offset;
          c.anchor={...c.anchor,start:ms(Math.max(0,head)),end:ms(c.anchor.end+offset),
            from:ms(c.anchor.from-Math.min(0,head)/c.anchor.speed)};
        }
        for(const o of c.visualOverrides??[]){o.from=ms(o.from+offset);o.to=ms(o.to+offset)}
      }
    }
    if(c.picture===from.id){c.picture=to.id;rebound.pictures++}
    fx(c);
    for(const o of c.visualOverrides??[]){
      if(o.id===from.id){
        const a=o.start+offset,b=o.end+offset;
        need(a>=0&&b<=to.duration+.00001,label+'的换画用到 '+ms(a)+'–'+ms(b)+' 秒，新文件缺少这段内容','CONFLICT');
        Object.assign(o,{id:to.id,digest:to.digest,start:ms(a),end:ms(b)});
        rebound.overrides++;
      }
      fx(o);
    }
  }
  for(const [i,l] of (next.layers??[]).entries()){
    if(l.assetId!==from.id)continue;
    l.assetId=to.id;rebound.layers++;
    if(timed&&(l.sourceStart||offset)){
      const at=(l.sourceStart??0)+offset;
      need(at>=-slack&&at<to.duration,'第 '+(i+1)+' 个叠加层的起点超出新文件','CONFLICT');
      l.sourceStart=ms(Math.max(0,at));
    }
  }
  return {plan:next,rebound};
}

const shape=a=>a.width&&a.height?a.width/a.height:null;
export function describe(a,size){
  return {id:a.id,name:a.name,...(a.duration&&a.kind!=='image'&&{duration:a.duration}),
    ...(a.width&&{width:a.width,height:a.height}),sizeBytes:size,
    ...(a.kind==='video'&&a.duration&&{mbps:Math.round(size*8/a.duration/1e4)/100})};
}
export function relinkWarnings(from,to,{lyrics=false,overlays=0}={}){
  const out=[],a=shape(from),b=shape(to);
  if(a&&b&&Math.abs(a/b-1)>.01)out.push('画幅比例不同（'+from.width+'×'+from.height+' → '+to.width+'×'+to.height+'），构图、配图位置和贴近人物的动效需要重新核对');
  if(to.width*to.height<from.width*from.height)out.push('新文件的分辨率低于原素材');
  if(from.hasAudio&&!to.hasAudio)out.push('新文件没有声音，成片会失去这些片段的原声');
  // Motion layers are rendered ahead of time, so they still carry the old pixels.
  if(overlays)out.push(overlays+' 个动效层里嵌的仍是旧文件，需要时重新生成这些动效层');
  if(lyrics)out.push('歌词卡点背景仍在使用旧文件，需要时请重新选择背景');
  return out;
}
