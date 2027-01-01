import { libraryCategories } from './service-labels.js';
import { presetPreviewCard } from './library-preview.js';
import { libraryGrid } from './library-grid.js';
import { planStatus } from './production-labels.js';
import { msg } from './i18n.js';
// OpenBacklot 工作台。与 MCP 共用同一套用例（同源 HTTP）。
// 无框架；全部节点由 h() 生成，事件用 addEventListener，不写行内脚本与行内样式（CSP）。

import {
  $, S, h, icon, preferences, languageButton, api, apiRaw, opId, fileBase64, short, when, toast, clickable, showError, act,
  KIND, PRIMARY_TABS, TABS, STATE, SOURCE, USE_LABEL, WAIT_TONE, scopeLabel, textOf, route, go, mediaUrl,
  confirmDialog, formDialog, heading, moreMenu, checksBar, warningGroups, boardFixInstructions,
  modKey, pathJoin, copyText, fieldLabel, formatContextMention, STATUS_TONE
} from './dom.js';
import { projectGallery, isFavorite, rememberStill } from './project-gallery.js';
import { studioView } from './studio-view.js';
import { importWizard } from './import-wizard.js';
import { openBatchUploadDialog } from './batch-upload.js';
import { kickoffWizard } from './kickoff-wizard.js';
import {
  mediaElement, acceptedOf, latestOf, pendingCandidates, shotMediaCell, shotMediaStatus, shotPanel, assetPanel
} from './media-panel.js';
import { planTab } from './plan-view.js';
import { localizedNextMessage } from './production-progress.js';
import { rememberFeedback, moveDialog, deleteDialog, projectSettingsTab, settingsView } from './settings-view.js';
import { finalTab, deliveredVersion } from './delivery-view.js';
import { renderDirectorDashboard } from './director-view.js';

window.addEventListener('hashchange', () => render());

// ── 全局下拉菜单收起（点击空白处、选择菜单项、切换菜单或按 Esc） ───────
const closeMenusOutside = target => {
  for (const menu of document.querySelectorAll('details.ui-menu[open]')) {
    if (!target || !menu.contains(target)) menu.open = false;
  }
};
document.addEventListener('pointerdown', e => closeMenusOutside(e.target), true);
document.addEventListener('click', e => {
  closeMenusOutside(e.target);
  const item = e.target?.closest?.('.ui-menu-panel a, .ui-menu-panel button');
  const owner = item?.closest?.('details.ui-menu');
  if (owner) queueMicrotask(() => { owner.open = false; });
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const opened = [...document.querySelectorAll('details.ui-menu[open]')];
  if (!opened.length) return;
  for (const menu of opened) menu.open = false;
  e.preventDefault();
  e.stopPropagation();
}, true);

// ── 外壳 ──────────────────────────────────────────────────────────────
function themeMenu() {
  const current = document.documentElement.dataset.theme ?? 'system';
  const set = (value, menu) => {
    if (value === 'system') { delete document.documentElement.dataset.theme; preferences.removeItem('openbacklot.theme'); }
    else { document.documentElement.dataset.theme = value; preferences.setItem('openbacklot.theme', value); }
    const next = themeMenu();
    menu.replaceWith(next);
    next.querySelector('summary').focus({ preventScroll: true });
  };
  return h('details', { class: 'ui-menu' },
    h('summary', { class: 'btn ui-ghost-btn', 'aria-label': msg('主题'), title: msg('主题') }, icon(current === 'dark' ? 'moon' : current === 'light' ? 'sun' : 'system')),
    h('div', { class: 'ui-menu-panel', role: 'menu' },
      [['light', msg('浅色'), 'sun'], ['dark', msg('深色'), 'moon'], ['system', msg('跟随系统'), 'system']].map(([v, label, ic]) =>
        h('button', { role: 'menuitemradio', 'aria-checked': String(current === v), onclick: e => set(v, e.currentTarget.closest('details')) }, icon(ic), label))));
}

const narrowScreen = window.matchMedia('(max-width: 800px)');
function syncSidebar() {
  const shell = $('.ws-shell');
  if (!shell) return;
  const mobile = narrowScreen.matches;
  const open = mobile ? shell.dataset.mobileOpen === 'true' : shell.dataset.sidebar !== 'collapsed';
  const label = mobile ? (open ? msg('关闭导航') : msg('打开导航')) : (open ? msg('收起侧栏') : msg('展开侧栏'));
  const toggle = $('.sidebar-toggle', shell);
  toggle.title = label;
  toggle.setAttribute('aria-label', label);
  toggle.setAttribute('aria-expanded', String(open));
  toggle.replaceChildren(icon(mobile ? 'menu' : 'panel'));
  $('.ws-main', shell).toggleAttribute('inert', mobile && open);
}
function setMobileSidebar(open) {
  const shell = $('.ws-shell');
  if (!shell) return;
  shell.dataset.mobileOpen = String(open);
  syncSidebar();
  if (narrowScreen.matches) $(open ? '.sidebar-close' : '.sidebar-toggle')?.focus({ preventScroll: true });
}
const resetSidebar = () => setMobileSidebar(false);
if (narrowScreen.addEventListener) narrowScreen.addEventListener('change', resetSidebar);
else narrowScreen.addListener(resetSidebar);
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || e.defaultPrevented || $('dialog[open]')) return;
  if ($('.ws-shell[data-mobile-open="true"]')) setMobileSidebar(false);
  else if (S.drawerOpen) toggleActivityDrawer(false);
});

function stageLinks(r) {
  if(S.project?.mode==='edit')return [{tab:'edit',label:msg('纯剪辑'),glyph:'final',href:'#/p/'+S.project.projectId+'/edit',current:true}];
  const active = ['script', 'outline', 'director', 'originals'].includes(r.tab) ? 'story' : r.tab;
  return PRIMARY_TABS.map(([tab, label, glyph]) => {
    const suffix = tab === 'assets' ? '' : '/' + (r.episode || 1);
    return { label, glyph, tab, href: `#/p/${S.project.projectId}/${tab}${suffix}`, current: tab === active };
  });
}

// The brand link and placeholders have their own label or adjacent explanation.
const brandIcon = () => h('img', { class: 'brand-icon', src: '/favicon.svg', alt: '', width: 34, height: 34 });

function sidebar(r) {
  const closeMobile = () => { if (narrowScreen.matches) setMobileSidebar(false); };
  const link = (href, label, ic, current, count, { countTone = '', extraClass = '' } = {}) => h('a', {
    class: 'sb-link' + (extraClass ? ' ' + extraClass : ''),
    href,
    'aria-current': current ? 'page' : null,
    title: label, 'aria-label': label,
    onclick: closeMobile
  },
    icon(ic),
    h('span', { class: 'sb-label', text: label }),
    count != null ? h('span', { class: 'count' + (countTone ? ' ' + countTone : ''), text: String(count) }) : null);
  const groups = [];
  const favorites = S.projects.filter(p => p.available && isFavorite(p.projectId));
  if (r.view === 'project' && S.project) {
    const pid = S.project.projectId;
    const badges = S.project.tabBadges ?? {};
    groups.push(h('div', { class: 'sb-project' },
      h('a', { href: '#/' }, icon('back'), h('span', { class: 'sb-label', text: msg('所有剧集') })),
      h('span', { class: 'sb-project-name', title: S.project.title, text: S.project.title })));
    groups.push(h('div', { class: 'sb-group sb-stage-group' },
      h('div', { class: 'sb-group-label', text: msg('创作主线') }),
      stageLinks(r).map(({ tab, label, glyph, href, current }) => {
        const b = badges[tab];
        return link(
          href, label, glyph, current,
          b?.count || null,
          { countTone: b?.tone || '', extraClass: 'sb-stage-link' }
        );
      })));
    if (S.project.mode !== 'edit') groups.push(h('div', { class: 'sb-group' }, h('div', { class: 'sb-group-label', text: msg('制片管理') }),
      link(`#/p/${pid}/plan`, msg('制片进度'), 'production', r.tab === 'plan', badges.plan?.count || null, { countTone: badges.plan?.tone || '' }),
      link(`#/p/${pid}/kickoff`, msg('开局引导'), 'production', r.tab === 'kickoff'),
      link(`#/p/${pid}/import`, msg('导入材料'), 'original', r.tab === 'import'),
      link(`#/p/${pid}/settings`, msg('项目设置'), 'settings', r.tab === 'settings')));
    groups.push(h('div', { class: 'sb-group' }, h('div', { class: 'sb-group-label', text: msg('工作台') }),
      link(`#/studio/drama/${encodeURIComponent(pid)}/${r.episode || 1}`, msg('视频 Studio'), 'studio', false),
      link('#/library', msg('全局资源库'), 'assets', false),
      link('#/settings/routing', msg('工具与宿主'), 'models', false)));
  } else {
    groups.push(h('div', { class: 'sb-group' }, h('div', { class: 'sb-group-label', text: msg('工作台') }),
      link('#/', msg('全部作品'), 'home', r.view === 'home'),
      link('#/studio', msg('视频 Studio'), 'studio', r.view === 'studio'),
      link('#/library', msg('全局资源库'), 'assets', r.view === 'library')));
    if (favorites.length) groups.push(h('div', { class: 'sb-group sb-favorites' },
      h('div', { class: 'sb-group-label', text: msg('已收藏') }),
      favorites.map(p => link(p.mode === 'edit' ? `#/studio/edit/${encodeURIComponent(p.projectId)}` : `#/p/${encodeURIComponent(p.projectId)}/board/1`, p.title, 'star', false))));
    groups.push(h('div', { class: 'sb-group sb-config' }, h('div', { class: 'sb-group-label', text: msg('设置') }),
      link('#/settings/routing', msg('Agent 与媒体工具'), 'models', r.view === 'settings' && r.page === 'routing'),
      link('#/settings/hosts', msg('宿主与连接'), 'agents', r.view === 'settings' && r.page === 'hosts')));
  }
  return h('aside', { class: 'ws-sidebar', id: 'workspace-nav', 'aria-label': msg('主导航') },
    h('div', { class: 'sb-brand-row' },
      h('a', { class: 'sb-brand', href: '#/', 'aria-label': msg('OpenBacklot 作品首页'), onclick: closeMobile },
        brandIcon(),
        h('strong', { class: 'sb-brand-text', text: 'OpenBacklot' })),
      h('button', { class: 'ui-ghost-btn sidebar-close', 'aria-label': msg('关闭导航'), onclick: closeMobile }, icon('close'))),
    h('nav', { class: 'sb-nav' }, groups),
    h('div', { class: 'sb-foot' },
      icon('system'), h('span', { text: ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(location.hostname)
        ? (S.me?.canApprove ? msg('本机工作区') : msg('本机访问')) : msg`局域网 · ${location.host}` })));
}

function episodeSwitcher(r) {
  if (!S.project || !['story', 'script', 'board', 'final'].includes(r.tab)) return null;
  const current = r.episode || 1;
  const numbers = [...new Set([...(S.project.episodeNumbers ?? []), current])].sort((a, b) => a - b);
  const index = numbers.indexOf(current);
  const routeTo = n => `#/p/${encodeURIComponent(S.project.projectId)}/${r.tab === 'script' ? 'story' : r.tab}/${n}`;
  const step = (n, label, glyph) => h('button', { type: 'button', class: 'ui-ghost-btn', disabled: !n,
    title: label, 'aria-label': label, onclick: () => go(routeTo(n)) }, icon(glyph));
  const entries = numbers.map(n => h('a', { href: routeTo(n), 'aria-current': n === current ? 'page' : null,
    text: msg`第 ${n} 集` }));
  const filter = h('input', { type: 'search', inputmode: 'numeric', placeholder: msg('输入集号跳转'), 'aria-label': msg('筛选或跳转分集') });
  const list = h('div', { class: 'ep-list' }, entries);
  const reset = () => {
    filter.value = '';
    for (const entry of entries) entry.hidden = false;
  };
  filter.addEventListener('input', () => {
    const q = filter.value.replace(/[^0-9]/g, '');
    entries.forEach((entry, i) => { entry.hidden = !String(numbers[i]).includes(q); });
  });
  filter.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const n = Number(filter.value.trim().replace(/^第|集$/g, ''));
    if (Number.isSafeInteger(n) && n > 0) { e.preventDefault(); menu.open = false; go(routeTo(n)); }
  });
  const menu = h('details', { class: 'ui-menu ep-menu' },
    h('summary', { class: 'btn small', title: msg('切换分集') }, msg`第 ${current} 集`, icon('down')),
    h('div', { class: 'ui-menu-panel' }, filter, list,
      h('a', { href: routeTo(numbers.at(-1) + 1), class: 'ep-add' }, icon('plus'), msg`新建第 ${numbers.at(-1) + 1} 集`)));
  menu.addEventListener('toggle', () => {
    if (!menu.open) return;
    reset();
    list.scrollTop = entries[index].offsetTop - list.clientHeight / 2;
    if (!narrowScreen.matches) filter.focus({ preventScroll: true });
  });
  return h('nav', { class: 'episode-switch', 'aria-label': msg('分集切换') },
    step(numbers[index - 1], msg('上一集'), 'prev'), menu, step(numbers[index + 1], msg('下一集'), 'chevron'));
}

function liveLabel() {
  if (S.panelSummary?.blocked) return msg`${S.panelSummary.blocked} 项需处理`;
  if (S.panelSummary?.active) return msg`${S.panelSummary.active} 项进行中`;
  return S.liveOnline ? msg('实时同步') : (S.liveOnline === false ? msg('重连中…') : msg('未同步'));
}

function toggleActivityDrawer(force = null) {
  if (S.pinPanel && matchMedia('(min-width: 1280px)').matches && force === null) {
    $('.activity-drawer .pin-btn')?.focus();
    return;
  }
  const next = force ?? !S.drawerOpen;
  S.drawerOpen = Boolean(next);
  const drawer = $('.activity-drawer');
  const bd = $('.drawer-backdrop');
  if (drawer) drawer.dataset.open = String(S.drawerOpen);
  if (bd) bd.hidden = !S.drawerOpen;
  $('#live')?.setAttribute('aria-expanded', String(S.drawerOpen));
  (S.drawerOpen ? $('.drawer-close') : $('#live'))?.focus({ preventScroll: true });
}

function togglePinPanel() {
  S.pinPanel = !S.pinPanel;
  preferences.setItem('openbacklot.pinPanel', String(S.pinPanel));
  if (S.pinPanel) S.drawerOpen = false;
  const lay = $('.project-layout');
  if (lay) lay.classList.toggle('pinned', S.pinPanel);
  const bd = $('.drawer-backdrop');
  if (bd) bd.hidden = true;
  refreshPanel();
}

function header(crumbs, switcher) {
  const shell = () => $('.ws-shell');
  const toggle = () => {
    const sh = shell();
    if (narrowScreen.matches) return setMobileSidebar(sh.dataset.mobileOpen !== 'true');
    sh.dataset.sidebar = sh.dataset.sidebar === 'collapsed' ? 'expanded' : 'collapsed';
    preferences.setItem('openbacklot.sidebar', sh.dataset.sidebar);
    syncSidebar();
  };
  const trail = [];
  crumbs.forEach(([label, href], i) => {
    if (i) trail.push(icon('chevron'));
    trail.push(href ? h('a', { href, title: label, text: label }) : h('span', { text: label }));
  });
  const liveNode = S.project && S.project.mode!=='edit'
    ? h('button', {
      type: 'button',
      class: 'live-pill' + (S.panelSummary?.blocked ? ' bad' : S.panelSummary?.active ? ' info' : S.liveOnline ? ' on' : ''),
      id: 'live', 'aria-label': msg('任务动态 · ') + liveLabel(), 'aria-expanded': String(S.drawerOpen), 'aria-controls': 'activity-drawer',
      title: msg('查看进行中的任务、Agent 与素材生成'),
      onclick: () => toggleActivityDrawer()
    }, h('span', { class: 'dot' }), h('span', { text: liveLabel() }))
    : null;
  return h('header', { class: 'ws-header' },
    h('button', { class: 'ui-ghost-btn sidebar-toggle', 'aria-controls': 'workspace-nav', onclick: toggle }, icon('panel')),
    h('span', { class: 'ws-header-sep' }),
    h('nav', { class: 'ws-crumbs', 'aria-label': msg('位置') }, trail),
    switcher, h('span', { class: 'spacer' }),
    liveNode,
    h('button', { class: 'ws-search', 'aria-label': msg('搜索作品与页面'), onclick: openPalette }, icon('search'), h('span', { text: msg('搜索') }), h('kbd', { text: modKey })),
    languageButton(), themeMenu());
}

function frame(r, crumbs, body, { statusBar = null, switcher = null } = {}) {
  const collapsed = preferences.getItem('openbacklot.sidebar') === 'collapsed';
  const app = $('#app');
  const mobileTabs = r.view === 'project' && S.project
    ? h('nav', { class: 'mobile-stages', 'aria-label': msg('创作主线') },
      stageLinks(r).map(({ href, current, label, glyph }) => h('a', { href, 'aria-current': current ? 'page' : null }, icon(glyph), label)))
    : null;
  app.replaceChildren(h('div', { class: 'ws-shell', 'data-view': r.view, 'data-sidebar': collapsed ? 'collapsed' : 'expanded' },
    sidebar(r),
    h('div', { class: 'ws-backdrop', onclick: resetSidebar }),
    h('div', { class: 'ws-main' },
      header(crumbs, switcher), mobileTabs,
      h('div', { class: 'activity', id: 'activity' }),
      statusBar,
      h('div', { class: 'content' }, h('main', {}, body)))));
  syncSidebar();
}

function refreshSidebar() {
  const nav = $('#workspace-nav');
  if (!nav) return;
  nav.replaceWith(sidebar(route()));
  syncSidebar();
}

async function quickDirectorNoteDialog({ episode = 1, seq = null, shotId = null, asset = null, defaultAction = 'retake_video', defaultNote = '' } = {}) {
  const pid = S.project?.projectId;
  if (!pid) return;
  const where = seq ? msg`第 ${episode} 集 · 第 #${seq} 镜` : (asset ? msg`设定「${asset}」` : msg`第 ${episode} 集`);
  const form = await formDialog(msg`⚡ 交给 Agent 修改 · ${where}`, [
    {
      name: 'action',
      label: msg('你想让 Agent 做什么'),
      type: 'select',
      value: defaultAction,
      options: [
        ['retake_video', msg('按意见重拍这一镜视频')],
        ['edit_dialogue', msg('改这句台词并重新配音')],
        ['fix_shot', msg('修改这一镜的分镜与提示词')],
        ['custom', msg('其他导演修改意见')]
      ]
    },
    {
      name: 'note',
      label: msg('一句话修改意见（直接发给当前 Cindy Agent，无需复制 @ 标签）'),
      type: 'textarea',
      value: defaultNote,
      required: true,
      placeholder: msg('例如：光线偏暗，主体脸部提亮一点，镜头推近慢一半')
    }
  ], msg('立即交给 Agent'));
  if (!form?.note?.trim()) return;
  try {
    const res = await api(`/projects/${pid}/director-note`, {
      method: 'POST',
      body: { episode, seq, shot: shotId, asset, action: form.action, note: form.note.trim() }
    });
    if (res.dispatched === false && res.fallbackCopyText) {
      await copyText(res.fallbackCopyText).catch(() => false);
      toast(msg('未检测到 Cindy 在线接单，已将完整修改指令复制到剪贴板，直接粘贴发给 Agent 即可'));
    } else {
      toast(msg`已直接派发给 Cindy Agent：${where}`);
    }
    refreshPanel?.();
  } catch (error) { showError(error); }
}
S.quickDirectorNote = quickDirectorNoteDialog;

async function runAnimaticPreview(episode = 1, buttonEl = null) {
  const pid = S.project?.projectId;
  if (!pid) return;
  const run = async () => {
    const res = await api(`/projects/${pid}/delivery/${episode}`, {
      method: 'POST',
      body: { mode: 'preview', animatic: true, animaticMotion: true, animaticSlate: true, scratchVoice: true }
    });
    toast(res.message || msg('已开始生成 0 费用动态故事板（Animatic）'));
    go(`#/p/${pid}/final/${episode}`);
  };
  if (buttonEl) return act(buttonEl, run, msg('生成动态故事板…'));
  try { await run(); } catch (error) { showError(error); }
}

function editProjectPayload(kind, title, prompt) {
  if (kind?.startsWith('tpl:')) return { mode: 'edit', title, prompt, template: kind.slice(4) };
  return { mode: 'edit', title, prompt, ...(kind && kind !== 'edit' ? { specialty: kind } : {}) };
}

async function createSpecialtyDialog(defaultKind = 'mv') {
  const form = await formDialog(msg('新建专项剪辑 / 行业模板工程'), [
    { name: 'kind', label: msg('工程分类 / 模板'), type: 'select', value: defaultKind, options: [
      ['mv', msg('🎵 音乐 MV 专项（歌曲结构卡点 + 流派特效 + 歌词）')],
      ['ad', msg('🔥 买量广告工坊（前 3 秒钩子 + 渠道体检 + A/B 裂变）')],
      ['oral', msg('🎙️ 口播精剪工坊（Whisper 转写 + 删气口重录 + 荧光字幕）')],
      ['edit', msg('✂️ 自由剪辑工程（通用多轨剪辑 + 开放资源库）')],
      ['tpl:ecommerce', msg('🛍️ 电商带货 / 产品种草（买量模板 · 卖点卡 + 促单）')],
      ['tpl:gaming_montage', msg('🎮 游戏高光 / 混剪（MV 模板 · 赛博电音高密度卡点）')],
      ['tpl:vlog', msg('✈️ Vlog / 旅行生活记录（自由剪辑 · 电影胶片调色）')],
      ['tpl:trailer', msg('🎞️ 预告片 / 影视解说（自由剪辑 · 冷调宽银幕 + 叙事粗剪）')]
    ] },
    { name: 'title', label: msg('工程名称'), required: true, placeholder: msg('例如：霓虹电音 MV / 游戏买量 15s / 口播干货第 1 期') },
    { name: 'prompt', label: msg('剪辑要求'), type: 'textarea' }
  ], msg('创建并进入专项工坊'));
  if (!form?.title?.trim()) return;
  try {
    const created = await api('/projects/create', { method: 'POST', body: editProjectPayload(form.kind, form.title.trim(), form.prompt) });
    toast(msg`已创建《${created.title}》`);
    go(`#/studio/edit/${encodeURIComponent(created.projectId)}`);
  } catch (error) { showError(error); }
}

async function quickStartDialog() {
  const form = await formDialog(msg('新建作品'), [
    { name: 'kind', label: msg('作品分类 / 模板'), type: 'select', value: 'drama', options: [
      ['drama', msg('🎬 短剧作品（剧本 / 分镜 / AI 出片）')],
      ['comic', msg('📖 漫剧作品（2.5D 动态漫 / 漫画分镜 / 配音气泡）')],
      ['mv', msg('🎵 音乐 MV 专项（直接进入 MV 工坊）')],
      ['ad', msg('🔥 买量广告工坊（直接进入买量裂变）')],
      ['oral', msg('🎙️ 口播精剪工坊（直接进入文稿精剪）')],
      ['edit', msg('✂️ 自由剪辑工程（直接进入视频 Studio）')],
      ['tpl:ecommerce', msg('🛍️ 电商带货 / 产品种草（买量模板）')],
      ['tpl:gaming_montage', msg('🎮 游戏高光 / 混剪（MV 卡点模板）')],
      ['tpl:vlog', msg('✈️ Vlog / 旅行记录（电影胶片模板）')],
      ['tpl:trailer', msg('🎞️ 预告片 / 影视解说（悬疑叙事模板）')]
    ] },
    { name: 'title', label: msg('作品名称'), placeholder: msg('剪辑/专项必填；短剧/漫剧可留空自动起名') },
    { name: 'prompt', label: msg('故事灵感（短剧/漫剧必填；剪辑专项可留空）'), type: 'textarea', placeholder: msg('例如：雨夜末班电车，售票员捡到一张明天日期的车票，拍一集一分钟悬疑短剧') },
    { name: 'preset', label: msg('短剧 / 漫剧协作节奏'), type: 'select', value: '', options: [
      ['', msg('沿用工作区默认协作与授权设置')],
      ['one_click_auto', msg('全自动导演：0 中途确认，整片盲看后直出成片')],
      ['managed_fast', msg('联合导演（推荐）：仅开拍前 1 次定调，之后自动出片')],
      ['precision_control', msg('专业制作：每一步文字稿和每一镜均由我采纳')]
    ] }
  ], msg('创建并开始制作'));
  if (!form) return;
  if (form.kind && form.kind !== 'drama' && form.kind !== 'comic') {
    const title = form.title?.trim() || form.prompt?.trim().slice(0, 32);
    if (!title) { showError(new Error(msg('请填写工程名称'))); return; }
    try {
      const created = await api('/projects/create', { method: 'POST', body: editProjectPayload(form.kind, title, form.prompt) });
      toast(msg`已创建《${created.title}》`);
      go(`#/studio/edit/${encodeURIComponent(created.projectId)}`);
    } catch (error) { showError(error); }
    return;
  }
  if (!form.prompt?.trim()) { showError(new Error(msg('新建短剧或漫剧请填写故事灵感'))); return; }
  try {
    const res = await api('/projects/quick-create', {
      method: 'POST',
      body: {
        prompt: form.prompt.trim(),
        ...(form.title.trim() ? { title: form.title.trim() } : {}),
        ...(form.kind === 'comic' ? { specialty: 'comic' } : {}),
        ...(form.preset ? { preset: form.preset } : {})
      }
    });
    toast(msg`已极速创建《${res.title}》`);
    go(`#/p/${res.projectId}/plan`);
  } catch (error) { showError(error); }
}

// ── 命令面板 ⌘K ───────────────────────────────────────────────────────
function openPalette() {
  $('dialog.command-palette')?.remove();
  const items = [
    [msg('快捷操作'), msg('新建作品…'), 'action:quick_create'],
    [msg('导航'), msg('全部作品'), '#/'],
    [msg('导航'), msg('视频 Studio'), '#/studio'],
    [msg('导航'), msg('全局资源库'), '#/library'],
    [msg('导航'), msg('Agent 与媒体工具'), '#/settings/routing'],
    [msg('导航'), msg('宿主与连接'), '#/settings/hosts']
  ];
  for (const p of S.projects) if (p.available) items.push([msg('作品'), p.title, p.mode === 'edit' ? `#/studio/${p.projectId}` : `#/p/${p.projectId}/plan`]);
  if (S.project) {
    items.push([S.project.title, msg('在视频 Studio 编辑'), `#/studio/drama/${S.project.projectId}/${route().episode || 1}`]);
    for (const [tab, label] of TABS) items.push([S.project.title, label, `#/p/${S.project.projectId}/${tab}`]);
    items.push([S.project.title, msg('开局规划引导'), `#/p/${S.project.projectId}/kickoff`]);
  }
  const input = h('input', { placeholder: msg('输入作品或页面名…'), 'aria-label': msg('搜索') });
  const list = h('div', { class: 'cmd-list', role: 'listbox' });
  let selected = 0, shown = [];
  const paint = () => {
    const q = input.value.trim().toLocaleLowerCase();
    shown = items.filter(([, label]) => !q || label.toLocaleLowerCase().includes(q));
    selected = Math.min(selected, Math.max(0, shown.length - 1));
    list.replaceChildren();
    let group = null;
    shown.forEach(([g, label, href], i) => {
      if (g !== group) { group = g; list.append(h('div', { class: 'cmd-group', text: g })); }
      list.append(h('button', { class: 'cmd-item', role: 'option', 'aria-selected': String(i === selected), text: label,
        onclick: () => { dialog.close(); if (href === 'action:quick_create') quickStartDialog(); else go(href); } }));
    });
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    if (!shown.length) list.append(h('div', { class: 'cmd-empty', text: msg('没有匹配的页面') }));
  };
  const dialog = h('dialog', { class: 'command-palette' },
    h('div', { class: 'cmd-head' }, icon('search'), input,
      h('button', { class: 'ui-ghost-btn', 'aria-label': msg('关闭搜索'), onclick: () => dialog.close() }, icon('close'))), list);
  input.addEventListener('input', () => { selected = 0; paint(); });
  input.addEventListener('keydown', e => {
    if (e.isComposing || !shown.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); selected = Math.min(shown.length - 1, selected + 1); paint(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); selected = Math.max(0, selected - 1); paint(); }
    else if (e.key === 'Enter' && shown[selected]) { e.preventDefault(); const target = shown[selected][2]; dialog.close(); if (target === 'action:quick_create') quickStartDialog(); else go(target); }
  });
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
  document.body.append(dialog); paint(); dialog.showModal(); input.focus();
}
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
});

// ── 版本面板：候选、对照、采纳、退回、改稿影响提示 ────────────────────────
function lineDiff(before, after) {
  const a = before.split('\n'), b = after.split('\n');
  const pre = h('pre', { class: 'diff' });
  if (a.length * b.length > 4_000_000) { pre.textContent = after; return pre; }
  const dp = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { pre.append(h('span', { text: '  ' + a[i] + '\n' })); i++; j++; }
    else if (j < b.length && (i === a.length || dp[i][j + 1] >= dp[i + 1][j])) { pre.append(h('span', { class: 'add', text: '+ ' + b[j] + '\n' })); j++; }
    else { pre.append(h('span', { class: 'del', text: '- ' + a[i] + '\n' })); i++; }
  }
  return pre;
}
const asText = rev => rev?.text ?? (rev?.value !== undefined ? JSON.stringify(rev.value, null, 2) : '');

function impactBox(impact) {
  if (!impact?.changed?.length) return null;
  return h('div', { class: 'why waiting_author stack' },
    h('b', { text: msg`改稿影响预览：采纳此版${impact.summary}` }),
    h('ul', { class: 'small' }, impact.changed.map(c => h('li', {
      text: `${impact.kind === 'assets' ? msg`第 ${c.episode} 集第 ${c.seq} 镜` : msg`第 ${c.seq} 镜`}（${c.uses.join('、')}）：${c.reasons.join('、')}`
    }))));
}

function storyboardDiff(baseRev, rev) {
  const before = baseRev?.value?.shots, after = rev?.value?.shots;
  if (!Array.isArray(before) || !Array.isArray(after)) return null;
  const bySeqA = new Map(before.map((s, i) => [s.seq ?? i + 1, s]));
  const bySeqB = new Map(after.map((s, i) => [s.seq ?? i + 1, s]));
  const seqs = [...new Set([...bySeqA.keys(), ...bySeqB.keys()])].sort((a, b) => a - b);
  const items = [];
  for (const seq of seqs) {
    const a = bySeqA.get(seq), b = bySeqB.get(seq);
    if (!a) { items.push(h('li', {}, h('span', { class: 'badge ok', text: msg('新增') }), msg` 第 ${seq} 镜：${textOf(b.action ?? b.description ?? b.scene)}`)); continue; }
    if (!b) { items.push(h('li', {}, h('span', { class: 'badge bad', text: msg('删除') }), msg` 第 ${seq} 镜：${textOf(a.action ?? a.description ?? a.scene)}`)); continue; }
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => k !== 'id' && k !== 'seq');
    const changed = keys.filter(k => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null));
    if (changed.length) {
      items.push(h('li', {}, h('span', { class: 'badge info', text: msg('改动') }), msg` 第 ${seq} 镜：`, changed.map(k => fieldLabel(k)).join('、')));
    }
  }
  return h('div', { class: 'card flat stack' },
    h('b', { class: 'small', text: items.length ? msg`分镜结构差异（共 ${items.length} 镜变动）` : msg('分镜结构与基准版一致') }),
    items.length ? h('ul', { class: 'small' }, items) : null);
}

async function approveRevision(pid, revId, expectedCurrent, onChanged, btn) {
  return act(btn, async () => {
    await api(`/projects/${pid}/revisions/${revId}/approve`, { method: 'POST', body: { expectedCurrent: expectedCurrent ?? null, operationId: opId() } });
    toast(msg`已采纳 ${short(revId)}`); onChanged();
  });
}

async function rejectRevision(pid, revId, kind, onChanged, btn) {
  const chips = kind === 'storyboard' ? [msg('台词未逐字引用原稿'), msg('景别/运镜缺少变化'), msg('动作或空间交待不清')] : [msg('剧情节奏偏慢'), msg('人物口吻不够贴合'), msg('细节缺失')];
  const form = await formDialog(msg('退回这一版'), [{ name: 'note', label: msg('退回意见（会交给 Agent）'), type: 'textarea', required: true, chips }], msg('退回'));
  if (!form) return;
  return act(btn, async () => {
    await api(`/projects/${pid}/revisions/${revId}/reject`, { method: 'POST', body: { note: form.note, operationId: opId() } });
    toast(msg('已退回')); onChanged();
  });
}

function boardCheckActions(episode, revisionId, seq = null) {
  return { onFixAgent: (errors, warnings) => askAgent('storyboard', episode, {
    instructions: boardFixInstructions(episode, revisionId, errors, warnings, seq)
  }) };
}

function pendingCandidateBanner({ pid, kind, acc, content, candidates, latestRev, onChanged, onInspect }) {
  if (!candidates.length) return null;
  const latest = candidates.at(-1);
  const accErrs = content.checks?.errors?.length ?? 0;
  const candErrs = latestRev?.checks?.errors?.length ?? null;
  const candPending = warningGroups(latestRev?.checks?.warnings).pending.length;
  const ready = candErrs === 0 && !candPending;
  const fixedAll = Boolean(acc && accErrs > 0 && ready);
  const headline = fixedAll
    ? msg`Agent 已提交修复版候选（${short(latest.id)}），已修复当前版本的 ${accErrs} 处错误（新版 0 错误），采纳后立即生效。`
    : candErrs != null
      ? msg`有待审核的新版候选（${short(latest.id)}，规则检查 ${candErrs ? msg`${candErrs} 处错误` : msg('0 错误')}${candPending ? msg`、${candPending} 条警告待处理` : ''}）${acc ? msg('，当前下方展示的仍是旧采纳版。') : '。'}`
      : msg`有待审核的新版候选（${short(latest.id)}）${acc ? msg('，当前下方展示的仍是旧采纳版。') : '。'}`;
  const sub = `${SOURCE(latest.source)} · ${when(latest.created)}${candidates.length > 1 ? msg` · 共 ${candidates.length} 个待审候选（采纳新版后其余旧候选会自动归档）` : ''}`;
  return h('section', { class: 'pending-banner' + (ready ? ' ready' : ''), 'aria-label': msg('待采纳候选提示') },
    h('div', { class: 'row between' },
      h('div', { class: 'row' },
        h('span', { class: 'badge ' + (ready ? 'ok' : 'warn'), text: fixedAll ? msg('修复版待采纳') : msg('待采纳新版') }),
        h('b', { text: headline })),
      h('div', { class: 'row' },
        S.me?.canApprove ? h('button', {
          type: 'button', class: 'small primary',
          text: fixedAll ? msg('一键采纳修复版') : msg('采纳最新版'),
          onclick: e => approveRevision(pid, latest.id, acc?.id ?? null, onChanged, e.currentTarget)
        }) : null,
        h('button', { type: 'button', class: 'small', text: msg('查看改动'), onclick: () => onInspect?.(latest.id) }),
        S.me?.canApprove ? h('button', {
          type: 'button', class: 'small danger', text: msg('退回'),
          onclick: e => rejectRevision(pid, latest.id, kind, onChanged, e.currentTarget)
        }) : null)),
    h('div', { class: 'small muted', text: sub }),
    acc && candPending ? checksBar(latestRev.checks, boardCheckActions(content.episode, latestRev.id)) : null,
    latestRev?.impact?.summary ? impactBox(latestRev.impact) : null);
}

function versionsPanel(content, { kind, onChanged, render: renderValue }) {
  const pid = S.project.projectId;
  const order = { candidate: 0, rejected: 1, accepted: 2, stale: 3, superseded: 4 };
  const rows = [...(content.revisions ?? [])].reverse().sort((x, y) => order[x.state] - order[y.state]);
  if (!rows.length) return h('div', { class: 'empty', text: msg('还没有任何版本。可以“请 Agent 写”，或在网页直接编辑。') });
  const openers = new Map();
  const latestCandidateId = (content.revisions ?? []).filter(x => x.state === 'candidate').at(-1)?.id ?? null;
  const panel = h('div', { class: 'versions' }, rows.map(row => {
    const body = h('div', { class: 'stack', hidden: true });
    let head, viewButton, loading = false;
    let compareBaseId = content.accepted && content.accepted.id !== row.id ? content.accepted.id : (rows.find(x => x.id !== row.id)?.id ?? '');
    const setOpen = open => {
      body.hidden = !open;
      head?.setAttribute('aria-expanded', String(open));
      head?.closest('.version')?.classList.toggle('open', open);
      if (viewButton) viewButton.textContent = open ? msg('收起') : (row.state === 'accepted' ? msg('查看') : msg('对照'));
    };
    const toggle = async (forceOpen = null) => {
      const nextOpen = forceOpen ?? body.hidden;
      if (!nextOpen) { setOpen(false); return; }
      if (loading) return;
      loading = true;
      try { await fill(); } finally { loading = false; }
      setOpen(true);
    };
    const fill = async () => {
      const rev = await api(`/projects/${pid}/revisions/${row.id}`);
      const others = rows.filter(x => x.id !== row.id);
      let baseRev = null;
      if (compareBaseId) {
        baseRev = content.accepted?.id === compareBaseId ? content.accepted : await api(`/projects/${pid}/revisions/${compareBaseId}`).catch(() => null);
      }
      const basePicker = others.length ? h('label', { class: 'row small muted' }, msg('对照基准：'),
        h('select', { class: 'time-input', style: null, onchange: e => { compareBaseId = e.target.value; fill().catch(showError); } },
          h('option', { value: '', text: msg('仅看本版'), selected: !compareBaseId }),
          others.map(o => h('option', {
            value: o.id,
            text: `${short(o.id)}（${STATE[o.state]?.[0] ?? o.state} · ${SOURCE(o.source)}）`,
            selected: o.id === compareBaseId
          })))) : null;
      const struct = kind === 'storyboard' && baseRev ? storyboardDiff(baseRev, rev) : null;
      const diffNode = baseRev != null ? (struct
        ? h('div', { class: 'stack' }, struct, h('details', {}, h('summary', { class: 'small muted', text: msg('查看原始 JSON 文本差异') }), lineDiff(asText(baseRev), asText(rev))))
        : lineDiff(asText(baseRev), asText(rev)))
        : (renderValue ? renderValue(rev) : h('pre', { class: 'diff', text: asText(rev) }));
      body.replaceChildren(...[
        impactBox(rev.impact),
        checksBar(rev.checks),
        basePicker,
        diffNode
      ].filter(Boolean));
    };
    const [label, tone] = STATE[row.state] ?? [row.state, ''];
    viewButton = h('button', { class: 'small', text: row.state === 'accepted' ? msg('查看') : msg('对照'), onclick: () => toggle().catch(showError) });
    const buttons = [viewButton];
    if (row.state === 'candidate' && S.me?.canApprove) {
      buttons.push(h('button', {
        class: 'small primary', text: msg('采纳'), onclick: e => approveRevision(pid, row.id, content.accepted?.id ?? null, onChanged, e.currentTarget)
      }));
      buttons.push(h('button', {
        class: 'small danger', text: msg('退回'), onclick: e => rejectRevision(pid, row.id, kind, onChanged, e.currentTarget)
      }));
    }
    head = clickable(h('div', { class: 'meta' }, icon('chevron'), h('span', { class: 'badge ' + tone, text: label }), h('span', { class: 'mono', text: short(row.id) }),
      h('span', { text: SOURCE(row.source) }), h('span', { text: when(row.created) }), h('span', { text: msg('基于 ') + short(row.base) })),
      () => toggle().catch(showError), msg('点击展开内容'));
    const el = h('div', { class: 'version', 'data-rev-id': row.id },
      h('div', { class: 'row between' }, head, h('div', { class: 'row' }, buttons)),
      row.review?.note ? h('div', { class: row.state === 'rejected' ? 'note' : 'note-info' },
        (row.state === 'rejected' ? msg('退回意见：') : msg('采纳说明：')) + row.review.note, ' ',
        rememberFeedback(row.review.note, kind, { kind: 'revision', id: row.id })) : null,
      body);
    openers.set(row.id, async () => {
      await toggle(true);
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    if (!content.accepted && row.id === latestCandidateId) queueMicrotask(() => { toggle(true).catch(() => {}); });
    return el;
  }));
  panel.openRevision = async id => {
    const fn = openers.get(id);
    if (fn) await fn();
  };
  return panel;
}

// ── 交给 Agent & 左栏 Agent 动态 ────────────────────────────────────────
async function askAgent(kind, episode, initial = {}) {
  const kinds = Object.entries(KIND).map(([k, v]) => [k, v.label]);
  const form = await formDialog(msg('交给 Agent'), [
    { name: 'kind', label: msg('要做的内容'), type: 'select', options: kinds, value: kind ?? 'storyboard' },
    { name: 'episode', label: msg('集数（大纲、设定库不需要）'), type: 'number', value: episode ?? 1 },
    { name: 'instructions', label: msg('要求'), type: 'textarea', required: true, value: initial.instructions ?? '', placeholder: msg('例如：按原稿第一集写三镜分镜，台词逐字引用原稿。') },
    { name: 'prefs', label: msg('创作偏好'), type: 'select', options: [['apply', msg('使用适用的偏好')], ['skip', msg('本次任务跳过偏好')]] },
    { type: 'static', text: msg('任务会以当前已采纳的版本为输入。Agent 领取后按工种写作说明交稿，交回的稿件会出现在对应页面等你审核。') }
  ], msg('创建任务'));
  if (!form) return;
  const body = { kind: form.kind, instructions: form.instructions, skipPreferences: form.prefs === 'skip' };
  if (KIND[form.kind]?.episode) body.episode = Number(form.episode) || 1;
  try {
    const task = await api(`/projects/${S.project.projectId}/tasks`, { method: 'POST', body });
    toast(msg`已创建任务 ${short(task.id)}，${task.waiting?.message ?? ''}`);
    refreshPanel();
  } catch (error) { showError(error); }
}

const TASK = { queued: [msg('等待领取'), 'warn'], claimed: [msg('处理中'), 'info'], waiting_author: [msg('待你审核'), 'warn'], done: [msg('已完成'), 'ok'], cancelled: [msg('已取消'), ''] };

async function agentPanel() {
  const pid = S.project.projectId;
  const [hostsData, tasksData] = await Promise.all([api('/hosts'), api(`/projects/${pid}/tasks`)]);
  S.hostsOnline = hostsData.online;
  const level = { none: [msg('尚未握手'), ''], discovery: [msg('仅发现工具'), 'warn'], report: [msg('已握手'), 'info'], delivery: [msg('已交付过任务'), 'ok'] };
  const hosts = hostsData.hosts.map(host => {
    const [l, tone] = level[host.level] ?? [host.level, ''];
    const s = host.report?.supports ?? {};
    const caps = [[msg('能接单'), s.sessionClaim || s.autoClaim], [msg('自动接单'), s.autoClaim], [msg('可查询'), s.query]];
    return h('div', { class: 'agent-item' },
      h('div', { class: 'row between' }, h('b', { text: host.name }),
        h('span', { class: 'badge ' + (hostsData.online.includes(host.name) ? 'ok' : ''), text: hostsData.online.includes(host.name) ? msg('在线') : msg('离线') })),
      h('div', { class: 'row' }, h('span', { class: 'badge ' + tone, text: l }),
        host.report ? caps.map(([name, ok]) => h('span', { class: 'badge ' + (ok ? 'ok' : ''), text: ok ? name : name + msg('·待验证') })) : h('span', { class: 'badge', text: msg('能力待验证') })));
  });
  const tasks = tasksData.tasks.filter(t => t.status !== 'done' && t.status !== 'cancelled').reverse().slice(0, 20).map(t => {
    const [l, tone] = TASK[t.status] ?? [t.status, ''];
    const kindLabel = KIND[t.kind]?.label ?? (t.kind === 'board' ? msg('分镜（旧格式）') : t.kind);
    return h('div', { class: 'task-item' },
      h('div', { class: 'row between' }, h('span', {}, h('b', { text: kindLabel }), t.episode ? msg` · 第 ${t.episode} 集` : ''), h('span', { class: 'badge ' + tone, text: t.waiting?.label ?? l })),
      h('div', { class: 'small', text: t.instructions }),
      t.preferences?.length ? h('details', {}, h('summary', { text: msg('本轮创作偏好') }), t.preferences.map(p => h('div', { class: 'small', text: [scopeLabel[p.scope], 'v' + p.version, p.rule, p.condition].filter(Boolean).join(' · ') }))) : null,
      t.waiting ? h('div', { class: 'why ' + t.waiting.reason, text: t.waiting.message + (t.waiting.nextStep ? '。' + t.waiting.nextStep : '') }) : null,
      h('div', { class: 'row' },
        t.waiting?.retry ? h('button', {
          class: 'small', text: msg('继续派发'), onclick: e => act(e.currentTarget, async () => {
            await api('/projects/' + pid + '/tasks/' + t.id + '/dispatch', { method: 'POST', body: {} });
            await refreshPanel();
          })
        }) : null,
        S.me?.canApprove ? h('button', {
          class: 'small danger', text: msg('取消任务'), onclick: async e => {
            const btn = e.currentTarget;
            if (!await confirmDialog(msg('取消任务'), msg`取消任务「${kindLabel}${t.episode ? msg` · 第 ${t.episode} 集` : ''}」？未交付的任务将被撤回。`, msg('确认取消'), { danger: true })) return;
            act(btn, async () => {
              await api(`/projects/${pid}/tasks/${t.id}/cancel`, { method: 'POST', body: {} });
              toast(msg('已取消任务'));
              await refreshPanel();
              S.render?.({ quiet: true });
            });
          }
        }) : null),
      h('div', { class: 'row small muted' }, h('span', { class: 'mono', text: msg('任务 ') + short(t.id) }),
        h('button', { class: 'link small', text: msg('复制编号'), onclick: async () => toast(await copyText(t.id) ? msg('已复制任务编号') : msg('复制失败，请手动选择任务编号')) })));
  });
  const runs = (tasksData.runs ?? []).map(run => h('div', { class: 'task-item' },
    h('div', { class: 'row between' },
      h('span', {}, h('b', { text: run.kind === 'plan' ? msg('制作计划') : msg('Agent 执行') }), run.episode ? msg` · 第 ${run.episode} 集` : ''),
      h('span', { class: 'badge ' + (run.tone ?? 'info'), text: run.label ?? msg('进行中') })),
    h('div', { class: 'small', text: run.title }),
    run.target ? h('div', { class: 'small muted', text: msg`当前步骤：${run.target}` }) : null,
    run.message ? h('div', { class: 'why ' + (run.error ? 'waiting_config' : STATUS_TONE[run.status?.kind] ?? 'in_progress'), text: run.status ? planStatus(run) : run.message }) : null,
    run.status?.reason === 'final_review' ? h('a', { class: 'small', href: `#/p/${pid}/result/media/${run.status.mediaId}`, text: msg('直接审片') }) : null,
    h('div', { class: 'row' },
      (run.kind === 'plan' && run.error && S.me?.canApprove) ? h('button', {
        class: 'small primary', text: msg('重试'), onclick: e => act(e.currentTarget, async () => {
          await api(`/projects/${pid}/plans/${run.id}/control`, { method: 'POST', body: { action: 'retry_runner' } });
          toast(msg('已重试当前步')); await refreshPanel(); S.render?.({ quiet: true });
        })
      }) : null,
      (run.kind === 'plan' && S.me?.canApprove) ? h('button', {
        class: 'small', text: msg('暂停'), onclick: e => act(e.currentTarget, async () => {
          await api(`/projects/${pid}/plans/${run.id}/control`, { method: 'POST', body: { action: 'pause' } });
          toast(msg('已暂停计划')); await refreshPanel(); S.render?.({ quiet: true });
        })
      }) : null,
      (run.kind === 'plan' && S.me?.canApprove) ? h('button', {
        class: 'small danger', text: msg('取消'), onclick: async e => {
          const btn = e.currentTarget;
          if (!await confirmDialog(msg('取消制作计划'), msg`取消计划「${run.title}」？未交稿任务会一起撤回，已有素材保留。`, msg('确认取消'), { danger: true })) return;
          act(btn, async () => {
            await api(`/projects/${pid}/plans/${run.id}/control`, { method: 'POST', body: { action: 'cancel' } });
            toast(msg('已取消计划')); await refreshPanel(); S.render?.({ quiet: true });
          });
        }
      }) : null,
      (run.kind === 'media' && S.me?.canApprove) ? h('button', {
        class: 'small danger', text: msg('停止'), onclick: async e => {
          const btn = e.currentTarget;
          if (!await confirmDialog(msg('停止后台派单'), msg`停止「${run.title}」的后台派单与跟踪？已在外部发起的生成不会自动退款。`, msg('确认停止'), { danger: true })) return;
          act(btn, async () => {
            await api(`/projects/${pid}/runs/${encodeURIComponent(run.id)}/cancel`, { method: 'POST', body: {} });
            toast(msg('已停止该派单')); await refreshPanel();
          });
        }
      }) : null,
      run.href ? h('a', { class: 'link small', href: run.href, text: msg('打开制作计划') }) : null)));
  const activeTasksRaw = tasksData.tasks.filter(t => t.status !== 'done' && t.status !== 'cancelled');
  const runsRaw = tasksData.runs ?? [];
  const waitingMediaCount = S.media && route().tab === 'board'
    ? S.media.shots.reduce((n, s) => n + Object.values(s.uses).filter(u => u.waiting && u.waiting.reason !== 'waiting_config').length, 0)
    : 0;
  const blockedCount = runsRaw.filter(r => r.error || r.tone === 'bad').length
    + activeTasksRaw.filter(t => t.waiting?.retry || t.status === 'waiting_author').length;
  S.panelSummary = { active: runsRaw.length + activeTasksRaw.length + waitingMediaCount, blocked: blockedCount };
  const liveEl = $('#live');
  if (liveEl && S.project) {
    liveEl.className = 'live-pill' + (S.panelSummary.blocked ? ' bad' : S.panelSummary.active ? ' info' : S.liveOnline ? ' on' : '');
    if (liveEl.lastChild) liveEl.lastChild.textContent = liveLabel();
  }
  const onlineList = hostsData.hosts.filter(x => hostsData.online.includes(x.name));
  const agentSummary = onlineList.length
    ? msg`${onlineList.map(x => x.name).join('、')} 在线`
    : (hostsData.hosts.length ? msg('宿主当前离线') : msg('暂无宿主连接'));
  const activeItems = [...runs, ...tasks];
  return h('aside', { class: 'agent-panel activity-drawer', id: 'activity-drawer', 'aria-label': msg('任务与后台动态'), 'data-open': String(Boolean(S.drawerOpen)) },
    h('div', { class: 'drawer-head row between' },
      h('b', { text: msg('任务与后台动态') }),
      h('div', { class: 'row' },
        h('button', {
          type: 'button', class: 'small pin-btn',
          text: S.pinPanel ? msg('取消固定') : msg('固定右侧'),
          onclick: () => togglePinPanel()
        }),
        h('button', { type: 'button', class: 'small drawer-close', text: msg('关闭'), onclick: () => toggleActivityDrawer(false) }))),
    h('section', { class: 'card stack' },
      h('div', { class: 'row between' },
        h('div', { class: 'row' },
          h('span', { class: 'dot ' + (onlineList.length ? 'ok-dot' : 'muted-dot') }),
          h('span', { class: 'small', text: agentSummary })),
        h('button', { class: 'small primary', text: msg('交给 Agent'), onclick: () => { toggleActivityDrawer(false); askAgent(null, null); } })),
      hosts.length ? h('details', { class: 'small', 'data-keep': 'agent-caps' },
        h('summary', { class: 'muted clickable', text: msg`查看连接详情（${hosts.length}）` }),
        h('div', { class: 'agent-list' }, hosts)) : h('p', { class: 'muted small', text: msg('在 Cindy、Codex 或 Claude Code 安装 OpenBacklot 插件。') })),
    h('section', { class: 'card stack' }, h('h2', { text: msg`进行中的任务${activeItems.length ? `（${activeItems.length}）` : ''}` }),
      h('div', { class: 'task-list' }, activeItems.length ? activeItems : h('p', { class: 'muted small', text: msg('没有进行中的任务。') }))),
    mediaActivity());
}

function mediaActivity() {
  if (!S.media || route().tab !== 'board') return null;
  const items = S.media.shots.flatMap(s => Object.entries(s.uses).filter(([, u]) => u.waiting && u.waiting.reason !== 'waiting_config').map(([use, u]) =>
    h('div', { class: 'task-item' }, h('div', { class: 'row between' }, h('b', { text: msg`第 ${s.seq} 镜 · ${USE_LABEL[use]}` }),
      h('span', { class: 'badge ' + (WAIT_TONE[u.waiting.reason] ?? ''), text: { provider_unknown: msg('待核对'), stale_reserved: msg('预留超时'), in_progress: msg('生成中'), waiting_author: msg('待你审核'), waiting_grant: msg('待追加') }[u.waiting.reason] ?? u.waiting.reason })),
      h('div', { class: 'why ' + u.waiting.reason, text: u.waiting.message + (u.waiting.nextStep ? '。' + u.waiting.nextStep : '') }),
      h('button', { class: 'link small', text: msg('打开素材'), onclick: () => shotPanel(S.media.episode, s.id, s.seq, { use }) }))));
  const config = Object.entries(S.media.routes).filter(([, r]) => !r.ok).map(([cap, r]) =>
    h('div', { class: 'why waiting_config small', text: `${{ image: msg('出图'), video: msg('出片'), voice: msg('配音') }[cap]}：${r.reason}` }));
  return h('section', { class: 'card stack' }, h('h2', { text: msg('素材生成') }),
    items.length ? items : h('p', { class: 'muted small', text: msg('这一集没有生成中或待审的素材。') }), config);
}

let panelRefreshing = false;
async function refreshPanel() {
  const old = $('.agent-panel');
  if (!old || !S.project || panelRefreshing) return;
  panelRefreshing = true;
  try {
    const r = route();
    if (r.tab === 'board') {
      S.media = await api(`/projects/${S.project.projectId}/media/episodes/${r.episode ?? 1}`).catch(() => S.media);
    }
    const next = await agentPanel();
    const cur = $('.agent-panel');
    if (cur === old) {
      const taskScroll = $('.task-list', cur)?.scrollTop;
      const focusClose = document.activeElement === $('.drawer-close', cur);
      const scrollTop = cur.scrollTop;
      if ($('details[open]', cur) && $('details', next)) $('details', next).open = true;
      cur.replaceWith(next);
      next.scrollTop = scrollTop;
      if (taskScroll) $('.task-list', next).scrollTop = taskScroll;
      if (focusClose) $('.drawer-close', next)?.focus({ preventScroll: true });
    }
  } catch {}
  finally { panelRefreshing = false; }
}

// ── 页面：首页 ─────────────────────────────────────────────────────────
let lastHomeSnapshot = null;
async function homeView(r, quiet = false) {
  const [data, ws, tmpls, taskList] = await Promise.all([
    api('/projects'),
    api('/workspace').catch(() => ({ projectsRoot: '~/OpenBacklot', isDefault: true })),
    api('/templates').catch(() => ({ templates: [] })),
    api('/tasks?status=open').catch(() => ({ tasks: [] }))
  ]);
  if (route().view !== 'home') return false;
  const tasks = taskList.tasks ?? [];
  const snapshot = JSON.stringify([data, ws, tmpls, tasks]);
  if (quiet && (snapshot === lastHomeSnapshot || homeInteracting())) return false;
  lastHomeSnapshot = snapshot;
  S.projects = data;
  const rootForm = h('form', { class: 'row root-form' },
    h('input', { name: 'path', 'aria-label': msg('默认作品目录'), value: ws.isDefault ? '' : ws.projectsRoot, placeholder: ws.projectsRoot }),
    h('button', { text: msg('保存') }),
    ws.isDefault ? null : h('button', { type: 'button', class: 'link small', text: msg('恢复默认'), onclick: e => act(e.target, async () => { await api('/workspace', { method: 'POST', body: { path: null } }); render(); }) }));
  rootForm.addEventListener('submit', e => { e.preventDefault(); act(e.submitter, async () => {
    await api('/workspace', { method: 'POST', body: { path: rootForm.elements.path.value.trim() || null } }); render();
  }); });
  const rootCard = h('details', { class: 'workspace-folder', 'data-keep': 'workspace-root' },
    h('summary', {}, icon('folder'), msg('默认作品目录'), h('span', { title: ws.projectsRoot, text: ws.isDefault ? msg('系统默认') : ws.projectsRoot.split(/[\\/]/).filter(Boolean).at(-1) || ws.projectsRoot }), icon('chevron')),
    h('div', { class: 'stack' },
      h('p', { class: 'muted small', text: msg('新作品默认保存在这里的同名文件夹中。请选用 OpenBacklot 程序目录以外的位置。') }),
      rootForm));
  const dramaData = data.filter(p => p.mode !== 'edit');
  const pending = tasks.length ? h('div', { class: 'studio-list' }, tasks.map(t => h('a', { class: 'studio-row', href: `#/p/${t.projectId}/plan` },
    h('span', { class: 'studio-meta' }, h('b', { text: `${t.projectTitle} · ${KIND[t.kind]?.label ?? t.kind}${t.episode ? msg(' · 第 ') + t.episode + msg(' 集') : ''}` }),
      h('small', { text: t.waiting?.message ?? '' })),
    h('span', { class: 'badge ' + (TASK[t.status]?.[1] ?? ''), text: TASK[t.status]?.[0] ?? t.status }))))
    : null;
  const saveTemplateDialog = async p => {
    const form = await formDialog(msg`把《${p.title}》存为样板剧`, [
      { name: 'templateId', label: msg('样板标识（留空自动生成；填 last-tram 可覆盖展示《末班车》完整样板）'), value: p.title === '末班车' ? 'last-tram' : '', placeholder: msg('例如 last-tram 或留空') },
      { name: 'title', label: msg('样板展示标题'), value: p.title, required: true },
      { name: 'genre', label: msg('题材标签'), value: msg('短剧样板') },
      { name: 'logline', label: msg('一句话梗概（留空沿用大纲梗概）') }
    ], msg('打包存为样板'));
    if (!form) return;
    try {
      await api('/templates/from-project', {
        method: 'POST',
        body: {
          projectId: p.projectId,
          ...(form.templateId.trim() && { templateId: form.templateId.trim() }),
          title: form.title.trim(),
          ...(form.genre.trim() && { genre: form.genre.trim() }),
          ...(form.logline.trim() && { logline: form.logline.trim() })
        }
      });
      toast(msg`已将《${form.title.trim()}》存为完整素材样板`);
      render(r);
    } catch (error) { showError(error); }
  };
  const previewTemplate = t => {
    const typeName = { character: msg('角色'), scene: msg('场景'), prop: msg('道具'), style: msg('画风') };
    const assetsWithAny = t.preview.assets ?? [];
    const delivery = t.preview.delivery;
    const dlg = h('dialog', { class: 'wide' },
      h('div', { class: 'stack' },
        h('div', { class: 'row between' },
          h('div', {}, h('small', { class: 'muted', text: `${t.genre} · ${t.durationText}` }), h('h2', { text: msg`样板《${t.title}》` })),
          h('div', { class: 'row' },
            h('a', { class: 'btn small', href: `/api/templates/${encodeURIComponent(t.id)}/export-pack`, download: `${t.id}.obproj.zip`, text: msg('导出工程包') }),
            h('button', { class: 'small primary', text: msg('一键 Remix'), onclick: () => { dlg.close(); remixTemplate(t); } }),
            h('button', { class: 'small', text: msg('关闭'), onclick: () => dlg.close() }))),
        h('p', { text: t.logline }),
        h('div', { class: 'row filter-bar' },
          t.hasMedia ? h('span', { class: 'badge ok', text: msg`含完整素材与成片（${t.mediaCount} 个文件）` }) : null,
          t.tags.map(tag => h('span', { class: 'badge', text: tag }))),
        delivery?.videoUrl ? h('section', { class: 'card flat stack' },
          h('b', { class: 'small', text: msg`成片预览（${delivery.mode === 'final' ? msg('成片') : msg('预演剪辑')}）` }),
          h('div', { class: 'tmpl-delivery' },
            h('video', { controls: true, preload: 'metadata', src: delivery.videoUrl }),
            h('div', { class: 'stack' },
              h('p', { class: 'small muted', text: msg('可直接播放样板成片；一键 Remix 选「完整克隆含素材与成片」后，新作品将自带这版成片、全部设定图与分镜视频。') }),
              delivery.srtText ? h('details', {},
                h('summary', { class: 'clickable small', text: msg('查看随片字幕（SRT）') }),
                h('pre', { class: 'reading-script', text: delivery.srtText })) : null))) : null,
        assetsWithAny.length ? h('section', { class: 'card flat stack' },
          h('b', { class: 'small', text: msg`设定与素材画廊（${t.preview.assetCount} 项）` }),
          h('div', { class: 'tmpl-asset-grid' }, assetsWithAny.map(a => h('div', { class: 'tmpl-asset-card' },
            h('div', { class: 'row between' },
              h('b', { class: 'small', text: a.name }),
              h('span', { class: 'badge', text: typeName[a.type] ?? a.type })),
            (a.portraitUrl || a.sheetUrl) ? h('div', { class: 'tmpl-asset-media' },
              a.portraitUrl ? h('img', { src: a.portraitUrl, alt: msg`${a.name}定妆照`, loading: 'lazy' }) : null,
              a.sheetUrl ? h('img', { src: a.sheetUrl, alt: msg`${a.name}设定图`, loading: 'lazy' }) : null) : null,
            a.voiceUrl ? h('audio', { class: 'tmpl-audio', controls: true, preload: 'metadata', src: a.voiceUrl }) : null,
            a.description ? h('p', { class: 'small muted', text: a.description }) : null)))) : null,
        h('section', { class: 'card flat stack' },
          h('b', { class: 'small', text: msg`第 1 集分镜与镜头素材（${t.preview.shotCount} 镜）` }),
          h('div', { class: 'tmpl-shot-list' }, t.preview.shots.map(s => {
            const hasShotMedia = Boolean(s.videoUrl || s.firstFrameUrl || s.voiceUrl);
            return h('div', { class: 'tmpl-shot-card' },
              h('div', { class: 'stack' },
                h('b', { class: 'small', text: msg`第 ${s.seq} 镜 · ${s.duration}s · ${s.framing}/${s.camera}` }),
                (s.scene || s.characters?.length) ? h('small', { class: 'muted', text: [s.scene, s.characters?.join(' / ')].filter(Boolean).join(' · ') }) : null,
                h('p', { class: 'small', text: s.action }),
                s.line ? h('p', { class: 'small', text: `${s.speaker ? s.speaker + '：' : ''}「${s.line}」` }) : null,
                s.image_prompt ? h('details', {},
                  h('summary', { class: 'clickable small muted', text: msg('画面提示词') }),
                  h('p', { class: 'small muted', text: s.image_prompt })) : null),
              hasShotMedia ? h('div', { class: 'tmpl-shot-media' },
                s.videoUrl ? h('video', { controls: true, preload: 'metadata', src: s.videoUrl }) : null,
                s.firstFrameUrl ? h('img', { src: s.firstFrameUrl, alt: msg`第 ${s.seq} 镜首帧`, loading: 'lazy' }) : null,
                s.voiceUrl ? h('audio', { class: 'tmpl-audio', controls: true, preload: 'metadata', src: s.voiceUrl }) : null) : h('span', { class: 'small muted', text: msg('（本镜仅含分镜文案，无媒体文件）') }));
          }))),
        h('details', { class: 'card flat' },
          h('summary', { class: 'clickable small', text: msg('展开第 1 集原稿全文') }),
          h('pre', { class: 'reading-script', text: t.preview.script }))));
    dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  };
  const remixTemplate = async t => {
    const modeOptions = t.hasMedia
      ? [
        ['full_media', msg('完整克隆含素材与成片（保留剧本、分镜、设定图、配音、镜头视频与成片）')],
        ['full', msg('仅克隆剧本与分镜文本（不复制媒体文件，适合换角/重新生成）')],
        ['style_only', msg('仅套用画风与节奏偏好（留空剧本，自己从头写故事）')]
      ]
      : [
        ['full', msg('完整克隆（保留剧本、角色与分镜，直接可改可拍）')],
        ['style_only', msg('仅套用画风与节奏偏好（留空剧本，自己从头写故事）')]
      ];
    const form = await formDialog(msg`基于《${t.title}》一键 Remix`, [
      { name: 'title', label: msg('新作品名称'), value: msg`${t.title}·二创`, required: true },
      { name: 'path', label: msg('作品文件夹（可空，默认建在 ') + ws.projectsRoot + msg(' 下）'), placeholder: msg('留空自动在默认作品目录创建') },
      { name: 'mode', label: msg('克隆方式'), type: 'select', options: modeOptions }
    ], msg('创建并进入作品'));
    if (!form) return;
    try {
      const res = await api('/projects/remix', {
        method: 'POST',
        body: { templateId: t.id, title: form.title.trim(), ...(form.path.trim() && { path: form.path.trim() }), mode: form.mode }
      });
      toast(msg`已克隆样板《${t.title}》${res.mediaCount ? msg`（含 ${res.mediaCount} 个素材文件）` : ''}`);
      go(`#/p/${res.projectId}/${res.mode === 'style_only' ? 'kickoff' : 'plan'}`);
    } catch (error) { showError(error); }
  };
  const removeCustomTemplate = async t => {
    if (!await confirmDialog(msg('删除自定义样板'), msg`确认删除本地样板《${t.title}》及其保存的样板媒体缓存？原作品文件夹不会受影响。`, msg('删除样板'), { danger: true })) return;
    try {
      await api(`/templates/${encodeURIComponent(t.id)}/delete`, { method: 'POST', body: {} });
      toast(msg`已删除自定义样板《${t.title}》`);
      render(r);
    } catch (error) { showError(error); }
  };
  const importProjectPackDialog = async () => {
    const form = await formDialog(msg('导入工程包（.obproj.zip）'), [
      { name: 'file', label: msg('选择脱敏工程包文件（.obproj.zip / .zip）'), type: 'file', accept: '.zip,application/zip', required: true },
      { name: 'title', label: msg('导入后展示名称（留空沿用包内标题）') },
      { name: 'remixNow', label: msg('导入方式'), type: 'select', value: '0', options: [['0', msg('存为本地样板，稍后预览或 Remix')], ['1', msg('导入并立即创建二创作品')]] }
    ], msg('导入工程包'));
    if (!form?.file) return;
    try {
      const qs = new URLSearchParams();
      if (form.title.trim()) qs.set('title', form.title.trim());
      if (form.remixNow === '1') qs.set('remixNow', '1');
      const res = await apiRaw('/templates/import-pack-raw' + (qs.toString() ? '?' + qs.toString() : ''), form.file, 'application/zip');
      if (res.project?.projectId) {
        toast(msg`已导入工程包并创建作品《${res.project.title || res.template.title}》`);
        go(`#/p/${res.project.projectId}/plan`);
      } else {
        toast(msg`已导入工程包《${res.template.title}》`);
        render(r);
      }
    } catch (error) { showError(error); }
  };
  const templatesSection = tmpls.templates?.length ? h('section', { class: 'home-section' },
    h('div', { class: 'home-section-head' },
      h('h2', { text: msg('短剧样板') }),
      h('button', { class: 'small quiet', text: msg('导入工程包'), onclick: importProjectPackDialog })),
    h('div', { class: 'template-grid' }, tmpls.templates.map(template => {
      // Only translate the built-in catalog descriptions, never a user's remix or script.
      const t = !template.custom && ['last-tram', 'next-door'].includes(template.id)
        ? { ...template, title: msg(template.title), genre: msg(template.genre), durationText: msg(template.durationText), logline: msg(template.logline) }
        : template;
      const cover = ['last-tram', 'next-door'].includes(t.id) && !t.custom ? t.id : 'custom';
      const preview = () => previewTemplate(t);
      return h('article', { class: 'template-card' },
        h('button', { class: 'template-art ' + cover, 'aria-label': msg('预览') + t.title, onclick: preview },
          cover === 'custom' ? brandIcon() : null),
        h('div', { class: 'template-info' },
          h('h3', { text: t.title }),
          h('p', { class: 'template-meta', text: [t.genre, t.durationText, t.hasMedia ? msg`${t.mediaCount} 个素材` : ''].filter(Boolean).join(' · ') }),
          h('p', { class: 'template-logline', text: t.logline, title: t.logline }),
          h('div', { class: 'row template-actions' },
            h('button', { class: 'small', text: msg('预览'), title: t.hasMedia ? msg('预览成片与素材') : msg('预览剧本与分镜'), onclick: preview }),
            h('button', { class: 'small remix', text: msg('一键 Remix'), onclick: () => remixTemplate(t) }),
            h('a', { class: 'btn small', href: `/api/templates/${encodeURIComponent(t.id)}/export-pack`, download: `${t.id}.obproj.zip`, text: msg('导出包') }),
            t.custom ? h('button', { class: 'small danger', text: msg('删除样板'), onclick: () => removeCustomTemplate(t) }) : null)));
    }))) : null;
  const openProjectDialog = async () => {
    const form = await formDialog(msg('打开已有项目'), [
      { name: 'path', label: msg('作品文件夹路径（含 openbacklot.json）'), required: true, placeholder: pathJoin(ws.projectsRoot, msg('破狼')) }
    ], msg('打开'));
    if (!form?.path?.trim()) return;
    try {
      const p = await api('/projects/open', { method: 'POST', body: { path: form.path.trim() } });
      go(p.mode === 'edit' ? `#/studio/${p.projectId}` : `#/p/${p.projectId}/plan`);
    } catch (error) { showError(error); }
  };
  const createImportDialog = async () => {
    const form = await formDialog(msg('新建作品并导入原稿'), [
      { name: 'title', label: msg('作品名（不填文件夹时必填，也用作文件夹名）'), placeholder: msg('例如：末班车') },
      { name: 'path', label: msg('作品文件夹（可留空，默认建在 ') + ws.projectsRoot + msg(' 下）'), placeholder: msg('留空使用默认目录') },
      { name: 'file', label: msg('原稿文件（txt / md / fountain，可先不选）'), type: 'file', accept: '.txt,.md,.fountain,text/plain,text/markdown' }
    ], msg('新建并进入开局引导'));
    if (!form) return;
    try {
      const body = {};
      if (form.path?.trim()) body.path = form.path.trim();
      if (form.title?.trim()) body.title = form.title.trim();
      if (!body.path && !body.title) throw new Error(msg('请填写作品名，或指定作品文件夹'));
      const p = await api('/projects/create', { method: 'POST', body });
      if (form.file) await api(`/projects/${p.projectId}/originals`, { method: 'POST', body: { name: form.file.name, base64: await fileBase64(form.file) } });
      go(`#/p/${p.projectId}/kickoff`);
    } catch (error) { showError(error); }
  };
  const exportProjectPackAction = p => {
    const a = document.createElement('a');
    a.href = `/api/projects/${encodeURIComponent(p.projectId)}/export-pack`;
    a.download = `${p.title || p.projectId}.obproj.zip`;
    document.body.append(a);
    a.click();
    a.remove();
    toast(msg`正在导出《${p.title}》脱敏工程包`);
  };
  const projectsSection = projectGallery(data, {
    onTemplate: saveTemplateDialog, onExportPack: exportProjectPackAction, onMove: moveDialog, onDelete: deleteDialog,
    onOpen: openProjectDialog, onFavorite: refreshSidebar
  });
  const actions = h('div', { class: 'home-actions' },
    h('button', { type: 'button', class: 'quiet', title: msg('打开本地作品'), onclick: openProjectDialog }, icon('folder'), msg('打开本地作品')),
    h('button', { type: 'button', class: 'quiet', onclick: createImportDialog }, icon('upload'), msg('导入剧本')),
    h('button', { type: 'button', class: 'quiet', onclick: importProjectPackDialog }, icon('layers'), msg('导入工程包')),
    h('button', { type: 'button', class: 'quiet', onclick: () => createSpecialtyDialog('mv') }, icon('studio'), msg('新建专项 / 模板')),
    h('button', { type: 'button', class: 'primary', onclick: quickStartDialog }, icon('plus'), msg('新建作品')));
  frame(r, [[msg('工作台')]], h('div', { class: 'home' },
    h('header', { class: 'home-head' }, h('h1', { text: msg('全部作品') }), actions),
    pending ? h('details', { class: 'home-pending', 'data-keep': 'pending-tasks' },
      h('summary', {}, icon('production'), msg('在途与待处理'), h('span', { class: 'home-count', text: String(tasks.length) }), icon('chevron')), pending) : null,
    projectsSection, templatesSection, rootCard));
}

// Keep drafts, the open menu and keyboard focus in place during background updates.
function homeInteracting() {
  const form = $('.root-form');
  const path = form?.elements.path;
  return Boolean((path && path.value !== path.defaultValue) ||
    $('.ws-shell[data-mobile-open="true"], dialog[open], .ui-menu[open]') ||
    document.activeElement?.closest('.ws-shell'));
}

// ── 内容编辑、写作说明与页面视图 ─────────────────────────────────────────
const contentUrl = (kind, episode) => `/projects/${S.project.projectId}/content/${kind}${episode ? '?episode=' + episode : ''}`;
const OWN_DIRECT = new Set(['outline', 'episode']);

async function saveOwn(kind, episode, body) {
  try {
    const res = await api(contentUrl(kind, episode), { method: 'POST', body });
    toast(res.autoApproved ? msg('已保存并生效') : msg('已保存为候选'));
    const why = (res.warnings ?? []).find(w => /未能直接生效/.test(w.message));
    if (why) showError(new Error(why.message));
    return true;
  } catch (error) { showError(error); return false; }
}

async function editContent(kind, episode, content, { label } = {}) {
  const base = content.accepted;
  const candidates = (content.revisions ?? []).filter(r => r.state === 'candidate');
  const startFrom = base?.id ?? null;
  const options = [[base?.id ?? '', base ? msg`已采纳版 ${short(base.id)}` : msg('空白')]].concat(candidates.map(c => [c.id, msg`候选 ${short(c.id)}（${SOURCE(c.source)}）`]));
  const startRev = async id => id ? api(`/projects/${S.project.projectId}/revisions/${id}`) : null;
  const first = await startRev(startFrom);
  const isText = kind === 'episode';
  const form = await formDialog(msg`编辑${label ?? KIND[kind].label}${episode ? msg(' · 第 ') + episode + msg(' 集') : ''}`, [
    { name: 'base', label: msg('基于'), type: 'select', options, value: startFrom ?? '' },
    { name: 'body', label: isText ? msg('剧本全文（逐字保存）') : msg('内容（JSON，结构见“写作说明”）'), type: 'textarea', code: !isText, value: first ? asText(first) : (isText ? '' : '{}'), required: true },
    { type: 'static', text: OWN_DIRECT.has(kind) ? msg('你自己写的内容保存后直接生效，不需要再审核。若“基于”选的不是你开始编辑时的版本，内容不会自动合并。')
      : msg('保存后成为一份新的候选，需要在下方版本列表中采纳才生效。若“基于”选的不是你开始编辑时的版本，内容不会自动合并。') }
  ], OWN_DIRECT.has(kind) ? msg('保存并生效') : msg('保存为候选'));
  if (!form) return false;
  const body = { expectedBase: form.base || null, operationId: opId() };
  if (isText) body.text = form.body;
  else { try { body.value = JSON.parse(form.body); } catch { showError(new Error(msg('内容不是有效的 JSON'))); return false; } }
  return saveOwn(kind, episode, body);
}

async function uploadContent(kind, episode, content) {
  const isText = kind === 'episode';
  const form = await formDialog(msg`上传${KIND[kind].label}${episode ? msg(' · 第 ') + episode + msg(' 集') : ''}`, [
    { name: 'file', label: isText ? msg('剧本文件（txt / md，逐字保存）') : msg('大纲文件（JSON，结构见“写作说明”）'), type: 'file', accept: isText ? '.txt,.md,.fountain,text/plain,text/markdown' : '.json,application/json', required: true },
    { type: 'static', text: msg('你自己上传的内容直接生效，替换当前已采纳的版本（旧版本保留在版本列表里）。') }
  ], msg('上传并生效'));
  if (!form?.file) return false;
  const raw = await form.file.text();
  const body = { expectedBase: content.accepted?.id ?? null, operationId: opId() };
  if (isText) body.text = raw;
  else { try { body.value = JSON.parse(raw); } catch { showError(new Error(msg('文件不是有效的 JSON'))); return false; } }
  return saveOwn(kind, episode, body);
}

async function guideDialog(kind) {
  const g = await api('/writing-guide/' + kind + '?projectId=' + encodeURIComponent(S.project.projectId));
  const dialog = h('dialog', {}, h('div', { class: 'stack' }, h('h2', { text: msg`写作说明 · ${g.title ?? KIND[kind]?.label}` }),
    g.preferences?.length ? h('section', {}, h('h3', { text: msg('本环节创作偏好') }),
      g.preferences.map(p => h('p', { text: [scopeLabel[p.scope], p.rule, p.condition].filter(Boolean).join(' · ') }))) : null,
    h('pre', { class: 'reading-script small', text: g.instructions ?? '' }),
    h('details', {}, h('summary', { text: msg('输出结构') }), h('pre', { class: 'diff', text: JSON.stringify(g.outputSchema ?? {}, null, 2) })),
    h('details', {}, h('summary', { text: msg('示例') }), h('pre', { class: 'diff', text: JSON.stringify(g.example ?? {}, null, 2) })),
    h('div', { class: 'dialog-actions' }, h('button', { text: msg('关闭'), onclick: () => dialog.close() }))));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog); dialog.showModal();
}

function storyNavigation(r) {
  const links = [['story', msg('分集剧本'), 'script'], ['outline', msg('故事大纲'), 'outline'], ['director', msg('导演设定'), 'director'], ['originals', msg('原始文稿'), 'original']];
  const active = r.tab === 'script' ? 'story' : r.tab;
  return h('nav', { class: 'story-nav', 'aria-label': msg('故事与剧本') },
    links.map(([tab, label, glyph]) => h('a', {
      href: `#/p/${encodeURIComponent(r.id)}/${tab}/${r.episode || 1}`,
      'aria-current': active === tab ? 'page' : null
    }, icon(glyph), label)));
}

async function contentPage(r, kind, { title, renderAccepted, episodes, preloadedContent = null } = {}) {
  const episode = KIND[kind].episode ? r.episode : null;
  const pid = S.project.projectId;
  const [content, originalsData] = await Promise.all([
    preloadedContent ? Promise.resolve(preloadedContent) : api(contentUrl(kind, episode)),
    kind === 'episode' ? api(`/projects/${pid}/originals`).catch(() => null) : Promise.resolve(null)
  ]);
  const reload = () => render();
  const acc = content.accepted;
  const candidates = (content.revisions ?? []).filter(x => x.state === 'candidate');
  const latestRev = candidates.length ? await api(`/projects/${pid}/revisions/${candidates.at(-1).id}`).catch(() => null) : null;
  if (latestRev) content.latestCandidate = latestRev;
  const versionsEl = versionsPanel(content, { kind, onChanged: reload, render: renderAccepted ? rev => renderAccepted(rev, content, originalsData) : null });
  const versionsDrawer = h('details', { class: 'versions-drawer', 'data-keep': `versions-${kind}`, open: Boolean(!acc || candidates.length) },
    h('summary', {},
      icon('chevron'), h('span', { text: msg`版本记录 · ${content.revisions?.length ?? 0}` }),
      h('span', { class: 'small muted', text: candidates.length ? msg`${candidates.length} 个待审核` : msg('对比改动') })),
    versionsEl);
  const pendingBanner = pendingCandidateBanner({
    pid, kind, acc, content, candidates, latestRev, onChanged: reload,
    onInspect: id => { versionsDrawer.open = true; versionsEl.openRevision?.(id); }
  });
  const stateKey = acc ? 'accepted' : (candidates.length ? 'candidate' : null);
  const [stateLabel, stateTone] = stateKey ? (STATE[stateKey] ?? [stateKey, '']) : [null, null];
  const shownAssets = kind === 'assets' ? acc ?? latestRev : null;
  const exportLink = (format, label) => h('a', {
    class: 'btn small', role: 'menuitem', download: '',
    href: `/api/projects/${encodeURIComponent(pid)}/assets/export?revision=${encodeURIComponent(shownAssets.id)}&format=${format}`,
    text: label
  });
  const hasShots = Boolean((acc ?? latestRev)?.value?.shots?.length);
  const edit = async () => { if (await editContent(kind, episode, content)) reload(); };
  const uploadBatch = () => openBatchUploadDialog({ project: S.project, mode: kind, episode: episode ?? 1, onDone: reload }).catch(showError);
  const isBoard = kind === 'storyboard';
  const storyPage = ['episode', 'director', 'outline'].includes(kind);
  const boardPreview = isBoard ? h('button', {
    type: 'button', title: msg('🎞 0 费用动态故事板 · 用定妆和分镜卡配合本机配音预看节奏'),
    onclick: e => runAnimaticPreview(episode ?? 1, e.currentTarget)
  }, icon('play'), msg('动态故事板')) : null;
  const headBar = h('header', { class: 'page-heading content-heading' + (kind === 'storyboard' ? ' storyboard-heading' : '') },
    h('div', { class: 'page-head-title' },
      h('h1', {}, title, stateLabel ? h('span', { class: 'badge ' + stateTone, text: stateLabel }) : null),
      episodes ?? null),
    h('div', { class: 'toolbar' },
      isBoard && hasShots ? h('a', { class: 'btn', href: `#/studio/drama/${encodeURIComponent(pid)}/${episode}`, title: msg('编辑本集时间轴、镜头与配乐') }, icon('studio'), msg('视频 Studio')) : null,
      kind === 'assets' ? h('button', { type: 'button', onclick: uploadBatch }, icon('upload'), msg('批量导入')) : null,
      h('button', { class: 'primary', onclick: () => askAgent(kind, episode) }, icon('spark'), acc ? msg('请 Agent 修改') : msg('请 Agent 起草')),
      moreMenu([
        boardPreview,
        isBoard ? h('button', { type: 'button', onclick: uploadBatch }, icon('upload'), msg('批量上传镜头素材')) : null,
        h('button', { text: msg('手动编辑 JSON/全文'), onclick: edit }),
        OWN_DIRECT.has(kind) ? h('button', { text: msg('上传本地文件'), onclick: async () => { if (await uploadContent(kind, episode, content)) reload(); } }) : null,
        shownAssets && acc ? exportLink('zip', msg('导出设定与已采纳素材（ZIP）')) : null,
        shownAssets ? exportLink('json', acc ? msg('导出设定文字（JSON）') : msg('导出候选设定文字（JSON）')) : null,
        h('button', { text: msg('写作说明'), onclick: () => guideDialog(kind) }),
      ], msg('更多操作'))));
  const hasBody = Boolean(acc || (latestRev && renderAccepted));
  const detailView = hasBody && ((kind === 'storyboard' && S.boardDetailSeq != null) || (kind === 'assets' && S.assetDetailName != null));
  const kindLabel = KIND[kind].label;
  const renderedBody = acc ? renderAccepted(acc, content, originalsData) : (latestRev && renderAccepted
    ? h('div', { class: 'stack' },
      h('div', { class: 'row between' },
        h('span', { class: 'badge warn', text: msg`待审核候选预览 · ${short(latestRev.id)}` }),
        h('span', { class: 'small muted', text: msg('当前展示最新待审候选，点上方「采纳最新版」后即正式生效') })),
      renderAccepted(latestRev, content, originalsData))
    : content.revisions?.length
      ? h('div', { class: 'empty', text: msg('还没有采纳的版本，可在下方查看候选与改动。') })
      : h('div', { class: 'empty content-empty' },
        icon(KIND[kind].icon),
        h('h2', { text: msg`还没有${kindLabel}` }),
        h('p', { text: msg('从已有内容开始，或请 Agent 起草第一版。') }),
        h('button', { onclick: edit }, icon('plus'), msg('手动编写'))));
  if (detailView) {
    return h('div', { class: 'stack production-page' }, pendingBanner, renderedBody);
  }
  return h('div', { class: 'stack production-page', 'data-kind': kind },
    headBar,
    storyPage ? storyNavigation(r) : null,
    pendingBanner,
    kind === 'storyboard' ? checksBar(acc ? content.checks : latestRev?.checks, boardCheckActions(episode, (acc ?? latestRev)?.id)) : checksBar(content.checks, {
      onFixAgent: errors => askAgent(kind, episode, {
        instructions: msg`请修复${KIND[kind]?.label ?? kind}${episode ? msg`第 ${episode} 集` : ''}的检查错误：\n` + errors.map(x => `- ${x.where ? `[${x.where}] ` : ''}${x.message}`).join('\n')
      })
    }),
    renderedBody,
    content.revisions?.length ? versionsDrawer : null);
}

function directorView(rev) {
  return renderDirectorDashboard(rev);
}

function outlineView(rev) {
  const v = rev.value ?? {};
  const eps = v.episodes ?? [];
  if (!v.logline && !v.premise && !eps.length) return h('article', { class: 'card' }, h('pre', { class: 'diff', text: asText(rev) }));
  return h('div', { class: 'stack' },
    (v.logline || v.premise || v.opening || v.hook || v.selling_points || v.highlights) ? h('div', { class: 'outline-summary-grid' },
      (v.logline || v.premise) ? h('section', { class: 'card flat stack' }, h('h3', { text: msg('故事梗概') }), v.logline ? h('p', { text: v.logline }) : null, v.premise ? h('p', { class: 'small muted', text: v.premise }) : null) : null,
      (v.opening || v.hook) ? h('section', { class: 'card flat stack' }, h('h3', { text: msg('开场钩子') }), h('p', { class: 'small', text: textOf(v.opening ?? v.hook) })) : null,
      (v.selling_points || v.highlights) ? h('section', { class: 'card flat stack' }, h('h3', { text: msg('核心看点') }), h('p', { class: 'small', text: textOf(v.selling_points ?? v.highlights) })) : null) : null,
    v.characters?.length ? h('section', { class: 'card flat stack' },
      h('h3', { text: msg`主要人物（${v.characters.length}）` }),
      h('div', { class: 'row filter-bar' }, v.characters.map(c => h('span', {
        class: 'badge',
        title: typeof c === 'object' ? (c.description ?? '') : '',
        text: typeof c === 'string' ? c : `${c.name ?? ''}${c.role ? ' · ' + c.role : ''}${c.description ? '：' + String(c.description).slice(0, 26) : ''}`
      })))) : null,
    eps.length ? h('div', { class: 'outline-ep-grid' }, eps.map((e, i) => h('article', { class: 'outline-ep-card' },
      h('b', { text: msg`第 ${e.no ?? e.episode ?? i + 1} 集 ${e.title ?? ''}` }),
      e.summary ? h('p', { class: 'small', text: e.summary }) : null,
      e.cliffhanger ? h('p', { class: 'small muted', text: msg('落点：') + e.cliffhanger }) : null))) : null);
}

const TYPE = { character: msg('角色'), scene: msg('场景'), prop: msg('道具'), style: msg('风格'), location: msg('场景') };
const ASSET_FIELDS = [['appearance', msg('外貌')], ['costume', msg('锁定词')], ['personality', msg('性格')], ['voice', msg('音色')], ['catchphrase', msg('口头禅')]];
function assetThumb(media, name, onOpen = assetPanel) {
  const entry = media.assets.find(x => x.name === name);
  const u = entry?.uses?.portrait;
  const shown = u ? acceptedOf(u) ?? latestOf(u) : null;
  const pending = Object.values(entry?.uses ?? {}).reduce((n, x) => n + pendingCandidates(x).length, 0);
  const thumb = h('button', { class: 'asset-thumb media-open', title: msg('定妆照、多视图与声音样本'), onclick: () => onOpen(name) },
    shown ? mediaElement(shown, { controls: false }) : h('span', { class: 'shot-empty' }, h('b', { text: msg('定妆照') }), h('span', { text: msg('点击导入或生成') })),
    pending ? h('span', { class: 'media-count', text: msg`${pending} 待审` }) : null);
  const sheet = entry?.uses?.sheet;
  const voice = entry?.uses?.voice_sample;
  if (!sheet && !voice) return thumb;
  const sheetBtn = sheet ? (() => {
    const acc = acceptedOf(sheet);
    const [text, tone] = !u?.accepted ? [msg('多视图 · 先采纳定妆照'), '']
      : pendingCandidates(sheet).length ? [msg('多视图 · 待审'), 'warn']
      : acc ? (acc.current === false ? [msg('多视图 · 基于旧定妆照'), 'warn'] : [msg('多视图 · 已采纳'), 'ok'])
      : [msg('多视图 · 未生成'), ''];
    return h('button', { class: 'small asset-sheet ' + tone, text, title: msg('正面、侧面、背面全身，以已采纳的定妆照为准'), onclick: () => onOpen(name, { use: 'sheet' }) });
  })() : null;
  const voiceBtn = voice ? (() => {
    const acc = acceptedOf(voice);
    const [text, tone] = pendingCandidates(voice).length ? [msg('声音样本 · 待审'), 'warn']
      : acc ? [msg('声音样本 · 已采纳'), 'ok']
      : [msg('声音样本 · 未上传'), ''];
    return h('button', { class: 'small asset-sheet ' + tone, text, title: msg('角色配音音色参考样本'), onclick: () => onOpen(name, { use: 'voice_sample' }) });
  })() : null;
  return h('div', { class: 'asset-media' }, thumb, sheetBtn, voiceBtn);
}
function assetBody(a) {
  const fields = ASSET_FIELDS.filter(([k]) => typeof a[k] === 'string' && a[k].trim());
  if (!fields.length) return [a.description ? h('p', { class: 'pre-line small', text: a.description }) : null];
  return [h('dl', { class: 'kv' }, fields.flatMap(([k, label]) => [h('dt', { text: label }), h('dd', { text: a[k] })]))];
}
function assetsView(rev, content, { media } = {}) {
  const rawList = Array.isArray(rev.value) ? rev.value : (rev.value?.assets ?? []);
  if (!rawList.length) return h('div', { class: 'empty', text: msg('设定库为空。') });
  const editable = Boolean(content && rev.id === content.accepted?.id);
  const counts = {};
  for (const a of rawList) counts[a.type ?? 'other'] = (counts[a.type ?? 'other'] ?? 0) + 1;
  let filter = S.assetFilter ?? 'all';
  if (filter !== 'all' && !counts[filter]) filter = 'all';
  const filtered = () => filter === 'all' ? rawList : rawList.filter(a => (a.type ?? 'other') === filter);
  const openAssetDetail = (name, { mode = S.assetDetailMode ?? 'edit', use = null } = {}) => {
    S.panel?.destroy?.();
    S.assetEditing = false;
    S.assetDetailName = name;
    S.selectedAssetName = name;
    S.assetDetailMode = mode;
    if (use !== undefined) S.assetDetailMediaUse = use;
    render({ quiet: true });
    scrollTo(0, 0);
  };
  const closeAssetDetail = () => {
    S.panel?.destroy?.();
    S.assetEditing = false;
    S.assetDetailName = null;
    render({ quiet: true });
  };

  const detailAsset = S.assetDetailName != null ? rawList.find(x => x.name === S.assetDetailName) : null;
  if (S.assetDetailName != null && !detailAsset) S.assetDetailName = null;

  if (detailAsset) {
    const a = detailAsset;
    const list = filtered().some(x => x.name === a.name) ? filtered() : rawList;
    const idx = list.findIndex(x => x.name === a.name);
    const prevAsset = idx > 0 ? list[idx - 1].name : null;
    const nextAsset = idx >= 0 && idx + 1 < list.length ? list[idx + 1].name : null;
    const canMedia = Boolean(media && a.type !== 'style');
    const detailMode = (S.assetDetailMode === 'media' && canMedia) ? 'media' : 'edit';
    const openInlineAssetMedia = (_n, opts = {}) => openAssetDetail(a.name, { mode: 'media', use: opts.use ?? null });
    const thumb = canMedia ? assetThumb(media, a.name, openInlineAssetMedia) : null;
    const entry = canMedia ? media.assets.find(x => x.name === a.name) : null;
    const voiceMedia = entry?.uses?.voice_sample ? acceptedOf(entry.uses.voice_sample) ?? latestOf(entry.uses.voice_sample) : null;

    let bodyContent;
    if (detailMode === 'media') {
      const host = h('section', { class: 'card mp-embedded-host' }, h('div', { class: 'muted small', text: msg('正在加载形象与声音工作区…') }));
      assetPanel(a.name, { use: S.assetDetailMediaUse, container: host, hideHeader: true }).catch(err => {
        host.replaceChildren(h('div', { class: 'empty', text: err?.message ?? msg('素材加载失败') }));
      });
      bodyContent = host;
    } else {
      let mainCard;
      if (S.assetEditing && editable) {
        const editKeys = [...ASSET_FIELDS, ['description', msg('描述')]];
        const inputs = {};
        const form = h('form', { class: 'card detail-form-card' },
          h('div', { class: 'row between' },
            h('b', { text: msg`编辑设定：${a.name}` }),
            h('button', { type: 'button', class: 'small', text: msg('取消编辑'), onclick: () => { S.assetEditing = false; render({ quiet: true }); } })),
          editKeys.map(([k, label]) => {
            const inp = h('textarea', { rows: 3, value: typeof a[k] === 'string' ? a[k] : '' });
            inputs[k] = inp;
            return h('label', { class: 'field' }, h('span', { text: label }), inp);
          }),
          h('div', { class: 'detail-form-actions' },
            h('span', { class: 'muted small', text: msg('保存后将提交为新候选版本') }),
            h('button', { class: 'primary', text: msg('保存为候选') })));
        form.addEventListener('submit', e => { e.preventDefault(); act(e.submitter, async () => {
          const nextAssets = structuredClone(rawList);
          const targetIdx = nextAssets.findIndex(x => x.name === a.name);
          if (targetIdx < 0) return;
          for (const [k, inp] of Object.entries(inputs)) {
            const val = inp.value.trim();
            if (val) nextAssets[targetIdx][k] = val;
            else delete nextAssets[targetIdx][k];
          }
          const value = Array.isArray(rev.value) ? nextAssets : { ...rev.value, assets: nextAssets };
          await saveOwn('assets', null, { value, expectedBase: content.accepted?.id ?? null });
          S.assetEditing = false;
          render();
        }); });
        mainCard = form;
      } else {
        mainCard = h('section', { class: 'card detail-form-card' },
          h('div', { class: 'row between' },
            h('b', { text: msg('设定文案与制作参数') }),
            editable ? h('button', { type: 'button', class: 'small', text: msg('编辑文字'), onclick: () => { S.assetEditing = true; render({ quiet: true }); } }) : null),
          ...assetBody(a));
      }

      const refPane = h('aside', { class: 'detail-ref-pane' },
        h('div', { class: 'row between' },
          h('b', { text: a.type === 'style' ? msg('画风参考说明') : msg('形象、多视图与声音参考') }),
          thumb ? h('button', { type: 'button', class: 'small', text: msg('管理素材'), onclick: () => openAssetDetail(a.name, { mode: 'media' }) }) : null),
        thumb ? thumb : h('p', { class: 'muted small', text: a.type === 'style' ? msg('全局风格条目无需单独生图，将作为全剧出图/出片的统一样式约束。') : msg('当前仅展示设定文字，采纳设定库后可生成或上传定妆照与音色样本。') }),
        voiceMedia ? h('div', { class: 'detail-continuity-box' },
          h('b', { class: 'small', text: msg('音色样本试听') }),
          mediaElement(voiceMedia, { controls: true })) : null);
      bodyContent = h('div', { class: 'detail-split' }, h('div', { class: 'detail-main-pane' }, mainCard), refPane);
    }

    return h('div', { class: 'detail-page' },
      h('header', { class: 'detail-topbar' },
        h('div', { class: 'detail-topbar-row' },
          h('div', { class: 'detail-title-group' },
            h('button', { type: 'button', class: 'small', 'aria-label': msg('返回设定库'), onclick: closeAssetDetail }, icon('back'), msg('资产库')),
            h('h2', { text: a.name ?? msg('（未命名）') }),
            h('span', { class: 'badge', text: TYPE[a.type] ?? a.type ?? msg('设定') }),
            h('span', { class: 'muted small', text: `${idx + 1} / ${list.length}` })),
          h('div', { class: 'toolbar' },
            canMedia ? h('div', { class: 'detail-mode-tabs', role: 'tablist' },
              h('button', { type: 'button', role: 'tab', 'aria-selected': String(detailMode === 'edit'), text: msg('设定文案'), onclick: () => openAssetDetail(a.name, { mode: 'edit' }) }),
              h('button', { type: 'button', role: 'tab', 'aria-selected': String(detailMode === 'media'), text: msg('形象与音色'), onclick: () => openAssetDetail(a.name, { mode: 'media' }) })) : null,
            prevAsset ? h('button', { type: 'button', class: 'small', text: msg('‹ 上一项'), onclick: () => openAssetDetail(prevAsset) }) : null,
            nextAsset ? h('button', { type: 'button', class: 'small', text: msg('下一项 ›'), onclick: () => openAssetDetail(nextAsset) }) : null,
            h('button', { type: 'button', class: 'small', text: msg('请 Agent 调整'), onclick: () => askAgent('assets', null, { instructions: msg`请调整设定「${a.name}」：` }) }))),
        list.length > 1 ? h('div', { class: 'detail-seq-strip' }, list.map(x => h('button', {
          type: 'button',
          class: 'seq-pill' + (x.name === a.name ? ' is-active' : ''),
          text: x.name ?? msg('（未命名）'),
          onclick: () => openAssetDetail(x.name)
        }))) : null),
      bodyContent);
  }

  const filterBar = h('div', { class: 'filter-bar production-filters', role: 'group', 'aria-label': msg('筛选设定类别') });
  const styleHost = h('div', { class: 'stack' });
  const gallery = h('div', { class: 'asset-gallery' });
  const paintGallery = () => {
    const defs = [['all', msg`全部 ${rawList.length}`], ...Object.entries(counts).map(([k, n]) => [k, `${TYPE[k] ?? k} ${n}`])];
    filterBar.replaceChildren(...defs.map(([k, label]) => h('button', {
      type: 'button', class: 'small chip', 'aria-pressed': String(filter === k), text: label,
      onclick: () => { filter = k; S.assetFilter = k; paintGallery(); }
    })));
    const visible = filtered();
    const styleItems = visible.filter(a => a.type === 'style');
    const visualItems = visible.filter(a => a.type !== 'style');
    styleHost.replaceChildren(...styleItems.map(a => h('button', {
      type: 'button',
      class: 'asset-style-strip',
      onclick: () => openAssetDetail(a.name)
    },
      h('div', { class: 'asset-style-strip-body' },
        h('div', { class: 'row' },
          h('span', { class: 'badge info', text: TYPE[a.type] ?? msg('风格') }),
          h('b', { text: a.name ?? msg('整体画风') })),
        h('small', { text: a.description || a.appearance || msg('点击查看与编辑全局视觉风格定调') })),
      icon('chevron'))));
    styleHost.hidden = !styleItems.length;
    gallery.replaceChildren(...visualItems.map(a => {
      const entry = media ? media.assets.find(x => x.name === a.name) : null;
      const u = entry?.uses?.portrait;
      const shown = u ? acceptedOf(u) ?? latestOf(u) : null;
      const pending = entry ? Object.values(entry.uses ?? {}).reduce((n, x) => n + pendingCandidates(x).length, 0) : 0;
      const hasSheet = Boolean(acceptedOf(entry?.uses?.sheet));
      const hasVoice = Boolean(acceptedOf(entry?.uses?.voice_sample));
      const summaryText = a.appearance || a.description || '';
      return h('button', {
        type: 'button',
        class: 'asset-tile',
        onclick: () => openAssetDetail(a.name)
      },
        h('div', { class: 'asset-tile-media' + (shown ? '' : ' is-empty') },
          shown
            ? mediaElement(shown, { controls: false })
            : h('div', { class: 'asset-tile-empty' }, icon(a.type === 'character' ? 'director' : a.type === 'prop' ? 'models' : 'assets'), h('span', { text: msg('待补形象') })),
          h('span', { class: 'asset-tile-type', text: TYPE[a.type] ?? a.type ?? msg('设定') }),
          pending ? h('span', { class: 'media-count', text: msg`${pending} 待审` }) : null),
        h('div', { class: 'asset-tile-body' },
          h('div', { class: 'asset-tile-meta' },
            h('b', { text: a.name ?? msg('（未命名）') }),
            summaryText ? h('small', { class: 'muted', text: String(summaryText).slice(0, 80) }) : null),
          (hasSheet || hasVoice) ? h('div', { class: 'asset-tile-badges' },
            hasSheet ? h('span', { class: 'badge ok', text: msg('多视图') }) : null,
            hasVoice ? h('span', { class: 'badge ok', text: msg('音色') }) : null) : null));
    }));
    gallery.hidden = !visualItems.length;
  };
  paintGallery();
  return h('div', { class: 'stack asset-collection' }, filterBar, styleHost, gallery);
}

function scriptView(rev, _content, originalsData) {
  const originals = originalsData?.originals ?? [];
  const mainCard = h('article', { class: 'card script-paper' }, h('pre', { class: 'reading-script', text: rev.text ?? '' }));
  if (!originals.length) return mainCard;
  let hideRef = preferences.getItem('openbacklot.hideScriptRef') === '1';
  let refIdx = 0;
  const wrap = h('div', { class: 'script-split' + (hideRef ? '' : ' has-ref') });
  const paint = () => {
    wrap.className = 'script-split' + (hideRef ? '' : ' has-ref');
    if (hideRef) {
      wrap.replaceChildren(h('div', { class: 'stack' },
        h('div', { class: 'row between' },
          h('span', { class: 'muted small', text: msg('原稿对照已收起') }),
          h('button', { type: 'button', class: 'small', text: msg('展开原文对照'), onclick: () => { hideRef = false; preferences.setItem('openbacklot.hideScriptRef', '0'); paint(); } })),
        mainCard));
      return;
    }
    const orig = originals[refIdx] ?? originals[0];
    const picker = originals.length > 1 ? h('select', {
      class: 'small',
      onchange: e => { refIdx = Number(e.target.value); paint(); }
    }, originals.map((o, i) => h('option', { value: String(i), selected: i === refIdx, text: o.name }))) : h('b', { class: 'small', text: msg`原文对照 · ${orig.name}` });
    const refPane = h('aside', { class: 'script-ref-pane' },
      h('div', { class: 'row between' },
        picker,
        h('button', { type: 'button', class: 'small', text: msg('收起'), onclick: () => { hideRef = true; preferences.setItem('openbacklot.hideScriptRef', '1'); paint(); } })),
      h('pre', { class: 'reading-script small', text: orig.text ?? msg('（非文本原稿）') }));
    wrap.replaceChildren(mainCard, refPane);
  };
  paint();
  return wrap;
}

const SHOT_INFO = [['script_line', msg('剧本原句')], ['source', msg('剧本原句')], ['basis', msg('剧情依据')], ['light', msg('主光')], ['camera_motive', msg('运镜动机')],
  ['emotion', msg('情绪起落')], ['first_frame_source', msg('首帧来源')], ['first_frame', msg('首帧')], ['image_prompt', msg('首帧提示词')], ['video_prompt', msg('视频提示词')]];
function parseBatchShot(shot) {
  const prompt = String(shot?.video_prompt || '');
  if (!/镜头\s*1\s*【[^】]+】/u.test(prompt) || !/镜头\s*2\s*【[^】]+】/u.test(prompt)) return null;
  const marks = [...prompt.matchAll(/镜头\s*(\d+)\s*【([^】]*)】/gu)];
  const parts = marks.map((mark, i) => {
    const body = prompt.slice(mark.index + mark[0].length, marks[i + 1]?.index ?? prompt.length).split(/【(?:落幅|声音|音频)】/u)[0].trim();
    const time = /^\s*(\d+(?:\.\d+)?)\s*[–—~至到-]\s*(\d+(?:\.\d+)?)\s*秒\s*[：:]\s*/u.exec(body);
    const raw = (time ? body.slice(time[0].length) : body).replace(/@图片\d+/gu, '').replace(/\n?竖屏9:16[\s\S]*$/u, '').trim();
    return { no: Number(mark[1]), framing: mark[2].trim(), time: time ? `${time[1]}–${time[2]}s` : null, text: raw };
  });
  const mark = re => (re.exec(prompt)?.[1] || '').trim();
  return { parts, incoming: mark(/【接入】([^\n【]+)/u), outgoing: mark(/【落幅】([^\n【]+)/u) };
}
async function loadEpisodeScriptRef(projectId, episode) {
  if (!S.scriptRefCache) S.scriptRefCache = new Map();
  const key = `${projectId}:${episode}`;
  if (S.scriptRefCache.has(key)) return S.scriptRefCache.get(key);
  const promise = Promise.all([
    api(`/projects/${encodeURIComponent(projectId)}/content/episode?episode=${episode}`).catch(() => null),
    api(`/projects/${encodeURIComponent(projectId)}/originals`).catch(() => null)
  ]).then(([scriptContent, origData]) => ({
    scriptText: scriptContent?.accepted?.text ?? scriptContent?.latestCandidate?.text ?? '',
    originals: origData?.originals ?? []
  }));
  S.scriptRefCache.set(key, promise);
  return promise;
}

function collectShotScriptQueries(shot, lines) {
  const queries = [];
  for (const k of ['script_line', 'source', 'source_text']) {
    const v = typeof shot[k] === 'string' ? shot[k].trim() : '';
    if (v.length >= 2) queries.push(v);
  }
  for (const l of lines) {
    const raw = typeof l === 'string' ? l : (l.text ?? l.line ?? '');
    const clean = String(raw).replace(/^[^：:]{1,10}[：:]/, '').trim();
    if (clean.length >= 4) queries.push(clean.slice(0, 18));
  }
  if (shot.scene) {
    const sc = String(shot.scene).trim();
    if (sc.length >= 2) queries.push(sc);
  }
  return [...new Set(queries)];
}

function buildHighlightedScriptNodes(rawText, queries) {
  const text = String(rawText || '');
  if (!text) return { matches: [], pre: h('div', { class: 'empty', text: msg('本集暂未保存剧本文稿。') }) };
  const rows = text.split('\n');
  const normQs = queries.map(q => q.replace(/[“”"'「」『』\s]/g, '').slice(0, 12)).filter(q => q.length >= 3);
  const matchedIdx = new Set();
  const matches = [];
  rows.forEach((line, idx) => {
    const clean = line.replace(/[“”"'「」『』\s]/g, '');
    if (!clean) return;
    if (normQs.some(q => clean.includes(q))) {
      matchedIdx.add(idx);
      if (matches.length < 5) matches.push({ idx, text: line.trim() });
    }
  });
  let firstMatchEl = null;
  const pre = h('div', { class: 'detail-ref-script' }, rows.map((line, idx) => {
    if (matchedIdx.has(idx)) {
      const mark = h('div', { class: 'ref-match-line', text: line || ' ' });
      if (!firstMatchEl) firstMatchEl = mark;
      return mark;
    }
    return h('div', { text: line || ' ' });
  }));
  if (firstMatchEl) queueMicrotask(() => { try { firstMatchEl.scrollIntoView({ block: 'center' }); } catch {} });
  return { matches, pre };
}

function shotCardMediaSummary(entry) {
  if (!entry) return null;
  const slots = Object.entries(entry.uses ?? {}).filter(([u]) => u !== 'first_frame' || entry.shotOptions?.firstFrame);
  if (slots.some(([, u]) => u.waiting?.reason === 'in_progress')) return [msg('生成中'), 'info'];
  const wait = slots.map(([, u]) => u.waiting).find(w => w && w.reason !== 'waiting_config');
  const video = acceptedOf(entry.uses?.video);
  const frame = entry.shotOptions?.firstFrame ? acceptedOf(entry.uses?.first_frame) : null;
  const pending = slots.reduce((n, [, u]) => n + pendingCandidates(u).length, 0);
  if (video) return [video.current === false ? msg('视频旧版') : msg('视频已采纳'), video.current === false ? 'warn' : 'ok'];
  if (pending > 0) return [msg`待审 ${pending}`, 'warn'];
  if (wait?.reason === 'waiting_portrait') return [msg('缺定妆照'), 'warn'];
  if (frame) return [msg('首帧已采纳'), 'ok'];
  if (slots.some(([, u]) => u.versions?.length > 0)) return [msg('待采纳'), ''];
  return [msg('待生成'), ''];
}

function storyboardView(rev, content, { editable, media, episode = 1 } = {}) {
  const shots = rev.value?.shots ?? [];
  if (!shots.length) return h('div', { class: 'empty', text: msg('这一版没有镜头。') });
  const per = rev.checks?.byShot ?? content?.checks?.byShot ?? {};
  const batchBySeq = new Map(shots.map((s, i) => [s.seq ?? i + 1, parseBatchShot(s)]));
  const hasBatchShots = [...batchBySeq.values()].some(Boolean);
  const openShotDetail = (seq, { mode = S.boardDetailMode ?? 'edit', use = null } = {}) => {
    S.panel?.destroy?.();
    S.boardDetailSeq = seq;
    S.boardSelectedSeq = seq;
    S.boardDetailMode = mode;
    if (use !== undefined) S.boardDetailMediaUse = use;
    render({ quiet: true });
    scrollTo(0, 0);
  };
  const closeShotDetail = () => {
    S.panel?.destroy?.();
    S.boardDetailSeq = null;
    S.boardSelectedSeq = null;
    render({ quiet: true });
  };
  const launchStudio = (_shot, seq, initialWorkspace) => () => {
    const q = initialWorkspace ? `?tool=${encodeURIComponent(initialWorkspace)}` : '';
    go(`#/studio/drama/${encodeURIComponent(S.project.projectId)}/${episode}/${seq}${q}`);
  };

  // ── 二级详情页（点击任意分镜卡进入，页内双栏工作区，不使用弹窗）────────────────────
  const detailIdx = S.boardDetailSeq != null ? shots.findIndex((s, i) => (s.seq ?? i + 1) === S.boardDetailSeq) : -1;
  if (S.boardDetailSeq != null && detailIdx < 0) S.boardDetailSeq = null;

  if (detailIdx >= 0) {
    const shot = shots[detailIdx];
    const seq = shot.seq ?? detailIdx + 1;
    const batch = batchBySeq.get(seq);
    const c = per[seq] ?? { errors: [], warnings: [] };
    const { pending, justified, advisory } = warningGroups(c.warnings);
    const entry = media ? (media.shots.find(s => s.id === shot.id) ?? media.shots.find(s => s.seq === seq)) : null;
    const lines = Array.isArray(shot.lines) ? shot.lines : shot.dialogue ? [shot.dialogue] : shot.line ? [shot.line] : [];
    const prevShotObj = detailIdx > 0 ? shots[detailIdx - 1] : null;
    const nextShotObj = detailIdx + 1 < shots.length ? shots[detailIdx + 1] : null;
    const prevSeq = prevShotObj ? (prevShotObj.seq ?? detailIdx) : null;
    const nextSeq = nextShotObj ? (nextShotObj.seq ?? detailIdx + 2) : null;
    const hasVideo = Boolean(entry?.uses?.video?.versions?.length);
    const mediaTag = shotCardMediaSummary(entry);
    const fixReady = Boolean(rev.id === content?.accepted?.id && content?.latestCandidate && (c.errors?.length ?? 0) > 0 && !(content.latestCandidate.checks?.errors?.length) && !warningGroups(content.latestCandidate.checks?.warnings).pending.length && S.me?.canApprove);

    const basicKeys = ['scene', 'scene_view', 'framing', 'shot_size', 'camera', 'movement', 'duration'];
    const mainKeys = ['action', 'description'];
    const promptKeys = ['first_frame_source', 'first_frame', 'image_prompt', 'video_prompt'];
    const entries = Object.entries(shot).filter(([k, v]) => k !== 'seq' && k !== 'id' && (typeof v === 'string' || typeof v === 'number'));
    const inputs = {};
    const makeField = ([k, v]) => {
      const valStr = v == null ? '' : String(v);
      const isPrompt = k === 'image_prompt' || k === 'video_prompt';
      const long = mainKeys.includes(k) || promptKeys.slice(1).includes(k) || valStr.length > 36;
      const inp = long
        ? h('textarea', { rows: k === 'video_prompt' ? 8 : k === 'image_prompt' ? 4 : 3, value: valStr, readOnly: !editable, placeholder: isPrompt ? msg('暂未填写提示词') : null })
        : h('input', { type: typeof v === 'number' ? 'number' : 'text', step: typeof v === 'number' ? 'any' : null, value: valStr, readOnly: !editable });
      inputs[k] = { input: inp, orig: v ?? '' };
      if (isPrompt) {
        return h('div', { class: 'field' },
          h('div', { class: 'row between' },
            h('span', { text: fieldLabel(k) }),
            h('button', { type: 'button', class: 'small', text: msg('复制'), onclick: async () => {
              const txt = inp.value.trim();
              if (!txt) return toast(msg('提示词为空'));
              if (await copyText(txt)) toast(msg`已复制${fieldLabel(k)}`);
            } })),
          inp);
      }
      return h('label', { class: 'field' }, h('span', { text: fieldLabel(k) }), inp);
    };
    const pick = keys => entries.filter(([k]) => keys.includes(k)).sort(([a], [b]) => keys.indexOf(a) - keys.indexOf(b)).map(makeField);
    const used = new Set([...basicKeys, ...mainKeys, ...promptKeys]);
    const extra = entries.filter(([k]) => !used.has(k)).map(makeField);
    const basicNodes = pick(basicKeys), mainNodes = pick(mainKeys);
    const promptEntryMap = new Map(entries.filter(([k]) => promptKeys.includes(k)));
    if (!promptEntryMap.has('image_prompt')) promptEntryMap.set('image_prompt', shot.image_prompt ?? '');
    if (!promptEntryMap.has('video_prompt')) promptEntryMap.set('video_prompt', shot.video_prompt ?? '');
    const promptNodes = promptKeys.filter(k => promptEntryMap.has(k)).map(k => makeField([k, promptEntryMap.get(k)]));
    const charsText = textOf(shot.characters);
    const propsText = textOf(shot.prop_refs);

    const diagCard = (c.errors?.length || c.warnings?.length) ? h('section', { class: 'card flat stack' },
      h('div', { class: 'row between' },
        h('b', { text: msg('本镜检查') }),
        fixReady ? h('button', {
          type: 'button', class: 'small primary', text: msg`采纳修复版 ${short(content.latestCandidate.id)}`,
          onclick: e => approveRevision(S.project.projectId, content.latestCandidate.id, content.accepted?.id ?? null, () => render(), e.currentTarget)
        }) : null),
      checksBar(c, boardCheckActions(episode, rev.id, seq))) : null;

    const formCard = h('form', { class: 'detail-form-card' },
      (basicNodes.length || charsText || propsText) ? h('section', { class: 'detail-section-card' },
        h('div', { class: 'detail-section-head' },
          h('b', { text: msg('机位与节奏') }),
          h('span', { class: 'small muted', text: [charsText ? msg`出场：${charsText}` : null, propsText ? msg`道具：${propsText}` : null].filter(Boolean).join(' · ') })),
        basicNodes.length ? h('div', { class: 'detail-meta-grid' }, basicNodes) : null) : null,
      (mainNodes.length || lines.length || batch) ? h('section', { class: 'detail-section-card' },
        h('div', { class: 'detail-section-head' },
          h('b', { text: msg('画面动作与台词') }),
          lines.length ? h('span', { class: 'badge', text: msg`${lines.length} 句台词` }) : null),
        mainNodes.length ? h('div', { class: 'stack' }, mainNodes) : null,
        lines.length ? h('div', { class: 'detail-lines-box' },
          h('b', { class: 'small muted', text: msg('本镜台词') }),
          lines.map(l => h('div', {}, typeof l === 'string' ? l : [h('b', { text: (l.speaker ?? l.character ?? '') + '：' }), l.text ?? l.line ?? '']))) : null,
        batch ? h('div', { class: 'stack' },
          h('b', { class: 'small', text: msg`连场拆解（共 ${batch.parts.length} 个连续画面）` }),
          h('div', { class: 'shot-batch' },
            batch.parts.map(p => h('div', { class: 'shot-batch-item' },
              h('span', { class: 'shot-batch-tag', text: msg`画面${p.no}${p.framing ? ` · ${p.framing}` : ''}${p.time ? ` · ${p.time}` : ''}` }),
              h('span', { text: p.text }))),
            (batch.incoming || batch.outgoing) ? h('div', { class: 'shot-batch-handoff small muted' },
              batch.incoming ? h('div', { text: msg`接入：${batch.incoming}` }) : null,
              batch.outgoing ? h('div', { text: msg`落幅：${batch.outgoing}` }) : null) : null)) : null) : null,
      promptNodes.length ? h('section', { class: 'detail-section-card detail-prompts-box' },
        h('div', { class: 'detail-section-head' },
          h('b', { text: msg('生成提示词（首帧 / 视频）') }),
          h('span', { class: 'small muted', text: msg('支持直接微调或一键复制') })),
        promptNodes) : null,
      extra.length ? h('details', { class: 'versions-drawer' },
        h('summary', {}, h('span', { text: msg`更多技术字段（${extra.length} 项）` }), h('span', { class: 'small muted', text: msg('接戏状态 / 光线 / 机位备注') })),
        h('div', { class: 'detail-meta-grid' }, extra)) : null,
      (() => {
        const lockedList = Array.isArray(shot.locked_fields) ? shot.locked_fields : [];
        const lockCheck = h('input', { type: 'checkbox', checked: true });
        formCard._autoLockInput = lockCheck;
        return h('div', { class: 'detail-form-actions' },
          editable
            ? [
              h('div', { class: 'stack' },
                h('label', { class: 'row small' }, lockCheck, h('span', { text: msg('锁定本次修改的字段（防止 Agent 批量润色覆盖）') })),
                lockedList.length ? h('div', { class: 'row small muted' },
                  h('span', { class: 'badge warn', text: msg`已锁定：${lockedList.join('、')}` }),
                  h('button', {
                    type: 'button', class: 'small', text: msg('解除本镜锁定'),
                    onclick: e => act(e.currentTarget, async () => {
                      await api(`/projects/${S.project.projectId}/episodes/${episode}/shots/${seq}`, {
                        method: 'POST', body: { patch: { locked_fields: [] }, expectedBase: content.accepted?.id ?? null, operationId: opId() }
                      });
                      toast(msg('已解除本镜人工锁定（已存为分镜候选）'));
                      render({ quiet: true });
                    })
                  })
                ) : h('span', { class: 'muted small', text: msg('修改后保存将提交为分镜新候选') })
              ),
              h('div', { class: 'row' },
                h('button', { type: 'button', class: 'small', text: msg('重置改动'), onclick: () => { for (const { input, orig } of Object.values(inputs)) input.value = String(orig); } }),
                h('button', { class: 'primary', text: msg('保存此镜为新候选') }))
            ]
            : h('span', { class: 'muted small', text: msg('当前展示候选预览，采纳此版本后可在线修改字段') }));
      })());

    formCard.addEventListener('submit', e => {
      e.preventDefault();
      if (!editable) return;
      const patch = {};
      for (const [k, { input, orig }] of Object.entries(inputs)) {
        if (input.value !== String(orig)) patch[k] = typeof orig === 'number' ? Number(input.value) : input.value;
      }
      if (!Object.keys(patch).length) return toast(msg('没有改动'));
      const autoLock = Boolean(formCard._autoLockInput?.checked);
      act(e.submitter, async () => {
        await api(`/projects/${S.project.projectId}/episodes/${episode}/shots/${seq}`, {
          method: 'POST', body: { patch, ...(autoLock && { autoLock: true }), expectedBase: content.accepted?.id ?? null, operationId: opId() }
        });
        toast(autoLock ? msg('已保存并锁定本次修改字段') : msg('已保存为分镜候选'));
        render({ quiet: true });
      });
    });

    // 右侧常驻检视面板：有画面时默认优先展示监视器预览与衔接，可一键切剧本对照
    const hasAnyMedia = Boolean(entry && (acceptedOf(entry.uses?.video) || latestOf(entry.uses?.video) || acceptedOf(entry.uses?.first_frame) || latestOf(entry.uses?.first_frame)));
    let refTab = S.boardDetailRefTab ?? (hasAnyMedia ? 'media' : 'script');
    let refSource = S.boardDetailRefSource ?? 'script';
    const refPane = h('aside', { class: 'detail-ref-pane' });
    const queries = collectShotScriptQueries(shot, lines);
    const paintRefPane = async () => {
      const tabBar = h('div', { class: 'detail-ref-tabs' },
        h('button', { type: 'button', class: 'small', 'aria-selected': String(refTab === 'media'), text: msg('预览与衔接'), onclick: () => { refTab = 'media'; S.boardDetailRefTab = 'media'; paintRefPane().catch(showError); } }),
        h('button', { type: 'button', class: 'small', 'aria-selected': String(refTab === 'script'), text: msg('剧本与原稿'), onclick: () => { refTab = 'script'; S.boardDetailRefTab = 'script'; paintRefPane().catch(showError); } }));

      if (refTab === 'media') {
        const video = entry ? acceptedOf(entry.uses?.video) ?? latestOf(entry.uses?.video) : null;
        const frame = entry?.shotOptions?.firstFrame ? acceptedOf(entry.uses?.first_frame) ?? latestOf(entry.uses?.first_frame) : null;
        const previewMedia = video ?? frame;
        const whoList = String(shot.characters ?? '').split(/[、,，\s]+/).map(x => x.trim()).filter(Boolean);
        const castChips = whoList.map(name => {
          const assetEntry = S.assetMedia?.assets?.find(x => x.name === name);
          const p = assetEntry?.uses?.portrait ? acceptedOf(assetEntry.uses.portrait) ?? latestOf(assetEntry.uses.portrait) : null;
          return h('button', {
            type: 'button',
            class: 'detail-cast-chip',
            title: msg`查看 ${name} 设定详情`,
            onclick: () => {
              S.assetDetailName = name;
              S.assetDetailMode = 'media';
              go(`#/p/${S.project.projectId}/assets`);
            }
          },
            p?.kind === 'image' ? h('img', { src: mediaUrl(p.id), alt: name }) : null,
            h('span', { text: name }));
        });
        const prevBatch = prevSeq != null ? batchBySeq.get(prevSeq) : null;
        const nextBatch = nextSeq != null ? batchBySeq.get(nextSeq) : null;
        refPane.replaceChildren(...[
          tabBar,
          previewMedia
            ? h('div', { class: 'detail-media-preview' }, mediaElement(previewMedia, { controls: true }))
            : h('div', { class: 'empty small', text: entry ? msg('本镜尚未生成视频或首帧，可点左侧或下方按钮前往生成/上传。') : msg('采纳分镜后即可生成或上传本镜素材。') }),
          entry ? shotMediaStatus(entry, use => openShotDetail(seq, { mode: 'media', use })) : null,
          h('div', { class: 'row' },
            entry ? h('button', { type: 'button', class: 'small primary', text: msg('进入素材与审片页'), onclick: () => openShotDetail(seq, { mode: 'media' }) }) : null,
            h('button', { type: 'button', class: 'small', text: msg('3D 走位舞台'), onclick: launchStudio(shot, seq, 'stage') })),
          (prevShotObj || nextShotObj) ? h('div', { class: 'detail-continuity-box' },
            h('b', { text: msg('前后镜头衔接参考') }),
            prevShotObj ? h('div', {}, h('b', { text: msg`← 上一镜 #${prevSeq}：` }),
              prevBatch?.outgoing ? msg`落幅「${prevBatch.outgoing}」 ` : '',
              textOf(prevShotObj.action ?? prevShotObj.description ?? '').slice(0, 90)) : null,
            nextShotObj ? h('div', {}, h('b', { text: msg`→ 下一镜 #${nextSeq}：` }),
              nextBatch?.incoming ? msg`接入「${nextBatch.incoming}」 ` : '',
              textOf(nextShotObj.action ?? nextShotObj.description ?? '').slice(0, 90)) : null) : null,
          castChips.length ? h('div', { class: 'stack' },
            h('b', { class: 'small', text: msg('本镜出场角色（点击查看设定）') }),
            h('div', { class: 'detail-cast-row' }, castChips)) : null
        ].filter(Boolean));
        return;
      }

      const bodySlot = h('div', { class: 'stack' }, h('div', { class: 'muted small', text: msg('正在加载剧本与原稿对照…') }));
      refPane.replaceChildren(tabBar, bodySlot);
      const refData = await loadEpisodeScriptRef(S.project.projectId, episode);
      if (S.boardDetailSeq !== seq || refTab === 'media') return;
      const origList = refData.originals ?? [];
      const matchedOrig = origList.find(o => o.episodes?.some(ep => Number(ep.no) === Number(episode))) ?? origList[0];
      const hasOrig = Boolean(matchedOrig);
      const activeText = (refSource === 'orig' && hasOrig) ? (matchedOrig.text ?? '') : (refData.scriptText || '');
      const { matches, pre } = buildHighlightedScriptNodes(activeText, queries);
      bodySlot.replaceChildren(...[
        h('div', { class: 'row between' },
          h('div', { class: 'row' },
            h('button', { type: 'button', class: 'small chip', 'aria-pressed': String(refSource !== 'orig' || !hasOrig), text: msg('本集剧本'), onclick: () => { refSource = 'script'; S.boardDetailRefSource = 'script'; paintRefPane(); } }),
            hasOrig ? h('button', { type: 'button', class: 'small chip', 'aria-pressed': String(refSource === 'orig'), text: msg('锁定原稿'), onclick: () => { refSource = 'orig'; S.boardDetailRefSource = 'orig'; paintRefPane(); } }) : null),
          h('span', { class: 'muted small', text: matches.length ? msg`已定位 ${matches.length} 处关联` : msg`第 ${episode} 集正文` })),
        matches.length ? h('div', { class: 'ref-match-box' },
          h('b', { text: msg('本镜关联原文片段') }),
          matches.slice(0, 3).map(m => h('div', { text: m.text }))) : null,
        pre
      ].filter(Boolean));
    };

    const detailMore = moreMenu([
      h('button', { text: msg('创建 Agent 改稿任务'), onclick: () => askAgent('storyboard', episode, { instructions: msg`请调整第 ${episode} 集第 #${seq} 镜：` }) }),
      h('button', { text: msg('3D 走位舞台'), onclick: launchStudio(shot, seq, 'stage') }),
      h('button', { text: msg('角色试音·配音台'), onclick: launchStudio(shot, seq, 'voice') }),
      h('button', { text: msg('复制 @ 引用标签'), onclick: async () => {
        const tag = formatContextMention({ projectId: S.project.projectId, episode: media?.episode ?? episode ?? 1, shotSeq: seq, shotId: shot.id });
        if (await copyText(tag)) toast(msg('已复制引用：') + tag);
      } })
    ], msg('更多'));

    const titleMeta = [shot.duration ? `${shot.duration}s` : null, shot.scene ? textOf(shot.scene) : null, (shot.framing || shot.shot_size) ? textOf(shot.framing ?? shot.shot_size) : null, (shot.camera || shot.movement) ? textOf(shot.camera ?? shot.movement) : null].filter(Boolean).join(' · ');
    const detailMode = S.boardDetailMode === 'media' ? 'media' : 'edit';
    const promptSummaryBlock = (label, raw) => {
      const text = typeof raw === 'string' ? raw.trim() : '';
      return h('div', { class: 'stack' },
        h('div', { class: 'row between' },
          h('b', { class: 'small', text: label }),
          text ? h('button', { type: 'button', class: 'small', text: msg('复制'), onclick: async () => { if (await copyText(text)) toast(msg`已复制${label}`); } }) : null),
        h('pre', { class: 'prompt-readonly', text: text || msg('（未填写）') }));
    };
    const mediaPromptsCard = h('aside', { class: 'detail-ref-pane' },
      h('div', { class: 'detail-section-head' },
        h('b', { text: msg('本镜分镜与提示词') }),
        h('button', { type: 'button', class: 'small', text: editable ? msg('编辑提示词 →') : msg('查看分镜 →'), onclick: () => openShotDetail(seq, { mode: 'edit' }) })),
      (shot.action || shot.description) ? h('p', { class: 'small', text: textOf(shot.action ?? shot.description) }) : null,
      lines.length ? h('div', { class: 'detail-lines-box' },
        lines.map(l => h('div', {}, typeof l === 'string' ? l : [h('b', { text: (l.speaker ?? l.character ?? '') + '：' }), l.text ?? l.line ?? '']))) : null,
      h('div', { class: 'detail-prompts-box' },
        promptSummaryBlock(msg('首帧提示词 (image_prompt)'), shot.image_prompt),
        promptSummaryBlock(msg('视频提示词 (video_prompt)'), shot.video_prompt)));

    let detailBody;
    if (detailMode === 'media') {
      if (entry) {
        const host = h('section', { class: 'card mp-embedded-host' }, h('div', { class: 'muted small', text: msg('正在加载镜头素材与审片工作区…') }));
        shotPanel(media.episode, entry.id, entry.seq, {
          use: S.boardDetailMediaUse,
          container: host,
          hideHeader: true,
          onNavigateShot: (target, opts) => openShotDetail(target.seq, { mode: 'media', use: opts?.use ?? null })
        }).catch(err => {
          host.replaceChildren(h('div', { class: 'empty', text: err?.message ?? msg('素材加载失败') }));
        });
        detailBody = h('div', { class: 'detail-media-split' }, host, mediaPromptsCard);
      } else {
        detailBody = h('div', { class: 'detail-media-split' },
          h('section', { class: 'detail-section-card' },
            h('div', { class: 'empty', text: msg('采纳当前分镜版本后，即可在此页面内生成、上传与审片首帧和视频素材。') }),
            h('div', { class: 'row' },
              h('button', { type: 'button', class: 'small primary', text: msg('回到分镜与剧本编辑'), onclick: () => openShotDetail(seq, { mode: 'edit' }) }))),
          mediaPromptsCard);
      }
    } else {
      paintRefPane();
      detailBody = h('div', { class: 'detail-split' },
        h('div', { class: 'detail-main-pane' }, diagCard, formCard),
        refPane);
    }

    return h('div', { class: 'detail-page' },
      h('header', { class: 'detail-topbar' },
        h('div', { class: 'detail-topbar-row' },
          h('div', { class: 'detail-title-group' },
            h('button', { type: 'button', class: 'small', 'aria-label': msg('返回分镜列表'), onclick: closeShotDetail }, icon('back'), msg('分镜列表')),
            h('div', { class: 'detail-stepper', role: 'group', 'aria-label': msg('切换镜头') },
              h('button', { type: 'button', title: msg('上一镜'), disabled: prevSeq == null, text: '‹', onclick: () => prevSeq != null && openShotDetail(prevSeq, { mode: detailMode }) }),
              h('span', { class: 'detail-stepper-pos', text: `#${String(seq).padStart(2, '0')} / ${shots.length}` }),
              h('button', { type: 'button', title: msg('下一镜'), disabled: nextSeq == null, text: '›', onclick: () => nextSeq != null && openShotDetail(nextSeq, { mode: detailMode }) })),
            titleMeta ? h('span', { class: 'detail-meta-sub', title: titleMeta, text: titleMeta }) : null,
            batch ? h('span', { class: 'badge info', text: msg`连场 ${batch.parts.length}` }) : null,
            mediaTag ? h('span', { class: 'badge ' + mediaTag[1], text: mediaTag[0] }) : null,
            c.errors?.length ? h('span', { class: 'badge bad', text: msg`误 ${c.errors.length}` }) : null,
            pending.length + advisory.length ? h('span', { class: 'badge warn', text: msg`警 ${pending.length + advisory.length}` }) : null,
            justified.length ? h('span', { class: 'badge ok', text: msg`已核实 ${justified.length}` }) : null),
          h('div', { class: 'toolbar' },
            h('div', { class: 'detail-mode-tabs', role: 'tablist' },
              h('button', { type: 'button', role: 'tab', 'aria-selected': String(detailMode === 'edit'), text: msg('分镜与剧本'), onclick: () => openShotDetail(seq, { mode: 'edit' }) }),
              h('button', { type: 'button', role: 'tab', 'aria-selected': String(detailMode === 'media'), text: msg('素材与审片'), onclick: () => openShotDetail(seq, { mode: 'media' }) })),
            h('button', { type: 'button', class: 'small primary', title: msg('⚡ 交 Agent 改 · 直接派发此镜修改意见'), onclick: () => quickDirectorNoteDialog({ episode, seq, shotId: shot.id, defaultAction: hasVideo ? 'retake_video' : 'fix_shot' }) }, icon('spark'), msg('请 Agent 修改')),
            h('button', { type: 'button', class: 'small', onclick: launchStudio(shot, seq, hasVideo ? 'edit' : 'stage') }, icon('studio'), msg('视频 Studio')),
            detailMore)),
        shots.length > 1 ? h('div', { class: 'detail-seq-strip' }, shots.map((s, i) => {
          const sq = s.seq ?? i + 1;
          const sc = per[sq] ?? {};
          const se = media ? (media.shots.find(x => x.id === s.id) ?? media.shots.find(x => x.seq === sq)) : null;
          const done = Boolean(se && acceptedOf(se.uses?.video));
          const cls = 'seq-pill' + (sq === seq ? ' is-active' : sc.errors?.length ? ' is-warn' : done ? ' is-done' : '');
          return h('button', { type: 'button', class: cls, text: `#${String(sq).padStart(2, '0')}`, onclick: () => openShotDetail(sq, { mode: detailMode }) });
        })) : null),
      detailBody);
  }

  // ── 一级列表页：简洁短小网格卡，只展示核心摘要 ─────────────────────────────────
  let layout = preferences.getItem('openbacklot.boardLayout') === 'list' ? 'list' : 'grid';
  const listWrap = h('div', { class: 'shots' + (layout === 'list' ? ' is-list' : '') });
  const emptyFiltered = h('div', { class: 'empty', hidden: true, text: msg('当前筛选条件下没有匹配的镜头。') });
  const codeShots = new Map();
  for (const [i, s] of shots.entries()) {
    const seq = s.seq ?? i + 1;
    for (const err of (per[seq]?.errors ?? [])) {
      if (!err.code) continue;
      const list = codeShots.get(err.code) ?? [];
      list.push({ seq, message: err.message });
      codeShots.set(err.code, list);
    }
  }
  const bulkCodes = new Map([...codeShots.entries()].filter(([, arr]) => arr.length >= 3));
  const bulkBanner = bulkCodes.size ? h('div', { class: 'why waiting_config stack' },
    [...bulkCodes.entries()].map(([code, items]) => {
      const sample = items[0].message.split('：')[0];
      return h('div', { class: 'row between' },
        h('span', { class: 'small', text: msg`批量错误 [${code}]（影响 #${items.map(x => x.seq).join('、#')} 共 ${items.length} 镜）：${sample}` }),
        h('button', {
          type: 'button', class: 'small', text: msg('请 Agent 批量修复'),
          onclick: () => askAgent('storyboard', episode, {
            instructions: msg`请批量修复第 ${episode} 集共 ${items.length} 镜的 [${code}] 问题：\n` + items.map(x => `- [#${x.seq}] ${x.message}`).join('\n')
          })
        }));
    })) : null;
  let filter = S.boardFilter ?? 'all';

  const cards = shots.map((shot, i) => {
    const seq = shot.seq ?? i + 1;
    const batch = batchBySeq.get(seq);
    const c = per[seq] ?? { errors: [], warnings: [] };
    const { pending, justified, advisory } = warningGroups(c.warnings);
    const openWarnings = pending;
    const who = textOf(shot.characters);
    const lines = Array.isArray(shot.lines) ? shot.lines : shot.dialogue ? [shot.dialogue] : shot.line ? [shot.line] : [];
    const entry = media ? (media.shots.find(s => s.id === shot.id) ?? media.shots.find(s => s.seq === seq)) : null;
    if (!S.shotMap) S.shotMap = new Map();
    const briefData = { ...shot, lines };
    if (shot.id) S.shotMap.set(shot.id, briefData);
    S.shotMap.set(seq, briefData);

    const sceneShort = [shot.scene ? textOf(shot.scene) : null, (shot.framing || shot.shot_size) ? textOf(shot.framing ?? shot.shot_size) : null].filter(Boolean).join(' · ');
    const mediaTag = shotCardMediaSummary(entry);
    const hasVideo = Boolean(entry?.uses?.video?.versions?.length);
    const trafficState = entry
      ? (acceptedOf(entry.uses?.video) ? 'green' : (entry.uses?.video?.generations?.some(g => ['failed', 'unknown'].includes(g.state)) ? 'red' : (hasVideo || c.errors?.length ? 'yellow' : 'idle')))
      : (c.errors?.length ? 'yellow' : 'idle');
    const trafficTitle = { green: msg('绿灯：成片视频已采用'), yellow: msg('黄灯：待复核或有待处理项'), red: msg('红灯：生成异常待核对'), idle: msg('待拍摄') }[trafficState];
    const shownLines = lines.slice(0, 1);
    const flags = new Set(['all']);
    if (batch) flags.add('batch');
    if (c.errors?.length || openWarnings.length) flags.add('issues');
    if (entry && !acceptedOf(entry.uses.video)) flags.add('missing_video');
    if (entry && Object.entries(entry.uses).some(([u, raw]) =>
      (u !== 'first_frame' || entry.shotOptions?.firstFrame) && pendingCandidates(raw).length > 0)) flags.add('pending');
    const shotMore = moreMenu([
      h('button', { text: msg('3D 走位舞台'), onclick: launchStudio(shot, seq, 'stage') }),
      h('button', { text: msg('角色试音·配音台'), onclick: launchStudio(shot, seq, 'voice') }),
      h('button', { text: msg('复制 @ 引用标签'), onclick: async () => {
        const tag = formatContextMention({ projectId: S.project.projectId, episode: media?.episode ?? episode ?? 1, shotSeq: seq, shotId: shot.id });
        if (await copyText(tag)) toast(msg('已复制引用：') + tag);
      } }),
      (c.errors?.length || openWarnings.length) ? h('button', { text: msg('请 Agent 处理此镜'), onclick: () =>
        boardCheckActions(episode, rev.id, seq).onFixAgent(c.errors ?? [], openWarnings) }) : null
    ], msg`第 ${seq} 镜更多操作`);

    const card = h('article', {
      class: 'shot',
      id: `shot-${seq}`,
      onclick: e => {
        if (e.target.closest('button, a, input, select, textarea, details, summary, .more-menu, .ui-menu')) return;
        openShotDetail(seq, { mode: 'edit' });
      }
    },
      h('div', { class: 'shot-stage' },
        media ? shotMediaCell(entry, () => openShotDetail(seq, { mode: 'media' })) : h('div', { class: 'shot-media' }, h('div', { class: 'shot-empty', text: msg('采纳分镜后可出片') })),
        h('div', { class: 'shot-hud-top' },
          h('span', { class: 'shot-hud-pill' },
            h('span', { class: 'shot-traffic-dot ' + trafficState, title: trafficTitle, 'aria-label': trafficTitle }),
            `#${String(seq).padStart(2, '0')}`,
            shot.duration ? ` · ${shot.duration}s` : null),
          mediaTag ? h('span', { class: 'shot-hud-pill ' + (mediaTag[1] || ''), text: mediaTag[0] }) : null)),
      h('div', { class: 'shot-main' },
        h('div', { class: 'shot-head' },
          h('button', { type: 'button', class: 'shot-head-scene', title: sceneShort, 'aria-label': msg`${editable ? msg('编辑') : msg('查看')}第 ${seq} 镜 · ${sceneShort || msg('未标场景')}`, text: sceneShort || msg('未标场景'),
            onclick: () => openShotDetail(seq, { mode: 'edit' }) }),
          h('div', { class: 'shot-head-badges' },
            batch ? h('span', { class: 'badge info', text: msg`连场${batch.parts.length}` }) : null,
            c.errors?.length ? h('span', { class: 'badge bad', text: msg`误${c.errors.length}` }) : null,
            openWarnings.length ? h('span', { class: 'badge warn', text: msg`警${openWarnings.length}` }) : null,
            advisory.length ? h('span', { class: 'badge info', text: msg`提示 ${advisory.length}`, title: advisory.map(w=>w.message).join('\n') }) : null,
            justified.length ? h('span', { class: 'badge ok', text: msg`已核实 ${justified.length}` }) : null)),
        who ? h('div', { class: 'shot-chars', title: who, text: who }) : null,
        shot.action || shot.description ? h('p', { class: 'shot-action', text: textOf(shot.action ?? shot.description) }) : null,
        shownLines.map(l => h('p', { class: 'shot-line' }, typeof l === 'string' ? l : [h('b', { text: (l.speaker ?? l.character ?? '') + '：' }), l.text ?? l.line ?? ''])),
        h('div', { class: 'shot-foot' },
          entry ? h('button', { type: 'button', class: 'small', onclick: () => openShotDetail(seq, { mode: 'media' }) }, icon('layers'), msg('素材')) : null,
          h('button', { type: 'button', class: 'small', title: msg('在视频 Studio 编辑此镜'), onclick: launchStudio(shot, seq, 'edit') }, icon('scissors'), msg('精剪')),
          h('span', { class: 'spacer' }),
          h('button', { type: 'button', class: 'small', 'aria-label': msg`请 Agent 修改第 ${seq} 镜`, title: msg('请 Agent 修改此镜'), onclick: () => quickDirectorNoteDialog({ episode, seq, shotId: shot.id, defaultAction: hasVideo ? 'retake_video' : 'fix_shot' }) }, icon('spark')),
          shotMore)));
    return { card, flags, video: Boolean(acceptedOf(entry?.uses.video)) };
  });
  listWrap.append(...cards.map(x => x.card));
  const filterDefs = [['all', msg('全部')], ...(hasBatchShots ? [['batch', msg('连场')]] : []), ...(media ? [['pending', msg('待审')]] : []), ['issues', msg('待处理')], ...(media ? [['missing_video', msg('缺视频')]] : [])]
    .map(([key, label]) => [key, label, cards.filter(item => item.flags.has(key)).length]);
  const filterBtns = [];
  const mobileFilter = h('select', { class: 'board-filter-select', 'aria-label': msg('筛选分镜'), onchange: e => applyFilter(e.target.value) },
    filterDefs.map(([value, label, count]) => h('option', { value, text: `${label} ${count}` })));
  const applyFilter = next => {
    if (!filterDefs.some(([key]) => key === next)) next = 'all';
    mobileFilter.value = next;
    filter = next;
    S.boardFilter = next;
    let shown = 0;
    for (const item of cards) {
      const ok = item.flags.has(next);
      item.card.hidden = !ok;
      if (ok) shown++;
    }
    emptyFiltered.hidden = shown > 0;
    filterBtns.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.f === next)));
  };
  for (const [k, label, count] of filterDefs) {
    filterBtns.push(h('button', { type: 'button', class: 'small chip', 'data-f': k, 'aria-pressed': String(filter === k), onclick: () => applyFilter(k) }, label, h('span', { text: count })));
  }
  applyFilter(shots.length > 1 ? filter : 'all');
  const doneVideos = cards.filter(item => item.video).length;
  const setLayout = next => {
    layout = next;
    preferences.setItem('openbacklot.boardLayout', layout);
    listWrap.className = 'shots' + (layout === 'list' ? ' is-list' : '');
    gridBtn.setAttribute('aria-pressed', String(layout === 'grid'));
    listBtn.setAttribute('aria-pressed', String(layout === 'list'));
  };
  const gridBtn = h('button', { type: 'button', 'aria-pressed': String(layout === 'grid'), 'aria-label': msg('网格视图'), title: msg('网格视图'), onclick: () => setLayout('grid') }, icon('grid'));
  const listBtn = h('button', { type: 'button', 'aria-pressed': String(layout === 'list'), 'aria-label': msg('列表视图'), title: msg('列表视图'), onclick: () => setLayout('list') }, icon('list'));
  const controlsBar = h('div', { class: 'board-subbar' },
    shots.length > 1 ? [h('div', { class: 'filter-bar production-filters', role: 'group', 'aria-label': msg('筛选分镜') }, filterBtns), mobileFilter] : h('span', { class: 'small muted', text: msg('1 个镜头') }),
    h('div', { class: 'row' },
      media ? h('span', { class: 'small muted board-progress', text: msg`已采纳视频 ${doneVideos}/${shots.length}` }) : null,
      shots.length > 1 ? h('div', { class: 'view-seg', role: 'group', 'aria-label': msg('视图切换') }, gridBtn, listBtn) : null));
  return h('div', { class: 'stack shot-collection' }, controlsBar, bulkBanner, listWrap, emptyFiltered);
}

async function originalsTab(r) {
  const data = await api(`/projects/${S.project.projectId}/originals`);
  const add = h('button', { class: 'primary', text: msg('导入原稿'), onclick: async () => {
    const form = await formDialog(msg('导入原稿'), [{ name: 'file', label: msg('原稿文件（txt / md）'), type: 'file', accept: '.txt,.md,.fountain,text/plain,text/markdown' },
      { type: 'static', text: msg('原稿按字节保存并锁定，之后不会被任何修改覆盖。') }], msg('导入'));
    if (!form?.file) return;
    try { await api(`/projects/${S.project.projectId}/originals`, { method: 'POST', body: { name: form.file.name, base64: await fileBase64(form.file) } }); toast(msg('已导入并锁定')); render(); }
    catch (error) { showError(error); }
  } });
  return h('div', { class: 'stack production-page' }, heading(msg('原始文稿'), null, add), storyNavigation(r),
    data.originals.length ? data.originals.map(o => {
      const full = h('details', {}, h('summary', { text: msg('查看原文') }), h('pre', { class: 'reading-script', text: o.text ?? msg('（非文本）') }));
      const head = clickable(h('div', { class: 'stack' },
        h('div', { class: 'row between' }, h('h2', {}, icon('chevron'), o.name), h('span', { class: 'badge ok', text: msg('已锁定') })),
        h('p', { class: 'muted small', text: msg`摘要 ${o.digest.slice(0, 12)} · ${o.bytes} 字节 · 识别为 ${o.episodes?.length ?? 0} 集` })),
        () => { full.open = !full.open; }, msg('点击展开原文'));
      full.addEventListener('toggle', () => { head.setAttribute('aria-expanded', String(full.open)); head.classList.toggle('open', full.open); });
      return h('section', { class: 'card stack' }, head,
        o.episodes?.length ? h('div', { class: 'episodes' }, o.episodes.map(e => h('span', { class: 'badge', text: msg`第 ${e.no} 集${e.title ? ' ' + e.title : ''}` }))) : null,
        full);
    })
      : h('div', { class: 'empty', text: msg('还没有原稿。导入后会逐字锁定，Agent 改写时与原文并排对照。') }));
}

// ── 远程页面指令 & 项目路由 ──────────────────────────────────────────────
const PAGE_ID = sessionStorage.getItem('ob-page') ?? (() => { const id = 'page-' + opId(); sessionStorage.setItem('ob-page', id); return id; })();
async function runCommand(cmd) {
  const ack = body => api('/ui/ack', { method: 'POST', body: { commandId: cmd.id, pageId: PAGE_ID, ...body } }).catch(() => {});
  try {
    document.querySelector('dialog[open]:not(.media-panel)')?.close();
    if (cmd.action === 'focus') {
      const tab = TABS.some(t => t[0] === cmd.tab) ? cmd.tab : 'plan';
      S.boardDetailSeq = null;
      S.assetDetailName = null;
      go(`#/p/${S.project.projectId}/${tab}${cmd.episode ? '/' + cmd.episode : ''}`);
      await render({ quiet: true });
      if (cmd.shot != null) document.getElementById('shot-' + (S.media?.shots.find(s => s.id === String(cmd.shot))?.seq ?? cmd.shot))?.scrollIntoView({ block: 'center' });
      return ack({ ok: true, showing: { tab, episode: cmd.episode ?? null, shot: cmd.shot ?? null } });
    }
    const episode = Number(cmd.episode);
    if (route().tab !== 'board' || route().episode !== episode || S.boardDetailSeq != null) {
      S.boardDetailSeq = null;
      go(`#/p/${S.project.projectId}/board/${episode}`);
      await render({ quiet: true });
    }
    const entry = S.media?.shots.find(s => s.id === String(cmd.shot) || s.seq === Number(cmd.shot));
    if (!entry) return ack({ ok: false, message: msg('页面上找不到这一镜') });
    document.getElementById('shot-' + entry.seq)?.scrollIntoView({ block: 'center' });
    const focus = { use: cmd.use ?? (cmd.a || cmd.mediaId ? undefined : 'video'), a: cmd.a ?? cmd.mediaId ?? null, b: cmd.b ?? null, at: cmd.at };
    if (!focus.use && (cmd.a || cmd.mediaId)) focus.use = Object.entries(entry.uses).find(([, u]) => u.versions.some(v => v.id === (cmd.a ?? cmd.mediaId)))?.[0];
    let panel = S.panel;
    if (panel && panel.address.shot === entry.id) panel = { ...panel, now: panel.select(focus) };
    else { panel?.dialog?.close(); panel?.destroy?.(); panel = await shotPanel(episode, entry.id, entry.seq, focus); panel = { ...panel, now: panel.select(focus) }; }
    return ack({ ok: true, showing: { action: cmd.action, episode, shot: entry.id, seq: entry.seq, use: panel.now.use, a: panel.now.a, b: panel.now.b, at: panel.now.at, mediaId: panel.now.a } });
  } catch (error) { ack({ ok: false, message: error.message }); }
}

async function libraryView(r) {
  let activeCat = S.libCat ?? '';
  let query = S.libQuery ?? '';
  // How far the reader has loaded under the current filter, kept when the page repaints after an upload or removal.
  let shownFor = null, shownCount = 0;
  const root = h('div', { class: 'library-view' });
  let generation = 0;
  const paint = async () => {
    const ticket = ++generation;
    const qs = new URLSearchParams();
    if (activeCat) qs.set('category', activeCat);
    if (query.trim()) qs.set('q', query.trim());
    const [data, packData] = await Promise.all([
      api('/library' + (qs.toString() ? '?' + qs.toString() : '')),
      api('/library/packs').catch(() => ({ packs: [], motionTemplates: [], captionStyles: [] }))
    ]);
    if (ticket !== generation) return;
    const cats = libraryCategories(data.categories);
    const searchInput = h('input', { type: 'search', value: query, placeholder: msg('搜索名称或标签'), 'aria-label': msg('搜索资源') });
    const search = h('form', { role: 'search', class: 'library-search', onsubmit: e => {
      e.preventDefault();
      query = S.libQuery = searchInput.value;
      paint().catch(showError);
    } }, searchInput, h('button', { class: 'ui-ghost-btn', 'aria-label': msg('搜索') }, icon('search')));
    searchInput.addEventListener('search', () => {
      if (!searchInput.value && query) search.requestSubmit();
    });

    const countOf = k => k ? data.counts?.[k] : data.total;
    const catButtons = [['', msg('全部')], ...Object.entries(cats)].map(([k, label]) =>
      h('button', { type: 'button', class: 'small chip', 'aria-pressed': String(activeCat === k), onclick: () => { activeCat = S.libCat = k; query = S.libQuery = searchInput.value; paint().catch(showError); } },
      label, countOf(k) == null ? null : h('span', { class: 'home-count' + (countOf(k) ? '' : ' is-zero'), text: String(countOf(k)) })));

    const uploadBtn = h('button', { class: 'primary', text: msg('上传素材'), onclick: async () => {
      const form = await formDialog(msg('上传到全局资源库'), [
        { name: 'file', label: msg('选择本地图片、音频或视频'), type: 'file', accept: 'image/*,audio/*,video/*', required: true },
        { name: 'name', label: msg('资源名称（可留空用原文件名）') },
        { name: 'category', label: msg('分类'), type: 'select', value: 'sfx', options: Object.entries(cats) },
        { name: 'tags', label: msg('标签（逗号分隔，可空）') }
      ], msg('保存到全局库'));
      if (!form?.file) return;
      await api('/library/items', {
        method: 'POST',
        body: {
          name: form.name.trim() || form.file.name,
          category: form.category,
          base64: await fileBase64(form.file),
          tags: form.tags.split(/[,，\s]+/).filter(Boolean)
        }
      });
      toast(msg('已上传到全局资源库'));
      await paint();
    } });

    const mountBtn = h('button', { class: 'quiet', text: msg('挂载文件夹'), onclick: async () => {
      const form = await formDialog(msg('挂载外部资源文件夹（只读）'), [
        { name: 'path', label: msg('文件夹绝对路径（如外接盘 / NAS 挂载目录）'), required: true, placeholder: '/Volumes/Media/SFX' },
        { name: 'label', label: msg('显示名称（可空）') },
        { name: 'defaultCategory', label: msg('默认分类'), type: 'select', value: 'sfx', options: Object.entries(cats) }
      ], msg('挂载目录'));
      if (!form?.path?.trim()) return;
      await api('/library/mounts', { method: 'POST', body: { path: form.path.trim(), label: form.label.trim(), defaultCategory: form.defaultCategory } });
      toast(msg('已挂载外部资源文件夹'));
      await paint();
    } });

    const importPackBtn = h('button', { class: 'quiet', text: msg('导入资源包'), onclick: async () => {
      const form = await formDialog(msg('导入本地资源包（.obpack.zip）'), [
        { name: 'file', label: msg('选择资源包文件（含 manifest.json 的 .obpack.zip / .zip）'), type: 'file', accept: '.zip,application/zip', required: true }
      ], msg('导入资源包'));
      if (!form?.file) return;
      const res = await apiRaw('/library/packs/import-raw', form.file, 'application/zip');
      const c = res.imported ?? {};
      if (res.pack?.id === 'runtime-lottie-light') toast(msg('已安装 Lottie 离线播放器'));
      else toast(msg`已导入资源包《${res.pack?.name || res.pack?.id}》（素材 ${c.media || 0} · 动效 ${c.motionTemplates || 0} · 蓝图 ${c.blueprints || 0} · 字幕样式 ${c.captionStyles || 0}）`);
      await paint();
    } });

    const exportPackBtn = h('button', { class: 'quiet', text: msg('导出资源包'), onclick: async () => {
      const ownItems = (data.items ?? []).filter(it => it.source === 'library');
      const mtIds = (packData.motionTemplates ?? []).map(m => m.id);
      const csIds = (packData.captionStyles ?? []).map(c => c.id);
      if (!ownItems.length && !mtIds.length && !csIds.length) {
        toast(msg('全局库暂无可打包的自有素材或模板'));
        return;
      }
      const form = await formDialog(msg('导出本地资源包（.obpack.zip）'), [
        { name: 'name', label: msg('资源包名称'), value: msg('我的 OpenBacklot 资源包'), required: true },
        { name: 'description', label: msg('简介（可选）'), placeholder: msg('包含当前全局库自有素材与已安装模板') }
      ], msg('打包下载'));
      if (!form) return;
      const res = await fetch('/api/library/packs/export', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: form.name.trim(),
          description: form.description.trim(),
          itemIds: ownItems.map(i => i.id),
          motionTemplateIds: mtIds,
          captionStyleIds: csIds
        })
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: { message: msg('导出失败') } }));
        throw new Error(err.error?.message || msg('导出失败'));
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${form.name.trim().replace(/[^\w\u4e00-\u9fa5-]+/g, '-') || 'asset-pack'}.obpack.zip`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast(msg('已导出本地资源包'));
    } });

    uploadBtn.prepend(icon('upload'));
    mountBtn.prepend(icon('folder'));
    importPackBtn.prepend(icon('layers'));
    const packs = packData.packs ?? [];
    const packsCard = h('details', { class: 'library-mounts', open: packs.length > 0 },
      h('summary', {}, icon('layers'), msg('已安装资源包'), h('span', { class: 'home-count', text: String(packs.length) })),
      packs.length ? packs.map(pk => {
        const c = pk.counts ?? {};
        const mtRefs = (pk.motionTemplates ?? []).map(m => `pack:${m.id}`).join(', ');
        return h('div', { class: 'row between small' },
          h('span', { text: pk.id === 'runtime-lottie-light' ? `${pk.name} · v${pk.version} · MIT` : `${pk.name}（v${pk.version || '1.0.0'}） · 素材 ${c.media || 0} · 动效 ${c.motionTemplates || 0} · 蓝图 ${c.blueprints || 0} · 字幕样式 ${c.captionStyles || 0}${mtRefs ? ' · ' + mtRefs : ''}` }),
          h('button', { class: 'small danger', text: msg('移除资源包'), onclick: async () => {
            if (!await confirmDialog(msg('移除本地资源包'), pk.name, msg('移除'), { danger: true })) return;
            await api(`/library/packs/${encodeURIComponent(pk.id)}/delete`, { method: 'POST', body: { removeMedia: true } });
            toast(msg('已移除资源包'));
            await paint();
          } }));
      }) : h('div', { class: 'row between small muted' },
        h('span', { text: msg('支持一键导入含音效/配乐、离线 HTML 动效模板（pack:<id>）、Blueprint.md 蓝图与字幕样式的 .obpack.zip 资源包。') })));
    const mountsCard = data.mounts?.length ? h('details', { class: 'library-mounts' },
      h('summary', {}, icon('folder'), msg('已挂载的文件夹'), h('span', { class: 'home-count', text: String(data.mounts.length) })),
      data.mounts.map(m => h('div', { class: 'row between small' },
        h('span', { text: `${m.label} · ${m.path}（${m.available ? msg`${m.count} 个媒体` : msg('离线不可访问')}）` }),
        h('button', { class: 'small danger', text: msg('取消挂载'), onclick: async () => {
          await api(`/library/mounts/${encodeURIComponent(m.id)}/delete`, { method: 'POST', body: {} });
          toast(msg('已取消挂载'));
          await paint();
        } })))) : null;

    const itemCards = (data.items ?? []).map(it => () => {
      const fileUrl = `/api/library/items/${encodeURIComponent(it.id)}/file`;
      const preview = it.kind === 'image' ? h('img', { src: fileUrl, alt: it.name, loading: 'lazy', class: 'result-media' })
        : it.kind === 'video' ? h('video', { src: fileUrl, controls: true, preload: 'metadata', class: 'result-media' })
        // A built-in sound is synthesized when first played, so its file is not requested up front.
        : h('audio', { src: fileUrl, controls: true, preload: it.source === 'builtin' ? 'none' : 'metadata' });
      return h('article', { class: 'library-item', title: it.description || null },
        h('div', { class: 'library-preview' }, it.kind === 'audio' ? icon('music') : null, preview),
        h('div', { class: 'row between' },
          h('b', { text: it.name, title: it.name }),
          h('span', { class: 'badge', text: cats[it.category] ?? it.category })),
        h('div', { class: 'row filter-bar' },
          h('span', { class: 'badge', text: it.source === 'mount' ? msg`挂载：${it.mountLabel}` : it.source === 'builtin' ? msg('内置') : msg('全局库') }),
          (it.tags ?? []).slice(0, 3).map(t => h('span', { class: 'badge', text: t }))),
        it.source === 'library' ? h('div', { class: 'row' },
          h('button', { class: 'small danger ghost', text: msg('移除'), onclick: async () => {
            if (!await confirmDialog(msg('从全局资源库移除'), it.name, msg('移除'), { danger: true })) return;
            await api(`/library/items/${encodeURIComponent(it.id)}/delete`, { method: 'POST', body: {} });
            toast(msg('已从全局库移除'));
            await paint();
          } })) : null);
    });
    // Presets (LUTs, stickers, overlays, effect packs, pacing blueprints) sit in the same grid. Built-ins are read-only.
    const presetCards = (data.presets ?? []).map(p => () => {
      const isBlueprint = p.category === 'blueprint';
      const detail = isBlueprint ? msg`${p.shots} 镜 · 约 ${p.targetDuration} 秒` : p.description;
      return h('article', { class: 'library-item' },
        presetPreviewCard(p, cats[p.category] ?? p.category),
        h('div', { class: 'row between' },
          h('b', { text: p.name, title: p.name }),
          h('span', { class: 'badge', text: cats[p.category] ?? p.category })),
        h('div', { class: 'row filter-bar' },
          h('span', { class: 'badge', text: p.scope === 'builtin' ? msg('内置') : msg('全局库') }),
          (p.tags ?? []).slice(0, 3).map(t => h('span', { class: 'badge', text: t }))),
        detail ? h('p', { class: 'muted small', text: detail }) : null,
        h('p', { class: 'muted small', text: isBlueprint
          ? msg('在视频 Studio 的「动效 → 节奏蓝图」中套用，或让 Agent 按它来剪。')
          : msg('在视频 Studio 的「开放资源库」里应用到时间线。') }),
        p.scope === 'global' ? h('div', { class: 'row' },
          h('button', { class: 'small danger ghost', text: msg('移除'), onclick: async () => {
            if (!await confirmDialog(msg('从全局资源库移除'), p.name, msg('移除'), { danger: true })) return;
            await api(`/library/presets/${encodeURIComponent(p.category)}/${encodeURIComponent(p.id)}/delete`, { method: 'POST', body: {} });
            toast(msg('已从全局库移除'));
            await paint();
          } })) : null);
    });
    const cards = [...itemCards, ...presetCards];
    const noOwnMedia = !itemCards.length && !activeCat && !query;
    const filterKey = activeCat + '\n' + query.trim();
    if (shownFor !== filterKey) { shownFor = filterKey; shownCount = 0; }
    const itemsGrid = cards.length ? libraryGrid(cards, shownCount, n => { shownCount = n; })
      : h('div', { class: 'library-empty' }, icon('layers'),
        h('h2', { text: activeCat || query ? msg('没有匹配的素材') : msg('还没有共享素材') }),
        activeCat || query ? h('button', { class: 'link', text: msg('清除筛选'), onclick: () => {
          activeCat = S.libCat = query = S.libQuery = ''; paint().catch(showError);
        } }) : h('p', { text: msg('上传图片、音频或视频，也可以只读挂载本机或 NAS 文件夹。') }));
    const ownNote = noOwnMedia && cards.length ? h('p', { class: 'library-note',
      text: msg('这里还没有你自己的素材，下面是随软件自带的内置预设。上传图片、音频或视频，挂载本机或 NAS 文件夹，或在作品里采纳素材后点「收藏到库」，它们就会出现在这里。') }) : null;

    root.replaceChildren(...[
      heading(msg('全局资源库'), null, importPackBtn, exportPackBtn, mountBtn, uploadBtn),
      h('div', { class: 'library-tools' },
        h('div', { class: 'library-categories', role: 'group', 'aria-label': msg('素材类别') }, catButtons), search),
      packsCard,
      mountsCard,
      ownNote,
      itemsGrid
    ].filter(Boolean));
  };
  await paint();
  if (route().view === 'library') frame(r, [[msg('工作台'), '#/'], [msg('全局资源库')]], root);
}

async function storyTab(r) {
  return contentPage(r, 'episode', { title: msg`第 ${r.episode || 1} 集 · 剧本`, renderAccepted: scriptView });
}

function progressCapsule(r) {
  if (['plan', 'settings', 'kickoff', 'import'].includes(r.tab)) return null;
  const pid = S.project.projectId;
  const next = S.project.next;
  const planBadge = S.project.tabBadges?.plan;
  const rawLocalized = localizedNextMessage(next);
  const cleaned = String(rawLocalized || '').replace(/\s+/g, ' ').trim()
    .replace(/^(第\s*\d+\s*集)\s*·\s*\1/, '$1');
  const statusText = cleaned
    .split(/[。！？]/u)
    .map(s => s.trim())
    .find(sentence => sentence && !/\b[a-z]+_\w+\b|\w+\s*=/.test(sentence)) || '';
  if (!statusText && !planBadge?.count) return null;
  const tone = planBadge?.tone === 'bad' ? 'bad' : (next?.action === 'done' ? 'ok' : (planBadge?.count ? 'warn' : 'info'));
  return h('a', { class: 'progress-capsule ' + tone, href: `#/p/${pid}/plan`, title: statusText || msg('查看制片进度') },
    h('span', { class: 'progress-capsule-dot' }),
    h('span', { class: 'progress-capsule-text', text: statusText || msg`${planBadge.count} 项待处理` }),
    h('span', { class: 'progress-capsule-actions' }, msg('制片进度'), icon('chevron')));
}

async function projectView(r) {
  S.project = await api('/projects/' + encodeURIComponent(r.id));
  if (S.project.mode === 'edit') {
    S.es?.close(); S.es = null;
    history.replaceState(null, '', '#/studio/' + encodeURIComponent(S.project.projectId));
    return studioView({ view: 'studio', id: S.project.projectId });
  }
  const boardScope = `${S.project.projectId}:${r.episode}`;
  if (S._boardScope !== boardScope) {
    S._boardScope = boardScope;
    S.boardDetailSeq = null;
    S.boardSelectedSeq = null;
  }
  if (S._assetScope !== S.project.projectId) {
    S._assetScope = S.project.projectId;
    S.assetDetailName = null;
    S.assetEditing = false;
    S.scriptRefCache?.clear();
  }
  const tab = r.tab;
  const eps = S.project.episodeNumbers ?? [];
  let page;
  if (tab === 'result') page = await deliveredVersion(r);
  else if (tab === 'plan') page = await planTab(r);
  else if (tab === 'kickoff') page = await kickoffWizard(S.project, { h, api, fileBase64, toast, showError, go });
  else if (tab === 'import') page = await importWizard(S.project, { h, api, fileBase64 });
  else if (tab === 'originals') page = await originalsTab(r);
  else if (tab === 'director') page = await contentPage(r, 'director', { title: msg('导演设定'), renderAccepted: directorView });
  else if (tab === 'outline') page = await contentPage(r, 'outline', { title: msg('大纲'), renderAccepted: outlineView });
  else if (tab === 'story' || tab === 'script') page = await storyTab(r, eps);
  else if (tab === 'assets') {
    S.assetMedia = await api(`/projects/${S.project.projectId}/media/assets`).catch(() => null);
    page = await contentPage(r, 'assets', { title: msg('资产库'), renderAccepted: (rev, c) => assetsView(rev, c, { media: rev.id === c.accepted?.id ? S.assetMedia : null }) });
  }
  else if (tab === 'board') {
    const [content, assetMedia] = await Promise.all([
      api(contentUrl('storyboard', r.episode)),
      S.assetMedia ? Promise.resolve(S.assetMedia) : api(`/projects/${S.project.projectId}/media/assets`).catch(() => null)
    ]);
    if (assetMedia) S.assetMedia = assetMedia;
    S.media = content.accepted ? await api(`/projects/${S.project.projectId}/media/episodes/${r.episode}`).catch(() => null) : null;
    if (r.episode === 1 && S.media) rememberStill(r.id, S.media.shots);
    page = await contentPage(r, 'storyboard', {
      title: msg`第 ${r.episode || 1} 集 · 分镜`,
      preloadedContent: content,
      renderAccepted: (rev, c) => storyboardView(rev, c, {
        episode: r.episode,
        editable: rev.id === content.accepted?.id,
        media: rev.id === content.accepted?.id ? S.media : null
      })
    });
    if (content.legacy) page.append(h('section', { class: 'card flat stack' }, h('b', { text: msg('旧格式分镜（分镜.md）') }), h('pre', { class: 'reading-script small', text: content.legacy.text ?? '' })));
  }
  else if (tab === 'final') page = await finalTab(r);
  else if (tab === 'settings') page = await projectSettingsTab(r);
  else page = h('div', { class: 'empty', text: msg('没有这个页面。') });
  const tabName = PRIMARY_TABS.find(t => t[0] === tab)?.[1] ?? TABS.find(t => t[0] === tab)?.[1] ?? (tab === 'kickoff' ? msg('开局规划引导') : tab === 'import' ? msg('导入已有材料') : tab === 'result' ? msg('交付结果') : tab);
  const switcher = episodeSwitcher(r);
  const crumbs = [[msg('作品'), '#/'], [S.project.title, `#/p/${S.project.projectId}/story`], [tabName]];
  frame(r, crumbs,
    h('div', { class: 'project-layout' + (S.pinPanel ? ' pinned' : '') },
      h('section', { class: 'workspace' }, page),
      h('div', { class: 'drawer-backdrop', hidden: !S.drawerOpen, onclick: () => toggleActivityDrawer(false) }),
      await agentPanel()),
    { statusBar: progressCapsule(r), switcher });
  listen(S.project.projectId);
}

// ── 实时同步：SSE，断线续读 ─────────────────────────────────────────────
function listen(projectId) {
  if (S.es?.projectId === projectId && S.es.readyState !== EventSource.CLOSED) { paintLive(S.es.readyState === EventSource.OPEN); return; }
  S.es?.close();
  if (S.es?.projectId !== projectId) S.lastSeq = 0;
  const afterParam = S.lastSeq > 0 ? S.lastSeq : 'latest';
  const es = new EventSource(`/api/projects/${encodeURIComponent(projectId)}/events?after=${afterParam}&page=${PAGE_ID}`);
  es.addEventListener('command', e => { try { runCommand(JSON.parse(e.data)); } catch {} });
  es.addEventListener('ready', e => { try { const seq = JSON.parse(e.data).seq; if (seq > S.lastSeq) S.lastSeq = seq; } catch {} });
  es.projectId = projectId;
  S.es = es;
  let timer = null;
  let dropped = false;
  const syncView = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (S.panel?.reload) { S.panel.reload().catch(() => {}); refreshPanel(); return; }
      if (document.querySelector('dialog[open], .import-wizard, .kickoff-wizard')) { refreshPanel(); return; }
      render({ quiet: true });
    }, 250);
  };
  es.onopen = () => {
    paintLive(true);
    if (dropped) { dropped = false; syncView(); }
  };
  es.onerror = async () => {
    dropped = true;
    paintLive(false);
    const res = await fetch('/api/whoami', { credentials: 'same-origin' }).catch(() => null);
    if (res?.status === 401) { es.close(); showError(new Error(msg('工作台会话已失效。请运行 openbacklot web 或让宿主调用 open_workbench 获取新链接。'))); }
  };
  es.addEventListener('change', e => {
    try { S.lastSeq = JSON.parse(e.data).seq; } catch {}
    S.scriptRefCache?.clear();
    syncView();
  });
}
function paintLive(on) {
  S.liveOnline = on;
  const live = $('#live'); if (!live) return;
  if (S.project) {
    live.className = 'live-pill' + (S.panelSummary?.blocked ? ' bad' : S.panelSummary?.active ? ' info' : on ? ' on' : '');
    live.setAttribute('aria-label', msg('任务动态 · ') + liveLabel());
    if (live.lastChild) live.lastChild.textContent = liveLabel();
  } else {
    live.className = 'live' + (on ? ' on' : '');
    if (live.lastChild) live.lastChild.textContent = on ? msg('实时同步') : msg('重连中…');
  }
}

function captureUiState() {
  const openDetails = new Set();
  document.querySelectorAll('details[open]').forEach(d => {
    if (d.classList.contains('ui-menu')) return;
    const k = d.dataset.keep || d.querySelector(':scope > summary')?.textContent?.trim();
    if (k) openDetails.add(k);
  });
  const media = [];
  document.querySelectorAll('video, audio').forEach(m => {
    if (m.currentSrc && (m.currentTime > 0 || !m.paused)) media.push({ src: m.getAttribute('src'), time: m.currentTime, paused: m.paused });
  });
  return {
    scrollY: window.scrollY,
    taskScroll: $('.task-list')?.scrollTop ?? 0,
    floorScroll: $('.floor-strip')?.scrollLeft ?? 0,
    openDetails,
    media
  };
}

function restoreUiState(snap) {
  if (!snap) return;
  if (snap.openDetails.size) {
    document.querySelectorAll('details').forEach(d => {
      if (d.classList.contains('ui-menu')) return;
      const k = d.dataset.keep || d.querySelector(':scope > summary')?.textContent?.trim();
      if (k && snap.openDetails.has(k)) d.open = true;
    });
  }
  const tl = $('.task-list');
  if (tl && snap.taskScroll) tl.scrollTop = snap.taskScroll;
  // 正在翻看别的镜头时，新结果到了也留在原处。
  const fs = $('.floor-strip');
  if (fs && snap.floorScroll) fs.scrollLeft = snap.floorScroll;
  if (snap.media.length) {
    document.querySelectorAll('video, audio').forEach(m => {
      const saved = snap.media.find(x => x.src && x.src === m.getAttribute('src'));
      if (!saved) return;
      const apply = () => {
        try { m.currentTime = saved.time; } catch {}
        if (!saved.paused) m.play().catch(() => {});
      };
      if (m.readyState >= 1) apply();
      else m.addEventListener('loadedmetadata', apply, { once: true });
    });
  }
  scrollTo(0, snap.scrollY);
}

// ── 渲染 ───────────────────────────────────────────────────────────────
let rendering = 0;
async function render({ quiet } = {}) {
  const ticket = ++rendering;
  if (S.panel?.container && !S.panel.container.isConnected) S.panel?.destroy?.();
  const r = route();
  const snap = quiet ? captureUiState() : null;
  try {
    if (!S.me) S.me = await api('/whoami');
    if (!S.projects.length && r.view !== 'home') { try { S.projects = await api('/projects'); } catch {} }
    if (r.view !== 'project') { S.es?.close(); S.es = null; S.project = null; S.drawerOpen = false; }
    if (r.view === 'home') { if (await homeView(r, quiet) === false) return; }
    else if (r.view === 'studio') await studioView(r);
    else if (r.view === 'library') await libraryView(r);
    else if (r.view === 'settings') await settingsView(r, frame);
    else await projectView(r);
    if (ticket !== rendering) return;
    if (quiet) restoreUiState(snap);
    else scrollTo(0, 0);
  } catch (error) {
    if (error.status === 401) {
      $('#app').replaceChildren(h('div', { class: 'gate' }, h('h1', { text: msg('需要本机链接') }),
        h('p', { class: 'muted', text: msg('请在终端运行 openbacklot web，或让宿主调用 open_workbench，再打开给出的一次性链接。') })));
      return;
    }
    if (!$('.ws-shell')) frame(r, [[msg('出错了')]], h('div', { class: 'empty', text: error.message }));
    else showError(error);
  }
}

S.render = render;
S.refreshPanel = refreshPanel;
S.askAgent = askAgent;

{
  const q = new URLSearchParams(location.search);
  if (q.get('project') && q.get('version') && ['content', 'media', 'render'].includes(q.get('type')))
    history.replaceState(null, '', '/#/p/' + [q.get('project'), 'result', q.get('type'), q.get('version')].map(encodeURIComponent).join('/'));
  else if (q.get('project') && ['settings', 'import', 'kickoff'].includes(q.get('tab'))) history.replaceState(null, '', '/#/p/' + encodeURIComponent(q.get('project')) + '/' + q.get('tab'));
  else if (q.get('project')) history.replaceState(null, '', `/#/p/${q.get('project')}/${q.get('episode') ? 'board/' + q.get('episode') : 'plan'}`);
  else if (q.get('view') === 'routing') history.replaceState(null, '', '/#/settings/routing');
}
render();
function periodicSync() {
  if (S.project?.mode === 'edit' || route().view === 'studio') return;
  if (document.hidden) return;
  const editing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
  if (S.project) {
    if (S.es?.readyState === EventSource.CLOSED) listen(S.project.projectId);
    refreshPanel();
    return;
  }
  if (!editing && !document.querySelector('dialog[open]')) {
    const r = route();
    if ((r.view === 'home' && !homeInteracting()) || (r.view === 'settings' && r.page === 'hosts' && !$('.ws-shell[data-mobile-open="true"]'))) render({ quiet: true });
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (S.panel?.reload) S.panel.reload().catch(() => {});
  periodicSync();
});
setInterval(periodicSync, 4000);
