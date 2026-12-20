// Specialized Studios test suite:
// 1. Music MV Studio (song structure analysis, beat/drop slot choreography, 4 genres, 1-3 variants + real FFmpeg batch render)
// 2. UA Ad Creative Studio (4-act funnel, 5 platforms, 3s hook audit, brand logo layer, 1-4 A/B/C/D fission + real FFmpeg batch render)
// 3. Studio static serving check for /edit-mv-ad.js

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { resolveMvNarration, runMvOperation } from '../apps/service/edit-mv.js';
import { run } from '../packages/media/tools.js';
import { MV_PRESET_NAMES, buildMvSlots, buildMvVariants } from '../packages/media/mv-engine.js';
import { AD_TEMPLATE_NAMES, AD_PLATFORM_NAMES, auditAdCreative, buildAdVariants } from '../packages/media/ad-engine.js';

test('音乐 MV 引擎：4 套流派预设、段落与爆点槽位编排及 3 变体生成', () => {
  assert.deepEqual([...MV_PRESET_NAMES].sort(), ['cinematic_ballad', 'cyber_edm', 'kpop_performance', 'retro_film']);

  const song = {
    ok: true,
    duration: 24,
    bpm: 120,
    beatSec: 0.5,
    barSec: 2.0,
    beats: Array.from({ length: 48 }, (_, i) => ({ t: i * 0.5, bar: Math.floor(i / 4) + 1, beat: (i % 4) + 1 })),
    downbeats: Array.from({ length: 12 }, (_, i) => i * 2),
    sections: [
      { index: 1, label: 'A', role: 'intro', roleName: '前奏', start: 0, end: 4, energy: 0.2 },
      { index: 2, label: 'B', role: 'verse', roleName: '主歌', start: 4, end: 12, energy: 0.5 },
      { index: 3, label: 'C', role: 'chorus', roleName: '副歌', start: 12, end: 20, energy: 0.9 },
      { index: 4, label: 'D', role: 'outro', roleName: '尾奏', start: 20, end: 24, energy: 0.25 }
    ],
    drops: [{ t: 12.0, bar: 7, beat: 1, strength: 0.92, kind: 'drop' }]
  };

  const { slots, dropCount } = buildMvSlots(song, { presetKey: 'cyber_edm', density: 'normal', targetDuration: 20 });
  assert.ok(slots.length >= 6);
  assert.equal(dropCount, 1, '应精准命中 12.0s 副歌爆点');
  assert.equal(slots.find(s => s.isDrop)?.start, 12);

  const assets = [
    { id: 'v1', kind: 'video', name: 'stage.mp4', duration: 6, width: 1280, height: 720, hasAudio: true },
    { id: 'v2', kind: 'video', name: 'close.mp4', duration: 6, width: 1280, height: 720, hasAudio: true },
    { id: 'm1', kind: 'audio', name: 'track.wav', duration: 24 }
  ];
  const highlights = new Map([
    ['v1', { assetId: 'v1', peaks: [{ start: 1, end: 4, energy: 0.92 }] }],
    ['v2', { assetId: 'v2', peaks: [{ start: 0.5, end: 3.5, energy: 0.45 }] }]
  ]);

  const mv = buildMvVariants({
    basePlan: { clips: [], ratio: 'auto', music: null, volume: 0.18, subtitle: null },
    assets,
    musicAsset: assets[2],
    song,
    highlights,
    spec: { preset: 'kpop_performance', targetDuration: 16, variants: 3 }
  });
  assert.equal(mv.variants.length, 3);
  assert.ok(mv.variants.every(v => v.ratio === '16:9' && v.plan.ratio === '16:9'));
  const portrait = { ...assets[0], id: 'portrait', width: 720, height: 1280 };
  for (const [initial, requested, expected] of [
    ['auto', undefined, '9:16'], ['auto', 'auto', '9:16'], ['1:1', undefined, '1:1'],
    ['16:9', undefined, '16:9'], ['16:9', '9:16', '9:16'], ['9:16', '16:9', '16:9']
  ]) {
    const basePlan = { ratio: initial, clips: [{ id: portrait.id }] };
    const result = buildMvVariants({ basePlan, assets: [...assets, portrait], musicAsset: assets[2], song, highlights,
      spec: { preset: 'cyber_edm', ratio: requested, variants: 3 } });
    assert.ok(result.variants.every(v => v.plan.ratio === expected && v.ratio === expected));
    assert.equal(basePlan.ratio, initial);
  }
  assert.equal(mv.variants[0].key, 'signature');
  assert.equal(mv.variants[1].key, 'hyper_cut');
  assert.equal(mv.variants[2].key, 'cinematic_flow');
  assert.ok(mv.variants[1].slotCount >= mv.variants[2].slotCount, '高燃快切版镜头数应多于氛围长镜版');
  assert.ok(mv.variants[0].plan.clips.some(c => c.transitionIn?.type === 'fadewhite'), '爆点应自动配置闪白转场');
});

test('买量广告引擎：4 行业模板、5 渠道安全区体检与 4 变体裂变矩阵', () => {
  assert.deepEqual([...AD_TEMPLATE_NAMES].sort(), ['app_growth', 'brand_hype', 'ecommerce_promo', 'game_ua']);
  assert.deepEqual([...AD_PLATFORM_NAMES].sort(), ['douyin', 'tiktok', 'universal', 'wechat', 'youtube']);

  const assets = [
    { id: 'v1', kind: 'video', name: 'battle_boss.mp4', duration: 6, width: 1280, height: 720, hasAudio: true },
    { id: 'v2', kind: 'video', name: 'gacha_ssr.mp4', duration: 6, width: 1280, height: 720, hasAudio: true },
    { id: 'logo', kind: 'image', name: 'game_logo.png', duration: 3, width: 256, height: 256, hasAudio: false },
    { id: 'bgm', kind: 'audio', name: 'epic_bgm.wav', duration: 15 }
  ];
  const highlights = new Map([
    ['v1', { assetId: 'v1', peaks: [{ start: 0.5, end: 3.5, energy: 0.95 }, { start: 3.5, end: 6, energy: 0.6 }] }],
    ['v2', { assetId: 'v2', peaks: [{ start: 1, end: 4, energy: 0.8 }] }]
  ]);

  const audit = auditAdCreative({
    plan: { clips: [], ratio: 'auto', music: 'bgm' },
    assets,
    highlights,
    platformKey: 'douyin',
    templateKey: 'game_ua'
  });
  assert.ok(audit.overallScore >= 70);
  assert.ok(audit.hookScore >= 85);
  assert.equal(audit.recommendedRatio, '9:16');
  assert.equal(audit.checks.length, 5);

  const built = buildAdVariants({
    basePlan: { clips: [], ratio: 'auto', music: 'bgm', volume: 0.2, subtitle: null },
    assets,
    highlights,
    spec: {
      template: 'game_ua',
      platform: 'douyin',
      targetDuration: 15,
      variants: 4,
      hookText: '开局一击清屏！',
      sellingPoints: ['gacha', '全屏技能爆发'],
      ctaText: '立即下载领十连',
      logoAssetId: 'logo'
    }
  });

  assert.equal(built.variants.length, 4);
  assert.deepEqual(built.variants.map(v => v.key), ['hook_high_energy', 'hook_fast_cut', 'hook_hero_slowmo', 'hook_clean_convert']);
  // Verify brand logo circular overlay layer & safe-zone callouts
  const first = built.variants[0];
  assert.equal(first.plan.ratio, '9:16');
  assert.equal(first.plan.layers.length, 1);
  assert.equal(first.plan.layers[0].assetId, 'logo');
  assert.equal(first.plan.layers[0].mask.shape, 'circle');
  assert.ok(first.plan.callouts.some(c => c.title.includes('开局一击清屏') && c.anchor === 'top_left'));
  assert.ok(first.plan.callouts.some(c => c.title.includes('立即下载') && c.anchor === 'center_card'));
});

test('MV 同批长短候选按实际时长独立判断，与渲染的 2 毫秒容差一致', () => {
  const narration = Object.freeze({ enabled: true, volume: 1, cues: [{ end: 12 }], subtitleId: 'voice' });
  const plan = Object.freeze({ narration, subtitle: 'lyrics' });
  const variants = [11.997, 11.998, 13].map(duration => ({ duration, plan }));
  for (const variant of variants) resolveMvNarration(variant);
  assert.deepEqual(variants.map(v => v.plan.narration.enabled), [false, true, true]);
  assert.equal(variants[0].plan.subtitle, 'lyrics');
  assert.equal(variants[1].plan, plan);
  assert.equal(variants[2].narrationOmitted, undefined);
});

test('MV 工坊不把唯一的旁白音轨自动选作配乐', async () => {
  const assets = [{ id: 'voice', kind: 'audio' }];
  for (const music of [null, 'voice']) {
    const plan = { music, narration: { assetId: 'voice', enabled: true } };
    await assert.rejects(runMvOperation({ s: { plan, assets }, spec: { action: 'analyze' } }), /请先导入音乐文件/);
  }
});

test('端到端集成：音乐 MV 工坊 & 买量广告工坊（分析/体检/策划/应用/批量 FFmpeg 渲染 + 静态资源校验）', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-mv-ad-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => {
    await svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Verify /edit-mv-ad.js is served cleanly by workbench HTTP server
  const jsRes = await fetch(`${svc.url}/edit-mv-ad.js`);
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get('content-type'), /javascript/);

  const token = svc.workspace.addHost('codex');
  const callTool = async (name, args) => {
    const res = await fetch(`${svc.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await res.json();
    assert.equal(body.error, undefined, JSON.stringify(body.error));
    return JSON.parse(body.result.content[0].text);
  };

  // Synthetic assets
  const v1 = path.join(dir, 'battle_action.mp4');
  const v2 = path.join(dir, 'gacha_show.mp4');
  const logo = path.join(dir, 'brand_logo.png');
  const songFile = path.join(dir, 'edm_120bpm.wav');

  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=4', '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', v1]);
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'smptebars=s=320x180:r=30:d=4', '-f', 'lavfi', '-i', 'sine=f=660:r=48000:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', v2]);
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x22aaff:s=160x160:d=0.1', '-frames:v', '1', logo]);
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i',
    'aevalsrc=(0.25+0.65*gt(t\\,4.0))*sin(2*PI*88*t)*exp(-14*mod(t\\,0.5)):s=48000:d=8', songFile]);

  const created = await callTool('manage_project', { action: 'create', mode: 'edit', path: path.join(dir, 'MV与买量专项'), title: 'MV与买量专项' });
  const projectId = created.projectId;
  const edit = (cutPlan, revision, mode = 'preview') => callTool('compose_episode', {
    projectId, episode: 1, action: 'edit', revision, cutPlan, mode
  });

  let state = await edit({ op: 'import', sources: [v1, v2, logo, songFile] }, 0);
  const logoAsset = state.assets.find(a => a.name === 'brand_logo.png');
  assert.ok(logoAsset);

  // Check catalog exposes MV & Ad presets
  const cat = await edit({ op: 'effects_catalog' });
  assert.ok(cat.catalog.mvPresets.cyber_edm && cat.catalog.adTemplates.game_ua && cat.catalog.adPlatforms.douyin);

  // ── 1. Music MV workflow: analyze -> plan -> apply -> batch render (2 variants) ──
  const mvAnalyze = await edit({ op: 'mv', action: 'analyze' });
  assert.equal(mvAnalyze.mv.action, 'analyze');
  assert.equal(mvAnalyze.mv.presets.kpop_performance.ratio, '16:9');
  assert.equal(cat.catalog.mvPresets.kpop_performance.ratio, '16:9');
  assert.equal(mvAnalyze.mv.song.ok, true);
  assert.ok(mvAnalyze.mv.song.sections.length >= 1);

  const mvPlan = await edit({ op: 'mv', action: 'plan', preset: 'cyber_edm', targetDuration: 6, variants: 3 });
  assert.equal(mvPlan.mv.variants.length, 3);

  const mvApplied = await edit({ op: 'mv', action: 'apply', preset: 'cyber_edm', targetDuration: 6, variants: 2, variantIndex: 0 }, state.revision);
  assert.equal(mvApplied.mv.appliedVariant, 'signature');
  state = await edit({ op: 'read' });
  assert.ok(state.plan.clips.length >= 2);
  assert.equal(state.plan.grade, 'cyber_neon');
  assert.equal(state.plan.ratio, '16:9');

  const mvRenderStart = await edit({ op: 'mv', action: 'render', preset: 'kpop_performance', targetDuration: 5, variants: 2 }, state.revision, 'preview');
  let mvBrief = mvRenderStart;
  for (let i = 0; i < 30; i++) {
    mvBrief = await edit({ op: 'read', jobId: mvRenderStart.job.id, waitMs: 3000 });
    if (mvBrief.job?.state !== 'running') break;
  }
  assert.equal(mvBrief.job.state, 'done', JSON.stringify(mvBrief.job));
  assert.equal(mvBrief.job.results.length, 2, 'MV 批量渲染应产出 2 个候选 MP4');
  const rendered = await edit({ op: 'read' });
  for (const id of mvBrief.job.results) {
    const output = rendered.outputs.find(o => o.id === id);
    assert.equal(output.variant.mv.ratio, '16:9');
    assert.deepEqual([output.width, output.height], [640, 360]);
  }

  await t.test('版本回收站按完整批次移动，恢复原顺序、素材和剪辑草稿', async () => {
    const [a,b] = mvBrief.job.results;
    const move = (op, ids, rev = rendered.revision) => edit({ op, ids }, rev);
    assert.ok((await move('trash_outputs', [a], rendered.revision - 1)).error);
    assert.ok((await move('trash_outputs', [a, logoAsset.id])).error);
    assert.deepEqual((await edit({ op: 'read' })).outputs, rendered.outputs);
    const first = await move('trash_outputs', [b,b]);
    assert.deepEqual(first.outputs.map(o=>o.id), [a]);
    assert.deepEqual(first.trashedOutputs.map(o=>o.id), [b]);
    const empty = await move('trash_outputs', [a]);
    assert.deepEqual(empty.outputs, []);
    assert.deepEqual(empty.plan, rendered.plan);
    assert.equal(empty.revision, rendered.revision);
    assert.deepEqual(empty.history, rendered.history);
    assert.ok((await edit({ op: 'adopt', id: b }, rendered.revision)).error);
    for (const o of empty.trashedOutputs) assert.ok(fs.existsSync(path.join(dir, 'MV与买量专项', o.file)));
    const restored = await move('restore_outputs', [b,a]);
    assert.deepEqual(restored.outputs, rendered.outputs);
    assert.equal(restored.trashedOutputs, undefined);
    await move('trash_outputs', [b,a]);
    await move('restore_outputs', [b]);
    await move('restore_outputs', [a]);
    assert.deepEqual((await edit({ op: 'read' })).outputs, rendered.outputs);
  });

  // ── 2. UA Ad Creative workflow: audit -> plan (4 variants) -> apply -> batch render (2 variants with logo layer) ──
  const adAudit = await edit({ op: 'ad', action: 'audit', template: 'game_ua', platform: 'douyin' });
  assert.ok(adAudit.ad.audit.overallScore > 0 && adAudit.ad.audit.checks.length === 5);

  const adPlan = await edit({
    op: 'ad', action: 'plan', template: 'game_ua', platform: 'douyin',
    targetDuration: 8, variants: 4,
    hookText: '开局高燃连击！', sellingPoints: ['gacha', '大招秒杀'], ctaText: '立即下载',
    logoAssetId: logoAsset.id, includeCallouts: false // keep fast render without Chrome dependency
  });
  assert.equal(adPlan.ad.variants.length, 4);

  const adApplied = await edit({
    op: 'ad', action: 'apply', template: 'game_ua', platform: 'douyin',
    targetDuration: 8, variants: 2, variantIndex: 0,
    logoAssetId: logoAsset.id, includeCallouts: false
  }, state.revision);
  assert.equal(adApplied.ad.appliedVariant, 'hook_high_energy');
  state = await edit({ op: 'read' });
  assert.equal(state.plan.ratio, '9:16');
  assert.equal(state.plan.layers.length, 1);

  const adRenderStart = await edit({
    op: 'ad', action: 'render', template: 'game_ua', platform: 'douyin',
    targetDuration: 6, variants: 2,
    logoAssetId: logoAsset.id, includeCallouts: false
  }, state.revision, 'preview');
  let adBrief = adRenderStart;
  for (let i = 0; i < 30; i++) {
    adBrief = await edit({ op: 'read', jobId: adRenderStart.job.id, waitMs: 3000 });
    if (adBrief.job?.state !== 'running') break;
  }
  assert.equal(adBrief.job.state, 'done', JSON.stringify(adBrief.job));
  assert.equal(adBrief.job.results.length, 2, '买量广告裂变渲染应产出 2 个 A/B 候选 MP4');

  await t.test('10 秒 MV 可避开超长旁白，保留独立歌词，应用后可撤销', async () => {
    const root = path.join(dir, '短版旁白');
    const project = await callTool('manage_project', { action: 'create', mode: 'edit', path: root, title: '短版旁白' });
    const compose = (cutPlan, revision) => callTool('compose_episode', {
      projectId: project.projectId, episode: 1, action: 'edit', mode: 'preview', revision, cutPlan, includeDetails: true
    });
    const wait = async result => {
      assert.ok(result.job, result.error?.message);
      for (let i = 0; i < 15 && result.job.state === 'running'; i++) {
        result = await compose({ op: 'read', jobId: result.job.id, waitMs: 3000 });
      }
      assert.equal(result.job.state, 'done', result.job.error);
      return result;
    };

    const music = path.join(dir, 'long-track.wav');
    const lyrics = path.join(dir, 'lyrics.srt');
    await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=220:r=48000:d=20', music]);
    fs.writeFileSync(lyrics, '1\n00:00:01,000 --> 00:00:03,000\n独立歌词\n');
    const bin = await compose({ op: 'import', sources: [songFile], libraryOnly: true }, 0);
    const imported = await compose({ op: 'import', sources: [logo, music, lyrics] }, bin.revision);
    const base = await compose({ op: 'patch', changes: [{ op: 'set', clip: 1, start: 0, end: 18 }] }, imported.revision);
    assert.equal(base.duration, 18, base.error?.message);
    // Reuse the 8 s synthetic recording as a voice track, with its last cue beyond the cut.
    await wait(await compose({
      op: 'narration', action: 'generate', cues: [{ start: 5, end: 14, text: '片尾旁白', assetId: bin.assets[0].id }]
    }, base.revision));
    const voice = await compose({ op: 'read' });
    const mv = { op: 'mv', action: 'plan', targetDuration: 10, variants: 1 };
    const plan = async options => {
      const res = await compose({ ...mv, ...options });
      assert.ok(res.mv, res.error?.message);
      return res.mv.variants[0];
    };
    assert.ok(voice.plan.subtitle);
    assert.equal((await plan()).plan.subtitle, voice.plan.subtitle, '独立歌词应保留');
    const original = await compose({
      op: 'patch', changes: [{ op: 'settings', subtitle: voice.plan.narration.subtitleId }]
    }, voice.revision);
    const narration = original.plan.narration;
    assert.equal(original.plan.subtitle, narration.subtitleId);
    assert.equal(narration.enabled, true);
    const short = await plan();
    assert.equal(short.estimatedDuration, 10);
    assert.equal(short.narrationOmitted, true);
    assert.deepEqual(short.plan.narration, { ...narration, enabled: false });
    assert.equal(short.plan.subtitle, null, '仅取消选用与旁白配套的字幕');
    assert.deepEqual((await plan({ targetDuration: 18 })).plan.narration, narration);
    assert.equal((await plan({ targetDuration: 18, narrationMode: 'off' })).plan.narration.enabled, false);
    assert.equal((await plan({ narrationMode: 'keep' })).narrationConflict, true);
    for (const action of ['apply', 'render']) {
      const blocked = await compose({ ...mv, action, narrationMode: 'keep' }, original.revision);
      assert.match(blocked.error?.message, /旁白/);
      assert.equal(blocked.job, undefined);
    }

    const rendered = await wait(await compose({ ...mv, action: 'render' }, original.revision));
    assert.equal(rendered.job.results.length, 1);
    const unchanged = await compose({ op: 'read' });
    assert.equal(unchanged.revision, original.revision);
    assert.deepEqual(unchanged.plan, original.plan);
    const output = unchanged.outputs.find(o => o.id === rendered.job.results[0]);
    assert.equal(output.variant.mv.narrationOmitted, true);
    assert.equal(output.narrationId, undefined);
    assert.equal(output.subtitleCount, 0);
    const applied = await compose({ ...mv, action: 'apply' }, original.revision);
    assert.deepEqual(applied.plan.narration, short.plan.narration);
    assert.equal(applied.plan.subtitle, null);
    for (const id of [narration.assetId, narration.subtitleId]) {
      const asset = applied.assets.find(a => a.id === id);
      assert.ok(asset && fs.existsSync(path.join(root, '剪辑', '素材', id + asset.ext)));
    }
    const undone = await compose({ op: 'undo' }, applied.revision);
    assert.deepEqual(undone.plan, original.plan);
  });
});

test('MV 与买量广告专项工程独立分类：创建、持久化、列表透传与打开详情分离', async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-specialty-cat-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => {
    await svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const api = async (urlPath, body) => {
    const res = await fetch(`${svc.url}${urlPath}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        cookie,
        origin: svc.url,
        ...(body ? { 'content-type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    const json = await res.json();
    return { status: res.status, json };
  };

  const token = svc.workspace.addHost('codex');
  const callTool = async (name, args) => {
    const res = await fetch(`${svc.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await res.json();
    assert.equal(body.error, undefined, JSON.stringify(body.error));
    return JSON.parse(body.result.content[0].text);
  };

  const mvCreated = await api('/api/projects/create', { title: '霓虹电音 MV', specialty: 'mv' });
  assert.equal(mvCreated.status, 200);
  assert.equal(mvCreated.json.mode, 'edit');
  assert.equal(mvCreated.json.specialty, 'mv');

  const adCreated = await callTool('manage_project', { action: 'create', title: '卡牌买量 15s', mode: 'edit', specialty: 'ad' });
  assert.equal(adCreated.mode, 'edit');
  assert.equal(adCreated.specialty, 'ad');

  const oralCreated = await api('/api/projects/create', { title: 'AI 工具口播第 1 期', specialty: 'oral' });
  assert.equal(oralCreated.status, 200);
  assert.equal(oralCreated.json.mode, 'edit');
  assert.equal(oralCreated.json.specialty, 'oral');
  const oralState = await api(`/api/projects/${encodeURIComponent(oralCreated.json.projectId)}/edit`);
  assert.equal(oralState.status, 200);
  assert.equal(oralState.json.plan.ratio, '9:16');
  assert.equal(oralState.json.plan.ducking, 'speech');

  const comicCreated = await api('/api/projects/quick-create', {
    title: '末日机甲漫剧',
    prompt: '末日废土中少年唤醒沉睡百年的机甲，拍一集 2.5D 动态漫',
    specialty: 'comic'
  });
  assert.equal(comicCreated.status, 200);
  assert.notEqual(comicCreated.json.mode, 'edit');
  assert.equal(comicCreated.json.specialty, 'comic');

  const ecomCreated = await api('/api/projects/create', { title: '新款蓝牙耳机种草', template: 'ecommerce' });
  assert.equal(ecomCreated.status, 200);
  assert.equal(ecomCreated.json.mode, 'edit');
  assert.equal(ecomCreated.json.specialty, 'ad');
  assert.equal(ecomCreated.json.template, 'ecommerce');

  const gamingCreated = await api('/api/projects/create', { title: '五杀高光混剪', template: 'gaming_montage' });
  assert.equal(gamingCreated.status, 200);
  assert.equal(gamingCreated.json.specialty, 'mv');
  assert.equal(gamingCreated.json.template, 'gaming_montage');

  const vlogCreated = await api('/api/projects/create', { title: '京都秋日 Vlog', template: 'vlog' });
  assert.equal(vlogCreated.status, 200);
  assert.equal(vlogCreated.json.mode, 'edit');
  assert.equal(vlogCreated.json.specialty, undefined);
  assert.equal(vlogCreated.json.template, 'vlog');
  const vlogState = await api(`/api/projects/${encodeURIComponent(vlogCreated.json.projectId)}/edit`);
  assert.equal(vlogState.json.plan.grade, 'natural_film');

  const trailerCreated = await api('/api/projects/create', { title: '暗夜行动预告片', template: 'trailer' });
  assert.equal(trailerCreated.status, 200);
  const trailerState = await api(`/api/projects/${encodeURIComponent(trailerCreated.json.projectId)}/edit`);
  assert.equal(trailerState.json.plan.ratio, '16:9');
  assert.equal(trailerState.json.plan.grade, 'cold_noir');

  const editCreated = await api('/api/projects/create', { title: '普通剪辑工程', mode: 'edit' });
  assert.equal(editCreated.status, 200);
  assert.equal(editCreated.json.mode, 'edit');
  assert.equal(editCreated.json.specialty, undefined);

  const dramaCreated = await api('/api/projects/create', { title: '测试短剧' });
  assert.equal(dramaCreated.status, 200);
  assert.notEqual(dramaCreated.json.mode, 'edit');
  assert.equal(dramaCreated.json.specialty, undefined);

  const invalidSpec = await api('/api/projects/create', { title: '非法分类', specialty: 'unknown' });
  assert.equal(invalidSpec.status, 400);
  const invalidComicEdit = await api('/api/projects/create', { title: '漫剧混剪辑', mode: 'edit', specialty: 'comic' });
  assert.equal(invalidComicEdit.status, 400);
  const invalidTpl = await api('/api/projects/create', { title: '非法模板', template: 'unknown' });
  assert.equal(invalidTpl.status, 400);

  const listed = await api('/api/projects');
  assert.equal(listed.status, 200);
  const byId = new Map(listed.json.map(p => [p.projectId, p]));
  assert.equal(byId.get(mvCreated.json.projectId)?.specialty, 'mv');
  assert.equal(byId.get(adCreated.projectId)?.specialty, 'ad');
  assert.equal(byId.get(oralCreated.json.projectId)?.specialty, 'oral');
  assert.equal(byId.get(comicCreated.json.projectId)?.specialty, 'comic');
  assert.equal(byId.get(ecomCreated.json.projectId)?.template, 'ecommerce');
  assert.equal(byId.get(gamingCreated.json.projectId)?.template, 'gaming_montage');
  assert.equal(byId.get(vlogCreated.json.projectId)?.template, 'vlog');
  assert.equal(byId.get(editCreated.json.projectId)?.specialty ?? null, null);
  assert.notEqual(byId.get(dramaCreated.json.projectId)?.mode, 'edit');
  assert.equal(byId.get(dramaCreated.json.projectId)?.specialty ?? null, null);

  const mvDetail = await api(`/api/projects/${encodeURIComponent(mvCreated.json.projectId)}`);
  assert.equal(mvDetail.status, 200);
  assert.equal(mvDetail.json.specialty, 'mv');
});
