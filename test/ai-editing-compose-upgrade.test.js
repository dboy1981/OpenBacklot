import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  formatFor,
  usableSegments,
  buildJlCutPlan,
  renderShot,
  composeEpisodeMaster,
  ROOM_TONE_PRESETS
} from '../packages/media/compose.js';
import {
  computeAutoTrim,
  measureShotColorProfile,
  computeColorMatch,
  spliceTakesLocal
} from '../packages/media/post-repair.js';
import {
  alignDialogueToAudio,
  buildDynamicAss,
  splitDialogueClauses,
  mapTextToSpeechRanges
} from '../packages/media/asr-align.js';
import {
  validateCutPlan,
  generateAutoCutPlan,
  matchSfxFromLibrary,
  recommendRoomTonePreset
} from '../packages/production/cut-plan.js';
import { readZip } from '../packages/media/zip.js';
import { run, probe } from '../packages/media/tools.js';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';

async function makeClip(file, { duration = 2.0, color = '0x336699', freq = 440, width = 360, height = 640 } = {}) {
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${width}x${height}:r=24:d=${duration}`,
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=44100:duration=${duration}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k', '-shortest', file
  ]);
}

async function makeToneWithSilence(file, { leadSilence = 0.7, toneDur = 1.0, tailSilence = 0.7, freq = 520 } = {}) {
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `anullsrc=r=44100:cl=stereo:d=${leadSilence}`,
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=44100:duration=${toneDur}`,
    '-f', 'lavfi', '-i', `anullsrc=r=44100:cl=stereo:d=${tailSilence}`,
    '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]',
    '-map', '[a]', '-c:a', 'pcm_s16le', file
  ]);
}

test('P0：多段 usableSegments 真剔除坏段、倍速、单次编码调色与视音频解耦主合成（J/L-Cut + xfade + Room Tone + SFX + BGM 包络 + loudnorm）', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-ai-edit-p0-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const clipA = path.join(dir, 'a.mp4');
  const clipB = path.join(dir, 'b.mp4');
  const bgmWav = path.join(dir, 'bgm.wav');
  const sfxWav = path.join(dir, 'sfx.wav');
  await Promise.all([
    makeClip(clipA, { duration: 3.0, color: '0x224466', freq: 330 }),
    makeClip(clipB, { duration: 2.4, color: '0x664422', freq: 520 }),
    run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=44100:duration=6', '-c:a', 'pcm_s16le', bgmWav]),
    run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=44100:duration=0.4', '-c:a', 'pcm_s16le', sfxWav])
  ]);

  // 1) Multi-segment usableSegments true excision + speed + single-pass grade
  const segs = usableSegments([{ start: 0, end: 0.9 }, { start: 1.8, end: 2.7 }]);
  assert.equal(segs.length, 2);
  const segAOut = path.join(dir, 'segA.mp4');
  const segBOut = path.join(dir, 'segB.mp4');
  const format = formatFor('preview', 'portrait');

  const infoA = await renderShot({
    source: { kind: 'video', file: clipA },
    keepSegments: segs,
    speed: 1.0,
    colorGradePreset: 'natural_film',
    grainStrength: 3,
    vignette: true,
    format,
    output: segAOut,
    step: 'shot:1'
  });
  assert.equal(infoA.multiSegmentCount, 2);
  assert.equal(infoA.colorGraded, true);
  assert.ok(infoA.duration > 1.6 && infoA.duration < 2.0, `期望剔除中段后约 1.8s，实际 ${infoA.duration}`);

  const infoB = await renderShot({
    source: { kind: 'video', file: clipB },
    speed: 1.2,
    colorGradePreset: 'natural_film',
    grainStrength: 3,
    vignette: true,
    format,
    output: segBOut,
    step: 'shot:2'
  });
  assert.equal(infoB.speed, 1.2);
  assert.ok(infoB.duration > 1.8 && infoB.duration < 2.2, `期望 1.2x 加速后约 2.0s，实际 ${infoB.duration}`);

  // 2) Master multi-track composition: J-Cut + xfade transition + Room Tone + SFX + BGM envelope + loudnorm
  const masterOut = path.join(dir, 'master.mp4');
  const stats = await composeEpisodeMaster({
    segments: [segAOut, segBOut],
    durations: [infoA.duration, infoB.duration],
    shots: [
      { seq: 1, line: '第一镜', silent: false },
      { seq: 2, line: '第二镜提前进声', audioLead: 0.4, transitionIn: { type: 'fadeblack', duration: 0.35 }, silent: false }
    ],
    format,
    output: masterOut,
    audioCrossfadeMs: 20,
    roomTone: { preset: 'indoor_quiet', volume: ROOM_TONE_PRESETS.indoor_quiet.defaultVolume },
    sfxTracks: [{ file: sfxWav, at: 0.8, volume: 0.7, duration: 0.4 }],
    bgm: bgmWav,
    bgmVolume: 0.16,
    bgmEnvelopes: [{ start: 1.5, end: 3.0, volume: 0.28 }],
    loudnorm: true,
    colorGradePreset: 'natural_film',
    alreadyGraded: true,
    step: 'concat'
  });

  assert.equal(stats.jlCutApplied, true);
  assert.equal(stats.jlCutCount, 1);
  assert.equal(stats.transitionsApplied, 1);
  assert.equal(stats.roomToneApplied, 'indoor_quiet');
  assert.equal(stats.sfxApplied, 1);
  assert.equal(stats.bgmApplied, true);
  assert.equal(stats.loudnormApplied, true);
  assert.equal(stats.singlePassVideo, true);

  const probed = await probe(masterOut);
  assert.ok(probed.video && probed.audio, '合成片须包含完整视音频轨');
  // Total duration should reflect the 0.35s xfade overlap
  const expectedDur = infoA.duration + infoB.duration - 0.35;
  assert.ok(Math.abs(probed.duration - expectedDur) < 0.35, `实际时长 ${probed.duration} 应接近 ${expectedDur}`);
});

test('P0/P1：computeAutoTrim 精准裁黑帧/冻帧/气口且永不截断语音；spliceTakesLocal 支持 2 段与 3 段拼镜', async t => {
  // 1) computeAutoTrim unit checks
  const report = {
    duration: 4.5,
    video: { duration: 4.5, blackIntervals: [[0, 0.35]], freezeIntervals: [[3.8, 4.5]] },
    audio: { silences: [[0, 0.9], [3.4, 4.5]] }
  };
  const trimmed = computeAutoTrim(report, {
    hasLine: true,
    speechRanges: [{ start: 0.95, end: 3.35 }]
  });
  assert.equal(trimmed.trimmed, true);
  assert.ok(trimmed.start >= 0.7 && trimmed.start <= 0.88, `片头应收紧至语音前气口，实际 ${trimmed.start}`);
  assert.ok(trimmed.end >= 3.45 && trimmed.end <= 3.7, `片尾应收紧至语音后气口，实际 ${trimmed.end}`);
  assert.ok(trimmed.reasons.length >= 2);

  // 2) spliceTakesLocal real FFmpeg 2-piece and 3-piece splice
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-splice-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const take1 = path.join(dir, 'take1.mp4');
  const take2 = path.join(dir, 'take2.mp4');
  await Promise.all([
    makeClip(take1, { duration: 3.0, color: '0x225588', freq: 300 }),
    makeClip(take2, { duration: 3.0, color: '0x885522', freq: 600 })
  ]);

  const spliced2 = path.join(dir, 'spliced2.mp4');
  const res2 = await spliceTakesLocal({
    openingFile: take1,
    endingFile: take2,
    cutSeconds: 1.2,
    endingStart: 1.5,
    audioMode: 'follow_video',
    output: spliced2
  });
  assert.equal(res2.segments.length, 2);
  assert.ok(Math.abs(res2.duration - 2.7) < 0.25, `两段拼镜约 2.7s，实际 ${res2.duration}`);

  const spliced3 = path.join(dir, 'spliced3.mp4');
  const res3 = await spliceTakesLocal({
    openingFile: take1,
    endingFile: take2,
    cutSeconds: 0.9,
    returnSeconds: 1.9,
    audioMode: 'opening',
    output: spliced3
  });
  assert.equal(res3.segments.length, 3);
  assert.equal(res3.audioMode, 'opening');
  assert.ok(Math.abs(res3.duration - 3.0) < 0.25, `三段插回拼镜约 3.0s，实际 ${res3.duration}`);
});

test('P2：本地 ASR/VAD 语音对齐将字幕紧贴真实发声区间，并生成词级动态 ASS 字幕与跨镜色彩拉齐', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-asr-cm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 1) FFmpeg VAD speech alignment on real WAV with 0.7s lead silence + 1.0s tone + 0.7s tail silence
  const wav = path.join(dir, 'speech.wav');
  await makeToneWithSilence(wav, { leadSilence: 0.7, toneDur: 1.0, tailSilence: 0.7 });
  const aligned = await alignDialogueToAudio({
    file: wav,
    line: '别回头，车门马上关了！'
  });
  assert.equal(aligned.engine, 'ffmpeg-vad');
  assert.ok(aligned.speechRanges.length >= 1, '应检测到有效发声区间');
  assert.ok(aligned.cues.length >= 1, '应生成对齐字幕 cues');
  assert.ok(aligned.cues[0].start >= 0.5 && aligned.cues[0].start <= 0.95, `字幕起点应贴近 0.7s，实际 ${aligned.cues[0].start}`);
  assert.ok(aligned.cues.at(-1).end >= 1.4 && aligned.cues.at(-1).end <= 1.95, `字幕终点应贴近 1.7s，实际 ${aligned.cues.at(-1).end}`);

  // 2) Custom word-level ASR hook + dynamic karaoke ASS
  const customAligned = await alignDialogueToAudio({
    file: wav,
    line: '这张车票是明天的',
    asrRunner: async () => ({
      engine: 'mock-whisper',
      speechRanges: [{ start: 0.65, end: 1.75 }],
      words: [
        { word: '这张', start: 0.65, end: 0.95 },
        { word: '车票', start: 0.95, end: 1.25 },
        { word: '是明天的', start: 1.25, end: 1.75 }
      ]
    })
  });
  assert.equal(customAligned.engine, 'mock-whisper');
  assert.equal(customAligned.words.length, 3);
  const ass = buildDynamicAss(customAligned.cues, { width: 720, height: 1280 });
  assert.match(ass, /\[V4\+ Styles\]/);
  assert.match(ass, /\\kf\d+/);
  assert.match(ass, /这张/);

  // 3) Shot-to-shot color match on dark vs bright clips
  const brightClip = path.join(dir, 'bright.mp4');
  const darkClip = path.join(dir, 'dark.mp4');
  await Promise.all([
    makeClip(brightClip, { duration: 1.2, color: '0xc8b8a0' }),
    makeClip(darkClip, { duration: 1.2, color: '0x384868' })
  ]);
  const [pA, pB] = await Promise.all([
    measureShotColorProfile(brightClip),
    measureShotColorProfile(darkClip)
  ]);
  const match = computeColorMatch(pA, pB);
  assert.equal(match.needed, true);
  assert.ok(match.brightness > 0.02, `暗镜应得到正向亮度补偿，实际 ${match.brightness}`);
  assert.ok(match.rm !== 0 || match.bm !== 0, '色温偏移应得到 colorbalance 补偿');
});

test('P1/P2 端到端闭环：plan_cut 生成 AI 粗剪方案 → spliceTakes 跨版本拼镜 → composeEpisode 合成 → FCPXML/OTIO/剪映同步导出', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-home-e2e-'));
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-proj-e2e-'));
  const server = await startService({ home, port: 0, pollMs: 50 });
  t.after(async () => {
    await server.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(workRoot, { recursive: true, force: true });
  });

  const cookie = (await fetch(server.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body = null) => {
    const r = await fetch(server.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: server.url, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, data };
  };
  let rpc = 0;
  const token = server.workspace.addHost('test-editor');
  const mcp = async (name, args = {}) => {
    const r = await fetch(server.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } })
    });
    const b = await r.json();
    if (b.error) throw new Error(b.error.message);
    if (b.result.isError) throw new Error(b.result.structuredContent?.error?.message || JSON.stringify(b.result));
    return b.result.structuredContent;
  };

  // Upload a door SFX to global library so plan_cut can auto-match it!
  const sfxFile = path.join(home, 'door_click.wav');
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=740:sample_rate=44100:duration=0.45', '-c:a', 'pcm_s16le', sfxFile]);
  const sfxRes = await web('/library/items', {
    name: '车门关闭声.wav',
    category: 'sfx',
    tags: ['车门', '关门', '金属'],
    ext: 'wav',
    base64: fs.readFileSync(sfxFile).toString('base64')
  });
  assert.equal(sfxRes.status, 200, JSON.stringify(sfxRes.data));
  assert.ok(sfxRes.data.item?.id || sfxRes.data.id);

  // Create project + valid storyboard with 2 scenes + sfx_cues
  const created = await mcp('manage_project', { action: 'create',  title: 'AI剪辑闭环测试', path: path.join(workRoot, 'demo') });
  const pid = created.projectId;
  const approve = async id => assert.equal((await web(`/projects/${pid}/revisions/${id}/approve`, { operationId: 'ok-' + id })).status, 200);
  const rOut = await mcp('save_content', { projectId: pid, kind: 'outline', value: writingGuide('outline').example, expectedBase: null, operationId: 'out-1' });
  await approve(rOut.id);
  const rAst = await mcp('save_content', { projectId: pid, kind: 'assets', value: writingGuide('assets').example, expectedBase: null, operationId: 'ast-1' });
  await approve(rAst.id);
  const rEp = await mcp('save_content', { projectId: pid, kind: 'episode', episode: 1, text: writingGuide('episode').example.script, expectedBase: null, operationId: 'ep-1' });
  await approve(rEp.id);

  const baseShot = writingGuide('storyboard').example.shots[0];
  const rSb = await mcp('save_content', {
    projectId: pid,
    kind: 'storyboard',
    episode: 1,
    expectedBase: null,
    operationId: 'sb-1',
    value: {
      shots: [
        { ...baseShot, id: 's01', seq: 1, scene: baseShot.scene || '雨夜站台', duration: 2.5, line: '', speaker: '', sfx_cues: '雨声、车门关闭声' },
        { ...baseShot, id: 's02', seq: 2, scene: baseShot.scene || '雨夜站台', duration: 2.5, line: '这趟车不去终点站。', speaker: baseShot.characters?.[0] || '林雾', audio_lead: 0.35 },
        { ...baseShot, id: 's03', seq: 3, scene: '车厢内部', duration: 2.0, line: '', speaker: '' }
      ]
    }
  });
  await approve(rSb.id);

  // Attach real video clips for all 3 shots (including 2 takes on s01 for spliceTakes test)
  const v1a = path.join(home, 's01a.mp4');
  const v1b = path.join(home, 's01b.mp4');
  const v2 = path.join(home, 's02.mp4');
  const v3 = path.join(home, 's03.mp4');
  await Promise.all([
    makeClip(v1a, { duration: 2.6, color: '0x203050', freq: 260 }),
    makeClip(v1b, { duration: 2.6, color: '0x254060', freq: 310 }),
    makeClip(v2, { duration: 2.6, color: '0x405070', freq: 440 }),
    makeClip(v3, { duration: 2.2, color: '0x705030', freq: 390 })
  ]);

  const m1a = await mcp('attach_media', { projectId: pid, episode: 1, shot: 1, use: 'video', path: v1a, operationId: 'op-1a' });
  const m1b = await mcp('attach_media', { projectId: pid, episode: 1, shot: 1, use: 'video', path: v1b, operationId: 'op-1b' });
  const m2 = await mcp('attach_media', { projectId: pid, episode: 1, shot: 2, use: 'video', path: v2, operationId: 'op-2' });
  const m3 = await mcp('attach_media', { projectId: pid, episode: 1, shot: 3, use: 'video', path: v3, operationId: 'op-3' });
  await web(`/projects/${pid}/media/${m1a.media.id}/decide`, { verdict: 'approve', operationId: 'dec-1a' });
  await web(`/projects/${pid}/media/${m2.media.id}/decide`, { verdict: 'approve', operationId: 'dec-2' });
  await web(`/projects/${pid}/media/${m3.media.id}/decide`, { verdict: 'approve', operationId: 'dec-3' });

  // 1) Test spliceTakes via HTTP repair-local (also auto-approved for user)
  const splicedRes = await web(`/projects/${pid}/media/${m1a.media.id}/repair-local`, {
    localRepair: {
      spliceTakes: {
        endingMediaId: m1b.media.id,
        cutSeconds: 1.1,
        endingStart: 1.3,
        audioMode: 'follow_video'
      }
    },
    operationId: 'op-splice-1'
  });
  assert.equal(splicedRes.status, 200, JSON.stringify(splicedRes.data));
  assert.ok(splicedRes.data.media.id);
  assert.equal(splicedRes.data.applied[0].op, 'splice_takes');

  // 2) Run AI rough-cut planner via MCP compose_episode(action='plan_cut') AND verify HTTP GET
  const plannedCut = await mcp('compose_episode', {
    projectId: pid,
    episode: 1,
    action: 'plan_cut',
    autoTrim: true,
    colorMatch: true,
    alignSubtitles: true,
    save: true
  });
  assert.equal(plannedCut.saved, true);
  assert.equal(plannedCut.cutPlan.shots.length, 3);
  assert.equal(plannedCut.cutPlan.summary.jlCutCount, 1);
  assert.equal(plannedCut.cutPlan.summary.transitionCount, 1);
  assert.equal(plannedCut.cutPlan.summary.matchedSfxCount, 1);
  assert.equal(plannedCut.cutPlan.roomTone.preset, 'rain_soft');
  assert.equal(plannedCut.cutPlan.shots[2].transitionIn.type, 'fadeblack');

  const httpGet = await web(`/projects/${pid}/delivery/1/cut-plan`);
  assert.equal(httpGet.status, 200);
  assert.equal(httpGet.data.cutPlan.shots.length, 3);

  // 3) Compose final episode automatically consuming saved Cut Plan!
  const composed = await mcp('compose_episode', {
    projectId: pid,
    episode: 1,
    mode: 'final',
    wait: 60
  });
  assert.equal(composed.render.state, 'done', composed.render.error?.message);
  assert.equal(composed.media.inputs.jlCutCount, 1);
  assert.equal(composed.media.inputs.transitionsApplied, 1);
  assert.equal(composed.media.inputs.roomTone, 'rain_soft');
  assert.equal(composed.media.inputs.sfxApplied, 1);
  assert.ok(composed.media.inputs.cutPlanDigest);

  // 4) Export FCPXML, OTIO, and Jianying Draft via HTTP and verify Cut Plan sync!
  const fcpxml = await web(`/projects/${pid}/delivery/1/nle?format=fcpxml&mode=final`);
  assert.equal(fcpxml.status, 200);
  const xmlText = fcpxml.data.toString('utf8');
  assert.match(xmlText, /<transition name="fadeblack"/);
  assert.match(xmlText, /role="effects"/);

  const otio = await web(`/projects/${pid}/delivery/1/nle?format=otio&mode=final`);
  assert.equal(otio.status, 200);
  const otioObj = Buffer.isBuffer(otio.data) ? JSON.parse(otio.data.toString('utf8')) : otio.data;
  assert.ok(otioObj.tracks.children.some(tr => tr.name === 'A2-SFX'));
  assert.ok(otioObj.tracks.children[0].children.some(c => c.OTIO_SCHEMA === 'Transition.1'));
  assert.ok(otioObj.metadata.openbacklot.cutPlan);

  const jy = await web(`/projects/${pid}/delivery/1/nle?format=jianying&mode=final`);
  assert.equal(jy.status, 200);
  const entries = readZip(jy.data);
  assert.ok(entries.some(e => e.name === 'cut_plan.json'));
  const draft = JSON.parse(entries.find(e => e.name === 'draft_content.json').data.toString('utf8'));
  assert.ok(draft.materials.transitions?.length === 1);

  // 5) Verify LAN /favicon.ico returns 200 and no raw browser crypto.randomUUID() calls remain
  const fav = await fetch(server.url + '/favicon.ico');
  assert.equal(fav.status, 200);
  const appJs = fs.readFileSync(path.resolve('apps/workbench/app.js'), 'utf8');
  const wizJs = fs.readFileSync(path.resolve('apps/workbench/import-wizard.js'), 'utf8');
  assert.equal(appJs.includes('crypto.randomUUID'), false);
  assert.equal(wizJs.includes('crypto.randomUUID'), false);
});

test('纯函数边界：splitDialogueClauses、mapTextToSpeechRanges、recommendRoomTonePreset、validateCutPlan', () => {
  const clauses = splitDialogueClauses('别动！这趟车，根本不是开往市中心的。');
  assert.ok(clauses.length >= 2);
  const mapped = mapTextToSpeechRanges('别动！停下来。', [{ start: 0.5, end: 1.5 }], 2.0);
  assert.ok(mapped.cues[0].start >= 0.5);
  assert.ok(mapped.cues.at(-1).end <= 1.51);
  assert.equal(recommendRoomTonePreset({ shots: [{ scene: '深夜街道', sound: '风声' }] }), 'night_wind');
  assert.throws(() => validateCutPlan({ shots: [{ seq: 1, in: 2.0, out: 1.5 }] }), /out.*大于 in/);
  const matches = matchSfxFromLibrary('急促敲门声、玻璃破碎', [
    { id: 'sfx-1', kind: 'audio', category: 'sfx', name: '木门敲门声.wav', tags: ['敲门'] }
  ]);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].sfx, 'sfx-1');
});
