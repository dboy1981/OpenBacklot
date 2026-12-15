// 声音样本的格式与时长规则，以及哪一镜带说话人的音色参考。
import test from 'node:test';
import assert from 'node:assert/strict';
import {voiceSampleFormat,voiceSampleDuration,voiceReference,VOICE_MIN_SECONDS,VOICE_MAX_SECONDS} from '../packages/production/voice.js';

const character={type:'character',name:'甲'};
const wav=()=>{const b=Buffer.alloc(44);b.write('RIFF');b.write('WAVE',8);return b;};

test('只有角色能设声音样本，只收 MP3 或 WAV',()=>{
  assert.equal(voiceSampleFormat(character,wav()),'.wav');
  assert.equal(voiceSampleFormat(character,Buffer.from('ID3\x04','latin1')),'.mp3');
  assert.throws(()=>voiceSampleFormat({type:'scene',name:'悬崖'},wav()),/只有角色/);
  assert.throws(()=>voiceSampleFormat(character,Buffer.alloc(0)),/没有收到音频文件/);
  assert.throws(()=>voiceSampleFormat(character,Buffer.from('OggS\x00\x02','latin1')),/只支持 MP3 或 WAV/);
  const error=(()=>{try{voiceSampleFormat(character,Buffer.from('x'));}catch(e){return e;}})();
  assert.equal(error.status,400);
});

test('时长 2–15 秒；量不出时长就跳过；存下后设定回到草稿重新审核',()=>{
  assert.deepEqual([VOICE_MIN_SECONDS,VOICE_MAX_SECONDS],[2,15]);
  assert.deepEqual(voiceSampleDuration(8),{status:'draft',seconds:8});
  assert.deepEqual(voiceSampleDuration(null),{status:'draft'});
  assert.throws(()=>voiceSampleDuration(1.24),/2–15 秒之间，这段音频是 1\.2 秒/);
  assert.throws(()=>voiceSampleDuration(15.5),/15\.5 秒/);
  assert.throws(()=>voiceSampleDuration(NaN),/秒之间/);
});

test('有台词、说话人的声音样本已过审、至少带一张参考图且不是首帧模式，才带音色参考',()=>{
  const assets=[{type:'character',name:'甲',status:'approved',voice_file:'1/voice-1-a.wav'},{type:'character',name:'乙',status:'draft',voice_file:'1/voice-2-a.wav'},{type:'scene',name:'甲'}];
  const shot={line:'抓紧！',speaker:'甲'};
  assert.equal(voiceReference(shot,assets,{imageCount:2}).voice_file,'1/voice-1-a.wav');
  assert.equal(voiceReference({...shot,line:''},assets,{imageCount:2}),null,'没有台词');
  assert.equal(voiceReference({...shot,speaker:'乙'},assets,{imageCount:2}),null,'样本没过审');
  assert.equal(voiceReference({...shot,speaker:'丙'},assets,{imageCount:2}),null);
  assert.equal(voiceReference(shot,assets,{imageCount:0}),null,'只有音频没有参考图，Seedance 2.0 不收');
  assert.equal(voiceReference(shot,assets,{imageCount:2,firstFrame:true}),null,'首帧模式不能带');
  assert.equal(voiceReference(shot,assets,{imageCount:2,useImages:false}),null);
});
