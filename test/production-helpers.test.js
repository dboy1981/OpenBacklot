// 去掉数据库后改了参数的小模块：剧情状态、连续状态、重试、镜头输入、首帧指纹、预检。
import test from 'node:test';
import assert from 'node:assert/strict';
import {narrativeContext,narrativeView,scriptHash,validateNarrative,checkStateContinuity} from '../packages/production/story-state.js';
import {faceReviewRejected,retryableVideoFailure,MAX_VIDEO_ATTEMPTS} from '../packages/production/video-retry.js';
import {shotInputs} from '../packages/production/shot-inputs.js';
import {frameFingerprint} from '../packages/production/frame-verdict.js';
import {castContinuityIssues,cutRequirements} from '../packages/production/contact-continuity.js';
import {episodePreflight,assertPreflight,templateOf,shotBody} from '../packages/production/prompt-preflight.js';
import {shapeError} from '../packages/production/validate.js';

test('剧情状态：只取前一集和本集已确认、已通过且对应当前剧本的状态表',()=>{
  const state={characters:[],beats:[],open_threads:['信']};
  const ep=(no,extra={})=>({no,script:'剧本'+no,status:'approved',narrative_confirmed:1,narrative_state:JSON.stringify(state),narrative_hash:scriptHash('剧本'+no),...extra});
  const text=narrativeContext([ep(3),ep(1),ep(2),ep(4)],3);
  assert.deepEqual(text.split('\n').map(l=>l.slice(0,2)),['第2','第3']);
  assert.equal(narrativeContext([ep(2,{narrative_hash:'旧'}),ep(3,{status:'draft'})],3),'');
  assert.equal(narrativeView(ep(1,{narrative_hash:'旧'})).stale,true);
  assert.deepEqual(narrativeView({...ep(1),narrative_state:state}).data,state);
  assert.throws(()=>validateNarrative({characters:[]}),e=>e.code==='INVALID');
});

test('连续状态：首尾状态变了要写原因，同场同时间段的下一镜起幅要接上一镜镜尾',()=>{
  const frame=(posture)=>({characters:[{name:'甲',posture,position:'',costume:'',injury:''}],props:[]});
  const state=(before,after,changes=[])=>({timeline:'夜',cut_reason:'',before:frame(before),after:frame(after),changes});
  const issues=checkStateContinuity([{seq:1,scene:'院中',continuity_state:state('站','跪')},{seq:2,scene:'院中',continuity_state:state('站','站')}]);
  assert.match(issues[1][0],/缺少变化原因/);
  assert.match(issues[2][0],/与镜头1镜尾不一致/);
  assert.deepEqual(checkStateContinuity([{seq:1,scene:'院中',continuity_state:state('站','跪',[{entity:'甲',field:'posture',reason:'被推倒'}])}]),{});
});

test('视频失败：人脸拒收可换路重试，额度和内容审核不重试，限流和超时重试',()=>{
  assert.equal(MAX_VIDEO_ATTEMPTS,5);
  assert.equal(faceReviewRejected('The request may contain real person'),true);
  assert.equal(faceReviewRejected('余额不足'),false);
  assert.equal(retryableVideoFailure('rate limit exceeded'),true);
  assert.equal(retryableVideoFailure('content policy violation'),false);
  assert.equal(retryableVideoFailure('人脸审核未通过'),true);
});

test('镜头输入补默认值；首帧指纹随画面描述变化',()=>{
  const inputs=shotInputs({scene:'院中'});
  assert.deepEqual([inputs.characters,inputs.speech_mode,inputs.action],[[],'auto','']);
  assert.equal('scene_view' in inputs,false);
  const a=frameFingerprint({image_file:'1.png'},{image_prompt:'甲站着'});
  assert.equal(a,frameFingerprint({image_file:'1.png'},{image_prompt:'甲站着'}));
  assert.notEqual(a,frameFingerprint({image_file:'1.png'},{image_prompt:'甲坐着'}));
});

test('接触动作的参与者要在出镜名单里；同场接触镜要对照上一镜末帧',()=>{
  const assets=[{type:'character',name:'甲'},{type:'character',name:'乙'}];
  const shot={scene:'崖顶',characters:['甲'],action:'甲抓住乙的手腕。'};
  assert.match(castContinuityIssues(shot,assets)[0],/出镜名单缺少该角色/);
  assert.deepEqual(castContinuityIssues({...shot,characters:['甲','乙']},assets),[]);
  assert.equal(cutRequirements({...shot,characters:['甲','乙']},{scene:'崖顶',characters:['甲']}).comparePrevious,true);
  assert.equal(cutRequirements({scene:'崖顶',characters:['甲'],action:'甲看着远方。'},null),null);
});

test('整集预检：路线按服务层给的事实判断，阻断项抛 CONFLICT',()=>{
  const assets=[{type:'character',name:'甲'},{type:'scene',name:'院中'}];
  const shots=[{seq:1,scene:'院中',characters:['甲'],action:'甲站着。',duration:5,framing:'中景',camera:'固定'},
    {seq:2,scene:'院中',characters:[],action:'空镜',duration:3,framing:'全景',camera:'固定',code:true},
    {seq:3,scene:'院中',characters:['甲'],action:'甲坐下。',duration:5,framing:'中景',camera:'固定',videoStatus:'approved'}];
  const report=episodePreflight({script:''},shots,assets,{videoReady:false});
  assert.deepEqual(report.shots.map(s=>s.route),['model','code','existing']);
  assert.ok(report.shots[0].findings.some(f=>f.code==='VIDEO_CONFIG' && f.severity==='blocker'));
  assert.throws(()=>assertPreflight(report),e=>e.code==='CONFLICT' && /镜头 1/.test(e.message));
  assert.equal(assertPreflight(episodePreflight({script:''},shots,assets)),undefined);
  assert.equal(templateOf({characters:[],line:''}),'still');
  assert.equal(templateOf({characters:['甲'],code_template:'dialogue'}),'dialogue');
  assert.equal(shotBody({video_prompt:'甲站着。交付前复核本镜对白。'}),'甲站着。');
});

test('结构校验',()=>{
  assert.equal(shapeError({a:1},{type:'object',required:['b']}),'内容 缺少字段 b');
  assert.equal(shapeError([1],{type:'array',items:{type:'string'}}),'内容[0] 应为文本');
});
