// M4 3D 导演预演舞台与局部遮罩/运镜轨迹服务端能力（零顶层 MCP Schema 字节占用，双向同源打通 blocking 与 Blender previz.py）
import { createMaskTracker, getMaskTrack, maskTracks, snapshotRepairMask } from './mask-track-store.js';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ProjectError, contentTarget } from '../../packages/project/index.js';
import { previzKit } from '../../packages/production/previz/kit.js';
import {
  createDefaultStageForShot,
  groundStageScene,
  reviewStageGeometry,
  compileStageToBlockingAndPrompt,
  stageToBlenderSpec,
  blenderSpecToStage
} from '../../packages/production/stage-math.js';
import { locate, run as runMediaTool } from '../../packages/media/tools.js';
import { compileVoiceDirection, evaluatePostLipSyncNeed, VOICE_AUDITION_PRESETS } from '../../packages/production/voice.js';
import { inferAutoFoleyPsychoCues } from '../../packages/media/compose.js';

const execFileAsync = promisify(execFile);
const decoder = new TextDecoder('utf-8');
const need = (ok, msg) => { if (!ok) throw new ProjectError('INVALID', msg); };

export function createStageService({ handle, content, attachMedia, saveBlocking = null, setShotPrompts = null }) {
  function stageFilePath(project, episode, seq) {
    return path.join(project.root, '.openbacklot/stages', `E${String(episode).padStart(3, '0')}_S${String(seq).padStart(3, '0')}.json`);
  }

  function resolveShotAndCharacters(project, episode, seqOrId) {
    const ep = Number(episode);
    need(Number.isSafeInteger(ep) && ep >= 1, 'episode 须为正整数');
    const boardRev = project.view(contentTarget('storyboard', ep)).accepted
      || project.view(contentTarget('storyboard', ep)).revisions.at(-1)?.id;
    need(boardRev, `第 ${ep} 集还没有分镜表`);
    const board = JSON.parse(decoder.decode(project.read(boardRev).bytes));
    const shots = (board.shots || []).map((s, i) => ({ ...s, seq: s.seq ?? i + 1, id: s.id || `s${String(i + 1).padStart(3, '0')}` }));
    const shot = shots.find(s => String(s.seq) === String(seqOrId) || s.id === String(seqOrId));
    need(shot, `找不到第 ${ep} 集镜头 ${seqOrId}`);

    let characters = [];
    let aspectRatio = '9:16';
    try {
      const assetsVal = content.accepted(project, 'assets')?.value;
      const list = Array.isArray(assetsVal) ? assetsVal : (assetsVal?.assets || assetsVal?.characters || []);
      characters = list.filter(a => !a.type || a.type === 'character');
    } catch {}
    try {
      const dirVal = content.accepted(project, 'director')?.value;
      if (dirVal?.format?.aspect_ratio) aspectRatio = dirVal.format.aspect_ratio;
    } catch {}
    return { ep, shot, shots, characters, aspectRatio };
  }

  function syncStageBackToProject(project, ep, shot, stage, { syncBlocking = false, syncShotPrompt = false } = {}, caller) {
    const compiled = compileStageToBlockingAndPrompt(stage, shot);
    let blockingSynced = false;
    let promptSynced = false;
    const syncErrors = {};
    if (syncBlocking && typeof saveBlocking === 'function') {
      try {
        const curBlock = content.accepted(project, 'blocking', ep);
        const existing = curBlock?.value?.scenes ?? [];
        const nextScenes = [...existing];
        const idx = nextScenes.findIndex(s => s.scene === compiled.blockingScene.scene);
        if (idx >= 0) nextScenes[idx] = compiled.blockingScene;
        else nextScenes.push(compiled.blockingScene);
        const rev = saveBlocking({
          projectId: project.manifest.projectId,
          episode: ep,
          expectedBase: curBlock?.id ?? null,
          value: { scenes: nextScenes },
          operationId: 'stage-blk-' + randomUUID()
        }, caller);
        if (rev?.state === 'candidate' && caller?.canApprove) {
          project.approve(rev.id, { actor: caller.actor || 'user:web', note: '3D 走位舞台同步全场统筹' });
        }
        blockingSynced = true;
      } catch (err) { syncErrors.blocking = err.message; }
    }
    if (syncShotPrompt && typeof setShotPrompts === 'function') {
      try {
        const curPrompt = String(shot.video_prompt || shot.action || '').replace(/^【3D 舞台空间锁定】[^。]*(?:。[^。]*){0,3}严格遵循 3D 预演透视遮挡与轴线方向连续。\s*/u, '');
        const rev = setShotPrompts({
          projectId: project.manifest.projectId,
          episode: ep,
          prompts: [{
            seq: shot.seq,
            video_prompt: `${compiled.spatialPromptPrefix} ${curPrompt}`.trim().slice(0, 500)
          }],
          operationId: 'stage-prm-' + randomUUID()
        }, caller);
        if (rev?.state === 'candidate' && caller?.canApprove) {
          project.approve(rev.id, { actor: caller.actor || 'user:web', note: '3D 走位舞台同步镜头空间提示词' });
        }
        promptSynced = true;
      } catch (err) { syncErrors.prompt = err.message; }
    }
    return { ...compiled, blockingSynced, promptSynced, syncErrors };
  }

  return {
    getShotStage({ projectId, episode, seq }) {
      const project = handle(projectId);
      const { ep, shot, shots, characters, aspectRatio } = resolveShotAndCharacters(project, episode, seq);
      const file = stageFilePath(project, ep, shot.seq);
      let stage;
      let isDefault = false;
      if (fs.existsSync(file)) {
        stage = groundStageScene(JSON.parse(fs.readFileSync(file, 'utf8')));
      } else {
        let legacySpec = null;
        try {
          const epTag = `E${String(ep).padStart(3, '0')}`;
          const prevVid = project.media.getPreviz(`shot/${epTag}/${shot.id}/previz_video`);
          const prevStill = project.media.getPreviz(`shot/${epTag}/${shot.id}/previz_still`);
          const prevMediaId = prevVid?.mediaId || prevStill?.mediaId || null;
          const prevMedia = prevMediaId ? project.media.getMedia(prevMediaId) : null;
          if (prevMedia?.inputs?.spec && typeof prevMedia.inputs.spec === 'object') {
            legacySpec = prevMedia.inputs.spec;
          }
        } catch {}
        stage = legacySpec
          ? blenderSpecToStage(legacySpec, { aspectRatio })
          : createDefaultStageForShot({ shot, episode: ep, characters, aspectRatio });
        isDefault = true;
      }
      const kit = previzKit(false);
      const dur = Math.max(1, Number(shot.duration) || 5);
      let voiceCast = {};
      try { voiceCast = project.policy?.('planDefaults')?.voiceCast ?? {}; } catch {}
      const rawLine = shot.line || (Array.isArray(shot.lines) && shot.lines[0] ? (typeof shot.lines[0] === 'string' ? shot.lines[0] : (shot.lines[0].text || shot.lines[0].line || '')) : '');
      const rawSpeaker = shot.speaker || (Array.isArray(shot.lines) && shot.lines[0] && typeof shot.lines[0] === 'object' ? (shot.lines[0].speaker || shot.lines[0].character || '') : '') || shot.characters?.[0] || '';
      return {
        projectId,
        episode: ep,
        seq: shot.seq,
        shotId: shot.id,
        isDefault,
        hasBlender: Boolean(kit.blender),
        shotMeta: {
          seq: shot.seq,
          id: shot.id,
          scene: shot.scene || '',
          duration: dur,
          framing: shot.framing || shot.shot_size || '',
          camera: shot.camera || shot.movement || '',
          action: shot.action || shot.description || '',
          speaker: rawSpeaker,
          line: rawLine,
          sfx: shot.sfx || shot.sound_design || '',
          characters: Array.isArray(shot.characters) ? shot.characters : []
        },
        voiceCast,
        voicePresets: VOICE_AUDITION_PRESETS,
        voiceDirection: compileVoiceDirection({ ...shot, line: rawLine }),
        postLipSync: evaluatePostLipSyncNeed({ ...shot, line: rawLine }),
        autoFoleyCues: inferAutoFoleyPsychoCues([{ ...shot, seq: shot.seq }], [0, dur], [0, 0]),
        episodeShots: shots.map(s => ({
          seq: s.seq,
          id: s.id,
          scene: s.scene || '',
          duration: Number(s.duration) || 5,
          framing: s.framing || s.shot_size || '',
          action: String(s.action || s.description || '').slice(0, 64)
        })),
        projectCharacters: characters.map(c => c.name || c).filter(Boolean),
        stage,
        geometryReview: reviewStageGeometry(stage),
        compiled: compileStageToBlockingAndPrompt(stage, shot)
      };
    },

    saveShotStage({ projectId, episode, seq, stage, syncBlocking = false, syncShotPrompt = false }, caller) {
      const project = handle(projectId);
      const { ep, shot } = resolveShotAndCharacters(project, episode, seq);
      need(stage && typeof stage === 'object', '缺少 3D 舞台数据 stage');
      const grounded = groundStageScene({ ...stage, duration: Number(stage.duration || shot.duration) || 5 });
      const file = stageFilePath(project, ep, shot.seq);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(grounded, null, 2));
      const synced = syncStageBackToProject(project, ep, shot, grounded, { syncBlocking, syncShotPrompt }, caller);
      return {
        projectId,
        episode: ep,
        seq: shot.seq,
        shotId: shot.id,
        saved: true,
        stage: grounded,
        geometryReview: reviewStageGeometry(grounded),
        blenderSpec: stageToBlenderSpec(grounded),
        compiled: synced
      };
    },

    async captureShotStage({ projectId, episode, seq, stage, use = 'previz_still', renderMode = 'clay', pngBase64 = null, framesBase64 = null, sampleFps = 12 }, caller) {
      const project = handle(projectId);
      const { ep, shot } = resolveShotAndCharacters(project, episode, seq);
      need(['previz_still', 'previz_video'].includes(use), 'use 须为 previz_still 或 previz_video');
      const savedInfo = stage ? this.saveShotStage({ projectId, episode: ep, seq: shot.seq, stage }, caller) : this.getShotStage({ projectId, episode: ep, seq: shot.seq });
      const curStage = savedInfo.stage;
      const legend = `${savedInfo.compiled.spatialPromptPrefix}（输出通道：${renderMode}）`.slice(0, 580);
      const currentPreviz = project.media.getPreviz(`shot/E${String(ep).padStart(3, '0')}/${shot.id}/${use}`);

      if (use === 'previz_still') {
        need(typeof pngBase64 === 'string' && pngBase64.length > 32, '缺少网页 3D 舞台捕捉的 PNG 图像');
        if (!project.shotOptions().previzStill) {
          project.setShotOption('previzStill', true, caller?.actor || 'user:web');
        }
        const attached = await attachMedia({
          projectId,
          episode: ep,
          shot: shot.id,
          use: 'previz_still',
          expectedPreviz: currentPreviz?.media ?? null,
          base64: pngBase64,
          filename: `stage_${renderMode}_E${ep}_S${shot.seq}.png`,
          legend,
          operationId: 'stage-still-' + randomUUID()
        }, caller);
        return { ...savedInfo, renderMode, attached };
      }

      // previz_video：把浏览器离屏渲染帧序列合成为严格对齐本镜时长与 24fps 的 CFR H.264 MP4，无需 Blender 即可通过 validatePreviz！
      need(Array.isArray(framesBase64) && framesBase64.length >= 4, '缺少网页 3D 舞台帧序列 framesBase64');
      need(locate().ffmpeg, '合成动态预演 MP4 需要本机 FFmpeg');
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-stage-cap-'));
      try {
        framesBase64.forEach((b64, idx) => {
          fs.writeFileSync(path.join(tmpDir, `f_${String(idx + 1).padStart(4, '0')}.png`), Buffer.from(b64, 'base64'));
        });
        const targetDur = Math.max(2, Number(shot.duration || curStage.duration) || 5);
        const inFps = Math.max(2, framesBase64.length / targetDur);
        const outMp4 = path.join(tmpDir, 'stage_previz.mp4');
        await runMediaTool('ffmpeg', [
          '-v', 'error', '-y',
          '-framerate', inFps.toFixed(4),
          '-i', path.join(tmpDir, 'f_%04d.png'),
          '-vf', "fps=24,scale='max(640,trunc(iw/2)*2)':'max(680,trunc(ih/2)*2)'",
          '-t', targetDur.toFixed(3),
          '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p',
          '-movflags', '+faststart',
          outMp4
        ], { step: 'stage_capture_video', timeoutMs: 60_000 });
        const mp4Bytes = fs.readFileSync(outMp4);
        const attached = await attachMedia({
          projectId,
          episode: ep,
          shot: shot.id,
          use: 'previz_video',
          expectedPreviz: currentPreviz?.media ?? null,
          buffer: mp4Bytes,
          filename: `stage_${renderMode}_E${ep}_S${shot.seq}.mp4`,
          legend,
          operationId: 'stage-vid-' + randomUUID()
        }, caller);
        return { ...savedInfo, renderMode, attached };
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },

    async renderShotStageBlender({ projectId, episode, seq, stage }, caller) {
      const project = handle(projectId);
      const { ep, shot } = resolveShotAndCharacters(project, episode, seq);
      const kit = previzKit(false);
      if (!kit.blender) throw new ProjectError('TOOL_MISSING', '本机未检测到 Blender 4.2+，可直接使用网页 3D 舞台一键直出白模图片或动态预演片');
      const savedInfo = stage ? this.saveShotStage({ projectId, episode: ep, seq: shot.seq, stage }, caller) : this.getShotStage({ projectId, episode: ep, seq: shot.seq });
      const spec = stageToBlenderSpec({ ...savedInfo.stage, duration: Math.max(2, Number(shot.duration || savedInfo.stage.duration) || 5) });
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-stage-blender-'));
      try {
        const specPath = path.join(tmpDir, 'spec.json');
        fs.writeFileSync(specPath, JSON.stringify(spec, null, 2));
        await execFileAsync(kit.blender, ['-b', '--python-exit-code', '1', '-P', kit.builder, '--', specPath, tmpDir], { timeout: 180_000 });
        const mp4Path = path.join(tmpDir, 'previz.mp4');
        need(fs.existsSync(mp4Path), 'Blender 未产出 previz.mp4');
        const currentPreviz = project.media.getPreviz(`shot/E${String(ep).padStart(3, '0')}/${shot.id}/previz_video`);
        const attached = await attachMedia({
          projectId,
          episode: ep,
          shot: shot.id,
          use: 'previz_video',
          expectedPreviz: currentPreviz?.media ?? null,
          buffer: fs.readFileSync(mp4Path),
          filename: `blender_previz_E${ep}_S${shot.seq}.mp4`,
          legend: `${savedInfo.compiled.spatialPromptPrefix}（Blender 物理景深精渲）`.slice(0, 580),
          operationId: 'stage-blender-' + randomUUID()
        }, caller);
        return { ...savedInfo, attached };
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },

    trackMediaMask: createMaskTracker(handle),

    getMaskFrames({ projectId, mediaId, at = null }) {
      const project = handle(projectId);
      const m = project.media.getMedia(mediaId);
      const dir = path.join(project.root, '.openbacklot/masks');
      if (!fs.existsSync(dir)) return { frames: [] };
      const prefix = m.id + '_t';
      if (at == null) {
        const frames = fs.readdirSync(dir).filter(f => f.startsWith(prefix) && f.endsWith('_meta.json'))
          .map(f => Number(f.slice(prefix.length, -10)) / 1e6).filter(Number.isFinite);
        return { frames: frames.sort((a, b) => a - b), tracks: maskTracks(dir, m.id) };
      }
      const t = Number(at);
      need(Number.isFinite(t) && t >= 0 && t < 1e7, '源帧时间无效');
      const file = path.join(dir, prefix + Math.round(t * 1e6) + '_meta.json');
      if (!fs.existsSync(file)) return { frame: null };
      const { prompt, strokes, at: seconds } = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { frame: { prompt, strokes, at: seconds } };
    },

    saveMediaMaskOrVectors({ projectId, mediaId, at = 0, trackId = null, snapshot = false, strokes = [], mode = 'inpaint_mask', maskBase64 = null, overlayBase64 = null, motionVectors = null, prompt = '' }, caller) {
      const project = handle(projectId);
      const m = project.media.getMedia(mediaId);
      need(m, '找不到目标媒体 ' + mediaId);
      need(['inpaint_mask', 'motion_vector'].includes(mode), '请选择遮罩或动势标注');
      need(Number.isFinite(at) && at >= 0 && at < 1e7, '源帧时间无效');
      need(Array.isArray(strokes) && strokes.length <= 5000, '笔迹数量超出限制');
      const stamp = Math.round((m.kind === 'image' ? 0 : at) * 1e6);
      const track = trackId == null ? null : getMaskTrack(project.root, m.id, trackId, stamp / 1e6);
      need(!track || (maskBase64 && mode === 'inpaint_mask'), '区间返修需要保留本帧遮罩');
      const prefix = m.id + '_t' + stamp;
      const dir = path.join(project.root, '.openbacklot/masks');
      fs.mkdirSync(dir, { recursive: true });
      let maskFile = null;
      if (maskBase64) {
        maskFile = path.join(dir, `${prefix}_mask.png`);
        fs.writeFileSync(maskFile, Buffer.from(maskBase64, 'base64'));
      }
      let overlayFile = null;
      if (overlayBase64) {
        overlayFile = path.join(dir, `${prefix}_${mode}.png`);
        fs.writeFileSync(overlayFile, Buffer.from(overlayBase64, 'base64'));
      }
      const meta = {
        mediaId,
        slot: m.slot,
        at: stamp / 1e6,
        mode,
        maskPath: maskFile ? path.relative(project.root, maskFile) : null,
        overlayPath: overlayFile ? path.relative(project.root, overlayFile) : null,
        motionVectors: motionVectors ?? null,
        prompt: String(prompt || '').slice(0, 600),
        actor: caller?.actor ?? 'user:web',
        updated: new Date().toISOString()
      };
      // The frame-specific record keeps editable strokes. The small compatibility record
      // points older repair clients to the last explicitly saved frame.
      fs.writeFileSync(path.join(dir, prefix + '_meta.json'), JSON.stringify({ ...meta, strokes }));
      if (track) meta.track = track;
      fs.writeFileSync(path.join(dir, m.id + '_meta.json'), JSON.stringify(meta, null, 2));
      const repairMaskId = snapshot === true ? snapshotRepairMask(project.root, meta) : null;
      return { ok: true, projectId, ...meta, ...(repairMaskId && { repairMaskId }) };
    }
  };
}
