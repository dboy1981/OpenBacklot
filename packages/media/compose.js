// 成片合成：逐镜统一画幅、帧率与声道得到中间片段，支持多段可用区间、倍速、跨镜色彩拉齐、
// 硬件加速编码、单次编码调色、视音频解耦多轨混音（J/L-Cut、微淡防爆、Room Tone 底噪、SFX 拟音、分场 BGM 情绪包络）、
// 场间 xfade 转场与软/硬字幕封装。
import { craftRules } from './craft-rules.js';
import { subtitleLayers } from './caption-track.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanupTempDir, findChrome } from './headless-page.js';
import { run, probe, measureLoudnormPass1, MediaError } from './tools.js';
import { buildAnimaticMotionFilter, classifyAnimaticMove } from './animatic.js';
import { TRANSITION_TYPES, EXTENDED_COLOR_GRADES } from './effects-library.js';
import { buildLut3dFilter } from './lut-cube.js';
import { STINGER_PRESETS, renderStingerWav, bgmToneFilter, bgmSpeedFilter, loadSamplePack } from './sound-bank.js';
import { iso639_2 } from '../production/delivery-profiles.js';

export { buildAnimaticMotionFilter, classifyAnimaticMove };

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const FORMATS = {
  preview: { width: 360, height: 640, fps: 24, crf: 30, preset: 'veryfast', label: '预览' },
  trial: { width: 540, height: 960, fps: 24, crf: 26, preset: 'veryfast', label: '试剪' },
  final: { width: 720, height: 1280, fps: 24, crf: 20, preset: 'medium', label: '成片' }
};

const FINAL_1080 = { width: 1080, height: 1920, fps: 24, crf: 19, preset: 'medium', upscaleSharpen: true, label: '1080P 超分' };
const SQUARE_DIMS = { preview: 480, trial: 540, final: 720, final_1080: 1080 };
const CINEMA_21_9_DIMS = {
  preview: [840, 360],
  trial: [1260, 540],
  final: [1680, 720],
  final_1080: [2520, 1080]
};

export function formatFor(mode, aspectRatio = 'portrait', deliveryResolution = '720p') {
  const isUpscale = mode === 'final' && deliveryResolution === '1080p_upscale';
  const base = isUpscale ? FINAL_1080 : (FORMATS[mode] ?? FORMATS.final);
  if (aspectRatio === 'landscape') return { ...base, width: base.height, height: base.width };
  if (aspectRatio === 'cinema_21_9') {
    const [width, height] = CINEMA_21_9_DIMS[isUpscale ? 'final_1080' : mode] ?? CINEMA_21_9_DIMS.final;
    return { ...base, width, height };
  }
  if (aspectRatio === 'square') {
    const side = SQUARE_DIMS[isUpscale ? 'final_1080' : mode] ?? 720;
    return { ...base, width: side, height: side };
  }
  return base;
}

let availableEncoders = null;
let encoder = null;
let hwEncoderFailed = false;

async function detectEncoders(signal) {
  if (!availableEncoders) {
    const list = (await run('ffmpeg', ['-hide_banner', '-encoders'], { step: 'check_tools', signal, timeoutMs: 20_000 })).stdout.toString();
    availableEncoders = new Set();
    if (list.includes(' libx264 ')) availableEncoders.add('libx264');
    if (list.includes(' h264_videotoolbox ')) availableEncoders.add('h264_videotoolbox');
    if (list.includes(' mpeg4 ')) availableEncoders.add('mpeg4');
    encoder = availableEncoders.has('libx264') ? 'libx264' : availableEncoders.has('h264_videotoolbox') ? 'h264_videotoolbox' : 'mpeg4';
  }
  return availableEncoders;
}

async function videoEncoder(format, signal, { preferHardware = false } = {}) {
  const set = await detectEncoders(signal);
  if (preferHardware && !hwEncoderFailed && set.has('h264_videotoolbox')) {
    encoder = 'h264_videotoolbox';
    const bitrate = format.width >= 1080 ? '6M' : format.width >= 720 ? '4M' : format.width >= 540 ? '2M' : '1200k';
    return ['-c:v', 'h264_videotoolbox', '-b:v', bitrate, '-pix_fmt', 'yuv420p'];
  }
  if (set.has('libx264')) {
    encoder = 'libx264';
    return ['-c:v', 'libx264', '-preset', format.preset, '-crf', String(format.crf), '-pix_fmt', 'yuv420p'];
  }
  if (set.has('h264_videotoolbox')) {
    encoder = 'h264_videotoolbox';
    return ['-c:v', 'h264_videotoolbox', '-b:v', format.width >= 720 ? '4M' : '1M', '-pix_fmt', 'yuv420p'];
  }
  encoder = 'mpeg4';
  return ['-c:v', 'mpeg4', '-q:v', '4', '-pix_fmt', 'yuv420p'];
}

async function runWithEncoderFallback(buildArgs, { format, preferHardware = false, signal, step }) {
  const firstCodec = await videoEncoder(format, signal, { preferHardware });
  try {
    await run('ffmpeg', buildArgs(firstCodec), { step, signal });
  } catch (err) {
    if (preferHardware && firstCodec.includes('h264_videotoolbox') && availableEncoders?.has('libx264')) {
      hwEncoderFailed = true;
      const fallbackCodec = await videoEncoder(format, signal, { preferHardware: false });
      await run('ffmpeg', buildArgs(fallbackCodec), { step, signal });
    } else {
      throw err;
    }
  }
}

export const encoderName = () => encoder;

// 视频模型最短只能出 4 秒：没有台词的镜头按分镜时长裁剪，有台词的不裁，免得截断说话。
export const shotLimit = shot => (shot.line ? null : Number(shot.duration) || null);
export const trimEnd = (duration, limit) => (limit && limit < duration ? limit : null);

/**
 * 规范化多段可用区间，按起始时间排序并合并相邻/重叠段。返回 [{start, end}] 或 null。
 */
export function usableSegments(ranges) {
  const list = (Array.isArray(ranges) ? ranges : [])
    .map(r => ({ start: Number(r?.start), end: Number(r?.end) }))
    .filter(r => Number.isFinite(r.start) && Number.isFinite(r.end) && r.start >= 0 && r.end - r.start > 0.04)
    .sort((a, b) => a.start - b.start);
  if (!list.length) return null;
  const merged = [];
  for (const seg of list) {
    const prev = merged.at(-1);
    if (prev && seg.start <= prev.end + 0.04) prev.end = Math.max(prev.end, seg.end);
    else merged.push({ start: Math.round(seg.start * 1000) / 1000, end: Math.round(seg.end * 1000) / 1000 });
  }
  return merged.length ? merged : null;
}

// 作者在工作台给这条片标了可用区间时，返回最外包络 {start, limit}；多段剔除请优先用 usableSegments。
export function usableSpan(ranges) {
  const list = usableSegments(ranges);
  if (!list?.length) return null;
  const start = list[0].start;
  const end = list.at(-1).end;
  return { start: Math.round(start * 1000) / 1000, limit: Math.round((end - start) * 1000) / 1000 };
}

// 电影级与商业广告统一调色预设（零模型费用，全片压制跨镜色差与 AI 塑料感）。
export const COLOR_GRADES = Object.freeze(
  Object.fromEntries(Object.entries(EXTENDED_COLOR_GRADES).map(([k, v]) => [k, v.filter]))
);

// 零素材合成环境音底（Room Tone）预设：用于兜住镜间外挂配音与原声切换的底噪断崖。
export const ROOM_TONE_PRESETS = Object.freeze({
  none: null,
  indoor_quiet: { color: 'pink', filter: 'lowpass=f=420,highpass=f=55', defaultVolume: 0.06, label: '室内安静底噪' },
  warm_room: { color: 'brown', filter: 'lowpass=f=360,highpass=f=45', defaultVolume: 0.065, label: '暖调室内底噪' },
  night_wind: { color: 'brown', filter: 'lowpass=f=520,highpass=f=65,tremolo=f=0.22:d=0.35', defaultVolume: 0.075, label: '夜风低鸣' },
  rain_soft: { color: 'pink', filter: 'bandpass=f=1200:width_type=h:w=1500,lowpass=f=2800', defaultVolume: 0.065, label: '细雨环境音' },
  city_distant: { color: 'brown', filter: 'lowpass=f=600,highpass=f=50', defaultVolume: 0.06, label: '远处城市底噪' },
});

export const SCENE_TRANSITIONS = TRANSITION_TYPES;

// Michel Chion 离画声源（Acousmêtre）空间化语音滤镜预设
export const ACOUSMETRE_FILTERS = Object.freeze({
  none: '',
  phone_bandpass: 'highpass=f=320,lowpass=f=3100,acompressor=threshold=-20dB:ratio=3',
  hall_reverb: 'aecho=0.8:0.75:45|90:0.28|0.16,highpass=f=90',
  intimate_whisper: 'highpass=f=120,equalizer=f=3500:t=q:w=1.2:g=3,acompressor=threshold=-24dB:ratio=2.5',
});

// 零素材心理声学张力合成器（FFmpeg aevalsrc 表达式工厂，无需外部音效包）
export const PSYCHOACOUSTIC_CUES = Object.freeze({
  sub_bass_drone: {
    label: '低频暗涌（42/63Hz 悬念压迫）',
    defaultVolume: 0.055,
    expr: () => '0.58*sin(2*PI*42*t)+0.32*sin(2*PI*63*t)',
    filter: 'lowpass=f=140'
  },
  tension_riser: {
    label: '高潮前低频升调 Riser',
    defaultVolume: 0.14,
    stinger: 'riser',
    expr: dur => `0.55*sin(2*PI*(38+88*t/${Math.max(0.2, dur).toFixed(3)})*t)+0.25*sin(2*PI*(76+176*t/${Math.max(0.2, dur).toFixed(3)})*t)`,
    filter: 'lowpass=f=520'
  },
  heartbeat_pulse: {
    label: '紧张心跳低频脉冲',
    defaultVolume: 0.095,
    expr: () => '0.72*sin(2*PI*54*t)*exp(-14*mod(t,0.72))+0.46*sin(2*PI*46*t)*exp(-18*mod(t+0.52,0.72))',
    filter: 'lowpass=f=180'
  },
  // M5 零依赖程序化动作拟音（Procedural V2A Foley Fallback，无外部音效文件或 MMAudio 端点时自动兜底）
  foley_footsteps: {
    label: '脚步声',
    defaultVolume: 0.18,
    expr: () => '(0.74*sin(2*PI*92*t)+0.46*(random(0)*2-1))*exp(-24*mod(t,0.4))',
    filter: 'highpass=f=60,lowpass=f=1650'
  },
  foley_impact_punch: {
    label: '重击/拳脚闷响拟音',
    defaultVolume: 0.22,
    expr: () => '(0.85*sin(2*PI*78*t)*exp(-22*t)+0.45*(random(0)*2-1)*exp(-35*t))',
    filter: 'lowpass=f=1400,highpass=f=40'
  },
  foley_sword_clash: {
    label: '兵刃金铁交击拟音',
    defaultVolume: 0.19,
    expr: () => '(0.52*sin(2*PI*1840*t)*exp(-9*t)+0.38*sin(2*PI*2760*t)*exp(-12*t)+0.28*sin(2*PI*4120*t)*exp(-18*t))',
    filter: 'highpass=f=900'
  },
  foley_door_slam: {
    label: '摔门/重物坠地拟音',
    defaultVolume: 0.24,
    expr: () => '(0.9*sin(2*PI*56*t)*exp(-14*t)+0.5*(random(0)*2-1)*exp(-20*t))',
    filter: 'lowpass=f=950'
  },
  foley_whoosh_dash: {
    label: '疾风挥袖/破空闪身拟音',
    defaultVolume: 0.22,
    stinger: 'whoosh',
    expr: dur => `(random(0)*2-1)*sin(PI*min(1,t/${Math.max(0.2, dur).toFixed(3)}))`,
    filter: 'bandpass=f=780:width_type=h:w=900'
  },
  foley_thunder_crack: {
    label: '惊雷轰鸣拟音',
    defaultVolume: 0.21,
    expr: () => '((random(0)*2-1)*0.65*exp(-3.2*t)+0.45*sin(2*PI*48*t)*exp(-2.1*t))',
    filter: 'lowpass=f=680'
  },
  impact_boom: {
    label: '低频重击/反转落地 Boom',
    defaultVolume: 0.28,
    stinger: 'boom',
    expr: () => '0.85*sin(2*PI*42*t)*exp(-2.5*t)',
    filter: 'lowpass=f=320'
  },
  transition_whoosh: {
    label: '转场破空 Whoosh',
    defaultVolume: 0.24,
    stinger: 'whoosh',
    expr: dur => `(random(0)*2-1)*sin(PI*min(1,t/${Math.max(0.2, dur).toFixed(3)}))`,
    filter: 'bandpass=f=850:width_type=h:w=1000'
  },
  drop_hit: {
    label: '卡点切入 Drop Hit',
    defaultVolume: 0.28,
    stinger: 'drop',
    expr: () => '0.85*sin(2*PI*52*t)*exp(-8*t)',
    filter: 'lowpass=f=6000'
  },
  pop_accent: {
    label: '弹卡提示 Pop',
    defaultVolume: 0.22,
    stinger: 'pop',
    expr: () => '0.7*sin(2*PI*320*t)*exp(-28*t)',
    filter: 'highpass=f=120'
  }
});

/**
 * 根据分镜动作/音效描述自动推导零依赖程序化拟音轨（当未提供外部 WAV/MMAudio 音轨时的本机免费拟音回退）。
 */
export function inferAutoFoleyPsychoCues(shots = [], startTimes = [], durations = []) {
  const cues = [];
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i] || {};
    if (Array.isArray(s.sfxCues) && s.sfxCues.length > 0) continue; // 已有显式外部音效文件则不重复合成
    const text = `${s.sfx || ''} ${s.sound_design || ''} ${s.action || ''}`;
    if (!text.trim()) continue;
    const baseAt = Math.max(0, Number(startTimes[i]) || 0);
    const dur = Math.max(0.5, Number(durations[i] || s.duration) || 3);
    const hitOffset = Math.min(dur * 0.35, 0.45);
    if (/剑|刀|兵刃|金铁|铿|碰撞火花/.test(text)) {
      cues.push({ kind: 'foley_sword_clash', at: Number((baseAt + hitOffset).toFixed(3)), duration: 0.65, seq: s.seq ?? i + 1 });
    } else if (/一拳|重击|扇耳光|踹|踢飞|猛击|搏斗/.test(text)) {
      cues.push({ kind: 'foley_impact_punch', at: Number((baseAt + hitOffset).toFixed(3)), duration: 0.45, seq: s.seq ?? i + 1 });
    } else if (/摔门|撞开|拍桌|砸碎|坠落/.test(text)) {
      cues.push({ kind: 'foley_door_slam', at: Number((baseAt + Math.min(0.3, dur * 0.25)).toFixed(3)), duration: 0.7, seq: s.seq ?? i + 1 });
    } else if (/惊雷|闪电|雷声/.test(text)) {
      cues.push({ kind: 'foley_thunder_crack', at: Number((baseAt + 0.15).toFixed(3)), duration: Math.min(2.2, dur), seq: s.seq ?? i + 1 });
    } else if (/脚步|迈步|走近|跑来|快步/.test(text)) {
      cues.push({ kind: 'foley_footsteps', at: Number((baseAt + 0.12).toFixed(3)), duration: Math.min(1.65, dur), seq: s.seq ?? i + 1 });
    } else if (/破空|挥袖|闪身|疾驰|御剑飞掠/.test(text)) {
      cues.push({ kind: 'foley_whoosh_dash', at: Number((baseAt + 0.1).toFixed(3)), duration: Math.min(0.85, dur * 0.6), seq: s.seq ?? i + 1 });
    }
  }
  return cues.slice(0, 20);
}

export function buildStereoPanFilter(pan = 0) {
  const p = clamp(Number(pan) || 0, -0.65, 0.65);
  if (Math.abs(p) < 0.04) return '';
  const left = clamp(1 - Math.max(0, p) * 0.75, 0.25, 1.0);
  const right = clamp(1 - Math.max(0, -p) * 0.75, 0.25, 1.0);
  return `pan=stereo|c0=${left.toFixed(3)}*c0|c1=${right.toFixed(3)}*c1`;
}

export function buildColorMatchFilter(match) {
  if (!match || typeof match !== 'object') return '';
  const brightness = clamp(Number(match.brightness) || 0, -0.1, 0.1);
  const contrast = clamp(Number(match.contrast) || 1, 0.9, 1.12);
  const saturation = clamp(Number(match.saturation) || 1, 0.82, 1.18);
  const rm = clamp(Number(match.rm) || 0, -0.08, 0.08);
  const gm = clamp(Number(match.gm) || 0, -0.08, 0.08);
  const bm = clamp(Number(match.bm) || 0, -0.08, 0.08);
  const parts = [];
  if (Math.abs(brightness) >= 0.005 || Math.abs(contrast - 1) >= 0.01 || Math.abs(saturation - 1) >= 0.015) {
    parts.push(`eq=brightness=${brightness.toFixed(4)}:contrast=${contrast.toFixed(4)}:saturation=${saturation.toFixed(4)}`);
  }
  if (Math.abs(rm) >= 0.005 || Math.abs(gm) >= 0.005 || Math.abs(bm) >= 0.005) {
    parts.push(`colorbalance=rm=${rm.toFixed(4)}:gm=${gm.toFixed(4)}:bm=${bm.toFixed(4)}`);
  }
  return parts.join(',');
}

export function buildColorGradeChain({ colorGradePreset = 'none', grainStrength = 0, vignette = false, colorMatch = null } = {}) {
  const parts = [];
  const matchFilter = buildColorMatchFilter(colorMatch);
  if (matchFilter) parts.push(matchFilter);
  const grade = COLOR_GRADES[colorGradePreset] ?? '';
  if (grade) parts.push(grade);
  const grain = Math.max(0, Math.min(15, Math.round(Number(grainStrength) || 0)));
  if (grain > 0) parts.push(`noise=alls=${grain}:allf=t+u`);
  if (vignette) parts.push('vignette=angle=PI/5');
  return parts.join(',');
}

function buildAtempoChain(speed) {
  const filters = [];
  let rem = clamp(Number(speed) || 1, 0.5, 2.0);
  while (rem > 2.0) { filters.push('atempo=2.0'); rem /= 2.0; }
  while (rem < 0.5) { filters.push('atempo=0.5'); rem /= 0.5; }
  filters.push(`atempo=${rem.toFixed(6)}`);
  return filters.join(',');
}

/**
 * 计算跨镜 J-Cut（audio_lead 提前入声）与 L-Cut（audio_tail 延后覆画）时间轴交错计划。
 * 支持可选 transitionOverlaps（每镜入画转场重叠秒数数组，transitions[i] 表示第 i-1 镜与第 i 镜的 xfade 时长）。
 */
export function buildJlCutPlan(shots = [], durations = [], transitionOverlaps = []) {
  const plan = [];
  let cursor = 0;
  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i] || {};
    const dur = Math.max(0, Number(durations[i]) || 0);
    const prevDur = i > 0 ? Math.max(0, Number(durations[i - 1]) || 0) : 0;
    const nextDur = i < shots.length - 1 ? Math.max(0, Number(durations[i + 1]) || 0) : 0;
    const overlapIn = i > 0
      ? clamp(Number(transitionOverlaps[i]) || 0, 0, Math.min(prevDur, dur) * 0.4)
      : 0;
    const start = Math.max(0, cursor - overlapIn);
    const end = start + dur;
    const rawLead = Number(shot.audioLead ?? shot.audio_lead) || 0;
    const rawTail = Number(shot.audioTail ?? shot.audio_tail) || 0;
    const lead = i > 0 ? Math.min(Math.max(0, rawLead), prevDur * 0.45) : 0;
    const tail = i < shots.length - 1 ? Math.min(Math.max(0, rawTail), nextDur * 0.45) : 0;
    plan.push({
      seq: shot.seq ?? i + 1,
      videoStart: Number(start.toFixed(3)),
      videoEnd: Number(end.toFixed(3)),
      audioStart: Number(Math.max(0, start - lead).toFixed(3)),
      audioEnd: Number((end + tail).toFixed(3)),
      jCut: Number(lead.toFixed(3)),
      lCut: Number(tail.toFixed(3)),
      transitionOverlapIn: Number(overlapIn.toFixed(3))
    });
    cursor = end;
  }
  return plan;
}

// One normalized segment. source: {kind:'video'|'image'|'color', file?, duration?};
// Supports multi-segment keepSegments, playback speed, single-pass colorGrade/colorMatch, micro audio fade, and hardware accel.
export async function renderShot({
  source,
  voice = null,
  voiceOffset = 0,
  timelineClip = false,
  voiceMix = 'replace',
  voiceFilter = 'none',
  voiceHighPass = true,
  audioPan = 0,
  aspectFit = 'pad',
  animaticMotion = false,
  animaticCamera = '',
  animaticFraming = '',
  limit = null,
  start = 0,
  keepSegments = null,
  speed = 1,
  audioFadeSec = 0,
  colorGradePreset = 'none',
  grainStrength = 0,
  vignette = false,
  colorMatch = null,
  motionOverlay = null,
  preferHardware = false,
  format,
  output,
  signal,
  step
}) {
  const fit = `${format.width}:${format.height}`;
  const inputs = [];
  let duration, hasAudio = false, trim = null;
  const spd = clamp(Number(speed) || 1, 0.5, 2.0);
  const speedChanged = Math.abs(spd - 1) > 0.005;
  let activeKeepSegments = null;

  if (source.kind === 'video') {
    const info = await probe(source.file, { step, signal });
    if (!info.video) throw new MediaError('INPUT_INVALID', '镜头视频里没有画面', { step });
    const rawDur = info.video.duration ?? info.duration;
    hasAudio = Boolean(info.audio);
    const normalizedKeeps = usableSegments(keepSegments);
    if (normalizedKeeps && normalizedKeeps.length > 1) {
      activeKeepSegments = normalizedKeeps
        .map(s => ({ start: clamp(s.start, 0, rawDur), end: clamp(s.end, 0, rawDur) }))
        .filter(s => s.end - s.start > 0.04);
    }
    if (activeKeepSegments && activeKeepSegments.length > 1) {
      const keptRaw = activeKeepSegments.reduce((sum, s) => sum + (s.end - s.start), 0);
      duration = keptRaw / spd;
      inputs.push('-i', source.file);
    } else {
      const single = activeKeepSegments?.length === 1 ? activeKeepSegments[0] : null;
      const head = single ? clamp(single.start, 0, Math.max(0, rawDur - 0.2)) : Math.max(0, Math.min(Number(start) || 0, rawDur - 0.2));
      let segDur = single ? Math.max(0.1, single.end - head) : rawDur - head;
      trim = single ? (segDur < rawDur - head - 0.02 ? segDur : null) : trimEnd(segDur, limit);
      if (trim) segDur = trim;
      duration = segDur / spd;
      inputs.push(...(head > 0 ? ['-ss', head.toFixed(3)] : []), '-i', source.file);
    }
  } else if (source.kind === 'image') {
    duration = Number(source.duration) || 3;
    inputs.push('-loop', '1', '-t', String(duration), '-i', source.file);
  } else {
    duration = Number(source.duration) || 3;
    inputs.push('-f', 'lavfi', '-t', String(duration), '-i', `color=c=0x27272a:size=${format.width}x${format.height}:rate=${format.fps}`);
  }

  let voiceSeconds = null;
  let hold = 0, stretched = 0, heldFrozen = 0, voiceIndex = null;
  const offset = Math.max(0, Number(voiceOffset) || 0);
  if (voice) {
    const v = await probe(voice, { step, signal });
    if (!v.audio) throw new MediaError('INPUT_INVALID', '配音文件里没有声音', { step });
    voiceSeconds = v.audio.duration ?? v.duration;
    hold = timelineClip ? 0 : Math.max(0, offset + voiceSeconds + 0.25 - duration);
    // 配音比视频略长时（<=0.6s），优先用平滑微慢放吸收，避免演员画面突然冻帧成 PPT。
    if (hold > 0 && source.kind === 'video' && duration >= 1.2) {
      stretched = Math.min(hold, 0.6, duration * 0.22);
      heldFrozen = Math.max(0, hold - stretched);
    } else {
      heldFrozen = hold;
    }
    voiceIndex = 1;
    inputs.push('-i', voice);
  }

  let overlayIndex = null;
  let overlayStart = 0;
  if (motionOverlay?.file) {
    overlayIndex = voiceIndex != null ? 2 : 1;
    overlayStart = Math.max(0, Number(motionOverlay.start) || 0);
    inputs.push('-i', motionOverlay.file);
  }

  const total = duration + hold;
  // A split clip keeps its own portion of the dubbed speech, including silence before or after it.
  const delayMs = !timelineClip && offset > 0 ? Math.round(offset * 1000) : 0;
  const mixMode = ['replace', 'duck', 'keep_ambient'].includes(voiceMix) ? voiceMix : 'replace';
  const graph = [];

  // 1) Extract base video/audio stream (either multi-segment keepSegments or single segment)
  let baseV = '0:v';
  let baseA = hasAudio && !(voiceIndex != null && mixMode === 'replace') ? '0:a' : null;
  if (activeKeepSegments && activeKeepSegments.length > 1) {
    const vLabels = [];
    const aLabels = [];
    activeKeepSegments.forEach((seg, idx) => {
      graph.push(`[0:v]trim=start=${seg.start.toFixed(3)}:end=${seg.end.toFixed(3)},setpts=PTS-STARTPTS[kv${idx}]`);
      vLabels.push(`[kv${idx}]`);
      if (baseA) {
        graph.push(`[0:a]atrim=start=${seg.start.toFixed(3)}:end=${seg.end.toFixed(3)},asetpts=PTS-STARTPTS[ka${idx}]`);
        aLabels.push(`[ka${idx}]`);
      }
    });
    if (baseA) {
      const interleaved = vLabels.map((v, i) => `${v}${aLabels[i]}`).join('');
      graph.push(`${interleaved}concat=n=${activeKeepSegments.length}:v=1:a=1[basev][basea]`);
      baseV = 'basev';
      baseA = 'basea';
    } else {
      graph.push(`${vLabels.join('')}concat=n=${activeKeepSegments.length}:v=1:a=0[basev]`);
      baseV = 'basev';
    }
  }

  const speedVideoFilter = speedChanged ? `setpts=${(1 / spd).toFixed(6)}*PTS,` : '';
  const speedAudioFilter = speedChanged ? `${buildAtempoChain(spd)},` : '';
  const fadeEdge = clamp(Number(audioFadeSec) || 0, 0, Math.min(0.1, total * 0.25));
  const microFadeTail = fadeEdge >= 0.005
    ? `,afade=t=in:st=0:d=${fadeEdge.toFixed(3)},afade=t=out:st=${Math.max(0, total - fadeEdge).toFixed(3)}:d=${fadeEdge.toFixed(3)}`
    : '';

  const acousFilter = ACOUSMETRE_FILTERS[voiceFilter] ? `${ACOUSMETRE_FILTERS[voiceFilter]},` : '';
  const hpFilter = voiceHighPass && !acousFilter ? 'highpass=f=85,' : '';
  const panStr = buildStereoPanFilter(audioPan);
  const panFilter = panStr ? `${panStr},` : '';
  let voiceInput = `[${voiceIndex}:a]`;
  if (voiceIndex != null && timelineClip) {
    // Delay the dub once in source time, then apply the same cuts as the picture.
    // Padding before slicing also preserves silence in ranges outside the speech.
    const voiceStart = activeKeepSegments?.[0]?.start ?? Math.max(0, Number(start) || 0);
    const spans = activeKeepSegments?.length ? activeKeepSegments : [{ start: voiceStart, end: voiceStart + duration * spd }];
    const delay = offset > 0 ? `adelay=${Math.round(offset * 1000)}:all=1,` : '';
    const padded = `${voiceInput}${delay}apad=whole_dur=${spans.at(-1).end.toFixed(3)},asetpts=N/SR/TB`;
    if (spans.length > 1) {
      graph.push(`${padded},asplit=${spans.length}${spans.map((_, i) => `[dub${i}]`).join('')}`);
      spans.forEach(({ start, end }, i) => {
        graph.push(`[dub${i}]atrim=start=${start.toFixed(3)}:end=${end.toFixed(3)},asetpts=PTS-STARTPTS[part${i}]`);
      });
      graph.push(`${spans.map((_, i) => `[part${i}]`).join('')}concat=n=${spans.length}:v=0:a=1[dubbed]`);
      voiceInput = `[dubbed]${speedAudioFilter}`;
    } else {
      voiceInput = `${padded},atrim=start=${voiceStart.toFixed(3)}:duration=${(duration * spd).toFixed(3)},asetpts=PTS-STARTPTS,${speedAudioFilter}`;
    }
  }
  let audioGraph;
  if (voiceIndex != null && mixMode !== 'replace' && baseA) {
    const bgVol = mixMode === 'keep_ambient' ? '0.38' : '0.22';
    const bg = `[${baseA}]${trim ? `atrim=duration=${trim},asetpts=PTS-STARTPTS,` : ''}${speedAudioFilter}aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=${total.toFixed(3)},asetpts=N/SR/TB,atrim=duration=${total.toFixed(3)},volume=${bgVol}[bg]`;
    const fg = `${voiceInput}aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,${hpFilter}${acousFilter}${panFilter}${delayMs ? `adelay=${delayMs}|${delayMs},` : ''}afade=t=in:st=${timelineClip ? 0 : offset.toFixed(3)}:d=0.12,apad=whole_dur=${total.toFixed(3)},asetpts=N/SR/TB,atrim=duration=${total.toFixed(3)}[fg]`;
    audioGraph = `${bg};${fg};[bg][fg]amix=inputs=2:duration=first:normalize=0${microFadeTail}[a]`;
  } else if (voiceIndex != null) {
    const fade = mixMode !== 'replace' ? `afade=t=in:st=${timelineClip ? 0 : offset.toFixed(3)}:d=0.12,` : '';
    audioGraph = `${voiceInput}aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,${hpFilter}${acousFilter}${panFilter}${delayMs ? `adelay=${delayMs}|${delayMs},` : ''}${fade}apad=whole_dur=${total.toFixed(3)},asetpts=N/SR/TB,atrim=duration=${total.toFixed(3)}${microFadeTail}[a]`;
  } else if (baseA) {
    audioGraph = `[${baseA}]${trim ? `atrim=duration=${trim},asetpts=PTS-STARTPTS,` : ''}${speedAudioFilter}aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,${panFilter}apad=whole_dur=${total.toFixed(3)},asetpts=N/SR/TB,atrim=duration=${total.toFixed(3)}${microFadeTail}[a]`;
  } else {
    audioGraph = `anullsrc=r=44100:cl=stereo,atrim=duration=${total.toFixed(3)}[a]`;
  }

  const sharpen = format.upscaleSharpen ? 'cas=strength=0.22,' : '';
  const scaleStep = aspectFit === 'crop'
    ? `scale=${fit}:force_original_aspect_ratio=increase:flags=lanczos,crop=${fit}`
    : `scale=${fit}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${fit}:(ow-iw)/2:(oh-ih)/2`;
  const stretchStep = stretched > 0.01 ? `setpts=${((duration + stretched) / duration).toFixed(5)}*PTS,` : '';
  const frames = Math.max(2, Math.round(total * format.fps));
  const animaticSpec = source.kind === 'image' && animaticMotion
    ? buildAnimaticMotionFilter({ camera: animaticCamera, framing: animaticFraming, frames, width: format.width, height: format.height, fps: format.fps })
    : null;
  const animaticStep = animaticSpec ? `,${animaticSpec.filter}` : '';
  const gradeChain = buildColorGradeChain({ colorGradePreset, grainStrength, vignette, colorMatch });
  const gradeStep = gradeChain ? `,${gradeChain}` : '';

  const baseVideoChain = `[${baseV}]fps=${format.fps},${trim ? `trim=duration=${trim},setpts=PTS-STARTPTS,` : ''}${speedVideoFilter}${stretchStep}${heldFrozen > 0.01 ? `tpad=stop_mode=clone:stop_duration=${heldFrozen.toFixed(3)},` : ''}${scaleStep}${animaticStep}${gradeStep},${sharpen}setsar=1`;
  if (overlayIndex != null) {
    const ovStartStr = overlayStart.toFixed(3);
    graph.push(
      `${baseVideoChain},format=yuv420p[vbase]`,
      `[${overlayIndex}:v]fps=${format.fps},scale=${fit}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${fit}:(ow-iw)/2:(oh-ih)/2:color=black@0,setpts=PTS-STARTPTS+${ovStartStr}/TB[ov]`,
      `[vbase][ov]overlay=0:0:enable='gte(t,${ovStartStr})':eof_action=pass:format=auto,format=yuv420p[v]`,
      audioGraph
    );
  } else {
    graph.push(
      `${baseVideoChain},format=yuv420p[v]`,
      audioGraph
    );
  }

  fs.mkdirSync(path.dirname(output), { recursive: true });
  const part = `${output}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.part.mp4`;
  fs.rmSync(part, { force: true });
  try {
    await runWithEncoderFallback(
      vCodec => ['-y', '-v', 'error', ...inputs, '-filter_complex', graph.join(';'), '-map', '[v]', '-map', '[a]',
        '-t', total.toFixed(3), ...vCodec, '-r', String(format.fps), '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
        '-movflags', '+faststart', part],
      { format, preferHardware, signal, step }
    );
    fs.renameSync(part, output);
  } finally {
    fs.rmSync(part, { force: true });
  }
  return {
    duration: total,
    silent: voiceIndex == null && !hasAudio,
    ...(voiceSeconds != null ? { voiceSeconds } : {}),
    held: hold,
    stretched: Number(stretched.toFixed(3)),
    heldFrozen: Number(heldFrozen.toFixed(3)),
    ...(animaticSpec ? { animaticMove: animaticSpec.move } : {}),
    ...(gradeChain ? { colorGraded: true } : {}),
    ...(buildColorMatchFilter(colorMatch) ? { colorMatched: true } : {}),
    ...(overlayIndex != null ? { motionOverlay: true } : {}),
    ...(activeKeepSegments?.length > 1 ? { multiSegmentCount: activeKeepSegments.length } : {}),
    ...(speedChanged ? { speed: Number(spd.toFixed(3)) } : {})
  };
}

export const stamp = seconds => {
  const ms = Math.round(Math.max(0, seconds) * 1000);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};

// 每句台词在它所在镜头或连场子画面的时间段内显示；若提供了 alignedCues（ASR/VAD 精准对齐），优先使用。
export function buildSrt(shots, durations, { startTimes = null } = {}) {
  const blocks = [];
  let time = 0;
  shots.forEach((shot, i) => {
    const start = Array.isArray(startTimes) && Number.isFinite(startTimes[i]) ? startTimes[i] : time;
    const dur = durations[i];
    time = start + dur;
    if (Array.isArray(shot.alignedCues) && shot.alignedCues.length) {
      for (const cue of shot.alignedCues) {
        const cs = Math.max(0, Math.min(dur, Number(cue.start) || 0));
        const ce = Math.max(cs + 0.08, Math.min(dur, Number(cue.end) || dur));
        if (ce > cs && cue.text) blocks.push(`${blocks.length + 1}\n${stamp(start + cs)} --> ${stamp(start + ce)}\n${cue.text}\n`);
      }
    } else if (Array.isArray(shot.cues) && shot.cues.length) {
      const planned = Number(shot.plannedDuration) || shot.cues.at(-1).end || dur;
      const scale = planned > 0 ? dur / planned : 1;
      for (const cue of shot.cues) {
        const cs = Math.max(0, Math.min(dur, cue.start * scale));
        const ce = Math.max(cs + 0.05, Math.min(dur, cue.end * scale));
        if (ce > cs && cue.text) blocks.push(`${blocks.length + 1}\n${stamp(start + cs)} --> ${stamp(start + ce)}\n${cue.text}\n`);
      }
    } else if (shot.line) {
      blocks.push(`${blocks.length + 1}\n${stamp(start)} --> ${stamp(time)}\n${shot.line}\n`);
    }
  });
  return blocks.join('\n');
}

function buildMetadataArgs({ manifestDigest = null, aiDisclosure = null } = {}) {
  const args = [];
  const ai = aiDisclosure === true ? { standard: 'GB 45438-2025' } : (aiDisclosure && typeof aiDisclosure === 'object' && aiDisclosure.enabled !== false ? aiDisclosure : null);
  const commentParts = [];
  if (manifestDigest) commentParts.push('OpenBacklot ' + manifestDigest);
  if (ai) {
    const std = String(ai.standard || 'GB 45438-2025').replace(/\s+/g, '');
    const models = Array.isArray(ai.models) && ai.models.length ? `;models=${ai.models.slice(0, 6).join(',')}` : '';
    const producer = ai.producer ? `;producer=${String(ai.producer).slice(0, 40)}` : '';
    commentParts.push(`AIGC:${std};generator=OpenBacklot${models}${producer}`);
    const labelJson = JSON.stringify({
      label: 'AIGC',
      standard: ai.standard || 'GB 45438-2025',
      digitalSourceType: 'trainedAlgorithmicMedia',
      generator: 'OpenBacklot',
      ...(Array.isArray(ai.models) && ai.models.length ? { models: ai.models.slice(0, 8) } : {}),
      ...(ai.producer ? { producer: String(ai.producer).slice(0, 60) } : {}),
      timestamp: ai.timestamp || new Date().toISOString()
    });
    args.push('-movflags', 'use_metadata_tags', '-metadata', `aigc_label=${labelJson}`);
  }
  if (commentParts.length) args.push('-metadata', 'comment=' + commentParts.join(' | '));
  return { args, aiMetadataApplied: Boolean(ai) };
}

// Join normalized segments without re-encoding and embed the subtitles as a soft track.
export async function joinShots(segments, output, { srt = null, manifestDigest = null, locale = 'zh-CN', aiDisclosure = null, signal, step = 'concat' } = {}) {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const list = output + '.list.txt';
  fs.writeFileSync(list, segments.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
  const part = output + '.part.mp4';
  fs.rmSync(part, { force: true });
  const subLang = iso639_2(locale);
  const { args: metaArgs, aiMetadataApplied } = buildMetadataArgs({ manifestDigest, aiDisclosure });
  try {
    await run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, ...(srt ? ['-i', srt] : []),
      '-map', '0:v', '-map', '0:a', ...metaArgs, ...(srt ? ['-map', '1:0', '-c:s', 'mov_text', '-metadata:s:s:0', `language=${subLang}`] : []),
      '-c:v', 'copy', '-c:a', 'copy', '-movflags', '+faststart', part], { step, signal });
    fs.renameSync(part, output);
    return { subtitleLanguage: srt ? subLang : null, aiMetadataApplied };
  } finally { fs.rmSync(list, { force: true }); fs.rmSync(part, { force: true }); }
}

// Lossless remux: keep existing video & audio streams untouched and replace the soft subtitle track.
export async function remuxSubtitles({ input, srt = null, output, locale = 'zh-CN', signal, step = 'subtitles' }) {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const part = output + '.part.mp4';
  fs.rmSync(part, { force: true });
  const subLang = iso639_2(locale);
  try {
    await run('ffmpeg', [
      '-y', '-v', 'error', '-i', input, ...(srt ? ['-i', srt] : []),
      '-map', '0:v', '-map', '0:a?',
      ...(srt ? ['-map', '1:0', '-c:s', 'mov_text', '-metadata:s:s:0', `language=${subLang}`] : ['-sn']),
      '-c:v', 'copy', '-c:a', 'copy', '-movflags', '+faststart', part
    ], { step, signal });
    fs.renameSync(part, output);
  } finally {
    fs.rmSync(part, { force: true });
  }
}

let cachedFilters = null;
async function ffmpegFilters(signal) {
  if (!cachedFilters) {
    cachedFilters = (await run('ffmpeg', ['-hide_banner', '-filters'], { step: 'check_tools', signal, timeoutMs: 20_000 })).stdout.toString();
  }
  return cachedFilters;
}

const parseSrtTime = raw => {
  const m = /(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/.exec(String(raw || ''));
  if (!m) return null;
  return ((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 + Number(m[4])) / 1000;
};

export function parseSrtCues(srtText = '') {
  const cues = [];
  const blocks = String(srtText || '').replace(/\r\n/g, '\n').trim().split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trimEnd());
    const timingIdx = lines.findIndex(l => l.includes('-->'));
    if (timingIdx < 0) continue;
    const [a, b] = lines[timingIdx].split('-->');
    const start = parseSrtTime(a);
    const end = parseSrtTime(b);
    const text = lines.slice(timingIdx + 1).join('\n').trim();
    if (start != null && end != null && end > start && text) {
      cues.push({ start, end, text });
    }
  }
  return cues;
}

// Layout intent only. Glyphs, overlap with graphics and real phone readability still need the exported frames.
export function subtitleCraft(cues, {width, height}, deliveryProfile) {
  const {safeArea, minFontPx, maxCps} = craftRules({width,height,deliveryProfile,captions:true});
  const fontSize = Math.max(minFontPx, Math.min(Math.max(18,Math.round(width*.042)),Math.floor(height*.1)));
  const marginL = Math.ceil(width*safeArea.left), marginR = Math.ceil(width*safeArea.right);
  const marginV = Math.ceil(height*safeArea.bottom);
  const fast = [];
  for (const c of cues) {
    const chars = Array.from(c.text.replace(/\s/gu,'')).length, span = c.end-c.start;
    if (span>0 && chars>maxCps*span) fast.push({start:c.start,end:c.end,cps:Math.round(chars/span*10)/10,
      recommendedDuration:Math.ceil(chars/maxCps*10)/10});
  }
  return {basis:'layout',fontSize,minFontPx,marginL,marginR,marginV,safeArea,maxCps,
    cueCount:cues.length,fastCount:fast.length,fast:fast.slice(0,12)};
}

async function hasAudibleAudio(file, { step, signal }) {
  try {
    const res = await run('ffmpeg', ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { step, signal, timeoutMs: 20_000 });
    const text = (res.stderr || res.stdout || '').toString('utf8');
    const m = /max_volume:\s*(-?[\d.]+)\s*dB/i.exec(text);
    if (!m) return false;
    return Number(m[1]) > -70;
  } catch {
    return true;
  }
}

function buildBgmVolumeExpr(baseVolume, envelopes = []) {
  const base = clamp(Number(baseVolume) || 0.16, 0.01, 1);
  const list = (Array.isArray(envelopes) ? envelopes : [])
    .map(e => ({
      start: Math.max(0, Number(e?.start) || 0),
      end: Math.max(0, Number(e?.end) || 0),
      volume: clamp(Number(e?.volume) || base, 0.01, 1)
    }))
    .filter(e => e.end > e.start);
  if (!list.length) return base.toFixed(3);
  let expr = base.toFixed(3);
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    expr = `if(between(t,${e.start.toFixed(3)},${e.end.toFixed(3)}),${e.volume.toFixed(3)},${expr})`;
  }
  return `'${expr}'`;
}

/**
 * 视音频解耦主合成器：
 * - 视频轨：支持场间 xfade 转场（或零损耗 concat）、可选单次编码调色与硬字幕烧录；若逐镜已调色且无转场/硬字幕，全程 -c:v copy 零二次压缩！
 * - 音频轨：支持真 J/L-Cut 声画交错、镜间微淡防爆、Room Tone 环境音底（文件或内置声学合成）、SFX 动作拟音轨、分场 BGM 轨 / 情绪音量包络、人声侧链闪避与 EBU R128 响度。
 */
export async function composeEpisodeMaster({
  segments = [],
  durations = [],
  shots = [],
  format = FORMATS.final,
  output,
  srt = null,
  burnSrt = null,
  burnAss = null,
  deliveryProfile = null,
  burnFallbackToSoft = false,
  manifestDigest = null,
  audioCrossfadeMs = 0,
  transitions = null,
  roomTone = null,
  sfxTracks = [],
  psychoCues = [],
  sampleDir = null,
  autoMix = false,
  bgm = null,
  bgmVolume = 0.16,
  localScore = false,
  bgmEnvelopes = [],
  bgmTracks = [],
  bgmEqCarve = true,
  loudnorm = false,
  loudnormTargetI = -16,
  loudnormTargetTp = -1.5,
  loudnormLra = 11,
  loudnormTwoPass = true,
  locale = 'zh-CN',
  aiDisclosure = null,
  saveCleanVideoTo = null,
  exportStemsDir = null,
  colorGradePreset = 'none',
  grainStrength = 0,
  vignette = false,
  alreadyGraded = false,
  preferHardware = false,
  signal,
  step = 'concat',
  subtitleRenderer = null
}) {
  if (!segments.length) throw new MediaError('INPUT_INVALID', '没有可合成的镜头片段', { step });
  const filtersText = await ffmpegFilters(signal);
  const hasXfade = /\bxfade\b/.test(filtersText);
  const hasSubFilter = /\bsubtitles\b/.test(filtersText);
  const hasSidechain = /\bsidechaincompress\b/.test(filtersText);
  const hasAnoisesrc = /\banoisesrc\b/.test(filtersText);

  // Normalize per-shot transitions (transitionIn on shot i bridges shot i-1 -> shot i)
  const normTransitions = segments.map((_, i) => {
    if (i === 0) return null;
    const raw = (Array.isArray(transitions) ? transitions[i] : null) ?? shots[i]?.transitionIn ?? null;
    if (!raw || raw === 'none') return null;
    const type = typeof raw === 'string' ? raw : raw.type;
    if (!type || type === 'none' || !SCENE_TRANSITIONS.includes(type)) return null;
    const maxDur = Math.min(durations[i - 1] || 0, durations[i] || 0) * 0.4;
    const dur = clamp(Number(typeof raw === 'object' ? raw.duration : 0.35) || 0.35, 0.15, Math.min(1.0, maxDur));
    if (dur < 0.12) return null;
    return { type, duration: Number(dur.toFixed(3)) };
  });
  const hasActiveTransitions = hasXfade && normTransitions.some(Boolean);
  const transitionOverlaps = normTransitions.map(t => (hasActiveTransitions && t ? t.duration : 0));

  const jlPlan = buildJlCutPlan(shots, durations, transitionOverlaps);
  const hasJlCut = jlPlan.some(p => p.jCut > 0.01 || p.lCut > 0.01);
  const totalDur = Math.max(0.1, jlPlan.at(-1)?.videoEnd ?? durations.reduce((a, b) => a + b, 0));

  const validSfx = (Array.isArray(sfxTracks) ? sfxTracks : []).filter(t => t?.file && fs.existsSync(t.file));
  const validBgmTracks = (Array.isArray(bgmTracks) ? bgmTracks : []).filter(t => t?.file && fs.existsSync(t.file));
  let hasSingleBgm = false;
  if (!validBgmTracks.length && bgm && fs.existsSync(bgm)) {
    const bi = await probe(bgm, { step, signal });
    if (!bi.audio) throw new MediaError('INPUT_INVALID', '配乐文件里没有音轨', { step });
    hasSingleBgm = true;
  }
  const hasBgm = validBgmTracks.length > 0 || hasSingleBgm;

  const rtPresetKey = typeof roomTone === 'string' ? roomTone : roomTone?.preset;
  const rtPreset = rtPresetKey && ROOM_TONE_PRESETS[rtPresetKey] ? ROOM_TONE_PRESETS[rtPresetKey] : null;
  const rtFile = typeof roomTone === 'object' && roomTone?.file && fs.existsSync(roomTone.file) ? roomTone.file : null;
  const hasRoomTone = Boolean(rtFile || (rtPreset && hasAnoisesrc));
  const rtVolume = clamp(Number(typeof roomTone === 'object' ? roomTone?.volume : null) || rtPreset?.defaultVolume || 0.016, 0.002, 0.3);

  const burnFile = (burnAss && fs.existsSync(burnAss) && hasSubFilter) ? burnAss : (burnSrt && fs.existsSync(burnSrt) ? burnSrt : null);
  const cues = burnSrt && fs.existsSync(burnSrt) ? parseSrtCues(fs.readFileSync(burnSrt, 'utf8')) : [];
  const layout = burnFile && subtitleCraft(cues,format,deliveryProfile);
  const wantsBurn = Boolean(burnFile && (burnFile.endsWith('.ass') || cues.length > 0));
  const canBurn = wantsBurn && (hasSubFilter || Boolean(subtitleRenderer) || Boolean(findChrome()));
  const effectiveSrt = (wantsBurn && !canBurn && burnFallbackToSoft && burnSrt && fs.existsSync(burnSrt)) ? (srt || burnSrt) : srt;
  const needBurn = wantsBurn && (canBurn || !burnFallbackToSoft);
  const gradeChain = alreadyGraded ? '' : buildColorGradeChain({ colorGradePreset, grainStrength, vignette });
  const needGrade = Boolean(gradeChain);
  const validPsycho = (Array.isArray(psychoCues) ? psychoCues : [])
    .filter(c => c && Object.hasOwn(PSYCHOACOUSTIC_CUES, c.kind) && Number(c.duration) >= 0.2)
    .slice(0, 24);
  // Only dialogue-bearing clips may trigger the automatic mix. Effects and
  // music never feed back into the detector, even when they start before a cut.
  const dialogue = shots.flatMap((s, i) => (s?.voice || s?.line?.trim() || s?.cues?.length) && !s.silent && i < segments.length ? [i] : []);
  const duck = autoMix && dialogue.length ? [hasBgm && 'bgm', validSfx.length && 'sfx', validPsycho.length && 'psy'].filter(Boolean) : [];
  const fadeSec = clamp((Number(audioCrossfadeMs) || 0) / 1000, 0, 0.08);
  const needDecoupledAudio = hasJlCut || hasActiveTransitions || fadeSec >= 0.005 || hasRoomTone || validSfx.length > 0 || validPsycho.length > 0 || hasBgm || Boolean(loudnorm) || Boolean(exportStemsDir);

  // Fast lossless path when nothing needs video/audio re-encoding
  if (!hasActiveTransitions && !needBurn && !needGrade && !needDecoupledAudio && !saveCleanVideoTo) {
    const joinStats = await joinShots(segments, output, { srt: effectiveSrt, manifestDigest, locale, aiDisclosure, signal, step });
    return {
      duration: totalDur,
      timelineStarts: jlPlan.map(p => p.videoStart),
      jlCutApplied: false,
      transitionsApplied: 0,
      roomToneApplied: 'none',
      sfxApplied: 0,
      bgmApplied: false,
      loudnormApplied: false,
      loudnormMode: 'off',
      subtitleLanguage: joinStats?.subtitleLanguage ?? null,
      aiMetadataApplied: Boolean(joinStats?.aiMetadataApplied),
      burnedSubtitles: 0,
      colorGradeApplied: alreadyGraded ? colorGradePreset : 'none',
      singlePassVideo: true
    };
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-master-'));
  const part = output + '.part.mp4';
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.rmSync(part, { force: true });

  try {
    // ── Step A: Build Video Stream (lossless concat OR single-pass xfade/grade/burn) ──
    const videoOnlyFile = path.join(workDir, 'video.mp4');
    let videoSourceFile = null;

    if (!hasActiveTransitions && !needBurn && !needGrade) {
      // Pure lossless video concat! Zero video re-encoding!
      const list = path.join(workDir, 'vlist.txt');
      fs.writeFileSync(list, segments.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
      await run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-an', '-c:v', 'copy', videoOnlyFile], { step, signal });
      videoSourceFile = videoOnlyFile;
    } else {
      const vInputs = [];
      const vGraph = [];
      let nextIdx = 0;
      let curLabel;

      if (hasActiveTransitions && segments.length > 1) {
        const tb = `1/${Math.max(24, Number(format.fps) || 24) * 1000}`;
        for (let i = 0; i < segments.length; i++) {
          vInputs.push('-i', segments[i]);
          vGraph.push(`[${i}:v]fps=${format.fps},settb=${tb},setsar=1,format=yuv420p[vin${i}]`);
          nextIdx++;
        }
        curLabel = 'vin0';
        for (let i = 1; i < segments.length; i++) {
          const outLabel = i === segments.length - 1 ? 'vjoined' : `vx${i}`;
          const tr = normTransitions[i];
          if (tr) {
            const offset = Math.max(0, jlPlan[i].videoStart);
            vGraph.push(`[${curLabel}][vin${i}]xfade=transition=${tr.type}:duration=${tr.duration.toFixed(3)}:offset=${offset.toFixed(3)},settb=${tb}[${outLabel}]`);
          } else {
            vGraph.push(`[${curLabel}][vin${i}]concat=n=2:v=1:a=0,settb=${tb}[${outLabel}]`);
          }
          curLabel = outLabel;
        }
      } else {
        const list = path.join(workDir, 'vlist.txt');
        fs.writeFileSync(list, segments.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
        vInputs.push('-f', 'concat', '-safe', '0', '-i', list);
        nextIdx = 1;
        curLabel = '0:v';
      }

      if (needGrade) {
        vGraph.push(`[${curLabel}]${gradeChain}[vgraded]`);
        curLabel = 'vgraded';
      }

      if (needBurn) {
        if (hasSubFilter) {
          const escPath = burnFile.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
          if (burnFile.endsWith('.ass')) {
            vGraph.push(`[${curLabel}]subtitles='${escPath}'[vout]`);
          } else {
            // libass reads SRT in its default 384 × 288 script coordinates.
            const scaleX = px => Math.ceil(px*384/format.width), scaleY = px => Math.ceil(px*288/format.height);
            const style = `FontSize=${scaleY(layout.fontSize)},MarginL=${scaleX(layout.marginL)},MarginR=${scaleX(layout.marginR)},MarginV=${scaleY(layout.marginV)}`;
            vGraph.push(`[${curLabel}]subtitles='${escPath}':force_style='${style},PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BackColour=&H66000000,BorderStyle=3'[vout]`);
          }
          curLabel = 'vout';
        } else {
          const chrome = subtitleRenderer ? null : findChrome();
          if (!subtitleRenderer && !chrome) {
            throw new MediaError('TOOL_MISSING', '本机 FFmpeg 缺少 subtitles(libass) 滤镜且未检测到 Chrome/Chromium，无法烧录硬字幕', { step });
          }
          const layers = await subtitleLayers({
            cues, width: format.width, height: format.height, workDir, chrome, subtitleRenderer, signal, captionStyle:layout
          });
          for (let i = 0; i < layers.length; i++) {
            const layer = layers[i];
            const idx = nextIdx++;
            vInputs.push(...layer.args);
            const outLabel = i === layers.length - 1 ? 'vout' : `ov${i}`;
            vGraph.push(`[${curLabel}][${idx}:v]${layer.filter}[${outLabel}]`);
            curLabel = outLabel;
          }
        }
      }

      const finalMap = curLabel.includes(':') ? curLabel : `[${curLabel}]`;
      await runWithEncoderFallback(
        vCodec => ['-y', '-v', 'error', ...vInputs,
          ...(vGraph.length ? ['-filter_complex', vGraph.join(';')] : []),
          '-map', finalMap, '-an', '-t', totalDur.toFixed(3),
          ...vCodec, '-r', String(format.fps), videoOnlyFile],
        { format, preferHardware, signal, step }
      );
      videoSourceFile = videoOnlyFile;
    }

    // ── Step B: Build Decoupled Multi-Track Audio Bus ──
    const audioOnlyFile = path.join(workDir, 'audio.m4a');
    let audioSourceFile = null;
    let applyLoudnorm = false;
    let loudnormMode = 'off';
    const targetI = clamp(Number(loudnormTargetI) || -16, -28, -9);
    const targetTp = clamp(Number(loudnormTargetTp) || -1.5, -6, -0.2);
    const lra = clamp(Math.round(Number(loudnormLra) || 11), 7, 18);

    if (!needDecoupledAudio) {
      const list = path.join(workDir, 'alist.txt');
      fs.writeFileSync(list, segments.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
      await run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vn', '-c:a', 'copy', audioOnlyFile], { step, signal });
      audioSourceFile = audioOnlyFile;
    } else {
      const aInputs = [];
      const aGraph = [];
      let aIdx = 0;
      const fgLabels = [];

      // Rebuild PTS from samples after padding. FFmpeg 8 can otherwise discard
      // the leading silence inserted by adelay when atrim follows it.
      // 1) Per-shot foreground audio positioned at jlPlan[i].audioStart with edge micro-fade
      const edgeFade = fadeSec >= 0.005 ? fadeSec : ((hasJlCut || hasActiveTransitions) ? 0.02 : 0);
      for (let i = 0; i < segments.length; i++) {
        const idx = aIdx++;
        aInputs.push('-i', segments[i]);
        const dur = Math.max(0.05, durations[i] || 0.1);
        const startMs = Math.max(0, Math.round((jlPlan[i]?.audioStart ?? 0) * 1000));
        const f = Math.min(edgeFade, dur * 0.25);
        const fadePart = f >= 0.005
          ? `,afade=t=in:st=0:d=${f.toFixed(3)},afade=t=out:st=${Math.max(0, dur - f).toFixed(3)}:d=${f.toFixed(3)}`
          : '';
        const delayPart = startMs > 0 ? `,adelay=${startMs}|${startMs}` : '';
        aGraph.push(`[${idx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=${dur.toFixed(3)},asetpts=PTS-STARTPTS${fadePart}${delayPart},apad=whole_dur=${totalDur.toFixed(3)},asetpts=N/SR/TB,atrim=duration=${totalDur.toFixed(3)}[fg${i}]`);
        fgLabels.push(`[fg${i}]`);
      }

      if (duck.length && hasSidechain) {
        const keys = dialogue.map(i => {
          aGraph.push(fgLabels[i] + 'asplit=2[dry' + i + '][key' + i + ']');
          fgLabels[i] = '[dry' + i + ']';
          return '[key' + i + ']';
        });
        const sum = keys.length === 1 ? 'anull' : 'amix=inputs=' + keys.length + ':duration=first:normalize=0';
        const split = duck.length === 1 ? '' : ',asplit=' + duck.length;
        aGraph.push(keys.join('') + sum + ',highpass=f=110,lowpass=f=5200,asetnsamples=n=1024:p=1' + split + duck.map(b => '[' + b + 'key]').join(''));
      }
      if (fgLabels.length === 1) {
        aGraph.push(`${fgLabels[0]}anull[fgbus]`);
      } else {
        aGraph.push(`${fgLabels.join('')}amix=inputs=${fgLabels.length}:duration=first:normalize=0[fgbus]`);
      }

      // Check audibility for loudnorm safety (pure silence crashes loudnorm)
      const fgAudible = hasBgm || hasRoomTone || validSfx.length > 0 || shots.some(s => !s?.silent);
      applyLoudnorm = Boolean(loudnorm) && fgAudible;

      const masterBuses = [];
      const addBus = name => {
        const label = '[' + name + 'bus]';
        if (!duck.includes(name)) { masterBuses.push(label); return; }
        const out = '[' + name + 'ducked]';
        const music = name === 'bgm';
        if (hasSidechain) {
          const eq = music && bgmEqCarve ? 'equalizer=f=2200:t=q:w=1.4:g=-4.5,' : '';
          const settings = music ? 'threshold=0.018:ratio=5:attack=12:release=300' : 'threshold=0.03:ratio=3:attack=10:release=160';
          // Feed the detector and the ducked bus in equal blocks. Differing PCM
          // and AAC packet sizes can otherwise truncate the effect tail at EOF.
          aGraph.push(label + eq + 'asetnsamples=n=1024:p=1[' + name + 'aligned];[' + name + 'aligned][' + name + 'key]sidechaincompress=' + settings + out);
        } else {
          const windows = dialogue.map(i => {
            const start = Math.max(0, jlPlan[i].audioStart || 0);
            return 'between(t,' + start.toFixed(3) + ',' + (start + durations[i]).toFixed(3) + ')';
          });
          aGraph.push(label + "volume='if(" + windows.join('+') + ',' + (music ? '0.35' : '0.58') + ",1)':eval=frame" + out);
        }
        masterBuses.push(out);
      };
      if (!autoMix && hasBgm && hasSidechain) {
        aGraph.push('[fgbus]asplit=2[fgmain][fgsc]');
        masterBuses.push('[fgmain]');
      } else {
        masterBuses.push('[fgbus]');
      }

      // 2) Room Tone bed
      if (hasRoomTone) {
        const fadeOutStart = Math.max(0, totalDur - Math.min(0.6, totalDur * 0.25));
        if (rtFile) {
          const idx = aIdx++;
          aInputs.push('-stream_loop', '-1', '-i', rtFile);
          aGraph.push(`[${idx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${rtVolume.toFixed(4)},afade=t=in:st=0:d=${Math.min(0.4, totalDur * 0.2).toFixed(3)},afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${Math.min(0.6, totalDur * 0.25).toFixed(3)},atrim=duration=${totalDur.toFixed(3)}[rtbus]`);
        } else {
          aGraph.push(`anoisesrc=c=${rtPreset.color}:r=44100:a=1:d=${totalDur.toFixed(3)},${rtPreset.filter},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${rtVolume.toFixed(4)},afade=t=in:st=0:d=${Math.min(0.4, totalDur * 0.2).toFixed(3)},afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${Math.min(0.6, totalDur * 0.25).toFixed(3)},atrim=duration=${totalDur.toFixed(3)}[rtbus]`);
        }
        masterBuses.push('[rtbus]');
      }

      // 3) SFX Cue Tracks
      if (validSfx.length) {
        const sfxLabels = [];
        for (let i = 0; i < validSfx.length; i++) {
          const sfx = validSfx[i];
          const idx = aIdx++;
          aInputs.push('-i', sfx.file);
          const atMs = Math.max(0, Math.round((Number(sfx.at) || 0) * 1000));
          const vol = clamp(Number(sfx.volume) || 0.65, 0.05, 1.5);
          const sfxDur = Number(sfx.duration) > 0 ? `,atrim=duration=${Number(sfx.duration).toFixed(3)}` : '';
          const delayPart = atMs > 0 ? `,adelay=${atMs}|${atMs}` : '';
          aGraph.push(`[${idx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo${sfxDur},volume=${vol.toFixed(3)}${delayPart},apad=whole_dur=${totalDur.toFixed(3)},asetpts=N/SR/TB,atrim=duration=${totalDur.toFixed(3)}[sfx${i}]`);
          sfxLabels.push(`[sfx${i}]`);
        }
        if (sfxLabels.length === 1) aGraph.push(`${sfxLabels[0]}anull[sfxbus]`);
        else aGraph.push(`${sfxLabels.join('')}amix=inputs=${sfxLabels.length}:duration=first:normalize=0[sfxbus]`);
        addBus('sfx');
      }

      // 3.5) 零素材心理声学张力轨与音效 Stinger（sound-bank 48kHz 采样/合成 + aevalsrc 回退）
      if (validPsycho.length) {
        const samplePack = sampleDir ? loadSamplePack(sampleDir) : null;
        const pLabels = [];
        for (let i = 0; i < validPsycho.length; i++) {
          const cue = validPsycho[i];
          const spec = PSYCHOACOUSTIC_CUES[cue.kind];
          const cDur = clamp(Number(cue.duration) || 1.2, 0.2, Math.min(8, totalDur));
          const cAt = clamp(Number(cue.at) || 0, 0, Math.max(0, totalDur - 0.1));
          const cVol = clamp(Number(cue.volume) || spec.defaultVolume, 0.01, 0.65);
          const delayMs = Math.round(cAt * 1000);
          if (spec.stinger) {
            const wavPath = path.join(workDir, `psy_stinger_${i}.wav`);
            renderStingerWav(spec.stinger, wavPath, { duration: cDur, seed: 1337 + i * 97, samplePack });
            const idx = aIdx++;
            aInputs.push('-i', wavPath);
            aGraph.push(`[${idx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${cVol.toFixed(4)}${delayMs > 0 ? `,adelay=${delayMs}|${delayMs}` : ''},apad=whole_dur=${totalDur.toFixed(3)},asetpts=N/SR/TB,atrim=duration=${totalDur.toFixed(3)}[psy${i}]`);
          } else {
            const fin = cue.kind === 'foley_footsteps' ? 0.004 : Math.min(0.25, cDur * 0.3);
            const fout = Math.min(0.35, cDur * 0.3);
            const expr = spec.expr(cDur);
            aGraph.push(`aevalsrc='${expr}':s=44100:d=${cDur.toFixed(3)},${spec.filter},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${cVol.toFixed(4)},afade=t=in:st=0:d=${fin.toFixed(3)},afade=t=out:st=${Math.max(0, cDur - fout).toFixed(3)}:d=${fout.toFixed(3)}${delayMs > 0 ? `,adelay=${delayMs}|${delayMs}` : ''},apad=whole_dur=${totalDur.toFixed(3)},asetpts=N/SR/TB,atrim=duration=${totalDur.toFixed(3)}[psy${i}]`);
          }
          pLabels.push(`[psy${i}]`);
        }
        if (pLabels.length === 1) aGraph.push(`${pLabels[0]}anull[psybus]`);
        else aGraph.push(`${pLabels.join('')}amix=inputs=${pLabels.length}:duration=first:normalize=0[psybus]`);
        addBus('psy');
      }

      // 4) BGM Bus (multi-track scene BGM OR single BGM with optional dynamic volume envelopes)
      if (hasBgm) {
        if (validBgmTracks.length) {
          const bLabels = [];
          for (let i = 0; i < validBgmTracks.length; i++) {
            const bt = validBgmTracks[i];
            const idx = aIdx++;
            aInputs.push('-stream_loop', '-1', '-i', bt.file);
            const bStart = clamp(Number(bt.start) || 0, 0, totalDur);
            const bEnd = clamp(Number(bt.end) || totalDur, bStart + 0.1, totalDur);
            const bLen = Math.max(0.1, bEnd - bStart);
            const bVol = clamp(Number(bt.volume) || bgmVolume || 0.16, 0.02, 1);
            const fin = Math.min(Number(bt.fadeIn) || 0.6, bLen * 0.3);
            const fout = Math.min(Number(bt.fadeOut) || 0.8, bLen * 0.35);
            const delayMs = Math.round(bStart * 1000);
            aGraph.push(`[${idx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=${bLen.toFixed(3)},asetpts=PTS-STARTPTS,volume=${bVol.toFixed(3)},afade=t=in:st=0:d=${fin.toFixed(3)},afade=t=out:st=${Math.max(0, bLen - fout).toFixed(3)}:d=${fout.toFixed(3)}${delayMs ? `,adelay=${delayMs}|${delayMs}` : ''},apad=whole_dur=${totalDur.toFixed(3)},asetpts=N/SR/TB,atrim=duration=${totalDur.toFixed(3)}[bgm${i}]`);
            bLabels.push(`[bgm${i}]`);
          }
          if (bLabels.length === 1) aGraph.push(`${bLabels[0]}anull[bgmbus]`);
          else aGraph.push(`${bLabels.join('')}amix=inputs=${bLabels.length}:duration=first:normalize=0[bgmbus]`);
        } else {
          const idx = aIdx++;
          aInputs.push('-stream_loop', '-1', '-i', bgm);
          const volExpr = buildBgmVolumeExpr(bgmVolume, bgmEnvelopes);
          // A generated arrangement has its own opening attack and closing cadence.
          const fadeIn = Math.min(localScore ? 0.003 : 0.8, totalDur * 0.25);
          const fadeOut = Math.min(localScore ? 0.06 : 1.2, totalDur * 0.35);
          const fadeOutStart = Math.max(0, totalDur - fadeOut);
          aGraph.push(`[${idx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${volExpr}:eval=frame,afade=t=in:st=0:d=${fadeIn.toFixed(3)},afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeOut.toFixed(3)},atrim=duration=${totalDur.toFixed(3)}[bgmbus]`);
        }
        if (autoMix) addBus('bgm');
        else if (hasSidechain) {
          if (bgmEqCarve) {
            // 好莱坞频段雕刻：先在 2.2kHz 人声核心区挖出 -4.5dB 空间，再配合温和 2.5:1 侧链，消除播客式抽吸感
            aGraph.push('[bgmbus]equalizer=f=2200:t=q:w=1.4:g=-4.5[bgmcarved]');
            aGraph.push('[bgmcarved][fgsc]sidechaincompress=threshold=0.035:ratio=2.5:attack=35:release=320[bgmducked]');
          } else {
            aGraph.push('[bgmbus][fgsc]sidechaincompress=threshold=0.03:ratio=4:attack=30:release=300[bgmducked]');
          }
          masterBuses.push('[bgmducked]');
        } else {
          masterBuses.push('[bgmbus]');
        }
      }

      if (applyLoudnorm && loudnormTwoPass) {
        if (masterBuses.length === 1) {
          aGraph.push(`${masterBuses[0]}anull[aout]`);
        } else {
          aGraph.push(`${masterBuses.join('')}amix=inputs=${masterBuses.length}:duration=first:normalize=0[aout]`);
        }
        const mixRawWav = path.join(workDir, 'mix_raw.wav');
        await run('ffmpeg', [
          '-y', '-v', 'error', ...aInputs,
          '-filter_complex', aGraph.join(';'),
          '-map', '[aout]', '-vn', '-t', totalDur.toFixed(3),
          '-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2',
          mixRawWav
        ], { step: 'postprocess', signal });

        const pass1 = await measureLoudnormPass1(mixRawWav, { targetI, targetTp, targetLra: lra, signal, step: 'postprocess' }).catch(() => null);
        if (pass1) {
          const linearFilter = `loudnorm=I=${targetI}:TP=${targetTp}:LRA=${lra}:measured_I=${pass1.inputI}:measured_TP=${pass1.inputTp}:measured_LRA=${pass1.inputLra}:measured_thresh=${pass1.inputThresh}:offset=${pass1.offset}:linear=true,aresample=44100`;
          await run('ffmpeg', [
            '-y', '-v', 'error', '-i', mixRawWav,
            '-af', linearFilter,
            '-vn', '-t', totalDur.toFixed(3),
            '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2',
            audioOnlyFile
          ], { step: 'postprocess', signal });
          loudnormMode = 'two_pass_linear';
        } else {
          applyLoudnorm = false;
          loudnormMode = 'skipped_silent';
          await run('ffmpeg', [
            '-y', '-v', 'error', '-i', mixRawWav,
            '-vn', '-t', totalDur.toFixed(3),
            '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2',
            audioOnlyFile
          ], { step: 'postprocess', signal });
        }
      } else {
        const normTail = applyLoudnorm ? `,loudnorm=I=${targetI}:TP=${targetTp}:LRA=${lra},aresample=44100` : '';
        if (masterBuses.length === 1) {
          aGraph.push(`${masterBuses[0]}anull${normTail}[aout]`);
        } else {
          aGraph.push(`${masterBuses.join('')}amix=inputs=${masterBuses.length}:duration=first:normalize=0${normTail}[aout]`);
        }
        await run('ffmpeg', [
          '-y', '-v', 'error', ...aInputs,
          '-filter_complex', aGraph.join(';'),
          '-map', '[aout]', '-vn', '-t', totalDur.toFixed(3),
          '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2',
          audioOnlyFile
        ], { step: 'postprocess', signal });
        if (applyLoudnorm) loudnormMode = 'single_pass';
      }
      audioSourceFile = audioOnlyFile;
    }

    // ── Step C: Final Lossless Mux (video + audio + optional soft subtitles) ──
    if (saveCleanVideoTo && videoSourceFile && fs.existsSync(videoSourceFile)) {
      fs.mkdirSync(path.dirname(saveCleanVideoTo), { recursive: true });
      fs.copyFileSync(videoSourceFile, saveCleanVideoTo);
    }

    // Optional DME Stems Export (Dialogue / Music / Effects / M&E) for multi-language dubbing
    let exportedStems = null;
    if (exportStemsDir) {
      fs.mkdirSync(exportStemsDir, { recursive: true });
      const dFile = path.join(exportStemsDir, 'D.m4a');
      const mFile = path.join(exportStemsDir, 'M.m4a');
      const eFile = path.join(exportStemsDir, 'E.m4a');
      const meFile = path.join(exportStemsDir, 'ME.m4a');

      // 1) D stem: foreground dialogue/segment audio aligned on the exact episode timeline
      const dInputs = [];
      const dGraph = [];
      const dLabels = [];
      for (let i = 0; i < segments.length; i++) {
        dInputs.push('-i', segments[i]);
        const dur = Math.max(0.05, durations[i] || 0.1);
        const startMs = Math.max(0, Math.round((jlPlan[i]?.audioStart ?? 0) * 1000));
        const delayPart = startMs > 0 ? `,adelay=${startMs}|${startMs}` : '';
        dGraph.push(`[${i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=${dur.toFixed(3)},asetpts=PTS-STARTPTS${delayPart},apad=whole_dur=${totalDur.toFixed(3)},asetpts=N/SR/TB,atrim=duration=${totalDur.toFixed(3)}[d${i}]`);
        dLabels.push(`[d${i}]`);
      }
      dGraph.push(dLabels.length === 1 ? `${dLabels[0]}anull[dout]` : `${dLabels.join('')}amix=inputs=${dLabels.length}:duration=first:normalize=0[dout]`);
      await run('ffmpeg', ['-y', '-v', 'error', ...dInputs, '-filter_complex', dGraph.join(';'), '-map', '[dout]', '-vn', '-t', totalDur.toFixed(3), '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2', dFile], { step: 'stems', signal });

      // 2) M stem (BGM) & E stem (RoomTone + SFX) -> ME stem
      const meInputs = [];
      const meGraph = [];
      const meLabels = [];
      let mBuilt = false;
      let eBuilt = false;

      if (hasBgm) {
        if (validBgmTracks.length) {
          const bInputs = [], bGraph = [], bLabels = [];
          for (let i = 0; i < validBgmTracks.length; i++) {
            const bt = validBgmTracks[i];
            bInputs.push('-stream_loop', '-1', '-i', bt.file);
            const bStart = clamp(Number(bt.start) || 0, 0, totalDur);
            const bEnd = clamp(Number(bt.end) || totalDur, bStart + 0.1, totalDur);
            const bLen = Math.max(0.1, bEnd - bStart);
            const bVol = clamp(Number(bt.volume) || bgmVolume || 0.16, 0.02, 1);
            const delayMs = Math.round(bStart * 1000);
            bGraph.push(`[${i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=${bLen.toFixed(3)},asetpts=PTS-STARTPTS,volume=${bVol.toFixed(3)}${delayMs ? `,adelay=${delayMs}|${delayMs}` : ''},apad=whole_dur=${totalDur.toFixed(3)},asetpts=N/SR/TB,atrim=duration=${totalDur.toFixed(3)}[mb${i}]`);
            bLabels.push(`[mb${i}]`);
          }
          bGraph.push(bLabels.length === 1 ? `${bLabels[0]}anull[mout]` : `${bLabels.join('')}amix=inputs=${bLabels.length}:duration=first:normalize=0[mout]`);
          await run('ffmpeg', ['-y', '-v', 'error', ...bInputs, '-filter_complex', bGraph.join(';'), '-map', '[mout]', '-vn', '-t', totalDur.toFixed(3), '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2', mFile], { step: 'stems', signal });
        } else {
          const volExpr = buildBgmVolumeExpr(bgmVolume, bgmEnvelopes);
          await run('ffmpeg', ['-y', '-v', 'error', '-stream_loop', '-1', '-i', bgm, '-af', `aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${volExpr}:eval=frame,atrim=duration=${totalDur.toFixed(3)}`, '-vn', '-t', totalDur.toFixed(3), '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2', mFile], { step: 'stems', signal });
        }
        mBuilt = true;
        meInputs.push('-i', mFile);
        meLabels.push(`[${meInputs.length / 2 - 1}:a]`);
      }

      if (hasRoomTone || validSfx.length) {
        const eInputs = [], eGraph = [], eLabels = [];
        let eIdx = 0;
        if (hasRoomTone) {
          if (rtFile) {
            eInputs.push('-stream_loop', '-1', '-i', rtFile);
            eGraph.push(`[${eIdx++}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${rtVolume.toFixed(4)},atrim=duration=${totalDur.toFixed(3)}[ert]`);
          } else {
            eGraph.push(`anoisesrc=c=${rtPreset.color}:r=44100:a=1:d=${totalDur.toFixed(3)},${rtPreset.filter},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${rtVolume.toFixed(4)},atrim=duration=${totalDur.toFixed(3)}[ert]`);
          }
          eLabels.push('[ert]');
        }
        for (let i = 0; i < validSfx.length; i++) {
          const sfx = validSfx[i];
          eInputs.push('-i', sfx.file);
          const atMs = Math.max(0, Math.round((Number(sfx.at) || 0) * 1000));
          const vol = clamp(Number(sfx.volume) || 0.65, 0.05, 1.5);
          eGraph.push(`[${eIdx++}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${vol.toFixed(3)}${atMs ? `,adelay=${atMs}|${atMs}` : ''},apad=whole_dur=${totalDur.toFixed(3)},asetpts=N/SR/TB,atrim=duration=${totalDur.toFixed(3)}[esfx${i}]`);
          eLabels.push(`[esfx${i}]`);
        }
        eGraph.push(eLabels.length === 1 ? `${eLabels[0]}anull[eout]` : `${eLabels.join('')}amix=inputs=${eLabels.length}:duration=first:normalize=0[eout]`);
        await run('ffmpeg', ['-y', '-v', 'error', ...eInputs, '-filter_complex', eGraph.join(';'), '-map', '[eout]', '-vn', '-t', totalDur.toFixed(3), '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2', eFile], { step: 'stems', signal });
        eBuilt = true;
        meInputs.push('-i', eFile);
        meLabels.push(`[${meInputs.length / 2 - 1}:a]`);
      }

      if (meLabels.length === 0) {
        await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `anullsrc=r=44100:cl=stereo:d=${totalDur.toFixed(3)}`, '-t', totalDur.toFixed(3), '-c:a', 'aac', '-b:a', '128k', meFile], { step: 'stems', signal });
      } else if (meLabels.length === 1) {
        fs.copyFileSync(mBuilt ? mFile : eFile, meFile);
      } else {
        meGraph.push(`${meLabels.join('')}amix=inputs=${meLabels.length}:duration=first:normalize=0[meout]`);
        await run('ffmpeg', ['-y', '-v', 'error', ...meInputs, '-filter_complex', meGraph.join(';'), '-map', '[meout]', '-vn', '-t', totalDur.toFixed(3), '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2', meFile], { step: 'stems', signal });
      }
      exportedStems = { D: dFile, ...(mBuilt ? { M: mFile } : {}), ...(eBuilt ? { E: eFile } : {}), ME: meFile };
    }

    const muxInputs = ['-i', videoSourceFile, '-i', audioSourceFile];
    const hasSoftSrt = Boolean(effectiveSrt && fs.existsSync(effectiveSrt) && !needBurn);
    const subLang = iso639_2(locale);
    const { args: metaArgs, aiMetadataApplied } = buildMetadataArgs({ manifestDigest, aiDisclosure });
    if (hasSoftSrt) muxInputs.push('-i', effectiveSrt);
    await run('ffmpeg', [
      '-y', '-v', 'error', ...muxInputs,
      '-map', '0:v', '-map', '1:a',
      ...(hasSoftSrt ? ['-map', '2:0', '-c:s', 'mov_text', '-metadata:s:s:0', `language=${subLang}`] : []),
      ...metaArgs,
      '-c:v', 'copy', '-c:a', 'copy', '-t', totalDur.toFixed(3),
      '-movflags', '+faststart', part
    ], { step, signal });
    fs.renameSync(part, output);

    return {
      duration: totalDur,
      timelineStarts: jlPlan.map(p => p.videoStart),
      jlCutApplied: hasJlCut,
      jlCutCount: jlPlan.filter(p => p.jCut > 0.01 || p.lCut > 0.01).length,
      transitionsApplied: hasActiveTransitions ? normTransitions.filter(Boolean).length : 0,
      roomToneApplied: hasRoomTone ? (rtFile ? path.basename(rtFile) : rtPresetKey) : 'none',
      sfxApplied: validSfx.length,
      psychoCuesApplied: validPsycho.length,
      ...(autoMix ? { autoMix: { mode: !duck.length ? 'idle' : hasSidechain ? 'sidechain' : 'windows',
        dialogueClips: dialogue.length, ducked: duck, foley: validPsycho.filter(c => c.kind.startsWith('foley_')).length } } : {}),
      bgmEqCarved: Boolean(hasBgm && hasSidechain && bgmEqCarve && (!autoMix || duck.includes('bgm'))),
      bgmApplied: hasBgm,
      bgmTrackCount: validBgmTracks.length || (hasSingleBgm ? 1 : 0),
      loudnormApplied: applyLoudnorm,
      loudnormMode,
      loudnormTarget: applyLoudnorm ? { I: targetI, TP: targetTp, LRA: lra } : null,
      subtitleLanguage: hasSoftSrt ? subLang : null,
      aiMetadataApplied,
      ...(exportedStems ? { stems: exportedStems } : {}),
      ...(saveCleanVideoTo ? { cleanVideoFile: saveCleanVideoTo } : {}),
      ...(needBurn && {subtitleCraft:{...layout,renderer:hasSubFilter ? 'libass' : subtitleRenderer ? 'custom' : 'chrome'}}),
      burnedSubtitles: needBurn ? (burnFile.endsWith('.ass') ? Math.max(1, shots.filter(s => s.line).length) : cues.length) : 0,
      colorGradeApplied: COLOR_GRADES[colorGradePreset] ? colorGradePreset : 'none',
      grainStrength: Math.max(0, Math.min(15, Math.round(Number(grainStrength) || 0))),
      vignetteApplied: Boolean(vignette),
      singlePassVideo: true
    };
  } finally {
    try { fs.rmSync(part, { force: true }); } catch {}
    cleanupTempDir(workDir);
  }
}

/**
 * 成片后置加工（保留向后兼容导出）：全片统一电影调色/胶片颗粒/暗角、整集 BGM 配乐混音（含人声侧链闪避与淡入淡出）、EBU R128 响度均衡、硬字幕烧录。
 */
export async function postProcessEpisode({
  input, output, format = FORMATS.final,
  bgm = null, bgmVolume = 0.16, bgmEnvelopes = [], bgmSidechain = true, bgmSpeech = [], bgmWindow = null, bgmFadeIn = null,
  bgmSpeed = 1, bgmTone = 'none', sfxCues = [], sampleDir = null,
  loudnorm = false, burnSrt = null,
  colorGradePreset = 'none', grainStrength = 0, vignette = false, lutFile = null, lutIntensity = 1.0,
  duration = null, manifestDigest = null, signal, step = 'postprocess', subtitleRenderer = null
}) {
  const info = await probe(input, { step, signal });
  const totalDur = Math.max(0.1, Number(bgmWindow?.duration ?? duration) || info.duration || info.video?.duration || 1);
  const outDur = Math.max(0.1, Number(bgmWindow ? duration : totalDur) || info.duration || info.video?.duration || 1);
  let hasBgm = false;
  if (bgm) {
    const bgmInfo = await probe(bgm, { step, signal });
    if (!bgmInfo.audio) throw new MediaError('INPUT_INVALID', '配乐文件里没有音轨', { step });
    hasBgm = true;
  }
  const validSfxCues = (Array.isArray(sfxCues) ? sfxCues : [])
    .filter(c => c && Object.hasOwn(STINGER_PRESETS, c.kind) && Number.isFinite(Number(c.at)) && Number(c.at) >= 0 && Number(c.at) < outDur)
    .slice(0, 60);
  const cues = burnSrt && fs.existsSync(burnSrt) ? parseSrtCues(fs.readFileSync(burnSrt, 'utf8')).slice(0, 120) : [];
  const needBurn = cues.length > 0;
  const gradeChain = buildColorGradeChain({ colorGradePreset, grainStrength, vignette });
  const lutChain = lutFile && fs.existsSync(lutFile) ? buildLut3dFilter(lutFile, lutIntensity) : '';
  const needGrade = Boolean(gradeChain || lutChain);
  // 纯静音轨道（如无声首帧 Animatic 预览）直接进 FFmpeg loudnorm 会产出 NaN 导致 AAC 编码失败，自动跳过响度均衡。
  const applyLoudnorm = Boolean(loudnorm) && (hasBgm || validSfxCues.length > 0 || (Boolean(info.audio) && await hasAudibleAudio(input, { step, signal })));
  if (!hasBgm && !validSfxCues.length && !applyLoudnorm && !needBurn && !needGrade) {
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.copyFileSync(input, output);
    return { bgmApplied: false, sfxApplied: 0, loudnormApplied: false, burnedSubtitles: 0, colorGradeApplied: 'none', grainStrength: 0, vignetteApplied: false };
  }

  const filtersText = await ffmpegFilters(signal);
  const hasSubFilter = /\bsubtitles\b/.test(filtersText);
  const hasSidechain = /\bsidechaincompress\b/.test(filtersText);
  // 拼接后的各段可能带着不同的色彩标记（来源或抠像背景不同）。标记中途变化时 FFmpeg 默认重建整张滤镜图，
  // 已读入的字幕轨和排在前面的配乐会被丢掉：后面的字幕不再出现，配乐被跳掉一截。画幅不变，不需要重建。
  const inputs = ['-reinit_filter', '0', '-i', input];
  let nextInputIdx = 1;
  let bgmIdx = null;
  if (hasBgm) {
    bgmIdx = nextInputIdx++;
    inputs.push('-stream_loop', '-1', '-i', bgm);
  }

  const workDir = ((needBurn && !hasSubFilter) || validSfxCues.length > 0) ? fs.mkdtempSync(path.join(os.tmpdir(), 'ob-burn-')) : null;
  const part = output + '.part.mp4';
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.rmSync(part, { force: true });

  try {
    const graph = [];
    let videoMap = '0:v';
    let audioMap = '0:a';

    if (needGrade) {
      let cur = '0:v';
      if (gradeChain) {
        const nextTag = lutChain ? 'vgrade_pre' : 'vgrade';
        graph.push(`[${cur}]${gradeChain}[${nextTag}]`);
        cur = nextTag;
      }
      if (lutChain) {
        graph.push(`[${cur}]${lutChain}[vgrade]`);
      }
      videoMap = '[vgrade]';
    }

    if (needBurn) {
      const subSrc = videoMap === '0:v' ? '0:v' : 'vgrade';
      if (hasSubFilter) {
        const escSrt = burnSrt.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
        graph.push(`[${subSrc}]subtitles='${escSrt}':force_style='FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BackColour=&H66000000,BorderStyle=3,MarginV=36'[vout]`);
        videoMap = '[vout]';
      } else {
        const chrome = subtitleRenderer ? null : findChrome();
        if (!subtitleRenderer && !chrome) {
          throw new MediaError('TOOL_MISSING', '本机 FFmpeg 缺少 subtitles(libass) 滤镜且未检测到 Chrome/Chromium，无法烧录硬字幕', { step });
        }
        const width = format?.width || info.video?.width || 720;
        const height = format?.height || info.video?.height || 1280;
        const layers = await subtitleLayers({ cues, width, height, workDir, chrome, subtitleRenderer, signal });
        let prevLabel = subSrc;
        for (let i = 0; i < layers.length; i++) {
          const layer = layers[i];
          const idx = nextInputIdx++;
          inputs.push(...layer.args);
          const outLabel = i === layers.length - 1 ? 'vout' : `ov${i}`;
          graph.push(`[${prevLabel}][${idx}:v]${layer.filter}[${outLabel}]`);
          prevLabel = outLabel;
        }
        videoMap = '[vout]';
      }
    }

    if (hasBgm || validSfxCues.length) {
      const mixInputs = [];
      const fgSrc = info.audio ? '[0:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo' : `anullsrc=r=44100:cl=stereo:d=${outDur.toFixed(3)},aformat=sample_fmts=fltp:channel_layouts=stereo`;
      if (hasBgm && hasSidechain && bgmSidechain && info.audio) {
        graph.push(`${fgSrc},asplit=2[fg][sc]`);
      } else {
        graph.push(`${fgSrc}[fg]`);
      }
      mixInputs.push('[fg]');

      if (hasBgm) {
        let volExpr = buildBgmVolumeExpr(bgmVolume, bgmEnvelopes);
        if (bgmSpeech.length) {
          // Lower music to 30% over speech, with an attack and release around each cue.
          const terms = bgmSpeech.map(({start,end}) => {
            const from=Number(start).toFixed(3), to=Number(end).toFixed(3);
            return 'clip(min((t-'+from+'+0.10)/0.10,('+to+'+0.24-t)/0.24),0,1)';
          });
          volExpr = "'"+volExpr.replaceAll("'",'')+"*(1-0.7*min(1,"+terms.join('+')+"))'";
        }
        const speedF = bgmSpeedFilter(bgmSpeed);
        const toneF = bgmToneFilter(bgmTone);
        const fxParts = [speedF, toneF].filter(Boolean);
        const fxChain = fxParts.length ? ',' + fxParts.join(',') : '';
        const fadeOutStart = Math.max(0, totalDur - Math.min(1.2, totalDur * 0.35));
        const bgmChain = `[${bgmIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo${fxChain},volume=${volExpr}:eval=frame,afade=t=in:st=0:d=${Math.min(bgmFadeIn ?? 0.8, totalDur * 0.25).toFixed(3)},afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${Math.min(1.2, totalDur * 0.35).toFixed(3)},atrim=duration=${totalDur.toFixed(3)}[bgm]`;
        graph.push(bgmWindow ? bgmChain.replace('[bgm]', ',atrim=start='+bgmWindow.offset+':duration='+outDur+',asetpts=PTS-STARTPTS[bgm]') : bgmChain);
        if (hasSidechain && bgmSidechain && info.audio) {
          graph.push('[bgm][sc]sidechaincompress=threshold=0.03:ratio=4:attack=30:release=300[ducked]');
          mixInputs.push('[ducked]');
        } else {
          mixInputs.push('[bgm]');
        }
      }

      if (validSfxCues.length) {
        const samplePack = sampleDir ? loadSamplePack(sampleDir) : null;
        const sfxLabels = [];
        for (let i = 0; i < validSfxCues.length; i++) {
          const cue = validSfxCues[i];
          const preset = STINGER_PRESETS[cue.kind];
          const cDur = clamp(Number(cue.duration) || preset.defaultDuration, 0.15, Math.min(6, outDur));
          const cAt = clamp(Number(cue.at) || 0, 0, Math.max(0, outDur - 0.05));
          const cVol = clamp(Number(cue.volume) || preset.defaultVolume, 0.05, 1.0);
          const wavPath = path.join(workDir, `edit_stinger_${i}.wav`);
          renderStingerWav(cue.kind, wavPath, { duration: cDur, seed: 2411 + i * 131, samplePack });
          const idx = nextInputIdx++;
          inputs.push('-i', wavPath);
          const delayMs = Math.round(cAt * 1000);
          graph.push(`[${idx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${cVol.toFixed(3)}${delayMs > 0 ? `,adelay=${delayMs}|${delayMs}` : ''},apad=whole_dur=${outDur.toFixed(3)},asetpts=N/SR/TB,atrim=duration=${outDur.toFixed(3)}[sfx${i}]`);
          sfxLabels.push(`[sfx${i}]`);
        }
        if (sfxLabels.length === 1) graph.push(`${sfxLabels[0]}anull[sfxbus]`);
        else graph.push(`${sfxLabels.join('')}amix=inputs=${sfxLabels.length}:duration=first:normalize=0[sfxbus]`);
        mixInputs.push('[sfxbus]');
      }

      const norm = applyLoudnorm ? ',loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100' : '';
      graph.push(`${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:normalize=0${norm}[aout]`);
      audioMap = '[aout]';
    } else if (applyLoudnorm) {
      graph.push('[0:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100[aout]');
      audioMap = '[aout]';
    }

    const vCodec = (needBurn || needGrade) ? [...(await videoEncoder(format, signal)), '-r', String(format?.fps || 24)] : ['-c:v', 'copy'];
    const aCodec = (hasBgm || validSfxCues.length || applyLoudnorm) ? ['-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2'] : ['-c:a', 'copy'];
    await run('ffmpeg', [
      '-y', '-v', 'error', ...inputs,
      ...(graph.length ? ['-filter_complex', graph.join(';')] : []),
      '-map', videoMap, '-map', audioMap,
      '-map', '0:s?', '-c:s', 'copy',
      ...(manifestDigest ? ['-metadata', 'comment=OpenBacklot ' + manifestDigest] : []),
      '-t', outDur.toFixed(3),
      ...vCodec, ...aCodec, '-movflags', '+faststart', part
    ], { step, signal });
    fs.renameSync(part, output);
    return {
      bgmApplied: hasBgm,
      sfxApplied: validSfxCues.length,
      loudnormApplied: applyLoudnorm,
      burnedSubtitles: cues.length,
      colorGradeApplied: COLOR_GRADES[colorGradePreset] ? colorGradePreset : 'none',
      grainStrength: Math.max(0, Math.min(15, Math.round(Number(grainStrength) || 0))),
      vignetteApplied: Boolean(vignette),
    };
  } finally {
    try { fs.rmSync(part, { force: true }); } catch {}
    cleanupTempDir(workDir);
  }
}

