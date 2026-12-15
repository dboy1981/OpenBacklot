import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createDraftBook, studioDraftKey, editRequest, frameStep } from '../apps/workbench/studio-drafts.js';
import { createStageService } from '../apps/service/stage-service.js';

function fixture() {
  const values = new Map();
  return {
    get length() { return values.size; },
    key: i => Array.from(values.keys())[i],
    getItem: id => values.get(id) ?? null,
    setItem: (id, value) => values.set(id, value),
    removeItem: id => values.delete(id)
  };
}
test('剪辑按稳定镜头和片源保存，撤销、恢复、重新打开不会污染相邻镜头', () => {
  const storage = fixture(), book = createDraftBook(() => storage);
  const open = (id, source, area = 'edit', store = book) => store.open(studioDraftKey('p', 2, id, area, source), { speed: 1 });
  const a = open('s001', 'v1');
  book.record(a, { speed: 1.5 });
  book.record(a, { speed: 1.5, headCut: 0.5 });
  assert.equal(book.read(open('s002', 'v1')).speed, 1);
  assert.equal(book.read(open('s001', 'v2')).speed, 1);
  assert.equal(book.move(open('s001', 'v1', 'stage'), -1), null);
  assert.deepEqual(book.move(a, -1), { speed: 1.5 });
  assert.deepEqual(book.move(a, 1), { speed: 1.5, headCut: 0.5 });
  const fresh = createDraftBook(() => storage);
  assert.deepEqual(fresh.read(open('s001','v1','edit',fresh)), book.read(a));
  book.move(a,-1);
  book.record(a,{ speed: 2 });
  assert.equal(book.move(a,1), null);
});
test('草稿存储失败时保留内存修改并允许重试', () => {
  let storage;
  const book = createDraftBook(() => storage), e = book.open('key', { x: 1 });
  assert.equal(book.record(e, { x: 2 }), false);
  assert.equal(book.failed(), true);
  assert.equal(book.read(e).x, 2);
  storage = fixture();
  assert.ok(book.retry());
  assert.equal(JSON.parse(storage.getItem('key')).data.x, 2);
});
test('拼镜禁止静默替换来源，保留零起点及剪辑组合，逐帧跟随素材', () => {
  const d = { spliceEnabled: true, spliceCutSeconds: 2, spliceEndingMediaId: 'v3', spliceEndingStart: 0,
    headCut: 0.5, tailCut: 0.3, cutRanges: [{ start: 1, end: 1.2 }], speed: 1.5, zoomEnd: 1.1, colorAnchor: true };
  assert.throws(() => editRequest(d, { id: 'v2' }), /后段素材/);
  const ops = editRequest(d, { id: 'v3' });
  assert.equal(ops.spliceTakes.endingMediaId, 'v3');
  assert.equal(ops.spliceTakes.endingStart, 0);
  for (const key of ['headCut','tailCut','speed','zoomEnd','colorAnchor','cutRanges']) assert.deepEqual(ops[key], d[key]);
  for (const fps of [24,25,30,60,30000/1001]) {
    let t = 0;
    for (let i=0; i<24; i++) t = frameStep(t, 1, fps);
    assert.ok(Math.abs(t * fps - 24) < 1e-8);
    assert.equal(frameStep(0,-1,fps), 0);
  }
});
test('同一素材两个遮罩按时间保留，切换底片后不串帧，兼容旧返修入口', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-mask-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stage = createStageService({ handle: () => ({ root, media: { getMedia: id => ({ id, kind: 'video' }) } }) });
  const put = (mediaId, at, prompt) => stage.saveMediaMaskOrVectors({ mediaId, at, prompt, strokes: [{ kind: 'inpaint', pts: [[0,0],[1,1]] }], maskBase64: Buffer.from(prompt).toString('base64') });
  const a = put('v1', 1.05, '左'), b = put('v1', 3, '右');
  put('v2', 1.05, '中');
  assert.notEqual(a.maskPath,b.maskPath);
  assert.equal(fs.readFileSync(path.join(root,a.maskPath),'utf8'), '左');
  assert.deepEqual(stage.getMaskFrames({mediaId:'v1'}).frames, [1.05,3]);
  assert.equal(stage.getMaskFrames({mediaId:'v2',at:1.05}).frame.prompt,'中');
  assert.equal(stage.getMaskFrames({mediaId:'v1',at:1.05}).frame.strokes.length,1);
  const latest = JSON.parse(fs.readFileSync(path.join(root,'.openbacklot/masks/v1_meta.json')));
  assert.equal(latest.at,3);
  assert.equal(latest.maskPath,b.maskPath);
  assert.throws(() => put('v1',-2,'无效'));
});
