import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { handInReview } from '../apps/service/result-cards.js';

const user = { kind: 'user', actor: 'user:web', canApprove: true };
const agent = { kind: 'host', actor: 'agent:cindy', canApprove: false };
const spoken = {
  id: 'spoken', scene: '茶室', characters: ['林夏'], speaker: '林夏', line: '明早见。',
  action: '林夏站在窗边说话。', image_prompt: '林夏站在茶室窗边。', video_prompt: '林夏望向窗外，轻声说话。'
};
const tree = {
  id: 'quiet', scene: '院中', characters: [], action: '树叶摇动。',
  image_prompt: '树叶在阳光里摇动。', video_prompt: '树叶轻轻摇动。没有台词。'
};

function setup(t, initial = [spoken]) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-repairs-')));
  const workspace = openWorkspace(path.join(dir, 'ws'));
  const svc = createUseCases(workspace);
  t.after(() => {
    svc.close();
    workspace.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { projectId } = svc.createProject({ path: path.join(dir, 'work'), title: '修订计数' }, user);
  svc.setRouting({ scope: 'project', projectId, capability: 'video',
    value: { method: 'agent-mcp', server: 'test-media', modelHint: 'test-model' } }, user);
  svc.setGrant({ projectId, capability: 'video', provider: 'mcp:test-media', allowed: true }, user);
  svc.setPolicies({ projectId, policies: { assetPrepPolicy: { missingRefMode: 'text_fallback' } } }, user);
  const approve = id => svc.approveRevision({ projectId, revisionId: id }, user);
  approve(svc.saveContent({ projectId, kind: 'assets', value: [
    { type: 'style', name: '画风', description: '写实清晨' },
    { type: 'character', name: '林夏', appearance: '身穿深蓝长衫' },
    { type: 'scene', name: '院中', description: '阳光透过树叶，斑驳落在石地面。' },
    { type: 'scene', name: '茶室', description: '茶室正面大窗透入阳光。' }
  ] }, agent).id);
  approve(svc.saveContent({ projectId, kind: 'episode', episode: 1,
    text: '【场景一】茶室\n△林夏望向窗外，窗外一阵风吹过，木桌上的茶还冒着热气。\n林夏：明天见。\n【场景二】院中\n△阳光透过薄雾落在树梢上，树叶随风摇曳。' }, agent).id);
  const save = (expectedBase, entries) => svc.saveContent({
    projectId, episode: 1, kind: 'storyboard', expectedBase, value: { shots: entries.map((entry, i) => ({
      framing: '中景', camera: '固定', duration: 4, first_frame_source: 'independent',
      first_frame_reason: '独立场景', ...entry, seq: i + 1
    })) }
  }, agent);
  const board = save(null, initial);
  approve(board.id);
  const { plan } = svc.proposePlan({ projectId, episode: 1, template: 'delivery' }, agent);
  const args = { projectId, planId: plan.id };
  const start = svc.controlPlan({ ...args, action: 'start' }, user);
  const status = () => svc.planStatus(args, agent);
  return { svc, args, board, status, save, approve, start };
}

test('修订次数跟随镜头和规则，换镜序、改别镜、改相机、反复读状态都不计入台词修订', t => {
  const { board, status, save, start, approve } = setup(t, [spoken, tree]);
  assert.equal(start.status.repairAttempts, 0);
  const other = save(board.id, [spoken, { ...tree, action: '风吹树叶。' }]);
  approve(other.id);
  const result = status();
  assert.equal(result.status.repairAttempts, 0);
  assert.equal(result.next.key, start.next.key);
  const moved = save(other.id, [tree, spoken]);
  approve(moved.id);
  const reordered = status();
  assert.equal(reordered.next.shot, 'spoken');
  assert.equal(reordered.next.seq, 2);
  assert.equal(reordered.next.key, start.next.key);
  assert.equal(reordered.status.repairAttempts, 0);
  const changed = { ...spoken, line: '后天见。' };
  const attempt = save(moved.id, [tree, changed]);
  approve(attempt.id);
  for (let i = 0; i < 3; i++) assert.equal(status().status.repairAttempts, 1);
  const sameLine = save(attempt.id, [tree, { ...changed, camera: '缓慢推进' }]);
  approve(sameLine.id);
  assert.equal(status().status.repairAttempts, 1);
  const second = save(sameLine.id, [tree, { ...spoken, line: '下周见。' }]);
  approve(second.id);
  assert.equal(status().status.requiresDecision, true);
});

test('两次未通过的候选可在不刷新期间累积，卡片指出最新台词，旧卡不能采纳或误放行', t => {
  const { svc, args, board, status, save, start } = setup(t);
  assert.equal(start.status.repairAttempts, 0);
  const one = save(board.id, [{ ...spoken, line: '后天见。' }]);
  const two = save(one.id, [{ ...spoken, line: '下周见。' }]);
  const waiting = status();
  assert.equal(waiting.status.repairAttempts, 2);
  assert.equal(waiting.status.kind, 'waiting_author');
  assert.equal(waiting.next.requiresApproval, true);
  assert.equal(waiting.next.expectedCurrent, board.id);
  assert.equal(waiting.next.revisionId, two.id);
  assert.equal(waiting.plan.spec.boardRevision, board.id);
  const card = handInReview({ ...args, action: 'confirm_plan' }, agent, svc, target => target);
  assert.equal(card.workbench.versionId, two.id);
  assert.match(card.choiceCard.message, /下周见/);
  assert.match(card.choiceCard.message, /明天见/);
  assert.doesNotMatch(card.choiceCard.message, /明早见/);
  const option = card.choiceCard.options.at(-1);
  assert.match(option.label, /采纳/);
  assert.match(option.send, /approve_version/);
  for (const value of [args.planId, two.id, board.id]) assert.ok(option.send.includes(value));

  const reserve = () => svc.recordGeneration({ ...args, action: 'reserve', use: 'video', episode: 1,
    shot: 'spoken', operationId: 'reserve' }, agent);
  assert.throws(reserve, { code: 'PLAN_CURSOR' });
  for (const revisionId of [undefined, board.id, two.id]) {
    assert.throws(() => svc.productionPlan({ ...args, action: 'confirm', controlAction: 'resume',
      waiveChecks: true, revisionId, operationId: 'resume', userConfirmation: '继续' }, agent), { code: 'CONFLICT' });
  }
  const latest = save(two.id, [{ ...spoken, line: '月底见。' }]);
  const accept = versionId => svc.approveVersion({ ...args, type: 'content', versionId, expectedCurrent: board.id,
    waiveChecks: true, userConfirmation: '采纳并跳过这一版文字检查', operationId: 'approve-draft' }, agent);
  assert.throws(() => accept(two.id), { code: 'CONFLICT' });
  assert.equal(status().next.revisionId, latest.id);
  assert.equal(accept(latest.id).id, latest.id);
  assert.equal(accept(latest.id).id, latest.id);
  assert.equal(status().next.action, 'generate');
  assert.equal(reserve().generation.inputs.storyboardRevision, latest.id);
});

test('相同台词重复保存不算新尝试，退回后不再把被退回稿交给用户，修好后解除等待', t => {
  const { svc, args, board, status, save } = setup(t);
  const first = save(board.id, [{ ...spoken, line: '后天见。' }]);
  const duplicate = save(first.id, [{ ...spoken, line: '后天见。', action: '林夏缓缓转身说话。' }]);
  assert.equal(status().status.repairAttempts, 1);
  const rejected = save(duplicate.id, [{ ...spoken, line: '月底见。' }]);
  assert.equal(status().status.requiresDecision, true);
  svc.rejectRevision({ projectId: args.projectId, revisionId: rejected.id, note: '请按原台词改' }, user);
  const after = status();
  assert.equal(after.status.repairAttempts, 1);
  assert.equal(after.next.revisionId, duplicate.id);
  const fixed = save(duplicate.id, [{ ...spoken, line: '明天见。' }]);
  assert.equal(fixed.checks.errors.length, 0);
  const ready = status();
  assert.equal(ready.plan.spec.boardRevision, fixed.id);
  assert.equal(ready.next.action, 'generate');
});

test('剧本改版后，已绑定候选重新出现台词错误，直接恢复制作单不能代替采纳', t => {
  const { svc, args, board, status, save, approve } = setup(t);
  const valid = save(board.id, [{ ...spoken, line: '明天见。' }]);
  assert.equal(status().plan.spec.boardRevision, valid.id);
  const episode = { projectId: args.projectId, kind: 'episode', episode: 1 };
  const script = svc.getContent(episode).accepted;
  approve(svc.saveContent({ ...episode, expectedBase: script.id, text: script.text.replace('明天见。', '改天见。') }, agent).id);
  assert.equal(status().next.requiresApproval, true);
  assert.throws(() => svc.productionPlan({ ...args, action: 'confirm', controlAction: 'resume',
    waiveChecks: true, revisionId: valid.id, operationId: 'skip', userConfirmation: '跳过检查' }, agent), { code: 'CONFLICT' });
  const first = save(valid.id, [{ ...spoken, line: '后天见。' }]);
  const latest = save(first.id, [{ ...spoken, line: '月底见。' }]);
  const handoff = status();
  assert.equal(handoff.status.requiresDecision, true);
  assert.equal(handoff.next.revisionId, latest.id);
  assert.match(handoff.next.issues[0].message, /改天见/);
  assert.throws(() => svc.prepareGeneration({ ...args, use: 'video', episode: 1, shot: 'spoken' }, agent), { code: 'CONFLICT' });
});
