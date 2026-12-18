import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export function findChrome() {
  const candidates = [
    process.env.OPENBACKLOT_CHROME,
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
  child.once('close', () => { fail(Error('本机画布已关闭')); resolveExit(); });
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

  function send(method, params = {}, { timeoutMs = 30000, useSession = true } = {}) {
    if (closed) return Promise.reject(closed);
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(Error('本机画布响应超时')); }, timeoutMs);
      pending.set(id, {
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); }
      });
      const payload = { id, method, params, ...(useSession && sessionId ? { sessionId } : {}) };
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

// Sandboxed, strictly offline headless Chrome page session for deterministic frame-by-frame HTML/CSS/JS rendering.
// Blocks all network and arbitrary file:// requests via CDP Fetch interception + --proxy-server=127.0.0.1:0.
// Keeps Chrome's OS sandbox enabled by default; set OPENBACKLOT_CHROME_NO_SANDBOX=1 only in restricted containers.
export async function pageSession(dir, { width, height, transparent = false, signal, chrome = findChrome() } = {}) {
  signal?.throwIfAborted();
  if (!chrome) throw Error('逐帧网页动效渲染需要本机 Chrome 或 Chromium');
  const openWith = async noSandbox => {
    let blockedRequests = [];
    let runtimeErrors = [];
    let consoleWarnings = [];
    let pipeRef = null;
    const userDataDir = path.join(dir, noSandbox ? 'page-ns' : 'page');
    const args = [
      '--headless=new', '--disable-gpu', ...(noSandbox ? ['--no-sandbox'] : []), '--disable-extensions',
      '--disable-background-networking', '--disable-sync', '--disable-translate', '--disable-crash-reporter',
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
      onEvent(method, params) {
        if (method === 'Fetch.requestPaused' && pipeRef) {
          const url = String(params?.request?.url ?? '');
          if (ALLOWED_SCHEMES.test(url)) {
            pipeRef.send('Fetch.continueRequest', { requestId: params.requestId }).catch(() => {});
          } else {
            if (blockedRequests.length < 30) blockedRequests.push(url.slice(0, 200));
            pipeRef.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
          }
        } else if (method === 'Runtime.exceptionThrown') {
          const details = params?.exceptionDetails;
          const text = details?.exception?.description || details?.text || '页面脚本异常';
          if (runtimeErrors.length < 20) runtimeErrors.push(String(text).slice(0, 300));
        } else if (method === 'Runtime.consoleAPICalled') {
          const type = params?.type;
          if (type === 'error' || type === 'warning') {
            const text = (params?.args || []).map(a => a.value ?? a.description ?? a.type ?? '').filter(Boolean).join(' ').slice(0, 300);
            if (!text) return;
            if (type === 'error' && runtimeErrors.length < 20) runtimeErrors.push(text);
            if (type === 'warning' && consoleWarnings.length < 20) consoleWarnings.push(text);
          }
        }
      }
    });
    pipeRef = pipe;

    try {
      const { targetId } = await pipe.send('Target.createTarget', { url: 'about:blank' }, { useSession: false });
      const { sessionId } = await pipe.send('Target.attachToTarget', { targetId, flatten: true }, { useSession: false });
      pipe.setSessionId(sessionId);

      await pipe.send('Page.enable');
      await pipe.send('Runtime.enable');
      await pipe.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
      await pipe.send('Emulation.setDeviceMetricsOverride', {
        width: Math.max(2, Math.round(width || 1080)),
        height: Math.max(2, Math.round(height || 1920)),
        deviceScaleFactor: 1,
        mobile: false
      });
      if (transparent) {
        await pipe.send('Emulation.setDefaultBackgroundColorOverride', {
          color: { r: 0, g: 0, b: 0, a: 0 }
        });
      }
      const { frameTree } = await pipe.send('Page.getFrameTree');
      const frameId = frameTree.frame.id;

      return {
        close: pipe.close,
        blockedRequests: () => [...blockedRequests],
        diagnostics: () => ({
          runtimeErrors: [...runtimeErrors],
          consoleWarnings: [...consoleWarnings],
          blockedRequests: [...blockedRequests]
        }),
        async setHtml(html) {
          blockedRequests = [];
          runtimeErrors = [];
          consoleWarnings = [];
          await pipe.send('Page.setDocumentContent', { frameId, html });
          await pipe.send('Runtime.evaluate', {
            expression: '(async()=>{try{if(document.fonts&&document.fonts.ready)await document.fonts.ready}catch{};await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return true})()',
            awaitPromise: true,
            returnByValue: true
          }, { timeoutMs: 30000 });
        },
        async evaluate(expression, { awaitPromise = false, timeoutMs = 30000 } = {}) {
          const res = await pipe.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, { timeoutMs });
          return res.result?.value;
        },
        async screenshot() {
          const { data } = await pipe.send('Page.captureScreenshot', { format: 'png', fromSurface: true }, { timeoutMs: 30000 });
          return Buffer.from(data, 'base64');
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
