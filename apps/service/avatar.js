// Presenter samples are private to the local workspace and scoped to one project.
// No executable, model path or remote service is selected by the request.
import fs from 'node:fs';
import path from 'node:path';
import { inspectEngine } from './local-engines.js';
import { avatarPython } from '../../packages/media/runtime/paths.js';
import { randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { episodeSlot, ProjectError } from '../../packages/project/index.js';
import { probe, run as ff, locate } from '../../packages/media/tools.js';
import { stamp } from '../../packages/media/compose.js';
import { original } from './oral-edit.js';

const need = (ok, message, code='INVALID') => { if (!ok) throw new ProjectError(code,message); };
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function requireEngine(){
  const python=avatarPython();
  if(!inspectEngine('avatar').present)throw new ProjectError('TOOL_MISSING','请在「Agent 与媒体工具」配置数字人环境。',{tool:'avatar'});
  const {ffmpeg,ffprobe}=locate();
  if(!ffmpeg||!ffprobe)throw new ProjectError('TOOL_MISSING','缺少 FFmpeg 或 ffprobe',{tool:!ffmpeg?'ffmpeg':'ffprobe'});
  return python;
}
const worker = fileURLToPath(new URL('../../packages/media/avatar.py',import.meta.url));
const usage = 'ZipVoice + Wav2Lip 本机合成。仅供个人、研究或学术用途，不可商用。';
const validKey = k => typeof k === 'string' && /^[a-z][a-z0-9_-]{0,30}$/.test(k) && k !== 'constructor';
const clean = (v,n) => typeof v === 'string' && v.trim().length > 0 && v.length <= n && !/[\x00-\x1F]/.test(v);
const save = (file,data) => {
  const tmp = file+'.'+randomUUID();
  fs.writeFileSync(tmp, JSON.stringify(data), {flag:'wx',mode:0o600});
  fs.renameSync(tmp,file);
};
function directory(base,name) {
  const dir = path.join(base,name);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir,{mode:0o700});
  need(fs.lstatSync(dir).isDirectory(),'数字人档案禁止链接','FORBIDDEN');
  return dir;
}
function local(dir,name) {
  const file = path.join(dir,name);
  const st = fs.lstatSync(file,{throwIfNoEntry:false});
  need(st?.isFile() && st.nlink===1,'数字人资料缺失或已被替换','NOT_FOUND');
  return file;
}
function profile(dir,id) {
  need(validKey(id),'主播编号请用小写英文开头的字母、数字、下划线或短横线');
  const folder = path.join(dir,id);
  need(fs.lstatSync(folder,{throwIfNoEntry:false})?.isDirectory(),'找不到该主播，请先建档','NOT_FOUND');
  const meta = JSON.parse(fs.readFileSync(local(folder,'profile.json')));
  need(meta.id===id && meta.consent===true,'该主播没有可用授权','FORBIDDEN');
  const video = local(folder,'video.mp4');
  return { meta, video, voice:local(folder,'voice.wav'), listener:meta.reaction ? local(folder,'listener.mp4') : video, transcript:meta.transcript };
}
function execute(config,cwd,signal,progress) {
  const python=requireEngine();
  return new Promise((resolve,reject)=>{
    const p = spawn(python,['-I','-B',worker],{cwd,signal,timeout:1800000,stdio:['pipe','pipe','pipe']});
    let err = '',done = false;
    p.stderr.on('data',b=>{err=(err+b).slice(-1500);});
    p.stdout.setEncoding('utf8');
    p.stdout.on('data',s=>{for(const line of s.trim().split('\n')){
      if(line==='OK') done=true;
      if(line.startsWith('合成第')) progress?.(line);
    }});
    p.once('error',reject);
    p.once('close',code=>code===0 && done ? resolve() : reject(new ProjectError('TOOL_FAILED',
      err.match(/ERROR (.+)/)?.[1] || '本机数字人引擎启动或合成失败，请检查模型和依赖')));
    p.stdin.on('error',()=>{});
    p.stdin.end(JSON.stringify(config));
  });
}
async function enroll(project,dir,s,signal) {
  need(s.consent===true && clean(s.authorization,300),'请先确认本人允许用本人的肖像和声音生成新台词，并记录授权范围','FORBIDDEN');
  need(validKey(s.id) && clean(s.name,40) && clean(s.transcript,300),'请提供主播编号、显示名和参考片段的准确台词');
  const dest=path.join(dir,s.id);
  need(!fs.existsSync(dest),'该编号已有档案，请换用新编号或先删除旧档案','CONFLICT');
  const tmp=fs.mkdtempSync(path.join(dir,'.creating-'));
  async function clip(src,listener) {
    const {real}=original(project,src?.path,'video');
    const start=src.start ?? 0, duration=src.duration ?? 6;
    need(Number.isFinite(start) && start>=0 && Number.isFinite(duration) && duration>=2 && duration<=20,'参考片段须为 2–20 秒');
    const info=await probe(real,{signal});
    need(info.video && (listener || info.audio) && start+duration<=info.duration+.05,'请检查片段起止时间，主片必须有声音和画面');
    const base=['-nostdin','-v','error','-ss',String(start),'-i',real,'-t',String(duration)];
    await ff('ffmpeg',[...base,'-an','-vf',"fps=25,scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
      '-pix_fmt','yuv420p','-c:v','libx264','-preset','veryfast',path.join(tmp,listener?'listener.mp4':'video.mp4')],{signal});
    if(!listener) await ff('ffmpeg',[...base,'-vn','-ac','1','-ar','24000',path.join(tmp,'voice.wav')],{signal});
  }
  try {
    await clip(s.source,false);
    if(s.listener) await clip(s.listener,true);
    const meta={id:s.id,name:s.name.trim(),consent:true,authorization:s.authorization,transcript:s.transcript.trim(),
      reaction:!!s.listener,createdAt:new Date().toISOString()};
    await execute({mode:'validate',video:'video.mp4',voice:'voice.wav',listener:s.listener?'listener.mp4':'video.mp4'},tmp,signal);
    save(path.join(tmp,'profile.json'),meta);
    signal.throwIfAborted();
    fs.renameSync(tmp,dest);
    return {id:s.id,name:meta.name,reaction:meta.reaction};
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
}
export function dialogue(s) {
  need(Array.isArray(s.cast) && s.cast.length>=1 && s.cast.length<=2 && s.cast.every(validKey) && new Set(s.cast).size===s.cast.length,'请选择一至两名不同主播，按左右排列');
  const lines = s.lines ?? (typeof s.script==='string' ? s.script.split(/\r?\n/).filter(x=>x.trim()).map(x=>{
    const m=x.match(/^\s*(问|答|提问|回答|Q|A)\s*[：:]\s*(.+)$/i);
    const side=m && /^(答|回答|A)$/i.test(m[1]) ? 1 : 0;
    need(m || s.cast.length===1,'双人稿每行须标注“问：”或“答：”');
    return {speaker:s.cast[side],text:m?m[2]:x};
  }) : null);
  need(Array.isArray(lines) && lines.length>=1 && lines.length<=60,'请提供 1–60 句台词');
  return lines.map(l=>{
    need(s.cast.includes(l?.speaker) && clean(l.text,80),'每句要指定已选主播，正文为 1–80 字');
    return {speaker:l.speaker,text:l.text.trim()};
  });
}
async function generate(project,dir,profiles,lines,episode,mode,actor,job) {
  const tmp=fs.mkdtempSync(path.join(dir,'.render-'));
  const {signal}=job.controller;
  try {
    await execute({mode:'render',profiles,lines,preview:mode==='preview'},tmp,signal,step=>{job.step=step;});
    job.step='混音与写入字幕';
    const cues=JSON.parse(fs.readFileSync(local(tmp,'cues.json')));
    const srt=cues.map(([a,b,t],i)=>[i+1,stamp(a/25)+' --> '+stamp(b/25),t,''].join('\n')).join('\n');
    const out=path.join(tmp,'show.mp4');
    await ff('ffmpeg',['-nostdin','-v','error','-i',local(tmp,'frames.mp4'),'-i',local(tmp,'voice.wav'),'-c:v','libx264',
      '-preset','veryfast','-crf','17','-pix_fmt','yuv420p','-c:a','aac','-ar','48000','-b:a','160k','-movflags','+faststart',out],{signal});
    const info=await probe(out,{signal});
    need(info.video && info.audio && Math.abs(info.video.duration-info.audio.duration)<.09 && Math.abs(info.duration-cues.at(-1)[1]/25)<.1,'合成音画时长校验未通过');
    signal.throwIfAborted();
    const record=await project.media.addMediaFile(episodeSlot(episode,mode),out,{signal,actor,kind:'video',ext:'mp4',mime:'video/mp4',source:'render',
      inputs:{mode,duration:info.duration,subtitles:true,subtitleMode:'burned',avatar:{engine:'zipvoice-wav2lip',cast:Object.keys(profiles),usage},manifestDigest:digest([job.jobId,lines])},
      sidecar:{ext:'srt',bytes:Buffer.from(srt)}});
    return {mediaId:record.id,file:path.join(project.root,record.file),mode,duration:info.duration};
  } finally {fs.rmSync(tmp,{recursive:true,force:true});}
}

export function createAvatarStudio({home,handle}) {
  const active=new Map();
  async function run(input,caller) {
    const s=input.avatar;
    need(caller?.kind==='host' && !caller.reviewOnly,'仅本机制作 Agent 可以使用数字人','FORBIDDEN');
    need(s && ['list','check','register','remove','plan','render','status','cancel'].includes(s.mode),'请指定 avatar.mode');
    const project=handle(input.projectId), id=project.manifest.projectId;
    const dir=directory(directory(home,'presenters'),digest(id));
    const job=active.get(id);
    const record=path.join(dir,'latest.json');
    const receipt=()=>active.get(id)?.view() ?? (fs.existsSync(record) ? JSON.parse(fs.readFileSync(local(dir,'latest.json'))) : {state:'idle',usage});
    if(s.mode==='list') return {usage,profiles:fs.readdirSync(dir,{withFileTypes:true}).filter(f=>f.isDirectory() && validKey(f.name)).map(f=>{
      const {id,name,createdAt,reaction}=profile(dir,f.name).meta;return {id,name,createdAt,reaction};
    })};
    if(s.mode==='check'){

      try {await execute({mode:'check'},dir);}
      catch(e){
        if(e.code==='TOOL_MISSING')throw e;
        throw new ProjectError('TOOL_FAILED','数字人引擎自检失败，请在「Agent 与媒体工具」验证或修复环境。',{tool:'avatar'});
      }
      return {state:'ready',usage,offline:true};
    }
    const wait=async current=>{
      const sec=Number.isFinite(input.wait)?Math.max(0,Math.min(12,input.wait)):3;
      let timer;
      try {await Promise.race([current.promise,new Promise(r=>{timer=setTimeout(r,sec*1000);})]);}
      finally {clearTimeout(timer);}
    };
    if(s.mode==='status' || s.mode==='cancel'){
      if(s.mode==='cancel'){
        need(job && s.jobId===job.jobId,'请核对当前任务编号','CONFLICT');
        job.controller.abort();
      }
      if(job) await wait(job);
      const r=receipt();
      if(!active.has(id) && r.state==='running')return {...r,state:'interrupted',step:'服务重启，请重新发起'};
      return r;
    }
    need(!job,'当前作品仍有数字人任务，请先查询 status','CONFLICT');
    if(s.mode==='remove'){
      const {meta}=profile(dir,s.id);
      need(s.confirmName===meta.name,'请核对并确认需删除的主播名');
      fs.rmSync(path.join(dir,s.id),{recursive:true});
      return {removed:s.id,usage};
    }
    const mode=input.mode??'preview',episode=input.episode;
    let profiles,lines;
    if(s.mode!=='register'){
      lines=dialogue(s);
      profiles=Object.fromEntries(s.cast.map(k=>{
        const {meta,...p}=profile(dir,k);
        need(s.cast.length===1 || meta.reaction,'双人合成需要两位主播各自的安静倾听镜头');
        return [k,p];
      }));
      if(s.mode==='plan') return {usage,lines,cast:s.cast,layout:s.cast.length===2?'split':'solo'};
      need(s.purpose==='personal' || s.purpose==='research','此引擎仅供个人或研究用途，请确认本次用途','FORBIDDEN');
      need(Number.isSafeInteger(episode) && episode>0 && ['preview','final'].includes(mode),'需指定集数与 preview 或 final');
    }
    if(s.mode==='render'||s.consent===true)requireEngine();
    const current={controller:new AbortController(),jobId:randomUUID(),step:s.mode==='register'?'检查个人样本':'加载本机模型'};
    current.view=()=>({jobId:current.jobId,step:current.step,state:'running',usage});
    active.set(id,current);
    current.promise=Promise.resolve().then(async()=>{
      save(record,current.view());
      const result=s.mode==='register'?{profile:await enroll(project,dir,s,current.controller.signal)}
        :{output:await generate(project,dir,profiles,lines,episode,mode,caller.actor,current)};
      save(record,{state:'ready',jobId:current.jobId,...result,usage});
    }).catch(e=>save(record,{state:current.controller.signal.aborted?'cancelled':'failed',jobId:current.jobId,
      error:{code:e.code||'TOOL_FAILED',message:e.message.slice(0,350)},usage})).finally(()=>active.delete(id));
    await wait(current);
    return receipt();
  }
  return {run,busy:id=>active.has(id),close:()=>{for(const job of active.values())job.controller.abort();}};
}
