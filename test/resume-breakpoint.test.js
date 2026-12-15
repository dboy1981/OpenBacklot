import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { openWorkspace } from '../apps/service/workspace.js';
import { writingGuide } from '../packages/production/guides.js';

async function setup(t, name, { staleReserveMs = 600_000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `openbacklot-resume-${name}-`));
  const home = path.join(dir, 'home');
  let clock = Date.parse('2026-12-06T10:00:00.000Z');
  let svc = await startService({ home, port: 0, pollMs: 100, presenceMs: 60_000, now: () => clock, staleReserveMs });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const ws = openWorkspace(home);
  const cindyToken = ws.addHost('cindy');
  const codexToken = ws.addHost('codex');

  const callAs = token => async (toolName, args = {}) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: args } })
    });
    const body = await res.json();
    const textBody = body.result?.content?.[0]?.text ? JSON.parse(body.result.content[0].text) : null;
    if (body.result?.isError) return { ok: false, error: body.result.structuredContent?.error, data: body.result.structuredContent, llm: textBody };
    return { ok: true, data: body.result.structuredContent, llm: textBody };
  };

  const agent = callAs(cindyToken);
  const codex = callAs(codexToken);

  const ticket = await (await fetch(svc.url + '/api/tickets', {
    method: 'POST', headers: { authorization: 'Bearer ' + svc.adminKey }, body: '{}'
  })).json();
  const cookie = (await fetch(ticket.url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const res = await fetch(svc.url + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json() };
  };

  return {
    dir, home,
    get svc() { return svc; },
    advance: ms => { clock += ms; },
    async restart() {
      await svc.close();
      svc = await startService({ home, port: 0, pollMs: 100, presenceMs: 60_000, now: () => clock, staleReserveMs });
    },
    agent, codex, web
  };
}

const makeOutline = () => {
  const ex = writingGuide('outline').example;
  return { ...ex, episodes: [ex.episodes[0]] };
};

const makeAssets = () => ([
  { type: 'style', name: '写实电影', description: '冷调雨夜写实风格' },
  { type: 'character', name: '林晚', description: '女主人公，黑风衣短发，眼神坚毅', appearance: '黑风衣短发，眼神坚毅' },
  { type: 'character', name: '周沉', description: '男配角，深灰西装', appearance: '深灰西装' },
  { type: 'character', name: '路人甲', description: '站台路人，不需要在第一镜出现', appearance: '深蓝雨衣' },
  { type: 'scene', name: '雨夜站台', description: '老式电车站台，湿滑石板地', views: [{ name: '正打', description: '正面站台视角' }] },
  { type: 'scene', name: '废弃仓库', description: '第二场才用的场景', views: [{ name: '全景', description: '仓库内部' }] }
]);

const makeStoryboard = () => ({
  shots: [
    {
      seq: 1, duration: 5, framing: '中景', scene: '雨夜站台',
      characters: ['林晚'], camera: '固定镜头',
      action: '林晚站在站台灯下抬手看表。',
      line: '车怎么还没来？', speaker: '林晚', speech_mode: 'onscreen',
      image_prompt: '雨夜站台，路灯下的林晚。',
      video_prompt: '雨夜站台，林晚站在路灯下抬手看表，说道：{车怎么还没来？}'
    },
    {
      seq: 2, duration: 5, framing: '近景', scene: '雨夜站台',
      characters: ['林晚', '周沉'], camera: '慢推',
      action: '周沉走近林晚递出车票。',
      line: '这班车昨天就停运了。', speaker: '周沉', speech_mode: 'onscreen',
      image_prompt: '雨夜站台，周沉面向林晚。',
      video_prompt: '周沉走向林晚递出车票，说道：{这班车昨天就停运了。}'
    }
  ]
});

test('断点续拍闭环：list_projects 排序摘要、get_plan(resume) 单次切片与定稿指纹去重、跨会话抢占与重启预留秒释放', async t => {
  const ctx = await setup(t, 'e2e');
  const { dir, agent, codex, web } = ctx;

  // 创建两部作品，A 更早，B 更晚活跃
  const pA = (await agent('manage_project', { action: 'create',  path: path.join(dir, '作品A'), title: '作品A' })).data.projectId;
  ctx.advance(1000);
  const pB = (await agent('manage_project', { action: 'create',  path: path.join(dir, '作品B'), title: '作品B' })).data.projectId;

  // 配置宿主能力并导入原稿、写入并采纳定稿内容（使用合并后的 29 工具）
  await agent('report_host', {
    host: 'cindy', executionLocation: 'local', sessionId: 'sess-1',
    mediaInput: ['text', 'image', 'video', 'audio'], mediaOutput: ['text', 'image', 'video', 'audio'],
    supports: { sessionClaim: true, autoClaim: true, query: true, cancel: true },
    catalog: {
      image: [{ id: 'img-1', providerId: 'mivo', name: 'Img', location: 'local' }],
      video: [{ id: 'vid-1', providerId: 'mivo', name: 'Vid', location: 'local' }]
    }
  });
  await web('/api/routing', { scope: 'project', projectId: pB, capability: 'image', value: { method: 'host-model', host: 'cindy', modelId: 'img-1', providerId: 'mivo' } });
  await web('/api/routing', { scope: 'project', projectId: pB, capability: 'video', value: { method: 'host-model', host: 'cindy', modelId: 'vid-1', providerId: 'mivo' } });
  await agent('manage_project', {
    projectId: pB, action: 'kickoff_apply', preset: 'managed_fast',
    grantEffectiveDefaults: true, clearManualReview: true,
    userConfirmation: '允许出图出片和本机审片', operationId: 'ko-pB'
  });

  const orig = await agent('manage_project', { action: 'originals', subAction: 'import', projectId: pB, name: '来稿.txt', text: '第一集\n林晚：车怎么还没来？\n周沉：这班车昨天就停运了。' });
  assert.equal(orig.ok, true, JSON.stringify(orig));

  const outRes = await agent('save_content', { projectId: pB, kind: 'outline', value: makeOutline(), expectedBase: null, operationId: 'out-1' });
  assert.equal(outRes.ok, true);
  await web(`/api/projects/${pB}/revisions/${outRes.data.id}/approve`, { expectedCurrent: null, operationId: 'app-out' });

  const assetsRes = await agent('save_content', { projectId: pB, kind: 'assets', value: makeAssets(), expectedBase: null, operationId: 'ass-1' });
  assert.equal(assetsRes.ok, true, JSON.stringify(assetsRes));
  await web(`/api/projects/${pB}/revisions/${assetsRes.data.id}/approve`, { expectedCurrent: null, operationId: 'app-ass' });

  const epRes = await agent('save_content', { projectId: pB, kind: 'episode', episode: 1, text: '第一集\n林晚：车怎么还没来？\n周沉：这班车昨天就停运了。', expectedBase: null, operationId: 'ep-1' });
  assert.equal(epRes.ok, true, JSON.stringify(epRes));
  await web(`/api/projects/${pB}/revisions/${epRes.data.id}/approve`, { expectedCurrent: null, operationId: 'app-ep' });

  const sbRes = await agent('save_content', { projectId: pB, kind: 'storyboard', episode: 1, value: makeStoryboard(), expectedBase: null, operationId: 'sb-1' });
  assert.equal(sbRes.ok, true, JSON.stringify(sbRes));
  await web(`/api/projects/${pB}/revisions/${sbRes.data.id}/approve`, { expectedCurrent: null, operationId: 'app-sb' });

  // 局部编辑工具 edit_storyboard 测试
  const patched = await agent('edit_storyboard', { projectId: pB, action: 'patch', episode: 1, seq: 1, patch: { duration: 6 }, expectedBase: sbRes.data.id, operationId: 'patch-1' });
  assert.equal(patched.ok, true);
  await web(`/api/projects/${pB}/revisions/${patched.data.id}/approve`, { expectedCurrent: sbRes.data.id, operationId: 'app-sb2' });

  // 定稿指纹去重：knownRevisionId 匹配时不回传全文
  const skipped = await agent('get_content', { projectId: pB, kind: 'outline', knownRevisionId: outRes.data.id });
  assert.equal(skipped.data.unchanged, true);
  assert.equal(skipped.data.locked, true);
  assert.equal(skipped.data.accepted, undefined);

  // slice 模式只返回指定设定
  const slicedAssets = await agent('get_content', { projectId: pB, kind: 'assets', mode: 'slice', assetNames: ['林晚'] });
  assert.equal(slicedAssets.data.accepted.value.some(a => a.name === '林晚'), true);
  assert.equal(slicedAssets.data.accepted.value.some(a => a.name === '路人甲'), false);

  // 给「林晚」与「雨夜站台」挂本地图使第 1 镜满足前置，预留第 1 镜视频但不提交 jobId
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64').toString('base64');
  for (const [idx, asset] of ['林晚', '雨夜站台'].entries()) {
    const att = await agent('attach_media', { projectId: pB, asset, use: 'portrait', base64: png, filename: `asset-${idx}.png`, operationId: `att-${idx}` });
    assert.equal(att.ok, true, JSON.stringify(att));
    await web(`/api/projects/${pB}/media/${att.data.media.id}/decide`, { verdict: 'approve', expectedCurrent: null, operationId: `dec-${idx}` });
  }

  // 启动制作计划并预留第 1 镜
  const planProp = await agent('production_plan', { projectId: pB, action: 'propose', template: 'delivery', episode: 1 });
  assert.equal(planProp.ok, true, JSON.stringify(planProp));
  const planId = planProp.data.plan.id;
  await web(`/api/projects/${pB}/plans/${planId}/control`, { action: 'start', runner: 'manual' });
  const res1 = await agent('record_generation', { projectId: pB, planId, episode: 1, shot: 1, use: 'video', action: 'reserve', operationId: 'res-shot-1' });
  assert.equal(res1.ok, true, JSON.stringify(res1));

  // 记录手动断点备忘
  ctx.advance(2000);
  const cpSet = await agent('manage_project', { projectId: pB, action: 'set_checkpoint', episode: 1, shot: 1, planId, note: '第 1 镜刚预留等待确认', summary: '第 1 集 第 1 镜 video 预留中' });
  assert.equal(cpSet.ok, true);

  // 1. list_projects 按 lastActiveAt 降序并带出 checkpointSummary 与 activePlan
  const listRes = await agent('manage_project', { action: 'list' });
  const items = Array.isArray(listRes.data) ? listRes.data : listRes.data.items;
  assert.equal(items[0].projectId, pB);
  assert.equal(items[0].checkpointSummary, '第 1 集 第 1 镜 video 预留中');
  assert.equal(items[0].activePlan.id, planId);

  // 2. 模拟新开聊天窗口（更换 sessionId）或服务重启，无需等 10 分钟即可识别 interrupted_reserved
  await ctx.restart();
  await agent('report_host', {
    host: 'cindy', executionLocation: 'local', sessionId: 'sess-2',
    supports: { sessionClaim: true, autoClaim: true, query: true, cancel: true }
  });

  // 同一 operationId 重试 reserve 不因 runtimeMeta(bootId/sessionId) 触发 OPERATION_REUSED
  const idempotentRetry = await agent('record_generation', { projectId: pB, planId, episode: 1, shot: 1, use: 'video', action: 'reserve', operationId: 'res-shot-1' });
  assert.equal(idempotentRetry.ok, true);
  assert.equal(idempotentRetry.data.generation.id, res1.data.generation.id);

  // 3. 新窗口一键调用 get_plan(resume=true, knownRevisions=[assetsRes.data.id])
  const resumePlan = await agent('get_plan', { projectId: pB, resume: true, includeOverview: true, knownRevisions: [assetsRes.data.id] });
  assert.equal(resumePlan.ok, true);
  assert.equal(resumePlan.data.checkpoint.handoffNote, '第 1 镜刚预留等待确认');
  assert.ok(resumePlan.data.acceptedRefs.outline.revisionId === outRes.data.id);
  assert.equal(resumePlan.data.acceptedRefs.outline.episodes, 1);
  assert.equal(resumePlan.data.reconcileQueue.some(x => x.kind === 'generation' && x.status === 'interrupted_reserved' && x.generationId === res1.data.generation.id), true);
  assert.equal(resumePlan.data.shotContext.shot.seq, 1);
  assert.equal(resumePlan.data.shotContext.assets.unchanged, true);

  // 不传 knownRevisions 时，shotContext.assets 只包含第 1 镜相关的 林晚 和 雨夜站台，不含无关的 路人甲 / 废弃仓库
  const resumeFullSlice = await agent('get_plan', { projectId: pB, resume: true });
  const sliceNames = resumeFullSlice.data.shotContext.assets.map(a => a.name);
  assert.ok(sliceNames.includes('林晚') && sliceNames.includes('雨夜站台'));
  assert.equal(sliceNames.includes('路人甲'), false);
  assert.equal(sliceNames.includes('废弃仓库'), false);

  const brief = {projectId:pB,resume:true,includeSteps:false};
  const firstBrief = (await agent('get_plan',brief)).data;
  assert.ok(firstBrief.shotContextKey);
  brief.knownShotContext = firstBrief.shotContextKey;
  const same = (await agent('get_plan',brief)).data;
  assert.equal(same.shotContext.unchanged,true);
  assert.deepEqual(same.reconcileQueue,firstBrief.reconcileQueue);
  assert.deepEqual(same.authorization,firstBrief.authorization);
  assert.ok((await agent('get_plan',{...brief,includeSteps:true})).data.shotContext.assets);

  // 释放中断的预留并验证 get_media(scope="shot")
  const rel = await agent('record_generation', { projectId: pB, generationId: res1.data.generation.id, action: 'release', operationId: 'rel-1' });
  assert.equal(rel.ok, true);
  const released = (await agent('get_plan',brief)).data;
  assert.ok(!released.reconcileQueue?.some(x=>x.generationId === res1.data.generation.id));
  assert.ok(!released.shotContext?.unchanged);
  const mediaShot = await agent('get_media', { projectId: pB, scope: 'shot', episode: 1, shot: 1 });
  assert.equal(mediaShot.data.shot.seq, 1);

  // 4. 跨会话任务接管与 knownRevisions 省 Token
  const tRes = await web(`/api/projects/${pB}/tasks`, { kind: 'episode', episode: 1, instructions: '微调台词' });
  const c1 = await agent('manage_tasks', { action: 'claim', projectId: pB, taskId: tRes.data.id });
  assert.equal(c1.ok, true);
  // 未传 takeover 时另一宿主 codex 被拒
  const cBlocked = await codex('manage_tasks', { action: 'claim', projectId: pB, taskId: tRes.data.id });
  assert.equal(cBlocked.ok, false);
  assert.equal(cBlocked.error.code, 'TASK_TAKEN');
  // 传 takeover: true + knownRevisions 成功接管且定稿不再重发全文
  const cTake = await codex('manage_tasks', {
    action: 'claim', projectId: pB, taskId: tRes.data.id, takeover: true,
    knownRevisions: [outRes.data.id, assetsRes.data.id, orig.data.revisionId]
  });
  assert.equal(cTake.ok, true);
  assert.equal(cTake.data.context.related.outline.unchanged, true);
  assert.equal(cTake.data.context.related.assets.unchanged, true);
  assert.equal(cTake.data.context.originals[0].unchanged, true);
  assert.equal(cTake.data.context.originals[0].content, undefined);
});

test('跨窗口卡片重现：complete_task(reissue=true) 清除陈旧卡锁，允许新窗口重新展示待审卡片', async t => {
  const { runInNewContext } = await import('node:vm');
  const mainCode = fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8');
  let handler = null;
  const sent = [];
  let forwardCalls = 0;

  runInNewContext(mainCode, {
    BroadcastChannel: class { constructor() { this.onmessage = null; } postMessage() {} },
    Date, Math, Promise, Map, Set, JSON, Error, String, Object, Array,
    console: { warn() {} },
    cindy: {
      node: {
        async request({ params }) {
          if (params.name === '_result_action') {
            return { ok: true, result: { structuredContent: { card: { state: 'candidate', projectId: 'p1', versionId: 'v1', title: '分镜' }, cardKey: 'ck-1' } } };
          }
          forwardCalls++;
          return {
            ok: true,
            result: {
              _meta: { cardKey: 'ck-1' },
              structuredContent: {
                resultCard: { projectId: 'p1', projectTitle: '剧', versionId: 'v1', type: 'content', title: '第1集分镜', state: 'candidate', text: '内容' },
                guidance: { owner: 'user', message: '请审核' }
              }
            }
          };
        }
      },
      async send(msg) { sent.push(msg); },
      onHostMessage(fn) { if (!handler) handler = fn; }
    }
  });

  // 1. 旧窗口弹出一张卡
  await handler({ type: 'tool-call', callId: 'old-win', tool: 'complete_task', args: { projectId: 'p1', action: 'submit_for_review', type: 'content', versionId: 'v1' } });
  assert.equal(sent[0].ok, true);
  assert.equal(forwardCalls, 1);

  // 2. 同轮未传 reissue 被拦截
  await handler({ type: 'tool-call', callId: 'dup-blocked', tool: 'complete_task', args: { projectId: 'p1', action: 'submit_for_review', type: 'content', versionId: 'v1' } });
  assert.equal(sent[1].ok, false);
  assert.equal(sent[1].errorCode, 'CARD_QUEUE_ACTIVE');

  // 3. 新聊天窗口传 reissue=true 允许重现待审卡
  await handler({ type: 'tool-call', callId: 'new-win', tool: 'complete_task', args: { projectId: 'p1', action: 'submit_for_review', type: 'content', versionId: 'v1', reissue: true } });
  assert.equal(sent[2].ok, true);
  assert.equal(forwardCalls, 2);
});

test('projectSettingsTab 正常渲染并支持 policyToggle 切换服装锁定', async () => {
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  const el = tag => ({
    tagName: tag.toUpperCase(),
    children: [],
    listeners: new Map(),
    attrs: {},
    checked: false,
    disabled: false,
    value: '',
    textContent: '',
    append(...kids) {
      for (const k of kids) {
        if (typeof k === 'string') continue;
        this.children.push(k);
        if (tag === 'select' && k?.tagName === 'OPTION' && k.selected) this.value = k.value ?? '';
      }
    },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(ev, fn) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, []);
      this.listeners.get(ev).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of this.listeners.get(ev.type) ?? []) fn(ev);
    }
  });
  globalThis.document = {
    createElement: el,
    createElementNS: (_, tag) => el(tag),
    querySelector: sel => sel === '#toast' ? el('div') : null
  };
  const posts = [];
  globalThis.fetch = async (url, init = {}) => {
    if (init.method === 'POST') posts.push({ url, body: JSON.parse(init.body) });
    if (url.startsWith('/api/routing')) {
      return {
        ok: true,
        json: async () => ({
          projectId: 'p1', hosts: [], hostsOnline: [], catalogs: {}, grants: [],
          fallback: { value: null }, effective: {}, project: {}, workspace: {},
          shotOptions: {}, automationOptions: {}, autonomy: {},
          policies: { planDefaults: { mediaStylePreset: { medium: '', costumeLock: false } } }
        })
      };
    }
    if (url.endsWith('/preferences')) return { ok: true, json: async () => ({ items: [], stages: {} }) };
    if (url.endsWith('/preferences/suggestions')) return { ok: true, json: async () => ({ items: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  };
  try {
    const { S } = await import('../apps/workbench/dom.js');
    S.project = { projectId: 'p1', title: '测试项目', path: '/tmp/p1' };
    const { projectSettingsTab } = await import('../apps/workbench/settings-view.js');
    const root = await projectSettingsTab();
    const boxes = [];
    const walk = n => {
      if (n?.tagName === 'INPUT' && (n.type === 'checkbox' || n.attrs?.type === 'checkbox')) boxes.push(n);
      for (const c of n?.children ?? []) walk(c);
    };
    walk(root);
    // 第 1 个是档位区的「只用本地素材，不外发」开关，其后是原有的 4 个细项开关
    assert.equal(boxes.length, 5);
    boxes[1].checked = true;
    boxes[1].dispatchEvent({ type: 'change' });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(posts.length, 1);
    assert.equal(posts[0].url, '/api/projects/p1/policies');
    assert.deepEqual(posts[0].body, { planDefaults: { mediaStylePreset: { costumeLock: true } } });
    boxes[0].checked = true;
    boxes[0].dispatchEvent({ type: 'change' });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(posts.at(-1).url, '/api/projects/p1/kickoff');
    assert.deepEqual(posts.at(-1).body, { localOnly: true });
  } finally {
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
  }
});
