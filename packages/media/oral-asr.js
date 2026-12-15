// Unscripted speech must come from a recognizer. Never turn a VAD time span
// or a supplied script into a purported transcription.
import { isUtf8 } from 'node:buffer';
import { recognizer } from './runtime/asr.js';
import { runRecognizer } from './runtime/transcribe.js';
export { recognizer };
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { locate, MediaError, probe, run } from './tools.js';

const step = 'oral_asr';
const failure = (code, message) => new MediaError(code, message, { step });

export function oralAsrStatus(tool=recognizer()) {
  const { ffmpeg, ffprobe } = locate();
  return { available: Boolean(tool && ffmpeg && ffprobe), engine: tool?.engine ?? null,
    model: tool ? path.basename(tool.model) : null };
}

// whisper.cpp uses millisecond offsets, OpenAI Whisper uses seconds. Retain
// only measured word times. Never estimate boundaries from character counts.
function span(item, from, to) {
  const start = item?.offsets ? item.offsets.from / 1000 : item?.start;
  const end = item?.offsets ? item.offsets.to / 1000 : item?.end;
  const text = item?.text ?? item?.word;
  if (!Number.isFinite(start) || !Number.isFinite(end) || Math.min(end, to) <= Math.max(start, from)
    || typeof text !== 'string' || !text.trim() || /^\s*(?:\[.*\]|<\|.*\|>)\s*$/u.test(text)) return null;
  const speaker=typeof item.speaker==='string'&&/^SPEAKER_\d{1,4}$/.test(item.speaker)?item.speaker:null;
  return { start: Math.max(start, from), end: Math.min(end, to), text, ...(speaker&&{speaker}) };
}

// A Chinese character can span two BPE tokens. Older whisper.cpp versions
// write those bytes into separate JSON strings. Decode them as one word
// using the earliest start and latest end, keeping the sentence intact.
export function readTranscript(buffer) {
  const data = JSON.parse(buffer.toString('utf8'));
  if (isUtf8(buffer) || !Array.isArray(data.transcription)) return data;
  const raw = JSON.parse(buffer.toString('latin1')).transcription;
  for (const [i, line] of data.transcription.entries()) {
    const tokens = [];
    let pending = '', from;
    for (const token of raw[i].tokens ?? []) {
      if (!pending) from = token.offsets?.from;
      pending += token.text;
      const bytes = Buffer.from(pending, 'latin1');
      if (!isUtf8(bytes)) continue;
      tokens.push({ ...token, text: bytes.toString('utf8'), offsets: { from, to: token.offsets?.to } });
      pending = '';
    }
    line.tokens = tokens;
  }
  return data;
}

function timedWords(line, phrase) {
  const words = [];
  let prefix = '';
  for (const token of Array.isArray(line.words) ? line.words : line.tokens ?? []) {
    const word = span(token, phrase.start, phrase.end);
    if (word) {
      words.push({ ...word, text: prefix + word.text });
      prefix = '';
      continue;
    }
    // Chinese characters can share a boundary. Keep them attached to a measured
    // neighbour instead of discarding the timing of the whole line.
    const text = token.text ?? token.word;
    if (typeof text !== 'string' || !text.trim() || /^\s*(?:\[.*\]|<\|.*\|>)\s*$/u.test(text)) continue;
    const point = token.offsets ? token.offsets.from === token.offsets.to : token.start === token.end;
    if (!point) continue;
    if (words.length && !/[。！？!?；;，,]$/u.test(words.at(-1).text)) words.at(-1).text += text;
    else prefix += text;
  }
  return words;
}

// Whisper sometimes emits a parenthesized credit on music or a test tone.
export function isCaptionCredit(text) {
  return /^[（(]\s*(?:字幕(?:製作|制作|提供)|subtitles? by)\s*[:：]?[^()（）]{0,60}[)）]$/iu.test(text.trim());
}

function segmentsFrom(data, duration) {
  const segments = [];
  const lines = data?.transcription ?? data?.segments;
  if (!Array.isArray(lines)) throw failure('ASR_FAILED', '离线转写结果缺少时间轴。');
  for (const line of lines) {
    const phrase = span(line, segments.at(-1)?.end ?? 0, duration);
    if (!phrase || isCaptionCredit(phrase.text)) continue;
    phrase.text = phrase.text.trim();
    const words = timedWords(line, phrase);
    // Some C++ token strings are UTF-8 byte fragments. Only use a split
    // when its text can be reproduced from the actual time-stamped words.
    if (!words.length || words.map(w => w.text).join('').trim() !== phrase.text
      || words.some((w, i) => i && w.start < words[i - 1].end)) {
      segments.push(phrase);
      continue;
    }
    let begin = 0;
    for (let i = 0; i < words.length; i++) {
      const current = words[i], next = words[i + 1];
      if (next && (!current.speaker||!next.speaker||current.speaker===next.speaker) && next.start - current.end < 0.45 && !/[。！？!?；;，,]\s*$/u.test(current.text)) continue;
      const group = words.slice(begin, i + 1);
      const speaker=group[0].speaker??phrase.speaker;
      segments.push({ ...(speaker&&{speaker}),start: group[0].start, end: current.end, text: group.map(w => w.text).join('').trim(), words: group });
      begin = i + 1;
    }
  }
  if (!segments.length) throw failure('ASR_EMPTY', '未识别出带时间戳的语音，可补充带时间码的转写稿。');
  return segments;
}

export async function transcribeOral(file, { signal, language = 'zh', tool = recognizer() } = {}) {
  if (!tool) throw failure('ASR_UNAVAILABLE', '未找到离线 Whisper 和本地模型，可补充带时间码的转写稿。');
  if (!/^(?:[a-z]{2,3}|auto)$/i.test(language)) throw failure('INVALID_INPUT', '请使用语言代码，例如 zh、en 或 auto。');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-oral-asr-'));
  const base = path.join(dir, 'audio'), wav = base + '.wav';
  try {
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-map', '0:a:0', '-vn', '-ar', '16000', '-ac', '1',
      '-c:a', 'pcm_s16le', wav], { step, signal });
    const { duration } = await probe(wav, { step, signal });
    if (!(duration > 0)) throw failure('ASR_EMPTY', '没有可转写的音频。');
    const json = readTranscript(await runRecognizer(tool,wav,{signal,language}));
    return { engine: tool.engine, segments: segmentsFrom(json, duration) };
  } catch (error) {
    if (signal?.aborted) throw failure('INTERRUPTED', '已中断口播转写。');
    if (error instanceof MediaError) throw error;
    throw failure('ASR_FAILED', error.killed ? '离线转写超时。' : '离线转写失败，请检查本地模型与语音工具或提供带时间码的转写稿。');
  } finally {
    fs.rmSync(dir, { force: true, recursive: true });
  }
}
