// Local Blueprint studio: list, read, draft from reference film, save to project/library, and apply across edit/oral/drama.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { ProjectError } from '../../packages/project/index.js';
import {
  BUILTIN_BLUEPRINTS,
  BLUEPRINT_CATEGORIES,
  normalizeBlueprint,
  parseBlueprintMarkdown,
  serializeBlueprintMarkdown,
  draftBlueprintFromReference
} from '../../packages/production/blueprint.js';
import { renderWebMotion } from '../../packages/media/web-motion.js';
import { probe } from '../../packages/media/tools.js';
import { ratioToAspect, inlineImageAsset } from './edit-motion.js';

const need = (ok, msg, code = 'INVALID') => { if (!ok) throw new ProjectError(code, msg); };
const round = n => Math.round(n * 1000) / 1000;

function homeDir(explicit) {
  return path.resolve(explicit || process.env.OPENBACKLOT_HOME || path.join(os.homedir(), '.openbacklot'));
}

export function globalBlueprintsDir(explicitHome) {
  return path.join(homeDir(explicitHome), 'library', 'blueprints');
}

export function projectBlueprintsDir(p) {
  return path.join(p.root, p.manifest.mode === 'edit' ? '剪辑' : '01-策划', '蓝图');
}

function safeSlugFile(dir, id) {
  need(/^[a-z0-9][a-z0-9_-]{1,63}$/.test(id), '蓝图 id 无效（只允许小写字母、数字、连字符和下划线）');
  return path.join(dir, id + '.md');
}

function readDirBlueprints(dir, scope) {
  if (!fs.existsSync(dir)) return [];
  const items = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.md')) continue;
    const file = path.join(dir, name);
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile()) continue;
      const md = fs.readFileSync(file, 'utf8');
      const bp = parseBlueprintMarkdown(md);
      items.push({ scope, file, blueprint: bp, markdown: md });
    } catch {
      // Skip malformed user markdown files rather than crashing listing.
    }
  }
  return items;
}

function summarize(entry) {
  const b = entry.blueprint;
  return {
    id: b.id,
    name: b.name,
    scope: entry.scope,
    category: b.category,
    aspectRatio: b.aspectRatio,
    targetDuration: b.targetDuration,
    theme: b.theme,
    captionPreset: b.captionPreset,
    shots: b.shots.length,
    slots: b.shots.map(s => s.slot),
    rhythm: b.shots.map(s => ({ d: s.duration, c: s.carrier }))
  };
}

// Cross-project view for the global library page: built-in masters plus the user's saved library blueprints.
// Each entry also carries its rules and per-segment beats so the page can draw the pacing without opening a project.
export function listLibraryBlueprints(explicitHome) {
  return [
    ...BUILTIN_BLUEPRINTS.map(b => ({ scope: 'builtin', blueprint: b })),
    ...readDirBlueprints(globalBlueprintsDir(explicitHome), 'library')
  ].map(entry => ({
    ...summarize(entry),
    rules: entry.blueprint.rules,
    beats: entry.blueprint.shots.map(s => ({
      role: s.role, duration: s.duration, carrier: s.carrier, template: s.template, overlay: s.overlay, audioCue: s.audioCue
    }))
  }));
}

export function removeLibraryBlueprint(explicitHome, id) {
  need(typeof id === 'string' && !id.startsWith('builtin:'), '内置母版不能删除');
  const target = safeSlugFile(globalBlueprintsDir(explicitHome), id);
  need(fs.existsSync(target), '找不到要删除的蓝图：' + id, 'NOT_FOUND');
  fs.rmSync(target, { force: true });
  return { removed: true, id, category: 'blueprint' };
}

function findBlueprint(p, id, explicitHome) {
  need(typeof id === 'string' && id.trim(), '缺少蓝图 id');
  const wanted = id.trim();
  const builtin = BUILTIN_BLUEPRINTS.find(b => b.id === wanted);
  if (builtin) return { scope: 'builtin', file: null, blueprint: builtin, markdown: serializeBlueprintMarkdown(builtin) };
  for (const [scope, dir] of [['project', projectBlueprintsDir(p)], ['library', globalBlueprintsDir(explicitHome)]]) {
    const list = readDirBlueprints(dir, scope);
    const hit = list.find(x => x.blueprint.id === wanted);
    if (hit) return hit;
  }
  throw new ProjectError('NOT_FOUND', '找不到蓝图：' + wanted);
}

function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID().slice(0, 8) + '.tmp';
  try {
    fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o644 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function buildStoryboardAndOralHints(bp) {
  return {
    storyboardConstraints: {
      blueprintId: bp.id,
      name: bp.name,
      aspectRatio: bp.aspectRatio,
      targetDuration: bp.targetDuration,
      rules: bp.rules,
      shots: bp.shots.map(s => ({
        seq: s.seq,
        role: s.role,
        duration: s.duration,
        carrier: s.carrier,
        template: s.template,
        audioCue: s.audioCue,
        slot: s.slot
      }))
    },
    oralPreset: {
      ...(bp.captionPreset !== 'none' && { captionStyle: { preset: bp.captionPreset } }),
      suggestedCallouts: bp.shots
        .filter(s => s.overlay && s.overlay.startsWith('callout:'))
        .map(s => ({ role: s.role, kind: s.overlay.slice('callout:'.length) || 'badge', slot: s.slot }))
    }
  };
}

/**
 * Unified Blueprint operation entry point for edit, oral, and drama projects.
 * cutPlan = { op: 'blueprint', action: 'list' | 'read' | 'from_reference' | 'save' | 'delete' | 'apply', ... }
 */
export async function blueprintOperation(p, spec, caller, { home, editHooks } = {}) {
  const action = spec.action || 'list';
  need(['list', 'read', 'from_reference', 'save', 'delete', 'apply'].includes(action),
    'blueprint.action 须为 list、read、from_reference、save、delete 或 apply');

  if (action === 'list') {
    const category = spec.category;
    if (category !== undefined) need(BLUEPRINT_CATEGORIES.includes(category), 'category 须为 ' + BLUEPRINT_CATEGORIES.join(' / '));
    const all = [
      ...BUILTIN_BLUEPRINTS.map(b => ({ scope: 'builtin', blueprint: b })),
      ...readDirBlueprints(globalBlueprintsDir(home), 'library'),
      ...readDirBlueprints(projectBlueprintsDir(p), 'project')
    ].filter(x => !category || x.blueprint.category === category);
    return { projectId: p.manifest.projectId, blueprints: all.map(summarize) };
  }

  if (action === 'read') {
    const found = findBlueprint(p, spec.id, home);
    return {
      projectId: p.manifest.projectId,
      blueprint: found.blueprint,
      scope: found.scope,
      markdown: found.markdown
    };
  }

  need(!caller?.reviewOnly, '审片会话不能修改或应用蓝图', 'FORBIDDEN');

  if (action === 'from_reference') {
    need(typeof spec.referenceId === 'string' && spec.referenceId.trim(), '请提供已登记的参考片 referenceId');
    const film = p.media.referenceFilm(spec.referenceId.trim());
    need(film, '找不到该参考片，请先用 op="reference" 分析登记', 'NOT_FOUND');
    const draft = draftBlueprintFromReference(film, {
      id: spec.id,
      name: spec.name,
      category: spec.category,
      aspectRatio: spec.aspectRatio,
      theme: spec.theme,
      captionPreset: spec.captionPreset
    });
    let saved = null;
    if (spec.save === true) {
      const scope = spec.scope === 'library' ? 'library' : 'project';
      const target = safeSlugFile(scope === 'library' ? globalBlueprintsDir(home) : projectBlueprintsDir(p), draft.blueprint.id);
      writeAtomic(target, draft.markdown);
      saved = { scope, path: target };
    }
    return {
      projectId: p.manifest.projectId,
      ...draft,
      ...(saved && { saved })
    };
  }

  if (action === 'save') {
    const scope = spec.scope === 'library' ? 'library' : 'project';
    let bp;
    try {
      bp = typeof spec.markdown === 'string'
        ? parseBlueprintMarkdown(spec.markdown)
        : normalizeBlueprint(spec.blueprint);
    } catch (e) {
      throw new ProjectError('INVALID', e.message);
    }
    need(!bp.id.startsWith('builtin:'), '不能覆盖内置母版蓝图，请换用自定义 id');
    const md = serializeBlueprintMarkdown(bp);
    const target = safeSlugFile(scope === 'library' ? globalBlueprintsDir(home) : projectBlueprintsDir(p), bp.id);
    writeAtomic(target, md);
    return {
      projectId: p.manifest.projectId,
      saved: true,
      scope,
      blueprint: bp,
      markdown: md,
      path: scope === 'project' ? path.relative(p.root, target) : target
    };
  }

  if (action === 'delete') {
    const scope = spec.scope === 'library' ? 'library' : 'project';
    need(typeof spec.id === 'string' && !spec.id.startsWith('builtin:'), '内置母版不能删除');
    const target = safeSlugFile(scope === 'library' ? globalBlueprintsDir(home) : projectBlueprintsDir(p), spec.id);
    need(fs.existsSync(target), '找不到要删除的蓝图：' + spec.id, 'NOT_FOUND');
    fs.rmSync(target, { force: true });
    return { projectId: p.manifest.projectId, deleted: spec.id, scope };
  }

  // action === 'apply'
  const found = findBlueprint(p, spec.id, home);
  const bp = found.blueprint;
  const snapshotId = bp.id.replace(/^builtin:/, 'snap_');
  const snapshotFile = safeSlugFile(projectBlueprintsDir(p), snapshotId);
  writeAtomic(snapshotFile, found.markdown);

  const hints = buildStoryboardAndOralHints(bp);

  // Drama / non-edit projects: save active blueprint snapshot & return structured constraints for storyboard/oral.
  if (p.manifest.mode !== 'edit' || !editHooks) {
    const activeRel = '.openbacklot/active-blueprint.json';
    p.writeDerived(activeRel, JSON.stringify({
      blueprintId: bp.id,
      snapshot: path.relative(p.root, snapshotFile),
      appliedAt: new Date().toISOString(),
      blueprint: bp,
      ...hints
    }, null, 2));
    return {
      projectId: p.manifest.projectId,
      applied: true,
      mode: p.manifest.mode,
      blueprintId: bp.id,
      snapshot: path.relative(p.root, snapshotFile),
      ...hints,
      next: '蓝图已保存为本作品快照。写分镜时可按 storyboardConstraints 控制逐镜时长与声画落点；做口播时可套用 oralPreset。'
    };
  }

  // Pure-edit project: instantiate timeline clips, motion cards, captionStyle, and callouts in one atomic commit.
  const { s, folder, fileOf, ingestFile, commit, seconds } = editHooks;
  const bindings = (spec.bindings && typeof spec.bindings === 'object' && !Array.isArray(spec.bindings)) ? spec.bindings : {};
  const engine = spec.engine || 'auto';
  const aspectRatio = ratioToAspect(bp.aspectRatio);
  const clips = [];
  const callouts = [];
  const unboundSlots = [];
  const renderedMotions = [];
  let cursor = 0;

  const tmpDir = fs.mkdtempSync(path.join(folder(), 'bp-apply-'));
  try {
    for (const shot of bp.shots) {
      const bound = bindings[shot.slot] ?? bindings[String(shot.seq)];
      if (shot.carrier === 'motion') {
        const motionInput = typeof bound === 'string'
          ? { title: bound }
          : (bound && typeof bound === 'object' ? bound : { title: shot.slot });
        const inlineAssets = {};
        if (motionInput.assetId) {
          const img = s.assets.find(a => a.id === motionInput.assetId && a.kind === 'image');
          need(img, `槽位 ${shot.slot} 引用的 assetId 不是本作品图片素材`);
          const info = fileOf(img.id);
          inlineAssets.primary = inlineImageAsset(info.path, info.mime);
        }
        const outFile = path.join(tmpDir, `bp-${shot.seq}-${randomUUID().slice(0, 6)}.mp4`);
        const rendered = await renderWebMotion({
          spec: {
            template: shot.template,
            theme: motionInput.theme || bp.theme,
            title: motionInput.title || `${bp.name} · ${shot.role}`,
            subtitle: motionInput.subtitle || '',
            lines: motionInput.lines,
            metrics: motionInput.metrics,
            highlight: motionInput.highlight,
            beats: motionInput.beats,
            html: motionInput.html,
            duration: Math.max(1, Math.min(30, shot.duration)),
            aspectRatio,
            engine
          },
          assets: inlineAssets,
          output: outFile
        });
        const info = await probe(outFile);
        need(info.video && info.duration > 0, `蓝图第 ${shot.seq} 镜动效渲染失败`);
        const asset = await ingestFile(outFile, `bp-${shot.seq}-${shot.template}.mp4`);
        clips.push({ id: asset.id, start: 0, end: round(Math.min(asset.duration, shot.duration)), speed: 1, volume: 1 });
        renderedMotions.push({ seq: shot.seq, slot: shot.slot, assetId: asset.id, engine: rendered.engine });
      } else {
        const assetId = typeof bound === 'string' ? bound : bound?.assetId;
        const asset = assetId ? s.assets.find(a => a.id === assetId && ['video', 'image'].includes(a.kind)) : null;
        if (asset) {
          const start = Number(bound?.start ?? 0);
          const maxEnd = asset.kind === 'image' ? Math.max(shot.duration, 0.5) : asset.duration;
          const end = round(Math.min(maxEnd, start + shot.duration));
          clips.push({ id: asset.id, start: round(Math.max(0, start)), end: round(Math.max(start + 0.4, end)), speed: 1, volume: 1 });
        } else {
          // Unbound footage slot: create a clear placeholder title_card so user can immediately preview full rhythm.
          const outFile = path.join(tmpDir, `bp-slot-${shot.seq}-${randomUUID().slice(0, 6)}.mp4`);
          await renderWebMotion({
            spec: {
              template: 'chapter_card',
              theme: bp.theme,
              kicker: `SLOT ${shot.seq} · ${shot.role.toUpperCase()}`,
              title: `待替换：${shot.slot}`,
              subtitle: `${shot.duration}s · ${shot.audioCue}`,
              duration: Math.max(1, Math.min(30, shot.duration)),
              aspectRatio,
              engine
            },
            output: outFile
          });
          const assetPh = await ingestFile(outFile, `placeholder-${shot.slot}.mp4`);
          clips.push({ id: assetPh.id, start: 0, end: round(Math.min(assetPh.duration, shot.duration)), speed: 1, volume: 1 });
          unboundSlots.push({ seq: shot.seq, clip: clips.length, slot: shot.slot, role: shot.role, duration: shot.duration });
        }
      }

      const clipDur = round((clips.at(-1).end - clips.at(-1).start) / (clips.at(-1).speed || 1));
      if (shot.overlay && shot.overlay.startsWith('callout:')) {
        const kind = shot.overlay.slice('callout:'.length) || 'badge';
        const calloutText = (typeof bound === 'object' && bound?.calloutTitle) ? bound.calloutTitle : `${shot.role.toUpperCase()} · ${shot.slot}`;
        callouts.push({
          start: round(cursor + Math.min(0.25, clipDur * 0.1)),
          end: round(cursor + Math.max(0.5, clipDur - 0.2)),
          kind: ['badge', 'stat', 'quote', 'bullet_list', 'chapter'].includes(kind) ? kind : 'badge',
          title: String(calloutText).slice(0, 80),
          ...(typeof bound === 'object' && bound?.calloutBody ? { body: String(bound.calloutBody).slice(0, 200) } : {}),
          theme: bp.theme
        });
      }
      cursor = round(cursor + clipDur);
    }

    const nextPlan = {
      ...s.plan,
      clips,
      ratio: bp.aspectRatio,
      ...(bp.captionPreset !== 'none' && { captionStyle: { preset: bp.captionPreset } }),
      ...(callouts.length && { callouts })
    };
    commit(nextPlan);
    return {
      projectId: p.manifest.projectId,
      mode: 'edit',
      revision: s.revision,
      applied: true,
      blueprintId: bp.id,
      snapshot: path.relative(p.root, snapshotFile),
      duration: seconds(s.plan),
      clipCount: s.plan.clips.length,
      renderedMotions,
      unboundSlots,
      ...(callouts.length && { calloutCount: callouts.length }),
      ...(bp.captionPreset !== 'none' && { captionPreset: bp.captionPreset }),
      next: unboundSlots.length
        ? `蓝图已应用，共 ${clips.length} 段，其中 ${unboundSlots.length} 个实拍槽位已生成节奏占位卡，可用 patch(set/insert) 替换为实拍素材。`
        : `蓝图已完整应用，共 ${clips.length} 段，可直接预览或微调切点。`
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
