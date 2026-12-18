import path from 'node:path';
import { run } from './tools.js';
import { findChrome } from './headless-page.js';
import { subtitleLayers } from './caption-track.js';

import {W,H,focusWord,safeBand,painter} from './brand-layout.js';
export {isBrandStyle,brandStyle,focusWord,safeBand} from './brand-layout.js';

export async function applyBrandCaptions({input,output,style,cues,width,height,duration,workDir,format,signal,offset=0}){
  const rate=Math.min(4,1800/duration);
  const pixels=style.position==='auto'?(await run('ffmpeg',['-nostdin','-v','error','-i',input,'-an','-vf',
    'fps='+rate+':round=up,scale='+W+':'+H+':flags=area,format=gray','-frames:v','1801','-f','rawvideo','pipe:1'],
    {signal,step:'caption_layout',timeoutMs:600000})).stdout:Buffer.alloc(0);
  const local={...style,avoid:style.avoid.map(b=>({...b,start:b.start-offset,end:b.end-offset}))};
  const layout=cue=>({text:cue.text,center:safeBand(cue,local,pixels,rate),
    accent:style.accentColor,paper:style.preset==='brand_paper',focus:focusWord(cue.text,style)});
  const [layer]=await subtitleLayers({cues,width,height,workDir,chrome:findChrome(),signal,painter,layout});
  await run('ffmpeg',['-nostdin','-v','error','-i',path.resolve(input),...layer.args,
    '-filter_complex','[0:v][1:v]'+layer.filter+'[out]','-map','[out]','-map','0:a?','-c:a','copy',
    '-c:v','libx264','-crf',String(format.crf),'-preset',format.preset,'-pix_fmt','yuv420p','-movflags','+faststart',output],
  {signal,step:'caption_overlay',timeoutMs:1800000});
  return cues.map(c=>{const {center,focus}=layout(c);return {start:c.start,end:c.end,center,focus}});
}
