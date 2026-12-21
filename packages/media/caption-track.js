// FFmpeg builds without libass: use one isolated canvas and one sparse input
// for the whole subtitle track. No desktop profile or network is involved.
import fs from 'node:fs';
import path from 'node:path';
import {canvasSession} from './headless-page.js';

export function captionTimeline(cues){
  // Half-open intervals. An empty image explicitly clears every gap, and
  // all simultaneously active cues share a single, legible multiline image.
  const rows=cues.map(c=>({...c,start:Math.round(c.start*1000),end:Math.round(c.end*1000)}));
  const times=new Set([0,...rows.flatMap(c=>[c.start,c.end])]);
  const frames=[];
  for(const at of [...times].sort((a,b)=>a-b)){
    const text=rows.filter(c=>c.start<=at&&c.end>at).map(c=>c.text).join('\n');
    if(frames.at(-1)?.text!==text)frames.push({at,text});
  }
  return frames;
}

// CJK kinsoku-aware line wrapper: never start a wrapped line with closing/trailing punctuation
// (，。！？、；：…) and never strand an opening quote/bracket at the end of a line.
export function wrapCaptionLines(text, measure, max) {
  const words = new Intl.Segmenter(undefined, { granularity: 'word' });
  const glyphs = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const noLineStart = /^[，。！？、；：,.!?;:）】》」』”’%％…—~～]+$/u;
  const noLineEnd = /^[（【《「『“‘]+$/u;
  const lines = [];
  for (const paragraph of String(text ?? '').split('\n')) {
    let segs = [], used = 0;
    const flush = () => {
      lines.push(segs.join('').trimEnd());
      segs = [];
      used = 0;
    };
    const append = part => {
      const w = measure(part);
      if (used + w > max && segs.length) {
        if (noLineStart.test(part)) {
          if (used + w <= max * 1.15) {
            segs.push(part);
            flush();
            return;
          }
          if (segs.length > 1) {
            const carry = segs.pop();
            flush();
            segs.push(carry, part);
            used = measure(carry) + w;
            return;
          }
        }
        if (segs.length > 1 && noLineEnd.test(segs[segs.length - 1])) {
          const carry = segs.pop();
          flush();
          segs.push(carry, part);
          used = measure(carry) + w;
          return;
        }
        flush();
      }
      if (!segs.length && !part.trim()) return;
      segs.push(part);
      used += w;
    };
    for (const { segment } of words.segment(paragraph)) {
      if (measure(segment) > max) for (const g of glyphs.segment(segment)) append(g.segment);
      else append(segment);
    }
    lines.push(segs.join('').trimEnd());
  }
  return lines;
}

// Runs inside an empty page. Form lines using the actual installed fonts,
// retaining Unicode graphemes, explicit line breaks, CJK kinsoku rules and long unspaced words.
function captionPainter(width,height,style){
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d');
  const words=new Intl.Segmenter(undefined,{granularity:'word'});
  const glyphs=new Intl.Segmenter(undefined,{granularity:'grapheme'});
  const noLineStart=/^[，。！？、；：,.!?;:）】》」』”’%％…—~～]+$/u;
  const noLineEnd=/^[（【《「『“‘]+$/u;
  const available=style?width-style.marginL-style.marginR:width;
  const max=style?Math.max(1,available-1.2*style.fontSize):width*.82;
  return text=>{
    ctx.clearRect(0,0,width,height);
    if(text){
      const size=style?.fontSize??Math.min(Math.max(18,Math.round(width*.042)),Math.max(12,Math.floor(height*.1)));
      ctx.font='600 '+size+'px -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign='center';ctx.textBaseline='middle';
      const measure=t=>ctx.measureText(t).width;
      const lines=[];
      for(const paragraph of text.split('\n')){
        let segs=[],used=0;
        const flush=()=>{lines.push(segs.join('').trimEnd());segs=[];used=0};
        const append=part=>{
          const w=measure(part);
          if(used+w>max&&segs.length){
            if(noLineStart.test(part)){
              if(used+w<=max*1.15){segs.push(part);flush();return}
              if(segs.length>1){const carry=segs.pop();flush();segs.push(carry,part);used=measure(carry)+w;return}
            }
            if(segs.length>1&&noLineEnd.test(segs[segs.length-1])){
              const carry=segs.pop();flush();segs.push(carry,part);used=measure(carry)+w;return;
            }
            flush();
          }
          if(!segs.length&&!part.trim())return;
          segs.push(part);used+=w;
        };
        for(const {segment} of words.segment(paragraph)){
          if(measure(segment)>max)for(const g of glyphs.segment(segment))append(g.segment);
          else append(segment);
        }
        lines.push(segs.join('').trimEnd());
      }
      const row=size*1.38,pad=size*.35,h=lines.length*row+2*pad;
      const w=Math.min(width,lines.reduce((w,line)=>Math.max(w,measure(line)),0)+1.2*size);
      const scale=Math.min(1,(style?height*(1-style.safeArea.top)-style.marginV:height*.9)/h);
      ctx.save();
      ctx.translate(style?style.marginL+available/2:width/2,style?height-style.marginV:height*.93);
      ctx.scale(scale,scale);
      ctx.fillStyle='rgba(0,0,0,.65)';
      ctx.beginPath();ctx.roundRect(-w/2,-h,w,h,Math.min(10,pad));ctx.fill();
      ctx.fillStyle='#fff';ctx.shadowColor='rgba(0,0,0,.86)';ctx.shadowBlur=4;ctx.shadowOffsetY=1;
      for(const [i,line] of lines.entries())ctx.fillText(line,0,-h+pad+(i+.5)*row,max);
      ctx.restore();
    }
    return canvas.toDataURL('image/png').split(',')[1];
  };
}

async function renderTrack({cues,width,height,workDir,chrome,signal,painter=captionPainter,layout,captionStyle}){
  const page=await canvasSession(workDir,signal,chrome);
  const cache=new Map(),script=['ffconcat version 1.0'];
  try{
    await page.evaluate('const paint=('+painter.toString()+')('+JSON.stringify(width)+','+JSON.stringify(height)+','+JSON.stringify(captionStyle??null)+');true');
    const frames=captionTimeline(cues);
    for(const [i,frame] of frames.entries()){
      signal?.throwIfAborted();
      const data=layout?layout({text:frame.text,start:frame.at/1000,end:(frames[i+1]?.at??frame.at)/1000}):frame.text;
      const key=JSON.stringify(data);
      if(!cache.has(key)){
        const png=await page.evaluate('paint('+key+')');
        const name='caption-'+cache.size+'.png';
        fs.writeFileSync(path.join(workDir,name),Buffer.from(png,'base64'));
        cache.set(key,name);
      }
      // Only locally generated basenames enter the concat list. Millisecond
      // time bases prevent drift from rounding every cue to the PNG default.
      script.push('file '+cache.get(key),'option framerate 1000');
      if(frames[i+1])script.push('duration '+((frames[i+1].at-frame.at)/1000).toFixed(3));
    }
  }finally{await page.close()}
  const track=path.join(workDir,'captions.ffconcat');
  fs.writeFileSync(track,script.join('\n')+'\n');
  return [{args:['-f','concat','-safe','0','-i',track],filter:'overlay=0:0:eof_action=repeat'}];
}

export async function subtitleLayers(options){
  const {cues,width,height,workDir,subtitleRenderer,signal}=options;
  if(!subtitleRenderer)return renderTrack(options);
  // Preserve the existing hook: custom renderers own one PNG per input cue.
  const layers=new Array(cues.length);
  let cursor=0;
  async function worker(){
    while(cursor<cues.length){
      signal?.throwIfAborted();
      const i=cursor++,cue=cues[i];
      const pngFile=path.join(workDir,'cue-'+i+'.png'),htmlFile=path.join(workDir,'cue-'+i+'.html');
      await subtitleRenderer({cue,width,height,pngFile,htmlFile});
      layers[i]={args:['-i',pngFile],filter:"overlay=0:0:enable='gte(t,"+cue.start.toFixed(3)+")*lt(t,"+cue.end.toFixed(3)+")'"};
    }
  }
  await Promise.all(Array.from({length:Math.min(4,cues.length)},worker));
  return layers;
}
