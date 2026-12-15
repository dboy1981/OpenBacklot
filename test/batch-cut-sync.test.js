import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { createDelivery } from '../apps/service/delivery.js';
import { contentTarget, shotSlot } from '../packages/project/index.js';
import { submissionMark } from '../packages/production/shot-prompt-template.js';
import { buildSrt, formatFor, renderShot } from '../packages/media/compose.js';
import { locate, probe, run } from '../packages/media/tools.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-batch-cut-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, '.openbacklot/cut-plans/E001.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const shot = { id: 's001', seq: 1, duration: 10, line: '你来了。 坐吧。',
    video_prompt: submissionMark + '\n镜头1【近景】0–4秒：林夏推门说{你来了。}\n镜头2【中景】4–10秒：林夏低声说{坐吧。}' };
  const video = { id: 'v', digest: 'v', number: 1 };
  const voice = { id: 'a', digest: 'a', number: 1 };
  const project = {
    root,
    view: target => ({ accepted: target === contentTarget('storyboard', 1) ? 'board' : null }),
    read: () => ({ bytes: JSON.stringify({ shots: [shot] }) }),
    media: {
      listSlot(slot) {
        const source = slot === shotSlot(1, shot.id, 'video') ? video : slot === shotSlot(1, shot.id, 'voice') ? voice : null;
        return { accepted: source?.id ?? null, versions: source ? [source] : [] };
      },
      reviewsFor: () => []
    }
  };
  const delivery = createDelivery({});
  const plan = (edit, timeline = false) => {
    fs.writeFileSync(file, JSON.stringify({ timeline, shots: [{ shotId: shot.id, seq: 1, ...edit }] }));
    return delivery.cutManifest(project, { template: 'delivery', spec: { episode: 1 } }).manifest.shots[0];
  };
  return { root, shot, video, plan };
}

test('带分时台词的连场按普通方案入出点剪辑，字幕与整集时间轴一致', t => {
  const { plan, video } = fixture(t);
  video.usableRanges = [{ start: 0, end: 1 }];
  const edit = { in: 2, out: 8 };
  const row = plan(edit);
  assert.deepEqual(row, plan(edit, true));
  assert.equal(row.start, 2);
  assert.equal(row.limit, 6);
  assert.equal(row.plannedDuration, 6);
  assert.deepEqual(row.cues, [{ start: 0, end: 2, text: '你来了。' }, { start: 2, end: 6, text: '坐吧。' }]);
  assert.deepEqual(plan({ keepSegments: [{ start: 2, end: 8 }] }), row);
  const endOnly = plan({ out: 2 });
  assert.deepEqual(endOnly.cues, [{ start: 0, end: 2, text: '你来了。' }]);
  assert.deepEqual(plan({ in: 6 }).cues, [{ start: 0, end: 4, text: '坐吧。' }]);
});

test('连场按人工可用段剪辑，去掉中间和未出场的字幕，变速只换算一次', t => {
  const { plan, video, shot } = fixture(t);
  const ranges = [{ start: 1, end: 3 }, { start: 7, end: 8 }];
  video.usableRanges = ranges;
  const row = plan({ speed: 2 });
  assert.deepEqual(row.keepSegments, ranges);
  assert.equal(row.plannedDuration, 3);
  assert.deepEqual(row.cues, [{ start: 0, end: 2, text: '你来了。' }, { start: 2, end: 3, text: '坐吧。' }]);
  assert.match(buildSrt([row], [1.5]), /00:00:01,000 --> 00:00:01,500\n坐吧。/);
  video.usableRanges = [{ start: 0, end: 3 }];
  assert.deepEqual(plan({ keepSegments: ranges, speed: 2 }), row);
  shot.video_prompt = shot.video_prompt.replace('说{你来了。}', '点头');
  shot.line = '坐吧。';
  const silent = plan({});
  assert.equal(silent.line, '');
  assert.equal(buildSrt([silent], [3]), '');
  assert.equal(silent.voiceOffset, 4);
  delete video.usableRanges;
  const whole = plan({});
  assert.equal(whole.timelineClip, undefined);
  assert.equal(whole.limit, null);
  assert.equal(whole.cues[0].start, 4);
});

const tools = locate();
test('真实多段剪辑先对齐外配音再删段，静音、说话与字幕同步，画面不为配音定格', { skip: !tools.ffmpeg || !tools.ffprobe }, async t => {
  const { root, plan, shot } = fixture(t);
  shot.video_prompt = shot.video_prompt.replace('说{你来了。}', '点头');
  shot.line = '坐吧。';
  const row = plan({ keepSegments: [{ start: 1, end: 2 }, { start: 4, end: 5 }], speed: 1.25 });
  assert.equal(row.voiceOffset, 4);
  assert.deepEqual(row.cues, [{ start: 1, end: 2, text: '坐吧。' }]);
  const file = path.join(root, 'source.mp4'), voice = path.join(root, 'voice.wav'), output = path.join(root, 'output.mp4');
  await run('ffmpeg', ['-v','error','-f','lavfi','-i','color=black:s=160x90:r=24:d=6','-f','lavfi','-i','sine=duration=6',
    '-c:v','libx264','-preset','ultrafast','-c:a','aac',file]);
  await run('ffmpeg', ['-v','error','-f','lavfi','-i','sine=frequency=880:duration=2', voice]);
  const result = await renderShot({ ...row, source: { kind: 'video', file }, voice, format: formatFor('preview'), output });
  assert.equal(result.held, 0);
  assert.ok(Math.abs((await probe(output)).duration - 1.6) < 0.1);
  const { stdout } = await run('ffmpeg', ['-v','error','-i',output,'-vn','-ar','8000','-ac','1','-f','s16le','pipe:1']);
  const peak = (from, to) => {
    let max = 0;
    for (let i = from * 8000; i < to * 8000; i++) max = Math.max(max, Math.abs(stdout.readInt16LE(i * 2)));
    return max;
  };
  assert.ok(peak(0.1, 0.65) < 100);
  assert.ok(peak(0.95, 1.4) > 1000);
  assert.match(buildSrt([row], [result.duration]), /00:00:00,800 --> 00:00:01,600\n坐吧。/);
});
