// 后制作精修（BGM 混音+闪避/硬字幕烧录/aspectFit/EBU R128 响度）、制作排期成本预估、
// 跨剧集资产继承、访客只读评审票据、跨平台本地配音引擎、自定义 HTTP 生图路由与卡片局部修改测试
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';
import { locate, probe, synthesizeLocalVoice } from '../packages/media/tools.js';
import { parseSrtCues } from '../packages/media/compose.js';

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
  const web = async (route, body = null, customCookie = cookie) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie: customCookie, origin: svc.url, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, headers: r.headers, data };
  };
  return { svc, host, web };
}

test('P0：成片后制作精修（BGM 混音与闪避 + burn_in 硬字幕 + aspectFit=crop + loudnorm）', async t => {
  const cues = parseSrtCues('1\n00:00:00,200 --> 00:00:01,200\n雨夜末班电车\n');
  assert.equal(cues.length, 1);
  assert.equal(cues[0].text, '雨夜末班电车');
  assert.ok(Math.abs(cues[0].start - 0.2) < 0.01);

  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-p0-postprod-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(() => svc.close());
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  const created = await agent('manage_project', { action: 'create',  path: path.join(dir, 'drama'), title: '电车精修' });
  const pid = created.projectId;
  const approve = async id => assert.equal((await web(`/projects/${pid}/revisions/${id}/approve`, { operationId: 'ok-' + id })).status, 200);

  // 上传一条测试 BGM 到全局素材库
  const bgmFile = path.join(dir, 'bgm.mp3');
  make(bgmFile, ['-f', 'lavfi', '-i', 'sine=frequency=220:duration=4', '-c:a', 'libmp3lame', '-b:a', '96k']);
  const libRes = await web('/library/items', {
    category: 'bgm',
    name: '夜雨钢琴BGM',
    base64: fs.readFileSync(bgmFile).toString('base64'),
    ext: 'mp3'
  });
  assert.equal(libRes.status, 200, JSON.stringify(libRes.data));
  const bgmLibId = libRes.data.item.id;

  const assetsEx = writingGuide('assets').example;
  const epEx = writingGuide('episode').example;
  const sbEx = writingGuide('storyboard').example;
  const rOut = await agent('save_content', { projectId: pid, kind: 'outline', value: writingGuide('outline').example, expectedBase: null, operationId: 'out-1' });
  assert.ok(rOut.id, JSON.stringify(rOut.error));
  await approve(rOut.id);
  const rAst = await agent('save_content', { projectId: pid, kind: 'assets', value: assetsEx, expectedBase: null, operationId: 'ast-1' });
  assert.ok(rAst.id, JSON.stringify(rAst.error));
  await approve(rAst.id);
  const rEp = await agent('save_content', { projectId: pid, kind: 'episode', episode: 1, text: epEx.script, expectedBase: null, operationId: 'ep-1' });
  assert.ok(rEp.id, JSON.stringify(rEp.error));
  await approve(rEp.id);
  const rSb = await agent('save_content', {
    projectId: pid, kind: 'storyboard', episode: 1, expectedBase: null, operationId: 'sb-1',
    value: { shots: [{ ...sbEx.shots[0], seq: 1, duration: 2, line: '末班电车就要来了。', speaker: sbEx.shots[0].characters?.[0] || '林雾' }] }
  });
  assert.ok(rSb.id, JSON.stringify(rSb.error));
  await approve(rSb.id);

  // 使用 480x480 正方形片段测试 aspectFit=crop 在 16:9 横屏成片下的裁剪填充，以及纯对白音轨+BGM混音
  const shotVid = path.join(dir, 'shot1.mp4');
  const shotVoice = path.join(dir, 'voice1.mp3');
  make(shotVid, ['-f', 'lavfi', '-i', 'color=c=0x102030:s=480x480:d=2', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);
  make(shotVoice, ['-f', 'lavfi', '-i', 'sine=frequency=520:duration=1.4', '-c:a', 'libmp3lame', '-b:a', '96k']);

  const vm = await agent('attach_media', { projectId: pid, episode: 1, shot: 1, use: 'video', path: shotVid, operationId: 'att-v1' });
  assert.ok(vm.media?.id, JSON.stringify(vm));
  const am = await agent('attach_media', { projectId: pid, episode: 1, shot: 1, use: 'voice', path: shotVoice, operationId: 'att-a1' });
  assert.ok(am.media?.id, JSON.stringify(am));
  await web(`/projects/${pid}/media/${vm.media.id}/decide`, { verdict: 'approve', expectedCurrent: null, operationId: 'dec-v1' });
  await web(`/projects/${pid}/media/${am.media.id}/decide`, { verdict: 'approve', expectedCurrent: null, operationId: 'dec-a1' });

  let composed = await agent('compose_episode', {
    projectId: pid,
    episode: 1,
    mode: 'preview',
    bgm: bgmLibId,
    bgmVolume: 0.25,
    subtitleMode: 'burn_in',
    burnSubtitles: true,
    aspectFit: 'crop',
    loudnorm: true
  });
  for (let i = 0; i < 120 && !composed.media?.id; i++) {
    await new Promise(r => setTimeout(r, 150));
    const deliv = await agent('compose_episode', { action: 'status',  projectId: pid, episode: 1 });
    const rnd = deliv.renders?.find(r => r.id === composed.render?.id) || deliv.renders?.[0];
    if (rnd?.state === 'failed') throw new Error('compose failed: ' + JSON.stringify(rnd));
    if (rnd?.media) { composed = { ...deliv, media: rnd.media, render: rnd }; break; }
  }
  assert.ok(composed.media?.id, JSON.stringify(composed));

  const outFile = path.join(created.path, composed.media.file);
  assert.ok(fs.existsSync(outFile));
  const p = await probe(outFile);
  assert.equal(p.video.width, 360);
  assert.equal(p.video.height, 640);
  assert.ok(p.audio);
  const delivCheck = await agent('compose_episode', { action: 'status',  projectId: pid, episode: 1 });
  assert.equal(delivCheck.renders?.some(r => r.state === 'done' && r.media?.id === composed.media.id), true);
});

test('P1：production_plan 成本与耗时预估、inherit_assets 跨剧集继承与 scope=review_only 访客只读评审', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-p1-collab-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(() => svc.close());
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  // 1. 源作品准备：设定库 + 角色定妆照 + 声音样本
  const s1 = await agent('manage_project', { action: 'create',  path: path.join(dir, 'season1'), title: '第一季' });
  const pid1 = s1.projectId;
  const exAssets = writingGuide('assets').example;
  const ch = exAssets.find(a => (a.type ?? 'character') === 'character');
  const sc = exAssets.find(a => a.type === 'scene');
  const st = exAssets.find(a => a.type === 'style');
  const aRev = await agent('save_content', { projectId: pid1, kind: 'assets', value: exAssets, expectedBase: null, operationId: 's1-a' });
  assert.ok(aRev.id, JSON.stringify(aRev.error));
  await web(`/projects/${pid1}/revisions/${aRev.id}/approve`, { operationId: 'ok-s1-a' });

  const portrait = path.join(dir, 'portrait.png');
  fs.writeFileSync(portrait, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  const voiceSample = path.join(dir, 'sample.mp3');
  make(voiceSample, ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.6', '-c:a', 'libmp3lame']);

  const mp = await agent('attach_media', { projectId: pid1, asset: ch.name, use: 'portrait', path: portrait, operationId: 'att-port' });
  const mv = await agent('attach_media', { projectId: pid1, asset: ch.name, use: 'voice_sample', path: voiceSample, operationId: 'att-vs' });
  await web(`/projects/${pid1}/media/${mp.media.id}/decide`, { verdict: 'approve', expectedCurrent: null, operationId: 'dec-port' });
  await web(`/projects/${pid1}/media/${mv.media.id}/decide`, { verdict: 'approve', expectedCurrent: null, operationId: 'dec-vs' });

  // 2. 第二季创建（先有基础角色/场景/画风，再按 assetNames 精确继承第一季主角与定妆照/音色）
  const s2 = await agent('manage_project', { action: 'create',  path: path.join(dir, 'season2'), title: '第二季' });
  const pid2 = s2.projectId;
  const s2BaseAssets = await agent('save_content', {
    projectId: pid2, kind: 'assets',
    value: [{ ...ch, name: '新配角' }, sc, st],
    expectedBase: null, operationId: 's2-base-a'
  });
  assert.ok(s2BaseAssets.id, JSON.stringify(s2BaseAssets.error));
  await web(`/projects/${pid2}/revisions/${s2BaseAssets.id}/approve`, { operationId: 'ok-s2-base-a' });

  const inherited = await agent('manage_project', {
    projectId: pid2,
    action: 'inherit_assets',
    sourceProjectId: pid1,
    assetNames: [ch.name],
    includeMedia: true,
    userConfirmation: '继承第一季主角定妆照与音色到第二季',
    operationId: 'inh-1'
  });
  assert.ok(inherited.revisionId, JSON.stringify(inherited));
  assert.deepEqual(inherited.inheritedAssets, [ch.name]);
  assert.ok(inherited.inheritedMedia.some(x => x.asset === ch.name && x.use === 'portrait'));
  assert.ok(inherited.inheritedMedia.some(x => x.asset === ch.name && x.use === 'voice_sample'));

  const s2Assets = await agent('get_content', { projectId: pid2, kind: 'assets' });
  assert.ok(s2Assets.accepted.value.some(a => a.name === ch.name));
  const s2Media = await agent('get_media', { projectId: pid2, scope: 'asset', asset: ch.name });
  const s2Ch = s2Media.assets.find(a => a.name === ch.name);
  assert.ok(s2Ch?.uses?.portrait?.accepted, JSON.stringify(s2Media));
  assert.ok(s2Ch?.uses?.voice_sample?.accepted, JSON.stringify(s2Media));

  // 3. production_plan 成本与耗时预估
  const s2Out = await agent('save_content', { projectId: pid2, kind: 'outline', value: writingGuide('outline').example, expectedBase: null, operationId: 's2-out' });
  await web(`/projects/${pid2}/revisions/${s2Out.id}/approve`, { operationId: 'ok-s2-out' });
  const s2Ep = await agent('save_content', { projectId: pid2, kind: 'episode', episode: 1, text: writingGuide('episode').example.script, expectedBase: null, operationId: 's2-ep' });
  await web(`/projects/${pid2}/revisions/${s2Ep.id}/approve`, { operationId: 'ok-s2-ep' });
  const sbEx = writingGuide('storyboard').example;
  const sb2 = await agent('save_content', {
    projectId: pid2, kind: 'storyboard', episode: 1, expectedBase: null, operationId: 's2-sb',
    value: {
      shots: [
        { ...sbEx.shots[0], seq: 1, duration: 2, line: '谁在那里？', speaker: sbEx.shots[0].characters?.[0] || ch.name },
        { ...sbEx.shots[0], seq: 2, duration: 2, line: '是我。', speaker: sbEx.shots[0].characters?.[0] || ch.name }
      ]
    }
  });
  assert.ok(sb2.id, JSON.stringify(sb2.error));
  await web(`/projects/${pid2}/revisions/${sb2.id}/approve`, { operationId: 'ok-s2-sb' });
  const proposed = await agent('production_plan', {
    projectId: pid2,
    action: 'propose',
    template: 'delivery',
    episode: 1,
    operationId: 'plan-est'
  });
  assert.ok(proposed.estimate, JSON.stringify(proposed));
  assert.ok(proposed.estimate.minCalls >= 1);
  assert.ok(proposed.estimate.maxCalls >= proposed.estimate.minCalls);
  assert.match(proposed.estimate.note, /预计/);

  // 4. scope='review_only' 访客只读评审票据
  const wbGuest = await agent('open_workbench', { projectId: pid1, scope: 'review_only' });
  assert.equal(wbGuest.scope, 'review_only');
  assert.ok(wbGuest.url.includes('t='));

  const guestRes = await fetch(wbGuest.url, { redirect: 'manual' });
  const guestCookie = guestRes.headers.get('set-cookie').split(';')[0];
  const who = await web('/whoami', null, guestCookie);
  assert.equal(who.status, 200);
  assert.equal(who.data.reviewOnly, true);

  // 允许只读 GET 与添加批注、UI ack
  const projGet = await web(`/projects/${pid1}`, null, guestCookie);
  assert.equal(projGet.status, 200);
  const notePost = await web(`/projects/${pid1}/media/${mp.media.id}/notes`, { text: '光线可以再暖一点' }, guestCookie);
  assert.equal(notePost.status, 200);
  const ackPost = await web('/ui/ack', { cardKey: 'ck-guest', verdict: 'ok' }, guestCookie);
  assert.equal(ackPost.status, 200);

  // 禁止拍板采纳、改路由、修改政策等写操作
  const blockedDecide = await web(`/projects/${pid1}/media/${mp.media.id}/decide`, { verdict: 'approve', expectedCurrent: null, operationId: 'guest-try' }, guestCookie);
  assert.equal(blockedDecide.status, 403);
  assert.equal(blockedDecide.data.error?.code, 'FORBIDDEN');
  const blockedRoute = await web('/routing', { scope: 'workspace', capability: 'image', value: { method: 'manual' } }, guestCookie);
  assert.equal(blockedRoute.status, 403);
});

test('P2：跨平台本地配音引擎、http-endpoint 自定义生图路由与 result.html 局部微调助手', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-p2-ext-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 1. 测试 OPENBACKLOT_EDGE_TTS 注入后的工具发现、本地合成与 routing.localEngines
  const fakeEdge = path.join(dir, 'fake-edge-tts.sh');
  fs.writeFileSync(fakeEdge, `#!/bin/sh
OUT=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --write-media) OUT="$2"; shift 2 ;;
    *) shift ;;
  esac
done
"${tools.ffmpeg}" -v error -y -f lavfi -i sine=frequency=660:duration=0.5 -c:a libmp3lame "$OUT"
`, { mode: 0o755 });

  const oldEnv = process.env.OPENBACKLOT_EDGE_TTS;
  process.env.OPENBACKLOT_EDGE_TTS = fakeEdge;
  t.after(() => { if (oldEnv === undefined) delete process.env.OPENBACKLOT_EDGE_TTS; else process.env.OPENBACKLOT_EDGE_TTS = oldEnv; });

  const loc = locate();
  assert.equal(loc.edgeTts, fakeEdge);
  const edgeOut = path.join(dir, 'edge-voice.mp3');
  const synth = await synthesizeLocalVoice({ engine: 'edge-tts', text: '测试边缘语音', voice: 'zh-CN-XiaoxiaoNeural', output: edgeOut });
  assert.equal(synth.engine, 'edge-tts');
  assert.ok(fs.existsSync(edgeOut));

  // 2. 启动服务验证 routing.localEngines 与 http-endpoint 路由（外网需授权、本机回环免授权）
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(() => svc.close());
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  const rInfo = await agent('manage_project', { action: 'routing', });
  assert.ok(rInfo.localEngines.voice.some(v => v.engine === 'edge-tts'), JSON.stringify(rInfo.localEngines));

  const created = await agent('manage_project', { action: 'create',  path: path.join(dir, 'work'), title: '自定义HTTP路由' });
  const pid = created.projectId;
  const exAssets = writingGuide('assets').example;
  const aRev = await agent('save_content', { projectId: pid, kind: 'assets', value: exAssets, expectedBase: null, operationId: 'a1' });
  await web(`/projects/${pid}/revisions/${aRev.id}/approve`, { operationId: 'ok-a1' });
  const chName = exAssets.find(a => (a.type ?? 'character') === 'character').name;

  // 配置外部 http-endpoint：未授权时 prepare_generation 应拦截返回 PRIVACY_BLOCKED
  const setCloud = await web('/routing', {
    scope: 'project',
    projectId: pid,
    capability: 'image',
    value: { method: 'http-endpoint', url: 'https://api.example.com/v1/images', model: 'flux-dev', preset: 'openai-compat' }
  });
  assert.equal(setCloud.status, 200, JSON.stringify(setCloud.data));
  assert.equal(setCloud.data.effective.image.ok, false);
  assert.equal(setCloud.data.effective.image.code, 'PRIVACY_BLOCKED');

  const blockedPrep = await agent('prepare_generation', { projectId: pid, asset: chName, use: 'portrait' });
  assert.equal(blockedPrep.route?.code, 'PRIVACY_BLOCKED', JSON.stringify(blockedPrep));

  // 授予外发许可后恢复 ok
  await agent('manage_project', {
    projectId: pid,
    action: 'grant_routing',
    grants: [{ capability: 'image', provider: 'http:api.example.com', allowed: true }],
    userConfirmation: '允许发往自定义图片接口',
    operationId: 'grant-http'
  });
  const okPrep = await agent('prepare_generation', { projectId: pid, asset: chName, use: 'portrait' });
  assert.equal(okPrep.route?.ok, true, JSON.stringify(okPrep));

  // 配置本机回环 ComfyUI http-endpoint：识别为 local，无需授权
  const setLocal = await web('/routing', {
    scope: 'project',
    projectId: pid,
    capability: 'image',
    value: { method: 'http-endpoint', url: 'http://127.0.0.1:8188/prompt', model: 'comfy-sdxl', preset: 'comfyui' }
  });
  assert.equal(setLocal.status, 200);
  assert.equal(setLocal.data.effective.image.ok, true);
  assert.equal(setLocal.data.effective.image.route.location, 'local');
  assert.equal(setLocal.data.effective.image.needsGrant, false);

  // 3. result.html 局部微调助手（#patchAssist / #patchApply）在 fake DOM 下行为验证
  const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  const source = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
  const nodes = new Map();
  const makeNode = (tag = 'div') => ({
    tagName: tag.toUpperCase(),
    dataset: {},
    attrs: {},
    children: [],
    listeners: {},
    value: '',
    textContent: '',
    hidden: false,
    disabled: false,
    get childElementCount() { return this.children.length; },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = [...kids]; },
    focus() {}
  });
  const el = id => {
    if (!nodes.has(id)) nodes.set(id, makeNode());
    return nodes.get(id);
  };
  let app;
  class App {
    constructor() { app = this; }
    async connect() {}
    getHostContext() { return {}; }
    async callServerTool() { return {}; }
    async sendMessage() { return {}; }
  }
  const doc = {
    getElementById: el,
    body: makeNode('body'),
    createElement: tag => makeNode(tag),
    querySelectorAll: () => [],
    querySelector: sel => String(sel).includes('textarea') ? el('note') : el('q'),
    documentElement: { style: { setProperty() {} } },
    addEventListener: () => {}
  };
  await runInNewContext('(async () => {' + source + '})()', {
    App, document: doc,
    window: { addEventListener: () => {}, location: { search: '' }, navigator: { language: 'zh-CN' } },
    navigator: { language: 'zh-CN' },
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: async () => ({ ok: false }),
    URL, URLSearchParams, console, setTimeout, clearTimeout, Date
  });
  app.ontoolresult({
    _meta: {
      cardKey: 'ck-content-1',
      card: {
        projectId: pid,
        projectTitle: '测试微调',
        type: 'content',
        kind: 'storyboard',
        episode: 1,
        versionId: 'rev-1',
        title: '第1集分镜',
        state: 'candidate',
        expectedCurrent: null,
        items: null,
        text: '1. 远景雨夜\n2. 特写眼神'
      }
    }
  });
  assert.equal(el('patchAssist').hidden, false);
  el('patchTarget').value = '第2镜';
  el('patchText').value = '改成仅两字冷淡回应';
  el('patchApply').onclick();
  assert.equal(el('note').value, '【局部修改 · 第2镜】改成仅两字冷淡回应');
});
