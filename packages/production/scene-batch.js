// 连场镜头：同一场戏里连续的几个镜头写成一段提示词，一次交给视频模型，段内按顺序切换。
// 人物、光线和地点由模型在同一次生成里保持一致，比逐镜各自生成更连贯；统筹核对谁抓着谁，动作变化处再点明握点。
// 这里的写法同时给分镜导演、MCP 写作指南、提交稿规则、分镜检查和出片前检查使用。
import {speechMode} from './speech.js';

export const BATCH_LIMITS = Object.freeze({seconds: 15, extendedSeconds: 30});
// 单次生成最长多少秒按视频模型定：Seedance 2.5 官方把上限从 15 秒提到 30 秒，其余模型 15 秒。
// 2.5 flash 和火山方舟的接入点 ID（ep-…）看不出能不能到 30 秒，按 15 秒算。
// 相邻镜头可选合并建议的范围（B28）不跟着放宽，仍是 15 秒：超过 15 秒要不要并成一段由作者决定。
export const segmentLimit = model => /seedance[-_ ]?2[-_.]5(?![-_ ]?flash)/i.test(String(model || '')) ? BATCH_LIMITS.extendedSeconds : BATCH_LIMITS.seconds;

const packing = '作者已编镜号时，先保留各镜原文、顺序、运镜、对白和时长，再按同场连续动作编排生成段。换机位、甩镜、遮挡转场可以作为段内切点。每段从 0 秒排连续时间码，用 source_excerpt 留存原镜号；提交前核对生成次数、段内画面数与总时长。作者明确要求逐镜单独生成时按其要求分拍。先按原剧本顺序排完整场，标出起因、动作、人物反应和可见结果。连续时空、同场统筹、模型出片且一位说话人的画面可放进同一次生成，也可分拍；全段合计不超过单次生成上限 ' + BATCH_LIMITS.seconds + ' 秒（项目的视频模型是 Seedance 2.5 时为 ' + BATCH_LIMITS.extendedSeconds + ' 秒）。按动作和对白实际所需时长分配，短促的反应或插镜可短于三秒，完整台词、变身过程和关键结果留够时间。不设固定镜数。换景、跳时或换说话人另起一段。';
const refinement = '连场分组后再逐段判断取景：观众需要依次看清空间、关键动作、受力结果或人物反应时，可把已有画面细分成多个小镜头。每个切点写明换取景要让观众看清什么，并按表演时长重排段内连续时间码。原生成段、总秒数、对白顺序和声音方式沿用；主体支撑、握点与环境声跨切点接续。小镜头数由剧情决定。';
const handoff = '跨段时复用同一句【场景：地点·光向·天气】和同组角色、场景参考，图号按本次实际引用重排。前段最后一个可见结果用单独一行【落幅】记下，后段开头用【接入】复述同一状态：以地标写人物站位、朝向、握点和道具形态，带上未完动作、情绪和延续的环境声。只写影响后续的细节；下一镜从这个结果推进，已完成的动作不重演。同机位连续动作可用 previous_tail 接实帧；换角度沿用状态和地标重新构图。计划落幅与已知实帧有出入时以实际依据修订两段接戏说明。';
const timing = '用【Seedance提交稿】起头，再写场景、全场站位、接入状态和镜头数。每行写“镜头1【近景】0–2.8秒：……”；从 0 排到 duration，逐镜写谁因为什么做了什么、观众看见什么变化、镜头为何跟过去。音效跟触发它的动作走，写进尖括号，例如<石块滚落声>；台词原句逐字写进花括号，例如“阿烈@图片1 回头喊{别松手！}”。悬挂或负重的人物跨段内切点时，前一画面末尾与下一画面开头都写明承托部位、支撑面和可见地标。最后写落幅和声音约定。';

export const batchRule = '连场：选择合并时按生成段建分镜，一段一条记录、一次提交。' + packing + refinement + timing + handoff;
export const batchGuide = Object.freeze({
  何时合并: packing,
  段内细分: refinement,
  怎么写: timing,
  跨段接戏: handoff,
  示例: '同一片屋顶，迎风侧是破栏杆，夕光从左后方照来。前段【落幅】青年右拳握紧已熄灭的晶石，白猫四爪踏上栏杆，风吹起大衣下摆。后段【接入】复用这句；第一镜沿猫的目光移向楼梯口，听到脚步才让青年转头。',
  出片: '连场文字核对通过后直接提交视频。出片前跳过关键帧绘制和审图，文件就绪即可交付。',
  容易错的: '段内后面的镜头把前面的接触丢掉（手空出来）；吊着的人被画到平台上；最后一镜没拍出结果就结束；镜头塞得太多，每镜两秒动作全赶。',
  已有分镜: '新分镜按生成段建一条记录。已有分镜可参考 B28，只整合已获授权可编辑且尚未拍摄的草稿；保留用户锁定的分镜与已有素材。剧本原句和台词逐字保留，各镜的 source_excerpt 按先后连在一起。',
  守住: '剧本原文不动；每镜仍只管一件事、最多一处身体接触；左右手和上下关系按提交稿规则写。合并是为了连贯和表演，不是为了省掉接戏核对。',
});

const PART = /镜头\s*(\d+)\s*【([^】]*)】/gu;
const TIME = /^\s*(\d+(?:\.\d+)?)\s*[–—~至到-]\s*(\d+(?:\.\d+)?)\s*秒\s*[：:]\s*/u;
export const isBatch = text => /镜头\s*1\s*【[^】]+】/u.test(text || '') && /镜头\s*2\s*【[^】]+】/u.test(text || '');

export function batchParts(text = '') {
  const marks = [...text.matchAll(PART)];
  return marks.map((mark, i) => {
    const body = text.slice(mark.index + mark[0].length, marks[i + 1]?.index ?? text.length).split(/【(?:落幅|声音|音频)】/u)[0].trim();
    const time = TIME.exec(body);
    return {no: Number(mark[1]), framing: mark[2].trim(), text: time ? body.slice(time[0].length) : body,
      ...(time && {start: Number(time[1]), end: Number(time[2])})};
  });
}

// 提示词里的声音符号，与火山方舟官方 Seedance 技能一致：台词 {}、音效 <>、音乐 ()。
// 旧稿用引号写的台词照样认，发给视频模型前由 bracedDialogue 换成花括号。
const QUOTED = '“([^”]+)”|「([^」]+)」|"([^"]+)"';
const DIALOGUE_MARK = new RegExp('\\{([^{}]+)\\}|' + QUOTED, 'gu');
// 去掉台词，只留画面描述；保留分句标点的位置由调用方决定。
export const withoutDialogue = (text, fill = '') => String(text || '').replace(DIALOGUE_MARK, fill);
// 只听得见的音效：<远处传来钟声>
export const withoutSoundEffects = (text, fill = '') => String(text || '').replace(/<[^<>\n]{1,60}>/gu, fill);

// Dialogue inside timed shots excludes the sound summary and closing instructions.
export function batchQuotes(body) {
  return batchParts(body).flatMap(part =>
    Array.from(part.text.matchAll(DIALOGUE_MARK), match => match[1] || match[2] || match[3] || match[4]));
}

// 发给视频模型前，把用引号写的本镜台词换成花括号；引号里不是台词的文字不动。
export function bracedDialogue(body, line = '') {
  const spoken = new Set([line, ...String(line).split(' '), ...batchQuotes(body)].map(item => String(item || '').trim()).filter(Boolean));
  return String(body || '').replace(new RegExp(QUOTED, 'gu'), (whole, a, b, c) => spoken.has((a || b || c).trim()) ? '{' + (a || b || c) + '}' : whole);
}

export const DIALOGUE=/^([^\s：:△【（(#\-*\d][^：:△【（(，。！？；,.!?;]{0,31}?)(?:\s*[（(][^）)]*[）)])?\s*[：:]\s*(?:[（(][^）)]*[）)])?\s*(.+)$/;
export const stripStageNotes = text => String(text || '').replace(/[（(][^）)\n]{0,40}[）)]/gu, ' ').trim();
export const normDialogue = text => String(text || '').normalize('NFKC').replace(/[\s，。！？、；：,.!?;:"“”'‘’`「」『』…—\-~]+/gu, '').toLowerCase();
export const normSpeaker = s => String(s || '').normalize('NFKC').replace(/[’‘]/gu, "'").replace(/\s+/gu, ' ').trim().toLowerCase();

// Keep scene breaks in the sequence. Action lines do not interrupt a speech.
export function scriptDialogue(script) {
  const entries = [];
  for (const raw of script.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('【场景')) entries.push(null);
    const match = DIALOGUE.exec(line);
    if (match) entries.push({speaker:match[1].trim(), text:match[2].trim()});
  }
  return entries;
}

// 英文以词为单位，比对时保留词界和单词内部的撇号，不能把 we'll 与 well、a part 与 apart 混为一谈。
// 每个词（中文每个字）后保留一个分隔符，直接拼接分句不改变原有词界。
function speechKey(text) {
  const tokens = text.normalize('NFKC').toLowerCase().replace(/[’‘`]/gu, "'")
    .match(/\p{Script=Latin}+(?:'\p{Script=Latin}+)*|\d+(?:\.\d+)?|[\p{L}\p{N}\p{M}\p{S}]/gu);
  return tokens ? tokens.join(' ') + ' ' : '';
}

// 一句可以按标点拆到多个镜头，核对时必须始于和结束于分句边界。
// 直接用 includes 会把“走”当成“别走”的原话，也会漏掉连场中间被删掉的字。
function containsPassage(text, target) {
  if (!target) return false;
  const clauses = text.split(/[。！？!?，,；;：:…—\n]+|\.(?!\d)/u).map(speechKey).filter(Boolean);
  const joined = clauses.join('');
  if (joined === target) return true;
  const boundaries = new Set([0]);
  let length = 0;
  for (const clause of clauses) {
    length += clause.length;
    boundaries.add(length);
  }
  for (const start of boundaries) {
    if (boundaries.has(start + target.length) && joined.startsWith(target, start)) return true;
  }
  return false;
}

export function matchesDialogue(entries, speaker, quotes) {
  const name = normSpeaker(speaker);
  if (!name || !quotes.length) return false;
  const line = quotes.join(' ');
  const target = speechKey(line), plain = speechKey(stripStageNotes(line));
  // 将同一角色的连续发言放在一起。跨镜断句位置可以变，换人、换场都重新开始。
  const run = [];
  const matches = () => {
    const text = run.join('\n');
    return containsPassage(text, target) ||
      (/[（(]/u.test(text + line) && containsPassage(stripStageNotes(text), plain));
  };
  for (const entry of entries) {
    if (entry && normSpeaker(entry.speaker) === name) run.push(entry.text);
    else if (run.length) {
      if (matches()) return true;
      run.length = 0;
    }
  }
  return run.length > 0 && matches();
}

const HOLD = '(?:扣|抓|攥|握|拉|拽|托)(?:住|着)';
// 连场提交稿的写法建议；不是连场格式时返回空。
export function batchIssues(shot, body = shot.video_prompt || '', limit = BATCH_LIMITS.seconds) {
  if (!isBatch(body)) return [];
  const parts = batchParts(body), found = [], n = parts.length, d = Number(shot.duration) || 0;
  if (!/【场景[：:][^】]+】/u.test(body)) found.push('连场提交稿开头没有写【场景：地点·光线·天气】，每个镜头会各画各的环境');
  if (!/[0-9一二两三四五六七八九十]\s*个镜头/u.test(body)) found.push('连场提交稿没有写“一场戏 N 个镜头，按顺序切换，人物、光线和地点全程一致”');
  if (d > limit) found.push('连场镜头写了 ' + d + ' 秒，超过单次生成上限 ' + limit + ' 秒；在情绪转折处拆成两段');
  if (parts.some(p => p.start !== undefined) && parts.some((p,i) =>
    p.start !== (i ? parts[i-1].end : 0) || !(p.end > p.start) || (i === n-1 && d && p.end !== d))) {
    found.push('连场时间码应逐镜填写，从 0 秒连续覆盖到段尾 ' + d + ' 秒；请核对缺段、重叠或结束时间');
  }
  if (parts.some((p,i)=>p.no!==i+1)) found.push('连场镜号应从 1 起按画面顺序连续编号');
  const unframed = parts.filter(p => !p.framing).map(p => p.no);
  if (unframed.length) found.push('镜头 ' + unframed.join('、') + ' 没有在【】里写景别');
  if (n && !/【落幅】[^\n\s]/u.test(body) && !/停在|定在|定格/u.test(parts.at(-1).text)) found.push('最后一个镜头没有写停在什么结果画面（例如“镜头停在两只手攥住的特写”），结尾容易拍成别的');
  // 再入画时提示核对握点。作者结合上下文判断是否需要补写。
  const names = [...(shot.characters || [])].sort((a, b) => b.length - a.length);
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const holder = names.find(name => new RegExp(esc(name) + '(?:@图片\\d+)?[^。；]{0,16}' + HOLD, 'u').test(parts[0]?.text || ''));
  if (holder) {
    const dropped = parts.slice(1).filter(p => p.text.includes(holder) && !/仍|松开|放开|脱手|滑脱/u.test(p.text) && !(/特写/u.test(p.framing) && !/手/u.test(p.text))).map(p => p.no);
    if (dropped.length) found.push('镜头 1 里' + holder + '已经抓着人，镜头 ' + dropped.join('、') + ' 里' + holder + '再入画却没写这只手是否仍抓着。请按全场统筹核对，只有这一步容易误读时才点明握点');
  }
  return found;
}

// At a scene boundary the following segment starts a fresh timeline.
export function sameRun(previous, next) {
  const before = previous.continuity_state, after = next.continuity_state;
  return Boolean(next.scene?.trim()) && previous.scene === next.scene && next.seq === previous.seq + 1 &&
    previous.scenePlan === next.scenePlan && !after?.cut_reason?.trim() &&
    !(before?.timeline && after?.timeline && before.timeline !== after.timeline);
}

const sceneHeader = text => /【场景[：:]([^】]+)】/u.exec(text || '')?.[1].trim() || '';
// 同一行后面跟的“无字幕，无配乐”这类交付约定不算状态；标点和图号不比。
const cleanState = text => String(text || '').replace(/(?:无|没有|不要)(?:字幕|配乐|水印|音乐)[，,、。]?/gu,'').replace(/@图片\d+|[\s。，,；;、：:]+/gu,'');
const stateText = (text, pattern) => cleanState(pattern.exec(text || '')?.[1]);
// 后段的【接入】可以比前段的【落幅】多写几句本段要用的站位，只要把落幅的状态带上了就算对齐。
const sameState = (tail, start) => tail === start || (tail.length >= 8 && start.includes(tail)) || (start.length >= 8 && tail.includes(start));
export function handoffAdvice(shots) {
  const findings = [];
  for (let i=1; i<shots.length; i++) {
    const previous=shots[i-1], next=shots[i];
    const prevBatch=isBatch(previous.video_prompt), nextBatch=isBatch(next.video_prompt);
    if ((!prevBatch && !nextBatch) || previous.code || previous.code_template || next.code || next.code_template || !sameRun(previous,next)) continue;
    const tail=stateText(previous.video_prompt,/【落幅】([^\n【]+)/u) || (!prevBatch ? cleanState(previous.end_state) : '');
    const start=stateText(next.video_prompt,/【接入】([^\n【]+)/u);
    const prevScene=sceneHeader(previous.video_prompt), nextScene=sceneHeader(next.video_prompt);
    const mismatch = prevBatch && nextBatch
      ? !tail || !start || !sameState(tail,start) || !prevScene || prevScene!==nextScene
      : !prevBatch && nextBatch
        ? !tail || !start || !sameState(tail,start) || !nextScene || (Boolean(prevScene) && prevScene!==nextScene)
        : !tail || (Boolean(start) && !sameState(tail,start)) || (Boolean(nextScene) && nextScene!==prevScene);
    if (mismatch) {
      findings.push({seq:next.seq,detail:'镜 '+previous.seq+' 和 '+next.seq+' 是同场连续生成的两段，场景头、前段【落幅】或后段【接入】不一致，有意跳切可保留',fix:handoff});
    }
  }
  return findings;
}

// For fixed script order, minimize orders first, then minimize shots left on their own.
export function mergeAdvice(shots, script) {
  const dialogue = script?.trim() ? scriptDialogue(script) : null;
  const rows=shots.map((shot,i)=>({...shot,seq:shot.seq ?? i+1}));
  const best = new Array(rows.length+1);
  best[rows.length]={orders:0,singles:0};
  for (let i=rows.length-1;i>=0;i--) {
    best[i]={end:i+1,seconds:Number(rows[i].duration),orders:1+best[i+1].orders,singles:1+best[i+1].singles};
    let seconds=0, speaker='', mode='';
    const quotes=[];
    for (let j=i;j<rows.length;j++) {
      const shot=rows[j], duration=Number(shot.duration);
      if (shot.code || shot.code_template || shot.reuse_of || shot.hasTake || !shot.scene?.trim() || !(duration>0) ||
          (j>i && !sameRun(rows[j-1],shot))) break;
      seconds = Number((seconds + duration).toPrecision(15));
      const voice=shot.line?.trim() && (shot.speaker?.trim() || '旁白');
      if (seconds>BATCH_LIMITS.seconds || (voice && speaker && voice!==speaker)) break;
      if (voice && mode && mode!==speechMode(shot)) break;
      if (voice) { speaker=voice; mode=speechMode(shot); }
      if (dialogue && voice) {
        const lines = isBatch(shot.video_prompt) ? batchQuotes(shot.video_prompt) : [];
        if (lines.length > 1 && lines.join(' ') !== shot.line.trim()) break;
        quotes.push(...(lines.length > 1 ? lines : [shot.line.trim()]));
        if (!matchesDialogue(dialogue, speaker, quotes)) break;
      }
      if (j===i) continue;
      const rest=best[j+1], orders=rest.orders+1;
      if (orders<best[i].orders || (orders===best[i].orders && rest.singles<=best[i].singles))
        best[i]={end:j+1,seconds,orders,singles:rest.singles};
    }
  }
  const groups=[];
  for (let i=0;i<rows.length;i=best[i].end) {
    const {end,seconds}=best[i];
    if (end===i+1) continue;
    const seq=rows[i].seq, members=rows.slice(i,end).map(s=>s.seq);
    groups.push({seq,shots:members,seconds,
      detail:'镜头 '+seq+'–'+members.at(-1)+'（'+members.length+' 镜，同场「'+rows[i].scene+'」，合计 '+seconds+' 秒）可以合并成一个连场镜头一次生成',
      fix:'保留原剧本和对白，出镜名单取并集，按实际节拍写连续时间码；分段时前段落幅写入后段接入。同一说话人相邻的几句台词按先后写进 line、用空格隔开，并在各镜的花括号里逐字写出。写法见 get_writing_guide 的「连场镜头」。'});
  }
  return groups;
}

// 给分镜页和 MCP 看的拆解：一个连场镜头里包含哪几个画面。时长按总时长平均估算，实际切点以成片为准。
export function batchView(shot) {
  if (!isBatch(shot?.video_prompt)) return null;
  const parts = batchParts(shot.video_prompt), d = Number(shot.duration) || 0;
  const each = parts.length ? Math.round(d / parts.length * 10) / 10 : 0;
  const clean = text => text.replace(/@图片\d+/gu, '').replace(/\n?竖屏9:16[\s\S]*$/u, '').trim();
  const mark = pattern => (pattern.exec(shot.video_prompt || '')?.[1] || '').trim();
  const incoming = mark(/【接入】([^\n【]+)/u), outgoing = mark(/【落幅】([^\n【]+)/u);
  return {count: parts.length, secondsEach: each,
    scene: sceneHeader(shot.video_prompt),
    ...(incoming || outgoing ? {handoff: {incoming, outgoing}} : {}),
    parts: parts.map(p => ({...p, text: clean(p.text)}))};
}

// 连场镜头里带时间码的子镜头对白区间，供成片 SRT 字幕分段与配音延迟使用。
export function batchSubtitleCues(shot) {
  if (!isBatch(shot?.video_prompt) || !shot.line?.trim()) return null;
  const parts = batchParts(shot.video_prompt);
  if (parts.length < 2 || parts.some(p => p.start === undefined || !(p.end > p.start))) return null;
  const cues = [];
  for (const part of parts) {
    const quotes = Array.from(part.text.matchAll(DIALOGUE_MARK), m => (m[1] || m[2] || m[3] || m[4] || '').trim()).filter(Boolean);
    if (quotes.length) cues.push({start: part.start, end: part.end, text: quotes.join(' ')});
  }
  if (!cues.length) return null;
  const planned = Number(shot.duration) || parts.at(-1).end;
  if (cues.length === 1 && cues[0].start <= 0.1 && cues[0].end >= planned - 0.1) return null;
  return {plannedDuration: planned, cues};
}

// 连场审片抽帧时间点：覆盖起幅、每个段内切点前后与子画面中点、落幅。
export function batchReviewTimes(batch, plannedDuration, duration, maxFrames = 24) {
  const parts = Array.isArray(batch?.parts) ? batch.parts : isBatch(batch?.video_prompt) ? batchParts(batch.video_prompt) : [];
  if (!parts.length || !(duration > 0)) return null;
  const endLimit = Math.max(0, duration - 0.05);
  const timed = parts.every(p => p.start !== undefined && p.end > p.start);
  const planned = Number(plannedDuration) || (timed ? parts.at(-1).end : duration) || duration;
  const scale = planned > 0 ? duration / planned : 1;
  const raw = [0];
  parts.forEach((p, i) => {
    const s = (timed ? p.start : (i * duration) / parts.length) * scale;
    const e = (timed ? p.end : ((i + 1) * duration) / parts.length) * scale;
    if (i > 0) {
      raw.push(Math.max(0, s - 0.15), Math.min(endLimit, s + 0.15));
    }
    raw.push((s + e) / 2);
  });
  raw.push(endLimit);
  const deduped = [];
  for (const t of raw.map(v => Math.round(Math.max(0, Math.min(endLimit, v)) * 100) / 100).sort((a, b) => a - b)) {
    if (!deduped.length || t - deduped.at(-1) >= 0.05) deduped.push(t);
  }
  if (deduped.length <= maxFrames) return deduped;
  const step = (deduped.length - 1) / (maxFrames - 1);
  return Array.from({length: maxFrames}, (_, i) => deduped[Math.round(i * step)]);
}
