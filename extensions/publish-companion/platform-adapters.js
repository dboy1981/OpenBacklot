// Platform DOM adapters for OpenBacklot Publish Companion (CN + GLOBAL 10 platforms).
// Classic script (no ES module exports) so chrome.scripting.executeScript can inject cleanly.
// HARD SAFETY INVARIANT: Never click final Publish / Post / Share / 发表 / 立即投稿 buttons.

(() => {
  if (globalThis.__OB_PUBLISH_ADAPTERS__) return;

  const FORBIDDEN_PUBLISH_BUTTON_RE = /^(发布|立即发布|确认发布|定时发布|发表|立即发表|立即投稿|确认投稿|post|publish|share|post now|publish now)$/i;

  function isForbiddenPublishButton(el) {
    if (!el) return false;
    const text = String(el.innerText || el.textContent || el.getAttribute?.('aria-label') || '').trim().replace(/\s+/g, ' ');
    return FORBIDDEN_PUBLISH_BUTTON_RE.test(text);
  }

  function querySelectorAllDeep(selector, root = document) {
    const out = [];
    const visited = new Set();
    const walk = node => {
      if (!node || visited.has(node)) return;
      visited.add(node);
      try {
        if (typeof node.querySelectorAll === 'function') {
          for (const hit of node.querySelectorAll(selector)) out.push(hit);
          for (const el of node.querySelectorAll('*')) {
            if (el.shadowRoot) walk(el.shadowRoot);
          }
        }
      } catch {}
    };
    walk(root);
    return out;
  }

  function isVisible(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;
    return true;
  }

  function findFirstVisible(selectors, root = document) {
    for (const sel of selectors || []) {
      const hits = querySelectorAllDeep(sel, root);
      const visible = hits.find(el => isVisible(el) && !el.disabled && el.getAttribute?.('aria-disabled') !== 'true');
      if (visible) return visible;
    }
    return null;
  }

  function findFileInput(kind, selectors = [], root = document) {
    const isVideo = kind === 'video';
    const isSubtitle = kind === 'subtitle';
    const acceptMatch = input => {
      const acc = String(input.getAttribute?.('accept') || '').toLowerCase();
      if (isVideo) {
        return acc.includes('video') || acc.includes('.mp4') || acc.includes('.mov') || acc === '' || acc === '*/*';
      }
      if (isSubtitle) {
        return acc.includes('.srt') || acc.includes('.vtt') || acc.includes('subrip') || acc.includes('text/plain');
      }
      return acc.includes('image') || acc.includes('.jpg') || acc.includes('.jpeg') || acc.includes('.png') || acc.includes('.webp');
    };
    for (const sel of selectors || []) {
      const hits = querySelectorAllDeep(sel, root).filter(el => el.tagName === 'INPUT' && el.type === 'file');
      const matched = hits.find(acceptMatch) || (isVideo ? hits[0] : null);
      if (matched) return matched;
    }
    const allInputs = querySelectorAllDeep('input[type="file"]', root);
    const strict = allInputs.find(el => {
      const acc = String(el.getAttribute?.('accept') || '').toLowerCase();
      if (isVideo) return acc.includes('video') || acc.includes('.mp4');
      if (isSubtitle) return acc.includes('.srt') || acc.includes('.vtt') || acc.includes('subrip');
      return acc.includes('image') || acc.includes('.jpg') || acc.includes('.png');
    });
    if (strict) return strict;
    return isVideo ? (allInputs.find(acceptMatch) || allInputs[0] || null) : null;
  }

  function attachFileToInput(inputEl, file) {
    if (!inputEl || !file) return false;
    const dt = new DataTransfer();
    dt.items.add(file);
    try {
      inputEl.files = dt.files;
    } catch {
      const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files');
      if (desc?.set) desc.set.call(inputEl, dt.files);
    }
    inputEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    inputEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    return Boolean(inputEl.files && inputEl.files.length > 0);
  }

  function dropFileOnZone(zoneEl, file) {
    if (!zoneEl || !file) return false;
    const dt = new DataTransfer();
    dt.items.add(file);
    for (const type of ['dragenter', 'dragover', 'drop']) {
      const ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt });
      zoneEl.dispatchEvent(ev);
    }
    return true;
  }

  function setNativeInputValue(el, value) {
    if (!el) return false;
    const str = String(value ?? '');
    el.focus?.();
    const proto = el.tagName === 'TEXTAREA'
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, str);
    else el.value = str;
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    return true;
  }

  function dispatchPasteText(el, str) {
    if (typeof ClipboardEvent !== 'function' || typeof DataTransfer !== 'function') return false;
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', str);
      const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
      el.dispatchEvent(ev);
      const sample = str.trim().slice(0, 12);
      const nowText = String(el.innerText || el.textContent || '').trim();
      return !sample || nowText.includes(sample);
    } catch {
      return false;
    }
  }

  function clearAndInsertEditable(el, text) {
    if (!el) return false;
    const str = String(text ?? '');
    el.focus?.();
    try {
      const sel = window.getSelection?.();
      const range = document.createRange?.();
      if (sel && range) {
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch {}

    const isDraftJs = Boolean(
      el.classList?.contains?.('public-DraftEditor-content') ||
      el.closest?.('.DraftEditor-root') ||
      String(el.getAttribute?.('data-testid') || '').startsWith('tweetTextarea_')
    );
    if (isDraftJs && dispatchPasteText(el, str)) {
      return true;
    }

    try {
      if (typeof document.execCommand === 'function') {
        document.execCommand('delete', false);
        const ok = document.execCommand('insertText', false, str);
        if (ok) {
          el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          return true;
        }
      }
    } catch {}

    if (!isDraftJs && dispatchPasteText(el, str)) {
      return true;
    }

    el.textContent = str;
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    return true;
  }

  function fillSeparateTags(inputEl, tags) {
    if (!inputEl || !Array.isArray(tags) || !tags.length) return false;
    let added = 0;
    for (const raw of tags.slice(0, 10)) {
      const tag = String(raw || '').trim().replace(/^#+/, '');
      if (!tag) continue;
      setNativeInputValue(inputEl, tag);
      inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      inputEl.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      added++;
    }
    return added > 0;
  }

  function findClickableByText(patterns, selectors = 'button, a, [role="button"], [role="menuitem"], tp-yt-paper-item, ytcp-button, ytcp-icon-button', root = document) {
    const res = patterns.map(p => (p instanceof RegExp ? p : new RegExp(p, 'i')));
    const nodes = querySelectorAllDeep(selectors, root);
    for (const el of nodes) {
      if (!isVisible(el) || el.disabled || el.getAttribute?.('aria-disabled') === 'true') continue;
      if (isForbiddenPublishButton(el)) continue;
      const text = String(el.innerText || el.textContent || el.getAttribute?.('aria-label') || el.getAttribute?.('tooltip') || '').trim().replace(/\s+/g, ' ');
      if (!text || text.length > 48) continue;
      if (res.some(re => re.test(text))) return el;
    }
    return null;
  }

  function clickElement(el) {
    if (!el || isForbiddenPublishButton(el)) return false;
    const innerBtn = (el.tagName && el.tagName !== 'BUTTON')
      ? (el.shadowRoot?.querySelector?.('button') || el.querySelector?.('button'))
      : null;
    const target = (innerBtn && !isForbiddenPublishButton(innerBtn)) ? innerBtn : el;
    target.click?.();
    return true;
  }

  function openYouTubeUploadModal(doc = document) {
    // 1. Direct upload button on channel dashboard or top-right upload icon.
    const directSelectors = [
      'ytcp-icon-button#upload-icon',
      '#upload-icon',
      'ytcp-button#upload-button',
      'button[aria-label*="上传视频"]',
      'button[aria-label*="Upload videos" i]'
    ];
    const direct = findFirstVisible(directSelectors, doc);
    if (direct && clickElement(direct)) return true;
    const dashBtn = findClickableByText([/^(上传视频|upload videos?)$/i], 'button, ytcp-button, [role="button"]', doc);
    if (dashBtn && clickElement(dashBtn)) return true;
    // 2. Top-right "创建 / Create" menu button -> "上传视频 / Upload videos" menu item.
    const menuItemNow = findClickableByText([/^(上传视频|upload videos?)$/i], 'tp-yt-paper-item, [role="menuitem"], ytcp-ve', doc);
    if (menuItemNow && clickElement(menuItemNow)) return true;
    const createBtn = findFirstVisible(['ytcp-button#create-icon', '#create-icon', 'button[aria-label*="创建"]', 'button[aria-label*="Create" i]'], doc)
      || findClickableByText([/^(创建|create)$/i], 'button, ytcp-button, [role="button"]', doc);
    if (createBtn && clickElement(createBtn)) return 'opened_menu';
    return false;
  }

  function expandYouTubeShowMore(doc = document) {
    const toggle = findFirstVisible(['ytcp-video-metadata-editor #toggle-button', '#toggle-button'], doc)
      || findClickableByText([/^(展开|显示更多|show more)$/i], 'button, ytcp-button, [role="button"]', doc);
    if (!toggle) return false;
    const text = String(toggle.innerText || toggle.textContent || '').trim();
    if (/收起|显示更少|show less/i.test(text)) return false;
    toggle.click();
    return true;
  }

  function tryEnableYouTubeAlteredContent(doc = document) {
    const container = querySelectorAllDeep('ytcp-altered-content-select, #altered-content', doc)[0] || doc;
    const yesRadio = findFirstVisible([
      'tp-yt-paper-radio-button[name="HAS_ALTERED_CONTENT"]',
      'tp-yt-paper-radio-button[name="VIDEO_HAS_ALTERED_CONTENT"]',
      '[role="radio"][name*="ALTERED"]'
    ], container);
    if (yesRadio) {
      if (yesRadio.getAttribute?.('aria-checked') !== 'true' && !yesRadio.checked) yesRadio.click();
      return true;
    }
    const radios = querySelectorAllDeep('tp-yt-paper-radio-button, [role="radio"]', container);
    for (const r of radios) {
      if (!isVisible(r)) continue;
      const t = String(r.innerText || r.textContent || '').trim();
      if (/^(是|yes)$/i.test(t)) {
        if (r.getAttribute?.('aria-checked') !== 'true' && !r.checked) r.click();
        return true;
      }
    }
    return false;
  }

  function tryEnableAiDisclosure(cues = [], root = document) {
    if (!cues.length) return false;
    const patterns = cues.map(c => new RegExp(c, 'i'));
    const candidates = querySelectorAllDeep('label, [role="checkbox"], [role="switch"], input[type="checkbox"], span, div', root);
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      if (isForbiddenPublishButton(el)) continue;
      const text = String(el.innerText || el.textContent || '').trim();
      if (!text || text.length > 60) continue;
      if (!patterns.some(re => re.test(text))) continue;

      const checkbox = el.tagName === 'INPUT' && el.type === 'checkbox'
        ? el
        : el.querySelector?.('input[type="checkbox"]') || el.closest?.('label')?.querySelector?.('input[type="checkbox"]');
      if (checkbox) {
        if (!checkbox.checked) checkbox.click();
        return Boolean(checkbox.checked);
      }
      const roleEl = el.getAttribute?.('role') === 'switch' || el.getAttribute?.('role') === 'checkbox'
        ? el
        : el.closest?.('[role="switch"], [role="checkbox"]');
      if (roleEl) {
        if (roleEl.getAttribute('aria-checked') !== 'true') roleEl.click();
        return true;
      }
    }
    return false;
  }

  function detectLoginWall(url, doc = document) {
    const u = String(url || '');
    if (/\/login|passport|signin|accounts\.google|oauth/i.test(u)) return true;
    const bodyText = String(doc?.body?.innerText || '').slice(0, 1500);
    if (/扫码登录|手机号登录|验证码登录|请登录|Sign in to continue/i.test(bodyText)) {
      const hasFileInput = querySelectorAllDeep('input[type="file"]', doc).length > 0;
      const hasEditor = querySelectorAllDeep('[contenteditable="true"], textarea', doc).some(isVisible);
      if (!hasFileInput && !hasEditor) return true;
    }
    return false;
  }

  const ADAPTERS = {
    douyin: {
      id: 'douyin',
      uploadUrl: 'https://creator.douyin.com/creator-micro/content/upload',
      isHomeRedirect: url => /creator\.douyin\.com\/creator-micro\/home/i.test(url),
      videoInputSelectors: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
      dropZoneSelectors: [],
      titleSelectors: ['input[placeholder*="填写作品标题"]', 'input[placeholder*="作品标题"]', 'input[placeholder*="标题"]'],
      bodySelectors: ['.zone-container[contenteditable="true"]', '[data-slate-editor="true"]', '[contenteditable="true"][data-placeholder*="作品简介"]', '[contenteditable="true"]'],
      coverInputSelectors: ['input[type="file"][accept*="image"]'],
      aiDisclosureCues: ['内容由\\s*AI\\s*生成', 'AI\\s*生成', '虚拟演绎'],
      tagMode: 'inline_hashtag_enter',
      neverClick: '发布'
    },
    xiaohongshu: {
      id: 'xiaohongshu',
      uploadUrl: 'https://creator.xiaohongshu.com/publish/publish?source=official',
      isHomeRedirect: () => false,
      ensureVideoTab: doc => {
        const tabs = querySelectorAllDeep('[role="tab"], .creator-tab, span, div', doc);
        const videoTab = tabs.find(el => isVisible(el) && /^上传视频$/.test(String(el.textContent || '').trim()));
        if (videoTab && !videoTab.className?.includes?.('active') && videoTab.getAttribute?.('aria-selected') !== 'true') {
          videoTab.click();
        }
      },
      videoInputSelectors: ['input.upload-input[type="file"]', 'input[type="file"][accept*="video"]', 'input[type="file"]'],
      dropZoneSelectors: [],
      titleSelectors: ['input[placeholder*="填写标题"]', 'input.d-text[placeholder*="标题"]', 'input[placeholder*="标题"]'],
      bodySelectors: ['.ql-editor[contenteditable="true"]', '#post-textarea', '[contenteditable="true"]'],
      coverInputSelectors: ['input[type="file"][accept*="image"]'],
      aiDisclosureCues: ['AI\\s*辅助创作', 'AI\\s*生成', 'AI\\s*合成'],
      tagMode: 'inline_hashtag_enter',
      neverClick: '发布'
    },
    wechat_channels: {
      id: 'wechat_channels',
      uploadUrl: 'https://channels.weixin.qq.com/platform/post/create',
      isHomeRedirect: url => /channels\.weixin\.qq\.com\/platform\/?(?:\?|$)/i.test(url),
      videoInputSelectors: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
      dropZoneSelectors: [],
      titleSelectors: ['input[placeholder*="短标题"]', 'input[placeholder*="标题"]'],
      bodySelectors: ['.input-editor[contenteditable="true"]', '[data-placeholder*="添加描述"]', '[contenteditable="true"]'],
      coverInputSelectors: ['input[type="file"][accept*="image"]'],
      aiDisclosureCues: ['AI\\s*生成', 'AI\\s*辅助'],
      tagMode: 'inline_hashtag_enter',
      neverClick: '发表'
    },
    bilibili: {
      id: 'bilibili',
      uploadUrl: 'https://member.bilibili.com/platform/upload/video/frame',
      isHomeRedirect: () => false,
      videoInputSelectors: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
      dropZoneSelectors: [],
      titleSelectors: ['input[placeholder*="请输入稿件标题"]', 'input[placeholder*="标题"]'],
      bodySelectors: ['textarea[placeholder*="简介"]', '.ql-editor[contenteditable="true"]', 'textarea'],
      tagInputSelectors: ['input[placeholder*="按回车键Enter创建标签"]', 'input[placeholder*="创建标签"]', 'input[placeholder*="标签"]'],
      coverInputSelectors: ['input[type="file"][accept*="image"]'],
      aiDisclosureCues: ['AI\\s*辅助', 'AI\\s*生成', '人工智能'],
      tagMode: 'separate_tag_box',
      neverClick: '立即投稿'
    },
    kuaishou: {
      id: 'kuaishou',
      uploadUrl: 'https://cp.kuaishou.com/article/publish/video',
      isHomeRedirect: () => false,
      videoInputSelectors: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
      dropZoneSelectors: [],
      titleSelectors: ['input[placeholder*="标题"]'],
      bodySelectors: ['[contenteditable="true"][placeholder*="描述"]', '[contenteditable="true"]', 'textarea[placeholder*="描述"]'],
      coverInputSelectors: ['input[type="file"][accept*="image"]'],
      aiDisclosureCues: ['AI\\s*生成', '人工智能'],
      tagMode: 'inline_hashtag_enter',
      neverClick: '发布'
    },
    tiktok: {
      id: 'tiktok',
      uploadUrl: 'https://www.tiktok.com/tiktokstudio/upload',
      isHomeRedirect: () => false,
      videoInputSelectors: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
      dropZoneSelectors: [],
      titleSelectors: [],
      bodySelectors: ['.public-DraftEditor-content[contenteditable="true"]', '[contenteditable="true"]'],
      coverInputSelectors: ['input[type="file"][accept*="image"]'],
      aiDisclosureCues: ['AI-generated content', 'AI\\s*生成'],
      tagMode: 'inline_hashtag_enter',
      neverClick: 'Post'
    },
    youtube_shorts: {
      id: 'youtube_shorts',
      uploadUrl: 'https://studio.youtube.com',
      isHomeRedirect: () => false,
      openUploadModal: openYouTubeUploadModal,
      expandAdvancedSection: expandYouTubeShowMore,
      enableAiDisclosure: tryEnableYouTubeAlteredContent,
      videoInputSelectors: ['ytcp-uploads-dialog input[type="file"]', 'input[type="file"][name="Filedata"]', 'input[type="file"][accept*="video"]'],
      dropZoneSelectors: [],
      titleSelectors: [
        'ytcp-video-title #textbox[contenteditable="true"]',
        '#title-textarea #textbox[contenteditable="true"]',
        '#textbox[aria-label*="添加标题"]',
        '#textbox[aria-label*="title" i]',
        '#textbox[aria-label*="标题"]'
      ],
      bodySelectors: [
        'ytcp-video-description #textbox[contenteditable="true"]',
        '#description-textarea #textbox[contenteditable="true"]',
        '#textbox[aria-label*="向观众介绍"]',
        '#textbox[aria-label*="Tell viewers" i]',
        '#textbox[aria-label*="介绍"]',
        '#textbox[aria-label*="说明"]'
      ],
      coverInputSelectors: ['ytcp-video-thumbnail-with-info input#file-loader[type="file"]', 'input#file-loader[type="file"]', 'input[type="file"][accept*="image"]'],
      aiDisclosureCues: ['Altered content', '经过修改的内容'],
      tagMode: 'inline_text',
      neverClick: 'Publish'
    },
    youtube: {
      id: 'youtube',
      uploadUrl: 'https://studio.youtube.com',
      isHomeRedirect: () => false,
      openUploadModal: openYouTubeUploadModal,
      expandAdvancedSection: expandYouTubeShowMore,
      enableAiDisclosure: tryEnableYouTubeAlteredContent,
      videoInputSelectors: ['ytcp-uploads-dialog input[type="file"]', 'input[type="file"][name="Filedata"]', 'input[type="file"][accept*="video"]'],
      dropZoneSelectors: [],
      titleSelectors: [
        'ytcp-video-title #textbox[contenteditable="true"]',
        '#title-textarea #textbox[contenteditable="true"]',
        '#textbox[aria-label*="添加标题"]',
        '#textbox[aria-label*="title" i]',
        '#textbox[aria-label*="标题"]'
      ],
      bodySelectors: [
        'ytcp-video-description #textbox[contenteditable="true"]',
        '#description-textarea #textbox[contenteditable="true"]',
        '#textbox[aria-label*="向观众介绍"]',
        '#textbox[aria-label*="Tell viewers" i]',
        '#textbox[aria-label*="介绍"]',
        '#textbox[aria-label*="说明"]'
      ],
      tagInputSelectors: [
        'input#text-input[placeholder*="添加标签"]',
        'input#text-input[aria-label*="标签"]',
        'input#text-input[placeholder*="Add tag" i]',
        'input[aria-label*="Tags" i]'
      ],
      coverInputSelectors: ['ytcp-video-thumbnail-with-info input#file-loader[type="file"]', 'input#file-loader[type="file"]', 'input[type="file"][accept*="image"]'],
      aiDisclosureCues: ['Altered content', '经过修改的内容'],
      tagMode: 'separate_tag_box',
      neverClick: 'Publish'
    },
    instagram_reels: {
      id: 'instagram_reels',
      uploadUrl: 'https://www.instagram.com/',
      isHomeRedirect: () => false,
      openUploadModal: doc => {
        const btn = findClickableByText([/^(创建|create|new post)$/i], 'a, button, [role="link"], [role="button"]', doc);
        if (btn) { btn.click(); return true; }
        return false;
      },
      videoInputSelectors: ['input[type="file"][accept*="video"]', 'input[type="file"]'],
      dropZoneSelectors: [],
      titleSelectors: [],
      bodySelectors: ['div[aria-label*="caption" i][contenteditable="true"]', 'textarea[aria-label*="caption" i]', '[contenteditable="true"]'],
      coverInputSelectors: ['input[type="file"][accept*="image"]'],
      aiDisclosureCues: ['AI label', 'AI-generated'],
      tagMode: 'inline_text',
      neverClick: 'Share'
    },
    x: {
      id: 'x',
      uploadUrl: 'https://x.com/compose/post',
      isHomeRedirect: () => false,
      videoInputSelectors: [
        '[role="dialog"] input[data-testid="fileInput"]',
        'input[data-testid="fileInput"]',
        'input[type="file"][accept*="video"]',
        'input[type="file"]'
      ],
      dropZoneSelectors: [],
      titleSelectors: [],
      bodySelectors: [
        '[role="dialog"] [data-testid="tweetTextarea_0"][contenteditable="true"]',
        '[data-testid="tweetTextarea_0"][contenteditable="true"]',
        '[role="dialog"] [role="textbox"][contenteditable="true"]',
        '[role="textbox"][contenteditable="true"]'
      ],
      coverInputSelectors: [],
      subtitleInputSelectors: ['[role="dialog"] input[type="file"][accept*="srt" i]', 'input[type="file"][accept*="srt" i]'],
      aiDisclosureCues: ['Made with AI', 'AI-generated'],
      tagMode: 'inline_text',
      neverClick: 'Post'
    }
  };

  function getAdapter(platformId) {
    return ADAPTERS[platformId] || ADAPTERS.douyin;
  }

  function fillFormFields(adapter, job, root = document) {
    const filled = [];
    const missing = [];

    if (job.title && adapter.titleSelectors?.length) {
      const titleEl = findFirstVisible(adapter.titleSelectors, root);
      if (titleEl) {
        const ok = titleEl.tagName === 'INPUT' || titleEl.tagName === 'TEXTAREA'
          ? setNativeInputValue(titleEl, job.title)
          : clearAndInsertEditable(titleEl, job.title);
        if (ok) filled.push('标题');
        else missing.push('标题');
      } else {
        missing.push('标题');
      }
    }

    const bodyText = adapter.tagMode === 'separate_tag_box'
      ? (job.body || job.packedBody || '')
      : (job.packedBody || job.body || '');

    if (bodyText && adapter.bodySelectors?.length) {
      const bodyEl = findFirstVisible(adapter.bodySelectors, root);
      if (bodyEl) {
        const ok = bodyEl.tagName === 'TEXTAREA' || bodyEl.tagName === 'INPUT'
          ? setNativeInputValue(bodyEl, bodyText)
          : clearAndInsertEditable(bodyEl, bodyText);
        if (ok) filled.push(adapter.tagMode === 'separate_tag_box' ? '正文' : '正文与话题');
        else missing.push('正文与话题');
      } else {
        missing.push('正文与话题');
      }
    }

    if (adapter.tagMode === 'separate_tag_box' && job.tags?.length && adapter.tagInputSelectors?.length) {
      const tagEl = findFirstVisible(adapter.tagInputSelectors, root);
      if (tagEl && fillSeparateTags(tagEl, job.tags)) filled.push('标签');
      else missing.push('标签');
    }

    if (job.aiDisclosure && (adapter.enableAiDisclosure || adapter.aiDisclosureCues?.length)) {
      const okAi = adapter.enableAiDisclosure
        ? (adapter.enableAiDisclosure(root) || tryEnableAiDisclosure(adapter.aiDisclosureCues, root))
        : tryEnableAiDisclosure(adapter.aiDisclosureCues, root);
      if (okAi) filled.push('AI声明');
      else missing.push('AI声明（请手动核对开关）');
    }

    return { filled, missing };
  }

  globalThis.__OB_PUBLISH_ADAPTERS__ = {
    ADAPTERS,
    getAdapter,
    isForbiddenPublishButton,
    querySelectorAllDeep,
    isVisible,
    findFirstVisible,
    findFileInput,
    attachFileToInput,
    dropFileOnZone,
    setNativeInputValue,
    clearAndInsertEditable,
    fillSeparateTags,
    tryEnableAiDisclosure,
    detectLoginWall,
    fillFormFields
  };
})();
