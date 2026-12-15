import test from 'node:test';
import assert from 'node:assert/strict';
import { creativeContextFor, priorIssues, adjacentInScene } from '../apps/service/shot-context.js';

const person = { name:'林夏', posture:'坐', position:'桌左', costume:'灰衣', injury:'' };
const prop = { name:'信封·未拆', holder:'林夏', position:'右手' };
const scene = '客厅';
const continuity_state = {
  timeline:'清晨', cut_reason:'',
  before:{ characters:[person], props:[prop] },
  after:{ characters:[{...person,posture:'站'}],props:[{...prop,position:'左手'}] },
  changes:[{entity:'林夏',field:'posture',reason:'听到敲门'}, {entity:prop.name,field:'position',reason:'腾手开门'}]
};
const shot = {seq:4,scene,characters:['林夏'],prop_refs:[prop.name],continuity_state};
const assets = [
  {type:'character',name:'林夏',description:'女，黑发。',costume:'第1–2集灰衣；第3集起红衣'},
  {type:'prop',name:prop.name,description:'蓝色火漆'},
  {type:'character',name:'路人',description:'男，黄衣'}
];
const shots = [{seq:1,scene},{seq:2,scene:'街头'},{seq:3,scene,end_state:'坐在桌左'},shot,
  {seq:5,scene,image_prompt:'手碰门把',video_prompt:'不应拷贝整段提示词'}];
const context = options => creativeContextFor({episode:2,shot,shots,assets,...options});

test('回到同一地点按本次调度匹配，镜内起落、场初位置、画外人物和上集知情范围分开',()=>{
  const blocking = [{scene,layout:'第一次布局',characters:[]},
    {scene,layout:'窗朝南',props:'信在桌边',characters:[
      {name:'林夏',start:'门外',hands:'空手',changes:'走向桌边'},
      {name:'周衡',start:'门边',changes:'全程不变'}]}];
  const priorStory = {characters:[{name:'林夏',goal:'送信',knows:['地址'],unaware:['收件人']},{name:'路人',goal:'秘密'}]};
  const c = context({blocking,priorStory});
  assert.equal(c.layout,'窗朝南');
  assert.equal(c.cast[0].costume,'灰衣');
  assert.equal(c.cast[0].sceneStart.position,'门外');
  assert.deepEqual(c.cast[0].start,{posture:'坐',position:'桌左',costume:'灰衣'});
  assert.deepEqual(c.cast[0].end,{posture:'站'});
  assert.deepEqual(c.props,[{name:prop.name,start:{holder:'林夏',position:'右手'},end:{position:'左手'},description:'蓝色火漆'}]);
  assert.deepEqual(c.changes,continuity_state.changes);
  assert.deepEqual(c.offscreen,[{name:'周衡',sceneStart:'门边'}]);
  assert.deepEqual(c.previousEpisode,[priorStory.characters[0]]);
  assert.deepEqual(c.previousPlannedEnd,{seq:3,text:'坐在桌左'});
  assert.deepEqual(c.nextPlanned,{seq:5,opening:'手碰门把'});
  assert.doesNotMatch(JSON.stringify(c),/第一次布局|红衣|路人|秘密|整段提示词/);
  assert.equal(context({observed:{tailState:'已站起'}}).previousPlannedEnd,undefined);
});

test('跳时、跨场、隔镜或缺数据均不推断相邻镜头的动作',()=>{
  const jump = {...shot,continuity_state:{...continuity_state,cut_reason:'十年后'}};
  assert.equal(context({shot:jump}).previousPlannedEnd,undefined);
  assert.equal(adjacentInScene(shot,{seq:5,scene,continuity_state:{timeline:'傍晚'}}),false);
  assert.equal(adjacentInScene(shot,{seq:5,scene:'室外'}),false);
  assert.equal(adjacentInScene(shot,{seq:6,scene}),false);
  const empty = {seq:1,scene:'街角',characters:['路人']};
  assert.deepEqual(context({shot:empty,shots:[empty],assets:[]}),{scene:'街角'});
});

test('失败记录按版本最新复核去重，仅取采纳后仍匹配本镜的失败证据，重复项优先',()=>{
  const versions = Array.from({length:7},(_,i)=>({id:i+1,number:i+1,state:i===1?'accepted':'rejected'}));
  const fail = (media,check,evidence)=>({media,outcome:'fail',checks:{[check]:{conclusion:'fail',evidence},sound:{conclusion:'unverified',evidence:'未知'}}});
  const reviews = [fail(1,'visual','已解决'),fail(3,'action','不稳'),fail(3,'action','复核仍不稳'),
    fail(4,'action','右手漂移'),fail(5,'visual','已复核'),{media:5,outcome:'pass'},
    fail(6,'action','旧分镜'),fail(7,'visual','信封变色')];
  assert.deepEqual(priorIssues(versions,reviews,v=>v.id!==6),[
    {check:'action',count:2,take:4,evidence:'右手漂移'},{check:'visual',count:1,take:7,evidence:'信封变色'}
  ]);
});

test('大场面按 UTF-8 字节限制摘要，保留镜头接点与失败证据，不拆开人物名',()=>{
  const names = Array.from({length:100},(_,i)=>'演员'+i+'🎞️');
  const c = context({shot:{...shot,characters:names,action:'转身🎞️'.repeat(300)},
    assets:names.map(name=>({type:'character',name,description:'女，黑发。'.repeat(100)})),
    issues:[{check:'action',count:3,take:4,evidence:'走错方向'}]});
  assert.ok(Buffer.byteLength(JSON.stringify(c))<=2600);
  assert.equal(c.truncated,true);
  assert.equal(c.nextPlanned.seq,5);
  assert.equal(c.priorIssues[0].evidence,'走错方向');
  assert.ok(c.cast.length>0 && c.cast.length<100 && c.cast.every(p=>names.includes(p.name)));
  assert.doesNotMatch(JSON.stringify(c),/\uFFFD/);
});
