// Cindy owns the connection. Model choices live in the OpenBacklot workbench.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, props) {
    var node = document.createElement(tag);
    Object.assign(node, props || {});
    for (var i = 2; i < arguments.length; i++) if (arguments[i] != null) node.append(arguments[i]);
    return node;
  };
  var svgEl = function (tag, attrs) {
    var node = document.createElementNS ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k)) {
          if (node.setAttribute) node.setAttribute(k, String(attrs[k]));
          else node[k] = String(attrs[k]);
        }
      }
    }
    return node;
  };

  var T = {
    'zh-CN': {
      title: '控制台连接', connecting: '连接中…', connected: '已连接', offline: '未连接', refresh: '刷新',
      intro: '模型已按可用工具自动选择。可在控制台「Agent 与媒体工具」调整，或直接告诉 Agent，例如“把默认配音改成本机系统语音”。',
      catalogFail: '读取 Cindy 模型目录失败：', saveFail: '保存失败：', loadFail: '无法连接 OpenBacklot 本机服务：',
      openFail: '打开控制台失败：', qrFail: '生成扫码链接失败：', revokeFail: '注销设备失败：',
      workbenchTitle: '本机控制台与登录设备',
      openWorkbench: '打开本机控制台',
      openingWorkbench: '正在打开…',
      openedWorkbench: function (d) { return '已在浏览器中打开；登录一次后 ' + d + ' 天内可直接访问本机地址。'; },
      localHint: function (u, d) { return '本机地址：' + u + '（登录一次后 ' + d + ' 天内免重复验证，重启服务不掉线）'; },
      sessionsActive: function (n, d) { return '当前已登录 ' + n + ' 台设备（含手机，有效期 ' + d + ' 天）'; },
      sessionsNone: function (d) { return '暂无已登录设备（登录后 ' + d + ' 天内有效）'; },
      revokeAll: '注销全部设备',
      revokingAll: '注销中…',
      revokedDone: function (n) { return n > 0 ? '已注销 ' + n + ' 台设备的登录态。' : '已清理全部登录态。'; },
      lanTitle: '手机局域网直连控制台', lanOn: '开启：同局域网设备可访问（0.0.0.0）', lanOff: '关闭：仅限本机回环（127.0.0.1）',
      lanLive: function (u, d) { return '当前局域网地址：' + u + '（扫码登录一次，' + d + ' 天内可直接访问）'; },
      lanNoIp: '已开启，但当前未检测到可用局域网 IPv4 地址（仅本机 127.0.0.1 可用）。',
      lanOffNote: '仅允许本机浏览器通过 127.0.0.1 访问控制台，适合单机使用或不受信任网络。',
      lanExternalNote: '当前服务由外部进程启动；切换设置后，重启外部服务（openbacklot serve --lan）时生效。',
      showQr: '手机扫码登录',
      refreshQr: '刷新二维码',
      hideQr: '收起',
      copyLink: '复制链接',
      copiedLink: '已复制',
      copyFail: '请手动选中下方链接复制',
      qrLoading: '正在生成…',
      qrCaption: function (rem, d) { return '用手机相机扫码直达控制台（一次性链接，剩余 ' + rem + '，登录后 ' + d + ' 天有效）'; },
      qrExpired: '二维码已过期，点「刷新二维码」重新生成。'
    },
    en: {
      title: 'Workbench connection', connecting: 'Connecting…', connected: 'Connected', offline: 'Not connected', refresh: 'Refresh',
      intro: 'OpenBacklot selects available tools automatically. Change them in the workbench under “Agent 与媒体工具” or ask your Agent to change the default voice, image, video or review tool.',
      catalogFail: 'Could not read Cindy model catalog: ', saveFail: 'Save failed: ', loadFail: 'Cannot reach the local OpenBacklot service: ',
      openFail: 'Could not open workbench: ', qrFail: 'Could not generate QR link: ', revokeFail: 'Could not sign out devices: ',
      workbenchTitle: 'Local workbench & signed-in devices',
      openWorkbench: 'Open local workbench',
      openingWorkbench: 'Opening…',
      openedWorkbench: function (d) { return 'Opened in your browser. Stay signed in for ' + d + ' days without another link.'; },
      localHint: function (u, d) { return 'Local address: ' + u + ' (sign in once to stay connected for ' + d + ' days across restarts)'; },
      sessionsActive: function (n, d) { return n + ' signed-in device' + (n === 1 ? '' : 's') + ' (valid for ' + d + ' days)'; },
      sessionsNone: function (d) { return 'No signed-in devices yet (sessions last ' + d + ' days)'; },
      revokeAll: 'Sign out all devices',
      revokingAll: 'Signing out…',
      revokedDone: function (n) { return n > 0 ? 'Signed out ' + n + ' device' + (n === 1 ? '' : 's') + '.' : 'All sessions cleared.'; },
      lanTitle: 'Phone LAN workbench access', lanOn: 'On: Same-Wi-Fi devices allowed (0.0.0.0)', lanOff: 'Off: Localhost only (127.0.0.1)',
      lanLive: function (u, d) { return 'LAN address: ' + u + ' (scan once to stay signed in for ' + d + ' days)'; },
      lanNoIp: 'Enabled, but no external LAN IPv4 address detected right now (127.0.0.1 only).',
      lanOffNote: 'Restricts workbench access to 127.0.0.1 on this computer.',
      lanExternalNote: 'Service was started externally; setting applies next time the plugin starts or restarts with openbacklot serve --lan.',
      showQr: 'Scan on phone',
      refreshQr: 'Refresh QR',
      hideQr: 'Hide',
      copyLink: 'Copy link',
      copiedLink: 'Copied',
      copyFail: 'Select the link below to copy',
      qrLoading: 'Generating…',
      qrCaption: function (rem, d) { return 'Scan with your phone camera (one-time link, ' + rem + ' left; stays signed in ' + d + ' days)'; },
      qrExpired: 'QR code expired. Click “Refresh QR” to generate a new one.'
    }
  };
  var lang = 'en', t = T.en;

  // ── request to main.js, retried until answered ──
  var channel = new BroadcastChannel('openbacklot');
  var waiting = new Map();
  channel.onmessage = function (event) {
    var m = event.data || {};
    if (m.type !== 'res' || !waiting.has(m.reqId)) return;
    var w = waiting.get(m.reqId);
    waiting.delete(m.reqId);
    clearInterval(w.timer);
    m.ok ? w.resolve(m.result) : w.reject(new Error((m.error && m.error.message) || 'failed'));
  };
  function ask(action, payload) {
    return new Promise(function (resolve, reject) {
      var reqId = (crypto.randomUUID && crypto.randomUUID()) || String(Math.random()).slice(2);
      var msg = { type: 'req', reqId: reqId, action: action, payload: payload || {} };
      var started = Date.now();
      var w = { resolve: resolve, reject: reject };
      w.timer = setInterval(function () {
        if (Date.now() - started > 30000) { clearInterval(w.timer); waiting.delete(reqId); reject(new Error('timeout')); return; }
        channel.postMessage(msg);
      }, 500);
      waiting.set(reqId, w);
      channel.postMessage(msg);
    });
  }

  function showError(text) { $('error').hidden = !text; $('error').textContent = text || ''; }

  function formatCountdown(ms) {
    var sec = Math.max(0, Math.ceil(ms / 1000));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function buildQrSvg(qr) {
    var pad = 4;
    var total = qr.size + pad * 2;
    var parts = [];
    for (var r = 0; r < qr.rows.length; r++) {
      var row = qr.rows[r];
      for (var c = 0; c < row.length; c++) {
        if (row[c] === '1') parts.push('M' + (c + pad) + ',' + (r + pad) + 'h1v1h-1z');
      }
    }
    var svg = svgEl('svg', { viewBox: '0 0 ' + total + ' ' + total, class: 'qr-svg', role: 'img', 'aria-label': 'QR' });
    svg.append(svgEl('rect', { x: 0, y: 0, width: total, height: total, fill: '#ffffff' }));
    svg.append(svgEl('path', { d: parts.join(''), fill: '#111111' }));
    return svg;
  }

  async function copyText(text) {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
    }
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      var ok = document.execCommand && document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch (e) { return false; }
  }

  var activeQr = null; // { url, qr, expiresAt, ttlDays }
  var qrTimer = null;
  var lastData = null;
  var statusFlash = '';

  function clearQrTimer() {
    if (qrTimer) { clearInterval(qrTimer); qrTimer = null; }
  }

  function render(data) {
    lastData = data;
    clearQrTimer();
    var rows = $('rows');
    rows.replaceChildren();
    var ttlDays = (typeof data.sessionTtlDays === 'number' && data.sessionTtlDays > 0) ? data.sessionTtlDays : 30;

    if (typeof data.lanAccess === 'boolean') {
      var lanSel = el('select');
      lanSel.append(el('option', { value: 'on', textContent: t.lanOn }), el('option', { value: 'off', textContent: t.lanOff }));
      lanSel.value = data.lanAccess ? 'on' : 'off';
      lanSel.addEventListener('change', async function () {
        lanSel.disabled = true;
        activeQr = null;
        try { render(await ask('save', { capability: 'lanAccess', value: lanSel.value === 'on' })); showError(''); }
        catch (e) { showError(t.saveFail + e.message); lanSel.value = data.lanAccess ? 'on' : 'off'; }
        finally { lanSel.disabled = false; }
      });
      var lanHint = data.lanAccess
        ? (data.remoteService
          ? el('div', { className: 'ok', textContent: t.lanLive(data.remoteService, ttlDays) })
          : el('div', { className: 'note', textContent: data.runsService === false ? t.lanExternalNote : t.lanNoIp }))
        : el('div', { className: 'note', textContent: t.lanOffNote });

      var lanRow = el('div', { className: 'row' },
        el('div', { className: 'head' }, el('b', { textContent: t.lanTitle }), lanSel),
        lanHint
      );

      if (data.lanAccess && data.remoteService) {
        var qrBtn = el('button', { type: 'button', className: 'mini-btn primary', textContent: activeQr ? t.refreshQr : t.showQr });
        qrBtn.addEventListener('click', async function () {
          qrBtn.disabled = true;
          qrBtn.textContent = t.qrLoading;
          try {
            var ticket = await ask('mintTicket', {});
            activeQr = {
              url: ticket.remoteUrl || ticket.url,
              qr: ticket.qr,
              expiresAt: Date.now() + ((ticket.expiresInSeconds || 300) * 1000),
              ttlDays: ticket.sessionTtlDays || ttlDays
            };
            showError('');
            render(lastData);
          } catch (e) {
            showError(t.qrFail + e.message);
            qrBtn.disabled = false;
            qrBtn.textContent = activeQr ? t.refreshQr : t.showQr;
          }
        });
        var lanActions = el('div', { className: 'actions' }, qrBtn);
        if (activeQr) {
          var copyBtn = el('button', { type: 'button', className: 'mini-btn', textContent: t.copyLink });
          copyBtn.addEventListener('click', async function () {
            var ok = await copyText(activeQr.url);
            copyBtn.textContent = ok ? t.copiedLink : t.copyFail;
            setTimeout(function () { copyBtn.textContent = t.copyLink; }, 1800);
          });
          var hideBtn = el('button', { type: 'button', className: 'mini-btn', textContent: t.hideQr });
          hideBtn.addEventListener('click', function () { activeQr = null; render(lastData); });
          lanActions.append(copyBtn, hideBtn);
        }
        lanRow.append(lanActions);

        if (activeQr && activeQr.qr && activeQr.qr.rows) {
          var frame = el('div', { className: 'qr-frame' }, buildQrSvg(activeQr.qr));
          var caption = el('div', { className: 'note' });
          var updateCaption = function () {
            var rem = activeQr ? activeQr.expiresAt - Date.now() : 0;
            if (rem <= 0) {
              frame.className = 'qr-frame expired';
              caption.textContent = t.qrExpired;
              clearQrTimer();
            } else {
              frame.className = 'qr-frame';
              caption.textContent = t.qrCaption(formatCountdown(rem), activeQr.ttlDays);
            }
          };
          updateCaption();
          qrTimer = setInterval(updateCaption, 1000);
          lanRow.append(el('div', { className: 'qr-panel' },
            frame,
            el('div', { className: 'qr-meta' }, caption, el('div', { className: 'qr-url', textContent: activeQr.url }))
          ));
        }
      } else {
        activeQr = null;
      }
      rows.append(lanRow);
    }

    if (data.service || typeof data.activeSessions === 'number') {
      var openBtn = el('button', { type: 'button', className: 'mini-btn primary', textContent: t.openWorkbench });
      var flashNote = el('div', { className: statusFlash ? 'ok' : 'note', textContent: statusFlash || (data.service ? t.localHint(data.service, ttlDays) : '') });
      openBtn.addEventListener('click', async function () {
        openBtn.disabled = true;
        openBtn.textContent = t.openingWorkbench;
        try {
          var res = await ask('openWorkbench', {});
          statusFlash = t.openedWorkbench(res.sessionTtlDays || ttlDays);
          flashNote.className = 'ok';
          flashNote.textContent = statusFlash;
          showError('');
        } catch (e) {
          showError(t.openFail + e.message);
        } finally {
          openBtn.disabled = false;
          openBtn.textContent = t.openWorkbench;
        }
      });

      var count = typeof data.activeSessions === 'number' ? data.activeSessions : 0;
      var revokeBtn = el('button', { type: 'button', className: 'mini-btn danger', textContent: t.revokeAll, disabled: count === 0 });
      revokeBtn.addEventListener('click', async function () {
        revokeBtn.disabled = true;
        revokeBtn.textContent = t.revokingAll;
        activeQr = null;
        try {
          var next = await ask('revokeSessions', {});
          statusFlash = t.revokedDone(next.revoked || 0);
          showError('');
          render(next);
        } catch (e) {
          showError(t.revokeFail + e.message);
          revokeBtn.disabled = false;
          revokeBtn.textContent = t.revokeAll;
        }
      });

      rows.append(el('div', { className: 'row' },
        el('div', { className: 'head' }, el('b', { textContent: t.workbenchTitle }), openBtn),
        flashNote,
        el('div', { className: 'session-bar' },
          el('span', { className: 'note', textContent: count > 0 ? t.sessionsActive(count, ttlDays) : t.sessionsNone(ttlDays) }),
          revokeBtn
        )
      ));
    }
  }

  // Cindy's own media catalog: only models the host says this plugin can actually run.
  async function cindyCatalog(type) {
    var res = await fetch('/media-models?type=' + type);
    var body = await res.json().catch(function () { return null; });
    if (!res.ok || !body || !body.ok) throw new Error((body && (body.message || body.errorCode)) || ('HTTP ' + res.status));
    return body.models.map(function (m) {
      // Cindy media models are called through remote providers.
      return { id: m.id, providerId: m.providerId, name: m.name || m.id, location: 'cloud' };
    }).sort(function (a, b) {
      var preferred = function (m) { return Number(m.id === body.defaultModelId && (!body.defaultProviderId || m.providerId === body.defaultProviderId)); };
      return preferred(b) - preferred(a);
    });
  }

  // Report Cindy's own media models and connected Agent LLMs as this host's catalog.
  async function refreshCatalog() {
    var catalog = {}, problems = [];
    for (var type of ['image', 'video']) {
      try { catalog[type] = await cindyCatalog(type); }
      catch (e) { problems.push(type + ': ' + e.message); }
    }
    if (Object.keys(catalog).length) await ask('catalog', { catalog: catalog });
    try {
      var amRes = await fetch('/agent-models');
      var amBody = await amRes.json().catch(function () { return null; });
      var amList = (amBody && Array.isArray(amBody.models) && amBody.models) || (Array.isArray(amBody) && amBody) || [];
      if (amRes.ok && amList.length) await ask('agentModels', { host: 'cindy', models: amList });
    } catch (e) { /* optional on older hosts */ }
    return problems;
  }

  async function loadAll() {
    var btn = $('reload');
    if (btn) btn.disabled = true;
    $('state').textContent = t.connecting;
    $('state').className = 'pill';
    await fetch('/wake').catch(function () {});
    try {
      var problems = await refreshCatalog();
      var data = await ask('load', {});
      $('state').textContent = t.connected;
      $('state').className = 'pill on';
      statusFlash = '';
      render(data);
      showError(problems.length ? t.catalogFail + problems.join('；') : '');
    } catch (e) {
      $('state').textContent = t.offline;
      $('state').className = 'pill';
      showError(t.loadFail + e.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function start() {
    try {
      var ctx = await (await fetch('/app-context')).json();
      var loc = (ctx.context && (ctx.context.uiLocale || ctx.context.locale)) || 'en';
      lang = loc === 'zh-CN' ? 'zh-CN' : 'en';
    } catch (e) { lang = 'en'; }
    t = T[lang];
    $('title').textContent = t.title;
    $('intro').textContent = t.intro;
    if ($('reload')) {
      $('reload').textContent = t.refresh;
      $('reload').onclick = loadAll;
    }
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) loadAll();
    });
    await loadAll();
  }
  start();
})();
