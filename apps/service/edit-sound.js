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

/**
 * Pick representative speech and pause windows from subtitle cues for mix auditing.
 */
export function pickAuditWindows(cues = [], totalDuration = 0, spec = {}) {
  const dur = Math.max(0.2, ms(Number(totalDuration) || 0));
  const parseWin = (raw, label) => {
    if (raw == null) return null;
    requireValid(Array.isArray(raw) && raw.length === 2 && raw.every(Number.isFinite) &&
      raw[0] >= 0 && raw[1] > raw[0] + 0.05 && raw[1] <= dur + 0.1,
      `${label} 须为片长范围内的 [start, end] 秒数区间`);
    const start = ms(raw[0]);
    const end = ms(Math.min(dur, raw[1]));
    return { start, end, duration: ms(end - start) };
  };

  let speechWindow = parseWin(spec.speechWindow, 'speechWindow');
  let pauseWindow = parseWin(spec.pauseWindow, 'pauseWindow');

  const sorted = (cues ?? [])
    .filter(q => Number.isFinite(q?.start) && Number.isFinite(q?.end) && q.end > q.start)
    .map(q => ({ start: Math.max(0, q.start), end: Math.min(dur, q.end) }))
    .filter(q => q.end > q.start + 0.05)
    .sort((a, b) => a.start - b.start);

  if (!speechWindow) {
    const candidate = sorted.find(q => q.end - q.start >= 1.2 && q.end - q.start <= 4.0)
      ?? sorted.reduce((best, q) => (!best || (q.end - q.start) > (best.end - best.start) ? q : best), null);
    if (candidate) {
      const len = Math.min(3.0, candidate.end - candidate.start);
      speechWindow = { start: ms(candidate.start), end: ms(candidate.start + len), duration: ms(len) };
    } else {
      const start = ms(dur * 0.25);
      const end = ms(Math.min(dur, start + Math.min(2.5, dur * 0.4)));
      speechWindow = { start, end, duration: ms(end - start) };
    }
  }

  if (!pauseWindow && sorted.length) {
    let bestGap = null;
    for (let i = 1; i < sorted.length; i++) {
      const gStart = sorted[i - 1].end;
      const gEnd = sorted[i].start;
      const gLen = gEnd - gStart;
      if (gLen >= 0.35 && (!bestGap || gLen > bestGap.len)) {
        bestGap = { start: gStart, end: gEnd, len: gLen };
      }
    }
    if (!bestGap && sorted[0].start >= 0.35) {
      bestGap = { start: 0, end: sorted[0].start, len: sorted[0].start };
    }
    if (bestGap) {
      const margin = Math.min(0.04, bestGap.len * 0.12);
      const start = ms(bestGap.start + margin);
      const end = ms(Math.min(bestGap.end - margin, start + 2.0));
      if (end - start >= 0.15) pauseWindow = { start, end, duration: ms(end - start) };
    }
  }

  return { speechWindow, pauseWindow };
}

/**
 * Estimate speech vs BGM balance and safe volume recommendations for oral / narration cuts.
 */
export function computeBgmBalance({ speechLufs, musicSourceLufs, currentVolume = 0, ducking = 'auto' }) {
  if (!Number.isFinite(speechLufs) || !Number.isFinite(musicSourceLufs)) return null;
  const vol = Math.max(0, Number(currentVolume) || 0);
  const effectiveMusicLufs = vol > 0 ? db2(musicSourceLufs + 20 * Math.log10(vol)) : null;
  const speechToBgmDb = effectiveMusicLufs != null ? db2(speechLufs - effectiveMusicLufs) : null;
  // When speech ducking is active, BGM is attenuated ~6 dB during speech, so nominal BGM can sit ~5-9 dB below speech.
  // Without speech ducking, nominal BGM should sit ~11-15 dB below speech to avoid masking voice.
  const targetGapMin = ducking === 'speech' ? 5 : 11;
  const targetGapMax = ducking === 'speech' ? 10 : 16;
  const volForGap = gapDb => volRound(Math.min(1, Math.max(0.05, Math.pow(10, (speechLufs - gapDb - musicSourceLufs) / 20))));
  const minRec = volForGap(targetGapMax);
  const maxRec = volForGap(targetGapMin);
  const suggestedVolume = volForGap((targetGapMin + targetGapMax) / 2);

  let status = 'balanced';
  if (vol <= 0) status = 'muted';
  else if (speechToBgmDb < targetGapMin - 1.5) status = 'bgm_too_loud';
  else if (speechToBgmDb > targetGapMax + 1.0) status = 'bgm_too_quiet';

  return {
    speechLufs: db2(speechLufs),
    musicSourceLufs: db2(musicSourceLufs),
    currentVolume: volRound(vol),
    ducking,
    effectiveMusicLufs,
    speechToBgmDb,
    status,
    recommendedVolumeRange: [Math.min(minRec, maxRec), Math.max(minRec, maxRec)],
    suggestedVolume
  };
}

async function measureWindowVolume(file, start, duration, { signal } = {}) {
  const { stderr } = await run('ffmpeg', [
    '-hide_banner', '-nostats',
    '-ss', String(start), '-t', String(duration),
    '-i', file,
    '-map', '0:a:0', '-af', 'volumedetect', '-f', 'null', '-'
  ], { step: 'mix_audit', signal, timeoutMs: 30_000 });
  const pick = re => {
    const m = re.exec(stderr);
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isFinite(n) ? db2(n) : null;
  };
  return {
    meanDb: pick(/mean_volume:\s*(-?[\d.]+)\s*dB/),
    maxDb: pick(/max_volume:\s*(-?[\d.]+)\s*dB/)
  };
}

/**
 * Audit audio mix balance on either the current plan (source speech vs BGM LUFS)
 * or one/two rendered outputs (full LUFS, true peak, speech vs pause window levels, and deltas).
 */
export async function mixAuditReport(p, s, spec = {}, { fileOf, cues = [], totalDuration = 0, signal } = {}) {
  const hasId = spec.id !== undefined && spec.id !== null;
  const hasCompare = spec.compareId !== undefined && spec.compareId !== null;
  requireValid(!hasCompare || hasId, '对比双版混音时请同时提供 id 与 compareId');

  // Plan-level source balance (speech clips vs selected music)
  let planBalance = null;
  if (!hasId || spec.includePlanBalance) {
    const musicAsset = s.plan.music ? s.assets.find(a => a.id === s.plan.music && a.kind === 'audio') : null;
    const voiceClips = s.plan.clips.filter(c => {
      const a = s.assets.find(x => x.id === c.id);
      return a?.hasAudio && a.kind === 'video' && (c.volume ?? 1) > 0;
    });
    const speechCache = new Map();
    const weighted = [];
    for (const c of voiceClips) {
      if (!speechCache.has(c.id)) {
        const asset = s.assets.find(x => x.id === c.id);
        const src = fileOf(c.id);
        const { report } = await measureSource(p, asset, src, 'edit-loudness-v1', () => measureLoudness(src, { signal }));
        speechCache.set(c.id, report);
      }
      const m = speechCache.get(c.id);
      if (m && !m.silent && Number.isFinite(m.integratedLufs)) {
        const eff = m.integratedLufs + 20 * Math.log10(c.volume ?? 1);
        const dur = Math.max(0.1, (c.end - c.start) / (c.speed || 1));
        weighted.push({ eff, dur });
      }
    }
    const totalW = weighted.reduce((acc, x) => acc + x.dur, 0);
    const speechLufs = totalW > 0 ? weighted.reduce((acc, x) => acc + x.eff * x.dur, 0) / totalW : null;

    let musicSourceLufs = null;
    if (musicAsset) {
      const mSrc = fileOf(musicAsset.id);
      const { report } = await measureSource(p, musicAsset, mSrc, 'edit-loudness-v1', () => measureLoudness(mSrc, { signal }));
      if (report && !report.silent && Number.isFinite(report.integratedLufs)) {
        musicSourceLufs = report.integratedLufs;
      }
    }
    planBalance = {
      speechLufs: speechLufs != null ? db2(speechLufs) : null,
      musicId: musicAsset?.id ?? null,
      musicName: musicAsset?.name ?? null,
      musicSourceLufs: musicSourceLufs != null ? db2(musicSourceLufs) : null,
      volume: s.plan.volume ?? 0,
      ducking: s.plan.ducking ?? 'auto',
      balance: computeBgmBalance({
        speechLufs,
        musicSourceLufs,
        currentVolume: s.plan.volume ?? 0,
        ducking: s.plan.ducking ?? 'auto'
      })
    };
  }

  if (!hasId) {
    return { mode: 'plan', planBalance };
  }

  const measureItem = async (id, windows) => {
    requireValid(typeof id === 'string' && id.trim(), '音频诊断目标编号无效');
    const item = [...s.outputs, ...s.assets].find(x => x.id === id.trim());
    requireValid(item && ['output', 'video', 'audio'].includes(item.kind), `未找到可测音的导出或音视频素材：${id}`);
    const src = fileOf(item.id);
    const full = await measureLoudness(src, { signal, step: 'mix_audit' });
    const speech = windows.speechWindow
      ? await measureWindowVolume(src, windows.speechWindow.start, windows.speechWindow.duration, { signal })
      : null;
    const pause = windows.pauseWindow
      ? await measureWindowVolume(src, windows.pauseWindow.start, windows.pauseWindow.duration, { signal })
      : null;
    const clippingRisk = Number.isFinite(full.truePeakDbtp) && full.truePeakDbtp > -1.0;
    return {
      id: item.id,
      kind: item.kind,
      ...(item.revision != null && { revision: item.revision }),
      ...full,
      clippingRisk,
      ...(speech && { speech }),
      ...(pause && { pause })
    };
  };

  const targetItem = [...s.outputs, ...s.assets].find(x => x.id === String(spec.id).trim());
  const dur = targetItem?.duration ?? totalDuration;
  const windows = pickAuditWindows(cues, dur, spec);
  const primary = await measureItem(spec.id, windows);

  let compare = null;
  let delta = null;
  if (hasCompare) {
    requireValid(String(spec.compareId).trim() !== String(spec.id).trim(), '对比双版混音须提供两个不同的编号');
    compare = await measureItem(spec.compareId, windows);
    const diff = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? db2(b - a) : null);
    delta = {
      integratedLufs: diff(primary.integratedLufs, compare.integratedLufs),
      truePeakDbtp: diff(primary.truePeakDbtp, compare.truePeakDbtp),
      speechMeanDb: diff(primary.speech?.meanDb, compare.speech?.meanDb),
      speechMaxDb: diff(primary.speech?.maxDb, compare.speech?.maxDb),
      pauseMeanDb: diff(primary.pause?.meanDb, compare.pause?.meanDb),
      pauseMaxDb: diff(primary.pause?.maxDb, compare.pause?.maxDb)
    };
  }

  return {
    mode: hasCompare ? 'compare' : 'output',
    windows,
    primary,
    ...(compare && { compare, delta }),
    ...(planBalance && { planBalance })
  };
}
