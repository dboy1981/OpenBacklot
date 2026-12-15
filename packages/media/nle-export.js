// Export an episode timeline to standard NLE project formats:
// FCPXML 1.10 (Final Cut Pro / DaVinci Resolve), OpenTimelineIO (.otio), and Jianying Draft (.zip).
// Full Cut Plan sync: source in-point trims, playback speed, J/L-Cut audio offsets, scene transitions, SFX/BGM tracks, and aligned subtitles.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { buildZip } from './zip.js';

const escapeXml = s => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;');

const safeFilename = s => String(s || 'openbacklot').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');

// Express seconds in exact integer ticks over fps (24fps -> N/24s, or 2400/2400s).
function toFcpTime(seconds, fps = 24) {
  const frames = Math.max(0, Math.round((Number(seconds) || 0) * fps));
  return `${frames}/${fps}s`;
}

function toMicroseconds(seconds) {
  return Math.max(0, Math.round((Number(seconds) || 0) * 1_000_000));
}

/**
 * Build FCPXML 1.10 compatible with Final Cut Pro and DaVinci Resolve.
 */
export function buildFcpxml({ projectTitle, episode, format, items, sfxTracks = [], bgmTracks = [], cutPlan = null }) {
  const fps = Number(format?.fps) || 24;
  const width = Number(format?.width) || 720;
  const height = Number(format?.height) || 1280;
  const fmtId = 'r1';
  const assets = [];
  const assetByPath = new Map();
  let nextRid = 2;
  let dissolveEffectId = null;

  const ensureDissolveEffect = () => {
    if (!dissolveEffectId) {
      dissolveEffectId = `r${nextRid++}`;
      assets.push(`    <effect id="${dissolveEffectId}" name="Cross Dissolve" uid="FxPlug:4731E73A-8DAC-4113-9A30-AE85B1761265"/>`);
    }
    return dissolveEffectId;
  };

  const ensureAsset = (filePath, { name, duration, hasVideo, hasAudio }) => {
    if (!filePath) return null;
    if (assetByPath.has(filePath)) return assetByPath.get(filePath);
    const rid = `r${nextRid++}`;
    const srcUrl = pathToFileURL(path.resolve(filePath)).href;
    const durStr = toFcpTime(Math.max(duration || 1, 0.1), fps);
    assets.push(
      `    <asset id="${rid}" name="${escapeXml(name || path.basename(filePath))}" start="0s" duration="${durStr}" hasVideo="${hasVideo ? 1 : 0}" hasAudio="${hasAudio ? 1 : 0}"${hasVideo ? ` format="${fmtId}"` : ''}>\n` +
      `      <media-rep kind="original-media" src="${escapeXml(srcUrl)}"/>\n` +
      `    </asset>`
    );
    assetByPath.set(filePath, rid);
    return rid;
  };

  let offsetSec = 0;
  const spineClips = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const dur = Math.max(0.1, Number(item.duration) || 3);
    const srcStart = Math.max(0, Number(item.sourceStart ?? item.start) || 0);
    const tr = i > 0 ? item.transitionIn : null;
    if (tr && tr.type && tr.type !== 'none' && Number(tr.duration) > 0) {
      const trDur = Math.min(Number(tr.duration) || 0.35, dur * 0.4);
      const effId = ensureDissolveEffect();
      spineClips.push(
        `          <transition name="${escapeXml(tr.type)}" offset="${toFcpTime(Math.max(0, offsetSec - trDur / 2), fps)}" duration="${toFcpTime(trDur, fps)}">\n` +
        `            <filter-video ref="${effId}" name="${escapeXml(tr.type)}"/>\n` +
        `          </transition>`
      );
    }

    const durStr = toFcpTime(dur, fps);
    const offsetStr = toFcpTime(offsetSec, fps);
    const startStr = toFcpTime(srcStart, fps);
    const clipName = `第${item.seq}镜`;

    const children = [];
    if (item.voiceFile) {
      const vDur = Math.max(0.1, Number(item.voiceDuration) || dur);
      const vRid = ensureAsset(item.voiceFile, {
        name: `${clipName}-配音`,
        duration: vDur,
        hasVideo: false,
        hasAudio: true
      });
      const jLead = Math.max(0, Number(item.audioLead ?? item.jCut) || 0);
      const vOff = Math.max(0, (Number(item.voiceOffset) || 0) - jLead);
      const vClipDur = Math.min(vDur, Math.max(0.1, dur + jLead - vOff));
      children.push(
        `            <asset-clip ref="${vRid}" lane="-1" offset="${toFcpTime(srcStart + vOff, fps)}" name="${escapeXml(clipName + '-配音')}" duration="${toFcpTime(vClipDur, fps)}" start="0s" role="dialogue"/>`
      );
    }

    if (item.line) {
      children.push(
        `            <marker start="${startStr}" duration="${toFcpTime(Math.min(1, dur), fps)}" value="${escapeXml(item.line)}"/>`
      );
    }
    if (item.note) {
      children.push(
        `            <note>${escapeXml(item.note)}</note>`
      );
    }

    const speed = Number(item.speed) || 1;
    if (Math.abs(speed - 1) > 0.005) {
      children.push(
        `            <timeMap>\n` +
        `              <timept time="0s" value="${startStr}" interp="smooth2"/>\n` +
        `              <timept time="${durStr}" value="${toFcpTime(srcStart + dur * speed, fps)}" interp="smooth2"/>\n` +
        `            </timeMap>`
      );
    }

    if (item.sourceFile && (item.sourceKind === 'video' || item.sourceKind === 'image')) {
      const rid = ensureAsset(item.sourceFile, {
        name: clipName,
        duration: item.sourceKind === 'image' ? dur : Math.max(srcStart + dur, Number(item.sourceDuration) || (srcStart + dur)),
        hasVideo: true,
        hasAudio: Boolean(item.hasAudio)
      });
      if (children.length) {
        spineClips.push(
          `          <asset-clip ref="${rid}" offset="${offsetStr}" name="${escapeXml(clipName)}" duration="${durStr}" start="${startStr}">\n` +
          `${children.join('\n')}\n` +
          `          </asset-clip>`
        );
      } else {
        spineClips.push(
          `          <asset-clip ref="${rid}" offset="${offsetStr}" name="${escapeXml(clipName)}" duration="${durStr}" start="${startStr}"/>`
        );
      }
    } else if (children.length) {
      spineClips.push(
        `          <gap name="${escapeXml(clipName + '-占位')}" offset="${offsetStr}" duration="${durStr}" start="0s">\n` +
        `${children.join('\n')}\n` +
        `          </gap>`
      );
    } else {
      spineClips.push(
        `          <gap name="${escapeXml(clipName + '-占位')}" offset="${offsetStr}" duration="${durStr}" start="0s"/>`
      );
    }
    offsetSec += dur;
  }

  // Attach global SFX & BGM tracks as connected audio clips on the first spine element via a secondary gap lane if present
  const extraAudioLines = [];
  for (const sfx of sfxTracks || []) {
    if (!sfx?.file) continue;
    const sDur = Math.max(0.2, Number(sfx.duration) || 1.5);
    const sRid = ensureAsset(sfx.file, { name: sfx.label || path.basename(sfx.file), duration: sDur, hasVideo: false, hasAudio: true });
    extraAudioLines.push(
      `            <asset-clip ref="${sRid}" lane="-2" offset="${toFcpTime(sfx.at || 0, fps)}" name="${escapeXml(sfx.label || path.basename(sfx.file))}" duration="${toFcpTime(sDur, fps)}" start="0s" role="effects"/>`
    );
  }
  for (const bgm of bgmTracks || []) {
    if (!bgm?.file) continue;
    const bStart = Math.max(0, Number(bgm.start) || 0);
    const bEnd = Math.max(bStart + 0.5, Number(bgm.end) || offsetSec);
    const bDur = bEnd - bStart;
    const bRid = ensureAsset(bgm.file, { name: bgm.name || path.basename(bgm.file), duration: bDur, hasVideo: false, hasAudio: true });
    extraAudioLines.push(
      `            <asset-clip ref="${bRid}" lane="-3" offset="${toFcpTime(bStart, fps)}" name="${escapeXml(bgm.name || path.basename(bgm.file))}" duration="${toFcpTime(bDur, fps)}" start="0s" role="music"/>`
    );
  }
  if (extraAudioLines.length) {
    spineClips.unshift(
      `          <gap name="OpenBacklot-Audio-Bed" offset="0s" duration="0s" start="0s">\n${extraAudioLines.join('\n')}\n          </gap>`
    );
  }

  const totalDur = toFcpTime(offsetSec, fps);
  const seqName = `${projectTitle || 'OpenBacklot'}-E${String(episode).padStart(3, '0')}`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE fcpxml>',
    '<fcpxml version="1.10">',
    '  <resources>',
    `    <format id="${fmtId}" name="FFVideoFormat${width}x${height}p${fps}" frameDuration="1/${fps}s" width="${width}" height="${height}" colorSpace="1-1-1 (Rec. 709)"/>`,
    ...assets,
    '  </resources>',
    '  <library>',
    `    <event name="${escapeXml(projectTitle || 'OpenBacklot')}">`,
    `      <project name="${escapeXml(seqName)}">`,
    `        <sequence format="${fmtId}" duration="${totalDur}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">`,
    '          <spine>',
    ...spineClips,
    '          </spine>',
    '        </sequence>',
    '      </project>',
    '    </event>',
    '  </library>',
    ...(cutPlan ? [`  <!-- OpenBacklot CutPlan v${cutPlan.version || 1}: ${escapeXml(JSON.stringify(cutPlan.summary || {}))} -->`] : []),
    '</fcpxml>',
    ''
  ].join('\n');
}

/**
 * Build OpenTimelineIO (OTIO) Timeline.1 JSON.
 */
export function buildOtio({ projectTitle, episode, format, items, sfxTracks = [], bgmTracks = [], cutPlan = null }) {
  const fps = Number(format?.fps) || 24;
  const rt = (valueSec, rate = fps) => ({
    OTIO_SCHEMA: 'RationalTime.1',
    rate,
    value: Math.round((Number(valueSec) || 0) * rate)
  });
  const tr = (startSec, durSec, rate = fps) => ({
    OTIO_SCHEMA: 'TimeRange.1',
    start_time: rt(startSec, rate),
    duration: rt(durSec, rate)
  });

  const videoChildren = [];
  const audioChildren = [];
  const sfxChildren = [];
  const bgmChildren = [];
  const subtitleCues = [];
  let cursor = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const dur = Math.max(0.1, Number(item.duration) || 3);
    const srcStart = Math.max(0, Number(item.sourceStart ?? item.start) || 0);
    const clipName = `第 ${item.seq} 镜`;
    const speed = Number(item.speed) || 1;
    const trans = i > 0 ? item.transitionIn : null;

    if (trans && trans.type && trans.type !== 'none' && Number(trans.duration) > 0) {
      const half = Math.min(Number(trans.duration) / 2, dur * 0.25);
      videoChildren.push({
        OTIO_SCHEMA: 'Transition.1',
        name: trans.type,
        transition_type: trans.type === 'dissolve' ? 'SMPTE_Dissolve' : trans.type,
        in_offset: rt(half),
        out_offset: rt(half)
      });
    }

    const meta = {
      openbacklot: {
        seq: item.seq,
        shotId: item.id,
        line: item.line ?? '',
        ...(item.audioLead ? { jCut: item.audioLead } : {}),
        ...(item.audioTail ? { lCut: item.audioTail } : {}),
        ...(Math.abs(speed - 1) > 0.005 ? { speed } : {}),
        ...(item.note ? { note: item.note } : {})
      }
    };

    const effects = Math.abs(speed - 1) > 0.005
      ? [{ OTIO_SCHEMA: 'LinearTimeWarp.1', name: 'speed', effect_name: 'LinearTimeWarp', time_scalar: speed }]
      : [];

    if (item.sourceFile && (item.sourceKind === 'video' || item.sourceKind === 'image')) {
      videoChildren.push({
        OTIO_SCHEMA: 'Clip.2',
        name: clipName,
        source_range: tr(srcStart, dur),
        media_reference: {
          OTIO_SCHEMA: 'ExternalReference.1',
          name: path.basename(item.sourceFile),
          target_url: pathToFileURL(path.resolve(item.sourceFile)).href,
          available_range: tr(0, Math.max(srcStart + dur, Number(item.sourceDuration) || (srcStart + dur)))
        },
        ...(effects.length ? { effects } : {}),
        metadata: meta
      });
    } else {
      videoChildren.push({
        OTIO_SCHEMA: 'Gap.1',
        name: `${clipName}（占位）`,
        source_range: tr(0, dur),
        metadata: meta
      });
    }

    if (item.voiceFile) {
      const vOff = Math.max(0, Number(item.voiceOffset) || 0);
      const vDur = Math.min(Math.max(0.1, Number(item.voiceDuration) || dur), Math.max(0.1, dur - vOff));
      if (vOff > 0) {
        audioChildren.push({ OTIO_SCHEMA: 'Gap.1', name: `${clipName}-偏移`, source_range: tr(0, vOff) });
      }
      audioChildren.push({
        OTIO_SCHEMA: 'Clip.2',
        name: `${clipName}-配音`,
        source_range: tr(0, vDur),
        media_reference: {
          OTIO_SCHEMA: 'ExternalReference.1',
          name: path.basename(item.voiceFile),
          target_url: pathToFileURL(path.resolve(item.voiceFile)).href,
          available_range: tr(0, Math.max(vDur, Number(item.voiceDuration) || vDur))
        }
      });
      const tail = Math.max(0, dur - vOff - vDur);
      if (tail > 0.04) {
        audioChildren.push({ OTIO_SCHEMA: 'Gap.1', name: `${clipName}-尾余`, source_range: tr(0, tail) });
      }
    } else {
      audioChildren.push({ OTIO_SCHEMA: 'Gap.1', name: `${clipName}-无外挂配音`, source_range: tr(0, dur) });
    }

    if (Array.isArray(item.alignedCues) && item.alignedCues.length) {
      for (const c of item.alignedCues) {
        subtitleCues.push({ seq: item.seq, start: Number((cursor + c.start).toFixed(3)), end: Number((cursor + c.end).toFixed(3)), text: c.text });
      }
    } else if (item.line) {
      subtitleCues.push({ seq: item.seq, start: Number(cursor.toFixed(3)), end: Number((cursor + dur).toFixed(3)), text: item.line });
    }
    cursor += dur;
  }

  // SFX track
  let sfxCursor = 0;
  for (const sfx of [...(sfxTracks || [])].sort((a, b) => (a.at || 0) - (b.at || 0))) {
    if (!sfx?.file) continue;
    const at = Math.max(sfxCursor, Number(sfx.at) || 0);
    if (at - sfxCursor > 0.02) sfxChildren.push({ OTIO_SCHEMA: 'Gap.1', name: 'gap', source_range: tr(0, at - sfxCursor) });
    const sDur = Math.max(0.2, Number(sfx.duration) || 1.2);
    sfxChildren.push({
      OTIO_SCHEMA: 'Clip.2',
      name: sfx.label || path.basename(sfx.file),
      source_range: tr(0, sDur),
      media_reference: {
        OTIO_SCHEMA: 'ExternalReference.1',
        name: path.basename(sfx.file),
        target_url: pathToFileURL(path.resolve(sfx.file)).href,
        available_range: tr(0, sDur)
      }
    });
    sfxCursor = at + sDur;
  }

  // BGM track
  let bgmCursor = 0;
  for (const bgm of [...(bgmTracks || [])].sort((a, b) => (a.start || 0) - (b.start || 0))) {
    if (!bgm?.file) continue;
    const start = Math.max(bgmCursor, Number(bgm.start) || 0);
    if (start - bgmCursor > 0.02) bgmChildren.push({ OTIO_SCHEMA: 'Gap.1', name: 'gap', source_range: tr(0, start - bgmCursor) });
    const bDur = Math.max(0.5, (Number(bgm.end) || cursor) - start);
    bgmChildren.push({
      OTIO_SCHEMA: 'Clip.2',
      name: bgm.name || path.basename(bgm.file),
      source_range: tr(0, bDur),
      media_reference: {
        OTIO_SCHEMA: 'ExternalReference.1',
        name: path.basename(bgm.file),
        target_url: pathToFileURL(path.resolve(bgm.file)).href,
        available_range: tr(0, bDur)
      }
    });
    bgmCursor = start + bDur;
  }

  const tracks = [
    { OTIO_SCHEMA: 'Track.1', name: 'V1', kind: 'Video', children: videoChildren },
    { OTIO_SCHEMA: 'Track.1', name: 'A1-Voice', kind: 'Audio', children: audioChildren },
    ...(sfxChildren.length ? [{ OTIO_SCHEMA: 'Track.1', name: 'A2-SFX', kind: 'Audio', children: sfxChildren }] : []),
    ...(bgmChildren.length ? [{ OTIO_SCHEMA: 'Track.1', name: 'A3-BGM', kind: 'Audio', children: bgmChildren }] : [])
  ];

  return JSON.stringify({
    OTIO_SCHEMA: 'Timeline.1',
    name: `${projectTitle || 'OpenBacklot'}-E${String(episode).padStart(3, '0')}`,
    global_start_time: rt(0),
    tracks: { OTIO_SCHEMA: 'Stack.1', name: 'tracks', children: tracks },
    metadata: {
      openbacklot: {
        generator: 'OpenBacklot',
        episode,
        width: Number(format?.width) || 720,
        height: Number(format?.height) || 1280,
        fps,
        subtitles: subtitleCues,
        ...(cutPlan ? { cutPlan } : {})
      }
    }
  }, null, 2) + '\n';
}

/**
 * Build Jianying Pro / CapCut draft directory packed into a ZIP buffer.
 */
export function buildJianyingDraftZip({ projectTitle, episode, format, items, srtText = '', sfxTracks = [], bgmTracks = [], cutPlan = null }) {
  const width = Number(format?.width) || 720;
  const height = Number(format?.height) || 1280;
  const fps = Number(format?.fps) || 24;
  const draftId = randomUUID().toUpperCase();
  const materialsVideos = [];
  const materialsAudios = [];
  const materialsTexts = [];
  const materialsTransitions = [];
  const videoSegments = [];
  const audioSegments = [];
  const sfxSegments = [];
  const bgmSegments = [];
  const textSegments = [];

  let cursorUs = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const dur = Math.max(0.1, Number(item.duration) || 3);
    const durUs = toMicroseconds(dur);
    const srcStartUs = toMicroseconds(Math.max(0, Number(item.sourceStart ?? item.start) || 0));
    const speed = Number(item.speed) || 1;
    const srcDurUs = Math.max(100_000, Math.round(durUs * speed));

    const extraRefs = [];
    if (i > 0 && item.transitionIn && item.transitionIn.type && item.transitionIn.type !== 'none') {
      const trId = randomUUID().toUpperCase();
      materialsTransitions.push({
        id: trId,
        type: 'transition',
        name: item.transitionIn.type,
        duration: toMicroseconds(Number(item.transitionIn.duration) || 0.35)
      });
      extraRefs.push(trId);
    }

    if (item.sourceFile && (item.sourceKind === 'video' || item.sourceKind === 'image')) {
      const matId = randomUUID().toUpperCase();
      materialsVideos.push({
        id: matId,
        type: item.sourceKind === 'image' ? 'photo' : 'video',
        path: path.resolve(item.sourceFile),
        material_name: path.basename(item.sourceFile),
        width,
        height,
        duration: Math.max(srcStartUs + srcDurUs, toMicroseconds(Number(item.sourceDuration) || dur))
      });
      videoSegments.push({
        id: randomUUID().toUpperCase(),
        material_id: matId,
        source_timerange: { start: srcStartUs, duration: srcDurUs },
        target_timerange: { start: cursorUs, duration: durUs },
        speed,
        ...(extraRefs.length ? { extra_material_refs: extraRefs } : {}),
        volume: item.voiceFile ? 0.22 : 1.0
      });
    }

    if (item.voiceFile) {
      const aMatId = randomUUID().toUpperCase();
      const jLeadUs = toMicroseconds(Math.max(0, Number(item.audioLead ?? item.jCut) || 0));
      const vOffUs = toMicroseconds(Math.max(0, Number(item.voiceOffset) || 0));
      const vDurUs = Math.min(toMicroseconds(Math.max(0.1, Number(item.voiceDuration) || 3)), Math.max(100_000, durUs + jLeadUs - vOffUs));
      materialsAudios.push({
        id: aMatId,
        type: 'extract_music',
        path: path.resolve(item.voiceFile),
        name: `第${item.seq}镜配音`,
        duration: vDurUs
      });
      audioSegments.push({
        id: randomUUID().toUpperCase(),
        material_id: aMatId,
        source_timerange: { start: 0, duration: vDurUs },
        target_timerange: { start: Math.max(0, cursorUs + vOffUs - jLeadUs), duration: vDurUs },
        volume: 1.0
      });
    }

    if (Array.isArray(item.alignedCues) && item.alignedCues.length) {
      for (const cue of item.alignedCues) {
        const tMatId = randomUUID().toUpperCase();
        materialsTexts.push({ id: tMatId, type: 'subtitle', content: cue.text });
        textSegments.push({
          id: randomUUID().toUpperCase(),
          material_id: tMatId,
          target_timerange: {
            start: cursorUs + toMicroseconds(cue.start),
            duration: Math.max(100_000, toMicroseconds(cue.end - cue.start))
          }
        });
      }
    } else if (item.line) {
      const tMatId = randomUUID().toUpperCase();
      materialsTexts.push({ id: tMatId, type: 'subtitle', content: item.line });
      textSegments.push({
        id: randomUUID().toUpperCase(),
        material_id: tMatId,
        target_timerange: { start: cursorUs, duration: durUs }
      });
    }
    cursorUs += durUs;
  }

  for (const sfx of sfxTracks || []) {
    if (!sfx?.file) continue;
    const sMatId = randomUUID().toUpperCase();
    const sDurUs = toMicroseconds(Math.max(0.2, Number(sfx.duration) || 1.5));
    materialsAudios.push({ id: sMatId, type: 'sound', path: path.resolve(sfx.file), name: sfx.label || path.basename(sfx.file), duration: sDurUs });
    sfxSegments.push({
      id: randomUUID().toUpperCase(),
      material_id: sMatId,
      source_timerange: { start: 0, duration: sDurUs },
      target_timerange: { start: toMicroseconds(Math.max(0, Number(sfx.at) || 0)), duration: sDurUs },
      volume: Number(sfx.volume) || 0.65
    });
  }

  for (const bgm of bgmTracks || []) {
    if (!bgm?.file) continue;
    const bMatId = randomUUID().toUpperCase();
    const startUs = toMicroseconds(Math.max(0, Number(bgm.start) || 0));
    const endUs = bgm.end != null ? toMicroseconds(Number(bgm.end)) : cursorUs;
    const bDurUs = Math.max(100_000, endUs - startUs);
    materialsAudios.push({ id: bMatId, type: 'music', path: path.resolve(bgm.file), name: bgm.name || path.basename(bgm.file), duration: bDurUs });
    bgmSegments.push({
      id: randomUUID().toUpperCase(),
      material_id: bMatId,
      source_timerange: { start: 0, duration: bDurUs },
      target_timerange: { start: startUs, duration: bDurUs },
      volume: Number(bgm.volume) || 0.16
    });
  }

  const draftContent = {
    id: draftId,
    version: 360000,
    fps,
    duration: cursorUs,
    canvas_config: { width, height, ratio: width === height ? '1:1' : width * 9 > height * 18 ? '21:9' : width > height ? '16:9' : '9:16' },
    materials: {
      videos: materialsVideos,
      audios: materialsAudios,
      texts: materialsTexts,
      ...(materialsTransitions.length ? { transitions: materialsTransitions } : {})
    },
    tracks: [
      { id: randomUUID().toUpperCase(), type: 'video', segments: videoSegments },
      ...(audioSegments.length ? [{ id: randomUUID().toUpperCase(), type: 'audio', segments: audioSegments }] : []),
      ...(sfxSegments.length ? [{ id: randomUUID().toUpperCase(), type: 'audio', segments: sfxSegments }] : []),
      ...(bgmSegments.length ? [{ id: randomUUID().toUpperCase(), type: 'audio', segments: bgmSegments }] : []),
      ...(textSegments.length ? [{ id: randomUUID().toUpperCase(), type: 'text', segments: textSegments }] : [])
    ]
  };

  const nowUs = Date.now() * 1000;
  const draftMeta = {
    draft_id: draftId,
    draft_name: `${projectTitle || 'OpenBacklot'}-E${String(episode).padStart(3, '0')}`,
    tm_draft_create: nowUs,
    tm_draft_modified: nowUs,
    tm_duration: cursorUs
  };

  const entries = [
    { name: 'draft_content.json', data: JSON.stringify(draftContent, null, 2) },
    { name: 'draft_meta_info.json', data: JSON.stringify(draftMeta, null, 2) },
    {
      name: 'README.txt',
      data: `OpenBacklot 剪映草稿工程（第 ${episode} 集）\n已同步剪辑方案（入出点裁切、倍速、J/L-Cut、转场、拟音/配乐轨与对齐字幕）。\n将解压后的整个文件夹复制到剪映草稿目录（JianyingPro Drafts）即可打开继续精剪。\n`
    }
  ];
  if (srtText && srtText.trim()) entries.push({ name: 'subtitles.srt', data: srtText });
  if (cutPlan) entries.push({ name: 'cut_plan.json', data: JSON.stringify(cutPlan, null, 2) });
  return buildZip(entries);
}

export function exportNlePackage({ projectTitle, episode, mode = 'final', formatName = 'fcpxml', format, items, srtText = '', sfxTracks = [], bgmTracks = [], cutPlan = null }) {
  const base = `${safeFilename(projectTitle)}-E${String(episode).padStart(3, '0')}-${mode}`;
  if (formatName === 'fcpxml') {
    const xml = buildFcpxml({ projectTitle, episode, format, items, sfxTracks, bgmTracks, cutPlan });
    return {
      format: 'fcpxml',
      ext: 'fcpxml',
      filename: `${base}.fcpxml`,
      mime: 'application/xml; charset=utf-8',
      bytes: Buffer.from(xml, 'utf8'),
      shotCount: items.length
    };
  }
  if (formatName === 'otio') {
    const otio = buildOtio({ projectTitle, episode, format, items, sfxTracks, bgmTracks, cutPlan });
    return {
      format: 'otio',
      ext: 'otio',
      filename: `${base}.otio`,
      mime: 'application/json; charset=utf-8',
      bytes: Buffer.from(otio, 'utf8'),
      shotCount: items.length
    };
  }
  if (formatName === 'jianying') {
    const zipBytes = buildJianyingDraftZip({ projectTitle, episode, format, items, srtText, sfxTracks, bgmTracks, cutPlan });
    return {
      format: 'jianying',
      ext: 'zip',
      filename: `${base}-jianying-draft.zip`,
      mime: 'application/zip',
      bytes: zipBytes,
      shotCount: items.length
    };
  }
  throw new Error('不支持的非编工程格式：' + formatName);
}

function resolveOtioUrl(targetUrl, baseDir = null) {
  const raw = String(targetUrl || '').trim();
  if (!raw) return null;
  if (raw.startsWith('file://')) {
    try { return fileURLToPath(raw); } catch { return decodeURIComponent(raw.replace(/^file:\/\//, '')); }
  }
  if (path.isAbsolute(raw)) return raw;
  return baseDir ? path.resolve(baseDir, raw) : path.resolve(raw);
}

/**
 * 校验导出的 OpenTimelineIO (.otio) 外部素材引用、时间基与时长一致性（移交外部剪辑端前的回读核验）。
 */
export function verifyOtioRelink(otioInput, { baseDir = null } = {}) {
  let doc = otioInput;
  if (typeof otioInput === 'string') {
    const trimmed = otioInput.trim();
    if (trimmed.startsWith('{')) {
      doc = JSON.parse(trimmed);
    } else if (fs.existsSync(otioInput)) {
      doc = JSON.parse(fs.readFileSync(otioInput, 'utf8'));
      baseDir = baseDir ?? path.dirname(otioInput);
    } else {
      throw new Error('无法解析 OTIO 文件或 JSON 字符串');
    }
  }
  const tracks = Array.isArray(doc?.tracks?.children) ? doc.tracks.children : [];
  let clipCount = 0;
  let linkedCount = 0;
  const missingFiles = [];
  const invalidClips = [];

  for (const track of tracks) {
    const trackName = track?.name || track?.kind || 'Track';
    for (const item of track?.children ?? []) {
      if (item?.OTIO_SCHEMA !== 'Clip.2' && item?.OTIO_SCHEMA !== 'Clip.1') continue;
      clipCount++;
      const dur = item?.source_range?.duration;
      if (!dur || !(Number(dur.value) > 0) || !(Number(dur.rate) > 0)) {
        invalidClips.push({ track: trackName, clip: item.name || null, reason: '缺少有效正向 source_range 时长或帧率' });
      }
      const ref = item?.media_reference;
      if (!ref || ref.OTIO_SCHEMA?.startsWith('MissingReference')) {
        missingFiles.push({ track: trackName, clip: item.name || null, targetUrl: null, resolvedPath: null, reason: 'MissingReference' });
        continue;
      }
      if (ref.OTIO_SCHEMA?.startsWith('ExternalReference')) {
        const resolved = resolveOtioUrl(ref.target_url, baseDir);
        if (!resolved || !fs.existsSync(resolved)) {
          missingFiles.push({ track: trackName, clip: item.name || null, targetUrl: ref.target_url ?? null, resolvedPath: resolved, reason: '素材文件不存在' });
        } else {
          linkedCount++;
        }
      }
    }
  }

  const ok = missingFiles.length === 0 && invalidClips.length === 0 && clipCount > 0;
  return {
    ok,
    timelineName: doc?.name ?? null,
    trackCount: tracks.length,
    clipCount,
    linkedCount,
    missingFiles,
    invalidClips,
    summary: ok
      ? `OTIO 回读通过：${tracks.length} 条轨道、${clipCount} 个片段外部素材全部可链接`
      : `OTIO 回读异常：缺素材 ${missingFiles.length} 处、时间码异常 ${invalidClips.length} 处`
  };
}
