import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyVoiceAdjustments, compileVoiceDirection, voiceAudioFilters } from '../packages/production/voice.js';
import { normalizePolicy, validatePolicyPatch } from '../packages/project/policies.js';
import { createDelivery } from '../apps/service/delivery.js';
import { locate, run } from '../packages/media/tools.js';

const invalid = message => { throw new Error(message); };

test('对听参数允许零停顿，自动沿用语气，拒绝超范围和无效输入', () => {
  const auto = compileVoiceDirection({ line: '（哽咽）再见。' });
  assert.equal(applyVoiceAdjustments(auto, {}).pauseBeforeMs, auto.pauseBeforeMs);
  const flat = applyVoiceAdjustments(auto, { pauseBeforeMs: 0, gainDb: 0, speed: 1 });
  assert.deepEqual(voiceAudioFilters(flat), []);
  assert.equal(flat.cleanLine, '再见。');
  assert.throws(() => applyVoiceAdjustments(auto, { speed: 0 }), /语速/);
  assert.throws(() => applyVoiceAdjustments(auto, { gainDb: 13 }), /音量/);
  assert.throws(() => applyVoiceAdjustments(auto, { pauseBeforeMs: NaN }), /停顿/);
  assert.throws(() => applyVoiceAdjustments(auto, { speed: '1.5' }), /语速/);
  assert.match(voiceAudioFilters(applyVoiceAdjustments(auto, { gainDb: 6 })).join(','), /alimiter/);
});

test('老作品的角色音色仍能使用，改音色或删除角色时不残留旧引擎', () => {
  const old = normalizePolicy('planDefaults', { voiceCast: { 甲: 'Tingting' } });
  assert.equal(old.voiceCast.甲, 'Tingting');
  const bound = validatePolicyPatch('planDefaults', { voiceCastEngines: { 甲: 'macos-say' } }, old, invalid);
  assert.equal(bound.voiceCastEngines.甲, 'macos-say');
  for (const voiceCast of [{ 甲: '其他音色' }, {}]) {
    const edited = validatePolicyPatch('planDefaults', { voiceCast }, bound, invalid);
    assert.deepEqual(edited.voiceCastEngines, {});
  }
  assert.throws(() => validatePolicyPatch('planDefaults', { voiceCastEngines: { 甲: 'unknown' } }, bound, invalid), /配音引擎/);
});

test('试听不改绑定，合成复用绑定引擎，实测新版的语速、音量、起句停顿和缓存', { skip: process.platform === 'win32' }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-voice-studio-'));
  const previous = process.env.OPENBACKLOT_EDGE_TTS;
  t.after(() => {
    if (previous == null) delete process.env.OPENBACKLOT_EDGE_TTS;
    else process.env.OPENBACKLOT_EDGE_TTS = previous;
    locate({ refresh: true });
    fs.rmSync(root, { recursive: true, force: true });
  });
  // 只用本地测试音源替代 TTS，真实执行服务和 FFmpeg，避免访问外部语音服务。
  const source = path.join(root, 'tone.mp3');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=24000', source]);
  const stub = path.join(root, 'local-tts.cjs');
  fs.writeFileSync(stub, '#!/usr/bin/env node\n' +
    "require('node:fs').copyFileSync(require('node:path').join(__dirname, 'tone.mp3'), process.argv[process.argv.indexOf('--write-media') + 1]);\n", { mode: 0o755 });
  process.env.OPENBACKLOT_EDGE_TTS = stub;
  const versions = [];
  let pd = normalizePolicy('planDefaults', { voiceCast: { 小林: '原音' } });
  const project = {
    root, manifest: { projectId: 'test' },
    view: () => ({ accepted: 'board' }),
    read: () => ({ bytes: Buffer.from(JSON.stringify({ shots: [{ seq: 1, id: 's001', speaker: '小林', line: '（低语）等一下。' }] })) }),
    policy: () => pd,
    setPolicy: (name, patch) => { pd = validatePolicyPatch(name, patch, pd, invalid); },
    media: {
      addMedia(slot, bytes, info) {
        const item = { id: String(versions.length + 1), slot, inputs: info.inputs, file: path.join(root, String(versions.length) + '.mp3') };
        fs.writeFileSync(item.file, bytes);
        versions.push(item);
        return item;
      },
      findByInput: (slot, key, value) => versions.find(v => v.slot === slot && v.inputs[key] === value)
    }
  };
  const service = createDelivery({ handle: () => project, content: { accepted: () => null } });
  const audition = { asset: '小林', engine: 'edge-tts', presetId: 'aloof_heroine' };
  const preview = await service.auditionCharacterVoice(audition);
  assert.equal(preview.boundToVoiceCast, false);
  assert.equal(pd.voiceCast.小林, '原音');
  const bound = await service.auditionCharacterVoice({ ...audition, bindToCast: true });
  assert.equal(pd.voiceCastEngines.小林, bound.engine);
  assert.equal(pd.voiceCast.小林, bound.voice);
  const spec = { episode: 1, shot: 's001', speed: 1, pauseBeforeMs: 0, gainDb: 0 };
  const v1 = await service.synthesizeVoice(spec);
  assert.equal(v1.engine, bound.engine);
  assert.equal(v1.voice, bound.voice);
  const spec2 = { ...spec, speed: 2, gainDb: -6, pauseBeforeMs: 400 };
  const v2 = await service.synthesizeVoice(spec2);
  assert.notEqual(v1.media.id, v2.media.id);
  assert.equal((await service.synthesizeVoice(spec2)).duplicate, true);
  assert.equal(versions.length, 2);
  const decode = async file => {
    const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', '24000', '-f', 's16le', 'pipe:1']);
    return new Int16Array(stdout.buffer, stdout.byteOffset, stdout.length / 2);
  };
  const a = await decode(v1.media.file), b = await decode(v2.media.file);
  const rms = samples => Math.sqrt(samples.reduce((x, y) => x + y * y, 0) / samples.length);
  assert.ok(Math.abs(a.length / 24000 - 2) < 0.06);
  assert.ok(Math.abs(b.length / 24000 - 1.4) < 0.06);
  assert.ok(rms(b.subarray(0, 8400)) < 5, '前 350 ms 应保持静音');
  const gain = 20 * Math.log10(rms(b.subarray(12000, 24000)) / rms(a.subarray(12000, 24000)));
  assert.ok(Math.abs(gain + 6) < 1, '实测增益 ' + gain + ' dB');
  for (const delta of [{ gainDb: -3 }, { pauseBeforeMs: 300 }]) {
    assert.notEqual((await service.synthesizeVoice({ ...spec2, ...delta })).media.id, v2.media.id);
  }
});
