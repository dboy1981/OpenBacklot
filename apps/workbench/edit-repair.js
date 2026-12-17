import { msg } from './i18n.js';
import {h,toast,showError,confirmDialog} from './dom.js';

function selectionBox(asset,clip,url,initial){
  const stage=h('div',{class:'ed-region'});
  const video=asset.kind==='video';
  const media=h(video?'video':'img',{src:url(asset.id),muted:true,playsinline:true,preload:'metadata',alt:msg('片段起始画面')});
  if(video)media.onloadedmetadata=()=>{media.currentTime=clip.start};
  const outline=h('div',{class:'ed-outline'});
  stage.append(media,outline);
  let region,start;
  function show(box){
    region=box;
    Object.assign(outline.style,{left:box.x*100+'%',top:box.y*100+'%',width:box.w*100+'%',height:box.h*100+'%'});
  }
  show(initial??{x:.3,y:.3,w:.4,h:.4});
  const point=e=>{
    const rect=stage.getBoundingClientRect();
    return [Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width)),Math.max(0,Math.min(1,(e.clientY-rect.top)/rect.height))];
  };
  stage.onpointerdown=e=>{start=point(e);stage.setPointerCapture(e.pointerId)};
  stage.onpointermove=e=>{
    if(!start)return;
    const [x,y]=point(e);
    show({x:Math.min(x,start[0]),y:Math.min(y,start[1]),w:Math.abs(x-start[0]),h:Math.abs(y-start[1])});
  };
  stage.onpointerup=stage.onpointercancel=()=>{start=null};
  return {stage,value:()=>({x:region.x,y:region.y,w:region.w,h:region.h})};
}

export function repairPanel({assets,clip,index,url,running,button,choose,wrap,preview,clear}){
  const asset=assets.find(a=>a.id===clip.id),video=asset.kind==='video';
  const fx=clip.fx??{};
  const panel=h('details',{class:'ed-script ed-repair'},h('summary',{text:msg`第 ${index} 段 · 局部修复与主体跟随`+(clip.fx?msg(' · 已应用'):'')}));
  const controls=h('fieldset',{class:'ed-bar',disabled:running});
  function flag(text,value,enabled=true){
    const input=h('input',{type:'checkbox',checked:!!value});
    if(enabled)controls.append(h('label',{class:'ed-toggle'},input,' '+text));
    return input;
  }
  const enhance=flag(msg('降噪锐化'),fx.enhance??!clip.fx);
  const stable=flag(msg('画面防抖'),fx.stabilize,video);
  const denoise=flag(msg('原声降噪'),fx.denoise??(!clip.fx&&asset.hasAudio),asset.hasAudio);
  const voice=choose([['',msg('保留原声')],['dialogue',msg('提取对白')],['center',msg('提取中置')],['side',msg('提取侧声')]],fx.voice,()=>{});
  if(asset.hasAudio)controls.append(wrap(msg('双声道分离'),voice));
  const match=choose([['',msg('不匹配')],...assets.filter(a=>a.id!==asset.id&&['video','image'].includes(a.kind)).map(a=>[a.id,a.name])],fx.match,()=>{});
  controls.append(wrap(msg('参考色彩'),match));
  const region=h('div',{hidden:true});
  let frame;
  const follow=flag(msg('跟随主体裁切'),fx.follow,video);
  const mask=choose([['',msg('不处理')],['blur',msg('局部模糊')],['brighten',msg('局部提亮')],['desaturate',msg('局部去色')]],fx.mask?.mode,update);
  controls.append(wrap(msg('区域处理'),mask));
  const track=flag(msg('跟踪选区'),fx.mask?.track,video);
  function update(){
    track.disabled=!mask.value;
    if(track.disabled)track.checked=false;
    region.hidden=!mask.value&&!follow.checked;
    if(!region.hidden&&!frame){
      frame=selectionBox(asset,clip,url,fx.mask??fx.follow);
      region.append(h('p',{class:'muted small',text:msg('在片段起始画面拖出矩形。跟踪最长 10 秒，遇到遮挡请分段。跟随裁切需有可裁空间。')}),frame.stage);
    }
  }
  follow.onchange=update;
  update();
  const actions=h('div',{class:'ed-bar'},button(msg('预览修复前后'),()=>{
    const effects={};
    if(enhance.checked)effects.enhance=true;
    if(stable.checked)effects.stabilize=true;
    if(denoise.checked)effects.denoise=true;
    if(voice.value)effects.voice=voice.value;
    if(match.value){effects.match=match.value;if(fx.amount!=null)effects.amount=fx.amount}
    if(follow.checked)effects.follow=frame.value();
    if(mask.value)effects.mask={...frame.value(),mode:mask.value,track:track.checked};
    if(!Object.keys(effects).length)return toast(msg('请选择修复方式'));
    preview(effects);
  },running,'primary'),clip.fx?button(msg('清除本段修复'),clear,running):null);
  panel.append(controls,region,actions,h('p',{class:'muted small',text:msg('生成两份独立试片，应用后才写入时间线。双声道分离效果取决于原始混音。')}));
  return panel;
}

export function batchPanel({state,running,button,send,run,label,select}){
  const b=state.qcBatch;
  const files=[...state.assets,...state.outputs].filter(a=>['audio','video','output'].includes(a.kind));
  const panel=h('details',{class:'ed-script'},h('summary',{text:msg('批量技术检查')+(b?' · '+b.processed+' / '+b.total+' · '+b.failed+msg(' 份失败'):'')}));
  const rows=h('div',{class:'ed-bar'});
  async function page(offset=0){
    try{
      const result=offset===0?b:(await send('batch_status',{offset})).qcBatch;
      rows.replaceChildren(...result.items.map(item=>{
        const file=files.find(f=>f.id===item.id);
        return button((file?.name||(file?label(file):msg('已移除')))+' · '+(item.error?msg('检查失败'):item.intervals+msg(' 个区间')),()=>select(item.id));
      }));
      if(offset)rows.append(button(msg('上一页'),()=>page(Math.max(0,offset-12))));
      if(result.nextOffset)rows.append(button(msg('下一页'),()=>page(result.nextOffset)));
    }catch(e){showError(e)}
  }
  if(b)page();
  const actions=h('div',{class:'ed-bar'});
  if(b?.canResume)actions.append(button(msg('继续未完成与失败项'),()=>run({resumeId:b.id}),running,'primary'));
  for(let i=0;i<files.length;i+=500){
    const ids=files.slice(i,i+500).map(a=>a.id);
    actions.append(button(files.length<=500?msg('检查全部音视频'):msg('检查第 ')+(i+1)+'–'+(i+ids.length)+msg(' 份'),async()=>{
      if(b?.canResume&&!await confirmDialog(msg('开始新批次？'),msg('这会替换上批的续查记录。已完成文件的检测缓存仍可复用。')))return;
      run({ids});
    },running));
  }
  panel.append(actions,h('p',{class:'small muted',text:msg('逐份保存，长片每两分钟保存检测进度。点文件查看区间。')}),rows);
  return files.length?panel:null;
}
