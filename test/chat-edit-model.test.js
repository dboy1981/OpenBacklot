import test from 'node:test';
import assert from 'node:assert/strict';
import { proposeChatEdit, selectChatEdit, chatTimeline } from '../apps/service/chat-edit-model.js';
import { dialogueTargets } from '../apps/workbench/episode-direction.js';
import { generateAutoCutPlan, validateCutPlan, resolveTimelineClips } from '../packages/production/cut-plan.js';

const data = { episode: 3, storyboardRevision: 'sb', cutPlan: null, sources: [
  { id: 'a', seq: 8, scene: '车站', duration: 4, line: '别走！', videoId: 'v1', alignment: { engine: 'ffmpeg-vad', speechRanges: [{ start: 0.3, end: 2.25 }] } },
  { id: 'b', seq: 9, scene: '车站', duration: 3, videoId: 'v2' },
  { id: 'c', seq: 12, scene: '客厅', duration: 6, videoId: 'v3' }
] };

test('对话剪辑按勾选重算时间，卡片跨会话重放不影响原片和草稿', () => {
  const original = structuredClone(data);
  const result = proposeChatEdit({ data, instruction: '第8镜变速为1.5倍，第8镜开头裁掉半秒，第9镜的脚步声提前0.3秒进来，整集自动混音' });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.changes.length, 4);
  assert.equal(result.changes[3].before, '关闭');
  assert.equal(result.changes[3].after, '开启');
  assert.equal(result.changes[3].seq, null);
  assert.ok(result.changes.every(c => c.reason && c.label && c.before !== c.after));
  assert.equal(result.after.shots[0].in, 0.75);
  const stored = JSON.parse(JSON.stringify(result));
  assert.deepEqual(selectChatEdit(stored), result.after);
  assert.deepEqual(selectChatEdit(stored, []), result.before);
  const edit = selectChatEdit(stored, ['c2','c3']);
  assert.equal(edit.shots[0].in, 0.5);
  assert.equal(edit.shots[1].sfxCues[0].offset, -0.3);
  assert.equal(edit.autoMix, undefined);
  assert.equal(chatTimeline(edit, data)[1].start, 3.5);
  assert.throws(() => selectChatEdit(stored, ['c2','c2']), /勾选/);
  assert.throws(() => selectChatEdit(stored, ['bad']), /勾选/);
  assert.deepEqual(original, data);
  assert.deepEqual(stored, result);
});

test('多轮速度和停顿可单镜撤回，恢复原节奏保留音效及其他镜头', () => {
  const action = '第8镜停顿半秒，第9镜再快一点，第12镜慢20%，第12镜脚步声提前半秒';
  assert.deepEqual(dialogueTargets(action), [8]);
  const p = proposeChatEdit({ data, instruction: action });
  assert.deepEqual(p.warnings, []);
  assert.match(p.changes[0].reason, /估算/);
  assert.equal(p.after.shots[0].out, 2.75);
  assert.equal(p.after.shots[1].speed, 1.1);
  assert.equal(p.after.shots[2].speed, 0.8);
  const p2 = proposeChatEdit({ data, basePlan: p.after, instruction: '去掉第8镜的改动，第9镜再快一点，第12镜保留原来的节奏' });
  assert.deepEqual(p2.warnings, []);
  assert.equal(p2.after.shots[0].out, 4);
  assert.equal(p2.after.shots[1].speed, 1.21);
  assert.equal(p2.after.shots[2].speed, 1);
  assert.equal(p2.after.shots[2].sfxCues[0].offset, -0.5);
  const p3 = proposeChatEdit({ data, selectedSeq: 9, basePlan: p2.after, instruction: '当前片段恢复原速，第12镜撤销改动' });
  assert.deepEqual(p3.after.shots, p.before.shots);
});

test('对话剪辑按镜号重排并保留真实交叠时间，拒绝未定位对白和拆分歧义', () => {
  const result = proposeChatEdit({ data, instruction: '把第12镜移到第8镜前面，第8镜淡入0.4秒，第9镜停半秒，第8镜不要变速为2倍，第10镜快一点' });
  assert.equal(result.changes.length, 2);
  assert.equal(result.warnings.length, 3);
  assert.deepEqual(chatTimeline(result.after, data).map(s => [s.seq, s.start, s.end]), [[12,0,6],[8,5.6,9.6],[9,9.6,12.6]]);
  assert.throws(() => selectChatEdit(result, ['c2']), /首段/);
  const reverted = proposeChatEdit({ data, basePlan: result.after, instruction: '撤销第12镜的改动' });
  assert.deepEqual(reverted.after.shots.map(c => c.seq), [8, 9, 12]);
  assert.deepEqual(resolveTimelineClips(validateCutPlan(result.after), { shots: data.sources }).map(c => c.shot.id), ['c','a','b']);
  const split = structuredClone(result.before);
  split.shots.splice(1, 0, { ...split.shots[0], in: 2 });
  split.shots[0].out = 2;
  const skipped = proposeChatEdit({ data, basePlan: split, instruction: '第8镜放慢一点，第9镜调到1.4倍' });
  assert.match(skipped.warnings[0], /分割/);
  assert.deepEqual(skipped.before.shots.slice(0,2), skipped.after.shots.slice(0,2));
  assert.throws(() => proposeChatEdit({ data, basePlan: { ...split, storyboardRevision: 'old' } }), /分镜/);
  assert.throws(() => proposeChatEdit({ data, basePlan: { ...split, episode: 4 } }), /其他集/);
});

test('自动粗剪按检测范围提出修改，已有时间轴的手工入出点、排序和音乐保留', () => {
  const autoPlan = generateAutoCutPlan({ episode: data.episode, shots: data.sources });
  autoPlan.shots[1].in = 0.3;
  autoPlan.shots[1].out = 2.5;
  autoPlan.shots[1].note = '裁去黑帧';
  const p = proposeChatEdit({ data, autoPlan });
  const crop = p.changes.find(c => c.seq === 9 && c.label === '裁切首尾');
  assert.match(crop.reason,/黑帧/);
  assert.equal(p.after.shots[1].out, 2.5);
  assert.equal(p.after.autoMix, true);
  assert.equal(selectChatEdit(p, [crop.id]).autoMix, undefined);
  assert.deepEqual(selectChatEdit(p), p.after);
  const saved = structuredClone(p.before);
  saved.shots[1].in = 0.1;
  saved.shots.reverse();
  saved.bgmTracks = [{ bgm: 'own', start: 0, volume: 0.5 }];
  const p2 = proposeChatEdit({ data: { ...data, cutPlan: saved }, autoPlan });
  assert.deepEqual(p2.after.shots.map(c => c.seq), [12,9,8]);
  assert.equal(p2.after.shots[1].in, 0.1);
  assert.equal(p2.after.shots[1].out, 3);
  assert.deepEqual(p2.after.bgmTracks, saved.bgmTracks);
});
