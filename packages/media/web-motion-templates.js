// Deterministic frame-driven Web Motion HTML templates and sandboxed clock bridge.
// Every built-in template implements window.__obRender(t, meta); custom_html also supports standard CSS @keyframes / WAAPI.

import {brandHtml,BRAND_TEMPLATES} from './brand-motion.js';
export const WEB_MOTION_TEMPLATES = [
  ...BRAND_TEMPLATES,
  'title_card',
  'chapter_card',
  'chat_bubble',
  'countdown',
  'kinetic_title',
  'feature_showcase',
  'metric_counter',
  'lower_third_callout',
  'custom_html'
];

export const WEB_MOTION_THEMES = {
  midnight: {
    bg1: [10, 18, 42], bg2: [3, 6, 16], accent: [96, 165, 250],
    text: '#f8fafc', muted: '#94a3b8', surface: 'rgba(15, 23, 42, 0.78)', border: 'rgba(148, 163, 184, 0.24)',
    cssBg: 'radial-gradient(circle at 25% 20%, #172554 0%, #0a122a 42%, #030610 100%)', cssAccent: '#60a5fa'
  },
  amber_noir: {
    bg1: [34, 22, 12], bg2: [8, 8, 12], accent: [245, 158, 11],
    text: '#fef3c7', muted: '#d6d3d1', surface: 'rgba(28, 19, 12, 0.82)', border: 'rgba(245, 158, 11, 0.28)',
    cssBg: 'radial-gradient(circle at 20% 25%, #3b2210 0%, #1a110a 48%, #08080c 100%)', cssAccent: '#f59e0b'
  },
  crimson_alert: {
    bg1: [48, 10, 18], bg2: [10, 4, 8], accent: [239, 68, 68],
    text: '#fef2f2', muted: '#fca5a5', surface: 'rgba(42, 10, 16, 0.84)', border: 'rgba(239, 68, 68, 0.34)',
    cssBg: 'radial-gradient(circle at 30% 20%, #52111d 0%, #24070e 50%, #0a0408 100%)', cssAccent: '#ef4444'
  },
  clean_paper: {
    bg1: [244, 241, 234], bg2: [226, 221, 212], accent: [24, 24, 27],
    text: '#18181b', muted: '#52525b', surface: 'rgba(255, 255, 255, 0.86)', border: 'rgba(24, 24, 27, 0.14)',
    cssBg: 'linear-gradient(160deg, #f7f4ee 0%, #e6e0d6 100%)', cssAccent: '#18181b', replyText: '#fafafa'
  },
  apple_light: {
    bg1: [248, 250, 252], bg2: [226, 232, 240], accent: [37, 99, 235],
    text: '#0f172a', muted: '#475569', surface: 'rgba(255, 255, 255, 0.90)', border: 'rgba(15, 23, 42, 0.10)',
    cssBg: 'radial-gradient(circle at 20% 15%, #ffffff 0%, #f1f5f9 55%, #e2e8f0 100%)', cssAccent: '#2563eb'
  },
  terminal_dark: {
    bg1: [8, 14, 18], bg2: [3, 6, 8], accent: [34, 197, 94],
    text: '#ecfdf5', muted: '#86efac', surface: 'rgba(9, 17, 22, 0.88)', border: 'rgba(34, 197, 94, 0.32)',
    cssBg: 'radial-gradient(circle at 75% 20%, #0b2418 0%, #080e12 52%, #030608 100%)', cssAccent: '#22c55e'
  }
};

export const STRICT_CSP_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;">`;

const escapeHtml = s => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

// Safe JSON serialization for embedding inside <script> tags.
const safeJson = obj => JSON.stringify(obj ?? null).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');

/**
 * Inject CSP sandbox meta + deterministic time controller (window.__obStep) into any HTML document.
 * Works for both built-in templates (window.__obRender) and arbitrary custom_html using CSS @keyframes / WAAPI.
 */
export function wrapMotionDocument(html, { meta, assets = {}, transparent = false } = {}) {
  const bootstrap = `${STRICT_CSP_META}<script>
(function(){
  window.__obMeta = ${safeJson(meta)};
  window.__obAssets = ${safeJson(assets)};
  const start = window.__obMeta?.startSeconds || 0;
  let __nowMs = start * 1000;
  try { performance.now = () => __nowMs; } catch {}
  window.__obStep = async function(t, localTime = t - start) {
    __nowMs = t * 1000;
    window.__obMeta.localTime = localTime;
    const root = document.documentElement;
    if (root) {
      root.style.setProperty('--ob-t', String(t));
      root.style.setProperty('--ob-progress', String(window.__obMeta?.duration ? Math.min(1, Math.max(0, localTime / window.__obMeta.duration)) : 0));
    }
    if (typeof window.__obRender === 'function') {
      await window.__obRender(t, window.__obMeta);
      return true;
    }
    if (typeof document.getAnimations === 'function') {
      for (const anim of document.getAnimations({ subtree: true })) {
        try {
          anim.pause();
          anim.currentTime = t * 1000;
        } catch {}
      }
    }
    return true;
  };
})();
</script>${transparent ? '<style>html,body{background:transparent !important;}</style>' : ''}`;

  const raw = String(html || '');
  if (/<head[^>]*>/i.test(raw)) {
    return raw.replace(/<head[^>]*>/i, m => m + bootstrap);
  }
  if (/<html[^>]*>/i.test(raw)) {
    return raw.replace(/<html[^>]*>/i, m => m + '<head>' + bootstrap + '</head>');
  }
  return `<!doctype html><html><head><meta charset="utf-8">${bootstrap}</head><body>${raw}</body></html>`;
}

export function buildWebMotionHtml(spec = {}, format = { width: 1080, height: 1920 }) {
  if (BRAND_TEMPLATES.includes(spec.template)) return brandHtml(spec,format);
  if (spec.template === 'custom_html' && typeof spec.html === 'string' && spec.html.trim()) {
    return spec.html;
  }
  const theme = WEB_MOTION_THEMES[spec.theme] ?? WEB_MOTION_THEMES.midnight;
  const tpl = WEB_MOTION_TEMPLATES.includes(spec.template) ? spec.template : 'title_card';
  const transparent = Boolean(spec.transparent ?? (tpl === 'lower_third_callout'));
  const title = escapeHtml(spec.title || 'OpenBacklot');
  const subtitle = escapeHtml(spec.subtitle || '');
  const lines = Array.isArray(spec.lines) ? spec.lines : [];
  const unit = Math.min(format.width, format.height);

  const baseCss = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${format.width}px; height: ${format.height}px; overflow: hidden;
      background: ${transparent ? 'transparent' : theme.cssBg};
      color: ${theme.text};
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .stage { position: relative; width: 100%; height: 100%; display: flex; flex-direction: column; justify-content: center; align-items: center; padding: 9%; }
    .glow { position: absolute; width: 62%; aspect-ratio: 1; border-radius: 50%; background: radial-gradient(circle, ${theme.cssAccent}36 0%, transparent 70%); top: 18%; left: 19%; filter: blur(36px); pointer-events: none; }
    .bar { width: ${Math.round(unit * 0.09)}px; height: ${Math.max(4, Math.round(unit * 0.006))}px; border-radius: 999px; background: ${theme.cssAccent}; margin-bottom: ${Math.round(unit * 0.028)}px; transform-origin: left center; }
    h1 { font-size: ${Math.round(unit * 0.082)}px; line-height: 1.22; font-weight: 800; text-align: center; letter-spacing: 0.02em; z-index: 1; }
    p.sub { margin-top: ${Math.round(unit * 0.022)}px; font-size: ${Math.round(unit * 0.038)}px; line-height: 1.5; color: ${theme.muted}; text-align: center; max-width: 86%; z-index: 1; }
  `;

  const helpersJs = `
    const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
    const easeOut=p=>1-Math.pow(1-clamp(p,0,1),3);
    const easeBack=p=>{const c1=1.70158,c3=c1+1,x=clamp(p,0,1);return 1+c3*Math.pow(x-1,3)+c1*Math.pow(x-1,2);};
    const fadeEnv=(t,dur)=>Math.min(easeOut(t/0.35), easeOut((dur-t)/0.38));
  `;

  if (tpl === 'chapter_card') {
    return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}
      .stage { align-items: flex-start; padding: 13%; }
      h1 { text-align: left; font-size: ${Math.round(unit * 0.078)}px; }
      p.sub { text-align: left; }
      .kicker { font-size: ${Math.round(unit * 0.026)}px; letter-spacing: 0.22em; text-transform: uppercase; color: ${theme.cssAccent}; margin-bottom: ${Math.round(unit * 0.02)}px; font-weight: 700; z-index: 1; }
    </style></head><body><div class="stage"><div class="glow" id="g"></div><div class="kicker" id="k">${escapeHtml(spec.kicker || 'CHAPTER')}</div><div class="bar" id="b"></div><h1 id="t">${title}</h1>${subtitle ? `<p class="sub" id="s">${subtitle}</p>` : ''}</div>
    <script>${helpersJs}
      window.__obRender=(t,m)=>{
        const dur=m.duration||3, env=fadeEnv(t,dur);
        const pBar=easeOut(t/0.45), pT=easeOut((t-0.1)/0.5), pS=easeOut((t-0.25)/0.5);
        document.getElementById('k').style.opacity=String(pBar*env);
        document.getElementById('b').style.transform='scaleX('+pBar+')';
        document.getElementById('b').style.opacity=String(env);
        const elT=document.getElementById('t');
        elT.style.opacity=String(pT*env);
        elT.style.transform='translateY('+(1-pT)*28+'px)';
        const elS=document.getElementById('s');
        if(elS){elS.style.opacity=String(pS*env);elS.style.transform='translateY('+(1-pS)*20+'px)';}
        document.getElementById('g').style.transform='scale('+(0.92+0.12*(t/dur))+')';
      };
    </script></body></html>`;
  }

  if (tpl === 'chat_bubble') {
    const msgs = (lines.length ? lines : [
      { sender: '对方', text: spec.title || '今晚末班车见', side: 'left' },
      ...(spec.subtitle ? [{ sender: '我', text: spec.subtitle, side: 'right' }] : [])
    ]).slice(0, 8);
    const bubbles = msgs.map((item, idx) => {
      const side = item.side === 'right' ? 'right' : 'left';
      const sender = item.sender ? `<div class="sender">${escapeHtml(item.sender)}</div>` : '';
      return `<div class="msg ${side}" data-idx="${idx}">${sender}<div class="bubble">${escapeHtml(item.text ?? item)}</div></div>`;
    }).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}
      .stage { justify-content: flex-start; padding: 9% 7%; gap: ${Math.round(unit * 0.022)}px; }
      .phone-head { width: 100%; text-align: center; padding-bottom: ${Math.round(unit * 0.018)}px; border-bottom: 1px solid ${theme.border}; font-size: ${Math.round(unit * 0.032)}px; font-weight: 700; color: ${theme.muted}; }
      .msg { width: 100%; display: flex; flex-direction: column; opacity: 0; will-change: transform, opacity; }
      .msg.left { align-items: flex-start; }
      .msg.right { align-items: flex-end; }
      .sender { font-size: ${Math.round(unit * 0.024)}px; color: ${theme.muted}; margin: 0 8px 6px; }
      .bubble { max-width: 78%; padding: ${Math.round(unit * 0.02)}px ${Math.round(unit * 0.026)}px; border-radius: ${Math.round(unit * 0.024)}px; font-size: ${Math.round(unit * 0.034)}px; line-height: 1.45; background: ${theme.surface}; border: 1px solid ${theme.border}; }
      .msg.right .bubble { background: ${theme.cssAccent}; color: ${theme.replyText || '#0b1020'}; font-weight: 600; border-color: transparent; }
      .typing { align-self: flex-start; display: flex; gap: 8px; padding: 14px 18px; border-radius: 999px; background: ${theme.surface}; border: 1px solid ${theme.border}; opacity: 0; }
      .dot { width: 10px; height: 10px; border-radius: 50%; background: ${theme.muted}; }
    </style></head><body><div class="stage"><div class="phone-head">${title}</div>${bubbles}<div class="typing" id="typing"><span class="dot"></span><span class="dot"></span><span class="dot"></span></div></div>
    <script>${helpersJs}
      const beats=${safeJson(Array.isArray(spec.beats) ? spec.beats : null)};
      window.__obRender=(t,m)=>{
        const dur=m.duration||4, env=fadeEnv(t,dur);
        const els=[...document.querySelectorAll('.msg')];
        const n=els.length||1;
        const step=Math.min(1.1, Math.max(0.42, (dur-0.8)/n));
        let nextAt=null;
        els.forEach((el,i)=>{
          const at=(beats&&Number.isFinite(beats[i]))?beats[i]:(0.25+i*step);
          if(t<at&&nextAt===null)nextAt=at;
          const p=easeBack((t-at)/0.34);
          const vis=t>=at?clamp((t-at)/0.16,0,1):0;
          el.style.opacity=String(vis*env);
          el.style.transform='translateY('+(1-p)*24+'px) scale('+(0.92+0.08*p)+')';
        });
        const tp=document.getElementById('typing');
        const showTp=nextAt!==null&&t>Math.max(0,nextAt-0.55)&&t<nextAt;
        tp.style.opacity=showTp?String(env):'0';
        if(showTp){
          tp.querySelectorAll('.dot').forEach((d,i)=>{
            d.style.transform='translateY('+Math.sin(t*12+i*1.3)*4+'px)';
          });
        }
      };
    </script></body></html>`;
  }

  if (tpl === 'countdown') {
    const startSec = Math.max(1, Math.min(30, Math.round(Number(spec.startSeconds ?? spec.duration ?? 3) || 3)));
    return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}
      .ring { position: relative; width: ${Math.round(unit * 0.44)}px; height: ${Math.round(unit * 0.44)}px; border-radius: 50%; border: ${Math.max(6, Math.round(unit * 0.012))}px solid ${theme.cssAccent}; display: flex; align-items: center; justify-content: center; box-shadow: 0 0 60px ${theme.cssAccent}55; z-index: 1; }
      .num { font-size: ${Math.round(unit * 0.22)}px; font-weight: 900; font-variant-numeric: tabular-nums; }
    </style></head><body><div class="stage"><div class="glow"></div><div class="ring" id="ring"><div class="num" id="num">${startSec}</div></div>${spec.title ? `<p class="sub" style="margin-top:32px">${title}</p>` : ''}</div>
    <script>${helpersJs}
      const startSec=${startSec};
      window.__obRender=(t,m)=>{
        const dur=m.duration||startSec, env=fadeEnv(t,dur);
        const rem=Math.max(0, startSec - Math.floor(t));
        const frac=t - Math.floor(t);
        const s=1 + 0.16 * (1 - easeOut(frac/0.35));
        document.getElementById('num').textContent=String(rem||1);
        const ring=document.getElementById('ring');
        ring.style.transform='scale('+s+')';
        ring.style.opacity=String(env);
      };
    </script></body></html>`;
  }

  if (tpl === 'kinetic_title') {
    const rawItems = lines.length
      ? lines.map(x => (typeof x === 'string' ? x : String(x?.text ?? ''))).filter(Boolean)
      : [spec.title || 'OpenBacklot', ...(spec.subtitle ? [spec.subtitle] : [])];
    const items = rawItems.slice(0, 8);
    const spans = items.map((txt, i) => `<div class="kline" data-idx="${i}">${escapeHtml(txt)}</div>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}
      .stage { gap: ${Math.round(unit * 0.024)}px; }
      .kline { font-size: ${Math.round(unit * (items.length > 3 ? 0.072 : 0.095))}px; font-weight: 900; line-height: 1.15; letter-spacing: -0.01em; text-align: center; opacity: 0; will-change: transform, opacity; z-index: 1; }
      .kline:nth-child(2n) { color: ${theme.cssAccent}; }
    </style></head><body><div class="stage"><div class="glow" id="g"></div>${spans}</div>
    <script>${helpersJs}
      const beats=${safeJson(Array.isArray(spec.beats) ? spec.beats : null)};
      window.__obRender=(t,m)=>{
        const dur=m.duration||3, env=fadeEnv(t,dur);
        const els=[...document.querySelectorAll('.kline')];
        const step=Math.min(0.85, Math.max(0.24, (dur-0.7)/Math.max(1,els.length)));
        els.forEach((el,i)=>{
          const at=(beats&&Number.isFinite(beats[i]))?beats[i]:(0.12+i*step);
          const p=easeBack((t-at)/0.36);
          const op=t>=at?clamp((t-at)/0.14,0,1):0;
          el.style.opacity=String(op*env);
          el.style.transform='translateY('+(1-p)*44+'px) scale('+(0.86+0.14*p)+')';
        });
        document.getElementById('g').style.opacity=String(0.85*env);
      };
    </script></body></html>`;
  }

  if (tpl === 'feature_showcase') {
    const hl = spec.highlight && typeof spec.highlight === 'object' ? spec.highlight : null;
    const badge = escapeHtml(spec.badge || 'FEATURE');
    return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}
      .stage { justify-content: flex-start; padding: 7% 6%; gap: ${Math.round(unit * 0.026)}px; }
      .hdr { width: 100%; display: flex; flex-direction: column; align-items: center; gap: 10px; z-index: 2; }
      .pill { padding: 6px 16px; border-radius: 999px; background: ${theme.cssAccent}22; border: 1px solid ${theme.cssAccent}66; color: ${theme.cssAccent}; font-size: ${Math.round(unit * 0.024)}px; font-weight: 700; letter-spacing: 0.08em; }
      h1 { font-size: ${Math.round(unit * 0.062)}px; }
      p.sub { margin-top: 0; font-size: ${Math.round(unit * 0.030)}px; }
      .frame-wrap { flex: 1; width: 100%; display: flex; align-items: center; justify-content: center; perspective: 1400px; z-index: 1; }
      .device { position: relative; width: 92%; max-height: 100%; aspect-ratio: 16/10; border-radius: ${Math.round(unit * 0.024)}px; overflow: hidden; background: ${theme.surface}; border: 1px solid ${theme.border}; box-shadow: 0 28px 80px rgba(0,0,0,0.45); transform-style: preserve-3d; }
      .topbar { height: 34px; display: flex; align-items: center; gap: 8px; padding: 0 16px; border-bottom: 1px solid ${theme.border}; background: rgba(0,0,0,0.16); }
      .dot { width: 10px; height: 10px; border-radius: 50%; background: ${theme.muted}; opacity: 0.55; }
      .screen { position: relative; width: 100%; height: calc(100% - 34px); overflow: hidden; display: flex; align-items: center; justify-content: center; }
      .screen img { width: 100%; height: 100%; object-fit: cover; display: block; }
      .placeholder { font-size: ${Math.round(unit * 0.04)}px; font-weight: 700; color: ${theme.muted}; padding: 24px; text-align: center; }
      .spot { position: absolute; border: 3px solid ${theme.cssAccent}; border-radius: 14px; box-shadow: 0 0 0 9999px rgba(0,0,0,0.46), 0 0 32px ${theme.cssAccent}; pointer-events: none; opacity: 0; }
    </style></head><body><div class="stage"><div class="glow"></div>
      <div class="hdr" id="hdr"><div class="pill">${badge}</div><h1>${title}</h1>${subtitle ? `<p class="sub">${subtitle}</p>` : ''}</div>
      <div class="frame-wrap"><div class="device" id="dev"><div class="topbar"><span class="dot"></span><span class="dot"></span><span class="dot"></span></div><div class="screen" id="scr"><div class="placeholder" id="ph">${title}</div><div class="spot" id="spot"></div></div></div></div>
    </div>
    <script>${helpersJs}
      const hl=${safeJson(hl)};
      window.__obRender=(t,m)=>{
        const dur=m.duration||4, env=fadeEnv(t,dur);
        const scr=document.getElementById('scr');
        if(window.__obAssets?.primary && !scr.querySelector('img')){
          const img=document.createElement('img');img.src=window.__obAssets.primary;
          const ph=document.getElementById('ph');if(ph)ph.remove();
          scr.insertBefore(img, document.getElementById('spot'));
        }
        const pIn=easeOut(t/0.65);
        const drift=clamp(t/dur,0,1);
        document.getElementById('hdr').style.opacity=String(pIn*env);
        document.getElementById('hdr').style.transform='translateY('+(1-pIn)*20+'px)';
        const dev=document.getElementById('dev');
        const rotY=(1-pIn)*10 - drift*4;
        const rotX=(1-pIn)*8 - drift*2;
        const scale=0.92 + 0.08*pIn + drift*0.035;
        dev.style.opacity=String(pIn*env);
        dev.style.transform='rotateY('+rotY+'deg) rotateX('+rotX+'deg) scale('+scale+')';
        const spot=document.getElementById('spot');
        if(hl && Number.isFinite(hl.x)){
          const sp=easeOut((t-Math.min(0.9,dur*0.25))/0.45);
          spot.style.left=(clamp(hl.x,0,0.95)*100)+'%';
          spot.style.top=(clamp(hl.y,0,0.95)*100)+'%';
          spot.style.width=(clamp(hl.w||0.3,0.05,1)*100)+'%';
          spot.style.height=(clamp(hl.h||0.25,0.05,1)*100)+'%';
          spot.style.opacity=String(sp*env);
        }
      };
    </script></body></html>`;
  }

  if (tpl === 'metric_counter') {
    const metrics = (Array.isArray(spec.metrics) && spec.metrics.length ? spec.metrics : [
      { label: spec.subtitle || '核心指标', value: 3, suffix: 'x', progress: 0.85 }
    ]).slice(0, 4);
    const cards = metrics.map((item, i) => `
      <div class="mcard" data-idx="${i}">
        <div class="mval" data-val="${Number(item.value) || 0}" data-suffix="${escapeHtml(item.suffix || '')}" data-prefix="${escapeHtml(item.prefix || '')}">0</div>
        <div class="mlab">${escapeHtml(item.label || '')}</div>
        <div class="mtrack"><div class="mfill" data-prog="${Math.max(0.08, Math.min(1, Number(item.progress ?? 0.85)))}"></div></div>
      </div>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}
      .stage { gap: ${Math.round(unit * 0.032)}px; }
      .grid { width: 100%; display: grid; grid-template-columns: repeat(${metrics.length > 1 && format.width >= format.height ? Math.min(2, metrics.length) : 1}, 1fr); gap: ${Math.round(unit * 0.024)}px; z-index: 1; }
      .mcard { padding: ${Math.round(unit * 0.036)}px; border-radius: ${Math.round(unit * 0.024)}px; background: ${theme.surface}; border: 1px solid ${theme.border}; display: flex; flex-direction: column; gap: 12px; opacity: 0; }
      .mval { font-size: ${Math.round(unit * 0.11)}px; font-weight: 900; color: ${theme.cssAccent}; font-variant-numeric: tabular-nums; line-height: 1; }
      .mlab { font-size: ${Math.round(unit * 0.032)}px; color: ${theme.muted}; font-weight: 600; }
      .mtrack { width: 100%; height: 10px; border-radius: 999px; background: rgba(148,163,184,0.2); overflow: hidden; }
      .mfill { height: 100%; width: 0%; border-radius: 999px; background: ${theme.cssAccent}; }
    </style></head><body><div class="stage"><div class="glow"></div><h1 id="t" style="font-size:${Math.round(unit * 0.064)}px">${title}</h1><div class="grid">${cards}</div></div>
    <script>${helpersJs}
      window.__obRender=(t,m)=>{
        const dur=m.duration||3.5, env=fadeEnv(t,dur);
        document.getElementById('t').style.opacity=String(easeOut(t/0.4)*env);
        document.querySelectorAll('.mcard').forEach((card,i)=>{
          const at=0.15+i*0.18;
          const pCard=easeOut((t-at)/0.4);
          const pNum=easeOut((t-at)/Math.min(1.2, dur*0.55));
          card.style.opacity=String(pCard*env);
          card.style.transform='translateY('+(1-pCard)*26+'px)';
          const vEl=card.querySelector('.mval');
          const target=Number(vEl.dataset.val)||0;
          const isFloat=Math.abs(target%1)>1e-6;
          const cur=target*pNum;
          vEl.textContent=(vEl.dataset.prefix||'')+(isFloat?cur.toFixed(1):Math.round(cur))+(vEl.dataset.suffix||'');
          const fill=card.querySelector('.mfill');
          fill.style.width=(Number(fill.dataset.prog)*pNum*100).toFixed(2)+'%';
        });
      };
    </script></body></html>`;
  }

  if (tpl === 'lower_third_callout') {
    const anchor = spec.anchor || 'lower_third';
    const alignCss = anchor === 'top_right'
      ? 'justify-content:flex-start;align-items:flex-end;padding:6% 5%;'
      : anchor === 'top_left'
        ? 'justify-content:flex-start;align-items:flex-start;padding:6% 5%;'
        : 'justify-content:flex-end;align-items:flex-start;padding:0 6% 18%;';
    return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}
      .stage { ${alignCss} }
      .panel { display: flex; align-items: stretch; gap: ${Math.round(unit * 0.02)}px; padding: ${Math.round(unit * 0.024)}px ${Math.round(unit * 0.032)}px; border-radius: ${Math.round(unit * 0.02)}px; background: ${theme.surface}; border: 1px solid ${theme.border}; box-shadow: 0 18px 44px rgba(0,0,0,0.34); max-width: 78%; opacity: 0; }
      .accent { width: ${Math.max(6, Math.round(unit * 0.008))}px; border-radius: 999px; background: ${theme.cssAccent}; transform-origin: top center; }
      .copy { display: flex; flex-direction: column; gap: 6px; }
      .ct { font-size: ${Math.round(unit * 0.042)}px; font-weight: 800; line-height: 1.25; }
      .cs { font-size: ${Math.round(unit * 0.028)}px; color: ${theme.muted}; line-height: 1.4; }
    </style></head><body><div class="stage"><div class="panel" id="p"><div class="accent" id="a"></div><div class="copy"><div class="ct">${title}</div>${subtitle ? `<div class="cs">${subtitle}</div>` : ''}</div></div></div>
    <script>${helpersJs}
      window.__obRender=(t,m)=>{
        const dur=m.duration||3;
        const pIn=easeOut(t/0.32), pOut=easeOut((dur-t)/0.28);
        const vis=Math.min(pIn,pOut);
        const p=document.getElementById('p');
        p.style.opacity=String(vis);
        p.style.transform='translateX('+(1-pIn)*(-28)+'px)';
        document.getElementById('a').style.transform='scaleY('+pIn+')';
      };
    </script></body></html>`;
  }

  // Default: title_card (upgraded to deterministic frame animation)
  return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}</style></head><body><div class="stage"><div class="glow" id="g"></div><div class="bar" id="b"></div><h1 id="t">${title}</h1>${subtitle ? `<p class="sub" id="s">${subtitle}</p>` : ''}</div>
  <script>${helpersJs}
    window.__obRender=(t,m)=>{
      const dur=m.duration||3, env=fadeEnv(t,dur);
      const pBar=easeOut(t/0.4), pT=easeBack((t-0.08)/0.48), pS=easeOut((t-0.24)/0.45);
      document.getElementById('b').style.transform='scaleX('+pBar+')';
      document.getElementById('b').style.opacity=String(env);
      const elT=document.getElementById('t');
      elT.style.opacity=String(clamp((t-0.05)/0.22,0,1)*env);
      elT.style.transform='translateY('+(1-pT)*32+'px) scale('+(0.94+0.06*pT)+')';
      const elS=document.getElementById('s');
      if(elS){elS.style.opacity=String(pS*env);elS.style.transform='translateY('+(1-pS)*18+'px)';}
      document.getElementById('g').style.opacity=String(0.9*env);
    };
  </script></body></html>`;
}
