// 母版质检与渠道交付验收引擎（Master QC & Channel Delivery Verification）
// 对最终编码文件与外挂字幕执行独立实测，输出统一证据回执（要求 / 实测 / 结论 / 定位 / 修复建议）。

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { resolveDeliveryProfile } from '../production/delivery-profiles.js';
import { measure, measureLoudness, probe, verifyBitstreamDecode } from './tools.js';

export const MASTER_QC_RULE_VERSION = '2026-12-10.1';

function sha256File(file) {
  const h = createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex');
}

function round(v, d = 3) {
  if (!Number.isFinite(Number(v))) return null;
  const f = 10 ** d;
  return Math.round(Number(v) * f) / f;
}

function parseStampSec(s) {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(String(s || '').trim());
  if (!m) return null;
  const ms = Number(m[4].padEnd(3, '0'));
  return ((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 + ms) / 1000;
}

export function parseSrtEntries(srtText = '') {
  const normalized = String(srtText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];
  const blocks = normalized.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trimEnd());
    const tcIdx = lines.findIndex(l => l.includes('-->'));
    if (tcIdx < 0) continue;
    const [rawStart, rawEnd] = lines[tcIdx].split('-->').map(p => p.trim().split(/\s+/)[0]);
    const start = parseStampSec(rawStart);
    const end = parseStampSec(rawEnd);
    const idxNum = tcIdx > 0 ? Number(lines[tcIdx - 1].trim()) : cues.length + 1;
    const textLines = lines.slice(tcIdx + 1).filter(l => l.trim() !== '');
    cues.push({
      index: Number.isFinite(idxNum) ? idxNum : cues.length + 1,
      start,
      end,
      text: textLines.join('\n'),
      lines: textLines
    });
  }
  return cues;
}

export function inspectSrtTimings(srtText, videoDurationSec, { overflowToleranceSec = 0.05, maxCps = 24, maxCharsPerLine = 42 } = {}) {
  const cues = parseSrtEntries(srtText);
  const overflows = [];
  const overlaps = [];
  const invalidTiming = [];
  const paceWarnings = [];
  let prev = null;
  for (const cue of cues) {
    if (cue.start == null || cue.end == null || cue.end <= cue.start) {
      invalidTiming.push({ index: cue.index, start: cue.start, end: cue.end, text: cue.text });
      continue;
    }
    if (prev && cue.start < prev.end - 0.01) {
      overlaps.push({ prevIndex: prev.index, index: cue.index, prevEnd: round(prev.end), start: round(cue.start), overlapSec: round(prev.end - cue.start) });
    }
    if (Number.isFinite(videoDurationSec) && cue.end > videoDurationSec + overflowToleranceSec) {
      overflows.push({
        index: cue.index,
        start: round(cue.start),
        end: round(cue.end),
        videoDuration: round(videoDurationSec),
        overflowSec: round(cue.end - videoDurationSec),
        text: cue.text
      });
    }
    const dur = Math.max(0.05, cue.end - cue.start);
    const charCount = cue.text.replace(/\s+/g, '').length;
    const cps = charCount / dur;
    const maxLine = Math.max(0, ...cue.lines.map(l => l.length));
    if (cps > maxCps || maxLine > maxCharsPerLine) {
      paceWarnings.push({ index: cue.index, cps: round(cps, 1), maxLine, text: cue.text.slice(0, 30) });
    }
    prev = cue;
  }
  const lastCue = cues.at(-1) ?? null;
  return {
    cueCount: cues.length,
    lastCueEnd: lastCue ? round(lastCue.end) : null,
    videoDuration: Number.isFinite(videoDurationSec) ? round(videoDurationSec) : null,
    overflows,
    overlaps,
    invalidTiming,
    paceWarnings
  };
}

function aspectMatches(width, height, expectedAspect) {
  if (!expectedAspect || expectedAspect === 'any') return true;
  if (!width || !height) return false;
  const ratio = width / height;
  const map = { '9:16': 9 / 16, '16:9': 16 / 9, '3:4': 3 / 4, '4:3': 4 / 3, '1:1': 1, '21:9': 21 / 9 };
  const target = map[expectedAspect];
  if (!target) return true;
  return Math.abs(ratio - target) / target <= 0.04;
}

function hasAiImplicitTag(tags = {}) {
  const entries = Object.entries(tags || {});
  for (const [k, v] of entries) {
    const key = String(k).toLowerCase();
    const val = String(v || '');
    if (/aigc|ai_disclosure|ai_generated|c2pa|digital_source_type/i.test(key) && val.trim()) {
      return { present: true, key: k, value: val };
    }
    if (key === 'comment' && /aigc|ai[-_ ]?generated|gb45438|trainedalgorithmicmedia/i.test(val)) {
      return { present: true, key: k, value: val };
    }
  }
  return { present: false, key: null, value: null };
}

function matchesWaiver(waivers = [], ruleId) {
  return (waivers || []).find(w => w && (w.ruleId === ruleId || w.rule_id === ruleId || w.rule === ruleId)) ?? null;
}

/**
 * 对最终编码视频文件（及可选外挂字幕）按渠道模板执行独立实测，输出统一证据回执。
 */
export async function verifyMaster({
  videoFile,
  srtFile = null,
  srtText = null,
  profile = 'cn-microdrama-vertical',
  profileOverrides = null,
  waivers = [],
  fileDigest = null,
  fileVersion = null,
  measurement = null,
  signal
} = {}) {
  const spec = resolveDeliveryProfile(profile, profileOverrides);
  const created = new Date().toISOString();
  const items = [];
  const push = item => items.push({
    ruleId: item.ruleId,
    ruleVersion: MASTER_QC_RULE_VERSION,
    category: item.category,
    label: item.label,
    severity: item.severity ?? 'block',
    requirement: item.requirement,
    observed: item.observed,
    verdict: item.verdict,
    location: item.location ?? null,
    repairHint: item.repairHint ?? null
  });

  if (!videoFile || !fs.existsSync(videoFile)) {
    push({
      ruleId: 'QC01', category: 'container', label: '母版文件存在且可解码',
      requirement: '目标成片文件存在且包含有效视频流',
      observed: '文件不存在',
      verdict: 'fail',
      location: { file: videoFile ?? null, fileVersion },
      repairHint: '先合成或提供有效的成片 MP4 文件再执行质检'
    });
    return finalizeReceipt({ spec, videoFile, fileDigest: null, fileVersion, size: null, duration: null, items, probeInfo: null, loudness: null, subtitleReport: null, created });
  }

  const digest = fileDigest || sha256File(videoFile);
  let probeInfo = null;
  try {
    probeInfo = await probe(videoFile, { step: 'master_qc_probe', signal });
  } catch (err) {
    push({
      ruleId: 'QC01', category: 'container', label: '母版文件存在且可解码',
      requirement: 'ffprobe 可正常解析容器与流信息',
      observed: err?.message || '解码失败',
      verdict: 'fail',
      location: { file: videoFile, fileVersion, digest: digest.slice(0, 12) },
      repairHint: '检查成片是否写入中断并重新合成'
    });
    return finalizeReceipt({ spec, videoFile, fileDigest: digest, fileVersion, size: null, duration: null, items, probeInfo: null, loudness: null, subtitleReport: null, created });
  }

  const v = probeInfo.video;
  const a = probeInfo.audio;
  const videoDur = v?.duration ?? probeInfo.duration;

  // QC01: 视频流与全比特流严格解码（借鉴 VibeVideoAgent -xerror 全流解码验毒）
  const bitstreamDecode = v && videoDur > 0
    ? await verifyBitstreamDecode(videoFile, { step: 'master_qc_decode', signal })
    : { passed: false, error: '缺少有效视频流' };
  const qc01Ok = Boolean(v && videoDur > 0 && bitstreamDecode.passed);
  push({
    ruleId: 'QC01', category: 'container', label: '视频流可解码',
    requirement: '包含有效视频流、时长 > 0 且通过 FFmpeg -xerror 全比特流解码',
    observed: !v ? '缺少视频流'
      : !bitstreamDecode.passed ? `流头可读但比特流解码损坏（${bitstreamDecode.error}）`
      : `${v.codec} ${v.width}x${v.height} (${round(videoDur)}s, full-decode passed)`,
    verdict: qc01Ok ? 'pass' : 'fail',
    location: { fileVersion, digest: digest.slice(0, 12), duration: round(videoDur), fullDecode: bitstreamDecode.passed },
    repairHint: qc01Ok ? null : '重新编码或重新合成有效视频轨（文件可能写入截断或帧数据损坏）'
  });

  // QC02: 分辨率与画幅
  if (v) {
    const aspectOk = aspectMatches(v.width, v.height, spec.video.aspect);
    const minOk = v.width >= spec.video.minWidth && v.height >= spec.video.minHeight;
    push({
      ruleId: 'QC02', category: 'video', label: '分辨率与画幅规格',
      requirement: `画幅 ${spec.video.aspect}，最低 ${spec.video.minWidth}×${spec.video.minHeight}（推荐 ${spec.video.recommendedWidth}×${spec.video.recommendedHeight}）`,
      observed: `${v.width}×${v.height}`,
      verdict: aspectOk && minOk ? 'pass' : 'fail',
      location: { width: v.width, height: v.height, aspect: `${v.width}:${v.height}` },
      repairHint: aspectOk && minOk ? null : `按渠道模板调整输出画幅为 ${spec.video.aspect} 且不低于 ${spec.video.minWidth}×${spec.video.minHeight}`
    });

    // QC03: 编码与帧率
    const codecOk = !spec.video.codecs?.length || spec.video.codecs.includes(v.codec);
    const fps = round(v.fps, 2);
    const [minFps, maxFps] = spec.video.fpsRange ?? [12, 60];
    const fpsOk = fps != null && fps >= minFps && fps <= maxFps;
    push({
      ruleId: 'QC03', category: 'video', label: '视频编码与帧率',
      requirement: `编码 ${spec.video.codecs.join('/')}，帧率 ${minFps}–${maxFps} fps`,
      observed: `${v.codec || 'unknown'} @ ${fps ?? '?'} fps`,
      verdict: codecOk && fpsOk ? 'pass' : 'fail',
      location: { codec: v.codec, fps, pixFmt: v.pixFmt },
      repairHint: codecOk && fpsOk ? null : '使用 H.264/HEVC 与渠道支持的帧率重新封装或编码'
    });
  }

  // QC04: 音轨存在性与基础规格
  if (!a) {
    const reqAudio = Boolean(spec.audio.required);
    push({
      ruleId: 'QC04', category: 'audio', label: '音轨完整性',
      severity: reqAudio ? 'block' : 'warn',
      requirement: reqAudio ? `必须包含音轨（≥ ${spec.audio.minSampleRate}Hz）` : '预览模式允许无音轨',
      observed: '音轨缺失（0 条音频流）',
      verdict: reqAudio ? 'fail' : 'na',
      location: { fileVersion, digest: digest.slice(0, 12), audioStreams: 0 },
      repairHint: reqAudio ? '检查原片音轨、配音或房噪配置并重新混音导出' : null
    });
  } else {
    const srOk = !spec.audio.minSampleRate || (a.sampleRate != null && a.sampleRate >= spec.audio.minSampleRate);
    push({
      ruleId: 'QC04', category: 'audio', label: '音轨完整性',
      requirement: `包含音轨且采样率 ≥ ${spec.audio.minSampleRate}Hz`,
      observed: `${a.codec} ${a.sampleRate ?? '?'}Hz ${a.channels ?? '?'}ch (${round(a.duration)}s)`,
      verdict: srOk ? 'pass' : 'fail',
      location: { codec: a.codec, sampleRate: a.sampleRate, channels: a.channels },
      repairHint: srOk ? null : `重采样音轨至 ≥ ${spec.audio.minSampleRate}Hz`
    });
  }

  // QC05: EBU R128 响度与真实峰值实测
  let loudness = null;
  if (a) {
    try {
      loudness = await measureLoudness(videoFile, { step: 'master_qc_loudness', signal });
    } catch {
      loudness = null;
    }
    if (!loudness) {
      push({
        ruleId: 'QC05', category: 'audio', label: '响度与真实峰值实测（EBU R128）',
        requirement: `${spec.audio.targetLufs} ± ${spec.audio.lufsTolerance} LUFS，True Peak ≤ ${spec.audio.maxTruePeak} dBTP`,
        observed: '无法测得有效响度读数',
        verdict: 'unknown',
        location: { fileVersion },
        repairHint: '确认本机 FFmpeg 支持 ebur128 滤镜后复测'
      });
    } else if (loudness.silent) {
      const silenceWaiver = matchesWaiver(waivers, 'QC05') || matchesWaiver(waivers, 'deliberate_silence');
      push({
        ruleId: 'QC05', category: 'audio', label: '响度与真实峰值实测（EBU R128）',
        severity: spec.audio.required ? 'block' : 'warn',
        requirement: `${spec.audio.targetLufs} ± ${spec.audio.lufsTolerance} LUFS，True Peak ≤ ${spec.audio.maxTruePeak} dBTP`,
        observed: `全片近静音（I=${loudness.integratedLufs ?? '-inf'} LUFS）`,
        verdict: silenceWaiver ? 'waived' : (spec.audio.required ? 'fail' : 'na'),
        location: { integratedLufs: loudness.integratedLufs, truePeakDbtp: loudness.truePeakDbtp, waiver: silenceWaiver?.reason ?? null },
        repairHint: silenceWaiver ? null : '核对是否误静音对白/配乐，若为刻意全片无声请登记导演豁免'
      });
    } else {
      const lufsDiff = Math.abs(loudness.integratedLufs - spec.audio.targetLufs);
      const lufsOk = lufsDiff <= spec.audio.lufsTolerance;
      const tpOk = loudness.truePeakDbtp == null || loudness.truePeakDbtp <= spec.audio.maxTruePeak + 0.05;
      push({
        ruleId: 'QC05', category: 'audio', label: '响度与真实峰值实测（EBU R128）',
        requirement: `${spec.audio.targetLufs} ± ${spec.audio.lufsTolerance} LUFS，True Peak ≤ ${spec.audio.maxTruePeak} dBTP`,
        observed: `I=${loudness.integratedLufs} LUFS，TP=${loudness.truePeakDbtp ?? '?'} dBTP，LRA=${loudness.lra ?? '?'} LU`,
        verdict: lufsOk && tpOk ? 'pass' : 'fail',
        location: { integratedLufs: loudness.integratedLufs, truePeakDbtp: loudness.truePeakDbtp, lra: loudness.lra },
        repairHint: lufsOk && tpOk ? null : `启用渠道模板 ${spec.id} 重新执行两遍线性 loudnorm（目标 ${spec.audio.targetLufs} LUFS / TP ${spec.audio.maxTruePeak} dBTP）`
      });
    }
  } else {
    push({
      ruleId: 'QC05', category: 'audio', label: '响度与真实峰值实测（EBU R128）',
      severity: 'warn',
      requirement: `${spec.audio.targetLufs} ± ${spec.audio.lufsTolerance} LUFS`,
      observed: '无音轨，跳过响度测量',
      verdict: 'na'
    });
  }

  // QC06 & QC07: 字幕止点与重叠校验
  const resolvedSrtText = srtText != null
    ? String(srtText)
    : (srtFile && fs.existsSync(srtFile) ? fs.readFileSync(srtFile, 'utf8') : null);
  let subtitleReport = null;
  if (resolvedSrtText != null && resolvedSrtText.trim()) {
    subtitleReport = inspectSrtTimings(resolvedSrtText, videoDur, spec.subtitles);
    const overflow = subtitleReport.overflows[0] ?? null;
    push({
      ruleId: 'QC06', category: 'subtitles', label: '字幕止点不得晚于片尾',
      severity: spec.subtitles.requireNoOverflow ? 'block' : 'warn',
      requirement: `最后一条字幕止点 ≤ 片尾时长（${round(videoDur)}s，容差 ${spec.subtitles.overflowToleranceSec}s）`,
      observed: overflow
        ? `第 ${overflow.index} 条字幕止点 ${overflow.end}s 晚于片尾 ${overflow.videoDuration}s（超出 ${overflow.overflowSec}s）`
        : `共 ${subtitleReport.cueCount} 条字幕，末条止点 ${subtitleReport.lastCueEnd ?? 0}s ≤ 片尾 ${round(videoDur)}s`,
      verdict: overflow ? 'fail' : 'pass',
      location: overflow
        ? { fileVersion, digest: digest.slice(0, 12), cueIndex: overflow.index, lastCueEnd: overflow.end, videoDuration: overflow.videoDuration, overflowSec: overflow.overflowSec, srtFile }
        : { cueCount: subtitleReport.cueCount, lastCueEnd: subtitleReport.lastCueEnd, videoDuration: round(videoDur) },
      repairHint: overflow ? `将第 ${overflow.index} 条及之后字幕的止点裁齐至 ≤ ${round(videoDur)}s 后重新封装字幕` : null
    });

    const overlap = subtitleReport.overlaps[0] ?? null;
    const badTiming = subtitleReport.invalidTiming[0] ?? null;
    push({
      ruleId: 'QC07', category: 'subtitles', label: '字幕时间轴无重叠与倒挂',
      severity: spec.subtitles.requireNoOverlap ? 'block' : 'warn',
      requirement: '相邻字幕无时间重叠，每条止点晚于起点',
      observed: badTiming
        ? `第 ${badTiming.index} 条时间码异常（${badTiming.start} → ${badTiming.end}）`
        : (overlap ? `第 ${overlap.prevIndex} 条与第 ${overlap.index} 条重叠 ${overlap.overlapSec}s` : '时间轴连续无重叠'),
      verdict: badTiming || overlap ? 'fail' : 'pass',
      location: badTiming || overlap || { cueCount: subtitleReport.cueCount },
      repairHint: badTiming || overlap ? '修正重叠或倒挂的字幕起止时间后重新导出' : null
    });
  } else {
    push({
      ruleId: 'QC06', category: 'subtitles', label: '字幕止点不得晚于片尾',
      severity: 'info',
      requirement: '如有外挂字幕，末条止点不得晚于片尾',
      observed: '未提供外挂 SRT 字幕',
      verdict: 'na'
    });
  }

  // QC08: 黑场 / 冻帧 / 意外长静音（支持刻意静默豁免）
  const meas = measurement || (await measure(videoFile, { step: 'master_qc_measure', signal }).catch(() => null));
  if (meas) {
    const longSilences = (meas.audio?.silences ?? []).filter(([s, e]) => (e - s) >= 2.0);
    const blacks = meas.video?.blackIntervals ?? [];
    const freezes = meas.video?.freezeIntervals ?? [];
    const silenceWaiver = matchesWaiver(waivers, 'QC08') || matchesWaiver(waivers, 'deliberate_silence');
    const hasProblem = blacks.length > 0 || freezes.length > 0 || (longSilences.length > 0 && !silenceWaiver);
    const waivedOnly = !blacks.length && !freezes.length && longSilences.length > 0 && Boolean(silenceWaiver);
    push({
      ruleId: 'QC08', category: 'continuity', label: '黑场 / 冻帧 / 异常长静音核查',
      severity: 'warn',
      requirement: '无意外黑场、静止冻帧或 ≥2s 无声断层（导演批准的刻意静默除外）',
      observed: waivedOnly
        ? `检出 ${longSilences.length} 处 ≥2s 静默，已按豁免放行（${silenceWaiver.reason || '刻意静默'}）`
        : `黑场 ${blacks.length} 处、冻帧 ${freezes.length} 处、≥2s 静音 ${longSilences.length} 处`,
      verdict: waivedOnly ? 'waived' : (hasProblem ? 'fail' : 'pass'),
      location: { blackIntervals: blacks, freezeIntervals: freezes, longSilences },
      repairHint: hasProblem ? '核对黑场/冻帧/长静音时间点；若为高潮前刻意静默，请记录豁免理由' : null
    });
  }

  // QC09: AI 隐式标识元数据（GB 45438-2025 / C2PA 基础层）
  const aiReq = Boolean(spec.aiDisclosure?.requireImplicitMetadata);
  const aiTag = hasAiImplicitTag(probeInfo.tags);
  push({
    ruleId: 'QC09', category: 'compliance', label: `AI 隐式标识元数据（${spec.aiDisclosure?.standard || 'Metadata'}）`,
    severity: aiReq ? 'block' : 'info',
    requirement: aiReq ? 'MP4 元数据需包含 AI 生成合成隐式标识字段（如 aigc_label / comment AIGC 标记）' : '当前模板不强制隐式元数据',
    observed: aiTag.present ? `已写入 ${aiTag.key}=${aiTag.value.slice(0, 80)}` : '未检测到 AI 隐式元数据标记',
    verdict: aiReq ? (aiTag.present ? 'pass' : 'fail') : (aiTag.present ? 'pass' : 'na'),
    location: { fileVersion, digest: digest.slice(0, 12), tagKey: aiTag.key },
    repairHint: aiReq && !aiTag.present ? '使用 compose_episode 启用渠道模板重新封装以自动写入 AI 隐式标识元数据' : null
  });

  return finalizeReceipt({
    spec, videoFile, fileDigest: digest, fileVersion,
    size: probeInfo.size, duration: round(videoDur),
    items, probeInfo, loudness, subtitleReport, created
  });
}

function finalizeReceipt({ spec, videoFile, fileDigest, fileVersion, size, duration, items, probeInfo, loudness, subtitleReport, created }) {
  const summary = { passed: 0, failed: 0, unknown: 0, na: 0, waived: 0, blockingFailed: 0 };
  for (const item of items) {
    if (item.verdict === 'pass') summary.passed++;
    else if (item.verdict === 'fail') {
      summary.failed++;
      if (item.severity === 'block') summary.blockingFailed++;
    } else if (item.verdict === 'unknown') summary.unknown++;
    else if (item.verdict === 'waived') summary.waived++;
    else summary.na++;
  }
  const verdict = summary.blockingFailed > 0 ? 'fail' : (summary.unknown > 0 ? 'unknown' : 'pass');
  return {
    ruleVersion: MASTER_QC_RULE_VERSION,
    profile: {
      id: spec.id,
      version: spec.version,
      label: spec.label,
      market: spec.market,
      source: spec.source,
      effectiveDate: spec.effectiveDate,
      reviewDate: spec.reviewDate,
      safeArea: spec.safeArea
    },
    file: {
      path: videoFile,
      version: fileVersion,
      digest: fileDigest,
      size,
      duration
    },
    verdict,
    summary,
    items,
    loudness,
    subtitleReport,
    probe: probeInfo ? {
      format: probeInfo.format,
      duration: probeInfo.duration,
      bitRate: probeInfo.bitRate,
      video: probeInfo.video,
      audio: probeInfo.audio,
      subtitles: probeInfo.subtitles
    } : null,
    created
  };
}
