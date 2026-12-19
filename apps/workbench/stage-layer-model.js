// Pure stage layer geometry, hit-testing, snapping, and contextual prompt chips.
// Shared between the browser Layered Stage and Node unit tests (zero DOM dependencies).

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round3 = n => Math.round(n * 1000) / 1000;

const KEY_NAMED = { green: '#00d000', blue: '#0040d0' };
export function parseKeyRgb(color = 'green') {
  const hex = KEY_NAMED[color] ?? color;
  if (!/^#[0-9a-f]{6}$/i.test(hex ?? '')) return [0, 208, 0];
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

// Same BT.601 chroma-plane distance as packages/media/chroma-key.js & FFmpeg chromakey.
export function applyChromaKeyRgba(data, { color = 'green', similarity = 0.14, blend = 0.08, despill = true } = {}) {
  const [kr, kg, kb] = parseKeyRgb(color);
  const kCb = -0.148 * kr - 0.291 * kg + 0.439 * kb + 128;
  const kCr = 0.439 * kr - 0.368 * kg - 0.071 * kb + 128;
  const norm = Math.sqrt(255 * 255 * 2);
  const sim = clamp(Number(similarity) || 0.14, 0.01, 0.6);
  const bld = clamp(Number(blend) || 0.08, 0, 0.3);
  const isGreen = kg >= kr && kg >= kb;
  const isBlue = !isGreen && kb >= kr && kb >= kg;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const cb = -0.148 * r - 0.291 * g + 0.439 * b + 128;
    const cr = 0.439 * r - 0.368 * g - 0.071 * b + 128;
    const dist = Math.hypot(cb - kCb, cr - kCr) / norm;
    if (dist <= sim) {
      data[i + 3] = 0;
    } else if (bld > 0 && dist < sim + bld) {
      const alpha = (dist - sim) / bld;
      data[i + 3] = Math.round(data[i + 3] * alpha);
      if (despill) {
        if (isGreen) {
          const cap = Math.max(r, b);
          if (g > cap) data[i + 1] = Math.round(cap + (g - cap) * alpha);
        } else if (isBlue) {
          const cap = Math.max(r, g);
          if (b > cap) data[i + 2] = Math.round(cap + (b - cap) * alpha);
        }
      }
    } else if (despill && dist < sim + bld + 0.06) {
      if (isGreen) {
        const cap = (r + b) * 0.55;
        if (g > cap) data[i + 1] = Math.round(cap + (g - cap) * 0.45);
      } else if (isBlue) {
        const cap = (r + g) * 0.55;
        if (b > cap) data[i + 2] = Math.round(cap + (b - cap) * 0.45);
      }
    }
  }
}

export function assetUsageSummary(plan, assetId, lyrics = null) {
  const clips = plan?.clips ?? [];
  const mainIdx = [];
  const bgIdx = [];
  const pipIdx = [];
  const ovIdx = [];
  const matchIdx = [];
  clips.forEach((c, i) => {
    const n = i + 1;
    if (c.id === assetId) mainIdx.push(n);
    if (c.fx?.key?.background === assetId) bgIdx.push(n);
    if (c.fx?.match === assetId) matchIdx.push(n);
    if (c.picture === assetId) pipIdx.push(n);
    if (Array.isArray(c.visualOverrides)) {
      if (c.visualOverrides.some(o => o?.id === assetId)) ovIdx.push(n);
      if (c.visualOverrides.some(o => o?.fx?.key?.background === assetId) && !bgIdx.includes(n)) bgIdx.push(n);
      if (c.visualOverrides.some(o => o?.fx?.match === assetId) && !matchIdx.includes(n)) matchIdx.push(n);
    }
  });
  const layerCount = (plan?.layers ?? []).filter(l => l.assetId === assetId).length;
  const badges = [];
  const fmtList = (label, arr) => {
    if (!arr.length) return;
    if (arr.length === 1) badges.push(`${label} · 第 ${arr[0]} 段`);
    else if (arr.length <= 2) badges.push(`${label} · 第 ${arr.join('/')} 段`);
    else badges.push(`${label} ×${arr.length}`);
  };
  fmtList('主画面', mainIdx);
  fmtList('抠像背景', bgIdx);
  fmtList('画中画', pipIdx);
  fmtList('换画', ovIdx);
  fmtList('配色参考', matchIdx);
  if (layerCount) badges.push(layerCount === 1 ? '叠层' : `叠层 ×${layerCount}`);
  if (plan?.music === assetId) badges.push('配乐中');
  if (plan?.subtitle === assetId) badges.push('字幕轨');
  if (plan?.narration?.assetId === assetId) badges.push('旁白轨');
  if (plan?.narration?.subtitleId === assetId) badges.push('旁白字幕');
  if (Array.isArray(lyrics) && lyrics.some(t => t?.audio === assetId)) badges.push('歌词音轨');
  return { used: badges.length > 0, badges };
}

export function annotateDuplicateAssets(assets = []) {
  const totals = new Map();
  for (const a of assets) {
    const key = String(a?.name ?? '').trim();
    if (!key) continue;
    totals.set(key, (totals.get(key) ?? 0) + 1);
  }
  const seen = new Map();
  const map = new Map();
  for (const a of assets) {
    const key = String(a?.name ?? '').trim();
    const total = key ? (totals.get(key) ?? 1) : 1;
    if (total > 1) {
      const idx = (seen.get(key) ?? 0) + 1;
      seen.set(key, idx);
      map.set(a.id, {
        versionIndex: idx,
        versionTotal: total,
        versionTag: `v${idx}`,
        isDuplicateName: true,
        isLatestVersion: idx === total
      });
    } else {
      map.set(a.id, {
        versionIndex: null,
        versionTotal: 1,
        versionTag: '',
        isDuplicateName: false,
        isLatestVersion: true
      });
    }
  }
  return map;
}

const compareNaturalName = (a, b) =>
  String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true, sensitivity: 'base' });

function assetSortKey(asset, plan, lyrics, importIndex) {
  const clips = plan?.clips ?? [];
  const mainPos = clips.findIndex(c => c?.id === asset.id);
  if (mainPos >= 0) return [0, mainPos, '', importIndex];

  let visualClipPos = Infinity;
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    if (
      c?.fx?.key?.background === asset.id ||
      c?.picture === asset.id ||
      c?.fx?.match === asset.id ||
      (Array.isArray(c?.visualOverrides) && c.visualOverrides.some(o =>
        o?.id === asset.id || o?.fx?.key?.background === asset.id || o?.fx?.match === asset.id
      ))
    ) {
      visualClipPos = i;
      break;
    }
  }
  if (visualClipPos < Infinity) return [1, visualClipPos, asset.name ?? '', importIndex];

  const layerStarts = (plan?.layers ?? []).filter(l => l?.assetId === asset.id).map(l => Number(l.start) || 0);
  if (layerStarts.length) return [1, 10000 + Math.min(...layerStarts), asset.name ?? '', importIndex];

  if (plan?.music === asset.id) return [2, 0, asset.name ?? '', importIndex];
  if (plan?.narration?.assetId === asset.id) return [2, 1, asset.name ?? '', importIndex];
  if (Array.isArray(lyrics) && lyrics.some(t => t?.audio === asset.id)) return [2, 2, asset.name ?? '', importIndex];
  if (plan?.subtitle === asset.id) return [2, 3, asset.name ?? '', importIndex];
  if (plan?.narration?.subtitleId === asset.id) return [2, 4, asset.name ?? '', importIndex];

  return [3, 0, asset.name ?? '', importIndex];
}

export function filterAssets(assets = [], plan, { filter = 'all', lyrics = null } = {}) {
  const dupMap = annotateDuplicateAssets(assets);
  const all = assets.map((asset, importIndex) => ({
    asset,
    usage: assetUsageSummary(plan, asset.id, lyrics),
    dup: dupMap.get(asset.id),
    _sort: assetSortKey(asset, plan, lyrics, importIndex)
  }));
  all.sort((a, b) => {
    const ka = a._sort, kb = b._sort;
    if (ka[0] !== kb[0]) return ka[0] - kb[0];
    if (ka[1] !== kb[1]) return ka[1] - kb[1];
    const cmp = compareNaturalName(ka[2], kb[2]);
    if (cmp !== 0) return cmp;
    return ka[3] - kb[3];
  });
  let used = 0;
  for (const item of all) if (item.usage.used) used++;
  const unused = all.length - used;
  const picked = filter === 'used'
    ? all.filter(item => item.usage.used)
    : filter === 'unused'
      ? all.filter(item => !item.usage.used)
      : all;
  const items = picked.map(({ asset, usage, dup }) => ({ asset, usage, dup }));
  return { items, counts: { all: all.length, used, unused }, dupMap };
}

export function assetAddActions({ asset, plan, layout, active = 0 }) {
  if (!asset || !['video', 'image'].includes(asset.kind)) return [];
  const clips = plan?.clips ?? [];
  if (plan?.lockedTrack) return [];
  if (!clips.length) {
    return [{ kind: 'insert_end', label: '加入时间线', primary: true }];
  }
  const idx = Math.max(0, Math.min(active, clips.length - 1));
  const clip = clips[idx];
  const row = layout?.rows?.[idx] ?? null;
  const clipNum = idx + 1;
  const clipLocked = Boolean(clip?.locked);
  const hasKey = Boolean(clip?.fx?.key);
  const looksLikeBg = /^bg[-_\s]/i.test(asset.name || '');
  const actions = [];

  if (clip && asset.id !== clip.id && !clipLocked && !clip.fx?.follow && !clip.fx?.mask) {
    actions.push({
      kind: 'set_key_bg',
      clipIndex: idx,
      label: hasKey ? `替换第 ${clipNum} 段抠像背景` : `作为第 ${clipNum} 段绿幕背景`,
      primary: hasKey || looksLikeBg
    });
  }
  if (row && row.to > row.from + 0.04) {
    actions.push({
      kind: 'add_layer',
      clipIndex: idx,
      start: row.from,
      end: row.to,
      label: `叠层合并到第 ${clipNum} 段`,
      primary: !actions.some(a => a.primary)
    });
  }
  if (asset.kind === 'image' && clip && row?.asset?.kind === 'video' && !clipLocked) {
    actions.push({
      kind: 'set_picture',
      clipIndex: idx,
      label: `设为第 ${clipNum} 段画中画`
    });
  }
  actions.push({
    kind: 'insert_after',
    to: clipNum + 1,
    nextActive: idx + 1,
    label: `插到第 ${clipNum} 段后面`
  });
  actions.push({
    kind: 'insert_end',
    nextActive: clips.length,
    label: '追加到时间线末尾'
  });
  return actions;
}

export function stageAspectRatio(plan, assets = []) {
  const ratio = plan?.ratio ?? 'auto';
  if (ratio === '16:9') return 16 / 9;
  if (ratio === '9:16') return 9 / 16;
  if (ratio === '1:1') return 1;
  const firstId = plan?.clips?.[0]?.id;
  const first = assets.find(a => a.id === firstId) ?? assets.find(a => a.kind === 'video' || a.kind === 'image');
  if (first?.width > 0 && first?.height > 0) {
    if (first.width === first.height) return 1;
    return first.width > first.height ? 16 / 9 : 9 / 16;
  }
  return 16 / 9;
}

// Mirrors FFmpeg default picture overlay:
// scale=W*0.36:H*0.35:force_original_aspect_ratio=decrease, overlay=W-w-W*0.045:H*0.06
export function defaultPictureRect(picAsset, stageAr = 16 / 9) {
  const maxW = 0.36;
  const maxH = 0.35;
  let w = maxW;
  let h = maxH;
  if (picAsset?.width > 0 && picAsset?.height > 0 && stageAr > 0) {
    const picAr = picAsset.width / picAsset.height;
    const boxAr = (maxW * stageAr) / maxH;
    if (picAr > boxAr) {
      h = (maxW * stageAr) / picAr;
    } else {
      w = (maxH * picAr) / stageAr;
    }
  }
  const cw = clamp(round3(w), 0.08, 0.95);
  const ch = clamp(round3(h), 0.08, 0.95);
  return {
    x: round3(clamp(1 - cw - 0.045, 0, 1 - cw)),
    y: 0.06,
    w: cw,
    h: ch
  };
}

export function calloutAnchorBox(callout, stageAr = 16 / 9) {
  const portrait = stageAr < 1;
  const w = portrait ? 0.84 : 0.44;
  const hasExtra = Boolean(callout?.body || (callout?.items?.length > 0));
  const h = callout?.kind === 'chapter' ? 0.22 : (hasExtra ? 0.19 : 0.12);
  const anchor = callout?.anchor ?? 'top_right';
  if (anchor === 'top_left') return { x: 0.05, y: 0.07, w, h };
  if (anchor === 'center_card') return { x: round3((1 - w) / 2), y: round3((1 - h) / 2), w, h };
  if (anchor === 'lower_third') return { x: round3((1 - w) / 2), y: round3(0.76 - h / 2), w, h };
  return { x: round3(1 - w - 0.05), y: 0.07, w, h };
}

export function captionPositionBox(position = 'bottom') {
  const w = 0.84;
  const h = 0.12;
  const x = 0.08;
  if (position === 'center') return { x, y: 0.44, w, h };
  if (position === 'lower_third') return { x, y: 0.68, w, h };
  return { x, y: 0.81, w, h };
}

export function layerNormalizedBox(layer, asset, stageAr = 16 / 9) {
  const scale = clamp(Number(layer?.scale ?? 0.35), 0.08, 1);
  let w = scale;
  let h = scale;
  if (asset?.width > 0 && asset?.height > 0 && stageAr > 0) {
    const ar = asset.width / asset.height;
    h = (w * stageAr) / ar;
    if (h > 0.95) {
      h = 0.95;
      w = (h * ar) / stageAr;
    }
  }
  w = clamp(round3(w), 0.08, 0.95);
  h = clamp(round3(h), 0.08, 0.95);
  const cx = clamp(Number(layer?.x ?? 0.5), 0, 1);
  const cy = clamp(Number(layer?.y ?? 0.5), 0, 1);
  return {
    x: round3(clamp(cx - w / 2, 0, 1 - w)),
    y: round3(clamp(cy - h / 2, 0, 1 - h)),
    w,
    h
  };
}

// Returns layers ordered bottom-to-top (paint order). Hit-testing iterates in reverse.
export function collectStageLayers({ plan, assets = [], row = null, time = 0, cues = [], hiddenKinds = null }) {
  const hidden = hiddenKinds instanceof Set ? hiddenKinds : new Set(hiddenKinds ?? []);
  const stageAr = stageAspectRatio(plan, assets);
  const layers = [];

  if (row?.clip?.fx?.key) {
    const key = row.clip.fx.key;
    const bgAsset = key.background ? assets.find(a => a.id === key.background) : null;
    const label = bgAsset
      ? `抠像背景 · ${bgAsset.name}`
      : (key.backdrop ? `抠像纯色 · ${key.backdrop}` : '抠像背景');
    layers.push({
      key: `backdrop:${row.index}`,
      kind: 'backdrop',
      level: 0,
      clipIndex: row.index,
      id: key.background || key.backdrop || 'backdrop',
      label,
      box: { x: 0, y: 0, w: 1, h: 1 },
      draggable: false,
      resizable: false,
      editableText: false,
      locked: Boolean(plan?.lockedTrack || row.clip.locked),
      hidden: hidden.has('backdrop'),
      data: { key, bgAsset, clip: row.clip }
    });
  }

  if (row?.clip && row?.asset) {
    const isMotion = Boolean(row.asset.webMotion);
    layers.push({
      key: `clip:${row.index}`,
      kind: isMotion ? 'webMotion' : 'clip',
      level: 1,
      clipIndex: row.index,
      id: row.clip.id,
      label: isMotion
        ? `HTML 动效 · ${row.asset.webMotion.title || row.asset.name}`
        : `片段 #${row.index + 1} · ${row.asset.name}`,
      text: isMotion ? (row.asset.webMotion.title || '') : '',
      box: { x: 0, y: 0, w: 1, h: 1 },
      draggable: row.clip.fit === 'crop',
      resizable: false,
      editableText: isMotion,
      locked: Boolean(plan?.lockedTrack || row.clip.locked),
      hidden: false,
      data: { clip: row.clip, asset: row.asset }
    });
  }

  if (row?.clip?.picture) {
    const picAsset = assets.find(a => a.id === row.clip.picture);
    const box = row.clip.pictureRect ?? defaultPictureRect(picAsset, stageAr);
    layers.push({
      key: `picture:${row.index}`,
      kind: 'picture',
      level: 2,
      clipIndex: row.index,
      id: row.clip.picture,
      label: `配图 · ${picAsset?.name || '画中画'}`,
      box,
      draggable: true,
      resizable: true,
      editableText: false,
      locked: Boolean(plan?.lockedTrack || row.clip.locked),
      hidden: hidden.has('picture'),
      data: { clip: row.clip, asset: picAsset }
    });
  }

  const activeOverlays = (plan?.layers ?? [])
    .filter(l => time >= l.start && time <= l.end)
    .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
  for (const l of activeOverlays) {
    const asset = assets.find(a => a.id === l.assetId);
    layers.push({
      key: `layer:${l.id}`,
      kind: 'layer',
      level: 2,
      id: l.id,
      label: `叠层 · ${asset?.name || l.id.slice(0, 6)}`,
      box: layerNormalizedBox(l, asset, stageAr),
      draggable: true,
      resizable: true,
      editableText: false,
      locked: Boolean(plan?.lockedTrack),
      hidden: hidden.has('layer'),
      data: { layer: l, asset }
    });
  }

  const activeMotions = (plan?.motionOverlays ?? []).filter(m => time >= m.start && time < m.end);
  for (const m of activeMotions) {
    const title = m.spec?.title || m.spec?.template || '透明动效层';
    layers.push({
      key: `motion:${m.id}`,
      kind: 'motion',
      level: 3,
      id: m.id,
      label: `动效层 · ${title}`,
      text: m.spec?.title || '',
      box: { x: 0.08, y: 0.14, w: 0.84, h: 0.72 },
      draggable: false,
      resizable: false,
      editableText: false,
      locked: Boolean(plan?.lockedTrack),
      hidden: hidden.has('motion'),
      data: { motion: m }
    });
  }

  const activeCallouts = (plan?.callouts ?? [])
    .map((c, index) => ({ c, index }))
    .filter(({ c }) => time >= c.start && time <= c.end);
  for (const { c, index } of activeCallouts) {
    layers.push({
      key: `callout:${c.id || index}`,
      kind: 'callout',
      level: 4,
      id: c.id || String(index),
      calloutIndex: index,
      label: `弹卡 · ${c.title}`,
      text: c.title,
      box: calloutAnchorBox(c, stageAr),
      draggable: true,
      resizable: false,
      editableText: true,
      locked: false,
      hidden: hidden.has('callout'),
      data: { callout: c, index }
    });
  }

  if (plan?.subtitle && plan.burnCaptions !== false && Array.isArray(cues) && cues.length) {
    const cue = cues.find(q => time >= q.start && time < q.end) ?? null;
    if (cue) {
      const pos = plan.captionStyle?.position ?? 'bottom';
      layers.push({
        key: 'caption:active',
        kind: 'caption',
        level: 5,
        id: 'caption',
        label: `字幕 · ${cue.text.slice(0, 14)}${cue.text.length > 14 ? '…' : ''}`,
        text: cue.text,
        box: captionPositionBox(pos),
        draggable: true,
        resizable: false,
        editableText: true,
        locked: false,
        hidden: hidden.has('caption'),
        data: { cue, position: pos, captionStyle: plan.captionStyle ?? null }
      });
    }
  }

  return layers;
}

export function hitTestStageLayer(layers, nx, ny, { includeBase = true } = {}) {
  for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i];
    if (l.hidden) continue;
    if (l.kind === 'motion' && l.visibleAt && !l.visibleAt(nx,ny)) continue;
    if (!includeBase && (l.kind === 'clip' || l.kind === 'webMotion')) continue;
    const b = l.box;
    if (nx >= b.x && nx <= b.x + b.w && ny >= b.y && ny <= b.y + b.h) {
      return l;
    }
  }
  return null;
}

export function nearestAnchor(cx, cy) {
  if (cy >= 0.64) return 'lower_third';
  if (cy >= 0.36 && cx >= 0.25 && cx <= 0.75) return 'center_card';
  return cx < 0.5 ? 'top_left' : 'top_right';
}

export function nearestCaptionPosition(cy) {
  if (cy < 0.56) return 'center';
  if (cy < 0.75) return 'lower_third';
  return 'bottom';
}

export function layerQuickChips(layer) {
  const kind = layer?.kind ?? 'region';
  switch (kind) {
    case 'caption':
      return ['修改这句字幕文字', '字幕位置调低一点', '换荧光逐词样式', '同步修正字幕时间'];
    case 'callout':
      return ['精简弹卡标题文案', '换一个视觉配色', '移到画面左上角', '缩短弹卡停留时间'];
    case 'picture':
      return ['缩小配图并靠右上', '换成素材库里另一张图', '移除这段画中画配图'];
    case 'layer':
      return ['调低叠层透明度', '调整叠层大小和位置', '缩短叠层显示区间'];
    case 'webMotion':
      return ['修改标题与副标题文案', '换深色或浅色配色主题', '缩短片头时长'];
    case 'motion':
      return ['调整动效层出现时机', '改写动效层文案或样式', '移除这个动效层'];
    case 'backdrop':
      return ['换成素材库里的另一段背景', '调大绿幕抠像容差去掉绿边', '改用纯色背景', '取消这段绿幕抠像'];
    default:
      return ['抹除框选区域穿帮', '这里节奏偏慢切紧一点', '换更有张力的镜头', '这一段压低背景音乐'];
  }
}
