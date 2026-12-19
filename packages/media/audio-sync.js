// Estimate one constant clock offset from shared sound. Positive means the
// corresponding event occurs later on the right. Never retime or alter a file.
import {fftInPlace} from './song-analysis.js';
import {probe,run} from './tools.js';

const rate=4000,span=60,maxDelay=15;
const ms=x=>Math.round(x*1000)/1000;
const unclear=reason=>({state:'uncertain',reason});

async function decode(file,start,signal,length=span){
  const {stdout}=await run('ffmpeg',['-v','error','-ss',String(start),'-i',file,'-map','0:a:0','-vn',
    '-t',String(length),'-af','aresample=4000:first_pts=0,highpass=f=100','-ac','1','-ar',String(rate),'-f','s16le','pipe:1'],
  {step:'audio-sync',timeoutMs:90000,signal});
  const samples=new Float32Array(stdout.length/2);
  for(let i=0;i<samples.length;i++)samples[i]=stdout.readInt16LE(i*2)/32768;
  return samples;
}

// Zero padding makes the correlation linear. Partial whitening reduces the
// influence of room response without giving empty frequency bins equal weight.
function locatePeak(a,b,excerpt=false){
  const n=2**Math.ceil(Math.log2(a.length+b.length));
  const x=new Float64Array(n),y=new Float64Array(n),u=new Float64Array(n),v=new Float64Array(n);
  x.set(a);u.set(b);
  fftInPlace(x,y);fftInPlace(u,v);
  let energy=0;
  for(let i=0;i<n;i++){
    const re=x[i]*u[i]+y[i]*v[i],im=x[i]*v[i]-y[i]*u[i];
    x[i]=re;y[i]=-im;energy+=Math.abs(re)+Math.abs(im);
  }
  if(energy/n<1e-6)return null;
  const floor=energy/n*.025;
  for(let i=0;i<n;i++){
    const w=1/Math.sqrt(Math.sqrt(x[i]*x[i]+y[i]*y[i])+floor);
    x[i]*=w;y[i]*=w;
  }
  // FFT(conj(conj(X) * Y)) has the real inverse values scaled by n.
  fftInPlace(x,y);
  const min=excerpt?0:Math.max(-maxDelay*rate,2*rate-a.length),max=excerpt?b.length-a.length:Math.min(maxDelay*rate,b.length-2*rate);
  let best=0,lag=0,second=0,runnerUp=0,power=0;
  for(let i=min;i<=max;i++){
    const r=Math.abs(x[(i+n)%n]);
    if(r>best){best=r;lag=i}
    power+=r*r;
  }
  for(let i=min;i<=max;i++)if(Math.abs(i-lag)>rate*.06){
    const v=Math.abs(x[(i+n)%n]);
    if(v>second){second=v;runnerUp=i}
  }
  if(!best||best<10*Math.sqrt(power/(max-min+1))||second>best*.76)return null;
  // Normalize by actual overlap as well. Zero padding makes a repeated
  // loop's central peak look stronger merely because it shares more samples.
  const correlation=d=>{
    let aa=0,bb=0,ab=0;
    const end=Math.min(a.length,b.length-d);
    for(let i=Math.max(0,-d);i<end;i++){
      const l=a[i],r=b[i+d];
      aa+=l*l;bb+=r*r;ab+=l*r;
    }
    return Math.abs(ab)/Math.sqrt(aa*bb||1);
  };
  if(second&&correlation(runnerUp)>Math.max(.2,correlation(lag)*.84))return null;
  if(excerpt && correlation(lag)<.65)return null;
  return lag;
}

// Check time-separated regions independently. A match in just one applause,
// one clap or one repeated music loop must not align a whole take.
function confirm(a,b,lag){
  const from=Math.max(0,-lag),end=Math.min(a.length,b.length-lag);
  const n=Math.min(5,Math.floor((end-from)/rate));
  const hits=[];
  for(let i=0;i<n;i++){
    const lo=from+Math.floor(i*(end-from)/n),hi=from+Math.floor((i+1)*(end-from)/n);
    const margin=Math.ceil(rate*.025);
    let left=lo+margin,right=hi-margin;
    // Limit CPU for long clips. Prefer an audible section to a silent midpoint.
    if(right-left>rate*2){
      let best=0,at=left;
      for(let k=left;k+rate*2<=right;k+=rate/2){
        let e=0;
        for(let j=k;j<k+rate*2;j+=8)e+=Math.abs(a[j]*b[j+lag]);
        if(e>best){at=k;best=e}
      }
      left=at;right=at+rate*2;
    }
    let norm=0;
    for(let k=left;k<right;k++)norm+=a[k]*a[k];
    if(norm<1e-7*(right-left))continue;
    let best=0,peak=0;
    const values=[];
    for(let d=-margin;d<=margin;d++){
      let dot=0,other=0;
      for(let k=left;k<right;k++){
        const v=b[k+lag+d];
        other+=v*v;dot+=a[k]*v;
      }
      const corr=other<1e-7*(right-left)?0:Math.abs(dot)/Math.sqrt(norm*other);
      if(corr>best){best=corr;peak=d}
      values.push(corr);
    }
    const alt=values.reduce((r,v,j)=>Math.abs(j-margin-peak)>rate*.008?Math.max(r,v):r,0);
    if(best>=.22&&best-alt>.075)hits.push({peak,at:(left+right)/2/rate});
  }
  if(hits.length<Math.max(2,Math.ceil(n*.6)))return null;
  const offsets=hits.map(h=>h.peak).sort((a,b)=>a-b);
  if(offsets.at(-1)-offsets[0]>rate*.012||hits.at(-1).at-hits[0].at<(end-from)/rate*.32)return null;
  return {lag:lag+offsets[Math.floor(offsets.length/2)],windows:hits.length};
}

export function estimateOffset(left,right){
  if(Math.min(left.length,right.length)<rate*2.1)return unclear('可用原声太短，至少需要约两秒共同录音');
  const lag=locatePeak(left,right);
  if(lag===null)return unclear('没有唯一的共同声纹，可能是静音、重复节拍或不同录音');
  const match=confirm(left,right,lag);
  if(!match)return unclear('不同时间段的声音无法稳定对齐，可能有剪切或时钟漂移');
  const offset=ms(match.lag/rate);
  return {state:'matched',offsetSeconds:offset,windows:match.windows};
}

export async function audioOffset(left,right,{at=0,signal}={}){
  const info=await Promise.all([left,right].map(file=>probe(file,{signal})));
  if(info.some(x=>!x.audio))return unclear('至少一版没有音轨，请手动选对齐点');
  const start=Math.max(0,Math.floor(at-span/2));
  if(info.some(x=>x.duration<=start))return unclear('对应范围没有重叠的声音');
  const [a,b]=await Promise.all([left,right].map(file=>decode(file,start,signal)));
  const result=estimateOffset(a,b);
  if(result.state==='matched'){
    const {offsetSeconds:d}=result;
    result.checked=[ms(start+Math.max(0,-d)),ms(start+Math.min(a.length/rate,b.length/rate-d))];
  }
  return result;
}

// A single short excerpt may locate a word locally, never establish whole-take sync.
export async function matchExcerpt(output,source,{start,end,lo,hi,signal}){
  const [a,b]=await Promise.all([decode(output,start,signal,end-start),decode(source,lo,signal,hi-lo)]);
  if(a.length<rate*.2||b.length<a.length)return unclear('共同录音过短');
  const lag=locatePeak(a,b,true);
  return lag===null?unclear('局部原声不唯一或信号过弱，请换一段清晰的人声'): {state:'matched',offsetSeconds:ms(lag/rate)};
}
