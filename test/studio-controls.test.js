import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findChrome, pageSession, removeDirWithRetry } from '../packages/media/headless-page.js';

const source = name => readFileSync(join('apps/workbench', name), 'utf8');

// Use the real component and styles without a server, a project or a browser profile.
function moduleUrl(name) {
  const code = source(name)
    .replace("../../packages/media/web-motion-templates.js", () => moduleUrl("../../packages/media/web-motion-templates.js"))
    .replace(/from ['"]\.\/([\w-]+\.js)['"]/g, (_, dep) => 'from "' + moduleUrl(dep) + '"');
  return 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
}

test('Studio 窄栏文稿可横向阅读，跨搜索勾选后按原句编号确认剪辑', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-script-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1440, height: 780 });
  try {
    await page.setHtml(`<!doctype html><style>${source('style.css')}\n${source('studio.css')}</style>
      <main class="vs-shell"><aside class="vs-left-pane"><div class="vs-pane-scroll"></div></aside></main>`);
    const result = await page.evaluate(`(async () => {
      const { scriptPanel } = await import('${moduleUrl('edit-script.js')}');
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
      await page.setHtml('<!doctype html><style>' + ['style.css', 'studio.css', 'motion-composer.css'].map(source).join('\n') + '</style>');
      const result = await page.evaluate(`(async () => {
        const { openMotionComposer } = await import('${moduleUrl('motion-composer.js')}');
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
