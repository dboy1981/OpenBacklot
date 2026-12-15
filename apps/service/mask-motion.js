// Track the selected patch on real presentation timestamps. A weak or ambiguous
// match terminates this segment. Never extrapolate across cuts or occlusions.
import { probe, run } from '../../packages/media/tools.js';
import { ProjectError } from '../../packages/project/index.js';

const need = (ok, msg) => { if (!ok) throw new ProjectError('INVALID', msg); };
const round = n => Math.round(n * 1e6) / 1e6;

function locatePatch(reference, frame, width, height, seedX, seedY, px, py, r) {
  // An exhaustive local search at low resolution avoids quantizing motion to
  // two pixels. Keep a second, spatially separated match to reject repetitions.
  let best = Infinity, bx = px, by = py;
  const candidates = [];
  for (let y = Math.max(r, py - 16); y <= Math.min(height - r - 1, py + 16); y++) {
    for (let x = Math.max(r, px - 16); x <= Math.min(width - r - 1, px + 16); x++) {
      let error = 0;
      for (let j = -r; j <= r; j += 2) {
        const a = (seedY+j) * width + seedX, b = (y+j) * width + x;
        for (let i = -r; i <= r; i += 2) error += Math.abs(reference[a+i] - frame[b+i]);
      }
      error /= (r+1) ** 2;
      candidates.push([x, y, error]);
      if (error < best) { best = error; bx = x; by = y; }
    }
  }
  let other = Infinity;
  for (const [x,y,error] of candidates) if (Math.abs(x-bx) + Math.abs(y-by) > 4) other = Math.min(other, error);
  const confidence = Math.min(1 - best / 65, (other - best) / Math.max(5, other) * 2);
  return { x: bx, y: by, confidence: round(Math.max(0,confidence)) };
}

export function trackMaskSamples(samples, width, height, bounds) {
  const { left, top, right, bottom } = bounds;
  const r = Math.min(14, Math.floor((Math.min(width, height)-1)/2),
    Math.max(7, Math.ceil(Math.max((right-left)*width, (bottom-top)*height) / 2) + 2));
  const x = Math.max(r, Math.min(width-r-1, Math.floor((left+right)*width/2)));
  const y = Math.max(r, Math.min(height-r-1, Math.floor((top+bottom)*height/2)));
  const seed = samples[0], frames = [{ at: seed.at, dx: 0, dy: 0, confidence: 1 }];
  let px = x, py = y, low = 255, high = 0;
  for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
    const v = seed.data[(y+j)*width+x+i];
    low = Math.min(low, v); high = Math.max(high, v);
  }
  if (high-low < 16) return { frames, lostAt: seed.at, reason: '选区缺少纹理，请框选带边缘的区域' };
  for (const s of samples.slice(1)) {
    const match = locatePatch(seed.data, s.data, width, height, x, y, px, py, r);
    const dx = round((match.x-x)/width), dy = round((match.y-y)/height);
    if (match.confidence < 0.57 || left+dx < 0 || right+dx > 1 || top+dy < 0 || bottom+dy > 1)
      return { frames, lostAt: s.at, reason: '目标移出画面、被遮挡或匹配不确定，请在此帧重新标注' };
    frames.push({ at: s.at, dx, dy, confidence: match.confidence });
    px = match.x; py = match.y;
  }
  return { frames, lostAt: null, reason: '' };
}

export async function trackVideoMask(file, start, end, bounds, signal) {
  need(Number.isFinite(start) && start >= 0 && Number.isFinite(end) && end > start && end-start <= 10.000001, '请选择从当前帧开始、最长 10 秒的跟踪范围');
  const { left, top, right, bottom } = bounds || {};
  need([left,top,right,bottom].every(v => Number.isFinite(v) && v >= 0 && v <= 1) && left <= right && top <= bottom, '请先涂抹或框选一处目标');
  const { video } = await probe(file,{signal});
  need(video?.duration > start && end <= video.duration + 0.001, '跟踪范围超出源视频时长');
  const scale = Math.min(1, 256/Math.max(video.width, video.height));
  const w = Math.round(video.width*scale), h = Math.round(video.height*scale);
  need(w >= 16 && h >= 16, '视频画幅过小，无法跟踪');
  const seek = Math.max(0, start-0.5);
  // Preserve the frame visible at the selected time, even between two PTS.
  const { stdout, stderr } = await run('ffmpeg', ['-hide_banner','-nostats','-copyts','-start_at_zero',
    '-ss', String(seek), '-t', String(end-seek+0.1), '-i', file, '-map','0:v:0',
    '-vf', 'scale=' + w + ':' + h + ',format=gray,showinfo', '-fps_mode', 'passthrough',
    '-frames:v','720','-f','rawvideo','pipe:1'], { step: 'mask_track', signal, timeoutMs: 45000 });
  const times = [...stderr.matchAll(/\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:([^\s]+)/g)].map(m => round(Number(m[1])));
  const count = Math.min(times.length, Math.floor(stdout.length / (w*h)));
  const samples = [];
  for (let i = 0; i < count; i++) {
    const at = times[i];
    if (at > end + 0.000001) break;
    const data = stdout.subarray(i*w*h, (i+1)*w*h);
    if (at <= start + 0.000001) samples[0] = { at: start, data };
    else if (samples.length && (at-samples.at(-1).at >= 0.099999 || i === count-1 || times[i+1] > end))
      samples.push({ at, data });
  }
  need(samples.length >= 2, '所选范围内没有足够的视频帧，请调整起止时间');
  need(count < 720 || times[count-1] >= end - 0.001, '高帧率视频请缩短跟踪区间');
  return trackMaskSamples(samples, w, h, bounds);
}
