// The source is a local alpha movie. Only decoded pixels cross into Studio.
// Twelve frames per sheet keep seeking precise without requesting each frame.
export function motionMonitor(canvas,{motion,url,revision,onError}){
  const fps=motion.spec?.fps??(motion.spec?.mode==='preview'?24:30);
  const count=Math.max(1,Math.round((motion.end-motion.start)*fps));
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  const cache=new Map();
  let target=-1,shown=-1,disposed=false,pending=null,retry=null,failures=0,advancing=false;
  function paint(){
    if(disposed||target<0||shown===target)return;
    const key=Math.floor(target/12),sheet=cache.get(key);
    if(!sheet){
      if(shown>=0){ctx.clearRect(0,0,canvas.width,canvas.height);shown=-1}
      load(key);
      return;
    }
    const w=sheet.width/4,h=sheet.height/3,cell=target%12;
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
    ctx.clearRect(0,0,w,h);
    ctx.drawImage(sheet,cell%4*w,Math.floor(cell/4)*h,w,h,0,0,w,h);
    shown=target;
    canvas.dataset.frame=String(shown);
    onError(false);
    if(advancing&&cell>=3&&(key+1)*12<count&&!cache.has(key+1))load(key+1);
  }
  async function load(key){
    if(pending||retry||disposed)return;
    const request=new AbortController();
    pending=request;
    try{
      const res=await fetch(url(motion.id)+'/motion.png?revision='+revision+'&block='+key,{signal:request.signal});
      if(!res.ok)throw Error('Motion frame '+res.status);
      const bitmap=await createImageBitmap(await res.blob());
      if(disposed){bitmap.close();return}
      failures=0;
      cache.set(key,bitmap);
      while(cache.size>2){
        const drop=[...cache.keys()].find(k=>k!==key&&k!==Math.floor(target/12));
        cache.get(drop).close();
        cache.delete(drop);
      }
    }catch{
      if(disposed)return;
      if(key===Math.floor(target/12)){
        if(++failures>=3)onError(true);
        retry=setTimeout(()=>{retry=null;paint()},Math.min(4000,100*2**Math.min(6,failures)));
      }
    }finally{
      pending=null;
      if(!disposed&&Math.floor(target/12)!==key&&shown!==target)paint();
      else if(cache.has(key))paint();
    }
  }
  return {
    sync(time){
      const next=Math.max(0,Math.min(count-1,Math.floor((time-motion.start)*fps+1e-6)));
      advancing=target>=0&&next>target&&next-target<=5;
      if(Math.floor(next/12)!==Math.floor(target/12)){
        clearTimeout(retry);retry=null;failures=0;
        delete canvas.dataset.frame;
      }
      target=next;
      paint();
    },
    hit(x,y){
      if(shown<0)return false;
      const box=canvas.getBoundingClientRect();
      const scale=Math.min(box.width/canvas.width,box.height/canvas.height);
      if(!scale)return false;
      const px=(x-.5)*box.width/scale+canvas.width/2;
      const py=(y-.5)*box.height/scale+canvas.height/2;
      return px>=0&&px<canvas.width&&py>=0&&py<canvas.height&&ctx.getImageData(Math.floor(px),Math.floor(py),1,1).data[3]>12;
    },
    dispose(){
      disposed=true;pending?.abort();clearTimeout(retry);
      for(const b of cache.values())b.close();
      cache.clear();
    }
  };
}
