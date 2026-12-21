import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findChrome, pageSession, removeDirWithRetry } from '../packages/media/headless-page.js';
import { parseSrtCues } from '../packages/media/compose.js';
import { parseSrtEntries } from '../packages/media/master-qc.js';
import { mappedCues } from '../apps/service/edit-sound.js';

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
        { line: 1, start: 1 + 840 / 1000, end: 3.616, text: '沿着河岸，一直走到黄昏。' },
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
      const firstTimeText = get('.script-time').textContent;
      const endWhiteSpace = getComputedStyle(get('.script-time-end')).whiteSpace;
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
      return { firstTimeText, endWhiteSpace, sizes, beforeConfirm, changed };
    })()`, { awaitPromise: true });
    assert.equal(result.firstTimeText, '1 · 1.84–3.616 秒');
    assert.equal(result.endWhiteSpace, 'nowrap');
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

// Runs in the same browser as the editor. Re-query after each action because selecting
// a timeline item rebuilds both panes.
async function exerciseStudioPanes(root, query, selectItem) {
  const get = selector => root.querySelector(selector);
  const group = id => get('details.vs-group[data-group="' + id + '"]');
  const isGrid = () => Boolean(get('.vs-left-pane .vs-asset-list.is-grid'));
  const search = value => {
    const input = get('input.vs-library-search');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const cards = [...root.querySelectorAll('.vs-left-pane .vs-asset-card')];
    const visible = cards.filter(card => card.getClientRects().length);
    return {
      count: visible.length, empty: Boolean(get('.vs-library-empty')?.getClientRects().length),
      match: visible[0]?.querySelector('strong')?.textContent
    };
  };
  const size = side => get('.vs-' + side + '-pane').offsetWidth;
  const key = (side, key) => get('.vs-' + side + '-pane .vs-pane-grip')
    .dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const initial = [size('left'), size('right')];
  key('left', 'ArrowRight');
  key('right', 'ArrowLeft');
  const enlarged = [size('left'), size('right')];
  const matched = search(query);
  const missing = search('no-such-shot-未找到');
  const restored = search('');
  const narrowOverflow = () => ['left', 'right'].map(side => {
    const pane = get('.vs-' + side + '-pane');
    const scroll = pane.querySelector('.vs-pane-scroll');
    const previous = pane.style.flexBasis;
    pane.style.flexBasis = '240px';
    const overflow = scroll.scrollWidth - scroll.clientWidth;
    pane.style.flexBasis = previous;
    return overflow;
  });
  const before = { timing: group('timing').open, sound: group('sound').open, grid: isGrid(), overflow: narrowOverflow() };
  get('.vs-library-view').click();
  group('timing').querySelector('summary').click();
  group('sound').querySelector('summary').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  const switched = { grid: isGrid(), overflow: narrowOverflow() };
  selectItem();
  await new Promise(resolve => setTimeout(resolve, 30));
  const after = { timing: group('timing').open, sound: group('sound').open, grid: isGrid() };
  const retained = [size('left'), size('right')];
  key('left', 'Enter');
  get('.vs-right-pane .vs-pane-grip').dispatchEvent(new MouseEvent('dblclick'));
  const reset = [size('left'), size('right')];
  return { matched, missing, restored, before, switched, after, initial, enlarged, retained, reset };
}

function assertStudioPanes(panes, expectedMatch, total) {
  assert.deepEqual(panes.enlarged, panes.initial.map(width => width + 16));
  assert.deepEqual(panes.retained, panes.enlarged);
  assert.deepEqual(panes.reset, panes.initial);
  assert.deepEqual(panes.matched, { count: 1, empty: false, match: expectedMatch });
  assert.equal(panes.missing.count, 0);
  assert.equal(panes.missing.empty, true);
  assert.equal(panes.restored.count, total);
  assert.equal(panes.restored.empty, false);
  assert.equal(panes.before.timing, true);
  assert.equal(panes.before.sound, false);
  assert.deepEqual(panes.before.overflow, [0, 0]);
  assert.deepEqual(panes.switched.overflow, [0, 0]);
  assert.notEqual(panes.switched.grid, panes.before.grid);
  assert.deepEqual(panes.after, { timing: false, sound: true, grid: panes.switched.grid });
}

test('Studio 搜索素材、切换视图和片段时保留属性分组，拖动进度条时同步选区与检查器', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-sync-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1280, height: 820 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('studio-timeline.js', 'edit-project.js')}<style>${source('style.css')}\n${source('studio.css')}\n.vs-left-pane .vs-pane-scroll{max-height:180px}</style><div class="vs-shell"><main id="mount" class="vs-main"></main></div>`);
    const result = await page.evaluate(`(async () => {
      const assets = [
        { id: 'fg', kind: 'video', name: 'green-roll.webm', duration: 35.8, width: 1920, height: 1080, hasAudio: true },
        { id: 'bg1', kind: 'video', name: 'bg-fireworks.webm', duration: 24.4, width: 1280, height: 720, hasAudio: false },
        { id: 'bg2', kind: 'video', name: 'bg-aurora.webm', duration: 24.3, width: 4240, height: 2832, hasAudio: false },
        { id: 'bg3', kind: 'video', name: 'bg-city.webm', duration: 29.0, width: 1920, height: 1080, hasAudio: false },
        { id: 'bg4', kind: 'video', name: 'bg-jellyfish.webm', duration: 12.7, width: 1920, height: 1080, hasAudio: false },
        { id: 'bg5', kind: 'video', name: 'bg-sunset.webm', duration: 30.2, width: 1920, height: 1080, hasAudio: false },
        { id: 'still', kind: 'image', name: 'poster-card.webp', duration: 3, width: 1920, height: 1080, hasAudio: false },
        { id: 'unused', kind: 'video', name: 'unused-take.webm', duration: 14.2, width: 1080, height: 1920, hasAudio: false }
      ];
      const plan = {
        ratio: '16:9',
        clips: [
          { id: 'fg', start: 0, end: 7.2, speed: 1, volume: 1, fx: { key: { color: 'green', background: 'bg1' } } },
          { id: 'fg', start: 7.2, end: 13.9, speed: 1, volume: 1, fx: { key: { color: 'green', background: 'bg2' } } },
          { id: 'fg', start: 13.9, end: 20.6, speed: 1, volume: 1, fx: { key: { color: 'green', background: 'bg3' } } },
          { id: 'fg', start: 20.6, end: 27.3, speed: 1, volume: 1, fx: { key: { color: 'green', background: 'bg4' } } },
          { id: 'fg', start: 27.3, end: 34.0, speed: 1, volume: 1, fx: { key: { color: 'green', background: 'bg5' } } },
          { id: 'still', start: 0, end: 3, speed: 1, volume: 1 }
        ]
      };
      const mockState = { revision: 3, duration: 37.0, canUndo: true, canRedo: false, plan, assets, outputs: [], job: null };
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
      const panes = await (${exerciseStudioPanes})(root, 'aurora', () => clickAsset('bg-aurora.webm'));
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

      // Clicking a placed image opens item preview; clicking a placed video returns to timeline preview
      clickAsset('poster-card.webp');
      await new Promise(r => setTimeout(r, 20));
      const afterStill = snap();

      clickAsset('green-roll.webm');
      await new Promise(r => setTimeout(r, 20));
      const afterFgVideo = snap();

      // Clicking an unplaced asset still opens item preview cleanly and keeps left scroll position
      const leftPaneScroll = root.querySelector('.vs-left-pane .vs-pane-scroll');
      leftPaneScroll.scrollTop = 120;
      const scrollBefore = leftPaneScroll.scrollTop;
      clickAsset('unused-take.webm');
      await new Promise(r => setTimeout(r, 20));
      const leftScrollAfter = root.querySelector('.vs-left-pane .vs-pane-scroll')?.scrollTop ?? 0;
      const afterUnused = { ...snap(), scrollBefore, leftScrollAfter };

      return { panes, unitMatches, initial, afterAurora, afterSunset, afterPrev, duringScrub, afterScrubChange, afterStill, afterFgVideo, afterUnused };
    })()`, { awaitPromise: true });

    assertStudioPanes(result.panes, 'bg-aurora.webm', 8);
    assert.equal(result.unitMatches.aurora.index, 1);
    assert.equal(result.unitMatches.aurora.time, 7.2);
    assert.equal(result.unitMatches.sunset.index, 4);
    assert.equal(result.unitMatches.sunset.time, 27.3);
    assert.equal(result.unitMatches.fgStay.index, 2);
    assert.equal(result.unitMatches.fgCycle.index, 3);
    assert.equal(result.unitMatches.unused, null);
    assert.equal(result.unitMatches.layer.index, 2);
    assert.equal(result.unitMatches.layer.time, 15);

    assert.equal(result.initial.timecode, '00:00.00 / 00:37.00');
    assert.match(result.initial.inspector, /第 1 段/);
    assert.equal(result.initial.moveLeftDisabled, true);

    assert.match(result.afterAurora.pill, /bg-aurora\.webm/);
    assert.equal(result.afterAurora.timecode, '00:07.20 / 00:37.00');
    assert.match(result.afterAurora.inspector, /第 2 段/);
    assert.equal(result.afterAurora.moveLeftDisabled, false);

    assert.match(result.afterSunset.pill, /bg-sunset\.webm/);
    assert.equal(result.afterSunset.timecode, '00:27.30 / 00:37.00');
    assert.match(result.afterSunset.inspector, /第 5 段/);
    assert.ok(result.afterSunset.scroll > 0, JSON.stringify(result.afterSunset));

    assert.equal(result.afterPrev.pill, '时间轴预览');
    assert.equal(result.afterPrev.timecode, '00:20.60 / 00:37.00');
    assert.match(result.afterPrev.inspector, /第 4 段/);

    assert.equal(result.duringScrub.timecode, '00:15.00 / 00:37.00');
    assert.match(result.afterStill.pill, /poster-card\.webp/);
    assert.equal(result.afterStill.timecode, '00:34.00 / 00:37.00');
    assert.equal(result.afterFgVideo.pill, '时间轴预览');
    assert.equal(result.afterFgVideo.timecode, '00:00.00 / 00:37.00');
    assert.ok(result.afterUnused.scrollBefore > 0 && result.afterUnused.leftScrollAfter === result.afterUnused.scrollBefore, JSON.stringify(result.afterUnused));
    assert.equal(result.duringScrub.moveLeftDisabled, false);
    assert.match(result.afterScrubChange.inspector, /第 3 段/);
    assert.match(result.afterUnused.pill, /unused-take\.webm/);
  } finally {
    await page.close();
  }
});

test('短剧 Studio 搜索场景、切换视图和镜头时保留属性分组，拖动进度条同步高亮镜头', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-drama-sync-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1280, height: 820 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('studio-drama.js')}<style>${source('style.css')}\n${source('studio.css')}</style><div class="vs-shell"><main id="mount" class="vs-main"></main></div>`);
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
      const panes = await (${exerciseStudioPanes})(root, '末班车', () => root.querySelectorAll('.vs-drama-shot-card .vs-asset-main')[3].click());
      const afterShot4 = snap();

      const scrub = root.querySelector('.vs-transport-scrub');
      scrub.value = '8.0';
      scrub.dispatchEvent(new Event('input'));
      const duringScrub = snap();
      scrub.dispatchEvent(new Event('change'));
      await new Promise(r => setTimeout(r, 20));
      const afterScrubChange = snap();

      return { panes, initial, afterShot4, duringScrub, afterScrubChange };
    })()`, { awaitPromise: true });

    assertStudioPanes(result.panes, '末班车进站', 4);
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
      { name: '06-时间线.mp4', ver: 'v2', latest: true, badges: ['主画面 · 第 1 段'], canRemove: false },
      { name: '旁白.wav', ver: '', latest: false, badges: ['旁白轨'], canRemove: false },
      { name: '06-时间线.mp4', ver: 'v1', latest: false, badges: ['未用'], canRemove: true }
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

test('SRT 解析与字幕时间映射保留毫秒精度，不出现浮点长尾差', () => {
  const srt = '1\n00:00:01,840 --> 00:00:03,616\n一个故事，怎么开场？\n';
  const cues = parseSrtCues(srt);
  assert.equal(cues.length, 1);
  assert.equal(String(cues[0].start), '1.84');
  assert.equal(String(cues[0].end), '3.616');

  const entries = parseSrtEntries(srt);
  assert.equal(entries.length, 1);
  assert.equal(String(entries[0].start), '1.84');
  assert.equal(String(entries[0].end), '3.616');

  const fixed = mappedCues(
    { subtitleMode: 'fixed', clips: [{ id: 'v1', start: 0, end: 10, speed: 1 }] },
    [{ start: 1 + 840 / 1000, end: 3 + 616 / 1000, text: '一个故事，怎么开场？' }]
  );
  assert.equal(String(fixed[0].start), '1.84');
  assert.equal(String(fixed[0].end), '3.616');
});

test('按文稿试听优先播放独立旁白轨并在元数据就绪后定位，无原声时回退配乐轨', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-script-audition-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 960, height: 640 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('edit-script.js')}<main></main>`);
    const result = await page.evaluate(`(async () => {
      const { scriptPanel } = await import('${moduleSpec('edit-script.js')}');
      const played = [];
      const OrigAudio = window.Audio;
      window.Audio = function FakeAudio(src) {
        const listeners = new Map();
        const entry = { src, seekBeforeMeta: false, seekAtPlay: null, played: false };
        let readyState = 0, currentTime = 0;
        played.push(entry);
        Object.defineProperties(this, {
          readyState: { get: () => readyState },
          currentTime: {
            get: () => currentTime,
            set: v => { if (readyState < 1) entry.seekBeforeMeta = true; currentTime = v; }
          }
        });
        this.addEventListener = (type, fn) => { listeners.set(type, fn); };
        this.play = async () => { entry.played = true; entry.seekAtPlay = currentTime; };
        this.pause = () => {};
        this.removeAttribute = () => {};
        this.load = () => {};
        setTimeout(() => {
          readyState = 1;
          const fn = listeners.get('loadedmetadata');
          if (fn) fn();
        }, 5);
      };

      const main = document.querySelector('main');
      const p1 = scriptPanel({
        state: {
          revision: 2,
          assets: [
            { id: 'clip1', kind: 'video', duration: 10, hasAudio: true },
            { id: 'narr1', kind: 'audio', duration: 16.2, hasAudio: true }
          ],
          plan: {
            clips: [{ id: 'clip1', start: 0, end: 10, speed: 1, volume: 1 }],
            subtitle: 'sub1',
            narration: {
              assetId: 'narr1', subtitleId: 'sub1', enabled: true, volume: 1,
              cues: [{ start: 3.88, end: 7.124, text: '对比两个版本，挑出最好的镜头。' }]
            }
          }
        },
        url: id => '/media/' + id,
        open: true,
        onToggle() {},
        send: async () => ({ revision: 2, total: 1, suggested: [], lines: [{ line: 2, start: 3.88, end: 7.124, text: '对比两个版本，挑出最好的镜头。' }] }),
        change() {}
      });
      main.append(p1);
      await new Promise(r => setTimeout(r, 15));
      p1.querySelector('.script-listen').click();
      await new Promise(r => setTimeout(r, 25));

      const p2 = scriptPanel({
        state: {
          revision: 3,
          assets: [
            { id: 'silent1', kind: 'video', duration: 10, hasAudio: false },
            { id: 'mix1', kind: 'audio', duration: 40, hasAudio: true }
          ],
          plan: {
            clips: [{ id: 'silent1', start: 0, end: 10, speed: 1, volume: 1 }],
            music: 'mix1',
            volume: 1,
            subtitle: 'sub2'
          }
        },
        url: id => '/media/' + id,
        open: true,
        onToggle() {},
        send: async () => ({ revision: 3, total: 1, suggested: [], lines: [{ line: 1, start: 1.84, end: 3.616, text: '一个故事，怎么开场？' }] }),
        change() {}
      });
      main.append(p2);
      await new Promise(r => setTimeout(r, 15));
      p2.querySelector('.script-listen').click();
      await new Promise(r => setTimeout(r, 25));

      window.Audio = OrigAudio;
      return played;
    })()`, { awaitPromise: true });

    assert.equal(result.length, 2);
    assert.equal(result[0].src, '/media/narr1');
    assert.equal(result[0].seekBeforeMeta, false);
    assert.equal(result[0].seekAtPlay, 3.88);
    assert.equal(result[0].played, true);
    assert.equal(result[1].src, '/media/mix1');
    assert.equal(result[1].seekBeforeMeta, false);
    assert.equal(result[1].seekAtPlay, 1.84);
    assert.equal(result[1].played, true);
  } finally {
    await page.close();
  }
});

test('按文稿单句编辑与双击时间轴 A2 旁白色块支持仅改文字和重配 A2 旁白', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-edit-line-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1120, height: 720 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('edit-script.js', 'studio-timeline.js')}<style>${source('style.css')}\n${source('studio.css')}</style><main></main>`);
    const result = await page.evaluate(`(async () => {
      const { scriptPanel, editScriptLineDialog } = await import('${moduleSpec('edit-script.js')}');
      const { createStudioTimeline } = await import('${moduleSpec('studio-timeline.js')}');
      const calls = [];
      const state = {
        revision: 4,
        assets: [
          { id: 'c1', name: '01.mp4', kind: 'video', duration: 10, hasAudio: false },
          { id: 'n1', name: '旁白.wav', kind: 'audio', duration: 10, hasAudio: true },
          { id: 's1', name: '旁白.srt', kind: 'subtitle', count: 2 }
        ],
        plan: {
          clips: [{ id: 'c1', start: 0, end: 10, speed: 1, volume: 1 }],
          subtitle: 's1',
          subtitleMode: 'fixed',
          narration: {
            assetId: 'n1', subtitleId: 's1', enabled: true, engine: 'kokoro', voice: '5',
            volume: 1, duckDb: 9,
            cues: [
              { start: 0.5, end: 3.5, text: '一个故事，怎么开场？' },
              { start: 4.0, end: 7.2, text: '对比两个版本，挑出最好的镜头。' }
            ]
          }
        }
      };
      const main = document.querySelector('main');
      const sp = scriptPanel({
        state, url: id => '/media/' + id, open: true, onToggle() {},
        send: async () => ({
          revision: 4, total: 2, suggested: [],
          lines: state.plan.narration.cues.map((c, i) => ({ line: i + 1, ...c }))
        }),
        change: (op, args) => { calls.push({ op, args }); }
      });
      main.append(sp);
      await new Promise(r => setTimeout(r, 20));

      // 1) 从「按文稿剪辑」点第 2 句「编辑」，选「仅改文字」
      sp.querySelectorAll('.script-edit')[1].click();
      await new Promise(r => setTimeout(r, 20));
      let dlg = document.querySelector('dialog[open]');
      dlg.querySelector('textarea').value = '对比两版画面，挑出最好的一镜。';
      [...dlg.querySelectorAll('button')].find(b => b.textContent.trim() === '仅改文字').click();
      await new Promise(r => setTimeout(r, 20));

      // 2) 在时间轴 A2 旁白第 1 句色块上双击，选「改文字并重配 A2 旁白」
      const tlHits = [];
      const tl = createStudioTimeline({
        state, url: id => '/media/' + id, active: 0, playhead: 0, running: false,
        onEditNarrationCue: (index, cue) => {
          tlHits.push({ index, text: cue.text });
          editScriptLineDialog({
            state, line: index + 1, start: cue.start, end: cue.end, text: cue.text, target: 'narration',
            change: (op, args) => { calls.push({ op, args }); }
          });
        }
      });
      main.append(tl.el);
      await new Promise(r => setTimeout(r, 40));
      const canvas = tl.el.querySelector('canvas');
      const rect = canvas.getBoundingClientRect();
      // Cue 1 is at 0.5–3.5s, A2 track is y = 140..164 (center ~152)
      canvas.dispatchEvent(new MouseEvent('dblclick', {
        bubbles: true,
        clientX: rect.left + 14 + 1.5 * ((rect.width - 28) / 10),
        clientY: rect.top + 152
      }));
      await new Promise(r => setTimeout(r, 20));
      dlg = document.querySelector('dialog[open]');
      dlg.querySelector('textarea').value = '一个好故事，从这里开场。';
      dlg.querySelector('button.primary').click();
      await new Promise(r => setTimeout(r, 20));

      return { tlHits, calls };
    })()`, { awaitPromise: true });

    assert.deepEqual(result.tlHits, [{ index: 0, text: '一个故事，怎么开场？' }]);
    assert.equal(result.calls.length, 2);
    assert.deepEqual(result.calls[0], {
      op: 'editLine',
      args: { line: 2, text: '对比两版画面，挑出最好的一镜。', target: 'subtitle' }
    });
    assert.equal(result.calls[1].op, 'narration');
    assert.equal(result.calls[1].args.action, 'generate');
    assert.equal(result.calls[1].args.engine, 'kokoro');
    assert.equal(result.calls[1].args.voice, '5');
    assert.deepEqual(result.calls[1].args.cues, [
      { start: 0.5, end: 3.5, text: '一个好故事，从这里开场。' },
      { start: 4.0, end: 7.2, text: '对比两个版本，挑出最好的镜头。' }
    ]);
  } finally {
    await page.close();
  }
});

test('V1 画面可直接拖动未选中片段换位置，落点按接缝对齐，单击仍正常选中', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-drag-reorder-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1080, height: 640 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('studio-timeline.js')}<style>${source('style.css')}\n${source('studio.css')}</style><main></main>`);
    const result = await page.evaluate(`(async () => {
      const { createStudioTimeline } = await import('${moduleSpec('studio-timeline.js')}');
      const moves = [], selects = [];
      const assets = Array.from({ length: 6 }, (_, i) => ({
        id: 'v' + (i + 1), name: '0' + (i + 1) + '.mp4', kind: 'video', duration: 4, hasAudio: false
      }));
      const plan = { clips: assets.map(a => ({ id: a.id, start: 0, end: 4, speed: 1, volume: 1 })) };
      const tl = createStudioTimeline({
        state: { revision: 1, assets, plan },
        url: id => '/media/' + id,
        active: 0,
        playhead: 0,
        running: false,
        onSelectClip: idx => selects.push(idx),
        onMove: (from, to) => moves.push([from, to])
      });
      document.querySelector('main').append(tl.el);
      await new Promise(r => setTimeout(r, 40));
      const canvas = tl.el.querySelector('canvas');
      const rect = canvas.getBoundingClientRect();
      const xOf = sec => rect.left + 14 + sec * ((rect.width - 28) / 24);
      const yClip = rect.top + 60;
      const drag = (fromSec, toSec) => {
        canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: xOf(fromSec), clientY: yClip }));
        if (Math.abs(toSec - fromSec) > 0.01) {
          canvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: xOf(toSec), clientY: yClip }));
        }
        const cursorDuring = canvas.dataset.cursor;
        canvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, clientX: xOf(toSec), clientY: yClip }));
        return cursorDuring;
      };

      // 1) 未选中的第 4 段(12–16s, index 3) 直接向右拖到第 5 段后半(19s)，应落到第 5 和第 6 段之间 -> move(3, 4)
      const c1 = drag(14, 19);
      // 2) 未选中的第 5 段(16–20s, index 4) 向左拖到第 2 段前半(5s)，应落到第 2 段前面 -> move(4, 1)
      const c2 = drag(18, 5);
      // 3) 单击未选中的第 3 段(8–12s, index 2) 不拖动 -> select(2)
      drag(10, 10);

      return { c1, c2, moves, selects };
    })()`, { awaitPromise: true });

    assert.equal(result.c1, 'grabbing');
    assert.equal(result.c2, 'grabbing');
    assert.deepEqual(result.moves, [[3, 4], [4, 1]]);
    assert.deepEqual(result.selects, [2]);
  } finally {
    await page.close();
  }
});

test('Studio 播放器实时预览整体色调、运镜关键帧、视觉特效、曲线变速、淡入淡出与入场转场', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-live-fx-'));
  t.after(() => removeDirWithRetry(dir));
  const page = await pageSession(dir, { width: 1360, height: 820 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('edit-project.js', 'stage-preview-fx.js')}<style>${source('style.css')}\n${source('studio.css')}</style><main class="vs-shell"></main>`);
    const result = await page.evaluate(`(async () => {
      const fxMod = await import('${moduleSpec('stage-preview-fx.js')}');
      const { editProject } = await import('${moduleSpec('edit-project.js')}');

      // 1) Pure math assertions on stage-preview-fx
      const fadeHalf = fxMod.evaluateAudioFadeGain({ fadeIn: 1, fadeOut: 1 }, 0.5, 4);
      const fadeClamped = fxMod.evaluateAudioFadeGain({ fadeIn: 3, fadeOut: 3 }, 1, 2);
      const curveClip = {
        id: 'v1', start: 0, end: 4, speed: 1,
        speedCurve: { preset: 'hero_time', points: [{ pos: 0, speed: 2.6 }, { pos: 0.28, speed: 0.35 }, { pos: 0.72, speed: 0.35 }, { pos: 1, speed: 2.4 }] }
      };
      const pbStart = fxMod.evaluateClipPlayback(curveClip, 0.05);
      const pbMid = fxMod.evaluateClipPlayback(curveClip, 2.5);
      const allTransitions = ['fade','fadeblack','fadewhite','dissolve','wipeleft','wiperight','wipeup','wipedown','slideleft','slideright','smoothleft','smoothright','zoomin','circleopen','circleclose','radial','pixelize','diagtl','hblur'];
      const trOk = allTransitions.every(type => fxMod.evaluateTransitionFrame({ type, duration: 0.5 }, 0.5)?.type === type);

      // 2) End-to-end live stage DOM preview without FFmpeg render
      const svgA = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#1e3a8a"/></svg>');
      const svgB = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#991b1b"/></svg>');
      let state = {
        projectId: 'p-live',
        revision: 1,
        assets: [
          { id: 'img-a', kind: 'image', name: '01-图A.png', duration: 4, width: 320, height: 180 },
          { id: 'img-b', kind: 'image', name: '02-图B.png', duration: 4, width: 320, height: 180 }
        ],
        plan: {
          ratio: '16:9',
          grade: 'teal_orange',
          clips: [
            { id: 'img-a', start: 0, end: 4, speed: 1, volume: 1, cameraMotion: 'ken_burns', vfx: [{ type: 'letterbox', intensity: 0.55 }, { type: 'bw_contrast', intensity: 0.8 }] },
            { id: 'img-b', start: 0, end: 4, speed: 1, volume: 1, transitionIn: { type: 'smoothleft', duration: 0.8 }, cameraMotion: 'zoom_in' }
          ]
        },
        outputs: []
      };
      const origFetch = window.fetch.bind(window);
      window.fetch = async (u, init) => {
        const s = String(u);
        if (s.startsWith('/api/projects/p-live/edit')) {
          if (init?.method === 'POST') {
            const body = JSON.parse(init.body || '{}');
            if (body.cutPlan?.op === 'captions') return new Response(JSON.stringify({ cues: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          return new Response(JSON.stringify(state), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (s.includes('img-a')) return new Response(svgA, { status: 200, headers: { 'content-type': 'image/svg+xml' } });
        if (s.includes('img-b')) return new Response(svgB, { status: 200, headers: { 'content-type': 'image/svg+xml' } });
        return origFetch(u, init);
      };

      const mount = document.querySelector('main');
      const view = await editProject({ projectId: 'p-live', title: '实时预览测试', mode: 'edit' });
      mount.append(view);
      await new Promise(r => setTimeout(r, 60));

      const stage = mount.querySelector('.vs-stage-box');
      const primary = stage.querySelector('.vs-stage-primary');
      const transOut = stage.querySelector('.vs-stage-trans-out');
      const lbTop = stage.querySelector('.vs-stage-fx-letterbox.is-top');
      const tint = stage.querySelector('.vs-stage-fx-tint');
      const scrub = mount.querySelector('.vs-transport-scrub');

      // Clip 1 at t=0: grade + ken_burns + letterbox + bw_contrast
      const t0 = {
        grade: stage.dataset.fxGrade,
        camera: stage.dataset.fxCamera,
        vfx: stage.dataset.fxVfx,
        transform: primary.style.transform,
        filter: primary.style.filter,
        lbHidden: lbTop.hidden,
        lbHeight: lbTop.style.height,
        tintHidden: tint.hidden,
        transHidden: transOut.hidden
      };

      // Scrub to t=2.0 inside Clip 1: cameraMotion transform should change smoothly
      scrub.value = '2';
      scrub.dispatchEvent(new Event('input', { bubbles: true }));
      const t2Transform = primary.style.transform;

      // Scrub into transition overlap window of Clip 2: clip 2 starts at 4 - 0.8 = 3.2, midpoint is 3.6
      scrub.value = '3.6';
      scrub.dispatchEvent(new Event('input', { bubbles: true }));
      const tTrans = {
        fxTransition: stage.dataset.fxTransition,
        transHidden: transOut.hidden,
        transOutTransform: transOut.style.transform,
        primaryTransform: primary.style.transform,
        lbHidden: lbTop.hidden
      };

      // Scrub after transition (t=5.0): outgoing layer hides again
      scrub.value = '5';
      scrub.dispatchEvent(new Event('input', { bubbles: true }));
      const tAfter = {
        fxTransition: stage.dataset.fxTransition,
        transHidden: transOut.hidden,
        camera: stage.dataset.fxCamera
      };

      return { fadeHalf, fadeClamped, pbStart, pbMid, trOk, t0, t2Transform, tTrans, tAfter };
    })()`, { awaitPromise: true });

    assert.equal(result.fadeHalf, 0.5);
    assert.equal(result.fadeClamped, 1);
    assert.ok(result.pbStart.instantSpeed > 1.8, 'hero_time 开头应高速切入');
    assert.ok(result.pbMid.instantSpeed < 0.6, 'hero_time 中段应进入超级慢放');
    assert.equal(result.trOk, true, '19 种转场均应可实时求值');

    assert.equal(result.t0.grade, 'teal_orange');
    assert.equal(result.t0.camera, 'ken_burns');
    assert.match(result.t0.vfx, /letterbox/);
    assert.match(result.t0.vfx, /bw_contrast/);
    assert.match(result.t0.filter, /grayscale\(1\)/);
    assert.equal(result.t0.lbHidden, false);
    assert.ok(parseFloat(result.t0.lbHeight) >= 10);
    assert.equal(result.t0.tintHidden, false);
    assert.equal(result.t0.transHidden, true);

    assert.notEqual(result.t2Transform, result.t0.transform, '运镜关键帧应随播放头实时变化');

    assert.equal(result.tTrans.fxTransition, 'smoothleft');
    assert.equal(result.tTrans.transHidden, false, '交叠区内应实时显示退场画面');
    assert.match(result.tTrans.transOutTransform, /translate3d\(-/);
    assert.match(result.tTrans.primaryTransform, /translate3d\(/);
    assert.equal(result.tTrans.lbHidden, true);

    assert.equal(result.tAfter.fxTransition, 'none');
    assert.equal(result.tAfter.transHidden, true);
    assert.equal(result.tAfter.camera, 'zoom_in');
  } finally {
    await page.close();
  }
});

test('选择入场转场、运镜关键帧、动态特效后自动跳到起始位置播放试看，静态特效仅就地定位', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-auto-preview-'));
  t.after(() => removeDirWithRetry(dir));
  const page = await pageSession(dir, { width: 1360, height: 820 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('edit-project.js', 'stage-preview-fx.js')}<style>${source('style.css')}\n${source('studio.css')}</style><main class="vs-shell"></main>`);
    const result = await page.evaluate(`(async () => {
      const fxMod = await import('${moduleSpec('stage-preview-fx.js')}');
      const { editProject } = await import('${moduleSpec('edit-project.js')}');

      // 1) Pure window calculation checks
      const mockLayout = {
        total: 7.4,
        rows: [
          { index: 0, from: 0, to: 4, duration: 4, clip: { id: 'a' } },
          { index: 1, from: 3.4, to: 7.4, duration: 4, transitionOverlapIn: 0.6, clip: { id: 'b', transitionIn: { type: 'zoomin', duration: 0.6 }, fadeIn: 0.8, fadeOut: 1.0 } }
        ]
      };
      const wins = {
        transition: fxMod.computeEffectPreviewWindow(mockLayout, 1, { kind: 'transition' }),
        camera: fxMod.computeEffectPreviewWindow(mockLayout, 1, { kind: 'camera' }),
        speedCurve: fxMod.computeEffectPreviewWindow(mockLayout, 1, { kind: 'speedCurve' }),
        vfxDynamic: fxMod.computeEffectPreviewWindow(mockLayout, 1, { kind: 'vfx', vfxType: 'flash_white' }),
        vfxBlurOut: fxMod.computeEffectPreviewWindow(mockLayout, 1, { kind: 'vfx', vfxType: 'blur_out' }),
        vfxStatic: fxMod.computeEffectPreviewWindow(mockLayout, 1, { kind: 'vfx', vfxType: 'letterbox' }, 0.5),
        fadeIn: fxMod.computeEffectPreviewWindow(mockLayout, 1, { kind: 'fadeIn', value: 0.8 }),
        fadeOut: fxMod.computeEffectPreviewWindow(mockLayout, 1, { kind: 'fadeOut', value: 1.0 })
      };

      // 2) Live inspector selection auto-seeks & auto-plays
      const svgA = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#1e3a8a"/></svg>';
      const svgB = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#991b1b"/></svg>';
      let state = {
        projectId: 'p-auto',
        revision: 1,
        assets: [
          { id: 'img-a', kind: 'image', name: '01-图A.png', duration: 4, width: 320, height: 180 },
          { id: 'img-b', kind: 'image', name: '02-图B.png', duration: 4, width: 320, height: 180 },
          { id: 'sub-1', kind: 'subtitle', name: '字幕.srt', count: 2 }
        ],
        plan: {
          ratio: '16:9',
          subtitle: 'sub-1',
          subtitleMode: 'fixed',
          clips: [
            { id: 'img-a', start: 0, end: 4, speed: 1, volume: 1 },
            { id: 'img-b', start: 0, end: 4, speed: 1, volume: 1 }
          ]
        },
        outputs: []
      };
      const origFetch = window.fetch.bind(window);
      window.fetch = async (u, init) => {
        const s = String(u);
        if (s.startsWith('/api/projects/p-auto/edit')) {
          if (init?.method === 'POST') {
            const body = JSON.parse(init.body || '{}');
            if (body.cutPlan?.op === 'captions') {
              await new Promise(r => setTimeout(r, 25));
              return new Response(JSON.stringify({ cues: [{ start: 0.2, end: 3.5, text: '第一句字幕' }, { start: 3.8, end: 7.0, text: '第二句字幕' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
            }
            if (body.cutPlan?.op === 'patch') {
              for (const ch of body.cutPlan.changes || []) {
                if (ch.op === 'set') {
                  const target = state.plan.clips[ch.clip - 1];
                  for (const [k, v] of Object.entries(ch)) {
                    if (k === 'op' || k === 'clip') continue;
                    if (v === null) delete target[k];
                    else target[k] = v;
                  }
                }
              }
              state = { ...state, revision: state.revision + 1 };
            }
          }
          return new Response(JSON.stringify(state), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (s.includes('img-a')) return new Response(svgA, { status: 200, headers: { 'content-type': 'image/svg+xml' } });
        if (s.includes('img-b')) return new Response(svgB, { status: 200, headers: { 'content-type': 'image/svg+xml' } });
        return origFetch(u, init);
      };

      const mount = document.querySelector('main');
      const view = await editProject({ projectId: 'p-auto', title: '自动试看测试', mode: 'edit' });
      mount.append(view);
      await new Promise(r => setTimeout(r, 50));

      // Switch to clip 2 by clicking "下一段"
      mount.querySelector('[title="下一段"]').click();
      await new Promise(r => setTimeout(r, 40));

      // Move playhead far into clip 2 (t = 6.5) before selecting transitionIn
      const scrub = mount.querySelector('.vs-transport-scrub');
      scrub.value = '6.5';
      scrub.dispatchEvent(new Event('input', { bubbles: true }));
      scrub.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 20));

      const findSelectByLabel = labelText => {
        for (const label of mount.querySelectorAll('.vs-insp-form label')) {
          if (label.textContent.includes(labelText)) return label.querySelector('select');
        }
        return null;
      };

      // Pick transitionIn = 'fadewhite' on clip 2 -> should auto-seek near pre-roll (3.65 - 0.35 = 3.3) and start playing
      const trSel = findSelectByLabel('入场转场');
      trSel.value = 'fadewhite';
      trSel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 80));
      const tStart = Number(mount.querySelector('.vs-transport-scrub').value);
      const playingRightAfter = mount.querySelector('.vs-play-btn svg path')?.getAttribute('d') || '';
      await new Promise(r => setTimeout(r, 180));
      const tMoved = Number(mount.querySelector('.vs-transport-scrub').value);
      const inspTitle = mount.querySelector('.vs-insp-head strong')?.textContent || '';

      // Pick cameraMotion = 'zoom_in' -> should jump to clip 2 start (3.65) and play forward
      const camSel = findSelectByLabel('运镜关键帧');
      camSel.value = 'zoom_in';
      camSel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 70));
      const camT1 = Number(mount.querySelector('.vs-transport-scrub').value);
      await new Promise(r => setTimeout(r, 160));
      const camT2 = Number(mount.querySelector('.vs-transport-scrub').value);

      return { wins, tStart, tMoved, playingRightAfter, inspTitle, camT1, camT2 };
    })()`, { awaitPromise: true });

    assert.equal(result.wins.transition.play, true);
    assert.ok(result.wins.transition.start < 3.4, '转场试看应带预卷');
    assert.ok(result.wins.transition.stopAt > 4.0, '转场试看应播过交叠区');
    assert.equal(result.wins.camera.start, 3.4);
    assert.equal(result.wins.camera.play, true);
    assert.equal(result.wins.speedCurve.play, true);
    assert.equal(result.wins.vfxDynamic.play, true);
    assert.equal(result.wins.vfxBlurOut.play, true);
    assert.ok(result.wins.vfxBlurOut.start >= 6.0);
    assert.equal(result.wins.vfxStatic.play, false);
    assert.equal(result.wins.vfxStatic.start, 3.4);
    assert.equal(result.wins.fadeIn.play, true);
    assert.equal(result.wins.fadeOut.play, true);

    assert.ok(result.tStart >= 3.2 && result.tStart < 4.0, `选转场后应跳到转场预卷位置，实际 ${result.tStart}`);
    assert.ok(result.tMoved > result.tStart + 0.05, `选转场后应自动播放推进，${result.tStart} -> ${result.tMoved}`);
    assert.match(result.inspTitle, /第 2 段/, '预卷播放期间应保持选中第 2 段检查器');
    assert.ok(result.camT1 >= 3.55 && result.camT1 < 4.2, `选运镜后应跳到第 2 段起点，实际 ${result.camT1}`);
    assert.ok(result.camT2 > result.camT1 + 0.05, `选运镜后应自动播放推进，${result.camT1} -> ${result.camT2}`);
  } finally {
    await page.close();
  }
});

test('全局资源库分批显示卡片：先出第一批，滚到接近末尾再加下一批，没有滚动监听时可点按钮加载', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-library-grid-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1000, height: 800 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('library-grid.js')}<style>${source('style.css')}</style><main></main>`);
    const result = await page.evaluate(`(async () => {
      const { libraryGrid, LIBRARY_BATCH } = await import('${moduleSpec('library-grid.js')}');
      const main = document.querySelector('main');
      const settle = () => new Promise(done => setTimeout(done, 250));
      const mount = (total, height, initial = 0) => {
        const built = [];
        const makers = Array.from({ length: total }, (_, i) => () => {
          built.push(i);
          const card = document.createElement('article');
          card.className = 'library-item';
          card.style.height = height + 'px';
          return card;
        });
        const reported = [];
        const node = libraryGrid(makers, initial, n => reported.push(n));
        main.replaceChildren(node);
        scrollTo(0, 0);
        return { built, reported, node, read: () => ({
          cards: node.querySelectorAll('.library-item').length,
          built: built.length,
          inOrder: built.every((value, i) => value === i),
          status: node.querySelector('.library-more span')?.textContent ?? null,
          button: !!node.querySelector('.library-more button')
        }) };
      };
      const toEnd = async list => { list.node.querySelector('.library-item:last-child').scrollIntoView({ block: 'end' }); await settle(); };

      const long = mount(60, 300);
      await settle();
      const opened = long.read();
      await toEnd(long);
      const second = long.read();
      await toEnd(long);
      const third = long.read();

      const short = mount(10, 300);
      await settle();
      const few = { ...short.read(), footer: !!short.node.querySelector('.library-more'), isGrid: short.node.classList.contains('library-grid') };

      const tall = mount(60, 20);
      await settle(); await settle(); await settle();
      const fillsWindow = tall.read();

      const resumed = mount(60, 300, 48);
      await settle();
      const kept = resumed.read();

      const Observer = window.IntersectionObserver;
      window.IntersectionObserver = undefined;
      const manual = mount(60, 20);
      await settle();
      const beforeClick = manual.read();
      manual.node.querySelector('.library-more button').click();
      const afterClick = manual.read();
      window.IntersectionObserver = Observer;

      return { batch: LIBRARY_BATCH, opened, second, third, reported: long.reported, few, fillsWindow, kept, beforeClick, afterClick };
    })()`, { awaitPromise: true });
    assert.equal(result.batch, 24);
    assert.deepEqual(result.opened, { cards: 24, built: 24, inOrder: true, status: '已显示 24 / 60', button: true }, '打开时只生成第一批卡片');
    assert.deepEqual(result.second, { cards: 48, built: 48, inOrder: true, status: '已显示 48 / 60', button: true }, '滚到末尾加一批');
    assert.deepEqual(result.third, { cards: 60, built: 60, inOrder: true, status: '已显示 60 / 60', button: false }, '加载完后不再有按钮');
    assert.deepEqual(result.reported, [24, 48, 60]);
    assert.deepEqual(result.few, { cards: 10, built: 10, inOrder: true, status: null, button: false, footer: false, isGrid: true }, '不足一批时没有页脚');
    assert.equal(result.fillsWindow.cards, 60, '窗口比第一批高时继续加载到填满');
    assert.deepEqual(result.kept, { cards: 48, built: 48, inOrder: true, status: '已显示 48 / 60', button: true }, '重绘后保留已加载的数量');
    assert.equal(result.beforeClick.cards, 24);
    assert.deepEqual(result.afterClick, { cards: 48, built: 48, inOrder: true, status: '已显示 48 / 60', button: true }, '点按钮加载下一批');
  } finally {
    await page.close();
  }
});

test('320px 试片弹窗隐藏片名和变更信息，未完整播放只能作为演练',async t=>{
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir=mkdtempSync(join(tmpdir(),'ob-screening-'));
  t.after(()=>removeDirWithRetry(dir));
  const page=await pageSession(dir,{width:320,height:760});
  try {
    await page.setHtml('<!doctype html>'+importMapTag('craft-trials.js')+'<style>'+source('style.css')+source('production-ui.css')+'</style>');
    const result=await page.evaluate(`(async()=>{
      try {
        const {openCraftTrials}=await import('ob/craft-trials.js');
        const versions=[{mode:'preview',number:20,id:'orig'},{mode:'final',number:61,id:'variant'}];
        let ballot;
        const item={id:'K11',rev:1,title:'交接动作',question:'谁接过票？'};
        window.fetch=async(url,opts)=>{
          if (url.endsWith('/start')) return Response.json({id:'random',question:item.question,items:[{label:'A'},{label:'B'}]});
          if (url.endsWith('/submit')) {
            ballot=JSON.parse(opts.body);
            return Response.json({...ballot,created:new Date().toISOString(),versions,variant:'B',outcome:'tie',craftId:item.id,rev:1,title:item.title});
          }
          return Response.json({catalog:[item],records:[],report:{groups:[]}});
        };
        await openCraftTrials('project',1,versions,'orig');
        const d=document.querySelector('dialog.craft-trial');
        const setupWidth=d.scrollWidth-d.clientWidth;
        d.querySelector('input').value='仅延长交接';
        d.querySelector('form').requestSubmit();
        await new Promise(resolve=>setTimeout(resolve,30));
        const hidden=!/V20|V61|延长交接|交接动作|orig|variant|K11/.test(d.innerHTML);
        const blindWidth=d.scrollWidth-d.clientWidth;
        const disabled=d.querySelector('input[type=checkbox]').disabled;
        const videos=d.querySelectorAll('video').length;
        d.querySelector('select').value='tie';
        d.querySelector('textarea').value='看不出区别';
        d.querySelector('form').requestSubmit();
        await new Promise(resolve=>setTimeout(resolve,30));
        const shown=d.textContent.includes('V20')&&d.textContent.includes('V61');
        d.close();
        return {setupWidth,blindWidth,hidden,disabled,videos,shown,ballot};
      } catch(e) {return {error:e.message};}
    })()`,{awaitPromise:true});
    assert.deepEqual(result,{setupWidth:0,blindWidth:0,hidden:true,disabled:true,videos:2,shown:true,
      ballot:{id:'random',sample:'rehearsal',choice:'tie',quote:'看不出区别',full:false}});
  } finally { await page.close(); }
});
