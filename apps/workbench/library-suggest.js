import { msg } from './i18n.js';
// After the user adopts something reusable, offer once to keep it in the shared library.
// The offer is a toast with a button; saving still needs the user's click.
import { api, toast, showError, preferences } from './dom.js';

const OFF_KEY = 'openbacklot.librarySuggest.off';
const SEEN_KEY = 'openbacklot.librarySuggest.seen';
const SEEN_LIMIT = 300;

function seenKeys() {
  try {
    const list = JSON.parse(preferences.getItem(SEEN_KEY) || '[]');
    return Array.isArray(list) ? list.filter(x => typeof x === 'string') : [];
  } catch { return []; }
}

export function librarySuggestEnabled() {
  return preferences.getItem(OFF_KEY) !== '1';
}

/**
 * Offer to save one adopted item. `key` identifies the item so each is offered at most once.
 * `body` is the POST /library/items payload. Returns true when the offer was shown.
 */
export function suggestSaveToLibrary({ key, text, body, request = api, notify = toast }) {
  if (!key || !librarySuggestEnabled()) return false;
  const seen = seenKeys();
  if (seen.includes(key)) return false;
  preferences.setItem(SEEN_KEY, JSON.stringify([...seen, key].slice(-SEEN_LIMIT)));
  notify(text, {
    actions: [
      { label: msg('收藏到全局库'), onclick: async () => {
        try {
          const res = await request('/library/items', { method: 'POST', body });
          notify(res.item?.duplicate ? msg('全局库已有相同资源') : msg('已收藏到全局资源库'));
        } catch (error) { showError(error); }
      } },
      { label: msg('不再提示'), quiet: true, onclick: () => {
        preferences.setItem(OFF_KEY, '1');
        notify(msg('已关闭收藏提示，仍可在素材面板点「收藏到库」'));
      } }
    ]
  });
  return true;
}
