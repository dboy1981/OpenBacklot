// 1-to-N reference breakdown & causality-preserving adaptation service.
// Single source of truth: loads SOP guidance directly from skills/openbacklot-adaptation/SKILL.md.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ProjectError } from '../../packages/project/index.js';
import { probe } from '../../packages/media/tools.js';
import { analyzeReferenceMedia, MAX_REFERENCE_SECONDS } from './reference-film.js';
import { readSkillMarkdown } from './mcp-resources.js';
import { assertPublicUrl, downloadSafeReference, isPlatformVideoUrl, resolvePlatformReference } from './reference-ingest.js';

const SAFE_HASH = /^[a-f0-9]{12,64}$/i;
const SAFE_RUN = /^[a-z0-9][a-z0-9_-]{1,60}$/i;

function need(ok, msg) {
  if (!ok) throw new ProjectError('INVALID', msg);
}

function defaultDirections(causality, title) {
  const core = `${causality.motivation} → ${causality.trigger} → ${causality.reaction} → ${causality.outcome}`;
  return [
    {
      id: 'urban-suspense',
      label: '现代都市悬疑反转',
      genre: '9:16 都市悬疑短剧',
      style: '现代雨夜都市写实电影质感：冷青环境光与局部暖色焦点强对比，浅景深微表情克制。',
      keptStructure: `完整保留原因果链（${core}）与关键反转前的呼吸停顿节奏`,
      changedWorld: `将《${title}》置换为现代职场/夜归都市封闭空间，采用全新人物、对白与关键信物`
    },
    {
      id: 'period-intrigue',
      label: '古风权谋密室对峙',
      genre: '9:16 古风权谋短剧',
      style: '低饱和水墨玄黑与朱砂暖烛火对比，古典建筑前景框景，构图工整克制。',
      keptStructure: `沿用原戏剧张力升级曲线与正反打情绪反差（${core}）`,
      changedWorld: `置换为古风宫廷/客栈夜宴密室，以玉佩/密信替代现代触发道具`
    },
    {
      id: 'cyber-motion-comic',
      label: '国风赛博漫剧（2.5D 省费）',
      genre: '国风赛博漫剧',
      style: '国风赛博高精度厚涂漫剧原画，朱红灯笼与青蓝全息霓虹对比，空镜可用本机 2.5D 运镜。',
      keptStructure: `复用原镜头节拍与揭晓时机（${core}）`,
      changedWorld: `重构为赛博长安/未来轨道站，适配漫剧原画预演与低成本制作流程`
    }
  ];
}

function normalizeCausality(raw = {}, fallbackText = '') {
  const excerpt = String(fallbackText || '').trim().slice(0, 80);
  return {
    motivation: String(raw.motivation || (excerpt ? `主角围绕「${excerpt.slice(0, 28)}」建立开场目标` : '主角处于脆弱平衡并怀有明确诉求')).trim(),
    trigger: String(raw.trigger || '第 1 镜出现意外线索、冲突提问或异常道具打破平衡').trim(),
    reaction: String(raw.reaction || '对手施压与主角微表情/停顿反应推高张力').trim(),
    outcome: String(raw.outcome || '关键证据揭晓实现情绪反转或留下强悬念钩子').trim()
  };
}

// A beat duration can be a default. Only carry explicit in-bounds source times
// from an actual video into the storyboard, never infer them by summing beats.
function referenceTiming(beat, summary) {
  const {sourceStart,sourceEnd}=beat;
  if (summary?.kind!=='video' || summary.timingUnavailable || !Number.isFinite(sourceStart) || !Number.isFinite(sourceEnd) ||
      sourceStart<0 || sourceEnd<=sourceStart || sourceEnd>summary.duration) return null;
  return {sourceStart,sourceEnd};
}

function cameraReason(beat, summary) {
  const timing=referenceTiming(beat,summary);
  const prefix=timing ? '参考片 '+timing.sourceStart+'–'+timing.sourceEnd+' 秒，' : '';
  return (prefix+'呼应参考节拍（'+(beat.role || 'beat')+'）').slice(0,60);
}

function normalizeBeats(rawBeats, durationSeconds = 15, summary = null) {
  if (Array.isArray(rawBeats) && rawBeats.length) {
    return rawBeats.map((b, idx) => ({
      seq: idx + 1,
      ...referenceTiming(b,summary),
      duration: Math.max(2, Math.min(12, Number(b.duration) || 4)),
      framing: String(b.framing || (idx === 0 ? '特写' : idx === rawBeats.length - 1 ? '中近景' : '近景')),
      camera: String(b.camera || (idx === rawBeats.length - 1 ? '慢推' : '固定')),
      role: String(b.role || (idx === 0 ? 'hook' : idx === rawBeats.length - 1 ? 'climax' : 'escalation')),
      summary: String(b.summary || b.action || `第 ${idx + 1} 拍剧情推进`)
    }));
  }
  const per = Math.max(3, Math.min(6, Math.round(durationSeconds / 3)));
  return [
    { seq: 1, duration: per, framing: '特写', camera: '微推', role: 'hook', summary: '3 秒钩子：异常触发物或冲突提问打破平衡' },
    { seq: 2, duration: per, framing: '近景', camera: '固定', role: 'escalation', summary: '正面反应与对手施压，信息逐拍释放' },
    { seq: 3, duration: per, framing: '中近景', camera: '慢推', role: 'climax', summary: '0.5 秒呼吸停顿后揭晓反转或留下悬念' }
  ];
}

export function loadAdaptationSop() {
  try {
    const skill = readSkillMarkdown('adaptation');
    return { uri: skill.uri, name: skill.name, text: skill.text };
  } catch {
    return { uri: 'openbacklot://skills/adaptation', name: 'openbacklot-adaptation', text: '' };
  }
}

export function createAdaptationService({ homeDir, createProjectFromAdaptation }) {
  const rootDir = path.join(homeDir, 'adaptations');
  const cacheDir = path.join(rootDir, '_cache');

  const sourceDir = hash => {
    need(SAFE_HASH.test(String(hash || '')), '无效的参考源哈希');
    return path.join(rootDir, String(hash).toLowerCase());
  };

  function readSource(hash) {
    const file = path.join(sourceDir(hash), 'source.json');
    if (!fs.existsSync(file)) throw new ProjectError('NOT_FOUND', '找不到该参考源分析：' + hash);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  function listRunsFor(hash) {
    const rdir = path.join(sourceDir(hash), 'runs');
    if (!fs.existsSync(rdir)) return [];
    return fs.readdirSync(rdir)
      .filter(f => f.endsWith('.json'))
      .sort()
      .map(f => {
        try { return JSON.parse(fs.readFileSync(path.join(rdir, f), 'utf8')); }
        catch { return null; }
      })
      .filter(Boolean);
  }

  return {
    async analyze({
      storyText = null,
      filePath = null,
      videoUrl = null,
      title = null,
      causality = null,
      characters = null,
      beats = null,
      directions = null,
      allowPlatformResolver = false,
      force = false
    } = {}) {
      let kind = null;
      let sourceHash = null;
      let mediaSummary = null;
      let label = title ? String(title).trim() : '';
      let cachedPath = null;

      if (typeof storyText === 'string' && storyText.trim()) {
        kind = 'story';
        const clean = storyText.trim();
        sourceHash = createHash('sha256').update('story:' + clean).digest('hex').slice(0, 24);
        if (!label) label = clean.split(/\r?\n/)[0].slice(0, 32) || '故事改编源';
      } else if (typeof filePath === 'string' && filePath.trim()) {
        kind = 'file';
        const resolved = path.resolve(filePath.trim());
        need(fs.existsSync(resolved) && fs.lstatSync(resolved).isFile(), '找不到指定的本地参考片文件');
        const buf = fs.readFileSync(resolved);
        sourceHash = createHash('sha256').update(buf).digest('hex').slice(0, 24);
        if (!label) label = path.basename(resolved, path.extname(resolved));
        cachedPath = resolved;
      } else if (typeof videoUrl === 'string' && videoUrl.trim()) {
        kind = 'url';
        const cleanUrl = videoUrl.trim();
        await assertPublicUrl(cleanUrl);
        sourceHash = createHash('sha256').update('url:' + cleanUrl).digest('hex').slice(0, 24);
        if (!label) label = new URL(cleanUrl).hostname + ' 参考片';
        if (!force && fs.existsSync(path.join(sourceDir(sourceHash), 'source.json'))) {
          const existing = readSource(sourceHash);
          return { analysis: existing, runs: listRunsFor(sourceHash), reused: true, sopUri: 'openbacklot://skills/adaptation' };
        }
        const dl = isPlatformVideoUrl(cleanUrl) && allowPlatformResolver
          ? await resolvePlatformReference(cleanUrl, cacheDir)
          : await downloadSafeReference(cleanUrl, cacheDir);
        cachedPath = dl.filePath;
        sourceHash = dl.sha256.slice(0, 24);
      } else {
        throw new ProjectError('INVALID', '请提供 storyText、filePath 或 videoUrl 之一');
      }

      const dir = sourceDir(sourceHash);
      const sourceFile = path.join(dir, 'source.json');
      if (!force && fs.existsSync(sourceFile)) {
        return {
          analysis: readSource(sourceHash),
          runs: listRunsFor(sourceHash),
          reused: true,
          sopUri: 'openbacklot://skills/adaptation'
        };
      }

      if (cachedPath) {
        const info = await probe(cachedPath).catch(() => null);
        if (!info?.video || !(info.duration > 0)) {
          mediaSummary = { duration: info?.duration ?? 15, timingUnavailable: true,
            note: '未提取音画细节（媒体工具不可用或非标准视频）' };
        } else {
          // Keep verified duration and explicit beat annotations even if a
          // full scan exceeds the Studio limit or a decoder is unavailable.
          const timing = { kind: 'video', duration: info.duration };
          mediaSummary = info.duration > MAX_REFERENCE_SECONDS
            ? { ...timing, note: '超过 10 分钟，未自动分析切点，可截取片段后分析' }
            : await analyzeReferenceMedia(cachedPath, info).catch(() => ({
                ...timing, note: '已核对时长，未能提取切点与音轨细节'
              }));
        }
      }

      const normCausality = normalizeCausality(causality ?? {}, storyText ?? label);
      const normBeats = normalizeBeats(beats, mediaSummary?.duration ?? 15, mediaSummary);
      const normChars = Array.isArray(characters) && characters.length
        ? characters.slice(0, 5)
        : [
          { name: '主角A', role: '核心视角人物', motivation: normCausality.motivation },
          { name: '对手B', role: '冲突制造者', motivation: '阻止主角达成目标或掩盖真相' }
        ];
      const normDirs = Array.isArray(directions) && directions.length
        ? directions
        : defaultDirections(normCausality, label);

      const sop = loadAdaptationSop();
      const record = {
        schemaVersion: 1,
        sourceHash,
        kind,
        title: label,
        createdAt: new Date().toISOString(),
        storyExcerpt: typeof storyText === 'string' ? storyText.trim().slice(0, 1200) : null,
        sourceUrl: kind === 'url' ? String(videoUrl).trim() : null,
        mediaSummary,
        causality: normCausality,
        characters: normChars,
        beats: normBeats,
        directions: normDirs,
        sopUri: sop.uri,
        policy: '参考原片仅作结构分析，按指纹禁止进入作品素材库；请原创角色、对白与画面。'
      };

      fs.mkdirSync(path.join(dir, 'runs'), { recursive: true });
      fs.writeFileSync(sourceFile, JSON.stringify(record, null, 2) + '\n');
      return { analysis: record, runs: listRunsFor(sourceHash), reused: false, sopUri: sop.uri };
    },

    listSources() {
      if (!fs.existsSync(rootDir)) return { sources: [] };
      const sources = [];
      for (const ent of fs.readdirSync(rootDir, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name === '_cache' || !SAFE_HASH.test(ent.name)) continue;
        const sf = path.join(rootDir, ent.name, 'source.json');
        if (!fs.existsSync(sf)) continue;
        try {
          const src = JSON.parse(fs.readFileSync(sf, 'utf8'));
          const runs = listRunsFor(ent.name);
          sources.push({
            sourceHash: src.sourceHash,
            title: src.title,
            kind: src.kind,
            createdAt: src.createdAt,
            beatCount: src.beats?.length ?? 0,
            runCount: runs.length,
            runs: runs.map(r => ({ runId: r.runId, title: r.title, directionId: r.directionId, compiledProjectId: r.compiledProjectId ?? null }))
          });
        } catch {}
      }
      return { sources };
    },

    getSource(hash) {
      return { analysis: readSource(hash), runs: listRunsFor(hash) };
    },

    draftRun({
      sourceHash,
      directionId = null,
      duplicateFromRunId = null,
      title = null,
      logline = null,
      style = null,
      sceneName = null,
      sceneDescription = null,
      characters = null,
      beats = null,
      notes = ''
    } = {}) {
      const source = readSource(sourceHash);
      const rdir = path.join(sourceDir(sourceHash), 'runs');
      fs.mkdirSync(rdir, { recursive: true });

      let base = null;
      if (duplicateFromRunId) {
        need(SAFE_RUN.test(String(duplicateFromRunId)), '无效的源分支 ID');
        const bf = path.join(rdir, `${duplicateFromRunId}.json`);
        if (!fs.existsSync(bf)) throw new ProjectError('NOT_FOUND', '找不到待复制的改编分支：' + duplicateFromRunId);
        base = JSON.parse(fs.readFileSync(bf, 'utf8'));
      }

      const dirSpec = source.directions.find(d => d.id === (directionId ?? base?.directionId)) ?? source.directions[0];
      const runId = `run-${randomUUID().slice(0, 8)}`;
      const run = {
        runId,
        sourceHash: source.sourceHash,
        parentRunId: base?.runId ?? null,
        directionId: dirSpec?.id ?? 'custom',
        directionLabel: dirSpec?.label ?? '自定义改编',
        createdAt: new Date().toISOString(),
        title: (title && String(title).trim()) || (base ? `${base.title}（分支）` : `${source.title}·${dirSpec?.label ?? '改编'}`),
        logline: (logline && String(logline).trim()) || base?.logline || `${dirSpec?.changedWorld ?? source.title}：${source.causality.trigger}，最终${source.causality.outcome}。`,
        style: (style && String(style).trim()) || base?.style || dirSpec?.style || '9:16 电影感写实光影，画面干净克制。',
        sceneName: (sceneName && String(sceneName).trim()) || base?.sceneName || '核心主场景',
        sceneDescription: (sceneDescription && String(sceneDescription).trim()) || base?.sceneDescription || `${dirSpec?.label ?? '原创'}核心封闭空间，前景层次清晰，主辅光对比鲜明。`,
        characters: Array.isArray(characters) && characters.length
          ? characters.slice(0, 5)
          : (base?.characters ?? source.characters.map((c, idx) => ({
            name: c.name || `原创角色${idx + 1}`,
            role: c.role || (idx === 0 ? '主角' : '对手'),
            appearance: c.appearance || `${idx === 0 ? '女，25岁，神情冷静利落' : '男，32岁，气场强势压迫'}，原创造型与辨识度配饰。`,
            costume: c.costume || '利落深色正装/主题服装',
            personality: c.personality || c.motivation || '目标明确',
            voice: c.voice || (idx === 0 ? '女声，清晰沉稳' : '男声，低沉克制')
          }))),
        beats: Array.isArray(beats) && beats.length ? beats : (base?.beats ?? source.beats),
        causality: source.causality,
        keptStructure: dirSpec?.keptStructure ?? '',
        notes: String(notes || ''),
        compiledProjectId: null
      };

      fs.writeFileSync(path.join(rdir, `${runId}.json`), JSON.stringify(run, null, 2) + '\n');
      return { run, sourceTitle: source.title };
    },

    compileRun({ sourceHash, runId, title = null, path: projectPath = null, preset = 'managed_fast', specialty = null }, caller) {
      const source = readSource(sourceHash);
      need(SAFE_RUN.test(String(runId || '')), '无效的改编分支 ID');
      const rf = path.join(sourceDir(sourceHash), 'runs', `${runId}.json`);
      if (!fs.existsSync(rf)) throw new ProjectError('NOT_FOUND', '找不到改编分支：' + runId);
      const run = JSON.parse(fs.readFileSync(rf, 'utf8'));

      const finalTitle = (title && String(title).trim()) || run.title;
      const resolvedSpecialty = specialty || (run.directionId === 'cyber-motion-comic' ? 'comic' : undefined);

      const assets = [
        { type: 'style', name: '整体画风', description: run.style },
        ...run.characters.map(c => ({
          type: 'character',
          name: c.name,
          appearance: c.appearance || c.description || '原创人物外貌特征',
          costume: c.costume || '主题服装',
          personality: c.personality || '鲜明性格',
          voice: c.voice || '自然人声',
          catchphrase: ''
        })),
        { type: 'scene', name: run.sceneName, description: run.sceneDescription }
      ];

      const charNames = run.characters.map(c => c.name);
      const lead = charNames[0] || '主角';
      const shots = run.beats.map((b, i) => ({
        seq: i + 1,
        duration: Math.max(2, Math.min(12, Number(b.duration) || 4)),
        scene: run.sceneName,
        characters: b.characters ?? (i === 0 ? [lead] : charNames.slice(0, 2)),
        prop_refs: [],
        framing: b.framing || '近景',
        camera: b.camera || '固定',
        action: b.action || b.summary || `第 ${i + 1} 拍改编动作推进`,
        source_excerpt: b.summary || `第 ${i + 1} 拍`,
        story_evidence: b.story_evidence || b.summary || '',
        light: '主辅光清晰对比，突出人物情绪与关键细节',
        camera_reason: cameraReason(b, source.mediaSummary),
        business: '',
        emotion: i === 0 ? '平静→警觉' : (i === run.beats.length - 1 ? '蓄力→反转' : '试探→升级'),
        speaker: b.speaker || '',
        line: b.line || '',
        speech_mode: b.line ? 'onscreen' : 'auto',
        image_prompt: `${b.framing || '近景'}，${run.sceneName}，${b.action || b.summary}（${run.style.slice(0, 48)}）`,
        first_frame_source: 'independent',
        first_frame_reason: `改编第 ${i + 1} 镜起幅`,
        code_template: resolvedSpecialty === 'comic' && i === 0 ? 'still' : '',
        reuse_of: 0,
        video_prompt: ''
      }));

      const scriptLines = [
        `第1集：${finalTitle}`,
        `【场景1】${run.sceneName}`,
        ...shots.map(s => (s.line ? `${s.speaker || lead}：${s.line}` : `△${s.action}`))
      ].join('\n');

      const outline = {
        logline: run.logline,
        hook: run.causality.trigger,
        selling_points: [run.directionLabel, '戏剧因果链保核换壳', '100% 原创角色与视觉资产'],
        characters: run.characters.map(c => ({ name: c.name, role: c.role || '角色', description: c.appearance || c.personality || '' })),
        episodes: [{ no: 1, title: finalTitle, summary: run.logline, cliffhanger: run.causality.outcome }]
      };

      const compiled = createProjectFromAdaptation({
        title: finalTitle,
        path: projectPath,
        preset,
        specialty: resolvedSpecialty,
        preferences: [
          { stage: 'all', rule: `保核换壳改编基准：${run.keptStructure || run.causality.trigger}；严禁复用参考原片画面`, condition: '' }
        ],
        originalName: `${finalTitle}-改编原稿.txt`,
        originalText: scriptLines,
        outline,
        assets,
        episode: { title: finalTitle, summary: run.logline, script: scriptLines },
        storyboard: { shots },
        adaptationMeta: {
          sourceHash: source.sourceHash,
          sourceTitle: source.title,
          runId: run.runId,
          directionId: run.directionId,
          causality: run.causality
        }
      }, caller);

      run.compiledProjectId = compiled.projectId;
      run.compiledAt = new Date().toISOString();
      fs.writeFileSync(rf, JSON.stringify(run, null, 2) + '\n');

      return { ...compiled, sourceHash: source.sourceHash, runId: run.runId, adaptationMeta: compiled.adaptationMeta };
    }
  };
}
