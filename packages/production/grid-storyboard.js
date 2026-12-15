// 多宫格分镜联画规划器（Storyboard Grid 2×2 / 3×2）：
// 将同场景连续 2–6 个需要首帧图（含 Tier 1 静图 2.5D 镜）的镜头合并为单次生图请求，
// 降低 4–6 倍生图费用，同时在像素级天然锁定同场色温、陈设与角色服装一致性。

import { lockFor, shortStyle } from './characters.js';
import { defaultLiveStyle } from './realism.js';

const POS_2X2 = ['左上格（第1格）', '右上格（第2格）', '左下格（第3格）', '右下格（第4格）'];
const POS_3X2 = ['上排左格（第1格）', '上排中格（第2格）', '上排右格（第3格）', '下排左格（第4格）', '下排中格（第5格）', '下排右格（第6格）'];
const POS_2X1 = ['左格（第1格）', '右格（第2格）'];

function gridLayoutFor(count) {
  if (count <= 2) return { rows: 1, cols: 2, labels: POS_2X1 };
  if (count <= 4) return { rows: 2, cols: 2, labels: POS_2X2 };
  return { rows: 2, cols: 3, labels: POS_3X2 };
}

/**
 * 筛选适合走多宫格联画的镜头（同场、独立首帧或 Tier 1 静图镜，排除 previous_tail 接实尾帧的镜头）。
 */
export function isGridEligibleShot(shot = {}) {
  if (!shot || typeof shot !== 'object') return false;
  if (shot.first_frame_source === 'previous_tail') return false;
  if (shot.reuse_of && Number(shot.reuse_of) > 0) return false;
  return Boolean(String(shot.image_prompt || shot.action || '').trim());
}

/**
 * 为一集分镜按场景规划多宫格首帧联画批次（2×2 / 3×2）与预计生图节省量。
 */
export function planStoryboardGrids(shots = [], {
  assets = [],
  director = null,
  aspectRatio = 'portrait',
  maxPerGrid = 4,
  episode = null
} = {}) {
  const list = Array.isArray(shots) ? shots : [];
  const cap = maxPerGrid >= 6 ? 6 : 4;
  const style = assets.find(a => a.type === 'style');
  const styleLine = style?.description ? `画风：${shortStyle(style.description, 120)}` : `画风：${defaultLiveStyle}`;
  const palette = director?.lighting_and_color?.color_palette
    ? `统一色彩基调：${shortStyle(director.lighting_and_color.color_palette, 48)}。`
    : '';
  const ratioLabel = aspectRatio === 'landscape' ? '16:9 横屏' : aspectRatio === 'square' ? '1:1 方形' : '9:16 竖屏';

  // 按场景分组保持镜头原顺序
  const byScene = new Map();
  for (const [idx, raw] of list.entries()) {
    if (!isGridEligibleShot(raw)) continue;
    const seq = raw.seq ?? idx + 1;
    const id = raw.id || `s${String(seq).padStart(3, '0')}`;
    const scene = String(raw.scene || '未命名场景').trim();
    if (!byScene.has(scene)) byScene.set(scene, []);
    byScene.get(scene).push({ ...raw, seq, id });
  }

  const grids = [];
  const singles = [];

  for (const [sceneName, sceneShots] of byScene.entries()) {
    const sceneAsset = assets.find(a => a.type === 'scene' && a.name === sceneName);
    for (let offset = 0; offset < sceneShots.length; offset += cap) {
      const chunk = sceneShots.slice(offset, offset + cap);
      if (chunk.length < 2) {
        singles.push({ seq: chunk[0].seq, shotId: chunk[0].id, scene: sceneName });
        continue;
      }
      const { rows, cols, labels } = gridLayoutFor(chunk.length);
      const castNames = [...new Set(chunk.flatMap(s => s.characters || []).filter(Boolean))];
      const castAssets = castNames.map(n => assets.find(a => a.type === 'character' && a.name === n)).filter(Boolean);
      const propNames = [...new Set(chunk.flatMap(s => s.prop_refs || []).filter(Boolean))];
      const propAssets = propNames.map(n => assets.find(a => a.type === 'prop' && a.name === n)).filter(Boolean);

      const references = [...castAssets, sceneAsset, ...propAssets, style]
        .filter(a => a?.status === 'approved' && a.image_file)
        .map(a => ({ assetId: a.id, name: a.name, type: a.type, file: a.image_file }));

      const locks = castAssets
        .map(a => [a, lockFor(a, episode)])
        .filter(([, l]) => l)
        .map(([a, l]) => `${a.name}造型锁定：${l}。`);

      const panels = chunk.map((s, idx) => ({
        panelIndex: idx,
        row: Math.floor(idx / cols),
        col: idx % cols,
        position: labels[idx] ?? `第${idx + 1}格`,
        seq: s.seq,
        shotId: s.id,
        framing: s.framing || '',
        description: shortStyle(String(s.image_prompt || s.action || '').trim(), 110)
      }));

      const promptLines = [
        `电影分镜多宫格联画：严格等分 ${rows} 行 × ${cols} 列（共 ${rows * cols} 格），每格均为完整独立的 ${ratioLabel} 电影画面，无白边、无文字编号、无画框线，统一同一场景的色温、主光方向与人物服装。`,
        styleLine,
        `共享场景「${sceneName}」${sceneAsset?.description ? `：${shortStyle(sceneAsset.description, 100)}` : ''}。`,
        palette,
        ...locks,
        ...panels.map(p => `${p.position}（#${p.seq} ${p.framing}）：${p.description}`)
      ].filter(Boolean);

      grids.push({
        gridId: `grid_${grids.length + 1}_${sceneName.slice(0, 8)}`,
        scene: sceneName,
        rows,
        cols,
        aspectRatio,
        shotIds: chunk.map(s => s.id),
        seqs: chunk.map(s => s.seq),
        panels,
        references,
        prompt: promptLines.join('\n')
      });
    }
  }

  const gridShots = grids.reduce((sum, g) => sum + g.panels.length, 0);
  const totalShots = gridShots + singles.length;
  const gridCalls = grids.length;
  const singleCalls = singles.length;
  const totalCalls = gridCalls + singleCalls;
  const savedImageCalls = Math.max(0, totalShots - totalCalls);
  const savingsPercent = totalShots > 0 ? Math.round((savedImageCalls / totalShots) * 100) : 0;

  return {
    grids,
    singles,
    stats: {
      totalShots,
      gridShots,
      gridCalls,
      singleCalls,
      totalCalls,
      savedImageCalls,
      savingsPercent
    }
  };
}
