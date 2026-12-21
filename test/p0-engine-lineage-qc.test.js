import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createProject, openProject } from '../packages/project/index.js';
import { listDeliveryProfiles, resolveDeliveryProfile, iso639_2 } from '../packages/production/delivery-profiles.js';
import { validate } from '../packages/production/schemas.js';
import { composeEpisodeMaster } from '../packages/media/compose.js';
import { measureLoudness, probe, run as runTool } from '../packages/media/tools.js';
import { verifyMaster, inspectSrtTimings } from '../packages/media/master-qc.js';
import { createUseCases } from '../apps/service/usecases.js';
import { openWorkspace } from '../apps/service/workspace.js';

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function makeClip(file, { width = 720, height = 1280, duration = 2.5, audio = true, volumeDb = -18, freq = 440 } = {}) {
  const args = [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `testsrc2=size=${width}x${height}:rate=24:duration=${duration}`,
    ...(audio ? ['-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=44100:duration=${duration}`] : []),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    ...(audio ? ['-af', `volume=${volumeDb}dB`, '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '44100'] : ['-an']),
    '-shortest', file
  ];
  await runTool('ffmpeg', args, { step: 'test_fixture' });
}

test('P0-2：Two-Pass Linear Loudnorm、动态软字幕语种、GB 45438 隐式元数据与静音安全兜底（实机 FFmpeg）', async t => {
  const dir = tmpDir('ob-p0-compose-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const seg = path.join(dir, 'seg.mp4');
  const srt = path.join(dir, 'en.srt');
  const out = path.join(dir, 'master.mp4');
  await makeClip(seg, { width: 720, height: 1280, duration: 3.0, audio: true, volumeDb: -24 });
  fs.writeFileSync(srt, '1\n00:00:00,200 --> 00:00:02,400\nThe ticket date is yesterday.\n', 'utf8');

  const profile = resolveDeliveryProfile('cn-microdrama-vertical');
  const stats = await composeEpisodeMaster({
    segments: [seg],
    durations: [3.0],
    shots: [{ seq: 1, id: 's001', line: 'The ticket date is yesterday.' }],
    output: out,
    srt,
    locale: 'en-US',
    loudnorm: true,
    loudnormTargetI: profile.audio.targetLufs,
    loudnormTargetTp: profile.audio.maxTruePeak,
    loudnormLra: profile.audio.lra,
    aiDisclosure: { standard: 'GB 45438-2025', models: ['seedance-2.5'] }
  });

  assert.equal(stats.loudnormApplied, true);
  assert.equal(stats.loudnormMode, 'two_pass_linear');
  assert.equal(stats.subtitleLanguage, 'eng');
  assert.equal(stats.aiMetadataApplied, true);

  const info = await probe(out);
  assert.equal(info.subtitles[0]?.language, 'eng', '软字幕流语种应为 eng 而非硬编码 chi');
  assert.ok(info.tags?.aigc_label || /AIGC:GB45438/i.test(info.tags?.comment || ''), 'MP4 应写入 AI 隐式元数据');

  const loud = await measureLoudness(out);
  assert.equal(loud.silent, false);
  assert.ok(Math.abs(loud.integratedLufs - (-14)) <= 1.5, `实测响度应贴近 -14 LUFS，实际 ${loud.integratedLufs}`);
  assert.ok(loud.truePeakDbtp <= -0.9, `实测 True Peak 应 ≤ -1.0 dBTP，实际 ${loud.truePeakDbtp}`);

  // 纯静音素材走 loudnorm 安全跳过不崩溃
  const silentSeg = path.join(dir, 'silent.mp4');
  const silentOut = path.join(dir, 'silent_out.mp4');
  await runTool('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=360x640:r=24:d=1.5',
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=1.5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k', '-shortest', silentSeg
  ], { step: 'test_silent' });
  const silentStats = await composeEpisodeMaster({
    segments: [silentSeg],
    durations: [1.5],
    shots: [{ seq: 1, id: 's001', silent: true }],
    output: silentOut,
    loudnorm: true,
    loudnormTargetI: -14
  });
  assert.equal(silentStats.loudnormApplied, false);
  assert.ok(fs.existsSync(silentOut));
});

test('P0-4：Schema v20 持久化、verifyDelivery 服务闭环与回执缓存复用', async t => {
  const dir = tmpDir('ob-p0-svc-');
  const wsDir = path.join(dir, 'ws');
  const projDir = path.join(dir, 'proj');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  createProject(projDir, '末班车P0测试');
  const proj = openProject(projDir);
  t.after(() => proj.close());

  // 通过 useCases 走完整 compose_episode(action='verify') 与 getDelivery 回执闭环
  const workspace = openWorkspace(wsDir);
  workspace.rememberProject(proj.manifest, projDir);
  const uc = createUseCases(workspace);
  t.after(() => uc.close());

  // 写入一版真实竖屏合规范例作为第 1 集 final 成片
  const sampleMp4 = path.join(dir, 'final.mp4');
  const rawClip = path.join(dir, 'raw.mp4');
  const sampleSrt = path.join(dir, 'final.srt');
  await makeClip(rawClip, { width: 720, height: 1280, duration: 2.5, audio: true, volumeDb: -20 });
  fs.writeFileSync(sampleSrt, '1\n00:00:00,200 --> 00:00:02,100\n测试字幕\n', 'utf8');
  await composeEpisodeMaster({
    segments: [rawClip],
    durations: [2.5],
    shots: [{ seq: 1, id: 's001', line: '测试字幕' }],
    output: sampleMp4,
    srt: sampleSrt,
    loudnorm: true,
    loudnormTargetI: -14,
    loudnormTargetTp: -1.0,
    aiDisclosure: { standard: 'GB 45438-2025' }
  });

  const added = proj.media.addMedia('episode/E001/final', fs.readFileSync(sampleMp4), {
    kind: 'video', ext: 'mp4', mime: 'video/mp4', source: 'render', actor: 'user:test',
    inputs: { subtitles: true, channelProfile: 'cn-microdrama-vertical', duration: 2.5 },
    sidecar: { ext: 'srt', bytes: fs.readFileSync(sampleSrt) }
  });

  const pid = proj.manifest.projectId;
  const v1 = await uc.composeEpisode({ action: 'verify', projectId: pid, episode: 1, mode: 'final', channelProfile: 'cn-microdrama-vertical' }, { kind: 'user', actor: 'user:test', canApprove: true });
  assert.equal(v1.cached, false);
  assert.equal(v1.mediaId, added.id);
  assert.equal(v1.mobilePreview.tileWidth, 360);
  assert.equal(v1.mobilePreview.safeArea.bottom, .30);
  assert.ok(fs.existsSync(v1.mobilePreview.path));
  await assert.rejects(uc.verifyDelivery({projectId:pid,episode:2,mediaId:added.id}),/本集/);
  assert.equal(v1.receipt.verdict, 'pass', JSON.stringify(v1.receipt.items.filter(i => i.verdict === 'fail')));

  // 同文件摘要 + 同模板应命中缓存
  const v2 = await uc.composeEpisode({ action: 'verify', projectId: pid, episode: 1, mode: 'final', channelProfile: 'cn-microdrama-vertical' }, { kind: 'user', actor: 'user:test', canApprove: true });
  assert.equal(v2.cached, true);
  assert.equal(v2.receiptId, v1.receiptId);
  assert.equal(v2.mobilePreview.cached,true);
  assert.equal(v2.mobilePreview.path,v1.mobilePreview.path);

  // getDelivery 应透传 deliveryProfiles 与每版 qcReceipt
  const deliv = uc.getDelivery({ projectId: pid, episode: 1 });
  assert.ok(Array.isArray(deliv.deliveryProfiles) && deliv.deliveryProfiles.length >= 4);
  const ver = deliv.slots.final.versions.find(x => x.id === added.id);
  assert.equal(ver?.qcReceipt?.verdict, 'pass');

  // 同一成片换 EBU R128 (-23 LUFS) 模板应返回响度不符的新回执（不污染原渠道结果）
  const v3 = await uc.verifyDelivery({ projectId: pid, episode: 1, mode: 'final', channelProfile: 'broadcast-ebu-r128' }, { kind: 'user', actor: 'user:test', canApprove: true });
  assert.equal(v3.cached, false);
  assert.equal(v3.receipt.verdict, 'fail');
  assert.equal(v3.receipt.items.find(i => i.ruleId === 'QC05')?.verdict, 'fail');
});
