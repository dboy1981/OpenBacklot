import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL('../plugins/cindy/' + path, import.meta.url), 'utf8');
const workflow = read('manual/workflow/MANUAL.md');

test('纯剪辑短入口可以直接查任务和素材，每个专题独立可读',()=>{
  const index=read('manual/workflow/references/edit.md');
  assert.ok(Buffer.byteLength(index)<4000);
  for(const term of ['jobId','waitMs','scope:"assets"','at:2.5','previewId','op:"render"'])assert.ok(index.includes(term));
  const files=new Set(index.match(/edit-[a-z]+\.md/g));
  const pages=[...files].map(name=>read('manual/workflow/references/'+name));
  for(const page of pages){
    assert.match(page,/^# .+\n/);
    assert.ok(Buffer.byteLength(page)<9000);
  }
  for(const term of ['scope:"similar"','sync:true','op:"pauses"','op:"lyrics"','op:"repair"','op:"story"','op:"auto"','op:"patch"'])
    assert.ok(pages.some(text=>text.includes(term)),term);
});

test('按需读取试拍等专题，默认流程不加载口播、剪辑等完整操作', () => {
  const references = [...workflow.matchAll(/path:"(workflow\/references\/[a-z-]+\.md)"/g)].map(match => match[1]);
  const topics = ['avatar', 'director', 'finishing', 'motion-comic', 'music-video', 'oral', 'publish', 'score', 'trial'];
  assert.deepEqual([...new Set(references)].sort(), topics.map(name => 'workflow/references/' + name + '.md'));
  for (const path of references) {
    const topic = read('manual/' + path);
    assert.match(topic, /^# .+\n/);
    assert.ok(!workflow.includes(topic.trim()));
  }
  assert.ok(Buffer.byteLength(workflow) < 6_000);
});
