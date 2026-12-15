import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  classifyAnimaticMove,
  buildAnimaticMotionFilter,
  buildSlateCardHtml,
  renderSlateCardImage,
  synthesizeScratchVoice
} from '../packages/media/animatic.js';
import { formatFor } from '../packages/media/compose.js';
import { locate, probe, run } from '../packages/media/tools.js';
import { KICKOFF_PRESETS, DEFAULT_POLICIES, validatePolicyPatch } from '../packages/project/policies.js';
import { openProject } from '../packages/project/index.js';
import { startService } from '../apps/service/server.js';

const hasFfmpeg = () => {
  const t = locate();
  return Boolean(t.ffmpeg && t.ffprobe);
};

async function makePng(file, color = '0x3b82f6', size = '360x640') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:size=${size}`, '-frames:v', '1', file]);
  return file;
}

test('classifyAnimaticMove and buildAnimaticMotionFilter map camera verbs accurately', () => {
  assert.equal(classifyAnimaticMove('缓慢前推', '近景'), 'zoom_in');
  assert.equal(classifyAnimaticMove('慢速拉远', '全景'), 'zoom_out');
  assert.equal(classifyAnimaticMove('向左横摇', '中景'), 'pan_left');
  assert.equal(classifyAnimaticMove('短促右摇跟拍', '中景'), 'pan_right');
  assert.equal(classifyAnimaticMove('低机位上摇', '中景'), 'tilt_up');
  assert.equal(classifyAnimaticMove('俯拍下摇', '全景'), 'tilt_down');
  assert.equal(classifyAnimaticMove('固定三脚架', '特写'), 'static');

  const pan = buildAnimaticMotionFilter({ camera: '右摇跟拍', frames: 72, width: 840, height: 360, fps: 24 });
  assert.equal(pan.move, 'pan_right');
  assert.match(pan.filter, /^zoompan=z='1\.08':x='\(iw-iw\/zoom\)\*min\(0\.92,0\.08\+0\.84\*on\/72\)'/);
  assert.match(pan.filter, /s=840x360:fps=24$/);

  const out = buildAnimaticMotionFilter({ camera: '缓慢拉远', frames: 48, width: 360, height: 640, fps: 24 });
  assert.equal(out.move, 'zoom_out');
  assert.match(out.filter, /max\(1\.0,1\.08-0\.08\*on\/48\)/);
});

test('policies expose animaticGate and animaticScratchVoice with cinema_quality defaulting to before_video', () => {
  assert.equal(DEFAULT_POLICIES.planDefaults.animaticGate, 'off');
  assert.equal(DEFAULT_POLICIES.planDefaults.animaticScratchVoice, true);
  assert.equal(KICKOFF_PRESETS.cinema_quality.policies.planDefaults.animaticGate, 'before_video');
  assert.equal(KICKOFF_PRESETS.cinema_quality.policies.planDefaults.animaticMotion, true);
  assert.equal(KICKOFF_PRESETS.cinema_quality.policies.planDefaults.animaticScratchVoice, true);

  const ok = validatePolicyPatch('planDefaults', { animaticGate: 'before_video', animaticScratchVoice: false }, DEFAULT_POLICIES.planDefaults, m => { throw new Error(m); });
  assert.equal(ok.animaticGate, 'before_video');
  assert.equal(ok.animaticScratchVoice, false);

  assert.throws(() => validatePolicyPatch('planDefaults', { animaticGate: 'invalid_mode' }, DEFAULT_POLICIES.planDefaults, m => { throw new Error(m); }));
});

test('buildSlateCardHtml and renderSlateCardImage produce cached PNG cards with builtin and auto engines', async t => {
  if (!hasFfmpeg()) return t.skip('FFmpeg unavailable');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-animatic-slate-'));
  try {
    const shot = {
      seq: 3,
      duration: 3.5,
      framing: '全景',
      camera: '短促右摇跟拍',
      scene: '悬崖边',
      characters: ['阿烈', '酋长'],
      action: '一家三口走上崖沿，前方是百丈深谷。',
      speaker: '酋长',
      line: "Where's the game?",
      emotion: '起疑→冷声质问'
    };
    const format = formatFor('preview', 'cinema_21_9');
    const html = buildSlateCardHtml(shot, format);
    assert.match(html, /#03 · 全景/);
    assert.match(html, /PAN RIGHT/);
    assert.match(html, /悬崖边/);
    assert.match(html, /Where&#39;s the game\?|Where's the game\?/);

    const cacheDir = path.join(tmp, 'slate-cache');
    const built = await renderSlateCardImage({ shot, format, cacheDir, engine: 'builtin' });
    assert.equal(built.engine, 'builtin');
    assert.ok(fs.existsSync(built.file) && fs.statSync(built.file).size > 200);

    const auto1 = await renderSlateCardImage({ shot, format, cacheDir, engine: 'auto' });
    assert.ok(fs.existsSync(auto1.file) && fs.statSync(auto1.file).size > 200);
    const auto2 = await renderSlateCardImage({ shot, format, cacheDir, engine: 'auto' });
    assert.equal(auto2.reused, true);
    assert.equal(auto2.file, auto1.file);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('compose_episode(mode=preview, animatic=true) renders mixed first_frame + slate card + scratch VO and delivery gate enforces before_video', async t => {
  if (!hasFfmpeg()) return t.skip('FFmpeg unavailable');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-animatic-e2e-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const svc = await startService({ home: path.join(root, 'home'), port: 0, pollMs: 50, presenceMs: 400 });
  t.after(() => svc.close().catch(() => {}));
  const user = { kind: 'host', actor: 'user:test', canApprove: true };
  let rpc = 0;
  const token = svc.workspace.addHost('cindy');
  const mcp = async (tool, args) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name: tool, arguments: args } })
    });
    const body = await res.json();
    if (body.error) throw new Error(body.error.message);
    if (body.result.isError) throw new Error(JSON.stringify(body.result.structuredContent));
    return body.result.structuredContent;
  };

  const created = await mcp('manage_project', { action: 'create', title: '动态故事板测试剧', path: path.join(root, 'proj') });
  const pid = created.projectId;
  const project = openProject(path.join(root, 'proj'));
  t.after(() => project.close?.());

  // Enable before_video Animatic gate + cinema_21_9
  project.setPolicy('planDefaults', {
    aspectRatio: 'cinema_21_9',
    animaticGate: 'before_video',
    animaticMotion: true,
    animaticScratchVoice: true
  }, user.actor);

  // Save & approve minimal storyboard with 2 shots (Shot 1 gets first_frame, Shot 2 uses slate card)
  const sb = await mcp('save_content', {
    projectId: pid,
    kind: 'storyboard',
    episode: 1,
    expectedBase: null,
    operationId: 'sb-animatic-1',
    value: {
      shots: [
        {
          id: 's1',
          seq: 1,
          duration: 2.5,
          scene: '悬崖边',
          characters: ['阿烈'],
          framing: '中景',
          camera: '右摇跟拍',
          action: '阿烈在崖沿快步转身望向山路口。',
          speaker: '阿烈',
          line: '小心身后！',
          image_prompt: '横屏 21:9 中景，阿烈立于悬崖边。',
          video_prompt: '中景右摇跟拍，阿烈转身警觉喊出小心身后。'
        },
        {
          id: 's2',
          seq: 2,
          duration: 2.5,
          scene: '悬崖边',
          characters: ['Jack'],
          framing: '近景',
          camera: '缓慢前推',
          action: 'Jack 冷笑举起石刀逼近一步。',
          speaker: 'Jack',
          line: 'Stay right there!',
          image_prompt: '横屏 21:9 近景，Jack 举起石刀。',
          video_prompt: '近景缓慢前推，Jack 冷笑逼近。'
        }
      ]
    }
  });
  await mcp('approve_version', {
    projectId: pid,
    type: 'content',
    versionId: sb.id,
    verdict: 'approve',
    expectedCurrent: null,
    userConfirmation: '采纳分镜',
    operationId: 'appr-sb-1'
  });

  // Attach & accept a first_frame ONLY for Shot 1 (Shot 2 intentionally has no first_frame -> tests Slate Card)
  const sbObj = JSON.parse(project.read(sb.id).bytes.toString('utf8'));
  const shot1Id = sbObj.shots[0].id;
  const ffPath = await makePng(path.join(root, 's1-ff.png'), '0x1e3a8a', '840x360');
  const ffMedia = project.media.addMedia(`shot/E001/${shot1Id}/first_frame`, fs.readFileSync(ffPath), {
    kind: 'image', ext: 'png', mime: 'image/png', source: 'user', actor: user.actor
  });
  project.media.decide(ffMedia.id, 'accepted', { actor: user.actor, note: '采纳第1镜首帧' });

  // Propose a delivery plan and check confirm_plan card includes 0-cost Animatic option
  const proposed = await mcp('production_plan', {
    projectId: pid,
    action: 'propose',
    template: 'delivery',
    episode: 1,
    operationId: 'prop-plan-1'
  });
  const planId = proposed.plan.id;

  const card = await mcp('complete_task', { projectId: pid, action: 'confirm_plan', planId });
  assert.ok(card.choiceCard?.options?.some(o => o.label.includes('Animatic')), 'confirm_plan card should include 1-click Animatic option');

  // Start delivery plan -> before_video gate MUST hold paid video and request action="animatic" first
  await mcp('production_plan', {
    projectId: pid,
    action: 'confirm',
    controlAction: 'start',
    planId,
    runner: 'chat',
    userConfirmation: '确认启动',
    operationId: 'start-plan-1'
  });
  const st1 = await mcp('production_plan', { projectId: pid, action: 'status', planId });
  assert.equal(st1.next?.action, 'animatic', 'plan should schedule 0-cost animatic before paid video');

  // Run compose_episode via MCP (mode="preview", animatic=true, planId)
  const composed = await mcp('compose_episode', {
    projectId: pid,
    episode: 1,
    planId,
    mode: 'preview',
    animatic: true,
    wait: 120
  });
  assert.equal(composed.render?.state, 'done');
  assert.ok(composed.media?.id);
  assert.equal(composed.media.inputs?.animatic?.motion, true);
  assert.equal(composed.media.inputs?.animatic?.slateShots, 1);
  assert.equal(composed.media.inputs?.animatic?.cameraMoves?.[1], 'pan_right');
  assert.equal(composed.media.inputs?.animatic?.cameraMoves?.[2], 'zoom_in');

  // Check output MP4 via ffprobe
  const outPath = project.media.mediaPath(composed.media.id);
  const probed = await probe(outPath);
  assert.ok(probed.video && probed.video.width === 840 && probed.video.height === 360);
  assert.ok(probed.audio);
  assert.ok((probed.duration ?? 0) >= 4.5);

  // If local TTS exists (macOS say / edge-tts), verify scratch voice was actually synthesized!
  const tools = locate();
  if (tools.say || tools.edgeTts) {
    assert.equal(composed.media.inputs?.animatic?.scratchVoiceShots, 2);
    const svCheck = await synthesizeScratchVoice({ text: '测试临时配音', cacheDir: path.join(root, 'sv-cache') });
    assert.equal(svCheck.ok, true);
  }

  // Plan status should now pause on animatic_review until user approves the preview
  const st2 = await mcp('production_plan', { projectId: pid, action: 'status', planId });
  assert.equal(st2.status?.reason, 'animatic_review');
  assert.equal(st2.status?.mediaId, composed.media.id);
  assert.equal(st2.guidance?.tool, 'complete_task');

  // Approve the Animatic preview -> plan unlocks paid video generation on Shot 1!
  project.media.decide(composed.media.id, 'accepted', { actor: user.actor, note: '确认动态故事板节奏' });
  const st3 = await mcp('production_plan', { projectId: pid, action: 'status', planId });
  assert.notEqual(st3.next?.action, 'animatic');
  assert.notEqual(st3.status?.reason, 'animatic_review');
});
