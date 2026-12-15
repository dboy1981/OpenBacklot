import test from 'node:test';
import assert from 'node:assert/strict';
import { versionMatchesShot, shotBindingMark } from '../apps/service/shot-refs.js';

const shot = { id: 's1', seq: 1, duration: 4, scene: '悬崖边', characters: [], action: 'Jack 指着坡下', video_prompt: 'Jack 指着坡下喊话。' };
const oldTake = { inputs: { use: 'voice', fingerprint: 'old-fingerprint', shotInputs: { ...shot, action: '旧稿里的三个画面', video_prompt: '旧稿' } } };

test('作者采纳时对照过当前分镜的成片算数，这一镜再改就失效', () => {
  assert.equal(versionMatchesShot(null, shot, oldTake), false);
  const accepted = { ...oldTake, decision: { verdict: 'accepted', note: '用户对话确认：可以 ' + shotBindingMark(shot) } };
  assert.equal(versionMatchesShot(null, shot, accepted), true);
  assert.equal(versionMatchesShot(null, { ...shot, video_prompt: 'Jack 指着坡下喊话，守卫回头。' }, accepted), false);
  const rejected = { ...oldTake, decision: { verdict: 'rejected', note: shotBindingMark(shot) } };
  assert.equal(versionMatchesShot(null, shot, rejected), false);
});
