// A same-time replacement is a hypothesis, never a cut decision. Decode just
// the two sides of each join and keep the real presentation timestamps.
import { run } from './tools.js';

const step = 'reuse_seams';
const round = n => Math.round(n*10)/10;

async function edge(file, start, end, before) {
  const {stdout,stderr} = await run('ffmpeg',[
    '-hide_banner','-v','info','-copyts','-start_at_zero','-ss',String(start),'-i',file,
    '-map','0:v:0','-an','-vf','trim=end='+end+',scale=240:240:force_original_aspect_ratio=decrease,format=rgb24,showinfo',
    '-frames:v','64','-fps_mode','passthrough','-f','rawvideo','-'
  ],{step,timeoutMs:15000});
  const frames=[];
  let offset=0;
  for (const m of stderr.matchAll(/\bn:\s*(\d+)\s+pts:\s*-?\d+\s+pts_time:([^\s]+)[^\n]*?\bs:(\d+)x(\d+)/g)) {
    const time=Number(m[2]),w=Number(m[3]),h=Number(m[4]),size=w*h*3;
    if (offset+size>stdout.length || !size || !Number.isFinite(time)) return [];
    if (time>=start && time<end && (!frames.length || time>frames.at(-1).time))
      frames.push({time,w,h,rgb:stdout.subarray(offset,offset+size)});
    offset+=size;
  }
  if (offset!==stdout.length || frames.length<2 || frames.length>=64) return [];
  // Compare motion over roughly 1/10 s rather than a single source frame.
  const anchor=before ? frames.at(-1) : frames[0];
  const others=before ? frames.slice(0,-1) : frames.slice(1);
  const dist=f=>Math.abs(Math.abs(f.time-anchor.time)-.1);
  const other=others.reduce((a,b)=>dist(b)<dist(a)?b:a);
  return before ? [other,anchor] : [anchor,other];
}

// Spatial residual removes a uniform exposure change. The two adjacent
// differences estimate image activity, not the motion of an identified actor.
function delta(a,b) {
  const n=a.rgb.length/3;
  let y=0,u=0,v=0;
  const differences=new Float32Array(n);
  for (let i=0,j=0;i<a.rgb.length;i+=3,j++) {
    const r=b.rgb[i]-a.rgb[i],g=b.rgb[i+1]-a.rgb[i+1],blue=b.rgb[i+2]-a.rgb[i+2];
    const l=.299*r+.587*g+.114*blue;
    y+=l; u+=(blue-l)*.564; v+=(r-l)*.713;
    differences[j]=l;
  }
  const mean=y/n;
  let spatial=0;
  for (const d of differences) spatial+=Math.abs(d-mean);
  return {luma:round(Math.abs(mean)),chroma:round(Math.max(Math.abs(u),Math.abs(v))/n),spatial:round(spatial/n)};
}

export function compareJoin([a,b,c,d]) {
  const change=delta(b,c);
  const activity=(x,y)=>round(delta(x,y).spatial*.1/(y.time-x.time));
  const before=activity(a,b), after=activity(c,d);
  const flags=[];
  if (change.luma>14) flags.push('亮度');
  if (change.chroma>8) flags.push('色偏');
  if (change.spatial>Math.max(14,1.6*Math.max(before,after))) flags.push('画面布局');
  if (Math.abs(before-after)>6 && Math.max(before,after)>2.5*Math.min(before,after)) flags.push('运动量');
  return {times:[a.time,b.time,c.time,d.time],...change,activity:[before,after],flags};
}

async function sheet(rows) {
  const {w,h}=rows[0][0];
  const width=4*w+12,height=rows.length*(h+6)-6;
  const rgb=Buffer.alloc(width*height*3,24);
  rows.forEach((row,k)=>row.forEach((frame,i)=>{
    const x=i*(w+2)+(i>=2?6:0);
    for(let y=0;y<h;y++) frame.rgb.copy(rgb,((k*(h+6)+y)*width+x)*3,y*w*3,(y+1)*w*3);
  }));
  const {stdout}=await run('ffmpeg',['-v','error','-f','rawvideo','-pixel_format','rgb24','-video_size',
    width+'x'+height,'-i','pipe:0','-frames:v','1','-c:v','png','-f','image2pipe','-'],
    {input:rgb,step,timeoutMs:15000});
  return stdout;
}

export async function compareReplacement(current, donor, [start,end], duration) {
  const joins=[], rows=[];
  if (!Number.isFinite(duration) || end>duration+.00001)
    return {joins:[{unknown:'当前版时长不足或未知，不能按同一时间段比较'}]};
  for (const [side,at,left,right] of [
    ['切入',start,[current,Math.max(0,start-.25),start],[donor,start,Math.min(end,start+.25)]],
    ['切出',end,[donor,Math.max(start,end-.25),end],[current,end,Math.min(duration,end+.25)]]
  ]) {
    if (at===0 || at>=duration-.00001) continue;
    const join={side,at};
    joins.push(join);
    try {
      const [before,after]=await Promise.all([edge(...left,true),edge(...right,false)]);
      if (before.length!==2 || after.length!==2 || at-before[1].time>.125 || after[0].time-at>.125) {
        join.unknown='接点附近缺少连续帧';
        continue;
      }
      const pictures=[...before,...after];
      const ref=rows[0]?.[0] ?? pictures[0];
      if (pictures.some(f=>f.w!==ref.w || f.h!==ref.h)) {
        join.unknown='两版画幅不匹配';
        continue;
      }
      rows.push(pictures);
      Object.assign(join,{row:rows.length},compareJoin(pictures));
    } catch {
      join.unknown='接点解码失败';
    }
  }
  if (!rows.length) return {joins};
  try { return {joins,png:await sheet(rows)}; }
  catch { return {joins,previewError:'未能生成接点对照图'}; }
}
