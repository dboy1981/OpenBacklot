import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import {locate} from '../tools.js';

const execute=promisify(execFile);
const adapter=fileURLToPath(new URL('./accelerated.py',import.meta.url));

// Setup uses the same executable, flags and device selection as real work.
export async function runRecognizer(tool,wav,{signal,language='zh',precise=false,wordClock=false,onDevice,timeout=30*60000}={}){
  const {bin,engine,model}=tool;
  const dir=path.dirname(wav), base=path.join(dir,path.parse(wav).name);
  const output=base+'.json', ffmpeg=locate().ffmpeg;
  const env={...process.env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'};
  if(ffmpeg)env.PATH=[path.dirname(ffmpeg),env.PATH].join(path.delimiter);
  const invoke=args=>execute(bin,args,{signal,timeout,maxBuffer:16*1024*1024,windowsHide:true,env});
  if(engine==='whisper'){
    await invoke([wav,'--model',model,'--output_dir',dir,'--output_format','json','--word_timestamps','True',
      '--verbose','False',...(language==='auto'?[]:['--language',language])]);
  }else if(['mlx_whisper','faster-whisper','whisperx'].includes(engine)){
    await invoke(['-I','-B',adapter,engine,model,wav,language,output]);
  }else{
    const preset=path.basename(model).match(/^ggml-(tiny|base|small|medium)(?:[.-]|$)/)?.[1];
    const cpp=async flags=>{
      const {stderr}=await invoke(['-m',model,'-f',wav,'-l',language,...flags,'-ojf','-of',base,...(onDevice?[]:['-np'])]);
      const backend=/using (Metal|CUDA|Vulkan)\S* backend/i.exec(stderr)?.[1];
      if(backend)onDevice?.(backend);
    };
    if(wordClock&&preset){
      try{await cpp(['-nfa','-dtw',preset]);}
      catch(e){
        if(signal?.aborted||!/(unknown|unrecognized|unsupported|invalid argument)/i.test(e.stderr??''))throw e;
        await cpp(['-ml','1']);
      }
    }else await cpp(precise?['-ml','1']:[]);
  }
  signal?.throwIfAborted();
  return fs.readFileSync(output);
}
