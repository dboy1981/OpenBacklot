import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { run, probe } from '../packages/media/tools.js';
import { spliceTakesLocal } from '../packages/media/post-repair.js';

test('工作站拼镜后还可以裁切、删段、变速、微推和拉色，只产出一条成品', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-splice-edit-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const [openingFile, endingFile, output] = ['a', 'b', 'edited'].map(n => path.join(dir, n + '.mp4'));
  for (const [file, color] of [[openingFile, 'red'], [endingFile, 'blue']]) {
    await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=160x240:r=30:d=4',
      '-f', 'lavfi', '-i', 'sine=duration=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', file]);
  }
  const opts = { openingFile, endingFile, output, cutSeconds: 2, endingStart: 1 };
  const edited = await spliceTakesLocal({ ...opts, operations: {
    headCut: 0.5, tailCut: 0.5, cutRanges: [{ start: 1, end: 1.5 }], speed: 1.5, zoomEnd: 1.2, colorAnchor: true
  } });
  assert.deepEqual(edited.segments.map(s => [s.source, s.start, s.end]), [['opening', 0, 2], ['ending', 1, 4]]);
  assert.deepEqual(edited.applied.map(a => a.op), ['splice_takes', 'trim_edges', 'cut_ranges', 'speed', 'color_anchor', 'digital_push']);
  const info = await probe(output);
  assert.ok(Math.abs(info.video.duration - 3.5 / 1.5) < 0.08, String(info.video.duration));
  assert.ok(Math.abs(info.audio.duration - info.video.duration) < 0.1);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a.mp4', 'b.mp4', 'edited.mp4']);
  const same = await spliceTakesLocal({ ...opts, endingFile: openingFile, operations: { colorAnchor: true } });
  assert.deepEqual(same.applied.map(a => a.op), ['splice_takes']);
  await assert.rejects(spliceTakesLocal({ ...opts, operations: { headCut: 9 } }), /至少需保留/);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a.mp4', 'b.mp4', 'edited.mp4']);
});
