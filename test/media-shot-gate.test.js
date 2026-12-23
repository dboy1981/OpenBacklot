import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compactMcpBody } from '../apps/service/mcp-compact.js';
import { receiptGuidance } from '../apps/service/tool-guidance.js';
import { openWorkspace } from '../apps/service/workspace.js';
import { createUseCases } from '../apps/service/usecases.js';

const user = { kind: 'user', actor: 'user:web', canApprove: true };
const agent = { kind: 'host', actor: 'agent:cindy', canApprove: false };
const quiet = {
  scene: '院中', characters: [], action: '风吹树叶',
  image_prompt: '中景，树叶在阳光里摇动。', video_prompt: '树叶轻轻摇动。没有台词。'
};
const contact = {
  scene: '茶室', characters: ['林夏', '顾沉'], action: '林夏抓住顾沉的手腕。',
  image_prompt: '中景，林夏和顾沉站在桌前。',
  video_prompt: '林夏站在桌边，左手抓住顾沉的右手。顾沉停下脚步。没有台词。'
};

function setup(t, entries, waiveChecks = false) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-shot-gate-')));
  const workspace = openWorkspace(path.join(dir, 'ws'));
  const svc = createUseCases(workspace);
  t.after(() => {
    svc.close();
    workspace.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { projectId } = svc.createProject({ path: path.join(dir, 'work'), title: '逐镜检查' }, user);
  svc.setRouting({ scope: 'project', projectId, capability: 'video',
    value: { method: 'agent-mcp', server: 'test-media', modelHint: 'test-model' } }, user);
  svc.setGrant({ projectId, capability: 'video', provider: 'mcp:test-media', allowed: true }, user);
  svc.setPolicies({ projectId, policies: {
    planDefaults: { enforceTextGate: true }, assetPrepPolicy: { missingRefMode: 'text_fallback' }
  } }, user);
  const shots = entries.map((entry, i) => ({
    seq: i + 1, framing: '中景', camera: '固定', duration: 4,
    first_frame_source: 'independent', first_frame_reason: '独立场景', ...entry
  }));
  const board = svc.saveContent({ projectId, episode: 1, kind: 'storyboard', value: { shots } }, agent);
  svc.approveVersion({
    projectId, type: 'content', versionId: board.id, expectedCurrent: null,
    waiveChecks, userConfirmation: waiveChecks ? '采纳并跳过该版文字检查' : '采纳这版分镜', operationId: 'approve'
  }, agent);
  const address = { projectId, episode: 1, use: 'video' };
  const prepare = (shot, options = {}) => svc.prepareGeneration({ ...address, shot, ...options }, agent);
  const reserve = (shot, options = {}) => svc.recordGeneration({
    ...address, action: 'reserve', shot, operationId: 'reserve-' + shot, ...options
  }, agent);
  return { svc, projectId, prepare, reserve, board };
}

test('普通镜后出现接触镜时，准备和预留须核对本镜，提交核对后可以预留', t => {
  const { svc, projectId, prepare, reserve, board } = setup(t, [quiet, contact]);
  const prep = prepare(board.value.shots[1].id, { autoReserve: true, operationId: 'auto-blocked' });
  assert.equal(prep.reserved, false);
  assert.equal(prep.reserveError, undefined);
  assert.equal(prep.gateRequired?.seq, 2);
  assert.equal(prep.gateRequired.enforced, true);
  assert.match(prep.next, /inspect_stage/);
  const args = prep.gateRequired.args;
  assert.deepEqual(args, { projectId, kind: 'gate', episode: 1, seq: 2, revisionId: board.id });
  assert.throws(() => reserve(2), err =>
    err.code === 'CONFLICT' && err.details?.gateRequired?.args?.revisionId === board.id
    && err.details.gateRequired.seq === 2);
  const preview = svc.inspectStage(args, agent);
  const gateChecks = Object.fromEntries(preview.checks.map(c => [c.id, c.mayAnswerNa
    ? { result: 'na', seen: '独立场景，不承接前镜' }
    : { result: 'pass', seen: '已核对两人站位和动作方向' }]));
  assert.equal(svc.inspectStage({ ...args, fingerprint: preview.fingerprint, gateChecks }, agent).verdict, 'pass');
  assert.equal(prepare(2).gateRequired, undefined);
  const result = reserve(2).generation;
  assert.equal(result.state, 'reserved');
  assert.equal(result.inputs.seq, 2);
});

test('前一镜待核对不影响后一镜独立空镜', t => {
  const { prepare, reserve } = setup(t, [contact, quiet]);
  assert.equal(prepare(1).gateRequired.seq, 1);
  assert.equal(prepare(2).gateRequired, undefined);
  assert.equal(reserve(2).generation.state, 'reserved');
});

test('制作单放行的分镜可通过严格文字关预留，豁免不延续到下一版', t => {
  const { svc, projectId, prepare, reserve, board } = setup(t, [contact], true);
  const { plan } = svc.proposePlan({ projectId, template: 'delivery', episode: 1 }, agent);
  const started = svc.controlPlan({ projectId, planId: plan.id, action: 'start' }, user);
  assert.equal(started.next?.action, 'generate', JSON.stringify(started.status));
  assert.equal(prepare(1, { planId: plan.id }).gateRequired, undefined);
  const result = reserve(1, { planId: plan.id }).generation;
  assert.equal(result.state, 'reserved');
  assert.equal(result.inputs.storyboardRevision, board.id);
  svc.recordGeneration({ projectId, action: 'release', generationId: result.id, operationId: 'release' }, agent);
  const original = svc.getContent({ projectId, kind: 'storyboard', episode: 1 }).accepted.value;
  const changed = svc.saveContent({ projectId, episode: 1, kind: 'storyboard', expectedBase: board.id,
    value: { shots: [{ ...original.shots[0], action: '林夏抓住顾沉的手腕，不许他离开。' }] } }, agent);
  svc.approveRevision({ projectId, revisionId: changed.id, expectedCurrent: board.id }, user);
  assert.equal(prepare(1, { planId: plan.id }).gateRequired?.args.revisionId, changed.id);
  assert.throws(() => reserve(1, { planId: plan.id, operationId: 'reserve-changed' }), { code: 'CONFLICT' });
});

test('运行中省略制作单编号也要按镜号预留，重试同一操作只计一次', t => {
  const { svc, projectId, reserve } = setup(t, [quiet, { ...quiet, scene: '山口' }]);
  const { plan } = svc.proposePlan({ projectId, template: 'shots', episode: 1, fromSeq: 1, throughSeq: 2 }, agent);
  svc.controlPlan({ projectId, planId: plan.id, action: 'start' }, user);
  assert.throws(() => reserve(2), { code: 'PLAN_CURSOR' });
  const first = reserve(1);
  assert.equal(first.attachedPlan?.id, plan.id);
  assert.equal(reserve(1).generation.id, first.generation.id);
  assert.equal(svc.planStatus({ projectId, planId: plan.id }).used.initial, 1);
});

test('托管准备和预留跟随最新合格候选，跳过同镜号的错误新稿', t => {
  const { svc, projectId, prepare, reserve, board } = setup(t, [quiet]);
  const library = svc.saveContent({ projectId, kind: 'assets', value: [
    { type: 'style', name: '画风', description: '写实清晨' },
    { type: 'character', name: '顾沉', appearance: '深蓝长衫' },
    { type: 'scene', name: '院中', description: '阳光透过树叶，斑驳落在石地面。' }
  ] }, agent);
  svc.approveRevision({ projectId, revisionId: library.id }, user);
  const { plan } = svc.proposePlan({ projectId, template: 'delivery', episode: 1 }, agent);
  const planId = plan.id;
  svc.controlPlan({ projectId, planId, action: 'start' }, user);
  const revise = (base, patch) => svc.saveContent({
    projectId, kind: 'storyboard', episode: 1, expectedBase: base.id,
    value: { shots: [{ ...board.value.shots[0], ...patch }] }
  }, agent);
  const clean = revise(board, { video_prompt: '树叶在清风中飘过。没有台词。' });
  assert.equal(clean.checks.errors.length, 0);
  const invalid = revise(clean, { video_prompt: '小青从画面外跑进来。', characters: ['小青'] });
  assert.ok(invalid.checks.errors.some(e => e.code === 'B07'));
  assert.match(prepare(1, { planId }).request.prompt, /树叶在清风中飘过/);
  assert.equal(svc.planStatus({ projectId, planId }, agent).plan.spec.boardRevision, clean.id);
  assert.equal(reserve(1, { planId }).generation.inputs.storyboardRevision, clean.id);
});

test('回放已提交、已失败或已释放的旧预留，始终返回原单最新状态，不重占预算', t=>{
  const {svc,projectId,reserve}=setup(t,[quiet]);
  const first=reserve(1);
  const generationId=first.generation.id;
  const update=(action,extra={})=>svc.recordGeneration({projectId,action,generationId,operationId:'job-'+action,...extra},agent);
  update('submitted',{jobId:'job-23'});
  const previous=reserve(1);
  assert.equal(previous.generation.id,generationId);
  assert.equal(previous.generation.state,'submitted');
  assert.equal(previous.generation.jobId,'job-23');
  assert.equal(previous.replayed,true);
  assert.equal(previous.budget.used,1);
  update('failed',{providerFailed:true,reason:'生成任务失败'});
  assert.equal(reserve(1).generation.state,'failed');
  assert.equal(update('submitted',{jobId:'job-23'}).generation.state,'failed');
  const next=reserve(1,{operationId:'new-order'});
  assert.notEqual(next.generation.id,generationId);
  svc.recordGeneration({projectId,action:'release',generationId:next.generation.id,operationId:'release-order'},agent);
  const stale=reserve(1,{operationId:'new-order'});
  assert.equal(stale.generation.state,'released');
  assert.equal(stale.budget.used,1);
});

test('同一视频请求换操作号重试时带回原单编号，改写导演稿可保留不同尝试',t=>{
  const {svc,projectId,reserve}=setup(t,[quiet]);
  const first=reserve(1);
  const generationId=first.generation.id;
  const repeat=()=>reserve(1,{operationId:'duplicate'});
  assert.throws(repeat,e=>e.code==='ORDER_IN_PROGRESS' && e.details.generationId===generationId && e.details.state==='reserved');
  svc.recordGeneration({projectId,generationId,action:'submitted',jobId:'video-123',operationId:'sent'},agent);
  assert.throws(repeat,e=>e.code==='ORDER_IN_PROGRESS' && e.details.jobId==='video-123');
  const other=reserve(1,{operationId:'another',director:{prompt:'镜头沿树枝慢慢移向水面。'}});
  assert.notEqual(other.generation.id,generationId);
  assert.equal(other.budget.used,2);
});

test('预留可以只带导演稿校验码，重建时必须仍是同一镜、同一版和同一模型', t=>{
  const {svc,projectId,reserve,prepare}=setup(t,[quiet,{...quiet,scene:'桥边'}]);
  const director={prompt:'  固定机位，叶片翻到背面。\n停在一滴雨上。  ',duration:3};
  const prep=prepare(1,{director});
  const requestKey=prep.direction.requestKey;
  const check=prepare(1,{requestKey});
  assert.equal(check.request.prompt,director.prompt);
  assert.equal(check.request.duration,3);
  assert.throws(()=>reserve(2,{requestKey}),{code:'CONFLICT'});
  const first=reserve(1,{requestKey});
  const trace=svc.getMedia({projectId,scope:'shot',generationId:first.generation.id},agent);
  assert.equal(trace.videoTrace.direct.prompt,director.prompt);
  assert.equal(trace.videoTrace.direct.duration,3);
  const blocked=prepare(1,{autoReserve:true,requestKey,operationId:'another-op'});
  assert.equal(blocked.reserved,false);
  assert.equal(blocked.activeOrders[0].generationId,first.generation.id);
  assert.equal(blocked.activeOrders[0].sameRequest,true);
  assert.equal(blocked.budget.used,1);
  svc.setRouting({ scope:'project',projectId,capability:'video',
    value:{method:'agent-mcp',server:'test-media',modelHint:'video.seedance-2.5'} },user);
  assert.throws(()=>reserve(1,{requestKey,operationId:'after-model-change'}),{code:'CONFLICT'});
});

test('自动识别下一步继承文字关与原始预算，不把镜头稿改送到首帧',async t=>{
  const {svc,projectId,prepare}=setup(t,[contact]);
  const prep=prepare(1,{use:'next',autoReserve:true});
  assert.equal(prep.reserved,false);
  assert.equal(prep.gateRequired?.enforced,true,JSON.stringify(prep.guidance));
  assert.equal(prep.budget.used,0);
  await svc.manageProject({projectId,action:'set_autonomy',options:{firstFrame:true},
    userConfirmation:'开启首帧图',operationId:'ff-on'},agent);
  const frame=prepare(1,{use:'next',autoReserve:true,director:{prompt:'只给视频使用'}});
  assert.equal(frame.reserved,false);
  assert.equal(frame.guidance.args.use,'first_frame');
  assert.equal(frame.request,undefined);
  const next=prepare(1,{use:'next'});
  assert.equal(next.use,'first_frame');
  assert.equal(next.capability,'image');
});

test('配音原单在途时不能重复预留，重放和结果未知时只返回原订单', t=>{
  const {svc,projectId,reserve,prepare}=setup(t,[quiet]);
  const capability='voice';
  svc.setRouting({scope:'project',projectId,capability,value:{method:'agent-mcp',server:'test-media'}},user);
  svc.setGrant({projectId,capability,provider:'mcp:test-media',allowed:true},user);
  const req={use:'voice',operationId:'voice-1'};
  const first=reserve(1,req);
  assert.equal(first.reserved,true);
  assert.equal(reserve(1,req).reserved,false);
  const generationId=first.generation.id;
  const next=()=>reserve(1,{...req,operationId:'voice-2'});
  assert.throws(()=>reserve(1,{...req,autonomous:false,operationId:'named'}),{code:'ORDER_IN_PROGRESS'});
  assert.throws(next,e=>e.code==='ORDER_IN_PROGRESS' && e.details.generationId===generationId);
  svc.recordGeneration({projectId,generationId,action:'submitted',jobId:'job-voice'},agent);
  assert.throws(next,e=>e.code==='ORDER_IN_PROGRESS' && e.details.jobId==='job-voice');
  const retry=prepare(1,{use:'voice',autoReserve:true});
  assert.equal(retry.reserved,false);
  assert.equal(retry.activeOrders[0].sameRequest,true);
  svc.recordGeneration({projectId,generationId,action:'unknown',operationId:'unknown-voice'},agent);
  assert.throws(next,e=>e.code==='RESULT_UNKNOWN' && e.details.generationId===generationId);
});

test('Mivo 原单等待回执绑定任务号和本作品收件箱，交片与用量重放只计一次', async t => {
  const {svc,projectId,prepare}=setup(t,[quiet]);
  svc.setRouting({scope:'project',projectId,capability:'video',
    value:{method:'agent-mcp',server:'mivo-tool',modelHint:'test-model'}},user);
  svc.setGrant({projectId,capability:'video',provider:'mcp:mivo-tool',allowed:true},user);
  const prep=prepare(1,{autoReserve:true,operationId:'wait-reserve'});
  assert.equal(prep.reserved,true);
  const {generationId}=prep;
  const tool='prepare_generation';
  const options={projectId,episode:1,shot:1,use:'video',autoReserve:true,operationId:'wait-reserve'};
  const body={...prep,guidance:receiptGuidance(tool,options,prep,{cindyHost:true})};
  const brief=compactMcpBody(tool,options,body);
  const full=compactMcpBody(tool,{...options,includeDetails:true},body);
  assert.equal(brief.generationId,generationId);
  assert.equal(brief.route.call.server,'mivo-tool');
  assert.deepEqual(brief.request,full.request);
  assert.deepEqual(brief.guidance,full.guidance);
  assert.ok(JSON.stringify(brief).length < JSON.stringify(full).length);
  const args={projectId,generationId,action:'submitted',jobId:'job-wait'};
  const {waitCall}=svc.recordGeneration(args,agent);
  assert.equal(waitCall.tool,'wait_result');
  assert.equal(waitCall.args.jobId,args.jobId);
  assert.equal(waitCall.args.autoDownload,true);
  assert.deepEqual(svc.recordGeneration(args,agent).waitCall,waitCall);
  const resumed=svc.getPlan({projectId,resume:true},agent);
  assert.deepEqual(resumed.reconcileQueue.find(g=>g.generationId===generationId)?.waitCall,waitCall);
  const root=waitCall.args.workspaceDir;
  const savedPath=path.join(root,'00-收件箱','movie.mp4');
  fs.mkdirSync(path.dirname(savedPath),{recursive:true});
  const bytes=Buffer.concat([Buffer.from([0,0,0,0x18]),Buffer.from('ftypisom'),Buffer.alloc(12),Buffer.from('mdat-'+'a'.repeat(128))]);
  fs.writeFileSync(savedPath,bytes);
  const waitResult={jobId:args.jobId,status:'completed',downloaded:{savedPath},
    tokenReceipt:{source:'media',receiptId:args.jobId,totalTokens:314}};
  const attach=(changes={},rest={})=>svc.attachMedia({...waitCall.attach,inspect:false,waitResult:{...waitResult,...changes},...rest},agent);
  await assert.rejects(attach({jobId:'other'}),{code:'CONFLICT'});
  await assert.rejects(attach({timedOut:true}),{code:'INVALID'});
  await assert.rejects(attach({status:'pending'}),{code:'INVALID'});
  await assert.rejects(attach({downloadError:{code:'DOWNLOAD_FAILED'}}),{code:'INVALID'});
  await assert.rejects(attach({tokenReceipt:{...waitResult.tokenReceipt,receiptId:'wrong'}}),{code:'INVALID'});
  await assert.rejects(attach({},{path:savedPath}),{code:'INVALID'});
  const other=path.join(root,'other.mp4');
  fs.writeFileSync(other,bytes);
  await assert.rejects(attach({downloaded:{savedPath:other}}),{code:'FORBIDDEN'});
  const link=path.join(path.dirname(savedPath),'link.mp4');
  fs.symlinkSync(other,link);
  await assert.rejects(attach({downloaded:{savedPath:link}}),{code:'FORBIDDEN'});
  const result=await attach();
  assert.equal((await attach()).media.id,result.media.id);
  assert.equal(svc.recordGeneration(args,agent).waitCall,undefined);
  const {audit}=svc.getMedia({projectId,scope:'episode',episode:1,audit:true},agent);
  assert.equal(audit.orders.first,1);
  assert.equal(audit.orders.retakes,0);
  assert.equal(audit.versions,1);
  assert.equal(audit.receipts.media.tokens,314);
});
