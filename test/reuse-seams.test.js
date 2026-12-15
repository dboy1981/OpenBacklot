import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {locate,run} from '../packages/media/tools.js';
import {compareJoin,compareReplacement} from '../packages/media/reuse-seams.js';

const gray=n=>[n,n,n];
const pair=(a,b=a)=>[...gray(a),...gray(b)];
const compare=(b,c,a=b,d=c)=>compareJoin([a,b,c,d].map((rgb,i)=>({rgb:Buffer.from(rgb),time:i/10})));

test('接点提示区分均匀亮度、色偏、布局和局部运动量变化',()=>{
  assert.deepEqual(compare(pair(20),pair(20)).flags,[]);
  assert.deepEqual(compare(pair(20,40),pair(80,100)).flags,['亮度']);
  assert.deepEqual(compare([255,0,0],[0,130,0]).flags,['色偏']);
  assert.deepEqual(compare(pair(40,200),pair(200,40)).flags,['画面布局']);
  assert.deepEqual(compare(pair(40,200),pair(40,200),pair(200,40)).flags,['运动量']);
});

test('按实际时间抽取两侧画面，处理不同帧率、单边、画幅冲突和证据不足',async t=>{
  if (!locate().ffmpeg) return t.skip('本机没有 FFmpeg');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ob-reuse-seams-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const clip=async (color,size,rate)=>{
    const f=path.join(dir,color+'-'+rate+'.mp4');
    await run('ffmpeg',['-v','error','-f','lavfi','-i','color=c='+color+':s='+size+':r='+rate+':d=2','-c:v','libx264',f]);
    return f;
  };
  const a=await clip('black','160x90',24);
  const b=await clip('white','160x90',30);
  const c=await clip('green','90x160',24);
  const both=await compareReplacement(a,b,[.7,1.45],2);
  assert.equal(both.png.subarray(1,4).toString(),'PNG');
  assert.equal(both.joins.length,2);
  for(const j of both.joins){
    assert.deepEqual(j.flags,['亮度']);
    assert.ok(j.times.every((x,i)=>i<2 ? x<j.at : x>=j.at));
  }
  const one=await compareReplacement(a,a,[0,1],2);
  assert.deepEqual(one.joins.map(j=>[j.side,j.flags]),[['切出',[]]]);
  assert.deepEqual((await compareReplacement(a,b,[0,2],2)).joins,[]);
  assert.match((await compareReplacement(a,b,[.7,1.8],1)).joins[0].unknown,/时长/);
  assert.match((await compareReplacement(a,c,[.7,2],2)).joins[0].unknown,/画幅/);
  assert.match((await compareReplacement(a,b,[.01,2],2)).joins[0].unknown,/连续帧/);
});
