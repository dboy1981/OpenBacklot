// Renderer runs in the isolated Web Motion page. Copy and files are supplied
// only as data. No project text is interpreted as HTML or as a JavaScript program.
export const BRAND_TEMPLATES=['brand_intro','brand_feature','brand_compare','brand_outro'];

function stage(data){
  const c=document.querySelector('canvas'),ctx=c.getContext('2d');
  const {width:w,height:h}=c,portrait=w<h,unit=Math.min(w,h);
  const {template,title,subtitle,badge,theme}=data;
  const light=theme==='clean_paper'||theme==='apple_light';
  const [base,halo,ink,accent]=light?['#faf6ee','#bedbcf','#102c29','#966127']:
    theme==='midnight'?['#080e22','#1f347d','#f6fcff','#8beaff']:['#020f12','#0e5149','#fff9ee','#ffda94'];
  const images={};
  const loaded=Promise.all(Object.entries(window.__obAssets||{}).map(async([k,url])=>{
    const img=new Image();img.src=url;await img.decode();images[k]=img;
  }));
  const ease=x=>1-(1-Math.min(1,Math.max(0,x)))**4;
  const alpha=(amount,draw)=>{ctx.save();ctx.globalAlpha*=amount;draw();ctx.restore()};
  function text(s,x,y,size,weight,color,limit,align='center'){
    if(!s)return;
    ctx.font=weight+' '+size+'px "PingFang SC","Helvetica Neue",sans-serif';
    const fit=Math.min(1,limit/Math.max(1,ctx.measureText(s).width));
    ctx.font=weight+' '+size*fit+'px "PingFang SC","Helvetica Neue",sans-serif';
    ctx.fillStyle=color;ctx.textAlign=align;ctx.textBaseline='middle';ctx.fillText(s,x,y);
  }
  function photo(img,x,y,boxW,boxH,progress,tilt){
    if(!img)return;
    ctx.save();ctx.translate(x,y);ctx.rotate(tilt);
    const s=Math.min(boxW/img.width,boxH/img.height)*(1+.026*progress);
    const a=img.width*s,b=img.height*s;
    ctx.shadowColor='rgba(0,0,0,.32)';ctx.shadowBlur=unit*.042;ctx.shadowOffsetY=unit*.018;
    ctx.beginPath();ctx.roundRect(-a/2,-b/2,a,b,unit*.022);ctx.fillStyle=base;ctx.fill();
    ctx.shadowColor='transparent';ctx.strokeStyle=ink+'55';ctx.lineWidth=unit*.003;
    ctx.stroke();ctx.clip();ctx.drawImage(img,-a/2,-b/2,a,b);ctx.restore();
  }
  window.__obRender=async(t,meta)=>{
    await loaded;
    const p=t/meta.duration,enter=ease(p*4),slide=ease((p-.075)*3.6),pulse=Math.sin(p*Math.PI);
    ctx.fillStyle=base;ctx.fillRect(0,0,w,h);
    const x=w*(.16+.65*p),y=h*(.42+.2*pulse);
    const fog=ctx.createRadialGradient(x,y,0,x,y,w*.86);
    fog.addColorStop(0,halo);fog.addColorStop(1,base);ctx.fillStyle=fog;ctx.fillRect(0,0,w,h);
    for(let i=0;i<47;i++){
      const k=i/46;
      alpha(.05+.25*(1-k),()=>{
        ctx.lineWidth=Math.max(.55,unit*.0011);
        ctx.strokeStyle=accent;ctx.beginPath();ctx.moveTo(0,h*(.67+.25*k-.20*p));
        ctx.bezierCurveTo(w*.42,h*(.25+.68*p),w*.65,h*(1.12-.47*p),w,h*(.19+.42*k+.35*p));
        ctx.stroke();
      });
    }
    const intro=template==='brand_intro',last=template==='brand_outro';
    if(intro||last){
      const logo=images.logo||images.primary;
      const cy=logo ? .499 : .436;
      alpha(enter,()=>{
        if(logo)photo(logo,w/2,h*(.27+.05*(1-enter)),unit*.33,unit*.2,p,-.12*(1-enter));
        else {
          ctx.strokeStyle=accent;ctx.lineWidth=unit*.004;ctx.beginPath();
          ctx.arc(w/2,h*.245,unit*.055*(.8+.2*enter),p,p+Math.PI*1.85*enter);ctx.stroke();
          text(Array.from(title)[0],w/2,h*.245,unit*.057,700,ink,unit*.08);
        }
        text(title,w/2,h*cy+unit*.06*(1-enter),unit*(.122+.012*p),700,ink,w*.86);
      });
      alpha(slide,()=>text(subtitle,w/2,h*(cy+.134)+unit*.035*(1-slide),unit*.052,550,accent,w*.83));
      if(last)alpha(ease((p-.21)*3),()=>text(badge,w/2,h*.756,unit*.027,500,ink,w*.8));
    }else{
      const compare=template==='brand_compare'&&images.primary&&images.secondary;
      const column=!compare&&!portrait&&images.primary;
      const align=column?'left':'center',cx=column?w*.065:w*.5,cy=column?h*.461:images.primary?h*.193:h*.44;
      alpha(enter,()=>{
        text(badge,cx,cy-unit*.105,unit*.029,650,accent,w*.38,align);
        text(title,cx,cy+unit*.055*(1-enter),unit*.084,650,ink,w*(column ? .385 : .85),align);
        text(subtitle,cx,cy+unit*.087,unit*.033,500,ink,w*(column ? .385 : .83),align);
      });
      alpha(slide,()=>{
        const drift=(1-slide)*unit*.14;
        if(compare){
          for(const [i,img] of [images.primary,images.secondary].entries()){
            photo(img,portrait?w/2:w*(.27+.46*i),h*(portrait ? .387+i*.282 : .58)+drift*(1+i*.2),
              w*(portrait ? .85 : .417),h*(portrait ? .243 : .432),p,(i?1:-1)*(.018+.05*(1-slide)));
          }
        }else photo(images.primary,w*(column ? .717 : .5),h*(column ? .47 : .551)+drift,
          w*(column ? .49 : .86),h*(column ? .637 : .46),p,.028*(1-p)-.058*(1-slide));
      });
    }
    alpha(.35,()=>{ctx.fillStyle=accent;ctx.fillRect(w*.056,h*.948,w*.888,2)});
    ctx.fillStyle=accent;ctx.fillRect(w*.056,h*.948,w*.888*p,2);
  };
}

export function brandHtml({template,title='',subtitle='',badge='',theme},{width,height}){
  const json=JSON.stringify({template,title,subtitle,badge,theme}).replaceAll('<','\\u003c');
  return '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;overflow:hidden}canvas{display:block}</style></head><body>'+
    '<canvas width="'+width+'" height="'+height+'"></canvas><script>('+stage.toString()+')('+json+')</script></body></html>';
}
