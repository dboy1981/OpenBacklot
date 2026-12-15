import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { ASPECT_RATIO_OPTIONS, ratioStringOf, aspectRatioFromString } from '../packages/project/policies.js';
import { formatFor } from '../packages/media/compose.js';
import { exportNlePackage } from '../packages/media/nle-export.js';
import { buildPrompt as buildFramePrompt } from '../packages/production/frame-prompt.js';
import { assetImagePrompt, styleLine } from '../packages/production/portrait-prompt.js';
import { writingGuide } from '../packages/production/guides.js';
import { validate } from '../packages/production/schemas.js';
import { inspectStage } from '../packages/production/stage-kits.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-director-'));

test('P0 画幅基础设施：policies、compose、nle-export 与提示词动态画幅', () => {
  assert.deepEqual(ASPECT_RATIO_OPTIONS, ['portrait', 'landscape', 'cinema_21_9', 'square']);
  assert.equal(ratioStringOf('portrait'), '9:16');
  assert.equal(ratioStringOf('landscape'), '16:9');
  assert.equal(ratioStringOf('cinema_21_9'), '21:9');
  assert.equal(ratioStringOf('square'), '1:1');

  assert.equal(aspectRatioFromString('21:9'), 'cinema_21_9');
  assert.equal(aspectRatioFromString('2.39:1'), 'cinema_21_9');
  assert.equal(aspectRatioFromString('电影宽银幕'), 'cinema_21_9');
  assert.equal(aspectRatioFromString('16:9'), 'landscape');
  assert.equal(aspectRatioFromString('9:16'), 'portrait');
  assert.equal(aspectRatioFromString('1:1'), 'square');

  assert.deepEqual({ w: formatFor('preview', 'cinema_21_9').width, h: formatFor('preview', 'cinema_21_9').height }, { w: 840, h: 360 });
  assert.deepEqual({ w: formatFor('trial', 'cinema_21_9').width, h: formatFor('trial', 'cinema_21_9').height }, { w: 1260, h: 540 });
  assert.deepEqual({ w: formatFor('final', 'cinema_21_9').width, h: formatFor('final', 'cinema_21_9').height }, { w: 1680, h: 720 });
  assert.deepEqual({ w: formatFor('final', 'cinema_21_9', '1080p_upscale').width, h: formatFor('final', 'cinema_21_9', '1080p_upscale').height }, { w: 2520, h: 1080 });

  assert.equal(styleLine({ description: '电影宽银幕 21:9 真人写实：冷青阴影配暖金逆光' }), '画风：真人写实：冷青阴影配暖金逆光');
  const frameOut = buildFramePrompt({ scene: '崖顶', framing: '全景', characters: [], action: '风吹沙动', image_prompt: '崖顶巨石与冷青雾气' }, [], null, { aspectRatio: 'cinema_21_9' });
  assert.match(frameOut.prompt, /电影宽银幕横构图 21:9/);
  assert.ok(!frameOut.prompt.includes('9:16'));

  const sceneImg = assetImagePrompt({ type: 'scene', name: '崖顶', description: '左崖边一株枯松' }, [], { kind: 'image', aspectRatio: 'cinema_21_9' });
  assert.equal(sceneImg.ratio, '21:9');
  assert.match(sceneImg.prompt, /电影宽银幕横构图 21:9/);

  const charImg = assetImagePrompt({ type: 'character', name: '阿风', description: '男，30岁，穿灰袍' }, [], { kind: 'image', aspectRatio: 'cinema_21_9' });
  assert.equal(charImg.ratio, '9:16');

  const nle = exportNlePackage({ projectTitle: '悬崖', episode: 1, formatName: 'jianying', format: { width: 1680, height: 720, fps: 24 }, items: [] });
  const zipDir = tmp();
  const zipPath = path.join(zipDir, nle.filename);
  fs.writeFileSync(zipPath, nle.bytes);
  const draftRaw = execFileSync('unzip', ['-p', zipPath, 'draft_content.json'], { encoding: 'utf8' });
  const draft = JSON.parse(draftRaw);
  assert.equal(draft.canvas_config.ratio, '21:9');
  assert.equal(draft.canvas_config.width, 1680);
  assert.equal(draft.canvas_config.height, 720);
});

test('P0+P1 导演设定生命周期：采纳自动同步画幅与预设，writingGuide 注入总纲并剥离 rationale', async () => {
  const dir = tmp();
  const ws = openWorkspace(path.join(dir, 'home'));
  const svc = createUseCases(ws);
  const callerUser = { kind: 'user', actor: 'user:web', canApprove: true };
  const callerAgent = { kind: 'host', actor: 'agent:cindy', canApprove: false };

  const p = svc.createProject({ path: path.join(dir, 'work'), title: '悬崖伏击' }, callerUser);
  const pid = p.projectId;

  const dg = svc.getWritingGuide({ kind: 'director', projectId: pid });
  assert.equal(dg.kind, 'director');
  assert.ok(dg.instructions.includes('vertical_short_drama'));
  assert.ok(validate('director', dg.example).ok);

  const cinemaDoc = {
    ...dg.example,
    analysis_rationale: 'RATIONALE_INTERNAL_ONLY_DO_NOT_INJECT',
    format: { ...dg.example.format, mode: 'landscape_cinema', aspect_ratio: '21:9', avg_shot_duration: '6-10秒' }
  };

  const saved = svc.saveContent({ projectId: pid, kind: 'director', value: cinemaDoc, operationId: 'dir-1' }, callerAgent);
  assert.equal(saved.kind, 'director');
  assert.equal(saved.autoApproved, false);

  const approved = svc.approveRevision({ projectId: pid, revisionId: saved.id, operationId: 'dir-approve-1' }, callerUser);
  assert.equal(approved.state, 'accepted');

  const projInfo = svc.getProject({ projectId: pid }, callerUser);
  assert.equal(projInfo.overview.director, 'done');

  const kickoff = svc.getKickoff({ projectId: pid });
  assert.equal(kickoff.policies.planDefaults.aspectRatio, 'cinema_21_9');
  assert.equal(kickoff.policies.planDefaults.mediaStylePreset.medium, 'landscape_cinema');
  assert.equal(kickoff.policies.planDefaults.mediaStylePreset.tone, dg.example.lighting_and_color.color_palette);

  const boardGuide = svc.getWritingGuide({ kind: 'storyboard', projectId: pid, episode: 1 });
  assert.ok(boardGuide.instructions.includes('【导演总纲'));
  assert.ok(boardGuide.instructions.includes('画幅=21:9'));
  assert.ok(!boardGuide.instructions.includes('RATIONALE_INTERNAL_ONLY_DO_NOT_INJECT'));

  const assetsGuide = svc.getWritingGuide({ kind: 'assets', projectId: pid });
  assert.ok(assetsGuide.instructions.includes('画幅=21:9'));
  assert.ok(!assetsGuide.instructions.includes('RATIONALE_INTERNAL_ONLY_DO_NOT_INJECT'));

  const dirContent = svc.getContent({ projectId: pid, kind: 'director' });
  assert.equal(dirContent.accepted.value.format.aspect_ratio, '21:9');
});

test('P0 media baseRequest 在 21:9 项目下显式下发 ratio 到场景、首帧、尾帧与视频', async () => {
  const dir = tmp();
  const ws = openWorkspace(path.join(dir, 'home'));
  const svc = createUseCases(ws);
  const callerUser = { kind: 'user', actor: 'user:web', canApprove: true };
  const callerAgent = { kind: 'host', actor: 'agent:cindy', canApprove: false };

  const p = svc.createProject({ path: path.join(dir, 'work'), title: '宽银幕测试' }, callerUser);
  const pid = p.projectId;

  const dg = svc.getWritingGuide({ kind: 'director' });
  const dRev = svc.saveContent({
    projectId: pid, kind: 'director', operationId: 'd-1',
    value: { ...dg.example, format: { ...dg.example.format, aspect_ratio: '21:9', mode: 'landscape_cinema' } }
  }, callerAgent);
  svc.approveRevision({ projectId: pid, revisionId: dRev.id, operationId: 'd-ok' }, callerUser);

  const aRev = svc.saveContent({
    projectId: pid, kind: 'assets', operationId: 'a-1',
    value: [
      { type: 'style', name: '整体画风', description: '21:9 电影宽银幕写实光影' },
      { type: 'character', name: '陈默', appearance: '男，35岁，寸头，黑大衣', costume: '黑大衣' },
      { type: 'scene', name: '雪原木屋', description: '唯一主光来自左侧高窗冷光' }
    ]
  }, callerAgent);
  svc.approveRevision({ projectId: pid, revisionId: aRev.id, operationId: 'a-ok' }, callerUser);

  const eRev = svc.saveContent({
    projectId: pid, kind: 'episode', episode: 1, operationId: 'e-1',
    value: { title: '雪夜', script: '【场景1】雪原木屋 · 夜 · 内\n△陈默推门进来，抖落肩上雪花。\n' }
  }, callerAgent);
  svc.approveRevision({ projectId: pid, revisionId: eRev.id, operationId: 'e-ok' }, callerUser);

  const bRev = svc.saveContent({
    projectId: pid, kind: 'storyboard', episode: 1, operationId: 'b-1',
    value: {
      shots: [{
        seq: 1, duration: 6, scene: '雪原木屋', characters: ['陈默'], framing: '全景', camera: '固定',
        action: '陈默推门走进木屋，抖落雪花。', light: '左侧高窗冷光照在陈默左肩', camera_reason: '固定展示空间',
        business: '左手推门把', emotion: '警惕→放松', image_prompt: '全景，陈默站在木屋门口左侧三分线位置。'
      }]
    }
  }, callerAgent);
  svc.approveRevision({ projectId: pid, revisionId: bRev.id, operationId: 'b-ok' }, callerUser);

  await svc.manageProject({ projectId: pid, action: 'set_own_assets', choice: 'ai', userConfirmation: '角色与场景全AI生成', operationId: 'own-ai-1' }, callerAgent);

  const prepScene = svc.prepareGeneration({ projectId: pid, asset: '雪原木屋', use: 'portrait' }, callerAgent);
  assert.equal(prepScene.request.ratio, '21:9');
  assert.match(prepScene.request.prompt, /21:9/);

  const prepChar = svc.prepareGeneration({ projectId: pid, asset: '陈默', use: 'portrait' }, callerAgent);
  assert.equal(prepChar.request.ratio, '9:16');

  svc.markKickoffCardShown({ projectId: pid });
  await svc.manageProject({ projectId: pid, action: 'kickoff_apply', preset: 'quick_shoot', userConfirmation: '应用快速试拍', operationId: 'ko-qs-1' }, callerAgent);
  await svc.manageProject({ projectId: pid, action: 'set_autonomy', options: { firstFrame: true }, userConfirmation: '开启首帧图', operationId: 'ff-on-1' }, callerAgent);

  const prepFF = svc.prepareGeneration({ projectId: pid, episode: 1, shot: 1, use: 'first_frame' }, callerAgent);
  assert.equal(prepFF.request.ratio, '21:9');
  assert.match(prepFF.request.prompt, /电影宽银幕横构图 21:9/);

  const prepLF = svc.prepareGeneration({ projectId: pid, episode: 1, shot: 1, use: 'last_frame' }, callerAgent);
  assert.equal(prepLF.request.ratio, '21:9');

  const prepVid = svc.prepareGeneration({ projectId: pid, episode: 1, shot: 1, use: 'video' }, callerAgent);
  assert.equal(prepVid.request.ratio, '21:9');
});

test('P1+P2 导演机器门禁 D01-D05：画幅冲突、模型兼容、景别运镜重复、同场光向突变、平均镜长偏差', () => {
  const director = writingGuide('director').example;
  director.format.aspect_ratio = '21:9';
  director.format.avg_shot_duration = '6-10秒';

  const dirReport = inspectStage('director', {
    director,
    routing: {
      image: { model: { id: 'gpt-image', name: 'GPT Image', supportedRatios: ['16:9', '9:16'] } },
      video: { model: { id: 'minimax-h3', name: 'MiniMax H3', videoRatio: ['16:9', '9:16'] } }
    }
  });
  const d02s = dirReport.findings.filter(f => f.id === 'D02');
  assert.equal(d02s.length, 2);
  assert.equal(d02s[0].level, 'block');
  assert.equal(dirReport.llm.skip, true);

  const assetReport = inspectStage('assets', {
    director,
    assets: [
      { id: 1, type: 'style', name: '整体画风', description: '竖屏 9:16 电影质感' },
      { id: 2, type: 'scene', name: '客厅', description: '避免竖屏 9:16，左窗有冷光' }
    ]
  });
  const aD01 = assetReport.findings.filter(f => f.id === 'D01');
  assert.equal(aD01.length, 1);
  assert.equal(aD01[0].level, 'block');
  assert.ok(!aD01[0].detail.includes('客厅'), '否定句不应误报 D01');

  const assets = [
    { id: 1, type: 'character', name: '甲', description: '男，30岁，方脸浓眉，黑夹克', status: 'approved' },
    { id: 2, type: 'scene', name: '崖顶', description: '左侧悬崖高窗，唯一光源来自左侧斜阳', status: 'approved' }
  ];
  const makeShot = (seq, extra = {}) => ({
    seq, id: 100 + seq, scene: '崖顶', characters: ['甲'],
    duration: 2, framing: '近景', camera: '推镜头',
    action: '甲蹲在石头后方观望谷底动静', image_prompt: '近景，甲蹲在石头后方',
    video_prompt: '甲蹲在石头后方，竖构图 9:16，缓慢抬头',
    light: '左侧斜阳打亮甲左半张脸', camera_reason: '推进压迫感', business: '双手握石', emotion: '紧张',
    ...extra
  });
  const sbReport = inspectStage('storyboard', {
    director,
    episode: { no: 1, script: '【场景1】崖顶\n△甲蹲在石头后观望。' },
    assets,
    shots: [
      makeShot(1),
      makeShot(2, { light: '右侧强光打亮甲右脸', video_prompt: '甲抬头观望' }),
      makeShot(3, { light: '右侧强光打亮甲右脸', video_prompt: '甲继续向前看' })
    ]
  });
  const codes = new Set(sbReport.findings.map(f => f.id));
  assert.ok(codes.has('D01'), '应报 D01 画幅冲突');
  assert.ok(codes.has('D03'), '连续 3 镜相同景别和运镜应报 D03');
  assert.ok(codes.has('D04'), '同场光向从左突变为右应报 D04');
  assert.ok(codes.has('D05'), '平均镜长 2s 偏离 6-10s 应报 D05');

  const reverseOk = inspectStage('storyboard', {
    director,
    episode: { no: 1, script: '【场景1】崖顶' },
    assets,
    shots: [
      makeShot(1, { duration: 7, framing: '全景', camera: '固定', video_prompt: '甲站起观望', light: '左侧斜阳' }),
      makeShot(2, { duration: 8, framing: '近景', camera: '固定', video_prompt: '正反打切另一侧', light: '右侧斜阳照着反打机位' })
    ]
  });
  assert.ok(!reverseOk.findings.some(f => f.id === 'D04'), '反打镜不应误报光向突变');
});

test('P1+P2 工作台 UI、结果卡文案与 inspectReviewMedia 导演参考联动', async () => {
  const domSrc = fs.readFileSync(new URL('../apps/workbench/dom.js', import.meta.url), 'utf8');
  assert.match(domSrc, /director:\s*\{\s*label:\s*'导演设定'/);
  assert.match(domSrc, /\['director',\s*'导演设定'/);
  assert.match(domSrc, /cinema_21_9:\s*'电影宽银幕 21:9'/);
  const appSrc = fs.readFileSync(new URL('../apps/workbench/app.js', import.meta.url), 'utf8');
  assert.match(appSrc, /tab === 'director'/);
  assert.match(appSrc, /function directorView/);
  assert.match(appSrc, /detail-split/);
  assert.match(appSrc, /detail-ref-pane/);
  assert.match(appSrc, /detail-mode-tabs/);
  assert.match(appSrc, /detail-prompts-box/);
  assert.match(appSrc, /mp-embedded-host/);
  assert.match(appSrc, /\/content\/episode\?episode=/);
  assert.match(appSrc, /返回分镜列表/);
  assert.match(appSrc, /返回设定库/);
  assert.match(appSrc, /script-split/);
  assert.match(appSrc, /asset-gallery/);
  assert.match(appSrc, /分集切换/);
  const mediaPanelSrc = fs.readFileSync(new URL('../apps/workbench/media-panel.js', import.meta.url), 'utf8');
  assert.match(mediaPanelSrc, /mp-embedded/);
  assert.match(mediaPanelSrc, /onNavigateShot/);
  const styleSrc = fs.readFileSync(new URL('../apps/workbench/style.css', import.meta.url), 'utf8');
  assert.match(styleSrc, /\.shots\s*\{[^}]*grid-template-columns/);
  assert.match(styleSrc, /\.detail-split\s*\{[^}]*grid-template-columns/);
  assert.match(styleSrc, /\.mp-embedded-host/);
  assert.match(styleSrc, /\.split-workbench\.has-inspector/);
  const settingsSrc = fs.readFileSync(new URL('../apps/workbench/settings-view.js', import.meta.url), 'utf8');
  assert.match(settingsSrc, /'cinema_21_9'/);
  const kickoffSrc = fs.readFileSync(new URL('../apps/workbench/kickoff-wizard.js', import.meta.url), 'utf8');
  assert.match(kickoffSrc, /'cinema_21_9'/);

  const resultHtml = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  assert.match(resultHtml, /改用 9:16 竖屏短剧拍法/);
  assert.match(resultHtml, /analysis_rationale:'策划依据'/);
  assert.match(resultHtml, /case 'director':/);

  const dir = tmp();
  const ws = openWorkspace(path.join(dir, 'home'));
  const svc = createUseCases(ws);
  const callerUser = { kind: 'user', actor: 'user:web', canApprove: true };
  const callerAgent = { kind: 'host', actor: 'agent:cindy', canApprove: false };
  const p = svc.createProject({ path: path.join(dir, 'work'), title: '审片测试' }, callerUser);
  const pid = p.projectId;
  const dg = svc.getWritingGuide({ kind: 'director' });
  const dRev = svc.saveContent({ projectId: pid, kind: 'director', operationId: 'd-r', value: dg.example }, callerAgent);
  svc.approveRevision({ projectId: pid, revisionId: dRev.id, operationId: 'd-r-ok' }, callerUser);
  const aRev = svc.saveContent({
    projectId: pid, kind: 'assets', operationId: 'a-r',
    value: [
      { type: 'style', name: '整体画风', description: '16:9 电影写实光影' },
      { type: 'character', name: '林夏', appearance: '女，27岁，黑长发，灰大衣' },
      { type: 'scene', name: '天台', description: '唯一光源来自左侧落日余晖' }
    ]
  }, callerAgent);
  svc.approveRevision({ projectId: pid, revisionId: aRev.id, operationId: 'a-r-ok' }, callerUser);

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ScAAAAASUVORK5CYII=', 'base64');
  const tmpPng = path.join(dir, 'scene.png');
  fs.writeFileSync(tmpPng, png);
  const attached = await svc.attachMedia({ projectId: pid, asset: '天台', use: 'portrait', path: tmpPng, operationId: 'att-1' }, callerUser);
  const reviewed = await svc.inspectReviewMedia({ projectId: pid, mediaId: attached.media.id });
  assert.ok(reviewed.context.directorGuidelines);
  assert.equal(reviewed.context.directorGuidelines.aspectRatio, '16:9');
  assert.ok(reviewed.context.directorGuidelines.brief.includes('【导演总纲'));
  assert.ok(!reviewed.context.directorGuidelines.brief.includes(dg.example.analysis_rationale));
});
