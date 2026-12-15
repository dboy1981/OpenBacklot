import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { ProjectError } from '../../packages/project/index.js';
import { recognizer } from '../../packages/media/oral-asr.js';
import { locate } from '../../packages/media/tools.js';
import { previzKit } from '../../packages/production/previz/kit.js';
import { avatarPython } from '../../packages/media/runtime/paths.js';
import { registry, hardware, models } from '../../packages/media/runtime/asr.js';
import { avatarFiles, stageRuntime, checkRuntime, switchRecognizer } from '../../packages/media/runtime/install.js';

export const optionalTool = name => name==='avatar'||name==='whisper';

export function inspectEngine(tool, {platform=process.platform,arch=process.arch,release=os.release()}={}) {
  if (!optionalTool(tool)) throw new ProjectError('INVALID','请选择数字人或 Whisper');
  const avatar=tool==='avatar', label=avatar?'数字人主播':'Whisper 离线识别';
  const mac=platform==='darwin' && arch==='arm64' && Number.parseInt(release)>= (avatar?24:23);
  const windows=!avatar && platform==='win32' && arch==='x64';
  const scan=avatar?null:registry(), asr=scan?.active, bin=avatar?avatarPython():asr?.bin;
  const modelRoot=bin && path.resolve(path.dirname(bin),'../..');
  const present=avatar?fs.existsSync(bin)&&avatarFiles.every(f=>fs.existsSync(path.join(modelRoot,f))):Boolean(asr);
  const custom=!avatar&&Boolean(process.env.OPENBACKLOT_WHISPER_CLI||process.env.OPENBACKLOT_WHISPER_MODEL);
  const media=locate(), ffmpegReady=Boolean(media.ffmpeg&&media.ffprobe);
  const hint=avatar?'需 Apple 芯片 Mac 和 macOS 15 或更高版本。':'自动安装支持 Windows x64 或 Apple 芯片 Mac（macOS 14 起）。其他电脑可配置 whisper-cli 和多语模型，或导入 SRT / LRC。';
  const canInstall=(mac||windows)&&!custom;
  const consent=avatar?'从 GitHub 和 PyPI 下载独立 Python 3.13、依赖和数字人模型，约 430 MB。仅供个人或研究使用，禁止商用。':
    (windows?'从 GitHub 获取 Windows 版 whisper.cpp，':'启用随包的 whisper.cpp，')+'从 Hugging Face 或 ModelScope 下载多语模型，约 488 MB。';
  const message=present?'已检测到本机环境。':custom?'请核对自定义 Whisper 程序和模型路径。':canInstall?'尚未配置。':hint;
  const config={};
  if(scan){
    const machine=hardware({platform,arch});
    const choices=scan.choices.map(({id,engine,model,speakers})=>({id,engine,label:path.basename(model)+(speakers?' · 区分说话人':''),installed:true}));
    if((scan.bin||canInstall)&&!custom)for(const [id,[mb]] of Object.entries(models)){
      if(!choices.some(v=>v.id===id))choices.push({id,engine:'whisper-cli',label:id,mb,installed:false});
    }
    Object.assign(config,{machine,choices,needsCli:!scan.bin,locked:custom,selected:scan.requested,active:asr?.id??null,
      engine:asr?.engine??null,model:asr?path.basename(asr.model):null,
      fallback:!custom&&scan.requested!=='auto'&&scan.requested!==asr?.id});
  }
  return {...config,tool,label,present,canInstall,ffmpegReady,consent,state:present?'detected':canInstall?'missing':'manual',
    message:message+(!ffmpegReady?' 处理音视频还需要 FFmpeg 与 ffprobe。':'')};
}

export function createLocalEngines({inspect=inspectEngine, install=stageRuntime, check=checkRuntime,choose=switchRecognizer}={}) {
  const jobs=new Map();
  function status(tool) {
    const info=inspect(tool), job=jobs.get(tool);
    if (!job || (job.state==='ready' && (!info.present||info.fallback||job.active!==info.active))) return info;
    return {...info,...(job.device&&{verifiedDevice:job.device}),...(job.modelId&&{targetModel:job.modelId}),state:job.state,message:job.message+(!info.ffmpegReady&&job.state==='ready'?' 还需配置 FFmpeg 与 ffprobe。':'')};
  }
  function start(tool,action,modelId) {
    const info=inspect(tool);
    if(!['install','rescan'].includes(action))throw new ProjectError('INVALID','仅支持检查或安装本机引擎');
    const change=modelId!==undefined;
    if(change&&(tool!=='whisper'||action!=='install'||info.locked||typeof modelId!=='string'||
      !(modelId==='auto'?info.present:info.choices?.some(v=>v.id===modelId))))
      throw new ProjectError('INVALID','请从已检测到的识别引擎和模型中选择');
    const previous=jobs.get(tool);
    if(previous?.state==='running'){
      if(previous.modelId!==modelId&&action==='install')throw new ProjectError('CONFLICT','请等当前模型操作结束后再切换');
      return status(tool);
    }
    if(!change&&action==='install'&&!info.canInstall&&!info.present)return info;
    if(action==='rescan'&&!info.present){ jobs.delete(tool);return info; }
    const controller=new AbortController(), job={modelId,state:'running',message:'正在检查本机环境',controller};
    jobs.set(tool,job);
    const step=m=>{job.message=m;};
    job.promise=(async()=>{
      try {
        if(change){
          job.device=await choose(modelId,controller.signal,step);
          job.active=inspect(tool).active;
          job.state='ready';step('模型已验证并切换，后续识别将使用新配置。');
          return;
        }
        let verified=false;
        if(info.present){
          const files=tool==='avatar'?avatarPython():recognizer();
          try {job.device=await check(tool,files,controller.signal);verified=true;}
          catch(e){if(action!=='install'||!info.canInstall||controller.signal.aborted)throw e;}
        }
        if(!verified)job.device=await install(tool,controller.signal,step);
        if(!inspect(tool).present)throw Error('安装后未找到引擎');
        job.active=inspect(tool).active;
        job.state='ready';step('引擎与模型已通过加载测试。');
      }catch(e){
        job.state='failed';
        const reason=e.code==='ENOSPC'?'磁盘空间不足':e.message.includes('校验')?'文件校验失败':
          /fetch|HTTP|timeout|网络/i.test(e.message)?'下载失败，请检查网络':controller.signal.aborted?'已停止':'请检查系统兼容性、网络和磁盘空间';
        step(job.message+'未完成。'+reason+'，可重试。'+(change?' 已保留原来的设置。':''));
      }
    })();
    return status(tool);
  }
  return {
    status,start,
    list:()=>({avatar:status('avatar'),whisper:status('whisper'),blender:Boolean(previzKit().blender)}),
    async inspect(tool,wait) {
      const pending=jobs.get(tool);
      if(wait&&pending?.state==='running'){
        let timer;
        try {await Promise.race([pending.promise,new Promise(r=>{timer=setTimeout(r,8000);})]);}
        finally {clearTimeout(timer);}
      }
      return status(tool);
    },
    close(){for(const job of jobs.values())job.controller.abort();}
  };
}
