import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scorePlan, createScoreService, selectedLocalScore } from '../apps/service/local-score.js';
import { validateCutPlan } from '../packages/production/cut-plan.js';

test('从舞蹈分镜提取节拍、动作落点和精确时长', () => {
  const plan = scorePlan({ revision: 'dance', shots: [{ id: 'a', seq: 1, duration: 15,
    video_prompt: '全景 50mm，128BPM 放克街舞。0至3.75秒点脚，至7.5秒交叉，至11.25秒侧滑，14.53秒压帽檐。' }] });
  const { bpm, style, duration, hasDialogue } = plan.suggestion;
  assert.deepEqual({ bpm, style, duration, hasDialogue }, { bpm: 128, style: 'funk', duration: 15, hasDialogue: false });
  assert.deepEqual(plan.cues, [3.75,7.5,11.25,14.53]);
  assert.equal(scorePlan(null).suggestion.duration, 15);
});

test('时间轴重排、重复、变速与转场同时改变重音和对白区间', () => {
  const board = { revision: 'r1', shots: [
    { seq: 1, id: 'a', duration: 5, video_prompt: '0.5秒回头，2秒抬眼。', line: '谁在那里？' },
    { seq: 2, id: 'b', duration: 2, emotion: '紧张' }
  ] };
  const cut = validateCutPlan({ timeline: true, shots: [
    { seq: 2, shotId: 'b', in: 0, out: 2 },
    { seq: 1, shotId: 'a', in: 1, out: 5, speed: 2, transitionIn: { type: 'fade', duration: 0.25 } },
    { seq: 2, shotId: 'b', in: 1, out: 2 }
  ] });
  const plan = scorePlan(board, cut);
  assert.equal(plan.suggestion.style, 'suspense');
  assert.equal(plan.suggestion.duration, 4.75);
  assert.deepEqual(plan.dialogue, [{ start: 1.75, end: 3.75 }]);
  assert.deepEqual(plan.cues, [1.75, 2.25, 3.75]);
  assert.notEqual(plan.signature, scorePlan(board).signature);
});

test('离线选曲随项目移动，写分镜时沿用节拍，无效请求和链接不会访问外部文件', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-offline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = { root: path.join(root, 'before'), view: () => ({ accepted: null }) };
  fs.mkdirSync(project.root);
  const service = createScoreService({ handle: () => project, readCutPlan: () => null });
  const run = args => service.run({ projectId: 'test', episode: 1, ...args });
  assert.equal((await run({mode:'get'})).selectedId, null);
  for (const bad of [{style:'__proto__'}, {duration: 601}, {bpm:201}, {seed:0}]) {
    await assert.rejects(run({mode:'generate', ...bad}), {code:'INVALID'});
  }
  assert.deepEqual(fs.readdirSync(project.root), []);
  const { item } = await run({ mode:'generate', style:'lofi', duration:1.5, bpm:80 });
  const pending = run({mode:'generate', style:'cinematic', duration:1.2});
  await assert.rejects(run({mode:'generate',duration:1}), {code:'CONFLICT'});
  await run({ mode:'select', id:item.id, expectedSelectedId:null });
  assert.equal((await pending).selectedId, item.id);
  assert.equal(service.guideContext(project,1).timeline.tempo.beatSec, 0.75);
  const dest = path.join(root,'after');
  fs.renameSync(project.root,dest);
  project.root = dest;
  const audio = selectedLocalScore(project,1);
  assert.ok(fs.existsSync(audio.file));
  assert.ok(audio.file.startsWith(fs.realpathSync(dest) + path.sep));
  assert.throws(() => service.file({ episode: 1, id:'../foo' }), { code:'NOT_FOUND' });
  if (process.platform !== 'win32') {
    const elsewhere = path.join(root,'elsewhere.wav');
    fs.renameSync(audio.file, elsewhere);
    fs.symlinkSync(elsewhere, audio.file);
    assert.throws(() => service.file({ episode:1, id:item.id }), {code:'FORBIDDEN'});
    await run({mode:'select',id:null,expectedSelectedId:item.id});
    assert.equal(selectedLocalScore(project,1),null);
    assert.ok(fs.existsSync(elsewhere));
  }
});
