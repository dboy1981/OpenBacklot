// Service adapter for Open Asset Library 2.0 (op: "library").
// Bridges global/project/builtin ob-asset/v1 packs with the pure-edit timeline,
// Web Motion transparent renderer, multi-layer compositor, and FFmpeg lut3d pipeline.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProjectError } from '../../packages/project/index.js';
import {
  PACK_KINDS,
  PACK_KIND_NAMES,
  withMotionParams,
  listAssetPacks,
  getAssetPack,
  createAssetPack,
  importLocalAssetPack,
  importUrlAssetPack,
  removeAssetPack
} from '../../packages/project/asset-library.js';
import { renderWebMotion } from '../../packages/media/web-motion.js';
import { ratioToAspect, runEditMotion } from './edit-motion.js';

const need = (ok, msg, code = 'INVALID') => { if (!ok) throw new ProjectError(code, msg); };
const round3 = v => Math.round(v * 1000) / 1000;

export async function runLibraryOperation({
  p,
  s,
  spec,
  home,
  folder,
  ingestFile,
  commit,
  seconds,
  signal
}) {
  const action = spec.action || 'list';
  need(
    ['list', 'get', 'create', 'import', 'import_url', 'apply', 'save_from_clip', 'remove'].includes(action),
    'library.action 须为 list、get、create、import、import_url、apply、save_from_clip 或 remove'
  );

  try {
    if (action === 'list') {
      const packs = listAssetPacks({
        home,
        projectRoot: p.root,
        kind: spec.kind || null,
        tag: spec.tag || null,
        query: spec.query || null
      });
      return { action: 'list', kinds: PACK_KINDS, total: packs.length, packs };
    }

    if (action === 'get') {
      need(typeof spec.id === 'string' && spec.id, '请提供资源包 id');
      const pack = getAssetPack({ home, projectRoot: p.root, id: spec.id, kind: spec.kind || null });
      need(pack, '未找到指定资源包：' + spec.id, 'NOT_FOUND');
      const { entryPath: _ep, packDir: _pd, ...meta } = pack;
      return { action: 'get', pack: meta };
    }

    if (action === 'create') {
      const created = createAssetPack({
        home,
        projectRoot: p.root,
        scope: spec.scope || 'global',
        spec
      });
      const { entryPath: _ep, ...meta } = created;
      return { action: 'create', pack: meta };
    }

    if (action === 'import') {
      const imported = importLocalAssetPack({
        home,
        projectRoot: p.root,
        scope: spec.scope || 'global',
        filePath: spec.filePath,
        kind: spec.kind || null,
        id: spec.id || null,
        name: spec.name || null,
        description: spec.description || '',
        tags: spec.tags || [],
        defaults: spec.defaults || {},
        license: spec.license || 'user',
        origin: 'user'
      });
      const { entryPath: _ep, ...meta } = imported;
      return { action: 'import', pack: meta };
    }

    if (action === 'import_url') {
      const imported = await importUrlAssetPack({
        home,
        projectRoot: p.root,
        scope: spec.scope || 'global',
        url: spec.url,
        kind: spec.kind || null,
        id: spec.id || null,
        name: spec.name || null,
        description: spec.description || '',
        tags: spec.tags || [],
        defaults: spec.defaults || {},
        license: spec.license || 'imported'
      });
      const { entryPath: _ep, ...meta } = imported;
      return { action: 'import_url', pack: meta };
    }

    if (action === 'remove') {
      need(typeof spec.id === 'string' && spec.id, '请提供要删除的资源包 id');
      need(PACK_KIND_NAMES.includes(spec.kind), '请提供资源包分类 kind');
      const res = removeAssetPack({
        home,
        projectRoot: p.root,
        scope: spec.scope || 'global',
        id: spec.id,
        kind: spec.kind
      });
      return { action: 'remove', ...res };
    }

    if (action === 'save_from_clip') {
      const clipIndex = Number(spec.clip ?? 1);
      need(Number.isInteger(clipIndex) && clipIndex >= 1 && clipIndex <= s.plan.clips.length, '请提供有效的 clip 序号（从 1 开始）');
      const c = s.plan.clips[clipIndex - 1];
      const fxPreset = {
        ...(s.plan.grade && s.plan.grade !== 'none' ? { grade: s.plan.grade } : {}),
        ...(s.plan.lut?.id ? { lutId: s.plan.lut.id, lutIntensity: s.plan.lut.intensity ?? 1 } : {}),
        ...(c.transitionIn ? { transitionIn: c.transitionIn } : {}),
        ...(c.speedCurve ? { speedCurve: c.speedCurve } : {}),
        ...(c.cameraMotion ? { cameraMotion: c.cameraMotion } : {}),
        ...(c.keyframes ? { keyframes: c.keyframes } : {}),
        ...(c.vfx?.length ? { vfx: c.vfx } : {})
      };
      need(Object.keys(fxPreset).length > 0, '当前片段没有可保存的调色、LUT、转场、变速、运镜或特效');
      const created = createAssetPack({
        home,
        projectRoot: p.root,
        scope: spec.scope || 'global',
        spec: {
          kind: 'fx_preset',
          id: spec.id,
          name: spec.name || `自定义风格预设 V${s.revision}`,
          description: spec.description || `从第 ${clipIndex} 段保存的特效风格组合包`,
          tags: spec.tags || ['custom'],
          origin: 'user',
          license: 'self',
          fxPreset
        }
      });
      const { entryPath: _ep, ...meta } = created;
      return { action: 'save_from_clip', pack: meta };
    }

    // action === 'apply': apply any library pack directly onto the current timeline!
    need(typeof spec.id === 'string' && spec.id, '请提供要应用的资源包 id');
    const pack = getAssetPack({ home, projectRoot: p.root, id: spec.id, kind: spec.kind || null });
    need(pack, '未找到指定资源包：' + spec.id, 'NOT_FOUND');

    const plan = structuredClone(s.plan);
    const totalDur = Math.max(1, seconds(plan));

    if (pack.kind === 'lut') {
      const intensity = spec.intensity != null ? Number(spec.intensity) : (pack.defaults?.intensity ?? 1);
      plan.lut = { id: pack.id, intensity: round3(Math.max(0, Math.min(1, intensity))) };
      commit(plan);
      return { action: 'apply', applied: { kind: 'lut', id: pack.id, intensity: plan.lut.intensity } };
    }

    if (pack.kind === 'fx_preset') {
      const fx = pack.fxPreset || {};
      if (fx.grade) plan.grade = fx.grade;
      if (fx.lutId) plan.lut = { id: fx.lutId, intensity: fx.lutIntensity ?? 1 };
      const clipIndexes = spec.allClips
        ? plan.clips.map((_, i) => i)
        : [Math.max(0, Math.min(plan.clips.length - 1, (Number(spec.clip ?? 1) || 1) - 1))];
      need(plan.clips.length > 0, '请先添加视频或图片片段再应用特效预设');
      for (const idx of clipIndexes) {
        const c = plan.clips[idx];
        if (fx.transitionIn && idx > 0) c.transitionIn = { ...fx.transitionIn };
        if (fx.speedCurve) c.speedCurve = structuredClone(fx.speedCurve);
        if (fx.cameraMotion) c.cameraMotion = fx.cameraMotion;
        if (fx.keyframes) c.keyframes = structuredClone(fx.keyframes);
        if (fx.vfx?.length) c.vfx = structuredClone(fx.vfx);
      }
      commit(plan);
      return { action: 'apply', applied: { kind: 'fx_preset', id: pack.id, clips: clipIndexes.map(i => i + 1) } };
    }

    if (pack.format === 'lottie' || (pack.scope === 'builtin' && pack.format === 'web_motion')) {
      const builtin = pack.format === 'web_motion';
      const duration = builtin ? round3(Math.max(0.5, Math.min(15, Number(spec.duration ?? pack.defaults.duration)))) : spec.duration;
      const layerStart = builtin ? round3(Math.max(0, Number(spec.start ?? 0))) : spec.start;
      const motion = await runEditMotion({
        p, s, folder, commit, seconds, signal, homeDir: home,
        spec: { action: 'add', placement: 'overlay', template: 'pack:' + pack.id,
          start: layerStart, duration, end: builtin ? undefined : spec.end, engine: spec.engine,
          ...(builtin ? { libraryPackId: pack.id, params: spec.params } : { lottie: spec.lottie ?? {} }),
          mode: spec.mode, checkSheet: false }
      });
      const { id: overlayId, start, end } = motion.overlay;
      return { action: 'apply', applied: { kind: pack.kind, id: pack.id, overlayId, start, end }, diagnostics: motion.diagnostics };
    }

    if (pack.format === 'web_motion') {
      const rawHtml = pack.entryPath && fs.existsSync(pack.entryPath) ? fs.readFileSync(pack.entryPath, 'utf8') : pack.html;
      need(rawHtml, '动效资源包缺少 HTML 入口');
      const mergedParams = { ...(pack.params || {}), ...(spec.params || {}) };
      const html = withMotionParams(rawHtml, mergedParams);
      const start = round3(Math.max(0, Number(spec.start ?? 0)));
      const dur = round3(Math.max(0.5, Math.min(15, Number(spec.duration ?? pack.defaults?.duration ?? 2.5))));
      const end = round3(Math.min(Math.max(totalDur, start + dur), start + dur));
      const ovId = randomUUID();
      const overlayDir = folder('动效层');
      const outPath = path.join(overlayDir, `${ovId}.mov`);
      const refVisual = s.assets.find(a => a.kind === 'video' || a.kind === 'image');
      const defaultAspect = plan.ratio === '9:16' ? 'portrait' : plan.ratio === '1:1' ? 'square' : plan.ratio === '16:9' ? 'landscape'
        : (refVisual && refVisual.height > refVisual.width ? 'portrait' : 'landscape');
      await renderWebMotion({
        spec: {
          template: 'custom_html',
          html,
          duration: dur,
          aspectRatio: ratioToAspect(plan.ratio === 'auto' ? (defaultAspect === 'portrait' ? '9:16' : defaultAspect === 'square' ? '1:1' : '16:9') : plan.ratio),
          mode: spec.mode === 'preview' ? 'preview' : 'final',
          engine: spec.engine || 'auto',
          // The renderer reads transparency from the spec. Without it the layer gets an opaque backdrop and hides the film.
          transparent: true
        },
        output: outPath,
        step: 'library_web_motion',
        signal
      });
      const rel = path.relative(p.root, outPath).replace(/\\/g, '/');
      const entry = {
        id: ovId,
        start,
        end,
        file: rel,
        spec: { libraryPackId: pack.id, kind: pack.kind, params: mergedParams }
      };
      plan.motionOverlays = [...(plan.motionOverlays || []), entry];
      commit(plan);
      return { action: 'apply', applied: { kind: pack.kind, id: pack.id, overlayId: ovId, start, end } };
    }

    if (pack.format === 'image' || pack.format === 'video_blend') {
      need(pack.entryPath && fs.existsSync(pack.entryPath), '资源包媒体文件缺失', 'CONFLICT');
      const ext = path.extname(pack.entryPath).toLowerCase();
      if (ext === '.svg') {
        throw new ProjectError('INVALID', 'SVG 贴纸请先转为 PNG/WebP 或改用 web_motion 透明动效包叠加');
      }
      const asset = await ingestFile(pack.entryPath, `${pack.name}${ext}`);
      const start = round3(Math.max(0, Number(spec.start ?? 0)));
      const dur = round3(Math.max(0.2, Number(spec.duration ?? pack.defaults?.duration ?? Math.min(totalDur, asset.duration || 3))));
      const end = round3(Math.min(Math.max(totalDur, start + 0.5), start + dur));
      const layer = {
        id: randomUUID(),
        assetId: asset.id,
        start,
        end,
        x: spec.x ?? pack.defaults?.x ?? 0.5,
        y: spec.y ?? pack.defaults?.y ?? 0.5,
        scale: spec.scale ?? pack.defaults?.scale ?? (pack.format === 'video_blend' ? 1.0 : 0.35),
        opacity: spec.opacity ?? pack.defaults?.opacity ?? 1.0,
        blend: spec.blend ?? pack.defaults?.blend ?? (pack.format === 'video_blend' ? 'screen' : 'normal'),
        ...(pack.defaults?.mask ? { mask: pack.defaults.mask } : {}),
        zIndex: (plan.layers?.length || 0) + 1
      };
      plan.layers = [...(plan.layers || []), layer];
      commit(plan);
      return { action: 'apply', applied: { kind: pack.kind, id: pack.id, layerId: layer.id, assetId: asset.id, blend: layer.blend } };
    }

    throw new ProjectError('INVALID', `资源包格式 ${pack.format} 暂不支持直接应用到时间线`);
  } catch (err) {
    if (err instanceof ProjectError) throw err;
    throw new ProjectError('INVALID', err.message);
  }
}
