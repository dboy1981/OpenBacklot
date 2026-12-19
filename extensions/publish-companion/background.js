// OpenBacklot Publish Companion — MV3 Background Service Worker.
// Strictly communicates only with loopback OpenBacklot (127.0.0.1 / localhost) using scoped single-pack tickets,
// streams media in 4 MiB chunks over a dedicated runtime port, and injects form-fill helpers only into tracked creator tabs.

const DEFAULT_SERVICE_URL = 'http://127.0.0.1:4870';
const CHUNK_BYTES = 4 * 1024 * 1024;
const JOBS_STORAGE_KEY = 'ob_active_publish_jobs';
const SERVICE_URL_KEY = 'ob_service_url';
const EXT_HEADER = { 'X-OpenBacklot-Extension': '1' };

const ALLOWED_CREATOR_HOSTS = new Set([
  'creator.douyin.com',
  'creator.xiaohongshu.com',
  'channels.weixin.qq.com',
  'member.bilibili.com',
  'cp.kuaishou.com',
  'www.tiktok.com',
  'studio.youtube.com',
  'www.instagram.com',
  'x.com'
]);

function normalizeLoopbackServiceUrl(raw) {
  const input = String(raw || DEFAULT_SERVICE_URL).trim().replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error('无效的本地服务地址，请填写 http://127.0.0.1:4870');
  }
  if (parsed.protocol !== 'http:') throw new Error('仅支持本机 http://127.0.0.1 或 http://localhost');
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error('安全限制：发布助手只允许连接本机 127.0.0.1 或 localhost');
  }
  return parsed.origin;
}

function isAllowedCreatorUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    return u.protocol === 'https:' && ALLOWED_CREATOR_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

async function getSavedServiceUrl() {
  try {
    const res = await chrome.storage.local.get(SERVICE_URL_KEY);
    return normalizeLoopbackServiceUrl(res[SERVICE_URL_KEY] || DEFAULT_SERVICE_URL);
  } catch {
    return DEFAULT_SERVICE_URL;
  }
}

async function loadJobs() {
  try {
    const res = await chrome.storage.session.get(JOBS_STORAGE_KEY);
    return (res && typeof res[JOBS_STORAGE_KEY] === 'object' && res[JOBS_STORAGE_KEY]) ? res[JOBS_STORAGE_KEY] : {};
  } catch {
    return {};
  }
}

async function saveJobs(jobs) {
  const now = Date.now();
  const pruned = {};
  for (const [tabId, job] of Object.entries(jobs || {})) {
    if (job && (!job.expiresAt || job.expiresAt > now)) {
      pruned[tabId] = job;
    }
  }
  await chrome.storage.session.set({ [JOBS_STORAGE_KEY]: pruned });
  return pruned;
}

function uint8ToBase64(bytes) {
  const step = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += step) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return btoa(parts.join(''));
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    cache: 'no-store',
    headers: { ...EXT_HEADER, ...(options.headers || {}) }
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch {}
  if (!res.ok) {
    throw new Error(data?.error?.message || `HTTP ${res.status}`);
  }
  return data;
}

async function reportStatusToService(job, patch) {
  if (!job?.serviceUrl || !job?.ticket) return null;
  try {
    const serviceUrl = normalizeLoopbackServiceUrl(job.serviceUrl);
    return await fetchJson(`${serviceUrl}/api/publish-bridge/${encodeURIComponent(job.ticket)}/status`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch)
    });
  } catch {
    return null;
  }
}

async function injectAndRun(tabId, job, { forceRetry = false } = {}) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.url || !isAllowedCreatorUrl(tab.url)) return;
  } catch {
    return;
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['platform-adapters.js', 'content-fill.js']
    });
  } catch (err) {
    await reportStatusToService(job, {
      status: 'error',
      statusNote: `无法注入页面脚本：${err?.message || '页面未就绪'}`
    });
    return;
  }

  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'OB_RUN_FILL',
      job,
      forceRetry: Boolean(forceRetry)
    });
  } catch {
    // Tab may have just navigated; tabs.onUpdated will re-trigger once loaded.
  }
}

async function startBridgeJob({ serviceUrl: rawServiceUrl, ticket, openTab = true, targetTabId = null }) {
  const serviceUrl = normalizeLoopbackServiceUrl(rawServiceUrl || (await getSavedServiceUrl()));
  await chrome.storage.local.set({ [SERVICE_URL_KEY]: serviceUrl });

  const meta = await fetchJson(`${serviceUrl}/api/publish-bridge/${encodeURIComponent(ticket)}/meta`);
  if (!isAllowedCreatorUrl(meta.creatorUrl)) {
    throw new Error(`不受支持的创作者后台域名：${meta.creatorUrl}`);
  }

  let tabId = targetTabId;
  if (tabId != null) {
    const tab = await chrome.tabs.get(tabId);
    const targetHost = new URL(meta.creatorUrl).hostname;
    let currentHost = '';
    try { currentHost = new URL(tab.url || '').hostname; } catch {}
    if (currentHost !== targetHost) {
      await chrome.tabs.update(tabId, { url: meta.creatorUrl, active: true });
    } else {
      await chrome.tabs.update(tabId, { active: true });
    }
  } else if (openTab) {
    const targetOrigin = new URL(meta.creatorUrl).origin;
    const existing = await chrome.tabs.query({ url: `${targetOrigin}/*` });
    const reusable = existing.find(t => t.id != null);
    if (reusable) {
      tabId = reusable.id;
      await chrome.tabs.update(tabId, { url: meta.creatorUrl, active: true });
      if (reusable.windowId != null) {
        await chrome.windows.update(reusable.windowId, { focused: true }).catch(() => {});
      }
    } else {
      const created = await chrome.tabs.create({ url: meta.creatorUrl, active: true });
      tabId = created.id;
    }
  }

  const job = {
    ticket,
    serviceUrl,
    tabId,
    projectId: meta.projectId,
    projectTitle: meta.projectTitle,
    packId: meta.packId,
    recordId: meta.recordId,
    platform: meta.platform,
    platformName: meta.platformName,
    creatorUrl: meta.creatorUrl,
    title: meta.title || '',
    body: meta.body || '',
    packedBody: meta.packedBody || '',
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    aiDisclosure: Boolean(meta.aiDisclosure),
    videoFilename: meta.videoFilename,
    videoSize: Number(meta.videoSize) || 0,
    hasCover: Boolean(meta.hasCover),
    coverFilename: meta.coverFilename || null,
    coverSize: Number(meta.coverSize) || 0,
    hasSubtitle: Boolean(meta.hasSubtitle),
    subtitleFilename: meta.subtitleFilename || null,
    formGuide: meta.formGuide || null,
    expiresAt: meta.expiresAt || (Date.now() + 15 * 60_000),
    videoInjected: false,
    autoVideoAttempted: false,
    autoFormFilled: false,
    coverInjected: false,
    subtitleInjected: false,
    paused: false,
    lastInjectedUrl: null,
    lastInjectedAt: 0,
    status: 'claimed',
    statusNote: `已打开 ${meta.platformName} 创作者后台，等待页面就绪…`,
    filledFields: [],
    missingFields: []
  };

  const jobs = await loadJobs();
  jobs[String(tabId)] = job;
  await saveJobs(jobs);
  await reportStatusToService(job, { status: 'claimed', statusNote: job.statusNote });

  if (tabId != null) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.status === 'complete' && isAllowedCreatorUrl(tab.url)) {
      await injectAndRun(tabId, job);
    }
  }
  return job;
}

// Re-inject into tracked creator tab ONLY when navigating after login or upload -> form transition.
// Never re-trigger if paused, uploading, already finished, errored, or duplicate-firing on the same URL.
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete') return;
  if (!tab?.url || !isAllowedCreatorUrl(tab.url)) return;
  const jobs = await loadJobs();
  const job = jobs[String(tabId)];
  if (!job) return;
  if (job.expiresAt && job.expiresAt <= Date.now()) {
    delete jobs[String(tabId)];
    await saveJobs(jobs);
    return;
  }
  if (job.paused || ['paused', 'uploading', 'ready_for_review', 'published', 'error'].includes(job.status)) {
    return;
  }
  if (job.autoFormFilled) return;
  const now = Date.now();
  if (job.lastInjectedUrl === tab.url && (now - (job.lastInjectedAt || 0)) < 6000) {
    return;
  }
  job.lastInjectedUrl = tab.url;
  job.lastInjectedAt = now;
  jobs[String(tabId)] = job;
  await saveJobs(jobs);
  await injectAndRun(tabId, job);
});

chrome.tabs.onRemoved.addListener(async tabId => {
  const jobs = await loadJobs();
  if (jobs[String(tabId)]) {
    delete jobs[String(tabId)];
    await saveJobs(jobs);
  }
});

// Stream large pack video/cover files in 4 MiB Range chunks over a dedicated Port to stay far below MV3's 64 MiB message cap.
// Aborts immediately if the content script pauses, stops, or disconnects the port.
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'ob-file-stream') return;
  let disconnected = false;
  let activeAbort = null;
  port.onDisconnect.addListener(() => {
    disconnected = true;
    try { activeAbort?.abort(); } catch {}
  });
  port.onMessage.addListener(async msg => {
    if (msg?.type !== 'FETCH_FILE' || disconnected) return;
    const { requestId, ticket, serviceUrl: rawServiceUrl, kind } = msg;
    if (!['video', 'cover', 'subtitle'].includes(kind)) {
      port.postMessage({ type: 'ERROR', requestId, message: '不支持的文件类型' });
      return;
    }
    const controller = new AbortController();
    activeAbort = controller;
    try {
      const serviceUrl = normalizeLoopbackServiceUrl(rawServiceUrl);
      const fileUrl = `${serviceUrl}/api/publish-bridge/${encodeURIComponent(ticket)}/file/${encodeURIComponent(kind)}`;
      const meta = await fetchJson(`${serviceUrl}/api/publish-bridge/${encodeURIComponent(ticket)}/meta`, { signal: controller.signal });
      if (disconnected) return;
      const total = kind === 'video' ? Number(meta.videoSize) : (kind === 'cover' ? Number(meta.coverSize) : 0);
      const filename = kind === 'video' ? meta.videoFilename : (kind === 'cover' ? meta.coverFilename : meta.subtitleFilename);

      if (!total || total <= CHUNK_BYTES) {
        const res = await fetch(fileUrl, { cache: 'no-store', headers: EXT_HEADER, signal: controller.signal });
        if (!res.ok) throw new Error(`读取本机文件失败（HTTP ${res.status}）`);
        const mime = res.headers.get('content-type') || (kind === 'video' ? 'video/mp4' : 'image/jpeg');
        const buf = new Uint8Array(await res.arrayBuffer());
        if (disconnected) return;
        port.postMessage({ type: 'CHUNK', requestId, offset: 0, loaded: buf.byteLength, total: buf.byteLength, base64: uint8ToBase64(buf) });
        port.postMessage({ type: 'DONE', requestId, filename: filename || (kind === 'video' ? 'video.mp4' : 'cover.jpg'), mime, total: buf.byteLength });
        return;
      }

      let offset = 0;
      let mime = kind === 'video' ? 'video/mp4' : 'image/jpeg';
      while (offset < total) {
        if (disconnected || controller.signal.aborted) return;
        const end = Math.min(total - 1, offset + CHUNK_BYTES - 1);
        const res = await fetch(fileUrl, {
          cache: 'no-store',
          headers: { ...EXT_HEADER, Range: `bytes=${offset}-${end}` },
          signal: controller.signal
        });
        if (!res.ok && res.status !== 206) throw new Error(`分块读取失败（HTTP ${res.status}）`);
        if (offset === 0) mime = res.headers.get('content-type') || mime;
        const buf = new Uint8Array(await res.arrayBuffer());
        if (disconnected || controller.signal.aborted) return;
        if (!buf.byteLength) break;
        offset += buf.byteLength;
        port.postMessage({ type: 'CHUNK', requestId, offset: offset - buf.byteLength, loaded: offset, total, base64: uint8ToBase64(buf) });
      }
      if (!disconnected && !controller.signal.aborted) {
        port.postMessage({ type: 'DONE', requestId, filename: filename || 'video.mp4', mime, total });
      }
    } catch (err) {
      if (disconnected || err?.name === 'AbortError') return;
      try {
        port.postMessage({ type: 'ERROR', requestId, message: err?.message || '读取发行包文件失败' });
      } catch {}
    } finally {
      if (activeAbort === controller) activeAbort = null;
    }
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    if (!msg || typeof msg !== 'object') return { ok: false, error: '无效消息' };

    if (msg.type === 'OB_START_JOB') {
      const job = await startBridgeJob({
        serviceUrl: msg.serviceUrl,
        ticket: msg.ticket,
        openTab: msg.openTab !== false,
        targetTabId: msg.targetTabId ?? null
      });
      return { ok: true, job };
    }

    if (msg.type === 'OB_JOB_PROGRESS') {
      const tabId = sender?.tab?.id ?? msg.tabId;
      if (tabId == null) return { ok: false };
      const jobs = await loadJobs();
      const job = jobs[String(tabId)];
      if (!job) return { ok: false };
      if (msg.videoInjected != null) job.videoInjected = Boolean(msg.videoInjected);
      if (msg.autoVideoAttempted != null) job.autoVideoAttempted = Boolean(msg.autoVideoAttempted);
      if (msg.autoFormFilled != null) job.autoFormFilled = Boolean(msg.autoFormFilled);
      if (msg.coverInjected != null) job.coverInjected = Boolean(msg.coverInjected);
      if (msg.subtitleInjected != null) job.subtitleInjected = Boolean(msg.subtitleInjected);
      if (msg.paused != null) job.paused = Boolean(msg.paused);
      if (msg.status) job.status = msg.status;
      if (msg.statusNote !== undefined) job.statusNote = msg.statusNote;
      if (Array.isArray(msg.filledFields)) job.filledFields = msg.filledFields;
      if (Array.isArray(msg.missingFields)) job.missingFields = msg.missingFields;
      jobs[String(tabId)] = job;
      await saveJobs(jobs);
      await reportStatusToService(job, {
        status: job.status,
        statusNote: job.statusNote,
        filledFields: job.filledFields,
        missingFields: job.missingFields
      });
      return { ok: true, job };
    }

    if (msg.type === 'OB_SET_PAUSED') {
      const tabId = sender?.tab?.id ?? msg.tabId;
      if (tabId == null) return { ok: false };
      const jobs = await loadJobs();
      const job = jobs[String(tabId)];
      if (!job) return { ok: false };
      job.paused = Boolean(msg.paused);
      job.status = job.paused ? 'paused' : (job.autoFormFilled ? 'ready_for_review' : 'claimed');
      job.statusNote = job.paused ? '用户已暂停自动注入与填表' : '已恢复，可点击「自动填表」或「注入视频」继续';
      jobs[String(tabId)] = job;
      await saveJobs(jobs);
      await reportStatusToService(job, { status: job.status, statusNote: job.statusNote });
      if (sender?.tab?.id == null) {
        chrome.tabs.sendMessage(Number(tabId), { type: 'OB_CONTROL', action: job.paused ? 'pause' : 'resume' }).catch(() => {});
      }
      return { ok: true, job };
    }

    if (msg.type === 'OB_CLEAR_JOB') {
      const tabId = sender?.tab?.id ?? msg.tabId;
      const jobs = await loadJobs();
      const job = tabId != null ? jobs[String(tabId)] : null;
      if (tabId != null && jobs[String(tabId)]) {
        delete jobs[String(tabId)];
        await saveJobs(jobs);
      }
      if (job && sender?.tab?.id == null && tabId != null) {
        chrome.tabs.sendMessage(Number(tabId), { type: 'OB_CONTROL', action: 'stop' }).catch(() => {});
      }
      if (job) {
        await reportStatusToService(job, { status: 'paused', statusNote: '用户已停止当前页面的自动填表任务' });
      }
      return { ok: true };
    }

    if (msg.type === 'OB_LIST_PENDING') {
      const serviceUrl = normalizeLoopbackServiceUrl(msg.serviceUrl || (await getSavedServiceUrl()));
      if (msg.serviceUrl) await chrome.storage.local.set({ [SERVICE_URL_KEY]: serviceUrl });
      const data = await fetchJson(`${serviceUrl}/api/publish-bridge/pending`);
      const jobs = await loadJobs();
      return { ok: true, serviceUrl, version: data.version, jobs: data.jobs || [], activeTabJobs: jobs };
    }

    if (msg.type === 'OB_GET_SERVICE_URL') {
      return { ok: true, serviceUrl: await getSavedServiceUrl() };
    }

    if (msg.type === 'OB_RECORD_PUBLISHED') {
      const serviceUrl = normalizeLoopbackServiceUrl(msg.serviceUrl || (await getSavedServiceUrl()));
      const res = await fetchJson(`${serviceUrl}/api/publish-bridge/${encodeURIComponent(msg.ticket)}/status`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'record_published',
          status: 'published',
          workUrl: String(msg.workUrl || '').trim(),
          statusNote: '用户已通过发布助手回填上线作品链接'
        })
      });
      return { ok: true, ...res };
    }

    return { ok: false, error: '未知消息类型' };
  })()
    .then(res => sendResponse(res))
    .catch(err => sendResponse({ ok: false, error: err?.message || String(err) }));
  return true;
});
