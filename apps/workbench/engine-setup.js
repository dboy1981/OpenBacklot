import {api, h, confirmDialog, showError} from './dom.js';

// Poll only while an installation is visible. The service owns the job, so
// navigation and closing the tab do not interrupt it or start a second copy.
export function engineSetup(tool, initial, {compact=false}={}) {
  const box=h('div',{class:'stack small'});
  let busy=false, timer;
  async function refresh() {
    if(!box.isConnected)return;
    try {render(await api('/tools/engine?tool='+tool));}
    catch(e) {
      box.replaceChildren(h('button',{type:'button',class:'small',text:'重新检查本机环境',onclick:refresh}));
    }
  }
  async function run(info,action,modelId) {
    if(busy)return;
    busy=true;
    try {
      const install=action==='install';
      const choice=info.choices?.find(c=>c.id===modelId);
      if(modelId&&choice?.mb&&!await confirmDialog('下载并切换识别模型',
        (info.needsCli?(info.machine.platform==='win32'?'同时从 GitHub 下载 Windows 版 whisper.cpp。':'同时启用随包的 whisper.cpp。'):'')+
        '从 Hugging Face 或 ModelScope 下载 '+choice.label+'，约 '+choice.mb+' MB。保留现有模型，通过校验和试运行后切换。','同意并下载'))return;
      if(!modelId&&install&&!await confirmDialog('配置 '+info.label,info.consent+'文件保存在本机 OB 目录，不修改系统 Python。下载期间可以离开本页。','同意并安装'))return;
      box.replaceChildren(h('span',{role:'status',text:'正在检查本机环境…'}));
      render(await api('/tools/repair',{method:'POST',body:{tool,action,confirmed:install,modelId}}));
    } catch(e){showError(e); render(info);}
    finally{busy=false;}
  }
  function render(info) {
    clearTimeout(timer);
    const running=info.state==='running', failed=info.state==='failed', ready=info.state==='ready';
    if(compact&&info.present&&info.ffmpegReady&&!running&&!failed){box.replaceChildren();return;}
    const install=!info.present||(failed&&!info.choices?.length);
    const control=running||install&&(!info.canInstall||(!compact&&info.choices?.length))?null:h('button',{type:'button',class:'small'+(install?' primary':''),
      text:install?(failed?'重试安装':'一键安装'):'验证环境',onclick:()=>run(info,install?'install':'rescan')});
    const row=h('div',{class:'row between'},
      h('div',{class:'row'},h('b',{text:info.label}),h('span',{class:'badge '+(ready?'ok':info.state==='detected'?'':'warn'),
        text:({detected:'已检测到',ready:'验证通过',missing:'待安装',manual:'手动配置',running:'处理中',failed:'未完成'})[info.state]})),control);
    box.replaceChildren(row,h('span',{class:'muted',role:'status',text:info.message}));
    if(!compact&&info.machine){
      const {device,ram,recommended}=info.machine;
      box.append(h('span',{class:'muted',text:(info.verifiedDevice?'实测使用 '+info.verifiedDevice:device)+' · '+ram+' GB 内存 · 建议 '+recommended}));
      if(info.active)box.append(h('span',{text:'当前使用 '+info.engine+' · '+info.model}));
      if(info.fallback)box.append(h('span',{role:'status',text:'上次选择的模型已不可用。'+(info.active?'已临时使用现有模型。':'请重新安装。')}));
      if(info.locked)box.append(h('span',{class:'muted',text:'自定义环境变量已指定识别工具或模型。'}));
      else if(!running&&info.choices.length){
        const picker=h('select',{'aria-label':'离线语音识别模型'},
          info.present?h('option',{value:'auto',selected:info.selected==='auto',text:'自动选择已安装模型'}):null,
          info.choices.map(c=>h('option',{value:c.id,selected:c.id===(info.present?info.selected:recommended),
            text:c.label+' · '+(c.installed?c.engine:'下载 '+c.mb+' MB')+(c.id===recommended?' · 推荐':'')})));
        const apply=h('button',{type:'button',class:'small',onclick:()=>run(info,'install',picker.value)});
        const sync=()=>{
          const choice=info.choices.find(c=>c.id===picker.value);
          apply.textContent=choice?.mb?'下载并切换':'验证并切换';
          apply.disabled=picker.value===info.selected&&!info.fallback;
        };
        picker.addEventListener('change',sync);
        sync();
        box.append(h('div',{class:'row'},picker,apply),h('span',{class:'muted',text:'口播、歌词和短剧字幕共用此设置。已保存的文稿和歌词不会被改写。'}));
      }
    }
    if(install&&info.canInstall&&!running&&(compact||!info.choices?.length))box.append(h('span',{class:'muted',text:info.consent}));
    if(!info.ffmpegReady&&compact)box.append(h('a',{href:'#/settings/routing?section=local',text:'检查 FFmpeg 与 ffprobe'}));
    if(running)timer=setTimeout(refresh,1800);
  }
  if(initial)render(initial);
  else timer=setTimeout(refresh,0);
  return box;
}

export function engineCard(engines) {
  if(!engines)return null;
  return h('section',{class:'card stack',id:'sec-engines'},
    h('h2',{text:'本机识别与数字人'}),
    h('p',{class:'muted small',text:'只安装要用的功能。写剧本、做分镜和管理作品无需这些环境。'}),
    engineSetup('whisper',engines.whisper),engineSetup('avatar',engines.avatar),
    h('div',{class:'row small'},h('b',{text:'Blender 白模预演'}),
      h('span',{class:'muted',text:engines.blender?'已检测到本机程序':'需要 Blender 4.2 或更高版本。手动安装后重新打开本页。'})));
}
