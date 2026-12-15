// Tier 1 本地零模型费用 2.5D 镜头直出执行器（Static 2.5D Renderer）。
// 默认采用 2× 超采样三次余弦缓动（Ease-In-Out）推摇 + 镜头呼吸微暗角 + 环境底噪/配音混流；
// 若本机配置了可选的深度视差推理脚本（OPENBACKLOT_DEPTH25D_BIN），则优先调用真深度分层视差渲染。
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { run, probe, MediaError } from './tools.js';

const execFileAsync = promisify(execFile);

export const STATIC_25D_MOTIONS = ['auto', 'push_in', 'pull_out', 'pan_right', 'pan_left', 'breathe'];

const DIMENSIONS = {
  portrait: [720, 1280],
  '9:16': [720, 1280],
  landscape: [1280, 720],
  '16:9': [1280, 720],
  square: [720, 720],
  '1:1': [720, 720],
  cinema: [1280, 548],
  '21:9': [1280, 548]
};

let cachedEncoder = null;
async function pickVideoEncoder(signal) {
  if (!cachedEncoder) {
    const list = (await run('ffmpeg', ['-hide_banner', '-encoders'], { step: 'check_tools', signal, timeoutMs: 20_000 })).stdout.toString();
    cachedEncoder = list.includes(' libx264 ') ? 'libx264' : list.includes(' h264_videotoolbox ') ? 'h264_videotoolbox' : 'mpeg4';
  }
  if (cachedEncoder === 'libx264') return ['-c:v', 'libx264', '-preset', 'fast', '-crf', '19', '-pix_fmt', 'yuv420p'];
  if (cachedEncoder === 'h264_videotoolbox') return ['-c:v', 'h264_videotoolbox', '-b:v', '4M', '-pix_fmt', 'yuv420p'];
  return ['-c:v', 'mpeg4', '-q:v', '3', '-pix_fmt', 'yuv420p'];
}

export function inferStatic25DMotion({ motionPreset = 'auto', framing = '', camera = '' } = {}) {
  if (motionPreset && motionPreset !== 'auto' && STATIC_25D_MOTIONS.includes(motionPreset)) {
    return motionPreset;
  }
  const cam = String(camera || '');
  const frm = String(framing || '');
  if (/拉远|后拉|pull\s*out/iu.test(cam)) return 'pull_out';
  if (/右摇|向右|横移右|pan\s*right/iu.test(cam)) return 'pan_right';
  if (/左摇|向左|横移左|pan\s*left/iu.test(cam)) return 'pan_left';
  if (/推近|缓推|微推|push\s*in/iu.test(cam) || /特写|近景/u.test(frm)) return 'push_in';
  if (/全景|远景|空镜/u.test(frm)) return 'pull_out';
  return 'breathe';
}

export async function renderStatic25D({
  inputFile,
  outputFile,
  duration = 3,
  aspectRatio = 'portrait',
  width = null,
  height = null,
  motionPreset = 'auto',
  framing = '',
  camera = '',
  audioFile = null,
  addRoomTone = true,
  fps = 24,
  signal,
  step = 'static_25d'
} = {}) {
  if (!inputFile || !fs.existsSync(inputFile)) {
    throw new MediaError('INPUT_INVALID', 'static_25d 源首帧图片不存在', { step });
  }
  if (!outputFile) {
    throw new MediaError('INPUT_INVALID', 'static_25d 缺少输出文件路径', { step });
  }
  const dur = Math.max(0.8, Math.min(30, Number(duration) || 3));
  const rate = Math.max(12, Math.min(60, Math.round(Number(fps) || 24)));
  const [defW, defH] = DIMENSIONS[aspectRatio] ?? DIMENSIONS.portrait;
  const W = Math.floor((Number(width) || defW) / 2) * 2;
  const H = Math.floor((Number(height) || defH) / 2) * 2;
  const motion = inferStatic25DMotion({ motionPreset, framing, camera });

  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  const part = `${outputFile}.${process.pid}.${Date.now()}.part.mp4`;

  // 可选增强层：本机安装了深度视差渲染器时优先调用（失败自动优雅降级至纯 FFmpeg 管线）
  const depthBin = process.env.OPENBACKLOT_DEPTH25D_BIN;
  if (depthBin && fs.existsSync(depthBin)) {
    try {
      await execFileAsync(depthBin, [
        '--input', inputFile,
        '--output', part,
        '--duration', dur.toFixed(3),
        '--width', String(W),
        '--height', String(H),
        '--fps', String(rate),
        '--motion', motion,
        ...(audioFile && fs.existsSync(audioFile) ? ['--audio', audioFile] : [])
      ], { timeout: 120_000, signal });
      if (fs.existsSync(part) && fs.statSync(part).size > 0) {
        fs.renameSync(part, outputFile);
        const info = await probe(outputFile, { step, signal });
        return {
          output: outputFile,
          engine: 'depth-parallax',
          motion,
          duration: info.video?.duration ?? info.duration ?? dur,
          width: info.video?.width ?? W,
          height: info.video?.height ?? H,
          size: info.size ?? fs.statSync(outputFile).size
        };
      }
    } catch {
      fs.rmSync(part, { force: true });
    }
  }

  const totalFrames = Math.max(2, Math.round(dur * rate));
  const N = Math.max(1, totalFrames - 1);
  const ease = `(0.5-0.5*cos(PI*on/${N}))`;
  let zpExpr;
  if (motion === 'push_in') {
    zpExpr = `z='1.0+0.085*${ease}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`;
  } else if (motion === 'pull_out') {
    zpExpr = `z='1.085-0.085*${ease}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`;
  } else if (motion === 'pan_right') {
    zpExpr = `z='1.08':x='(iw-iw/zoom)*${ease}':y='ih/2-(ih/zoom/2)'`;
  } else if (motion === 'pan_left') {
    zpExpr = `z='1.08':x='(iw-iw/zoom)*(1-${ease})':y='ih/2-(ih/zoom/2)'`;
  } else {
    zpExpr = `z='1.02+0.03*sin(PI*on/${N})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`;
  }

  const superW = W * 2;
  const superH = H * 2;
  const vf = [
    `scale=${superW}:${superH}:force_original_aspect_ratio=increase`,
    `crop=${superW}:${superH}`,
    `zoompan=${zpExpr}:d=${totalFrames}:s=${W}x${H}:fps=${rate}`,
    'vignette=PI/9',
    'format=yuv420p'
  ].join(',');

  const hasVoice = Boolean(audioFile && fs.existsSync(audioFile));
  const args = ['-nostdin', '-y', '-v', 'error', '-i', inputFile];
  if (hasVoice) {
    args.push('-i', audioFile);
  } else if (addRoomTone !== false) {
    args.push('-f', 'lavfi', '-i', `aevalsrc=0.0012*sin(2*PI*58*t)+0.0006*sin(2*PI*116*t):c=stereo:s=44100:d=${dur.toFixed(3)}`);
  }

  args.push('-vf', vf);
  if (hasVoice) {
    args.push('-af', `apad=whole_dur=${dur.toFixed(3)},atrim=0:${dur.toFixed(3)},aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo`, '-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac', '-b:a', '128k');
  } else if (addRoomTone !== false) {
    args.push('-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac', '-b:a', '96k');
  } else {
    args.push('-an');
  }
  args.push(...(await pickVideoEncoder(signal)), '-r', String(rate), '-t', dur.toFixed(3), '-movflags', '+faststart', part);

  try {
    await run('ffmpeg', args, { step, signal, timeoutMs: 90_000 });
    fs.renameSync(part, outputFile);
    const info = await probe(outputFile, { step, signal });
    return {
      output: outputFile,
      engine: 'ffmpeg-25d-lite',
      motion,
      duration: info.video?.duration ?? info.duration ?? dur,
      width: info.video?.width ?? W,
      height: info.video?.height ?? H,
      size: info.size ?? fs.statSync(outputFile).size
    };
  } finally {
    fs.rmSync(part, { force: true });
  }
}
