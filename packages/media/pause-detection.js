// Energy gates, not speech recognition. Measure the loudest channel in 20 ms
// blocks so stereo cancellation cannot turn audible dialogue into silence.
import {run} from './tools.js';

const hz=8000,size=hz/50;
const db=e=>Math.max(-96,Math.round(10*Math.log10(Math.max(e,1e-12))));
function levels(data,rows){
  for(let pos=0;pos+size*4<=data.length;pos+=size*4){
    let l=0,r=0,dl=0,dr=0,prevL=0,prevR=0;
    for(let i=pos;i<pos+size*4;i+=4){
      const a=data.readInt16LE(i)/32768,b=data.readInt16LE(i+2)/32768;
      l+=a*a;r+=b*b;
      if(i>pos){dl+=(a-prevL)**2;dr+=(b-prevR)**2}
      prevL=a;prevR=b;
    }
    rows.push(db(Math.max(l,r)/size),db(Math.max(dl,dr)/size));
  }
}

function threshold(rows,left,right,band){
  const bins=new Int32Array(97);
  for(let k=left;k<right;k++)bins[Math.min(96,-rows[k*2+band])]++;
  const percentile=q=>{
    let rest=(right-left)*q;
    for(let i=96;i>=0;i--)if((rest-=bins[i])<=0)return -i;
    return 0;
  };
  const floor=percentile(.1),voice=percentile(.9);
  // A narrow range is room tone or ongoing audio, not a reliable separation.
  if(voice-floor<14||voice< -51)return -76;
  return Math.min(-34,voice-13,Math.max(-58,floor+4));
}

// Preserve short changes above the room floor (breaths, word endings). Once
// inside a quiet run a 2 dB hysteresis avoids chopping it up on small ripples.
function quietIntervals(rows){
  const n=rows.length/2,ranges=[];
  let gate,high,start=-1,peak=-96,last=-1;
  for(let i=0;i<n;i++){
    if(i%100===0){
      const from=Math.max(0,i-500),to=Math.min(n,i+600);
      gate=threshold(rows,from,to,0);
      high=threshold(rows,from,to,1);
    }
    const energy=rows[i*2],hf=rows[i*2+1],pad=start<0?0:2;
    const quiet=energy<=gate+pad&&(high===-76||hf<=high+pad+2||energy<=-70);
    if(quiet){
      if(start<0){start=i;peak=energy}
      peak=Math.max(peak,energy);
    }else{
      if(start>=0&&i-start>=10&&start>0&&last>=start-35){
        // Both flanks must contain a real rise. Do not cut an entire low
        // level take, background music, or trailing silence.
        let before=-96,after=-96;
        for(let k=Math.max(0,start-35);k<start;k++)before=Math.max(before,rows[k*2]);
        for(let k=i;k<Math.min(n,i+35);k++)after=Math.max(after,rows[k*2]);
        if(Math.min(before,after)-peak>=7)ranges.push([start/50,i/50]);
      }
      start=-1;
      if(energy>=gate+5)last=i;
    }
  }
  return ranges;
}

export async function adaptivePauses(file,duration){
  // Keep two signed bytes per frame across block boundaries. Do not
  // concatenate the source audio or split long pauses at a decode boundary.
  const rows=new Int8Array((Math.ceil(duration*50)+1)*2);
  let count=0;
  for(let from=0;from<duration;from+=120){
    const {stdout}=await run('ffmpeg',['-v','error','-ss',String(from),'-t',String(Math.min(120,duration-from)),'-i',file,'-map','0:a:0',
      '-vn','-af','aresample=8000:first_pts=0','-ac','2','-ar',String(hz),'-f','s16le','pipe:1'],
    {step:'edit-pauses',timeoutMs:120000});
    const block=[];
    levels(stdout,block);
    if(!block.length)break;
    const offset=from*100;
    rows.set(block.slice(0,rows.length-offset),offset);
    count=Math.min(rows.length,offset+block.length);
  }
  return quietIntervals(rows.subarray(0,count));
}
