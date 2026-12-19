// Subtitle timing lives in the original SRT. Each clip keeps only the mapping
// from its source clock to the timeline where the SRT was enabled.
import {ProjectError} from '../../packages/project/index.js';
import {adaptivePauses} from '../../packages/media/pause-detection.js';
import {measureSource} from './video-tools.js';
import {paceEvidence} from './edit-beats.js';
import {measureLoudness,run} from '../../packages/media/tools.js';
import {clipTimes} from './edit-timeline.js';
import {buildAtempoFilters,SPEED_MIN,SPEED_MAX} from '../../packages/media/speed-ramp.js';

const ms=n=>Math.round(n*1000)/1000;
const valid=(n,min,max)=>Number.isFinite(n)&&n>=min&&n<=max;
function requireValid(ok,message){
  if(!ok)throw new ProjectError('INVALID',message);
}

export function syncClips(clips,mode){
  requireValid(['follow','fixed'].includes(mode),'字幕时间请选择 follow 或 fixed');
  const times=clipTimes(clips);
  return clips.map(({anchor,...clip},i)=>{
    if(mode==='fixed'||anchor===null)return mode==='fixed'?clip:{...clip,anchor:null};
    const {start,end,speed}=clip;
    const a=anchor===undefined?{from:times[i].from,start,end,speed}:anchor;
    requireValid(valid(a.from,0,86400000)&&valid(a.start,0,86400)&&valid(a.end,a.start,86400)&&
      valid(a.speed,SPEED_MIN,SPEED_MAX),'片段的字幕时间映射无效');
    return {...clip,anchor:{from:a.from,start:a.start,end:a.end,speed:a.speed}};
  });
}

export function mappedCues(plan,cues){
  const times=clipTimes(plan.clips);
  const duration=times.at(-1)?.to??0;
  if(plan.subtitleMode!=='follow')return cues.filter(q=>q.start<duration).map(q=>({...q,start:ms(q.start),end:ms(Math.min(q.end,duration))}));
  const out=[];
  // Merge adjacent fragments of the same original line after a split or cut.
  for(const q of cues){
    let last;
    for(const [i,c] of plan.clips.entries()){
      const a=c.anchor;
      if(!a)continue;
      const source=t=>a.start+(t-a.from)*a.speed;
      const timeline=t=>ms(times[i].from+(t-c.start)/c.speed);
      const start=timeline(Math.max(c.start,a.start,source(q.start)));
      const end=Math.min(times[i].to,timeline(Math.min(c.end,a.end,source(q.end))));
      if(end<=start)continue;
      if(last&&last.end===start)last.end=end;
      else {
        last={start,end,text:q.text};
        out.push(last);
        requireValid(out.length<=120,'改剪后字幕超过 120 条，请分段导出或调整字幕。');
      }
    }
  }
  return out.sort((a,b)=>a.start-b.start);
}

function timecode(t){
  const n=Math.round(t*1000),pad=x=>String(Math.floor(x)).padStart(2,'0');
  requireValid(n<360000000,'字幕时间超出 SRT 支持的范围');
  return pad(n/3600000)+':'+pad(n/60000%60)+':'+pad(n/1000%60)+','+String(n%1000).padStart(3,'0');
}
export const toSrt=cues=>cues.map((q,i)=>[i+1,timecode(q.start)+' --> '+timecode(q.end),q.text].join('\n')).join('\n\n')+'\n';

export function fadeFields(c,asset,duration){
  const {fadeIn=0,fadeOut=0}=c;
  requireValid(valid(fadeIn,0,30)&&valid(fadeOut,0,30)&&(!(fadeIn||fadeOut)||asset.hasAudio),
    '原声淡入淡出需使用有声视频，各为 0–30 秒');
  // A subsequent trim must not leave overlapping ramps.
  const scale=Math.min(1,duration/(fadeIn+fadeOut||1));
  return {...(fadeIn&&{fadeIn:ms(fadeIn*scale)}),...(fadeOut&&{fadeOut:ms(fadeOut*scale)})};
}
export function audioChain(c,duration,effects=[],window,fromOrigin=false){
  const tempo=c.speed===1?[]:buildAtempoFilters(c.speed);
  const filters=['asetpts=PTS-STARTPTS',...effects,...tempo,'volume='+c.volume];
  if(fromOrigin)filters.push('atrim=start='+window.offset,'asetpts=PTS-STARTPTS');
  filters.push('apad=whole_dur='+duration,'atrim=duration='+duration);
  if(window?.offset)filters.push('asetpts=PTS+'+window.offset+'/TB');
  if(c.fadeIn)filters.push('afade=t=in:st=0:d='+c.fadeIn);
  if(c.fadeOut)filters.push('afade=t=out:st='+Math.max(0,ms((window?.duration??duration)-c.fadeOut))+':d='+c.fadeOut);
  if(window?.offset)filters.push('asetpts=PTS-STARTPTS');
  return filters.join(',');
}

// Decode just the first original audio stream. Neither BGM nor the volume of
// the rendered mix should decide which source frames are discarded.
async function silences(p,asset,file,detection){
  const key=detection==='strict'?'edit-silence-v2':'edit-room-pauses-v1';
  const source=file(asset.id);
  const {report}=await measureSource(p,asset,source,key,()=>detection==='adaptive'
    ?adaptivePauses(source,asset.duration):strictPauses(source));
  return report;
}
async function strictPauses(source){
  const {stderr}=await run('ffmpeg',['-hide_banner','-nostats','-i',source,'-map','0:a:0',
    '-af','asetpts=PTS-STARTPTS,silencedetect=n=-45dB:d=0.2','-f','null','-'],{timeoutMs:120000});
  let start;
  const ranges=[];
  for(const [,kind,value] of stderr.matchAll(/silence_(start|end):\s*(-?[\d.]+)/g)){
    if(kind==='start')start=Math.max(0,Number(value));
    else if(start!=null){ranges.push([start,Number(value)]);start=null}
  }
  return ranges;
}

export async function pauseReport(p,s,spec,file){
  const {min=.8,keep=.3,apply=false,detection='adaptive'}=spec;
  requireValid(['adaptive','strict'].includes(detection),'停顿检测请选择 adaptive 或 strict');
  requireValid(valid(min,.4,60)&&valid(keep,.2,min-.05)&&typeof apply==='boolean',
    '停顿阈值为 0.4–60 秒，保留至少 0.2 秒并短于阈值，apply 须为布尔值');
  const cuts=[],times=clipTimes(s.plan.clips);
  const cache=new Map();
  for(const [i,c] of s.plan.clips.entries()){
    const asset=s.assets.find(a=>a.id===c.id);
    if(!asset.hasAudio||!c.volume||asset.kind!=='video')continue;
    if(!cache.has(c.id))cache.set(c.id,await silences(p,asset,file,detection));
    for(const [a,b] of cache.get(c.id)){
      // Preserve leading/trailing silence, room tone at both sides and silent B-roll.
      if(a<c.start+.05||b>c.end-.05||(b-a)/c.speed<min)continue;
      const start=ms(times[i].from+(a-c.start)/c.speed+keep/2);
      const end=ms(times[i].from+(b-c.start)/c.speed-keep/2);
      if(start<end)cuts.push({start,end});
    }
  }
  return {min,keep,detection,cuts,removed:ms(cuts.reduce((n,r)=>n+r.end-r.start,0))};
}

// Apply the same dialogue/reaction guard to the direct button and polish.
// A fixed caption clock cannot follow a cut. Keep everything before its last cue.
export function protectPauses(plan,proposed,cues,visual,{selective=false,protectUntil=0}={}){
  const {safe,beats}=paceEvidence(proposed.filter(r=>r.start>=protectUntil),cues,visual,selective);
  const fixedEnd=plan.subtitleMode==='fixed'?Math.max(0,...cues.map(q=>q.end)):0;
  const overlays=clipTimes(plan.clips).flatMap(t=>{
    const c=plan.clips[t.clip-1];
    return (c.visualOverrides??[]).map(o=>({start:t.from+(o.from-c.start)/c.speed,end:t.from+(o.to-c.start)/c.speed}));
  });
  const lockedRanges=clipTimes(plan.clips).filter(t=>plan.clips[t.clip-1]?.locked);
  const cuts=[];
  let protectedCount=0,fixed=0;
  for(const r of safe){
    if(r.start<fixedEnd||overlays.some(o=>o.start<r.end&&o.end>r.start)||lockedRanges.some(l=>l.from<r.end&&l.to>r.start)){
      if(r.start<fixedEnd)fixed++;
      protectedCount++;continue;
    }
    let parts=[r];
    for(const cue of cues){
      const start=ms(cue.start-.12),end=ms(cue.end+.12);
      parts=parts.flatMap(v=>v.end<=start||v.start>=end?[v]:
        [{start:v.start,end:start},{start:end,end:v.end}].filter(x=>x.end-x.start>=.15));
    }
    if(parts.length!==1||parts[0]!==r)protectedCount++;
    cuts.push(...parts);
  }
  return {cuts,protectedCount,beats,fixed};
}

const db2=n=>Math.round(n*100)/100;
const volRound=n=>Math.round(n*100)/100;

export async function loudnessReport(p,s,spec,file){
  const {targetLufs=-16,truePeak=-1,apply=false}=spec??{};
  requireValid(valid(targetLufs,-24,-10)&&valid(truePeak,-3,-0.1)&&typeof apply==='boolean',
    '目标响度须在 -24 至 -10 LUFS，真峰值上限须在 -3 至 -0.1 dBTP，apply 须为布尔值');
  const cache=new Map();
  const clips=[],changes=[];
  let skippedLocked=0;
  for(const [i,c] of s.plan.clips.entries()){
    const asset=s.assets.find(a=>a.id===c.id);
    if(!asset?.hasAudio||asset.kind!=='video'||!c.volume)continue;
    if(!cache.has(c.id)){
      const source=file(asset.id);
      const {report}=await measureSource(p,asset,source,'edit-loudness-v1',()=>measureLoudness(source));
      cache.set(c.id,report);
    }
    const m=cache.get(c.id);
    if(!m||m.silent||!Number.isFinite(m.integratedLufs)){
      clips.push({clip:i+1,id:c.id,name:asset.name,silent:true,volume:c.volume,...(c.locked&&{locked:true})});
      continue;
    }
    const curGainDb=20*Math.log10(c.volume);
    const currentLufs=db2(m.integratedLufs+curGainDb);
    const currentPeak=Number.isFinite(m.truePeakDbtp)?db2(m.truePeakDbtp+curGainDb):null;
    let deltaDb=targetLufs-currentLufs;
    let peakLimited=false;
    if(currentPeak!=null&&currentPeak+deltaDb>truePeak){
      deltaDb=truePeak-currentPeak;
      peakLimited=true;
    }
    const rawVol=c.volume*Math.pow(10,deltaDb/20);
    const clampedVol=volRound(Math.min(2,Math.max(0.1,rawVol)));
    const actualDeltaDb=20*Math.log10(clampedVol/c.volume);
    const expectedLufs=db2(currentLufs+actualDeltaDb);
    const needsChange=Math.abs(clampedVol-c.volume)>=0.03;
    if(c.locked){
      if(needsChange)skippedLocked++;
      clips.push({clip:i+1,id:c.id,name:asset.name,locked:true,volume:c.volume,currentLufs,truePeakDbtp:currentPeak,suggestedVolume:clampedVol,expectedLufs});
      continue;
    }
    if(needsChange)changes.push({op:'set',clip:i+1,volume:clampedVol});
    clips.push({clip:i+1,id:c.id,name:asset.name,volume:c.volume,currentLufs,truePeakDbtp:currentPeak,
      suggestedVolume:needsChange?clampedVol:c.volume,expectedLufs:needsChange?expectedLufs:currentLufs,
      changed:needsChange,...(peakLimited&&{peakLimited:true})});
  }
  const measured=clips.filter(x=>!x.silent&&Number.isFinite(x.currentLufs));
  const minLufs=measured.length?Math.min(...measured.map(x=>x.currentLufs)):null;
  const maxLufs=measured.length?Math.max(...measured.map(x=>x.currentLufs)):null;
  return {targetLufs,truePeak,measuredCount:measured.length,minLufs,maxLufs,skippedLocked,clips,changes};
}
