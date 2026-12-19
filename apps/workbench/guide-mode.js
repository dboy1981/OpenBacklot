// Interactive read-only Guide Mode sandbox for OpenBacklot workbench.
// Highlights semantic [data-ob-guide] anchors and walks users step-by-step without ever executing clicks or writes.

export const BUILTIN_GUIDES = Object.freeze([
  {
    id: 'host-setup',
    title: '连接外部 Coding Agent',
    steps: [
      { anchor: 'host-hub', title: '1. 复制一键接入命令', body: '在「宿主与 Agent 接入中心」里选择 Claude Code、Codex 或 Cursor，复制命令在终端运行即可签发独立令牌并写入配置。' },
      { anchor: 'host-hub', title: '2. 读取内置 Skill 资源', body: '外部 Agent 可通过 MCP Resources（openbacklot://skills/*）直接获取短剧、漫剧、改编与发片前巡检 SOP。' }
    ]
  },
  {
    id: 'presets-and-remix',
    title: '用 6 维预设卡统一画风与节奏',
    steps: [
      { anchor: 'creative-presets', title: '1. 按维度挑选配方卡', body: '在「创作偏好 → 创作预设库」按角色、风格、配色、构图、剪辑节奏或运镜筛选预设。' },
      { anchor: 'creative-presets', title: '2. 写入作品偏好', body: '点击「写入作品偏好」后，后续分镜生成与审片都会自动沿用该规则；导览模式不会替你修改任何数据。' }
    ]
  },
  {
    id: 'lineage-audit',
    title: '用资产血缘图排查影响范围',
    steps: [
      { anchor: 'lineage-graph', title: '1. 点击任意角色或场景节点', body: '依赖图会自动高亮该资产关联的全部镜头与尾帧承接链路，方便在修改造型前评估返工成本。' }
    ]
  }
]);

export function listGuides() {
  return BUILTIN_GUIDES.map(({ id, title, steps }) => ({ id, title, stepCount: steps.length }));
}

export function createGuideController() {
  let activeGuide = null;
  let stepIndex = 0;
  let overlay = null;
  let highlightedEl = null;

  const clearHighlight = () => {
    if (highlightedEl) {
      highlightedEl.classList.remove('ob-guide-highlight');
      highlightedEl = null;
    }
  };

  const stop = () => {
    clearHighlight();
    if (overlay) {
      overlay.remove();
      overlay = null;
    }
    activeGuide = null;
    stepIndex = 0;
  };

  const renderStep = () => {
    if (!activeGuide || typeof document === 'undefined') return;
    clearHighlight();
    const step = activeGuide.steps[stepIndex];
    if (!step) return stop();

    const target = document.querySelector(`[data-ob-guide="${CSS.escape(step.anchor)}"]`);
    if (target) {
      highlightedEl = target;
      target.classList.add('ob-guide-highlight');
      target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    }

    if (!overlay) {
      overlay = document.createElement('aside');
      overlay.className = 'ob-guide-card';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-label', '交互式导览模式');
      document.body.appendChild(overlay);
    }

    const head = document.createElement('div');
    head.className = 'row between';
    const title = document.createElement('strong');
    title.textContent = `${activeGuide.title}（${stepIndex + 1}/${activeGuide.steps.length}）`;
    const badge = document.createElement('span');
    badge.className = 'badge info';
    badge.textContent = '只读导览 · 不代操作';
    head.append(title, badge);

    const h3 = document.createElement('h3');
    h3.textContent = step.title;
    const p = document.createElement('p');
    p.className = 'small';
    p.textContent = target ? step.body : `${step.body}（请先切换到对应页面以定位高亮区域）`;

    const actions = document.createElement('div');
    actions.className = 'row between';
    const prev = document.createElement('button');
    prev.type = 'button';
    prev.className = 'small';
    prev.textContent = '上一步';
    prev.disabled = stepIndex === 0;
    prev.addEventListener('click', () => { stepIndex = Math.max(0, stepIndex - 1); renderStep(); });

    const right = document.createElement('div');
    right.className = 'row';
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'small primary';
    next.textContent = stepIndex + 1 >= activeGuide.steps.length ? '完成导览' : '下一步';
    next.addEventListener('click', () => {
      if (stepIndex + 1 >= activeGuide.steps.length) stop();
      else { stepIndex++; renderStep(); }
    });
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'small';
    closeBtn.textContent = '退出';
    closeBtn.addEventListener('click', stop);
    right.append(closeBtn, next);
    actions.append(prev, right);

    overlay.replaceChildren(head, h3, p, actions);
  };

  return {
    start(guideId) {
      const found = BUILTIN_GUIDES.find(g => g.id === guideId) ?? BUILTIN_GUIDES[0];
      activeGuide = found;
      stepIndex = 0;
      renderStep();
      return { active: true, guideId: found.id, stepCount: found.steps.length };
    },
    stop,
    state: () => activeGuide ? { active: true, guideId: activeGuide.id, stepIndex } : { active: false }
  };
}
