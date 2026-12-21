// 参考片入口：只学它的剪法。登记的是带时间码的观察结果，影片本身不进素材库，
// 抽出来给 Agent 看的画面也只放在缓存里。入库的地方按指纹拒收（见 packages/project/media.js）。
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {ProjectError} from '../../packages/project/index.js';
import {detectMedia} from '../../packages/production/media-format.js';
import {probe,run,measure,frameAt} from '../../packages/media/tools.js';
import {allowedRoots} from './media.js';

const need=(ok,msg,code='INVALID')=>{if(!ok)throw new ProjectError(code,msg)};
const round=n=>Math.round(n*1000)/1000;
const micro=n=>Math.round(n*1e6)/1e6;
const median=list=>{const s=[...list].sort((a,b)=>a-b);return s.length?s[Math.floor((s.length-1)/2)]:null};
const span=(start,end)=>({start:micro(start),end:micro(end),seconds:micro(end-start)});

const AUDIBLE=-50;   // 低于这个电平当作静音
const HIT_RISE=12;   // 比前半秒高出这么多分贝，算一次明显的声音出现
export const MAX_REFERENCE_SECONDS=600;
const NOTE_KINDS=['sound','reaction','reveal','cut','hold','intent','other'];
// 机器量不出来、要靠 Agent 看片听片判断的事。
export const FOR_AGENT=['第一次人物反应在哪一秒','第一次揭示关键信息在哪一秒','每处声音是什么','这样安排的用意'];

/** 每 0.1 秒一个电平读数，给声音出现的先后找依据。 */
export async function soundLevels(file,{signal}={}){
  const {stdout}=await run('ffmpeg',['-hide_banner','-nostats','-i',file,'-map','0:a:0','-af',
    'aresample=8000,asetnsamples=n=800:p=0,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-',
    '-f','null','-'],{step:'reference_sound',signal});
  const levels=[];
  let t=null;
  for(const line of stdout.toString('utf8').split('\n')){
    const at=/pts_time:([\d.]+)/.exec(line);
    if(at){t=Number(at[1]);continue}
    const level=/RMS_level=(-?[\d.]+|-inf)/.exec(line);
    if(level&&t!=null){levels.push({t,db:level[1]==='-inf'?-120:Number(level[1])});t=null}
  }
  return levels;
}

// Both Studio and adaptation use the same timing evidence. Sound levels already
// include silence, so avoid a second audio pass for QC-only volume statistics.
export async function analyzeReferenceMedia(file,info,{signal}={}){
  const kind=info.video?'video':'audio';
  const video=info.video?(await measure(file,{signal,metadata:{...info,audio:null},step:'reference_measure',reference:true})).video:null;
  const audio=info.audio?{levels:await soundLevels(file,{signal})}:null;
  return summarizeReference({kind,duration:info.duration,video,audio});
}

/**
 * 把本机测量结果整理成观察：切点和间隔、停留、声音出现和安静的位置、声音与切点的先后。
 * 只陈述量得到的事；看不到的写进 notSeen，要人判断的留给 FOR_AGENT。
 */
export function summarizeReference({kind,duration,video=null,audio=null}){
  const out={kind,duration:micro(duration??0),seen:{picture:kind!=='audio'&&!!video,sound:false},notSeen:[]};
  if(kind==='image'){
    out.notSeen.push('只有一张图：看不到剪辑节奏、动作先后和声音');
    return out;
  }
  const total=out.duration;
  let cuts=[];
  if(video){
    for(const t of [...(video.sceneChanges??[])].sort((a,b)=>a-b))
      if(t>.2&&t<total-.1&&(!cuts.length||micro(t-cuts.at(-1))>=.2))cuts.push(micro(t));
    if(video.sceneCandidates){
      out.cutTiming='pts-us';
      const candidates=[];
      let j=0;
      for(const t of video.sceneCandidates){
        if(t<=.2||t>=total-.1||t-(candidates.at(-1)??0)<.2)continue;
        while(j<cuts.length&&cuts[j]<t-.2)j++;
        if(j<cuts.length&&cuts[j]<=t+.2)continue;
        candidates.push(t);
        if(candidates.length===12)break;
      }
      if(candidates.length)out.cutCandidates=candidates;
    }
    const edges=[0,...cuts,total],shots=edges.slice(0,-1).map((from,i)=>span(from,edges[i+1]));
    const lengths=shots.map(s=>s.seconds),mid=median(lengths);
    const by=pick=>shots.reduce((best,s)=>pick(s,best)?s:best);
    const head=Math.min(10,total);
    out.cuts=cuts.slice(0,60);
    if(cuts.length>60)out.cutsTotal=cuts.length;
    out.rhythm={shots:shots.length,median:mid,firstCut:cuts[0]??null,
      shortest:by((s,b)=>s.seconds<b.seconds),longest:by((s,b)=>s.seconds>b.seconds),
      opening:{seconds:round(head),cuts:cuts.filter(t=>t<=head).length}};
    if(!cuts.length)out.notSeen.push('没有检测到硬切：可能是一镜到底，也可能用了叠化，叠化量不出来');
    const holds=[
      ...(video.freezeIntervals??[]).filter(r=>r[1]-r[0]>=.5).map(r=>({...span(r[0],Math.min(r[1],total)),kind:'still'})),
      ...(video.blackIntervals??[]).filter(r=>r[1]-r[0]>=.3).map(r=>({...span(r[0],Math.min(r[1],total)),kind:'black'})),
      ...(shots.length>1&&out.rhythm.longest.seconds>=2&&out.rhythm.longest.seconds>=2*mid?[{...out.rhythm.longest,kind:'long_shot'}]:[])];
    out.holds=holds.sort((a,b)=>b.seconds-a.seconds).slice(0,5).sort((a,b)=>a.start-b.start);
  }else if(kind==='audio')out.notSeen.push('只有声音，没有画面：看不到切点和画面内容');

  const levels=audio?.levels??[];
  if(!audio)out.notSeen.push('没有音轨：声音出现的先后无法判断');
  else if(!levels.some(l=>l.db>=AUDIBLE))out.notSeen.push('音轨全程静音：声音出现的先后无法判断');
  else{
    out.seen.sound=true;
    const hits=[],quiet=[];
    let from=null;
    for(const [i,l] of levels.entries()){
      if(l.db<AUDIBLE){from??=l.t}
      else{
        if(from!=null&&l.t-from>=.5)quiet.push(span(from,l.t));
        from=null;
        const before=levels.slice(Math.max(0,i-5),i).map(x=>x.db);
        if(before.length&&l.db-Math.max(...before)>=HIT_RISE&&(!hits.length||l.t-hits.at(-1).at>=.5))
          hits.push({at:round(l.t),rise:Math.round(l.db-median(before))});
      }
    }
    if(from!=null&&total-from>=.5)quiet.push(span(from,total));
    out.sound={firstSound:round(levels.find(l=>l.db>=AUDIBLE).t),hits:hits.slice(0,8),quiet:quiet.slice(0,8)};
    // 声音和切点谁先谁后：gap 为正表示先听到声音、过了这么久才切。
    if(cuts.length)out.sound.againstCuts=hits.slice(0,4).map(h=>{
      const cut=cuts.reduce((best,t)=>Math.abs(t-h.at)<Math.abs(best-h.at)?t:best);
      return {sound:h.at,cut,gap:micro(cut-h.at)};
    });
  }
  const order=[
    ...cuts.map(at=>({at,what:'cut'})),
    ...(out.sound?.hits??[]).map(h=>({at:h.at,what:'sound'})),
    ...(out.sound?.quiet??[]).map(q=>({at:q.start,what:'quiet',seconds:q.seconds})),
    ...(out.holds??[]).filter(h=>h.kind!=='long_shot').map(h=>({at:h.start,what:h.kind,seconds:h.seconds}))];
  if(order.length)out.order=order.sort((a,b)=>a.at-b.at).slice(0,40);
  return out;
}

/** 给 Agent 看哪几处：开场、头几个切点之后、声音出现时、最长的一镜。最多八张。 */
export function frameTimes(summary){
  if(summary.kind!=='video'||!summary.seen.picture)return [];
  const total=summary.duration,picks=[];
  const add=(time,why)=>{
    const t=micro(Math.min(Math.max(0,time),Math.max(0,total-.08)));
    if(picks.length<8&&!picks.some(p=>Math.abs(p.time-t)<.3))picks.push({time:t,why});
  };
  add(Math.min(.2,total/2),'开场');
  for(const h of (summary.sound?.hits??[]).slice(0,2))add(h.at+.1,'声音出现时');
  for(const [i,t] of (summary.cuts??[]).slice(0,4).entries())add(t+.2,`第 ${i+1} 个切点之后`);
  const long=summary.rhythm?.longest;
  if(long&&summary.rhythm.shots>1)add((long.start+long.end)/2,'最长的一镜');
  // Leave the original picks intact. Add a pair only when both fit.
  if(picks.length<=6&&summary.cutCandidates?.length){
    const t=summary.cutCandidates[0];
    for(const [time,why] of [[micro(t-.08),'疑似跳切前'],[t,'疑似跳切处']]){
      const present=picks.find(p=>p.time===time);
      if(present)present.why+=' · '+why;
      else picks.push({time,why});
    }
  }
  return picks.sort((a,b)=>a.time-b.time);
}

const sha256=async file=>{
  const hash=createHash('sha256');
  await pipeline(fs.createReadStream(file),async function(chunks){for await(const c of chunks)hash.update(c)});
  return hash.digest('hex');
};
const cacheDir=(p,id)=>path.join(p.root,'.openbacklot','cache','reference',id);

async function sampleFrames(p,id,file,summary,signal){
  const dir=cacheDir(p,id),frames=[];
  for(const {time,why} of frameTimes(summary)){
    const us=Math.round(time*1e6);
    const key=us%1000?'us-'+us:String(us/1000).padStart(7,'0');
    const name='f-'+key+'.jpg',output=path.join(dir,name);
    await frameAt(file,time,output,{width:360,timestamp:true,signal,step:'reference_frames'});
    frames.push({time,why,file:name,digest:createHash('sha256').update(fs.readFileSync(output)).digest('hex')});
  }
  return frames;
}

function localFile(p,src,caller){
  need(typeof src==='string'&&src.trim(),'请给出参考片的本机路径');
  need(!/^[a-z][a-z0-9+.-]*:\/\//i.test(src.trim()),
    '参考片要先下载到本机再分析。OB 不会自己联网取片；只有分享页、封面或文案时，看不到剪辑节奏、画面和声音。');
  need(caller?.kind==='host'&&path.isAbsolute(src),'请由本机 Agent 提供参考片的绝对路径','FORBIDDEN');
  let real;
  try{real=fs.realpathSync(src)}catch{need(false,'找不到这个文件：'+path.basename(src),'NOT_FOUND')}
  need(allowedRoots(p).some(root=>real.startsWith(root+path.sep))&&fs.statSync(real).isFile(),'文件不在可读取的目录内','FORBIDDEN');
  return real;
}

function notesFrom(list,duration){
  need(Array.isArray(list)&&list.length<=20,'观察记录应为数组，最多 20 条');
  return list.map((n,i)=>{
    need(n&&typeof n==='object'&&typeof n.note==='string'&&n.note.trim()&&n.note.length<=200,`第 ${i+1} 条观察要写一句话，200 字以内`);
    need(Number.isFinite(n.at)&&n.at>=0&&n.at<=duration+.05,`第 ${i+1} 条观察的时间不在参考片范围内`);
    need(n.kind==null||NOTE_KINDS.includes(n.kind),`第 ${i+1} 条观察的类别无效，可用：${NOTE_KINDS.join('、')}`);
    return {at:micro(n.at),kind:n.kind??'other',note:n.note.trim()};
  }).sort((a,b)=>a.at-b.at);
}

function receipt(p,film,extra={}){
  const dir=cacheDir(p,film.id);
  const frames=film.frames.filter(f=>fs.existsSync(path.join(dir,f.file))).map(f=>({time:f.time,why:f.why,path:path.join(dir,f.file)}));
  const {notes=[],...observed}=film.record;
  return {id:film.id,name:film.name,analysisOnly:true,...extra,...observed,
    ...(frames.length&&{frames}),forAgent:FOR_AGENT,...(notes.length&&{notes})};
}

/**
 * cutPlan={op:"reference"}                      列出登记过的参考片
 * cutPlan={op:"reference",path}                 分析本机文件并登记；同一文件再次调用直接读回
 * cutPlan={op:"reference",id}                   读回已存的观察，原文件不在、断网时也能用
 * cutPlan={op:"reference",id,observations:[…]}  记下 Agent 看片后的判断，整份替换
 * cutPlan={op:"reference",id,release:true}      取消登记，之后才能当普通素材导入
 */
export async function referenceOperation(p,spec,caller,{signal}={}){
  const store=p.media;
  if(spec.path==null&&spec.id==null)
    return {references:store.referenceFilms().map(f=>({id:f.id,name:f.name,kind:f.kind,duration:f.record.duration,notes:f.record.notes?.length??0}))};
  let film=null,cached=true;
  if(spec.path!=null){
    const file=localFile(p,spec.path,caller),digest=await sha256(file);
    film=store.referenceFilm(digest);
    const lost=film&&film.frames.some(f=>!f.file.endsWith('.gone')&&!fs.existsSync(path.join(cacheDir(p,film.id),f.file)));
    if(!film||spec.refresh===true||lost){
      const size=fs.statSync(file).size,head=Buffer.alloc(Math.min(size,4096)),fd=fs.openSync(file,'r');
      try{fs.readSync(fd,head,0,head.length,0)}finally{fs.closeSync(fd)}
      const type=detectMedia(head)??(size<=64*1024**2?detectMedia(fs.readFileSync(file)):null);
      need(type,'无法识别这个文件，参考片请用常见的视频、音频或图片格式');
      const info=await probe(file,{signal});
      const kind=type.kind==='image'?'image':info.video?'video':'audio';
      need(kind==='image'||info.video||info.audio,'读不到画面，也读不到声音');
      // 整片测量要解码全片，长片会让这次调用等很久。
      need(kind==='image'||(info.duration>0&&info.duration<=MAX_REFERENCE_SECONDS),`参考片须有有效时长，最长 ${MAX_REFERENCE_SECONDS/60} 分钟，请截取要学的那一段再分析`);
      const summary=kind==='image'?summarizeReference({kind,duration:0}):await analyzeReferenceMedia(file,info,{signal});
      const frames=await sampleFrames(p,digest.slice(0,16),file,summary,signal);
      // 以前抽过的画面仍然属于参考片，指纹继续保留。
      const known=new Set(frames.map(f=>f.digest));
      film=store.saveReferenceFilm({digest,name:path.basename(file).slice(0,200),kind,actor:caller?.actor??null,
        record:{...summary,...(film?.record.notes&&{notes:film.record.notes})},
        frames:[...frames,...(film?.frames??[]).filter(f=>!known.has(f.digest)).map(f=>({...f,file:f.file.endsWith('.gone')?f.file:f.file+'.gone'}))]});
      cached=false;
    }
  }else{
    film=store.referenceFilm(String(spec.id));
    need(film,'没有登记过这条参考片','NOT_FOUND');
  }
  if(spec.release===true){
    need(spec.observations===undefined,'取消登记时不要同时写观察');
    fs.rmSync(cacheDir(p,film.id),{recursive:true,force:true});
    store.releaseReferenceFilm(film.digest);
    return {reference:{id:film.id,name:film.name,released:true}};
  }
  if(spec.observations!==undefined){
    film=store.saveReferenceFilm({...film,record:{...film.record,notes:notesFrom(spec.observations,film.record.duration)}});
  }
  return {reference:receipt(p,film,{cached})};
}
