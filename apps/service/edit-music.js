// 配乐适配的只读报告。量一次，按素材内容缓存；改不改时间线由 patch 的 settings 决定。
import {ProjectError} from '../../packages/project/index.js';
import {MUSIC_FITS,MUSIC_FIT_VERSION,measureMusic,planMusicFit,suggestStart,usableBars} from '../../packages/media/music-fit.js';
import {measureSource} from './video-tools.js';

const need=(ok,message)=>{if(!ok)throw new ProjectError('INVALID',message)};
const round=n=>Math.round(n*1000)/1000;

export async function musicMeasure(p,track,file,signal){
  const {report}=await measureSource(p,track,file,'music-fit-'+MUSIC_FIT_VERSION,()=>measureMusic(file,{duration:track.duration,signal}));
  return report;
}

// suggest 可以原样放进 {op:"patch",changes:[{op:"settings",...suggest}]}。
// 建议只依据响度和小节线，听感仍要试播确认。
export async function musicReport(p,track,file,{target,current,start,fit}){
  need(start===undefined||Number.isFinite(start)&&start>=0&&start<=Math.max(0,track.duration-1),'配乐入点须早于音乐结束前 1 秒');
  need(fit===undefined||MUSIC_FITS.includes(fit),'适配方式为 loop、bars 或 ending');
  const measure=await musicMeasure(p,track,file);
  const hint=suggestStart(measure,target);
  const bars=usableBars(measure.song);
  const from=start??current?.musicStart??hint.start;
  const short=track.duration-from<target-.02;
  // 比成片短就按小节循环；长出两小节以上才值得把原曲结尾接到片尾。
  const best=!bars.ok?'loop':short?'bars':track.duration-from>target+bars.barSec*2?'ending':'loop';
  const plan=planMusicFit({measure,target,start:from,fit:fit??current?.musicFit??best});
  const reason=hint.silent?'整首几乎没有声音，请确认文件':
    (hint.start?'前 '+hint.quietIntro+' 秒几乎听不见，'+(from===hint.start?'建议从 '+hint.start+' 秒进。':'量出来的建议入点是 '+hint.start+' 秒，这里按 '+from+' 秒排。'):'')+
    (best==='bars'?'音乐比成片短 '+round(target-(track.duration-from))+' 秒，建议在小节线上循环。':
      best==='ending'?'音乐比成片长，可跳过中间几小节，让原曲结尾落在片尾。':
      short?'音乐比成片短，'+(measure.reason??bars.reason)+'，只能普通循环。':'音乐够长，从入点顺着放即可。');
  return {id:track.id,name:track.name,duration:track.duration,timeline:target,
    now:{musicStart:current?.musicStart??0,musicFit:current?.musicFit??'loop',selected:!!current},
    quietIntro:hint.quietIntro,...(hint.loudest&&{loudest:hint.loudest}),
    needsLoop:short,...(short&&{shortfall:round(target-(track.duration-from))}),
    beat:bars.ok?{bpm:measure.song.bpm,barSec:bars.barSec,bars:measure.song.bars.length,
      downbeatConfidence:measure.song.downbeatConfidence}:{unavailable:measure.reason??bars.reason},
    suggest:{musicStart:from,musicFit:best,reason},
    plan:{fit:plan.fit,start:plan.start,segments:plan.segments?.slice(0,12)??null,
      ...(plan.segments?.length>12&&{segmentCount:plan.segments.length}),joins:plan.joins.slice(0,12),notes:plan.notes}};
}
