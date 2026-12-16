import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';

export function findChrome() {
  const candidates = [
    process.env.OPENBACKLOT_CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  return null;
}

// A fresh, offline canvas owned by this job. Connect over inherited pipes only.
// Text enters as JSON data, never HTML. No desktop browser session is used.
export async function canvasSession(dir,signal,chrome=findChrome()){
  signal?.throwIfAborted();
  if(!chrome)throw Error('文字渲染需要本机 Chrome 或 Chromium');
  const child=spawn(chrome,['--headless=new','--disable-gpu','--disable-extensions','--disable-background-networking',
    '--no-first-run','--no-default-browser-check','--user-data-dir='+path.join(dir,'canvas'),
    '--remote-debugging-pipe','about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe'],signal});
  const pending=new Map();
  let buffer='',seq=0,sessionId,closed;
  const fail=e=>{closed=e;for(const v of pending.values())v.reject(e);pending.clear()};
  const exit=new Promise(resolve=>child.once('close',()=>{fail(Error('本机画布已关闭'));resolve()}));
  child.on('error',fail);child.stdio[3].on('error',fail);
  child.stdio[4].on('error',fail).setEncoding('utf8').on('data',chunk=>{
    const parts=(buffer+chunk).split('\0');buffer=parts.pop();
    for(const part of parts){
      let msg;
      try{msg=JSON.parse(part)}catch{return fail(Error('本机画布返回无效数据'))}
      const item=pending.get(msg.id);
      if(!item)continue;
      pending.delete(msg.id);
      if(msg.error||msg.result?.exceptionDetails)item.reject(Error(msg.error?.message??'文字绘制失败'));
      else item.resolve(msg.result);
    }
  });
  function send(method,params){
    if(closed)throw closed;
    return new Promise((resolve,reject)=>{
      const id=++seq;
      const timer=setTimeout(()=>{pending.delete(id);reject(Error('本机画布响应超时'))},30000);
      pending.set(id,{resolve:v=>{clearTimeout(timer);resolve(v)},reject:e=>{clearTimeout(timer);reject(e)}});
      child.stdio[3].write(JSON.stringify({id,method,params,sessionId})+'\0');
    });
  }
  async function close(){
    if(child.exitCode!==null||child.signalCode)return exit;
    child.kill();
    const timer=setTimeout(()=>child.kill('SIGKILL'),2000);
    try{await exit}finally{clearTimeout(timer)}
  }
  try{
    const {targetId}=await send('Target.createTarget',{url:'about:blank'});
    ({sessionId}=await send('Target.attachToTarget',{targetId,flatten:true}));
    return {close,evaluate:async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true})).result.value};
  }catch(e){await close();throw e}
}
