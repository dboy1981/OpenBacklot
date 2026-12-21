import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startService } from '../apps/service/server.js';
import { createCraftTrials, trialReport } from '../apps/service/craft-trials.js';
import { createProject, openProject, episodeSlot } from '../packages/project/index.js';
import { run } from '../packages/media/tools.js';

function temp(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ob-trials-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
async function movie(dir,color) {
  const file=path.join(dir,color+'.mp4');
  fs.writeFileSync(file+'.srt','1\n00:00:00,000 --> 00:00:00,600\n字幕测试\n');
  await run('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=c='+color+':s=160x240:d=1',
    '-i',file+'.srt','-c:v','libx264','-c:s','mov_text','-metadata','title=secret-version-'+color,file]);
  return fs.readFileSync(file);
}
async function films(p,dir) {
  const add=(ep,bytes)=>p.media.addMedia(episodeSlot(ep,'preview'),bytes,{kind:'video',ext:'mp4',inputs:{storyboardRevision:'board1'}});
  const a=await movie(dir,'red'),b=await movie(dir,'blue');
  const original=add(1,a).id,variant=add(1,b).id,duplicate=add(1,a).id,other=add(2,b).id;
  return {request:{craftId:'K11',rev:1,original,variant,change:'只延后出点',cost:'0 元'},other,duplicate};
}

test('工作台同集盲评、匿名字幕、只读隔离、重复提交、按轮次统计与删除',async t=>{
  const dir=temp(t);
  const svc=await startService({home:path.join(dir,'home'),port:0});
  try {
    const token=svc.workspace.addHost('cindy');
    const call=async (name,args)=>{
      const res=await fetch(svc.url+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
      const data=await res.json();
      assert.ok(!data.error && !data.result.isError,JSON.stringify(data));
      return data.result.structuredContent;
    };
    const work=path.join(dir,'work');
    const {projectId}=await call('manage_project',{action:'create',path:work,title:'试片测试'});
    const p=openProject(work);
    const {request,other,duplicate}=await films(p,dir);
    p.close();
    const cookie=async scope=>(await fetch(svc.mintTicket({scope}).url,{redirect:'manual'})).headers.get('set-cookie').split(';')[0];
    const user={cookie:await cookie('full'),origin:svc.url};
    const readOnly={cookie:await cookie('review_only'),origin:svc.url};
    const base=svc.url+'/api/projects/'+projectId+'/craft-trials/';
    const web=(suffix='',body,headers=user)=>fetch(base+'1'+suffix,{headers:{...headers,'content-type':'application/json'},
      ...(body && {method:'POST',body:JSON.stringify(body)})});
    assert.equal((await web('',null,readOnly)).status,403);
    assert.equal((await web('',null,{authorization:'Bearer '+token})).status,403);
    assert.equal((await web('/start',request,readOnly)).status,403);
    const initial=await (await web()).json();
    assert.equal(initial.catalog.length,27);
    for (const patch of [{variant:duplicate},{variant:other},{rev:2},{change:''},{craftId:'K99'}])
      assert.equal((await web('/start',{...request,...patch})).status,400);
    const start=async()=>{
      const response=await web('/start',request);
      const v=await response.json();
      assert.equal(response.status,200,JSON.stringify(v));
      assert.deepEqual(Object.keys(v).sort(),['expiresAt','id','items','question']);
      assert.deepEqual(v.items,[{label:'A',captions:true},{label:'B',captions:true}]);
      assert.ok(!JSON.stringify(v).includes(request.original));
      return v.id;
    };
    const id=await start();
    const file='/'+id+'/A.mp4';
    const range=await web(file,null,{...user,range:'bytes=0-19'});
    assert.equal(range.status,206);
    assert.match(range.headers.get('cache-control'),/no-store/);
    assert.equal((await range.arrayBuffer()).byteLength,20);
    assert.doesNotMatch(Buffer.from(await (await web(file)).arrayBuffer()).toString('latin1'),/secret-version-/);
    assert.match(await (await web('/'+id+'/B.vtt')).text(),/字幕测试/);
    assert.equal((await web(file,null,readOnly)).status,403);
    assert.equal((await fetch(base+'2'+file,{headers:user})).status,404);
    assert.equal((await web('/'+id+'/other')).status,404);
    const ballot={id,choice:'A',quote:'只有第二遍看见递票',sample:'audience'};
    assert.equal((await web('/submit',ballot)).status,400);
    ballot.full=true;
    const record=await (await web('/submit',ballot)).json();
    assert.equal(record.versions.find(v=>v.label===record.variant).mediaId,request.variant);
    assert.equal(record.outcome,record.variant==='A'?'variant':'original');
    assert.equal(record.cost,request.cost);
    assert.equal((await web(file)).status,404);
    assert.deepEqual(await (await web('/submit',ballot)).json(),record);
    assert.equal((await web('/submit',{...ballot,choice:'B'})).status,409);
    assert.equal((await web('/assess',{id,revision:1,assessment:'misfire'})).status,200);
    assert.equal((await web('/remove',{id,revision:1})).status,409);
    for (const [choice,sample] of [['tie','audience'],['unsure','audience'],['B','rehearsal']])
      assert.equal((await web('/submit',{...ballot,id:await start(),choice,sample})).status,200);
    const report=async()=>call('compose_episode',{action:'viewer_cut',projectId,episode:1,audience:{mode:'craft_report'}});
    const summary=await report();
    assert.ok(!JSON.stringify(summary).includes(ballot.quote));
    assert.ok(!JSON.stringify(summary).includes(request.original));
    assert.equal(summary.craftReport.rehearsals,1);
    const [g]=summary.craftReport.groups;
    assert.deepEqual([g.submitted,g.tie,g.unsure,g.misfires,g.assessed,g[record.outcome]],[3,1,1,1,1,1]);
    assert.equal((await web('/remove',{id,revision:2})).status,200);
    assert.equal((await web('/submit',ballot)).status,404);
    assert.equal((await report()).craftReport.groups[0].misfires,0);
    const reopened=openProject(work);
    assert.equal(reopened.media.craftTrials.list(1).length,3);
    assert.equal(reopened.media.listSlot(episodeSlot(1,'preview')).accepted,null);
    reopened.close();
  } finally { await svc.close(); }
});

test('v31 升级、换片冲突、作品隔离、到期与取消不会产生观众评价',async t=>{
  const dir=temp(t),work=path.join(dir,'work');
  createProject(work);
  openProject(work).close();
  const db=new DatabaseSync(path.join(work,'.openbacklot','project.sqlite'));
  db.exec('DROP TABLE craft_trials; PRAGMA user_version=31');
  db.close();
  const p=openProject(work);
  let time=Date.now();
  const trials=createCraftTrials(()=>p,()=>time);
  t.after(()=>{trials.close();p.close();});
  const {request}=await films(p,dir);
  const act=(action,input,projectId=p.manifest.projectId)=>trials.request({projectId,episode:1,action,input,file:'A.mp4'});
  const first=await act('start',request);
  await assert.rejects(act('file',first,'another'),{code:'NOT_FOUND'});
  await act('cancel',first);
  await assert.rejects(act('file',first),{code:'NOT_FOUND'});
  const next=await act('start',request);
  time+=31*60*1000;
  await assert.rejects(act('file',next),{code:'NOT_FOUND'});
  const last=await act('start',request);
  fs.appendFileSync(p.media.mediaPath(request.original),'changed');
  await assert.rejects(act('submit',{id:last.id,choice:'B',quote:'测试',full:true,sample:'audience'}),{code:'CONFLICT'});
  assert.deepEqual(trialReport(p,1).groups,[]);
});

test('真实工作台能播放两份匿名影片和字幕，自动浏览只保存演练',async t=>{
  const {canvasSession,findChrome}=await import('../packages/media/headless-page.js');
  if (!findChrome()) return t.skip('需要 Chrome 或 Chromium');
  const dir=temp(t),work=path.join(dir,'work');
  const svc=await startService({home:path.join(dir,'home'),port:0});
  const page=await canvasSession(dir);
  try {
    const token=svc.workspace.addHost('cindy');
    const res=await fetch(svc.url+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'manage_project',arguments:{action:'create',path:work,title:'匿名试片验收'}}})});
    const {projectId}= (await res.json()).result.structuredContent;
    const p=openProject(work);
    await films(p,dir);
    p.close();
    const wait=async expr=>{
      for (let n=0;n<100;n++) {
        if (await page.evaluate(expr)) return;
        await new Promise(done=>setTimeout(done,80));
      }
      assert.fail(expr+' '+await page.evaluate('document.body.innerText.slice(-350)'));
    };
    await page.evaluate('location.href='+JSON.stringify(svc.mintTicket({projectId,episode:1}).url));
    await wait('Boolean(document.querySelector("main") && location.protocol==="http:" && !location.search.includes("ticket="))');
    await page.evaluate('localStorage.setItem("openbacklot.language","zh-CN");location.hash="#/p/'+projectId+'/final/1"');
    await wait('Boolean(document.querySelector(".screening-room > .row button"))');
    await page.evaluate('document.querySelector(".screening-room > .row button").click()');
    await wait('Boolean(document.querySelector("dialog.craft-trial form"))');
    await page.evaluate('document.querySelector(".craft-trial input").value="只改变底色"; document.querySelector(".craft-trial form").requestSubmit()');
    await wait('document.querySelectorAll(".blind video").length===2');
    assert.doesNotMatch(await page.evaluate('document.querySelector(".blind").innerText'),/只改变底色|匿名试片验收|K01/);
    for (const n of [0,1]) {
      await page.evaluate('window.player=document.querySelectorAll(".blind video")['+n+'];player.muted=true;player.play();void 0');
      await wait('window.player?.ended && player.textTracks[0]?.cues?.length===1');
    }
    assert.equal(await page.evaluate('document.querySelector(".blind input").disabled'),false);
    await page.evaluate('document.querySelector(".blind select").value="unsure";document.querySelector(".blind textarea").value="自动演练";document.querySelector(".blind form").requestSubmit()');
    await wait('Boolean(document.querySelector(".craft-trial:not(.blind) .trial-note"))');
    const check=openProject(work);
    assert.deepEqual(trialReport(check,1),{episode:1,rehearsals:1,groups:[],unit:'self_reported_screenings'});
    check.close();
  } finally {
    await page.close();
    await svc.close();
  }
});

test('同一画面只改外挂字幕时可以盲评，字幕变更后旧试片失效',async t=>{
  const dir=temp(t),work=path.join(dir,'work');
  createProject(work);
  const p=openProject(work),trials=createCraftTrials(()=>p,Date.now);
  t.after(()=>{trials.close();p.close();});
  const file=path.join(dir,'plain.mp4');
  await run('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=c=blue:s=160x240:d=1','-c:v','libx264',file]);
  // Identical MP4 bytes deduplicate within one slot, so use two episode slots.
  const add=(ms,mode)=>p.media.addMedia(episodeSlot(1,mode),fs.readFileSync(file),{kind:'video',ext:'mp4',
    inputs:{subtitleMode:'srt_only',subtitles:true},sidecar:{ext:'srt',bytes:Buffer.from('1\n00:00:00,'+ms+' --> 00:00:00,900\n答案是老李\n')}});
  const a=add('100','preview'),b=add('400','trial');
  const act=(action,input,file)=>trials.request({projectId:p.manifest.projectId,episode:1,action,input,file});
  const start=()=>act('start',{original:a.id,variant:b.id,craftId:'K25',rev:1,change:'延后字幕入点'});
  const {id}=await start();
  const captions=await Promise.all(['A.vtt','B.vtt'].map(async name=>fs.readFileSync((await act('file',{id},name)).path,'utf8')));
  assert.ok(captions.every(text=>text.includes('答案是老李')));
  assert.notEqual(captions[0],captions[1]);
  const side=p.media.mediaPath(a.id).replace(/\.mp4$/,'.srt');
  fs.appendFileSync(side,'\n');
  await assert.rejects(act('submit',{id,sample:'rehearsal',choice:'tie',quote:'演练'}),{code:'CONFLICT'});
  fs.unlinkSync(side);
  fs.symlinkSync(file,side);
  await assert.rejects(start(),{code:'INVALID'});
  assert.equal(p.media.craftTrials.list(1).length,0);
});
