// Read-only catalogue of reusable presets shown beside media in the global library:
// ob-asset/v1 packs (built-in + user global) and Blueprint masters (built-in + user library).
import { ProjectError } from '../../packages/project/index.js';
import { PACK_KIND_NAMES, listAssetPacks, removeAssetPack } from '../../packages/project/asset-library.js';
import { listLibraryBlueprints, removeLibraryBlueprint } from './blueprint-studio.js';
import { describePackPreview } from './library-preview.js';

export const PRESET_CATEGORIES = [...PACK_KIND_NAMES, 'blueprint'];

const matches = (item, query) => {
  if (!query) return true;
  const hay = [item.id, item.name, item.description || '', ...(item.tags || [])].join(' ').toLowerCase();
  return hay.includes(query);
};

/**
 * List presets for the library page and for agents. `category` narrows to one preset category;
 * a media-only category (sfx, bgm, ...) yields an empty list. `previews` adds what the page draws on each card.
 */
export function listLibraryPresets({ home, category = null, q = '', previews = false } = {}) {
  if (category && !PRESET_CATEGORIES.includes(category)) return [];
  const query = String(q || '').trim().toLowerCase();
  const out = [];

  if (category !== 'blueprint') {
    // A style pack may point at a LUT from another category, so previews read every pack once.
    const packs = listAssetPacks({ home, kind: previews ? null : category || null, includePaths: previews });
    for (const pack of packs) {
      if (category && pack.kind !== category) continue;
      const preview = previews ? describePackPreview(pack, packs) : null;
      out.push({
        id: pack.id,
        name: pack.name,
        description: pack.description || '',
        category: pack.kind,
        scope: pack.scope === 'builtin' ? 'builtin' : 'global',
        tags: pack.tags || [],
        format: pack.format || null,
        ...(preview && { preview }),
        source: 'preset'
      });
    }
  }
  if (!category || category === 'blueprint') {
    for (const bp of listLibraryBlueprints(home)) {
      out.push({
        id: bp.id,
        name: bp.name,
        description: '',
        category: 'blueprint',
        scope: bp.scope === 'builtin' ? 'builtin' : 'global',
        tags: [bp.category, bp.aspectRatio].filter(Boolean),
        format: 'blueprint',
        shots: bp.shots,
        targetDuration: bp.targetDuration,
        aspectRatio: bp.aspectRatio,
        rules: bp.rules,
        beats: bp.beats,
        source: 'preset'
      });
    }
  }
  // User-made presets first; built-ins follow so the user's own work stays on top.
  return out.filter(item => matches(item, query))
    .sort((a, b) => (a.scope === 'builtin') - (b.scope === 'builtin'));
}

export function removeLibraryPreset({ home, category, id }) {
  if (!PRESET_CATEGORIES.includes(category)) throw new ProjectError('INVALID', '不支持的预设分类：' + category);
  if (typeof id !== 'string' || !id) throw new ProjectError('INVALID', '缺少预设 id');
  if (category === 'blueprint') return removeLibraryBlueprint(home, id);
  if (id.startsWith('builtin-')) throw new ProjectError('FORBIDDEN', '内置资源包不能删除');
  try {
    const res = removeAssetPack({ home, scope: 'global', id, kind: category });
    return { removed: true, id: res.id, category };
  } catch (error) {
    if (error instanceof ProjectError) throw error;
    throw new ProjectError(/找不到/.test(error.message) ? 'NOT_FOUND' : 'INVALID', error.message);
  }
}
