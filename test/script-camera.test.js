import test from 'node:test';
import assert from 'node:assert/strict';
import {cameraConflict} from '../packages/production/script-camera.js';

test('开场景别、运镜分别对照原文，只约束对应镜头',()=>{
  const script='【场景1】悬崖平台\n△第一段｜悬崖\n△从手腕的极近特写直接开场。镜头迅速后拉。';
  const fixed={camera:'正打固定',image_prompt:'竖屏侧面中远景，三人同框。'};
  assert.match(cameraConflict(script,1,fixed),/首帧/);
  assert.match(cameraConflict(script,1,{...fixed,image_prompt:'手腕极近特写'}),/运镜/);
  assert.equal(cameraConflict(script,1,{camera:'迅速后拉后固定',image_prompt:'手腕极近特写'}),'');
  assert.equal(cameraConflict(script,2,fixed),'');
  assert.equal(cameraConflict('从手腕开场。他迅速拉开房门。',1,fixed),'');
});

test('一个生成段可按秒切视点，明确的一镜到底优先', async()=>{
  const {hasPlannedCut,timingIssue}=await import('../packages/production/script-camera.js');
  const shot={duration:6,camera:'固定',video_prompt:'0–2秒 看来信；2–4秒 切入印章特写；4–6秒 切回全景。'};
  assert.ok(hasPlannedCut(shot));
  assert.equal(timingIssue(shot),'');
  assert.equal(hasPlannedCut({...shot,camera:'一镜到底'}),false);
  assert.ok(hasPlannedCut({action:'镜头切至印章特写。'}));
  assert.equal(timingIssue({duration:5,video_prompt:'等2至3秒才回头。'}),'');
  for(const video_prompt of ['0–3秒 开门；2–5秒 入画','0–7秒 入画','3–2秒 入画']){
    assert.ok(timingIssue({...shot,video_prompt}));
  }
});

test('分镜引用逐字对回定稿，旧分镜仍可使用', () => {
  const script = '母亲的手指从岩石上滑脱，阿烈猛地扑过去抓住她。';
  assert.equal(cameraConflict(script,2,{source_excerpt:'阿烈猛地扑过去抓住她'}),'');
  assert.match(cameraConflict(script,2,{source_excerpt:'阿烈轻轻探身接住她'}),/原句/);
  assert.equal(cameraConflict(script,2,{}),'');
});
