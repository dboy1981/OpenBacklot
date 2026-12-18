import { msg } from './i18n.js';
import {engineSetup} from './engine-setup.js';
import {h,icon,showError,confirmDialog,toast} from './dom.js';

const seconds=n=>Number(n.toFixed(3))+msg(' 秒');
const button=(text,onclick,disabled=false,cls='')=>h('button',{type:'button',text,onclick,disabled,class:cls});
let panelId=0;

// The narration master is pinned to the finished cut, independently of the
// transcript used for trimming. Only send IDs belonging to this project.
export function narrationPanel({state,ui,url,change,render,pause}) {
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
  let player;
  panel.ontoggle=()=>{ui.open=panel.open;if(!panel.open)player?.pause()};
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
    if(wav)player=h('audio',{controls:true,preload:'none',src:url(wav.id),onplay:pause,'aria-label':msg('单独试听旁白')});
    panel.append(h('div',{class:'narration-listen'},
      h('strong',{class:'small',text:[msg('单独试听旁白'),track.engine,track.voice].filter(Boolean).join(' · ')}),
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
  const priorEngine=track?.engine==='kokoro'?'kokoro':['macos-say','windows-sapi','system'].includes(track?.engine)?'system':'auto';
  const engine=select([['auto',msg('自动选择')],['system',msg('系统语音')],['kokoro','Kokoro']],draft.engine??priorEngine,id=>{draft.engine=id});
  const voice=h('input',{type:'text',maxlength:80,value:draft.voice??track?.voice??'',placeholder:msg('默认音色'),oninput:e=>{draft.voice=e.target.value}});
  const generate=button(track?msg('重新生成并替换旁白'):msg('在本机生成旁白'),async()=>{
    const args={action:'generate',engine:engine.value};
    const name=voice.value.trim();
    if(name){
      if(!/^[\p{L}\p{N}_][\p{L}\p{N}\p{M} _.()-]{0,79}$/u.test(name))return toast(msg('请填写音色名称，不要输入文件路径。'));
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
  const editor=h('div',{class:'narration-editor'},field(msg('文案来源'),source),textField,
    field(msg('本机语音引擎'),engine),field(msg('音色'),voice),generate,pending);
  if(!available)form.append(hint(msg('请先将视频或图片加入时间线。')));
  if(track){
    const replace=h('details',{class:'ed-script',open:ui.replace},h('summary',{text:msg('更换旁白')}),editor);
    replace.ontoggle=()=>{ui.replace=replace.open};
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
  function play(line,btn){
    const toggle=owner===btn;
    stop();
    if(toggle)return;
    let from=0;
    const parts=[];
    for(const c of state.plan.clips){
      const to=from+(c.end-c.start)/c.speed;
      if(to>line.start&&from<line.end&&c.volume&&state.assets.find(a=>a.id===c.id)?.hasAudio){
        parts.push({id:c.id,speed:c.speed,volume:c.volume,
          start:c.start+Math.max(0,line.start-from)*c.speed,end:Math.min(c.end,c.start+(line.end-from)*c.speed)});
      }
      from=to;
    }
    if(!parts.length)return toast(msg('这段没有可试听的原声'));
    pause?.();
    owner=btn;showPlayback(owner,true);
    function next(){
      const part=parts.shift();
      if(!part||!panel.isConnected)return stop();
      const el=current=new Audio(url(part.id));
      el.volume=Math.min(1,part.volume);
      el.playbackRate=part.speed;
      el.currentTime=part.start;
      function tick(){
        if(current!==el)return;
        if(!panel.isConnected||!panel.open)return stop();
        if(el.currentTime>=part.end||el.ended){el.pause();next();return}
        frame=requestAnimationFrame(tick);
      }
      el.play().then(tick).catch(()=>{if(current===el){stop();toast(msg('这段原声无法直接播放，请用试播核对'))}});
    }
    next();
  }
  return {stop,play};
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
          const listen=button('',e=>audio.play(c,e.currentTarget),false,'vs-icon-btn script-listen');
          listen.setAttribute('aria-label',msg`试听第 ${c.line} 句`);
          showPlayback(listen,false);
          return h('div',{class:'script-row'},
            h('label',{class:'script-time'},input,h('span',{},c.line+' · '+c.start+'–',h('wbr'),seconds(c.end))),
            listen,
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
