import {h} from './dom.js';

const sec=x=>Math.round(x*1000)/1000;
const bar=(...nodes)=>h('div',{class:'ed-bar'},nodes);

// Single player for matched comparisons. A time in a window is never an asset time.
export function picturePanel({state,ui,button,choose,wrap,url,running,submit}){
  const preview=running&&state.job.kind==='picture'?null:state.picturePreview;
  if(ui.revision!==state.revision){ui.revision=state.revision;ui.selection=null}
  const selection=ui.selection??preview;
  const panel=h('details',{class:'ed-timeline ed-picture',open:!!preview||!!ui.open},
    h('summary',{text:preview?'只换画面 · 试片已就绪':'只换画面 · 保留底版声音和字幕'}));
  panel.ontoggle=()=>{ui.open=panel.open};
  const form=h('div',{class:'ed-picture-form'});
  const videos=state.assets.filter(a=>a.kind==='video');
  const versions=state.outputs.filter(o=>o.revision===state.revision&&o.variant?.story?.groupToken);
  const batchIds=[...new Set(versions.map(o=>o.batch))];
  function setup(batch){
    const group=versions.filter(o=>o.batch===batch);
    const prior=selection&&(selection.batch??'')===(batch??'')?selection:null;
    const options=group.map((o,i)=>['v'+i,'第 '+(i+1)+' 版 · '+sec(o.duration)+' 秒']);
    const assets=videos.map(a=>[a.id,a.name]);
    const base=choose([['timeline','当前时间线'],...options],prior?.base.version?'v'+(prior.base.version-1):prior?'timeline':batch?'v0':'timeline',update);
    const source=choose([...options,...assets],prior?.source.version?'v'+(prior.source.version-1):prior?.source.assetId??options[1]?.[0]??videos.find(v=>v.id!==state.plan.clips[0]?.id)?.id??assets[0]?.[0],()=>{at.value=0;load()});
    const number=value=>h('input',{type:'number',min:0,step:.001,value,oninput:update});
    const start=number(prior?.range[0]??0),end=number(prior?.range[1]??Math.min(2,batch?group[0].duration:state.duration)),at=number(prior?.source.at??0);
    const player=h('video',{controls:true,muted:true,playsInline:true,preload:'metadata','aria-label':'来源画面定位'});
    const description=h('p',{class:'small'});
    const ref=key=>key.startsWith('v')?group[Number(key.slice(1))]:videos.find(v=>v.id===key);
    function load(){
      player.onloadedmetadata=()=>{if(at.valueAsNumber>0)player.currentTime=at.valueAsNumber};
      player.src=url(ref(source.value).id);
      update();
    }
    function update(){
      const a=start.valueAsNumber,b=end.valueAsNumber,t=at.valueAsNumber;
      const length=base.value==='timeline'?state.duration:ref(base.value).duration;
      const limit=ref(source.value).duration;
      const gap=sec(t+b-a-limit);
      const invalid=!(a>=0&&b>a&&b<=length&&t>=0);
      description.textContent=invalid?'请在底版 0–'+sec(length)+' 秒内选择有效范围，并设置来源起点。':
        gap>0?'来源还缺 '+gap+' 秒。请选择更早的起点或更长的素材。':
        '底版 '+a+'–'+b+' 秒换为来源 '+t+'–'+sec(t+b-a)+' 秒。原声、配乐、字幕和总时长沿用底版。';
      windowButton.disabled=fullButton.disabled=running||invalid||gap>0;
    }
    function request(preview){
      const version=key=>Number(key.slice(1))+1;
      const args={preview,...(batch&&{batch}),change:{kind:'picture',
        base:base.value==='timeline'?{timeline:true}:{version:version(base.value)},
        range:[start.valueAsNumber,end.valueAsNumber],
        source:{...(source.value.startsWith('v')?{version:version(source.value)}:{assetId:source.value}),at:at.valueAsNumber}}};
      ui.selection={...args.change,batch};ui.batch=batch;
      return submit('recut',args);
    }
    const windowButton=button('试播这段',()=>request('window'),running,'primary');
    const fullButton=button('试播全片',()=>request('full'),running);
    at.onchange=()=>{if(Number.isFinite(at.valueAsNumber))player.currentTime=at.valueAsNumber};
    const chooser=batchIds.length?wrap('来源批次',choose([['','仅素材库'],...batchIds.map((id,i)=>[id,'第 '+(i+1)+' 组'])],batch??'',setup)):null;
    form.replaceChildren(h('div',{},bar(chooser,wrap('底版',base)),bar(wrap('开始秒数',start),wrap('结束秒数',end)),
      wrap('换入画面',source),bar(wrap('来源起点',at),button('取播放头位置',()=>{at.value=sec(player.currentTime);update()})),
      description,bar(windowButton,fullButton)),player);
    load();
  }
  const initial=ui.batch??selection?.batch;
  if(videos.length)setup(batchIds.includes(initial)?initial:null);
  else form.append('请先导入视频。');
  panel.append(form);
  if(preview){
    const {previewId,windows,range}=preview;
    const player=h('video',{controls:true,playsInline:true,preload:'metadata','aria-label':'换画对照'});
    const label=h('strong');
    let current=windows[0],role='candidate';
    function show(w,next,time=0){
      const resume=!player.paused;
      current=w;role=next;
      label.textContent=(role==='candidate'?'换画后':'底版')+' · '+w.start+'–'+w.end+' 秒';
      player.onloadedmetadata=()=>{
        player.currentTime=Math.max(0,Math.min(time,player.duration-.01));
        if(resume)player.play().catch(()=>{});
      };
      player.src=url(w[next].id);
    }
    const joins=windows.flatMap(w=>w.joins.map(j=>button((j.at===range[0]?'进入':'退出')+' · '+j.at+' 秒',
      ()=>show(w,role,Math.max(0,j.local-.6)))));
    panel.append(h('p',{text:'待应用 · '+range.join('–')+' 秒 ← '+(preview.source.version?'第 '+preview.source.version+' 版':videos.find(v=>v.id===preview.source.assetId)?.name)+
        ' '+preview.source.at+'–'+preview.sourceEnd+' 秒 · '+(preview.base.version?'底版为第 '+preview.base.version+' 版':'当前时间线')+
      (preview.middleUnseen?' · 仅预览两端，中段未试播':'')}),
      bar(label,button('看底版',()=>show(current,'original',player.currentTime)),button('看换画后',()=>show(current,'candidate',player.currentTime)),joins),
      player,bar(button('应用换画',()=>submit('adopt',{previewId}),running,'primary'),button('放弃试片',()=>submit('discard',{previewId}),running)));
    show(current,role);
  }
  return {panel,open:batch=>{
    if(videos.length)setup(batch);
    ui.batch=batch;ui.open=true;panel.open=true;panel.scrollIntoView({block:'start'});
  }};
}
