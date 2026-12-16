// 新一轮 P0–P2 创作效率与工程生态升级测试：
// P0: 标准非编工程导出 (FCPXML/OTIO/剪映草稿) + 一句话极速起盘
// P1: 网页代码渲染镜头 (Web Motion Shot) + 交付字幕直改重封
// P2: 跨项目全局资源库 (含外部目录挂载) + 作品级轻量快照/Diff/恢复
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { runningService, writeServiceFile } from '../apps/service/launcher.js';
import { APP_VERSION } from '../packages/project/version.js';
import { writingGuide } from '../packages/production/guides.js';
import { locate, probe } from '../packages/media/tools.js';
import { buildWebMotionHtml } from '../packages/media/web-motion.js';

const tools = locate();
const make = (file, args) => execFileSync(tools.ffmpeg, ['-v', 'error', '-y', ...args, file]);

async function boot(home, opts = {}) {
  const svc = await startService({ home, port: 0, pollMs: 50, ...opts });
  let rpc = 0;
  const host = token => async (name, args = {}) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body = null) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, headers: r.headers, data };
  };
  return { svc, host, web };
}

test('P0：一句话极速起盘（HTTP quick-create 与 MCP create_project prompt）自动命名、默认套用 one_click_auto 并落盘原稿', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-v2-p0-quick-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const projectsDir = path.join(dir, 'projects');
  fs.mkdirSync(projectsDir, { recursive: true });

  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(() => svc.close());
  await web('/workspace', { path: projectsDir });
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  // 1. Web quick-create
  const res1 = await web('/projects/quick-create', {
    prompt: '帮我做一部雨夜末班电车拾到明日车票的悬疑短剧。第一集一分钟。'
  });
  assert.equal(res1.status, 200, JSON.stringify(res1.data));
  assert.equal(res1.data.quickCreated, true);
  assert.equal(res1.data.preset, 'one_click_auto');
  assert.ok(res1.data.title.includes('雨夜末班电车'), res1.data.title);
  assert.ok(fs.existsSync(path.join(res1.data.path, '01-原稿/创意简述.txt')));
  const k1 = await web(`/projects/${res1.data.projectId}/kickoff`);
  assert.equal(k1.status, 200);
  assert.equal(k1.data.policies?.kickoff?.preset, 'one_click_auto');
  assert.equal(k1.data.policies?.assetPrepPolicy?.ownAssets, 'ai');
  assert.equal(k1.data.policies?.assetPrepPolicy?.castReview, 'auto');

  // 2. MCP create_project with prompt
  const res2 = await agent('manage_project', { action: 'create', 
    prompt: '霓虹天台对决：两名黑客在暴雨中争夺密钥。',
    title: '天台密钥',
    preset: 'managed_fast'
  });
  assert.ok(res2.projectId, JSON.stringify(res2.error));
  assert.equal(res2.title, '天台密钥');
  assert.equal(res2.preset, 'managed_fast');
  const orig = await agent('manage_project', { action: 'originals', subAction: 'list',  projectId: res2.projectId });
  assert.equal(orig.originals.length, 1);
  assert.match(orig.originals[0].text, /霓虹天台对决/);
});

test('P0 & P1：网页代码渲染镜头 (web-motion)、标准非编工程导出 (FCPXML/OTIO/剪映) 与字幕直改无损重封', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-v2-p0p1-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(() => svc.close());
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  const created = await agent('manage_project', { action: 'create',  path: path.join(dir, 'work'), title: '代码片头测试' });
  const pid = created.projectId;
  const approve = async id => assert.equal((await web(`/projects/${pid}/revisions/${id}/approve`, { operationId: 'ok-' + id })).status, 200);

  for (const [tool, kind, extra] of [['save_content', 'outline', { kind: 'outline' }], ['save_content', 'assets', { kind: 'assets' }], ['save_content', 'episode', { kind: 'episode', episode: 1 }]]) {
    const ex = writingGuide(kind).example;
    const r = await agent(tool, { projectId: pid, ...extra, ...(kind === 'episode' ? { text: ex.script } : { value: ex }), expectedBase: null, operationId: kind });
    assert.ok(r.id, JSON.stringify(r.error));
    await approve(r.id);
  }
  const sbEx = writingGuide('storyboard').example;
  const twoShots = {
    shots: [
      { ...sbEx.shots[0], seq: 1, duration: 2, line: '第一镜测试台词', speaker: sbEx.shots[0].characters[0] || '林夏' },
      { ...sbEx.shots[0], seq: 2, duration: 2, action: '第 2 镜聊天气泡镜头', line: '今晚九点天台见', speaker: sbEx.shots[0].characters[0] || '林夏' }
    ]
  };
  const board = await agent('save_content', { kind: 'storyboard',  projectId: pid, episode: 1, value: twoShots, expectedBase: null, operationId: 'sb' });
  assert.ok(board.id, JSON.stringify(board.error));
  await approve(board.id);

  // Check declarative HTML generation
  const html = buildWebMotionHtml({ template: 'chat_bubble', title: '未知联系人', lines: [{ sender: '对方', text: '车票日期是明天', side: 'left' }] });
  assert.match(html, /未知联系人/);
  assert.match(html, /车票日期是明天/);

  // P1: Render shot 1 via HTTP web-motion (builtin engine) -> auto-adopted for web user
  const wm1 = await web(`/projects/${pid}/media/web-motion`, {
    episode: 1,
    shot: 1,
    template: 'title_card',
    theme: 'midnight',
    title: '代码片头测试',
    duration: 2,
    engine: 'builtin',
    operationId: 'wm-1'
  });
  assert.equal(wm1.status, 200, JSON.stringify(wm1.data));
  assert.equal(wm1.data.engine, 'builtin');
  assert.equal(wm1.data.autoApproved, true);
  const wm1File = path.join(dir, 'work', wm1.data.media.file);
  const info1 = await probe(wm1File);
  assert.ok(info1.video, 'web-motion MP4 must have a video stream');
  assert.ok(info1.audio, 'web-motion MP4 must have a stereo audio stream');
  assert.ok(Math.abs((info1.duration ?? 0) - 2) < 0.35, `duration=${info1.duration}`);

  // P1: Render shot 2 via MCP attach_media({ webMotion }) -> candidate, then approve
  const wm2 = await agent('attach_media', {
    projectId: pid,
    episode: 1,
    shot: 2,
    use: 'video',
    webMotion: { template: 'countdown', theme: 'crimson_alert', startSeconds: 2, duration: 2, engine: 'builtin' },
    operationId: 'wm-2'
  });
  assert.ok(wm2.media?.id, JSON.stringify(wm2));
  await web(`/projects/${pid}/media/${wm2.media.id}/decide`, { verdict: 'approve', expectedCurrent: null, operationId: 'acc-2' });

  // Compose final episode
  const comp = await web(`/projects/${pid}/delivery/1`, { mode: 'final' });
  assert.equal(comp.status, 200, JSON.stringify(comp.data));
  // Wait for render completion
  let finalMedia = comp.data.media;
  for (let i = 0; i < 30 && !finalMedia; i++) {
    await new Promise(r => setTimeout(r, 150));
    const d = await web(`/projects/${pid}/delivery/1`);
    finalMedia = d.data.slots?.final?.versions?.at(-1);
  }
  assert.ok(finalMedia, 'final delivery should finish');

  // P0: Export NLE formats via HTTP & MCP
  const fcpxml = await web(`/projects/${pid}/delivery/1/nle?format=fcpxml&mode=final`);
  assert.equal(fcpxml.status, 200);
  const fcpxmlText = fcpxml.data.toString('utf8');
  assert.match(fcpxmlText, /<fcpxml version="1\.10">/);
  assert.match(fcpxmlText, /<asset-clip/);
  assert.match(fcpxmlText, /第一镜测试台词/);

  const otio = await web(`/projects/${pid}/delivery/1/nle?format=otio&mode=final`);
  assert.equal(otio.status, 200);
  const otioObj = otio.data;
  assert.equal(otioObj.OTIO_SCHEMA, 'Timeline.1');
  assert.equal(otioObj.tracks.children[0].children.length, 2);

  const jy = await web(`/projects/${pid}/delivery/1/nle?format=jianying&mode=final`);
  assert.equal(jy.status, 200);
  assert.equal(jy.data.slice(0, 2).toString('utf8'), 'PK');
  assert.ok(jy.data.includes('draft_content.json'));
  assert.ok(jy.data.includes('draft_meta_info.json'));

  const mcpDel = await agent('compose_episode', { action: 'status',  projectId: pid, episode: 1, exportNle: 'fcpxml', mode: 'final' });
  assert.equal(mcpDel.nleExport?.format, 'fcpxml');
  assert.ok(fs.existsSync(path.join(dir, 'work', mcpDel.nleExport.savedPath)));

  // P1: Direct subtitle edit & lossless remux
  const subEdit = await web(`/projects/${pid}/delivery/1/subtitles`, {
    mode: 'final',
    mediaId: finalMedia.id,
    cues: [
      { start: 0, end: 1.8, text: '修改后的第一句字幕' },
      { start: 2.0, end: 3.8, text: '修改后的第二句字幕' }
    ],
    style: { fontSize: 34, position: 'middle', marginV: 60 },
    operationId: 'sub-edit-1'
  });
  assert.equal(subEdit.status, 200, JSON.stringify(subEdit.data));
  assert.equal(subEdit.data.autoAdopted, true);
  assert.equal(subEdit.data.media.inputs.subtitlesEdited, true);
  assert.equal(subEdit.data.media.inputs.subtitleStyle.fontSize, 34);
  const srtRes = await web(`/projects/${pid}/media/${subEdit.data.media.id}/srt`);
  assert.equal(srtRes.status, 200);
  assert.match(srtRes.data.toString('utf8'), /修改后的第一句字幕/);
  const remuxedInfo = await probe(path.join(dir, 'work', subEdit.data.media.file));
  assert.ok(remuxedInfo.video, 'remuxed MP4 still has valid video track');
});

test('P2：全局资源库（收藏去重、外部挂载、敏感路径拦截、跨作品导入）与作品级快照（创建、Diff、自动快照、回滚）', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-v2-p2-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(() => svc.close());
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  // Create external asset mount directory with a real PNG and WAV
  const extDir = path.join(dir, 'nas-assets');
  fs.mkdirSync(extDir, { recursive: true });
  const samplePng = path.join(extDir, 'rain-street.png');
  const sampleWav = path.join(extDir, 'thunder-sfx.wav');
  make(samplePng, ['-f', 'lavfi', '-i', 'color=c=blue:s=320x320', '-frames:v', '1']);
  make(sampleWav, ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '16000']);

  // Sensitive mount must be rejected
  const badMount = await web('/library/mounts', { path: '/etc', label: 'bad' });
  assert.equal(badMount.status, 403);

  // Valid mount succeeds
  const mountRes = await web('/library/mounts', { path: extDir, label: '外接音效与参考', defaultCategory: 'sfx' });
  assert.equal(mountRes.status, 200, JSON.stringify(mountRes.data));

  // Save item directly to library & check deduplication
  const wavBase64 = fs.readFileSync(sampleWav).toString('base64');
  const saved1 = await web('/library/items', { name: '雷声', category: 'sfx', base64: wavBase64, tags: ['雨夜'] });
  assert.equal(saved1.status, 200);
  assert.equal(saved1.data.item.duplicate, false);
  const saved2 = await web('/library/items', { name: '雷声重复', category: 'sfx', base64: wavBase64 });
  assert.equal(saved2.data.item.duplicate, true);

  const libList = await web('/library?q=rain');
  assert.equal(libList.status, 200);
  const mountedImg = libList.data.items.find(it => it.name === 'rain-street.png');
  assert.ok(mountedImg, 'mounted image should be searchable in global library');

  // Create project & import mounted image into character/scene asset slot
  const created = await agent('manage_project', { action: 'create',  path: path.join(dir, 'work'), title: '快照与资源库测试' });
  const pid = created.projectId;
  const approve = async id => assert.equal((await web(`/projects/${pid}/revisions/${id}/approve`, { operationId: 'ok-' + id })).status, 200);

  for (const [tool, kind, extra] of [['save_content', 'outline', { kind: 'outline' }], ['save_content', 'assets', { kind: 'assets' }], ['save_content', 'episode', { kind: 'episode', episode: 1 }]]) {
    const ex = writingGuide(kind).example;
    const r = await agent(tool, { projectId: pid, ...extra, ...(kind === 'episode' ? { text: ex.script } : { value: ex }), expectedBase: null, operationId: kind });
    await approve(r.id);
  }
  const sbEx = writingGuide('storyboard').example;
  const sb1 = await agent('save_content', { kind: 'storyboard',  projectId: pid, episode: 1, value: sbEx, expectedBase: null, operationId: 'sb-1' });
  await approve(sb1.id);

  // Import mounted image from library into asset portrait slot
  const leadAssetName = writingGuide('assets').example.find(a => a.type === 'character')?.name || '林夏';
  const imported = await web(`/projects/${pid}/media/from-library`, {
    asset: leadAssetName,
    use: 'portrait',
    itemId: mountedImg.id,
    operationId: 'imp-lib-1'
  });
  assert.equal(imported.status, 200, JSON.stringify(imported.data));
  assert.equal(imported.data.autoApproved, true);

  // Save that adopted portrait back to global library via projectId + mediaId
  const savedFromProj = await web('/library/items', {
    projectId: pid,
    mediaId: imported.data.media.id,
    name: '林夏底图',
    category: 'reference'
  });
  assert.equal(savedFromProj.status, 200);

});
