import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { locate, run, probe } from '../packages/media/tools.js';
import { renderOralCut } from '../packages/media/oral-render.js';

const skip = !locate().ffmpeg || !locate().ffprobe;
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-oral-render-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return file => path.join(dir, file);
}

async function clip(file, color, size, tone, duration = 2, rate = 25) {
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=${duration}:r=${rate}`,
    '-f', 'lavfi', '-i', `sine=frequency=${tone}:duration=${duration}`, '-c:v', 'libx264', '-c:a', 'aac', file]);
}

async function colorAt(file, time) {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-ss', String(time), '-i', file, '-vf', 'crop=8:8,scale=1:1',
    '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
  return [...stdout];
}

async function toneAt(file, time) {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-ss', String(time), '-i', file, '-t', '0.1',
    '-ac', '1', '-ar', '16000', '-f', 's16le', '-']);
  let crossings = 0;
  for (let i = 2; i < stdout.length; i += 2) {
    if (stdout.readInt16LE(i - 2) < 0 && stdout.readInt16LE(i) >= 0) crossings++;
  }
  return crossings * 10;
}

test('口播渲染按成片时间插图，保留原声，支持多片源、软字幕及独立 SRT', { skip }, async t => {
  const file = fixture(t);
  const first = file('原片 1.mp4'), second = file('原片 2.mp4'), image = file('插图.png'), output = file('口播.mp4');
  await clip(first, 'blue', '128x224', 440);
  await clip(second, 'red', '224x128', 880, 2, 30);
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=lime:s=180x100', '-frames:v', '1', image]);
  const original = fs.readFileSync(first);
  const sources = [{ id: 'a', path: first, duration: 2 }, { id: 'b', path: second, duration: 2 }];
  const images = [{ id: 'img', path: image }];
  const plan = {
    keeps: [
      { sourceId: 'a', start: 0.1, end: 0.7, outputStart: 0, outputEnd: 0.6 },
      { sourceId: 'a', start: 1.1, end: 1.7, outputStart: 0.6, outputEnd: 1.2 },
      { sourceId: 'b', start: 0.3, end: 1.2, outputStart: 1.2, outputEnd: 2.1 }
    ],
    duration: 2.1,
    overlays: [{ imageId: 'img', start: 0.45, end: 1.4 }],
    captions: [{ start: 0.2, end: 0.6, text: '开场' }, { start: 1.2, end: 2, text: '第二句' }]
  };
  const result = await renderOralCut({ sources, images, plan, output, mode: 'final' });
  assert.ok(Math.abs(result.duration - plan.duration) < 0.045);
  assert.deepEqual([result.width, result.height], [128, 224]);
  assert.equal(result.subtitlePath, file('口播.srt'));
  assert.match(fs.readFileSync(result.subtitlePath, 'utf8'), /00:00:01,200 --> 00:00:02,000\n第二句/);
  assert.equal((await probe(output)).subtitles[0].codec, 'mov_text');
  assert.ok((await colorAt(output, 0.2))[2] > 225);
  assert.ok((await colorAt(output, 0.75))[1] > 225);
  assert.ok((await colorAt(output, 1.26))[1] > 225);
  assert.ok((await colorAt(output, 1.6))[0] > 225);
  assert.ok(Math.abs(await toneAt(output, 0.75) - 440) <= 15);
  assert.ok(Math.abs(await toneAt(output, 1.26) - 880) <= 15);
  await assert.rejects(renderOralCut({ sources, images, plan, output: first }), /已存在/);
  assert.deepEqual(fs.readFileSync(first), original);
  await assert.rejects(renderOralCut({ sources, images: [{ id: 'img', path: file('缺图.png') }], plan, output: file('bad.mp4') }));
  assert.deepEqual(fs.readdirSync(path.dirname(first)).filter(s => /^bad|^\.oral-/.test(s)), []);
});

test('口播连续百次非整帧剪接无累计漂移，旋转的手机素材按显示方向导出', { skip }, async t => {
  const file = fixture(t);
  await clip(file('横.mp4'), 'blue', '160x96', 440, 14, 30);
  try {
    await run('ffmpeg', ['-v', 'error', '-display_rotation', '90', '-i', file('横.mp4'), '-c', 'copy', file('竖.mp4')]);
  } catch (error) {
    if (!error.message.includes('display_rotation')) throw error;
    await run('ffmpeg', ['-v', 'error', '-i', file('横.mp4'), '-c', 'copy', '-metadata:s:v:0', 'rotate=90', file('竖.mp4')]);
  }
  const sources = [{ id: 'a', path: file('竖.mp4'), duration: 14 }];
  const keeps = Array.from({ length: 100 }, (_, i) => ({
    sourceId: 'a', start: i * 0.14, end: i * 0.14 + 0.091, outputStart: i * 0.091, outputEnd: (i + 1) * 0.091
  }));
  const output = file('preview.mp4');
  const result = await renderOralCut({ sources, plan: { keeps, duration: 9.1 }, output });
  assert.deepEqual([result.width, result.height], [96, 160]);
  const { audio, video, subtitles } = await probe(output);
  assert.ok(Math.abs(video.duration - audio.duration) <= 0.035);
  assert.ok(Math.abs(audio.duration - 9.1) < 0.01);
  assert.equal(subtitles.length, 0);
  assert.equal(result.subtitlePath, undefined);
  assert.equal(fs.existsSync(file('preview.srt')), false);
});

test('口播渲染拒绝越界时间、不连续方案及缺失插图', async () => {
  const sources = [{ id: 1, path: 'example.mp4', duration: 1 }];
  const keep = { sourceId: 1, start: 0, end: 1, outputStart: 0, outputEnd: 1 };
  const attempt = (patch, overlays) => renderOralCut({ sources, plan: { keeps: [{ ...keep, ...patch }], duration: 1, overlays }, output: 'unused.mp4' });
  await assert.rejects(attempt({ end: 2 }), /超出原片/);
  await assert.rejects(attempt({ outputStart: 0.4 }), /不连续/);
  await assert.rejects(attempt({}, [{ imageId: 'missing', start: 0, end: 0.5 }]), /插图缺失/);
});

test('口播单片源删去中间失误时，画面与原声都跳过错误内容', { skip }, async t => {
  const file = fixture(t);
  const input = file('takes.mp4'), output = file('clean.mp4');
  await run('ffmpeg', ['-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:d=1.5:r=30',
    '-f', 'lavfi', '-i', "aevalsrc=0.2*sin(2*PI*t*if(lt(t\\,0.5)\\,440\\,if(lt(t\\,1)\\,880\\,1320))):d=1.5",
    '-vf', "drawbox=c=red:t=fill:enable='between(t,0.5,1)',drawbox=c=lime:t=fill:enable='gte(t,1)'",
    '-c:v', 'libx264', '-c:a', 'aac', input]);
  const keeps = [
    { sourceId: 'v', start: 0, end: 0.5, outputStart: 0, outputEnd: 0.5 },
    { sourceId: 'v', start: 1, end: 1.5, outputStart: 0.5, outputEnd: 1 }
  ];
  await renderOralCut({ sources: [{ id: 'v', path: input, duration: 1.5 }], plan: { keeps, duration: 1 }, output });
  assert.ok((await colorAt(output, 0.2))[2] > 225);
  assert.ok((await colorAt(output, 0.7))[1] > 225);
  assert.ok(Math.abs(await toneAt(output, 0.2) - 440) <= 15);
  assert.ok(Math.abs(await toneAt(output, 0.7) - 1320) <= 15);
});
