import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { compactMcpBody } from '../apps/service/mcp-compact.js';
import { perceptionQueue } from '../apps/service/perception-router.js';
import { probe, reviewStill, run } from '../packages/media/tools.js';
import { buildIsolatedPerceptionPrompt, buildPerceptualPacket } from '../packages/media/perceptual-packet.js';

const tmp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-review-image-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const still = (file, size, extra = []) => run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=1:duration=1`, '-frames:v', '1', ...extra, file]);
const clip = file => run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=24:duration=3', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);

test('审图副本缩到指定长边，小图沿用原文件，透明图保留 PNG，原图不变', async t => {
  const dir = tmp(t);
  const big = path.join(dir, 'big.png'), small = path.join(dir, 'small.png'), clear = path.join(dir, 'clear.png');
  await still(big, '1440x2560'); await still(small, '360x640');
  await still(clear, '1440x2560', ['-vf', 'format=rgba,colorchannelmixer=aa=0.5']);
  const before = fs.readFileSync(big);
  const made = await reviewStill(big, path.join(dir, 'out/big'));
  assert.deepEqual([made.width, made.height, made.mime, made.resized], [576, 1024, 'image/jpeg', true]);
  assert.deepEqual([made.sourceWidth, made.sourceHeight], [1440, 2560]);
  assert.ok(before.equals(fs.readFileSync(big)));
  const kept = await reviewStill(small, path.join(dir, 'out/small'));
  assert.equal(kept.path, small);
  assert.equal(kept.resized, false);
  const alpha = await reviewStill(clear, path.join(dir, 'out/clear'));
  assert.equal(alpha.mime, 'image/png');
  assert.match((await probe(alpha.path)).video.pixFmt, /rgba/);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'out')).sort(), ['big.jpg', 'clear.png'], '不留临时文件');
});

test('首帧审核给缩小副本，单个时间点给 720 宽单帧，两种取帧互不串用', async t => {
  const dir = tmp(t);
  const uc = createUseCases(openWorkspace(path.join(dir, 'ws')));
  t.after(() => uc.close());
  const user = { kind: 'user', actor: 'user:test', canApprove: true };
  const agent = { kind: 'host', actor: 'agent:cindy', canApprove: false };
  const { projectId } = await uc.manageProject({ action: 'create', path: path.join(dir, 'proj'), title: '审图测试' }, user);
  const sb = await uc.saveContent({ projectId, kind: 'storyboard', episode: 1, expectedBase: null, operationId: 'sb', value: { shots: [{
    id: 's1', seq: 1, duration: 3, scene: '楼道', characters: ['甲'], framing: '中景', camera: '固定', action: '甲抬手打招呼',
    image_prompt: '楼道中景，甲站在门前', video_prompt: '楼道固定中景，甲抬手后停稳。', end_state: '甲站定' }] } }, agent);
  await uc.approveVersion({ projectId, type: 'content', versionId: sb.revision?.id ?? sb.revisionId ?? sb.id ?? sb.versionId,
    expectedCurrent: null, userConfirmation: 'ok', operationId: 'ap' }, agent);

  const image = path.join(dir, 'first.png'), video = path.join(dir, 'take.mp4');
  await still(image, '1440x2560'); await clip(video);
  const first = await uc.attachMedia({ projectId, episode: 1, shot: 1, use: 'first_frame', path: image, inspect: true, operationId: 'a1' }, agent);
  const view = first.inspection.reviewImage;
  assert.deepEqual([view.width, view.height], [576, 1024]);
  assert.match(first.inspection.next, /reviewImage\.path/);
  assert.equal((await probe(first.inspection.media.path)).video.width, 1440, '原图路径仍指向原尺寸');
  assert.equal(compactMcpBody('attach_media', { handoffOnly: true }, first).inspection.reviewImage, view.path);
  const handoff = JSON.parse(fs.readFileSync(first.reviewHandoffFile, 'utf8'));
  assert.equal(handoff.reviewImage.path, view.path, '独立审片交接文件也带缩小副本');

  const take = await uc.attachMedia({ projectId, episode: 1, shot: 1, use: 'video', path: video, operationId: 'a2' }, agent);
  const inspect = extra => uc.inspectReviewMedia({ projectId, mediaId: take.media.id, forceFrames: true, ...extra }, agent);
  const pair = await inspect({ frames: [1, 2] });
  const one = await inspect({ frames: [1] });
  const again = await inspect({ frames: [1, 2] });
  const width = async f => (await probe(f.path)).video.width;
  assert.equal(await width(pair.frames[0]), 360);
  assert.equal(one.frames.length, 1);
  assert.equal(await width(one.frames[0]), 720);
  assert.equal(await width(again.frames[0]), 360);
  assert.equal(one.reviewImage, undefined);
});

test('图文模型收到一张拼图，拼图丢失时退回逐帧，局部放大不拼图', async t => {
  const dir = tmp(t);
  const file = path.join(dir, 'take.mp4');
  await clip(file);
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const project = { root: dir, manifest: { projectId: 'p' }, media: { measurement: () => null, saveMeasurement() {} } };
  const packet = (extra = {}) => buildPerceptualPacket({ project, sourcePath: file, media: { id: 'm', slot: 'shot/E001/s1/video', digest: 'd'.repeat(64), kind: 'video' },
    report: { video: { duration: 3, fps: 24 } }, context: { shot: { id: 's1', action: '抬手' } }, decomposedForVisionOnly: true, ...extra });
  const full = await packet();
  const sheet = full.decomposed.contactSheet;
  assert.equal(full.decomposed.frames.length, 6);
  assert.ok(full.decomposed.frames.at(-1).time >= 2.9, '镜尾那一格不能丢');
  assert.ok((await probe(sheet.path)).video.width >= 4 * 360);
  const prompt = buildIsolatedPerceptionPrompt({ packet: full, context: {} });
  assert.match(prompt, /每行 4 格/);
  assert.ok(prompt.includes(full.decomposed.frames.map(f => f.excerptTime.toFixed(2)).join('、')));

  const q = perceptionQueue(db);
  const job = q.enqueue({ project, packet: full, selection: {}, context: {} });
  q.ack({ key: job.key, phase: 'create', taskId: 'x' }, project);
  q.ack({ key: job.key, phase: 'get', revision: 1 }, project);
  const sent = q.poll()[0];
  assert.deepEqual(sent.attachments.map(a => a.name), ['contact_sheet.jpg']);
  assert.equal(sent.requiredAttachments, 1);
  fs.rmSync(sheet.path);
  const fallback = q.poll()[0];
  assert.equal(fallback.attachments.length, 6);
  assert.equal(fallback.requiredAttachments, 6);

  const zoom = await packet({ crop: [200, 200, 600, 600] });
  assert.equal(zoom.decomposed.contactSheet, undefined);
});

test('外发审图按审图尺寸缩小，多视图保留更大尺寸，显式尺寸优先', async t => {
  const dir = tmp(t);
  const file = path.join(dir, 'a.png');
  await still(file, '2560x1440');
  const project = { root: dir, manifest: { projectId: 'p' }, media: { measurement: () => null } };
  const edge = async (slot, extra = {}) => {
    const p = await buildPerceptualPacket({ project, sourcePath: file, media: { id: 'm', slot, digest: 'e'.repeat(64), kind: 'image' }, ...extra });
    return (await probe(p.currentExcerpt.path)).video.width;
  };
  assert.equal(await edge('shot/E001/s1/first_frame'), 1024);
  assert.equal(await edge('asset/甲/sheet'), 1536);
  assert.equal(await edge('shot/E001/s1/first_frame', { maxLongEdge: 640 }), 640);
});
