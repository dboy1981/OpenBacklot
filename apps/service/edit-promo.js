import fs from 'node:fs';
import path from 'node:path';
import {ProjectError} from '../../packages/project/index.js';
import {brandStyle,focusWord} from '../../packages/media/brand-captions.js';
import {normalizeTransitionIn} from '../../packages/media/effects-library.js';
import {renderLocalScore} from '../../packages/media/local-score.js';
import {resolveProjectSampleDir} from '../../packages/media/sound-bank.js';
import {prepareNarration,createNarration} from './edit-narration.js';
import {runEditMotion,ratioToAspect} from './edit-motion.js';
import {toSrt} from './edit-sound.js';
import {clipTimes} from './edit-timeline.js';

function need(ok,msg){if(!ok)throw new ProjectError('INVALID',msg)}
const round=n=>Math.round(1000*n)/1000;
const looks={
  jade:['amber_noir','brand_gold','cinematic',100,{type:'fade',duration:.3}],
  pulse:['midnight','brand_ice','electronic',120,{type:'smoothleft',duration:.3}],
  paper:['clean_paper','brand_paper','lofi',90,{type:'dissolve',duration:.3}]
};
function resolvePromoTransition(spec,fallback){
  const raw=spec.transitions===undefined?true:spec.transitions;
  if(raw===false||raw===null||raw==='none')return null;
  if(raw===true)return fallback;
  try{return normalizeTransitionIn(raw,1)}
  catch(e){throw new ProjectError('INVALID',e.message)}
}
export function promoPlan(spec,state){
  const {brand,text,look='jade',ratio='16:9',images=[],logoId,slogan='',speak=true}=spec;
  need(typeof brand==='string'&&brand.trim()&&brand.length<=60&&typeof slogan==='string'&&slogan.length<=80,'品牌名称须为 1–60 字，标语最多 80 字');
  need(typeof text==='string'&&text.trim()&&text.length<=1800,'请填写宣传片文案，最多 1800 字');
  need(typeof look==='string'&&Object.hasOwn(looks,look)&&['16:9','9:16','1:1'].includes(ratio)&&typeof speak==='boolean','请检查宣传片风格、画幅和配音选项');
  const image=id=>state.assets.some(a=>a.kind==='image'&&a.id===id);
  need(Array.isArray(images)&&images.length<=40&&images.every(image)&&(logoId==null||image(logoId)),'请使用当前作品内的图片和品牌标志');
  const [theme,preset,music,bpm,defaultTransition]=looks[look];
  const transitionIn=resolvePromoTransition(spec,defaultTransition);
  const style=brandStyle({preset,...spec.captionStyle});
  const lines=text.split(/\r?\n|(?<=[。！？!?；;])\s*|(?<=\.)\s+/u).map(s=>s.trim()).filter(Boolean);
  need(lines.length<=40&&lines.every(s=>s.length<=90),'文案请分为 1–40 句，每句不超过 90 字');
  const parts=lines.length<=2?[null,...lines,null]:lines;
  const shots=[],cues=[],sfxCues=[];
  let clock=0,next=0;
  const beat=60/bpm;
  for(const [i,line] of parts.entries()){
    const first=i===0,last=i===parts.length-1;
    const compare=!first&&!last&&images.length>1&&/对比|比较|版本|前后|两版|第一版|before|compare|versus/i.test(line);
    const template=first?'brand_intro':last?'brand_outro':compare?'brand_compare':'brand_feature';
    const assets={};
    if(first||last){if(logoId)assets.logo=logoId}
    else if(images.length){
      assets.primary=images[next++%images.length];
      if(compare)assets.secondary=images[next++%images.length];
    }
    const weight=Array.from(line||'').reduce((n,c)=>n+(/\s/.test(c)?0:/[a-z]/i.test(c) ? .38 : 1),0);
    const len=Math.max(first||last?3:2.5,Math.ceil((weight/4.3+1.12)/beat)*beat);
    const start=round(clock),end=round(clock+len);
    const focus=focusWord(line||'',style);
    const title=first||last?brand:focus||line.slice(0,18);
    const subtitle=first?slogan:last?slogan||focus:'';
    const badge=first||last?'':brand+'   /   '+String(i).padStart(2,'0');
    shots.push({template,start,end,title,subtitle,badge,assets,theme,focus,...(!first&&transitionIn&&{transitionIn})});
    if(line)cues.push({start:round(start+.28),end:round(end-.17),text:line});
    sfxCues.push({at:round(start+.05),kind:first?'boom':last?'bell':compare?'hit':'whoosh',volume:first ? .22 : .14});
    clock=end;
  }
  need(clock<=300,'这份文案预计超过 5 分钟，请精简后再试');
  return {shots,cues,sfxCues,ratio,look,duration:clock,speak,music,bpm,captionStyle:style,...(transitionIn&&{transitionIn})};
}

export async function buildPromo({p,s,spec,proposal,job,signal,store,tmp,save,folder,fileOf,seconds,routeVoice=null}){
  const {duration,shots,sfxCues,ratio,music,bpm,cues,captionStyle}=proposal;
  const stage={...s,plan:{clips:[],ratio,ducking:'off',volume:.33,sfxCues,captionStyle,burnCaptions:true,subtitleMode:'fixed'}};
  if(proposal.speak){
    job.step='按镜头时长合成旁白';
    const request=prepareNarration({cues,engine:spec.engine,voice:spec.voice,duckDb:9,maxSpeed:1.45},s,duration,id=>fileOf(id).path,{routeVoice});
    await createNarration({request,tmp,signal,store,save:n=>{
      stage.plan.narration=n;
      stage.plan.subtitle=n.subtitleId;
    }});
  }else{
    const file=path.join(tmp,'promo.srt');
    fs.writeFileSync(file,toSrt(cues),{flag:'wx'});
    stage.plan.subtitle=(await store(file,'宣传片字幕.srt')).id;
  }
  for(const [i,shot] of shots.entries()){
    signal.throwIfAborted();
    job.step='渲染品牌镜头 '+(i+1)+' / '+shots.length;
    const nextShot=shots[i+1];
    const nextOv=nextShot?.transitionIn
      ? Math.min(nextShot.transitionIn.duration,Math.min(shot.end-shot.start,nextShot.end-nextShot.start)*.4)
      : 0;
    const frames=Math.round((shot.end+nextOv)*30)-Math.round(shot.start*30);
    await runEditMotion({p,s:stage,signal,folder,fileOf,seconds,ingestFile:(file,name)=>store(file,name,true),
      commit:plan=>{
        if(shot.transitionIn&&plan.clips.length>1){
          plan={...plan,clips:plan.clips.map((c,idx)=>idx===plan.clips.length-1?{...c,transitionIn:shot.transitionIn}:c)};
        }
        stage.plan=plan;
      },spec:{...shot,action:'add',placement:'clip',duration:Math.min(30,round(frames/30)),fps:30,
        aspectRatio:ratioToAspect(ratio),resolution:'1080p',engine:'chrome',checkSheet:false}});
  }
  const starts=clipTimes(stage.plan.clips).map(c=>c.from);
  job.step='按切点制作配乐和音效';
  const file=path.join(tmp,'promo.wav');
  await renderLocalScore({file,duration:seconds(stage.plan),style:music,bpm,seed:3,cues:starts.slice(1),sampleDir:resolveProjectSampleDir(p.root)});
  signal.throwIfAborted();
  stage.plan.music=(await store(file,'宣传片配乐.wav')).id;
  save(stage.plan);
}
