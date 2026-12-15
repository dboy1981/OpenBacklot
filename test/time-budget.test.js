// 按场时长预算、片长识别，以及角色是不是动物（决定定妆照怎么画、要不要写穿着）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {timeBudget, scriptScenes} from '../packages/production/time-budget.js';
import {creativeBrief} from '../packages/production/creative-brief.js';
import {isCreature, wearsClothes} from '../packages/production/characters.js';

test('片长：“约3分50秒”认成 230 秒，不是 3 到 50 的区间', () => {
  const runtime = (premise) => creativeBrief({premise, episode_count: 1}, 1).runtime;
  assert.deepEqual(runtime('全英文对白，单集约3分50秒，单镜不超过30秒。'), {min: 230, max: 230, from:'approximate', label: '约 230 秒'});
  assert.equal(runtime('每集1-2分钟').label, '60–120 秒');
  assert.equal(runtime('片长：90秒').label, '90 秒');
  assert.equal(runtime('单镜不超过30秒'), null, '单镜上限不是片长');
});

const SCRIPT = `【场景1】悬崖平台
△第一段｜命悬一线｜时长：20秒｜上一世
△阿烈趴在崖边抓住父亲的手腕。
阿烈：Father! Don't let go!
△Jack从后面抓住腰带。
Jack：Why would I?
【场景2】悬崖平台
△第二段｜亲手推人｜时长：20秒
Jack：Your whole family dies today! Your tribe is mine!
△一家三人坠下悬崖。
【场景3】山路
△第三段｜赶来｜时长：10秒
△山路另一端，团团闻着气味赶来，哼哼紧随其后。
`;

test('时长预算：原稿写明的段时长优先，跨场台词归到占得多的那场，没台词的镜头按地点和人物找场', () => {
  const scenes = scriptScenes(SCRIPT);
  assert.equal(scenes.length, 3);
  assert.equal(scenes[0].declared, 20);
  const shots = [
    {seq: 1, duration: 12, scene: '悬崖平台', characters: ['阿烈'], line: "Father! Don't let go!"},
    {seq: 2, duration: 15, scene: '悬崖平台', characters: ['Jack'], line: 'Why would I? Your whole family dies today! Your tribe is mine!'},
    {seq: 3, duration: 4, scene: '山路', characters: ['团团', '哼哼']},
  ];
  const r = timeBudget(SCRIPT, shots, {runtime: {min: 50, max: 50, label: '50 秒'}, maxSeconds: 15});
  assert.deepEqual(r.segments.map(s => s.shots), [[1], [2], [3]]);
  assert.deepEqual(r.segments.map(s => s.target), [20, 20, 10]);
  assert.equal(r.segments[0].verdict, '偏短', '12 秒对 20 秒预算，差 8 秒超过容差');
  assert.equal(r.segments[2].verdict, '偏短');
  assert.equal(r.episode.shotSeconds, 31);
  assert.equal(r.episode.verdict, '偏短');
  assert.ok(r.findings.some(f => f.where === '整集'));
});

test('时长预算：没写段时长时按场估计；剧本有场没分到镜头要报出来；台词说不完的镜头列进 tight', () => {
  const script = '【场景1】客厅\n△她推门进来。\n林夏：你怎么还在这里？我不是让你走了吗？\n【场景2】走廊\n△他追出去。\n';
  const r = timeBudget(script, [{seq: 1, duration: 3, scene: '客厅', characters: ['林夏'], line: '你怎么还在这里？我不是让你走了吗？'}]);
  assert.equal(r.segments[0].targetFrom, '按台词和动作估计');
  assert.equal(r.segments[0].verdict, '台词放不下');
  assert.equal(r.segments[1].verdict, '没有镜头');
  assert.equal(r.tight[0].seq, 1);
});

test('动物判断：按外貌第一句定物种，小野猪、穿背心的熊猫、戴骨冠的巨兽是动物，名字带龙的人和虎背熊腰的人是人', () => {
  const c = (name, look) => ({type: 'character', name, description: `外貌：${look}\n锁定词：x`});
  assert.equal(isCreature(c('哼哼', '小野猪，棕红短毛、黑色竖鬃，圆鼻，白色上弯獠牙')), true);
  assert.equal(isCreature(c('团团', '雌性幼年熊猫，圆脸大眼，深绿色背心、红白臂带、项链')), true, '身上有背心也还是熊猫');
  assert.equal(isCreature(c('魔兽巨王', '巨兽如山岳，黑鳞遍体，巨型骨冠')), true, '骨冠不把巨兽改判成人');
  assert.equal(isCreature(c('盘天应龙', '玄昭的非人法相。长角龙首')), true);
  assert.equal(isCreature(c('龙傲天', '男，25岁，黑袍')), false, '名字带龙的人');
  assert.equal(isCreature(c('丙寅', '男，外表约35岁，虎背熊腰')), false);
  assert.equal(isCreature(c('阿岚', '健美体型，红色高马尾，兽角发饰，灰褐兽皮上衣')), false, '马尾不是马');
  assert.equal(wearsClothes(c('团团', '雌性幼年熊猫，深绿色背心')), false, '动物身上的衣物按外观跟参考图走');
  assert.equal(wearsClothes({type: 'scene', name: '山路', description: ''}), false);
});
