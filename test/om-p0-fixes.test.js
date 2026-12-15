// 《OpenBacklot 借鉴 OpenMontage 的优化方案》第 3 节的三项修复：
// P0-1 改稿后按剧情加载的专题要送达；P0-2 必须看见的动作不建议拍成静图；P0-3 模型建议不超出可用范围。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { compactMcpBody } from '../apps/service/mcp-compact.js';
import { videoFamilyScope } from '../apps/service/routing.js';
import { recommendFailureStrategy } from '../apps/service/take-failures.js';
import { writingGuide } from '../packages/production/guides.js';
import { detectVideoModelFamily } from '../packages/production/model-prompt.js';
import { recommendModelRoute } from '../packages/production/model-routing-matrix.js';
import { classifySingleShotTier, compileShotTiers, requiredChange } from '../packages/production/shot-tier-compiler.js';
import { storyboardInstructions, storyboardTopics } from '../packages/production/storyboard-guide.js';
import { run } from '../packages/media/tools.js';

const CONTACT = /【接触、悬挂与受力】/;
const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), 'ob-om-p0-' + prefix + '-'));

// ---------- P0-1 指南送达 ----------

test('P0-1：专题有稳定编号，静态手册正文不变', () => {
  const manual = storyboardInstructions([]).join('\n');
  assert.match(manual, CONTACT, '没有剧情上下文时手册仍带全部常设专题');
  assert.match(manual, /【打斗与追逐】/);
  assert.deepEqual(storyboardTopics([]), [], '没有剧情时谈不上命中');
  assert.deepEqual(storyboardTopics(['林晚独自等车。']), []);
  const hit = storyboardTopics(['林晚扶住乘客，两人一起上车。']);
  assert.deepEqual(hit.map(t => t.id), ['contact']);
  assert.match(hit[0].version, /^[0-9a-f]{8}$/);
  assert.deepEqual(storyboardTopics(['两人在站台打斗，林晚拉住对方。']).map(t => t.id), ['contact', 'fight', 'effects']);

  // 同一本静态手册，命中的专题不同，摘要必须不同。
  const alone = writingGuide('storyboard', { text: '林晚独自等车。' });
  const held = writingGuide('storyboard', { text: '林晚扶住乘客，两人一起上车。' });
  assert.equal(alone.staticGuideHash, held.staticGuideHash);
  assert.notEqual(alone.guideDigest, held.guideDigest);
  assert.match(held.situationalInstructions, CONTACT);
  assert.deepEqual(alone.situationalTopics.active, []);
  assert.equal(writingGuide('storyboard', {}).situationalTopics, undefined, '没有剧情时不发清单');
  assert.equal(writingGuide('episode', { text: '林晚扶住乘客。' }).situationalTopics, undefined, '剧本环节没有这类专题');
});

test('P0-1：首次精简读取带上命中的专题，四步改稿依次补发、复用、清空', t => {
  const dir = tmp('guide');
  const svc = createUseCases(openWorkspace(path.join(dir, 'home')));
  t.after(() => { svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const user = { kind: 'user', actor: 'user:web', canApprove: true };
  const host = { kind: 'host', actor: 'agent:cindy', canApprove: false };
  const { projectId } = svc.createProject({ path: path.join(dir, 'project'), title: '末班车' }, user);
  let base = null;
  const adopt = text => {
    const rev = svc.saveContent({ projectId, kind: 'episode', episode: 1, text, expectedBase: base, operationId: 'save-' + (base ?? '0') }, host);
    svc.approveRevision({ projectId, revisionId: rev.id, operationId: 'ok-' + rev.id }, user);
    base = rev.id;
  };
  // 与插件端的实际调用一致：默认 includeStatic=false，同一会话自动带上次的摘要。
  const read = known => {
    const args = { projectId, kind: 'storyboard', episode: 1, includeStatic: false, ...(known && { knownGuideDigest: known }) };
    return compactMcpBody('get_writing_guide', args, svc.getWritingGuide(args));
  };

  adopt('雨夜站台。林晚独自等车。');
  const first = read();
  assert.doesNotMatch(JSON.stringify(first), CONTACT);
  assert.deepEqual(first.situationalTopics.active, []);

  adopt('雨夜站台。林晚扶住乘客，两人一起上车。');
  const fresh = read();
  assert.match(fresh.situationalInstructions, CONTACT, '新会话不带旧摘要，首次精简读取就要直接看到接触要点');
  assert.equal(fresh.manualRef, 'guide-storyboard');
  const added = read(first.guideDigest);
  assert.notEqual(added.guideDigest, first.guideDigest);
  assert.notEqual(added.unchanged, true, '命中的专题变了，不能再回“没有变化”');
  assert.equal(added.mode, 'delta');
  assert.match(added.situationalInstructions, CONTACT);
  assert.equal(added.situationalTopics.replacesPrevious, true);
  assert.deepEqual(added.situationalTopics.active.map(t => t.id), ['contact']);
  assert.equal(added.instructions, undefined, '静态正文不重发');

  adopt('晴天站台。林晚扶住乘客，两人一起上车。');
  const weather = read(added.guideDigest);
  assert.equal(weather.unchanged, true, '只改天气不影响专题，保持轻量回执');
  assert.equal(weather.guideDigest, added.guideDigest);
  assert.ok(JSON.stringify(weather).length < 300);

  adopt('雨夜站台。林晚又独自等车。');
  const removed = read(weather.guideDigest);
  assert.notEqual(removed.unchanged, true);
  assert.doesNotMatch(JSON.stringify(removed.situationalInstructions ?? ''), CONTACT);
  assert.deepEqual(removed.situationalTopics.active, [], '没有命中任何专题时也要明确清空旧清单');
  assert.equal(removed.situationalTopics.replacesPrevious, true);
  assert.match(removed.situationalTopics.note, /不再适用/);
  assert.equal(removed.guideDigest, first.guideDigest, '回到同样的命中状态，摘要也回到原值');

  const full = svc.getWritingGuide({ projectId, kind: 'storyboard', episode: 1, mode: 'full', knownGuideDigest: removed.guideDigest });
  assert.ok(full.instructions.length > 2000, '完整读取仍给全部适用正文');
  assert.doesNotMatch(full.instructions, CONTACT);
});

// ---------- P0-2 静图分级 ----------

const lastTram = [
  { id: 's001', seq: 1, duration: 3, characters: [], framing: '全景', action: '电车停下' },
  { id: 's002', seq: 2, duration: 7, characters: ['售票员'], framing: '特写', action: '售票员把车票放在桌上，松开手，手指离开车票' },
  { id: 's003', seq: 3, duration: 8, characters: [], framing: '特写', action: '车票日期特写' },
  { id: 's004', seq: 4, duration: 2, characters: ['售票员'], framing: '中景', action: '售票员抬眼' },
];

test('P0-2：必须看见的动作排除静图，信息展示和反例仍走原路径', () => {
  const report = compileShotTiers(lastTram);
  assert.deepEqual(report.shots.map(s => s.tierId), ['hero_premium', 'standard_i2v', 'static_25d', 'standard_i2v']);
  const release = report.shots[1];
  assert.deepEqual(release.protectedAction.beats, ['售票员把车票放在桌上', '松开手', '手指离开车票']);
  assert.equal(release.protectedAction.excluded, 'static_25d');
  assert.match(release.reason, /松开手/);
  assert.match(release.reason, /先核对已有原片/, '撤掉静图建议不等于要求补拍');
  assert.equal(report.shots[2].protectedAction, undefined);
  assert.equal(report.estimatedVideoCalls.min, 3);
  assert.deepEqual(report.counts, { reuse: 0, static_25d: 1, standard_i2v: 2, hero_premium: 1 });

  // 单镜准备与整集分级走同一个判断。
  assert.equal(classifySingleShotTier(lastTram, 's002').shotTier.tierId, 'standard_i2v');
  assert.equal(classifySingleShotTier(lastTram, 3).shotTier.tierId, 'static_25d');

  const tierOf = (action, extra = {}) => compileShotTiers([
    { seq: 1, duration: 3, action: '电车停下' },
    { seq: 2, duration: 5, characters: [], framing: '特写', action, ...extra },
  ]).shots[1];
  const mustSee = tierOf('车票特写，必须看见手指逐渐离开纸面');
  assert.equal(mustSee.tierId, 'standard_i2v', '只看到“车票”不能降为静图');
  assert.deepEqual(mustSee.protectedAction.beats, ['必须看见手指逐渐离开纸面']);
  assert.equal(tierOf('手已离开，静看车票上的日期').tierId, 'static_25d', '只看到“离开”不能升级为视频');
  assert.equal(tierOf('不拍松手过程，只留空桌').tierId, 'static_25d', '明确否定要认');
  assert.equal(tierOf('照片叙事，镜头慢推至日期').tierId, 'static_25d', '不拿统一运动比例干预照片叙事');
  assert.equal(tierOf('松手后的空桌特写').tierId, 'static_25d', '动作的结果可以用静图');
  assert.equal(tierOf('车票放在桌上的特写').tierId, 'static_25d', '没有施动者的静物描述不算动作');
  assert.equal(tierOf('林售票低头凝视手里的车票，手指轻轻摩挲票面日期', { characters: ['林售票'] }).tierId, 'static_25d');

  // 已采纳复用和重点镜的优先次序不变。
  const reuse = compileShotTiers(lastTram, { acceptedShotIds: ['s002'] }).shots[1];
  assert.equal(reuse.tierId, 'reuse');
  assert.equal(reuse.protectedAction, undefined);
  assert.equal(compileShotTiers([{ ...lastTram[1], seq: 1 }]).shots[0].tierId, 'hero_premium');
});

test('P0-2：过程、结果、否定和时态的边界', () => {
  const beats = (action, characters = []) => requiredChange({ action, characters })?.beats ?? null;
  assert.deepEqual(beats('售票员松开手', ['售票员']), ['售票员松开手']);
  assert.deepEqual(beats('手指不舍地离开车票'), ['手指不舍地离开车票'], '“不舍”不是否定');
  assert.deepEqual(beats('她把信封塞进抽屉'), ['她把信封塞进抽屉']);
  assert.equal(beats('她已经放下信，望向窗外', ['她']), null);
  assert.equal(beats('售票员松手之前迟疑了一下', ['售票员']), null);
  assert.equal(beats('放下车票之后的空桌', ['售票员']), null);
  assert.equal(beats('信封放在茶几上，窗外雨声'), null);
  assert.equal(beats('无需拍到递出车票的动作', ['售票员']), null);
  assert.equal(beats('镜头推开，露出整张车票'), null, '运镜不是人物动作');
  assert.equal(beats(''), null);
  assert.equal(requiredChange(), null);
});

test('P0-2：逐镜续拍的精简回包带上保护理由，普通镜头不多带字段', () => {
  const base = { projectId: 'p', slot: 's', use: 'video', route: { ok: true, route: { method: 'manual' } }, request: { prompt: 'x' } };
  const protectedTier = compileShotTiers(lastTram).shots[1];
  const brief = compactMcpBody('prepare_generation', { use: 'next' }, { ...base, shotTier: protectedTier });
  assert.equal(brief.shotTier, undefined);
  assert.deepEqual(brief.protectedAction.beats, protectedTier.protectedAction.beats);
  assert.equal(brief.protectedAction.reason, protectedTier.reason);
  const plain = compactMcpBody('prepare_generation', { use: 'next' }, { ...base, shotTier: compileShotTiers(lastTram).shots[3] });
  assert.equal(plain.protectedAction, undefined);
});

// ---------- P0-3 模型建议 ----------

test('P0-3：候选范围未提供、为空、给定三种情况互不替代', () => {
  const ask = (availableFamilies, extra = {}) => recommendModelRoute({
    shot: { action: '售票员奔跑' }, currentFamily: 'seedance', availableFamilies, ...extra });

  const unverified = ask(undefined);
  assert.equal(unverified.catalog, 'unverified');
  assert.equal(unverified.recommended.family, 'seedance', '保留当前路线');
  assert.equal(unverified.switchSuggested, false);
  assert.deepEqual(unverified.alternatives, []);
  assert.match(unverified.reasons[0], /未核实/);
  assert.doesNotMatch(JSON.stringify(unverified), /kling/i, '不提用不了的型号');

  const empty = ask([]);
  assert.equal(empty.catalog, 'empty');
  assert.equal(empty.recommended, null, '目录明确为空时不回退到内置列表');
  assert.match(empty.reasons[0], /没有可用的视频模型/);

  const only = ask(['seedance']);
  assert.equal(only.recommended.family, 'seedance');
  assert.equal(only.switchSuggested, false);

  const wide = ask(['seedance', 'kling', 'veo', 'vidu']);
  assert.equal(wide.recommended.family, 'kling');
  assert.equal(wide.switchSuggested, true);
  assert.equal(wide.alternatives.length, 1, '默认只给一个备选');
  assert.equal(wide.reasons.length, 1, '默认只给一条主要理由');
  assert.equal(wide.ranking, undefined);
  assert.equal(ask(['seedance', 'kling', 'veo', 'vidu'], { includeRanking: true }).ranking.length, 4, '完整排名按需展开');

  // 目录里的型号不在能力表内：既不当成空，也不硬排。
  const unrated = ask(['sora']);
  assert.equal(unrated.recommended, null);
  assert.match(unrated.reasons[0], /不在能力表内/);

  // 参考图和声音不满足的型号先筛掉，再评分。
  const refs = ask(['seedance', 'kling'], { requirements: { refImages: 6 } });
  assert.equal(refs.recommended.family, 'seedance');
  const audio = recommendModelRoute({ shot: { action: '售票员奔跑' }, availableFamilies: ['hailuo'], requirements: { nativeAudio: true } });
  assert.equal(audio.recommended, null);
  assert.match(audio.reasons[0], /不带原生声音/);

  // 没有当前型号、目录也未核实时，不凭内置列表给建议。
  const blind = recommendModelRoute({ shot: { action: '售票员奔跑' } });
  assert.equal(blind.recommended, null);
  assert.equal(blind.switchSuggested, false);
});

const twoFailures = note => [1, 2].map(n => ({ id: 'v' + n, number: n, state: 'rejected', decision: { verdict: 'rejected', note } }));

test('P0-3：连续失败后的分流不推荐用不了的型号，也不回头推荐刚失败的型号', () => {
  const strategy = (availableFamilies, note = '画面发糊') => recommendFailureStrategy({
    shot: { action: '售票员奔跑' }, versions: twoFailures(note), currentFamily: 'seedance', availableFamilies });
  const mentionsSwitch = s => s.costOptions.some(o => o.action === 'switch_model_regen');

  const canSwitch = strategy(['seedance', 'kling']);
  assert.equal(canSwitch.primaryAction, 'switch_model');
  assert.match(canSwitch.reason, /Kling/);
  assert.equal(mentionsSwitch(canSwitch), true);

  for (const [label, families] of [['锁定或只有一个候选', ['seedance']], ['目录为空', []], ['目录未核实', undefined]]) {
    const s = strategy(families);
    assert.equal(s.primaryAction, 'adjust_within_model', label);
    assert.equal(s.routeAdvice.recommended, null, label + '：排除当前型号后没有候选，不循环推荐原型号');
    assert.equal(mentionsSwitch(s), false, label + '：成本选项不得暗示可以换模型');
    assert.doesNotMatch(s.reason, /Kling|Veo|切换至|改用/, label);
    assert.match(s.reason, /先在当前型号上调整/, label);
  }
  assert.match(strategy(['seedance']).reason, /没有别的型号可换/);
  assert.match(strategy(undefined).reason, /未核实/);

  const acting = strategy(['seedance'], '表情僵硬，口型对不上嘴');
  assert.equal(acting.primaryAction, 'restage_shot');
  assert.match(acting.reason, /改切法/);
  assert.doesNotMatch(acting.reason, /切换至/);
  assert.match(strategy(['seedance', 'kling'], '表情僵硬，口型对不上嘴').reason, /切换至 Kling/);

  // 路线没写型号、也没登记过型号时，不把首选说成“换”。范围里只有一个型号时，失败的只能是它。
  const unknownCurrent = recommendFailureStrategy({ shot: { action: '售票员奔跑' }, versions: twoFailures('画面发糊'), availableFamilies: ['seedance', 'kling'] });
  assert.match(unknownCurrent.reason, /未记录这几版所用的型号/);
  assert.doesNotMatch(unknownCurrent.reason, /改用/);
  const soleUnknown = recommendFailureStrategy({ shot: { action: '售票员奔跑' }, versions: twoFailures('画面发糊'), availableFamilies: ['seedance'] });
  assert.equal(soleUnknown.primaryAction, 'adjust_within_model');
  assert.equal(soleUnknown.routeAdvice.recommended, null);

  // 空间和造型问题本来就不靠换模型，保持原判断。
  assert.equal(strategy([], '站位错了，遮挡关系不对').primaryAction, 'previz');
  assert.equal(strategy([], '造型变了，服装不对').primaryAction, 'lock_first_frame');
});

test('P0-3：候选范围取自已选路线和当前目录', () => {
  const familyOf = detectVideoModelFamily;
  const mcp = (route, source = 'workspace') => ({ ok: true, source, route: { method: 'agent-mcp', server: 'mivo-tool', ...route } });
  const mcpCatalogs = { 'mivo-tool': { video: [
    { id: 'seedance-2.5', label: 'Seedance 2.5', supportedRatios: ['9:16', '16:9'] },
    { id: 'kling-2', label: '可灵 2.0', supportedRatios: ['16:9'] },
    { id: 'mystery-1', label: '未知型号' },
  ] } };

  const noCache = videoFamilyScope({ resolved: mcp({}), familyOf });
  assert.equal(noCache.families, null, '没有同步清单是“未核实”，不是“全部不可用”');
  assert.match(noCache.note, /还没有同步能力清单/);

  const cached = videoFamilyScope({ resolved: mcp({}), mcpCatalogs, familyOf });
  assert.deepEqual(cached.families, ['seedance', 'kling']);
  assert.equal(cached.unrated, 1);
  assert.equal(cached.locked, false);
  assert.deepEqual(videoFamilyScope({ resolved: mcp({}), mcpCatalogs, ratio: '9:16', familyOf }).families, ['seedance'], '画幅不支持的型号不进候选');
  assert.deepEqual(videoFamilyScope({ resolved: mcp({}), mcpCatalogs: { 'mivo-tool': { video: [] } }, familyOf }).families, [], '清单明确为空');

  const locked = videoFamilyScope({ resolved: mcp({ modelHint: 'seedance-2.5' }, 'project'), mcpCatalogs, familyOf });
  assert.deepEqual(locked.families, ['seedance'], '作品指定了型号，只在它身上给建议');
  assert.equal(locked.locked, true);
  assert.equal(locked.current, 'seedance');
  const preferred = videoFamilyScope({ resolved: mcp({ modelHint: 'seedance-2.5' }), mcpCatalogs, familyOf });
  assert.deepEqual(preferred.families, ['seedance', 'kling'], '工作区默认型号不算作品锁定');

  const catalogs = { cindy: { video: { reported: 'now', models: [
    { id: 'seedance-2.5', providerId: 'volc', name: 'Seedance 2.5', location: 'cloud' },
    { id: 'kling-2', providerId: 'kuaishou', name: 'Kling 2', location: 'cloud' },
  ] } } };
  const hostRoute = { ok: true, source: 'workspace', route: { method: 'host-model', host: 'cindy', modelId: 'seedance-2.5', providerId: 'volc' } };
  const grants = [{ capability: 'video', provider: 'cindy:volc' }];
  assert.deepEqual(videoFamilyScope({ resolved: hostRoute, catalogs, grants, familyOf }).families, ['seedance'], '没有外发授权的提供方不进候选');
  assert.deepEqual(videoFamilyScope({ resolved: hostRoute, catalogs, grants: null, familyOf }).families, ['seedance', 'kling']);
  assert.equal(videoFamilyScope({ resolved: { ...hostRoute, route: { ...hostRoute.route, host: 'other' } }, catalogs, familyOf }).families, null);

  const blocked = videoFamilyScope({ resolved: { ok: false, route: null }, catalogs, mcpCatalogs, familyOf });
  assert.equal(blocked.families, null);
  assert.match(blocked.note, /尚未就绪/);
});

// ---------- 接到真实的生成准备上 ----------

test('P0-2 与 P0-3：生成准备的静图选项、模型建议与分流理由一致', async t => {
  const root = tmp('prepare');
  const works = path.join(root, 'works');
  fs.mkdirSync(works, { recursive: true });
  const svc = await startService({ home: path.join(root, 'home'), port: 0, pollMs: 50 });
  t.after(async () => { await svc.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const hostToken = svc.workspace.addHost('cindy');
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let rpcId = 0;
  const mcpCall = async (name, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + hostToken, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await res.json();
    assert.ok(!body.error && !body.result?.isError, `MCP ${name} 报错: ${JSON.stringify(body.result?.structuredContent || body.error)}`);
    return body.result.structuredContent;
  };
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: 'POST', headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    const data = await r.json();
    assert.ok(r.status < 400, `WEB ${route} (${r.status}): ${JSON.stringify(data)}`);
    return data;
  };

  const pid = (await mcpCall('manage_project', { action: 'create', title: '末班车', path: path.join(works, '末班车') })).projectId;
  for (const capability of ['image', 'video']) {
    await web('/routing', { scope: 'project', projectId: pid, capability, value: { method: 'agent-mcp', server: 'mivo-local' } });
    await web(`/projects/${pid}/grants`, { capability, provider: 'mcp:mivo-local', allowed: true });
  }
  const assets = await mcpCall('save_content', { projectId: pid, kind: 'assets', expectedBase: null, operationId: 'op-assets', value: [
    { type: 'style', name: '整体画风', description: '冷调悬疑写实' },
    { type: 'character', name: '售票员', appearance: '男，35岁，清瘦短发', costume: '深蓝旧制服' },
    { type: 'scene', name: '末班电车', description: '雨夜的旧电车车厢，昏黄顶灯' },
  ] });
  if (assets.state === 'candidate') await web(`/projects/${pid}/revisions/${assets.id}/approve`, { operationId: 'op-ok-assets' });
  for (const [n, [asset, color]] of [['售票员', '0xe2e8f0'], ['末班电车', '0x38bdf8']].entries()) {
    const file = path.join(root, 'asset-' + n + '.png');
    await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x1e293b:size=720x1280:d=1',
      '-vf', `drawbox=x=iw*0.2:y=ih*0.2:w=iw*0.6:h=ih*0.5:color=${color}:t=fill`, '-frames:v', '1', file]);
    const att = await mcpCall('attach_media', { projectId: pid, asset, use: 'portrait', path: file, operationId: 'op-att-asset-' + n });
    await web(`/projects/${pid}/media/${att.media.id}/decide`, { verdict: 'approve', operationId: 'op-ok-asset-' + n });
  }
  const shots = [...lastTram, { id: 's005', seq: 5, duration: 4, characters: ['售票员'], framing: '中景', action: '售票员奔跑着追向驶离的电车' }]
    .map(s => ({ scene: '末班电车', camera: '固定', lighting: '车厢顶灯', prop_refs: [], image_prompt: s.action, video_prompt: s.action + '。', ...s }));
  const board = await mcpCall('save_content', { projectId: pid, kind: 'storyboard', episode: 1, expectedBase: null, operationId: 'op-sb',
    value: { episode: 1, shots } });
  if (board.state === 'candidate') await web(`/projects/${pid}/revisions/${board.id}/approve`, { operationId: 'op-ok-sb' });

  // 整集检查与单镜准备给出同一个结论。
  const stage = await mcpCall('inspect_stage', { projectId: pid, kind: 'storyboard', episode: 1 });
  assert.deepEqual(stage.shotTierReport.shots.slice(0, 4).map(s => s.tierId), ['hero_premium', 'standard_i2v', 'static_25d', 'standard_i2v']);
  const release = await mcpCall('prepare_generation', { projectId: pid, episode: 1, shot: 2, use: 'video' });
  assert.equal(release.localRenderCall, undefined, '松手镜不给本机静图直出的选项');
  assert.equal(release.shotTier.tierId, 'standard_i2v');
  assert.match(release.shotTier.reason, /松开手/);
  assert.deepEqual(release.shotTier.protectedAction.beats, ['售票员把车票放在桌上', '松开手', '手指离开车票']);
  assert.equal(release.reserved, undefined, '撤掉静图建议不会自动预留或下单');
  const date = await mcpCall('prepare_generation', { projectId: pid, episode: 1, shot: 3, use: 'video' });
  assert.equal(date.localRenderCall?.eligible, true, '日期特写仍可用静图');
  assert.equal(date.shotTier.tierId, 'static_25d');

  // 默认关闭多模型推荐时，常规准备不新增型号建议。
  const run5 = extra => mcpCall('prepare_generation', { projectId: pid, episode: 1, shot: 5, use: 'video', ...extra });
  assert.equal((await run5()).modelMatrixAdvice, undefined);
  await web(`/projects/${pid}/kickoff`, { policies: { planDefaults: { multiModelRouting: true } }, draft: true });

  // 目录未核实：MCP 还没同步过能力清单。
  const unverified = (await run5()).modelMatrixAdvice;
  assert.equal(unverified.catalog, 'unverified');
  assert.equal(unverified.switchSuggested, false);
  assert.doesNotMatch(JSON.stringify(unverified), /kling/i);

  // 目录里只有 Seedance：建议留在范围内。
  const sync = list => mcpCall('report_host', { host: 'cindy', executionLocation: 'local',
    supports: { sessionClaim: true, query: true, cancel: true }, mcpServer: 'mivo-local', mcpCapabilities: { video: list } });
  await sync([{ id: 'seedance-2.5', label: 'Seedance 2.5' }]);
  const only = (await run5()).modelMatrixAdvice;
  assert.equal(only.catalog, 'known');
  assert.equal(only.recommended.family, 'seedance');
  assert.doesNotMatch(JSON.stringify(only), /kling/i);

  // 连续两版被退回后请求详情：只有一个型号时不建议换模型。
  for (const n of [1, 2]) {
    // 两版内容不同，才会各算一版。
    const clip = path.join(root, 'take-' + n + '.mp4');
    await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=360x640:rate=24:d=4,hue=h=${n * 90}`,
      '-f', 'lavfi', '-i', `sine=frequency=${n * 220}:duration=4`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip]);
    const gen = await mcpCall('record_generation', { projectId: pid, action: 'reserve', episode: 1, shot: 5, use: 'video', operationId: 'op-res-' + n });
    await mcpCall('record_generation', { projectId: pid, action: 'submitted', generationId: gen.generation.id,
      jobId: 'job-' + n, reportedModel: 'seedance-2.5', operationId: 'op-sub-' + n });
    const att = await mcpCall('attach_media', { projectId: pid, generationId: gen.generation.id, path: clip, operationId: 'op-att-' + n });
    await web(`/projects/${pid}/media/${att.media.id}/decide`, { verdict: 'reject', note: '画面发糊', operationId: 'op-rej-' + n });
  }
  const stuck = (await run5({ includeDetails: true })).failureStrategy;
  assert.equal(stuck.failedCount, 2);
  assert.equal(stuck.primaryAction, 'adjust_within_model');
  assert.doesNotMatch(JSON.stringify(stuck), /kling|switch_model/i);

  // 目录里多了可灵：这时才建议换。
  await sync([{ id: 'seedance-2.5', label: 'Seedance 2.5' }, { id: 'kling-2', label: '可灵 2.0' }]);
  const open = (await run5({ includeDetails: true })).failureStrategy;
  assert.equal(open.primaryAction, 'switch_model');
  assert.match(open.reason, /Kling/);
  assert.ok(open.costOptions.some(o => o.action === 'switch_model_regen'));
});
