// Word clocks are independent of the animation. Only explicit tags and manual
// marks are authoritative. Unmatched words never become "verified" by spacing.
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {matchLyricUnits,lyricUnits} from './song-analysis.js';

const ms=t=>Math.round(t*1000)/1000;
const check=(ok,message)=>{if(!ok)throw Error(message)};
const time=(m,s)=>ms(Number(m)*60+Number(s.replace(':','.')));
const tag=/\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
const mark=/<(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)>/g;
const pieces=text=>{
  const matches=[...text.matchAll(/[㐀-鿿豈-﫿぀-ヿ가-힯]|(?:(?![㐀-鿿豈-﫿぀-ヿ가-힯])[\p{L}\p{N}'])+/gu)];
  return matches.map((m,i)=>text.slice(i?m.index:0,matches[i+1]?.index));
};

export function parseKaraoke(text,duration){
  check(typeof text==='string'&&text.trim()&&text.length<=60000,'请粘贴歌词或选择 TXT / LRC 文件');
  const offset=Number(text.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1]??0)/1000;
  const rows=[];
  for(const raw of text.split(/\r?\n/)){
    const line=raw.trim();
    if(!line||/^\[[a-z]+:/i.test(line))continue;
    const starts=[...line.matchAll(tag)].map(m=>time(m[1],m[2]));
    const body=line.replace(tag,'').trim();
    const markers=[...body.matchAll(mark)];
    const plain=body.replace(mark,'').trim();
    if(!starts.length&&!plain)continue;
    check(!/[<>]\d+:/.test(plain),'逐词时间标签格式错误');
    if(!starts.length&&markers.length)starts.push(time(markers[0][1],markers[0][2]));
    for(const stamp of starts.length?starts:[null]){
      const shift=stamp===null?0:stamp-starts[0]-offset;
      const start=stamp===null?null:ms(Math.max(0,stamp-offset));
      const groups=[];
      if(markers.length){
        const prefix=body.slice(0,markers[0].index);
        if(prefix.trim())groups.push({text:prefix,start});
        for(const [i,m] of markers.entries()){
          const t=ms(Math.max(0,time(m[1],m[2])+shift));
          check(t>=start&&(!groups.length||t>groups.at(-1).start),'逐词时间必须递增，请检查「'+plain.slice(0,25)+'」');
          groups.push({text:body.slice(m.index+m[0].length,markers[i+1]?.index),start:t});
        }
      }
      rows.push({start,text:plain,groups});
    }
  }
  check(rows.length>0&&rows.length<=500,'请使用 1–500 行歌词');
  const timed=rows[0].start!==null;
  check(rows.every(r=>(r.start!==null)===timed),'请补齐每行时间码，或全部使用纯文本');
  if(timed)rows.sort((a,b)=>a.start-b.start);
  for(const [i,row] of rows.entries()){
    row.end=rows[i+1]?.start??duration;
    if(timed&&row.text)check(row.start<row.end&&row.start<duration,'行时间重叠或超出音频，请检查「'+row.text.slice(0,24)+'」');
    row.end=Math.min(duration,row.end);
  }
  const lines=rows.filter(r=>r.text);
  check(lines.length&&lines.every(r=>r.text.length<=200&&pieces(r.text).length),'每行需有可唱的字词，最长 200 字');
  check(lines.reduce((n,r)=>n+lyricUnits(r.text).length,0)<=3500,'歌词超过 3500 个单元，请分段处理');
  return lines;
}

export function checkClock(words,duration){
  check(words.length>0,'没有有效歌词');
  for(const [i,w] of words.entries()){
    check(Number.isFinite(w.start)&&Number.isFinite(w.end)&&w.start>=0&&w.end<=duration&&w.end>w.start,'第 '+(i+1)+' 个词时间无效或超出音频');
    check(!i||w.start>=words[i-1].end,'第 '+(i+1)+' 个词与前词重叠，请同时调整相邻词');
  }
  return words;
}

// Fill only the holes between accepted anchors. Never compress a real silence
// between two recognized words by accumulating their durations.
// Use local ICU, when available, to match both Chinese scripts. Keep display
// text from the input. Decline any mapping that changes the unit count.
function chineseKeys(lines,asr){
  const keys=new Map();
  if(!asr.length)return keys;
  const text=[...lines.map(l=>l.text),...asr.map(w=>w.word)];
  if(!text.some(t=>/[㐀-鿿]/.test(t)))return keys;
  const bin=['/opt/homebrew/opt/icu4c/bin/uconv','/usr/bin/uconv','/usr/local/bin/uconv'].find(x=>existsSync(x));
  if(!bin)return keys;
  const r=spawnSync(bin,['-x','Traditional-Simplified'],{input:text.join('\n'),encoding:'utf8',timeout:3000});
  if(r.status!==0)return keys;
  const rows=r.stdout.split('\n');
  if(rows.length===text.length)rows.forEach((v,i)=>{
    if(lyricUnits(v).length===lyricUnits(text[i]).length)keys.set(text[i],v);
  });
  return keys;
}

export function alignKaraoke(lines,duration,asr=[]){
  const keys=chineseKeys(lines,asr);
  asr=asr.map(w=>({...w,word:keys.get(w.word)??w.word}));
  const out=[];
  const timed=lines[0].start!==null;
  const align=(batch,from,to,source)=>{
    const tokens=batch.flatMap(({row,line})=>pieces(row.text).map(text=>({text,line})));
    const {hyp,pairs}=matchLyricUnits(batch.map(v=>keys.get(v.row.text)??v.row.text),source);
    let cursor=from,first=0;
    function fill(stop,bound){
      const n=stop-first;
      if(!n)return;
      check(bound-cursor>=n*.01,'时间码间隔太短，无法放下歌词');
      for(let j=0;j<n;j++)out.push({...tokens[first+j],start:ms(cursor+(bound-cursor)*j/n),
        end:ms(cursor+(bound-cursor)*(j+1)/n),source:'estimated',review:true});
    }
    for(const [i,token] of tokens.entries()){
      const pair=pairs[i],h=pair?.exact&&hyp[pair.j];
      if(!h)continue;
      const start=ms(Math.max(from,h.start)),end=ms(Math.min(to,h.end));
      if(start<cursor+(i-first)*.01||end<=start||to-end<(tokens.length-i-1)*.01)continue;
      fill(i,start);
      out.push({...token,start,end,source:h.split?'split':'asr',review:h.split||end-start<.05});
      first=i+1;cursor=end;
    }
    fill(tokens.length,to);
  };
  if(!timed){
    check(asr.length,'无可用的本机识别结果，请导入带时间的 LRC 或先配置本机 Whisper');
    align(lines.map((row,line)=>({row,line})),0,duration,asr);
    check(out.some(w=>w.source!=='estimated'),'识别与歌词没有匹配，请核对歌曲版本或提供 LRC');
  }else for(const [line,row] of lines.entries()){
    if(!row.groups.length){
      align([{row,line}],row.start,row.end,asr.filter(w=>w.start>=row.start&&w.start<row.end));
    }else for(const [i,g] of row.groups.entries()){
      if(!g.text.trim())continue;
      const end=row.groups[i+1]?.start??row.end;
      check(end<=row.end,'逐词时间超过下一行或音频结尾');
      out.push({text:g.text,line,start:g.start,end,source:'lrc',review:!row.groups[i+1]&&end-g.start>4});
    }
  }
  return checkClock(out,duration);
}

export function changeClock(words,changes,duration){
  check(Array.isArray(changes)&&changes.length&&changes.length<=words.length,'请选择要修正的词');
  const revised=words.map(w=>({...w}));
  const touched=new Set();
  for(const c of changes){
    check(Number.isInteger(c?.index)&&words[c.index]&&!touched.has(c.index),'词序号无效或重复');
    touched.add(c.index);
    const w=revised[c.index];
    if(c.text!==undefined){
      check(typeof c.text==='string'&&c.text.trim()&&c.text.length<=128&&!/[\r\n]/.test(c.text),'请填写有效的单词');
      w.text=c.text;
    }
    if(c.text===undefined||c.start!==undefined||c.end!==undefined){
      check(Number.isFinite(c.start)&&Number.isFinite(c.end),'请填写起止秒数');
      Object.assign(w,{start:ms(c.start),end:ms(c.end)});
    }
    Object.assign(w,{source:'user',review:false});
  }
  return checkClock(revised,duration);
}
