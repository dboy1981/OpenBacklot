import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startService } from '../apps/service/server.js';
import { DatabaseSync } from 'node:sqlite';
import { editRecipe, editSignals, applyEditDefaults, openRules, openEditLearning } from '../apps/service/edit-learning.js';
import { preferenceSchema, preferenceStore } from '../packages/project/preferences.js';
import { globalBlueprintsDir } from '../apps/service/blueprint-studio.js';
import { parseBlueprintMarkdown } from '../packages/production/blueprint.js';
import { run, locate } from '../packages/media/tools.js';

async function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ob-learn-')));
  const home = path.join(dir,'home');
  const svc = await startService({ home,port:0 });
  t.after(async () => { await svc.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  const token = svc.workspace.addHost('codex');
  const cookie = (await fetch(svc.mintTicket().url,{redirect:'manual'})).headers.get('set-cookie').split(';')[0];
  const call = async (name,args) => {
    const res = await fetch(svc.url+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    const body = await res.json();
    return JSON.parse(body.result.content[0].text);
  };
  const create = (title,prompt) => call('manage_project',{action:'create',mode:'edit',path:path.join(dir,title),title,prompt});
  const edit = (projectId,revision,cutPlan,extra={}) => call('compose_episode',{action:'edit',episode:1,projectId,revision,cutPlan,...extra});
  const web = async (projectId,revision,cutPlan) => {
    const res = await fetch(svc.url+'/api/projects/'+projectId+'/edit',{method:'POST',headers:{cookie,origin:svc.url,'content-type':'application/json'},
      body:JSON.stringify({revision,cutPlan})});
    return res.json();
  };
  return {home,dir,call,create,edit,web};
}

test('request vocabulary excludes one-offs, negatives, ambiguous questions and defaults never replace explicit parameters',()=>{
  assert.deepEqual(editSignals('科普类的图片说明占比的画面大一点'),['large']);
  for(const text of ['仅限本次配图放大','图片不要放大','图片大一点？','别记，节奏紧凑','这次想换个花样，字幕放上面','配图放大试试']) assert.deepEqual(editSignals(text),[]);
  assert.deepEqual(editSignals('节奏紧凑，字幕靠下，图片保留原色，别挡脸'),['brisk','bottom','color','face']);
  const spec={op:'motion',template:'knowledge_stage',stage:{layout:'compare'}};
  assert.equal(applyEditDefaults(spec,{picture:.68}).stage.heightRatio,.68);
  for(const stage of [{layout:'host_compare'},{layout:'host_note'},{heightRatio:.45}])
    assert.deepEqual(applyEditDefaults({...spec,stage},{picture:.68}).stage,stage);
  assert.equal(applyEditDefaults({op:'polish',pace:'calm'},{pace:'brisk'}).pace,'calm');
});

test('abstract blueprint strips all source data, keeps timing and reusable layouts',()=>{
  const plan = {ratio:'9:16',clips:[{id:'SECRET',start:2,end:6,speed:2},{start:0,end:2,speed:1}],
    captionStyle:{preset:'brand_gold',position:'bottom',emphasisWords:['SECRET']},
    motionOverlays:[{start:0,end:2,file:'SECRET.mov',spec:{title:'SECRET 对比',html:'SECRET',assets:{a:'SECRET'}}},
      {start:2,end:4,spec:{template:'knowledge_stage',stage:{layout:'loupe',heightRatio:.65,details:['SECRET']}}}]};
  const recipe = editRecipe(plan,{},'knowledge');
  assert.doesNotMatch(JSON.stringify(recipe),/SECRET/);
  assert.deepEqual(recipe.layouts,['compare','loupe']);
  assert.equal(recipe.overlays[1].heightRatio,.65);
  const bp = parseBlueprintMarkdown(recipe.markdown);
  assert.deepEqual(bp.shots.map(s=>s.duration),[2,2]);
  assert.equal(bp.captionPreset,'brand_gold');
  assert.equal(editRecipe({...plan,clips:[{start:0,end:750,speed:1}]},{},'knowledge'),null);
});

test('generic MCP and Studio: suggestions are scoped, opt-in, idempotent and reversible',async t=>{
  const {create,call,web,edit} = await setup(t);
  const a = await create('银元','科普类的图片说明占比的画面大一点');
  assert.equal(a.learning.candidates[0].key,'large');
  const id = a.projectId;
  const learn = {op:'learning'};
  const confirm = {...learn,action:'confirm',key:'large',scope:'global'};
  assert.ok((await edit(id,0,confirm)).error);
  assert.ok((await edit(id,1,{...learn,action:'feedback',text:'配图缩小'})).error);
  for(let i=0;i<2;i++) await edit(id,0,{...learn,action:'feedback',text:'图片大一点'});
  assert.equal((await edit(id,0,learn)).learning.candidates[0].count,1);
  const b = await create('科普口播二');
  assert.equal(b.learning.suggestions[0].projects,1);
  assert.deepEqual(b.learning.defaults,{});
  assert.equal((await web(id,0,confirm)).learning.defaults.picture,.68);
  const get = projectId=>call('get_plan',{projectId,includeSteps:false});
  assert.equal((await get(b.projectId)).learning.defaults.picture,.68);
  assert.equal((await create('无关项目')).learning.defaults.picture,undefined);
  await web(b.projectId,0,{op:'note',action:'add',time:0,text:'图片小一点'});
  const changed=(await get(b.projectId)).learning;
  assert.equal(changed.candidates[0].source,'note');
  assert.equal(changed.defaults.picture,undefined);
  const next=await web(b.projectId,0,{...confirm,key:'small',scope:'project'});
  assert.equal(next.learning.defaults.picture,.4);
  assert.equal((await get(id)).learning.defaults.picture,.68);
  await web(id,0,{...learn,action:'configure',enabled:false});
  await edit(id,0,{...learn,action:'feedback',text:'字幕下移'});
  await web(id,0,{...learn,action:'configure',enabled:true});
  assert.equal((await get(id)).learning.candidates.length,0);
  const pref=(await get(id)).learning.preferences[0];
  const remove={...learn,action:'disable',scope:'global',id:pref.id,expectedVersion:pref.version};
  assert.equal((await web(id,0,remove)).learning.defaults.picture,undefined);
  assert.ok((await web(id,0,remove)).error);
});

test('final render indexes once, previews stay private and a second project can reuse the style',async t=>{
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('requires FFmpeg');
  const {create,dir,edit,call,home} = await setup(t);
  const a = await create('科普A');
  const id=a.projectId, file=path.join(dir,'PRIVATE.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=c=red:s=160x90:d=2','-an',file]);
  const imp=await edit(id,0,{op:'import',sources:[file]},{instruction:'剪辑节奏紧凑'});
  assert.equal(imp.learning.candidates[0].key,'brisk');
  await edit(id,1,{op:'patch',changes:[{op:'settings',captionStyle:{preset:'brand_gold',position:'bottom'}}]});
  async function render(mode) {
    const start = await edit(id,2,{op:'render'},{mode});
    let result=start;
    for(let i=0;i<8&&result.job?.state==='running';i++)
      result=await edit(id,2,{op:'read',jobId:start.job.id,waitMs:10000});
    assert.equal(result.job?.state,'done',JSON.stringify(result).slice(0,600));
    return result;
  }
  assert.equal((await render('preview')).learning.recipes.length,0);
  assert.ok((await edit(id,2,{op:'learning',action:'collect'})).error);
  const done=await render('final');
  assert.equal(done.learning.recipes.length,1,JSON.stringify(done));
  assert.equal(done.learning.candidates.find(c=>c.source==='export').key,'bottom');
  const recipe=done.learning.recipes[0];
  await edit(id,2,{op:'learning',action:'collect'});
  assert.equal(fs.readdirSync(path.join(home,'library','blueprints')).length,1);
  const b=await create('科普B');
  assert.equal(b.learning.recipes[0].id,recipe.id);
  assert.doesNotMatch(JSON.stringify(b.learning),/PRIVATE|科普A/);
  const library=await call('get_media',{projectId:b.projectId,scope:'library'});
  assert.ok(library.library.presets.some(o=>o.id===recipe.id),JSON.stringify(library).slice(0,300));
  await edit(b.projectId,0,{op:'import',sources:[file]});
  const reused=await edit(b.projectId,1,{op:'learning',action:'apply_style',id:recipe.id});
  assert.equal(reused.plan.captionStyle.position,'bottom');
  assert.equal(reused.plan.clips.length,1);
  assert.equal((await edit(b.projectId,2,{op:'undo'})).revision,3);
});

test('ignored signals stay out of other projects, and clearing history preserves confirmed preferences', async t => {
  const {create,edit,web,call} = await setup(t);
  const a = await create('科普 · 记忆控制','局部放大，节奏紧凑');
  const id=a.projectId;
  const learn=(action,params={})=>web(id,0,{op:'learning',action,...params});
  await learn('ignore',{key:'detail'});
  await learn('confirm',{key:'brisk',scope:'project'});
  assert.deepEqual((await create('科普 · 另一个项目')).learning.suggestions,[]);
  const cleared=await learn('clear');
  assert.equal(cleared.learning.defaults.pace,'brisk');
  assert.deepEqual(cleared.learning.candidates,[]);
  await learn('configure',{enabled:false});
  assert.equal((await learn('clear')).learning.enabled,false);
  assert.equal((await edit(id,0,{op:'learning',action:'feedback',text:'配图放大'})).learning.enabled,false);
  await learn('configure',{enabled:true});
  const plan=await call('get_plan',{projectId:id});
  assert.equal(plan.revision,0);
  assert.deepEqual(plan.learning.candidates,[]);
});

test('a recommendation can be used as a soft suggestion, but ignoring it never changes its source',async t=>{
  const {create,edit,web}=await setup(t);
  const a=await create('科普A','科普图解大一些');
  const b=await create('科普B');
  assert.equal(b.learning.suggestions[0].key,'large');
  const ignored=await web(b.projectId,0,{op:'learning',action:'ignore',key:'large'});
  assert.deepEqual(ignored.learning.suggestions,[]);
  assert.equal((await edit(a.projectId,0,{op:'learning'})).learning.candidates[0].key,'large');
  assert.equal((await create('科普C')).learning.suggestions.length,1);
});

test('restated rules are short, reusable and never one-offs or questions',()=>{
  const [plain,profile]=openRules([{rule:' 开头直接进主题，  不寒暄 '},{rule:'钱币收藏科普',topic:'account'}]);
  assert.equal(plain.rule,'开头直接进主题， 不寒暄');
  assert.equal(openRules([{rule:'开头直接进主题, 不寒暄'}])[0].key,plain.key);
  assert.match(plain.key,/^x[0-9a-f]{20}$/);
  assert.equal(profile.topic,'account');
  assert.notEqual(openRules([{rule:'钱币收藏科普'}])[0].key,profile.key);
  for(const bad of [[{rule:'开头要不要寒暄？'}],[{rule:'仅限本次不加片头'}],[{rule:'x'.repeat(121)}],[{rule:'好',topic:'nope'}],Array(6).fill({rule:'不加片头'}),[{}]])
    assert.throws(()=>openRules(bad));
});

test('a person\'s own changes in the workbench are learned, the Agent\'s edits are not',async t=>{
  const {create,edit,web,call}=await setup(t);
  const a=await create('科普 · 行为');
  const id=a.projectId;
  const caption=position=>({op:'patch',changes:[{op:'settings',captionStyle:{preset:'brand_gold',position}}]});
  const get=async()=>(await call('get_plan',{projectId:id,includeSteps:false})).learning;
  assert.equal((await edit(id,0,caption('top'))).revision,1);
  assert.deepEqual((await get()).candidates,[]);
  await web(id,1,caption('bottom'));
  const learned=(await get()).candidates;
  assert.deepEqual(learned.map(c=>[c.key,c.source]),[['bottom','action']]);
  assert.equal((await create('科普 · 行为二')).learning.suggestions[0].key,'bottom');
  await web(id,2,{...{op:'learning'},action:'confirm',key:'bottom',scope:'global'});
  assert.equal((await get()).defaults.caption,'bottom');
  // Moving away from a confirmed default stops it being filled in for this work.
  await web(id,2,caption('lower_third'));
  const moved=await get();
  assert.equal(moved.defaults.caption,undefined);
  assert.deepEqual(moved.candidates,[]);
  await web(id,3,{op:'undo'});
  assert.equal((await get()).defaults.caption,'bottom');
});

test('open rules and the creator profile: restated, confirmed by the person, shared without the original words',async t=>{
  const {create,edit,web,home}=await setup(t);
  const a=await create('科普A');
  const id=a.projectId, learn={op:'learning'};
  const said='SECRET原话：以后开头别寒暄，我的号是做钱币收藏科普的';
  const fed=await edit(id,0,{...learn,action:'feedback',text:said,rules:[{rule:'开头直接进主题，不寒暄'},{rule:'钱币收藏科普',topic:'account'},{rule:'配图放大'}]});
  assert.deepEqual(fed.learning.candidates.map(c=>c.rule).sort(),['开头直接进主题，不寒暄','科普图解使用大画幅','账号定位：钱币收藏科普'].sort());
  assert.doesNotMatch(fs.readFileSync(path.join(home,'workspace.sqlite')).toString('utf8'),/SECRET/);
  assert.ok((await edit(id,0,{...learn,action:'feedback',text:'仅限本次不加片头',rules:[{rule:'不加片头'}]})).error);
  assert.ok((await edit(id,0,{...learn,action:'feedback',text:'不加片头',rules:[{key:'xmissing'}]})).error);
  const opening=fed.learning.candidates.find(c=>c.rule.startsWith('开头'));
  const account=fed.learning.candidates.find(c=>c.topic==='account');
  const b=await create('科普B');
  assert.ok(b.learning.suggestions.some(c=>c.key===opening.key&&c.projects===1));
  const again=await edit(b.projectId,0,{...learn,action:'feedback',text:'开头直接讲',rules:[{key:opening.key}]});
  assert.equal(again.learning.candidates.find(c=>c.key===opening.key).rule,opening.rule);
  // Profile facts belong to the person, not to one work or one kind of work.
  assert.ok((await web(id,0,{...learn,action:'confirm',key:account.key,scope:'project'})).error);
  const confirmed=await web(id,0,{...learn,action:'confirm',key:account.key,scope:'global'});
  assert.equal(confirmed.learning.profile.account.value,'钱币收藏科普');
  const other=await create('无关项目');
  assert.equal(other.learning.profile.account.value,'钱币收藏科普');
  assert.deepEqual(other.learning.suggestions.filter(c=>!c.topic),[]);
  const version=confirmed.learning.profile.account.version;
  assert.ok((await edit(id,0,{...learn,action:'profile',values:{platform:'抖音'},versions:{platform:0}})).error);
  assert.ok((await web(id,0,{...learn,action:'profile',values:{account:''},versions:{account:0}})).error);
  const edited=await web(id,0,{...learn,action:'profile',values:{account:'',platform:' 抖音 '},versions:{account:version,platform:0}});
  assert.equal(edited.learning.profile.account.value,'');
  assert.equal(edited.learning.profile.platform.value,'抖音');
  assert.equal((await create('无关项目二')).learning.profile.account,undefined);
  const openPref=await web(id,0,{...learn,action:'confirm',key:opening.key,scope:'global'});
  assert.ok(openPref.learning.preferences.some(v=>v.rule===opening.rule&&v.condition==='科普'));
  assert.ok((await create('科普C')).learning.preferences.some(v=>v.rule===opening.rule));
});

function memory(t) {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ob-learn-unit-')));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const db=new DatabaseSync(':memory:');
  db.exec(preferenceSchema);
  const fail=(code,message)=>Object.assign(Error(message),{code});
  const globals=preferenceStore(db,function(code,message){return fail(code,message)});
  const learning=openEditLearning(db,home,globals);
  fs.mkdirSync(globalBlueprintsDir(home),{recursive:true});
  let clock=1000;
  const add=(project,{genre='knowledge',evidence={},recipe=null,stats=null,ignored=[]}={})=>{
    if(recipe)fs.writeFileSync(path.join(globalBlueprintsDir(home),recipe.id+'.md'),'x');
    db.prepare('INSERT INTO edit_learning(project,genre,evidence,ignored,recipe,updated,enabled,stats) VALUES(?,?,?,?,?,?,1,?)')
      .run(project,genre,JSON.stringify(evidence),JSON.stringify(ignored),recipe&&JSON.stringify(recipe),clock++,stats&&JSON.stringify(stats));
  };
  const project=(projectId,records=[])=>({manifest:{projectId,title:'科普'},preferences:{list:()=>[]},publish:{listRecords:()=>records}});
  const said=key=>({key,source:'request',units:['u']});
  const user={canApprove:true,actor:'user:web'};
  return {db,learning,globals,add,project,said,user};
}
const recipeOf=(id,extra={})=>({id,name:id,style:{preset:'brand_gold',position:'bottom'},ratio:'9:16',duration:100,layouts:[],overlays:[],clips:3,...extra});

test('three works in a row become a default; a change of habit, a mute or one explicit request withdraws it',t=>{
  const {learning,add,project,said,user}=memory(t);
  add('a',{evidence:{picture:said('large')}});
  add('b',{recipe:recipeOf('edit-b',{overlays:[{heightRatio:.68}]})});
  assert.deepEqual(learning.read(project('n')).defaults,{});
  add('c',{evidence:{picture:{key:'large',source:'action',units:['u']}}});
  const next=learning.read(project('n'),true);
  const auto=next.preferences.find(v=>v.scope==='auto');
  assert.deepEqual([auto.key,auto.projects,next.defaults.picture],['large',3,.68]);
  assert.deepEqual(next.suggestions.filter(c=>c.key==='large'),[]);
  // Other kinds of work, and this work's own opposite request, are left alone.
  assert.deepEqual(learning.read({...project('m'),manifest:{projectId:'m',title:'口播'}}).defaults,{});
  assert.equal(learning.defaults(project('n'),'这条配图缩小').picture,undefined);
  const s={projectId:'n',revision:0,outputs:[]};
  assert.throws(()=>learning.manage(project('n'),s,{action:'mute',key:'large'},{canApprove:false}));
  const muted=learning.manage(project('n'),s,{action:'mute',key:'large'},user);
  assert.deepEqual([muted.defaults,muted.muted.map(m=>m.key),muted.suggestions],[{},['large'],[]]);
  assert.equal(learning.manage(project('n'),s,{action:'unmute',key:'large'},user).defaults.picture,.68);
  const kept=learning.manage(project('n'),s,{action:'confirm',key:'large',scope:'global',expectedVersion:undefined},user);
  assert.deepEqual(kept.preferences.map(v=>v.scope),['global']);
  // Agent choices alone never become a habit.
  add('d',{recipe:recipeOf('edit-d')}); add('e',{recipe:recipeOf('edit-e')}); add('f',{recipe:recipeOf('edit-f')});
  assert.equal(learning.read(project('n')).defaults.caption,undefined);
  // The newest work breaking the run ends automatic use.
  const fresh=memory(t);
  for(const id of ['a','b','c'])fresh.add(id,{evidence:{pace:said('brisk')}});
  assert.equal(fresh.learning.read(fresh.project('n')).defaults.pace,'brisk');
  fresh.add('d',{evidence:{pace:{key:null,source:'action',units:['u']}}});
  assert.equal(fresh.learning.read(fresh.project('n')).defaults.pace,undefined);
  fresh.learning.manage(fresh.project('n'),s,{action:'clear',scope:'all'},user);
  assert.deepEqual(fresh.learning.read(fresh.project('n')).suggestions,[]);
});

test('a confirmed preference pauses after two works where the person did otherwise, until they keep it',t=>{
  const {learning,globals,add,project,said,user}=memory(t);
  globals.save({id:'edit-knowledge-picture',expectedVersion:0,stage:'edit',rule:'科普图解使用大画幅',condition:'科普',enabled:true},'user:web');
  add('a',{evidence:{picture:said('small')}});
  assert.equal(learning.read(project('n')).defaults.picture,.68);
  add('b',{recipe:recipeOf('edit-b',{overlays:[{heightRatio:.68}]})});
  add('c',{evidence:{picture:{key:null,source:'action',units:['u']}}});
  assert.equal(learning.read(project('n')).defaults.picture,.68,'an Agent-made cut in between is not the person changing their mind');
  add('d',{evidence:{picture:said('small')}});
  const paused=learning.read(project('n'));
  assert.equal(paused.preferences[0].stale,true);
  assert.equal(paused.defaults.picture,undefined);
  const s={projectId:'n',revision:0,outputs:[]};
  const kept=learning.manage(project('n'),s,{action:'keep',id:'edit-knowledge-picture'},user);
  assert.equal(kept.preferences[0].stale,undefined);
  assert.equal(kept.defaults.picture,.68);
});

test('publish results rank blueprints, fill in the usual format and hold back habits that underperform',t=>{
  const {db,learning,add,project,said}=memory(t);
  for(const [i,rate] of [12,10,11].entries())
    add('low'+i,{evidence:{caption:said('top')},recipe:recipeOf('edit-low'+i,{style:{preset:'brand_gold',position:'top'}}),stats:{platforms:['douyin'],completionRate:rate,views:900}});
  for(const [i,rate] of [30,42,35].entries())
    add('high'+i,{recipe:recipeOf('edit-high'+i,{style:i?{preset:'minimal_bar'}:null,duration:60+i}),stats:{platforms:['douyin','bilibili'],completionRate:rate,views:5000}});
  const records=[{state:'published',platform:'douyin',metrics:{views:1200,completionRate:33,lesson:'SECRET'}},{state:'packed',platform:'x',metrics:null}];
  const mine=project('n',records);
  const data=learning.read(mine,true);
  assert.deepEqual(data.recipes.map(r=>[r.id,r.performance.completionRate]),[['edit-high1',42],['edit-high2',35],['edit-high0',30]]);
  assert.deepEqual(data.profile.usual,{ratio:{value:'9:16',projects:6},caption:{value:'brand_gold',projects:3},duration:{value:100,projects:6},platform:{value:'douyin',projects:7}});
  assert.deepEqual(data.suggestions.map(c=>[c.key,c.weak]),[['top',true]]);
  assert.equal(data.preferences.length,0);
  assert.equal(data.defaults.caption,undefined);
  const saved=db.prepare("SELECT stats FROM edit_learning WHERE project='n'").get().stats;
  assert.deepEqual(JSON.parse(saved),{platforms:['douyin'],views:1200,completionRate:33});
  // Without the numbers, the same three works would have become a default.
  db.exec('UPDATE edit_learning SET stats=NULL');
  assert.equal(learning.read(project('n')).defaults.caption,'top');
});
