// OpenBacklot 工作台。外壳与页面结构参照 aiduanju 后台；与 MCP 共用同一套用例（同源 HTTP）。
// 无框架；全部节点由 h() 生成，事件用 addEventListener，不写行内脚本与行内样式（CSP）。

import {
  $, S, h, icon, preferences, api, opId, fileBase64, short, when, toast, clickable, showError, act,
  KIND, PRIMARY_TABS, TABS, STATE, SOURCE, USE_LABEL, WAIT_TONE, scopeLabel, textOf, route, go, mediaUrl,
  confirmDialog, formDialog, heading, moreMenu, episodePicker, checksBar, warningGroups, boardFixInstructions,
  modKey, pathJoin, copyText, fieldLabel, formatContextMention
} from './dom.js';
import { editProject } from './edit-project.js';
import { importWizard } from './import-wizard.js';
import { openBatchUploadDialog } from './batch-upload.js';
import { kickoffWizard } from './kickoff-wizard.js';
import {
  mediaElement, acceptedOf, latestOf, pendingCandidates, shotMediaCell, shotMediaStatus, shotPanel, assetPanel
} from './media-panel.js';
import { planTab } from './plan-view.js';
import { rememberFeedback, moveDialog, deleteDialog, projectSettingsTab, settingsView } from './settings-view.js';
import { finalTab, deliveredVersion } from './delivery-view.js';
import { renderDirectorDashboard } from './director-view.js';
import { openStageEditorDialog } from './stage-editor.js';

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
    h('summary', { class: 'btn ui-ghost-btn', 'aria-label': '主题', title: '主题' }, icon(current === 'dark' ? 'moon' : current === 'light' ? 'sun' : 'system')),
    h('div', { class: 'ui-menu-panel', role: 'menu' },
      [['light', '浅色', 'sun'], ['dark', '深色', 'moon'], ['system', '跟随系统', 'system']].map(([v, label, ic]) =>
        h('button', { role: 'menuitemradio', 'aria-checked': String(current === v), onclick: e => set(v, e.currentTarget.closest('details')) }, icon(ic), label))));
}

const narrowScreen = window.matchMedia('(max-width: 800px)');
function syncSidebar() {
  const shell = $('.ws-shell');
  if (!shell) return;
  const mobile = narrowScreen.matches;
  const open = mobile ? shell.dataset.mobileOpen === 'true' : shell.dataset.sidebar !== 'collapsed';
  const label = mobile ? (open ? '关闭导航' : '打开导航') : (open ? '收起侧栏' : '展开侧栏');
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
  if(S.project?.mode==='edit')return [{tab:'edit',label:'纯剪辑',glyph:'final',href:'#/p/'+S.project.projectId+'/edit',current:true}];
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
  const link = (href, label, ic, current, count, { countTone = '', stepNum = null, extraClass = '' } = {}) => h('a', {
    class: 'sb-link' + (extraClass ? ' ' + extraClass : ''),
    href,
    'aria-current': current ? 'page' : null,
    title: label,
    onclick: closeMobile
  },
    icon(ic),
    stepNum ? h('span', { class: 'sb-step-num', text: stepNum }) : null,
    h('span', { class: 'sb-label', text: label }),
    count != null ? h('span', { class: 'count' + (countTone ? ' ' + countTone : ''), text: String(count) }) : null);
  const groups = [];
  if (r.view === 'project' && S.project) {
    const pid = S.project.projectId;
    const badges = S.project.tabBadges ?? {};
    groups.push(h('div', { class: 'sb-project' },
      h('a', { href: '#/' }, icon('back'), h('span', { class: 'sb-label', text: '所有作品' })),
      h('span', { class: 'sb-project-name', title: S.project.title, text: S.project.title })));
    groups.push(h('div', { class: 'sb-group sb-stage-group' },
      h('div', { class: 'sb-group-label', text: '创作主线' }),
      stageLinks(r).map(({ tab, label, glyph, href, current }, idx) => {
        const b = badges[tab];
        return link(
          href, label, glyph, current,
          b?.count || null,
          { countTone: b?.tone || '', stepNum: String(idx + 1).padStart(2, '0'), extraClass: 'sb-stage-link' }
        );
      })));
    if(S.project.mode!=='edit') groups.push(h('div', { class: 'sb-group' }, h('div', { class: 'sb-group-label', text: '制片管理' }),
      link(`#/p/${pid}/plan`, '制片进度', 'production', r.tab === 'plan', badges.plan?.count || null, { countTone: badges.plan?.tone || '' }),
      link(`#/p/${pid}/kickoff`, '开局引导', 'production', r.tab === 'kickoff'),
      link(`#/p/${pid}/import`, '导入材料', 'original', r.tab === 'import'),
      link(`#/p/${pid}/settings`, '项目设置', 'settings', r.tab === 'settings')));
    groups.push(h('div', { class: 'sb-group' }, h('div', { class: 'sb-group-label', text: '工作台' }),
      link('#/library', '全局资源库', 'assets', false),
      link('#/settings/routing', '工具与宿主', 'models', false)));
  } else {
    groups.push(h('div', { class: 'sb-group' }, h('div', { class: 'sb-group-label', text: '工作台' }),
      link('#/', '作品', 'home', r.view === 'home', S.projects.length || null),
      link('#/library', '全局资源库', 'assets', r.view === 'library')));
    groups.push(h('div', { class: 'sb-group' }, h('div', { class: 'sb-group-label', text: '设置' }),
      link('#/settings/routing', 'Agent 与媒体工具', 'models', r.view === 'settings' && r.page === 'routing'),
      link('#/settings/hosts', '宿主与连接', 'agents', r.view === 'settings' && r.page === 'hosts')));
  }
  return h('aside', { class: 'ws-sidebar', id: 'workspace-nav', 'aria-label': '主导航' },
    h('div', { class: 'sb-brand-row' },
      h('a', { class: 'sb-brand', href: '#/', 'aria-label': 'OpenBacklot 作品首页', onclick: closeMobile },
        brandIcon(),
        h('span', { class: 'sb-brand-text' }, h('strong', { text: 'OpenBacklot' }), h('small', { text: '开放片场' }))),
      h('button', { class: 'ui-ghost-btn sidebar-close', 'aria-label': '关闭导航', onclick: closeMobile }, icon('close'))),
    h('nav', { class: 'sb-nav' }, groups),
    h('div', { class: 'sb-foot' },
      h('span', { text: S.me?.canApprove ? '本机用户' : '' }),
      h('span', { text: ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(location.hostname) ? '仅本机 127.0.0.1' : `局域网 · ${location.host}` })));
}

function episodeRail(r) {
  if (r.view !== 'project' || !S.project) return null;
  if (!['story', 'script', 'board', 'final'].includes(r.tab)) return null;
  const pid = S.project.projectId;
  const epTab = r.tab === 'script' ? 'story' : r.tab;
  const rawEps = S.project.episodeNumbers?.length ? S.project.episodeNumbers : [r.episode || 1];
  const eps = [...new Set([...rawEps, r.episode || 1])].sort((a, b) => a - b);
  const maxEp = Math.max(1, ...eps);
  let compact = preferences.getItem('openbacklot.epRail') === 'compact';

  const listEl = h('div', { class: 'ep-rail-list', role: 'list' });
  const items = eps.map(ep => {
    const code = ep < 100 ? String(ep).padStart(2, '0') : String(ep);
    const active = ep === (r.episode || 1);
    const item = h('a', {
      class: 'ep-rail-item',
      role: 'listitem',
      href: `#/p/${pid}/${epTab}/${ep}`,
      'aria-current': active ? 'page' : null,
      title: `第 ${ep} 集`,
      'data-ep': String(ep)
    },
      h('span', { class: 'ep-rail-num', text: code }),
      h('span', { class: 'ep-rail-label', text: `第 ${ep} 集` }));
    return { ep, item };
  });
  listEl.append(...items.map(x => x.item));

  const searchInput = h('input', {
    class: 'ep-rail-search',
    type: 'search',
    placeholder: '筛选或输入集号回车…',
    'aria-label': '筛选或跳转分集'
  });
  searchInput.addEventListener('input', () => {
    const q = searchInput.value.trim().replace(/^第|集$/g, '');
    for (const { ep, item } of items) {
      item.hidden = Boolean(q) && !String(ep).includes(q) && !`第${ep}集`.includes(q);
    }
  });
  searchInput.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const num = Number(searchInput.value.trim().replace(/[^\d]/g, ''));
    if (num >= 1 && Number.isFinite(num)) {
      e.preventDefault();
      go(`#/p/${pid}/${epTab}/${num}`);
    }
  });

  const toggleBtn = h('button', {
    type: 'button',
    class: 'ep-rail-toggle',
    title: compact ? '展开分集栏' : '缩略分集栏',
    'aria-label': compact ? '展开分集栏' : '缩略分集栏',
    onclick: () => {
      compact = !compact;
      preferences.setItem('openbacklot.epRail', compact ? 'compact' : 'expanded');
      rail.dataset.compact = String(compact);
      const bodyWrap = rail.closest('.studio-body');
      if (bodyWrap) bodyWrap.dataset.epCompact = String(compact);
      toggleBtn.title = compact ? '展开分集栏' : '缩略分集栏';
      toggleBtn.setAttribute('aria-label', toggleBtn.title);
    }
  }, icon('panel'));

  const rail = h('aside', { class: 'episode-rail', 'aria-label': '分集切换', 'data-compact': String(compact) },
    h('div', { class: 'ep-switch-mobile' }, episodePicker(r, eps, epTab, {}, { inline: true })),
    h('div', { class: 'ep-rail-head' },
      h('span', { class: 'ep-rail-title' }, '分集切换', h('span', { class: 'ep-rail-count', text: `${eps.length}` })),
      toggleBtn),
    h('div', { class: 'ep-rail-search-wrap' }, searchInput),
    listEl,
    h('div', { class: 'ep-rail-foot' },
      h('a', {
        class: 'btn small ep-rail-add',
        href: `#/p/${pid}/${epTab}/${maxEp + 1}`,
        title: `新建第 ${maxEp + 1} 集`
      }, icon('plus'), h('span', { class: 'ep-rail-add-text', text: `新建第 ${maxEp + 1} 集` }))));
  return rail;
}

function liveLabel() {
  if (S.panelSummary?.blocked) return `${S.panelSummary.blocked} 项需处理`;
  if (S.panelSummary?.active) return `${S.panelSummary.active} 项进行中`;
  return S.liveOnline ? '实时同步' : (S.liveOnline === false ? '重连中…' : '未同步');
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

function header(crumbs) {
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
    if (i) trail.push(h('span', { class: 'sep', text: '/' }));
    trail.push(href ? h('a', { href, title: label, text: label }) : h('span', { text: label }));
  });
  const liveNode = S.project && S.project.mode!=='edit'
    ? h('button', {
      type: 'button',
      class: 'live-pill' + (S.panelSummary?.blocked ? ' bad' : S.panelSummary?.active ? ' info' : S.liveOnline ? ' on' : ''),
      id: 'live', 'aria-expanded': String(S.drawerOpen), 'aria-controls': 'activity-drawer',
      title: '查看进行中的任务、Agent 与素材生成',
      onclick: () => toggleActivityDrawer()
    }, h('span', { class: 'dot' }), h('span', { text: liveLabel() }))
    : null;
  return h('header', { class: 'ws-header' },
    h('button', { class: 'ui-ghost-btn sidebar-toggle', 'aria-controls': 'workspace-nav', onclick: toggle }, icon('panel')),
    h('span', { class: 'ws-header-sep' }),
    h('nav', { class: 'ws-crumbs', 'aria-label': '位置' }, trail),
    h('span', { class: 'spacer' }),
    liveNode,
    h('button', { class: 'ws-search', 'aria-label': '搜索作品与页面', onclick: openPalette }, icon('search'), h('span', { text: '搜索作品与页面' }), h('kbd', { text: modKey })),
    themeMenu());
}

function frame(r, crumbs, body, { statusBar = null, epRail = null } = {}) {
  const collapsed = preferences.getItem('openbacklot.sidebar') === 'collapsed';
  const epCompact = epRail ? epRail.dataset.compact === 'true' : false;
  const app = $('#app');
  const mobileTabs = r.view === 'project' && S.project
    ? h('nav', { class: 'mobile-stages', 'aria-label': '创作主线' },
      stageLinks(r).map(({ href, current, label, glyph }) => h('a', { href, 'aria-current': current ? 'page' : null }, icon(glyph), label)))
    : null;
  app.replaceChildren(h('div', { class: 'ws-shell', 'data-sidebar': collapsed ? 'collapsed' : 'expanded' },
    sidebar(r),
    h('div', { class: 'ws-backdrop', onclick: resetSidebar }),
    h('div', { class: 'ws-main' },
      header(crumbs), mobileTabs,
      h('div', { class: 'activity', id: 'activity' }),
      statusBar,
      h('div', { class: 'studio-body' + (epRail ? ' has-ep-rail' : ''), 'data-ep-compact': epRail ? String(epCompact) : null },
        epRail,
        h('div', { class: 'content' }, h('main', {}, body))))));
  syncSidebar();
  const active = $('.ep-rail-item[aria-current="page"]');
  if (active?.offsetHeight) active.closest('.ep-rail-list').scrollTop = Math.max(0, active.offsetTop - 120);
}

async function quickDirectorNoteDialog({ episode = 1, seq = null, shotId = null, asset = null, defaultAction = 'retake_video', defaultNote = '' } = {}) {
  const pid = S.project?.projectId;
  if (!pid) return;
  const where = seq ? `第 ${episode} 集 · 第 #${seq} 镜` : (asset ? `设定「${asset}」` : `第 ${episode} 集`);
  const form = await formDialog(`⚡ 交给 Agent 修改 · ${where}`, [
    {
      name: 'action',
      label: '你想让 Agent 做什么',
      type: 'select',
      value: defaultAction,
      options: [
        ['retake_video', '按意见重拍这一镜视频'],
        ['edit_dialogue', '改这句台词并重新配音'],
        ['fix_shot', '修改这一镜的分镜与提示词'],
        ['custom', '其他导演修改意见']
      ]
    },
    {
      name: 'note',
      label: '一句话修改意见（直接发给当前 Cindy Agent，无需复制 @ 标签）',
      type: 'textarea',
      value: defaultNote,
      required: true,
      placeholder: '例如：光线偏暗，主体脸部提亮一点，镜头推近慢一半'
    }
  ], '立即交给 Agent');
  if (!form?.note?.trim()) return;
  try {
    const res = await api(`/projects/${pid}/director-note`, {
      method: 'POST',
      body: { episode, seq, shot: shotId, asset, action: form.action, note: form.note.trim() }
    });
    if (res.dispatched === false && res.fallbackCopyText) {
      await copyText(res.fallbackCopyText).catch(() => false);
      toast('未检测到 Cindy 在线接单，已将完整修改指令复制到剪贴板，直接粘贴发给 Agent 即可');
    } else {
      toast(`已直接派发给 Cindy Agent：${where}`);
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
    toast(res.message || '已开始生成 0 费用动态故事板（Animatic）');
    go(`#/p/${pid}/final/${episode}`);
  };
  if (buttonEl) return act(buttonEl, run, '生成动态故事板…');
  try { await run(); } catch (error) { showError(error); }
}

async function quickStartDialog() {
  const form = await formDialog('一句话极速开新片', [
    { name: 'prompt', label: '你想拍什么？直接说一句话（自动起名、建目录）', type: 'textarea', required: true, placeholder: '例如：雨夜末班电车，售票员捡到一张明天日期的车票，拍一集一分钟悬疑短剧' },
    { name: 'title', label: '自定义片名（可留空自动提取）' },
    { name: 'preset', label: '协作节奏', type: 'select', value: '', options: [
      ['', '建好后再选'],
      ['one_click_auto', '全自动导演：0 中途确认，整片盲看后直出成片'],
      ['managed_fast', '联合导演（推荐）：仅开拍前 1 次定调，之后自动出片'],
      ['precision_control', '专业制作：每一步文字稿和每一镜均由我采纳']
    ] }
  ], '立即建项并开始');
  if (!form?.prompt?.trim()) return;
  try {
    const res = await api('/projects/quick-create', {
      method: 'POST',
      body: { prompt: form.prompt.trim(), ...(form.title.trim() ? { title: form.title.trim() } : {}), ...(form.preset ? { preset: form.preset } : {}) }
    });
    toast(`已极速创建《${res.title}》`);
    go(`#/p/${res.projectId}/plan`);
  } catch (error) { showError(error); }
}

// ── 命令面板 ⌘K ───────────────────────────────────────────────────────
function openPalette() {
  $('dialog.command-palette')?.remove();
  const items = [
    ['快捷操作', '一句话极速开新片…', 'action:quick_create'],
    ['导航', '作品', '#/'],
    ['导航', '全局资源库', '#/library'],
    ['导航', 'Agent 与媒体工具', '#/settings/routing'],
    ['导航', '宿主与连接', '#/settings/hosts']
  ];
  for (const p of S.projects) items.push(['作品', p.title, `#/p/${p.projectId}/plan`]);
  if (S.project) {
    for (const [tab, label] of TABS) items.push([S.project.title, label, `#/p/${S.project.projectId}/${tab}`]);
    items.push([S.project.title, '开局规划引导', `#/p/${S.project.projectId}/kickoff`]);
  }
  const input = h('input', { placeholder: '输入作品或页面名…', 'aria-label': '搜索' });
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
    if (!shown.length) list.append(h('div', { class: 'cmd-empty', text: '没有匹配的页面' }));
  };
  const dialog = h('dialog', { class: 'command-palette' },
    h('div', { class: 'cmd-head' }, icon('search'), input,
      h('button', { class: 'ui-ghost-btn', 'aria-label': '关闭搜索', onclick: () => dialog.close() }, icon('close'))), list);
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
    h('b', { text: `改稿影响预览：采纳此版${impact.summary}` }),
    h('ul', { class: 'small' }, impact.changed.map(c => h('li', {
      text: `${impact.kind === 'assets' ? `第 ${c.episode} 集第 ${c.seq} 镜` : `第 ${c.seq} 镜`}（${c.uses.join('、')}）：${c.reasons.join('、')}`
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
    if (!a) { items.push(h('li', {}, h('span', { class: 'badge ok', text: '新增' }), ` 第 ${seq} 镜：${textOf(b.action ?? b.description ?? b.scene)}`)); continue; }
    if (!b) { items.push(h('li', {}, h('span', { class: 'badge bad', text: '删除' }), ` 第 ${seq} 镜：${textOf(a.action ?? a.description ?? a.scene)}`)); continue; }
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => k !== 'id' && k !== 'seq');
    const changed = keys.filter(k => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null));
    if (changed.length) {
      items.push(h('li', {}, h('span', { class: 'badge info', text: '改动' }), ` 第 ${seq} 镜：`, changed.map(k => fieldLabel(k)).join('、')));
    }
  }
  return h('div', { class: 'card flat stack' },
    h('b', { class: 'small', text: items.length ? `分镜结构差异（共 ${items.length} 镜变动）` : '分镜结构与基准版一致' }),
    items.length ? h('ul', { class: 'small' }, items) : null);
}

async function approveRevision(pid, revId, expectedCurrent, onChanged, btn) {
  return act(btn, async () => {
    await api(`/projects/${pid}/revisions/${revId}/approve`, { method: 'POST', body: { expectedCurrent: expectedCurrent ?? null, operationId: opId() } });
    toast(`已采纳 ${short(revId)}`); onChanged();
  });
}

async function rejectRevision(pid, revId, kind, onChanged, btn) {
  const chips = kind === 'storyboard' ? ['台词未逐字引用原稿', '景别/运镜缺少变化', '动作或空间交待不清'] : ['剧情节奏偏慢', '人物口吻不够贴合', '细节缺失'];
  const form = await formDialog('退回这一版', [{ name: 'note', label: '退回意见（会交给 Agent）', type: 'textarea', required: true, chips }], '退回');
  if (!form) return;
  return act(btn, async () => {
    await api(`/projects/${pid}/revisions/${revId}/reject`, { method: 'POST', body: { note: form.note, operationId: opId() } });
    toast('已退回'); onChanged();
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
    ? `Agent 已提交修复版候选（${short(latest.id)}），已修复当前版本的 ${accErrs} 处错误（新版 0 错误），采纳后立即生效。`
    : candErrs != null
      ? `有待审核的新版候选（${short(latest.id)}，规则检查 ${candErrs ? `${candErrs} 处错误` : '0 错误'}${candPending ? `、${candPending} 条警告待处理` : ''}）${acc ? '，当前下方展示的仍是旧采纳版。' : '。'}`
      : `有待审核的新版候选（${short(latest.id)}）${acc ? '，当前下方展示的仍是旧采纳版。' : '。'}`;
  const sub = `${SOURCE(latest.source)} · ${when(latest.created)}${candidates.length > 1 ? ` · 共 ${candidates.length} 个待审候选（采纳新版后其余旧候选会自动归档）` : ''}`;
  return h('section', { class: 'pending-banner' + (ready ? ' ready' : ''), 'aria-label': '待采纳候选提示' },
    h('div', { class: 'row between' },
      h('div', { class: 'row' },
        h('span', { class: 'badge ' + (ready ? 'ok' : 'warn'), text: fixedAll ? '修复版待采纳' : '待采纳新版' }),
        h('b', { text: headline })),
      h('div', { class: 'row' },
        S.me?.canApprove ? h('button', {
          type: 'button', class: 'small primary',
          text: fixedAll ? '一键采纳修复版' : '采纳最新版',
          onclick: e => approveRevision(pid, latest.id, acc?.id ?? null, onChanged, e.currentTarget)
        }) : null,
        h('button', { type: 'button', class: 'small', text: '查看改动', onclick: () => onInspect?.(latest.id) }),
        S.me?.canApprove ? h('button', {
          type: 'button', class: 'small danger', text: '退回',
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
  if (!rows.length) return h('div', { class: 'empty', text: '还没有任何版本。可以“请 Agent 写”，或在网页直接编辑。' });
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
      if (viewButton) viewButton.textContent = open ? '收起' : (row.state === 'accepted' ? '查看' : '对照');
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
      const basePicker = others.length ? h('label', { class: 'row small muted' }, '对照基准：',
        h('select', { class: 'time-input', style: null, onchange: e => { compareBaseId = e.target.value; fill().catch(showError); } },
          h('option', { value: '', text: '仅看本版', selected: !compareBaseId }),
          others.map(o => h('option', {
            value: o.id,
            text: `${short(o.id)}（${STATE[o.state]?.[0] ?? o.state} · ${SOURCE(o.source)}）`,
            selected: o.id === compareBaseId
          })))) : null;
      const struct = kind === 'storyboard' && baseRev ? storyboardDiff(baseRev, rev) : null;
      const diffNode = baseRev != null ? (struct
        ? h('div', { class: 'stack' }, struct, h('details', {}, h('summary', { class: 'small muted', text: '查看原始 JSON 文本差异' }), lineDiff(asText(baseRev), asText(rev))))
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
    viewButton = h('button', { class: 'small', text: row.state === 'accepted' ? '查看' : '对照', onclick: () => toggle().catch(showError) });
    const buttons = [viewButton];
    if (row.state === 'candidate' && S.me?.canApprove) {
      buttons.push(h('button', {
        class: 'small primary', text: '采纳', onclick: e => approveRevision(pid, row.id, content.accepted?.id ?? null, onChanged, e.currentTarget)
      }));
      buttons.push(h('button', {
        class: 'small danger', text: '退回', onclick: e => rejectRevision(pid, row.id, kind, onChanged, e.currentTarget)
      }));
    }
    head = clickable(h('div', { class: 'meta' }, icon('chevron'), h('span', { class: 'badge ' + tone, text: label }), h('span', { class: 'mono', text: short(row.id) }),
      h('span', { text: SOURCE(row.source) }), h('span', { text: when(row.created) }), h('span', { text: '基于 ' + short(row.base) })),
      () => toggle().catch(showError), '点击展开内容');
    const el = h('div', { class: 'version', 'data-rev-id': row.id },
      h('div', { class: 'row between' }, head, h('div', { class: 'row' }, buttons)),
      row.review?.note ? h('div', { class: row.state === 'rejected' ? 'note' : 'note-info' },
        (row.state === 'rejected' ? '退回意见：' : '采纳说明：') + row.review.note, ' ',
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
  const form = await formDialog('交给 Agent', [
    { name: 'kind', label: '要做的内容', type: 'select', options: kinds, value: kind ?? 'storyboard' },
    { name: 'episode', label: '集数（大纲、设定库不需要）', type: 'number', value: episode ?? 1 },
    { name: 'instructions', label: '要求', type: 'textarea', required: true, value: initial.instructions ?? '', placeholder: '例如：按原稿第一集写三镜分镜，台词逐字引用原稿。' },
    { name: 'prefs', label: '创作偏好', type: 'select', options: [['apply', '使用适用的偏好'], ['skip', '本次任务跳过偏好']] },
    { type: 'static', text: '任务会以当前已采纳的版本为输入。Agent 领取后按工种写作说明交稿，交回的稿件会出现在对应页面等你审核。' }
  ], '创建任务');
  if (!form) return;
  const body = { kind: form.kind, instructions: form.instructions, skipPreferences: form.prefs === 'skip' };
  if (KIND[form.kind]?.episode) body.episode = Number(form.episode) || 1;
  try {
    const task = await api(`/projects/${S.project.projectId}/tasks`, { method: 'POST', body });
    toast(`已创建任务 ${short(task.id)}，${task.waiting?.message ?? ''}`);
    refreshPanel();
  } catch (error) { showError(error); }
}

const TASK = { queued: ['等待领取', 'warn'], claimed: ['处理中', 'info'], waiting_author: ['待你审核', 'warn'], done: ['已完成', 'ok'], cancelled: ['已取消', ''] };

async function agentPanel() {
  const pid = S.project.projectId;
  const [hostsData, tasksData] = await Promise.all([api('/hosts'), api(`/projects/${pid}/tasks`)]);
  S.hostsOnline = hostsData.online;
  const level = { none: ['尚未握手', ''], discovery: ['仅发现工具', 'warn'], report: ['已握手', 'info'], delivery: ['已交付过任务', 'ok'] };
  const hosts = hostsData.hosts.map(host => {
    const [l, tone] = level[host.level] ?? [host.level, ''];
    const s = host.report?.supports ?? {};
    const caps = [['能接单', s.sessionClaim || s.autoClaim], ['自动接单', s.autoClaim], ['可查询', s.query]];
    return h('div', { class: 'agent-item' },
      h('div', { class: 'row between' }, h('b', { text: host.name }),
        h('span', { class: 'badge ' + (hostsData.online.includes(host.name) ? 'ok' : ''), text: hostsData.online.includes(host.name) ? '在线' : '离线' })),
      h('div', { class: 'row' }, h('span', { class: 'badge ' + tone, text: l }),
        host.report ? caps.map(([name, ok]) => h('span', { class: 'badge ' + (ok ? 'ok' : ''), text: ok ? name : name + '·待验证' })) : h('span', { class: 'badge', text: '能力待验证' })));
  });
  const tasks = tasksData.tasks.filter(t => t.status !== 'done' && t.status !== 'cancelled').reverse().slice(0, 20).map(t => {
    const [l, tone] = TASK[t.status] ?? [t.status, ''];
    const kindLabel = KIND[t.kind]?.label ?? (t.kind === 'board' ? '分镜（旧格式）' : t.kind);
    return h('div', { class: 'task-item' },
      h('div', { class: 'row between' }, h('span', {}, h('b', { text: kindLabel }), t.episode ? ` · 第 ${t.episode} 集` : ''), h('span', { class: 'badge ' + tone, text: t.waiting?.label ?? l })),
      h('div', { class: 'small', text: t.instructions }),
      t.preferences?.length ? h('details', {}, h('summary', { text: '本轮创作偏好' }), t.preferences.map(p => h('div', { class: 'small', text: [scopeLabel[p.scope], 'v' + p.version, p.rule, p.condition].filter(Boolean).join(' · ') }))) : null,
      t.waiting ? h('div', { class: 'why ' + t.waiting.reason, text: t.waiting.message + (t.waiting.nextStep ? '。' + t.waiting.nextStep : '') }) : null,
      h('div', { class: 'row' },
        t.waiting?.retry ? h('button', {
          class: 'small', text: '继续派发', onclick: e => act(e.currentTarget, async () => {
            await api('/projects/' + pid + '/tasks/' + t.id + '/dispatch', { method: 'POST', body: {} });
            await refreshPanel();
          })
        }) : null,
        S.me?.canApprove ? h('button', {
          class: 'small danger', text: '取消任务', onclick: async e => {
            const btn = e.currentTarget;
            if (!await confirmDialog('取消任务', `取消任务「${kindLabel}${t.episode ? ` · 第 ${t.episode} 集` : ''}」？未交付的任务将被撤回。`, '确认取消', { danger: true })) return;
            act(btn, async () => {
              await api(`/projects/${pid}/tasks/${t.id}/cancel`, { method: 'POST', body: {} });
              toast('已取消任务');
              await refreshPanel();
              S.render?.({ quiet: true });
            });
          }
        }) : null),
      h('div', { class: 'row small muted' }, h('span', { class: 'mono', text: '任务 ' + short(t.id) }),
        h('button', { class: 'link small', text: '复制编号', onclick: async () => toast(await copyText(t.id) ? '已复制任务编号' : '复制失败，请手动选择任务编号') })));
  });
  const runs = (tasksData.runs ?? []).map(run => h('div', { class: 'task-item' },
    h('div', { class: 'row between' },
      h('span', {}, h('b', { text: run.kind === 'plan' ? '制作计划' : 'Agent 执行' }), run.episode ? ` · 第 ${run.episode} 集` : ''),
      h('span', { class: 'badge ' + (run.tone ?? 'info'), text: run.label ?? '进行中' })),
    h('div', { class: 'small', text: run.title }),
    run.target ? h('div', { class: 'small muted', text: `当前步骤：${run.target}` }) : null,
    run.message ? h('div', { class: 'why ' + (run.error ? 'waiting_config' : 'in_progress'), text: run.message }) : null,
    h('div', { class: 'row' },
      (run.kind === 'plan' && run.error && S.me?.canApprove) ? h('button', {
        class: 'small primary', text: '重试', onclick: e => act(e.currentTarget, async () => {
          await api(`/projects/${pid}/plans/${run.id}/control`, { method: 'POST', body: { action: 'retry_runner' } });
          toast('已重试当前步'); await refreshPanel(); S.render?.({ quiet: true });
        })
      }) : null,
      (run.kind === 'plan' && S.me?.canApprove) ? h('button', {
        class: 'small', text: '暂停', onclick: e => act(e.currentTarget, async () => {
          await api(`/projects/${pid}/plans/${run.id}/control`, { method: 'POST', body: { action: 'pause' } });
          toast('已暂停计划'); await refreshPanel(); S.render?.({ quiet: true });
        })
      }) : null,
      (run.kind === 'plan' && S.me?.canApprove) ? h('button', {
        class: 'small danger', text: '取消', onclick: async e => {
          const btn = e.currentTarget;
          if (!await confirmDialog('取消制作计划', `取消计划「${run.title}」？未交稿任务会一起撤回，已有素材保留。`, '确认取消', { danger: true })) return;
          act(btn, async () => {
            await api(`/projects/${pid}/plans/${run.id}/control`, { method: 'POST', body: { action: 'cancel' } });
            toast('已取消计划'); await refreshPanel(); S.render?.({ quiet: true });
          });
        }
      }) : null,
      (run.kind === 'media' && S.me?.canApprove) ? h('button', {
        class: 'small danger', text: '停止', onclick: async e => {
          const btn = e.currentTarget;
          if (!await confirmDialog('停止后台派单', `停止「${run.title}」的后台派单与跟踪？已在外部发起的生成不会自动退款。`, '确认停止', { danger: true })) return;
          act(btn, async () => {
            await api(`/projects/${pid}/runs/${encodeURIComponent(run.id)}/cancel`, { method: 'POST', body: {} });
            toast('已停止该派单'); await refreshPanel();
          });
        }
      }) : null,
      run.href ? h('a', { class: 'link small', href: run.href, text: '打开制作计划' }) : null)));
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
    ? `${onlineList.map(x => x.name).join('、')} 在线`
    : (hostsData.hosts.length ? '宿主当前离线' : '暂无宿主连接');
  const activeItems = [...runs, ...tasks];
  return h('aside', { class: 'agent-panel activity-drawer', id: 'activity-drawer', 'aria-label': '任务与后台动态', 'data-open': String(Boolean(S.drawerOpen)) },
    h('div', { class: 'drawer-head row between' },
      h('b', { text: '任务与后台动态' }),
      h('div', { class: 'row' },
        h('button', {
          type: 'button', class: 'small pin-btn',
          text: S.pinPanel ? '取消固定' : '固定右侧',
          onclick: () => togglePinPanel()
        }),
        h('button', { type: 'button', class: 'small drawer-close', text: '关闭', onclick: () => toggleActivityDrawer(false) }))),
    h('section', { class: 'card stack' },
      h('div', { class: 'row between' },
        h('div', { class: 'row' },
          h('span', { class: 'dot ' + (onlineList.length ? 'ok-dot' : 'muted-dot') }),
          h('span', { class: 'small', text: agentSummary })),
        h('button', { class: 'small primary', text: '交给 Agent', onclick: () => { toggleActivityDrawer(false); askAgent(null, null); } })),
      hosts.length ? h('details', { class: 'small', 'data-keep': 'agent-caps' },
        h('summary', { class: 'muted clickable', text: `查看连接详情（${hosts.length}）` }),
        h('div', { class: 'agent-list' }, hosts)) : h('p', { class: 'muted small', text: '在 Cindy、Codex 或 Claude Code 安装 OpenBacklot 插件。' })),
    h('section', { class: 'card stack' }, h('h2', { text: `进行中的任务${activeItems.length ? `（${activeItems.length}）` : ''}` }),
      h('div', { class: 'task-list' }, activeItems.length ? activeItems : h('p', { class: 'muted small', text: '没有进行中的任务。' }))),
    mediaActivity());
}

function mediaActivity() {
  if (!S.media || route().tab !== 'board') return null;
  const items = S.media.shots.flatMap(s => Object.entries(s.uses).filter(([, u]) => u.waiting && u.waiting.reason !== 'waiting_config').map(([use, u]) =>
    h('div', { class: 'task-item' }, h('div', { class: 'row between' }, h('b', { text: `第 ${s.seq} 镜 · ${USE_LABEL[use]}` }),
      h('span', { class: 'badge ' + (WAIT_TONE[u.waiting.reason] ?? ''), text: { provider_unknown: '待核对', stale_reserved: '预留超时', in_progress: '生成中', waiting_author: '待你审核', waiting_grant: '待追加' }[u.waiting.reason] ?? u.waiting.reason })),
      h('div', { class: 'why ' + u.waiting.reason, text: u.waiting.message + (u.waiting.nextStep ? '。' + u.waiting.nextStep : '') }),
      h('button', { class: 'link small', text: '打开素材', onclick: () => shotPanel(S.media.episode, s.id, s.seq, { use }) }))));
  const config = Object.entries(S.media.routes).filter(([, r]) => !r.ok).map(([cap, r]) =>
    h('div', { class: 'why waiting_config small', text: `${{ image: '出图', video: '出片', voice: '配音' }[cap]}：${r.reason}` }));
  return h('section', { class: 'card stack' }, h('h2', { text: '素材生成' }),
    items.length ? items : h('p', { class: 'muted small', text: '这一集没有生成中或待审的素材。' }), config);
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
let homeLayout = preferences.getItem('openbacklot.homeLayout') === 'list' ? 'list' : 'grid';
let homeFilter = '';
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
    h('input', { name: 'path', 'aria-label': '默认作品目录', value: ws.isDefault ? '' : ws.projectsRoot, placeholder: ws.projectsRoot }),
    h('button', { text: '保存' }),
    ws.isDefault ? null : h('button', { type: 'button', class: 'link small', text: '恢复默认', onclick: e => act(e.target, async () => { await api('/workspace', { method: 'POST', body: { path: null } }); render(); }) }));
  rootForm.addEventListener('submit', e => { e.preventDefault(); act(e.submitter, async () => {
    await api('/workspace', { method: 'POST', body: { path: rootForm.elements.path.value.trim() || null } }); render();
  }); });
  const rootCard = h('details', { class: 'workspace-folder', 'data-keep': 'workspace-root' },
    h('summary', {}, icon('folder'), '默认作品目录', h('span', { title: ws.projectsRoot, text: ws.projectsRoot }), icon('chevron')),
    h('div', { class: 'stack' },
      h('p', { class: 'muted small', text: '未指定文件夹时，新作品将保存在这里的同名文件夹中。请选用 OpenBacklot 程序目录以外的位置。' }),
      rootForm));
  const posterTone = seed => {
    let hash = 0;
    for (const ch of String(seed || '')) hash = ((hash << 5) - hash + ch.charCodeAt(0)) | 0;
    return `tone-${Math.abs(hash) % 6}`;
  };
  const planBadgeOf = p => {
    if (!p.available) return { text: '目录离线', cls: '' };
    const st = p.activePlan?.state;
    if (st === 'running') return { text: '拍摄中', cls: 'is-running' };
    if (st === 'paused') return { text: '已暂停', cls: 'is-paused' };
    if (st === 'completed') return { text: '已完成', cls: 'is-running' };
    return { text: '筹备中', cls: '' };
  };
  const list = h('div', { class: 'project-grid', 'data-layout': homeLayout }, data.map(p => {
    const badge = p.mode==='edit'?{cls:'ok',text:'纯剪辑'}:planBadgeOf(p);
    const last = p.lastActiveAt || p.opened;
    const time = last ? new Date(last).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    const board = p.mode==='edit' ? '#/p/'+p.projectId+'/edit' : `#/p/${p.projectId}/board/1`;
    const plan = `#/p/${p.projectId}/plan`;
    const more = moreMenu([
      h('div', { class: 'project-location small muted' }, h('b', { text: p.title }), h('div', { text: p.path })),
      p.available && p.mode!=='edit' ? h('button', { text: '设为样板', onclick: () => saveTemplateDialog(p) }) : null,
      p.available ? h('button', { text: '迁移位置', onclick: () => moveDialog(p) }) : null,
      h('button', { class: 'danger', text: p.available ? '删除作品' : '从列表移除', onclick: () => deleteDialog(p) })
    ], '作品操作');
    const status = p.available ? (p.checkpointSummary || p.activePlan?.title) : '找不到原文件夹 · ' + p.path;
    return h('article', { class: 'project-card' },
      h(p.available ? 'a' : 'div', { class: 'project-main', href: p.available ? board : null, title: p.title },
        h('span', { class: 'project-cover ' + posterTone(p.title || p.projectId), 'aria-hidden': 'true', text: Array.from(p.title || '?')[0] }),
        h('div', { class: 'project-info' },
          h('h3', { class: 'project-card-title', text: p.title }),
          h('div', { class: 'project-meta' },
            h('span', { class: 'project-state ' + badge.cls }, h('i', { class: 'dot' }), badge.text),
            time ? h('time', { title: when(last), text: time }) : null))),
      more,
      status ? h('div', { class: 'project-card-status', title: status, text: status }) : null,
      h('div', { class: 'project-card-foot' }, p.available && p.mode==='edit' ? h('a',{href:board},icon('final'),'继续剪辑') : p.available ? [
        h('a', { href: board }, icon('board'), '进入分镜'),
        h('a', { href: plan }, icon('production'), '制片进度')
      ] : h('button', { class: 'link', onclick: () => openProjectDialog() }, icon('folder'), '重新打开作品')));
  }));
  const noMatch = h('div', { class: 'empty no-match', hidden: true }, '没有匹配的作品',
    h('button', { class: 'link', text: '清除筛选', onclick: () => { search.value = ''; filterProjects(); search.focus(); } }));
  const count = h('span', { class: 'home-count', 'aria-live': 'polite' });
  const search = h('input', { type: 'search', 'aria-label': '筛选作品', placeholder: '筛选作品', value: homeFilter });
  function filterProjects() {
    homeFilter = search.value;
    const query = homeFilter.trim().toLocaleLowerCase();
    let matched = 0;
    data.forEach((p, index) => {
      const show = !query || p.title.toLocaleLowerCase().includes(query);
      list.children[index].hidden = !show;
      if (show) matched++;
    });
    count.textContent = query ? `${matched} / ${data.length}` : String(data.length);
    noMatch.hidden = matched > 0 || !data.length;
    list.hidden = !matched;
  }
  search.addEventListener('input', filterProjects);
  filterProjects();
  const viewSwitch = h('div', { class: 'view-seg home-layout', role: 'group', 'aria-label': '作品布局' },
    [['grid', '卡片视图'], ['list', '列表视图']].map(([value, label]) =>
      h('button', { type: 'button', 'aria-label': label, title: label, 'aria-pressed': String(value === homeLayout),
        onclick: e => {
          homeLayout = value;
          preferences.setItem('openbacklot.homeLayout', value);
          list.dataset.layout = value;
          for (const btn of viewSwitch.children) btn.setAttribute('aria-pressed', String(btn === e.currentTarget));
        }
      }, icon(value))));
  const projectsSection = h('section', { class: 'home-section' },
    h('div', { class: 'home-section-head' },
      h('h2', {}, '最近作品', count),
      data.length ? h('div', { class: 'home-tools' }, h('label', { class: 'project-search' }, icon('search'), search), viewSwitch) : null),
    data.length ? [list, noMatch] : h('div', { class: 'empty project-empty' },
      brandIcon(), h('b', { text: '第一部作品会出现在这里' }),
      h('p', { text: '写下一句灵感，或从下方样板开始改编。' })));
  const pending = tasks.length ? h('div', { class: 'studio-list' }, tasks.map(t => h('a', { class: 'studio-row', href: `#/p/${t.projectId}/plan` },
    h('span', { class: 'studio-meta' }, h('b', { text: `${t.projectTitle} · ${KIND[t.kind]?.label ?? t.kind}${t.episode ? ' · 第 ' + t.episode + ' 集' : ''}` }),
      h('small', { text: t.waiting?.message ?? '' })),
    h('span', { class: 'badge ' + (TASK[t.status]?.[1] ?? ''), text: TASK[t.status]?.[0] ?? t.status }))))
    : null;
  const saveTemplateDialog = async p => {
    const form = await formDialog(`把《${p.title}》存为样板剧`, [
      { name: 'templateId', label: '样板标识（留空自动生成；填 last-tram 可覆盖展示《末班车》完整样板）', value: p.title === '末班车' ? 'last-tram' : '', placeholder: '例如 last-tram 或留空' },
      { name: 'title', label: '样板展示标题', value: p.title, required: true },
      { name: 'genre', label: '题材标签', value: '短剧样板' },
      { name: 'logline', label: '一句话梗概（留空沿用大纲梗概）' }
    ], '打包存为样板');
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
      toast(`已将《${form.title.trim()}》存为完整素材样板`);
      render(r);
    } catch (error) { showError(error); }
  };
  const previewTemplate = t => {
    const typeName = { character: '角色', scene: '场景', prop: '道具', style: '画风' };
    const assetsWithAny = t.preview.assets ?? [];
    const delivery = t.preview.delivery;
    const dlg = h('dialog', { class: 'wide' },
      h('div', { class: 'stack' },
        h('div', { class: 'row between' },
          h('div', {}, h('small', { class: 'muted', text: `${t.genre} · ${t.durationText}` }), h('h2', { text: `样板《${t.title}》` })),
          h('div', { class: 'row' },
            h('button', { class: 'small primary', text: '一键 Remix', onclick: () => { dlg.close(); remixTemplate(t); } }),
            h('button', { class: 'small', text: '关闭', onclick: () => dlg.close() }))),
        h('p', { text: t.logline }),
        h('div', { class: 'row filter-bar' },
          t.hasMedia ? h('span', { class: 'badge ok', text: `含完整素材与成片（${t.mediaCount} 个文件）` }) : null,
          t.tags.map(tag => h('span', { class: 'badge', text: tag }))),
        delivery?.videoUrl ? h('section', { class: 'card flat stack' },
          h('b', { class: 'small', text: `成片预览（${delivery.mode === 'final' ? '成片' : '预演剪辑'}）` }),
          h('div', { class: 'tmpl-delivery' },
            h('video', { controls: true, preload: 'metadata', src: delivery.videoUrl }),
            h('div', { class: 'stack' },
              h('p', { class: 'small muted', text: '可直接播放样板成片；一键 Remix 选「完整克隆含素材与成片」后，新作品将自带这版成片、全部设定图与分镜视频。' }),
              delivery.srtText ? h('details', {},
                h('summary', { class: 'clickable small', text: '查看随片字幕（SRT）' }),
                h('pre', { class: 'reading-script', text: delivery.srtText })) : null))) : null,
        assetsWithAny.length ? h('section', { class: 'card flat stack' },
          h('b', { class: 'small', text: `设定与素材画廊（${t.preview.assetCount} 项）` }),
          h('div', { class: 'tmpl-asset-grid' }, assetsWithAny.map(a => h('div', { class: 'tmpl-asset-card' },
            h('div', { class: 'row between' },
              h('b', { class: 'small', text: a.name }),
              h('span', { class: 'badge', text: typeName[a.type] ?? a.type })),
            (a.portraitUrl || a.sheetUrl) ? h('div', { class: 'tmpl-asset-media' },
              a.portraitUrl ? h('img', { src: a.portraitUrl, alt: `${a.name}定妆照`, loading: 'lazy' }) : null,
              a.sheetUrl ? h('img', { src: a.sheetUrl, alt: `${a.name}设定图`, loading: 'lazy' }) : null) : null,
            a.voiceUrl ? h('audio', { class: 'tmpl-audio', controls: true, preload: 'metadata', src: a.voiceUrl }) : null,
            a.description ? h('p', { class: 'small muted', text: a.description }) : null)))) : null,
        h('section', { class: 'card flat stack' },
          h('b', { class: 'small', text: `第 1 集分镜与镜头素材（${t.preview.shotCount} 镜）` }),
          h('div', { class: 'tmpl-shot-list' }, t.preview.shots.map(s => {
            const hasShotMedia = Boolean(s.videoUrl || s.firstFrameUrl || s.voiceUrl);
            return h('div', { class: 'tmpl-shot-card' },
              h('div', { class: 'stack' },
                h('b', { class: 'small', text: `第 ${s.seq} 镜 · ${s.duration}s · ${s.framing}/${s.camera}` }),
                (s.scene || s.characters?.length) ? h('small', { class: 'muted', text: [s.scene, s.characters?.join(' / ')].filter(Boolean).join(' · ') }) : null,
                h('p', { class: 'small', text: s.action }),
                s.line ? h('p', { class: 'small', text: `${s.speaker ? s.speaker + '：' : ''}「${s.line}」` }) : null,
                s.image_prompt ? h('details', {},
                  h('summary', { class: 'clickable small muted', text: '画面提示词' }),
                  h('p', { class: 'small muted', text: s.image_prompt })) : null),
              hasShotMedia ? h('div', { class: 'tmpl-shot-media' },
                s.videoUrl ? h('video', { controls: true, preload: 'metadata', src: s.videoUrl }) : null,
                s.firstFrameUrl ? h('img', { src: s.firstFrameUrl, alt: `第 ${s.seq} 镜首帧`, loading: 'lazy' }) : null,
                s.voiceUrl ? h('audio', { class: 'tmpl-audio', controls: true, preload: 'metadata', src: s.voiceUrl }) : null) : h('span', { class: 'small muted', text: '（本镜仅含分镜文案，无媒体文件）' }));
          }))),
        h('details', { class: 'card flat' },
          h('summary', { class: 'clickable small', text: '展开第 1 集原稿全文' }),
          h('pre', { class: 'reading-script', text: t.preview.script }))));
    dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  };
  const remixTemplate = async t => {
    const modeOptions = t.hasMedia
      ? [
        ['full_media', '完整克隆含素材与成片（保留剧本、分镜、设定图、配音、镜头视频与成片）'],
        ['full', '仅克隆剧本与分镜文本（不复制媒体文件，适合换角/重新生成）'],
        ['style_only', '仅套用画风与节奏偏好（留空剧本，自己从头写故事）']
      ]
      : [
        ['full', '完整克隆（保留剧本、角色与分镜，直接可改可拍）'],
        ['style_only', '仅套用画风与节奏偏好（留空剧本，自己从头写故事）']
      ];
    const form = await formDialog(`基于《${t.title}》一键 Remix`, [
      { name: 'title', label: '新作品名称', value: `${t.title}·二创`, required: true },
      { name: 'path', label: '作品文件夹（可空，默认建在 ' + ws.projectsRoot + ' 下）', placeholder: '留空自动在默认作品目录创建' },
      { name: 'mode', label: '克隆方式', type: 'select', options: modeOptions }
    ], '创建并进入作品');
    if (!form) return;
    try {
      const res = await api('/projects/remix', {
        method: 'POST',
        body: { templateId: t.id, title: form.title.trim(), ...(form.path.trim() && { path: form.path.trim() }), mode: form.mode }
      });
      toast(`已克隆样板《${t.title}》${res.mediaCount ? `（含 ${res.mediaCount} 个素材文件）` : ''}`);
      go(`#/p/${res.projectId}/${res.mode === 'style_only' ? 'kickoff' : 'plan'}`);
    } catch (error) { showError(error); }
  };
  const removeCustomTemplate = async t => {
    if (!await confirmDialog('删除自定义样板', `确认删除本地样板《${t.title}》及其保存的样板媒体缓存？原作品文件夹不会受影响。`, '删除样板', { danger: true })) return;
    try {
      await api(`/templates/${encodeURIComponent(t.id)}/delete`, { method: 'POST', body: {} });
      toast(`已删除自定义样板《${t.title}》`);
      render(r);
    } catch (error) { showError(error); }
  };
  const templatesSection = tmpls.templates?.length ? h('section', { class: 'home-section' },
    h('div', { class: 'home-section-head' }, h('h2', { text: '短剧样板' })),
    h('div', { class: 'template-grid' }, tmpls.templates.map(t => {
      const cover = ['last-tram', 'next-door'].includes(t.id) && !t.custom ? t.id : 'custom';
      const preview = () => previewTemplate(t);
      return h('article', { class: 'template-card' },
        h('button', { class: 'template-art ' + cover, 'aria-label': '预览' + t.title, onclick: preview },
          cover === 'custom' ? brandIcon() : null),
        h('div', { class: 'template-info' },
          h('h3', { text: t.title }),
          h('p', { class: 'template-meta', text: [t.genre, t.durationText, t.hasMedia ? `${t.mediaCount} 个素材` : ''].filter(Boolean).join(' · ') }),
          h('p', { class: 'template-logline', text: t.logline, title: t.logline }),
          h('div', { class: 'row template-actions' },
            h('button', { class: 'small', text: '预览', title: t.hasMedia ? '预览成片与素材' : '预览剧本与分镜', onclick: preview }),
            h('button', { class: 'small remix', text: '一键 Remix', onclick: () => remixTemplate(t) }),
            t.custom ? h('button', { class: 'small danger', text: '删除样板', onclick: () => removeCustomTemplate(t) }) : null)));
    }))) : null;
  const openProjectDialog = async () => {
    const form = await formDialog('打开已有项目', [
      { name: 'path', label: '作品文件夹路径（含 openbacklot.json）', required: true, placeholder: pathJoin(ws.projectsRoot, '破狼') }
    ], '打开');
    if (!form?.path?.trim()) return;
    try {
      const p = await api('/projects/open', { method: 'POST', body: { path: form.path.trim() } });
      go(`#/p/${p.projectId}/plan`);
    } catch (error) { showError(error); }
  };
  const createEditDialog=async()=>{
    const form=await formDialog('新建纯剪辑项目',[{name:'title',label:'项目名称',placeholder:'例如 旅行短片'}],'开始剪辑');
    if(!form)return;
    if(!form.title?.trim())return toast('请输入项目名称');
    try {
      const p=await api('/projects/create',{method:'POST',body:{mode:'edit',title:form.title.trim()}});
      go('#/p/'+p.projectId+'/edit');
    } catch(e){showError(e)}
  };
  const createImportDialog = async () => {
    const form = await formDialog('新建作品并导入原稿', [
      { name: 'title', label: '作品名（不填文件夹时必填，也用作文件夹名）', placeholder: '例如：末班车' },
      { name: 'path', label: '作品文件夹（可留空，默认建在 ' + ws.projectsRoot + ' 下）', placeholder: '留空使用默认目录' },
      { name: 'file', label: '原稿文件（txt / md / fountain，可先不选）', type: 'file', accept: '.txt,.md,.fountain,text/plain,text/markdown' }
    ], '新建并进入开局引导');
    if (!form) return;
    try {
      const body = {};
      if (form.path?.trim()) body.path = form.path.trim();
      if (form.title?.trim()) body.title = form.title.trim();
      if (!body.path && !body.title) throw new Error('请填写作品名，或指定作品文件夹');
      const p = await api('/projects/create', { method: 'POST', body });
      if (form.file) await api(`/projects/${p.projectId}/originals`, { method: 'POST', body: { name: form.file.name, base64: await fileBase64(form.file) } });
      go(`#/p/${p.projectId}/kickoff`);
    } catch (error) { showError(error); }
  };
  const quickBar = h('form', { class: 'home-quickbar' },
    icon('spark'),
    h('input', { name: 'prompt', required: true, 'aria-label': '短剧灵感', autocomplete: 'off', placeholder: '写下你的故事灵感…' }),
    h('button', { type: 'submit', class: 'primary', text: '创建作品' }));
  quickBar.addEventListener('submit', e => { e.preventDefault(); act(e.submitter, async () => {
    const prompt = quickBar.elements.prompt.value.trim();
    if (!prompt) throw new Error('请输入一句话创意');
    const p = await api('/projects/quick-create', { method: 'POST', body: { prompt } });
    toast(`已极速创建《${p.title}》`);
    go(`#/p/${p.projectId}/plan`);
  }); });
  const heroCard = h('section', { class: 'home-hero-card' },
    h('h1', { text: '今天想拍什么？' }),
    quickBar,
    h('div', { class: 'home-quick-actions' },
      h('button',{type:'button',onclick:createEditDialog},icon('final'),'新建纯剪辑项目'),
      h('button', { type: 'button', onclick: createImportDialog }, icon('upload'), '导入剧本'),
      h('button', { type: 'button', onclick: openProjectDialog }, icon('folder'), '打开本地作品')));
  frame(r, [['作品']], h('div', { class: 'home' },
    heroCard,
    pending ? h('details', { class: 'home-pending', 'data-keep': 'pending-tasks', open: tasks.length <= 2 },
      h('summary', {}, icon('production'), '在途与待处理', h('span', { class: 'home-count', text: String(tasks.length) }), icon('chevron')), pending) : null,
    projectsSection, templatesSection, rootCard));
}

// Keep drafts, the open menu and keyboard focus in place during background updates.
function homeInteracting() {
  const form = $('.root-form');
  const path = form?.elements.path;
  return Boolean($('.home-quickbar input')?.value || (path && path.value !== path.defaultValue) ||
    $('.ws-shell[data-mobile-open="true"], dialog[open], .ui-menu[open]') ||
    document.activeElement?.closest('.ws-shell'));
}

// ── 内容编辑、写作说明与页面视图 ─────────────────────────────────────────
const contentUrl = (kind, episode) => `/projects/${S.project.projectId}/content/${kind}${episode ? '?episode=' + episode : ''}`;
const OWN_DIRECT = new Set(['outline', 'episode']);

async function saveOwn(kind, episode, body) {
  try {
    const res = await api(contentUrl(kind, episode), { method: 'POST', body });
    toast(res.autoApproved ? '已保存并生效' : '已保存为候选');
    const why = (res.warnings ?? []).find(w => /未能直接生效/.test(w.message));
    if (why) showError(new Error(why.message));
    return true;
  } catch (error) { showError(error); return false; }
}

async function editContent(kind, episode, content, { label } = {}) {
  const base = content.accepted;
  const candidates = (content.revisions ?? []).filter(r => r.state === 'candidate');
  const startFrom = base?.id ?? null;
  const options = [[base?.id ?? '', base ? `已采纳版 ${short(base.id)}` : '空白']].concat(candidates.map(c => [c.id, `候选 ${short(c.id)}（${SOURCE(c.source)}）`]));
  const startRev = async id => id ? api(`/projects/${S.project.projectId}/revisions/${id}`) : null;
  const first = await startRev(startFrom);
  const isText = kind === 'episode';
  const form = await formDialog(`编辑${label ?? KIND[kind].label}${episode ? ' · 第 ' + episode + ' 集' : ''}`, [
    { name: 'base', label: '基于', type: 'select', options, value: startFrom ?? '' },
    { name: 'body', label: isText ? '剧本全文（逐字保存）' : '内容（JSON，结构见“写作说明”）', type: 'textarea', code: !isText, value: first ? asText(first) : (isText ? '' : '{}'), required: true },
    { type: 'static', text: OWN_DIRECT.has(kind) ? '你自己写的内容保存后直接生效，不需要再审核。若“基于”选的不是你开始编辑时的版本，内容不会自动合并。'
      : '保存后成为一份新的候选，需要在下方版本列表中采纳才生效。若“基于”选的不是你开始编辑时的版本，内容不会自动合并。' }
  ], OWN_DIRECT.has(kind) ? '保存并生效' : '保存为候选');
  if (!form) return false;
  const body = { expectedBase: form.base || null, operationId: opId() };
  if (isText) body.text = form.body;
  else { try { body.value = JSON.parse(form.body); } catch { showError(new Error('内容不是有效的 JSON')); return false; } }
  return saveOwn(kind, episode, body);
}

async function uploadContent(kind, episode, content) {
  const isText = kind === 'episode';
  const form = await formDialog(`上传${KIND[kind].label}${episode ? ' · 第 ' + episode + ' 集' : ''}`, [
    { name: 'file', label: isText ? '剧本文件（txt / md，逐字保存）' : '大纲文件（JSON，结构见“写作说明”）', type: 'file', accept: isText ? '.txt,.md,.fountain,text/plain,text/markdown' : '.json,application/json', required: true },
    { type: 'static', text: '你自己上传的内容直接生效，替换当前已采纳的版本（旧版本保留在版本列表里）。' }
  ], '上传并生效');
  if (!form?.file) return false;
  const raw = await form.file.text();
  const body = { expectedBase: content.accepted?.id ?? null, operationId: opId() };
  if (isText) body.text = raw;
  else { try { body.value = JSON.parse(raw); } catch { showError(new Error('文件不是有效的 JSON')); return false; } }
  return saveOwn(kind, episode, body);
}

async function guideDialog(kind) {
  const g = await api('/writing-guide/' + kind + '?projectId=' + encodeURIComponent(S.project.projectId));
  const dialog = h('dialog', {}, h('div', { class: 'stack' }, h('h2', { text: `写作说明 · ${g.title ?? KIND[kind]?.label}` }),
    g.preferences?.length ? h('section', {}, h('h3', { text: '本环节创作偏好' }),
      g.preferences.map(p => h('p', { text: [scopeLabel[p.scope], p.rule, p.condition].filter(Boolean).join(' · ') }))) : null,
    h('pre', { class: 'reading-script small', text: g.instructions ?? '' }),
    h('details', {}, h('summary', { text: '输出结构' }), h('pre', { class: 'diff', text: JSON.stringify(g.outputSchema ?? {}, null, 2) })),
    h('details', {}, h('summary', { text: '示例' }), h('pre', { class: 'diff', text: JSON.stringify(g.example ?? {}, null, 2) })),
    h('div', { class: 'dialog-actions' }, h('button', { text: '关闭', onclick: () => dialog.close() }))));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog); dialog.showModal();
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
      h('span', { text: `版本与候选（${content.revisions?.length ?? 0}）` }),
      h('span', { class: 'small muted', text: candidates.length ? `${candidates.length} 个待审核` : '查看历史版本与差异对照' })),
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
  const boardActions = kind === 'storyboard' ? [
    h('button', { type: 'button', class: 'small', title: '用定妆和分镜卡配合本机配音预看节奏', text: '🎞 0 费用动态故事板', onclick: e => runAnimaticPreview(episode ?? 1, e.currentTarget) }),
    h('button', { type: 'button', class: 'small', text: '批量传镜素材', onclick: uploadBatch })
  ] : [];
  const headBar = h('header', { class: 'page-heading content-heading' + (kind === 'storyboard' ? ' storyboard-heading' : '') },
    h('div', { class: 'page-head-title' },
      h('h1', {}, title, stateLabel ? h('span', { class: 'badge ' + stateTone, text: stateLabel }) : null),
      episodes ?? null),
    h('div', { class: 'toolbar' },
      boardActions.length && hasShots ? h('div', { class: 'toolbar-group' }, boardActions) : null,
      kind === 'assets' ? h('button', { type: 'button', text: '批量配图/音频', onclick: uploadBatch }) : null,
      h('button', { class: 'primary', text: acc ? '请 Agent 修改' : '请 Agent 写', onclick: () => askAgent(kind, episode) }),
      moreMenu([
        ...(!hasShots ? boardActions : []),
        h('button', { text: '手动编辑 JSON/全文', onclick: edit }),
        OWN_DIRECT.has(kind) ? h('button', { text: '上传本地文件', onclick: async () => { if (await uploadContent(kind, episode, content)) reload(); } }) : null,
        shownAssets && acc ? exportLink('zip', '导出设定与已采纳素材（ZIP）') : null,
        shownAssets ? exportLink('json', acc ? '导出设定文字（JSON）' : '导出候选设定文字（JSON）') : null,
        h('button', { text: '写作说明', onclick: () => guideDialog(kind) }),
      ], '更多操作')));
  const hasBody = Boolean(acc || (latestRev && renderAccepted));
  const detailView = hasBody && ((kind === 'storyboard' && S.boardDetailSeq != null) || (kind === 'assets' && S.assetDetailName != null));
  const kindLabel = KIND[kind].label;
  const renderedBody = acc ? renderAccepted(acc, content, originalsData) : (latestRev && renderAccepted
    ? h('div', { class: 'stack' },
      h('div', { class: 'row between' },
        h('span', { class: 'badge warn', text: `待审核候选预览 · ${short(latestRev.id)}` }),
        h('span', { class: 'small muted', text: '当前展示最新待审候选，点上方「采纳最新版」后即正式生效' })),
      renderAccepted(latestRev, content, originalsData))
    : content.revisions?.length
      ? h('div', { class: 'empty', text: '还没有采纳的版本，可在下方查看候选与改动。' })
      : h('div', { class: 'empty content-empty' },
        icon(KIND[kind].icon),
        h('h2', { text: `还没有${kindLabel}` }),
        h('p', { text: '可以请 Agent 起草，也可以自己编写。' }),
        h('button', { text: '手动编写', onclick: edit })));
  if (detailView) {
    return h('div', { class: 'stack' }, pendingBanner, renderedBody);
  }
  return h('div', { class: 'stack' },
    headBar,
    pendingBanner,
    kind === 'storyboard' ? checksBar(acc ? content.checks : latestRev?.checks, boardCheckActions(episode, (acc ?? latestRev)?.id)) : checksBar(content.checks, {
      onFixAgent: errors => askAgent(kind, episode, {
        instructions: `请修复${KIND[kind]?.label ?? kind}${episode ? `第 ${episode} 集` : ''}的检查错误：\n` + errors.map(x => `- ${x.where ? `[${x.where}] ` : ''}${x.message}`).join('\n')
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
      (v.logline || v.premise) ? h('section', { class: 'card flat stack' }, h('h3', { text: '故事梗概' }), v.logline ? h('p', { text: v.logline }) : null, v.premise ? h('p', { class: 'small muted', text: v.premise }) : null) : null,
      (v.opening || v.hook) ? h('section', { class: 'card flat stack' }, h('h3', { text: '开场钩子' }), h('p', { class: 'small', text: textOf(v.opening ?? v.hook) })) : null,
      (v.selling_points || v.highlights) ? h('section', { class: 'card flat stack' }, h('h3', { text: '核心看点' }), h('p', { class: 'small', text: textOf(v.selling_points ?? v.highlights) })) : null) : null,
    v.characters?.length ? h('section', { class: 'card flat stack' },
      h('h3', { text: `主要人物（${v.characters.length}）` }),
      h('div', { class: 'row filter-bar' }, v.characters.map(c => h('span', {
        class: 'badge',
        title: typeof c === 'object' ? (c.description ?? '') : '',
        text: typeof c === 'string' ? c : `${c.name ?? ''}${c.role ? ' · ' + c.role : ''}${c.description ? '：' + String(c.description).slice(0, 26) : ''}`
      })))) : null,
    eps.length ? h('div', { class: 'outline-ep-grid' }, eps.map((e, i) => h('article', { class: 'outline-ep-card' },
      h('b', { text: `第 ${e.no ?? e.episode ?? i + 1} 集 ${e.title ?? ''}` }),
      e.summary ? h('p', { class: 'small', text: e.summary }) : null,
      e.cliffhanger ? h('p', { class: 'small muted', text: '落点：' + e.cliffhanger }) : null))) : null);
}

const TYPE = { character: '角色', scene: '场景', prop: '道具', style: '风格', location: '场景' };
const ASSET_FIELDS = [['appearance', '外貌'], ['costume', '锁定词'], ['personality', '性格'], ['voice', '音色'], ['catchphrase', '口头禅']];
function assetThumb(media, name, onOpen = assetPanel) {
  const entry = media.assets.find(x => x.name === name);
  const u = entry?.uses?.portrait;
  const shown = u ? acceptedOf(u) ?? latestOf(u) : null;
  const pending = Object.values(entry?.uses ?? {}).reduce((n, x) => n + pendingCandidates(x).length, 0);
  const thumb = h('button', { class: 'asset-thumb media-open', title: '定妆照、多视图与声音样本', onclick: () => onOpen(name) },
    shown ? mediaElement(shown, { controls: false }) : h('span', { class: 'shot-empty' }, h('b', { text: '定妆照' }), h('span', { text: '点击导入或生成' })),
    pending ? h('span', { class: 'media-count', text: `${pending} 待审` }) : null);
  const sheet = entry?.uses?.sheet;
  const voice = entry?.uses?.voice_sample;
  if (!sheet && !voice) return thumb;
  const sheetBtn = sheet ? (() => {
    const acc = acceptedOf(sheet);
    const [text, tone] = !u?.accepted ? ['多视图 · 先采纳定妆照', '']
      : pendingCandidates(sheet).length ? ['多视图 · 待审', 'warn']
      : acc ? (acc.current === false ? ['多视图 · 基于旧定妆照', 'warn'] : ['多视图 · 已采纳', 'ok'])
      : ['多视图 · 未生成', ''];
    return h('button', { class: 'small asset-sheet ' + tone, text, title: '正面、侧面、背面全身，以已采纳的定妆照为准', onclick: () => onOpen(name, { use: 'sheet' }) });
  })() : null;
  const voiceBtn = voice ? (() => {
    const acc = acceptedOf(voice);
    const [text, tone] = pendingCandidates(voice).length ? ['声音样本 · 待审', 'warn']
      : acc ? ['声音样本 · 已采纳', 'ok']
      : ['声音样本 · 未上传', ''];
    return h('button', { class: 'small asset-sheet ' + tone, text, title: '角色配音音色参考样本', onclick: () => onOpen(name, { use: 'voice_sample' }) });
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
  if (!rawList.length) return h('div', { class: 'empty', text: '设定库为空。' });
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
    const portraitUse = entry?.uses?.portrait;
    const portraitMedia = portraitUse ? acceptedOf(portraitUse) ?? latestOf(portraitUse) : null;
    const voiceMedia = entry?.uses?.voice_sample ? acceptedOf(entry.uses.voice_sample) ?? latestOf(entry.uses.voice_sample) : null;

    let bodyContent;
    if (detailMode === 'media') {
      const host = h('section', { class: 'card mp-embedded-host' }, h('div', { class: 'muted small', text: '正在加载形象与声音工作区…' }));
      assetPanel(a.name, { use: S.assetDetailMediaUse, container: host, hideHeader: true }).catch(err => {
        host.replaceChildren(h('div', { class: 'empty', text: err?.message ?? '素材加载失败' }));
      });
      bodyContent = host;
    } else {
      let mainCard;
      if (S.assetEditing && editable) {
        const editKeys = [...ASSET_FIELDS, ['description', '描述']];
        const inputs = {};
        const form = h('form', { class: 'card detail-form-card' },
          h('div', { class: 'row between' },
            h('b', { text: `编辑设定：${a.name}` }),
            h('button', { type: 'button', class: 'small', text: '取消编辑', onclick: () => { S.assetEditing = false; render({ quiet: true }); } })),
          editKeys.map(([k, label]) => {
            const inp = h('textarea', { rows: 3, value: typeof a[k] === 'string' ? a[k] : '' });
            inputs[k] = inp;
            return h('label', { class: 'field' }, h('span', { text: label }), inp);
          }),
          h('div', { class: 'detail-form-actions' },
            h('span', { class: 'muted small', text: '保存后将提交为新候选版本' }),
            h('button', { class: 'primary', text: '保存为候选' })));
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
            h('b', { text: '设定文案与制作参数' }),
            editable ? h('button', { type: 'button', class: 'small', text: '编辑文字', onclick: () => { S.assetEditing = true; render({ quiet: true }); } }) : null),
          ...assetBody(a));
      }

      const refPane = h('aside', { class: 'detail-ref-pane' },
        h('div', { class: 'row between' },
          h('b', { text: a.type === 'style' ? '画风参考说明' : '形象、多视图与声音参考' }),
          thumb ? h('button', { type: 'button', class: 'small primary', text: '打开形象/语音工作区', onclick: () => openAssetDetail(a.name, { mode: 'media' }) }) : null),
        portraitMedia ? h('div', { class: 'detail-media-preview' }, mediaElement(portraitMedia, { controls: true })) : null,
        thumb ? thumb : h('p', { class: 'muted small', text: a.type === 'style' ? '全局风格条目无需单独生图，将作为全剧出图/出片的统一样式约束。' : '当前仅展示设定文字，采纳设定库后可生成或上传定妆照与音色样本。' }),
        voiceMedia ? h('div', { class: 'detail-continuity-box' },
          h('b', { class: 'small', text: '音色样本试听' }),
          mediaElement(voiceMedia, { controls: true })) : null);
      bodyContent = h('div', { class: 'detail-split' }, h('div', { class: 'detail-main-pane' }, mainCard), refPane);
    }

    return h('div', { class: 'detail-page' },
      h('header', { class: 'detail-topbar' },
        h('div', { class: 'detail-topbar-row' },
          h('div', { class: 'detail-title-group' },
            h('button', { type: 'button', class: 'small', text: '← 返回设定库', onclick: closeAssetDetail }),
            h('h2', { text: a.name ?? '（未命名）' }),
            h('span', { class: 'badge', text: TYPE[a.type] ?? a.type ?? '设定' }),
            h('span', { class: 'muted small', text: `${idx + 1} / ${list.length}` })),
          h('div', { class: 'toolbar' },
            canMedia ? h('div', { class: 'detail-mode-tabs', role: 'tablist' },
              h('button', { type: 'button', role: 'tab', 'aria-selected': String(detailMode === 'edit'), text: '设定文案', onclick: () => openAssetDetail(a.name, { mode: 'edit' }) }),
              h('button', { type: 'button', role: 'tab', 'aria-selected': String(detailMode === 'media'), text: '形象与音色', onclick: () => openAssetDetail(a.name, { mode: 'media' }) })) : null,
            prevAsset ? h('button', { type: 'button', class: 'small', text: '‹ 上一项', onclick: () => openAssetDetail(prevAsset) }) : null,
            nextAsset ? h('button', { type: 'button', class: 'small', text: '下一项 ›', onclick: () => openAssetDetail(nextAsset) }) : null,
            h('button', { type: 'button', class: 'small', text: '请 Agent 调整', onclick: () => askAgent('assets', null, { instructions: `请调整设定「${a.name}」：` }) }))),
        list.length > 1 ? h('div', { class: 'detail-seq-strip' }, list.map(x => h('button', {
          type: 'button',
          class: 'seq-pill' + (x.name === a.name ? ' is-active' : ''),
          text: x.name ?? '（未命名）',
          onclick: () => openAssetDetail(x.name)
        }))) : null),
      bodyContent);
  }

  const filterBar = h('div', { class: 'filter-bar' });
  const styleHost = h('div', { class: 'stack' });
  const gallery = h('div', { class: 'asset-gallery' });
  const paintGallery = () => {
    const defs = [['all', `全部 ${rawList.length}`], ...Object.entries(counts).map(([k, n]) => [k, `${TYPE[k] ?? k} ${n}`])];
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
          h('span', { class: 'badge info', text: TYPE[a.type] ?? '风格' }),
          h('b', { text: a.name ?? '整体画风' })),
        h('small', { text: a.description || a.appearance || '点击查看与编辑全局视觉风格定调' })),
      h('span', { class: 'small muted', text: '查看风格 →' }))));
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
            : h('div', { class: 'asset-tile-empty' }, icon('assets'), h('span', { text: '待补形象' })),
          h('span', { class: 'asset-tile-type', text: TYPE[a.type] ?? a.type ?? '设定' }),
          pending ? h('span', { class: 'media-count', text: `${pending} 待审` }) : null),
        h('div', { class: 'asset-tile-body' },
          h('div', { class: 'asset-tile-meta' },
            h('b', { text: a.name ?? '（未命名）' }),
            summaryText ? h('small', { class: 'muted', text: String(summaryText).slice(0, 44) }) : h('small', { class: 'muted', text: '点击查看设定与形象' })),
          (hasSheet || hasVoice) ? h('div', { class: 'asset-tile-badges' },
            hasSheet ? h('span', { class: 'badge ok', text: '多视图' }) : null,
            hasVoice ? h('span', { class: 'badge ok', text: '音色' }) : null) : null));
    }));
    gallery.hidden = !visualItems.length;
  };
  paintGallery();
  return h('div', { class: 'stack' }, filterBar, styleHost, gallery);
}

function scriptView(rev, _content, originalsData) {
  const originals = originalsData?.originals ?? [];
  const mainCard = h('article', { class: 'card' }, h('pre', { class: 'reading-script', text: rev.text ?? '' }));
  if (!originals.length) return mainCard;
  let hideRef = preferences.getItem('openbacklot.hideScriptRef') === '1';
  let refIdx = 0;
  const wrap = h('div', { class: 'script-split' + (hideRef ? '' : ' has-ref') });
  const paint = () => {
    wrap.className = 'script-split' + (hideRef ? '' : ' has-ref');
    if (hideRef) {
      wrap.replaceChildren(h('div', { class: 'stack' },
        h('div', { class: 'row between' },
          h('span', { class: 'muted small', text: '原稿对照已收起' }),
          h('button', { type: 'button', class: 'small', text: '展开原文对照', onclick: () => { hideRef = false; preferences.setItem('openbacklot.hideScriptRef', '0'); paint(); } })),
        mainCard));
      return;
    }
    const orig = originals[refIdx] ?? originals[0];
    const picker = originals.length > 1 ? h('select', {
      class: 'small',
      onchange: e => { refIdx = Number(e.target.value); paint(); }
    }, originals.map((o, i) => h('option', { value: String(i), selected: i === refIdx, text: o.name }))) : h('b', { class: 'small', text: `原文对照 · ${orig.name}` });
    const refPane = h('aside', { class: 'script-ref-pane' },
      h('div', { class: 'row between' },
        picker,
        h('button', { type: 'button', class: 'small', text: '收起', onclick: () => { hideRef = true; preferences.setItem('openbacklot.hideScriptRef', '1'); paint(); } })),
      h('pre', { class: 'reading-script small', text: orig.text ?? '（非文本原稿）' }));
    wrap.replaceChildren(mainCard, refPane);
  };
  paint();
  return wrap;
}

const SHOT_INFO = [['script_line', '剧本原句'], ['source', '剧本原句'], ['basis', '剧情依据'], ['light', '主光'], ['camera_motive', '运镜动机'],
  ['emotion', '情绪起落'], ['first_frame_source', '首帧来源'], ['first_frame', '首帧'], ['image_prompt', '首帧提示词'], ['video_prompt', '视频提示词']];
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
  if (!text) return { matches: [], pre: h('div', { class: 'empty', text: '本集暂未保存剧本文稿。' }) };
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
  if (slots.some(([, u]) => u.waiting?.reason === 'in_progress')) return ['生成中', 'info'];
  const wait = slots.map(([, u]) => u.waiting).find(w => w && w.reason !== 'waiting_config');
  const video = acceptedOf(entry.uses?.video);
  const frame = entry.shotOptions?.firstFrame ? acceptedOf(entry.uses?.first_frame) : null;
  const pending = slots.reduce((n, [, u]) => n + pendingCandidates(u).length, 0);
  if (video) return [video.current === false ? '视频旧版' : '视频已采纳', video.current === false ? 'warn' : 'ok'];
  if (pending > 0) return [`待审 ${pending}`, 'warn'];
  if (wait?.reason === 'waiting_portrait') return ['缺定妆照', 'warn'];
  if (frame) return ['首帧已采纳', 'ok'];
  if (slots.some(([, u]) => u.versions?.length > 0)) return ['待采纳', ''];
  return ['待生成', ''];
}

function storyboardView(rev, content, { editable, media, episode = 1 } = {}) {
  const shots = rev.value?.shots ?? [];
  if (!shots.length) return h('div', { class: 'empty', text: '这一版没有镜头。' });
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
  const launchStudio = (shot, seq, initialWorkspace) => async e => act(e.currentTarget, async () => {
    const info = await api(`/projects/${S.project.projectId}/episodes/${episode}/shots/${seq}/stage`);
    openStageEditorDialog({
      projectId: S.project.projectId,
      episode,
      shot: { seq, id: shot.id },
      initialStage: info.stage,
      shotMeta: info.shotMeta,
      voiceCast: info.voiceCast,
      voicePresets: info.voicePresets,
      voiceDirection: info.voiceDirection,
      postLipSync: info.postLipSync,
      autoFoleyCues: info.autoFoleyCues,
      episodeShots: info.episodeShots,
      projectCharacters: info.projectCharacters,
      hasBlender: Boolean(info.hasBlender),
      initialWorkspace,
      api,
      onUpdated: () => render({ quiet: true })
    });
  });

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
        ? h('textarea', { rows: k === 'video_prompt' ? 8 : k === 'image_prompt' ? 4 : 3, value: valStr, readOnly: !editable, placeholder: isPrompt ? '暂未填写提示词' : null })
        : h('input', { type: typeof v === 'number' ? 'number' : 'text', step: typeof v === 'number' ? 'any' : null, value: valStr, readOnly: !editable });
      inputs[k] = { input: inp, orig: v ?? '' };
      if (isPrompt) {
        return h('div', { class: 'field' },
          h('div', { class: 'row between' },
            h('span', { text: fieldLabel(k) }),
            h('button', { type: 'button', class: 'small', text: '复制', onclick: async () => {
              const txt = inp.value.trim();
              if (!txt) return toast('提示词为空');
              if (await copyText(txt)) toast(`已复制${fieldLabel(k)}`);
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
        h('b', { text: '本镜检查' }),
        fixReady ? h('button', {
          type: 'button', class: 'small primary', text: `采纳修复版 ${short(content.latestCandidate.id)}`,
          onclick: e => approveRevision(S.project.projectId, content.latestCandidate.id, content.accepted?.id ?? null, () => render(), e.currentTarget)
        }) : null),
      checksBar(c, boardCheckActions(episode, rev.id, seq))) : null;

    const formCard = h('form', { class: 'detail-form-card' },
      (basicNodes.length || charsText || propsText) ? h('section', { class: 'detail-section-card' },
        h('div', { class: 'detail-section-head' },
          h('b', { text: '机位与节奏' }),
          h('span', { class: 'small muted', text: [charsText ? `出场：${charsText}` : null, propsText ? `道具：${propsText}` : null].filter(Boolean).join(' · ') })),
        basicNodes.length ? h('div', { class: 'detail-meta-grid' }, basicNodes) : null) : null,
      (mainNodes.length || lines.length || batch) ? h('section', { class: 'detail-section-card' },
        h('div', { class: 'detail-section-head' },
          h('b', { text: '画面动作与台词' }),
          lines.length ? h('span', { class: 'badge', text: `${lines.length} 句台词` }) : null),
        mainNodes.length ? h('div', { class: 'stack' }, mainNodes) : null,
        lines.length ? h('div', { class: 'detail-lines-box' },
          h('b', { class: 'small muted', text: '本镜台词' }),
          lines.map(l => h('div', {}, typeof l === 'string' ? l : [h('b', { text: (l.speaker ?? l.character ?? '') + '：' }), l.text ?? l.line ?? '']))) : null,
        batch ? h('div', { class: 'stack' },
          h('b', { class: 'small', text: `连场拆解（共 ${batch.parts.length} 个连续画面）` }),
          h('div', { class: 'shot-batch' },
            batch.parts.map(p => h('div', { class: 'shot-batch-item' },
              h('span', { class: 'shot-batch-tag', text: `画面${p.no}${p.framing ? ` · ${p.framing}` : ''}${p.time ? ` · ${p.time}` : ''}` }),
              h('span', { text: p.text }))),
            (batch.incoming || batch.outgoing) ? h('div', { class: 'shot-batch-handoff small muted' },
              batch.incoming ? h('div', { text: `接入：${batch.incoming}` }) : null,
              batch.outgoing ? h('div', { text: `落幅：${batch.outgoing}` }) : null) : null)) : null) : null,
      promptNodes.length ? h('section', { class: 'detail-section-card detail-prompts-box' },
        h('div', { class: 'detail-section-head' },
          h('b', { text: '生成提示词（首帧 / 视频）' }),
          h('span', { class: 'small muted', text: '支持直接微调或一键复制' })),
        promptNodes) : null,
      extra.length ? h('details', { class: 'versions-drawer' },
        h('summary', {}, h('span', { text: `更多技术字段（${extra.length} 项）` }), h('span', { class: 'small muted', text: '接戏状态 / 光线 / 机位备注' })),
        h('div', { class: 'detail-meta-grid' }, extra)) : null,
      h('div', { class: 'detail-form-actions' },
        editable
          ? [
            h('span', { class: 'muted small', text: '修改后保存将提交为分镜新候选' }),
            h('div', { class: 'row' },
              h('button', { type: 'button', class: 'small', text: '重置改动', onclick: () => { for (const { input, orig } of Object.values(inputs)) input.value = String(orig); } }),
              h('button', { class: 'primary', text: '保存此镜为新候选' }))
          ]
          : h('span', { class: 'muted small', text: '当前展示候选预览，采纳此版本后可在线修改字段' })));

    formCard.addEventListener('submit', e => {
      e.preventDefault();
      if (!editable) return;
      const patch = {};
      for (const [k, { input, orig }] of Object.entries(inputs)) {
        if (input.value !== String(orig)) patch[k] = typeof orig === 'number' ? Number(input.value) : input.value;
      }
      if (!Object.keys(patch).length) return toast('没有改动');
      act(e.submitter, async () => {
        await api(`/projects/${S.project.projectId}/episodes/${episode}/shots/${seq}`, {
          method: 'POST', body: { patch, expectedBase: content.accepted?.id ?? null, operationId: opId() }
        });
        toast('已保存为分镜候选');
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
        h('button', { type: 'button', class: 'small', 'aria-selected': String(refTab === 'media'), text: '预览与衔接', onclick: () => { refTab = 'media'; S.boardDetailRefTab = 'media'; paintRefPane().catch(showError); } }),
        h('button', { type: 'button', class: 'small', 'aria-selected': String(refTab === 'script'), text: '剧本与原稿', onclick: () => { refTab = 'script'; S.boardDetailRefTab = 'script'; paintRefPane().catch(showError); } }));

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
            title: `查看 ${name} 设定详情`,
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
            : h('div', { class: 'empty small', text: entry ? '本镜尚未生成视频或首帧，可点左侧或下方按钮前往生成/上传。' : '采纳分镜后即可生成或上传本镜素材。' }),
          entry ? shotMediaStatus(entry, use => openShotDetail(seq, { mode: 'media', use })) : null,
          h('div', { class: 'row' },
            entry ? h('button', { type: 'button', class: 'small primary', text: '进入素材与审片页', onclick: () => openShotDetail(seq, { mode: 'media' }) }) : null,
            h('button', { type: 'button', class: 'small', text: '3D 走位舞台', onclick: launchStudio(shot, seq, hasVideo ? 'edit' : 'stage') })),
          (prevShotObj || nextShotObj) ? h('div', { class: 'detail-continuity-box' },
            h('b', { text: '前后镜头衔接参考' }),
            prevShotObj ? h('div', {}, h('b', { text: `← 上一镜 #${prevSeq}：` }),
              prevBatch?.outgoing ? `落幅「${prevBatch.outgoing}」 ` : '',
              textOf(prevShotObj.action ?? prevShotObj.description ?? '').slice(0, 90)) : null,
            nextShotObj ? h('div', {}, h('b', { text: `→ 下一镜 #${nextSeq}：` }),
              nextBatch?.incoming ? `接入「${nextBatch.incoming}」 ` : '',
              textOf(nextShotObj.action ?? nextShotObj.description ?? '').slice(0, 90)) : null) : null,
          castChips.length ? h('div', { class: 'stack' },
            h('b', { class: 'small', text: '本镜出场角色（点击查看设定）' }),
            h('div', { class: 'detail-cast-row' }, castChips)) : null
        ].filter(Boolean));
        return;
      }

      const bodySlot = h('div', { class: 'stack' }, h('div', { class: 'muted small', text: '正在加载剧本与原稿对照…' }));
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
            h('button', { type: 'button', class: 'small chip', 'aria-pressed': String(refSource !== 'orig' || !hasOrig), text: '本集剧本', onclick: () => { refSource = 'script'; S.boardDetailRefSource = 'script'; paintRefPane(); } }),
            hasOrig ? h('button', { type: 'button', class: 'small chip', 'aria-pressed': String(refSource === 'orig'), text: '锁定原稿', onclick: () => { refSource = 'orig'; S.boardDetailRefSource = 'orig'; paintRefPane(); } }) : null),
          h('span', { class: 'muted small', text: matches.length ? `已定位 ${matches.length} 处关联` : '第 ' + episode + ' 集正文' })),
        matches.length ? h('div', { class: 'ref-match-box' },
          h('b', { text: '本镜关联原文片段' }),
          matches.slice(0, 3).map(m => h('div', { text: m.text }))) : null,
        pre
      ].filter(Boolean));
    };

    const detailMore = moreMenu([
      h('button', { text: '创建 Agent 改稿任务', onclick: () => askAgent('storyboard', episode, { instructions: `请调整第 ${episode} 集第 #${seq} 镜：` }) }),
      h('button', { text: '3D 走位舞台', onclick: launchStudio(shot, seq, 'stage') }),
      h('button', { text: '角色试音·配音台', onclick: launchStudio(shot, seq, 'voice') }),
      h('button', { text: '复制 @ 引用标签', onclick: async () => {
        const tag = formatContextMention({ projectId: S.project.projectId, episode: media?.episode ?? episode ?? 1, shotSeq: seq, shotId: shot.id });
        if (await copyText(tag)) toast('已复制引用：' + tag);
      } })
    ], '更多');

    const titleMeta = [shot.duration ? `${shot.duration}s` : null, shot.scene ? textOf(shot.scene) : null, (shot.framing || shot.shot_size) ? textOf(shot.framing ?? shot.shot_size) : null, (shot.camera || shot.movement) ? textOf(shot.camera ?? shot.movement) : null].filter(Boolean).join(' · ');
    const detailMode = S.boardDetailMode === 'media' ? 'media' : 'edit';
    const promptSummaryBlock = (label, raw) => {
      const text = typeof raw === 'string' ? raw.trim() : '';
      return h('div', { class: 'stack' },
        h('div', { class: 'row between' },
          h('b', { class: 'small', text: label }),
          text ? h('button', { type: 'button', class: 'small', text: '复制', onclick: async () => { if (await copyText(text)) toast(`已复制${label}`); } }) : null),
        h('pre', { class: 'prompt-readonly', text: text || '（未填写）' }));
    };
    const mediaPromptsCard = h('aside', { class: 'detail-ref-pane' },
      h('div', { class: 'detail-section-head' },
        h('b', { text: '本镜分镜与提示词' }),
        h('button', { type: 'button', class: 'small', text: editable ? '编辑提示词 →' : '查看分镜 →', onclick: () => openShotDetail(seq, { mode: 'edit' }) })),
      (shot.action || shot.description) ? h('p', { class: 'small', text: textOf(shot.action ?? shot.description) }) : null,
      lines.length ? h('div', { class: 'detail-lines-box' },
        lines.map(l => h('div', {}, typeof l === 'string' ? l : [h('b', { text: (l.speaker ?? l.character ?? '') + '：' }), l.text ?? l.line ?? '']))) : null,
      h('div', { class: 'detail-prompts-box' },
        promptSummaryBlock('首帧提示词 (image_prompt)', shot.image_prompt),
        promptSummaryBlock('视频提示词 (video_prompt)', shot.video_prompt)));

    let detailBody;
    if (detailMode === 'media') {
      if (entry) {
        const host = h('section', { class: 'card mp-embedded-host' }, h('div', { class: 'muted small', text: '正在加载镜头素材与审片工作区…' }));
        shotPanel(media.episode, entry.id, entry.seq, {
          use: S.boardDetailMediaUse,
          container: host,
          hideHeader: true,
          onNavigateShot: (target, opts) => openShotDetail(target.seq, { mode: 'media', use: opts?.use ?? null })
        }).catch(err => {
          host.replaceChildren(h('div', { class: 'empty', text: err?.message ?? '素材加载失败' }));
        });
        detailBody = h('div', { class: 'detail-media-split' }, host, mediaPromptsCard);
      } else {
        detailBody = h('div', { class: 'detail-media-split' },
          h('section', { class: 'detail-section-card' },
            h('div', { class: 'empty', text: '采纳当前分镜版本后，即可在此页面内生成、上传与审片首帧和视频素材。' }),
            h('div', { class: 'row' },
              h('button', { type: 'button', class: 'small primary', text: '回到分镜与剧本编辑', onclick: () => openShotDetail(seq, { mode: 'edit' }) }))),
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
            h('button', { type: 'button', class: 'small', text: '← 返回分镜列表', onclick: closeShotDetail }),
            h('div', { class: 'detail-stepper', role: 'group', 'aria-label': '切换镜头' },
              h('button', { type: 'button', title: '上一镜', disabled: prevSeq == null, text: '‹', onclick: () => prevSeq != null && openShotDetail(prevSeq, { mode: detailMode }) }),
              h('span', { class: 'detail-stepper-pos', text: `#${String(seq).padStart(2, '0')} / ${shots.length}` }),
              h('button', { type: 'button', title: '下一镜', disabled: nextSeq == null, text: '›', onclick: () => nextSeq != null && openShotDetail(nextSeq, { mode: detailMode }) })),
            titleMeta ? h('span', { class: 'detail-meta-sub', title: titleMeta, text: titleMeta }) : null,
            batch ? h('span', { class: 'badge info', text: `连场 ${batch.parts.length}` }) : null,
            mediaTag ? h('span', { class: 'badge ' + mediaTag[1], text: mediaTag[0] }) : null,
            c.errors?.length ? h('span', { class: 'badge bad', text: `误 ${c.errors.length}` }) : null,
            pending.length + advisory.length ? h('span', { class: 'badge warn', text: `警 ${pending.length + advisory.length}` }) : null,
            justified.length ? h('span', { class: 'badge ok', text: `已核实 ${justified.length}` }) : null),
          h('div', { class: 'toolbar' },
            h('div', { class: 'detail-mode-tabs', role: 'tablist' },
              h('button', { type: 'button', role: 'tab', 'aria-selected': String(detailMode === 'edit'), text: '分镜与剧本', onclick: () => openShotDetail(seq, { mode: 'edit' }) }),
              h('button', { type: 'button', role: 'tab', 'aria-selected': String(detailMode === 'media'), text: '素材与审片', onclick: () => openShotDetail(seq, { mode: 'media' }) })),
            h('button', { type: 'button', class: 'small primary', text: '⚡ 交 Agent 改', title: '一句意见直接派发给 Cindy Agent，免复制 @ 标签', onclick: () => quickDirectorNoteDialog({ episode, seq, shotId: shot.id, defaultAction: hasVideo ? 'retake_video' : 'fix_shot' }) }),
            h('button', { type: 'button', class: 'small', text: '工作站', onclick: launchStudio(shot, seq, hasVideo ? 'edit' : 'stage') }),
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
  const emptyFiltered = h('div', { class: 'empty', hidden: true, text: '当前筛选条件下没有匹配的镜头。' });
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
        h('span', { class: 'small', text: `批量错误 [${code}]（影响 #${items.map(x => x.seq).join('、#')} 共 ${items.length} 镜）：${sample}` }),
        h('button', {
          type: 'button', class: 'small', text: '请 Agent 批量修复',
          onclick: () => askAgent('storyboard', episode, {
            instructions: `请批量修复第 ${episode} 集共 ${items.length} 镜的 [${code}] 问题：\n` + items.map(x => `- [#${x.seq}] ${x.message}`).join('\n')
          })
        }));
    })) : null;
  let filter = S.boardFilter ?? 'all';
  const matchShot = (shot, seq) => {
    const c = per[seq] ?? { errors: [], warnings: [] };
    const entry = media ? (media.shots.find(s => s.id === shot.id) ?? media.shots.find(s => s.seq === seq)) : null;
    if (filter === 'pending') return Boolean(entry && Object.entries(entry.uses).some(([u, raw]) => (u !== 'first_frame' || entry.shotOptions?.firstFrame) && pendingCandidates(raw).length > 0));
    if (filter === 'issues') return Boolean(c.errors?.length || warningGroups(c.warnings).pending.length > 0);
    if (filter === 'missing_video') return Boolean(entry && !acceptedOf(entry.uses.video));
    if (filter === 'batch') return Boolean(batchBySeq.get(seq));
    return true;
  };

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
    const trafficTitle = { green: '绿灯：成片视频已采用', yellow: '黄灯：待复核或有待处理项', red: '红灯：生成异常待核对', idle: '待拍摄' }[trafficState];
    const shownLines = lines.slice(0, 2);
    const shotMore = moreMenu([
      h('button', { text: '3D 走位舞台', onclick: launchStudio(shot, seq, 'stage') }),
      h('button', { text: '角色试音·配音台', onclick: launchStudio(shot, seq, 'voice') }),
      h('button', { text: '复制 @ 引用标签', onclick: async () => {
        const tag = formatContextMention({ projectId: S.project.projectId, episode: media?.episode ?? episode ?? 1, shotSeq: seq, shotId: shot.id });
        if (await copyText(tag)) toast('已复制引用：' + tag);
      } }),
      (c.errors?.length || openWarnings.length) ? h('button', { text: '请 Agent 处理此镜', onclick: () =>
        boardCheckActions(episode, rev.id, seq).onFixAgent(c.errors ?? [], openWarnings) }) : null
    ], '更多');

    const card = h('article', {
      class: 'shot',
      id: `shot-${seq}`,
      onclick: e => {
        if (e.target.closest('button, a, input, select, textarea, details, summary, .more-menu, .ui-menu')) return;
        openShotDetail(seq, { mode: 'edit' });
      }
    },
      h('div', { class: 'shot-stage' },
        media ? shotMediaCell(entry, () => openShotDetail(seq, { mode: 'media' })) : h('div', { class: 'shot-media' }, h('div', { class: 'shot-empty', text: '采纳分镜后可出片' })),
        h('div', { class: 'shot-hud-top' },
          h('span', { class: 'shot-hud-pill' },
            h('span', { class: 'shot-traffic-dot ' + trafficState, title: trafficTitle, 'aria-label': trafficTitle }),
            `#${String(seq).padStart(2, '0')}`,
            shot.duration ? ` · ${shot.duration}s` : null),
          mediaTag ? h('span', { class: 'shot-hud-pill ' + (mediaTag[1] || ''), text: mediaTag[0] }) : null)),
      h('div', { class: 'shot-main' },
        h('div', { class: 'shot-head' },
          h('span', { class: 'shot-head-scene', title: sceneShort, text: sceneShort || '未标场景' }),
          h('div', { class: 'shot-head-badges' },
            batch ? h('span', { class: 'badge info', text: `连场${batch.parts.length}` }) : null,
            c.errors?.length ? h('span', { class: 'badge bad', text: `误${c.errors.length}` }) : null,
            openWarnings.length ? h('span', { class: 'badge warn', text: `警${openWarnings.length}` }) : null,
            advisory.length ? h('span', { class: 'badge info', text: `提示 ${advisory.length}`, title: advisory.map(w=>w.message).join('\n') }) : null,
            justified.length ? h('span', { class: 'badge ok', text: `已核实 ${justified.length}` }) : null)),
        who ? h('div', { class: 'shot-chars', text: '出场：' + who }) : null,
        shot.action || shot.description ? h('p', { class: 'shot-action', text: textOf(shot.action ?? shot.description) }) : null,
        shownLines.map(l => h('p', { class: 'shot-line' }, typeof l === 'string' ? l : [h('b', { text: (l.speaker ?? l.character ?? '') + '：' }), l.text ?? l.line ?? ''])),
        lines.length > 2 ? h('div', { class: 'muted small', text: `+还有 ${lines.length - 2} 句台词` }) : null,
        h('div', { class: 'shot-foot' },
          entry ? h('button', { type: 'button', class: 'small', text: '素材', onclick: () => openShotDetail(seq, { mode: 'media' }) }) : null,
          h('button', { type: 'button', class: 'small', text: '⚡ 交 Agent 改', title: '一句话直接发给 Cindy Agent 调整此镜', onclick: () => quickDirectorNoteDialog({ episode, seq, shotId: shot.id, defaultAction: hasVideo ? 'retake_video' : 'fix_shot' }) }),
          h('button', { type: 'button', class: 'small', text: '工作站', title: '3D 舞台 / 试音配音 / 多轨精剪', onclick: launchStudio(shot, seq, hasVideo ? 'edit' : 'stage') }),
          shotMore,
          h('span', { class: 'spacer' }),
          h('button', { type: 'button', class: 'small shot-enter-btn', text: editable ? '编辑 →' : '详情 →', onclick: () => openShotDetail(seq, { mode: 'edit' }) }))));
    return { shot, seq, card };
  });
  listWrap.append(...cards.map(x => x.card));
  const filterDefs = [['all', `全部（${shots.length}）`], ...(hasBatchShots ? [['batch', '连场']] : []), ...(media ? [['pending', '待审素材']] : []), ['issues', '有误或警告'], ...(media ? [['missing_video', '缺视频']] : [])];
  const filterBtns = [];
  const mobileFilter = h('select', { class: 'board-filter-select', 'aria-label': '筛选分镜', onchange: e => applyFilter(e.target.value) },
    filterDefs.map(([value, label]) => h('option', { value, text: label })));
  const applyFilter = next => {
    if (!filterDefs.some(([key]) => key === next)) next = 'all';
    mobileFilter.value = next;
    filter = next;
    S.boardFilter = next;
    let shown = 0;
    for (const item of cards) {
      const ok = matchShot(item.shot, item.seq);
      item.card.hidden = !ok;
      if (ok) shown++;
    }
    emptyFiltered.hidden = shown > 0;
    filterBtns.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.f === next)));
  };
  for (const [k, label] of filterDefs) {
    filterBtns.push(h('button', { type: 'button', class: 'small chip', 'data-f': k, 'aria-pressed': String(filter === k), text: label, onclick: () => applyFilter(k) }));
  }
  applyFilter(filter);
  const doneVideos = media ? shots.filter((s, i) => {
    const sq = s.seq ?? i + 1;
    const se = media.shots.find(x => x.id === s.id) ?? media.shots.find(x => x.seq === sq);
    return Boolean(se && acceptedOf(se.uses?.video));
  }).length : 0;
  const setLayout = next => {
    layout = next;
    preferences.setItem('openbacklot.boardLayout', layout);
    listWrap.className = 'shots' + (layout === 'list' ? ' is-list' : '');
    gridBtn.setAttribute('aria-pressed', String(layout === 'grid'));
    listBtn.setAttribute('aria-pressed', String(layout === 'list'));
  };
  const gridBtn = h('button', { type: 'button', 'aria-pressed': String(layout === 'grid'), text: '网格', onclick: () => setLayout('grid') });
  const listBtn = h('button', { type: 'button', 'aria-pressed': String(layout === 'list'), text: '单列', onclick: () => setLayout('list') });
  const controlsBar = h('div', { class: 'board-subbar' },
    shots.length > 1 ? [h('div', { class: 'filter-bar' }, filterBtns), mobileFilter] : h('span'),
    h('div', { class: 'row' },
      media ? h('span', { class: 'badge ' + (doneVideos === shots.length ? 'ok' : ''), text: `成片视频 ${doneVideos}/${shots.length}` }) : null,
      shots.length > 1 ? h('div', { class: 'view-seg', role: 'group', 'aria-label': '视图切换' }, gridBtn, listBtn) : null));
  return h('div', { class: 'stack' }, controlsBar, bulkBanner, listWrap, emptyFiltered);
}

async function originalsTab() {
  const data = await api(`/projects/${S.project.projectId}/originals`);
  const add = h('button', { class: 'primary', text: '导入原稿', onclick: async () => {
    const form = await formDialog('导入原稿', [{ name: 'file', label: '原稿文件（txt / md）', type: 'file', accept: '.txt,.md,.fountain,text/plain,text/markdown' },
      { type: 'static', text: '原稿按字节保存并锁定，之后不会被任何修改覆盖。' }], '导入');
    if (!form?.file) return;
    try { await api(`/projects/${S.project.projectId}/originals`, { method: 'POST', body: { name: form.file.name, base64: await fileBase64(form.file) } }); toast('已导入并锁定'); render(); }
    catch (error) { showError(error); }
  } });
  return h('div', { class: 'stack' }, heading('原稿', null, add),
    data.originals.length ? data.originals.map(o => {
      const full = h('details', {}, h('summary', { text: '查看原文' }), h('pre', { class: 'reading-script', text: o.text ?? '（非文本）' }));
      const head = clickable(h('div', { class: 'stack' },
        h('div', { class: 'row between' }, h('h2', {}, icon('chevron'), o.name), h('span', { class: 'badge ok', text: '已锁定' })),
        h('p', { class: 'muted small', text: `摘要 ${o.digest.slice(0, 12)} · ${o.bytes} 字节 · 识别为 ${o.episodes?.length ?? 0} 集` })),
        () => { full.open = !full.open; }, '点击展开原文');
      full.addEventListener('toggle', () => { head.setAttribute('aria-expanded', String(full.open)); head.classList.toggle('open', full.open); });
      return h('section', { class: 'card stack' }, head,
        o.episodes?.length ? h('div', { class: 'episodes' }, o.episodes.map(e => h('span', { class: 'badge', text: `第 ${e.no} 集${e.title ? ' ' + e.title : ''}` }))) : null,
        full);
    })
      : h('div', { class: 'empty', text: '还没有原稿。导入后会逐字锁定，Agent 改写时与原文并排对照。' }));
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
    if (!entry) return ack({ ok: false, message: '页面上找不到这一镜' });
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
  const root = h('div', { class: 'stack' });
  const paint = async () => {
    const qs = new URLSearchParams();
    if (activeCat) qs.set('category', activeCat);
    if (query.trim()) qs.set('q', query.trim());
    const data = await api('/library' + (qs.toString() ? '?' + qs.toString() : ''));
    const cats = data.categories ?? {};
    const searchInput = h('input', { value: query, placeholder: '按名称或标签检索…' });
    searchInput.addEventListener('keydown', e => { if (e.key === 'Enter') { query = searchInput.value; S.libQuery = query; paint(); } });

    const catButtons = [['', '全部'], ...Object.entries(cats)].map(([k, label]) =>
      h('button', { type: 'button', class: 'small chip', 'aria-pressed': String(activeCat === k), text: label, onclick: () => { activeCat = k; S.libCat = k; paint(); } }));

    const uploadBtn = h('button', { class: 'small primary', text: '+ 上传到全局库', onclick: async () => {
      const form = await formDialog('上传到全局资源库', [
        { name: 'file', label: '选择本地图片、音频或视频', type: 'file', accept: 'image/*,audio/*,video/*', required: true },
        { name: 'name', label: '资源名称（可留空用原文件名）' },
        { name: 'category', label: '分类', type: 'select', value: 'sfx', options: Object.entries(cats) },
        { name: 'tags', label: '标签（逗号分隔，可空）' }
      ], '保存到全局库');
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
      toast('已上传到全局资源库');
      await paint();
    } });

    const mountBtn = h('button', { class: 'small', text: '+ 挂载本地/NAS 文件夹', onclick: async () => {
      const form = await formDialog('挂载外部资源文件夹（只读）', [
        { name: 'path', label: '文件夹绝对路径（如外接盘 / NAS 挂载目录）', required: true, placeholder: '/Volumes/Media/SFX' },
        { name: 'label', label: '显示名称（可空）' },
        { name: 'defaultCategory', label: '默认分类', type: 'select', value: 'sfx', options: Object.entries(cats) }
      ], '挂载目录');
      if (!form?.path?.trim()) return;
      await api('/library/mounts', { method: 'POST', body: { path: form.path.trim(), label: form.label.trim(), defaultCategory: form.defaultCategory } });
      toast('已挂载外部资源文件夹');
      await paint();
    } });

    const mountsCard = data.mounts?.length ? h('section', { class: 'card flat stack' },
      h('b', { text: '已挂载的外部文件夹' }),
      data.mounts.map(m => h('div', { class: 'row between small' },
        h('span', { text: `${m.label} · ${m.path}（${m.available ? `${m.count} 个媒体` : '离线不可访问'}）` }),
        h('button', { class: 'small danger', text: '取消挂载', onclick: async () => {
          await api(`/library/mounts/${encodeURIComponent(m.id)}/delete`, { method: 'POST', body: {} });
          toast('已取消挂载');
          await paint();
        } })))) : null;

    const itemsGrid = data.items?.length ? h('div', { class: 'grid' }, data.items.map(it => {
      const fileUrl = `/api/library/items/${encodeURIComponent(it.id)}/file`;
      const preview = it.kind === 'image' ? h('img', { src: fileUrl, alt: it.name, loading: 'lazy', class: 'result-media' })
        : it.kind === 'video' ? h('video', { src: fileUrl, controls: true, preload: 'metadata', class: 'result-media' })
        : h('audio', { src: fileUrl, controls: true, preload: 'metadata' });
      return h('article', { class: 'card flat stack' },
        h('div', { class: 'row between' },
          h('b', { text: it.name }),
          h('span', { class: 'badge', text: cats[it.category] ?? it.category })),
        preview,
        h('div', { class: 'row filter-bar' },
          h('span', { class: 'badge', text: it.source === 'mount' ? `挂载：${it.mountLabel}` : '全局库' }),
          (it.tags ?? []).slice(0, 3).map(t => h('span', { class: 'badge', text: t }))),
        it.source === 'library' ? h('div', { class: 'row' },
          h('button', { class: 'small danger', text: '移除', onclick: async () => {
            await api(`/library/items/${encodeURIComponent(it.id)}/delete`, { method: 'POST', body: {} });
            toast('已从全局库移除');
            await paint();
          } })) : null);
    })) : h('div', { class: 'empty', text: '全局资源库还没有符合条件的素材。可上传音效/BGM/参考图，或从任一作品的素材面板「收藏到库」。' });

    root.replaceChildren(...[
      heading('全局资源库', null, mountBtn, uploadBtn),
      h('p', { class: 'muted small', text: '跨作品共享的音效、配乐、音色与参考图库；支持只读挂载本机、外接硬盘或 NAS 文件夹。' }),
      h('div', { class: 'row between' },
        h('div', { class: 'filter-bar' }, catButtons),
        h('div', { class: 'row' }, searchInput, h('button', { class: 'small', text: '搜索', onclick: () => { query = searchInput.value; S.libQuery = query; paint(); } }))),
      mountsCard,
      itemsGrid
    ].filter(Boolean));
  };
  await paint();
  frame(r, [['全局资源库']], root);
}

async function storyTab(r, _eps, initialNote = null) {
  const pid = S.project.projectId;
  const scriptPage = await contentPage(r, 'episode', { title: `第 ${r.episode || 1} 集 · 故事与剧本`, renderAccepted: scriptView });
  const notesBody = h('div', { class: 'director-notes-body stack' });
  let activeNote = initialNote ?? S.storyNoteKind ?? 'outline';
  let loaded = null;
  const noteTabs = [['outline', '故事大纲'], ['director', '导演设定'], ['originals', '原始文稿']];
  const noteButtons = [];
  const loadNote = async kind => {
    activeNote = kind;
    S.storyNoteKind = kind;
    noteButtons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.k === kind)));
    notesBody.replaceChildren(h('div', { class: 'muted small', text: '正在加载…' }));
    try {
      let node;
      if (kind === 'originals') node = await originalsTab(r);
      else if (kind === 'director') node = await contentPage(r, 'director', { title: '导演设定', renderAccepted: directorView });
      else node = await contentPage(r, 'outline', { title: '大纲', renderAccepted: outlineView });
      notesBody.replaceChildren(node);
      loaded = kind;
    } catch (error) {
      notesBody.replaceChildren(h('div', { class: 'empty', text: error?.message ?? '加载失败' }));
    }
  };
  for (const [k, label] of noteTabs) {
    noteButtons.push(h('button', { type: 'button', class: 'small chip', 'data-k': k, 'aria-pressed': String(activeNote === k), text: label, onclick: () => loadNote(k) }));
  }
  const shouldAutoOpen = Boolean(initialNote);
  const drawer = h('details', { class: 'director-notes-drawer', open: shouldAutoOpen },
    h('summary', { class: 'director-notes-summary' },
      h('span', { text: '导演笔记与原稿' }),
      h('span', { class: 'muted small', text: '大纲 · 导演设定 · 原稿' })),
    h('div', { class: 'director-notes-inner stack' },
      h('div', { class: 'row between' },
        h('div', { class: 'filter-bar' }, noteButtons),
        h('div', { class: 'row' },
          h('a', { class: 'small', href: `#/p/${pid}/outline`, text: '独立打开大纲' }),
          h('a', { class: 'small', href: `#/p/${pid}/director`, text: '独立打开导演设定' }))),
      notesBody));
  drawer.addEventListener('toggle', () => {
    if (drawer.open && loaded !== activeNote) loadNote(activeNote);
  });
  if (shouldAutoOpen) loadNote(activeNote);
  return h('div', { class: 'stack' }, drawer, scriptPage);
}

function progressCapsule(r) {
  const pid = S.project.projectId;
  const next = S.project.next;
  const planBadge = S.project.tabBadges?.plan;
  const statusText = next?.message
    ? String(next.message).replace(/\s+/g, ' ').trim().replace(/^(第\s*\d+\s*集)\s*·\s*\1/, '$1')
    : '在 Cindy 对话中说“继续”即可推进下一步';
  const tone = planBadge?.tone === 'bad' ? 'bad' : (next?.action === 'done' ? 'ok' : (planBadge?.count ? 'warn' : 'info'));
  return h('div', { class: 'progress-capsule ' + tone },
    h('span', { class: 'progress-capsule-dot' }),
    h('a', { class: 'progress-capsule-text', title: statusText, text: statusText, href: `#/p/${pid}/plan` }),
    h('div', { class: 'progress-capsule-actions' },
      h('a', { class: 'small btn' + (r.tab === 'plan' ? ' primary' : ''), href: `#/p/${pid}/plan`, text: planBadge?.count ? `制片进度 (${planBadge.count})` : '制片进度' }),
      h('a', { class: 'small btn' + (r.tab === 'settings' ? ' primary' : ''), href: `#/p/${pid}/settings`, text: '设置' })));
}

async function projectView(r) {
  S.project = await api('/projects/' + encodeURIComponent(r.id));
  if(S.project.mode==='edit'){
    S.es?.close();S.es=null;
    const page=await editProject(S.project);
    return frame(r,[['作品','#/'],[S.project.title],['纯剪辑']],page);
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
  else if (tab === 'director') page = await contentPage(r, 'director', { title: '导演设定', renderAccepted: directorView });
  else if (tab === 'outline') page = await contentPage(r, 'outline', { title: '大纲', renderAccepted: outlineView });
  else if (tab === 'story' || tab === 'script') page = await storyTab(r, eps);
  else if (tab === 'assets') {
    S.assetMedia = await api(`/projects/${S.project.projectId}/media/assets`).catch(() => null);
    page = await contentPage(r, 'assets', { title: '资产库', renderAccepted: (rev, c) => assetsView(rev, c, { media: rev.id === c.accepted?.id ? S.assetMedia : null }) });
  }
  else if (tab === 'board') {
    const [content, assetMedia] = await Promise.all([
      api(contentUrl('storyboard', r.episode)),
      S.assetMedia ? Promise.resolve(S.assetMedia) : api(`/projects/${S.project.projectId}/media/assets`).catch(() => null)
    ]);
    if (assetMedia) S.assetMedia = assetMedia;
    S.media = content.accepted ? await api(`/projects/${S.project.projectId}/media/episodes/${r.episode}`).catch(() => null) : null;
    page = await contentPage(r, 'storyboard', {
      title: `第 ${r.episode || 1} 集 · 分镜`,
      preloadedContent: content,
      renderAccepted: (rev, c) => storyboardView(rev, c, {
        episode: r.episode,
        editable: rev.id === content.accepted?.id,
        media: rev.id === content.accepted?.id ? S.media : null
      })
    });
    if (content.legacy) page.append(h('section', { class: 'card flat stack' }, h('b', { text: '旧格式分镜（分镜.md）' }), h('pre', { class: 'reading-script small', text: content.legacy.text ?? '' })));
  }
  else if (tab === 'final') page = await finalTab(r);
  else if (tab === 'settings') page = await projectSettingsTab(r);
  else page = h('div', { class: 'empty', text: '没有这个页面。' });
  const tabName = PRIMARY_TABS.find(t => t[0] === tab)?.[1] ?? TABS.find(t => t[0] === tab)?.[1] ?? (tab === 'kickoff' ? '开局规划引导' : tab === 'import' ? '导入已有材料' : tab === 'result' ? '交付结果' : tab);
  const epRail = episodeRail(r);
  const crumbs = [['作品', '#/'], [S.project.title, `#/p/${S.project.projectId}/story`], [tabName]];
  if (epRail) crumbs.push([`第 ${r.episode || 1} 集`]);
  frame(r, crumbs,
    h('div', { class: 'project-layout' + (S.pinPanel ? ' pinned' : '') },
      h('section', { class: 'workspace' }, page),
      h('div', { class: 'drawer-backdrop', hidden: !S.drawerOpen, onclick: () => toggleActivityDrawer(false) }),
      await agentPanel()),
    { statusBar: progressCapsule(r), epRail });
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
  es.projectId = projectId;
  S.es = es;
  let timer = null;
  es.onopen = () => paintLive(true);
  es.onerror = async () => {
    paintLive(false);
    const res = await fetch('/api/whoami', { credentials: 'same-origin' }).catch(() => null);
    if (res?.status === 401) { es.close(); showError(new Error('工作台会话已失效。请运行 openbacklot web 或让宿主调用 open_workbench 获取新链接。')); }
  };
  es.addEventListener('change', e => {
    try { S.lastSeq = JSON.parse(e.data).seq; } catch {}
    S.scriptRefCache?.clear();
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (S.panel?.reload) { S.panel.reload().catch(() => {}); refreshPanel(); return; }
      if (document.querySelector('dialog[open], .import-wizard, .kickoff-wizard')) { refreshPanel(); return; }
      render({ quiet: true });
    }, 250);
  });
}
function paintLive(on) {
  S.liveOnline = on;
  const live = $('#live'); if (!live) return;
  if (S.project) {
    live.className = 'live-pill' + (S.panelSummary?.blocked ? ' bad' : S.panelSummary?.active ? ' info' : on ? ' on' : '');
    if (live.lastChild) live.lastChild.textContent = liveLabel();
  } else {
    live.className = 'live' + (on ? ' on' : '');
    if (live.lastChild) live.lastChild.textContent = on ? '实时同步' : '重连中…';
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
    epRailScroll: $('.ep-rail-list')?.scrollTop ?? 0,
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
  const er = $('.ep-rail-list');
  if (er && snap.epRailScroll) er.scrollTop = snap.epRailScroll;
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
    else if (r.view === 'library') await libraryView(r);
    else if (r.view === 'settings') await settingsView(r, frame);
    else await projectView(r);
    if (ticket !== rendering) return;
    if (quiet) restoreUiState(snap);
    else scrollTo(0, 0);
  } catch (error) {
    if (error.status === 401) {
      $('#app').replaceChildren(h('div', { class: 'gate' }, h('h1', { text: '需要本机链接' }),
        h('p', { class: 'muted', text: '请在终端运行 openbacklot web，或让宿主调用 open_workbench，再打开给出的一次性链接。' })));
      return;
    }
    if (!$('.ws-shell')) frame(r, [['出错了']], h('div', { class: 'empty', text: error.message }));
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
  if(S.project?.mode==='edit')return;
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
