// 分镜的规则检查（不调用模型）：易重拍问题、景别重复、提交稿规则、台词时长估算、声音方式和生成就绪状态。
import test from 'node:test';
import assert from 'node:assert/strict';
import {checkBoard,boardRisks,checkScript} from '../packages/production/qc-rules.js';
import {promptLimits,submissionMark,submissionIssues,videoPromptGuide,wantsSubmission,renderVideoPrompt,videoPromptFields} from '../packages/production/shot-prompt-template.js';
import {segmentGuide} from '../packages/production/script-camera.js';
import {estimateSpeech,speechMode} from '../packages/production/speech.js';
import {creativeBrief} from '../packages/production/creative-brief.js';

const assets=[{type:'scene',name:'崖顶'},{type:'scene',name:'山洞'},{type:'character',name:'阿烈'},{type:'character',name:'酋长'}];
const shot=(seq,extra={})=>({seq,duration:5,scene:'崖顶',characters:['阿烈'],framing:'中景',camera:'固定',action:'阿烈看向前方。',
  image_prompt:'阿烈站在崖顶，双脚踩在岩面上。',video_prompt:'',speaker:'',line:'',...extra});

test('易重拍问题单独归类：模型镜头的姿态断点和说不完的台词，其余仍是建议',()=>{
  const board=[
    shot(1,{video_prompt:'阿烈站在崖顶，望向前方。',end_state:'阿烈站在崖顶'}),
    shot(2,{image_prompt:'阿烈跪在崖顶的岩面上，双手撑地。'}),
    shot(3,{duration:4,image_prompt:'阿烈跪在崖顶的岩面上。',speaker:'阿烈',line:'我今天一定要把这件事情从头到尾说清楚，谁也别想拦着我往下讲。'}),
    shot(4,{duration:2,image_prompt:'阿烈跪在崖顶的岩面上。'}),
  ];
  const risks=boardRisks(board,assets);
  assert.deepEqual(Object.keys(risks),['2','3']);
  assert.match(risks[2][0],/没有交代怎么变的/);
  assert.match(risks[3][0],/才能说完/);
  // 代码镜头的画面会跟着配音延长，不算易重拍
  assert.deepEqual(boardRisks([{...board[2],seq:1,code:true}],assets),{});
  const issues=checkBoard(board,assets);
  // 短于模型最短秒数的镜头不再提示：出片按最短秒数生成，成片剪到分镜时长
  assert.doesNotMatch((issues[4] ?? []).join(''),/计费|可以和相邻镜头合并/);
  assert.equal(risks[4],undefined);
});

test('段内有切点的镜头不计入“连续 4 镜同景别”',()=>{
  const same=[1,2,3,4].map(seq=>shot(seq));
  assert.match(checkBoard(same,assets)[4].join(''),/连续 4 个镜头都是中景/);
  const cut=same.map(s=>s.seq===3?{...s,video_prompt:'0–2秒 中景，阿烈望向前方；2–5秒 切至手部特写，阿烈握紧拳头。'}:s);
  assert.equal(checkBoard(cut,assets)[4],undefined);
  assert.match(segmentGuide,/“一镜”指一条分镜，也就是一次视频请求/);
});

test('提示词只有一套模板和一个字数标准；提交稿超长、多人接触镜未用提交稿都会被指出',()=>{
  assert.deepEqual(promptLimits,{firstFrame:[0,120],video:[0,200],videoPerSecond:25,submission:5000});
  assert.match(videoPromptGuide,/全项目只有这一套模板/);
  assert.match(videoPromptGuide,/首帧 image_prompt 不超过 120 字；按字段交稿的 video_prompt 每秒约 25 字、最多 200 字；提交稿.*上限 5000 字/);
  const body='全程一个镜头，不切换。起幅：阿烈@图片1的右手已经紧握着酋长@图片2的左手腕。镜头停在这个画面直到结束，风吹着两人的头发。';
  const paragraph={characters:['阿烈','酋长'],emotion:'咬紧牙关→眼睛睁大',video_prompt:submissionMark+'\n'+body};
  assert.deepEqual(submissionIssues(paragraph),[]);
  assert.match(submissionIssues({...paragraph,video_prompt:paragraph.video_prompt+'岩'.repeat(5000)}).join(''),/超过 5000 字上限/);
  const contact={characters:['阿烈','酋长'],action:'阿烈抓住酋长的手腕。',video_prompt:'阿烈抓住酋长的手腕，两人停住。'};
  assert.equal(wantsSubmission(contact),true);
  assert.equal(wantsSubmission({...contact,video_prompt:paragraph.video_prompt}),false);
  assert.equal(wantsSubmission({...contact,characters:['阿烈']}),false);
  assert.equal(wantsSubmission({...contact,video_prompt:''}),false);
});

const line='Please stay close to me and do not look back.';
const speechShot={seq:1,duration:6,scene:'山谷',characters:['阿烈','父亲','母亲'],speaker:'阿烈',line,action:'阿烈看着父亲。',image_prompt:'阿烈站在父亲面前。',video_prompt:'阿烈看着父亲。',framing:'中景',camera:'固定',code_template:''};

test('英语按词数估算，中文与混合台词不重复计数，不改动原文',()=>{
  const timing=estimateSpeech(line);assert.equal(timing.words,10);assert.equal(timing.characters,0);assert.equal(timing.seconds,4);
  assert.equal(estimateSpeech("Don't move.").words,2);
  assert.equal(estimateSpeech('现在快跑，Stay with me.').seconds,2.2);
  const s={...speechShot,characters:['阿烈']},before=structuredClone(s);
  assert.ok(!(checkBoard([s],[])[1] || []).some(s=>s.includes('台词大约要')),'6秒镜头不应按英文字符数误报');
  assert.deepEqual(s,before);
});

test('英语确实过长仍提示加时或拆镜，不能把估算当成真实试配音',()=>{
  const s={...speechShot,duration:4,line:Array(30).fill('hello').join(' '),characters:['阿烈']};
  const issues=checkBoard([s],[])[1];
  assert.ok(issues.some(s=>s.includes('大约要 12 秒')));
  assert.ok(issues.some(s=>s.includes('实际以试配音为准，不删改原台词')));
  assert.equal(s.line,Array(30).fill('hello').join(' '));
});

test('入画角色的画外音不再开口，不误报多人同框口型；旧动作标注同样有效',()=>{
  for(const s of [{...speechShot,speech_mode:'voiceover'},{...speechShot,action:'阿烈的内心独白，他握紧拳头。'}]) {
    assert.equal(speechMode(s),'voiceover');
    assert.ok(!(checkBoard([s],[])[1] || []).some(s=>s.includes('同框时说台词')));
  }
  assert.ok((checkBoard([speechShot],[])[1] || []).some(s=>s.includes('同框时说台词')),'普通对白保留口型风险提示');
  assert.equal(speechMode({...speechShot,action:'阿烈不是内心独白，他对父亲说话。'}),'onscreen');
  assert.equal(speechMode({...speechShot,speech_mode:'onscreen',action:'阿烈的内心独白。'}),'onscreen','显式方式优先');
});

test('剧本规则检查：时长、开场、长台词、说话人与场景数',()=>{
  const assets=[{type:'character',name:'林夏'}];
  const script='【场景1】客厅\n△林夏推门进来。\n林夏：你怎么还在这里？\n周衡：我等你。';
  const checks=checkScript(script,assets,creativeBrief({premise:'片长：10秒',episode_count:1},1));
  const by=item=>checks.find(c=>c.item===item);
  assert.equal(by('开场节奏').pass,true);
  assert.equal(by('角色与设定库一致').pass,false);
  assert.match(by('角色与设定库一致').comment,/周衡/);
  assert.equal(by('场景数量').pass,true);
  assert.match(by('预计时长').comment,/目标 10 秒/);
  assert.equal(checkScript('林夏：好。',[],{silent:true}).find(c=>c.item==='无对白要求').pass,false);
});

test('统一模板按固定栏目顺序渲染，缺栏目直接报出',()=>{
  const values=Object.fromEntries(Object.keys(videoPromptFields).map(key=>[key,videoPromptFields[key]+'内容']));
  const text=renderVideoPrompt(values);
  assert.equal(text.split('\n').length,Object.keys(videoPromptFields).length);
  assert.ok(text.startsWith('【场景与参考】'));
  assert.throws(()=>renderVideoPrompt({...values,ending:' '}),/镜尾与剧情落点/);
});
