// Author starts a local screening. During playback only a neutral question and
// opaque A/B URLs leave the service. A vote never changes approval or advice.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { CRAFT_KNOWLEDGE, deliverable } from '../../packages/production/craft-knowledge.js';
import { ProjectError } from '../../packages/project/index.js';
import { run } from '../../packages/media/tools.js';
import { filmSlot, viewingCopy } from './viewer-cut.js';

const questions = {
  K01:'你在什么时候看懂了真相？当时看到了什么？',
  K02:'这段话说完时，谁的反应让你印象最深？',
  K03:'你听到了哪些声音？它们让你想到了什么？',
  K04:'你觉得人物为什么改变主意？',
  K05:'开头发生了什么？它与上一集有什么关系？',
  K06:'本集结束时，人物的处境有了什么变化？',
  K07:'你从这句对白里听出了什么？',
  K08:'说话的人是怎么知道这件事的？',
  K09:'你听清了哪些信息？哪些地方需要重听？',
  K10:'你注意到人物的外观有什么变化？',
  K11:'物品最初和最后分别在谁手里？',
  K12:'两人站在哪里？各自在看谁？',
  K13:'你先看到谁的反应？其他人在做什么？',
  K14:'按先后顺序说说这个动作是怎么发生的。',
  K15:'你觉得人物想做什么？为什么？',
  K16:'从人物的动作里，你读出了什么意思？',
  K17:'你觉得光从哪里来？时间和地点有变化吗？',
  K18:'你什么时候看清了关键细节？具体看到了什么？',
  K19:'这个镜头里依次发生了哪些事？',
  K20:'你怎样辨认角色？哪些细节给你留下了印象？',
  K21:'你看到这个动作发生了几次？过程是什么？',
  K22:'你在什么时候意识到换了地点？依据是什么？',
  K23:'你听到周围环境发生了什么变化？',
  K24:'前后两幅画面之间，发生了什么事？',
  K25:'你什么时候知道答案的？是从哪里知道的？',
  K26:'两版有哪些具体差异？请指出对应的时刻。',
  K27:'你看到了哪些动作？它们的结果是什么？'
};
const check = (ok,message) => { if (!ok) throw new ProjectError('INVALID',message); };
const note = (value,limit) => typeof value==='string' && value.trim() && value.length<=limit;
const ttl = 30*60*1000;

// A subtitle-only revision may have the exact same MP4 as the original.
// Snapshot the registered sidecar without following links. Never let ffmpeg
// autodetect another format or load arbitrary paths from a subtitle file.
function subtitleSnapshot(project,media) {
  if (media.inputs?.subtitleMode!=='srt_only' || !media.inputs.subtitles) return null;
  const video=project.media.mediaPath(media.id);
  const file=video.replace(/\.[^.]+$/,'.srt');
  const read=()=>{
    const st=fs.lstatSync(file,{throwIfNoEntry:false});
    check(file!==video && st?.isFile() && st.size>0 && st.size<=8*1024*1024,'外挂字幕缺失、无效或过大，请重新导出');
    const fd=fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const current=fs.fstatSync(fd);
      check(current.isFile() && current.ino===st.ino && current.dev===st.dev && current.size===st.size,'字幕已变化，请重新试片');
      return fs.readFileSync(fd);
    } finally { fs.closeSync(fd); }
  };
  const bytes=read();
  const hash=b=>createHash('sha256').update(b).digest('hex');
  const digest=hash(bytes);
  return {bytes,digest,verify(){
    if (hash(read())!==digest) throw new ProjectError('CONFLICT','字幕已变化，请重新试片');
  }};
}

export function trialCatalog(project) {
  const pd=project.policy('planDefaults') ?? {};
  return CRAFT_KNOWLEDGE.filter(e=>deliverable(e) && questions[e.id] && !pd.craftPaused?.includes(e.id))
    .map(({id,title,rev})=>({id,title,rev,question:questions[id]}));
}

// One count per submitted screening, not unique viewers or retention data.
// Keep revisions separate. A vote against the change is not a false positive.
export function trialReport(project,episode) {
  check(Number.isSafeInteger(episode) && episode>0,'请指定试片集数');
  const groups=new Map();
  let rehearsals=0;
  for (const r of project.media.craftTrials.list(episode)) {
    if (r.sample!=='audience') { rehearsals++; continue; }
    const key=r.craftId+'@'+r.rev;
    if (!groups.has(key)) groups.set(key,{craftId:r.craftId,rev:r.rev,title:r.title,
      submitted:0,original:0,variant:0,tie:0,unsure:0,misfires:0,assessed:0});
    const g=groups.get(key);
    g.submitted++;
    g[r.outcome]++;
    if (r.assessment!=='pending') g.assessed++;
    if (r.assessment==='misfire') g.misfires++;
  }
  return {episode,rehearsals,groups:[...groups.values()],unit:'self_reported_screenings'};
}

export function createCraftTrials(handle,now) {
  const sessions=new Map();
  function discard(id) {
    const s=sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    clearTimeout(s.timer);
    try { fs.rmSync(s.dir,{recursive:true,force:true,maxRetries:2}); } catch { /* OS may still hold a playing video. */ }
  }
  function session(projectId,episode,id) {
    const s=sessions.get(id);
    if (!s || s.projectId!==projectId || s.episode!==episode || !s.ready || now()>=s.expires)
      throw new ProjectError('NOT_FOUND','试片不存在或已结束，请重新开始');
    return s;
  }
  async function start(project,episode,input) {
    const entry=trialCatalog(project).find(e=>e.id===input.craftId && e.rev===input.rev);
    check(entry && note(input.change,240),'请选择当前可用的建议，并写明本次唯一改动');
    check(input.cost==null || note(input.cost,100),'请用 100 字以内记录成本和单位，未知可留空');
    const pair=[input.original,input.variant].map(id=>{
      check(typeof id==='string' && id,'请选择原版和试验版');
      const media=project.media.getMedia(id);
      const slot=filmSlot(media,episode);
      return {media,mode:slot.use,sidecar:subtitleSnapshot(project,media)};
    });
    check(pair[0].media.digest!==pair[1].media.digest || pair[0].sidecar?.digest!==pair[1].sidecar?.digest,'需要同一集的两份不同影片');
    check(sessions.size<6,'同时打开的试片过多，请先关闭其他试片');
    if (randomInt(2)) pair.reverse();
    const id=randomUUID(), projectId=project.manifest.projectId;
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ob-trial-'));
    const s={dir,projectId,episode,entry,change:input.change.trim(),cost:input.cost?.trim() || null,pair,files:new Map()};
    sessions.set(id,s);
    try {
      const items=[];
      for (const [i,row] of pair.entries()) {
        const label=i?'B':'A';
        const {file,info,guard}=await viewingCopy(project,row.media,dir,label);
        row.guard=guard;
        s.files.set(label+'.mp4',{path:file,mime:'video/mp4'});
        const captions=Boolean(row.sidecar) || info.subtitles.length>0;
        if (captions) {
          const vtt=path.join(dir,label+'.vtt');
          const source=row.sidecar ? path.join(dir,label+'.srt') : file;
          if (row.sidecar) {
            fs.writeFileSync(source,row.sidecar.bytes,{flag:'wx'});
            delete row.sidecar.bytes;
          }
          await run('ffmpeg',['-nostdin','-v','error',...(row.sidecar?['-f','srt']:[]),'-i',source,
            '-map','0:s:0','-map_metadata','-1','-c:s','webvtt',vtt]);
          check(fs.readFileSync(vtt,'utf8').includes('-->'),'没有可播放的字幕');
          s.files.set(label+'.vtt',{path:vtt,mime:'text/vtt; charset=utf-8'});
        }
        items.push({label,captions});
      }
      check(sessions.has(id),'看片已结束');
      s.ready=true;
      s.expires=now()+ttl;
      s.timer=setTimeout(()=>discard(id),ttl);
      s.timer.unref();
      s.variant=pair[0].media.id===input.variant?'A':'B';
      return {id,items,question:entry.question,expiresAt:new Date(s.expires).toISOString()};
    } catch (error) {
      discard(id);
      if (error.code==='CONFLICT') throw error;
      throw new ProjectError('FAILED','无法准备匿名试片，请检查片源、字幕轨和可用空间');
    }
  }
  function submit(project,episode,input) {
    const {id,sample,choice}=input;
    check(typeof id==='string' && ['audience','rehearsal'].includes(sample) && ['A','B','tie','unsure'].includes(choice) &&
      note(input.quote,600) && (sample!=='audience' || input.full===true),'请填写观众原话和判断，正式反馈需确认看完两版');
    const vote={choice,quote:input.quote.trim(),sample};
    const store=project.media.craftTrials;
    const saved=store.get(episode,id);
    if (saved) {
      if (Object.keys(vote).every(k=>vote[k]===saved[k])) return saved;
      throw new ProjectError('CONFLICT','本轮已揭晓，不能改投');
    }
    const s=session(project.manifest.projectId,episode,id);
    const versions=s.pair.map(({media,mode,guard,sidecar},i)=>{
      guard();
      sidecar?.verify();
      const current=project.media.getMedia(media.id);
      if (current.digest!==media.digest) throw new ProjectError('CONFLICT','片源已变化，请重新试片');
      return {label:i?'B':'A',mediaId:media.id,mode,number:media.number,...(sidecar && {subtitleDigest:sidecar.digest}),storyboardRevision:media.inputs?.storyboardRevision ?? null};
    });
    const record={id,episode,created:new Date(now()).toISOString(),craftId:s.entry.id,rev:s.entry.rev,title:s.entry.title,
      question:s.entry.question,change:s.change,cost:s.cost,versions,variant:s.variant,...vote,
      outcome:['tie','unsure'].includes(choice)?choice:choice===s.variant?'variant':'original',assessment:'pending',revision:1};
    store.insert(record);
    discard(id);
    return record;
  }
  return {
    async request({projectId,episode,action,input={},file}) {
      check(Number.isSafeInteger(episode) && episode>0,'请指定试片集数');
      const project=handle(projectId);
      const store=project.media.craftTrials;
      if (action==='list') return {catalog:trialCatalog(project),report:trialReport(project,episode),records:store.list(episode)};
      if (action==='start') return start(project,episode,input);
      if (action==='submit') return submit(project,episode,input);
      if (action==='cancel') {
        session(projectId,episode,input.id);
        discard(input.id);
        return {closed:true};
      }
      if (action==='file') {
        const item=session(projectId,episode,input.id).files.get(file);
        if (!item) throw new ProjectError('NOT_FOUND','试片文件不存在');
        return {...item,size:fs.statSync(item.path).size};
      }
      if (action==='assess' || action==='remove') {
        check(typeof input.id==='string' && Number.isSafeInteger(input.revision) &&
          (action==='remove' || ['pending','applicable','misfire'].includes(input.assessment)),'请核对记录版本与复核结论');
        return store.update(episode,input.id,input.revision,action==='remove'?null:input.assessment);
      }
      throw new ProjectError('INVALID','未知试片操作');
    },
    close(){ for (const id of sessions.keys()) discard(id); }
  };
}
