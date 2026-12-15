// 提示词里的声音符号：台词 {}、音效 <>。旧稿的引号照样认，发给视频模型前换成花括号。
import test from 'node:test';
import assert from 'node:assert/strict';
import { batchQuotes, bracedDialogue, withoutDialogue } from '../packages/production/scene-batch.js';
import { submissionBlockers, submissionMark, submissionGuide } from '../packages/production/shot-prompt-template.js';
import { storyboardBlockers } from '../packages/production/stage-kits.js';

const codes = (shot, options) => submissionBlockers(shot, options).map(issue => issue.code);

test('台词写进花括号：逐字核对、图号和指代词检查都不把花括号里的字当画面', () => {
  const shot = {characters:['林夏','周衡'], speaker:'林夏', line:'他不会来了，周衡。',
    video_prompt: submissionMark + '\n起幅：林夏@图片1 已经站在门厅的鞋柜旁，周衡@图片2 坐在楼梯口。林夏@图片1 抬起头说{他不会来了，周衡。}镜头停在林夏@图片1 的脸上直到结束，风吹着门帘。'};
  assert.deepEqual(codes(shot, {onscreen:true}), [], '台词里的“他”和没带图号的“周衡”不算');
  assert.deepEqual(codes({...shot, line:'他不会来了。'}, {onscreen:true}), ['SUBMISSION_LINE']);
  assert.match(submissionBlockers({...shot, line:'他不会来了。'}, {onscreen:true})[0].message, /花括号/);
  assert.match(submissionGuide, /台词用 \{\}，音效用 <>/);
});

test('音效写进尖括号：只听得见的角色不要求图号，画面里的仍要求', () => {
  const base = {characters:['林夏','周衡'], line:''};
  const heard = {...base, video_prompt: submissionMark + '\n林夏@图片1 蹲在鞋柜旁系鞋带，<周衡在楼上摔门>，林夏@图片1 的手停住。'};
  assert.deepEqual(codes(heard), []);
  const seen = {...base, video_prompt: submissionMark + '\n林夏@图片1 蹲在鞋柜旁，周衡走下楼梯。'};
  assert.deepEqual(codes(seen), ['SUBMISSION_TAG']);
});

test('连场台词从花括号和旧引号里都能取出，按剧本顺序核对', () => {
  const braces = submissionMark + '\n镜头1【近景】0–3秒：林夏@图片1 说{你来了。}\n镜头2【特写】3–6秒：林夏@图片1 低声说{坐吧。}\n【声音】只有林夏的声音。';
  const quotes = braces.replace('{你来了。}', '“你来了。”').replace('{坐吧。}', '「坐吧。」');
  assert.deepEqual(batchQuotes(braces), ['你来了。', '坐吧。']);
  assert.deepEqual(batchQuotes(quotes), ['你来了。', '坐吧。']);
  const script = '【场景1】门厅 · 夜 · 内\n林夏：你来了。\n△ 林夏让开半步。\n林夏：坐吧。';
  const shot = {seq:1, scene:'门厅', characters:['林夏'], speaker:'林夏', line:'你来了。 坐吧。', duration:6, action:'林夏让开半步。', video_prompt:braces};
  assert.ok(!storyboardBlockers([shot], [], script).some(issue => issue.id === 'B11'));
  assert.ok(storyboardBlockers([{...shot, video_prompt: braces.replace('{坐吧。}', '{请坐。}')}], [], script).some(issue => issue.id === 'B11'));
});

test('连场台词跨【场景N】：摘录本身跨场时按摘录核对，不跨场时仍报 B11', () => {
  const body = submissionMark + '\n镜头1【近景】0–3秒：Jack@图片1 说{Why would I?}\n镜头2【中景】3–6秒：Jack@图片1 喊{Your whole family dies today!}\n【声音】只有Jack的声音。';
  const script = '【场景1】悬崖平台\nJack：Why would I?\n△阿烈滑向崖外。\n\n【场景2】悬崖平台\n△Jack推人。\nJack：Your whole family dies today!';
  const shot = {seq:2, scene:'悬崖平台', characters:['Jack'], speaker:'Jack', line:'Why would I? Your whole family dies today!', duration:6, action:'Jack推人。', video_prompt:body};
  assert.ok(storyboardBlockers([shot], [], script).some(issue => issue.id === 'B11'), '没写明跨场的仍按场次断开');
  const spanning = {...shot, source_excerpt:'Jack：Why would I?\n△阿烈滑向崖外。\n\n【场景2】悬崖平台\n△Jack推人。\nJack：Your whole family dies today!'};
  assert.ok(!storyboardBlockers([spanning], [], script).some(issue => issue.id === 'B11'));
});

test('发给视频模型前，旧稿引号里的本镜台词换成花括号，别的引号不动', () => {
  const body = '林夏（图片1）指着墙上的“福”字说“你来了。”';
  assert.equal(bracedDialogue(body, '你来了。'), '林夏（图片1）指着墙上的“福”字说{你来了。}');
  assert.equal(bracedDialogue('林夏说{你来了。}', '你来了。'), '林夏说{你来了。}');
  assert.equal(withoutDialogue('甲说{抓紧}，乙喊“别松手”。', ''), '甲说，乙喊。');
});
