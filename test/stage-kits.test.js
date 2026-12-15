// 各环节工具包：规则编号、阻断与建议、送审关口。数据以普通对象传入，不读数据库和媒体。
import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectStage,inspectStageSync,stagePlaybook,enforceStageGate,storyboardMergeGroups,STAGES} from '../packages/production/stage-kits.js';

const project={id:1,premise:'片长：10秒',episode_count:1};
const script='【场景1】院中\n△甲转身拔剑，心想这一战躲不过。\n甲：我们走吧，天快亮了。\n乙：好。\n路人：站住！\n【场景2】城门\n△乙推开城门。';
const assets=[
  {id:1,type:'character',name:'甲',description:'外貌：男，二十五岁，束发，青色长衫，腰间佩剑',status:'approved'},
  {id:2,type:'character',name:'乙',description:'短',status:'approved'},
  {id:3,type:'scene',name:'院中',description:'青砖小院，东侧有井',status:'approved'},
];
const shot=(seq,data={})=>({seq,id:100+seq,scene:'院中',characters:['甲'],line:'',speaker:'',action:'甲转身拔剑',duration:5,framing:'中景',camera:'固定',image_prompt:'甲站在院中',video_prompt:'甲转身拔剑',...data});
const episode=(extra={})=>({no:1,script,script_locked:0,board_locked:0,blocking:'[]',...extra});

test('每个环节都有手册，规则编号唯一，原稿与关口的约定写明',()=>{
  for (const stage of STAGES) {
    const book=stagePlaybook(stage);
    assert.equal(new Set(book.rules.map(r=>r.id)).size,book.rules.length);
    assert.equal(book.inspect.tool,'inspect_stage');
    assert.ok(book.llm);
  }
  assert.match(stagePlaybook('script').gate,/用户原稿/);
  assert.equal(stagePlaybook('review').note.includes('get_review_playbook'),true);
  assert.throws(()=>stagePlaybook('nope'),e=>e.code==='INVALID' && /stage/.test(e.message));
});

test('剧本检查给出编号和算好的数据，用户原稿里的阻断降为建议',()=>{
  const report=inspectStage('script',{project,episode:episode(),assets});
  const ids=report.findings.map(f=>f.id);
  assert.ok(ids.includes('S05') && ids.includes('S07') && ids.includes('S09'));
  assert.equal(report.findings.find(f=>f.id==='S05').level,'block');
  assert.equal(report.llm.skip,true);
  assert.equal(report.facts.dialogueLines,3);
  assert.deepEqual(report.facts.speakers,['甲','乙','路人']);
  assert.equal(inspectStageSync('script',{project,episode:episode(),assets}).fingerprint,report.fingerprint);
  const locked=inspectStage('script',{project,episode:episode({script_locked:1}),assets});
  assert.equal(locked.findings.find(f=>f.id==='S05').level,'warn');
  assert.equal(locked.llm.skip,false);
  assert.equal(locked.fingerprint,report.fingerprint);
});

test('分镜检查核对台词逐字、漏排台词和总时长，并给出逐镜数据',()=>{
  const shots=[shot(1,{line:'我们走吧，天快亮了。',speaker:'甲'}),shot(2,{line:'咱们快走',speaker:'甲'})];
  const report=inspectStage('storyboard',{project,episode:episode(),shots,assets});
  const by=id=>report.findings.filter(f=>f.id===id);
  assert.deepEqual(by('B11').map(f=>[f.seq,f.shotId]),[[2,102]]);
  assert.match(by('B12')[0].detail,/2 句台词/);
  assert.equal(by('B13').length,0);
  const longer=[shots[0],{...shots[1],duration:9}];
  assert.match(inspectStage('storyboard',{project,episode:episode(),shots:longer,assets}).findings.find(f=>f.id==='B13').detail,/合计 14 秒/);
  assert.equal(report.facts.perShot[0].speechMode,'onscreen');
  // 表现力四栏：整集没填只提示一次；填了一部分就逐镜指出缺的那几项，都是建议。
  assert.deepEqual(by('B22').map(f=>[f.seq,f.level]),[[undefined,'warn']]);
  assert.match(by('B22')[0].detail,/2 个模型镜头/);
  const partlyShots=[{...shots[0],light:'东侧井口方向的晨光照亮甲的侧脸',camera_reason:'固定机位，由拔剑承担变化',business:'甲右手握住剑柄',emotion:'垂眼→抬眼直视'},{...shots[1],light:'东侧井口方向的晨光'}];
  const partly=inspectStage('storyboard',{project,episode:episode(),shots:partlyShots,assets}).findings.filter(f=>f.id==='B22');
  assert.deepEqual(partly.map(f=>f.seq),[2]);
  assert.match(partly[0].detail,/运镜动机.*手上的事.*情绪起点与落点/);
  assert.ok(stagePlaybook('storyboard').rules.some(r=>r.id==='B22' && r.level==='warn'));
  // 计费秒数按视频模型的上限取：Seedance 2.5 的 20 秒镜头按 20 秒计，其余按 15 秒。
  const long=[shot(1,{duration:20})];
  assert.equal(inspectStage('storyboard',{project,episode:episode(),shots:long,assets}).facts.billedSeconds,15);
  assert.equal(inspectStage('storyboard',{project,episode:episode(),shots:long,assets,videoModel:'doubao-seedance-2-5'}).facts.billedSeconds,20);
});

test('送审关口：阻断项须修正或按编号写明依据',()=>{
  const shots=[shot(1,{line:'我们走吧，天快亮了。',speaker:'甲'}),shot(2,{line:'咱们快走',speaker:'甲'})];
  const report=inspectStage('storyboard',{project,episode:episode(),shots,assets});
  assert.throws(()=>enforceStageGate(report),e=>e.code==='INVALID' && /机器检查阻断.*B11 镜头 2/.test(e.message));
  assert.throws(()=>enforceStageGate(report,{B11:'作者要求'}),/B11/);
  assert.deepEqual(enforceStageGate(report,{B11:'作者在群里确认这句改为口语说法'}),{B11:'作者在群里确认这句改为口语说法'});
  assert.equal(enforceStageGate({findings:[{id:'B21',level:'warn'}]}),null);
});

test('设定检查：外貌、缺失建档与旁白',()=>{
  const episodes=[{no:1,script,script_locked:0,board_locked:0,shots:[shot(1)]}];
  const report=inspectStage('assets',{assets,episodes});
  assert.ok(report.findings.some(f=>f.id==='A01' && f.detail.includes('乙')));
  const missing=report.findings.find(f=>f.id==='A03' && f.level==='block');
  assert.match(missing.detail,/路人/);
  const narrated=[{...episodes[0],script:script+'\n旁白：很久以前。'}];
  assert.ok(!inspectStage('assets',{assets,episodes:narrated}).findings.some(f=>f.detail.includes('旁白')));
  // 用户原稿（锁定的剧本）里出现的名字只作建议。
  const original=inspectStage('assets',{assets,episodes:[{...episodes[0],script_locked:1}]}).findings.find(f=>f.id==='A03');
  assert.equal(original.level,'warn');
  assert.match(original.detail,/用户原稿/);
});

test('设定检查读服务层给的图片和音色参考测量结果',()=>{
  const withFiles=[...assets,{id:4,type:'character',name:'丙',description:'外貌：女，三十岁，瓜子脸，杏眼，短发',status:'approved',image_file:'1/a.png',voice_file:'1/v.wav'}];
  const measurements={4:{image:{findings:[{id:'M03',level:'block',detail:'画面亮度跨度只有 3，接近纯色'}]},voice:{available:true,facts:{audio:{duration:12,meanDb:-20}}}}};
  const report=inspectStage('assets',{assets:withFiles,episodes:[],measurements});
  assert.deepEqual(report.findings.filter(f=>f.id==='A05').map(f=>f.level),['block']);
  assert.match(report.findings.find(f=>f.id==='A06').detail,/12\.0 秒/);
  assert.match(report.findings.find(f=>f.id==='A07').detail,/甲/);
  assert.deepEqual(inspectStage('assets',{assets:withFiles,episodes:[]}).facts.unmeasured,[4]);
});

test('提示词检查把同类问题合成一条，并给出计费秒数和造型锁定词',()=>{
  const shots=[shot(1,{line:'我们走吧，天快亮了。',speaker:'甲'}),shot(2,{characters:['甲','乙'],video_prompt:'甲转身拔剑，他看向乙'})];
  const report=inspectStage('prompt',{project,episode:episode(),shots,assets});
  const pronoun=report.findings.filter(f=>f.id==='P03');
  assert.equal(pronoun.length,1);
  assert.deepEqual(pronoun[0].seqs,[2]);
  // 字数只有上限：五个字的首帧不再因为“太短”被提示
  assert.equal(report.findings.filter(f=>f.id==='P01').length,0);
  assert.equal(report.facts.perShot.length,2);
  assert.ok(report.facts.perShot[0].billedSeconds>=4);
  assert.ok('甲' in report.facts.perShot[0].looks);
  assert.equal(inspectStage('prompt',{project,episode:episode(),shots,assets,seq:2}).facts.shots,1);
  // 没有视频配置时 P11 阻断。
  assert.ok(inspectStage('prompt',{project,episode:episode(),shots,assets,videoReady:false}).findings.some(f=>f.id==='P11' && f.level==='block'));
});

test('提示词检查列出否定写法和看不见的氛围词，台词和“没有台词”不算',()=>{
  const plain=[shot(1),shot(2)];
  const noisy=[shot(1,{video_prompt:'甲站在院中不张嘴，天空没有云，营造出宁静而庄严的氛围。没有台词。不要生成字幕和水印。不要生成Logo。甲说“不要走”。画外音{不要动}'}),shot(2)];
  const report=inspectStage('prompt',{project,episode:episode(),shots:noisy,assets});
  const negative=report.findings.find(f=>f.id==='P06'), unseen=report.findings.find(f=>f.id==='P07');
  assert.equal(negative.level,'warn');
  assert.deepEqual(negative.seqs,[1]);
  assert.match(negative.detail,/镜头 1（不张嘴、没有云）/);
  assert.match(negative.fix,/一直看着前方/);
  assert.deepEqual(unseen.seqs,[1]);
  assert.match(unseen.detail,/营造出宁静而庄严的氛围/);
  assert.ok(!inspectStage('prompt',{project,episode:episode(),shots:plain,assets}).findings.some(f=>['P06','P07'].includes(f.id)));
  assert.ok(stagePlaybook('prompt').rules.some(r=>r.id==='P06') && stagePlaybook('prompt').rules.some(r=>r.id==='P07'));
});

test('剪辑检查：缺片合成一条，响度落差给出增益，首尾静止给出剪短区间',()=>{
  // measured 是服务层的机器初检结果；这里给出与原测试两条测试片相当的读数。
  const loud={available:true,findings:[],facts:{video:{duration:2,freezeIntervals:[]},audio:{meanDb:-10}}};
  const quiet={available:true,findings:[],facts:{video:{duration:3,freezeIntervals:[[1.55,3]]},audio:{meanDb:-22}}};
  const shots=[{...shot(1),measured:loud,videoStatus:'done'},{...shot(2),measured:quiet,videoStatus:'done'},{...shot(3),measured:null}];
  const report=inspectStage('cut',{project,episode:episode(),shots});
  const by=id=>report.findings.filter(f=>f.id===id);
  assert.deepEqual(by('C01')[0].seqs,[3]);
  assert.equal(by('C01').length,1);
  assert.equal(by('C03')[0].seq,2);
  assert.ok(Math.abs(by('C03')[0].gainDb-12)<1.5);
  assert.equal(by('C04')[0].seq,2);
  const trimmed=report.facts.perShot.find(s=>s.seq===2).trim;
  assert.ok(trimmed.from===0 && trimmed.to>1.4 && trimmed.to<1.9,JSON.stringify(trimmed));
  // 成片：无声段超过 1.5 秒提示 C08，切点取自时间线。
  const final={measured:{findings:[],facts:{duration:10,audio:{silences:[[2,4]]}}},status:'done',timeline:JSON.stringify({shots:[{start:0},{start:2},{start:5}]})};
  const cut=inspectStage('cut',{project,episode:episode({final}),shots});
  assert.match(cut.findings.find(f=>f.id==='C08').detail,/2\.0—4\.0 秒/);
  assert.deepEqual(cut.facts.final.cutPoints,[2,5]);
});

test('项目汇总指向第一个有阻断的环节，并带上调用方给的模型调用统计',()=>{
  const episodes=[{...episode(),status:'draft',board_status:'draft',final_status:null,shots:[shot(1)]}];
  const report=inspectStage('project',{project,episodes,assets,reused:[{kind:'qc',reused:1}]});
  assert.equal(report.facts.next.args.stage,'script');
  assert.deepEqual(report.facts.modelCallsReused,[{kind:'qc',reused:1}]);
  assert.ok(report.facts.stages.some(s=>s.stage==='storyboard') && report.facts.stages.some(s=>s.stage==='prompt'));
  assert.throws(()=>inspectStage('unknown',{}),/stage/);
});

test('同场同机位却写成独立设计首帧时，分镜检查建议改用上一镜尾帧',()=>{
  const advice=second=>inspectStage('storyboard',{project,episode:episode(),shots:[shot(1),shot(2,second)],assets}).findings.filter(f=>/同场同机位/.test(f.detail));
  assert.equal(advice({}).length,0,'没写首帧来源的旧分镜不提示');
  const found=advice({first_frame_source:'independent'});
  assert.deepEqual(found.map(f=>[f.id,f.level,f.seq]),[['B21','warn',2]]);
  assert.match(found[0].fix,/previous_tail/);
  assert.equal(advice({first_frame_source:'previous_tail'}).length,0);
});

test('接上一镜尾帧的镜头换了场景或光线时，分镜检查提示图文冲突',()=>{
  const first=shot(1,{light:'东侧井口方向的晨光'});
  const advice=patch=>inspectStage('storyboard',{project,episode:episode(),shots:[first,shot(2,{first_frame_source:'previous_tail',light:first.light,...patch})],assets})
    .findings.filter(f=>/尾帧画面会与本镜文字冲突/.test(f.detail));
  assert.equal(advice({}).length,0,'与上一镜同场同人物时不提示');
  const found=advice({scene:'别处'});
  assert.deepEqual(found.map(f=>[f.id,f.level,f.seq]),[['B21','warn',2]]);
  assert.match(found[0].detail,/场景从/);
  assert.match(found[0].fix,/independent/);
  assert.match(advice({light:'烛光从右下方来'})[0].detail,/光线写得与镜头 1 不同/);
  assert.equal(advice({light:first.light+'。'}).length,0,'同一句光线不提示');
});

test('连场内两句对白按说话人和段内时间顺序核对',()=>{
  const excerpt='甲：走吧。\n△甲回头。\n甲：天亮了。';
  const content={seq:1,scene:'院中',characters:['甲','乙'],line:'走吧。 天亮了。',speaker:'甲',action:'回头',duration:15,framing:'近景',camera:'推近',image_prompt:'甲站在院中',source_excerpt:excerpt,
    video_prompt:'镜头1【中景】0–7秒：甲说“走吧。”。\n镜头2【近景】7–15秒：甲回头说“天亮了。”。'};
  const blocked=changes=>inspectStage('storyboard',{project,episode:{no:2,script:excerpt},shots:[{...content,...changes}],assets}).findings.some(f=>f.id==='B11');
  assert.equal(blocked({}),false);
  assert.equal(blocked({source_excerpt:'△甲回头。'}),false);
  assert.equal(blocked({source_excerpt:''}),false);
  assert.equal(blocked({line:'走吧！ 天亮了。'}),true);
  assert.equal(blocked({speaker:'乙'}),true);
  assert.equal(blocked({video_prompt:content.video_prompt.replace('走吧。','停下。')}),true);
  assert.equal(blocked({video_prompt:content.video_prompt.replace('“走吧。”','').replace('“天亮了。”','“天亮了。”“走吧。”')}),true);
});

test('已编号的锁定原稿仍列出连场拍法，已有视频和投单单独保留',()=>{
  const durations=[2,2.5,1.2,1.5,2,1.2,1.6,3,3,4,4,2,2];
  const shots=durations.map((duration,i)=>({scene:'深渊荒原',seq:i+1,duration}));
  const ep={board_locked:1,script:'',blocking:'[]'};
  const groups=storyboardMergeGroups(ep,shots,[]);
  assert.deepEqual(groups.map(g=>[g.shots,g.seconds,g.advisoryOnly]),[
    [[1,2,3,4,5,6,7,8],15,true], [[9,10,11,12,13],15,true]
  ]);
  shots[0].hasTake=true;
  shots[8].hasTake=true;
  assert.deepEqual(storyboardMergeGroups(ep,shots,[]).flatMap(g=>g.shots),[2,3,4,5,6,7,8,10,11,12,13]);
});

test('跨段接戏 B29 提醒（含单镜接连场），同场连续换景别误填 independent 报 B31',()=>{
  const batchMark='【Seedance提交稿】\n【场景：院中·日光·晴】一场戏 2 个镜头，按顺序切换，人物、光线和地点全程一致。\n';
  const mismatch=inspectStage('storyboard',{project,episode:episode(),shots:[
    shot(1,{end_state:''}),
    shot(2,{framing:'近景',first_frame_source:'previous_reference',video_prompt:batchMark+'【接入】甲站在井边。\n镜头1【近景】0–2秒：甲回头。\n镜头2【特写】2–4秒：甲握紧剑柄。\n【落幅】甲握紧剑柄。'})
  ],assets});
  const b29=mismatch.findings.filter(f=>f.id==='B29');
  assert.deepEqual(b29.map(f=>[f.level,f.seq]),[['warn',2]]);
  assert.doesNotThrow(()=>enforceStageGate({...mismatch,findings:b29}));

  const aligned=inspectStage('storyboard',{project,episode:episode(),shots:[
    shot(1,{end_state:'甲站在井边'}),
    shot(2,{framing:'近景',first_frame_source:'previous_reference',video_prompt:batchMark+'【接入】甲站在井边。\n镜头1【近景】0–2秒：甲回头。\n镜头2【特写】2–4秒：甲握紧剑柄。\n【落幅】甲握紧剑柄。'})
  ],assets});
  assert.equal(aligned.findings.filter(f=>f.id==='B29').length,0);

  const ind=inspectStage('storyboard',{project,episode:episode(),shots:[
    shot(1,{framing:'中景'}),
    shot(2,{framing:'近景',first_frame_source:'independent'})
  ],assets});
  assert.deepEqual(ind.findings.filter(f=>f.id==='B31').map(f=>[f.level,f.seq]),[['warn',2]]);
  const refOk=inspectStage('storyboard',{project,episode:episode(),shots:[
    shot(1,{framing:'中景'}),
    shot(2,{framing:'近景',first_frame_source:'previous_reference'})
  ],assets});
  assert.equal(refOk.findings.filter(f=>f.id==='B31').length,0);
  const cutOk=inspectStage('storyboard',{project,episode:episode(),shots:[
    shot(1,{framing:'中景'}),
    shot(2,{framing:'近景',first_frame_source:'independent',continuity_state:{cut_reason:'时间跳到傍晚'}})
  ],assets});
  assert.equal(cutOk.findings.filter(f=>f.id==='B31').length,0);
});
