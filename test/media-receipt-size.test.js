import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runInNewContext } from 'node:vm';
import { compactMcpBody as compact } from '../apps/service/mcp-compact.js';
import { tools } from '../apps/service/mcp.js';

test('Standalone and inline inspections share the same lean evidence without changing the original', () => {
  const media = { id: 'img', slot: 'asset/阿岚/portrait', path: '/images/portrait.png' };
  const inspection = {
    media, context: { directorGuidelines: {
      brief: '完整导演总纲'.repeat(800), forbiddenMoves: ['晃动'],
      characterDirection: [{ name: '阿岚', stance: '主角' }, { name: '路人' }]
    } },
    frames: [{ path: '/frames/0.png', time: 0, url: '/api/frame' }],
    perception: { selection: { route: { modelId: 'selected' }, alternatives: ['unused'] } },
    findings: [{ id: 'blocker', level: 'block' }], checklist: { image: '依据' },
    requiredAestheticScores: ['composition'], denseCoverage: { nextStart: 15 }
  };
  const original = structuredClone(inspection);
  const args = { compactFrames: true };
  const standalone = compact('inspect_review_media', args, inspection);
  const inline = compact('attach_media', args, { media: { id: 'img' }, inspection });
  for (const result of [standalone, inline.inspection]) {
    assert.deepEqual(result.context.directorGuidelines.characterDirection, [{ name: '阿岚', stance: '主角' }]);
    assert.deepEqual(result.context.directorGuidelines.forbiddenMoves, ['晃动']);
    assert.equal(result.frameDirectory, '/frames');
    assert.deepEqual(result.frames, [{ file: '0.png', time: 0 }]);
    assert.deepEqual(result.perception.selection, { route: { modelId: 'selected' } });
    for (const key of ['findings', 'checklist', 'requiredAestheticScores', 'denseCoverage']) assert.deepEqual(result[key], original[key]);
    assert.ok(JSON.stringify(result).length < JSON.stringify(original).length / 4);
  }
  assert.equal(inline.media.path, media.path);
  assert.equal(inline.inspection.media, undefined);
  assert.deepEqual(compact('inspect_review_media', {includeGuidelines:true}, inspection).context, original.context);
  assert.deepEqual(inspection, original);
});

test('Generation preference reuse is caller-scoped and leaves the actual request and authorization intact', () => {
  const body = { preferences: [{rule:'自然光'}], preferenceKey: 'new', request: {prompt:'完整请求'},
    route: {ok:true}, permission: { confirmed: false }, reserved:false, handoffPreflight: { files: ['a'] } };
  for (const args of [{}, {knownPreferenceKey:'old'}]) assert.deepEqual(compact('prepare_generation', args, body), body);
  const {preferences, ...rest} = body;
  assert.deepEqual(compact('prepare_generation', {knownPreferenceKey:'new'}, body), {...rest, preferencesUnchanged:true});
});

test('Media summaries keep outstanding jobs, current versions, failed evidence and exact detail opt-in', () => {
  const inputs = { planId: 'plan', preferences: ['重复偏好'.repeat(900)] };
  const generation = { id: 'g', inputs, state: 'unknown', jobId:'j', route: { server:'m' } };
  const review = { id:'r', outcome:'fail', checks:{ visual: { conclusion:'fail', evidence:'0s 画面异常' } } };
  const media = { id:'v', inputs, state:'candidate', current:false, reviews:[{id:'old'},review] };
  const uses = { portrait: {versions:[media], generations:[generation]} };
  for (const [scope, body] of [['asset',{assets:[{uses}]}],['episode',{shots:[{uses}]}],['shot',{uses}]]) {
    const result = compact('get_media', {scope}, body);
    const slot = (result.assets?.[0] ?? result.shots?.[0] ?? result).uses.portrait;
    assert.deepEqual(slot.generations[0], {...generation, inputs:{planId:'plan'}});
    assert.deepEqual(slot.versions[0].reviews, [review]);
    assert.equal(slot.versions[0].current, false);
    assert.equal(compact('get_media', {scope,includeDetails:true}, body), body);
  }
  for (const [tool, body] of [['record_generation',{generation}],['record_review',{media,review}],['attach_media',{media}]]) {
    assert.doesNotMatch(JSON.stringify(compact(tool, {}, body)), /重复偏好/);
    assert.equal(compact(tool,{includeDetails:true},body),body);
    assert.equal(tools.find(t => t.name === tool).inputSchema.properties.includeDetails.type,'boolean');
  }
});

test('High-frequency inspect, attach, prepare and production_plan payloads drop redundant fields while keeping opt-in details', () => {
  const imageInspection = {
    projectId: 'p1', fileLocation: 'service_host', kit: '2026-12-09.1', reviewTemplate: { verdict: 'pass' },
    media: { id: 'm1', slot: 'shot/E002/s1/first_frame', kind: 'image', path: '/proj/f1.png' },
    context: { kind: 'asset', directorGuidelines: { aspectRatio: '9:16', lightingStyle: '夕阳逆光'.repeat(80), brief: '长总纲' } },
    report: { duration: null, audio: null, video: { codec: 'png', width: 941, height: 1672, fps: 25, pixFmt: 'rgb24', colorSpace: 'gbr', duration: null } },
    findings: [], frames: [],
    perception: {
      operation: 'inspect', cacheKey: 'abc123', cachedHit: false, finding: null, compareFindingId: null, sameMediaSha256: false,
      selection: { mode: 'agent_auto', tier: 'fast', route: { modelId: 'm-fast' }, alternatives: ['m-alt'] },
      clocks: { excerptRange: [0, 0], sourceRange: [0, 0], timelineRange: [0, 0] },
      excerpt: { path: '/cache/img.png', mime: 'image/png', bytes: 12345 },
      budget: { limits: { maxObservationCalls: 64 }, used: { calls: 1, frames: 1 } }
    },
    checklist: { image: { title: '首帧' } }, machineRules: [{ id: 'M01' }]
  };
  const firstInspect = compact('inspect_review_media', { compactFrames: true }, imageInspection);
  assert.ok(firstInspect.guidelinesDigest);
  assert.equal(firstInspect.perception.cacheKey, undefined);
  assert.equal(firstInspect.perception.clocks, undefined);
  assert.equal(firstInspect.perception.excerpt, undefined);
  assert.deepEqual(firstInspect.perception.budget, { used: { calls: 1, frames: 1 } });
  assert.deepEqual(firstInspect.report, { video: { codec: 'png', width: 941, height: 1672 } });

  const secondInspect = compact('inspect_review_media', {
    compactFrames: true, knownGuidelinesDigest: firstInspect.guidelinesDigest, knownChecklistDigest: firstInspect.checklistDigest
  }, imageInspection);
  assert.equal(secondInspect.guidelinesUnchanged, true);
  assert.equal(secondInspect.context.directorGuidelines, undefined);
  assert.equal(secondInspect.checklistUnchanged, true);
  assert.equal(secondInspect.checklist, undefined);

  const attached = compact('attach_media', {
    inspect: true, compactFrames: true, knownGuidelinesDigest: firstInspect.guidelinesDigest, knownChecklistDigest: firstInspect.checklistDigest
  }, { projectId: 'p1', media: { id: 'm1', decision: null, usableRanges: [] }, inspection: imageInspection });
  assert.equal(attached.media.path, '/proj/f1.png');
  assert.equal(attached.media.decision, undefined);
  assert.equal(attached.media.usableRanges, undefined);
  assert.equal(attached.inspection.projectId, undefined);
  assert.equal(attached.inspection.fileLocation, undefined);
  assert.equal(attached.inspection.kit, undefined);
  assert.equal(attached.inspection.findings, undefined);
  assert.equal(attached.inspection.frames, undefined);

  const prep = {
    projectId: 'p1', use: 'first_frame', asset: null, budget: null, waiting: null,
    route: { ok: true, route: { modelId: 'gpt-image-2' }, model: { id: 'gpt-image-2', label: 'dup' }, call: { tool: 'media', steps: ['1'], ifMissing: 'x' } },
    request: { prompt: '画首帧' }
  };
  const slimPrep = compact('prepare_generation', { use: 'first_frame' }, prep);
  assert.equal(slimPrep.asset, undefined);
  assert.equal(slimPrep.route.model, undefined);
  assert.equal(slimPrep.route.call.steps, undefined);
  assert.equal(slimPrep.route.call.ifMissing, undefined);
  assert.deepEqual(compact('prepare_generation', { use: 'first_frame', includeDetails: true }, prep), prep);

  const planRaw = {
    projectId: 'p1',
    plan: { id: 'pl1', state: 'running', template: 'delivery', templateLabel: '整集托管出片', created: '2026-12-16', createdBy: 'agent:cindy', reason: null, maxCalls: null, spec: { episode: 2, motionComic: true, shotIds: ['s1', 's2'] } },
    steps: [
      { seq: 1, key: 'shot:s1', kind: 'shot', label: '第 1 镜', orders: 1, budget: { used: 1, limit: 5, remaining: 4 }, state: 'done', video: 'v1', videoBasis: 'accepted', pendingImages: 0 },
      { seq: 2, key: 'shot:s2', kind: 'shot', label: '第 2 镜', orders: 3, budget: { used: 3, limit: 5, remaining: 2 }, state: 'pending', pendingImages: 1 }
    ],
    motionComic: {
      routes: [
        { seq: 1, id: 's1', route: 'hero', reason: '长文案说明'.repeat(10), voiceId: null },
        { seq: 2, id: 's2', route: 'still', reason: '零调用说明'.repeat(10), motionPreset: 'auto', frameId: 'f2', voiceId: null }
      ],
      sheets: { pages: [{ page: 1, seqs: [1, 2], path: '/p.jpg' }], comparisons: [{ from: 1, to: 2, flags: [] }, { from: 2, to: 3, flags: ['lighting_change'] }] }
    },
    next: { action: 'generate', shot: 's2', instruction: '按首帧策略生成第 2 镜。' },
    status: { kind: 'waiting_claim', message: '第 2 镜 · 按首帧策略生成第 2 镜。' },
    guidance: { owner: 'agent', message: '准备第 2 镜。按首帧策略生成第 2 镜。', tool: 'prepare_generation' },
    runner: { mode: 'chat', available: true, enabled: false, taskId: null, error: null },
    events: [{ type: 'running', created: '2026-12-16' }]
  };
  const slimPlan = compact('production_plan', { action: 'status' }, planRaw);
  assert.equal(slimPlan.events, undefined);
  assert.equal(slimPlan.plan.created, undefined);
  assert.equal(slimPlan.plan.spec.shotIds, undefined);
  assert.deepEqual(slimPlan.steps, [
    { seq: 1, id: 's1', state: 'done', orders: 1, video: 'v1' },
    { seq: 2, id: 's2', state: 'pending', orders: 3, remaining: 2, pendingImages: 1 }
  ]);
  assert.deepEqual(slimPlan.motionComic.routes, [
    { seq: 1, id: 's1', route: 'hero' },
    { seq: 2, id: 's2', route: 'still', motionPreset: 'auto', frameId: 'f2' }
  ]);
  assert.deepEqual(slimPlan.motionComic.sheets.comparisons, [{ from: 2, to: 3, flags: ['lighting_change'] }]);
  assert.equal(slimPlan.next.instruction, undefined);
  assert.equal(slimPlan.status.message, undefined);
  assert.equal(slimPlan.status.kind, 'waiting_claim');
  assert.equal(compact('production_plan', { action: 'status', includeDetails: true }, planRaw), planRaw);
  assert.equal(tools.find(t => t.name === 'production_plan').inputSchema.properties.includeDetails.type, 'boolean');
  assert.equal(tools.find(t => t.name === 'inspect_review_media').inputSchema.properties.knownGuidelinesDigest.type, 'string');
});

test('Cindy plugin caches checklistDigest, guidelinesDigest and preferenceKey from compacted MCP text when structuredContent is raw', async () => {
  const mainSrc = fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8');
  let handler;
  const seenCalls = [];
  const ctx = {
    BroadcastChannel: class {},
    cindy: {
      onHostMessage(fn) { handler ??= fn; },
      async send() {},
      tasks: { capabilities: async () => ({}) },
      node: {
        async request({ params: { name, arguments: args } }) {
          if (!String(name).startsWith('_')) seenCalls.push({ name, args: { ...args } });
          if (name === 'inspect_review_media') {
            return {
              ok: true,
              result: {
                // Real MCP puts computed digests only in compacted content[0].text, not raw structuredContent.
                content: [{ type: 'text', text: JSON.stringify({ projectId: 'p1', checklistDigest: 'chk-1', guidelinesDigest: 'gdl-1' }) }],
                structuredContent: { projectId: 'p1', checklist: { visual: 'full' } }
              }
            };
          }
          if (name === 'prepare_generation') {
            return {
              ok: true,
              result: {
                content: [{ type: 'text', text: JSON.stringify({ projectId: 'p1', preferenceKey: 'pref-1' }) }],
                structuredContent: { projectId: 'p1', preferenceKey: 'pref-1' }
              }
            };
          }
          return { ok: true, result: { content: [{ type: 'text', text: '{}' }], structuredContent: {} } };
        }
      }
    }
  };
  runInNewContext(mainSrc, ctx);
  const sc = { session_id: 'sess-dedup', task_kind: 'chat' };
  await handler({ type: 'tool-call', callId: 'c1', tool: 'inspect_review_media', args: { projectId: 'p1', mediaId: 'm1', session_context: sc } });
  await handler({ type: 'tool-call', callId: 'c2', tool: 'inspect_review_media', args: { projectId: 'p1', mediaId: 'm2', session_context: sc } });
  assert.equal(seenCalls[1].args.knownChecklistDigest, 'chk-1');
  assert.equal(seenCalls[1].args.knownGuidelinesDigest, 'gdl-1');

  await handler({ type: 'tool-call', callId: 'c3', tool: 'prepare_generation', args: { projectId: 'p1', use: 'first_frame', session_context: sc } });
  await handler({ type: 'tool-call', callId: 'c4', tool: 'prepare_generation', args: { projectId: 'p1', use: 'first_frame', session_context: sc } });
  assert.equal(seenCalls[3].args.knownPreferenceKey, 'pref-1');
});

test('planDigest / creativeDigest / planMetaDigest 去重与总览槽位瘦身，且 Cindy 主会话超限时升级 critical 熔断', async () => {
  // 1) production_plan planDigest dedup
  const planBody = {
    projectId: 'p1',
    plan: { id: 'pl1', state: 'running', spec: { episode: 5 } },
    steps: [{ key: 'shot:s1', seq: 1, state: 'done', orders: 1 }, { key: 'shot:s2', seq: 2, state: 'pending', orders: 0 }],
    motionComic: { routes: [{ seq: 1, id: 's1', route: 'hero' }] },
    preShootChecks: { boardErrors: 0, audit: { pendingCount: 0, baseline: false, changes: [], needsViewingCount: 0 } },
    estimate: { minCalls: 1, maxCalls: 2 },
    next: { action: 'generate', shot: 's2' }
  };
  const p1 = compact('production_plan', { action: 'status', planId: 'pl1' }, planBody);
  assert.ok(p1.planDigest);
  assert.equal(p1.preShootChecks.audit.changes, undefined);
  const p2 = compact('production_plan', { action: 'status', planId: 'pl1', knownPlanDigest: p1.planDigest }, planBody);
  assert.equal(p2.planSnapshotUnchanged, true);
  assert.equal(p2.stepsSummary, '1/2');
  assert.equal(p2.steps, undefined);
  assert.equal(p2.motionComic, undefined);
  assert.equal(p2.preShootChecks, undefined);
  assert.equal(p2.estimate, undefined);

  // 2) prepare_generation creativeDigest dedup across shots in the same scene (cast may differ)
  const prep1 = compact('prepare_generation', { episode: 5, shot: 1 }, {
    projectId: 'p1',
    creativeContext: { scene: '教室', layout: '夕阳长描述'.repeat(30), sceneProps: '折扇长描述'.repeat(20), cast: [{ name: 'A' }, { name: 'B' }], action: '镜1动作' }
  });
  assert.ok(prep1.creativeDigest);
  const prep2 = compact('prepare_generation', { episode: 5, shot: 2, knownCreativeDigest: prep1.creativeDigest }, {
    projectId: 'p1',
    creativeContext: { scene: '教室', layout: '夕阳长描述'.repeat(30), sceneProps: '折扇长描述'.repeat(20), cast: [{ name: 'A' }], action: '镜2动作' }
  });
  assert.equal(prep2.creativeContext.sceneContextUnchanged, true);
  assert.equal(prep2.creativeContext.layout, undefined);
  assert.equal(prep2.creativeContext.sceneProps, undefined);
  assert.deepEqual(prep2.creativeContext.cast, [{ name: 'A' }]);
  assert.equal(prep2.creativeContext.action, '镜2动作');

  // 3) get_plan planMetaDigest dedup
  const gp1 = compact('get_plan', { includeSteps: false, resume: true }, {
    projectId: 'p1', acceptedRefs: { outline: 'r1' }, productionAudit: { ok: true }, authorization: { grants: [] }, next: { action: 'shoot' }
  });
  assert.ok(gp1.planMetaDigest);
  const gp2 = compact('get_plan', { includeSteps: false, resume: true, knownPlanMetaDigest: gp1.planMetaDigest }, {
    projectId: 'p1', acceptedRefs: { outline: 'r1' }, productionAudit: { ok: true }, authorization: { grants: [] }, next: { action: 'shoot' }
  });
  assert.equal(gp2.planMetaUnchanged, true);
  assert.equal(gp2.acceptedRefs, undefined);
  assert.equal(gp2.productionAudit, undefined);

  // 4) get_media(episode) overview trims superseded versions, settled orders and empty slots
  const epSlim = compact('get_media', { scope: 'episode', episode: 5 }, {
    projectId: 'p1', episode: 5,
    shots: [{
      id: 's1', seq: 1,
      uses: {
        video: {
          slot: 'shot/E005/s1/video', use: 'video', accepted: 'm2',
          versions: [
            { id: 'm1', number: 1, state: 'superseded', reviews: [{ outcome: 'fail', note: '旧版长意见' }] },
            { id: 'm2', number: 2, state: 'accepted', submitted: false, source: 'agent', decision: { verdict: 'accepted', note: '自动采纳' }, reviews: [{ outcome: 'pass', note: '长通过意见' }] }
          ],
          generations: [
            { id: 'g1', state: 'succeeded', inputs: { planId: 'pl1' } },
            { id: 'g2', state: 'submitted', jobId: 'j-live' }
          ]
        },
        voice: { slot: 'shot/E005/s1/voice', use: 'voice' }
      }
    }]
  });
  assert.equal(epSlim.shots[0].uses.voice, undefined);
  assert.equal(epSlim.shots[0].uses.video.hiddenVersions, 1);
  assert.deepEqual(epSlim.shots[0].uses.video.versions.map(v => v.id), ['m2']);
  assert.equal(epSlim.shots[0].uses.video.versions[0].reviews, undefined);
  assert.equal(epSlim.shots[0].uses.video.totalOrders, 2);
  assert.deepEqual(epSlim.shots[0].uses.video.generations.map(g => g.id), ['g2']);

  // 5) Cindy plugin auto-caches planDigest/creativeDigest and escalates MAIN_SESSION_BLOATED to critical
  const mainSrc = fs.readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8');
  let handler;
  const seenCalls = [], sent = [];
  runInNewContext(mainSrc, {
    BroadcastChannel: class {},
    cindy: {
      onHostMessage(fn) { handler ??= fn; },
      async send(m) { sent.push(m); },
      tasks: { capabilities: async () => ({}) },
      node: {
        async request({ params: { name, arguments: args } }) {
          if (!String(name).startsWith('_')) seenCalls.push({ name, args: { ...args } });
          if (name === 'production_plan') return { ok: true, result: { content: [{ type: 'text', text: JSON.stringify({ projectId: 'p1', planDigest: 'pd-1' }) }], structuredContent: { projectId: 'p1' } } };
          if (name === 'prepare_generation') return { ok: true, result: { content: [{ type: 'text', text: JSON.stringify({ projectId: 'p1', creativeDigest: 'cd-1' }) }], structuredContent: { projectId: 'p1' } } };
          return { ok: true, result: { content: [{ type: 'text', text: '{"ok":true}' }], structuredContent: { ok: true } } };
        }
      }
    }
  });
  const sc = { session_id: 'sess-crit', task_kind: 'chat' };
  await handler({ type: 'tool-call', callId: 'p1', tool: 'production_plan', args: { projectId: 'p1', planId: 'pl1', action: 'status', session_context: sc } });
  await handler({ type: 'tool-call', callId: 'p2', tool: 'production_plan', args: { projectId: 'p1', planId: 'pl1', action: 'status', session_context: sc } });
  assert.equal(seenCalls[1].args.knownPlanDigest, 'pd-1');
  for (let i = 0; i < 5; i++) {
    await handler({ type: 'tool-call', callId: 'g' + i, tool: 'prepare_generation', args: { projectId: 'p1', use: 'video', session_context: sc } });
  }
  assert.equal(seenCalls[3].args.knownCreativeDigest, 'cd-1');
  const lastBody = JSON.parse(sent.at(-1).result.content[0].text);
  assert.equal(lastBody.contextBudgetAlert?.level, 'critical');
  assert.equal(lastBody.contextBudgetAlert?.stopMainSessionLoop, true);
});
