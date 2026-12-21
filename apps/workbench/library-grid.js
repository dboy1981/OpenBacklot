// The card grid of the global library page.
import { msg } from './i18n.js';
import { h } from './dom.js';

export const LIBRARY_BATCH = 24;

/**
 * A grid that shows its first cards at once and adds the rest as the reader nears the end.
 * Cards are only built when shown, so a large library does not create hundreds of players up front.
 */
export function libraryGrid(makers, initial, onShown) {
  const grid = h('div', { class: 'library-grid' });
  if (makers.length <= LIBRARY_BATCH) {
    grid.append(...makers.map(make => make()));
    return grid;
  }
  const status = h('span', { class: 'muted small' });
  const sentinel = h('div', { class: 'library-more-sentinel', 'aria-hidden': 'true' });
  const moreBtn = h('button', { type: 'button', class: 'small', text: msg('加载更多'), onclick: () => grow() });
  const more = h('div', { class: 'library-more' }, sentinel, status, moreBtn);
  let shown = 0, watch = null;
  const grow = (upTo = shown + LIBRARY_BATCH) => {
    const end = Math.min(makers.length, upTo);
    grid.append(...makers.slice(shown, end).map(make => make()));
    shown = end;
    onShown(shown);
    status.textContent = msg`已显示 ${shown} / ${makers.length}`;
    if (shown >= makers.length) {
      watch?.disconnect();
      sentinel.remove();
      moreBtn.remove();
    } else if (watch) {
      // Observing again reports the current state, so a tall window keeps filling until the end is off screen.
      watch.unobserve(sentinel);
      watch.observe(sentinel);
    }
  };
  if (typeof IntersectionObserver === 'function') {
    watch = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) grow(); });
  }
  grow(Math.max(LIBRARY_BATCH, initial));
  return h('div', { class: 'library-list' }, grid, more);
}
