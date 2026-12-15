import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';

async function fixture(t, auto = true, constraints = true) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-warning-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('cindy');
  let serial = 0;
  async function rpc(method, params) {
    const r = await fetch(svc.url + '/mcp', { method: 'POST', headers: {authorization: 'Bearer ' + token, 'content-type':'application/json'},
      body: JSON.stringify({jsonrpc:'2.0', id: ++serial, method, params}) });
    return (await r.json()).result;
  }
  await rpc('initialize',{clientInfo:{name:'cindy-openbacklot-plugin'},capabilities:{experimental:{'openbacklot/board-warning-review':{version:1}}}});
  await rpc('tools/list', {});
  let projectId;
  const call = async (name, args) => (await rpc('tools/call', {name, arguments:{projectId,...args}})).structuredContent;
  const project = await call('manage_project',{action:'create',prompt:'米灰影棚中独舞，片长15秒。',title:'复检测试',path:path.join(dir,'复检测试')});
  projectId = project.projectId;
  assert.ok(projectId, JSON.stringify(project.error));
  const init = await call('manage_project',{action:'kickoff_apply',preset:'quick_shoot',policies:{planDefaults:{redlines:constraints?['禁止点脚','禁止站定']:[],reviewMode:auto?'auto_all':'minimal'}},userConfirmation:'使用测试项目的本地自动推进设置',operationId:'test-kick'});
  assert.ok(!init.error, JSON.stringify(init.error));
  const save = (kind, value, expectedBase=null) => call('save_content',{kind,episode:1,value,expectedBase,operationId:'save-'+serial});
  const assets = await save('assets',[{type:'style',name:'整体画风',description:'写实棚拍，柔光。'},{type:'character',name:'豆扣',description:'短发树脂人偶，黄色渔夫帽'},{type:'scene',name:'米灰影棚',description:'主光来自左窗，米色墙面。'}]);
  assert.equal(assets.autoApproved,true, JSON.stringify(assets));
  const ep = await save('episode',{title:'独舞',script:'【场景1】米灰影棚 · 日 · 内\n△豆扣在原地先点脚再弹肩，转身后站定。'});
  assert.equal(ep.autoApproved,true,JSON.stringify(ep));
  const shot = {seq:1,duration:15,scene:'米灰影棚',characters:['豆扣'],framing:'全景',camera:'固定',action:'豆扣屈膝点脚，弹肩，甩臂转身后定格。',
    image_prompt:'豆扣站在米灰影棚中央，双臂松垂。',first_frame_source:'independent',first_frame_reason:'第一镜',
    emotion:'抬眼→微笑',business:'双手放在身侧。',camera_reason:'全身独舞，确保鞋尖始终可见。',light:'主光来自左窗。',video_prompt:'全景，固定，豆扣点脚站定。'};
  const board = await save('storyboard',{shots:[shot]});
  assert.equal(board.state,auto && !constraints ? 'accepted':'candidate',JSON.stringify(board));
  assert.equal(board.checks.errors.length,0,JSON.stringify(board.checks));
  assert.equal(board.guidance.owner,'agent');
  if (constraints) assert.equal(board.guidance.tool,'inspect_stage');
  const inspect = (warningResolutions, revisionId=board.id) => call('inspect_stage',{kind:'storyboard',episode:1,revisionId,warningResolutions});
  return { board, call, inspect, save, shot, ep };
}

test('新版 Agent 先逐条复核，拒绝错误版本、空泛依据和混批，全部处理后依原有权限推进',async t=>{
  const {board,inspect,call,save,shot}=await fixture(t);
  const rows=board.checks.warnings.filter(w=>!w.creativeAdvice).map((w,i)=>({warningId:w.warningId,evidence:'第 '+(i+1)+' 项按原稿独舞的连续步法与固定机位复核，32 拍共 15 秒。'}));
  assert.ok(rows.length>=2);
  assert.ok(rows.every(r=>r.warningId));
  assert.equal((await call('complete_task',{action:'submit_for_review',type:'content',versionId:board.id})).error.code,'STORYBOARD_REPAIR_REQUIRED');
  assert.equal((await inspect([{...rows[0],evidence:'忽略'}])).error.code,'INVALID');
  assert.equal((await inspect([rows[0],{...rows[1],warningId:'错版'}])).error.code,'CONFLICT');
  assert.ok((await inspect()).checks.warnings.every(w=>!w.resolution));
  const one=await inspect(rows.slice(0,1));
  assert.equal(one.state,'candidate');
  assert.equal(one.checks.warnings.find(w=>w.warningId===rows[0].warningId).resolution.evidence,rows[0].evidence);
  assert.equal(one.guidance.owner,'agent');
  const done=await inspect(rows.slice(1));
  assert.equal(done.state,'accepted',JSON.stringify(done));
  assert.equal(done.autoApproved,true);
  const read=await call('get_content',{kind:'storyboard',episode:1});
  assert.ok(read.checks.warnings.filter(w=>!w.creativeAdvice).every(w=>w.resolution?.source==='agent'));
  const changed=await save('storyboard',{shots:[{...shot,action:'豆扣弯腰后定格。'}]},board.id);
  assert.equal(changed.state,'candidate');
  assert.ok(changed.checks.warnings.every(w=>!w.resolution));
  assert.equal((await inspect(rows,changed.id)).error.code,'CONFLICT');
});

test('证据不替代用户采纳，节拍核验可解释镜头和场景的误报，保留原始提示',async t=>{
  const {board,inspect,save,shot}=await fixture(t,false);
  const done=await inspect(board.checks.warnings.filter(w=>!w.creativeAdvice).map(w=>({warningId:w.warningId,evidence:'核对画面，原稿完整独舞需按配乐持续三十二拍。'})));
  assert.equal(done.autoApproved,false);
  assert.equal(done.state,'candidate');
  const timed=await save('storyboard',{shots:[{...shot,video_prompt:'全身街舞，128 BPM，32 拍。0至7.5秒屈膝弹肩，7.5至15秒侧滑转身。'}]});
  const timing=timed.checks.warnings.filter(w=>w.code==='TIME_BUDGET');
  assert.equal(timing.length,2);
  assert.ok(timing.every(w=>w.resolution?.source==='rule'&&w.resolution.evidence.includes('32 拍')));
  assert.equal(timed.state,'candidate');
});

test('普通分镜的估时与排镜建议无需举证，既有授权决定是否自动采纳',async t=>{
  const {board}=await fixture(t,true,false);
  assert.ok(board.checks.warnings.some(w=>w.code==='TIME_BUDGET'));
  assert.ok(board.checks.warnings.every(w=>w.creativeAdvice && w.advisoryOnly));
  assert.equal(board.autoApproved,true);
  const {board:manual}=await fixture(t,false,false);
  assert.equal(manual.state,'candidate');
  assert.notEqual(manual.guidance.tool,'inspect_stage');
});
