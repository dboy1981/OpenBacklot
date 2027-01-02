import { editAdvice } from './craft-evidence.js';
// Independent, local edits. The source bin, timeline snapshots and exports move
// together with the project. No storyboard, generation slot or model is involved.
import fs from 'node:fs';
import path from 'node:path';
import {applyEditDefaults} from './edit-learning.js';
import {createHash,randomUUID} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {ProjectError,REFERENCE_ONLY,parseSlot} from '../../packages/project/index.js';
import {detectMedia, MEDIA_TYPES} from '../../packages/production/media-format.js';
import {probe,run,frameAt,locate,resolvePixelCrop,sampleImageRegion,detectImageBounds} from '../../packages/media/tools.js';
import {extractFilmstrip} from '../../packages/media/post-repair.js';
import {parseSrtCues,postProcessEpisode} from '../../packages/media/compose.js';
import {allowedRoots} from './media.js';
import {startBatch,batchPage,runBatch} from './edit-batch.js';
import {localQC,localPair,localSeam,localSeamRanges,localJoin,localBackdrop,measureSource} from './video-tools.js';
import {spliceTakesLocal} from '../../packages/media/post-repair.js';
import {replaceBackdrop,BACKDROP_MAX_SECONDS} from '../../packages/media/backdrop.js';
import {effectsFor,effectGraph} from './edit-effects.js';
import {normalizeKeyframes,normalizeCameraMotion,compileClipKeyframeGraph,CAMERA_MOTION_PRESETS,KEYFRAME_EASINGS} from '../../packages/media/keyframes.js';
import {TRANSITION_CATALOG,VFX_CATALOG,EXTENDED_COLOR_GRADES,GRADE_NAMES,normalizeTransitionIn,normalizeClipVfx,compileClipVfxChain,buildTransitionJoinGraph} from '../../packages/media/effects-library.js';
import {BLEND_MODES,MASK_SHAPES,normalizeLayers,applyCompositeLayersToVideo} from '../../packages/media/compositor.js';
import {SPEED_MIN,SPEED_MAX,SPEED_CURVE_PRESETS,normalizeSpeedCurve,clipOutputDuration,buildSpeedRampSlices,buildSpeedRampFilterGraph} from '../../packages/media/speed-ramp.js';
import {planSpeedPad,padShortClipForGeneration,restorePaddedClip} from '../../packages/media/speed-pad.js';
import {analyzeBeatGrid,shiftBeatGridToTimeline,evaluateCutBeatAlignment,planBeatSync} from '../../packages/media/beat-edit.js';
import {DIRECTOR_STYLES,analyzeAssetHighlights,buildDirectedVariants} from './edit-director.js';
import {MV_PRESETS,mvOutputRatio} from '../../packages/media/mv-engine.js';
import {AD_TEMPLATES,AD_PLATFORMS} from '../../packages/media/ad-engine.js';
import {runMvOperation} from './edit-mv.js';
import {runAdOperation} from './edit-ad.js';
import {runLibraryOperation} from './edit-library.js';
import {getAssetPack,PACK_KINDS} from '../../packages/project/asset-library.js';
import {traceRange,outputPlan} from './edit-trace.js';
import {seamOptions} from './edit-seams.js';
import {prioritize,compactFrames} from './edit-priority.js';
import {lyricOperation,trackList} from './edit-lyrics.js';
import {autoEdit} from './edit-auto.js';
import {runEditPipeline} from './edit-pipeline.js';
import {removePictureFiles,pictureOperation,pictureInfo,pictureReceipt,pictureSearch,pictureHits,runningPicture} from './edit-picture-preview.js';
import {normalizeOverrides,windowPlan} from './edit-picture.js';
import {recutPlan} from './edit-recut.js';
import {storyPlan} from './edit-story.js';
import {intentPlan} from './edit-intent.js';
import {polishPlans,inspectCut,compareCuts} from './edit-decisions.js';
import {roughCut} from './edit-trim.js';
import {similarShots} from './edit-shots.js';
import {nextShot,scanShots,searchLibrary,assemble} from './edit-assembly.js';
import {sheetKey,observationSheet,evidence,storeVisual,observations,timelineIndex,searchIndex,highlight} from './edit-vision.js';
import {selectPerceptionAgentRoute} from './perception-router.js';
import {planVariants,voiceRanges} from './edit-variants.js';
import {listen} from './edit-listen.js';
import {planSpeechEdit,motionSpans} from './edit-speech.js';
import {scriptLines,scriptPage,selectLines,replaceLineText,recognizeTimeline} from './edit-script.js';
import {Readable} from 'node:stream';
import {syncClips,mappedCues,toSrt,fadeFields,audioChain,pauseReport,protectPauses,loudnessReport,mixAuditReport} from './edit-sound.js';
import {clipTimes,navigation,navigate,patchPlan,diffAgentChanges} from './edit-timeline.js';
import {referenceOperation} from './reference-film.js';
import {blueprintOperation} from './blueprint-studio.js';
import {MUSIC_FITS,planMusicFit,renderMusicBed} from '../../packages/media/music-fit.js';
import {STINGER_KINDS,BGM_TONE_KEYS,resolveProjectSampleDir} from '../../packages/media/sound-bank.js';
import {renderWebMotion,renderWebMotionFrame,WEB_MOTION_TEMPLATES,WEB_MOTION_THEMES} from '../../packages/media/web-motion.js';
import {normalizeCaptionStyle,normalizeCallouts,estimateWordsFromCues,markEmphasisWords} from '../../packages/media/caption-motion.js';
import {applyCaptionOverlayToVideo} from '../../packages/media/overlay-render.js';
import {normalizeMotionOverlays,applyMotionOverlaysToVideo,runEditMotion,sequenceDurations,inlineImageAsset,normalizeAssetRefs,listMotionOverlays,planMotionBatchUpdate} from './edit-motion.js';
import {buildEditContactSheet} from './edit-inspect.js';
import {resolveLibraryMotionTemplate} from '../../packages/project/asset-pack.js';
import {musicReport,musicMeasure} from './edit-music.js';
import {keyReport} from './edit-key.js';
import {promoPlan,buildPromo} from './edit-promo.js';
import {brandStyle,isBrandStyle,applyBrandCaptions} from '../../packages/media/brand-captions.js';
import {mixNarration} from '../../packages/media/narration.js';
import {renderLocalScore,SCORE_STYLES} from '../../packages/media/local-score.js';
import {normalizeNarration,prepareNarration,changeNarration,createNarration,narrationBrief} from './edit-narration.js';
import {buildBundle} from './edit-bundle.js';
import {matchSources,relinkPlan,relinkWarnings,describe as describeSource} from './edit-relink.js';

const need=(ok,msg,code='INVALID')=>{if(!ok)throw new ProjectError(code,msg)};
const round=n=>Math.round(n*1000)/1000;
const number=(x,min,max)=>Number.isFinite(x)&&x>=min&&x<=max;
const base='剪辑';
const manifest=base+'/时间线.json';
const newPlan=(p)=>{
  const tpl=p?.manifest?.template,spec=p?.manifest?.specialty;
  const plan={clips:[],ratio:'auto',music:null,volume:.18,subtitle:null};
  if(tpl==='vlog') return {...plan,grade:'natural_film'};
  if(tpl==='trailer') return {...plan,ratio:'16:9',grade:'cold_noir'};
  if(tpl==='ecommerce'||spec==='ad') return {...plan,ratio:'9:16',grade:'vivid_ad'};
  if(tpl==='gaming_montage') return {...plan,ratio:'9:16',grade:'cyber_neon'};
  if(spec==='oral') return {...plan,ratio:'9:16',ducking:'speech'};
  return plan;
};
function folder(p,part=''){
  const root=path.join(p.root,base);
  for(const d of [root,...(part?[path.join(root,part)]:[])]) {
    if(!fs.existsSync(d)) fs.mkdirSync(d);
    need(fs.lstatSync(d).isDirectory(),'剪辑目录已被替换','CONFLICT');
  }
  return path.join(root,part);
}
function load(p){
  need(p.manifest.mode==='edit','请在纯剪辑项目中使用此操作');
  const f=path.join(folder(p),'时间线.json');
  if(!fs.existsSync(f)) return {projectId:p.manifest.projectId,mode:'edit',revision:0,assets:[],plan:newPlan(p),history:[],outputs:[]};
  need(fs.lstatSync(f).isFile(),'剪辑记录已被替换','CONFLICT');
  const state=JSON.parse(fs.readFileSync(f,'utf8'));
  need(state.projectId===p.manifest.projectId,'剪辑记录与项目不符','CONFLICT');
  return state;
}
const persist=(p,s)=>p.writeDerived(manifest,JSON.stringify(s));
// Keep exports and their draft plans intact. A single manifest write moves the
// entire selection, without changing the timeline revision or its undo stack.
function moveOutputs(p,s,spec){
  need(Object.keys(spec).every(k=>['op','ids'].includes(k))&&Array.isArray(spec.ids)&&spec.ids.length>0&&
    spec.ids.every(id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id)),'请选择要处理的版本');
  const restoring=spec.op==='restore_outputs';
  const ids=new Set(spec.ids),trash=s.trashedOutputs??[];
  const all=new Map([...s.outputs,...trash].map(o=>[o.id,o]));
  const hidden=new Set(trash.map(o=>o.id));
  for(const id of ids){
    need(all.has(id),'找不到指定的版本','NOT_FOUND');
    if(restoring)hidden.delete(id);
    else hidden.add(id);
  }
  // New renders append while older exports may still be in the trash.
  const order=[...new Set([...(s.outputOrder??[]),...all.keys()])].filter(id=>all.has(id));
  s.outputs=order.filter(id=>!hidden.has(id)).map(id=>all.get(id));
  if(hidden.size){
    s.outputOrder=order;
    s.trashedOutputs=order.filter(id=>hidden.has(id)).map(id=>all.get(id));
  }else{
    delete s.outputOrder;
    delete s.trashedOutputs;
  }
  if(restoring)for(const id of ids)mediaFile(p,s,id);
  persist(p,s);
}
const joinSpec=spec=>need(Object.keys(spec).every(k=>['op','id','compareId','offsetSeconds','window','pick','insert'].includes(k)),
  '找接缝仅支持 id、compareId、offsetSeconds、window、pick 和 insert 参数');
// The clip to change and its new backdrop, both from this project's library.
function backdropSpec(p,s,spec){
  need(Object.keys(spec).every(k=>['op','id','clip','background','at','shadow','match','apply','insert','waitMs'].includes(k)),
    '换背景仅支持 id 或 clip、background、at、shadow、match、apply、insert 和 waitMs 参数');
  need((spec.clip===undefined)!==(spec.id===undefined),'请用 clip 指定时间线片段，或用 id 指定素材');
  need(spec.clip===undefined||Number.isInteger(spec.clip)&&spec.clip>=1&&spec.clip<=s.plan.clips.length,'片段序号无效');
  const clip=spec.clip===undefined?null:s.plan.clips[spec.clip-1];
  const from=s.assets.find(a=>a.id===(clip?.id??spec.id)&&a.kind==='video');
  need(from,'请选择素材库中的视频','NOT_FOUND');
  need(from.duration<=BACKDROP_MAX_SECONDS,'换背景一次最多处理 '+BACKDROP_MAX_SECONDS+' 秒，请先导出需要的一段再导入');
  const scene=s.assets.find(b=>b.id===spec.background&&['video','image'].includes(b.kind)&&b.id!==from.id);
  need(scene,'请用 background 指定本作品里的另一份图片或视频作新背景','NOT_FOUND');
  need([spec.shadow,spec.match].every(v=>v===undefined||number(v,0,1)),'shadow 与 match 取 0–1');
  need(spec.at===undefined||number(spec.at,0,from.duration),'at 须为原片范围内的秒数');
  need([spec.apply,spec.insert].every(v=>v===undefined||typeof v==='boolean'),'apply 与 insert 须为布尔值');
  const at=spec.at??(clip?round(((clip.start??0)+(clip.end??from.duration))/2):undefined);
  const open=a=>({...a,file:mediaFile(p,s,a.id).path});
  return {from:open(from),scene:open(scene),look:{shadow:spec.shadow,match:spec.match},at};
}
function mediaFile(p,state,id){
  const a=[...state.assets,...state.outputs,...(state.picturePreview?.files??[])].find(a=>a.id===id);
  need(a && /^[a-f0-9-]{36}$/.test(id),'找不到剪辑素材','NOT_FOUND');
  const ext=a.ext;
  need(Object.hasOwn(MEDIA_TYPES,ext)||ext==='.srt','素材格式无效');
  const file=path.join(folder(p,a.kind==='preview'?'试剪':a.kind==='output'?'导出':'素材'),id+ext);
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  need(stat?.isFile()&&stat.nlink===1,'素材不存在或已被替换','CONFLICT');
  return {path:file,size:stat.size,mime:MEDIA_TYPES[ext]?.mime??'application/x-subrip'};
}
function validate(plan,assets){
  need(plan&&Array.isArray(plan.clips)&&plan.clips.length<=500,'时间线须为数组，最多 500 段');
  const clips=plan.clips.map((c,i)=>{
    const item=assets.find(a=>a.id===c?.id);
    need(['video','image'].includes(item?.kind),'片段 '+(i+1)+' 缺少视频或图片');
    const {start=0,end=item.duration,speed=1,volume=1}=c;
    need(number(start,0,86400)&&number(end,start+.04,item.kind==='image'?3600:item.duration)&&
      number(speed,SPEED_MIN,SPEED_MAX)&&number(volume,0,2),'第 '+(i+1)+' 段的入点、出点、速度或音量无效');
    need(c.picture==null||item.kind==='video'&&assets.some(a=>a.kind==='image'&&a.id===c.picture),'画中画必须使用素材库图片和视频片段');
    let pictureRect=null;
    if(c.picture&&c.pictureRect!=null){
      need(typeof c.pictureRect==='object'&&!Array.isArray(c.pictureRect),'第 '+(i+1)+' 段的配图位置须为对象');
      const {x,y,w,h}=c.pictureRect;
      need(number(x,0,0.95)&&number(y,0,0.95)&&number(w,0.08,0.95)&&number(h,0.08,0.95)&&x+w<=1.001&&y+h<=1.001,
        '第 '+(i+1)+' 段的配图区域须在 0–1 画幅内，宽高 0.08–0.95');
      pictureRect={x:round(x),y:round(y),w:round(Math.min(w,1-x)),h:round(Math.min(h,1-y))};
    }
    const {fit='pad',focusX=.5,focusY=.5}=c;
    need(['pad','crop','blur'].includes(fit)&&number(focusX,0,1)&&number(focusY,0,1),'第 '+(i+1)+' 段的画面适配或取景位置无效');
    need(c.locked===undefined||typeof c.locked==='boolean','第 '+(i+1)+' 段的锁定标记无效');
    const framing=fit==='crop'?{fit,focusX,focusY}:fit==='blur'?{fit}:{};
    let speedCurve=null,transitionIn=null,cameraMotion=null,keyframes=null,vfx=null;
    try{
      speedCurve=normalizeSpeedCurve(c.speedCurve);
      need(!speedCurve||item.kind==='video','第 '+(i+1)+' 段的曲线变速仅支持视频片段');
      transitionIn=normalizeTransitionIn(c.transitionIn,i);
      cameraMotion=normalizeCameraMotion(c.cameraMotion);
      keyframes=normalizeKeyframes(c.keyframes);
      vfx=normalizeClipVfx(c.vfx);
    }catch(e){throw new ProjectError('INVALID','第 '+(i+1)+' 段：'+e.message)}
    const dur=clipOutputDuration({start,end,speed,...(speedCurve&&{speedCurve})});
    return {id:c.id,start,end,speed,volume,...(speedCurve&&{speedCurve}),...(transitionIn&&{transitionIn}),...(cameraMotion&&{cameraMotion}),...(keyframes&&{keyframes}),...(vfx&&{vfx}),...framing,...(c.locked&&{locked:true}),...normalizeOverrides({...c,start,end,speed},assets),...effectsFor(c,item,assets),...(c.picture&&{picture:c.picture,...(pictureRect&&{pictureRect})}),...fadeFields(c,item,dur),anchor:c.anchor};
  });
  const {music=null,subtitle=null,volume=.18,ratio='auto'}=plan;
  need(plan.lockedTrack===undefined||typeof plan.lockedTrack==='boolean','轨道锁定选项无效');
  need(!music||assets.some(a=>a.id===music&&a.kind==='audio'),'音乐素材无效');
  need(!subtitle||assets.some(a=>a.id===subtitle&&a.kind==='subtitle'),'字幕素材无效');
  need(number(volume,0,1)&&['auto','16:9','9:16','1:1'].includes(ratio),'音量或画幅无效');
  // 入点、适配、变速和音色只属于当前这首音乐；换曲或停用后回到默认。
  const musicStart=music?plan.musicStart??0:0,musicFit=music?plan.musicFit??'loop':'loop';
  const musicSpeed=music?plan.musicSpeed??1:1,musicTone=music?plan.musicTone??'none':'none';
  need(number(musicStart,0,Math.max(0,assets.find(a=>a.id===music)?.duration-1||0))&&MUSIC_FITS.includes(musicFit),
    '配乐入点须早于音乐结束前 1 秒，适配方式为 loop、bars 或 ending');
  need(number(musicSpeed,.75,1.25)&&BGM_TONE_KEYS.includes(musicTone),
    '配乐速度须为 0.75–1.25，音色为 none、bass_boost、club_punch 或 warm_lofi');
  let sfxCues=[];
  if(plan.sfxCues!==undefined&&plan.sfxCues!==null){
    need(Array.isArray(plan.sfxCues)&&plan.sfxCues.length<=60,'音效打点须为数组，最多 60 条');
    sfxCues=plan.sfxCues.map((q,i)=>{
      need(q&&typeof q==='object'&&!Array.isArray(q)&&Object.keys(q).every(k=>['kind','at','duration','volume'].includes(k)),
        '第 '+(i+1)+' 条音效打点字段无效');
      need(STINGER_KINDS.includes(q.kind)&&number(q.at,0,86400),
        '第 '+(i+1)+' 条音效须指定类型（'+STINGER_KINDS.join('/')+'）和有效秒数');
      const dur=q.duration===undefined?undefined:round(q.duration);
      const vol=q.volume===undefined?undefined:round(q.volume);
      need(dur===undefined||number(dur,.15,6),'第 '+(i+1)+' 条音效时长须为 0.15–6 秒');
      need(vol===undefined||number(vol,.05,1),'第 '+(i+1)+' 条音效音量须为 0.05–1');
      return {kind:q.kind,at:round(q.at),...(dur!==undefined&&{duration:dur}),...(vol!==undefined&&{volume:vol})};
    });
  }
  need(plan.burnCaptions===undefined||typeof plan.burnCaptions==='boolean','字幕烧录选项无效');
  const subtitleMode=subtitle?(plan.subtitleMode??'fixed'):'fixed';
  const grade=plan.grade??'none';
  need(GRADE_NAMES.includes(grade),'未知的剪辑调色选项');
  let lut=null;
  if(plan.lut!=null){
    const rawLut=typeof plan.lut==='string'?{id:plan.lut,intensity:1}:plan.lut;
    need(rawLut&&typeof rawLut==='object'&&!Array.isArray(rawLut)&&typeof rawLut.id==='string'&&/^[a-z0-9][a-z0-9_-]{1,63}$/.test(rawLut.id),'LUT 滤镜参数无效');
    const intensity=rawLut.intensity==null?1:Number(rawLut.intensity);
    need(number(intensity,0,1),'LUT 强度须在 0–1 之间');
    lut={id:rawLut.id,intensity:round(intensity)};
  }
  const ducking=plan.ducking??'auto';
  need(['auto','speech','off'].includes(ducking),'配乐避让模式无效');
  let captionStyle=null,callouts=[],motionOverlays=[],layers=[];
  try{
    captionStyle=isBrandStyle(plan.captionStyle)?brandStyle(plan.captionStyle):plan.captionStyle?normalizeCaptionStyle(plan.captionStyle):null;
    callouts=plan.callouts?normalizeCallouts(plan.callouts):[];
    motionOverlays=plan.motionOverlays?normalizeMotionOverlays(plan.motionOverlays):[];
    layers=plan.layers?normalizeLayers(plan.layers,assets):[];
  }catch(e){throw new ProjectError('INVALID',e.message)}
  const narration=normalizeNarration(plan.narration,assets);
  need(!narration?.enabled||narration.volume===0||!volume||music!==narration.assetId,'旁白已在独立音轨上，请勿将同一份录音再设为背景音乐');
  const speedSaved=Math.abs(musicSpeed-1)>=.001?round(musicSpeed):0;
  return {clips:syncClips(clips,subtitleMode),...(narration&&{narration}),...(plan.lockedTrack&&{lockedTrack:true}),...(grade!=='none'&&{grade}),...(lut&&{lut}),...(ducking!=='auto'&&{ducking}),music,...(musicStart&&{musicStart}),...(musicFit!=='loop'&&{musicFit}),...(speedSaved&&{musicSpeed:speedSaved}),...(musicTone!=='none'&&{musicTone}),...(sfxCues.length&&{sfxCues}),subtitle,volume,ratio,...(subtitle&&{subtitleMode,...(plan.burnCaptions===false&&{burnCaptions:false})}),...(captionStyle&&captionStyle.preset!=='none'&&{captionStyle}),...(callouts.length&&{callouts}),...(motionOverlays.length&&{motionOverlays}),...(layers.length&&{layers})};
}
const seconds=plan=>round(clipTimes(plan.clips).at(-1)?.to??0);
function planAssetIds(plan,out=new Set()){
  if(!plan||typeof plan!=='object')return out;
  for(const c of plan.clips??[]){
    if(c?.id)out.add(c.id);
    if(c?.picture)out.add(c.picture);
    if(c?.fx?.key?.background)out.add(c.fx.key.background);
    if(c?.fx?.match)out.add(c.fx.match);
    for(const o of c?.visualOverrides??[]){
      if(o?.id)out.add(o.id);
      if(o?.fx?.key?.background)out.add(o.fx.key.background);
      if(o?.fx?.match)out.add(o.fx.match);
    }
  }
  for(const l of plan.layers??[])if(l?.assetId)out.add(l.assetId);
  if(plan.music)out.add(plan.music);
  if(plan.subtitle)out.add(plan.subtitle);
  if(plan.narration?.assetId)out.add(plan.narration.assetId);
  if(plan.narration?.subtitleId)out.add(plan.narration.subtitleId);
  return out;
}
function planUsesAny(plan,ids){
  if(!ids.size)return false;
  for(const id of planAssetIds(plan))if(ids.has(id))return true;
  return false;
}
function activeAssetIds(s){
  const out=planAssetIds(s.plan);
  for(const t of Object.values(s.lyricTracks??{})){
    if(t?.audio)out.add(t.audio);
    if(t?.scan?.background)out.add(t.scan.background);
  }
  if(s.picturePreview?.revision===s.revision)planAssetIds(s.picturePreview.candidate,out);
  return out;
}
function historyAssetIds(s){
  const out=new Set();
  for(const h of s.history??[])planAssetIds(h?.plan,out);
  for(const plan of Object.values(s.drafts??{}))planAssetIds(plan,out);
  return out;
}
function commitPlan(p,s,plan,travel=false,actor=null){
  const prevRev=s.revision;
  const next=validate(plan,s.assets);
  if(!travel){
    const nav=navigation(s);
    s.navigation={undo:[...nav.undo,s.revision],redo:[]};
  }
  s.plan=next;
  s.history.push({revision:++s.revision,plan:s.plan,...(actor?{actor}:{})});
  if(!travel&&actor==='agent'){
    if(s.agentMark&&s.agentMark.agentRevision===prevRev){
      s.agentMark={baseRevision:s.agentMark.baseRevision,agentRevision:s.revision};
    }else{
      s.agentMark={baseRevision:prevRev,agentRevision:s.revision};
    }
  }else if(travel&&s.agentMark){
    const basePlan=s.agentMark.baseRevision===0?newPlan(p):s.history.find(h=>h.revision===s.agentMark.baseRevision)?.plan;
    if(basePlan&&JSON.stringify(basePlan)===JSON.stringify(s.plan))delete s.agentMark;
  }
  const stale=s.picturePreview;
  delete s.picturePreview;
  persist(p,s);
  if(stale)removePictureFiles(folder(p,'试剪'),stale.files);
}
const commit=(p,s,plan,travel=false)=>commitPlan(p,s,plan,travel,null);
async function ingest(p,s,name,stream,onDuplicate='skip'){
  const id=randomUUID(), dir=folder(p,'素材'), tmp=path.join(dir,id+'.part');
  const hash=createHash('sha256');
  try {
    await pipeline(stream,async function*(chunks){for await(const chunk of chunks){hash.update(chunk);yield chunk}},
      fs.createWriteStream(tmp,{flags:'wx',mode:0o600}));
    const digest=hash.digest('hex');
    need(!p.media.referenceOwner(digest),REFERENCE_ONLY,'FORBIDDEN');
    const existing=s.assets.find(a=>a.digest===digest);
    if(existing&&onDuplicate!=='keep'){
      if(onDuplicate!=='reuse')return null;
      mediaFile(p,s,existing.id);
      return existing;
    }
    const size=fs.statSync(tmp).size;
    need(size>0,'不能导入空文件');
    const entry={id,digest,name:path.basename(name).slice(0,200)};
    if(/\.srt$/i.test(name)){
      need(size<4*1024**2,'字幕文件过大');
      const cues=parseSrtCues(fs.readFileSync(tmp,'utf8'));
      need(cues.length>0&&cues.length<=120,'请导入含 1–120 条有效字幕的 UTF-8 SRT');
      Object.assign(entry,{kind:'subtitle',ext:'.srt',count:cues.length});
    }else{
      const head=Buffer.alloc(Math.min(size,4096)),fd=fs.openSync(tmp,'r');
      try{fs.readSync(fd,head,0,head.length,0)}finally{fs.closeSync(fd)}
      const type=detectMedia(head) ?? (size<=64*1024**2?detectMedia(fs.readFileSync(tmp)):null);
      need(type,'无法识别素材 '+entry.name);
      const info=await probe(tmp);
      const kind=type.kind==='video'&&!info.video&&info.audio?'audio':type.kind;
      const duration=kind==='image'?3:round((kind==='video'?info.video:info.audio)?.duration??info.duration);
      need((kind==='audio'?info.audio:info.video)&&number(duration,.04,86400),'无法读取有效画面或音频 '+entry.name);
      Object.assign(entry,{kind,ext:kind==='audio'&&type.kind==='video'?'.m4a':type.ext,duration,
        ...(kind!=='audio'&&{width:info.video.width,height:info.video.height}),hasAudio:!!info.audio});
    }
    fs.renameSync(tmp,path.join(dir,id+entry.ext));
    s.assets.push(entry);
    return entry;
  } finally {fs.rmSync(tmp,{force:true})}
}

// Only the local Agent may name a path, and only inside folders the user opened.
function localStream(p,caller,src){
  need(caller?.kind==='host'&&typeof src==='string'&&path.isAbsolute(src),'请用本机 Agent 导入文件或在工作台选择素材','FORBIDDEN');
  const real=fs.realpathSync(src);
  need(allowedRoots(p).some(root=>real.startsWith(root+path.sep))&&fs.statSync(real).isFile(),'文件不在可导入的目录内','FORBIDDEN');
  return fs.createReadStream(real);
}

function rawCues(p,s){
  if(!s.plan.subtitle)return [];
  const src=mediaFile(p,s,s.plan.subtitle).path;
  return parseSrtCues(fs.readFileSync(src,'utf8'));
}
function captions(p,s){return mappedCues(s.plan,rawCues(p,s))}


async function transcribe(p,s,job,language){
  const cues=await recognizeTimeline(p,s,id=>mediaFile(p,s,id).path,job,language);
  const bytes=Buffer.from(toSrt(cues));
  const created=await ingest(p,s,'原声转写 V'+s.revision+'.srt',Readable.from([bytes]));
  try{
    job.controller.signal.throwIfAborted();
    const digest=createHash('sha256').update(bytes).digest('hex');
    const src=created??s.assets.find(a=>a.kind==='subtitle'&&a.digest===digest);
    need(src,'无法保存转写文稿');
    const clips=s.plan.clips.map(({anchor,...clip})=>clip);
    commit(p,s,{...s.plan,clips,subtitle:src.id,subtitleMode:'follow',burnCaptions:false});
  }catch(e){
    if(created)fs.rmSync(path.join(folder(p,'素材'),created.id+created.ext),{force:true});
    throw e;
  }
}

// Crop anchors are fractions of available overflow, not guessed subject locations.
// The original pad graph remains the default for saved projects.
function frameGraph(c,width,height,fx){
  const source='setpts=PTS-STARTPTS,'+fx.before;
  const tempo='setpts=(PTS-STARTPTS)/'+c.speed+',fps=30,';
  const input=source+tempo;
  const fit='scale='+width+':'+height+':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1';
  const fill='scale='+width+':'+height+':force_original_aspect_ratio=increase:force_divisible_by=2,setsar=1,crop='+width+':'+height;
  // 抠像：前景保留透明通道后再适配画幅，背景铺满输出。[keybg] 由 videoInputs 换成背景输入。
  if(fx.key){
    const front=c.fit==='crop'?fill+':(iw-ow)*'+c.focusX+':(ih-oh)*'+c.focusY:fit;
    return source+fx.key.filter+','+tempo+front+'[keyfg];[keybg]'+fill+',fps=30,setpts=PTS-STARTPTS[keyback];'+
      '[keyback][keyfg]overlay=(W-w)/2:(H-h)/2:format=auto,format=yuv420p';
  }
  if(fx.crop)return source+fill+':'+fx.crop+','+tempo+'format=yuv420p';
  if(c.fit==='crop')return input+fill+':(iw-ow)*'+c.focusX+':(ih-oh)*'+c.focusY+',format=yuv420p';
  if(c.fit==='blur')return input+'split[bg][fg];[bg]'+fill+',gblur=sigma='+Math.round(Math.min(width,height)/20)+
    ',eq=brightness=-0.12[back];[fg]'+fit+'[front];[back][front]overlay=(W-w)/2:(H-h)/2,format=yuv420p';
  return input+fit+',pad='+width+':'+height+':(ow-iw)/2:(oh-ih)/2,format=yuv420p';
}

// Inputs 0 and 1 remain the base picture and its uninterrupted soundtrack.
// The replacement clock is aligned to the output frame grid, before the photo layer.
async function videoInputs(c,baseFilter,width,height,asset,file,signal,key){
  if(!c.picture&&!c.visualOverrides&&!key)return ['-map','0:v:0','-vf',baseFilter];
  const inputs=[];
  let label='base',index=2;
  if(key){
    inputs.push(...(key.file?[...(key.still?['-loop','1','-framerate','30']:['-stream_loop','-1']),'-i',key.file]:
      ['-f','lavfi','-i','color=c=0x'+key.color.slice(1)+':s='+width+'x'+height+':r=30']));
    baseFilter=baseFilter.replace('[keybg]','['+index+':v]');
    index++;
  }
  const graph=['[0:v]'+baseFilter+'[base]'];
  for(const o of c.visualOverrides??[]){
    const first=Math.ceil((o.from-c.start)/c.speed*30-1e-6),last=Math.ceil((o.to-c.start)/c.speed*30-1e-6);
    if(last<=first)continue;
    const fx=await effectGraph(o,asset,file,signal,width/height);
    const filter=frameGraph(o,width,height,fx).replace(/\[(\w+)\]/g,'[layer'+index+'_$1]');
    inputs.push('-ss',String(o.start),'-t',String(o.end-o.start),'-i',file(o.id));
    graph.push('['+index+':v]'+filter+',setpts=PTS-STARTPTS+'+first+'[insert'+index+']');
    graph.push("["+label+"][insert"+index+"]overlay=0:0:enable='gte(n,"+first+")*lt(n,"+last+")':eof_action=repeat[layer"+index+"]");
    label='layer'+index++;
  }
  if(c.picture){
    inputs.push('-i',file(c.picture));
    if(c.pictureRect){
      const pw=Math.max(2,Math.floor(width*c.pictureRect.w/2)*2);
      const ph=Math.max(2,Math.floor(height*c.pictureRect.h/2)*2);
      const px=Math.max(0,Math.min(width-2,Math.round(width*c.pictureRect.x)));
      const py=Math.max(0,Math.min(height-2,Math.round(height*c.pictureRect.y)));
      graph.push('['+index+':v]scale='+pw+':'+ph+
        ':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[photo];['+label+'][photo]overlay='+px+':'+py+':repeatlast=1[v]');
    }else{
      graph.push('['+index+':v]scale='+Math.floor(width*.36)+':'+Math.floor(height*.35)+
        ':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[photo];['+label+'][photo]overlay=W-w-W*0.045:H*0.06:repeatlast=1[v]');
    }
    label='v';
  }
  return [...inputs,'-filter_complex',graph.join(';'),'-map','['+label+']'];
}

function framingOnly(c,width,height){
  const fit='scale='+width+':'+height+':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1';
  const fill='scale='+width+':'+height+':force_original_aspect_ratio=increase:force_divisible_by=2,setsar=1,crop='+width+':'+height;
  if(c.fit==='crop')return fill+':(iw-ow)*'+(c.focusX??.5)+':(ih-oh)*'+(c.focusY??.5)+',format=yuv420p';
  if(c.fit==='blur')return 'split[rbg][rfg];[rbg]'+fill+',gblur=sigma='+Math.round(Math.min(width,height)/20)+
    ',eq=brightness=-0.12[rback];[rfg]'+fit+'[rfront];[rback][rfront]overlay=(W-w)/2:(H-h)/2,format=yuv420p';
  return fit+',pad='+width+':'+height+':(ow-iw)/2:(oh-ih)/2,format=yuv420p';
}

function appendClipMotionAndVfx(videoArgs,c,width,height,duration){
  const kf=compileClipKeyframeGraph({
    keyframes:c.keyframes,cameraMotion:c.cameraMotion,width,height,duration,fps:30,
    inLabel:'kfin',outLabel:'kfout',prefix:'ckf'
  });
  const vfx=compileClipVfxChain(c.vfx,{width,height,duration});
  if(!kf&&!vfx)return videoArgs;

  const fcIdx=videoArgs.indexOf('-filter_complex');
  if(fcIdx<0){
    const vfIdx=videoArgs.indexOf('-vf');
    const baseFilter=videoArgs[vfIdx+1];
    if(!kf&&vfx){
      const next=videoArgs.slice();
      next[vfIdx+1]=baseFilter+','+vfx;
      return next;
    }
    const graph=['[0:v]'+baseFilter+'[kfin]',kf.graph];
    let out='kfout';
    if(vfx){graph.push('['+out+']'+vfx+'[vfinal]');out='vfinal';}
    return ['-filter_complex',graph.join(';'),'-map','['+out+']'];
  }
  const mapIdx=videoArgs.lastIndexOf('-map');
  const rawMap=videoArgs[mapIdx+1];
  const curLabel=rawMap.replace(/^\[|\]$/g,'');
  const extra=[];
  let out=curLabel;
  if(kf){
    const kf2=compileClipKeyframeGraph({
      keyframes:c.keyframes,cameraMotion:c.cameraMotion,width,height,duration,fps:30,
      inLabel:out,outLabel:'kfout',prefix:'ckf'
    });
    extra.push(kf2.graph);
    out='kfout';
  }
  if(vfx){
    extra.push('['+out+']'+vfx+'[vfinal]');
    out='vfinal';
  }
  const next=videoArgs.slice();
  next[fcIdx+1]=videoArgs[fcIdx+1]+';'+extra.join(';');
  next[mapIdx+1]='['+out+']';
  return next;
}

async function render(p,s,mode,job,variant=null,home=null){
  const {signal}=job.controller;
  const full=validate(variant?.plan??s.plan,s.assets);
  const w=variant?.window;
  const {plan,audio:clock}=w?windowPlan(full,w,x=>validate(x,s.assets)):{plan:full};
  if(w&&full.narration?.enabled&&full.narration.volume>0){
    need(Math.abs(seconds(plan)-(w.end-w.start))<=.002,'局部试播改变了转场长度，旁白会错位。请扩大试播范围或试播整片');
  }
  need(plan.clips.length,'请先添加视频或图片');
  const asset=id=>s.assets.find(a=>a.id===id);
  const file=id=>mediaFile(p,s,id).path;
  const first=asset(full.clips[0].id);
  const ratio=plan.ratio==='auto'?(first.width===first.height?'1:1':first.width>first.height?'16:9':'9:16'):plan.ratio;
  const scale=mode==='preview'?360:1080;
  const width=ratio==='16:9'?scale*16/9:scale,height=ratio==='9:16'?scale*16/9:scale;
  const format={width,height,fps:30,crf:mode==='preview'?26:18,preset:'veryfast'};
  const dir=fs.mkdtempSync(path.join(folder(p),'render-'));
  const target=path.join(folder(p,w?'试剪':'导出'),job.id+'.mp4');
  try{
    const parts=[],partFiles=[],partDurs=[];
    for(const [i,c] of plan.clips.entries()){
      job.step=(variant?.label??'')+'处理片段 '+(i+1)+' / '+plan.clips.length;
      const a=asset(c.id),duration=clipOutputDuration(c);
      const input=a.kind==='image'?['-loop','1','-framerate','30']:['-ss',String(c.start)];
      const part='part-'+i+'.mp4';
      // Seek sound separately. On a shared input, tempo + padding can wait
      // indefinitely for video packets when the audio track ends first.
      const audioClock=clock?.[i];
      const startAudio=audioClock&&(c.speed!==1||c.fx?.denoise||c.fx?.voice)?audioClock.clip.start:c.start;
      const sound=a.hasAudio?['-ss',String(startAudio),'-i',file(c.id)]:['-f','lavfi','-i','anullsrc=r=48000:cl=stereo'];
      const fx=await effectGraph(clock?.[i].clip??c,asset,file,signal,width/height);
      if(c.speedCurve&&a.kind==='video'&&!c.visualOverrides&&!c.picture&&!fx.key&&!fx.crop){
        const slices=buildSpeedRampSlices(c.speedCurve,c.start,c.end);
        const ramp=buildSpeedRampFilterGraph({
          slices,fps:30,hasAudio:a.hasAudio,
          beforeVideo:fx.before,afterVideo:framingOnly(c,width,height),
          audioEffects:fx.audio,volume:c.volume,fadeIn:c.fadeIn??0,fadeOut:c.fadeOut??0
        });
        let graph=ramp.filterComplex;
        let vOut=ramp.videoOutLabel;
        const kf=compileClipKeyframeGraph({
          keyframes:c.keyframes,cameraMotion:c.cameraMotion,width,height,duration:ramp.totalDuration,fps:30,
          inLabel:vOut,outLabel:'kfout',prefix:'ckf'
        });
        if(kf){graph+=';'+kf.graph;vOut='kfout';}
        const vfx=compileClipVfxChain(c.vfx,{width,height,duration:ramp.totalDuration});
        if(vfx){graph+=';['+vOut+']'+vfx+'[vfinal]';vOut='vfinal';}
        await run('ffmpeg',['-v','error',...input,'-i',file(c.id),...sound,
          '-filter_complex',graph,'-map','['+vOut+']','-map',ramp.audioMap,
          '-t',String(ramp.totalDuration),'-c:v','libx264','-preset','veryfast','-crf',mode==='preview'?'26':'18','-c:a','aac','-ac','2','-ar','48000','-b:a','160k',path.join(dir,part)],{signal});
        partFiles.push(path.join(dir,part));
        partDurs.push(ramp.totalDuration);
        parts.push('file '+part+'\nduration '+ramp.totalDuration.toFixed(6));
      }else{
        const audio=['-map','1:a:0',...(a.hasAudio?['-af',audioChain(audioClock?.clip??c,duration,fx.audio,audioClock,startAudio!==c.start)]:[])];
        const baseFilter=frameGraph(c,width,height,fx);
        const baseVideo=await videoInputs(c,baseFilter,width,height,asset,file,signal,fx.key);
        const video=appendClipMotionAndVfx(baseVideo,c,width,height,duration);
        await run('ffmpeg',['-v','error',...input,'-i',file(c.id),...sound,...video,...audio,
          '-t',String(duration),'-c:v','libx264','-preset','veryfast','-crf',mode==='preview'?'26':'18','-c:a','aac','-ac','2','-ar','48000','-b:a','160k',path.join(dir,part)],{signal});
        partFiles.push(path.join(dir,part));
        partDurs.push(duration);
        parts.push('file '+part+'\nduration '+duration.toFixed(6));
      }
    }
    job.step='合并画面与声音';
    const list=path.join(dir,'list.txt'),joined=path.join(dir,'joined.mp4');
    const joinGraph=buildTransitionJoinGraph(partDurs,plan.clips.map(c=>c.transitionIn??null),{fps:30});
    if(joinGraph){
      job.step='合成片段转场';
      const joinInputs=partFiles.flatMap(f=>['-i',f]);
      await run('ffmpeg',['-v','error',...joinInputs,'-filter_complex',joinGraph.filterComplex,
        '-map',joinGraph.videoMap,'-map',joinGraph.audioMap,
        '-c:v','libx264','-preset','veryfast','-crf',mode==='preview'?'26':'18','-pix_fmt','yuv420p',
        '-c:a','aac','-ac','2','-ar','48000','-b:a','160k','-movflags','+faststart',joined],{signal});
    }else{
      fs.writeFileSync(list,parts.join('\n')+'\n');
      await run('ffmpeg',['-v','error','-f','concat','-safe','1','-i',list,'-c','copy','-movflags','+faststart',joined],{signal});
    }
    const narration=full.narration?.enabled&&full.narration.volume>0?full.narration:null;
    const result=path.join(dir,'done.mp4');
    const timed=full.burnCaptions!==false||full.ducking==='speech'||(full.captionStyle?.preset&&full.captionStyle.preset!=='none')?captions(p,{...s,plan:full}):[];
    const cues=full.burnCaptions===false?[]:!w?timed:timed.filter(q=>q.start<w.end&&q.end>w.start)
      .map(q=>({...q,start:round(Math.max(q.start,w.start)-w.start),end:round(Math.min(q.end,w.end)-w.start)}));
    const brand=Boolean(isBrandStyle(full.captionStyle)&&cues.length);
    const useMotionCaption=!brand&&Boolean(full.captionStyle?.preset&&full.captionStyle.preset!=='none'&&cues.length);
    const totalDur=joinGraph?joinGraph.totalDuration:seconds(plan);
    const activeCallouts=(full.callouts??[])
      .map(c=>!w?c:{...c,start:round(Math.max(c.start,w.start)-w.start),end:round(Math.min(c.end,w.end)-w.start)})
      .filter(c=>c.end>0&&c.start<totalDur&&c.end>c.start)
      .map(c=>({...c,start:round(Math.max(0,c.start)),end:round(Math.min(totalDur,c.end))}));
    const ranges=full.ducking==='speech'?voiceRanges(full,timed,s.assets):[];
    const ducking=plan.ducking==='speech'&&!ranges.length?'auto':plan.ducking??'auto';
    const burnSrt=!brand&&!useMotionCaption&&cues.length?path.join(dir,'timeline.srt'):null;
    if(burnSrt)fs.writeFileSync(burnSrt,toSrt(cues));
    else if(!brand&&!useMotionCaption)need(w||plan.burnCaptions===false||!plan.subtitle||plan.subtitleMode==='follow','字幕均超出成片时长');
    // 入点或适配方式不是默认值时，先在本机排出一条与整片等长的配乐，再照常混音。
    let bgm=plan.music&&plan.volume?file(plan.music):null,fitted;
    let postBgmSpeed=full.musicSpeed??1,postBgmTone=full.musicTone??'none';
    if(bgm&&(full.musicStart||full.musicFit)){
      job.step='适配配乐';
      const track=asset(full.music);
      const measure=await musicMeasure(p,track,bgm,signal);
      fitted=planMusicFit({measure,target:seconds(full)*postBgmSpeed,start:full.musicStart??0,fit:full.musicFit??'loop'});
      if(fitted.segments){
        const bed=path.join(dir,'bed.wav');
        await renderMusicBed(bgm,fitted,bed,{duration:track.duration,target:seconds(full),speed:postBgmSpeed,tone:postBgmTone,signal});
        bgm=bed;
        postBgmSpeed=1;
        postBgmTone='none';
      }
    }
    const activeLayers=(full.layers??[])
      .map(l=>!w?l:{...l,start:round(Math.max(l.start,w.start)-w.start),end:round(Math.min(l.end,w.end)-w.start)})
      .filter(l=>l.end>0&&l.start<totalDur&&l.end>l.start);
    const activeSfxCues=(full.sfxCues??[])
      .map(q=>!w?q:{...q,at:round(q.at-w.start)})
      .filter(q=>q.at>=0&&q.at<totalDur);
    const activeMotionOverlays=(full.motionOverlays??[])
      .map(o=>!w?o:{...o,start:round(Math.max(o.start,w.start)-w.start),end:round(Math.min(o.end,w.end)-w.start),
        sourceRanges:motionSpans(o,[{start:0,end:w.start},{start:w.end,end:Infinity}])})
      .filter(o=>o.end>0&&o.start<totalDur&&o.end>o.start);
    const hasPostLayers=activeLayers.length>0||useMotionCaption||activeCallouts.length>0||activeMotionOverlays.length>0;
    let lutFile=null,lutIntensity=1;
    if(plan.lut?.id){
      const lutPack=getAssetPack({home,projectRoot:p.root,id:plan.lut.id,kind:'lut'});
      need(lutPack?.entryPath&&fs.existsSync(lutPack.entryPath),'找不到 3D LUT 滤镜包：'+plan.lut.id,'NOT_FOUND');
      lutFile=lutPack.entryPath;
      lutIntensity=plan.lut.intensity??1;
    }
    const postOut=hasPostLayers?path.join(dir,'post.mp4'):result;
    await postProcessEpisode({input:joined,output:postOut,format,duration:totalDur,signal,
      bgm,bgmVolume:plan.volume,bgmSpeed:postBgmSpeed,bgmTone:postBgmTone,
      sfxCues:activeSfxCues,sampleDir:resolveProjectSampleDir(p.root),
      burnSrt,...(fitted?.segments&&fitted.cleanStart&&{bgmFadeIn:.03}),
      colorGradePreset:plan.grade??'none',lutFile,lutIntensity,bgmSidechain:ducking==='auto',bgmSpeech:ranges,bgmWindow:w&&{offset:w.start,duration:seconds(full)}});
    let currentVideo=postOut;
    if(activeLayers.length){
      job.step='合成多层画中画与蒙版';
      const compOut=(activeMotionOverlays.length||useMotionCaption||activeCallouts.length)?path.join(dir,'post-comp.mp4'):result;
      const applied=await applyCompositeLayersToVideo({
        input:currentVideo,output:compOut,layers:activeLayers,assetOf:asset,fileOf:file,
        width:format.width,height:format.height,fps:format.fps,duration:totalDur,crf:format.crf,preset:format.preset,signal
      });
      if(applied)currentVideo=compOut;
      else if(compOut===result)fs.renameSync(currentVideo,result);
    }
    if(activeMotionOverlays.length){
      job.step='合成透明动效层';
      const moOut=(useMotionCaption||activeCallouts.length)?path.join(dir,'post-mo.mp4'):result;
      const applied=await applyMotionOverlaysToVideo({
        p,input:currentVideo,output:moOut,overlays:activeMotionOverlays,
        width:format.width,height:format.height,duration:totalDur,crf:format.crf,preset:format.preset,signal
      });
      if(applied)currentVideo=moOut;
      else if(moOut===result)fs.renameSync(currentVideo,result);
    }
    if(useMotionCaption||activeCallouts.length){
      job.step='合成荧光字幕与弹卡';
      const words=useMotionCaption?markEmphasisWords(estimateWordsFromCues(cues),full.captionStyle?.emphasisWords):[];
      await applyCaptionOverlayToVideo({
        input:currentVideo,output:result,width:format.width,height:format.height,fps:format.fps,duration:totalDur,
        captionStyle:useMotionCaption?full.captionStyle:null,words,callouts:activeCallouts,
        crf:format.crf,preset:format.preset,signal
      });
    }
    let captionLayout;
    if(brand){
      job.step='分析画面并排版字幕';
      const clean=path.join(dir,'caption-base.mp4');
      fs.renameSync(result,clean);
      captionLayout=await applyBrandCaptions({input:clean,output:result,style:full.captionStyle,cues,
        width:format.width,height:format.height,duration:totalDur,workDir:dir,format,signal,offset:w?.start??0});
    }
    if(narration){
      need(w||narration.cues.at(-1).end<=totalDur+.002,'时间线已缩短，旁白将被截断。请调整时间窗、重新生成或停用旁白');
      job.step='混合旁白与背景声';
      const bed=path.join(dir,'background.mp4');
      fs.renameSync(result,bed);
      await mixNarration({input:bed,output:result,voicePath:file(narration.assetId),cues:narration.cues,
        volume:narration.volume,duckDb:narration.duckDb,offset:w?.start??0,duration:totalDur,signal});
    }
    const info=await probe(result,{signal});
    need(info.video&&info.audio&&info.duration>0,'输出音视频校验失败');
    const output={id:job.id,kind:'output',ext:'.mp4',mode,revision:s.revision,duration:info.duration,
      subtitleCount:cues.length,...(captionLayout&&{captionLayout}),...(narration&&{narrationId:narration.assetId}),...(activeSfxCues.length&&{sfxCount:activeSfxCues.length}),...(plan.music&&{ducking:plan.volume?ducking:'muted'}),
      ...((fitted||full.musicSpeed||full.musicTone)&&{music:{...(fitted?{fit:fitted.fit,start:fitted.start,joins:fitted.joins,...(fitted.notes.length&&{notes:fitted.notes})}:{}),...(full.musicSpeed&&{speed:full.musicSpeed}),...(full.musicTone&&{tone:full.musicTone})}}),
      ...(variant&&{variant:{...(variant.repair&&{repair:variant.repair}),...(variant.directed&&{directed:variant.directed}),...(variant.mv&&{mv:variant.mv}),...(variant.ad&&{ad:variant.ad}),targets:variant.targets,lines:variant.lines,pictures:variant.pictures,...(variant.match&&{match:variant.match}),...(variant.assembly&&{assembly:variant.assembly}),...(variant.polish&&{polish:variant.polish}),...(variant.recut&&{recut:variant.recut}),...(variant.story&&{story:variant.story}),...(variant.intent&&{intent:variant.intent})}}),width:info.video.width,height:info.video.height,file:path.relative(p.root,target)};
    signal.throwIfAborted();
    fs.renameSync(result,target);
    if(!variant){s.outputs.push(output);persist(p,s)}
    return output;
  } finally {fs.rmSync(dir,{recursive:true,force:true})}
}

async function renderVariants(p,s,variants,job,home=null){
  const finished=[];
  try{
    for(const [i,v] of variants.entries()){
      job.controller.signal.throwIfAborted();
      if(v.reuse)continue;
      const id=randomUUID();
      const child={id,controller:job.controller,set step(value){job.step='候选 '+(i+1)+' / '+variants.length+' · '+value}};
      const output=await render(p,s,'preview',child,v,home);
      finished.push(output);
      output.batch=job.id;
      job.step='检查候选切点 '+(i+1)+' / '+variants.length;
      output.check=await inspectCut(path.join(p.root,output.file),v.plan,rawCues(p,{...s,plan:v.plan}),job.controller.signal,v.polish?.pace);
      (s.drafts??={})[id]=v.plan;
    }
    job.controller.signal.throwIfAborted();
    const {recommended,reason,ranks,goal,goalLabel,missing}=variants[0]?.repair
      ?{recommended:null,reason:'同一时间线的原版与修复版，剪辑未改动。'}
      :variants[0]?.recut?{recommended:null,reason:(variants[0].recut.seam?.notes??variants[0].recut.notes).join('。')}:compareCuts(finished);
    for(const output of finished){
      output.recommended=output.id===recommended;
      if(output.variant.story?.groupToken){
        const {score,reasons}=ranks.find(r=>r.id===output.id);
        output.storyReview={score,reasons,reason,goal,goalLabel,missing};
      }
    }
    job.recommended=recommended;
    job.reason=reason;
    const pendingIds=finished.map(o=>o.id);
    job.results=variants.map(v=>v.reuse?.id??pendingIds.shift());
    if(variants[0]?.recut?.seam)for(const output of finished)output.recutResults=job.results;
    s.outputs.push(...finished);
    persist(p,s);
  }catch(e){
    for(const o of finished)fs.rmSync(path.join(folder(p,'导出'),o.id+'.mp4'),{force:true});
    throw e;
  }
}

// Read only the requested job. A stale poll cannot report a newer render
// as its own or return every prior timeline, take and lyric alignment.
function editBrief(s,job){
  const ids=new Set(job?.results??(job?[job.id]:[]));
  const outputs=(job?s.outputs.filter(o=>ids.has(o.id)):s.outputs.filter(o=>o.revision===s.revision).slice(-1))
    .slice(0,6).map(({id,revision,mode,duration,file,variant,lyrics})=>({id,revision,mode,duration,file,
      ...(variant&&{candidate:true}),...(lyrics&&{lyrics:{review:lyrics.review,style:lyrics.style,layout:lyrics.layout,
        scan:lyrics.scan,anchorCount:lyrics.anchors?.length}})}));
  const nav=navigation(s);
  const lockedClipCount=s.plan.clips.filter(c=>c.locked).length;
  const openNotes=(s.notes??[]).filter(n=>!n.resolved);
  const assetKinds=new Map(s.assets.map(a=>[a.id,a.kind]));
  const staticImagesWithoutMotion=s.plan.clips.filter(c=>assetKinds.get(c.id)==='image'&&!c.cameraMotion&&!c.keyframes?.length).length;
  const styling=s.plan.clips.length?{
    grade:s.plan.grade??'none',
    transitions:s.plan.clips.filter((c,i)=>i>0&&c.transitionIn?.type&&c.transitionIn.type!=='none').length,
    cameraMotions:s.plan.clips.filter(c=>c.cameraMotion||c.keyframes?.length).length,
    speedCurves:s.plan.clips.filter(c=>c.speedCurve).length,
    vfx:s.plan.clips.filter(c=>c.vfx?.length).length,
    ...(staticImagesWithoutMotion&&{staticImagesWithoutMotion})
  }:undefined;
  return {mode:'edit',projectId:s.projectId,revision:s.revision,brief:true,duration:seconds(s.plan),
    clipCount:s.plan.clips.length,assetCount:s.assets.length,outputCount:s.outputs.length,
    canUndo:!!nav.undo.length,canRedo:!!nav.redo.length,...(s.plan.lockedTrack&&{lockedTrack:true}),
    ...(lockedClipCount&&{lockedClipCount}),
    ...(styling&&{styling}),
    ...(openNotes.length&&{openNoteCount:openNotes.length,openNotes:openNotes.slice(-5).map(({id,clip,time,endTime,box,layer,text})=>({
      id,...(clip!=null&&{clip}),time,...(endTime!=null&&{endTime}),...(box&&{box}),...(layer&&{layer}),text
    }))}),
    ...narrationBrief(s.plan.narration,seconds(s.plan)),
    ...(s.plan.subtitle&&{subtitleMode:s.plan.subtitleMode}),
    ...(s.plan.captionStyle&&{captionPreset:s.plan.captionStyle.preset}),
    ...(s.plan.callouts?.length&&{calloutCount:s.plan.callouts.length}),
    ...(s.plan.motionOverlays?.length&&{motionOverlayCount:s.plan.motionOverlays.length}),
    ...(s.activeLyrics&&{activeLyrics:s.activeLyrics}),...(s.picturePreview?.revision===s.revision&&{lastPreviewId:s.picturePreview.previewId}),
    ...(outputs.length&&{outputs}),...(job&&{job:{id:job.id,kind:job.kind,state:job.state,step:job.step,
      ...(job.results&&{results:job.results.slice(0,6)}),recommended:job.recommended,error:job.error,errorCode:job.errorCode}})};
}

function assetPage(s,{offset=0,count=10,query='',kind}){
  need(Number.isSafeInteger(offset)&&offset>=0&&Number.isInteger(count)&&count>=1&&count<=30&&
    typeof query==='string'&&query.length<=200&&(kind===undefined||['video','image','audio','subtitle'].includes(kind)),
    '素材查询可按文件名和类型筛选，每页 1–30 项');
  const text=query.trim().normalize('NFKC').toLowerCase();
  const items=s.assets.filter(a=>(!kind||kind===a.kind)&&a.name.normalize('NFKC').toLowerCase().includes(text));
  const assets=items.slice(offset,offset+count).map(({id,name,kind,duration,hasAudio,count})=>({id,name,kind,duration,hasAudio,count}));
  return {projectId:s.projectId,mode:'edit',revision:s.revision,scope:'assets',total:items.length,assets,
    ...(offset+count<items.length&&{nextOffset:offset+count})};
}

export function createEditStudio(handle,{home,routing,resolveReview,resolveVoice,notify}={}){
  const learning=routing.editLearning;
  const context=(p,caller,result)=>{
    if(!caller || caller.reviewOnly)return result;
    return {...result,learning:learning.read(p)};
  };
  const jobs=new Map(),busy=new Set(),preparing=new Map();
  const routeVoiceFor=p=>{
    const r=resolveVoice?.(p);
    if(!r?.ok||r.route?.method!=='local-engine')return null;
    return {engine:r.route.engine,...(r.route.voice?{voice:r.route.voice}:{})};
  };
  const currentBrief=s=>{
    const job=jobs.get(s.projectId);
    return editBrief(s,job?.revision===s.revision?job:null);
  };
  const MAX_WAIT_MS=120000;
  function parseWaitMs(value){
    if(value===undefined)return 0;
    need(Number.isInteger(value)&&value>=0&&value<=MAX_WAIT_MS,`等待时间应为 0–${MAX_WAIT_MS} 毫秒`);
    return value;
  }
  async function waitForJob(projectId,job,waitMs){
    parseWaitMs(waitMs);
    if(!waitMs||job?.state!=='running'||!job.completion)return;
    let timer;
    try{await Promise.race([job.completion,new Promise(resolve=>{timer=setTimeout(resolve,waitMs)})])}
    finally{clearTimeout(timer)}
    need(jobs.get(projectId)===job,'任务已变化，请读取当前进度','CONFLICT');
  }
  async function finishAsyncJob(p,s,job,waitMs){
    if(!waitMs)return view(s);
    await waitForJob(p.manifest.projectId,job,waitMs);
    return view(load(p));
  }
  const view=(s)=>{
    const latest=jobs.get(s.projectId);
    const job=latest?.revision===s.revision?latest:null;
    const {navigation:internal,drafts,qcBatch,lyricTracks,picturePreview,pictureAdoption,outputOrder,agentMark,...state}=s;
    if(picturePreview?.revision===s.revision)state.picturePreview=pictureInfo(picturePreview);
    if(lyricTracks)state.lyrics=trackList(s);
    if(qcBatch)state.qcBatch=batchPage(qcBatch,job?.kind==='batch_qc'&&job.state==='running');
    const nav=navigation(s);
    const activeIds=activeAssetIds(s),histIds=historyAssetIds(s);
    const historyOnlyAssetIds=s.assets.filter(a=>!activeIds.has(a.id)&&histIds.has(a.id)).map(a=>a.id);
    let agentDiff=null;
    if(agentMark){
      const basePlan=agentMark.baseRevision===0?newPlan(null):s.history.find(h=>h.revision===agentMark.baseRevision)?.plan;
      const agentPlan=s.history.find(h=>h.revision===agentMark.agentRevision)?.plan;
      if(basePlan&&agentPlan){
        const diff=diffAgentChanges(basePlan,agentPlan,s.plan);
        if(diff)agentDiff={baseRevision:agentMark.baseRevision,agentRevision:agentMark.agentRevision,...diff};
      }
    }
    return {...state,canUndo:!!nav.undo.length,canRedo:!!nav.redo.length,assets:s.assets.map(({digest,...a})=>a),duration:seconds(s.plan),
      ...(historyOnlyAssetIds.length&&{historyOnlyAssetIds}),
      ...(agentDiff&&{agentDiff}),
      history:s.history.map(h=>h.revision),...(job&&{job:{id:job.id,kind:job.kind,...(job.multiStory&&{multiStory:true}),results:job.results,recommended:job.recommended,reason:job.reason,state:job.state,step:job.step,error:job.error,errorCode:job.errorCode}})};
  };
  const filmstripTasks=new Map();
  const previews=new Map(), decoding=new Map();
  let previewBytes=0;
  const previewLife=new AbortController();
  return {
    busy:id=>busy.has(id),close(){previewLife.abort();previews.clear();for(const j of jobs.values())j.controller.abort()},
    file({projectId,id}){const p=handle(projectId);return mediaFile(p,load(p),id)},
    // Decode only the already-rendered, project-local alpha movie. Never send
    // the template to a browser for execution, or accept a client file path.
    async motionFrames({projectId,id,revision,block}){
      const p=handle(projectId),s=load(p);
      need(String(s.revision)===revision,'请刷新时间线后再预览','CONFLICT');
      const ov=s.plan.motionOverlays?.find(item=>item.id===id);
      need(ov&&/^剪辑\/动效层\/[a-f0-9-]{36}\.(mov|webm)$/.test(ov.file),'动效层不存在','NOT_FOUND');
      const fps=ov.spec?.fps??(ov.spec?.mode==='preview'?24:30);
      need(Number.isInteger(fps)&&fps>=12&&fps<=30&&typeof block==='string'&&/^(0|[1-9]\d?)$/.test(block)
        &&Number(block)*12<Math.round(Math.min(30,ov.end-ov.start)*fps),'动效时间越界');
      const file=path.join(folder(p,'动效层'),path.basename(ov.file));
      const st=fs.lstatSync(file,{throwIfNoEntry:false});
      need(st?.isFile()&&st.nlink===1,'动效文件已移除或替换','CONFLICT');
      const key=JSON.stringify([projectId,revision,ov.file,st.size,st.mtimeMs,block]);
      if(previews.has(key))return previews.get(key);
      if(decoding.has(key))return decoding.get(key);
      need(decoding.size<6,'动效预览繁忙，请稍后再试','CONFLICT');
      const task=run('ffmpeg',['-nostdin','-v','error','-protocol_whitelist','file','-ss',String(Number(block)*12/fps),
        ...(file.endsWith('.webm')?['-c:v','libvpx-vp9']:[]),'-i',file,'-an','-vf',
        'scale=864:864:force_original_aspect_ratio=decrease:flags=bilinear,format=rgba,tile=4x3:nb_frames=12:color=black@0',
        '-frames:v','1','-compression_level','1','-c:v','png','-f','image2pipe','pipe:1'],
        {signal:previewLife.signal,step:'motion_preview',timeoutMs:15000}).then(({stdout})=>{
          need(stdout.length>0,'当前动效帧不可用','NOT_FOUND');
          previews.set(key,stdout);
          previewBytes+=stdout.length;
          while(previewBytes>24*1024*1024||previews.size>32){
            const oldest=previews.keys().next().value;
            previewBytes-=previews.get(oldest).length;
            previews.delete(oldest);
          }
          return stdout;
        }).finally(()=>decoding.delete(key));
      decoding.set(key,task);
      return task;
    },
    async filmstrip({projectId,id,count}){
      const p=handle(projectId),s=load(p);
      const asset=s.assets.find(x=>x.id===id);
      const output=!asset?s.outputs.find(x=>x.id===id):null;
      need(asset?.kind==='video'||output,'仅视频支持胶片缩略图条');
      const file=mediaFile(p,s,id);
      const n=Math.min(40,Math.max(4,Math.round(Number(count)||16)));
      const key=String(asset?.digest||id).replace(/[^a-zA-Z0-9_-]/g,'').slice(0,24)||'clip';
      const jpg=path.join(p.root,'.openbacklot/cache/frames',key,`strip-${n}.jpg`);
      if(!fs.existsSync(jpg)){
        need(locate().ffmpeg,'本机缺少 FFmpeg，无法生成胶片缩略图条','TOOL_MISSING');
        let task=filmstripTasks.get(jpg);
        if(!task){
          task=extractFilmstrip({input:file.path,output:jpg,count:n}).finally(()=>filmstripTasks.delete(jpg));
          filmstripTasks.set(jpg,task);
        }
        await task;
      }
      return {path:jpg,mime:'image/jpeg',size:fs.statSync(jpg).size};
    },
    read(projectId,brief=false,caller){
      const p=handle(projectId),s=load(p);
      return context(p,caller,brief&&s.revision?currentBrief(s):view(s));
    },
    async importLocalFiles({projectId,files,sourceDrama=null,burnCaptions=false}){
      const p=handle(projectId);
      const s=load(p);
      need(Array.isArray(files)&&files.length>0,'没有可导入的素材文件');
      need(!busy.has(projectId),'剪辑项目正在处理任务，请稍后再试','CONFLICT');
      busy.add(projectId);
      const plan=structuredClone(s.plan),before=s.assets.length;
      let importedCount=0;
      try{
        for(const item of files){
          if(!item?.path||!fs.existsSync(item.path)||!fs.statSync(item.path).isFile())continue;
          const a=await ingest(p,s,item.name||path.basename(item.path),fs.createReadStream(item.path));
          if(!a)continue;
          importedCount++;
          if(a.kind==='audio')plan.music??=a.id;
          else if(a.kind==='subtitle'){
            if(!plan.subtitle){plan.subtitle=a.id;plan.subtitleMode='follow';plan.burnCaptions=burnCaptions;}
          }else{
            plan.clips.push({id:a.id});
          }
        }
        need(importedCount>0,'没有成功导入任何有效素材');
        if(sourceDrama)s.sourceDrama=sourceDrama;
        commit(p,s,plan);
        return {...view(s),importedCount};
      }catch(error){
        for(const a of s.assets.slice(before))fs.rmSync(path.join(folder(p,'素材'),a.id+a.ext),{force:true});
        throw error;
      }finally{busy.delete(projectId)}
    },
    edit:async function edit({projectId,revision,cutPlan:spec={},mode='preview',instruction},caller,upload){
      const p=handle(projectId);
      need(spec&&typeof spec==='object'&&!Array.isArray(spec),'剪辑指令应为对象');
      // 参考片只供分析，短剧和纯剪辑作品都能用，不读也不改时间线。
      if(spec.op==='reference'){
        const out=await referenceOperation(p,spec,caller);
        if(!out.reference||out.reference.released)return {projectId,...out};
        // 本作品自己有多少可用的原片：没有时不能指望参考片补上。
        const videos=p.manifest.mode==='edit'?load(p).assets.filter(a=>a.kind==='video').length:
          p.media.listSlots('shot/').filter(x=>parseSlot(x.slot)?.use==='video'&&x.versions.some(v=>v.id===x.accepted||v.state==='candidate')).length;
        return {projectId,...out,material:{videos}};
      }
      if(spec.op==='blueprint'&&(spec.action!=='apply'||p.manifest.mode!=='edit')){
        return await blueprintOperation(p,spec,caller,{home});
      }
      const s=load(p);
      const op=spec.op??'read';
      const host=caller?.kind==='host';
      const actor=caller?.kind==='user'?'user':'agent';
      const commit=(proj,stateObj,plan,travel=false)=>commitPlan(proj,stateObj,plan,travel,actor);
      if(op==='learning'){
        need(!caller?.reviewOnly&&!upload,'审片会话不能查看剪辑偏好','FORBIDDEN');
        const result={projectId,mode:'edit',revision:s.revision};
        if(!spec.action||spec.action==='read')return {...result,learning:learning.read(p,true)};
        need(!busy.has(projectId)&&revision===s.revision,'剪辑任务正在进行或版本已变化','CONFLICT');
        if(spec.action==='apply_style'){
          const recipe=learning.read(p).recipes.find(item=>item.id===spec.id);
          need(recipe?.style,'请指定可用的字幕样式','NOT_FOUND');
          const style=applyEditDefaults({op:'patch',changes:[{op:'settings',captionStyle:recipe.style}]},learning.defaults(p,instruction));
          const plan=patchPlan(s.plan,style.changes,plan=>validate(plan,s.assets),s.assets);
          commit(p,s,plan);
          return context(p,caller,view(s));
        }
        return {...result,learning:learning.manage(p,s,spec,caller)};
      }
      if(op==='motion'&&spec.recipeId){
        const recipe=learning.read(p,true).recipes.find(item=>item.id===spec.recipeId);
        const index=spec.overlayIndex??0;
        const overlay=Number.isInteger(index)&&recipe?.overlays[index];
        need(overlay&&overlay.layout!=='overlay'&&(!spec.action||spec.action==='add'),'请指定可复用的图解布局');
        spec={...spec,template:'knowledge_stage',stage:{layout:overlay.layout,...spec.stage}};
        if(spec.stage.heightRatio==null&&overlay.heightRatio!=null&&learning.defaults(p,instruction).picture==null)
          spec.stage.heightRatio=overlay.heightRatio;
      }
      if(['motion','patch','polish'].includes(op))spec=applyEditDefaults(spec,learning.defaults(p,instruction));
      if('previewId' in spec){
        need(typeof spec.previewId==='string'&&spec.previewId&&['read','adopt','discard'].includes(op)&&
          Object.keys(spec).every(k=>['op','previewId'].includes(k)||op==='read'&&k==='waitMs'),'请单独指定 previewId，不能同时传入 id 或其他剪辑参数');
        if(op==='read'){
          const job=jobs.get(projectId);
          if(spec.waitMs!==undefined)await waitForJob(projectId,job?.id===spec.previewId?job:null,spec.waitMs);
          const r=pictureReceipt(p,spec.waitMs?load(p):s,spec.previewId,job,host);
          if(r.state!=='running')return r;
          const {mode,revision,previewId,state,step}=r;
          return {projectId,mode,revision,previewId,state,step};
        }
      }
      need(!('change' in spec)||op==='recut','换画请使用 recut');
      if(op==='auto'){
        need(!caller?.reviewOnly&&!upload,'仅可在可编辑项目中试剪','FORBIDDEN');
        const result=await autoEdit({s,spec,revision,defaultPace:learning.defaults(p,instruction).pace,current:()=>jobs.get(projectId),reload:()=>load(p),
          invoke:cutPlan=>edit({projectId,revision:s.revision,cutPlan},caller)});
        if(spec.brief&&!spec.planOnly&&!spec.jobId)learning.capture(p,spec.brief,'request',s.revision);
        return context(p,caller,result);
      }
      if(op==='pipeline'){
        need(!caller?.reviewOnly&&!upload,'仅可在可编辑项目中批量执行','FORBIDDEN');
        need(!busy.has(projectId),'剪辑项目正在处理任务，请稍后再试','CONFLICT');
        need(revision===s.revision,'剪辑已变化，请重新读取当前版本','CONFLICT');
        const result=await runEditPipeline({
          projectId,s,spec,mode,reload:()=>load(p),
          invoke:(cutPlan,rev,stepMode)=>edit({projectId,revision:rev,mode:stepMode,cutPlan},caller),
          brief:state=>currentBrief(state)
        });
        return context(p,caller,result);
      }
      if(op==='read'&&spec.scope==='assets'){
        need(Object.keys(spec).every(k=>['op','scope','query','kind','offset','count'].includes(k)),'请将素材检索与进度、时间点查询分开');
        return assetPage(s,spec);
      }
      if(op==='read'&&spec.scope==='overlays'){
        need(Object.keys(spec).every(k=>['op','scope','id','includeHtml'].includes(k)),'动效层查询仅支持 id 与 includeHtml');
        return listMotionOverlays(s,{id:spec.id,includeHtml:spec.includeHtml??false,duration:seconds(s.plan)});
      }
      if(op==='read'&&(spec.brief===true||spec.jobId!==undefined||spec.waitMs!==undefined)){
        const job=jobs.get(projectId);
        const {jobId,waitMs=0}=spec;
        need(spec.at===undefined&&Number.isInteger(waitMs)&&waitMs>=0&&waitMs<=MAX_WAIT_MS&&(!waitMs||jobId),
          `精简进度只接受任务编号和 0–${MAX_WAIT_MS} 毫秒等待时间`);
        if(jobId!==undefined)need(typeof jobId==='string'&&job?.id===jobId&&job.revision===s.revision,'任务已变化，请读取当前进度','CONFLICT');
        if(!jobId)return context(p,caller,currentBrief(s));
        await waitForJob(projectId,job,waitMs);
        const fresh=waitMs?load(p):s;
        need(job.revision===fresh.revision&&jobs.get(projectId)===job,'任务已变化，请读取当前进度','CONFLICT');
        return context(p,caller,editBrief(fresh,job));
      }
      if(op==='read' && spec.at!=null){
        const times=clipTimes(s.plan.clips);
        const index=times.findIndex(t=>spec.at>=t.from&&spec.at<t.to);
        const count=spec.count??3;
        need(Number.isFinite(spec.at)&&index>=0&&Number.isInteger(count)&&count>=1&&count<=20,'请选择成片时间范围内的秒数，返回 1–20 段');
        const first=Math.max(0,Math.min(index-Math.floor(count/2),times.length-count));
        const clips=times.slice(first,first+count).map(t=>{
          const c=s.plan.clips[t.clip-1];
          return {...t,...c,name:s.assets.find(a=>a.id===c.id)?.name};
        });
        return {projectId,mode:'edit',revision:s.revision,duration:seconds(s.plan),at:spec.at,
          clip:index+1,sourceTime:round(s.plan.clips[index].start+(spec.at-times[index].from)*s.plan.clips[index].speed),clips};
      }
      if(op==='read')return context(p,caller,view(s));
      if(op==='compare'){
        const active=jobs.get(projectId);
        if(spec.batch&&active?.id===spec.batch&&['story','recut'].includes(active.kind)&&active.state!=='done'){
          const {id,kind,state,step,error}=active;
          return {mode:'edit',projectId,revision:s.revision,batch:id,job:{id,kind,state,step,error}};
        }
        const current=s.outputs.filter(o=>o.variant&&o.check&&o.revision===s.revision);
        const batch=spec.batch??current.at(-1)?.batch;
        const group=current.filter(o=>o.batch===batch);
        const pair=group[0]?.recutResults;
        if(pair){
          const rows=pair.map(id=>current.find(o=>o.id===id));
          need(rows.every(Boolean),'返剪候选已变化，请重新核对','CONFLICT');
          const comparison=compareCuts(rows,spec.target);
          comparison.recommended=null;
          comparison.reason=group[0].variant.recut.seam.notes.join('。');
          for(const rank of comparison.ranks)rank.edition=pair.indexOf(rank.id)===0?'strict':'smart';
          return {mode:'edit',projectId,revision:s.revision,batch,comparison};
        }
        return {mode:'edit',projectId,revision:s.revision,batch,comparison:compareCuts(group,spec.target,spec.goal)};
      }
      if(op==='find'&&spec.scope==='similar'){
        if(revision!=null)need(revision===s.revision,'时间线已变化，请重新读取','CONFLICT');
        return {mode:'edit',projectId,revision:s.revision,...await similarShots(p,s,spec,id=>mediaFile(p,s,id).path)};
      }
      if(op==='find'&&spec.scope==='library'){
        return {mode:'edit',projectId,revision:s.revision,library:true,...pictureHits(s,spec,searchLibrary(s,observations(p,s),pictureSearch(spec)))};
      }
      if(op==='find'){
        const cues=spec.scope==='visual'?[]:captions(p,s);
        return {mode:'edit',projectId,revision:s.revision,...pictureHits(s,spec,searchIndex(s,observations(p,s),cues,pictureSearch(spec)))};
      }
      if(op==='visionStatus'){
        const j=routing?.perception.getJob(spec.key);
        need(j&&j.projectId===projectId&&j.packet.operation==='edit-vision','未找到素材标注任务');
        return {mode:'edit',projectId,revision:s.revision,vision:{key:j.key,phase:j.phase,error:j.error,count:j.result?.count}};
      }
      if(op==='listen'){
        need(!caller?.reviewOnly,'审片会话不能提取原声','FORBIDDEN');
        if(revision!=null)need(revision===s.revision,'剪辑已变化，请重新读取当前版本','CONFLICT');
        const sample=await listen(s,spec,id=>mediaFile(p,s,id).path);
        return {mode:'edit',projectId,revision:s.revision,...sample};
      }
      if(op==='script'){
        const duration=seconds(s.plan);
        const lines=scriptLines(captions(p,s),duration);
        return {mode:'edit',projectId,revision:s.revision,duration,...scriptPage(lines,spec)};
      }
      if(op==='captions'){
        const cues=captions(p,s);
        const {offset=0,count=12}=spec;
        need(Number.isInteger(offset)&&offset>=0&&Number.isInteger(count)&&count>=1&&count<=120,'字幕分页范围无效');
        return {mode:'edit',projectId,revision:s.revision,subtitleMode:s.plan.subtitleMode??'fixed',
          total:cues.length,cues:cues.slice(offset,offset+count)};
      }
      if(op==='batch_status')return {mode:'edit',projectId,revision:s.revision,
        qcBatch:batchPage(s.qcBatch,jobs.get(projectId)?.kind==='batch_qc'&&jobs.get(projectId)?.state==='running',spec)};
      if(op==='seam'){
        const hasClip=spec.clip!==undefined;
        const hasRange=spec.start!==undefined||spec.end!==undefined;
        const hasRanges=spec.ranges!==undefined;
        need([hasClip,hasRange,hasRanges].filter(Boolean).length===1,'seam 请指定 clip 切点序号、start/end 单区间，或 ranges 拼接区间（三选一）');
        if(hasClip){
          need(typeof spec.id==='string','请选择已导出的版本');
          const {plan}=outputPlan(s,spec.id);
          const times=clipTimes(plan.clips);
          need(Number.isInteger(spec.clip)&&spec.clip>=1&&spec.clip<times.length,'clip 应为切点左侧片段的序号');
          const at=times[spec.clip-1].to,radius=spec.radius??1.5;
          need(number(radius,.1,6),'切点两侧各取 0.1–6 秒');
          const start=round(Math.max(0,at-radius)),end=round(Math.min(times.at(-1).to,at+radius));
          const trace=traceRange(s,{id:spec.id,start,end,count:40});
          const file=mediaFile(p,s,spec.id).path;
          const seam=caller?.kind==='user'?{start,end}:await localSeam(p,{file,kind:'output'},start,end,{width:spec.width});
          return {mode:'edit',projectId,revision:s.revision,seam:{...seam,at,cutInPreview:round(at-start),clip:spec.clip,
            total:times.length-1,parts:trace.parts,...(trace.nextOffset&&{nextOffset:trace.nextOffset})}};
        }
        const target=spec.id!=null
          ?[...s.outputs,...s.assets].find(x=>x.id===spec.id)
          :s.outputs.at(-1);
        need(target&&['video','output'].includes(target.kind),spec.id!=null?'请选择视频素材或已导出版本':'当前尚未导出成片，请先导出或指定视频素材 id','NOT_FOUND');
        const file=mediaFile(p,s,target.id).path;
        if(hasRange){
          const start=Number(spec.start),end=Number(spec.end);
          need(Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&end>start,'请提供有效的 start 与 end 秒数');
          const seam=caller?.kind==='user'
            ?{start:round(start),end:round(end)}
            :await localSeam(p,{file,kind:target.kind},start,end,{maxSeconds:30,width:spec.width});
          let trace=null;
          if(target.kind==='output'){
            try{trace=traceRange(s,{id:target.id,start,end,count:40})}catch{}
          }
          return {mode:'edit',projectId,revision:s.revision,seam:{id:target.id,kind:target.kind,...seam,
            ...(trace&&{parts:trace.parts,...(trace.nextOffset&&{nextOffset:trace.nextOffset})})}};
        }
        const seam=caller?.kind==='user'
          ?{ranges:spec.ranges}
          :await localSeamRanges(p,{file,kind:target.kind},spec.ranges,{maxSeconds:30,width:spec.width});
        return {mode:'edit',projectId,revision:s.revision,seam:{id:target.id,kind:target.kind,...seam}};
      }
      if(op==='key'){
        need((spec.clip===undefined)!==(spec.id===undefined),'请用 clip 指定时间线片段，或用 id 指定素材');
        let c;
        if(spec.clip!==undefined){
          need(Number.isInteger(spec.clip)&&spec.clip>=1&&spec.clip<=s.plan.clips.length,'片段序号无效');
          c=s.plan.clips[spec.clip-1];
        }
        const a=s.assets.find(a=>a.id===(c?.id??spec.id)&&['video','image'].includes(a.kind));
        need(a,'请选择素材库中的视频或图片');
        const back=spec.background===undefined?null:s.assets.find(b=>b.id===spec.background&&['video','image'].includes(b.kind)&&b.id!==a.id);
        need(spec.background===undefined||back,'抠像背景须是本作品里的另一份视频或图片');
        return {projectId,mode:'edit',revision:s.revision,key:{...(c&&{clip:spec.clip}),id:a.id,
          ...await keyReport(p,a,mediaFile(p,s,a.id).path,{...spec,start:spec.start??c?.start,end:spec.end??c?.end,
            background:back&&{file:mediaFile(p,s,back.id).path,id:back.id}},caller?.kind==='user')}};
      }
      if(op==='backdrop'&&spec.apply!==true){
        const {from,scene,look,at}=backdropSpec(p,s,spec);
        return {projectId,mode:'edit',revision:s.revision,backdrop:{id:from.id,background:scene.id,
          ...await localBackdrop(p,from,scene,{...look,at},caller?.kind==='user')}};
      }
      if(op==='effects_catalog'){
        return {projectId,mode:'edit',revision:s.revision,catalog:{
          transitions:TRANSITION_CATALOG,
          vfx:VFX_CATALOG,
          grades:Object.fromEntries(Object.entries(EXTENDED_COLOR_GRADES).map(([k,v])=>[k,{label:v.label}])),
          speedCurves:Object.fromEntries(Object.entries(SPEED_CURVE_PRESETS).map(([k,v])=>[k,{label:v.label,points:v.points}])),
          cameraMotions:Object.fromEntries(Object.entries(CAMERA_MOTION_PRESETS).map(([k,v])=>[k,{label:v.label}])),
          easings:KEYFRAME_EASINGS,
          blendModes:BLEND_MODES,
          maskShapes:MASK_SHAPES,
          directorStyles:Object.fromEntries(Object.entries(DIRECTOR_STYLES).map(([k,v])=>[k,{label:v.label,grade:v.grade,ratio:v.ratio}])),
          mvPresets:Object.fromEntries(Object.entries(MV_PRESETS).map(([k,v])=>[k,{label:v.label,description:v.description,ratio:mvOutputRatio(s.plan,s.assets),grade:v.grade}])),
          adTemplates:Object.fromEntries(Object.entries(AD_TEMPLATES).map(([k,v])=>[k,{label:v.label,description:v.description,ratio:v.ratio,grade:v.grade}])),
          adPlatforms:Object.fromEntries(Object.entries(AD_PLATFORMS).map(([k,v])=>[k,{label:v.label,ratio:v.ratio,goldenDurations:v.goldenDurations}])),
          assetPackKinds:PACK_KINDS
        }};
      }
      if(op==='library'&&(!spec.action||spec.action==='list'||spec.action==='get')){
        const library=await runLibraryOperation({p,s,spec,home,folder:part=>folder(p,part),seconds});
        return {projectId,mode:'edit',revision:s.revision,library};
      }
      if(op==='mv'&&(spec.action==='analyze'||spec.action==='plan'||!spec.action)){
        const mv=await runMvOperation({p,s,spec,fileOf:id=>mediaFile(p,s,id).path,validate:plan=>validate(plan,s.assets),seconds});
        return {projectId,mode:'edit',revision:s.revision,mv};
      }
      if(op==='ad'&&(spec.action==='audit'||spec.action==='plan'||!spec.action)){
        const ad=await runAdOperation({p,s,spec,fileOf:id=>mediaFile(p,s,id).path,obsMap:observations(p,s),validate:plan=>validate(plan,s.assets),seconds});
        return {projectId,mode:'edit',revision:s.revision,ad};
      }
      if(op==='beats'){
        const id=spec.id??s.plan.music;
        const track=s.assets.find(a=>a.id===id&&a.kind==='audio');
        need(track,'请先导入并选择背景音乐，或用 id 指定音频素材');
        const audioPath=mediaFile(p,s,id).path;
        const {report:rawGrid}=await measureSource(p,track,audioPath,'beat-grid-v1',()=>analyzeBeatGrid(audioPath,{duration:track.duration,tempoHint:spec.tempoHint}));
        const totalDur=Math.max(seconds(s.plan),track.duration);
        const timelineGrid=shiftBeatGridToTimeline(rawGrid,{musicStart:s.plan.musicStart??0,timelineDuration:totalDur});
        const alignment=evaluateCutBeatAlignment(clipTimes(s.plan.clips),timelineGrid,{toleranceSec:spec.toleranceSec??0.08});
        return {projectId,mode:'edit',revision:s.revision,beats:{
          id:track.id,name:track.name,ok:rawGrid.ok,bpm:rawGrid.bpm,confidence:rawGrid.confidence,
          beatSec:rawGrid.beatSec,barSec:rawGrid.barSec,
          beatCount:timelineGrid.beats.length,downbeatCount:timelineGrid.downbeats.length,
          beats:timelineGrid.beats.slice(0,120),downbeats:timelineGrid.downbeats.slice(0,48),
          drops:timelineGrid.drops,alignment
        }};
      }
      if(op==='music'){
        const id=spec.id??s.plan.music;
        const track=s.assets.find(a=>a.id===id&&a.kind==='audio');
        need(track,'请先导入音乐，或用 id 指定素材库里的音频');
        need(s.plan.clips.length,'请先添加视频或图片，才知道要配多长');
        return {projectId,mode:'edit',revision:s.revision,music:await musicReport(p,track,mediaFile(p,s,id).path,
          {target:seconds(s.plan),current:id===s.plan.music?s.plan:null,start:spec.start,fit:spec.fit})};
      }
      if(['trace','qc','pair'].includes(op)||op==='join'&&spec.pick===undefined){
        const base={projectId,mode:'edit',revision:s.revision};
        if(op==='trace'){
          if(spec.id==null&&revision!=null)need(revision===s.revision,'时间线已变化，请重新读取','CONFLICT');
          return {...base,trace:traceRange(s,spec)};
        }
        const resolve=id=>{
          const info=mediaFile(p,s,id);
          const item=[...s.assets,...s.outputs].find(a=>a.id===id);
          return {...item,file:info.path};
        };
        if(op==='join'){
          joinSpec(spec);
          return {...base,join:await localJoin(p,spec.id,spec.compareId,resolve,spec,caller?.kind==='user')};
        }
        if(op==='pair')return {...base,...await localPair(p,spec.id,spec.compareId,resolve,spec,caller?.kind==='user')};
        need(!(spec.ids!=null&&spec.id!=null),'请选择单个编号或一组编号');
        const ids=spec.ids??[spec.id];
        const result=await localQC(p,ids,resolve,{offset:spec.offset,count:spec.count});
        let visualIndex;
        for(const item of result.qc.items){
          const output=s.outputs.find(o=>o.id===item.id);
          if(!output||item.error)continue;
          item.outputRevision=output.revision;
          const actual=outputPlan(s,output.id,true);
          if(actual && p.policy?.('planDefaults')?.craftAdvice!==false){
            const advice=editAdvice(p,output,actual.plan,item,visualIndex??=observations(p,s),instruction);
            if(advice)item.craftAdvice=advice;
          }
          for(const interval of item.intervals){
            const trace=traceRange(s,{id:item.id,start:interval.from,end:interval.to,count:3},true);
            if(trace?.parts.length){
              interval.sources=trace.parts.map(({id,clip,sourceStart,sourceEnd})=>({id,clip,sourceStart,sourceEnd}));
              if(trace.total>trace.parts.length)interval.sourceCount=trace.total;
            }
          }
        }
        return {...base,...result};
      }
      if(op==='sample'){
        const a=[...s.assets,...s.outputs].find(x=>x.id===spec.id);
        need(a&&['image','video','output'].includes(a.kind),'请选择视频、图片或导出版本');
        const file=mediaFile(p,s,a.id).path;
        const grid=spec.grid===true?10:(number(spec.grid,2,20)?Math.round(spec.grid):false);
        const sampleWidth=spec.width==null?null:Math.round(Number(spec.width));
        if(sampleWidth!=null)need(number(sampleWidth,160,1440),'sample.width 须在 160–1440 像素之间');
        if(a.kind==='image'){
          const wantBounds=spec.detectBounds===true||spec.splitHalves===true;
          const wantRender=Boolean(spec.crop||grid||sampleWidth!=null);
          const result={id:a.id,file,...(a.width&&{width:a.width}),...(a.height&&{height:a.height})};
          if(wantRender){
            const key=createHash('sha1').update(JSON.stringify({crop:spec.crop??null,grid,w:sampleWidth})).digest('hex').slice(0,10);
            const out=path.join(folder(p,'抽帧'),`${a.id}-img-${key}.png`);
            const rendered=await sampleImageRegion(file,out,{crop:spec.crop??null,grid,width:sampleWidth??720});
            result.file=rendered.file;
            result.sourceFile=file;
            result.width=rendered.width;
            result.height=rendered.height;
            if(rendered.crop)result.crop=rendered.crop;
            if(rendered.grid)result.grid=rendered.grid;
          }
          if(wantBounds){
            result.bounds=await detectImageBounds(file,{
              splitHalves:spec.splitHalves===true,
              ...(number(spec.threshold,8,120)?{threshold:spec.threshold}:{})
            });
          }
          return {projectId,mode:'edit',sample:result};
        }
        const times=spec.times??[.1,.5,.9].map(n=>round(n*a.duration));
        need(Array.isArray(times)&&times.length>0&&times.length<=12&&times.every(t=>number(t,0,a.duration-.001)),'请选择有效时间点，最多 12 帧');
        let pxCrop=null;
        if(spec.crop!=null){
          let srcW=a.width||0,srcH=a.height||0;
          if(!(srcW>0&&srcH>0)){
            const info=await probe(file).catch(()=>null);
            srcW=info?.video?.width||0;srcH=info?.video?.height||0;
          }
          pxCrop=resolvePixelCrop(spec.crop,srcW,srcH,'frames');
        }
        const suffix=(grid?`-g${grid}`:'')+(pxCrop?`-c${pxCrop.x}_${pxCrop.y}_${pxCrop.w}_${pxCrop.h}`:'')+(sampleWidth&&sampleWidth!==480?`-w${sampleWidth}`:'');
        const frames=[];
        for(const time of times){
          const out=path.join(folder(p,'抽帧'),`${a.id}-${Math.round(time*1000)}${suffix}.png`);
          const actual=await frameAt(file,time,out,{timestamp:true,width:sampleWidth??480,crop:pxCrop?[pxCrop.x,pxCrop.y,pxCrop.w,pxCrop.h]:null,grid});
          frames.push({time:actual,file:out});
        }
        return {projectId,mode:'edit',sample:{id:a.id,frames,...(grid?{grid}:{}),...(pxCrop?{crop:pxCrop}:{})}};
      }
      if(op==='contact_sheet'){
        const target=spec.id!=null
          ?[...s.outputs,...s.assets].find(x=>x.id===spec.id)
          :s.outputs.at(-1);
        need(target&&['video','output'].includes(target.kind),spec.id!=null?'请选择视频素材或已导出版本':'当前尚未导出成片，请先导出或指定视频素材 id','NOT_FOUND');
        let targetPlan=s.plan;
        if(target.kind==='output'){
          try{targetPlan=outputPlan(s,target.id).plan}catch{}
        }
        const sheet=await buildEditContactSheet({
          project:p,item:target,file:mediaFile(p,s,target.id).path,plan:targetPlan,spec
        });
        return {projectId,mode:'edit',revision:s.revision,...sheet};
      }
      if(op==='mix_audit'){
        const cues=captions(p,s);
        const mixAudit=await mixAuditReport(p,s,spec,{
          fileOf:id=>mediaFile(p,s,id).path,cues,totalDuration:seconds(s.plan)
        });
        return {projectId,mode:'edit',revision:s.revision,mixAudit};
      }
      if(op==='note'&&spec.action==='list'){
        const notes=(s.notes??[]).filter(n=>spec.onlyOpen?!n.resolved:true);
        return {mode:'edit',projectId,revision:s.revision,notes};
      }
      need(!caller?.reviewOnly,'审片会话不能修改剪辑','FORBIDDEN');
      if(op==='dismiss_agent_diff'){
        if(s.agentMark){delete s.agentMark;persist(p,s);}
        return context(p,caller,view(s));
      }
      if(op==='cancel'){
        const job=jobs.get(projectId);
        need(job?.state==='running'&&job.id===spec.id,'剪辑任务已变化','CONFLICT');
        job.controller.abort(); return view(s);
      }
      const picture=op==='recut'&&'change' in spec;
      if(op==='adopt'&&spec.previewId&&s.pictureAdoption?.id===spec.previewId&&s.pictureAdoption.revision===s.revision&&
          (revision===s.revision-1||revision===s.revision))return {...view(s),reused:true};
      if(picture&&revision===s.revision){
        const waiting=preparing.get(projectId);
        if(waiting?.key===JSON.stringify(spec)){
          const result=await waiting.promise;
          return {...(result.previewId?pictureReceipt(p,load(p),result.previewId,jobs.get(projectId),host):result),reused:true};
        }
        const active=jobs.get(projectId);
        if(runningPicture(active,s,spec))return {...pictureReceipt(p,s,active.id,active,host),reused:true};
      }
      need(!busy.has(projectId),'剪辑项目正在处理任务，请稍后再试','CONFLICT');
      need(revision===s.revision,'剪辑已变化，请重新读取当前版本','CONFLICT');
      busy.add(projectId);
      let pending=false;
      const priorPlan=s.plan,chosen=op==='adopt'&&s.outputs.find(o=>o.id===spec.id)?.variant?.polish?.style;
      try{
        if(picture||spec.previewId){
          const promise=pictureOperation({p,s,spec,host,validate:plan=>validate(plan,s.assets),file:id=>mediaFile(p,s,id).path,
            dir:()=>folder(p,'试剪'),save:()=>persist(p,s),commit:plan=>commit(p,s,plan),reload:()=>load(p),
            render:(child,variant)=>render(p,s,'preview',child,variant,home),
            start:(job,work)=>{
              job.revision=revision; jobs.set(projectId,job);
              pending=true;
              job.completion=work().then(()=>{job.state='done';job.step='换画试片已就绪'},e=>{
                job.state=job.controller.signal.aborted?'cancelled':'failed';job.error=e.message;job.errorCode=e.code;
              }).finally(()=>busy.delete(projectId));
            }});
          if(picture)preparing.set(projectId,{key:JSON.stringify(spec),promise});
          try{
            const result=await promise;
            if(!result&&jobs.get(projectId)?.kind==='picture')jobs.delete(projectId);
            return result??view(s);
          }finally{preparing.delete(projectId)}
        }
        const promo=op==='promo';
        const proposal=promo?promoPlan(spec,s):null;
        if(promo){
          if((spec.action??'plan')==='plan')return {projectId,revision,mode:'edit',promo:proposal};
          need(spec.action==='generate','宣传片支持 plan 或 generate');
          need(!s.plan.lockedTrack&&!s.plan.clips.some(c=>c.locked),'请先解除画面锁定');
          need(spec.replace===true||!(s.plan.clips.length||s.plan.music||s.plan.subtitle||s.plan.narration||s.plan.motionOverlays?.length||s.plan.layers?.length||s.plan.callouts?.length||s.plan.sfxCues?.length),'请在空时间线生成，或明确使用 replace:true 替换当前编排。可撤销。');
        }
        const sequence=op==='motion'&&spec.action==='sequence';
        const batchUpdate=op==='motion'&&spec.action==='batch_update';
        if(promo||op==='narration'||op==='score'||sequence||batchUpdate){
          const segments=sequence?sequenceDurations(spec):null;
          const batchTasks=batchUpdate?planMotionBatchUpdate(s,spec,{homeDir:home,projectRoot:p.root}):null;
          let seqTransition=null;
          if(sequence&&spec.transitionIn!==undefined){
            try{seqTransition=normalizeTransitionIn(spec.transitionIn,1)}
            catch(e){throw new ProjectError('INVALID',e.message)}
          }
          if(sequence)need(!s.plan.lockedTrack&&segments.length+s.plan.clips.length<=500,'请先解锁主画面轨，并确保总片段数不超过 500');
          if(op==='narration'&&spec.action!=null&&spec.action!=='generate'){
            const plan=changeNarration(spec,s.plan);
            if(JSON.stringify(plan)!==JSON.stringify(s.plan))commit(p,s,plan);
            return view(s);
          }
          const duration=seconds(s.plan);
          const narration=op==='narration';
          const routeVoice=(narration||promo)?routeVoiceFor(p):null;
          const request=narration?prepareNarration(spec,s,duration,id=>mediaFile(p,s,id).path,{routeVoice}):null;
          const {style='electronic',bpm=120,seed=1}=spec;
          const marks=spec.cues??clipTimes(s.plan.clips).slice(1).map(c=>c.from);
          if(op==='score'){
            need((spec.action??'generate')==='generate'&&number(duration,1,600),'请先添加 1–600 秒的画面，再生成配乐');
            need(SCORE_STYLES.includes(style)&&number(bpm,50,200)&&Number.isSafeInteger(seed)&&seed>=1,'请检查配乐风格（'+SCORE_STYLES.join('/')+'）、速度和种子');
            need(Array.isArray(marks)&&marks.length<=500&&marks.every(x=>number(x,0,duration))&&number(spec.volume??.35,0,1),'请检查配乐打点与音量');
          }
          const job={id:randomUUID(),kind:op,revision,state:'running',step:promo?'编排宣传片':sequence?'准备连续动效':batchUpdate?'准备批量更新动效层':narration?'生成本机旁白':'按时间线生成配乐',controller:new AbortController()};
          const {signal}=job.controller;
          const tmp=fs.mkdtempSync(path.join(folder(p),op+'-')),before=s.assets.length;
          // Two sequences may share every pixel of their opening clip while
          // having different source code, time offsets and subsequent shots.
          const store=(file,name,unique=false)=>ingest(p,s,name,fs.createReadStream(file),sequence||unique?'keep':'reuse');
          const save=plan=>{
            signal.throwIfAborted();
            need(load(p).revision===revision,'剪辑版本已变动，请重新读取后再试','CONFLICT');
            commit(p,s,plan);
          };
          const work=async()=>{
            if(promo)return buildPromo({p,s,spec,proposal,job,signal,store,tmp,save,folder:part=>folder(p,part),fileOf:id=>mediaFile(p,s,id),seconds,routeVoice});
            if(batchUpdate){
              const stage={...s,plan:structuredClone(s.plan)};
              const updatedIds=[];
              for(const [idx,task] of batchTasks.entries()){
                signal.throwIfAborted();
                job.step='更新动效层 '+(idx+1)+' / '+batchTasks.length;
                await runEditMotion({p,s:stage,spec:task.spec,homeDir:home,signal,folder:part=>folder(p,part),
                  fileOf:id=>mediaFile(p,s,id),ingestFile:store,commit:plan=>{stage.plan=plan},seconds});
                updatedIds.push(task.id);
              }
              save(stage.plan);
              job.results=updatedIds;
              return;
            }
            if(sequence){
              const stage={...s,plan:structuredClone(s.plan)};
              const ids=[];
              for(const [idx,segment] of segments.entries()){
                signal.throwIfAborted();
                job.step='渲染动效 '+(ids.length+1)+' / '+segments.length;
                const item={...spec,...segment,action:'add',checkSheet:false,to:undefined};
                delete item.transitionIn;
                if(ids.length){delete item.html;item.basedOnAssetId=ids[0]}
                const shot=await runEditMotion({p,s:stage,spec:item,homeDir:home,signal,folder:part=>folder(p,part),
                  fileOf:id=>mediaFile(p,s,id),ingestFile:store,commit:plan=>{
                    if(seqTransition&&idx>0&&plan.clips.length>1){
                      plan={...plan,clips:plan.clips.map((c,ci)=>ci===plan.clips.length-1?{...c,transitionIn:seqTransition}:c)};
                    }
                    stage.plan=plan;
                  },seconds});
                ids.push(shot.assetId);
              }
              save(stage.plan);
              job.results=ids;
              return;
            }
            if(narration)return createNarration({request,tmp,signal,store,save:n=>save({...s.plan,narration:n,
              ...(s.plan.narration&&s.plan.subtitle===s.plan.narration.subtitleId&&{subtitle:n.subtitleId})})});
            const file=path.join(tmp,'score.wav');
            await renderLocalScore({file,duration,style,bpm,seed,cues:marks,sampleDir:resolveProjectSampleDir(p.root)});
            signal.throwIfAborted();
            const audio=await store(file,'本地配乐-'+style+'-'+bpm+'bpm.wav');
            const {musicFit,musicStart,musicTone,musicSpeed,...plan}=s.plan;
            save({...plan,music:audio.id,volume:spec.volume??.35});
            job.results=[audio.id];
          };
          const startWaitMs=parseWaitMs(spec.waitMs);
          jobs.set(projectId,job);pending=true;
          job.completion=work().then(()=>{
            job.revision=s.revision;job.state='done';job.step=promo?'宣传片已编排，试播或导出即可查看':sequence?'连续动效已入库':batchUpdate?'已批量更新 '+batchTasks.length+' 个动效层':narration?'旁白与字幕已入库':'配乐已入库';
          },error=>{
            job.state=signal.aborted?'cancelled':'failed';job.error=error.message;job.errorCode=error.code;
            if(load(p).revision===revision)for(const a of s.assets.slice(before))fs.rmSync(path.join(folder(p,'素材'),a.id+a.ext),{force:true});
          }).finally(()=>{
            busy.delete(projectId);
            fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3});
          });
          return await finishAsyncJob(p,s,job,startWaitMs);
        }
        if(op==='lyrics'){
          const startWaitMs=parseWaitMs(spec.waitMs);
          return await lyricOperation({s,spec,media:p.media,file:id=>mediaFile(p,s,id).path,dest:folder(p,'导出'),save:()=>persist(p,s),
            start:(kind,work)=>{
              const tmp=fs.mkdtempSync(path.join(folder(p),'lyrics-'));
              const job={id:randomUUID(),kind,state:'running',step:'准备歌词',controller:new AbortController()};
              job.revision=revision; jobs.set(projectId,job);
              pending=true;
              job.completion=work(job,tmp).then(()=>{
                job.state='done';job.step=kind==='lyric_align'?'对齐完成':'歌词视频已导出';
              },e=>{
                job.state=job.controller.signal.aborted?'cancelled':'failed';job.error=e.message;job.errorCode=e.code;
              }).finally(()=>{busy.delete(projectId);try{fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:80})}catch{const retry=setTimeout(()=>{try{fs.rmSync(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:120})}catch{}},300);retry.unref?.();}});
              return finishAsyncJob(p,s,job,startWaitMs);
            }});
        }
        if(op==='backdrop'){
          const {from,scene,look}=backdropSpec(p,s,spec);
          const startWaitMs=parseWaitMs(spec.waitMs);
          // Every place that shows this clip changes together, so the cuts of one dance never mix two backdrops.
          const used=spec.insert!==false&&Object.values(relinkPlan(s.plan,from,from).rebound).some(Boolean);
          need(spec.insert===false||used||!s.plan.lockedTrack,'主画面轨已锁定，请先解锁，或用 insert:false 只放进素材库','CONFLICT');
          const job={id:randomUUID(),kind:op,revision,state:'running',step:'准备换背景',controller:new AbortController()};
          const {signal}=job.controller,before=s.assets.length;
          const tmpOut=path.join(folder(p,'素材'),job.id+'.backdrop.mp4');
          const work=async()=>{
            const made=await replaceBackdrop(from.file,{file:scene.file,still:scene.kind==='image'},tmpOut,
              {...look,signal,onProgress:x=>{job.step='换背景 '+Math.floor(x*100)+'%'}});
            const entry=await ingest(p,s,'换背景-'+path.parse(from.name).name.slice(0,60)+'.mp4',fs.createReadStream(tmpOut),'reuse');
            signal.throwIfAborted();
            need(load(p).revision===revision,'剪辑版本已变动，请重新读取后再试','CONFLICT');
            entry.backdropFrom={id:from.id,background:scene.id,...look};
            let note='只放进了素材库';
            if(spec.insert===false)persist(p,s);
            else if(used){
              const next=relinkPlan(s.plan,from,entry);
              commit(p,s,next.plan);
              note='时间线 '+Object.values(next.rebound).reduce((a,b)=>a+b,0)+' 处已换成新素材';
            }else{
              const plan=structuredClone(s.plan);
              plan.clips.push({id:entry.id});
              commit(p,s,plan);
              note='已放到时间线末尾';
            }
            job.results=[entry.id];
            return [note,...(made.warnings??[])].join('。');
          };
          jobs.set(projectId,job);pending=true;
          job.completion=work().then(note=>{
            job.revision=s.revision;job.state='done';job.step='背景已换好，'+note;
          },error=>{
            job.state=signal.aborted?'cancelled':'failed';job.error=signal.aborted?'已取消':error.message;job.errorCode=error.code;
            if(load(p).revision===revision)for(const a of s.assets.splice(before))fs.rmSync(path.join(folder(p,'素材'),a.id+a.ext),{force:true});
          }).finally(()=>{busy.delete(projectId);fs.rmSync(tmpOut,{force:true})});
          return await finishAsyncJob(p,s,job,startWaitMs);
        }
        if(op==='batch_qc'){
          const startWaitMs=parseWaitMs(spec.waitMs);
          const batch=startBatch(s,spec);
          const job={id:batch.id,kind:op,state:'running',step:'准备本机检查',controller:new AbortController()};
          job.revision=revision; jobs.set(projectId,job);
          s.qcBatch=batch;
          pending=true;
          const resolve=id=>({...(s.assets.find(a=>a.id===id)??s.outputs.find(a=>a.id===id)),file:mediaFile(p,s,id).path});
          job.completion=runBatch(p,batch,job,resolve,()=>persist(p,s)).then(()=>{
            job.state='done';job.step='已检查 '+batch.items.length+' 份';
          },e=>{
            job.state=job.controller.signal.aborted?'cancelled':'failed';job.error=e.message;job.errorCode=e.code;
          }).finally(()=>busy.delete(projectId));
          if(startWaitMs)return await finishAsyncJob(p,s,job,startWaitMs);
        }else if(op==='scenes'){
          const a=s.assets.find(a=>a.id===spec.id&&a.kind==='video');
          need(a,'请选择素材库中的视频');
          return {mode:'edit',projectId,revision,scan:await scanShots(p,a,mediaFile(p,s,a.id).path,spec)};
        }else if(op==='vision'){
          const a=s.assets.find(a=>a.id===spec.id&&['image','video'].includes(a.kind));
          need(a,'请选择项目中的视频或图片');
          need(!(spec.dispatch&&spec.observations),'不能同时派发任务和写入标注');
          const data=await evidence(p,a,mediaFile(p,s,a.id).path,folder(p,'观察帧'),spec);
          const reply=vision=>({mode:'edit',projectId,revision,vision:{id:a.id,...vision}});
          if(data.cached)return reply(data);
          const packet={operation:'edit-vision',slot:'edit/'+a.id,mediaId:a.id,mediaSha256:a.digest,
            cacheKey:data.key,coverage:{start:data.start,end:data.end},decomposed:{frames:data.frames}};
          if(spec.observations!==undefined){
            need(spec.key===data.key,'取样范围已变化，请使用本次抽帧的 key','CONFLICT');
            return reply({key:data.key,...storeVisual(p,packet,spec,'agent')});
          }
          if(spec.dispatch===true){
            need(p.policy?.('kickoff')?.localOnly!==true,'仅本机项目不能派发素材标注','FORBIDDEN');
            const review=resolveReview(p);
            need(review?.ok&&['agent-auto','agent-route'].includes(review.route?.method),'请启用宿主自动选模或指定审片模型，也可直接核对本机抽帧');
            const selection=selectPerceptionAgentRoute({modality:'visual',catalogModels:routing.agentModels(),configuredRoute:review.route});
            const job=routing.perception.enqueue({project:p,packet,selection,notify});
            return reply({key:job.key,phase:job.phase,model:selection.label});
          }
          return reply({...data,frames:data.frames.map(({path,time},i)=>({frame:i+1,time,path}))});
        }else if(op==='adopt'){
          const o=s.outputs.find(o=>o.id===spec.id&&o.variant);
          need(o&&s.drafts?.[o.id]&&!o.variant.repair?.original,'找不到可应用的候选剪辑');
          need(o.revision===s.revision,'候选来自旧版本，请重新生成后再应用','CONFLICT');
          commit(p,s,s.drafts[o.id]);
        }else if(op==='blueprint'){
          return await blueprintOperation(p,spec,caller,{
            home,
            editHooks:{
              s,folder:part=>folder(p,part),
              fileOf:id=>mediaFile(p,s,id),
              ingestFile:async(filePath,name)=>{
                const created=await ingest(p,s,name,fs.createReadStream(filePath));
                if(created)return created;
                const digest=createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
                const existing=s.assets.find(a=>a.digest===digest);
                need(existing,'无法入库蓝图动效素材');
                return existing;
              },
              commit:plan=>commit(p,s,plan),
              seconds
            }
          });
        }else if(op==='motion'){
          const motion=await runEditMotion({
            p,s,spec,folder:part=>folder(p,part),
            fileOf:id=>mediaFile(p,s,id),
            ingestFile:(filePath,name)=>ingest(p,s,name,fs.createReadStream(filePath),'keep'),
            commit:plan=>commit(p,s,plan),
            seconds,
            homeDir:home
          });
          if(['frame','preflight'].includes(spec.action))return {projectId,mode:'edit',revision,motion};
          return {...view(s),motion};
        }else if(op==='bundle'){
          const bundle=await buildBundle(p,s,spec,{file:id=>mediaFile(p,s,id).path,root:folder(p,'发布包'),
            cues:id=>parseSrtCues(fs.readFileSync(mediaFile(p,s,id).path,'utf8'))});
          return {projectId,mode:'edit',revision:s.revision,bundle};
        }else if(op==='note'){
          const action=spec.action??'add';
          need(['add','resolve','accept','revert','reopen','remove'].includes(action),'批注操作须为 add、resolve、accept、revert、reopen 或 remove');
          s.notes??=[];
          if(action==='add'){
            need(s.notes.length<100,'待处理批注已达 100 条上限，请先清理已处理批注');
            const time=Number(spec.time);
            need(number(time,0,86400),'请提供有效的成片时间（秒）');
            const endTime=spec.endTime===undefined||spec.endTime===null?null:Number(spec.endTime);
            need(endTime===null||(number(endTime,time,86400)&&endTime>time),'批注结束时间须晚于开始时间');
            const clip=spec.clip===undefined||spec.clip===null?null:Number(spec.clip);
            need(clip===null||(Number.isInteger(clip)&&clip>=1&&clip<=s.plan.clips.length),'批注片段序号超出范围');
            const sourceTime=spec.sourceTime===undefined||spec.sourceTime===null?null:Number(spec.sourceTime);
            need(sourceTime===null||number(sourceTime,0,86400),'原片时间码无效');
            let box=null;
            if(spec.box!=null){
              need(typeof spec.box==='object'&&!Array.isArray(spec.box),'框选区域须为对象');
              const {x,y,w,h}=spec.box;
              need(number(x,0,1)&&number(y,0,1)&&number(w,0.005,1)&&number(h,0.005,1)&&x+w<=1.001&&y+h<=1.001,
                '框选区域坐标须为 0–1 归一化数值');
              box={x:round(x),y:round(y),w:round(Math.min(w,1-x)),h:round(Math.min(h,1-y))};
            }
            let layer=null;
            if(spec.layer!=null){
              need(typeof spec.layer==='object'&&!Array.isArray(spec.layer),'批注图层信息须为对象');
              const kind=String(spec.layer.kind??'');
              need(['caption','callout','picture','layer','motion','webMotion','clip','region'].includes(kind),'未知的批注图层类型');
              const label=spec.layer.label!=null?String(spec.layer.label).trim().slice(0,120):'';
              const layerId=spec.layer.id!=null?String(spec.layer.id).trim().slice(0,80):'';
              const layerText=spec.layer.text!=null?String(spec.layer.text).trim().slice(0,160):'';
              layer={kind,...(layerId&&{id:layerId}),...(label&&{label}),...(layerText&&{text:layerText})};
            }
            const text=String(spec.text??'').trim().slice(0,500);
            need(text.length>0,'请填写批注内容');
            const note={id:randomUUID().slice(0,12),revision:s.revision,beforeRevision:s.revision,time:round(time),
              ...(endTime!=null&&{endTime:round(endTime)}),...(clip!=null&&{clip}),
              ...(sourceTime!=null&&{sourceTime:round(sourceTime)}),...(box&&{box}),
              ...(layer&&{layer}),
              text,resolved:false,createdAt:new Date().toISOString()};
            s.notes.push(note);
            persist(p,s);
            if(caller?.kind==='user')learning.capture(p,text,'note',note.id);
            return context(p,caller,{...view(s),note});
          }
          const idx=s.notes.findIndex(n=>n.id===spec.id);
          need(idx>=0,'找不到指定的批注','NOT_FOUND');
          const note=s.notes[idx];
          if(action==='remove'){
            s.notes.splice(idx,1);
            persist(p,s);
            return view(s);
          }
          if(action==='resolve'){
            const beforeRev=spec.beforeRevision!=null?Number(spec.beforeRevision):(note.beforeRevision??note.revision??s.revision);
            need(Number.isInteger(beforeRev)&&beforeRev>=0,'beforeRevision 须为非负整数');
            const afterRev=spec.afterRevision!=null?Number(spec.afterRevision):s.revision;
            need(Number.isInteger(afterRev)&&afterRev>=0,'afterRevision 须为非负整数');
            let outputId=null;
            if(spec.outputId!=null&&spec.outputId!==''){
              const found=s.outputs.find(o=>o.id===spec.outputId);
              need(found,'找不到批注关联的输出版本','NOT_FOUND');
              outputId=found.id;
            }
            const summary=spec.summary!=null?String(spec.summary).trim().slice(0,240):'';
            note.resolved=true;
            note.resolution={
              beforeRevision:beforeRev,
              afterRevision:afterRev,
              ...(outputId&&{outputId}),
              ...(summary&&{summary}),
              accepted:false,
              resolvedAt:new Date().toISOString()
            };
            persist(p,s);
            return {...view(s),note};
          }
          if(action==='accept'){
            note.resolved=true;
            const prev=note.resolution??{beforeRevision:note.beforeRevision??note.revision??s.revision,afterRevision:s.revision};
            note.resolution={...prev,accepted:true,acceptedAt:new Date().toISOString()};
            persist(p,s);
            return {...view(s),note};
          }
          if(action==='revert'){
            const beforeRev=note.resolution?.beforeRevision??note.beforeRevision??note.revision;
            need(Number.isInteger(beforeRev)&&beforeRev>=0,'该批注缺少可撤回的基准版本','CONFLICT');
            need(beforeRev!==s.revision,'当前已是批注前的版本，无需撤回','CONFLICT');
            const targetPlan=beforeRev===0?newPlan():s.history.find(h=>h.revision===beforeRev)?.plan;
            need(targetPlan,'未找到批注前的历史快照，无法撤回','NOT_FOUND');
            note.resolved=false;
            delete note.resolution;
            note.revertedAt=new Date().toISOString();
            commit(p,s,targetPlan);
            return {...view(s),note,revertedToRevision:beforeRev};
          }
          note.resolved=false;
          if(note.resolution)note.resolution={...note.resolution,accepted:false};
          persist(p,s);
          return {...view(s),note};
        }else if(op==='loudness'){
          if(spec.apply)need(!s.plan.lockedTrack,'主画面轨已锁定，请先解锁再校准响度','CONFLICT');
          const report=await loudnessReport(p,s,spec,id=>mediaFile(p,s,id).path);
          const token=createHash('sha256').update(JSON.stringify([projectId,revision,report.targetLufs,report.truePeak,report.changes])).digest('hex').slice(0,20);
          if(spec.token!==undefined)need(spec.token===token,'时间线或响度方案已变化，请重新测算','CONFLICT');
          const summary={...report,applied:false,...(report.changes.length&&!spec.apply&&{token})};
          if(!spec.apply)return {mode:'edit',projectId,revision:s.revision,duration:seconds(s.plan),loudness:summary};
          if(report.changes.length){
            const plan=patchPlan(s.plan,report.changes,plan=>validate(plan,s.assets),s.assets);
            commit(p,s,plan);
            summary.applied=true;
          }
          return {...view(s),loudness:summary};
        }else if(op==='speech_edit'){
          const {plan,speechEdit}=planSpeechEdit(s,spec,captions(p,s),next=>validate(next,s.assets));
          const {cues}=speechEdit;
          validate(plan,s.assets);
          const bytes=Buffer.from(toSrt(cues));
          need(!cues.length||JSON.stringify(parseSrtCues(bytes.toString()))===JSON.stringify(cues),'字幕格式无法无损保存，请核对时间与文字');
          if(speechEdit.applied){
            const before=s.assets.length;
            try{
              if(plan.subtitle){
                const sub=cues.length?await ingest(p,s,'口播精剪 V'+(revision+1)+'.srt',Readable.from([bytes]),'reuse'):null;
                plan.subtitle=sub?.id??null;
                plan.subtitleMode='follow';
                plan.clips=plan.clips.map(({anchor,...c})=>c);
              }
              need(load(p).revision===revision,'剪辑版本已变化，请重新读取','CONFLICT');
              commit(p,s,plan);
            }catch(e){
              const saved=load(p);
              for(const a of s.assets.slice(before))if(!saved.assets.some(x=>x.id===a.id))
                fs.rmSync(path.join(folder(p,'素材'),a.id+a.ext),{force:true});
              throw e;
            }
          }
          return {mode:'edit',projectId,revision:s.revision,speechEdit};
        }else if(op==='cutLines'){
          need(!s.plan.lockedTrack,'主画面轨已锁定，请先解锁再按句剪辑','CONFLICT');
          const duration=seconds(s.plan);
          const lines=scriptLines(captions(p,s),duration);
          const {changes,removed,count}=selectLines(lines,spec.lines,duration);
          const base=validate({...s.plan,subtitleMode:'follow'},s.assets);
          const plan=patchPlan(base,changes,plan=>validate(plan,s.assets),s.assets);
          commit(p,s,plan);
          return {...view(s),lineEdit:{count,removed}};
        }else if(op==='editLine'){
          const target=spec.target??'subtitle';
          need(['subtitle','narration'].includes(target),'编辑目标须为 subtitle 或 narration');
          const isNarr=target==='narration';
          const sourceLines=isNarr?(need(s.plan.narration,'当前时间线没有独立旁白'),s.plan.narration.cues)
            :(need(s.plan.subtitle,'当前时间线没有可编辑的字幕'),scriptLines(captions(p,s),seconds(s.plan)));
          const {cues,text:clean}=replaceLineText(sourceLines,spec.line,spec.text);
          const bytes=Buffer.from(toSrt(cues));
          const created=await ingest(p,s,(isNarr?'旁白 V':'文稿 V')+(s.revision+1)+'.srt',Readable.from([bytes]));
          try{
            const digest=createHash('sha256').update(bytes).digest('hex');
            const sub=created??s.assets.find(a=>a.kind==='subtitle'&&a.digest===digest);
            need(sub,'无法保存修改后的字幕');
            const linked=Boolean(s.plan.narration&&s.plan.subtitle===s.plan.narration.subtitleId);
            if(isNarr){
              const nextNarr={...s.plan.narration,subtitleId:sub.id,cues:s.plan.narration.cues.map((q,i)=>i+1===spec.line?{...q,text:clean}:q)};
              commit(p,s,{...s.plan,narration:nextNarr,...(linked&&{subtitle:sub.id})});
            }else{
              const clips=s.plan.subtitleMode==='follow'?s.plan.clips.map(({anchor,...clip})=>clip):s.plan.clips;
              const nextNarr=linked&&s.plan.narration.cues.length===cues.length
                ?{...s.plan.narration,subtitleId:sub.id,cues:s.plan.narration.cues.map((q,i)=>i+1===spec.line?{...q,text:clean}:q)}
                :s.plan.narration;
              commit(p,s,{...s.plan,clips,subtitle:sub.id,...(nextNarr&&{narration:nextNarr})});
            }
          }catch(e){
            if(created)fs.rmSync(path.join(folder(p,'素材'),created.id+created.ext),{force:true});
            throw e;
          }
          return view(s);
        }else if(op==='pauses'){
          if(spec.apply)need(!s.plan.lockedTrack,'主画面轨已锁定，请先解锁再缩短停顿','CONFLICT');
          const report=await pauseReport(p,s,spec,id=>mediaFile(p,s,id).path);
          const {min,keep,detection}=report;
          const {cuts,protectedCount,beats,fixed}=protectPauses(s.plan,report.cuts,captions(p,s),timelineIndex(s,observations(p,s)));
          const removed=round(cuts.reduce((n,r)=>n+r.end-r.start,0));
          const token=createHash('sha256').update(JSON.stringify([projectId,revision,min,keep,detection,cuts])).digest('hex').slice(0,20);
          if(spec.token!==undefined)need(spec.token===token,'需保留的区间已变化，请重新核对停顿','CONFLICT');
          const summary={count:cuts.length,removed,min,keep,detection,applied:false,ranges:cuts.slice(0,10),
            ...(cuts.length&&!spec.apply&&{token}),
            protectedCount:protectedCount+beats.protectedCount,...(fixed&&{fixed}),...(beats.examples.length&&{examples:beats.examples})};
          if(!spec.apply)return {mode:'edit',projectId,revision:s.revision,duration:seconds(s.plan),pauses:summary};
          if(cuts.length){
            need(cuts.length<=100,'超过 100 处停顿，请提高停顿阈值后重试');
            const changes=cuts.reverse().map(r=>({op:'cut',...r}));
            const plan=patchPlan(s.plan,changes,plan=>validate(plan,s.assets),s.assets);
            commit(p,s,plan);
            summary.applied=true;
          }
          return {...view(s),pauses:summary};
        }else if(op==='import'){
          need(spec.libraryOnly==null||typeof spec.libraryOnly==='boolean','仅入库选项须为布尔值');
          const sources=upload?[upload.name]:spec.sources;
          need(Array.isArray(sources)&&sources.length>0,'请提供本机素材路径');
          const plan=structuredClone(s.plan),before=s.assets.length;
          try{
            for(const src of sources){
              const a=await ingest(p,s,src,upload?.stream??localStream(p,caller,src));
              if(!a||spec.libraryOnly)continue;
              if(a.kind==='audio') plan.music??=a.id;
              else if(a.kind==='subtitle'){
                if(!plan.subtitle){plan.subtitle=a.id;plan.subtitleMode='follow'}
              }
              else plan.clips.push({id:a.id});
            }
            if(s.assets.length!==before)commit(p,s,plan);
          } catch(error){
            for(const a of s.assets.slice(before))fs.rmSync(path.join(folder(p,'素材'),a.id+a.ext),{force:true});
            throw error;
          }
        }else if(op==='join'){
          joinSpec(spec);
          need(Number.isInteger(spec.pick)&&spec.pick>=1&&spec.pick<=3,'pick 须为 joins 中的序号，从 1 开始');
          need(spec.insert===undefined||typeof spec.insert==='boolean','insert 须为布尔值');
          need(spec.insert===false||!s.plan.lockedTrack,'主画面轨已锁定，请先解锁，或用 insert:false 只放进素材库','CONFLICT');
          const source=id=>{
            const item=[...s.assets,...s.outputs].find(a=>a.id===id);
            return {...item,file:mediaFile(p,s,id).path};
          };
          const {reliable,joins,warnings}=await localJoin(p,spec.id,spec.compareId,source,spec);
          const cut=joins[spec.pick-1];
          need(cut,'没有第 '+spec.pick+' 处接缝，本次共 '+joins.length+' 处','NOT_FOUND');
          const tmpOut=path.join(folder(p,'素材'),randomUUID()+'.join.mp4');
          try{
            const {score,...splice}=cut;
            const made=await spliceTakesLocal({openingFile:source(spec.id).file,endingFile:source(spec.compareId).file,...splice,output:tmpOut});
            const entry=await ingest(p,s,'拼接-'+path.parse(source(spec.id).name??'成片').name.slice(0,60)+'.mp4',fs.createReadStream(tmpOut),'reuse');
            entry.joinedFrom={id:spec.id,compareId:spec.compareId,...splice};
            if(spec.insert===false)persist(p,s);
            else{
              const plan=structuredClone(s.plan);
              plan.clips.push({id:entry.id});
              commit(p,s,plan);
            }
            return {...view(s),join:{reliable,...cut,segments:made.segments,...(warnings&&{warnings}),created:(({digest,...rest})=>rest)(entry)}};
          }finally{fs.rmSync(tmpOut,{force:true})}
        }else if(op==='relink'){
          need(Object.keys(spec).every(k=>['op','id','source','withId','offsetSeconds'].includes(k)),'替换原片仅支持 id、source、withId 和 offsetSeconds 参数');
          const from=s.assets.find(a=>a.id===spec.id);
          need(['video','image'].includes(from?.kind),'请用 id 指定要替换的视频或图片素材','NOT_FOUND');
          need((spec.source!=null)+(spec.withId!=null)+!!upload===1,'请用 source 提供新文件的本机路径，或用 withId 指定素材库里的文件');
          need(spec.offsetSeconds===undefined||from.kind==='video'&&number(spec.offsetSeconds,-86400,86400),'时间差须为秒数，且仅用于视频');
          const before=s.assets.length,file=id=>mediaFile(p,s,id);
          let report;
          try{
            const to=spec.withId!=null?s.assets.find(a=>a.id===spec.withId)
              :await ingest(p,s,upload?.name??spec.source,upload?.stream??localStream(p,caller,spec.source),'reuse');
            need(to,'找不到用来替换的素材','NOT_FOUND');
            need(to.id!==from.id,'新文件与现有素材内容相同，无需替换');
            need(to.kind===from.kind,from.kind==='video'?'视频素材只能换成视频':'图片素材只能换成图片');
            const sync=from.kind==='image'?{state:'matched',offsetSeconds:0}
              :spec.offsetSeconds!==undefined?{state:'matched',offsetSeconds:round(spec.offsetSeconds),method:'manual'}
                :{...await matchSources(p,from,to,id=>file(id).path),method:'sound'};
            report={from:describeSource(from,file(from.id).size),to:describeSource(to,file(to.id).size),
              ...(from.kind==='video'&&{sync})};
            if(sync.state==='matched'){
              const next=relinkPlan(s.plan,from,to,sync.offsetSeconds);
              need(Object.values(next.rebound).some(Boolean),'当前时间线没有用到这份素材，直接导入新文件即可','CONFLICT');
              const warnings=relinkWarnings(from,to,{lyrics:Object.values(s.lyricTracks??{}).some(t=>t?.scan?.background===from.id),
                overlays:(s.plan.motionOverlays??[]).filter(o=>Object.values(o.spec?.assets??{}).includes(from.id)).length});
              Object.assign(report,{state:'applied',rebound:next.rebound,...(warnings.length&&{warnings})});
              commit(p,s,next.plan);
            }else{
              // Keep the copy in the library so a checked offset can finish the job.
              report.state='uncertain';
              if(s.assets.length!==before)persist(p,s);
            }
          } catch(error){
            for(const a of s.assets.slice(before))fs.rmSync(path.join(folder(p,'素材'),a.id+a.ext),{force:true});
            throw error;
          }
          return {...view(s),relink:report};
        }else if(op==='trash_outputs'||op==='restore_outputs'){
          moveOutputs(p,s,spec);
          return view(s);
        }else if(op==='remove_assets'){
          need(Object.keys(spec).every(k=>['op','ids','unused','pruneHistory'].includes(k)),'移除素材仅支持 ids、unused 和 pruneHistory 参数');
          need((spec.unused===true)!==Array.isArray(spec.ids),'请通过 ids 指定待移除素材，或使用 unused:true 清理未用素材');
          need(spec.pruneHistory===undefined||typeof spec.pruneHistory==='boolean','pruneHistory 须为布尔值');
          const pruneHistory=spec.pruneHistory===true;
          const activeIds=activeAssetIds(s);
          let targets;
          if(Array.isArray(spec.ids)){
            need(spec.ids.length>=1&&spec.ids.length<=500&&spec.ids.every(id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id)),'请提供 1–500 个有效素材编号');
            const uniq=[...new Set(spec.ids)];
            targets=uniq.map(id=>{
              const a=s.assets.find(x=>x.id===id);
              need(a,'找不到指定的素材','NOT_FOUND');
              need(!activeIds.has(a.id),'当前时间线、歌词或试剪正在使用所选素材，请先移出后再移除','CONFLICT');
              return a;
            });
          }else{
            targets=s.assets.filter(a=>!activeIds.has(a.id));
          }
          const histIds=historyAssetIds(s);
          let skippedInHistory=[];
          if(!pruneHistory){
            if(Array.isArray(spec.ids)){
              need(targets.every(a=>!histIds.has(a.id)),'所选素材被早期撤销或候选记录引用，确认后可传 pruneHistory:true 一并清理对应历史快照','CONFLICT');
            }else{
              skippedInHistory=targets.filter(a=>histIds.has(a.id)).map(a=>a.id);
              targets=targets.filter(a=>!histIds.has(a.id));
            }
          }
          if(!targets.length)return {...view(s),removed:[],prunedHistoryCount:0,...(skippedInHistory.length&&{skippedInHistory})};
          const removeSet=new Set(targets.map(a=>a.id));
          const nav=navigation(s);
          const beforeHistory=s.history.length;
          s.assets=s.assets.filter(a=>!removeSet.has(a.id));
          s.history=s.history.filter(h=>!planUsesAny(h.plan,removeSet));
          const prunedHistoryCount=beforeHistory-s.history.length;
          if(prunedHistoryCount){
            const keptRevs=new Set(s.history.map(h=>h.revision));
            const cleanStack=list=>{
              const out=[];
              for(const r of list)if((r===0||keptRevs.has(r))&&out.at(-1)!==r)out.push(r);
              return out;
            };
            s.navigation={undo:cleanStack(nav.undo),redo:cleanStack(nav.redo)};
          }
          if(s.drafts){
            for(const [id,draftPlan] of Object.entries(s.drafts)){
              if(planUsesAny(draftPlan,removeSet))delete s.drafts[id];
            }
          }
          validate(s.plan,s.assets);
          persist(p,s);
          const dir=folder(p,'素材');
          for(const a of targets){
            if(/^[a-f0-9-]{36}$/.test(a.id)&&(Object.hasOwn(MEDIA_TYPES,a.ext)||a.ext==='.srt')){
              fs.rmSync(path.join(dir,a.id+a.ext),{force:true});
            }
          }
          return {...view(s),removed:targets.map(a=>a.id),prunedHistoryCount,...(skippedInHistory.length&&{skippedInHistory})};
        }else if(op==='webMotion'||op==='webMotionPreview'){
          const rawTemplate=String(spec.template||'title_card');
          let template=rawTemplate;
          let packTemplate=null;
          let resolvedHtml=spec.html;
          if(rawTemplate.startsWith('pack:')){
            packTemplate=resolveLibraryMotionTemplate(home,rawTemplate,{params:spec.params});
            need(packTemplate,`找不到已安装的资源包动效模板：${rawTemplate}`,'NOT_FOUND');
            template='custom_html';
            resolvedHtml=packTemplate.html;
          }
          need(WEB_MOTION_TEMPLATES.includes(template),'未知的 HTML 动效模板');
          const theme=String(spec.theme||packTemplate?.theme||'midnight');
          need(Object.hasOwn(WEB_MOTION_THEMES,theme),'未知的动效配色主题');
          const duration=Math.min(15,Math.max(1,Number(spec.duration??packTemplate?.defaultDuration)||3));
          const refVisual=s.assets.find(a=>a.kind==='video'||a.kind==='image');
          const defaultAspect=s.plan.ratio==='9:16'?'portrait':s.plan.ratio==='1:1'?'square':s.plan.ratio==='16:9'?'landscape':
            (refVisual&&refVisual.height>refVisual.width?'portrait':'landscape');
          const aspectRatio=['portrait','landscape','square'].includes(spec.aspectRatio)?spec.aspectRatio:defaultAspect;
          const title=String(spec.title??'').trim().slice(0,120)||(template==='countdown'?'倒计时':'OpenBacklot');
          const subtitle=String(spec.subtitle??'').trim().slice(0,240);
          const html=template==='custom_html'?String(resolvedHtml??''):undefined;
          if(template==='custom_html')need(html&&html.trim().length<=200000,'自定义 HTML 内容不能为空且不超过 200KB');
          const lines=Array.isArray(spec.lines)?spec.lines.slice(0,8):undefined;
          const kicker=spec.kicker!=null?String(spec.kicker).trim().slice(0,60):undefined;
          const badge=spec.badge!=null?String(spec.badge).trim().slice(0,60):undefined;
          const anchor=spec.anchor!=null?String(spec.anchor).trim().slice(0,30):undefined;
          const metrics=Array.isArray(spec.metrics)?spec.metrics.slice(0,4):undefined;
          const beats=Array.isArray(spec.beats)?spec.beats.filter(Number.isFinite).slice(0,32):undefined;
          const highlight=spec.highlight&&typeof spec.highlight==='object'&&!Array.isArray(spec.highlight)?spec.highlight:undefined;
          const assetRefs=normalizeAssetRefs(spec.assetId,spec.assets);
          const inlineAssets={};
          if(assetRefs){
            for(const [k,aid] of Object.entries(assetRefs)){
              const imgAsset=s.assets.find(a=>a.id===aid&&a.kind==='image');
              need(imgAsset,`动效引用的图片素材无效（${k}: ${aid}）`);
              const info=mediaFile(p,s,imgAsset.id);
              inlineAssets[k]=inlineImageAsset(info.path,info.mime||'image/png');
            }
          }
          const motionSpec={
            template,theme,title,subtitle,lines,html,duration,aspectRatio,
            ...(kicker&&{kicker}),...(badge&&{badge}),...(anchor&&{anchor}),
            ...(metrics&&{metrics}),...(beats&&{beats}),...(highlight&&{highlight}),
            ...(spec.concurrency!=null&&{concurrency:spec.concurrency}),
            ...(spec.motionBlur!=null&&{motionBlur:spec.motionBlur}),
            ...(spec.engine?{engine:spec.engine}:{}),
            ...(spec.startSeconds?{startSeconds:spec.startSeconds}:{})
          };
          if(op==='webMotionPreview'){
            const at=Math.max(0,Math.min(duration,Number.isFinite(Number(spec.at))?Number(spec.at):duration*0.5));
            const tmpPng=path.join(folder(p,'动效'),randomUUID()+'.png');
            try{
              const rendered=await renderWebMotionFrame({
                spec:{...motionSpec,resolution:'720p',mode:'preview'},
                output:tmpPng,
                assets:inlineAssets,
                at,
                step:'studio_web_motion_preview'
              });
              const pngBase64=fs.readFileSync(tmpPng).toString('base64');
              return {
                projectId,mode:'edit',revision:s.revision,
                preview:{
                  pngBase64,width:rendered.width,height:rendered.height,time:at,engine:rendered.engine,
                  ...(rendered.diagnostics&&{diagnostics:rendered.diagnostics}),
                  ...(rendered.blockedRequests?.length&&{blockedRequests:rendered.blockedRequests})
                }
              };
            }finally{fs.rmSync(tmpPng,{force:true})}
          }
          const tmpOut=path.join(folder(p,'动效'),randomUUID()+'.mp4');
          try{
            const rendered=await renderWebMotion({
              spec:{...motionSpec,resolution:spec.resolution??'1080p',mode:'final'},
              output:tmpOut,
              assets:inlineAssets,
              step:'studio_web_motion'
            });
            const safeTitle=title.replace(/[^\w\u4e00-\u9fa5-]+/g,'').slice(0,24)||template;
            const fileName=`动效-${safeTitle}.mp4`;
            const hash=createHash('sha256').update(fs.readFileSync(tmpOut)).digest('hex');
            let entry=await ingest(p,s,fileName,fs.createReadStream(tmpOut));
            if(!entry)entry=s.assets.find(a=>a.digest===hash);
            need(entry,'动效渲染完成但导入失败');
            entry.webMotion={template,theme,title,subtitle,duration:rendered.duration,aspectRatio,engine:rendered.engine};
            if(Number.isInteger(spec.replaceClip)){
              need(!s.plan.lockedTrack,'主画面轨已锁定，请先解锁再替换动效片段','CONFLICT');
              const rIdx=spec.replaceClip-1;
              need(rIdx>=0&&rIdx<s.plan.clips.length,'待替换的动效片段序号超出范围');
              need(!s.plan.clips[rIdx]?.locked,'第 '+spec.replaceClip+' 段已锁定，请先解锁再修改','CONFLICT');
              const plan=structuredClone(s.plan);
              const prev=plan.clips[rIdx];
              plan.clips[rIdx]={...prev,id:entry.id,start:0,end:entry.duration,speed:1};
              delete plan.clips[rIdx].anchor;
              commit(p,s,plan);
            }else if(spec.insert!==false){
              const plan=structuredClone(s.plan);
              const at=Number.isInteger(spec.at)?Math.max(0,Math.min(plan.clips.length,spec.at)):plan.clips.length;
              plan.clips.splice(at,0,{id:entry.id});
              commit(p,s,plan);
            }else{
              persist(p,s);
            }
            return {...view(s),created:(({digest,...rest})=>rest)(entry)};
          }finally{fs.rmSync(tmpOut,{force:true})}
        }else if(op==='undo'||op==='redo'){
          commit(p,s,navigate(s,op,newPlan),true);
        }else if(op==='patch'){
          const warnings=[];
          const plan=patchPlan(s.plan,spec.changes,plan=>validate(plan,s.assets),s.assets,warnings);
          if(JSON.stringify(plan)!==JSON.stringify(s.plan))commit(p,s,plan);
          if(warnings.length)return {...view(s),warnings};
        }else if(op==='rough'){
          need(!s.plan.lockedTrack&&!s.plan.clips.some(c=>c.locked),'存在已锁定片段或已锁主画面轨，请先解锁再按时长粗剪','CONFLICT');
          commit(p,s,await roughCut(p,s,spec.seconds,captions(p,s),id=>mediaFile(p,s,id).path));
        }
        else if(op==='save'){
          need(spec.plan&&typeof spec.plan==='object'&&!Array.isArray(spec.plan),'缺少剪辑方案');
          const plan={...s.plan,...spec.plan};
          if(plan.music!==s.plan.music){
            if(!('musicStart' in spec.plan))delete plan.musicStart;
            if(!('musicFit' in spec.plan))delete plan.musicFit;
            if(!('musicSpeed' in spec.plan))delete plan.musicSpeed;
            if(!('musicTone' in spec.plan))delete plan.musicTone;
          }
          if(plan.subtitle!==s.plan.subtitle){
            plan.subtitleMode=spec.plan.subtitleMode??'follow';
            if(Array.isArray(plan.clips))plan.clips=plan.clips.map(c=>({...c,anchor:undefined}));
          }
          commit(p,s,plan);
        }
        else if(op==='library'){
          const ingestFile=async(absPath,displayName)=>{
            const hash=createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
            let entry=await ingest(p,s,displayName||path.basename(absPath),fs.createReadStream(absPath));
            if(!entry)entry=s.assets.find(a=>a.digest===hash);
            need(entry,'素材导入失败');
            return entry;
          };
          const library=await runLibraryOperation({
            p,s,spec,home,folder:part=>folder(p,part),ingestFile,
            commit:plan=>commit(p,s,plan),seconds
          });
          return spec.action==='apply'?{...view(s),library}:{projectId,mode:'edit',revision:s.revision,library};
        }else if(op==='beat_sync'){
          const id=spec.id??s.plan.music;
          const track=s.assets.find(a=>a.id===id&&a.kind==='audio');
          need(track,'请先选择背景音乐，或用 id 指定音频素材');
          need(s.plan.clips.length,'请先添加视频或图片');
          const modeSync=spec.mode??'full';
          need(['snap_cuts','drop_accents','full'].includes(modeSync),'beat_sync.mode 须为 snap_cuts、drop_accents 或 full');
          const audioPath=mediaFile(p,s,id).path;
          const {report:rawGrid}=await measureSource(p,track,audioPath,'beat-grid-v1',()=>analyzeBeatGrid(audioPath,{duration:track.duration,tempoHint:spec.tempoHint}));
          const timelineGrid=shiftBeatGridToTimeline(rawGrid,{musicStart:s.plan.musicStart??0,timelineDuration:Math.max(seconds(s.plan),track.duration)});
          const beforeAlign=evaluateCutBeatAlignment(clipTimes(s.plan.clips),timelineGrid);
          const synced=planBeatSync({
            plan:s.plan,assets:s.assets,clipRanges:clipTimes(s.plan.clips),timelineGrid,
            mode:modeSync,preferDownbeats:Boolean(spec.preferDownbeats),
            ...(spec.transitionType&&{transitionType:spec.transitionType}),
            ...(spec.transitionDuration!=null&&{transitionDuration:Number(spec.transitionDuration)}),
            ...(spec.accentIntensity!=null&&{accentIntensity:Number(spec.accentIntensity)})
          });
          const nextPlan=validate(synced.plan,s.assets);
          const afterAlign=evaluateCutBeatAlignment(clipTimes(nextPlan.clips),timelineGrid);
          const report={bpm:rawGrid.bpm,changed:synced.changed,adjustments:synced.adjustments,notes:synced.notes,before:beforeAlign,after:afterAlign};
          if(spec.apply===true){
            if(synced.changed)commit(p,s,nextPlan);
            return {...view(s),beatSync:report};
          }
          return {mode:'edit',projectId,revision,beatSync:{...report,plan:nextPlan}};
        }else if(op==='speed_pad'){
          const action=spec.action??'plan';
          need(['plan','pad','restore'].includes(action),'speed_pad.action 须为 plan、pad 或 restore');
          if(action==='plan'||action==='pad'){
            const asset=s.assets.find(a=>a.id===spec.assetId&&a.kind==='video');
            need(asset,'请指定项目中的视频素材 assetId');
            const minTargetDuration=spec.minTargetDuration!=null?Number(spec.minTargetDuration):4;
            const maxSlowFactor=spec.maxSlowFactor!=null?Number(spec.maxSlowFactor):8;
            const fps=spec.fps!=null?Number(spec.fps):24;
            if(action==='plan'){
              const planInfo=planSpeedPad({sourceDuration:asset.duration,minTargetDuration,maxSlowFactor,fps});
              return {mode:'edit',projectId,revision:s.revision,speedPad:{assetId:asset.id,...planInfo}};
            }
            const srcPath=mediaFile(p,s,asset.id).path;
            const tmpDir=fs.mkdtempSync(path.join(folder(p),'speed-pad-'));
            const tmpOut=path.join(tmpDir,'padded.mp4');
            try{
              const res=await padShortClipForGeneration(srcPath,tmpOut,{
                minTargetDuration,maxSlowFactor,fps,muteAudio:spec.muteAudio!==false
              });
              const displayName=String(spec.name||`${asset.name.replace(/\.[^.]+$/,'')}-慢放参考-${res.actualDuration}s.mp4`).slice(0,120);
              const added=await ingest(p,s,displayName,fs.createReadStream(tmpOut),'keep');
              persist(p,s);
              return {...view(s),speedPad:{...res,assetId:added.id,sourceAssetId:asset.id}};
            }finally{fs.rmSync(tmpDir,{recursive:true,force:true})}
          }
          const genAsset=s.assets.find(a=>a.id===spec.generatedAssetId&&a.kind==='video');
          need(genAsset,'请指定待回速的生成视频素材 generatedAssetId');
          const origAsset=spec.originalAssetId?s.assets.find(a=>a.id===spec.originalAssetId&&a.kind==='video'):null;
          if(spec.originalAssetId)need(origAsset,'找不到用于恢复原声的原片素材 originalAssetId','NOT_FOUND');
          const tmpDir=fs.mkdtempSync(path.join(folder(p),'speed-pad-restore-'));
          const tmpOut=path.join(tmpDir,'restored.mp4');
          try{
            const res=await restorePaddedClip({
              generatedVideo:mediaFile(p,s,genAsset.id).path,
              originalClip:origAsset?mediaFile(p,s,origAsset.id).path:null,
              output:tmpOut,
              targetDuration:spec.targetDuration!=null?Number(spec.targetDuration):null,
              factor:spec.factor!=null?Number(spec.factor):null,
              restoreOriginalAudio:spec.restoreOriginalAudio!==false,
              fps:spec.fps!=null?Number(spec.fps):24
            });
            const baseName=(origAsset?.name||genAsset.name).replace(/\.[^.]+$/,'');
            const displayName=String(spec.name||`${baseName}-回速还原.mp4`).slice(0,120);
            const added=await ingest(p,s,displayName,fs.createReadStream(tmpOut),'keep');
            persist(p,s);
            return {...view(s),speedPad:{...res,assetId:added.id,generatedAssetId:genAsset.id,...(origAsset&&{originalAssetId:origAsset.id})}};
          }finally{fs.rmSync(tmpDir,{recursive:true,force:true})}
        }else if(op==='restore'){
          const old=spec.revision===0?{plan:newPlan(p)}:s.history.find(h=>h.revision===spec.revision);
          need(old,'未找到历史版本');commit(p,s,old.plan);
          if(s.agentMark&&spec.revision===s.agentMark.baseRevision){delete s.agentMark;persist(p,s);}
        }else if(op==='mv'||op==='ad'||op==='direct'||op==='repair'||op==='render'||op==='transcribe'||op==='variants'||op==='highlight'||op==='assemble'||op==='polish'||op==='intent'||op==='story'||op==='recut'){
          let variants;
          if(op==='mv'){
            const mv=await runMvOperation({p,s,spec,fileOf:id=>mediaFile(p,s,id).path,validate:plan=>validate(plan,s.assets),seconds});
            if(mv.action==='apply'){
              const idx=Number.isInteger(spec.variantIndex)?spec.variantIndex:0;
              const picked=mv.variants[idx];
              need(picked,'指定的 variantIndex 超出范围');
              commit(p,s,picked.plan);
              return {...view(s),mv:{...mv,appliedVariant:picked.key,variants:mv.variants.map(({plan,...meta})=>meta)}};
            }
            variants=mv.variants.map(v=>({
              plan:v.plan,label:v.name,targets:[v.duration],lines:[],pictures:[],
              mv:{key:v.key,name:v.name,preset:v.preset,density:v.density,ratio:v.ratio,slotCount:v.slotCount,dropCount:v.dropCount,
                ...(v.narrationOmitted&&{narrationOmitted:true})}
            }));
          }
          if(op==='ad'){
            const ad=await runAdOperation({p,s,spec,fileOf:id=>mediaFile(p,s,id).path,obsMap:observations(p,s),validate:plan=>validate(plan,s.assets),seconds});
            if(ad.action==='apply'){
              const idx=Number.isInteger(spec.variantIndex)?spec.variantIndex:0;
              const picked=ad.variants[idx];
              need(picked,'指定的 variantIndex 超出范围');
              commit(p,s,picked.plan);
              return {...view(s),ad:{...ad,appliedVariant:picked.key,variants:ad.variants.map(({plan,...meta})=>meta)}};
            }
            variants=ad.variants.map(v=>({
              plan:v.plan,label:v.name,targets:[v.duration],lines:[],pictures:[],
              ad:{key:v.key,name:v.name,template:v.template,platform:v.platform,hypothesis:v.hypothesis}
            }));
          }
          if(op==='direct'){
            const visuals=s.assets.filter(a=>a.kind==='video'||a.kind==='image');
            need(visuals.length>0,'请先导入视频或图片素材');
            const highlights=new Map();
            for(const a of visuals){
              highlights.set(a.id,await analyzeAssetHighlights(p,a,mediaFile(p,s,a.id).path));
            }
            let timelineGrid=null;
            if(s.plan.music){
              const track=s.assets.find(a=>a.id===s.plan.music&&a.kind==='audio');
              if(track){
                const audioPath=mediaFile(p,s,track.id).path;
                const {report:rawGrid}=await measureSource(p,track,audioPath,'beat-grid-v1',()=>analyzeBeatGrid(audioPath,{duration:track.duration}));
                timelineGrid=shiftBeatGridToTimeline(rawGrid,{musicStart:s.plan.musicStart??0,timelineDuration:Math.max(Number(spec.targetDuration)||30,track.duration)});
              }
            }
            const obsMap=observations(p,s);
            const flatObs=[];
            for(const [assetId,list] of obsMap.entries()){
              for(const item of list??[])flatObs.push({...item,assetId});
            }
            const directed=buildDirectedVariants({
              basePlan:s.plan,assets:s.assets,highlights,observations:flatObs,timelineGrid,spec
            });
            for(const v of directed.variants)v.plan=validate(v.plan,s.assets);
            if(spec.apply===true){
              const idx=Number.isInteger(spec.variantIndex)?spec.variantIndex:0;
              const picked=directed.variants[idx];
              need(picked,'指定的 variantIndex 超出范围');
              commit(p,s,picked.plan);
              return {...view(s),directed:{...directed,appliedVariant:picked.key,variants:directed.variants.map(({plan,...meta})=>({...meta,duration:seconds(plan),clipCount:plan.clips.length}))}};
            }
            if(spec.render!==true){
              return {mode:'edit',projectId,revision,directed:{
                ...directed,
                highlights:[...highlights.values()].map(({assetId,name,duration,peaks})=>({assetId,name,duration,peaks})),
                variants:directed.variants.map(v=>({...v,duration:seconds(v.plan),clipCount:v.plan.clips.length}))
              }};
            }
            variants=directed.variants.map(v=>({
              plan:v.plan,label:v.name,targets:[seconds(v.plan)],lines:[],pictures:[],
              directed:{key:v.key,name:v.name,style:v.style,description:v.description,decisions:v.decisions}
            }));
          }
          if(op==='repair'){
            const c=s.plan.clips[spec.clip-1];
            need(Number.isSafeInteger(spec.clip)&&c,'请选择要修复的片段，序号从 1 开始');
            const fx=spec.fx??{...c.fx,enhance:true,...(s.assets.find(a=>a.id===c.id).hasAudio&&{denoise:true})};
            const after=patchPlan(s.plan,[{op:'set',clip:spec.clip,fx,...(fx.follow&&{fit:'crop'})}],plan=>validate(plan,s.assets));
            need(JSON.stringify(after)!==JSON.stringify(s.plan),'该片段已采用相同设置');
            const prior=s.outputs.findLast(o=>o.revision===revision&&o.variant?.repair?.original===false&&
              o.variant.repair.clip===spec.clip&&JSON.stringify(s.drafts?.[o.id])===JSON.stringify(after));
            const original=prior&&s.outputs.find(o=>o.batch===prior.batch&&o.variant?.repair?.original);
            if(original&&[original,prior].every(o=>fs.existsSync(path.join(p.root,o.file)))){
              return {...view(s),reused:true,output:prior,job:{id:prior.batch,kind:op,state:'done',results:[original.id,prior.id]}};
            }
            variants=[s.plan,after].map((plan,i)=>({plan,label:i?'修复版':'修复前',targets:[seconds(plan)],lines:[],pictures:[],
              repair:{clip:spec.clip,original:i===0,...(i&&{fx})}}));
          }
          if(op==='recut'){
            const base=validate({...s.plan,subtitleMode:'follow'},s.assets);
            const raw=rawCues(p,s),file=id=>mediaFile(p,s,id).path,check=plan=>validate(plan,s.assets);
            need(spec.seam===undefined||typeof spec.seam==='boolean','seam 须为布尔值');
            const v=await recutPlan(p,s,base,raw,spec.seam?{...spec,token:undefined}:spec,file,check);
            variants=spec.seam?await seamOptions(p,s,v,spec,raw,file,check):[v];
            const {recut}=variants[0];
            const matches=variants.map(item=>s.outputs.findLast(o=>o.revision===revision&&o.variant&&s.drafts?.[o.id]&&
              JSON.stringify(s.drafts[o.id])===JSON.stringify(item.plan)&&fs.existsSync(path.join(p.root,o.file))));
            const existing=matches.every(Boolean)?matches[0]:null;
            if(!spec.token||spec.planOnly===true)return {mode:'edit',projectId,revision,duration:v.duration,
              recut:{...recut,...(existing&&{reuseId:existing.id})}};
            if(existing)return {...view(s),reused:true,output:existing,recutResults:matches.map(o=>o.id)};
            for(const [i,item] of variants.entries())if(matches[i])item.reuse=matches[i];
          }
          if(op==='story'){
            need(s.plan.clips.length,'请先将素材放入时间线');
            const base=validate({...s.plan,subtitleMode:'follow'},s.assets);
            const raw=rawCues(p,s);
            let v=storyPlan(p,s,base,raw,spec);
            const suggest=spec.order==='suggest';
            const windowFor=async next=>{
              const a=s.assets.find(a=>a.id===next.id);
              const file=mediaFile(p,s,a.id).path;
              const pick=suggest?await prioritize(p,s,a,file,base,raw,next):{window:next};
              const window=suggest?await nextShot(p,a,file,pick.window,pick.focus):next;
              const data=await evidence(p,a,file,folder(p,'观察帧'),window,pick.focus);
              const priority=pick.priority;
              if(priority&&data.frames?.length>2){
                const kept=compactFrames(data.frames,pick.focus);
                if(kept.length<data.frames.length)priority.collapsed=data.frames.length-kept.length;
                data.frames=kept;
              }
              return {a,window,data,priority};
            };
            if(spec.answer!==undefined){
              need(!spec.token&&spec.answer?.key&&Array.isArray(spec.answer.observations),'请用本轮抽帧 key 和 observations 回填，不要同时提交试剪');
              const next=v.story.coverage.next;
              need(next,'待看片段已变化，请重新获取','CONFLICT');
              const {a,window,data}=await windowFor(next);
              need(!data.cached&&spec.answer.key===(suggest?sheetKey(s,data):data.key)&&load(p).revision===revision,
                '待看片段已变化，请使用最新抽帧','CONFLICT');
              storeVisual(p,{mediaSha256:a.digest,cacheKey:data.key,coverage:window,decomposed:{frames:data.frames}},spec.answer,
                caller?.kind==='user'?'user':'agent');
              v=storyPlan(p,s,base,raw,spec);
            }
            const {story,duration}=v;
            if(story.ready)for(const item of v.variants??[v])item.plan=validate(item.plan,s.assets);
            // A plan is read-only unless its exact token comes back.
            if(!spec.token||spec.planOnly===true||spec.sampleNext===true){
              const next=story.coverage.next;
              const missing=!story.ready&&!story.suggestion&&story.steps?.length<2;
              if(next&&(suggest?missing:spec.sampleNext===true||spec.answer&&spec.sampleNext!==false)){
                const {a,window,data,priority}=await windowFor(next);
                if(!data.cached&&suggest){
                  story.sample=await observationSheet(p,s,a,data,folder(p,'观察帧'),caller?.kind==='user');
                  if(priority)story.sample.priority=priority;
                  story.coverage.next=window;
                }else if(!data.cached)story.sample={id:a.id,start:data.start,end:data.end,key:data.key,
                  frames:data.frames.map(({path,time},i)=>({frame:i+1,time,path}))};
              }
              return {mode:'edit',projectId,revision,duration,story};
            }
            if(v.variants){
              const matches=s.outputs.filter(o=>o.revision===revision&&o.variant?.story?.groupToken===story.token);
              const group=matches.filter(o=>o.batch===matches.at(-1)?.batch);
              if(group.length===v.variants.length&&group.every(o=>fs.existsSync(path.join(p.root,o.file)))){
                const comparison=compareCuts(group);
                const output=group.find(o=>o.id===comparison.recommended)??group[0];
                return {...view(s),reused:true,output,batch:output.batch,comparison};
              }
              variants=v.variants;
            }else{
              const prior=s.outputs.findLast(o=>o.revision===revision&&o.variant?.story?.token===story.token);
              if(prior&&fs.existsSync(path.join(p.root,prior.file)))return {...view(s),output:prior,reused:true};
              variants=[v];
            }
          }
          if(op==='intent'){
            const v=await intentPlan(p,s,spec,rawCues(p,s),observations(p,s),
              id=>mediaFile(p,s,id).path,plan=>validate(plan,s.assets));
            if(spec.planOnly===true||!v.intent.changed)return {mode:'edit',projectId,revision,duration:v.duration,intent:v.intent};
            const prior=s.outputs.findLast(o=>o.revision===revision&&o.variant?.intent?.token===v.intent.token);
            if(prior&&fs.existsSync(path.join(p.root,prior.file)))return {...view(s),output:prior,reused:true};
            variants=[v];
          }
          if(op==='polish'){
            variants=await polishPlans(p,s,spec,rawCues(p,s),id=>mediaFile(p,s,id).path,plan=>validate(plan,s.assets));
            if(spec.planOnly===true)return {mode:'edit',projectId,revision,polish:variants.map(({duration,polish})=>({duration,...polish}))};
            const prior=s.outputs.findLast(o=>o.revision===revision&&o.variant?.polish?.pace===variants[0].polish.pace);
            if(prior){
              const group=s.outputs.filter(o=>o.batch===prior.batch);
              if(group.length===variants.length&&group.every((o,i)=>fs.existsSync(path.join(p.root,o.file))&&
                JSON.stringify(s.drafts?.[o.id])===JSON.stringify(variants[i].plan)&&
                JSON.stringify(o.variant.polish)===JSON.stringify(variants[i].polish)))
                return {...view(s),output:prior,reused:true,batch:prior.batch,comparison:compareCuts(group)};
            }
          }
          if(op==='assemble'){
            const base=validate({...s.plan,subtitleMode:'follow'},s.assets);
            const v=await assemble(p,s,base,observations(p,s),spec,id=>mediaFile(p,s,id).path);
            v.plan=validate(v.plan,s.assets);
            if(spec.planOnly===true)return {mode:'edit',projectId,revision,duration:v.duration,assembly:v.assembly};
            variants=[v];
          }
          if(op==='highlight'){
            need(typeof spec.query==='string'&&(spec.query.trim()||spec.expected),'请提供画面或对白关键词');
            const offset=spec.offset??0;
            const {hits}=searchIndex(s,observations(p,s),spec.scope==='visual'?[]:captions(p,s),{...spec,offset,count:1});
            need(hits.length,'找不到对应的片段');
            if(spec.expected)need(hits[0].from===spec.expected.from&&hits[0].to===spec.expected.to&&hits[0].text===spec.expected.text,'标注已更新，请重新搜索','CONFLICT');
            const base=validate({...s.plan,subtitleMode:'follow'},s.assets);
            variants=[highlight(base,spec.query,hits[0])];
            variants[0].plan=validate(variants[0].plan,s.assets);
          }
          if(op==='variants'){
            const lines=scriptLines(captions(p,s),seconds(s.plan));
            const base=validate({...s.plan,subtitleMode:'follow'},s.assets);
            const index=observations(p,s),visual=timelineIndex(s,index);
            const labels=Object.fromEntries(s.assets.filter(a=>a.kind==='image'&&index.get(a.id)?.length)
              .map(a=>[a.id,[a.name.replace(/\.[^.]+$/,''),...index.get(a.id).flatMap(r=>r.tags)].join(' ').slice(0,120)]));
            const enriched=lines.map(q=>({...q,visual:visual.filter(v=>v.to>q.start&&v.from<q.end).map(v=>[v.text,...v.tags].join(' ')).join(' ')}));
            variants=planVariants(base,s.assets,enriched,{...spec,labels:{...labels,...spec.labels}});
            for(const v of variants)v.plan=validate(v.plan,s.assets);
            if(spec.planOnly===true)return {mode:'edit',projectId,revision,variants:variants.map(({plan,...info})=>info)};
          }
          const asr=op==='transcribe',language=spec.language??'zh';
          if(asr){
            need(!s.plan.subtitle,'已有文稿，请直接使用或先在成片设置中停用字幕');
            need(typeof language==='string'&&/^(?:[a-z]{2,3}|auto)$/i.test(language),'转写语言代码无效');
            need(s.plan.clips.some(c=>c.volume&&s.assets.some(a=>a.id===c.id&&a.hasAudio)),'请先添加有原声的视频');
          }
          const startWaitMs=parseWaitMs(spec.waitMs);
          need(['preview','final'].includes(mode)&&(s.plan.clips.length||op==='assemble'||op==='direct'||op==='mv'||op==='ad'),'请添加视频或图片，并选择预览或正式导出');
          const existing=op==='render'&&s.outputs.findLast(o=>!o.variant&&o.revision===revision&&o.mode===mode);
          if(existing&&fs.existsSync(path.join(p.root,existing.file)))return {...view(s),output:existing};
          const job={id:randomUUID(),kind:op,state:'running',step:asr?'准备本机转写':'准备导出',controller:new AbortController()};
          if(variants?.[0]?.story?.groupToken)job.multiStory=true;
          job.revision=revision; jobs.set(projectId,job);
          pending=true;
          const task=variants?renderVariants(p,s,variants,job,home):asr?transcribe(p,s,job,language):render(p,s,mode,job,null,home);
          job.completion=task.then(()=>{
            job.revision=s.revision;job.state='done';job.step=asr?'转写完成':'导出完成';
            if(!variants&&!asr&&mode==='final'){
              try{learning.collect(p,s)}
              catch{job.step='导出完成，未能保存剪辑蓝图，可用 learning.collect 重试'}
            }
          },e=>{
            job.state=job.controller.signal.aborted?'cancelled':'failed';job.error=e.message;job.errorCode=e.code;
          }).finally(()=>busy.delete(projectId));
          if(startWaitMs)return await finishAsyncJob(p,s,job,startWaitMs);
        }else throw new ProjectError('INVALID','未知剪辑操作');
        return view(s);
      } finally {
        if(!pending)busy.delete(projectId);
        // Learn from what a person changes by hand, never from the Agent's own edits.
        if(caller?.kind==='user'&&s.plan!==priorPlan){
          try{learning.observe(p,priorPlan,s.plan,s.revision,{pace:chosen})}catch{}
        }
      }
    }
  };
}
