// Compare presentation timestamps, never ordinal frame numbers. A shorter take
// bounds the common window. Deliberately do not stretch one version to fit.
import {run,probe,MediaError} from './tools.js';

const ms=n=>Math.round(n*1000)/1000;
const width=384,height=256;
const check=(ok,message)=>{if(!ok)throw new MediaError('INVALID',message)};

async function sample(file,at){
  const {stdout,stderr}=await run('ffmpeg',[
    '-hide_banner','-nostats','-copyts','-start_at_zero','-ss',String(at),'-i',file,
    '-map','0:v:0','-an','-vf',
    'showinfo,scale=384:256:force_original_aspect_ratio=decrease,pad=384:256:(ow-iw)/2:(oh-ih)/2,setsar=1,format=rgb24',
    '-frames:v','1','-fps_mode','passthrough','-f','rawvideo','-'
  ],{step:'pair',timeoutMs:30000});
  const time=Number(stderr.match(/\bn:\s*0\s+pts:\s*-?\d+\s+pts_time:([^\s]+)/)?.[1]);
  check(stdout.length===width*height*3 && Number.isFinite(time),'在 '+at+' 秒未取到可核验的画面，请选择稍早的时间点');
  return {data:stdout,time:ms(time)};
}

export async function pairedFrames(left,right,{times,offset=0}={}){
  const [a,b]=await Promise.all([probe(left),probe(right)]);
  const da=a.video?.duration,db=b.video?.duration;
  check(da>0 && db>0,'画面对照需要两段可读取的视频');
  const start=Math.max(0,-offset),end=Math.min(da,db-offset);
  check(Number.isFinite(offset)&&start<end,'两版没有重叠画面，请核对偏移秒数');
  if(times===undefined){
    // Stay clear of the last partial frame, particularly in low-fps footage.
    const limit=Math.max(start,end-Math.max(1/(a.video.fps||24),1/(b.video.fps||24)));
    times=[...new Set([.1,.5,.9].map(k=>Math.min(limit,start+k*(end-start))))];
  }
  check(Array.isArray(times)&&times.length>=1&&times.length<=6&&times.every(t=>Number.isFinite(t)&&t>=start&&t<end),
    '请在两版重叠区间内指定 1–6 个左侧视频时间点，结束点不包含在内');
  const rows=[],stride=width*3;
  const pixels=Buffer.alloc(2*height*stride*times.length);
  for(const at of times){
    const [l,r]=await Promise.all([sample(left,at),sample(right,at+offset)]);
    for(let i=0;i<height;i++){
      const dest=(rows.length*height+i)*stride*2;
      l.data.copy(pixels,dest,i*stride,(i+1)*stride);
      r.data.copy(pixels,dest+stride,i*stride,(i+1)*stride);
    }
    rows.push({requested:ms(at),left:l.time,right:r.time});
  }
  const {stdout:png}=await run('ffmpeg',['-v','error','-f','rawvideo','-pix_fmt','rgb24','-s',2*width+'x'+height*rows.length,
    '-i','pipe:0','-frames:v','1','-c:v','png','-f','image2pipe','pipe:1'],{input:pixels,step:'pair',timeoutMs:15000});
  return {png,offset,overlap:[ms(start),ms(end)],rows};
}
