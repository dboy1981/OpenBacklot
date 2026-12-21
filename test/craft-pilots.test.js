import test from 'node:test';
import assert from 'node:assert/strict';
import { selectCraftAdvice } from '../packages/production/craft-knowledge.js';
import { shotBindingMark } from '../apps/service/shot-refs.js';
import { inspectGate } from '../packages/production/shot-gates.js';
import { writingGuide } from '../packages/production/guides.js';
import { editAdvice, reviewAdvice } from '../apps/service/craft-evidence.js';
import { createProductionAudit } from '../apps/service/production-audit.js';
import { subtitleCraft } from '../packages/media/compose.js';
import { buildDynamicAss } from '../packages/media/asr-align.js';

const scene = (a,b) => [a,b].map((action,i)=>({action,scene:'站台',seq:i+7}));
const seam = { sameSpace:true,reason:'切换原声',fromSeq:3,toSeq:4,at:4.1 };
const cut = { seq:4,text:'递给他车票',start:2,end:3,out:2.5,at:6.3 };
const examples = [
  ['K04',{stage:'episode',script:'△她忽然改口。'},{script:'△她看到来电。\n△她忽然改口。'},'隐藏人物动机'],
  ['K07',{stage:'episode',script:'△车门关上了。\n小李：车门关上了。'},{script:'△车门关上了。\n小李：你还要走？'},'这是反讽'],
  ['K11',{stage:'storyboard',shots:scene('车票在站长手里','车票已在旅客手里')},{shots:scene('车票在站长手里，他递给旅客','车票在旅客手里')},'隐藏换票过程'],
  ['K17',{stage:'shot_prompt',shots:scene('窗光从左侧','窗光从右侧')},{shots:scene('窗光从左侧','反打，窗光从右侧')},'风格化闪光'],
  ['K23',{stage:'review',seams:[seam]},{seams:[{...seam,sameSpace:false}]},'这里刻意静默'],
  ['K27',{stage:'edit',cuts:[cut]},{cuts:[{...cut,out:3}]},'改为画外暗示']
];
for(const [id,input,exception,reverse] of examples){
  test(id+' 本版有可定位的线索',()=>{
    const a=selectCraftAdvice(input);
    assert.equal(a.primary.id,id);
    assert.equal(a.primary.status,'待试片');
    assert.equal(a.primary.options.length,2);
    assert.equal(selectCraftAdvice({...input,enabled:false}),null);
    assert.equal(selectCraftAdvice({...input,paused:[id]}),null);
  });
  test(id+' 反例不打扰',()=>assert.equal(selectCraftAdvice({...input,...exception}),null));
  test(id+' 作者改口后撤回',()=>assert.equal(selectCraftAdvice({...input,intentTexts:[reverse]}),null));
}

test('按剧本版本撤回旧建议，不能把分镜专题混入剧本',()=>{
  const a=writingGuide('episode',{text:examples[0][1].script,craft:{revision:'A'}});
  const b=writingGuide('episode',{text:examples[0][2].script,craft:{revision:'B'}});
  assert.equal(a.craftAdvice.primary.id,'K04');
  assert.equal(b.craftAdvice,undefined);
  assert.deepEqual(b.situationalTopics.active,[]);
  assert.notEqual(a.guideDigest,b.guideDigest);
});

test('G18–21 只提醒，同镜不同时段、台词、音效、后配和非锁词均豁免',()=>{
  const gate=(video_prompt,extra={},ctx={})=>inspectGate({aspectRatio:'portrait',dialogueLocks:['逐字保留“别回头”'],
    shots:[{seq:1,duration:5,characters:['甲'],speech_mode:'onscreen',line:'别回头',video_prompt,...extra}],...ctx})
    .findings.filter(f=>['G18','G19','G20','G21'].includes(f.id));
  const hits=gate('固定机位，360 度环绕，8k, masterpiece, photorealistic，极宽横向全景，左右两侧远端人物同框。甲说{快跑}');
  assert.deepEqual(hits.map(f=>f.id),['G18','G19','G20','G21']);
  assert.ok(hits.every(f=>f.level==='warn'&&f.fix));
  for(const text of ['先固定机位，随后急速推进','固定机位，不要急速推进','镜头1【固定机位】甲停住。镜头2【急速推进】乙转身。','固定机位，<急速推进>','甲说{固定机位，急速推进}'])
    assert.deepEqual(gate(text,{speech_mode:'voiceover'}),[]);
  assert.deepEqual(gate('甲说{别回头！}'),[]);
  assert.deepEqual(gate('横向全景，左右两端同框',{}, {aspectRatio:'landscape',dialogueLocks:[]}),[]);
});

test('成片审片只引用本版时间线与相同原片的标注，保留一个主建议',()=>{
  const p={media:{reviewsFor:()=>[{media:'a',highlights:[{...cut,evidence:cut.text}]}]}};
  const m={id:'v1',inputs:{timeline:[{seq:3,take:{mediaId:'a'},sourceRanges:[{start:0,end:2.5}],end:4.1}]}};
  const advice=reviewAdvice(p,m,[{seq:3,scene:'车内'},{seq:4,scene:'车内'}],[seam],false);
  assert.equal(advice.primary.id,'K23');
  assert.equal(advice.more[0].id,'K27');
  assert.equal(reviewAdvice(p,m,[],[],true),null);
  m.inputs.timeline[0].take.mediaId='other';
  assert.equal(reviewAdvice(p,m,[],[],false),null);
  const plan={clips:[{id:'a',start:0,end:2.5,speed:1}]};
  const index=new Map([['a',[cut]]]);
  assert.equal(editAdvice({},m,plan,{intervals:[]},index).primary.id,'K27');
  assert.equal(editAdvice({},m,plan,{intervals:[]},index,'画外暗示'),null);
});

test('巡检按计划与版本隔离，配音只影响该镜和两侧接缝，未知订单保留原编号',()=>{
  const audit=createProductionAudit();
  const rows=[1,2,3].map(seq=>({seq,id:'s00'+seq}));
  rows[0].unknown={jobId:'job-original'};
  const selected=new Map();
  const project={manifest:{projectId:'P'},media:{mediaPath:()=>new URL(import.meta.url),measurement:()=>({duration:6})}};
  const input={project,selected,plan:{id:'plan1',spec:{episode:1}},rows,board:{id:'r1',value:{shots:rows.map(r=>({...r,line:'等我',duration:5}))}},assetsRevision:'A',portraits:[],reports:[]};
  const first=audit(input);
  assert.deepEqual(first.changes,[1,2,3]);
  assert.equal(first.pending.find(x=>x.code==='UNKNOWN_ORDER').jobId,'job-original');
  assert.equal(first.needsViewingCount,3);
  assert.deepEqual(audit(input).changes,[]);
  selected.set('s002',{voice:{id:'new',state:'accepted',digest:'voice'}});
  const delta=audit(input);
  assert.deepEqual(delta.changes,[2]);
  assert.deepEqual(delta.seams,[[1,2],[2,3]]);
  assert.equal(delta.pending.find(x=>x.seq===2).timing.source,'unmeasured');
  selected.set('s002',{voice:{id:'bound',digest:'voice',decision:{verdict:'accepted',note:shotBindingMark(input.board.value.shots[1])}}});
  const measured = audit(input);
  assert.equal(measured.pending.find(x=>x.seq===2).timing.overrun,true);
  assert.deepEqual(audit(input).changes,[]);
  input.board.id='r2';
  input.board.value.shots[0].line='走吧';
  assert.deepEqual(audit(input).changes,[1]);
  input.plan.id='plan2';
  assert.equal(audit(input).baseline,true);
});

test('烧录字幕按渠道设置安全区和字号，快句只给建议，原文和时码不动',()=>{
  const cues=[{start:0,end:.1,text:'别回头看'}];
  const layout=subtitleCraft(cues,{width:1080,height:1920},'cn-microdrama-vertical');
  assert.equal(layout.marginV,576);
  assert.ok(layout.fontSize>=layout.minFontPx);
  assert.equal(layout.fast[0].cps,40);
  assert.match(buildDynamicAss(cues,{width:1080,height:1920,layout}),/,65,152,576,1/);
  assert.deepEqual(cues,[{start:0,end:.1,text:'别回头看'}]);
});
