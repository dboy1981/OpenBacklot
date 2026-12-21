import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { publicSkills } from '../distribution/skill-files.mjs';
import { tools, handleMcp } from '../apps/service/mcp.js';
import { readZip } from '../packages/media/zip.js';
import { APP_VERSION } from '../packages/project/version.js';

const { catalog } = publicSkills(process.cwd());
const registry = new Map(tools.map(t => [t.name, t.inputSchema.properties]));
const boundaries = ['plan-only', 'draft-then-confirm', 'full-with-authorization'];

function checkSkill(entry, markdown) {
  assert.equal(markdown.match(/^name: (.+)$/m)?.[1], entry.dir);
  for (const boundary of [entry.boundary, ...Object.values(entry.operations ?? {})]) assert.ok(boundaries.includes(boundary));
  for (const key of ['costHint','whenToUse','skipWhen','starterPrompt','tools']) assert.ok(entry[key]?.length);
  for (const tool of entry.tools) assert.ok(registry.has(tool), tool);
  // Check actual OB calls in inline code, ignoring shell commands, fields and browser helpers.
  for (const [,name,args] of markdown.matchAll(/`([a-z]+_[a-z_]+)\(([^)`]*)\)/g)) {
    assert.ok(entry.tools.includes(name), name);
    const props = registry.get(name);
    for (const [,key,value] of args.matchAll(/(?:^|,)\s*(\w+)\s*=\s*(?:"([^"]*)")?/g)) {
      assert.ok(Object.hasOwn(props,key), name + '.' + key);
      if (value && props[key].enum) assert.ok(props[key].enum.includes(value), name + '.' + key + '=' + value);
    }
  }
}

test('catalog covers public skills, declared tools, example parameters and both README indexes', () => {
  const dirs = fs.readdirSync('skills',{withFileTypes:true}).filter(d => d.isDirectory()).map(d => d.name);
  assert.deepEqual(dirs.sort(), catalog.map(e => e.dir).sort());
  assert.equal(new Set(catalog.map(e => e.slug)).size, catalog.length);
  for (const entry of catalog) {
    const md = fs.readFileSync('skills/' + entry.dir + '/SKILL.md','utf8');
    checkSkill(entry, md);
    assert.throws(() => checkSkill({ ...entry, tools: ['invalid_tool'] }, md), /invalid_tool/);
    for (const file of ['README.md','README.zh-CN.md','plugins/cindy/manual/workflow/references/skills.md'])
      assert.ok(fs.readFileSync(file,'utf8').includes(entry.slug), file + ' ' + entry.slug);
  }
  assert.equal(catalog.find(e => e.slug === 'hook-doctor').boundary, 'plan-only');
});

test('source and extracted Cindy runtime serve identical Markdown and a separate JSON catalog', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'ob-catalog-'));
  t.after(() => fs.rmSync(temp,{recursive:true,force:true}));
  const zip = fs.readFileSync('plugins/cindy/openbacklot-' + APP_VERSION + '.cindy');
  for (const entry of readZip(zip,{maxEntries:1000})) {
    if (!entry.path.startsWith('node/openbacklot/')) continue;
    const file = path.resolve(temp,entry.path);
    assert.ok(file.startsWith(temp + path.sep));
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,entry.data);
  }
  const packed = await import(pathToFileURL(path.join(temp,'node/openbacklot/apps/service/mcp.js')));
  for (const handler of [handleMcp,packed.handleMcp]) {
    const call = async (method,params = {}) => (await handler({ method,params,id:1,jsonrpc:'2.0' },{ useCases:{},caller:{kind:'host'} })).result;
    const resources = (await call('resources/list')).resources.filter(r => r.uri.startsWith('openbacklot://skills/'));
    assert.equal(resources.length,catalog.length+1);
    const read = async slug => (await call('resources/read',{uri:'openbacklot://skills/'+slug})).contents[0];
    const craft = await call('resources/read',{uri:'openbacklot://craft/K26'});
    assert.match(craft.contents[0].text,/K26 · 返修归因/);
    const index = await read('catalog');
    assert.equal(index.mimeType,'application/json');
    assert.deepEqual(JSON.parse(index.text),catalog);
    for (const e of catalog) {
      const doc = await read(e.slug);
      assert.equal(doc.text,fs.readFileSync('skills/'+e.dir+'/SKILL.md','utf8'));
      assert.ok(resources.find(r => r.uri === doc.uri).description.includes(e.boundary));
    }
  }
});
