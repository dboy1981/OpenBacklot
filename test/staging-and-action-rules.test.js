import test from 'node:test';
import assert from 'node:assert/strict';
import {storyboardInstructions, shotPromptInstructions} from '../packages/production/storyboard-guide.js';
import {JUDGED_RULES} from '../packages/production/review-kit.js';

test('写作指南：站位、动作戏和配角反应的写法在分镜和提示词两个环节都能读到', () => {
  for (const text of [storyboardInstructions().join('\n'), shotPromptInstructions().join('\n')]) {
    assert.match(text, /【站位】[^\n]*不入画的也写/);
    assert.match(text, /【站位】[^\n]*先改统筹再开拍/);
    assert.match(text, /【动作戏】[^\n]*一条片只拍一个来回/);
    assert.match(text, /【动作戏】[^\n]*接触点不正面给特写/);
    assert.match(text, /【角色表演】[^\n]*一个人在一条里只演一种情绪/);
  }
});

test('验片清单：先对站位，再看接触、道具和配角反应', () => {
  assert.match(JUDGED_RULES.continuity.look.join('；'), /先对站位再看动作/);
  assert.match(JUDGED_RULES.continuity.failWhen.join('；'), /从画外跑进来/);
  assert.match(JUDGED_RULES.action.failWhen.join('；'), /顺着力的方向/);
  assert.match(JUDGED_RULES.action.failWhen.join('；'), /多出一件、换了手/);
  assert.match(JUDGED_RULES.visual.failWhen.join('；'), /配角对眼前发生的事没有任何反应/);
});

import {inspectStage} from '../packages/production/stage-kits.js';

