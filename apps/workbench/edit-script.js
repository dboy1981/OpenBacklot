import { msg } from './i18n.js';
import {engineSetup} from './engine-setup.js';
import {h,icon,showError,confirmDialog,formDialog,toast} from './dom.js';

const sec=n=>Number(Number(n).toFixed(3));
const seconds=n=>sec(n)+msg(' 秒');
const button=(text,onclick,disabled=false,cls='')=>h('button',{type:'button',text,onclick,disabled,class:cls});
let panelId=0;
const CUSTOM_VOICE='__custom__';

function kokoroGroupLabel(lang,gender){
  if(lang==='zh'&&gender==='female')return msg('中文女声');
  if(lang==='zh'&&gender==='male')return msg('中文男声');
  if(lang==='en-US'&&gender==='female')return msg('美式女声');
  if(lang==='en-US'&&gender==='male')return msg('美式男声');
  if(lang==='en-GB'&&gender==='female')return msg('英式女声');
  if(lang==='en-GB'&&gender==='male')return msg('英式男声');
  return msg('其他音色');
}

function kokoroVoiceLabel(v){
  return kokoroGroupLabel(v.lang,v.gender)+' '+v.name+' (#'+v.id+')';
}

function formatEngineLabel(eng){
  if(!eng)return '';
  if(eng==='kokoro')return 'Kokoro';
  if(eng==='edge-tts')return 'edge-tts';
  if(['macos-say','windows-sapi','system'].includes(eng))return msg('系统语音');
  return eng;
}

function formatVoiceLabel(eng,voice,catalog){
  const raw=String(voice??'').trim();
  if(!raw)return '';
  const effectiveEng=eng==='auto'&&catalog?.voiceRoute?.canLocalSynthesize?catalog.voiceRoute.engine:eng;
  if(effectiveEng==='kokoro'||(effectiveEng==='auto'&&/^\d{1,5}$/.test(raw))){
    const hit=catalog?.kokoro?.voices?.find(v=>v.id===raw||v.code===raw);
    if(hit)return kokoroVoiceLabel(hit);
    if(/^\d{1,5}$/.test(raw))return '#'+raw;
  }
  if(effectiveEng==='edge-tts'){
    const hit=catalog?.edgeTts?.voices?.find(v=>v.name===raw);
    if(hit?.label)return hit.label;
  }
  return raw;
}

function autoEngineOptionLabel(catalog){
  const vr=catalog?.voiceRoute;
  if(vr?.canLocalSynthesize&&vr.engine){
    return msg`跟随模型设置（${formatEngineLabel(vr.engine)}）`;
  }
  return msg('自动选择');
}

function voiceOptionGroups(eng,catalog){
  const kokoro=catalog?.kokoro?.available&&Array.isArray(catalog.kokoro.voices)?catalog.kokoro.voices:[];
  const system=Array.isArray(catalog?.voices)?catalog.voices:[];
  const edge=Array.isArray(catalog?.edgeTts?.voices)?catalog.edgeTts.voices:[];
  const edgeAvailable=Boolean(catalog?.edgeTts?.available);
  const vr=catalog?.voiceRoute;
  const groups=[];
  const addKokoro=()=>{
    const buckets=new Map();
    for(const v of kokoro){
      const label=kokoroGroupLabel(v.lang,v.gender);
      if(!buckets.has(label))buckets.set(label,[]);
      buckets.get(label).push([v.id,kokoroVoiceLabel(v)]);
    }
    for(const [label,options] of buckets)groups.push({label,options});
  };
  const addSystem=()=>{
    if(!system.length)return;
    groups.push({label:msg('系统语音'),options:system.map(v=>[v.name,v.language?v.name+' ('+v.language+')':v.name])});
  };
  const addEdge=()=>{
    if(!edge.length)return;
    groups.push({label:'edge-tts',options:edge.map(v=>[v.name,v.label||v.name])});
  };
  let defaultLabel=msg('默认音色');
  if(eng==='kokoro'){
    addKokoro();
    const def=kokoro.find(v=>v.id===String(catalog?.kokoro?.defaultVoice??'3'));
    if(def)defaultLabel=msg('默认音色')+'（'+kokoroVoiceLabel(def)+'）';
  }else if(eng==='edge-tts'){
    addEdge();
    const defId=catalog?.edgeTts?.defaultVoice??'zh-CN-XiaoxiaoNeural';
    const def=edge.find(v=>v.name===defId);
    defaultLabel=msg('默认音色')+'（'+(def?.label||defId)+'）';
  }else if(eng==='system'){
    addSystem();
  }else if(vr?.canLocalSynthesize&&vr.engine){
    const rEng=vr.engine;
    const rVoice=vr.voice;
    const rVoiceText=rVoice
      ? formatVoiceLabel(rEng,rVoice,catalog)
      : rEng==='kokoro'
        ? (()=>{const def=kokoro.find(v=>v.id===String(catalog?.kokoro?.defaultVoice??'3'));return def?kokoroVoiceLabel(def):''})()
        : rEng==='edge-tts'
          ? (edge.find(v=>v.name===(catalog?.edgeTts?.defaultVoice??'zh-CN-XiaoxiaoNeural'))?.label||'zh-CN-XiaoxiaoNeural')
          : '';
    const detail=[formatEngineLabel(rEng),rVoiceText].filter(Boolean).join(' · ');
    defaultLabel=detail?msg`跟随模型设置（${detail}）`:msg('跟随模型设置');
    if(rEng==='kokoro'){addKokoro();addSystem();if(edgeAvailable)addEdge();}
    else if(rEng==='edge-tts'){addEdge();addKokoro();addSystem();}
    else{addSystem();addKokoro();if(edgeAvailable)addEdge();}
  }else{
    addKokoro();
    if(kokoro.length){
      const def=kokoro.find(v=>v.id===String(catalog?.kokoro?.defaultVoice??'3'));
      if(def)defaultLabel=msg('默认音色')+'（'+kokoroVoiceLabel(def)+'）';
    }
    addSystem();
    if(edgeAvailable)addEdge();
  }
  return {defaultLabel,groups,hasOptions:groups.length>0};
}

// The narration master is pinned to the finished cut, independently of the
// transcript used for trimming. Only send IDs belonging to this project.
export function narrationPanel({state,ui,url,change,render,pause,loadVoices,auditionVoice,settingsHref}) {
  const track=state.plan.narration, cues=track?.cues??[];
  const subtitles=state.assets.filter(a=>a.kind==='subtitle');
  const busy=state.job?.state==='running';
  const available=state.plan.clips.length>0;
  const overrun=track?.enabled!==false&&track?.volume>0&&cues.at(-1)?.end>state.duration+.002;
  const panel=h('details',{class:'ed-script ed-narration',open:ui.open??Boolean(track)},
    h('summary',{},msg('独立旁白'),track?h('span',{class:'script-count',text:track.enabled===false?msg('已停用'):msg`${cues.length} 句`}):null));
  const form=h('fieldset',{class:'vs-insp-form',disabled:busy});
  const field=(title,control)=>h('label',{class:'narration-field'},title,control);
  const hint=text=>h('p',{class:'small muted',text});
  const select=(items,value,update)=>{
    const el=h('select',{onchange:()=>update(el.value)},items.map(([id,text])=>h('option',{value:id,text})));
    el.value=value;
    return el;
  };
  const pending=h('span',{class:'small muted',role:'status'});
  const apply=async args=>{
    if(form.disabled)return;
    form.disabled=true;
    if(args.action==='generate')pending.textContent=msg('正在本机生成旁白…');
    try{await change(args)}
    finally{form.disabled=busy;pending.textContent=''}
  };
  let player,titleEl,stopAudition=()=>{};
  const updateTitle=()=>{
    if(!titleEl||!track)return;
    titleEl.textContent=[msg('单独试听旁白'),formatEngineLabel(track.engine),formatVoiceLabel(track.engine,track.voice,ui.voiceCatalog)].filter(Boolean).join(' · ');
  };
  panel.ontoggle=()=>{ui.open=panel.open;if(!panel.open){player?.pause();stopAudition()}};
  const script=cues.map(c=>c.text).join('\n');
  if(track){
    const wav=state.assets.find(a=>a.kind==='audio'&&a.id===track.assetId);
    const srt=subtitles.find(a=>a.id===track.subtitleId);
    const download=(a,ext)=>a?h('a',{class:'btn small',href:url(a.id),download:'narration.'+ext,text:ext.toUpperCase()}):null;
    const textDownload=button(msg('文案 TXT'),()=>{
      const href=URL.createObjectURL(new Blob([script+'\n'],{type:'text/plain;charset=utf-8'}));
      h('a',{href,download:'narration.txt'}).click();
      setTimeout(()=>URL.revokeObjectURL(href),1000);
    },!script,'small');
    if(wav)player=h('audio',{controls:true,preload:'none',src:url(wav.id),onplay:()=>{stopAudition();pause?.()},'aria-label':msg('单独试听旁白')});
    titleEl=h('strong',{class:'small'});
    updateTitle();
    panel.append(h('div',{class:'narration-listen'},
      titleEl,
      player??hint(msg('旁白音频不可用，请重新生成。')),
      h('div',{class:'ed-bar'},h('span',{class:'small muted',text:msg('下载')}),download(wav,'wav'),download(srt,'srt'),textDownload)));
    const slider=(name,key,value,max,unit,scale=1)=>{
      const caption=h('span',{text:name+' · '+Math.round(value*scale)+unit});
      return field(caption,h('input',{type:'range',min:0,max,step:1,value:Math.round(value*scale),
        oninput:e=>{caption.textContent=name+' · '+e.target.value+unit},
        onchange:e=>apply({action:'set',[key]:Number(e.target.value)/scale})}));
    };
    form.append(
      h('label',{class:'vs-check-row'},h('input',{type:'checkbox',checked:track.enabled!==false,
        onchange:e=>apply({action:'set',enabled:e.target.checked})}),msg('混入试播和成片')),
      slider(msg('旁白音量'),'volume',track.volume??1,200,'%',100),
      slider(msg('旁白时降低背景音量'),'duckDb',track.duckDb??8,24,' dB'),
      hint(msg('旁白按成片时间定位，剪辑后请用「试播」核对混音。')),
      ...(overrun?[h('p',{role:'alert',class:'small',text:msg('旁白超出当前片长，请调整文案或重新分句。')})]:[]),
      h('div',{class:'ed-bar'},
        button(msg('试播'),()=>render('preview'),!available||overrun,'small'),
        button(msg('导出成片'),()=>render('final'),!available||overrun,'small'),
        button(msg('移除旁白'),async()=>{
          if(await confirmDialog(msg('移除旁白'),msg('从本版时间线移除旁白，保留素材。'),msg('移除'),{danger:true}))await apply({action:'remove'});
        },false,'small danger')));
  }
  const draft=ui.draft??={};
  const input=h('textarea',{rows:4,value:draft.text??script,placeholder:msg('输入旁白文案'),oninput:e=>{draft.text=e.target.value}});
  const textField=field(msg('旁白文案'),input);
  const sources=[['text',msg('自动分句')],...subtitles.map(a=>[a.id,'SRT · '+a.name])];
  if(cues.length&&!overrun)sources.unshift(['timed',msg('沿用旁白时间，每行一句')]);
  const source=select(sources,sources.some(([id])=>id===draft.source)?draft.source:sources[0][0],id=>{
    draft.source=id;
    textField.hidden=!['text','timed'].includes(id);
  });
  textField.hidden=!['text','timed'].includes(source.value);
  const priorEngine=track?.engine==='kokoro'?'kokoro':track?.engine==='edge-tts'?'edge-tts':['macos-say','windows-sapi','system'].includes(track?.engine)?'system':'auto';
  const voiceSelect=h('select',{'aria-label':msg('音色'),hidden:true});
  const voice=h('input',{type:'text',maxlength:80,value:draft.voice??track?.voice??'',placeholder:msg('默认音色'),'aria-label':msg('音色'),oninput:e=>{draft.voice=e.target.value;stopAudition()}});
  const currentVoiceName=()=>(!voiceSelect.hidden&&voiceSelect.value!==CUSTOM_VOICE?voiceSelect.value:voice.value).trim();
  const validVoiceName=name=>/^[\p{L}\p{N}_][\p{L}\p{N}\p{M} _.()（）-]{0,79}$/u.test(name);
  let sampleAudio=null,sampleSeq=0,auditionBtn=null;
  const setAuditionState=mode=>{
    if(!auditionBtn)return;
    auditionBtn.disabled=mode==='loading';
    auditionBtn.setAttribute('aria-pressed',String(mode==='playing'));
    if(mode==='loading')auditionBtn.textContent=msg('合成中…');
    else showPlayback(auditionBtn,mode==='playing');
  };
  stopAudition=()=>{
    sampleSeq++;
    if(sampleAudio){
      sampleAudio.onended=null;sampleAudio.onerror=null;
      sampleAudio.pause();sampleAudio.removeAttribute('src');sampleAudio.load();
      sampleAudio=null;
    }
    setAuditionState('idle');
  };
  if(auditionVoice){
    auditionBtn=button('',async()=>{
      if(sampleAudio){stopAudition();return}
      const name=currentVoiceName();
      if(name&&!validVoiceName(name))return toast(msg('请填写音色名称，不要输入文件路径。'));
      const sampleText=(input.value.split(/\r?\n/).map(s=>s.trim()).find(Boolean)||'').slice(0,40);
      const cache=ui.voiceSamples??=new Map();
      const key=`${engine.value}|${name}|${sampleText}`;
      const seq=++sampleSeq;
      const el=sampleAudio=new Audio();
      let dataUrl=cache.get(key);
      if(!dataUrl){
        setAuditionState('loading');
        try{
          const res=await auditionVoice({engine:engine.value,...(name&&{voice:name}),...(sampleText&&{text:sampleText})});
          if(seq!==sampleSeq||!panel.isConnected)return;
          dataUrl=res?.dataUrl;
          if(!dataUrl)throw Error(msg('试听未完成。'));
          if(cache.size>=20)cache.delete(cache.keys().next().value);
          cache.set(key,dataUrl);
        }catch(e){
          if(seq===sampleSeq){stopAudition();showError(e)}
          return;
        }
      }
      if(seq!==sampleSeq||!panel.isConnected)return;
      pause?.();player?.pause();
      el.src=dataUrl;
      setAuditionState('playing');
      el.onended=()=>{if(sampleAudio===el)stopAudition()};
      el.onerror=()=>{if(sampleAudio===el){stopAudition();toast(msg('这段原声无法直接播放，请用试播核对'))}};
      el.play().catch(()=>{if(sampleAudio===el){stopAudition();toast(msg('这段原声无法直接播放，请用试播核对'))}});
    },false,'vs-icon-btn narration-voice-preview');
    auditionBtn.setAttribute('aria-label',msg('试听声线'));
    setAuditionState('idle');
  }
  const refreshVoices=(resetIncompatible=false)=>{
    const {defaultLabel,groups,hasOptions}=voiceOptionGroups(engine.value,ui.voiceCatalog);
    let cur=String(draft.voice??track?.voice??'').trim();
    if(resetIncompatible&&cur){
      const numeric=/^\d{1,5}$/.test(cur);
      const looksEdge=/^[a-z]{2,3}-[A-Z]{2}-/.test(cur);
      if((engine.value==='kokoro'&&!numeric)
        ||(engine.value==='system'&&(numeric||looksEdge))
        ||(engine.value==='edge-tts'&&numeric)){
        cur='';
        draft.voice='';
        draft.customVoice=false;
        voice.value='';
      }
    }
    if(!hasOptions){
      voiceSelect.hidden=true;
      voice.hidden=false;
      voice.placeholder=msg('默认音色');
      voice.value=cur;
      return;
    }
    const validValues=new Set(['']);
    const nodes=[h('option',{value:'',text:defaultLabel})];
    for(const g of groups){
      const og=h('optgroup',{label:g.label});
      for(const [val,label] of g.options){
        validValues.add(val);
        og.append(h('option',{value:val,text:label}));
      }
      nodes.push(og);
    }
    nodes.push(h('option',{value:CUSTOM_VOICE,text:msg('自定义音色…')}));
    voiceSelect.replaceChildren(...nodes);
    voiceSelect.hidden=false;
    const isCustom=Boolean(draft.customVoice)||(cur!==''&&!validValues.has(cur));
    if(isCustom){
      voiceSelect.value=CUSTOM_VOICE;
      voice.hidden=false;
      voice.placeholder=msg('输入音色编号或名称');
      voice.value=cur;
    }else{
      voiceSelect.value=cur;
      voice.hidden=true;
      voice.value=cur;
    }
  };
  voiceSelect.onchange=()=>{
    stopAudition();
    if(voiceSelect.value===CUSTOM_VOICE){
      draft.customVoice=true;
      voice.hidden=false;
      voice.placeholder=msg('输入音色编号或名称');
      voice.focus();
    }else{
      draft.customVoice=false;
      draft.voice=voiceSelect.value;
      voice.value=voiceSelect.value;
      voice.hidden=true;
    }
  };
  const routeHint=h('p',{class:'small muted narration-route-hint',hidden:true});
  const engine=select([['auto',autoEngineOptionLabel(ui.voiceCatalog)],['system',msg('系统语音')],['kokoro','Kokoro']],draft.engine??priorEngine,id=>{
    stopAudition();
    draft.engine=id;
    refreshVoices(true);
  });
  const refreshEngines=()=>{
    const cur=engine.value;
    const cat=ui.voiceCatalog;
    const items=[
      ['auto',autoEngineOptionLabel(cat)],
      ['system',msg('系统语音')],
      ['kokoro','Kokoro']
    ];
    if(cat?.edgeTts?.available||track?.engine==='edge-tts'||cat?.voiceRoute?.engine==='edge-tts'||cur==='edge-tts'){
      items.push(['edge-tts','edge-tts']);
    }
    engine.replaceChildren(...items.map(([id,text])=>h('option',{value:id,text})));
    engine.value=items.some(([id])=>id===cur)?cur:'auto';
    const vr=cat?.voiceRoute;
    if(vr){
      const link=settingsHref?h('a',{href:settingsHref,class:'small',text:msg('前往模型设置')}):null;
      const summary=vr.canLocalSynthesize
        ? msg`已同步模型配音设置：${formatEngineLabel(vr.engine)}${vr.voice?' · '+formatVoiceLabel(vr.engine,vr.voice,cat):''}`
        : vr.chain
          ? msg`模型配音当前为「${vr.chain}」，本面板选择自动时将使用本机可用语音。`
          : msg('尚未在模型设置里指定配音引擎，当前将自动选用本机可用语音。');
      routeHint.replaceChildren(summary, ...(link?[' ',link]:[]));
      routeHint.hidden=false;
    }else{
      routeHint.hidden=true;
    }
  };
  refreshEngines();
  refreshVoices(false);
  if(loadVoices&&!ui.voiceCatalog&&!ui.voiceLoading){
    ui.voiceLoading=true;
    Promise.resolve(loadVoices()).then(catalog=>{
      ui.voiceLoading=false;
      if(!catalog||(!Array.isArray(catalog.voices)&&!catalog.kokoro&&!catalog.edgeTts&&!catalog.voiceRoute))return;
      ui.voiceCatalog=catalog;
      if(panel.isConnected){
        updateTitle();
        refreshEngines();
        refreshVoices(false);
      }
    }).catch(()=>{ui.voiceLoading=false});
  }
  const generate=button(track?msg('重新生成并替换旁白'):msg('在本机生成旁白'),async()=>{
    stopAudition();
    const args={action:'generate',engine:engine.value};
    const name=currentVoiceName();
    if(name){
      if(!validVoiceName(name))return toast(msg('请填写音色名称，不要输入文件路径。'));
      args.voice=name;
    }
    if(source.value==='timed'){
      const lines=input.value.trim().split(/\r?\n/).map(x=>x.trim());
      if(lines.length!==cues.length||lines.some(x=>!x))return toast(msg`请填写 ${cues.length} 行旁白，或切换到自动分句。`);
      args.cues=cues.map(({start,end},i)=>({start,end,text:lines[i]}));
    }else if(source.value==='text'){
      args.text=input.value.trim();
      if(!args.text)return toast(msg('请输入旁白文案'));
    }else{
      const srt=subtitles.find(a=>a.id===source.value);
      if(!srt)return;
      args.subtitleId=srt.id;
    }
    if(track)Object.assign(args,{volume:track.volume,duckDb:track.duckDb,enabled:track.enabled});
    await apply(args);
  },!available,'small primary');
  const voiceHead=auditionBtn?h('div',{class:'narration-voice-head'},h('span',{text:msg('音色')}),auditionBtn):h('span',{text:msg('音色')});
  const voiceField=h('div',{class:'narration-field'},voiceHead,voiceSelect,voice);
  const editor=h('div',{class:'narration-editor'},field(msg('文案来源'),source),textField,
    field(msg('语音引擎'),engine),routeHint,voiceField,generate,pending);
  if(!available)form.append(hint(msg('请先将视频或图片加入时间线。')));
  if(track){
    const replace=h('details',{class:'ed-script',open:ui.replace},h('summary',{text:msg('更换旁白')}),editor);
    replace.ontoggle=()=>{ui.replace=replace.open;if(!replace.open)stopAudition()};
    form.append(replace);
  }else form.append(editor);
  panel.append(form);
  return panel;
}

function showPlayback(btn,playing){
  btn.setAttribute('aria-pressed',String(playing));
  btn.replaceChildren(icon(playing?'pause':'play'),playing?msg('停止'):msg('试听'));
}

// Audition the selected sentence directly from source media. No render job
// or temporary export is necessary, even across several trimmed clips.
function audition(panel,state,url,pause){
  let current,frame,owner;
  function stop(){
    cancelAnimationFrame(frame);
    if(current){current.pause();current.removeAttribute('src');current.load();current=null}
    if(owner){showPlayback(owner,false);owner=null}
  }
  function resolveParts(line){
    const plan=state.plan;
    const assets=state.assets??[];
    const narr=plan.narration;
    const narrAsset=narr&&narr.enabled!==false&&(narr.volume??1)>0?assets.find(a=>a.id===narr.assetId):null;
    const narrCovers=Boolean(narrAsset&&(plan.subtitle===narr.subtitleId||narr.cues?.some(q=>q.end>line.start&&q.start<line.end)));
    if(narrCovers){
      const limit=Number.isFinite(narrAsset.duration)&&narrAsset.duration>0?narrAsset.duration:line.end;
      const start=Math.max(0,line.start),end=Math.min(limit,line.end);
      if(end>start)return [{id:narrAsset.id,speed:1,volume:narr.volume??1,start,end}];
    }
    let from=0;
    const parts=[];
    for(const c of plan.clips??[]){
      const to=from+(c.end-c.start)/c.speed;
      if(to>line.start&&from<line.end&&c.volume&&assets.find(a=>a.id===c.id)?.hasAudio){
        parts.push({id:c.id,speed:c.speed,volume:c.volume,
          start:c.start+Math.max(0,line.start-from)*c.speed,end:Math.min(c.end,c.start+(line.end-from)*c.speed)});
      }
      from=to;
    }
    if(parts.length)return parts;
    const musicAsset=plan.music&&(plan.volume??1)>0?assets.find(a=>a.id===plan.music):null;
    if(musicAsset){
      const dur=Number.isFinite(musicAsset.duration)&&musicAsset.duration>0?musicAsset.duration:line.end;
      const span=Math.max(0,line.end-line.start);
      const offset=Number(plan.musicStart)||0;
      const start=dur>0?(offset+line.start)%dur:Math.max(0,offset+line.start);
      const end=Math.min(dur,start+span);
      if(end>start)return [{id:musicAsset.id,speed:1,volume:plan.volume??1,start,end}];
    }
    return [];
  }
  function play(line,btn){
    const toggle=owner===btn;
    stop();
    if(toggle)return;
    const parts=resolveParts(line);
    if(!parts.length)return toast(msg('这段没有可试听的原声'));
    pause?.();
    owner=btn;showPlayback(owner,true);
    function next(){
      const part=parts.shift();
      if(!part||!panel.isConnected)return stop();
      const el=current=new Audio(url(part.id));
      el.volume=Math.min(1,part.volume);
      el.playbackRate=part.speed;
      function tick(){
        if(current!==el)return;
        if(!panel.isConnected||!panel.open)return stop();
        if(el.currentTime>=part.end||el.ended){el.pause();next();return}
        frame=requestAnimationFrame(tick);
      }
      const failPlay=()=>{if(current===el){stop();toast(msg('这段原声无法直接播放，请用试播核对'))}};
      const begin=()=>{
        if(current!==el)return;
        if(part.start>0){
          try{el.currentTime=part.start}catch{}
        }
        el.play().then(tick).catch(failPlay);
      };
      el.addEventListener('error',failPlay,{once:true});
      if(el.readyState>=1)begin();
      else el.addEventListener('loadedmetadata',begin,{once:true});
    }
    next();
  }
  return {stop,play};
}

export async function editScriptLineDialog({state,line,start,end,text,target='subtitle',change,running}){
  if(running)return;
  const plan=state?.plan??{};
  const narr=plan.narration;
  const narrIndex=target==='narration'?(narr?.cues?.[line-1]?line-1:-1)
    :(narr&&plan.subtitle===narr.subtitleId&&narr.cues?.[line-1]?line-1:-1);
  const canRegen=narrIndex>=0;
  const range=start!=null&&end!=null?' · '+sec(start)+'–'+seconds(end):'';
  const answer=await formDialog(
    msg`编辑第 ${line} 句`+range,
    [
      {type:'static',text:canRegen
        ?msg('仅改文字会保留当前音频；重配旁白将沿用当前引擎与音色按原时间窗重新生成，均可一步撤销。')
        :msg('仅更新字幕与文稿文字，不改动原声；可一步撤销。')},
      {name:'text',label:msg('文稿内容'),type:'textarea',value:text??'',required:true}
    ],
    canRegen?msg('改文字并重配 A2 旁白'):msg('保存文字'),
    canRegen?{extraActions:[{label:msg('仅改文字'),value:'text'}]}:{}
  );
  if(!answer)return;
  const nextText=String(answer.text??'').replace(/\s*\r?\n\s*/g,' ').trim();
  if(!nextText)return toast(msg('请输入旁白文案'));
  const textOnly=!canRegen||answer._action==='text';
  if(textOnly){
    if(nextText===String(text??'').trim())return;
    await change('editLine',{line,text:nextText,target});
    return;
  }
  const engine=['kokoro','edge-tts'].includes(narr.engine)?narr.engine:['macos-say','windows-sapi','system'].includes(narr.engine)?'system':'auto';
  const cues=narr.cues.map((q,i)=>({start:q.start,end:q.end,text:i===narrIndex?nextText:q.text}));
  const voice=typeof narr.voice==='string'&&narr.voice.trim()&&engine!=='auto'?narr.voice.trim():(engine==='auto'&&typeof narr.voice==='string'&&narr.voice.trim()?narr.voice.trim():undefined);
  await change('narration',{
    action:'generate',engine,...(voice&&{voice}),cues,
    volume:narr.volume,duckDb:narr.duckDb,enabled:narr.enabled
  });
}

export function scriptPanel({state,url,send,change,open,onToggle,pause}){
  const {plan,revision,job}=state;
  const running=job?.state==='running';
  const id='script-'+(++panelId)+'-';
  const count=h('span',{class:'script-count'});
  const panel=h('details',{class:'ed-script script-panel',open},
    h('summary',{},msg('按文稿剪辑'),count));
  const audio=audition(panel,state,url,pause);
  if(running)panel.append(h('p',{class:'small muted',text:msg('当前任务完成后即可编辑文稿。')}));
  let ready=false;
  async function load(){
    if(ready||running)return;
    ready=true;
    if(!plan.subtitle){
      const can=plan.clips.some(c=>c.volume&&state.assets.find(a=>a.id===c.id)?.hasAudio);
      const language=h('select',{'aria-label':msg('转写语言')},[['zh',msg('中文')],['auto',msg('自动识别')],['en',msg('英文')]].map(([value,text])=>h('option',{value,text})));
      panel.append(h('p',{class:'small muted',text:msg('在「素材」里选用 SRT 字幕，或将带原声的视频加入时间线后在本机转写。')}),
        engineSetup('whisper',null,{compact:true}),h('div',{class:'ed-bar'},
          language,button(msg('本机转写'),()=>change('transcribe',{language:language.value}),!can,'small')),
        h('p',{class:'small muted',text:msg('转写文字默认只用于剪辑。')}));
      return;
    }
    try{
      const data=await send('script',{count:120});
      if(data.revision!==revision){panel.append(msg('时间线已变化，请刷新。'));return}
      if(!data.total){panel.append(msg('当前时间线内没有字幕，请检查时间码。'));return}
      const selected=new Set();
      const search=h('input',{type:'search',placeholder:msg('搜索文稿'),'aria-label':msg('搜索文稿'),oninput:render});
      const list=h('div',{class:'script-lines'});
      const hint=h('span',{class:'small muted',text:msg('先试听，再勾选要剪掉的句子。')});
      const clear=button(msg('清空选择'),()=>{selected.clear();render()},false,'vs-icon-btn');
      const cut=button(msg('剪掉选中句'),async()=>{
        audio.stop();
        const lines=[...selected].sort((a,b)=>a-b);
        if(await confirmDialog(msg`剪掉 ${lines.length} 句`,msg`将同步剪掉第 ${lines.join('、')} 句的画面和原声，剩余字幕跟随剪辑。可整组撤销。`,msg('确认剪掉'))){
          change('cutLines',{lines});
        }
      },true,'primary small');
      const actions=h('div',{class:'script-actions','aria-live':'polite'},hint,clear,cut);
      function update(){
        hint.hidden=!!selected.size;
        clear.hidden=cut.hidden=!selected.size;
        cut.disabled=!selected.size;
        cut.textContent=msg`剪掉 ${selected.size} 句`;
      }
      function render(){
        audio.stop();
        const rows=data.lines.filter(c=>c.text.toLowerCase().includes(search.value.toLowerCase().trim()));
        count.textContent=(rows.length===data.total?'':rows.length+' / ')+data.total+msg(' 句');
        list.replaceChildren(...rows.map(c=>{
          const input=h('input',{type:'checkbox',id:id+c.line,checked:selected.has(c.line),onchange:()=>{
            if(input.checked)selected.add(c.line);else selected.delete(c.line);
            update();
          }});
          const edit=button(msg('编辑'),()=>{
            audio.stop();
            editScriptLineDialog({state,line:c.line,start:c.start,end:c.end,text:c.text,target:'subtitle',change,running});
          },running,'vs-icon-btn script-edit');
          edit.setAttribute('aria-label',msg`编辑第 ${c.line} 句`);
          const listen=button('',e=>audio.play(c,e.currentTarget),false,'vs-icon-btn script-listen');
          listen.setAttribute('aria-label',msg`试听第 ${c.line} 句`);
          showPlayback(listen,false);
          return h('div',{class:'script-row'},
            h('label',{class:'script-time'},input,h('span',{},c.line+' · '+sec(c.start)+'–',h('wbr'),h('span',{class:'script-time-end'},seconds(c.end)))),
            h('div',{class:'script-row-actions'},edit,listen),
            h('label',{class:'script-copy',for:input.id},c.text,
              c.suggestion||c.review?h('small',{class:c.suggestion?'ed-suggest':'muted',text:c.suggestion||c.review}):null));
        }));
        if(!rows.length)list.append(msg('没有匹配的句子'));
        update();
      }
      panel.append(h('div',{class:'script-search'},icon('search'),search));
      if(data.suggested.length)panel.append(button(msg`选中建议剪掉的 ${data.suggested.length} 句`,()=>{
        selected.clear();search.value='';data.suggested.forEach(i=>selected.add(i));render();
      },false,'small script-suggest'));
      panel.append(actions,list);
      render();
    }catch(e){ready=false;showError(e)}
  }
  panel.ontoggle=()=>{onToggle(panel.open);if(panel.open)load();else audio.stop()};
  if(open)load();
  return panel;
}

// Shared by the specialty tab and the transcript tab. Drafts stay in this Studio.
export function brandPanel({state,ui,send,perform,onState,captions=false,running}){
  const plan=state.plan;
  const box=h('details',{class:'ed-script ed-narration ed-brand',open:ui.open??false},
    h('summary',{},captions?msg('智能字幕'):msg('品牌宣传片')));
  box.ontoggle=()=>{ui.open=box.open};
  const form=h('fieldset',{class:'vs-insp-form narration-editor',disabled:running});
  box.append(form);
  const field=(name,el)=>form.appendChild(h('label',{class:'narration-field'},name,el));
  const inputs={};
  function control(key,name,initial,options,tag='input'){
    const el=options?h('select',{},options.map(([value,text])=>h('option',{value,text}))):h(tag,{});
    el.value=ui[key]??initial;
    el.oninput=()=>{ui[key]=el.value;ui.receipt=null;preview.replaceChildren();generate.disabled=true};
    inputs[key]=el;field(name,el);return el;
  }
  const preview=h('div',{class:'small muted','aria-live':'polite'});
  const generate=button(msg('生成宣传片'),async()=>{
    if(!ui.receipt)return;
    const replace=Boolean(plan.clips.length||plan.music||plan.subtitle||plan.narration||plan.layers?.length||plan.motionOverlays?.length||plan.sfxCues?.length||plan.callouts?.length);
    if(replace&&!await confirmDialog(msg('替换当前编排'),msg('保留素材与已导出版本。可撤销本次替换。'),msg('替换当前编排'),{danger:true}))return;
    await perform(async()=>{
      const next=await send('promo',{...ui.receipt,action:'generate',replace});
      ui.receipt=null;onState(next);
    });
  },true,'small primary');
  if(captions){
    const list=state.assets.filter(a=>a.kind==='subtitle');
    if(!list.length){form.append(h('p',{text:msg('请先导入 SRT 或生成旁白。')}));return box}
    const old=plan.captionStyle?.preset?.startsWith('brand_')?plan.captionStyle:{};
    const source=control('source',msg('字幕来源'),plan.subtitle||plan.narration?.subtitleId||list[0].id,list.map(a=>[a.id,a.name]));
    const preset=control('preset',msg('字幕样式'),old.preset??'brand_gold',[['brand_gold',msg('墨绿金')],['brand_ice',msg('深蓝青')],['brand_paper',msg('暖白纸')]]);
    const position=control('position',msg('字幕位置'),old.position??'auto',[['auto',msg('自动避让')],['bottom',msg('底部安全区')],['top',msg('顶部')],['lower_third',msg('下三分之一')]]);
    const words=control('words',msg('高亮词（留空自动选择）'),old.emphasisWords?.join('，')??'');
    form.append(button(msg('应用智能字幕'),()=>perform(async()=>{
      const captionStyle={preset:preset.value,position:position.value,avoid:old.avoid,emphasisWords:words.value.split(/[,，\n]/).map(w=>w.trim()).filter(Boolean)};
      onState(await send('patch',{changes:[{op:'settings',subtitle:source.value,subtitleMode:source.value===plan.subtitle?plan.subtitleMode??'follow':'fixed',burnCaptions:true,captionStyle}]}));
    }),false,'small primary'));
    return box;
  }
  const images=state.assets.filter(a=>a.kind==='image');
  control('brand',msg('品牌名称'),'');
  control('text',msg('宣传片文案'),'',null,'textarea');
  control('slogan',msg('品牌标语'),'');
  control('look',msg('视觉风格'),'jade',[['jade',msg('墨绿金')],['pulse',msg('深蓝青')],['paper',msg('暖白纸')]]);
  control('ratio',msg('画幅'),'16:9',['16:9','9:16','1:1'].map(k=>[k,k]));
  control('logo',msg('品牌标志'),'',[['',msg('使用首字')],...images.map(a=>[a.id,a.name])]);
  control('voice',msg('旁白'),'yes',[['yes',msg('本机配音')],['no',msg('仅字幕和音乐')]]);
  if(images.length)control('pictures',msg('展示图片'),'all',[['all',msg('按素材顺序')],['none',msg('仅文字')],...images.map(a=>[a.id,a.name])]);
  form.append(button(msg('预览编排'),async()=>{
    const {brand,text,slogan,look,ratio,logo,voice,pictures}=inputs;
    const spec={brand:brand.value,text:text.value,slogan:slogan.value,look:look.value,ratio:ratio.value,
      ...(logo.value&&{logoId:logo.value}),speak:voice.value==='yes',images:images.filter(a=>a.id!==logo.value&&(pictures.value==='all'||pictures.value===a.id)).slice(0,40).map(a=>a.id)};
    form.disabled=true;
    try{
      const {promo}=await send('promo',{...spec,action:'plan'});
      preview.replaceChildren(h('strong',{text:seconds(promo.duration)+' · '+promo.music+' · '+promo.bpm+' BPM'}),
        ...promo.shots.map((s,i)=>h('div',{text:(i+1)+' · '+seconds(s.start)+' – '+seconds(s.end)+'  '+s.title})));
      ui.receipt=spec;generate.disabled=false;
    }catch(e){showError(e)}finally{form.disabled=running}
  }),preview,generate);
  return box;
}
