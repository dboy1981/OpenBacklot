import test from 'node:test';
import assert from 'node:assert/strict';

const track = { id: 'track-1', name: '节拍', url: '/api/scores/one.wav', bpm: 128, duration: 15 };
const another = { ...track, id: 'track-2', name: '慢调', url: '/api/scores/two.wav', bpm: 90, duration: 12.5 };
const initial = {
  suggestion: { style: 'funk', bpm: 128, duration: 15, hasDialogue: true },
  items: [track], selectedId: track.id, volume: 0.16
};

async function fixture(t, handler) {
  const old = globalThis.document;
  const nodes = [];
  globalThis.document = { createElement(tag) {
    const node = {
      tag, events: {}, children: [], value: '', hidden: false, disabled: false,
      append(child) { this.children.push(child); if (tag === 'select' && !this.value) this.value = child.value; },
      replaceChildren(...kids) { this.children = kids; },
      setAttribute(key, val) { this[key] = val; },
      addEventListener(key, fn) { this.events[key] = fn; },
      pause() {}, reportValidity() { return true; }
    };
    nodes.push(node);
    return node;
  } };
  t.after(() => { if (old) globalThis.document = old; else delete globalThis.document; });
  const { scorePanel } = await import('../apps/workbench/score-panel.js');
  const calls = [];
  scorePanel('id', 3, (path, opts) => {
    assert.equal(path, '/projects/id/score/3');
    if (opts) assert.equal(opts.method, 'POST');
    calls.push(opts?.body ?? null);
    return handler(opts?.body);
  });
  await new Promise(resolve => setImmediate(resolve));
  const find = tag => nodes.find(x => x.tag === tag);
  return {
    calls, nodes, audio: find('audio'), download: find('a'), controls: find('fieldset'),
    byName: name => nodes.find(x => x.name === name), button: text => nodes.find(x => x.textContent === text),
    history: nodes.find(x => x['aria-label'] === '试听版本'), volume: nodes.find(x => x.type === 'range'),
    submit: () => find('form').events.submit({ preventDefault() {} })
  };
}

test('本地配乐跟随分镜，生成期间拦截重复提交，试听和下载不替换本集选曲', async t => {
  const pending = Promise.withResolvers();
  const v = await fixture(t, body => body ? pending.promise : initial);
  assert.equal(v.audio.src, track.url);
  assert.equal(v.byName('bpm').placeholder, '自动 128');
  const task = v.submit();
  assert.equal(v.controls.disabled, true);
  await v.submit();
  assert.deepEqual(v.calls, [null, { mode: 'generate', style: 'auto' }]);
  pending.resolve({ ...initial, items: [another, track], item: another });
  await task;
  assert.equal(v.controls.disabled, false);
  assert.equal(v.audio.src, another.url);
  assert.equal(v.download.href, another.url);
  assert.match(v.download.download, /90BPM\.wav$/);
  assert.equal(v.history.value, another.id);
  assert.equal(v.button('取消使用').hidden, true);
  v.history.value = track.id;
  v.history.events.change();
  assert.equal(v.audio.src, track.url);
  assert.equal(v.button('取消使用').hidden, false);
  assert.equal(v.calls.length, 2);
});

test('可指定曲风速度时长，选用、保存音量和取消都校验原选择', async t => {
  const v = await fixture(t, body => !body ? { ...initial, items: [], selectedId: null }
    : { ...initial, items: [another], item: another, selectedId: body.id ?? null, volume: body.volume ?? 0.16 });
  assert.ok(v.button('生成试听'));
  v.byName('style').value = 'lofi';
  v.byName('bpm').value = '90';
  v.byName('duration').value = '12.5';
  await v.submit();
  v.volume.value = '24';
  v.volume.events.input();
  await v.button('用于本集').events.click();
  assert.equal(v.button('保存音量').disabled, true);
  assert.equal(v.volume.min, '2');
  v.volume.value = '2';
  v.volume.events.input();
  assert.equal(v.button('保存音量').disabled, false);
  await v.button('保存音量').events.click();
  await v.button('取消使用').events.click();
  assert.deepEqual(v.calls.slice(1), [
    { mode: 'generate', style: 'lofi', bpm: 90, duration: 12.5 },
    { mode: 'select', id: another.id, expectedSelectedId: null, volume: 0.24 },
    { mode: 'select', id: another.id, expectedSelectedId: another.id, volume: 0.02 },
    { mode: 'select', id: null, expectedSelectedId: another.id, volume: 0.02 }
  ]);
  assert.equal(v.audio.src, another.url);
  assert.ok(v.button('用于本集'));
});

test('有时间轴配乐或剪辑变化时明确提醒，选择冲突只刷新，不重发写操作', async t => {
  const v = await fixture(t, body => {
    if (body) throw new Error('本集选曲已变更');
    return { ...initial, stale: true, trackConflict: true };
  });
  assert.ok(v.nodes.some(x => /时间轴音乐优先.*重新配乐/.test(x.textContent)));
  await v.button('取消使用').events.click();
  assert.ok(v.nodes.some(x => /本集选曲已变更/.test(x.textContent)));
  assert.equal(v.button('刷新配乐列表').hidden, false);
  await v.button('刷新配乐列表').events.click();
  assert.deepEqual(v.calls.map(x => x?.mode), [undefined, 'select', undefined]);
  assert.equal(v.audio.src, track.url);
});
