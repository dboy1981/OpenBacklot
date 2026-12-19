import { msg } from './i18n.js';
import { h, icon, toast } from './dom.js';
import { drawMotionPreview } from './motion-preview.js';
import {
  WEB_MOTION_TEMPLATE_SCHEMAS,
  WEB_MOTION_THEME_SPECS,
  getMotionTemplateSchema,
  createInitialMotionDrafts,
  buildMotionSpecFromDraft
} from './web-motion-schema.js';

export const motionTemplateNames = Object.fromEntries(
  WEB_MOTION_TEMPLATE_SCHEMAS.map(s => [s.id, msg(s.label)])
);

const sizes = { landscape: [960, 540, '16:9'], portrait: [540, 960, '9:16'], square: [720, 720, '1:1'] };
const button = (cls, onclick, ...content) => h('button', { type: 'button', class: cls, onclick }, ...content);
const field = (name, input) => h('label', { class: 'mc-field' }, h('span', { text: name }), input);
const choice = (value, text) => h('option', { value, text });

function motionAspect(plan, assets) {
  const visual = assets.find(a => a.id === plan.clips[0]?.id) ?? assets.find(a => ['video', 'image'].includes(a.kind));
  return ({ '16:9': 'landscape', '9:16': 'portrait', '1:1': 'square' })[plan.ratio] ??
    (visual?.height > visual?.width ? 'portrait' : 'landscape');
}

function base64ToBlob(b64, mime = 'image/png') {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function formatDiagnosticsSummary(diag) {
  if (!diag || typeof diag !== 'object') return '';
  const parts = [];
  if (diag.runtimeErrors?.length) parts.push(msg('脚本错误：') + diag.runtimeErrors[0]);
  if (diag.delayedHandles?.length) parts.push(msg('加载超时：') + diag.delayedHandles.join(', '));
  if (diag.overflowFrames?.length) parts.push(msg('画面内容溢出边界'));
  if (diag.blockedRequests?.length) parts.push(msg('已拦截外网请求：') + diag.blockedRequests.length);
  if (diag.consoleWarnings?.length) parts.push(msg('警告：') + diag.consoleWarnings[0]);
  return parts.join(' · ');
}

export function openMotionComposer({ projectTitle, plan, assets = [], active, trackLocked, submit, previewFrame }) {
  const aspectRatio = motionAspect(plan, assets);
  const [width, height, ratio] = sizes[aspectRatio];
  const count = plan.clips.length;
  const imageAssets = assets.filter(a => a.kind === 'image');
  const drafts = createInitialMotionDrafts(projectTitle, msg);
  const dialog = h('dialog', { class: 'motion-composer', 'aria-labelledby': 'mc-title' });
  const form = h('form', { class: 'mc-form' });
  let template = 'title_card', previous = template, theme = 'midnight', userPosition = false, frame = 0;

  const canvas = h('canvas', { width, height, role: 'img', 'aria-label': msg('动效样式预览') });
  const replay = button('mc-quiet', () => preview(true), icon('play'), msg('播放预览'));
  const status = h('span', { class: 'mc-meta' });
  const gallery = h('div', { class: 'mc-gallery', role: 'group', 'aria-label': msg('选择动效模板') });
  const moreGrid = h('div', { class: 'mc-more-grid', role: 'group', 'aria-label': msg('更多动效模板') });
  const moreDetails = h('details', { class: 'mc-more' },
    h('summary', { class: 'mc-more-sum', text: msg('更多模板') }),
    moreGrid);
  const viewer = h('div', { class: 'mc-viewer' },
    h('div', { class: 'mc-screen' }, canvas),
    h('div', { class: 'mc-transport' }, replay, status), gallery, moreDetails);

  // Safe sandboxed PNG preview box for custom_html (decoded via createImageBitmap — strict CSP safe).
  const codeCanvas = h('canvas', { width, height, role: 'img', 'aria-label': msg('自定义动效单帧预览') });
  const codeTime = h('input', { type: 'number', min: 0, max: 15, step: 0.1, value: 1.5, 'aria-label': msg('预览时刻（秒）') });
  const codeDiag = h('span', { class: 'mc-meta' });
  const codePreviewBtn = button('mc-quiet mc-render-frame', () => runSafePreview(), icon('play'), msg('安全抽帧预览'));
  const codePreviewBox = h('div', { class: 'mc-code-preview', hidden: true },
    h('div', { class: 'mc-code-bar' },
      h('span', { class: 'mc-meta', text: msg('预览时刻') }), codeTime, h('span', { class: 'mc-meta', text: msg('秒') }), codePreviewBtn),
    h('div', { class: 'mc-screen mc-code-screen', hidden: true }, codeCanvas),
    codeDiag);

  const copy = h('div', { class: 'mc-copy' });
  const duration = h('input', { type: 'number', min: 1, max: 15, step: 0.1, value: 3, required: true, 'aria-label': msg('时长（秒）') });
  const slider = h('input', { type: 'range', min: 1, max: 15, step: 0.1, value: 3, 'aria-label': msg('调整时长') });
  const time = h('div', { class: 'mc-time' }, msg('时长'), slider, duration, msg('秒'));
  const palette = h('div', { class: 'mc-palette', role: 'group', 'aria-label': msg('配色') });
  const color = h('div', { class: 'mc-field' }, msg('配色'), palette);
  const controls = h('div', { class: 'mc-controls' }, copy, codePreviewBox, color, time);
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
    return buildMotionSpecFromDraft(template, drafts[template], {
      theme, aspectRatio, duration: Number(slider.value)
    }, msg);
  }

  async function runSafePreview() {
    if (typeof previewFrame !== 'function') return;
    const data = spec();
    if (template === 'custom_html' && !String(data.html || '').trim()) {
      codeDiag.textContent = msg('请先填写 HTML 代码再预览。');
      return;
    }
    const at = Math.max(0, Math.min(data.duration, Number(codeTime.value) || 0));
    codePreviewBtn.disabled = true;
    codeDiag.textContent = msg('正在离线沙盒渲染单帧…');
    try {
      const res = await previewFrame({ ...data, at });
      const info = res?.preview;
      if (!info?.pngBase64) throw new Error(msg('未返回预览帧'));
      const bitmap = await createImageBitmap(base64ToBlob(info.pngBase64, 'image/png'));
      try {
        codeCanvas.width = bitmap.width;
        codeCanvas.height = bitmap.height;
        const ctx = codeCanvas.getContext('2d');
        ctx.clearRect(0, 0, bitmap.width, bitmap.height);
        ctx.drawImage(bitmap, 0, 0);
      } finally {
        bitmap.close();
      }
      codeCanvas.parentElement.hidden = false;
      const diagText = formatDiagnosticsSummary(info.diagnostics);
      codeDiag.textContent = diagText || (msg('预览完成 · ') + info.width + '×' + info.height + ' @ ' + info.time.toFixed(1) + 's');
    } catch (e) {
      codeDiag.textContent = e.message || msg('预览渲染失败');
    } finally {
      codePreviewBtn.disabled = false;
    }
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
  slider.oninput = () => { duration.value = slider.value; codeTime.max = slider.value; preview(); };
  duration.oninput = () => {
    if (duration.validity.valid) { slider.value = duration.value; codeTime.max = duration.value; preview(); }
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

  const allTemplateButtons = [];

  function choose(key) {
    if (key === 'custom_html' && template !== 'custom_html') previous = template;
    template = key;
    const schema = getMotionTemplateSchema(key);
    const code = key === 'custom_html';
    const draft = drafts[key] ?? (drafts[key] = { title: '' });
    error.hidden = true;
    viewer.hidden = color.hidden = code;
    codePreviewBox.hidden = !(code && typeof previewFrame === 'function');
    body.classList.toggle('mc-code', code);
    custom.replaceChildren(icon(code ? 'back' : 'code'), code ? msg('返回模板') : msg('自定义 HTML'));
    for (const b of allTemplateButtons) b.setAttribute('aria-pressed', String(b.dataset.key === key));
    if (schema.group === 'more') moreDetails.open = true;

    copy.replaceChildren();
    for (const f of schema.fields) {
      const label = msg(f.label);
      if (f.type === 'choice') {
        const groupEl = h('div', { class: 'mc-choice-group', role: 'group', 'aria-label': label });
        const cur = draft[f.key] || f.defaultValue || f.options[0]?.value || '';
        draft[f.key] = cur;
        for (const opt of f.options) {
          const btn = button('mc-choice-btn', () => {
            draft[f.key] = opt.value;
            for (const other of groupEl.children) other.setAttribute('aria-pressed', String(other === btn));
            preview();
          }, msg(opt.label));
          btn.setAttribute('aria-pressed', String(opt.value === cur));
          groupEl.append(btn);
        }
        copy.append(h('div', { class: 'mc-field' }, h('span', { text: label }), groupEl));
        continue;
      }
      if (f.type === 'asset') {
        if (!imageAssets.length) continue;
        const groupEl = h('div', { class: 'mc-choice-group', role: 'group', 'aria-label': label });
        const cur = draft[f.key] || '';
        const options = [{ id: '', name: msg('不使用') }, ...imageAssets.slice(0, 6)];
        for (const item of options) {
          const btn = button('mc-choice-btn', () => {
            draft[f.key] = item.id;
            for (const other of groupEl.children) other.setAttribute('aria-pressed', String(other === btn));
            preview();
          }, item.name || item.id);
          btn.setAttribute('aria-pressed', String(item.id === cur));
          groupEl.append(btn);
        }
        copy.append(h('div', { class: 'mc-field' }, h('span', { text: label }), groupEl));
        continue;
      }
      const isArea = f.type === 'textarea';
      const control = h(isArea ? 'textarea' : 'input', {
        name: f.key,
        ...(f.type === 'number' ? { type: 'number', step: 'any' } : {}),
        required: Boolean(f.required),
        value: draft[f.key] ?? (f.defaultValue != null ? String(f.defaultValue) : ''),
        placeholder: f.placeholder ? msg(f.placeholder) : '',
        ...(f.maxLength ? { maxLength: f.maxLength } : {})
      });
      const validate = () => control.setCustomValidity(f.required && !String(control.value).trim() ? msg('请填写') + label : '');
      control.oninput = () => { draft[f.key] = control.value; validate(); preview(); };
      validate();
      copy.append(field(label, control));
    }
    if (code) {
      copy.append(h('span', { class: 'mc-meta', text: msg('代码仅在本机离线渲染，支持 window.__obRender(t, meta) 与 window.ob.* 原语。') }));
    }
    if (!userPosition && !trackLocked) position.value = String(key === 'title_card' ? 0 : Math.min(count, active + 1));
    updateAction();
    body.scrollTop = 0;
    preview(autoPlay && dialog.open);
  }

  for (const s of WEB_MOTION_TEMPLATE_SCHEMAS) {
    if (s.group === 'code') continue;
    const sample = h('span', { class: 'mc-symbol mc-' + s.id, 'aria-hidden': 'true' },
      s.id === 'chat_bubble' ? h('i') : s.symbol);
    const b = button('mc-preset', () => choose(s.id), sample, msg(s.label));
    b.dataset.key = s.id;
    allTemplateButtons.push(b);
    (s.group === 'primary' ? gallery : moreGrid).append(b);
  }

  for (const t of WEB_MOTION_THEME_SPECS) {
    const b = button('mc-swatch', () => {
      theme = t.id;
      for (const other of palette.children) other.setAttribute('aria-pressed', String(other === b));
      preview();
    }, h('span', { class: 'mc-chip mc-' + t.id }), msg(t.label));
    b.setAttribute('aria-pressed', String(t.id === theme));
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
