// Cindy owns the connection. Model choices live in the OpenBacklot workbench.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, props) {
    var node = document.createElement(tag);
    Object.assign(node, props || {});
    for (var i = 2; i < arguments.length; i++) if (arguments[i] != null) node.append(arguments[i]);
    return node;
  };

  var T = {
    'zh-CN': {
      title: '控制台连接', connecting: '连接中…', connected: '已连接', offline: '未连接', refresh: '刷新',
      intro: '模型已按可用工具自动选择。可在控制台「Agent 与媒体工具」调整，或直接告诉 Agent，例如“把默认配音改成本机系统语音”。',
      catalogFail: '读取 Cindy 模型目录失败：', saveFail: '保存失败：', loadFail: '无法连接 OpenBacklot 本机服务：',
      lanTitle: '手机局域网直连控制台', lanOn: '开启：同局域网设备可访问（0.0.0.0）', lanOff: '关闭：仅限本机回环（127.0.0.1）',
      lanLive: function (u) { return '当前局域网地址：' + u + '（仍需一次性链接或本机凭据）'; },
      lanNoIp: '已开启，但当前未检测到可用局域网 IPv4 地址（仅本机 127.0.0.1 可用）。',
      lanOffNote: '仅允许本机浏览器通过 127.0.0.1 访问控制台，适合单机使用或不受信任网络。',
      lanExternalNote: '当前服务由外部进程启动；切换设置后，重启外部服务（openbacklot serve --lan）时生效。',
    },
    en: {
      title: 'Workbench connection', connecting: 'Connecting…', connected: 'Connected', offline: 'Not connected', refresh: 'Refresh',
      intro: 'OpenBacklot selects available tools automatically. Change them in the workbench under “Agent 与媒体工具” or ask your Agent to change the default voice, image, video or review tool.',
      catalogFail: 'Could not read Cindy model catalog: ', saveFail: 'Save failed: ', loadFail: 'Cannot reach the local OpenBacklot service: ',
      lanTitle: 'Phone LAN workbench access', lanOn: 'On: Same-Wi-Fi devices allowed (0.0.0.0)', lanOff: 'Off: Localhost only (127.0.0.1)',
      lanLive: function (u) { return 'LAN address: ' + u + ' (one-time ticket or local token still required)'; },
      lanNoIp: 'Enabled, but no external LAN IPv4 address detected right now (127.0.0.1 only).',
      lanOffNote: 'Restricts workbench access to 127.0.0.1 on this computer.',
      lanExternalNote: 'Service was started externally; setting applies next time the plugin starts or restarts with openbacklot serve --lan.',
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
  function render(data) {
    var rows = $('rows');
    rows.replaceChildren();
    if (typeof data.lanAccess === 'boolean') {
      var lanSel = el('select');
      lanSel.append(el('option', { value: 'on', textContent: t.lanOn }), el('option', { value: 'off', textContent: t.lanOff }));
      lanSel.value = data.lanAccess ? 'on' : 'off';
      lanSel.addEventListener('change', async function () {
        lanSel.disabled = true;
        try { render(await ask('save', { capability: 'lanAccess', value: lanSel.value === 'on' })); showError(''); }
        catch (e) { showError(t.saveFail + e.message); lanSel.value = data.lanAccess ? 'on' : 'off'; }
        finally { lanSel.disabled = false; }
      });
      var lanHint = data.lanAccess
        ? (data.remoteService
          ? el('div', { className: 'ok', textContent: t.lanLive(data.remoteService) })
          : el('div', { className: 'note', textContent: data.runsService === false ? t.lanExternalNote : t.lanNoIp }))
        : el('div', { className: 'note', textContent: t.lanOffNote });
      rows.append(el('div', { className: 'row' }, el('div', { className: 'head' }, el('b', { textContent: t.lanTitle }), lanSel), lanHint));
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
