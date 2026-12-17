// 口播剪辑清单。输入和输出均为秒，内部按毫秒计算，避免很多小切口累计漂移。
// 只提取有可靠边界的整句，绝不按字数猜测一句里口误的时间。
import { invalid } from './errors.js';
import {
  normalizeCaptionStyle,
  normalizeCallouts,
  estimateWordsFromCues,
  markEmphasisWords
} from '../media/caption-motion.js';

const defaults = {
  trimSilence: true, minPause: 0.85, keepPause: 0.36,
  trimFillers: true, trimRepeats: true, autoImages: true, imageDuration: 2.8
};
const ms = seconds => Math.round(seconds * 1000);
const sec = n => n / 1000;
const byTime = (a, b) => a.start - b.start || a.end - b.end;
const intersects = (a, b) => a.start < b.end && b.start < a.end;
const clean = s => s.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '');
const sensitive = /[\p{N}零〇二三四五六七八九十百千万萬亿億两兩不没沒无無未别別勿非否禁莫]|一(?!下|起|般|直|样|樣)|\b(?:no|not|never|don't|can't)\b/iu;
const correction = /不对|不對|错了|錯了|重说|重說|重来|重來|再来一遍|再來一遍|更正|口误|口誤|应该是|應該是|我是说|我是說|改口|说反|說反/u;

function settings(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('口播 options 须为对象');
  for (const [k, v] of Object.entries(raw)) {
    if (!Object.hasOwn(defaults, k) || typeof defaults[k] !== typeof v ||
        (typeof v === 'number' && (!Number.isFinite(v) || v < 0 || v > 600))) throw invalid('无效口播选项 ' + k);
  }
  const opts = { ...defaults, ...raw };
  if (opts.minPause < 0.2 || ms(opts.keepPause) >= ms(opts.minPause) || opts.imageDuration < 0.2) {
    throw invalid('minPause 至少 0.2 秒且须大于 keepPause，imageDuration 至少 0.2 秒');
  }
  return opts;
}

function array(value, label) {
  if (!Array.isArray(value)) throw invalid(label + ' 须为数组');
  return value;
}

function index(items, label) {
  const map = new Map();
  for (const item of array(items, label)) {
    if (typeof item?.id !== 'string' || !item.id.trim() || map.has(item.id)) throw invalid(label + ' 的 id 须非空且唯一');
    map.set(item.id, item);
  }
  return map;
}

function range(r, duration, label) {
  const { start, end } = r ?? {};
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || ms(end) > duration || ms(start) >= ms(end)) {
    throw invalid(label + ' 时间须在源片内且起点早于终点');
  }
  return { start: ms(start), end: ms(end) };
}

// 归并后每个时间点至多删除一次，同时保留成因供回看。
function union(intervals) {
  const result = [];
  for (const r of intervals.sort(byTime)) {
    const last = result.at(-1);
    if (!last || last.end < r.start) result.push({ ...r });
    else {
      last.end = Math.max(last.end, r.end);
      if (r.reason && !last.reason.split('、').includes(r.reason)) last.reason += '、' + r.reason;
    }
  }
  return result;
}

// 针对不相交的有序区间，找第一个终点在 t 之后的区间。
function after(ranges, t) {
  let lo = 0, hi = ranges.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ranges[mid].end <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function exclude(ranges, locked) {
  const result = [];
  for (const r of ranges) {
    let start = r.start;
    for (let i = after(locked, start); i < locked.length && locked[i].start < r.end; i++) {
      if (start < locked[i].start) result.push({ ...r, start, end: locked[i].start });
      start = locked[i].end;
    }
    if (start < r.end) result.push({ ...r, start });
  }
  return result;
}

function speechCuts(segments, blocked, opts, flag) {
  const sameSpeaker=(a,b)=>a.speaker===b.speaker;
  const cuts = [];
  let previousEnd = 0;
  // “今天我们……嗯……今天我们来介绍”中，先排除可安全去掉的犹豫词，再判断相邻重录。
  const lines = segments.filter((s, i) => {
    const prev = segments[i - 1], next = segments[i + 1];
    const overlap = previousEnd > s.start || next?.start < s.end;
    previousEnd = Math.max(previousEnd, s.end);
    const hesitation = /^(?:嗯|呃+|额+|額+|唔|um+|uh+)$/u.test(s.key);
    if (opts.trimFillers && hesitation && !overlap && prev && next && sameSpeaker(prev,s) && sameSpeaker(s,next) && s.end - s.start <= 900 &&
        (next.start - s.end <= 1800 || /[,，…]/u.test(s.text)) && s.start - prev.end < 1500 &&
        !/[?？!！]/u.test(prev.text + s.text) && !blocked.some(r => intersects(r, s))) {
      cuts.push({ start: s.start, end: s.end, reason: '独立犹豫词' });
      return false;
    }
    return true;
  });
  previousEnd = 0;
  for (const [i, s] of lines.entries()) {
    const next = lines[i + 1];
    const overlap = previousEnd > s.start || next?.start < s.end;
    previousEnd = Math.max(previousEnd, s.end);
    if (blocked.some(r => intersects(r, s))) continue;
    const cut = reason => cuts.push({ start: s.start, end: s.end, reason });
    const near = next && sameSpeaker(s,next) && next.start - s.end <= 1800;
    if (overlap) flag(s, '转写时间重叠，保留原声');
    else if (correction.test(s.text)) flag(s, '疑似口误或改口，核对前后原声');
    else if (/^(?:嗯+|呃+|额+|額+|啊+|唔+|那个|那個|就是|然后|然後|um+|uh+)$/u.test(s.key)) {
      if (opts.trimFillers) flag(s, '可能是语气或衔接词，保留待核');
    } else if (near && s.key.length >= 2 && next.key.startsWith(s.key)) {
      const exact = s.key === next.key;
      const restart = s.key.length >= 4 && /[…]|\.{2,}/u.test(s.text);
      const unsafe = sensitive.test(s.text + ' ' + next.text) || /[?？!！]/u.test(s.text + next.text) ||
        next.end > lines[i + 2]?.start || blocked.some(r => intersects(r, next));
      if (opts.trimRepeats && s.key.length >= 4 && (exact || restart) && !unsafe) cut('相邻重录，保留后一次');
      else if (opts.trimRepeats) flag(s, '疑似重录或强调，核对语义');
    } else if (near && s.key.length >= 3 && next.key.startsWith(s.key.slice(0, 2)) &&
               (sensitive.test(s.text) || sensitive.test(next.text))) {
      flag(s, '相邻说法涉及数字或否定，核对原声');
    } else if (/(.{4,})\1/u.test(s.key.slice(0, 256)) || /[，,]\s*(?:呃+|嗯+|额+|額+)[，,]/u.test(s.text)) {
      flag(s, '句内重复或犹豫，需更细的时间戳');
    }
  }
  return cuts;
}

function pauseCuts(silences, segments, duration, opts, flag) {
  if (!opts.trimSilence) return [];
  const cuts = [];
  let i = 0;
  for (const gap of silences) {
    if (gap.end - gap.start < ms(opts.minPause)) continue;
    while (i < segments.length && segments[i].end <= gap.start) i++;
    // 宽泛的转写句内可以有停顿。若任一句至少八成被判作静音，先保留可能的轻声口播。
    let conflict = gap.start === 0 && gap.end === duration;
    for (let j = i; !conflict && j < segments.length && segments[j].start < gap.end; j++) {
      const { start, end } = segments[j];
      const overlap = Math.min(gap.end, end) - Math.max(gap.start, start);
      conflict = overlap * 5 >= (end - start) * 4;
    }
    if (conflict) {
      flag(gap, '静音覆盖整段或大部分语句，保留待核');
      continue;
    }
    const emphatic = /[?!！？…]$/u.test(segments[i - 1]?.text ?? '');
    const keep = Math.max(ms(opts.keepPause), emphatic ? 650 : 0);
    if (gap.end - gap.start <= keep) continue;
    const start = gap.start === 0 ? 0 : gap.start + Math.floor(keep / 2);
    const end = gap.end === duration ? duration : gap.end - Math.ceil(keep / 2);
    cuts.push({ start, end, reason: '压缩长停顿' });
  }
  return cuts;
}

function placeImages(images, positions, captions, opts) {
  const planned = positions.sort(byTime);
  for (let i = 1; i < planned.length; i++) {
    if (intersects(planned[i - 1], planned[i])) throw invalid('手动插图在成片中重叠，请调整时间');
  }
  const used = new Set(planned.map(p => p.imageId));
  if (opts.autoImages) {
    const tags = images.flatMap(({ id, label = '' }) => label.split(/[\s、，,；;|/]+/u)
      .map(clean).filter(word => word.length >= 2).map(word => ({ word, id })))
      .sort((a, b) => b.word.length - a.word.length);
    for (const c of captions) {
      if (used.size === images.length) break;
      const text = clean(c.text);
      const tag = tags.find(t => !used.has(t.id) && text.includes(t.word));
      if (!tag) continue;
      const frame = { imageId: tag.id, start: c.start, end: Math.min(c.sourceEnd, c.start + ms(opts.imageDuration)) };
      if (frame.end - frame.start < 500 || planned.some(r => intersects(r, frame))) continue;
      planned.push(frame);
      used.add(tag.id);
    }
  }
  return planned.sort(byTime).map(({ imageId, start, end }) => ({ imageId, start: sec(start), end: sec(end) }));
}

export function planOralCut({ sources, options = {}, remove = [], protect = [], images = [], overlays = [], captionStyle = null, callouts = [] } = {}) {
  const opts = settings(options);
  const files = index(sources, 'sources'), pictures = index(images, 'images');
  const style = normalizeCaptionStyle(captionStyle);
  const normalizedCallouts = normalizeCallouts(callouts, { requireSourceId: true });
  if (!files.size) throw invalid('至少需要一段口播素材');
  for (const img of images) {
    if (img.label !== undefined && typeof img.label !== 'string') throw invalid('图片 label 须为文字');
  }
  for (const list of [remove, protect, overlays, normalizedCallouts]) {
    for (const r of array(list, '时间区间')) if (!files.has(r?.sourceId)) throw invalid('时间区间引用了未知源片');
  }
  const keeps = [], cuts = [], flags = [], captions = [], positions = [], rawCaptionWords = [], mappedCallouts = [];
  let hasMeasuredWords = false;
  let output = 0;
  for (const [sourceId, source] of files) {
    const { duration, segments = [], silences = [], words: sourceWords = [] } = source;
    if (!Number.isFinite(duration) || !Number.isSafeInteger(ms(duration)) || ms(duration) <= 0) throw invalid('源片时长无效');
    const length = ms(duration);
    const here = r => r.sourceId === sourceId;
    const flag = (r, reason) => flags.push({ sourceId, start: sec(r.start), end: sec(r.end), reason,
      ...(r.text ? { text: r.text.slice(0, 120) } : {}) });
    const lines = array(segments, 'segments').map(s => {
      if (typeof s?.text !== 'string' || !s.text.trim()) throw invalid('转写片段缺少文字');
      return { ...range(s, length, '转写'), text: s.text.trim(), speaker:s.speaker, key: clean(s.text) };
    }).sort(byTime);
    const gaps = union(array(silences, 'silences').map(s =>
      range(Array.isArray(s) ? { start: s[0], end: s[1] } : s, length, '静音')));
    const locked = union(protect.filter(here).map(r => range(r, length, '保护')));
    const manual = exclude(union(remove.filter(here).map(r => ({
      ...range(r, length, '删除'), reason: typeof r.reason === 'string' && r.reason.trim() ? r.reason.trim() : '指定删除'
    }))), locked);
    const pauses = exclude(pauseCuts(gaps, lines, length, opts, flag), locked);
    const edits = union([...manual, ...pauses, ...speechCuts(lines, [...locked, ...manual], opts, flag)]);
    const spans = [];
    let cursor = 0;
    function keepUntil(end) {
      if (end <= cursor) return;
      spans.push({ start: cursor, end, offset: output - cursor });
      const outputStart = output;
      output += end - cursor;
      keeps.push({ sourceId, start: sec(cursor), end: sec(end), outputStart: sec(outputStart), outputEnd: sec(output) });
    }
    for (const cut of edits) {
      keepUntil(cut.start);
      cuts.push({ sourceId, start: sec(cut.start), end: sec(cut.end), reason: cut.reason });
      cursor = cut.end;
    }
    keepUntil(length);
    // 同一映射同时处理字幕、逐词时间、弹卡和插图。被删区间内任意时刻均坍缩至对应的拼接点。
    const project = t => {
      const span = spans[after(spans, t)];
      return span ? Math.max(t, span.start) + span.offset : output;
    };
    const lineStartIdx = captions.length;
    for (const line of lines) {
      const start = Math.max(project(line.start), captions.at(-1)?.end ?? 0), end = project(line.end);
      if (start >= end) continue;
      if (manual.some(r => intersects(r, line))) {
        flag(line, '手动切口在句内，需细化转写后补字幕');
        continue;
      }
      captions.push({ start, end, text: line.text, sourceEnd: output });
    }
    if (Array.isArray(sourceWords) && sourceWords.length) {
      for (const w of sourceWords) {
        if (!w || typeof w.text !== 'string' || !w.text.trim()) continue;
        if (!Number.isFinite(w.start) || !Number.isFinite(w.end) || w.start < 0 || ms(w.end) > length || ms(w.start) >= ms(w.end)) continue;
        const wStart = project(ms(w.start)), wEnd = project(ms(w.end));
        if (wEnd <= wStart) continue;
        const mid = (wStart + wEnd) / 2;
        let lineIndex = captions.findIndex((c, idx) => idx >= lineStartIdx && mid >= c.start - 40 && mid <= c.end + 40);
        if (lineIndex < 0) lineIndex = Math.max(lineStartIdx, captions.length - 1);
        if (lineIndex < 0) lineIndex = 0;
        rawCaptionWords.push({ text: w.text.trim(), start: sec(wStart), end: sec(wEnd), lineIndex });
        hasMeasuredWords = true;
      }
    }
    for (const position of overlays.filter(here)) {
      const { imageId } = position;
      if (!pictures.has(imageId)) throw invalid('插图引用了未知图片');
      const span = range(position, length, '插图');
      const start = project(span.start), end = project(span.end);
      if (start >= end) throw invalid('插图时间已全部剪除，请重新定位');
      positions.push({ imageId, start, end });
    }
    for (const item of normalizedCallouts.filter(here)) {
      const span = range(item, length, '弹卡');
      const start = project(span.start), end = project(span.end);
      if (start >= end) throw invalid('弹卡时间已全部剪除，请重新定位');
      const { sourceId: _drop, ...rest } = item;
      mappedCallouts.push({ ...rest, start: sec(start), end: sec(end) });
    }
  }
  if (!output) throw invalid('不能删除全部口播内容');
  const finalOverlays = placeImages(images, positions, captions, opts);
  const finalCaptions = captions.map(({ start, end, text }) => ({ start: sec(start), end: sec(end), text }));

  // Check callout overlap with fullscreen image overlays and note in flags without blocking render.
  for (const c of mappedCallouts) {
    if (finalOverlays.some(o => o.start < c.end && c.start < o.end)) {
      flags.push({ start: c.start, end: c.end, reason: '弹卡与全屏配图时间重叠，建议错开或调整锚点', text: c.title.slice(0, 60) });
    }
  }

  // Build output-timeline word array (use measured Whisper words where available; estimate missing lines).
  let captionWords = rawCaptionWords;
  let captionWordsEstimated = false;
  if (!captionWords.length && finalCaptions.length) {
    captionWords = estimateWordsFromCues(finalCaptions);
    captionWordsEstimated = true;
  } else if (captionWords.length && finalCaptions.length) {
    const covered = new Set(captionWords.map(w => w.lineIndex));
    const missingCues = [];
    finalCaptions.forEach((c, idx) => {
      if (!covered.has(idx)) missingCues.push({ ...c, _idx: idx });
    });
    if (missingCues.length) {
      for (const mc of missingCues) {
        const est = estimateWordsFromCues([mc]).map(w => ({ ...w, lineIndex: mc._idx }));
        captionWords.push(...est);
      }
      captionWords.sort((a, b) => a.start - b.start || a.end - b.end);
      captionWordsEstimated = true;
    }
  }
  if (style?.emphasisWords?.length) {
    captionWords = markEmphasisWords(captionWords, style.emphasisWords);
  }

  return {
    keeps, cuts, flags, duration: sec(output),
    overlays: finalOverlays,
    captions: finalCaptions,
    ...(captionWords.length ? { captionWords, captionWordsEstimated } : {}),
    ...(style && style.preset !== 'none' ? { captionStyle: style } : {}),
    ...(mappedCallouts.length ? { callouts: mappedCallouts } : {})
  };
}
