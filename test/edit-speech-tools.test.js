import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { run, locate, probe } from '../packages/media/tools.js';
import { renderWebMotionFrame } from '../packages/media/web-motion.js';
import { normalizeStageSpec } from '../packages/media/knowledge-stage.js';
import { applyMotionOverlaysToVideo, normalizeMotionOverlays, resolveOverlayTiming, runEditMotion, planMotionBatchUpdate } from '../apps/service/edit-motion.js';
import { motionSpans, planSpeechEdit } from '../apps/service/edit-speech.js';
import { listen } from '../apps/service/edit-listen.js';
import { localSeam, localSeamRanges } from '../apps/service/video-tools.js';

const needsMedia = { skip: !locate().ffmpeg || !locate().ffprobe };
function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-speech-'));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  return root;
}

test('speech_edit uses one clock and keeps original animation frames through successive cuts', () => {
  const id = randomUUID(), file = '剪辑/动效层/' + id + '.mov';
  const state = { assets:[], plan:{clips:[{start:0,end:10,speed:1}],
    motionOverlays:[{id,file,start:2,end:7},{id:randomUUID(),file,start:8,end:9}],
    callouts:[{start:1,end:2}],sfxCues:[{at:1.1},{at:6.5}] }};
  const cuts=[{start:1,end:2},{start:3,end:4},{start:6,end:6.5}];
  const {plan,speechEdit}=planSpeechEdit(state,{cuts},[{start:0,end:5,text:'保留'}],p=>p);
  assert.deepEqual(speechEdit.reviewLines,[1]);
  assert.deepEqual(plan.callouts,[]);
  assert.deepEqual(plan.sfxCues,[{at:4}]);
  assert.equal(plan.motionOverlays[1].start,5.5);
  assert.deepEqual(plan.motionOverlays[0].sourceRanges,[{start:0,end:1},{start:2,end:4},{start:4.5,end:5}]);
  const [ov]=normalizeMotionOverlays(plan.motionOverlays);
  assert.deepEqual(motionSpans(ov,[{start:1.5,end:3}]),[{start:0,end:.5},{start:3,end:4},{start:4.5,end:5}]);
  assert.equal(state.plan.motionOverlays[0].start,2);
  assert.throws(()=>normalizeMotionOverlays([{...ov,sourceRanges:[{start:0,end:'1,split'}]}]));
  state.plan.clips[0].locked=true;
  assert.throws(()=>planSpeechEdit(state,{cuts},[],p=>p),/锁定/);
});

test('listen matches a short interval to the actual take and refuses false certainty at a seam',needsMedia,async t=>{
  const dir=temp(t);
  const file=id=>path.join(dir,id+'.wav');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','anoisesrc=color=pink:sample_rate=16000:duration=6:seed=120',file('raw')]);
  await run('ffmpeg',['-v','error','-ss','1.17','-i',file('raw'),'-t','4',file('out')]);
  const plan={clips:[{id:'raw',start:1,end:4,volume:1,speed:1},{id:'raw',start:4,end:5,volume:1,speed:1}]};
  const s={assets:[{id:'raw',kind:'video',duration:6,hasAudio:true}],outputs:[{id:'out',kind:'output',duration:4,revision:5}],history:[{revision:5,plan}]};
  const sample=(start,end)=>listen(s,{id:'out',start,end,align:true},file);
  const {listening:{alignment:a}}=await sample(.8,1.3);
  assert.equal(a.state,'matched');
  assert.ok(Math.abs(a.sourceStart-1.97)<.003 && Math.abs(a.timelineStart-.97)<.003);
  assert.equal((await sample(2.7,3.2)).listening.alignment.state,'uncertain');
  await run('ffmpeg',['-v','error','-y','-f','lavfi','-i','anullsrc=sample_rate=16000:duration=4',file('out')]);
  assert.equal((await sample(.5,1)).listening.alignment.state,'uncertain');
});

test('rendering a speech cut skips the deleted motion frames',needsMedia,async t=>{
  const root=temp(t),input=path.join(root,'base.mp4'),output=path.join(root,'result.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=96x96:r=25:d=2',input]);
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s=96x96:r=25:d=1[a];color=green:s=96x96:r=25:d=1[b];color=blue:s=96x96:r=25:d=1[c];[a][b][c]concat=n=3:v=1:a=0','-c:v','qtrle',path.join(root,'layer.mov')]);
  await applyMotionOverlaysToVideo({p:{root},input,output,width:96,height:96,duration:2,
    overlays:[{start:0,end:2,file:'layer.mov',sourceRanges:[{start:0,end:1},{start:2,end:3}]}]});
  const pixel=async at=>(await run('ffmpeg',['-v','error','-ss',String(at),'-i',output,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'])).stdout;
  assert.ok((await pixel(.5))[0]>200);
  assert.ok((await pixel(1.5))[2]>200);
});

test('host_compare and host_note leave the face clear except during explicit detail shots',needsMedia,async t=>{
  const dir=temp(t);
  assert.throws(()=>normalizeStageSpec({layout:'host_compare',details:[{start:0,end:2,side:'left'},{start:1,end:3,side:'right'}]}),/重叠/);
  const {stdout:png}=await run('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s=96x96','-frames:v','1','-c:v','png','-f','image2pipe','pipe:1']);
  const img='data:image/png;base64,'+png.toString('base64');
  for(const [layout,at,visible] of [['host_compare',0,true],['host_compare',1.5,false],['host_compare',2.2,true],['host_note',1,true]]){
    const output=path.join(dir,layout+at+'.png');
    const stage={layout,details:[{start:1,end:2,side:'left',label:'细节'}],items:[{at:.5,title:'提示'}]};
    await renderWebMotionFrame({at,output,spec:{template:'knowledge_stage',transparent:true,aspectRatio:'portrait',resolution:'720p',duration:3,stage},assets:{primary:img,secondary:img}});
    const {stdout}=await run('ffmpeg',['-v','error','-i',output,'-vf','format=rgba,alphaextract,scale=100:100','-pix_fmt','gray','-f','rawvideo','pipe:1']);
    assert.equal(stdout[5050]===0,visible);
    assert.ok(stdout[1525]>200);
  }
});

test('overlay timing update respects explicit duration, start-only shift, and reuses rendered mov without Chrome', async t => {
  const root = temp(t);
  const idA = randomUUID();
  const idB = randomUUID();
  const relA = `剪辑/动效层/${idA}.mov`;
  const relB = `剪辑/动效层/${idB}.mov`;
  fs.mkdirSync(path.join(root, '剪辑/动效层'), { recursive: true });
  fs.writeFileSync(path.join(root, relA), Buffer.from('fake-mov-a'));
  fs.writeFileSync(path.join(root, relB), Buffer.from('fake-mov-b'));

  // Regression: explicit duration must not be shadowed by stale prev.end
  assert.deepEqual(
    resolveOverlayTiming({ start: 51.4, end: 66.2 }, { start: 51.4, duration: 11.95 }),
    { start: 51.4, end: 63.35, duration: 11.95 }
  );
  // Start-only shift keeps original span
  assert.deepEqual(
    resolveOverlayTiming({ start: 66.2, end: 77.75 }, { start: 63.35 }),
    { start: 63.35, end: 74.9, duration: 11.55 }
  );

  const state = {
    assets: [],
    plan: {
      clips: [],
      ratio: '9:16',
      motionOverlays: [
        { id: idA, start: 51.4, end: 66.2, file: relA, spec: { template: 'custom_html', html: '<div/>', duration: 14.8, resolution: '720p', theme: 'midnight', title: '03b' } },
        { id: idB, start: 66.2, end: 77.75, file: relB, spec: { template: 'custom_html', html: '<div/>', duration: 11.55, resolution: '720p', theme: 'midnight', title: '04a' } }
      ]
    }
  };
  let committed = null;
  const commit = next => { state.plan = next; committed = next; };

  // Trim 03b via start+duration only: reuses existing .mov and records sourceRanges
  const resTrim = await runEditMotion({
    p: { root }, s: state,
    spec: { action: 'update', placement: 'overlay', id: idA, start: 51.4, duration: 11.95 },
    folder: () => path.join(root, '剪辑'), fileOf: () => {}, ingestFile: () => {}, commit, seconds: () => 100
  });
  assert.equal(resTrim.reusedRender, true);
  assert.equal(resTrim.overlay.end, 63.35);
  assert.equal(resTrim.overlay.file, relA);
  assert.deepEqual(resTrim.overlay.sourceRanges, [{ start: 0, end: 11.95 }]);

  // Shift 04a via start only: reuses existing .mov with zero sourceRanges needed
  const resShift = await runEditMotion({
    p: { root }, s: state,
    spec: { action: 'update', placement: 'overlay', id: idB, start: 63.35 },
    folder: () => path.join(root, '剪辑'), fileOf: () => {}, ingestFile: () => {}, commit, seconds: () => 100
  });
  assert.equal(resShift.reusedRender, true);
  assert.equal(resShift.overlay.start, 63.35);
  assert.equal(resShift.overlay.end, 74.9);
  assert.equal(resShift.overlay.file, relB);
  assert.equal(resShift.overlay.sourceRanges, undefined);
  assert.equal(normalizeMotionOverlays(committed.motionOverlays).length, 2);

  // batch_update keeps timing-only tasks minimal so they hit the reuse fast path
  const tasks = planMotionBatchUpdate(state, {
    action: 'batch_update',
    placement: 'overlay',
    items: [
      { id: idA, start: 50, duration: 10 },
      { id: idB, start: 60 }
    ]
  });
  assert.equal(tasks[0].spec.start, 50);
  assert.equal(tasks[0].spec.end, 60);
  assert.equal(tasks[0].spec.html, undefined);
  assert.equal(tasks[1].spec.start, 60);
  assert.equal(tasks[1].spec.end, 71.55);
  assert.equal(tasks[1].spec.html, undefined);
});

test('speech_edit supports fine-tuning subtitle start and end alongside cuts', () => {
  const state = { assets: [], plan: { clips: [{ start: 0, end: 10, speed: 1 }] } };
  const cues = [
    { start: 0.5, end: 3.2, text: '第一句' },
    { start: 3.3, end: 7.0, text: '第二句' },
    { start: 7.2, end: 9.5, text: '第三句' }
  ];
  const { speechEdit } = planSpeechEdit(state, {
    cuts: [{ start: 3.0, end: 5.5 }],
    edits: [
      { line: 1, end: 2.95 },
      { line: 2, start: 5.55, end: 6.95, text: '第二句精校' }
    ]
  }, cues, p => p);
  assert.deepEqual(speechEdit.reviewLines, []);
  assert.deepEqual(speechEdit.cues, [
    { start: 0.5, end: 2.95, text: '第一句' },
    { start: 3.05, end: 4.45, text: '第二句精校' },
    { start: 4.7, end: 7.0, text: '第三句' }
  ]);
  assert.throws(() => planSpeechEdit(state, { edits: [{ line: 1 }] }, cues, p => p), /至少提供/);
  assert.throws(() => planSpeechEdit(state, { edits: [{ line: 1, start: 4, end: 3 }] }, cues, p => p), /结束晚于开始/);
});

test('listen envelope returns RMS dBFS profile distinguishing speech and silence', needsMedia, async t => {
  const dir = temp(t);
  const wav = path.join(dir, 'speech.wav');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi',
    '-i', 'sine=frequency=440:sample_rate=16000:duration=0.6[a];anullsrc=r=16000:cl=mono:d=0.6[b];sine=frequency=520:sample_rate=16000:duration=0.6[c];[a][b][c]concat=n=3:v=0:a=1',
    wav]);
  const s = { assets: [{ id: 's1', kind: 'audio', duration: 1.8, hasAudio: true }], outputs: [] };
  const res = await listen(s, { id: 's1', start: 0, end: 1.8, envelope: true, stepMs: 50 }, () => wav);
  const part = res.listening.parts[0];
  assert.equal(part.envelopeStepMs, 50);
  assert.ok(part.noiseFloorDb <= -50);
  assert.ok(part.peakDb >= -26 && part.peakDb > part.noiseFloorDb + 25);
  assert.ok(part.envelope.length >= 30);
  const startPoint = part.envelope.find(([time]) => time >= 0.1 && time <= 0.4);
  const midPoint = part.envelope.find(([time]) => time >= 0.8 && time <= 1.0);
  assert.ok(startPoint && startPoint[1] >= -26, 'initial tone should register clear speech-level dBFS');
  assert.ok(midPoint && midPoint[1] <= -50, 'middle silence should register low dBFS');
});

test('localSeam supports arbitrary ranges and localSeamRanges splices audio+video previews', needsMedia, async t => {
  const root = temp(t);
  const src = path.join(root, 'sample.mp4');
  await run('ffmpeg', ['-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=5:size=320x240:rate=25',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', src]);
  const project = {
    root,
    writeDerived(rel, buf) {
      const full = path.join(root, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, buf);
    }
  };
  const single = await localSeam(project, { file: src, kind: 'video' }, 0.5, 2.5, { maxSeconds: 30, width: 320 });
  assert.equal(single.hasAudio, true);
  assert.equal(single.cached, false);
  assert.ok(Math.abs(single.duration - 2.0) < 0.15);
  const singleCached = await localSeam(project, { file: src, kind: 'video' }, 0.5, 2.5, { maxSeconds: 30, width: 320 });
  assert.equal(singleCached.cached, true);

  const spliced = await localSeamRanges(project, { file: src, kind: 'video' }, [
    { start: 0.2, end: 1.4 },
    { start: 3.0, end: 4.5 }
  ], { width: 320 });
  assert.deepEqual(spliced.joins, [1.2]);
  assert.equal(spliced.hasAudio, true);
  assert.ok(Math.abs(spliced.duration - 2.7) < 0.2);
  const info = await probe(spliced.preview);
  assert.ok(info.video && info.audio && info.video.width <= 320);
});
