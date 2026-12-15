import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {ProjectError} from '../../packages/project/index.js';
import {parseKaraoke,alignKaraoke,changeClock} from '../../packages/media/lyric-sync.js';
import {recognizer,recognitionKey} from '../../packages/media/runtime/asr.js';
import {recognizeSong} from '../../packages/media/lyric-voice.js';
import {draftFromVoice,draftText,scanLyrics} from '../../packages/media/lyric-auto.js';
import {pictureEvidence,reconcileDraft,motionPlan,renderOriginal} from '../../packages/media/lyric-picture.js';
import {renderLayer} from '../../packages/media/lyric-layer.js';
import {renderLyrics} from '../../packages/media/lyric-render.js';
import {probe} from '../../packages/media/tools.js';
import {lyricStyles} from '../workbench/lyric-motion.js';

const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0,24);
const need=(ok,msg,code='INVALID')=>{if(!ok)throw new ProjectError(code,msg)};
const summary=t=>({id:t.id,token:t.token,audio:t.audio,count:t.words.length,review:t.words.filter(w=>w.review).length,
  engine:t.engine,draft:!!t.draft,corrections:t.corrections??0,scan:t.scan});
export const trackList=s=>Object.values(s.lyricTracks??{}).map(summary);

function settings(spec,s,a){
  const auto=spec.action==='auto';
  const layer=spec.layerOnly??false;
  need(typeof layer==='boolean'&&!(layer&&spec.preserveMotion),'请只选一种原动效校时方式');
  const preserve=layer||(spec.preserveMotion??false);
  need(typeof preserve==='boolean'&&(!preserve||(auto&&a.kind==='video'&&a.duration<=96&&
    spec.ratio===undefined&&(spec.background===undefined||spec.background===a.id)&&
    (spec.cover===undefined||spec.cover==='auto'))),'保留原动效请用 96 秒内有声原视频和自动画幅，勿另选背景或覆盖区域');
  const {style='pop',background=auto&&a.kind==='video'?a.id:null,cover=auto?'auto':'off'}=spec;
  const bg=background&&s.assets.find(v=>v.id===background&&['video','image'].includes(v.kind));
  need(!background||bg,'请选择本项目的视频或图片作为背景');
  const ratio=spec.ratio??(auto&&bg&&bg.width>=bg.height?(bg.width===bg.height?'1:1':'16:9'):'9:16');
  need(Object.hasOwn(lyricStyles,style)&&['9:16','16:9','1:1'].includes(ratio),'请选择歌词动效和画幅');
  if(!['off','auto'].includes(cover)){
    need(Number.isFinite(cover?.center)&&Number.isFinite(cover?.height)&&cover.height>=.06&&cover.height<=.4&&
      cover.center>=cover.height/2&&cover.center<=1-cover.height/2,'请检查覆盖条位置与高度');
  }
  return {style,background,bg,ratio,cover,preserve,layer,width:ratio==='16:9'?1280:720,height:ratio==='9:16'?1280:720};
}

export function lyricOperation({s,spec,file,media,dest,save,start}){
  const {action='read'}=spec;
  const tracks=s.lyricTracks??={};
  const track=tracks[spec.id??s.activeLyrics];
  const reply=lyrics=>({mode:'edit',projectId:s.projectId,revision:s.revision,lyrics});
  const activate=t=>{s.activeLyrics=t.id;save()};
  function outputFor(t,opts,scan){
    const {style,background,ratio,width,height,bg,cover}=opts;
    let band=null;
    if(cover==='auto'&&scan?.status==='detected'){
      // Source coordinates must follow FFmpeg's fit-and-pad transformation.
      const fit=Math.min(1,width*bg.height/(height*bg.width));
      band={center:.5+(scan.center-.5)*fit,height:scan.height*fit,until:scan.until};
    }else if(typeof cover==='object')band={center:cover.center,height:cover.height};
    const key=hash([t.token,style,background,ratio,...(band?['solid-v2',band]:[])]);
    const prior=s.outputs.findLast(o=>o.lyrics?.key===key&&fs.existsSync(path.join(dest,o.id+'.mp4')));
    return {prior,meta:{key,track:t.id,style,background,ratio,token:t.token,cover:band,scan:scan?.status,review:summary(t).review}};
  }
  async function render(job,tmp,t,a,opts,picture){
    const {style,width,height,bg,cover}=opts;
    const signal=job.controller.signal;
    let scan,plan;
    if(cover==='auto'&&bg?.kind==='video'){
      job.step='在本机检查画面里的原歌词';
      if(opts.preserve){
        job.step='匹配原动效和演唱时间';
        picture??=await pictureEvidence(file(bg.id),bg,t.words,tmp,signal,media);
        scan=picture.scan;
        plan=motionPlan(t.words,picture.evidence,a.duration,scan.until);
      }else scan=picture?.scan??await scanLyrics(file(bg.id),bg,t.words,tmp,signal,media);
      signal.throwIfAborted();
      t.scan={...scan,background:bg.id};save();
    }
    if(opts.preserve)need(plan,'画面中的唱词匹配不足，已保留时间轴。可用一键识别并出片添加新动效');
    let {prior,meta}=outputFor(t,opts,scan);
    if(plan){
      const key=hash([opts.layer?'layer-sharp-v2':'original-sharp-v2',t.token,plan.points]);
      meta={...meta,key,cover:null,layout:opts.layer?'panels':'gap-panels',style:opts.layer?'layer':'original',ratio:'source',anchors:plan.anchors};
      prior=s.outputs.findLast(o=>o.lyrics?.key===key&&fs.existsSync(path.join(dest,o.id+'.mp4')));
    }
    if(prior){job.results=[prior.id];return}
    const output=path.join(tmp,'lyrics.mp4');
    const input=await probe(file(a.id),{signal});
    if(opts.layer)meta.layer=await renderLayer({file:file(a.id),output,dir:tmp,job,plan,scan,words:t.words,width:a.width,
      height:a.height,duration:a.duration,copyAudio:input.audio?.codec==='aac'});
    else if(plan)await renderOriginal({file:file(a.id),output,job,plan,scan,words:t.words,width:a.width,height:a.height,
      duration:a.duration,copyAudio:input.audio?.codec==='aac'});
    else await renderLyrics({words:t.words,style,audio:file(a.id),copyAudio:input.audio?.codec==='aac',
      background:bg&&file(bg.id),still:bg?.kind==='image',cover:meta.cover,width,height,duration:a.duration,job,dir:tmp,output});
    const info=await probe(output,{signal});
    need(info.video&&info.audio&&Math.abs(info.duration-a.duration)<.2,'导出时长或音轨校验失败');
    const target=path.join(dest,job.id+'.mp4');
    signal.throwIfAborted();
    fs.renameSync(output,target);
    const item={id:job.id,kind:'output',mode:'lyrics',revision:s.revision,ext:'.mp4',width:info.video.width,height:info.video.height,duration:info.duration,
      file:path.join('剪辑','导出',job.id+'.mp4'),lyrics:meta};
    s.outputs.push(item);
    try{save()}catch(e){s.outputs.pop();fs.rmSync(target,{force:true});throw e}
    job.results=[job.id];
  }
  if(action==='analyze'||action==='auto'){
    const auto=action==='auto',sources=s.assets.filter(v=>v.hasAudio);
    if(spec.id!=null)need(typeof spec.id==='string'&&track&&Object.hasOwn(tracks,spec.id),'所选时间轴与音轨不匹配');
    const source=spec.audio??(spec.id?track?.audio:sources.length===1?sources[0].id:null);
    const a=sources.find(v=>v.id===source);
    need(a&&a.duration<=1800,'请选择带声音的歌曲或视频，超过 30 分钟请分段处理');
    need(spec.text===undefined||typeof spec.text==='string','请填写有效歌词');
    const draft=!spec.text?.trim();
    const {language=draft?'auto':'zh',separate=!draft}=spec;
    need(typeof language==='string'&&/^(auto|[a-z]{2,3})$/.test(language)&&typeof separate==='boolean','请检查识别语言和人声分离设置');
    need(!auto||!spec.realign,'重新对齐请使用 analyze 和原时间轴 token');
    if(auto&&spec.id)need(draft&&track.audio===a.id,'时间轴与音轨不匹配或同时提供了新歌词');
    const opts=auto&&settings(spec,s,a);
    const rows=draft?null:parseKaraoke(spec.text,a.duration);
    const needsAsr=draft||rows.some(row=>!row.groups.length);
    const tool=needsAsr?recognizer():null;
    const signature=recognitionKey(tool);
    const base=[a.id,draft?null:spec.text,language,separate];
    const sourceKey=hash(base),id=needsAsr?hash([...base,signature]):sourceKey;
    let existing=tracks[id];
    // Retain edits made with earlier models, including pre-registry projects.
    const previous=Object.values(tracks).findLast(t=>t.audio===a.id&&(t.id===sourceKey||t.sourceKey===sourceKey)&&
      (!tool||t.words.some(w=>w.source==='user')));
    if(previous&&!spec.realign)existing=previous;
    if(spec.realign&&!existing&&track?.audio===a.id&&(track.id===sourceKey||track.sourceKey===sourceKey))existing=track;
    if(auto&&draft){
      const saved=Object.values(tracks).filter(t=>t.audio===a.id&&(t.engine==='lrc'||t.words.some(w=>w.source==='user')));
      existing=spec.id?track:saved.find(t=>t.id===s.activeLyrics)??saved.at(-1)??existing;
    }
    if(existing&&!spec.realign){
      activate(existing);
      if(!auto)return reply({...summary(existing),reused:true});
      return start('lyric_render',(job,tmp)=>render(job,tmp,existing,a,opts));
    }
    if(existing)need(spec.token===existing.token,'歌词已修改，请重新读取后再对齐','CONFLICT');
    return start(auto?'lyric_render':'lyric_align',async(job,tmp)=>{
      let asr;
      if(needsAsr){
        const kit=(draft?'lyrics-dtw-v2-':'lyrics-asr-v2-')+signature+'-'+language+'-'+separate;
        asr=!spec.realign&&media.measurement(a.digest,kit);
        if(!asr){
          asr=await recognizeSong(file(a.id),path.join(tmp,'voice.wav'),job,language,separate,draft,tool??{engine:'none'});
          if(asr?.words.length)media.saveMeasurement(a.digest,kit,asr);
        }
      }
      if(draft)need(asr,'请在「Agent 与媒体工具」检查 Whisper 或导入带时间的 LRC','ASR_UNAVAILABLE');
      let data=draft?draftFromVoice(asr,a.duration):{words:alignKaraoke(rows,a.duration,asr?.words??[]),text:spec.text};
      job.controller.signal.throwIfAborted();
      let picture;
      if(draft&&a.kind==='video'&&a.duration<=96){
        job.step='在本机对照画面原词与听写';
        picture=await pictureEvidence(file(a.id),a,data.words,tmp,job.controller.signal,media);
        job.controller.signal.throwIfAborted();
        data=reconcileDraft(data,picture.evidence);
        data.scan={...picture.scan,background:a.id};
      }
      const t=tracks[id]={id,sourceKey,audio:a.id,...data,draft,engine:needsAsr?asr?.engine??'estimated':'lrc',token:randomUUID()};
      activate(t);
      if(auto)await render(job,tmp,t,a,opts,opts.bg?.id===a.id?picture:undefined);
    });
  }
  need(track&&Object.hasOwn(tracks,track.id),'请先选择歌曲并对齐歌词');
  if(action==='read'){
    const {offset=0,count=100}=spec;
    need(Number.isInteger(offset)&&offset>=0&&Number.isInteger(count)&&count>=1&&count<=3500,'请检查歌词分页范围');
    return reply({...summary(track),offset,words:track.words.slice(offset,offset+count).map((w,i)=>({...w,index:offset+i})),
      ...(spec.includeText===true&&{text:track.text})});
  }
  need(spec.token===track.token,'歌词时间轴已变化，请刷新后重试','CONFLICT');
  const audio=s.assets.find(a=>a.id===track.audio);
  if(action==='correct'){
    const words=changeClock(track.words,spec.changes,audio.duration);
    if(track.draft)track.text=draftText(words);
    else need(!spec.changes.some(c=>c.text!==undefined),'导入歌词请修改原文后再对齐');
    track.words=words;track.token=randomUUID();activate(track);
    return reply(summary(track));
  }
  need(action==='render','请选择歌词动效和画幅');
  const opts=settings(spec,s,audio);
  if(opts.cover!=='auto'||opts.bg?.kind!=='video'){
    const {prior}=outputFor(track,opts);
    if(prior)return reply({reused:true,output:prior});
  }
  return start('lyric_render',(job,tmp)=>render(job,tmp,track,audio,opts));
}
