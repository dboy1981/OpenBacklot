import { msg, locale } from './i18n.js';
// The shelf never opens a project to get a thumbnail. Remember only the accepted media ID.
import { h, icon, preferences, moreMenu, when } from './dom.js';

const favoriteKey = id => 'openbacklot.favorite.' + id;
const stillKey = id => 'openbacklot.still.' + id;
export const isFavorite = id => preferences.getItem(favoriteKey(id)) === '1';
export function rememberStill(id, shots) {
  const frame = shots?.find(s => s.shotOptions?.firstFrame && s.uses?.first_frame?.accepted)?.uses.first_frame.accepted;
  if (frame) preferences.setItem(stillKey(id), frame);
  else preferences.removeItem(stillKey(id));
}

let layout = preferences.getItem('openbacklot.homeLayout') === 'list' ? 'list' : 'grid';
let query = '', favoritesOnly = false;
const posters = ['ridge', 'port', 'arcade', 'coast', 'eclipse', 'city'];
export function posterOf(seed) {
  if (/电车|列车|地铁|末班|夜班|车站|站台/.test(seed)) return 'city';
  if (/山|峰|雪|森林|牧/.test(seed)) return 'ridge';
  if (/海|岛|岸|潮|灯塔/.test(seed)) return 'coast';
  if (/星|宇宙|行星|银河/.test(seed)) return 'eclipse';
  let hash = 0;
  for (const c of seed) hash = (Math.imul(hash, 31) + c.codePointAt(0)) | 0;
  return posters[Math.abs(hash) % posters.length];
}

function cover(p) {
  const ns = 'http://www.w3.org/2000/svg';
  const art = document.createElementNS(ns, 'svg');
  art.setAttribute('viewBox', '0 0 480 240');
  art.setAttribute('preserveAspectRatio', 'xMidYMid slice');
  const scene = document.createElementNS(ns, 'use');
  scene.setAttribute('href', '/posters.svg#' + posterOf(p.title || p.projectId));
  art.append(scene);
  const still = p.available && preferences.getItem(stillKey(p.projectId));
  const image = still ? h('img', {
    src: '/api/projects/' + encodeURIComponent(p.projectId) + '/media/' + encodeURIComponent(still) + '/file',
    alt: '', loading: 'lazy', decoding: 'async', onerror: e => e.currentTarget.remove()
  }) : null;
  return h('span', { class: 'project-cover', 'aria-hidden': 'true' }, art, image);
}

function projectStatus(p) {
  if (!p.available) return [msg('目录离线'), 'bad'];
  return ({ running: [msg('拍摄中'), 'on'], paused: [msg('已暂停'), 'warn'], completed: [msg('已完成'), 'done'],
    cancelled: [msg('已取消'), ''] })[p.activePlan?.state] ?? [msg('筹备中'), ''];
}

function projectCard(p, { onTemplate, onMove, onDelete, onOpen, onFavorite }) {
  const id = encodeURIComponent(p.projectId);
  const [status, tone] = projectStatus(p);
  const last = p.lastActiveAt || p.opened;
  const time = last && new Date(last).toLocaleString(locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const board = '#/p/' + id + '/board/1';
  const link = (href, glyph, label) => h('a', { href, class: 'btn small' }, icon(glyph), label);
  const detail = p.available ? p.checkpointSummary || p.activePlan?.title : p.path;
  const favorite = h('button', { type: 'button', class: 'ui-ghost-btn favorite', onclick: () => {
    if (isFavorite(p.projectId)) preferences.removeItem(favoriteKey(p.projectId));
    else preferences.setItem(favoriteKey(p.projectId), '1');
    syncStar();
    onFavorite();
  } }, icon('star'));
  function syncStar() {
    const active = isFavorite(p.projectId);
    favorite.title = active ? msg('取消收藏') : msg('收藏作品');
    favorite.setAttribute('aria-label', favorite.title + ' · ' + p.title);
    favorite.setAttribute('aria-pressed', String(active));
  }
  syncStar();
  return h('article', { class: 'project-card' },
    h(p.available ? 'a' : 'div', { class: 'project-main', href: p.available ? board : null, title: p.available ? msg('进入分镜 · ') + p.title : p.path },
      cover(p), h('h3', { text: p.title })),
    h('div', { class: 'project-meta' },
      h('span', { class: 'project-state ' + tone }, h('i', { class: 'dot' }), status),
      time ? h('time', { datetime: last, title: when(last), text: time }) : null),
    detail ? h('p', { class: 'project-note', title: detail, text: detail }) : null,
    h('div', { class: 'project-tools' }, favorite, moreMenu([
      p.available ? link(board, 'board', msg('进入分镜')) : null,
      p.available ? link('#/p/' + id + '/plan', 'production', msg('制片进度')) : null,
      p.available ? link('#/studio/drama/' + id + '/1', 'studio', msg('视频 Studio')) : null,
      h('div', { class: 'project-location small muted', text: p.path }),
      p.available ? h('button', { text: msg('设为样板'), onclick: () => onTemplate(p) }) : null,
      p.available ? h('button', { text: msg('迁移位置'), onclick: () => onMove(p) }) : null,
      h('button', { class: 'danger', text: p.available ? msg('删除作品') : msg('从列表移除'), onclick: () => onDelete(p) })
    ], msg('作品操作 · ') + p.title)),
    h('div', { class: 'project-shortcuts' }, p.available ? [
      link('#/p/' + id + '/plan', 'production', msg('制片进度')), link('#/studio/drama/' + id + '/1', 'studio', msg('剪辑'))
    ] : h('button', { class: 'small', onclick: onOpen }, icon('folder'), msg('重新打开'))));
}

export function projectGallery(projects, actions) {
  if (!projects.length) return h('section', { class: 'project-empty' },
    h('h2', { text: msg('开始第一部短剧') }), h('p', { text: msg('写下故事灵感，或从下方样板开始。') }),
    h('a', { class: 'btn', href: '#/studio' }, icon('studio'), msg('打开视频 Studio')));
  const search = h('input', { type: 'search', 'aria-label': msg('筛选作品'), placeholder: msg('搜索片名'), value: query });
  const count = h('span', { class: 'home-count', 'aria-live': 'polite' });
  const group = h('div', { class: 'project-scope', role: 'group', 'aria-label': msg('筛选范围') },
    ...[msg('最近作品'), msg('已收藏')].map((label, i) => h('button', {
      type: 'button', onclick: () => { favoritesOnly = Boolean(i); filter(); }
    }, label)));
  const list = h('div', { class: 'project-grid', 'data-layout': layout },
    projects.map(p => projectCard(p, { ...actions, onFavorite: () => {
      actions.onFavorite();
      filter();
      if (favoritesOnly) group.children[1].focus({ preventScroll: true });
    } })));
  const emptyText = h('span');
  const empty = h('div', { class: 'empty no-match' }, emptyText,
    h('button', { class: 'link', text: msg('显示全部'), onclick: () => {
      favoritesOnly = false; search.value = ''; filter(); search.focus();
    } }));
  function filter() {
    query = search.value;
    const term = query.trim().toLocaleLowerCase();
    let visible = 0;
    projects.forEach((p, i) => {
      const show = (!favoritesOnly || isFavorite(p.projectId)) && p.title.toLocaleLowerCase().includes(term);
      list.children[i].hidden = !show;
      if (show) visible++;
    });
    [...group.children].forEach((btn, i) => btn.setAttribute('aria-pressed', String(Boolean(i) === favoritesOnly)));
    group.children[Number(favoritesOnly)].append(count);
    count.textContent = String(visible);
    list.hidden = !visible;
    empty.hidden = Boolean(visible);
    emptyText.textContent = !term && favoritesOnly ? msg('点击作品旁的星标即可收藏') : msg('没有匹配的作品');
  }
  const views = h('div', { class: 'view-seg home-layout', role: 'group', 'aria-label': msg('作品布局') },
    [['grid', msg('卡片视图')], ['list', msg('列表视图')]].map(([value, label]) => h('button', {
      type: 'button', 'aria-label': label, title: label, 'aria-pressed': String(layout === value),
      onclick: e => {
        layout = value;
        preferences.setItem('openbacklot.homeLayout', value);
        list.dataset.layout = value;
        for (const btn of views.children) btn.setAttribute('aria-pressed', String(btn === e.currentTarget));
      }
    }, icon(value))));
  search.addEventListener('input', filter);
  filter();
  return h('section', { class: 'home-section' },
    h('div', { class: 'home-section-head' }, group,
      h('div', { class: 'home-tools' }, h('label', { class: 'project-search' }, icon('search'), search), views)),
    list, empty);
}
