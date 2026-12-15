// 全场统筹：每镜在场、入画和画外的人，统筹与分镜对不上的地方，以及文字关的 T4。
import test from 'node:test';
import assert from 'node:assert/strict';
import {planEntries,shotContext,planFindings,describeScenePlan,SCENE_PLAN_INPUT,shiftPlanRanges,mapAfterDelete,mapAfterInsert,contextForShot} from '../packages/production/scene-plan.js';
import {shapeError} from '../packages/production/validate.js';
import {inspectStage} from '../packages/production/stage-kits.js';
import {previewGate,submitGate,contactPairs} from '../packages/production/shot-gates.js';

const who=(name,start,extra={})=>({name,start,facing:'头和胸朝崖外，腰腿朝平台内',support:'胸腹贴着崖顶岩面',hands:'右手抓着酋长右腕，左手空着',changes:'全程不变',...extra});
const cliff={scene:'悬崖平台',layout:'崖沿朝深渊，窄口在平台内侧',props:'石刀',beats:['阿烈右手吊住酋长','阿烈左手去够酋长夫人'],coverage:'握腕后拉交代父子；侧面局部交代母亲；反向镜头交代 Jack',
  characters:[who('阿烈','趴在崖沿'),who('酋长','吊在崖外',{facing:'面朝崖壁',support:'双脚悬空，只靠右腕',hands:'右腕被阿烈抓着，左手扒岩缝'}),
    who('酋长夫人','吊在崖外另一侧',{facing:'面朝崖壁',support:'双手扒着石棱',hands:'双手扒石棱'}),who('Jack','站在阿烈身后',{facing:'面朝崖外',support:'双脚站在平台',hands:'右手持石刀'})]};
const shots=[
  {seq:1,scene:'悬崖平台',characters:['阿烈','酋长'],image_prompt:'阿烈趴在崖沿，右手抓着酋长右腕',action:'阿烈趴着拉住酋长'},
  {seq:2,scene:'悬崖平台',characters:['阿烈','酋长夫人'],image_prompt:'阿烈跪在崖沿，左手伸向酋长夫人',action:'阿烈伸手'},
  {seq:3,scene:'山洞',characters:['Jack'],image_prompt:'Jack站在洞口',action:'Jack回头'},
  {seq:4,scene:'悬崖平台',characters:['Jack'],image_prompt:'Jack站在平台上',action:'Jack逼近'},
];

test('删镜、插镜、换序后，写了起止镜号的统筹跟着平移，没写镜号的不动',()=>{
  const ranged=[{...cliff,fromSeq:4,throughSeq:8},{scene:'山洞',layout:'洞口',characters:[],props:''}];
  const deleted=shiftPlanRanges(ranged,mapAfterDelete(3));
  assert.deepEqual([deleted[0].fromSeq,deleted[0].throughSeq],[3,7],'删掉前面的镜，整段后移');
  const inside=shiftPlanRanges([{...cliff,fromSeq:3,throughSeq:3}],mapAfterDelete(3));
  assert.equal(inside[0].fromSeq,undefined,'删掉的那一镜整段消失');
  assert.deepEqual([shiftPlanRanges(ranged,mapAfterDelete(6))[0].throughSeq],[7],'删掉区间里的一镜，终点缩短');
  const inserted=shiftPlanRanges(ranged,mapAfterInsert(2,2));
  assert.deepEqual([inserted[0].fromSeq,inserted[0].throughSeq],[6,10],'在区间前插入，整段后移');
  assert.equal(shiftPlanRanges(ranged,mapAfterInsert(9,1)),ranged,'插在区间之后不动');
  assert.equal(shiftPlanRanges(ranged,mapAfterDelete(6))[1].fromSeq,undefined,'没写镜号的条目保持原样');
  const moved=shiftPlanRanges([{...cliff,fromSeq:1,throughSeq:2}],old=>({1:2,2:3,3:1}[old]));
  assert.deepEqual([moved[0].fromSeq,moved[0].throughSeq],[2,3],'换序后起止镜号跟到原来那两镜的新位置');
});

test('旧调度只有三栏也能提交；新增栏目写进给 Agent 看的文字',()=>{
  assert.equal(shapeError({scenes:[{scene:'甲地',layout:'空地',characters:[{name:'甲',start:'站着',changes:'全程不变'}],props:''}]},SCENE_PLAN_INPUT),null);
  assert.match(shapeError({scenes:[{scene:'甲地'}]},SCENE_PLAN_INPUT),/缺少字段 layout/);
  const text=describeScenePlan([cliff]);
  assert.ok(text.includes('阿烈：开始时趴在崖沿；朝向：头和胸朝崖外，腰腿朝平台内；支撑：胸腹贴着崖顶岩面；双手：右手抓着酋长右腕，左手空着；变化：全程不变'));
  assert.ok(text.includes('事件进度：1. 阿烈右手吊住酋长 2. 阿烈左手去够酋长夫人'));
  assert.ok(text.includes('覆盖计划：握腕后拉'));
});

test('每镜分出入画和画外仍在场的人；同一场景再次出现时不沿用前一次的统筹',()=>{
  assert.deepEqual(planEntries([cliff],shots).map(e=>e?.scene || null),['悬崖平台','悬崖平台',null,null]);
  const context=shotContext([cliff],shots,1);
  assert.deepEqual(context.inFrame.map(c=>c.name),['阿烈','酋长夫人']);
  assert.deepEqual(context.offscreen.map(c=>c.name),['酋长','Jack']);
  assert.equal(context.offscreen[0].hands,'右腕被阿烈抓着，左手扒岩缝');
  assert.match(context.note,/仍在这场戏里/);
  assert.equal(shotContext([cliff],shots,2),null);
});

test('统筹缺场景、漏人、缺朝向，或镜头起幅与全程不变的姿态矛盾，都会指出',()=>{
  const none=planFindings([],shots);
  assert.equal(none.needed,true);
  assert.ok(none.findings.some(f=>f.kind==='coverage' && f.detail.includes('没有全场统筹')));
  const full=planFindings([cliff],shots).findings;
  // 第一次出现（镜 1–2）里没有一镜拍到 Jack：他后来出现在同名场景的另一次出现里，不算这一场交代过。
  assert.deepEqual(full.map(f=>[f.kind,f.seq]),[['coverage',0],['shot',2]]);
  assert.match(full[0].detail,/悬崖平台」（镜 1–2）的全场统筹登记了 Jack 在场/);
  assert.match(full[1].detail,/阿烈“趴在崖沿”且全程不变，这一镜的起幅却是“跪”/);
  const partial=planFindings([{...cliff,characters:cliff.characters.slice(0,2).map(({facing,...c})=>c)}],shots).findings;
  assert.ok(partial.some(f=>f.detail.includes('没有登记 酋长夫人')));
  assert.ok(partial.some(f=>f.detail.includes('还没写身体朝向')));
  const extra=planFindings([{...cliff,characters:[...cliff.characters,who('霸王龙','站在窄口')]}],shots).findings;
  assert.ok(extra.some(f=>/登记了 .*霸王龙 在场/.test(f.detail)));
});

test('环扣、扣腕算人与人的接触，扣住岩石不算',()=>{
  assert.deepEqual(contactPairs('阿烈右手仍扣酋长右腕',['阿烈','酋长']),['阿烈','酋长']);
  assert.deepEqual(contactPairs('近侧左手环扣酋长夫人@图片2仍举着的左腕',['阿烈','酋长夫人']),['酋长夫人']);
  assert.deepEqual(contactPairs('酋长夫人左手已经扣住上方石棱，阿烈看着',['阿烈','酋长夫人']),[]);
});

test('分镜检查报 B24、B25；有统筹的镜头文字关多出 T4 并带上全场状态，统筹改了要重核',()=>{
  const assets=['阿烈','酋长','酋长夫人','Jack'].map((name,i)=>({id:i+1,type:'character',name,description:'外貌：男，三十岁',status:'approved'}))
    .concat([{id:9,type:'scene',name:'悬崖平台',description:'灰黑崖顶',status:'approved'}]);
  const base={line:'',speaker:'',duration:5,framing:'中景',camera:'固定',source_excerpt:'阿烈抓住酋长。',video_prompt:''};
  const board=shots.filter(s=>s.scene==='悬崖平台').map((s,i)=>({...base,...s,seq:i+1,id:i+1}));
  const episode={no:1,script:'【场景1】悬崖平台\n△阿烈抓住酋长。',blocking:'[]'};
  let report=inspectStage('storyboard',{episode,shots:board,assets});
  assert.ok(report.findings.some(f=>f.id==='B24' && f.detail.includes('没有全场统筹')));
  assert.deepEqual(report.facts.scenePlan,{scenes:0,needed:true,tool:'get_blocking'});
  let preview=previewGate({episode,shots:board,assets},2,'text');
  assert.deepEqual(preview.checks.map(c=>c.id),['T2'],'没有统筹时只有接戏一项');
  const before=preview.fingerprint;

  const planned={...episode,blocking:JSON.stringify([cliff])};
  report=inspectStage('storyboard',{episode:planned,shots:board,assets});
  assert.ok(!report.findings.some(f=>f.id==='B24'));
  assert.deepEqual(report.findings.filter(f=>f.id==='B25').map(f=>f.seq),[2]);
  const input={episode:planned,shots:board,assets,blocking:planned.blocking};
  preview=previewGate(input,2,'text');
  assert.notEqual(preview.fingerprint,before,'补上统筹后文字关要重核');
  const t4=preview.checks.find(c=>c.id==='T4');
  assert.deepEqual(t4.sceneState.offscreen.map(c=>c.name),['酋长','Jack']);
  assert.equal(t4.mayAnswerNa,undefined);
  const answers={T2:{result:'pass',seen:'接上一镜趴姿'}};
  assert.throws(()=>submitGate(input,2,{gate:'text',fingerprint:preview.fingerprint,checks:answers}),/T4/);
  const done=submitGate(input,2,{gate:'text',fingerprint:preview.fingerprint,checks:{...answers,T4:{result:'fail',seen:'起幅写成跪，统筹是趴且全程不变'}}}).receipt;
  assert.deepEqual([done.verdict,done.failed],['fail',['T4']]);
  // 按镜号取上下文：统筹可以是存库的 JSON 文本。
  assert.deepEqual(contextForShot(planned.blocking,board,2).offscreen.map(c=>c.name),['酋长','Jack']);
  assert.equal(contextForShot('[]',board,2),null);
  assert.equal(contextForShot('坏的 JSON',board,2),null);
});

test('同一场景出现两次：按先后各对一条，没写的那次仍算没有统筹；也可用起止镜号指定',()=>{
  const again=[...shots,{seq:5,scene:'悬崖平台',characters:['Jack','阿岚'],image_prompt:'Jack站在平台上',action:'Jack转身'}];
  const later={...cliff,layout:'重生后的对决',characters:[who('Jack','站在崖沿'),who('阿岚','站在窄口')]};
  const first=planFindings([cliff],again);
  assert.deepEqual(planEntries([cliff],again).map(e=>e?.layout || null),[cliff.layout,cliff.layout,null,null,null]);
  assert.ok(first.findings.some(f=>f.kind==='coverage' && /悬崖平台」（镜 4–5）这场戏有 2 个人.*没有全场统筹/.test(f.detail)),'第二次出现单独提示缺统筹');
  assert.ok(!first.findings.some(f=>/没有登记/.test(f.detail)),'不拿第一次的名单去核第二次出现的人');
  assert.match(first.findings.find(f=>/镜 4–5/.test(f.detail)).fix,/fromSeq/);
  assert.deepEqual(planEntries([cliff,later],again).map(e=>e?.layout || null),[cliff.layout,cliff.layout,null,later.layout,later.layout]);
  // 只写第二次出现：用起止镜号指明，第一次出现保持没有统筹。
  assert.deepEqual(planEntries([{...later,fromSeq:4}],again).map(e=>e?.layout || null),[null,null,null,later.layout,later.layout]);
  assert.deepEqual(planEntries([{...later,fromSeq:4,throughSeq:5},cliff],again).map(e=>e?.layout || null),[cliff.layout,cliff.layout,null,later.layout,later.layout]);
  assert.equal(shapeError({scenes:[{...later,fromSeq:4,throughSeq:5}]},SCENE_PLAN_INPUT),null);
  assert.match(shapeError({scenes:[{...later,fromSeq:'4'}]},SCENE_PLAN_INPUT),/fromSeq 应为整数/);
  assert.match(describeScenePlan([{...later,fromSeq:4,throughSeq:5}]),/悬崖平台（镜 4–5）/);
});
