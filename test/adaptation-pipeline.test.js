import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { assertPublicUrl, isBlockedIp } from '../apps/service/reference-ingest.js';

function tempEnv(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-p0-3-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = openWorkspace(path.join(root, 'home'));
  const useCases = createUseCases(workspace);
  const caller = { kind: 'host', actor: 'agent:claude', canApprove: false };
  return { root, workspace, useCases, caller };
}

test('reference-ingest blocks loopback, RFC1918, cloud metadata, and non-global IPv6 SSRF targets', async () => {
  assert.equal(isBlockedIp('127.0.0.1'), true);
  assert.equal(isBlockedIp('10.0.0.5'), true);
  assert.equal(isBlockedIp('169.254.169.254'), true);
  assert.equal(isBlockedIp('192.168.1.10'), true);
  assert.equal(isBlockedIp('::1'), true);
  assert.equal(isBlockedIp('fc00::1'), true);
  assert.equal(isBlockedIp('::ffff:127.0.0.1'), true);
  assert.equal(isBlockedIp('93.184.216.34'), false);

  await assert.rejects(() => assertPublicUrl('http://127.0.0.1:4870/api/hosts'), /私有|内网/);
  await assert.rejects(() => assertPublicUrl('http://localhost/secret'), /本机|内网/);
  await assert.rejects(() => assertPublicUrl('file:///etc/passwd'), /http 或 https/);
  await assert.rejects(
    () => assertPublicUrl('https://evil.example.com/a.mp4', { resolveDns: async () => [{ address: '169.254.169.254', family: 4 }] }),
    /内网地址/
  );
  const ok = await assertPublicUrl('https://cdn.example.com/sample.mp4', { resolveDns: async () => [{ address: '93.184.216.34', family: 4 }] });
  assert.equal(ok.addresses[0], '93.184.216.34');
});

test('1-to-N adaptation pipeline caches same source, forks branches, and compiles into fresh OpenBacklot project', async t => {
  const { root, useCases, caller } = tempEnv(t);

  const first = await useCases.adaptAnalyze({
    title: '夜班电梯疑云',
    storyText: '深夜写字楼电梯在 13 层骤停，屏幕弹出陌生人的求救信息，反转发现发信人是十年前失踪的保安。',
    causality: {
      motivation: '加班员工只想早点回家',
      trigger: '电梯在不存在的 13 层骤停并弹出匿名求救',
      reaction: '员工惊恐核对门缝细节与监控倒影',
      outcome: '监控屏幕揭示发信人正是身旁镜中人'
    }
  });
  assert.equal(first.reused, false);
  assert.equal(first.analysis.directions.length, 3);
  assert.equal(first.sopUri, 'openbacklot://skills/adaptation');

  // Same source reuses analysis cache
  const second = await useCases.adaptAnalyze({
    storyText: '深夜写字楼电梯在 13 层骤停，屏幕弹出陌生人的求救信息，反转发现发信人是十年前失踪的保安。'
  });
  assert.equal(second.reused, true);
  assert.equal(second.analysis.sourceHash, first.analysis.sourceHash);

  // Create 2 independent adaptation runs under 1 source (1-to-N)
  const runA = useCases.adaptDraftRun({
    sourceHash: first.analysis.sourceHash,
    directionId: 'period-intrigue',
    title: '古宅密梯·夜宴迷案'
  });
  const runB = useCases.adaptDraftRun({
    sourceHash: first.analysis.sourceHash,
    duplicateFromRunId: runA.run.runId,
    directionId: 'cyber-motion-comic',
    title: '赛博轨道梯·十三号协议'
  });
  assert.notEqual(runA.run.runId, runB.run.runId);
  assert.equal(runB.run.parentRunId, runA.run.runId);

  const listing = useCases.adaptListSources();
  assert.equal(listing.sources.length, 1);
  assert.equal(listing.sources[0].runCount, 2);

  // Compile runB into a real OpenBacklot project
  const compiled = useCases.adaptCompileRun({
    sourceHash: first.analysis.sourceHash,
    runId: runB.run.runId,
    path: path.join(root, 'compiled-cyber-drama')
  }, caller);
  assert.ok(compiled.projectId);
  assert.equal(compiled.adaptationMeta.sourceHash, first.analysis.sourceHash);
  assert.equal(fs.existsSync(path.join(compiled.path, '.openbacklot', 'adaptation-meta.json')), true);

  const sb = useCases.getContent({ projectId: compiled.projectId, kind: 'storyboard', episode: 1 }, caller);
  assert.equal(sb.accepted.value.shots.length, 3);
  assert.equal(sb.accepted.value.shots[0].code_template, 'still');
});

test('参考片节奏只继承明确且未越界的标注，分镜指南按本剧原句估读',async t=>{
  const {root,useCases,caller}=tempEnv(t);
  t.after(()=>useCases.close());
  const filePath=path.join(root,'reference.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=blue:s=128x128:d=5','-c:v','mpeg4',filePath]);
  const beats=[{sourceStart:1,sourceEnd:3,duration:2},{sourceStart:4,sourceEnd:6,duration:2},{duration:2}];
  const {analysis}=await useCases.manageProject({action:'adapt_analyze',options:{filePath,beats}},caller);
  assert.equal(analysis.beats[0].sourceStart,1);
  assert.equal(analysis.beats[1].sourceStart,undefined);
  const {sourceHash}=analysis;
  const {run}=await useCases.manageProject({action:'adapt_draft',options:{sourceHash,beats:beats.map(b=>({
    ...b,action:'甲拿出一封信',speaker:'主角A',line:'这封信原本是要在你离开的时候才交给你的。'
  }))}},caller);
  const {projectId}=await useCases.adaptCompileRun({sourceHash,runId:run.runId,path:path.join(root,'rehearse')},caller);
  const args={projectId,kind:'storyboard',episode:1};
  const {shots}=useCases.getContent(args,caller).accepted.value;
  assert.match(shots[0].camera_reason,/参考片 1–3 秒/);
  assert.ok(shots.slice(1).every(s=>!s.camera_reason.includes('参考片')));
  const advice=useCases.getWritingGuide(args).craftAdvice;
  assert.equal(advice.primary.id,'K09');
  assert.match(advice.primary.reason,/估读/);
});

test('拉片改编与剪辑共用切点和音轨测量，候选不生成剧本标注',async t=>{
  const {root,useCases,caller}=tempEnv(t);
  t.after(()=>useCases.close());
  const filePath=path.join(root,'reference-sound.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=black:s=128x128:r=30000/1001:d=3',
    '-f','lavfi','-i','sine=frequency=440:duration=3','-vf',"drawbox=color=white:t=fill:enable='gte(n,31)'",
    '-c:v','libx264','-c:a','aac',filePath]);
  const result=await useCases.manageProject({action:'adapt_analyze',options:{filePath}},caller);
  const {mediaSummary:s,beats}=result.analysis;
  assert.equal(s.cutTiming,'pts-us');
  assert.deepEqual(s.seen,{picture:true,sound:true});
  assert.equal(s.sound.firstSound,0);
  assert.deepEqual(s.cuts,[1.034366]);
  assert.ok(beats.every(b=>b.sourceStart==null));
  assert.deepEqual((await useCases.adaptAnalyze({filePath},caller)).analysis.mediaSummary,s);
});
