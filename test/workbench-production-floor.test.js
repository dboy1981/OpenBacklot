import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { floorView } from '../apps/service/production-floor.js';

test('英文制作现场翻译服务端状态、镜头悬停提示、待办、订单及合成步骤，不改动快照', async t => {
  const catalog = readFileSync(new URL('../apps/workbench/locales/en.json', import.meta.url));
  const document = { documentElement: {}, createElement: () => ({
    children: [], append(...kids) { this.children.push(...kids); },
    addEventListener() {}, setAttribute(k, v) { this[k] = v; }
  }) };
  for (const [key, value] of Object.entries({ document, location: { protocol: 'http:', search: '?lang=en' },
    fetch: async () => new Response(catalog) })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else delete globalThis[key]; });
  }
  const { floorSection } = await import('../apps/workbench/production-floor.js');
  const read = el => typeof el === 'string' ? el : [el.title, el.alt, el.textContent, el['aria-label'], ...el.children.map(read)].filter(Boolean).join(' ');
  function display(data) {
    const floor = floorView({ projectId: 'p', episode: 3, ...data });
    const before = structuredClone(floor);
    const text = read(floorSection('p', floor, { episodes: [1, 2, 3] }));
    assert.deepEqual(floor, before);
    assert.doesNotMatch(text, /[\u3400-\u9fff]|undefined|\{\d+\}/);
    return text;
  }
  const approved = { id: 'v', kind: 'video', state: 'accepted', number: 1, created: '2026-02-01' };
  const shot = video => ({ id: 's', seq: 1, uses: { video: { versions: [], ...video } } });
  const shots = [shot({ accepted: 'v', versions: [approved] })];
  const ready = display({ shots, delivery: { slots: { final: { accepted: 'f', versions: [{ ...approved, id: 'f', upToDate: false }] } } } });
  assert.match(ready, /All shots ready/);
  assert.match(ready, /Video approved/);
  assert.match(display({ shots: [shot({ versions: [{ ...approved, state: 'candidate', submitted: true }] })] }), /Shot 1 · /);
  assert.match(display({ shots: [shot({ waiting: { reason: 'provider_unknown', message: '供应商结果待核对（任务 job-7）' },
    generations: [{ state: 'unknown' }] })], audit: { orders: { first: 1, retakes: 0, unknown: 1 } } }), /job-7/);
  assert.match(display({ shots: [shot({ waiting: { reason: 'waiting_config', message: '出片需要将本作品的材料发给 MCP mivo-tool（云端生成），尚未授权' } })] }), /mivo-tool/);
  assert.match(display({ shots, delivery: { slots: {}, renders: [{ mode: 'final', state: 'failed',
    error: { stepLabel: '检查 FFmpeg', message: '检查 FFmpeg：ENOENT' } }] } }), /ENOENT/);
});
