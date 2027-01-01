import { studioPane, studioTabs, inspectorGroups, studioLibrary, libraryThumbnails } from './studio-panels.js';
import { msg } from './i18n.js';
// Standalone Video Studio workspace (OpenMotion-inspired).
// Reuses the full edit-project backend and adds multi-track Canvas timeline & HTML motion clips.
// Zero frameworks, strict CSP (no inline style attributes).
import { picturePanel } from './edit-picture.js';
import { lyricsPanel } from './edit-lyrics.js';
import { motionStudioPanel, openMotionDialog } from './edit-motion-panel.js';
import { mvAdStudioPanel, mvVideoRatio, mvVideoLabel, confirmMvRatio } from './edit-mv-ad.js';
import { assetLibraryPanel } from './edit-asset-library.js';
import { lyricStyles } from './lyric-motion.js';
import { repairPanel, batchPanel } from './edit-repair.js';
import { motionTemplateNames, openMotionComposer } from './motion-composer.js';
import { scriptPanel, narrationPanel, brandPanel, editScriptLineDialog } from './edit-script.js';
import { loadFilmstrip, createStudioTimeline, buildClipLayout, findClipForAsset, formatClock, studioPanes, studioIcon } from './studio-timeline.js';
import { formatNoteReference, copyClipAttrs, openSlipDialog, openRetimeDialog, openPasteAttrsDialog } from './edit-tools.js';
import { createLayeredStage } from './stage-layers.js';
import { assetUsageSummary, assetAddActions, filterAssets } from './stage-layer-model.js';
import { evaluateClipPlayback, evaluateAudioFadeGain, computeEffectPreviewWindow } from './stage-preview-fx.js';
import { openPublishDialog } from './publish-panel.js';
import { h, api, apiRaw, icon, showError, toast, formDialog, confirmDialog } from './dom.js';

const kinds = { video: msg('视频'), image: msg('图片'), audio: msg('音频'), subtitle: msg('字幕') };
const sec = t => Number((Number(t) || 0).toFixed(2)) + msg(' 秒');
const styleNames = { original: msg('原剪辑'), calm: msg('舒缓版'), balanced: msg('自然版'), brisk: msg('紧凑版') };
const goalOptions = [['balanced', msg('均衡')], ['suspense', msg('悬疑')], ['emotion', msg('情感')], ['ad', msg('广告')], ['talk', msg('口播')]];
const storyNames = { product: msg('产品开场'), speech: msg('整句开场'), pair: msg('动作接反应'), original: msg('原序'), natural: msg('环境开场'), hook: msg('问句或反应开场') };
const orderNames = orders => orders.map(k => storyNames[k]).join(' / ');
const storyLine = v => v.sources.map(t => t.name + ' ' + t.start + '–' + t.end + msg(' 秒')).join('、') + ' · ' + v.reason;
const label = o => o.lyrics
  ? msg('歌词 · ') + (o.lyrics.layout === 'gap-panels' ? msg('清晰卡点') : o.lyrics.layout === 'panels' ? msg('原速分屏') : o.lyrics.style === 'layer' ? msg('歌词独立校时') : o.lyrics.style === 'original' ? msg('原动效校时') : lyricStyles[o.lyrics.style])
  : o.variant?.recut?.edition ? (o.variant.recut.edition === 'smart' ? msg('接点修复版') : msg('严格版')) + ' · ' + o.variant.recut.from + '–' + o.variant.recut.to + msg(' 秒')
  : o.variant?.recut?.kind === 'range' ? msg('局部替换 · ') + o.variant.recut.from + '–' + o.variant.recut.to + msg(' 秒')
  : o.variant?.recut?.kind === 'hold' ? msg('延长') + o.variant.recut.action + ' · +' + sec(o.variant.recut.extra)
  : o.variant?.recut ? msg('返剪 · 第 ') + o.variant.recut.head + msg(' 版开头接第 ') + o.variant.recut.body + msg(' 版')
  : o.variant?.repair ? msg`第 ${o.variant.repair.clip} 段 · ` + (o.variant.repair.original ? msg('修复前') : msg('修复后')) + ' · V' + o.revision
  : o.variant?.directed ? msg('AI 导演 · ') + (o.variant.directed.name || o.variant.directed.key) + ' · V' + o.revision
  : o.variant?.mv ? msg('MV · ') + [mvVideoLabel(o), o.variant.mv.name || o.variant.mv.key, 'V' + o.revision].filter(Boolean).join(' · ')
  : o.variant?.ad ? msg('买量 · ') + (o.variant.ad.name || o.variant.ad.key) + ' · V' + o.revision
  : o.variant?.story ? (o.variant.story.orders ? orderNames(o.variant.story.orders) : msg('自动粗剪')) + ' · ' + o.variant.story.steps.length + msg(' 段 · V') + o.revision
  : o.variant?.intent ? msg('按意图试剪 · V') + o.revision
  : o.variant?.polish ? styleNames[o.variant.polish.style] + ' · V' + o.revision
  : o.variant?.assembly ? msg('组接 · ') + o.variant.assembly.sources.length + msg(' 段 · V') + o.revision
  : o.variant?.match ? msg('选段 · ') + (o.variant.match.query || o.variant.match.text.slice(0, 12)) + ' · V' + o.revision
  : o.variant ? msg('候选 · ') + o.variant.targets.join(' / ') + msg(' 秒 · V') + o.revision
  : (o.mode === 'preview' ? msg('试播') : msg('成片')) + ' · V' + o.revision;

const wrap = (name, el) => h('label', { class: 'ed-field' }, name, el);
const musicFits = { loop: msg('从入点顺着放'), bars: msg('按小节循环'), ending: msg('原曲结尾落在片尾') };
const editTransitions = [
  ['none', msg('无转场')], ['fade', msg('叠化淡入')], ['fadeblack', msg('黑场过渡')], ['fadewhite', msg('闪白过渡')],
  ['dissolve', msg('颗粒溶化')], ['zoomin', msg('缩放推进')], ['hblur', msg('动感模糊切换')],
  ['slideleft', msg('向左推入')], ['slideright', msg('向右推入')], ['smoothleft', msg('向左滑动')], ['smoothright', msg('向右滑动')],
  ['wipeleft', msg('向左擦除')], ['wiperight', msg('向右擦除')], ['wipeup', msg('向上擦除')], ['wipedown', msg('向下擦除')],
  ['circleopen', msg('圆形展开')], ['circleclose', msg('圆形收拢')], ['radial', msg('旋转扫描')], ['pixelize', msg('像素化过渡')], ['diagtl', msg('斜向切入')]
];
const speedCurveOptions = [
  ['none', msg('常速播放')], ['montage', msg('蒙太奇（快-慢-快）')], ['hero_time', msg('英雄时刻（极速+超级慢放）')],
  ['bullet', msg('子弹时间')], ['jump_in', msg('冲刺入场')], ['jump_out', msg('加速收尾')],
  ['flash_in', msg('闪切快进')], ['smooth_slow', msg('丝滑慢放')]
];
const cameraMotionOptions = [
  ['none', msg('无运镜')], ['zoom_in', msg('缓推拉近')], ['zoom_out', msg('缓拉全景')],
  ['pan_left', msg('向左横移')], ['pan_right', msg('向右横移')], ['punch_in', msg('冲击推近')],
  ['ken_burns', msg('肯·伯恩斯推摇')], ['handheld_drift', msg('手持呼吸漂移')]
];
const vfxOptions = [
  ['flash_white', msg('闪白冲击')], ['flash_black', msg('黑闪顿挫')], ['shake', msg('画面震动')],
  ['impact_zoom', msg('冲击弹缩放')], ['glitch', msg('故障撕裂')], ['chromatic', msg('色差脉冲')],
  ['blur_in', msg('虚焦入场')], ['blur_out', msg('虚焦退场')], ['blur_pulse', msg('动感模糊脉冲')],
  ['vignette_pulse', msg('暗角聚焦')], ['retro_vhs', msg('复古 VHS 胶片')], ['letterbox', msg('电影宽银幕黑边')],
  ['strobe', msg('节奏频闪')], ['bw_contrast', msg('高反差黑白')]
];
const vfxLabels = Object.fromEntries(vfxOptions);
const gradeOptions = [
  ['none', msg('原色')], ['cold_noir', msg('冷调悬疑')], ['natural_film', msg('自然电影')], ['warm_cinema', msg('暖色电影')],
  ['vivid_ad', msg('高饱和广告')], ['teal_orange', msg('青橙电影大片')], ['cyber_neon', msg('赛博霓虹')],
  ['vintage_film', msg('复古胶片')], ['high_key', msg('明亮通透')], ['amber_teal', msg('青橙质感')], ['desaturated_realism', msg('低饱和纪实')]
];
const blendOptions = [
  ['normal', msg('正常叠加')], ['screen', msg('滤色（去黑提亮）')], ['multiply', msg('正片叠底')],
  ['overlay', msg('叠加对比')], ['lighten', msg('变亮')], ['darken', msg('变暗')], ['addition', msg('线性减淡')]
];
const maskOptions = [
  ['none', msg('无蒙版')], ['rect', msg('矩形裁切')], ['circle', msg('圆形蒙版')], ['ellipse', msg('椭圆蒙版')],
  ['split_left', msg('左半屏分屏')], ['split_right', msg('右半屏分屏')], ['split_top', msg('上半屏分屏')], ['split_bottom', msg('下半屏分屏')]
];

function choose(items, value, onchange) {
  const node = h('select', { onchange: () => onchange(node.value) }, items.map(([id, text]) => h('option', { value: id, text })));
  node.value = value ?? '';
  return node;
}

function reviewPanel(src, player, choices, send, button) {
  const labels = { black: msg('黑场'), freeze: msg('静帧'), silence: msg('静音') };
  const media = player.querySelector('video, audio');
  const seek = at => {
    if (!media) return;
    media.currentTime = at;
    media.pause();
    media.scrollIntoView({ block: 'nearest' });
  };
  const panel = h('details', { class: 'ed-review' }, h('summary', { text: src.kind === 'audio' ? msg('声音检查') : msg('技术检查与 A/B 版本对照') }));
  const controls = h('fieldset', { class: 'ed-bar' });
  const result = h('div', { class: 'ed-review-result', 'aria-live': 'polite' });
  async function work(title, fn) {
    if (controls.disabled) return;
    controls.disabled = true;
    result.replaceChildren(h('span', { class: 'small muted', text: title }));
    try { const data = await fn(); result.replaceChildren(...data); }
    catch (e) { result.replaceChildren(h('p', { text: e.message || msg('读取失败') })); }
    finally { controls.disabled = false; }
  }
  const inspect = (offset = 0) => work(msg('正在本机检测画面与声音…'), async () => {
    const { qc } = await send('qc', { id: src.id, offset });
    const q = qc.items[0], a = q.audio, v = q.video;
    const sound = !a ? msg('无音轨') : !a.loudnessMeasured ? msg('响度未测得')
      : [a.integratedLufs == null ? msg('低于响度测量范围') : a.integratedLufs + ' LUFS', a.truePeakDbtp != null ? msg('真峰值 ') + a.truePeakDbtp + ' dBTP' : ''].filter(Boolean).join(' · ');
    const nodes = [
      h('strong', { text: [v && v.width + ' × ' + v.height, sec(q.duration), sound].filter(Boolean).join(' · ') }),
      h('p', { class: 'muted small', text: msg('共 ') + q.total + msg(' 个待核对区间。点时间定位，黑场、停顿和定格可以是有意安排。') })
    ];
    for (const row of q.intervals) {
      const clips = row.sources?.map(c => c.clip).join('、');
      nodes.push(button(labels[row.kind] + ' · ' + sec(row.from) + ' – ' + sec(row.to) + (clips ? msg(' · 第 ') + clips + msg(' 段') + (row.sourceCount ? msg(' 等') : '') : ''), () => seek(row.from)));
    }
    if (offset) nodes.push(button(msg('上一页'), () => inspect(Math.max(0, offset - 8))));
    if (q.nextOffset != null) nodes.push(button(msg('下一页'), () => inspect(q.nextOffset)));
    return nodes;
  });
  controls.append(button(src.kind === 'audio' ? msg('检测声音') : msg('检测画面与声音'), () => inspect()));
  if (src.kind === 'output') controls.append(button(msg('查播放头来源'), () => {
    const at = media?.currentTime ?? 0;
    work(msg('正在核对原片…'), async () => {
      const { trace } = await send('trace', { id: src.id, at });
      return [
        h('span', { class: 'muted small', text: msg('按导出时的 V') + trace.revision + msg(' 时间线，播放头前后各 0.5 秒') }),
        ...trace.parts.map(c => button(msg`第 ${c.clip} 段 · ` + c.name + (c.kind === 'video' ? msg(' · 原片 ') + sec(c.sourceStart) + ' – ' + sec(c.sourceEnd) : msg(' · 图片')) +
          (c.visual?.replaced ? msg(' · 原声 ') + (c.audio.hasAudio ? c.audio.name : msg('静音')) + (c.subtitle ? msg(' · 底版字幕') : '') : ''), () => seek(c.from)))
      ];
    });
  }));
  if (src.kind === 'output' && media) {
    const clip = h('input', { type: 'number', min: 1, step: 1, value: 1 });
    let stop;
    media.addEventListener('timeupdate', () => {
      if (stop != null && media.currentTime >= stop) { media.pause(); stop = null; }
    });
    media.addEventListener('pause', () => { stop = null; });
    controls.append(wrap(msg('切点左侧段号'), clip), button(msg('连看切点'), () => work(msg('正在定位切点…'), async () => {
      const { seam } = await send('seam', { id: src.id, clip: clip.valueAsNumber });
      const play = () => {
        media.currentTime = seam.start;
        stop = seam.end;
        media.play().catch(() => toast(msg('已定位到切点，点播放核对')));
      };
      play();
      return [
        h('span', { text: msg('切点 ') + sec(seam.at) + msg(' · 共 ') + seam.total + msg(' 个切点') }),
        button(msg('重播'), play),
        h('p', { class: 'muted small', text: seam.parts.map(part => part.name).join(' → ') })
      ];
    })));
  }
  panel.append(controls);
  if (choices.length && src.kind !== 'audio') {
    const pick = choose(choices.map(c => [c.id, c.name || label(c)]), choices[0].id, () => result.replaceChildren());
    const offset = h('input', { type: 'number', step: 0.001, value: 0, min: -86400, max: 86400 });
    const compare = sync => work(sync ? msg('正在用原声校准两版时间…') : msg('正在对齐两版画面…'), async () => {
      const { pair, sync: alignment } = await send('pair', {
        id: src.id, compareId: pick.value,
        ...(sync ? { sync: true } : { offsetSeconds: offset.valueAsNumber })
      });
      if (!pair) return [h('p', { text: alignment.reason + msg('。保留原偏移，可手动调整。') })];
      if (alignment) offset.value = alignment.offsetSeconds;
      const bytes = Uint8Array.from(atob(pair.image.split(',')[1]), c => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = h('canvas', {
        class: 'ed-pairs', width: bitmap.width, height: bitmap.height, role: 'img',
        'aria-label': msg('左列为当前视频，右列为对照视频，按时间从上到下排列')
      });
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      bitmap.close();
      return [
        ...(alignment ? [h('p', {
          class: 'small', text: msg('右侧偏移 ') + alignment.offsetSeconds + msg(' 秒 · ') + alignment.windows +
            msg(' 段原声吻合 · 核对区间 ') + alignment.checked.join('–') + msg(' 秒。请再核对口型。')
        })] : []),
        h('div', { class: 'ed-pair-labels' }, h('span', { text: src.name || label(src) }), h('span', { text: pick.selectedOptions[0].textContent })),
        canvas,
        h('div', { class: 'ed-bar' }, pair.rows.map((r, i) => button(msg`第 ${i + 1} 行 · ` + sec(r.left) + ' / ' + sec(r.right), () => seek(r.left))))
      ];
    });
    controls.append(wrap(msg('右侧对照'), pick), wrap(msg('右侧偏移 / 秒'), offset),
      button(msg('按原声对齐'), () => compare(true)), button(msg('并排取帧'), () => compare(false)));
    offset.oninput = () => result.replaceChildren();
  }
  panel.append(result);
  return panel;
}

export async function editProject(project) {
  const route = '/projects/' + project.projectId + '/edit';
  const url = id => '/api' + route + '/' + id;
  const root = h('section', { class: 'vs-editor' });
  let state = await api(route);
  let selected = state.outputs.findLast(o => !o.variant && o.revision === state.revision)?.id ?? null;
  let previewMode = selected ? 'item' : 'timeline';
  const specialty = ['mv', 'ad', 'oral'].includes(project.specialty) ? project.specialty : null;
  const template = ['ecommerce', 'gaming_montage', 'vlog', 'trailer'].includes(project.template) ? project.template : null;
  const specialUi = {
    mode: (specialty === 'ad' || template === 'ecommerce') ? 'ad' : 'mv',
    ...(template === 'gaming_montage' ? { mvPreset: 'cyber_edm', mvDensity: 'high' } : {}),
    ...(template === 'ecommerce' ? { adTemplate: 'ecommerce_seed', adPlatform: 'douyin' } : {})
  };
  const reviews = new Map(), lyricUi = {}, pictureUi = {}, motionUi = {}, libraryUi = {};
  const narrationUi = {}, promoUi = {}, brandCaptionUi = {};
  const trackPrefs = { lockedV: false, mutedA: false, snap: true, zoom: 1, scroll: 0, tool: 'select' };
  let active = 0, playhead = 0, playing = false, playbackRate = 1, loopPlay = false;
  let leftTab = (specialty === 'mv' || specialty === 'ad')
    ? 'special'
    : specialty === 'oral'
      ? 'captions'
      : template === 'trailer'
        ? 'ai'
        : 'assets';
  let rightTab = state.plan.clips.length ? 'clip' : 'settings';
  let inTrash = false, pickingVersions = false;
  const pickedVersions = new Set();
  function resetVersionSelection() {
    pickedVersions.clear();
    pickingVersions = false;
  }
  let assetFilter = 'all';
  const group = inspectorGroups();
  const renderLibrary = studioLibrary('assets', msg('搜索素材'));
  const panes = studioPanes(root, msg('素材栏'));
  let locked = false, timer, rafId = 0, lastTick = 0;
  let pendingAutoPreview = null, previewStopAt = null, previewKeepActive = null;
  let scriptOpen = true, findOpen = false, query = '', scope = 'all', offset = 0;
  let currentTimeline = null, currentStage = null;
  let copiedAttrs = null, pointMode = false, focusedNoteId = null;
  let compareOriginal = false, draggedAsset = null, inspectorContextLabel = null, aiDiffCursor = -1;
  let selectedLayerKey = null, selectedLayerObj = null;
  let drawnLeftTab = leftTab, drawnRightTab = rightTab;
  const hiddenLayerKinds = new Set();
  let cachedCuesKey = '', cachedCues = [];

  const copyToClipboard = async text => {
    try {
      if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
    } catch {}
    return false;
  };

  const dispatchNoteToAgent = async note => {
    try {
      const res = await api('/projects/' + project.projectId + '/director-note', {
        method: 'POST',
        body: {
          note: note.text,
          clip: note.clip,
          time: note.time,
          sourceTime: note.sourceTime,
          box: note.box,
          layer: note.layer,
          noteId: note.id
        }
      });
      if (res?.dispatched) {
        toast(msg('已保存批注并直接交给当前 Agent 处理'));
        return true;
      }
      const fallback = res?.fallbackCopyText || formatNoteReference(note, project.title);
      const copied = await copyToClipboard(fallback);
      toast(copied ? msg('未检测到 Cindy 自动接单，已复制完整指令到剪贴板') : msg('已保存批注，Agent 读取本作品时自动可见'));
      return false;
    } catch (e) {
      const copied = await copyToClipboard(formatNoteReference(note, project.title));
      toast(copied ? msg('已保存批注并复制到剪贴板，可直接粘贴给 Agent') : (e?.message || msg('已保存批注')));
      return false;
    }
  };

  const ensureCuesLoaded = () => {
    const key = state.plan.subtitle ? `${state.revision}:${state.plan.subtitle}:${state.plan.subtitleMode ?? 'fixed'}` : '';
    if (!key) { cachedCuesKey = ''; cachedCues = []; return; }
    if (key === cachedCuesKey) return;
    cachedCuesKey = key;
    send('captions', { offset: 0, count: 120 }).then(res => {
      if (cachedCuesKey !== key || !root.isConnected) return;
      cachedCues = Array.isArray(res?.cues) ? res.cues : [];
      currentStage?.setCues?.(cachedCues);
    }).catch(() => {});
  };

  const send = (op, extra = {}, mode) => api(route, { method: 'POST', body: { revision: state.revision, cutPlan: { op, ...extra }, mode } });
  const button = (text, fn, disabled = false, css = '') => h('button', { type: 'button', text, class: css, disabled, onclick: fn });

  function stopPlayback() {
    playing = false;
    previewStopAt = null;
    previewKeepActive = null;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    root.querySelectorAll('.vs-preview-frame video, .vs-preview-frame audio').forEach(el => { try { el.pause(); } catch {} });
  }

  async function perform(work, { inlineError = false } = {}) {
    if (locked) return;
    stopPlayback();
    locked = true;
    clearTimeout(timer);
    root.setAttribute('aria-busy', 'true');
    const before = state.revision;
    try { await work(); }
    catch (e) {
      state = await api(route).catch(() => state);
      if (inlineError) throw e;
      showError(e);
    }
    finally {
      if (before !== state.revision) {
        active = Math.max(0, Math.min(active, state.plan.clips.length - 1));
      }
      if (previewMode === 'item' && selected && !state.assets.some(a => a.id === selected) && !state.outputs.some(o => o.id === selected)) {
        previewMode = 'timeline';
        selected = null;
      }
      locked = false;
      root.removeAttribute('aria-busy');
      draw();
    }
  }

  const patch = (change, nextActive, opts = null) => perform(async () => {
    const changes = Array.isArray(change) ? change : [change];
    state = await send('patch', { changes });
    if (nextActive != null) active = Math.max(0, Math.min(nextActive, state.plan.clips.length - 1));
    if (opts?.nextPlayhead != null) playhead = Math.max(0, Number(opts.nextPlayhead) || 0);
    if (opts?.toast) toast(opts.toast);
    previewMode = 'timeline';
    selected = null;
    if (opts?.preview) {
      pendingAutoPreview = { clipIndex: nextActive ?? active, ...opts.preview };
    }
  });

  const insertAssetAtPlayhead = a => {
    if (!a || state.job?.state === 'running') return;
    if (a.kind === 'audio') {
      rightTab = 'settings';
      inspectorContextLabel = msg('背景音乐');
      group.expand('mix');
      patch({ op: 'settings', music: a.id }, null, { toast: msg`已设为背景音乐：${a.name}` });
      return;
    }
    if (a.kind === 'subtitle') {
      rightTab = 'settings';
      inspectorContextLabel = msg('字幕与样式');
      group.expand('captions');
      patch({ op: 'settings', subtitle: a.id }, null, { toast: msg`已设为字幕轨：${a.name}` });
      return;
    }
    if (!['video', 'image'].includes(a.kind)) return;
    if (state.plan.lockedTrack) {
      toast(msg('主画面轨已锁定，请先解锁再插入素材'));
      return;
    }
    const dur = a.kind === 'image' ? Math.min(3, a.duration || 3) : (a.duration || 3);
    const curLayout = buildClipLayout(state.plan, state.assets);
    rightTab = 'clip';
    inspectorContextLabel = null;
    if (!curLayout.rows.length) {
      patch({ op: 'insert', id: a.id, to: 1, start: 0, end: dur, speed: 1 }, 0, { nextPlayhead: 0, toast: msg`已插入「${a.name}」到时间线` });
      return;
    }
    const row = curLayout.rows.find(r => playhead >= r.from && playhead < r.to) ?? curLayout.rows[active] ?? curLayout.rows.at(-1);
    if (row && !row.clip.locked && row.asset?.kind === 'video' && playhead > row.from + 0.15 && playhead < row.to - 0.15) {
      const splitAt = Number(playhead.toFixed(3));
      patch([
        { op: 'split', at: splitAt },
        { op: 'insert', id: a.id, to: row.index + 2, start: 0, end: dur, speed: 1 }
      ], row.index + 1, { nextPlayhead: splitAt, toast: msg`已在播放头处插入「${a.name}」` });
      return;
    }
    if (row && playhead <= row.from + 0.15) {
      patch({ op: 'insert', id: a.id, to: row.index + 1, start: 0, end: dur, speed: 1 }, row.index, { nextPlayhead: row.from, toast: msg`已插入「${a.name}」到第 ${row.index + 1} 段` });
      return;
    }
    const toPos = row ? row.index + 2 : curLayout.rows.length + 1;
    patch({ op: 'insert', id: a.id, to: toPos, start: 0, end: dur, speed: 1 }, toPos - 1, { toast: msg`已插入「${a.name}」到第 ${toPos} 段` });
  };

  const dropAssetOnTimeline = (a, target) => {
    draggedAsset = null;
    if (!a || state.job?.state === 'running') return;
    if (a.kind === 'audio' || target?.lane === 'audio') {
      rightTab = 'settings';
      inspectorContextLabel = msg('背景音乐');
      group.expand('mix');
      patch({ op: 'settings', music: a.id }, null, { toast: msg`已设为背景音乐：${a.name}` });
      return;
    }
    if (a.kind === 'subtitle' || target?.lane === 'subtitle') {
      rightTab = 'settings';
      inspectorContextLabel = msg('字幕与样式');
      group.expand('captions');
      patch({ op: 'settings', subtitle: a.id }, null, { toast: msg`已设为字幕轨：${a.name}` });
      return;
    }
    if (!['video', 'image'].includes(a.kind)) return;
    if (state.plan.lockedTrack) {
      toast(msg('主画面轨已锁定，请先解锁再拖入素材'));
      return;
    }
    const dur = a.kind === 'image' ? Math.min(3, a.duration || 3) : (a.duration || 3);
    const toPos = Math.max(1, Math.min(state.plan.clips.length + 1, (target?.slot ?? state.plan.clips.length) + 1));
    rightTab = 'clip';
    inspectorContextLabel = null;
    patch({ op: 'insert', id: a.id, to: toPos, start: 0, end: dur, speed: 1 }, toPos - 1, { toast: msg`已拖入「${a.name}」到第 ${toPos} 段` });
  };

  const revertSingleAiClip = (idx, diffItem) => {
    const curClip = state.plan.clips[idx];
    if (!curClip || !diffItem) return;
    if (diffItem.kind === 'added') {
      patch({ op: 'remove', clip: idx + 1 }, Math.max(0, idx - 1), { toast: msg`已移出 Agent 新增的第 ${idx + 1} 段` });
      return;
    }
    const before = diffItem.beforeClip;
    if (!before) return;
    const change = { op: 'set', clip: idx + 1 };
    const scalarKeys = ['start', 'end', 'volume', 'speed', 'fadeIn', 'fadeOut', 'fit', 'focusX', 'focusY'];
    for (const k of scalarKeys) {
      if (before[k] !== undefined) change[k] = before[k];
    }
    const nullableKeys = ['speedCurve', 'picture', 'pictureRect', 'fx', 'transitionIn', 'cameraMotion', 'keyframes', 'vfx'];
    for (const k of nullableKeys) {
      if (before[k] !== undefined) change[k] = before[k];
      else if (curClip[k] !== undefined) change[k] = null;
    }
    patch(change, idx, { toast: msg`已将第 ${idx + 1} 段恢复到 Agent 改动前` });
  };

  const removeMotionOverlay = id => perform(async () => {
    state = await send('motion', { action: 'remove', placement: 'overlay', id });
    if (selectedLayerObj?.kind === 'motion' && selectedLayerObj.id === id) {
      selectedLayerKey = null;
      selectedLayerObj = null;
    }
    toast(msg('已移除透明动效叠层'));
  });

  const exportCut = mode => perform(async () => {
    const out = await send('render', {}, mode);
    state = out;
    if (out.output) {
      selected = out.output.id;
      previewMode = 'item';
      toast(msg('沿用当前版本的') + (mode === 'preview' ? msg('试播') : msg('成片')));
    }
  });

  async function openLearning() {
    const { learning: data } = await send('learning');
    const fields = [{ type:'static', text:msg('只整理交给本作品的剪辑要求、批注和你在工作台的手动修改。正式导出后只共享做法、节奏与版式，不共享原片和文案。') }];
    const choices = [[null, msg('仅查看')]];
    const add = (label, params) => choices.push([params, label]);
    const scopeName = scope => scope === 'project' ? msg('本作品') : scope === 'auto' ? msg('自动采用') : msg('同类作品');
    // Built-in rules have translations. A rule restated from the person's request is shown as written.
    const ruleText = item => /^x[0-9a-f]{20}$/.test(item.key) ? item.rule : msg(item.rule);
    const usual = data.profile?.usual || {};
    const examples = { account:msg('例如：钱币收藏科普'), platform:msg('例如：抖音、视频号'), brand:msg('例如：黑金字幕，片尾带关注引导'), format:msg('例如：竖屏 9:16，100 秒左右') };
    const seen = { platform:usual.platform?.value,
      format:[usual.ratio?.value, usual.duration && usual.duration.value + ' ' + msg('秒'), usual.caption?.value].filter(Boolean).join(' · ') };
    const topics = { account:msg('账号定位'), platform:msg('常发平台'), brand:msg('品牌包装'), format:msg('常用规格') };
    for (const [topic,label] of Object.entries(topics)) fields.push({ name:'profile_'+topic, label:msg('创作者档案')+' · '+label,
      value:data.profile?.[topic]?.value ?? '', placeholder:seen[topic] ? msg('以往常用')+'：'+seen[topic] : examples[topic] });
    for (const pref of data.preferences) {
      const auto = pref.scope === 'auto', rule = auto ? ruleText(pref) : pref.rule;
      // Profile entries are edited in the fields above. Repeat one here only when it needs a decision.
      const profile = pref.id?.startsWith('edit-profile-');
      if (profile && !pref.stale) continue;
      const state = auto ? msg('连续同类作品')+' × '+pref.projects : pref.stale ? msg('近两条作品改了做法，已暂停套用') : pref.weak ? msg('发布数据偏弱') : '';
      fields.push({ type:'quote', label:[profile ? msg('创作者档案') : scopeName(pref.scope),state].filter(Boolean).join(' · '), text:[auto ? msg(pref.condition) : pref.condition,rule].filter(Boolean).join(' · ') });
      if (auto) {
        add(msg('确认为长期偏好')+' · '+rule,{ action:'confirm', key:pref.key, scope:'global', expectedVersion:pref.versions.global });
        add(msg('不再自动采用')+' · '+rule,{ action:'mute', key:pref.key });
      }
      if (pref.stale) add(msg('继续使用')+' · '+rule,{ action:'keep', id:pref.id });
      if (pref.stage === 'edit' && !auto) add(msg('停用')+' · '+scopeName(pref.scope)+' · '+pref.rule,
        { action:'disable', scope:pref.scope, id:pref.id, expectedVersion:pref.version });
    }
    for (const item of [...data.candidates,...data.suggestions]) {
      const source = item.projects ? msg('同类作品') : item.source === 'export' ? msg('成片观察') :
        item.source === 'note' ? msg('画面批注') : item.source === 'action' ? msg('手动调整') : msg('剪辑要求');
      fields.push({ type:'quote', label:[msg('待确认'),source+' × '+(item.projects || item.count),item.weak && msg('发布数据偏弱')].filter(Boolean).join(' · '), text:ruleText(item) });
      if (item.topic) add(msg('写入创作者档案')+' · '+item.rule,{ action:'confirm', key:item.key, scope:'global', expectedVersion:item.versions.global });
      else for (const scope of ['project','global']) add(msg('确认')+' · '+scopeName(scope)+' · '+ruleText(item),
        { action:'confirm', key:item.key, scope, expectedVersion:item.versions[scope] });
      add(msg('忽略')+' · '+ruleText(item),{ action:'ignore',key:item.key });
    }
    for (const item of data.muted || []) add(msg('恢复自动采用')+' · '+ruleText(item),{ action:'unmute', key:item.key });
    for (const recipe of data.recipes) {
      const result = recipe.performance && [recipe.performance.views != null && msg('播放量')+' '+recipe.performance.views,
        recipe.performance.completionRate != null && msg('完播率')+' '+recipe.performance.completionRate+'%'];
      fields.push({ type:'quote', label:msg('节奏蓝图'), text:[recipe.name,recipe.style?.preset,...recipe.layouts,...(result || [])].filter(Boolean).join(' · ') });
      if (recipe.style && state.plan.clips.length) add(msg('套用字幕样式')+' · '+recipe.name,{ action:'apply_style', id:recipe.id });
    }
    if (data.enabled && state.outputs.some(o => o.mode==='final' && !o.variant && o.revision===state.revision))
      add(msg('整理当前成片'),{ action:'collect' });
    add(data.enabled ? msg('暂停本作品学习') : msg('开启本作品学习'),{ action:'configure',enabled:!data.enabled });
    add(msg('清空本作品学习记录'),{ action:'clear' });
    add(msg('清空全部作品的学习记录'),{ action:'clear', scope:'all' });
    const selection = await formDialog(msg('剪辑偏好')+' · '+msg(data.condition),[
      ...fields,{ name:'choice',type:'select',label:msg('操作'),options:choices.map(([,label],i)=>[String(i),label]) }
    ],msg('确定'));
    if (!selection) return;
    const values = {}, versions = {};
    for (const topic of Object.keys(topics)) {
      const value = selection['profile_'+topic].trim();
      if (value !== (data.profile?.[topic]?.value ?? '')) { values[topic] = value; versions[topic] = data.profile?.[topic]?.version ?? 0; }
    }
    const params = choices[selection.choice]?.[0], edited = Object.keys(values).length > 0;
    if (!params && !edited) return;
    if (params?.action==='clear' && !await confirmDialog(choices[selection.choice][1],
      msg(params.scope ? '保留已确认偏好、创作者档案和全局蓝图。' : '保留已确认偏好和全局蓝图。'),msg('确定'))) return;
    if (params?.action==='confirm' && params.expectedVersion && !await confirmDialog(msg('替换已有偏好'),choices[selection.choice][1],msg('确定'))) return;
    if (edited) await send('learning',{ action:'profile',values,versions });
    const result = params && await send('learning',params);
    if (result?.learning?.collection?.saved === false) return toast(msg('当前成片没有可保存的蓝图'));
    state=await api(route);
    toast(msg('已保存'));
  }

  function openNarration() {
    panes.reveal('left');
    leftTab = 'captions';
    narrationUi.open = true;
    draw();
    const summary = root.querySelector('.ed-narration > summary');
    summary?.focus({ preventScroll: true });
    summary?.scrollIntoView({ block: 'nearest' });
  }

  function narrationReady() {
    Object.assign(narrationUi, { open: true, replace: false, draft: null });
    previewMode = 'timeline';
    selected = null;
    toast(msg('旁白已生成，请试播核对混音。'));
  }

  const refresh = () => perform(async () => {
    const was = state.job;
    state = await api(route);
    if (was?.state === 'running' && state.job?.state === 'done') {
      if (state.job.kind === 'promo') {
        previewMode='timeline';selected=null;active=0;playhead=0;
        toast(msg('编排已生成，请试播核对。'));
      } else if (state.job.kind === 'narration') narrationReady();
      else if (state.job.kind === 'transcribe') { leftTab = 'captions'; toast(msg('原声转写完成，可在文稿中删句')); }
      else if (state.job.kind === 'lyric_align') { leftTab = 'ai'; toast(msg('歌词对齐完成，请核对再导出')); }
      else if (state.job.kind === 'batch_qc') { leftTab = 'ai'; toast(msg('批量检查完成')); }
      else if (state.job.results?.length) {
        selected = state.job.recommended ?? state.job.results[0];
        previewMode = 'item';
        rightTab = 'versions';
        if (state.job.multiStory) {
          const { comparison } = await send('compare', { batch: state.job.id });
          reviews.set(state.job.id, comparison);
          if (comparison.recommended) selected = comparison.recommended;
        }
        toast(msg('试剪版本已就绪，可切换对比并应用'));
      } else {
        const latest = state.outputs.findLast(o => o.revision === state.revision);
        if (latest) { selected = latest.id; previewMode = 'item'; rightTab = 'versions'; }
        toast(state.job.step || msg('处理完成'));
      }
    }
  });

  // Swap a transfer copy for the file it came from. The service checks the sound before touching the timeline.
  const relinkFile = (a, f) => perform(async () => {
    state = await apiRaw(route + '/upload?revision=' + state.revision + '&name=' + encodeURIComponent(f.name) + '&replace=' + a.id, f, f.type || 'application/octet-stream');
    const r = state.relink;
    if (r.state === 'applied') {
      previewMode = 'timeline';
      toast(msg`已换成「${r.to.name}」，剪辑和字幕保留，可撤销` + (r.warnings ? ' · ' + r.warnings[0] : ''), { duration: r.warnings ? 9000 : 4000 });
    } else toast(msg`没有替换：${r.sync.reason}。新文件已放进素材库，时间线未改动`, { duration: 9000 });
  });
  const chooseOriginal = a => {
    const input = h('input', {
      type: 'file', hidden: true, accept: a.kind + '/*',
      onchange: () => { const f = input.files[0]; input.remove(); if (f) relinkFile(a, f); },
      oncancel: () => input.remove()
    });
    document.body.append(input);
    input.click();
  };

  const importFiles = files => perform(async () => {
    let added = 0;
    for (const f of files) {
      const before = state.assets.length;
      state = await apiRaw(route + '/upload?revision=' + state.revision + '&name=' + encodeURIComponent(f.name), f, f.type || 'application/octet-stream');
      if (state.assets.length > before) added++;
    }
    if (added) {
      previewMode = 'timeline';
      toast(msg('已导入 ') + added + msg(' 个素材'));
    } else toast(msg('相同素材已在项目中'));
  });

  function showCaptionStyles() {
    rightTab = 'settings';
    group.expand('captions');
    panes.reveal('right');
    draw();
    root.querySelector('[data-group="captions"]')?.scrollIntoView({ block: 'nearest' });
  }

  function draw() {
    clearTimeout(timer);
    stopPlayback();
    root.querySelector('.ed-narration audio')?.pause();
    document.querySelectorAll('.vs-add-menu').forEach(el => el.remove());
    const prevLeftScroll = root.querySelector('.vs-left-pane .vs-pane-scroll')?.scrollTop ?? 0;
    const prevRightScroll = root.querySelector('.vs-right-pane .vs-pane-scroll')?.scrollTop ?? 0;
    const prevCenterScroll = root.querySelector('.vs-center-stage')?.scrollTop ?? 0;
    const keepLeftScroll = drawnLeftTab === leftTab;
    const keepRightScroll = drawnRightTab === rightTab;
    currentTimeline?.destroy?.();
    currentTimeline = null;

    const { plan, assets, outputs, job, revision } = state;
    const running = job?.state === 'running';
    const n = plan.clips.length;
    active = n ? Math.max(0, Math.min(active, n - 1)) : 0;
    const asset = id => assets.find(a => a.id === id);
    const layout = buildClipLayout(plan, assets);
    playhead = Math.max(0, Math.min(playhead, layout.total));

    const pick = h('input', {
      type: 'file', multiple: true, hidden: true,
      accept: 'video/*,image/*,audio/*,.srt',
      onchange: () => { if (pick.files.length) importFiles(pick.files); }
    });

    // ── Studio Header (OpenMotion top bar) ─────────────────────────────
    const sourceBadge = state.sourceDrama ? h('a', {
      class: 'vs-source-pill',
      href: `#/p/${encodeURIComponent(state.sourceDrama.projectId)}/final/${state.sourceDrama.episode}`,
      title: msg('返回原剧集成片页'),
      text: msg`来自《${state.sourceDrama.title}》第 ${state.sourceDrama.episode} 集 ↗`
    }) : null;

    const badgeText = specialty === 'mv'
      ? (template === 'gaming_montage' ? msg('🎮 游戏高光 · MV') : msg('🎵 音乐 MV'))
      : specialty === 'ad'
        ? (template === 'ecommerce' ? msg('🛍️ 电商种草 · 买量') : msg('🔥 买量广告'))
        : specialty === 'oral'
          ? msg('🎙️ 口播精剪')
          : template === 'vlog'
            ? msg('✈️ Vlog 胶片')
            : template === 'trailer'
              ? msg('🎞️ 预告片剪辑')
              : null;
    const specialtyBadge = badgeText ? h('span', { class: 'vs-source-pill', text: badgeText }) : null;

    const header = h('header', { class: 'vs-header' },
      h('div', { class: 'vs-header-left' },
        panes.button('left'),
        h('span', { class: 'vs-autosave' }, h('i', { class: 'vs-dot' }), msg`已保存 · V${revision}`),
        button(msg('剪辑偏好') + (state.learning?.candidates?.length ? ' · ' + state.learning.candidates.length : ''),
          () => perform(openLearning), running, 'small vs-learning'),
        specialtyBadge,
        sourceBadge
      ),
      h('div', { class: 'vs-header-center' },
        h('strong', { class: 'vs-project-title', text: project.title, title: project.title }),
        h('span', { class: 'vs-project-meta muted small', text: msg`${n} 段 · ${sec(state.duration)}` })
      ),
      h('div', { class: 'vs-header-right' },
        h('button', {
          type: 'button', class: 'vs-icon-btn', title: msg('撤销'),
          disabled: running || !state.canUndo,
          onclick: () => perform(async () => { state = await send('undo'); })
        }, icon('undo')),
        h('button', {
          type: 'button', class: 'vs-icon-btn', title: msg('重做'),
          disabled: running || !state.canRedo,
          onclick: () => perform(async () => { state = await send('redo'); })
        }, icon('redo')),
        h('button', {
          type: 'button', class: 'vs-icon-btn' + (!root.classList.contains('vs-hide-right') && rightTab === 'versions' ? ' is-active' : ''),
          title: msg('历史与导出版本'),
          onclick: () => { panes.reveal('right'); rightTab = 'versions'; draw(); }
        }, icon('clock'), outputs.length ? h('span', { class: 'vs-mini-count', text: String(outputs.length) }) : null),
        h('button', {
          type: 'button', class: 'vs-icon-btn', title: msg('导入本地素材'), disabled: running,
          onclick: () => pick.click()
        }, icon('upload'), h('span', { text: msg('导入') })),
        button(msg('试播'), () => exportCut('preview'), running || !n, 'small'),
        h('button', {
          type: 'button', class: 'vs-export-btn', disabled: running || !n,
          onclick: () => exportCut('final')
        }, icon('export'), h('span', { text: msg('导出') })),
        h('button', {
          type: 'button', class: 'vs-icon-btn', title: msg('多平台发布与发行包'),
          disabled: running,
          onclick: () => {
            const latestOut = outputs.findLast(o => !o.variant && o.mode === 'final') ?? outputs.findLast(o => !o.variant) ?? outputs.at(-1);
            openPublishDialog({ projectId: project.projectId, defaultMediaId: latestOut?.id ?? null });
          }
        }, icon('upload'), h('span', { text: msg('发布') })),
        panes.button('right'),
        pick
      )
    );

    // ── Shared AI helpers (preserved from previous edit-project) ───────
    const preview = clips => perform(async () => {
      state = await send('assemble', { clips });
      if (state.job?.state === 'done') { selected = state.job.results?.[0]; previewMode = 'item'; }
    });

    const tryBrief = brief => perform(async () => {
      let { auto: a } = await send('auto', { brief });
      while (a.state === 'need_visual') {
        const { sample, next } = a, count = sample.frames.length;
        const bytes = Uint8Array.from(atob(sample.image.split(',')[1]), c => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = h('canvas', { class: 'ed-pairs', width: bitmap.width, height: bitmap.height, role: 'img', 'aria-label': msg('按时间排列的原片抽帧') });
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const w = (canvas.width + 4) / sample.columns, hStep = (canvas.height + 4) / Math.ceil(count / sample.columns);
        ctx.font = 'bold 24px sans-serif';
        for (let i = 0; i < count; i++) {
          const x = i % sample.columns * w, y = Math.floor(i / sample.columns) * hStep;
          ctx.fillStyle = 'rgba(0,0,0,.75)'; ctx.fillRect(x, y, 34, 34);
          ctx.fillStyle = 'white'; ctx.fillText(String(i + 1), x + 9, y + 26);
        }
        let value = '', error = '', observations;
        while (!observations) {
          const input = await formDialog(msg('补看画面 · ') + count + msg(' 帧'), [
            { type: 'static', text: next.name + ' · ' + next.start + '–' + next.end + msg(' 秒。按从左到右、从上到下的顺序编号，从 1 开始。') },
            ...(sample.priority ? [{
              type: 'static', text: msg('本机抽查 ') + sample.priority.compared + msg(' 个区间 · ') + sample.priority.reason +
                (sample.priority.collapsed ? msg('。已折叠 ') + sample.priority.collapsed + msg(' 张相同抽帧，保留首尾。') : '。')
            }] : []),
            { type: 'frameSheet', canvas },
            { type: 'textarea', name: 'lines', value, label: msg('每行写一个动作，整组相同可只写描述'), placeholder: count > 1 ? msg('1-2 放下车票') : msg('车站全景') },
            { type: 'static', text: error || msg('只保存本机标注。「看不清」会记为已看，取消则不保存本组。') }
          ], msg('保存并继续'), { extraActions: [{ label: msg('看不清'), value: 'skip' }] });
          if (!input) return;
          value = input.lines.trim();
          if (input._action === 'skip' && !value) { observations = []; break; }
          const lines = value.split(/\n+/).map(x => x.trim());
          const rows = lines.map(line => {
            const m = line.match(/^(\d+)(?:[-–至](\d+))?\s+(.+)$/);
            if (m) return { first: Number(m[1]), last: Number(m[2] ?? m[1]), text: m[3].trim() };
            if (lines.length === 1 && !/^\d+[-–至]/.test(line)) return { first: 1, last: count, text: line };
          });
          if (input._action === 'skip') { error = msg('已有描述，清空后才能标为看不清。'); continue; }
          if (rows.length > 16 || rows.some(x => !x || !x.text || x.text.length > 180 || x.first < 1 || x.last < x.first || x.last > count)) {
            error = msg('请按“帧号 描述”填写，帧号限 1–') + count + msg('，最多 16 行，每行描述 1–180 字。'); continue;
          }
          observations = rows;
        }
        ({ auto: a } = await send('auto', { answer: { key: sample.key, observations } }));
      }
      if (a.state === 'blocked' || a.state === 'unchanged') {
        const notes = [...a.notes];
        if (a.next) notes.push(msg('待标注 · ') + a.next.name + ' ' + a.next.start + '–' + a.next.end + msg(' 秒，可在「自动粗剪」中标注下一段。'));
        await formDialog(a.state === 'unchanged' ? msg('建议保留原剪辑') : msg('暂未试剪'), notes.map(text => ({ type: 'static', text })), msg('知道了'));
        return;
      }
      if (a.state === 'done' && a.route === 'compare') {
        const { comparison } = await send('compare', { batch: a.batch, goal: a.goal });
        reviews.set(a.batch, comparison);
        if (comparison.recommended) { selected = comparison.recommended; previewMode = 'item'; rightTab = 'versions'; }
        toast(comparison.reason);
        return;
      }
      const ok = await formDialog(a.suggestion ? msg('推荐剪法') : msg('试剪方案'), a.notes.map(text => ({ type: 'static', text })), msg('生成候选'));
      if (!ok) return;
      const { auto: r } = await send('auto', { brief, token: a.token, waitMs: 0 });
      state = await api(route);
      if (r.reused) { selected = r.recommended ?? r.candidates[0].id; previewMode = 'item'; rightTab = 'versions'; toast(msg('已复用候选')); }
      else if (state.job?.state === 'done') { selected = state.job.recommended ?? state.job.results?.[0]; previewMode = 'item'; rightTab = 'versions'; }
    });

    const groups = new Map();
    for (const o of outputs) if (o.batch && o.revision === revision) (groups.get(o.batch) ?? groups.set(o.batch, []).get(o.batch)).push(o);

    async function recut(batch, mode) {
      const list = batch ? groups.get(batch) ?? [] : [];
      const choices = list.map((o, i) => [o.id, msg`第 ${i + 1} 版 · ` + label(o) + ' · ' + sec(o.duration)]);
      let current = mode === 'range'
        ? { base: list[0]?.id, donor: list[1]?.id, from: '0', to: '3' }
        : mode === 'hold' ? { action: '', extra: '0.5' }
        : { head: list[0]?.id, body: list[1]?.id, at: '3' };
      while (true) {
        const input = await formDialog(mode === 'range' ? msg('局部替换（含原声）') : mode === 'hold' ? msg('延长动作') : msg('跨版本返剪'), mode === 'range' ? [
          { type: 'static', text: msg('把替换源里这一段的画面和原声换进底版，不修改原时间线。') },
          { type: 'select', name: 'base', label: msg('底版'), options: choices, value: current.base },
          { type: 'select', name: 'donor', label: msg('替换源'), options: choices, value: current.donor },
          { name: 'from', label: msg('起始秒'), value: current.from, required: true },
          { name: 'to', label: msg('结束秒'), value: current.to, required: true }
        ] : mode === 'hold' ? [
          { type: 'static', text: msg('按已标注的动作或人物延长尾帧，不超出原片长度。') },
          { name: 'action', label: msg('动作或人物关键词'), value: current.action, placeholder: msg('例如 眼神、放下车票'), required: true },
          { name: 'extra', label: msg('延长秒数（0.1–3 秒）'), value: current.extra, required: true }
        ] : [
          { type: 'static', text: msg('只比较这一组的两个版本，不修改当前时间线。') },
          { type: 'select', name: 'head', label: msg('用这一版的开头'), options: choices, value: current.head },
          { type: 'select', name: 'body', label: msg('接这一版的后段'), options: choices, value: current.body },
          { name: 'at', label: msg('切点（秒）'), value: current.at, required: true }
        ], msg('查看方案'));
        if (!input) return;
        current = input;
        const spec = mode === 'range'
          ? { base: input.base, donor: input.donor, from: Number(input.from), to: Number(input.to) }
          : mode === 'hold' ? { action: input.action.trim(), extra: Number(input.extra) }
          : { head: input.head, body: input.body, at: Number(input.at) };
        let r;
        try { ({ recut: r } = await send('recut', { ...spec, planOnly: true })); }
        catch (e) { showError(e); continue; }
        const ok = await formDialog(msg('返剪方案 · 预计 ') + sec(r.duration), [
          { type: 'static', text: r.brief },
          ...(r.seam?.notes ?? r.notes).map(text => ({ type: 'static', text }))
        ], r.seam?.hasSmart ? msg('生成两版并比较') : msg('生成试片'), { extraActions: [{ label: msg('调整参数'), value: 'edit' }] });
        if (!ok) return;
        if (ok._action === 'edit') continue;
        return perform(async () => {
          state = await send('recut', { ...spec, token: r.token });
          if (state.reused) { selected = state.output.id; previewMode = 'item'; rightTab = 'versions'; toast(msg('已复用同一返剪试片')); }
        });
      }
    }

    const picture = picturePanel({
      state, ui: pictureUi, button, choose, wrap, url, running, submit: (op, args) => perform(async () => {
        const result = await send(op, args);
        state = op === 'recut' ? await api(route) : result;
        pictureUi.open = op === 'recut';
        pictureUi.warning = result.sync?.state === 'uncertain' ? result.sync.reason + msg('。本次未试剪，可手动指定起点。') : '';
        if (result.sync?.state === 'matched') pictureUi.selection = { base: result.base, source: result.source, range: result.range, batch: result.batch };
        if (op === 'adopt') toast(msg('已应用换画，可撤销'));
      })
    });

    // ── Center Preview Monitor & Timeline Playback ─────────────────────
    const src = previewMode === 'item'
      ? (outputs.find(o => o.id === selected) ?? assets.find(a => a.id === selected) ?? null)
      : null;
    const itemClipMatch = src && src.kind !== 'output' ? findClipForAsset(plan, layout, src.id, active) : null;
    const assetCardEls = new Map();
    const isAssetCardActive = a => previewMode === 'item'
      ? selected === a.id
      : Boolean(plan.clips[active] && plan.clips[active].id === a.id);
    const syncActiveAssetHighlight = () => {
      root.querySelectorAll('[data-motion-clip]').forEach(el => {
        el.classList.toggle('is-current', previewMode === 'timeline' && Number(el.dataset.motionClip) === active + 1);
      });
      for (const [id, el] of assetCardEls) {
        const cardAsset = asset(id);
        el.classList.toggle('is-active', Boolean(cardAsset && isAssetCardActive(cardAsset)));
      }
    };
    const selectAssetItem = assetId => {
      const target = asset(assetId);
      const same = (previewMode === 'item' && selected === assetId)
        || (previewMode === 'timeline' && plan.clips[active]?.id === assetId);
      const hit = findClipForAsset(plan, layout, assetId, active, { cycle: same });
      if (target?.kind === 'video' && hit?.source === 'direct') {
        selected = null;
        previewMode = 'timeline';
        active = hit.index;
        playhead = hit.time;
        draw();
        return;
      }
      selected = assetId;
      previewMode = 'item';
      if (hit) {
        active = hit.index;
        playhead = hit.time;
      }
      draw();
    };

    const previewFrame = h('div', { class: 'vs-preview-frame' });
    const stageVideo = h('video', { playsInline: true, preload: 'auto' });
    const stageImg = h('img', { alt: msg('预览画面'), hidden: true });
    const narration = plan.narration?.enabled !== false && plan.narration?.volume > 0 ? plan.narration : null;
    const voiceAudio = narration ? h('audio', { class: 'vs-narration-monitor', preload: 'metadata', hidden: true }) : null;
    // Native media volume tops out at one. Scale both sides of the monitor
    // mix together so a boosted voice keeps its balance against the bed.
    const monitorScale = 1 / Math.max(1, narration?.volume ?? 1);
    const voiceWindows = [];
    for (const { start, end } of narration?.cues ?? []) {
      if (voiceWindows.length && start - voiceWindows.at(-1).end <= 0.18) voiceWindows.at(-1).end = end;
      else voiceWindows.push({ start, end });
    }
    const bedGain = t => {
      if (!narration?.duckDb) return monitorScale;
      let phase = 1;
      for (const { start, end } of voiceWindows) {
        if (start > t + 0.08) break;
        phase = Math.min(phase, Math.max(0, (start - t) / 0.08, (t - end) / 0.24));
      }
      const low = 10 ** (-narration.duckDb / 20);
      return monitorScale * (low + (1 - low) * (0.5 - 0.5 * Math.cos(Math.PI * phase)));
    };
    const bgmAudio = h('audio', { preload: 'metadata', hidden: true });
    const overlayTitle = h('span', { class: 'vs-stage-badge' });

    const timeReadout = h('span', { class: 'vs-transport-time mono', text: '00:00 / 00:00' });
    const scrubRange = h('input', {
      type: 'range', class: 'vs-transport-scrub', min: 0, max: Math.max(layout.total, 0.1), step: 0.02, value: playhead,
      'aria-label': msg('播放进度')
    });
    const playToggleBtn = h('button', { type: 'button', class: 'vs-play-btn', disabled: src ? src.kind === 'image' : !n, title: msg('播放 / 暂停') }, icon('play'));
    const rateBtn = h('button', { type: 'button', class: 'vs-icon-btn mono', title: msg('切换倍速'), text: `${playbackRate}x` });
    const loopBtn = h('button', { type: 'button', class: 'vs-icon-btn' + (loopPlay ? ' is-active' : ''), title: msg('循环播放'), 'aria-pressed': String(loopPlay) }, studioIcon('loop'));

    const rowAtTime = t => {
      if (!layout.rows.length) return null;
      for (let i = layout.rows.length - 1; i >= 0; i--) {
        const r = layout.rows[i];
        if (t >= r.from && t < r.to) return r;
      }
      return layout.rows.at(-1);
    };

    let drawnActive = active;

    function syncTimelineMonitor(t, { forceSeek = false } = {}) {
      playhead = Math.max(0, Math.min(t, layout.total));
      scrubRange.value = String(playhead);
      timeReadout.textContent = `${formatClock(playhead)} / ${formatClock(layout.total)}`;

      const row = rowAtTime(playhead);
      if (!row || !row.asset) {
        currentTimeline?.setPlayhead?.(playhead, { follow: playing || forceSeek });
        stageVideo.hidden = true;
        stageImg.hidden = true;
        return;
      }
      const prevRow = row.index > 0 ? layout.rows[row.index - 1] : null;
      if (row.index !== active && previewKeepActive == null) {
        active = row.index;
        currentTimeline?.setActive?.(active);
        syncActiveAssetHighlight();
      }
      currentTimeline?.setPlayhead?.(playhead, { follow: playing || forceSeek });
      overlayTitle.textContent = `${row.index + 1}/${layout.rows.length} · ${row.asset.name}`;
      const localOut = Math.max(0, playhead - row.from);
      const playback = evaluateClipPlayback(row.clip, localOut);
      const localOffset = playback.sourceTime;
      const effSpeed = Math.max(0.1, Math.min(8, playback.instantSpeed * playbackRate));
      const overlap = Number(row.transitionOverlapIn) || 0;
      const inTransAudio = overlap >= 0.05 && localOut < overlap && (playing || localOut > 0.001);
      const transGain = inTransAudio ? Math.max(0, Math.min(1, localOut / overlap)) : 1;
      const fadeGain = evaluateAudioFadeGain(row.clip, localOut, row.duration);
      const bed = bedGain(playhead);
      if (voiceAudio) {
        // The WAV includes all silent gaps and follows output time, not the
        // source clip's in-point or speed. Never loop a shorter voice stem.
        voiceAudio.volume = Math.min(1, narration.volume * monitorScale);
        voiceAudio.playbackRate = playbackRate;
        const ended = Number.isFinite(voiceAudio.duration) && playhead >= voiceAudio.duration;
        if (ended) voiceAudio.pause();
        else {
          if (forceSeek || (voiceAudio.readyState && !voiceAudio.seeking && Math.abs(voiceAudio.currentTime - playhead) > 0.12)) {
            voiceAudio.currentTime = playhead;
          }
          if (playing && voiceAudio.paused && !voiceAudio.error) voiceAudio.play().catch(() => {});
        }
      }

      if (row.asset.kind === 'video') {
        stageImg.hidden = true;
        stageVideo.hidden = false;
        const srcUrl = url(row.clip.id);
        stageVideo.dataset.pendingOffset = String(localOffset);
        const seekStage = () => {
          const target = Number(stageVideo.dataset.pendingOffset) || 0;
          const cap = Number.isFinite(stageVideo.duration) && stageVideo.duration > 0 ? Math.max(0, stageVideo.duration - 0.02) : target;
          try { stageVideo.currentTime = Math.min(target, cap); } catch {}
        };
        const clipVol = Math.max(0, Math.min(1, (row.clip.volume ?? 1) * bed * fadeGain * transGain));
        if (stageVideo.dataset.clipKey !== row.clip.id) {
          stageVideo.dataset.clipKey = row.clip.id;
          stageVideo.src = srcUrl;
          stageVideo.onloadedmetadata = () => {
            seekStage();
            stageVideo.playbackRate = effSpeed;
            stageVideo.volume = clipVol;
            if (playing && stageVideo.isConnected && !stageVideo.hidden) stageVideo.play().catch(() => {});
          };
        } else {
          stageVideo.playbackRate = effSpeed;
          stageVideo.volume = clipVol;
          const driftTol = playback.hasCurve ? 0.16 : 0.25;
          if (stageVideo.readyState >= 1 && (forceSeek || Math.abs(stageVideo.currentTime - localOffset) > driftTol)) {
            seekStage();
          }
          if (playing && stageVideo.paused) stageVideo.play().catch(() => {});
        }
      } else {
        stageVideo.pause();
        stageVideo.hidden = true;
        stageImg.hidden = false;
        const srcUrl = url(row.clip.id);
        if (stageImg.dataset.clipKey !== row.clip.id) {
          stageImg.dataset.clipKey = row.clip.id;
          stageImg.src = srcUrl;
        }
      }

      if (plan.music) {
        const musicUrl = url(plan.music);
        if (bgmAudio.dataset.key !== plan.music) {
          bgmAudio.dataset.key = plan.music;
          bgmAudio.src = musicUrl;
        }
        bgmAudio.volume = Math.max(0, Math.min(1, (plan.volume ?? 0.18) * bed));
        bgmAudio.playbackRate = playbackRate;
        const mTarget = (plan.musicStart || 0) + playhead;
        if (forceSeek && bgmAudio.readyState >= 1 && Number.isFinite(bgmAudio.duration) && bgmAudio.duration > 0) {
          try { bgmAudio.currentTime = mTarget % bgmAudio.duration; } catch {}
        }
        if (playing && bgmAudio.paused) bgmAudio.play().catch(() => {});
      }
      currentStage?.sync(playhead, row, { prevRow, playing });
    }

    function pauseMonitor() {
      stopPlayback();
      bgmAudio.pause();
      currentStage?.pause?.();
      playToggleBtn.replaceChildren(icon('play'));
    }

    function createMotionClip() {
      if (locked || running) return;
      pauseMonitor();
      openMotionComposer({
        projectTitle: project.title, plan, assets, active, trackLocked: trackPrefs.lockedV,
        previewFrame: data => send('webMotionPreview', data),
        submit: async data => {
          if (locked || !root.isConnected || state.revision !== revision) throw new Error(msg('剪辑已有变化，请重新打开动效窗口。'));
          await perform(async () => {
            state = await send('webMotion', data);
            leftTab = 'compositions';
            motionUi.section = data.insert ? 'timeline' : 'saved';
            if (data.insert) {
              active = data.at;
              const row = buildClipLayout(state.plan, state.assets).rows[active];
              // Show a readable frame after the title fades in.
              playhead = row ? row.from + Math.min(0.75, (row.to - row.from) / 2) : 0;
              previewMode = 'timeline';
            } else {
              selected = state.created.id;
              previewMode = 'item';
            }
          }, { inlineError: true });
        }
      });
    }

    function startTimelinePlayback({ from = null, stopAt = null, keepActive = null } = {}) {
      if (!layout.rows.length) return;
      root.querySelector('.ed-narration audio')?.pause();
      if (from != null) playhead = Math.max(0, Math.min(from, layout.total));
      else if (playhead >= layout.total - 0.03) playhead = 0;
      playing = true;
      previewStopAt = stopAt != null ? Math.max(playhead, Math.min(stopAt, layout.total)) : null;
      previewKeepActive = keepActive;
      lastTick = performance.now();
      playToggleBtn.replaceChildren(icon('pause'));
      syncTimelineMonitor(playhead, { forceSeek: true });
      const tick = now => {
        if (!playing || !root.isConnected) { stopPlayback(); return; }
        const dt = Math.min(0.1, (now - lastTick) / 1000);
        lastTick = now;
        const nextT = playhead + dt * playbackRate;
        if (previewStopAt != null && nextT >= previewStopAt) {
          const finalT = previewStopAt;
          const keep = previewKeepActive;
          stopPlayback();
          bgmAudio.pause();
          currentStage?.pause?.();
          playToggleBtn.replaceChildren(icon('play'));
          syncTimelineMonitor(finalT, { forceSeek: true });
          if (keep != null && keep !== active) {
            active = Math.max(0, Math.min(keep, layout.rows.length - 1));
            currentTimeline?.setActive?.(active);
            syncActiveAssetHighlight();
          }
          if (active !== drawnActive) draw();
          return;
        }
        if (nextT >= layout.total) {
          if (loopPlay && previewStopAt == null) {
            syncTimelineMonitor(0, { forceSeek: true });
          } else {
            syncTimelineMonitor(layout.total, { forceSeek: true });
            stopPlayback();
            bgmAudio.pause();
            currentStage?.pause?.();
            playToggleBtn.replaceChildren(icon('play'));
            if (active !== drawnActive) draw();
            return;
          }
        } else {
          syncTimelineMonitor(nextT, { forceSeek: false });
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    }

    function togglePlay() {
      root.querySelector('.ed-narration audio')?.pause();
      if (previewMode === 'item') {
        const el = previewFrame.querySelector('video, audio');
        if (!el) return;
        if (el.paused) el.play().catch(() => {});
        else el.pause();
        return;
      }
      if (!layout.rows.length) return;
      if (playing) {
        stopPlayback();
        bgmAudio.pause();
        currentStage?.pause?.();
        playToggleBtn.replaceChildren(icon('play'));
        if (active !== drawnActive) draw();
        return;
      }
      startTimelinePlayback();
    }

    playToggleBtn.onclick = togglePlay;
    rateBtn.onclick = () => {
      const rates = [0.5, 1, 1.5, 2];
      playbackRate = rates[(rates.indexOf(playbackRate) + 1) % rates.length];
      rateBtn.textContent = `${playbackRate}x`;
      if (previewMode === 'item') {
        const el = previewFrame.querySelector('video, audio');
        if (el) el.playbackRate = playbackRate;
      }
    };
    loopBtn.onclick = () => {
      loopPlay = !loopPlay;
      loopBtn.classList.toggle('is-active', loopPlay); loopBtn.setAttribute('aria-pressed', String(loopPlay));
      if (previewMode === 'item') {
        const el = previewFrame.querySelector('video, audio');
        if (el) el.loop = loopPlay;
      }
    };

    let itemReview = null;
    let repairCompareBar = null;

    let layerBar = null;
    if (previewMode === 'item' && src) {
      currentStage?.destroy();
      currentStage = null;
      if (src.kind === 'image') {
        previewFrame.append(h('img', { src: url(src.id), alt: src.name || '' }));
        timeReadout.textContent = msg('图片素材');
        scrubRange.disabled = true;
      } else {
        const el = h(src.kind === 'audio' ? 'audio' : 'video', {
          controls: true, preload: 'metadata', playsInline: true, src: url(src.id)
        });
        el.playbackRate = playbackRate;
        el.loop = loopPlay;
        const syncItemPlayhead = () => {
          const t = Number(el.currentTime) || 0;
          if (itemClipMatch) {
            const row = layout.rows[itemClipMatch.index];
            if (!row) return;
            const tlTime = itemClipMatch.source === 'direct'
              ? Math.max(row.from, Math.min(row.to, row.from + (t - row.clip.start) / (row.clip.speed || 1)))
              : row.from + (row.duration > 0 ? (t % row.duration) : 0);
            playhead = tlTime;
            currentTimeline?.setPlayhead?.(tlTime, { follow: true });
          } else if (src.kind === 'output' && !src.variant && src.revision === revision && layout.total > 0) {
            const tlTime = Math.max(0, Math.min(t, layout.total));
            playhead = tlTime;
            const row = rowAtTime(tlTime);
            if (row && row.index !== active) {
              active = row.index;
              currentTimeline?.setActive?.(active);
            }
            currentTimeline?.setPlayhead?.(tlTime, { follow: true });
          }
        };
        el.onloadedmetadata = () => {
          scrubRange.max = String(el.duration || 0.1);
          timeReadout.textContent = `${formatClock(el.currentTime)} / ${formatClock(el.duration || 0)}`;
        };
        el.ontimeupdate = () => {
          scrubRange.value = String(el.currentTime);
          timeReadout.textContent = `${formatClock(el.currentTime)} / ${formatClock(el.duration || 0)}`;
          syncItemPlayhead();
        };
        el.onplay = () => playToggleBtn.replaceChildren(icon('pause'));
        el.onpause = () => playToggleBtn.replaceChildren(icon('play'));
        scrubRange.oninput = () => { el.currentTime = Number(scrubRange.value); syncItemPlayhead(); };
        previewFrame.append(el);

        const choices = [...outputs].reverse().concat(assets.filter(a => a.kind === 'video')).filter(a => a.id !== src.id);
        if (src.variant?.repair) {
          const sibling = choices.find(o => o.batch === src.batch);
          if (sibling) {
            const start = state.plan.clips.slice(0, src.variant.repair.clip - 1).reduce((t, c) => t + (c.end - c.start) / c.speed, 0);
            if (src.revision === revision) el.onloadedmetadata = () => { el.currentTime = start; };
            repairCompareBar = h('div', { class: 'ed-bar' }, button(src.variant.repair.original ? msg('同位置看修复后') : msg('同位置看修复前'), () => {
              const at = el.currentTime, wasPlaying = !el.paused;
              el.pause();
              selected = sibling.id;
              draw();
              const next = root.querySelector('.vs-preview-frame video');
              if (next) next.onloadedmetadata = () => { next.currentTime = at; if (wasPlaying) next.play().catch(() => {}); };
            }));
          }
        }
        itemReview = reviewPanel(src, previewFrame, choices, send, button);
      }
    } else if (layout.rows.length) {
      ensureCuesLoaded();
      if (voiceAudio) {
        voiceAudio.src = url(narration.assetId);
        previewFrame.append(voiceAudio);
      }
      previewFrame.append(bgmAudio, overlayTitle);
      layerBar = h('div', { class: 'vs-layer-bar', role: 'toolbar', 'aria-label': msg('当前画面图层') });
      const renderLayerBar = layers => {
        layerBar.replaceChildren(h('span', { class: 'vs-layer-bar-label', text: msg('图层') }));
        const ordered = [...layers].reverse();
        for (const l of ordered) {
          const levelTag = `L${l.level}`;
          const isSel = l.key === selectedLayerKey;
          const chip = h('span', {
            class: 'vs-layer-chip' + (isSel ? ' is-active' : '') + (l.hidden ? ' is-hidden' : ''),
            title: l.editableText ? msg('单击选中，双击画面原位改字') : l.draggable ? msg('单击选中，在画面直接拖动调整') : l.label,
            onclick: () => {
              selectedLayerKey = l.key;
              selectedLayerObj = l;
              currentStage?.setSelectedLayerKey(l.key);
              rightTab = 'clip';
              panes.reveal('right');
              draw();
            }
          },
            h('span', { class: 'mono', text: levelTag }),
            h('span', { text: l.label }),
            (l.level > 1 || l.level === 0) ? h('button', {
              type: 'button',
              class: 'vs-layer-eye',
              title: l.hidden ? msg('显示该层预览') : msg('隐藏该层预览'),
              text: l.hidden ? msg('隐') : msg('显'),
              onclick: e => {
                e.stopPropagation();
                if (hiddenLayerKinds.has(l.kind)) hiddenLayerKinds.delete(l.kind);
                else hiddenLayerKinds.add(l.kind);
                draw();
              }
            }) : null,
            l.kind === 'motion' ? h('button', {
              type: 'button',
              class: 'vs-layer-remove',
              title: msg('移除动效层'),
              'aria-label': msg('移除动效层'),
              text: '×',
              disabled: running,
              onclick: e => {
                e.stopPropagation();
                removeMotionOverlay(l.id);
              }
            }) : null
          );
          layerBar.append(chip);
        }
      };

      currentStage?.destroy();
      currentStage = createLayeredStage({
        revision: state.revision,
        captionLayout: state.outputs.findLast(o=>o.revision===state.revision&&!o.variant&&o.captionLayout)?.captionLayout,
        frame: previewFrame,
        stageVideo,
        stageImg,
        plan,
        assets,
        url,
        cues: cachedCues,
        notes: state.notes ?? [],
        focusedNoteId,
        selectedLayerKey,
        hiddenKinds: hiddenLayerKinds,
        pointMode,
        compareOriginal,
        running,
        getPlayhead: () => playhead,
        getRow: () => rowAtTime(playhead),
        callbacks: {
          onPause: pauseMonitor,
          onLayersChange: layers => {
            renderLayerBar(layers);
            if (selectedLayerKey) {
              const found = layers.find(x => x.key === selectedLayerKey) ?? null;
              if (found) selectedLayerObj = found;
            }
          },
          onSelectLayer: layer => {
            const changed = selectedLayerKey !== layer.key;
            selectedLayerKey = layer.key;
            selectedLayerObj = layer;
            if (layer.clipIndex != null && layer.clipIndex !== active) active = layer.clipIndex;
            if (changed && layer.level > 1) {
              rightTab = 'clip';
              panes.reveal('right');
              draw();
            }
          },
          onFocusNote: note => {
            focusedNoteId = note.id;
            rightTab = 'notes';
            playhead = note.time;
            if (note.clip != null && note.clip <= plan.clips.length) active = note.clip - 1;
            pauseMonitor();
            draw();
          },
          onCommitPictureRect: (clipIdx, pictureRect) => patch({ op: 'set', clip: clipIdx + 1, pictureRect }, clipIdx),
          onCommitLayer: (id, vals) => patch({ op: 'layer_update', id, ...vals }),
          onCommitCalloutAnchor: (idx, anchor) => {
            const next = (plan.callouts ?? []).map((c, i) => (i === idx ? { ...c, anchor } : c));
            patch({ op: 'settings', callouts: next });
          },
          onSaveCalloutText: (idx, { title, body }) => {
            const next = (plan.callouts ?? []).map((c, i) => {
              if (i !== idx) return c;
              const copy = { ...c, title };
              if (body) copy.body = body; else delete copy.body;
              return copy;
            });
            patch({ op: 'settings', callouts: next });
          },
          onCommitCaptionPosition: position => {
            const base = plan.captionStyle && plan.captionStyle.preset !== 'none'
              ? plan.captionStyle
              : { preset: 'minimal_bar' };
            patch({ op: 'settings', captionStyle: { ...base, position } });
          },
          onCommitCropFocus: (clipIdx, focusX, focusY) => patch({ op: 'set', clip: clipIdx + 1, focusX, focusY }, clipIdx),
          onSaveWebMotionText: (clipIdx, wm) => perform(async () => {
            state = await send('webMotion', {
              template: wm.template,
              theme: wm.theme,
              title: wm.title,
              subtitle: wm.subtitle,
              duration: wm.duration,
              aspectRatio: wm.aspectRatio,
              replaceClip: clipIdx + 1
            });
            toast(msg('已更新 HTML 动效文字并替换原位'));
          }),
          onEditCaption: () => {
            leftTab = 'captions';
            panes.reveal('left');
            showCaptionStyles();
            toast(msg('已在左侧打开文稿、右侧打开字幕样式，也可直接拖字幕调整高度'));
          },
          onSubmitPointNote: async ({ clip, time, sourceTime, box, layer, text, dispatch }) => {
            await perform(async () => {
              const res = await send('note', { action: 'add', clip, time, sourceTime, box, layer, text });
              state = res;
              focusedNoteId = res.note?.id ?? null;
              pointMode = false;
              rightTab = 'notes';
              if (res.note) {
                if (dispatch) {
                  await dispatchNoteToAgent(res.note);
                } else {
                  const copied = await copyToClipboard(formatNoteReference(res.note, project.title));
                  toast(copied ? msg('已保存批注并复制到剪贴板，可直接粘贴给 Agent') : msg('已保存批注，Agent 读取本作品时自动可见'));
                }
              }
            });
          }
        }
      });

      scrubRange.oninput = () => {
        stopPlayback();
        bgmAudio.pause();
        playToggleBtn.replaceChildren(icon('play'));
        syncTimelineMonitor(Number(scrubRange.value), { forceSeek: true });
      };
      scrubRange.onchange = () => {
        if (!playing && active !== drawnActive) draw();
      };
      const autoReq = pendingAutoPreview;
      pendingAutoPreview = null;
      const autoWin = autoReq ? computeEffectPreviewWindow(layout, autoReq.clipIndex, autoReq, playhead) : null;
      if (autoWin?.play) {
        startTimelinePlayback({ from: autoWin.start, stopAt: autoWin.stopAt, keepActive: autoReq.clipIndex });
      } else if (autoWin) {
        syncTimelineMonitor(autoWin.start, { forceSeek: true });
      } else {
        syncTimelineMonitor(playhead, { forceSeek: true });
      }
    } else {
      currentStage?.destroy();
      currentStage = null;
      previewFrame.append(
        h('div', { class: 'vs-empty-stage' },
          icon('studio'),
          h('b', { text: msg('拖入素材开始剪辑') }),
          h('span', { class: 'muted small', text: msg('支持视频、图片、音频和 SRT 字幕') }),
          h('div', { class: 'vs-empty-actions' },
            button(msg('导入本地素材'), () => pick.click(), running, 'primary'),
            button(msg('添加动效'), createMotionClip, running)
          )
        )
      );
    }

    const previewStatusStrip = running ? h('div', { class: 'vs-job-banner', role: 'status' },
      h('span', { text: msg`正在处理：${job.step || msg('任务执行中…')}` }),
      button(msg('取消任务'), () => perform(async () => { state = await send('cancel', { id: job.id }); }), false, 'small danger')
    ) : (job?.state === 'failed' ? h('div', { class: 'vs-job-banner is-error', role: 'status' },
      h('span', { text: msg('上次任务失败：') + (job.error || msg('未知错误')) })
    ) : null);

    const openNotes = (state.notes ?? []).filter(x => !x.resolved);
    const compareBtn = previewMode === 'timeline' && n ? h('button', {
      type: 'button',
      class: 'vs-icon-btn vs-compare-btn' + (compareOriginal ? ' is-active' : ''),
      'aria-pressed': String(compareOriginal),
      title: msg('对比无调色/无特效原片 (\\)'),
      onclick: () => {
        compareOriginal = !compareOriginal;
        compareBtn.classList.toggle('is-active', compareOriginal);
        compareBtn.setAttribute('aria-pressed', String(compareOriginal));
        currentStage?.setCompareOriginal?.(compareOriginal);
      }
    }, studioIcon('compare'), h('span', { text: msg('原片对比') })) : null;

    const previewBar = h('div', { class: 'vs-preview-bar' },
      h('div', { class: 'vs-preview-bar-left' },
        h('span', { class: 'vs-preview-pill' + (previewMode === 'timeline' ? ' is-live' : ''), text: previewMode === 'timeline' ? msg('时间轴预览') : (src?.kind === 'output' ? msg('导出预览 · ') + label(src) : msg('素材预览 · ') + (src?.name || '')) }),
        previewMode === 'item' && n ? button(msg('回到时间线预览'), () => { previewMode = 'timeline'; selected = null; draw(); }, false, 'small') : null,
        previewMode === 'timeline' && n ? h('button', {
          type: 'button',
          class: 'btn small' + (pointMode ? ' primary' : ''),
          disabled: running,
          title: msg('在画面拖拽框选或点击，生成带时间码和坐标的修改批注给 Agent'),
          text: pointMode ? msg('框选画面中… (Esc)') : (openNotes.length ? msg`指着说 (${openNotes.length})` : msg('指着说')),
          onclick: () => {
            pointMode = !pointMode;
            if (pointMode) pauseMonitor();
            draw();
          }
        }) : null
      ),
      h('div', { class: 'vs-preview-bar-right' },
        compareBtn,
        panes.button('focus'),
        src?.kind === 'output' ? button(msg('多平台发布'), () => openPublishDialog({ projectId: project.projectId, defaultMediaId: src.id }), running, 'small') : null,
        src?.kind === 'output' ? h('a', { class: 'btn small', href: url(src.id), download: project.title + '-' + label(src) + '.mp4', text: msg('下载 MP4') }) : null
      )
    );

    const agentDiff = state.agentDiff ?? null;
    const aiDiffParts = agentDiff ? [
      agentDiff.clips?.length ? msg`${agentDiff.clips.length} 段画面` : null,
      agentDiff.removedCount ? msg`删去 ${agentDiff.removedCount} 段` : null,
      ...(agentDiff.settingsChanged ?? []).map(s => msg(s.label))
    ].filter(Boolean) : [];
    const aiDiffBanner = agentDiff && aiDiffParts.length ? h('div', { class: 'vs-ai-diff-banner', role: 'status' },
      h('span', { class: 'vs-ai-diff-summary' },
        h('i', { class: 'vs-ai-diff-dot' }),
        h('strong', { text: msg`Agent 刚改了 ${aiDiffParts.join('、')}` }),
        h('span', { class: 'muted mono small', text: `V${agentDiff.baseRevision} → V${agentDiff.agentRevision}` })
      ),
      h('div', { class: 'vs-ai-diff-actions' },
        agentDiff.clips?.length ? button(msg('看下一处'), () => {
          aiDiffCursor = (aiDiffCursor + 1) % agentDiff.clips.length;
          const target = agentDiff.clips[aiDiffCursor];
          active = target.index;
          rightTab = 'clip';
          inspectorContextLabel = null;
          selected = null;
          previewMode = 'timeline';
          playhead = layout.rows[target.index]?.from ?? 0;
          panes.reveal('right');
          draw();
        }, false, 'small') : null,
        button(msg('撤销全部 AI 改动'), () => perform(async () => {
          state = await send('restore', { revision: agentDiff.baseRevision });
          toast(msg`已恢复到 Agent 改动前版本 V${agentDiff.baseRevision}`);
        }), running, 'small'),
        button(msg('知道了'), () => perform(async () => {
          state = await send('dismiss_agent_diff');
        }), running, 'small')
      )
    ) : null;

    const transport = h('div', { class: 'vs-transport' },
      scrubRange,
      h('div', { class: 'vs-transport-row' },
        timeReadout,
        h('div', { class: 'vs-transport-center' },
          h('button', {
            type: 'button', class: 'vs-icon-btn', title: msg('上一段'), disabled: !n,
            onclick: () => {
              const next = Math.max(0, active - 1);
              active = next;
              selected = null;
              previewMode = 'timeline';
              playhead = layout.rows[next]?.from ?? 0;
              draw();
            }
          }, studioIcon('prev')),
          playToggleBtn,
          h('button', {
            type: 'button', class: 'vs-icon-btn', title: msg('下一段'), disabled: !n,
            onclick: () => {
              const next = Math.min(n - 1, active + 1);
              active = next;
              selected = null;
              previewMode = 'timeline';
              playhead = layout.rows[next]?.from ?? 0;
              draw();
            }
          }, studioIcon('next'))
        ),
        h('div', { class: 'vs-transport-right' }, rateBtn, loopBtn)
      )
    );

    const centerStage = h('section', { class: 'vs-center-stage' },
      previewBar,
      layerBar,
      aiDiffBanner,
      previewStatusStrip,
      previewFrame,
      transport,
      repairCompareBar,
      itemReview
    );

    // ── Left Resource Browser (Compositions / Assets / Captions / AI) ──
    const leftTabBar = studioTabs(root, 'left', leftTab, [
      ['assets', msg('素材'), 'assets', msg`素材 ${assets.length}`],
      ['special', msg('专项'), 'studio', specialty === 'mv' ? msg('MV 专项') : specialty === 'ad' ? msg('买量专项') : msg('专项')],
      ['compositions', msg('动效'), 'layers'],
      ['captions', msg('文稿'), 'script', specialty === 'oral' ? msg('口播文稿') : msg('文稿')],
      ['ai', msg('智能'), 'spark']
    ], id => { leftTab = id; draw(); });

    const leftBody = h('div', { class: 'vs-pane-scroll' });

    if (leftTab === 'assets') {
      let openAddMenu = null;
      const closeAddMenu = () => {
        if (openAddMenu) {
          openAddMenu.cleanup();
          openAddMenu = null;
        }
      };
      const runAddAction = (a, act) => {
        if (act.kind === 'set_key_bg') {
          const targetClip = plan.clips[act.clipIndex];
          const prevKey = targetClip?.fx?.key ?? { color: 'green', similarity: 0.14, blend: 0.08, despill: true };
          const nextKey = { ...prevKey, background: a.id };
          delete nextKey.backdrop;
          const nextFx = { ...(targetClip?.fx ?? {}), key: nextKey };
          selectedLayerKey = `backdrop:${act.clipIndex}`;
          patch({
            op: 'set',
            clip: act.clipIndex + 1,
            ...(targetClip?.fit === 'blur' ? { fit: 'pad' } : {}),
            fx: nextFx
          }, act.clipIndex);
        } else if (act.kind === 'add_layer') {
          patch({
            op: 'layer_add',
            layer: { assetId: a.id, start: act.start, end: act.end, x: 0.5, y: 0.5, scale: 0.45 }
          }, act.clipIndex);
        } else if (act.kind === 'set_picture') {
          selectedLayerKey = `picture:${act.clipIndex}`;
          patch({ op: 'set', clip: act.clipIndex + 1, picture: a.id }, act.clipIndex);
        } else if (act.kind === 'insert_after') {
          patch({ op: 'insert', id: a.id, to: act.to }, act.nextActive);
        } else {
          patch({ op: 'insert', id: a.id }, act.nextActive ?? n);
        }
      };
      const showAddMenu = (btn, a) => {
        const actions = assetAddActions({ asset: a, plan, layout, active });
        if (!actions.length) {
          toast(msg('主画面轨已锁定，请先解锁再添加素材'));
          return;
        }
        if (actions.length === 1) {
          runAddAction(a, actions[0]);
          return;
        }
        const same = openAddMenu?.btn === btn;
        closeAddMenu();
        if (same) return;
        const menu = h('div', { class: 'vs-add-menu', role: 'menu' }, actions.map(act =>
          h('button', {
            type: 'button',
            role: 'menuitem',
            class: 'vs-add-menu-item' + (act.primary ? ' is-primary' : ''),
            text: act.label,
            onclick: () => { closeAddMenu(); runAddAction(a, act); }
          })
        ));
        document.body.append(menu);
        const r = btn.getBoundingClientRect();
        const mw = menu.offsetWidth || 190;
        const mh = menu.offsetHeight || 160;
        const left = Math.max(8, Math.min(window.innerWidth - mw - 8, r.left));
        const top = (r.bottom + 4 + mh <= window.innerHeight - 8) ? (r.bottom + 4) : Math.max(8, r.top - mh - 4);
        menu.style.left = `${Math.round(left)}px`;
        menu.style.top = `${Math.round(top)}px`;
        const onDocDown = ev => { if (!menu.contains(ev.target) && !btn.contains(ev.target)) closeAddMenu(); };
        const onKey = ev => { if (ev.key === 'Escape') closeAddMenu(); };
        window.addEventListener('pointerdown', onDocDown, true);
        window.addEventListener('keydown', onKey, true);
        openAddMenu = {
          btn,
          cleanup: () => {
            window.removeEventListener('pointerdown', onDocDown, true);
            window.removeEventListener('keydown', onKey, true);
            menu.remove();
          }
        };
      };
      const { items: filteredAssets, counts: assetCounts } = filterAssets(assets, plan, {
        filter: assetFilter,
        lyrics: state.lyrics
      });
      const historyOnlySet = new Set(state.historyOnlyAssetIds ?? []);
      const removeSingleUnused = async (a, dup) => {
        const displayName = dup?.isDuplicateName ? `${a.name} (${dup.versionTag})` : a.name;
        const inHistory = historyOnlySet.has(a.id);
        const body = inHistory
          ? msg`将从本工程移除未用素材「${displayName}」。该素材被早期撤销记录引用，移除后将同步清理依赖它的历史快照；当前时间线、已导出成片与项目外的原文件不受影响。`
          : msg`将从本工程移除未用素材「${displayName}」。当前时间线、已导出成片与项目外的原文件不受影响。`;
        const ok = await confirmDialog(msg('移除未用素材'), body, msg('确认移除'), { danger: true });
        if (!ok) return;
        await perform(async () => {
          const out = await send('remove_assets', { ids: [a.id], pruneHistory: inHistory });
          state = out;
          if (out.removed?.length) toast(msg`已移除 ${out.removed.length} 份未用素材`);
        });
      };
      const pruneAllUnused = async () => {
        const unusedCount = assetCounts.unused;
        if (!unusedCount) return;
        const histCount = assets.filter(a => !assetUsageSummary(plan, a.id, state.lyrics).used && historyOnlySet.has(a.id)).length;
        const body = histCount
          ? msg`将从本工程移除 ${unusedCount} 份未用素材（其中 ${histCount} 份被早期撤销记录引用，移除后将同步清理依赖它们的历史快照）。当前时间线、已导出成片与项目外的原文件不受影响。`
          : msg`将从本工程移除 ${unusedCount} 份未用素材。当前时间线、已导出成片与项目外的原文件不受影响。`;
        const ok = await confirmDialog(msg('清理未用素材'), body, msg('确认移除'), { danger: true });
        if (!ok) return;
        await perform(async () => {
          const out = await send('remove_assets', { unused: true, pruneHistory: histCount > 0 });
          state = out;
          if (assetFilter === 'unused') assetFilter = 'all';
          if (out.removed?.length) toast(msg`已移除 ${out.removed.length} 份未用素材`);
        });
      };
      const importButton = h('button', { type: 'button', class: 'small vs-import', disabled: running,
        onclick: () => pick.click() }, icon('upload'), msg('导入素材'));
      const actions = h('div', { class: 'vs-pane-actions vs-library-actions' }, importButton,
        h('button', { type: 'button', class: 'small', disabled: running, onclick: createMotionClip }, icon('spark'), msg('添加动效')),
        assetCounts.unused > 0 ? h('button', {
          type: 'button', class: 'vs-icon-btn vs-clean-unused', disabled: running,
          title: msg('移除当前未使用的旧版本或闲置素材'), 'aria-label': msg`清理未用 (${assetCounts.unused})`,
          onclick: pruneAllUnused
        }, studioIcon('remove'), h('span', { class: 'sr-only-copy', text: msg`清理未用 (${assetCounts.unused})` })) : null
      );
      if (assets.length) {
        const thumbnail = libraryThumbnails(leftBody);
        const filters = h('div', { class: 'vs-asset-filter', role: 'group', 'aria-label': msg('素材筛选') },
          [
            ['all', msg`全部 ${assetCounts.all}`],
            ['used', msg`已用 ${assetCounts.used}`],
            ['unused', msg`未用 ${assetCounts.unused}`]
          ].map(([key, labelText]) => h('button', {
            type: 'button',
            class: 'vs-filter-pill' + (assetFilter === key ? ' is-active' : ''),
            'aria-pressed': String(assetFilter === key),
            text: labelText,
            onclick: () => { assetFilter = key; draw(); }
          }))
        );
        const cards = filteredAssets.map(({ asset: a, usage, dup }) => {
          const cardTitle = dup?.isDuplicateName
            ? `${a.name} · ${msg`同名素材第 ${dup.versionIndex} 版（共 ${dup.versionTotal} 版）`} (#${a.id.slice(0, 8)})`
            : a.name;
          const card = h('div', {
            'data-search': a.name, 'data-kind': a.kind,
            draggable: !running,
            class: 'vs-asset-card' + (isAssetCardActive(a) ? ' is-active' : ''),
            ondragstart: e => {
              if (running) { e.preventDefault(); return; }
              draggedAsset = a;
              card.classList.add('is-dragging');
              if (e.dataTransfer) {
                e.dataTransfer.effectAllowed = 'copy';
                e.dataTransfer.setData('application/x-ob-asset', JSON.stringify({ id: a.id, kind: a.kind, name: a.name }));
              }
            },
            ondragend: () => {
              draggedAsset = null;
              card.classList.remove('is-dragging');
            },
            ondblclick: e => {
              if (running || e.target?.closest?.('.vs-asset-card-actions')) return;
              insertAssetAtPlayhead(a);
            }
          },
            h('button', {
              type: 'button', class: 'vs-asset-main', disabled: a.kind === 'subtitle',
              title: [cardTitle, ...usage.badges, msg('双击插入到播放头，或拖到时间线')].join(' · '),
              onclick: () => selectAssetItem(a.id)
            },
              h('span', { class: 'vs-asset-kind', title: a.webMotion ? msg('动效') : kinds[a.kind] },
                icon(a.webMotion ? 'code' : a.kind === 'image' ? 'assets' : a.kind === 'video' ? 'final' : a.kind === 'audio' ? 'music' : 'captions'),
                a.kind === 'image' ? h('img', { loading: 'lazy', src: url(a.id), alt: '', onerror: e => e.target.remove() })
                  : a.kind === 'video' ? thumbnail(ready => loadFilmstrip(a, url(a.id), ready)) : null,
                a.duration ? h('span', { class: 'vs-asset-duration', text: sec(a.duration) }) : null),
              h('span', { class: 'vs-asset-info' },
                h('span', { class: 'vs-asset-title' },
                  h('strong', { text: a.name }),
                  dup?.isDuplicateName ? h('span', {
                    class: 'vs-version-pill' + (dup.isLatestVersion ? ' is-latest' : ''),
                    title: msg`同名素材第 ${dup.versionIndex} 版（共 ${dup.versionTotal} 版）`,
                    text: dup.versionTag
                  }) : null
                ),
                h('small', { text: a.duration ? sec(a.duration) + (a.width ? ` · ${a.width}×${a.height}` : '') : msg`${a.count ?? 0} 条字幕` }),
                h('span', { class: 'vs-asset-usage' },
                  usage.used
                    ? usage.badges.map(b => h('span', { class: 'vs-usage-pill is-used', text: b }))
                    : h('span', { class: 'vs-usage-pill', text: msg('未用') })
                )
              )
            ),
            h('span', { class: 'vs-asset-card-actions' },
              ['video', 'image'].includes(a.kind)
                ? h('button', {
                  type: 'button', class: 'vs-icon-btn',
                  title: n ? msg`合并到第 ${active + 1} 段或加入时间线` : msg('加入时间线'),
                  disabled: running, 'aria-label': msg('加入时间线'),
                  onclick: e => showAddMenu(e.currentTarget, a)
                }, icon('plus'))
                : (a.kind === 'audio'
                  ? h('button', { type: 'button', class: 'vs-icon-btn', title: msg('设为背景音乐'), disabled: running, text: msg('配乐'), onclick: () => patch({ op: 'settings', music: a.id }) })
                  : h('button', { type: 'button', class: 'vs-icon-btn', title: msg('设为字幕轨'), disabled: running, text: msg('选用'), onclick: () => patch({ op: 'settings', subtitle: a.id }) })),
              usage.used && ['video', 'image'].includes(a.kind) && !a.webMotion ? h('button', {
                type: 'button', class: 'vs-icon-btn',
                title: msg('换成原始文件，保留剪辑、字幕和动效'),
                'aria-label': msg('替换原片'),
                disabled: running,
                onclick: () => chooseOriginal(a)
              }, studioIcon('loop')) : null,
              !usage.used ? h('button', {
                type: 'button', class: 'vs-icon-btn is-danger',
                title: msg('移除未用素材'),
                'aria-label': msg('移除未用素材'),
                disabled: running,
                onclick: () => removeSingleUnused(a, dup)
              }, icon('close')) : null
            )
          );
          assetCardEls.set(a.id, card);
          return card;
        });
        renderLibrary(leftBody, cards, { actions, filters,
          emptyLabel: assetFilter === 'used' ? msg('当前没有已使用的素材') : msg('当前没有未使用的素材')
        });
      } else {
        leftBody.append(actions, h('div', { class: 'vs-pane-empty vs-drop-hint' }, icon('assets'),
          h('strong', { text: msg('拖入素材开始剪辑') }),
          h('p', { class: 'muted small', text: msg('支持拖入 MP4、MOV、WebM、图片、音频和 SRT 字幕。原文件不会被覆盖。') })));
      }
    } else if (leftTab === 'special') {
      leftBody.append(brandPanel({state,ui:promoUi,send,perform,running,onState:next=>{state=next}}));
      leftBody.append(mvAdStudioPanel({
        state, send, perform, button, choose, wrap, running, ui: specialUi,
        onState: (next, { applied } = {}) => {
          state = next;
          if (applied) { selected = null; active = 0; previewMode = 'timeline'; playhead = 0; }
          draw();
        },
        onOpenLyrics: () => { leftTab = 'ai'; draw(); }
      }));
    } else if (leftTab === 'compositions') {
      const motionStudio = motionStudioPanel({
        state, send, patch, perform, button, choose, wrap, running, ui: motionUi,
        reload: async () => { state = await api(route); draw(); },
        trackLocked: trackPrefs.lockedV || plan.lockedTrack, activeClip: previewMode === 'timeline' ? active + 1 : null,
        locate: ({ clip, overlay }) => {
          const row = clip ? layout.rows[clip - 1] : rowAtTime((overlay.start + overlay.end) / 2);
          if (!row) return;
          pauseMonitor();
          previewMode = 'timeline';
          selected = selectedLayerKey = selectedLayerObj = null;
          active = row.index;
          playhead = overlay ? (overlay.start + overlay.end) / 2 : (row.from + row.to) / 2;
          draw();
          currentTimeline?.setPlayhead?.(playhead, { follow: true });
        },
        library: () => assetLibraryPanel({
          state, activeClip: active, send, perform, button, choose, wrap, running, ui: libraryUi,
          onState: next => { state = next; draw(); }
        }),
        saved: sources => h('div', { class: 'vs-asset-list' }, sources.map(a => {
          const spec = a.motionSpec ?? a.webMotion;
          const card = h('div', {
            class: 'vs-asset-card' + (isAssetCardActive(a) ? ' is-active' : '')
          },
            h('button', {
              type: 'button', class: 'vs-asset-main',
              onclick: () => selectAssetItem(a.id)
            },
              h('span', { class: 'vs-asset-kind is-motion', text: msg('动效') }),
              h('span', { class: 'vs-asset-info' },
                h('strong', { text: spec.title || a.name }),
                h('small', { text: `${motionTemplateNames[spec.template] || spec.template} · ${sec(a.duration)}` })
              )
            ),
            h('button', { type: 'button', class: 'vs-icon-btn', title: msg('插入时间线'),
              'aria-label': msg`插入动效「${spec.title || a.name}」`, disabled: running || trackPrefs.lockedV || plan.lockedTrack,
              text: '+', onclick: () => patch({ op: 'insert', id: a.id }, n) })
          );
          assetCardEls.set(a.id, card);
          return card;
        }))
      });
      leftBody.append(
        h('div', { class: 'em-start' },
          button(msg('＋ 添加动效'), createMotionClip, running, 'small primary'),
          h('p', { class: 'muted small', text: msg('选一个模板，改好文字，播放预览后加入时间线。') })),
        motionStudio
      );
    } else if (leftTab === 'captions') {
      const narration = narrationPanel({
        state, ui: narrationUi, url, pause: pauseMonitor, render: exportCut,
        settingsHref: '#/settings/routing',
        loadVoices: () => api(`/projects/${project.projectId}/local-voices`).catch(() => null),
        auditionVoice: body => api(`/projects/${project.projectId}/local-voices`, { method: 'POST', body }),
        change: args => perform(async () => {
          state = await send('narration', args);
          if (args.action === 'generate') {
            if (state.job?.state === 'done') narrationReady();
          } else {
            if (args.action === 'remove') Object.assign(narrationUi, { draft: null, replace: false });
            previewMode = 'timeline';
            selected = null;
          }
        })
      });
      const script = scriptPanel({
        pause: pauseMonitor,
        state, url, send, open: scriptOpen, onToggle: v => { scriptOpen = v; },
        change: (op, args) => perform(async () => {
          state = await send(op, args);
          if (op === 'narration' && args?.action === 'generate' && state.job?.state === 'done') narrationReady();
        })
      });
      const finder = h('details', { class: 'ed-script ed-finder', open: findOpen }, h('summary', { text: msg('查找画面和对白') }));
      const box = h('input', { type: 'search', placeholder: msg('例如 抬眼、红色车票'), 'aria-label': msg('画面或对白关键词'), value: query });
      const results = h('div', { class: 'ed-lines' });
      const filter = choose([['all', msg('全部')], ['visual', msg('只看画面')], ['speech', msg('只看对白')], ['library', msg('整个素材库')]], scope, v => { scope = v; offset = 0; search(); });
      let request = 0;
      const media = (previewMode === 'item' && src) ? src : (n ? asset(plan.clips[active]?.id) : assets[0]);
      async function search() {
        const token = ++request;
        results.replaceChildren(msg('正在查询…'));
        try {
          const r = await send('find', { query, scope, offset, count: 6 });
          if (token !== request) return;
          const items = r.hits ?? [];
          results.replaceChildren(
            h('p', { class: 'small muted', text: items.length ? msg`找到 ${r.total ?? items.length} 条匹配` : msg('没有匹配结果，可先标注素材或转写原声。') }),
            ...items.map(hit => h('div', { class: 'ed-line' },
              h('strong', { text: hit.text || hit.name || '' }),
              h('small', { class: 'muted', text: `${sec(hit.from ?? hit.start ?? 0)} – ${sec(hit.to ?? hit.end ?? 0)}` }),
              hit.from != null ? button(msg('定位'), () => { previewMode = 'timeline'; syncTimelineMonitor(hit.from, { forceSeek: true }); draw(); }, false, 'small') : null
            ))
          );
          if (offset || r.nextOffset != null) results.append(h('div', { class: 'ed-bar' },
            offset ? button(msg('上一页'), () => { offset = Math.max(0, offset - 6); search(); }, false, 'small') : null,
            r.nextOffset != null ? button(msg('下一页'), () => { offset = r.nextOffset; search(); }, false, 'small') : null
          ));
        } catch (e) { if (token === request) { results.replaceChildren(msg('查询未完成')); showError(e); } }
      }
      const submit = () => { query = box.value.trim(); offset = 0; search(); };
      box.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
      const analyze = async (win = null, target = media) => {
        if (!target || !['video', 'image'].includes(target.kind)) return toast(msg('请先选中一个视频或图片素材'));
        let start = win?.start ?? 0;
        if (!win && target.kind === 'video' && target.duration > 12) {
          const answer = await formDialog(msg('选择原片区间'), [{ name: 'start', label: msg('起始秒数 · 每次最多分析 12 秒'), value: '0' }], msg('继续'));
          if (!answer) return;
          start = Number(answer.start);
        }
        if (!await confirmDialog(msg('标注选中素材'), msg('将从「') + target.name + msg('」抽取最多 8 帧交给 Cindy 隔离任务分析，可能消耗模型用量。已有标注将直接复用。'), msg('开始标注'))) return;
        try {
          const { vision } = await send('vision', { id: target.id, start, ...(win && { end: win.end }), dispatch: true });
          if (vision.cached) { toast(msg('已复用画面标注')); return search(); }
          toast(msg('已提交标注，点查看标注进度继续'));
          results.replaceChildren(button(msg('查看标注进度'), async () => {
            try {
              const { vision: v } = await send('visionStatus', { key: vision.key });
              if (v.error) return toast(v.error);
              if (v.phase === 'done') return search();
              toast(msg('仍在处理，请稍后查看'));
            } catch (e) { showError(e); }
          }));
        } catch (e) { showError(e); }
      };
      const scan = async (page = 0) => {
        if (!media || media.kind !== 'video') return toast(msg('请先选中一个视频片段'));
        const token = ++request;
        results.replaceChildren(msg('正在本机检测镜头切换…'));
        try {
          const { scan: r } = await send('scenes', { id: media.id, offset: page, count: 8 });
          if (token !== request) return;
          results.replaceChildren(h('p', { class: 'small muted', text: r.shots + msg(' 个镜头 · ') + r.total + msg(' 个分析区间 · ') + r.pending + msg(' 个待标注') }));
          for (const w of r.windows) results.append(h('div', { class: 'ed-line' },
            h('span', { text: msg('镜头 ') + w.shot + ' · ' + w.start + '–' + w.end + msg(' 秒') }),
            button(msg('试剪区间'), () => preview([{ id: media.id, start: w.start, end: w.end }]), running, 'small'),
            button(w.indexed ? msg('已标注') : msg('标注区间'), () => analyze(w), running || w.indexed, 'small')
          ));
        } catch (e) { results.replaceChildren(msg('扫描未完成')); showError(e); }
      };
      finder.append(
        h('div', { class: 'ed-bar' }, box, filter, button(msg('查询'), submit, false, 'small')),
        h('div', { class: 'ed-bar' },
          button(msg('扫描镜头'), () => scan(), running || media?.kind !== 'video', 'small'),
          button(msg('标注选中素材'), () => analyze(), running || !['image', 'video'].includes(media?.kind), 'small')
        ),
        results
      );
      finder.ontoggle = () => { findOpen = finder.open; };
      leftBody.append(narration,brandPanel({state,ui:brandCaptionUi,send,perform,running,captions:true,
        onState:next=>{state=next;selected=null;previewMode='timeline';toast(msg('请试播核对字幕位置。'))}}),script,finder);
    } else if (leftTab === 'ai') {
      const lyrics = lyricsPanel({
        state, send, url, button, choose, wrap, running, ui: lyricUi,
        refresh: id => perform(async () => { state = await api(route); if (id) { selected = id; previewMode = 'item'; } })
      });
      const batch = batchPanel({
        state, running, button, send,
        run: args => perform(async () => { state = await send('batch_qc', args); }),
        label,
        select: id => { selected = id; previewMode = 'item'; draw(); const panel = root.querySelector('.ed-review'); if (panel) panel.open = true; }
      });
      leftBody.append(
        h('div', { class: 'vs-ai-grid' },
          button(msg('一句话剪辑'), async () => {
            const input = await formDialog(msg('一句话剪辑'), [
              { type: 'static', text: msg('先查看方案，再试剪。可直接重评本组，不会自动应用。') },
              {
                type: 'textarea', name: 'brief', label: msg('想怎么剪？'), required: true, placeholder: msg('例如 按悬疑目标比较开场'),
                chips: [msg('按悬疑目标比较开场'), msg('按情感重新评分'), msg('这个眼神多留半秒'), msg('智能精剪'), msg('竖屏，节奏紧凑')]
              }
            ], msg('查看方案'));
            if (input) tryBrief(input.brief.trim());
          }, !n || running, 'primary'),
          button(msg('推荐剪法'), () => tryBrief(msg('推荐剪法')), !n || running),
          button(msg('按意图剪辑'), async () => {
            const input = await formDialog(msg('按意图剪辑'), [
              { type: 'static', text: msg('可以用已标注的反应镜头或文稿中的问句开场。选“保留情绪停顿”时，只缩短有空镜依据的静音。') },
              {
                type: 'textarea', name: 'brief', label: msg('希望怎么剪'), required: true, placeholder: msg('悬疑感强一点，前两秒抓人，保留情绪停顿'),
                chips: [msg('反应镜头开场'), msg('用问句开场'), msg('前两秒抓人'), msg('保留情绪停顿'), msg('节奏紧凑'), msg('竖屏')]
              }
            ], msg('查看方案'));
            if (!input) return;
            const brief = input.brief.trim();
            perform(async () => {
              const { intent, duration } = await send('intent', { brief, planOnly: true });
              const summary = [...intent.changes, ...intent.notes].join('。');
              if (!intent.changed) {
                await formDialog(msg('当前方案没有改动'), [{ type: 'static', text: summary || msg('请补充具体的剪辑要求。') }], msg('知道了'));
                return;
              }
              if (await confirmDialog(msg('预计时长 ') + sec(duration), summary + msg('。保留原时间线。'), msg('生成试片'))) {
                state = await send('intent', { brief, token: intent.token });
              }
            });
          }, !n || running),
          button(msg('智能精剪'), async () => {
            const answer = await formDialog(msg('智能精剪'), [
              { type: 'static', text: msg('保留原版，试剪最多两个精简版。只缩短原声内部静音，保留已标注的反应和问句后的停顿。') },
              { type: 'select', name: 'pace', label: msg('偏好节奏'), options: [['balanced', msg('自然')], ['calm', msg('舒缓')], ['brisk', msg('紧凑')]] },
              { type: 'select', name: 'dedupe', label: msg('相邻完全重复的片段'), options: [['yes', msg('精简版保留一份')], ['no', msg('全部保留')]] }
            ], msg('试剪并比较'));
            if (answer) perform(async () => { state = await send('polish', { pace: answer.pace, dedupe: answer.dedupe === 'yes' }); });
          }, !n || running),
          button(msg('缩短停顿'), () => perform(async () => {
            const { pauses } = await send('pauses');
            if (!pauses.count) return toast(pauses.fixed ? msg('固定字幕会错位，未缩短停顿。可先改为跟随剪辑。') : msg('没有检测到可安全缩短的内部停顿'));
            const ranges = pauses.ranges.map(r => Number(r.start.toFixed(2)) + '–' + sec(r.end)).join('、');
            if (await confirmDialog(msg('预计缩短 ') + sec(pauses.removed), msg('找到 ') + pauses.count + msg(' 处可缩短停顿：') + ranges, msg('应用剪辑'))) {
              state = await send('pauses', { apply: true, token: pauses.token });
            }
          }), !n || running),
          button(msg('按时长粗剪'), async () => {
            const answer = await formDialog(msg('按目标时长粗剪'), [{ name: 'seconds', label: msg('目标秒数'), placeholder: msg('例如 30') }], msg('生成新版本'));
            if (answer) perform(async () => { state = await send('rough', { seconds: Number(answer.seconds) }); });
          }, !n || running),
          button(msg('多版本试剪'), async () => {
            if (!plan.subtitle) return toast(msg('请先导入 SRT 或在「文稿」页完成本机转写'));
            const answer = await formDialog(msg('多版本试剪'), [
              { name: 'targets', label: msg('目标秒数 · 最多三个'), placeholder: msg('例如 15，30，60'), required: true },
              { name: 'keywords', label: msg('优先保留关键词（可选）'), placeholder: msg('逗号分隔') },
              { name: 'pin', label: msg('必留句编号（可选）'), placeholder: msg('例如 1，5') },
              { name: 'pictures', label: msg('配图'), type: 'select', options: [['yes', msg('按文件名匹配配图')], ['no', msg('不自动配图')]] }
            ], msg('生成候选'));
            if (!answer) return;
            const items = v => v.split(/[,，、\s]+/).filter(Boolean);
            perform(async () => {
              state = await send('variants', {
                targets: items(answer.targets).map(Number),
                keywords: items(answer.keywords),
                pin: items(answer.pin).map(Number),
                pictures: answer.pictures === 'yes'
              });
            });
          }, !n || running),
          button(msg('只换画面'), () => picture.open(null), !n || running),
          button(msg('延长动作'), () => recut(null, 'hold'), !n || running),
          button(msg('打包发布'), async () => {
            const answer = await formDialog(msg('生成发布包'), [
              { type: 'static', text: msg('将最新成片、字幕和封面打包保存到项目目录「剪辑/发布包」。') },
              { name: 'title', label: msg('发布标题'), value: project.title, required: true }
            ], msg('生成发布包'));
            if (!answer) return;
            perform(async () => {
              const { bundle } = await send('bundle', { title: answer.title.trim() });
              toast(msg('已生成发布包：') + bundle.dir);
            });
          }, !outputs.length || running)
        ),
        picture.panel,
        lyrics
      );
      if (batch) leftBody.append(batch);
    }

    const leftPane = studioPane('left', msg('素材与动效'), leftTabBar, leftBody);

    // ── Right Inspector (Clip / Settings / Versions / Notes) ───────────
    const openSlip = idx => {
      const target = plan.clips[idx], a = target && asset(target.id);
      if (!target || !a || a.kind !== 'video') return;
      if (plan.lockedTrack || target.locked) return toast(msg('该片段或主画面轨已锁定，请先解锁'));
      if (a.duration - (target.end - target.start) <= 0.05) return toast(msg('已覆盖整条原视频，没有可左右平移的余量'));
      pauseMonitor();
      openSlipDialog({
        clip: target, clipIndex: idx, asset: a, url,
        onApply: nextStart => patch({ op: 'slip', clip: idx + 1, start: nextStart }, idx)
      });
    };

    const openRetime = () => {
      if (!plan.clips.length) return;
      if (plan.lockedTrack) return toast(msg('主画面轨已锁定，请先解锁'));
      pauseMonitor();
      openRetimeDialog({
        plan, assets, total: layout.total,
        onApply: factor => patch({ op: 'retime', factor })
      });
    };

    const doCopyAttrs = idx => {
      const target = plan.clips[idx], a = target && asset(target.id);
      if (!target) return;
      copiedAttrs = copyClipAttrs(target, a);
      toast(msg`已复制第 ${idx + 1} 段属性，选中目标片段后点「贴属性」或按 ⌘⇧V`);
      draw();
    };

    const doPasteAttrs = idx => {
      const target = plan.clips[idx], a = target && asset(target.id);
      if (!target || !copiedAttrs) return;
      if (plan.lockedTrack || target.locked) return toast(msg('目标片段或主画面轨已锁定，请先解锁'));
      openPasteAttrsDialog({
        source: copiedAttrs, targetIndex: idx, targetAsset: a,
        onApply: attrs => patch({ op: 'set', clip: idx + 1, ...attrs }, idx)
      });
    };

    const runLoudnessCalibrate = () => perform(async () => {
      const res = await send('loudness');
      const rep = res.loudness;
      if (!rep.measuredCount) return toast(msg('时间线上没有可测算的有声视频片段'));
      if (!rep.changes.length) {
        const rangeText = rep.minLufs === rep.maxLufs ? `${rep.minLufs} LUFS` : `${rep.minLufs} ~ ${rep.maxLufs} LUFS`;
        return toast(msg`各段响度（${rangeText}）已在目标附近` + (rep.skippedLocked ? msg`（已跳过 ${rep.skippedLocked} 段锁定片段）` : ''));
      }
      const lines = rep.clips.filter(c => c.changed).slice(0, 6).map(c =>
        msg`第 ${c.clip} 段：${c.currentLufs} → ${c.expectedLufs} LUFS（音量 ${Math.round(c.volume * 100)}% → ${Math.round(c.suggestedVolume * 100)}%）`
      ).join('\n');
      const more = rep.changes.length > 6 ? msg`\n…等共 ${rep.changes.length} 段` : '';
      const lockedNote = rep.skippedLocked ? msg`\n已跳过 ${rep.skippedLocked} 段锁定片段。` : '';
      if (await confirmDialog(
        msg`一键校准响度至 ${rep.targetLufs} LUFS`,
        lines + more + lockedNote + msg('\n应用后支持一步撤销。'),
        msg('一键应用')
      )) {
        state = await send('loudness', { targetLufs: rep.targetLufs, truePeak: rep.truePeak, apply: true, token: rep.token });
        toast(msg`已校准 ${rep.changes.length} 段原声响度`);
      }
    });

    const rightTabBar = studioTabs(root, 'right', rightTab, [
      ['clip', msg('片段'), null, msg('片段属性')],
      ['settings', msg('设置'), null, msg('成片设置')],
      ['versions', msg('版本'), null, msg`版本 (${outputs.length})`, outputs.length],
      ['notes', msg('批注'), null, openNotes.length ? msg`批注 (${openNotes.length})` : msg('批注'), openNotes.length]
    ], id => { rightTab = id; inTrash = false; resetVersionSelection(); draw(); });

    const rightBody = h('div', { class: 'vs-pane-scroll' });

    if (rightTab === 'clip') {
      if (n) {
        const clip = plan.clips[active], a = asset(clip.id);
        const clipLocked = Boolean(plan.lockedTrack || clip.locked);
        const field = (text, key, min, max, step, previewKind = null) => wrap(text, h('input', {
          type: 'number', min, max, step, value: clip[key] ?? 0,
          onchange: e => {
            const val = e.target.valueAsNumber;
            const opts = previewKind ? { preview: { kind: previewKind, value: val } } : null;
            patch({ op: 'set', clip: active + 1, [key]: val }, active, opts);
          }
        }));
        const isVideo = a?.kind === 'video';
        const canSlipClip = Boolean(isVideo && !clipLocked && (a.duration - (clip.end - clip.start)) > 0.05);
        const selLayer = selectedLayerObj && selectedLayerObj.key === selectedLayerKey && (selectedLayerObj.level > 1 || selectedLayerObj.level === 0) ? selectedLayerObj : null;
        let selectedLayerCard = null;
        if (selLayer) {
          const closeSel = () => { selectedLayerKey = null; selectedLayerObj = null; currentStage?.setSelectedLayerKey(null); draw(); };
          if (selLayer.kind === 'backdrop' && clip.fx?.key) {
            const keyCfg = clip.fx.key;
            const bgCandidates = assets.filter(x => ['video', 'image'].includes(x.kind) && x.id !== clip.id);
            const updateKey = nextKey => {
              const nextFx = { ...(clip.fx ?? {}), key: nextKey };
              patch({ op: 'set', clip: active + 1, fx: nextFx }, active);
            };
            selectedLayerCard = h('div', { class: 'vs-selected-layer-card' },
              h('div', { class: 'vs-selected-layer-head' },
                h('strong', { text: selLayer.label }),
                h('button', { type: 'button', class: 'vs-pop-close', text: '×', onclick: closeSel })
              ),
              bgCandidates.length ? wrap(msg('替换背景素材'), choose(
                [['', msg('保持纯色背景')], ...bgCandidates.map(x => [x.id, x.name])],
                keyCfg.background ?? '',
                bgId => {
                  const nextKey = { ...keyCfg };
                  if (bgId) { nextKey.background = bgId; delete nextKey.backdrop; }
                  else { delete nextKey.background; nextKey.backdrop = nextKey.backdrop || '#101828'; }
                  updateKey(nextKey);
                }
              )) : null,
              wrap(msg`抠像容差 · ${Math.round((keyCfg.similarity ?? 0.14) * 100)}%`, h('input', {
                type: 'range', min: 5, max: 45, value: Math.round((keyCfg.similarity ?? 0.14) * 100), disabled: running || clipLocked,
                onchange: e => updateKey({ ...keyCfg, similarity: Number(e.target.value) / 100 })
              })),
              h('div', { class: 'ed-bar' },
                button(msg('取消抠像'), () => {
                  selectedLayerKey = null; selectedLayerObj = null;
                  const { key: _drop, ...restFx } = clip.fx ?? {};
                  patch({ op: 'set', clip: active + 1, fx: Object.keys(restFx).length ? restFx : null }, active);
                }, running || clipLocked, 'small danger')
              )
            );
          } else if (selLayer.kind === 'picture' && clip.picture) {
            selectedLayerCard = h('div', { class: 'vs-selected-layer-card' },
              h('div', { class: 'vs-selected-layer-head' },
                h('strong', { text: selLayer.label }),
                h('button', { type: 'button', class: 'vs-pop-close', text: '×', onclick: closeSel })
              ),
              h('p', { class: 'muted small', text: msg('可在画面直接拖动配图或拖四角缩放，导出位置与预览一致。') }),
              h('div', { class: 'ed-bar' },
                clip.pictureRect ? button(msg('重置右上默认'), () => patch({ op: 'set', clip: active + 1, pictureRect: null }, active), running || clipLocked, 'small') : null,
                button(msg('移除配图'), () => { selectedLayerKey = null; selectedLayerObj = null; patch({ op: 'set', clip: active + 1, picture: null }, active); }, running || clipLocked, 'small danger')
              )
            );
          } else if (selLayer.kind === 'callout' && plan.callouts?.[selLayer.calloutIndex]) {
            const cIdx = selLayer.calloutIndex;
            const cItem = plan.callouts[cIdx];
            const updateCallout = patchObj => {
              const next = plan.callouts.map((x, i) => (i === cIdx ? { ...x, ...patchObj } : x));
              patch({ op: 'settings', callouts: next });
            };
            selectedLayerCard = h('div', { class: 'vs-selected-layer-card' },
              h('div', { class: 'vs-selected-layer-head' },
                h('strong', { text: msg`选中弹卡 · ${cItem.title}` }),
                h('button', { type: 'button', class: 'vs-pop-close', text: '×', onclick: closeSel })
              ),
              wrap(msg('标题'), h('input', { type: 'text', value: cItem.title, disabled: running, onchange: e => e.target.value.trim() && updateCallout({ title: e.target.value.trim() }) })),
              wrap(msg('位置'), choose([['top_right', msg('右上角')], ['top_left', msg('左上角')], ['lower_third', msg('下三分之一')], ['center_card', msg('画面居中')]], cItem.anchor ?? 'top_right', anchor => updateCallout({ anchor }))),
              h('div', { class: 'ed-bar' },
                button(msg('删除弹卡'), () => {
                  selectedLayerKey = null; selectedLayerObj = null;
                  const next = plan.callouts.filter((_, i) => i !== cIdx);
                  patch({ op: 'settings', callouts: next.length ? next : null });
                }, running, 'small danger')
              )
            );
          } else if (selLayer.kind === 'caption') {
            selectedLayerCard = h('div', { class: 'vs-selected-layer-card' },
              h('div', { class: 'vs-selected-layer-head' },
                h('strong', { text: msg('选中字幕层') }),
                h('button', { type: 'button', class: 'vs-pop-close', text: '×', onclick: closeSel })
              ),
              wrap(msg('垂直位置'), choose([['bottom', msg('画面底部')], ['lower_third', msg('下三分之一')], ['center', msg('画面居中')]], plan.captionStyle?.position ?? 'bottom', position => {
                const base = plan.captionStyle && plan.captionStyle.preset !== 'none' ? plan.captionStyle : { preset: 'minimal_bar' };
                patch({ op: 'settings', captionStyle: { ...base, position } });
              })),
              h('div', { class: 'ed-bar' },
                button(msg('查看字幕文稿'), () => { leftTab = 'captions'; draw(); }, false, 'small'),
                button(msg('更多字幕样式'), showCaptionStyles, false, 'small')
              )
            );
          } else if (selLayer.kind === 'layer') {
            const ld = (plan.layers ?? []).find(x => x.id === selLayer.id);
            if (ld) {
              selectedLayerCard = h('div', { class: 'vs-selected-layer-card' },
                h('div', { class: 'vs-selected-layer-head' },
                  h('strong', { text: selLayer.label }),
                  h('button', { type: 'button', class: 'vs-pop-close', text: '×', onclick: closeSel })
                ),
                wrap(msg`透明度 · ${Math.round((ld.opacity ?? 1) * 100)}%`, h('input', {
                  type: 'range', min: 10, max: 100, value: Math.round((ld.opacity ?? 1) * 100), disabled: running,
                  onchange: e => patch({ op: 'layer_update', id: ld.id, opacity: Number(e.target.value) / 100 })
                })),
                h('div', { class: 'ed-bar' },
                  button(msg('删除叠层'), () => { selectedLayerKey = null; selectedLayerObj = null; patch({ op: 'layer_remove', id: ld.id }); }, running || Boolean(plan.lockedTrack), 'small danger')
                )
              );
            }
          } else if (selLayer.kind === 'motion') {
            const mo = (plan.motionOverlays ?? []).find(x => x.id === selLayer.id);
            if (mo) {
              const updateMotionTiming = (startVal, endVal) => {
                const start = Number(startVal), end = Number(endVal);
                if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
                  toast(msg('动效层起止秒数无效，结束须大于开始'));
                  draw();
                  return;
                }
                perform(async () => {
                  state = await send('motion', { action: 'update', placement: 'overlay', id: mo.id, start, end });
                  toast(msg('已更新动效层时间'));
                });
              };
              selectedLayerCard = h('div', { class: 'vs-selected-layer-card' },
                h('div', { class: 'vs-selected-layer-head' },
                  h('strong', { text: selLayer.label }),
                  h('button', { type: 'button', class: 'vs-pop-close', text: '×', onclick: closeSel })
                ),
                h('div', { class: 'vs-field-pair' },
                  wrap(msg('开始 / 秒'), h('input', {
                    type: 'number', min: 0, max: 86400, step: 0.1, value: mo.start, disabled: running,
                    onchange: e => updateMotionTiming(e.target.valueAsNumber, mo.end)
                  })),
                  wrap(msg('结束 / 秒'), h('input', {
                    type: 'number', min: 0.1, max: 86400, step: 0.1, value: mo.end, disabled: running,
                    onchange: e => updateMotionTiming(mo.start, e.target.valueAsNumber)
                  }))
                ),
                h('div', { class: 'ed-bar' },
                  button(msg('编辑'), () => openMotionDialog({
                    assets, send, perform,
                    reload: async () => { state = await api(route); draw(); },
                    presetPlacement: 'overlay',
                    existing: { ...mo, placement: 'overlay' }
                  }), running, 'small'),
                  button(msg('移除动效层'), () => removeMotionOverlay(mo.id), running, 'small danger')
                )
              );
            }
          }
        }
        const activeClipDiff = state.agentDiff?.clips?.find(item => item.index === active) ?? null;
        if (activeClipDiff) {
          rightBody.append(h('div', { class: 'vs-ai-clip-card' },
            h('div', { class: 'vs-ai-clip-head' },
              h('strong', { text: activeClipDiff.kind === 'added' ? msg('✦ Agent 新增此段') : msg`✦ Agent 改动：${activeClipDiff.summary}` }),
              button(activeClipDiff.kind === 'added' ? msg('移出此段') : msg('回退本段'), () => revertSingleAiClip(active, activeClipDiff), running || clipLocked, 'small')
            )
          ));
        }
        if (selectedLayerCard) rightBody.append(selectedLayerCard);
        rightBody.append(
          h('div', { class: 'vs-insp-head' },
            h('strong', { title: a?.name, text: msg`第 ${active + 1} 段 · ${a?.name || ''}` }),
            h('small', { class: 'muted', text: `${isVideo ? msg('视频') : msg('图片')} · ${sec((clip.end - clip.start) / clip.speed)}` }),
            h('button', {
              type: 'button', class: 'vs-icon-btn vs-clip-lock', 'aria-pressed': String(Boolean(clip.locked)),
              title: msg('锁定此段（防误改与 Agent 改写）'), 'aria-label': msg('锁定片段'), disabled: running,
              onclick: () => patch({ op: 'set', clip: active + 1, locked: !clip.locked }, active)
            }, studioIcon(clip.locked ? 'lock' : 'unlock'))
          ),
          h('div', { class: 'vs-clip-quickbar' },
            isVideo ? button(msg('滑窗重选'), () => openSlip(active), running || !canSlipClip, 'small') : null,
            button(msg('复制属性'), () => doCopyAttrs(active), running, 'small'),
            button(msg('粘贴属性'), () => doPasteAttrs(active), running || clipLocked || !copiedAttrs, 'small')
          ),
          h('fieldset', { class: 'vs-insp-form vs-grouped', disabled: running || clipLocked },
            group('timing', msg('时长与速度'), 'clock', true,
              h('div', { class: 'vs-field-pair' },
                isVideo ? field(msg('入点 / 秒'), 'start', 0, a.duration, 0.01) : null,
                isVideo ? field(msg('出点 / 秒'), 'end', 0.04, a.duration, 0.01) : wrap(msg('停留 / 秒'), h('input', {
                  type: 'number', min: 0.04, max: 3600, step: 0.05,
                  value: Number(((clip.end - clip.start) / clip.speed).toFixed(3)),
                  onchange: e => patch({ op: 'set', clip: active + 1, start: 0, end: e.target.valueAsNumber, speed: 1 })
                }))
              ),
              isVideo ? field(msg('播放速度 / 倍'), 'speed', 0.25, 4, 0.05, 'speed') : null,
              isVideo ? wrap(msg('曲线变速'), choose(speedCurveOptions, clip.speedCurve?.preset ?? 'none', v =>
                patch({ op: 'set', clip: active + 1, speedCurve: v === 'none' ? null : { preset: v } }, active, v === 'none' ? null : { preview: { kind: 'speedCurve' } }))) : null
            ),
            group('frame', msg('画面与构图'), 'director', true,
              wrap(msg('画面适配'), choose([['pad', msg('保留全画面')], ['crop', msg('裁切填满')], ['blur', msg('虚化铺底')]], clip.fit ?? 'pad',
                fit => patch({ op: 'set', clip: active + 1, fit }, active, { preview: { kind: 'focus' } }))),
              clip.fit === 'crop' ? field(msg('左右焦点 0–1'), 'focusX', 0, 1, 0.05, 'focus') : null,
              clip.fit === 'crop' ? field(msg('上下焦点 0–1'), 'focusY', 0, 1, 0.05, 'focus') : null,
              isVideo && assets.some(x => x.kind === 'image') ? wrap(msg('画中画'), choose(
                [['', msg('无配图')], ...assets.filter(x => x.kind === 'image').map(x => [x.id, x.name])],
                clip.picture, v => patch({ op: 'set', clip: active + 1, picture: v || null }, active, { preview: { kind: 'focus' } })
              )) : null
            ),
            group('effects', msg('转场与特效'), 'spark', false,
              active > 0 ? wrap(msg('入场转场'), choose(editTransitions, clip.transitionIn?.type ?? 'none', v =>
                patch({ op: 'set', clip: active + 1, transitionIn: v === 'none' ? null : { type: v, duration: clip.transitionIn?.duration ?? 0.35 } }, active, v === 'none' ? null : { preview: { kind: 'transition' } }))) : null,
              active > 0 && clip.transitionIn?.type && clip.transitionIn.type !== 'none' ? wrap(msg('转场时长 / 秒'), h('input', {
                type: 'number', min: 0.1, max: 2, step: 0.05, value: clip.transitionIn.duration ?? 0.35,
                onchange: e => patch({ op: 'set', clip: active + 1, transitionIn: { type: clip.transitionIn.type, duration: e.target.valueAsNumber } }, active, { preview: { kind: 'transition' } })
              })) : null,
              wrap(msg('运镜关键帧'), choose(cameraMotionOptions, clip.cameraMotion ?? 'none', v =>
                patch({ op: 'set', clip: active + 1, cameraMotion: v === 'none' ? null : v }, active, v === 'none' ? null : { preview: { kind: 'camera' } }))),
              wrap(msg('添加视觉特效'), choose([['', msg('选择特效叠加…')], ...vfxOptions], '', v => {
                if (!v) return;
                const list = [...(clip.vfx ?? []), { type: v }];
                patch({ op: 'set', clip: active + 1, vfx: list.slice(0, 6) }, active, { preview: { kind: 'vfx', vfxType: v } });
              })),
              clip.vfx?.length ? h('div', { class: 'vs-chip-row' }, clip.vfx.map((fxItem, fi) =>
                button((vfxLabels[fxItem.type] || fxItem.type) + ' ×', () => {
                  const next = clip.vfx.filter((_, idx) => idx !== fi);
                  patch({ op: 'set', clip: active + 1, vfx: next.length ? next : null }, active);
                }, running, 'small')
              )) : null
            ),
            a?.hasAudio ? group('sound', msg('声音'), 'volume', false,
              field(msg('原声音量 / 倍'), 'volume', 0, 2, 0.1),
              field(msg('声音淡入 / 秒'), 'fadeIn', 0, 30, 0.05, 'fadeIn'),
              field(msg('声音淡出 / 秒'), 'fadeOut', 0, 30, 0.05, 'fadeOut')
            ) : null
          ),
          repairPanel({
            assets, clip, group, url, running: running || clipLocked, button, choose, wrap,
            clear: () => patch({ op: 'set', clip: active + 1, fx: null }),
            preview: fx => perform(async () => {
              state = await send('repair', { clip: active + 1, fx });
              if (state.reused) { selected = state.output.id; previewMode = 'item'; toast(msg('已复用同一份修复试片')); }
            })
          })
        );
      } else {
        rightBody.append(h('div', { class: 'vs-pane-empty muted small', text: msg('在底部时间轴选择任意片段即可调整入出点、裁切、变速、音量与画面修复。') }));
      }
    } else if (rightTab === 'settings') {
      const selectAsset = (kind, key, off) => choose([['', off], ...assets.filter(a => a.kind === kind).map(a => [a.id, a.name])],
        plan[key], id => patch({ op: 'settings', [key]: id || null }));
      const captionPresets = [
        ['none', msg('默认静态字幕'), msg('标准白字')],
        ['neon_highlight', msg('荧光逐词高亮'), msg('荧光高亮')],
        ['box_pop', msg('胶囊弹窗逐词'), msg('胶囊弹窗')],
        ['clean_karaoke', msg('清爽卡拉 OK'), msg('卡拉 OK')],
        ['minimal_bar', msg('极简底部细条'), msg('极简底条')]
      ];
      const activeCaptionPreset = plan.captionStyle?.preset ?? 'none';
      rightBody.append(
        h('div', { class: 'vs-insp-context' },
          h('span', { text: msg('当前检查') }),
          h('strong', { text: inspectorContextLabel || msg('项目全局设置') })
        ),
        h('fieldset', { class: 'vs-insp-form vs-grouped', disabled: running },
        group('picture', msg('画面与色彩'), 'sliders', true,
          wrap(msg('画幅比例'), choose([['auto', msg('随第一段方向')], ['16:9', msg('横屏 16:9')], ['9:16', msg('竖屏 9:16')], ['1:1', msg('方形 1:1')]], plan.ratio, v => patch({ op: 'settings', ratio: v }))),
          wrap(msg('整体色调'), choose(gradeOptions, plan.grade ?? 'none', grade => patch({ op: 'settings', grade }))),
          plan.lut?.id ? h('div', { class: 'vs-version-card' },
            h('strong', { text: msg`3D LUT：${plan.lut.id} (${Math.round((plan.lut.intensity ?? 1) * 100)}%)` }),
            button(msg('移除 LUT 滤镜'), () => patch({ op: 'settings', lut: null }), running, 'small')
          ) : null,
          n ? button(msg('全片等比变速'), openRetime, running || Boolean(plan.lockedTrack), 'small') : null
        ),
        group('mix', msg('音乐与旁白'), 'music', true,
          button(plan.narration ? msg('管理旁白') : msg('添加旁白'), openNarration, false, 'small'),
          wrap(msg('背景音乐'), selectAsset('audio', 'music', msg('无配乐'))),
          plan.music ? wrap(msg('音乐音量 · ') + Math.round(plan.volume * 100) + '%', h('input', {
            type: 'range', min: 0, max: 100, value: Math.round(plan.volume * 100),
            onchange: e => patch({ op: 'settings', volume: Number(e.target.value) / 100 })
          })) : null,
          plan.music ? wrap(msg('配乐避让'), choose([['auto', msg('按原声音量')], ['speech', msg('按文稿时间')], ['off', msg('不避让')]], plan.ducking ?? 'auto', ducking => patch({ op: 'settings', ducking }))) : null,
          plan.music ? wrap(msg('配乐适配') + (plan.musicStart ? msg(' · 从 ') + sec(plan.musicStart) + msg(' 进') : ''),
            choose(Object.entries(musicFits), plan.musicFit ?? 'loop', musicFit => patch({ op: 'settings', musicFit }))) : null,
          plan.music && n ? button(msg('智能测算配乐入点'), () => perform(async () => {
            const { music } = await send('music');
            const { musicStart, musicFit, reason } = music.suggest;
            if (musicStart === music.now.musicStart && musicFit === music.now.musicFit) return toast(msg('当前设置已是建议做法。') + reason);
            if (await confirmDialog(msg('建议从 ') + sec(musicStart) + msg(' 进，') + musicFits[musicFit], reason, msg('应用建议'))) {
              state = await send('patch', { changes: [{ op: 'settings', musicStart, musicFit }] });
            }
          }), running, 'small') : null,
          plan.music && n ? button(msg('智能节拍卡点'), () => perform(async () => {
            const { beatSync } = await send('beat_sync', { mode: 'full' });
            if (!beatSync.changed) return toast(beatSync.notes.join('；') || msg('当前切点已贴合节拍'));
            const detail = `${beatSync.bpm ? beatSync.bpm + ' BPM · ' : ''}${beatSync.notes.join('；')}`;
            if (await confirmDialog(msg('应用音乐节拍卡点？'), detail, msg('应用卡点'))) {
              state = await send('beat_sync', { mode: 'full', apply: true });
              toast(msg('已应用节拍卡点与爆点特效'));
            }
          }), running, 'small') : null,
          n ? button(msg('一键校准人声响度'), runLoudnessCalibrate, running || Boolean(plan.lockedTrack), 'small') : null
        ),
        group('captions', msg('字幕与样式'), 'captions', false,
          wrap(msg('字幕轨'), selectAsset('subtitle', 'subtitle', msg('无字幕'))),
          plan.subtitle ? wrap(msg('字幕时间模式'), choose([['follow', msg('跟随剪辑')], ['fixed', msg('固定时间')]], plan.subtitleMode ?? 'fixed', subtitleMode => patch({ op: 'settings', subtitleMode }))) : null,
          plan.subtitle ? h('label', { class: 'vs-check-row' },
            h('input', { type: 'checkbox', checked: plan.burnCaptions !== false, onchange: e => patch({ op: 'settings', burnCaptions: e.target.checked }) }),
            h('span', { text: msg('导出时烧录硬字幕') })
          ) : null,
          plan.subtitle && plan.burnCaptions !== false ? wrap(msg('荧光字幕动效'), choose(
            captionPresets.map(([id, text]) => [id, text]),
            activeCaptionPreset,
            preset => patch({ op: 'settings', captionStyle: preset === 'none' ? null : { ...(plan.captionStyle ?? {}), preset } })
          )) : null,
          plan.subtitle && plan.burnCaptions !== false ? h('div', { class: 'vs-caption-presets', role: 'group', 'aria-label': msg('字幕样式预设') },
            captionPresets.map(([id, text, sample]) => h('button', {
              type: 'button',
              class: 'vs-caption-preset' + (activeCaptionPreset === id ? ' is-active' : ''),
              'aria-pressed': String(activeCaptionPreset === id),
              disabled: running,
              onclick: () => patch({ op: 'settings', captionStyle: id === 'none' ? null : { ...(plan.captionStyle ?? {}), preset: id } })
            },
              h('span', { class: 'vs-caption-swatch is-' + id, text: sample }),
              h('span', { text })
            ))
          ) : null
        ),
        assets.some(a => a.kind === 'video' || a.kind === 'image') ? group('layers', msg`多层画中画与叠层 (${(plan.layers || []).length})`, 'layers', false,
          ...((plan.layers || []).map((ly, li) => {
            const la = asset(ly.assetId);
            return h('div', { class: 'vs-version-card' },
              h('strong', { text: `${li + 1}. ${la?.name || ly.assetId.slice(0, 8)} (${sec(ly.start)}–${sec(ly.end)})` }),
              h('div', { class: 'vs-insp-form' },
                wrap(msg('混合模式'), choose(blendOptions, ly.blend ?? 'normal', blend => patch({ op: 'layer_update', id: ly.id, blend }))),
                wrap(msg('形状蒙版'), choose(maskOptions, ly.mask?.shape ?? 'none', shape => patch({ op: 'layer_update', id: ly.id, mask: shape === 'none' ? null : { shape } }))),
                button(msg('删除该叠层'), () => patch({ op: 'layer_remove', id: ly.id }), running, 'small')
              )
            );
          })),
          wrap(msg('新增叠加层'), choose([['', msg('选择视频或图片素材…')], ...assets.filter(a => a.kind === 'video' || a.kind === 'image').map(a => [a.id, a.name])], '', assetId => {
            if (!assetId) return;
            const total = Math.max(1, state.duration || 3);
            patch({ op: 'layer_add', layer: { assetId, start: 0, end: Number(Math.min(total, 4).toFixed(2)), x: 0.78, y: 0.24, scale: 0.36, opacity: 1 } });
          }))
        ) : null
      ));
    } else if (rightTab === 'versions') {
      const trash = state.trashedOutputs ?? [];
      const reviewed = (inTrash ? trash : outputs).map(o => {
        const cmp = o.batch ? reviews.get(o.batch) : null;
        const rank = cmp?.ranks?.find(x => x.id === o.id);
        return { ...o, storyReview: rank ?? o.storyReview, recommended: cmp ? cmp.recommended === o.id : o.recommended };
      });
      const moveVersions = items => perform(async () => {
        const restore = inTrash;
        if (!restore && !await confirmDialog(msg`将 ${items.length} 个版本移到回收站？`,
          msg('可随时恢复。保留导出文件，不影响原素材和时间线。'), msg('移到回收站'),
          { danger: true, items: items.map(o => label(o) + ' · ' + sec(o.duration)) })) return;
        state = await send(restore ? 'restore_outputs' : 'trash_outputs', { ids: items.map(o => o.id) });
        resetVersionSelection();
        reviews.clear();
        if (restore && !state.trashedOutputs?.length) inTrash = false;
        toast(restore ? msg`已恢复 ${items.length} 个版本` : msg`已将 ${items.length} 个版本移到回收站`);
      });
      const batch = reviewed.filter(o => pickedVersions.has(o.id));
      const toolbar = h('div', { class: 'vs-version-tools' });
      if (pickingVersions) {
        const all = batch.length === reviewed.length;
        toolbar.append(
          button(all ? msg('取消全选') : msg('全选'), () => {
            pickedVersions.clear();
            if (!all) reviewed.forEach(o => pickedVersions.add(o.id));
            draw();
          }, running, 'small'),
          button(inTrash ? msg`恢复 (${batch.length})` : msg`删除 (${batch.length})`,
            () => moveVersions(batch), running || !batch.length, inTrash ? 'small primary' : 'small danger'),
          button(msg('取消'), () => { resetVersionSelection(); draw(); }, false, 'small')
        );
      } else {
        toolbar.append(
          button(inTrash ? msg('返回版本') : msg`回收站 (${trash.length})`, () => {
            inTrash = !inTrash;
            rightBody.scrollTop = 0;
            draw();
          }, false, 'small vs-bin-toggle'),
          button(msg('批量选择'), () => { pickingVersions = true; draw(); }, running || !reviewed.length, 'small')
        );
      }
      rightBody.append(toolbar);
      if (!reviewed.length) {
        rightBody.append(h('div', { class: 'vs-pane-empty muted small', text: inTrash ? msg('回收站为空') : msg('点击右上角「试播」或「导出」后，成片和试剪候选版本会保存在这里。') }));
      } else {
        const jumpTo = (o, at) => {
          selected = o.id; previewMode = 'item'; draw();
          const v = root.querySelector('.vs-preview-frame video');
          if (!v) return;
          v.addEventListener('loadedmetadata', () => {
            v.currentTime = Math.max(0, at - 0.65);
            v.play().catch(() => toast(msg('已定位到切点附近，点播放核对')));
          }, { once: true });
        };
        const list = h('div', { class: 'vs-version-list' });
        for (const o of [...reviewed].reverse()) {
          const marked = pickingVersions && pickedVersions.has(o.id);
          list.append(h('div', { class: 'vs-version-card' + ((pickingVersions ? marked : previewMode === 'item' && selected === o.id) ? ' is-active' : '') },
            h(pickingVersions ? 'label' : 'div', { class: 'vs-version-head' },
              pickingVersions ? h('input', { type: 'checkbox', checked: marked, disabled: running,
                onchange: e => {
                  if (e.target.checked) pickedVersions.add(o.id);
                  else pickedVersions.delete(o.id);
                  draw();
                }
              }) : null,
              h('strong', { text: label(o) }),
              !inTrash && o.recommended && o.revision === revision ? h('span', { class: 'badge ok', text: msg('推荐') }) : null,
              pickingVersions ? null : inTrash ? button(msg('恢复'), () => moveVersions([o]), running, 'small vs-restore')
                : h('button', { type: 'button', class: 'vs-icon-btn is-danger vs-trash', disabled: running,
                  title: msg('移到回收站'), 'aria-label': msg('移到回收站') + ' · ' + label(o) + ' · ' + sec(o.duration),
                  onclick: () => moveVersions([o]) }, icon('trash'))
            ),
            h('div', { class: 'muted small', text: sec(o.duration) + (o.subtitleCount ? msg` · ${o.subtitleCount} 条字幕` : '') + (o.check ? msg` · 切点 ${o.check.score} 分` : '') }),
            o.variant?.mv?.narrationOmitted ? h('div', { class: 'small', text: msg('此版不混入原旁白') }) : null,
            !inTrash && !pickingVersions && o.variant?.recut ? h('div', { class: 'ed-bar' },
              ...(o.variant.recut.joins ?? [o.variant.recut.join]).map(at => button(msg('试听接点 ') + sec(at), () => jumpTo(o, at), false, 'small'))
            ) : null,
            !inTrash && !pickingVersions && h('div', { class: 'vs-version-actions' },
              button(msg('预览'), () => {
                selected = o.id;
                previewMode = 'item';
                if (o.variant?.repair?.clip && n) {
                  active = Math.max(0, Math.min(o.variant.repair.clip - 1, n - 1));
                  playhead = layout.rows[active]?.from ?? 0;
                }
                draw();
              }, false, 'small'),
              o.variant && !o.variant.repair?.original && o.variant.polish?.style !== 'original' && o.revision === revision
                ? button(msg('应用此版'), () => perform(async () => {
                  if (o.variant.mv && !await confirmMvRatio(state, mvVideoRatio(o))) return;
                  state = await send('adopt', { id: o.id }); active = 0; previewMode = 'timeline';
                }), running, 'small primary') : null,
              button(msg('发布'), () => openPublishDialog({ projectId: project.projectId, defaultMediaId: o.id }), running, 'small'),
              h('a', { class: 'btn small', href: url(o.id), download: project.title + '-' + label(o) + '.mp4', text: msg('下载') })
            )
          ));
        }
        rightBody.append(list);
      }
    } else if (rightTab === 'notes') {
      const allNotes = [...(state.notes ?? [])].sort((a, b) => Number(a.resolved) - Number(b.resolved) || a.time - b.time);
      if (!allNotes.length) {
        rightBody.append(h('div', { class: 'vs-pane-empty muted small' },
          h('p', { text: msg('点击预览区上方「指着说」后在画面框选区域，即可生成带精确时间码与坐标的批注并复制给 Agent。') }),
          n ? button(msg('开始框选画面'), () => { previewMode = 'timeline'; pointMode = true; pauseMonitor(); draw(); }, running, 'small primary') : null
        ));
      } else {
        const list = h('div', { class: 'vs-version-list' });
        for (const note of allNotes) {
          const loc = [
            note.clip != null ? msg`片段 #${note.clip}` : null,
            formatClock(note.time),
            note.layer?.label ? note.layer.label : (note.box ? msg`框选 ${Math.round(note.box.w * 100)}%×${Math.round(note.box.h * 100)}%` : null)
          ].filter(Boolean).join(' · ');
          const resInfo = note.resolution ?? null;
          const resOutput = resInfo?.outputId ? (state.outputs ?? []).find(o => o.id === resInfo.outputId) : null;
          const beforeRev = resInfo?.beforeRevision ?? note.beforeRevision ?? note.revision;
          const afterRev = resInfo?.afterRevision ?? null;
          const canRevert = Boolean(
            note.resolved && !resInfo?.accepted && Number.isInteger(beforeRev) && beforeRev !== revision
            && (beforeRev === 0 || (state.history ?? []).includes(beforeRev))
          );
          const badgeText = !note.resolved ? msg('待改') : resInfo?.accepted ? msg('已采纳') : msg('已改待核对');
          const badgeClass = 'badge' + (!note.resolved ? '' : resInfo?.accepted ? ' ok' : ' info');
          list.append(h('div', { class: 'vs-version-card vs-note-card' + (note.id === focusedNoteId ? ' is-active' : '') + (note.resolved ? ' is-resolved' : '') },
            h('div', { class: 'vs-version-head' },
              h('strong', { class: 'mono small', text: loc }),
              h('span', { class: badgeClass, text: badgeText })
            ),
            h('p', { class: 'vs-note-text', text: note.text }),
            resInfo && (resInfo.summary || (afterRev != null && afterRev !== beforeRev)) ? h('div', { class: 'muted small' },
              afterRev != null && afterRev !== beforeRev ? h('span', { class: 'mono', text: `V${beforeRev} → V${afterRev}` + (resInfo.summary ? ' · ' : '') }) : null,
              resInfo.summary ? h('span', { text: resInfo.summary }) : null
            ) : null,
            h('div', { class: 'vs-version-actions' },
              button(msg('定位'), () => {
                previewMode = 'timeline';
                focusedNoteId = note.id;
                playhead = note.time;
                if (note.clip != null && note.clip <= plan.clips.length) active = note.clip - 1;
                pauseMonitor();
                draw();
              }, false, 'small'),
              resOutput ? button(msg('对比成片'), () => {
                selected = resOutput.id;
                previewMode = 'item';
                focusedNoteId = note.id;
                pauseMonitor();
                draw();
                const v = root.querySelector('.vs-preview-frame video');
                if (v) v.addEventListener('loadedmetadata', () => {
                  v.currentTime = Math.max(0, note.time - 0.5);
                }, { once: true });
              }, false, 'small primary') : null,
              note.resolved && !resInfo?.accepted ? button(msg('采纳此改'), () => perform(async () => {
                state = await send('note', { action: 'accept', id: note.id });
                toast(msg('已采纳本次修改'));
              }), running, 'small primary') : null,
              canRevert ? button(msg('保留原版'), () => perform(async () => {
                state = await send('note', { action: 'revert', id: note.id });
                toast(msg`已撤回到批注前版本 V${beforeRev}`);
              }), running, 'small') : null,
              !note.resolved ? button(msg('发给 Agent'), () => dispatchNoteToAgent(note), false, 'small primary') : null,
              button(msg('复制'), async () => {
                const ok = await copyToClipboard(formatNoteReference(note, project.title));
                toast(ok ? msg('已复制结构化批注，直接粘贴到聊天即可') : msg('浏览器未允许写入剪贴板'));
              }, false, 'small'),
              button(note.resolved ? msg('重开') : msg('已处理'), () => perform(async () => {
                state = await send('note', { action: note.resolved ? 'reopen' : 'resolve', id: note.id });
                if (note.id === focusedNoteId && !note.resolved) focusedNoteId = null;
              }), running, 'small'),
              button(msg('删除'), () => perform(async () => {
                state = await send('note', { action: 'remove', id: note.id });
                if (note.id === focusedNoteId) focusedNoteId = null;
              }), running, 'small danger')
            )
          ));
        }
        rightBody.append(list);
      }
    }

    const rightPane = studioPane('right', msg('检查器'), rightTabBar, rightBody);
    drawnActive = active;

    // ── Bottom Multi-Track Canvas Timeline ─────────────────────────────
    currentTimeline = createStudioTimeline({
      state,
      url,
      active,
      playhead,
      running,
      dimSelection: Boolean(previewMode === 'item' && src && src.kind !== 'output' && !itemClipMatch),
      trackPrefs,
      onNarration: openNarration,
      onEditNarrationCue: (index, cue) => {
        pauseMonitor();
        editScriptLineDialog({
          state, line: index + 1, start: cue.start, end: cue.end, text: cue.text, target: 'narration', running,
          change: (op, args) => perform(async () => {
            state = await send(op, args);
            if (op === 'narration' && args?.action === 'generate' && state.job?.state === 'done') narrationReady();
          })
        });
      },
      onSelectClip: (idx, atTime) => {
        active = idx;
        selected = null;
        previewMode = 'timeline';
        playhead = atTime ?? layout.rows[idx]?.from ?? 0;
        if (rightTab === 'settings') rightTab = 'clip';
        inspectorContextLabel = null;
        draw();
      },
      onSelectTrack: kind => {
        selected = null;
        previewMode = 'timeline';
        rightTab = 'settings';
        if (kind === 'music') {
          inspectorContextLabel = msg('背景音乐');
          group.expand('mix');
          panes.reveal('right');
        } else if (kind === 'subtitle') {
          inspectorContextLabel = msg('字幕与样式');
          group.expand('captions');
          panes.reveal('right');
        } else {
          inspectorContextLabel = msg('项目全局设置');
        }
        draw();
      },
      onSeek: t => {
        if (previewMode !== 'timeline') {
          const row = rowAtTime(t);
          if (row) active = row.index;
          selected = null;
          previewMode = 'timeline';
          playhead = t;
          draw();
          return;
        }
        stopPlayback();
        bgmAudio.pause();
        playToggleBtn.replaceChildren(icon('play'));
        syncTimelineMonitor(t, { forceSeek: true });
      },
      onSeekEnd: () => {
        if (!playing && active !== drawnActive) draw();
      },
      onSplit: t => patch({ op: 'split', at: Number(t.toFixed(3)) }),
      onFastTrim: (planTrim, side) => patch(
        { op: 'set', clip: planTrim.index + 1, ...planTrim.patch },
        planTrim.index,
        { nextPlayhead: planTrim.nextPlayhead, toast: side === 'left' ? msg('已裁掉播放头左侧') : msg('已裁掉播放头右侧') }
      ),
      onMove: (fromIdx, toIdx) => patch({ op: 'move', clip: fromIdx + 1, to: toIdx + 1 }, toIdx),
      onTrim: (idx, change) => patch({ op: 'set', clip: idx + 1, ...change }, idx),
      onDuplicate: idx => patch({ op: 'copy', clip: idx + 1 }, idx + 1),
      onRemove: idx => patch({ op: 'remove', clip: idx + 1 }, Math.max(0, idx - 1)),
      onSlip: openSlip,
      onRetime: openRetime,
      onCopyAttrs: doCopyAttrs,
      onPasteAttrs: doPasteAttrs,
      hasCopiedAttrs: Boolean(copiedAttrs),
      onToggleTrackLock: next => patch({ op: 'settings', lockedTrack: next }),
      onDropFiles: importFiles,
      onDropAsset: dropAssetOnTimeline,
      getDraggedAsset: () => draggedAsset
    });

    const workspace = h('div', { class: 'vs-workspace' }, leftPane, centerStage);
    const dock = h('div', { class: 'vs-timeline-dock' }, currentTimeline.el);
    const body = h('div', { class: 'vs-body' }, h('div', { class: 'vs-primary-col' }, workspace, dock), rightPane);
    root.replaceChildren(header, body);
    if (keepLeftScroll && prevLeftScroll > 0) leftBody.scrollTop = prevLeftScroll;
    if (keepRightScroll && prevRightScroll > 0) rightBody.scrollTop = prevRightScroll;
    if (prevCenterScroll > 0) centerStage.scrollTop = prevCenterScroll;
    drawnLeftTab = leftTab;
    drawnRightTab = rightTab;

    if (running) timer = setTimeout(() => { if (root.isConnected) refresh(); }, 1200);
  }

  root.ondragover = e => { e.preventDefault(); root.classList.add('ed-drag'); };
  root.ondragleave = () => root.classList.remove('ed-drag');
  root.ondrop = e => {
    e.preventDefault();
    root.classList.remove('ed-drag');
    draggedAsset = null;
    if (state.job?.state !== 'running' && e.dataTransfer?.files?.length) importFiles(e.dataTransfer.files);
  };

  root.tabIndex = -1;
  root.addEventListener('keydown', e => {
    if (e.target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.target.isContentEditable)) return;
    if (document.querySelector('dialog[open]')) return;
    const k = e.key.toLowerCase();
    if (e.key === 'Escape') {
      if (pointMode) { pointMode = false; draw(); return; }
      if (currentTimeline?.getTool?.() === 'razor') { e.preventDefault(); currentTimeline.setTool('select'); return; }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && k === 'z') {
      if (state.canUndo && state.job?.state !== 'running') {
        e.preventDefault();
        perform(async () => { state = await send('undo'); });
      }
      return;
    }
    if (((e.metaKey || e.ctrlKey) && e.shiftKey && k === 'z') || (e.ctrlKey && !e.metaKey && k === 'y')) {
      if (state.canRedo && state.job?.state !== 'running') {
        e.preventDefault();
        perform(async () => { state = await send('redo'); });
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && k === 'b') {
      if (currentTimeline?.splitAtPlayhead?.()) e.preventDefault();
      return;
    }
    if (!e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.key === '\\' && previewMode === 'timeline' && state.plan.clips.length) {
        e.preventDefault();
        compareOriginal = !compareOriginal;
        const btn = root.querySelector('.vs-compare-btn');
        if (btn) {
          btn.classList.toggle('is-active', compareOriginal);
          btn.setAttribute('aria-pressed', String(compareOriginal));
        }
        currentStage?.setCompareOriginal?.(compareOriginal);
        return;
      }
      if (k === 'q' && currentTimeline?.triggerFastTrim?.('left')) { e.preventDefault(); return; }
      if (k === 'w' && currentTimeline?.triggerFastTrim?.('right')) { e.preventDefault(); return; }
      if (k === 's' && currentTimeline?.splitAtPlayhead?.()) { e.preventDefault(); return; }
      if (k === 'b' && state.plan.clips.length && !state.plan.lockedTrack && state.job?.state !== 'running') {
        e.preventDefault();
        currentTimeline?.setTool?.(currentTimeline.getTool() === 'razor' ? 'select' : 'razor');
        return;
      }
      if (k === 'v' && currentTimeline?.getTool?.() === 'razor') {
        e.preventDefault();
        currentTimeline.setTool('select');
        return;
      }
    }
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && state.plan.clips.length) {
      const k = e.key.toLowerCase();
      if (k === 'c') {
        e.preventDefault();
        const target = state.plan.clips[active], a = state.assets.find(x => x.id === target?.id);
        if (target) {
          copiedAttrs = copyClipAttrs(target, a);
          toast(msg`已复制第 ${active + 1} 段属性，按 ⌘⇧V 粘贴到目标片段`);
          draw();
        }
      } else if (k === 'v' && copiedAttrs) {
        e.preventDefault();
        const target = state.plan.clips[active], a = state.assets.find(x => x.id === target?.id);
        if (target && !state.plan.lockedTrack && !target.locked) {
          openPasteAttrsDialog({
            source: copiedAttrs, targetIndex: active, targetAsset: a,
            onApply: attrs => patch({ op: 'set', clip: active + 1, ...attrs }, active)
          });
        }
      }
    }
  });

  draw();
  return root;
}
