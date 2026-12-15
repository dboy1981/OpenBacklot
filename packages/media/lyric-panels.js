// Reframe real pixels on either side of the old lyric band. Reserve extra
// room for bouncing letters. Never reconstruct a missing region by smearing.
const even=x=>2*Math.floor(x/2);
export function panelLayout({width,height,scan}){
  const top=even(height*(scan.center-scan.height/2-.045));
  const bottom=even(height*(1-scan.center-scan.height/2-.045));
  const min=Math.max(32,height*.22);
  if(Math.max(top,bottom)<min)throw Error('没有足够的干净画面可供分屏，请使用无字幕原片');
  const split=top>=min&&bottom>=min;
  const join=split?even(height*Math.min(.62,Math.max(.38,top/(top+bottom)))):even(height/2);
  return {top,bottom,join,split};
}

export function panelFilters({width,height,scan,upper,lower,audio,output,dual=false,words=[]}){
  const {top,bottom,join,split}=panelLayout({width,height,scan});
  const crop=(input,above,h,label)=>{
    const available=above?top:bottom,y=above?0:height-available;
    return '['+input+']crop=iw:'+available+':0:'+y+',scale='+width+':'+h+
      ':force_original_aspect_ratio=increase:flags=lanczos,crop='+width+':'+h+',setsar=1['+label+']';
  };
  const upperFirst=split||top>=bottom;
  const filters=[crop(upper,upperFirst,join,'north'),crop(lower,dual?upperFirst:!split?upperFirst:false,height-join,'south'),
    '[north][south]vstack=inputs=2:shortest=1[panels]'];
  const bar=Math.max(18,even(Math.min(height*(dual?.087:.105),width*.18)));
  const sections=[];
  for(const word of words){
    const tail=sections.at(-1);
    if(tail&&word.start-tail.end<.45)tail.end=word.end;
    else sections.push({start:word.start,end:word.end});
  }
  const bw=even(width*1.16),bh=even(bar*.56),stroke=Math.max(2,even(bar*.04));
  const tilt=Math.min(dual?.083:.044,bar*.66/width);
  const voice=sections.map(s=>'gte(t,'+s.start+')*lt(t,'+s.end+')').join('+');
  const quietCenter=voice?"drawbox=x=iw*0.165:y=0:w=iw*0.67:h=ih:color=0x100f22:t=fill:enable='"+voice+"',":'';
  const stripes='drawgrid=x=0:y=0:w='+Math.max(5,even(width/57))+':h=ih:t='+Math.max(1,even(width/215))+':c=0x100f22,';
  // A real audio waveform runs on the song clock, including instrumental breaks.
  filters.push('['+audio+']aformat=channel_layouts=mono,aresample=48000,showwaves=s=400x'+bh+
    ':mode=cline:colors=0xffd346:scale=sqrt:n=4:draw=full,scale='+bw+':'+bh+':flags=neighbor,format=rgba[wave]',
    'color=c=0x100f22:s='+bw+'x'+bar+':r=30,format=rgba[ink]',
    '[ink][wave]overlay=0:(H-h)/2:shortest=1:format=auto,format=rgba,'+stripes+quietCenter+'drawbox=x=0:y=0:w=iw:h='+stroke+
      ':color=0xffd346:t=fill,drawbox=x=0:y=ih-'+stroke+':w=iw:h='+stroke+':color=0xffd346:t=fill,'+
      'rotate=-'+tilt+':ow=iw:oh=roth('+tilt+'):c=none[divider]',
    '[panels][divider]overlay=x=(W-w)/2:y='+join+'-h/2['+output+']');
  return filters;
}
