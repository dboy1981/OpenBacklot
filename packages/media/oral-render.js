// 一次解码每个口播文件。用成片的累计时间量化每段的帧数，避免每次剪切损失半帧后逐渐错位。
import fs from 'node:fs';
import path from 'node:path';
import { MediaError, probe, run } from './tools.js';
import { stamp } from './compose.js';
import { applyCaptionOverlayToVideo, hasCaptionOrCalloutOverlay } from './overlay-render.js';

const step = 'oral_render';
function check(ok, message) {
  if (!ok) throw new MediaError('INPUT_INVALID', message, { step });
}

async function outputFormat(file, mode, signal) {
  // 手机常把横向编码的画面配上旋转矩阵。FFmpeg 解码时自动旋转，画布也要按显示方向计算。
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'stream=width,height,avg_frame_rate,sample_aspect_ratio:stream_side_data=rotation:stream_tags=rotate', '-of', 'json', path.resolve(file)], { step, signal });
  const stream = JSON.parse(stdout).streams?.[0];
  check(stream?.width && stream.height, '口播原片没有可解码的画面');
  const angle = stream.side_data_list?.find(s => s.rotation != null)?.rotation ?? stream.tags?.rotate ?? 0;
  const [aspectX, aspectY] = (stream.sample_aspect_ratio ?? '').split(':').map(Number);
  let w = stream.width * (aspectX > 0 && aspectY > 0 ? aspectX / aspectY : 1), h = stream.height;
  if (Math.abs(angle) % 180 === 90) [w, h] = [h, w];
  const scale = mode === 'preview' ? Math.min(1, 720 / Math.max(w, h)) : 1;
  const even = n => Math.max(2, Math.round(n * scale / 2) * 2);
  const [num, den] = (stream.avg_frame_rate ?? '').split('/').map(Number);
  return { width: even(w), height: even(h), fps: Math.min(60, Math.max(24, Math.round(num / den || 30))) };
}

// 用平衡条件树在单条视频流上做选择，避免数百处剪口各开一路 trim 和命令行长度限制。
function lookup(windows, expression) {
  const branch = (lo, hi) => {
    if (lo === hi) return expression(windows[lo]);
    const mid = Math.ceil((lo + hi) / 2);
    return `if(lt(n,${windows[mid].start}),${branch(lo, mid - 1)},${branch(mid, hi)})`;
  };
  return branch(0, windows.length - 1);
}

function windowsFor(keeps, rate) {
  let end = 0;
  const spans = [];
  for (const k of keeps) {
    const count = Math.round(k.outputEnd * rate) - Math.round(k.outputStart * rate);
    if (!count) continue;
    const start = Math.max(end, Math.round(k.start * rate));
    end = start + count;
    spans.push({ start, end });
  }
  return spans;
}

function buildGraph(groups, pictures, { width, height, fps }) {
  const graph = [], video = [], audio = [];
  const fit = `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`;
  const select = spans => lookup(spans, ({ start, end }) => `between(n,${start},${end - 1})`);
  groups.forEach(({ keeps }, i) => {
    const frames = windowsFor(keeps, fps);
    if (frames.length) {
      graph.push(`[${i}:v:0]fps=${fps}:start_time=0,tpad=stop_mode=clone:stop_duration=0.1,` +
        `trim=end_frame=${frames.at(-1).end},select='${select(frames)}',setpts=N,${fit},` +
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p[v${i}]`);
      video.push(`[v${i}]`);
    }
    // 按采样点裁剪并加入 5ms 微淡，避免剪口爆音，不跨句混音、不改变长度。
    const samples = windowsFor(keeps, 48000);
    check(samples.length, '口播片段太短，无法保留原声');
    graph.push(`[${i}:a:0]aresample=48000:async=1:first_pts=0,aformat=channel_layouts=stereo,` +
      `apad=pad_dur=0.1,asplit=${samples.length}${samples.map((_, j) => `[s${i}_${j}]`).join('')}`);
    samples.forEach(({ start, end }, j) => {
      const fade = Math.min(240, Math.floor((end - start) / 4));
      const fades = fade ? `,afade=t=in:ss=0:ns=${fade},afade=t=out:ss=${end - start - fade}:ns=${fade}` : '';
      graph.push(`[s${i}_${j}]atrim=start_sample=${start}:end_sample=${end},asetpts=N/SR/TB${fades}[a${i}_${j}]`);
      audio.push(`[a${i}_${j}]`);
    });
  });
  check(video.length, '口播成片不足一帧');
  graph.push(`${video.join('')}concat=n=${video.length}:v=1:a=0,setpts=N/(${fps}*TB)[base0]`,
    `${audio.join('')}concat=n=${audio.length}:v=0:a=1,asetpts=N/SR/TB[voice]`);
  pictures.forEach(({ ranges }, i) => {
    // 图片只解码一帧。完整保留主体，以同图虚化补足画幅，不打断下方的口播音轨。
    graph.push(`[${groups.length + i}:v:0]trim=end_frame=1,setpts=PTS-STARTPTS,split=2[bg${i}][fg${i}]`,
      `[bg${i}]scale=${width}:${height},setsar=1,gblur=sigma=24,eq=brightness=-0.15[blur${i}]`,
      `[fg${i}]${fit}[photo${i}]`,
      `[blur${i}][photo${i}]overlay=(W-w)/2:(H-h)/2[card${i}]`);
    const show = ranges.map(({ start, end }) => `gte(t,${start.toFixed(6)})*lt(t,${end.toFixed(6)})`).join('+');
    graph.push(`[base${i}][card${i}]overlay=enable='${show}'[base${i + 1}]`);
  });
  return graph.join(';\n');
}

function subtitles(plan) {
  const blocks = [];
  for (const cue of plan.captions ?? []) {
    const text = typeof cue?.text === 'string' ? cue.text.replace(/[\r\n\0]+/g, ' ').trim() : '';
    if (!text || !Number.isFinite(cue.start) || !Number.isFinite(cue.end)) continue;
    const start = Math.max(0, cue.start), end = Math.min(plan.duration, cue.end);
    if (end - start >= 0.001) blocks.push(`${blocks.length + 1}\n${stamp(start)} --> ${stamp(end)}\n${text}\n`);
  }
  return blocks.join('\n');
}

export async function renderOralCut({ sources, images = [], plan, output, mode = 'preview', signal }) {
  check(['preview', 'final'].includes(mode) && typeof output === 'string' && /\.mp4$/i.test(output), '请选择预览或成片模式，并指定 MP4 路径');
  check(!fs.existsSync(output), '输出已存在，请使用新文件名，以免覆盖原片或旧版本');
  check(Array.isArray(sources) && Array.isArray(images), '口播原片和配图清单无效');
  check(Array.isArray(plan?.keeps) && plan.keeps.length && Number.isFinite(plan.duration) && plan.duration > 0, '缺少有效口播剪辑方案');
  const groups = [], pictures = new Map();
  let cursor = 0;
  for (const k of plan.keeps) {
    const file = sources.find(s => s.id === k.sourceId);
    check(file?.path && Number.isFinite(file.duration) && [k.start, k.end, k.outputStart, k.outputEnd].every(Number.isFinite) &&
      k.start >= 0 && k.end > k.start && k.end <= file.duration + 0.002 &&
      k.outputEnd > k.outputStart && Math.abs(k.outputStart - cursor) < 0.002 &&
      Math.abs(k.outputEnd - k.outputStart - k.end + k.start) < 0.002, '口播保留区间超出原片或成片时间不连续');
    cursor = k.outputEnd;
    if (groups.at(-1)?.file !== file || groups.at(-1).keeps.at(-1).end > k.start) groups.push({ file, keeps: [] });
    groups.at(-1).keeps.push(k);
  }
  check(Math.abs(cursor - plan.duration) < 0.002, '口播方案时长与保留区间不符');
  for (const cover of plan.overlays ?? []) {
    const file = images.find(im => im.id === cover.imageId);
    check(file?.path && Number.isFinite(cover.start) && Number.isFinite(cover.end) &&
      cover.start >= 0 && cover.start < cover.end && cover.end <= plan.duration + 0.002, '口播插图缺失或超出成片时间');
    if (!pictures.has(file)) pictures.set(file, { file, ranges: [] });
    pictures.get(file).ranges.push(cover);
  }
  const { width, height, fps } = await outputFormat(groups[0].file.path, mode, signal);
  const srt = subtitles(plan), subtitlePath = output.replace(/\.mp4$/i, '.srt');
  check(!srt || !fs.existsSync(subtitlePath), '同名字幕已存在，请使用新文件名');
  const hasOverlay = hasCaptionOrCalloutOverlay(plan.captionStyle, plan.callouts);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const temp = fs.mkdtempSync(path.join(path.dirname(output), '.oral-'));
  const rawPart = path.join(temp, hasOverlay ? 'cut-base.mp4' : 'cut.mp4');
  const part = path.join(temp, 'cut.mp4'), sub = path.join(temp, 'cut.srt'), script = path.join(temp, 'graph.txt');
  try {
    fs.writeFileSync(script, buildGraph(groups, [...pictures.values()], { width, height, fps }));
    if (srt) fs.writeFileSync(sub, srt);
    const inputs = [...groups, ...pictures.values()].flatMap(({ file }) => ['-i', path.resolve(file.path)]);
    const preview = mode === 'preview';
    const baseCrf = hasOverlay ? (preview ? '24' : '16') : (preview ? '27' : '19');
    const render = graphOption => run('ffmpeg', ['-nostdin', '-v', 'error', ...inputs, ...(srt ? ['-f', 'srt', '-i', sub] : []),
      graphOption, script, '-map', `[base${pictures.size}]`, '-map', '[voice]',
      ...(srt ? ['-map', `${groups.length + pictures.size}:s:0`, '-c:s', 'mov_text', '-disposition:s:0', 'default'] : []),
      '-c:v', 'libx264', '-r', String(fps), '-pix_fmt', 'yuv420p', '-preset', preview ? 'veryfast' : 'medium',
      '-crf', baseCrf, '-c:a', 'aac', '-b:a', preview ? '128k' : '192k', '-movflags', '+faststart', rawPart], { step, signal });
    try {
      await render('-/filter_complex');
    } catch (error) {
      // Older FFmpeg builds predate the option-file syntax. Retry only a parser rejection.
      if (!error.message.includes("Unrecognized option '/filter_complex'")) throw error;
      await render('-filter_complex_script');
    }
    if (hasOverlay) {
      await applyCaptionOverlayToVideo({
        input: rawPart,
        output: part,
        width,
        height,
        fps,
        duration: plan.duration,
        captionStyle: plan.captionStyle ?? null,
        words: plan.captionWords ?? [],
        callouts: plan.callouts ?? [],
        crf: preview ? 26 : 19,
        preset: preview ? 'veryfast' : 'medium',
        signal
      });
    }
    const { video, audio, duration, subtitles: tracks } = await probe(part, { step, signal });
    const tolerance = 1 / fps + 0.025;
    if (video?.width !== width || video.height !== height || !video.duration || !audio?.duration ||
        Math.abs(video.duration - audio.duration) > tolerance || Math.abs(audio.duration - plan.duration) > tolerance ||
        Math.abs(duration - plan.duration) > tolerance || (srt && !tracks.length)) {
      throw new MediaError('OUTPUT_INVALID', '口播输出的画幅、时长、音画同步或字幕校验失败', { step, video, audio, duration, expected: plan.duration });
    }
    // 同文件系统原子发布，两个并发任务也不会覆盖对方的产物。
    if (srt) fs.linkSync(sub, subtitlePath);
    try { fs.linkSync(part, output); }
    catch (error) { if (srt) fs.rmSync(subtitlePath, { force: true }); throw error; }
    return { duration, width, height, ...(srt && { subtitlePath }), ...(hasOverlay && { captionOverlay: true }) };
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}
