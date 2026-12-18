// Service adapter for the Performance / UA Ad Creative Studio workflow (op: "ad").

import { ProjectError } from '../../packages/project/index.js';
import {
  AD_TEMPLATES,
  AD_TEMPLATE_NAMES,
  AD_PLATFORMS,
  AD_PLATFORM_NAMES,
  auditAdCreative,
  buildAdVariants
} from '../../packages/media/ad-engine.js';
import { analyzeBeatGrid, shiftBeatGridToTimeline } from '../../packages/media/beat-edit.js';
import { analyzeAssetHighlights } from './edit-director.js';
import { measureSource } from './video-tools.js';

const need = (ok, msg, code = 'INVALID') => { if (!ok) throw new ProjectError(code, msg); };

export async function runAdOperation({ p, s, spec, fileOf, obsMap, validate, seconds }) {
  const action = spec.action || 'plan';
  need(['audit', 'plan', 'apply', 'render'].includes(action), 'ad.action 须为 audit、plan、apply 或 render');
  if (spec.template !== undefined) {
    need(AD_TEMPLATE_NAMES.includes(spec.template), '未知买量广告模板，可选 ' + AD_TEMPLATE_NAMES.join(' / '));
  }
  if (spec.platform !== undefined) {
    need(AD_PLATFORM_NAMES.includes(spec.platform), '未知投放渠道，可选 ' + AD_PLATFORM_NAMES.join(' / '));
  }

  const visuals = s.assets.filter(a => a.kind === 'video' || a.kind === 'image');
  need(visuals.length > 0, '请先导入至少一个视频或图片素材');

  const highlights = new Map();
  for (const a of visuals) {
    highlights.set(a.id, await analyzeAssetHighlights(p, a, fileOf(a.id)));
  }

  if (action === 'audit') {
    const audit = auditAdCreative({
      plan: s.plan,
      assets: s.assets,
      highlights,
      platformKey: spec.platform || 'douyin',
      templateKey: spec.template || 'game_ua'
    });
    return {
      action: 'audit',
      audit,
      templates: Object.fromEntries(Object.entries(AD_TEMPLATES).map(([k, v]) => [k, { label: v.label, description: v.description, ratio: v.ratio }])),
      platforms: Object.fromEntries(Object.entries(AD_PLATFORMS).map(([k, v]) => [k, { label: v.label, ratio: v.ratio, goldenDurations: v.goldenDurations }]))
    };
  }

  let timelineGrid = null;
  const musicId = spec.musicId ?? s.plan.music ?? s.assets.find(a => a.kind === 'audio')?.id;
  if (musicId) {
    const track = s.assets.find(a => a.id === musicId && a.kind === 'audio');
    if (track) {
      const audioPath = fileOf(track.id);
      const { report: rawGrid } = await measureSource(p, track, audioPath, 'beat-grid-v1', () =>
        analyzeBeatGrid(audioPath, { duration: track.duration })
      );
      timelineGrid = shiftBeatGridToTimeline(rawGrid, {
        musicStart: s.plan.musicStart ?? 0,
        timelineDuration: Math.max(Number(spec.targetDuration) || 30, track.duration)
      });
    }
  }

  const flatObs = [];
  for (const [assetId, list] of obsMap.entries()) {
    for (const item of list ?? []) flatObs.push({ ...item, assetId });
  }

  const built = buildAdVariants({
    basePlan: s.plan,
    assets: s.assets,
    highlights,
    observations: flatObs,
    timelineGrid,
    spec
  });

  for (const v of built.variants) {
    v.plan = validate(v.plan);
    v.duration = seconds(v.plan);
  }

  return {
    action,
    ...built
  };
}
