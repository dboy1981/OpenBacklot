// Film-only first pass. No story, notes, original filename or review context in the viewing receipt.
import { createHash, randomInt, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { contentTarget, episodeSlot, parseSlot, ProjectError, shotSlot } from '../../packages/project/index.js';
import { measure, probe, run } from '../../packages/media/tools.js';
import { buildVideoContactSheet } from '../../packages/media/post-repair.js';
import { recognizer as localAsrRecognizer, transcribeOral } from '../../packages/media/oral-asr.js';
import { parseSrtCues } from '../../packages/media/compose.js';
import { shotIdOf } from './content.js';
import { previewCommit, timedEvidence, guardSource, renderOnce } from './take-rescue.js';

const requireValue = (ok,message) => { if (!ok) throw new ProjectError('INVALID',message); };
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32);
const overlaps = (a,b,pad=0) => a.start < b.end+pad && b.start < a.end+pad;
export const filmSlot = (m,episode) => {
  const slot = parseSlot(m.slot);
  requireValue(slot?.scope === 'episode' && (!episode || slot.episode === episode) && m.kind === 'video' && !m.inputs?.animatic,
    '请选择同一集已合成的预览、试剪或成片视频');
  return slot;
};
const cacheKey = (m,name) => 'viewer-1:' + m.id + ':' + name;
const directories = new Set();
const clear = dir => {
  try { fs.rmSync(dir,{recursive:true,force:true}); directories.delete(dir); } catch { /* retry on exit */ }
};
process.once('exit', () => { for (const dir of directories) clear(dir); });

export async function viewingCopy(project,source,dir,label) {
  const guard = await guardSource(project,source);
  const file = path.join(dir,label+'.mp4');
  const original = project.media.mediaPath(source.id);
  const before = await probe(original);
  const languages = before.subtitles.flatMap((s,i)=>/^[a-z]{3}$/i.test(s.language ?? '')
    ? ['-metadata:s:s:'+i,'language='+s.language] : []);
  // Remux without generation tags, chapters or original container title. Keep soft subtitles.
  await run('ffmpeg',['-v','error','-i',original,'-map','0:v:0','-map','0:a?',
    '-map','0:s?','-map_metadata','-1','-map_metadata:s','-1','-map_chapters','-1',...languages,'-c','copy',file]);
  guard();
  const info = await probe(file);
  requireValue(info.video?.duration > 0 && Math.abs(info.video.duration-before.video.duration) < .1 &&
    Boolean(info.audio) === Boolean(before.audio) && info.subtitles.length === before.subtitles.length,
    '原片和看片文件的轨道不一致');
  return {file,info,guard};
}

export async function audienceView(project,m,input) {
  const {episode} = filmSlot(m,input.episode);
  const sources = [m];
  if (input.compareMediaId != null) {
    const other = project.media.getMedia(input.compareMediaId);
    filmSlot(other,episode);
    requireValue(other.digest !== m.digest,'匿名对照需要两份不同的影片');
    sources.splice(randomInt(2),0,other);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'ob-view-'));
  directories.add(dir);
  try {
    const files = [];
    for (const source of sources) {
      const label = files.length ? 'B' : 'A';
      const {file,info} = await viewingCopy(project,source,dir,label);
      let contactSheet = null;
      try {
        const sheetFile = path.join(dir, label + '-sheet.jpg');
        const built = await buildVideoContactSheet({ input: file, output: sheetFile, fps: 1, maxFrames: 48, columns: 6, tileWidth: 240 });
        if (built) contactSheet = { file: built.path, fps: built.fps, columns: built.columns, rows: built.rows, count: built.count, times: built.times };
      } catch {}
      let audioSummary = null;
      let transcript = null;
      if (info.audio) {
        try {
          const mReport = await measure(file, { step: 'audience_measure' });
          if (mReport?.audio) {
            audioSummary = {
              meanDb: mReport.audio.meanDb ?? null,
              maxDb: mReport.audio.maxDb ?? null,
              silent: Boolean(mReport.audio.silent),
              silences: (mReport.audio.silences ?? []).slice(0, 20)
            };
          }
          if (!mReport?.audio?.silent) {
            const asrTool = localAsrRecognizer();
            if (asrTool) {
              try {
                const asr = await transcribeOral(file, { tool: asrTool, timeout: 45_000 });
                transcript = {
                  engine: asr.engine || asrTool.engine,
                  segments: (asr.segments ?? []).slice(0, 40).map(({ start, end, text }) => ({ start, end, text }))
                };
              } catch (err) {
                if (err?.code === 'ASR_EMPTY') transcript = { engine: asrTool.engine, segments: [], empty: true };
              }
            }
          }
        } catch {}
      }
      files.push({
        label, file, duration: info.video.duration, hasAudio: Boolean(info.audio),
        ...(contactSheet ? { contactSheet } : {}),
        ...(audioSummary ? { audioSummary } : {}),
        ...(transcript ? { transcript } : {})
      });
    }
    const viewId = randomUUID();
    project.media.saveMeasurement(m.digest,cacheKey(m,'view:'+viewId),{ ids:sources.map(s=>s.id) });
    const ttl = 30*60*1000;
    setTimeout(()=>clear(dir),ttl).unref();
    return { audience:true, viewId, files, expiresAt:new Date(Date.now()+ttl).toISOString() };
  } catch (err) {
    clear(dir);
    if (err.code === 'CONFLICT') throw err;
    throw new ProjectError('FAILED','匿名看片文件准备失败，请核对原片、可用空间和本地 FFmpeg');
  }
}

const kinds = new Set(['drag','unclear','sound','continuity','performance']);
function notes(input,duration) {
  requireValue(['full','samples'].includes(input.watched),'请注明完整观看 full 或仅抽查 samples');
  for (const key of ['story','emotion']) requireValue(typeof input[key] === 'string' && input[key].trim() && input[key].length <= 500,
    '先提交看懂的故事和情绪落点，无法判断时如实写明');
  const issues = timedEvidence(input.issues ?? [],duration,12).map((r,i) => {
    const kind = input.issues[i].kind;
    requireValue(kinds.has(kind),'请注明问题类型 drag / unclear / sound / continuity / performance');
    return { ...r,kind };
  });
  return { watched:input.watched,story:input.story.trim(),emotion:input.emotion.trim(),issues };
}

// A pause can carry dramatic meaning. Only remove an explicitly identified delay,
// never a machine-detected silence by itself. Keep handles on both sides of the cut.
export function assessIssues(observation,{timeline,shots,audio,cues,unsafe}) {
  const cuts = [], used = new Set();
  const issues = observation.issues.map(issue => {
    const rows = timeline.filter(r=>overlaps(r,issue));
    const row = rows[0], idx = timeline.indexOf(row);
    const focus = rows.slice(0,4).map(r => {
      const shot = shots.get(r.id);
      return { shot:r.id,seq:r.seq, mustSee:shot?.story_evidence,emotion:shot?.emotion,end:shot?.end_state };
    });
    const hold = reason => ({ ...issue,focus,reason });
    if (issue.kind !== 'drag') return hold('先核对表演、叙事或声音，保留原画面');
    if (observation.watched !== 'full') return hold('抽查不能判断全片节奏');
    if (unsafe) return hold(unsafe);
    if (rows.length !== 1 || !shots.has(row.id)) return hold('跨镜或找不到原始分镜');
    if (row.take?.kind !== 'video') return hold('占位画面需换成实拍后再判断');
    if (row.voice || shots.get(row.id).line?.trim() || row.audioLead || row.audioTail || row.transitionIn ||
        timeline[idx+1]?.transitionIn || timeline[idx+1]?.audioLead || timeline[idx-1]?.audioTail)
      return hold('保护对白、转场和跨镜声音');
    if (observation.issues.some(other=>other !== issue && overlaps(issue,other,.12))) return hold('与其他问题区间接近或重叠');
    if (cues.some(c=>overlaps(c,issue,.18))) return hold('保留字幕及阅读余量');
    if (audio && !audio.silences?.some(([s,e]) => s <= issue.start-.15 && e >= issue.end+.15)) return hold('没有覆盖切点的连续静音证据');
    const len = issue.end-issue.start;
    if (len < .2 || len > Math.min(1.5,(row.end-row.start)*.25) || issue.start-row.start < .4 || row.end-issue.end < .4 || used.has(row))
      return hold('只试剪镜头内部一小段，保留起幅与落幅');
    used.add(row);
    cuts.push({ start:issue.start,end:issue.end });
    return { ...issue,focus,preview:true };
  });
  return { issues,cuts:cuts.sort((a,b)=>a.start-b.start) };
}

function sourceState(project,m,episode,readCutPlan) {
  const preview = episodeSlot(episode,'preview');
  const slot = project.media.listSlot(m.slot);
  const target = m.slot === preview ? slot : project.media.listSlot(preview);
  const revision = project.view(contentTarget('storyboard',episode)).accepted;
  const srt = project.media.mediaPath(m.id).replace(/\.mp4$/i,'.srt');
  const text = srt.endsWith('.srt') && fs.existsSync(srt) ? fs.readFileSync(srt,'utf8') : '';
  const cues = parseSrtCues(text);
  const current = slot.versions.find(v=>v.id === m.id);
  const timeline = m.inputs?.timeline ?? [];
  const refs = [...new Set(timeline.map(r=>r.id))].map(id => [id,...['video','voice'].map(use=>
    project.media.listSlot(shotSlot(episode,id,use)).accepted)]);
  const accepted = new Map(refs.map(([id,video,voice])=>[id,{video,voice}]));
  const fingerprint = hash([m.id,m.digest,revision,slot.accepted,slot.versions.at(-1)?.id,current?.state,current?.submitted,
    target.accepted,target.versions.at(-1)?.id,refs,readCutPlan(project,episode),text]);
  let unsafe;
  if (!['accepted','candidate'].includes(current?.state) || (current.state === 'candidate' && current.submitted) || slot.versions.at(-1)?.id !== m.id)
    unsafe = '原版已送审、已退回或已有新版';
  else if (!revision || revision !== m.inputs?.storyboardRevision || !timeline.length || m.inputs?.viewerPlan)
    unsafe = '缺少当前分镜、原版时间轴或已是盲看试剪版';
  else if (timeline.some(row=> {
    const pick = accepted.get(row.id);
    return (row.take?.kind === 'video' && pick.video !== row.take.mediaId) ||
      (pick.voice && row.voice?.mediaId !== pick.voice);
  })) unsafe = '时间轴使用未采纳或已更换的选片，先核对原镜头';
  else if (m.inputs?.subtitles && (!cues.length || cues.length !== (text.match(/-->/g) ?? []).length))
    unsafe = '缺少可核对的完整字幕时间轴';
  return {fingerprint,cues,unsafe};
}

export async function viewerCut(project,input,repair,{measured,readCutPlan,content}) {
  const a = input.audience;
  requireValue(a && ['plan','read','preview','compare'].includes(a.mode) && input.mediaId && Number.isSafeInteger(input.episode) && input.episode > 0,
    '盲看请指定集数、原版 mediaId 和 audience.mode');
  const m = project.media.getMedia(input.mediaId);
  const {episode} = filmSlot(m,input.episode);
  const base = { projectId:input.projectId,episode,mediaId:m.id };
  const key = cacheKey(m,'plan');
  const target = episodeSlot(episode,'preview');
  if (a.mode === 'read' || a.mode === 'preview') {
    const saved = project.media.measurement(m.digest,key);
    const comparison = project.media.measurement(m.digest,cacheKey(m,'latest-comparison'));
    if (a.mode === 'read' && !saved && comparison) return { ...base,comparison };
    requireValue(saved,'本版还没有盲看意见');
    const { fingerprint,...plan } = saved;
    const prior = project.media.findByInput(target,'viewerPlan',plan.planKey);
    const validate = () => {
      if (project.media.measurement(m.digest,key)?.planKey !== plan.planKey ||
          sourceState(project,m,episode,readCutPlan).fingerprint !== fingerprint)
        throw new ProjectError('CONFLICT','原片、选片、分镜或看片意见有更新，请重新核对');
    };
    if (a.mode === 'read') return { ...base,...plan, ...(comparison && { comparison }), ...(prior && { previewMediaId:prior.id }),
      stale:!prior && sourceState(project,m,episode,readCutPlan).fingerprint !== fingerprint };
    if (a.planKey !== plan.planKey) throw new ProjectError('CONFLICT','请按当前盲看意见重新核对方案编号');
    requireValue(plan.cuts.length,'没有可安全试剪的区间');
    if (prior) return { ...base,media:prior,duplicate:true,autoApproved:false };
    validate();
    return renderOnce(project,'viewer-'+plan.planKey,()=>repair({ projectId:input.projectId, mediaId:m.id, keepCandidate:true, operationId:'viewer-'+plan.planKey,
      localRepair:{cutRanges:plan.cuts}, [previewCommit]:{slot:target,validate,inputs:{viewerPlan:plan.planKey,mode:'preview'}} }));
  }
  const view = typeof a.viewId === 'string' && project.media.measurement(m.digest,cacheKey(m,'view:'+a.viewId));
  requireValue(view?.ids?.includes(m.id),'先通过 audience 取得本版匿名看片文件和 viewId');
  if (a.mode === 'compare') {
    requireValue(view.ids.length === 2 && ['A','B','tie'].includes(a.prefer) && a.watched === 'full' &&
      typeof a.evidence === 'string' && a.evidence.trim() && a.evidence.length <= 500,'看完两版后提交 A、B 或 tie 和具体依据');
    const result = { prefer:a.prefer,evidence:a.evidence.trim(),versions:{A:view.ids[0], B:view.ids[1]} };
    const k = cacheKey(m,'compare:'+a.viewId);
    const old = project.media.measurement(m.digest,k);
    if (old && hash(old) !== hash(result)) throw new ProjectError('CONFLICT','此轮已揭晓版本，请重新匿名看片');
    if (!old) {
      project.media.saveMeasurement(m.digest,k,result);
      project.media.saveMeasurement(m.digest,cacheKey(m,'latest-comparison'),result);
    }
    return { ...base,comparison:result };
  }
  requireValue(view.ids.length === 1,'两版对照应使用 compare');
  const guard = await guardSource(project,m);
  const report = await measured(project,m);
  guard();
  const observation = notes(a,report.video?.duration);
  const state = sourceState(project,m,episode,readCutPlan);
  const shots = new Map();
  if (m.inputs?.storyboardRevision && m.inputs?.timeline?.length) {
    const original = content.getRevisionContent(project,m.inputs.storyboardRevision,null,{includeChecks:false});
    original.value.shots.forEach((s,i)=>shots.set(shotIdOf(s,i),s));
  }
  const { issues,cuts } = assessIssues(observation,{timeline:m.inputs?.timeline ?? [],shots,audio:report.audio,...state});
  const plan = { ...observation,issues,cuts,planKey:hash([state.fingerprint,observation,cuts]) };
  project.media.saveMeasurement(m.digest,key,{...plan,fingerprint:state.fingerprint});
  return { ...base,...plan };
}

export function readAudienceSummary(project, m) {
  if (!project || !m) return null;
  const saved = project.media.measurement(m.digest, cacheKey(m, 'plan'));
  const comparison = project.media.measurement(m.digest, cacheKey(m, 'latest-comparison'));
  if (!saved && !comparison) return null;
  const issues = Array.isArray(saved?.issues)
    ? saved.issues.map(i => ({
        kind: i.kind,
        start: i.start,
        end: i.end,
        note: i.evidence ?? i.note ?? i.reason ?? '',
        preview: Boolean(i.preview),
        shots: [...new Set((i.focus ?? []).map(f => f.seq).filter(n => n != null))]
      }))
    : [];
  const unresolvedIssues = issues.filter(i => !i.preview);
  return {
    watched: saved?.watched ?? (comparison ? 'full' : null),
    story: saved?.story ?? null,
    emotion: saved?.emotion ?? null,
    issueCount: issues.length,
    cutCount: Array.isArray(saved?.cuts) ? saved.cuts.length : 0,
    ...(issues.length ? { issues } : {}),
    ...(unresolvedIssues.length ? { unresolvedIssues } : {}),
    ...(comparison ? { comparison: { prefer: comparison.prefer, evidence: comparison.evidence } } : {})
  };
}

export function evaluateAudienceGate(project, m, { plan = null } = {}) {
  const pd = project.policy?.('planDefaults') ?? {};
  const mode = plan?.spec?.audienceGate ?? pd.audienceGate ?? (pd.oneClickAuto ? 'required' : 'advisory');
  const summary = readAudienceSummary(project, m);
  if (mode !== 'required') {
    return { required: false, ready: true, mode, ...(summary ? { summary } : {}) };
  }
  const slot = parseSlot(m.slot);
  if (!slot || slot.scope !== 'episode' || m.kind !== 'video' || m.inputs?.animatic) {
    return { required: false, ready: true, mode, ...(summary ? { summary } : {}) };
  }
  const saved = project.media.measurement(m.digest, cacheKey(m, 'plan'));
  const comparison = project.media.measurement(m.digest, cacheKey(m, 'latest-comparison'));
  if (m.inputs?.viewerPlan && (comparison || saved?.watched === 'full')) {
    return { required: true, ready: true, mode, repaired: true, ...(summary ? { summary } : {}) };
  }
  if (!saved) {
    return {
      required: true,
      ready: false,
      mode,
      reason: 'audience_review_required',
      step: 'view',
      message: '整集成片交付前必须先完成一次匿名观众完整看片（evidence="audience"），防止每镜合格但整片节奏或叙事不过关。'
    };
  }
  if (saved.watched !== 'full') {
    return {
      required: true,
      ready: false,
      mode,
      reason: 'audience_incomplete',
      step: 'view',
      ...(summary ? { summary } : {}),
      message: '观众盲看目前仅为抽查（samples），整集交付前须完整观看并提交 watched="full"。'
    };
  }
  if (Array.isArray(saved.cuts) && saved.cuts.length > 0 && !m.inputs?.viewerPlan && !comparison) {
    const previewTarget = episodeSlot(slot.episode, 'preview');
    const prior = project.media.findByInput(previewTarget, 'viewerPlan', saved.planKey);
    if (!prior) {
      return {
        required: true,
        ready: false,
        mode,
        reason: 'audience_cut_available',
        step: 'viewer_cut',
        planKey: saved.planKey,
        cuts: saved.cuts,
        ...(summary ? { summary } : {}),
        message: `匿名观众盲看发现 ${saved.cuts.length} 处可安全剪除的拖沓片段，请先零视频费试剪（audience.mode="preview"）并做 A/B 匿名对照。`
      };
    }
    return {
      required: true,
      ready: false,
      mode,
      reason: 'audience_compare_required',
      step: 'compare',
      planKey: saved.planKey,
      previewMediaId: prior.id,
      ...(summary ? { summary } : {}),
      message: '盲看试剪版已生成，请调用 inspect_review_media(evidence="audience", compareMediaId=...) 完成 A/B 匿名对照择优后再交付。'
    };
  }
  return {
    required: true,
    ready: true,
    mode,
    ...(summary ? { summary } : {}),
    ...(summary?.unresolvedIssues?.length ? { unresolvedIssues: summary.unresolvedIssues } : {})
  };
}
