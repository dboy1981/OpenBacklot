import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findChrome, pageSession, removeDirWithRetry } from '../packages/media/headless-page.js';

const source = name => {
  for (const dir of ['apps/workbench', 'packages/media', 'packages/production']) {
    const file = join(dir, name);
    if (existsSync(file)) return readFileSync(file, 'utf8');
  }
  return readFileSync(join('apps/workbench', name), 'utf8');
};

// Use the real component and styles without a server, a project or a browser profile.
// Emit a flat <script type="importmap"> so shared modules are base64-encoded and evaluated once
// instead of recursively re-inlined into multi-megabyte data: URLs.
const importMapCache = new Map();
function moduleSpec(name) {
  return 'ob/' + name;
}
function importMapTag(...entries) {
  const cacheKey = entries.join('|');
  if (importMapCache.has(cacheKey)) return importMapCache.get(cacheKey);
  const imports = {};
  const visit = name => {
    const spec = moduleSpec(name);
    if (Object.hasOwn(imports, spec)) return spec;
    imports[spec] = '';
    const code = source(name)
      .replace("../../packages/media/web-motion-templates.js", () => visit("../../packages/media/web-motion-templates.js"))
      .replace(/from ['"]\.?\/([\w-]+\.js)['"]/g, (_, dep) => 'from "' + visit(dep) + '"');
    imports[spec] = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
    return spec;
  };
  for (const entry of entries) visit(entry);
  const tag = '<script type="importmap">' + JSON.stringify({ imports }).replace(/</g, '\\u003c') + '</script>';
  importMapCache.set(cacheKey, tag);
  return tag;
}

test('Studio 窄栏文稿可横向阅读，跨搜索勾选后按原句编号确认剪辑', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-script-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1440, height: 780 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('edit-script.js')}<style>${source('style.css')}\n${source('studio.css')}</style>
      <main class="vs-shell"><aside class="vs-left-pane"><div class="vs-pane-scroll"></div></aside></main>`);
    const result = await page.evaluate(`(async () => {
      const { scriptPanel } = await import('${moduleSpec('edit-script.js')}');
      const pane = document.querySelector('.vs-pane-scroll');
      const lines = [
        { line: 1, start: 0.6, end: 6.6, text: '沿着河岸，一直走到黄昏。' },
        { line: 2, start: 8, end: 10, text: '保留这句' },
        { line: 3, start: 11234.456, end: 11236.789, text: '长时间码' + 'long'.repeat(12) }
      ];
      let changed;
      pane.append(scriptPanel({
        state: { revision: 7, plan: { subtitle: 'srt' } }, open: true, onToggle() {},
        send: async () => ({ revision: 7, lines, total: lines.length, suggested: [] }),
        change: (op, args) => { changed = { op, ...args }; }
      }));
      await Promise.resolve();
      const get = selector => pane.querySelector(selector);
      const sizes = [216, 232, 266, 280].map(width => {
        pane.parentElement.style.flexBasis = width + 'px';
        const copy = get('.script-copy').getBoundingClientRect();
        const play = get('.script-listen').getBoundingClientRect();
        return { width, fits: pane.scrollWidth <= pane.clientWidth,
          fullRow: copy.width >= width - 50 && copy.top >= play.bottom };
      });
      get('.script-copy').click();
      const search = get('input[type=search]');
      search.value = '长时间码';
      search.dispatchEvent(new Event('input'));
      get('.script-copy').click();
      get('.script-actions button.primary').click();
      const beforeConfirm = !!changed;
      document.querySelector('dialog[open] button.primary').click();
      await Promise.resolve();
      return { sizes, beforeConfirm, changed };
    })()`, { awaitPromise: true });
    for (const size of result.sizes) assert.ok(size.fits && size.fullRow, JSON.stringify(size));
    assert.equal(result.beforeConfirm, false);
    assert.deepEqual(result.changed, { op: 'cutLines', lines: [1, 3] });
  } finally {
    await page.close();
  }
});

test('Studio 动效窗在小屏可直接提交空副标题，保留草稿，按选择插入或只存素材', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-composer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  for (const [width, height] of [[320, 510], [500, 750], [1024, 440]]) {
    const page = await pageSession(dir, { width, height });
    try {
      await page.setHtml('<!doctype html>' + importMapTag('motion-composer.js') + '<style>' + ['style.css', 'studio.css', 'motion-composer.css'].map(source).join('\n') + '</style>');
      const result = await page.evaluate(`(async () => {
        const { openMotionComposer } = await import('${moduleSpec('motion-composer.js')}');
        const calls = [];
        openMotionComposer({
          projectTitle: '新片', plan: { clips: [{ id: 'v' }, { id: 'v' }], subtitle: 's' },
          assets: [{ id: 'v', height: 960, width: 540 }], active: 0,
          submit: async data => { calls.push(data); if (calls.length === 1) throw Error('模拟失败'); }
        });
        const get = sel => document.querySelector('.motion-composer ' + sel);
        const visible = () => {
          const b = get('button.primary').getBoundingClientRect();
          const area = get('.mc-body');
          return b.bottom <= innerHeight && b.right <= innerWidth && b.top > 0 &&
            area.scrollWidth <= area.clientWidth && area.clientHeight > 0 && document.querySelector('dialog').scrollWidth <= document.querySelector('dialog').clientWidth;
        };
        const fits = [visible()];
        const hasCode = !!get('textarea');
        get('.mc-head button').click();
        const html = get('textarea');
        html.value = '<p>草稿</p>'; html.dispatchEvent(new Event('input'));
        fits.push(visible());
        get('.mc-head button').click();
        get('button.primary').click();
        await Promise.resolve();
        const retry = !get('.mc-error').hidden && get('input[name=title]').value === '新片';
        const position = get('select');
        position.value = 'asset'; position.dispatchEvent(new Event('change'));
        get('[data-key=chat_bubble]').click();
        get('input[name=reply]').value = '';
        get('input[name=reply]').dispatchEvent(new Event('input'));
        fits.push(visible());
        get('button.primary').click();
        await Promise.resolve();
        return { fits, calls, retry, hasCode, closed: !document.querySelector('dialog[open]') };
      })()`, { awaitPromise: true });
      assert.ok(result.fits.every(Boolean), JSON.stringify({ width, height, result }));
      assert.ok(!result.hasCode && result.retry && result.closed);
      const [title, chat] = result.calls;
      assert.equal(title.aspectRatio, 'portrait');
      assert.equal(title.at, 0);
      assert.equal(title.subtitle, '');
      assert.equal(title.html, undefined);
      assert.equal(chat.insert, false);
      assert.equal(chat.lines.length, 1);
      assert.equal(chat.at, undefined);
    } finally {
      await page.close();
    }
    assert.equal(existsSync(join(dir, 'page')), false);
  }
});

test('headless Chrome 清理重试瞬态 ENOTEMPTY，关闭会话时自动清除独立 profile 目录', async () => {
  let attempts = 0;
  const ok = await removeDirWithRetry('/tmp/fake-ob-profile', {
    retries: 4,
    delayMs: 1,
    rm: async () => {
      attempts++;
      if (attempts < 3) {
        const err = new Error('directory not empty');
        err.code = attempts === 1 ? 'ENOTEMPTY' : 'EBUSY';
        throw err;
      }
    }
  });
  assert.equal(ok, true);
  assert.equal(attempts, 3);

  let nonRetryAttempts = 0;
  const failed = await removeDirWithRetry('/tmp/fake-ob-profile', {
    retries: 4,
    delayMs: 1,
    rm: async () => {
      nonRetryAttempts++;
      const err = new Error('access denied');
      err.code = 'EACCES';
      throw err;
    }
  });
  assert.equal(failed, false);
  assert.equal(nonRetryAttempts, 1);
});

test('Studio 切换左侧素材与拖动进度条时，底部时间轴、选区与检查器同步跟随', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-sync-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1280, height: 820 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('studio-timeline.js', 'edit-project.js')}<style>${source('style.css')}\n${source('studio.css')}\nhtml,body,#mount{height:100%;margin:0}#mount{display:flex;flex-direction:column;overflow:hidden}.vs-left-pane .vs-pane-scroll{max-height:180px}</style><div id="mount"></div>`);
    const result = await page.evaluate(`(async () => {
      const assets = [
        { id: 'fg', kind: 'video', name: 'green-roll.webm', duration: 35.8, width: 1920, height: 1080, hasAudio: false },
        { id: 'bg1', kind: 'video', name: 'bg-fireworks.webm', duration: 24.4, width: 1280, height: 720, hasAudio: false },
        { id: 'bg2', kind: 'video', name: 'bg-aurora.webm', duration: 24.3, width: 4240, height: 2832, hasAudio: false },
        { id: 'bg3', kind: 'video', name: 'bg-city.webm', duration: 29.0, width: 1920, height: 1080, hasAudio: false },
        { id: 'bg4', kind: 'video', name: 'bg-jellyfish.webm', duration: 12.7, width: 1920, height: 1080, hasAudio: false },
        { id: 'bg5', kind: 'video', name: 'bg-sunset.webm', duration: 30.2, width: 1920, height: 1080, hasAudio: false },
        { id: 'unused', kind: 'video', name: 'unused-take.webm', duration: 14.2, width: 1080, height: 1920, hasAudio: false }
      ];
      const plan = {
        ratio: '16:9',
        clips: [
          { id: 'fg', start: 0, end: 7.2, speed: 1, volume: 1, fx: { key: { color: 'green', background: 'bg1' } } },
          { id: 'fg', start: 7.2, end: 13.9, speed: 1, volume: 1, fx: { key: { color: 'green', background: 'bg2' } } },
          { id: 'fg', start: 13.9, end: 20.6, speed: 1, volume: 1, fx: { key: { color: 'green', background: 'bg3' } } },
          { id: 'fg', start: 20.6, end: 27.3, speed: 1, volume: 1, fx: { key: { color: 'green', background: 'bg4' } } },
          { id: 'fg', start: 27.3, end: 34.0, speed: 1, volume: 1, fx: { key: { color: 'green', background: 'bg5' } } }
        ]
      };
      const mockState = { revision: 3, duration: 34.0, canUndo: true, canRedo: false, plan, assets, outputs: [], job: null };
      window.fetch = async url => {
        if (String(url).startsWith('/api/projects/p1/edit')) {
          return new Response(JSON.stringify(mockState), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('', { status: 404 });
      };

      const { buildClipLayout, findClipForAsset } = await import('${moduleSpec('studio-timeline.js')}');
      const layout = buildClipLayout(plan, assets);
      const unitMatches = {
        aurora: findClipForAsset(plan, layout, 'bg2', 0),
        sunset: findClipForAsset(plan, layout, 'bg5', 1),
        fgStay: findClipForAsset(plan, layout, 'fg', 2, { cycle: false }),
        fgCycle: findClipForAsset(plan, layout, 'fg', 2, { cycle: true }),
        unused: findClipForAsset(plan, layout, 'unused', 0),
        layer: findClipForAsset({ ...plan, layers: [{ id: 'l1', assetId: 'unused', start: 15, end: 19 }] }, layout, 'unused', 0)
      };

      const { editProject } = await import('${moduleSpec('edit-project.js')}');
      const root = await editProject({ projectId: 'p1', title: '绿幕测试', mode: 'edit' });
      document.getElementById('mount').append(root);
      await new Promise(r => setTimeout(r, 30));

      const zoom = root.querySelector('.vs-tl-zoom');
      zoom.value = '4';
      zoom.dispatchEvent(new Event('input'));
      await new Promise(r => setTimeout(r, 10));

      const clickAsset = name => {
        const btn = [...root.querySelectorAll('.vs-asset-main')].find(b => b.textContent.includes(name));
        btn.click();
      };
      const snap = () => ({
        pill: root.querySelector('.vs-preview-pill')?.textContent,
        timecode: root.querySelector('.vs-tl-timecode')?.textContent,
        inspector: root.querySelector('.vs-insp-head strong')?.textContent,
        scroll: Number(root.querySelector('.vs-tl-scroll')?.value || 0),
        moveLeftDisabled: root.querySelector('[title="前移片段"]')?.disabled
      });

      const initial = snap();
      clickAsset('bg-aurora.webm');
      await new Promise(r => setTimeout(r, 30));
      const afterAurora = snap();

      clickAsset('bg-sunset.webm');
      await new Promise(r => setTimeout(r, 30));
      const afterSunset = snap();

      // Switch back via prev button from item preview
      root.querySelector('[title="上一段"]').click();
      await new Promise(r => setTimeout(r, 30));
      const afterPrev = snap();

      // Scrub across clips in timeline mode
      const scrub = root.querySelector('.vs-transport-scrub');
      scrub.value = '15.0';
      scrub.dispatchEvent(new Event('input'));
      const duringScrub = snap();
      scrub.dispatchEvent(new Event('change'));
      await new Promise(r => setTimeout(r, 20));
      const afterScrubChange = snap();

      // Clicking an unplaced asset still opens item preview cleanly and keeps left scroll position
      const leftPaneScroll = root.querySelector('.vs-left-pane .vs-pane-scroll');
      leftPaneScroll.scrollTop = 120;
      const scrollBefore = leftPaneScroll.scrollTop;
      clickAsset('unused-take.webm');
      await new Promise(r => setTimeout(r, 20));
      const leftScrollAfter = root.querySelector('.vs-left-pane .vs-pane-scroll')?.scrollTop ?? 0;
      const afterUnused = { ...snap(), scrollBefore, leftScrollAfter };

      return { unitMatches, initial, afterAurora, afterSunset, afterPrev, duringScrub, afterScrubChange, afterUnused };
    })()`, { awaitPromise: true });

    assert.equal(result.unitMatches.aurora.index, 1);
    assert.equal(result.unitMatches.aurora.time, 7.2);
    assert.equal(result.unitMatches.sunset.index, 4);
    assert.equal(result.unitMatches.sunset.time, 27.3);
    assert.equal(result.unitMatches.fgStay.index, 2);
    assert.equal(result.unitMatches.fgCycle.index, 3);
    assert.equal(result.unitMatches.unused, null);
    assert.equal(result.unitMatches.layer.index, 2);
    assert.equal(result.unitMatches.layer.time, 15);

    assert.equal(result.initial.timecode, '00:00.00 / 00:34.00');
    assert.match(result.initial.inspector, /第 1 段/);
    assert.equal(result.initial.moveLeftDisabled, true);

    assert.match(result.afterAurora.pill, /bg-aurora\.webm/);
    assert.equal(result.afterAurora.timecode, '00:07.20 / 00:34.00');
    assert.match(result.afterAurora.inspector, /第 2 段/);
    assert.equal(result.afterAurora.moveLeftDisabled, false);

    assert.match(result.afterSunset.pill, /bg-sunset\.webm/);
    assert.equal(result.afterSunset.timecode, '00:27.30 / 00:34.00');
    assert.match(result.afterSunset.inspector, /第 5 段/);
    assert.ok(result.afterSunset.scroll > 0, JSON.stringify(result.afterSunset));

    assert.equal(result.afterPrev.pill, '时间轴预览');
    assert.equal(result.afterPrev.timecode, '00:20.60 / 00:34.00');
    assert.match(result.afterPrev.inspector, /第 4 段/);

    assert.equal(result.duringScrub.timecode, '00:15.00 / 00:34.00');
    assert.ok(result.afterUnused.scrollBefore > 0 && result.afterUnused.leftScrollAfter === result.afterUnused.scrollBefore, JSON.stringify(result.afterUnused));
    assert.equal(result.duringScrub.moveLeftDisabled, false);
    assert.match(result.afterScrubChange.inspector, /第 3 段/);
    assert.match(result.afterUnused.pill, /unused-take\.webm/);
  } finally {
    await page.close();
  }
});

test('短剧 Studio 切换镜头与拖动进度条时，底部时间轴同步跳转、滚动并高亮当前镜头', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-drama-sync-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1280, height: 820 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('studio-drama.js')}<style>${source('style.css')}\n${source('studio.css')}</style><div id="mount"></div>`);
    const result = await page.evaluate(`(async () => {
      const cutData = {
        planDigest: 'd1',
        sources: [
          { id: 's1', seq: 1, scene: '站台开场', duration: 6 },
          { id: 's2', seq: 2, scene: '检票口', duration: 6 },
          { id: 's3', seq: 3, scene: '月台转身', duration: 6 },
          { id: 's4', seq: 4, scene: '末班车进站', duration: 6 }
        ],
        plan: {
          shots: [
            { shotId: 's1', seq: 1, in: 0, out: 6, speed: 1 },
            { shotId: 's2', seq: 2, in: 0, out: 6, speed: 1 },
            { shotId: 's3', seq: 3, in: 0, out: 6, speed: 1 },
            { shotId: 's4', seq: 4, in: 0, out: 6, speed: 1 }
          ]
        }
      };
      window.fetch = async url => {
        const s = String(url);
        if (s.includes('/cut-plan')) return new Response(JSON.stringify(cutData), { status: 200, headers: { 'content-type': 'application/json' } });
        if (s.includes('/delivery/1')) return new Response(JSON.stringify({ renders: [], slots: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (s.includes('/library')) return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
        return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } });
      };

      const { studioDramaEditor } = await import('${moduleSpec('studio-drama.js')}');
      const root = await studioDramaEditor({ projectId: 'd1', title: '末班车', episodeNumbers: [1] }, 1, {});
      document.getElementById('mount').append(root);
      await new Promise(r => setTimeout(r, 30));

      const zoom = root.querySelector('.vs-tl-zoom');
      zoom.value = '4';
      zoom.dispatchEvent(new Event('input'));
      await new Promise(r => setTimeout(r, 10));

      const snap = () => ({
        timecode: root.querySelector('.vs-tl-timecode')?.textContent,
        inspector: root.querySelector('.vs-insp-head strong')?.textContent,
        activeShotCard: root.querySelector('.vs-drama-shot-card.is-active strong')?.textContent,
        scroll: Number(root.querySelector('.vs-tl-scroll')?.value || 0),
        moveLeftDisabled: root.querySelector('[title="前移片段"]')?.disabled
      });

      const initial = snap();
      [...root.querySelectorAll('.vs-drama-shot-card .vs-asset-main')][3].click();
      await new Promise(r => setTimeout(r, 30));
      const afterShot4 = snap();

      const scrub = root.querySelector('.vs-transport-scrub');
      scrub.value = '8.0';
      scrub.dispatchEvent(new Event('input'));
      const duringScrub = snap();
      scrub.dispatchEvent(new Event('change'));
      await new Promise(r => setTimeout(r, 20));
      const afterScrubChange = snap();

      return { initial, afterShot4, duringScrub, afterScrubChange };
    })()`, { awaitPromise: true });

    assert.equal(result.initial.timecode, '00:00.00 / 00:24.00');
    assert.match(result.initial.inspector, /第 1 镜/);
    assert.equal(result.initial.moveLeftDisabled, true);

    assert.equal(result.afterShot4.timecode, '00:18.00 / 00:24.00');
    assert.match(result.afterShot4.inspector, /第 4 镜/);
    assert.equal(result.afterShot4.activeShotCard, '末班车进站');
    assert.ok(result.afterShot4.scroll > 0, JSON.stringify(result.afterShot4));
    assert.equal(result.afterShot4.moveLeftDisabled, false);

    assert.equal(result.duringScrub.timecode, '00:08.00 / 00:24.00');
    assert.equal(result.duringScrub.activeShotCard, '检票口');
    assert.match(result.afterScrubChange.inspector, /第 2 镜/);
  } finally {
    await page.close();
  }
});

test('Studio 素材栏展示同名版本 v1/v2、支持按已用/未用筛选，并可确认清理未用素材', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-asset-dedup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1280, height: 820 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('edit-project.js')}<style>${source('style.css')}\n${source('studio.css')}</style><div id="mount"></div>`);
    const result = await page.evaluate(`(async () => {
      const state = {
        projectId: 'p-dup',
        mode: 'edit',
        revision: 5,
        assets: [
          { id: '11111111-1111-1111-1111-111111111111', kind: 'video', name: '06-时间线.mp4', duration: 6, width: 1920, height: 1080, hasAudio: false },
          { id: '22222222-2222-2222-2222-222222222222', kind: 'video', name: '06-时间线.mp4', duration: 6, width: 1920, height: 1080, hasAudio: false },
          { id: '33333333-3333-3333-3333-333333333333', kind: 'audio', name: '旁白.wav', duration: 6, hasAudio: true }
        ],
        historyOnlyAssetIds: ['11111111-1111-1111-1111-111111111111'],
        plan: {
          clips: [{ id: '22222222-2222-2222-2222-222222222222', start: 0, end: 6, speed: 1, volume: 1 }],
          narration: { assetId: '33333333-3333-3333-3333-333333333333', subtitleId: '44444444-4444-4444-4444-444444444444', enabled: true, volume: 1, duckDb: 8, cues: [] },
          ratio: '16:9',
          music: null,
          volume: 0.18,
          subtitle: null
        },
        outputs: [],
        history: [1, 2, 3, 4, 5],
        canUndo: true,
        canRedo: false
      };
      const calls = [];
      window.fetch = async (url, init = {}) => {
        const s = String(url);
        if (s.endsWith('/api/projects/p-dup/edit') && (!init.method || init.method === 'GET')) {
          return new Response(JSON.stringify(state), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (s.endsWith('/api/projects/p-dup/edit') && init.method === 'POST') {
          const body = JSON.parse(init.body);
          calls.push(body);
          if (body.cutPlan?.op === 'remove_assets') {
            state.assets = state.assets.filter(a => a.id !== '11111111-1111-1111-1111-111111111111');
            state.historyOnlyAssetIds = [];
            return new Response(JSON.stringify({ ...state, removed: ['11111111-1111-1111-1111-111111111111'], prunedHistoryCount: 2 }), {
              status: 200, headers: { 'content-type': 'application/json' }
            });
          }
          return new Response(JSON.stringify(state), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } });
      };

      const { editProject } = await import('${moduleSpec('edit-project.js')}');
      const root = await editProject({ projectId: 'p-dup', title: '重复素材测试', mode: 'edit' });
      document.getElementById('mount').append(root);
      await new Promise(r => setTimeout(r, 30));

      const cardsSnap = () => [...root.querySelectorAll('.vs-asset-card')].map(el => ({
        name: el.querySelector('.vs-asset-title strong')?.textContent,
        ver: el.querySelector('.vs-version-pill')?.textContent || '',
        latest: el.querySelector('.vs-version-pill')?.classList.contains('is-latest') || false,
        badges: [...el.querySelectorAll('.vs-usage-pill')].map(p => p.textContent),
        canRemove: Boolean(el.querySelector('.vs-icon-btn.is-danger'))
      }));

      const initial = cardsSnap();
      const filterTexts = [...root.querySelectorAll('.vs-filter-pill')].map(b => b.textContent);

      // Filter to unused
      root.querySelectorAll('.vs-filter-pill')[2].click();
      await new Promise(r => setTimeout(r, 10));
      const unusedOnly = cardsSnap();

      // Filter to used
      root.querySelectorAll('.vs-filter-pill')[1].click();
      await new Promise(r => setTimeout(r, 10));
      const usedOnly = cardsSnap();

      // Click bulk clean unused button, check confirmation text, and confirm
      const cleanBtn = [...root.querySelectorAll('.vs-pane-actions button')].find(b => b.textContent.includes('清理未用'));
      cleanBtn.click();
      await new Promise(r => setTimeout(r, 20));
      const dialog = document.querySelector('dialog[open]');
      const dialogText = dialog?.textContent || '';
      dialog?.querySelector('button[value="ok"]')?.click();
      await new Promise(r => setTimeout(r, 40));

      const afterClean = cardsSnap();
      const cleanBtnAfter = [...root.querySelectorAll('.vs-pane-actions button')].some(b => b.textContent.includes('清理未用'));
      return { initial, filterTexts, unusedOnly, usedOnly, dialogText, calls, afterClean, cleanBtnAfter };
    })()`, { awaitPromise: true });

    assert.deepEqual(result.filterTexts, ['全部 3', '已用 2', '未用 1']);
    assert.deepEqual(result.initial, [
      { name: '06-时间线.mp4', ver: 'v1', latest: false, badges: ['未用'], canRemove: true },
      { name: '06-时间线.mp4', ver: 'v2', latest: true, badges: ['主画面 · 第 1 段'], canRemove: false },
      { name: '旁白.wav', ver: '', latest: false, badges: ['旁白轨'], canRemove: false }
    ]);
    assert.equal(result.unusedOnly.length, 1);
    assert.equal(result.unusedOnly[0].ver, 'v1');
    assert.equal(result.usedOnly.length, 2);
    assert.match(result.dialogText, /早期撤销记录/);
    assert.equal(result.calls.length, 1);
    assert.deepEqual(result.calls[0].cutPlan, { op: 'remove_assets', unused: true, pruneHistory: true });
    assert.equal(result.afterClean.length, 2);
    assert.equal(result.afterClean[0].ver, '');
    assert.equal(result.cleanBtnAfter, false);
  } finally {
    await page.close();
  }
});

test('V1 画面按片段入出点时间抽帧绘制多帧胶片条，不再所有格重复第一帧', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-filmstrip-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1200, height: 420 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('studio-timeline.js')}<style>${source('style.css')}\n${source('studio.css')}</style><div id="mount"></div>`);
    const result = await page.evaluate(`(async () => {
      const { filmstripFrameIndex, drawFilmstripTiles } = await import('${moduleSpec('studio-timeline.js')}');
      // Build a 10-frame color-coded sprite sheet: frame 0=red .. frame 9=blue
      const sprite = document.createElement('canvas');
      const count = 10, tw = 80, th = 45;
      sprite.width = tw * count;
      sprite.height = th;
      const sctx = sprite.getContext('2d');
      for (let i = 0; i < count; i++) {
        const r = Math.round(255 * (1 - i / (count - 1)));
        const b = Math.round(255 * (i / (count - 1)));
        sctx.fillStyle = 'rgb(' + r + ',40,' + b + ')';
        sctx.fillRect(i * tw, 0, tw, th);
      }

      const out = document.createElement('canvas');
      out.width = 600;
      out.height = 60;
      const ctx = out.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, 600, 60);

      // Clip 1: 0-10s of a 30s video, Clip 2: 20-30s of the same 30s video
      const strip = { img: sprite, count, readyCount: count };
      drawFilmstripTiles(ctx, strip, { x: 0, y: 6, w: 280, h: 48, srcStart: 0, srcEnd: 10, assetDuration: 30 });
      drawFilmstripTiles(ctx, strip, { x: 300, y: 6, w: 280, h: 48, srcStart: 20, srcEnd: 30, assetDuration: 30 });

      const sample = x => [...ctx.getImageData(x, 30, 1, 1).data.slice(0, 3)];
      return {
        idx0: filmstripFrameIndex(1, 30, 10),
        idxMid: filmstripFrameIndex(15, 30, 10),
        idxEnd: filmstripFrameIndex(29, 30, 10),
        clip1Left: sample(20),
        clip1Right: sample(250),
        clip2Left: sample(320),
        clip2Right: sample(550)
      };
    })()`, { awaitPromise: true });

    assert.equal(result.idx0, 0);
    assert.equal(result.idxMid, 5);
    assert.equal(result.idxEnd, 9);
    // Clip 1 starts red-heavy and progresses toward more blue; Clip 2 is predominantly blue
    assert.ok(result.clip1Left[0] > result.clip1Right[0], JSON.stringify(result));
    assert.ok(result.clip1Left[2] < result.clip1Right[2], JSON.stringify(result));
    assert.ok(result.clip2Left[2] > result.clip1Right[2], JSON.stringify(result));
    assert.ok(result.clip2Right[2] > result.clip2Left[2], JSON.stringify(result));
  } finally {
    await page.close();
  }
});
