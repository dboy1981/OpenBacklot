import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProjectError, shotSlot } from '../../packages/project/index.js';
import { detectMedia } from '../../packages/production/media-format.js';
import { probe } from '../../packages/media/tools.js';

export const isPreviz = use => ['previz_still','previz_video'].includes(use);
export function previzRef(project,episode,shot,use,print) {
  const row = project.media.getPreviz(shotSlot(episode,shot.id,use));
  if (!row) return null;
  return { mediaId:row.media, name:use === 'previz_still' ? '白模构图' : '白模预演', role:use, legend:row.legend,
    path:path.join(project.root,row.version.file), current:row.fingerprint===print };
}
export async function validatePreviz(bytes,use,duration) {
  const format = detectMedia(bytes);
  const fail = message => { throw new ProjectError('INVALID',message); };
  if (bytes.length > 50*1024*1024) fail('白模文件上限 50 MB');
  if (use === 'previz_still') {
    if (format?.kind !== 'image') fail('白模静帧须为 PNG、JPEG 或 WebP');
  } else if (format?.ext !== '.mp4') fail('白模预演须为 MP4');
  if (use === 'previz_video') {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(),'ob-previz-'));
    try {
      const file = path.join(dir,'clip.mp4');
      await fs.writeFile(file,bytes);
      const meta = await probe(file);
      const v = meta.video;
      if (!v || !Number.isFinite(meta.duration) || meta.duration < 2 || meta.duration > 30.05 ||
          Math.abs(meta.duration-duration)>1 || v.fps<24 || v.fps>60.01 || v.width*v.height<614*664 ||
          Math.min(v.width,v.height)<300 || Math.max(v.width,v.height)>6000 || v.width/v.height<0.4 || v.width/v.height>2.5)
        fail('参考片需 2–30 秒、与分镜时长相差至多 1 秒、24–60 fps、边长 300–6000、宽高比 0.4–2.5、至少 407696 像素');
    } finally { await fs.rm(dir,{recursive:true,force:true}); }
  }
  return format;
}
