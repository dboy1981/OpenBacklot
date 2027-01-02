import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readLock, verifyNanoVendor } from '../distribution/sync-nano.mjs';
import {
  analyzeClipBlackBars,
  analyzeClipIdentity,
  analyzeClipLipSync,
  computeDubFit,
  evaluateLipSyncEnvelopes,
  planDubFitForClip,
  remapTimeRef,
  resolveTimelineAnchors
} from '../packages/media/nano-qc.js';
import { pairedFrames } from '../packages/media/paired-frames.js';
import { repairTakeLocal } from '../packages/media/post-repair.js';
import { run } from '../packages/media/tools.js';

async function makeColorVideo(file, { colorA = '0xd04040', colorB = null, duration = 2, withAudio = false, audioDelaySec = 0, movingBox = false } = {}) {
  const half = (duration / 2).toFixed(3);
  const args = ['-nostdin', '-v', 'error', '-y'];
  if (colorB) {
    args.push(
      '-f', 'lavfi', '-i', `color=c=${colorA}:s=320x180:r=15:d=${half}`,
      '-f', 'lavfi', '-i', `color=c=${colorB}:s=320x180:r=15:d=${half}`
    );
  } else {
    args.push('-f', 'lavfi', '-i', `color=c=${colorA}:s=320x180:r=15:d=${duration}`);
  }
  const filterParts = [];
  if (colorB) {
    filterParts.push('[0:v][1:v]concat=n=2:v=1:a=0[vout]');
  } else if (movingBox) {
    // Active motion during [0.4, 1.4]s in the upper-center ROI
    filterParts.push(
      `[0:v]drawbox=x='110+20*sin(t*25)':y='45+10*cos(t*25)':w=70:h=50:color=white:t=fill:enable='between(t,0.4,1.4)'[vout]`
    );
  } else {
    filterParts.push('[0:v]null[vout]');
  }
  const maps = ['-map', '[vout]'];
  if (withAudio) {
    const aIdx = colorB ? 2 : 1;
    args.push('-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=44100:duration=1.0`);
    const delayMs = Math.max(0, Math.round(audioDelaySec * 1000));
    filterParts.push(`[${aIdx}:a]adelay=${delayMs}:all=1,apad,atrim=0:${duration}[aout]`);
    maps.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2');
  }
  args.push('-filter_complex', filterParts.join(';'), ...maps, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file);
  await run('ffmpeg', args, { step: 'test_fixture' });
}

test('LOCK.json 包含全部 OB 引用的 Nano 模块且 SHA256 全量通过', () => {
  const res = verifyNanoVendor();
  assert.equal(res.ok, true, res.errors.join('\n'));
  const names = readLock().files.map(f => path.basename(f.dest, '.js')).sort();
  assert.deepEqual(names, ['audio-edit', 'backdrop-core', 'black-bars', 'delivery', 'framing', 'identity-core', 'jianying-draft', 'lipsync-core', 'lookdev-diff', 'pptx', 'sentence-edit', 'speed-pad', 'take-seam', 'timeline-anchors']);
});

test('OB nano-qc: 角色一致性 L1 检测能区分稳定镜头与中途变色漂移及前镜衔接突变', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-qc-id-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const stableClip = path.join(dir, 'stable.mp4');
  const driftClip = path.join(dir, 'drift.mp4');
  const prevClip = path.join(dir, 'prev_blue.mp4');
  const refImg = path.join(dir, 'ref_red.png');

  await Promise.all([
    makeColorVideo(stableClip, { colorA: '0xd83030', duration: 1.6 }),
    makeColorVideo(driftClip, { colorA: '0xd83030', colorB: '0x2040d8', duration: 1.6 }),
    makeColorVideo(prevClip, { colorA: '0x2040d8', duration: 1.0 }),
    run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xd83030:s=320x180:d=0.1', '-frames:v', '1', refImg], { step: 'test_ref' })
  ]);

  const stable = await analyzeClipIdentity(stableClip, { refPath: refImg });
  assert.ok(stable.identity);
  assert.ok(stable.identity.intraDrift < 0.05, `expected low intraDrift, got ${stable.identity.intraDrift}`);
  assert.ok(stable.identity.refDrift < 0.05, `expected low refDrift, got ${stable.identity.refDrift}`);
  assert.equal(stable.issues.length, 0);

  const drifted = await analyzeClipIdentity(driftClip, { refPath: refImg, prevFile: prevClip });
  const codes = drifted.issues.map(i => i.code);
  assert.ok(codes.includes('IDENTITY_DRIFT'), `expected IDENTITY_DRIFT, got ${JSON.stringify(drifted)}`);
  assert.ok(codes.includes('SEAM_MISMATCH'), `expected SEAM_MISMATCH, got ${JSON.stringify(drifted)}`);
});

test('OB nano-qc + repairTakeLocal: 口型错拍 L1 检测、dubFit 规划与 audioShift 零重拍微移拉齐', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-qc-lip-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 1) Pure envelope check with OB fixHint
  const motion = [0, 0, 12, 15, 16, 14, 13, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const laggedAudio = [0, 0, 0, 0, 0, 0, 0.3, 0.36, 0.38, 0.34, 0.3, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const envCheck = evaluateLipSyncEnvelopes(laggedAudio, motion, { fixHint: 'localRepair' });
  assert.ok(envCheck.issues.some(i => i.code === 'AV_OFFSET'));
  assert.ok(envCheck.lipSync.suggestedAudioShift < 0);

  // 2) Real FFmpeg clip: speech with still face -> LIP_STATIC
  const staticTalk = path.join(dir, 'static_talk.mp4');
  await makeColorVideo(staticTalk, { colorA: '0x606060', duration: 2.0, withAudio: true, audioDelaySec: 0.2, movingBox: false });
  const staticRes = await analyzeClipLipSync(staticTalk, { hasAudio: true });
  assert.ok(staticRes.issues.some(i => i.code === 'LIP_STATIC'), `expected LIP_STATIC, got ${JSON.stringify(staticRes)}`);

  // 3) Real FFmpeg clip: lagged audio -> repairTakeLocal(audioShift) pulls audio forward & preserves duration
  const laggedClip = path.join(dir, 'lagged.mp4');
  const shiftedClip = path.join(dir, 'shifted.mp4');
  const delayedClip = path.join(dir, 'delayed.mp4');
  await makeColorVideo(laggedClip, { colorA: '0x303030', duration: 2.4, withAudio: true, audioDelaySec: 1.0, movingBox: true });

  const shifted = await repairTakeLocal({
    input: laggedClip,
    output: shiftedClip,
    operations: { audioShift: -0.6 }
  });
  assert.ok(shifted.applied.some(op => op.op === 'audio_shift' && op.audioShift === -0.6));
  assert.ok(Math.abs(shifted.duration - 2.4) < 0.2);

  const beforeLip = await analyzeClipLipSync(laggedClip, { hasAudio: true });
  const afterLip = await analyzeClipLipSync(shiftedClip, { hasAudio: true });
  assert.ok(beforeLip.lipSync?.speechSpan && afterLip.lipSync?.speechSpan);
  assert.ok(afterLip.lipSync.speechSpan[0] < beforeLip.lipSync.speechSpan[0] - 0.3,
    `expected audioShift=-0.6 to pull speech start earlier: before=${beforeLip.lipSync.speechSpan[0]}, after=${afterLip.lipSync.speechSpan[0]}`);

  // 3b) Mouth-first check with explicit frame size: pulsing mouth spot synced with speech passes without LIP_STATIC
  const mouthClip = path.join(dir, 'mouth_synced.mp4');
  await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x505050:s=320x180:r=20:d=2.4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=1.2',
    '-filter_complex',
    `[0:v]drawbox=x=140:y=80:w=36:h=20:color=white:t=fill:enable='between(t,0.4,1.6)*gt(sin(t*31.4),0)'[vout];[1:a]adelay=400:all=1,apad,atrim=0:2.4[aout]`,
    '-map', '[vout]', '-map', '[aout]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
    mouthClip
  ], { step: 'test_mouth_fixture' });
  const mouthRes = await analyzeClipLipSync(mouthClip, { hasAudio: true, size: { width: 320, height: 180 } });
  assert.ok(mouthRes.lipSync && !mouthRes.issues.some(i => i.code === 'LIP_STATIC'), JSON.stringify(mouthRes));

  const delayed = await repairTakeLocal({
    input: shiftedClip,
    output: delayedClip,
    operations: { audioShift: 0.4 }
  });
  assert.ok(delayed.applied.some(op => op.op === 'audio_shift' && op.audioShift === 0.4));

  // 4) Dub-fit planning
  const dubWav = path.join(dir, 'dub.wav');
  await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000:duration=1.1', dubWav], { step: 'test_dub' });
  const fit = await planDubFitForClip({ videoFile: laggedClip, dubFile: dubWav });
  assert.ok(fit.tempo >= 0.88 && fit.tempo <= 1.15);
  assert.equal(fit.overflowSec, 0);

  const pureFit = computeDubFit({ videoDuration: 3, videoSpeechSpan: [0.5, 1.5], dubDuration: 1.3, dubSpeechSpan: [0.05, 1.25] });
  assert.equal(pureFit.offsetSec, 0.5);
  assert.ok(pureFit.tempo > 1.0 && pureFit.tempo <= 1.15);
});

test('OB nano-qc + repairTakeLocal: 隐形黑边（上下/左右）检测与 localRepair.cropBars 满屏修复', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-qc-bars-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const lbClip = path.join(dir, 'letterbox.mp4');
  const lbFixed = path.join(dir, 'letterbox_fixed.mp4');
  const pbClip = path.join(dir, 'pillarbox.mp4');
  const pbFixed = path.join(dir, 'pillarbox_fixed.mp4');
  const cleanClip = path.join(dir, 'clean.mp4');

  await Promise.all([
    run('ffmpeg', [
      '-nostdin', '-v', 'error', '-y', '-f', 'lavfi',
      '-i', 'testsrc2=size=320x180:rate=24:duration=1.2,drawbox=x=0:y=0:w=iw:h=24:color=black:t=fill,drawbox=x=0:y=ih-36:w=iw:h=36:color=black:t=fill',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', lbClip
    ], { step: 'test_lb_fixture' }),
    run('ffmpeg', [
      '-nostdin', '-v', 'error', '-y', '-f', 'lavfi',
      '-i', 'testsrc2=size=320x180:rate=24:duration=1.2,drawbox=x=0:y=0:w=48:h=ih:color=black:t=fill,drawbox=x=iw-48:y=0:w=48:h=ih:color=black:t=fill',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', pbClip
    ], { step: 'test_pb_fixture' }),
    run('ffmpeg', [
      '-nostdin', '-v', 'error', '-y', '-f', 'lavfi',
      '-i', 'testsrc2=size=320x180:rate=24:duration=1.2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', cleanClip
    ], { step: 'test_clean_fixture' })
  ]);

  const lbCheck = await analyzeClipBlackBars(lbClip);
  assert.equal(lbCheck.blackBars?.kind, 'letterbox');
  assert.equal(lbCheck.blackBars.top, 24);
  assert.equal(lbCheck.blackBars.bottom, 36);
  assert.equal(lbCheck.issue?.code, 'BLACK_BARS');
  assert.match(lbCheck.issue.msg, /localRepair\.cropBars/);

  const pbCheck = await analyzeClipBlackBars(pbClip);
  assert.equal(pbCheck.blackBars?.kind, 'pillarbox');

  const cleanCheck = await analyzeClipBlackBars(cleanClip);
  assert.equal(cleanCheck.blackBars, null);

  const repairedLb = await repairTakeLocal({ input: lbClip, output: lbFixed, operations: { cropBars: true } });
  assert.ok(repairedLb.applied.some(op => op.op === 'crop_bars' && op.kind === 'letterbox'));
  const afterLb = await analyzeClipBlackBars(lbFixed);
  assert.equal(afterLb.blackBars, null, JSON.stringify(afterLb));

  const repairedPb = await repairTakeLocal({ input: pbClip, output: pbFixed, operations: { cropBars: true } });
  assert.ok(repairedPb.applied.some(op => op.op === 'crop_bars' && op.kind === 'pillarbox'));
  const afterPb = await analyzeClipBlackBars(pbFixed);
  assert.equal(afterPb.blackBars, null, JSON.stringify(afterPb));
});

test('OB pairedFrames + nano lookdev-diff 与 timeline-anchors 集成：改区/保护区核对与锚点解析', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-pair-anchors-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const before = path.join(dir, 'before.mp4');
  const cleanAfter = path.join(dir, 'after-clean.mp4');
  const leakyAfter = path.join(dir, 'after-leaky.mp4');

  await Promise.all([
    run('ffmpeg', [
      '-nostdin', '-v', 'error', '-y', '-f', 'lavfi',
      '-i', 'color=c=#304050:s=320x180:r=24:d=1.2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', before
    ], { step: 'pair_before' }),
    run('ffmpeg', [
      '-nostdin', '-v', 'error', '-y', '-f', 'lavfi',
      '-i', 'color=c=#304050:s=320x180:r=24:d=1.2,drawbox=x=0:y=0:w=160:h=90:color=#e03030:t=fill',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', cleanAfter
    ], { step: 'pair_clean' }),
    run('ffmpeg', [
      '-nostdin', '-v', 'error', '-y', '-f', 'lavfi',
      '-i', 'color=c=#304050:s=320x180:r=24:d=1.2,drawbox=x=0:y=0:w=160:h=90:color=#e03030:t=fill,drawbox=x=160:y=90:w=160:h=90:color=#30d050:t=fill',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', leakyAfter
    ], { step: 'pair_leaky' })
  ]);

  const clean = await pairedFrames(before, cleanAfter, { times: [0.5], regions: { edit: [0, 0, 160, 90] } });
  assert.equal(clean.rows.length, 1);
  assert.ok(clean.rows[0].diff.edit.changedRatio > 0.85);
  assert.equal(clean.rows[0].diff.protectMode, 'outside_edit');
  assert.ok(clean.rows[0].diff.protect.changedRatio < 0.05);
  assert.deepEqual(clean.rows[0].diff.changedBounds, [0, 0, 0.5, 0.5]);
  assert.equal(clean.warnings, undefined);

  const leaky = await pairedFrames(before, leakyAfter, { times: [0.5], regions: { edit: [0, 0, 160, 90], protect: [160, 90, 160, 90] } });
  assert.equal(leaky.rows[0].diff.protectMode, 'explicit');
  assert.ok(leaky.rows[0].diff.protect.changedRatio > 0.85);
  assert.ok(leaky.warnings?.some(w => w.includes('保护区出现明显变化')));

  // timeline-anchors pure helper synced from ob-nano
  const clips = [
    { id: 'intro', timelineStart: 0, clipDuration: 2 },
    { id: 'hero', timelineStart: 2, clipDuration: 3 }
  ];
  const anchored = resolveTimelineAnchors({
    anchors: { hero_in: { clip: 'hero', edge: 'start', offset: 0.3 } },
    sfx: [{ src: 'hit.wav', at: { anchor: 'hero_in' } }]
  }, clips, 5);
  assert.equal(anchored.anchors.hero_in, 2.3);
  assert.equal(anchored.timeline.sfx[0].at, 2.3);
  assert.deepEqual(remapTimeRef({ clip: 2, edge: 'start' }, [1, 0]), { ref: { clip: 1, edge: 'start' }, dropped: false });
});
