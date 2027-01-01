import { studioPane, studioTabs, inspectorGroups, studioLibrary, libraryThumbnails } from './studio-panels.js';
import { msg } from './i18n.js';
// Unified Video Studio editor for Drama Episodes (direct read/write on the episode's cut-plan,
// single-shot stage/voice/edit/mask tools, local score, subtitles, AI auto-cut, and delivery render).
// Shares the exact OpenMotion-inspired 4-zone layout with the standalone edit-project Studio.
// Zero external dependencies, strict CSP (no inline style attributes).
import {
  h, api, icon, go, opId, toast, showError, act, formDialog, confirmDialog,
  MODE_NAME, RENDER_STATE, mediaUrl, when
} from './dom.js';
import {
  buildEpisodeEdit, layoutEpisode, timelinePayload, sourceTime,
  splitClip, moveClip, trimClip, clamp, round
} from './episode-edit-model.js';
import { planEpisodeDirection, dialogueTargets } from './episode-direction.js';
import { askDirector } from './director-advisor.js';
import { scorePanel } from './score-panel.js';
import { openStageEditorDialog } from './stage-editor.js';
import { openPublishDialog } from './publish-panel.js';
import { formatTimecode, formatClock, studioPanes, studioIcon, timelineColors, drawFilmstripTiles } from './studio-timeline.js';

const setChildren = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false));

const TRANSITIONS = [
  ['none', msg('硬切')],
  ['dissolve', msg('叠化')],
  ['fadeblack', msg('淡黑')],
  ['fadewhite', msg('闪白过渡')],
  ['fade', msg('淡化')],
  ['zoomin', msg('缩放推进')],
  ['hblur', msg('动感模糊切换')],
  ['slideleft', msg('向左推入')],
  ['slideright', msg('向右推入')],
  ['smoothleft', msg('向左滑动')],
  ['smoothright', msg('向右滑动')],
  ['wipeleft', msg('向左擦除')],
  ['wiperight', msg('向右擦除')],
  ['wipeup', msg('向上擦除')],
  ['wipedown', msg('向下擦除')],
  ['circleopen', msg('圆形展开')],
  ['circleclose', msg('圆形收拢')],
  ['radial', msg('旋转扫描')],
  ['pixelize', msg('像素化过渡')],
  ['diagtl', msg('斜向切入')]
];

const ROOM_TONES = [
  ['none', msg('关闭')],
  ['indoor_quiet', msg('室内安静')],
  ['rain_soft', msg('窗外细雨')],
  ['night_wind', msg('夜风微拂')],
  ['warm_room', msg('温暖室内')],
  ['city_distant', msg('远处街道')]
];

const dramaThumbCache = new Map();

function notifyDramaWaiters(entry) {
  for (const fn of [...entry.waiters]) {
    try { fn(); } catch {}
  }
  if (!entry.loading) entry.waiters.clear();
}

function loadDramaThumb(src, url, filmstripUrl, onReady) {
  if (!src) return null;
  const key = src.videoId ? `v:${src.videoId}` : src.frameId ? `f:${src.frameId}` : null;
  if (!key) return null;
  const cached = dramaThumbCache.get(key);
  if (cached) {
    if (cached.loading && onReady) cached.waiters.add(onReady);
    return cached.img ? cached : null;
  }
  const loadFallbackFrame = entry => {
    if (!src.frameId) { entry.loading = false; entry.waiters.clear(); return; }
    const img = new Image();
    img.crossOrigin = 'same-origin';
    img.onload = () => {
      if (!entry.img) { entry.img = img; entry.count = 1; entry.readyCount = 1; }
      entry.loading = false;
      notifyDramaWaiters(entry);
    };
    img.onerror = () => { entry.loading = false; entry.waiters.clear(); };
    img.src = url(src.frameId);
  };
  if (src.videoId) {
    const count = 8;
    const entry = { loading: true, img: null, count, readyCount: 0, waiters: new Set(onReady ? [onReady] : []) };
    dramaThumbCache.set(key, entry);
    const img = new Image();
    img.crossOrigin = 'same-origin';
    img.onload = () => {
      entry.loading = false;
      entry.img = img;
      entry.count = count;
      entry.readyCount = count;
      notifyDramaWaiters(entry);
    };
    img.onerror = () => loadFallbackFrame(entry);
    img.src = filmstripUrl(src.videoId, count);
    return null;
  }
  const entry = { loading: true, img: null, count: 1, readyCount: 0, waiters: new Set(onReady ? [onReady] : []) };
  dramaThumbCache.set(key, entry);
  loadFallbackFrame(entry);
  return null;
}

function roundRect(ctx, x, y, w, hPx, r) {
  const rad = Math.min(r, w / 2, hPx / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + hPx, rad);
  ctx.arcTo(x + w, y + hPx, x, y + hPx, rad);
  ctx.arcTo(x, y + hPx, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

const wrapField = (name, el) => h('label', { class: 'ed-field' }, name, el);
const choose = (items, value, onchange) => {
  const node = h('select', { onchange: () => onchange(node.value) }, items.map(([id, text]) => h('option', { value: id, text })));
  node.value = value ?? '';
  return node;
};
const numeric = (value, min, max, change, step = 0.01) => h('input', {
  type: 'number', min, max, step, value: round(value),
  onchange(e) {
    const n = e.target.valueAsNumber;
    if (!Number.isFinite(n)) { e.target.value = value; return; }
    change(round(clamp(n, min, max)));
  }
});

export async function studioDramaEditor(project, { episode = 1, seq = null, tool = null, mediaId = null } = {}) {
  const pid = project.projectId;
  const base = '/projects/' + encodeURIComponent(pid);
  const deliveryRoute = base + '/delivery/' + episode;
  const fileUrl = id => '/api' + base + '/media/' + encodeURIComponent(id) + '/file';
  const filmstripUrl = (id, count) => '/api' + base + '/media/' + encodeURIComponent(id) + '/filmstrip.jpg?count=' + count;
  const root = h('section', { class: 'vs-editor vs-drama-editor' });

  let cutData = null, deliv = null, audioLib = [];
  let plan = null, rows = [], sources = new Map();
  let selected = 0, playhead = 0, playing = false, playbackRate = 1, loopPlay = false;
  let savedSnap = '', digest = null;
  let studioMode = ['edit', 'mask', 'voice', 'stage'].includes(tool) ? tool : 'timeline';
  let leftTab = 'shots', rightTab = 'clip';
  let drawnLeftTab = leftTab, drawnRightTab = rightTab;
  const group = inspectorGroups();
  const renderLibrary = studioLibrary('shots', msg('搜索镜号或场景'));
  const panes = studioPanes(root, msg('镜头栏'));
  let previewMode = 'timeline', previewVersion = null;
  let busy = false, rafId = 0, lastTick = 0, pollTimer = 0;
  let scoreWidget = null;
  let subtitleDraft = null, subtitleTarget = null;
  const history = [], future = [];
  const trackPrefs = { lockedV: false, snap: true, zoom: 1, scroll: 0 };
  let activeTimeline = null;
  let embeddedCtrl = null, embeddedHost = null, embeddedSeq = null, embeddedLoading = 0;
  let shotNeedsRefresh = false;

  const eps = [...new Set([...(project.episodeNumbers?.length ? project.episodeNumbers : [1]), episode])].sort((a, b) => a - b);

  async function loadAll({ preservePlan = false } = {}) {
    const [nextCut, nextDeliv, lib] = await Promise.all([
      api(deliveryRoute + '/cut-plan?timeline=1').catch(e => ({ error: e })),
      api(deliveryRoute).catch(e => ({ error: e })),
      api('/library').catch(() => ({ items: [] }))
    ]);
    audioLib = (lib.items || []).filter(it => it.kind === 'audio' && it.available !== false);
    deliv = nextDeliv?.error ? null : nextDeliv;
    cutData = nextCut?.error ? null : nextCut;

    if (cutData?.sources?.length) {
      sources = new Map(cutData.sources.map(s => [s.id, s]));
      if (!preservePlan || !plan) {
        plan = buildEpisodeEdit(cutData);
        rows = layoutEpisode(plan);
        savedSnap = JSON.stringify(plan);
        digest = cutData.planDigest;
        if (seq != null) {
          const hit = plan.shots.findIndex(c => Number(c.seq) === Number(seq));
          selected = hit >= 0 ? hit : 0;
          playhead = rows[selected]?.start ?? 0;
        } else {
          selected = Math.max(0, Math.min(selected, rows.length - 1));
          playhead = clamp(playhead, 0, rows.at(-1)?.end ?? 0);
        }
      } else {
        rows = layoutEpisode(plan);
        selected = Math.max(0, Math.min(selected, rows.length - 1));
      }
    } else {
      sources = new Map();
      plan = null;
      rows = [];
    }

    // Pick default subtitle target version (latest final -> preview -> trial)
    const allVersions = deliv
      ? [
        ...(deliv.slots?.final?.versions ?? []).map(v => ({ mode: 'final', v })),
        ...(deliv.slots?.preview?.versions ?? []).map(v => ({ mode: 'preview', v })),
        ...(deliv.slots?.trial?.versions ?? []).map(v => ({ mode: 'trial', v }))
      ]
      : [];
    const target = allVersions.findLast(x => x.mode === 'final') ?? allVersions.at(-1) ?? null;
    if (target && (!subtitleTarget || subtitleTarget.v.id !== target.v.id)) {
      subtitleTarget = target;
      subtitleDraft = null;
    }
    if (!scoreWidget) scoreWidget = scorePanel(pid, episode);
  }

  await loadAll();

  const dirty = () => Boolean(plan) && savedSnap !== JSON.stringify(plan);
  const totalDur = () => rows.at(-1)?.end ?? 0;
  const sourceOf = clip => sources.get(clip?.shotId);

  function stopPlayback() {
    playing = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    root.querySelectorAll('.vs-preview-frame video, .vs-preview-frame audio').forEach(el => { try { el.pause(); } catch {} });
  }

  function snap() {
    return { plan: structuredClone(plan), selected, playhead };
  }

  function mutate(work) {
    if (!plan || busy) return;
    stopPlayback();
    const before = snap();
    try { work(); }
    catch (err) { toast(err.message || msg('无法执行此操作')); return; }
    rows = layoutEpisode(plan);
    selected = clamp(selected, 0, Math.max(0, rows.length - 1));
    playhead = clamp(playhead, rows[selected]?.start ?? 0, rows[selected]?.end ?? 0);
    if (JSON.stringify(before.plan) !== JSON.stringify(plan)) {
      history.push(before);
      if (history.length > 60) history.shift();
      future.length = 0;
    }
    draw();
  }

  function undoRedo(from, to) {
    if (!from.length || busy) return;
    stopPlayback();
    to.push(snap());
    ({ plan, selected, playhead } = from.pop());
    rows = layoutEpisode(plan);
    draw();
  }

  async function savePlan({ silent = false } = {}) {
    if (!plan) return false;
    busy = true;
    root.setAttribute('aria-busy', 'true');
    try {
      const saved = await api(deliveryRoute + '/cut-plan', {
        method: 'POST',
        body: { cutPlan: timelinePayload(plan), expectedDigest: digest }
      });
      digest = saved.planDigest;
      savedSnap = JSON.stringify(plan);
      if (!silent) toast(msg('剪辑方案已保存到本集'));
      return true;
    } catch (err) {
      showError(err);
      return false;
    } finally {
      busy = false;
      root.removeAttribute('aria-busy');
      draw();
    }
  }

  async function composeEpisode(mode, extra = {}) {
    stopPlayback();
    if (dirty()) {
      const ok = await savePlan({ silent: true });
      if (!ok) return;
    }
    busy = true;
    root.setAttribute('aria-busy', 'true');
    try {
      const res = await api(deliveryRoute, { method: 'POST', body: { mode, ...extra } });
      toast(res.message || msg`已提交${MODE_NAME[mode] || mode}合成`);
      await loadAll({ preservePlan: true });
      panes.reveal('right');
      rightTab = 'versions';
    } catch (err) {
      showError(err);
    } finally {
      busy = false;
      root.removeAttribute('aria-busy');
      draw();
    }
  }

  let syncModeButtons = () => {};
  let syncLeftShotHighlight = () => {};

  function destroyEmbedded() {
    ++embeddedLoading;
    if (embeddedCtrl) {
      try { embeddedCtrl.destroy(); } catch {}
      embeddedCtrl = null;
    }
    embeddedHost = null;
    embeddedSeq = null;
  }

  async function mountEmbeddedTool(hostEl, targetSeq, wsMode, targetMediaId = null) {
    const ticket = ++embeddedLoading;
    setChildren(hostEl, h('div', { class: 'vs-embed-loading muted small', text: msg`正在载入第 ${targetSeq} 镜工作区…` }));
    try {
      const info = await api(`${base}/episodes/${episode}/shots/${targetSeq}/stage`);
      if (ticket !== embeddedLoading || !hostEl.isConnected || studioMode === 'timeline') return;
      const srcItem = cutData?.sources?.find(s => Number(s.seq) === Number(targetSeq));
      embeddedSeq = targetSeq;
      embeddedCtrl = openStageEditorDialog({
        projectId: pid,
        episode,
        shot: { seq: targetSeq, id: srcItem?.id || info.shotMeta?.id },
        initialStage: info.stage,
        shotMeta: info.shotMeta,
        voiceCast: info.voiceCast,
        voicePresets: info.voicePresets,
        voiceDirection: info.voiceDirection,
        postLipSync: info.postLipSync,
        autoFoleyCues: info.autoFoleyCues,
        episodeShots: info.episodeShots,
        projectCharacters: info.projectCharacters,
        hasBlender: Boolean(info.hasBlender),
        initialWorkspace: wsMode,
        ...(targetMediaId ? { initialMediaId: targetMediaId } : {}),
        embedInto: hostEl,
        onWorkspaceChange: nextWs => {
          if (studioMode !== nextWs) {
            studioMode = nextWs;
            syncModeButtons();
          }
        },
        onShotChange: nextSeq => {
          embeddedSeq = nextSeq;
          const hit = rows.findIndex(r => Number(r.clip.seq) === Number(nextSeq));
          if (hit >= 0) { selected = hit; playhead = rows[hit].start; }
          syncLeftShotHighlight(nextSeq);
        },
        api,
        onUpdated: () => { shotNeedsRefresh = true; }
      });
    } catch (err) {
      if (ticket === embeddedLoading && hostEl.isConnected) {
        setChildren(hostEl, h('div', { class: 'vs-empty-stage' },
          h('b', { text: msg('加载单镜工作区失败') }),
          h('span', { class: 'muted small', text: err.message || msg('请先采纳本集分镜') })
        ));
      }
    }
  }

  async function setStudioMode(nextMode, targetSeq = null, targetMediaId = null) {
    if (nextMode === 'timeline') {
      if (studioMode === 'timeline') return;
      destroyEmbedded();
      studioMode = 'timeline';
      if (shotNeedsRefresh) {
        shotNeedsRefresh = false;
        await loadAll({ preservePlan: dirty() });
      }
      draw();
      return;
    }
    const desiredSeq = targetSeq ?? rows[selected]?.clip?.seq ?? cutData?.sources?.[0]?.seq ?? 1;
    if (studioMode !== 'timeline' && embeddedCtrl && embeddedHost?.isConnected) {
      studioMode = nextMode;
      syncModeButtons();
      embeddedCtrl.switchWorkspace(nextMode);
      if (desiredSeq !== embeddedSeq) {
        embeddedSeq = desiredSeq;
        syncLeftShotHighlight(desiredSeq);
        await embeddedCtrl.switchShot(desiredSeq);
      }
      return;
    }
    stopPlayback();
    studioMode = nextMode;
    draw({ embedSeq: desiredSeq, embedMediaId: targetMediaId });
  }

  async function openWebMotionForShot(targetSeq, shotId) {
    const form = await formDialog(msg`代码渲染 HTML 动效 · 第 ${targetSeq} 镜`, [
      { name: 'template', label: msg('动效模板'), type: 'select', value: 'title_card', options: [['title_card', msg('片头标题卡')], ['chapter_card', msg('章节卡')], ['chat_bubble', msg('手机对话气泡')], ['countdown', msg('倒计时')], ['custom_html', msg('自定义 HTML')]] },
      { name: 'theme', label: msg('配色主题'), type: 'select', value: 'midnight', options: [['midnight', msg('午夜蓝')], ['amber_noir', msg('琥珀暗调')], ['crimson_alert', msg('赤红警示')], ['clean_paper', msg('极简纸白')]] },
      { name: 'title', label: msg('主标题'), value: msg`第 ${episode} 集 · 第 ${targetSeq} 镜`, required: true },
      { name: 'subtitle', label: msg('副标题（可选）') },
      { name: 'duration', label: msg('时长（1–15 秒）'), type: 'number', value: '3' },
      { name: 'html', label: msg('自定义 HTML（仅选自定义模板时填写）'), type: 'textarea', code: true }
    ], msg('渲染并挂入本镜视频'));
    if (!form) return;
    busy = true;
    root.setAttribute('aria-busy', 'true');
    try {
      await api(`${base}/media/web-motion`, {
        method: 'POST',
        body: {
          episode,
          shot: shotId || targetSeq,
          template: form.template,
          theme: form.theme,
          title: form.title,
          subtitle: form.subtitle,
          duration: Number(form.duration) || 3,
          ...(form.template === 'custom_html' ? { html: form.html } : {}),
          operationId: opId()
        }
      });
      toast(msg`第 ${targetSeq} 镜 HTML 动效已生成`);
      await loadAll({ preservePlan: dirty() });
    } catch (err) { showError(err); }
    finally {
      busy = false;
      root.removeAttribute('aria-busy');
      draw();
    }
  }

  async function runAutoCut() {
    if (dirty() && !await confirmDialog(msg('覆盖未保存改动'), msg('AI 自动粗剪将重新生成本集时间轴（裁气口、J/L-Cut、转场、底噪与拉色），覆盖当前未保存的时间轴草稿。继续吗？'), msg('执行 AI 自动粗剪'))) return;
    busy = true;
    root.setAttribute('aria-busy', 'true');
    try {
      const res = await api(deliveryRoute + '/cut-plan', { method: 'POST', body: { auto: true, save: true } });
      toast(res.message || msg('已完成 AI 自动粗剪并更新本集时间轴'));
      await loadAll({ preservePlan: false });
    } catch (err) { showError(err); }
    finally {
      busy = false;
      root.removeAttribute('aria-busy');
      draw();
    }
  }

  async function clearCutPlan() {
    if (!await confirmDialog(msg('恢复分镜默认顺序'), msg('清除本集保存的时间轴覆盖并恢复分镜默认顺序？所有镜头素材与配音都会保留。'), msg('恢复默认'))) return;
    busy = true;
    root.setAttribute('aria-busy', 'true');
    try {
      const res = await api(deliveryRoute + '/cut-plan', { method: 'POST', body: { clear: true } });
      toast(res.message || msg('已恢复默认分镜顺序'));
      await loadAll({ preservePlan: false });
    } catch (err) { showError(err); }
    finally {
      busy = false;
      root.removeAttribute('aria-busy');
      draw();
    }
  }

  async function openDirectionDialog() {
    if (!plan || !rows.length) return toast(msg('本集还没有可剪辑的镜头'));
    const curSeq = rows[selected]?.clip?.seq ?? 1;
    const form = await formDialog(msg`小影自然语言剪辑 · 第 ${curSeq} 镜`, [
      { type: 'static', text: msg('输入具体剪辑指令，将直接计算对当前时间轴的变更（可撤销）。') },
      {
        type: 'textarea', name: 'instruction', label: msg('剪辑指令'), required: true,
        placeholder: msg('例如：当前片段开头裁掉0.2秒，变速为1.2倍，整集自动混音'),
        chips: [msg('当前片段开头裁掉0.2秒'), msg('当前片段变速为1.2倍'), msg('当前片段淡入0.4秒'), msg('整集自动混音')]
      },
      { type: 'select', name: 'engine', label: msg('解析方式'), value: 'local', options: [['local', msg('本机即时解析')], ['cindy', msg('交由 Cindy 理解后再解析')]] }
    ], msg('分析并预览建议'));
    if (!form?.instruction?.trim()) return;
    busy = true;
    root.setAttribute('aria-busy', 'true');
    try {
      let normalized = form.instruction.trim();
      if (form.engine === 'cindy') {
        const reply = await askDirector({ api, projectId: pid, episode, area: 'edit', seq: curSeq, instruction: normalized, active: () => true });
        if (reply?.instruction) normalized = reply.instruction;
      }
      const targets = dialogueTargets(normalized, curSeq);
      const evidence = new Map(sources);
      for (const n of targets.slice(0, 8)) {
        const fresh = await api(deliveryRoute + '/cut-plan?timeline=1&alignSeq=' + encodeURIComponent(n));
        const item = fresh.sources?.find(s => Number(s.seq) === n);
        if (item) evidence.set(item.id, item);
      }
      const proposal = planEpisodeDirection({ plan, sources: evidence, selected, audio: audioLib, instruction: normalized });
      if (!proposal.changes.length) {
        await formDialog(msg('未匹配到可执行改动'), [
          ...(proposal.warnings.length ? proposal.warnings : [msg('未能解析出具体的时间轴动作，请描述具体秒数、镜号或混音要求。')]).map(text => ({ type: 'static', text }))
        ], msg('知道了'));
        return;
      }
      const ok = await formDialog(msg('确认应用剪辑建议'), [
        ...proposal.changes.map(c => ({ type: 'static', text: '✓ ' + c.label })),
        ...proposal.warnings.map(w => ({ type: 'static', text: '⚠ ' + w }))
      ], msg('应用到时间轴'));
      if (ok) {
        mutate(() => {
          plan = proposal.plan;
          const idx = proposal.changes.find(c => c.index >= 0)?.index;
          if (idx != null) selected = idx;
        });
        toast(msg('已应用到时间轴草稿（可撤销，点击「保存方案」生效）'));
      }
    } catch (err) { showError(err); }
    finally {
      busy = false;
      root.removeAttribute('aria-busy');
      draw();
    }
  }

  function buildDramaTimeline() {
    const total = Math.max(totalDur(), 0.1);
    let curTime = clamp(playhead, 0, Math.max(totalDur(), 0));
    let zoom = clamp(trackPrefs.zoom ?? 1, 0.4, 6);
    let scrollSec = Math.max(0, trackPrefs.scroll ?? 0);
    let snapOn = trackPrefs.snap !== false;
    let drag = null;

    const RULER_H = 26;
    const V_Y = 34, V_H = 52;
    const A_Y = 94, A_H = 34;
    const M_Y = 136, M_H = 28;
    const CANVAS_H = 172;

    const timecodeEl = h('span', { class: 'vs-tl-timecode mono', text: `${formatTimecode(curTime)} / ${formatTimecode(totalDur())}` });
    const zoomInput = h('input', {
      type: 'range', class: 'vs-tl-zoom', min: 0.4, max: 6, step: 0.1, value: zoom, 'aria-label': msg('缩放时间轴'),
      oninput: () => { zoom = Number(zoomInput.value); trackPrefs.zoom = zoom; syncScroll(); paint(); }
    });
    const scrollInput = h('input', {
      type: 'range', class: 'vs-tl-scroll', min: 0, max: 0, step: 0.05, value: 0, 'aria-label': msg('滚动时间轴'),
      oninput: () => { scrollSec = Number(scrollInput.value); trackPrefs.scroll = scrollSec; paint(); }
    });

    const curRow = rows[selected] ?? null;
    const canSplit = Boolean(curRow && curTime > curRow.start + 0.08 && curTime < curRow.end - 0.08);
    const splitBtn = h('button', {
      type: 'button', class: 'vs-icon-btn', disabled: busy || !canSplit,
      title: msg('在播放头分割当前镜头片段 (S)'),
      onclick: () => mutate(() => { selected = splitClip(plan, selected, curTime); })
    }, icon('scissors'), h('span', { text: msg('分割') }));

    const snapBtn = h('button', {
      type: 'button', title: msg('片段边缘吸附'), class: 'vs-icon-btn' + (snapOn ? ' is-active' : ''), 'aria-label': msg('片段边缘吸附'),
      onclick: () => { snapOn = !snapOn; trackPrefs.snap = snapOn; snapBtn.classList.toggle('is-active', snapOn); snapBtn.setAttribute('aria-pressed', String(snapOn)); }
    }, studioIcon('snap'));
    snapBtn.setAttribute('aria-pressed', String(snapOn));

    const moveLeftBtn = h('button', {
      type: 'button', class: 'vs-icon-btn', disabled: busy || !rows.length || selected <= 0, title: msg('前移片段'),
      onclick: () => mutate(() => { selected = moveClip(plan, selected, selected - 1); })
    }, studioIcon('back'));
    const moveRightBtn = h('button', {
      type: 'button', class: 'vs-icon-btn', disabled: busy || !rows.length || selected >= rows.length - 1, title: msg('后移片段'),
      onclick: () => mutate(() => { selected = moveClip(plan, selected, selected + 1); })
    }, studioIcon('forward'));
    const removeBtn = h('button', {
      type: 'button', class: 'vs-icon-btn is-danger', disabled: busy || rows.length <= 1, title: msg('删除片段'),
      onclick: () => mutate(() => { plan.shots.splice(selected, 1); selected = Math.max(0, selected - 1); })
    }, studioIcon('remove'));

    const toolbar = h('div', { class: 'vs-tl-toolbar' },
      h('div', { class: 'vs-tl-tools-left' },
        timecodeEl,
        splitBtn,
        moveLeftBtn,
        moveRightBtn,
        removeBtn
      ),
      h('div', { class: 'vs-tl-tools-right' },
        snapBtn,
        h('button', { type: 'button', class: 'vs-icon-btn', title: msg('缩小'), text: '−', onclick: () => setZoom(zoom / 1.3) }),
        zoomInput,
        h('button', { type: 'button', class: 'vs-icon-btn', title: msg('放大'), text: '+', onclick: () => setZoom(zoom * 1.3) }),
        h('button', { type: 'button', class: 'vs-icon-btn', text: msg('全片'), onclick: () => { scrollSec = 0; trackPrefs.scroll = 0; setZoom(1); } })
      )
    );

    const lockBtn = h('button', {
      type: 'button', class: 'vs-track-ctrl' + (trackPrefs.lockedV ? ' is-active' : ''),
      title: trackPrefs.lockedV ? msg('解锁画面轨') : msg('锁定画面轨'),
      onclick: () => { trackPrefs.lockedV = !trackPrefs.lockedV; lockBtn.classList.toggle('is-active', trackPrefs.lockedV); paint(); }
    }, icon('lock'));

    const headers = h('div', { class: 'vs-tl-headers' },
      h('div', { class: 'vs-tl-ruler-pad', text: msg('轨道') }),
      h('div', { class: 'vs-tl-head vs-tl-head-v' }, h('span', { class: 'vs-tl-head-label' }, icon('final'), h('span', { text: msg('V1 镜头') })), lockBtn),
      h('div', { class: 'vs-tl-head vs-tl-head-a' }, h('span', { class: 'vs-tl-head-label' }, icon('volume'), h('span', { text: msg('A1 对白') })), h('span', { class: 'vs-tl-head-meta', text: 'J/L-Cut' })),
      h('div', { class: 'vs-tl-head vs-tl-head-t' }, h('span', { class: 'vs-tl-head-label' }, icon('music'), h('span', { text: msg('A2 配乐') })), h('span', { class: 'vs-tl-head-meta', text: `${(plan?.bgmTracks?.length || 0) + (plan?.sfxTracks?.length || 0)}` }))
    );

    const canvas = h('canvas', { class: 'vs-tl-canvas', tabIndex: 0, 'aria-label': msg('短剧整集多轨时间轴') });

    function metrics() {
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(1, Math.floor(rect.width || 640));
      const basePx = Math.max(0.01, (cssW - 36) / Math.max(total, 6));
      const pxPerSec = basePx * zoom;
      const contentW = Math.max(cssW, total * pxPerSec + 36);
      const maxScroll = Math.max(0, (contentW - cssW) / pxPerSec);
      return { cssW, pxPerSec, maxScroll };
    }

    function syncScroll() {
      const { maxScroll } = metrics();
      scrollSec = clamp(scrollSec, 0, maxScroll);
      trackPrefs.scroll = scrollSec;
      scrollInput.max = String(Number(maxScroll.toFixed(2)));
      scrollInput.value = String(Number(scrollSec.toFixed(2)));
      scrollInput.hidden = maxScroll <= 0.05;
    }

    function setZoom(next) {
      zoom = clamp(next, 0.4, 6);
      trackPrefs.zoom = zoom;
      zoomInput.value = String(Number(zoom.toFixed(2)));
      syncScroll();
      paint();
    }

    function ensureTimeVisible(t) {
      const { cssW, pxPerSec, maxScroll } = metrics();
      if (maxScroll <= 0.05) return;
      const visibleSpan = Math.max(0.1, (cssW - 24) / pxPerSec);
      const pad = Math.min(visibleSpan * 0.05, 0.5);
      if (t < scrollSec + pad || t > scrollSec + visibleSpan - pad) {
        scrollSec = clamp(t - visibleSpan * 0.25, 0, maxScroll);
        trackPrefs.scroll = scrollSec;
        scrollInput.value = String(Number(scrollSec.toFixed(2)));
      }
    }

    const timeToX = (t, pxPerSec) => 12 + (t - scrollSec) * pxPerSec;
    const xToTime = (x, pxPerSec) => clamp(scrollSec + (x - 12) / pxPerSec, 0, Math.max(totalDur(), 0));

    function updateSplit() {
      const r = rows[selected];
      splitBtn.disabled = busy || !r || !(curTime > r.start + 0.08 && curTime < r.end - 0.08);
      moveLeftBtn.disabled = busy || !rows.length || selected <= 0;
      moveRightBtn.disabled = busy || !rows.length || selected >= rows.length - 1;
      removeBtn.disabled = busy || rows.length <= 1;
    }

    function paint() {
      const { cssW, pxPerSec } = metrics();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.floor(cssW * dpr) || canvas.height !== Math.floor(CANVAS_H * dpr)) {
        canvas.width = Math.floor(cssW * dpr);
        canvas.height = Math.floor(CANVAS_H * dpr);
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const { dark, bg, rulerBg, trackBg, lineCol, textCol, mutedCol, activeCol } = timelineColors();

      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, cssW, CANVAS_H);

      // Ruler
      ctx.fillStyle = rulerBg;
      ctx.fillRect(0, 0, cssW, RULER_H);
      ctx.strokeStyle = lineCol;
      ctx.beginPath(); ctx.moveTo(0, RULER_H + 0.5); ctx.lineTo(cssW, RULER_H + 0.5); ctx.stroke();

      const rawStep = 80 / pxPerSec;
      const major = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60].find(s => s >= rawStep) || Math.ceil(rawStep / 60) * 60;
      const minor = major / 5;
      const startTick = Math.floor(scrollSec / minor) * minor;
      const endTick = scrollSec + cssW / pxPerSec + major;
      ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textBaseline = 'top';
      for (let t = Math.max(0, startTick); t <= endTick; t = round(t + minor)) {
        const x = timeToX(t, pxPerSec);
        if (x < -20 || x > cssW + 20) continue;
        const isMajor = Math.abs(t / major - Math.round(t / major)) < 0.01;
        ctx.strokeStyle = isMajor ? mutedCol : lineCol;
        ctx.beginPath(); ctx.moveTo(x + 0.5, isMajor ? 14 : 20); ctx.lineTo(x + 0.5, RULER_H); ctx.stroke();
        if (isMajor) { ctx.fillStyle = mutedCol; ctx.fillText(formatClock(t), x + 3, 4); }
      }

      // Track lanes
      ctx.fillStyle = trackBg;
      roundRect(ctx, 6, V_Y, cssW - 12, V_H, 7); ctx.fill();
      roundRect(ctx, 6, A_Y, cssW - 12, A_H, 6); ctx.fill();
      roundRect(ctx, 6, M_Y, cssW - 12, M_H, 6); ctx.fill();

      // V1 Shot Clips + A1 Dialogue / Voice bars
      rows.forEach((row, idx) => {
        const s = sourceOf(row.clip);
        let from = row.start, to = row.end;
        if (drag && drag.index === idx && drag.kind === 'trim-left') from = drag.previewFrom;
        if (drag && drag.index === idx && drag.kind === 'trim-right') to = drag.previewTo;
        const x = timeToX(from, pxPerSec);
        const w = Math.max(18, (to - from) * pxPerSec - 2);
        if (x + w < 0 || x > cssW) return;
        const isSel = idx === selected;

        ctx.save();
        roundRect(ctx, x, V_Y + 2, w, V_H - 4, 6);
        ctx.clip();
        ctx.fillStyle = s?.videoId ? (dark ? '#1f364d' : '#cbd5e1') : (dark ? '#2b2838' : '#e2e8f0');
        ctx.fillRect(x, V_Y + 2, w, V_H - 4);

        const speed = row.clip.speed || 1;
        const srcStart = clamp(row.clip.in + (from - row.start) * speed, 0, row.clip.out);
        const srcEnd = clamp(row.clip.out + (to - row.end) * speed, srcStart, s?.duration ?? row.clip.out);
        const strip = loadDramaThumb(s, fileUrl, filmstripUrl, paint);
        const hasThumb = drawFilmstripTiles(ctx, strip, {
          x, y: V_Y + 2, w, h: V_H - 4,
          srcStart, srcEnd, assetDuration: s?.duration || Math.max(srcEnd, 1)
        });
        if (hasThumb) {
          const grad = ctx.createLinearGradient(0, V_Y + 2, 0, V_Y + V_H - 2);
          grad.addColorStop(0, 'rgba(9,13,20,0.62)');
          grad.addColorStop(0.55, 'rgba(9,13,20,0.14)');
          grad.addColorStop(1, 'rgba(9,13,20,0.75)');
          ctx.fillStyle = grad;
          ctx.fillRect(x, V_Y + 2, w, V_H - 4);
        }

        ctx.fillStyle = hasThumb ? '#f8fafc' : textCol;
        ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        ctx.textBaseline = 'top';
        ctx.fillText(`#${row.clip.seq} ${s?.scene || msg('镜头')}`, x + 8, V_Y + 6, Math.max(10, w - 16));

        ctx.fillStyle = hasThumb ? 'rgba(241,245,249,0.88)' : mutedCol;
        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textBaseline = 'bottom';
        const tags = [
          `${(to - from).toFixed(1)}s`,
          row.clip.speed !== 1 ? `${row.clip.speed}x` : '',
          row.clip.transitionIn?.type && row.clip.transitionIn.type !== 'none' ? row.clip.transitionIn.type : '',
          !s?.videoId ? msg('待出片') : ''
        ].filter(Boolean).join(' · ');
        ctx.fillText(tags, x + 8, V_Y + V_H - 5, Math.max(10, w - 16));
        ctx.restore();

        ctx.strokeStyle = isSel ? activeCol : (dark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.18)');
        ctx.lineWidth = isSel ? 2 : 1;
        roundRect(ctx, x + 0.5, V_Y + 2.5, w - 1, V_H - 5, 6);
        ctx.stroke();

        if (isSel && !trackPrefs.lockedV && !busy) {
          ctx.fillStyle = activeCol;
          roundRect(ctx, x, V_Y + 2, 6, V_H - 4, 3); ctx.fill();
          roundRect(ctx, x + w - 6, V_Y + 2, 6, V_H - 4, 3); ctx.fill();
        }

        // A1 Voice / Dialogue clip (reflecting J/L-Cut audioLead & audioTail)
        if (s?.voiceId || s?.line) {
          const aStart = Math.max(0, from - (row.clip.audioLead || 0));
          const aEnd = to + (row.clip.audioTail || 0);
          const ax = timeToX(aStart, pxPerSec);
          const aw = Math.max(14, (aEnd - aStart) * pxPerSec - 2);
          ctx.fillStyle = s?.voiceId ? (dark ? '#254f4c' : '#316c63') : (dark ? '#334155' : '#64748b');
          roundRect(ctx, ax, A_Y + 3, aw, A_H - 6, 5);
          ctx.fill();
          ctx.fillStyle = '#f0fdfa';
          ctx.font = '10px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
          ctx.textBaseline = 'middle';
          ctx.fillText((s?.speaker ? `${s.speaker}: ` : '') + (s?.line || msg`第 ${row.clip.seq} 镜配音`), ax + 7, A_Y + A_H / 2, Math.max(10, aw - 12));
        }
      });

      // Drop line when reordering
      if (drag?.kind === 'move' && Number.isInteger(drag.targetIndex)) {
        const ref = rows[drag.targetIndex];
        const dropX = ref ? timeToX(drag.targetIndex > drag.index ? ref.end : ref.start, pxPerSec) : timeToX(totalDur(), pxPerSec);
        ctx.fillStyle = activeCol;
        ctx.fillRect(dropX - 1.5, V_Y - 2, 3, V_H + 4);
      }

      // A2 BGM & SFX tracks
      const bgms = plan?.bgmTracks ?? [];
      if (bgms.length) {
        for (const b of bgms) {
          const bx = timeToX(b.start || 0, pxPerSec);
          const bw = Math.max(24, (totalDur() - (b.start || 0)) * pxPerSec);
          ctx.fillStyle = dark ? '#49466c' : '#59558c';
          roundRect(ctx, bx, M_Y + 2, bw, M_H - 4, 5); ctx.fill();
          ctx.fillStyle = '#eef2ff';
          ctx.font = '10px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
          ctx.textBaseline = 'middle';
          const name = audioLib.find(a => a.id === b.bgm)?.name || b.label || msg('整集配乐');
          ctx.fillText(`♪ ${name} (${Math.round((b.volume ?? 0.16) * 100)}%)`, bx + 7, M_Y + M_H / 2, Math.max(10, bw - 14));
        }
      } else {
        ctx.fillStyle = mutedCol;
        ctx.font = '11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText(msg('在左侧「配乐」生成本地配乐，或从全局资源库添加 BGM / 音效'), 18, M_Y + M_H / 2);
      }

      // Green playhead
      const px = timeToX(curTime, pxPerSec);
      if (px >= 0 && px <= cssW) {
        ctx.fillStyle = activeCol;
        ctx.beginPath(); ctx.moveTo(px - 6, 2); ctx.lineTo(px + 6, 2); ctx.lineTo(px, 12); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = activeCol;
        ctx.lineWidth = 1.75;
        ctx.beginPath(); ctx.moveTo(px + 0.5, 11); ctx.lineTo(px + 0.5, CANVAS_H); ctx.stroke();
      }
    }

    function hitTest(clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left, y = clientY - rect.top;
      const { pxPerSec } = metrics();
      const t = xToTime(x, pxPerSec);
      if (y <= RULER_H) return { zone: 'ruler', x, y, t };
      if (y >= V_Y && y <= V_Y + V_H) {
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          const rx = timeToX(row.start, pxPerSec);
          const rw = Math.max(18, row.duration * pxPerSec - 2);
          if (x >= rx && x <= rx + rw) {
            const edge = 9;
            if (!trackPrefs.lockedV && !busy && i === selected) {
              if (x - rx <= edge) return { zone: 'trim-left', index: i, row, x, y, t };
              if (rx + rw - x <= edge) return { zone: 'trim-right', index: i, row, x, y, t };
            }
            return { zone: 'clip', index: i, row, x, y, t };
          }
        }
      }
      return { zone: 'empty', x, y, t };
    }

    canvas.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !rows.length) return;
      canvas.setPointerCapture(e.pointerId);
      const hit = hitTest(e.clientX, e.clientY);
      if (hit.zone === 'ruler' || hit.zone === 'empty') {
        drag = { kind: 'scrub' };
        curTime = hit.t;
        previewMode = 'timeline';
        syncPlayheadToMonitor(curTime, { forceSeek: true });
        return;
      }
      if (hit.zone === 'trim-left' || hit.zone === 'trim-right') {
        drag = { kind: hit.zone, index: hit.index, row: hit.row, startX: hit.x, previewFrom: hit.row.start, previewTo: hit.row.end };
        return;
      }
      if (hit.zone === 'clip') {
        previewMode = 'timeline';
        if (hit.index !== selected) {
          selected = hit.index;
          playhead = hit.t;
          draw();
          return;
        }
        curTime = hit.t;
        syncPlayheadToMonitor(curTime, { forceSeek: true });
        if (!trackPrefs.lockedV && !busy) {
          drag = { kind: 'maybe-move', index: hit.index, startX: hit.x, targetIndex: hit.index };
        }
      }
    });

    canvas.addEventListener('pointermove', e => {
      const { pxPerSec } = metrics();
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      if (!drag) {
        const hit = hitTest(e.clientX, e.clientY);
        canvas.dataset.cursor = (hit.zone === 'trim-left' || hit.zone === 'trim-right') ? 'ew-resize'
          : hit.zone === 'clip' ? 'grab'
          : hit.zone === 'ruler' ? 'pointer' : '';
        return;
      }
      if (drag.kind === 'scrub') {
        curTime = xToTime(x, pxPerSec);
        if (snapOn) {
          for (const r of rows) {
            if (Math.abs(curTime - r.start) * pxPerSec < 8) { curTime = r.start; break; }
            if (Math.abs(curTime - r.end) * pxPerSec < 8) { curTime = r.end; break; }
          }
        }
        syncPlayheadToMonitor(curTime, { forceSeek: true });
        return;
      }
      if (drag.kind === 'trim-left') {
        const dt = (x - drag.startX) / pxPerSec;
        const minL = drag.row.start - drag.row.clip.in / (drag.row.clip.speed || 1);
        drag.previewFrom = clamp(round(drag.row.start + dt), minL, drag.row.end - 0.1);
        paint();
        return;
      }
      if (drag.kind === 'trim-right') {
        const dt = (x - drag.startX) / pxPerSec;
        const srcDur = sourceOf(drag.row.clip)?.duration ?? drag.row.clip.out;
        const maxR = drag.row.start + (srcDur - drag.row.clip.in) / (drag.row.clip.speed || 1);
        drag.previewTo = clamp(round(drag.row.end + dt), drag.row.start + 0.1, maxR);
        paint();
        return;
      }
      if (drag.kind === 'maybe-move' && Math.abs(x - drag.startX) > 8) drag.kind = 'move';
      if (drag.kind === 'move') {
        const t = xToTime(x, pxPerSec);
        const hitIdx = rows.findIndex(r => t <= (r.start + r.end) / 2);
        drag.targetIndex = hitIdx === -1 ? rows.length - 1 : hitIdx;
        paint();
      }
    });

    const finishDrag = () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      if (d.kind === 'scrub') {
        if (!playing && selected !== drawnSelected) { draw(); return; }
      } else if (d.kind === 'trim-left') {
        const dt = d.previewFrom - d.row.start;
        const srcDur = sourceOf(d.row.clip)?.duration ?? d.row.clip.out;
        const nextIn = round(clamp(d.row.clip.in + dt * (d.row.clip.speed || 1), 0, d.row.clip.out - 0.08));
        if (Math.abs(nextIn - d.row.clip.in) >= 0.02) mutate(() => trimClip(plan.shots[d.index], 'in', nextIn, srcDur));
      } else if (d.kind === 'trim-right') {
        const dt = d.previewTo - d.row.end;
        const srcDur = sourceOf(d.row.clip)?.duration ?? d.row.clip.out;
        const nextOut = round(clamp(d.row.clip.out + dt * (d.row.clip.speed || 1), d.row.clip.in + 0.08, srcDur));
        if (Math.abs(nextOut - d.row.clip.out) >= 0.02) mutate(() => trimClip(plan.shots[d.index], 'out', nextOut, srcDur));
      } else if (d.kind === 'move' && d.targetIndex !== d.index) {
        mutate(() => { selected = moveClip(plan, d.index, d.targetIndex); });
      }
      paint();
    };
    canvas.addEventListener('pointerup', finishDrag);
    canvas.addEventListener('pointercancel', finishDrag);

    canvas.addEventListener('wheel', e => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        setZoom(zoom * (e.deltaY > 0 ? 0.88 : 1.14));
      } else if (Math.abs(e.deltaX) > 0 || e.shiftKey) {
        const { maxScroll, pxPerSec } = metrics();
        if (maxScroll > 0) {
          e.preventDefault();
          scrollSec = clamp(scrollSec + (e.deltaX || e.deltaY) / pxPerSec, 0, maxScroll);
          trackPrefs.scroll = scrollSec;
          scrollInput.value = String(Number(scrollSec.toFixed(2)));
          paint();
        }
      }
    }, { passive: false });

    canvas.addEventListener('keydown', e => {
      if (e.key.toLowerCase() === 's' && !e.metaKey && !e.ctrlKey && !splitBtn.disabled) {
        e.preventDefault();
        mutate(() => { selected = splitClip(plan, selected, curTime); });
      }
    });

    const stage = h('div', { class: 'vs-tl-stage' }, canvas, scrollInput);
    const el = h('section', { class: 'vs-timeline' }, toolbar, h('div', { class: 'vs-tl-body' }, headers, stage));
    canvas.addEventListener('studio-theme', paint);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { syncScroll(); paint(); }) : null;
    ro?.observe(stage);
    queueMicrotask(() => { syncScroll(); ensureTimeVisible(curTime); paint(); });

    return {
      el,
      setPlayhead(t, { follow = false } = {}) {
        curTime = clamp(Number(t) || 0, 0, Math.max(totalDur(), 0));
        timecodeEl.textContent = `${formatTimecode(curTime)} / ${formatTimecode(totalDur())}`;
        updateSplit();
        if (follow) ensureTimeVisible(curTime);
        paint();
      },
      destroy() { ro?.disconnect(); }
    };
  }

  let syncPlayheadToMonitor = () => {};
  let drawnSelected = selected;

  function draw({ embedSeq = null, embedMediaId = null } = {}) {
    clearTimeout(pollTimer);
    stopPlayback();
    const prevLeftScroll = root.querySelector('.vs-left-pane .vs-pane-scroll')?.scrollTop ?? 0;
    const prevRightScroll = root.querySelector('.vs-right-pane .vs-pane-scroll')?.scrollTop ?? 0;
    const keepLeftScroll = drawnLeftTab === leftTab;
    const keepRightScroll = drawnRightTab === rightTab;
    activeTimeline?.destroy?.();
    activeTimeline = null;
    if (studioMode === 'timeline') destroyEmbedded();
    else root.classList.remove('vs-focus');

    const runningRenders = (deliv?.renders ?? []).filter(x => x.state === 'running');
    const allVersions = deliv
      ? [
        ...(deliv.slots?.final?.versions ?? []).map(v => ({ mode: 'final', v })),
        ...(deliv.slots?.preview?.versions ?? []).map(v => ({ mode: 'preview', v })),
        ...(deliv.slots?.trial?.versions ?? []).map(v => ({ mode: 'trial', v }))
      ]
      : [];

    const epSelect = h('select', {
      class: 'vs-ep-select',
      'aria-label': msg('切换集数'),
      onchange: () => { destroyEmbedded(); go(`#/studio/drama/${encodeURIComponent(pid)}/${epSelect.value}`); }
    }, eps.map(n => h('option', { value: String(n), selected: n === episode, text: msg`第 ${n} 集` })));

    const hasShots = Boolean(cutData?.sources?.length);
    const modeBtns = new Map();
    const modeDefs = [
      ['timeline', msg('时间轴')],
      ['edit', msg('单镜精剪')],
      ['mask', msg('遮罩返修')],
      ['voice', msg('角色试音')],
      ['stage', msg('3D 舞台')]
    ];
    const modeSeg = h('div', { class: 'vs-mode-seg', role: 'tablist', 'aria-label': msg('Studio 编辑模式') },
      modeDefs.map(([id, text]) => {
        const b = h('button', {
          type: 'button',
          role: 'tab',
          disabled: id !== 'timeline' && !hasShots,
          'aria-selected': String(studioMode === id),
          class: 'vs-mode-btn' + (studioMode === id ? ' is-active' : ''),
          text,
          onclick: () => setStudioMode(id)
        });
        modeBtns.set(id, b);
        return b;
      })
    );
    syncModeButtons = () => {
      for (const [id, b] of modeBtns) {
        const active = studioMode === id;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      }
    };

    const isTimeline = studioMode === 'timeline';
    const header = h('header', { class: 'vs-header vs-header-flex' },
      h('div', { class: 'vs-header-left' },
        panes.button('left'),
        h('span', { class: 'vs-dot' + (dirty() ? ' is-dirty' : ''), title: dirty() ? msg('有未保存改动') : msg('与剧集已同步') }),
        h('strong', { class: 'vs-project-title', text: project.title, title: project.title }),
        epSelect,
        h('a', { class: 'vs-source-pill', href: `#/p/${encodeURIComponent(pid)}/board/${episode}`, onclick: destroyEmbedded, text: msg('分镜') }),
        h('a', { class: 'vs-source-pill', href: `#/p/${encodeURIComponent(pid)}/final/${episode}`, onclick: destroyEmbedded, text: msg('成片') })
      ),
      h('div', { class: 'vs-header-center' }, modeSeg),
      h('div', { class: 'vs-header-right' },
        isTimeline ? h('button', { type: 'button', class: 'vs-icon-btn', title: msg('撤销'), disabled: busy || !history.length, onclick: () => undoRedo(history, future) }, icon('undo')) : null,
        isTimeline ? h('button', { type: 'button', class: 'vs-icon-btn', title: msg('重做'), disabled: busy || !future.length, onclick: () => undoRedo(future, history) }, icon('redo')) : null,
        isTimeline ? h('button', { type: 'button', class: 'vs-icon-btn' + (dirty() ? ' is-active' : ''), disabled: busy || !plan, text: msg('保存'), onclick: () => savePlan() }) : null,
        h('button', { type: 'button', class: 'vs-icon-btn', disabled: busy || !rows.length, text: msg('预览'), title: msg('合成整集预览版'), onclick: () => composeEpisode('preview') }),
        h('button', { type: 'button', class: 'vs-export-btn', disabled: busy || !rows.length, title: msg('合成整集正式成片'), onclick: () => composeEpisode('final') }, icon('export'), h('span', { text: msg('导出') })),
        h('button', { type: 'button', class: 'vs-icon-btn', disabled: busy, title: msg('多平台发布与发行包'), onclick: () => openPublishDialog({ projectId: pid, episode }) }, icon('upload'), h('span', { text: msg('发布') })),
        isTimeline ? panes.button('right') : null
      )
    );

    // ── Center Monitor ─────────────────────────────────────────────────
    const previewFrame = h('div', { class: 'vs-preview-frame' });
    const stageVideo = h('video', { playsInline: true, preload: 'auto' });
    const stageVoice = h('audio', { preload: 'metadata', hidden: true });
    const stageImg = h('img', { alt: msg('镜头画面'), hidden: true });
    const stageSub = h('div', { class: 'vs-stage-sub', hidden: true });
    const stageBadge = h('span', { class: 'vs-stage-badge' });
    const slateName = h('strong', {});
    const slateNo = h('span', { class: 'vs-slate-number' });
    const slate = h('div', { class: 'vs-slate', hidden: true }, slateNo, slateName,
      h('span', { text: msg('等待首帧或视频') }));
    const timeReadout = h('span', { class: 'vs-transport-time mono', text: '00:00 / 00:00' });
    const scrubRange = h('input', { type: 'range', class: 'vs-transport-scrub', min: 0, max: Math.max(totalDur(), 0.1), step: 0.02, value: playhead, 'aria-label': msg('播放进度') });
    const playBtn = h('button', { type: 'button', class: 'vs-play-btn', disabled: !rows.length && !previewVersion, title: msg('播放 / 暂停') }, icon('play'));

    const rowAt = t => {
      if (!rows.length) return null;
      return rows.find(r => t >= r.start && t < r.end) ?? rows.at(-1);
    };

    syncPlayheadToMonitor = (t, { forceSeek = false } = {}) => {
      playhead = clamp(t, 0, Math.max(totalDur(), 0));
      scrubRange.value = String(playhead);
      timeReadout.textContent = `${formatClock(playhead)} / ${formatClock(totalDur())}`;
      const row = rowAt(playhead);
      if (row) {
        const rowIdx = rows.indexOf(row);
        if (rowIdx >= 0 && rowIdx !== selected) {
          selected = rowIdx;
          syncLeftShotHighlight(row.clip.seq);
        }
      }
      activeTimeline?.setPlayhead?.(playhead, { follow: playing || forceSeek });
      if (previewMode !== 'timeline') return;
      if (!row) return;
      const s = sourceOf(row.clip);
      slate.hidden = Boolean(s?.videoId || s?.frameId);
      stageBadge.hidden = !slate.hidden;
      if (slate.hidden) {
        stageBadge.textContent = msg`第 ${row.clip.seq} 镜 · ${s?.scene || msg('未命名场景')}${s?.videoId ? '' : msg('（首帧）')}`;
      } else if (slate.dataset.seq !== String(row.clip.seq)) {
        slate.dataset.seq = String(row.clip.seq);
        slateNo.textContent = `SHOT  /  ${String(row.clip.seq).padStart(2, '0')}`;
        slateName.textContent = s?.scene || msg('未命名场景');
      }
      if (s?.line) {
        stageSub.textContent = (s.speaker ? s.speaker + '：' : '') + s.line;
        stageSub.hidden = false;
      } else {
        stageSub.hidden = true;
      }
      const localT = sourceTime(row, playhead);
      if (s?.videoId) {
        stageImg.hidden = true;
        stageVideo.hidden = false;
        stageVideo.dataset.pendingOffset = String(localT);
        const seekStage = () => {
          const target = Number(stageVideo.dataset.pendingOffset) || 0;
          const cap = Number.isFinite(stageVideo.duration) && stageVideo.duration > 0 ? Math.max(0, stageVideo.duration - 0.02) : target;
          try { stageVideo.currentTime = Math.min(target, cap); } catch {}
        };
        if (stageVideo.dataset.key !== s.videoId) {
          stageVideo.dataset.key = s.videoId;
          stageVideo.src = fileUrl(s.videoId);
          stageVideo.onloadedmetadata = () => {
            seekStage();
            stageVideo.playbackRate = (row.clip.speed || 1) * playbackRate;
            if (playing) stageVideo.play().catch(() => {});
          };
        } else {
          stageVideo.playbackRate = (row.clip.speed || 1) * playbackRate;
          if (stageVideo.readyState >= 1 && (forceSeek || Math.abs(stageVideo.currentTime - localT) > 0.25)) {
            seekStage();
          }
          if (playing && stageVideo.paused) stageVideo.play().catch(() => {});
        }
      } else if (s?.frameId) {
        stageVideo.pause();
        stageVideo.hidden = true;
        stageImg.hidden = false;
        if (stageImg.dataset.key !== s.frameId) { stageImg.dataset.key = s.frameId; stageImg.src = fileUrl(s.frameId); }
      } else {
        stageVideo.pause();
        stageVideo.hidden = true;
        stageImg.hidden = true;
      }
      if (s?.voiceId) {
        if (stageVoice.dataset.key !== s.voiceId) {
          stageVoice.dataset.key = s.voiceId;
          stageVoice.src = fileUrl(s.voiceId);
        }
        stageVoice.playbackRate = (row.clip.speed || 1) * playbackRate;
        if (forceSeek || Math.abs(stageVoice.currentTime - localT) > 0.28) {
          try { stageVoice.currentTime = localT; } catch {}
        }
        if (playing && stageVoice.paused) stageVoice.play().catch(() => {});
      } else {
        stageVoice.pause();
      }
    };

    function togglePlay() {
      if (previewMode === 'version') {
        const el = previewFrame.querySelector('video');
        if (!el) return;
        if (el.paused) el.play().catch(() => {}); else el.pause();
        return;
      }
      if (!rows.length) return;
      if (playing) {
        stopPlayback();
        setChildren(playBtn, icon('play'));
        if (selected !== drawnSelected) draw();
        return;
      }
      if (playhead >= totalDur() - 0.03) playhead = 0;
      playing = true;
      lastTick = performance.now();
      setChildren(playBtn, icon('pause'));
      syncPlayheadToMonitor(playhead, { forceSeek: true });
      const tick = now => {
        if (!playing || !root.isConnected) { stopPlayback(); return; }
        const dt = Math.min(0.1, (now - lastTick) / 1000);
        lastTick = now;
        const nextT = playhead + dt * playbackRate;
        if (nextT >= totalDur()) {
          if (loopPlay) syncPlayheadToMonitor(0, { forceSeek: true });
          else {
            syncPlayheadToMonitor(totalDur(), { forceSeek: true });
            stopPlayback();
            setChildren(playBtn, icon('play'));
            if (selected !== drawnSelected) draw();
            return;
          }
        } else {
          syncPlayheadToMonitor(nextT, { forceSeek: false });
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    }
    playBtn.onclick = togglePlay;

    if (previewMode === 'version' && previewVersion) {
      const vEl = h('video', { controls: true, playsInline: true, preload: 'metadata', src: mediaUrl(previewVersion.v.id) });
      vEl.onplay = () => setChildren(playBtn, icon('pause'));
      vEl.onpause = () => setChildren(playBtn, icon('play'));
      vEl.loop = loopPlay;
      vEl.playbackRate = playbackRate;
      vEl.onloadedmetadata = () => {
        scrubRange.max = String(vEl.duration || 0.1);
        timeReadout.textContent = `${formatClock(vEl.currentTime)} / ${formatClock(vEl.duration || 0)}`;
      };
      vEl.ontimeupdate = () => {
        scrubRange.value = String(vEl.currentTime);
        timeReadout.textContent = `${formatClock(vEl.currentTime)} / ${formatClock(vEl.duration || 0)}`;
      };
      scrubRange.oninput = () => { vEl.currentTime = Number(scrubRange.value); };
      previewFrame.append(vEl);
    } else if (rows.length) {
      previewFrame.append(stageVideo, stageVoice, stageImg, slate, stageSub, stageBadge);
      scrubRange.oninput = () => {
        stopPlayback();
        setChildren(playBtn, icon('play'));
        syncPlayheadToMonitor(Number(scrubRange.value), { forceSeek: true });
      };
      scrubRange.onchange = () => {
        if (!playing && selected !== drawnSelected) draw();
      };
      syncPlayheadToMonitor(playhead, { forceSeek: true });
    } else {
      previewFrame.append(h('div', { class: 'vs-empty-stage' },
        icon('board'),
        h('b', { text: msg`第 ${episode} 集尚未采纳分镜` }),
        h('span', { class: 'muted small', text: msg('采纳分镜后，镜头和配音会自动加载到时间轴。') }),
        h('div', { class: 'vs-empty-actions' },
          h('a', { class: 'btn primary', href: `#/p/${encodeURIComponent(pid)}/board/${episode}`, text: msg('前往分镜页') })
        )
      ));
    }

    const curClip = rows[selected]?.clip ?? null;
    const curSrc = sourceOf(curClip);

    const previewBar = h('div', { class: 'vs-preview-bar' },
      h('div', { class: 'vs-preview-bar-left' },
        h('span', {
          class: 'vs-preview-pill' + (previewMode === 'timeline' ? ' is-live' : ''),
          text: previewMode === 'version' && previewVersion
            ? msg`${MODE_NAME[previewVersion.mode]} 第 ${previewVersion.v.number} 版`
            : msg`整集预览 · ${rows.length} 段`
        }),
        previewMode === 'version' && rows.length ? h('button', { type: 'button', class: 'small', text: msg('回到时间轴连播'), onclick: () => { previewMode = 'timeline'; previewVersion = null; draw(); } }) : null
      ),
      h('div', { class: 'vs-preview-bar-right' },
        panes.button('focus')
      )
    );

    const renderBanner = runningRenders.length ? h('div', { class: 'vs-job-banner', role: 'status' },
      h('span', { text: msg`正在合成 ${MODE_NAME[runningRenders[0].mode]}：${runningRenders[0].stepLabel || msg('处理中…')}${runningRenders[0].progress ? msg`（${runningRenders[0].progress.done}/${runningRenders[0].progress.total} 镜）` : ''}` }),
      h('button', {
        type: 'button', class: 'small danger', text: msg('中断'),
        onclick: async e => act(e.currentTarget, async () => {
          await api(`${base}/renders/${runningRenders[0].id}/cancel`, { method: 'POST', body: {} });
          await loadAll({ preservePlan: true });
          draw();
        })
      })
    ) : null;

    const rateBtn = h('button', {
      type: 'button', class: 'vs-icon-btn mono', title: msg('切换倍速'), text: `${playbackRate}x`,
      onclick: () => {
        const list = [0.5, 1, 1.5, 2];
        playbackRate = list[(list.indexOf(playbackRate) + 1) % list.length];
        rateBtn.textContent = `${playbackRate}x`;
        if (previewMode === 'version' && previewVersion) previewFrame.querySelector('video').playbackRate = playbackRate;
      }
    });
    const loopBtn = h('button', {
      type: 'button', class: 'vs-icon-btn' + (loopPlay ? ' is-active' : ''), title: msg('循环播放'), 'aria-pressed': String(loopPlay),
      onclick: () => { loopPlay = !loopPlay; loopBtn.classList.toggle('is-active', loopPlay); loopBtn.setAttribute('aria-pressed', String(loopPlay));
        if (previewMode === 'version' && previewVersion) previewFrame.querySelector('video').loop = loopPlay;
      }
    }, studioIcon('loop'));

    const transport = h('div', { class: 'vs-transport' },
      scrubRange,
      h('div', { class: 'vs-transport-row' },
        timeReadout,
        h('div', { class: 'vs-transport-center' },
          h('button', {
            type: 'button', class: 'vs-icon-btn', title: msg('上一镜'), disabled: !rows.length,
            onclick: () => { previewMode = 'timeline'; previewVersion = null; selected = Math.max(0, selected - 1); playhead = rows[selected].start; draw(); }
          }, studioIcon('prev')),
          playBtn,
          h('button', {
            type: 'button', class: 'vs-icon-btn', title: msg('下一镜'), disabled: !rows.length,
            onclick: () => { previewMode = 'timeline'; previewVersion = null; selected = Math.min(rows.length - 1, selected + 1); playhead = rows[selected].start; draw(); }
          }, studioIcon('next'))
        ),
        h('div', { class: 'vs-transport-right' }, rateBtn, loopBtn)
      )
    );

    const centerStage = h('section', { class: 'vs-center-stage' }, previewBar, renderBanner, previewFrame, transport);

    // ── Left Pane (Shots / Score & Audio / Captions / AI) ──────────────
    const leftTabBar = studioTabs(root, 'left', leftTab, [
      ['shots', msg('镜头'), 'board', msg`镜头 ${cutData?.sources?.length ?? 0}`],
      ['audio', msg('配乐'), 'music'],
      ['captions', msg('字幕'), 'captions'],
      ['ai', msg('智能'), 'spark']
    ], id => { leftTab = id; draw(); });

    const leftBody = h('div', { class: 'vs-pane-scroll' });
    const shotCardEls = new Map();
    syncLeftShotHighlight = targetSeq => {
      for (const [sq, card] of shotCardEls) card.classList.toggle('is-active', Number(sq) === Number(targetSeq));
    };
    if (leftTab === 'shots') {
      const shotSources = cutData?.sources ?? [];
      if (!shotSources.length) {
        leftBody.append(h('div', { class: 'vs-pane-empty muted small', text: msg('本集尚无已采纳分镜。') }));
      } else {
        const activeSeqNow = studioMode !== 'timeline' ? (embedSeq ?? embeddedSeq ?? curClip?.seq) : curClip?.seq;
        const thumbnail = libraryThumbnails(leftBody);
        renderLibrary(leftBody, shotSources.map(s => {
          const rowIdx = rows.findIndex(r => r.clip.shotId === s.id || Number(r.clip.seq) === Number(s.seq));
          const isCur = Number(activeSeqNow) === Number(s.seq);
          const card = h('div', { 'data-search': String(s.seq).padStart(2, '0') + ' ' + (s.scene || ''), class: 'vs-asset-card vs-drama-shot-card' + (isCur ? ' is-active' : '') },
            h('button', {
              type: 'button', class: 'vs-asset-main', title: s.scene || msg`第 ${s.seq} 镜`,
              onclick: () => {
                if (rowIdx >= 0) { selected = rowIdx; playhead = rows[rowIdx].start; }
                if (studioMode !== 'timeline') {
                  setStudioMode(studioMode, s.seq, s.videoId || null);
                } else {
                  previewMode = 'timeline';
                  draw();
                }
              }
            },
              h('span', { class: 'vs-asset-kind' + (s.videoId ? ' is-motion' : '') },
                icon(s.videoId ? 'final' : 'board'),
                s.frameId ? h('img', { src: fileUrl(s.frameId), loading: 'lazy', alt: '', onerror: e => e.target.remove() })
                  : s.videoId ? thumbnail(ready => loadDramaThumb(s, fileUrl, filmstripUrl, ready)) : null,
                h('span', { class: 'vs-shot-number', text: String(s.seq).padStart(2, '0') })),
              h('span', { class: 'vs-asset-info' },
                h('strong', { text: s.scene || msg`第 ${s.seq} 镜` }),
                h('small', { text: `${(s.duration || 0).toFixed(1)}s · ${s.videoId ? msg('视频就绪') : s.frameId ? msg('首帧占位') : msg('待生成')}${s.voiceId ? msg(' · 有配音') : ''}` })
              )
            ),
            h('button', { type: 'button', class: 'vs-icon-btn', title: msg('使用 HTML 模板代码渲染此镜视频'), onclick: () => openWebMotionForShot(s.seq, s.id) }, icon('code'))
          );
          shotCardEls.set(Number(s.seq), card);
          return card;
        }), { count: h('span', { class: 'vs-mini-count', text: String(shotSources.length) }) });
      }
    } else if (leftTab === 'audio') {
      const ownAudio = audioLib.filter(a => a.source !== 'builtin'), stockAudio = audioLib.filter(a => a.source === 'builtin');
      // A built-in entry is either music or an effect, so it offers only the matching button and its own level.
      const audioCard = a => h('div', { class: 'vs-asset-card', title: a.description || null },
        h('div', { class: 'vs-asset-info' }, h('strong', { text: a.name }), h('small', { text: a.category || msg('音频') })),
        a.source === 'builtin' && a.category === 'sfx' ? null : h('button', {
          type: 'button', class: 'vs-icon-btn', disabled: !plan, text: '+BGM',
          onclick: () => mutate(() => { (plan.bgmTracks ||= []).push({ bgm: a.id, start: round(playhead), volume: 0.16, fadeIn: 0.6, fadeOut: 0.8 }); })
        }),
        a.source === 'builtin' && a.category === 'bgm' ? null : h('button', {
          type: 'button', class: 'vs-icon-btn', disabled: !plan || !rows[selected], text: '+SFX',
          onclick: () => mutate(() => { (rows[selected].clip.sfxCues ||= []).push({ sfx: a.id, offset: round(playhead - rows[selected].start), volume: a.volume ?? 0.65 }); })
        }));
      leftBody.append(
        scoreWidget,
        h('section', { class: 'vs-side-block' },
          h('strong', { class: 'small', text: msg`全局音频资源库 (${ownAudio.length})` }),
          ownAudio.length ? h('div', { class: 'vs-asset-list' }, ownAudio.map(audioCard))
            : h('p', { class: 'muted small', text: msg('全局资源库暂无音频，可在左侧栏「全局资源库」导入音乐或音效。') }),
          // Built-in sounds stay folded: there are dozens, and the user's own files should lead.
          stockAudio.length ? h('details', { class: 'vs-stock-audio' },
            h('summary', { class: 'small', text: msg`内置音效与配乐 (${stockAudio.length})` }),
            h('div', { class: 'vs-asset-list' }, stockAudio.map(audioCard))) : null
        )
      );
    } else if (leftTab === 'captions') {
      if (!subtitleTarget) {
        leftBody.append(h('div', { class: 'vs-pane-empty muted small', text: msg('先点击右上角「预览」或「导出」生成视频后，即可在此直接编辑 SRT 字幕并无损重封。') }));
      } else {
        const style = subtitleTarget.v.inputs?.subtitleStyle ?? { fontSize: 28, position: 'bottom', marginV: 48 };
        const srtArea = h('textarea', {
          class: 'vs-srt-editor mono',
          rows: 12,
          placeholder: msg('1\n00:00:00,000 --> 00:00:03,000\n台词字幕'),
          value: subtitleDraft ?? msg('正在加载字幕…')
        });
        if (subtitleDraft === null) {
          subtitleDraft = '';
          if (subtitleTarget.v.srt) {
            fetch(`/api/projects/${encodeURIComponent(pid)}/media/${encodeURIComponent(subtitleTarget.v.id)}/srt`, { credentials: 'same-origin' })
              .then(r => (r.ok ? r.text() : ''))
              .then(txt => { subtitleDraft = txt; srtArea.value = txt; })
              .catch(() => { srtArea.value = ''; });
          } else {
            srtArea.value = '';
          }
        }
        srtArea.oninput = () => { subtitleDraft = srtArea.value; };
        let subPos = style.position || 'bottom';
        let subSize = Number(style.fontSize) || 28;
        leftBody.append(
          h('div', { class: 'muted small', text: msg`目标版本：${MODE_NAME[subtitleTarget.mode]} 第 ${subtitleTarget.v.number} 版（保存后无损重封为新版本并自动回显在成片栏）` }),
          srtArea,
          wrapField(msg('字幕位置'), choose([['bottom', msg('底部（常规）')], ['middle', msg('居中')], ['top', msg('顶部')]], subPos, v => { subPos = v; })),
          wrapField(msg('字号（px）'), numeric(subSize, 12, 72, v => { subSize = v; }, 1)),
          h('button', {
            type: 'button', class: 'primary small', text: msg('保存字幕并无损重封'),
            onclick: async e => act(e.currentTarget, async () => {
              const res = await api(`${deliveryRoute}/subtitles`, {
                method: 'POST',
                body: {
                  mode: subtitleTarget.mode,
                  mediaId: subtitleTarget.v.id,
                  srt: srtArea.value,
                  style: { position: subPos, fontSize: subSize, marginV: style.marginV ?? 48 },
                  operationId: opId()
                }
              });
              toast(res.autoAdopted ? msg('字幕已更新并无损重封为新版本') : msg('字幕已保存为新版本'));
              await loadAll({ preservePlan: true });
              draw();
            }, msg('重封中…'))
          })
        );
      }
    } else if (leftTab === 'ai') {
      const nleUrl = fmt => `/api/projects/${encodeURIComponent(pid)}/delivery/${episode}/nle?format=${encodeURIComponent(fmt)}&mode=${encodeURIComponent(deliv?.delivered ? 'final' : 'preview')}`;
      leftBody.append(
        h('div', { class: 'vs-ai-grid' },
          h('button', { type: 'button', class: 'primary', disabled: busy || !rows.length, text: msg('AI 自动粗剪'), onclick: runAutoCut }),
          h('button', { type: 'button', disabled: busy || !rows.length, text: msg('小影剪辑指令'), onclick: openDirectionDialog }),
          h('button', {
            type: 'button', disabled: busy || !rows.length, text: msg('按镜试剪…'),
            onclick: async () => {
              const form = await formDialog(msg('按镜号试剪'), [{ name: 'shots', label: msg('镜号（逗号分隔，如 1,2,3）'), placeholder: (cutData?.sources ?? []).map(s => s.seq).join(',') }], msg('开始试剪'));
              if (form?.shots) await composeEpisode('trial', { shots: form.shots.split(/[,，\s]+/).filter(Boolean).map(Number) });
            }
          }),
          h('button', { type: 'button', disabled: busy || !plan, text: msg('恢复默认顺序'), onclick: clearCutPlan })
        ),
        h('section', { class: 'vs-side-block' },
          h('strong', { class: 'small', text: msg('导出外部 NLE 工程') }),
          h('div', { class: 'vs-pane-actions' },
            h('a', { class: 'btn small', href: nleUrl('fcpxml'), download: '', text: msg('FCP / 达芬奇 (.fcpxml)') }),
            h('a', { class: 'btn small', href: nleUrl('otio'), download: '', text: 'OpenTimelineIO (.otio)' }),
            h('a', { class: 'btn small', href: nleUrl('jianying'), download: '', text: msg('剪映草稿 (.zip)') })
          )
        )
      );
    }

    const leftPane = studioPane('left', msg('镜头与配乐'), leftTabBar, leftBody);

    // ── Right Inspector (Clip / Mix & Compose / Versions) ──────────────
    const rightTabBar = studioTabs(root, 'right', rightTab, [
      ['clip', msg('片段'), null, msg('片段属性')],
      ['mix', msg('混音'), null, msg('混音合成')],
      ['versions', msg('成片'), null, msg`成片 (${allVersions.length})`, allVersions.length]
    ], id => { rightTab = id; draw(); });

    const rightBody = h('div', { class: 'vs-pane-scroll' });
    if (rightTab === 'clip') {
      if (curClip && curSrc) {
        const tr = curClip.transitionIn;
        rightBody.append(
          h('div', { class: 'vs-insp-head' },
            h('strong', { text: msg`片段 ${selected + 1} · 第 ${curClip.seq} 镜` }),
            h('small', { class: 'muted', text: msg`${curSrc.scene || msg('未命名场景')} · 原片 ${(curSrc.duration || 0).toFixed(2)}s` })
          ),
          h('fieldset', { class: 'vs-insp-form vs-grouped', disabled: busy },
            group('timing', msg('时长与速度'), 'clock', true,
              h('div', { class: 'vs-field-pair' },
                wrapField(msg('入点 / 秒'), numeric(curClip.in, 0, Math.max(0.2, curSrc.duration), n => mutate(() => trimClip(curClip, 'in', n, curSrc.duration)))),
                wrapField(msg('出点 / 秒'), numeric(curClip.out, 0, Math.max(0.2, curSrc.duration), n => mutate(() => trimClip(curClip, 'out', n, curSrc.duration))))
              ),
              wrapField(msg('播放速度 / 倍'), numeric(curClip.speed || 1, 0.5, 2, n => mutate(() => { curClip.speed = n; }), 0.05))
            ),
            group('join', msg('镜头衔接'), 'scissors', true,
              selected > 0 ? wrapField(msg('入场转场'), choose(TRANSITIONS, tr?.type || 'none', v => mutate(() => {
                if (v === 'none') delete curClip.transitionIn;
                else curClip.transitionIn = { type: v, duration: 0.35 };
              }))) : h('small', { class: 'muted', text: msg('首段直接入画（无入场转场）') }),
              selected > 0 && tr ? wrapField(msg('转场秒数'), numeric(tr.duration, 0.15, 1, n => mutate(() => { tr.duration = n; }), 0.05)) : null
            ),
            group('sound', msg('声音'), 'volume', false,
              wrapField(msg('提前入声 J-Cut / 秒'), numeric(curClip.audioLead || 0, 0, 2, n => mutate(() => { curClip.audioLead = n; }), 0.05)),
              wrapField(msg('延后收声 L-Cut / 秒'), numeric(curClip.audioTail || 0, 0, 2, n => mutate(() => { curClip.audioTail = n; }), 0.05))
            )
          )
        );
      } else {
        rightBody.append(h('div', { class: 'vs-pane-empty muted small', text: msg('选择底部时间轴上的任意镜头片段即可调整入出点、速度、转场与 J/L-Cut。') }));
      }
    } else if (rightTab === 'mix') {
      if (!plan) {
        rightBody.append(h('div', { class: 'vs-pane-empty muted small', text: msg('暂无可配置的混音方案。') }));
      } else {
        const roomTheme = typeof plan.roomTone === 'object' ? plan.roomTone?.preset : plan.roomTone;
        const audioRows = (tracks, key, max) => (tracks || []).map((item, i) => {
          const name = audioLib.find(a => a.id === (item.sfx || item.bgm))?.name || item.label || msg`音轨 ${i + 1}`;
          return h('div', { class: 'vs-asset-card' },
            h('div', { class: 'vs-asset-info' },
              h('strong', { text: name }),
              h('div', { class: 'row' },
                wrapField(key === 'offset' ? msg('段内秒') : msg('起点秒'), numeric(item[key] || 0, 0, Math.max(1, max), n => mutate(() => { item[key] = n; }))),
                wrapField(msg('音量'), numeric(item.volume ?? 0.2, 0.02, 1.5, n => mutate(() => { item.volume = n; }), 0.05))
              )
            ),
            h('button', { type: 'button', class: 'vs-icon-btn is-danger', text: msg('删'), onclick: () => mutate(() => tracks.splice(i, 1)) })
          );
        });
        rightBody.append(h('fieldset', { class: 'vs-insp-form vs-grouped', disabled: busy },
          group('mix', msg('混音设置'), 'sliders', true,
            h('label', { class: 'vs-check-row' },
              h('input', { type: 'checkbox', checked: !!plan.autoMix, onchange: e => mutate(() => { plan.autoMix = e.target.checked; }) }),
              h('span', { text: msg('自动混音（对白压低配乐与自动拟音）') })
            ),
            wrapField(msg('环境底噪 Room Tone'), choose(ROOM_TONES, roomTheme || 'none', v => mutate(() => { plan.roomTone = v; }))),
            wrapField(msg('音轨交叉淡化（ms）'), numeric(plan.audioCrossfadeMs || 0, 0, 80, n => mutate(() => { plan.audioCrossfadeMs = n; }), 1))
          ),
          group('visual', msg('画面与字幕'), 'captions', true,
            h('label', { class: 'vs-check-row' },
              h('input', { type: 'checkbox', checked: !!plan.colorMatch, onchange: e => mutate(() => { plan.colorMatch = e.target.checked; }) }),
              h('span', { text: msg('同场跨镜自动拉色') })
            ),
            h('label', { class: 'vs-check-row' },
              h('input', { type: 'checkbox', checked: !!plan.alignSubtitles, onchange: e => mutate(() => { plan.alignSubtitles = e.target.checked; }) }),
              h('span', { text: msg('语音自动对齐字幕') })
            )
          ),
          ...(plan.bgmTracks?.length ? [h('strong', { class: 'small', text: msg('整集 BGM 轨') }), ...audioRows(plan.bgmTracks, 'start', totalDur())] : []),
          ...(curClip?.sfxCues?.length ? [h('strong', { class: 'small', text: msg('当前镜音效') }), ...audioRows(curClip.sfxCues, 'offset', rows[selected]?.duration || 5)] : [])
        ));
      }
    } else if (rightTab === 'versions') {
      if (!allVersions.length) {
        rightBody.append(h('div', { class: 'vs-pane-empty muted small', text: msg('点击右上角「预览」或「导出」后，本集版本会显示在这里并同步到剧集成片栏。') }));
      } else {
        rightBody.append(h('div', { class: 'vs-version-list' }, [...allVersions].reverse().map(item => h('div', {
          class: 'vs-version-card' + (previewMode === 'version' && previewVersion?.v.id === item.v.id ? ' is-active' : '')
        },
          h('div', { class: 'vs-version-head' },
            h('strong', { text: msg`${MODE_NAME[item.mode]} 第 ${item.v.number} 版` }),
            item.v.state === 'accepted' ? h('span', { class: 'badge ok', text: msg('已采纳') }) : null
          ),
          h('div', { class: 'muted small', text: `${(item.v.inputs?.duration ?? 0).toFixed(1)}s · ${when(item.v.created)}` }),
          h('div', { class: 'vs-version-actions' },
            h('button', { type: 'button', class: 'small', text: msg('在监视器预览'), onclick: () => { previewMode = 'version'; previewVersion = item; draw(); } }),
            h('a', { class: 'btn small', href: mediaUrl(item.v.id), download: item.v.file.split('/').pop(), text: msg('下载') }),
            h('a', { class: 'btn small', href: `#/p/${encodeURIComponent(pid)}/final/${episode}`, text: msg('去交付页审片') })
          )
        ))));
      }
    }

    if (isTimeline) {
      drawnSelected = selected;
      const rightPane = studioPane('right', msg('检查器'), rightTabBar, rightBody);
      activeTimeline = buildDramaTimeline();
      const workspace = h('div', { class: 'vs-workspace' }, leftPane, centerStage);
      const dock = h('div', { class: 'vs-timeline-dock' }, activeTimeline.el);
      const body = h('div', { class: 'vs-body' }, h('div', { class: 'vs-primary-col' }, workspace, dock), rightPane);
      setChildren(root, header, body);
      if (keepLeftScroll && prevLeftScroll > 0) leftBody.scrollTop = prevLeftScroll;
      if (keepRightScroll && prevRightScroll > 0) rightBody.scrollTop = prevRightScroll;
    } else {
      destroyEmbedded();
      const hostEl = h('div', { class: 'vs-embed-host' });
      embeddedHost = hostEl;
      const workspace = h('div', { class: 'vs-workspace vs-workspace-embed' }, leftPane, hostEl);
      setChildren(root, header, workspace);
      if (keepLeftScroll && prevLeftScroll > 0) leftBody.scrollTop = prevLeftScroll;
      const targetSeq = embedSeq ?? rows[selected]?.clip?.seq ?? cutData?.sources?.[0]?.seq ?? 1;
      const targetMid = embedMediaId ?? cutData?.sources?.find(s => Number(s.seq) === Number(targetSeq))?.videoId ?? null;
      mountEmbeddedTool(hostEl, targetSeq, studioMode, targetMid);
    }
    drawnLeftTab = leftTab;
    drawnRightTab = rightTab;

    if (runningRenders.length) {
      pollTimer = setTimeout(async () => {
        if (!root.isConnected) return;
        await loadAll({ preservePlan: true });
        if (studioMode === 'timeline') draw();
      }, 1500);
    }
  }

  const onHashChange = () => queueMicrotask(() => {
    if (!root.isConnected) {
      destroyEmbedded();
      stopPlayback();
      clearTimeout(pollTimer);
      activeTimeline?.destroy?.();
      window.removeEventListener('hashchange', onHashChange);
    }
  });
  window.addEventListener('hashchange', onHashChange);

  draw({ embedSeq: seq, embedMediaId: mediaId });
  return root;
}
