// Service adapter for the Music MV specialized workflow (op: "mv").

import { ProjectError } from '../../packages/project/index.js';
import { MV_PRESETS, MV_PRESET_NAMES, MV_DENSITIES, analyzeMvSong, buildMvVariants, mvOutputRatio } from '../../packages/media/mv-engine.js';
import { analyzeAssetHighlights } from './edit-director.js';
import { measureSource } from './video-tools.js';

const need = (ok, msg, code = 'INVALID') => { if (!ok) throw new ProjectError(code, msg); };

// Use the edited duration (including transitions and speed ramps), as the renderer does.
export function resolveMvNarration(variant, mode = 'auto') {
  const { plan, duration } = variant;
  const voice = plan.narration;
  if (!voice?.enabled || voice.volume <= 0) return;
  const end = voice.cues.at(-1).end;
  if (mode !== 'off' && end <= duration + 0.002) return;
  if (mode === 'keep') {
    variant.narrationConflict = true;
    return;
  }
  variant.narrationOmitted = true;
  variant.plan = { ...plan, narration: { ...voice, enabled: false } };
  if (voice.subtitleId && plan.subtitle === voice.subtitleId) {
    variant.plan.subtitle = null;
    delete variant.plan.subtitleMode;
    delete variant.plan.burnCaptions;
    delete variant.plan.captionStyle;
  }
}

export async function runMvOperation({ p, s, spec, fileOf, validate, seconds }) {
  const action = spec.action || 'plan';
  need(['analyze', 'plan', 'apply', 'render'].includes(action), 'mv.action 须为 analyze、plan、apply 或 render');
  if (spec.preset !== undefined) {
    need(MV_PRESET_NAMES.includes(spec.preset), '未知 MV 风格，可选 ' + MV_PRESET_NAMES.join(' / '));
  }
  if (spec.cutDensity !== undefined) {
    need(MV_DENSITIES.includes(spec.cutDensity), 'mv.cutDensity 须为 chill、normal 或 hyper');
  }

  const narrationMode = spec.narrationMode ?? 'auto';
  need(spec.ratio === undefined || ['auto', '16:9', '9:16', '1:1'].includes(spec.ratio), 'mv.ratio 须为 auto、16:9、9:16 或 1:1');
  need(['auto', 'keep', 'off'].includes(narrationMode), 'mv.narrationMode 须为 auto、keep 或 off');
  const voiceId = s.plan.narration?.assetId;
  const musicId = spec.musicId ?? (s.plan.music !== voiceId ? s.plan.music : null)
    ?? s.assets.find(a => a.kind === 'audio' && a.id !== voiceId)?.id;
  const musicAsset = s.assets.find(a => a.id === musicId && a.kind === 'audio');
  need(musicAsset, '请先导入音乐文件（MP3/WAV/M4A）作为 MV 音轨');

  const musicPath = fileOf(musicAsset.id);
  const { report: song } = await measureSource(p, musicAsset, musicPath, 'mv-song-v1', () =>
    analyzeMvSong(musicPath, { duration: musicAsset.duration, tempoHint: spec.tempoHint })
  );

  const visuals = s.assets.filter(a => a.kind === 'video' || a.kind === 'image');
  const highlights = new Map();
  for (const a of visuals) {
    highlights.set(a.id, await analyzeAssetHighlights(p, a, fileOf(a.id)));
  }

  if (action === 'analyze') {
    return {
      action: 'analyze',
      music: { id: musicAsset.id, name: musicAsset.name, duration: musicAsset.duration },
      song: {
        ok: song.ok,
        bpm: song.bpm,
        confidence: song.confidence,
        beatSec: song.beatSec,
        barSec: song.barSec,
        beatCount: song.beats.length,
        sections: song.sections,
        drops: song.drops,
        moments: song.moments
      },
      presets: Object.fromEntries(Object.entries(MV_PRESETS).map(([k, v]) => [k, { label: v.label, description: v.description, ratio: mvOutputRatio(s.plan, s.assets, spec.ratio) }])),
      visuals: [...highlights.values()].map(({ assetId, name, duration, peaks }) => ({ assetId, name, duration, peakCount: peaks.length, topEnergy: peaks[0]?.energy ?? 0 }))
    };
  }

  need(visuals.length > 0, '请先导入至少一个视频或图片素材再生成 MV');

  const built = buildMvVariants({
    basePlan: s.plan,
    assets: s.assets,
    musicAsset,
    song,
    highlights,
    spec
  });

  for (const v of built.variants) {
    v.plan = validate(v.plan);
    v.duration = seconds(v.plan);
    resolveMvNarration(v, narrationMode);
  }
  if (action === 'apply' || action === 'render') {
    const index = Number.isInteger(spec.variantIndex) ? spec.variantIndex : 0;
    const targets = action === 'apply' ? [built.variants[index]] : built.variants;
    const blocked = targets.find(v => v?.narrationConflict);
    if (blocked) {
      throw new ProjectError('INVALID', `${blocked.name} 实际时长 ${blocked.duration} 秒，旁白结束于 ${blocked.plan.narration.cues.at(-1).end} 秒。请增加片长或选择「过长时不混入」。`);
    }
  }

  return {
    action,
    music: { id: musicAsset.id, name: musicAsset.name, duration: musicAsset.duration },
    ...built
  };
}
