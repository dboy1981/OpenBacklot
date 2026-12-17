import { msg } from './i18n.js';
import {engineSetup} from './engine-setup.js';
import {h,icon,showError,confirmDialog,toast} from './dom.js';

const seconds=n=>Number(n.toFixed(3))+msg(' 秒');
const button=(text,onclick,disabled=false,cls='')=>h('button',{type:'button',text,onclick,disabled,class:cls});
let panelId=0;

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
