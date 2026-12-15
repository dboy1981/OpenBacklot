import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {openWorkspace} from '../apps/service/workspace.js';
import {createUseCases} from '../apps/service/usecases.js';
import {createLocalEngines,inspectEngine} from '../apps/service/local-engines.js';
import {stageRuntime,verifiedDownload} from '../packages/media/runtime/install.js';
import {managed} from '../packages/media/runtime/paths.js';
import {errorGuidance,receiptGuidance} from '../apps/service/tool-guidance.js';

function temp(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ob-engine-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return root;
}

test('引擎检查按系统区分平台，不启动下载，不要求作品',async t=>{
  const api=createUseCases(openWorkspace(temp(t)));
  t.after(()=>api.close());
  const args={action:'repair_tools',repairAction:'inspect',tool:'avatar'};
  const result=await api.manageProject(args,{kind:'host',actor:'agent:cindy'});
  assert.equal(result.tool,'avatar');
  assert.notEqual(result.state,'running');
  assert.equal((await api.getToolsStatus()).engines.avatar.state,result.state);
  assert.equal(inspectEngine('avatar',{platform:'win32',arch:'x64'}).canInstall,false);
  assert.equal(inspectEngine('avatar',{platform:'darwin',arch:'arm64',release:'23.5.0'}).canInstall,false);
  assert.equal(inspectEngine('avatar',{platform:'darwin',arch:'arm64',release:'24.0'}).canInstall,true);
  assert.equal(inspectEngine('whisper',{platform:'linux',arch:'x64'}).canInstall,false);
  assert.throws(()=>api.getEngineStatus('../bad'),{code:'INVALID'});
});

test('安装只接受已授权请求，不允许只读审片、缺少原话或操作编号',async t=>{
  const api=createUseCases(openWorkspace(temp(t)));
  t.after(()=>api.close());
  for(const tool of ['avatar','whisper']){
    const input={action:'repair_tools',repairAction:'install',tool};
    const host={kind:'host',actor:'agent:cindy'};
    await assert.rejects(api.manageProject(input,host),/确认/);
    await assert.rejects(api.manageProject({...input,userConfirmation:'同意'},host),/操作编号/);
    await assert.rejects(api.manageProject({...input,userConfirmation:'同意',operationId:'test'},{...host,reviewOnly:true}),{code:'FORBIDDEN'});
    await assert.rejects(api.repairLocalTool({tool,action:'install'},{canApprove:true}),{code:'FORBIDDEN'});
    await assert.rejects(api.repairLocalTool({tool,action:'install',confirmed:true},{canApprove:false}),{code:'FORBIDDEN'});
    await assert.rejects(api.manageProject({...input,repairAction:'set_path',customPath:'/tmp/other'},host),{code:'INVALID'});
  }
});

test('同一次安装只执行一遍，成功后检查复用，已装环境不下载',async()=>{
  let present=false, starts=0, checks=0, release;
  const gate=new Promise(r=>{release=r;});
  const engine=createLocalEngines({
    inspect:tool=>({tool,present,canInstall:true,ffmpegReady:true}),
    install:async(t,signal,step)=>{starts++;step('下载模型');await gate;present=true;},
    check:async()=>{checks++;}
  });
  for(let i=0;i<3;i++)assert.equal(engine.start('avatar','install').state,'running');
  assert.equal(starts,1);
  const next=receiptGuidance('manage_project',{action:'repair_tools'},engine.status('avatar'));
  assert.equal(next.args.repairAction,'inspect');assert.equal(next.args.options.wait,true);
  release();
  assert.equal((await engine.inspect('avatar',true)).state,'ready');
  engine.start('avatar','install');
  assert.equal((await engine.inspect('avatar',true)).state,'ready');
  assert.equal(checks,1);assert.equal(starts,1);
});

test('依赖缺失按具体功能给出安装提示，不把数字人、语音识别都引到 FFmpeg',()=>{
  for(const tool of ['avatar','whisper']){
    const step=errorGuidance(tool==='avatar'?'TOOL_MISSING':'ASR_UNAVAILABLE',{tool});
    assert.equal(step.args.tool,tool);
    const r=receiptGuidance('manage_project',step.args,{tool,state:'missing',present:false,canInstall:true,label:tool,consent:'下载模型',message:'缺少'});
    assert.equal(r.owner,'user');assert.ok(r.button.send.includes('tool="'+tool+'"'));
  }
});

test('中途失败保留旧环境，校验通过才切换，临时目录无残留',async t=>{
  const root=temp(t), dest=managed('avatar',root), signal=new AbortController().signal;
  fs.mkdirSync(dest);fs.writeFileSync(path.join(dest,'ok'),'old');
  await assert.rejects(stageRuntime('avatar',signal,()=>{},root,async dir=>{
    fs.writeFileSync(path.join(dir,'ok'),'bad');throw Error('校验失败');
  }),/校验/);
  assert.equal(fs.readFileSync(path.join(dest,'ok'),'utf8'),'old');
  await stageRuntime('avatar',signal,()=>{},root,async dir=>fs.writeFileSync(path.join(dir,'ok'),'new'));
  assert.equal(fs.readFileSync(path.join(dest,'ok'),'utf8'),'new');
  assert.deepEqual(fs.readdirSync(root),[path.basename(dest)]);
});

test('下载限制为 HTTPS，校验错误和取消操作均阻止安装',async t=>{
  const dir=temp(t), data=Buffer.from('fixture'), controller=new AbortController();
  const req=async url=>({url,ok:true,body:new Response(data).body});
  const download=(name,hash,url='https://example.invalid/model')=>verifiedDownload(url,path.join(dir,name),hash,controller.signal,()=>{},req);
  const sha=createHash('sha256').update(data).digest('hex');
  await download('ok',sha);
  await assert.rejects(download('broken','abc'),/校验失败/);
  await assert.rejects(download('unsafe',sha,'http://example.invalid/'),/下载失败/);
  controller.abort();
  await assert.rejects(download('cancel',sha),{name:'AbortError'});
});

test('不支持的平台不会进入安装，离线失败可以重试，不回显安装命令或路径',async()=>{
  let tries=0, allow=false, present=false;
  const engines=createLocalEngines({inspect:tool=>({tool,canInstall:allow,present,state:'manual'}),
    install:async()=>{if(++tries===1)throw Error('fetch failed /private/token');present=true;}});
  assert.equal(engines.start('whisper','install').state,'manual');assert.equal(tries,0);
  allow=true;
  engines.start('whisper','install');
  const failed=await engines.inspect('whisper',true);
  assert.equal(failed.state,'failed');assert.doesNotMatch(failed.message,/token/);
  engines.start('whisper','install');
  assert.equal((await engines.inspect('whisper',true)).state,'ready');
});
