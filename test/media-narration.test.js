import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { renderNarration, mixNarration } from '../packages/media/narration.js';
import { run, probe, locate } from '../packages/media/tools.js';

const media = { skip: !locate().ffmpeg || !locate().ffprobe ? 'FFmpeg and ffprobe required' : false };
function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-narration-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return name => path.join(dir, name);
}
async function line(file, duration = .5, filter = 'anull') {
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=960:sample_rate=48000:duration=' +
    duration, '-af', filter, file]);
  return file;
}
async function video(file, duration, sound) {
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=128x72:r=25:d=' + duration,
    ...(sound ? ['-f', 'lavfi', '-i', 'sine=frequency=240:sample_rate=48000:duration=' + duration] : []),
    '-c:v', 'libx264', '-c:a', 'aac', file]);
  return file;
}
async function decode(file) {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-ar', '48000', '-ac', '1', '-f', 's16le', '-']);
  return new Int16Array(stdout.buffer, stdout.byteOffset, stdout.byteLength / 2);
}
function level(pcm, start, end, freq) {
  let x = 0, y = 0;
  const from = Math.round(start * 48000), to = Math.round(end * 48000);
  for (let i = from; i < to; i++) {
    const angle = 2 * Math.PI * freq * i / 48000;
    x += pcm[i] * Math.cos(angle);
    y += pcm[i] * Math.sin(angle);
  }
  return Math.hypot(x, y) * 2 / (to - from);
}

test('narration validates offline engines, absolute windows and cancellation before launching a synthesizer', async t => {
  const file = workspace(t);
  const request = { duration: 2, output: file('dry.wav'), cues: [{ start: .2, end: 1, text: '旁白' }] };
  for (const options of [{ engine: 'edge-tts' }, { duration: 0 }, { speed: NaN }, { maxSpeed: Infinity },
    { cues: [{ start: 0, end: 3, text: '越界' }] }, { cues: [...request.cues, ...request.cues] }]) {
    await assert.rejects(renderNarration({ ...request, ...options }), { code: 'INVALID_INPUT' });
  }
  await assert.rejects(renderNarration({ ...request, signal: AbortSignal.abort() }), { code: 'INTERRUPTED' });
  assert.deepEqual(fs.readdirSync(file('.')), []);
});

test('recordings become a normalized full-length dry stem with trimmed, fitted speech windows and no source paths', media, async t => {
  const file = workspace(t), output = file('dry.wav');
  const a = await line(file("一 ' 句.wav"), .50, 'volume=0.08,adelay=220,apad=pad_dur=0.52');
  const b = await line(file('二.wav'), .84);
  const cues = [{ start: .25, end: 1.5, text: '第一句', path: a }, { start: 1.6, end: 2.34, text: '第二句', path: b }];
  const result = await renderNarration({ cues, duration: 3, output });
  assert.equal(result.engine, 'imported');
  assert.equal(JSON.stringify(result).includes(file('.')), false);
  assert.ok(result.cues[0].end > .74 && result.cues[0].end < .83);
  assert.ok(result.cues[1].speed > 1 && result.cues[1].speed <= 1.25);
  assert.ok(result.cues[1].end <= 2.34 && result.cues[1].end > 2.2);
  const audio = await decode(output);
  assert.equal(audio.length, 3 * 48000);
  assert.ok(audio.subarray(0, 12000).every(x => x === 0));
  assert.ok(audio.subarray(48000, 72000).every(x => x === 0));
  assert.ok(audio.subarray(115200).every(x => x === 0));
  const first = level(audio, .32, .69, 960), second = level(audio, 1.7, 2.1, 960);
  assert.ok(first > 4500 && second > 4500 && Math.abs(first / second - 1) < .1);
});

test('an overlong or silent cue fails with its own index, preserves existing output and removes staging files', media, async t => {
  const file = workspace(t), output = file('dry.wav');
  fs.writeFileSync(output, 'previous take');
  const source = await line(file('tone.wav')), mute = await line(file('silent.wav'), .5, 'volume=0');
  const first = { start: 0, end: .7, text: 'one', path: source };
  const last = { start: 1, end: 1.1, text: 'two', path: source };
  await assert.rejects(renderNarration({ duration: 2, output, cues: [first, last] }), error =>
    error.code === 'NARRATION_TOO_LONG' && error.details.cue === 2 && error.details.requiredDuration > .1 && error.message.includes('第 2 句'));
  await assert.rejects(renderNarration({ duration: 2, output, cues: [{ ...first, path: mute }] }),
    error => error.code === 'NARRATION_SILENT' && error.details.cue === 1);
  assert.equal(fs.readFileSync(output, 'utf8'), 'previous take');
  assert.deepEqual(fs.readdirSync(file('.')).sort(), ['dry.wav', 'silent.wav', 'tone.wav']);
});

test('mix keeps compressed video packets, ducks a separate bed smoothly and seeks narration on a preview clock', media, async t => {
  const file = workspace(t), voicePath = file('dry.wav');
  const source = await line(file('tone.wav'), .7);
  const { cues } = await renderNarration({ output: voicePath, duration: 4, cues: [{ start: 1.5, end: 2.8, path: source, text: 'line' }] });
  const input = await video(file('scene.mp4'), 2, true), output = file('mix.mp4');
  await mixNarration({ input, output, voicePath, cues, offset: 1, duration: 2, duckDb: 12 });
  const hash = async f => (await run('ffmpeg', ['-v', 'error', '-i', f, '-map', '0:v', '-c:v', 'copy', '-f', 'md5', '-'])).stdout.toString();
  assert.equal(await hash(output), await hash(input));
  const report = await probe(output), audio = await decode(output);
  assert.equal(report.audio.channels, 2);
  assert.equal(report.audio.sampleRate, 48000);
  assert.ok(Math.abs(report.duration - 2) < .03);
  const before = level(audio, .1, .3, 240), attack = level(audio, .445, .475, 240);
  const under = level(audio, .6, .95, 240), after = level(audio, 1.6, 1.9, 240);
  assert.ok(attack < before * .95 && attack > under * 1.15);
  assert.ok(Math.abs(20 * Math.log10(under / before) + 12) < .8);
  assert.ok(Math.abs(after / before - 1) < .1);
  assert.ok(level(audio, .61, .91, 960) > 4000);
  assert.ok(level(audio, 1.4, 1.8, 960) < 100);
  const silent = await video(file('silent.mp4'), 1, false);
  await mixNarration({ input: silent, output, voicePath, cues, offset: 1.7, volume: 2 });
  const mid = await decode(output);
  assert.ok(level(mid, .03, .33, 960) > 8000);
  assert.ok(level(mid, .72, .92, 960) < 100);
  await assert.rejects(mixNarration({ input, output: input, voicePath, cues }), { code: 'INVALID_INPUT' });
});

test('a long silent pause within one recording restores the bed, including in a preview beginning mid-sentence', media, async t => {
  const file = workspace(t), voicePath = file('dry.wav');
  const source = await line(file('pause.wav'), 2.2, "volume=0:enable='between(t,0.46,1.6)'");
  const { cues } = await renderNarration({ output: voicePath, duration: 5,
    cues: [{ start: 2, end: 4.4, path: source, text: 'pause' }] });
  const input = await video(file('bed.mp4'), 2, true), output = file('out.mp4');
  await mixNarration({ input, output, voicePath, cues, offset: 2.1, duration: 2, duckDb: 10 });
  const audio = await decode(output);
  const pause = level(audio, .85, 1.25, 240);
  assert.ok(pause > level(audio, .1, .3, 240) * 2.7);
  assert.ok(pause > level(audio, 1.65, 1.85, 240) * 2.7);
});

test('an interrupted decode leaves no staged media behind', media, async t => {
  const file = workspace(t), controller = new AbortController();
  const source = await line(file('tone.wav'));
  const pending = renderNarration({ duration: 2, output: file('dry.wav'), signal: controller.signal,
    cues: [{ start: .05, end: 1, path: source, text: 'cancel' }] });
  controller.abort();
  await assert.rejects(pending, { code: 'INTERRUPTED' });
  assert.deepEqual(fs.readdirSync(file('.')), ['tone.wav']);
});
