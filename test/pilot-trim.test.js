import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMedia } from '../apps/service/media.js';
import { safePilotCuts } from '../apps/service/pilot-trim.js';
import { run, probe } from '../packages/media/tools.js';

async function fixture(t, audio) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'ob-pilot-trim-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const src = path.join(root,'source.mp4'), output = path.join(root,'trim.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=160x96:rate=25:duration=2.8',
    '-f','lavfi','-i','sine=frequency=330:duration=2.8','-vf','drawbox=color=black:t=fill:enable=lt(t\\,0.6)',
    ...(audio ? [] : ['-af','volume=0:enable=lt(t\\,1.0)']),'-c:v','libx264','-preset','ultrafast','-c:a','aac',src]);
  const original = { id:'raw', kind:'video',slot:'shot/E001/s1/video',state:'candidate',inputs:{
    storyboardRevision:'board',shotId:'s1',seq:1,shotInputs:{line:'等一下。'}
  }};
  const plan = {id:'p',template:'delivery',state:'running',spec:{directorPilot:true,boardRevision:'board',episode:1,shotIds:['s1']}};
  const versions = [original];
  const project = { root, manifest:{projectId:'test'}, plans:{plan:()=>plan},media:{
    getMedia:id=>versions.find(v=>v.id===id), listSlot:()=>({versions}), mediaPath:()=>src,
    hasOperation:()=>false, addMedia(slot,bytes,opts) {
      const v = { id:'trim',kind:'video',slot,state:'candidate',inputs:opts.inputs };
      versions.push(v); fs.writeFileSync(output,bytes); return v;
    }
  }};
  const svc = createMedia({handle:()=>project});
  const call = overrides=>svc.attachMedia({projectId:'test',planId:'p',repairFromMediaId:'raw',operationId:'pilot-trim-raw',
    localRepair:{autoTrim:true},...overrides},{kind:'user',canApprove:true});
  return {plan,versions,call,output};
}

test('导演托管仅裁静音黑头并保留候选，同键并发和重放不会生成第二条',async t=>{
  const {plan,versions,call,output} = await fixture(t,false);
  await assert.rejects(call({shot:'s2'}),/不一致/);
  await assert.rejects(call({episode:2}),/不一致/);
  plan.state = 'paused';
  await assert.rejects(call(),/运行中/);
  plan.state = 'running';
  plan.spec.directorPilot=false;
  await assert.rejects(call(),/导演托管/);
  plan.spec.directorPilot=true;
  const [first,second] = await Promise.all([call(),call()]);
  assert.equal(first.media.state,'candidate');
  assert.equal(first.autoApproved,false);
  assert.equal(second.duplicate,true);
  assert.equal(second.media.id,first.media.id);
  assert.equal(versions.length,2);
  const actual = await probe(output);
  assert.ok(Math.abs(actual.video.duration-2.2)<0.1,String(actual.video.duration));
  fs.rmSync(output);
  assert.equal((await call()).duplicate,true);
  assert.ok(!fs.existsSync(output));
  await assert.rejects(call({repairFromMediaId:'trim'}),/原始/);
  await assert.rejects(call({operationId:'another'}),/修补结果/);
});

test('黑头含声音和无安全裁点时暂停，处理期间计划暂停不写入',async t=>{
  const {plan,versions,call} = await fixture(t,true);
  await assert.rejects(call(),/没有安全裁点/);
  assert.equal(versions.length,1);
  const silent = await fixture(t,false);
  const pending = silent.call();
  silent.plan.state='paused';
  await assert.rejects(pending,/运行中/);
  assert.equal(silent.versions.length,1);
  assert.equal(plan.state,'running');
  assert.throws(()=>safePilotCuts({video:{duration:3},audio:{silences:[[0,1]]}},true),/安全裁点/);
  assert.deepEqual(safePilotCuts({video:{duration:3,freezeIntervals:[[2.2,3]]},audio:{silences:[[1.4,3]]}},true),{tailCut:0.65});
});
