import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { buildEpisodeEdit, splitClip, timelinePayload } from '../apps/workbench/episode-edit-model.js';
import { dialogueTargets, planEpisodeDirection } from '../apps/workbench/episode-direction.js';
import { validateCutPlan } from '../packages/production/cut-plan.js';
import { composeEpisodeMaster, inferAutoFoleyPsychoCues } from '../packages/media/compose.js';
import { run } from '../packages/media/tools.js';

const sources = [{ seq: 8, id: 'a', line: '别走！', duration: 3, alignment: {
  engine: 'ffmpeg-vad', speechRanges: [{ start: 0.2, end: 1.8 }] } }, { id: 'b', seq: 9, duration: 3 }];
const plan = buildEpisodeEdit({ sources, episode: 1 });
const instruction = '第8镜说完“别走”后停顿半秒再切，第9镜的脚步声提前0.3秒进来，整集自动混音';

test('小影按语音证据给出可单选的剪辑建议，不改输入或移动整镜原声', () => {
  const snapshot = structuredClone(plan);
  assert.deepEqual(dialogueTargets(instruction, 9), [8]);
  const result = planEpisodeDirection({ plan, sources, instruction });
  assert.deepEqual(result.warnings, []);
  assert.match(result.changes[0].label, /估算/);
  assert.deepEqual(plan, snapshot);
  const saved = validateCutPlan(timelinePayload(result.plan));
  assert.equal(saved.shots[0].out, 2.3);
  assert.equal(saved.shots[1].sfxCues[0].kind, 'foley_footsteps');
  assert.equal(saved.shots[1].sfxCues[0].offset, -0.3);
  assert.equal(saved.shots[1].audioLead, 0);
  assert.equal(saved.autoMix, true);
  const subset = planEpisodeDirection({ plan, sources, instruction, include: [1] });
  assert.equal(subset.plan.shots[0].out, 3);
  assert.equal(subset.plan.shots[1].sfxCues[0].offset, -0.3);
  splitClip(subset.plan, 1, 4.5);
  assert.equal(subset.plan.shots[1].sfxCues.length, 1);
  assert.equal(subset.plan.shots[2].sfxCues.length, 0);
  assert.match(planEpisodeDirection({ plan: subset.plan, sources, instruction: '第9镜变速为1.5倍' }).warnings[0], /分割/);
});

test('按播放时钟裁边和变速，拒绝错镜、无证据的引语、否定句和越界转场', () => {
  const proposed = planEpisodeDirection({ plan, sources, selected: 1, instruction: '第9镜变速为1.2倍，当前片段开头裁掉0.2秒，第9镜淡入0.4秒' });
  assert.deepEqual(proposed.warnings, []);
  assert.equal(proposed.plan.shots[1].in, 0.24);
  assert.deepEqual(proposed.plan.shots[1].transitionIn, { type: 'fade', duration: 0.4 });
  const bad = planEpisodeDirection({ plan, sources: sources.map(s => ({ ...s, alignment: null })),
    instruction: '第8镜说完“别走”后停顿0.5秒再切，第9镜说完“别走”后停半秒，第3镜变速为1.5倍，当前片段不要变速为1.2倍，第8镜淡入0.4秒，第9镜片尾裁掉3秒，第8镜脚步声提前半秒' });
  assert.equal(bad.warnings.length, 7);
  assert.deepEqual(bad.plan, plan);
  const word = planEpisodeDirection({ plan, sources: [{ ...sources[0], alignment: { engine: 'whisper-cli',
    speechRanges: [{ start: 0.1, end: 1 }], words: [{ word: '别走', start: 0.1, end: 1 }] } }, sources[1]], instruction: '第8镜说完“别走”后停半秒' });
  assert.equal(word.plan.shots[0].out, 1.5);
  assert.match(word.changes[0].label, /识别/);
});

test('FFmpeg 实测对白期间配乐与音效衰减，静音段恢复，脚步拟音独立入声', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-mix-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = name => path.join(root, name);
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=180x320:r=24:duration=3',
    '-f', 'lavfi', '-i', 'sine=frequency=450:duration=1.25:sample_rate=44100', '-af', 'volume=2,apad=whole_dur=3',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-ac', '2', file('shot.mp4')]);
  for (const hz of [880, 1250]) await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + hz + ':duration=3', file(hz + '.wav')]);
  const foley = inferAutoFoleyPsychoCues([{ action: '一串脚步声' }], [1.58], [1.2]);
  assert.equal(foley[0].kind, 'foley_footsteps');
  const stats = await composeEpisodeMaster({ segments: [file('shot.mp4')], durations: [3], shots: [{ line: '别走' }], autoMix: true,
    bgmTracks: [{ file: file('880.wav'), start: 0, volume: 0.6, fadeIn: 0.01, fadeOut: 0.01 }],
    sfxTracks: [{ file: file('1250.wav'), at: 0, volume: 0.6 }], psychoCues: foley, output: file('mix.mp4') });
  assert.deepEqual(stats.autoMix.ducked, ['bgm', 'sfx', 'psy']);
  assert.equal(stats.autoMix.foley, 1);
  await run('ffmpeg', ['-v', 'error', '-i', file('mix.mp4'), '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', file('pcm.raw')]);
  const bytes = fs.readFileSync(file('pcm.raw'));
  const amplitude = (hz, time) => {
    let re = 0, im = 0;
    for (let i = 0; i < 3200; i++) {
      const x = bytes.readFloatLE((Math.round(time * 16000) + i) * 4);
      const p = 2 * Math.PI * hz * i / 16000;
      re += x * Math.cos(p); im += x * Math.sin(p);
    }
    return Math.hypot(re, im) / 1600;
  };
  for (const hz of [880, 1250]) {
    const during = amplitude(hz, 0.65), after = amplitude(hz, 2.45);
    assert.ok(after > 0.025 && during < after * 0.75, JSON.stringify({ hz, during, after }));
  }
  assert.ok(amplitude(92, 1.7) > 0.005 && amplitude(92, 1.4) < 0.002, '脚步拟音应按指定时间进入，不得提前到片头');
});
