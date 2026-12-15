// Lightweight local accompaniment suppression. Repeating spectral energy is
// attenuated in overlapping windows. The stem is only used for recognition.
import {decodeMono,fftInPlace,transcribeSong} from './song-analysis.js';
import {run} from './tools.js';
import {setImmediate as yieldLoop} from 'node:timers/promises';

export async function foreground(samples,signal){
  const size=1024,hop=256,half=size/2;
  const out=new Float32Array(samples.length);
  const win=Float64Array.from({length:size},(_,i)=>Math.sin(Math.PI*(i+.5)/size));
  for(let base=-size;base<samples.length;base+=hop*192){
    signal?.throwIfAborted();
    const rows=[],bed=new Float64Array(half+1);
    for(let pos=base;pos<base+hop*192&&pos<samples.length;pos+=hop){
      const re=new Float64Array(size),im=new Float64Array(size);
      for(let i=0;i<size;i++)re[i]=(samples[pos+i]??0)*win[i];
      fftInPlace(re,im);
      for(let i=0;i<=half;i++)bed[i]+=Math.hypot(re[i],im[i]);
      rows.push({pos,re,im});
    }
    for(const {pos,re,im} of rows){
      for(let i=0;i<size;i++){
        const k=Math.min(i,size-i),mag=Math.hypot(re[i],im[i]);
        const mask=k<5||k>440?.1:Math.max(.24,1-.82*bed[k]/rows.length/(mag+1e-9));
        re[i]*=mask;im[i]*=-mask;
      }
      fftInPlace(re,im);
      for(let i=0;i<size;i++)if(pos+i>=0&&pos+i<out.length)out[pos+i]+=win[i]*re[i]/(2*size);
    }
    await yieldLoop();
  }
  return out;
}

export async function recognizeSong(file,wav,job,language,separate,wordClock=false,tool){
  const signal=job.controller.signal;
  if(separate){
    job.step='本机分离人声与重复伴奏';
    const {samples}=await decodeMono(file,{sampleRate:16000,signal});
    const voice=await foreground(samples,signal);
    await run('ffmpeg',['-v','error','-f','f32le','-ar','16000','-ac','1','-i','pipe:0','-c:a','pcm_s16le',wav],
      {signal,input:Buffer.from(voice.buffer)});
  }
  job.step='本机识别演唱时间';
  const result=await transcribeSong(separate?wav:file,{signal,language,precise:true,wordClock,tool});
  signal.throwIfAborted();
  return result;
}
