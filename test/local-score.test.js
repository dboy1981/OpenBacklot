import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { renderLocalScore } from '../packages/media/local-score.js';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-配乐 '));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  let n=0;
  return async (overrides = {}) => {
    const meta = await renderLocalScore({
      file:path.join(dir, '音乐 ' + n++ + '.wav'),seed:8511,style:'funk',bpm:128,duration:2.23155,...overrides
    });
    const wav = fs.readFileSync(meta.file);
    const range = (start,end) => wav.subarray(44+Math.round(start*48000)*4,44+Math.round(end*48000)*4);
    const energy = (a,b) => {
      const buf = range(a,b);
      let sum=0;
      for (let i=0;i<buf.length;i+=2) sum += buf.readInt16LE(i)**2;
      return Math.sqrt(sum/(buf.length/2))/32767;
    };
    return {meta,wav,range,energy};
  };
}

test('五种配乐均为双声道 PCM、采样点精确、无削波、首尾静音，编曲由种子复现',async t=>{
  const render = fixture(t);
  const hashes = new Set();
  for (const style of ['funk','lofi','suspense','cinematic','electronic']) {
    const {meta,wav,energy} = await render({style});
    const frames = Math.round(2.23155*48000);
    assert.equal(meta.frames,frames);
    assert.equal(meta.duration,frames/48000);
    assert.equal(wav.length,44+frames*4);
    assert.equal(wav.toString('ascii',0,4),'RIFF');
    assert.equal(wav.readUInt32LE(4),wav.length-8);
    assert.equal(wav.toString('ascii',8,16),'WAVEfmt ');
    assert.equal(wav.readUInt16LE(20),1);
    assert.equal(wav.readUInt16LE(22),2);
    assert.equal(wav.readUInt32LE(24),48000);
    assert.equal(wav.readUInt16LE(34),16);
    assert.equal(wav.readUInt32LE(40),frames*4);
    assert.equal(wav.readInt32LE(44),0);
    assert.equal(wav.readInt32LE(wav.length-4),0);
    assert.ok(energy(0,2)>.04);
    assert.ok(meta.peak>.3 && meta.peak<.9);
    assert.ok(Array.from({length:96},(_,i)=>44+i*132).some(i=>wav.readInt16LE(i)!==wav.readInt16LE(i+2)));
    hashes.add(createHash('sha256').update(wav).digest('hex'));
  }
  assert.equal(hashes.size,5);
  const a=await render();
  assert.deepEqual((await render()).wav,a.wav);
  assert.ok(!(await render({seed:8512})).wav.equals(a.wav));
});

test('分镜重音只改变切点后音乐，重叠的对白平滑压低后恢复，同种子无其他差异',async t=>{
  const render = fixture(t);
  const base=await render(), cut=await render({cues:[.72,.72]});
  assert.deepEqual(base.range(0,.72),cut.range(0,.72));
  assert.ok(!base.range(.72,.8).equals(cut.range(.72,.8)));
  const spoken=await render({dialogue:[{start:.8,end:1.55},{start:.5,end:1.24}]});
  assert.deepEqual(base.range(0,.38),spoken.range(0,.38));
  assert.ok(Math.abs(spoken.energy(.5,1.55)/base.energy(.5,1.55) - .54)<.0001);
  assert.deepEqual(base.range(1.8,2),spoken.range(1.8,2));
});

test('帽檐节拍在第 32 拍收束，长音频渲染时让出事件循环，文件不可被覆盖',async t=>{
  const render=fixture(t);
  let tick=false;
  setImmediate(()=>{ tick=true; });
  const {meta,energy}=await render({duration:15});
  assert.ok(tick);
  assert.equal(meta.frames,720000);
  const hit=31*60/128;
  assert.ok(energy(hit,hit+.09)>energy(14.90,15)*3);
  await assert.rejects(render({file:meta.file}),{code:'EEXIST'});
  assert.equal(fs.statSync(meta.file).size,2880044);
});

test('短片与极端节拍可播放，越界时长或无效参数不会创建文件',async t=>{
  const render=fixture(t);
  for(const bpm of [50,200]) {
    const sample=await render({duration:1,bpm});
    assert.equal(sample.meta.frames,48000);
    assert.ok(sample.energy(0,1)>.05);
  }
  for(const bad of [{bpm:0},{duration:0},{duration:601},{seed:0},{style:'toString'}]) await assert.rejects(render(bad), RangeError);
});
