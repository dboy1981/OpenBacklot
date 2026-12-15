import test from 'node:test';
import assert from 'node:assert/strict';
import { renderVideoPrompt, videoPromptFields } from '../packages/production/shot-prompt-template.js';
import { h3VideoPrompt, isH3Route, detectVideoModelFamily, compileVideoPrompt } from '../packages/production/model-prompt.js';

const references = [
  { name: 'Jack', role: 'portrait' }, { name: 'Jack', role: 'sheet' },
  { name: '酋长', role: 'portrait' }, { name: '酋长夫人', role: 'portrait' },
  { name: '悬崖边·崖沿纵深全景', role: 'scene' },
];
const body = [
  '【场景：悬崖边·太阳在左后上方】一场戏 2 个镜头，按顺序切换。',
  '【接入】酋长@图片3站在平台中央，酋长夫人@图片4在酋长@图片3身后；Jack@图片1 转身面向崖沿。',
  '镜头1【全景】0–2秒：Jack@图片1 走在最前领路。<碎石滚落声>',
  '镜头2【侧面中近景】2–4秒：酋长@图片3回头，只有酋长@图片3开口，用英语沉声问{Where’s the game?}。',
  '【落幅】酋长@图片3回头看着 Jack@图片1。',
  '无字幕，无配乐。',
].join('\n');
const shot = { framing: '全景', action: '酋长回头问 Jack', speaker: '酋长', line: 'Where’s the game?' };

test('只认 MiniMax H3 的路由', () => {
  assert.ok(isH3Route({ route: { capabilityId: 'video.minimax-h3' } }));
  assert.ok(!isH3Route({ route: { capabilityId: 'video.seedance-2.5' } }));
  assert.ok(!isH3Route(null));
});

test('H3：参考图逐张交代用途，角色名换成主体标签', () => {
  const out = h3VideoPrompt({ body, shot, references, sceneLock: '宽阔岩台，前方崖沿与深谷', extras: ['光线：太阳从左后上方斜照。'] });
  assert.match(out, /<Subject 1>: Jack, shown in <Picture 1>\./);
  assert.match(out, /<Picture 2>: a multi-view sheet of <Subject 1>/);
  assert.match(out, /<Subject 2>: 酋长, shown in <Picture 3>\./);
  assert.match(out, /<Subject 3>: 酋长夫人, shown in <Picture 4>\./);
  assert.match(out, /<Picture 5>: the location/);
  assert.match(out, /<Picture 5>: partially_preserved/);
  assert.ok(!/@图片/.test(out), out);
  // 酋长夫人 不会被当成 酋长 再加一个后缀
  assert.ok(!/<Subject 2>夫人/.test(out), out);
});

test('H3：切镜用单个时间点，台词进 <d>，音效不留尖括号，去掉否定句和落幅标签', () => {
  const out = h3VideoPrompt({ body, shot, references });
  assert.match(out, /\[Shot 1\] 全景。/);
  assert.match(out, /\[Shot 2\] At 00:02\.000, the camera cuts to: 侧面中近景。/);
  assert.match(out, /\(S1\) <d>\[English\] Where’s the game\?<\/d>/);
  assert.ok(!/<碎石滚落声>/.test(out));
  assert.match(out, /overall_soundscape: 碎石滚落声。/);
  assert.match(out, /non_diegetic_music: N\/A/);
  assert.ok(!/无字幕|无配乐|落幅/.test(out), out);
  assert.match(out, /Opening positions: <Subject 2>站在平台中央/);
});

test('H3：没有切点的单镜也能转', () => {
  const out = h3VideoPrompt({ body: '团团@图片1 竖起圆耳狂奔。没有台词。', shot: { framing: '中景' }, references: [{ name: '团团', role: 'portrait' }] });
  assert.match(out, /\[Shot 1\] 中景。<Subject 1> 竖起圆耳狂奔。/);
  assert.match(out, /Ambient sound only\./);
  assert.ok(!/没有台词/.test(out));
});

test('多模型路由识别覆盖 MiniMax H3 / Hailuo / Seedance / Kling / Wan / Veo / Vidu', () => {
  assert.equal(detectVideoModelFamily({ route: { capabilityId: 'video.minimax-h3' } }), 'minimax-h3');
  assert.equal(detectVideoModelFamily({ route: { capabilityId: 'video.hailuo-2.3' } }), 'hailuo');
  assert.equal(detectVideoModelFamily({ route: { capabilityId: 'video.seedance-2.0' } }), 'seedance');
  assert.equal(detectVideoModelFamily({ route: { capabilityId: 'video.kling-2.1' } }), 'kling');
  assert.equal(detectVideoModelFamily({ route: { capabilityId: 'video.wan-2.6' } }), 'wan');
  assert.equal(detectVideoModelFamily({ route: { capabilityId: 'video.veo-3' } }), 'veo');
  assert.equal(detectVideoModelFamily({ route: { capabilityId: 'video.vidu-q3' } }), 'vidu');
  assert.equal(detectVideoModelFamily({ route: { capabilityId: 'video.unknown-xyz' } }), null);
});

test('H3：动作戏注入方括号运镜标签，previous_reference 禁止复刻上镜静态起幅，返修保持六段式', () => {
  const combatRefs = [
    { name: '沈清砚', role: 'portrait' },
    { name: '黑刀匪首', role: 'portrait' },
    { name: '第 1 镜成片的最后一帧', role: 'staging' },
  ];
  const combatBody = '【场景：青石镇夜街·左侧火光】\n【接入】黑刀匪首@图片2高举重刀。\n镜头1【全景】0–4.5秒：沈清砚@图片1横剑架住劈落重刀迸出火花<刀剑铿锵相击声>。\n【落幅】沈清砚持剑立于街中。';
  const compiled = compileVideoPrompt(
    { route: { capabilityId: 'video.minimax-h3' } },
    {
      body: combatBody,
      shot: { framing: '全景', camera: '跟拍', first_frame_source: 'previous_reference', action: '沈清砚横剑挡刀' },
      references: combatRefs,
      repair: { name: '第 2 镜视频 v001', feedback: '确保刀剑实碰才迸火花，不复刻上镜静止姿势' },
    },
  );
  assert.equal(compiled.promptFormat, 'minimax-h3');
  assert.equal(compiled.keepStagingPropRefs, true);
  assert.match(compiled.prompt, /without holding or replaying the static pose of <Picture 3>/);
  assert.ok(!/Opening positions:/.test(compiled.prompt));
  assert.match(compiled.prompt, /\[Tracking shot, Shake\]/);
  assert.match(compiled.prompt, /Revision priorities: 确保刀剑实碰才迸火花，不复刻上镜静止姿势。/);
});

test('Seedance / Kling / Wan / Veo / Vidu / Hailuo 编译器各按模型规范输出', () => {
  const common = {
    body,
    shot: { ...shot, camera: '跟拍', duration: 4 },
    references,
    sceneLock: '宽阔岩台',
    extras: ['光线：太阳从左后上方斜照。'],
  };
  const sd = compileVideoPrompt({ route: { capabilityId: 'video.seedance-2.0' } }, common);
  assert.equal(sd.promptFormat, 'seedance');
  assert.match(sd.prompt, /参考锚定：@图片1=Jack/);
  assert.match(sd.prompt, /Shot 1 \[0s-2s\]/);
  assert.ok(!/【落幅】/.test(sd.prompt));

  const kl = compileVideoPrompt({ route: { capabilityId: 'video.kling-2.1' } }, common);
  assert.equal(kl.promptFormat, 'kling');
  assert.match(kl.prompt, /参考图：图1\(Jack\)/);
  assert.match(kl.prompt, /运镜：跟拍/);

  const wn = compileVideoPrompt({ route: { capabilityId: 'video.wan-2.6' } }, common);
  assert.equal(wn.promptFormat, 'wan');
  assert.deepEqual(wn.modelParams, { multi_shots: true });
  assert.match(wn.prompt, /Shot 1 \[0s-2s\]/);

  const veo = compileVideoPrompt({ route: { capabilityId: 'video.veo-3' } }, { ...common, firstFrame: { path: '/tmp/a.png' } });
  assert.equal(veo.promptFormat, 'veo');
  assert.match(veo.prompt, /Continue directly from the provided first frame/);
  assert.ok(!/@图片/.test(veo.prompt));

  const vidu = compileVideoPrompt({ route: { capabilityId: 'video.vidu-q3' } }, common);
  assert.equal(vidu.promptFormat, 'vidu');
  assert.match(vidu.prompt, /Beat 1 \(0s-2s/);

  const hailuo = compileVideoPrompt({ route: { capabilityId: 'video.hailuo-2.3' } }, common);
  assert.equal(hailuo.promptFormat, 'hailuo');
  assert.match(hailuo.prompt, /\[Tracking shot\]/);
});

const models = ['seedance-2.5', 'minimax-h3', 'hailuo-2.3', 'wan-2.6', 'kling-3', 'veo-3', 'vidu-q3'];
const compiledFor = (modelHint, body, options = {}) => compileVideoPrompt(
  { route: { modelHint } }, { body, shot: { framing: '近景', camera: '固定', duration: 4 }, ...options },
);

for (const model of models) {
  test(model + '：带镜号的单镜、模板和非标准栏目保留作者正文及原话', () => {
    const line = '这本书没有台词，怎么配音？';
    const { prompt, modelParams } = compiledFor(model, [
      '【Seedance提交稿】', '【场景：车站·暮色】', '【接入】她站在阶梯上。',
      '镜头1【近景】0–4秒：小雨捏住车票说{' + line + '}，松手。<钟声>',
      '【落幅】车票飘走。',
    ].join('\n'));
    for (const value of ['车站·暮色', '她站在阶梯上', '小雨捏住车票', line, '松手', '钟声']) {
      assert.ok(prompt.includes(value), prompt);
    }
    assert.doesNotMatch(prompt, /落幅|Seedance提交稿|说说“/u);
    assert.match(prompt, /松手[\s\S]*车票飘走/u);
    assert.equal(modelParams?.multi_shots, undefined);
    const values = Object.fromEntries(Object.keys(videoPromptFields).map(k => [k, videoPromptFields[k] + '的内容']));
    const rendered = compiledFor(model, renderVideoPrompt(values)).prompt;
    for (const value of Object.values(values)) assert.ok(rendered.includes(value), rendered);
    const quote = '没有字幕，无配乐，怎么拍【落幅】？';
    const custom = compiledFor(model, '【动作】她推开窗子。\n【台词】她问“' + quote + '”').prompt;
    assert.ok(custom.includes('她推开窗子。') && custom.includes(quote), custom);
  });

  test(model + '：保留段前站位及声音，不虚构时间码', () => {
    const { prompt } = compiledFor(model, [
      '【场景：海边】一场戏2个镜头', '【全场站位】奶奶靠窗，女孩坐在门口。',
      '镜头1【近景】女孩推开窗。', '镜头2【全景】渔船靠岸。',
      '【落幅】海风吹动发丝。', '【声音】汽笛声从左到右。', '【音频】海浪渐轻。',
    ].join('\n'));
    assert.match(prompt, /奶奶靠窗，女孩坐在门口[\s\S]*女孩推开窗[\s\S]*渔船靠岸/u);
    assert.match(prompt, /汽笛声从左到右[\s\S]*海浪渐轻/u);
    assert.doesNotMatch(prompt, /0s-0s|At 00:00\.000|undefined|NaN|落幅/u);
    assert.match(prompt, /渔船靠岸[\s\S]*海风吹动发丝/u);
  });
}

test('Seedance：精确保留小数切点、对白中的制作标记、单独的环境声与无对白要求', () => {
  const text = '镜头1【近景】0–2.25秒：她说{镜头2【全景】无配乐。}。\n镜头2【全景】2.25–4秒：窗外下雪。<路过的脚步声>';
  const { prompt } = compiledFor('seedance-2.5', text);
  assert.match(prompt, /Shot 1 \[0s-2\.25s\].*\{镜头2【全景】无配乐。\}/u);
  assert.match(prompt, /Shot 2 \[2\.25s-4s\].*窗外下雪。<路过的脚步声>/u);
  assert.doesNotMatch(prompt, /Shot 3/);
  assert.match(compiledFor('seedance-2.5', '【特写】她抬头。没有台词。').prompt, /她抬头。没有台词。/u);
});

test('导演稿中的落幅是最后一拍的可见结果，保留台词内标记，重复的镜尾只出现一次',()=>{
  const scenario = {framing:'全景',camera:'固定',micro_acting:'她抬眼',end_state:'右掌朝上收在胸前。'};
  for (const model of models) {
    const last=compiledFor(model,'镜头1【全景】0–2秒：他走来。\n镜头2【近景】2–4秒：他缩回右手。\n【落幅】右掌朝上收在胸前。',{shot:scenario}).prompt;
    assert.match(last,/他走来[\s\S]*他缩回右手[\s\S]*右掌朝上收在胸前/u);
    assert.equal(last.split('右掌朝上收在胸前').length,2);
    const fallback=compiledFor(model,'他缩回右手。',{shot:scenario}).prompt;
    assert.match(fallback,/右掌朝上收在胸前/u);
    const identical=compiledFor(model,'他缩回右手，右掌朝上收在胸前。\n【落幅】右掌朝上收在胸前。',{shot:scenario}).prompt;
    assert.equal(identical.split('右掌朝上收在胸前').length,2);
  }
  const sd=compiledFor('seedance-2.5','全景，固定，他缩回右手。',{shot:scenario,extras:['微表情：对方抬眼。']}).prompt;
  assert.equal(sd.split('微表情：').length,2);
  assert.equal(sd.split('固定').length,2);
  assert.doesNotMatch(sd,/。。/u);
});

test('七类模型返修保留后续行的故障证据与时间，避免把审片实录当成指令',()=>{
  for(const model of models){
    const feedback='保留车票特写\n实见动作：人走过窗边；实听台词：再见；实际镜尾：车票消失\n第3秒手部穿模\n第3秒手部穿模\n[4–5秒] 车票要留在窗台';
    const {prompt}=compiledFor(model,'林夏放下车票。',{repair:{feedback}});
    assert.match(prompt,/第3秒手部穿模/,model);
    assert.match(prompt,/4–5秒.*车票要留在窗台/,model);
    assert.match(prompt,/保留车票特写/,model);
    assert.equal(prompt.split('手部穿模').length,2);
    assert.doesNotMatch(prompt,/实见动作|实听台词|实际镜尾|车票消失/);
  }
});

test('很长的返修意见不会挤掉后面的时间码，文字限制按完整 Unicode 字符计算',async()=>{
  const {compactRepairNote}=await import('../packages/production/model-prompt.js');
  const note=compactRepairNote({priorities:['🎬'.repeat(500),'[2–3 秒] 松开手后让车票留在窗台','保留最后半秒的倒影']});
  assert.ok(Array.from(note).length<=260);
  assert.match(note,/2–3 秒.*保留最后半秒/);
  assert.doesNotMatch(note,/\uFFFD|[\uD800-\uDFFF]/u);
});
