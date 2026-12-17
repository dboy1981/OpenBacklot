import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveLocale, messageFormatter, languages } from '../apps/workbench/i18n.js?unit';

const readCatalog = lang => JSON.parse(fs.readFileSync(new URL('../apps/workbench/locales/' + lang + '.json', import.meta.url)));
const translated = Object.keys(languages).filter(language => language !== 'zh-CN');

test('工作台语言取手动设置或浏览器中首个支持的语言，识别简繁变体', () => {
  assert.equal(resolveLocale('ko', ['zh-CN']), 'ko');
  for (const tag of ['zh-TW', 'zh-HK', 'zh-MO', 'zh_Hant_HK']) assert.equal(resolveLocale('auto', [tag]), 'zh-TW');
  for (const tag of ['zh', 'zh-Hans-TW', 'zh-SG', 'zh-CN']) assert.equal(resolveLocale('auto', [tag]), 'zh-CN');
  assert.equal(resolveLocale('auto', ['de-DE', 'ja-JP', 'ko']), 'ja');
  assert.equal(resolveLocale('toString', ['ko-KR']), 'ko');
  assert.equal(resolveLocale('unknown', ['fr']), 'en');
});

test('本地化只处理界面模板，允许调整语序，不改动用户原文', () => {
  const t = messageFormatter({ '第 {0} 集 {1}': '{1} · Episode {0}', '删除': 'Delete' });
  const title = '删除 · $& {0} <img> ${unsafe}';
  assert.equal(t`第 ${3} 集 ${title}`, title + ' · Episode 3');
  assert.equal(t`第 ${1} 集 ${'删除'}`, '删除 · Episode 1');
  assert.equal(t(' 删除 '), ' Delete ');
  assert.equal(t`未收录 ${title}`, '未收录 ' + title);
  assert.equal(t('constructor'), 'constructor');
});

test('控制台和 Studio 共用语言包，文案非空、键和插值参数一致', () => {
  const expected = Object.keys(readCatalog('en')).sort();
  const slots = text => (text.match(/\{\d+\}/g) || []).sort();
  for (const lang of translated) {
    const catalog = readCatalog(lang);
    assert.deepEqual(Object.keys(catalog).sort(), expected);
    for (const key of ['界面语言', '跟随浏览器', '视频 Studio', '剪掉 {0} 句', '开头裁掉 {0} 秒，素材区间 {1}–{2} 秒']) assert.ok(catalog[key], key);
    for (const [key, value] of Object.entries(catalog)) {
      assert.ok(typeof value === 'string' && value.trim(), lang + ': ' + key);
      assert.deepEqual(slots(value), slots(key), lang + ': ' + key);
    }
  }
});

test('切换时保留正在编辑的作品与集数，禁用存储可降级，英文快捷指令仍能本地执行', async t => {
  const original = new Map();
  function install(key, value) {
    if (!original.has(key)) original.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true });
  }
  t.after(() => { for (const [key, desc] of original) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete globalThis[key];
  } });
  const store = new Map([['openbacklot.language', 'en']]);
  let reloads = 0, next;
  install('location', { protocol: 'http:', search: '?view=review', href: 'http://localhost/?view=review#/studio/drama/abc/3',
    reload: () => { reloads++; }, replace: url => { next = url.href; } });
  install('document', { documentElement: {} });
  install('localStorage', { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) });
  install('navigator', { languages: ['ja-JP'] });
  install('fetch', async url => { assert.equal(url, '/locales/en.json'); return Response.json(readCatalog('en')); });
  const { msg, changeLanguage, locale } = await import('../apps/workbench/i18n.js');
  assert.equal(locale, 'en');
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(msg('界面语言'), 'Language');
  const { planEpisodeDirection } = await import('../apps/workbench/episode-direction.js');
  const plan = { shots: [{ shotId: 'A', seq: 1, in: 0, out: 5 }] };
  const result = planEpisodeDirection({ plan, sources: [{ id: 'A', duration: 5 }],
    instruction: [msg('当前片段开头裁掉0.2秒'), msg('当前片段变速为1.2倍'), msg('整集自动混音')].join('；') });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.plan.shots[0].in, 0.2);
  assert.equal(result.plan.shots[0].speed, 1.2);
  assert.equal(result.plan.autoMix, true);
  assert.equal(plan.shots[0].in, 0);
  changeLanguage('ko');
  assert.equal(store.get('openbacklot.language'), 'ko');
  changeLanguage('auto');
  assert.equal(store.size, 0);
  changeLanguage('invalid');
  assert.equal(reloads, 2);
  install('localStorage', { setItem() { throw Error('blocked'); } });
  changeLanguage('zh-TW');
  assert.equal(next, 'http://localhost/?view=review&lang=zh-TW#/studio/drama/abc/3');
  install('fetch', async () => new Response('', { status: 404 }));
  const fallback = await import('../apps/workbench/i18n.js?fallback');
  assert.equal(fallback.locale, 'zh-CN');
  assert.equal(fallback.msg('界面语言'), '界面语言');
});

test('本地服务按白名单提供语言资源，不向其他 JSON 开放路径', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-i18n-'));
  const { startService } = await import('../apps/service/server.js');
  const service = await startService({ home, port: 0 });
  t.after(async () => { await service.close(); fs.rmSync(home, { recursive: true, force: true }); });
  for (const file of ['i18n.js', 'service-labels.js', 'production-labels.js', 'production-progress.js']) assert.equal((await fetch(service.url + '/' + file)).status, 200);
  for (const lang of translated) {
    const response = await fetch(service.url + '/locales/' + lang + '.json');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/json/);
    assert.deepEqual(await response.json(), readCatalog(lang));
  }
  for (const file of ['en-US', 'package', 'unknown']) assert.equal((await fetch(service.url + '/locales/' + file + '.json')).status, 404);
});
