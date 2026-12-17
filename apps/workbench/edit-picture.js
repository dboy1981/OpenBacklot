import { msg } from './i18n.js';
import {h} from './dom.js';

const sec=x=>Math.round(x*1000)/1000;
const bar=(...nodes)=>h('div',{class:'ed-bar'},nodes);

// Single player for matched comparisons. A time in a window is never an asset time.
export function picturePanel({state,ui,button,choose,wrap,url,running,submit}){
  const preview=running&&state.job.kind==='picture'?null:state.picturePreview;
  if(ui.revision!==state.revision){ui.revision=state.revision;ui.selection=null}
  let selection=ui.selection??preview;
  const panel=h('details',{class:'ed-timeline ed-picture',open:!!preview||!!ui.open},
    h('summary',{text:preview?msg('只换画面 · 试片已就绪'):msg('只换画面 · 保留底版声音和字幕')}));
  panel.ontoggle=()=>{ui.open=panel.open};
  const form=h('div',{class:'ed-picture-form'});
  const videos=state.assets.filter(a=>a.kind==='video');
  const versions=state.outputs.filter(o=>o.revision===state.revision&&o.variant?.story?.groupToken);
  const batchIds=[...new Set(versions.map(o=>o.batch))];
  function setup(batch){
    const group=versions.filter(o=>o.batch===batch);
    const prior=selection&&(selection.batch??'')===(batch??'')?selection:null;
    const options=group.map((o,i)=>['v'+i,msg`第 ${i+1} 版 · `+sec(o.duration)+msg(' 秒')]);
    const assets=videos.map(a=>[a.id,a.name]);
    const base=choose([['timeline',msg('当前时间线')],...options],prior?.base.version?'v'+(prior.base.version-1):prior?'timeline':batch?'v0':'timeline',update);
    const source=choose([...options,...assets],prior?.source.version?'v'+(prior.source.version-1):prior?.source.assetId??options[1]?.[0]??videos.find(v=>v.id!==state.plan.clips[0]?.id)?.id??assets[0]?.[0],()=>{at.value=0;load()});
    const number=value=>h('input',{type:'number',min:0,step:.001,value,oninput:update});
    const start=number(prior?.range[0]??0),end=number(prior?.range[1]??Math.min(2,batch?group[0].duration:state.duration)),at=number(prior?.source.at??0);
    const player=h('video',{controls:true,muted:true,playsInline:true,preload:'metadata','aria-label':msg('来源画面定位')});
    const description=h('p',{class:'small'});
    const syncNote=h('div',{class:'small muted'});
    const ref=key=>key.startsWith('v')?group[Number(key.slice(1))]:videos.find(v=>v.id===key);
    const fill=h('span'),rail=h('div',{class:'ed-picture-range','aria-hidden':true},fill);
    const lengthOf=()=>base.value==='timeline'?state.duration:ref(base.value).duration;
    const timeAt=e=>{
      const box=rail.getBoundingClientRect();
      return sec(Math.max(0,Math.min(1,(e.clientX-box.left)/box.width))*lengthOf());
    };
    let anchor;
    rail.onpointerdown=e=>{
      if(running||!e.isPrimary||e.button!==0)return;
      rail.setPointerCapture(e.pointerId);
      const t=timeAt(e),epsilon=lengthOf()*12/rail.clientWidth;
      const a=start.valueAsNumber,b=end.valueAsNumber;
      anchor=Math.abs(t-a)<epsilon?b:Math.abs(t-b)<epsilon?a:t;
    };
    rail.onpointermove=e=>{
      if(anchor===undefined||!rail.hasPointerCapture(e.pointerId))return;
      const t=timeAt(e);
      if(t===anchor)return;
      start.value=Math.min(anchor,t);end.value=Math.max(anchor,t);update();
    };
    rail.onlostpointercapture=()=>{anchor=undefined};
    function load(){
      player.onloadedmetadata=()=>{if(at.valueAsNumber>0)player.currentTime=at.valueAsNumber};
      player.src=url(ref(source.value).id);
      update();
    }
    function update(){
      const a=start.valueAsNumber,b=end.valueAsNumber,t=at.valueAsNumber;
      const length=lengthOf();
      fill.style.left=(length&&a>=0?Math.min(100,a/length*100):0)+'%';
      fill.style.width=(length&&b>a&&a>=0?Math.max(0,(Math.min(length,b)-a)/length*100):0)+'%';
      const limit=ref(source.value).duration;
      const gap=sec(t+b-a-limit);
      const invalid=!(a>=0&&b>a&&b<=length&&t>=0);
      description.textContent=invalid?msg('请在底版 0–')+sec(length)+msg(' 秒内选择有效范围，并设置来源起点。'):
        gap>0?msg('来源还缺 ')+gap+msg(' 秒。请选择更早的起点或更长的素材。'):
        msg('底版 ')+a+'–'+b+msg(' 秒换为来源 ')+t+'–'+sec(t+b-a)+msg(' 秒。原声、配乐、字幕和总时长沿用底版。');
      windowButton.disabled=fullButton.disabled=running||invalid||gap>0;
      syncButton.hidden=base.value!=='timeline'||source.value.startsWith('v')||videos.length<2;
      syncButton.disabled=running||!(a>=0&&b>a&&b<=length)||!ref(source.value).hasAudio;
      syncNote.hidden=syncButton.hidden;
      syncNote.textContent=ref(source.value).hasAudio?msg('两路录到相同声音时，可自动计算来源起点。'):msg('来源没有音轨，请手动设置起点。');
    }
    function request(preview,sync=false){
      const version=key=>Number(key.slice(1))+1;
      const args={preview,...(batch&&{batch}),change:{kind:'picture',
        base:base.value==='timeline'?{timeline:true}:{version:version(base.value)},
        range:[start.valueAsNumber,end.valueAsNumber],
        source:{...(source.value.startsWith('v')?{version:version(source.value)}:{assetId:source.value}),at:at.valueAsNumber}}};
      ui.selection={...args.change,batch};ui.batch=batch;
      if(sync)args.change.source={assetId:source.value,sync:true};
      return submit('recut',args);
    }
    const windowButton=button(msg('试播这段'),()=>request('window'),running,'primary');
    const syncButton=button(msg('按原声对齐并试播'),()=>request('window',true),running);
    const fullButton=button(msg('试播全片'),()=>request('full'),running);
    at.onchange=()=>{if(Number.isFinite(at.valueAsNumber))player.currentTime=at.valueAsNumber};
    const chooser=batchIds.length?wrap(msg('来源批次'),choose([['',msg('仅素材库')],...batchIds.map((id,i)=>[id,msg`第 ${i+1} 组`])],batch??'',setup)):null;
    form.replaceChildren(h('div',{},bar(chooser,wrap(msg('底版'),base)),
      h('span',{class:'small muted',text:msg('在底版时间线上拖选区间，也可输入秒数')}),rail,bar(wrap(msg('开始秒数'),start),wrap(msg('结束秒数'),end)),
      wrap(msg('换入画面'),source),bar(wrap(msg('来源起点'),at),button(msg('取播放头位置'),()=>{at.value=sec(player.currentTime);update()})),
      description,syncNote,bar(windowButton,syncButton,fullButton)),player);
    load();
  }
  const initial=ui.batch??selection?.batch;
  if(videos.length)setup(batchIds.includes(initial)?initial:null);
  else form.append(msg('请先导入视频。'));
  panel.append(form);
  if(ui.warning)panel.append(h('p',{role:'status',text:ui.warning+(preview?msg(' 下方为上一次试片。'):'')}));
  if(preview?.sync)panel.append(h('p',{class:'small',text:msg('按原声对齐 · 另一机位偏移 ')+preview.sync.offsetSeconds+msg(' 秒 · ')+preview.sync.windows+msg(' 段吻合')}));
  if(preview){
    const {previewId,windows,range}=preview;
    const player=h('video',{controls:true,playsInline:true,preload:'metadata','aria-label':msg('换画对照')});
    const label=h('strong');
    let current=windows[0],role='candidate';
    function show(w,next,time=0){
      const resume=!player.paused;
      current=w;role=next;
      label.textContent=(role==='candidate'?msg('换画后'):msg('底版'))+' · '+w.start+'–'+w.end+msg(' 秒');
      player.onloadedmetadata=()=>{
        player.currentTime=Math.max(0,Math.min(time,player.duration-.01));
        if(resume)player.play().catch(()=>{});
      };
      player.src=url(w[next].id);
    }
    const joins=windows.flatMap(w=>w.joins.map(j=>button((j.at===range[0]?msg('进入'):msg('退出'))+' · '+j.at+msg(' 秒'),
      ()=>show(w,role,Math.max(0,j.local-.6)))));
    panel.append(h('p',{text:msg('待应用 · ')+range.join('–')+msg(' 秒 ← ')+(preview.source.version?msg`第 ${preview.source.version} 版`:videos.find(v=>v.id===preview.source.assetId)?.name)+
        ' '+preview.source.at+'–'+preview.sourceEnd+msg(' 秒 · ')+(preview.base.version?msg('底版为第 ')+preview.base.version+msg(' 版'):msg('当前时间线'))+
      (preview.middleUnseen?msg(' · 仅预览两端，中段未试播'):'')}),
      bar(label,button(msg('看底版'),()=>show(current,'original',player.currentTime)),button(msg('看换画后'),()=>show(current,'candidate',player.currentTime)),joins),
      player,bar(button(msg('应用换画'),()=>submit('adopt',{previewId}),running,'primary'),button(msg('放弃试片'),()=>submit('discard',{previewId}),running)));
    show(current,role);
  }
  return {panel,open:(batch,entry)=>{
    if(entry)selection=ui.selection=entry;
    if(videos.length)setup(batch);
    ui.batch=batch;ui.open=true;panel.open=true;panel.scrollIntoView({block:'start'});
  }};
}
