// Source-space operations, evaluated before retiming and fitting the output.
// The timeline stores parameters only. No filter text or path comes from clients.
import {ProjectError} from '../../packages/project/index.js';
import {run,probe} from '../../packages/media/tools.js';
import {followFace} from '../../packages/media/nano/framing.js';
import {trackVideoMask} from './mask-motion.js';
import {keyColor,keyFilter,parseHex} from '../../packages/media/chroma-key.js';

const need=(ok,msg)=>{if(!ok)throw new ProjectError('INVALID',msg)};
const unit=n=>Number.isFinite(n)&&n>=0&&n<=1;
const only=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k));
const round=x=>Math.round(x*1e5)/1e5;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));

export function effectsFor(c,item,assets){
  const f=c.fx;
  if(f==null)return {};
  need(only(f,['stabilize','enhance','denoise','voice','match','amount','follow','mask','key']),'未知修复选项');
  for(const k of ['stabilize','enhance','denoise'])need(f[k]===undefined||typeof f[k]==='boolean','修复开关应为布尔值');
  need(!f.stabilize||item.kind==='video','防抖需要视频');
  need(f.voice===undefined||['dialogue','center','side'].includes(f.voice),'未知的人声处理模式');
  need(!(f.voice||f.denoise)||item.hasAudio,'此段没有可处理的音轨');
  need(f.match===undefined||assets.some(a=>a.id===f.match&&['video','image'].includes(a.kind)&&a.id!==item.id),'请选择另一份视频或图片作颜色参考');
  need(f.amount===undefined||f.match&&unit(f.amount),'颜色匹配强度应为 0–1');
  for(const k of ['follow','mask']){
    const b=f[k];
    if(b===undefined)continue;
    need(only(b,k==='mask'?['x','y','w','h','mode','track']:['x','y','w','h','steady'])&&
      (b.steady===undefined||typeof b.steady==='boolean')&&
      [b.x,b.y,b.w,b.h].every(unit)&&b.w*item.width>=8&&b.h*item.height>=8&&
      b.x+b.w<=1.000001&&b.y+b.h<=1.000001,'框选范围应在原画面内，宽高至少 8 像素');
    if(k==='mask')need(['blur','brighten','desaturate'].includes(b.mode)&&(b.track===undefined||typeof b.track==='boolean'),'请选择模糊、提亮或去色');
  }
  if(f.key!==undefined){
    const k=f.key,within=(x,a,b)=>x===undefined||Number.isFinite(x)&&x>=a&&x<=b;
    need(only(k,['color','similarity','blend','despill','background','backdrop'])&&keyColor(k.color??'green')&&
      within(k.similarity,.01,.6)&&within(k.blend,0,.3)&&(k.despill===undefined||typeof k.despill==='boolean'),
      '抠像参数无效：color 为 green、blue 或 #RRGGBB，similarity 为 0.01–0.6，blend 为 0–0.3');
    need((k.background===undefined)!==(k.backdrop===undefined),'抠像后请选一个背景：background 填素材编号，或 backdrop 填 #RRGGBB');
    need(k.background===undefined||assets.some(a=>a.id===k.background&&['video','image'].includes(a.kind)&&a.id!==item.id),
      '抠像背景须是本作品里的另一份视频或图片');
    need(k.backdrop===undefined||parseHex(k.backdrop),'纯色背景须为 #RRGGBB');
    need(!f.follow&&!f.mask&&c.fit!=='blur','抠像不能与主体跟随、局部遮罩或虚化铺底同时使用');
  }
  if(f.follow||f.mask?.track){
    need(item.kind==='video'&&c.end-c.start<=10.000001,'跟踪仅支持 10 秒内的视频片段，长镜头请先分割');
    need(!f.stabilize,'跟踪使用原画坐标，请勿同时开启防抖');
    if(f.follow)need(c.fit==='crop','主体跟随需要裁切填满');
  }
  return Object.keys(f).length?{fx:structuredClone(f)}:{};
}

// Median of three sampled RGB averages limits the influence of a single flash.
async function sampleRGB(file,start,end,still,signal){
  const samples=[];
  for(const t of still?[0]:[.2,.5,.8]){
    const {stdout}=await run('ffmpeg',['-v','error',...(still?[]:['-ss',String(start+(end-start)*t)]),
      '-i',file,'-frames:v','1','-vf','scale=32:18:flags=area,format=rgb24','-f','rawvideo','-'],{signal});
    if(stdout.length!==32*18*3)continue;
    const rgb=[0,0,0];
    for(let i=0;i<stdout.length;i++)rgb[i%3]+=stdout[i]/576;
    samples.push(rgb);
  }
  need(samples.length,'无法读取调色参考帧');
  return [0,1,2].map(k=>samples.map(s=>s[k]).sort((a,b)=>a-b)[Math.floor(samples.length/2)]);
}

// Piecewise linear interpolation at source timestamps. FFmpeg evaluates
// crop and overlay positions per frame. Balanced branches limit parser depth.
function curve(points){
  const segment=(lo,hi)=>{
    if(lo===hi)return String(points[lo][1]);
    if(hi===lo+1){
      const [t,a]=points[lo],[u,b]=points[hi];
      return a===b?String(a):'('+a+'+('+round(b-a)+')*clip((t-'+t+')/'+round(u-t)+',0,1))';
    }
    const mid=(lo+hi)>>1;
    return 'if(lt(t,'+points[mid][0]+'),'+segment(lo,mid)+','+segment(mid,hi)+')';
  };
  return segment(0,points.length-1);
}
async function positions(file,c,b,signal,aspectRatio,outputRatio){
  const result=await trackVideoMask(file,c.start,c.end,{left:b.x,top:b.y,right:b.x+b.w,bottom:b.y+b.h},signal);
  need(result.lostAt==null,'原片 '+result.lostAt+' 秒跟踪中断。'+result.reason);
  if(b.steady){
    const {frames}=result;
    const boxes=frames.map(({dx,dy})=>[b.x+dx,b.y+dy,b.w,b.h]);
    const {points,missed}=followFace(boxes,aspectRatio,outputRatio,
      fraction=>frames[Math.floor(fraction*frames.length)].at);
    need(!missed.length,'原片 '+missed[0]+' 秒的主体框无法完整放入目标画幅，请缩小选框或调整画幅');
    return axis=>curve(points.map(p=>[round(p.at-c.start),round(p[axis])]));
  }
  return axis=>curve(result.frames.map(r=>[round(r.at-c.start),round(b[axis]+r['d'+axis])]));
}

export async function effectGraph(c,asset,file,signal,outputRatio){
  const f=c.fx??{},a=asset(c.id),filters=[],audio=[];
  if(f.stabilize)filters.push('deshake=rx=16:ry=16:edge=mirror');
  if(f.enhance)filters.push('hqdn3d=2:1.5:3:2','unsharp=5:5:0.65:5:5:0');
  if(f.match){
    const ref=asset(f.match);
    const rgb=await sampleRGB(file(c.id),c.start,c.end,a.kind==='image',signal);
    const goal=await sampleRGB(file(ref.id),0,ref.duration,ref.kind==='image',signal);
    const delta=rgb.map((x,i)=>Math.round(clamp(goal[i]-x,-60,60)*(f.amount??.65)));
    filters.push('lutrgb='+['r','g','b'].map((k,i)=>k+"='clip(val+("+delta[i]+"),0,255)'").join(':'),'format=yuv420p');
  }
  if(f.mask){
    const b=f.mask;
    const pos=b.track?await positions(file(c.id),c,b,signal):axis=>String(b[axis]);
    const x=pos('x'),y=pos('y');
    const operation={blur:'gblur=sigma=12',brighten:'eq=brightness=0.15',desaturate:'hue=s=0'}[b.mode];
    filters.push("split[clean][roi];[roi]crop=trunc(iw*"+b.w+"/2)*2:trunc(ih*"+b.h+"/2)*2:'iw*"+x+"':'ih*"+y+"',"+operation+
      "[patch];[clean][patch]overlay='W*"+x+"':'H*"+y+"':shortest=1");
  }
  let crop;
  if(f.follow){
    const b=f.follow;
    const pos=await positions(file(c.id),c,b,signal,a.width/a.height,outputRatio);
    crop=['x','y'].map((k,i)=>{
      const dim=i?'h':'w';
      return "'clip(i"+dim+"*("+pos(k)+"+"+(b.steady?0:(i?b.h:b.w)/2)+")-o"+dim+"/2,0,i"+dim+"-o"+dim+")'";
    }).join(':');
  }
  if(f.voice){
    const {audio:stream}=await probe(file(c.id),{signal});
    need(stream?.channels===2,'声道分离需要双声道原片，单声道可使用降噪');
    if(f.voice==='dialogue')audio.push('dialoguenhance=original=0:enhance=2','pan=mono|c0=FC');
    else audio.push('pan=mono|c0=0.5*c0'+(f.voice==='center'?'+':'-')+'0.5*c1');
  }
  if(f.denoise)audio.push('highpass=f=70','afftdn=nr=12:nf=-38:tn=1');
  let key;
  if(f.key){
    const k=f.key,back=k.background&&asset(k.background);
    key={filter:keyFilter({color:k.color??'green',similarity:k.similarity??.12,blend:k.blend??.05,despill:k.despill!==false}),
      ...(back?{file:file(back.id),still:back.kind==='image'}:{color:k.backdrop})};
  }
  return {before:filters.length?filters.join(',')+',':'',crop,audio,key};
}
