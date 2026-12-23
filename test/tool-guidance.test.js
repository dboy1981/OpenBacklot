import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { enrichProductionNext } from '../apps/service/project-status.js';
import { receiptGuidance, errorGuidance } from '../apps/service/tool-guidance.js';

test('每个公开制作接口都给出负责人和下一步，本机诊断由 worker 直接返回', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../plugins/cindy/ghost.json', import.meta.url)));
  for (const { name } of manifest.tools.filter(t => t.name !== 'service_status')) {
    const hint = receiptGuidance(name, {}, { route: { ok: true }, next: '按当前步骤继续' });
    assert.ok(['agent','user','done'].includes(hint?.owner), name);
    assert.ok(hint.message?.trim(), name);
  }
});

test('中间稿、正式审核、未知订单、已暂停计划和已交付成片给出不同引导', () => {
  const guide = (name, result, args = {}) => receiptGuidance(name, args, result);
  assert.equal(guide('save_content', { checks: { errors: [] } }, { kind: 'storyboard' }).owner, 'agent');
  const decision = guide('complete_task', { resultCard: { projectTitle: '作品', title: '分镜', versionId: 'v3', state: 'candidate' } });
  assert.equal(decision.owner, 'user');
  assert.match(decision.button.send, /v3/);
  assert.match(guide('record_generation', { generation: { state: 'unknown', jobId: 'j21' } }).message, /j21/);
  assert.match(errorGuidance('RESULT_UNKNOWN').message, /原任务/);
  assert.equal(guide('production_plan', { plan: { state: 'paused' } }).owner, 'user');
  assert.equal(guide('compose_episode', { delivered: { upToDate: true } }, { action: 'status' }).owner, 'done');
  assert.equal(guide('compose_episode', { renders: [{ state: 'running' }] }, { action: 'status' }).tool, 'compose_episode');
});

test('候选素材从审片、送审到用户选择都绑定同一版，返修与在途订单分别处理', () => {
  const args = {projectId:'p',episode:2,shot:'s4'};
  const candidate = {id:'v4',kind:'image',state:'candidate'};
  const slot = {versions:[candidate],generations:[]};
  const step = () => receiptGuidance('get_media',{...args,scope:'shot'},{id:'s4',seq:4,shotOptions:{firstFrame:true},uses:{first_frame:slot}});
  assert.deepEqual(step().args,{projectId:'p',mediaId:'v4',evidence:'blind'});
  candidate.reviews = [{outcome:'pending'}];
  assert.deepEqual(step().args,{projectId:'p',mediaId:'v4',evidence:'followup'});
  candidate.reviews = [{outcome:'pass'}];
  assert.deepEqual(step().args,{projectId:'p',action:'submit_for_review',type:'media',versionId:'v4'});
  candidate.submitted = true;
  assert.match(step().button.send,/v4/);
  candidate.reviews = [{outcome:'fail'}];
  assert.deepEqual(step().args,{...args,use:'first_frame',repairMediaId:'v4'});
  slot.generations.push({id:'g4',jobId:'original',state:'unknown'});
  assert.equal(step().generationId,'g4');
  assert.match(step().message,/original/);
});

test('项目续作跳过已交付的集与已拍好的镜头，查进度只读，交付完成后收尾', async () => {
  const {productionNext} = await import('../apps/service/production-next.js');
  const steps=[1,2].map(episode=>({kind:'storyboard',status:'done',episode}));
  const shots=[{id:'A',uses:{video:{accepted:'a',versions:[{id:'a',current:true}]}}},{id:'B',seq:2,uses:{}}];
  let finished=false;
  const delivery={getDelivery:({episode})=>episode===1 || finished ? {delivered:{upToDate:true}} : {}};
  const media={
    getEpisodeMedia(args,scan) {assert.equal(scan,false);assert.equal(args.episode,2);return {shots};},
    getShotMedia(args,caller,scan) {assert.equal(scan,false);assert.equal(args.shot,'B');return {...shots[1],preparation:{owner:'agent',tool:'prepare_generation',message:'返修当前机位',args:{projectId:'p',asset:'院门',repairMediaId:'v1'}}};}
  };
  const resume=()=>productionNext('p',steps,media,delivery);
  assert.equal(resume().guidance.args.repairMediaId,'v1');
  assert.deepEqual(resume(),resume());
  finished=true;
  assert.equal(resume().action,'done');
});

test('审片后带回下一镜定位，制作单暂停和未授权镜头不自动预留',()=>{
  const args={projectId:'p'};
  const step={episode:2,nextShot:{id:'s002',seq:2}};
  const next=receiptGuidance('record_review',args,{autoAdopted:true,nextStep:step});
  assert.deepEqual(next.args,{projectId:'p',episode:2,shot:'s002',use:'next'});
  const plan={episode:3,planId:'original',planState:'paused',step:{state:'ready',shot:'s003',use:'video'}};
  const hint=()=>receiptGuidance('record_review',args,{autoAdopted:true,media:{inputs:{planId:plan.planId}},nextStep:plan});
  assert.equal(hint().tool,'production_plan');
  plan.planState='running';
  assert.equal(hint().args.episode,3);
  assert.equal(hint().args.planId,'original');
  plan.step.state='blocked';
  assert.equal(hint().tool,'production_plan');
});

test('MCP 瘦身裁剪 kickoff_apply 肥胖字段与默认 routing.agentModels，游标执行引导提示按批串行', async () => {
  const { compactMcpBody } = await import('../apps/service/mcp-compact.js');
  const rawRouting = {
    effective: { image: { ok: true }, video: { ok: true } },
    catalogs: { cindy: { image: { models: [{ id: 'm1' }] } } },
    mcpCatalogs: { mivo: [] },
    localEngines: { voice: [] },
    agentModels: [{ modelId: 'a1' }, { modelId: 'a2' }]
  };
  const slimmedRoute = compactMcpBody('manage_project', { action: 'routing' }, rawRouting);
  assert.equal(slimmedRoute.agentModels, undefined);
  assert.equal(slimmedRoute.catalogs, undefined);
  assert.equal(slimmedRoute.effective.image.ok, true);
  const fullRoute = compactMcpBody('manage_project', { action: 'routing', includeCatalogs: true }, rawRouting);
  assert.equal(fullRoute.agentModels.length, 2);

  const rawApply = {
    projectId: 'p1',
    policies: { kickoff: { completed: true, preset: 'one_click_auto' } },
    defaults: { duplicated: true },
    presets: [{ id: 'one_click_auto', policies: { huge: true } }],
    allowedMediaDirs: ['/a', '/b'],
    repair: { ffmpegReady: true, platform: 'darwin', recommendedCommands: ['brew install ffmpeg'] },
    routing: rawRouting,
    overview: { episodes: [] },
    createdPlan: { plan: { state: 'running' } }
  };
  const slimApply = compactMcpBody('manage_project', { action: 'kickoff_apply' }, rawApply);
  assert.equal(slimApply.presets, undefined);
  assert.equal(slimApply.defaults, undefined);
  assert.equal(slimApply.allowedMediaDirs, undefined);
  assert.equal(slimApply.repair, undefined);
  assert.equal(slimApply.routing.agentModels, undefined);
  assert.equal(slimApply.routing.catalogs, undefined);
  assert.equal(slimApply.routing.effective.image.ok, true);
  assert.equal(slimApply.policies.kickoff.completed, true);
  assert.equal(slimApply.createdPlan.plan.state, 'running');

  const rawApplyBrokenTool = { ...rawApply, repair: { ffmpegReady: false, platform: 'darwin' } };
  assert.equal(compactMcpBody('manage_project', { action: 'kickoff_apply' }, rawApplyBrokenTool).repair.ffmpegReady, false);

  const shotGuide = receiptGuidance('production_plan', { projectId: 'p1' }, {
    projectId: 'p1',
    plan: { id: 'pl1', state: 'running', spec: { episode: 1 } },
    next: { action: 'generate', episode: 1, shot: 's1', seq: 1, use: 'first_frame', instruction: '生成首帧' },
    runner: { mode: 'chat', enabled: false }
  });
  assert.match(shotGuide.message, /3–4 镜一组.*PLAN_CURSOR/);
});

test('纯剪辑回执主动暴露 effects_catalog、beats 与未配置转场/运镜/调色提示', () => {
  const editGuide = (result, cutPlan = { op: 'read' }) =>
    receiptGuidance('compose_episode', { projectId: 'p', episode: 1, action: 'edit', cutPlan }, { mode: 'edit', projectId: 'p', revision: 2, ...result });

  const cat = editGuide({ catalog: { transitions: {} } }, { op: 'effects_catalog' });
  assert.equal(cat.owner, 'agent');
  assert.match(cat.message, /transitionIn/);
  assert.match(cat.message, /patch/);

  const beats = editGuide({ beats: { bpm: 120 } }, { op: 'beats' });
  assert.equal(beats.owner, 'agent');
  assert.match(beats.message, /beat_sync/);

  const unstyledBrief = editGuide({
    brief: true,
    clipCount: 3,
    styling: { grade: 'none', transitions: 0, cameraMotions: 0, speedCurves: 0, vfx: 0, staticImagesWithoutMotion: 2 }
  }, { op: 'read', brief: true });
  assert.equal(unstyledBrief.owner, 'done');
  assert.match(unstyledBrief.message, /effects_catalog/);
  assert.match(unstyledBrief.message, /ken_burns/);

  const styledBrief = editGuide({
    brief: true,
    clipCount: 3,
    styling: { grade: 'teal_orange', transitions: 2, cameraMotions: 1, speedCurves: 0, vfx: 0 }
  }, { op: 'read', brief: true });
  assert.equal(styledBrief.owner, 'done');
  assert.doesNotMatch(styledBrief.message, /尚未配置/);

  const unstyledPlan = editGuide({
    plan: { clips: [{ id: 'a' }, { id: 'b' }], grade: 'none' },
    assets: [{ id: 'a', kind: 'image' }, { id: 'b', kind: 'video' }]
  }, { op: 'import' });
  assert.equal(unstyledPlan.owner, 'agent');
  assert.match(unstyledPlan.message, /effects_catalog/);
  assert.match(unstyledPlan.message, /ken_burns/);
});

test('续作只在没有可用初检文件时给出取证调用，补证与盲审分开', () => {
  const plan = {state:'running', id:'plan', spec:{episode:1}};
  const guide = next => receiptGuidance('production_plan',{projectId:'p'},{
    plan, status:{kind:'waiting_claim'}, next:{action:'review', mediaId:'m', instruction:'核对本版', ...next}
  });
  const inspectionFile = '/local/inspection.json';
  assert.equal(guide({inspectionFile}).tool, undefined);
  const resumed = enrichProductionNext('p',{plan, status:{kind:'waiting_claim'},
    next:{action:'review',mediaId:'m',instruction:'核对本版',inspectionFile,evidence:'blind',auditorIsolation:true}});
  assert.equal(resumed.inspectionFile,inspectionFile);
  assert.equal(resumed.mediaId,'m');
  assert.equal(resumed.auditorIsolation,true);
  assert.equal(resumed.guidance.tool,undefined);
  for (const evidence of ['blind','followup']) {
    assert.equal(guide({evidence}).tool,'inspect_review_media');
    assert.deepEqual(guide({evidence}).args,{projectId:'p',mediaId:'m',evidence});
  }
});
