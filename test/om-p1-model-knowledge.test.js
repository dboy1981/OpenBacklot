// 《OpenBacklot 借鉴 OpenMontage 的优化方案》4.7（P1-7）：模型写法的依据记录，以及参考图被去掉时让 Agent 看得到。
// 各家族的写法还没有对照官方文档核对过，记录里如实标着“未核对”。这里只保证记录和代码行为一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { run, locate } from '../packages/media/tools.js';
import { compileVideoPrompt, detectVideoModelFamily, modelKnowledgeManual, VIDEO_FAMILY_KNOWLEDGE } from '../packages/production/model-prompt.js';
import { MODEL_FAMILY_PROFILES } from '../packages/production/model-routing-matrix.js';

const SAMPLE_MODEL = { 'minimax-h3': 'minimax-h3', hailuo: 'hailuo-02', seedance: 'doubao-seedance-2-0', kling: 'kling-v2-master',
  wan: 'wan-2.6', veo: 'veo-3.1', vidu: 'vidu-q3' };
const sample = { body: '镜头1【中景】0–4秒：林晚@图片1 转身面向车窗，{谁掉的车票？}<雨声>', shot: { duration: 4, framing: '中景', camera: '固定', characters: ['林晚'] },
  extras: [], sceneLock: '', directorOptics: '', references: [{ name: '林晚', role: 'portrait', mediaId: 'm1' }] };

test('每个能识别的家族都有一条记录，记录里的参考图处理和实际编译一致', () => {
  assert.deepEqual(Object.keys(VIDEO_FAMILY_KNOWLEDGE).sort(), Object.keys(SAMPLE_MODEL).sort());
  assert.deepEqual(Object.keys(VIDEO_FAMILY_KNOWLEDGE).sort(), Object.keys(MODEL_FAMILY_PROFILES).sort(), '和型号能力表覆盖同一批家族');
  for (const [family, model] of Object.entries(SAMPLE_MODEL)) {
    const route = { ok: true, model: { id: model } };
    assert.equal(detectVideoModelFamily(route), family);
    const compiled = compileVideoPrompt(route, sample);
    const record = VIDEO_FAMILY_KNOWLEDGE[family];
    assert.equal(compiled.promptFormat, family);
    assert.ok(compiled.prompt.includes('谁掉的车票'), family + ' 的写法保留台词原文');
    assert.equal(compiled.keepStagingPropRefs, record.refs, family + ' 是否带站位图和道具图，记录要和编译器一致');
    assert.ok(record.label && record.versions && record.format);
    // 没有核对过就不能填日期，也不能凭印象补出处。
    if (record.checked === null) assert.deepEqual(record.sources, [], family + ' 未核对时不列出处');
    else { assert.match(record.checked, /^\d{4}-\d{2}-\d{2}$/); assert.ok(record.sources.length, family + ' 填了核对日期就要有出处'); }
  }
  assert.equal(compileVideoPrompt({ ok: true, model: { id: 'vid-1' } }, sample), null, '认不出的型号不套任何家族的写法');

  const manual = modelKnowledgeManual();
  for (const k of Object.values(VIDEO_FAMILY_KNOWLEDGE)) assert.ok(manual.includes(`## ${k.label}（`));
  assert.match(manual, /最近核对：未核对/);
  assert.match(manual, /实测（2026-12-02）：含真人脸的参考图会被拒/);
});

async function clip(file, duration) {
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=duration=${duration}:size=360x640:rate=24`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${duration}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
}

test('已识别型号、未知型号、直接提交提示词三条路径：去掉参考时说明用途和原因，没去掉时不提', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-om-model-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0, pollMs: 50 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('cindy');
  let rpc = 0;
  const agent = async (name, args = {}) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }) });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, { method: 'POST', headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(r.status, 200, route + ' ' + await r.clone().text());
    return r.json();
  };
  await agent('report_host', { host: 'cindy', executionLocation: 'local', supports: { image: ['generate'], video: ['generate'] },
    catalog: { image: [{ id: 'img-1', providerId: 'p', name: 'img-1', location: 'local' }], video: [{ id: 'vid-1', providerId: 'p', name: 'vid-1', location: 'local' }] } });
  const { projectId: pid } = await agent('manage_project', { action: 'create', path: path.join(dir, 'work'), title: '写法测试', preset: 'quick_shoot' });
  await agent('manage_project', { projectId: pid, action: 'kickoff_apply', preset: 'quick_shoot', grantEffectiveDefaults: true, userConfirmation: '同意测试项目外发到默认路由' });
  await web(`/projects/${pid}/policies`, { assetPrepPolicy: { missingRefMode: 'text_fallback' } });
  await web(`/projects/${pid}/grants`, { capability: 'video', provider: 'mcp:mivo-tool', allowed: true });
  const useModel = modelHint => web('/routing', { scope: 'project', projectId: pid, capability: 'video', value: { method: 'agent-mcp', server: 'mivo-tool', modelHint } });
  await useModel('vid-1');
  const save = async (kind, body) => {
    const rev = await agent('save_content', { kind, projectId: pid, expectedBase: null, operationId: 'op-' + kind, ...body });
    assert.ok(rev.id, JSON.stringify(rev.error));
    await web(`/projects/${pid}/revisions/${rev.id}/approve`, { operationId: 'ok-' + kind });
  };
  await save('assets', { value: [
    { type: 'style', name: '整体画风', description: '写实电影感' },
    { type: 'scene', name: '站台', description: '雨夜的电车终点站，冷蓝路灯' },
    { type: 'character', name: '林晚', appearance: '二十多岁女子，短发', costume: '深蓝制服' }] });
  await save('episode', { episode: 1, title: '第一集', text: '【场景1】站台\n△林晚拾起车票。\n△林晚转身面向车窗。' });
  const portrait = async (asset, n) => {
    const file = path.join(dir, 'asset-' + n + '.png');
    await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x1e293b:size=720x1280:d=1',
      '-vf', 'drawbox=x=iw*0.2:y=ih*0.2:w=iw*0.6:h=ih*0.5:color=0xe2e8f0:t=fill', '-frames:v', '1', file]);
    const att = await agent('attach_media', { projectId: pid, asset, use: 'portrait', path: file, operationId: 'att-asset-' + n });
    assert.ok(att.media?.id, JSON.stringify(att.error ?? att));
    await web(`/projects/${pid}/media/${att.media.id}/decide`, { verdict: 'approve', operationId: 'ok-asset-' + n });
  };
  await portrait('站台', 1);
  const shot = (seq, action, extra) => ({ id: 's00' + seq, seq, duration: 4, scene: '站台', characters: ['林晚'], framing: '中景', camera: '固定', action,
    image_prompt: '中景，雨夜站台，' + action, video_prompt: '中景，雨夜站台，' + action + '，没有台词。', end_state: action, ...extra });
  await save('storyboard', { episode: 1, value: { shots: [
    shot(1, '林晚弯腰拾起车票后站直', { first_frame_source: 'independent', first_frame_reason: '开场首镜' }),
    shot(2, '林晚攥紧车票转身面向车窗', { first_frame_source: 'previous_tail', first_frame_reason: '接第 1 镜尾帧' })] } });
  const file = path.join(dir, 's1.mp4');
  await clip(file, 4);
  const att = await agent('attach_media', { projectId: pid, episode: 1, shot: 1, use: 'video', path: file, operationId: 'att-1' });
  assert.ok(att.media?.id, JSON.stringify(att.error ?? att));
  await web(`/projects/${pid}/media/${att.media.id}/decide`, { verdict: 'approve', operationId: 'ok-s1' });
  const prepare = extra => agent('prepare_generation', { projectId: pid, episode: 1, shot: 2, use: 'video', ...extra });

  // 角色还没有定妆照：改用文字补位，提示词不按型号重写，站位帧不带，原因写的是这件事。
  const fallback = await prepare();
  assert.equal(fallback.error, undefined, JSON.stringify(fallback.error));
  assert.match(fallback.request.referencesRemoved[0].reason, /有角色缺参考图，改用文字描述补位/);
  await portrait('林晚', 2);

  // 未知型号：站位帧被去掉，说明是哪张、做什么用、为什么。
  const unknown = await prepare();
  assert.equal(unknown.error, undefined, JSON.stringify(unknown.error));
  assert.ok(!unknown.request.references.some(r => r.role === 'staging'));
  assert.deepEqual(unknown.request.referencesRemoved.map(r => [r.name, r.role, r.use]), [['第 1 镜成片的最后一帧', 'staging', '延续上一镜的站位和间距']]);
  assert.match(unknown.request.referencesRemoved[0].reason, /当前路线的型号没有对应的写法/);
  assert.match(unknown.direction.notes[0], /^这次没有带「第 1 镜成片的最后一帧」（延续上一镜的站位和间距）：当前路线的型号没有对应的写法/);
  assert.equal(unknown.modelMatrixAdvice, undefined, '没开多模型建议时不附带排名');

  // 用户直接提交提示词：参考已经定了，提示照样给。
  const direct = await prepare({ director: { prompt: '中景，雨夜站台，林晚攥紧车票转身面向车窗，没有台词。' } });
  assert.equal(direct.error, undefined, JSON.stringify(direct.error));
  assert.equal(direct.request.promptFormat, 'direct');
  assert.match(direct.direction.notes[0], /^这次没有带「第 1 镜成片的最后一帧」/);

  // 已识别且会交代用途的型号：站位帧随请求提交，不多说一句。
  await useModel('doubao-seedance-2-0');
  const seedance = await prepare();
  assert.equal(seedance.request.promptFormat, 'seedance', JSON.stringify(seedance.error ?? seedance.route));
  assert.ok(seedance.request.references.some(r => r.role === 'staging'));
  assert.equal(seedance.request.referencesRemoved, undefined);
  assert.ok(!(seedance.direction.notes ?? []).some(n => n.startsWith('这次没有带')));

  // 已识别但写法不交代用途的型号：原因写的是这个家族。
  await useModel('hailuo-02');
  const hailuo = await prepare();
  assert.equal(hailuo.request.promptFormat, 'hailuo');
  assert.match(hailuo.request.referencesRemoved[0].reason, /^MiniMax \/ Hailuo 的写法不交代这类参考的用途$/);

  // 第 1 镜本来就没有站位帧和道具图：什么都不加。
  const first = await agent('prepare_generation', { projectId: pid, episode: 1, shot: 1, use: 'video' });
  assert.equal(first.request?.referencesRemoved, undefined);
});
