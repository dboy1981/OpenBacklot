// 审核工具包：同一套判退条件、按读数判定机器规则、阻断须写明依据。
import test from 'node:test';
import assert from 'node:assert/strict';
import {playbook,judge,enforceMachineGate,rubricText,dialogueAgreement,shotReviewContext,MACHINE_RULES,REVIEW_KIT_VERSION} from '../packages/production/review-kit.js';
import {enforceStageGate} from '../packages/production/stage-kits.js';

test('规则手册对所有审核方给同一套判退条件，能力只限制可下的结论',()=>{
  const reader=playbook('shot',{image:true}), full=playbook('shot',{image:true,audio:true,video:true});
  assert.equal(reader.version,REVIEW_KIT_VERSION);
  for (const key of ['visual','action','continuity','pacing','sound']) {
    assert.deepEqual(reader.checks[key].failWhen,full.checks[key].failWhen);
    assert.deepEqual(reader.checks[key].look,full.checks[key].look);
  }
  assert.equal(reader.checks.pacing.useMethod,'dense_frames');
  assert.equal(reader.checks.sound.useMethod,'transcript');
  assert.match(reader.checks.pacing.passRequires,/fps≥8/);
  assert.ok(reader.checks.sound.blindSpots);
  assert.equal(full.checks.pacing.useMethod,'playback');
  assert.equal(full.checks.sound.useMethod,'listening');
  assert.equal(full.checks.pacing.passRequires,undefined);
  assert.ok(reader.steps[3].recipes.some(r=>r.args.transcribe));
  assert.ok(full.steps[3].recipes.some(r=>r.args.operation==='audio'));
  assert.deepEqual(reader.machineRules,full.machineRules);
  assert.ok(rubricText('shot').includes(reader.checks.action.failWhen[0]));
  assert.ok(playbook('asset').checks.image.failWhen.length);
  assert.throws(()=>playbook('episode'),e=>e.code==='INVALID' && /kind/.test(e.message));
  assert.equal(new Set(MACHINE_RULES.map(r=>r.id)).size,MACHINE_RULES.length);
});

test('连场段内转镜免复核，普通单镜仍提示画面突变',()=>{
  const facts={duration:12,video:{sceneChanges:[3.875,9.042]},audio:null};
  const findings=video_prompt=>judge(facts,shotReviewContext(JSON.stringify({video_prompt,line:'走'}))).map(f=>f.id);
  const batch=findings('镜头1【全景】甲进门。镜头2【近景】甲开口。');
  assert.ok(!batch.includes('M12'));
  assert.ok(batch.includes('M05'));
  assert.ok(findings('全程一个镜头。').includes('M12'));
});

test('机器规则按读数判定黑场、静止、对白缺声与分辨率',()=>{
  // 原测试用 ffmpeg 生成测试片测量；这里直接给读数，只测判定。
  const context=shotReviewContext({characters:['甲'],action:'甲转身拔剑',duration:2,line:'走'});
  assert.equal(context.expectsMotion,true);
  assert.equal(shotReviewContext({characters:['甲'],action:'甲转身拔剑'},'代码镜头').expectsMotion,false);
  const report={video:{width:360,height:640,framesAnalyzed:48,duration:2,fps:24,blackIntervals:[[0,1.2]],freezeIntervals:[[0,1.9]]},audio:null};
  const ids=judge(report,context).map(f=>f.id);
  for (const id of ['M02','M04','M05','M13']) assert.ok(ids.includes(id),id);
  assert.ok(judge({video:{width:0}},{kind:'asset'}).some(f=>f.id==='M01' && f.level==='block'));
});

test('服务器转写与分镜原句的吻合度：容忍个别错字，识别明显不符',()=>{
  assert.equal(dialogueAgreement('',''),1);
  assert.ok(dialogueAgreement('我们走吧，天快亮了。','我们走吧天快亮啦')>0.8);
  assert.ok(dialogueAgreement('我们走吧，天快亮了。','完全不同的话')<0.3);
  assert.ok(dialogueAgreement("Don't let go!",'dont let go')>0.9);
});

test('对白核对按语序匹配，漏读、添加否定词或颠倒主宾不能过关',()=>{
  for (const [line, heard] of [
    ['我不爱你', '我爱你'], ['我不爱你', '你不爱我'], ['我爱你', '我不爱你'],
    ['我不想和你回去', '我想和你回去'], ['别松手', '松手'],
    ["Don't let go!", 'Let go'], ['I love you', 'You love me'],
    ['我们回去吧', '回去'], ['回家', ''],
  ]) assert.ok(dialogueAgreement(line, heard) < 0.6, line + ' / ' + heard);
  assert.ok(dialogueAgreement('我不爱你', '嗯，我不爱你啊。') >= 0.6);
  assert.ok(dialogueAgreement('我们走吧天快亮了', '嗯我们走啊，天快亮了呀') >= 0.6);
  assert.ok(dialogueAgreement('我不爱你', '我、不，爱，你。') === 1);
  assert.equal(dialogueAgreement('呀'.repeat(20000), '呀'.repeat(20000)), 1);
  assert.equal(dialogueAgreement('呀'.repeat(20000), '啊'.repeat(20000)), 0);
});

test('阻断项须逐条写明依据才能批准',()=>{
  const stored={findings:[{id:'M02',level:'block',detail:'黑场占 96%'},{id:'M13',level:'warn',detail:'短边低'}]};
  assert.throws(()=>enforceMachineGate(stored),/机器初检阻断.*M02/);
  assert.throws(()=>enforceMachineGate(stored,{M02:'剧本要求'}),/M02/);
  assert.deepEqual(enforceMachineGate(stored,{M02:'剧本第三场写明全黑转场两秒'}),{M02:'剧本第三场写明全黑转场两秒'});
  assert.equal(enforceMachineGate({findings:[stored.findings[1]]}),null);
});

test('送审和验片的阻断：理由写够十个字才能越过，提示里说明不适用也算理由',()=>{
  const report={findings:[{id:'B11',level:'block',seq:3,detail:'同地点连续对白被判为换场'},{id:'B21',level:'warn',detail:'建议'}]};
  assert.throws(()=>enforceStageGate(report,{}),/不适用、或确属作者要求/);
  assert.throws(()=>enforceStageGate(report,{B11:'不适用'}),/B11/);
  assert.deepEqual(enforceStageGate(report,{B11:'这两镜是同一地点的连续对白，不是换场'}),{B11:'这两镜是同一地点的连续对白，不是换场'});
  assert.equal(enforceStageGate({findings:[{id:'B21',level:'warn'}]},{}),null);
  assert.throws(()=>enforceMachineGate({findings:[{id:'M2',level:'block',detail:'黑场 1.2 秒'}]},{}),/不适用时/);
});
