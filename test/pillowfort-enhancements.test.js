import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startService } from '../apps/service/server.js';
import { openProject, episodeSlot } from '../packages/project/index.js';
import { writingGuide } from '../packages/production/guides.js';

const PNG_A = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PNG_B = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function minimalMp4(dir) {
  const file = path.join(dir, 'sample.mp4');
  // Valid ftyp + moov minimal MP4 header recognized by detectMedia
  const ftyp = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32
  ]);
  const mdat = Buffer.from([0x00, 0x00, 0x00, 0x10, 0x6d, 0x64, 0x61, 0x74, 1, 2, 3, 4, 5, 6, 7, 8]);
  fs.writeFileSync(file, Buffer.concat([ftyp, mdat]));
  return fs.readFileSync(file).toString('base64');
}

async function setup(t, name) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-' + name + '-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50, presenceMs: 400 });
  t.after(() => svc.close().catch(() => {}));
  let rpc = 0;
  const token = svc.workspace.addHost('cindy');
  const agent = async (tool, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name: tool, arguments: args } })
    });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' },
      body: body && JSON.stringify(body)
    });
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, headers: r.headers, data };
  };
  return { dir, svc, agent, web };
}

test('Phase 1: 画面级视觉批注 + 局部返修带入批注图与可用区间', async t => {
  const { dir, svc, agent, web } = await setup(t, 'visual-notes');
  const created = (await web('/projects/create', { path: path.join(dir, '作品'), title: '视觉批注测试' })).data;
  const projectId = created.projectId;
  const P = `/projects/${projectId}`;
  await web(`${P}/policies`, { firstFramePolicy: { mode: 'on' } });

  const assets = await agent('save_content', { kind: 'assets',  projectId, value: writingGuide('assets').example, expectedBase: null, operationId: 'a1' });
  await web(`${P}/revisions/${assets.id}/approve`, { operationId: 'a1-ok' });
  const shot = { ...writingGuide('storyboard').example.shots[0], characters: ['林夏'], prop_refs: [], scene_view: '', duration: 5 };
  const board = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots: [shot] }, expectedBase: null, operationId: 'b1' });
  await web(`${P}/revisions/${board.id}/approve`, { operationId: 'b1-ok' });

  const portrait = await agent('attach_media', { projectId, asset: '林夏', use: 'portrait', base64: PNG_A, operationId: 'p1' });
  await web(`${P}/media/${portrait.media.id}/decide`, { verdict: 'approve', operationId: 'p1-ok' });
  const sceneImg = await agent('attach_media', { projectId, asset: '客厅', use: 'portrait', base64: PNG_A, operationId: 's1' });
  await web(`${P}/media/${sceneImg.media.id}/decide`, { verdict: 'approve', operationId: 's1-ok' });

  // Agent 提交一版首帧候选
  const ff = await agent('attach_media', { projectId, episode: 1, shot: 1, use: 'first_frame', base64: PNG_A, operationId: 'ff1' });
  assert.equal(ff.media.state, 'candidate');

  // 用户在工作台添加带画圈标注图的视觉批注（即使尚未正式审片 fail，也允许按批注局部返修）
  const noteRes = await web(`${P}/media/${ff.media.id}/notes`, {
    text: '圈出左手位置穿帮，改为自然垂落',
    at: 0,
    strokes: [{ tool: 'circle', color: '#ef4444', x1: 0.2, y1: 0.3, x2: 0.5, y2: 0.6 }],
    overlayBase64: PNG_B
  });
  assert.equal(noteRes.status, 200);
  assert.equal(noteRes.data.note.hasOverlay, true);
  assert.equal(noteRes.data.note.strokes.length, 1);

  // 可通过同源路由读取批注合成图（满足 CSP）
  const overlayResp = await web(`${P}/notes/${noteRes.data.note.id}/overlay`);
  assert.equal(overlayResp.status, 200);
  assert.match(overlayResp.headers.get('content-type'), /image\/png/);
  assert.ok(overlayResp.data.equals(Buffer.from(PNG_B, 'base64')));

  // prepareGeneration 带 repairMediaId 时，无需先 fail 审片即可直接带出批注图（repair_annotation）
  const prep = await agent('prepare_generation', { projectId, episode: 1, shot: 1, use: 'first_frame', repairMediaId: ff.media.id });
  assert.ok(prep.request, JSON.stringify(prep));
  assert.equal(prep.request.repair.mediaId, ff.media.id);
  assert.equal(prep.request.repair.visualNotes, 1);
  assert.ok(prep.request.references.some(r => r.role === 'repair_source' && r.mediaId === ff.media.id));
  const annRef = prep.request.references.find(r => r.role === 'repair_annotation');
  assert.ok(annRef && fs.existsSync(annRef.path));
  assert.match(prep.request.prompt, /repair_annotation/);
  assert.match(prep.request.prompt, /圈出左手位置穿帮/);

  // 也支持在视频版本上标记 usableRanges 并带入返修
  const vidBase64 = minimalMp4(dir);
  const vid = await agent('attach_media', { projectId, episode: 1, shot: 1, use: 'video', base64: vidBase64, operationId: 'v1' });
  const urRes = await web(`${P}/media/${vid.media.id}/usable-ranges`, {
    ranges: [{ start: 0, end: 2.3, evidence: '前半段推门动作稳定可用' }]
  });
  assert.equal(urRes.status, 200);
  assert.equal(urRes.data.media.usableRanges.length, 1);

  await web(`${P}/media/${vid.media.id}/notes`, { start: 2.5, text: '后半段转身抖动' });
  const vPrep = await agent('prepare_generation', { projectId, episode: 1, shot: 1, use: 'video', repairMediaId: vid.media.id });
  assert.equal(vPrep.request.repair.usableRanges.length, 1);
  assert.match(vPrep.request.prompt, /0–2.3秒/);

  // 即使没有正式审片 fail 或时间码批注，仅网页端「退回并写明意见」后点击返修（含分镜微调后）也能直接发起局部返修
  const vid2 = await agent('attach_media', { projectId, episode: 1, shot: 1, use: 'video', base64: minimalMp4(dir, 1.5), operationId: 'v2' });
  const rejRes = await web(`${P}/media/${vid2.media.id}/decide`, { verdict: 'reject', note: '两人的位置跟第一镜不匹配，重拍', operationId: 'rej-v2' });
  assert.equal(rejRes.status, 200);
  const rejPrep = await web(`${P}/media/prepare`, { episode: 1, shot: 1, use: 'video', repairMediaId: vid2.media.id });
  assert.equal(rejPrep.status, 200, JSON.stringify(rejPrep.data));
  assert.match(rejPrep.data.request.repair.feedback, /两人的位置跟第一镜不匹配，重拍/);
  assert.match(rejPrep.data.request.prompt, /两人的位置跟第一镜不匹配，重拍/);

});

test('Phase 2: 引导式立项问答 + 样板短剧一键 Remix（full 与 style_only）', async t => {
  const { dir, agent, web } = await setup(t, 'guided-remix');

  // 1. 引导式立项问答
  const p1 = (await web('/projects/create', { path: path.join(dir, '引导作品'), title: '零剧本起稿' })).data;
  const kRes = await web(`/projects/${p1.projectId}/kickoff`, {
    preset: 'managed_fast',
    intake: {
      guidedBrief: {
        concept: '雨夜电车售票员捡到一张明天日期的车票。',
        characters: '林晚（冷静售票员）、神秘黑衣乘客',
        style: '写实冷暖反差悬疑',
        pacing: '固定中近景优先，道具特写留足 2 秒',
        episodesCount: '3'
      }
    },
    initialPlan: { create: false }
  });
  assert.equal(kRes.status, 200);
  assert.ok(kRes.data.originals.some(o => o.name === '创意简报.md'));
  assert.ok(kRes.data.preferences.some(p => p.rule.includes('写实冷暖反差悬疑')));

  // 2. 样板列表 + 一键 Remix（full 模式）
  const tmpls = (await web('/templates')).data;
  assert.ok(tmpls.templates.length >= 2);
  const fullRemix = await web('/projects/remix', {
    templateId: 'last-tram',
    title: '末班车二创版',
    path: path.join(dir, '末班车二创版'),
    mode: 'full'
  });
  assert.equal(fullRemix.status, 200);
  const ep1 = (await web(`/projects/${fullRemix.data.projectId}/content/storyboard?episode=1`)).data;
  assert.equal(ep1.accepted?.value?.shots?.length, 2);
  const blocking1 = (await web(`/projects/${fullRemix.data.projectId}/content/blocking?episode=1`)).data;
  assert.equal(blocking1.accepted?.value?.length, 1);
  for (const kind of ['assets', 'episode', 'storyboard']) {
    const chk = await agent('inspect_stage', { projectId: fullRemix.data.projectId, kind, ...(kind === 'assets' ? {} : { episode: 1 }) });
    assert.equal(chk.checks.errors.length, 0, `${kind} inspect_stage errors: ${JSON.stringify(chk.checks.errors)}`);
  }

  // 3. 样板 Remix（style_only 模式：只套用画风与偏好，剧本留空）
  const styleRemix = await web('/projects/remix', {
    templateId: 'next-door',
    title: '只借画风',
    path: path.join(dir, '只借画风'),
    mode: 'style_only'
  });
  assert.equal(styleRemix.status, 200);
  const styleEp1 = (await web(`/projects/${styleRemix.data.projectId}/content/episode?episode=1`)).data;
  assert.equal(styleEp1.accepted, null);
  const stylePrefs = (await web(`/projects/${styleRemix.data.projectId}/preferences`)).data;
  assert.ok(stylePrefs.items.some(p => p.scope === 'project' && p.rule.includes('固定中近景')));
});

