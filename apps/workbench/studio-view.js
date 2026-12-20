import { msg } from './i18n.js';
// Unified standalone Video Studio module shell (OpenMotion-inspired).
// Serves BOTH drama episodes (direct editing of shots, cut-plan, score, subtitles, stage/voice/mask)
// AND standalone edit projects (mode === 'edit'), fully decoupled from the drama sidebar.
import { $, S, h, api, icon, go, languageButton, showError, formDialog, moreMenu, preferences } from './dom.js';
import { editProject } from './edit-project.js';
import { studioDramaEditor } from './studio-drama.js';
import { moveDialog, deleteDialog } from './settings-view.js';

const setChildren = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false));

let searchText = '';
const groupOpen = {
  mv: preferences.getItem('openbacklot.studioGroup.mv') !== '0',
  ad: preferences.getItem('openbacklot.studioGroup.ad') !== '0',
  oral: preferences.getItem('openbacklot.studioGroup.oral') !== '0',
  edit: preferences.getItem('openbacklot.studioGroup.edit') !== '0',
  comic: preferences.getItem('openbacklot.studioGroup.comic') !== '0',
  drama: preferences.getItem('openbacklot.studioGroup.drama') !== '0'
};

function toggleThemeButton() {
  const current = document.documentElement.dataset.theme ?? 'system';
  const nextOf = { system: 'dark', dark: 'light', light: 'system' };
  const labelOf = { system: msg('主题：跟随系统'), dark: msg('主题：深色'), light: msg('主题：浅色') };
  const icOf = { system: 'system', dark: 'moon', light: 'sun' };
  const btn = h('button', {
    type: 'button',
    class: 'vs-rail-btn',
    title: labelOf[current],
    'aria-label': labelOf[current],
    onclick: () => {
      const next = nextOf[document.documentElement.dataset.theme ?? 'system'];
      if (next === 'system') {
        delete document.documentElement.dataset.theme;
        preferences.removeItem('openbacklot.theme');
      } else {
        document.documentElement.dataset.theme = next;
        preferences.setItem('openbacklot.theme', next);
      }
      btn.title = labelOf[next];
      btn.setAttribute('aria-label', labelOf[next]);
      setChildren(btn, icon(icOf[next]));
      btn.closest('.vs-shell')?.querySelector('.vs-tl-canvas, .st-timeline-canvas')?.dispatchEvent(new Event('studio-theme'));
    }
  }, icon(icOf[current]));
  return btn;
}

export async function studioView(r) {
  const all = await api('/projects');
  S.projects = all;
  const mvProjects = all.filter(p => p.mode === 'edit' && p.specialty === 'mv');
  const adProjects = all.filter(p => p.mode === 'edit' && p.specialty === 'ad');
  const oralProjects = all.filter(p => p.mode === 'edit' && p.specialty === 'oral');
  const editProjects = all.filter(p => p.mode === 'edit' && !['mv', 'ad', 'oral'].includes(p.specialty));
  const comicProjects = all.filter(p => p.mode !== 'edit' && p.specialty === 'comic');
  const dramaProjects = all.filter(p => p.mode !== 'edit' && p.specialty !== 'comic');

  // Resolve target project (either drama episode or standalone edit project)
  let target = null;
  let targetKind = r.kind;
  if (r.id) {
    const hit = all.find(p => p.projectId === r.id);
    if (hit) {
      target = hit;
      targetKind = hit.mode === 'edit' ? 'edit' : 'drama';
    }
  } else {
    target = all.find(p => p.available) ?? all[0] ?? null;
    if (target) {
      targetKind = target.mode === 'edit' ? 'edit' : 'drama';
      const canonical = targetKind === 'drama'
        ? `#/studio/drama/${encodeURIComponent(target.projectId)}/1`
        : `#/studio/edit/${encodeURIComponent(target.projectId)}`;
      history.replaceState(null, '', canonical);
    }
  }

  const createStudioProject = async (defaultKind = 'mv') => {
    const form = await formDialog(msg('新建专项剪辑 / 行业模板工程'), [
      { name: 'kind', label: msg('工程分类 / 模板'), type: 'select', value: typeof defaultKind === 'string' ? defaultKind : 'mv', options: [
        ['mv', msg('🎵 音乐 MV 专项（歌曲结构卡点 + 流派特效 + 歌词）')],
        ['ad', msg('🔥 买量广告工坊（前 3 秒钩子 + 渠道体检 + A/B 裂变）')],
        ['oral', msg('🎙️ 口播精剪工坊（Whisper 转写 + 删气口重录 + 荧光字幕）')],
        ['edit', msg('✂️ 自由剪辑工程（通用多轨剪辑 + 开放资源库）')],
        ['tpl:ecommerce', msg('🛍️ 电商带货 / 产品种草（买量模板 · 卖点卡 + 促单）')],
        ['tpl:gaming_montage', msg('🎮 游戏高光 / 混剪（MV 模板 · 赛博电音高密度卡点）')],
        ['tpl:vlog', msg('✈️ Vlog / 旅行生活记录（自由剪辑 · 电影胶片调色）')],
        ['tpl:trailer', msg('🎞️ 预告片 / 影视解说（自由剪辑 · 冷调宽银幕 + 叙事粗剪）')]
      ] },
      { name: 'title', label: msg('工程名称'), placeholder: msg('例如：霓虹电音 MV / 游戏买量 15s / 口播干货第 1 期'), required: true },
      { name: 'prompt', label: msg('剪辑要求'), type: 'textarea' }
    ], msg('创建并进入 Studio'));
    if (!form?.title?.trim()) return;
    try {
      const title = form.title.trim();
      const body = form.kind?.startsWith('tpl:')
        ? { mode: 'edit', title, template: form.kind.slice(4) }
        : { mode: 'edit', title, ...(form.kind && form.kind !== 'edit' ? { specialty: form.kind } : {}) };
      const created = await api('/projects/create', { method: 'POST', body: { ...body, prompt:form.prompt } });
      go('#/studio/edit/' + encodeURIComponent(created.projectId));
    } catch (e) { showError(e); }
  };

  // Project browsing is a temporary task. Keep the full width available for editing.
  const openProjects = () => {
    drawer.showModal();
    searchInput.focus();
    searchInput.select();
  };
  const railLink = (href, glyph, label) => h('a', {
    class: 'vs-rail-btn', href, title: label, 'aria-label': label
  }, icon(glyph));
  const rail = h('nav', { class: 'vs-rail', 'aria-label': msg('视频 Studio 模块导航') },
    h('div', { class: 'vs-rail-top' },
      h('a', { class: 'vs-rail-brand', href: '#/', title: msg('返回作品总览'), 'aria-label': msg('返回作品总览') },
        h('img', { src: '/favicon.svg', alt: '', width: 28, height: 28 })),
      h('button', {
        type: 'button', class: 'vs-rail-btn vs-show-projects', title: msg('切换工程'),
        'aria-haspopup': 'dialog', 'aria-controls': 'vs-projects', onclick: openProjects
      }, icon('folder'), h('span', { text: msg('工程') })),
      h('button', { type: 'button', class: 'vs-rail-btn', title: msg('新建 MV / 买量 / 剪辑'),
        'aria-label': msg('新建 MV / 买量 / 剪辑'), onclick: () => createStudioProject('mv') }, icon('plus')),
      railLink('#/library', 'assets', msg('全局资源库'))
    ),
    h('div', { class: 'vs-rail-bottom' },
      languageButton('vs-rail-btn'), toggleThemeButton(),
      railLink('#/settings/routing', 'settings', msg('工具与宿主设置'))
    )
  );

  const searchInput = h('input', {
    type: 'search',
    class: 'vs-proj-search',
    placeholder: msg('搜索短剧或剪辑工程…'),
    value: searchText,
    'aria-label': msg('搜索视频 Studio 工程')
  });
  const listEl = h('div', { class: 'vs-proj-list' });

  const renderProjectRow = (p, kind) => {
    const isCurrent = target && p.projectId === target.projectId;
    const isDramaLike = kind === 'drama' || kind === 'comic';
    const href = isDramaLike
      ? `#/studio/drama/${encodeURIComponent(p.projectId)}/${isCurrent ? (r.episode || 1) : 1}`
      : `#/studio/edit/${encodeURIComponent(p.projectId)}`;
    const ep = isCurrent ? (r.episode || 1) : 1;
    const menu = moreMenu([
      h('div', { class: 'project-location small muted' }, h('b', { text: p.title }), h('div', { text: p.path })),
      isDramaLike && p.available ? h('a', { role: 'menuitem', href: `#/p/${encodeURIComponent(p.projectId)}/board/${ep}`, text: msg('打开剧集分镜管理') }) : null,
      isDramaLike && p.available ? h('a', { role: 'menuitem', href: `#/p/${encodeURIComponent(p.projectId)}/final/${ep}`, text: msg('打开剧集成片交付') }) : null,
      p.available ? h('button', { text: msg('在文件夹中显示'), onclick: () => api(`/projects/${p.projectId}/reveal`, { method: 'POST', body: {} }).catch(showError) }) : null,
      p.available ? h('button', { text: msg('迁移位置'), onclick: () => moveDialog(p) }) : null,
      h('button', { class: 'danger', text: p.available ? msg('删除工程') : msg('从列表移除'), onclick: () => deleteDialog(p) })
    ], msg('工程操作'));
    const rowIcon = kind === 'mv' ? 'music' : kind === 'ad' ? 'spark' : kind === 'oral' ? 'captions' : kind === 'comic' ? 'assets' : kind === 'drama' ? 'studio' : 'scissors';
    return h('div', { class: 'vs-proj-item' + (isCurrent ? ' is-active' : '') + (!p.available ? ' is-offline' : '') },
      h('a', { class: 'vs-proj-link', href, title: p.title, 'aria-current': isCurrent ? 'page' : null },
        icon(rowIcon),
        h('span', { class: 'vs-proj-name', text: p.title }),
        !p.available ? h('small', { class: 'muted', text: msg('目录离线') }) : null
      ),
      menu
    );
  };

  const renderGroup = (key, title, items) => {
    const det = h('details', { class: 'vs-proj-group', open: Boolean(searchText.trim()) || groupOpen[key] },
      h('summary', { class: 'vs-proj-group-label' },
        icon('chevron'),
        h('span', { text: `${title} (${items.length})` })
      ),
      h('div', { class: 'vs-proj-group-body' }, items.map(p => renderProjectRow(p, key)))
    );
    det.addEventListener('toggle', () => {
      if (!searchText.trim() && det.isConnected) {
        groupOpen[key] = det.open;
        preferences.setItem('openbacklot.studioGroup.' + key, det.open ? '1' : '0');
      }
    });
    return det;
  };

  const renderList = () => {
    const q = searchText.trim().toLocaleLowerCase();
    const matchedMv = mvProjects.filter(p => !q || p.title.toLocaleLowerCase().includes(q));
    const matchedAd = adProjects.filter(p => !q || p.title.toLocaleLowerCase().includes(q));
    const matchedOral = oralProjects.filter(p => !q || p.title.toLocaleLowerCase().includes(q));
    const matchedEdit = editProjects.filter(p => !q || p.title.toLocaleLowerCase().includes(q));
    const matchedComic = comicProjects.filter(p => !q || p.title.toLocaleLowerCase().includes(q));
    const matchedDrama = dramaProjects.filter(p => !q || p.title.toLocaleLowerCase().includes(q));
    const nodes = [];
    if (matchedMv.length) nodes.push(renderGroup('mv', msg('音乐 MV'), matchedMv));
    if (matchedAd.length) nodes.push(renderGroup('ad', msg('买量广告'), matchedAd));
    if (matchedOral.length) nodes.push(renderGroup('oral', msg('口播精剪'), matchedOral));
    if (matchedEdit.length) nodes.push(renderGroup('edit', msg('自由剪辑'), matchedEdit));
    if (matchedComic.length) nodes.push(renderGroup('comic', msg('漫剧作品'), matchedComic));
    if (matchedDrama.length) nodes.push(renderGroup('drama', msg('短剧作品'), matchedDrama));
    if (!nodes.length) {
      nodes.push(h('div', { class: 'vs-pane-empty muted small', text: all.length ? msg('没有匹配的工程') : msg('暂无可编辑工程') }));
    }
    setChildren(listEl, ...nodes);
  };
  searchInput.oninput = () => { searchText = searchInput.value; renderList(); };
  renderList();

  const drawer = h('dialog', { class: 'vs-projects-drawer', id: 'vs-projects', 'aria-label': msg('切换工程') },
    h('div', { class: 'vs-drawer-head' },
      h('h2', {}, msg('切换工程'), h('span', { class: 'vs-mini-count', text: String(all.length) })),
      h('button', { type: 'button', class: 'vs-icon-btn', 'aria-label': msg('关闭工程列表'), onclick: () => drawer.close() }, icon('close'))),
    h('div', { class: 'vs-drawer-search' }, icon('search'), searchInput),
    listEl,
    h('div', { class: 'vs-drawer-foot' },
      h('button', { type: 'button', class: 'primary', onclick: () => createStudioProject('mv') }, icon('plus'), msg('新建 MV / 买量 / 剪辑')),
      h('a', { class: 'vs-back-drama', href: '#/' }, icon('back'), msg('返回作品总览')))
  );
  drawer.addEventListener('click', e => {
    if (e.target.closest('a[href]')) drawer.close();
    else if (e.target === drawer && e.clientX > drawer.getBoundingClientRect().right) drawer.close();
  });
  const mainSlot = h('main', { class: 'vs-main' });

  if (target && target.available) {
    S.project = await api('/projects/' + encodeURIComponent(target.projectId));
    const editor = targetKind === 'drama'
      ? await studioDramaEditor(S.project, {
        episode: r.episode || 1,
        seq: r.seq ?? null,
        tool: r.tool ?? null,
        mediaId: r.mediaId ?? null
      })
      : await editProject(S.project);
    setChildren(mainSlot, editor);
  } else if (target && !target.available) {
    setChildren(mainSlot, h('div', { class: 'vs-welcome' },
      icon('folder'),
      h('h1', { text: msg`工程「${target.title}」目录离线` }),
      h('p', { class: 'muted', text: msg('找不到原文件夹 · ') + target.path }),
      h('div', { class: 'vs-empty-actions' },
        h('button', { type: 'button', class: 'primary', text: msg('新建 MV / 买量 / 剪辑'), onclick: () => createStudioProject('mv') }),
        h('a', { class: 'btn', href: '#/', text: msg('返回作品总览') })
      )
    ));
  } else {
    setChildren(mainSlot, h('div', { class: 'vs-welcome' },
      icon('studio'),
      h('h1', { text: 'OpenBacklot Video Studio' }),
      h('p', { class: 'muted', text: msg('新建音乐 MV、买量广告或自由剪辑工程，或从工程列表打开一部短剧。') }),
      h('div', { class: 'vs-empty-actions' },
        h('button', { type: 'button', class: 'primary', onclick: () => createStudioProject('mv') }, icon('plus'), msg('新建 MV / 买量 / 剪辑')),
        all.length ? h('button', { type: 'button', text: msg('打开工程'), onclick: openProjects }) : h('a', { class: 'btn', href: '#/', text: msg('前往作品总览') })
      )
    ));
  }

  const shell = h('div', { class: 'vs-shell' }, rail, drawer, mainSlot);
  setChildren($('#app'), shell);
  document.title = target
    ? `${target.title}${targetKind === 'drama' ? msg` 第 ${r.episode || 1} 集` : ''} · Video Studio · OpenBacklot`
    : 'Video Studio · OpenBacklot';
}
