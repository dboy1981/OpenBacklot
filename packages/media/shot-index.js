// Local visual measurements, with timestamps from the decoder. No frame numbers
// are converted to time. Only a small descriptor for each representative survives.
import {run,MediaError} from './tools.js';
const width=32,height=18,pixels=width*height,bytes=pixels*3;
const ms=t=>Math.round(t*1000)/1000;

async function frames(file,start,end,still,signal){
  // Bounded blocks also bound showinfo stderr. Preserve native VFR timestamps.
  const {stdout,stderr}=await run('ffmpeg',['-hide_banner','-nostats',
    ...(still?[]:['-ss',String(start),'-t',String(ms(end-start))]),'-i',file,
    '-map','0:v:0','-an','-vf',"select='isnan(prev_selected_t)+gte(t-prev_selected_t,0.016)',scale=32:18:flags=area,format=yuv444p,showinfo=checksum=0",
    '-frames:v',still?'1':'2400','-fps_mode','passthrough','-f','rawvideo','pipe:1'],{signal,step:'shot-index'});
  const times=Array.from(stderr.matchAll(/\bn:\s*(\d+)\s+pts:\s*-?\d+\s+pts_time:([-\d.e+]+)/g),
    m=>({i:Number(m[1]),time:ms(start+Number(m[2]))}));
  if(times.length*bytes!==stdout.length||times.some((r,i)=>r.i!==i||!Number.isFinite(r.time)))
    throw new MediaError('TOOL_FAILED','镜头扫描未能核实帧时间，请缩短素材后重试');
  return times.map(({time},i)=>({time,data:stdout.subarray(i*bytes,(i+1)*bytes)}));
}

// 8 x 6 luminance cells retain layout. 4 x 3 chroma cells distinguish
// complementary sets and costumes even if luma is nearly the same.
function descriptor(data){
  const out=Buffer.alloc(72);
  for(let plane=0;plane<3;plane++){
    const w=plane?8:4,h=plane?6:3;
    let k=plane?48+(plane-1)*12:0;
    for(let y=0;y<height;y+=h)for(let x=0;x<width;x+=w){
      let sum=0;
      for(let j=0;j<h;j++)for(let i=0;i<w;i++)sum+=data[plane*pixels+(y+j)*width+x+i];
      out[k++]=Math.round(sum/(w*h));
    }
  }
  return out.toString('base64');
}

function difference(a,b){
  let y=0,chroma=0;
  for(let i=0;i<pixels;i++)y+=Math.abs(a[i]-b[i]);
  for(let i=pixels;i<bytes;i++)chroma+=Math.abs(a[i]-b[i]);
  return (y+chroma*.6)/pixels;
}

function texture(frame){
  let edge=0,visible=0;
  const a=frame.data;
  for(let i=width;i<pixels;i++){
    edge+=Math.abs(a[i]-a[i-width])+(i%width?Math.abs(a[i]-a[i-1]):0);
    if(a[i]>23&&a[i]<231)visible++;
  }
  return Math.min(1,edge/(pixels*25))+Math.min(1,visible/(pixels*.45));
}

function transitions(rows){
  for(const [i,r] of rows.entries())r.delta=i?difference(rows[i-1].data,r.data):0;
  const candidates=[];
  for(let i=1;i<rows.length;i++){
    const here=rows[i];
    if(here.delta<12)continue;
    // Test for a sharp impulse above ordinary motion on either side.
    const nearby=[];
    for(let k=Math.max(1,i-5);k<=Math.min(i+5,rows.length-1);k++)if(k!==i)nearby.push(rows[k].delta);
    nearby.sort((a,b)=>a-b);
    const baseline=nearby[Math.floor(nearby.length*.5)]??0;
    if(here.delta<baseline*2.75+7||here.delta<=rows[i-1].delta*.72||here.delta<(rows[i+1]?.delta??0)*.72)continue;
    candidates.push(i);
  }
  const cuts=[];
  for(let k=0;k<candidates.length;k++){
    const i=candidates[k],r=rows[i];
    // A short excursion that returns to the same composition is a flash.
    let back;
    for(let j=k+1;j<candidates.length&&rows[candidates[j]].time-r.time<=.14;j++){
      const next=rows[candidates[j]];
      const residual=difference(rows[i-1].data,next.data);
      if(residual<=Math.max(7,Math.min(r.delta,next.delta)*.26)){back=j;break}
    }
    if(back!==undefined){
      for(let j=i;j<candidates[back];j++)rows[j].flash=true;
      k=back;continue;
    }
    const prev=cuts.at(-1);
    if(prev&&r.time-prev.time<.12){
      if(r.delta>prev.delta)cuts[cuts.length-1]=r;
    }else cuts.push(r);
  }
  return cuts;
}

// For an estimated edit, inspect only the local neighbourhood. Neither
// entering a flash nor returning from it should attract the cut.
export async function cutOptions(file,at,duration){
  const rows=await frames(file,Math.max(0,ms(at-.65)),Math.min(duration,ms(at+.65)),false);
  const cuts=new Set(transitions(rows));
  return rows.flatMap((r,i)=>i&&!r.flash&&!rows[i-1].flash&&Math.abs(r.time-at)<=.320001?
    [{time:r.time,motion:ms(r.delta),cut:cuts.has(r)}]:[]);
}

// Prefer an interior, sharp, well-exposed frame. This is only an index for
// finding footage, never evidence that a particular action happened.
function representative(list,start,end){
  let best,value=-Infinity;
  const center=(start+end)/2;
  for(const f of list){
    const score=texture(f)-Math.min(1.8,f.delta/24)-Math.abs(f.time-center)/Math.max(.1,end-start)-(f.flash?5:0);
    if(score>value){best=f;value=score}
  }
  if(!best)return null;
  return {time:best.time,signature:descriptor(best.data)};
}

export async function shotIndex(file,start,end,{signal}={}){
  const cuts=[start],samples=[],black=[],freeze=[];
  // These small-frame observations are for choosing rough cuts. Technical
  // QC keeps its own full measurements. Carry runs across decoder blocks.
  let darkSince,stillSince,anchor;
  const finishDark=t=>{
    if(t-darkSince>=.099999)black.push([darkSince,t]);
    darkSince=undefined;
  };
  const finishStill=t=>{
    if(t-stillSince>=.499999)freeze.push([stillSince,t]);
    stillSince=undefined;
  };
  for(let left=start;left<end;left=ms(left+30)){
    const right=Math.min(end,ms(left+30));
    const rows=await frames(file,Math.max(start,ms(left-.6)),Math.min(end,ms(right+.6)),false,signal);
    const changes=transitions(rows).filter(r=>r.time>=left&&r.time<right&&r.time-start>=.12&&end-r.time>=.12);
    for(const {time,data} of rows){
      if(time<left||time>=right)continue;
      let lit=0;
      for(let i=0;i<pixels&&lit<=pixels*.02;i++)if(data[i]>37)lit++;
      if(lit<=pixels*.02)darkSince??=time;
      else if(darkSince!=null)finishDark(time);
      // Compare with the start of the hold, so even a slow pan eventually
      // moves away from the anchor instead of appearing frozen forever.
      if(!anchor||difference(anchor,data)>.9){
        if(anchor)finishStill(time);
        stillSince=time;
        anchor??=Buffer.allocUnsafe(bytes);
        data.copy(anchor);
      }
    }
    for(const r of changes)if(r.time-cuts.at(-1)>=.119999)cuts.push(r.time);
    const limits=[left,...changes.map(r=>r.time),right];
    let cursor=0;
    for(let i=1;i<limits.length;i++){
      const a=limits[i-1],b=limits[i],count=Math.ceil(ms(b-a)/2);
      for(let j=0;j<count;j++){
        const from=ms(a+(b-a)*j/count),to=ms(a+(b-a)*(j+1)/count);
        while(cursor<rows.length&&rows[cursor].time<from)cursor++;
        const first=cursor;
        while(cursor<rows.length&&rows[cursor].time<to)cursor++;
        const sample=representative(rows.slice(first,cursor),from,to);
        if(sample)samples.push(sample);
      }
    }
  }
  if(!samples.length)throw new MediaError('INPUT_INVALID','指定范围没有可核对的画面');
  finishDark(end);finishStill(end);
  return {cuts,samples,black,freeze};
}

export async function referenceFrame(file,at,duration,still=false){
  const list=await frames(file,Math.max(0,ms(at-.5)),Math.min(duration,ms(at+.5)),still);
  const best=list.reduce((a,b)=>!a||Math.abs(b.time-at)<Math.abs(a.time-at)?b:a,null);
  if(!best)throw new MediaError('INPUT_INVALID','该时间点没有可用画面，请换一个时间点');
  return {time:best.time,signature:descriptor(best.data)};
}

// Refine only a shortlist. A two-second representative is useful for
// retrieval, but the corresponding frame can be several beats earlier.
export async function refineVisualMatch(file,query,{start,end,at,score}){
  const from=Math.max(start,ms(at-1.15)),to=Math.min(end,ms(at+1.15));
  const list=await frames(file,from,to,false);
  let best={at,score};
  for(const f of list){
    if(f.time<start||f.time>=end)continue;
    const match=similarity(query,descriptor(f.data));
    if(match>best.score)best={at:f.time,score:match};
  }
  return best;
}

// Mix centered correlation and absolute color/layout distances. Flat fields
// have no spatial evidence: equal brightness is not a visual match.
export function similarity(left,right){
  const a=Buffer.from(left,'base64'),b=Buffer.from(right,'base64');
  if(a.length!==72||b.length!==72)return 0;
  let ax=0,bx=0,color=0;
  for(let i=0;i<48;i++){ax+=a[i];bx+=b[i]}
  ax/=48;bx/=48;
  let dot=0,aa=0,bb=0,layout=0;
  for(let i=0;i<48;i++){
    const x=a[i]-ax,y=b[i]-bx;
    aa+=x*x;bb+=y*y;dot+=x*y;layout+=Math.abs(x-y);
  }
  if(Math.min(aa,bb)<48*25){
    // Some compositions have almost uniform luma but strong color blocks.
    // Require actual spatial variation in those blocks, not just a hue.
    dot=aa=bb=0;
    for(const start of [48,60]){
      let u=0,v=0;
      for(let i=start;i<start+12;i++){u+=a[i];v+=b[i]}
      for(let i=start;i<start+12;i++){
        const x=a[i]-u/12,y=b[i]-v/12;
        aa+=x*x;bb+=y*y;dot+=x*y;
      }
    }
    if(Math.min(aa,bb)<24*36)return 0;
  }
  for(let i=48;i<72;i++)color+=Math.abs(a[i]-b[i]);
  const corr=Math.max(0,dot/Math.sqrt(aa*bb));
  const cost=layout/(48*50)+color/(24*45)+Math.abs(ax-bx)/140;
  return Math.min(1,corr*.58+Math.exp(-cost)*.42);
}
