import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openProject, episodeSlot } from '../packages/project/index.js';
import {
  buildBrowserHandoff,
  buildMcpAdapterPayload,
  evaluatePlatformPreflight,
  getPublishPlatform,
  listPublishPlatforms,
  normalizePlatformId,
  packBodyWithHashtags
} from '../packages/production/publish-platforms.js';
import { locate, probe, run } from '../packages/media/tools.js';
import { startService } from '../apps/service/server.js';

async function makeSampleVideo(file, { width = 360, height = 640, duration = 2, color = '0x223355' } = {}) {
  await run('ffmpeg', [
    '-hide_banner', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${width}x${height}:r=25:d=${duration}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=44100:duration=${duration}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k', '-shortest',
    file
  ], { step: 'test_video', timeoutMs: 30_000 });
}

test('平台规格目录、别名归一化、#hashtag 拼装、预检与 AiToEarn 适配映射', () => {
  const all = listPublishPlatforms();
  assert.equal(all.length, 10);
  assert.equal(listPublishPlatforms({ region: 'CN' }).length, 5);
  assert.equal(listPublishPlatforms({ region: 'GLOBAL' }).length, 5);

  assert.equal(normalizePlatformId('小红书'), 'xiaohongshu');
  assert.equal(normalizePlatformId('xhs'), 'xiaohongshu');
  assert.equal(normalizePlatformId('视频号'), 'wechat_channels');
  assert.equal(normalizePlatformId('b站'), 'bilibili');
  assert.equal(normalizePlatformId('twitter'), 'x');
  assert.equal(normalizePlatformId('unknown_plat'), null);

  assert.equal(getPublishPlatform('xiaohongshu').defaultChannel, 'browser_draft');
  assert.equal(getPublishPlatform('wechat_channels').defaultChannel, 'browser_draft');
  assert.equal(getPublishPlatform('douyin').defaultChannel, 'browser_draft');
  assert.equal(getPublishPlatform('tiktok').defaultChannel, 'mcp_relay');
  assert.equal(getPublishPlatform('youtube').defaultChannel, 'mcp_relay');

  const packed = packBodyWithHashtags('末班车第一集 #悬疑', ['悬疑', 'AI短剧', '#反转']);
  assert.equal(packed, '末班车第一集 #悬疑\n#AI短剧 #反转');

  // Bilibili requires >= 1 tag and cover.
  const biliSpec = getPublishPlatform('bilibili');
  const biliFail = evaluatePlatformPreflight(biliSpec, {
    probeInfo: { duration: 45, video: { width: 1920, height: 1080, codec: 'h264' } },
    sizeBytes: 10 * 1024 * 1024,
    title: '末班车 E01',
    body: '简介',
    tags: [],
    hasCover: false,
    aiDisclosure: true
  });
  assert.equal(biliFail.ok, false);
  assert.ok(biliFail.errors.some(e => e.id === 'cover.required'));
  assert.ok(biliFail.errors.some(e => e.id === 'meta.minTags'));

  // X enforces 280-char total body+hashtags and maps made_with_ai.
  const xSpec = getPublishPlatform('x');
  const xTooLong = evaluatePlatformPreflight(xSpec, {
    probeInfo: { duration: 30, video: { width: 1280, height: 720, codec: 'h264' } },
    sizeBytes: 5 * 1024 * 1024,
    title: '',
    body: 'a'.repeat(290),
    tags: ['AI'],
    hasCover: true,
    aiDisclosure: true
  });
  assert.equal(xTooLong.ok, false);
  assert.ok(xTooLong.errors.some(e => e.id === 'meta.body'));

  const aitoTikTok = buildMcpAdapterPayload(getPublishPlatform('tiktok'), {
    provider: 'mcp:aitoearn',
    title: 'Last Tram',
    body: 'Episode 1',
    tags: ['ShortDrama'],
    aiDisclosure: true,
    videoPath: '/tmp/v.mp4'
  });
  assert.equal(aitoTikTok.adapter, 'aitoearn');
  assert.equal(aitoTikTok.platformSlug, 'tiktok');
  assert.equal(aitoTikTok.payload.options.is_aigc, true);
  assert.match(aitoTikTok.payload.body, /#ShortDrama/);

  const aitoYt = buildMcpAdapterPayload(getPublishPlatform('youtube'), {
    provider: 'mcp:aitoearn',
    title: 'Last Tram',
    body: 'Ep 1',
    tags: ['Drama'],
    aiDisclosure: true,
    videoPath: '/tmp/v.mp4',
    coverPath: '/tmp/c.jpg'
  });
  assert.equal(aitoYt.payload.options.containsSyntheticMedia, true);

  const aitoDouyin = buildMcpAdapterPayload(getPublishPlatform('douyin'), {
    provider: 'mcp:aitoearn',
    title: '末班车',
    body: '第一集',
    tags: ['短剧'],
    aiDisclosure: true,
    videoPath: '/tmp/v.mp4'
  });
  assert.equal(aitoDouyin.deliveryMode, 'qr_handoff');
  assert.equal(aitoDouyin.requiresTwoStepQr, true);

  const aitoIg = buildMcpAdapterPayload(getPublishPlatform('instagram_reels'), {
    provider: 'mcp:aitoearn',
    title: '',
    body: 'Reel',
    tags: ['Reels'],
    aiDisclosure: true,
    videoPath: '/tmp/v.mp4'
  });
  assert.equal(aitoIg.publishMode, 'reel');
});

test('短剧与纯剪辑多平台发行包、浏览器草稿箱、外部发布 MCP 授权防重与状态机全链路', async t => {
  const hasFfmpeg = Boolean(locate().ffmpeg && locate().ffprobe);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-publish-'));
  const home = path.join(dir, 'home');
  const service = await startService({ home, port: 0 });
  t.after(async () => {
    await service.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Web session (user) + MCP host (agent:cindy).
  const ticket = service.mintTicket({});
  const cookie = (await fetch(ticket.url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const res = await fetch(service.url + route, {
      method: body !== undefined ? 'POST' : 'GET',
      headers: { cookie, origin: service.url, 'content-type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json() };
  };

  const hostToken = service.workspace.addHost('cindy');
  let rpcId = 0;
  const mcp = async (method, params) => {
    const res = await fetch(service.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + hostToken, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params })
    });
    return res.json();
  };
  const mcpTool = async (name, args) => (await mcp('tools/call', { name, arguments: args })).result;

  // Verify MCP resource openbacklot://skills/publish is registered and readable.
  const skillRead = await mcp('resources/read', { uri: 'openbacklot://skills/publish' });
  assert.match(skillRead.result.contents[0].text, /browser_draft/);
  assert.match(skillRead.result.contents[0].text, /mcp_relay/);

  // Create drama project and register an accepted final delivery video + SRT.
  const workDir = path.join(dir, '末班车');
  const created = (await web('/api/projects/create', { path: workDir, title: '末班车' })).data;
  const pid = created.projectId;

  const sampleMp4 = path.join(dir, 'sample-vertical.mp4');
  if (hasFfmpeg) {
    await makeSampleVideo(sampleMp4, { width: 360, height: 640, duration: 2 });
  } else {
    fs.writeFileSync(sampleMp4, Buffer.from('00000018667479706d703432', 'hex'));
  }

  // Register accepted final cut into the project directly.
  const proj = openProject(workDir);
  const slot = episodeSlot(1, 'final');
  const savedMedia = proj.media.addMedia(slot, fs.readFileSync(sampleMp4), {
    ext: 'mp4',
    kind: 'video',
    mime: 'video/mp4',
    origin: 'compose',
    inputs: { duration: 2 },
    actor: 'test'
  });
  proj.media.decide(savedMedia.id, 'accepted', { actor: 'user:test', note: '定稿' });
  const masterAbs = path.join(workDir, savedMedia.file);
  const masterSrt = masterAbs.replace(/\.mp4$/, '.srt');
  fs.writeFileSync(masterSrt, '1\n00:00:00,100 --> 00:00:01,500\n末班车来了。\n', 'utf8');
  const masterSizeBefore = fs.statSync(masterAbs).size;
  proj.close();

  // 1) List platforms via MCP.
  const plats = (await mcpTool('compose_episode', { projectId: pid, episode: 1, action: 'publish', publish: { mode: 'platforms' } })).structuredContent;
  assert.equal(plats.platforms.length, 10);

  // 2) Prepare release pack for Xiaohongshu (CN, requires cover -> auto-extracted when ffmpeg available).
  let fallbackCover = null;
  if (!hasFfmpeg) {
    fallbackCover = path.join(dir, 'cover.jpg');
    fs.writeFileSync(fallbackCover, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  }
  const xhsRes = (await mcpTool('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'publish',
    publish: {
      mode: 'prepare',
      platform: 'xiaohongshu',
      tags: ['悬疑短剧', 'AI短片'],
      ...(fallbackCover ? { coverPath: fallbackCover } : {})
    }
  })).structuredContent;
  assert.equal(xhsRes.pack.platform, 'xiaohongshu');
  assert.equal(xhsRes.preflight.ok, true);
  assert.ok(xhsRes.pack.coverFile, '小红书发行包应包含封面图');
  assert.ok(xhsRes.pack.subtitleFile, '发行包应随附字幕');
  assert.ok(fs.existsSync(xhsRes.pack.paths.video));
  assert.ok(fs.existsSync(xhsRes.pack.paths.manifest));
  assert.ok(fs.existsSync(xhsRes.copyFile));
  assert.equal(xhsRes.browserHandoff.stopBeforePublish, true);
  assert.equal(xhsRes.browserHandoff.fields.packDir, xhsRes.pack.paths.packDir);
  assert.match(xhsRes.browserHandoff.uploadFallback.whenBlockedBySandbox, /沙箱/);
  assert.ok(xhsRes.browserHandoff.steps.some(s => /沙箱|手动拖入/.test(s)));
  assert.equal(fs.statSync(masterAbs).size, masterSizeBefore, '原母版文件未被改动');

  // Verify cover image dimensions (3:4 -> 1080x1440) when ffprobe is present.
  if (hasFfmpeg) {
    const coverInfo = await probe(xhsRes.pack.paths.cover);
    assert.equal(coverInfo.video.width, 1080);
    assert.equal(coverInfo.video.height, 1440);

    // Also verify adapt=true transcoding vertical 9:16 -> horizontal 16:9 YouTube release pack.
    const ytAdapt = (await mcpTool('compose_episode', {
      projectId: pid,
      episode: 1,
      action: 'publish',
      publish: { mode: 'prepare', platform: 'youtube', adapt: true, adaptFit: 'pad' }
    })).structuredContent;
    assert.equal(ytAdapt.pack.adapted, true);
    assert.equal(ytAdapt.preflight.ok, true);
    const ytProbe = await probe(ytAdapt.pack.paths.video);
    assert.equal(ytProbe.video.width, 1920);
    assert.equal(ytProbe.video.height, 1080);
    // Original master stays 360x640!
    const origProbe = await probe(masterAbs);
    assert.equal(origProbe.video.width, 360);
    assert.equal(origProbe.video.height, 640);
  }

  // 3) Browser draft handoff + publish URL recording + XSS rejection.
  const xhsReserve = (await mcpTool('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'publish',
    publish: {
      mode: 'reserve',
      packId: xhsRes.pack.id,
      channel: 'browser_draft',
      accountName: '主号',
      operationId: 'op-xhs-1'
    }
  })).structuredContent;
  assert.equal(xhsReserve.reserved, true);
  assert.equal(xhsReserve.record.state, 'awaiting_user');
  assert.equal(xhsReserve.browserHandoff.stopBeforePublish, true);

  const badUrl = await mcpTool('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'publish',
    publish: { mode: 'record', recordId: xhsReserve.record.id, state: 'published', workUrl: 'javascript:alert(1)' }
  });
  assert.equal(badUrl.isError, true);
  assert.equal(badUrl.structuredContent.error.code, 'INVALID');

  const xhsDone = (await mcpTool('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'publish',
    publish: {
      mode: 'record',
      recordId: xhsReserve.record.id,
      state: 'published',
      workUrl: 'https://www.xiaohongshu.com/explore/abc123'
    }
  })).structuredContent;
  assert.equal(xhsDone.record.state, 'published');
  assert.equal(xhsDone.record.workUrl, 'https://www.xiaohongshu.com/explore/abc123');
  assert.ok(xhsDone.record.publishedAt);

  // Verify styled cover rendered (Chrome if installed, or safe raw fallback).
  assert.ok(xhsRes.coverRender, '应返回封面渲染回执');
  assert.ok(['editorial', 'raw'].includes(xhsRes.coverRender.style));

  // Post-publish analytics feedback + promote lesson directly into project preferences.
  const reviewed = (await web(`/api/projects/${pid}/publish/records/${xhsReserve.record.id}`, {
    metrics: {
      views: 18600,
      likes: 720,
      completionRate: 46.5,
      dropOffSec: 2.8,
      commentsSummary: '前3秒悬念抓人，但字幕偏小',
      lesson: '下集开场直接切特写冲突，字幕字号放大 15%'
    },
    saveLessonToPreferences: true,
    lessonStage: 'storyboard'
  })).data;
  assert.equal(reviewed.record.metrics.views, 18600);
  assert.equal(reviewed.record.metrics.completionRate, 46.5);
  assert.ok(reviewed.savedPreference, '复盘结论应成功沉淀为本作品创作偏好');
  assert.equal(reviewed.savedPreference.scope, 'project');
  assert.equal(reviewed.savedPreference.stage, 'storyboard');
  assert.match(reviewed.savedPreference.rule, /字幕字号放大/);

  // Cross-episode publish matrix via MCP and HTTP.
  const matrixMcp = (await mcpTool('compose_episode', {
    projectId: pid, episode: 1, action: 'publish', publish: { mode: 'matrix' }
  })).structuredContent;
  assert.equal(matrixMcp.totals.published, 1);
  assert.equal(matrixMcp.totals.views, 18600);
  assert.equal(matrixMcp.rows[0].cells.xiaohongshu.state, 'published');
  const matrixHttp = (await web(`/api/projects/${pid}/publish/matrix`)).data;
  assert.equal(matrixHttp.totals.published, 1);

  // Terminal published record rejects regressing back to reserved.
  const regress = await mcpTool('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'publish',
    publish: { mode: 'record', recordId: xhsReserve.record.id, state: 'reserved' }
  });
  assert.equal(regress.isError, true);
  assert.equal(regress.structuredContent.error.code, 'CONFLICT');

  // 4) MCP Relay security gates: localOnly block -> missing grant block -> grant -> require userConfirmation -> reserve -> idempotency -> conflict -> QR handoff -> unknown -> published.
  const dyPack = (await mcpTool('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'publish',
    publish: { mode: 'prepare', platform: 'douyin' }
  })).structuredContent;
  assert.equal(dyPack.relayAccess.granted, false);

  // Missing grant -> PRIVACY_BLOCKED.
  const noGrant = await mcpTool('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'publish',
    publish: {
      mode: 'reserve',
      packId: dyPack.pack.id,
      channel: 'mcp_relay',
      provider: 'mcp:aitoearn',
      userConfirmation: '确认发抖音',
      operationId: 'op-dy-1'
    }
  });
  assert.equal(noGrant.isError, true);
  assert.equal(noGrant.structuredContent.error.code, 'PRIVACY_BLOCKED');
  assert.equal(noGrant.structuredContent.error.details.needsGrant, true);

  // Grant publish capability to mcp:aitoearn via manage_project(action="grant_routing").
  const granted = await mcpTool('manage_project', {
    action: 'grant_routing',
    projectId: pid,
    grants: [{ capability: 'publish', provider: 'mcp:aitoearn', allowed: true }],
    userConfirmation: '允许通过 AiToEarn 外发成片和封面',
    operationId: 'grant-pub-1'
  });
  assert.notEqual(granted.isError, true);

  // Without userConfirmation -> FORBIDDEN.
  const noConfirm = await mcpTool('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'publish',
    publish: {
      mode: 'reserve',
      packId: dyPack.pack.id,
      channel: 'mcp_relay',
      provider: 'mcp:aitoearn',
      operationId: 'op-dy-1'
    }
  });
  assert.equal(noConfirm.isError, true);
  assert.equal(noConfirm.structuredContent.error.code, 'FORBIDDEN');

  // With userConfirmation -> reserved: true.
  const dyReserved = (await mcpTool('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'publish',
    publish: {
      mode: 'reserve',
      packId: dyPack.pack.id,
      channel: 'mcp_relay',
      provider: 'mcp:aitoearn',
      accountId: 'acc_dy_1',
      accountName: '末班车官号',
      userConfirmation: '确认用 AiToEarn 发布到抖音末班车官号',
      operationId: 'op-dy-1'
    }
  })).structuredContent;
  assert.equal(dyReserved.reserved, true);
  assert.equal(dyReserved.record.state, 'reserved');
  assert.equal(dyReserved.mcpAdapter.adapter, 'aitoearn');
  assert.equal(dyReserved.mcpAdapter.requiresTwoStepQr, true);

  // Idempotent replay with same operationId returns duplicate: true, reserved: false.
  const replay = (await mcpTool('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'publish',
    publish: {
      mode: 'reserve',
      packId: dyPack.pack.id,
      channel: 'mcp_relay',
      provider: 'mcp:aitoearn',
      accountId: 'acc_dy_1',
      accountName: '末班车官号',
      userConfirmation: '确认用 AiToEarn 发布到抖音末班车官号',
      operationId: 'op-dy-1'
    }
  })).structuredContent;
  assert.equal(replay.duplicate, true);
  assert.equal(replay.reserved, false);
  assert.equal(replay.record.id, dyReserved.record.id);

  // New operationId for same media+platform+account while in-flight -> CONFLICT.
  const dupConflict = await mcpTool('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'publish',
    publish: {
      mode: 'reserve',
      packId: dyPack.pack.id,
      channel: 'mcp_relay',
      provider: 'mcp:aitoearn',
      accountId: 'acc_dy_1',
      userConfirmation: '再来一次',
      operationId: 'op-dy-2'
    }
  });
  assert.equal(dupConflict.isError, true);
  assert.equal(dupConflict.structuredContent.error.code, 'CONFLICT');

  // Lifecycle: submitted -> awaiting_user (Douyin QR) -> unknown -> published.
  await mcpTool('compose_episode', {
    projectId: pid, episode: 1, action: 'publish',
    publish: { mode: 'record', recordId: dyReserved.record.id, state: 'submitted', externalFlowId: 'flow_1', externalTaskId: 'task_1' }
  });
  const qrRec = (await mcpTool('compose_episode', {
    projectId: pid, episode: 1, action: 'publish',
    publish: {
      mode: 'record',
      recordId: dyReserved.record.id,
      state: 'awaiting_user',
      externalRecordId: 'rec_1',
      handoff: { kind: 'qr', shortLink: 'https://v.douyin.com/abc', qrImageUrl: 'https://cdn.example.com/qr.png', expiresAt: '2026-12-20T00:00:00Z' }
    }
  })).structuredContent;
  assert.equal(qrRec.record.state, 'awaiting_user');
  assert.equal(qrRec.record.handoff.shortLink, 'https://v.douyin.com/abc');

  const unkRec = (await mcpTool('compose_episode', {
    projectId: pid, episode: 1, action: 'publish',
    publish: { mode: 'record', recordId: dyReserved.record.id, state: 'unknown', note: '回查超时' }
  })).structuredContent;
  assert.equal(unkRec.record.state, 'unknown');

  const statusWithUnk = (await mcpTool('compose_episode', {
    projectId: pid, episode: 1, action: 'publish', publish: { mode: 'status' }
  })).structuredContent;
  assert.equal(statusWithUnk.summary.needsReconcileCount, 1);
  assert.match(statusWithUnk.guidance.message, /unknown|状态未知/);

  // 5) HTTP file serving and security boundaries.
  const copyHttp = await fetch(`${service.url}/api/projects/${pid}/publish/packs/${xhsRes.pack.id}/copy`, { headers: { cookie } });
  assert.equal(copyHttp.status, 200);
  assert.match(await copyHttp.text(), /小红书/);

  const coverHttp = await fetch(`${service.url}/api/projects/${pid}/publish/packs/${xhsRes.pack.id}/cover`, { headers: { cookie } });
  assert.equal(coverHttp.status, 200);

  // Reveal pack folder forbidden for non-user host token.
  const hostReveal = await fetch(`${service.url}/api/projects/${pid}/publish/packs/${xhsRes.pack.id}/reveal`, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + hostToken, 'content-type': 'application/json' },
    body: '{}'
  });
  assert.equal(hostReveal.status, 403);

  // 6) Verify localOnly project blocks mcp_relay even after preparing a local pack.
  const localDir = path.join(dir, '仅本机短片');
  const localProj = (await web('/api/projects/create', { path: localDir, title: '仅本机短片' })).data;
  await mcpTool('manage_project', {
    action: 'kickoff_apply',
    projectId: localProj.projectId,
    localOnly: true,
    userConfirmation: '只用本机素材',
    operationId: 'kickoff-local-only'
  });
  const lp = openProject(localDir);
  const lm = lp.media.addMedia(episodeSlot(1, 'final'), fs.readFileSync(sampleMp4), {
    ext: 'mp4', kind: 'video', mime: 'video/mp4', origin: 'compose', inputs: { duration: 2 }, actor: 'test'
  });
  lp.media.decide(lm.id, 'accepted', { actor: 'user:test' });
  lp.close();

  const localPack = (await mcpTool('compose_episode', {
    projectId: localProj.projectId, episode: 1, action: 'publish', publish: { mode: 'prepare', platform: 'tiktok' }
  })).structuredContent;
  assert.equal(localPack.relayAccess.localOnly, true);
  const localRelayBlocked = await mcpTool('compose_episode', {
    projectId: localProj.projectId, episode: 1, action: 'publish',
    publish: { mode: 'reserve', packId: localPack.pack.id, channel: 'mcp_relay', provider: 'mcp:aitoearn', userConfirmation: '发', operationId: 'op-local-1' }
  });
  assert.equal(localRelayBlocked.isError, true);
  assert.equal(localRelayBlocked.structuredContent.error.code, 'PRIVACY_BLOCKED');

  // 7) Verify pure-edit Video Studio project also supports compose_episode(action="publish")!
  const editDir = path.join(dir, '口播剪辑');
  const editCreated = (await web('/api/projects/create', { path: editDir, title: '口播剪辑', mode: 'edit' })).data;
  // Import sample video and render a preview in Video Studio when ffmpeg is present.
  if (hasFfmpeg) {
    const imported = (await mcpTool('compose_episode', {
      projectId: editCreated.projectId,
      episode: 1,
      action: 'edit',
      revision: 0,
      cutPlan: { op: 'import', sources: [sampleMp4] }
    })).structuredContent;
    assert.ok(imported.assets?.length > 0, 'Studio 应成功导入素材');

    // Before exporting, imported source video is already selectable and publishable directly!
    const preExportStatus = (await mcpTool('compose_episode', {
      projectId: editCreated.projectId,
      episode: 1,
      action: 'publish',
      publish: { mode: 'status' }
    })).structuredContent;
    assert.equal(preExportStatus.sourceCandidates.length, 1);
    assert.equal(preExportStatus.sourceCandidates[0].mode, 'source');
    const rawSourcePack = (await mcpTool('compose_episode', {
      projectId: editCreated.projectId,
      episode: 1,
      action: 'publish',
      publish: { mode: 'prepare', platform: 'douyin', mediaId: imported.assets[0].id }
    })).structuredContent;
    assert.equal(rawSourcePack.pack.platform, 'douyin');
    assert.ok(fs.existsSync(rawSourcePack.pack.paths.video));

    const rendered = (await mcpTool('compose_episode', {
      projectId: editCreated.projectId,
      episode: 1,
      action: 'edit',
      mode: 'final',
      revision: imported.revision,
      cutPlan: { op: 'render' }
    })).structuredContent;
    let editState = rendered;
    for (let i = 0; i < 60 && editState.job?.state === 'running'; i++) {
      editState = (await mcpTool('compose_episode', {
        projectId: editCreated.projectId,
        episode: 1,
        action: 'edit',
        cutPlan: { op: 'read', jobId: editState.job.id, waitMs: 500 }
      })).structuredContent;
    }
    assert.ok(editState.outputs?.length > 0, 'Studio 应成功导出成片');
    const studioPack = (await mcpTool('compose_episode', {
      projectId: editCreated.projectId,
      episode: 1,
      action: 'publish',
      publish: { mode: 'prepare', platform: 'tiktok' }
    })).structuredContent;
    assert.equal(studioPack.pack.episode, null);
    assert.equal(studioPack.pack.platform, 'tiktok');
    assert.equal(studioPack.preflight.ok, true);
    assert.ok(fs.existsSync(studioPack.pack.paths.video));
    assert.ok(fs.existsSync(studioPack.pack.paths.cover));

    // 8) Regenerate cover (HTTP + MCP), redo pack with replacePackId, and delete pack guards.
    // 8a) Regenerate cover in place via HTTP POST /publish/packs/:packId/cover.
    const regenHttp = await web(`/api/projects/${editCreated.projectId}/publish/packs/${studioPack.pack.id}/cover`, {
      coverStyle: 'bold_hook',
      coverTitle: '新版爆款大字',
      coverBadge: '重做测试',
      coverAtSec: 0.8
    });
    assert.equal(regenHttp.status, 200);
    assert.equal(regenHttp.data.pack.id, studioPack.pack.id);
    assert.equal(regenHttp.data.pack.coverConfig.style, 'bold_hook');
    assert.equal(regenHttp.data.pack.coverConfig.title, '新版爆款大字');
    assert.equal(regenHttp.data.pack.coverConfig.atSec, 0.8);
    assert.ok(fs.existsSync(regenHttp.data.pack.paths.cover));

    // 8b) Regenerate cover with randomFrame=true via MCP.
    const regenMcp = (await mcpTool('compose_episode', {
      projectId: editCreated.projectId,
      episode: 1,
      action: 'publish',
      publish: { mode: 'regenerate_cover', packId: studioPack.pack.id, randomFrame: true, coverStyle: 'cinematic' }
    })).structuredContent;
    assert.equal(regenMcp.pack.id, studioPack.pack.id);
    assert.equal(regenMcp.pack.coverConfig.style, 'cinematic');
    assert.ok(fs.existsSync(regenMcp.pack.paths.cover));

    // 8c) Redo pack with replacePackId deletes old pack & directory when old pack has no active/published records.
    const oldStudioDir = studioPack.pack.paths.packDir;
    const redoOk = (await mcpTool('compose_episode', {
      projectId: editCreated.projectId,
      episode: 1,
      action: 'publish',
      publish: {
        mode: 'prepare',
        platform: 'tiktok',
        title: '重做后的 TikTok 标题',
        replacePackId: studioPack.pack.id
      }
    })).structuredContent;
    assert.equal(redoOk.replacedPackId, studioPack.pack.id);
    assert.notEqual(redoOk.pack.id, studioPack.pack.id);
    assert.equal(fs.existsSync(oldStudioDir), false, '被替换的旧发行包目录应已删除');
    assert.ok(fs.existsSync(redoOk.pack.paths.video), '新发行包视频应存在');

    // 8d) Pack linked to awaiting_user record is protected from delete (HTTP 409 CONFLICT) and redo keeps it intact.
    const draftRes = (await mcpTool('compose_episode', {
      projectId: editCreated.projectId,
      episode: 1,
      action: 'publish',
      publish: { mode: 'reserve', packId: redoOk.pack.id, channel: 'browser_draft', operationId: 'op-studio-lock-1' }
    })).structuredContent;
    assert.equal(draftRes.record.state, 'awaiting_user');

    const statusLocked = (await mcpTool('compose_episode', {
      projectId: editCreated.projectId, episode: 1, action: 'publish', publish: { mode: 'status' }
    })).structuredContent;
    const lockedPackInfo = statusLocked.packs.find(p => p.id === redoOk.pack.id);
    assert.equal(lockedPackInfo.deletable, false);

    const delBlockedRes = await fetch(`${service.url}/api/projects/${editCreated.projectId}/publish/packs/${redoOk.pack.id}`, {
      method: 'DELETE',
      headers: { cookie, origin: service.url }
    });
    assert.equal(delBlockedRes.status, 409);

    const redoKeepProtected = (await mcpTool('compose_episode', {
      projectId: editCreated.projectId,
      episode: 1,
      action: 'publish',
      publish: { mode: 'prepare', platform: 'tiktok', title: '受保护旧包不覆盖', replacePackId: redoOk.pack.id }
    })).structuredContent;
    assert.equal(redoKeepProtected.replacedPackId, undefined);
    assert.match(redoKeepProtected.replaceSkippedReason, /不能删除/);
    assert.ok(fs.existsSync(redoOk.pack.paths.packDir), '受保护的旧发行包目录应保持完整');

    // 8e) After cancelling the draft reservation, deleting the pack succeeds and removes its directory + abandoned record.
    await mcpTool('compose_episode', {
      projectId: editCreated.projectId,
      episode: 1,
      action: 'publish',
      publish: { mode: 'record', recordId: draftRes.record.id, state: 'cancelled' }
    });
    const delOkRes = await fetch(`${service.url}/api/projects/${editCreated.projectId}/publish/packs/${redoOk.pack.id}`, {
      method: 'DELETE',
      headers: { cookie, origin: service.url }
    });
    assert.equal(delOkRes.status, 200);
    const delOkBody = await delOkRes.json();
    assert.equal(delOkBody.deleted, true);
    assert.equal(delOkBody.removedRecordCount, 1);
    assert.equal(fs.existsSync(redoOk.pack.paths.packDir), false, '删除后发行包目录应已清理');

    // Also delete via MCP publish.mode="delete_pack".
    const delMcp = (await mcpTool('compose_episode', {
      projectId: editCreated.projectId,
      episode: 1,
      action: 'publish',
      publish: { mode: 'delete_pack', packId: redoKeepProtected.pack.id }
    })).structuredContent;
    assert.equal(delMcp.deleted, true);
    assert.equal(fs.existsSync(redoKeepProtected.pack.paths.packDir), false);
  }

  // 9) Cross-agent browser upload staging (stage_upload / unstage_upload), formGuide playbooks, and sandbox blocklist.
  {
    const douyinPack = (await mcpTool('compose_episode', {
      projectId: pid,
      episode: 1,
      action: 'publish',
      publish: {
        mode: 'prepare',
        platform: 'douyin',
        title: '末班车跨Agent表单测试',
        body: '测试两阶段填表',
        tags: ['AI短剧', '悬疑']
      }
    })).structuredContent;

    // 9a) browserHandoff exposes platform formGuide & uploadStrategy across all platforms.
    assert.ok(douyinPack.browserHandoff.formGuide);
    assert.equal(douyinPack.browserHandoff.formGuide.neverClick, '发布');
    assert.equal(douyinPack.browserHandoff.formGuide.tagMode, 'inline_hashtag_enter');
    assert.ok(douyinPack.browserHandoff.formGuide.fieldOrder.some(f => f.key === 'title'));
    assert.ok(douyinPack.browserHandoff.formGuide.fieldOrder.some(f => f.key === 'body_and_tags'));
    assert.ok(douyinPack.browserHandoff.formGuide.fieldOrder.some(f => f.key === 'ai_disclosure'));
    assert.deepEqual(douyinPack.browserHandoff.uploadStrategy.preferredOrder, ['direct', 'workspace_stage', 'user_drop_then_autofill']);
    assert.equal(douyinPack.browserHandoff.fields.packId, douyinPack.pack.id);

    for (const p of listPublishPlatforms()) {
      const h = buildBrowserHandoff(p, {
        packId: 'pack_test',
        packDir: '/tmp/pack',
        videoPath: '/tmp/pack/v.mp4',
        coverPath: '/tmp/pack/cover.jpg',
        title: 'Test Title',
        body: 'Test Body',
        tags: ['tag1'],
        aiDisclosure: true
      });
      assert.ok(h.formGuide?.postLoginEntry, `${p.id} 缺少 postLoginEntry`);
      assert.ok(h.formGuide?.uploadReadyCue, `${p.id} 缺少 uploadReadyCue`);
      assert.ok(h.formGuide?.neverClick, `${p.id} 缺少 neverClick`);
      assert.ok(h.uploadStrategy?.userDropThenAutofill, `${p.id} 缺少 userDropThenAutofill`);
    }

    // 9b) stage_upload stages into a legitimate authorized workspace dir and unstage_upload cleans it cleanly.
    const fakeWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-agent-ws-'));
    t.after(() => fs.rmSync(fakeWorkspace, { recursive: true, force: true }));

    const staged = (await mcpTool('compose_episode', {
      projectId: pid,
      episode: 1,
      action: 'publish',
      publish: {
        mode: 'stage_upload',
        packId: douyinPack.pack.id,
        targetDir: fakeWorkspace
      }
    })).structuredContent;
    assert.equal(staged.staged, true);
    assert.ok(fs.existsSync(staged.videoPath), '暂存的视频文件应存在');
    assert.ok(fs.existsSync(path.join(staged.stageDir, '.ob-stage.json')), '暂存目录应带标记文件');
    assert.equal(fs.statSync(staged.videoPath).size, fs.statSync(douyinPack.pack.paths.video).size);

    const unstaged = (await mcpTool('compose_episode', {
      projectId: pid,
      episode: 1,
      action: 'publish',
      publish: {
        mode: 'unstage_upload',
        packId: douyinPack.pack.id,
        stageDir: staged.stageDir
      }
    })).structuredContent;
    assert.equal(unstaged.unstaged, true);
    assert.equal(fs.existsSync(staged.stageDir), false, 'unstage_upload 后暂存子目录应已清理');
    assert.equal(fs.existsSync(path.join(fakeWorkspace, '.ob-publish-stage')), false, '空的 .ob-publish-stage 父目录应自动清理');

    // 9c) stage_upload strictly blocks host/browser private sandbox directories and symlinks pointing into them.
    const blockedHostSandbox = path.join(fakeWorkspace, 'Library', 'Application Support', 'Cindy', 'browser-runtime', 'media', 'inbound');
    const blockedOpenClaw = path.join(fakeWorkspace, '.openclaw', 'media', 'inbound');
    const blockedSsh = path.join(fakeWorkspace, '.ssh');
    fs.mkdirSync(blockedHostSandbox, { recursive: true });
    fs.mkdirSync(blockedOpenClaw, { recursive: true });
    fs.mkdirSync(blockedSsh, { recursive: true });
    const sneakLink = path.join(fakeWorkspace, 'innocent-link');
    fs.symlinkSync(blockedHostSandbox, sneakLink);

    for (const badDir of [blockedHostSandbox, blockedOpenClaw, blockedSsh, sneakLink, os.homedir()]) {
      const blockedRes = await mcpTool('compose_episode', {
        projectId: pid,
        episode: 1,
        action: 'publish',
        publish: {
          mode: 'stage_upload',
          packId: douyinPack.pack.id,
          targetDir: badDir
        }
      });
      assert.equal(blockedRes.isError, true, `应拦截非法暂存目录：${badDir}`);
      assert.equal(blockedRes.structuredContent.error.code, 'FORBIDDEN', `应返回 FORBIDDEN：${badDir}`);
    }

    // 9d) unstage_upload refuses to delete a normal user directory lacking .ob-stage.json.
    const normalDir = path.join(fakeWorkspace, 'user-files');
    fs.mkdirSync(normalDir, { recursive: true });
    fs.writeFileSync(path.join(normalDir, 'keep.txt'), 'important');
    const badUnstage = await mcpTool('compose_episode', {
      projectId: pid,
      episode: 1,
      action: 'publish',
      publish: {
        mode: 'unstage_upload',
        packId: douyinPack.pack.id,
        stageDir: normalDir
      }
    });
    assert.equal(badUnstage.isError, true);
    assert.equal(badUnstage.structuredContent.error.code, 'FORBIDDEN');
    assert.ok(fs.existsSync(path.join(normalDir, 'keep.txt')), '非暂存目录中的用户文件绝不能被删除');
  }
});
