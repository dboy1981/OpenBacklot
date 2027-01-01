// Compare presentation timestamps, never ordinal frame numbers. A shorter take
// bounds the common window. Deliberately do not stretch one version to fit.
import {run,probe,MediaError} from './tools.js';
import {compareRgbFrames,regionDiffWarnings} from './nano/lookdev-diff.js';

const ms=n=>Math.round(n*1000)/1000;
const width=384,height=256,DIFF_SIDE=160;
const check=(ok,message)=>{if(!ok)throw new MediaError('INVALID',message)};

function parseRegions(regions,video){
  if(regions==null)return null;
  check(regions&&typeof regions==='object'&&!Array.isArray(regions),'regions 须为对象，如 {edit:[x,y,w,h], protect:[x,y,w,h]}');
  const keys=Object.keys(regions);
  check(keys.length>0&&keys.every(k=>k==='edit'||k==='protect'),'regions 仅支持 edit 与 protect 字段');
  const vw=Number(video?.width),vh=Number(video?.height);
  check(vw>0&&vh>0,'regions 需要左侧视频有有效画面尺寸');
  const parseList=(val,label)=>{
    if(val==null)return null;
    const isSingle=Array.isArray(val)&&val.length===4&&val.every(n=>typeof n==='number'||typeof n==='string');
    const boxes=isSingle?[val]:val;
    check(Array.isArray(boxes)&&boxes.length>0&&boxes.length<=16,`${label} 须为 [x, y, 宽, 高] 或最多 16 个框的数组`);
    return boxes.map((b,idx)=>{
      check(Array.isArray(b)&&b.length===4&&b.every(n=>Number.isFinite(Number(n))),`${label}${isSingle?'':`[${idx}]`} 须为 [x, y, 宽, 高]`);
      const [x,y,w,h]=b.map(n=>Math.round(Number(n)));
      check(w>=2&&h>=2&&x>=0&&y>=0&&x+w<=vw&&y+h<=vh,`${label}${isSingle?'':`[${idx}]`} 超出左侧视频画面（${vw}x${vh}）`);
      return [x/vw,y/vh,w/vw,h/vh];
    });
  };
  const edit=parseList(regions.edit,'regions.edit');
  const protect=parseList(regions.protect,'regions.protect');
  check(edit||protect,'regions 至少提供 edit 或 protect 之一');
  return {...(edit?{edit}:{}),...(protect?{protect}:{})};
}

function contentBox(video){
  const vw=Number(video?.width)||width,vh=Number(video?.height)||height;
  const s=Math.min(width/vw,height/vh);
  const dw=Math.max(1,Math.min(width,Math.round(vw*s)));
  const dh=Math.max(1,Math.min(height,Math.round(vh*s)));
  return {ox:Math.floor((width-dw)/2),oy:Math.floor((height-dh)/2),dw,dh};
}

function extractPatch(rgb,{ox,oy,dw,dh},side=DIFF_SIDE){
  const out=Buffer.allocUnsafe(side*side*3);
  for(let y=0;y<side;y++){
    const sy=oy+Math.min(dh-1,Math.floor(((y+0.5)*dh)/side));
    for(let x=0;x<side;x++){
      const sx=ox+Math.min(dw-1,Math.floor(((x+0.5)*dw)/side));
      const srcO=(sy*width+sx)*3;
      const dstO=(y*side+x)*3;
      out[dstO]=rgb[srcO];
      out[dstO+1]=rgb[srcO+1];
      out[dstO+2]=rgb[srcO+2];
    }
  }
  return out;
}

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

export async function pairedFrames(left,right,{times,offset=0,regions=null}={}){
  const [a,b]=await Promise.all([probe(left),probe(right)]);
  const da=a.video?.duration,db=b.video?.duration;
  check(da>0 && db>0,'画面对照需要两段可读取的视频');
  const normRegions=parseRegions(regions,a.video);
  const start=Math.max(0,-offset),end=Math.min(da,db-offset);
  check(Number.isFinite(offset)&&start<end,'两版没有重叠画面，请核对偏移秒数');
  if(times===undefined){
    // Stay clear of the last partial frame, particularly in low-fps footage.
    const limit=Math.max(start,end-Math.max(1/(a.video.fps||24),1/(b.video.fps||24)));
    times=[...new Set([.1,.5,.9].map(k=>Math.min(limit,start+k*(end-start))))];
  }
  check(Array.isArray(times)&&times.length>=1&&times.length<=6&&times.every(t=>Number.isFinite(t)&&t>=start&&t<end),
    '请在两版重叠区间内指定 1–6 个左侧视频时间点，结束点不包含在内');
  const boxA=contentBox(a.video),boxB=contentBox(b.video);
  const rows=[],stride=width*3;
  const warnings=[];
  const seenWarn=new Set();
  const addWarn=w=>{if(w&&!seenWarn.has(w)){seenWarn.add(w);warnings.push(w);}};
  const pixels=Buffer.alloc(2*height*stride*times.length);
  for(const at of times){
    const [l,r]=await Promise.all([sample(left,at),sample(right,at+offset)]);
    for(let i=0;i<height;i++){
      const dest=(rows.length*height+i)*stride*2;
      l.data.copy(pixels,dest,i*stride,(i+1)*stride);
      r.data.copy(pixels,dest+stride,i*stride,(i+1)*stride);
    }
    const diff=compareRgbFrames(extractPatch(l.data,boxA),extractPatch(r.data,boxB),DIFF_SIDE,normRegions||{});
    if(diff)for(const w of regionDiffWarnings(diff))addWarn(`@${ms(at)}s ${w}`);
    rows.push({requested:ms(at),left:l.time,right:r.time,...(diff?{diff}:{})});
  }
  if(!warnings.length&&rows.length&&rows.every(r=>r.diff&&r.diff.meanAbsDiff<0.5)){
    addWarn('采样时间点看不出画面差别；如果这是改前改后对比，请确认改动已生效');
  }
  const {stdout:png}=await run('ffmpeg',['-v','error','-f','rawvideo','-pix_fmt','rgb24','-s',2*width+'x'+height*rows.length,
    '-i','pipe:0','-frames:v','1','-c:v','png','-f','image2pipe','pipe:1'],{input:pixels,step:'pair',timeoutMs:15000});
  return {png,offset,overlap:[ms(start),ms(end)],rows,...(warnings.length?{warnings}:{})};
}
