// Read from the registered media bin only. Audio is returned as a separate MCP
// block, never written to the edit history or duplicated in the JSON receipt.
import { ProjectError } from '../../packages/project/index.js';
import { run } from '../../packages/media/tools.js';
import { matchExcerpt } from '../../packages/media/audio-sync.js';
import { outputPlan } from './edit-trace.js';
import { clipTimes } from './edit-timeline.js';

const ms = n => Math.round(n * 1000) / 1000;
const need = (ok, message) => { if (!ok) throw new ProjectError('INVALID', message); };
const rate = 16000;

async function pcm(file, start, end, hz = rate) {
  const { stdout } = await run('ffmpeg', ['-nostdin', '-v', 'error', '-ss', String(start), '-i', file,
    '-map', '0:a:0', '-vn', '-t', String(ms(end - start)), '-af', 'aresample=' + hz + ':first_pts=0',
    '-ar', String(hz), '-ac', '1', '-f', 's16le', 'pipe:1'], { step: 'listen', timeoutMs: 15000 });
  need(stdout.length >= 2, '该区间没有可试听的声音');
  return stdout;
}

function wave(data) {
  const h = Buffer.alloc(44);
  h.write('RIFF'); h.writeUInt32LE(data.length + 36, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// 5 ms RMS windows on each original range, before concatenation or slow playback.
function quiet(data, start, db, min) {
  const step = rate / 200, floor = (32768 * 10 ** (db / 20)) ** 2;
  const spans = [];
  let since = null;
  for (let i = 0; i < data.length / 2; i += step) {
    const stop = Math.min(i + step, data.length / 2);
    let power = 0;
    for (let j = i; j < stop; j++) power += data.readInt16LE(j * 2) ** 2;
    const low = power <= floor * (stop - i);
    if (low) since ??= i;
    if (since !== null && (!low || stop === data.length / 2)) {
      const to = low ? stop : i;
      if (to - since >= min * rate) spans.push({ start: ms(start + since / rate), end: ms(start + to / rate) });
      since = null;
    }
  }
  return spans;
}

async function alignRange(state, id, range, file) {
  const { plan, output } = outputPlan(state, id);
  const { start, end } = range;
  const uncertain = reason => ({ state: 'uncertain', reason });
  const hits = clipTimes(plan.clips).filter(t => t.to > start && t.from < end);
  if (hits.length !== 1) return uncertain('请在同一片段内选一小段清楚的原声，避开切点和转场');
  const t = hits[0], clip = plan.clips[t.clip - 1];
  const asset = state.assets.find(a => a.id === clip.id);
  if (clip.speed !== 1 || clip.speedCurve || !clip.volume || !asset?.hasAudio) return uncertain('片段已变速、静音或缺少原声');
  const expected = ms(clip.start + start - t.from);
  const lo = Math.max(0, expected - 0.75), hi = Math.min(asset.duration, expected + end - start + 0.75);
  const match = await matchExcerpt(file(id), file(clip.id), { start, end, lo, hi });
  if (match.state !== 'matched') return match;
  const sourceStart = ms(lo + match.offsetSeconds);
  return { state: 'matched', revision: output.revision, clip: t.clip, sourceId: clip.id,
    sourceStart, sourceEnd: ms(sourceStart + end - start), expected, delta: ms(sourceStart - expected),
    timelineStart: ms(t.from + sourceStart - clip.start), timelineEnd: ms(t.from + sourceStart - clip.start + end - start) };
}

const db1 = n => Math.round(n * 10) / 10;

function rmsEnvelope(data, start, requestedStepMs) {
  const sampleCount = Math.floor(data.length / 2);
  if (!sampleCount) return { stepMs: requestedStepMs, noiseFloorDb: -96, peakDb: -96, points: [] };
  const totalMs = (sampleCount / rate) * 1000;
  const maxPoints = 400;
  const effectiveStepMs = totalMs / requestedStepMs > maxPoints
    ? Math.max(requestedStepMs, Math.ceil((totalMs / maxPoints) / 5) * 5)
    : requestedStepMs;
  const step = Math.max(1, Math.round((rate * effectiveStepMs) / 1000));
  const points = [];
  const dbs = [];
  for (let i = 0; i < sampleCount; i += step) {
    const stop = Math.min(i + step, sampleCount);
    let power = 0;
    for (let j = i; j < stop; j++) power += data.readInt16LE(j * 2) ** 2;
    const rms = Math.sqrt(power / (stop - i)) / 32768;
    const db = rms > 1e-5 ? db1(Math.max(-96, 20 * Math.log10(rms))) : -96;
    points.push([ms(start + i / rate), db]);
    dbs.push(db);
  }
  const sorted = [...dbs].sort((a, b) => a - b);
  const floorIdx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.15));
  return {
    stepMs: effectiveStepMs,
    noiseFloorDb: sorted[floorIdx],
    peakDb: sorted.at(-1),
    points
  };
}

export async function listen(state, spec, file) {
  const { id, tempo = 1, thresholdDb = -36, minSilence = 0.08, align = false, envelope = false, stepMs = 50 } = spec;
  const asset = [...state.assets, ...state.outputs].find(a => a.id === id);
  need(asset && (asset.kind === 'output' || asset.kind === 'audio' || (asset.kind === 'video' && asset.hasAudio)), '请选择有声原片、音频或导出编号');
  const ranges = spec.ranges ?? [{ start: spec.start, end: spec.end }];
  need(Array.isArray(ranges) && ranges.length && ranges.length <= 12 &&
    !(spec.ranges && ('start' in spec || 'end' in spec)), '请提供一组起止时间或 1–12 个试听区间');
  need(Number.isFinite(tempo) && tempo >= 0.5 && tempo <= 2 && Number.isFinite(thresholdDb) &&
    thresholdDb >= -80 && thresholdDb <= -10 && Number.isFinite(minSilence) && minSilence >= 0.015 && minSilence <= 2,
    '试听速度 0.5–2，静音门限 −80 至 −10 dB，最短静音 0.015–2 秒');
  need(typeof envelope === 'boolean' && Number.isFinite(stepMs) && stepMs >= 20 && stepMs <= 250,
    'envelope 须为布尔值，能量步长 stepMs 须为 20–250 毫秒');
  let total = 0;
  for (const r of ranges) {
    need(Number.isFinite(r?.start) && Number.isFinite(r.end) && r.start >= 0 && r.end <= asset.duration && r.end - r.start >= 0.02,
      '请在媒体时长内选择至少 0.02 秒的区间');
    total += r.end - r.start;
  }
  need(total <= 30.001 && total / tempo <= 30.001, '原声及变速后的试听各限 30 秒');
  need(typeof align === 'boolean' && (!align || (asset.kind === 'output' && ranges.length === 1 && total >= 0.25 && total <= 6)),
    '原声定位请指定导出编号和单个 0.25–6 秒区间');
  const chunks = [], parts = [];
  let offset = 0;
  for (const { start, end } of ranges) {
    const data = await pcm(file(id), start, end);
    const gaps = quiet(data, start, thresholdDb, minSilence);
    const env = envelope ? rmsEnvelope(data, start, stepMs) : null;
    parts.push({
      start, end, previewAt: ms(offset / tempo), silences: gaps.slice(0, 100), silenceCount: gaps.length,
      ...(env && { envelopeStepMs: env.stepMs, noiseFloorDb: env.noiseFloorDb, peakDb: env.peakDb, envelope: env.points })
    });
    chunks.push(data);
    offset += data.length / (rate * 2);
  }
  let data = Buffer.concat(chunks);
  if (tempo !== 1) {
    data = (await run('ffmpeg', ['-v','error','-f','s16le','-ar',String(rate),'-ac','1','-i','pipe:0',
      '-af','atempo=' + tempo,'-f','s16le','pipe:1'], { input: data, step: 'listen', timeoutMs: 15000 })).stdout;
    need(data.length, '变速后试听片段过短，请扩大区间');
  }
  const alignment = align ? await alignRange(state, id, ranges[0], file) : undefined;
  return { listening: { id, tempo, duration: ms(data.length / (rate * 2)), thresholdDb, minSilence, parts, alignment },
    audioBlock: { type: 'audio', mimeType: 'audio/wav', data: wave(data).toString('base64') } };
}
