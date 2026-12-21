// Built-in sound effects and music: the synthesized sounds behave as named, the three newer score
// styles match the older ones in level, and the global library serves all of it to the page, the
// agent, auto-cut and both export paths without storing audio in the package.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STINGER_KINDS, STINGER_PRESETS, synthesizeStingerStereo } from '../packages/media/sound-bank.js';
import { FX_PRESETS } from '../packages/media/sound-fx.js';
import { SCORE_STYLES, renderLocalScore, renderLocalScoreSync } from '../packages/media/local-score.js';
import { BUILTIN_AUDIO, BUILTIN_AUDIO_REV, builtinAudioFile } from '../packages/media/builtin-audio.js';
import { matchSfxFromLibrary } from '../packages/production/cut-plan.js';
import { writingGuide } from '../packages/production/guides.js';
import { run, probe } from '../packages/media/tools.js';
import { startService } from '../apps/service/server.js';

const RATE = 48000;
const rms = (x, from = 0, to = x.length) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += x[i] * x[i];
  return Math.sqrt(sum / Math.max(1, to - from));
};
const window = (sound, start, end) => rms(sound.left, Math.round(start * RATE), Math.min(sound.frames, Math.round(end * RATE)));
// Zero crossings per second: a cheap stand-in for pitch on these simple tones.
const crossings = (sound, start, end) => {
  let count = 0;
  const from = Math.round(start * RATE), to = Math.min(sound.frames, Math.round(end * RATE));
  for (let i = from + 1; i < to; i++) if ((sound.left[i - 1] < 0) !== (sound.left[i] < 0)) count++;
  return count / (end - start);
};
// Share of a window's energy that sits at one frequency.
const share = (sound, frequency, start, end) => {
  const from = Math.round(start * RATE), to = Math.min(sound.frames, Math.round(end * RATE));
  let re = 0, im = 0, total = 0;
  for (let i = from; i < to; i++) {
    const x = sound.left[i], p = 2 * Math.PI * frequency * i / RATE;
    re += x * Math.cos(p); im += x * Math.sin(p); total += x * x;
  }
  return 2 * (re * re + im * im) / ((to - from) * total);
};

test('每个内置音效在默认时长、最短和较长时长下都有声、无削波、无坏样本，同种子逐样本一致', () => {
  for (const kind of Object.keys(FX_PRESETS)) {
    assert.ok(STINGER_KINDS.includes(kind), kind);
    const sound = synthesizeStingerStereo(kind, { seed: 42 });
    assert.equal(sound.duration, Math.round(FX_PRESETS[kind].defaultDuration * RATE) / RATE);
    let peak = 0;
    for (let i = 0; i < sound.frames; i++) {
      assert.ok(Number.isFinite(sound.left[i]) && Number.isFinite(sound.right[i]), kind + ' 含非数值样本');
      peak = Math.max(peak, Math.abs(sound.left[i]), Math.abs(sound.right[i]));
    }
    // Loud enough to use at the preset volume, and under the ceiling the mixer expects.
    assert.ok(peak >= 0.4 && peak <= 0.8801, `${kind} 峰值 ${peak}`);
    assert.ok(rms(sound.left) > 0.02, `${kind} 能量过低`);
    assert.deepEqual(synthesizeStingerStereo(kind, { seed: 42 }).right, sound.right);
    for (const duration of [0.15, 6]) {
      const other = synthesizeStingerStereo(kind, { seed: 3, duration });
      assert.equal(other.frames, Math.round(duration * RATE));
      assert.ok(other.left.every(Number.isFinite) && rms(other.left) > 0.005, `${kind} ${duration} 秒`);
    }
  }
});

test('音效的形状与名称相符：哔声是单一频率，倒计时四声，铃声有停顿，心跳成对，下坠与急停音高下降，倒吸渐强', () => {
  const make = kind => synthesizeStingerStereo(kind, { seed: 9 });

  const beep = make('beep');
  assert.ok(share(beep, 1000, 0.1, 0.5) > 0.98, '消音哔应是 1 kHz 纯音');

  const countdown = make('countdown');
  for (const second of [0, 1, 2]) {
    assert.ok(window(countdown, second + 0.02, second + 0.11) > 0.2, `第 ${second + 1} 声短哔`);
    assert.ok(window(countdown, second + 0.3, second + 0.9) < 0.001, '两声之间应安静');
  }
  assert.ok(window(countdown, 3.05, 3.5) > 0.2, '最后一声长哔');
  assert.ok(crossings(countdown, 3.05, 3.5) > 1.8 * crossings(countdown, 0.02, 0.11), '最后一声高八度');

  const ring = make('phone_ring');
  assert.ok(window(ring, 0.1, 0.9) > 0.2 && window(ring, 1.6, 2.4) > 0.2);
  assert.ok(window(ring, 1.05, 1.45) < 0.001, '两次振铃之间有停顿');

  const heartbeat = make('heartbeat');
  for (const beat of [0, 0.8, 1.6, 2.4]) {
    assert.ok(window(heartbeat, beat, beat + 0.12) > 3 * window(heartbeat, beat + 0.6, beat + 0.78), `第 ${beat} 秒的搏动`);
    assert.ok(window(heartbeat, beat + 0.27, beat + 0.39) > 2 * window(heartbeat, beat + 0.6, beat + 0.78), '紧随的第二声');
  }

  const clock = make('clock');
  for (let tick = 0; tick < 8; tick++) assert.ok(window(clock, tick * 0.5, tick * 0.5 + 0.03) > 20 * window(clock, tick * 0.5 + 0.2, tick * 0.5 + 0.45), '每半秒一响');

  const subDrop = make('sub_drop'), tapeStop = make('tape_stop'), zap = make('zap');
  assert.ok(crossings(subDrop, 0.01, 0.2) > 2 * crossings(subDrop, 0.8, 1.2), '低频下坠的音高应下降');
  assert.ok(crossings(tapeStop, 0, 0.2) > 2 * crossings(tapeStop, 0.5, 0.7), '磁带急停的音高应下降');
  assert.ok(crossings(zap, 0, 0.08) > 2 * crossings(zap, 0.25, 0.38), '射线的音高应下降');

  const coin = make('coin');
  assert.ok(crossings(coin, 0.09, 0.2) > 1.2 * crossings(coin, 0.005, 0.07), '金币第二个音更高');

  const reverse = make('reverse'), swell = make('swell');
  assert.ok(window(reverse, 0.9, 1.15) > 8 * window(reverse, 0, 0.3), '倒吸入场应渐强到结尾');
  assert.ok(window(swell, 2.3, 2.8) > 4 * window(swell, 0.2, 0.7), '情绪上扬应渐强');

  // Three taps of a countdown share nothing with a typing run: timing follows the seed, the count follows length.
  const typing = synthesizeStingerStereo('typing', { seed: 1, duration: 2 });
  assert.notDeepEqual(synthesizeStingerStereo('typing', { seed: 2, duration: 2 }).left, typing.left);
});

test('八种配乐风格响度相近；新增的古风、钢琴、轻快与原有风格互不相同；同步渲染与异步渲染逐字节一致', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-styles-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(SCORE_STYLES, ['funk', 'lofi', 'suspense', 'cinematic', 'electronic', 'guofeng', 'piano', 'upbeat']);
  const level = {}, seen = new Set();
  for (const style of SCORE_STYLES) {
    const file = path.join(dir, style + '.wav'), same = path.join(dir, style + '-async.wav');
    const options = { duration: 12, bpm: 96, style, seed: 21, cues: [3.5, 7.25], dialogue: [{ start: 4, end: 5.5 }] };
    const meta = renderLocalScoreSync({ file, ...options });
    assert.deepEqual({ ...(await renderLocalScore({ file: same, ...options })), file }, meta);
    const wav = fs.readFileSync(file);
    assert.ok(wav.equals(fs.readFileSync(same)), style + ' 同步与异步结果不同');
    assert.equal(wav.length, 44 + 12 * RATE * 4);
    assert.ok(meta.peak > 0.3 && meta.peak < 0.9, `${style} 峰值 ${meta.peak}`);
    let sum = 0;
    for (let i = 44; i < wav.length; i += 2) sum += wav.readInt16LE(i) ** 2;
    level[style] = Math.sqrt(sum / ((wav.length - 44) / 2)) / 32767;
    seen.add(wav.subarray(44, 44 + RATE * 8).toString('base64'));
  }
  assert.equal(seen.size, SCORE_STYLES.length);
  const levels = Object.values(level);
  // Within about 6 dB of each other, so switching style never needs a volume change.
  assert.ok(Math.max(...levels) / Math.min(...levels) < 2, JSON.stringify(level));

  // An invalid request fails before any file exists, and neither writer replaces a file.
  const never = path.join(dir, 'never.wav');
  assert.throws(() => renderLocalScoreSync({ file: never, duration: 0, bpm: 96, style: 'piano', seed: 1 }), RangeError);
  assert.throws(() => renderLocalScoreSync({ file: never, duration: 2, bpm: 96, style: 'toString', seed: 1 }), RangeError);
  assert.ok(!fs.existsSync(never));
  assert.throws(() => renderLocalScoreSync({ file: path.join(dir, 'piano.wav'), duration: 2, bpm: 96, style: 'piano', seed: 1 }), { code: 'EEXIST' });
});

test('内置目录：编号唯一、每种音效都在其中、配乐按整小节取长；自动匹配只认声音名称，雨和风留给环境音，用户自有音效优先', () => {
  assert.equal(new Set(BUILTIN_AUDIO.map(it => it.id)).size, BUILTIN_AUDIO.length);
  assert.equal(new Set(BUILTIN_AUDIO.map(it => it.name)).size, BUILTIN_AUDIO.length);
  const sfx = BUILTIN_AUDIO.filter(it => it.category === 'sfx'), bgm = BUILTIN_AUDIO.filter(it => it.category === 'bgm');
  assert.deepEqual(sfx.map(it => it.stinger).sort(), [...STINGER_KINDS].sort(), '每种音效都应在资源库里出现一次');
  assert.deepEqual(bgm.map(it => it.score.style).sort(), [...SCORE_STYLES].sort());
  for (const it of BUILTIN_AUDIO) {
    assert.match(it.id, /^builtin-(sfx|bgm)-[a-z0-9-]+$/);
    assert.ok(it.name && it.description && it.tags.length >= 2 && it.tags.length <= 8, it.id);
    assert.ok(it.kind === 'audio' && it.source === 'builtin' && it.ext === 'wav');
  }
  for (const it of sfx) {
    assert.equal(it.duration, STINGER_PRESETS[it.stinger].defaultDuration);
    assert.equal(it.volume, STINGER_PRESETS[it.stinger].defaultVolume);
  }
  for (const it of bgm) {
    // Durations are stored to the millisecond, so compare bars at the same precision.
    const bars = Math.round(it.duration * it.score.bpm / 240 * 100) / 100;
    assert.ok(Number.isInteger(bars) && bars % 8 === 0, `${it.id} 应为 8 小节的整数倍，实际 ${bars}`);
    assert.ok(it.duration >= 30 && it.duration <= 70, it.id);
  }

  const library = BUILTIN_AUDIO.map(it => ({ ...it }));
  const match = text => matchSfxFromLibrary(text, library).map(m => m.sfx);
  assert.deepEqual(match('雷声、手机消息提示音'), ['builtin-sfx-thunder', 'builtin-sfx-message']);
  assert.deepEqual(match('键盘敲击声，相机快门声'), ['builtin-sfx-typing', 'builtin-sfx-shutter']);
  assert.deepEqual(match('拔剑出鞘、战鼓擂响、古筝声'), ['builtin-sfx-blade', 'builtin-sfx-war-drum', 'builtin-sfx-guzheng']);
  // Sounds nobody can synthesize convincingly, and vague notes, match nothing.
  for (const text of ['关门声、玻璃碎裂声', '人群欢呼声、掌声', '脚步声', '汽车鸣笛、刹车声', '环境音效', '紧张的音乐渐强', '轻柔的钢琴声', '敲门声', '笑声']) {
    assert.deepEqual(match(text), [], text);
  }
  // Rain and wind are already laid as room tone by the planner.
  assert.deepEqual(match('雨声、风声呼啸'), []);
  // Each cue takes the sound's own level instead of one fixed volume.
  assert.deepEqual(matchSfxFromLibrary('心跳声、悬疑', library).map(m => m.volume), [0.55, 0.58]);
  const own = { id: 'lib_thunder', name: '真实雷声.wav', kind: 'audio', category: 'sfx', tags: ['打雷'], source: 'library' };
  assert.deepEqual(matchSfxFromLibrary('雷声', [...library, own]).map(m => [m.sfx, m.volume]), [['lib_thunder', 0.65]], '用户自己的录音优先于内置合成音');
});

test('内置音频首次使用才合成并缓存，旧版本缓存被替换，半成品不会留下', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-stock-cache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cache = path.join(dir, 'audio');
  assert.equal(builtinAudioFile('builtin-sfx-nope', cache), null);
  assert.ok(!fs.existsSync(cache));
  fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache, 'builtin-sfx-ding.r0.wav'), 'old render');
  fs.writeFileSync(path.join(cache, 'builtin-sfx-ding-dong.r0.wav'), 'another entry');
  const file = builtinAudioFile('builtin-sfx-ding', cache);
  assert.equal(path.basename(file), `builtin-sfx-ding.r${BUILTIN_AUDIO_REV}.wav`);
  assert.deepEqual(fs.readdirSync(cache).sort(), ['builtin-sfx-ding-dong.r0.wav', path.basename(file)]);
  const first = fs.statSync(file);
  assert.equal(builtinAudioFile('builtin-sfx-ding', cache), file);
  assert.equal(fs.statSync(file).mtimeMs, first.mtimeMs, '第二次直接读缓存');
});

test('资源库页与文件接口：内置音效和配乐可试听、不可移除；Agent 拿到编号后短剧能自动配音效并用内置配乐合成', async t => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-stock-home-')));
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-stock-work-')));
  const svc = await startService({ home, port: 0, pollMs: 50 });
  t.after(async () => { await svc.close(); fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); });
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = (route, body = null, headers = {}) => fetch(svc.url + '/api' + route, {
    method: body ? 'POST' : 'GET',
    headers: { cookie, origin: svc.url, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  const token = svc.workspace.addHost('stock-audio');
  let id = 0;
  const mcp = async (name, args) => {
    const body = await (await fetch(svc.url + '/mcp', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })
    })).json();
    if (body.error || body.result.isError) throw new Error(JSON.stringify(body.error ?? body.result.structuredContent));
    return body.result.structuredContent;
  };
  const cache = path.join(home, 'library', '.builtin-cache', 'audio');

  // Library page data: both tabs are filled, nothing is rendered by listing.
  const page = await (await web('/library?category=bgm')).json();
  assert.equal(page.items.length, 8);
  assert.ok(page.items.every(it => it.source === 'builtin' && it.duration > 0 && !JSON.stringify(it).includes(home)));
  assert.equal(page.counts.sfx, STINGER_KINDS.length);
  assert.ok(!fs.existsSync(cache));

  // Playing one renders it once. Range requests work, as the audio element seeks with them.
  const played = await web('/library/items/builtin-bgm-guofeng/file');
  assert.equal(played.status, 200);
  assert.match(played.headers.get('content-type'), /^audio\/wav/);
  const track = path.join(work, 'guofeng.wav');
  fs.writeFileSync(track, Buffer.from(await played.arrayBuffer()));
  const info = await probe(track);
  assert.ok(Math.abs(info.duration - 48) < 0.01 && info.audio.sampleRate === 48000 && info.audio.channels === 2, JSON.stringify(info.audio));
  assert.deepEqual(fs.readdirSync(cache), [`builtin-bgm-guofeng.r${BUILTIN_AUDIO_REV}.wav`]);
  const part = await web('/library/items/builtin-bgm-guofeng/file', null, { range: 'bytes=0-43' });
  assert.equal(part.status, 206);
  assert.equal(Buffer.from(await part.arrayBuffer()).toString('ascii', 0, 4), 'RIFF');

  // Built-ins cannot be removed, by the user or anyone else, and unknown ids stay unknown.
  const removal = await web('/library/items/builtin-bgm-guofeng/delete', {});
  assert.equal(removal.status, 400);
  assert.match((await removal.json()).error.message, /内置/);
  assert.ok(fs.existsSync(path.join(cache, `builtin-bgm-guofeng.r${BUILTIN_AUDIO_REV}.wav`)));
  const missing = await web('/library/items/builtin-sfx-nope/file');
  assert.equal(missing.status, 404);
  await missing.body?.cancel();

  // A two-shot episode whose storyboard names sounds. Clips are silent, so what we hear is what was added.
  const created = await mcp('manage_project', { action: 'create', title: '内置音频试片', path: path.join(work, 'drama') });
  const projectId = created.projectId;
  const approve = async revision => assert.equal((await web(`/projects/${projectId}/revisions/${revision}/approve`, { operationId: 'ok-' + revision })).status, 200);
  await approve((await mcp('save_content', { projectId, kind: 'outline', value: writingGuide('outline').example, expectedBase: null, operationId: 'o1' })).id);
  await approve((await mcp('save_content', { projectId, kind: 'assets', value: writingGuide('assets').example, expectedBase: null, operationId: 'a1' })).id);
  await approve((await mcp('save_content', { projectId, kind: 'episode', episode: 1, text: writingGuide('episode').example.script, expectedBase: null, operationId: 'e1' })).id);
  const base = writingGuide('storyboard').example.shots[0];
  const quiet = { ...base, scene: '办公室', line: '', speaker: '', action: '她盯着屏幕', sound: '', sound_design: '' };
  await approve((await mcp('save_content', { projectId, kind: 'storyboard', episode: 1, expectedBase: null, operationId: 's1', value: { shots: [
    { ...quiet, id: 's01', seq: 1, duration: 5, sfx_cues: '雷声、雨声' },
    { ...quiet, id: 's02', seq: 2, duration: 3, sfx_cues: '手机消息提示音、关门声' }
  ] } })).id);
  for (const [shot, seconds] of [[1, 5.1], [2, 3.1]]) {
    const clip = path.join(work, `s0${shot}.mp4`);
    await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=0x203050:s=180x320:r=24:d=${seconds}`,
      '-f', 'lavfi', '-i', `anullsrc=r=44100:cl=stereo:d=${seconds}`, '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip]);
    const attached = await mcp('attach_media', { projectId, episode: 1, shot, use: 'video', path: clip, operationId: 'clip-' + shot });
    assert.equal((await web(`/projects/${projectId}/media/${attached.media.id}/decide`, { verdict: 'approve', operationId: 'dec-' + shot })).status, 200);
  }

  // The agent finds a track by its tags or by what it is for.
  const found = await mcp('get_media', { projectId, scope: 'library', query: '离别' });
  assert.deepEqual(found.library.items.map(it => it.id), ['builtin-bgm-piano']);
  assert.deepEqual((await mcp('get_media', { projectId, scope: 'library', query: '古装短剧' })).library.items.map(it => it.id), ['builtin-bgm-guofeng']);

  const planned = await mcp('compose_episode', { projectId, episode: 1, action: 'plan_cut', save: true });
  const cues = planned.cutPlan.shots.map(s => (s.sfxCues ?? []).map(c => [c.sfx, c.volume]));
  assert.deepEqual(cues, [[['builtin-sfx-thunder', 0.55]], [['builtin-sfx-message', 0.5]]], '雨声留给环境音，关门声没有合成音可配');
  assert.equal(planned.cutPlan.summary.matchedSfxCount, 2);

  const composed = await mcp('compose_episode', { projectId, episode: 1, mode: 'final', bgm: 'builtin-bgm-piano', wait: 90 });
  assert.equal(composed.render.state, 'done', composed.render.error?.message);
  assert.equal(composed.media.inputs.sfxApplied, 2);
  assert.equal(composed.media.inputs.bgm.name, '旧信 · 抒情钢琴');
  assert.deepEqual(fs.readdirSync(cache).sort(), ['bgm-guofeng', 'bgm-piano', 'sfx-message', 'sfx-thunder'].map(n => `builtin-${n}.r${BUILTIN_AUDIO_REV}.wav`));
  const mixed = await probe(path.join(work, 'drama', composed.media.file));
  assert.ok(mixed.audio && Math.abs(mixed.duration - 8) < 0.6, JSON.stringify(mixed));
});

test('纯剪辑项目直接按种类名使用新音效和新配乐风格，未知种类仍被拒绝', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-stock-edit-')));
  const svc = await startService({ home: path.join(root, 'home'), port: 0 });
  t.after(async () => { await svc.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('stock-edit');
  let id = 0;
  const mcp = async (name, args) => {
    const body = await (await fetch(svc.url + '/mcp', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })
    })).json();
    if (body.error || body.result.isError) throw new Error(JSON.stringify(body.error ?? body.result.structuredContent));
    return body.result.structuredContent;
  };
  const clip = path.join(root, 'silent.mp4');
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=180x320:r=24:d=6', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=6',
    '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip]);
  const { projectId } = await mcp('manage_project', { action: 'create', mode: 'edit', title: '内置音效剪辑', path: path.join(root, 'edit') });
  const edit = (cutPlan, revision) => mcp('compose_episode', { projectId, episode: 1, action: 'edit', ...(revision != null ? { revision } : {}), cutPlan });
  const imported = await edit({ op: 'import', sources: [clip] }, 0);
  await assert.rejects(edit({ op: 'patch', changes: [{ op: 'settings', sfxCues: [{ kind: 'laser', at: 1 }] }] }, imported.revision), /beep|countdown/);
  await assert.rejects(edit({ op: 'score', style: 'jazz', bpm: 100, seed: 1 }, imported.revision), /guofeng/);

  const patched = await edit({ op: 'patch', changes: [{ op: 'settings', sfxCues: [
    { kind: 'countdown', at: 0.5 }, { kind: 'braam', at: 4.3, duration: 1.5 }
  ] }] }, imported.revision);
  assert.deepEqual(patched.plan.sfxCues.map(c => c.kind), ['countdown', 'braam']);
  const started = await edit({ op: 'render', mode: 'preview' }, patched.revision);
  let state = started;
  for (let i = 0; i < 20 && state.job?.state === 'running'; i++) state = await edit({ op: 'read', jobId: started.job.id, waitMs: 3000 });
  assert.equal(state.job?.state, 'done', JSON.stringify(state));
  const output = (await edit({ op: 'read' })).outputs.at(-1);
  assert.equal(output.sfxCount, 2);

  // The clip is silent, so the export's loud moments are exactly where the cues were placed.
  const pcm = (await run('ffmpeg', ['-v', 'error', '-i', path.join(root, 'edit', output.file), '-ac', '1', '-ar', '8000', '-f', 's16le', '-'])).stdout;
  const level = (start, end) => {
    let sum = 0;
    const from = Math.round(start * 8000), to = Math.min(pcm.length / 2, Math.round(end * 8000));
    for (let i = from; i < to; i++) sum += pcm.readInt16LE(i * 2) ** 2;
    return Math.sqrt(sum / Math.max(1, to - from)) / 32767;
  };
  for (const beep of [0.5, 1.5, 2.5]) assert.ok(level(beep + 0.02, beep + 0.1) > 20 * level(beep + 0.4, beep + 0.9) + 0.01, `第 ${beep} 秒的短哔`);
  assert.ok(level(3.55, 4) > 20 * level(4.12, 4.28) + 0.01, '第 3.5 秒的长哔');
  assert.ok(level(4.4, 5.4) > 0.03, '号角重音');
  assert.ok(level(0.05, 0.45) < 0.002, '打点之前保持安静');

  // Scoring runs as a job, like a render. When it finishes the new track is the timeline's music.
  const scoring = await edit({ op: 'score', style: 'guofeng', bpm: 80, seed: 4, volume: 0.4 }, patched.revision);
  let scored = scoring;
  for (let i = 0; i < 20 && scored.job?.state === 'running'; i++) scored = await edit({ op: 'read', jobId: scoring.job.id, waitMs: 3000 });
  assert.equal(scored.job?.state, 'done', JSON.stringify(scored.job));
  const after = await edit({ op: 'read' });
  const music = after.assets.find(asset => asset.id === after.plan.music);
  assert.match(music.name, /guofeng-80bpm/);
  assert.ok(Math.abs(music.duration - 6) < 0.05);
  assert.equal(after.plan.volume, 0.4);
});
