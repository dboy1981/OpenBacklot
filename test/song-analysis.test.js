import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { run as runMedia } from '../packages/media/tools.js';
import {
  analyzeSong, parseLrc, lyricUnits, alignLyricsToWords, buildLyricTimeline,
  checkCutsAgainstSong, songDigest
} from '../packages/media/song-analysis.js';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ob-song-'));
const BEAT = 60 / 128; // 0.46875s

// 42 秒合成曲：0–15s 只有高频镲片（前奏），15s 起底鼓进、每小节第一拍重音，30s 起再叠一层（能量再升）。
async function makeSong(file) {
  const expr = `(0.15*sin(2*PI*220*t)) + if(gte(t,15), (0.9+0.6*eq(mod(floor(t/${BEAT}),4),0))*exp(-30*mod(t,${BEAT}))*sin(2*PI*60*t), 0.25*exp(-60*mod(t,${BEAT}))*sin(2*PI*3000*t)) + if(gte(t,30),0.4*sin(2*PI*440*t)*sin(2*PI*2*t),0)`;
  await runMedia('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `aevalsrc='${expr}':s=22050:d=42`, '-ac', '1', file]);
}

test('LRC 解析：多时间标签、offset、逐字标签与元信息行', () => {
  const lines = parseLrc('[ti:测试]\n[offset:500]\n[00:12.50][01:02.00]副歌<00:12.80>重复\n[00:05.00]第一句');
  assert.deepEqual(lines.map(l => [l.start, l.text]), [[4.5, '第一句'], [12, '副歌重复'], [61.5, '副歌重复']]);
  assert.equal(parseLrc('普通歌词\n没有时间'), null);
});

test('歌词单元：中文按字、英文按词、去标点', () => {
  assert.deepEqual(lyricUnits('你好，World! ok'), ['你', '好', 'world', 'ok']);
});

test('已知歌词对齐识别结果：漏听的句子插值并标待核对', () => {
  const words = [
    { word: '月光', start: 10, end: 11 }, { word: '洒', start: 11, end: 11.5 }, { word: '满地', start: 11.5, end: 12.5 },
    { word: '我们', start: 20, end: 20.8 }, { word: '不', start: 20.8, end: 21 }, { word: '一样', start: 21, end: 22 }
  ];
  const tl = buildLyricTimeline({ lyrics: '月光洒满地\n（和声）啦啦啦\n我们不一样', asr: { engine: 'test', words }, duration: 40 });
  assert.equal(tl.source, 'aligned');
  const [a, b, c] = tl.lines;
  assert.equal(a.start, 10); assert.equal(a.end, 12.5); assert.equal(a.needsReview, false);
  assert.equal(c.start, 20); assert.equal(c.needsReview, false);
  assert.equal(b.needsReview, true);
  assert.ok(b.start >= 12.5 && b.end <= 20, '漏听句落在前后句之间');
  assert.match(b.reviewReason, /估/);
  // 直接对齐函数：匹配率
  const raw = alignLyricsToWords(['我们不一样'], words);
  assert.equal(raw[0].matchRate, 1);
});

test('无识别引擎的纯文本歌词：保留文本，标未打轴', () => {
  const tl = buildLyricTimeline({ lyrics: '第一句\n第二句', asr: null, duration: 30 });
  assert.equal(tl.source, 'untimed');
  assert.ok(tl.lines.every(l => l.start == null && l.needsReview));
});

test('合成曲：BPM、逐拍时间、强拍相位、段落与能量突升', async () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'song.mp3');
    await makeSong(file);
    const tl = await analyzeSong(file, { transcribe: 'never', lyrics: '[00:16.00]第一句\n[00:19.00]\n[00:22.50]第二句\n[00:31.00]副歌来了' });
    assert.ok(Math.abs(tl.tempo.bpm - 128) < 1.5, `BPM ${tl.tempo.bpm}`);
    // 每一拍与真实网格误差 < 50ms
    const maxErr = Math.max(...tl.beats.map(b => Math.abs(b.t - Math.round(b.t / BEAT) * BEAT)));
    assert.ok(maxErr < 0.05, `最大拍点误差 ${maxErr}`);
    // 底鼓段的强拍落在 15.0s（第 32 拍，4 的整数倍）
    const bar15 = tl.bars.find(b => Math.abs(b.start - 15) < 0.08);
    assert.ok(bar15, '15s 处应是小节起点（强拍）');
    // 15s 与 30s 有能量突升
    const jumps = tl.moments.filter(m => m.kind === 'energy_jump').map(m => m.t);
    assert.ok(jumps.some(t => Math.abs(t - 15) < 0.6), '15s 进鼓');
    assert.ok(jumps.some(t => Math.abs(t - 30) < 0.6), '30s 能量再升');
    // 最高能量段是副歌候选
    const last = tl.sections.at(-1);
    assert.equal(last.role, 'chorus_candidate');
    assert.equal(tl.lyrics.source, 'lrc');
    assert.ok(tl.moments.some(m => m.kind === 'vocal_in' && m.t === 16));
    assert.ok(tl.moments.some(m => m.kind === 'instrumental_gap' && m.t === 19 && m.end === 22.5), 'LRC 空白时间行标出句间留白');
    assert.equal(tl.lyrics.lines.length, 3, '空白行不算歌词');
    const digest = songDigest(tl);
    assert.match(digest, /BPM/);
    assert.match(digest, /副歌候选/);
    assert.match(digest, /第一句/);

    // 切点检查：4 拍一镜全部在拍上；故意偏 0.2s 的给出修正镜长
    const onGrid = Array.from({ length: 8 }, (_, i) => ({ seq: i + 1, duration: BEAT * 4 + (i === 0 ? 15 - BEAT * 4 : 0) }));
    const good = checkCutsAgainstSong(tl, onGrid);
    assert.equal(good.onBeatRate, 1);
    const bad = checkCutsAgainstSong(tl, [{ seq: 1, duration: 15.2 }, { seq: 2, duration: 5 }]);
    assert.equal(bad.cuts[0].onBeat, false);
    assert.ok(Math.abs(bad.cuts[0].suggestDuration - 15) < 0.06, `建议镜长 ${bad.cuts[0].suggestDuration}`);
    assert.ok(bad.sectionEntrances.length >= 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('服务闭环：analyze_song → 节拍核对音轨 → 分镜指南带音乐时间线 → 改歌词 → 检查切点', async () => {
  const dir = tmpDir();
  try {
    const ws = openWorkspace(path.join(dir, 'home'));
    const uc = createUseCases(ws);
    const user = { kind: 'user', actor: 'user:web', canApprove: true };
    const created = await uc.createProject({ title: 'MV 测试', path: path.join(dir, 'proj') }, user);
    const pid = created.projectId;
    const song = path.join(dir, 'proj', 'song.mp3');
    await makeSong(song);

    const res = await uc.manageProject({ action: 'analyze_song', projectId: pid, path: song, lyrics: '第一句\n第二句', transcribe: false, episode: 1 });
    assert.ok(Math.abs(res.tempo.bpm - 128) < 1.5);
    assert.equal(res.lyrics.source, 'untimed');
    assert.equal(res.lyrics.needsReview, 2);
    assert.ok(fs.existsSync(res.files.timeline));
    assert.ok(res.files.beatCheck && fs.existsSync(res.files.beatCheck), '生成节拍核对音轨');
    assert.ok(res.guidance.some(g => /LRC/.test(g)));

    // 用户改词并打轴
    const fixed = await uc.manageProject({ action: 'analyze_song', mode: 'correct_lyrics', projectId: pid, episode: 1,
      options: { lines: [{ index: 0, start: 16, end: 20 }, { index: 1, text: '第二句（改）', start: 24, end: 28 }] } });
    assert.equal(fixed.lyrics.needsReview, 0);
    assert.equal(fixed.lyrics.lines[1].text, '第二句（改）');
    assert.ok(fixed.moments.some(m => m.kind === 'vocal_in' && m.t === 16));

    // 分镜写作指南自动带上音乐时间线
    const guide = await uc.getWritingGuide({ kind: 'storyboard', projectId: pid, episode: 1 });
    assert.ok(guide.musicTimeline, '指南包含 musicTimeline');
    assert.match(guide.musicTimeline.timeline, /第二句（改）/);
    assert.ok(guide.musicTimeline.rules.some(r => /check_cuts/.test(r)));
    // 其他集回落到作品默认歌曲：本例只有第 1 集，第 2 集无
    const g2 = await uc.getWritingGuide({ kind: 'storyboard', projectId: pid, episode: 2 });
    assert.equal(g2.musicTimeline, undefined);

    // 第三个切点放在两拍正中，避免 MP3 解码的拍点偏差跨过 80 ms 判定边界。
    const shots = [15, 7.5, 7.5 + BEAT / 2, 12 - BEAT / 2].map(duration => ({ duration }));
    const check = await uc.manageProject({ action: 'analyze_song', mode: 'check_cuts', projectId: pid, episode: 1, options: { shots } });
    assert.equal(check.cutCount, 3);
    assert.equal(check.cuts[0].onBeat, true);
    assert.equal(check.cuts[1].onDownbeat, true);
    assert.deepEqual(check.offBeat.map(cut => cut.afterShot), [3]);

    const got = await uc.manageProject({ action: 'analyze_song', projectId: pid, episode: 1 });
    assert.equal(got.lyrics.lines.length, 2);
    await assert.rejects(uc.manageProject({ action: 'analyze_song', mode: 'nope', projectId: pid }), /mode/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
