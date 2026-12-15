import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { playbook } from '../packages/production/review-kit.js';

const read = path => readFileSync(new URL('../plugins/cindy/' + path, import.meta.url), 'utf8');
const workflow = read('manual/workflow/MANUAL.md');
const worker = read('skills/openbacklot-shot-worker/SKILL.md');
const reviewer = read('skills/openbacklot-blind-reviewer/SKILL.md');

test('按需读取试拍等专题，默认流程不加载口播、剪辑等完整操作', () => {
  const references = [...workflow.matchAll(/path:"(workflow\/references\/[a-z-]+\.md)"/g)].map(match => match[1]);
  const topics = ['avatar', 'chat-edit', 'director', 'finishing', 'music-video', 'oral', 'score', 'trial'];
  assert.deepEqual([...new Set(references)].sort(), topics.map(name => 'workflow/references/' + name + '.md'));
  for (const path of references) {
    const topic = read('manual/' + path);
    assert.match(topic, /^# .+\n/);
    assert.ok(!workflow.includes(topic.trim()));
  }
  assert.ok(Buffer.byteLength(workflow) < 20_000);
});

test('短片与单图可独立处理，原单恢复与用户决定留有交接信息', () => {
  for (const doc of [worker, workflow]) {
    assert.doesNotMatch(doc, /(?:>=|≥)\s*5\s*镜/);
    assert.match(doc, /单图盲审/);
    assert.match(doc, /packet=true/);
  }
  assert.match(worker, /fork_turns="none"/);
  for (const key of ['generationId', 'jobId', 'askUser', 'handoffPreflight']) assert.ok(worker.includes(key));
});

test('审片字段与实际图片、视频检查项同步，避免探测字段或重复初检', () => {
  for (const doc of [reviewer, workflow]) {
    for (const key of Object.keys(playbook('asset').checks)) assert.ok(doc.includes('checks.' + key));
    for (const key of Object.keys(playbook('shot').checks)) assert.ok(doc.includes(key));
    for (const key of ['inspection', 'baseReviewId', 'machineOverrides']) assert.ok(doc.includes(key));
  }
});

test('已读标记区分导演总纲与创作偏好，盲审按需取总纲', () => {
  for (const doc of [workflow, read('skills/openbacklot-preferences/SKILL.md')]) {
    assert.match(doc, /knownDirectorKey=directorKey/);
    assert.match(doc, /knownPreferenceKey=preferenceKey/);
    assert.match(doc, /未读正文/);
  }
  assert.match(reviewer, /includeGuidelines=true/);
  assert.match(reviewer, /includeDetails=true/);
});
