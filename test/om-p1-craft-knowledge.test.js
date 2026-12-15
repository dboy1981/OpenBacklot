// 《OpenBacklot 借鉴 OpenMontage 的优化方案》4.1：专业创作知识的条目治理（P1-10）与按任务送达（P1-1）。
// 这里只验证“选得对、送得到、撤得掉”。建议对成片有没有帮助要靠看片，不在这里证明。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { compactMcpBody } from '../apps/service/mcp-compact.js';
import { openProject } from '../packages/project/index.js';
import { cutBatchCues } from '../apps/service/delivery.js';
import {
  CRAFT_KNOWLEDGE, CRAFT_STATUS, affectedBy, craftAdviceText, craftKnowledgeManual, deliverable, independentSources, selectCraftAdvice
} from '../packages/production/craft-knowledge.js';

const DELAY = '先让观众觉得奇怪，最后才看清车票上是明天的日期';
const tram = [
  { seq: 1, characters: ['林晚'], line: '谁掉的车票？', action: '林晚拾起湿车票端详，拇指抹去水珠，露出明天日期 2026.12.06。' },
  { seq: 2, characters: ['林晚', '黑衣乘客'], action: '林晚转身面向车窗，玻璃倒影里浮现黑衣乘客，抬手指向车票背面。' },
];
const pick = input => selectCraftAdvice({ stage: 'storyboard', ...input });
const ids = advice => advice ? [advice.primary.id, ...(advice.more ?? []).map(m => m.id)] : [];

test('K01 悬疑揭示：命中、反例、意图反转', () => {
  const hit = pick({ intentTexts: [DELAY], shots: tram });
  assert.equal(hit.primary.id, 'K01');
  assert.equal(hit.primary.status, '待试片', '只有资料依据的条目要标明待试片');
  assert.deepEqual(hit.primary.positions.map(p => p.seq), [1], '指出提前露出答案的镜头');
  assert.match(hit.primary.reason, /第 1 镜已写明“[^”]*露出明天日期/);
  assert.equal(hit.primary.options.length, 2, '给两种做法和各自的代价，由 Agent 选');
  assert.ok(hit.primary.options.every(o => o.do && o.cost));

  assert.equal(pick({ shots: tram }), null, '作者没说要延后揭示，就不提');
  assert.equal(pick({ intentTexts: ['让观众笑出来'], shots: tram }), null);
  assert.equal(pick({ intentTexts: [DELAY, '改一下：让观众比林晚先知道日期'], shots: tram }), null, '改成观众先知道，就撤掉延迟揭示的建议');

  // 答案本来就在最后一镜：没有冲突位置，仍提醒留意，但不编造镜号。
  const late = pick({ intentTexts: [DELAY], shots: [tram[1], { ...tram[0], seq: 3 }] });
  assert.equal(late.primary.positions, undefined);
  assert.doesNotMatch(late.primary.reason, /第 \d+ 镜/);
  assert.equal(pick({ intentTexts: [DELAY], script: '林晚拾起车票。' }).primary.positions, undefined, '还没有分镜时不猜位置');
});

test('K02 对白反应与停顿：命中、反例、意图反转', () => {
  const talk = [
    { seq: 1, characters: ['林晚', '站长'], speaker: '林晚', line: '这张票是明天的。', action: '林晚把车票推到站长面前开口，站长愣住。' },
    { seq: 2, characters: ['站长'], action: '站长低下头，没有接话。' },
  ];
  const hit = pick({ shots: talk });
  assert.equal(hit.primary.id, 'K02');
  assert.deepEqual(hit.primary.positions.map(p => p.seq), [1]);
  assert.match(hit.primary.options[0].cost, /少看说话人/);

  assert.equal(pick({ shots: [{ seq: 1, characters: ['林晚'], line: '谁掉的车票？', action: '林晚端详车票开口。' }] }), null, '没有听者反应时不提');
  assert.equal(pick({ shots: [{ ...talk[0], speech_mode: 'voiceover' }, talk[1]] }), null, '画外音不涉及口型和切点');
  // 《末班车》真实分镜：林晚独自说话，下一镜是她自己攥紧车票转身，旁边没有听者。
  assert.equal(pick({ shots: [
    { seq: 1, characters: ['林晚'], speaker: '林晚', line: '末班车早就清客了……谁掉的车票？', speech_mode: 'onscreen', action: '林晚拾起车票端详，开口发问。' },
    { seq: 2, characters: ['林晚', '黑衣乘客'], speaker: '', line: '', action: '林晚攥紧车票转身面向潮湿车窗，玻璃倒影里浮现黑衣乘客轮廓。' },
  ] }), null, '说话人自己接下来的动作不算听者反应');
  assert.equal(pick({ shots: [{ ...talk[0], speaker: '' }, talk[1]] }), null, '不知道谁在说话时不猜');
  assert.equal(pick({ shots: [{ ...talk[0], action: '林晚开口。' }, talk[1]] }).primary.id, 'K02', '听者的反应在下一镜也算');
  assert.equal(pick({ shots: talk, intentTexts: ['这场戏要整句口型可见'] }), null, '要求整句口型可见时不建议提前切');

  // 还没有分镜时从剧本判断：台词后面紧跟另一个人的反应。
  assert.equal(pick({ script: '林晚：这张票是明天的。\n△站长愣住，没有接话。' }).primary.id, 'K02');
  assert.equal(pick({ script: '林晚：这张票是明天的。\n△林晚低下头。' }), null, '说话人自己的动作不算听者反应');
});

test('K03 配乐让位于关键音效：命中、反例、意图反转', () => {
  const sound = [{ seq: 1, characters: ['林晚'], action: '打票机忽然响起，林晚停住脚步。', video_prompt: '林晚停住脚步。<打票机咔哒声>（低沉配乐渐入）' }];
  const hit = pick({ shots: sound });
  assert.equal(hit.primary.id, 'K03');
  assert.deepEqual(hit.primary.positions.map(p => p.seq), [1]);

  assert.equal(pick({ shots: [{ ...sound[0], video_prompt: '林晚停住脚步。<打票机咔哒声>声音约定：全程无配乐。' }] }), null, '没有配乐就没有让位的问题');
  assert.equal(pick({ shots: [{ seq: 1, action: '林晚走过站台。', video_prompt: '（低沉配乐）' }] }), null, '没有关键声音时不提');
  assert.equal(pick({ shots: sound, intentTexts: ['刻意掩盖声源，别让人听出是打票机'] }), null);
  assert.equal(pick({ shots: [{ seq: 1, action: '打票机响起。' }], hasMusic: true }).primary.id, 'K03', '配乐信息也可以来自导演总纲');
});

test('只突出一条，其余只列编号；阶段不符、关闭和暂停都保持安静', () => {
  const both = [
    { seq: 1, characters: ['林晚', '站长'], speaker: '林晚', line: '这张票是明天的。', action: '林晚开口，站长愣住，车票露出日期。', video_prompt: '<打票机咔哒声>（配乐）' },
    { seq: 2, characters: ['站长'], action: '站长低下头。' },
  ];
  const all = pick({ intentTexts: [DELAY], shots: both });
  assert.deepEqual(ids(all), ['K01', 'K02', 'K03']);
  assert.ok(all.more.every(m => m.id && m.title && !m.options), '其余条目不展开正文');
  const text = craftAdviceText(all);
  assert.match(text, /^【创作建议 K01 · 悬疑揭示】待试片，可跳过。/);
  assert.match(text, /另有可参考：K02 对白反应与停顿、K03 配乐让位于关键音效/);
  assert.ok(text.length < 420, '一段话说完，不把三条全文都发出去');

  assert.deepEqual(ids(pick({ intentTexts: [DELAY], shots: both, paused: ['K01'] })), ['K02', 'K03'], '撤回一条不影响其他条目');
  assert.equal(pick({ intentTexts: [DELAY], shots: both, enabled: false }), null);
  assert.equal(selectCraftAdvice({ stage: 'episode', intentTexts: [DELAY], shots: both }), null, '剧本环节不送');
  assert.deepEqual(ids(selectCraftAdvice({ stage: 'review', intentTexts: [DELAY], shots: both })), ['K01']);
});

test('条目治理：出处去重、缺出处不推荐、上游变化只暂停相关条目', () => {
  for (const entry of CRAFT_KNOWLEDGE) {
    assert.match(entry.id, /^K\d{2}$/);
    assert.equal(entry.status, CRAFT_STATUS.pilot, '首批三条都还没有试片结果');
    assert.deepEqual(entry.validation, []);
    assert.ok(independentSources(entry).length >= 2 && entry.sources.every(s => s.supports && s.checked), entry.id + ' 每份出处写明支持什么、何时核对');
    assert.ok(entry.options.length === 2 && entry.skipWhen && entry.verify);
  }

  const k01 = CRAFT_KNOWLEDGE[0];
  const reposted = { ...k01, sources: [...k01.sources, { ...k01.sources[1], url: 'https://example.com/repost' }] };
  assert.equal(independentSources(reposted).length, independentSources(k01).length, '同一来源的转载只算一份依据');

  const run = catalog => selectCraftAdvice({ stage: 'storyboard', intentTexts: [DELAY], shots: tram, catalog });
  assert.equal(deliverable({ ...k01, sources: [] }), false);
  assert.equal(run([{ ...k01, sources: [] }]), null, '没有出处的条目不参与推荐');
  assert.equal(run([{ ...k01, sources: [{ origin: 'forum', supports: '听说' }] }]), null, '没有原文定位的线索不算出处');
  for (const status of [CRAFT_STATUS.unsourced, CRAFT_STATUS.paused, CRAFT_STATUS.replaced])
    assert.equal(run([{ ...k01, status }]), null, status + ' 不影响新任务');
  assert.equal(run([{ ...k01, status: CRAFT_STATUS.verified }]).primary.status, '已验证');

  // 某个型号的限制变了：只影响依赖它的条目。
  const modelNote = { ...k01, id: 'K90', dependsOn: { modelFamilies: ['seedance'] } };
  const catalog = [...CRAFT_KNOWLEDGE, modelNote];
  assert.deepEqual(affectedBy({ modelFamily: 'seedance' }, catalog), ['K90']);
  assert.deepEqual(affectedBy({ modelFamily: 'kling' }, catalog), []);
  assert.deepEqual(affectedBy({ origin: 'adobe.com' }), ['K02', 'K03'], '某个来源修订时，列出引用它的条目');
  assert.deepEqual(ids(selectCraftAdvice({ stage: 'storyboard', intentTexts: [DELAY], shots: tram, catalog, paused: affectedBy({ modelFamily: 'seedance' }, catalog) })), ['K01']);

  const manual = craftKnowledgeManual();
  for (const entry of CRAFT_KNOWLEDGE) assert.ok(manual.includes(`## ${entry.id} · ${entry.title}`));
  assert.match(manual, /davidbordwell\.net/);
  assert.match(manual, /验证记录：暂无/);
});

test('随写作指南送达：首次读取就带上，续读不重发，撤回和改意图后清单整份替换', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-om-craft-'));
  const svc = createUseCases(openWorkspace(path.join(dir, 'home')));
  t.after(() => { svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const user = { kind: 'user', actor: 'user:web', canApprove: true };
  const host = { kind: 'host', actor: 'agent:cindy', canApprove: false };
  const work = path.join(dir, 'project');
  const { projectId } = svc.createProject({ path: work, title: '末班车' }, user);
  const adopt = (kind, body, op) => {
    const rev = svc.saveContent({ projectId, kind, episode: 1, expectedBase: null, operationId: 'save-' + op, ...body }, host);
    if (rev.state === 'candidate') svc.approveRevision({ projectId, revisionId: rev.id, operationId: 'ok-' + op }, user);
    return rev;
  };
  adopt('episode', { text: '△林晚拾起湿车票，抹去水珠，日期是明天。\n△车窗倒影里多出一个黑衣人影。' }, 'ep');
  const read = (kind, known) => {
    const args = { projectId, kind, episode: 1, includeStatic: false, ...(known && { knownGuideDigest: known }) };
    return compactMcpBody('get_writing_guide', args, svc.getWritingGuide(args));
  };
  const anchors = quotes => {
    const project = openProject(work);
    try { project.lineage.savePromptAnchors({ sourcePrompt: quotes.join('。'), anchors: quotes.map(promptQuote => ({ promptQuote })) }); }
    finally { project.close(); }
  };

  const plain = read('storyboard');
  assert.equal(plain.craftAdvice, undefined, '作者没有提出相关要求时保持安静');
  assert.doesNotMatch(JSON.stringify(plain), /创作建议/);

  anchors([DELAY]);
  const first = read('storyboard');
  assert.equal(first.craftAdvice.primary.id, 'K01');
  assert.equal(first.craftAdvice.primary.sourcesRef, 'craft-knowledge#K01');
  assert.match(first.situationalInstructions, /【创作建议 K01 · 悬疑揭示】待试片，可跳过/);
  assert.deepEqual(first.situationalTopics.active.map(a => [a.id, a.kind]), [['K01', 'advice']]);
  assert.notEqual(first.guideDigest, plain.guideDigest);
  assert.equal(read('storyboard', plain.guideDigest).craftAdvice.primary.id, 'K01', '带着旧摘要续读，新命中的建议要补发');
  assert.equal(read('storyboard', first.guideDigest).unchanged, true, '已经送过且没有变化时不重发');
  assert.equal(read('episode').craftAdvice, undefined, '不新增到其他环节');

  // 写视频提示词时已有分镜，能指出具体镜头；检查分镜时同样给出冲突位置。
  const board = adopt('storyboard', { value: { episode: 1, shots: tram.map(s => ({ id: 's00' + s.seq, duration: 5, scene: '电车终点站',
    framing: '中景', camera: '固定', prop_refs: [], image_prompt: s.action, video_prompt: s.action, ...s, characters: [] })) } }, 'sb');
  const prompt = read('shot_prompt');
  assert.deepEqual(prompt.craftAdvice.primary.positions.map(p => p.seq), [1]);
  const stage = await svc.inspectStage({ projectId, kind: 'storyboard', episode: 1, revisionId: board.id }, host);
  assert.equal(stage.craftAdvice.primary.id, 'K01');
  assert.deepEqual(stage.craftAdvice.primary.positions.map(p => p.seq), [1]);
  assert.doesNotMatch(JSON.stringify(stage.checks), /K01|悬疑揭示/, '建议不是检查项，不进阻断和警告');
  assert.equal(stage.state, 'accepted', '给建议不改变这版分镜的状态');

  // 撤回这一条：下次续读拿到替换后的清单，不再带旧建议。
  svc.applyKickoff({ projectId, policies: { planDefaults: { craftPaused: ['K01'] } }, draft: true }, user);
  const paused = read('storyboard', first.guideDigest);
  assert.notEqual(paused.unchanged, true);
  assert.equal(paused.craftAdvice, undefined);
  assert.deepEqual(paused.situationalTopics.active, []);
  assert.equal(paused.situationalTopics.replacesPrevious, true);
  assert.doesNotMatch(JSON.stringify(paused.situationalInstructions ?? ''), /K01/);
  assert.throws(() => svc.applyKickoff({ projectId, policies: { planDefaults: { craftPaused: ['随便'] } }, draft: true }, user), /craftPaused/);

  // 恢复后改意图：作者改口要观众先知道。
  svc.applyKickoff({ projectId, policies: { planDefaults: { craftPaused: [] } }, draft: true }, user);
  assert.equal(read('storyboard').craftAdvice.primary.id, 'K01');
  anchors([DELAY, '让观众比林晚先知道日期']);
  const reversed = read('storyboard', first.guideDigest);
  assert.equal(reversed.craftAdvice, undefined, '意图反转后撤掉延迟揭示的建议');
  assert.deepEqual(reversed.situationalTopics.active, []);

  // 整体关闭。
  anchors([DELAY]);
  svc.applyKickoff({ projectId, policies: { planDefaults: { craftAdvice: false } }, draft: true }, user);
  assert.equal(read('storyboard').craftAdvice, undefined);
});

// 《末班车》试片发现：把第 1 镜拆成 0–6.708 和 6.708–10.041 两段后，整句台词字幕在后一段又闪了 0.29 秒。
test('镜头拆成两段重排时，只蹭到台词尾巴的片段不重复整句字幕', () => {
  const line = { cues: [{ start: 3, end: 7, text: '末班车早就清客了……谁掉的车票？' }] };
  assert.deepEqual(cutBatchCues(line, [{ start: 0, end: 6.708 }]).cues.map(c => [c.start, c.end]), [[3, 6.708]]);
  const tail = cutBatchCues(line, [{ start: 6.708, end: 10.041 }]);
  assert.deepEqual(tail.cues, [], '0.29 秒读不完一句话');
  assert.equal(tail.plannedDuration, 3.333, '片段时长不受影响');
  assert.equal(cutBatchCues(line, [{ start: 5.5, end: 10 }]).cues.length, 1, '够读的片段保留');
  assert.equal(cutBatchCues({ cues: [{ start: 1, end: 1.3, text: '嗯' }] }, [{ start: 0, end: 4 }]).cues.length, 1, '本来就短的整条字幕保留');
  assert.equal(cutBatchCues({ cues: [{ start: 1, end: 1.3, text: '嗯' }] }, [{ start: 1.1, end: 4 }]).cues.length, 1, '短字幕保住大半时不丢');
});
