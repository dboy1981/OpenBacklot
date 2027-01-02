// 换背景：纯色背景前的单人视频换到另一个场景。用合成画面从通用 MCP 入口走真实处理，没有拿真人素材测抠像质量。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { locate, probe, run } from '../packages/media/tools.js';
import { previewBackdrop, replaceBackdrop } from '../packages/media/backdrop.js';

const BACK = [210, 197, 201];
const W = 180, H = 320, FPS = 12;
// Cream ring on dark legs: the hole in the ring is backdrop, the strip under the feet is a shadow.
function paint(dx, back = BACK) {
  const f = Buffer.alloc(W * H * 3), cx = W / 2 + dx;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const d = Math.hypot(x - cx, y - H * 0.35);
    let c = back;
    if (y > H * 0.88 && y < H * 0.94 && Math.abs(x - cx) < W * 0.2) c = back.map(v => v * 0.75);
    if (d < W * 0.22 && d > W * 0.1) c = [232, 214, 186];
    if (y > H * 0.45 && y < H * 0.9 && Math.abs(x - cx) < W * 0.1) c = [30, 26, 30];
    f.set(c.map(Math.round), (y * W + x) * 3);
  }
  return f;
}
const ff = args => run('ffmpeg', ['-y', '-v', 'error', ...args]);
async function dancer(file, { seconds = 2, back, vf = 'null' } = {}) {
  const raw = Buffer.concat(Array.from({ length: seconds * FPS }, (_, i) => paint((i % 24 - 12) * 2, back)));
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', `${W}x${H}`, '-framerate', String(FPS), '-i', 'pipe:0',
    '-f', 'lavfi', '-i', 'sine=f=440', '-vf', vf, '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', String(seconds), file], { input: raw });
}
const color = async (file, at, x, y) => {
  const { stdout } = await run('ffmpeg', ['-v', 'error', ...(at == null ? [] : ['-ss', String(at)]), '-i', file, '-frames:v', '1',
    '-vf', `crop=4:4:${Math.round(x) - 2}:${Math.round(y) - 2},scale=1:1:flags=area,format=rgb24`, '-f', 'rawvideo', '-']);
  return [...stdout];
};
const close = (a, b, tol, what) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) <= tol), `${what}: ${a} vs ${b}`);
const SKY = [32, 96, 192];
const ready = () => locate().ffmpeg && locate().ffprobe;

test('纯剪辑：先看对照图，确认后整段换背景，时间线一起换上，原声原片不变，可撤销', async t => {
  if (!ready()) return t.skip('需要 FFmpeg');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ob 换背景 #% o'k ")));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('codex');
  const agent = async (name, args) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    return JSON.parse((await res.json()).result.content[0].text);
  };
  const at = n => path.join(dir, n);
  await dancer(at('舞 1.mp4'));
  await dancer(at('long.mp4'), { seconds: 40 });
  await ff(['-f', 'lavfi', '-i', 'color=c=0x2060c0:s=200x200', '-frames:v', '1', at('景.png')]);
  await ff(['-f', 'lavfi', '-i', 'color=c=0x20a040:s=320x180:r=24:d=0.5', '-pix_fmt', 'yuv420p', at('loop.mp4')]);
  await ff(['-f', 'lavfi', '-i', 'testsrc=s=180x320:r=12:d=1', '-pix_fmt', 'yuv420p', at('busy.mp4')]);
  const p = await agent('manage_project', { action: 'create', mode: 'edit', path: at('跳舞'), title: '跳舞', prompt: '换背景' });
  const edit = (op, revision, params = {}) => agent('compose_episode', { action: 'edit', episode: 1, projectId: p.projectId, mode: 'preview', revision, cutPlan: { op, ...params } });
  const { assets: [dance, long, sky, loop, busy], revision: r0 } = await edit('import', 0, { sources: ['舞 1.mp4', 'long.mp4', '景.png', 'loop.mp4', 'busy.mp4'].map(at), libraryOnly: true });
  const file = id => path.join(p.path, '剪辑', '素材', id + '.mp4');
  const before = fs.readFileSync(file(dance.id));

  const look = await edit('backdrop', r0, { id: dance.id, background: sky.id, at: 1 });
  assert.equal(look.backdrop?.usable, true, JSON.stringify(look).slice(0, 500));
  assert.match(look.guidance.message, /对照图/);
  assert.equal((await probe(look.backdrop.preview)).video.width, 2 * W);
  close(await color(look.backdrop.preview, null, 8, 8), BACK, 8, 'left: original');
  close(await color(look.backdrop.preview, null, W + 8, 8), SKY, 8, 'right: new scene');
  assert.equal((await edit('backdrop', r0, { id: dance.id, background: sky.id, at: 1 })).backdrop.cached, true);
  const no = await edit('backdrop', r0, { id: busy.id, background: sky.id });
  assert.equal(no.backdrop.usable, false);
  assert.match(no.backdrop.reason, /纯色/);
  assert.equal((await edit('read')).revision, r0, 'looking changes nothing');
  for (const bad of [{ id: dance.id }, { id: dance.id, background: dance.id }, { id: sky.id, background: dance.id }, { id: dance.id, background: sky.id, shadow: 2 },
    { id: dance.id, background: sky.id, at: 9 }, { id: dance.id, clip: 1, background: sky.id }, { id: dance.id, background: sky.id, colour: 1 }])
    assert.ok((await edit('backdrop', r0, bad)).error, JSON.stringify(bad));

  // Two cuts of the same dance change together and keep their in and out points.
  const cut = await edit('save', r0, { plan: { ratio: '9:16', clips: [{ id: dance.id, start: 0, end: 0.8 }, { id: dance.id, start: 1, end: 2 }] } });
  const made = await edit('backdrop', cut.revision, { clip: 2, background: sky.id, apply: true, waitMs: 60000 });
  assert.equal(made.job?.state, 'done', JSON.stringify(made).slice(0, 600));
  assert.match(made.guidance.message, /2 处已换成新素材/);
  const [id] = made.job.results;
  const state = await edit('read');
  assert.deepEqual(state.plan.clips.map(c => [c.id, c.start, c.end]), [[id, 0, 0.8], [id, 1, 2]]);
  const info = await probe(file(id));
  assert.deepEqual([info.video.width, info.video.height, !!info.audio], [W, H, true]);
  assert.ok(Math.abs(info.duration - 2) < 0.1);
  // Frame 12 has the figure in the middle.
  close(await color(file(id), 1, 8, 8), SKY, 10, 'open backdrop');
  close(await color(file(id), 1, W / 2, H * 0.35), SKY, 14, 'gap inside the ring');
  close(await color(file(id), 1, W / 2, H * 0.7), [30, 26, 30], 22, 'legs');
  const floor = await color(file(id), 1, W * 0.65, H * 0.91);
  assert.ok(floor[2] < SKY[2] - 15 && floor[2] > 60, 'shadow on the new floor ' + floor);
  assert.deepEqual(fs.readFileSync(file(dance.id)), before, 'the original is never modified');
  await edit('undo', state.revision);
  const undone = await edit('read');
  assert.deepEqual(undone.plan.clips.map(c => c.id), [dance.id, dance.id]);

  const kept = await edit('backdrop', undone.revision, { id: dance.id, background: loop.id, match: 0, apply: true, insert: false, waitMs: 60000 });
  assert.equal(kept.job?.state, 'done', JSON.stringify(kept).slice(0, 600));
  assert.equal(kept.revision, undone.revision, 'library only');
  close(await color(file(kept.job.results[0]), 1.7, 8, 8), [32, 160, 64], 12, 'a short scene video loops');

  const started = await edit('backdrop', undone.revision, { id: long.id, background: sky.id, apply: true });
  assert.equal(started.job.state, 'running');
  assert.equal(started.guidance.args?.cutPlan?.jobId, started.job.id, JSON.stringify(started.guidance));
  assert.equal((await edit('patch', undone.revision, { changes: [] })).error?.code, 'CONFLICT', 'one job at a time');
  await edit('cancel', undone.revision, { id: started.job.id });
  const stopped = await edit('read', undefined, { jobId: started.job.id, waitMs: 20000 });
  assert.equal(stopped.job.state, 'cancelled', JSON.stringify(stopped.job));
  assert.deepEqual(fs.readdirSync(path.join(p.path, '剪辑', '素材')).filter(n => /part|backdrop/.test(n)), [], 'nothing half-made stays behind');
  assert.equal((await edit('read')).assets.length, 7);
});

test('竖拍带旋转标记的手机视频按正立画面处理；接近背景色的人物给出提醒', async t => {
  if (!ready()) return t.skip('需要 FFmpeg');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-backdrop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = n => path.join(dir, n);
  await ff(['-f', 'lavfi', '-i', 'color=c=0x2060c0:s=90x160', '-frames:v', '1', at('sky.png')]);
  const scene = { file: at('sky.png'), still: true };
  await dancer(at('side.mp4'), { vf: 'transpose=2' });
  await ff(['-display_rotation', '-90', '-i', at('side.mp4'), '-c', 'copy', at('phone.mp4')]);
  assert.equal((await probe(at('phone.mp4'))).video.width, H, 'stored sideways');
  const made = await replaceBackdrop(at('phone.mp4'), scene, at('out.mp4'));
  assert.deepEqual([made.width, made.height], [W, H]);
  close(await color(at('out.mp4'), 1, W / 2, H * 0.7), [30, 26, 30], 22, 'legs at the bottom');
  close(await color(at('out.mp4'), 1, 8, H - 8), SKY, 12, 'scene around them');

  await ff(['-f', 'lavfi', '-i', 'color=c=0xd2c5c9:s=180x320:r=12:d=1', '-f', 'lavfi', '-i', 'color=c=0xdec5be:s=60x200:r=12:d=1',
    '-filter_complex', '[0:v][1:v]overlay=x=40+40*t:y=80', '-c:v', 'libx264', '-crf', '10', '-pix_fmt', 'yuv420p', at('pale.mp4')]);
  assert.match((await previewBackdrop(at('pale.mp4'), scene)).warnings?.[0] ?? '', /接近/);
});
