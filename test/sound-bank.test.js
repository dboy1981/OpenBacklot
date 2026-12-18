import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  STINGER_KINDS,
  BGM_TONE_KEYS,
  bgmToneFilter,
  bgmSpeedFilter,
  synthesizeStingerStereo,
  renderStingerWav,
  loadSamplePack,
  resolveProjectSampleDir
} from '../packages/media/sound-bank.js';
import { renderLocalScore } from '../packages/media/local-score.js';
import { composeEpisodeMaster, postProcessEpisode, FORMATS } from '../packages/media/compose.js';
import { run, probe, measure } from '../packages/media/tools.js';
import { startService } from '../apps/service/server.js';

function makeSineWav(file, { freq = 440, sampleRate = 22050, duration = 0.25 } = {}) {
  const frames = Math.round(sampleRate * duration);
  const data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) {
    const v = Math.round(Math.sin(2 * Math.PI * freq * i / sampleRate) * 20000);
    data.writeInt16LE(v, i * 2);
  }
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0);
  hdr.writeUInt32LE(36 + data.length, 4);
  hdr.write('WAVEfmt ', 8);
  hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(1, 20);
  hdr.writeUInt16LE(1, 22);
  hdr.writeUInt32LE(sampleRate, 24);
  hdr.writeUInt32LE(sampleRate * 2, 28);
  hdr.writeUInt16LE(2, 32);
  hdr.writeUInt16LE(16, 34);
  hdr.write('data', 36);
  hdr.writeUInt32LE(data.length, 40);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([hdr, data]));
}

test('六种转场/情绪 Stinger 均为 48kHz 立体声 PCM、首尾静音、可复现，支持 CC0 采样包替换并拒绝符号链接', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-sbank-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  for (const kind of STINGER_KINDS) {
    const a = synthesizeStingerStereo(kind, { seed: 42 });
    const b = synthesizeStingerStereo(kind, { seed: 42 });
    assert.deepEqual(a.left, b.left);
    assert.deepEqual(a.right, b.right);
    assert.equal(a.left[0], 0);
    assert.equal(a.left[a.frames - 1], 0);
    let rms = 0;
    for (let i = 0; i < a.frames; i++) rms += a.left[i] ** 2 + a.right[i] ** 2;
    rms = Math.sqrt(rms / (a.frames * 2));
    assert.ok(rms > 0.02, `${kind} 能量过低: ${rms}`);
    const out = path.join(dir, `${kind}.wav`);
    const meta = renderStingerWav(kind, out, { seed: 42 });
    const wav = fs.readFileSync(meta.file);
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.readUInt32LE(24), 48000);
  }

  for (const tone of BGM_TONE_KEYS) {
    assert.equal(typeof bgmToneFilter(tone), 'string');
  }
  assert.throws(() => bgmToneFilter('bad_tone'), RangeError);
  assert.equal(bgmSpeedFilter(1), '');
  assert.match(bgmSpeedFilter(1.12), /^atempo=1\.12/);
  assert.throws(() => bgmSpeedFilter(2.5), RangeError);

  // Custom CC0 WAV sample pack (22.05 kHz mono resampled to 48 kHz) overrides kick & boom
  const projectRoot = path.join(dir, 'proj');
  const packDir = path.join(projectRoot, '00-音乐', '采样包');
  makeSineWav(path.join(packDir, 'kick.wav'), { freq: 220, sampleRate: 22050, duration: 0.2 });
  makeSineWav(path.join(packDir, 'boom.wav'), { freq: 110, sampleRate: 22050, duration: 0.3 });
  // Symlink must be ignored safely
  const outside = path.join(dir, 'outside.wav');
  makeSineWav(outside, { freq: 880 });
  fs.symlinkSync(outside, path.join(packDir, 'whoosh.wav'));

  assert.equal(resolveProjectSampleDir(projectRoot), fs.realpathSync(packDir));
  const pack = loadSamplePack(packDir);
  assert.ok(pack.kick && pack.boom);
  assert.equal(pack.whoosh, undefined, '符号链接采样不得加载');

  const defaultScore = path.join(dir, 'default.wav');
  const customScore = path.join(dir, 'custom.wav');
  await renderLocalScore({ file: defaultScore, duration: 2, bpm: 128, style: 'electronic', seed: 100 });
  await renderLocalScore({ file: customScore, duration: 2, bpm: 128, style: 'electronic', seed: 100, sampleDir: packDir });
  assert.ok(!fs.readFileSync(defaultScore).equals(fs.readFileSync(customScore)), '自定义采样包应改变配乐音色');
});

test('短剧合成支持新 Stinger psychoCues，纯剪辑支持 sfxCues、musicSpeed、musicTone 及本机配乐 MP3 下载', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-sfx-e2e-')));
  const svc = await startService({ home: path.join(root, 'home'), port: 0 });
  t.after(async () => { await svc.close(); fs.rmSync(root, { recursive: true, force: true }); });

  // 1) Short drama master with new sound-bank psychoCues on a silent segment
  const seg = path.join(root, 'silent_seg.mp4');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=180x320:r=24:d=2.4',
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=2.4',
    '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', seg]);
  const dramaOut = path.join(root, 'drama_stinger.mp4');
  const stats = await composeEpisodeMaster({
    segments: [seg],
    durations: [2.4],
    shots: [{ seq: 1, duration: 2.4 }],
    format: { ...FORMATS.preview, width: 180, height: 320 },
    output: dramaOut,
    psychoCues: [
      { kind: 'tension_riser', at: 0.2, duration: 0.8, volume: 0.35 },
      { kind: 'impact_boom', at: 1.0, duration: 1.0, volume: 0.45 },
      { kind: 'drop_hit', at: 1.6, duration: 0.6, volume: 0.4 }
    ]
  });
  assert.equal(stats.psychoCuesApplied, 3);
  const dramaInfo = await measure(dramaOut);
  assert.ok(Number.isFinite(dramaInfo.audio?.meanDb) && dramaInfo.audio.meanDb > -48, JSON.stringify(dramaInfo.audio));

  // 2) Score MP3 download endpoint (authenticated, cached, valid MP3, rejects unknown format)
  const ticket = await fetch(svc.mintTicket().url, { redirect: 'manual' });
  const cookie = ticket.headers.get('set-cookie').split(';')[0];
  const token = svc.workspace.addHost('sfx-test');
  const post = async (route, body, agent = false) => {
    const auth = agent ? { authorization: 'Bearer ' + token } : { cookie, origin: svc.url };
    const res = await fetch(svc.url + route, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    const json = await res.json();
    assert.ok(res.ok, JSON.stringify(json).slice(0, 500));
    return json;
  };
  let reqId = 0;
  const rpc = async (projectId, name, args) => {
    const r = await post('/mcp', { jsonrpc: '2.0', id: ++reqId, method: 'tools/call',
      params: { name, arguments: { projectId, ...args } } }, true);
    if (r.error || r.result.isError) throw new Error(JSON.stringify(r.error ?? r.result.structuredContent));
    return r.result.structuredContent;
  };

  const { projectId: dramaId } = await post('/api/projects/create', { title: 'MP3配乐', path: path.join(root, 'drama-mp3') });
  const gen = await rpc(dramaId, 'compose_episode', {
    episode: 1, action: 'score', score: { mode: 'generate', style: 'electronic', bpm: 128, duration: 2, seed: 7 }, operationId: 'gen-mp3'
  });
  assert.match(gen.item.mp3Url, /\?format=mp3$/);
  const mp3Res = await fetch(new URL(gen.item.mp3Url, svc.url), { headers: { cookie } });
  assert.equal(mp3Res.status, 200);
  assert.match(mp3Res.headers.get('content-type'), /^audio\/mpeg/);
  const mp3File = path.join(root, 'score.mp3');
  fs.writeFileSync(mp3File, Buffer.from(await mp3Res.arrayBuffer()));
  const mp3Info = await probe(mp3File);
  assert.equal(mp3Info.audio?.codec, 'mp3');
  assert.ok(Math.abs(mp3Info.duration - 2) < 0.2);

  // Unauthenticated and bad format rejected
  const unauth = await fetch(new URL(gen.item.mp3Url, svc.url), { redirect: 'manual' });
  assert.ok([401, 403].includes(unauth.status));
  await unauth.body?.cancel();
  const badFmt = await fetch(new URL(gen.item.url + '?format=ogg', svc.url), { headers: { cookie } });
  assert.equal(badFmt.status, 400);
  await badFmt.body?.cancel();

  // 3) Pure-edit project: sfxCues on silent video + musicSpeed + musicTone
  const { projectId: editId } = await post('/api/projects/create', { title: '剪辑音效', path: path.join(root, 'edit-sfx'), mode: 'edit' });
  const editOp = (cutPlan, revision) => rpc(editId, 'compose_episode', { episode: 1, action: 'edit', ...(revision != null ? { revision } : {}), cutPlan });
  const musicWav = path.join(root, 'bgm.wav');
  await renderLocalScore({ file: musicWav, duration: 4, bpm: 128, style: 'funk', seed: 9 });
  const imported = await editOp({ op: 'import', sources: [seg, musicWav] }, 0);
  const bgmAsset = imported.assets.find(a => a.kind === 'audio');
  assert.ok(bgmAsset);

  // Validation rejects bad speed / tone / sfx kind
  await assert.rejects(editOp({ op: 'patch', changes: [{ op: 'settings', musicSpeed: 2 }] }, imported.revision));
  await assert.rejects(editOp({ op: 'patch', changes: [{ op: 'settings', musicTone: 'unknown' }] }, imported.revision));
  await assert.rejects(editOp({ op: 'patch', changes: [{ op: 'settings', sfxCues: [{ kind: 'laser', at: 0.5 }] }] }, imported.revision));

  // Apply musicSpeed + musicTone + sfxCues and render preview
  const patched = await editOp({
    op: 'patch',
    changes: [{
      op: 'settings',
      volume: 0.35,
      musicSpeed: 1.1,
      musicTone: 'club_punch',
      sfxCues: [
        { kind: 'riser', at: 0.2, duration: 0.7, volume: 0.45 },
        { kind: 'boom', at: 0.9, duration: 0.9, volume: 0.65 },
        { kind: 'whoosh', at: 1.5, duration: 0.45, volume: 0.5 }
      ]
    }]
  }, imported.revision);
  assert.equal(patched.plan.musicSpeed, 1.1);
  assert.equal(patched.plan.musicTone, 'club_punch');
  assert.equal(patched.plan.sfxCues.length, 3);

  const started = await editOp({ op: 'render', mode: 'preview' }, patched.revision);
  let state = started;
  for (let i = 0; i < 20 && state.job?.state === 'running'; i++) {
    state = await editOp({ op: 'read', jobId: started.job.id, waitMs: 3000 });
  }
  assert.equal(state.job?.state, 'done', JSON.stringify(state));
  const fullState = await editOp({ op: 'read' });
  const renderedOut = fullState.outputs.at(-1);
  assert.equal(renderedOut.sfxCount, 3);
  assert.equal(renderedOut.music.speed, 1.1);
  assert.equal(renderedOut.music.tone, 'club_punch');
  const outMp4 = path.join(root, 'edit-sfx', renderedOut.file);
  const editInfo = await measure(outMp4);
  assert.ok(Math.abs(editInfo.video.duration - 2.4) < 0.2);
  assert.ok(Number.isFinite(editInfo.audio?.meanDb) && editInfo.audio.meanDb > -45, JSON.stringify(editInfo.audio));

  // Clear sfxCues and disable music -> resets musicSpeed / musicTone
  const cleared = await editOp({
    op: 'patch',
    changes: [{ op: 'settings', music: null, sfxCues: null }]
  }, patched.revision);
  assert.equal(cleared.plan.musicSpeed, undefined);
  assert.equal(cleared.plan.musicTone, undefined);
  assert.equal(cleared.plan.sfxCues, undefined);

  // Direct postProcessEpisode with sfxCues only (no BGM) on silent video must produce audible output
  const sfxOnlyOut = path.join(root, 'sfx_only.mp4');
  const pp = await postProcessEpisode({
    input: seg, output: sfxOnlyOut, duration: 2.4,
    sfxCues: [{ kind: 'hit', at: 0.3, volume: 0.75 }, { kind: 'pop', at: 1.2, volume: 0.6 }]
  });
  assert.equal(pp.sfxApplied, 2);
  const sfxOnlyInfo = await measure(sfxOnlyOut);
  assert.ok(Number.isFinite(sfxOnlyInfo.audio?.meanDb) && sfxOnlyInfo.audio.meanDb > -45, JSON.stringify(sfxOnlyInfo.audio));
});
