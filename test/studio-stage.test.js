import test from 'node:test';
import assert from 'node:assert/strict';
import {
  reviewStageGeometry, compileStageToBlockingAndPrompt, evaluateActorSkeletonAt, evaluateStageCameraAt,
  evaluateStagePropAt, stageKeyTime, retimeStageKeyframe, writeStageKeyframe, stageCameraAt,
  cutStageCamera, duplicateStageCamera, stageToBlenderSpec, groundStageScene
} from '../packages/production/stage-math.js';

function fixture() {
  return {
    duration: 6, aspectRatio: '9:16', sceneName: '大厅',
    camera: { position: [0, 1.4, 4.2], target: [0, 1.2, 0], focalLength: 35, moves: [] },
    actors: [{ id: 'a', name: '小林', pose: 'walk', position: [0, 0, 0],
      motionPath: { points: [[0, 0, 0], [9, 0, 0], [0, 0, 0]], duration: 4, curve: false, easing: 'linear' } }]
  };
}

test('走位折返时定位出画区间，回写实际路程、转折时刻和终点', () => {
  const s = fixture();
  const note = reviewStageGeometry(s).find(n => n.code === 'actor_walks_out_of_frame');
  assert.equal(note.actorId, 'a');
  assert.equal(note.intervals.length, 1);
  assert.ok(note.intervals[0].start > 0 && note.intervals[0].start < 2);
  assert.ok(note.intervals[0].end > 2 && note.intervals[0].end < 4);
  const { blockingScene, spatialPromptPrefix } = compileStageToBlockingAndPrompt(s);
  assert.match(blockingScene.characters[0].changes, /18.0 米.*2s 经.*9m.*折返.*回到起点/);
  assert.match(spatialPromptPrefix, /折返/);
  assert.doesNotMatch(spatialPromptPrefix, /全程不变/);
});

test('分别识别两段出画，忽略隐藏演员和未出画的短距离走位', () => {
  const s = fixture();
  s.actors[0].motionPath.points.push([-9, 0, 0], [0, 0, 0]);
  assert.equal(reviewStageGeometry(s).find(n => n.intervals)?.intervals.length, 2);
  s.actors[0].visible = false;
  assert.ok(!reviewStageGeometry(s).some(n => n.intervals));
  s.actors[0].visible = true;
  s.actors[0].motionPath.points = [[0, 0, 0], [0.3, 0, 0], [0, 0, 0]];
  assert.ok(!reviewStageGeometry(s).some(n => n.intervals));
  s.actors[0].motionPath = null;
  assert.match(compileStageToBlockingAndPrompt(s).blockingScene.characters[0].changes, /全程不变/);
});

test('移动机位和空镜也能自检，手绘运镜不会豁免中途脱靶', () => {
  const s = fixture();
  delete s.actors[0].motionPath;
  s.camera.motionPath = { points: [[0, 1.4, 4.2], [9, 1.4, 4.2], [0, 1.4, 4.2]], duration: 4 };
  s.camera.target = [0, 1.2, -15];
  assert.ok(reviewStageGeometry(s).some(n => n.intervals));
  s.actors = [];
  assert.ok(!reviewStageGeometry(s).some(n => n.intervals));
});

test('自动落帧保留起点，手动补帧不改变插值，同帧更新、拖动改时和删除均生效', () => {
  const s = fixture(), a = s.actors[0];
  delete a.motionPath;
  writeStageKeyframe(s, a, 'actor', 2, { position: [4, 0, 0] });
  assert.deepEqual(a.keyframes.map(k => k.time), [0, 2]);
  assert.deepEqual(evaluateActorSkeletonAt(a, 1, 6).position, [2, 0, 0]);
  writeStageKeyframe(s, a, 'actor', 1);
  assert.deepEqual(evaluateActorSkeletonAt(a, 1, 6).position, [2, 0, 0]);
  writeStageKeyframe(s, a, 'actor', 1.001, { position: [3, 0, 1], yawDeg: 90 });
  assert.deepEqual(a.keyframes.map(k => k.time), [0, 1, 2]);
  assert.equal(evaluateActorSkeletonAt(a, 1, 6).yawDeg, 90);
  assert.equal(retimeStageKeyframe(a.keyframes, 1, 2, 6), false);
  assert.equal(retimeStageKeyframe(a.keyframes, 1, 1.5, 6), true);
  assert.deepEqual(evaluateActorSkeletonAt(a, 1.5, 6).position, [3, 0, 1]);
  assert.ok(stageToBlenderSpec(s).objects.find(o => o.kind === 'figure').keys.some(k => k.t === 1.5 && k.at[0] === 3));
  a.keyframes.splice(1, 1);
  assert.deepEqual(evaluateActorSkeletonAt(a, 1, 6).position, [2, 0, 0]);
  assert.equal(stageKeyTime(3.012, 6), 3);
  assert.equal(stageKeyTime(8, 6), 6);
});

test('叠加关键帧不破坏原走位，关键帧影响构图检查和写回', () => {
  const s = fixture(), a = s.actors[0];
  const original = structuredClone(a.motionPath);
  writeStageKeyframe(s, a, 'actor', 2);
  writeStageKeyframe(s, a, 'actor', 4, { height: 2 });
  assert.deepEqual(a.motionPath, original);
  assert.equal(evaluateActorSkeletonAt(a, 2, 6).position[0], 9);
  assert.equal(evaluateActorSkeletonAt(a, 4, 6).height, 2);
  assert.match(compileStageToBlockingAndPrompt(s).blockingScene.characters[0].changes, /折返/);
  assert.ok(reviewStageGeometry(s).some(n => n.intervals));
  const p = { name: '石块', catalogId: 'rock_formation', position: [0, 0, 0] };
  s.props = [p];
  writeStageKeyframe(s, p, 'prop', 4, { position: [2, 1, 0], scale: 2, yawDeg: 90 });
  assert.deepEqual(evaluateStagePropAt(p, 2).position, [1, 0.5, 0]);
  assert.equal(evaluateStagePropAt(p, 2).scale, 1.5);
  assert.equal(evaluateStagePropAt(p, 2).yawDeg, 45);
  assert.equal(stageToBlenderSpec(s).objects.find(o => o.name.startsWith('石块')).keys.length, 2);
});

test('空镜复制与切换机位，机位之间不串参，持久化重开与 Blender 导出沿用硬切', () => {
  const s = fixture();
  s.actors = [];
  const cam = duplicateStageCamera(s, 2, '窗边特写');
  writeStageKeyframe(s, cam, 'camera', 2, { focalLength: 85, position: [3, 1.4, 4] });
  writeStageKeyframe(s, cam, 'camera', 4, { focalLength: 65 });
  assert.equal(stageCameraAt(s, 1.99), s.camera);
  assert.equal(stageCameraAt(s, 2), cam);
  assert.equal(evaluateStageCameraAt(s, 1.99).focalLength, 35);
  assert.equal(evaluateStageCameraAt(s, 2).focalLength, 85);
  assert.equal(evaluateStageCameraAt(s, 3).focalLength, 75);
  assert.equal(cutStageCamera(s, 4.5, 'main_camera'), true);
  assert.equal(cutStageCamera(s, 5, 'missing'), false);
  const restored = groundStageScene(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(evaluateStageCameraAt(restored, 3).position, [3, 1.4, 4]);
  assert.equal(evaluateStageCameraAt(restored, 4.5).focalLength, 35);
  assert.match(compileStageToBlockingAndPrompt(restored).spatialPromptPrefix, /2s 切至窗边特写/);
  const cameras = stageToBlenderSpec(restored).cameras;
  assert.deepEqual(cameras.map(c => c.from), [0, 2, 4.5]);
  assert.deepEqual(cameras.map(c => c.lens), [35, 85, 35]);
  assert.equal(cameras[1].keys.find(k => k.t === 4).lens, 65);
  cutStageCamera(s, 2, 'main_camera');
  assert.equal(s.cameraCuts.length, 2);
  assert.equal(stageCameraAt(s, 3), s.camera);
});
