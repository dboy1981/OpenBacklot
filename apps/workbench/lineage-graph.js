// Zero-dependency native SVG asset-to-shot lineage graph viewer (strict CSP, no inline styles).
import { h, api, showError } from './dom.js';
import { msg } from './i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
function setChildren(el, ...nodes) {
  const flat = nodes.flat().filter(Boolean);
  if (typeof el.replaceChildren === 'function') { el.replaceChildren(...flat); return; }
  el.textContent = '';
  if (typeof el.append === 'function') el.append(...flat);
  else if (typeof el.appendChild === 'function') for (const n of flat) el.appendChild(n);
}
function svgEl(tag, attrs = {}, text = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) el.setAttribute(k, String(v));
  }
  if (text != null) el.textContent = text;
  return el;
}

export function lineageGraphPanel({ projectId, episode = 1, onSelectShot = null } = {}) {
  const wrap = h('section', { class: 'card flat stack ob-lineage-panel', 'data-ob-guide': 'lineage-graph' });
  let graph = null;
  let selectedId = null;

  const paint = () => {
    if (!graph) {
      setChildren(wrap,
        h('h2', { text: msg('资产血缘与镜头依赖图') }),
        h('p', { class: 'muted small', text: msg('正在加载资产与分镜连线…') })
      );
      return;
    }
    const assets = graph.nodes.filter(n => n.layer === 0);
    const shots = graph.nodes.filter(n => n.layer === 1);
    const colW = 240;
    const rowH = 56;
    const padX = 24;
    const padY = 24;
    const width = Math.max(620, padX * 2 + colW * 2 + 120);
    const height = Math.max(220, padY * 2 + Math.max(assets.length, shots.length, 1) * rowH);

    const pos = new Map();
    assets.forEach((n, i) => pos.set(n.id, { x: padX, y: padY + i * rowH, w: colW, h: 42 }));
    shots.forEach((n, i) => pos.set(n.id, { x: padX + colW + 120, y: padY + i * rowH, w: colW, h: 42 }));

    const activeIds = new Set();
    if (selectedId) {
      activeIds.add(selectedId);
      for (const t of graph.impactMap[selectedId] ?? []) activeIds.add(t);
      for (const e of graph.edges) {
        if (e.to === selectedId) activeIds.add(e.from);
      }
    }

    const svg = svgEl('svg', {
      class: 'ob-lineage-svg',
      viewBox: `0 0 ${width} ${height}`,
      role: 'img',
      'aria-label': msg('资产血缘与镜头依赖图')
    });

    // Draw cubic edges
    for (const e of graph.edges) {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) continue;
      const isSameCol = a.x === b.x;
      const x1 = isSameCol ? a.x + a.w : a.x + a.w;
      const y1 = a.y + a.h / 2;
      const x2 = isSameCol ? b.x + b.w : b.x;
      const y2 = b.y + b.h / 2;
      const d = isSameCol
        ? `M ${x1} ${y1} C ${x1 + 48} ${y1}, ${x2 + 48} ${y2}, ${x2} ${y2}`
        : `M ${x1} ${y1} C ${x1 + 56} ${y1}, ${x2 - 56} ${y2}, ${x2} ${y2}`;
      const highlighted = selectedId && (e.from === selectedId || e.to === selectedId);
      svg.appendChild(svgEl('path', {
        d,
        class: `ob-lineage-edge rel-${e.relation}` + (highlighted ? ' is-active' : (selectedId ? ' is-dim' : ''))
      }));
    }

    // Draw nodes
    for (const n of graph.nodes) {
      const box = pos.get(n.id);
      if (!box) continue;
      const isSelected = selectedId === n.id;
      const isRelated = activeIds.has(n.id);
      const cls = `ob-lineage-node kind-${n.kind}` +
        (n.ready || n.videoReady ? ' is-ready' : '') +
        (isSelected ? ' is-selected' : (selectedId && !isRelated ? ' is-dim' : ''));
      const g = svgEl('g', { class: cls, tabindex: '0', role: 'button', 'aria-label': n.label });
      g.appendChild(svgEl('rect', { x: box.x, y: box.y, width: box.w, height: box.h, rx: 8, ry: 8 }));
      const label = n.label.length > 22 ? n.label.slice(0, 21) + '…' : n.label;
      g.appendChild(svgEl('text', { x: box.x + 12, y: box.y + 18, class: 'ob-lineage-title' }, label));
      const sub = n.kind === 'asset'
        ? (n.ready ? msg('已定妆/已就绪') : msg('待生成参考图'))
        : (n.videoReady ? msg`已采纳视频 · ${n.takeCount} 版` : (n.firstFrameReady ? msg('首帧已就绪') : msg('待生成首帧')));
      g.appendChild(svgEl('text', { x: box.x + 12, y: box.y + 34, class: 'ob-lineage-sub' }, sub));
      const activate = () => {
        selectedId = selectedId === n.id ? null : n.id;
        paint();
        if (n.kind === 'shot' && onSelectShot) onSelectShot(n);
      };
      g.addEventListener('click', activate);
      g.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); activate(); } });
      svg.appendChild(g);
    }

    const impacted = selectedId ? (graph.impactMap[selectedId] ?? []) : [];
    const statusLine = selectedId
      ? msg`已选中节点：影响 ${impacted.length} 个下游节点`
      : msg`共 ${graph.summary.assetCount} 个资产、${graph.summary.shotCount} 个镜头、${graph.summary.edgeCount} 条依赖连线；点击任意节点查看影响范围`;

    setChildren(wrap,
      h('div', { class: 'row between' },
        h('h2', { text: msg`第 ${graph.episode} 集 · 资产血缘与镜头依赖图` }),
        selectedId ? h('button', { type: 'button', class: 'small', text: msg('清除高亮'), onclick: () => { selectedId = null; paint(); } }) : null),
      h('p', { class: 'muted small', text: statusLine }),
      h('div', { class: 'ob-lineage-scroll' }, svg)
    );
  };

  paint();
  api(`/projects/${encodeURIComponent(projectId)}/episodes/${episode}/lineage-graph`)
    .then(res => { graph = res; paint(); })
    .catch(err => {
      showError(err);
      setChildren(wrap, h('h2', { text: msg('资产血缘与镜头依赖图') }), h('p', { class: 'muted small', text: msg('暂时无法加载依赖图。') }));
    });
  return wrap;
}
