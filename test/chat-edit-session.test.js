import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startService } from '../apps/service/server.js';
import { run, probe } from '../packages/media/tools.js';
import { chatPreviewWindow } from '../apps/service/chat-edit.js';

test('聊天剪辑卡：真实试剪前后对照、跨重启续改、保存与还原、并发保护', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-chat-session-')));
  const opts = { home: path.join(root, 'home'), port: 0 };
  let svc = await startService(opts);
  t.after(async () => { await svc.close(); fs.rmSync(root, { recursive: true, force: true }); });
  let cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const token = svc.workspace.addHost('cindy');
  const api = async (url, params, agent = false, error = null) => {
    const res = await fetch(svc.url + url, { method: params ? 'POST' : 'GET',
      headers: { ...(agent ? { authorization: 'Bearer ' + token } : { cookie, origin: svc.url }), 'content-type': 'application/json' },
      body: params && JSON.stringify(params) });
    const result = await res.json();
    if (error) { assert.equal(res.ok, false); assert.match(JSON.stringify(result), error); return; }
    assert.ok(res.ok, JSON.stringify(result).slice(0, 400));
    return result;
  };
  const { projectId } = await api('/api/projects/create', { title: '未公开测试作品', path: path.join(root,'work') });
  const base = '/api/projects/' + projectId;
  const plan = () => api(base + '/delivery/1/cut-plan');
  const rpc = async (name, args) => {
    const r = await api('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { projectId, episode: 1, ...args } } }, true);
    assert.ok(!r.error && !r.result.isError, JSON.stringify(r).slice(0, 410));
    return r.result.structuredContent;
  };
  const shots = [1,2].map(seq => ({ seq, id: 's' + seq, scene: '客厅', characters: ['小晴'], action: '小晴放下手中的书。',
    framing: '中景', camera: '固定', duration: 3, image_prompt: '客厅，中景', video_prompt: '小晴把书放到桌上。' }));
  const saved = await rpc('save_content', { kind: 'storyboard', value: { shots }, expectedBase: null, operationId: 'save' });
  if (saved.state !== 'accepted') await api(base + '/revisions/' + saved.id + '/approve', { operationId: 'accept' });
  const attach = async (seq, key) => {
    const file = path.join(root, key + '.mp4');
    await run('ffmpeg', ['-v','error','-f','lavfi','-i','testsrc2=s=180x320:d=3:r=24','-f','lavfi','-i',
      'sine=duration=3:frequency=' + (key === 'new' ? 770 : 220 * seq), '-c:v','libx264','-preset','ultrafast','-c:a','aac',file]);
    const { media } = await api(base + '/media/attach', { episode: 1, shot: seq, use:'video', base64: fs.readFileSync(file).toString('base64'), operationId: key });
    if (media.state !== 'accepted') await api(base + '/media/' + media.id + '/decide', { verdict: 'approve', operationId: key + 'ok' });
  };
  await attach(1, 'first'); await attach(2, 'next');
  const chat = async args => (await rpc('compose_episode', { action:'chat_edit', ...args })).editCard;
  const auto = await chat({});
  assert.ok(auto.changes.length > 0);
  assert.equal((await plan()).cutPlan, null);
  let card = await chat({ instruction: '第1镜变速为1.5倍，第2镜开头裁掉0.3秒，整集自动混音' });
  assert.equal(card.changes.length, 3, JSON.stringify(card.warnings));
  assert.equal(card.timeline.length, 2);
  assert.equal(card.timeline[1].end, 4.7);
  const call = async (editAction, args = {}, err) => {
    const data = await api(base + '/chat-edit', { sessionId: card.sessionId, episode: 1, revision: card.revision, editAction, ...args }, true, err);
    if (data) card = data.editCard;
    return data;
  };
  const sessionId = card.sessionId;
  await api(base + '/chat-edit', { sessionId, episode: 1, revision: card.revision, editAction:'apply' }, false, /FORBIDDEN|聊天剪辑/);
  await call('select', { selected: ['c1'] });
  assert.equal(card.timeline[1].end, 5);
  await call('apply', { revision: 1 }, /更新/);
  await call('undo');
  assert.equal(card.timeline[1].end, 4.7);
  await call('redo');
  assert.equal(card.timeline[1].end, 5);
  assert.equal((await plan()).cutPlan, null);
  await svc.close();
  svc = await startService(opts);
  cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  card = await chat({sessionId, revision:card.revision, instruction:'第2镜开头裁掉0.5秒'});
  assert.equal(card.beforeTimeline[1].end, 5);
  assert.equal(card.timeline[1].end, 4.5);
  const lengths = [];
  for (const side of ['before','after']) {
    let r = await call('preview', {side});
    for (let i = 0; r.pending && i < 300; i++) {
      await new Promise(resolve => setTimeout(resolve,100));
      r = await call('poll', {side});
    }
    assert.ok(card.preview[side]?.mediaId);
    const media = await call('play', {side, at:0});
    const local = path.join(root, side + '.mp4');
    fs.writeFileSync(local, Buffer.from(media.inlineUrl.split(',')[1],'base64'));
    const info = await probe(local);
    assert.ok(info.audio && info.video);
    lengths.push(info.video.duration);
  }
  assert.ok(lengths[0] - lengths[1] > 0.35, JSON.stringify(lengths));
  assert.equal((await plan()).cutPlan, null);
  await call('apply');
  assert.equal(card.state, 'applied');
  const first = (await plan()).cutPlan;
  assert.equal(first.shots[0].speed, 1.5);
  assert.equal(first.shots[1].in, 0.5);
  await call('undo');
  assert.equal((await plan()).cutPlan, null);
  await call('redo');
  assert.equal((await plan()).cutPlan.shots[0].speed, 1.5);
  const original = (await plan()).cutPlan;
  await call('revise', {instruction:'第1镜再快一点'});
  await call('apply');
  assert.ok((await plan()).cutPlan.shots[0].speed > 1.5);
  await call('undo');
  assert.deepEqual((await plan()).cutPlan, original);
  const other = await chat({instruction:'第2镜变速为1.2倍'});
  await api(base + '/delivery/1/cut-plan', {cutPlan: {...original,autoMix:true}});
  await call('redo', {}, /更新/);
  assert.equal((await chat({sessionId:other.sessionId})).state, 'stale');
  assert.equal((await plan()).cutPlan.autoMix, true);
  card = await chat({instruction:'第1镜恢复原速'});
  await attach(1,'new');
  await call('apply', {}, /更新/);
  assert.equal((await call('refresh')).editCard.state, 'stale');
});

test('手机长片按时间分段传输，跳转到下一段仍有可解码的声音和画面', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'ob-chat-window-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file = path.join(root, 'long.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=360x640:r=24:d=14','-f','lavfi','-i','sine=duration=14','-c:v','libx264','-crf','12','-preset','ultrafast','-c:a','aac',file]);
  const media = await chatPreviewWindow({root, media:{mediaPath:()=>file}},'mock',12.2);
  assert.equal(media.inlineStart,12);
  assert.ok(media.inlineEnd > 13.9);
  const bytes=Buffer.from(media.inlineUrl.split(',')[1],'base64');
  assert.ok(bytes.length < 2*1024*1024);
  const part=path.join(root,'part.mp4');
  fs.writeFileSync(part, bytes);
  const info=await probe(part);
  assert.ok(info.video.duration < 2.2 && info.audio);
});
