import { msg } from './i18n.js';
// The assistant proposes plain text only. Every operation is re-derived locally,
// against the current clip boundaries, before it can enter the timeline history.
import { layoutEpisode, round } from './episode-edit-model.js';

const seconds = text => text === '半' ? 0.5 : Number(text);
const readable = text => String(text || '').replace(/[\s\p{P}]/gu, '');
const fail = message => { throw new Error(message); };

function locateLine(source, clip, quote) {
  const text = readable(source.line), phrase = readable(quote);
  if (!phrase || !text.includes(phrase)) fail(msg('当前分镜的对白里没有这句话'));
  if (text.indexOf(phrase) !== text.lastIndexOf(phrase)) fail(msg('这句话出现多次，请在时间轴手动定位'));
  const a = source.alignment;
  if (!a?.speechRanges?.length) fail(msg('没有可核对的语音时间，请先采纳含对白的视频或配音'));
  let end, method;
  if (a.engine === 'ffmpeg-vad') {
    if (!text.endsWith(phrase)) fail(msg('本机只能检测停顿，无法确认句中词的位置'));
    end = a.speechRanges.at(-1).end;
    method = msg('按末句声音结束估算，请试听核对');
  } else {
    const words = a.words || [];
    const transcript = words.map(w => readable(w.word)).join('');
    const at = transcript.indexOf(phrase);
    if (at < 0 || at !== transcript.lastIndexOf(phrase)) fail(msg('识别结果无法唯一定位这句话'));
    let pos = 0;
    for (const word of words) {
      pos += readable(word.word).length;
      if (pos === at + phrase.length) { end = word.end; break; }
    }
    method = msg('本机语音识别');
  }
  if (!Number.isFinite(end) || end <= clip.in || end > clip.out) fail(msg('当前片段内没有可核对的句尾时间'));
  return { end, method };
}

function modify(plan, index, source, command, audio) {
  const c = plan.shots[index];
  const speed = c.speed || 1;
  let m;
  if ((m = command.match(/^(?:节奏)?(?:再|稍微|稍|调)?(加快|放慢|快|慢)(一点点?|一些|点|\d+(?:\.\d+)?%)?$/))) {
    const amount = m[2]?.endsWith('%') ? Number(m[2].slice(0, -1)) / 100 : 0.1;
    if (amount <= 0 || amount > 1) fail(msg('相对速度调整须在 0% 到 100% 之间'));
    command = '变速为' + round(speed * (1 + (/快/.test(m[1]) ? amount : -amount))) + '倍';
  }
  if (/^(?:恢复|改回|回到)(?:原速|正常速度|正常倍速|原速度)$/.test(command)) command = '变速为1倍';
  if ((m = command.match(/^(?:变速(?:为|到)?|调至|调到|调成|改为|用)?(\d+(?:\.\d+)?)(?:倍速?|x)$/i))) {
    const n = Number(m[1]);
    if (n < 0.5 || n > 2) fail(msg('速度须在 0.5 到 2 倍之间'));
    c.speed = n;
    return msg('速度 ') + speed + ' → ' + n + msg(' 倍');
  }
  if ((m = command.match(/^(开头|片头|头部|结尾|片尾|尾部)(?:裁掉|剪掉|去掉|裁|剪|切掉)(半|\d+(?:\.\d+)?)秒$/))) {
    const head = m[1].includes('头'), n = seconds(m[2]);
    const delta = round(n * speed);
    if (delta <= 0 || c.out - c.in - delta < 0.1999) fail(msg('裁切后需留足 0.2 秒素材'));
    if (head) c.in = round(c.in + delta);
    else c.out = round(c.out - delta);
    return head ? msg`开头裁掉 ${n} 秒，素材区间 ${c.in}–${c.out} 秒` : msg`结尾裁掉 ${n} 秒，素材区间 ${c.in}–${c.out} 秒`;
  }
  if ((m = command.match(/^(?:添加|改为|用)?(淡入|叠化|淡黑|淡化)(?:转场)?(半|\d+(?:\.\d+)?)秒$/))) {
    if (!index) fail(msg('首段没有前一个片段可做交叠转场'));
    const n = seconds(m[2]);
    if (n < 0.15 || n > 1) fail(msg('转场须在 0.15 到 1 秒之间'));
    c.transitionIn = { type: ({ 淡入: 'fade', 淡化: 'fade', 淡黑: 'fadeblack', 叠化: 'dissolve' })[m[1]], duration: n };
    const actual = layoutEpisode(plan)[index].overlap;
    if (!actual) fail(msg('相邻片段过短，无法添加转场'));
    return msg(m[1]) + ' ' + actual + msg(' 秒') + (n > actual ? msg('（按相邻片段时长缩短）') : '');
  }
  if ((m = command.match(/^(?:(?:说完[“「『"'‘](.+?)[”」』"'’]|说完|对白|台词)后?)?(?:停顿|停|留白)(半|\d+(?:\.\d+)?)秒(?:再切|再切换|再切走)?$/))) {
    const { end, method } = locateLine(source, c, m[1] || source.line);
    const n = seconds(m[2]);
    if (c.audioLead || c.audioTail || plan.shots[index + 1]?.transitionIn) fail(msg('有跨镜声音或转场，请先核对衔接时间'));
    const out = round(end + n * speed);
    if (out - c.in < 0.1999 || out > source.duration || out > c.out) fail(msg('片段内没有足够的句后画面，请先延长片段'));
    if (source.alignment.speechRanges.some(r => r.start >= end && r.start < out)) fail(msg('停顿区间还有声音，请先试听'));
    c.out = out;
    return (m[1] ? '“' + m[1] + '”' : msg('对白')) + msg('后保留 ') + n + msg(' 秒，素材出点 ') + out + msg(' 秒（') + method + '）';
  }
  if ((m = command.match(/^(脚步声?|音效)(提前|延后|推迟)(半|\d+(?:\.\d+)?)秒(?:进来|进入|入声|开始)?$/))) {
    const offset = round((m[2] === '提前' ? -1 : 1) * seconds(m[3]));
    const cues = (c.sfxCues || []).filter(cue => m[1] === '音效' || cue.kind === 'foley_footsteps'
      || /脚步|footsteps?/i.test([cue.label, audio.find(item => item.id === cue.sfx)?.name].join(' ')));
    if (cues.length > 1) fail(msg('有多个同类音效，请在声音面板逐个调整'));
    if (!cues.length && m[1] === '音效') fail(msg('本片段没有独立音效，无法单独移动视频里的声音'));
    const fx = cues[0] || { kind: 'foley_footsteps', label: msg('脚步声'), duration: 0.88, volume: 0.18, offset: 0 };
    const row = layoutEpisode(plan)[index];
    const next = round(fx.offset + offset);
    if (next < -2 || row.start + next < 0 || next >= row.duration) fail(msg('音效不能超出片段尾部、整集起点或提前超过 2 秒'));
    fx.offset = next;
    if (!cues.length) (c.sfxCues ||= []).push(fx);
    return (cues.length ? msg('移动独立音效') : msg('新增本机脚步拟音，原声保留')) + msg('，距片头 ') + next + msg(' 秒');
  }
  fail(msg('没有识别出可执行的剪辑操作'));
}

// Local rules use canonical commands. Only convert exact built-in shortcuts,
// so free-form text and quoted dialogue always reach the parser unchanged.
const shortcuts = ['当前片段开头裁掉0.2秒', '当前片段变速为1.2倍', '当前片段淡入0.4秒', '整集自动混音'];
const localCommands = new Map(shortcuts.map(command => [msg(command), command]));

export function directionStatements(text) {
  return String(text || '').trim().split(/[，,；;。\n]+(?=(?:[^“”「」‘’"'『』]*[“”「」‘’"'『』][^“”「」‘’"'『』]*[“”「」‘’"'『』])*[^“”「」‘’"'『』]*$)/)
    .map(s => (localCommands.get(s.trim()) ?? s).replace(/\s+/g, '')).filter(Boolean);
}
const target = /^(?:请)?(?:把|将)?(?:第?(\d+)镜(?:头)?|当前片段|当前镜头|本段|本镜)(?:的)?/;

export function dialogueTargets(instruction, currentSeq) {
  return [...new Set(directionStatements(instruction).flatMap(s => {
    const m = s.match(target);
    return m && /^(?:说完|对白|台词|停顿?|留白)/.test(s.slice(m[0].length)) ? [Number(m[1] || currentSeq)] : [];
  }))];
}

// Passing a subset of ids replays only those instructions from the original
// snapshot. This also recomputes dependencies such as output time after retiming.
export function planEpisodeDirection({ plan, sources, selected = 0, instruction, include, audio = [] }) {
  const draft = structuredClone(plan), changes = [], warnings = [];
  const byId = sources instanceof Map ? sources : new Map(sources.map(s => [s.id, s]));
  const parts = directionStatements(instruction);
  if (parts.length > 40 || String(instruction || '').length > 2000) return { plan: draft, changes, warnings: [msg('一次最多处理 40 项、2000 字，请拆分指令')] };
  for (const [id, line] of parts.entries()) {
    if (include && !include.includes(id)) continue;
    try {
      const mix = line.match(/^(?:整集)?(开启|关闭|启用)?自动混音$/);
      if (mix) {
        draft.autoMix = mix[1] !== '关闭';
        changes.push({ id, index: -1, label: draft.autoMix ? msg('整集 · 对白时压低配乐、音效与拟音，按动作补拟音') : msg('整集 · 关闭自动混音') });
        continue;
      }
      const m = line.match(target);
      if (!m) fail(msg('请写明第几镜或“当前片段”'));
      const hits = m[1] ? draft.shots.flatMap((c, i) => Number(c.seq) === Number(m[1]) ? [i] : []) : [selected];
      if (hits.length > 1) fail(msg('该镜已分割，请选中目标片段并用“当前片段”'));
      const index = hits[0], clip = draft.shots[index];
      if (!clip || !byId.has(clip.shotId)) fail(msg('找不到目标片段'));
      draft.shots[index] = structuredClone(clip);
      try {
        const label = modify(draft, index, byId.get(clip.shotId), line.slice(m[0].length), audio);
        changes.push({ id, index, label: msg`第 ${clip.seq} 镜 · ${label}` });
      } catch (err) { draft.shots[index] = clip; throw err; }
    } catch (err) { warnings.push(line + ' — ' + err.message); }
  }
  if (!parts.length) warnings.push(msg('请先输入剪辑指令'));
  return { plan: draft, changes, warnings };
}
