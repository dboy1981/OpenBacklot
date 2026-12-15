// 《OpenBacklot 借鉴 OpenMontage 的优化方案》4.2（P1-2）：用量口径。
// 调用次数、预估和真实账单分开；“从零拍一遍”和“从当前版本继续”分开。这里没有接任何真实报价或账单。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createProject, openProject, shotSlot } from '../packages/project/index.js';
import { episodeAudit } from '../apps/service/episode-audit.js';
import { receiptGuidance } from '../apps/service/tool-guidance.js';

function fixture(t, count = 5) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-om-usage-'));
  const root = path.join(dir, 'work');
  createProject(root);
  const p = openProject(root);
  t.after(() => { p.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const board = { shots: Array.from({ length: count }, (_, i) => ({ id: 's0' + (i + 1), seq: i + 1 })) };
  const slot = seq => shotSlot(1, 's0' + seq, 'video');
  let n = 0;
  const add = (seq, extra = {}) => p.media.addMedia(slot(seq), Buffer.from('video' + ++n), { kind: 'video', ext: 'mp4', ...extra });
  const order = (seq, jobId, end = 'failed', server = 'mivo') => {
    const g = p.media.reserve(slot(seq), { capability: 'video', route: { server } });
    if (jobId) p.media.updateGeneration(g.id, 'submitted', { jobId });
    if (end) p.media.updateGeneration(g.id, end, end === 'failed' ? { reason: 'test' } : {});
    return g;
  };
  const review = (id, outcome, extra = {}) => p.media.addReview(id, { outcome, method: 'frames', checks: {}, findings: [], reasons: [], ...extra });
  return { p, board, add, order, review, read: () => episodeAudit(p, 1, board) };
}

test('从当前版本继续：复用、原单未结、有候选待看、要补拍各算各的', t => {
  const { p, add, order, review, read } = fixture(t);
  // 第 1 镜已采纳。第 2 镜有候选没人看。第 3 镜的候选判了失败。第 4 镜原单还没结果。第 5 镜什么都没有。
  p.media.decide(add(1).id, 'accepted', { actor: 'user:web' });
  add(2);
  review(add(3).id, 'fail');
  order(4, 'job-4', null);
  const a = read().remaining;
  assert.deepEqual([a.reuse, a.waiting, a.verify, a.retake], [1, 1, 1, 2]);
  assert.deepEqual([a.waitingShots, a.verifyShots, a.retakeShots], [[4], [2], [3, 5]]);
  assert.deepEqual(a.newVideoCalls, { ifCandidatesWork: 2, ifCandidatesFail: 3 }, '候选能用和不能用分别列出，原单未结的不算新增');
  assert.deepEqual(a.fromScratch, { videoCalls: 5 }, '从零拍一遍是另一个口径');
  assert.equal(a.unit, 'shot_video');
  assert.deepEqual(a.notCounted, ['image', 'voice'], '没有估的项目写明，不当作零');

  // 失败的版本标出了可用片段，就值得先试剪。
  const failed = add(5);
  review(failed.id, 'fail', { checks: { _highlights: [{ start: 0.5, end: 2.5, evidence: '转头完整' }] } });
  assert.deepEqual(read().remaining.retakeShots, [3]);
  assert.deepEqual(read().remaining.verifyShots, [2, 5]);
});

test('过期素材不计复用：采纳版基于旧分镜时算要补拍', t => {
  const { p, add, read } = fixture(t, 2);
  p.media.decide(add(1).id, 'accepted', { actor: 'user:web' });
  p.media.decide(add(2, { inputs: { fingerprint: 'old-storyboard' } }).id, 'accepted', { actor: 'user:web' });
  const a = read();
  assert.equal(a.accepted.stale, 1);
  assert.equal(a.accepted.count, 1);
  assert.deepEqual([a.remaining.reuse, a.remaining.retake], [1, 1]);
  assert.deepEqual(a.remaining.retakeShots, [2]);
});

test('同一单查三遍只计一次，未知费用留空不记零', t => {
  const { p, add, order, read } = fixture(t, 2);
  assert.equal(read().remaining.retakeRatio, null, '没有已结订单时不估重试余量');
  const g = order(1, 'job-a', null);
  // 同一个任务号被登记了三次（重复查询或重放）。
  order(1, 'job-a');
  order(1, 'job-a');
  const pending = read();
  assert.deepEqual([pending.orders.first, pending.orders.retakes, pending.orders.inFlight], [1, 0, 1]);
  assert.equal(pending.remaining.waiting, 1, '原单未结时先查原单');
  assert.equal(pending.remaining.newVideoCalls.ifCandidatesFail, 1, '只有第 2 镜算新增');
  p.media.updateGeneration(g.id, 'failed', { reason: 'test' });
  order(1, 'job-b');
  const a = read();
  assert.deepEqual([a.orders.first, a.orders.retakes], [1, 1]);
  assert.equal(a.remaining.retakeRatio, 1, '重试余量取自本集已结订单的实际比例');
  assert.equal(a.remaining.cost, null, '没有报价时金额留空');
  assert.equal(a.receipts.media.tokens, null, '没有回执的用量不当作零');
  assert.deepEqual(read(), a, '重复读取结果不变');
  add(1);
});

test('引导语区分“没有新增视频生成”和“没有付费调用”', t => {
  const { p, add, read } = fixture(t, 2);
  p.media.decide(add(1, { source: 'local_repair', inputs: { repairedFrom: 'x' } }).id, 'accepted', { actor: 'user:web' });
  add(2);
  const args = { projectId: 'p', episode: 1, audit: true };
  const some = receiptGuidance('get_media', args, { audit: read() });
  assert.match(some.message, /从当前版本继续：1 镜复用，1 镜先看候选，0 镜要补拍，新增镜头视频 0–1 次，金额未知/);
  p.media.decide(add(2, { source: 'local_repair', inputs: { repairedFrom: 'y' } }).id, 'accepted', { actor: 'user:web' });
  const done = receiptGuidance('get_media', args, { audit: read() });
  assert.match(done.message, /不需要新增镜头视频生成，看片分析和配音另算/);
  assert.doesNotMatch(done.message, /没有付费|完全离线|免费/);
});
