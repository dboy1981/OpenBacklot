// 歌曲时间线服务：分析一首歌 → 存进作品 → 写分镜时作为音乐依据 → 检查分镜切点贴不贴音乐。
// 时间线按“作品 + 集”保存（不填集数则作为整部作品的默认歌曲），
// 分镜写作指南（get_writing_guide kind=storyboard/shot_prompt）会自动带上紧凑摘要。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { contentTarget, ProjectError } from '../../packages/project/index.js';
import { analyzeSong, songDigest, checkCutsAgainstSong, renderBeatCheck, fmtTime, roleLabel, SONG_ANALYSIS_VERSION } from '../../packages/media/song-analysis.js';
import { MediaError } from '../../packages/media/tools.js';

const need = (ok, message, details) => { if (!ok) throw new ProjectError('INVALID', message, details); };
const SONG_DIR = '00-音乐';
const AUDIO_EXT = /\.(mp3|wav|m4a|aac|flac|ogg|opus|mp4|mov)$/i;
const epKey = ep => (ep ? `E${String(ep).padStart(3, '0')}` : 'default');

export function songFiles(project, episode = null) {
  const dir = path.join(project.root, SONG_DIR);
  const key = epKey(episode);
  return { dir, timeline: path.join(dir, `${key}-歌曲时间线.json`), beatCheck: path.join(dir, `${key}-节拍核对.m4a`), key };
}

export function loadSongTimeline(project, episode = null, { fallback = true } = {}) {
  const tryRead = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  const own = episode ? tryRead(songFiles(project, episode).timeline) : null;
  if (own) return own;
  return fallback || !episode ? tryRead(songFiles(project, null).timeline) : null;
}

/** 写分镜时附带的音乐上下文（紧凑）。 */
export function songGuideContext(project, episode = null) {
  const tl = loadSongTimeline(project, episode);
  if (!tl) return null;
  const review = (tl.lyrics?.lines ?? []).filter(l => l.needsReview).length;
  return {
    source: tl.source?.name,
    digestId: tl.source?.digest?.slice(0, 12),
    bpm: tl.tempo.bpm,
    duration: tl.duration,
    timeline: songDigest(tl, { maxLyricLines: 60, maxMoments: 30 }),
    ...(review ? { lyricsNeedingReview: review } : {}),
    rules: [
      '分镜总时长对齐歌曲（或用户指定的段落）；每镜 duration 允许小数，按拍长（tempo.beatSec）的整数倍设计更容易卡点。',
      '切点落在拍点或强拍上最稳；要拖拍、跨拍长镜或故意错拍时，在 camera_reason 写明意图。',
      '段落入口（尤其副歌候选、能量突升）是揭示、换景或动作爆发的位置；句间空隙适合反应镜和动作镜。',
      '标 ⚠ 的歌词时间或文字未经核对，不要把关键剧情动作只押在这些句子上。',
      '写完用 manage_project(action="analyze_song", mode="check_cuts", episode) 检查切点。'
    ]
  };
}

export function createSongService({ handle, resolveAudio = null, now = () => Date.now() }) {
  const allowedRoots = project => {
    const home = os.homedir();
    const extra = (process.env.OPENBACKLOT_MEDIA_DIRS ?? '').split(path.delimiter).filter(Boolean);
    return [project.root, os.tmpdir(), '/tmp', '/private/tmp', ...['Downloads', 'Desktop', 'Movies', 'Music', 'Documents'].map(d => path.join(home, d)), ...extra]
      .map(p => { try { return fs.realpathSync(p); } catch { return null; } }).filter(Boolean);
  };

  function resolveSongFile(project, spec) {
    need(typeof spec === 'string' && spec.trim() && spec.length <= 1000, '请用 path 提供歌曲文件路径（MP3/WAV/M4A/FLAC，或带音轨的 MP4）');
    const raw = spec.trim();
    if (resolveAudio && !path.isAbsolute(raw) && !/[\\/]/.test(raw)) {
      const hit = resolveAudio(project, raw);
      if (hit?.file) return hit.file;
    }
    let real;
    try { real = fs.realpathSync(path.isAbsolute(raw) ? raw : path.join(project.root, raw)); } catch { throw new ProjectError('NOT_FOUND', '找不到歌曲文件：' + raw); }
    if (!allowedRoots(project).some(r => real === r || real.startsWith(r + path.sep))) {
      throw new ProjectError('FORBIDDEN', '歌曲文件不在允许读取的目录中（作品目录、下载、桌面、音乐、文稿等）', { allowed: allowedRoots(project) });
    }
    need(fs.statSync(real).isFile() && AUDIO_EXT.test(real), '歌曲须为音频文件（MP3/WAV/M4A/AAC/FLAC/OGG）或带音轨的 MP4/MOV');
    return real;
  }

  function digestFile(file) {
    const h = createHash('sha256');
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(1 << 20);
      let n;
      while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
    } finally { fs.closeSync(fd); }
    return h.digest('hex');
  }

  function save(project, episode, tl) {
    const f = songFiles(project, episode);
    fs.mkdirSync(f.dir, { recursive: true });
    const tmp = f.timeline + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(tl, null, 1));
    fs.renameSync(tmp, f.timeline);
    return f;
  }

  function summary(project, episode, tl, f, { includeBeats = false, beatCheck = null } = {}) {
    const lyrics = tl.lyrics?.lines ?? [];
    const review = lyrics.filter(l => l.needsReview);
    return {
      projectId: project.manifest.projectId,
      ...(episode ? { episode } : { scope: 'project' }),
      song: { name: tl.source?.name, file: tl.source?.file, duration: tl.duration, durationLabel: fmtTime(tl.duration) },
      tempo: tl.tempo,
      meter: tl.meter,
      sections: tl.sections.map(s => ({ label: s.label, role: s.role, roleLabel: roleLabel(s.role), start: s.start, end: s.end, range: `${fmtTime(s.start)}–${fmtTime(s.end)}`, bars: s.bars, energy: s.energy, confidence: s.confidence })),
      moments: tl.moments,
      lyrics: { source: tl.lyrics?.source, engine: tl.lyrics?.engine ?? tl.analysis?.lyricsEngine, lineCount: lyrics.length, needsReview: review.length, lines: lyrics },
      digest: songDigest(tl),
      ...(includeBeats ? { beats: tl.beats, bars: tl.bars } : { beatCount: tl.beats.length, barCount: tl.bars.length }),
      files: { timeline: f.timeline, ...(beatCheck ? { beatCheck } : fs.existsSync(f.beatCheck) ? { beatCheck: f.beatCheck } : {}) },
      ...(tl.corrections?.length ? { corrections: tl.corrections.length } : {}),
      guidance: nextSteps(tl, review.length)
    };
  }

  function nextSteps(tl, reviewCount) {
    const steps = [];
    if (tl.lyrics?.source === 'untimed') steps.push('本机没有识别引擎，歌词还没打时间：请用户提供 LRC 歌词（多数音乐平台可导出），或用 mode="correct_lyrics", options={lines:[{index,start,end}]} 逐句填起止秒。');
    else if (tl.lyrics?.source === 'none') steps.push('没有歌词：纯音乐可直接按段落与能量设计；有人声的话，提供歌词文本或 LRC 后重新分析。');
    if (reviewCount) steps.push(`有 ${reviewCount} 句歌词标了待核对：把节拍核对音轨和这些句子给用户听/看，改好后用 mode="correct_lyrics", options={lines:[…]} 回写，再据此设计关键镜头。`);
    if (tl.tempo.confidence < 0.3 || tl.meter.downbeatConfidence < 0.3) steps.push(`速度或强拍把握不高：请用户听节拍核对音轨（强拍高音、其余拍低音）。若不对，用 options={tempoHint: ${tl.tempo.candidates.filter(c => Math.abs(c - tl.tempo.bpm) > 1.5)[0] ?? '实际BPM'}} 重新分析。`);
    steps.push('写分镜：get_writing_guide(kind="storyboard") 会自带这份音乐时间线；每镜 duration 按秒（可小数）对齐切点。写完用 mode="check_cuts" 检查切点。');
    steps.push('预览：compose_episode(mode="preview", bgm=<歌曲路径>, bgmVolume=1) 会用原曲铺底且不做张力压低。');
    return steps;
  }

  function readStoryboardShots(project, episode, revisionId = null) {
    const view = project.view(contentTarget('storyboard', episode));
    const candidates = view.revisions.filter(r => r.state === 'candidate');
    const rev = revisionId ?? candidates.at(-1)?.id ?? view.accepted;
    if (!rev) throw new ProjectError('NOT_FOUND', `第 ${episode} 集还没有分镜，或直接用 options={shots:[{duration}]} 传入要检查的镜长`);
    const value = JSON.parse(Buffer.from(project.read(rev).bytes).toString('utf8') || 'null');
    const shots = Array.isArray(value?.shots) ? value.shots : [];
    need(shots.length > 0, '这一版分镜没有镜头');
    return { revisionId: rev, shots: shots.map((s, i) => ({ seq: s.seq ?? i + 1, duration: Number(s.duration) || 0 })) };
  }

  return {
    async analyze(input, { signal } = {}) {
      const project = handle(input.projectId);
      const episode = input.episode ? Number(input.episode) : null;
      const file = resolveSongFile(project, input.path ?? input.file ?? input.song);
      const lyrics = typeof input.lyrics === 'string' ? input.lyrics.slice(0, 60_000) : '';
      const tempoHint = input.tempoHint != null ? Number(input.tempoHint) : null;
      if (tempoHint != null) need(tempoHint >= 40 && tempoHint <= 240, 'tempoHint 须在 40–240 BPM 之间');
      let tl;
      try {
        tl = await analyzeSong(file, {
          lyrics,
          language: typeof input.language === 'string' ? input.language.slice(0, 8) : 'zh',
          transcribe: input.transcribe === false ? 'never' : 'auto',
          tempoHint,
          signal
        });
      } catch (error) {
        if (error instanceof MediaError) throw new ProjectError(error.code, '分析歌曲：' + error.message, error.details);
        if (error?.code === 'INVALID') throw new ProjectError('INVALID', error.message);
        throw new ProjectError('FAILED', '分析歌曲失败：' + error.message);
      }
      tl.source = { name: path.basename(file), file, digest: digestFile(file), analyzedAt: new Date(now()).toISOString(), lyricsProvided: Boolean(lyrics), ...(tempoHint ? { tempoHint } : {}) };
      const f = save(project, episode, tl);
      let beatCheck = null;
      if (input.beatCheck !== false) {
        try { beatCheck = await renderBeatCheck(file, tl, f.beatCheck, { signal }); } catch { beatCheck = null; }
      }
      return summary(project, episode, tl, f, { includeBeats: input.includeBeats === true, beatCheck });
    },

    get(input) {
      const project = handle(input.projectId);
      const episode = input.episode ? Number(input.episode) : null;
      const tl = loadSongTimeline(project, episode);
      if (!tl) throw new ProjectError('NOT_FOUND', '这部作品还没有分析过歌曲：先用 manage_project(action="analyze_song", path=<歌曲文件>, lyrics=<歌词或 LRC>)');
      const own = episode && fs.existsSync(songFiles(project, episode).timeline);
      return summary(project, own ? episode : null, tl, songFiles(project, own ? episode : null), { includeBeats: input.includeBeats === true });
    },

    /** lines：[{index, text?, start?, end?}]，或 lyrics 为整份 LRC（整体替换）。 */
    correctLyrics(input) {
      const project = handle(input.projectId);
      const episode = input.episode ? Number(input.episode) : null;
      const ownFile = episode && fs.existsSync(songFiles(project, episode).timeline) ? episode : null;
      const tl = loadSongTimeline(project, episode);
      if (!tl) throw new ProjectError('NOT_FOUND', '还没有歌曲时间线，先分析歌曲');
      const lines = tl.lyrics?.lines ?? [];
      const edits = Array.isArray(input.lines) ? input.lines : [];
      need(edits.length > 0 && edits.length <= 300, '请用 lines=[{index, text?, start?, end?}] 提供 1–300 条修改');
      for (const e of edits) {
        const idx = Number(e.index);
        let line = lines.find(l => l.index === idx);
        if (!line) {
          need(e.text && e.start != null, `第 ${idx} 句不存在；新增一句需要 text 和 start`);
          line = { index: lines.length ? Math.max(...lines.map(l => l.index)) + 1 : 0, text: '', start: null, end: null };
          lines.push(line);
        }
        if (e.delete === true) { line.deleted = true; continue; }
        if (typeof e.text === 'string') { need(e.text.length <= 200, '一句歌词不超过 200 字'); line.text = e.text.trim(); }
        for (const k of ['start', 'end']) if (e[k] != null) {
          const v = Number(e[k]);
          need(Number.isFinite(v) && v >= 0 && v <= tl.duration + 1, `${k} 须在 0–${Math.ceil(tl.duration)} 秒之间`);
          line[k] = Math.round(v * 1000) / 1000;
        }
        if (line.start != null && (line.end == null || line.end <= line.start)) line.end = Math.round((line.start + 2) * 1000) / 1000;
        line.needsReview = false; line.source = 'user'; delete line.reviewReason; delete line.interpolated;
      }
      tl.lyrics.lines = lines.filter(l => !l.deleted).sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity)).map((l, i) => ({ ...l, index: i }));
      if (tl.lyrics.source === 'untimed' && tl.lyrics.lines.every(l => l.start != null)) tl.lyrics.source = 'user';
      tl.corrections = [...(tl.corrections ?? []), { at: new Date(now()).toISOString(), count: edits.length }];
      // 人声进入 / 句间空隙随歌词更新
      const timed = tl.lyrics.lines.filter(l => l.start != null);
      tl.moments = tl.moments.filter(m => !['vocal_in', 'instrumental_gap'].includes(m.kind));
      if (timed.length) tl.moments.push({ t: timed[0].start, kind: 'vocal_in', note: `人声进入：「${timed[0].text.slice(0, 20)}」`, strength: 0.9 });
      for (let i = 0; i + 1 < timed.length; i++) {
        const gap = timed[i + 1].start - timed[i].end;
        if (gap >= tl.tempo.beatSec * 2) tl.moments.push({ t: timed[i].end, end: timed[i + 1].start, kind: 'instrumental_gap', note: `句间空隙 ${gap.toFixed(1)}s（约 ${Math.round(gap / tl.tempo.beatSec)} 拍）`, strength: Math.min(1, Math.round(gap / (tl.tempo.beatSec * 8) * 100) / 100) });
      }
      tl.moments.sort((a, b) => a.t - b.t).forEach(m => { m.label = fmtTime(m.t); });
      const f = save(project, ownFile, tl);
      return summary(project, ownFile, tl, f);
    },

    checkCuts(input) {
      const project = handle(input.projectId);
      const episode = input.episode ? Number(input.episode) : null;
      const tl = loadSongTimeline(project, episode);
      if (!tl) throw new ProjectError('NOT_FOUND', '还没有歌曲时间线，先分析歌曲');
      let shots, revisionId = null;
      if (Array.isArray(input.shots) && input.shots.length) {
        shots = input.shots.map((s, i) => ({ seq: s.seq ?? i + 1, duration: Number(s.duration ?? s) }));
        need(shots.every(s => Number.isFinite(s.duration) && s.duration > 0), 'shots 每项须有正数 duration');
      } else {
        need(episode, '请提供 episode（读该集最新分镜）或 shots=[{duration}]');
        ({ shots, revisionId } = readStoryboardShots(project, episode, input.revisionId ?? null));
      }
      const startOffset = Number(input.startOffset ?? 0) || 0;
      const report = checkCutsAgainstSong(tl, shots, { startOffset, toleranceSec: Number(input.toleranceSec ?? 0.08) || 0.08 });
      return { projectId: project.manifest.projectId, ...(episode ? { episode } : {}), ...(revisionId ? { revisionId } : {}), song: tl.source?.name, bpm: tl.tempo.bpm, ...report };
    },

    guideContext: (project, episode) => songGuideContext(project, episode),
    version: SONG_ANALYSIS_VERSION
  };
}
