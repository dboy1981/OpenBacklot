import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeklEQVR4nO3PUQkAIBTAwFfSLHYypSH8OITBAtxm7fN1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYB7KlhWkTwQO0AAAAASUVORK5CYII=';
test('机位绑定：规则读取真实采纳图片，首帧和视频携带所选视图，未采纳视图不暗换母版', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-scene-bind-')));
  const service = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => { await service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = service.workspace.addHost('test');
  const agent = async (name, args) => {
    const res = await fetch(service.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    return (await res.json()).result.structuredContent;
  };
  const cookie = (await fetch(service.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (url, body) => (await fetch(service.url + '/api' + url, { method: 'POST', headers: { cookie, origin: service.url, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  const { projectId } = await agent('manage_project', { action: 'create',  path: path.join(dir, '作品'), title: '机位绑定' });
  const P = '/projects/' + projectId;
  await web('/shot-options', { projectId, name: 'firstFrame', enabled: true });
  const assets = await agent('save_content', { kind: 'assets',  projectId, expectedBase: null, operationId: 'assets', value: [...writingGuide('assets').example,
    ...['正打', '反打', '材质'].map(view => ({ type: 'scene', name: '客厅·' + view, description: '同一米色沙发与茶几，左墙窄窗主光，机位为' + view }))] });
  await web(P + '/revisions/' + assets.id + '/approve', { operationId: 'adopt-assets' });
  const images = {};
  for (const asset of ['客厅', '客厅·正打', '客厅·材质']) images[asset] = (await web(P + '/media/attach', { asset, use: 'portrait', base64: PNG, operationId: 'attach-' + Object.keys(images).length })).media;
  const views = ['正打', '材质', '', '反打'];
  const board = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, expectedBase: null, operationId: 'board', value: { shots: views.map((scene_view, i) => ({
    ...writingGuide('storyboard').example.shots[0], seq: i + 1, characters: [], prop_refs: [], line: '', speaker: '',
    scene: '客厅', framing: i === 1 ? '特写' : '中景', scene_view, action: '窗光照着米色沙发，薄帘随风轻动。',
    source_excerpt: '', image_prompt: '米色沙发和茶几居中，左墙窄窗透入冷光，木地板清楚，台灯在沙发旁。', video_prompt: '' })) } });
  const findings = await agent('inspect_stage', { projectId, episode: 1, kind: 'storyboard', revisionId: board.id });
  const falseWarnings = findings.checks.warnings.filter(w => w.code === 'B26' && [1, 2].includes(w.seq) && /没有通过审核/.test(w.message));
  assert.deepEqual(falseWarnings, [], '已采纳机位图不再误报未审核');
  await web(P + '/revisions/' + board.id + '/approve', { operationId: 'adopt-board' });
  for (const [shot, expected] of [[1, '客厅·正打'], [2, '客厅·材质'], [3, '客厅']]) {
    for (const use of ['video', 'first_frame']) {
      const prep = await agent('prepare_generation', { projectId, episode: 1, shot, use });
      const scene = prep.request.references.find(r => r.role === 'scene');
      assert.equal(scene.name, expected);
      assert.equal(scene.mediaId, images[expected].id);
    }
  }
  const query = { projectId, episode: 1, shot: 4 };
  const preparation = (await agent('get_media', { scope: 'shot', ...(query) })).preparation;
  assert.equal(preparation.owner, 'user');
  assert.ok(preparation.request.prompt);
  const choice = await agent('complete_task', preparation.decisionCall.args);
  assert.deepEqual(choice.choiceCard.options, preparation.options);
  assert.equal(choice.resultCard, undefined);
  for (const use of ['video', 'first_frame']) {
    const { error } = await agent('prepare_generation', { ...query, use });
    assert.equal(error.code, 'NOT_FOUND');
    assert.deepEqual(error.guidance.options, preparation.options);
  }
  const upload = { name: preparation.asset + '.png', base64: PNG };
  const supplied = await web(P + '/imports', upload);
  assert.equal((await web(P + '/imports', upload)).id, supplied.id);
  assert.equal((await agent('get_media', { scope: 'asset',  projectId })).supplied.length, 1);
  const picture = path.join(dir, '作品', supplied.file);
  const file = (await agent('get_media', { scope: 'shot', ...(query) })).preparation;
  assert.equal(file.owner, 'agent');
  assert.equal(file.args.path, picture);
  const attached = await agent(file.tool, { ...file.args, operationId: 'fixture-import' });
  const existing = await agent('complete_task', preparation.decisionCall.args);
  assert.equal(existing.choiceCard, undefined);
  assert.equal(existing.guidance.args.mediaId, attached.media.id);
  const failed = await agent('record_review', { projectId, mediaId: attached.media.id,
    checks: { image: { conclusion: 'fail', evidence: '0.0秒：两扇门向院内打开，设定要求朝外。' } }, note: '保留原机位，把门改为朝巷外开启。' });
  assert.ok(failed.review, JSON.stringify(failed.error));
  assert.equal(failed.review.outcome, 'fail');
  assert.equal(failed.repair.repairMediaId, attached.media.id);
  assert.equal((await agent('get_media', { scope: 'shot', ...(query) })).preparation.args.repairMediaId, attached.media.id);
  const fix = await agent('prepare_generation', failed.repair);
  assert.match(fix.request.prompt, /把门改为朝巷外开启/);
  assert.equal(fix.request.references.at(-1).mediaId, attached.media.id);
  assert.equal((await agent('prepare_generation', { ...failed.repair, asset: '客厅·正打' })).error.code, 'CONFLICT');
});
