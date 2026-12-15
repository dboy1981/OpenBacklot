import test from 'node:test';
import assert from 'node:assert/strict';
import {timeBudget} from '../packages/production/time-budget.js';

const script = `【场景1】米灰影棚 · 日 · 内
△豆扣低着头，鞋跟连敲两下，双肩一高一低跟着弹动。
△两脚用脚跟、脚尖轮换着开合，膝盖屈伸，双肘跟着节拍向外弹。
△右脚从左脚前交叉点地，左脚贴地侧滑；反向再滑回来，宽裤腿荡开。
△豆扣甩臂带肩转向侧面，屈膝弹回正面，右手搭住帽檐，左脚尖点地。身体停住，腰间的橙色流苏晃了一下。`;
const shot = {
  seq: 1, duration: 15, scene: '米灰影棚', characters: ['豆扣'], line: '',
  action: '豆扣随鼓点敲两下鞋跟、交替弹肩，双脚跟尖开合，屈膝交叉向侧面滑出再滑回。甩臂转向侧面，回正后右手压帽檐，左脚尖点地，橙色流苏慢半拍垂下。',
  video_prompt: '全身全景，50mm中景深，固定机位一镜到底。豆扣居中，帽顶和鞋底始终留白。128BPM放克街舞，0至3.75秒屈膝点脚两下，双肩交替弹动；至7.5秒脚跟脚尖快速内外开合，手肘随拍外弹；至11.25秒前交叉步向侧滑出再滑回，裤管鼓荡；甩臂带肩侧转，弹回正面，14.53秒右手压帽檐、左脚尖点地定住，流苏晃落。'
};
const warnings = r => r.findings.filter(f => f.level === 'warn');

test('帽檐节拍：保留原始 4 秒、6 秒提示，镜头和场景分别给出连续 32 拍的依据', () => {
  const r = timeBudget(script, [shot], {runtime: {min: 15, max: 15, label: '15 秒'}, maxSeconds: 15});
  const [scene, single] = warnings(r);
  assert.equal(warnings(r).length, 2);
  assert.match(scene.text, /预算 6 秒/);
  assert.match(single.text, /大约只要 4 秒/);
  for (const f of [scene, single]) {
    assert.equal(f.resolution.kind, 'justified');
    assert.match(f.resolution.evidence, /128 BPM.*32 拍.*15 秒.*3.75、7.5、11.25、14.53 秒.*末拍定格/);
  }
});

test('给出拍数或连续动作区间均可核对，混合场中只解释有证据的镜头', () => {
  for (const video_prompt of ['128 BPM 街舞，连续跳 32 拍。', '128 BPM 街舞，连跳4个八拍，共15秒。', '128 BPM 街舞，0–7.5秒屈膝摆臂，7.5–15秒侧滑转身、定格。']) {
    const r = timeBudget(script, [{...shot, video_prompt}, {...shot, seq: 2, video_prompt: ''}]);
    assert.deepEqual(warnings(r).filter(f => f.resolution).map(f => f.seq), [1]);
  }
});

test('无节拍依据、断档、冲突、无动作、无末拍或缺少定格时不自动放行', () => {
  const p = shot.video_prompt;
  for (const video_prompt of [
    '', '128 BPM 街舞，15 秒。', '128 BPM 街舞，16 拍。', '街舞，32 拍。', '128 BPM 街舞，32 拍，时长 13 秒。', p.replace('128BPM', '120BPM'),
    p.replace('至7.5', '4.6875至7.5'), p.replace('至7.5', '2.8125至7.5'),
    p.replace('脚跟脚尖快速内外开合，手肘随拍外弹', '站在原地'), p.replace('定住', '抬头'),
    p.replace('甩臂带肩侧转，弹回正面，', ''), p.replace('14.53', '13.125'), p.replace('128BPM', '128BPM 共16拍'),
    p.replace('128BPM', '128BPM 后切换到120BPM'), p.slice(0, p.indexOf('甩臂'))
  ]) {
    const result = warnings(timeBudget(script, [{...shot, video_prompt}]));
    assert.equal(result.length, 2);
    assert.ok(result.every(f => !f.resolution), video_prompt);
  }
});

test('舞蹈证据不替代原稿指定段长、对白时长、单镜和整集上限', () => {
  const explicit = script.replace('\n', '\n△第一段｜帽檐节拍｜时长：5秒\n');
  const declared = timeBudget(explicit, [shot]);
  assert.equal(warnings(declared).find(f => f.where.includes('第一段')).resolution, undefined);
  const line = '请注意这里有大段对白'.repeat(10);
  const talk = timeBudget(script + '\n豆扣：' + line, [{...shot, line}]);
  assert.equal(talk.tight[0].text, '台词说不完');
  assert.ok(warnings(talk).every(f => !f.resolution));
  const over = timeBudget(script, [shot], {maxSeconds: 10, runtime: {min: 10, max: 10, label: '10 秒'}});
  assert.match(over.tight[0].text, /超过单镜上限/);
  assert.equal(over.episode.verdict, '偏长');
  assert.ok(warnings(over).every(f => !f.resolution));
});
