import { msg } from './i18n.js';
import {engineSetup} from './engine-setup.js';
import {h,toast,showError,confirmDialog} from './dom.js';
import {lyricStyles,paintLyrics} from './lyric-motion.js';

export function lyricsPanel({state,send,url,button,choose,wrap,running,ui,refresh}){
  const sources=state.assets.filter(a=>a.hasAudio);
  const tracks=state.lyrics??[];
  const panel=h('details',{class:'ed-script ed-lyrics',open:!!ui.open},h('summary',{text:msg('智能歌词卡点')}));
  let checked=false;
  panel.ontoggle=()=>{
    ui.open=panel.open;
    if(!panel.open)player?.pause();
    else if(!checked&&sources.length&&!running){
      checked=true;
      panel.querySelector('summary').after(engineSetup('whisper',null,{compact:true}));
    }
  };
  let player;
  if(!sources.length){
    panel.append(h('p',{text:msg('先导入一首歌或带声音的视频。只用歌曲也能做歌词视频。')}));
    return panel;
  }
  if(running){panel.append(h('p',{text:state.job.step}));return panel}
  const options=sources.map(a=>[a.id,a.name]);
  const active=tracks.find(t=>t.id===(ui.track??state.activeLyrics));
  const audio=ui.audio??active?.audio??state.plan.music??sources[0].id;
  const area=h('textarea',{rows:4,value:ui.text??'',placeholder:msg('可留空自动识别，也可粘贴歌词或导入 LRC'),oninput:e=>{ui.text=e.target.value}});
  const pick=h('input',{type:'file',hidden:true,accept:'.txt,.lrc',onchange:async()=>{
    const file=pick.files[0];
    if(file){area.value=ui.text=await file.text();area.focus()}
  }});
  const separate=h('input',{type:'checkbox',checked:ui.separate===true,onchange:e=>{ui.separate=e.target.checked}});
  const source=choose(options,audio,id=>{ui.audio=id;if(active&&id!==active.audio&&area.value===ui.original)ui.text=area.value=''});
  const language=choose([['zh',msg('中文')],['en',msg('英文')],['auto',msg('自动识别')]],ui.language??'auto',v=>{ui.language=v});
  const editors=h('div',{class:'ly-editor'});
  const message=h('p',{class:'muted small',role:'status',text:msg('留空可在本机识别。已有校时优先复用，自动识别的字词和时间需要试听。')});
  const action=(name,fn,disabled=false,css='')=>button(name,async e=>{
    const el=e.currentTarget;el.disabled=true;
    try{await fn()}catch(err){showError(err)}finally{el.disabled=false}
  },disabled,css);
  const call=(action,extra)=>send('lyrics',{action,...extra});
  let pendingEdits=()=>false;
  const align=async(real=false,auto=false,preserveMotion=false,layerOnly=false)=>{
    if(pendingEdits())return toast(msg('请先保存逐词修改'));
    if(real&&!await confirmDialog(msg('重新对齐'),msg('同一歌曲、歌词和识别设置的校时结果会被替换，已导出的视频保留。'),msg('重新对齐')))return;
    const a=sources.find(v=>v.id===source.value);
    if((preserveMotion||layerOnly)&&(a.kind!=='video'||a.duration>96))return toast(msg('请选择 96 秒内的有声视频'));
    const same=active?.audio===a.id&&area.value===ui.original;
    const text=same&&(auto||active.draft)?'':area.value;
    const keep=auto&&same;
    const result=await call(auto?'auto':'analyze',{audio:a.id,text,language:language.value,separate:separate.checked,
      ...(auto&&{preserveMotion,layerOnly,style:ui.style??'pop',...(keep&&{id:active.id})}),
      realign:real,token:ui.token});
    ui.text=undefined;ui.bg=a.kind==='video'?a.id:'';
    ui.ratio=ui.bg&&a.width>=a.height?(a.width===a.height?'1:1':'16:9'):'9:16';
    ui.cover='auto';
    ui.open=true;ui.track=result.lyrics?.reused?result.lyrics.id:undefined;
    player?.pause();
    await refresh();
  };
  panel.append(h('div',{class:'ed-bar'},wrap(msg('歌曲或视频'),source),wrap(msg('歌词语言'),language),h('label',{},separate,msg(' 减弱伴奏'))),
    ...(sources.some(a=>a.kind==='video'&&a.duration<=96)?[h('p',{class:'small muted',text:msg('清晰卡点保留演唱时的原画面，间奏切到分屏，画面随人声变速。原速分屏只移动歌词，适合深色描边的黄白歌词。两者均支持 96 秒内视频。')})]:[]),
    area,h('div',{class:'ed-bar'},pick,action(msg('一键识别并出片'),()=>align(false,true),false,'primary'),...(sources.some(a=>a.kind==='video'&&a.duration<=96)?[action(msg('清晰卡点'),()=>align(false,true,true)),action(msg('原速分屏'),()=>align(false,true,false,true))]:[]),button(msg('导入 TXT / LRC'),()=>pick.click()),action(msg('对齐歌词'),()=>align()),
      ...(tracks.length?[action(msg('重新对齐'),()=>align(true))]:[])),message,editors);
  let scope=0;
  async function show(id){
    const nonce=++scope;
    player?.pause();
    const {lyrics:t}=await call('read',{id,count:3500,includeText:true});
    if(scope!==nonce)return;
    ui.track=t.id;ui.token=t.token;ui.original=t.text;
    const words=t.words;
    if(ui.text===undefined){area.value=ui.text=t.text;source.value=ui.audio=t.audio}
    const track=choose(tracks.map((x,i)=>[x.id,msg`第 ${i+1} 组 · `+sources.find(a=>a.id===x.audio)?.name+' · '+x.count+msg(' 词')]),id,
      next=>{
        if(pendingEdits()){track.value=id;return toast(msg('请先保存逐词修改'))}
        ui.text=ui.bg=ui.cover=ui.ratio=undefined;show(next).catch(showError)
      });
    const canvas=h('canvas',{width:720,height:166,'aria-label':msg('歌词动效预览')});
    const style=choose(Object.entries(lyricStyles),ui.style??'pop',v=>{ui.style=v;paint()});
    const selected=sources.find(a=>a.id===t.audio);
    const nativeRatio=selected?.width>=selected?.height?(selected.width===selected.height?'1:1':'16:9'):'9:16';
    const ratio=choose([['9:16',msg('竖屏')],['16:9',msg('横屏')],['1:1',msg('方形')]],ui.ratio??nativeRatio,v=>{ui.ratio=v;paint()});
    const bg=choose([['',msg('深蓝底色')],...state.assets.filter(a=>a.kind==='video'||a.kind==='image').map(a=>[a.id,a.name])],
      ui.bg??t.scan?.background??(t.draft&&sources.find(a=>a.id===t.audio)?.kind==='video'?t.audio:''),v=>{ui.bg=v;paint()});
    const mode=choose([['auto',msg('自动检测')],['off',msg('不覆盖')],['manual',msg('手动设置')]],ui.cover??'auto',v=>{
      ui.cover=v;manual.hidden=v!=='manual';paint();
    });
    const percent=(name,value,min,max)=>h('input',{type:'number',min,max,step:.1,value,'aria-label':name,style:{width:'72px'}});
    const center=percent(msg('中心高度百分比'),Math.round((ui.center??t.scan?.center??.55)*1000)/10,3,97);
    const height=percent(msg('覆盖高度百分比'),Math.round((ui.height??t.scan?.height??.2)*1000)/10,6,40);
    const manual=h('span',{hidden:mode.value!=='manual'},msg('中心 % '),center,msg(' 高度 % '),height);
    const scanText={detected:msg('检测到画面原词，自动模式将覆盖该区域。'),unavailable:msg('本机未能检测原词，可手动设置覆盖区域。'),uncertain:msg('未确认原词位置，自动模式不遮挡画面。')};
    player=h('audio',{controls:true,preload:'metadata',src:url(t.audio)});
    const local=player;
    let stop=Infinity,raf;
    function paint(){
      const w=ratio.value==='16:9'?1280:720;
      if(canvas.width!==w){canvas.width=w;canvas.height=w===1280?194:166}
      paintLyrics(canvas,words,style.value,local.currentTime,mode.value==='manual'||(mode.value==='auto'&&
        t.scan?.background===bg.value&&t.scan.status==='detected'&&(!t.scan.until||local.currentTime<t.scan.until)));
    }
    function tick(){
      if(!canvas.isConnected||local!==player){local.pause();return}
      if(local.currentTime>=stop){stop=Infinity;local.pause()}
      paint();
      if(!local.paused)raf=requestAnimationFrame(tick);
    }
    local.onplay=()=>{cancelAnimationFrame(raf);tick()};
    local.onpause=()=>{cancelAnimationFrame(raf);stop=Infinity};
    local.onseeked=paint;
    const list=h('div',{class:'ly-words'});
    const changes=new Map();pendingEdits=()=>changes.size;
    const review=h('input',{type:'checkbox',onchange:drawWords});
    const status=h('span',{class:'small muted'});
    const field=(word,key)=>h('input',{type:'number',min:0,step:.01,value:word[key],'aria-label':word.text+(key==='start'?msg('开始秒'):msg('结束秒')),
      onchange:e=>{
        if(!Number.isFinite(e.target.valueAsNumber)){e.target.value=word[key];return}
        word[key]=e.target.valueAsNumber;
        changes.set(word.index,word);status.textContent=changes.size+msg(' 词未保存');paint();
      }});
    function drawWords(){
      list.replaceChildren();
      for(const word of words){
        if(review.checked&&!word.review)continue;
        const play=async()=>{
          local.currentTime=Math.max(0,word.start-.3);stop=word.end+.3;await local.play();
        };
        const label=t.draft?h('input',{type:'text',title:word.heard?msg('原听写 ')+word.heard:undefined,value:word.text,maxLength:128,'aria-label':msg`第 ${word.index+1} 词`,oninput:e=>{
          word.text=e.target.value;changes.set(word.index,word);status.textContent=changes.size+msg(' 词未保存');paint();
        }}):word.text;
        list.append(h('div',{class:'ly-word'},h('span',{},label,word.review?msg(' · 待核对'):''),
          field(word,'start'),field(word,'end'),action(msg('试听'),play)));
      }
      if(!list.childNodes.length)list.append(h('p',{text:msg('没有待核对的词。')}));
    }
    async function save(){
      if(!changes.size)return;
      const {lyrics:r}=await call('correct',{id,token:t.token,changes:[...changes.values()].map(({index,start,end,text})=>
        ({index,start,end,...(t.draft&&{text})}))});
      if(t.draft){
        const lines=[];
        for(const w of words)lines[w.line]=(lines[w.line]??'')+w.text;
        if(area.value===t.text)area.value=ui.text=lines.join('\n');
        ui.original=t.text=lines.join('\n');
      }
      ui.token=t.token=r.token;
      for(const word of changes.values())word.review=false;
      changes.clear();status.textContent=msg('已保存 · ')+r.review+msg(' 词待核对');drawWords();
    }
    const render=async()=>{
      if(t.audio!==source.value||t.text!==area.value)return toast(msg('歌曲或歌词已更换，请先重新对齐'));
      await save();local.pause();
      const cover=mode.value==='manual'?{center:ui.center=center.valueAsNumber/100,height:ui.height=height.valueAsNumber/100}:mode.value;
      const result=await call('render',{id,token:t.token,style:style.value,ratio:ratio.value,background:bg.value||null,cover});
      if(result.lyrics?.reused)toast(msg('已复用相同动效的视频'));
      await refresh(result.lyrics?.output?.id);
    };
    drawWords();
    editors.replaceChildren(h('div',{class:'ed-bar'},wrap(msg('已保存时间轴'),track),wrap(msg('动效'),style),wrap(msg('画幅'),ratio),wrap(msg('背景素材'),bg)),
      h('div',{class:'ed-bar'},wrap(msg('原歌词'),mode),manual,h('span',{class:'small muted',text:scanText[t.scan?.status]??msg('自动检测仅适用于视频背景。')})),
      canvas,local,h('div',{class:'ed-bar'},h('label',{},review,msg(' 只看待核对')),status,action(msg('保存校时'),save),action(msg('导出歌词视频'),render,false,'primary')),
      h('p',{class:'small muted',text:msg('按原曲起止秒数校时。试听含前后各 0.3 秒。背景视频循环播放，导出保留原曲。')}),list);
    status.textContent=t.count+msg(' 词 · ')+t.review+msg(' 待核对')+(t.corrections?msg(' · 已按画面校正 ')+t.corrections+msg(' 处'):'');
  }
  if(active)show(active.id).catch(showError);
  return panel;
}
