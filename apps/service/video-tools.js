// Read-only local media operations shared by the edit bin and production ledger.
// File paths come only from the corresponding project's resolver.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ProjectError} from '../../packages/project/index.js';
import {measure,measureLoudness,probe,run} from '../../packages/media/tools.js';
import {audioOffset} from '../../packages/media/audio-sync.js';
import {pairedFrames} from '../../packages/media/paired-frames.js';
import {findTakeJoin} from '../../packages/media/take-join.js';
import {previewBackdrop} from '../../packages/media/backdrop.js';

const need=(ok,message)=>{if(!ok)throw new ProjectError('INVALID',message)};
const ms=t=>Math.round(t*1000)/1000;
const qcKit='local-qc-1',pairKit='paired-frames-2',joinKit='take-join-1',backdropKit='backdrop-1';
const hash=data=>createHash('sha256').update(data).digest('hex');

export function sourceStamp(file){
  const stat=fs.lstatSync(file,{throwIfNoEntry:false,bigint:true});
  if(!stat?.isFile())throw new ProjectError('CONFLICT','素材丢失或已替换');
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join('/');
}

// A second analysis of the same imported file need not read a multi-GB
// source again. Only cache validated digests, never paths or decoded data.
const verified=new Map();
async function verifiedSource({file,digest},signal){
  signal?.throwIfAborted();
  const before=sourceStamp(file);
  let key=digest&&verified.get(before)===digest?digest:null;
  if(!key){
    const h=createHash('sha256');
    for await(const data of fs.createReadStream(file,{signal}))h.update(data);
    key=h.digest('hex');
  }
  const verify=()=>{
    if((digest && key!==digest)||sourceStamp(file)!==before)throw new ProjectError('CONFLICT','文件发生变化，请重新导入修改版');
  };
  verify();
  if(digest){
    verified.set(before,key);
    if(verified.size>128)verified.delete(verified.keys().next().value);
  }
  return {key,verify,file};
}

const active=new WeakMap();
// One decode per project, source and measurement. Never publish a result if
// the underlying file changed while FFmpeg was working.
export async function measureSource(p,a,file,kit,compute){
  const mark=sourceStamp(file);
  const cached=p.media.measurement(a.digest,kit);
  if(cached?.stamp===mark)return {report:cached.report,cached:true};
  if(!active.has(p))active.set(p,new Map());
  const jobs=active.get(p),key=[a.digest,mark,kit].join('/');
  if(jobs.has(key))return {report:await jobs.get(key),cached:true};
  const work=(async()=>{
    const src=await verifiedSource({...a,file});
    const report=await compute();
    src.verify();
    p.media.saveMeasurement(a.digest,kit,{stamp:mark,report});
    return report;
  })();
  jobs.set(key,work);
  try{return {report:await work,cached:false}}finally{jobs.delete(key)}
}

function summarize(report,loudness){
  const {video:v,audio:a,duration}=report;
  const intervals=[];
  for(const [kind,ranges] of [['black',v?.blackIntervals],['freeze',v?.freezeIntervals],['silence',a?.silences]]){
    for(const [from,until] of ranges??[]){
      const to=duration>0?Math.min(duration,until):until;
      if(Number.isFinite(from)&&Number.isFinite(to)&&ms(to)>ms(from))
        intervals.push({kind,from:ms(from),to:ms(to)});
    }
  }
  intervals.sort((x,y)=>x.from-y.from||x.to-y.to);
  return {duration,video:v?{width:v.width,height:v.height,fps:v.fps,codec:v.codec}:null,
    audio:a?{channels:a.channels,sampleRate:a.sampleRate,integratedLufs:loudness?.silent?null:loudness?.integratedLufs??null,
      truePeakDbtp:loudness?.truePeakDbtp??null,loudnessMeasured:!!loudness}:null,intervals};
}

// Decode long files in overlapping sections. Keep one second of context on
// each side of a boundary so short events spanning that boundary survive.
async function scan(project,file,key,verify,signal,progress){
  const info=await probe(file,{signal});
  const duration=info.duration,step=120;
  if(!(duration>step))return measure(file,{signal,metadata:info});
  const all={duration,video:info.video&&{...info.video,blackIntervals:[],freezeIntervals:[]},
    audio:info.audio&&{...info.audio,silences:[]}};
  for(let start=0;start<duration;start+=step){
    signal?.throwIfAborted();
    const end=Math.min(duration,start+step);
    const window={start:Math.max(0,start-1),end:Math.min(duration,end+1)};
    const kit=qcKit+'-window-'+start+'-'+end;
    let section=project.media.measurement(key,kit);
    progress?.({start,end,duration,cached:!!section});
    if(!section){
      const raw=await measure(file,{signal,window,metadata:info});
      section={blackIntervals:raw.video?.blackIntervals,freezeIntervals:raw.video?.freezeIntervals,silences:raw.audio?.silences};
      signal?.throwIfAborted();
      verify();
      project.media.saveMeasurement(key,kit,section);
    }
    for(const field of ['blackIntervals','freezeIntervals','silences']){
      const list=(field==='silences'?all.audio:all.video)?.[field];
      if(!list)continue;
      for(const [a,b] of section[field]??[]){
        const from=ms(Math.max(start,window.start+a)),to=ms(Math.min(end,window.start+b));
        if(to<=from)continue;
        const last=list.at(-1);
        if(last&&last[1]>=from)last[1]=Math.max(last[1],to);
        else list.push([from,to]);
      }
    }
  }
  return all;
}

export async function localQC(project,ids,resolve,{offset=0,count=8,signal,progress}={}){
  need(Array.isArray(ids)&&ids.length>0&&ids.length<=12&&ids.every(id=>typeof id==='string'&&id.length>0),'请选择 1–12 份视频或声音素材');
  need(Number.isSafeInteger(offset)&&offset>=0&&Number.isInteger(count)&&count>=1&&count<=40,'检测区间分页参数无效，count 为 1–40');
  const items=[];
  for(const id of new Set(ids)){
    try{
      const item=resolve(id);
      need(['audio','video','output'].includes(item.kind),'仅支持视频、声音或导出文件');
      const {file,key,verify}=await verifiedSource(item,signal);
      let report=project.media.measurement(key,qcKit);
      const cached=!!report;
      if(!report){
        const raw=item.measured?.()??await scan(project,file,key,verify,signal,progress);
        const loudness=raw.audio?await measureLoudness(file,{signal,timeoutMs:1800000}).catch(()=>null):null;
        signal?.throwIfAborted();
        report=summarize(raw,loudness);
        verify();
        if(!raw.audio||loudness)project.media.saveMeasurement(key,qcKit,report);
      }
      const {intervals,...summary}=report;
      const page=intervals.slice(offset,offset+count);
      items.push({id,cached,...summary,total:intervals.length,intervals:page,
        ...(offset+count<intervals.length&&{nextOffset:offset+count})});
    }catch(e){
      signal?.throwIfAborted();
      if(ids.length===1)throw e;
      items.push({id,error:{code:e.code??'FAILED',message:e instanceof ProjectError?e.message:'未完成检测，请单独核对该文件'}});
    }
  }
  return {qc:{items,failed:items.filter(x=>x.error).length,thresholds:{blackSeconds:.1,freezeSeconds:.5,silenceSeconds:.5,silenceDb:-50}}};
}

async function syncSources(project,a,b,at){
  const key=hash(JSON.stringify(['audio-sync-v1',a.key,b.key,Math.max(0,Math.floor(at-30))]));
  const saved=project.media.measurement(key,'audio-sync-v1');
  const result=saved??await audioOffset(a.file,b.file,{at});
  a.verify();b.verify();
  if(!saved)project.media.saveMeasurement(key,'audio-sync-v1',result);
  return {...result,cached:!!saved};
}

export async function syncClocks(project,left,right,at){
  const [a,b]=await Promise.all([left,right].map(item=>verifiedSource(item)));
  return syncSources(project,a,b,at);
}

export async function localPair(project,left,right,resolve,{times,offsetSeconds,sync=false,regions}={},inline=false){
  need(typeof sync==='boolean'&&!(sync&&offsetSeconds!==undefined),'按声音对齐时请省略手动偏移');
  if(offsetSeconds===undefined)offsetSeconds=0;
  need(typeof left==='string'&&typeof right==='string'&&left!==right,'请选择两份不同的视频');
  need(Number.isFinite(offsetSeconds)&&Math.abs(offsetSeconds)<=86400,'偏移量须为秒数');
  need(times===undefined||(Array.isArray(times)&&times.length>=1&&times.length<=6&&times.every(Number.isFinite)),'对照请提供 1–6 个时间点');
  const sources=[resolve(left),resolve(right)];
  need(sources.every(s=>['video','output'].includes(s.kind)),'对照仅支持视频和导出版本');
  const [a,b]=await Promise.all(sources.map(item=>verifiedSource(item)));
  let alignment;
  if(sync){
    need(times===undefined||times.every(t=>t>=0&&t<86400),'原声对齐时间点无效');
    const center=times?(Math.min(...times)+Math.max(...times))/2:0;
    alignment=await syncSources(project,a,b,center);
    if(alignment.state!=='matched')return {sync:alignment};
    offsetSeconds=alignment.offsetSeconds;
    const [from,to]=alignment.checked;
    if(times)need(times.every(t=>t>=from&&t<to),'时间点超出本次原声对齐区间，请分段核对或手动指定偏移');
    else{
      times=[.1,.5,.9].map(k=>ms(from+k*(to-from)));
    }
  }
  const key=hash(JSON.stringify([pairKit,a.key,b.key,offsetSeconds,times,regions??null]));
  const {cached,image,meta}=await cachedSheet(project,[a,b],key,pairKit,'paired',()=>pairedFrames(a.file,b.file,{times,offset:offsetSeconds,regions}),inline);
  return {...(alignment&&{sync:alignment}),pair:{left,right,cached,...image,...meta}};
}

// Best cuts between two overlapping takes. Read-only: nothing is joined here.
export async function localJoin(project,left,right,resolve,{offsetSeconds=0,window}={},inline=false){
  need(typeof left==='string'&&typeof right==='string'&&left!==right,'请选择两段不同的视频');
  need(Number.isFinite(offsetSeconds)&&Math.abs(offsetSeconds)<=86400,'偏移量须为秒数');
  const sources=[resolve(left),resolve(right)];
  need(sources.every(s=>['video','output'].includes(s.kind)),'找接缝仅支持视频和导出版本');
  const [a,b]=await Promise.all(sources.map(item=>verifiedSource(item)));
  const key=hash(JSON.stringify([joinKit,a.key,b.key,offsetSeconds,window??null]));
  const {cached,image,meta}=await cachedSheet(project,[a,b],key,joinKit,'joins',()=>findTakeJoin(a.file,b.file,{offset:offsetSeconds,window}),inline);
  return {left,right,cached,...image,...meta};
}

// One moment with the new backdrop beside the original. Read-only: the clip itself is not processed here.
export async function localBackdrop(project,subject,scene,{at,shadow,match}={},inline=false){
  const [a,b]=await Promise.all([verifiedSource(subject),verifiedSource(scene)]);
  const key=hash(JSON.stringify([backdropKit,a.key,b.key,at??null,shadow??null,match??null]));
  try{
    const {cached,image,meta}=await cachedSheet(project,[a,b],key,backdropKit,'backdrops',
      ()=>previewBackdrop(a.file,{file:b.file,still:scene.kind==='image'},{at,shadow,match}),inline);
    return {usable:true,...meta,cached,...image};
  }catch(error){
    if(error.details?.reason)return {usable:false,reason:error.message};
    throw error;
  }
}

// One comparison picture plus its readings, kept per exact pair of files and settings.
async function cachedSheet(project,sources,key,kit,dir,compute,inline){
  const verify=()=>sources.forEach(s=>s.verify());
  const relative='.openbacklot/cache/'+dir+'/'+key+'.png';
  const preview=path.join(project.root,relative);
  let pixels;
  let data=project.media.measurement(key,kit);
  if(data){
    const stat=fs.lstatSync(preview,{throwIfNoEntry:false});
    if(stat?.isFile()&&stat.size===data.size&&stat.size<=4*1024*1024)pixels=fs.readFileSync(preview);
    if(!pixels||hash(pixels)!==data.digest)data=null;
  }
  const cached=!!data;
  if(!data){
    const {png,...meta}=await compute();
    verify();
    project.writeDerived(relative,png);
    pixels=png;
    data={meta,digest:hash(png),size:png.length};
    project.media.saveMeasurement(key,kit,data);
  }
  verify();
  return {cached,image:inline?{image:'data:image/png;base64,'+pixels.toString('base64')}:{preview},meta:data.meta};
}

// Decode across the cut in one pass. Preserve gaps and the actual edited mix.
export async function localSeam(project,item,start,end,{maxSeconds=12,width}={}){
  need(['video','output'].includes(item.kind)&&Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&
    end-start>=.04&&end-start<=maxSeconds+.000001,`请选择 0.04–${maxSeconds} 秒的视频区间`);
  const span=end-start;
  const maxDim=width===undefined?(span>12?480:960):Number(width);
  need(Number.isInteger(maxDim)&&maxDim>=240&&maxDim<=960,'预览宽度 width 须为 240–960 的整数');
  const crf=maxDim<=480?'25':'19';
  const audioBitrate=maxDim<=480?'96k':'160k';
  const {file,key,verify}=await verifiedSource(item);
  const info=await probe(file);
  need(info.video&&end<=info.video.duration+.05,'联看区间超出视频');
  const relative='.openbacklot/cache/seams/'+hash(JSON.stringify(['seam-2',key,ms(start),ms(end),maxDim]))+'.mp4';
  const preview=path.join(project.root,relative);
  const cached=fs.lstatSync(preview,{throwIfNoEntry:false})?.isFile();
  if(!cached){
    const {stdout}=await run('ffmpeg',['-v','error','-ss',String(start),'-i',file,'-t',String(span),
      '-map','0:v:0','-map','0:a:0?','-vf',`scale='min(${maxDim},iw)':'min(${maxDim},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=30`,
      '-c:v','libx264','-preset','veryfast','-crf',crf,'-pix_fmt','yuv420p','-c:a','aac','-b:a',audioBitrate,
      '-movflags','frag_keyframe+empty_moov+default_base_moof','-bf','0','-f','mp4','-'],{timeoutMs:90000,step:'seam'});
    verify();
    need(stdout.length>0,'联看片段为空');
    project.writeDerived(relative,stdout);
  }else{
    verify();
  }
  const out=await probe(preview);
  need(out.video&&out.duration>0,'无法读取联看片段');
  return {preview,start:ms(start),end:ms(end),duration:out.duration,hasAudio:!!out.audio,cached:!!cached};
}

// Splice 1-6 ranges from a video/output into one lightweight audio+video audition clip
// so an agent can verify both sound and picture jump-cuts before committing edits.
export async function localSeamRanges(project,item,ranges,{maxSeconds=30,width}={}){
  need(['video','output'].includes(item.kind),'请选择视频素材或已导出版本');
  need(Array.isArray(ranges)&&ranges.length>=1&&ranges.length<=6,'ranges 须提供 1–6 个预览区间');
  let total=0;
  const clean=ranges.map(r=>{
    const s=Number(r?.start),e=Number(r?.end);
    need(Number.isFinite(s)&&Number.isFinite(e)&&s>=0&&e-s>=.04,'每段预览区间须至少 0.04 秒');
    total+=e-s;
    return {start:ms(s),end:ms(e)};
  });
  need(total>=.04&&total<=maxSeconds+.001,`预览拼接总时长须在 0.04–${maxSeconds} 秒之间`);
  const maxDim=width===undefined?(total>12?480:640):Number(width);
  need(Number.isInteger(maxDim)&&maxDim>=240&&maxDim<=960,'预览宽度 width 须为 240–960 的整数');
  const crf=maxDim<=480?'25':'21';
  const audioBitrate=maxDim<=480?'96k':'128k';
  const {file,key,verify}=await verifiedSource(item);
  const info=await probe(file);
  need(info.video,'目标文件缺少有效视频轨道');
  for(const r of clean)need(r.end<=info.video.duration+.05,'联看区间超出视频');
  const hasAudio=!!info.audio;
  const joins=[];
  let cursor=0;
  for(let i=0;i<clean.length-1;i++){
    cursor+=clean[i].end-clean[i].start;
    joins.push(ms(cursor));
  }
  const relative='.openbacklot/cache/seams/'+hash(JSON.stringify(['seam-ranges-1',key,clean,maxDim,hasAudio]))+'.mp4';
  const preview=path.join(project.root,relative);
  const cached=fs.lstatSync(preview,{throwIfNoEntry:false})?.isFile();
  if(!cached){
    const parts=[];
    const concatInputs=[];
    clean.forEach((r,i)=>{
      parts.push(`[0:v]trim=start=${r.start}:end=${r.end},setpts=PTS-STARTPTS[v${i}]`);
      concatInputs.push(`[v${i}]`);
      if(hasAudio){
        parts.push(`[0:a]atrim=start=${r.start}:end=${r.end},asetpts=PTS-STARTPTS[a${i}]`);
        concatInputs.push(`[a${i}]`);
      }
    });
    const concatOut=hasAudio?'[vc][ac]':'[vc]';
    parts.push(`${concatInputs.join('')}concat=n=${clean.length}:v=1:a=${hasAudio?1:0}${concatOut}`);
    parts.push(`[vc]scale='min(${maxDim},iw)':'min(${maxDim},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=30[vs]`);
    const args=['-v','error','-i',file,'-filter_complex',parts.join(';'),'-map','[vs]'];
    if(hasAudio)args.push('-map','[ac]');
    args.push('-c:v','libx264','-preset','veryfast','-crf',crf,'-pix_fmt','yuv420p');
    if(hasAudio)args.push('-c:a','aac','-b:a',audioBitrate);
    args.push('-movflags','frag_keyframe+empty_moov+default_base_moof','-bf','0','-f','mp4','-');
    const {stdout}=await run('ffmpeg',args,{timeoutMs:90000,step:'seam'});
    verify();
    need(stdout.length>0,'联看拼接片段为空');
    project.writeDerived(relative,stdout);
  }else{
    verify();
  }
  const out=await probe(preview);
  need(out.video&&out.duration>0,'无法读取联看拼接片段');
  return {preview,ranges:clean,joins,duration:out.duration,hasAudio:!!out.audio,cached:!!cached};
}
