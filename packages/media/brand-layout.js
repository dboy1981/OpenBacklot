const palettes={brand_gold:'#ffdb94',brand_ice:'#79eff9',brand_paper:'#b94120'};
const valid=(value,message)=>{if(!value)throw new Error(message)};
export const isBrandStyle=style=>Object.hasOwn(palettes,style?.preset);
export function brandStyle(raw={}){
  const {preset='brand_gold',position='auto',emphasisWords=[],avoid=[],autoHighlight=true,accentColor=palettes[preset]}=raw;
  valid(Object.hasOwn(palettes,preset)&&['auto','bottom','top','lower_third'].includes(position),'请选择品牌字幕样式和位置');
  valid(typeof autoHighlight==='boolean'&&typeof accentColor==='string'&&/^#[\da-f]{6}$/i.test(accentColor),'字幕颜色或高亮选项无效');
  valid(Array.isArray(emphasisWords)&&emphasisWords.length<=60&&emphasisWords.every(x=>typeof x==='string'&&x.trim()&&x.length<=40),'关键词最多 60 个，每个 1–40 字');
  valid(Array.isArray(avoid)&&avoid.length<=60,'字幕保护区域最多 60 个');
  const boxes=avoid.map(({x,y,w,h,start=0,end=86400})=>{
    valid([x,y,w,h,start,end].every(Number.isFinite)&&x>=0&&y>=0&&h>0&&w>0&&x+w<=1&&y+h<=1&&start>=0&&end>start,'保护区域须用 0–1 的相对坐标和有效时间');
    return {x,y,w,h,start,end};
  });
  return {preset,position,accentColor,autoHighlight,emphasisWords:emphasisWords.map(x=>x.trim()),avoid:boxes};
}

const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
export function focusWord(text,style={}){
  const hit=style.emphasisWords?.filter(w=>text.includes(w)).sort((a,b)=>b.length-a.length)[0];
  if(hit||style.autoHighlight===false)return hit||'';
  // Compound nouns are often split into single characters by ICU. Prefer
  // the concrete feature over generic intensifiers or connecting phrases.
  const term=text.match(/双图对比|自动剪辑|智能字幕|配音|分镜|字幕|剪辑|剪片|画质|原声|鼓点|本机|本地|镜头|多版本|时间轴|口播|配乐|高亮|动效/);
  if(term)return term[0];
  const number=text.match(/\d+(?:\.\d+)?(?:%|倍|秒|分钟|小时|天|[kK]|[pP])?/);
  if(number)return number[0];
  const terms=Array.from(segmenter.segment(text)).filter(w=>w.isWordLike&&w.segment.length>=2&&
    !/^(一个|我们|你的|自己|怎么|还是|可以|已经|就是|一起|每次|每一|然后|这个|那个|在一起|接着|最好的|所有|更多|完全|特别|直接|the|and|this|with|your|from|have|that)$/i.test(w.segment));
  const preferred=terms.filter(w=>!/的$/.test(w.segment));
  return (preferred.length?preferred:terms).sort((a,b)=>Math.min(5,b.segment.length)-Math.min(5,a.segment.length)||b.index-a.index)[0]?.segment||'';
}

// Compare edge density across the entire cue. Changing bands mid-sentence
// would be distracting, even when the background moves.
export const W=128,H=72;
const N=W*H;
export function safeBand(cue,style,pixels,rate,half=.068){
  const bands={bottom:.904,lower_third:.713,top:.105};
  if(style.position!=='auto')return bands[style.position];
  const candidates=[.904,.105,.713,.286,.51];
  const count=Math.floor(pixels.length/N);
  const start=Math.min(count-1,Math.floor(cue.start*rate));
  const end=Math.min(count,Math.ceil(cue.end*rate));
  let best=Infinity,chosen=.904;
  for(const [index,center] of candidates.entries()){
    const lo=Math.max(1,Math.floor(H*(center-half))),hi=Math.min(H-1,Math.ceil(H*(center+half)));
    let cost=[0,1.2,2,2.5,6][index];
    for(const r of style.avoid)if(r.start<cue.end&&r.end>cue.start&&r.x<.94&&r.x+r.w>.06&&r.y<center+half&&r.y+r.h>center-half)cost+=1000;
    let peak=0;
    for(let f=Math.max(0,start);f<end;f++){
      let edges=0;
      for(let y=lo;y<hi;y++)for(let x=10;x<W-10;x++){
        const i=f*N+y*W+x;
        edges+=Math.min(100,Math.abs(pixels[i]-pixels[i-1])+Math.abs(pixels[i]-pixels[i-W]));
      }
      peak=Math.max(peak,edges/((hi-lo)*(W-20)));
    }
    if(cost+peak<best){chosen=center;best=cost+peak}
  }
  return chosen;
}

export function painter(w,h,target=null){
  const canvas=target??document.createElement('canvas');
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext('2d');
  const size=Math.round(Math.min(w*.047,h*.046));
  return ({text,center,accent,focus,paper})=>{
    if(!target)ctx.clearRect(0,0,w,h);
    if(text){
      ctx.font='600 '+size+'px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.textAlign='left';ctx.textBaseline='middle';
      const glyphs=Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text));
      const lines=[[]],len=[0],first=focus?text.indexOf(focus):-1;
      for(const {segment,index} of glyphs){
        const dx=ctx.measureText(segment).width;
        if(segment==='\n'||len.at(-1)+dx>w*.83){lines.push([]);len.push(0)}
        if(segment==='\n')continue;
        lines.at(-1).push({segment,dx,lit:first>=0&&index>=first&&index<first+focus.length});
        len[len.length-1]+=dx;
      }
      const width=Math.max(...len)+size*1.1,height=(lines.length*1.29+.43)*size;
      const scale=Math.min(1,h*.52/height);
      const cy=Math.max(height*scale/2+h*.027,Math.min(h-height*scale/2-h*.027,h*center));
      ctx.save();ctx.translate(w/2,cy);ctx.scale(scale,scale);
      ctx.fillStyle=paper?'rgba(255,250,236,.96)':'rgba(3,17,22,.85)';
      ctx.beginPath();ctx.roundRect(-width/2,-height/2,width,height,size*.27);ctx.fill();
      for(let i=0;i<lines.length;i++){
        let x=-len[i]/2;
        for(const g of lines[i]){
          ctx.fillStyle=g.lit?accent:paper?'#11252b':'#fffdf5';
          ctx.fillText(g.segment,x,(i-(lines.length-1)/2)*size*1.29+size*.025);x+=g.dx;
        }
      }
      ctx.restore();
    }
    if(target)return;
    return canvas.toDataURL('image/png').split(',')[1];
  };
}
