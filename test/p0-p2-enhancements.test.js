// P0–P2 用户体验升级测试：快速试拍、缺口聚合、音频连续性初检与 duck 混音、结果卡对比/偏好与远程工作台访问。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { analyzeAudioSeams } from '../apps/service/delivery.js';
import { judge } from '../packages/production/review-kit.js';
import { writingGuide } from '../packages/production/guides.js';
import { locate, measure } from '../packages/media/tools.js';

const tools = locate();
const make = (file, args) => execFileSync(tools.ffmpeg, ['-v', 'error', '-y', ...args, file]);
const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function rawHttp(urlStr, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  const u = new URL(urlStr);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: u.hostname, port: u.port, path: reqPath, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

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
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' },
      body: body && JSON.stringify(body)
    });
    return { status: r.status, data: await r.json() };
  };
  return { svc, host, web };
}

test('P0：默认模式聚合 missingAssets 阻塞，切换 quick_shoot 后自动文字锚定解锁试拍并保留 sheet 守门', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-p0-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(() => svc.close());
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  const created = await agent('manage_project', { action: 'create',  path: path.join(dir, 'work'), title: '河边试拍' });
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
      { ...sbEx.shots[0], seq: 1 },
      { ...sbEx.shots[0], seq: 2, action: '第 2 镜继续交锋' }
    ]
  };
  const board = await agent('save_content', { kind: 'storyboard',  projectId: pid, episode: 1, value: twoShots, expectedBase: null, operationId: 'sb' });
  assert.ok(board.id, JSON.stringify(board.error));
  await approve(board.id);

  // 1. Default block mode: get_plan returns missingAssets aggregation & prepare_generation blocks on missing portrait
  const planBlocked = await agent('get_plan', { projectId: pid });
  assert.ok(Array.isArray(planBlocked.missingAssets) && planBlocked.missingAssets.length >= 1, JSON.stringify(planBlocked));
  const leadName = sbEx.shots[0].characters[0];
  const leadAgg = planBlocked.missingAssets.find(a => a.name === leadName);
  assert.ok(leadAgg && leadAgg.shots.includes(1) && leadAgg.shots.includes(2));

  const blockedPrep = await agent('prepare_generation', { projectId: pid, episode: 1, shot: 1, use: 'video' });
  assert.equal(blockedPrep.error.code, 'NOT_FOUND');

  // confirm_plan card offers the three tiers (quick_shoot stays available as a legacy preset below)
  const confirmCard = await agent('complete_task', { projectId: pid, action: 'confirm_plan' });
  assert.ok(['全自动出片', '托管快速', '逐步把关'].every(name => confirmCard.choiceCard.options.some(o => o.label.includes(name))));

  // 2. Apply quick_shoot preset via web user
  const applied = await web(`/projects/${pid}/kickoff`, { preset: 'quick_shoot', grantEffectiveDefaults: true });
  assert.equal(applied.status, 200);
  assert.equal(applied.data.policies.assetPrepPolicy.missingRefMode, 'text_fallback');
  assert.equal(applied.data.policies.planDefaults.voiceMix, 'duck');

  // get_plan clears missing_reference blockers in text_fallback mode
  const planQuick = await agent('get_plan', { projectId: pid });
  assert.ok(!planQuick.blockers.some(b => b.reason === 'missing_reference'));

  // get_shot_media no longer blocks on preparation
  const shotMedia = await agent('get_media', { scope: 'shot',  projectId: pid, episode: 1, shot: 1 });
  assert.equal(shotMedia.preparation, null);
  assert.equal(shotMedia.quickShootFallback, true);

  // prepare_generation embeds text anchors instead of throwing NOT_FOUND
  const prep = await agent('prepare_generation', { projectId: pid, episode: 1, shot: 1, use: 'video' });
  assert.ok(!prep.error, JSON.stringify(prep.error));
  assert.equal(prep.request.quickShootFallback, true);
  assert.match(prep.request.prompt, /快速试拍文字锚定/);
  assert.ok(prep.request.prompt.includes(leadName));

  // sheet still strictly requires adopted portrait
  const sheetBlocked = await agent('prepare_generation', { projectId: pid, asset: leadName, use: 'sheet' });
  assert.equal(sheetBlocked.error.code, 'NOT_FOUND');
});

test('P0/P1：review-kit M22 静音断层预警、analyzeAudioSeams 与 FFmpeg duck 自动混音', async t => {
  // Unit checks for M22 and analyzeAudioSeams
  const report = {
    duration: 18,
    video: { width: 720, height: 1280, framesAnalyzed: 432, duration: 18, fps: 24, blackIntervals: [], freezeIntervals: [] },
    audio: { duration: 18, meanDb: -28, maxDb: -6, silences: [[0, 4], [6, 10.5], [14, 15.5]] }
  };
  const findings = judge(report, { kind: 'final', dialogue: true, aspect: '9:16' });
  assert.ok(findings.some(f => f.id === 'M22' && f.level === 'warn'));

  const seams = analyzeAudioSeams([
    { seq: 1, start: 0, end: 10, voice: { mediaId: 'v1' }, silent: false },
    { seq: 2, start: 10, end: 18, voice: null, silent: false }
  ], [[0, 3.5], [6, 9]], 'replace');
  assert.ok(seams.length >= 2);
  assert.equal(seams[0].at, 10);

  if (!tools.ffmpeg || !tools.ffprobe) return;

  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-p1-mix-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(() => svc.close());
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  const created = await agent('manage_project', { action: 'create',  path: path.join(dir, 'work'), title: '混音测试' });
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
      { ...sbEx.shots[0], seq: 1, characters: [], duration: 2 },
      { ...sbEx.shots[0], seq: 2, characters: [], duration: 2, action: '第 2 镜接续' }
    ]
  };
  const board = await agent('save_content', { kind: 'storyboard',  projectId: pid, episode: 1, value: twoShots, expectedBase: null, operationId: 'sb' });
  assert.ok(board.id, JSON.stringify(board.error));
  await approve(board.id);

  const vid1 = path.join(dir, 's1.mp4');
  const vid2 = path.join(dir, 's2.mp4');
  const voice1 = path.join(dir, 'v1.m4a');
  // Ambient background tone in both videos; short dialogue burst in voice1
  make(vid1, ['-f', 'lavfi', '-i', 'color=c=0x112233:s=360x640:r=24:d=2', '-f', 'lavfi', '-i', 'sine=f=220:r=44100:d=2', '-af', 'volume=-22dB', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', vid1]);
  make(vid2, ['-f', 'lavfi', '-i', 'color=c=0x223344:s=360x640:r=24:d=2', '-f', 'lavfi', '-i', 'sine=f=220:r=44100:d=2', '-af', 'volume=-22dB', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', vid2]);
  make(voice1, ['-f', 'lavfi', '-i', 'sine=f=660:r=44100:d=0.6', '-c:a', 'aac', voice1]);

  for (const [seq, file] of [[1, vid1], [2, vid2]]) {
    const m = await agent('attach_media', { projectId: pid, episode: 1, shot: seq, use: 'video', path: file, operationId: 'att-v-' + seq });
    assert.ok(m.media?.id, JSON.stringify(m));
    await web(`/projects/${pid}/media/${m.media.id}/decide`, { verdict: 'approve', expectedCurrent: null, operationId: 'dec-v-' + seq });
  }
  const vm = await agent('attach_media', { projectId: pid, episode: 1, shot: 1, use: 'voice', path: voice1, operationId: 'att-vo-1' });
  await web(`/projects/${pid}/media/${vm.media.id}/decide`, { verdict: 'approve', expectedCurrent: null, operationId: 'dec-vo-1' });

  // Compose with replace (warns about seam & leaves silences in shot 1)
  const rep = await agent('compose_episode', { projectId: pid, episode: 1, mode: 'final', voiceMix: 'replace', wait: 30 });
  assert.equal(rep.media.number, 1);
  assert.ok(rep.warnings.some(w => /音轨来源切换/.test(w)));
  const inspectRep = await agent('inspect_review_media', { projectId: pid, episode: 1, mode: 'final' });
  assert.ok(inspectRep.audioWarnings?.length >= 1);

  // Compose with duck (preserves ambient sound in shot 1 and yields a distinct version)
  const duck = await agent('compose_episode', { projectId: pid, episode: 1, mode: 'final', voiceMix: 'duck', wait: 30 });
  assert.equal(duck.media.number, 2);
  assert.equal(duck.media.inputs.voiceMix, 'duck');
  const duckMeasure = await measure(path.join(dir, 'work', duck.media.file));
  assert.equal(duckMeasure.audio.silences.length, 0, 'duck 混音应保留背景底噪，不应留静音断层');
});

test('P1：resultCard 返回同槽位 alternatives 与 audioWarnings，result.html 支持切换对比与顺手记偏好', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-p1-card-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { svc, host, web } = await boot(path.join(dir, 'home'));
  t.after(() => svc.close());
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  const created = await agent('manage_project', { action: 'create',  path: path.join(dir, 'work'), title: '卡片对比' });
  const pid = created.projectId;
  const exAssets = writingGuide('assets').example;
  const assets = await agent('save_content', { kind: 'assets',  projectId: pid, value: exAssets, expectedBase: null, operationId: 'op-a1' });
  assert.ok(assets.id, JSON.stringify(assets.error));
  await web(`/projects/${pid}/revisions/${assets.id}/approve`, { operationId: 'ok-a1' });

  const charName = exAssets.find(a => (a.type ?? 'character') === 'character').name;
  const img1 = path.join(dir, 'p1.png');
  const img2 = path.join(dir, 'p2.png');
  fs.writeFileSync(img1, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  fs.writeFileSync(img2, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));
  const m1 = await agent('attach_media', { projectId: pid, asset: charName, use: 'portrait', path: img1, operationId: 'att-p1' });
  const m2 = await agent('attach_media', { projectId: pid, asset: charName, use: 'portrait', path: img2, operationId: 'att-p2' });
  assert.ok(m1.media?.id && m2.media?.id, JSON.stringify({ m1, m2 }));
  assert.notEqual(m1.media.id, m2.media.id);

  const cardRes = await web(`/projects/${pid}/results/media/${m2.media.id}`);
  assert.equal(cardRes.status, 200);
  assert.ok(Array.isArray(cardRes.data.alternatives) && cardRes.data.alternatives.length === 2);
  assert.equal(cardRes.data.alternatives[0].versionId, m1.media.id);

  // Verify result.html renders alternatives switcher, audio warning, and rememberPref suffix
  const { runInNewContext } = await import('node:vm');
  const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  const source = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
  const nodes = new Map();
  const makeNode = (tag = 'div') => ({
    tagName: tag.toUpperCase(),
    dataset: {},
    attrs: {},
    children: [],
    value: '',
    textContent: '',
    hidden: false,
    checked: false,
    get childElementCount() { return this.children.length; },
    setAttribute(k, v) { this.attrs[k] = v; },
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = [...kids]; },
    focus() {}
  });
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, makeNode());
    return nodes.get(id);
  };
  const calls = [];
  let app;
  class App {
    constructor() { app = this; }
    async connect() {}
    getHostContext() { return {}; }
    async callServerTool(req) {
      calls.push(req);
      if (req.arguments.cardAction === 'preview') {
        return { content: [{ type: 'resource_link', _meta: { 'cindy/file': { url: 'blob:alt-preview' } } }], _meta: {} };
      }
      return { _meta: { card: { ...liveCard, state: 'rejected', reviewNote: req.arguments.note }, cardKey: 'ck2' } };
    }
    async sendMessage() { return {}; }
  }
  const doc = {
    getElementById: element,
    querySelectorAll: () => [],
    querySelector: sel => sel === '#reason textarea' ? element('reviewNote') : element('q'),
    createElement: tag => makeNode(tag),
    documentElement: { style: { setProperty() {} } }
  };
  await runInNewContext('(async () => {' + source + '})()', { App, clearTimeout, document: doc });

  const liveCard = {
    projectId: pid,
    projectTitle: '卡片对比',
    title: `${charName} · 定妆照`,
    type: 'media',
    use: 'portrait',
    versionId: m2.media.id,
    number: 2,
    state: 'candidate',
    audioWarnings: ['第 1 镜音轨存在静音断层'],
    alternatives: cardRes.data.alternatives,
    file: cardRes.data.file
  };
  app.ontoolresult({ structuredContent: { resultCard: liveCard }, _meta: { cardKey: 'ck1' } });
  assert.match(element('receipt').textContent, /音频提示：第 1 镜音轨存在静音断层/);
  assert.equal(element('altBar').hidden, false);
  const altBtn1 = element('altBar').children[1];
  await altBtn1.onclick();
  assert.equal(calls.find(c => c.arguments.cardAction === 'preview')?.arguments.versionId, m1.media.id);
  assert.equal(element('player').children[0].src, 'blob:alt-preview');

  element('reviewNote').value = '帽子换成黑色';
  element('rememberPref').checked = true;
  await element('reason').onsubmit({ preventDefault() {} });
  const rejCall = calls.find(c => c.arguments.cardAction === 'reject');
  assert.match(rejCall.arguments.note, /帽子换成黑色.*同时将此要求记为本作品创作偏好/);
});

test('P2：远程工作台安全访问（publicOrigin 签发 remoteUrl、Host 白名单与 CSRF 校检）及本机语音路由直选', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-p2-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const { svc, host } = await boot(home, { host: '127.0.0.1', publicOrigin: 'http://192.168.1.50:4870' });
  t.after(() => svc.close());
  const tok = svc.workspace.addHost('cindy');
  const agent = host(tok);

  // mintTicket returns remoteUrl when publicOrigin is set
  const ticket = svc.mintTicket();
  assert.ok(ticket.url.startsWith(svc.url));
  assert.ok(ticket.remoteUrl.startsWith('http://192.168.1.50:4870/?ticket='));

  // Disallowed Host header is rejected with 403
  const badHostRes = await rawHttp(svc.url, { path: '/api/health', headers: { host: 'evil.example.com' } });
  assert.equal(badHostRes.status, 403);

  // Configured publicOrigin Host is allowed and sets SameSite=Lax cookie on ticket exchange
  const ticketToken = new URL(ticket.url).searchParams.get('ticket');
  const authRes = await rawHttp(svc.url, { path: `/?ticket=${ticketToken}`, headers: { host: '192.168.1.50:4870' } });
  assert.equal(authRes.status, 303);
  const setCookie = authRes.headers['set-cookie'][0];
  assert.match(setCookie, /SameSite=Lax/);
  const cookie = setCookie.split(';')[0];

  // Cross-origin POST with disallowed Origin is rejected; publicOrigin is accepted
  const badPost = await rawHttp(svc.url, {
    method: 'POST',
    path: '/api/projects/create',
    headers: { host: '192.168.1.50:4870', origin: 'http://evil.example.com', cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'bad' })
  });
  assert.equal(badPost.status, 403);

  const okPost = await rawHttp(svc.url, {
    method: 'POST',
    path: '/api/projects/create',
    headers: { host: '192.168.1.50:4870', origin: 'http://192.168.1.50:4870', cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ path: path.join(dir, 'remote-proj'), title: '远程作品' })
  });
  assert.equal(okPost.status, 200);

  // getRouting exposes localEngines.voice when macOS say exists
  const routingRes = await agent('manage_project', { action: 'routing', });
  if (tools.say) {
    assert.ok(routingRes.localEngines.voice.some(e => e.engine === 'macos-say'));
  } else {
    assert.deepEqual(routingRes.localEngines.voice, []);
  }
});

test('LAN 模式：优先物理网卡 IPv4，动态同步端口并放行局域网 Host 与 Origin 校检', async t => {
  const { detectLanIps, startService } = await import('../apps/service/server.js');
  const ips = detectLanIps({
    utun4: [{ family: 'IPv4', internal: false, address: '100.64.0.9' }],
    bridge100: [{ family: 'IPv4', internal: false, address: '169.254.1.5' }],
    en0: [{ family: 'IPv4', internal: false, address: '192.168.1.54' }],
    lo0: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }]
  });
  assert.deepEqual(ips, ['192.168.1.54', '100.64.0.9']);

  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-lan-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const svc = await startService({
    home: path.join(dir, 'home'),
    port: 0,
    host: '127.0.0.1',
    lan: true,
    lanIpsProvider: () => ['192.168.1.54']
  });
  t.after(() => svc.close());
  const actualPort = new URL(svc.url).port;
  assert.equal(svc.lan, true);
  assert.equal(svc.remoteUrl, `http://192.168.1.54:${actualPort}`);

  const ticket = svc.mintTicket();
  assert.ok(ticket.url.startsWith(`${svc.url}/?ticket=`));
  assert.ok(ticket.remoteUrl.startsWith(`http://192.168.1.54:${actualPort}/?ticket=`));

  const badHost = await rawHttp(svc.url, { path: '/api/health', headers: { host: 'evil.example.com' } });
  assert.equal(badHost.status, 403);

  const lanHealth = await rawHttp(svc.url, { path: '/api/health', headers: { host: `192.168.1.54:${actualPort}` } });
  assert.equal(lanHealth.status, 200);

  const token = new URL(ticket.remoteUrl).searchParams.get('ticket');
  const authRes = await rawHttp(svc.url, { path: `/?ticket=${token}`, headers: { host: `192.168.1.54:${actualPort}` } });
  assert.equal(authRes.status, 303);
  const setCookie = authRes.headers['set-cookie'][0];
  assert.match(setCookie, /SameSite=Lax/);
  const cookie = setCookie.split(';')[0];

  const badOrigin = await rawHttp(svc.url, {
    method: 'POST',
    path: '/api/projects/create',
    headers: { host: `192.168.1.54:${actualPort}`, origin: 'http://evil.example.com', cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'bad' })
  });
  assert.equal(badOrigin.status, 403);

  const okOrigin = await rawHttp(svc.url, {
    method: 'POST',
    path: '/api/projects/create',
    headers: { host: `192.168.1.54:${actualPort}`, origin: `http://192.168.1.54:${actualPort}`, cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ path: path.join(dir, 'lan-proj'), title: '局域网作品' })
  });
  assert.equal(okOrigin.status, 200);
});
