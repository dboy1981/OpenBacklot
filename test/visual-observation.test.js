import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { perceptionQueue } from '../apps/service/perception-router.js';
import { applyPerceptualGuardrails } from '../packages/media/perceptual-packet.js';
import { compactMcpBody } from '../apps/service/mcp-compact.js';

const packet = {mediaId:'a',cacheKey:'clip',slot:'video',shotVideo:true,mediaSha256:'abc',
  operation:'inspect',requiredModalities:['visual'],coverage:{start:0,end:4,estimatedFrames:16,audioSeconds:0},
  currentExcerpt:{mime:'video/mp4',effectiveModality:'visual',plan:{span:4}},clocks:{sourceRange:[0,4]}};
const raw = {verdict:'fail',observedModalities:['visual','audio'],tailState:'右手扶墙', openingState:'空手',
  minimalDelta:'保留左侧人物',continuity:{verdict:'mismatch',evidence:'信封在右手消失'},
  evidence:[{severity:'fail',excerptRange:[2,3],issue:'道具消失'}],
  highlights:[{start:0,end:2,evidence:'走向门口'},{start:1,end:1.9,evidence:'重复'},
    {start:1.8,end:2.3,evidence:'跨过问题'},{start:3,end:4.2,evidence:'越界'},{start:3,end:4,evidence:'抬眼'}]};

test('只接受完整镜头的视觉记录，首尾对照必须有前镜附件，可用区间不跨过坏帧',()=>{
  const guarded = applyPerceptualGuardrails(raw,packet);
  assert.deepEqual(guarded.observedModalities,['visual']);
  assert.deepEqual(guarded.visual.highlights,[raw.highlights[0],raw.highlights[4]]);
  assert.equal(guarded.visual.continuity,undefined);
  const paired = applyPerceptualGuardrails(raw,{...packet,continuityAnchor:{mediaId:'prev'}});
  assert.equal(paired.visual.continuity.previousMediaId,'prev');
  assert.equal(paired.visual.continuity.verdict,'mismatch');
  for (const coverage of [{start:1},{start:0,crop:[0,0,1,1]},{start:0,window:[0,2]}])
    assert.equal(applyPerceptualGuardrails(raw,{...packet,coverage}).visual,undefined);
  const stills = applyPerceptualGuardrails(raw,{...packet,decomposed:{frames:[{time:0},{time:2}]}});
  assert.equal(stills.visual.openingState,'空手');
  assert.equal(stills.visual.tailState,undefined);
  assert.equal(stills.visual.highlights,undefined);
  assert.equal(applyPerceptualGuardrails({...raw,observedModalities:['audio']},packet).visual,undefined);
  assert.equal(applyPerceptualGuardrails({...raw,verdict:'uncertain'},packet).visual,undefined);
});

test('预算预留覆盖在途审片，同一请求只入队一次，错误项目的回执不生效',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const queue=perceptionQueue(db);
  const project={manifest:{projectId:'p'},media:{measurement:(_,k)=>k==='limits-v1'?{maxSampledFrames:16}:null}};
  const job=queue.enqueue({project,packet});
  assert.equal(queue.enqueue({project,packet}).key,job.key);
  assert.throws(()=>queue.enqueue({project,packet:{...packet,cacheKey:'other'}}),/预算/);
  const ack={key:job.key,phase:'create',taskId:'review'};
  assert.equal(queue.ack(ack,{manifest:{projectId:'other'}}),null);
  assert.equal(queue.getJob(job.key).phase,'create');
  queue.ack({...ack,error:'cancelled'},project);
  assert.ok(queue.enqueue({project,packet:{...packet,cacheKey:'other'}}).key);
  assert.equal(queue.poll().length,1);
});

test('交片已派发隔离审片时只交接任务号和机器告警，未派发仍给本地抽帧',()=>{
  const inspection={frames:[{path:'test.png'}],perception:{jobKey:'a',jobPhase:'create'},findings:[{id:'M26'}]};
  const brief=compactMcpBody('attach_media',{dispatchPerception:true},{inspection});
  assert.equal(brief.inspection.frames,undefined);
  assert.equal(brief.inspection.perception.jobKey,'a');
  assert.equal(brief.inspection.findings[0].id,'M26');
  assert.equal(compactMcpBody('attach_media',{dispatchPerception:true},{inspection:{...inspection,perception:{error:'预算'}}}).inspection.frames.length,1);
});
