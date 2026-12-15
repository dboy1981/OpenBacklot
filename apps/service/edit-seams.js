// Compare source frames around a replacement, not encoded preview timestamps.
import {createHash} from 'node:crypto';
import {run} from '../../packages/media/tools.js';
import {clipTimes} from './edit-timeline.js';
import {mappedCues} from './edit-sound.js';
import {ProjectError} from '../../packages/project/index.js';

const ms=t=>Math.round(t*1000)/1000;
const span=c=>(c.end-c.start)/c.speed;
const size=32*18;
async function probeEdge(p,s,c,side,file){
  const a=s.assets.find(v=>v.id===c.id);
  const dt=Math.min(.36,span(c))*c.speed;
  const start=side==='left'?c.end-dt:c.start;
  const key='edit-join-v1-'+[start,dt,c.speed].join('-');
  const cached=p.media.measurement(a.digest,key);
  if(cached)return cached;
  const input=['-v','error','-ss',String(start),'-t',String(dt),'-i',file(c.id)];
  const {stdout}=await run('ffmpeg',[...input,'-an','-vf','setpts=PTS-STARTPTS,fps='+25/c.speed+',scale=32:18:flags=area,format=gray','-frames:v','9','-f','rawvideo','-']);
  const frames=[];
  for(let i=0;i+size<=stdout.length;i+=size)frames.push(stdout.subarray(i,i+size).toString('base64'));
  let levels=[];
  if(a.hasAudio){
    const {stdout:pcm}=await run('ffmpeg',[...input,'-vn','-ac','1','-ar','8000','-f','s16le','-']);
    const width=Math.round(320*c.speed);
    for(let i=0;i<frames.length;i++){
      let sum=0,n=0;
      for(let j=i*width;j<(i+1)*width&&2*j+1<pcm.length;j++){
        sum+=(pcm.readInt16LE(2*j)/32768)**2;n++;
      }
      levels.push(n?Math.sqrt(sum/n):0);
    }
  }
  const result={frames,levels};
  p.media.saveMeasurement(a.digest,key,result);
  return result;
}
function difference(a,b){
  let d=0;
  for(let i=0;i<size;i++)d+=Math.abs(a[i]-b[i]);
  return d/size;
}
const sameSource=(a,b)=>!a.visualOverrides&&!b.visualOverrides&&a.id===b.id&&a.speed===b.speed&&a.volume===b.volume&&a.picture===b.picture&&
  !a.fx&&!b.fx&&a.fit===b.fit&&a.focusX===b.focusX&&a.focusY===b.focusY;

// Only remove a repeated interval when source clocks prove it. Image
// similarity alone must never remove an action or override a speech cue.
export async function seamOptions(p,s,v,spec,raw,file,validate){
  const r=v.recut;
  if(r.kind!=='range')throw new ProjectError('INVALID','接点修复仅适用于按秒局部替换');
  const locked=/其他(?:地方|部分)?(?:别动|不变)/.test(spec.brief.replace(/\s/g,''));
  const clips=structuredClone(v.plan.clips),times=clipTimes(clips);
  const cues=mappedCues(v.plan,raw);
  const notes=[],checks=[],joins=[];
  let changed=false;
  const spoken=(start,end)=>cues.some(q=>q.start<end+.08&&q.end>start-.08);
  for(const at of r.joins){
    const i=times.findIndex(t=>Math.abs(t.from-at)<.003);
    if(i<1)continue;
    const a=clips[i-1],b=clips[i];
    if(a.visualOverrides||b.visualOverrides)throw new ProjectError('INVALID','换画接点不支持自动裁切或淡化，请保留严格版');
    const entry=at===r.from;
    const outer=entry?a:b;
    const canTrim=dt=>!locked&&!outer.fadeIn&&!outer.fadeOut&&dt>0&&span(outer)-dt>=.24&&
      !spoken(entry?at-dt:at,entry?at:at+dt);
    const mark={at,trim:0,fade:0};
    checks.push(mark);
    if(sameSource(a,b)&&a.end===b.start)continue;
    if(sameSource(a,b)&&!a.fadeOut&&!b.fadeIn&&a.start<b.start&&a.end>b.start&&b.end>a.start){
      const overlap=ms((Math.min(a.end,b.end)-b.start)/a.speed);
      const trim=ms((a.end-b.start)/a.speed);
      if(overlap>=.12&&trim<=2.5&&trim-overlap<=.3&&canTrim(trim)){
        if(entry)a.end=b.start;else b.start=a.end;
        mark.trim=trim;mark.overlap=overlap;
        notes.push(at+' 秒接点向'+(entry?'前':'后')+'收短底版 '+trim+' 秒，其中同源重复 '+overlap+' 秒');
        changed=true;
        continue;
      }
    }
    const asset=c=>s.assets.find(x=>x.id===c.id);
    if([a,b].some(c=>asset(c)?.kind!=='video'||c.fx||c.picture||span(c)<.16))continue;
    const [x,y]=await Promise.all([probeEdge(p,s,a,'left',file),probeEdge(p,s,b,'right',file)]);
    const left=x.frames.map(f=>Buffer.from(f,'base64')).reverse();
    const right=y.frames.map(f=>Buffer.from(f,'base64'));
    const lx=x.levels.slice().reverse(),ly=y.levels;
    if(!left.length||!right.length)continue;
    const distance=k=>difference(left[entry?k:0],right[entry?0:k]);
    let best=0;
    const original=distance(0);
    for(let k=1;k<Math.min(7,entry?left.length:right.length);k++){
      if(canTrim(k*.04)&&distance(k)+k*.5<distance(best)+best*.5)best=k;
    }
    if(best&&distance(best)<original*.75&&original-distance(best)>=3){
      mark.trim=ms(best*.04);
      if(entry)a.end=ms(a.end-mark.trim*a.speed);
      else b.start=ms(b.start+mark.trim*b.speed);
      notes.push(at+' 秒接点微调底版 '+mark.trim+' 秒，邻帧亮度差降低');
      changed=true;
    }else best=0;
    mark.before=ms(original);mark.after=ms(distance(best));
    const l=(lx[entry?best:0]??0)*a.volume,h=(ly[entry?0:best]??0)*b.volume;
    if(!spoken(at-(entry?mark.trim:0),at+(entry?0:mark.trim))&&Math.max(l,h)>.005&&
       Math.max(l,h)>Math.min(l,h)*2){
      let applied=false;
      if((!locked||!entry)&&l>.005&&!a.fadeOut&&!a.fadeIn){a.fadeOut=.025;applied=true}
      if((!locked||entry)&&h>.005&&!b.fadeIn&&!b.fadeOut){b.fadeIn=.025;applied=true}
      if(applied){
        mark.fade=.025;changed=true;
        notes.push(at+' 秒处原声音量跳变，在可调整一侧添加 25 毫秒淡化');
      }
    }
  }
  if(locked)notes.push('按要求锁定区间外的画面与原声');
  const adjusted=clipTimes(clips);
  const merge=new Set();
  for(const mark of checks){
    const i=times.findIndex(t=>Math.abs(t.from-mark.at)<.003);
    const a=clips[i-1],b=clips[i];
    if(mark.overlap&&sameSource(a,b)&&a.end===b.start&&!a.fadeOut&&!b.fadeIn&&
        JSON.stringify(a.anchor)===JSON.stringify(b.anchor)){
      merge.add(i);
      mark.continuous=true;
    }else joins.push(adjusted[i].from);
  }
  const continuous=[];
  for(const [i,c] of clips.entries()){
    if(!merge.has(i)){continuous.push(c);continue}
    const prev=continuous.at(-1);
    prev.end=c.end;
    if(c.fadeOut)prev.fadeOut=c.fadeOut;
  }
  const plan=validate({...v.plan,clips:continuous});
  const duration=clipTimes(plan.clips).at(-1).to;
  if(!changed)notes.push('没有找到可安全改善的接点，仅保留严格版');
  if(!raw.length||clips.some(c=>!c.anchor))notes.push('未提供文稿，请试听接点');
  const token=createHash('sha256').update(JSON.stringify([r.token,plan,checks,locked])).digest('hex').slice(0,24);
  if(spec.token!==undefined&&spec.token!==token)throw new ProjectError('CONFLICT','接点或素材已变化，请重新查看两版方案');
  const seam={changed,locked,checks,notes,duration,joins};
  const strict={...v,recut:{...r,token,seam,edition:'strict'}};
  const variants=[strict];
  if(changed)variants.push({...v,plan,duration,targets:[duration],
    recut:{...r,token,seam,edition:'smart',notes,joins,join:joins[0]??0}});
  return variants;
}
