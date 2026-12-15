import test from 'node:test';
import assert from 'node:assert/strict';
import {estimateText,actionSeconds,contactBeats} from '../packages/production/speech.js';
import {creativeBrief, briefText} from '../packages/production/creative-brief.js';
import {checkScript} from '../packages/production/qc-rules.js';
import {timeBudget} from '../packages/production/time-budget.js';
import {inspectStage} from '../packages/production/stage-kits.js';
import {videoRequestText, withoutSubmissionMark, videoPromptCap, submissionMark} from '../packages/production/shot-prompt-template.js';
import {usableSpan} from '../packages/media/compose.js';

// 一段用户原稿：没有△和【场景】格式，角色名带图号。
const original = [
  '悬崖边／山路·日',
  '临近悬崖，甲@图片1指着山坡下方。',
  '甲@图片1：“猎物在下面，你们两个去截住它。”',
  '两名守卫看向酋长。酋长点头，他们沿小路追去。',
  '甲带乙和他的父母走上崖边，四周却没有猎物。',
  '酋长@图片2：“猎物在哪里？”',
  '甲吹响骨哨。巨兽立即挡住回程的山路。',
  '【切至山路】',
  '甲拔出藏在靴中的石刀，刺向酋长。乙一把推开父亲，手臂被石刀划伤。',
].join('\n');
const padded = [
  '【场景1】悬崖边 · 日 · 外',
  '△大远景横摇，山风掠过青灰薄雾缭绕的深谷，高空云影缓缓扫过宽阔的玄武岩平台。',
  '△甲站在平台边缘偏左，背对高崖深谷，右手抬起指向左侧陡峭的下坡碎石路，脸上堆起急切的神色。',
  '甲：猎物在下面，你们两个去截住它。',
  '△两名守卫右手攥紧石尖长矛，侧头望向平台深处的酋长。酋长扫视前方山谷半拍，沉稳点一下头。守卫立刻俯身提矛，踩碎枯枝沿着左侧小路疾步跑下，身影沉入坡下阴影。',
  '△甲领着酋长一家沿平台缓步走向崖沿。暖金斜阳将几人的影子拉长在粗糙岩面上。四人站定在锯齿状崖角前，前方只有百丈深谷与滚滚风声，四周空无一物。',
  '酋长：猎物在哪里？',
  '△高空厚云恰在此刻遮住太阳，整座山路入口顿时坠入冷青色浓重阴影。甲缓缓转回身，脸上的热切褪去，右手捏起颈间的骨哨送到嘴边，短促而尖锐地吹响。',
  '△地面细碎的石子微微跳动。后方阴影隘口中传来沉重如雷的脚步声，一只巨兽踏碎阴影轰然走出，巨大的身躯彻底堵死唯一的回程山路。',
  '△甲右脚撤步沉腰，右手闪电般探入右靴筒拔出黑色燧石短刀，暴起刺向酋长心口。乙猛地上步双手推开酋长肩膀，刀锋划过乙的左前臂。',
].join('\n');

test('估时一套口径：图号、场景标题和【切至】标记不计，台词按语速，其余按字数', () => {
  const e = estimateText(original);
  assert.equal(e.dialogueLines, 2);
  assert.ok(e.seconds >= 10 && e.seconds <= 16, String(e.seconds));
  // 写得越细估得越长，同一段戏扩写后明显变长
  assert.ok(estimateText(padded).seconds > e.seconds * 2);
});

test('片长预算：作者写明的优先；没写就按原稿篇幅估，不再给 60–120 秒的默认值', () => {
  const fromOriginal = creativeBrief({premise: '悬崖伏击', original, episode_count: 1}).runtime;
  assert.equal(fromOriginal.from, 'original');
  assert.equal(fromOriginal.estimate, estimateText(original).seconds);
  assert.ok(fromOriginal.max - fromOriginal.estimate >= 3 && fromOriginal.estimate - fromOriginal.min >= 3);
  assert.equal(creativeBrief({premise: '片长 90 秒的短片', original}).runtime.max, 90);
  assert.equal(creativeBrief({premise: '悬崖伏击'}).runtime, null);
  assert.doesNotMatch(briefText({premise: '悬崖伏击'}), /60–120/);
  assert.match(briefText({premise: '悬崖伏击', original}), /只供参考/);
});

test('分集剧本超过原稿 1.2 倍是估算提示（S10）；没有片长也没有原稿时不再因为“太短”不合格', () => {
  const project = {premise: '悬崖伏击', original, episode_count: 1};
  const over = inspectStage('script', {project, episode: {no: 1, script: padded, script_locked: 0}, assets: []}).findings.find(f => f.id === 'S10');
  assert.equal(over.level, 'warn');
  assert.match(over.detail, /原稿约 \d+ 秒/);
  const faithful = '【场景1】悬崖边 · 日 · 外\n' + original.split('\n').slice(1).filter(l => !l.startsWith('【')).map(l => /[：:]/.test(l) ? l.replace(/@图片\d+/g, '').replace(/[“”]/g, '') : '△' + l.replace(/@图片\d+/g, '')).join('\n');
  assert.equal(inspectStage('script', {project, episode: {no: 1, script: faithful, script_locked: 0}, assets: []}).findings.find(f => f.id === 'S10'), undefined);
  assert.equal(checkScript('【场景1】门厅\n△甲推门进来。\n甲：我回来了。', [], {}).find(c => c.item === '预计时长'), undefined);
});

test('分镜合计超出原稿估算只提示（B13）；比内容长得多的镜头逐个点名，台词占满不再算问题', () => {
  const project = {premise: '悬崖伏击', original, episode_count: 1};
  const shot = (seq, data = {}) => ({seq, id: 100 + seq, scene: '悬崖边', characters: ['甲'], line: '', speaker: '', action: '甲指着山坡下方', duration: 4, framing: '中景', camera: '固定', image_prompt: '甲站在崖边', video_prompt: '甲指着山坡下方', ...data});
  const long = [1, 2, 3, 4, 5, 6].map(seq => shot(seq, {duration: 10}));
  const b13 = inspectStage('storyboard', {project, episode: {no: 1, script: padded, board_locked: 0, blocking: null}, shots: long, assets: []}).findings.find(f => f.id === 'B13');
  assert.equal(b13.level, 'warn');
  assert.match(b13.detail, /分镜合计 60 秒/);
  const budget = timeBudget(padded, [shot(1, {duration: 10}), shot(2, {duration: 3, speaker: '甲', line: '猎物在下面，你们两个去截住它。'})], {runtime: creativeBrief(project).runtime});
  assert.deepEqual(budget.slack.map(s => s.seq), [1]);
  assert.match(budget.findings.find(f => f.seq === 1).text, /排了 10 秒/);
  assert.ok(!budget.tight.some(t => /几乎占满/.test(t.text)));
});

test('导演设定的片长与原稿估时差异仅作提示（D09），一分钟内的片子平均镜长不能定到五秒以上（D10）', () => {
  const project = {premise: '悬崖伏击', original, episode_count: 1};
  const base = {cinematography: {}, lighting_and_color: {}};
  const slow = inspectStage('director', {project, director: {...base, format: {mode: 'landscape_cinema', aspect_ratio: '21:9', target_runtime: '120-160秒', avg_shot_duration: '6-11秒'}}}).findings;
  assert.equal(slow.find(f => f.id === 'D09').level, 'warn');
  assert.ok(slow.find(f => f.id === 'D10'));
  const runtime = creativeBrief(project).runtime;
  const ok = inspectStage('director', {project, director: {...base, format: {mode: 'landscape_cinema', aspect_ratio: '21:9', target_runtime: runtime.min + '-' + runtime.max + '秒', avg_shot_duration: '2-4秒'}}}).findings;
  assert.equal(ok.find(f => f.id === 'D09' || f.id === 'D10'), undefined);
});

test('发给视频模型的文字：接上光线、表演和场景锁定词，已写过的不重复，首行标记去掉', () => {
  const shot = {light: '太阳从左后上方斜照，崖沿暖金', emotion: '盯向坡下→转头催促'};
  const text = videoRequestText('甲指向坡下。', shot, {sceneLock: '灰黑玄武岩平台、锯齿崖角。'});
  assert.match(text, /^甲指向坡下。\n光线：太阳从左后上方斜照，崖沿暖金。表演：先是盯向坡下，随后转头催促。场景固定不变的地标与材质：灰黑玄武岩平台、锯齿崖角。$/);
  assert.equal(videoRequestText('太阳从左后上方斜照，崖沿暖金，甲指向坡下。', {light: shot.light}), '太阳从左后上方斜照，崖沿暖金，甲指向坡下。');
  assert.equal(withoutSubmissionMark(submissionMark + '\n甲指向坡下。'), '甲指向坡下。');
  assert.equal(withoutSubmissionMark('视频1为白模预演。\n' + submissionMark + '\n甲指向坡下。'), '视频1为白模预演。\n甲指向坡下。');
});

test('画面描述的字数上限跟着镜长走，没有下限；成片按可用区间掐头去尾', () => {
  assert.equal(videoPromptCap(2), 60);
  assert.equal(videoPromptCap(4), 100);
  assert.equal(videoPromptCap(12), 200);
  assert.deepEqual(usableSpan([{start: 1.2, end: 3}, {start: 3.5, end: 4.4}]), {start: 1.2, limit: 3.2});
  assert.equal(usableSpan([]), null);
  assert.equal(usableSpan([{start: 2, end: 2}]), null);
});

test('分镜规范三层：通用原则每条只说一次，接触和打斗按本集内容加载，流程话和个案不进规范', async () => {
  const {writingGuide} = await import('../packages/production/guides.js');
  const quiet = writingGuide('storyboard', {project: {premise: '都市情感'}, text: '【场景1】客厅 · 夜 · 内\n△林夏推门进来，把钥匙放在鞋柜上。\n林夏：你怎么还在这里？'}).instructions;
  const cliff = writingGuide('storyboard', {project: {premise: '悬崖伏击'}, text: '【场景1】悬崖边\n△阿烈脚下一滑，整个身子悬在崖外，父亲扑过去抓住他的手腕。\n△Jack 拔刀刺向酋长。'}).instructions;
  assert.ok(quiet.length < 6000 && cliff.length < 6000, quiet.length + '/' + cliff.length);
  assert.doesNotMatch(quiet, /【接触、悬挂与受力】|【打斗与追逐】/);
  assert.match(cliff, /【接触、悬挂与受力】[\s\S]*【打斗与追逐】/);
  // 没给上下文时全部带上
  assert.match(writingGuide('storyboard').instructions, /【接触、悬挂与受力】/);
  for (const heading of ['【先算时长】', '【按节拍拆】', '【并成连场】', '【起幅】', '【接戏】', '【提交稿格式】', '【多人同场】'])
    assert.equal(cliff.split(heading).length, 2, heading + ' 只出现一次');
  assert.doesNotMatch(cliff, /阿烈趴在崖边|屋顶|白猫|皮肤材质|合成时先连看相邻镜头|平台代写|返修：/);
  // 导演总纲只带一次
  const director = writingGuide('director').example;
  for (const kind of ['assets', 'episode', 'blocking', 'storyboard', 'shot_prompt', 'shot_expression'])
    assert.equal(writingGuide(kind, {director, project: {premise: 'x'}}).instructions.split('【导演总纲（已生效').length, 2, kind);
  // 设定库环节不再夹带写给分镜的条目
  assert.doesNotMatch(writingGuide('assets').instructions, /\n分镜：/);
});

test('多人同框的“只有某某开口”带着图号也认，不再和“角色名必须带图号”打架', async () => {
  const {checkBoard} = await import('../packages/production/qc-rules.js');
  const assets = ['甲', '乙', '丙'].map((name, i) => ({id: i + 1, type: 'character', name, description: '外貌：男，三十岁'})).concat([{id: 9, type: 'scene', name: '院中', description: '院子'}]);
  const shot = {seq: 1, id: 1, scene: '院中', characters: ['甲', '乙', '丙'], speaker: '甲', line: '走。', speech_mode: 'onscreen', action: '甲开口', duration: 4, framing: '中景', camera: '固定', image_prompt: '甲、乙、丙站在院中', prop_refs: [],
    video_prompt: '【Seedance提交稿】\n甲@图片1、乙@图片2、丙@图片3站在院中，只有甲@图片1开口说{走。}。'};
  const advisories = [];
  const issues = checkBoard([shot], assets, {advisories});
  assert.ok(!(issues[1] || []).some(text => /口型容易落到别人脸上/.test(text)), JSON.stringify(issues));
  assert.equal(advisories.filter(a => /出片后核对实际口型/.test(a.message)).length, 1);
});

test('有台词的镜头，平台接的表演句里不出现别的角色名', async () => {
  const {submissionExpression} = await import('../packages/production/shot-prompt-template.js');
  const base = {characters: ['酋长', 'Jack'], speaker: '酋长', line: 'Where’s the game?', speech_mode: 'onscreen', light: ''};
  const crossed = submissionExpression({...base, emotion: '酋长望着空谷→转身盯住 Jack 沉声发问'}).join('');
  assert.ok(!crossed.includes('Jack'), crossed);
  assert.match(crossed, /只有酋长在说话/);
  const own = submissionExpression({...base, emotion: '酋长望着空谷→眉头一沉'}).join('');
  assert.match(own, /先是酋长望着空谷，随后眉头一沉/);
  const silent = submissionExpression({...base, speaker: '', line: '', emotion: '酋长望着空谷→转身盯住 Jack'}).join('');
  assert.match(silent, /转身盯住 Jack/);
});

test('第三批：误报修掉——户外写太阳算写了主光，动物写雄性算写了性别，走廊车站不是站姿，落幅接入不必逐字相同', async () => {
  const {namesLightSource} = await import('../packages/production/realism.js');
  assert.ok(namesLightSource('主光是白昼的太阳，从左后上方斜照'));
  const {postureOf} = await import('../packages/production/qc-rules.js');
  assert.notEqual(postureOf('甲穿过走廊，在车站的站台边坐下'), '站');
  assert.equal(postureOf('甲站在门口'), '站');
  const animals = inspectStage('assets', {assets: [{id: 1, type: 'character', name: '团团', description: '外貌：雄性，幼年寻晶熊猫，圆脸黑眼圈圆耳朵，四肢短粗'}], episodes: []}).findings;
  assert.equal(animals.find(f => f.id === 'A04'), undefined);
  const {handoffAdvice} = await import('../packages/production/scene-batch.js');
  const mark = submissionMark + '\n【场景：院中·日光·晴】一场戏 1 个镜头。\n';
  const pair = (tail, start) => [
    {seq: 1, scene: '院中', duration: 4, video_prompt: mark + '镜头1【中景】0–2秒：甲@图片1走进院子。\n镜头2【近景】2–4秒：甲@图片1走到井边。\n【落幅】' + tail},
    {seq: 2, scene: '院中', duration: 4, video_prompt: mark + '【接入】' + start + '\n镜头1【中景】0–2秒：甲@图片1放下桶。\n镜头2【近景】2–4秒：甲@图片1打水。'},
  ];
  assert.equal(handoffAdvice(pair('甲@图片1站在井边，右手扶着井沿。无字幕，无配乐。', '甲站在井边，右手扶着井沿；乙在门口。')).length, 0);
  assert.equal(handoffAdvice(pair('甲站在井边，右手扶着井沿。', '甲坐在门槛上。')).length, 1);
  // 单镜 ↔ 连场也要校验跨段接戏
  const singleThenBatch = (end_state, start) => [
    {seq: 1, scene: '院中', duration: 4, end_state, video_prompt: '甲走进院子。'},
    {seq: 2, scene: '院中', duration: 4, video_prompt: mark + '【接入】' + start + '\n镜头1【中景】0–2秒：甲@图片1放下桶。\n镜头2【近景】2–4秒：甲@图片1打水。'},
  ];
  assert.equal(handoffAdvice(singleThenBatch('', '甲站在井边。')).length, 1, '单镜缺少落幅/end_state 时连场接入应报');
  assert.equal(handoffAdvice(singleThenBatch('甲站在井边，右手扶着井沿。', '甲站在井边，右手扶着井沿。')).length, 0);
  assert.equal(handoffAdvice(singleThenBatch('甲站在井边。', '甲坐在门槛上。')).length, 1);
  const batchThenSingle = (tail, nextExtra = {}) => [
    {seq: 1, scene: '院中', duration: 4, video_prompt: mark + '镜头1【中景】0–2秒：甲@图片1走进院子。\n镜头2【近景】2–4秒：甲@图片1走到井边。' + (tail ? '\n【落幅】' + tail : '')},
    {seq: 2, scene: '院中', duration: 4, first_frame_source: 'previous_reference', video_prompt: '甲抬头看门。', ...nextExtra},
  ];
  assert.equal(handoffAdvice(batchThenSingle('')).length, 1, '连场接单镜时前段缺【落幅】应报');
  assert.equal(handoffAdvice(batchThenSingle('甲站在井边。')).length, 0);
  assert.equal(handoffAdvice(batchThenSingle('', {code_template: 'still'})).length, 0, '黑场等代码镜头不报跨段接戏');
  // 剧本标题“地点 · 时间 · 内/外”只取地点
  const script = inspectStage('script', {project: {}, episode: {no: 1, script: '【场景1】院中 · 日 · 外\n△甲走到井边。', script_locked: 0}, assets: [{type: 'scene', name: '院中', description: '院子'}]}).findings;
  assert.equal(script.find(f => f.id === 'S07'), undefined);
});

test('打斗按动作个数估时，每个至少 1 秒', () => {
  const fight = '△Jack拔出石刀刺向酋长，阿烈推开父亲，被划伤手臂，一脚踹开Jack，吹响骨哨。';
  assert.equal(contactBeats(fight), 5);
  assert.ok(actionSeconds(fight) >= 5);
  const calm = '△清晨的山谷里雾气慢慢散开，远处传来几声鸟叫，阳光照在悬崖边的草地上。';
  assert.equal(contactBeats(calm), 0);
  assert.ok(actionSeconds(calm) < 2.5);
});

test('片长区分明示上限、目标区间和估时，附近的约字不影响明确片长',()=>{
  const read=premise=>creativeBrief({premise}).runtime;
  assert.deepEqual([read('片长不超过30秒').min,read('片长不超过30秒').max],[0,30]);
  assert.equal(read('片长控制在30–60秒').min,30);
  assert.equal(read('片长大概30秒').from,'approximate');
  assert.equal(read('约30秒的短片').from,'approximate');
  assert.equal(read('失约，片长30秒').from,undefined);
});
