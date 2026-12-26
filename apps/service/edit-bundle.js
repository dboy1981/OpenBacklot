// 发布包：把一个正式导出的版本连同字幕、章节、说明和封面放进一个文件夹，并按所选规格核一遍。
// 只整理和核对，不上传、不联网，也不改时间线和导出记录。
import fs from 'node:fs';
import path from 'node:path';
import {ProjectError} from '../../packages/project/index.js';
import {frameAt} from '../../packages/media/tools.js';
import {deliveryChecks} from '../../packages/media/nano/delivery.js';
import {verifyMaster} from '../../packages/media/master-qc.js';
import {DELIVERY_PROFILES} from '../../packages/production/delivery-profiles.js';
import {outputPlan} from './edit-trace.js';
import {mappedCues,toSrt} from './edit-sound.js';

const need=(ok,message,code='INVALID')=>{if(!ok)throw new ProjectError(code,message)};
const round=n=>Math.round(n*1000)/1000;
const text=(x,max)=>typeof x==='string'&&x.length<=max;
const NAMES={video:'成片.mp4',srt:'字幕.srt',chapters:'章节.txt',description:'说明.txt',cover:'封面.png',info:'发布信息.json'};

export function chapterClock(seconds,long=false){
  const t=Math.floor(seconds),h=Math.floor(t/3600),m=Math.floor(t%3600/60),s=String(t%60).padStart(2,'0');
  return long?h+':'+String(m).padStart(2,'0')+':'+s:m+':'+s;
}

// 章节由调用方给，这里只排版和提醒。平台规则各家不同，提醒不拦交付。
export function chapterText(chapters,duration){
  need(Array.isArray(chapters)&&chapters.length<=50,'章节须为数组，最多 50 条');
  const rows=chapters.map((c,i)=>{
    need(c&&Number.isFinite(c.at)&&c.at>=0&&c.at<duration&&text(c.title,80)&&c.title.trim()&&!/[\r\n]/.test(c.title),
      '第 '+(i+1)+' 条章节无效：at 为成片秒数，title 为 1–80 字的单行文字');
    return {at:round(c.at),title:c.title.trim()};
  });
  need(rows.every((r,i)=>!i||r.at>rows[i-1].at),'章节须按时间从前到后排列');
  const long=duration>=3600,notes=[];
  if(rows.length){
    if(rows[0].at>0)notes.push('第一条章节不在 0 秒。YouTube 等平台要求从 0:00 开始，否则不显示章节');
    if(rows.length<3)notes.push('章节不足 3 条，部分平台不会显示');
    if(rows.some((r,i)=>(rows[i+1]?.at??duration)-r.at<10))notes.push('有章节短于 10 秒，部分平台不会显示');
  }
  return {rows,notes,lines:rows.map(r=>chapterClock(r.at,long)+' '+r.title)};
}

const folderName=(title,revision)=>(title.normalize('NFKC').replace(/[\\/:*?"<>|\u0000-\u001f]/g,' ').replace(/\s+/g,' ').replace(/^[.\s]+|[.\s]+$/g,'').slice(0,60)||'发布包')+'-V'+revision;

export async function buildBundle(p,s,spec,{file,root,cues}){
  const allowed=['op','id','title','description','tags','chapters','coverAt','profile','includeNarration','delivery'];
  need(Object.keys(spec).every(k=>allowed.includes(k)),'发布包只接受 id、title、description、tags、chapters、coverAt、profile、includeNarration、delivery');
  const target=spec.delivery;
  if(target!==undefined){
    const positive=n=>Number.isFinite(n)&&n>0;
    need(target&&typeof target==='object'&&!Array.isArray(target)&&
      Object.keys(target).every(k=>['width','height','fps','duration','maxSeconds','maxMB','lufs','maxTruePeakDb'].includes(k))&&
      [target.width,target.height].every(n=>Number.isSafeInteger(n)&&n>0)&&
      [target.fps,target.duration].every(positive)&&
      ['maxSeconds','maxMB'].every(k=>target[k]===undefined||positive(target[k]))&&
      ['lufs','maxTruePeakDb'].every(k=>target[k]===undefined||Number.isFinite(target[k])),
      'delivery 需要正整数 width、height 和正数 fps、duration，可选 maxSeconds、maxMB、lufs、maxTruePeakDb');
  }
  need(spec.includeNarration==null||typeof spec.includeNarration==='boolean','includeNarration 须为布尔值');
  const {title,description='',tags=[],chapters=[],profile='preview-internal'}=spec;
  need(text(title,100)&&title.trim()&&!/[\r\n]/.test(title),'请填写 1–100 字的单行标题');
  need(text(description,5000),'说明最多 5000 字');
  need(Array.isArray(tags)&&tags.length<=30&&tags.every(t=>text(t,40)&&t.trim()&&!/[\s#]/.test(t.trim())),'标签最多 30 个，每个 1–40 字，不含空格和 #');
  need(Object.hasOwn(DELIVERY_PROFILES,profile),'未知的交付规格。可用：'+Object.keys(DELIVERY_PROFILES).join('、'));
  const output=spec.id===undefined?s.outputs.findLast(o=>!o.variant&&o.mode==='final'&&o.revision===s.revision):s.outputs.find(o=>o.id===spec.id);
  need(output,spec.id===undefined?'当前时间线还没有正式导出的版本，请先用 render 加 mode=final 导出':'找不到这个导出版本','NOT_FOUND');
  need(output.mode==='final'&&!output.variant,'发布包只收正式导出的版本，试播和候选请先正式导出');
  const source=file(output.id);
  const duration=output.duration;
  const {rows,notes,lines}=chapterText(chapters,duration);
  const coverAt=spec.coverAt??round(Math.min(duration/3,Math.max(0,duration-.1)));
  need(Number.isFinite(coverAt)&&coverAt>=0&&coverAt<duration,'封面时间须在成片时长内');
  // 字幕按这一版自己的剪辑记录换算。记录或字幕素材已不在时不拿当前时间线顶替。
  const saved=outputPlan(s,output.id,true)?.plan;
  const captions=saved?.subtitle&&s.assets.some(a=>a.id===saved.subtitle)?mappedCues(saved,cues(saved.subtitle)):[];
  if(saved?.subtitle&&!captions.length)notes.push('这一版的字幕素材已移除或没有落在成片内，发布包里不含字幕文件');
  if(!saved)notes.push('缺少这一版的剪辑记录，发布包里不含字幕文件');
  const srt=captions.length?toSrt(captions):null;

  const voice=spec.includeNarration?saved?.narration:null;
  if(spec.includeNarration)need(voice?.enabled&&voice.volume>0&&output.narrationId===voice.assetId,'所选成片没有启用旁白，不能从其他修订取用');
  const name=folderName(title.trim(),output.revision)+(voice?'-含旁白素材':'');
  const dir=path.join(root,name);
  const stat=fs.lstatSync(dir,{throwIfNoEntry:false});
  need(!stat||stat.isDirectory()&&!stat.isSymbolicLink(),'发布包目录已被替换','CONFLICT');
  fs.mkdirSync(dir,{recursive:true});
  // 同名重做时只换掉自己写过的文件，用户放进来的其他文件不动。
  for(const n of Object.values(NAMES))fs.rmSync(path.join(dir,n),{force:true});
  const files=[];
  const write=(n,data)=>{fs.writeFileSync(path.join(dir,n),data,{flag:'wx'});files.push(n)};
  fs.copyFileSync(source,path.join(dir,NAMES.video),fs.constants.COPYFILE_EXCL);
  files.push(NAMES.video);
  if(srt)write(NAMES.srt,srt);
  if(voice){
    for(const [key,name] of [['assetId','旁白.wav'],['subtitleId','旁白.srt']]){
      const dest=path.join(dir,name);
      fs.rmSync(dest,{force:true});
      fs.copyFileSync(file(voice[key]),dest,fs.constants.COPYFILE_EXCL);
      files.push(name);
    }
    fs.rmSync(path.join(dir,'旁白.txt'),{force:true});
    write('旁白.txt',voice.cues.map(q=>q.text).join('\n')+'\n');
  }
  if(lines.length)write(NAMES.chapters,lines.join('\n')+'\n');
  const hashtags=tags.map(t=>'#'+t.trim());
  write(NAMES.description,[title.trim(),description.trim(),lines.join('\n'),hashtags.join(' ')].filter(Boolean).join('\n\n')+'\n');
  const receipt=await verifyMaster({videoFile:path.join(dir,NAMES.video),srtText:srt,profile,fileVersion:'V'+output.revision});
  // 封面按成片原尺寸取，不放大。
  await frameAt(source,coverAt,path.join(dir,NAMES.cover),{width:receipt.probe?.video?.width??1280});
  files.push(NAMES.cover);

  const failed=receipt.items.filter(i=>i.verdict==='fail'||i.verdict==='unknown')
    .map(({ruleId,label,severity,verdict,requirement,observed,repairHint})=>({ruleId,label,severity,verdict,requirement,observed,...(repairHint&&{repairHint})}));
  const check={profile:{id:receipt.profile.id,label:receipt.profile.label},verdict:receipt.verdict,summary:receipt.summary,
    ...(receipt.loudness&&{loudness:receipt.loudness}),failed};
  const video=receipt.probe?.video;
  // Custom targets are independent of the channel profile and its waivers.
  if(target)Object.assign(check,deliveryChecks(target,{
    video,duration:receipt.probe?.duration??receipt.file.duration,sizeBytes:receipt.file.size
  },{lufs:receipt.loudness?.integratedLufs,truePeakDb:receipt.loudness?.truePeakDbtp}));
  write(NAMES.info,JSON.stringify({title:title.trim(),description:description.trim(),tags:tags.map(t=>t.trim()),chapters:rows,
    source:{outputId:output.id,revision:output.revision,duration,...(video&&{width:video.width,height:video.height,fps:video.fps})},
    cover:{at:coverAt},subtitles:captions.length,check,notes,created:new Date().toISOString()},null,2)+'\n');
  return {dir:path.relative(p.root,dir),files,output:{id:output.id,revision:output.revision,duration,current:output.revision===s.revision},
    cover:{at:coverAt},subtitles:captions.length,chapters:rows.length,check,notes};
}
