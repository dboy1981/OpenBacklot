import { msg, locale } from './i18n.js';
import {api, h, confirmDialog, showError} from './dom.js';

// The same engine status is returned to agents and the workbench. Translate
// service-owned stages only, keeping model identifiers and byte counts intact.
function engineStep(step) {
  let m = step.match(/^下载数字人模型 (\d+\/\d+)( · \d+ MB)?$/);
  if (m) return msg`下载数字人模型 ${m[1]}` + (m[2] || '');
  m = step.match(/^下载独立 Python · (\d+) MB$/);
  if (m) return msg`下载独立 Python · ${m[1]} MB`;
  m = step.match(/^下载 (.+) · (\d+ \/ \d+) MiB$/);
  if (m) return msg`下载 ${m[1]} · ${m[2]} MiB`;
  m = step.match(/^下载 Whisper (.+)$/);
  if (m) return msg`下载 Whisper ${m[1]}`;
  m = step.match(/^验证 (.+) 模型$/);
  if (m) return msg`验证 ${m[1]} 模型`;
  m = step.match(/^加载并验证 (.+)$/);
  if (m) return msg`加载并验证 ${m[1]}`;
  return msg(step);
}

export function engineMessage(text) {
  if (!text || locale === 'zh-CN') return text;
  const failure = text.match(/^(.+)未完成。(.+)，可重试。( 已保留原来的设置。)?$/);
  if (failure) {
    const summary = msg`${engineStep(failure[1])}未完成。${msg(failure[2])}，可重试。`;
    return failure[3] ? summary + ' ' + msg('已保留原来的设置。') : summary;
  }
  // A missing FFmpeg installation adds a separate sentence to the status.
  return text.split(/(?<=。) +/).map(engineStep).join(' ');
}

function modelLabel(choice) {
  const suffix = ' · 区分说话人';
  return choice.label.endsWith(suffix)
    ? choice.label.slice(0, -suffix.length) + ' · ' + msg('区分说话人') : choice.label;
}

// Poll only while an installation is visible. The service owns the job, so
// navigation and closing the tab do not interrupt it or start a second copy.
export function engineSetup(tool, initial, {compact=false}={}) {
  const box=h('div',{class:'stack small'});
  let busy=false, timer;
  async function refresh() {
    if(!box.isConnected)return;
    try {render(await api('/tools/engine?tool='+tool));}
    catch(e) {
      box.replaceChildren(h('button',{type:'button',class:'small',text:msg('重新检查本机环境'),onclick:refresh}));
    }
  }
  async function run(info,action,modelId) {
    if(busy)return;
    busy=true;
    try {
      const install=action==='install';
      const choice=info.choices?.find(c=>c.id===modelId);
      if(modelId&&choice?.mb&&!await confirmDialog(msg('下载并切换识别模型'),
        (info.needsCli?(info.machine.platform==='win32'?msg('同时从 GitHub 下载 Windows 版 whisper.cpp。'):msg('同时启用随包的 whisper.cpp。'))+' ':'')+
        msg`从 Hugging Face 或 ModelScope 下载 ${modelLabel(choice)}，约 ${choice.mb} MB。保留现有模型，通过校验和试运行后切换。`,msg('同意并下载')))return;
      if(!modelId&&install&&!await confirmDialog(msg`配置 ${msg(info.label)}`,msg(info.consent)+' '+msg('文件保存在本机 OB 目录，不修改系统 Python。下载期间可以离开本页。'),msg('同意并安装')))return;
      box.replaceChildren(h('span',{role:'status',text:msg('正在检查本机环境…')}));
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
      text:install?(failed?msg('重试安装'):msg('一键安装')):msg('验证环境'),onclick:()=>run(info,install?'install':'rescan')});
    const row=h('div',{class:'row between'},
      h('div',{class:'row'},h('b',{text:msg(info.label)}),h('span',{class:'badge '+(ready?'ok':info.state==='detected'?'':'warn'),
        text:({detected:msg('已检测到'),ready:msg('验证通过'),missing:msg('待安装'),manual:msg('手动配置'),running:msg('处理中'),failed:msg('未完成')})[info.state]})),control);
    box.replaceChildren(row,h('span',{class:'muted',role:'status',text:engineMessage(info.message)}));
    if(!compact&&info.machine){
      const {device,ram,recommended}=info.machine;
      box.append(h('span',{class:'muted',text:(info.verifiedDevice?msg('实测使用 ')+info.verifiedDevice:msg(device))+' · '+ram+msg(' GB 内存 · 建议 ')+recommended}));
      if(info.active)box.append(h('span',{text:msg('当前使用 ')+info.engine+' · '+info.model}));
      if(info.fallback)box.append(h('span',{role:'status',text:msg('上次选择的模型已不可用。')+(info.active?msg('已临时使用现有模型。'):msg('请重新安装。'))}));
      if(info.locked)box.append(h('span',{class:'muted',text:msg('自定义环境变量已指定识别工具或模型。')}));
      else if(!running&&info.choices.length){
        const picker=h('select',{'aria-label':msg('离线语音识别模型')},
          info.present?h('option',{value:'auto',selected:info.selected==='auto',text:msg('自动选择已安装模型')}):null,
          info.choices.map(c=>h('option',{value:c.id,selected:c.id===(info.present?info.selected:recommended),
            text:modelLabel(c)+' · '+(c.installed?c.engine:msg('下载 ')+c.mb+' MB')+(c.id===recommended?msg(' · 推荐'):'')})));
        const apply=h('button',{type:'button',class:'small',onclick:()=>run(info,'install',picker.value)});
        const sync=()=>{
          const choice=info.choices.find(c=>c.id===picker.value);
          apply.textContent=choice?.mb?msg('下载并切换'):msg('验证并切换');
          apply.disabled=picker.value===info.selected&&!info.fallback;
        };
        picker.addEventListener('change',sync);
        sync();
        box.append(h('div',{class:'row'},picker,apply),h('span',{class:'muted',text:msg('口播、歌词和短剧字幕共用此设置。已保存的文稿和歌词不会被改写。')}));
      }
    }
    if(install&&info.canInstall&&!running&&(compact||!info.choices?.length))box.append(h('span',{class:'muted',text:msg(info.consent)}));
    if(!info.ffmpegReady&&compact)box.append(h('a',{href:'#/settings/routing?section=local',text:msg('检查 FFmpeg 与 ffprobe')}));
    if(running)timer=setTimeout(refresh,1800);
  }
  if(initial)render(initial);
  else timer=setTimeout(refresh,0);
  return box;
}

export function engineCard(engines) {
  if(!engines)return null;
  return h('section',{class:'card stack',id:'sec-engines'},
    h('h2',{text:msg('本机识别与数字人')}),
    h('p',{class:'muted small',text:msg('只安装要用的功能。写剧本、做分镜和管理作品无需这些环境。')}),
    engineSetup('whisper',engines.whisper),engineSetup('avatar',engines.avatar),
    h('div',{class:'row small'},h('b',{text:msg('Blender 白模预演')}),
      h('span',{class:'muted',text:engines.blender?msg('已检测到本机程序'):msg('需要 Blender 4.2 或更高版本。手动安装后重新打开本页。')})));
}
