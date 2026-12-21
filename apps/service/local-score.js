import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { ProjectError } from '../../packages/project/index.js';
import { renderLocalScore } from '../../packages/media/local-score.js';
import { resolveProjectSampleDir } from '../../packages/media/sound-bank.js';
import { run as runMedia } from '../../packages/media/tools.js';
import { validateCutPlan, resolveTimelineClips } from '../../packages/production/cut-plan.js';
import { readStoryboard } from './plan-storyboard.js';

const styles = {
  funk: ['律动放克', 128, /放克|街舞|跳舞|独舞|律动|弹肩|funk|groove|hip[ -]?hop/i],
  suspense: ['悬疑', 80, /悬疑|恐怖|诡异|惊悚|危机|紧张|暗中|suspense|thriller/i],
  electronic: ['电子舞曲', 132, /赛博|电子舞曲|电音|追逐|竞速|疾驰|未来感|electronic|EDM|techno/i],
  lofi: ['舒缓 Lo-Fi', 76, /治愈|日常|轻松|午后|温馨|咖啡|悠闲|lo[ -]?fi|chill/i],
  cinematic: ['电影感', 96, /电影|史诗|宏大|深情|壮阔|cinematic|epic/i],
  // Chosen by name or by an explicit request for the instrument or mood, so boards that
  // matched an earlier style keep it.
  guofeng: ['古风', 80, /古风|国风|古筝|竹笛|洞箫|琵琶|仙侠|水墨|guofeng/i],
  piano: ['抒情钢琴', 68, /钢琴|抒情|piano|ballad/i],
  upbeat: ['轻快活力', 118, /轻快|欢快|活力|元气|upbeat|cheerful/i]
};
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const round = n => Math.round(n * 1000) / 1000;
const need = (ok, message, code = 'INVALID') => { if (!ok) throw new ProjectError(code, message); };
const validId = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
function episodeOf(value) {
  const episode = Number(value);
  need(Number.isSafeInteger(episode) && episode > 0, 'episode 须为正整数');
  return episode;
}

function tempo(style, duration, specified) {
  if (specified) return specified;
  const base = styles[style][1];
  const inBars = Math.round(Math.round(duration * base / 240) * 240 / duration);
  return Math.abs(inBars - base) <= 8 ? inBars : base;
}

// Derive accents from the same ordered clips as delivery, including reused
// shots. A cue in source time only survives when it falls inside a kept range.
export function scorePlan(board, cutPlan = null) {
  const shots = board?.shots ?? [];
  const cuts = new Map();
  for (const c of cutPlan?.shots ?? []) {
    if (c.shotId) cuts.set(c.shotId, c);
    if (c.seq != null) cuts.set(c.seq, c);
  }
  const clips = shots.length && cutPlan?.timeline ? resolveTimelineClips(cutPlan, board)
    : shots.map(shot => ({ shot, clip: cuts.get(shot.id) ?? cuts.get(shot.seq) ?? {} }));
  const cues = new Set(), dialogue = [], timing = [];
  let elapsed = 0, previous = 0;
  for (const { shot, clip } of clips) {
    const ranges = clip.keepSegments?.length ? clip.keepSegments
      : [{ start: clip.in ?? 0, end: clip.out ?? (Number(shot.duration) || 3) }];
    const speed = clip.speed || 1;
    const length = Math.max(0.04, ranges.reduce((sum, r) => sum + r.end - r.start, 0) / speed);
    const overlap = previous && clip.transitionIn ? Math.min(clip.transitionIn.duration, previous * 0.4, length * 0.4) : 0;
    elapsed -= overlap;
    const start = elapsed;
    const markers = [...String(shot.video_prompt ?? '').matchAll(/(\d{1,4}(?:\.\d{1,4})?)\s*(?:秒|s\b)/gi)].map(m => Number(m[1]));
    for (const r of ranges) {
      if (elapsed > 0) cues.add(round(elapsed));
      for (const marker of markers) if (marker > r.start && marker < r.end) cues.add(round(elapsed + (marker - r.start) / speed));
      elapsed += Math.max(0, r.end - r.start) / speed;
    }
    elapsed = start + length;
    if (shot.line?.trim()) dialogue.push({ start: round(start), end: round(elapsed) });
    timing.push([shot.id, ranges, speed, round(start), round(elapsed)]);
    previous = length;
  }
  const context = shots.map(s => [s.video_prompt, s.action, s.emotion, s.scene, s.business].join(' ')).join('\n');
  const style = Object.keys(styles).find(key => styles[key][2].test(context)) ?? 'cinematic';
  const specified = Number(context.match(/(?:^|[^\d])(\d{2,3}(?:\.\d+)?)\s*bpm/i)?.[1] ?? context.match(/bpm\s*[:：=]?\s*(\d{2,3}(?:\.\d+)?)/i)?.[1]);
  const explicitBpm = specified >= 50 && specified <= 200 ? specified : null;
  const duration = round(elapsed) || 15;
  const reason = !shots.length ? '还没有已采纳的分镜，可自行指定时长。'
    : (cutPlan?.shots?.length ? '按已保存的剪辑时序估算。' : '按已采纳的分镜时长估算。') +
      (explicitBpm ? '沿用分镜标注的速度。' : '') + (dialogue.length ? '对白处自动降低配乐。' : '');
  return {
    suggestion: { duration, style, bpm: tempo(style, duration, explicitBpm), hasDialogue: !!dialogue.length, reason },
    signature: digest([board?.revision ?? null, timing]), explicitBpm,
    cues: [...cues].sort((a, b) => a - b), dialogue
  };
}

// Never accept client-supplied filenames. The index only stores portable IDs,
// not absolute locations or external library references.
function directory(project, episode, create = false) {
  let dir = fs.realpathSync(project.root);
  for (const part of ['00-音乐', '本地配乐', 'E' + String(episode).padStart(3, '0')]) {
    dir = path.join(dir, part);
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!stat && create) fs.mkdirSync(dir);
    else if (stat) need(stat.isDirectory() && !stat.isSymbolicLink(), '配乐目录须为作品内的真实目录', 'FORBIDDEN');
  }
  return dir;
}
function readIndex(dir) {
  const file = path.join(dir, 'index.json');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { items: [], selectedId: null, volume: null };
  need(stat.isFile() && !stat.isSymbolicLink(), '无法读取配乐索引链接', 'FORBIDDEN');
  let index;
  try { index = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  need(Array.isArray(index?.items) && index.items.every(x => validId(x?.id) && Object.hasOwn(styles, x.style)) &&
    (index.selectedId === null || index.items.some(x => x.id === index.selectedId)), '配乐索引损坏，已保留原文件', 'CONFLICT');
  return index;
}
function commit(dir, index) {
  const temp = path.join(dir, randomUUID() + '.tmp');
  try {
    fs.writeFileSync(temp, JSON.stringify(index, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temp, path.join(dir, 'index.json'));
  } finally { fs.rmSync(temp, { force: true }); }
}
function audioFile(dir, item) {
  need(validId(item?.id), '本集没有这个配乐版本', 'NOT_FOUND');
  const file = path.join(dir, item.id + '.wav');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  need(stat, '配乐文件已移动或删除，请重新选曲', 'NOT_FOUND');
  need(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, '只能读取本集的配乐文件', 'FORBIDDEN');
  need(stat.size === item.size, '配乐文件内容已变，请重新选曲', 'CONFLICT');
  return { path: file, size: stat.size, mime: 'audio/wav' };
}
export function selectedLocalScore(project, episode) {
  const dir = directory(project, episode);
  const index = readIndex(dir);
  if (!index.selectedId) return null;
  const item = index.items.find(x => x.id === index.selectedId);
  const audio = audioFile(dir, item);
  return { file: audio.path, digest: item.digest, name: item.name, volume: index.volume, signature: item.signature, source: 'local-score' };
}

export function createScoreService({ handle, readCutPlan, now = Date.now }) {
  const busy = new Set();
  const mp3Pending = new Map();
  function context(project, episode) {
    let board;
    try { board = readStoryboard(project, episode); }
    catch (err) { if (err.code !== 'NOT_FOUND') throw err; }
    const raw = readCutPlan(project, episode);
    try {
      const cutPlan = raw && validateCutPlan(raw, { episode });
      return { ...scorePlan(board, cutPlan), trackConflict: !!cutPlan?.bgmTracks?.length };
    } catch (err) {
      // A stale timeline must not prevent playback or clearing a prior selection.
      const plan = scorePlan(board);
      plan.suggestion.reason = '剪辑方案待核对，暂按分镜估算。' + err.message;
      return { ...plan, trackConflict: !!raw?.bgmTracks?.length };
    }
  }

  async function run(input) {
    const { projectId, mode, operationId } = input;
    const project = handle(projectId), episode = episodeOf(input.episode);
    need(['get', 'generate', 'select'].includes(mode), '请选择配乐操作 get、generate 或 select');
    const dir = directory(project, episode);
    const plan = context(project, episode);
    let index = readIndex(dir);
    function reply(itemId, current = plan) {
      const items = index.items.map(({ id, name, style, bpm, duration, seed, created, beats, cueCount }) => {
        const url = '/api/projects/' + encodeURIComponent(projectId) + '/score/' + episode + '/' + id;
        return {
          id, name, style, bpm, duration, seed, created, beats, cueCount,
          url, mp3Url: url + '?format=mp3',
          file: path.join(dir, id + '.wav')
        };
      });
      const selected = index.items.find(x => x.id === index.selectedId);
      return { projectId, episode, suggestion: current.suggestion, items, selectedId: index.selectedId,
        volume: index.volume ?? (current.suggestion.hasDialogue ? 0.34 : 0.8),
        stale: !!selected && selected.signature !== current.signature, trackConflict: current.trackConflict,
        ...(itemId ? { item: items.find(x => x.id === itemId) } : {}) };
    }
    if (mode === 'get') return reply();
    if (mode === 'select') {
      need(input.expectedSelectedId === index.selectedId, '本集选曲已变化，请刷新列表后再操作', 'CONFLICT');
      need(input.id === null || validId(input.id), '请选择本集的一个配乐版本或填 null');
      if (input.id !== null) audioFile(dir, index.items.find(x => x.id === input.id));
      const volume = input.volume ?? index.volume ?? (plan.suggestion.hasDialogue ? 0.34 : 0.8);
      need(Number.isFinite(volume) && volume >= 0.02 && volume <= 1, '配乐音量须在 0.02 至 1 之间');
      index.selectedId = input.id;
      index.volume = Math.round(volume * 100) / 100;
      commit(directory(project, episode, true), index);
      return reply();
    }

    const style = input.style == null || input.style === 'auto' ? plan.suggestion.style : input.style;
    need(typeof style === 'string' && Object.hasOwn(styles, style), '不支持的配乐风格');
    const duration = input.duration ?? plan.suggestion.duration;
    need(Number.isFinite(duration) && duration >= 1 && duration <= 600, '配乐长度须为 1 至 600 秒，可手动指定时长');
    const bpm = input.bpm ?? tempo(style, duration, plan.explicitBpm);
    need(Number.isFinite(bpm) && bpm >= 50 && bpm <= 200, '配乐速度须为 50 至 200 BPM');
    const seed = input.seed ?? randomInt(1, 2147483648);
    need(Number.isSafeInteger(seed) && seed > 0 && seed <= 2147483647, '配乐种子须为 1 至 2147483647 的整数');
    const request = digest([input.style ?? 'auto', input.duration, input.bpm, input.seed]);
    if (operationId != null) {
      need(typeof operationId === 'string' && operationId.length > 0 && operationId.length <= 256, 'operationId 无效');
      const old = index.items.find(x => x.operationId === operationId);
      if (old) {
        need(old.request === request, '同一 operationId 已用于不同的配乐参数', 'CONFLICT');
        audioFile(dir, old);
        return reply(old.id);
      }
    }
    need(!busy.has(dir), '本集正在生成配乐，请稍后刷新列表', 'CONFLICT');
    directory(project, episode, true);
    busy.add(dir);
    const id = randomUUID().replaceAll('-', '');
    const tmp = path.join(dir, id + '.part');
    const file = path.join(dir, id + '.wav');
    const cues = plan.cues.filter(t => t > 0 && t < duration);
    const dialogue = plan.dialogue.filter(d => d.start < duration).map(d => ({ ...d, end: Math.min(d.end, duration) }));
    try {
      const sampleDir = resolveProjectSampleDir(project.root);
      const result = await renderLocalScore({ file: tmp, duration, bpm, style, seed, cues, dialogue, sampleDir });
      const hash = createHash('sha256');
      for await (const chunk of fs.createReadStream(tmp)) hash.update(chunk);
      const current = context(project, episode);
      need(directory(project, episode) === dir, '作品目录已变，请重新打开', 'CONFLICT');
      // A user may select a previous take while a new one is being rendered.
      index = readIndex(dir);
      const item = { id, name: styles[style][0] + ' · ' + String(index.items.length + 1).padStart(2, '0'),
        style, bpm, duration: result.duration, seed, created: new Date(now()).toISOString(), beats: round(result.duration * bpm / 60),
        cueCount: cues.length, signature: plan.signature, size: fs.statSync(tmp).size, digest: hash.digest('hex'),
        ...(operationId ? { operationId, request } : {}) };
      index.items.unshift(item);
      fs.renameSync(tmp, file);
      try { commit(dir, index); }
      catch (err) { fs.rmSync(file, { force: true }); throw err; }
      return reply(id, current);
    } finally {
      busy.delete(dir);
      fs.rmSync(tmp, { force: true });
    }
  }
  async function mp3File(dir, wav) {
    const target = wav.path.replace(/\.wav$/, '.mp3');
    const wavStat = fs.lstatSync(wav.path);
    const existing = fs.lstatSync(target, { throwIfNoEntry: false });
    if (existing) {
      need(existing.isFile() && !existing.isSymbolicLink() && existing.nlink === 1, '只能读取本集的配乐文件', 'FORBIDDEN');
      if (existing.size > 0 && existing.mtimeMs >= wavStat.mtimeMs) {
        return { path: target, size: existing.size, mime: 'audio/mpeg' };
      }
    }
    let task = mp3Pending.get(target);
    if (!task) {
      task = (async () => {
        const tmp = path.join(dir, '.' + path.basename(target) + '.' + randomUUID() + '.part.mp3');
        try {
          await runMedia('ffmpeg', ['-y', '-v', 'error', '-i', wav.path, '-vn', '-c:a', 'libmp3lame', '-q:a', '2', tmp], {
            step: 'score_mp3', timeoutMs: 2 * 60_000
          });
          fs.renameSync(tmp, target);
        } finally {
          fs.rmSync(tmp, { force: true });
        }
      })().finally(() => mp3Pending.delete(target));
      mp3Pending.set(target, task);
    }
    await task;
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    need(stat?.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size > 0, 'MP3 导出失败', 'CONFLICT');
    return { path: target, size: stat.size, mime: 'audio/mpeg' };
  }
  function file({ projectId, episode, id, format = 'wav' }) {
    need(format === 'wav' || format === 'mp3', '配乐下载格式仅支持 wav 或 mp3');
    const dir = directory(handle(projectId), episodeOf(episode));
    const wav = audioFile(dir, readIndex(dir).items.find(x => x.id === id));
    return format === 'mp3' ? mp3File(dir, wav) : wav;
  }
  function guideContext(project, episode) {
    if (!episode || readCutPlan(project, episode)?.bgmTracks?.length) return null;
    const dir = directory(project, episodeOf(episode));
    const index = readIndex(dir);
    const item = index.items.find(x => x.id === index.selectedId);
    if (!item) return null;
    audioFile(dir, item);
    const beatSec = 60 / item.bpm;
    return {
      source: item.name, bpm: item.bpm, duration: item.duration, digestId: item.digest.slice(0, 12),
      timeline: { kind: 'local-score', id: item.id, style: item.style, duration: item.duration,
        tempo: { bpm: item.bpm, beatSec, beatsPerBar: 4, barSec: beatSec * 4 }, beats: item.beats },
      rules: ['这是本集选用的纯音乐。需要卡点时从 0 秒按 beatSec 换算动作和切点，四拍一小节。']
    };
  }
  return { run, file, guideContext };
}
