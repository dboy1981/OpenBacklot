// 角色说明：性别年龄、按集取外貌、造型锁定词；设定检查 A10；动作戏做法只在动作戏里带入。
import test from 'node:test';
import assert from 'node:assert/strict';
import {genderOf,profileOf,appearanceForImage,appearanceFor,lockFor,mainEpisode,nameOf} from '../packages/production/characters.js';
import {inspectStage} from '../packages/production/stage-kits.js';
import {actionGuide,actionCoreGuide,fightGuide,actionNotes} from '../packages/production/quality-guide.js';
import {buildPrompt,describes} from '../packages/production/frame-prompt.js';

const wearFirst={type:'character',name:'沈知微',description:'外貌：女，27 岁。穿月白交领襦裙，外罩灰青色半臂，腰系素绢带，脚穿布履；杏眼，左眉尾一颗小痣，鹅蛋脸；深栗色长发挽成低髻。\n性格：沉稳。'};

test('出设定图的外貌：认人的特征排在穿戴前面，字数不够时先丢穿戴',()=>{
  const look=appearanceForImage(wearFirst,1,320);
  assert.ok(look.indexOf('左眉尾一颗小痣')<look.indexOf('月白交领襦裙'),look);
  assert.ok(look.startsWith('女，27 岁'),look);
  const short=appearanceForImage(wearFirst,1,40);
  assert.match(short,/小痣|低髻/);
  assert.doesNotMatch(look,/性格|沉稳/);
});

test('性别先看外貌开头，再看全文，分不出时看调用方给的大纲定位',()=>{
  assert.equal(genderOf(wearFirst),'女性');
  const vague={type:'character',name:'阿青',description:'外貌：27 岁，长发'};
  assert.equal(genderOf(vague),'');
  const outline={characters:[{name:'阿青',role:'女主',description:'渔家姑娘'}]};
  assert.equal(genderOf(vague,outline),'女性');
  assert.equal(genderOf(vague,JSON.stringify(outline)),'女性','存库的 JSON 文本也认');
  assert.equal(nameOf(vague,outline),'阿青（女性，27 岁）');
  assert.equal(profileOf({type:'character',name:'小宝',description:'外貌：男，8 岁'}).text,'男性，8 岁，儿童');
});

test('按集取外貌和造型锁定词：后几集才换的衣服不提前出现',()=>{
  const hero={type:'character',name:'林夏',description:'外貌：女，25 岁，短发。穿蓝色工装。第 3 集起换黑色风衣。\n锁定词：蓝色工装，白球鞋；第 3 集起：黑色风衣，短靴'};
  assert.doesNotMatch(appearanceFor(hero,1),/黑色风衣/);
  assert.match(appearanceFor(hero,3),/黑色风衣/);
  assert.equal(lockFor(hero,1),'蓝色工装，白球鞋');
  assert.match(lockFor(hero,4),/黑色风衣/);
  assert.equal(mainEpisode(hero,10),3,'全剧穿得最久的是第 3 集起那一套');
});

test('外貌只写了身形和穿戴的角色，设定检查提醒补认脸的特征',()=>{
  const assets=[
    {id:1,type:'character',name:'甲',description:'外貌：男，25 岁，方脸，浓眉，短发；穿青布短打。',status:'approved'},
    {id:2,type:'character',name:'丙',description:'外貌：男，40 岁，身形魁梧；穿灰色长衫，腰系黑布带。',status:'approved'},
  ];
  const found=inspectStage('assets',{assets,episodes:[]}).findings.filter(f=>f.id==='A10');
  assert.equal(found.length,1);
  assert.match(found[0].detail,/丙/);
  assert.equal(found[0].level,'warn');
});

test('首帧提示词：主体、造型锁定词和参考图都按设定库带入',()=>{
  const assets=[
    {id:1,type:'character',name:'林夏',description:'外貌：女，25 岁，短发。\n锁定词：蓝色工装，白球鞋',status:'approved',image_file:'1/a.png'},
    {id:2,type:'scene',name:'客厅',description:'米色沙发居中，左侧窗光',status:'approved',image_file:'1/s.png'},
  ];
  const shot={scene:'客厅',characters:['林夏'],framing:'中景',image_prompt:'林夏坐在沙发右侧'};
  const {prompt,references}=buildPrompt(shot,assets,1);
  assert.deepEqual(references.map(r=>r.name),['林夏','客厅']);
  assert.match(prompt,/林夏的造型：蓝色工装，白球鞋/);
  assert.match(prompt,/画面的主体是林夏（女性，25 岁）一个人/);
  assert.notEqual(describes(shot),describes({...shot,prop_refs:['茶杯']}),'改了首帧道具，旧首帧就过时');
});

test('打斗做法只在动作戏里带入，接戏和交付约束每次都带', () => {
  const quiet = actionNotes('家庭', '母亲阻止女儿拆信', '△ 女儿捏住信封的封口，抬眼看母亲。');
  assert.ok(actionCoreGuide.every(line => quiet.includes(line)));
  assert.ok(fightGuide.every(line => !quiet.includes(line)));
  for (const text of ['擂台上两人对决', '△ 陆衡横刀扫向沈知微', '武侠', '△ 他一脚踢开木门，追赶黑衣人']) {
    const notes = actionNotes(undefined, text);
    assert.ok(fightGuide.every(line => notes.includes(line)), text);
  }
  // MCP 写作指南仍拿到完整六条
  assert.equal(actionGuide.length, 6);
  assert.deepEqual([...actionGuide].sort(), [...actionCoreGuide, ...fightGuide].sort());
});
