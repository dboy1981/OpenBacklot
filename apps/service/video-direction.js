// A shot has one accepted storyboard, but each take can have a different directing choice.
import { createHash } from 'node:crypto';
import { ProjectError, parseSlot } from '../../packages/project/index.js';
import { batchParts, segmentLimit, withoutDialogue } from '../../packages/production/scene-batch.js';
import { detectVideoModelFamily } from '../../packages/production/model-prompt.js';

const need = (ok,message) => { if (!ok) throw new ProjectError('INVALID',message); };
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const shortText = (s,n=160)=>typeof s==='string' && s.trim().length>0 && s.length<=n;
const plain = v=>v !== null && typeof v==='object' && !Array.isArray(v);
const fields = (v,keys)=>plain(v) && Object.keys(v).every(k=>keys.includes(k));
const promptOk = value => shortText(value,24000) && !/data:(?:image|video|audio)\/[^,]+;base64,|https?:\/\/\S+\?\S*(?:signature|token|credential)=|(?:Authorization:\s*Bearer|api[_-]?key\s*[:=])\s*\S+/i.test(value);
const chosenModel = r => r.route?.modelId || r.route?.capabilityId || r.route?.modelHint || r.model?.id || r.call?.preferredCapability || null;

function snapshot(request) {
  const refs = (request.references ?? []).map(({mediaId,role,name})=>({mediaId,role,name}));
  const anchors = {};
  for (const name of ['firstFrame','lastFrame','previousTail','referenceVideo','repair'])
    if (request[name]?.mediaId) anchors[name]=request[name].mediaId;
  if (request.repair?.repairMaskId) anchors.mask=request.repair.repairMaskId;
  return {prompt:request.prompt, duration:request.duration, ratio:request.ratio, references:refs, anchors,
    ...(request.modelParams && {modelParams:request.modelParams}),format:request.promptFormat ?? 'generic', mode:request.promptMode ?? 'default'};
}

// Only the author's own exact text can be reused. Rebuild the model request,
// route and reference list every time, then validate the complete request key.
export function createDirectorCache(now = Date.now) {
  const projects = new WeakMap();
  const lifetime = 30 * 60 * 1000;
  return (project, target, request, route, input, actor) => {
    if (target.use !== 'video') return directVideo(target,request,route,input);
    const drafts = projects.get(project) ?? new Map();
    const time = now();
    for (const [key,entry] of drafts) if (time >= entry.expires) drafts.delete(key);
    const draftKey = key => JSON.stringify([actor,key]);
    const saved = drafts.get(draftKey(input.requestKey));
    if (input.director === undefined && saved && saved.slot === target.slot && saved.actor === actor)
      input = {...input,director:saved.director};
    const out = directVideo(target,request,route,input);
    if (input.director && input.action !== 'reserve') {
      projects.set(project,drafts);
      const key = draftKey(out.summary.requestKey);
      drafts.delete(key);
      drafts.set(key,{slot:target.slot,actor,director:structuredClone(input.director),expires:time+lifetime});
      while (drafts.size>24) drafts.delete(drafts.keys().next().value);
    }
    return out;
  };
}

// Validate only explicit, unambiguous character labels. Quoted dialogue and
// sound cues are not reference instructions. The exact prompt is never rewritten.
function verifyPictureLabels(prompt, refs) {
  const visual = withoutDialogue(prompt,' ').replace(/<d>[\s\S]*?<\/d>|<(?!Picture\s+\d+>)[^<>]*>/giu,' ');
  const characters = refs.map((r,i)=>({...r,n:i+1})).filter(r=>r.name && ['portrait','sheet'].includes(r.role))
    .sort((a,b)=>b.name.length-a.name.length);
  for (const match of visual.matchAll(/@图片\s*(\d+)|<Picture\s+(\d+)>|[（(]图片\s*(\d+)[）)]/giu)) {
    const n=Number(match[1] ?? match[2] ?? match[3]);
    need(n>=1 && n<=refs.length,'导演稿引用了不存在的图片编号，请按本次参考图顺序修正');
    const prefix=visual.slice(0,match.index).trimEnd();
    const character=characters.find(r=>prefix.endsWith(r.name));
    if (character && !(refs[n-1].name===character.name && ['portrait','sheet'].includes(refs[n-1].role))) {
      const expected=characters.filter(r=>r.name===character.name).map(r=>r.n);
      throw new ProjectError('INVALID','导演稿中的「'+character.name+'」引用了图片'+n+'，当前对应图片'+expected.join('或')+'。请核对图号或附件顺序',
        {character:character.name,actual:n,expected});
    }
  }
}

function direct(request,director,shot,model) {
  need(fields(director,['prompt','references','duration']) && promptOk(director.prompt),
    '导演模式须提供 1–24000 字的纯文本 prompt，可附 references 和 duration。不要传凭证、签名链接或媒体数据');
  need(!request.faceFallbackApplied && !request.repair?.repairMaskId && !request.repair?.maskTrack,
    '局部遮罩和既有降级策略需保留完整约束，请使用自动适配稿');
  if (director.duration !== undefined) {
    need(Number.isFinite(director.duration) && director.duration > 0 && director.duration <= segmentLimit(model),
      '时长须为正数且不能超过当前模型的分段上限 ' + segmentLimit(model) + ' 秒');
    need(!request.referenceVideo || director.duration === request.duration,'使用白模预演时请保持原时长');
    request.duration = director.duration;
  }
  if (director.references !== undefined) {
    const ids = director.references;
    const refs = request.references ?? [];
    need(Array.isArray(ids) && ids.every(v=>shortText(v)) && new Set(ids).size === ids.length &&
      ids.every(id=>refs.filter(r=>r.mediaId===id).length===1),'仅可按素材编号选用本次可用的参考图，不得重复或加入外部素材');
    need(refs.every(r=>['scene','staging','golden_anchor','prop','sheet'].includes(r.role) || ids.includes(r.mediaId)),
      '需保留角色定妆和返修依据，其他可选参考可按需精简');
    request.references = ids.map(id=>refs.find(r=>r.mediaId===id));
  }
  verifyPictureLabels(director.prompt,request.references ?? []);
  if (shot.line?.trim() && shot.speech_mode !== 'voiceover')
    need(director.prompt.includes(shot.line.trim()),'分镜已有对白，导演稿须保留台词原文。改词请先修订分镜');
  request.prompt=director.prompt;
  request.promptFormat='direct';
  delete request.directorCue;
  // A new script may no longer be a multi-shot request.
  if (request.modelParams && Object.hasOwn(request.modelParams,'multi_shots')) {
    request.modelParams={...request.modelParams};
    delete request.modelParams.multi_shots;
    if (!Object.keys(request.modelParams).length) delete request.modelParams;
  }
}

function directionNotes(shot,request,route) {
  const notes=[];
  // Inspect each beat before the provider adapter replaces the original shot
  // headers. A wide establishing shot says nothing about the close-up after it.
  const direct=request.promptFormat==='direct';
  const text=withoutDialogue(direct ? request.prompt : shot.video_prompt || request.prompt,' ')
    .replace(/<d>[\s\S]*?<\/d>|<[^<>]*>/giu,' ');
  const parts=batchParts(text.replace(/Shot\s+(\d+)\s*\[([\d.]+)s\s*[-–]\s*([\d.]+)s\]\s*【([^】]+)】[：:]?/giu,
    '镜头$1【$4】$2–$3秒：'));
  const beats=parts.length ? parts : [{no:1,framing:direct
    ? text.match(/大特写|特写|中近景|近景|全身|全景|远景|中景/u)?.[0] ?? shot.framing
    : shot.framing,text:(direct ? '' : (shot.action ?? '')+' ')+text}];
  for (const [i,p] of beats.entries()) {
    const label=beats.length>1 ? '第'+p.no+'拍'+(Number.isFinite(p.start) ? '（'+p.start+'–'+p.end+' 秒）' : '') : '本镜';
    if (p.end>request.duration+.001) notes.push(label+'超出片长，先收短动作或改分镜。');
    else if (p.end<=p.start || (i && p.start<beats[i-1].end-.001)) notes.push(label+'时间码倒序或重叠，请核对切点。');
    if (/特写|近景/.test(p.framing ?? '') && /脚下|脚步|滑倒|打滑|踩滑|落脚|绊倒|踉跄/.test(p.text)
        && !/脚部|脚踝|足部|鞋|腿部/.test(p.framing) && !/脚部特写|脚踝特写|脚下特写|拉至全景|拉远到全身/.test(p.text))
      notes.push(label+'的'+p.framing+'可能看不清脚步。先拍到脚和重心变化，再切近景接反应。');
    if (notes.length>=3) break;
  }
  if ((shot.characters?.length ?? 0)>1 && shot.line && /转身|回头|回望|拂落|伸手/.test(text) &&
      (request.duration<=6 || /一场戏|Shot 2|镜头2/.test(text)))
    notes.push('多人动作和对白挤在一段，优先保留关键动作，必要时把听者反应拆出去。');
  if (request.duration>segmentLimit(chosenModel(route))) notes.push('超过当前模型的单段时长上限，请拆镜或核对模型。');
  // 参考图确实被去掉时才提示，放在最前面。
  const removed=request.referencesRemoved ?? [];
  if (removed.length) notes.unshift('这次没有带'+removed.map(r=>'「'+r.name+'」（'+r.use+'）').join('、')+'：'+removed[0].reason+
    '。需要它起作用时，把站位或道具特征写进提示词，或换用支持的型号。');
  return notes;
}

// Called after model formatting and pilot direction, for both preview and reservation.
export function directVideo(target,request,route,input) {
  if (target.use !== 'video') {
    need(input.director === undefined && input.requestKey === undefined,'导演稿和请求校验只适用于镜头视频');
    return null;
  }
  const shot=target.shot, model=chosenModel(route), family=detectVideoModelFamily(route);
  const compiled=snapshot(request);
  const original=shot.video_prompt || shot.action || '';
  if (input.director !== undefined) direct(request,input.director,shot,model);
  if (input.director && family==='wan' && batchParts(request.prompt).length>1)
    request.modelParams={...request.modelParams,multi_shots:true};
  const selected=input.director ? snapshot(request) : compiled;
  const choice=input.director ? 'direct':'adapted';
  const trace={version:1,storyboardRevision:target.board.revision,shotId:shot.id,slot:target.slot,
    model,family,choice,original,compiled,...(input.director && {direct:selected}),
    ...(request.repair && {repair:{mediaId:request.repair.mediaId,reviewId:request.repair.reviewId,
      evidenceKey:digest([request.repair.feedback,request.repair.repairMaskId,request.repair.maskTrack])}}),
    ...(route.route?.nativeAudio != null && {nativeAudio:route.route.nativeAudio})};
  const requestKey=digest([trace,target.planId ?? null,route.route?.method,route.route?.server,route.route?.providerId]);
  if (input.requestKey !== undefined && input.requestKey !== requestKey)
    throw new ProjectError('CONFLICT','导演稿暂存已失效，或模型、参考素材等已变化。请带原稿重新准备并核对，未预留新单');
  const notes=directionNotes(shot,request,route);
  return {trace, summary:{requestKey,choice,...(notes.length && {notes}),
    ...(input.includeDetails===true && {original,compiled})}};
}

const paramNames=['duration','ratio','resolution','fps','seed','audio','nativeAudio','watermark','multi_shots','negativePrompt',
  'cameraFixed','quality','mode','model','referenceIds','firstFrame','lastFrame','previousTail','referenceVideo'];
function expectedParams(trace,prepared) {
  return {duration:prepared.duration,ratio:prepared.ratio,model:trace.model,referenceIds:prepared.references.map(r=>r.mediaId),
    nativeAudio:trace.nativeAudio,...prepared.anchors,...prepared.modelParams};
}

export function submittedVideo(data,trace) {
  need(trace && fields(data,['asPrepared','prompt','params']),'请使用支持回查的视频订单，仅提交 asPrepared 或 prompt 和可核实的 params');
  const prepared=trace.direct ?? trace.compiled;
  need((data.asPrepared===true && data.prompt===undefined) ||
    (data.asPrepared===undefined && promptOk(data.prompt)),'实际提示词完全相同时填 asPrepared=true，否则填真实 prompt，禁止附凭证或文件内容');
  const p=data.params === undefined ? {} : data.params;
  need(fields(p,paramNames),'只接受公开的生成参数，不记录请求头、密钥、文件路径或下载地址');
  const params={};
  for (const k of paramNames) {
    if (!Object.hasOwn(p,k)) continue;
    const v=p[k];
    let valid;
    if (k==='referenceIds') valid=Array.isArray(v) && v.length<=30 && v.every(id=>shortText(id) && /^[\w.:-]+$/.test(id));
    else if (['duration','fps'].includes(k)) valid=Number.isFinite(v) && v>0;
    else if (k==='seed') valid=Number.isSafeInteger(v) || (typeof v==='string' && /^-?\d{1,24}$/.test(v));
    else if (['audio','nativeAudio','watermark','multi_shots','cameraFixed'].includes(k)) valid=typeof v==='boolean';
    else if (k==='negativePrompt') valid= v==='' || promptOk(v) && v.length<=4000;
    else valid=shortText(v) && !/[?&=\\]|:\/\/|^\//.test(v);
    need(valid,'提交参数格式无效或包含私密链接，请核对 '+k);
    params[k]=v;
  }
  const prompt=data.asPrepared ? prepared.prompt : data.prompt;
  const expected=expectedParams(trace,prepared);
  const differences=Object.keys(params).filter(k=>expected[k]!=null && JSON.stringify(expected[k])!==JSON.stringify(params[k]));
  if (prompt!==prepared.prompt) differences.unshift('prompt');
  return {source:'agent_report',prompt,params,differences};
}

// Show just the changed span of long text, preserving Unicode characters.
// The surrounding unchanged prefix and suffix stay in the full trace.
function promptDifference(before,after) {
  const left=Array.from(before), right=Array.from(after);
  const count=Math.min(left.length,right.length);
  let start=0,tail=0;
  while (start<count && left[start]===right[start]) start++;
  while (tail<count-start && left.at(-1-tail)===right.at(-1-tail)) tail++;
  const excerpt = chars => {
    const end=chars.length-tail;
    const n=end-start;
    return {length:n,text:chars.slice(start,Math.min(start+96,end)).join(''),...(n>96 && {truncated:true})};
  };
  return {index:start,prepared:excerpt(left),reported:excerpt(right)};
}

export function videoTraceBrief(trace) {
  if (trace.legacy) return trace;
  const {original,compiled,direct,submitted,...base}=trace;
  const prepared=direct ?? compiled;
  const expected=expectedParams(trace,prepared);
  const params=submitted?.params ?? {};
  const unreported=Object.keys(expected).filter(k=>expected[k]!=null && !Object.hasOwn(params,k));
  const changed={};
  for (const key of submitted?.differences ?? []) {
    if (key==='prompt') changed.prompt=promptDifference(prepared.prompt,submitted.prompt);
    else changed[key]={prepared:expected[key],reported:params[key]};
  }
  return { ...base, brief:true, expand:'includeDetails=true',
    promptLengths:{ original:original.length,compiled:compiled.prompt.length,...(direct && {direct:direct.prompt.length}),
      ...(submitted && {submitted:submitted.prompt.length}) },
    prepared:{format:prepared.format,mode:prepared.mode,...expected},
    submitted:submitted ? {source:submitted.source,differences:submitted.differences,
      promptMatches:prepared.prompt===submitted.prompt,params} : null,
    ...(Object.keys(changed).length && {changed}),...(unreported.length && {unreported}) };
}

export function readVideoTrace(project,input) {
  const g=project.media.generation(input.generationId);
  if (!g) throw new ProjectError('NOT_FOUND','找不到该订单');
  const slot=parseSlot(g.slot);
  need(slot?.scope==='shot' && slot.use==='video' && input.scope==='shot' &&
    (input.episode==null || input.episode===slot.episode) &&
    (input.shot==null || input.shot===slot.shotId || input.shot===g.inputs?.seq),'订单与指定的集、镜头或用途不一致');
  const trace=project.media.videoTrace(g.id);
  const base={projectId:input.projectId,generationId:g.id,episode:slot.episode,shot:slot.shotId,state:g.state,
    jobId:g.jobId,reportedModel:g.reportedModel,mediaId:g.media};
  if (!trace) return {...base,videoTrace:{legacy:true,original:g.inputs?.shotInputs?.video_prompt ?? null,
    compiled:null,submitted:null,model:g.route?.modelHint ?? g.route?.modelId ?? null}};
  return {...base,videoTrace:{...trace,submitted:trace.submitted ?? null,
    ...(g.reportedModel && trace.model && {modelNamesDiffer:trace.model!==g.reportedModel})}};
}
