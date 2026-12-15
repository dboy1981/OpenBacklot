import test from 'node:test';
import assert from 'node:assert/strict';
import {stagingAnchor} from '../apps/service/staging-frame.js';
import {h3VideoPrompt} from '../packages/production/model-prompt.js';

const shots = [
  {seq: 1, id: 'a', scene: '山路', scene_view: '全景'},
  {seq: 2, id: 'b', scene: '悬崖边', scene_view: '崖沿纵深全景'},
  {seq: 3, id: 'c', scene: '悬崖边', scene_view: '山路入口仰拍'},
  {seq: 4, id: 'd', scene: '悬崖边', scene_view: '崖沿纵深全景'},
];
const accepted = ids => shot => ids.includes(shot.id) ? {id: 'm-' + shot.id, file: shot.id + '.mp4'} : null;

test('站位参考：同场里优先取机位相同的已采纳成片，否则取紧挨着的上一条', () => {
  assert.equal(stagingAnchor(shots, shots[3], accepted(['b', 'c'])).shot.id, 'b');
  assert.equal(stagingAnchor(shots, shots[3], accepted(['c'])).shot.id, 'c');
  assert.equal(stagingAnchor(shots, shots[2], accepted(['b'])).shot.id, 'b');
});

test('站位参考：不跨场景，没有已采纳成片就不带', () => {
  assert.equal(stagingAnchor(shots, shots[1], accepted(['a'])), null);
  assert.equal(stagingAnchor(shots, shots[3], accepted([])), null);
});

test('H3 格式：站位帧只借站位和光线，道具图保留形状和颜色', () => {
  const prompt = h3VideoPrompt({body: 'Jack@图片1 上前一步。', shot: {framing: '中近景'}, references: [
    {name: 'Jack', role: 'portrait'}, {name: '石刀', role: 'prop'}, {name: '第 3 镜成片的最后一帧', role: 'staging'}]});
  assert.match(prompt, /<Picture 2>: 石刀\./);
  assert.match(prompt, /<Picture 3>: the last frame of the previous accepted shot/);
  assert.match(prompt, /<Picture 3>: partially_preserved - only the spatial layout/);
});

import {planFindings} from '../packages/production/scene-plan.js';

test('全场统筹：文字里写镜号、起止镜号和分镜对不上，都会被点出来', () => {
  const person = name => ({name, start: '站着', changes: '第2条之后退半步'});
  const board = [
    {seq: 1, scene: '悬崖边', characters: ['甲', '乙']}, {seq: 2, scene: '悬崖边', characters: ['甲', '乙']},
    {seq: 3, scene: '悬崖边', characters: ['甲', '乙']},
  ];
  const stale = [{scene: '悬崖边', fromSeq: 1, throughSeq: 2, layout: '崖沿前', characters: [person('甲'), person('乙')], coverage: '第2条拍侧面'}];
  const details = planFindings(stale, board).findings.map(f => f.detail).join('\n');
  assert.match(details, /写了镜号/);
  assert.match(details, /对不上/);
  const calm = name => ({name, start: '站着', changes: '摊牌之后退半步'});
  const fine = [{scene: '悬崖边', layout: '崖沿前', characters: [calm('甲'), calm('乙')], coverage: '镜2拍侧面'}];
  assert.doesNotMatch(planFindings(fine, board).findings.map(f => f.detail).join('\n'), /写了镜号|对不上/);
});

test('同名场景的跳时边界会截断站位回查，不能向前越界找相同机位',()=>{
  const cut = shots.map(s=>({...s,continuity_state:{timeline:s.seq===2?'昨天':'今天'}}));
  assert.equal(stagingAnchor(cut,cut[3],accepted(['b','c'])).shot.id,'c');
  assert.equal(stagingAnchor(cut,cut[3],accepted(['b'])),null);
  cut[3].continuity_state.cut_reason='时间跳转';
  assert.equal(stagingAnchor(cut,cut[3],accepted(['b','c'])),null);
});
