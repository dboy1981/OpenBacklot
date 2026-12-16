import path from 'node:path';
import { frameAt, compareFramePair, run } from './tools.js';
import { buildFramesContactSheet } from './post-repair.js';

// One opening frame per segment. Page numbers are stored with the preview,
// never absolute paths, so the work can be moved to another computer.
export async function comicSheets({ shots, segments, staging, cache, digest, signal }) {
  const pages = [], comparisons = [], unavailable = [];
  let previous;
  for (let start = 0; start < shots.length; start += 12) {
    const frames = [];
    for (let i = start; i < Math.min(start + 12, shots.length); i++) {
      const row = shots[i];
      const file = path.join(staging, 'comic-' + i + '.png');
      try {
        await frameAt(segments[i], 0, file, { signal, width: 300 });
        frames.push({ path: file, seq: row.seq });
        if (row.source.kind === 'image' && previous?.row.source.kind === 'image' && row.scene && row.scene === previous.row.scene) {
          const { ssim, lumaDrift, chromaDrift } = await compareFramePair(previous.file, file, { signal });
          comparisons.push({ from: previous.row.seq, to: row.seq, ssim, lumaDrift, chromaDrift,
            flags: [...(ssim >= 0.98 ? ['near_duplicate'] : []),
              ...(lumaDrift > 14 || chromaDrift > 8 ? ['lighting_change'] : [])] });
        }
        previous = { row, file };
      } catch (error) {
        if (signal?.aborted) throw error;
        previous = null;
        unavailable.push(row.seq);
      }
    }
    if (!frames.length) continue;
    const page = pages.length + 1;
    const output = path.join(cache, 'comic-' + digest + '-' + page + '.jpg');
    try {
      // The sheet renderer expects at least two inputs. A single final tile
      // can instead be extracted from its segment at the same resolution.
      if (frames.length === 1) {
        await run('ffmpeg', ['-v', 'error', '-y', '-i', frames[0].path, '-frames:v', '1', output], { signal, step: 'frames' });
      } else {
        const sheet = await buildFramesContactSheet({ frames, columns: 4, tileWidth: 300, output, signal });
        if (!sheet) throw new Error('sheet unavailable');
      }
      pages.push({ page, seqs: frames.map(f => f.seq) });
    } catch (error) {
      if (signal?.aborted) throw error;
      unavailable.push(...frames.map(f => f.seq));
    }
  }
  return { pages, comparisons, unavailable: [...new Set(unavailable)] };
}
