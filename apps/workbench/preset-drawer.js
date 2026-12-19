// Six-dimension creative preset drawer (zero dependencies, strict CSP).
import { h, api, opId, toast, act, showError, copyText } from './dom.js';
import { msg } from './i18n.js';

function setChildren(el, ...nodes) {
  const flat = nodes.flat().filter(Boolean);
  if (typeof el.replaceChildren === 'function') { el.replaceChildren(...flat); return; }
  el.textContent = '';
  if (typeof el.append === 'function') el.append(...flat);
  else if (typeof el.appendChild === 'function') for (const n of flat) el.appendChild(n);
}

export function creativePresetDrawer({ projectId, onApplied = null } = {}) {
  const wrap = h('section', { class: 'card flat stack', id: 'sec-creative-presets', 'data-ob-guide': 'creative-presets' });
  let catalog = null;
  let activeCategory = 'all';

  const paint = () => {
    if (!catalog) {
      setChildren(wrap,
        h('h2', { text: msg('创作预设库（6 维配方）') }),
        h('p', { class: 'muted small', text: msg('正在加载预设卡片…') })
      );
      return;
    }
    const cats = [{ id: 'all', label: msg('全部') }, ...(catalog.categories ?? [])];
    const items = activeCategory === 'all'
      ? (catalog.presets ?? [])
      : (catalog.presets ?? []).filter(p => p.category === activeCategory);

    const tabs = h('div', { class: 'row wrap', role: 'tablist', 'aria-label': msg('预设分类') },
      cats.map(cat => h('button', {
        type: 'button',
        class: activeCategory === cat.id ? 'small primary' : 'small',
        role: 'tab',
        'aria-selected': String(activeCategory === cat.id),
        text: cat.label,
        onclick: () => { activeCategory = cat.id; paint(); }
      })));

    const cards = h('div', { class: 'host-list' }, items.map(item => h('article', { class: 'host-connection stack' },
      h('div', { class: 'row between' },
        h('strong', { text: item.title }),
        h('span', { class: 'badge', text: (catalog.categories ?? []).find(c => c.id === item.category)?.label ?? item.category })),
      h('p', { class: 'small', text: item.rule }),
      h('p', { class: 'muted small', text: msg('提示词片段：') + item.promptSnippet }),
      h('div', { class: 'row' },
        projectId ? h('button', {
          type: 'button',
          class: 'small primary',
          text: msg('写入作品偏好'),
          onclick: e => act(e.currentTarget, async () => {
            await api(`/projects/${projectId}/preferences`, {
              method: 'POST',
              body: {
                scope: 'project',
                stage: item.stage || 'all',
                rule: item.rule,
                condition: '',
                id: opId(),
                expectedVersion: 0,
                enabled: true,
                source: `preset:${item.id}`
              }
            });
            toast(msg('已写入作品偏好 · ') + item.title);
            onApplied?.(item);
          })
        }) : null,
        h('button', {
          type: 'button',
          class: 'small',
          text: msg('复制提示词'),
          onclick: () => { copyText(item.promptSnippet); toast(msg('已复制提示词片段')); }
        })))));

    setChildren(wrap,
      h('div', { class: 'row between' },
        h('h2', { text: msg('创作预设库（6 维配方）') }),
        h('span', { class: 'muted small', text: msg`共 ${items.length} 张预设卡` })),
      h('p', { class: 'muted small', text: msg('一键把角色原型、视觉风格、配色、构图、剪辑节奏或运镜语法写入当前作品偏好，或复制片段用于分镜提示词。') }),
      tabs,
      cards
    );
  };

  paint();
  api('/presets').then(res => { catalog = res; paint(); }).catch(err => {
    showError(err);
    setChildren(wrap, h('h2', { text: msg('创作预设库（6 维配方）') }), h('p', { class: 'muted small', text: msg('暂时无法加载预设库。') }));
  });
  return wrap;
}
