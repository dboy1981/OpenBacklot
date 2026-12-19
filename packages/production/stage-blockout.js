// Zero-GPU declarative 3D white-box blockout compiler & multi-angle SVG renderer (zero dependencies).
import fs from 'node:fs';
import path from 'node:path';
import { ProjectError } from '../project/index.js';

export const BLOCKOUT_MATERIAL_SLOTS = Object.freeze({
  primary: Object.freeze({ label: '主结构', fill: '#4b5563', stroke: '#1f2937', opacity: 0.92 }),
  secondary: Object.freeze({ label: '地面/基座', fill: '#9ca3af', stroke: '#4b5563', opacity: 0.90 }),
  trim: Object.freeze({ label: '框架/梁柱', fill: '#334155', stroke: '#0f172a', opacity: 0.95 }),
  accent: Object.freeze({ label: '焦点道具', fill: '#f59e0b', stroke: '#92400e', opacity: 0.95 }),
  emissive: Object.freeze({ label: '发光体/霓虹', fill: '#22d3ee', stroke: '#0891b2', opacity: 0.96 }),
  glass: Object.freeze({ label: '玻璃/窗洞', fill: '#7dd3fc', stroke: '#0284c7', opacity: 0.45 })
});

const ALLOWED_KINDS = new Set(['box', 'wall', 'cylinder', 'prop', 'opening']);
const ALLOWED_VIEWS = new Set(['front', 'back', 'left', 'right', 'top', 'iso']);
const SAFE_SLUG = /^[a-z0-9][a-z0-9_-]{0,60}$/i;

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Validate and normalize a declarative 3D blockout spec into boxes + OpenBacklot stage props. */
export function compileDeclarativeBlockout({ name = 'scene-blockout', unit = 'm', primitives = [] } = {}) {
  if (!Array.isArray(primitives) || !primitives.length) {
    throw new ProjectError('INVALID', 'primitives 须为非空数组（支持 box / wall / cylinder / prop / opening）');
  }
  const cleanName = String(name || 'scene-blockout').trim().slice(0, 64);
  const slug = cleanName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'blockout';
  const scale = unit === 'mm' ? 0.001 : 1;

  const normalized = primitives.map((p, idx) => {
    const kind = ALLOWED_KINDS.has(p?.kind) ? p.kind : 'box';
    const slot = Object.hasOwn(BLOCKOUT_MATERIAL_SLOTS, p?.slot) ? p.slot : (kind === 'opening' ? 'glass' : 'primary');
    const at = Array.isArray(p?.at) ? p.at : [num(p?.x), num(p?.y), num(p?.z)];
    const size = Array.isArray(p?.size) ? p.size : [num(p?.w, 1), num(p?.d, 1), num(p?.h, 1)];
    const x = num(at[0]) * scale;
    const y = num(at[1]) * scale;
    const z = num(at[2]) * scale;
    const w = Math.max(0.05, Math.abs(num(size[0], 1)) * scale);
    const d = Math.max(0.05, Math.abs(num(size[1], 1)) * scale);
    const h = Math.max(0.05, Math.abs(num(size[2], 1)) * scale);
    return {
      id: String(p?.id || `part-${idx + 1}`),
      label: String(p?.label || `${kind}-${idx + 1}`),
      kind,
      slot,
      at: [x, y, z],
      size: [w, d, h],
      rotZ: num(p?.rotZ, 0)
    };
  });

  // Compute axis-aligned bounding box
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const item of normalized) {
    const [x, y, z] = item.at;
    const [w, d, h] = item.size;
    minX = Math.min(minX, x - w / 2); maxX = Math.max(maxX, x + w / 2);
    minY = Math.min(minY, y - d / 2); maxY = Math.max(maxY, y + d / 2);
    minZ = Math.min(minZ, z - h / 2); maxZ = Math.max(maxZ, z + h / 2);
  }

  // Compatible with stage-editor.js prop boxes
  const stageProps = normalized.map(item => ({
    id: item.id,
    label: item.label,
    archetype: item.kind,
    materialSlot: item.slot,
    position: { x: item.at[0], y: item.at[1], z: item.at[2] },
    dimensions: { w: item.size[0], d: item.size[1], h: item.size[2] },
    yawDeg: item.rotZ
  }));

  return {
    schemaVersion: 1,
    name: cleanName,
    slug: SAFE_SLUG.test(slug) ? slug : 'blockout',
    unit: 'm',
    primitives: normalized,
    stageProps,
    bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
  };
}

function projectPoint([x, y, z], view) {
  switch (view) {
    case 'front': return { u: x, v: -z, depth: y };
    case 'back': return { u: -x, v: -z, depth: -y };
    case 'left': return { u: -y, v: -z, depth: -x };
    case 'right': return { u: y, v: -z, depth: x };
    case 'top': return { u: x, v: -y, depth: z };
    case 'iso':
    default: {
      const cos30 = 0.8660254;
      const sin30 = 0.5;
      return {
        u: (x - y) * cos30,
        v: (x + y) * sin30 - z,
        depth: x + y - z * 0.25
      };
    }
  }
}

function boxCorners([x, y, z], [w, d, h]) {
  const hw = w / 2, hd = d / 2, hh = h / 2;
  return [
    [x - hw, y - hd, z - hh], [x + hw, y - hd, z - hh],
    [x + hw, y + hd, z - hh], [x - hw, y + hd, z - hh],
    [x - hw, y - hd, z + hh], [x + hw, y - hd, z + hh],
    [x + hw, y + hd, z + hh], [x - hw, y + hd, z + hh]
  ];
}

const BOX_FACES = [
  [0, 1, 2, 3], // bottom
  [4, 5, 6, 7], // top
  [0, 1, 5, 4], // front
  [2, 3, 7, 6], // back
  [1, 2, 6, 5], // right
  [3, 0, 4, 7]  // left
];

function renderSingleViewSvg(blockout, view, { width = 560, height = 380 } = {}) {
  const allPts = [];
  const polys = [];

  for (const item of blockout.primitives) {
    const corners = boxCorners(item.at, item.size).map(c => projectPoint(c, view));
    allPts.push(...corners);
    const mat = BLOCKOUT_MATERIAL_SLOTS[item.slot] ?? BLOCKOUT_MATERIAL_SLOTS.primary;
    for (const face of BOX_FACES) {
      const pts = face.map(i => corners[i]);
      const avgDepth = pts.reduce((acc, p) => acc + p.depth, 0) / pts.length;
      polys.push({ pts, depth: avgDepth, mat, label: item.label });
    }
  }

  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const p of allPts) {
    minU = Math.min(minU, p.u); maxU = Math.max(maxU, p.u);
    minV = Math.min(minV, p.v); maxV = Math.max(maxV, p.v);
  }
  const spanU = Math.max(0.5, maxU - minU);
  const spanV = Math.max(0.5, maxV - minV);
  const pad = 44;
  const scale = Math.min((width - pad * 2) / spanU, (height - pad * 2 - 24) / spanV);
  const cx = (minU + maxU) / 2;
  const cy = (minV + maxV) / 2;
  const mapX = u => Math.round((width / 2 + (u - cx) * scale) * 10) / 10;
  const mapY = v => Math.round(((height + 16) / 2 + (v - cy) * scale) * 10) / 10;

  // Painter's algorithm: far to near
  polys.sort((a, b) => a.depth - b.depth);

  const body = polys.map(poly => {
    const ptsAttr = poly.pts.map(p => `${mapX(p.u)},${mapY(p.v)}`).join(' ');
    return `<polygon points="${ptsAttr}" fill="${poly.mat.fill}" fill-opacity="${poly.mat.opacity}" stroke="${poly.mat.stroke}" stroke-width="1.2" stroke-linejoin="round"/>`;
  }).join('\n  ');

  const title = `${blockout.name} · ${view.toUpperCase()}`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `  <rect width="${width}" height="${height}" fill="#0f172a"/>`,
    `  <text x="16" y="24" fill="#e2e8f0" font-family="ui-monospace, monospace" font-size="13">${escapeXml(title)}</text>`,
    `  ${body}`,
    `</svg>`
  ].join('\n');
}

/** Render multi-angle white-box SVGs + a 2x2 quad contact sheet into project .openbacklot/blockouts/<slug>/. */
export function generateProjectBlockout(project, spec, { views = ['front', 'left', 'top', 'iso'] } = {}) {
  const blockout = compileDeclarativeBlockout(spec);
  const cleanViews = (Array.isArray(views) && views.length ? views : ['front', 'left', 'top', 'iso'])
    .map(v => String(v).toLowerCase())
    .filter(v => ALLOWED_VIEWS.has(v));
  const targetViews = cleanViews.length ? cleanViews : ['front', 'left', 'top', 'iso'];

  const outDir = path.join(project.root, '.openbacklot', 'blockouts', blockout.slug);
  fs.mkdirSync(outDir, { recursive: true });
  const specPath = path.join(outDir, 'blockout.json');
  fs.writeFileSync(specPath, JSON.stringify(blockout, null, 2) + '\n');

  const rendered = {};
  for (const view of targetViews) {
    const svg = renderSingleViewSvg(blockout, view);
    const file = path.join(outDir, `${view}.svg`);
    fs.writeFileSync(file, svg);
    rendered[view] = file;
  }

  return {
    name: blockout.name,
    slug: blockout.slug,
    specPath,
    views: rendered,
    primitiveCount: blockout.primitives.length,
    stageProps: blockout.stageProps,
    bounds: blockout.bounds
  };
}
