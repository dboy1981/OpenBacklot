// Service adapter for the Music MV specialized workflow (op: "mv").

import { ProjectError } from '../../packages/project/index.js';
import { MV_PRESETS, MV_PRESET_NAMES, MV_DENSITIES, analyzeMvSong, buildMvVariants } from '../../packages/media/mv-engine.js';
import { analyzeAssetHighlights } from './edit-director.js';
import { measureSource } from './video-tools.js';

const need = (ok, msg, code = 'INVALID') => { if (!ok) throw new ProjectError(code, msg); };

export async function runMvOperation({ p, s, spec, fileOf, validate, seconds }) {
  const action = spec.action || 'plan';
  need(['analyze', 'plan', 'apply', 'render'].includes(action), 'mv.action 须为 analyze、plan、apply 或 render');
  if (spec.preset !== undefined) {
    need(MV_PRESET_NAMES.includes(spec.preset), '未知 MV 风格，可选 ' + MV_PRESET_NAMES.join(' / '));
  }
  if (spec.cutDensity !== undefined) {
    need(MV_DENSITIES.includes(spec.cutDensity), 'mv.cutDensity 须为 chill、normal 或 hyper');
  }

  const musicId = spec.musicId ?? s.plan.music ?? s.assets.find(a => a.kind === 'audio')?.id;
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
      presets: Object.fromEntries(Object.entries(MV_PRESETS).map(([k, v]) => [k, { label: v.label, description: v.description, ratio: v.ratio }])),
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
  }

  return {
    action,
    music: { id: musicAsset.id, name: musicAsset.name, duration: musicAsset.duration },
    ...built
  };
}
