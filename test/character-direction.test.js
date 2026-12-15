import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';
import { validate } from '../packages/production/schemas.js';
import { writingGuide, directorTreatmentBrief } from '../packages/production/guides.js';
import { inspectStage } from '../packages/production/stage-kits.js';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-chardir-')));

test('导演角色定位 schema、storyContext 自动注入与下游总纲剥离 inner_driver', async t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ws = openWorkspace(path.join(dir, 'home'));
  const svc = createUseCases(ws);
  const callerUser = { kind: 'user', actor: 'user:web', canApprove: true };
  const callerAgent = { kind: 'host', actor: 'agent:cindy', canApprove: false };

  const pid = svc.createProject({ path: path.join(dir, 'work'), title: '茶室暗战' }, callerUser).projectId;

  const outRev = svc.saveContent({
    projectId: pid, kind: 'outline', operationId: 'cd-out',
    value: writingGuide('outline').example
  }, callerAgent);
  svc.approveRevision({ projectId: pid, revisionId: outRev.id, operationId: 'cd-out-ok' }, callerUser);

  const epRev = svc.saveContent({
    projectId: pid, kind: 'episode', episode: 1, operationId: 'cd-ep',
    text: writingGuide('episode').example.script
  }, callerAgent);
  svc.approveRevision({ projectId: pid, revisionId: epRev.id, operationId: 'cd-ep-ok' }, callerUser);

  // 未写 director 前取 director 指南应自动带上已有 outline 与 scripts
  const dirGuide = svc.getWritingGuide({ kind: 'director', projectId: pid });
  assert.ok(dirGuide.storyContext?.outline?.logline, JSON.stringify(dirGuide.storyContext));
  assert.equal(dirGuide.storyContext?.scripts?.length, 1, JSON.stringify(dirGuide.storyContext));
  assert.ok(dirGuide.instructions.includes('角色定位与心理动作化'));
  assert.ok(validate('director', dirGuide.example).ok);

  // 重复角色名必须报错
  const dupRes = validate('director', {
    ...dirGuide.example,
    character_direction: [
      { name: '林夏', stance: 'protagonist', inner_driver: '驱动1' },
      { name: '林夏', stance: 'antagonist', inner_driver: '驱动2' }
    ]
  });
  assert.equal(dupRes.ok, false);

  const doc = {
    ...dirGuide.example,
    character_direction: [
      {
        name: '林夏',
        stance: 'protagonist',
        role_arc: '前期戒备 → 摊牌反击',
        inner_driver: 'SECRET_DRIVER_DO_NOT_LEAK_TO_PROMPTS',
        visual_bias: {
          framing_and_angle: '平视中近景，站左三分线',
          lighting_ratio: '左窗冷侧光照亮眼神',
          blocking_habit: '守在门口保持退路'
        },
        psych_action_map: [
          { state: '强忍紧张', visible_cues: '左手拇指摩挲袖口布料停顿 0.5 秒' }
        ],
        signature_business: ['指腹摩挲袖口', '把钥匙放轻后按住半秒'],
        forbidden_acting: ['禁止两手叉腰说教']
      },
      {
        name: '周衡',
        stance: 'antagonist',
        role_arc: '看似平静 → 步步紧逼',
        inner_driver: 'ANTAGONIST_SECRET_DRIVER',
        visual_bias: {
          framing_and_angle: '微仰近景压缩背景',
          lighting_ratio: '顶部硬光半脸阴影',
          blocking_habit: '挡在门前控制通道'
        },
        psych_action_map: [
          { state: '冷酷施压', visible_cues: '食指轻叩茶几边缘两下后突然压住信封停手' }
        ],
        signature_business: ['食指轻叩茶几边缘', '擦拭银质打火机侧面', '缓慢把茶杯推前五厘米'],
        forbidden_acting: ['禁止狰狞咆哮', '禁止反派式歪嘴冷笑']
      }
    ]
  };

  const savedDir = svc.saveContent({ projectId: pid, kind: 'director', value: doc, operationId: 'cd-dir' }, callerAgent);
  svc.approveRevision({ projectId: pid, revisionId: savedDir.id, operationId: 'cd-dir-ok' }, callerUser);

  const brief = directorTreatmentBrief(doc);
  assert.ok(brief.includes('林夏（正派核心'));
  assert.ok(brief.includes('周衡（反派施压者'));
  assert.ok(!brief.includes('SECRET_DRIVER_DO_NOT_LEAK_TO_PROMPTS'));

  const exprGuide = svc.getWritingGuide({ kind: 'shot_expression', projectId: pid, episode: 1 });
  assert.ok(exprGuide.instructions.includes('角色导演定位与动作菜单'));
  assert.ok(!exprGuide.instructions.includes('ANTAGONIST_SECRET_DRIVER'));

  const appSrc = fs.readFileSync(path.join(process.cwd(), 'apps/workbench/app.js'), 'utf8');
  const dirViewSrc = fs.readFileSync(path.join(process.cwd(), 'apps/workbench/director-view.js'), 'utf8');
  const delivViewSrc = fs.readFileSync(path.join(process.cwd(), 'apps/workbench/delivery-view.js'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(process.cwd(), 'apps/service/server.js'), 'utf8');
  assert.match(appSrc, /function directorView/);
  assert.match(dirViewSrc, /人物定位与表演指导/);
  assert.match(dirViewSrc, /dir-frame/);
  assert.match(delivViewSrc, /renderDirectorDashboard/);
  assert.match(delivViewSrc, /page-head-title/);
  assert.match(serverSrc, /'\/director-view\.js'/);
});

