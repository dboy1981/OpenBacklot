// Read-only local media operations shared by the edit bin and production ledger.
// File paths come only from the corresponding project's resolver.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ProjectError} from '../../packages/project/index.js';
import {measure,measureLoudness,probe,run} from '../../packages/media/tools.js';
import {pairedFrames} from '../../packages/media/paired-frames.js';

const need=(ok,message)=>{if(!ok)throw new ProjectError('INVALID',message)};
const ms=t=>Math.round(t*1000)/1000;
const qcKit='local-qc-1',pairKit='paired-frames-1';
const hash=data=>createHash('sha256').update(data).digest('hex');

async function source(item,signal){
  const {file,digest}=item;
  const stamp=()=>{
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!stat?.isFile())throw new ProjectError('CONFLICT','素材丢失或已替换');
    return [stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join('/');
  };
  const before=stamp(),h=createHash('sha256');
  for await(const data of fs.createReadStream(file,{signal}))h.update(data);
  const key=h.digest('hex');
  const verify=()=>{
    if((digest && key!==digest)||stamp()!==before)throw new ProjectError('CONFLICT','文件发生变化，请重新导入修改版');
  };
  verify();
  return {key,verify,file};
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
      const {file,key,verify}=await source(item,signal);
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

export async function localPair(project,left,right,resolve,{times,offsetSeconds=0}={},inline=false){
  need(typeof left==='string'&&typeof right==='string'&&left!==right,'请选择两份不同的视频');
  need(Number.isFinite(offsetSeconds)&&Math.abs(offsetSeconds)<=86400,'偏移量须为秒数');
  need(times===undefined||(Array.isArray(times)&&times.length>=1&&times.length<=6&&times.every(Number.isFinite)),'对照请提供 1–6 个时间点');
  const sources=[resolve(left),resolve(right)];
  need(sources.every(s=>['video','output'].includes(s.kind)),'对照仅支持视频和导出版本');
  const [a,b]=await Promise.all(sources.map(item=>source(item)));
  const key=hash(JSON.stringify([pairKit,a.key,b.key,offsetSeconds,times]));
  const relative='.openbacklot/cache/paired/'+key+'.png';
  const preview=path.join(project.root,relative);
  let pixels;
  let data=project.media.measurement(key,pairKit);
  if(data){
    const stat=fs.lstatSync(preview,{throwIfNoEntry:false});
    if(stat?.isFile()&&stat.size===data.size&&stat.size<=4*1024*1024)pixels=fs.readFileSync(preview);
    if(!pixels||hash(pixels)!==data.digest)data=null;
  }
  const cached=!!data;
  if(!data){
    const {png,...meta}=await pairedFrames(a.file,b.file,{times,offset:offsetSeconds});
    a.verify();b.verify();
    project.writeDerived(relative,png);
    pixels=png;
    data={meta,digest:hash(png),size:png.length};
    project.media.saveMeasurement(key,pairKit,data);
  }
  a.verify();b.verify();
  return {pair:{left,right,cached,...(inline?{image:'data:image/png;base64,'+pixels.toString('base64')}:{preview}),...data.meta}};
}

// Decode across the cut in one pass. Preserve gaps and the actual edited mix.
export async function localSeam(project,item,start,end){
  need(['video','output'].includes(item.kind)&&Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&
    end-start>=.04&&end-start<=12.000001,'请选择 0.04–12 秒的视频区间');
  const {file,key,verify}=await source(item);
  const info=await probe(file);
  need(info.video&&end<=info.video.duration+.05,'联看区间超出视频');
  const relative='.openbacklot/cache/seams/'+hash(JSON.stringify(['seam-1',key,start,end]))+'.mp4';
  const preview=path.join(project.root,relative);
  const {stdout}=await run('ffmpeg',['-v','error','-ss',String(start),'-i',file,'-t',String(end-start),
    '-map','0:v:0','-map','0:a:0?','-vf',"scale='min(960,iw)':'min(960,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=30",
    '-c:v','libx264','-preset','veryfast','-crf','19','-pix_fmt','yuv420p','-c:a','aac','-b:a','160k',
    '-movflags','frag_keyframe+empty_moov+default_base_moof','-bf','0','-f','mp4','-'],{timeoutMs:90000,step:'seam'});
  verify();
  need(stdout.length>0,'联看片段为空');
  project.writeDerived(relative,stdout);
  const out=await probe(preview);
  need(out.video&&out.duration>0,'无法读取联看片段');
  return {preview,start,end,duration:out.duration,hasAudio:!!out.audio};
}
