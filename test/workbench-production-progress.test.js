import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { collectProjectStatus } from '../apps/service/project-status.js';

test('英文待办、进度摘要和筹备步骤使用同一种语言，保留用户内容与跳转数据', async t => {
  const catalog = readFileSync(new URL('../apps/workbench/locales/en.json', import.meta.url));
  for (const [key, value] of Object.entries({ document: { documentElement: {} },
    location: { protocol: 'http:', search: '?lang=en' }, fetch: async () => new Response(catalog) })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else delete globalThis[key]; });
  }
  const { localizedProgress } = await import('../apps/workbench/production-progress.js');
  const steps = [{ key: 'storyboard-3', label: '第 3 集分镜', status: 'blocked', detail: '前置步骤未完成', dependsOn: ['第 3 集剧本', '设定库'] }];
  const next = { key: steps[0].key, label: '查看第 3 集分镜', href: '#/p/test/board/3',
    message: '第 3 集分镜已派给 Agent，可在任务列表查看领取和交稿进度。' };
  const basePlan = { projectId: 'test', steps, next };
  const openPlanViews = ['补齐文字素材', '第 1 集漫剧制作', '第 2 集漫剧制作', '保留；原名'].map((title, id) =>
    ({ plan: { state: 'paused', id: String(id), title } }));
  const source = { ...basePlan, ...collectProjectStatus({ basePlan, openPlanViews,
    project: {}, content: { accepted: () => null }, tools: {} }) };
  const original = structuredClone(source);
  const view = localizedProgress(source);
  assert.deepEqual(source, original);
  assert.equal(view.next.href, next.href);
  assert.equal(view.blockers[0].planId, '0');
  assert.ok(view.summary.startsWith(view.blockers[0].summary));
  assert.match(view.summary, /1 more/);
  assert.match(view.blockers[3].summary, /保留；原名/);
  assert.match(view.blockers[0].detail, /resume/);
  for (const text of [view.summary, ...view.blockers.slice(0, 3).map(b => b.summary), view.next.message,
    view.next.label, view.steps[0].detail, view.steps[0].label, ...view.steps[0].dependsOn, view.missing[0].message]) {
    assert.ok(text);
    assert.doesNotMatch(text, /[\u3400-\u9fff]|undefined|\{\d+\}/);
  }
  const rejected = { scope: 'content', title: '第 1 集剧本', reason: 'rejected', summary: '第 1 集剧本上一稿已退回，待按意见重写', detail: '前置步骤未完成' };
  const shot = { scope: 'shot', reason: 'in_progress', summary: '第 2 集第 3 镜首帧生成中（任务 a-8）', jobId: 'a-8' };
  const two = localizedProgress({ blockers: [rejected, shot] });
  assert.equal(two.blockers[0].detail, rejected.detail);
  assert.equal(two.blockers[1].summary, 'Episode 2 · Shot 3 · First frame · Generating · a-8');
});
