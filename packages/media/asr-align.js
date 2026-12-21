// Dialogue uses exactly the same local weights and timing parser as oral editing.
import fs from 'node:fs';
import { run, probe } from './tools.js';
import { recognizer, transcribeOral } from './oral-asr.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export function detectLocalAsr() {
  return recognizer() ?? {engine:'ffmpeg-vad',bin:null,model:null};
}

/**
 * 利用 FFmpeg silencedetect 检测音频中的有效发声区间（VAD）。
 */
export async function detectSpeechIntervals(file, {
  thresholdDb = -34,
  minSilenceSec = 0.22,
  minSpeechSec = 0.12,
  signal,
  step = 'asr_vad'
} = {}) {
  const info = await probe(file, { signal, step });
  const totalDur = Number(info.audio?.duration ?? info.duration) || 0;
  if (!info.audio || totalDur <= 0.1) return { duration: totalDur, speechRanges: [], silences: [] };

  const runSilencePass = async db => {
    const { stderr } = await run('ffmpeg', [
      '-hide_banner', '-nostats', '-i', file, '-map', '0:a:0',
      '-af', `highpass=f=85,lowpass=f=3800,silencedetect=n=${db}dB:d=${minSilenceSec}`,
      '-f', 'null', '-'
    ], { step, signal, timeoutMs: 30_000 });
    const silences = [];
    const starts = [];
    for (const line of stderr.split(/\r?\n/)) {
      const s = /silence_start:\s*([\d.]+)/.exec(line);
      if (s) starts.push(Number(s[1]));
      const e = /silence_end:\s*([\d.]+)/.exec(line);
      if (e && starts.length) silences.push([starts.shift(), Number(e[1])]);
    }
    if (starts.length) silences.push([starts.shift(), totalDur]);
    const speechRanges = [];
    let cursor = 0;
    for (const [ss, se] of silences) {
      if (ss - cursor >= minSpeechSec) {
        speechRanges.push({ start: Number(cursor.toFixed(3)), end: Number(ss.toFixed(3)) });
      }
      cursor = Math.max(cursor, se);
    }
    if (totalDur - cursor >= minSpeechSec) {
      speechRanges.push({ start: Number(cursor.toFixed(3)), end: Number(totalDur.toFixed(3)) });
    }
    return { speechRanges, silences };
  };

  let { speechRanges, silences } = await runSilencePass(thresholdDb);
  // AI video clips often carry -32dB..-22dB ambient room noise/SFX that hides lead-in silence
  // from a fixed -34dB threshold. When a >=1.8s clip has no silence or starts immediately at <=0.2s,
  // check speech-band peak vs mean loudness and retry at a broadcast speech gate (maxDb - 14dB).
  const leadStartsAtZero = speechRanges.length > 0 && speechRanges[0].start <= 0.2;
  if (totalDur >= 1.8 && (silences.length === 0 || leadStartsAtZero)) {
    try {
      const { stderr: volErr } = await run('ffmpeg', [
        '-hide_banner', '-nostats', '-i', file, '-map', '0:a:0',
        '-af', 'highpass=f=120,lowpass=f=3600,volumedetect',
        '-f', 'null', '-'
      ], { step, signal, timeoutMs: 20_000 });
      const meanM = /mean_volume:\s*(-?[\d.]+)\s*dB/i.exec(volErr);
      const maxM = /max_volume:\s*(-?[\d.]+)\s*dB/i.exec(volErr);
      if (meanM && maxM) {
        const meanDb = Number(meanM[1]), maxDb = Number(maxM[1]);
        if (Number.isFinite(meanDb) && Number.isFinite(maxDb) && maxDb - meanDb >= 6) {
          const adaptiveDb = Math.round(clamp(maxDb - 14, thresholdDb + 4, -14));
          if (adaptiveDb > thresholdDb) {
            const retried = await runSilencePass(adaptiveDb);
            if (retried.speechRanges.length) {
              speechRanges = retried.speechRanges;
              silences = retried.silences;
            }
          }
        }
      }
    } catch {}
  }
  return { duration: Number(totalDur.toFixed(3)), speechRanges, silences };
}

/**
 * 将一句对白按中文/英文标点拆分为自然短句，过长分句自动二次切分以适配竖屏单行可读性。
 */
export function splitDialogueClauses(text, maxChars = 18) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const rawParts = clean
    .split(/(?<=[。！？!?；;，,、…])/u)
    .map(s => s.trim())
    .filter(Boolean);
  const isPunctOnly = s => /^[\p{P}\p{S}\s]+$/u.test(s);
  const endsSentence = s => /[。！？!?；;…]$/.test(s);
  const clauses = [];
  for (const part of rawParts) {
    if (isPunctOnly(part)) {
      if (clauses.length) clauses[clauses.length - 1] += part;
      continue;
    }
    if (part.length <= maxChars) {
      // 极短碎片（<=3字）仅在不跨句末标点（。！？；…）时并入前一句，避免把下一句开头“完了，”提前剧透到上一句。
      const prev = clauses.at(-1);
      if (prev && !endsSentence(prev) && part.length <= 3 && prev.length + part.length <= maxChars) {
        clauses[clauses.length - 1] = prev + part;
      } else {
        clauses.push(part);
      }
    } else {
      // 允许句末标点附着在前一段（避免 19 字句子末位孤立出现单个“。”）
      const chars = [...part];
      let i = 0;
      while (i < chars.length) {
        let end = Math.min(chars.length, i + maxChars);
        if (end < chars.length) {
          const rest = chars.slice(end).join('');
          if (isPunctOnly(rest)) {
            end = chars.length;
          } else if (chars.length - end <= 2 && end - i > 6) {
            // 避免尾部残余 1–2 字孤立片段，均衡切分
            end = Math.ceil((i + chars.length) / 2);
          }
        }
        const chunk = chars.slice(i, end).join('').trim();
        if (chunk && !isPunctOnly(chunk)) clauses.push(chunk);
        else if (chunk && clauses.length) clauses[clauses.length - 1] += chunk;
        i = end;
      }
    }
  }
  return clauses.length ? clauses : [clean];
}

function charWeight(str) {
  let w = 0;
  for (const ch of String(str || '')) {
    if (/[。！？!?；;…]/.test(ch)) w += 0.45;
    else if (/[，,、]/.test(ch)) w += 0.25;
    else if (/\s/.test(ch)) w += 0.1;
    else w += 1;
  }
  return Math.max(0.5, w);
}

/**
 * 将台词分句映射到检测到的发声区间上，生成精准的字幕 cues 与词/字级近似时间戳。
 */
export function mapTextToSpeechRanges(text, speechRanges = [], totalDuration = 0, { offset = 0 } = {}) {
  const clauses = splitDialogueClauses(text);
  if (!clauses.length) return { cues: [], words: [] };
  const ranges = (Array.isArray(speechRanges) ? speechRanges : [])
    .filter(r => Number.isFinite(r?.start) && Number.isFinite(r?.end) && r.end - r.start > 0.05)
    .sort((a, b) => a.start - b.start);

  const activeRanges = ranges.length
    ? ranges
    : [{ start: 0, end: Math.max(0.4, Number(totalDuration) || 2) }];
  const totalSpeech = activeRanges.reduce((sum, r) => sum + (r.end - r.start), 0);
  const weights = clauses.map(charWeight);
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  // Build piecewise linear mapping from speech-time u in [0, totalSpeech] to wall-clock t
  const speechToWall = u => {
    let rem = clamp(u, 0, totalSpeech);
    for (const r of activeRanges) {
      const len = r.end - r.start;
      if (rem <= len + 1e-6) return r.start + Math.min(rem, len);
      rem -= len;
    }
    return activeRanges.at(-1).end;
  };

  const cues = [];
  const words = [];
  let accW = 0;
  for (let i = 0; i < clauses.length; i++) {
    const u0 = (accW / totalWeight) * totalSpeech;
    accW += weights[i];
    const u1 = (accW / totalWeight) * totalSpeech;
    const cs = Number((offset + speechToWall(u0)).toFixed(3));
    const ce = Number(Math.max(cs + 0.12, offset + speechToWall(u1)).toFixed(3));
    const tokens = [...clauses[i]];
    const cueWords = [];
    const span = Math.max(0.08, ce - cs);
    tokens.forEach((ch, idx) => {
      const ws = Number((cs + (idx / tokens.length) * span).toFixed(3));
      const we = Number((cs + ((idx + 1) / tokens.length) * span).toFixed(3));
      const wObj = { word: ch, start: ws, end: we };
      cueWords.push(wObj);
      words.push(wObj);
    });
    cues.push({ start: cs, end: ce, text: clauses[i], words: cueWords });
  }
  return { cues, words };
}

/**
 * 对单镜音频/配音执行本地 ASR / VAD 对齐。
 * 支持注入 custom asrRunner 供测试或外部本地引擎扩展；未装 Whisper 时无缝回退 FFmpeg VAD。
 */
export async function alignDialogueToAudio({
  file,
  line = '',
  offset = 0,
  duration = null,
  language = 'zh',
  asrRunner = null,
  signal,
  step = 'asr_align'
}) {
  if (!file || !fs.existsSync(file)) {
    const mapped = mapTextToSpeechRanges(line, [], duration || 0, { offset });
    return { engine: 'fallback', speechRanges: [], cues: mapped.cues, words: mapped.words };
  }

  let asrResult = null;
  if (typeof asrRunner === 'function') {
    asrResult = await asrRunner({ file, line, language, signal });
  } else {
    const tool = recognizer();
    if (tool) {
      try {
        const {engine,segments}=await transcribeOral(file,{signal,language,tool});
        asrResult={engine,speechRanges:segments.map(({start,end,text})=>({start,end,text})),
          words:segments.flatMap(s=>(s.words??[]).map(({text,start,end})=>({word:text,start,end})))};
      } catch(error) {
        signal?.throwIfAborted();
        if(!['ASR_FAILED','ASR_EMPTY','ASR_UNAVAILABLE'].includes(error.code))throw error;
      }
    }
  }

  if (asrResult && (asrResult.speechRanges?.length || asrResult.words?.length)) {
    const rawWords = (asrResult.words ?? [])
      .map(w => ({ word: String(w.word ?? '').trim(), start: Number(w.start || 0), end: Number(w.end || w.start || 0) }))
      .filter(w => w.word && !/^[\p{P}\p{S}\s]+$/u.test(w.word) && w.end > w.start);
    let ranges = asrResult.speechRanges?.length
      ? asrResult.speechRanges.map(r => ({ ...r }))
      : [{ start: rawWords[0]?.start ?? asrResult.words[0].start, end: rawWords.at(-1)?.end ?? asrResult.words.at(-1).end }];
    // 用词级时间戳收紧段首尾空白
    if (rawWords.length) {
      ranges = ranges.map(r => {
        const inside = rawWords.filter(w => w.start >= r.start - 0.05 && w.end <= r.end + 0.05);
        if (!inside.length) return r;
        const ws = Math.max(r.start, inside[0].start);
        const we = Math.min(r.end, inside.at(-1).end);
        return we - ws >= 0.12 ? { ...r, start: Number(ws.toFixed(3)), end: Number(we.toFixed(3)) } : r;
      });
    }
    // Whisper 段首常带入片头静音（例如 0.0s 起报，实际 2.3s 才开口）；用声学 VAD 交叉校验并裁去段前静默。
    if (ranges.length && ranges[0].start <= 0.3 && file && fs.existsSync(file)) {
      try {
        const vad = await detectSpeechIntervals(file, { signal, step: 'asr_vad_tighten' });
        const firstVad = vad.speechRanges.find(v => v.end - v.start >= 0.15);
        if (firstVad && firstVad.start - ranges[0].start >= 0.35 && firstVad.start < ranges[0].end - 0.3) {
          ranges[0] = { ...ranges[0], start: Number(firstVad.start.toFixed(3)) };
        }
      } catch {}
    }
    const shiftedWords = (asrResult.words ?? []).map(w => ({
      word: String(w.word ?? ''),
      start: Number((offset + Number(w.start || 0)).toFixed(3)),
      end: Number((offset + Number(w.end || w.start || 0)).toFixed(3))
    })).filter(w => w.word && w.end > w.start);
    const mapped = line
      ? mapTextToSpeechRanges(line, ranges, duration || ranges.at(-1).end, { offset })
      : {
          cues: ranges.map(r => ({ start: Number((offset + r.start).toFixed(3)), end: Number((offset + r.end).toFixed(3)), text: r.text ?? shiftedWords.filter(w=>w.start>=offset+r.start && w.end<=offset+r.end).map(w=>w.word).join('') })),
          words: shiftedWords
        };
    const cues = mapped.cues.map(c => {
      if (!shiftedWords.length) return c;
      const inCue = shiftedWords.filter(w => w.start >= c.start - 0.08 && w.end <= c.end + 0.08);
      // Preserve authored text, even if the recognizer changed a character.
      return inCue.length && inCue.map(w=>w.word).join('').trim()===c.text.trim()
        ? { ...c, words: inCue, measuredWords: true } : c;
    });
    return {
      engine: asrResult.engine || 'asr',
      speechRanges: ranges.map(r => ({ start: Number((offset + r.start).toFixed(3)), end: Number((offset + r.end).toFixed(3)) })),
      cues,
      words: shiftedWords.length ? shiftedWords : mapped.words
    };
  }

  // Built-in FFmpeg acoustic VAD alignment (always available offline!)
  const vad = await detectSpeechIntervals(file, { signal, step });
  const mapped = mapTextToSpeechRanges(line, vad.speechRanges, duration || vad.duration, { offset });
  return {
    engine: 'ffmpeg-vad',
    duration: vad.duration,
    speechRanges: vad.speechRanges.map(r => ({ start: Number((offset + r.start).toFixed(3)), end: Number((offset + r.end).toFixed(3)) })),
    silences: vad.silences,
    cues: mapped.cues,
    words: mapped.words
  };
}

function assTime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const cs = Math.min(99, Math.round((s - Math.floor(s)) * 100));
  const pad = n => String(n).padStart(2, '0');
  return `${h}:${pad(m)}:${pad(sec)}.${pad(cs)}`;
}

/**
 * 生成带词级高亮（Karaoke \kf）的动态 ASS 字幕，供 libass 硬字幕直接烧录。
 */
export function buildDynamicAss(cues = [], { width = 720, height = 1280, fontName = 'PingFang SC', highlightColor = '&H0000E5FF', layout } = {}) {
  const fontSize = layout?.fontSize ?? Math.max(24, Math.round(width * 0.048));
  const marginV = layout?.marginV ?? Math.round(height * 0.075);
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${fontName},${fontSize},${highlightColor},&H00FFFFFF,&H00000000,&H80000000,1,0,0,0,100,100,1,0,1,2.5,1.2,2,${layout?.marginL ?? 36},${layout?.marginR ?? 36},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];

  const lines = [];
  for (const cue of cues) {
    if (!cue?.text || !(cue.end > cue.start)) continue;
    const esc = s => String(s).replace(/\{/g, '(').replace(/\}/g, ')').replace(/\r?\n/g, '\\N');
    let body;
    if (Array.isArray(cue.words) && cue.words.length > 1) {
      body = cue.words.map(w => {
        const durCs = Math.max(1, Math.round((Math.max(0.02, (w.end ?? cue.end) - (w.start ?? cue.start))) * 100));
        return `{\\kf${durCs}}${esc(w.word)}`;
      }).join('');
    } else {
      body = esc(cue.text);
    }
    lines.push(`Dialogue: 0,${assTime(cue.start)},${assTime(cue.end)},Default,,0,0,0,,${body}`);
  }
  return [...header, ...lines, ''].join('\n');
}
