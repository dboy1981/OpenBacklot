import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { run, measure } from '../packages/media/tools.js';

test('本集配乐从 MCP 到试听与合成，草稿不动旧预览，选用后自动更新', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-score-')));
  const svc = await startService({ home: path.join(root, 'home'), port: 0 });
  t.after(async () => { await svc.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const ticket = await fetch(svc.mintTicket().url, { redirect: 'manual' });
  const cookie = ticket.headers.get('set-cookie').split(';')[0];
  const token = svc.workspace.addHost('score-test');
  const post = async (route, body, agent = false) => {
    const auth = agent ? { authorization: 'Bearer ' + token } : { cookie, origin: svc.url };
    const res = await fetch(svc.url + route, { method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const result = await res.json();
    assert.ok(res.ok, JSON.stringify(result).slice(0, 500));
    return result;
  };
  const { projectId } = await post('/api/projects/create', { title: '本机配乐', path: path.join(root, '音乐 demo') });
  const base = '/api/projects/' + projectId;
  let requestId = 0;
  const rpc = async (name, args) => {
    const r = await post('/mcp', { jsonrpc: '2.0', id: ++requestId, method: 'tools/call',
      params: { name, arguments: { projectId, episode: 1, ...args } } }, true);
    if (r.error || r.result.isError) throw new Error(JSON.stringify(r.error ?? r.result.structuredContent));
    return r.result.structuredContent;
  };
  const score = (params, operationId) => rpc('compose_episode', { action: 'score', score: params, operationId });
  const get = () => score({ mode: 'get' });
  const preview = async opts => {
    const result = await post(base + '/delivery/1', { mode: 'preview', wait: 60, ...opts });
    assert.ok(result.reused || result.render?.state === 'done', JSON.stringify(result.render?.error));
    return result.media;
  };

  const shots = [{ seq: 1, id: 's1', scene: '影棚', characters: ['玩偶'], action: '玩偶跟着节拍跳舞。',
    framing: '全景', camera: '固定', duration: 3, image_prompt: '玩偶站在影棚中', video_prompt: '玩偶跟着节拍跳舞。' }];
  const board = await rpc('save_content', { kind: 'storyboard', value: { shots }, expectedBase: null, operationId: 'board' });
  if (board.state !== 'accepted') await post(base + '/revisions/' + board.id + '/approve', { operationId: 'accept-board' });
  // No source audio. An audible decoded MP4 must be carrying the composed score.
  const clip = path.join(root, 'silent.mp4');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=180x320:r=24:d=3',
    '-an', '-c:v', 'libx264', '-preset', 'ultrafast', clip]);
  const { media } = await post(base + '/media/attach', { episode: 1, shot: 1, use: 'video',
    base64: fs.readFileSync(clip).toString('base64'), operationId: 'video' });
  if (media.state !== 'accepted') await post(base + '/media/' + media.id + '/decide', { verdict: 'approve', operationId: 'accept-video' });

  const initial = await get();
  assert.deepEqual(initial.items, []);
  assert.equal(initial.selectedId, null);
  assert.equal(initial.suggestion.duration, 3);
  assert.equal(initial.suggestion.style, 'funk');
  assert.ok(initial.suggestion.bpm > 0);
  const before = await preview();
  const card = (await rpc('compose_episode', { action: 'chat_edit', instruction: '第1镜开头裁掉0.3秒' })).editCard;
  const refresh = async () => (await rpc('compose_episode', { action: 'chat_edit', sessionId: card.sessionId })).editCard;
  const params = { mode: 'generate', style: 'funk', bpm: 128, seed: 42 };
  const generated = await score(params, 'write-score');
  const { item } = generated;
  assert.ok(item.id && item.name && item.url);
  assert.deepEqual([item.duration, item.bpm, item.seed], [3, 128, 42]);
  assert.equal(generated.selectedId, null);
  assert.equal((await score(params, 'write-score')).item.id, item.id);
  await assert.rejects(score({ ...params, seed: 43 }, 'write-score'), /CONFLICT|重复|操作标识|operationId/);
  assert.deepEqual((await get()).items.map(x => x.id), [item.id]);
  assert.equal((await preview()).id, before.id);
  assert.notEqual((await refresh()).state, 'stale');

  const url = new URL(item.url, svc.url);
  assert.equal(url.origin, new URL(svc.url).origin);
  const range = await fetch(url, { headers: { cookie, range: 'bytes=0-43' } });
  assert.equal(range.status, 206);
  assert.match(range.headers.get('content-range'), /^bytes 0-43\/\d+$/);
  const header = Buffer.from(await range.arrayBuffer());
  assert.equal(header.length, 44);
  assert.equal(header.toString('ascii', 0, 4), 'RIFF');
  assert.equal(header.toString('ascii', 8, 12), 'WAVE');
  const denied = await fetch(url, { redirect: 'manual' });
  assert.ok([401, 403].includes(denied.status), '未登录不能读取本地音乐');
  await denied.body?.cancel();

  const select = { mode: 'select', id: item.id, expectedSelectedId: null, volume: 0.38 };
  await assert.rejects(score({ ...select, volume: 2 }, 'bad-volume'), /INVALID|音量|volume/);
  const chosen = await score(select, 'pick');
  assert.equal(chosen.selectedId, item.id);
  assert.equal(chosen.volume, 0.38);
  assert.equal(chosen.trackConflict, false);
  assert.equal(chosen.stale, false);
  await assert.rejects(score({ mode: 'select', id: null, expectedSelectedId: null }, 'old-tab'), /CONFLICT|更新|变化/);
  assert.equal((await get()).selectedId, item.id);
  const nextEpisode = await fetch(svc.url + base + '/score/2', { headers: { cookie } });
  assert.equal(nextEpisode.status, 200);
  assert.deepEqual((await nextEpisode.json()).items, [], '本集试听不能串到其他集');
  assert.equal((await refresh()).state, 'stale');

  const mixed = await preview();
  assert.notEqual(mixed.id, before.id);
  assert.equal(mixed.inputs.bgm.volume, 0.38);
  assert.equal((await preview()).id, mixed.id);
  const mp4 = await fetch(svc.url + base + '/media/' + mixed.id + '/file', { headers: { cookie } });
  assert.equal(mp4.status, 200);
  const output = path.join(root, 'mixed.mp4');
  fs.writeFileSync(output, Buffer.from(await mp4.arrayBuffer()));
  const info = await measure(output);
  assert.ok(Math.abs(info.video.duration - 3) < 0.15, '配乐不应改变成片时长');
  assert.ok(Number.isFinite(info.audio?.meanDb) && info.audio.meanDb > -55, JSON.stringify(info.audio));
  assert.equal((await preview({ bgm: null })).id, before.id, '单次关闭音乐应优先于本集选曲');
  assert.equal((await get()).selectedId, item.id);

  const cutRoute = base + '/delivery/1/cut-plan';
  await post(cutRoute, { cutPlan: { shots: [{ seq: 1, in: 0.5, out: 3 }],
    bgmTracks: [{ bgm: item.file, start: 0, volume: 0.22 }] } });
  const afterEdit = await get();
  assert.equal(afterEdit.suggestion.duration, 2.5);
  assert.equal(afterEdit.trackConflict, true);
  assert.equal(afterEdit.stale, true);
  assert.equal(afterEdit.selectedId, item.id);
  await post(cutRoute, { clear: true });
  assert.equal((await get()).stale, false);

  const off = await score({ mode: 'select', id: null, expectedSelectedId: item.id }, 'off');
  assert.equal(off.selectedId, null);
  assert.deepEqual(off.items.map(x => x.id), [item.id]);
  assert.equal((await preview()).id, before.id);
});
