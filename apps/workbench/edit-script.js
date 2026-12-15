import {engineSetup} from './engine-setup.js';
import {h,showError,confirmDialog,toast} from './dom.js';

const seconds=n=>Number(n.toFixed(3))+' 秒';
const button=(text,onclick,disabled=false,cls='')=>h('button',{type:'button',text,onclick,disabled,class:cls});

// Audition the selected sentence directly from source media. No render job
// or temporary export is necessary, even across several trimmed clips.
function audition(panel,state,url){
  let current,frame,owner;
  function stop(){
    cancelAnimationFrame(frame);
    if(current){current.pause();current.removeAttribute('src');current.load();current=null}
    if(owner){owner.textContent='试听';owner=null}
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
    if(!parts.length)return toast('这段没有可试听的原声');
    panel.closest('.ed-work')?.querySelectorAll('video,audio').forEach(el=>el.pause());
    owner=btn;btn.textContent='停止';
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
      el.play().then(tick).catch(()=>{if(current===el){stop();toast('这段原声无法直接播放，请用试播核对')}});
    }
    next();
  }
  return {stop,play};
}

export function scriptPanel({state,url,send,change,open,onToggle}){
  const {plan,revision,job}=state;
  const running=job?.state==='running';
  const panel=h('details',{class:'ed-script',open},
    h('summary',{text:'按文稿剪辑'+(plan.subtitle?' · 搜索、试听、剪掉整句':' · 导入 SRT 或本机转写')}));
  const audio=audition(panel,state,url);
  let ready=false;
  async function load(){
    if(ready||running)return;
    ready=true;
    if(!plan.subtitle){
      const can=plan.clips.some(c=>c.volume&&state.assets.find(a=>a.id===c.id)?.hasAudio);
      const language=h('select',{'aria-label':'转写语言'},[['zh','中文'],['auto','自动识别'],['en','英文']].map(([value,text])=>h('option',{value,text})));
      panel.append(engineSetup('whisper',null,{compact:true}),h('div',{class:'ed-bar'},h('span',{class:'small muted',text:'仅在本机识别视频原声。默认只用于剪辑，不把转写文字印到成片。'}),
        language,button('本机转写',()=>change('transcribe',{language:language.value}),!can)));
      return;
    }
    try{
      const data=await send('script',{count:120});
      if(data.revision!==revision){panel.append('时间线已变化，请刷新。');return}
      if(!data.total){panel.append('当前时间线内没有字幕，请检查时间码。');return}
      const selected=new Set();
      const search=h('input',{type:'search',placeholder:'搜索文稿','aria-label':'搜索文稿',oninput:render});
      const list=h('div',{class:'ed-lines'});
      const cut=button('剪掉选中句',async()=>{
        audio.stop();
        const lines=[...selected].sort((a,b)=>a-b);
        if(await confirmDialog('剪掉 '+lines.length+' 句','将同步剪掉第 '+lines.join('、')+' 句的画面和原声，剩余字幕跟随剪辑。可整组撤销。','确认剪掉')){
          change('cutLines',{lines});
        }
      },true,'primary');
      function update(){
        cut.disabled=!selected.size;
        cut.textContent=selected.size?'剪掉选中句 · '+selected.size:'剪掉选中句';
      }
      function render(){
        audio.stop();
        const rows=data.lines.filter(c=>c.text.toLowerCase().includes(search.value.toLowerCase().trim()));
        list.replaceChildren(...rows.map(c=>{
          const input=h('input',{type:'checkbox',checked:selected.has(c.line),onchange:()=>{
            if(input.checked)selected.add(c.line);else selected.delete(c.line);
            update();
          }});
          const listen=button('试听',e=>audio.play(c,e.currentTarget));
          return h('div',{class:'ed-line'},h('label',{},input,
            h('span',{class:'muted small',text:c.line+' · '+c.start+'–'+seconds(c.end)}),
            h('span',{},c.text,c.suggestion||c.review?h('small',{class:c.suggestion?'ed-suggest':'muted',text:c.suggestion||c.review}):null)),listen);
        }));
        if(!rows.length)list.append('没有匹配的句子');
        update();
      }
      panel.append(h('div',{class:'ed-bar'},search,h('span',{class:'muted small',text:data.total+' 句'}),
        button('选中建议项 · '+data.suggested.length,()=>{selected.clear();search.value='';data.suggested.forEach(i=>selected.add(i));render()},!data.suggested.length),
        button('清空选择',()=>{selected.clear();render()}),cut),list);
      render();
    }catch(e){ready=false;showError(e)}
  }
  panel.ontoggle=()=>{onToggle(panel.open);if(panel.open)load();else audio.stop()};
  if(open)load();
  return panel;
}
