import {picturePanel} from './edit-picture.js';
import {lyricsPanel} from './edit-lyrics.js';
import {motionStudioPanel} from './edit-motion-panel.js';
import {lyricStyles} from './lyric-motion.js';
import {repairPanel,batchPanel} from './edit-repair.js';
import {scriptPanel} from './edit-script.js';
import { h,api,apiRaw,icon,showError,toast,formDialog,confirmDialog } from './dom.js';

const kinds={video:'视频',image:'图片',audio:'音频',subtitle:'字幕'};
const sec=t=>Number(t.toFixed(2))+' 秒';
const styleNames={original:'原剪辑',calm:'舒缓版',balanced:'自然版',brisk:'紧凑版'};
const goalOptions=[['balanced','均衡'],['suspense','悬疑'],['emotion','情感'],['ad','广告'],['talk','口播']];
const storyNames={product:'产品开场',speech:'整句开场',pair:'动作接反应',original:'原序',natural:'环境开场',hook:'问句或反应开场'};
const orderNames=orders=>orders.map(k=>storyNames[k]).join(' / ');
const storyLine=v=>v.sources.map(t=>t.name+' '+t.start+'–'+t.end+' 秒').join('、')+' · '+v.reason;
const label=o=>o.lyrics?'歌词 · '+(o.lyrics.layout==='gap-panels'?'清晰卡点':o.lyrics.layout==='panels'?'原速分屏':o.lyrics.style==='layer'?'歌词独立校时':o.lyrics.style==='original'?'原动效校时':lyricStyles[o.lyrics.style]):o.variant?.recut?.edition?(o.variant.recut.edition==='smart'?'接点修复版':'严格版')+' · '+o.variant.recut.from+'–'+o.variant.recut.to+' 秒':o.variant?.recut?.kind==='range'?'局部替换 · '+o.variant.recut.from+'–'+o.variant.recut.to+' 秒':o.variant?.recut?.kind==='hold'?'延长'+o.variant.recut.action+' · +'+sec(o.variant.recut.extra):o.variant?.recut?'返剪 · 第 '+o.variant.recut.head+' 版开头接第 '+o.variant.recut.body+' 版':o.variant?.repair?'第 '+o.variant.repair.clip+' 段 · '+(o.variant.repair.original?'修复前':'修复后')+' · V'+o.revision:o.variant?.story?(o.variant.story.orders?orderNames(o.variant.story.orders):'自动粗剪')+' · '+o.variant.story.steps.length+' 段 · V'+o.revision:o.variant?.intent?'按意图试剪 · V'+o.revision:o.variant?.polish?styleNames[o.variant.polish.style]+' · V'+o.revision:o.variant?.assembly?'组接 · '+o.variant.assembly.sources.length+' 段 · V'+o.revision:o.variant?.match?'选段 · '+(o.variant.match.query||o.variant.match.text.slice(0,12))+' · V'+o.revision:o.variant?'候选 · '+o.variant.targets.join(' / ')+' 秒 · V'+o.revision:(o.mode==='preview'?'试播':'成片')+' · V'+o.revision;
const wrap=(name,el)=>h('label',{class:'ed-field'},name,el);
const musicFits={loop:'从入点顺着放',bars:'按小节循环',ending:'原曲结尾落在片尾'};
function choose(items,value,onchange){
  const node=h('select',{onchange:()=>onchange(node.value)},items.map(([id,text])=>h('option',{value:id,text})));
  node.value=value??'';
  return node;
}
// This panel only reads local media. Keep player position and the current edit
// intact when a scan or comparison finishes.
function reviewPanel(src,player,choices,send,button){
  const labels={black:'黑场',freeze:'静帧',silence:'静音'};
  const media=player.querySelector('video, audio');
  const seek=at=>{
    if(!media)return;
    media.currentTime=at;
    media.pause();
    media.scrollIntoView({block:'nearest'});
  };
  const panel=h('details',{class:'ed-review'},h('summary',{text:src.kind==='audio'?'声音检查':'技术检查与版本对照'}));
  const controls=h('fieldset',{class:'ed-bar'});
  const result=h('div',{class:'ed-review-result','aria-live':'polite'});
  async function work(title,fn){
    if(controls.disabled)return;
    controls.disabled=true;
    result.replaceChildren(h('span',{class:'small muted',text:title}));
    try{const data=await fn();result.replaceChildren(...data)}
    catch(e){result.replaceChildren(h('p',{text:e.message||'读取失败'}))}
    finally{controls.disabled=false}
  }
  const inspect=(offset=0)=>work('正在本机检测画面与声音…',async()=>{
    const {qc}=await send('qc',{id:src.id,offset});
    const q=qc.items[0],a=q.audio,v=q.video;
    const sound=!a?'无音轨':!a.loudnessMeasured?'响度未测得':
      [a.integratedLufs==null?'低于响度测量范围':a.integratedLufs+' LUFS',a.truePeakDbtp!=null?'真峰值 '+a.truePeakDbtp+' dBTP':''].filter(Boolean).join(' · ');
    const nodes=[h('strong',{text:[v&&v.width+' × '+v.height,sec(q.duration),sound].filter(Boolean).join(' · ')}),
      h('p',{class:'muted small',text:'共 '+q.total+' 个待核对区间。点时间定位，黑场、停顿和定格可以是有意安排。'})];
    for(const row of q.intervals){
      const clips=row.sources?.map(c=>c.clip).join('、');
      nodes.push(button(labels[row.kind]+' · '+sec(row.from)+' – '+sec(row.to)+(clips?' · 第 '+clips+' 段'+(row.sourceCount?' 等':''):''),()=>seek(row.from)));
    }
    if(offset)nodes.push(button('上一页',()=>inspect(Math.max(0,offset-8))));
    if(q.nextOffset!=null)nodes.push(button('下一页',()=>inspect(q.nextOffset)));
    return nodes;
  });
  controls.append(button(src.kind==='audio'?'检测声音':'检测画面与声音',()=>inspect()));
  if(src.kind==='output')controls.append(button('查播放头来源',()=>{
    const at=media.currentTime;
    work('正在核对原片…',async()=>{
      const {trace}=await send('trace',{id:src.id,at});
      return [h('span',{class:'muted small',text:'按导出时的 V'+trace.revision+' 时间线，播放头前后各 0.5 秒'}),
        ...trace.parts.map(c=>button('第 '+c.clip+' 段 · '+c.name+(c.kind==='video'?' · 原片 '+sec(c.sourceStart)+' – '+sec(c.sourceEnd):' · 图片')+
          (c.visual?.replaced?' · 原声 '+(c.audio.hasAudio?c.audio.name:'静音')+(c.subtitle?' · 底版字幕':''):''),()=>seek(c.from)))];
    });
  }));
  if(src.kind==='output'){
    const clip=h('input',{type:'number',min:1,step:1,value:1});
    let stop;
    media.addEventListener('timeupdate',()=>{
      if(stop!=null&&media.currentTime>=stop){media.pause();stop=null}
    });
    media.addEventListener('pause',()=>{stop=null});
    controls.append(wrap('切点左侧段号',clip),button('连看切点',()=>work('正在定位切点…',async()=>{
      const {seam}=await send('seam',{id:src.id,clip:clip.valueAsNumber});
      const play=()=>{
        media.currentTime=seam.start;
        stop=seam.end;
        media.play().catch(()=>toast('已定位到切点，点播放核对'));
      };
      play();
      return [h('span',{text:'切点 '+sec(seam.at)+' · 共 '+seam.total+' 个切点'}),button('重播',play),
        h('p',{class:'muted small',text:seam.parts.map(part=>part.name).join(' → ')})];
    })));
  }
  panel.append(controls);
  if(choices.length&&src.kind!=='audio'){
    const pick=choose(choices.map(c=>[c.id,c.name||label(c)]),choices[0].id,()=>result.replaceChildren());
    const offset=h('input',{type:'number',step:.001,value:0,min:-86400,max:86400});
    const compare=sync=>work(sync?'正在用原声校准两版时间…':'正在对齐两版画面…',async()=>{
      const {pair,sync:alignment}=await send('pair',{id:src.id,compareId:pick.value,
        ...(sync?{sync:true}:{offsetSeconds:offset.valueAsNumber})});
      if(!pair)return [h('p',{text:alignment.reason+'。保留原偏移，可手动调整。'})];
      if(alignment)offset.value=alignment.offsetSeconds;
      // Decode the local response without a data: image request under the workbench CSP.
      const bytes=Uint8Array.from(atob(pair.image.split(',')[1]),c=>c.charCodeAt(0));
      const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
      const canvas=h('canvas',{class:'ed-pairs',width:bitmap.width,height:bitmap.height,role:'img',
        'aria-label':'左列为当前视频，右列为对照视频，按时间从上到下排列'});
      canvas.getContext('2d').drawImage(bitmap,0,0);
      bitmap.close();
      return [...(alignment?[h('p',{class:'small',text:'右侧偏移 '+alignment.offsetSeconds+' 秒 · '+alignment.windows+
          ' 段原声吻合 · 核对区间 '+alignment.checked.join('–')+' 秒。请再核对口型。'})]:[]),
        h('div',{class:'ed-pair-labels'},h('span',{text:src.name||label(src)}),h('span',{text:pick.selectedOptions[0].textContent})),
        canvas,
        h('div',{class:'ed-bar'},pair.rows.map((r,i)=>button('第 '+(i+1)+' 行 · '+sec(r.left)+' / '+sec(r.right),()=>seek(r.left))))];
    });
    controls.append(wrap('右侧对照',pick),wrap('右侧偏移 / 秒',offset),
      button('按原声对齐',()=>compare(true)),button('并排取帧',()=>compare(false)));
    offset.oninput=()=>result.replaceChildren();
  }
  panel.append(result);
  return panel;
}

export async function editProject(project){
  const route='/projects/'+project.projectId+'/edit';
  const url=id=>'/api'+route+'/'+id;
  const root=h('section',{class:'ed-work'});
  let state=await api(route),selected=state.outputs.findLast(o=>!o.variant&&o.revision===state.revision)?.id??state.plan.clips[0]?.id;
  const reviews=new Map(),lyricUi={},pictureUi={},motionUi={};
  let active=0,locked=false,timer,scriptOpen=false,findOpen=false,query='',scope='all',offset=0;
  const send=(op,extra={},mode)=>api(route,{method:'POST',body:{revision:state.revision,cutPlan:{op,...extra},mode}});
  function button(text,fn,disabled=false,css=''){
    return h('button',{type:'button',text,class:css,disabled,onclick:fn});
  }
  async function perform(work){
    if(locked)return;
    locked=true;
    clearTimeout(timer);
    root.setAttribute('aria-busy','true');
    const before=state.revision;
    try {await work()}
    catch(e){showError(e);state=await api(route).catch(()=>state)}
    finally {
      if(before!==state.revision){
        active=Math.max(0,Math.min(active,state.plan.clips.length-1));
        selected=state.plan.clips[active]?.id;
      }
      locked=false;root.removeAttribute('aria-busy');draw();
    }
  }
  const patch=(change,focus=active)=>perform(async()=>{
    state=await send('patch',{changes:[change]});
    active=focus;
  });
  const travel=op=>perform(async()=>{state=await send(op)});
  const openRender=mode=>perform(async()=>{
    state=await send('render',{},mode);
    if(state.output) selected=state.output.id;
  });
  function refresh(){
    return perform(async()=>{
      const old=state.job;
      state=await api(route);
      if(!['transcribe','batch_qc','lyric_align','picture'].includes(old?.kind)&&old?.state==='running'&&state.job?.state==='done')
        selected=old.kind==='repair'?state.job.results.at(-1):state.job.recommended??state.job.results?.[0]??state.job.id;
    });
  }
  function importFiles(files){
    if(!files.length)return;
    return perform(async()=>{
      const count=state.assets.length;
      for(const [i,file] of Array.from(files).entries()){
        root.querySelector('.ed-status').textContent='导入 '+(i+1)+' / '+files.length+' · '+file.name;
        state=await apiRaw(route+'/upload?revision='+state.revision+'&name='+encodeURIComponent(file.name),file);
      }
      const added=state.assets.slice(count).find(a=>['video','image'].includes(a.kind));
      if(added)active=state.plan.clips.findIndex(c=>c.id===added.id);
      toast('已导入 '+(state.assets.length-count)+' 份新素材');
    });
  }
  function draw(){
    const {plan,assets,outputs,job,revision}=state;
    const running=job?.state==='running',n=plan.clips.length;
    active=Math.max(0,Math.min(n-1,active));
    const asset=id=>assets.find(a=>a.id===id);
    const pick=h('input',{type:'file',hidden:true,multiple:true,accept:'.mp4,.mov,.webm,.jpg,.jpeg,.png,.webp,.mp3,.wav,.m4a,.srt',
      onchange:()=>importFiles(pick.files)});
    const status=h('span',{class:'ed-status muted small',role:'status',text:running?job.step:
      job?.state==='failed'?job.error:'本机保存 · V'+revision});
    const top=h('div',{class:'ed-bar'},h('h1',{text:project.title}),status,
      button('刷新',refresh),button('智能歌词卡点',()=>{
        const panel=root.querySelector('.ed-lyrics');panel.open=true;panel.scrollIntoView({block:'start'});
      }),pick,button('导入素材',()=>pick.click(),running),
      running?button(job.kind==='batch_qc'?'取消检查':job.kind==='transcribe'?'取消转写':'取消导出',()=>perform(async()=>{state=await send('cancel',{id:job.id})})):
        [button('试播',()=>openRender('preview'),!n),button('导出 MP4',()=>openRender('final'),!n,'primary')]);
    const src=outputs.find(a=>a.id===selected)??asset(selected);
    const player=h('div',{class:'ed-screen'});
    if(src&&src.kind!=='subtitle'){
      const el=h(src.kind==='image'?'img':src.kind==='audio'?'audio':'video',
        {src:url(src.id),controls:true,playsinline:true,preload:'metadata',alt:src.name??label(src)});
      player.append(el);
      const current=plan.clips[active];
      if(src.kind==='video'&&current?.id===src.id){
        el.onloadedmetadata=()=>{el.currentTime=current.start;el.playbackRate=current.speed;el.volume=Math.min(1,current.volume)};
        el.ontimeupdate=()=>{if(el.currentTime>=current.end&&!el.paused)el.pause()};
      }
    }else player.append(icon('final'),h('b',{text:'拖入素材，开始剪辑'}),h('span',{text:'视频和图片按导入顺序加入时间线'}),button('选择文件',()=>pick.click(),running));
    const monitor=h('section',{class:'ed-monitor'},player,h('div',{class:'ed-bar'},
      h('strong',{text:src?.kind==='output'?label(src):src?'素材 · '+src.name:'本地预览'}),
      src?.kind==='output'?h('a',{href:url(src.id),download:project.title+'-'+label(src)+'.mp4',text:'下载 MP4'}):null));
    if(['video','output','audio'].includes(src?.kind)){
      const choices=[...outputs].reverse().concat(assets.filter(a=>a.kind==='video')).filter(a=>a.id!==src.id);
      if(src.variant?.repair){
        const sibling=choices.find(o=>o.batch===src.batch);
        if(sibling){
          const media=player.querySelector('video');
          const start=state.plan.clips.slice(0,src.variant.repair.clip-1).reduce((t,c)=>t+(c.end-c.start)/c.speed,0);
          if(src.revision===revision)media.onloadedmetadata=()=>{media.currentTime=start};
          monitor.append(h('div',{class:'ed-bar'},button(src.variant.repair.original?'同位置看修复后':'同位置看修复前',()=>{
            const at=media.currentTime,playing=!media.paused;
            media.pause();
            selected=sibling.id;
            draw();
            const next=root.querySelector('.ed-screen video');
            next.onloadedmetadata=()=>{next.currentTime=at;if(playing)next.play().catch(()=>{})};
          })));
        }
      }
      monitor.append(reviewPanel(src,player,choices,send,button));
    }
    const bin=h('section',{class:'ed-bin'},h('h3',{text:'素材库 · '+assets.length}),
      assets.length?assets.map(a=>h('div',{class:'ed-asset'+(selected===a.id?' ed-current':'')},
        button(a.name,()=>{selected=a.id;draw()},a.kind==='subtitle','ed-name'),
        h('small',{text:kinds[a.kind]+' · '+(a.duration?sec(a.duration):a.count+' 条')}),
        ['video','image'].includes(a.kind)?button('＋',()=>patch({op:'insert',id:a.id},n),running):null)):
        h('p',{class:'muted',text:'支持 MP4、MOV、WebM、图片、音乐和 SRT 字幕。可批量选择，原文件保持不变。'}));
    const selectAsset=(kind,key,off)=>choose([['',off],...assets.filter(a=>a.kind===kind).map(a=>[a.id,a.name])],
      plan[key],id=>patch({op:'settings',[key]:id||null}));
    const settings=h('fieldset',{class:'ed-options',disabled:running},h('h3',{text:'成片设置'}),
      wrap('画幅',choose([['auto','随第一段方向'],['16:9','横屏 16:9'],['9:16','竖屏 9:16'],['1:1','方形 1:1']],plan.ratio,v=>patch({op:'settings',ratio:v}))),
      wrap('画面色调',choose([['none','原色'],['cold_noir','冷调悬疑'],['natural_film','自然电影'],['warm_cinema','暖色电影']],
        plan.grade??'none',grade=>patch({op:'settings',grade}))),
      wrap('背景音乐',selectAsset('audio','music','无配乐')),
      plan.music?wrap('音乐音量 · '+Math.round(plan.volume*100)+'%',h('input',{type:'range',min:0,max:100,value:Math.round(plan.volume*100),
        onchange:e=>patch({op:'settings',volume:Number(e.target.value)/100})})):null,
      plan.music?wrap('配乐避让',choose([['auto','按原声音量'],['speech','按文稿时间'],['off','不避让']],plan.ducking??'auto',
        ducking=>patch({op:'settings',ducking}))):null,
      plan.music?wrap('配乐适配'+(plan.musicStart?' · 从 '+sec(plan.musicStart)+' 进':''),
        choose(Object.entries(musicFits),plan.musicFit??'loop',musicFit=>patch({op:'settings',musicFit}))):null,
      plan.music&&n?button('量配乐入点和接法',()=>perform(async()=>{
        const status=root.querySelector('.ed-status');
        if(status)status.textContent='正在本机量配乐的响度和节拍…';
        const {music}=await send('music');
        const {musicStart,musicFit,reason}=music.suggest;
        if(musicStart===music.now.musicStart&&musicFit===music.now.musicFit)return toast('当前设置已是建议做法。'+reason);
        if(await confirmDialog('建议从 '+sec(musicStart)+' 进，'+musicFits[musicFit],reason+'建议只依据响度和节拍，应用后请试播接点，可撤销。','应用建议'))
          state=await send('patch',{changes:[{op:'settings',musicStart,musicFit}]});
      }),running):null,
      wrap('字幕',selectAsset('subtitle','subtitle','无字幕')),
      plan.subtitle?wrap('字幕时间',choose([['follow','跟随剪辑'],['fixed','固定时间']],plan.subtitleMode??'fixed',
        subtitleMode=>patch({op:'settings',subtitleMode}))):null,
      plan.subtitle?wrap('字幕输出',choose([['on','烧录到成片'],['off','仅用于剪辑']],plan.burnCaptions===false?'off':'on',
        v=>patch({op:'settings',burnCaptions:v==='on'}))):null,
      plan.subtitle&&plan.burnCaptions!==false?wrap('荧光字幕动效',choose([
        ['none','默认静态字幕'],
        ['neon_highlight','荧光逐词高亮'],
        ['box_pop','胶囊弹窗逐词'],
        ['clean_karaoke','清爽卡拉 OK'],
        ['minimal_bar','极简底部细条']
      ],plan.captionStyle?.preset??'none',preset=>patch({op:'settings',captionStyle:preset==='none'?null:{...(plan.captionStyle??{}),preset}}))):null,
      wrap('恢复历史版本',choose([['','当前版本 V'+revision],...state.history.slice(0,-1).reverse().map(r=>[String(r),'恢复 V'+r])],
        '',v=>v&&perform(async()=>{state=await send('restore',{revision:Number(v)})}))));
    const tryBrief=brief=>perform(async()=>{
      let {auto:a}=await send('auto',{brief,planOnly:true});
      while(a.sample?.image){
        const {sample,next}=a;
        const count=sample.times.length;
        const bytes=Uint8Array.from(atob(sample.image.split(',')[1]),c=>c.charCodeAt(0));
        const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}));
        const canvas=h('canvas',{width:bitmap.width,height:bitmap.height,class:'ed-frame-sheet','aria-label':'按时间排列的原片抽帧'});
        const ctx=canvas.getContext('2d');
        ctx.drawImage(bitmap,0,0);
        bitmap.close();
        const w=(canvas.width+4)/sample.columns,hStep=(canvas.height+4)/Math.ceil(count/sample.columns);
        ctx.font='bold 24px sans-serif';
        for(let i=0;i<count;i++){
          const x=i%sample.columns*w,y=Math.floor(i/sample.columns)*hStep;
          ctx.fillStyle='rgba(0,0,0,.75)';ctx.fillRect(x,y,34,34);
          ctx.fillStyle='white';ctx.fillText(String(i+1),x+9,y+26);
        }
        let value='',error='',observations;
        while(!observations){
          const input=await formDialog('补看画面 · '+count+' 帧',[
            {type:'static',text:next.name+' · '+next.start+'–'+next.end+' 秒。按从左到右、从上到下的顺序编号，从 1 开始。'},
            ...(sample.priority?[{type:'static',text:'本机抽查 '+sample.priority.compared+' 个区间 · '+sample.priority.reason+
              (sample.priority.collapsed?'。已折叠 '+sample.priority.collapsed+' 张相同抽帧，保留首尾。':'。')}]:[]),
            {type:'frameSheet',canvas},
            {type:'textarea',name:'lines',value,label:'每行写一个动作，整组相同可只写描述',placeholder:count>1?'1-2 放下车票':'车站全景'},
            {type:'static',text:error||'只保存本机标注。「看不清」会记为已看，取消则不保存本组。'}
          ],'保存并继续',{extraActions:[{label:'看不清',value:'skip'}]});
          if(!input)return;
          value=input.lines.trim();
          if(input._action==='skip'&&!value){observations=[];break}
          const lines=value.split(/\n+/).map(x=>x.trim());
          const rows=lines.map(line=>{
            const m=line.match(/^(\d+)(?:[-–至](\d+))?\s+(.+)$/);
            if(m)return {first:Number(m[1]),last:Number(m[2]??m[1]),text:m[3].trim()};
            if(lines.length===1&&!/^\d+[-–至]/.test(line))return {first:1,last:count,text:line};
          });
          if(input._action==='skip'){error='已有描述，清空后才能标为看不清。';continue}
          if(rows.length>16||rows.some(x=>!x||!x.text||x.text.length>180||x.first<1||x.last<x.first||x.last>count)){
            error='请按“帧号 描述”填写，帧号限 1–'+count+'，最多 16 行，每行描述 1–180 字。';continue;
          }
          observations=rows;
        }
        ({auto:a}=await send('auto',{answer:{key:sample.key,observations}}));
      }
      if(a.state==='blocked'||a.state==='unchanged'){
        const notes=[...a.notes];
        if(a.next)notes.push('待标注 · '+a.next.name+' '+a.next.start+'–'+a.next.end+' 秒，可在「自动粗剪」中标注下一段。');
        await formDialog(a.state==='unchanged'?'建议保留原剪辑':'暂未试剪',notes.map(text=>({type:'static',text})),'知道了');
        return;
      }
      if(a.state==='done'&&a.route==='compare'){
        const {comparison}=await send('compare',{batch:a.batch,goal:a.goal});
        reviews.set(a.batch,comparison);
        if(comparison.recommended)selected=comparison.recommended;
        toast(comparison.reason);
        return;
      }
      const ok=await formDialog(a.suggestion?'推荐剪法':'试剪方案',a.notes.map(text=>({type:'static',text})),'生成候选');
      if(!ok)return;
      const {auto:r}=await send('auto',{brief,token:a.token,waitMs:0});
      state=await api(route);
      if(r.reused){selected=r.recommended??r.candidates[0].id;toast('已复用候选')}
      else if(state.job?.state==='done')selected=state.job.recommended??state.job.results?.[0];
    });
    const timeline=h('section',{class:'ed-timeline'},h('div',{class:'ed-bar'},h('h3',{text:'时间线'}),
      h('span',{class:'muted',text:n+' 段 · '+sec(state.duration)}),
      button('一句话剪辑',async()=>{
        const input=await formDialog('一句话剪辑',[
          {type:'static',text:'先查看方案，再试剪。可直接重评本组，不会自动应用。'},
          {type:'textarea',name:'brief',label:'想怎么剪？',required:true,placeholder:'例如 按悬疑目标比较开场',
            chips:['按悬疑目标比较开场','按情感重新评分','这个眼神多留半秒','智能精剪','竖屏，节奏紧凑']}
        ],'查看方案');
        if(!input)return;
        return tryBrief(input.brief.trim());
      },!n||running,'primary'),
      button('推荐剪法',()=>tryBrief('推荐剪法'),!n||running),
      button('自动粗剪',()=>planStory(),!n||running),
      button('只换画面',()=>picture.open(null),!n||running),
      button('延长动作',()=>recut(null,'hold'),!n||running),
      button('按意图剪辑',async()=>{
        const input=await formDialog('按意图剪辑',[
          {type:'static',text:'可以用已标注的反应镜头或文稿中的问句开场。选“保留情绪停顿”时，只缩短有空镜依据的静音。'},
          {type:'textarea',name:'brief',label:'希望怎么剪',required:true,placeholder:'悬疑感强一点，前两秒抓人，保留情绪停顿',
            chips:['反应镜头开场','用问句开场','前两秒抓人','保留情绪停顿','节奏紧凑','悬疑感强一点','保持原序','竖屏']}
        ],'查看方案');
        if(!input)return;
        const brief=input.brief.trim();
        perform(async()=>{
          const {intent,duration}=await send('intent',{brief,planOnly:true});
          const summary=[...intent.changes,...intent.notes].join('。');
          if(!intent.changed){
            await formDialog('当前方案没有改动',[{type:'static',text:summary||'请补充具体的剪辑要求。'}],'知道了');
            return;
          }
          if(await confirmDialog('预计时长 '+sec(duration),summary+'。保留原时间线。','生成试片')){
            state=await send('intent',{brief,token:intent.token});
          }
        });
      },!n||running),
      button('智能精剪',async()=>{
        const answer=await formDialog('智能精剪',[
          {type:'static',text:'保留原版，试剪最多两个精简版。只缩短原声内部静音，保留已标注的反应和问句后的停顿。相似画面仅提示核对。'},
          {type:'select',name:'pace',label:'偏好节奏',options:[['balanced','自然'],['calm','舒缓'],['brisk','紧凑']]},
          {type:'select',name:'dedupe',label:'相邻完全重复的片段',options:[['yes','精简版保留一份'],['no','全部保留']]}
        ],'试剪并比较');
        if(answer)perform(async()=>{state=await send('polish',{pace:answer.pace,dedupe:answer.dedupe==='yes'})});
      },!n||running),
      button('多版本试剪',async()=>{
        if(!plan.subtitle)return toast('请先导入 SRT 或展开「按文稿剪辑」完成本机转写');
        const answer=await formDialog('多版本试剪',[
          {type:'static',text:'按完整语句和原顺序试剪，不更改当前时间线。相同选句只导出一次。'},
          {name:'targets',label:'目标秒数 · 最多三个',placeholder:'例如 15，30，60',required:true},
          {name:'keywords',label:'优先保留的关键词',placeholder:'可选，多项用逗号隔开'},
          {name:'pin',label:'必留句编号',placeholder:'例如 1，5'},
          {name:'pictures',label:'配图',type:'select',options:[['yes','根据图片文件名匹配文稿'],['no','不自动配图']]}
        ],'生成候选');
        if(!answer)return;
        const items=v=>v.split(/[,，、\s]+/).filter(Boolean);
        perform(async()=>{state=await send('variants',{targets:items(answer.targets).map(Number),keywords:items(answer.keywords),
          pin:items(answer.pin).map(Number),pictures:answer.pictures==='yes'})});
      },!n||running),
      button('按时长粗剪',async()=>{
        const answer=await formDialog('按目标时长粗剪',[{name:'seconds',label:'目标秒数 · 保持顺序，优先避开黑场和定格。剪后请核对对白和字幕。',placeholder:'例如 30'}],'生成新版本');
        if(answer)perform(async()=>{state=await send('rough',{seconds:Number(answer.seconds)});selected=state.plan.clips[0].id});
      },!n||running),
      button('缩短停顿',()=>perform(async()=>{
        root.querySelector('.ed-status').textContent='正在本机检测原声停顿…';
        const {pauses}=await send('pauses');
        if(!pauses.count)return toast(pauses.fixed?'固定字幕会错位，未缩短停顿。可先改为跟随剪辑。':
          pauses.protectedCount?'已保留对白、反应或换画区间，未发现其他可缩短的停顿':'没有检测到可安全缩短的内部停顿');
        const ranges=pauses.ranges.map(r=>Number(r.start.toFixed(2))+'–'+sec(r.end)).join('、');
        const message='按原声底噪找到 '+pauses.count+' 处可缩短停顿，各保留至少 0.3 秒。将同时剪掉画面和原声，可撤销。'+
          (pauses.protectedCount?'已保护 '+pauses.protectedCount+' 处对白、反应或换画。':'')+
          (pauses.count>10?'前 10 处为 ':'删除区间为 ')+ranges+'。';
        if(await confirmDialog('预计缩短 '+sec(pauses.removed),message,'应用剪辑')){
          state=await send('pauses',{apply:true,token:pauses.token});
          toast('已缩短 '+sec(state.pauses.removed)+'，请试播核对');
        }
      }),running||!plan.clips.some(c=>c.volume&&asset(c.id)?.hasAudio)),
      button('删除时间段',async()=>{
        const range=await formDialog('按成片时间删除',[
          {name:'start',label:'开始秒数',placeholder:'例如 2.5'},
          {name:'end',label:'结束秒数 · 可跨越多个片段',placeholder:'例如 5'}
        ],'删除区间');
        if(!range)return;
        if(!range.start.trim()||!range.end.trim())return toast('请输入完整时间范围');
        patch({op:'cut',start:Number(range.start),end:Number(range.end)});
      },!n||running),
      button('撤销',()=>travel('undo'),running||!state.canUndo),
      button('重做',()=>travel('redo'),running||!state.canRedo)));
    let cursor=0;
    const track=h('div',{class:'ed-track'});
    plan.clips.forEach((c,i)=>{
      const a=asset(c.id);
      const from=cursor;
      cursor+=(c.end-c.start)/c.speed;
      const chip=button('',()=>{
        selected=c.id;active=i;draw();
      },false,'ed-clip'+(i===active?' ed-current':''));
      chip.append(h('strong',{text:(i+1)+'  '+a.name}),
        a.motionSpec?h('span',{class:'em-clip-badge',text:'代码动效'}):null,
        h('small',{text:Number(from.toFixed(3))+' – '+Number(cursor.toFixed(3))+' 秒'}));
      chip.title=a.name;
      track.append(chip);
    });
    if(n){
      timeline.append(track);
      const clip=plan.clips[active],a=asset(clip.id);
      const move=delta=>patch({op:'move',clip:active+1,to:active+1+delta},active+delta);
      const field=(text,key,min,max,step)=>wrap(text,h('input',{type:'number',min,max,step,value:clip[key]??0,
        onchange:e=>{const val=e.target.valueAsNumber;patch({op:'set',clip:active+1,[key]:val})}}));
      const video=a.kind==='video';
      timeline.append(h('fieldset',{class:'ed-inspector',disabled:running},
        video?field('入点 / 秒','start',0,a.duration,.01):null,
        video?field('出点 / 秒','end',.04,a.duration,.01):
          wrap('停留 / 秒',h('input',{type:'number',min:.04,max:3600,step:.001,
            value:Number(((clip.end-clip.start)/clip.speed).toFixed(3)),
            onchange:e=>patch({op:'set',clip:active+1,start:0,end:e.target.valueAsNumber,speed:1})})),
        wrap('画面适配',choose([['pad','保留全画面'],['crop','裁切填满'],['blur','虚化铺底']],clip.fit??'pad',
          fit=>patch({op:'set',clip:active+1,fit}))),
        clip.fit==='crop'?field('左右位置 0–1','focusX',0,1,.05):null,
        clip.fit==='crop'?field('上下位置 0–1','focusY',0,1,.05):null,
        video?field('速度 / 倍','speed',.5,2,.1):null,
        a.hasAudio?field('原声音量 / 倍','volume',0,2,.1):null,
        a.hasAudio?field('淡入 / 秒','fadeIn',0,30,.05):null,
        a.hasAudio?field('淡出 / 秒','fadeOut',0,30,.05):null,
        video&&assets.some(a=>a.kind==='image')?wrap('画中画',choose([['','无配图'],...assets.filter(a=>a.kind==='image').map(a=>[a.id,a.name])],
          clip.picture,v=>patch({op:'set',clip:active+1,picture:v||null}))):null,
        button('前移',()=>move(-1),!active),button('后移',()=>move(1),active===n-1),
        button('复制',()=>patch({op:'copy',clip:active+1},active+1)),
        video?button('在播放头分割',()=>{
          const at=Number(player.querySelector('video')?.currentTime.toFixed(3));
          if(selected!==clip.id||!(at>clip.start+.04&&at<clip.end-.04))return toast('请先在该片段内选择分割位置');
          const offset=plan.clips.slice(0,active).reduce((t,c)=>t+(c.end-c.start)/c.speed,0);
          patch({op:'split',at:Number((offset+(at-clip.start)/clip.speed).toFixed(3))});
        }):null,button('移出',()=>patch({op:'remove',clip:active+1}),false,'danger')));
      timeline.append(repairPanel({assets,clip,index:active+1,url,running,button,choose,wrap,
        clear:()=>patch({op:'set',clip:active+1,fx:null}),
        preview:fx=>perform(async()=>{
          state=await send('repair',{clip:active+1,fx});
          if(state.reused){selected=state.output.id;toast('已复用同一份修复试片')}
        })}));
    }else timeline.append(h('p',{class:'muted',text:'导入视频或图片后可以裁切、分割和调整顺序。'}));
    if(plan.subtitle&&plan.burnCaptions!==false)timeline.append(h('p',{class:'muted small',text:plan.subtitleMode==='follow'?'字幕随片段裁切、变速和移动，试播可核对实际画面。':'使用 SRT 原始时间。切换到跟随剪辑后，将以当前时间线为准。'}));
    const jumpTo=(o,at)=>{
      selected=o.id;draw();
      const video=root.querySelector('.ed-screen video');
      if(!video)return;
      video.addEventListener('loadedmetadata',()=>{
        video.currentTime=Math.max(0,at-.65);
        video.play().catch(()=>toast('已定位到切点附近，点播放核对'));
      },{once:true});
      video.scrollIntoView({block:'center',behavior:'smooth'});
    };
    const diagnostics=o=>{
      const q=o.check;
      if(!q)return null;
      const speech={unknown:'无文稿，未核对对白',fixed:'固定字幕，需试听',partial:'部分片段缺少文稿映射',mapped:'已核对文稿时间'};
      return h('details',{class:'ed-check'},h('summary',{text:'切点检查 '+q.score+' 分 · '+q.total+' 项提示'}),
        h('p',{class:'muted small',text:'抽帧检查 '+q.inspected+' / '+q.joins+' 个接点 · '+speech[q.dialogue]+'。评分仅反映技术风险。'}),
        q.issues.map(issue=>button(sec(issue.at)+' · '+issue.note,()=>jumpTo(o,issue.at))),
        q.total>q.issues.length?h('p',{text:'仅列出优先核对的 '+q.issues.length+' 项'}):null);
    };
    const groups=new Map();
    for(const o of outputs)if(o.variant?.story?.groupToken){
      if(!groups.has(o.batch))groups.set(o.batch,[]);
      groups.get(o.batch).push(o);
    }
    async function recut(batch,kind='prefix'){
      const options=groups.get(batch)??[];
      const range=kind==='range',hold=kind==='hold';
      const input=await formDialog(range?'局部替换（含原声）':hold?'延长动作':'跨版本返剪',[
        ...options.map((o,i)=>({type:'static',text:'第 '+(i+1)+' 版 · '+o.variant.story.steps.map(x=>x.text).join(' → ')})),
        {type:'textarea',name:'brief',label:range?'替换哪一段？':hold?'哪个动作想多留一会儿？':'想保留哪一版的开头？',required:true,value:range?'第3秒到第5秒换成第二版':hold?'这个眼神多留半秒':'保留第二版开头，后面换成第一版，节奏再快一点'},
        ...(range?[{type:'select',name:'seam',label:'接点处理',options:[['strict','严格按时间替换'],['compare','比较严格版和接点修复版']]},
          {type:'static',text:'修复版可收短接点附近的底版并淡化原声。写“其他地方别动”可锁定区间外内容。'}]:[]),
        {type:'static',text:range?'默认以第一版为底，按各版播放时间替换同区间的画面和原声。':hold?'按当前时间线的画面标注局部放慢画面和原声。多处匹配时可写“第5秒的眼神多留半秒”。':'默认替换第一段，也能指定前两段。加快节奏只缩短后续可安全删除的静音。'}
      ],'预览返剪');
      if(!input)return;
      const args={batch,brief:input.brief.trim(),...(input.seam==='compare'&&{seam:true})};
      perform(async()=>{
        const {recut:r,duration}=await send('recut',args);
        const ok=await formDialog('返剪方案 · '+sec(duration),[
          ...r.steps.map((step,i)=>({type:'quote',label:step.version?(i+1)+' · 来自第 '+step.version+' 版':'当前时间线 · '+r.from+'–'+r.to+' 秒',text:step.text})),
          {type:'static',text:((r.joins??[r.join]).length?'接点 '+(r.joins??[r.join]).map(sec).join('、')+'。':'')+r.notes.join('。')},
          ...(r.seam?[{type:'quote',label:r.seam.changed?'接点修复版 · '+sec(r.seam.duration):'接点分析',text:r.seam.notes.join('。')}]:[])
        ],r.reuseId?'查看已有试片':r.seam?.changed?'生成两版对照':'生成返剪试片');
        if(!ok)return;
        state=await send('recut',{...args,token:r.token});
        if(state.reused){selected=state.recutResults?.at(-1)??state.output.id;toast('已复用相同剪法的试片')}
      });
    }
    const reviewed=outputs.map(o=>{
      const comparison=reviews.get(o.batch);
      const rank=comparison?.ranks.find(v=>v.id===o.id);
      if(!rank)return o;
      const {goal,goalLabel,reason,missing}=comparison;
      return {...o,recommended:comparison.recommended===o.id,storyReview:{goal,goalLabel,reason,missing,score:rank.score,reasons:rank.reasons}};
    });
    const versions=h('div',{class:'ed-exports'},
      job?.reason&&!reviews.has(job.id)&&outputs.some(o=>o.batch===job.id&&o.revision===revision)?h('p',{class:'muted small',text:job.reason}):null,...reviewed.reverse().map((o,i)=>h('div',{class:'ed-bar'},
      o.storyReview&&o.revision===revision&&reviewed[i-1]?.batch!==o.batch?h('div',{class:'ed-bar'},
        groups.get(o.batch)?.length>1?button('只换画面',()=>picture.open(o.batch),running):null,
        groups.get(o.batch)?.length>1?button('局部替换（含原声）',()=>recut(o.batch,'range'),running):null,
        groups.get(o.batch)?.length>1?button('跨版本返剪',()=>recut(o.batch),running):null,
        wrap('本组换目标评分',choose(goalOptions,o.storyReview.goal??'balanced',goal=>perform(async()=>{
          const {comparison}=await send('compare',{batch:o.batch,goal});
          reviews.set(o.batch,comparison);
          if(comparison.recommended)selected=comparison.recommended;
        }))),
        h('p',{class:'muted small',text:reviews.get(o.batch)?.reason??'切换目标只重新评分，保留本组试片。'})):null,
      o.recommended&&o.revision===revision?h('strong',{class:'ed-suggest',text:'建议先看'}):null,
      button((o.variant?.story?.groupToken?'第 '+(groups.get(o.batch).findIndex(x=>x.id===o.id)+1)+' 版 · ':'')+label(o)+' · '+sec(o.duration)+(o.subtitleCount?' · '+o.subtitleCount+' 条字幕':''),()=>{selected=o.id;draw()}),
      o.variant?.recut?h('details',{class:'ed-check'},h('summary',{text:'查看返剪依据'}),
        h('p',{text:o.variant.recut.brief}),h('p',{class:'small muted',text:o.variant.recut.notes.join('。')}),
        ...(o.variant.recut.joins??[o.variant.recut.join]).map(at=>button('试听接点 · '+sec(at),()=>jumpTo(o,at)))):
      o.variant?.repair?h('span',{class:'muted small',text:o.variant.repair.original?'对照用原剪辑':'修复候选'}):o.variant?.story?h('details',{class:'ed-check'},h('summary',{text:'查看叙事顺序'}),
        o.variant.story.suggestion?h('p',{class:'small',text:o.variant.story.suggestion.reason}):null,
        ...o.variant.story.steps.map((v,i)=>h('p',{class:'small',text:(i+1)+' · '+v.role+' · '+v.text+' · '+storyLine(v)}))):
      o.variant?.intent?h('details',{class:'ed-check'},h('summary',{text:'查看剪辑依据'}),
        h('p',{text:o.variant.intent.brief}),h('p',{text:o.variant.intent.changes.join('。')}),
        h('p',{class:'muted small',text:o.variant.intent.notes.join('。')})):o.variant?.polish?h('span',{class:'small muted',text:o.variant.polish.style==='original'?'对照版':'去掉 '+o.variant.polish.removed+' 段重复 · 停顿缩短 '+sec(o.variant.polish.shortened)}):o.variant?.assembly?h('span',{class:'muted small',text:o.variant.assembly.sources.map(x=>x.text).join(' → ')}):o.variant?.match?h('span',{class:'muted small',text:o.variant.match.text}):o.variant?h('span',{class:'muted small',text:'保留第 '+o.variant.lines.join('、')+' 句 · '+o.variant.pictures.length+' 张配图'}):null,
      o.variant?.polish?.beats?.protectedCount?h('details',{class:'ed-check'},
        h('summary',{text:'保留 '+o.variant.polish.beats.protectedCount+' 处停顿'}),
        ...o.variant.polish.beats.examples.map(e=>h('p',{class:'small muted',text:'精剪前 '+sec(e.from)+'–'+sec(e.to)+' · '+e.reason}))):null,
      o.storyReview?h('details',{class:'ed-check'},h('summary',{text:(o.storyReview.missing?'均衡':o.storyReview.goalLabel??'均衡')+' · 方案比较 '+o.storyReview.score+' 分'}),
        h('p',{class:'small',text:o.storyReview.reasons.join(' · ')}),
        h('p',{class:'small muted',text:o.storyReview.reason+'。仅比较已标注内容和技术风险。'})):null,
      diagnostics(o),
      o.variant&&!o.variant.repair?.original&&o.variant.polish?.style!=='original'&&o.revision===revision?button('应用此版',()=>perform(async()=>{state=await send('adopt',{id:o.id});active=0}),running):null,
      h('a',{href:url(o.id),download:project.title+'-'+label(o)+'.mp4',text:'下载'}))));
    const script=scriptPanel({state,url,send,open:scriptOpen,onToggle:v=>{scriptOpen=v},
      change:(op,args)=>perform(async()=>{state=await send(op,args)})});
    const finder=h('details',{class:'ed-script ed-finder',open:findOpen},h('summary',{text:'查找画面和对白'}));
    const box=h('input',{type:'search',placeholder:'例如 抬眼、红色车票','aria-label':'画面或对白关键词',value:query});
    const results=h('div',{class:'ed-lines'});
    const filter=choose([['all','全部'],['visual','只看画面'],['speech','只看对白'],['library','整个素材库']],scope,v=>{scope=v;offset=0;search()});
    let request=0;
    async function search(){
      const token=++request;
      results.replaceChildren('正在查询…');
      query=box.value.trim();
      try{
        const r=await send('find',{query,scope,count:10,offset});
        if(token!==request)return;
        if(r.revision!==revision)return results.replaceChildren('时间线有更新，请刷新后重查。');
        results.replaceChildren(h('p',{class:'muted small',text:'已有 '+r.indexed+' / '+r.assets+' 份素材建立画面索引 · '+r.total+' 处匹配。画面时间按抽帧估算，请试播核对。'}));
        for(const [i,row] of r.hits.entries()){
          if(r.library){
            results.append(h('div',{class:'ed-line'},h('span',{class:'muted small',text:row.name+' · '+row.start+'–'+row.end+' 秒'}),
              h('span',{text:row.text}),button('试剪这段',()=>preview([{id:row.id,start:row.start,end:row.end,text:row.text}]),running)));
            continue;
          }
          const args={query,scope,offset:offset+i,expected:{from:row.from,to:row.to,text:row.text}};
          results.append(h('div',{class:'ed-line'},h('span',{class:'muted small',text:(row.origin==='subtitle'?'对白':'画面')+' · '+row.from+'–'+row.to+' 秒'}),
            h('span',{text:row.text}),button('试剪这段',()=>perform(async()=>{
              state=await send('highlight',args);
            }),running)));
        }
        if(r.total>10)results.append(h('div',{class:'ed-bar'},button('上一页',()=>{offset-=10;search()},!offset),
          button('下一页',()=>{offset+=10;search()},offset+10>=r.total)));
      }catch(e){showError(e)}
    }
    const submit=()=>{offset=0;search()};
    box.oninput=()=>{request++;results.replaceChildren()};
    box.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)submit()};
    const media=asset(selected);
    const preview=steps=>perform(async()=>{
      const plan=await send('assemble',{steps,planOnly:true});
      const text=plan.assembly.sources.map((c,i)=>(i+1)+' · '+c.name+' '+c.start+'–'+c.end+' 秒').join(' / ');
      if(await confirmDialog('试剪 '+steps.length+' 段 · '+sec(plan.duration),text+'。按原素材速度组接，当前时间线保持不变。','生成试片')){
        state=await send('assemble',{steps,token:plan.assembly.token});
      }
    });
    const join=async()=>{
      const answer=await formDialog('按动作顺序组接',[
        {type:'static',text:'从整个素材库的画面标注里挑选片段，按填写顺序组接。每行一个动作，最多 24 个。'},
        {name:'steps',type:'textarea',label:'动作顺序',placeholder:'放下车票\n抬眼',required:true}
      ],'查看选段');
      if(answer)preview(answer.steps.split(/[\n→]+/).map(x=>x.trim()).filter(Boolean));
    };
    async function planStory(order='natural',goal='balanced'){
      try{
        const {story,duration}=await send('story',{order,goal});
        if(revision!==state.revision)return toast('剪辑已变化，请重新规划');
        const {coverage:c,steps=[],ready,notes,options}=story;
        const answer=await formDialog(options?'比较叙事方案 · '+(ready?options.length:0)+' 版':'自动粗剪 · '+steps.length+' 段 · '+sec(duration),[
          {type:'static',text:'当前时间线含 '+c.assets+' 份素材，已看片 '+sec(c.reviewed)+' / '+sec(c.seconds)+'。只选下列区间，保留原时间线。'},
          {type:'select',name:'order',value:order,label:'叙事顺序',options:[['natural','环境开场'],['hook','问句或反应开场'],['original','保持原序'],['compare','比较三种顺序']]},
          ...(options?[{type:'select',name:'goal',value:goal,label:'创作目标',options:goalOptions}]:[]),
          ...(ready&&options?options.map(v=>({type:'quote',label:orderNames(v.orders)+' · '+sec(v.duration),
            text:'开场「'+v.opening+'」 · '+v.flow.join(' → ')})):[]),
          ...steps.map((v,i)=>({type:'quote',label:(i+1)+' · '+v.role+' · '+v.text,text:storyLine(v)})),
          ...notes.map(text=>({type:'static',text})),
          ...(c.next?[{type:'static',text:'待看 · '+c.next.name+' '+c.next.start+'–'+c.next.end+' 秒'}]:[])
        ],ready?(options?'试剪并比较 '+options.length+' 版':'试剪所示方案'):null,{extraActions:[
          ...(!options&&ready?[{label:'比较三种顺序',value:'compare'}]:[]),
          {label:'重新规划',value:'plan'},
          ...(c.next?[{label:'标注下一段',value:'next'}]:[])
        ]});
        if(!answer)return;
        if(answer._action==='next'){
          finder.open=true;
          return analyze(c.next,asset(c.next.id),answer.order,answer.goal);
        }
        if(answer._action==='compare')return planStory('compare');
        const nextGoal=answer.order==='compare'?answer.goal??'balanced':'balanced';
        if(answer.order!==order||answer._action==='plan'||nextGoal!==goal)return planStory(answer.order,nextGoal);
        if(ready)perform(async()=>{
          state=await send('story',{order,goal,token:story.token});
          if(state.comparison)reviews.set(state.batch,state.comparison);
          if(state.reused){selected=state.output.id;toast('已复用同一方案的试片')}
        });
      }catch(e){showError(e)}
    }
    const analyze=async(window=null,target=media,resumeOrder,resumeGoal)=>{
      let start=window?.start??0;
      if(!window&&target.kind==='video'&&target.duration>12){
        const answer=await formDialog('选择原片区间',[{name:'start',label:'起始秒数 · 每次最多分析 12 秒',value:'0'}],'继续');
        if(!answer)return;
        start=Number(answer.start);
      }
      if(!await confirmDialog('标注选中素材','将从「'+target.name+'」抽取最多 8 帧交给 Cindy 隔离任务分析，可能消耗模型用量。已有标注将直接复用。','开始标注'))return;
      try{
        const {vision}=await send('vision',{id:target.id,start,...(window&&{end:window.end}),dispatch:true});
        if(vision.cached){toast('已复用画面标注');return resumeOrder?planStory(resumeOrder,resumeOrder==='compare'?resumeGoal:'balanced'):search()}
        ++request;
        toast('已提交标注，点查看标注进度继续');
        finder.scrollIntoView({block:'nearest'});
        results.replaceChildren(button('查看标注进度',async()=>{
          try{
            const {vision:v}=await send('visionStatus',{key:vision.key});
            if(v.error)return toast(v.error);
            if(v.phase==='done')return resumeOrder?planStory(resumeOrder,resumeOrder==='compare'?resumeGoal:'balanced'):search();
            toast('仍在处理，请稍后查看');
          }catch(e){showError(e)}
        }));
      }catch(e){showError(e)}
    };
    async function similar(page=0,at){
      const token=++request;
      at??=media.kind==='image'?0:Math.min(media.duration-.001,player.querySelector('video')?.currentTime??0);
      results.replaceChildren('正在本机比较构图和颜色…');
      try{
        const r=await send('find',{scope:'similar',id:media.id,at,offset:page});
        if(token!==request)return;
        results.replaceChildren(h('p',{class:'small muted',text:r.reason??('参考 '+sec(r.at)+' · 本页检查 '+r.scanned+
          ' 段，复用 '+r.cached+' 段。'+(r.hits.length?'按画面相似度排序，动作和人物请看片确认。':'没有找到相似画面。'))}));
        for(const hit of r.hits){
          const thumb=h('video',{controls:true,muted:true,playsInline:true,preload:'metadata',src:url(hit.id),'aria-label':hit.name});
          thumb.onloadedmetadata=()=>{thumb.currentTime=hit.at};
          results.append(h('div',{class:'ed-line ed-similar'},thumb,h('div',{},
            h('strong',{text:hit.name+' · '+sec(hit.at)}),
            h('div',{class:'muted small',text:'镜头 '+hit.start+'–'+hit.end+' 秒'}),
            button('用此画面试剪',()=>{
              const t=plan.clips.slice(0,active).reduce((v,c)=>v+(c.end-c.start)/c.speed,0);
              const c=plan.clips[active],local=player.querySelector('video')?.currentTime;
              const from=Number((t+(c.id===media.id&&local>=c.start&&local<c.end?(local-c.start)/c.speed:0)).toFixed(3));
              const to=Number(Math.min(state.duration,from+Math.min(2,hit.available)).toFixed(3));
              picture.open(null,{base:{timeline:true},source:hit.source,range:[from,to]});
            },running||!n||hit.available<.04))));
        }
        if(page||r.nextOffset!=null)results.append(h('div',{class:'ed-bar'},
          page?button('从头查找',()=>similar(0,at)):null,r.nextOffset!=null?button('继续查找',()=>similar(r.nextOffset,at)):null));
      }catch(e){if(token===request){results.replaceChildren('查找未完成');showError(e)}}
    }
    const scan=async(page=0)=>{
      const token=++request;
      results.replaceChildren('正在本机检测镜头切换…');
      try{
        const {scan:r}=await send('scenes',{id:media.id,offset:page,count:10});
        if(token!==request)return;
        results.replaceChildren(h('p',{class:'small muted',text:r.shots+' 个镜头 · '+r.total+' 个分析区间 · '+r.pending+' 个待标注'+(r.cached?' · 已复用扫描结果':'')}));
        for(const w of r.windows)results.append(h('div',{class:'ed-line'},
          h('span',{text:'镜头 '+w.shot+' · '+w.start+'–'+w.end+' 秒'}),
          w.keyframe!=null?button('看代表帧',()=>{
            const el=player.querySelector('video');
            if(el){el.pause();el.currentTime=w.keyframe;el.scrollIntoView({block:'nearest'})}
          }):null,
          button('试剪区间',()=>preview([{id:media.id,start:w.start,end:w.end}]),running),
          button(w.indexed?'已标注':'标注区间',()=>analyze(w),running||w.indexed)));
        if(r.total>10)results.append(h('div',{class:'ed-bar'},button('上一页',()=>scan(page-10),!page),
          button('下一页',()=>scan(page+10),page+10>=r.total)));
      }catch(e){results.replaceChildren('扫描未完成');showError(e)}
    };
    finder.append(h('div',{class:'ed-bar'},box,filter,button('查询',submit),
      button('找相似画面',()=>similar(),running||!['video','image'].includes(media?.kind)),
      button('扫描镜头',()=>scan(),running||media?.kind!=='video'),button('按动作组接',join,running||!assets.length),
      button('标注选中素材',()=>analyze(),running||!['image','video'].includes(media?.kind))),results);
    finder.ontoggle=()=>{findOpen=finder.open;if(findOpen&&!results.childNodes.length)search()};
    const batch=batchPanel({state,running,button,send,
      run:args=>perform(async()=>{state=await send('batch_qc',args)}),label,select:id=>{selected=id;draw();const panel=root.querySelector('.ed-review');if(panel)panel.open=true}});
    const lyrics=lyricsPanel({state,send,url,button,choose,wrap,running,ui:lyricUi,
      refresh:id=>perform(async()=>{state=await api(route);if(id)selected=id})});
    const motionStudio=motionStudioPanel({state,send,patch,perform,button,choose,wrap,running,ui:motionUi,
      reload:async()=>{state=await api(route);draw()}});
    const picture=picturePanel({state,ui:pictureUi,button,choose,wrap,url,running,submit:(op,args)=>perform(async()=>{
      const result=await send(op,args);
      state=op==='recut'?await api(route):result;
      pictureUi.open=op==='recut';
      pictureUi.warning=result.sync?.state==='uncertain'?result.sync.reason+'。本次未试剪，可手动指定起点。':'';
      if(result.sync?.state==='matched')pictureUi.selection={base:result.base,source:result.source,range:result.range,batch:result.batch};
      if(op==='adopt')toast('已应用换画，可撤销');
    })});
    root.replaceChildren(top,h('div',{class:'ed-grid'},bin,monitor,settings),motionStudio,lyrics,...(batch?[batch]:[]),finder,script,timeline,picture.panel,versions);
    const activeChip=track.querySelector('.ed-current');
    if(activeChip)track.scrollLeft=Math.max(0,activeChip.offsetLeft-track.offsetLeft-32);
    if(running)timer=setTimeout(()=>{if(root.isConnected)refresh()},1200);
  }
  root.ondragover=e=>{e.preventDefault();root.classList.add('ed-drag')};
  root.ondragleave=()=>root.classList.remove('ed-drag');
  root.ondrop=e=>{e.preventDefault();root.classList.remove('ed-drag');if(state.job?.state!=='running')importFiles(e.dataTransfer.files)};
  draw();
  return root;
}
