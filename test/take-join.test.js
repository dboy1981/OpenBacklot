// Overlapping takes of one dancer: find the cut, line the second take up, keep both originals.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { startService } from '../apps/service/server.js';
import { alignFilters, findTakeJoin, normalizeAlign } from '../packages/media/take-join.js';
import { spliceTakesLocal } from '../packages/media/post-repair.js';
import { locate, probe, run } from '../packages/media/tools.js';

const near = (a, b, tolerance, label) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} vs ${b}`);
const W = 360, H = 640;

// A dancer made of boxes, posed by the dance second. `zoom`, `x` and `y` are the take's own framing, `tint` its brightness.
async function take(file, from, seconds, { zoom = 1, x = 0, y = 0, tint = 1, paint = null } = {}) {
  const fps = 24, n = W * H, frames = [];
  for (let i = 0; i < Math.round(seconds * fps); i++) {
    const t = from + i / fps, f = Buffer.alloc(n * 3, 128);
    const reach = 0.10 + 0.08 * Math.sin(3 * t), lift = 0.08 * Math.cos(2.3 * t);
    for (let j = 0; j < H; j++) for (let k = 0; k < W; k++) f[j * W + k] = Math.round(16 + ((paint?.(k, j) ?? (j > H * 0.8 ? 190 : 170)) - 16) * tint);
    for (const [bx, by, bw, bh] of [[0.44, 0.22, 0.12, 0.10], [0.40, 0.32, 0.20, 0.24], [0.40 - reach, 0.34 + lift, reach, 0.05],
      [0.60, 0.34 - lift, reach, 0.05], [0.41, 0.56, 0.07, 0.26], [0.52, 0.56, 0.07, 0.26 - 0.05 * Math.abs(Math.sin(2 * t))]]) {
      const left = Math.round(((bx - 0.5) * zoom + 0.5 + x) * W), top = Math.round(((by - 0.5) * zoom + 0.5 + y) * H);
      for (let j = top; j < top + Math.round(bh * zoom * H); j++) f.fill(Math.round(16 + 44 * tint), j * W + left, j * W + left + Math.round(bw * zoom * W));
    }
    frames.push(f);
  }
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'yuv444p', '-s', `${W}x${H}`, '-r', String(fps), '-i', 'pipe:0',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '14', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file], { input: Buffer.concat(frames) });
}
// Head-to-toe height, top and mean backdrop level at one moment.
async function stance(file, at) {
  const { stdout: f } = await run('ffmpeg', ['-v', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-']);
  const rows = [];
  for (let j = 0; j < H; j++) { let dark = 0; for (let k = 0; k < W; k++) if (f[j * W + k] < 110) dark++; if (dark > 8) rows.push(j); }
  return { top: rows[0], height: rows.at(-1) - rows[0] + 1, level: f[20 * W + 20] };
}
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const SECOND = { zoom: 0.94, x: 0.03, y: 0.02, tint: 0.95 };

test('对齐数值有校验，切回原版时不接受对齐', async t => {
  assert.equal(normalizeAlign(null), null);
  assert.equal(normalizeAlign({ ease: 3 }), null);
  assert.deepEqual(alignFilters(null, { fps: 24 }), []);
  assert.equal(alignFilters({ x: -0.04 }, { fps: 24 }).length, 1);
  assert.equal(alignFilters({ cb: 1 }, { fps: 24 }).length, 1);
  for (const bad of [{ zoom: 2 }, { x: '0.1' }, { scale: 1.1 }, [1]]) assert.throws(() => normalizeAlign(bad), { code: 'INPUT_INVALID' });
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob join 舞蹈 #1 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [a, b, out] = ['a', 'b', 'out'].map(n => path.join(dir, n + '.mp4'));
  await take(a, 0, 2); await take(b, 1, 2, SECOND);
  const found = await findTakeJoin(a, b, { offset: -1 });
  assert.equal(found.reliable, true, JSON.stringify(found.warnings));
  assert.deepEqual(found.png.subarray(1, 4).toString(), 'PNG');
  for (const j of found.joins) {
    near(j.cutSeconds - j.endingStart, 1, 0.002, 'same moment of the dance');
    assert.ok(j.cutSeconds >= found.overlap[0] && j.cutSeconds <= found.overlap[1]);
  }
  const { score, ...cut } = found.joins[0];
  near(cut.align.zoom, 1 / 0.94, 0.02, 'zoom');
  near(cut.align.brightness, 1 / 0.95, 0.012, 'brightness');
  const narrowed = await findTakeJoin(a, b, { offset: -1, window: [1.5, 1.85] });
  assert.ok(narrowed.joins.every(j => j.cutSeconds >= 1.5 && j.cutSeconds <= 1.85));

  // With align the dancer keeps height, place and light across the cut, and ends in the second take's own framing.
  const before = [digest(a), digest(b)];
  await spliceTakesLocal({ openingFile: a, endingFile: b, ...cut, align: { ...cut.align, ease: 0.5 }, output: out });
  const [last, first, end] = [await stance(out, cut.cutSeconds - 0.06), await stance(out, cut.cutSeconds + 0.005), await stance(out, 2.9)];
  near(first.height, last.height, 8, 'height');
  near(first.top, last.top, 5, 'top');
  near(first.level, last.level, 2, 'backdrop');
  const own = await stance(b, 1.9);
  near(end.top, own.top, 2, 'own framing again');
  near(end.level, own.level, 2, 'own light again');
  await spliceTakesLocal({ openingFile: a, endingFile: b, ...cut, align: null, output: out });
  assert.ok((await stance(out, cut.cutSeconds + 0.005)).top - last.top > 8, 'the jump is real without align');
  assert.deepEqual([digest(a), digest(b)], before);

  await assert.rejects(spliceTakesLocal({ openingFile: a, endingFile: b, ...cut, returnSeconds: 1.8, output: out }), /returnSeconds/);
  await assert.rejects(findTakeJoin(a, b, { offset: -5 }), /重叠/);
  await assert.rejects(findTakeJoin(a, b, { offset: -1, window: [2, 1] }), /window/);
  await take(b, 1, 2, { paint: (x, y) => (Math.floor(x / 8) + Math.floor(y / 16)) % 2 ? 210 : 90 });
  const busy = await findTakeJoin(a, b, { offset: -1 });
  assert.equal(busy.reliable, false);
  assert.match(busy.warnings[0], /背景/);
  assert.ok(busy.joins.every(j => !j.align));
});

async function connect(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-take-join-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('codex');
  // The plain MCP route that every client uses.
  const agent = async (name, args, raw = false) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const { content } = (await res.json()).result;
    return raw ? content : JSON.parse(content[0].text);
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = (url, body) => fetch(svc.url + '/api' + url, { method: 'POST', headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { dir, agent, web };
}

test('纯剪辑：先看接缝不改时间线，选定后接成新素材，可撤销，原片不动', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const { dir, agent } = await connect(t);
  const files = ['a', 'b'].map(n => path.join(dir, n + '.mp4'));
  await take(files[0], 0, 2); await take(files[1], 1, 2, SECOND);
  const p = await agent('manage_project', { action: 'create', mode: 'edit', path: path.join(dir, '跳舞'), title: '跳舞', prompt: '舞蹈复刻' });
  const edit = (op, revision, params = {}) => agent('compose_episode', { action: 'edit', episode: 1, projectId: p.projectId, mode: 'preview', revision, cutPlan: { op, ...params } });
  const { assets: [a, b], revision } = await edit('import', 0, { sources: files, libraryOnly: true });
  const ask = { id: a.id, compareId: b.id, offsetSeconds: -1 };

  // Lists are arrays and have a method called join: they must not be read as a seam report.
  const list = await agent('manage_project', { action: 'list' }, true);
  assert.doesNotMatch(list.map(c => c.text).join(), /对齐数值|接成新素材/);

  const look = await edit('join', revision, ask);
  assert.equal(look.join?.reliable, true, JSON.stringify(look).slice(0, 500));
  assert.ok(fs.existsSync(look.join.preview));
  assert.match(look.guidance.message, /对照图/);
  assert.equal((await edit('join', revision, ask)).join.cached, true);
  assert.equal((await edit('read')).revision, revision, 'looking changes nothing');

  const kept = await edit('join', revision, { ...ask, pick: 1, insert: false });
  assert.ok(kept.join?.created?.id, JSON.stringify(kept).slice(0, 500));
  assert.match(kept.guidance.message, /原片未动/);
  assert.equal((await edit('read')).plan.clips.length, 0);
  const made = await edit('join', kept.revision, { ...ask, pick: 1 });
  const { created, cutSeconds, endingStart, align } = made.join;
  assert.deepEqual([cutSeconds, endingStart, align], [look.join.joins[0].cutSeconds, look.join.joins[0].endingStart, look.join.joins[0].align]);
  const state = await edit('read');
  assert.deepEqual(state.plan.clips.map(c => c.id), [created.id]);
  near(created.duration, 3, 0.09, 'the joined dance is as long as the dance');
  assert.ok(state.assets.some(x => x.id === a.id) && state.assets.some(x => x.id === b.id));
  assert.equal((await edit('undo', state.revision)).plan?.clips.length ?? (await edit('read')).plan.clips.length, 0);

  const now = (await edit('read')).revision;
  assert.match((await edit('join', now, { ...ask, pick: 9 })).error.message, /pick/);
  assert.match((await edit('join', now, { ...ask, offset: 1 })).error.message, /仅支持/);
  assert.match((await edit('join', now, { id: a.id, compareId: a.id })).error.message, /不同/);
  assert.match((await edit('join', now, { ...ask, offsetSeconds: -60 })).error.message, /重叠/);
});

test('短剧镜头：两版找接缝的结果可直接交给拼镜，新候选保留对齐记录', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const { dir, agent, web } = await connect(t);
  const files = ['a', 'b'].map(n => path.join(dir, n + '.mp4'));
  await take(files[0], 0, 2); await take(files[1], 0, 2, SECOND);
  const { projectId } = await agent('manage_project', { action: 'create', path: path.join(dir, '短剧'), title: '短剧' });
  const trial = JSON.parse(fs.readFileSync(new URL('../plugins/cindy/manual/workflow/references/trial.md', import.meta.url), 'utf8').split('```json')[1].split('```')[0]);
  const saved = await agent('save_content', { ...trial, projectId });
  for (const d of saved.drafts) assert.equal((await web(`/projects/${projectId}/revisions/${d.id}/approve`, { operationId: 'accept-' + d.kind })).status, 200);
  const ids = [];
  for (const [i, file] of files.entries()) {
    const res = await agent('attach_media', { projectId, episode: 1, shot: 1, use: 'video', base64: fs.readFileSync(file).toString('base64'), operationId: 'take-' + i });
    assert.ok(res.media?.id, JSON.stringify(res).slice(0, 400));
    ids.push(res.media.id);
  }
  const ask = { projectId, evidence: 'seam', mediaId: ids[0], compareMediaId: ids[1] };
  const { join } = await agent('inspect_review_media', ask);
  assert.equal(join?.reliable, true, JSON.stringify(join));
  const { spliceTakes } = join.joins[0];
  assert.equal(spliceTakes.endingMediaId, ids[1]);
  const fixed = await agent('attach_media', { projectId, repairFromMediaId: ids[0], localRepair: { spliceTakes }, operationId: 'join-1' });
  assert.ok(fixed.media?.id && !ids.includes(fixed.media.id), JSON.stringify(fixed).slice(0, 400));
  assert.deepEqual(fixed.applied[0].align, spliceTakes.align);
  assert.ok((await agent('inspect_review_media', { ...ask, frames: [1] })).error);
  // Without a second version, seam still plays one video around a cut.
  assert.ok((await agent('inspect_review_media', { projectId, evidence: 'seam', mediaId: ids[0], window: [0.2, 1] })).seam?.preview);
});
