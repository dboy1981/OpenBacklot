import test from 'node:test';
import assert from 'node:assert/strict';
import {failedTakes, previzTrigger} from '../apps/service/take-failures.js';

const rejected = (id, note = '') => ({id, number: id, state: 'rejected', decision: {verdict: 'rejected', note}});
const policy = {videoMode: 'on_failure', spatialFailThreshold: 2};

test('拍坏的次数：退回和验片不通过都算，采纳之后重新计', () => {
  const versions = [rejected(1), {id: 2, number: 2, state: 'candidate'}, rejected(3)];
  assert.equal(failedTakes(versions, [{media: 2, outcome: 'fail', note: '', checks: {}}]).length, 3);
  const afterAccept = [rejected(1), {id: 2, number: 2, state: 'superseded', decision: {verdict: 'accepted'}}, rejected(3)];
  assert.equal(failedTakes(afterAccept).length, 1);
});

test('多人镜头退回两次就建议白模；单人镜头要理由里提到空间问题；关闭后不提', () => {
  const two = [rejected(1, '打斗很假'), rejected(2, '表情木')];
  assert.equal(previzTrigger({versions: two, complex: true, policy}).triggered, true);
  assert.equal(previzTrigger({versions: two, complex: false, policy}).triggered, false);
  assert.equal(previzTrigger({versions: [rejected(1, '站位错'), rejected(2, '左右反了')], complex: false, policy}).triggered, true);
  assert.equal(previzTrigger({versions: two, complex: true, policy: {...policy, videoMode: 'disabled'}}).triggered, false);
  assert.equal(previzTrigger({versions: [rejected(1)], complex: true, policy}).triggered, false);
});
