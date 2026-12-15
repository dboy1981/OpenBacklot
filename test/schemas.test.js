// Agent 交稿的结构核对与写作指南：示例都能通过，明显写错的稿子按位置报出来，整理后的值能直接交给规则检查。
import test from 'node:test';
import assert from 'node:assert/strict';
import {validate,KINDS,characterDescription} from '../packages/production/schemas.js';
import {writingGuide} from '../packages/production/guides.js';
import {inspectStage} from '../packages/production/stage-kits.js';
import {timeBudget} from '../packages/production/time-budget.js';
import {planFindings} from '../packages/production/scene-plan.js';

const errorAt=(result,path)=>result.ok===false && result.errors.some(e=>e.path===path);

test('每种稿子都有写作指南，示例按自己的结构通过核对',()=>{
  for (const kind of KINDS) {
    const guide=writingGuide(kind);
    assert.equal(guide.kind,kind);
    assert.ok(guide.title && guide.instructions.length>100,kind);
    assert.equal(guide.outputSchema.type,kind==='assets'?'array':'object',kind);
    const checked=validate(kind,guide.example);
    assert.equal(checked.ok,true,kind+'：'+JSON.stringify(checked.errors));
    assert.equal(checked.warnings,undefined,kind+'：'+JSON.stringify(checked.warnings));
  }
  assert.throws(()=>writingGuide('poem'),e=>e.code==='INVALID');
  assert.equal(validate('poem',{}).ok,false);
});

test('指南写明规则编号，给了项目时带上创作简报和动作戏做法',()=>{
  assert.ok(writingGuide('storyboard').rules.some(r=>r.id==='B28' && r.level==='warn'));
  // 正文只列阻断项，建议项随检查结果给出
  assert.match(writingGuide('storyboard').instructions,/阻断项：[^\n]*B11 台词逐字来自定稿剧本/);
  assert.doesNotMatch(writingGuide('storyboard').instructions,/D03 连续镜头景别/);
  assert.ok(writingGuide('episode').rules.some(r=>r.id==='S05'));
  assert.ok(writingGuide('shot_prompt').rules.some(r=>r.id==='G01') && writingGuide('shot_prompt').rules.some(r=>r.id==='P06'));
  assert.deepEqual(writingGuide('shot_expression').rules.map(r=>r.id),['B22']);
  const fight=writingGuide('episode',{project:{genre:'武侠',premise:'片长：60秒',episode_count:1},episodeNo:1});
  assert.match(fight.instructions,/片长：60 秒/);
  assert.match(fight.instructions,/出招—接触或闪避/);
  const quiet=writingGuide('episode',{project:{genre:'家庭',premise:'母亲阻止女儿拆信',episode_count:1},episodeNo:1});
  assert.doesNotMatch(quiet.instructions,/出招—接触或闪避/);
  // 改示例不影响下一次取到的示例。
  writingGuide('outline').example.logline='改掉';
  assert.notEqual(writingGuide('outline').example.logline,'改掉');
});

test('大纲：集数对不上、缺栏目、类型不对都按位置报出；集号按顺序重排',()=>{
  const {example}=writingGuide('outline');
  assert.ok(errorAt(validate('outline',example,{episodeCount:3}),'episodes'));
  const {hook,...missing}=example;
  assert.ok(errorAt(validate('outline',missing),'hook'));
  assert.ok(errorAt(validate('outline',{...example,selling_points:'卖点'}),'selling_points'));
  assert.ok(errorAt(validate('outline',{...example,episodes:[{...example.episodes[0],title:''}]}),'episodes[0].title'));
  const renumbered=validate('outline',{...example,episodes:[{...example.episodes[0],no:7},{...example.episodes[0],no:3}]});
  assert.deepEqual(renumbered.value.episodes.map(e=>e.no),[1,2]);
  assert.equal(validate('outline',null).errors[0].message,'应为对象');
});

test('设定库：拼出与原先一致的角色设定；缺角色、缺场景、重名、类型错都拒收；原先的 bible 对象也认',()=>{
  const {example}=writingGuide('assets');
  const checked=validate('assets',example);
  const lin=checked.value.find(a=>a.name==='林夏');
  assert.equal(lin.description,'外貌：女，27 岁，鹅蛋脸，左眉尾一颗小痣，齐肩深栗色短发；穿灰色针织衫、黑色直筒裤。\n锁定词：灰色针织衫，黑色直筒裤，白帆布鞋\n性格：嘴硬心软\n音色：女声，中低音，语速偏快\n口头禅：');
  assert.equal(checked.value[0].name,'整体画风');
  assert.ok(errorAt(validate('assets',example.filter(a=>a.type!=='scene')),''));
  assert.ok(errorAt(validate('assets',[...example,{type:'scene',name:'林夏',description:'重名'}]),'[5].name'));
  assert.ok(errorAt(validate('assets',[...example,{type:'monster',name:'怪',description:'x'}]),'[5].type'));
  assert.ok(errorAt(validate('assets',[{type:'character',name:'甲'}],{partial:true}),'[0].description'));
  assert.equal(validate('assets',[{type:'prop',name:'钥匙',description:'铜钥匙'}],{partial:true}).ok,true);
  const bible={style:'写实',characters:[{name:'甲',appearance:'男，30 岁，寸头',costume:'',personality:'稳',voice:'低',catchphrase:''}],scenes:[{name:'院中',description:'青砖小院'}],props:[]};
  const fromBible=validate('assets',bible);
  assert.deepEqual(fromBible.value.map(a=>[a.type,a.name]),[['style','整体画风'],['character','甲'],['scene','院中']]);
  assert.equal(fromBible.value[1].description,characterDescription(bible.characters[0]));
  assert.match(validate('assets',[...example.slice(0,1),{type:'character',name:'乙',description:'长发，青衫'},example[3]]).warnings[0].message,/识别不出性别/);
});

test('剧本原样保存；剧情状态表一起交时按同一套结构核对',()=>{
  const script='  【场景1】院中\r\n△甲推门。\n甲：走吧。\n';
  const checked=validate('episode',{title:' 第一集 ',script});
  assert.equal(checked.value.script,script,'剧本一个字符都不动');
  assert.equal(checked.value.title,'第一集');
  assert.equal(checked.value.summary,'');
  assert.ok(errorAt(validate('episode',{title:'x',script:'  '}),'script'));
  assert.ok(errorAt(validate('episode',{title:'x'}),'script'));
  const state=writingGuide('story_state').example;
  assert.deepEqual(validate('episode',{title:'x',script,narrative_state:state}).value.narrative_state,state);
  assert.ok(errorAt(validate('episode',{title:'x',script,narrative_state:{...state,beats:'很多'}}),'narrative_state.beats'));
  assert.ok(errorAt(validate('story_state',{...state,characters:[{name:'甲',goal:'走',knows:'全部',unaware:[]}]}),'characters[0].knows'));
  const conflict=validate('story_state',{...state,characters:[{name:'甲',goal:'走',knows:['信'],unaware:['信']}]},{assets:[{type:'character',name:'乙'}]});
  assert.equal(conflict.ok,true);
  assert.ok(conflict.warnings.some(w=>/同时标记知情与不知情/.test(w.message)) && conflict.warnings.some(w=>/不在设定库/.test(w.message)));
});

test('全场统筹：旧的三栏写法可交，人物重名、起止镜号颠倒拒收；整理后直接交给 scene-plan',()=>{
  const {example}=writingGuide('blocking');
  const checked=validate('blocking',example);
  assert.ok(Array.isArray(checked.value),'整理成 episodes.blocking 存的数组');
  assert.equal(validate('blocking',[{scene:'甲地',layout:'空地',characters:[{name:'甲',start:'站着',changes:'全程不变'}],props:''}]).ok,true);
  assert.ok(errorAt(validate('blocking',{scenes:[{scene:'甲地'}]}),'scenes[0].layout'));
  const dup={...example.scenes[0],characters:[example.scenes[0].characters[0],example.scenes[0].characters[0]]};
  assert.ok(errorAt(validate('blocking',[dup]),'scenes[0]'));
  assert.ok(errorAt(validate('blocking',[{...example.scenes[0],fromSeq:5,throughSeq:2}]),'scenes[0].fromSeq'));
  assert.ok(errorAt(validate('blocking',[{...example.scenes[0],fromSeq:'4'}]),'scenes[0].fromSeq'));
  assert.ok(errorAt(validate('blocking','不是统筹'),'scenes'));
  const board=validate('storyboard',writingGuide('storyboard').example).value.shots;
  assert.deepEqual(planFindings(checked.value,board).findings,[]);
});

test('分镜：补默认值、镜号按顺序；缺必填、时长越界、模板和声音方式写错都按位置报出；整理后的镜头能直接跑规则检查',()=>{
  const {example}=writingGuide('storyboard');
  const minimal={duration:5,scene:'客厅',characters:['林夏'],framing:'中景',camera:'固定',action:'林夏坐下。',image_prompt:'林夏站在沙发前'};
  const filled=validate('storyboard',[minimal]).value.shots[0];
  assert.deepEqual([filled.seq,filled.prop_refs,filled.line,filled.code_template,filled.reuse_of,filled.video_prompt],[1,[],'','',0,'']);
  assert.ok(errorAt(validate('storyboard',[{...minimal,duration:0}]),'shots[0].duration'));
  assert.ok(errorAt(validate('storyboard',[{...minimal,duration:'5'}]),'shots[0].duration'));
  const {scene,...noScene}=minimal;
  assert.ok(errorAt(validate('storyboard',[minimal,noScene]),'shots[1].scene'));
  assert.ok(errorAt(validate('storyboard',[{...minimal,code_template:'cartoon'}]),'shots[0].code_template'));
  assert.ok(errorAt(validate('storyboard',[{...minimal,speech_mode:'shout'}]),'shots[0].speech_mode'));
  assert.ok(errorAt(validate('storyboard',[{...minimal,first_frame_source:'previous'}]),'shots[0].first_frame_source'));
  assert.ok(errorAt(validate('storyboard',[{...minimal,characters:'林夏'}]),'shots[0].characters'));
  assert.ok(errorAt(validate('storyboard',[{...minimal,seq:2}]),'shots[0].seq'));
  assert.ok(errorAt(validate('storyboard',[{...minimal,video_prompt:'岩'.repeat(5001)}]),'shots[0].video_prompt'));
  assert.ok(validate('storyboard',[{...minimal,continuity_state:{timeline:'夜'}}]).errors.some(e=>e.path==='shots[0].continuity_state.before'),'嵌套的缺项指到具体字段');
  assert.ok(errorAt(validate('storyboard',{shots:[]}),'shots'));
  assert.match(validate('storyboard',[minimal],{assets:[{type:'scene',name:'院中'}]}).warnings[0].message,/不在设定库/);
  // 示例镜头配上示例设定库、示例剧本，分镜检查没有阻断，时长预算对得上场次。
  const assets=validate('assets',writingGuide('assets').example).value.map((a,i)=>({...a,id:i+1,status:'approved'}));
  const episode={no:1,...validate('episode',writingGuide('episode').example).value,blocking:validate('blocking',writingGuide('blocking').example).value};
  const shots=validate('storyboard',example).value.shots;
  const report=inspectStage('storyboard',{project:{premise:'',episode_count:1},episode,shots,assets});
  assert.deepEqual(report.findings.filter(f=>f.level==='block').map(f=>f.id),[]);
  assert.deepEqual(timeBudget(episode.script,shots).segments[0].shots,[1]);
});

test('视频提示词：起幅写回 image_prompt，镜尾超长截断；镜号重复、不在本集、空描述都拒收',()=>{
  const {example}=writingGuide('shot_prompt');
  const checked=validate('shot_prompt',example,{shots:[{seq:1}]});
  assert.equal(checked.value.prompts[0].image_prompt,example.prompts[0].first_frame);
  assert.equal(checked.value.prompts[0].first_frame,undefined);
  assert.equal(checked.value.prompts[0].no_face,false);
  assert.ok(errorAt(validate('shot_prompt',example,{shots:[{seq:2}]}),'prompts[0].seq'));
  assert.ok(errorAt(validate('shot_prompt',{prompts:[example.prompts[0],example.prompts[0]]}),'prompts[1].seq'));
  assert.ok(errorAt(validate('shot_prompt',{prompts:[{...example.prompts[0],video_prompt:' '}]}),'prompts[0].video_prompt'));
  assert.ok(errorAt(validate('shot_prompt',{prompts:[{seq:1}]}),'prompts[0].video_prompt'));
  assert.ok(errorAt(validate('shot_prompt',{prompts:[{...example.prompts[0],no_face:'否'}]}),'prompts[0].no_face'));
  const long=validate('shot_prompt',{seq:1,video_prompt:'甲站着。',end_state:'站'.repeat(130)});
  assert.equal(long.value.prompts[0].end_state.length,120);
  assert.match(long.warnings[0].message,/截断/);
  const batch='镜头1【全景】0–5秒：甲站着。\n镜头2【近景】5–10秒：甲回头。'+'岩'.repeat(5000);
  assert.match(validate('shot_prompt',{seq:1,video_prompt:batch}).errors[0].message,/连场提示词超过 5000 字/);
});

test('表现力四栏：只收四栏，每栏不超过 60 字，要指明镜头',()=>{
  const {example}=writingGuide('shot_expression');
  assert.deepEqual(validate('shot_expression',example,{shots:[{seq:1}]}).value,example);
  assert.ok(errorAt(validate('shot_expression',{shots:[{seq:1,light:'光'.repeat(61)}]}),'shots[0].light'));
  assert.ok(errorAt(validate('shot_expression',{shots:[{seq:1,action:'改动作'}]}),'shots[0].action'));
  assert.ok(errorAt(validate('shot_expression',{shots:[{light:'左侧窗光'}]}),'shots[0]'));
  assert.ok(errorAt(validate('shot_expression',{shots:[{seq:1}]}),'shots[0]'));
  assert.ok(errorAt(validate('shot_expression',{shots:[{seq:3,light:'左侧窗光'}]},{shots:[{seq:1}]}),'shots[0].seq'));
  assert.ok(errorAt(validate('shot_expression',{shots:[{seq:1,emotion:7}]}),'shots[0].emotion'));
  assert.ok(errorAt(validate('shot_expression',{shots:[]}),'shots'));
});
