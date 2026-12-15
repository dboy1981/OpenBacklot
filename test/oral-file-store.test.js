import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createProject, openProject, episodeSlot } from '../packages/project/index.js';

const slot = episodeSlot(1, 'final');
const options = { kind: 'video', ext: 'mp4', mime: 'video/mp4', source: 'render', actor: 'oral-editor', inputs: { mode: 'final', subtitles: true },
  sidecar: { ext: 'srt', bytes: Buffer.from('1\n00:00:00,000 --> 00:00:01,000\n你好\n') } };

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-oral-store-'));
  const root = path.join(dir, '作品');
  createProject(root, '口播');
  const project = openProject(root);
  t.after(() => { project.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const input = path.join(dir, 'render.mp4');
  fs.writeFileSync(input, 'video');
  const staging = () => fs.readdirSync(path.join(root, '.openbacklot/staging'));
  const target = path.join(root, '04-交付/E001/口播-E001-v001.mp4');
  return { media: project.media, input, staging, target, srt: target.replace(/\.mp4$/, '.srt') };
}

test('本机成片以分块方式入库，原片独立，摘要与字节接口一致且共用幂等编号', async t => {
  const { media, input, staging, target, srt } = fixture(t);
  const bytes = Buffer.alloc(3 * 1024 * 1024 + 101, 7);
  bytes[bytes.length - 1] = 9;
  fs.writeFileSync(input, bytes);
  const wholeRead = () => assert.fail('成片入库不应整读');
  const sync = t.mock.method(fs, 'readFileSync', wholeRead), asyncRead = t.mock.method(fs.promises, 'readFile', wholeRead);
  const first = await media.addMediaFile(slot, input, { ...options, operationId: 'first' });
  sync.mock.restore();
  asyncRead.mock.restore();
  assert.equal(first.digest, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(first.size, bytes.length);
  assert.equal(first.duplicate, false);
  assert.equal(first.actor, 'oral-editor');
  assert.deepEqual(first.inputs, options.inputs);
  assert.equal(media.mediaPath(first.id), fs.realpathSync(target));
  assert.deepEqual(fs.readFileSync(srt), options.sidecar.bytes);
  assert.deepEqual(fs.readFileSync(input), bytes);
  const replay = media.addMedia(slot, bytes, { ...options, operationId: 'first' });
  assert.deepEqual(replay, first);
  const duplicate = await media.addMediaFile(slot, input, { ...options, sidecar: { ext: 'srt', bytes: Buffer.from('changed') } });
  assert.equal(duplicate.id, first.id);
  assert.equal(duplicate.duplicate, true);
  assert.deepEqual(fs.readFileSync(srt), options.sidecar.bytes);
  fs.writeFileSync(input, 'new input');
  assert.deepEqual(fs.readFileSync(target), bytes);
  await assert.rejects(media.addMediaFile(slot, input, { ...options, operationId: 'first' }), { code: 'OPERATION_REUSED' });
  const second = await media.addMediaFile(slot, input, options);
  assert.equal(second.number, 2);
  assert.equal(media.listSlot(slot).versions.length, 2);
  assert.deepEqual(staging(), []);
});

test('并发导入相同文件仅登记一次，保留同名文件和字幕，失败后回滚', async t => {
  const { media, input, staging, target, srt } = fixture(t);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, 'untouched');
  await assert.rejects(media.addMediaFile(slot, input, options), { code: 'CONFLICT' });
  assert.equal(fs.readFileSync(target, 'utf8'), 'untouched');
  assert.equal(fs.existsSync(srt), false);
  fs.unlinkSync(target);
  fs.writeFileSync(srt, 'untouched srt');
  await assert.rejects(media.addMediaFile(slot, input, options), { code: 'CONFLICT' });
  assert.equal(fs.readFileSync(srt, 'utf8'), 'untouched srt');
  fs.unlinkSync(srt);
  await assert.rejects(media.addMediaFile(slot, input, { ...options, generation: 'missing' }), { code: 'NOT_FOUND' });
  assert.equal(fs.existsSync(target), false);
  assert.equal(fs.existsSync(srt), false);
  assert.equal(media.listSlot(slot).versions.length, 0);
  const versions = await Promise.all([media.addMediaFile(slot, input, options), media.addMediaFile(slot, input, options)]);
  assert.equal(versions[0].id, versions[1].id);
  assert.deepEqual(versions.map(item => item.duplicate).sort(), [false, true]);
  assert.equal(media.listSlot(slot).versions.length, 1);
  assert.deepEqual(staging(), []);
});

test('本机成片拒绝相对路径、目录、空文件及错误槽位，中断后清理暂存', async t => {
  const { media, input, staging, target } = fixture(t);
  await assert.rejects(media.addMediaFile(slot, 'relative.mp4', options), /绝对路径/);
  await assert.rejects(media.addMediaFile(slot, path.dirname(input), options), /普通文件/);
  await assert.rejects(media.addMediaFile(slot, input, { ...options, kind: 'image' }), /只接受视频/);
  fs.truncateSync(input, 0);
  await assert.rejects(media.addMediaFile(slot, input, options), /非空/);
  fs.truncateSync(input, 6 * 1024 * 1024);
  const ac = new AbortController();
  const adding = media.addMediaFile(slot, input, { ...options, signal: ac.signal });
  ac.abort();
  await assert.rejects(adding, { name: 'AbortError' });
  assert.equal(fs.existsSync(target), false);
  assert.equal(media.listSlot(slot).versions.length, 0);
  assert.deepEqual(staging(), []);
});
