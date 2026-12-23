import test from 'node:test';
import { locate } from '../packages/media/tools.js';
import { startService } from '../apps/service/server.js';
import { writeServiceFile } from '../apps/service/launcher.js';
import { spawn,execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

// Run a real stdio conversation per adapter against the same isolated service.
// The synthetic file stands in for the external provider. Only compact MCP text is consumed.
test('三个入口共享三镜作品，单次预留、交片、盲审与返修均无需加载技能或手册', async t => {
  const {ffmpeg,ffprobe}=locate();
  if(!ffmpeg || !ffprobe) return t.skip('需要 FFmpeg 和 ffprobe');
  const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ob-smoke-')));
  const home=path.join(temp,'ws');
  const svc=await startService({home,port:0,lan:false});
  const children=[];
  writeServiceFile(svc.workspace,{pid:process.pid,url:svc.url,adminKey:svc.adminKey});
  async function client(args,token){
    const p=spawn(process.execPath,['--no-warnings',...args],{env:{HOME:temp,PATH:process.env.PATH,OPENBACKLOT_HOME:home,OPENBACKLOT_BIND:'127.0.0.1',...(token&&{OPENBACKLOT_TOKEN:token})},timeout:45000});
    children.push(p);
    const lines=createInterface({input:p.stdout})[Symbol.asyncIterator]();
    let id=0;
    async function rpc(method,params){
      p.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n');
      for(;;){
        const line=await lines.next();
        assert.ok(!line.done,'unexpected EOF');
        const value=JSON.parse(line.value);
        if(value.id===id) {assert.ok(!value.error,JSON.stringify(value.error));return value.result}
      }
    }
    await rpc('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'test',version:'1'},capabilities:{}});
    const list=await rpc('tools/list',{});
    assert.ok(list.tools.some(t=>t.name==='inspect_review_media'));
    return async (name,args={})=>{
      const res=await rpc('tools/call',{name,arguments:args});
      const body=JSON.parse(res.content[0].text);
      assert.ok(!res.isError,JSON.stringify(body.error??{}).slice(0,300));
      return body;
    };
  }
  try {
    const agents=[
      await client(['bin/openbacklot.js','mcp'],svc.workspace.addHost('test-client')),
      await client(['plugins/deepseek/bridge.js']),
      await client(['plugins/cindy/node/worker.cjs'])
    ];
    const cookie=(await fetch(svc.mintTicket().url,{redirect:'manual'})).headers.get('set-cookie').split(';')[0];
    async function web(route,body){
      const r=await fetch(svc.url+'/api'+route,{method:'POST',headers:{cookie,origin:svc.url,'content-type':'application/json'},body:JSON.stringify(body)});
      const data=await r.json();assert.ok(r.ok,JSON.stringify(data.error??{}).slice(0,250));return data;
    }
    const {projectId}=await agents[0]('manage_project',{action:'create',title:'3-shot smoke',path:path.join(temp,'work')});
    const P='/projects/'+projectId;
    const shots=[1,2,3].map(seq=>({seq,scene:'院中',duration:4,characters:[],action:'树叶随风晃动',framing:'中景',camera:'固定',image_prompt:'中景，院中树叶在阳光里摇动。',video_prompt:'树叶轻轻摇动。没有台词。',first_frame_source:'independent',first_frame_reason:'独立场景'}));
    const draft=await agents[0]('save_content',{kind:'storyboard',projectId,episode:1,expectedBase:null,operationId:'board',value:{shots}});
    await web(P+'/revisions/'+draft.id+'/approve',{operationId:'ok',waiveChecks:true});
    await web(P+'/grants',{capability:'video',provider:'mcp:mivo-tool',allowed:true});
    for(const [i,call] of agents.entries()){
      const shot=i+1;
      const address={projectId,episode:1,shot,use:'video'};
      const plan = await call('get_plan',{projectId,resume:true});
      assert.equal(plan.projectId,projectId);
      const prep=await call('prepare_generation',address);
      assert.equal(prep.route.ok,true,prep.route.reason);
      const args={...address,operationId:'reserve-'+shot,action:'reserve'};
      const order=await call('record_generation',args);
      assert.equal(order.reserved,true);
      assert.equal((await call('record_generation',args)).reserved,false);
      const generationId=order.generation.id;
      await call('record_generation',{action:'submitted',projectId,generationId,jobId:'synthetic-'+shot});
      const file=path.join(temp,shot+'.mp4');
      execFileSync(ffmpeg,['-loglevel','error','-f','lavfi','-i','testsrc2=s=360x640:r=24:d=4','-vf','hue=h='+shot*10,'-c:v','libx264','-preset','ultrafast',file]);
      const take=await call('attach_media',{projectId,generationId,path:file,inspect:true});
      const review=take.inspection;
      assert.ok(review?.frames?.length,JSON.stringify(take.inspectionError));
      assert.equal(take.guidance.tool,'record_review');
      assert.equal(review.calibration,undefined);
      assert.equal(review.context?.directorFocus,undefined);
      assert.equal(review.reviews,undefined);
      assert.equal(review.reviewTemplate.mediaId,take.media.id);
      const template=review.reviewTemplate;
      assert.equal(Object.keys(template.checks).length,5);
      template.checks.action={conclusion:'pass',evidence:'0–1秒合成测试图移动'};
      const pending=await call('record_review',{...template,method:'frames',tailState:'彩条仍在画面内'});
      assert.equal(pending.review.outcome,'pending');
      assert.equal(pending.reviewTemplate.baseReviewId,pending.review.id);
      assert.equal(pending.reviewTemplate.checks.action,undefined);
      assert.equal(pending.guidance.args.evidence,'followup');
      const supplement=pending.reviewTemplate;
      supplement.checks.visual={conclusion:'fail',evidence:'3.8秒合成测试帧与分镜不符'};
      const receipt=await call('record_review',{...supplement,method:'frames',highlights:[{start:0,end:3.6,evidence:'测试保留区间'}]});
      assert.equal(receipt.review.outcome,'fail');
      assert.equal(receipt.review.checks.action.conclusion,'pass');
      assert.equal(receipt.review.tailState,'彩条仍在画面内');
      assert.ok(receipt.availableActions.includes('trim'));
      assert.equal(receipt.remainingAttempts,prep.budget.remaining-1);
    }
  }finally{
    for (const child of children) {
      if(child.exitCode!==null || child.signalCode!==null) continue;
      const done=once(child,'exit');
      if(child.kill()) await done;
    }
    await svc.close();
    fs.rmSync(temp,{recursive:true,force:true});
  }
});
