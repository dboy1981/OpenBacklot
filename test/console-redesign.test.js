import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startService } from '../apps/service/server.js';
import { preferences } from '../apps/workbench/dom.js';
import { posterOf, rememberStill } from '../apps/workbench/project-gallery.js';
import { studioPanes } from '../apps/workbench/studio-timeline.js';

test('工作台从同源静态服务载入各模块的主题、画廊及所有内置封面', async t => {
  const home = mkdtempSync(join(tmpdir(), 'ob-console-ui-'));
  const svc = await startService({ home, port: 0 });
  t.after(async () => { await svc.close(); rmSync(home, { recursive: true, force: true }); });
  const index = await (await fetch(svc.url)).text();
  for (const file of ['style.css', 'manage.css', 'production-ui.css', 'studio.css', 'motion-composer.css']) {
    assert.ok(index.includes('href="/' + file + '"'));
    const response = await fetch(svc.url + '/' + file);
    assert.match(response.headers.get('content-type'), /^text\/css/);
    assert.ok((await response.text()).includes('var(--'));
  }
  const module = await fetch(svc.url + '/project-gallery.js');
  assert.match(module.headers.get('content-type'), /javascript/);
  const art = await fetch(svc.url + '/posters.svg');
  assert.match(art.headers.get('content-type'), /image\/svg/);
  const svg = await art.text();
  const ids = new Set([...'abcdefghijkl'].map(posterOf));
  assert.equal(ids.size, 6);
  for (const id of ids) assert.ok(svg.includes('id="' + id + '"'));
  assert.doesNotMatch(svg, /<script|href="(?!#)/i);
});

test('作品画廊只记住本作品已启用且已采纳的首帧，取消采纳后回退', () => {
  const shot = (firstFrame, accepted) => ({ shotOptions: { firstFrame }, uses: { first_frame: { accepted } } });
  rememberStill('one', [shot(false, 'unused'), shot(true, null), shot(true, 'first'), shot(true, 'second')]);
  rememberStill('two', [shot(true, 'other')]);
  assert.equal(preferences.getItem('openbacklot.still.one'), 'first');
  rememberStill('one', [shot(true, null)]);
  assert.equal(preferences.getItem('openbacklot.still.one'), null);
  assert.equal(preferences.getItem('openbacklot.still.two'), 'other');
  rememberStill('two', []);
});

test('Studio 的专注预览保留原来的收起状态，手机上可以单独展开检查器', t => {
  const old = globalThis.window;
  t.after(() => { if (old) globalThis.window = old; else delete globalThis.window; });
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  const names = new Set();
  let escape;
  const panes = studioPanes({
    classList: { add: (...args) => args.forEach(x => names.add(x)), remove: (...args) => args.forEach(x => names.delete(x)), contains: x => names.has(x) },
    addEventListener: (key, handler) => { if (key === 'keydown') escape = handler; },
    querySelectorAll: () => []
  }, '镜头栏');
  assert.deepEqual([...names], ['vs-hide-left', 'vs-hide-right']);
  panes.reveal('right');
  names.add('vs-focus');
  escape({ key: 'Escape' });
  assert.deepEqual([...names], ['vs-hide-left']);
});
