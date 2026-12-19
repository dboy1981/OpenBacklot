// Zero-dependency @mention parser and floating autocomplete picker (strict CSP).

/** Pure parser usable in both browser and Node tests: extracts structured @mentions from user text. */
export function extractMentions(text, targets = []) {
  if (typeof text !== 'string' || !text.includes('@')) return [];
  const byToken = new Map();
  for (const t of targets) {
    if (t?.token) byToken.set(t.token.toLowerCase(), t);
  }
  const found = [];
  const seen = new Set();
  const re = /@([a-zA-Z0-9_\u4e00-\u9fa5-]{1,32})/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const raw = '@' + m[1];
    const hit = byToken.get(raw.toLowerCase());
    if (hit && !seen.has(hit.id)) {
      seen.add(hit.id);
      found.push({ token: hit.token, kind: hit.kind, id: hit.id, label: hit.label, ...(hit.seq != null ? { seq: hit.seq } : {}) });
    }
  }
  return found;
}

/** Attach an @mention autocomplete popup to an <input> or <textarea>. */
export function attachMentionPicker(inputEl, { getTargets = () => [], onChange = null } = {}) {
  if (!inputEl || typeof document === 'undefined') return () => {};
  const menu = document.createElement('div');
  menu.className = 'ob-mention-menu';
  menu.setAttribute('role', 'listbox');
  menu.hidden = true;
  inputEl.parentElement?.appendChild(menu);

  let activeIdx = 0;
  let matches = [];
  let triggerPos = -1;

  const close = () => {
    menu.hidden = true;
    matches = [];
    triggerPos = -1;
  };

  const syncDataset = () => {
    const mentions = extractMentions(inputEl.value, getTargets());
    inputEl.dataset.obMentions = JSON.stringify(mentions);
    onChange?.(mentions);
  };

  const applyChoice = item => {
    if (!item || triggerPos < 0) return;
    const caret = inputEl.selectionStart ?? inputEl.value.length;
    const before = inputEl.value.slice(0, triggerPos);
    const after = inputEl.value.slice(caret);
    inputEl.value = `${before}${item.token} ${after}`;
    const nextPos = before.length + item.token.length + 1;
    inputEl.setSelectionRange?.(nextPos, nextPos);
    close();
    syncDataset();
    inputEl.focus();
  };

  const renderMenu = () => {
    if (!matches.length) return close();
    menu.replaceChildren(...matches.map((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ob-mention-item' + (idx === activeIdx ? ' is-active' : '');
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(idx === activeIdx));
      const strong = document.createElement('strong');
      strong.textContent = item.token;
      const meta = document.createElement('span');
      meta.className = 'muted small';
      meta.textContent = ` ${item.detail || ''}`;
      btn.append(strong, meta);
      btn.addEventListener('mousedown', ev => { ev.preventDefault(); applyChoice(item); });
      return btn;
    }));
    menu.hidden = false;
  };

  const onInput = () => {
    syncDataset();
    const caret = inputEl.selectionStart ?? inputEl.value.length;
    const head = inputEl.value.slice(0, caret);
    const m = head.match(/(?:^|\s)@([a-zA-Z0-9_\u4e00-\u9fa5-]{0,24})$/);
    if (!m) return close();
    triggerPos = caret - m[1].length - 1;
    const q = m[1].toLowerCase();
    matches = getTargets()
      .filter(t => t.token.toLowerCase().includes(q) || (t.label || '').toLowerCase().includes(q))
      .slice(0, 8);
    activeIdx = 0;
    renderMenu();
  };

  const onKeyDown = ev => {
    if (menu.hidden || !matches.length) return;
    if (ev.key === 'ArrowDown') { ev.preventDefault(); activeIdx = (activeIdx + 1) % matches.length; renderMenu(); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); activeIdx = (activeIdx + matches.length - 1) % matches.length; renderMenu(); }
    else if (ev.key === 'Enter' || ev.key === 'Tab') { ev.preventDefault(); applyChoice(matches[activeIdx]); }
    else if (ev.key === 'Escape') { close(); }
  };

  inputEl.addEventListener('input', onInput);
  inputEl.addEventListener('keydown', onKeyDown);
  inputEl.addEventListener('blur', () => setTimeout(close, 120));

  return () => {
    inputEl.removeEventListener('input', onInput);
    inputEl.removeEventListener('keydown', onKeyDown);
    menu.remove();
  };
}
