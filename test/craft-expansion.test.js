import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CRAFT_KNOWLEDGE, selectCraftAdvice, craftKnowledgeManual } from '../packages/production/craft-knowledge.js';
import { captionEvidence, editAdvice, retakeAdvice, reviewAdvice } from '../apps/service/craft-evidence.js';
import { alignDialogueToAudio } from '../packages/media/asr-align.js';

const board = (...shots)=>({stage:'storyboard',shots:shots.map((s,i)=>({seq:i+1,scene:'车站',characters:['甲'],...s}))});
const episode = (script,...earlier)=>({stage:'episode',script,previousEpisodes:earlier.map((text,i)=>({episode:i+1,text}))});
const review = fields=>({stage:'review',...fields});
const q='甲：谁拿走了车票？';
const wet={action:'甲浑身湿透'};
const look={action:'面对面对视',eye_direction:'left'};
const frame={image_prompt:'门已经打开',video_prompt:'起幅门紧闭，甲推门。'};
const hands={framing:'面部特写',business:'比出求救手势'};
const still={code_template:'still'};
const beat={duration:2,line:'请你告诉我到底是谁拿走了车票。',camera_reason:'参考片 12.5–14.5 秒'};
const crowd={...board({characters:['甲','乙','丙'],action:'最左侧人物的脸被挡住'}),aspectRatio:'portrait'};
const action={action:'转身接过车票，看清日期',line:'不对。',duration:3};
const examples=[
  ['K05',episode('旁白：故事发生在南方。','乙：你走还是留？'),episode('△甲转身出门。','乙：你走还是留？'),'这是单元剧'],
  ['K06',episode(q,q,q),episode(q,q,'乙：车票找到了。'),'刻意循环'],
  ['K08',episode('△仅观众可见：密码是六六八。\n甲：密码是六六八。'),episode('△仅观众可见：密码是六六八。\n△甲得知密码。\n甲：密码是六六八。'),'全知视角'],
  ['K09',board(beat),board({...beat,camera_reason:'呼应参考节拍'}),'台词跨镜'],
  ['K10',board(wet,{action:'甲衣服干爽'}),board(wet,{action:'甲擦干，衣服干爽'}),'这里是回忆'],
  ['K12',board(look,{...look,characters:['乙']}),board(look,{...look,characters:['乙'],eye_direction:'right'}),'同看第三人'],
  ['K13',crowd,{...crowd,aspectRatio:'landscape'},'故意遮住他'],
  ['K14',board(frame),board({...frame,image_prompt:'门还关着'}),'多视角回看'],
  ['K15',board({action:'反复皱眉',emotion:'很紧张'}),board({action:'反复皱眉',emotion:'很紧张',playable_verb:'遮掩'}),'表演克制'],
  ['K16',board(hands),board({...hands,camera:'下摇到手'}),'画外交代'],
  ['K18',board({light:'暗处',story_evidence:'看清车票日期'}),board({light:'暗处有补光',story_evidence:'看清车票日期'}),'不应看清'],
  ['K19',board(action),board({...action,duration:9}),'有意快放'],
  ['K20',board({video_prompt:'服装按@图片1，服装参考@视频1'}),board({video_prompt:'服装按@图片1，动作按@视频1'}),'分阶段换装'],
  ['K21',review({actionCut:{seq:3,at:2,quote:'转身',delta:-.3}}),review({}),'冲击回放'],
  ['K22',review({sceneCut:{seq:4,at:3,quote:'铃声'}}),review({}),'声音会提前暴露人物'],
  ['K24',board(still,{...still,action:'乙接过票',story_evidence:'凭票入场'}),board(still,{action:'乙接过票',story_evidence:'凭票入场'}),'有声画卷'],
  ['K25',review({captionPause:{seq:4,at:2,answerAt:4}}),review({}),'提前展示答案'],
  ['K26',review({repeatedFailure:{seq:2,numbers:[1,2],quote:'背景人物消失'}}),review({}),'不比较旧版']
];
for (const [id,input,negative,reverse] of examples) {
  test(id+' 按本版证据给建议，关停生效',()=>{
    const a=selectCraftAdvice(input);
    assert.equal(a?.primary.id,id);
    assert.equal(a.primary.status,'待试片');
    assert.equal(a.primary.options.length,2);
    assert.equal(a.primary.sourcesUri,'openbacklot://craft/'+id);
    assert.equal(selectCraftAdvice({...input,enabled:false}),null);
    assert.equal(selectCraftAdvice({...input,paused:[id]}),null);
  });
  test(id+' 反例不提示',()=>assert.equal(selectCraftAdvice(negative),null));
  test(id+' 作者改变意图后撤回',()=>assert.equal(selectCraftAdvice({...input,intentTexts:[reverse]}),null));
}

test('27 个编号唯一，打包后的出处手册与运行目录一致',()=>{
  assert.deepEqual(CRAFT_KNOWLEDGE.map(e=>e.id),Array.from({length:27},(_,i)=>'K'+String(i+1).padStart(2,'0')));
  assert.equal(fs.readFileSync(new URL('../plugins/cindy/manual/craft-knowledge/MANUAL.md',import.meta.url),'utf8'),craftKnowledgeManual());
});

test('同一原片动作内有重叠或缺口时只给一条，跨素材和连贯切点不猜',()=>{
  const clip=(id,start,end)=>({id,start,end,speed:1});
  const idx=new Map([['a',[{start:1,end:3,text:'转身接过车票'}]]]);
  const read=(start,id='a')=>editAdvice({}, {id:'output'}, {clips:[clip('a',0,2),clip(id,start,4)]}, {intervals:[]},idx);
  for (const n of [1.75,2.25]) {
    const r=read(n);
    assert.equal(r.primary.id,'K21');
    assert.equal(r.primary.positions[0].delta,n-2);
    assert.equal(r.more,undefined);
  }
  assert.equal(read(2),null);
  assert.equal(read(2.25,'b').primary.id,'K27');
});

test('成片引用本版硬切、静帧和声源，已有引声或纯听音时不推断画面',()=>{
  const p={media:{reviewsFor:()=>[]}};
  const m={id:'cut',inputs:{timeline:[{seq:1,take:{kind:'image'},end:3},{seq:2,start:3,end:6,take:{kind:'image'}}]}};
  const a={seq:1,scene:'家'},b={seq:2,scene:'车站',sfx_cues:'汽笛声'};
  const read=sound=>reviewAdvice(p,m,[a,b],[],sound);
  assert.equal(read(false).primary.id,'K22');
  assert.equal(reviewAdvice(p,m,[a,b],[],false,false),null);
  m.inputs.timeline[1].audioLead=.5;
  assert.equal(read(false),null);
  Object.assign(b,{scene:'家',action:'接过车票',story_evidence:'交接'});
  assert.equal(read(false),null);
  m.inputs.motionComic={};
  assert.equal(read(false).primary.id,'K24');
  assert.equal(read(true),null);
});

test('只有与原文相符的识别词时码才能定位揭示停顿，锁定只报告，跳过变速和裁剪',async()=>{
  const file=new URL(import.meta.url);
  const line='凶手是老李';
  const align=word=>alignDialogueToAudio({file,line,asrRunner:async()=>({
    speechRanges:[{start:.5,end:3}],words:[{word:'凶手是',start:.5,end:1.3},{word,start:2.3,end:3}]
  })});
  const row={seq:2,alignedCues:(await align('老李')).cues};
  const hit=captionEvidence(row,5,4);
  assert.deepEqual(hit,{captionPause:{seq:2,at:5.5,answerAt:7.3}});
  for (const diff of [{speed:2},{timelineClip:true},{start:1},{alignedCues:(await align('老张')).cues}])
    assert.equal(captionEvidence({...row,...diff},5,4),undefined);
  const m={id:'m',inputs:{timeline:[{seq:2,...hit}]}};
  const p={manifest:{premise:'锁定字幕时码'},media:{reviewsFor:()=>[]}};
  assert.equal(reviewAdvice(p,m,[],[],false,false),null);
  const advice=reviewAdvice(p,m,[],[],false);
  assert.equal(advice.primary.id,'K25');
  assert.match(advice.primary.reason,/仅报告/);
  assert.doesNotMatch(JSON.stringify(advice.primary.options),/分成|推近/);
  assert.equal(reviewAdvice(p,m,[],[],true),null);
});

test('同镜同分镜连续两版同项失败才提示，历史版本、换稿、不同症状和复核通过撤回',()=>{
  const take=n=>({id:'v'+n,number:n,digest:'d'+n,inputs:{seq:3,shotId:'s3',storyboardRevision:'b'}});
  const versions=[take(1),take(2)];
  const reviews=versions.map(v=>({media:v.id,outcome:'fail',checks:{motion:{conclusion:'fail',evidence:v.number+'s 手中车票突然消失'}}}));
  const p={media:{listSlot:()=>({versions}),reviewsFor:()=>reviews}};
  const get=()=>retakeAdvice(p,versions[1]);
  assert.equal(get().primary.id,'K26');
  assert.equal(retakeAdvice(p,versions[0]),null);
  versions[0].inputs.storyboardRevision='other';
  assert.equal(get(),null);
  versions[0].inputs.storyboardRevision='b';
  reviews[0].checks.motion.evidence='1s 手中车票突然变色';
  assert.equal(get(),null);
  reviews[0].checks.motion.evidence='1s 手中车票突然消失';
  reviews.push({media:'v2',outcome:'pass'});
  assert.equal(get(),null);
});
