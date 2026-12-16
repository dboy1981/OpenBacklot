// 抠像前的只读检查：这段素材抠不抠得干净，用什么参数，抠出来大概什么样。
// 不改时间线。确定要用时，把 suggest.fx 加上背景放进 patch 的 set。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ProjectError} from '../../packages/project/index.js';
import {CHROMA_KEY_VERSION,inspectKey,keyColor,keyPreview,parseHex} from '../../packages/media/chroma-key.js';
import {measureSource} from './video-tools.js';

const need=(ok,message)=>{if(!ok)throw new ProjectError('INVALID',message)};
const round=n=>Math.round(n*1000)/1000;
const within=(x,a,b)=>x===undefined||Number.isFinite(x)&&x>=a&&x<=b;

export async function keyReport(p,asset,file,spec,inline=false){
  const still=asset.kind==='image';
  const start=still?0:spec.start??0,end=still?0:spec.end??asset.duration;
  need(still||Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&end<=asset.duration+.001&&end-start>=.04,'检查区间须在原片范围内');
  need(spec.color===undefined||keyColor(spec.color),'color 为 green、blue 或 #RRGGBB');
  need(within(spec.similarity,.01,.6)&&within(spec.blend,0,.3)&&(spec.despill===undefined||typeof spec.despill==='boolean'),
    'similarity 为 0.01–0.6，blend 为 0–0.3，despill 为布尔值');
  need(spec.backdrop===undefined||parseHex(spec.backdrop),'纯色背景须为 #RRGGBB');
  need(!(spec.background&&spec.backdrop),'预览背景请在 background 和 backdrop 中选一个');
  const kit=['chroma-key',CHROMA_KEY_VERSION,round(start),round(end)].join('-');
  const {report}=await measureSource(p,asset,file,kit,()=>inspectKey(file,{start,end,still}));
  const {sampled,frames,...found}=report;
  // 用户明确给了键色时照用户的出图；素材不像幕布拍摄时不替用户猜一个键色。
  if(!found.usable&&spec.color===undefined)return {...found,sampled};
  const key={color:spec.color??found.color,similarity:spec.similarity??found.similarity??.12,blend:spec.blend??found.blend??.05,
    ...(spec.despill===false&&{despill:false})};
  const at=still?null:round(spec.at??start+(end-start)/2);
  need(at===null||at>=start&&at<=end,'预览时间须在检查区间内');
  const name=createHash('sha256').update(JSON.stringify(['key-preview',CHROMA_KEY_VERSION,asset.digest,key,at,spec.background?.id??spec.backdrop??null])).digest('hex');
  const relative='.openbacklot/cache/key/'+name+'.png';
  const preview=path.join(p.root,relative);
  if(!fs.lstatSync(preview,{throwIfNoEntry:false})?.isFile()){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ob-key-'));
    try{
      const tmp=path.join(dir,'preview.png');
      await keyPreview(file,tmp,key,{at,background:spec.background,...(spec.backdrop&&{backdrop:spec.backdrop})});
      p.writeDerived(relative,fs.readFileSync(tmp));
    }finally{fs.rmSync(dir,{recursive:true,force:true})}
  }
  return {...found,sampled,...(at!==null&&{at}),
    ...(inline?{image:'data:image/png;base64,'+fs.readFileSync(preview).toString('base64')}:{preview}),
    suggest:{fx:{key}}};
}
