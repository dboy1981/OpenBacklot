// 按场时长预算：剧本定稿后、画图之前，先算清每一场（或原稿写明时长的每一段）该占多少秒，
// 再和分镜里实际排的秒数对账。时长问题在分镜阶段才暴露，往往要拆镜、改切分，前面的分镜跟着返工。
// 不调用模型，只用剧本和分镜里能数出来的东西。
import {DIALOGUE} from './scene-batch.js';
import {estimateSpeech,actionSeconds,SPOKEN_RATE,ACTION_CHARS_PER_SECOND} from './speech.js';

const SPOKEN = SPOKEN_RATE; // 全流程同一口径，见 speech.js
const DECLARED = /时长\s*[：:]\s*(\d+(?:\.\d+)?)\s*秒/;
const SEGMENT = /^△\s*第[一二三四五六七八九十百\d]+段[｜|]/;

const clean = (text) => String(text || '').replace(/[\s"“”'‘’…。，,.!！?？—\-]/g, '').toLowerCase();
const place = (name) => String(name || '').split('·')[0].trim();
const round = (n) => Math.round(n * 10) / 10;

// 文字短不代表舞步短。只在节拍能独立对上镜长时解释字数估时，保留原始提示供复核。
const DANCE_MOVE = /屈膝|弹肩|摆肩|抖肩|点脚|点地|开合|摆臂|甩臂|转身|侧转|旋转|滑步|滑回|侧滑|交叉步|踏步|踢腿|跳跃|起跳|蹦跳|扭腰|摆胯|摇摆|舞步|跳舞/u;
const HOLD = /定住|定格|收势|收拍|停住|停稳/u;
const TIME_TOLERANCE = 0.03; // 容纳按百分之一秒书写的拍点

function danceTiming(shot) {
  const duration = Number(shot.duration);
  const prompt = String(shot.video_prompt || '');
  const text = [shot.action, prompt].join('\n');
  if (shot.line || !(duration > 0) || !/街舞|舞步|舞蹈|跳舞|独舞|舞段|编舞|齐舞/u.test(text) || !DANCE_MOVE.test(text)) return null;
  const tempos = new Set([...text.matchAll(/(\d+(?:\.\d+)?)\s*BPM/giu)].map(m => Number(m[1])));
  const [bpm] = tempos;
  if (tempos.size !== 1 || !(bpm > 0)) return null;
  const beat = 60 / bpm;
  const beats = Math.round(duration / beat);
  const close = (a, b) => Math.abs(a - b) <= TIME_TOLERANCE;
  if (!Number.isSafeInteger(beats) || beats < 1 || !close(beats * beat, duration)) return null;

  const counts = [...text.matchAll(/(?<![第\d.])(\d+)\s*(个八)?拍/gu)].map(m => Number(m[1]) * (m[2] ? 8 : 1));
  if (counts.some(n => n !== beats)) return null;
  // 既接受完整区间，也接受“0至3.75秒…；至7.5秒…”的连续简写。
  const markers = [...prompt.matchAll(/(?:(?:(\d+(?:\.\d+)?)\s*秒?\s*)?([至到–—~～-])\s*)?(\d+(?:\.\d+)?)\s*秒/gu)];
  // 标注的总长不是动作时间码，和镜长冲突时不能拿拍数放行。
  if (markers.length && !markers[0][2] && /(?:共|总长|时长|合计)\s*[：:]?\s*$/u.test(prompt.slice(0, markers[0].index))) {
    if (!close(Number(markers.shift()[3]), duration)) return null;
  }
  if (!counts.length && markers.length < 2) return null;
  let cursor = 0;
  let hold = false;
  for (const [i, m] of markers.entries()) {
    const end = Number(m[3]);
    const body = prompt.slice(m.index + m[0].length, markers[i + 1]?.index);
    if (!(end > cursor) || end > duration + TIME_TOLERANCE || !close(end, Math.round(end / beat) * beat)) return null;
    if (m[2]) {
      if ((!i && !m[1]) || (m[1] && !close(Number(m[1]), cursor)) || !DANCE_MOVE.test(body)) return null;
    } else {
      // 末拍的单点时间码只证明定格。上一段之后仍须写明如何跳到这一拍。
      if (!i || i !== markers.length - 1 || !close(end, duration - beat) || !HOLD.test(body)) return null;
      const before = prompt.slice(markers[i - 1].index, m.index).split(/[；;。\n]/u);
      if (before.length < 2 || !DANCE_MOVE.test(before.at(-1))) return null;
      hold = true;
    }
    cursor = end;
  }
  if (markers.length && !hold && !close(cursor, duration)) return null;
  const timing = markers.length ? `，分段拍点为 ${markers.map(m => m[3]).join('、')} 秒${hold ? '，末拍定格' : ''}` : '';
  return `#${shot.seq} 舞步按 ${bpm} BPM 编排，${beats} 拍 × 60 ÷ ${bpm} = ${Number((beats * beat).toFixed(3))} 秒${timing}。`;
}

// 把剧本切成场景：地点、台词、动作行、估计秒数，以及原稿在这一场开头写明的段时长。
export function scriptScenes(script) {
  const scenes = [];
  let current = null;
  for (const raw of String(script || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const head = /^【场景\s*(\d+)】\s*(.*)$/.exec(line);
    if (head) {
      current = {no: Number(head[1]), location: place(head[2].split(/[，,\s]/)[0]), heading: head[2].trim(), lines: [], actions: [], declared: null, label: ''};
      scenes.push(current);
      continue;
    }
    if (!current) continue;
    if (SEGMENT.test(line)) {
      const declared = DECLARED.exec(line);
      if (declared && current.declared == null) current.declared = Number(declared[1]);
      current.label = line.replace(/^△\s*/, '').split(/[｜|]/).slice(0, 2).join('｜');
      continue;
    }
    if (line.startsWith('△')) { current.actions.push(line.slice(1).trim()); continue; }
    const talk = DIALOGUE.exec(line);
    if (talk) current.lines.push({speaker: talk[1], text: talk[2].trim()});
  }
  for (const scene of scenes) {
    const speech = scene.lines.reduce((sum, l) => sum + estimateSpeech(l.text, SPOKEN).seconds, 0);
    const action = scene.actions.reduce((sum, a) => sum + actionSeconds(a), 0);
    Object.assign(scene, {speechSeconds: round(speech), actionSeconds: round(action), estimate: Math.round(speech + action)});
  }
  return scenes;
}

// 原稿写了“第N段｜…｜时长：20秒”时，一段可能跨好几场：从写明时长的那场起，到下一个写明时长的场之前。
// 没写的就一场一段，用估计值。
function segmentsOf(scenes) {
  const marked = scenes.some(s => s.declared != null);
  if (!marked) return scenes.map(s => ({scenes: [s], target: s.estimate, declared: false, label: `场景${s.no} ${s.heading}`}));
  const segments = [];
  for (const scene of scenes) {
    if (scene.declared != null || !segments.length) segments.push({scenes: [], target: scene.declared ?? 0, declared: scene.declared != null, label: scene.label || `场景${scene.no} ${scene.heading}`});
    segments.at(-1).scenes.push(scene);
  }
  for (const seg of segments) if (!seg.declared) seg.target = seg.scenes.reduce((n, s) => n + s.estimate, 0);
  return segments;
}

// 镜头归到哪一场：先用台词在剧本里找；没台词的跟着上一镜（同一地点时），否则找后面第一个同地点的场。
export function assignShots(scenes, shots) {
  const owner = new Map();
  let cursor = 0;
  for (const shot of shots) {
    const line = clean(shot.line);
    let found = -1;
    if (line) {
      // 一镜的台词可能跨两场（上一场的尾句和下一场的几句拼在一起）：归到台词占得最多的那场
      const scores = scenes.map(s => s.lines.reduce((n, l) => {
        const text = clean(l.text);
        return n + (text.includes(line) ? line.length : text.length >= 4 && line.includes(text) ? text.length : 0);
      }, 0));
      const best = Math.max(0, ...scores);
      if (best) found = scores.findIndex((n, i) => n === best && i >= cursor) >= 0 ? scores.findIndex((n, i) => n === best && i >= cursor) : scores.indexOf(best);
    }
    if (found < 0) {
      // 没台词的镜头：在当前场和后面两场里找。地点相同最有分量；剧本动作里提到这个地点、写到这镜的人物也算
      // （“山路另一端，团团闻着气味赶来”这种插在别场里的画面）。
      const loc = place(shot.scene);
      let best = 0;
      for (let i = cursor; i < Math.min(scenes.length, cursor + 3); i++) {
        const s = scenes[i];
        const text = s.actions.join('');
        const score = (s.location === loc ? 3 : loc && text.includes(loc) ? 1 : 0) +
          (shot.characters || []).filter(name => text.includes(name)).length - (i - cursor) * 0.1;
        if (score > best) { best = score; found = i; }
      }
      if (found < 0) found = cursor < scenes.length ? cursor : -1;
    }
    if (found >= 0) { owner.set(shot.seq, found); cursor = found; }
  }
  return owner;
}

export function timeBudget(script, shots, {runtime = null, maxSeconds = null} = {}) {
  const scenes = scriptScenes(script);
  const owner = assignShots(scenes, shots);
  const segments = segmentsOf(scenes);
  const sceneSegment = new Map();
  segments.forEach((seg, i) => seg.scenes.forEach(s => sceneSegment.set(s, i)));
  const rows = segments.map(seg => ({label: seg.label, scenes: seg.scenes.map(s => s.no), location: [...new Set(seg.scenes.map(s => s.location))].join('、'),
    target: seg.target, targetFrom: seg.declared ? '原稿写明' : '按台词和动作估计', speechSeconds: round(seg.scenes.reduce((n, s) => n + s.speechSeconds, 0)),
    shots: [], shotSeconds: 0}));
  const unplaced = [];
  const timing = new Map();
  for (const shot of shots) {
    const i = owner.get(shot.seq);
    if (i == null) { unplaced.push(shot.seq); continue; }
    const row = rows[sceneSegment.get(scenes[i])];
    row.shots.push(shot.seq);
    row.shotSeconds += Number(shot.duration) || 0;
    if (!scenes[i].lines.length && (!maxSeconds || Number(shot.duration) <= maxSeconds)) {
      const evidence = danceTiming(shot);
      if (evidence) timing.set(shot.seq, evidence);
    }
  }
  const findings = [];
  for (const row of rows) {
    const gap = row.shotSeconds - row.target;
    const tolerance = Math.max(5, row.target * 0.25);
    row.gap = gap;
    if (!row.shots.length) row.verdict = '没有镜头';
    else if (row.shotSeconds < row.speechSeconds) row.verdict = '台词放不下';
    else if (Math.abs(gap) > tolerance) row.verdict = gap > 0 ? '偏长' : '偏短';
    else row.verdict = '合适';
    if (row.verdict === '没有镜头') findings.push({level: 'warn', where: row.label, text: `剧本这一段（场景${row.scenes.join('、')}）没有分到镜头，核对是否漏拍或已并入别的镜头`});
    else if (row.verdict === '台词放不下') findings.push({level: 'warn', where: row.label, text: `镜头共 ${row.shotSeconds} 秒，光台词就要约 ${Math.ceil(row.speechSeconds)} 秒，需要加时或拆镜`});
    else if (row.verdict !== '合适') {
      const finding = {level: gap > 0 ? 'warn' : 'info', where: row.label, text: `镜头共 ${row.shotSeconds} 秒，预算 ${row.target} 秒（${row.targetFrom}），${gap > 0 ? '多' : '少'} ${Math.abs(gap)} 秒`};
      if (row.verdict === '偏长' && row.targetFrom === '按台词和动作估计') finding.estimateOnly = true;
      if (finding.estimateOnly && row.shots.every(seq => timing.has(seq))) {
        finding.resolution = {kind: 'justified', evidence: row.shots.map(seq => timing.get(seq)).join(' ')};
      }
      findings.push(finding);
    }
  }
  const tight = [];
  for (const shot of shots) {
    if (!shot.line) continue;
    const need = estimateSpeech(shot.line, SPOKEN).seconds;
    const duration = Number(shot.duration) || 0;
    if (duration && need > duration) tight.push({seq: shot.seq, seconds: duration, speech: round(need), text: '台词说不完'});
  }
  // 反方向：镜头比它装的内容长得多。台词加动作描写要几秒就给几秒，多出来的只会拍成站着等。
  const slack = [];
  for (const shot of shots) {
    if (shot.code || shot.code_template) continue;
    const duration = Number(shot.duration) || 0;
    const need = (shot.line ? estimateSpeech(shot.line, SPOKEN).seconds : 0) + actionSeconds(shot.action);
    if (duration - need >= 2 && duration >= need * 1.5) {
      slack.push({seq: shot.seq, seconds: duration, need: round(need)});
      const finding = {level: 'warn', estimateOnly: true, where: `#${shot.seq}`, seq: shot.seq, text: `镜头排了 ${duration} 秒，台词加动作大约只要 ${Math.max(1, Math.ceil(need))} 秒，留白与表演时长可自行判断`};
      if (timing.has(shot.seq)) finding.resolution = {kind: 'justified', evidence: timing.get(shot.seq)};
      findings.push(finding);
    }
  }
  if (maxSeconds) for (const shot of shots) if (Number(shot.duration) > maxSeconds) tight.push({seq: shot.seq, seconds: Number(shot.duration), text: `超过单镜上限 ${maxSeconds} 秒`});
  const total = shots.reduce((n, s) => n + (Number(s.duration) || 0), 0);
  const planned = rows.reduce((n, r) => n + r.target, 0);
  const episode = {shotSeconds: total, budgetSeconds: planned, runtime: runtime?.label || null};
  if (runtime) {
    const low = runtime.min * 0.9, high = runtime.max * 1.1;
    episode.verdict = total < low ? '偏短' : total > high ? '偏长' : '合适';
    if (episode.verdict !== '合适') findings.unshift({level: 'warn', where: '整集', text: `分镜合计 ${total} 秒，目标 ${runtime.label}`});
    // 有片长预算时，各段按剧本估出来的数只是分配比例，不能反过来给超长的分镜背书。
    if (planned > runtime.max * 1.2) findings.unshift({level: 'warn', estimateOnly:true, where: '整集', text: `剧本各段估时合计 ${planned} 秒，已超过片长预算 ${runtime.label}，以实际表演为准`});
    else
    if (planned < runtime.min * 0.75 || planned > runtime.max * 1.25) findings.unshift({level: 'info', where: '整集', text: `各段预算合计 ${planned} 秒，和目标 ${runtime.label} 差得多：剧本篇幅本身可能就不够或超了`});
  }
  if (unplaced.length) findings.push({level: 'info', where: '分镜', text: `镜 ${unplaced.join('、')} 没能对上剧本的场次，按地点也找不到`});
  return {episode, segments: rows, tight, slack, findings,
    method: `预算优先用原稿写明的“时长：N秒”；没写的按台词（中文每秒 ${SPOKEN.chinesePerSecond} 字、英文每秒 ${SPOKEN.wordsPerSecond} 词）加动作描写（约 ${ACTION_CHARS_PER_SECOND} 字 1 秒；打斗、推搡这类有身体接触的动作每个至少 1 秒）估计。只是排镜参考，实际以试配音和原速看片为准。`};
}
