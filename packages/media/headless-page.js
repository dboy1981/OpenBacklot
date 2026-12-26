import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export function findChrome() {
  const candidates = [
    process.env.OPENBACKLOT_CHROME,
    process.env.OB_NANO_CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean);
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  return null;
}

const RETRYABLE_RM_CODES = new Set(['ENOTEMPTY', 'EBUSY', 'EPERM', 'EMFILE', 'ENFILE']);

export async function removeDirWithRetry(target, { retries = 12, delayMs = 80, rm = fs.promises.rm } = {}) {
  if (!target) return true;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      await rm(target, { recursive: true, force: true });
      return true;
    } catch (err) {
      if (!RETRYABLE_RM_CODES.has(err?.code) || attempt === retries) return false;
      await new Promise(resolve => setTimeout(resolve, delayMs * (attempt + 1)));
    }
  }
  return false;
}

function createPipeSession({ chrome, args, signal, onEvent, userDataDir }) {
  const child = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], signal });
  const pending = new Map();
  let buffer = '', seq = 0, sessionId = null, closed = null, closing = null;
  const fail = e => {
    if (closed) return;
    closed = e;
    for (const v of pending.values()) v.reject(e);
    pending.clear();
  };
  let resolveExit;
  const exit = new Promise(resolve => { resolveExit = resolve; });
  child.once('close', (exitCode, exitSignal) => {
    fail(Object.assign(Error('本机画布已关闭'), { code:'OB_CANVAS_CLOSED', exitCode, exitSignal }));
    resolveExit();
  });
  child.on('error', err => { fail(err); if (!child.pid) resolveExit(); });
  child.stdio[3].on('error', fail);
  child.stdio[4].on('error', fail).setEncoding('utf8').on('data', chunk => {
    const parts = (buffer + chunk).split('\0');
    buffer = parts.pop();
    for (const part of parts) {
      if (!part) continue;
      let msg;
      try { msg = JSON.parse(part); } catch { return fail(Error('本机画布返回无效数据')); }
      if (msg.id != null) {
        const item = pending.get(msg.id);
        if (!item) continue;
        pending.delete(msg.id);
        if (msg.error || msg.result?.exceptionDetails) {
          const desc = msg.result?.exceptionDetails?.exception?.description || msg.result?.exceptionDetails?.text || msg.error?.message || '页面执行失败';
          item.reject(Error(desc));
        } else {
          item.resolve(msg.result);
        }
      } else if (msg.method && onEvent) {
        onEvent(msg.method, msg.params, msg.sessionId);
      }
    }
  });

  function send(method, params = {}, { timeoutMs = 30000, useSession = true, sessionId: explicitSessionId } = {}) {
    if (closed) return Promise.reject(closed);
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(Error('本机画布响应超时')); }, timeoutMs);
      pending.set(id, {
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); }
      });
      const sid = explicitSessionId !== undefined ? explicitSessionId : (useSession ? sessionId : null);
      const payload = { id, method, params, ...(sid ? { sessionId: sid } : {}) };
      try {
        child.stdio[3].write(JSON.stringify(payload) + '\0');
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  }

  async function doClose() {
    if (child.pid && child.exitCode === null && !child.signalCode) {
      const canGraceful = !closed;
      if (canGraceful) {
        send('Browser.close', {}, { useSession: false, timeoutMs: 1500 }).catch(() => {});
      }
      let killTimer;
      const termTimer = setTimeout(() => {
        if (child.exitCode === null && !child.signalCode) {
          try { child.kill('SIGTERM'); } catch {}
          killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 2000);
        }
      }, canGraceful ? 1500 : 0);
      try {
        await exit;
      } finally {
        clearTimeout(termTimer);
        clearTimeout(killTimer);
      }
    } else {
      await exit;
    }
    if (userDataDir) {
      await removeDirWithRetry(userDataDir);
    }
  }

  function close() {
    return (closing ??= doClose());
  }

  return {
    send,
    close,
    setSessionId(id) { sessionId = id; }
  };
}

// A fresh, offline canvas owned by this job. Connect over inherited pipes only.
// Text enters as JSON data, never HTML. No desktop browser session is used.
export async function canvasSession(dir, signal, chrome = findChrome()) {
  signal?.throwIfAborted();
  if (!chrome) throw Error('文字渲染需要本机 Chrome 或 Chromium');
  const userDataDir = path.join(dir, 'canvas');
  const pipe = createPipeSession({
    chrome,
    args: [
      '--headless=new', '--disable-gpu', '--disable-extensions', '--disable-background-networking',
      '--disable-crash-reporter', '--no-first-run', '--no-default-browser-check',
      '--user-data-dir=' + userDataDir, '--remote-debugging-pipe', 'about:blank'
    ],
    signal,
    userDataDir
  });
  try {
    const { targetId } = await pipe.send('Target.createTarget', { url: 'about:blank' }, { useSession: false });
    const { sessionId } = await pipe.send('Target.attachToTarget', { targetId, flatten: true }, { useSession: false });
    pipe.setSessionId(sessionId);
    return {
      close: pipe.close,
      evaluate: async expression => (await pipe.send('Runtime.evaluate', { expression, returnByValue: true })).result.value
    };
  } catch (e) {
    await pipe.close();
    throw e;
  }
}

const ALLOWED_SCHEMES = /^(?:about:|data:|blob:)/i;
const SET_HTML_READY_EXPR = '(async()=>{try{if(document.fonts&&document.fonts.ready)await document.fonts.ready}catch{};await Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))),new Promise(r=>setTimeout(r,80))]);if(typeof window.__obWaitReady==="function"){return await window.__obWaitReady()}return {delayedHandles:[]}})()';

function dedupeCapped(lists, limit) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const item of list) {
      if (seen.has(item)) continue;
      seen.add(item);
      out.push(item);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

// Sandboxed, strictly offline headless Chrome multi-tab pool for deterministic frame-by-frame HTML/CSS/JS rendering.
// Multiplexes N CDP target sessions over a single inherited pipe and one Chrome process.
// Blocks all network and arbitrary file:// requests via CDP Fetch interception + --proxy-server=127.0.0.1:0.
// Keeps Chrome's OS sandbox enabled by default; set OPENBACKLOT_CHROME_NO_SANDBOX=1 only in restricted containers.
export async function pagePool(dir, { concurrency = 1, width, height, transparent = false, signal, chrome = findChrome() } = {}) {
  signal?.throwIfAborted();
  if (!chrome) throw Error('逐帧网页动效渲染需要本机 Chrome 或 Chromium');
  const count = Math.max(1, Math.min(8, Math.round(Number(concurrency) || 1)));
  const metrics = {
    width: Math.max(2, Math.round(width || 1080)),
    height: Math.max(2, Math.round(height || 1920)),
    deviceScaleFactor: 1,
    mobile: false
  };

  const openWith = async noSandbox => {
    const tabs = new Map();
    let pipeRef = null;
    const userDataDir = path.join(dir, noSandbox ? 'page-ns' : 'page');
    const args = [
      '--headless=new', '--disable-gpu', ...(noSandbox ? ['--no-sandbox'] : []), '--disable-extensions',
      '--disable-background-networking', '--disable-sync', '--disable-translate', '--disable-crash-reporter',
      '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
      '--hide-scrollbars', '--mute-audio',
      '--proxy-server=http://127.0.0.1:0',
      '--no-first-run', '--no-default-browser-check',
      '--user-data-dir=' + userDataDir,
      '--remote-debugging-pipe', 'about:blank'
    ];
    const pipe = createPipeSession({
      chrome,
      args,
      signal,
      userDataDir,
      onEvent(method, params, sid) {
        const tab = sid ? tabs.get(sid) : null;
        if (method === 'Fetch.requestPaused' && pipeRef) {
          const url = String(params?.request?.url ?? '');
          const opts = sid ? { sessionId: sid } : {};
          if (ALLOWED_SCHEMES.test(url)) {
            pipeRef.send('Fetch.continueRequest', { requestId: params.requestId }, opts).catch(() => {});
          } else {
            if (tab && tab.blockedRequests.length < 30) tab.blockedRequests.push(url.slice(0, 200));
            pipeRef.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'BlockedByClient' }, opts).catch(() => {});
          }
        } else if (method === 'Runtime.exceptionThrown' && tab) {
          const details = params?.exceptionDetails;
          const text = details?.exception?.description || details?.text || '页面脚本异常';
          if (tab.runtimeErrors.length < 20) tab.runtimeErrors.push(String(text).slice(0, 300));
        } else if (method === 'Runtime.consoleAPICalled' && tab) {
          const type = params?.type;
          if (type === 'error' || type === 'warning') {
            const text = (params?.args || []).map(a => a.value ?? a.description ?? a.type ?? '').filter(Boolean).join(' ').slice(0, 300);
            if (!text) return;
            if (type === 'error' && tab.runtimeErrors.length < 20) tab.runtimeErrors.push(text);
            if (type === 'warning' && tab.consoleWarnings.length < 20) tab.consoleWarnings.push(text);
          }
        }
      }
    });
    pipeRef = pipe;

    try {
      const pages = [];
      for (let i = 0; i < count; i++) {
        const { targetId } = await pipe.send('Target.createTarget', {
          url: 'about:blank',
          ...(i > 0 ? { newWindow: true } : {})
        }, { useSession: false });
        const { sessionId: sid } = await pipe.send('Target.attachToTarget', { targetId, flatten: true }, { useSession: false });
        const state = {
          blockedRequests: [],
          runtimeErrors: [],
          consoleWarnings: [],
          delayedHandles: []
        };
        tabs.set(sid, state);

        const sendTab = (method, params = {}, opts = {}) => pipe.send(method, params, { ...opts, sessionId: sid });
        await sendTab('Page.enable');
        await sendTab('Runtime.enable');
        await sendTab('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
        await sendTab('Emulation.setDeviceMetricsOverride', metrics);
        if (transparent) {
          await sendTab('Emulation.setDefaultBackgroundColorOverride', {
            color: { r: 0, g: 0, b: 0, a: 0 }
          });
        }
        const { frameTree } = await sendTab('Page.getFrameTree');
        const frameId = frameTree.frame.id;

        let inspector;
        pages.push({
          blockedRequests: () => [...state.blockedRequests],
          diagnostics: () => ({
            runtimeErrors: [...state.runtimeErrors],
            consoleWarnings: [...state.consoleWarnings],
            blockedRequests: [...state.blockedRequests],
            ...(state.delayedHandles.length ? { delayedHandles: [...state.delayedHandles] } : {})
          }),
          async setHtml(html) {
            inspector = null;
            state.blockedRequests = [];
            state.runtimeErrors = [];
            state.consoleWarnings = [];
            state.delayedHandles = [];
            await sendTab('Page.setDocumentContent', { frameId, html });
            const ready = await sendTab('Runtime.evaluate', {
              expression: SET_HTML_READY_EXPR,
              awaitPromise: true,
              returnByValue: true
            }, { timeoutMs: 30000 });
            const delayed = ready?.result?.value?.delayedHandles;
            if (Array.isArray(delayed) && delayed.length) {
              state.delayedHandles = delayed.slice(0, 20).map(s => String(s).slice(0, 200));
            }
          },
          async evaluate(expression, { awaitPromise = false, timeoutMs = 30000 } = {}) {
            const res = await sendTab('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, { timeoutMs });
            return res.result?.value;
          },
          // Keep measurements independent of globals and prototypes supplied by custom HTML.
          async inspect(expression) {
            inspector ??= (await sendTab('Page.createIsolatedWorld', { frameId, worldName: 'ob-inspector' })).executionContextId;
            const res = await sendTab('Runtime.evaluate', { expression, contextId: inspector, awaitPromise: true, returnByValue: true });
            return res.result?.value;
          },
          async screenshot({ format = 'png', quality, scale = 1 } = {}) {
            const fmt = format === 'jpeg' ? 'jpeg' : 'png';
            const params = { format: fmt, fromSurface: true, ...(fmt === 'png' ? { optimizeForSpeed: true } : {}) };
            if (scale !== 1) params.clip = { x: 0, y: 0, width: metrics.width, height: metrics.height, scale };
            if (fmt === 'jpeg') params.quality = Math.max(1, Math.min(100, Math.round(Number(quality) || 95)));
            const { data } = await sendTab('Page.captureScreenshot', params, { timeoutMs: 30000 });
            return Buffer.from(data, 'base64');
          }
        });
      }

      const tabList = [...tabs.values()];
      return {
        pages,
        concurrency: pages.length,
        close: pipe.close,
        blockedRequests: () => dedupeCapped(tabList.map(t => t.blockedRequests), 30),
        diagnostics: () => {
          const delayedHandles = dedupeCapped(tabList.map(t => t.delayedHandles), 20);
          return {
            runtimeErrors: dedupeCapped(tabList.map(t => t.runtimeErrors), 20),
            consoleWarnings: dedupeCapped(tabList.map(t => t.consoleWarnings), 20),
            blockedRequests: dedupeCapped(tabList.map(t => t.blockedRequests), 30),
            ...(delayedHandles.length ? { delayedHandles } : {})
          };
        }
      };
    } catch (e) {
      await pipe.close();
      throw e;
    }
  };

  const forceNoSandbox = process.env.OPENBACKLOT_CHROME_NO_SANDBOX === '1';
  try {
    return await openWith(forceNoSandbox);
  } catch (e) {
    if (!forceNoSandbox && process.platform === 'linux' && !signal?.aborted) {
      return openWith(true);
    }
    throw e;
  }
}

// Sandboxed, strictly offline single-tab headless Chrome page session.
export async function pageSession(dir, options = {}) {
  const pool = await pagePool(dir, { ...options, concurrency: 1 });
  const page = pool.pages[0];
  return {
    ...page,
    close: pool.close
  };
}

// Safely remove a temporary directory that held a headless Chrome --user-data-dir.
// Helper subprocesses (crashpad/utility) can flush files for tens of milliseconds after the main
// browser exits, which otherwise throws ENOTEMPTY inside finally blocks and masks completed renders.
export function cleanupTempDir(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  } catch {
    const retry = setTimeout(() => {
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 }); } catch {}
    }, 300);
    retry.unref?.();
  }
}
