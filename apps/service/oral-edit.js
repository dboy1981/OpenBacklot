// A talking-head edit starts from real footage. It needs neither a storyboard nor generated takes.
// Drafts and original copies stay inside the project. Only finished renders enter episode slots.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { episodeSlot, ProjectError } from '../../packages/project/index.js';
import { detectMedia } from '../../packages/production/media-format.js';
import { numberedScript, sentenceCuts } from '../../packages/media/nano/sentence-edit.js';
import { planOralCut } from '../../packages/production/oral-cut.js';
import { probe, run as ff, frameAt } from '../../packages/media/tools.js';
import { detectSpeechIntervals } from '../../packages/media/asr-align.js';
import { recognizer, oralAsrStatus, transcribeOral } from '../../packages/media/oral-asr.js';
import { renderOralCut } from '../../packages/media/oral-render.js';
import { allowedRoots } from './media.js';

const need = (ok, message, code = 'INVALID') => { if (!ok) throw new ProjectError(code, message); };
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const round = n => Math.round(n * 1000) / 1000;
const isObject = x => x && typeof x === 'object' && !Array.isArray(x);
const sessionPattern = /^[a-f0-9]{32}$/;
const directions = ['options', 'remove', 'protect', 'overlays', 'captionStyle', 'callouts'];
const modes = {
  analyze: ['sources', 'images', 'language', 'asr', ...directions],
  read: ['section', 'sourceId', 'offset', 'limit'], sample: ['sourceId', 'start', 'end', 'offset'],
  revise: ['labels', 'transcripts', 'keepSentences', ...directions], render: [], status: [], cancel: ['jobId']
};
function folder(root, parts, create) {
  let dir = fs.realpathSync(root);
  for (const name of parts) {
    dir = path.join(dir, name);
    if (create && !fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
    const st = fs.lstatSync(dir, { throwIfNoEntry: false });
    need(st, '找不到口播任务，请核对作品、集数与 sessionId', 'NOT_FOUND');
    need(st.isDirectory(), '口播目录不能使用链接', 'FORBIDDEN');
  }
  return dir;
}
function localFile(dir, name) {
  need(/^(?:draft\.json|[vi]\d+\.(?:mp4|mov|webm|png|jpg|webp))$/.test(name), '口播素材名无效');
  const file = path.join(dir, name);
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  need(st?.isFile() && st.nlink === 1, '口播文件已移动或被替换，请核对素材', 'CONFLICT');
  return file;
}
function save(dir, draft) {
  const temp = path.join(dir, randomUUID() + '.tmp');
  try {
    fs.writeFileSync(temp, JSON.stringify(draft), { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(temp, path.join(dir, 'draft.json'));
  } finally { fs.rmSync(temp, { force: true }); }
}
function load(dir) {
  const record = JSON.parse(fs.readFileSync(localFile(dir, 'draft.json'), 'utf8'));
  need(record.sessionId === path.basename(dir), '口播方案与目录不一致', 'CONFLICT');
  return record;
}
export function original(project, file, kind) {
  need(typeof file === 'string' && path.isAbsolute(file), '请提供已交接到本机的视频或图片绝对路径');
  let real;
  try { real = fs.realpathSync(file); } catch { throw new ProjectError('NOT_FOUND', '找不到口播素材 ' + path.basename(file)); }
  need(allowedRoots(project).some(dir => real.startsWith(dir + path.sep)), '请将授权素材放入作品目录、下载、桌面、影片、图片或临时目录', 'FORBIDDEN');
  const stat = fs.statSync(real);
  need(stat.isFile() && stat.size > 0, '口播素材必须是非空普通文件');
  need(kind !== 'image' || stat.size <= 64 * 1024 ** 2, '单张插图须小于 64 MiB');
  const fd = fs.openSync(real, 'r');
  let type;
  try {
    const buf = Buffer.alloc(Math.min(stat.size, kind === 'video' ? 128 : stat.size));
    fs.readSync(fd, buf, 0, buf.length, 0);
    type = detectMedia(buf);
  } finally { fs.closeSync(fd); }
  need(type?.kind === kind, kind === 'video' ? '请使用 MP4、MOV 或 WebM 口播视频' : '请使用 PNG、JPEG 或 WebP 图片');
  return { real, ext: type.ext };
}
async function digestFile(file, signal) {
  const sha = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { signal })) sha.update(chunk);
  return sha.digest('hex');
}
async function copyInput(project, dir, entry, id, kind, signal) {
  const { real, ext } = original(project, entry.path, kind);
  const file = id + ext;
  const target = path.join(dir, file);
  await fs.promises.copyFile(real, target, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
  const digest = await digestFile(target, signal);
  return { id, file, digest, name: path.basename(real).slice(0, 140) };
}
function timedText(segments, duration) {
  need(Array.isArray(segments) && segments.length <= 50000, 'segments 须为带秒数的转写数组');
  return segments.map(s => {
    need(Number.isFinite(s?.start) && Number.isFinite(s?.end) && s.start >= 0 && s.end > s.start &&
      s.end <= duration + 0.05 && typeof s.text === 'string' && s.text.trim() && s.text.length <= 2000, '转写须含有效的 start、end 和 text，时间须在原片内');
    return { start: round(s.start), end: Math.min(duration, round(s.end)), text: s.text.trim(),
      ...(typeof s.speaker==='string'&&s.speaker.trim()&&s.speaker.length<=64&&{speaker:s.speaker.trim()}) };
  });
}
// Recognizer timestamps may end mid-syllable. Snap adjacent automatic phrases only
// to a nearby, measured breath. Keep human timecodes and long dramatic pauses intact.
export function alignOralPauses(lines, gaps) {
  let cursor = 0;
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i-1], next = lines[i];
    if (next.start < prev.end || next.start - prev.end > .45) continue;
    const middle = (prev.end + next.start) / 2;
    while (cursor < gaps.length && gaps[cursor][1] < middle - .25) cursor++;
    let best = null;
    for (let j = cursor; j < gaps.length && gaps[j][0] <= middle + .25; j++) {
      const [a,b] = gaps[j];
      if (b - a > .85 || b - a < .18 || a <= prev.start || b >= next.end) continue;
      const point = round((a + b) / 2);
      if (Math.abs(point - middle) > .32 || point - prev.start < .15 || next.end - point < .15) continue;
      if (!best || Math.abs(point - middle) < Math.abs(best.point - middle)) best = { point, j };
    }
    if (best) {
      prev.end = next.start = best.point;
      cursor = best.j + 1;
    }
  }
  return lines;
}
async function analyze(project, dir, draft, spec, job) {
  const { signal } = job.controller;
  const sources = [], images = [];
  const tool = recognizer(), asr = oralAsrStatus(tool);
  const warnings = [];
  if(!asr.available && spec.asr!==false && spec.sources.some(s=>s?.segments==null))
    warnings.push('本机识别未就绪，可在「Agent 与媒体工具」配置 Whisper 与 FFmpeg，或提供带时间的文稿。');
  for (const [i, raw] of spec.sources.entries()) {
    const entry = typeof raw === 'string' ? { path: raw } : raw;
    need(isObject(entry), 'sources 每项须为路径或 {path,segments?}');
    job.step = '导入视频 ' + (i + 1);
    const item = await copyInput(project, dir, entry, 'v' + (i + 1), 'video', signal);
    const file = path.join(dir, item.file);
    const info = await probe(file, { signal });
    need(info.video && info.audio && info.duration > .1, item.name + ' 缺少有效画面或音轨');
    item.duration = round(info.duration);
    job.step = '检测停顿 ' + item.id;
    const vad = await detectSpeechIntervals(file, { minSilenceSec: .2, signal });
    item.silences = vad.silences.map(([a,b]) => [Math.max(0, round(a)), Math.min(item.duration, round(b))]).filter(([a,b]) => a < b);
    item.segments = [];
    item.engine = 'vad-only';
    if (entry.segments != null) {
      item.segments = timedText(entry.segments, item.duration);
      item.engine = 'provided';
    } else if (spec.asr !== false && asr.available && vad.speechRanges.length) {
      job.step = '本机转写 ' + item.id;
      try {
        const out = await transcribeOral(file, { signal, tool, language: spec.language ?? 'zh' });
        const cleaned = out.segments.map(s => ({ ...s, end: Math.min(s.end, item.duration) }))
          .filter(s => s.start >= 0 && round(s.end) > round(s.start) && s.text?.trim());
        item.segments = alignOralPauses(timedText(cleaned, item.duration), item.silences);
        item.engine = out.engine;
        item.words = cleaned.flatMap(s => s.words ?? []).filter(w => w.start >= 0 && w.end <= item.duration && w.end > w.start);
      } catch (e) {
        if (signal.aborted) throw e;
        warnings.push(item.id + ' 本机识别失败，' + String(e.message).slice(0, 160));
      }
    }
    if (!item.segments.length) warnings.push(item.id + ' 无有效转写，仅按静音分析。保留未核实的说话内容，不推测台词。');
    sources.push(item);
  }
  for (const [i, raw] of (spec.images ?? []).entries()) {
    const entry = typeof raw === 'string' ? { path: raw } : raw;
    need(isObject(entry) && (entry.label == null || typeof entry.label === 'string' && entry.label.length <= 300), 'images 每项须为路径或 {path,label?}');
    const item = await copyInput(project, dir, entry, 'i' + (i + 1), 'image', signal);
    item.label = entry.label ?? path.parse(item.name).name;
    images.push(item);
  }
  Object.assign(draft, { sources, images, warnings, edits: {} });
  revise(draft, spec);
}
// Source-local IDs follow the timed transcript, independent of automatic cuts.
function sentences(src) {
  const segments = src.segments.map(({start, end, text}) => ({words: [{s: start, e: end, w: text}]}));
  return numberedScript([{
    piece: {index: 0, start: 0, a: 0, b: src.duration, map: {out: t => t}},
    transcript: {segments}
  }]);
}

function selectSentences(draft, spec) {
  const {sourceId, ids} = spec.keepSentences ?? {};
  const src = draft.sources.find(s => s.id === sourceId);
  need(src && Array.isArray(ids) && ids.length && ids.length <= 4999, 'keepSentences 需要 sourceId 与非空句子编号数组 ids，最多 4999 句');
  need(!['transcripts','remove','protect'].some(k => Object.hasOwn(spec, k)), '选句请与修改转写、删除或保护区间分开提交');
  const rows = sentences(src);
  need(rows.length === src.segments.length && rows.every((r,i) => !i || r.at >= rows[i-1].end),
    '转写区间重叠或太短，请先核对原片时间');
  const selected = new Set(ids);
  need(selected.size === ids.length && ids.every(id => Number.isSafeInteger(id) && id >= 1 && id <= rows.length),
    '句子编号重复或超出范围，请重新读取 sentences');
  const cuts = sentenceCuts(rows, [{start: 0, end: src.duration}], ids);
  const ranges = {
    remove: cuts.reverse(),
    protect: rows.filter(r => selected.has(r.id)).map(r => ({start: r.at, end: r.end}))
  };
  for (const key of ['remove', 'protect']) {
    const existing = draft.edits[key] ?? [];
    need(!existing.some(r => r.sourceId === sourceId && !r.bySentence),
      '该原片已有手动删除或保护区间，请核对后再选句');
    const other = existing.filter(r => r.sourceId !== sourceId);
    need(other.length + ranges[key].length <= 5000, '选句后的区间过多，请分段处理');
    draft.edits[key] = other.concat(ranges[key].map(({start,end}) => ({
      sourceId, start, end, bySentence: true, reason: '按句选剪'
    })));
  }
}

function revise(draft, spec) {
  if (Object.hasOwn(spec, 'keepSentences')) selectSentences(draft, spec);
  for (const key of directions) {
    if (!Object.hasOwn(spec, key)) continue;
    if (key === 'options') {
      need(isObject(spec.options), 'options 须为对象');
      draft.edits.options = { ...draft.edits.options, ...spec.options };
    } else if (key === 'captionStyle') {
      if (spec.captionStyle === null) delete draft.edits.captionStyle;
      else {
        need(isObject(spec.captionStyle), 'captionStyle 须为对象或 null');
        draft.edits.captionStyle = structuredClone(spec.captionStyle);
      }
    } else if (key === 'callouts') {
      need(Array.isArray(spec.callouts) && spec.callouts.length <= 100, 'callouts 须为数组，最多 100 条');
      draft.edits.callouts = structuredClone(spec.callouts);
    } else {
      need(Array.isArray(spec[key]) && spec[key].length <= 5000, key + ' 须为区间数组');
      draft.edits[key] = spec[key].map(r => {
        need(isObject(r) && (r.reason === undefined || typeof r.reason === 'string' && r.reason.length <= 200), '时间区间需含 sourceId、start、end，reason 最长 200 字');
        const { sourceId, start, end } = r;
        return { sourceId, start, end, ...(key === 'overlays' ? { imageId: r.imageId } : r.reason && { reason: r.reason }) };
      });
    }
  }
  if (spec.labels !== undefined) {
    need(isObject(spec.labels), 'labels 须为按图片编号填写的标签对象');
    for (const [id,label] of Object.entries(spec.labels)) {
      const image = draft.images.find(x => x.id === id);
      need(image && typeof label === 'string' && label.length <= 300, '图片标签无效 ' + id);
      image.label = label;
    }
  }
  if (spec.transcripts !== undefined) {
    need(isObject(spec.transcripts), 'transcripts 须为按原片编号填写的转写对象');
    for (const [id,segments] of Object.entries(spec.transcripts)) {
      const src = draft.sources.find(x => x.id === id);
      need(src, '找不到原片 ' + id);
      src.segments = timedText(segments, src.duration);
      src.engine = 'provided';
      src.words = [];
      draft.warnings = draft.warnings.filter(s => !s.startsWith(id + ' '));
      if (!src.segments.length) draft.warnings.push(id + ' 无有效转写，不能按内容剪辑。');
    }
  }
  draft.plan = planOralCut({ sources: draft.sources, images: draft.images, ...draft.edits });
  draft.revision++;
  draft.outputs = {};
  draft.state = 'ready';
  delete draft.error;
}
function page(draft, spec) {
  const { section = 'segments', offset = 0, limit = 40, sourceId } = spec;
  need(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit > 0 && limit <= 80, 'offset 须为非负整数，limit 为 1–80');
  const src = draft.sources.find(x => x.id === (sourceId ?? draft.sources[0].id));
  let items;
  if (section === 'sentences') {
    need(src, '没有该原片');
    items = sentences(src).map(({clip, ...row}) => ({sourceId: src.id, ...row}));
  } else if (['segments','words','silences'].includes(section)) {
    need(src, '没有该原片');
    items = src[section] ?? [];
  } else if (['cuts','flags','keeps','overlays','captions','captionWords','callouts'].includes(section)) items = draft.plan[section] ?? [];
  else if (['remove','protect'].includes(section)) items = draft.edits[section] ?? [];
  else if (section === 'manualOverlays') items = draft.edits.overlays ?? [];
  else if (section === 'captionStyle') items = [draft.plan.captionStyle ?? { preset: 'none' }];
  else if (section === 'options') items = [draft.edits.options ?? {}];
  else if (section === 'images') items = draft.images.map(({id,name,label}) => ({ id,name,label }));
  else throw new ProjectError('INVALID', '未知口播清单 ' + section);
  const result = [];
  let bytes = 0;
  for (const entry of items.slice(offset, offset + limit)) {
    bytes += Buffer.byteLength(JSON.stringify(entry));
    if (result.length && bytes > 8500) break;
    result.push(entry);
  }
  const after = offset + result.length;
  return { section, offset, total: items.length, items: result, nextOffset: after < items.length ? after : null };
}

async function verified(dir, item, signal) {
  const file = localFile(dir, item.file);
  need(await digestFile(file, signal) === item.digest, '素材副本已更改，不能套用旧切点，请重新分析', 'CONFLICT');
  return file;
}

// Only supply a contact sheet or an explicitly bounded listening window on demand.
async function sample(dir, draft, spec) {
  if (!spec.sourceId) {
    const offset = spec.offset ?? 0;
    need(Number.isSafeInteger(offset) && offset >= 0 && offset < draft.images.length, '请提供有效图片 offset 或原片 sourceId');
    const group = draft.images.slice(offset, offset + 12);
    const columns = Math.min(group.length, 4);
    const files = await Promise.all(group.map(item => verified(dir, item)));
    const sheet = path.join(dir, 'images-' + hash(group.map(item => item.digest)).slice(0,20) + '.jpg');
    const cached = fs.lstatSync(sheet, { throwIfNoEntry: false });
    need(!cached || cached.isFile(), '图片预览路径异常', 'CONFLICT');
    const layout = group.map((_, i) => (i % columns) * 240 + '_' + Math.floor(i / columns) * 180);
    const graph = group.map((_, i) => '[' + i + ':v]scale=240:180:force_original_aspect_ratio=decrease,pad=240:180:(ow-iw)/2:(oh-ih)/2,setsar=1[x' + i + ']').join(';');
    const stack = group.length > 1 ? ';' + group.map((_, i) => '[x' + i + ']').join('') +
      'xstack=inputs=' + group.length + ':layout=' + layout.join('|') + ':fill=black[out]' : '';
    if (!cached) await ff('ffmpeg', ['-nostdin','-v','error',...files.flatMap(file => ['-i',file]),
      '-filter_complex',graph + stack,'-map',stack ? '[out]' : '[x0]','-frames:v','1',sheet], { step: 'oral_images' });
    return { sheet, columns, ids: group.map(x => x.id), nextOffset: offset + group.length < draft.images.length ? offset + group.length : null };
  }
  const { start, end, sourceId } = spec;
  const source = draft.sources.find(s => s.id === sourceId);
  need(source && Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= source.duration &&
    end > start && end - start <= 30, '回听须指定原片 sourceId、start 和 end，单次最多 30 秒');
  const file = await verified(dir, source);
  const base = path.join(dir, 'sample-' + hash([source.digest, start, end]).slice(0,20));
  const audio = base + '.wav';
  const cached = fs.lstatSync(audio, { throwIfNoEntry: false });
  need(!cached || cached.isFile(), '回听文件路径异常', 'CONFLICT');
  if (!cached) await ff('ffmpeg', ['-nostdin','-v','error','-ss',String(start),'-i',file,'-t',String(end-start),
    '-vn','-ar','16000','-ac','1',audio], { step: 'oral_sample' });
  const frames = [];
  for (const t of [.15,.5,.85]) {
    const at = round(Math.min(Math.max(0, source.duration - .1), start + (end - start) * t));
    const frame = base + '-' + frames.length + '.png';
    const prior = fs.lstatSync(frame, { throwIfNoEntry: false });
    need(!prior || prior.isFile(), '抽帧文件路径异常', 'CONFLICT');
    if (!prior) await frameAt(file, at, frame, { width: 320 });
    frames.push({ at, frame });
  }
  return { sourceId, start, end, audio, frames };
}

async function render(project, dir, draft, mode, caller, job) {
  const { signal } = job.controller;
  const resolve = async item => ({ id: item.id, duration: item.duration, path: await verified(dir, item, signal) });
  const sources = [], images = [];
  for (const item of draft.sources) sources.push(await resolve(item));
  for (const item of draft.images) if (draft.plan.overlays.some(o => o.imageId === item.id)) images.push(await resolve(item));
  const output = path.join(dir, randomUUID() + '.mp4');
  const { sessionId, episode, revision, plan } = draft;
  try {
    job.step = mode === 'final' ? '合成口播成片' : '合成口播预览';
    const result = await renderOralCut({ sources, images, plan, output, mode, signal });
    signal.throwIfAborted();
    const record = await project.media.addMediaFile(episodeSlot(episode, mode), output, { signal,
      kind: 'video', ext: 'mp4', mime: 'video/mp4', source: 'render', actor: caller.actor,
      inputs: { mode, duration: result.duration, subtitles: Boolean(result.subtitlePath),
        subtitleMode: result.captionOverlay ? (result.subtitlePath ? 'burned_motion+soft_srt' : 'burned_motion') : (result.subtitlePath ? 'soft_srt' : 'none'),
        oralCut: { sessionId, revision, cuts: plan.cuts.length, overlays: plan.overlays.length,
          ...(plan.captionStyle?.preset && { captionPreset: plan.captionStyle.preset }),
          ...(plan.callouts?.length && { callouts: plan.callouts.length }) },
        manifestDigest: hash([sessionId, revision, mode, plan]) },
      sidecar: result.subtitlePath ? { ext: 'srt', bytes: fs.readFileSync(result.subtitlePath) } : null
    });
    draft.outputs[mode] = record.id;
    draft.lastMode = mode;
  } finally {
    fs.rmSync(output, { force: true });
    fs.rmSync(output.replace(/\.mp4$/, '.srt'), { force: true });
  }
}
function receipt(project, draft, job, mode) {
  const { sessionId, episode, revision, state, plan, error } = draft;
  const out = { projectId: project.manifest.projectId, episode, sessionId, revision, state, ...(error && { error }) };
  if (job) return { ...out, state: 'running', jobId: job.id, step: job.step };
  if (!plan) return { ...out, next: '核对原片与错误信息，修正后新开一次分析。' };
  const id = draft.outputs[mode ?? draft.lastMode];
  if (id && (mode || !error)) {
    const m = project.media.getMedia(id);
    const file = path.join(project.root, m.file);
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    need(st?.isFile() && st.size === m.size, '已保存的口播成片缺失或已变更，请恢复文件或修订后再导出', 'CONFLICT');
    if (mode) { out.state = 'ready'; delete out.error; }
    out.output = { mediaId: id, mode: m.inputs.mode, file, duration: m.inputs.duration,
      ...(m.inputs.subtitles && { srt: file.replace(/\.mp4$/, '.srt') }) };
  }
  const raw = round(draft.sources.reduce((sum, s) => sum + s.duration, 0));
  return { ...out, raw, duration: plan.duration, removed: round(raw - plan.duration),
    sources: draft.sources.map(({id,duration,engine,segments}) => ({ id, duration, engine, lines: segments.length })),
    images: draft.images.length, cuts: plan.cuts.length, overlays: plan.overlays.length, captions: plan.captions.length,
    ...(plan.captionStyle?.preset && { captionStyle: plan.captionStyle }),
    ...(plan.captionWords?.length && { captionWords: plan.captionWords.length, captionWordsEstimated: Boolean(plan.captionWordsEstimated) }),
    ...(plan.callouts?.length && { callouts: plan.callouts.length }),
    flags: plan.flags.length, firstFlags: plan.flags.slice(0, 4).map(f => ({ ...f, text: f.text?.slice(0, 100) })),
    warnings: draft.warnings.slice(0, 5),
    next: out.output ? '已生成，成片栏可预览。' : error ? '修正问题后沿用当前 revision 重新渲染，原稿仍保留。' :
      'read 分页核对原片转写、删除与疑点。sample 可取图片缩略图或短音频和关键帧。revise 标注图片、保留或移除片段，再 render。' };
}

export function createOralEditor({ handle }) {
  const active = new Map();
  async function waitFor(job, seconds) {
    if (!job || !seconds) return;
    let timer;
    try { await Promise.race([job.promise, new Promise(resolve => { timer = setTimeout(resolve, seconds * 1000); })]); }
    finally { clearTimeout(timer); }
  }
  function start(dir, draft, projectId, work) {
    const job = { id: randomUUID(), projectId, controller: new AbortController(), step: '准备素材' };
    active.set(dir, job);
    job.promise = Promise.resolve().then(() => work(job)).then(() => {
      job.controller.signal.throwIfAborted();
      draft.state = 'ready';
      delete draft.error;
    }).catch(e => {
      const aborted = job.controller.signal.aborted;
      draft.state = aborted ? 'cancelled' : 'failed';
      draft.error = { code: aborted ? 'INTERRUPTED' : e.code || 'FAILED', message: aborted ? '已取消' : String(e.message).slice(0, 400) };
    }).finally(() => {
      active.delete(dir);
      save(dir, draft);
    });
    // A background write error must not terminate the service if a short poll has already returned.
    job.promise.catch(() => {});
    return job;
  }
  async function run(input, caller) {
    const spec = input.oral;
    const episode = Number(input.episode);
    need(caller?.kind === 'host' && !caller.reviewOnly, '请通过已连接的 Agent 执行口播精剪', 'FORBIDDEN');
    need(isObject(spec) && Object.hasOwn(modes, spec.mode), 'oral.mode 须为 analyze、status、read、sample、revise、render 或 cancel');
    for (const key of Object.keys(spec)) need(key === 'mode' || modes[spec.mode].includes(key), '此操作不接受 oral.' + key);
    need(Number.isSafeInteger(episode) && episode >= 1, 'episode 必须是正整数');
    need(!input.planId && !input.score && !input.cutPlan && !input.instruction, '口播精剪与分镜制作单、配乐和其他剪辑模式分开使用');
    need(input.wait == null || Number.isFinite(input.wait) && input.wait >= 0, 'wait 须为非负秒数');
    const wait = Math.min(input.wait ?? 4, 15);
    const project = handle(input.projectId);
    need(!input.attachments?.length, '请先将已授权的聊天素材解析为本机文件，传入 oral.sources 与 oral.images');
    const initial = spec.mode === 'analyze';
    let sessionId = input.sessionId;
    if (initial) {
      need(sessionId == null && input.revision == null, '已有分析请用 status 查询，或用 revise 修改');
      need(Array.isArray(spec.sources) && spec.sources.length >= 1 && spec.sources.length <= 32, '请按顺序提供 1–32 段口播视频');
      need(spec.images == null || Array.isArray(spec.images) && spec.images.length <= 128, '最多 128 张本地图片');
      need(spec.asr === undefined || typeof spec.asr === 'boolean', 'asr 须为布尔值');
      need(spec.language === undefined || typeof spec.language === 'string' && /^(?:[a-z]{2,3}|auto)$/.test(spec.language), 'language 请使用 zh、en 等语言代码或 auto');
      need(input.operationId == null || typeof input.operationId === 'string' && /^[\w.:-]{1,200}$/.test(input.operationId), 'operationId 无效');
      sessionId = hash(input.operationId ?? randomUUID()).slice(0,32);
    }
    need(typeof sessionId === 'string' && sessionPattern.test(sessionId), '请传入本集原有口播 sessionId');
    const dir = folder(project.root, ['00-口播', 'E' + String(episode).padStart(3,'0'), sessionId], initial);
    let job = active.get(dir);
    if (initial && !fs.existsSync(path.join(dir, 'draft.json'))) {
      const draft = { sessionId, episode, revision: 0, state: 'running', request: hash(spec) };
      save(dir, draft);
      job = start(dir, draft, input.projectId, j => analyze(project, dir, draft, spec, j));
    }
    const draft = load(dir);
    need(draft.episode === episode, '口播记录与集数不一致', 'CONFLICT');
    if (initial) need(draft.request === hash(spec), '此 operationId 已用于另一批素材', 'OPERATION_REUSED');
    if (draft.state === 'running' && !job) {
      draft.state = 'interrupted';
      draft.error = { code: 'INTERRUPTED', message: '上次运行已中断，已保留原片与上次完成的分析' };
      save(dir, draft);
    }
    if (spec.mode === 'cancel') {
      need(!job || spec.jobId === job.id, '请先读 status，使用当前运行中的 jobId 取消', 'CONFLICT');
      job?.controller.abort();
    }
    else if (!initial && spec.mode !== 'status') {
      need(!job, '任务运行中，请先查询 status', 'CONFLICT');
      need(draft.plan, '尚无可用口播方案，请检查分析结果', 'CONFLICT');
      if (input.revision != null || ['render','revise'].includes(spec.mode))
        need(input.revision === draft.revision, '口播方案已变化，请查询 status 并携带最新 revision', 'CONFLICT');
      const address = { sessionId, revision: draft.revision };
      if (spec.mode === 'read') return { ...address, ...page(draft, spec) };
      if (spec.mode === 'sample') return { ...address, ...await sample(dir, draft, spec) };
      if (spec.mode === 'revise') {
        need(Object.keys(spec).length > 1, '请提供要修改的范围、转写、标签或选项');
        revise(draft, spec);
        save(dir, draft);
      } else {
        const mode = input.mode ?? 'preview';
        need(['preview','final'].includes(mode), '口播仅支持 preview 和 final');
        if (draft.outputs[mode]) return receipt(project, draft, null, mode);
        draft.state = 'running';
        delete draft.error;
        save(dir, draft);
        job = start(dir, draft, input.projectId, j => render(project, dir, draft, mode, caller, j));
      }
    }
    await waitFor(job, wait);
    return receipt(project, load(dir), active.get(dir));
  }
  return { run, busy: projectId => [...active.values()].some(j => j.projectId === projectId),
    close() { for (const job of active.values()) job.controller.abort(); } };
}
