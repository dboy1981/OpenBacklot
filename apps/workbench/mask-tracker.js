import { msg } from './i18n.js';
// Source coordinates are normalized. Only the painted region follows the
// patch, while camera and subject motion annotations stay on the seed frame.

export function maskBounds(strokes) {
  let left = 1, top = 1, right = 0, bottom = 0;
  for (const s of strokes) {
    const points = s.kind === 'inpaint' ? s.pts : s.kind === 'note_box' ? [[s.x1,s.y1],[s.x2,s.y2]] : [];
    for (const [x,y] of points) {
      left = Math.min(left,x); top = Math.min(top,y);
      right = Math.max(right,x); bottom = Math.max(bottom,y);
    }
  }
  return left <= right && top <= bottom ? {left,top,right,bottom} : null;
}

export function shiftMask(strokes, {dx,dy}) {
  return strokes.flatMap(s => {
    if (s.kind === 'inpaint') return [{ ...s, pts:s.pts.map(([x,y]) => [x+dx, y+dy]) }];
    if (s.kind === 'note_box') return [{ ...s, x1:s.x1+dx, y1:s.y1+dy, x2:s.x2+dx, y2:s.y2+dy }];
    return [];
  });
}

export function createMaskTracker({ h, toast, api, projectId, current, jump, refresh, encode, syncSaved, skipLocal }) {
  let preview, busy = false, serial = 0, selected, tracks = [], seconds = 1;
  const range = t => t.start.toFixed(3) + '–' + t.end.toFixed(3) + 's';
  const currentTrack = () => tracks.find(t => t.id === selected && t.frames.some(f => f.at === current().at));
  const post = (id, body) => api('/projects/' + projectId + '/media/' + id + '/mask-track', {method:'POST',body});
  const reset = () => { ++serial; busy = false; preview = selected = null; tracks = []; };
  const overlay = () => {
    const frame = preview?.frames.find(f => f.at === current().at);
    return frame && frame.at !== preview.start ? shiftMask(preview.strokes, frame) : null;
  };
  async function start() {
    if (busy) return;
    const c = current(), bounds = maskBounds(c.strokes);
    if (!c.ready || !bounds) return toast(msg('请先暂停视频，在目标上涂抹或框选一处清晰的纹理'));
    if (!(seconds > 0 && seconds <= 10)) return toast(msg('跟踪时长应大于 0 且最多 10 秒'));
    const ticket = ++serial, strokes = structuredClone(c.strokes);
    busy = true; refresh();
    try {
      const end = Math.min(c.duration,c.at+seconds);
      const result = await post(c.id, {action:'preview',start:c.at,end,bounds});
      if (ticket !== serial || !current().active || current().at !== c.at ||
        current().id !== c.id || JSON.stringify(current().strokes) !== JSON.stringify(strokes)) return;
      const blocked = current().marked().filter(at => at > c.at && at <= end).sort((a,b) => a-b)[0];
      if (blocked != null && blocked <= result.frames.at(-1).at) {
        result.frames = result.frames.filter(f => f.at < blocked);
        result.lostAt = blocked; result.reason = msg('这里已有标注，已保留原笔迹');
      }
      preview = { ...result, id:c.id, start:c.at, strokes, prompt:c.prompt };
    } catch (e) { if (ticket === serial) toast(e.message); }
    finally { if (ticket === serial) { busy = false; refresh(); } }
  }
  async function save() {
    if (busy || !preview) return;
    const p = preview, ticket = ++serial;
    busy = true; refresh();
    try {
      const frames = [];
      for (const f of p.frames) {
        if (ticket !== serial || !current().active || current().id !== p.id) return;
        const strokes = f.at === p.start ? p.strokes : shiftMask(p.strokes,f);
        frames.push({at:f.at,strokes,maskBase64:encode(strokes)});
        if (frames.length % 5 === 0) await new Promise(resolve => requestAnimationFrame(resolve));
      }
      const {track} = await post(p.id, {action:'save',previewId:p.previewId,frames,prompt:p.prompt});
      if (ticket !== serial || current().id !== p.id) return;
      preview = null; tracks.push(track); selected = track.id;
      syncSaved(frames,p.prompt);
      if (current().active) jump(p.start);
      toast(msg('已保存 ') + frames.length + msg(' 帧，可点时间逐帧修正或切回单帧返修'));
    } catch (e) { if (ticket === serial) toast(e.message); }
    finally { if (ticket === serial) { busy = false; refresh(); } }
  }
  function panel() {
    const c = current();
    if (!c.video) return null;
    const button = (text,onclick,active = false,disabled = false) => h('button', {type:'button',
      class:'st-chip-pill' + (active?' active':''),text,onclick,disabled:busy || disabled});
    const row = (...buttons) => h('div',{class:'st-chip-wrap'},buttons);
    const hint = text => h('span',{class:'small muted',text});
    if (preview) {
      const p = preview, frames = p.frames, index = frames.findIndex(f => f.at === c.at);
      return h('div',{class:'st-prop-card stack'},
        h('b',{class:'small',text:busy ? msg('正在保存跟踪帧…') : msg('跟踪预览 · ') + frames.length + msg(' 帧')}),
        hint(range({start:p.start,end:frames.at(-1).at}) + (index >= 0 ? msg(' · 匹配 ') + Math.round(frames[index].confidence*100) + '%' : '')),
        p.lostAt != null ? h('span',{class:'small warn-text',text:p.lostAt.toFixed(3) + msg('s 停止 · ') + p.reason}) : null,
        row(button(msg('上一帧'),()=>jump(frames[index-1].at),false,index<1),
          button(msg('下一帧'),()=>jump(frames[index+1].at),false,index>=frames.length-1),
          button(msg('末帧'),()=>jump(frames.at(-1).at)),
          index>0 && index<frames.length-1 ? button(msg('截到此帧'),()=>{ p.frames = frames.slice(0,index+1); refresh(); }) : null),
        row(button(msg('保存跟踪帧'),save,true,frames.length<2),
          button(msg('取消预览'),()=>{ preview = null; jump(p.start); }),
          p.lostAt != null ? button(msg('放弃并定位停止帧'),()=>{ preview = null; jump(p.lostAt); }) : null));
    }
    const track = currentTrack();
    const input = h('input',{type:'number',min:'0.01',max:'10',step:'0.1',value:String(seconds),
      'aria-label':msg('向后跟踪秒数'),class:'st-follow-duration',disabled:busy});
    input.oninput = () => { seconds = Number(input.value); };
    return h('div',{class:'st-prop-card stack'},
      h('b',{class:'small',text:msg('本地遮罩跟踪')}),
      row(hint(msg('向后')),input,hint(msg('秒')),button(busy?msg('跟踪中…'):msg('跟踪预览'),start)),
      hint(msg('单目标平移 · 最长 10 秒。遇到遮挡或已有标注会暂停。')),
      tracks.length ? row(button(msg('仅当前帧'),()=>{ selected = null; refresh(); },!track),
        tracks.map(t=>button(range(t),()=>{ selected = t.id; jump(t.start); },track?.id===t.id))) : null,
      track ? hint(msg('派发范围为 ') + range(track) + msg('，共 ') + track.frames.length + msg(' 帧。')) : null,
      button(msg('先试本地跳删 · 仅改草稿'),()=>skipLocal(track || {start:c.at,end:Math.min(c.duration,c.at+seconds)})));
  }
  return { reset, panel, overlay, currentTrack, pending:()=>!!preview || busy, setTracks:list=>{ tracks = list; } };
}
