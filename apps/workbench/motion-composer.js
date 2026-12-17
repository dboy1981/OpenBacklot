import { msg } from './i18n.js';
import { h, icon, toast } from './dom.js';
import { drawMotionPreview } from './motion-preview.js';

export const motionTemplateNames = {
  title_card: msg('片头标题'), chapter_card: msg('章节卡'), chat_bubble: msg('对话气泡'), countdown: msg('倒计时'), custom_html: msg('自定义 HTML')
};
const themes = { midnight: msg('午夜蓝'), amber_noir: msg('琥珀'), crimson_alert: msg('绯红'), clean_paper: msg('纸白') };
const sizes = { landscape: [960, 540, '16:9'], portrait: [540, 960, '9:16'], square: [720, 720, '1:1'] };
const button = (cls, onclick, ...content) => h('button', { type: 'button', class: cls, onclick }, ...content);
const field = (name, input) => h('label', { class: 'mc-field' }, h('span', { text: name }), input);
const choice = (value, text) => h('option', { value, text });

function motionAspect(plan, assets) {
  const visual = assets.find(a => a.id === plan.clips[0]?.id) ?? assets.find(a => ['video', 'image'].includes(a.kind));
  return ({ '16:9': 'landscape', '9:16': 'portrait', '1:1': 'square' })[plan.ratio] ??
    (visual?.height > visual?.width ? 'portrait' : 'landscape');
}

// The preview and the render request use exactly the same text. Unused
// fields (especially a custom draft) never cross over to another template.
function motionSpec(template, fields, options) {
  const spec = { ...options, template, title: fields.title.trim() };
  if (template === 'custom_html') return { ...spec, html: fields.html };
  if (template === 'chat_bubble') {
    spec.lines = [{ sender: msg('对方'), side: 'left', text: fields.message.trim() }];
    if (fields.reply.trim()) spec.lines.push({ sender: msg('我'), side: 'right', text: fields.reply.trim() });
  } else if (template !== 'countdown') spec.subtitle = fields.subtitle.trim();
  return spec;
}

export function openMotionComposer({ projectTitle, plan, assets, active, trackLocked, submit }) {
  const aspectRatio = motionAspect(plan, assets);
  const [width, height, ratio] = sizes[aspectRatio];
  const count = plan.clips.length;
  const drafts = {
    title_card: { title: projectTitle?.trim().slice(0, 120) || msg('开场标题'), subtitle: '' },
    chapter_card: { title: msg('第一章'), subtitle: '' },
    chat_bubble: { title: msg('消息'), message: msg('今晚见？'), reply: msg('老地方见。') },
    countdown: { title: msg('准备开始') },
    custom_html: { title: msg('自定义动效'), html: '' }
  };
  const dialog = h('dialog', { class: 'motion-composer', 'aria-labelledby': 'mc-title' });
  const form = h('form', { class: 'mc-form' });
  let template = 'title_card', previous = template, theme = 'midnight', userPosition = false, frame = 0;
  const canvas = h('canvas', { width, height, role: 'img', 'aria-label': msg('动效样式预览') });
  const replay = button('mc-quiet', () => preview(true), icon('play'), msg('播放预览'));
  const status = h('span', { class: 'mc-meta' });
  const gallery = h('div', { class: 'mc-gallery', role: 'group', 'aria-label': msg('选择动效模板') });
  const viewer = h('div', { class: 'mc-viewer' },
    h('div', { class: 'mc-screen' }, canvas),
    h('div', { class: 'mc-transport' }, replay, status), gallery);
  const copy = h('div', { class: 'mc-copy' });
  const duration = h('input', { type: 'number', min: 1, max: 15, step: 0.1, value: 3, required: true, 'aria-label': msg('时长（秒）') });
  const slider = h('input', { type: 'range', min: 1, max: 15, step: 0.1, value: 3, 'aria-label': msg('调整时长') });
  const time = h('div', { class: 'mc-time' }, msg('时长'), slider, duration, msg('秒'));
  const palette = h('div', { class: 'mc-palette', role: 'group', 'aria-label': msg('配色') });
  const color = h('div', { class: 'mc-field' }, msg('配色'), palette);
  const controls = h('div', { class: 'mc-controls' }, copy, color, time);
  const body = h('div', { class: 'mc-body' }, viewer, controls);
  const custom = button('mc-quiet', () => choose(template === 'custom_html' ? previous : 'custom_html'));
  const exit = button('mc-quiet mc-close', () => dialog.close(), icon('close'));
  exit.setAttribute('aria-label', msg('关闭'));
  const head = h('div', { class: 'mc-head' }, h('h2', { id: 'mc-title', text: msg('添加动效') }), custom, exit);
  const position = h('select', { 'aria-label': msg('插入位置') },
    !trackLocked ? choice(0, count ? msg('片头') : msg('时间线开头')) : null,
    !trackLocked && active + 1 < count ? choice(active + 1, msg`第 ${active + 1} 段之后`) : null,
    !trackLocked && count ? choice(count, msg('片尾')) : null,
    choice('asset', msg('仅保存为素材')));
  const warning = h('span', { class: 'mc-note' });
  const error = h('div', { class: 'mc-error', role: 'alert', hidden: true });
  const cancel = button('mc-quiet', () => dialog.close(), msg('取消'));
  const add = h('button', { class: 'primary', type: 'submit' });
  const bottom = h('div', { class: 'mc-bottom' }, error, warning, h('div', { class: 'mc-actions' },
    h('label', { class: 'mc-position' }, msg('插入位置'), position), cancel, add));
  const group = h('fieldset', { class: 'mc-group' }, head, body, bottom);
  form.append(group);
  dialog.append(form);

  function spec() {
    return motionSpec(template, drafts[template], { theme, aspectRatio, duration: Number(slider.value) });
  }
  function preview(animate = false) {
    cancelAnimationFrame(frame);
    if (template === 'custom_html') return;
    const data = spec();
    status.textContent = msg('样式预览 · ') + ratio + ' · ' + data.duration + msg(' 秒');
    const still = () => drawMotionPreview(canvas, data, template === 'countdown' ? 0.32 : data.duration * 0.65);
    if (!animate) return still();
    const start = performance.now();
    const tick = now => {
      if (!dialog.open) return;
      const t = (now - start) / 1000;
      if (t >= data.duration) return still();
      drawMotionPreview(canvas, data, t);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }
  const autoPlay = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  slider.oninput = () => { duration.value = slider.value; preview(); };
  duration.oninput = () => {
    if (duration.validity.valid) { slider.value = duration.value; preview(); }
  };
  function updateAction() {
    const save = position.value === 'asset';
    add.textContent = save ? msg('保存到素材') : msg('加入时间线');
    warning.textContent = trackLocked ? msg('视频轨已锁定，解锁后可从素材中添加。') :
      !save && Number(position.value) < count && plan.subtitle && plan.subtitleMode !== 'follow'
        ? msg('字幕使用固定时间，插入后请检查字幕同步。') : '';
    warning.hidden = !warning.textContent;
  }
  position.onchange = () => { userPosition = true; updateAction(); };

  function choose(key) {
    if (key === 'custom_html') previous = template;
    template = key;
    const code = key === 'custom_html';
    const draft = drafts[key];
    const chat = key === 'chat_bubble';
    error.hidden = true;
    viewer.hidden = color.hidden = code;
    body.classList.toggle('mc-code', code);
    custom.replaceChildren(icon(code ? 'back' : 'code'), code ? msg('返回模板') : msg('自定义 HTML'));
    for (const b of gallery.children) b.setAttribute('aria-pressed', String(b.dataset.key === key));
    copy.replaceChildren();
    function input(name, label, hint, optional = false) {
      const html = name === 'html';
      const control = h(html ? 'textarea' : 'input', {
        name, required: !optional, value: draft[name], placeholder: hint, maxLength: html ? 60000 : name === 'title' ? 120 : 240
      });
      const validate = () => control.setCustomValidity(!optional && !control.value.trim() ? msg('请填写') + label : '');
      control.oninput = () => { draft[name] = control.value; validate(); preview(); };
      validate();
      copy.append(field(label, control));
    }
    input('title', code ? msg('素材名称') : chat ? msg('对话标题') : key === 'countdown' ? msg('倒计时下方文字') : msg('主标题'), msg('输入文字'));
    if (code) {
      input('html', msg('HTML 代码'), msg('粘贴完整的 HTML 文档'));
      copy.append(h('span', { class: 'mc-meta', text: msg('代码仅在本机离线渲染。可先选“仅保存为素材”，查看效果后再加入时间线。') }));
    } else if (chat) {
      input('message', msg('对方的消息'), msg('输入第一句消息'));
      input('reply', msg('我的回复（可选）'), msg('输入回复'), true);
    } else if (key !== 'countdown') input('subtitle', msg('副标题（可选）'), key === 'chapter_card' ? msg('例如 雨夜站台') : msg('例如 现场版 · 2026'), true);
    if (!userPosition && !trackLocked) position.value = String(key === 'title_card' ? 0 : Math.min(count, active + 1));
    updateAction();
    body.scrollTop = 0;
    preview(autoPlay && dialog.open);
  }

  for (const [key, text] of Object.entries(motionTemplateNames)) {
    if (key === 'custom_html') continue;
    const sample = h('span', { class: 'mc-symbol mc-' + key, 'aria-hidden': 'true' },
      key === 'title_card' ? 'Aa' : key === 'chapter_card' ? '01' : key === 'countdown' ? '3' : h('i'));
    const b = button('mc-preset', () => choose(key), sample, text);
    b.dataset.key = key;
    gallery.append(b);
  }
  for (const [key, text] of Object.entries(themes)) {
    const b = button('mc-swatch', () => {
      theme = key;
      for (const other of palette.children) other.setAttribute('aria-pressed', String(other === b));
      preview();
    }, h('span', { class: 'mc-chip mc-' + key }), text);
    b.setAttribute('aria-pressed', String(key === theme));
    palette.append(b);
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (group.disabled) return;
    const insert = position.value !== 'asset';
    const data = { ...spec(), insert, ...(insert ? { at: Number(position.value) } : {}) };
    group.disabled = true;
    error.hidden = true;
    add.textContent = msg('正在生成…');
    try {
      await submit(data);
      if (dialog.open) {
        dialog.close();
        toast(insert ? msg('动效已加入第 ') + (data.at + 1) + msg(' 段，可撤销') : msg('动效已保存到素材'));
      }
    } catch (e) {
      group.disabled = false;
      updateAction();
      error.textContent = e.message || msg('无法生成动效，请检查内容后重试。');
      error.hidden = false;
    }
  };
  dialog.oncancel = event => { if (group.disabled) event.preventDefault(); };
  const leave = () => dialog.close();
  dialog.onclose = () => {
    cancelAnimationFrame(frame);
    window.removeEventListener('hashchange', leave);
    dialog.remove();
  };
  window.addEventListener('hashchange', leave);
  choose('title_card');
  document.body.append(dialog);
  dialog.showModal();
}
