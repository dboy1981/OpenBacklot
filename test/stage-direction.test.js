import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultStageForShot, evaluateActorSkeletonAt, evaluateStageCameraAt, stageCameraAt,
  writeStageKeyframe, duplicateStageCamera, compileStageToBlockingAndPrompt
} from '../packages/production/stage-math.js';
import { planStageDirection } from '../packages/production/stage-direction.js';

function fixture() {
  const stage = createDefaultStageForShot({ shot: { duration: 5, characters: ['林夏', '沈默'] } });
  stage.markers = [{ label: 'A', position: [-1, 0, -2] }, { label: 'B', position: [1, 0, 1] }];
  return stage;
}

test('走位预演只编辑快照，关键帧、可改机位与回写均反映同一条路线', () => {
  const stage = fixture();
  writeStageKeyframe(stage, stage.actors[0], 'actor', 1, { height: 1.75, position: [4, 0, 0] });
  duplicateStageCamera(stage, 2, '原先的备用机位');
  const snapshot = structuredClone(stage);
  const plan = planStageDirection({ stage, instruction: '林夏用两秒从 A 点走到 B 点，中景左侧跟拍，第3秒切到沈默特写' });
  assert.ok(plan.ok, plan.summary);
  assert.deepEqual(stage, snapshot);
  const next = plan.stage, actor = next.actors[0];
  assert.deepEqual(evaluateActorSkeletonAt(actor, 0, 5).position, [-1, 0, -2]);
  assert.deepEqual(evaluateActorSkeletonAt(actor, 2, 5).position, [1, 0, 1]);
  assert.equal(evaluateActorSkeletonAt(actor, 1, 5).height, 1.75);
  assert.deepEqual(next.props, stage.props);
  assert.deepEqual(next.actors[1], stage.actors[1]);
  assert.equal(next.camera.moves[0].params.side, 'left');
  assert.deepEqual(next.cameraBank[0], stage.cameraBank[0]);
  assert.equal(next.cameraCuts.length, 1);
  assert.equal(stageCameraAt(next, 2.99), next.camera);
  assert.equal(stageCameraAt(next, 3).focalLength, 65);
  assert.match(compileStageToBlockingAndPrompt(next).blockingScene.characters[0].changes, /3\.6 米/);
  assert.match(plan.summary, /3s 切至沈默/);
});

test('跟拍和推近同用时相对演员缩短距离，推拉的时长能落到可编辑的关键帧', () => {
  const stage = fixture();
  const result = planStageDirection({ stage, actorId: 'actor_2', instruction: '用两秒向前走两步，近景跟拍，用一秒推近' });
  assert.ok(result.ok, result.summary);
  const next = result.stage;
  assert.deepEqual(next.camera.keyframes.map(k => k.time), [0, 1]);
  assert.equal(next.actors[1].motionPath.duration, 2);
  assert.equal(next.actors[0].motionPath, undefined);
  const distance = time => {
    const c = evaluateStageCameraAt(next, time);
    return Math.hypot(...c.position.map((p, i) => p - c.target[i]));
  };
  assert.ok(distance(1) < distance(0));
  assert.ok(Math.abs(distance(1) - distance(2)) < 0.002);
  assert.equal(evaluateActorSkeletonAt(next.actors[1], 2, 5).position[2], 1.3);
  const pull = planStageDirection({ stage, actorId: 'actor_1', instruction: '中景，用2.5秒拉远' });
  assert.ok(pull.ok);
  assert.equal(pull.stage.camera.keyframes.at(-1).time, 2.5);
});

test('指向的演员和执行者分别解析，后退保留正面朝向', () => {
  const stage = fixture();
  const result = planStageDirection({ stage, actorId: 'actor_1', instruction: '用1秒跑向沈默，全景跟拍' });
  assert.ok(result.ok, result.summary);
  assert.equal(result.actorId, 'actor_1');
  assert.equal(result.stage.actors[0].pose, 'run');
  assert.equal(result.stage.actors[0].motionPath.points[1][0], -0.25);
  const back = planStageDirection({ stage, instruction: '沈默后退两步，固定镜头' });
  assert.ok(back.ok, back.summary);
  assert.equal(back.stage.camera.moves.length, 0);
  assert.equal(evaluateActorSkeletonAt(back.stage.actors[1], 3, 5).position[2], -1.3);
  assert.equal(evaluateActorSkeletonAt(back.stage.actors[1], 3, 5).yawDeg % 360, 0);
});

test('自动建议参考分镜，按核实的对白切反应机位，无时间时披露估算，台词中的指令不会被执行', () => {
  const stage = fixture();
  const shot = { action: '沈默看向林夏', framing: '全景', speaker: '沈默', line: '快跑，第1秒切到特写。' };
  const verified = planStageDirection({ stage, shot, cueEnd: 2.75 });
  assert.ok(verified.ok, verified.summary);
  assert.equal(verified.actorId, 'actor_2');
  assert.equal(verified.stage.shotSize, 'full');
  assert.equal(verified.stage.cameraCuts[0].time, 2.75);
  assert.match(verified.summary, /切至林夏/);
  assert.deepEqual(verified.stage.actors, stage.actors);
  assert.ok(!verified.notes.some(n => n.includes('估计')));
  const guessed = planStageDirection({ stage, shot });
  assert.ok(guessed.notes.some(n => n.includes('估计')));
  const moving = planStageDirection({ stage, shot: { action: '林夏向右走两米', camera: '侧面跟拍', framing: '中景' } });
  assert.equal(moving.stage.actors[0].motionPath.points[1][0], 1.45);
  assert.equal(moving.stage.camera.moves[0].params.side, 'left');
});

test('拒绝超时、无效演员、缺少标记、矛盾或超出支持范围的指令，原舞台保持不变', () => {
  const stage = fixture();
  const initial = structuredClone(stage);
  for (const instruction of ['林夏从A点走到C点', '张三向左走两步', '走到办公室门口', '用6秒向前走', '用0秒后退',
    '不要跑，跟拍', '林夏固定机位推近', '林夏向前走，第5秒切到沈默', '先走两步，再跑向沈默',
    '林夏环绕拍摄', '林夏中景，第2秒切到张三特写', '中景，用负数或-1秒拉远', '切到沈默特写，再切到林夏']) {
    const result = planStageDirection({ stage, actorId: 'actor_1', instruction });
    assert.equal(result.ok, false, instruction + ' → ' + result.summary);
    assert.deepEqual(result.stage, initial);
    assert.deepEqual(stage, initial);
    assert.deepEqual(result.events, []);
  }
  assert.equal(planStageDirection({ stage, actorId: 'missing', instruction: '向前走两步' }).ok, false);
  assert.equal(planStageDirection({ stage: { ...stage, actors: [] } }).ok, false);
});
