import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openProject, episodeSlot } from '../packages/project/index.js';
import { listPublishPlatforms } from '../packages/production/publish-platforms.js';
import { run } from '../packages/media/tools.js';
import { startService } from '../apps/service/server.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = path.join(REPO_ROOT, 'extensions/publish-companion');

async function makeTinyVideo(file) {
  await run('ffmpeg', [
    '-hide_banner', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x1e293b:s=360x640:r=24:d=1.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=1.5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k', '-shortest',
    file
  ], { step: 'test_companion_video', timeoutMs: 30_000 });
}

test('OB Publish Companion MV3 扩展清单、文件完整性、权限最小化与打包脚本校验', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, String(pkg.version).replace(/-.*$/, ''));
  assert.deepEqual(manifest.permissions.sort(), ['scripting', 'storage', 'tabs']);
  assert.ok(!manifest.permissions.includes('cookies'), '扩展不应请求 cookies 权限');
  assert.ok(!manifest.host_permissions.includes('<all_urls>'), '扩展不应请求 <all_urls>');
  assert.ok(manifest.host_permissions.includes('http://127.0.0.1/*'));
  assert.ok(manifest.host_permissions.includes('http://localhost/*'));

  // Chrome MV3 match patterns forbid wildcard port `:*`.
  for (const cs of manifest.content_scripts || []) {
    for (const pat of cs.matches || []) {
      assert.doesNotMatch(pat, /:\*/, `无效的 MV3 match pattern：${pat}`);
    }
  }

  for (const rel of [
    'background.js', 'bridge-relay.js', 'platform-adapters.js', 'content-fill.js',
    'popup.html', 'popup.css', 'popup.js', 'README.md',
    'icons/icon-16.png', 'icons/icon-48.png', 'icons/icon-128.png'
  ]) {
    assert.ok(fs.existsSync(path.join(EXT_DIR, rel)), `缺少扩展文件：${rel}`);
  }

  // Verify JS files parse cleanly as valid JavaScript (syntax check).
  for (const jsFile of ['background.js', 'bridge-relay.js', 'platform-adapters.js', 'content-fill.js', 'popup.js']) {
    execFileSync(process.execPath, ['--check', path.join(EXT_DIR, jsFile)], { stdio: 'pipe' });
  }

  // Verify build:extension produces a clean zip archive.
  const out = execFileSync(process.execPath, [path.join(REPO_ROOT, 'distribution/build-browser-extension.mjs')], {
    cwd: REPO_ROOT,
    encoding: 'utf8'
  });
  assert.match(out, /openbacklot-publish-companion-/);
  const archivePath = path.join(REPO_ROOT, 'dist', `openbacklot-publish-companion-${pkg.version}.zip`);
  assert.ok(fs.existsSync(archivePath), '应生成扩展 zip 包');
});

test('platform-adapters 覆盖全部 10 个平台、正确填表并硬拦截最终发布按钮', () => {
  const code = fs.readFileSync(path.join(EXT_DIR, 'platform-adapters.js'), 'utf8');
  class FakeEvent { constructor(type, opts = {}) { this.type = type; Object.assign(this, opts); } }
  const sandbox = {
    Event: FakeEvent,
    KeyboardEvent: FakeEvent,
    DragEvent: FakeEvent,
    HTMLInputElement: { prototype: { value: '' } },
    HTMLTextAreaElement: { prototype: { value: '' } },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    document: { querySelectorAll: () => [] },
    window: {}
  };
  vm.runInNewContext(code, sandbox);
  const A = sandbox.__OB_PUBLISH_ADAPTERS__;
  assert.ok(A);

  for (const p of listPublishPlatforms()) {
    const adapter = A.getAdapter(p.id);
    assert.equal(adapter.id, p.id, `缺少平台适配器：${p.id}`);
    assert.ok(adapter.neverClick, `${p.id} 缺少 neverClick 保护`);
  }

  // Final publish buttons must ALWAYS be flagged as forbidden.
  for (const text of ['发布', '立即发布', '发表', '立即投稿', 'Post', 'Publish', 'Share']) {
    assert.equal(A.isForbiddenPublishButton({ textContent: text }), true, `应拦截最终发布按钮：${text}`);
  }
  for (const safeText of ['存草稿', '上传视频', '内容由 AI 生成', '选择封面']) {
    assert.equal(A.isForbiddenPublishButton({ textContent: safeText }), false, `不应误拦截普通按钮：${safeText}`);
  }

  // Verify login wall detector.
  assert.equal(A.detectLoginWall('https://creator.douyin.com/login', { body: { innerText: '' }, querySelectorAll: () => [] }), true);
  assert.equal(A.detectLoginWall('https://creator.douyin.com/creator-micro/content/upload', { body: { innerText: '上传视频' }, querySelectorAll: () => [] }), false);

  // Verify form filling on a mock Bilibili DOM (title + body + separate tag Enter + AI checkbox).
  const events = [];
  const makeEl = (tag, attrs = {}) => ({
    tagName: tag,
    type: attrs.type || '',
    value: '',
    textContent: attrs.textContent || '',
    checked: false,
    disabled: false,
    getBoundingClientRect: () => ({ width: 200, height: 32 }),
    getAttribute: k => attrs[k] ?? null,
    focus() {},
    click() { if (this.type === 'checkbox') this.checked = !this.checked; events.push(['click', this.textContent || this.type]); },
    querySelector(sel) { return sel === 'input[type="checkbox"]' ? attrs._checkbox || null : null; },
    dispatchEvent(ev) { events.push([ev.type, ev.key || this.value]); }
  });
  const titleInput = makeEl('INPUT', { placeholder: '请输入稿件标题' });
  const bodyArea = makeEl('TEXTAREA', { placeholder: '填写简介' });
  const tagInput = makeEl('INPUT', { placeholder: '按回车键Enter创建标签' });
  const aiBox = makeEl('INPUT', { type: 'checkbox' });
  const aiLabel = makeEl('LABEL', { textContent: 'AI 生成声明', _checkbox: aiBox });
  const publishBtn = makeEl('BUTTON', { textContent: '立即投稿' });

  const mockRoot = {
    querySelectorAll(sel) {
      if (sel.includes('标题')) return [titleInput];
      if (sel.includes('简介')) return [bodyArea];
      if (sel.includes('标签')) return [tagInput];
      if (sel.includes('label')) return [aiLabel, publishBtn];
      return [];
    }
  };

  const result = A.fillFormFields(A.getAdapter('bilibili'), {
    title: '末班车第1集',
    body: '雨夜拾票悬疑短片',
    tags: ['AI短剧', '悬疑'],
    aiDisclosure: true
  }, mockRoot);

  assert.equal(titleInput.value, '末班车第1集');
  assert.equal(bodyArea.value, '雨夜拾票悬疑短片');
  assert.equal(aiBox.checked, true);
  assert.deepEqual([...result.filled].sort(), ['AI声明', '标题', '标签', '正文'].sort());
  assert.ok(!events.some(e => e[0] === 'click' && e[1] === '立即投稿'), '绝不可点击最终发布按钮');
  assert.ok(events.filter(e => e[0] === 'keydown' && e[1] === 'Enter').length === 2, '应为 2 个标签触发 Enter');

  // Verify YouTube Studio dashboard opens upload modal instead of false-dropping on #content,
  // expands Show More, and fills title/description/tags/altered-content radio.
  const ytAdapter = A.getAdapter('youtube');
  assert.deepEqual([...ytAdapter.dropZoneSelectors], [], 'YouTube 不应使用宽泛的 #content dropZone 假成功');
  let ytUploadClicked = false;
  let ytShowMoreClicked = false;
  const ytUploadBtn = makeEl('BUTTON', { textContent: '上传视频' });
  ytUploadBtn.click = () => { ytUploadClicked = true; };
  const ytShowMoreBtn = makeEl('BUTTON', { textContent: '展开' });
  ytShowMoreBtn.click = () => { ytShowMoreClicked = true; };
  const ytTitle = makeEl('DIV', { 'aria-label': '添加标题' });
  const ytDesc = makeEl('DIV', { 'aria-label': '向观众介绍你的视频' });
  const ytTagInput = makeEl('INPUT', { placeholder: '添加标签' });
  const ytAlteredYes = makeEl('TP-YT-PAPER-RADIO-BUTTON', { name: 'HAS_ALTERED_CONTENT', textContent: '是' });
  let ytAlteredClicked = false;
  ytAlteredYes.click = () => { ytAlteredClicked = true; };
  const ytMockDoc = {
    querySelectorAll(sel) {
      if (sel.includes('ytcp-button') || sel.includes('role="button"')) {
        if (sel.includes('#toggle-button')) return [ytShowMoreBtn];
        return [ytUploadBtn, ytShowMoreBtn];
      }
      if (sel.includes('#toggle-button')) return [ytShowMoreBtn];
      if (sel.includes('添加标题')) return [ytTitle];
      if (sel.includes('向观众介绍')) return [ytDesc];
      if (sel.includes('添加标签')) return [ytTagInput];
      if (sel.includes('HAS_ALTERED_CONTENT')) return [ytAlteredYes];
      return [];
    }
  };
  assert.equal(ytAdapter.openUploadModal(ytMockDoc), true);
  assert.equal(ytUploadClicked, true, 'YouTube 信息中心应自动点击「上传视频」按钮打开上传弹窗');
  assert.equal(ytAdapter.expandAdvancedSection(ytMockDoc), true);
  assert.equal(ytShowMoreClicked, true, 'YouTube 详情页应自动点击「展开」以露出标签与经过修改的内容选项');
  const ytFill = A.fillFormFields(ytAdapter, {
    title: 'The Last Tram EP01',
    body: 'Suspense short film',
    tags: ['AIDrama', 'ShortFilm'],
    aiDisclosure: true
  }, ytMockDoc);
  assert.equal(ytTitle.textContent, 'The Last Tram EP01');
  assert.equal(ytDesc.textContent, 'Suspense short film');
  assert.equal(ytAlteredClicked, true, 'YouTube 应勾选经过修改的内容「是」');
  assert.deepEqual([...ytFill.filled].sort(), ['AI声明', '标题', '标签', '正文'].sort());

  // Verify X (Twitter) adapter prefers the active [role="dialog"] compose modal over background feed.
  const xAdapter = A.getAdapter('x');
  assert.equal(xAdapter.videoInputSelectors[0], '[role="dialog"] input[data-testid="fileInput"]');
  assert.equal(xAdapter.bodySelectors[0], '[role="dialog"] [data-testid="tweetTextarea_0"][contenteditable="true"]');
});

test('publish-bridge 单包票据签发、扩展流式分块下载、跨域拦截、状态回写与撤销全链路', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-companion-svc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const service = await startService({ home: dir, port: 0, pollMs: 60_000 });
  t.after(() => service.close());

  const hostToken = service.workspace.addHost('cindy');
  const mcpTool = async (name, args) => {
    const res = await fetch(`${service.url}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${hostToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };

  // Seed one project with an accepted final cut.
  const created = (await mcpTool('manage_project', { action: 'create', title: '扩展发布测试片' })).structuredContent;
  const pid = created.projectId;
  const videoSrc = path.join(dir, 'final.mp4');
  await makeTinyVideo(videoSrc);
  const project = openProject(created.path);
  const slot = episodeSlot(1, 'final');
  const reg = project.media.addMedia(slot, fs.readFileSync(videoSrc), {
    ext: 'mp4',
    kind: 'video',
    mime: 'video/mp4',
    origin: 'compose',
    inputs: { duration: 1.5 },
    actor: 'test'
  });
  project.media.decide(reg.id, 'accepted', { actor: 'user:test', note: '定稿' });
  project.close();

  const prepared = (await mcpTool('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'publish',
    publish: { mode: 'prepare', platform: 'douyin', title: '扩展自动填表标题', body: '正文测试', tags: ['AI短剧'] }
  })).structuredContent;

  // 1) Reserving browser_draft via MCP automatically returns extensionBridge with scoped obpb_ ticket.
  const reserved = (await mcpTool('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'publish',
    publish: { mode: 'reserve', packId: prepared.pack.id, channel: 'browser_draft', operationId: 'op-ext-1' }
  })).structuredContent;
  assert.ok(reserved.extensionBridge?.ticket?.startsWith('obpb_'));
  assert.ok(reserved.extensionBridge.bridgeUrl.startsWith(`${service.url}/publish-bridge?ticket=obpb_`));

  const ticket = reserved.extensionBridge.ticket;
  const extOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

  // 2) Local bridge HTML page serves strict CSP & no-referrer.
  const bridgeHtml = await fetch(reserved.extensionBridge.bridgeUrl);
  assert.equal(bridgeHtml.status, 200);
  assert.equal(bridgeHtml.headers.get('referrer-policy'), 'no-referrer');
  assert.match(bridgeHtml.headers.get('content-security-policy') || '', /script-src 'self'/);

  // 3) Third-party web origin is strictly forbidden on meta, file, pending, and status!
  for (const target of [
    `/api/publish-bridge/${ticket}/meta`,
    `/api/publish-bridge/${ticket}/file/video`,
    '/api/publish-bridge/pending'
  ]) {
    const evil = await fetch(`${service.url}${target}`, {
      headers: { origin: 'https://evil.example.com', 'x-openbacklot-extension': '1' }
    });
    assert.equal(evil.status, 403, `应拒绝恶意网页来源访问 ${target}`);
  }

  // 4) /pending requires X-OpenBacklot-Extension: 1 header.
  const noHdr = await fetch(`${service.url}/api/publish-bridge/pending`, { headers: { origin: extOrigin } });
  assert.equal(noHdr.status, 403);
  const pendingOk = await fetch(`${service.url}/api/publish-bridge/pending`, {
    headers: { origin: extOrigin, 'x-openbacklot-extension': '1' }
  });
  assert.equal(pendingOk.status, 200);
  assert.equal(pendingOk.headers.get('access-control-allow-origin'), extOrigin);
  const pendingData = await pendingOk.json();
  assert.equal(pendingData.jobs.length, 1);
  assert.equal(pendingData.jobs[0].ticket, ticket);

  // 5) Extension reads scoped meta and streams video via HTTP Range (206 Partial Content).
  const metaRes = await fetch(`${service.url}/api/publish-bridge/${ticket}/meta`, { headers: { origin: extOrigin } });
  assert.equal(metaRes.status, 200);
  const meta = await metaRes.json();
  assert.equal(meta.packId, prepared.pack.id);
  assert.equal(meta.title, '扩展自动填表标题');
  assert.ok(meta.formGuide?.neverClick === '发布');

  const rangeRes = await fetch(`${service.url}/api/publish-bridge/${ticket}/file/video`, {
    headers: { origin: extOrigin, range: 'bytes=0-511' }
  });
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('cache-control'), 'no-store');
  const chunk = Buffer.from(await rangeRes.arrayBuffer());
  assert.equal(chunk.length, 512);
  const origHead = fs.readFileSync(prepared.pack.paths.video).subarray(0, 512);
  assert.deepEqual(chunk, origHead, '分块流式读取的视频字节应与发行包一致');

  // Disallowed file kind rejected.
  const badKind = await fetch(`${service.url}/api/publish-bridge/${ticket}/file/manifest`, { headers: { origin: extOrigin } });
  assert.equal(badKind.status, 400);

  // 6) Status update (paused -> ready_for_review) + recording published workUrl closes the OB ledger loop.
  const pauseRes = await fetch(`${service.url}/api/publish-bridge/${ticket}/status`, {
    method: 'POST',
    headers: { origin: extOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'paused', statusNote: '用户已暂停' })
  });
  assert.equal(pauseRes.status, 200);
  assert.equal((await pauseRes.json()).status, 'paused');

  const stRes = await fetch(`${service.url}/api/publish-bridge/${ticket}/status`, {
    method: 'POST',
    headers: { origin: extOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({
      status: 'ready_for_review',
      filledFields: ['视频', '标题', '正文与话题'],
      missingFields: ['封面']
    })
  });
  assert.equal(stRes.status, 200);

  const pubRes = await fetch(`${service.url}/api/publish-bridge/${ticket}/status`, {
    method: 'POST',
    headers: { origin: extOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'record_published',
      status: 'published',
      workUrl: 'https://www.douyin.com/video/71234567890'
    })
  });
  assert.equal(pubRes.status, 200);
  const pubData = await pubRes.json();
  assert.equal(pubData.record.state, 'published');
  assert.equal(pubData.record.workUrl, 'https://www.douyin.com/video/71234567890');

  // 7) Revoking the ticket immediately invalidates subsequent access.
  const revRes = await fetch(`${service.url}/api/publish-bridge/${ticket}/revoke`, {
    method: 'POST',
    headers: { origin: extOrigin }
  });
  assert.equal(revRes.status, 200);
  const afterRevoke = await fetch(`${service.url}/api/publish-bridge/${ticket}/meta`, { headers: { origin: extOrigin } });
  assert.equal(afterRevoke.status, 404);

  // 8) Direct publish.mode="extension_handoff" works independently as well.
  const directBridge = (await mcpTool('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'publish',
    publish: { mode: 'extension_handoff', packId: prepared.pack.id }
  })).structuredContent;
  assert.ok(directBridge.ticket.startsWith('obpb_'));
  assert.ok(directBridge.bridgeUrl.includes('/publish-bridge?ticket=obpb_'));
});
