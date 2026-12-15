// 出片前文字关：机器规则、逐项清单、提交核对。一集的镜头和判断记录都以普通对象传入。
import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectStage,stagePlaybook} from '../packages/production/stage-kits.js';
import {countBeats,contactPairs,previewGate,submitGate,GATE_CHECKS,coverageMismatches} from '../packages/production/shot-gates.js';
import {sameSetup} from '../packages/production/first-frame-plan.js';

const character=(id,name,description)=>({id,type:'character',name,description,status:'approved',image_file:'1/'+id+'.png'});
const assets=[
  character(1,'甲','外貌：男，二十五岁，短发，兽皮裙'),
  character(2,'乙','外貌：男，四十岁，长须，羽毛披肩'),
  {id:3,type:'scene',name:'悬崖',description:'灰黑崖顶平台',status:'approved'},
  {id:4,type:'scene',name:'谷底',description:'乱石滩',status:'approved'},
  character(5,'丙','外貌：男，三十岁，光头，灰色兽皮袍'),
  character(6,'丁','外貌：男，三十岁，光头，皮甲'),
];
const episode={no:1,script:'【场景1】悬崖\n△甲抓住乙。'};
const base={scene:'悬崖',characters:['甲','乙'],line:'',speaker:'',duration:5,framing:'全景',camera:'固定',source_excerpt:'甲抓住乙。'};
const shot=(seq,data)=>({seq,id:seq,...base,...data});
const first=shot(1,{duration:5,action:'甲停住。乙抓住甲的肩。乙后拉。乙猛推。甲坠下。',image_prompt:'崖外全景，甲趴在崖沿',video_prompt:'甲被乙抓住肩膀推下去'});
// 一集的文字关；seq 给了就只查那一镜。
const gate=(shots,seq,extra={})=>inspectStage('gate',{episode,shots,assets,seq,...extra});
const gateOf=(shots,seq,extra)=>gate(shots,seq,extra).facts.perShot[0];
const input=(shots,extra={})=>({episode,shots,assets,...extra});

test('手册列出机器规则和交给模型的清单：出片前只有文字关',()=>{
  const book=stagePlaybook('gate');
  assert.ok(!book.rules.some(r=>['G10','G12','G13'].includes(r.id)),'首帧图的机器规则随看图关一起下线');
  assert.match(book.gates.order,/只有文字关/);
  assert.deepEqual(Object.keys(book.gates.checks),['text']);
  assert.ok(!GATE_CHECKS.text.some(([id])=>id==='T5'),'T5 的内容已由提交稿机器检查逐条覆盖');
  assert.equal(book.gates.tools.render,undefined);
  assert.match(book.gates.reframe,/改取景/);
});

test('节拍按时间码或句数计数',()=>{
  assert.deepEqual(countBeats({video_prompt:'【Seedance提交稿】\n0–2秒：甲停住。2–5秒：甲扑出。',action:'一。二。三。四。'}),{beats:2,by:'timecode'});
  assert.deepEqual(countBeats({action:'起幅：甲趴着。甲停住。乙抓肩；甲滑脱。三人坠下。镜尾只剩乙。'}),{beats:4,by:'sentence'});
});

test('文字关的机器规则：节拍过密、名单里的人没写进首帧、缺支撑和手、没写声音约定',()=>{
  const report=gate([first],1);
  const ids=report.findings.map(f=>f.id);
  for (const want of ['G01','G02','G03','G04']) assert.ok(ids.includes(want),want);
  assert.equal(report.findings.find(f=>f.id==='G02').names[0],'乙');
  const facts=report.facts.perShot[0];
  assert.equal(facts.ready,false);
  assert.deepEqual(Object.keys(facts.gates),['text'],'接触镜头也只过文字关，不出关键动作帧');
  assert.deepEqual([facts.gates.text.required,facts.gates.text.why],[true,['有接触动作']],'接触镜头必过文字关');
  assert.equal(facts.next.tool,'preview_shot_gate');
  assert.equal(report.llm.skip,false);
  assert.match(report.summary,/镜头 1/);
});

test('换了场景的第一镜只过文字关；无对白写“没有台词”不再被提示没写声音约定',()=>{
  const second=shot(2,{scene:'谷底',characters:['甲'],duration:4,action:'甲跪在乱石上朝上看。',image_prompt:'仰拍中近景，甲跪在乱石上',
    video_prompt:'【Seedance提交稿】\n0–4秒：甲跪在乱石上，左手撑着石头，抬头向上看。没有台词。'});
  const report=gate([first,second],2);
  const facts=report.facts.perShot[0];
  assert.equal(facts.newScene,true);
  assert.deepEqual(Object.keys(facts.gates),['text']);
  assert.ok(!report.findings.some(f=>f.id==='G04'),'“没有台词”就是声音约定');
  assert.deepEqual([facts.gates.text.required,facts.ready,facts.next.args.action],[false,true,'video'],'单人、无接触、不接上一镜的镜头文字关按需，机器检查没有阻断就直接出片');
});

test('同场、没有共同人物的单人镜只需要文字关；提交逐项判断后放行，改字后结论失效',()=>{
  const second=shot(2,{characters:['丙'],duration:4,action:'丙跪在崖沿朝下看。',image_prompt:'仰拍中近景，丙跪在崖沿，左手撑着岩面',
    video_prompt:'【Seedance提交稿】\n全程一个镜头。0–4秒：丙跪在崖沿，左手撑着岩面，低头向下看。所有人闭着嘴，没有任何人声。'});
  let facts=gateOf([first,second],2);
  assert.deepEqual([facts.newScene,facts.gates.text.required,facts.ready],[false,false,true],'普通单人镜不必过文字关');
  const rejected={...second,videoStatus:'rejected'};
  const shots=[first,rejected];
  facts=gateOf(shots,2);
  assert.deepEqual([facts.gates.text.required,facts.gates.text.why],[true,['本镜被退回过']],'被退回过的镜头要过文字关');
  assert.equal(facts.ready,false);
  // 已出过两条片的镜头同样要过。
  assert.deepEqual(gateOf([first,{...second,takes:2}],2).gates.text.why,['已出过 2 条片']);
  const preview=previewGate(input(shots),2,'text');
  // 自判项只留机器查不了的：这里是 T2（没有统筹、不是连场）
  assert.deepEqual(preview.checks.map(c=>c.id),['T2']);
  assert.throws(()=>submitGate(input(shots),2,{gate:'text',fingerprint:'旧',checks:{}}),e=>e.code==='CONFLICT' && /已变化/.test(e.message));
  assert.throws(()=>submitGate(input(shots),2,{gate:'text',fingerprint:preview.fingerprint,checks:{T1:{result:'pass',seen:'跪和低头都有对应句'}}}),e=>e.code==='INVALID' && /T2/.test(e.message));
  const {receipt,record}=submitGate(input(shots),2,{gate:'text',fingerprint:preview.fingerprint,checks:{T2:{result:'pass',seen:'上一镜结尾丙不在画内，本镜单独起'}}},{userId:7});
  assert.equal(receipt.verdict,'pass');
  assert.equal(record.by,7);
  facts=gateOf(shots,2,{reviews:{2:record}});
  assert.equal(facts.ready,true);
  assert.equal(facts.next.args.action,'video');
  facts=gateOf([first,{...rejected,action:'丙站起来。'}],2,{reviews:{2:record}});
  assert.equal(facts.gates.text.judged.status,'stale');
  assert.equal(facts.ready,false);
});

test('看图的两道关已下线：gate 只接受 text；已有的首帧图不进关口；同一项连续两次不过提示改取景',()=>{
  const third=shot(2,{action:'甲趴在崖沿，右手抓着乙的右手。',image_prompt:'崖外全景，甲趴在崖沿，右手抓着乙高举的右手；乙吊在崖沿下方，背对镜头',
    video_prompt:'【Seedance提交稿】\n全程一个镜头。0–5秒：甲趴在崖顶，右手抓着乙的右手；乙吊在崖沿下方，左手垂着。没有台词。',image_file:'1/frame3.png'});
  const shots=[first,third];
  assert.throws(()=>previewGate(input(shots),2,'frame'),/只有文字关/);
  assert.throws(()=>previewGate(input(shots),2,'moment'),/只有文字关/);
  assert.throws(()=>submitGate(input(shots),2,{gate:'moment',fingerprint:'x',checks:{}}),/只有文字关/);
  const report=gate(shots,2);
  assert.ok(!report.findings.some(f=>/^G1/.test(f.id)),'首帧图新旧不再产生提示');
  assert.deepEqual(Object.keys(report.facts.perShot[0].gates),['text']);
  const body=previewGate(input(shots),2);
  assert.equal(body.gate,'text');
  const answers=fail=>Object.fromEntries(body.checks.map(c=>[c.id,{result:c.id===fail?'fail':c.mayAnswerNa?'na':'pass',seen:c.id===fail?'剧本里的抓住没有对应句':'与剧本逐项对照过'}]));
  let {receipt,record}=submitGate(input(shots),2,{fingerprint:body.fingerprint,checks:answers('T2')});
  assert.deepEqual([receipt.verdict,receipt.failed],['fail',['T2']]);
  assert.equal(receipt.advice,undefined);
  ({receipt,record}=submitGate(input(shots),2,{fingerprint:body.fingerprint,checks:answers('T2')},{record}));
  assert.match(receipt.advice,/不再改措辞，改取景/);
  ({receipt,record}=submitGate(input(shots),2,{fingerprint:body.fingerprint,checks:answers(null)},{record}));
  assert.deepEqual([receipt.verdict,receipt.next.tool,receipt.next.args.action],['pass','run_shot_action','video']);
  assert.equal(record.history.length,3);
  const facts=gateOf(shots,2,{reviews:{2:record}});
  assert.deepEqual([facts.contact,facts.ready,facts.next.args.action],[true,true,'video'],'接触镜头文字过关后直接提交视频');
});

test('多人同框的接触镜头不再提示拆镜',()=>{
  const crowded=shot(1,{characters:['甲','乙','丙','丁'],action:'甲趴在崖沿，右手抓着乙的手腕。丙扒着崖沿。丁站在甲身后。',image_prompt:'崖外全景，甲趴在崖沿抓着乙，丙扒着崖沿，丁站在甲身后',video_prompt:''});
  assert.ok(!gate([crowded],1).findings.some(f=>f.id==='G09'));
  const board=inspectStage('storyboard',{episode,shots:[crowded],assets});
  assert.ok(!board.findings.some(f=>f.id==='B23'));
});

test('接触要有对象：握着石矛、同句提到别人都不算',()=>{
  const names=['甲','乙','丙'];
  assert.deepEqual(contactPairs('甲仍握着石矛，乙蹲着抬头',names),[]);
  assert.deepEqual(contactPairs('甲的右手抓着乙高举的右手',names),['甲','乙']);
  assert.deepEqual(contactPairs('丙的右脚重重踩在甲的右脚踝上',names).sort(),['丙','甲'].sort());
  assert.deepEqual(contactPairs('乙高举的右手被甲的右手抓着，只见右臂',names).sort(),['乙','甲'].sort());
});

test('握着道具不算人与人的接触',()=>{
  const holding=shot(1,{action:'甲站在崖沿，右手握着石刀。乙站在甲身后。',image_prompt:'仰拍，甲站在崖沿右手握着石刀，乙站在甲身后',
    video_prompt:'【Seedance提交稿】\n0–5秒：甲站在崖沿，右手握着石刀；乙站在甲身后，双手垂着。没有台词。'});
  assert.equal(gateOf([holding],1).contact,false);
});

test('整集检查列出还没过关的镜头',()=>{
  const report=gate([first,shot(2,{characters:['丙'],action:'丙站着。',video_prompt:'丙站着。没有台词。'}),shot(3,{characters:['甲'],action:'甲站着。',video_prompt:'甲站着。没有台词。'})]);
  assert.equal(report.facts.shots,3);
  assert.ok(report.facts.pending.includes(1));
  assert.throws(()=>gate([first],9),/没有镜头 9/);
});

test('从特写拉开到全景的镜头也只过文字关，不出落幅母版',()=>{
  const wide=shot(1,{characters:['甲'],framing:'握拳特写起，落幅崖顶全景',camera:'后拉',action:'甲站在崖顶，右手握拳举在胸前。',
    image_prompt:'握拳特写，甲的右手握拳举在胸前',video_prompt:'甲站在崖顶，右手握拳举在胸前，镜头后拉到全景。没有台词。'});
  const text=previewGate(input([wide]),1,'text');
  const {record}=submitGate(input([wide]),1,{gate:'text',fingerprint:text.fingerprint,checks:Object.fromEntries(text.checks.map(c=>[c.id,{result:c.mayAnswerNa?'na':'pass',seen:'与剧本原句逐项对照过'}]))});
  const facts=gateOf([wide],1,{reviews:{1:record}});
  assert.equal(facts.masterFirst,undefined);
  assert.deepEqual([facts.ready,facts.next.tool,facts.next.args.action],[true,'run_shot_action','video']);
});

test('同场同机位的判断：写明同机位或起幅取景等于上一镜落幅；换景别、换场、没有共同人物都不算',()=>{
  const before={scene:'悬崖',characters:['甲','乙'],framing:'握腕极近特写起，落幅崖外正面全景'};
  const next=extra=>({scene:'悬崖',characters:['甲'],framing:'崖外正面全景',camera:'固定',...extra});
  assert.equal(sameSetup(before,next()),true);
  assert.equal(sameSetup(before,next({framing:'崖沿侧面全景，与镜头1镜尾同机位'})),true);
  assert.equal(sameSetup(before,next({framing:'脸部近景'})),false);
  assert.equal(sameSetup(before,next({scene:'帐篷'})),false);
  assert.equal(sameSetup(before,next({characters:['丙']})),false);
  assert.equal(sameSetup(null,next()),false);
});

test('接触的手只写左右、没写画面位置时给出建议；写了“那只手”的不提示',()=>{
  const plain=shot(1,{duration:5,action:'甲的左手握住乙的左手腕。',image_prompt:'俯拍近景，甲的左手压在乙的左手上，乙吊在崖沿下',
    video_prompt:'【Seedance提交稿】\n全程一个镜头。0–5秒：甲趴在崖顶，甲的左手握住乙的左手腕；乙吊在崖沿下方，右臂垂着。所有人闭着嘴，没有任何人声。'});
  const found=gate([plain],1).findings.find(f=>f.id==='G06');
  assert.equal(found.level,'warn');
  assert.match(found.fix,/那只手/);
  const anchored={...plain,video_prompt:'【Seedance提交稿】\n全程一个镜头。0–5秒：甲趴在崖顶，甲的左手握住乙的左手腕，也就是画面下方、离甲手臂近的那只手；乙吊在崖沿下方，右臂垂着。所有人闭着嘴，没有任何人声。'};
  assert.ok(!gate([anchored],1).findings.some(f=>f.id==='G06'));
});

test('有人吊在低处的接触镜头：用垂直俯拍或主观视角、没写谁在上谁在下时给出建议',()=>{
  const top=shot(1,{duration:5,action:'甲的手握住乙的手腕。',image_prompt:'从崖沿垂直向下俯拍，甲的手压在乙的手上，乙吊在崖沿下',
    video_prompt:'【Seedance提交稿】\n全程一个镜头。0–5秒：甲趴在崖顶，甲的手握住乙的手腕；乙吊在崖沿下方。所有人闭着嘴，没有任何人声。'});
  const ids=gate([top],1).findings.map(f=>f.id);
  assert.ok(ids.includes('G07') && ids.includes('G08'));
  const side=shot(1,{duration:5,action:'甲的手握住乙的手腕。',image_prompt:'侧面近景，崖沿横在画面上方，甲趴在崖顶，乙吊在崖沿下',
    video_prompt:'【Seedance提交稿】\n全程一个镜头，侧面近景。甲在上：趴在崖顶；乙在下：吊在崖沿下方的半空。0–5秒：甲的手握住乙的手腕。镜头停在这里：甲在上面拉着，乙在下面吊着。所有人闭着嘴，没有任何人声。'});
  const sideIds=gate([side],1).findings.map(f=>f.id);
  assert.ok(!sideIds.includes('G07') && !sideIds.includes('G08'));
});

test('尚未接触的悬空够取镜头也检查俯拍角度',()=>{
  const reach={action:'甲的指尖离乙的手仍差一掌。',video_prompt:'甲趴在上方，乙吊在下方，双手仍然够不到。'};
  for (const [camera,warn] of [['肩后俯拍',true],['侧前方平视',false]]) {
    const report=gate([shot(1,{...reach,camera})],1);
    assert.equal(report.facts.perShot[0].contact,false);
    assert.equal(report.findings.some(f=>f.id==='G07'),warn);
  }
});

test('镜头衔接开启时提示 G05；由服务层按视频配置传入',()=>{
  const plain=shot(1,{action:'甲站着。',video_prompt:'甲站着。没有台词。',characters:['甲']});
  assert.ok(!gate([plain],1).findings.some(f=>f.id==='G05'));
  assert.equal(gate([plain],1,{links:{1:{clip:true,seq:0}}}).findings.find(f=>f.id==='G05').previousSeq,0);
});

test('连场接触镜：文字关含 T7，过关后直接走视频',()=>{
  const batch=shot(1,{camera:'后拉',action:'甲趴着抓住乙的手腕。',
    video_prompt:'镜头1【特写拉全景】甲趴着抓住乙的手腕。镜头2【近景】乙仰脸看甲。'});
  assert.equal(gateOf([batch],1).next.args.gate,'text');
  const text=previewGate(input([batch]),1,'text');
  assert.ok(text.checks.some(c=>c.id==='T7'));
  const {record}=submitGate(input([batch]),1,{gate:'text',fingerprint:text.fingerprint,checks:Object.fromEntries(text.checks.map(c=>[c.id,{result:'pass',seen:'测试记录：甲抓住乙的手腕'}]))});
  const reviews={1:record};
  const facts=gateOf([batch],1,{reviews});
  const {llm}=gate([batch],1,{reviews});
  assert.ok(llm.judged.every(item=>item.startsWith('对文字')));
  assert.deepEqual([facts.contact,facts.ready,facts.next.tool,facts.next.args.action],[true,true,'run_shot_action','video']);
});

test('负重连场逐个核对切前和切后：腰带与握点不能代替崖面承托',()=>{
  const before='甲腰胯仍伏在石棱内侧的水平岩面上';
  const old='乙从画面右上抓住甲腰带。甲仍用右手扣着丙左腕，只回头求救。';
  const fixed='画面下缘是水平岩面，托着甲的腰胯和大腿';
  const makeBody=middle=>'镜头1【全景】丙双脚悬空。'+before+'。\n镜头2【近景】'+middle+'\n镜头3【侧面】甲大腿仍贴着崖顶。';
  let current=[shot(1,{video_prompt:makeBody(old)})];
  const preview=()=>previewGate(input(current),1,'text');
  const prior=preview(), answers=Object.fromEntries(prior.checks.map(c=>[c.id,{result:'pass',seen:'逐项对照本镜文字与画面位置'}]));
  assert.deepEqual(prior.checks.filter(c=>c.before!==undefined).map(c=>c.id),['T7_1_2','T7_2_3']);
  const submit=(p,checks)=>submitGate(input(current),1,{fingerprint:p.fingerprint,checks});
  assert.throws(()=>submit(prior,answers),/T7_1_2/);
  answers.T7_1_2={result:'pass',seen:'甲只转头，两处握点仍在',before,after:'乙从画面右上抓住甲腰带'};
  assert.throws(()=>submit(prior,answers),/T7_1_2 切后/);
  assert.ok(gate(current,1).findings.some(f=>f.id==='G09' && f.detail.includes('1 → 2')));
  answers.T7_1_2.result=answers.T7_2_3.result='fail';
  assert.equal(submit(prior,answers).receipt.verdict,'fail');
  current=[shot(1,{video_prompt:makeBody(fixed+'。甲大腿仍贴着崖顶。')})];
  const fresh=preview();
  assert.throws(()=>submit(prior,answers),/已变化/);
  answers.T7_1_2={result:'pass',seen:'切后仍看得见腰胯由崖顶托住',before,after:fixed};
  answers.T7_2_3={result:'pass',seen:'两个画面都看得见大腿贴着岩面',before:'甲大腿仍贴着崖顶',after:'甲大腿仍贴着崖顶'};
  const done=submit(fresh,answers);
  assert.equal(done.receipt.verdict,'pass');
  assert.equal(gateOf(current,1,{reviews:{1:done.record}}).ready,true);
});

test('本来就没有支撑可写的画面：写明理由可以越过支撑词，引文仍须出自原文；清单带上每项要防什么',()=>{
  const body='镜头1【全景】甲吊在崖边。随后甲化成一道赤红遁光掠过雪面。\n镜头2【仰拍】金龙缠住黑虎的脖颈，黑虎回头咬住龙身。';
  const shots=[shot(1,{video_prompt:body})];
  const preview=previewGate(input(shots),1,'text');
  assert.equal(preview.checks.find(c=>c.id==='T1'),undefined,'与自动检查重复的自判项不再出现');
  assert.ok(preview.checks.find(c=>c.id==='T7').purpose);
  assert.match(preview.instruction,/不要为了过关往稿子里硬加词/);
  const cut=preview.checks.find(c=>c.before!==undefined);
  const answers=Object.fromEntries(preview.checks.map(c=>[c.id,{result:'pass',seen:'逐项对照本镜文字与画面位置'}]));
  answers[cut.id]={result:'pass',seen:'两个画面都在半空，没有落地',before:'化成一道赤红遁光掠过雪面',after:'金龙缠住黑虎的脖颈'};
  const submit=extra=>submitGate(input(shots),1,{fingerprint:preview.fingerprint,checks:answers,...extra}).receipt;
  assert.throws(()=>submit(),/没有支撑可写.*overrides/);
  assert.throws(()=>submit({overrides:{T7:'不适用'}}),/overrides/,'理由太短不算');
  answers[cut.id].after='原文里没有的一句话';
  assert.throws(()=>submit({overrides:{T7:'两个画面都是腾空和神兽缠斗，没有支撑可写'}}),/原文里摘录/,'越过的是支撑词，不是引文要出自原文');
  answers[cut.id].after='金龙缠住黑虎的脖颈';
  const done=submit({overrides:{T7:'两个画面都是腾空和神兽缠斗，没有支撑可写'}});
  assert.equal(done.verdict,'pass');
  assert.deepEqual(Object.keys(done.overrides),[cut.id]);
  assert.match(done.overrideNote,/留了记录/);
  // 标了“适用”的项不能随手填 na，写明理由才行
});

test('连场画面的景别与统筹覆盖计划不一致时提示同步改统筹', ()=>{
  const body='【Seedance提交稿】\n镜头1【全景】0–5秒：甲趴在崖顶。\n镜头2【崖外正面中景】5–8秒：甲接住乙。\n镜头12【近景】8–10秒：甲回头。';
  const coverage='镜3画面1，0–5秒，全景。甲趴在崖顶。\n镜3画面2，5–8秒，岩沿齐高的侧面中景。甲接住乙。\n镜3画面12，8–10秒，近景。\n镜13画面2，俯拍。';
  assert.deepEqual(coverageMismatches(3,body,coverage),[{no:2,framing:'崖外正面中景',planned:'镜3画面2，5–8秒，岩沿齐高的侧面中景'}]);
  assert.deepEqual(coverageMismatches(3,body,coverage.replace('岩沿齐高的侧面中景','崖外正面中景')),[]);
  // 没有对应行、不是连场、没有统筹时不提示
  assert.deepEqual(coverageMismatches(4,body,coverage),[]);
  assert.deepEqual(coverageMismatches(3,'甲抓住乙。',coverage),[]);
  assert.deepEqual(coverageMismatches(3,body,undefined),[]);
  // 文字关从本集统筹里取覆盖计划，报 G14。
  const blocking=[{scene:'悬崖',layout:'崖顶平台',props:'',characters:[{name:'甲',start:'趴着',changes:'全程不变'},{name:'乙',start:'吊着',changes:'全程不变'}],coverage}];
  const shots=[1,2].map(seq=>shot(seq,{action:'甲站着。',video_prompt:'甲站着。没有台词。'})).concat([shot(3,{video_prompt:body})]);
  assert.ok(gate(shots,3,{blocking}).findings.some(f=>f.id==='G14'));
});

test('G02 查实际发给模型的文字：提交稿镜头看提交稿正文，不看不发出的首帧描述',()=>{
  const written=shot(1,{duration:5,action:'甲拉住乙。',image_prompt:'崖外全景，甲趴在崖沿',video_prompt:'【Seedance提交稿】\n甲趴在崖沿，右手拉住乙的手腕，乙吊在崖下。没有台词。'});
  assert.ok(!gate([written],1).findings.some(f=>f.id==='G02'),'乙写进了提交稿，首帧描述没写不算问题');
  const missing={...written,video_prompt:'【Seedance提交稿】\n甲趴在崖沿，伸手向下够。没有台词。'};
  const g02=gate([missing],1).findings.find(f=>f.id==='G02');
  assert.deepEqual([g02?.names,/提交稿/.test(g02?.detail || '')],[['乙'],true]);
});

test('G15 预警打斗子镜动作过密与同时双线左右手微操，干净单线动作不误报',()=>{
  const dual=shot(1,{duration:5,action:'甲挥剑挡刀反击乙。',image_prompt:'中景，甲乙对峙',
    video_prompt:'【Seedance提交稿】\n镜头1【中景】0–5秒：甲双脚站稳，左手掌缘撞击乙持刀右腕，同时右手剑背反拍乙左肩，卸开重刀滑步进身再横扫挑飞。没有台词。'});
  const g15s=gate([dual],1).findings.filter(f=>f.id==='G15');
  assert.ok(g15s.length>=2,'应同时检出双线左右手微操与单段打斗过密');

  const clean=shot(1,{duration:5,action:'甲横剑格挡乙的劈砍。',image_prompt:'侧拍全景，甲挡在乙刀锋前',
    video_prompt:'【Seedance提交稿】\n镜头1【侧拍全景】0–4.5秒：甲双脚弓步稳立，右手横举长剑猛力架住乙劈落的重刀，迸出一簇火星。没有台词。'});
  assert.ok(!gate([clean],1).findings.some(f=>f.id==='G15'),'单一大轮廓力学节拍不应误报 G15');
});
