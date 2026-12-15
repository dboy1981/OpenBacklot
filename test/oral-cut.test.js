import test from 'node:test';
import assert from 'node:assert/strict';
import { planOralCut } from '../packages/production/oral-cut.js';

const line = (start, end, text) => ({ start, end, text });
const src = (duration, segments = [], silences = [], id = 'a') => ({ id, duration, segments, silences });
const period = (start, end, sourceId = 'a') => ({ sourceId, start, end });

test('口播精剪按来源顺序压缩静音、去独立犹豫和重录，图文共用成片时间', () => {
  const raw = {
    sources: [
      src(8, [line(0, 1, '欢迎大家！'), line(1, 1.7, '今天我们…'), line(1.7, 3, '今天我们来讲'),
        line(3, 3.5, '嗯，'), line(5.5, 7.8, '蓝牙耳机的续航。')], [[3.5, 5.5]]),
      src(2, [line(0, 1, '看看充电盒')], [], 'b')
    ],
    images: [{ id: 'ear', label: '耳机' }, { id: 'blue', label: '蓝牙耳机，续航' }, { id: 'box', label: '充电盒' }]
  };
  const saved = structuredClone(raw);
  const result = planOralCut(raw);
  assert.deepEqual(raw, saved);
  assert.deepEqual(result.cuts.map(c => [c.sourceId, c.start, c.end]), [
    ['a', 1, 1.7], ['a', 3, 3.5], ['a', 3.68, 5.32]
  ]);
  assert.equal(result.duration, 7.16);
  assert.deepEqual(result.captions, [line(0, 1, '欢迎大家！'), line(1, 2.3, '今天我们来讲'),
    line(2.66, 4.96, '蓝牙耳机的续航。'), line(5.16, 6.16, '看看充电盒')]);
  assert.deepEqual(result.overlays, [
    { imageId: 'blue', start: 2.66, end: 5.16 }, { imageId: 'box', start: 5.16, end: 7.16 }
  ]);
  assert.deepEqual(result.keeps.at(-1), { ...period(0, 2, 'b'), outputStart: 5.16, outputEnd: 7.16 });
});

test('数字、否定、疑问后的回答、强调和句内口误只提示，不擅自删改', () => {
  const lines = ['今天售价300', '今天售价299', '不对，是299', '不可以退货', '不可以退货。',
    '你确定吗？', '嗯。', '真的真的！', '今天我们今天我们出发。', '那個'].map((text, i) => line(i, i + 0.6, text));
  const result = planOralCut({ sources: [src(10, lines)] });
  assert.equal(result.duration, 10);
  assert.deepEqual(result.captions, lines);
  assert.deepEqual(result.cuts, []);
  for (const start of [0, 2, 3, 6, 8, 9]) assert.ok(result.flags.some(f => f.start === start));
});

test('手动优先保护，前次重录不会因后次被指定删除而一并消失', () => {
  const sources = [src(8, [line(0, 1, '欢迎光临'), line(1, 2, '欢迎光临。'), line(2, 4, '今天介绍')], [[4, 7]])];
  const result = planOralCut({ sources, remove: [period(1, 2), period(4, 6)], protect: [period(5, 5.5)] });
  assert.deepEqual(result.cuts.map(c => [c.start, c.end]), [[1, 2], [4, 5], [5.5, 6.82]]);
  assert.deepEqual(result.captions, [line(0, 1, '欢迎光临'), line(1, 3, '今天介绍')]);
  const locked = planOralCut({ sources, protect: [period(0.3, 0.5), period(4, 7)] });
  assert.deepEqual(locked.cuts, []);
  const automatic = planOralCut({ sources });
  assert.deepEqual(automatic.captions, [line(0, 1, '欢迎光临。'), line(1, 3, '今天介绍')]);
});

test('静音横跨长句时保留字幕，手动切入句中时提示补细时码，插图同步调整', () => {
  const result = planOralCut({
    sources: [src(10, [line(0, 6, '开始和结束。'), line(6, 9, '先说错又改正。')], [{ start: 2, end: 5 }])],
    remove: [period(6, 7)], images: [{ id: 'a1' }],
    overlays: [{ ...period(1, 8), imageId: 'a1' }]
  });
  assert.deepEqual(result.captions, [line(0, 3.36, '开始和结束。')]);
  assert.equal(result.flags.length, 1);
  assert.match(result.flags[0].reason, /补字幕/);
  assert.deepEqual(result.overlays, [{ imageId: 'a1', start: 1, end: 4.36 }]);
});

test('无转写仅处理长静音，避免全静音和明显矛盾的时间戳', () => {
  const result = planOralCut({ sources: [
    src(6, [], [[0, 1], [2, 2.6], [4, 6]]), src(3, [], [[0, 3]], 'b'),
    src(3, [line(1, 2, '保留')], [[0.5, 2.5]], 'c')
  ] });
  assert.deepEqual(result.cuts.map(c => [c.start, c.end]), [[0, 0.82], [4.18, 6]]);
  assert.deepEqual(result.flags.map(f => f.sourceId), ['b', 'c']);
  assert.deepEqual(result.captions, [line(7.36, 8.36, '保留')]);
});

test('支持手动配图优先、禁用自动操作、整段剔除和有重叠的转写', () => {
  const sources = [src(1), src(6, [line(0, 2, '今天的耳机'), line(1.5, 2.5, '耳机的续航'), line(2.5, 3, '呃'), line(4.5, 6, '非常不错')], [[3, 4.5]], 'b')];
  const images = [{ id: 'box', label: '耳机' }, { id: 'case' }];
  const result = planOralCut({ sources, images, remove: [period(0, 1)],
    overlays: [{ ...period(0, 2.5, 'b'), imageId: 'case' }], options: { trimSilence: false, trimFillers: false } });
  assert.equal(result.duration, 6);
  assert.deepEqual(result.overlays, [{ imageId: 'case', start: 0, end: 2.5 }]);
  assert.equal(result.captions[1].start, 2);
  assert.equal(result.flags.length, 2);
  assert.deepEqual(planOralCut({ sources, images, options: { autoImages: false } }).overlays, []);
});

test('拒绝无效时间、未知素材、重叠和被剪掉的插图以及空结果', () => {
  const base = { sources: [src(5)], images: [{ id: 'p' }] };
  const pic = (start, end) => ({ ...period(start, end), imageId: 'p' });
  for (const extra of [
    { sources: [] }, { sources: [src(1), src(2)] }, { sources: [src(NaN)] },
    { remove: [period(0, Infinity)] }, { protect: [period(0, 2, 'unknown')] },
    { remove: [period(-2, 2)] }, { remove: [period(2, 2)] }, { remove: [period(0, 6)] },
    { remove: [period(0, 5)] }, { overlays: [pic(1, 3), pic(2, 4)] },
    { remove: [period(1, 3)], overlays: [pic(1, 2)] }, { overlays: [{ ...pic(1, 2), imageId: 'q' }] },
    { options: { minPause: 0.2 } }, { options: { trimRepeats: 'false' } }
  ]) assert.throws(() => planOralCut({ ...base, ...extra }), { code: 'INVALID' });
});

test('大量不等长切口的成片时间连续，源时间守恒到毫秒', () => {
  const remove = Array.from({ length: 1200 }, (_, i) => period(i + 0.112, i + 0.273 + (i % 8) / 1000));
  const result = planOralCut({ sources: [src(1200)], remove });
  let end = 0;
  for (const keep of result.keeps) {
    assert.equal(keep.outputStart, end);
    end = keep.outputEnd;
  }
  assert.equal(end, result.duration);
  assert.equal(end * 1000 + result.cuts.reduce((n, c) => n + Math.round(1000 * (c.end - c.start)), 0), 1200000);
});

test('重录中间夹了犹豫词可一并剪除，改口价格仍保留原声并报告', () => {
  const lines = ['大家好', '今天我们……', '嗯……', '今天我们来介绍一下这个产品，', '它的价格是三百……', '不对，是两百九十九元，']
    .map((text, i) => line(i, i + 1, text));
  lines[2].end = 2.8;
  const result = planOralCut({ sources: [src(6, lines)] });
  assert.deepEqual(result.captions.map(c => c.text), [lines[0], ...lines.slice(3)].map(c => c.text));
  assert.equal(result.flags[0].start, 5);
  assert.deepEqual(result.cuts.map(c => [c.start, c.end]), [[1, 2.8]]);
});

test('相邻两次说法有疑问或强调语气时，不把陈述句当作重录删除', () => {
  for (const mark of ['？', '！', '?', '!']) {
    const lines = [line(0, 1, '可以退款。'), line(1, 2, '可以退款' + mark)];
    const result = planOralCut({ sources: [src(2, lines)] });
    assert.deepEqual(result.cuts, []);
    assert.deepEqual(result.captions, lines);
    assert.match(result.flags[0].reason, /重录或强调/);
  }
});

test('静音与轻声说话矛盾时检查每一句，保留整段待核', () => {
  const lines = [line(0, 2, '可以退款。'), line(2, 4, '是无条件的。')];
  for (const gap of [[0.1, 3.9], [1.9, 3.6]]) {
    const result = planOralCut({ sources: [src(4, lines, [gap])] });
    assert.deepEqual(result.cuts, []);
    assert.deepEqual(result.captions, lines);
    assert.match(result.flags[0].reason, /静音/);
  }
});

test('两人接话保留重复句和回应，单人连续重录仍可剪掉',()=>{
  const said=(start,text,speaker)=>({...line(start,start+.6,text),speaker});
  const pair=[said(0,'欢迎光临','A'),said(1,'欢迎光临','B'),said(2,'嗯','A'),said(3,'今天出发','B')];
  assert.deepEqual(planOralCut({sources:[src(4,pair)]}).cuts,[]);
  pair[1].speaker='A';
  assert.ok(planOralCut({sources:[src(4,pair)]}).cuts.some(c=>c.start===0));
});
