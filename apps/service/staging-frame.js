// 站位参考：同一场戏里，离本镜最近、已经采纳的那条成片的最后一帧。
// 文字写“两步外”，模型未必照做；给它看一张已经拍出来的画面，距离和机位方向稳得多。
import fs from 'node:fs';
import { adjacentInScene } from './shot-context.js';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { locate } from '../../packages/media/tools.js';

// 往前找同一场连续的镜头：优先用同一个定版视图（机位最接近）的，否则用紧挨着的上一条。
export function stagingAnchor(shots = [], shot, acceptedOf) {
  const run = [];
  let right = shot;
  for (let seq = shot.seq - 1; seq >= 1; seq--) {
    const before = shots.find(s => s.seq === seq);
    if (!adjacentInScene(before, right)) break;
    right = before;
    const media = acceptedOf(before);
    if (media) run.push({ shot: before, media });
  }
  if (!run.length) return null;
  return run.find(x => shot.scene_view && x.shot.scene_view === shot.scene_view) ?? run[0];
}

// 取成片最后一帧，存在本镜的“参考”目录下；同一条成片只取一次。取不出来就不带这张参考，不拦出片。
export function stagingFrame(root, folder, anchor) {
  const source = path.join(root, anchor.media.file);
  const output = path.join(root, folder, '参考', '站位-' + String(anchor.media.id).slice(0, 8) + '.png');
  if (fs.existsSync(output)) return output;
  const ffmpeg = locate().ffmpeg;
  if (!ffmpeg || !fs.existsSync(source)) return null;
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const tmp = output + '.part.png';
  spawnSync(ffmpeg, ['-v', 'error', '-y', '-sseof', '-0.2', '-i', source, '-frames:v', '1', '-update', '1', tmp], { timeout: 30_000 });
  if (!fs.existsSync(tmp)) return null;
  fs.renameSync(tmp, output);
  return output;
}
