import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { locate, run } from '../packages/media/tools.js';
import { oralAsrStatus, transcribeOral } from '../packages/media/oral-asr.js';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-oral-test-'));
  const names = ['OPENBACKLOT_WHISPER_MODEL', 'OPENBACKLOT_WHISPER_CLI'];
  const old = names.map(name => process.env[name]);
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    names.forEach((name, i) => {
      if (old[i] === undefined) delete process.env[name];
      else process.env[name] = old[i];
    });
  });
  process.env.OPENBACKLOT_WHISPER_CLI = path.join(dir, 'fake-whisper');
  process.env.OPENBACKLOT_WHISPER_MODEL = path.join(dir, 'model.bin');
  return dir;
}

test('口播未装模型时不把静音分析当作语音转写', async t => {
  fixture(t);
  assert.equal(oralAsrStatus().available, false);
  await assert.rejects(transcribeOral('missing.mp4'), { code: 'ASR_UNAVAILABLE' });
});

const skip = process.platform === 'win32' || !locate().ffmpeg || !locate().ffprobe;
async function fakeTool(t, python = false) {
  const dir = fixture(t);
  const input = path.join(dir, 'demo audio.wav');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=2', input]);
  if (python) process.env.OPENBACKLOT_WHISPER_MODEL = path.join(dir, 'model.pt');
  const model = process.env.OPENBACKLOT_WHISPER_MODEL;
  const cli = process.env.OPENBACKLOT_WHISPER_CLI;
  // The stub treats local weights as the prepared JSON result.
  fs.writeFileSync(cli, [
    '#!' + ['/usr','bin','env'].join('/') + ' node',
    "const fs = require('node:fs'), path = require('node:path');",
    'const args = process.argv.slice(2);',
    'const read = k => args[args.indexOf(k) + 1];',
    "const py = args.includes('--model');",
    "const output = py ? path.join(read('--output_dir'), 'audio.json') : read('-of') + '.json';",
    "fs.copyFileSync(read(py ? '--model' : '-m'), output);",
    "fs.writeFileSync(__filename + '.path', output);"
  ].join('\n'), { mode: 0o700 });
  return { input, model, cli };
}

test('whisper.cpp 合并跨词元的汉字、按真实时间拆句并清理音频', { skip }, async t => {
  const { input, model, cli } = await fakeTool(t);
  const token = (text, from, to) => ({ text, offsets: { from, to } });
  const data = { transcription: [{ ...token('介绍，售价。', 100, 2200), tokens: [
    token('介', 100, 250), token('FIRST', 250, 450), token('LAST', 450, 600),
    token('，', 600, 600), token('售价', 1100, 2150), token('。', 2150, 2150)
  ] }] };
  const bytes = Buffer.from('绍').toString('latin1');
  fs.writeFileSync(model, Buffer.from(JSON.stringify(data)).toString('latin1')
    .replace('FIRST', bytes.slice(0, 2)).replace('LAST', bytes.slice(2)), 'latin1');
  assert.equal(oralAsrStatus().available, true);
  const { engine, segments } = await transcribeOral(input);
  assert.equal(engine, 'whisper-cli');
  assert.deepEqual(segments.map(({ text, start, end }) => [text, start, end]), [['介绍，', 0.1, 0.6], ['售价。', 1.1, 2]]);
  assert.deepEqual(segments[0].words[1], { text: '绍，', start: 0.25, end: 0.6 });
  assert.equal(fs.existsSync(path.dirname(fs.readFileSync(cli + '.path', 'utf8'))), false);
  fs.writeFileSync(model, JSON.stringify({ transcription: [token('[BLANK_AUDIO]', 0, 1400)] }));
  await assert.rejects(transcribeOral(input), { code: 'ASR_EMPTY' });
  fs.writeFileSync(model, JSON.stringify({ transcription: [token('(字幕製作:貝爾)', 0, 1400)] }));
  await assert.rejects(transcribeOral(input), { code: 'ASR_EMPTY' });
  fs.writeFileSync(model, 'invalid output');
  await assert.rejects(transcribeOral(input), { code: 'ASR_FAILED' });
  await assert.rejects(transcribeOral(input, { signal: AbortSignal.abort() }), { code: 'INTERRUPTED' });
});

test('本地 Python Whisper 读取秒级时间，无词级证据时保留原句', { skip }, async t => {
  const { input, model } = await fakeTool(t, true);
  fs.writeFileSync(model, JSON.stringify({ segments: [{ start: 0.5, end: 1.9, text: '重新开始', tokens: [3, 15] }] }));
  assert.deepEqual(await transcribeOral(input, { language: 'auto' }), {
    engine: 'whisper', segments: [{ start: 0.5, end: 1.9, text: '重新开始' }]
  });
});

test('一个汉字没有独立时长时仍保留整句，并在改口处按已有时间拆句', { skip }, async t => {
  const { input, model } = await fakeTool(t);
  const token = (text, from, to) => ({ text, offsets: { from, to } });
  fs.writeFileSync(model,JSON.stringify({transcription:[{...token('三百元，不对，二百九十九元。',0,2000),tokens:[
    token('三百元，',0,500),token('不对，',500,1000),token('二百九',1000,1500),token('十',1500,1500),token('九元。',1500,2000)
  ]}]}));
  const { segments } = await transcribeOral(input);
  assert.deepEqual(segments.map(s => s.text),['三百元，','不对，','二百九十九元。']);
  assert.deepEqual(segments.map(s => s.start),[0,.5,1]);
});

test('口播、歌曲、短剧字幕共享本地模型与时间，跨片段不重复整段字幕', {skip}, async t=>{
  const {detectLocalAsr,alignDialogueToAudio}=await import('../packages/media/asr-align.js');
  const {detectLyricsAsr,transcribeSong}=await import('../packages/media/song-analysis.js');
  const {input,model}=await fakeTool(t,true);
  const segments=[{start:0.1,end:0.5,text:'你好'},{start:1,end:1.7,text:'再见'}];
  fs.writeFileSync(model,JSON.stringify({segments:segments.map(s=>({...s,words:[{...s,word:s.text}]}))}));
  assert.equal(detectLocalAsr().model,model);
  assert.equal(detectLyricsAsr().model,model);
  assert.equal((await transcribeOral(input)).segments.length,2);
  assert.deepEqual((await transcribeSong(input)).segments,segments);
  const aligned=await alignDialogueToAudio({file:input,offset:1});
  assert.equal(aligned.engine,'whisper');
  assert.deepEqual(aligned.cues.map(c=>c.text),['你好','再见']);
  assert.deepEqual(aligned.words.map(w=>w.start),[1.1,2]);
  await assert.rejects(alignDialogueToAudio({file:input,signal:AbortSignal.abort()}),{name:'AbortError'});
});

test('词级说话人变化拆开相邻句，保留匿名标签', {skip}, async t=>{
  const {input,model}=await fakeTool(t,true);
  fs.writeFileSync(model,JSON.stringify({segments:[{start:0,end:2,text:'出发出发',words:[
    {word:'出发',start:0,end:.8,speaker:'SPEAKER_00'},{word:'出发',start:.85,end:1.6,speaker:'SPEAKER_01'}]}]}));
  assert.deepEqual((await transcribeOral(input)).segments.map(s=>s.speaker),['SPEAKER_00','SPEAKER_01']);
});
