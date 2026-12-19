// Local publish-companion bridge page (strict CSP, zero inline scripts).
// Hands off a scoped single-pack ticket to the installed OB Browser Publish Companion extension,
// or shows a 1-minute install guide + instant manual fallback if the extension is not installed yet.

const root = document.getElementById('bridge-content');
const stateBadge = document.getElementById('bridge-state');

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'text') node.textContent = String(v);
    else if (k === 'class') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
  return n + ' B';
}

async function copyText(text, btn, okLabel) {
  try {
    await navigator.clipboard.writeText(text);
    const old = btn.textContent;
    btn.textContent = okLabel || '已复制';
    setTimeout(() => { btn.textContent = old; }, 1400);
  } catch {
    btn.textContent = '请手动复制';
  }
}

const STATE_LABELS = {
  pending: ['待扩展接管', 'info'],
  claimed: ['扩展已接管，正在打开创作者后台…', 'info'],
  uploading: ['正在从本机流式注入视频/封面…', 'info'],
  filled: ['已填写部分字段，等待继续', 'info'],
  ready_for_review: ['表单已填好，请核对后亲手发布', 'ok'],
  paused: ['已暂停', 'warn'],
  published: ['已发布并回填台账', 'ok'],
  error: ['需要人工协助', 'warn']
};

function setBadge(text, tone = 'info') {
  stateBadge.textContent = text;
  stateBadge.className = 'badge ' + tone;
}

async function main() {
  const params = new URLSearchParams(location.search);
  const ticket = (params.get('ticket') || '').trim();
  if (!ticket) {
    setBadge('缺少票据', 'bad');
    root.replaceChildren(el('p', { class: 'muted', text: '当前地址缺少发布桥接票据，请从 OpenBacklot 工作台或 Agent 重新发起。' }));
    return;
  }

  let meta;
  try {
    const res = await fetch(`/api/publish-bridge/${encodeURIComponent(ticket)}/meta`, { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data?.error?.message || '票据无效或已过期');
    meta = data;
  } catch (err) {
    setBadge('票据已失效', 'bad');
    root.replaceChildren(
      el('p', { text: err.message || '发布桥接票据无效或已过期，请回 OpenBacklot 重新点击「浏览器助手填表」。' })
    );
    return;
  }

  let extensionAck = false;
  let extensionVersion = null;
  let pollTimer = null;

  const summaryBox = el('div', { class: 'publish-bridge-meta stack' },
    el('div', { class: 'row between' },
      el('strong', { text: `${meta.platformName} · ${meta.title || meta.projectTitle}` }),
      el('span', { class: 'muted small', text: `${meta.videoFilename} (${fmtSize(meta.videoSize)})` })
    ),
    meta.packedBody ? el('p', { class: 'muted small publish-bridge-snippet', text: meta.packedBody }) : null
  );

  const statusHost = el('div', { class: 'stack' });
  const fallbackHost = el('div', { class: 'stack' });

  const renderStatus = current => {
    const [label, tone] = STATE_LABELS[current.status] || ['处理中', 'info'];
    setBadge(label, tone);
    const items = [];
    if (extensionVersion) {
      items.push(el('p', { class: 'small', text: `已连接 OB 浏览器发布助手 v${extensionVersion}。扩展会自动在当前浏览器打开创作者后台，注入视频与文案并停在最终发布按钮前。` }));
    }
    if (current.statusNote) {
      items.push(el('p', { class: 'small muted', text: current.statusNote }));
    }
    if (current.filledFields?.length) {
      items.push(el('div', { class: 'row' },
        el('span', { class: 'small muted', text: '已自动填写：' }),
        current.filledFields.map(f => el('span', { class: 'badge ok', text: f }))
      ));
    }
    if (current.missingFields?.length) {
      items.push(el('div', { class: 'row' },
        el('span', { class: 'small muted', text: '待人工补充：' }),
        current.missingFields.map(f => el('span', { class: 'badge warn', text: f }))
      ));
    }
    items.push(el('div', { class: 'row' },
      el('button', {
        type: 'button',
        class: 'small primary',
        text: '重新唤醒发布助手',
        onclick: () => pingExtension()
      }),
      el('button', {
        type: 'button',
        class: 'small danger',
        text: '撤销本次票据',
        onclick: async () => {
          await fetch(`/api/publish-bridge/${encodeURIComponent(ticket)}/revoke`, { method: 'POST' });
          if (pollTimer) clearInterval(pollTimer);
          setBadge('票据已撤销', 'warn');
          statusHost.replaceChildren(el('p', { class: 'small muted', text: '本次单包访问票据已销毁，扩展不再拥有读取权限。' }));
        }
      })
    ));
    statusHost.replaceChildren(...items);
  };

  const renderInstallGuide = () => {
    setBadge('未检测到扩展', 'warn');
    const dir = meta.extensionDir || 'extensions/publish-companion';
    fallbackHost.replaceChildren(
      el('div', { class: 'publish-bridge-guide stack' },
        el('strong', { text: '只需 1 分钟加载本地 OB 浏览器发布助手（Chrome / Edge / Brave / Arc）' }),
        el('ol', { class: 'small stack' },
          el('li', { text: '在当前浏览器新标签页打开 chrome://extensions（Edge 打开 edge://extensions），开启右上角「开发者模式」。' }),
          el('li', { text: '点击「加载已解压的扩展程序」，选择下方本地扩展目录：' }),
          el('li', { text: '加载完成后回到本页，点下方「重新连接发布助手」即可自动打开创作者后台并注入视频与表单。' })
        ),
        el('div', { class: 'row publish-bridge-path-row' },
          el('code', { class: 'publish-bridge-path', text: dir }),
          el('button', {
            type: 'button',
            class: 'small',
            text: '复制目录路径',
            onclick: e => copyText(dir, e.currentTarget, '已复制路径')
          })
        ),
        el('div', { class: 'row' },
          el('button', {
            type: 'button',
            class: 'small primary',
            text: '我已安装，重新连接发布助手',
            onclick: () => {
              fallbackHost.replaceChildren();
              setBadge('正在重新检测扩展…', 'info');
              pingExtension();
              setTimeout(() => { if (!extensionAck) renderInstallGuide(); }, 900);
            }
          }),
          el('a', {
            class: 'btn small',
            href: meta.creatorUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            text: `先手动打开 ${meta.platformName} 后台`
          }),
          meta.title ? el('button', {
            type: 'button',
            class: 'small',
            text: '复制标题',
            onclick: e => copyText(meta.title, e.currentTarget, '已复制标题')
          }) : null,
          el('button', {
            type: 'button',
            class: 'small',
            text: '复制正文与话题',
            onclick: e => copyText(meta.packedBody || meta.body || '', e.currentTarget, '已复制文案')
          })
        )
      )
    );
  };

  const startPolling = () => {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      try {
        const r = await fetch(`/api/publish-bridge/${encodeURIComponent(ticket)}/meta`, { cache: 'no-store' });
        if (!r.ok) {
          clearInterval(pollTimer);
          setBadge('票据已结束', 'warn');
          return;
        }
        const latest = await r.json();
        renderStatus(latest);
        if (latest.status === 'published') clearInterval(pollTimer);
      } catch {}
    }, 1500);
  };

  window.addEventListener('message', event => {
    if (event.origin !== location.origin) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'OB_BRIDGE_HANDOFF_ACK' && msg.ticket === ticket) {
      extensionAck = true;
      extensionVersion = msg.version || '1.0';
      fallbackHost.replaceChildren();
      renderStatus({ ...meta, status: 'claimed', statusNote: '扩展已收到单包票据，正在打开目标创作者后台…' });
      startPolling();
    }
  });

  const pingExtension = () => {
    window.postMessage({
      type: 'OB_BRIDGE_HANDOFF_PING',
      ticket,
      serviceUrl: location.origin,
      platform: meta.platform,
      creatorUrl: meta.creatorUrl
    }, location.origin);
  };

  root.replaceChildren(summaryBox, statusHost, fallbackHost);
  pingExtension();

  setTimeout(() => {
    if (!extensionAck) renderInstallGuide();
  }, 800);
}

main();
