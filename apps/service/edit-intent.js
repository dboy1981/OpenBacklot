// Translate a small, explicit vocabulary into auditable local edits. Unknown
// directions remain visible instead of becoming an invented model decision.
import {createHash} from 'node:crypto';
import {run} from '../../packages/media/tools.js';
import {ProjectError} from '../../packages/project/index.js';
import {clipTimes,patchPlan} from './edit-timeline.js';
import {mappedCues} from './edit-sound.js';
import {timelineIndex} from './edit-vision.js';
import {isQuestion,priorLine,reactionOf} from './edit-beats.js';
import {polishPlans} from './edit-decisions.js';

const need=(ok,msg,code='INVALID')=>{if(!ok)throw new ProjectError(code,msg)};
const round=n=>Math.round(n*1000)/1000;
const seconds=plan=>clipTimes(plan.clips).at(-1)?.to??0;
const grades={
  cold_noir:'冷调、降低饱和度并增加对比',
  warm_cinema:'暖色电影调色',
  natural_film:'自然电影调色',
  vivid_ad:'高饱和广告质感调色',
  teal_orange:'青橙电影大片调色',
  cyber_neon:'赛博霓虹调色',
  vintage_film:'复古胶片调色',
  high_key:'明亮通透商业调色',
  none:'恢复原色'
};
const transitionLabels={
  zoomin:'缩放推进转场',
  fadewhite:'闪白转场',
  fadeblack:'黑场转场',
  dissolve:'溶化叠化转场',
  slideleft:'向左推入转场',
  hblur:'动感模糊转场'
};
const vfxLabels={
  flash_white:'闪白冲击',
  shake:'画面震动',
  impact_zoom:'冲击弹缩放',
  glitch:'故障撕裂',
  retro_vhs:'复古 VHS 胶片',
  letterbox:'电影宽银幕黑边',
  strobe:'节奏频闪',
  bw_contrast:'高反差黑白'
};
const curveLabels={
  hero_time:'英雄时刻曲线变速',
  montage:'蒙太奇曲线变速',
  bullet:'子弹时间慢放',
  smooth_slow:'丝滑慢放'
};
const digits={'一':1,'两':2,'二':2,'三':3,'四':4,'五':5};

export function parseIntent(brief){
  need(typeof brief==='string'&&brief.trim()&&brief.length<=500,'请用 1–500 个字描述希望怎么剪');
  const clauses=brief.normalize('NFKC').split(/[,。；;\n、]+/u).map(t=>t.trim()).filter(Boolean);
  const rules={unknown:[]};
  const looks=new Set();
  for(const clause of clauses){
    const text=clause.replace(/[“「『"][^”」』"]+[”」』"]/gu,'「内容」');
    let known=false;
    const use=(k,v=true)=>{known=true;rules[k]=v};
    if(/不(?:要|用|许)?(?:改|调|动|加滤镜)(?:变)?(?:色|画面色调|滤镜)|保留原色|不加滤镜|不调色/.test(text))use('lockGrade');
    if(/保留(?:人物)?(?:情绪|反应)(?:停顿|留白|镜头)?/.test(text))use('selective');
    else if(/保留.{0,6}(停顿|停留|留白)|(?:别|不(?:要|许|用)?)(?:删|剪|压缩|缩短|动).{0,5}(?:停顿|留白)|保留原节奏/.test(text))use('keep');
    if(/(?:不要|别|不许|不用|不)(?:打乱|调整|改变|改|动|换|重排|挪动).{0,4}(顺序|开头|片头)|保留原开头|保持原序|按原顺序|顺序不变|开头不变/.test(text))use('lockOrder');
    if(/(?:不要|不许|不用|别|无需|禁止|不想|不必|不要再|不加|不做|不剪|不需要)/.test(text)){
      if(!known)rules.unknown.push(clause);
      continue;
    }
    if(/悬疑|冷峻|冷调|冷色/.test(text)){looks.add('cold_noir');known=true}
    if(/温暖|暖色|温馨|暖调/.test(text)){looks.add('warm_cinema');known=true}
    if(/自然电影|自然调色/.test(text)){looks.add('natural_film');known=true}
    if(/高饱和|广告质感|广告色调|买量色调/.test(text)){looks.add('vivid_ad');known=true}
    if(/青橙|大片色调|好莱坞/.test(text)){looks.add('teal_orange');known=true}
    if(/赛博|霓虹/.test(text)){looks.add('cyber_neon');known=true}
    if(/复古胶片|胶片色调|怀旧色调/.test(text)){looks.add('vintage_film');known=true}
    if(/明亮通透|高亮清新/.test(text)){looks.add('high_key');known=true}
    if(/恢复原色|取消调色/.test(text)){looks.add('none');known=true}
    if(/闪白转场/.test(text))use('transition','fadewhite');
    else if(/黑场转场|暗场转场/.test(text))use('transition','fadeblack');
    else if(/缩放转场|推进转场|拉近转场/.test(text))use('transition','zoomin');
    else if(/滑动转场|推入转场/.test(text))use('transition','slideleft');
    else if(/模糊转场|动感转场/.test(text))use('transition','hblur');
    else if(/溶化转场|叠化转场|加转场|平滑转场/.test(text))use('transition','dissolve');
    const vfxSet=rules.vfx??[];
    if(/闪白(?:冲击|特效)?(?!转场)/.test(text)){vfxSet.push('flash_white');use('vfx',vfxSet)}
    if(/震动|抖动|打击感/.test(text)){vfxSet.push('shake');use('vfx',vfxSet)}
    if(/冲击缩放|弹跳缩放/.test(text)){vfxSet.push('impact_zoom');use('vfx',vfxSet)}
    if(/故障风|故障撕裂|glitch/i.test(text)){vfxSet.push('glitch');use('vfx',vfxSet)}
    if(/复古\s*vhs|vhs\s*特效/i.test(text)){vfxSet.push('retro_vhs');use('vfx',vfxSet)}
    if(/电影黑边|宽银幕黑边|加黑边/.test(text)){vfxSet.push('letterbox');use('vfx',vfxSet)}
    if(/频闪/.test(text)){vfxSet.push('strobe');use('vfx',vfxSet)}
    if(/高反差黑白|黑白冲击/.test(text)){vfxSet.push('bw_contrast');use('vfx',vfxSet)}
    if(/英雄时刻|超级慢动作|曲线变速/.test(text))use('speedCurve','hero_time');
    else if(/蒙太奇变速|快慢快/.test(text))use('speedCurve','montage');
    else if(/子弹时间/.test(text))use('speedCurve','bullet');
    else if(/丝滑慢放|高潮慢放/.test(text))use('speedCurve','smooth_slow');
    if(/冲击推近|推近运镜/.test(text))use('cameraMotion','punch_in');
    else if(/缓推|拉近镜头|运镜推进/.test(text))use('cameraMotion','zoom_in');
    else if(/肯伯恩斯|缓慢推摇/.test(text))use('cameraMotion','ken_burns');
    if(/紧凑|快节奏|利落|缩短停顿|去掉停顿|删停顿/.test(text))use('brisk');
    if(/舒缓|慢节奏|多留白/.test(text))use('keep');
    if(/竖屏|9:16/.test(text))use('vertical');
    if(/横屏|16:9/.test(text))use('horizontal');
    if(/突出人声|人声优先|配乐避让|音乐避让/.test(text))use('duck');
    if(/开头|开场|片头|开篇|抓人|吸睛|钩子|前[一二两三四五\d]+秒/.test(text)&&!rules.lockOrder){
      const timed=text.match(/前\s*(\d+(?:\.\d+)?|[一二两三四五])\s*秒/);
      const quoted=clause.match(/[“「『"]([^”」』"]{1,80})[”」』"]/u);
      const segment=text.match(/第\s*(\d+)\s*段/);
      if(quoted)use('keyword',quoted[1]);
      if(segment)use('clip',Number(segment[1]));
      if(/反应镜头|人物反应|表情变化/.test(text))use('reaction');
      if(/问句|提问|疑问句/.test(text))use('question');
      if(rules.reaction||rules.question||quoted||segment||/抓人|吸睛|钩子|抓住|悬念|精彩|冲击力/.test(text)){
        use('hook',timed?(digits[timed[1]]??Number(timed[1])):rules.hook??2);
      }
    }
    if(!known)rules.unknown.push(clause);
  }
  if(!rules.lockGrade&&looks.size===1)rules.grade=[...looks][0];
  if(looks.size>1)rules.unknown.push('色调要求冲突，保留当前色调');
  if(rules.vertical&&rules.horizontal)rules.unknown.push('画幅要求冲突，保留当前画幅');
  if(rules.hook!==undefined)need(rules.hook>=.5&&rules.hook<=10,'开场目标请设在 0.5–10 秒内');
  return rules;
}

// Move one intact interval. Expand to cover intersecting speech, including
// overlapping cues. Snapping tiny remainders avoids illegal source fragments.
function openWith(plan,pick,cues,validate){
  let {from,to}=pick;
  const times=clipTimes(plan.clips);
  let changed=true;
  while(changed){
    changed=false;
    for(const q of cues){
      if(q.end<=from||q.start>=to)continue;
      if(q.start<from){from=q.start;changed=true}
      if(q.end>to){to=q.end;changed=true}
    }
    for(const t of times){
      if(from>t.from&&from-t.from<.1){from=t.from;changed=true}
      if(to<t.to&&t.to-to<.1){to=t.to;changed=true}
    }
  }
  if(from<.1)return null;
  const splits=[to,from].filter(at=>times.some(t=>at>t.from&&at<t.to)).map(at=>({op:'split',at}));
  const pieces=splits.length?patchPlan(plan,splits,validate):plan;
  const bounds=clipTimes(pieces.clips);
  const first=bounds.findIndex(t=>Math.abs(t.from-from)<.003);
  const last=bounds.findIndex(t=>Math.abs(t.to-to)<.003);
  need(first>=0&&last>=first,'无法在安全切点分割，请调整开场区间');
  const clips=pieces.clips.slice();
  clips.unshift(...clips.splice(first,last-first+1));
  return {plan:validate({...pieces,clips}),from,to};
}

function chooseOpening(plan,cues,visual,rules){
  const range=clipTimes(plan.clips);
  if(rules.clip!==undefined){
    const t=range[rules.clip-1];
    return t?{...t,why:'第 '+rules.clip+' 段'}:null;
  }
  const key=rules.keyword?.toLowerCase();
  const picks=[];
  for(const v of visual){
    const label=[v.text,...v.tags].join(' ');
    if(key&&!label.toLowerCase().includes(key))continue;
    const action=reactionOf(v);
    if(rules.question||rules.reaction&&!action)continue;
    const prior=action&&priorLine(cues,v);
    const impact=/突然|冲出|撞|抬眼|回头|转身|揭开|打开|闪过|奔跑|靠近|变化/.test(label);
    const end=rules.reaction?v.to:Math.min(v.to,round(v.from+rules.hook));
    const tail=range[v.clip-1]?.to??v.to;
    // Slide a visual window to the end if it would leave a flash frame.
    const align=tail===v.to&&tail>end&&tail-end<.5;
    picks.push({from:align?round(tail-rules.hook):v.from,to:align?tail:end,why:(prior?(isQuestion(prior.text)?'问句后':'对白后')+action+'的':'')+'画面「'+v.text.slice(0,42)+'」',weight:prior?(isQuestion(prior.text)?13:12):action?10:impact?9:5});
  }
  for(const q of cues){
    if(key&&!q.text.toLowerCase().includes(key))continue;
    if(rules.reaction||rules.question&&!isQuestion(q.text))continue;
    if(!key&&!rules.question&&!/[?!？！]|为什么|究竟|突然|谁在|竟然|结果却/.test(q.text))continue;
    picks.push({from:q.start,to:q.end,why:'文稿「'+q.text.slice(0,42)+'」',weight:8});
  }
  if(!rules.reaction&&!rules.question&&!key&&!picks.length&&range.length>1){
    for(const t of range)if(t.from>0&&t.to-t.from>=.5)
      picks.push({...t,why:'长度接近开场目标的第 '+t.clip+' 段',weight:1});
  }
  return picks.filter(r=>r.to-r.from>=.12).sort((a,b)=>
    (b.weight-a.weight)||Math.abs(a.to-a.from-rules.hook)-Math.abs(b.to-b.from-rules.hook)||a.from-b.from)[0];
}

// A silent untagged single take can still offer an opening. Use measured
// movement only, without claiming that motion establishes narrative meaning.
async function motionOpening(p,s,plan,file,hook){
  const c=plan.clips[0],a=s.assets?.find(a=>a.id===c.id);
  if(plan.clips.length!==1||a?.kind!=='video'||a.hasAudio&&c.volume||seconds(plan)<hook+.6)return null;
  const kit='intro-motion-v1-'+c.start+'-'+c.end;
  let frames=p.media.measurement(a.digest,kit);
  if(!frames){
    const {stdout}=await run('ffmpeg',['-v','error','-ss',String(c.start),'-t',String(Math.min(90,c.end-c.start)),
      '-i',file(c.id),'-an','-vf','setpts=PTS-STARTPTS,fps=5,scale=128:-2,signalstats,metadata=mode=print:key=lavfi.signalstats.YDIF:file=-','-f','null','-']);
    frames=[...stdout.toString().matchAll(/pts_time:([\d.e+-]+)\s+lavfi.signalstats.YDIF=([\d.e+-]+)/g)]
      .map(m=>[Number(m[1]),Number(m[2])]);
    p.media.saveMeasurement(a.digest,kit,frames);
  }
  let best=0,from=0;
  const count=Math.max(1,Math.round(hook*c.speed*5));
  for(let i=0;i+count<=frames.length;i++){
    const value=frames.slice(i,i+count).reduce((n,f)=>n+Math.min(f[1],20),0)/count;
    const at=round(frames[i][0]/c.speed);
    if(at<.5||at+hook>seconds(plan)||value<=best)continue;
    best=value;from=at;
  }
  if(best<.8)return null;
  if(seconds(plan)-from-hook<.5)from=round(seconds(plan)-hook);
  return {from,to:round(from+hook),why:'画面运动较明显的区间'};
}

export async function intentPlan(p,s,spec,raw,visual,file,validate){
  const rules=parseIntent(spec.brief);
  const index=visual instanceof Map?visual:undefined;
  if(index)visual=timelineIndex(s,index);
  const changes=[],notes=[...rules.unknown.map(v=>'未执行「'+v+'」')];
  const source=s.plan;
  need(source.clips.length,'请先导入视频或图片');
  let plan=structuredClone(source);
  if(rules.grade&&rules.grade!==(plan.grade??'none')){
    plan.grade=rules.grade;
    changes.push(grades[rules.grade]);
  }
  if(rules.lockGrade)notes.push('保留当前色调');
  if(!!rules.vertical!==!!rules.horizontal){
    const ratio=rules.vertical?'9:16':'16:9';
    if(plan.ratio!==ratio){plan.ratio=ratio;changes.push('画幅改为 '+ratio+'，原画面等比适配')}
  }
  if(rules.duck){
    if(!plan.music)notes.push('未选择背景音乐，跳过配乐避让');
    else if(plan.ducking!=='speech'){plan.ducking='speech';changes.push('按文稿避让配乐，无文稿时按原声音量避让')}
  }
  let opening;
  if(rules.lockOrder)notes.push('保留原镜头顺序');
  else if(rules.reaction&&rules.question)notes.push('反应镜头和问句都被指定为开场，保留原开头');
  else if(rules.hook){
    const base=validate({...plan,subtitleMode:'follow'});
    const cues=mappedCues(base,raw);
    let pick=chooseOpening(base,cues,visual,rules);
    if(!pick&&!rules.reaction&&!rules.question&&!rules.keyword&&rules.clip===undefined&&!cues.length)
      pick=await motionOpening(p,s,base,file,rules.hook);
    if(!pick&&rules.reaction)notes.push('未找到有标注的反应镜头，保留原开头');
    else if(!pick&&rules.question)notes.push('未找到带时间的问句，保留原开头');
    else if(!pick)notes.push('没有符合要求的画面标注或完整语句，保留原开头');
    else{
      const edit=openWith(base,pick,cues,validate);
      if(!edit)notes.push('选中的内容已在片头，保留原开头');
      else{
        plan=edit.plan;
        opening={from:edit.from,to:edit.to,why:pick.why};
        changes.push('把当前时间线 '+edit.from+'–'+edit.to+' 秒的'+pick.why+'移到开头，不重复使用');
        if(edit.to-edit.from>rules.hook+.05)notes.push('为保留完整语句或指定片段，片头超过 '+rules.hook+' 秒');
        if(!cues.length)notes.push('没有文稿，需试听开场切点');
      }
    }
  }
  let beats;
  if(rules.keep||rules.selective&&!rules.brisk)notes.push('保留停顿，不做静音压缩');
  else if(rules.brisk){
    const versions=await polishPlans(p,{...s,plan},{pace:'brisk',dedupe:false},raw,file,validate,{selective:rules.selective,index});
    beats=versions[0].polish.beats;
    if(beats.protectedCount){
      const example=beats.examples[0];
      notes.push('保留 '+beats.protectedCount+' 处停顿，'+(opening?'重排后':'')+example.from+'–'+example.to+' 秒'+example.reason);
    }
    if(beats.unknown)notes.push(beats.unknown+' 处静音缺少空镜依据，保留原时长');
    const choice=versions.find(v=>v.polish.style==='brisk');
    if(choice){
      plan=choice.plan;changes.push('避开已标注对白，缩短静音 '+choice.polish.shortened+' 秒');
    }else notes.push('没有可安全缩短的内部停顿');
  }
  if(rules.transition&&plan.clips.length>1){
    for(let i=1;i<plan.clips.length;i++)plan.clips[i]={...plan.clips[i],transitionIn:{type:rules.transition,duration:.35}};
    changes.push('在相邻镜头间加入'+transitionLabels[rules.transition]);
  }else if(rules.transition){
    notes.push('当前仅 1 段画面，无法添加段间转场');
  }
  if(rules.vfx?.length){
    const uniq=[...new Set(rules.vfx)];
    const fullClipTypes=new Set(['retro_vhs','letterbox','bw_contrast']);
    for(const [i,c] of plan.clips.entries()){
      const add=uniq.filter(t=>fullClipTypes.has(t)||i===0);
      if(!add.length)continue;
      const existing=Array.isArray(c.vfx)?c.vfx.slice():[];
      for(const t of add){
        if(existing.length<6&&!existing.some(e=>e.type===t))existing.push({type:t});
      }
      plan.clips[i]={...c,vfx:existing};
    }
    changes.push('叠加视觉特效：'+uniq.map(t=>vfxLabels[t]).join('、'));
  }
  if(rules.speedCurve){
    const targetIdx=plan.clips.findIndex(c=>c.end-c.start>=1.2);
    if(targetIdx>=0){
      plan.clips[targetIdx]={...plan.clips[targetIdx],speedCurve:{preset:rules.speedCurve}};
      changes.push('第 '+(targetIdx+1)+' 段应用'+curveLabels[rules.speedCurve]);
    }else notes.push('片段过短，暂不应用曲线变速');
  }
  if(rules.cameraMotion){
    plan.clips[0]={...plan.clips[0],cameraMotion:rules.cameraMotion};
    changes.push('开场片段应用运镜关键帧（'+rules.cameraMotion+'）');
  }
  plan=validate(plan);
  const duration=seconds(plan);
  const token=createHash('sha256').update(JSON.stringify([s.projectId,s.revision,spec.brief,plan,opening,beats])).digest('hex').slice(0,24);
  need(spec.token===undefined||spec.token===token,'方案或标注已更新，请重新查看试剪方案','CONFLICT');
  const intent={brief:spec.brief,token,changes,notes,opening,...(beats&&{beats}),changed:changes.length>0};
  return {plan,intent,duration,targets:[duration],lines:[],pictures:[]};
}
