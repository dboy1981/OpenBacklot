import { msg, locale } from './i18n.js';
// The shelf never opens a project to get a thumbnail. Remember only the accepted media ID.
import { h, icon, preferences, moreMenu, when, USE_LABEL, PLAN_STATE, RENDER_STATE } from './dom.js';
import { openPublishDialog } from './publish-panel.js';

const favoriteKey = id => 'openbacklot.favorite.' + id;
const stillKey = id => 'openbacklot.still.' + id;
export const isFavorite = id => preferences.getItem(favoriteKey(id)) === '1';
export function rememberStill(id, shots) {
  const frame = shots?.find(s => s.shotOptions?.firstFrame && s.uses?.first_frame?.accepted)?.uses.first_frame.accepted;
  if (frame) preferences.setItem(stillKey(id), frame);
  else preferences.removeItem(stillKey(id));
}

let layout = preferences.getItem('openbacklot.homeLayout') === 'list' ? 'list' : 'grid';
let query = '', activeFilter = 'all';

export function projectCategory(p) {
  if (p?.mode !== 'edit') return p?.specialty === 'comic' ? 'comic' : 'drama';
  if (p.specialty === 'mv') return 'mv';
  if (p.specialty === 'ad') return 'ad';
  if (p.specialty === 'oral') return 'oral';
  return 'edit';
}

function categoryMeta(cat, tpl) {
  if (cat === 'mv' && tpl === 'gaming_montage') return { label: msg('游戏高光 · MV'), tone: 'on' };
  if (cat === 'ad' && tpl === 'ecommerce') return { label: msg('电商种草 · 买量'), tone: 'warn' };
  if (cat === 'edit' && tpl === 'vlog') return { label: msg('Vlog 剪辑'), tone: 'done' };
  if (cat === 'edit' && tpl === 'trailer') return { label: msg('预告片 · 剪辑'), tone: 'done' };
  return ({
    drama: { label: msg('短剧'), tone: '' },
    comic: { label: msg('漫剧'), tone: 'on' },
    mv: { label: msg('音乐 MV'), tone: 'on' },
    ad: { label: msg('买量广告'), tone: 'warn' },
    oral: { label: msg('口播'), tone: 'done' },
    edit: { label: msg('自由剪辑'), tone: 'done' }
  })[cat] || { label: msg('短剧'), tone: '' };
}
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

// The gallery also shows checkpoints saved by older versions, before the
// workspace index recorded their source. Match full service-generated formats
// only. Custom handoff notes, names, IDs and unknown messages remain verbatim.
export function checkpointText({ checkpointSummary: text, checkpointSource: source, activePlan }) {
  if (!text || source === 'manage_project:set_checkpoint') return text;
  const shot = (episode, seq) => msg`第 ${episode} 集 · 第 ${seq} 镜`;
  let m = text.match(/^(?:素材|第 (\d+) 集 · 第 (\d+) 镜)审片：(pass|fail|pending|recorded)$/);
  if (m) {
    const outcome = { pass: msg('通过'), fail: msg('不通过'), pending: msg('待审核'), recorded: msg('已记录') }[m[3]];
    return m[1] ? msg`${shot(m[1], m[2])}审片：${outcome}` : msg`素材审片：${outcome}`;
  }
  m = text.match(/^(已退回|已取消采纳|已采纳) (素材|文稿)（([^（）]+)）$/);
  if (m) return msg`${m[2] === '素材' ? msg('素材') : msg('文档')} · ${msg(m[1])}（${m[3]}）`;
  m = text.match(/^(素材已交回|任务已交回并自动采纳|任务已交回待审核)（([^（）]*)）$/);
  if (m) return [msg(m[1]), m[2]].filter(Boolean).join(' · ');
  m = text.match(/^第 (\d+) 集 · 合成(running|done|failed|interrupted|queued)$/);
  if (m) return msg`第 ${m[1]} 集` + ' · ' + (RENDER_STATE[m[2]]?.[0] ?? msg('排队中'));
  m = text.match(/^第 (\d+) 集分镜局部修订（(patch|batch_patch|prompt|expression|create|delete|reorder)）$/);
  if (m) return msg`第 ${m[1]} 集分镜局部修订（${m[2]}）`;
  if (text === '第 1 集单镜试拍的四份草稿已保存') return msg(text);
  m = text.match(/^(导演设定|大纲|设定库|剧本|剧情状态|场面调度|分镜|original)(?: 第 (\d+) 集)?(已保存并生效|已保存待审核)$/);
  if (m) return [m[2] && msg`第 ${m[2]} 集`, m[1] === 'original' ? msg('原稿') : msg(m[1]), msg(m[3])].filter(Boolean).join(' · ');
  m = text.match(/^正在编写(导演设定|大纲|设定库|剧本|剧情状态|场面调度|分镜|分镜（旧格式 Markdown）)(?:（第 (\d+) 集）)?$/);
  if (m) return [m[2] && msg`第 ${m[2]} 集`, msg`正在编写${msg(m[1])}`].filter(Boolean).join(' · ');
  m = text.match(/^(?:第 (\d+) 集 · 第 (\d+) 镜(?: (first_frame|last_frame|video|voice|portrait|sheet|voice_sample))?|设定「(.+)」|生成任务) ?(已准备生成|已交回待审片|已预留待下单|生成失败待重试|已释放预留|已下单待查回|结果未知待核对)(?:（(.*)）)?$/);
  if (m) {
    const item = m[1] ? shot(m[1], m[2]) : m[4] ? msg`设定「${m[4]}」` : msg('生成任务');
    return [item, USE_LABEL[m[3]], msg(m[5]), m[6] === '未记单号' ? msg('未记单号') : m[6]].filter(Boolean).join(' · ');
  }
  m = text.match(/^制作计划「(.+)」：(.+)$/s);
  if (m) {
    const state = PLAN_STATE[m[2]]?.[0] ?? (activePlan?.title === m[1] ? PLAN_STATE[activePlan.state]?.[0] : null);
    const summary = ['计划已完成', '已暂停', '已取消', '等待前置步骤完成', '草稿：等你在工作台确认并设定上限后开始', '草稿：等你在工作台确认额度后开始'].includes(m[2])
      ? msg(m[2]) : state || m[2];
    return [msg('制作计划'), m[1], summary].join(' · ');
  }
  return text;
}

function projectCard(p, { onTemplate, onExportPack, onMove, onDelete, onOpen, onFavorite }) {
  const id = encodeURIComponent(p.projectId);
  const cat = projectCategory(p);
  const isStudioOnly = p.mode === 'edit';
  const catInfo = categoryMeta(cat, p.template);
  const [status, tone] = isStudioOnly ? [catInfo.label, catInfo.tone] : projectStatus(p);
  const last = p.lastActiveAt || p.opened;
  const time = last && new Date(last).toLocaleString(locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const primaryHref = isStudioOnly ? ('#/studio/edit/' + id) : ('#/p/' + id + '/board/1');
  const link = (href, glyph, label) => h('a', { href, class: 'btn small' }, icon(glyph), label);
  const detail = p.available ? checkpointText(p) || p.activePlan?.title : p.path;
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
    h(p.available ? 'a' : 'div', { class: 'project-main', href: p.available ? primaryHref : null, title: p.available ? (isStudioOnly ? msg('进入视频 Studio · ') : msg('进入分镜 · ')) + p.title : p.path },
      cover(p), h('h3', { text: p.title })),
    h('div', { class: 'project-meta' },
      h('span', { class: 'project-state ' + tone }, h('i', { class: 'dot' }), status),
      !isStudioOnly ? h('span', { class: 'badge', text: catInfo.label }) : null,
      time ? h('time', { datetime: last, title: when(last), text: time }) : null),
    detail ? h('p', { class: 'project-note', title: detail, text: detail }) : null,
    h('div', { class: 'project-tools' }, favorite, moreMenu([
      p.available && !isStudioOnly ? link(primaryHref, 'board', msg('进入分镜')) : null,
      p.available && !isStudioOnly ? link('#/p/' + id + '/plan', 'production', msg('制片进度')) : null,
      p.available ? link(isStudioOnly ? primaryHref : '#/studio/drama/' + id + '/1', 'studio', msg('视频 Studio')) : null,
      p.available ? h('button', { type: 'button', text: msg('多平台发布'), onclick: () => openPublishDialog({ projectId: p.projectId, episode: 1 }) }) : null,
      h('div', { class: 'project-location small muted', text: p.path }),
      p.available && !isStudioOnly ? h('button', { text: msg('设为样板'), onclick: () => onTemplate(p) }) : null,
      p.available && !isStudioOnly && onExportPack ? h('button', { text: msg('导出工程包'), onclick: () => onExportPack(p) }) : null,
      p.available ? h('button', { text: msg('迁移位置'), onclick: () => onMove(p) }) : null,
      h('button', { class: 'danger', text: p.available ? msg('删除作品') : msg('从列表移除'), onclick: () => onDelete(p) })
    ], msg('作品操作 · ') + p.title)),
    h('div', { class: 'project-shortcuts' }, p.available ? (isStudioOnly ? [
      link(primaryHref, 'studio', cat === 'mv' ? msg('打开 MV 工坊') : cat === 'ad' ? msg('打开买量工坊') : cat === 'oral' ? msg('打开口播精剪') : msg('进入剪辑')),
      h('button', { type: 'button', class: 'btn small', onclick: () => openPublishDialog({ projectId: p.projectId }) }, icon('upload'), msg('发布'))
    ] : [
      link('#/p/' + id + '/plan', 'production', msg('制片进度')), link('#/studio/drama/' + id + '/1', 'studio', msg('剪辑'))
    ]) : h('button', { class: 'small', onclick: onOpen }, icon('folder'), msg('重新打开'))));
}

export function projectGallery(projects, actions) {
  if (!projects.length) return h('section', { class: 'project-empty' },
    h('h2', { text: msg('开始第一部作品') }), h('p', { text: msg('可以创作短剧、漫剧，或直接新建音乐 MV、买量广告、口播与自由剪辑工程。') }),
    h('a', { class: 'btn', href: '#/studio' }, icon('studio'), msg('打开视频 Studio')));
  const search = h('input', { type: 'search', 'aria-label': msg('筛选作品'), placeholder: msg('搜索片名'), value: query });
  const filterDefs = [
    ['all', msg('全部')],
    ['drama', msg('短剧')],
    ['comic', msg('漫剧')],
    ['mv', msg('音乐 MV')],
    ['ad', msg('买量广告')],
    ['oral', msg('口播')],
    ['edit', msg('自由剪辑')],
    ['fav', msg('已收藏')]
  ];
  const countEls = new Map();
  const group = h('div', { class: 'project-scope', role: 'group', 'aria-label': msg('筛选范围') },
    ...filterDefs.map(([key, label]) => {
      const badge = h('span', { class: 'home-count', 'aria-live': key === activeFilter ? 'polite' : 'off', text: '0' });
      countEls.set(key, badge);
      return h('button', {
        type: 'button', onclick: () => { activeFilter = key; filter(); }
      }, label, badge);
    }));
  const list = h('div', { class: 'project-grid', 'data-layout': layout },
    projects.map(p => projectCard(p, { ...actions, onFavorite: () => {
      actions.onFavorite();
      filter();
      if (activeFilter === 'fav') group.children[filterDefs.length - 1].focus({ preventScroll: true });
    } })));
  const emptyText = h('span');
  const empty = h('div', { class: 'empty no-match' }, emptyText,
    h('button', { class: 'link', text: msg('显示全部'), onclick: () => {
      activeFilter = 'all'; search.value = ''; filter(); search.focus();
    } }));
  function filter() {
    query = search.value;
    const term = query.trim().toLocaleLowerCase();
    const counts = { all: 0, drama: 0, comic: 0, mv: 0, ad: 0, oral: 0, edit: 0, fav: 0 };
    let visible = 0;
    projects.forEach((p, i) => {
      const matchTerm = p.title.toLocaleLowerCase().includes(term);
      const cat = projectCategory(p);
      const fav = isFavorite(p.projectId);
      if (matchTerm) {
        counts.all++;
        if (cat in counts) counts[cat]++;
        if (fav) counts.fav++;
      }
      const matchTab = activeFilter === 'all'
        ? true
        : activeFilter === 'fav'
          ? fav
          : cat === activeFilter;
      const show = matchTab && matchTerm;
      list.children[i].hidden = !show;
      if (show) visible++;
    });
    const activeIdx = Math.max(0, filterDefs.findIndex(([k]) => k === activeFilter));
    [...group.children].forEach((btn, i) => {
      const isActive = i === activeIdx;
      btn.setAttribute('aria-pressed', String(isActive));
      const key = filterDefs[i][0];
      const badge = countEls.get(key);
      if (badge) {
        badge.textContent = String(counts[key] ?? 0);
        badge.setAttribute('aria-live', isActive ? 'polite' : 'off');
      }
    });
    list.hidden = !visible;
    empty.hidden = Boolean(visible);
    emptyText.textContent = !term && activeFilter === 'fav'
      ? msg('点击作品旁的星标即可收藏')
      : !term && activeFilter === 'comic'
        ? msg('还没有漫剧作品，点右上角「新建作品」并选「漫剧」即可创建')
        : !term && activeFilter === 'mv'
          ? msg('还没有音乐 MV 工程，点右上角「新建专项 / 模板」即可创建')
          : !term && activeFilter === 'ad'
            ? msg('还没有买量广告工程，点右上角「新建专项 / 模板」即可创建')
            : !term && activeFilter === 'oral'
              ? msg('还没有口播精剪工程，点右上角「新建专项 / 模板」即可创建')
              : msg('没有匹配的作品');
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
