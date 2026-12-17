// Only explicitly marked interface strings go through this module. Never scan
// rendered DOM or look up interpolated content (filenames, dialogue, prompts).
export const languages = Object.freeze({
  'zh-CN': '简体中文', 'zh-TW': '繁體中文', en: 'English', ja: '日本語', ko: '한국어'
});
const key = 'openbacklot.language';

export function resolveLocale(preference, languagesInOrder = []) {
  if (Object.hasOwn(languages, preference)) return preference;
  for (const raw of languagesInOrder) {
    const tag = String(raw).toLowerCase().replaceAll('_', '-');
    const code = tag.split('-')[0];
    if (code === 'zh') {
      if (/^zh-hans\b/.test(tag)) return 'zh-CN';
      return /^zh-(hant|tw|hk|mo)\b/.test(tag) ? 'zh-TW' : 'zh-CN';
    }
    if (Object.hasOwn(languages, code)) return code;
  }
  return 'en';
}

function readPreference() {
  const override = new URLSearchParams(location.search).get('lang');
  if (Object.hasOwn(languages, override)) return override;
  try {
    const saved = localStorage.getItem(key);
    if (Object.hasOwn(languages, saved)) return saved;
  } catch { /* Browser storage can be unavailable in embedded views. */ }
  return 'auto';
}

export function changeLanguage(next) {
  if (next !== 'auto' && !Object.hasOwn(languages, next)) return;
  const url = new URL(location.href);
  url.searchParams.delete('lang');
  try {
    if (next === 'auto') localStorage.removeItem(key);
    else localStorage.setItem(key, next);
  } catch {
    if (next !== 'auto') url.searchParams.set('lang', next);
  }
  // Rebuild module-level label maps and canvases without changing project or route.
  if (url.href === location.href) location.reload();
  else location.replace(url);
}

const browser = typeof document !== 'undefined' && /^https?:$/.test(globalThis.location?.protocol);
export const languagePreference = browser ? readPreference() : 'auto';
export let locale = browser ? resolveLocale(languagePreference, navigator.languages?.length ? navigator.languages : [navigator.language]) : 'zh-CN';
let messages = {};
if (browser) {
  if (locale !== 'zh-CN') {
    try {
      const response = await fetch('/locales/' + locale + '.json');
      if (!response.ok) throw Error('Language file unavailable');
      messages = await response.json();
    } catch { locale = 'zh-CN'; }
  }
  document.documentElement.lang = locale;
  document.title = locale === 'zh-CN' ? 'OpenBacklot 开放片场' : locale === 'zh-TW' ? 'OpenBacklot 開放片場' : 'OpenBacklot';
}

// Numbered placeholders allow each language to choose its own word order.
// Callback replacement leaves braces, dollar signs and markup in values intact.
export function messageFormatter(catalog) {
  const patterns = new WeakMap();
  return function translate(parts, ...values) {
    let source = parts;
    if (Array.isArray(parts)) {
      source = patterns.get(parts);
      if (!source) {
        source = parts.reduce((s, text, i) => s + '{' + (i - 1) + '}' + text);
        patterns.set(parts, source);
      }
    }
    const id = source.trim();
    const translated = Object.hasOwn(catalog, id) ? catalog[id] : id;
    const text = source === id ? translated : source.slice(0, source.indexOf(id)) + translated + source.slice(source.indexOf(id) + id.length);
    return values.length ? text.replace(/\{(\d+)\}/g, (_, i) => String(values[i])) : text;
  };
}
export const msg = messageFormatter(messages);
