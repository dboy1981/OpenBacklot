import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';
import { batchView, batchSubtitleCues, batchReviewTimes } from '../packages/production/scene-batch.js';
import { submissionMark } from '../packages/production/shot-prompt-template.js';
import { buildSrt, renderShot } from '../packages/media/compose.js';
import { locate, probe } from '../packages/media/tools.js';

const tools = locate();
const make = (file, args) => execFileSync(tools.ffmpeg, ['-v', 'error', '-y', ...args, file]);

async function boot(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-batch-flow-')));
  const home = path.join(dir, 'home');
  const svc = await startService({ home, port: 0, pollMs: 50 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('codex');
  let rpc = 0;
  const agent = async (name, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await res.json();
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: r.status, data: await r.json() };
  };
  return { dir, svc, agent, web };
}

test('连场写作指南完整暴露，且连场拆解、分段字幕与切点抽帧时间点工作正常', () => {
  const sbGuide = writingGuide('storyboard');
  const spGuide = writingGuide('shot_prompt');
  // 规范只留写连场必须知道的：什么时候并、时间码怎么排、跨条怎么接
  assert.match(sbGuide.instructions, /【并成连场】[\s\S]*换场、跳时、换说话人另起一条[\s\S]*【提交稿格式】[\s\S]*时间码从 0 连续排到 duration[\s\S]*【落幅】[\s\S]*【接入】/);
  assert.match(spGuide.instructions, /【提交稿格式】[\s\S]*【落幅】/);
  assert.doesNotMatch(sbGuide.instructions, /已有分镜：|出片：连场文字核对通过后/);

  const shot = {
    seq: 1,
    duration: 10,
    line: '你来了。 坐吧。',
    video_prompt: submissionMark + '\n【场景：门厅·夜灯·微风】一场戏 2 个镜头，按顺序切换，人物、光线和地点全程一致。\n【接入】林夏站在门厅左侧。\n镜头1【近景】0–4秒：林夏@图片1 推门回头看。\n镜头2【中景】4–10秒：林夏@图片1 抬手说{你来了。}接着走向桌旁说{坐吧。}\n【落幅】林夏坐在桌旁。\n【声音】只有林夏的声音。'
  };
  const view = batchView(shot);
  assert.equal(view.count, 2);
  assert.equal(view.scene, '门厅·夜灯·微风');
  assert.equal(view.handoff.incoming, '林夏站在门厅左侧。');
  assert.equal(view.handoff.outgoing, '林夏坐在桌旁。');

  const sub = batchSubtitleCues({
    seq: 1,
    duration: 10,
    line: '你来了。 坐吧。',
    video_prompt: submissionMark + '\n镜头1【近景】0–4秒：林夏@图片1 推门回头说{你来了。}\n镜头2【中景】4–10秒：林夏@图片1 走向桌旁低声说{坐吧。}'
  });
  assert.equal(sub.cues.length, 2);
  const srt = buildSrt([{ cues: sub.cues, plannedDuration: sub.plannedDuration, line: '你来了。 坐吧。' }], [10]);
  assert.match(srt, /00:00:00,000 --> 00:00:04,000\n你来了。/);
  assert.match(srt, /00:00:04,000 --> 00:00:10,000\n坐吧。/);

  const times = batchReviewTimes(view, 10, 10, 24);
  assert.ok(times.includes(0));
  assert.ok(times.includes(3.85), '切点前应抽帧');
  assert.ok(times.includes(4.15), '切点后应抽帧');
  assert.ok(times.includes(9.95));
});

test('服务层接入连场：Seedance 2.5 放宽至 30 秒、hasTake 跳过 B28、免独立首帧并转换引号台词', async t => {
  const { dir, agent, web } = await boot(t);
  const { projectId } = (await web('/projects/create', { path: path.join(dir, '连场剧'), title: '连场剧' })).data;
  const P = `/projects/${projectId}`;
  const approve = async id => {
    const res = await web(`${P}/revisions/${id}/approve`, { operationId: 'ok-' + id });
    assert.equal(res.status, 200, JSON.stringify(res.data));
  };

  // Seed assets (keep scene + character simple) and episode script.
  const assets = writingGuide('assets').example;
  const charName = assets.find(a => a.type === 'character').name;
  const sceneName = assets.find(a => a.type === 'scene').name;
  const rAssets = await agent('save_content', { kind: 'assets',  projectId, value: assets, expectedBase: null, operationId: 'a1' });
  await approve(rAssets.id);
  const scriptText = `【场景1】${sceneName} · 夜 · 内\n△ ${charName}站在门厅中央。\n${charName}：你来了。\n△ ${charName}转身走近。\n${charName}：坐吧。`;
  const rEp = await agent('save_content', { kind: 'episode',  projectId, episode: 1, text: scriptText, expectedBase: null, operationId: 'e1' });
  await approve(rEp.id);

  // Enable firstFrame=true and configure Seedance 2.5 video model.
  const optRes = await web('/shot-options', { projectId, name: 'firstFrame', enabled: true });
  assert.equal(optRes.status, 200);
  const sd25 = { id: 'ark/seedance-2.5', providerId: 'ark', name: 'Seedance 2.5', location: 'cloud' };
  const sd1 = { id: 'ark/seedance-1.5', providerId: 'ark', name: 'Seedance 1.5', location: 'cloud' };
  await agent('report_host', { host: 'codex', executionLocation: 'local', supports: { sessionClaim: true }, catalog: { video: [sd25, sd1] } });
  await web('/routing', { scope: 'project', projectId, capability: 'video', value: { method: 'host-model', host: 'codex', modelId: sd25.id, providerId: sd25.providerId } });
  await web(`${P}/grants`, { capability: 'video', provider: 'codex:ark' });

  const baseShot = writingGuide('storyboard').example.shots[0];
  const batchShot = {
    ...baseShot,
    seq: 1,
    scene: sceneName,
    characters: [charName],
    speaker: charName,
    line: '你来了。 坐吧。',
    duration: 20,
    action: `${charName}站在门厅中央回头看，随即走近。`,
    source_excerpt: `${charName}：你来了。\n${charName}：坐吧。`,
    video_prompt: `${submissionMark}\n【场景：${sceneName}·夜灯·微风】一场戏 2 个镜头，按顺序切换，人物、光线和地点全程一致。\n镜头1【近景】0–8秒：${charName}@图片1 站在门厅中央回头看，说“你来了。”\n镜头2【中景】8–20秒：${charName}@图片1 走向桌旁低声说“坐吧。”镜头停在${charName}@图片1 的正面中景。\n【落幅】${charName}停在桌旁。\n【声音】只有${charName}的声音。`
  };
  const rBoard = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots: [batchShot] }, expectedBase: null, operationId: 'sb1' });
  assert.ok(rBoard.id, JSON.stringify(rBoard.error));
  const durErrs = rBoard.checks.errors.filter(e => /超过.*15.*秒|上限/.test(e.message));
  assert.equal(durErrs.length, 0, 'Seedance 2.5 路由下 20 秒连场不应按 15 秒上限报超长: ' + JSON.stringify(rBoard.checks.errors));

  // Switch to Seedance 1.5 (15s cap) and re-inspect: 20s should now be flagged.
  await web('/routing', { scope: 'project', projectId, capability: 'video', value: { method: 'host-model', host: 'codex', modelId: sd1.id, providerId: sd1.providerId } });
  const recheck = await agent('inspect_stage', { projectId, kind: 'storyboard', episode: 1, revisionId: rBoard.id });
  assert.ok(recheck.checks.errors.some(e => /20/.test(e.message) && /15/.test(e.message)), '切回 15 秒模型后应提示 20 秒超限');

  // Switch back to Seedance 2.5 and approve storyboard.
  await web('/routing', { scope: 'project', projectId, capability: 'video', value: { method: 'host-model', host: 'codex', modelId: sd25.id, providerId: sd25.providerId } });
  await approve(rBoard.id);

  // Attach portrait & scene reference images so prepare_generation can build the video request.
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  for (const [idx, name] of [charName, sceneName].entries()) {
    const up = await web(`${P}/media/attach`, { asset: name, use: 'portrait', base64: tinyPng.toString('base64'), filename: name + '.png', operationId: 'img-' + idx });
    assert.equal(up.status, 200, JSON.stringify(up.data));
    await web(`${P}/media/${up.data.media.id}/decide`, { verdict: 'approve', operationId: 'ok-img-' + idx });
  }

  // Even with shotOptions.firstFrame=true, batch shot must skip first_frame drawing.
  for (const packet of [false, true]) {
    const info = await agent('get_media', { projectId, scope: 'shot', episode: 1, shot: 1, packet });
    assert.equal(info.guidance.args?.use, 'video');
  }
  const ffReq = await agent('prepare_generation', { projectId, episode: 1, shot: 1, use: 'first_frame' });
  assert.equal(ffReq.error.code, 'CONFLICT');
  assert.match(ffReq.error.message, /连场镜头跳过独立首帧/);

  // Video request must convert quoted dialogue into {dialogue} via bracedDialogue.
  const vidReq = await agent('prepare_generation', { projectId, episode: 1, shot: 1, use: 'video' });
  assert.ok(vidReq.request?.prompt, JSON.stringify(vidReq));
  assert.match(vidReq.request.prompt, /\{你来了。\}/);
  assert.match(vidReq.request.prompt, /\{坐吧。\}/);

  // When shot 1 already has a video take, B28 should NOT suggest merging shot 1 and shot 2.
  const twoSingles = [
    { ...baseShot, seq: 1, scene: sceneName, characters: [charName], speaker: '', line: '', duration: 4, action: `${charName}站在门厅中央抬头看。`, video_prompt: '' },
    { ...baseShot, seq: 2, scene: sceneName, characters: [charName], speaker: '', line: '', duration: 4, action: `${charName}迈步走向窗边。`, video_prompt: '' }
  ];
  const r2 = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots: twoSingles }, expectedBase: rBoard.id, operationId: 'sb2' });
  assert.ok(r2.checks.warnings.some(e => e.code === 'B28' && e.creativeAdvice), '两镜都未出片时应提示 B28 可合并');
  await approve(r2.id);

  // Reserve a video generation on shot 1 so it has an active take/order.
  const rsv = await agent('record_generation', { projectId, episode: 1, shot: 1, use: 'video', action: 'reserve', operationId: 'rsv-1' });
  assert.ok(rsv.generation?.id, JSON.stringify(rsv));
  const afterTake = await agent('inspect_stage', { projectId, kind: 'storyboard', episode: 1 });
  assert.ok(!afterTake.checks.warnings.some(e => e.code === 'B28'), '已有出片记录后 B28 应跳过已拍镜头');
});

test('FFmpeg 连场审片切点抽帧与配音偏移合成', { skip: !tools.ffmpeg || !tools.ffprobe ? '本机没有 FFmpeg' : false }, async t => {
  const { dir, agent, web } = await boot(t);
  const { projectId } = (await web('/projects/create', { path: path.join(dir, '连场合成'), title: '连场合成' })).data;
  const P = `/projects/${projectId}`;
  const approve = async id => { await web(`${P}/revisions/${id}/approve`, { operationId: 'ok-' + id }); };

  const assets = writingGuide('assets').example;
  const charName = assets.find(a => a.type === 'character').name;
  const sceneName = assets.find(a => a.type === 'scene').name;
  await approve((await agent('save_content', { kind: 'assets',  projectId, value: assets, expectedBase: null, operationId: 'a1' })).id);
  const scriptText = `【场景1】${sceneName} · 夜 · 内\n△ ${charName}推门。\n${charName}：你来了。`;
  await approve((await agent('save_content', { kind: 'episode',  projectId, episode: 1, text: scriptText, expectedBase: null, operationId: 'e1' })).id);

  const baseShot = writingGuide('storyboard').example.shots[0];
  const batchShot = {
    ...baseShot,
    seq: 1,
    scene: sceneName,
    characters: [charName],
    speaker: charName,
    line: '你来了。',
    duration: 6,
    action: `${charName}推门后开口。`,
    video_prompt: `${submissionMark}\n镜头1【全景】0–3秒：${charName}@图片1 推门进来。\n镜头2【近景】3–6秒：${charName}@图片1 抬头说{你来了。}`
  };
  const rBoard = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: { shots: [batchShot] }, expectedBase: null, operationId: 'sb1' });
  await approve(rBoard.id);

  const mp4 = path.join(dir, 'batch.mp4');
  const m4a = path.join(dir, 'voice.m4a');
  make(mp4, ['-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=24:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);
  make(m4a, ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'aac']);

  const upVid = await web(`${P}/media/attach`, { episode: 1, shot: 1, use: 'video', base64: fs.readFileSync(mp4).toString('base64'), operationId: 'v1' });
  assert.equal(upVid.status, 200);
  await web(`${P}/media/${upVid.data.media.id}/decide`, { verdict: 'approve', operationId: 'ok-v1' });

  const inspected = await agent('inspect_review_media', { projectId, episode: 1, shot: 1, use: 'video' });
  assert.equal(inspected.context.batch, true);
  assert.equal(inspected.context.batchDetail.count, 2);
  const frameTimes = inspected.frames.map(f => f.time);
  assert.ok(frameTimes.includes(2.85) && frameTimes.includes(3.15), '应包含 3 秒切点前后抽帧: ' + JSON.stringify(frameTimes));

  // Verify renderShot with voiceOffset=3 delays audio and keeps total >= 5.25s (actually 6s).
  const outMp4 = path.join(dir, 'delayed.mp4');
  const info = await renderShot({
    source: { kind: 'video', file: mp4 },
    voice: m4a,
    voiceOffset: 3,
    format: { width: 360, height: 640, fps: 24, crf: 30, preset: 'veryfast' },
    output: outMp4,
    step: 'shot:1'
  });
  assert.ok(info.duration >= 6);
  const probed = await probe(outMp4);
  assert.ok(probed.audio);

  const colorOut = path.join(dir, 'placeholder.mp4');
  const colorInfo = await renderShot({
    source: { kind: 'color', duration: 2 },
    format: { width: 360, height: 640, fps: 24, crf: 30, preset: 'veryfast' },
    output: colorOut,
    step: 'shot:placeholder'
  });
  assert.ok(colorInfo.duration >= 1.8);
  const colorProbed = await probe(colorOut);
  assert.equal(colorProbed.video.width, 360);
  assert.equal(colorProbed.video.height, 640);
});

test('服务层分镜检查不再吞掉 B21 同机位接戏提示，并提示单镜接连场的 B29 脱节', async t => {
  const { dir, agent, web } = await boot(t);
  const { projectId } = (await web('/projects/create', { path: path.join(dir, '接戏防漏剧'), title: '接戏防漏剧' })).data;
  const P = `/projects/${projectId}`;
  const approve = async id => {
    const res = await web(`${P}/revisions/${id}/approve`, { operationId: 'ok-' + id });
    assert.equal(res.status, 200, JSON.stringify(res.data));
  };

  const assets = writingGuide('assets').example;
  const charName = assets.find(a => a.type === 'character').name;
  const sceneName = assets.find(a => a.type === 'scene').name;
  const rAssets = await agent('save_content', { kind: 'assets',  projectId, value: assets, expectedBase: null, operationId: 'a1' });
  await approve(rAssets.id);
  const scriptText = `【场景1】${sceneName} · 夜 · 内\n△ ${charName}站在门厅中央。\n${charName}：你来了。`;
  const rEp = await agent('save_content', { kind: 'episode',  projectId, episode: 1, text: scriptText, expectedBase: null, operationId: 'e1' });
  await approve(rEp.id);

  const baseShot = writingGuide('storyboard').example.shots[0];
  const badBoard = await agent('save_content', { kind: 'storyboard', 
    projectId,
    episode: 1,
    value: {
      shots: [
        {
          ...baseShot,
          seq: 1,
          scene: sceneName,
          characters: [charName],
          speaker: charName,
          line: '你来了。',
          duration: 4,
          framing: '中景',
          camera: '固定',
          first_frame_source: 'independent',
          video_prompt: `${charName}站在门厅中央开口说“你来了。”`
        },
        {
          ...baseShot,
          seq: 2,
          scene: sceneName,
          characters: [charName],
          speaker: '',
          line: '',
          duration: 4,
          framing: '中景',
          camera: '固定',
          first_frame_source: 'independent',
          video_prompt: `${submissionMark}\n【场景：${sceneName}·夜灯·微风】一场戏 2 个镜头，按顺序切换，人物、光线和地点全程一致。\n【接入】${charName}@图片1 站在门厅中央。\n镜头1【中景】0–2秒：${charName}@图片1 低头看门。\n镜头2【近景】2–4秒：${charName}@图片1 抬头。\n【落幅】${charName}@图片1 抬头停住。\n没有台词。`
        }
      ]
    },
    expectedBase: null,
    operationId: 'sb-leak-1'
  });
  assert.ok(badBoard.id, JSON.stringify(badBoard.error));
  assert.ok(badBoard.checks.warnings.some(e => e.code === 'B29' && e.seq === 2 && e.creativeAdvice), JSON.stringify(badBoard.checks.errors));
  assert.ok(badBoard.checks.warnings.some(w => w.code === 'B21' && /同场同机位/.test(w.message) && w.seq === 2), JSON.stringify(badBoard.checks.warnings));
});
