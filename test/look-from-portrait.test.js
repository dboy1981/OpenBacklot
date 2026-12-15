import test from 'node:test';
import assert from 'node:assert/strict';
import { lookWords, boardReadiness, checkBoard } from '../packages/production/qc-rules.js';
import { inspectStage, uncheckedLooks } from '../packages/production/stage-kits.js';
import { characterDescription } from '../packages/production/schemas.js';

const pictured = new Set(['酋长', '阿烈']);

test('有定妆图的角色写了发色胡须或衣服款式会被认出来', () => {
  const shot = { characters: ['酋长', '族人'], video_prompt: '画面里只有酋长@图片1一个人，花白络腮胡，黑灰长发束在脑后，深褐兽皮披肩。酋长@图片1一点头。' };
  const hits = lookWords(shot, pictured);
  assert.ok(hits.some(h => h.includes('络腮胡')));
  assert.ok(hits.some(h => h.includes('长发')));
  assert.ok(hits.some(h => h.includes('披肩')));
});

test('动作里的头发和道具颜色不算外貌，没有定妆图的角色不拦', () => {
  assert.deepEqual(lookWords({ characters: ['阿烈'], video_prompt: '阿烈@图片1的头发被风吹乱，右手抓起颈间的白色骨哨，左手握着黑色石刀。' }, pictured), []);
  assert.deepEqual(lookWords({ characters: ['族人'], video_prompt: '族人穿灰色兽皮短衣站在远处。' }, pictured), []);
  assert.deepEqual(lookWords({ characters: ['酋长'], video_prompt: '酋长@图片1说{他是那个红色头发的人}。' }, pictured), []);
});

test('分镜检查对外貌词只提示、不拦', () => {
  const assets = [
    { type: 'character', name: '酋长', description: '外貌：男，50 岁', image_file: 'a.png' },
    { type: 'scene', name: '悬崖边', description: '岩台' },
  ];
  const shot = { seq: 1, duration: 3, scene: '悬崖边', characters: ['酋长'], action: '酋长点头', framing: '近景', camera: '固定', prop_refs: [], image_prompt: '酋长站在岩台上', video_prompt: '酋长@图片1花白络腮胡，沉稳地一点头。' };
  assert.ok(!boardReadiness([shot], assets).blockers.some(b => b.code === 'LOOK_WORDS'));
  const advisories = [];
  checkBoard([shot], assets, { advisories });
  assert.ok(advisories.some(a => /写了外貌/.test(a.message)));
  const clean = [];
  checkBoard([{ ...shot, video_prompt: '酋长@图片1沉稳地一点头。' }], assets, { advisories: clean });
  assert.ok(!clean.some(a => /写了外貌/.test(a.message)));
});

test('定妆照采纳后外貌文字没对过图会被提示，定妆照重做后要重新核对', () => {
  const base = { type: 'character', name: '酋长', description: '外貌：男，50 岁，方脸', image_file: 'a.png', image_media: 'm1' };
  assert.equal(uncheckedLooks([base]).length, 1);
  assert.equal(uncheckedLooks([{ ...base, look_from: 'm1' }]).length, 0);
  assert.equal(uncheckedLooks([{ ...base, look_from: 'm1', image_media: 'm2' }]).length, 1);
  assert.equal(uncheckedLooks([{ ...base, image_media: undefined }]).length, 0);
  const report = inspectStage('assets', { assets: [base, { type: 'scene', name: '悬崖边', description: '岩台' }, { type: 'style', name: '整体画风', description: '写实' }] });
  assert.ok(report.findings.some(f => f.id === 'A11'));
});

test('分项拼正文', () => {
  assert.match(characterDescription({ appearance: '男，中年', costume: '深褐羽毛披肩' }), /^外貌：男，中年\n锁定词：深褐羽毛披肩/);
});

test('保存设定库时保留 look_from', async () => {
  const { validate } = await import('../packages/production/schemas.js');
  const out = validate('assets', [
    { type: 'style', name: '整体画风', description: '写实' },
    { type: 'character', name: '酋长', appearance: '男，中年，方脸', costume: '深褐羽毛披肩', look_from: 'm1' },
    { type: 'scene', name: '悬崖边', description: '岩台' },
  ]);
  assert.equal(out.ok, true);
  assert.equal(out.value.find(a => a.name === '酋长').look_from, 'm1');
});
