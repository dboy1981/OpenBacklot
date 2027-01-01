import { msg, languages, languagePreference, changeLanguage, locale } from './i18n.js';
// Shared DOM primitives, API client, state store, and UI constants for the OpenBacklot workbench.
export const $ = (sel, root = document) => root.querySelector(sel);

export function h(tag, attrs, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'style' && v && typeof v === 'object') Object.assign(node.style, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'value' && tag === 'textarea') node.value = String(v);
    else if (k in node && typeof v !== 'string') node[k] = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) node.append(kid);
  return node;
}

export const ICONS = {
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2a16 16 0 0 1 0 20 16 16 0 0 1 0-20',
  down: 'm6 9 6 6 6-6',
  prev: 'm15 6-6 6 6 6',
  star: 'm12 2.8 2.9 6 6.6.9-4.8 4.7 1.2 6.6-5.9-3.1L6.1 21l1.2-6.6-4.8-4.7 6.6-.9Z',
  chevron: 'M9 6l6 6-6 6',
  home: 'M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z',
  production: 'M9 4h6v3H9zM6 5H4v16h16V5h-2M8 12l2 2 4-4M8 17h8',
  outline: 'M4 5h16M4 10h10M4 15h16M4 20h8',
  director: 'M3 8V5h3M18 5h3v3M3 16v3h3M18 19h3v-3M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  assets: 'M3 4h18v16H3zM3 16l5-5 4 4 3-3 6 6M15.5 8.5h.01',
  script: 'M6 2h9l5 5v15H6zM14 2v6h6M9 13h8M9 17h6',
  board: 'M3 4h18v16H3zM3 10h18M9 10v10',
  final: 'M4 5h16v14H4zM10 9l5 3-5 3z',
  original: 'M7 8V2h9l5 5v15H7v-5M15 2v6h6M2 13h12m-4-4 4 4-4 4',
  models: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10',
  agents: 'M12 3v3M6 7h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM1 12v3m22-3v3M9 12v1m6-1v1',
  back: 'M19 12H5m6-6-6 6 6 6',
  panel: 'M3 4h18v16H3zM9 4v16',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  system: 'M3 4h18v12H3zM8 20h8M12 16v4',
  folder: 'M3 6h6l2 2h10v11H3z',
  plus: 'M12 5v14M5 12h14',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  list: 'M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11',
  close: 'M6 6l12 12M18 6 6 18',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 14v5q0 2 2 2h12q2 0 2-2v-5',
  spark: 'M10 3c.9 6.6 2.2 8 8 9-5.8 1-7.1 2.4-8 9-.9-6.6-2.2-8-8-9 5.8-1 7.1-2.4 8-9zM19 2v5m-2.5-2.5h5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 7v5l3 2',
  menu: 'M3 5h18M3 12h18M3 19h18',
  studio: 'M3 5h18v14H3zM7 5v14M17 5v14M3 9h4M17 9h4M3 15h4M17 15h4M10.5 9.5 14.5 12l-4 2.5z',
  scissors: 'M6 6a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM6 13a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM8.2 9.5 20 18M8.2 14.5 20 6',
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 1 1 0 11H11',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
  redo: 'M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 1 0 0 11H13',
  layers: 'M12 3 2 8l10 5 10-5-10-5zM2 13l10 5 10-5M2 18l10 5 10-5',
  sliders: 'M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M11 16v4',
  code: 'M8 7 3 12l5 5M16 7l5 5-5 5M14 5l-4 14',
  music: 'M9 18V6l11-2v12M6.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM17.5 16a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  captions: 'M3 5h18v14H3zM7 11h4M7 15h6M13 11h4M15 15h2',
  play: 'M7 5l12 7-12 7z',
  pause: 'M7 5h4v14H7zM13 5h4v14h-4z',
  volume: 'M4 9h4l5-4v14l-5-4H4zM16 8a5 5 0 0 1 0 8M19 5a9 9 0 0 1 0 14',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  eye: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  export: 'M12 3v12m-4-4 4 4 4-4M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 7 19.4a1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 1.2 14H1a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 7a1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 1.2V1a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.9H23a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z'
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'ui-icon'); svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', ICONS[name] ?? ''); svg.append(p);
  return svg;
}

// Keep the service payload intact for recovery actions and troubleshooting.
// Only the summary is localized. Provider diagnostics may contain project text.
function errorSummary(code) {
  switch (code) {
    case 'UNAUTHORIZED': return msg('请重新打开工作台链接。');
    case 'FORBIDDEN': case 'LEASE_INVALID': return msg('没有权限执行此操作。');
    case 'NOT_FOUND': case 'PROJECT_MISSING': return msg('找不到作品或所需的素材。');
    case 'CONFLICT': case 'PLAN_CURSOR': return msg('内容已更改，请刷新后重试。');
    case 'INVALID': return msg('请检查输入内容。');
    case 'ROUTE_MISSING': case 'ROUTE_UNVERIFIED': case 'ROUTE_UNAVAILABLE': return msg('请检查模型配置与可用性。');
    case 'PRIVACY_BLOCKED': return msg('当前设置不允许外发此内容。');
    case 'DISK_FULL': return msg('磁盘空间不足。');
    case 'TOOL_MISSING': return msg('缺少必要的本机工具。');
    case 'UNAVAILABLE': case 'FETCH_FAILED': return msg('无法连接服务，请检查连接。');
    case 'RESULT_UNKNOWN': return msg('提交结果未知，请先核对任务状态，避免重复提交。');
    default: return '';
  }
}

export class ApiError extends Error {
  constructor(status, body) {
    const original = body?.error?.message ?? 'HTTP ' + status;
    const summary = locale === 'zh-CN' ? '' : errorSummary(body?.error?.code);
    super(summary ? summary + ' ' + original : original);
    this.status = status;
    this.body = body;
  }
}

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch('/api' + path, {
    method, credentials: 'same-origin',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export async function apiRaw(path, body, contentType = 'application/octet-stream') {
  const res = await fetch('/api' + path, {
    method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': contentType },
    body
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export function opId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const b = new Uint8Array(16);
    globalThis.crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = [...b].map(v => v.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

// Originals keep their exact bytes (a BOM included), so files go up as base64, not decoded text.
export async function fileBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export const short = id => id ? id.slice(0, 8) : '—';
export const when = iso => iso ? new Date(iso).toLocaleString(locale) : '';

const openModals = () => [...(document.querySelectorAll?.('dialog[open]') ?? [])];
const topLayerHost = () => openModals().at(-1) ?? document.body;

// Plain toasts vanish quickly. With `actions` ([{label, onclick, quiet?}]) the toast stays longer and
// shows buttons; clicking one dismisses it first.
export function toast(text, { actions = [], duration = actions.length ? 9000 : 2500 } = {}) {
  let t = $('#toast');
  if (!t) t = h('div', { id: 'toast', hidden: true });
  const host = topLayerHost();
  if (t.parentNode !== host) host?.append?.(t);
  if (actions.length) {
    t.replaceChildren(h('span', { text }), ...actions.map(a => h('button', {
      type: 'button', class: 'toast-action' + (a.quiet ? ' quiet' : ''), text: a.label,
      onclick: () => { clearTimeout(toast.timer); t.hidden = true; a.onclick?.(); }
    })));
  } else t.textContent = text;
  t.classList?.toggle('has-actions', actions.length > 0);
  t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, duration);
}

export function clickable(node, onToggle, label = msg('展开'), { expands = true } = {}) {
  node.classList.add('clickable');
  node.tabIndex = 0;
  node.setAttribute('role', 'button');
  if (expands) node.setAttribute('aria-expanded', 'false');
  node.title = label;
  const run = e => { if (e.target.closest('button, a, input, select, textarea, label') && e.target !== node) return; e.preventDefault(); onToggle(e); };
  node.addEventListener('click', run);
  node.addEventListener('keydown', e => { if (e.target === node && (e.key === 'Enter' || e.key === ' ')) run(e); });
  return node;
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
export const modKey = isMac ? '⌘K' : 'Ctrl+K';

export function pathJoin(base, leaf) {
  const clean = String(base ?? '').replace(/[\\/]+$/, '');
  const sep = clean.includes('\\') ? '\\' : '/';
  return clean ? clean + sep + leaf : leaf;
}

export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = h('textarea', { class: 'sr-only-copy', value: text });
    ta.setAttribute('readonly', '');
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch { return false; }
}

export function showError(error, extraActions = []) {
  $('#action-error')?.remove();
  for (const el of document.querySelectorAll?.('#action-error') ?? []) el.remove();
  const code = error?.body?.error?.code;
  const details = error?.body?.error?.details;
  const fixes = [...extraActions];
  const closeModals = () => {
    $('#action-error')?.remove();
    for (const el of document.querySelectorAll?.('#action-error') ?? []) el.remove();
    openModals().forEach(d => d.close?.());
  };
  if (['ROUTE_MISSING', 'ROUTE_UNAVAILABLE', 'ROUTE_UNVERIFIED'].includes(code)) {
    const href = S.project ? `#/p/${S.project.projectId}/settings?section=models` : '#/settings/routing';
    fixes.push(h('a', { class: 'btn small primary', href, text: msg('去配置工具'), onclick: closeModals }));
  } else if (code === 'PRIVACY_BLOCKED' && S.project) {
    fixes.push(h('a', { class: 'btn small primary', href: `#/p/${S.project.projectId}/settings?section=models`, text: msg('去允许外发'), onclick: closeModals }));
  }
  const box = h('div', { id: 'action-error', role: 'alert' }, h('b', { text: msg('操作失败') }), h('span', { text: error.message }),
    details ? h('details', {}, h('summary', { class: 'muted small', text: msg('查看完整错误') }), h('pre', { class: 'diff', text: JSON.stringify(details, null, 2) })) : null,
    h('div', { class: 'row' }, ...fixes, h('button', { class: 'small', text: msg('关闭'), onclick: () => box.remove() })));
  topLayerHost()?.append?.(box);
}

export async function act(button, work, busy = msg('处理中…')) {
  const label = button?.textContent;
  if (button) { button.disabled = true; button.textContent = busy; }
  try { await work(); }
  catch (error) { showError(error); }
  finally { if (button?.isConnected) { button.disabled = false; button.textContent = label; } }
}

// Restricted WebViews can deny even reading the localStorage property.
const sessionPrefs = new Map();
export const preferences = {
  getItem(key) {
    if (sessionPrefs.has(key)) return sessionPrefs.get(key);
    try { return localStorage.getItem(key); } catch { return null; }
  },
  setItem(key, value) {
    sessionPrefs.set(key, value);
    try { localStorage.setItem(key, value); } catch {}
  },
  removeItem(key) {
    sessionPrefs.set(key, null);
    try { localStorage.removeItem(key); } catch {}
  }
};

export const S = {
  me: null, projects: [], project: null, es: null, lastSeq: 0, hostsOnline: [],
  refresh: null, render: null, refreshPanel: null, askAgent: null,
  drawerOpen: false,
  pinPanel: preferences.getItem('openbacklot.pinPanel') === 'true',
  liveOnline: null,
  panelSummary: { active: 0, blocked: 0 }
};

if (typeof globalThis.document?.addEventListener === 'function' && !globalThis.__obMenuListenersBound) {
  globalThis.__obMenuListenersBound = true;
  document.addEventListener('toggle', e => {
    const menu = e.target;
    if (!menu.matches?.('details.ui-menu[open]')) return;
    const panel = $('.ui-menu-panel', menu);
    if (!panel) return;
    menu.classList.remove('align-left', 'align-top');
    const rect = panel.getBoundingClientRect();
    const anchor = menu.getBoundingClientRect();
    if (rect.left < 8 && anchor.left + rect.width <= window.innerWidth - 8) menu.classList.add('align-left');
    if (rect.bottom > window.innerHeight - 8 && anchor.top >= rect.height + 12) menu.classList.add('align-top');
  }, true);
  document.addEventListener('pointerdown', e => {
    for (const m of document.querySelectorAll('details.ui-menu[open]')) {
      if (!m.contains(e.target)) m.open = false;
    }
  });
  document.addEventListener('click', e => {
    const item = e.target?.closest?.('.ui-menu-panel button, .ui-menu-panel a');
    const menu = item?.closest?.('details.ui-menu');
    if (menu) menu.open = false;
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      for (const m of document.querySelectorAll('details.ui-menu[open]')) m.open = false;
    }
  });
}

export const KIND = {
  director: { label: msg('导演设定'), icon: 'director', episode: false },
  outline: { label: msg('大纲'), icon: 'outline', episode: false },
  assets: { label: msg('设定库'), icon: 'assets', episode: false },
  episode: { label: msg('剧本'), icon: 'script', episode: true },
  story_state: { label: msg('剧情状态'), icon: 'script', episode: true },
  blocking: { label: msg('场面调度'), icon: 'board', episode: true },
  storyboard: { label: msg('分镜'), icon: 'board', episode: true }
};

export const PRIMARY_TABS = [
  ['story', msg('故事'), 'script'],
  ['assets', msg('资产'), 'assets'],
  ['board', msg('分镜'), 'board'],
  ['final', msg('成片'), 'final']
];

export const TABS = [
  ['story', msg('故事'), 'script'], ['plan', msg('制片进度'), 'production'], ['originals', msg('原稿'), 'original'], ['outline', msg('大纲'), 'outline'],
  ['director', msg('导演设定'), 'director'], ['assets', msg('资产'), 'assets'], ['script', msg('剧本'), 'script'],
  ['board', msg('分镜'), 'board'], ['final', msg('成片'), 'final'], ['settings', msg('项目设置'), 'models']
];

export const STATE = {
  accepted: [msg('已采用'), 'ok'], candidate: [msg('待确认'), 'warn'], rejected: [msg('已退回'), 'bad'], stale: [msg('剧本已更新'), 'warn'], superseded: [msg('历史版本'), '']
};

export const SOURCE = s => !s ? msg('未知') : s === 'user:web' ? msg('网页') : s === 'external' ? msg('外部修改') : s === 'local_repair' ? msg('本地剪辑') : s === 'cli' ? msg('命令行') : s === 'agent:autoadvance' ? msg('自动推进') : s === 'agent:autonomy' ? msg('一致率自动采纳') : s.startsWith('agent:') ? 'Agent · ' + s.slice(6) : s;
export const USE_LABEL = { first_frame: msg('首帧'), last_frame: msg('尾帧'), video: msg('视频'), voice: msg('配音'), portrait: msg('定妆照'), sheet: msg('多视图'), voice_sample: msg('声音样本') };
export const MEDIA_STATE = { accepted: [msg('已采用'), 'ok'], candidate: [msg('待确认'), 'warn'], rejected: [msg('已退回'), 'bad'], superseded: [msg('历史版本'), ''] };
export const GEN_STATE = { reserved: [msg('排单中'), 'info'], submitted: [msg('生成中'), 'info'], succeeded: [msg('已生成'), 'ok'], failed: [msg('生成失败'), 'bad'], unknown: [msg('待核对结果'), 'warn'], released: [msg('已取消'), ''] };
export const WAIT_TONE = { provider_unknown: 'warn', stale_reserved: 'bad', in_progress: 'info', waiting_author: 'warn', waiting_config: 'bad', waiting_grant: 'warn', waiting_portrait: '' };
export const PLAN_STATE = { draft: [msg('待确认'), ''], running: [msg('拍摄中'), 'info'], paused: [msg('已暂停'), 'warn'], completed: [msg('已完成'), 'ok'], cancelled: [msg('已取消'), ''] };
export const STEP_STATE = { pending: [msg('未开始'), ''], queued: [msg('排队中'), 'info'], working: [msg('制作中'), 'info'], review: [msg('待拍板'), 'warn'], rejected: [msg('已退回'), 'bad'], cancelled: [msg('已取消'), ''], skipped: [msg('已跳过'), ''], done: [msg('完成'), 'ok'], current: [msg('当前镜'), 'info'] };
export const STATUS_TONE = { blocked: 'waiting_config', waiting_host: 'waiting_host', waiting_author: 'waiting_author', in_progress: 'in_progress', waiting_claim: 'waiting_claim' };
export const CONCLUSION = { pass: msg('通过'), fail: msg('不通过'), unverified: msg('未核验'), not_applicable: msg('不适用') };
export const OUTCOME = { pass: [msg('审片通过'), 'ok'], fail: [msg('审片不通过'), 'bad'], pending: [msg('证据不足，待审'), 'warn'] };
export const RENDER_STATE = { running: [msg('合成中'), 'info'], done: [msg('完成'), 'ok'], failed: [msg('失败'), 'bad'], interrupted: [msg('已中断'), 'warn'] };
export const MODE_NAME = { preview: msg('预览'), trial: msg('试剪'), final: msg('成片') };
export const scopeLabel = { project: msg('本作品'), global: msg('本机工作区全部作品') };

export const FIELD_LABELS = {
  id: msg('镜头编号'), seq: msg('镜号'), duration: msg('时长（秒）'), scene: msg('场景'), framing: msg('景别'), shot_size: msg('景别'),
  camera: msg('运镜'), movement: msg('运镜'), action: msg('镜头动作'), description: msg('画面描述'), characters: msg('出场人物'),
  speaker: msg('说话人'), line: msg('台词'), dialogue: msg('台词'), lines: msg('台词'), prop_refs: msg('道具'),
  script_line: msg('剧本原句'), source: msg('剧本原句'), source_excerpt: msg('剧本原句'), basis: msg('剧情依据'), story_evidence: msg('叙事细节'),
  light: msg('光线'), camera_motive: msg('运镜动机'), camera_reason: msg('运镜动机'), business: msg('人物动作'), emotion: msg('情绪变化'),
  speech_mode: msg('声音方式'), image_prompt: msg('首帧提示词'), video_prompt: msg('视频提示词'),
  first_frame: msg('首帧说明'), first_frame_source: msg('首帧来源'), first_frame_reason: msg('起幅依据'),
  scene_view: msg('场景机位'), code_template: msg('镜头模板'), reuse_of: msg('复用镜号'), use_first_frame: msg('使用首帧'),
  continuity_state: msg('接戏状态'), end_state: msg('镜尾状态'), no_face: msg('不露正脸')
};
export const fieldLabel = key => Object.hasOwn(FIELD_LABELS, key) ? FIELD_LABELS[key] : key;

export const ASSET_KIND_LABEL = { image: msg('图片'), video: msg('视频'), audio: msg('音频'), text: msg('文本') };
export const POLICY_LABELS = {
  localAsset: { prefer_local: msg('优先本地素材，缺失时 AI 补齐'), strict_local_only: msg('严格仅用本地素材'), ai_always: msg('统一按设定 AI 生图') },
  conflict: { latest: msg('自动采用最新导入'), ask: msg('暂停让我选择') },
  firstFrame: { off: msg('关闭'), independent_only: msg('仅独立起幅'), on: msg('全部镜头') },
  stillPreviz: { disabled: msg('关闭'), complex_shots: msg('复杂镜头'), on: msg('全部首帧镜') },
  previzVideo: { disabled: msg('禁用'), on_failure: msg('失败达阈值时触发'), complex_shots: msg('复杂镜头前置'), always: msg('每镜前置') },
  sheetMode: { off: msg('关闭'), lead_only: msg('仅主角'), all: msg('全部角色') },
  sceneViewMode: { by_shot: msg('按镜头补出机位图'), main_only: msg('优先复用主场景图') },
  initialMode: { match_board: msg('随实际分镜数'), custom: msg('固定/先拍前 N 镜') },
  sampleMode: { none: msg('不试拍（直接全集）'), smart: msg('智能试拍（自动挑高风险代表镜）'), first: msg('先试拍第 1 镜'), custom: msg('指定试拍镜号') },
  aspectRatio: { portrait: msg('竖屏 9:16'), landscape: msg('横屏 16:9'), cinema_21_9: msg('电影宽银幕 21:9'), square: msg('方形 1:1') },
  reviewMode: { minimal: msg('规则过即自动推进'), milestones: msg('大纲与设定人工审'), every_step: msg('每步文字稿人工审'), auto_all: msg('全部文稿与分镜规则过即自动采纳') },
  retakesMode: { default: msg('模板默认'), quarter: msg('25% 镜数'), half: msg('50% 镜数'), full: msg('每镜 1 次'), none: msg('0 次') },
  voiceMode: { original: msg('沿用配音或原声'), local: msg('缺配音时本机语音补齐') },
  voiceMix: { replace: msg('外挂配音替换原声'), duck: msg('压低原片环境声混入配音'), keep_ambient: msg('保留较多环境声混入配音') },
  calibrationMode: { none: msg('零停顿全自动到底'), visual_lock: msg('先出定妆照看图确认 1 次再全自动'), bible_only: msg('筹备定调后校准 1 次再全自动'), bible_and_sample: msg('定调校准 + 试拍第 1 镜后再全自动') },
  subtitleMode: { soft_srt: msg('合成软字幕轨 + .srt 文件'), burn_in: msg('烧录硬字幕 + .srt 文件'), srt_only: msg('仅导出外挂 .srt 字幕'), none: msg('不生成字幕') },
  batchPolicy: { auto: msg('按模型支持自动批量/单镜'), force_single: msg('逐镜独立生成（最高可控性）'), prefer_batch: msg('优先同场景多镜并发连出') },
  dialoguePolicy: { auto: msg('优先模型原生人声，缺口本机补音'), native_audio: msg('强制尝试视频模型原生同步人声'), tts_dub: msg('统一外挂配音音色对齐') },
  sceneViewTemplate: { auto: msg('随剧本动态生成机位'), master_only: msg('每场仅主场景定调图'), shot_reverse: msg('主场景 + 正反打机位'), full_coverage: msg('主全景 + 正反打 + 关键特写') }
};

export const mediaUrl = id => `/api/projects/${S.project.projectId}/media/${id}/file`;
export const secs = v => v == null ? '' : (Math.round(v * 10) / 10).toFixed(1) + 's';
export const textOf = v => v == null ? '' : Array.isArray(v) ? v.join('、') : typeof v === 'object' ? JSON.stringify(v) : String(v);
export function formatContextMention({ projectId, episode, shotSeq, shotId, asset, mediaId, versionNumber, at } = {}) {
  const parts = ['@openbacklot'];
  if (projectId) parts.push(`project="${projectId}"`);
  if (episode != null) parts.push(`episode=${episode}`);
  if (shotSeq != null) parts.push(`shot=${shotSeq}`);
  else if (shotId) parts.push(`shot="${shotId}"`);
  if (asset) parts.push(`asset="${asset}"`);
  if (mediaId) parts.push(`media="${mediaId}"`);
  if (versionNumber != null) parts.push(`v=${versionNumber}`);
  if (at != null && Number.isFinite(Number(at))) parts.push(`at=${Number(at).toFixed(1)}s`);
  return parts.join(' ');
}

export function route() {
  const raw = location.hash.replace(/^#\/?/, '');
  const qAt = raw.indexOf('?');
  const pathPart = qAt >= 0 ? raw.slice(0, qAt) : raw;
  const query = qAt >= 0 ? new URLSearchParams(raw.slice(qAt + 1)) : new URLSearchParams();
  const parts = pathPart.split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] === 'studio') {
    if (parts[1] === 'drama' && parts[2]) {
      return {
        view: 'studio',
        kind: 'drama',
        id: parts[2],
        episode: Number(parts[3]) || 1,
        seq: parts[4] ? Number(parts[4]) || null : null,
        tool: query.get('tool') || null,
        mediaId: query.get('mediaId') || null
      };
    }
    if (parts[1] === 'edit' && parts[2]) {
      return { view: 'studio', kind: 'edit', id: parts[2], episode: 1, seq: null, tool: query.get('tool') || null, mediaId: query.get('mediaId') || null };
    }
    return { view: 'studio', kind: null, id: parts[1] || null, episode: 1, seq: null, tool: query.get('tool') || null, mediaId: query.get('mediaId') || null };
  }
  if (parts[0] === 'p' && parts[1]) return { view: 'project', id: parts[1], tab: parts[2] || 'plan', episode: Number(parts[3]) || 1, resultType: parts[3], versionId: parts[4] };
  if (parts[0] === 'library') return { view: 'library' };
  if (parts[0] === 'settings') return { view: 'settings', page: parts[1] || 'routing' };
  return { view: 'home' };
}

export const go = hash => { if (location.hash !== hash) location.hash = hash; else S.render?.(); };

export function confirmDialog(title, message, confirmLabel = msg('确定'), { danger = false, cancelLabel = msg('取消'), items } = {}) {
  return new Promise(resolve => {
    let done = false;
    const dialog = h('dialog', {},
      h('form', { method: 'dialog', class: 'stack' },
        h('h2', { text: title }),
        items?.length ? h('ul', { class: 'confirm-items' }, items.map(text => h('li', { text }))) : null,
        h('p', { class: 'muted', text: message }),
        h('div', { class: 'dialog-actions' },
          h('button', { type: 'button', text: cancelLabel, onclick: () => dialog.close() }),
          h('button', { class: danger ? 'danger' : 'primary', value: 'ok', text: confirmLabel }))));
    dialog.querySelector('form').addEventListener('submit', e => { e.preventDefault(); done = true; dialog.close(); resolve(true); });
    dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => { dialog.remove(); if (!done) resolve(false); });
    document.body.append(dialog); dialog.showModal();
  });
}

export function formDialog(title, fields, submitLabel = msg('确定'), { closeOnBackdrop = false, extraActions = [] } = {}) {
  return new Promise(resolve => {
    const inputs = {};
    const readValues = () => {
      const out = {};
      for (const [k, input] of Object.entries(inputs)) out[k] = input.type === 'file' ? (input.files?.[0] ?? null) : input.value;
      return out;
    };
    const dialog = h('dialog', {});
    let done = false;
    const form = h('form', { method: 'dialog' }, h('h2', { text: title }),
      fields.map(f => {
        let input;
        if (f.type === 'textarea') input = h('textarea', { class: f.code ? 'code' : '', placeholder: f.placeholder ?? '' });
        else if (f.type === 'select') input = h('select', {}, f.options.map(([v, l]) => h('option', { value: v, text: l })));
        else if (f.type === 'file') input = h('input', { type: 'file', accept: f.accept ?? '' });
        else if (f.type === 'frameSheet') return f.canvas;
        else if (f.type === 'custom') return f.node;
        else if (f.type === 'quote') return h('div', { class: 'feedback-quote' }, h('small', { text: f.label }), h('p', { text: f.text }));
        else if (f.type === 'static') return h('p', { class: 'muted small', text: f.text });
        else input = h('input', { type: f.type ?? 'text', placeholder: f.placeholder ?? '' });
        if (f.value != null && f.type !== 'file') input.value = f.value;
        if (f.readOnly) input.readOnly = true;
        if (f.required) input.required = true;
        inputs[f.name] = input;
        const chips = Array.isArray(f.chips) && f.chips.length ? h('div', { class: 'row' }, f.chips.map(tag =>
          h('button', { type: 'button', class: 'small chip', text: '+ ' + tag, onclick: () => {
            const cur = input.value.trim();
            input.value = cur ? (cur.endsWith('；') || cur.endsWith('。') ? cur + tag : cur + '；' + tag) : tag;
            input.focus();
          } }))) : null;
        return h('label', { class: 'field' }, h('span', { text: f.label, class: f.hideLabel ? 'sr-only-copy' : null }), input, chips);
      }),
      h('div', { class: 'dialog-actions' },
        h('button', { type: 'button', text: msg('取消'), onclick: () => { dialog.close(); } }),
        ...extraActions.map(a => h('button', {
          type: 'button', class: a.class ?? '', text: a.label,
          disabled: Boolean(a.disabled), ...(a.title ? { title: a.title } : {}),
          onclick: () => { if (a.disabled || !form.reportValidity()) return; done = true; dialog.close(); resolve({ ...readValues(), _action: a.value }); }
        })),
        submitLabel ? h('button', { class: 'primary', value: 'ok', text: submitLabel }) : null));
    dialog.append(form);
    form.addEventListener('submit', async e => {
      e.preventDefault();
      done = true; dialog.close(); resolve(readValues());
    });
    if (closeOnBackdrop) dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => { dialog.remove(); if (!done) resolve(null); });
    document.body.append(dialog); dialog.showModal();
  });
}

export function heading(title, state, ...tools) {
  const [label, tone] = state ? (STATE[state] ?? [state, '']) : [null, null];
  const extras = tools.flat(Infinity).filter(Boolean);
  return h('header', { class: 'page-heading' },
    h('h1', {}, title, label ? h('span', { class: 'badge ' + tone, text: label }) : null),
    extras.length ? h('div', { class: 'toolbar' }, extras) : null);
}

export function moreMenu(items = [], label = msg('更多')) {
  const clean = items.filter(Boolean);
  if (!clean.length) return null;
  return h('details', { class: 'ui-menu' },
    h('summary', { class: 'btn small', 'aria-label': label, title: label, text: '···' }),
    h('div', { class: 'ui-menu-panel', role: 'menu' }, clean));
}

export function episodePicker(r, episodes, tab, status = {}, { inline = false } = {}) {
  const nums = new Set(episodes); nums.add(r.episode);
  const sorted = [...nums].sort((a, b) => a - b);
  const max = Math.max(1, ...sorted);
  if (inline || sorted.length > 4) {
    return h('label', { class: 'ep-select-wrap', 'aria-label': msg('选择分集') },
      h('select', {
        class: 'ep-select', 'aria-label': msg('分集'),
        onchange: e => {
          const val = e.target.value;
          go(`#/p/${S.project.projectId}/${tab}/${val === 'new' ? max + 1 : val}`);
        }
      },
      sorted.map(n => h('option', {
        value: String(n),
        selected: n === r.episode,
        text: msg`第 ${n} 集${status[n] === 'ok' ? ' ✓' : status[n] === 'warn' ? ' •' : ''}`
      })),
      h('option', { value: 'new', text: msg`+ 新建第 ${max + 1} 集` })));
  }
  return h('nav', { class: 'episodes', 'aria-label': msg('分集') },
    sorted.map(n => h('a', { href: `#/p/${S.project.projectId}/${tab}/${n}`, 'aria-current': n === r.episode ? 'page' : null },
      h('span', { class: 'dot ' + (status[n] ?? '') }), msg`第 ${n} 集`)),
    h('a', { href: `#/p/${S.project.projectId}/${tab}/${max + 1}` }, msg('+ 新一集')));
}

function summarizeIssues(list) {
  const grouped = new Map();
  const solo = [];
  for (const c of list) {
    if (!c.code || c.seq == null) { solo.push(c); continue; }
    const arr = grouped.get(c.code) ?? [];
    arr.push(c);
    grouped.set(c.code, arr);
  }
  const rows = [];
  for (const [code, items] of grouped) {
    if (items.length <= 2) { rows.push(...items); continue; }
    const wheres = items.map(x => x.where || `#${x.seq}`).join('、');
    const shortMsg = items[0].message.replace(/：[^。]*。?/u, '（多镜同类问题）');
    rows.push({ code, where: msg`${wheres} 共 ${items.length} 镜`, message: shortMsg });
  }
  return [...rows, ...solo];
}

// Legacy checks keep their advisory status. A storyboard warning stays open until
// there is an explanation tied to this exact finding.
export function warningGroups(warnings) {
  const pending = [], justified = [], advisory = [];
  for (const w of warnings ?? []) {
    if (!w.warningId || w.creativeAdvice || w.advisoryOnly) advisory.push(w);
    else if (w.resolution?.kind === 'justified' && typeof w.resolution.evidence === 'string' && w.resolution.evidence.trim()) justified.push(w);
    else pending.push(w);
  }
  return { pending, justified, advisory };
}

export function boardFixInstructions(episode, revisionId, errors, warnings, seq = null) {
  const { pending } = warningGroups(warnings);
  const target = msg`第 ${episode} 集${seq == null ? msg('分镜') : msg`第 ${seq} 镜`}`;
  const instructions = [
    `请读取${target}${revisionId ? msg`（版本 ${revisionId}）` : ''}的检查结果，逐项处理。先核对创作要求和剧本，修复后复检。核实为误报时，按本版警告编号逐条登记原句、时间码或动作依据。两次修订仍未解决，或必须改变原意时，再列出差异和可选方案请用户决定。保留已有订单，不要重新下单。`,
    ...errors.map(x => msg`- [错误] ${x.where ?? ''} ${x.message}`),
    ...pending.map(x => msg`- [警告${x.warningId ? ' ' + x.warningId : ''}] ${x.where ?? ''} ${x.message}`)
  ];
  // Long boards can exceed the task text limit. The revision remains the source of truth.
  const full = instructions.join('\n');
  return full.length <= 20000 ? full : instructions[0] + msg`\n共 ${errors.length} 个错误、${pending.length} 条待处理提示，请读取该版完整检查结果。`;
}

export function checksBar(checks, actions = {}) {
  if (!checks) return null;
  const errors = checks.errors ?? [];
  const { pending, justified, advisory } = warningGroups(checks.warnings);
  const detail = h('div', { class: 'check-detail', hidden: true });
  const toggles = [];
  const toggle = (list, tone, label, title = label, individual = false) => {
    if (!list.length) return null;
    const button = h('button', { type: 'button', class: 'check-toggle ' + tone, text: `${label}（${list.length}）`, 'aria-expanded': 'false', onclick: () => {
      const same = !detail.hidden && detail.dataset.kind === title;
      detail.hidden = same; detail.dataset.kind = title;
      for (const b of toggles) b.setAttribute('aria-expanded', String(!same && b === button));
      if (same) return;
      const rows = individual ? list : summarizeIssues(list);
      detail.replaceChildren(h('b', { text: title }), h('ul', {}, rows.map(c => h('li', {},
        h('span', { text: (c.where ? `[${c.where}] ` : '') + (c.code ? c.code + ' ' : '') + c.message }),
        list === justified ? h('p', { class: 'check-evidence' },
          c.resolution.source ? h('span', { class: 'small muted', text: c.resolution.source === 'rule' ? msg('规则核验 · ') : msg('Agent 核验 · ') }) : null,
          h('span', { text: c.resolution.evidence })) : null))));
    } });
    toggles.push(button);
    return button;
  };
  return h('div', { class: 'stack' },
    h('div', { class: 'checks', role: 'group', 'aria-label': msg('规则检查') },
      toggle(errors, 'bad', msg('错误')),
      !errors.length && !pending.length ? h('span', { class: 'badge ok', text: msg('检查通过') }) : null,
      toggle(pending, 'warn', msg('待处理'), msg('待处理警告'), true),
      toggle(justified, 'ok', msg('已核实'), msg('保留原安排的依据'), true),
      toggle(advisory, 'warn', msg('提示'), msg('警告')),
      actions.onFixAgent && (errors.length || pending.length) ? h('button', { type: 'button', class: 'small', text: pending.length ? msg('交给 Agent 处理') : msg('请 Agent 修复'), onclick: () => actions.onFixAgent(errors, pending) }) : null,
      checks.note ? h('span', { class: 'muted small', text: checks.note }) : null),
    detail);
}


export function languageButton(css = 'ui-ghost-btn') {
  const label = msg('界面语言');
  return h('button', { type: 'button', class: css, title: label + ' · ' + languages[locale],
    'aria-label': label, 'aria-haspopup': 'dialog', onclick: async () => {
      const result = await formDialog(label, [
        { name: 'lang', label, hideLabel: true, type: 'select', value: languagePreference,
          options: [['auto', msg('跟随浏览器')], ...Object.entries(languages)] },
        { type: 'static', text: msg('切换语言会重新载入当前页面，请先保存修改。') }
      ], msg('应用语言'));
      if (result?.lang && result.lang !== languagePreference) changeLanguage(result.lang);
    }
  }, icon('globe'));
}
