import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { splitDialogueClauses, alignDialogueToAudio } from '../packages/media/asr-align.js';
import { generateAutoCutPlan } from '../packages/production/cut-plan.js';
import { ROOM_TONE_PRESETS } from '../packages/media/compose.js';
import { buildFramesContactSheet, buildVideoContactSheet } from '../packages/media/post-repair.js';
import { compactMcpBody } from '../apps/service/mcp-compact.js';
import { locate, run } from '../packages/media/tools.js';
import { createProject, openProject } from '../packages/project/index.js';
import { episodeAudit } from '../apps/service/episode-audit.js';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';

const hasFfmpeg = Boolean(locate().ffmpeg && locate().ffprobe);

test('字幕分句不跨句末标点提前剧透，且不产生孤立句号 cue', () => {
  const spoilerCase = splitDialogueClauses('成交，互不打扰。完了，是爱催婚的楼长阿姨！');
  assert.ok(!spoilerCase.some(c => c.includes('互不打扰。完了')), `不应把“完了，”并入前句：${JSON.stringify(spoilerCase)}`);
  assert.ok(spoilerCase.some(c => c.startsWith('完了')));

  const orphanCase = splitDialogueClauses('我统计了两周电梯记录，三点零五分撞见邻居的概率只有百分之二。');
  assert.ok(!orphanCase.some(c => /^[\p{P}\p{S}\s]+$/u.test(c)), `不应出现纯标点孤立 cue：${JSON.stringify(orphanCase)}`);
  assert.equal(orphanCase.join(''), '我统计了两周电梯记录，三点零五分撞见邻居的概率只有百分之二。');
});

test('alignDialogueToAudio 用 FFmpeg VAD 裁去 ASR 段首静默', { skip: !hasFfmpeg }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-asr-vad-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wav = path.join(dir, 'lead-silence.wav');
  // 1.5s silence followed by 1.5s 600Hz tone
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono:d=1.5',
    '-f', 'lavfi', '-i', 'sine=frequency=600:sample_rate=16000:duration=1.5',
    '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1[out]',
    '-map', '[out]', wav
  ], { step: 'test_wav' });

  const aligned = await alignDialogueToAudio({
    file: wav,
    line: '你也算准了这会儿楼道没人？',
    asrRunner: async () => ({
      engine: 'mock-whisper',
      speechRanges: [{ start: 0, end: 2.9, text: '你也算准了这会儿楼道没人' }],
      words: []
    })
  });
  assert.ok(aligned.cues.length >= 1);
  assert.ok(aligned.cues[0].start >= 1.2, `段首静默应被裁去，实得 start=${aligned.cues[0].start}`);
});

test('generateAutoCutPlan 原声出镜对白不自动加 J-Cut audioLead，配音镜仍可保留，且底噪默认可听', () => {
  const shots = [
    { id: 's1', seq: 1, scene: '楼道', duration: 4, line: '' },
    { id: 's2', seq: 2, scene: '楼道', duration: 5, line: '你也算准了这会儿楼道没人？' }
  ];
  const origPlan = generateAutoCutPlan({
    episode: 1,
    shots,
    options: { hasDubVoiceByShot: { s1: false, s2: false } }
  });
  assert.equal(origPlan.shots[1].audioLead, undefined, '原声对白镜不应自动添加 audioLead');

  const dubPlan = generateAutoCutPlan({
    episode: 1,
    shots,
    options: { hasDubVoiceByShot: { s1: false, s2: true } }
  });
  assert.equal(dubPlan.shots[1].audioLead, 0.35, '外挂配音镜应允许自动 J-Cut');

  assert.ok(ROOM_TONE_PRESETS.indoor_quiet.defaultVolume >= 0.05);
});

test('compactMcpBody 支持 knownChecklistDigest 去重，且 Cindy 插件同会话自动复用', async t => {
  const body = {
    media: { id: 'm1', slot: 'shot/E001/s1/video', path: '/tmp/v.mp4' },
    kit: 'review-1',
    checklist: { visual: '检查画面'.repeat(50), sound: '检查声音'.repeat(50) },
    machineRules: [{ id: 'M01', level: 'block', title: '黑场' }],
    frames: [{ path: '/frames/0.png', time: 0 }]
  };
  const first = compactMcpBody('inspect_review_media', { compactFrames: true }, body);
  assert.ok(first.checklistDigest);
  assert.deepEqual(first.checklist, body.checklist);

  const second = compactMcpBody('inspect_review_media', { compactFrames: true, knownChecklistDigest: first.checklistDigest }, body);
  assert.equal(second.checklist, undefined);
  assert.equal(second.machineRules, undefined);
  assert.equal(second.checklistUnchanged, true);
  assert.equal(second.checklistDigest, first.checklistDigest);

  // Verify plugins/cindy/main.js caches checklistDigest across calls in the same session
  const mainSrc = fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8');
  let handler;
  const forwarded = [];
  const ctx = {
    BroadcastChannel: class {},
    cindy: {
      onHostMessage(fn) { handler ??= fn; },
      async send() {},
      tasks: { capabilities: async () => ({}) },
      node: {
        async request({ params: { name, arguments: args } }) {
          if (!name.startsWith('_')) forwarded.push({ name, args });
          return { ok: true, result: { structuredContent: { projectId: args.projectId, checklistDigest: 'chk-abc123' } } };
        }
      }
    }
  };
  runInNewContext(mainSrc, ctx);
  await handler({ type: 'tool-call', callId: 'c1', tool: 'inspect_review_media', args: { projectId: 'p1', mediaId: 'm1', session_context: { session_id: 'sess1' } } });
  await handler({ type: 'tool-call', callId: 'c2', tool: 'inspect_review_media', args: { projectId: 'p1', mediaId: 'm2', session_context: { session_id: 'sess1' } } });
  assert.equal(forwarded[0].args.knownChecklistDigest, undefined);
  assert.equal(forwarded[1].args.knownChecklistDigest, 'chk-abc123');
});

test('接触表生成、成片首版默认通过 QC09、观众看片预打包及 Token 预警', { skip: !hasFfmpeg }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-token-opt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clip = path.join(dir, 'clip.mp4');
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=24:duration=2.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=2.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
    clip
  ], { step: 'test_clip' });

  // 1) buildVideoContactSheet & buildFramesContactSheet
  const vSheet = await buildVideoContactSheet({ input: clip, output: path.join(dir, 'vsheet.jpg'), fps: 2, columns: 3, tileWidth: 160 });
  assert.ok(vSheet && fs.existsSync(vSheet.path) && vSheet.count >= 4);

  const f1 = path.join(dir, 'f1.png');
  const f2 = path.join(dir, 'f2.png');
  await run('ffmpeg', ['-y', '-v', 'error', '-ss', '0.2', '-i', clip, '-frames:v', '1', f1], { step: 'f1' });
  await run('ffmpeg', ['-y', '-v', 'error', '-ss', '1.2', '-i', clip, '-frames:v', '1', f2], { step: 'f2' });
  const fSheet = await buildFramesContactSheet({ frames: [{ path: f1, time: 0.2 }, { path: f2, time: 1.2 }], output: path.join(dir, 'fsheet.jpg') });
  assert.ok(fSheet && fs.existsSync(fSheet.path) && fSheet.count === 2);

  // 2) Full service test: inspect contactSheet, default final compose passes QC09, audienceView pre-packages contactSheet + audioSummary, episodeAudit tokenAlerts
  const projRoot = path.join(dir, 'proj');
  const workspace = openWorkspace(path.join(dir, 'ws'));
  const uc = createUseCases(workspace);
  t.after(() => uc.close());
  const user = { kind: 'user', actor: 'user:test', canApprove: true };
  const agent = { kind: 'host', actor: 'agent:cindy', canApprove: false };
  const created = await uc.manageProject({ action: 'create', path: projRoot, title: '控本测试' }, user);
  const pid = created.projectId;

  const sb = await uc.saveContent({
    projectId: pid, kind: 'storyboard', episode: 1, expectedBase: null, operationId: 'sb-1',
    value: {
      shots: [{
        id: 's1', seq: 1, duration: 2.5, scene: '楼道', characters: ['甲'],
        framing: '中景', camera: '固定', action: '甲站在楼道门前抬手打招呼',
        line: '你好世界', speaker: '甲',
        image_prompt: '楼道中景，甲站在门前，自然暖光',
        video_prompt: '楼道固定中景，甲抬手说{你好世界}后停稳。',
        end_state: '甲站在门前停稳'
      }]
    }
  }, agent);
  const sbRevId = sb.revision?.id ?? sb.revisionId ?? sb.id ?? sb.versionId;
  await uc.approveVersion({ projectId: pid, type: 'content', versionId: sbRevId, expectedCurrent: null, userConfirmation: 'ok', operationId: 'ap-sb' }, agent);

  const att = await uc.attachMedia({ projectId: pid, episode: 1, shot: 1, use: 'video', path: clip, inspect: true, operationId: 'att-1' }, agent);
  assert.ok(att.inspection?.contactSheet?.path && fs.existsSync(att.inspection.contactSheet.path), '初检应自动生成 JPEG contactSheet');
  assert.ok(att.inspection?.audioSummary && att.inspection.audioSummary.silent === false, '初检应返回 audioSummary');

  await uc.approveVersion({ projectId: pid, type: 'media', versionId: att.media.id, expectedCurrent: null, userConfirmation: 'ok', operationId: 'ap-m1' }, agent);

  // Default final compose without explicit channelProfile / loudnorm should automatically include cn-microdrama-vertical & pass QC09!
  const composed = await uc.composeEpisode({ projectId: pid, episode: 1, mode: 'final', wait: 120 }, agent);
  assert.equal(composed.render.state, 'done');
  assert.equal(composed.techSummary.channelProfile, 'cn-microdrama-vertical');
  assert.equal(composed.techSummary.aiMetadataApplied, true);
  assert.notEqual(composed.techSummary.loudnormMode, 'off');
  assert.ok(['burn_in', 'soft_srt'].includes(composed.techSummary.subtitleMode));

  const verified = await uc.verifyDelivery({ projectId: pid, episode: 1, mode: 'final', mediaId: composed.media.id }, agent);
  const qc09 = verified.receipt.items.find(i => i.ruleId === 'QC09');
  assert.equal(qc09.verdict, 'pass', '默认成片首版即应通过 QC09 AI 隐式标识检查');

  // Audience view should pre-package anonymous contactSheet and audioSummary
  const aud = await uc.inspectReviewMedia({ projectId: pid, episode: 1, mediaId: composed.media.id, evidence: 'audience' }, agent);
  assert.equal(aud.audience, true);
  assert.ok(aud.files[0].contactSheet?.file && fs.existsSync(aud.files[0].contactSheet.file), '匿名看片应预打包接触表');
  assert.ok(aud.files[0].audioSummary, '匿名看片应预打包音频摘要');

  // Episode audit should surface projectTurns + tokenAlerts when cacheRead is huge
  const p = openProject(projRoot);
  t.after(() => p.close());
  p.media.recordTurnUsage({
    key: 'heavy-turn-1',
    role: 'chat',
    reason: 'completed',
    targets: [{ episode: 1, stage: 'mixed' }],
    usage: { inputTokens: 1000, outputTokens: 50000, cacheReadTokens: 16_000_000, cacheCreationTokens: 200_000 }
  });
  const auditRes = uc.getMedia({ projectId: pid, scope: 'episode', episode: 1, audit: true }, agent);
  assert.ok(auditRes.audit.projectTurns?.byStage?.mixed);
  assert.ok(auditRes.audit.tokenAlerts.some(a => a.code === 'HIGH_SINGLE_TURN_CACHE_READ'));
  assert.ok(auditRes.audit.tokenAlerts.some(a => a.code === 'HIGH_PROJECT_TOKENS'));
});

test('主会话膨胀实时拦截提醒与逐镜隔离引导：仅对重上下文 chat 触发，不误报子 Agent', async () => {
  const { nextPlanCall } = await import('../apps/service/tool-guidance.js');
  const shotGuidance = nextPlanCall({
    plan: { id: 'pl-1', state: 'running', spec: { episode: 1 } },
    next: { action: 'generate', episode: 1, shot: 's1', seq: 1, use: 'video' },
    status: { kind: 'ready' },
    runner: { mode: 'chat', enabled: false }
  }, 'proj-1');
  assert.match(shotGuidance.message, /子 Agent/);
  assert.match(shotGuidance.message, /wait_result/);

  // Verify plugins/cindy/main.js injects contextBudgetAlert on bloated main chat session but not worker sessions
  const mainSrc = fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8');
  let handler;
  const sent = [];
  const ctx = {
    BroadcastChannel: class {},
    cindy: {
      onHostMessage(fn) { handler ??= fn; },
      async send(m) { sent.push(m); },
      tasks: { capabilities: async () => ({}) },
      node: {
        async request({ params: { name } }) {
          if (name === '_turn_usage') return { ok: true, result: {} };
          return {
            ok: true,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ projectId: 'p1', ok: true }) }],
              structuredContent: { projectId: 'p1', ok: true }
            }
          };
        }
      }
    }
  };
  runInNewContext(mainSrc, ctx);

  // Simulate heavy cacheRead >= 80K on chat session
  await handler({ type: 'event', name: 'did-turn-end', data: { sessionId: 'main-chat', usage: { cacheReadTokens: 120000 } } });
  await handler({ type: 'tool-call', callId: 'c1', tool: 'prepare_generation', args: { projectId: 'p1', use: 'next', session_context: { session_id: 'main-chat', task_kind: 'chat' } } });
  const firstPayload = JSON.parse(sent.at(-1).result.content[0].text);
  assert.equal(firstPayload.contextBudgetAlert?.code, 'MAIN_SESSION_BLOATED');
  assert.equal(firstPayload.contextBudgetAlert?.lastCacheReadTokens, 120000);

  // Worker session with same heavy cacheRead must NOT be alerted
  await handler({ type: 'event', name: 'did-turn-end', data: { sessionId: 'worker-1', usage: { cacheReadTokens: 120000 } } });
  await handler({ type: 'tool-call', callId: 'c2', tool: 'prepare_generation', args: { projectId: 'p1', use: 'next', session_context: { session_id: 'worker-1', task_kind: 'orca_worker' } } });
  const workerPayload = JSON.parse(sent.at(-1).result.content[0].text);
  assert.equal(workerPayload.contextBudgetAlert, undefined);

  // Subagent session must also not trigger main-session bloat alert
  await handler({ type: 'event', name: 'did-turn-end', data: { sessionId: 'sub-1', usage: { cacheReadTokens: 120000 } } });
  await handler({ type: 'tool-call', callId: 'c3', tool: 'prepare_generation', args: { projectId: 'p1', use: 'next', session_context: { session_id: 'sub-1', task_kind: 'subagent' } } });
  const subPayload = JSON.parse(sent.at(-1).result.content[0].text);
  assert.equal(subPayload.contextBudgetAlert, undefined);
});

test('episodeAudit 区分本集与全剧历史单轮峰值，并自动检测未入账子 Agent 消耗', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-ep-audit-split-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const projRoot = path.join(dir, 'work');
  createProject(projRoot);
  const p = openProject(projRoot);
  t.after(() => p.close());

  const board2 = {
    shots: [
      { id: 's21', seq: 1, scene: '教室', duration: 4, action: '站立', image_prompt: '图', video_prompt: '动' },
      { id: 's22', seq: 2, scene: '教室', duration: 4, action: '转身', image_prompt: '图', video_prompt: '动' }
    ]
  };
  const b1 = p.submit('03-分集/E001/分镜.json', Buffer.from(JSON.stringify({
    shots: [{ id: 's11', seq: 1, scene: '教室', duration: 4, action: '站立', image_prompt: '图', video_prompt: '动' }]
  })), null, { actor: 'agent' });
  p.approve(b1.id, { expectedCurrent: null, actor: 'user' });
  const b2 = p.submit('03-分集/E002/分镜.json', Buffer.from(JSON.stringify(board2)), null, { actor: 'agent' });
  p.approve(b2.id, { expectedCurrent: null, actor: 'user' });

  // Episode 1 had a huge single-turn cacheRead (16M)
  p.media.recordTurnUsage({
    key: 'ep1-heavy',
    role: 'chat',
    reason: 'completed',
    targets: [{ episode: 1, stage: 'mixed' }],
    usage: { inputTokens: 2000, outputTokens: 20000, cacheReadTokens: 16_000_000 }
  });
  // Episode 2 stayed lean (500K cacheRead)
  p.media.recordTurnUsage({
    key: 'ep2-lean',
    role: 'chat',
    reason: 'completed',
    targets: [{ episode: 2, stage: 'mixed' }],
    usage: { inputTokens: 5000, outputTokens: 8000, cacheReadTokens: 500_000 }
  });

  // Simulate 4 unattributed subagent generations + reviews on episode 2 without tokenReceipt
  let lastReview = null;
  for (const sid of ['s21', 's22']) {
    for (const use of ['first_frame', 'video']) {
      const slot = `shot/E002/${sid}/${use}`;
      const g = p.media.reserve(slot, { capability: use === 'video' ? 'video' : 'image' });
      p.media.updateGeneration(g.id, 'submitted', { jobId: `job-${sid}-${use}` });
      const m = p.media.addMedia(slot, Buffer.from('data'), { kind: use === 'video' ? 'video' : 'image', ext: use === 'video' ? 'mp4' : 'png', generation: g.id });
      lastReview = p.media.addReview(m.id, { outcome: 'pass', checks: {}, reasons: [] });
    }
  }

  const ep2Audit = episodeAudit(p, 2, board2);
  assert.equal(ep2Audit.turns.maxSingleTurnCacheRead, 500_000);
  assert.equal(ep2Audit.turns.tokens, 513_000);
  assert.ok(!ep2Audit.tokenAlerts.some(a => a.code === 'HIGH_SINGLE_TURN_CACHE_READ'), '第2集自身未超3M不应报本集单轮缓存告警');
  const hist = ep2Audit.tokenAlerts.find(a => a.code === 'HISTORICAL_SINGLE_TURN_CACHE_READ');
  assert.ok(hist && hist.severity === 'info' && hist.scope === 'project' && hist.observed === 16_000_000 && hist.episodeObserved === 500_000);
  const projAlert = ep2Audit.tokenAlerts.find(a => a.code === 'HIGH_PROJECT_TOKENS');
  assert.ok(projAlert && projAlert.scope === 'project' && projAlert.episodeObserved === 513_000);
  const unrep = ep2Audit.tokenAlerts.find(a => a.code === 'UNREPORTED_SUBAGENT_USAGE');
  assert.ok(unrep && unrep.unattributedGenerations === 4 && unrep.unattributedReviews === 4);

  // Once a tokenReceipt is recorded for episode 2, UNREPORTED_SUBAGENT_USAGE should clear
  p.media.reportReviewUsage(lastReview.id, { source: 'agent', receiptId: 'sub-rev-1', totalTokens: 4200 });
  const ep2AfterReceipt = episodeAudit(p, 2, board2);
  assert.ok(!ep2AfterReceipt.tokenAlerts.some(a => a.code === 'UNREPORTED_SUBAGENT_USAGE'));
});

test('get_content 支持 digest 设定索引与多余历史修订裁剪，get_writing_guide 提示按需查单节', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-content-slim-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ws = openWorkspace(path.join(dir, 'ws'));
  const uc = createUseCases(ws);
  t.after(() => uc.close());
  const user = { kind: 'user', actor: 'user:test', canApprove: true };
  const agent = { kind: 'host', actor: 'agent:cindy', canApprove: false };
  const projRoot = path.join(dir, 'p');
  const { projectId } = await uc.manageProject({ action: 'create', path: projRoot, title: '控本测试' }, user);

  // Save 6 asset revisions to build up superseded history
  let base = null;
  for (let i = 1; i <= 6; i++) {
    const saved = await uc.saveContent({
      projectId,
      kind: 'assets',
      expectedBase: base,
      operationId: `assets-v${i}`,
      value: [
        { type: 'style', name: '整体画风', description: '2D赛璐珞热血漫剧风格' },
        { type: 'character', name: '神崎凛', appearance: `男，17岁，第${i}版描述`, costume: '黑校服', personality: '冷淡护短', voice: '低沉男声', catchphrase: '别动我同桌', look_from: '07f18a7d-402e-4e64-af72-b2ddfd1dc365' },
        { type: 'scene', name: '教室', description: '傍晚教室' }
      ]
    }, agent);
    const revId = saved.revision?.id ?? saved.revisionId ?? saved.id ?? saved.versionId;
    await uc.approveVersion({ projectId, type: 'content', versionId: revId, expectedCurrent: base, userConfirmation: '确认', operationId: `ap-v${i}` }, agent);
    base = revId;
  }

  const digestRes = uc.getContent({ projectId, kind: 'assets', mode: 'digest' });
  assert.equal(digestRes.accepted.locked, true);
  assert.deepEqual(digestRes.accepted.assetIndex, [
    { type: 'style', name: '整体画风' },
    { type: 'character', name: '神崎凛', hasLook: true },
    { type: 'scene', name: '教室' }
  ]);

  const slimmed = compactMcpBody('get_content', { kind: 'assets', mode: 'digest' }, digestRes);
  assert.equal(slimmed.revisionsTruncated, 6);
  assert.equal(slimmed.revisions.length, 3, '默认应只保留 accepted + 最近2条历史');

  const fullHistory = compactMcpBody('get_content', { kind: 'assets', mode: 'digest', includeAllRevisions: true }, digestRes);
  assert.equal(fullHistory.revisions.length, 6);
  assert.equal(fullHistory.revisionsTruncated, undefined);

  const deltaGuide = compactMcpBody('get_writing_guide', { kind: 'storyboard', includeStatic: false }, {
    kind: 'storyboard', title: '分镜', manualRef: 'guide-storyboard', staticGuideHash: 'abc123', mode: 'delta'
  });
  assert.match(deltaGuide.staticHint, /勿在主会话全量通读多份手册/);
});

test('approve_version、inspect_stage 与横屏默认交付模板优化（瘦身大回执 + 避免横屏误落竖屏模板）', { skip: !hasFfmpeg }, async t => {
  const { nextPlanCall } = await import('../apps/service/tool-guidance.js');

  // 1) approve_version strips full value/byShot and collapses advisoryOnly warnings while preserving actionable warnings
  const rawApprove = {
    projectId: 'p1',
    id: 'rev-sb-1',
    kind: 'storyboard',
    state: 'accepted',
    value: { shots: Array.from({ length: 30 }, (_, i) => ({ seq: i + 1, action: '长动作描述'.repeat(20) })) },
    checks: {
      errors: [],
      byShot: { 1: { errors: [], warnings: [] } },
      warnings: [
        { code: 'B26', message: '缺视图', warningId: 'w-act-1' },
        { code: 'B22', message: '创意建议1', advisoryOnly: true, creativeAdvice: true },
        { code: 'B22', message: '创意建议2', advisoryOnly: true, creativeAdvice: true },
        { code: 'B28', message: '可合并镜', advisoryOnly: true, creativeAdvice: true }
      ]
    }
  };
  const slimApprove = compactMcpBody('approve_version', { type: 'content', versionId: 'rev-sb-1' }, rawApprove);
  assert.equal(slimApprove.value, undefined, 'approve_version MCP 回执应剥离全量 value');
  assert.equal(slimApprove.checks.byShot, undefined, 'approve_version 应剥离 checks.byShot');
  assert.deepEqual(slimApprove.checks.warnings.map(w => w.code), ['B26'], '必须保留非 advisoryOnly 待处理警告');
  assert.equal(slimApprove.checks.advisorySummary.count, 3);
  assert.deepEqual(slimApprove.checks.advisorySummary.byCode, { B22: 2, B28: 1 });

  // includeWarnings=true keeps full advisory warnings
  const fullWarnApprove = compactMcpBody('approve_version', { type: 'content', versionId: 'rev-sb-1', includeWarnings: true }, rawApprove);
  assert.equal(fullWarnApprove.checks.warnings.length, 4);
  assert.equal(fullWarnApprove.checks.advisorySummary, undefined);

  // 2) inspect_stage folds storyboardGridPlan prompts when firstFrameEnabled=false or includeFacts!=true
  const rawInspect = {
    projectId: 'p1',
    kind: 'storyboard',
    checks: rawApprove.checks,
    storyboardGridPlan: {
      firstFrameEnabled: false,
      grids: [{ gridId: 'grid_1', scene: '天台', prompt: '巨长提示词'.repeat(200), panels: [{ seq: 1 }] }],
      singles: [],
      stats: { totalShots: 4, gridShots: 4, gridCalls: 1, singleCalls: 0, totalCalls: 1, savedImageCalls: 3, savingsPercent: 75 }
    }
  };
  const slimInspect = compactMcpBody('inspect_stage', { kind: 'storyboard' }, rawInspect);
  assert.equal(slimInspect.storyboardGridPlan.firstFrameEnabled, false);
  assert.equal(slimInspect.storyboardGridPlan.grids, undefined, '未启用首帧时应折叠 grids 提示词');
  assert.equal(slimInspect.storyboardGridPlan.stats.totalShots, 4);
  const fullInspect = compactMcpBody('inspect_stage', { kind: 'storyboard', includeFacts: true }, rawInspect);
  assert.equal(fullInspect.storyboardGridPlan.grids.length, 1);

  // 3) prepare_reference chat guidance recommends batching 3-4 assets per subagent
  const refGuidance = nextPlanCall({
    plan: { id: 'pl-1', state: 'running', spec: { episode: 1 } },
    next: {
      action: 'prepare_reference',
      tool: 'prepare_generation',
      args: { asset: '凛', use: 'portrait' },
      instruction: '第 1 镜缺少前置参考：先准备「凛」定妆照。',
      preparation: { owner: 'agent' }
    },
    status: { kind: 'waiting_claim' },
    runner: { mode: 'chat', enabled: false }
  }, 'p1');
  assert.match(refGuidance.message, /3–4 张合批/);

  // 4) End-to-end landscape project: director 16:9 syncs deliveryProfile to broadcast-ebu-r128,
  // storyboardGridPlan uses 16:9 横屏, and final compose + verify pass QC02 on first render.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-landscape-opt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clip = path.join(dir, 'clip-16x9.mp4');
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24:duration=2.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=2.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
    clip
  ], { step: 'test_clip_16x9' });

  const ws = openWorkspace(path.join(dir, 'ws'));
  const uc = createUseCases(ws);
  t.after(() => uc.close());
  const user = { kind: 'user', actor: 'user:test', canApprove: true };
  const agent = { kind: 'host', actor: 'agent:cindy', canApprove: false };
  const created = await uc.manageProject({ action: 'create', path: path.join(dir, 'proj'), title: '横屏MV测试' }, user);
  const pid = created.projectId;

  const dirRev = await uc.saveContent({
    projectId: pid,
    kind: 'director',
    expectedBase: null,
    operationId: 'dir-16x9',
    value: {
      format: { mode: 'landscape_cinema', aspect_ratio: '16:9' },
      cinematography: { framing_philosophy: '三分法', lens_strategy: '35mm', camera_discipline: '稳推' },
      lighting_and_color: { lighting_style: '冷青霓虹硬侧光', color_palette: '冷蓝与猩红' }
    }
  }, agent);
  const dirRevId = dirRev.revision?.id ?? dirRev.id;
  if (dirRev.state !== 'accepted') {
    await uc.approveVersion({ projectId: pid, type: 'content', versionId: dirRevId, expectedCurrent: null, userConfirmation: 'ok', operationId: 'ap-dir' }, agent);
  }

  const routingAfterDir = await uc.manageProject({ action: 'routing', projectId: pid }, agent);
  assert.equal(routingAfterDir.policies.planDefaults.aspectRatio, 'landscape');
  assert.equal(routingAfterDir.policies.planDefaults.deliveryProfile, 'broadcast-ebu-r128');

  const sb = await uc.saveContent({
    projectId: pid, kind: 'storyboard', episode: 1, expectedBase: null, operationId: 'sb-16x9',
    value: {
      shots: [
        { id: 's1', seq: 1, duration: 2.5, scene: '天台', characters: [], framing: '全景', camera: '固定', action: '雨夜天台霓虹闪烁', image_prompt: '雨夜天台远景' },
        { id: 's2', seq: 2, duration: 2.5, scene: '天台', characters: [], framing: '中景', camera: '缓慢前推', action: '水洼倒映远方高塔红光', image_prompt: '天台水洼倒影' }
      ]
    }
  }, agent);
  const sbRevId = sb.revision?.id ?? sb.id;
  await uc.approveVersion({ projectId: pid, type: 'content', versionId: sbRevId, expectedCurrent: null, userConfirmation: 'ok', operationId: 'ap-sb-16x9' }, agent);

  const inspected = uc.inspectStage({ projectId: pid, kind: 'storyboard', episode: 1 }, agent);
  assert.equal(inspected.storyboardGridPlan.grids[0].aspectRatio, 'landscape');
  assert.match(inspected.storyboardGridPlan.grids[0].prompt, /16:9 横屏/);

  const a1 = await uc.attachMedia({ projectId: pid, episode: 1, shot: 1, use: 'video', path: clip, operationId: 'att-l1' }, agent);
  const a2 = await uc.attachMedia({ projectId: pid, episode: 1, shot: 2, use: 'video', path: clip, operationId: 'att-l2' }, agent);
  await uc.approveVersion({ projectId: pid, type: 'media', versionId: a1.media.id, expectedCurrent: null, userConfirmation: 'ok', operationId: 'ap-l1' }, agent);
  await uc.approveVersion({ projectId: pid, type: 'media', versionId: a2.media.id, expectedCurrent: null, userConfirmation: 'ok', operationId: 'ap-l2' }, agent);

  const composed = await uc.composeEpisode({ projectId: pid, episode: 1, mode: 'final', wait: 120 }, agent);
  assert.equal(composed.techSummary.channelProfile, 'broadcast-ebu-r128');
  const verified = await uc.verifyDelivery({ projectId: pid, episode: 1, mode: 'final', mediaId: composed.media.id }, agent);
  const qc02 = verified.receipt.items.find(i => i.ruleId === 'QC02');
  assert.equal(qc02.verdict, 'pass', '横屏成片首版即应通过 QC02 画幅质检');
});

test('kickoff 剥离 Base64 预览、分集审片预算隔离、字幕避头尾点换行、自适应 VAD 与原生音色抽取+精校字幕', { skip: !hasFfmpeg }, async t => {
  const { wrapCaptionLines } = await import('../packages/media/caption-track.js');
  const { detectSpeechIntervals } = await import('../packages/media/asr-align.js');
  const { readPerceptualBudgetState, recordPerceptualBudgetUsage } = await import('../packages/media/perceptual-packet.js');

  // 1) kickoff_inspect / kickoff_apply strips base64 visualPreviews and slims assets
  const rawKickoff = {
    projectId: 'p1',
    visualPreviews: { portrait: 'data:image/png;base64,' + 'A'.repeat(20000) },
    assets: [{ name: '神崎凛', type: 'character', appearance: '超长外貌'.repeat(50), hasPortrait: true, hasVoice: false }]
  };
  const slimKickoff = compactMcpBody('manage_project', { action: 'kickoff_apply' }, rawKickoff);
  assert.equal(slimKickoff.visualPreviews, undefined, 'kickoff_apply 必须剥离 Base64 visualPreviews');
  assert.deepEqual(slimKickoff.assets, [{ name: '神崎凛', type: 'character', hasPortrait: true, hasVoice: false }]);
  const fullKickoff = compactMcpBody('manage_project', { action: 'kickoff_inspect', includeDetails: true }, rawKickoff);
  assert.ok(fullKickoff.visualPreviews.portrait);

  // 2) CJK kinsoku line wrapping never puts comma/period at line start or opening quote at line end
  const mono = s => [...String(s)].length * 10;
  const wrapped = wrapCaptionLines('真正要他命的人，已经进了这所学校。', mono, 70);
  for (const line of wrapped) {
    assert.ok(!/^[，。！？、；：,.!?;:）】》」』”’]/u.test(line), `行首不能出现标点：${JSON.stringify(wrapped)}`);
    assert.ok(!/[（【《「『“‘]$/u.test(line), `行尾不能遗留左括号/引号：${JSON.stringify(wrapped)}`);
  }
  const wrappedQuote = wrapCaptionLines('他冷笑着说「别动我同桌！」', mono, 60);
  for (const line of wrappedQuote) {
    assert.ok(!/^[，。！？、；：」』]/u.test(line), `行首不能出现标点：${JSON.stringify(wrappedQuote)}`);
    assert.ok(!/[「『“‘]$/u.test(line), `行尾不能遗留左引号：${JSON.stringify(wrappedQuote)}`);
  }

  // 3) Per-episode perceptual budget: exhausting Ep1 never starves Ep5
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-prod-polish-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const budgetDir = path.join(dir, 'budget-proj');
  createProject(budgetDir, '分集预算');
  const proj = openProject(budgetDir);
  t.after(() => proj.close());
  proj.media.saveMeasurement('project-perceptual-budget', 'limits-v1', { maxObservationCalls: 2, maxSampledFrames: 100, maxAudioSeconds: 60 });
  recordPerceptualBudgetUsage(proj, { calls: 2, frames: 20, audioSeconds: 10, slot: 'shot/E001/s1/video' });
  assert.equal(readPerceptualBudgetState(proj, { slot: 'shot/E001/s2/video' }).exceeded, true, '第 1 集超限应生效');
  assert.equal(readPerceptualBudgetState(proj, { slot: 'shot/E005/s1/video' }).exceeded, false, '第 5 集应有独立审片预算');

  // 4) Adaptive VAD catches lead-in ambient noise (-26dB noise for 1.8s + -6dB speech tone for 1.2s)
  const noisyWav = path.join(dir, 'noisy-lead.wav');
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.05:r=16000:d=1.8:seed=42',
    '-f', 'lavfi', '-i', 'sine=frequency=500:sample_rate=16000:duration=1.2',
    '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1[out]',
    '-map', '[out]', noisyWav
  ], { step: 'test_noisy_wav' });
  const vad = await detectSpeechIntervals(noisyWav);
  assert.ok(vad.speechRanges.length >= 1 && vad.speechRanges[0].start >= 1.3,
    `自适应 VAD 应过滤掉 -26dB 环境底噪段首，实得 ${JSON.stringify(vad.speechRanges)}`);

  // 5) Native extractAudio from shot video into asset voice_sample + cutPlan.shots[].cues calibrated subtitles
  const clip = path.join(dir, 'shot-with-voice.mp4');
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=24:duration=4.0',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=4.0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
    clip
  ], { step: 'test_voice_clip' });

  const ws = openWorkspace(path.join(dir, 'ws'));
  const uc = createUseCases(ws);
  t.after(() => uc.close());
  const user = { kind: 'user', actor: 'user:test', canApprove: true };
  const agent = { kind: 'host', actor: 'agent:cindy', canApprove: false };
  const { projectId } = await uc.manageProject({ action: 'create', path: path.join(dir, 'p2'), title: '原生能力测试' }, user);
  const assetsRev = await uc.saveContent({
    projectId, kind: 'assets', expectedBase: null, operationId: 'as-1',
    value: [
      { type: 'style', name: '整体画风', description: '2D赛璐珞漫剧风格' },
      { type: 'character', name: '神崎玄一郎', appearance: '冷峻家主', costume: '深黑长袍', personality: '威严冷酷', voice: '低沉男声' },
      { type: 'scene', name: '教室', description: '傍晚教室' }
    ]
  }, agent);
  await uc.approveVersion({ projectId, type: 'content', versionId: assetsRev.revision?.id ?? assetsRev.id, expectedCurrent: null, userConfirmation: 'ok', operationId: 'ap-as-1' }, agent);
  const sbRev = await uc.saveContent({
    projectId, kind: 'storyboard', episode: 1, expectedBase: null, operationId: 'sb-1',
    value: {
      shots: [{ id: 's1', seq: 1, duration: 4, scene: '教室', characters: ['神崎玄一郎'], framing: '中景', camera: '固定', action: '玄一郎开口', line: '别动我同桌！', speaker: '神崎玄一郎', image_prompt: '教室中景' }]
    }
  }, agent);
  await uc.approveVersion({ projectId, type: 'content', versionId: sbRev.revision?.id ?? sbRev.id, expectedCurrent: null, userConfirmation: 'ok', operationId: 'ap-sb-1' }, agent);
  const vid = await uc.attachMedia({ projectId, episode: 1, shot: 1, use: 'video', path: clip, operationId: 'v-1' }, agent);
  await uc.approveVersion({ projectId, type: 'media', versionId: vid.media.id, expectedCurrent: null, userConfirmation: 'ok', operationId: 'ap-v-1' }, agent);

  const extracted = await uc.attachMedia({
    projectId, asset: '神崎玄一郎', use: 'voice_sample',
    extractAudio: { mediaId: vid.media.id, start: 0.5, end: 2.5 },
    operationId: 'ext-voice-1'
  }, agent);
  assert.equal(extracted.media.kind, 'audio');
  assert.equal(extracted.media.slot, 'asset/神崎玄一郎/voice_sample');
  assert.ok(extracted.duration >= 1.8 && extracted.duration <= 2.3, `抽取音频时长应约 2 秒，实得 ${extracted.duration}`);
  assert.ok(fs.existsSync(extracted.path));

  const composed = await uc.composeEpisode({
    projectId, episode: 1, mode: 'final', wait: 120,
    cutPlan: {
      episode: 1,
      shots: [{ seq: 1, cues: [{ start: 2.3, end: 3.6, text: '别动我同桌！' }] }]
    }
  }, agent);
  assert.equal(composed.render.state, 'done');
  const srtFile = path.join(dir, 'p2', composed.media.file.replace(/\.mp4$/, '.srt'));
  assert.ok(fs.existsSync(srtFile), '成片应生成对应 .srt 文件');
  assert.match(fs.readFileSync(srtFile, 'utf8'), /00:00:02,300 --> 00:00:03,600\n别动我同桌！/, 'cutPlan 精校字幕时间应准确写入成片 SRT');
});
