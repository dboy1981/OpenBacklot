// Built-in library packs beyond the first starter set: looks, titles, atmosphere layers and effect stacks
// for short drama, talking-head, commerce, vlog and music cuts.
// Plain definitions only. asset-library.js adds the schema and source fields.
//
// Motion packs are sandboxed HTML drawn one frame at a time, sometimes on several pages at once,
// so every frame must depend on `t` alone: no Math.random, no timers, no network, system fonts only.
// Sizes use vmin so one pack fits portrait, landscape and square timelines.

const FONT = '-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",sans-serif';

// Shared by every motion pack: params, easing, a repeatable pseudo-random, and fade in/out over the layer's life.
const PRELUDE = [
  'const P=window.__obParams||{};',
  'const c01=v=>Math.min(1,Math.max(0,v));',
  'const out3=p=>1-Math.pow(1-c01(p),3);',
  'const back=p=>{p=c01(p);const c=1.70158;return 1+(c+1)*Math.pow(p-1,3)+c*Math.pow(p-1,2)};',
  'const rnd=i=>{const x=Math.sin(i*127.1+311.7)*43758.5453;return x-Math.floor(x)};',
  'const fr=x=>x-Math.floor(x);',
  'const num=(v,d,lo,hi)=>{const n=Number(v);return Number.isFinite(n)?Math.min(hi,Math.max(lo,n)):d};',
  'const life=(t,m,i,o)=>{const d=Math.max(.5,(m&&m.duration)||2.5);return Math.min(c01(t/(i||.3)),c01((d-t)/(o||.3)))};',
  'const $=id=>document.getElementById(id);',
  'const str=(v,d,n)=>String(v==null||v===""?d:v).slice(0,n||60);',
  'const txt=(id,v,d,n)=>{$(id).textContent=str(v,d,n)};',
  'const hex=(v,d)=>/^#[0-9a-f]{6}$/i.test(String(v||""))?String(v):d;',
  'const accent=d=>{const a=hex(P.accentColor,d);document.documentElement.style.setProperty("--a",a);return a};',
  'const rgb=h=>{const n=parseInt(h.slice(1),16);return[(n>>16)&255,(n>>8)&255,n&255]};'
].join('');

const dom = (css, body, script) => `<!doctype html>
<html><head><meta charset="utf-8"><style>html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden;font-family:${FONT}}${css}</style></head>
<body>${body}<script>${PRELUDE}${script}</script></body></html>`;

// Canvas packs call size() first each frame: it fits the canvas to the page, clears it and returns [W, H, vmin].
const canvas = script => dom(
  'canvas{display:block;width:100%;height:100%}',
  '<canvas id="c"></canvas>',
  'const cv=$("c");const g=cv.getContext("2d");'
  + 'const size=()=>{const W=innerWidth||720,H=innerHeight||1280;if(cv.width!==W||cv.height!==H){cv.width=W;cv.height=H}'
  + 'g.setTransform(1,0,0,1,0,0);g.globalAlpha=1;g.globalCompositeOperation="source-over";g.shadowBlur=0;g.clearRect(0,0,W,H);return[W,H,Math.min(W,H)/100]};'
  + script
);

// ───────────────────────── Titles and stickers ─────────────────────────

const NAME_LOWER_THIRD = dom(
  '.w{position:absolute;left:7vmin;bottom:24%;display:flex;align-items:stretch;gap:1vmin}'
  + '.w.r{left:auto;right:7vmin;flex-direction:row-reverse;text-align:right}'
  + '.bar{width:.9vmin;border-radius:.5vmin;background:var(--a);box-shadow:0 0 2.4vmin var(--a);transform-origin:50% 100%}'
  + '.col{overflow:hidden;padding:1vmin 2vmin}'
  + '.n{font-size:9vmin;font-weight:900;color:#fff;letter-spacing:.5vmin;line-height:1.15;white-space:nowrap;text-shadow:0 .3vmin 1.4vmin rgba(0,0,0,.8)}'
  + '.s{margin-top:1vmin;font-size:4.2vmin;font-weight:600;color:rgba(255,255,255,.92);letter-spacing:.35vmin;white-space:nowrap;text-shadow:0 .3vmin 1.2vmin rgba(0,0,0,.85)}',
  '<div class="w" id="w"><div class="bar" id="bar"></div><div class="col"><div class="n" id="n"></div><div class="s" id="s"></div></div></div>',
  'accent("#f5c451");txt("n",P.name,"陆沉",16);txt("s",P.title,"陆氏集团 · 总裁",28);'
  + 'const right=P.side==="right";if(right)$("w").className="w r";const dir=right?1:-1;'
  + 'window.__obRender=(t,m)=>{const a=out3(t/.3),b=out3((t-.12)/.45),c=out3((t-.28)/.45);'
  + '$("bar").style.transform="scaleY("+a+")";'
  + '$("n").style.transform="translateX("+(dir*(1-b)*108)+"%)";'
  + '$("s").style.transform="translateX("+(dir*(1-c)*108)+"%)";$("s").style.opacity=c;'
  + '$("w").style.opacity=life(t,m,.05,.35)};'
);

const LOCATION_STAMP = dom(
  '.w{position:absolute;left:7vmin;top:12%;color:#fff;text-shadow:0 .3vmin 1.4vmin rgba(0,0,0,.85)}'
  + '.t{font-size:6.4vmin;font-weight:800;letter-spacing:.9vmin;white-space:nowrap;min-height:8vmin}'
  + '.t i{display:inline-block;width:.5vmin;height:6vmin;margin-left:.3vmin;background:var(--a);vertical-align:-.7vmin}'
  + '.l{width:34vmin;height:.35vmin;margin:1.4vmin 0;background:linear-gradient(90deg,var(--a),rgba(255,255,255,0));transform-origin:0 50%}'
  + '.s{font-size:3.8vmin;font-weight:600;letter-spacing:.7vmin;color:rgba(255,255,255,.86);white-space:nowrap}',
  '<div class="w" id="w"><div class="t"><span id="tx"></span><i id="cr"></i></div><div class="l" id="l"></div><div class="s" id="s"></div></div>',
  'accent("#ffffff");const chars=Array.from(str(P.text,"三年后 · 江城",32));txt("s",P.sub,"凌晨 02:17",32);'
  + 'const per=Math.min(.09,1.1/chars.length),typed=.15+per*chars.length;'
  + 'window.__obRender=(t,m)=>{const n=Math.floor(c01((t-.15)/(per*chars.length))*chars.length+1e-6);'
  + '$("tx").textContent=chars.slice(0,n).join("");'
  + '$("cr").style.opacity=t>typed?(fr(t*1.6)<.5?1:0):1;'
  + 'const b=out3((t-typed-.05)/.4);$("l").style.transform="scaleX("+b+")";$("s").style.opacity=b;'
  + '$("w").style.opacity=life(t,m,.05,.35)};'
);

const SHOCK_WORD = dom(
  '.w{position:absolute;width:0;height:0}'
  + '.b{position:absolute;left:-34vmin;top:-34vmin;width:68vmin;height:68vmin}'
  + '.t{position:absolute;left:0;top:0;white-space:nowrap;font-weight:900;letter-spacing:.6vmin;line-height:1}'
  + '#t0{color:#14110f;-webkit-text-stroke:2.4vmin #14110f}#t1{color:var(--a)}',
  '<div class="w" id="w"><svg class="b" id="b" viewBox="-100 -100 200 200"><polygon id="pg" fill="#fff" stroke="#14110f" stroke-width="4" stroke-linejoin="round"/></svg>'
  + '<div class="t" id="t0"></div><div class="t" id="t1"></div></div>',
  'accent("#ffd400");const s=str(P.text,"震惊",8);const len=Array.from(s).length;'
  + '$("t0").textContent=s;$("t1").textContent=s;const fs=Math.min(19,64/len);'
  + 'for(const id of ["t0","t1"])$(id).style.fontSize=fs+"vmin";'
  + '$("w").style.left=(num(P.x,.5,0,1)*100)+"%";$("w").style.top=(num(P.y,.38,0,1)*100)+"%";'
  + 'const pts=[];for(let i=0;i<28;i++){const a=i/28*Math.PI*2,r=i%2?58+8*rnd(i):88+12*rnd(i+40);pts.push((Math.cos(a)*r*1.12).toFixed(1)+","+(Math.sin(a)*r*.8).toFixed(1))}'
  + '$("pg").setAttribute("points",pts.join(" "));'
  + 'window.__obRender=(t,m)=>{const d=Math.max(.5,(m&&m.duration)||2);const gone=c01((d-t)/.18);'
  + 'const slam=t<.16?2.6-1.6*out3(t/.16):1+.12*Math.exp(-(t-.16)*9)*Math.cos((t-.16)*26);'
  + 'const sh=Math.exp(-t*7),dx=Math.sin(t*90)*1.6*sh,dy=Math.cos(t*70)*1.2*sh;'
  + 'const tf="translate(-50%,-50%) translate("+dx+"vmin,"+dy+"vmin) rotate(-6deg) scale("+(slam*(.8+.2*gone))+")";'
  + 'for(const id of ["t0","t1"]){$(id).style.transform=tf;$(id).style.opacity=Math.min(c01(t/.06),gone)}'
  + '$("b").style.transform="rotate("+(Math.sin(t*3)*3-4)+"deg) scale("+(back((t-.05)/.26)*(.8+.2*gone))+")";$("b").style.opacity=gone};'
);

const FOLLOW_CTA = dom(
  '.w{position:absolute;left:50%;top:76%}'
  + '.r{position:absolute;left:0;top:0;width:10vmin;height:10vmin;margin:-5vmin;border-radius:50%;border:.5vmin solid var(--a)}'
  + '.p{position:absolute;left:0;top:0;display:flex;align-items:center;gap:2.2vmin;padding:2.2vmin 5vmin 2.2vmin 2.4vmin;border-radius:10vmin;background:var(--a);color:#fff;font-size:5vmin;font-weight:800;letter-spacing:.3vmin;white-space:nowrap;box-shadow:0 1.4vmin 4vmin rgba(0,0,0,.4)}'
  + '.i{width:7.4vmin;height:7.4vmin;border-radius:50%;background:#fff;flex:none}'
  + '.i svg{display:block;width:100%;height:100%}.i path{fill:none;stroke:var(--a);stroke-width:3;stroke-linecap:round;stroke-linejoin:round}',
  '<div class="w"><div class="r" id="r"></div><div class="p" id="p"><div class="i"><svg viewBox="0 0 24 24"><path id="pl" d="M12 6.5v11M6.5 12h11"/><path id="ck" pathLength="1" stroke-dasharray="1" d="M6.5 12.5l3.8 3.8 7.2-8"/></svg></div><span id="tx"></span></div></div>',
  'accent("#ff2d55");txt("tx",P.text,"点关注 看下集",18);'
  + 'window.__obRender=(t,m)=>{const d=Math.max(.5,(m&&m.duration)||3);const tap=Math.min(1.15,d*.42);const k=t-tap;'
  + 'const enter=back(t/.38);const press=k>0&&k<.5?-.1*Math.exp(-k*9)*Math.cos(k*22):0;'
  + '$("p").style.transform="translate(-50%,-50%) translateY("+((1-out3(t/.38))*6)+"vmin) scale("+(enter+press)+")";'
  + '$("p").style.opacity=life(t,m,.12,.3);'
  + 'const q=c01(k/.28);$("pl").style.opacity=1-q;$("pl").style.transform="rotate("+(q*90)+"deg)";$("pl").style.transformOrigin="12px 12px";'
  + '$("ck").style.strokeDashoffset=1-out3((k-.08)/.3);$("ck").style.opacity=k>.08?1:0;'
  + 'const rp=c01(k/.55);$("r").style.transform="scale("+(1+rp*5.5)+")";$("r").style.opacity=k>0?(1-rp)*.8:0};'
);

const PRICE_TAG = dom(
  '.w{position:absolute;right:6vmin;top:58%;padding:2.2vmin 3.6vmin 2.6vmin;border-radius:2.4vmin;background:#fff;box-shadow:0 1.6vmin 5vmin rgba(0,0,0,.35);transform-origin:100% 50%}'
  + '.k{display:inline-block;padding:.7vmin 1.8vmin;border-radius:1vmin;background:var(--a);color:#fff;font-size:3vmin;font-weight:800;letter-spacing:.2vmin;white-space:nowrap}'
  + '.r{display:flex;align-items:baseline;margin-top:1vmin;color:var(--a);white-space:nowrap}'
  + '.u{font-size:5vmin;font-weight:900;margin-right:.6vmin}'
  + '.p{font-size:12vmin;font-weight:900;line-height:1;font-variant-numeric:tabular-nums}'
  + '.o{margin-left:2vmin;font-size:3.6vmin;color:#8e8e93;font-weight:600;text-decoration:line-through}',
  '<div class="w" id="w"><div class="k" id="k"></div><div class="r"><span class="u" id="u"></span><span class="p" id="p"></span><span class="o" id="o"></span></div></div>',
  'accent("#ff3b30");txt("k",P.label,"限时到手价",14);txt("u",P.unit,"¥",3);'
  + 'const price=str(P.price,"99",10),orig=P.original==null?"199":String(P.original).slice(0,10);'
  + '$("o").textContent=orig?str(P.unit,"¥",3)+orig:"";'
  + 'const to=Number(price),from=Number(orig),dec=(price.split(".")[1]||"").length,roll=Number.isFinite(to)&&price.trim()!=="";'
  + 'window.__obRender=(t,m)=>{const e=back(t/.4);'
  + '$("w").style.transform="rotate("+((1-out3(t/.4))*-8)+"deg) scale("+e+")";$("w").style.opacity=life(t,m,.1,.3);'
  + 'if(roll){const q=out3((t-.25)/.7);const start=Number.isFinite(from)&&orig!==""?from:0;$("p").textContent=(start+(to-start)*q).toFixed(dec)}else $("p").textContent=price};'
);

const THOUGHT_BUBBLE = dom(
  '.w{position:absolute;right:8vmin;top:14%;max-width:64vmin;transform-origin:82% 100%}'
  + '.w.l{right:auto;left:8vmin;transform-origin:18% 100%}'
  + '.b{padding:3vmin 4.2vmin;border-radius:4.6vmin;background:var(--a);font-size:4.8vmin;font-weight:800;line-height:1.36;box-shadow:0 1.2vmin 4vmin rgba(0,0,0,.35)}'
  + '.d{position:absolute;border-radius:50%;background:var(--a);box-shadow:0 .6vmin 2vmin rgba(0,0,0,.3)}'
  + '#d1{right:10vmin;bottom:-4.4vmin;width:3.8vmin;height:3.8vmin}#d2{right:6.4vmin;bottom:-7.6vmin;width:2.2vmin;height:2.2vmin}'
  + '.l #d1{right:auto;left:10vmin}.l #d2{right:auto;left:6.4vmin}',
  '<div class="w" id="w"><div class="b" id="b"></div><div class="d" id="d1"></div><div class="d" id="d2"></div></div>',
  'accent("#ffffff");txt("b",P.text,"他怎么会在这里？",48);$("b").style.color=hex(P.textColor,"#16161a");if(P.side==="left")$("w").className="w l";'
  + 'window.__obRender=(t,m)=>{const L=life(t,m,.05,.3);'
  + '$("d2").style.transform="scale("+back(t/.2)+")";$("d1").style.transform="scale("+back((t-.1)/.22)+")";'
  + '$("b").style.transform="scale("+back((t-.2)/.34)+")";$("b").style.transformOrigin="inherit";'
  + '$("w").style.transform="translateY("+(Math.sin(t*2.4)*.6)+"vmin)";$("w").style.opacity=L};'
);

const EPISODE_TITLE = dom(
  '.w{position:absolute;left:0;right:0;top:30%;text-align:center;color:#fff;text-shadow:0 .4vmin 2vmin rgba(0,0,0,.85)}'
  + '.e{display:flex;align-items:center;justify-content:center;gap:2.4vmin;font-size:3.6vmin;font-weight:700;color:var(--a);white-space:nowrap}'
  + '.e span{letter-spacing:1.2vmin;padding-left:1.2vmin}'
  + '.e i{display:block;width:14vmin;height:.3vmin;background:var(--a)}#i1{transform-origin:100% 50%}#i2{transform-origin:0 50%}'
  + '.t{margin-top:2.6vmin;font-weight:900;white-space:nowrap}',
  '<div class="w" id="w"><div class="e"><i id="i1"></i><span id="ep"></span><i id="i2"></i></div><div class="t" id="t"></div></div>',
  'accent("#f5c451");txt("ep",P.episode,"第 3 集",12);const s=str(P.title,"真相浮出水面",20);$("t").textContent=s;'
  + 'const fs=Math.min(9,76/Math.max(1,Array.from(s).length));$("t").style.fontSize=fs+"vmin";'
  + 'window.__obRender=(t,m)=>{const a=out3(t/.5),b=out3((t-.2)/.7);'
  + '$("i1").style.transform=$("i2").style.transform="scaleX("+a+")";$("ep").style.opacity=out3(t/.35);'
  + 'const sp=fs*(.1+.3*(1-b));$("t").style.letterSpacing=sp+"vmin";$("t").style.paddingLeft=sp+"vmin";'
  + '$("t").style.opacity=b;$("t").style.filter="blur("+((1-b)*1.2)+"vmin)";'
  + '$("w").style.opacity=life(t,m,.05,.4)};'
);

const TO_BE_CONTINUED = dom(
  '.w{position:absolute;right:0;bottom:16%}'
  + '.p{display:flex;align-items:center;gap:3vmin;padding:2.4vmin 5vmin 2.4vmin 10vmin;background:rgba(10,10,14,.88);border-top:.5vmin solid var(--a);color:#fff;clip-path:polygon(6vmin 0,100% 0,100% 100%,0 100%);white-space:nowrap}'
  + '.t{font-size:6.4vmin;font-weight:900;letter-spacing:.9vmin;line-height:1.2}'
  + '.s{margin-top:.6vmin;font-size:3vmin;font-weight:600;letter-spacing:.5vmin;color:rgba(255,255,255,.78)}'
  + '.c{display:flex;padding-right:1vmin}.c i{display:block;width:2.4vmin;height:2.4vmin;margin-left:-.5vmin;border-top:.7vmin solid var(--a);border-right:.7vmin solid var(--a);transform:rotate(45deg)}',
  '<div class="w" id="w"><div class="p"><div><div class="t" id="t"></div><div class="s" id="s"></div></div><div class="c"><i id="c0"></i><i id="c1"></i><i id="c2"></i></div></div></div>',
  'accent("#f5c451");txt("t",P.text,"未完待续",12);txt("s",P.sub,"下集更精彩",24);'
  + 'window.__obRender=(t,m)=>{$("w").style.transform="translateX("+((1-out3(t/.45))*102)+"%)";$("w").style.opacity=life(t,m,.05,.35);'
  + 'for(let i=0;i<3;i++)$("c"+i).style.opacity=.25+.75*Math.max(0,Math.sin(t*6-i*.9))};'
);

const ARROW_POINTER = dom(
  '.w{position:absolute;width:0;height:0}'
  + '.g{position:absolute;left:-1.4vmin;top:-24.6vmin;width:26vmin;height:26vmin;overflow:visible}'
  + '.m .g{left:auto;right:-1.4vmin;transform:scaleX(-1)}'
  + '.g path{fill:none;stroke-linecap:round;stroke-linejoin:round}.o{stroke:#14110f;stroke-width:10}.f{stroke:var(--a);stroke-width:5.5}'
  + '.l{position:absolute;left:20vmin;top:-32vmin;padding:1.4vmin 3vmin;border-radius:1.6vmin;background:var(--a);color:#16161a;font-size:4.6vmin;font-weight:900;white-space:nowrap;box-shadow:0 1vmin 3vmin rgba(0,0,0,.35)}'
  + '.m .l{left:auto;right:20vmin}',
  '<div class="w" id="w"><div id="mv"><svg class="g" viewBox="0 0 100 100">'
  + '<path class="o a" pathLength="1" stroke-dasharray="1" d="M92 10C72 6 30 26 8 90"/><path class="o h" d="M6 62L7 92L34 83"/>'
  + '<path class="f a" pathLength="1" stroke-dasharray="1" d="M92 10C72 6 30 26 8 90"/><path class="f h" d="M6 62L7 92L34 83"/></svg>'
  + '<div class="l" id="l"></div></div></div>',
  'accent("#ffd400");txt("l",P.text,"看这里",16);const mirror=P.from==="left";if(mirror)$("w").className="w m";'
  + '$("w").style.left=(num(P.x,.5,0,1)*100)+"%";$("w").style.top=(num(P.y,.55,0,1)*100)+"%";'
  + 'const A=document.querySelectorAll(".a"),Hd=document.querySelectorAll(".h");'
  + 'window.__obRender=(t,m)=>{const q=out3(t/.35);for(const p of A)p.style.strokeDashoffset=1-q;for(const p of Hd)p.style.opacity=t>.3?1:0;'
  + '$("l").style.transform="rotate("+(mirror?4:-4)+"deg) scale("+back((t-.05)/.3)+")";'
  + 'const bob=t>.4?Math.abs(Math.sin((t-.4)*5))*1.6:0;'
  + '$("mv").style.transform="translate("+((mirror?-1:1)*bob*.6)+"vmin,"+(-bob)+"vmin)";$("w").style.opacity=life(t,m,.05,.3)};'
);

// ───────────────────────── Atmosphere layers ─────────────────────────

const LIGHT_LEAK = canvas(
  'const A=rgb(hex(P.accentColor,"#ff8a3c"));const k=num(P.strength,1,.2,1.5);'
  + 'window.__obRender=(t,m)=>{const[W,H]=size();const L=life(t,m,.5,.5);const R=Math.max(W,H);g.globalCompositeOperation="lighter";'
  + 'for(let i=0;i<4;i++){const side=i%2?1:0;'
  + 'const x=W*(side?1.02:-.02)+Math.sin(t*.55+i*2.1)*W*.2*(side?-1:1);'
  + 'const y=H*(.15+.7*rnd(i+3))+Math.cos(t*.4+i*1.3)*H*.16;'
  + 'const r=R*(.42+.14*Math.sin(t*.7+i));const a=k*L*(.34+.16*Math.sin(t*1.3+i*1.7));'
  + 'const c=i%3===2?[255,Math.min(255,A[1]*.55+40),Math.min(255,A[2]+110)]:[A[0],Math.min(255,A[1]+rnd(i)*40),A[2]];'
  + 'const gr=g.createRadialGradient(x,y,0,x,y,r);gr.addColorStop(0,"rgba("+c.map(Math.round)+","+a.toFixed(3)+")");'
  + 'gr.addColorStop(.45,"rgba("+c.map(Math.round)+","+(a*.4).toFixed(3)+")");gr.addColorStop(1,"rgba("+c.map(Math.round)+",0)");'
  + 'g.fillStyle=gr;g.fillRect(0,0,W,H)}};'
);

const FILM_GRAIN = canvas(
  'const k=num(P.strength,1,.2,1.6);'
  + 'window.__obRender=(t,m)=>{const[W,H,U]=size();const f=Math.floor(t*24);'
  + 'const vg=g.createRadialGradient(W/2,H/2,Math.min(W,H)*.35,W/2,H/2,Math.hypot(W,H)*.62);vg.addColorStop(0,"rgba(0,0,0,0)");vg.addColorStop(1,"rgba(0,0,0,"+(.42*Math.min(1,k))+")");g.fillStyle=vg;g.fillRect(0,0,W,H);'
  + 'g.fillStyle="rgba(0,0,0,"+(.05*rnd(f+900)*k).toFixed(3)+")";g.fillRect(0,0,W,H);'
  + 'const n=Math.round(W*H/520*Math.min(1.4,k));for(let i=0;i<n;i++){const s=f*7919+i;const d=rnd(s+2)<.5;'
  + 'g.fillStyle=(d?"rgba(0,0,0,":"rgba(255,255,255,")+(.05+.13*rnd(s+3))*k+")";const z=U*(.14+.2*rnd(s+4));g.fillRect(rnd(s)*W,rnd(s+1)*H,z,z)}'
  + 'const sg=Math.floor(t*2.5);for(let i=0;i<3;i++){if(rnd(sg*31+i)<.7)continue;const x=rnd(sg*17+i+5)*W+Math.sin(t*40+i)*U*.3;'
  + 'g.fillStyle="rgba(255,255,255,"+(.07+.12*rnd(f+i))*k+")";g.fillRect(x,0,Math.max(1,U*.12),H)}'
  + 'for(let i=0;i<4;i++){if(rnd(f*13+i)<.72)continue;g.fillStyle="rgba(20,16,12,"+(.5*k)+")";g.beginPath();'
  + 'g.ellipse(rnd(f*5+i)*W,rnd(f*3+i+9)*H,U*(.3+1.1*rnd(f+i+2)),U*(.2+.7*rnd(f+i+4)),rnd(f+i)*3,0,7);g.fill()}};'
);

const SNOWFALL = canvas(
  'const A=rgb(hex(P.accentColor,"#ffffff"));const N=Math.round(90*num(P.density,1,.3,2.5));'
  + 'window.__obRender=(t,m)=>{const[W,H,U]=size();const L=life(t,m,.5,.5);'
  + 'for(let i=0;i<N;i++){const depth=rnd(i+9);const z=U*(.32+1.5*depth*depth);const sp=.07+.16*depth;'
  + 'const y=fr(rnd(i+3)+t*sp)*(H+z*6)-z*3;const x=fr(rnd(i)+.03*Math.sin(t*(.6+rnd(i+7))+i)+t*.012)*W;'
  + 'const a=L*(.45+.5*rnd(i+11));const gr=g.createRadialGradient(x,y,0,x,y,z);'
  + 'gr.addColorStop(0,"rgba("+A+","+a.toFixed(3)+")");gr.addColorStop(depth>.7?.35:.7,"rgba("+A+","+(a*.6).toFixed(3)+")");gr.addColorStop(1,"rgba("+A+",0)");'
  + 'g.fillStyle=gr;g.beginPath();g.arc(x,y,z,0,7);g.fill()}};'
);

const RAIN = canvas(
  'const A=rgb(hex(P.accentColor,"#cfe0ff"));const N=Math.round(170*num(P.density,1,.3,2.5));const slant=num(P.slant,.14,-.5,.5);'
  + 'window.__obRender=(t,m)=>{const[W,H,U]=size();const L=life(t,m,.4,.4);g.lineCap="round";'
  + 'for(let i=0;i<N;i++){const depth=rnd(i+5);const len=U*(4+10*depth);const sp=1.5+1.5*depth;'
  + 'const y=fr(rnd(i+2)+t*sp)*(H+len*2)-len;const x=fr(rnd(i)-slant*fr(rnd(i+2)+t*sp)*H/W)*W*1.2-W*.1;'
  + 'g.strokeStyle="rgba("+A+","+(L*(.12+.3*depth)).toFixed(3)+")";g.lineWidth=Math.max(1,U*(.1+.14*depth));'
  + 'g.beginPath();g.moveTo(x,y);g.lineTo(x-slant*len,y+len);g.stroke()}};'
);

const BOKEH_DUST = canvas(
  'const A=rgb(hex(P.accentColor,"#ffd27a"));const N=Math.round(38*num(P.density,1,.3,2.5));'
  + 'window.__obRender=(t,m)=>{const[W,H,U]=size();const L=life(t,m,.6,.6);g.globalCompositeOperation="lighter";'
  + 'for(let i=0;i<N;i++){const big=rnd(i+4);const r=U*(.5+6.5*big*big*big);'
  + 'const x=fr(rnd(i)+t*.012*(rnd(i+6)-.5)+.02*Math.sin(t*.5+i))*(W+r*2)-r;const y=fr(rnd(i+1)-t*(.012+.03*rnd(i+8)))*(H+r*2)-r;'
  + 'const a=L*(.16+.5*(1-big))*(.55+.45*Math.sin(t*(1+2*rnd(i+2))+i*5));'
  + 'const gr=g.createRadialGradient(x,y,0,x,y,r);gr.addColorStop(0,"rgba("+A+","+a.toFixed(3)+")");'
  + 'gr.addColorStop(.6,"rgba("+A+","+(a*.75).toFixed(3)+")");gr.addColorStop(1,"rgba("+A+",0)");g.fillStyle=gr;g.beginPath();g.arc(x,y,r,0,7);g.fill()}};'
);

const PETALS = canvas(
  'const A=rgb(hex(P.accentColor,"#ffb3c7"));const N=Math.round(34*num(P.density,1,.3,2.5));'
  + 'window.__obRender=(t,m)=>{const[W,H,U]=size();const L=life(t,m,.4,.4);'
  + 'for(let i=0;i<N;i++){const depth=rnd(i+9);const z=U*(1.3+2.6*depth);const sp=.06+.1*depth;const ph=fr(rnd(i+3)+t*sp);'
  + 'const y=ph*(H+z*4)-z*2;const x=fr(rnd(i)+.05*Math.sin(t*(.7+rnd(i+7))+i*3)+ph*.18)*(W+z*4)-z*2;'
  + 'const rot=t*(.6+1.6*rnd(i+12))*(i%2?1:-1)+i;const flip=Math.cos(t*(1.2+2*rnd(i+14))+i);'
  + 'const light=.72+.28*rnd(i+16);g.save();g.translate(x,y);g.rotate(rot);g.scale(1,.25+.75*Math.abs(flip));'
  + 'g.globalAlpha=L*(.55+.4*depth);g.fillStyle="rgb("+A.map(v=>Math.round(v*light+255*(1-light)*(flip>0?1:.4)))+")";'
  + 'g.beginPath();g.moveTo(0,-z);g.bezierCurveTo(z*.9,-z*.5,z*.7,z*.7,0,z);g.bezierCurveTo(-z*.7,z*.7,-z*.9,-z*.5,0,-z);g.fill();g.restore()}};'
);

const EMBERS = canvas(
  'const A=rgb(hex(P.accentColor,"#ff7a1a"));const N=Math.round(70*num(P.density,1,.3,2.5));'
  + 'window.__obRender=(t,m)=>{const[W,H,U]=size();const L=life(t,m,.4,.4);g.globalCompositeOperation="lighter";'
  + 'for(let i=0;i<N;i++){const sp=.1+.24*rnd(i+5);const ph=fr(rnd(i+2)+t*sp);const y=H*(1.05-ph*1.15);'
  + 'const x=(rnd(i)+.05*Math.sin(t*(1+2*rnd(i+7))+i*4)*(.3+ph)+.06*ph*(rnd(i+9)-.5))*W;'
  + 'const z=U*(.36+.9*rnd(i+11))*(1-.5*ph);const a=L*Math.pow(1-ph,1.3)*(.6+.4*Math.sin(t*(9+12*rnd(i+13))+i));'
  + 'const gr=g.createRadialGradient(x,y,0,x,y,z*3.2);gr.addColorStop(0,"rgba(255,240,200,"+a.toFixed(3)+")");'
  + 'gr.addColorStop(.22,"rgba("+A+","+(a*.85).toFixed(3)+")");gr.addColorStop(1,"rgba("+A+",0)");g.fillStyle=gr;g.beginPath();g.arc(x,y,z*3.2,0,7);g.fill()}};'
);

const HEARTS = canvas(
  'const A=rgb(hex(P.accentColor,"#ff5c8a"));const N=Math.round(16*num(P.density,1,.3,2.5));'
  + 'window.__obRender=(t,m)=>{const[W,H,U]=size();const L=life(t,m,.3,.4);'
  + 'for(let i=0;i<N;i++){const sp=.16+.16*rnd(i+5);const ph=fr(rnd(i+2)+t*sp);const z=U*(2.2+3.6*rnd(i+11));'
  + 'const y=H*(1.04-ph*.78);const x=(.08+.84*rnd(i)+.035*Math.sin(t*(1.4+rnd(i+7))+i*4))*W;'
  + 'const pop=Math.min(1,ph/.08);const s=z*(.4+.6*back(pop));const a=L*Math.min(1,ph/.05)*Math.pow(1-ph,.8);'
  + 'const light=.78+.22*rnd(i+16);g.save();g.translate(x,y);g.rotate(.3*Math.sin(t*1.3+i));g.globalAlpha=a;'
  + 'g.fillStyle="rgb("+A.map(v=>Math.round(v*light+255*(1-light)))+")";g.beginPath();g.moveTo(0,s*.9);'
  + 'g.bezierCurveTo(-s*1.5,-s*.1,-s*.8,-s*1.25,0,-s*.45);g.bezierCurveTo(s*.8,-s*1.25,s*1.5,-s*.1,0,s*.9);g.fill();'
  + 'g.globalAlpha=a*.55;g.fillStyle="#fff";g.beginPath();g.ellipse(-s*.42,-s*.42,s*.2,s*.12,-.7,0,7);g.fill();g.restore()}};'
);

const REC_VIEWFINDER = canvas(
  'const A=hex(P.accentColor,"#ff3b30");const label=str(P.label,"REC",8);const two=n=>String(n).padStart(2,"0");'
  + 'window.__obRender=(t,m)=>{const[W,H,U]=size();const L=life(t,m,.15,.15);g.globalAlpha=L;const pad=U*5,arm=U*7;'
  + 'g.strokeStyle="rgba(255,255,255,.92)";g.lineWidth=Math.max(2,U*.45);g.lineCap="square";g.shadowColor="rgba(0,0,0,.6)";g.shadowBlur=U*.8;'
  + 'for(const[cx,cy,sx,sy]of[[pad,pad,1,1],[W-pad,pad,-1,1],[pad,H-pad,1,-1],[W-pad,H-pad,-1,-1]]){g.beginPath();g.moveTo(cx+sx*arm,cy);g.lineTo(cx,cy);g.lineTo(cx,cy+sy*arm);g.stroke()}'
  + 'g.lineWidth=Math.max(1,U*.22);g.beginPath();g.moveTo(W/2-U*2.4,H/2);g.lineTo(W/2+U*2.4,H/2);g.moveTo(W/2,H/2-U*2.4);g.lineTo(W/2,H/2+U*2.4);g.stroke();'
  + 'const fy=pad+U*4.6;g.font="700 "+(U*4)+"px Menlo,Consolas,monospace";g.textBaseline="middle";g.fillStyle="#fff";'
  + 'if(fr(t*1.1)<.6){g.fillStyle=A;g.beginPath();g.arc(pad+U*4.2,fy,U*1.35,0,7);g.fill();g.fillStyle="#fff"}'
  + 'g.textAlign="left";g.fillText(label,pad+U*7,fy+U*.1);'
  + 'const fps=(m&&m.fps)||30,ff=Math.floor(fr(t)*fps+1e-6),ss=Math.floor(t)%60,mm=Math.floor(t/60)%60;'
  + 'g.textAlign="right";g.fillText("00:"+two(mm)+":"+two(ss)+":"+two(ff),W-pad-U*3,fy+U*.1);'
  + 'const bw=U*6.4,bh=U*3,bx=W-pad-U*3-bw,by=H-pad-U*4.6-bh/2;g.lineWidth=Math.max(1,U*.3);g.strokeRect(bx,by,bw,bh);g.fillRect(bx+bw,by+bh*.3,U*.6,bh*.4);'
  + 'g.fillRect(bx+U*.5,by+U*.5,(bw-U)*.72,bh-U);'
  + 'g.textAlign="left";g.font="600 "+(U*3.2)+"px Menlo,Consolas,monospace";g.fillText(str(P.info,"4K · 30FPS",18),pad+U*3,H-pad-U*4.6)};'
);

const FLARE_SWEEP = canvas(
  'const A=rgb(hex(P.accentColor,"#9fd0ff"));const yy=num(P.y,.42,0,1);'
  + 'window.__obRender=(t,m)=>{const[W,H,U]=size();const d=Math.max(.5,(m&&m.duration)||1.6);const p=c01(t/d);'
  + 'const e=p<.5?4*p*p*p:1-Math.pow(-2*p+2,3)/2;const x=W*(-.25+1.5*e),y=H*yy;const a=Math.sin(p*Math.PI);g.globalCompositeOperation="lighter";'
  + 'const sw=W*1.1,sh=U*1.1;const s=g.createLinearGradient(x-sw,0,x+sw,0);s.addColorStop(0,"rgba("+A+",0)");s.addColorStop(.5,"rgba("+A+","+(.85*a).toFixed(3)+")");s.addColorStop(1,"rgba("+A+",0)");'
  + 'for(let i=0;i<3;i++){g.fillStyle=s;g.globalAlpha=1/(i+1);g.fillRect(x-sw,y-sh*(i*2+1)/2,sw*2,sh*(i*2+1))}g.globalAlpha=1;'
  + 'const r=U*26;const c=g.createRadialGradient(x,y,0,x,y,r);c.addColorStop(0,"rgba(255,255,255,"+(.95*a).toFixed(3)+")");c.addColorStop(.12,"rgba("+A+","+(.6*a).toFixed(3)+")");c.addColorStop(1,"rgba("+A+",0)");g.fillStyle=c;g.fillRect(x-r,y-r,r*2,r*2);'
  + 'for(let i=1;i<=3;i++){const gx=W/2+(W/2-x)*(.35*i),gy=H/2+(H/2-y)*(.35*i),gr=U*(2.5+2.2*i);const o=g.createRadialGradient(gx,gy,0,gx,gy,gr);'
  + 'o.addColorStop(0,"rgba("+A+",0)");o.addColorStop(.75,"rgba("+A+","+(.16*a).toFixed(3)+")");o.addColorStop(1,"rgba("+A+",0)");g.fillStyle=o;g.beginPath();g.arc(gx,gy,gr,0,7);g.fill()}};'
);

// Reusable transparent overlays. Each draw is a pure seek, including after a backwards jump.
const card = (css, body, script) => dom(`
  *{box-sizing:border-box}
  .panel{position:absolute;color:white;background:#101820f5;border:1px solid #ffffff29;
    border-radius:4vmin;box-shadow:0 1.5vmin 4vmin #06101f40;font-variant-numeric:tabular-nums}
  .line{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  ${css}`, body, 'window.__obPure=true;' + script);

const GROWTH_CARD = card(`
  .panel{left:9%;top:18%;width:64vmin;padding:4.4vmin}
  #label{font-size:3.8vmin;font-weight:600;color:#c4d0dc}
  #amount{font-size:9vmin;line-height:1.28;font-weight:800;letter-spacing:-.3vmin;margin:1.1vmin 0 3vmin}
  .rail{height:1.25vmin;border-radius:1vmin;overflow:hidden;background:#ffffff24}
  #fill{height:100%;background:var(--a);transform-origin:left;border-radius:inherit}
  #unit{color:var(--a);font-size:5vmin;margin-left:1vmin}`,
  '<div class="panel" id="card"><div class="line" id="label"></div><div class="line" id="amount"><span id="value"></span><span id="unit"></span></div><div class="rail"><div id="fill"></div></div></div>', `
  accent('#56e0bf');
  txt('label',P.label,'完成进度');
  $('unit').textContent=str(P.unit ?? '%','',8);
  const from=num(P.from,0,-1e9,1e9), to=num(P.to,86,-1e9,1e9), digits=Math.round(num(P.decimals,0,0,3));
  const format=v=>v.toFixed(digits);
  const u=Math.min(innerWidth,innerHeight)/100;
  const longest=[from,to].map(format).sort((a,b)=>b.length-a.length)[0];
  const space=54*u-window.ob.measureText($('unit').textContent,'800 '+5*u+'px '+getComputedStyle(document.body).fontFamily).width;
  $('value').style.fontSize=window.ob.fitText(longest,{maxWidth:space,maxFontSize:9*u,minFontSize:2.5*u,fontWeight:800})+'px';
  window.__obRender=(t,m)=>{
    const p=out3((t/m.duration-.06)/.64);
    $('value').textContent=format(from+(to-from)*p);
    $('fill').style.transform='scaleX('+p+')';
    $('card').style.opacity=life(t,m);
    $('card').style.transform='translateY('+((1-out3(t/.38))*5)+'vmin)';
  };`);

const STEP_LIST = card(`
  .panel{left:9%;top:18%;width:73vmin;padding:3.5vmin}
  #heading{font-size:3.6vmin;color:var(--a);font-weight:700;margin:0 2vmin 2vmin}
  .row{display:flex;align-items:center;gap:2.5vmin;padding:1.4vmin 2vmin;border-radius:2vmin;font-size:4vmin;font-weight:600;color:#9baab9}
  b{flex:none;border-radius:50%;width:6.5vmin;text-align:center;line-height:6.5vmin;font-size:3.5vmin;background:#ffffff16}
  .active{background:var(--a);color:#101820}.active b{background:#101820;color:white}.done b{color:var(--a)}`,
  '<div class="panel" id="card"><div id="heading" class="line"></div><div id="steps"></div></div>', `
  accent('#91ecc4');txt('heading',P.title,'操作步骤');
  const items=Array.isArray(P.items)&&P.items.length?P.items.slice(0,5):['选择素材','调整节奏','检查成片'];
  const rows=items.map(item=>{
    const row=document.createElement('div'),n=document.createElement('b'),label=document.createElement('span');
    label.className='line';label.textContent=str(item,'',42);
    row.append(n,label);$('steps').append(row);return row;
  });
  window.__obRender=(t,m)=>{
    const progress=c01((t/m.duration-.08)/.84);
    const active=Math.min(rows.length-1,Math.floor(progress*rows.length));
    $('card').style.opacity=life(t,m);
    rows.forEach((row,i)=>{
      row.className='row '+(i===active?'active':i<active?'done':'');
      row.firstChild.textContent=i<active?'✓':String(i+1);
      row.style.transform='translateX('+(-4*(1-out3(t/.28-i*.12)))+'vmin)';
    });
  };`);

const NOTICE = card(`
  .panel{top:16%;left:50%;display:flex;gap:3vmin;align-items:center;width:76vmin;padding:3.5vmin;
    background:#f9fafdf7;color:#152034}
  .icon{flex:none;display:grid;place-items:center;width:10vmin;height:10vmin;background:var(--a);border-radius:3vmin}
  .copy{flex:1;min-width:0}.head{display:flex;justify-content:space-between;gap:2vmin;align-items:center}
  #sender{font-size:3.6vmin;font-weight:750}#when{font-size:3vmin;color:#586579;max-width:40%}
  #body{font-size:4vmin;line-height:1.45;margin-top:.7vmin;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}`,
  '<div id="card" class="panel"><div class="icon"><svg width="68%" viewBox="0 0 24 24"><path fill="white" d="M3 4h18v13H10l-5 4v-4H3Z"/><path stroke="var(--a)" stroke-width="2" d="M7 9h10m-10 4h6"/></svg></div><div class="copy"><div class="head"><span class="line" id="sender"></span><span class="line" id="when"></span></div><div id="body"></div></div></div>', `
  accent('#3566df');txt('sender',P.sender,'新消息');txt('when',P.time,'刚刚',14);txt('body',P.text,'我到楼下了。',80);
  window.__obRender=(t,m)=>{
    const p=window.ob.spring({t,config:{stiffness:200,damping:22}});
    const exit=1-c01((m.duration-t)/.26);
    $('card').style.opacity=life(t,m,.16,.26);
    $('card').style.transform='translate(-50%,'+(-48*(1-p)-8*exit)+'vmin)';
  };`);

const COMMENTS = card(`
  .comment{position:absolute;left:0;font-weight:700;font-size:4.4vmin;line-height:1.4;white-space:nowrap;
    padding:1vmin 3vmin;border-radius:8vmin;color:white;background:#111928d9;text-shadow:0 .2vmin .6vmin #0008}
  .comment:first-child{color:var(--a);border:1px solid var(--a)}`,
  '<div id="stream"></div>', `
  accent('#ffe079');
  const messages=Array.isArray(P.messages)&&P.messages.length?P.messages.slice(0,6):['注意左边！','等一下','原来是这样'];
  const lines=messages.map((text,i)=>{
    const node=document.createElement('div');node.className='comment';node.textContent=str(text,'',24);
    node.style.top=(16+i*9)+'%';$('stream').append(node);return node;
  });
  window.__obRender=(t,m)=>{
    lines.forEach((node,i)=>{
      const u=t/m.duration;
      const p=c01((u-.24*i/lines.length)/.76);
      node.style.transform='translateX('+(innerWidth-(innerWidth+node.offsetWidth)*p)+'px)';
      node.style.opacity=Math.min(1,p*14,(1-p)*14);
    });
  };`);

const CUT_WIPE = card(`
  #bar{position:absolute;inset:0 -28%;background:var(--a);transform:skewX(-7deg)}
  #bar:after{content:"";position:absolute;top:0;bottom:0;right:0;width:5vmin;background:var(--edge)}`,
  '<div id="bar"></div>', `
  accent('#142d52');document.documentElement.style.setProperty('--edge',hex(P.edgeColor,'#59dfc8'));
  window.__obRender=(t,m)=>{
    const p=t/m.duration;
    const x=window.ob.interpolate(p,[0,.46,.54,1],[-110,0,0,110]);
    $('bar').style.transform='translateX('+(P.direction==='left'?-x:x)+'%) skewX(-7deg)';
  };`);

// ───────────────────────── Catalogue ─────────────────────────

const lut = (id, name, description, tags, intensity, lutRecipe) => ({
  id, kind: 'lut', name, description, tags: [...tags, 'lut'], format: 'cube', entry: 'asset.cube',
  defaults: { intensity }, lutRecipe: { size: 17, ...lutRecipe }
});

const motion = (kind, id, name, description, tags, defaults, params, html) => ({
  id, kind, name, description, tags, format: 'web_motion', entry: 'index.html', defaults, params, html
});

const fx = (id, name, description, tags, fxPreset) => ({
  id, kind: 'fx_preset', name, description, tags, format: 'vfx_stack', entry: 'manifest.json', fxPreset
});

export const MORE_BUILTIN_PACKS = [
  lut('builtin-noir-cold-lut', '悬疑冷夜 3D LUT', '压低饱和、阴影偏蓝的冷峻夜色，适合悬疑、刑侦与复仇线短剧',
    ['短剧', '悬疑', '冷调', '夜戏'], 0.9,
    { title: 'OB Noir Cold', contrast: 1.14, saturation: 0.72, brightness: -0.03, gamma: 0.94, temperature: -0.22, shadowTint: [-0.04, 0, 0.07], highlightTint: [-0.02, 0.01, 0.03], fadeBlack: 0.015 }),
  lut('builtin-ancient-ink-lut', '古风青黛 3D LUT', '低饱和青绿暗部配暖白高光，带轻微褪黑，适合古装、仙侠与武侠',
    ['短剧', '古风', '仙侠', '武侠'], 0.85,
    { title: 'OB Ancient Ink', contrast: 1.05, saturation: 0.78, gamma: 1.02, temperature: -0.04, shadowTint: [-0.05, 0.03, 0.03], highlightTint: [0.05, 0.04, -0.02], fadeBlack: 0.05 }),
  lut('builtin-sweet-cream-lut', '甜宠奶油 3D LUT', '提亮肤色、柔化反差的暖粉奶油调，适合甜宠、恋爱与校园',
    ['短剧', '甜宠', '恋爱', '暖调', '人像'], 0.85,
    { title: 'OB Sweet Cream', contrast: 0.94, saturation: 1.05, brightness: 0.03, gamma: 1.1, temperature: 0.1, tint: 0.12, shadowTint: [0.04, 0.01, 0.02], highlightTint: [0.04, 0.02, 0], fadeBlack: 0.06 }),
  lut('builtin-urban-crisp-lut', '都市清透 3D LUT', '干净利落的微冷通透感，适合都市、职场与霸总题材，也适合口播',
    ['短剧', '都市', '霸总', '口播', '通透'], 0.8,
    { title: 'OB Urban Crisp', contrast: 1.1, saturation: 1.06, gamma: 1.03, temperature: -0.08, shadowTint: [-0.02, 0, 0.03], highlightTint: [0.01, 0.01, 0.02] }),
  lut('builtin-hk-retro-lut', '港风霓虹 3D LUT', '暖红高光配青绿暗部的复古港片味，适合年代戏、夜市与街头',
    ['短剧', '港风', '复古', '年代', 'mv'], 0.85,
    { title: 'OB HK Retro', contrast: 1.1, saturation: 1.12, gamma: 0.98, temperature: 0.1, tint: 0.15, shadowTint: [-0.04, 0.05, 0.02], highlightTint: [0.1, 0.02, -0.02], fadeBlack: 0.05 }),
  lut('builtin-japan-airy-lut', '日系清新 3D LUT', '高亮低反差、略带青绿的空气感，适合 Vlog、探店与日常记录',
    ['vlog', '探店', '日系', '清新', '人像'], 0.8,
    { title: 'OB Japan Airy', contrast: 0.9, saturation: 0.88, brightness: 0.04, gamma: 1.14, temperature: -0.06, tint: -0.1, shadowTint: [-0.01, 0.03, 0.04], highlightTint: [0, 0.02, 0.01], fadeBlack: 0.08 }),
  lut('builtin-wasteland-lut', '末日废土 3D LUT', '高反差低饱和的枯黄漂白感，适合末世、战争与硬核动作',
    ['短剧', '末世', '战争', '动作', 'game_ad'], 0.9,
    { title: 'OB Wasteland', contrast: 1.22, saturation: 0.58, gamma: 0.95, temperature: 0.2, shadowTint: [0.02, 0.01, -0.04], highlightTint: [0.06, 0.04, -0.06], fadeBlack: 0.02 }),
  lut('builtin-memory-sepia-lut', '回忆旧照 3D LUT', '大幅褪色的暖棕旧照片质感，用于回忆、闪回与年代片段',
    ['短剧', '回忆', '闪回', '怀旧', '年代'], 0.85,
    { title: 'OB Memory Sepia', contrast: 0.96, saturation: 0.35, brightness: 0.02, gamma: 1.06, temperature: 0.3, shadowTint: [0.04, 0.02, -0.03], highlightTint: [0.06, 0.04, -0.04], fadeBlack: 0.1 }),
  lut('builtin-moonlight-lut', '月光夜戏 3D LUT', '把白天素材压成蓝调月夜，适合夜戏补救与梦境段落',
    ['短剧', '夜戏', '月光', '梦境', '冷调'], 0.8,
    { title: 'OB Moonlight', contrast: 1.1, saturation: 0.6, brightness: -0.1, gamma: 0.82, temperature: -0.45, shadowTint: [-0.03, 0, 0.08], highlightTint: [-0.04, 0, 0.06] }),
  lut('builtin-horror-green-lut', '惊悚幽绿 3D LUT', '阴冷发绿的病态暗调，适合惊悚、灵异与密室',
    ['短剧', '惊悚', '灵异', '恐怖'], 0.85,
    { title: 'OB Horror Green', contrast: 1.16, saturation: 0.66, brightness: -0.03, gamma: 0.9, temperature: -0.08, tint: -0.3, shadowTint: [-0.04, 0.05, 0.02], highlightTint: [-0.02, 0.03, -0.02] }),
  lut('builtin-black-gold-lut', '黑金质感 3D LUT', '深黑暗部配金色高光的高级感，适合品牌片、豪门戏与产品特写',
    ['品牌', '豪门', '质感', 'ecommerce', 'cinematic'], 0.85,
    { title: 'OB Black Gold', contrast: 1.2, saturation: 0.7, brightness: -0.02, gamma: 0.92, temperature: 0.12, shadowTint: [-0.02, -0.01, 0.02], highlightTint: [0.1, 0.06, -0.08] }),
  lut('builtin-food-fresh-lut', '美食鲜亮 3D LUT', '提亮并加暖的高饱和色，让食物与商品更有食欲和光泽',
    ['美食', '探店', 'ecommerce', '带货', '鲜亮'], 0.8,
    { title: 'OB Food Fresh', contrast: 1.08, saturation: 1.26, brightness: 0.02, gamma: 1.05, temperature: 0.12, shadowTint: [0.01, 0, -0.01], highlightTint: [0.04, 0.02, -0.03] }),
  lut('builtin-mono-film-lut', '黑白胶片 3D LUT', '带轻微褪黑的高反差黑白，适合纪实、人物特写与情绪段落',
    ['黑白', '纪实', '人物', 'cinematic', 'mv'], 1,
    { title: 'OB Mono Film', contrast: 1.2, saturation: 0, gamma: 0.98, fadeBlack: 0.03 }),

  motion('sticker', 'builtin-growth-card', '指标增长卡', '数字从起点滚动到终值，色条表示动画进度。可设单位和小数位。',
    ['指标', '增长', '数据', '数字', '进度', '口播'], { duration: 3, opacity: 1 },
    { label: '完成进度', from: 0, to: 86, unit: '%', decimals: 0, accentColor: '#56e0bf' }, GROWTH_CARD),
  motion('sticker', 'builtin-step-list', '分步高亮清单', '一至五项按时长均分，当前项高亮，已讲完的步骤打勾。',
    ['清单', '教程', '步骤', '高亮', '知识', '口播'], { duration: 6, opacity: 1 },
    { title: '操作步骤', items: ['选择素材', '调整节奏', '检查成片'], accentColor: '#91ecc4' }, STEP_LIST),
  motion('sticker', 'builtin-notification', '消息通知条', '顶部弹入一条消息，显示发送人、时间和两行正文。',
    ['社交', '聊天', '通知', '消息', '短剧'], { duration: 3, opacity: 1 },
    { sender: '新消息', time: '刚刚', text: '我到楼下了。', accentColor: '#3566df' }, NOTICE),
  motion('sticker', 'builtin-danmaku', '分行滚动弹幕', '一至六条短评论分行错峰飘过，第一条重点着色。',
    ['社交', '弹幕', '评论', '直播', '综艺'], { duration: 5, opacity: 1 },
    { messages: ['注意左边！', '等一下', '原来是这样'], accentColor: '#ffe079' }, COMMENTS),
  motion('overlay_fx', 'builtin-cut-wipe', '斜切转场遮罩', '双色斜边横扫，中点完全遮住画面。把动效中点对齐剪辑切点。',
    ['转场', '遮罩', '转场遮罩', '擦除', '切点'], { duration: 1, blend: 'normal', opacity: 1 },
    { accentColor: '#142d52', edgeColor: '#59dfc8', direction: 'right' }, CUT_WIPE),
  motion('sticker', 'builtin-name-lower-third', '人物介绍条', '角色首次出场时的姓名与身份条，色条先起、文字滑入，可放左侧或右侧',
    ['短剧', '人物', '介绍', '姓名条', '口播'], { duration: 3.5, opacity: 1 },
    { name: '陆沉', title: '陆氏集团 · 总裁', accentColor: '#f5c451', side: 'left' }, NAME_LOWER_THIRD),
  motion('sticker', 'builtin-location-stamp', '时间地点打字条', '左上角逐字打出时间或地点，下方带一行补充信息，用于转场与时间跳跃',
    ['短剧', '时间', '地点', '转场', '打字机'], { duration: 3.5, opacity: 1 },
    { text: '三年后 · 江城', sub: '凌晨 02:17', accentColor: '#ffffff' }, LOCATION_STAMP),
  motion('sticker', 'builtin-shock-word', '情绪爆炸大字', '带爆炸底板的漫画式大字，砸入后轻微震动，用于震惊、打脸与反转瞬间',
    ['短剧', '情绪', '反转', '花字', '综艺'], { duration: 1.8, opacity: 1 },
    { text: '震惊', accentColor: '#ffd400', x: 0.5, y: 0.38 }, SHOCK_WORD),
  motion('sticker', 'builtin-follow-cta', '关注引导按钮', '底部弹出的关注按钮，自动演示一次点击并变为已勾选，用于片尾引导',
    ['片尾', '关注', '引导', 'cta', '短剧'], { duration: 3, opacity: 1 },
    { text: '点关注 看下集', accentColor: '#ff2d55' }, FOLLOW_CTA),
  motion('sticker', 'builtin-price-tag', '到手价标签', '白底价格卡弹出，数字从原价滚动到到手价，原价带划线',
    ['ecommerce', '带货', '价格', '促销'], { duration: 3, opacity: 1 },
    { label: '限时到手价', unit: '¥', price: '99', original: '199', accentColor: '#ff3b30' }, PRICE_TAG),
  motion('sticker', 'builtin-thought-bubble', '内心独白气泡', '带小圆点尾巴的想法气泡，轻微浮动，用于角色内心 OS 与吐槽',
    ['短剧', '内心', '独白', '气泡', '搞笑'], { duration: 3, opacity: 1 },
    { text: '他怎么会在这里？', accentColor: '#ffffff', textColor: '#16161a', side: 'right' }, THOUGHT_BUBBLE),
  motion('sticker', 'builtin-episode-title', '分集标题', '集数与本集标题居中展开，字距收拢并由虚变实，用于每集开场',
    ['短剧', '片头', '集数', '标题'], { duration: 3, opacity: 1 },
    { episode: '第 3 集', title: '真相浮出水面', accentColor: '#f5c451' }, EPISODE_TITLE),
  motion('sticker', 'builtin-to-be-continued', '未完待续角标', '右下角滑入的悬念收尾条，箭头依次闪动，用于每集结尾钩子',
    ['短剧', '片尾', '悬念', '下集预告'], { duration: 3, opacity: 1 },
    { text: '未完待续', sub: '下集更精彩', accentColor: '#f5c451' }, TO_BE_CONTINUED),
  motion('sticker', 'builtin-arrow-pointer', '手绘箭头标注', '手绘箭头画出后指向画面某处并轻跳，附一个文字标签，用于教程与卖点指示',
    ['教程', '标注', '箭头', 'ecommerce', '口播'], { duration: 2.5, opacity: 1 },
    { text: '看这里', accentColor: '#ffd400', x: 0.5, y: 0.55, from: 'right' }, ARROW_POINTER),

  motion('overlay_fx', 'builtin-light-leak', '暖色漏光叠层', '橙红漏光在画面两侧缓慢游移，给回忆、旅行与抒情段落加一层胶片暖意',
    ['漏光', '胶片', '回忆', 'vlog', 'mv'], { duration: 4, blend: 'screen', opacity: 0.9 },
    { accentColor: '#ff8a3c', strength: 1 }, LIGHT_LEAK),
  motion('overlay_fx', 'builtin-film-grain', '胶片颗粒与划痕', '跳动的颗粒、竖向划痕、尘点与暗角，叠在画面上模拟老胶片放映',
    ['胶片', '颗粒', '复古', '回忆', '年代'], { duration: 4, blend: 'normal', opacity: 1 },
    { strength: 1 }, FILM_GRAIN),
  motion('overlay_fx', 'builtin-snowfall', '飘雪叠层', '远近三层雪花缓缓飘落，近处带虚化，适合冬景、离别与古风',
    ['雪', '下雪', '冬天', '氛围', '古风', '短剧'], { duration: 4, blend: 'normal', opacity: 1 },
    { accentColor: '#ffffff', density: 1 }, SNOWFALL),
  motion('overlay_fx', 'builtin-rain', '雨丝叠层', '带斜度的密集雨丝，可调密度与倾斜，适合雨夜、分手与悬疑',
    ['雨', '下雨', '雨夜', '氛围', '悬疑', '短剧'], { duration: 4, blend: 'normal', opacity: 0.9 },
    { accentColor: '#cfe0ff', density: 1, slant: 0.14 }, RAIN),
  motion('overlay_fx', 'builtin-bokeh-dust', '浮尘光斑叠层', '金色虚化光斑与微尘缓慢上浮闪烁，适合逆光、梦境与温情段落',
    ['光斑', '梦境', '温情', '氛围', 'mv'], { duration: 4, blend: 'screen', opacity: 0.9 },
    { accentColor: '#ffd27a', density: 1 }, BOKEH_DUST),
  motion('overlay_fx', 'builtin-petals', '花瓣飘落叠层', '带翻转的花瓣斜向飘落，默认樱粉，可改色做桃花或落叶',
    ['花瓣', '古风', '甜宠', '浪漫', '氛围'], { duration: 4, blend: 'normal', opacity: 1 },
    { accentColor: '#ffb3c7', density: 1 }, PETALS),
  motion('overlay_fx', 'builtin-embers', '火星余烬叠层', '闪烁的火星自下而上飘散变淡，适合战场、篝火与热血场面',
    ['火星', '战争', '热血', '氛围', 'game_ad'], { duration: 4, blend: 'screen', opacity: 1 },
    { accentColor: '#ff7a1a', density: 1 }, EMBERS),
  motion('overlay_fx', 'builtin-hearts', '心动爱心叠层', '爱心从下方冒出并摇摆上升，适合甜宠心动、告白与直播氛围',
    ['爱心', '甜宠', '心动', '恋爱', '氛围'], { duration: 4, blend: 'normal', opacity: 0.95 },
    { accentColor: '#ff5c8a', density: 1 }, HEARTS),
  motion('overlay_fx', 'builtin-rec-viewfinder', '取景器录制框', '四角取景框、闪烁录制点与走动的时间码，适合偷拍视角、监控与 Vlog 开场',
    ['取景器', '监控', 'vlog', '伪纪录', '悬疑'], { duration: 4, blend: 'normal', opacity: 1 },
    { label: 'REC', info: '4K · 30FPS', accentColor: '#ff3b30' }, REC_VIEWFINDER),
  motion('overlay_fx', 'builtin-flare-sweep', '镜头光晕横扫', '一道宽银幕光晕从左扫到右，带鬼影光斑，适合标题出现与转场提气',
    ['光晕', '转场', '标题', 'cinematic', 'mv'], { duration: 1.6, blend: 'screen', opacity: 1 },
    { accentColor: '#9fd0ff', y: 0.42 }, FLARE_SWEEP),

  fx('builtin-twist-sting-pack', '反转惊雷套包', '黑闪顿挫接色差与震动，镜头猛推，套在反转、揭穿与打脸的那一镜',
    ['短剧', '反转', '打脸', '冲击'],
    { cameraMotion: 'punch_in', vfx: [
      { type: 'flash_black', intensity: 0.9, start: 0, end: 0.2 },
      { type: 'chromatic', intensity: 0.7, start: 0.08, end: 0.5 },
      { type: 'shake', intensity: 0.55, frequency: 20, start: 0.1, end: 0.6 }
    ] }),
  fx('builtin-fight-impact-pack', '打斗命中套包', '子弹时间慢放配命中闪白、弹缩与震动，套在出拳、挥剑与撞击的命中镜',
    ['短剧', '打斗', '动作', '武侠', '冲击'],
    { speedCurve: { preset: 'bullet' }, vfx: [
      { type: 'flash_white', intensity: 0.7, start: 0, end: 0.22 },
      { type: 'impact_zoom', intensity: 0.85, start: 0, end: 0.4 },
      { type: 'shake', intensity: 0.8, frequency: 22, start: 0, end: 0.45 }
    ] }),
  fx('builtin-flashback-pack', '回忆闪回套包', '闪白入场后短暂虚焦，全程暗角与缓推，把单个镜头标记为回忆',
    ['短剧', '回忆', '闪回', '情绪'],
    { transitionIn: { type: 'fadewhite', duration: 0.5 }, cameraMotion: 'zoom_in', vfx: [
      { type: 'blur_in', intensity: 0.45, start: 0, end: 0.35 },
      { type: 'vignette_pulse', intensity: 0.6 }
    ] }),
  fx('builtin-heartbeat-slowmo-pack', '心动慢镜套包', '丝滑慢放配缓推与柔和暗角，套在对视、牵手与初见',
    ['短剧', '甜宠', '心动', '慢镜'],
    { speedCurve: { preset: 'smooth_slow' }, cameraMotion: 'zoom_in', vfx: [
      { type: 'vignette_pulse', intensity: 0.35 }
    ] }),
  fx('builtin-cinematic-open-pack', '电影感开场套包', '黑场淡入、宽银幕黑边与缓推镜，配自然电影调色，用于开场定调',
    ['短剧', '开场', 'cinematic', '宽银幕'],
    { grade: 'natural_film', transitionIn: { type: 'fadeblack', duration: 0.6 }, cameraMotion: 'zoom_in', vfx: [
      { type: 'letterbox', intensity: 0.6 },
      { type: 'blur_in', intensity: 0.4, start: 0, end: 0.4 }
    ] }),
  fx('builtin-cliffhanger-pack', '结尾悬念套包', '尾段加速冲向定格，暗角压紧、黑边收拢并以虚焦退场，用于每集最后一镜',
    ['短剧', '片尾', '悬念', '钩子'],
    { speedCurve: { preset: 'jump_out' }, cameraMotion: 'zoom_in', vfx: [
      { type: 'vignette_pulse', intensity: 0.8 },
      { type: 'letterbox', intensity: 0.5 },
      { type: 'blur_out', intensity: 0.5 }
    ] }),
  fx('builtin-talk-emphasis-pack', '口播重点推近套包', '说到关键句时轻推一下镜头并微弹，不改色不变速，适合口播与访谈',
    ['口播', '访谈', '强调', '知识'],
    { cameraMotion: 'punch_in', vfx: [
      { type: 'impact_zoom', intensity: 0.3, start: 0, end: 0.3 }
    ] }),
  fx('builtin-beat-cut-pack', '卡点快切套包', '动感模糊切入配一瞬色差，套在踩拍的每一刀上，适合混剪与 MV',
    ['mv', '混剪', '卡点', '快切'],
    { transitionIn: { type: 'hblur', duration: 0.2 }, vfx: [
      { type: 'blur_pulse', intensity: 0.4, start: 0, end: 0.12 },
      { type: 'chromatic', intensity: 0.5, start: 0, end: 0.2 }
    ] }),
  fx('builtin-vhs-retro-pack', '复古录像带套包', '录像带噪点、偏色与暗角，开头带一下故障撕裂，适合千禧年代与家庭录像感',
    ['复古', '录像带', '年代', 'mv', 'vlog'],
    { vfx: [
      { type: 'retro_vhs', intensity: 0.7 },
      { type: 'glitch', intensity: 0.4, frequency: 12, start: 0, end: 0.4 }
    ] }),
  fx('builtin-mono-doc-pack', '黑白纪实套包', '高反差黑白配宽银幕黑边与手持呼吸感，适合人物独白、采访与纪实段落',
    ['黑白', '纪实', '采访', '人物', 'cinematic'],
    { cameraMotion: 'handheld_drift', vfx: [
      { type: 'bw_contrast', intensity: 0.6 },
      { type: 'letterbox', intensity: 0.5 }
    ] })
];
