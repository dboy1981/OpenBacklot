import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { alignOralPauses } from '../apps/service/oral-edit.js';
import { handleMcp } from '../apps/service/mcp.js';
import { locate, run, probe } from '../packages/media/tools.js';

const available = locate().ffmpeg && locate().ffprobe;
const caller = { kind: 'host', actor: 'agent:cindy' };
async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-oral-'));
  const workspace = openWorkspace(path.join(dir, 'workspace'));
  let api = createUseCases(workspace);
  t.after(() => { api.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { projectId, path: root } = api.createProject({ title: '口播试验', path: path.join(dir, 'project') });
  const video = path.join(dir, '口播 原片.mp4'), photo = path.join(dir, '红茶.png');
  await run('ffmpeg', ['-v','error','-f','lavfi','-i','color=blue:s=180x240:r=25:d=6',
    '-f','lavfi','-i','sine=frequency=550:duration=6','-af',"volume=enable='between(t,2,3.6)':volume=0",
    '-c:v','libx264','-c:a','aac',video]);
  await run('ffmpeg', ['-v','error','-f','lavfi','-i','color=red:s=160x90','-frames:v','1',photo]);
  const address = { projectId, episode: 1, action: 'oral_cut', wait: 15 };
  const call = async (oral, extra = {}) => {
    const response = await handleMcp({ id: 1, jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'compose_episode', arguments: { ...address, ...extra, oral } } }, { useCases: api, caller });
    return response.result.structuredContent;
  };
  return { call, video, photo, root, address, get api(){return api;}, reopen(){api.close();api = createUseCases(workspace);} };
}
const segments = [
  {start:.1,end:.7,text:'今天介绍红茶'}, {start:.85,end:1.8,text:'今天介绍红茶'},
  {start:3.7,end:4.5,text:'价格三百'}, {start:4.6,end:5.8,text:'不对，是二百九十九'}
];

test('口播 MCP 从散装原片到本集预览和成片，可复用转写、回听、看图、修订和重开', {skip: !available}, async t => {
  const f = await fixture(t);
  const spec = {mode:'analyze',sources:[{path:f.video,segments}],images:[f.photo,{path:f.photo,label:'其他'}]};
  const start = await f.call(spec, {operationId:'ob-oral-test',wait:0});
  assert.equal(start.state, 'running');
  const { sessionId } = start;
  assert.ok(start.jobId);
  assert.equal((await f.call({mode:'cancel',jobId:'unrelated'},{sessionId})).error.code,'CONFLICT');
  const ready = await f.call({mode:'status'},{sessionId});
  assert.equal(ready.state, 'ready',JSON.stringify(ready));
  assert.equal(ready.revision,1);
  assert.ok(ready.cuts >= 2 && ready.flags >= 1 && ready.overlays === 1);
  assert.equal(ready.sources[0].engine, 'provided');
  assert.ok(!JSON.stringify(ready).includes('今天介绍红茶'));
  assert.equal((await f.call(spec,{operationId:'ob-oral-test'})).sessionId,sessionId);
  assert.equal((await f.call({...spec,images:[]},{operationId:'ob-oral-test'})).error.code,'OPERATION_REUSED');
  const page = await f.call({mode:'read',limit:2},{sessionId});
  assert.deepEqual(page.items, segments.slice(0,2));
  assert.equal(page.nextOffset,2);
  const sheet = await f.call({mode:'sample'},{sessionId});
  assert.deepEqual(sheet.ids,['i1','i2'],JSON.stringify(sheet));
  assert.equal((await probe(sheet.sheet)).video.width,480);
  const review = await f.call({mode:'sample',sourceId:'v1',start:3.7,end:5.9},{sessionId});
  assert.equal(review.frames.length,3);
  assert.ok(review.frames.every(x=>fs.existsSync(x.frame)));
  assert.ok((await probe(review.audio)).audio);
  const revised = await f.call({mode:'revise',remove:[{sourceId:'v1',start:3.7,end:4.5}],
    protect:[{sourceId:'v1',start:0,end:.8}],labels:{i1:'杯子',i2:'红茶'}},{sessionId,revision:1});
  assert.equal(revised.revision,2);
  assert.equal((await f.call({mode:'revise',remove:[]},{sessionId,revision:1})).error.code,'CONFLICT');
  assert.equal((await f.call({mode:'render'},{sessionId,revision:1})).error.code,'CONFLICT');
  assert.equal((await f.call({mode:'read',section:'manualOverlays'},{sessionId})).total,0);
  const cuts = await f.call({mode:'read',section:'cuts'},{sessionId});
  assert.ok(cuts.items.every(x=>x.start>.8));
  assert.equal((await f.call({mode:'read',section:'overlays'},{sessionId})).items[0].imageId,'i2');
  fs.unlinkSync(f.video);
  f.reopen();
  for (const mode of ['preview','final']) {
    const result = await f.call({mode:'render'},{sessionId,revision:2,mode});
    assert.ok(result.output?.file,JSON.stringify(result));
    const info = await probe(result.output.file);
    assert.ok(info.audio && info.video && info.subtitles.length);
    assert.ok(Math.abs(info.duration - result.duration) < .06);
    const subtitles = fs.readFileSync(result.output.srt,'utf8');
    assert.ok(subtitles.includes('二百九十九') && !subtitles.includes('价格三百'));
    const repeat = await f.call({mode:'render'},{sessionId,revision:2,mode});
    assert.equal(repeat.output.mediaId,result.output.mediaId);
    const slot = f.api.getDelivery(f.address).slots[mode];
    assert.equal(slot.accepted,null);
    assert.equal(slot.versions.length,1);
    assert.equal(slot.versions[0].id,result.output.mediaId);
    assert.equal(path.join(f.root,slot.versions[0].file), result.output.file);
  }
});

test('口播没有转写时不捏造文字，拒绝路径穿越、网页任意读文件、错误时码与被替换的原片', {skip: !available}, async t => {
  const f = await fixture(t);
  const start = await f.call({mode:'analyze',sources:[f.video],asr:false});
  const {sessionId,revision} = start;
  assert.equal(start.captions,0);
  assert.ok(start.warnings.length && start.cuts>0);
  assert.equal((await f.call({mode:'status'},{sessionId:'../outside'})).error.code,'INVALID');
  await assert.rejects(f.api.composeEpisode({...f.address,oral:{mode:'analyze',sources:[f.video]}},{kind:'user'}),{code:'FORBIDDEN'});
  assert.equal((await f.call({mode:'sample',sourceId:'v1',start:-1,end:5},{sessionId})).error.code,'INVALID');
  assert.equal((await f.call({mode:'revise',remove:[{sourceId:'v1',start:0,end:6}]},{sessionId,revision})).error.code,'INVALID');
  const withText = await f.call({mode:'revise',transcripts:{v1:segments}},{sessionId,revision});
  assert.ok(withText.captions && !withText.warnings.length);
  const copy=path.join(f.root,'00-口播','E001',sessionId,'v1.mp4');
  fs.appendFileSync(copy,'x');
  const result = await f.call({mode:'render'},{sessionId,revision:2});
  assert.equal(result.state,'failed');
  assert.equal(result.error.code,'CONFLICT');
  assert.equal(f.api.getDelivery(f.address).slots.preview.versions.length,0);
  const invalid = await f.call({mode:'analyze',sources:[f.photo]});
  assert.equal(invalid.error.code,'INVALID');
});

test('改口切点向邻近实测气口对齐，不把长停顿或远处的空白当作切点', () => {
  const lines = [{start:5,end:7},{start:7,end:7.81},{start:7.92,end:9.989}];
  const original = structuredClone(lines);
  const result = alignOralPauses(lines, [[3.6,5.4],[7.19,7.54],[7.96,8.28]]);
  assert.equal(result[1].end,8.12);
  assert.equal(result[2].start,8.12);
  assert.deepEqual(alignOralPauses(structuredClone(original), [[6,7.1],[8.52,8.75]]),original);
});

test('口播 MCP 按原片编号选句，复核分页、修订保护和自动去重', {skip: !available}, async t => {
  const f = await fixture(t);
  const ready = await f.call({mode:'analyze',sources:[{path:f.video,segments}]});
  const {sessionId,revision} = ready;
  const read = section => f.call({mode:'read',section,sourceId:'v1'},{sessionId});
  const select = ids => f.call({mode:'revise',keepSentences:{sourceId:'v1',ids}},{sessionId,revision});
  const page = await f.call({mode:'read',section:'sentences',offset:1,limit:2},{sessionId});
  assert.deepEqual(page.items.map(r=>[r.id,r.sourceId,r.text]),[[2,'v1',segments[1].text],[3,'v1',segments[2].text]]);
  for (const ids of [[],[1,1],[5],['1']]) assert.equal((await select(ids)).error.code,'INVALID');
  const kept = await select([4,1]);
  assert.equal(kept.revision,2,JSON.stringify(kept));
  assert.equal((await select([2])).error.code,'CONFLICT');
  assert.deepEqual((await read('captions')).items.map(r=>r.text),[segments[0].text,segments[3].text]);
  assert.deepEqual((await read('remove')).items.map(r=>[r.start,r.end]),[[0,.02],[.78,4.52],[5.88,6]]);
  assert.equal((await f.call({mode:'revise',keepSentences:{sourceId:'v1',ids:[3]}},{sessionId,revision:2})).revision,3);
  assert.deepEqual((await read('captions')).items.map(r=>r.text),[segments[2].text]);
  const manual = await f.call({mode:'revise',remove:[{sourceId:'v1',start:0,end:0.5}]},{sessionId,revision:3});
  assert.equal(manual.revision,4);
  const clash = await f.call({mode:'revise',keepSentences:{sourceId:'v1',ids:[4]}},{sessionId,revision:4});
  assert.equal(clash.error.code,'INVALID');
  assert.deepEqual((await read('remove')).items,[{sourceId:'v1',start:0,end:0.5}]);
});
