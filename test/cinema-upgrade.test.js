import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KICKOFF_PRESETS, COLOR_GRADE_PRESETS, DEFAULT_POLICIES, validatePolicyPatch } from '../packages/project/policies.js';
import { validate } from '../packages/production/schemas.js';
import { inspectStage } from '../packages/production/stage-kits.js';
import { submissionExpression } from '../packages/production/shot-prompt-template.js';
import { compileVideoPrompt } from '../packages/production/model-prompt.js';
import { cinemaOpticsWhitelist, microActingLexicon } from '../packages/production/realism.js';
import { AESTHETIC_DIMENSIONS, evaluateAestheticScorecard } from '../packages/production/review-kit.js';
import { actingFailTrigger } from '../apps/service/take-failures.js';
import { COLOR_GRADES, buildColorGradeChain, buildJlCutPlan, postProcessEpisode, renderShot, FORMATS } from '../packages/media/compose.js';
import { locate, run as runTool } from '../packages/media/tools.js';

test('cinema_quality 预设开启首帧即实拍、取消强制连场、启用统一电影调色与响度', () => {
  const preset = KICKOFF_PRESETS.cinema_quality;
  assert.ok(preset);
  assert.equal(preset.shotOptions.firstFrame, true);
  assert.equal(preset.policies.firstFramePolicy.mode, 'on');
  assert.equal(preset.policies.firstFramePolicy.tailFrameMode, 'complex_shots');
  assert.equal(preset.policies.planDefaults.batchPolicy, 'force_single');
  assert.equal(preset.policies.planDefaults.aspectFit, 'crop');
  assert.equal(preset.policies.planDefaults.loudnorm, true);
  assert.equal(preset.policies.planDefaults.colorGradePreset, 'natural_film');
  assert.equal(preset.policies.planDefaults.grainStrength, 4);
  assert.equal(preset.policies.planDefaults.vignette, true);
  assert.equal(preset.policies.retryPolicy.fallbackToBestOnExhaust, false);
  const validated = validatePolicyPatch('planDefaults', { colorGradePreset: 'amber_teal', grainStrength: 6, vignette: true, animaticMotion: true }, DEFAULT_POLICIES.planDefaults, msg => { throw new Error(msg); });
  assert.equal(validated.colorGradePreset, 'amber_teal');
  assert.equal(validated.grainStrength, 6);
  assert.equal(validated.vignette, true);
  assert.equal(validated.animaticMotion, true);
  assert.ok(COLOR_GRADE_PRESETS.includes('cold_noir'));
});

test('Schema 支持导演后期调色字段与分镜影视微表情/光学/声演/J-L Cut 可选字段', () => {
  const dirRes = validate('director', {
    format: { mode: 'vertical_short_drama', aspect_ratio: '9:16' },
    cinematography: { framing_philosophy: '三分线偏置', lens_strategy: '近景85mm浅景深', camera_discipline: '手持呼吸感' },
    lighting_and_color: {
      lighting_style: '左侧冷窗光配右下暖台灯',
      color_palette: '冷青暗部配琥珀高光',
      color_grade_preset: 'amber_teal',
      grain_strength: 5,
      vignette: true,
    },
  });
  assert.equal(dirRes.ok, true, JSON.stringify(dirRes.errors));
  assert.equal(dirRes.value.lighting_and_color.color_grade_preset, 'amber_teal');

  const sbRes = validate('storyboard', {
    shots: [{
      seq: 1, duration: 3, scene: '客厅', characters: ['林夏'], framing: '近景', camera: '手持微晃缓推',
      action: '林夏顿住钥匙抬眼看向门口', image_prompt: '近景，林夏手悬在鞋柜上方',
      lens_and_depth: '85mm 浅景深，门框作虚化前景',
      micro_acting: '下眼睑绷紧，喉结微滚，半拍后抬眼',
      ambient_motion: '左侧夜风轻拂右鬓碎发',
      line_delivery: '压低嗓音带气声冷冷说出',
      sfx_cues: '钥匙轻碰脆响，短促吸气，远处雨声',
      audio_lead: 0.35,
      audio_tail: 0.4,
      speaker: '林夏', line: '你怎么还在这里？',
    }],
  });
  assert.equal(sbRes.ok, true, JSON.stringify(sbRes.errors));
  assert.equal(sbRes.value.shots[0].lens_and_depth, '85mm 浅景深，门框作虚化前景');
  assert.equal(sbRes.value.shots[0].audio_lead, 0.35);
  assert.ok(cinemaOpticsWhitelist.焦段与景深.length >= 3);
  assert.ok(microActingLexicon.隐忍委屈.includes('喉结'));
});

test('B28 尊重 force_single 策略：单镜精品模式不阻断合并，默认 auto 仍保留提示', () => {
  const assets = [
    { type: 'style', name: '整体画风', description: '真人写实' },
    { type: 'character', name: '林夏', description: '外貌：女，27岁，鹅蛋脸，左眉痣' },
    { type: 'scene', name: '客厅', description: '左墙窄窗，米色沙发。\n场景锁定：左墙窄窗，米色沙发' },
  ];
  const script = '【场景1】客厅 · 夜 · 内\n△林夏推门。\n△林夏放下钥匙。';
  const shots = [
    { seq: 1, duration: 3, scene: '客厅', characters: ['林夏'], framing: '中景', camera: '固定', action: '林夏推门进来', image_prompt: '林夏推门', video_prompt: '林夏推门进来' },
    { seq: 2, duration: 3, scene: '客厅', characters: ['林夏'], framing: '近景', camera: '固定', action: '林夏放下钥匙', image_prompt: '林夏放钥匙', video_prompt: '林夏放下钥匙' },
  ];
  const autoRes = inspectStage('storyboard', { episode: { no: 1, script }, shots, assets, batchPolicy: 'auto' });
  assert.ok(autoRes.findings.some(f => f.id === 'B28'));
  const singleRes = inspectStage('storyboard', { episode: { no: 1, script }, shots, assets, batchPolicy: 'force_single' });
  assert.ok(!singleRes.findings.some(f => f.id === 'B28'));
});

test('submissionExpression 脱敏保留完整微表情变化并追加 micro_acting/ambient_motion', () => {
  const out = submissionExpression({
    characters: ['林夏', '周衡'],
    speaker: '林夏',
    line: '你怎么还在这里？',
    speech_mode: 'onscreen',
    light: '左墙冷窗光照亮半边脸',
    emotion: '垂眼顿住→抬眼直视周衡',
    micro_acting: '下眼睑微紧，短促吸气',
    ambient_motion: '左侧夜风轻拂碎发',
  }).join('');
  assert.ok(!out.includes('周衡'), '对白镜表演句中不出现其他角色名');
  assert.match(out, /先是垂眼顿住，随后抬眼直视对方；全程只有林夏在说话/);
  assert.match(out, /微表情：下眼睑微紧，短促吸气/);
  assert.match(out, /环境微动态：左侧夜风轻拂碎发/);
});

test('双轨视频提示词编译器：I2V 运镜前置去静态冗余，Seedance 单镜补全景别运镜，Veo 输出英文摄影词与语气', () => {
  const shot = {
    framing: '近景',
    camera: '手持微晃缓推',
    duration: 4,
    lens_and_depth: '85mm 浅景深，门框作虚化前景',
    micro_acting: '下眼睑微紧，喉结滚动，半拍后抬眼',
    ambient_motion: '左侧夜风轻拂右鬓碎发',
    line_delivery: '压低嗓音带气声冷冷说出',
    sfx_cues: '钥匙轻碰脆响，短促吸气',
    speaker: '林夏',
    line: '你怎么还在这里？',
  };
  const body = '【场景：客厅·左窗冷光】\n【接入】林夏站在门口。\n林夏@图片1 顿住钥匙缓缓抬眼问{你怎么还在这里？}【不要字幕】';
  const refs = [{ name: '林夏', role: 'portrait' }, { name: '客厅', role: 'scene' }];

  const sdI2v = compileVideoPrompt(
    { route: { capabilityId: 'video.seedance-2.5' } },
    { body, shot, references: refs, sceneLock: '老旧鞋柜与米色沙发', firstFrame: { path: '/tmp/ff.png' }, directorOptics: '冷暖反差暗部留纹理' }
  );
  assert.equal(sdI2v.promptMode, 'i2v');
  assert.match(sdI2v.prompt, /【近景】，运镜：手持微晃缓推，85mm 浅景深/);
  assert.match(sdI2v.prompt, /（压低嗓音带气声冷冷说出）\{你怎么还在这里？\}/);
  assert.match(sdI2v.prompt, /微表情：下眼睑微紧/);
  assert.match(sdI2v.prompt, /【不要字幕】/);
  assert.ok(!sdI2v.prompt.includes('老旧鞋柜与米色沙发'), 'I2V 模式不前置堆砌冗余静态场景锁定词');

  const klFlf = compileVideoPrompt(
    { route: { capabilityId: 'video.kling-3.0' } },
    { body, shot, references: refs, sceneLock: '老旧鞋柜', firstFrame: { path: '/tmp/ff.png' }, lastFrame: { path: '/tmp/lf.png' } }
  );
  assert.equal(klFlf.promptMode, 'first_last_frame');
  assert.match(klFlf.prompt, /\[First-Last Frame I2V\]/);
  assert.ok(klFlf.prompt.indexOf('运镜：手持微晃缓推') < klFlf.prompt.indexOf('参考图：'), 'Kling 运镜前置高于参考图');

  const hl = compileVideoPrompt({ route: { capabilityId: 'video.hailuo-2.3' } }, { body, shot, references: refs });
  assert.match(hl.prompt, /\[Handheld, Push in\]/);

  const veo = compileVideoPrompt({ route: { capabilityId: 'video.veo-3.1' } }, { body, shot, references: refs, firstFrame: { path: '/tmp/ff.png' } });
  assert.match(veo.prompt, /Camera & Lens: Close-up, Handheld, Push in/);
  assert.match(veo.prompt, /Voice delivery: 压低嗓音带气声冷冷说出/);
});

test('6 维美学盲审评分卡与连续失败降维切法熔断', () => {
  assert.equal(Object.keys(AESTHETIC_DIMENSIONS).length, 6);
  const bad = evaluateAestheticScorecard({ composition_lighting: 4, anti_ai_texture: 4, micro_acting: 2, editing_rhythm: 4, audio_emotion: 4 });
  assert.equal(bad.pass, false);
  assert.equal(bad.lowItems[0].key, 'micro_acting');
  const good = evaluateAestheticScorecard({ composition_lighting: 4, anti_ai_texture: 4, micro_acting: 4, editing_rhythm: 4, audio_emotion: 3 });
  assert.equal(good.pass, true);
  assert.equal(good.average, 3.8);

  const breaker = actingFailTrigger({
    versions: [
      { id: 'v1', number: 1, state: 'rejected', decision: { verdict: 'rejected', note: '表情僵硬面瘫，眼神空洞' } },
      { id: 'v2', number: 2, state: 'rejected', decision: { verdict: 'rejected', note: '双人正脸口型对不上，像木偶' } },
    ],
    hasDialogue: true,
    multiCast: true,
  });
  assert.equal(breaker.triggered, true);
  assert.equal(breaker.count, 2);
  assert.ok(breaker.alternatives.some(a => a.includes('过肩背影（OTS）')));
});

test('后期调色滤镜链、J/L-Cut 计划与 FFmpeg 实测渲染（含 Animatic 微推与调色颗粒）', async () => {
  assert.ok(COLOR_GRADES.natural_film.includes('colorbalance'));
  const chain = buildColorGradeChain({ colorGradePreset: 'amber_teal', grainStrength: 4, vignette: true });
  assert.match(chain, /eq=contrast=/);
  assert.match(chain, /noise=alls=4:allf=t\+u/);
  assert.match(chain, /vignette=angle=PI\/5/);

  const jl = buildJlCutPlan(
    [{ seq: 1, audio_tail: 0.5 }, { seq: 2, audio_lead: 0.4 }],
    [3, 4]
  );
  assert.equal(jl[0].lCut, 0.5);
  assert.equal(jl[0].audioEnd, 3.5);
  assert.equal(jl[1].jCut, 0.4);
  assert.equal(jl[1].audioStart, 2.6);

  const tools = locate({ refresh: true });
  if (!tools.ffmpeg || !tools.ffprobe) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-cinema-'));
  try {
    const img = path.join(dir, 'still.png');
    await runTool('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x334455:size=360x640:d=0.1', '-frames:v', '1', img]);
    const voice = path.join(dir, 'voice.wav');
    await runTool('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2', '-ar', '44100', '-ac', '1', voice]);
    const seg = path.join(dir, 'animatic.mp4');
    const r = await renderShot({
      source: { kind: 'image', file: img, duration: 1.5 },
      voice,
      animaticMotion: true,
      aspectFit: 'crop',
      format: FORMATS.preview,
      output: seg,
    });
    assert.ok(fs.existsSync(seg) && r.duration >= 1.4);

    // 无声预览开启 loudnorm 也不应崩溃
    const silentSeg = path.join(dir, 'silent.mp4');
    await renderShot({ source: { kind: 'image', file: img, duration: 1.0 }, animaticMotion: true, format: FORMATS.preview, output: silentSeg });
    const silentPost = await postProcessEpisode({
      input: silentSeg,
      output: path.join(dir, 'silent-graded.mp4'),
      format: FORMATS.preview,
      colorGradePreset: 'cold_noir',
      grainStrength: 3,
      loudnorm: true,
    });
    assert.equal(silentPost.loudnormApplied, false);
    assert.equal(silentPost.colorGradeApplied, 'cold_noir');

    const graded = path.join(dir, 'graded.mp4');
    const post = await postProcessEpisode({
      input: seg,
      output: graded,
      format: FORMATS.preview,
      colorGradePreset: 'natural_film',
      grainStrength: 4,
      vignette: true,
      loudnorm: true,
    });
    assert.ok(fs.existsSync(graded));
    assert.equal(post.colorGradeApplied, 'natural_film');
    assert.equal(post.grainStrength, 4);
    assert.equal(post.vignetteApplied, true);
    assert.equal(post.loudnormApplied, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
