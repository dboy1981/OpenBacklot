import { h, icon, preferences } from './dom.js';
import { msg } from './i18n.js';

// Tabs are rebuilt with their editor. Put keyboard focus back on the new tab,
// without scrolling the entire page when the layout is stacked.
export function studioTabs(root, side, active, options, select) {
  const tabs = h('div', { class: 'vs-tabs', role: 'tablist', 'aria-label': side === 'left' ? msg('素材栏') : msg('检查器') });
  const activate = id => {
    if (id === active) return;
    select(id);
    root.querySelector('.vs-' + side + '-pane [aria-selected="true"]')?.focus({ preventScroll: true });
  };
  options.forEach(([id, label, glyph, title = label, count], index) => {
    tabs.append(h('button', {
      type: 'button', role: 'tab', title, 'aria-label': title, 'aria-selected': String(active === id),
      tabIndex: active === id ? 0 : -1, class: 'vs-tab' + (active === id ? ' is-active' : ''),
      onclick: () => activate(id),
      onkeydown: event => {
        const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: options.length - 1 }[event.key];
        if (next == null) return;
        event.preventDefault();
        event.stopPropagation();
        activate(options[(next + options.length) % options.length][0]);
      }
    }, glyph ? icon(glyph) : null, h('span', { text: label }),
    count ? h('small', { class: 'vs-tab-count', text: String(count) }) : null));
  });
  return tabs;
}

// A pane resize only changes layout. CSS caps both sides so the preview keeps
// its share when the same browser is later opened on a smaller screen.
export function studioPane(side, label, tabs, body) {
  const pane = h('aside', { class: 'vs-' + side + '-pane', 'aria-label': label }, tabs, body);
  const key = 'openbacklot.studioWidth.' + side;
  const direction = side === 'left' ? 1 : -1;
  const saved = Number(preferences.getItem(key));
  const setWidth = width => pane.style.setProperty('--pane-width', Math.round(width) + 'px');
  if (saved > 0 && Number.isFinite(saved)) setWidth(saved);
  const reset = () => {
    pane.style.removeProperty('--pane-width');
    preferences.removeItem(key);
  };
  const save = () => preferences.setItem(key, String(pane.offsetWidth));
  const title = msg('拖动调整宽度，双击还原');
  let drag = null;
  const grip = h('div', {
    class: 'vs-pane-grip', role: 'separator', tabIndex: 0, title,
    'aria-orientation': 'vertical', 'aria-label': label + ' · ' + title,
    'aria-valuemin': 228, 'aria-valuemax': 440,
    onpointerdown: e => {
      if (e.button !== 0 || !e.isPrimary) return;
      grip.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, width: pane.offsetWidth };
    },
    onpointermove: e => {
      if (drag && grip.hasPointerCapture(e.pointerId)) {
        setWidth(drag.width + direction * (e.clientX - drag.x));
      }
    },
    onlostpointercapture: () => {
      if (drag && pane.isConnected && pane.offsetWidth !== drag.width) save();
      drag = null;
    },
    ondblclick: reset,
    onkeydown: e => {
      if (!['ArrowLeft', 'ArrowRight', 'Enter'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Enter') return reset();
      setWidth(pane.offsetWidth + direction * (e.key === 'ArrowRight' ? 16 : -16));
      save();
    }
  });
  new ResizeObserver(() => {
    if (!pane.offsetWidth || !grip.offsetWidth) return;
    const host = pane.closest('.vs-body') || pane.parentElement;
    grip.setAttribute('aria-valuenow', String(pane.offsetWidth));
    grip.setAttribute('aria-valuemax', String(Math.min(440, Math.round((host?.clientWidth || pane.offsetWidth) * 0.31))));
  }).observe(pane);
  pane.append(grip);
  return pane;
}

// Remember each section independently for this editing session, including when
// a patch, a new selection or a render-status refresh replaces the inspector.
export function inspectorGroups() {
  const expanded = new Map();
  function group(id, title, glyph, defaultOpen, ...fields) {
    const detail = h('details', {
      class: 'vs-group', 'data-group': id, open: expanded.get(id) ?? defaultOpen,
      ontoggle: () => { if (detail.isConnected) expanded.set(id, detail.open); }
    }, h('summary', {}, icon(glyph), h('span', { text: title }), icon('chevron')),
    h('div', { class: 'vs-group-body' }, fields));
    return detail;
  }
  group.expand = id => expanded.set(id, true);
  return group;
}

// Only materialize a video thumbnail once its card actually enters the pane.
// The timeline owns the strip and its cache, including browser decoding fallback.
export function libraryThumbnails(pane) {
  const loaders = new WeakMap();
  const observer = new IntersectionObserver(entries => {
    for (const { target: slot, isIntersecting } of entries) {
      if (!isIntersecting || !slot.isConnected) continue;
      observer.unobserve(slot);
      const target = slot.firstChild;
      const load = loaders.get(target);
      const paint = () => {
        if (!target.isConnected || !target.hidden) return;
        const strip = load(paint);
        if (!strip?.img || !strip.readyCount) return;
        const { img, count } = strip;
        target.width = img.width / count;
        target.height = img.height;
        target.getContext('2d').drawImage(img, 0, 0);
        target.hidden = false;
      };
      paint();
    }
  }, { root: pane, rootMargin: '60px' });
  return load => {
    const canvas = h('canvas', { hidden: true, 'aria-hidden': 'true' });
    const slot = h('span', { class: 'vs-filmstill' }, canvas);
    loaders.set(canvas, load);
    observer.observe(slot);
    return slot;
  };
}

// Keep search and view changes local to the browser. Neither action should
// rebuild the stage, interrupt playback or discard unsaved form fields.
export function studioLibrary(key, placeholder) {
  const viewKey = 'openbacklot.studioLibrary.' + key;
  let query = '', grid = preferences.getItem(viewKey) !== 'list';
  return (pane, cards, { actions, filters, count, emptyLabel } = {}) => {
    const list = h('div', { class: 'vs-asset-list vs-library-list' }, cards);
    const empty = h('p', { class: 'vs-library-empty vs-pane-empty muted', role: 'status', text: !cards.length && emptyLabel ? emptyLabel : msg('没有匹配的结果') });
    const input = h('input', {
      type: 'search', class: 'vs-library-search', value: query, placeholder, 'aria-label': placeholder,
      oninput: () => { query = input.value; filter(); pane.scrollTop = 0; }
    });
    const view = h('button', {
      type: 'button', class: 'vs-icon-btn vs-library-view',
      onclick: () => {
        grid = !grid;
        preferences.setItem(viewKey, grid ? 'grid' : 'list');
        updateView();
        pane.scrollTop = 0;
      }
    });
    const updateView = () => {
      list.classList.toggle('is-grid', grid);
      view.title = grid ? msg('列表视图') : msg('网格视图');
      view.setAttribute('aria-label', view.title);
      view.replaceChildren(icon(grid ? 'list' : 'grid'));
    };
    const filter = () => {
      const q = query.trim().toLocaleLowerCase();
      let matched = 0;
      for (const card of cards) {
        card.hidden = Boolean(q) && !card.dataset.search.toLocaleLowerCase().includes(q);
        if (!card.hidden) matched++;
      }
      empty.hidden = matched > 0;
      list.hidden = matched === 0;
    };
    updateView();
    filter();
    pane.classList.add('vs-library');
    pane.append(h('div', { class: 'vs-library-tools' },
      actions, h('div', { class: 'vs-library-bar' }, h('label', { class: 'vs-library-box' }, icon('search'), input), count, view), filters
    ), list, empty);
  };
}
