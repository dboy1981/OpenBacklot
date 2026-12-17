import { msg } from './i18n.js';
// Shared by the workbench's audio clock and the offline 30 fps encoder.
export const lyricStyles={pop:msg('逐词弹出'),zoom:msg('放大'),fade:msg('渐显'),color:msg('变色'),jump:msg('跳动'),karaoke:msg('卡拉 OK')};
export function paintLyrics(canvas,words,style,t,covered=false){
  const ctx=canvas.getContext('2d'),W=canvas.width,H=canvas.height;
  ctx.clearRect(0,0,W,H);
  const active=words.findLastIndex(w=>w.start<=t);
  if(covered){
    const g=ctx.createLinearGradient(0,0,0,H);
    g.addColorStop(0,'#19213e');g.addColorStop(.5,'#10142a');g.addColorStop(1,'#161b33');
    ctx.fillStyle=g;ctx.fillRect(0,0,W,H);
    ctx.fillStyle='#ffdc76';ctx.fillRect(0,0,W,2);ctx.fillRect(0,H-2,W,2);
    const quiet=active<0||t>=words[active].end;
    ctx.save();ctx.translate(W/2,H/2);ctx.transform(1,0,-.28,1,0,0);
    for(let i=-28;i<=28;i++){
      if(!quiet&&Math.abs(i)<23)continue;
      const h=H*(.045+.14*Math.pow(Math.sin(i*7.6+t*5)*Math.cos(i*.35-t*3),2));
      ctx.fillStyle=quiet?'#ffdc85ac':'#ffe895ba';
      ctx.fillRect(i*W/66-W/280,-h/2,W/140,h);
    }
    ctx.restore();
  }
  if(active<0)return;
  const current=words[active],line=words.filter(w=>w.line===current.line);
  if(t>=line.at(-1).end)return;
  const font=Math.floor(Math.min(W*(covered?.095:.068),H*.35));
  ctx.font='800 '+font+'px "PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif';
  ctx.textBaseline='middle';ctx.textAlign='center';ctx.lineJoin='round';
  // Page long lines at token boundaries instead of shrinking an entire song.
  const pages=[[]];
  let span=0;
  for(const w of line){
    const width=ctx.measureText(w.text).width+font*.05;
    if(span+width>W*.85&&span){pages.push([]);span=0}
    pages.at(-1).push({w,width});span+=width;
  }
  const page=pages.find(p=>p.some(v=>v.w===current));
  let x=(W-page.reduce((n,v)=>n+v.width,0))/2;
  for(const {w,width} of page){
    const dt=t-w.start,live=dt>=0&&t<w.end;
    const p=Math.max(0,Math.min(1,dt/Math.min(.22,(w.end-w.start)*.8)));
    const accent='#ffe480';
    if(dt>=0||['color','karaoke'].includes(style)){
      ctx.save();
      ctx.translate(x+width/2,H*(covered?.5:.55)-(live&&style==='jump'?Math.sin(p*Math.PI)*font*.32:0));
      const scale=live?(style==='pop'?.72+.28*p+.27*Math.sin(p*Math.PI):style==='zoom'?1+.19*(1-p):1):1;
      ctx.scale(scale,scale);
      if(style==='fade')ctx.globalAlpha=.08+.92*p;
      ctx.strokeStyle='rgba(6,10,25,.9)';ctx.lineWidth=font*.095;
      ctx.shadowColor='rgba(0,0,0,.55)';ctx.shadowBlur=font*.1;ctx.shadowOffsetY=font*.07;
      ctx.strokeText(w.text,0,0,W*.85);ctx.shadowColor='transparent';
      ctx.fillStyle=live&&style!=='karaoke'?accent:dt<0?'#bac3d6':'#ffffff';
      ctx.fillText(w.text,0,0,W*.85);
      if(style==='karaoke'&&dt>=0){
        ctx.beginPath();ctx.rect(-width/2,-H/2,width*Math.min(1,dt/(w.end-w.start)),H);ctx.clip();
        ctx.fillStyle=accent;ctx.fillText(w.text,0,0,W*.85);
      }
      ctx.restore();
    }
    x+=width;
  }
}
