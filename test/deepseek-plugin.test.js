import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readZip } from '../packages/media/zip.js';
import { APP_VERSION } from '../packages/project/version.js';

test('DeepSeek 安装包独立注册 stdio，未安装技能也能创建与续作，撤销后不重签', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-dsh-'));
  const home = path.join(dir, 'home');
  const root = path.join(dir, 'dsh-plugin-openbacklot');
  const archive = new URL('../dist/dsh-plugin-openbacklot-' + APP_VERSION + '.zip', import.meta.url);
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  for (const entry of readZip(fs.readFileSync(archive), {maxEntries:1000})) {
    if (entry.name.toLowerCase() === 'skill.md') {
      assert.match(entry.path, /^dsh-plugin-openbacklot\/skills\/openbacklot(?:-[a-z-]+)?\/SKILL\.md$/);
    }
    const file = path.resolve(dir, entry.path);
    assert.ok(file.startsWith(root + path.sep));
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file, entry.data);
  }
  const load = file => import(pathToFileURL(path.join(root, file)));
  const { apply } = await load('plugins/deepseek/index.js');
  const { startService } = await load('apps/service/server.js');
  const { writeServiceFile } = await load('apps/service/launcher.js');
  const svc = await startService({home,port:0});
  t.after(() => svc.close());
  const { languages } = await load('apps/workbench/i18n.js');
  for (const lang of Object.keys(languages).filter(lang => lang !== 'zh-CN')) {
    const response = await fetch(svc.url + '/locales/' + lang + '.json');
    assert.equal(response.status, 200);
    assert.ok((await response.json())['界面语言']);
  }
  writeServiceFile(svc.workspace, {url:svc.url,pid:process.pid,adminKey:svc.adminKey});
  let bridge;
  apply({mcpManager:{register(name, entry) {
    assert.equal(name,'openbacklot');
    assert.equal(entry.transport,'stdio');
    bridge = entry;
  }}});
  async function run(requests) {
    const child = spawn(bridge.command,bridge.args,{
      env:{PATH:process.env.PATH,HOME:dir,OPENBACKLOT_HOME:home,...bridge.env},timeout:15000
    });
    let stdout='', stderr='';
    child.stdout.setEncoding('utf8').on('data',chunk => { stdout+=chunk; });
    child.stderr.setEncoding('utf8').on('data',chunk => { stderr+=chunk; });
    const closed = once(child,'close');
    child.stdin.end(requests.map(([method,params],i)=>JSON.stringify({jsonrpc:'2.0',id:i+1,method,params})+'\n').join(''));
    const [code] = await closed;
    return {code,stderr,results:stdout.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line).result)};
  }
  const tool = (name,args) => ['tools/call',{name,arguments:args}];
  const first = await run([
    ['initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}}],
    ['tools/list',{}],tool('manage_project',{action:'create',path:path.join(dir,'work'),title:'临时作品'})
  ]);
  assert.equal(first.code,0,first.stderr);
  const [init,list,created] = first.results;
  assert.equal(init.serverInfo.version,APP_VERSION);
  assert.doesNotMatch(init.instructions,/ghost_call|SKILL\.md/i);
  assert.ok(list.tools.some(tool=>tool.name==='inspect_review_media'));
  assert.equal(list.tools.find(t => t.name === 'production_plan').inputSchema.properties.motionComic.type, 'boolean');
  const {projectId} = created.structuredContent;
  assert.ok(projectId,JSON.stringify(created.structuredContent.error));
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'skills/catalog.json'), 'utf8'));
  const docs = await run(['catalog', ...catalog.map(s => s.slug)].map(slug =>
    ['resources/read', { uri: 'openbacklot://skills/' + slug }]));
  assert.equal(docs.code, 0, docs.stderr);
  assert.deepEqual(JSON.parse(docs.results[0].contents[0].text), catalog);
  for (const [i, s] of catalog.entries()) {
    assert.equal(docs.results[i+1].contents[0].text, fs.readFileSync('skills/' + s.dir + '/SKILL.md', 'utf8'));
  }
  const knowledge = await run(['catalog','K25'].map(id=>['resources/read',{uri:'openbacklot://craft/'+id}]));
  assert.equal(knowledge.code,0,knowledge.stderr);
  assert.equal(JSON.parse(knowledge.results[0].contents[0].text).length,27);
  assert.match(knowledge.results[1].contents[0].text,/K25 · 字幕抢先揭示/);
  const resume = tool('get_plan',{projectId,resume:true});
  const second = await run([resume,tool('compose_episode',{projectId,episode:1,action:'viewer_cut',audience:{mode:'craft_report'}})]);
  assert.deepEqual(second.results[1].structuredContent.craftReport,{episode:1,rehearsals:0,groups:[],unit:'self_reported_screenings'});
  assert.equal(second.results[0].structuredContent.projectId,projectId);
  svc.workspace.revokeHost('deepseek-harness');
  const denied = await run([resume]);
  assert.notEqual(denied.code,0);
  assert.match(denied.stderr,/revoked/);
  assert.equal(svc.workspace.hosts().some(h=>h.name==='deepseek-harness' && !h.revoked),false);
});
