import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openProject } from '../packages/project/index.js';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { receiptGuidance } from '../apps/service/tool-guidance.js';
import { buildPrompt, buildSheetPrompt } from '../packages/production/portrait-prompt.js';

const user = { kind: 'user', actor: 'user:web', canApprove: true };
const agent = { kind: 'host', actor: 'agent:cindy', canApprove: false };
const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeklEQVR4nO3PUQkAIBTAwBfOcKY1gyH8OITBAtzm7PV1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYB3+uhljmtvJAAAAAASUVORK5CYII=';

test('人物棚拍保留画风、妆造，隔离剧情布景，场景图仍引用原画风', () => {
  const style = { description: '写实水墨，战场硝烟，月亮挂在天空，织物细腻。' };
  const character = { type: 'character', name: '苏棠', description: '外貌：女，32 岁，月白交领襦裙，长发。' };
  for (const prompt of [buildPrompt(character, style), buildSheetPrompt(character, style)]) {
    assert.doesNotMatch(prompt, /战场|月亮|硝烟/);
    assert.match(prompt, /写实水墨，织物细腻/);
    assert.match(prompt, /纯色浅灰背景/);
    assert.match(prompt, /月白交领襦裙/);
  }
  assert.match(buildPrompt({ type: 'scene', name: '关隘', description: '城楼' }, style), /战场硝烟，月亮/);
});

test('机位图在预留前识别主图依赖，复用主图候选，采纳后自动带上母版', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-master-')));
  const ws = openWorkspace(path.join(dir, 'home'));
  const svc = createUseCases(ws);
  t.after(() => { svc.close?.(); ws.close?.(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { projectId } = svc.createProject({ path: path.join(dir, 'work'), title: '机位测试' }, user);
  const value = [...svc.getWritingGuide({ kind: 'assets' }).example,
    { type: 'scene', name: '客厅·高空俯瞰', description: '从楼梯向下看，客厅里沙发在左，茶几居中。' }];
  const rev = svc.saveContent({ projectId, kind: 'assets', operationId: 'save', value }, agent);
  svc.approveRevision({ projectId, revisionId: rev.id, operationId: 'adopt' }, user);
  const view = { projectId, asset: '客厅·高空俯瞰', use: 'portrait' };
  const missing = e => e.code === 'NOT_FOUND' && e.details.preparation.args.asset === '客厅';
  assert.throws(() => svc.prepareGeneration({ ...view, autoReserve: true }, agent), missing);
  assert.throws(() => svc.recordGeneration({ ...view, action: 'reserve', operationId: 'reserve' }, agent), missing);
  assert.deepEqual(svc.getAssetMedia({ projectId }).assets.find(a => a.name === view.asset).uses.portrait.generations, []);
  const project = openProject(path.join(dir, 'work'));
  try {
    project.setPolicy('assetPrepPolicy', { missingRefMode: 'text_fallback' }, user.actor);
    assert.deepEqual(svc.prepareGeneration(view, agent).request.references, []);
    project.setPolicy('assetPrepPolicy', { missingRefMode: 'block' }, user.actor);
  } finally { project.close(); }
  const master = { projectId, asset: '客厅', use: 'portrait', base64 };
  const draft = await svc.attachMedia({ ...master, operationId: 'draft', inspect: true }, agent);
  assert.deepEqual(draft.inspection?.checklist?.image?.conclusions, ['pass', 'fail', 'unverified'], JSON.stringify(draft.inspectionError ?? draft.inspection?.checklist ?? Object.keys(draft)));
  const blind = await svc.inspectReviewMedia({projectId,mediaId:draft.media.id,evidence:'blind'},agent);
  assert.ok(blind.checklist.image.failWhen.length);
  assert.deepEqual(draft.inspection.reviewTemplate, blind.reviewTemplate);
  assert.deepEqual(draft.inspection.checklist, blind.checklist);
  assert.deepEqual(blind.reviewTemplate,{projectId,mediaId:draft.media.id,checks:{image:{conclusion:'',evidence:''}}});
  assert.match(draft.inspection.next, /checks\.image/);
  assert.doesNotMatch(draft.inspection.next, /五项|秒数/);
  assert.match(receiptGuidance('attach_media', master, draft).message, /checks\.image/);
  assert.throws(() => svc.prepareGeneration(view, agent), e => e.details.preparation.args.mediaId === draft.media.id);
  const example = svc.getWritingGuide({ kind: 'storyboard' }).example.shots[0];
  const board = svc.saveContent({ projectId, episode: 1, kind: 'storyboard', operationId: 'board', value: {
    shots: [{ ...example, seq: 1, characters: [], prop_refs: [], line: '', speaker: '', scene: '客厅', scene_view: '高空俯瞰',
      image_prompt: '楼梯俯拍客厅，沙发在左，茶几居中，窗外的光投在地板上。', action: '客厅空镜，无人，窗帘轻摆。', video_prompt: '' }]
  } }, agent);
  svc.approveRevision({ projectId, revisionId: board.id, operationId: 'adopt-board' }, user);
  const prep = svc.getShotMedia({ projectId, episode: 1, shot: 1 }, agent).preparation;
  assert.equal(prep.asset, '客厅');
  assert.equal(prep.args.mediaId, draft.media.id);
  svc.decideMedia({ projectId, mediaId: draft.media.id, verdict: 'approve', operationId: 'approve' }, user);
  assert.equal(svc.prepareGeneration(view, agent).request.references[0].mediaId, draft.media.id);
});

test('交回图片提示兼容路径和原图链接，保留原单核对提醒', () => {
  const result = receiptGuidance('record_generation', { action: 'submitted' },
    { generation: { state: 'submitted', capability: 'image', jobId: 'image-123' } });
  assert.match(result.message, /image-123/);
  assert.match(result.message, /url.*HTTPS.*path.*绝对路径/);
  assert.match(result.message, /不要重复下单/);
});
