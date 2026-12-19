// OpenBacklot Publish Companion — On-demand Creator Studio Form Filler & Shadow-DOM HUD.
// Streams video/cover chunks from the background worker, injects into file inputs, fills title/body/tags/AI disclosure,
// supports instant Pause/Resume & Hard Stop, enforces single-attempt auto-upload (no infinite loops),
// and HARD STOPS before any final Publish button.

(() => {
  if (globalThis.__OB_CONTENT_FILL_INSTALLED__) return;
  globalThis.__OB_CONTENT_FILL_INSTALLED__ = true;

  const A = globalThis.__OB_PUBLISH_ADAPTERS__;
  let currentJob = null;
  let running = false;
  let paused = false;
  let stopped = false;
  let runEpoch = 0;
  let activePort = null;
  let hud = null;
  let formWatchTimer = null;

  function base64ToUint8(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function isAborted(epoch) {
    return stopped || paused || epoch !== runEpoch;
  }

  function abortInFlight() {
    runEpoch++;
    if (formWatchTimer) {
      clearInterval(formWatchTimer);
      formWatchTimer = null;
    }
    if (activePort) {
      try { activePort.disconnect(); } catch {}
      activePort = null;
    }
  }

  function sleepCancellable(ms, epoch) {
    return new Promise(resolve => {
      const timer = setTimeout(resolve, ms);
      const check = setInterval(() => {
        if (isAborted(epoch)) {
          clearTimeout(timer);
          clearInterval(check);
          resolve();
        }
      }, 120);
      setTimeout(() => clearInterval(check), ms + 20);
    });
  }

  function fetchFileFromBackground(job, kind, epoch, onProgress) {
    return new Promise((resolve, reject) => {
      if (isAborted(epoch)) return reject(Object.assign(new Error('已暂停'), { aborted: true }));
      const requestId = `${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const port = chrome.runtime.connect({ name: 'ob-file-stream' });
      activePort = port;
      const parts = [];
      let settled = false;

      const finish = (err, file) => {
        if (settled) return;
        settled = true;
        if (activePort === port) activePort = null;
        try { port.disconnect(); } catch {}
        if (err) reject(err);
        else resolve(file);
      };

      port.onMessage.addListener(msg => {
        if (!msg || msg.requestId !== requestId) return;
        if (isAborted(epoch)) {
          parts.length = 0;
          finish(Object.assign(new Error('已暂停读取'), { aborted: true }));
          return;
        }
        if (msg.type === 'CHUNK') {
          parts.push(base64ToUint8(msg.base64));
          const pct = msg.total > 0 ? Math.min(100, Math.round((msg.loaded / msg.total) * 100)) : 100;
          onProgress?.(pct, msg.loaded, msg.total);
        } else if (msg.type === 'DONE') {
          const blob = new Blob(parts, { type: msg.mime || 'application/octet-stream' });
          const file = new File([blob], msg.filename || (kind === 'video' ? 'video.mp4' : 'cover.jpg'), {
            type: msg.mime || 'application/octet-stream',
            lastModified: Date.now()
          });
          parts.length = 0;
          finish(null, file);
        } else if (msg.type === 'ERROR') {
          parts.length = 0;
          finish(new Error(msg.message || '读取发行包文件失败'));
        }
      });

      port.onDisconnect.addListener(() => {
        parts.length = 0;
        if (!settled) {
          finish(
            isAborted(epoch)
              ? Object.assign(new Error('已暂停读取'), { aborted: true })
              : new Error('与发布助手后台连接中断，可手动点按钮重试')
          );
        }
      });

      port.postMessage({
        type: 'FETCH_FILE',
        requestId,
        ticket: job.ticket,
        serviceUrl: job.serviceUrl,
        kind
      });
    });
  }

  function reportProgress(patch) {
    if (!currentJob) return;
    Object.assign(currentJob, patch);
    chrome.runtime.sendMessage({ type: 'OB_JOB_PROGRESS', ...patch }).catch(() => {});
  }

  function pauseWorkflow(fromBg = false) {
    paused = true;
    abortInFlight();
    running = false;
    const ui = ensureHud();
    ui.setPaused(true);
    ui.set(null, '已暂停', 'warn', '已暂停自动注入与填表。需要继续时点「继续」或下方手动按钮，点「停止」可彻底结束本页任务。');
    if (!fromBg) {
      chrome.runtime.sendMessage({ type: 'OB_SET_PAUSED', paused: true }).catch(() => {});
    }
  }

  function resumeWorkflow(fromBg = false) {
    paused = false;
    stopped = false;
    const ui = ensureHud();
    ui.setPaused(false);
    ui.set(null, '已恢复', '', '已恢复就绪，请点「自动填表」或「注入视频」按需操作（不会自动循环重试）。');
    if (!fromBg) {
      chrome.runtime.sendMessage({ type: 'OB_SET_PAUSED', paused: false }).catch(() => {});
    }
  }

  function stopAndDetach(fromBg = false) {
    stopped = true;
    paused = true;
    abortInFlight();
    running = false;
    if (hud?.host) hud.host.remove();
    hud = null;
    currentJob = null;
    if (!fromBg) {
      chrome.runtime.sendMessage({ type: 'OB_CLEAR_JOB' }).catch(() => {});
    }
  }

  function ensureHud() {
    if (hud && document.documentElement.contains(hud.host)) return hud;
    const host = document.createElement('div');
    host.id = 'ob-publish-companion-hud';
    // Dock bottom-left above platform footer bars so bottom-right Next/Publish buttons are never blocked.
    host.style.cssText = 'position:fixed;left:18px;bottom:72px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;max-width:calc(100vw - 36px);';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        .box{width:min(344px, calc(100vw - 36px));background:#14171f;color:#eef2f8;border:1px solid #2b3242;border-radius:12px;box-shadow:0 16px 40px rgba(0,0,0,.45);padding:10px 12px;font-size:12px;line-height:1.45;box-sizing:border-box}
        .box.collapsed{width:auto;padding:7px 11px;border-radius:999px}
        .box.collapsed .body{display:none}
        .head{display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:move;user-select:none}
        .head-left{display:flex;align-items:center;gap:6px;min-width:0}
        .head-right{display:flex;align-items:center;gap:5px;flex-shrink:0}
        .grip{color:#64748b;font-size:12px;letter-spacing:-1px}
        .title{font-weight:700;font-size:12px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .badge{display:inline-block;padding:2px 7px;border-radius:999px;font-size:11px;background:#23314f;color:#93c5fd;white-space:nowrap}
        .badge.ok{background:#123728;color:#6ee7b7}
        .badge.warn{background:#3b2d12;color:#fcd34d}
        .icon-btn{cursor:pointer;border:1px solid #354056;background:#1d2331;color:#cbd5e1;border-radius:6px;padding:1px 6px;font-size:11px;line-height:1.4}
        .icon-btn:hover{background:#283044;color:#fff}
        .status{margin:8px 0 6px;color:#cbd5e1}
        .bar{height:5px;border-radius:99px;background:#252c3b;overflow:hidden;margin:6px 0;display:none}
        .bar>i{display:block;height:100%;width:0;background:#38bdf8;transition:width .18s ease}
        .chips{display:flex;flex-wrap:wrap;gap:4px;margin:6px 0}
        .chip{padding:2px 6px;border-radius:6px;font-size:11px;background:#1e2432;color:#cbd5e1}
        .chip.ok{background:#123728;color:#6ee7b7}
        .chip.warn{background:#3b2d12;color:#fcd34d}
        .actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
        button{cursor:pointer;border:1px solid #354056;background:#1d2331;color:#eef2f8;border-radius:7px;padding:4px 9px;font-size:11px}
        button:hover{background:#283044}
        button.primary{background:#2563eb;border-color:#2563eb;color:#fff}
        button.primary:hover{background:#1d4ed8}
        button.warn{background:#3b2d12;border-color:#785a1c;color:#fde68a}
        button.warn:hover{background:#4d3b17}
        button.danger{background:#3f1820;border-color:#7f1d1d;color:#fecaca}
        button.danger:hover{background:#55202b}
        .guard{margin-top:8px;padding-top:7px;border-top:1px solid #242b3a;color:#94a3b8;font-size:11px}
      </style>
      <div class="box" id="ob-box">
        <div class="head" id="ob-head" title="按住可拖动位置">
          <div class="head-left">
            <span class="grip">⋮⋮</span>
            <span class="title" id="ob-title">OB 发布助手</span>
          </div>
          <div class="head-right">
            <span class="badge" id="ob-badge">准备中</span>
            <button type="button" class="icon-btn" id="btn-pause-top" title="暂停/继续">⏸</button>
            <button type="button" class="icon-btn" id="btn-collapse" title="收起/展开">—</button>
            <button type="button" class="icon-btn" id="btn-stop-top" title="停止并关闭本页任务">×</button>
          </div>
        </div>
        <div class="body">
          <div class="status" id="ob-status">正在连接本机发行包…</div>
          <div class="bar" id="ob-bar"><i id="ob-bar-fill"></i></div>
          <div class="chips" id="ob-chips"></div>
          <div class="actions" id="ob-actions">
            <button type="button" class="primary" id="btn-refill">自动填表</button>
            <button type="button" id="btn-video">注入视频</button>
            <button type="button" id="btn-cover">注入封面</button>
            <button type="button" id="btn-subtitle">注入字幕</button>
            <button type="button" class="warn" id="btn-pause">暂停</button>
            <button type="button" class="danger" id="btn-stop">停止</button>
            <button type="button" id="btn-copy-title">复制标题</button>
            <button type="button" id="btn-copy-body">复制正文</button>
          </div>
          <div class="guard">安全停止点：OB 不会自动点击最终发布，请复核画面与文案后亲手发布。</div>
        </div>
      </div>
    `;
    document.documentElement.appendChild(host);

    const $ = id => shadow.getElementById(id);

    // Drag-to-move HUD by header bar, clamped strictly inside viewport.
    let drag = null;
    const headEl = $('ob-head');
    headEl.addEventListener('pointerdown', e => {
      if (e.target.closest?.('button')) return;
      const rect = host.getBoundingClientRect();
      drag = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
      headEl.setPointerCapture?.(e.pointerId);
    });
    headEl.addEventListener('pointermove', e => {
      if (!drag) return;
      const rect = host.getBoundingClientRect();
      const maxX = Math.max(8, window.innerWidth - rect.width - 8);
      const maxY = Math.max(8, window.innerHeight - rect.height - 8);
      const x = Math.min(maxX, Math.max(8, e.clientX - drag.dx));
      const y = Math.min(maxY, Math.max(8, e.clientY - drag.dy));
      host.style.left = `${Math.round(x)}px`;
      host.style.top = `${Math.round(y)}px`;
      host.style.right = 'auto';
      host.style.bottom = 'auto';
    });
    const endDrag = () => { drag = null; };
    headEl.addEventListener('pointerup', endDrag);
    headEl.addEventListener('pointercancel', endDrag);

    $('btn-collapse').addEventListener('click', () => {
      const box = $('ob-box');
      const collapsed = box.classList.toggle('collapsed');
      $('btn-collapse').textContent = collapsed ? '+' : '—';
    });

    const togglePause = () => {
      if (paused) resumeWorkflow(false);
      else pauseWorkflow(false);
    };
    $('btn-pause').addEventListener('click', togglePause);
    $('btn-pause-top').addEventListener('click', togglePause);
    $('btn-stop').addEventListener('click', () => stopAndDetach(false));
    $('btn-stop-top').addEventListener('click', () => stopAndDetach(false));

    hud = {
      host,
      setPaused(isPaused) {
        $('btn-pause').textContent = isPaused ? '继续' : '暂停';
        $('btn-pause-top').textContent = isPaused ? '▶' : '⏸';
      },
      set(title, badgeText, badgeTone, statusText, { progress = null, filled = [], missing = [] } = {}) {
        if (title) $('ob-title').textContent = title;
        $('ob-badge').textContent = badgeText;
        $('ob-badge').className = 'badge' + (badgeTone ? ' ' + badgeTone : '');
        $('ob-status').textContent = statusText;
        const bar = $('ob-bar');
        if (progress != null) {
          bar.style.display = 'block';
          $('ob-bar-fill').style.width = `${Math.max(0, Math.min(100, progress))}%`;
        } else {
          bar.style.display = 'none';
        }
        const chips = $('ob-chips');
        chips.innerHTML = '';
        for (const f of filled) {
          const s = document.createElement('span');
          s.className = 'chip ok';
          s.textContent = '✓ ' + f;
          chips.appendChild(s);
        }
        for (const m of missing) {
          const s = document.createElement('span');
          s.className = 'chip warn';
          s.textContent = '• ' + m;
          chips.appendChild(s);
        }
      }
    };

    $('btn-refill').addEventListener('click', () => {
      if (paused) resumeWorkflow(false);
      runFormFillOnly();
    });
    $('btn-video').addEventListener('click', () => {
      if (paused) resumeWorkflow(false);
      injectMedia('video', true);
    });
    $('btn-cover').addEventListener('click', () => {
      if (paused) resumeWorkflow(false);
      injectMedia('cover', true);
    });
    $('btn-subtitle').addEventListener('click', () => {
      if (paused) resumeWorkflow(false);
      injectMedia('subtitle', true);
    });
    $('btn-copy-title').addEventListener('click', () => copyHelper(currentJob?.title || '', $('btn-copy-title'), '已复制'));
    $('btn-copy-body').addEventListener('click', () => copyHelper(currentJob?.packedBody || currentJob?.body || '', $('btn-copy-body'), '已复制'));
    return hud;
  }

  async function copyHelper(text, btn, okText) {
    try {
      await navigator.clipboard.writeText(text);
      const prev = btn.textContent;
      btn.textContent = okText;
      setTimeout(() => { btn.textContent = prev; }, 1200);
    } catch {}
  }

  async function ensureUploadWidgetReady(adapter, kind, epoch) {
    const selectors = kind === 'video' ? adapter.videoInputSelectors : adapter.coverInputSelectors;
    let inputEl = A.findFileInput(kind, selectors, document);
    if (inputEl || kind !== 'video' || !adapter.openUploadModal) return inputEl;

    const ui = ensureHud();
    ui.set(null, '打开上传窗口', '', '正在自动点击「上传视频」以弹出上传窗口…');
    const triggerRes = adapter.openUploadModal(document);
    if (triggerRes === 'opened_menu') {
      await sleepCancellable(450, epoch);
      if (isAborted(epoch)) return null;
      adapter.openUploadModal(document);
    }
    for (let i = 0; i < 10; i++) {
      await sleepCancellable(450, epoch);
      if (isAborted(epoch)) return null;
      inputEl = A.findFileInput(kind, selectors, document);
      if (inputEl) return inputEl;
    }
    return null;
  }

  async function injectMedia(kind, manual = false) {
    if (!currentJob) return false;
    if (!manual && (paused || stopped)) return false;
    const epoch = ++runEpoch;
    const adapter = A.getAdapter(currentJob.platform);
    const ui = ensureHud();
    if (kind === 'cover' && !currentJob.hasCover) {
      ui.set(null, '无封面图', 'warn', '当前发行包未包含封面图，可直接在创作者后台挑选视频帧。');
      return false;
    }
    if (kind === 'subtitle' && !currentJob.hasSubtitle) {
      ui.set(null, '无字幕文件', 'warn', '当前发行包未包含 SRT 字幕文件。');
      return false;
    }

    const selectors = kind === 'video'
      ? adapter.videoInputSelectors
      : (kind === 'subtitle' ? (adapter.subtitleInputSelectors || ['input[type="file"][accept*="srt" i]']) : adapter.coverInputSelectors);
    let inputEl = A.findFileInput(kind, selectors, document);
    if (!inputEl && kind === 'video') {
      inputEl = await ensureUploadWidgetReady(adapter, 'video', epoch);
    }
    if (isAborted(epoch)) return false;

    const dropZone = !inputEl && kind === 'video' && adapter.dropZoneSelectors?.length
      ? A.findFirstVisible(adapter.dropZoneSelectors, document)
      : null;
    if (!inputEl && !dropZone) {
      if (manual) {
        ui.set(
          null,
          kind === 'cover' ? '等待封面弹窗' : (kind === 'subtitle' ? '等待字幕弹窗' : '未找到上传框'),
          'warn',
          kind === 'cover'
            ? '请先在页面点击「上传封面 / 上传文件」打开上传控件，再点一次「注入封面」。'
            : kind === 'subtitle'
              ? '请先在页面打开字幕上传弹窗（如 X 的 Edit → Upload subtitles），再点一次「注入字幕」。'
              : '当前页未检测到视频上传控件，请先进入上传页后再点「注入视频」。'
        );
      }
      return false;
    }

    const label = kind === 'video' ? '视频' : (kind === 'subtitle' ? '字幕' : '封面');
    // Lock single auto-attempt BEFORE streaming so SPA navigations can never trigger a duplicate upload loop.
    if (kind === 'video') {
      reportProgress({ autoVideoAttempted: true, status: 'uploading', statusNote: '正在从本机注入视频…' });
    } else {
      reportProgress({ status: 'uploading', statusNote: `正在从本机注入${label}…` });
    }
    ui.set(null, `注入${label}中`, '', `正在从本机 OB 发行包流式读取${label}…`, { progress: 5 });

    try {
      const file = await fetchFileFromBackground(currentJob, kind, epoch, pct => {
        if (!isAborted(epoch)) {
          ui.set(null, `注入${label} ${pct}%`, '', `正在读取本机${label}（${pct}%）…`, { progress: pct });
        }
      });
      if (isAborted(epoch)) return false;
      const ok = inputEl ? A.attachFileToInput(inputEl, file) : A.dropFileOnZone(dropZone, file);
      if (!ok) throw new Error('页面未接受文件注入，可手动拖入发行包文件');
      if (kind === 'video') {
        reportProgress({ videoInjected: true, autoVideoAttempted: true, status: 'uploading', statusNote: '视频已注入上传框，等待表单页面展开…' });
        ui.set(null, '视频已注入', 'ok', '视频已注入上传框！等待页面切入表单后自动填写标题、正文话题与 AI 声明…', { filled: ['视频'] });
        scheduleFormFillWatcher(epoch);
      } else if (kind === 'subtitle') {
        const nextFilled = [...new Set([...(currentJob.filledFields || []), '字幕'])];
        reportProgress({ subtitleInjected: true, filledFields: nextFilled, status: 'ready_for_review', statusNote: 'SRT 字幕已注入。' });
        ui.set(null, '字幕已注入', 'ok', 'SRT 字幕已注入，请在弹窗点击 Save 保存后复核正文再亲手发布。', { filled: nextFilled, missing: currentJob.missingFields || [] });
      } else {
        const nextFilled = [...new Set([...(currentJob.filledFields || []), '封面'])];
        const nextMissing = (currentJob.missingFields || []).filter(m => !m.includes('封面'));
        reportProgress({ coverInjected: true, filledFields: nextFilled, missingFields: nextMissing, status: 'ready_for_review', statusNote: '封面图已注入。' });
        ui.set(null, '封面已注入', 'ok', '封面图已注入，请检查裁剪效果后亲手点击发布。', { filled: nextFilled, missing: nextMissing });
      }
      return true;
    } catch (err) {
      if (err?.aborted || isAborted(epoch)) return false;
      ui.set(null, `注入${label}失败`, 'warn', `${err?.message || `注入${label}失败`}（已停止自动重试，可点按钮手动重试或拖入文件）。`);
      reportProgress({ status: 'error', statusNote: err?.message || `注入${label}失败` });
      return false;
    }
  }

  async function runFormFillOnly() {
    if (!currentJob || paused || stopped) return false;
    const epoch = runEpoch;
    const adapter = A.getAdapter(currentJob.platform);
    const ui = ensureHud();

    if (adapter.expandAdvancedSection?.(document)) {
      await sleepCancellable(450, epoch);
      if (isAborted(epoch)) return false;
    }

    const { filled, missing } = A.fillFormFields(adapter, currentJob, document);
    if (!filled.length) {
      ui.set(null, '等待表单', 'warn', '当前页尚未检测到标题或正文输入框；等待视频上传展开表单后将自动填写，或手动点击「自动填表」。');
      return false;
    }

    const allFilled = [...new Set([...(currentJob.videoInjected ? ['视频'] : []), ...filled])];
    const allMissing = [...missing];

    // Opportunistically attach cover if a cover file input is already present on the form.
    if (currentJob.hasCover && !currentJob.coverInjected) {
      const coverInput = A.findFileInput('cover', adapter.coverInputSelectors, document);
      if (coverInput) {
        const okCover = await injectMedia('cover', false);
        if (okCover) allFilled.push('封面');
        else allMissing.push('封面（点页面上传封面后再点「注入封面」）');
      } else {
        allMissing.push('封面（点页面上传封面后再点「注入封面」）');
      }
    } else if (currentJob.coverInjected) {
      allFilled.push('封面');
    }

    const dedupFilled = [...new Set(allFilled)];
    const dedupMissing = [...new Set(allMissing)];
    const note = `表单已自动填写完成，请核对画面与文案后亲手点击「${adapter.neverClick || '发布'}」。`;
    reportProgress({
      autoFormFilled: true,
      status: 'ready_for_review',
      statusNote: note,
      filledFields: dedupFilled,
      missingFields: dedupMissing
    });
    ui.set(
      `OB 发布助手 · ${currentJob.platformName}`,
      '已填好 · 待复核',
      'ok',
      note,
      { filled: dedupFilled, missing: dedupMissing }
    );
    return true;
  }

  function scheduleFormFillWatcher(epoch) {
    if (formWatchTimer) clearInterval(formWatchTimer);
    let attempts = 0;
    formWatchTimer = setInterval(async () => {
      attempts++;
      if (!currentJob || isAborted(epoch) || currentJob.autoFormFilled || attempts > 35) {
        clearInterval(formWatchTimer);
        formWatchTimer = null;
        return;
      }
      const adapter = A.getAdapter(currentJob.platform);
      const hasForm = A.findFirstVisible([...(adapter.titleSelectors || []), ...(adapter.bodySelectors || [])], document);
      if (hasForm) {
        clearInterval(formWatchTimer);
        formWatchTimer = null;
        await runFormFillOnly();
      }
    }, 1200);
  }

  async function runWorkflow(job, forceRetry = false) {
    if (running && !forceRetry) return;
    if (stopped && !forceRetry) return;
    running = true;
    stopped = false;
    currentJob = { ...job };
    paused = Boolean(job.paused);
    const epoch = ++runEpoch;
    const adapter = A.getAdapter(job.platform);
    const ui = ensureHud();
    ui.setPaused(paused);
    ui.set(`OB 发布助手 · ${job.platformName}`, paused ? '已暂停' : '已接管', paused ? 'warn' : '', paused ? '当前任务处于暂停状态，点「继续」或下方按钮按需操作。' : '正在检查创作者后台页面状态…');

    if (paused) {
      running = false;
      return;
    }

    try {
      if (A.detectLoginWall(location.href, document)) {
        ui.set(null, '请先登录', 'warn', '检测到当前页面需要登录或验证，请先在当前页亲手完成登录；登录后助手会自动继续上传并填表。');
        reportProgress({ status: 'claimed', statusNote: '等待用户在创作者后台完成登录…' });
        return;
      }

      if (adapter.isHomeRedirect?.(location.href) && adapter.uploadUrl && location.href !== adapter.uploadUrl) {
        ui.set(null, '跳转上传页', '', '登录成功，正在自动跳转到视频上传页…');
        location.href = adapter.uploadUrl;
        return;
      }

      adapter.ensureVideoTab?.(document);

      // Step 1: If form is already open and we already attempted/injected video, just fill form once and stop.
      const formAlreadyOpen = A.findFirstVisible([...(adapter.titleSelectors || []), ...(adapter.bodySelectors || [])], document);
      if ((currentJob.videoInjected || currentJob.autoVideoAttempted) && formAlreadyOpen) {
        if (!currentJob.autoFormFilled || forceRetry) await runFormFillOnly();
        return;
      }

      // Step 2: Single-attempt automatic video injection (ONLY wait for DOM input, NEVER retry streaming in a loop).
      if (!currentJob.videoInjected && (!currentJob.autoVideoAttempted || forceRetry)) {
        let inputReady = A.findFileInput('video', adapter.videoInputSelectors, document);
        if (!inputReady && adapter.openUploadModal) {
          inputReady = await ensureUploadWidgetReady(adapter, 'video', epoch);
        }
        for (let i = 0; i < 5 && !inputReady && !isAborted(epoch); i++) {
          await sleepCancellable(700, epoch);
          adapter.ensureVideoTab?.(document);
          inputReady = A.findFileInput('video', adapter.videoInputSelectors, document);
        }
        if (isAborted(epoch)) return;

        if (inputReady) {
          const ok = await injectMedia('video', false);
          if (!ok || isAborted(epoch)) return;
        } else if (!formAlreadyOpen) {
          ui.set(null, '等待上传页', 'warn', '暂未检测到视频上传框，请进入「发布视频」页后点击下方「注入视频」，或手动拖入视频后点击「自动填表」。');
          return;
        }
      }

      if (isAborted(epoch)) return;

      // Step 3: Fill form now if visible, otherwise watch for SPA form transition.
      const formNow = A.findFirstVisible([...(adapter.titleSelectors || []), ...(adapter.bodySelectors || [])], document);
      if (formNow) {
        if (!currentJob.autoFormFilled || forceRetry) await runFormFillOnly();
      } else if (currentJob.videoInjected) {
        scheduleFormFillWatcher(epoch);
      }
    } finally {
      running = false;
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'OB_CONTROL') {
      if (msg.action === 'pause') pauseWorkflow(true);
      else if (msg.action === 'resume') resumeWorkflow(true);
      else if (msg.action === 'stop') stopAndDetach(true);
      sendResponse({ ok: true });
      return false;
    }
    if (msg?.type === 'OB_RUN_FILL' && msg.job) {
      runWorkflow(msg.job, Boolean(msg.forceRetry))
        .then(() => sendResponse({ ok: true }))
        .catch(err => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    return false;
  });
})();
