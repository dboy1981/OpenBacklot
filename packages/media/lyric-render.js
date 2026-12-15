import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import {findChrome} from './web-motion.js';
import {locate} from './tools.js';
import {paintLyrics} from '../../apps/workbench/lyric-motion.js';

// A fresh, offline canvas owned by this job. Connect over inherited pipes only.
// Lyrics enter as JSON data, never HTML. No desktop browser session is used.
async function canvasSession(dir,signal){
  const chrome=findChrome();
  if(!chrome)throw Error('歌词视频导出需要本机 Chrome 或 Chromium');
  const child=spawn(chrome,['--headless=new','--disable-gpu','--disable-extensions','--disable-background-networking',
    '--no-first-run','--no-default-browser-check','--user-data-dir='+path.join(dir,'canvas'),
    '--remote-debugging-pipe','about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe'],signal});
  const pending=new Map();
  let buffer='',seq=0,sessionId,closed;
  const fail=e=>{closed=e;for(const v of pending.values())v.reject(e);pending.clear()};
  const exit=new Promise(resolve=>child.once('close',()=>{fail(Error('歌词画布已关闭'));resolve()}));
  child.on('error',fail);child.stdio[3].on('error',fail);
  child.stdio[4].setEncoding('utf8').on('data',chunk=>{
    const parts=(buffer+chunk).split('\0');buffer=parts.pop();
    for(const part of parts){
      const msg=JSON.parse(part),item=pending.get(msg.id);
      if(!item)continue;
      pending.delete(msg.id);
      if(msg.error||msg.result?.exceptionDetails)item.reject(Error(msg.error?.message??'歌词绘制失败'));
      else item.resolve(msg.result);
    }
  });
  function send(method,params){
    if(closed)throw closed;
    return new Promise((resolve,reject)=>{
      const id=++seq;
      const timer=setTimeout(()=>{pending.delete(id);reject(Error('歌词画布响应超时'))},30000);
      pending.set(id,{resolve:v=>{clearTimeout(timer);resolve(v)},reject:e=>{clearTimeout(timer);reject(e)}});
      child.stdio[3].write(JSON.stringify({id,method,params,sessionId})+'\0');
    });
  }
  async function close(){if(child.exitCode===null)child.kill();await exit}
  try{
    const {targetId}=await send('Target.createTarget',{url:'about:blank'});
    ({sessionId}=await send('Target.attachToTarget',{targetId,flatten:true}));
    return {close,evaluate:async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true})).result.value};
  }catch(e){await close();throw e}
}

export async function renderLyrics({words,style,audio,copyAudio,cover,background,still,width,height,duration,job,dir,output}){
  const {signal}=job.controller;
  const strip=Math.max(2,Math.round((cover?height*cover.height:Math.min(width*.23,height*.27))/2)*2);
  const y=cover?Math.max(0,Math.min(height-strip,Math.round(height*cover.center-strip/2))):'(H-h)*'+(background?'.78':'.5');
  job.step='准备歌词画布';
  const canvas=await canvasSession(dir,signal);
  try{
    await canvas.evaluate('const draw='+paintLyrics.toString()+'; const c=document.createElement("canvas"); c.width='+width+
      ';c.height='+strip+';const words='+JSON.stringify(words)+';const style='+JSON.stringify(style)+';true');
    const bg=background?[...(still?['-loop','1']:['-stream_loop','-1']),'-i',background]:
      ['-f','lavfi','-i','color=c=0x102038:s='+width+'x'+height+':r=30'];
    const position=cover?.until?"'if(lt(t,"+cover.until+"),"+y+",(H-h)*0.87)'":y;
    const filter='[0:v]setpts=PTS-STARTPTS,fps=30,scale='+width+':'+height+
      ':force_original_aspect_ratio=decrease:force_divisible_by=2,pad='+width+':'+height+
      ':(ow-iw)/2:(oh-ih)/2:color=0x102038,setsar=1[bg];[bg][2:v]overlay=0:'+position+':shortest=1[v]';
    const encoder=spawn(locate().ffmpeg,['-v','error',...bg,'-i',audio,'-f','image2pipe','-framerate','30',
      '-c:v','png','-i','pipe:0','-filter_complex',filter,'-map','[v]','-map','1:a:0','-t',String(duration),
      '-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p','-c:a',...(copyAudio?['copy']:['aac','-b:a','192k']),'-movflags','+faststart',output],
      {signal,stdio:['pipe','ignore','pipe']});
    let error='';
    encoder.stderr.on('data',s=>{error=(error+s).slice(-900)});
    const done=once(encoder,'close');
    async function* frames(){
      let prev,bytes;
      for(let frame=0;frame<Math.ceil(duration*30);frame++){
        signal.throwIfAborted();
        const t=frame/30;
        if(frame%30===0)job.step='合成歌词 · '+Math.floor(t)+' / '+Math.ceil(duration)+' 秒';
        const i=words.findLastIndex(w=>w.start<=t),w=words[i];
        const covered=!!cover&&(!cover.until||t<cover.until);
        const key=covered?'f'+frame:!w?'empty':t>=w.end?'end'+i:style==='karaoke'||t-w.start<.23?'f'+frame:'hold'+i;
        if(key!==prev){
          const png=await canvas.evaluate('draw(c,words,style,'+t+','+covered+');c.toDataURL().split(",")[1]');
          bytes=Buffer.from(png,'base64');prev=key;
        }
        yield bytes;
      }
    }
    try{
      const [,[code]]=await Promise.all([pipeline(Readable.from(frames()),encoder.stdin),done]);
      if(code!==0)throw Error(error||'歌词视频合成失败');
    }catch(e){encoder.kill();await done.catch(()=>{});throw Error(error||e.message)}
  }finally{await canvas.close()}
}
