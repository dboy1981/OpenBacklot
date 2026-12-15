import test from 'node:test';
import assert from 'node:assert/strict';
import {actionGap,mentionsCompletedBeat} from '../apps/service/action-gap.js';
import {findBeatSource} from '../apps/service/take-rescue.js';
import {pilotRepair} from '../apps/service/director-pilot.js';
const shot = {action:'林夏垂眼看票，右手将票平放在木窗台上，松开手，抬眼望向窗外。', video_prompt:'手指松开并收回。'};
const review = (evidence,conclusion='fail')=>({outcome:'fail',checks:{action:{conclusion,evidence}}});
const evidence='约 2.17 秒票边触台，3.08 秒票贴平，4.50 秒抬眼。到 6.00 秒指尖仍压票，缺少分镜要求的松手收回。';

test('回放放票后漏松手的证据，只在分镜要求时加入收回',()=>{
  const gap=actionGap(shot,review(evidence));
  assert.equal(gap.beat,'松开手');
  assert.equal(gap.evidence,evidence);
  assert.match(gap.target,/指尖.*空隙.*收回/);
  assert.doesNotMatch(actionGap({...shot,video_prompt:''},review(evidence)).target,/收回/);
  assert.equal(actionGap({action:'她看票，不松开手。'},review(evidence)),null);
  assert.equal(actionGap({action:'她看票，放下。'},review(evidence)),null);
});
test('待核验、否定、无关文字和多义动作不触发修正',()=>{
  for (const text of ['5 秒没有缺少松手','6 秒没有松手失败','未见异常','6 秒松手后抬眼过慢','缺少松手，缺少抬眼望向窗外','6 秒缺少灯光，随后松手'])
    assert.equal(actionGap(shot,review(text)),null,text);
  for (const c of ['pass','unverified','not_applicable']) assert.equal(actionGap(shot,review(evidence,c)),null);
  assert.equal(actionGap(shot,{...review(evidence),outcome:'pending'}),null);
  assert.equal(actionGap(shot,{outcome:'fail',note:evidence}),null);
});
test('导演模式不会因为同时提到冻帧就自动裁掉缺失动作',()=>{
  const media={id:'v',state:'candidate',inputs:{shotInputs:shot}};
  const project={media:{getMedia:()=>media,listSlot:()=>({versions:[media]})}};
  assert.equal(pilotRepair(project,{spec:{directorPilot:true}},{...review(evidence),media:'v',note:'末尾冻帧'}),null);
});


test('筛选漏拍动作时排除否定、猜测和准备姿势',()=>{
  const gap=actionGap(shot,review(evidence));
  for (const s of ['已松开手，手指收回','松手动作完整','指尖已离开车票'])
    assert.ok(mentionsCompletedBeat(gap,s),s);
  for (const s of ['没有松手','还未松手','即将松手','准备松手','松手之前','松手前手稳','可能已松手','缺少松手','松手失败','松开手了吗？'])
    assert.equal(mentionsCompletedBeat(gap,s),false,s);
  assert.ok(mentionsCompletedBeat({beat:'转身走出画面'},'已转身走出画面'));
  assert.equal(mentionsCompletedBeat({beat:'转身走出画面'},'转身走出画面前'),false);
});

test('按当前镜全部标记找一段，手工标记优先，不用旧分镜、冲突审片、同文件或越界标记',()=>{
  const gap=actionGap(shot,review(evidence));
  const mark={start:1,end:2,evidence:'手指松开后收回'};
  const r={outcome:'fail',footage:{duration:5},checks:{action:{conclusion:'pass'}},highlights:[mark]};
  const v=n=>({id:'v'+n,number:n,current:true,digest:'d'+n,state:'candidate',reviews:[r]});
  const current=v(10),manual={...v(1),usableRanges:[mark]};
  const find=(versions,slot={})=>findBeatSource({versions:[...versions,current],...slot},current,gap);
  assert.equal(find([manual,...Array.from({length:8},(_,i)=>v(i+2))]).mediaId,'v1');
  assert.equal(find([v(1),v(2)]).mediaId,'v2');
  for (const changes of [{current:false},{current:null},{submitted:true},{digest:current.digest},{state:'rejected'},
    {usableRanges:[{...mark,evidence:'准备松手'}]},{usableRanges:[{...mark,end:7}]},{reviews:[]},
    {reviews:[r,{...r,checks:{action:{conclusion:'fail'}}}]},{reviews:[{...r,findings:[{level:'block'}]}]},
    {reviews:[{...r,outcome:'pending'}]}]) assert.equal(find([{...v(2),...changes}]),null);
  assert.equal(find([manual],{generations:[{state:'submitted'}]}),null);
});
