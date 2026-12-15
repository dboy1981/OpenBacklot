import {panelFilters,panelLayout} from './lyric-panels.js';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {pipeline} from 'node:stream/promises';
import {Readable} from 'node:stream';
import {locate,run} from './tools.js';

// The input is only the OCR-confirmed strip. Separate contrasting letter
// interiors from the game UI by shape, scale and the surrounding dark rim.
export function separateLetters(rgb,w,h){
  const n=w*h,scale=h/400;
  const kind=new Uint8Array(n),seen=new Uint8Array(n),q=new Int32Array(n);
  const core=new Uint8Array(n),parts=[];
  for(let i=0;i<n;i++){
    const r=rgb[3*i],g=rgb[3*i+1],b=rgb[3*i+2];
    if(r>176&&g>126&&r-b>74&&g-b>45&&r>=g-10)kind[i]=1;
    else if(r>176&&g>171&&b>167&&Math.max(r,g,b)-Math.min(r,g,b)<43)kind[i]=2;
    else if(r<109&&g<97&&b<117)kind[i]=3;
  }
  const step=Math.max(2,Math.round(scale*4));
  for(let i=0;i<n;i++){
    const k=kind[i];
    if(!k||k===3||seen[i])continue;
    let size=1,l=w,r=0,t=h,b=0,rim=0,edge=0;
    q[0]=i;seen[i]=1;
    for(let j=0;j<size;j++){
      const p=q[j],x=p%w,y=(p-x)/w;
      if(x<l)l=x;if(x>r)r=x;if(y<t)t=y;if(y>b)b=y;
      for(let d=0;d<4;d++){
        if((d===0&&!x)||(d===1&&x===w-1))continue;
        const delta=d===0?-1:d===1?1:d===2?-w:w,v=p+delta;
        if(kind[v]!==k){
          edge++;
          if(kind[p+step*delta]===3||kind[p+2*delta]===3)rim++;
        }else if(!seen[v]){q[size++]=v;seen[v]=1}
      }
    }
    const H=b-t+1,W=r-l+1,cy=(b+t)/2/h,cx=(l+r)/2/w;
    if(size<65*scale*scale||cx<.115||cx>.885||cy<.24||cy>.84||l===0||r===w-1||!t||b===h-1)continue;
    const burst=k===2&&W>w*.31&&H>h*.25&&rim>edge*.48&&Math.abs(cx-.5)<.18;
    if(!burst&&(H<16*scale||H>135*scale||W>175*scale||W/H>2.8||rim<edge*.42||size/(W*H)<.15))continue;
    parts.push({pixels:q.slice(0,size),cx,cy,H,k,burst});
  }
  const seeds=parts.filter(c=>!c.burst&&c.H>=31*scale&&Math.abs(c.cy-.52)<.23);
  for(const c of parts){
    if(!seeds.some(a=>Math.abs(a.cy-c.cy)<.23&&Math.abs(a.cx-c.cx)<.42))continue;
    if(!c.burst&&c.k===2&&(c.H<25*scale||c.cx>.805||c.cx<.18||c.pixels.length>5700*scale*scale||c.cy<.36))continue;
    if(!c.burst&&c.cy<.31&&c.H<31*scale)continue;
    for(const p of c.pixels)core[p]=255;
  }
  // Chamfer distance expands the fill to include outline and antialiasing.
  const dist=new Uint16Array(n);dist.fill(1000);
  for(let i=0;i<n;i++){
    if(core[i])dist[i]=0;
    else if(i>=w+1)dist[i]=Math.min(dist[i-1]+3,dist[i-w]+3,dist[i-w-1]+4,dist[i-w+1]+4,1000);
  }
  const alpha=new Uint8Array(n);
  let count=0;
  for(let i=n-2-w;i>=0;i--){
    const d=dist[i]=Math.min(dist[i],dist[i+1]+3,dist[i+w]+3,dist[i+w+1]+4,dist[i+w-1]+4);
    const radius=d/(3*scale);
    if(radius<8.5){
      const edge=kind[i]===3?8.5:3;
      if(radius<edge){alpha[i]=Math.min(255,(edge-radius)*190);count++}
    }
  }
  return {alpha,count,rgb};
}

export function layerTime(points,t,words){
  if(t<words[0].start||t>=words.at(-1).end)return null;
  const i=words.findLastIndex(w=>w.start<=t);
  if(t>=words[i].end&&words[i+1].start-words[i].end>.24)return null;
  const p=points.findIndex(v=>v.target>t);
  if(p<=0)return null;
  const a=points[p-1],b=points[p];
  return a.source+(b.source-a.source)*(t-a.target)/(b.target-a.target);
}

// Use straight alpha. Even a partially transparent edge must never bring
// along the old background as a rectangular patch.
export function packLetters(letters,w,h){
  const pixels=Buffer.alloc(w*h*4);
  if(letters)for(let i=0;i<w*h;i++){
    if(!letters.alpha[i])continue;
    const j=i*4,k=i*3;
    pixels[j]=letters.rgb[k];pixels[j+1]=letters.rgb[k+1];pixels[j+2]=letters.rgb[k+2];
    pixels[j+3]=letters.alpha[i];
  }
  return pixels;
}

export async function renderLayer({file,output,job,plan,scan,words,width,height,duration,copyAudio,dir}){
  const {signal}=job.controller;
  const w=Math.min(960,width),H=2*Math.round(height*w/width/2);
  const h=Math.min(440,2*Math.round(H*(scan.height+.072)/2));
  if(w<160||h<60||H>3200)throw Error('画幅不适合分离歌词，请使用清晰卡点');
  const y=Math.max(0,Math.min(H-h,2*Math.round((H*scan.center-h/2)/2)));
  const {join}=panelLayout({width,height,scan});
  const outH=2*Math.round(h*height/H/2),outY=join-Math.round(outH*.57);
  const raw=path.join(dir,'layer.rgb'),size=w*h*3;
  const available=fs.statfsSync(dir);
  if(available.bavail*available.bsize<size*Math.ceil(duration*30)+150*1024*1024)
    throw Error('本机空间不足，无法暂存原歌词帧');
  job.step='提取原片歌词区域';
  await run('ffmpeg',['-v','error','-i',file,'-an','-vf','setpts=PTS-STARTPTS,fps=30,scale='+w+':'+H+',crop='+w+':'+h+':0:'+y,
    '-frames:v',String(Math.ceil(duration*30)),'-pix_fmt','rgb24','-f','rawvideo',raw],{signal});
  const total=Math.floor(fs.statSync(raw).size/size);
  if(!total)throw Error('未能读取歌词画面');
  const fd=fs.openSync(raw,'r'),cache=new Map();
  const end=scan.until?Math.max(0,Math.round((scan.until-Math.min(.45,.75*duration/48))*1000)/1000):duration;
  function get(index){
    index=Math.max(0,Math.min(total-1,index));
    if(!cache.has(index)){
      const rgb=Buffer.allocUnsafe(size);
      if(fs.readSync(fd,rgb,0,size,index*size)!==size)throw Error('歌词画面不完整');
      if(cache.size>=12)cache.delete(cache.keys().next().value);
      cache.set(index,separateLetters(rgb,w,h));
    }
    return cache.get(index);
  }
  // When OCR only caught the second word after a rest, locate the new
  // entrance after the previous title clears, before resampling the layer.
  const points=plan.points.slice();
  let voiced=0,extracted=0;
  async function* frames(){
    for(const [i,word] of words.entries()){
      if(!i||word.start-words[i-1].end<.5||word.start>=end)continue;
      const next=plan.anchors.find(a=>a.index>=i);
      if(!next||next.index!==i+1||next.target-word.start>.8)continue;
      const expected=layerTime(points,word.start,words);
      if(expected===null)continue;
      const limit=Math.floor(Math.min(next.source-.05,expected+.38)*30);
      let clear=false;
      for(let j=Math.round(expected*30);j<limit;j++){
        signal.throwIfAborted();
        if(get(j).count<w*h*.012)clear=true;
        else if(clear&&get(j+1).count>=w*h*.012){
          points.splice(points.findIndex(p=>p.target>word.start),0,{source:j/30,target:word.start});
          break;
        }
      }
    }
    for(let i=0;i<total;i++){
      signal.throwIfAborted();
      if(i%15===0)job.step='分离原词并合成清晰分屏 · '+Math.floor(i/30)+' / '+Math.ceil(duration)+' 秒';
      const t=i/30;
      if(t>=end){yield packLetters(null,w,h);continue}
      const source=layerTime(points,t,words);
      let letters=null;
      if(source!==null){
        voiced++;
        const index=Math.min(Math.floor(end*30)-1,Math.round(source*30));
        letters=get(index);
        for(const delta of [-1,1,-2,2]){
          if(letters.count>w*h*.004)break;
          if(index+delta<end*30&&get(index+delta).count>letters.count)letters=get(index+delta);
        }
        if(letters.count>w*h*.004)extracted++;
      }
      yield packLetters(letters,w,h);
    }
  }
  try{
    const filter=['[0:v]setpts=PTS-STARTPTS,fps=30,split=3[original][upper][lower]',
      ...panelFilters({width,height,scan,upper:'upper',lower:'lower',audio:'0:a:0',output:'splitview',words}),
      '[1:v]scale='+width+':'+outH+':flags=lanczos,format=rgba[sticker]',
      '[splitview][sticker]overlay=0:'+outY+':shortest=1[lyrics]',
      "[original][lyrics]overlay=shortest=1:enable='lt(t,"+end+")'[v]"].join(';');
    const encoder=spawn(locate().ffmpeg,['-v','error','-i',file,'-f','rawvideo','-pix_fmt','rgba','-s',w+'x'+h,
      '-r','30','-i','pipe:0','-filter_complex',filter,'-map','[v]','-map','0:a:0','-t',String(duration),
      '-c:v','libx264','-preset','veryfast','-crf','17','-pix_fmt','yuv420p','-c:a',...(copyAudio?['copy']:['aac','-b:a','192k']),
      '-movflags','+faststart',output],{signal,stdio:['pipe','ignore','pipe']});
    let err='';
    encoder.stderr.on('data',d=>{err=(err+d).slice(-900)});
    const done=once(encoder,'close');
    try{
      const [,[code]]=await Promise.all([pipeline(Readable.from(frames()),encoder.stdin,{signal}),done]);
      if(code!==0)throw Error(err||'独立歌词导出失败');
    }catch(e){encoder.kill();await done.catch(()=>{});throw Error(err||e.message)}
    if(!voiced||extracted<voiced*.7)throw Error('原字与背景对比不足，未保存不完整的试片。可使用清晰卡点');
    return {voiced,extracted,until:scan.until?end:null};
  }finally{fs.closeSync(fd);fs.rmSync(raw,{force:true})}
}
