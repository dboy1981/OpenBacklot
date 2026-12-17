// Standalone Video Studio workspace (OpenMotion-inspired).
// Reuses the full edit-project backend and adds multi-track Canvas timeline & HTML motion clips.
// Zero frameworks, strict CSP (no inline style attributes).
import { picturePanel } from './edit-picture.js';
import { lyricsPanel } from './edit-lyrics.js';
import { motionStudioPanel } from './edit-motion-panel.js';
import { lyricStyles } from './lyric-motion.js';
import { repairPanel, batchPanel } from './edit-repair.js';
import { scriptPanel } from './edit-script.js';
import { createStudioTimeline, buildClipLayout, formatClock } from './studio-timeline.js';
import { h, api, apiRaw, icon, showError, toast, formDialog, confirmDialog } from './dom.js';

const kinds = { video: '视频', image: '图片', audio: '音频', subtitle: '字幕' };
const sec = t => Number((Number(t) || 0).toFixed(2)) + ' 秒';
const styleNames = { original: '原剪辑', calm: '舒缓版', balanced: '自然版', brisk: '紧凑版' };
const goalOptions = [['balanced', '均衡'], ['suspense', '悬疑'], ['emotion', '情感'], ['ad', '广告'], ['talk', '口播']];
const storyNames = { product: '产品开场', speech: '整句开场', pair: '动作接反应', original: '原序', natural: '环境开场', hook: '问句或反应开场' };
const orderNames = orders => orders.map(k => storyNames[k]).join(' / ');
const storyLine = v => v.sources.map(t => t.name + ' ' + t.start + '–' + t.end + ' 秒').join('、') + ' · ' + v.reason;
const motionTemplateNames = {
  title_card: '片头标题卡',
  chapter_card: '章节标题卡',
  chat_bubble: '手机对话气泡',
  countdown: '数字倒计时',
  custom_html: '自定义 HTML 代码'
};
const motionThemeOptions = [
  ['midnight', '午夜蓝（Midnight）'],
  ['amber_noir', '琥珀暗调（Amber Noir）'],
  ['crimson_alert', '赤红警示（Crimson）'],
  ['clean_paper', '极简纸白（Clean Paper）']
];

const label = o => o.lyrics
  ? '歌词 · ' + (o.lyrics.layout === 'gap-panels' ? '清晰卡点' : o.lyrics.layout === 'panels' ? '原速分屏' : o.lyrics.style === 'layer' ? '歌词独立校时' : o.lyrics.style === 'original' ? '原动效校时' : lyricStyles[o.lyrics.style])
  : o.variant?.recut?.edition ? (o.variant.recut.edition === 'smart' ? '接点修复版' : '严格版') + ' · ' + o.variant.recut.from + '–' + o.variant.recut.to + ' 秒'
  : o.variant?.recut?.kind === 'range' ? '局部替换 · ' + o.variant.recut.from + '–' + o.variant.recut.to + ' 秒'
  : o.variant?.recut?.kind === 'hold' ? '延长' + o.variant.recut.action + ' · +' + sec(o.variant.recut.extra)
  : o.variant?.recut ? '返剪 · 第 ' + o.variant.recut.head + ' 版开头接第 ' + o.variant.recut.body + ' 版'
  : o.variant?.repair ? '第 ' + o.variant.repair.clip + ' 段 · ' + (o.variant.repair.original ? '修复前' : '修复后') + ' · V' + o.revision
  : o.variant?.story ? (o.variant.story.orders ? orderNames(o.variant.story.orders) : '自动粗剪') + ' · ' + o.variant.story.steps.length + ' 段 · V' + o.revision
  : o.variant?.intent ? '按意图试剪 · V' + o.revision
  : o.variant?.polish ? styleNames[o.variant.polish.style] + ' · V' + o.revision
  : o.variant?.assembly ? '组接 · ' + o.variant.assembly.sources.length + ' 段 · V' + o.revision
  : o.variant?.match ? '选段 · ' + (o.variant.match.query || o.variant.match.text.slice(0, 12)) + ' · V' + o.revision
  : o.variant ? '候选 · ' + o.variant.targets.join(' / ') + ' 秒 · V' + o.revision
  : (o.mode === 'preview' ? '试播' : '成片') + ' · V' + o.revision;

const wrap = (name, el) => h('label', { class: 'ed-field' }, name, el);
const musicFits = { loop: '从入点顺着放', bars: '按小节循环', ending: '原曲结尾落在片尾' };

function choose(items, value, onchange) {
  const node = h('select', { onchange: () => onchange(node.value) }, items.map(([id, text]) => h('option', { value: id, text })));
  node.value = value ?? '';
  return node;
}

function reviewPanel(src, player, choices, send, button) {
  const labels = { black: '黑场', freeze: '静帧', silence: '静音' };
  const media = player.querySelector('video, audio');
  const seek = at => {
    if (!media) return;
    media.currentTime = at;
    media.pause();
    media.scrollIntoView({ block: 'nearest' });
  };
  const panel = h('details', { class: 'ed-review' }, h('summary', { text: src.kind === 'audio' ? '声音检查' : '技术检查与 A/B 版本对照' }));
  const controls = h('fieldset', { class: 'ed-bar' });
  const result = h('div', { class: 'ed-review-result', 'aria-live': 'polite' });
  async function work(title, fn) {
    if (controls.disabled) return;
    controls.disabled = true;
    result.replaceChildren(h('span', { class: 'small muted', text: title }));
    try { const data = await fn(); result.replaceChildren(...data); }
    catch (e) { result.replaceChildren(h('p', { text: e.message || '读取失败' })); }
    finally { controls.disabled = false; }
  }
  const inspect = (offset = 0) => work('正在本机检测画面与声音…', async () => {
    const { qc } = await send('qc', { id: src.id, offset });
    const q = qc.items[0], a = q.audio, v = q.video;
    const sound = !a ? '无音轨' : !a.loudnessMeasured ? '响度未测得'
      : [a.integratedLufs == null ? '低于响度测量范围' : a.integratedLufs + ' LUFS', a.truePeakDbtp != null ? '真峰值 ' + a.truePeakDbtp + ' dBTP' : ''].filter(Boolean).join(' · ');
    const nodes = [
      h('strong', { text: [v && v.width + ' × ' + v.height, sec(q.duration), sound].filter(Boolean).join(' · ') }),
      h('p', { class: 'muted small', text: '共 ' + q.total + ' 个待核对区间。点时间定位，黑场、停顿和定格可以是有意安排。' })
    ];
    for (const row of q.intervals) {
      const clips = row.sources?.map(c => c.clip).join('、');
      nodes.push(button(labels[row.kind] + ' · ' + sec(row.from) + ' – ' + sec(row.to) + (clips ? ' · 第 ' + clips + ' 段' + (row.sourceCount ? ' 等' : '') : ''), () => seek(row.from)));
    }
    if (offset) nodes.push(button('上一页', () => inspect(Math.max(0, offset - 8))));
    if (q.nextOffset != null) nodes.push(button('下一页', () => inspect(q.nextOffset)));
    return nodes;
  });
  controls.append(button(src.kind === 'audio' ? '检测声音' : '检测画面与声音', () => inspect()));
  if (src.kind === 'output') controls.append(button('查播放头来源', () => {
    const at = media?.currentTime ?? 0;
    work('正在核对原片…', async () => {
      const { trace } = await send('trace', { id: src.id, at });
      return [
        h('span', { class: 'muted small', text: '按导出时的 V' + trace.revision + ' 时间线，播放头前后各 0.5 秒' }),
        ...trace.parts.map(c => button('第 ' + c.clip + ' 段 · ' + c.name + (c.kind === 'video' ? ' · 原片 ' + sec(c.sourceStart) + ' – ' + sec(c.sourceEnd) : ' · 图片') +
          (c.visual?.replaced ? ' · 原声 ' + (c.audio.hasAudio ? c.audio.name : '静音') + (c.subtitle ? ' · 底版字幕' : '') : ''), () => seek(c.from)))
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
    controls.append(wrap('切点左侧段号', clip), button('连看切点', () => work('正在定位切点…', async () => {
      const { seam } = await send('seam', { id: src.id, clip: clip.valueAsNumber });
      const play = () => {
        media.currentTime = seam.start;
        stop = seam.end;
        media.play().catch(() => toast('已定位到切点，点播放核对'));
      };
      play();
      return [
        h('span', { text: '切点 ' + sec(seam.at) + ' · 共 ' + seam.total + ' 个切点' }),
        button('重播', play),
        h('p', { class: 'muted small', text: seam.parts.map(part => part.name).join(' → ') })
      ];
    })));
  }
  panel.append(controls);
  if (choices.length && src.kind !== 'audio') {
    const pick = choose(choices.map(c => [c.id, c.name || label(c)]), choices[0].id, () => result.replaceChildren());
    const offset = h('input', { type: 'number', step: 0.001, value: 0, min: -86400, max: 86400 });
    const compare = sync => work(sync ? '正在用原声校准两版时间…' : '正在对齐两版画面…', async () => {
      const { pair, sync: alignment } = await send('pair', {
        id: src.id, compareId: pick.value,
        ...(sync ? { sync: true } : { offsetSeconds: offset.valueAsNumber })
      });
      if (!pair) return [h('p', { text: alignment.reason + '。保留原偏移，可手动调整。' })];
      if (alignment) offset.value = alignment.offsetSeconds;
      const bytes = Uint8Array.from(atob(pair.image.split(',')[1]), c => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = h('canvas', {
        class: 'ed-pairs', width: bitmap.width, height: bitmap.height, role: 'img',
        'aria-label': '左列为当前视频，右列为对照视频，按时间从上到下排列'
      });
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      bitmap.close();
      return [
        ...(alignment ? [h('p', {
          class: 'small', text: '右侧偏移 ' + alignment.offsetSeconds + ' 秒 · ' + alignment.windows +
            ' 段原声吻合 · 核对区间 ' + alignment.checked.join('–') + ' 秒。请再核对口型。'
        })] : []),
        h('div', { class: 'ed-pair-labels' }, h('span', { text: src.name || label(src) }), h('span', { text: pick.selectedOptions[0].textContent })),
        canvas,
        h('div', { class: 'ed-bar' }, pair.rows.map((r, i) => button('第 ' + (i + 1) + ' 行 · ' + sec(r.left) + ' / ' + sec(r.right), () => seek(r.left))))
      ];
    });
    controls.append(wrap('右侧对照', pick), wrap('右侧偏移 / 秒', offset),
      button('按原声对齐', () => compare(true)), button('并排取帧', () => compare(false)));
    offset.oninput = () => result.replaceChildren();
  }
  panel.append(result);
  return panel;
}

export async function editProject(project, options = {}) {
  const route = '/projects/' + project.projectId + '/edit';
  const url = id => '/api' + route + '/' + id;
  const root = h('section', { class: 'vs-editor' });
  let state = await api(route);
  let selected = state.outputs.findLast(o => !o.variant && o.revision === state.revision)?.id ?? null;
  let previewMode = selected ? 'item' : 'timeline';
  const reviews = new Map(), lyricUi = {}, pictureUi = {}, motionUi = {};
  const trackPrefs = { lockedV: false, mutedA: false, snap: true, zoom: 1, scroll: 0 };
  let active = 0, playhead = 0, playing = false, playbackRate = 1, loopPlay = false;
  let leftTab = 'assets', rightTab = 'clip', rightOpen = true, leftOpen = true;
  let locked = false, timer, rafId = 0, lastTick = 0;
  let scriptOpen = true, findOpen = true, query = '', scope = 'all', offset = 0;
  let currentTimeline = null;

  const send = (op, extra = {}, mode) => api(route, { method: 'POST', body: { revision: state.revision, cutPlan: { op, ...extra }, mode } });
  const button = (text, fn, disabled = false, css = '') => h('button', { type: 'button', text, class: css, disabled, onclick: fn });

  function stopPlayback() {
    playing = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    root.querySelectorAll('.vs-preview-frame video, .vs-preview-frame audio').forEach(el => { try { el.pause(); } catch {} });
  }

  async function perform(work) {
    if (locked) return;
    stopPlayback();
    locked = true;
    clearTimeout(timer);
    root.setAttribute('aria-busy', 'true');
    const before = state.revision;
    try { await work(); }
    catch (e) { showError(e); state = await api(route).catch(() => state); }
    finally {
      if (before !== state.revision) {
        active = Math.max(0, Math.min(active, state.plan.clips.length - 1));
        if (previewMode === 'item' && selected && !state.assets.some(a => a.id === selected) && !state.outputs.some(o => o.id === selected)) {
          previewMode = 'timeline';
          selected = null;
        }
      }
      locked = false;
      root.removeAttribute('aria-busy');
      draw();
    }
  }

  const patch = (change, nextActive) => perform(async () => {
    state = await send('patch', { changes: [change] });
    if (nextActive != null) active = Math.max(0, Math.min(nextActive, state.plan.clips.length - 1));
    previewMode = 'timeline';
  });

  const exportCut = mode => perform(async () => {
    const out = await send('render', {}, mode);
    state = out;
    if (out.output) {
      selected = out.output.id;
      previewMode = 'item';
      toast('沿用当前版本的' + (mode === 'preview' ? '试播' : '成片'));
    }
  });

  const refresh = () => perform(async () => {
    const was = state.job;
    state = await api(route);
    if (was?.state === 'running' && state.job?.state === 'done') {
      if (state.job.kind === 'transcribe') { leftTab = 'captions'; toast('原声转写完成，可在文稿中删句'); }
      else if (state.job.kind === 'lyric_align') { leftTab = 'ai'; toast('歌词对齐完成，请核对再导出'); }
      else if (state.job.kind === 'batch_qc') { leftTab = 'ai'; toast('批量检查完成'); }
      else if (state.job.results?.length) {
        selected = state.job.recommended ?? state.job.results[0];
        previewMode = 'item';
        rightTab = 'versions';
        if (state.job.multiStory) {
          const { comparison } = await send('compare', { batch: state.job.id });
          reviews.set(state.job.id, comparison);
          if (comparison.recommended) selected = comparison.recommended;
        }
        toast('试剪版本已就绪，可切换对比并应用');
      } else {
        const latest = state.outputs.findLast(o => o.revision === state.revision);
        if (latest) { selected = latest.id; previewMode = 'item'; rightTab = 'versions'; }
        toast(state.job.step || '处理完成');
      }
    }
  });

  const importFiles = files => perform(async () => {
    let added = 0;
    for (const f of files) {
      const before = state.assets.length;
      state = await apiRaw(route + '/upload?revision=' + state.revision + '&name=' + encodeURIComponent(f.name), f, f.type || 'application/octet-stream');
      if (state.assets.length > before) added++;
    }
    if (added) {
      previewMode = 'timeline';
      toast('已导入 ' + added + ' 个素材');
    } else toast('相同素材已在项目中');
  });

  const createMotionClip = async () => {
    const form = await formDialog('新建 HTML 动效片段', [
      { name: 'template', label: '动效模板', type: 'select', value: 'title_card', options: Object.entries(motionTemplateNames) },
      { name: 'theme', label: '配色主题', type: 'select', value: 'midnight', options: motionThemeOptions },
      { name: 'title', label: '主标题 / 顶部标题', value: project.title || '开场标题', required: true },
      { name: 'subtitle', label: '副标题（可选）', placeholder: '例如 第一章 · 雨夜站台' },
      { name: 'duration', label: '时长（1–15 秒）', type: 'number', value: '3' },
      { name: 'html', label: '自定义 HTML（仅选「自定义 HTML 代码」时生效）', type: 'textarea', code: true, placeholder: '<!doctype html><html>...</html>' }
    ], '渲染并加入时间线');
    if (!form) return;
    await perform(async () => {
      const res = await send('webMotion', {
        template: form.template,
        theme: form.theme,
        title: form.title,
        subtitle: form.subtitle,
        duration: Number(form.duration) || 3,
        html: form.template === 'custom_html' ? form.html : undefined,
        insert: true
      });
      state = res;
      active = Math.max(0, state.plan.clips.length - 1);
      previewMode = 'timeline';
      leftTab = 'compositions';
      toast('HTML 动效片段已生成并加入时间线');
    });
  };

  function draw() {
    clearTimeout(timer);
    stopPlayback();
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
      title: '返回原剧集成片页',
      text: `来自《${state.sourceDrama.title}》第 ${state.sourceDrama.episode} 集 ↗`
    }) : null;

    const header = h('header', { class: 'vs-header' },
      h('div', { class: 'vs-header-left' },
        options.toggleProjects ? h('button', {
          type: 'button',
          class: 'vs-icon-btn',
          title: '切换工程列表',
          onclick: options.toggleProjects
        }, icon('panel')) : null,
        h('span', { class: 'vs-autosave' }, h('i', { class: 'vs-dot' }), `自动保存 · V${revision}`),
        sourceBadge
      ),
      h('div', { class: 'vs-header-center' },
        h('strong', { class: 'vs-project-title', text: project.title }),
        h('span', { class: 'vs-project-meta muted small', text: `${n} 段 · ${sec(state.duration)}` })
      ),
      h('div', { class: 'vs-header-right' },
        h('button', {
          type: 'button', class: 'vs-icon-btn', title: '撤销',
          disabled: running || !state.canUndo,
          onclick: () => perform(async () => { state = await send('undo'); })
        }, icon('undo')),
        h('button', {
          type: 'button', class: 'vs-icon-btn', title: '重做',
          disabled: running || !state.canRedo,
          onclick: () => perform(async () => { state = await send('redo'); })
        }, icon('redo')),
        h('button', {
          type: 'button', class: 'vs-icon-btn' + (rightOpen && rightTab === 'versions' ? ' is-active' : ''),
          title: '历史与导出版本',
          onclick: () => { rightOpen = true; rightTab = 'versions'; draw(); }
        }, icon('clock'), outputs.length ? h('span', { class: 'vs-mini-count', text: String(outputs.length) }) : null),
        h('button', {
          type: 'button', class: 'vs-icon-btn', title: '导入本地素材', disabled: running,
          onclick: () => pick.click()
        }, icon('upload'), h('span', { text: '导入' })),
        button('试播', () => exportCut('preview'), running || !n, 'small'),
        h('button', {
          type: 'button', class: 'vs-export-btn', disabled: running || !n,
          onclick: () => exportCut('final')
        }, icon('export'), h('span', { text: 'Export 导出' })),
        h('button', {
          type: 'button', class: 'vs-icon-btn' + (rightOpen ? ' is-active' : ''),
          title: rightOpen ? '收起右侧检查器' : '展开右侧检查器',
          onclick: () => { rightOpen = !rightOpen; draw(); }
        }, icon('sliders')),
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
        const canvas = h('canvas', { class: 'ed-pairs', width: bitmap.width, height: bitmap.height, role: 'img', 'aria-label': '按时间排列的原片抽帧' });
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
          const input = await formDialog('补看画面 · ' + count + ' 帧', [
            { type: 'static', text: next.name + ' · ' + next.start + '–' + next.end + ' 秒。按从左到右、从上到下的顺序编号，从 1 开始。' },
            ...(sample.priority ? [{
              type: 'static', text: '本机抽查 ' + sample.priority.compared + ' 个区间 · ' + sample.priority.reason +
                (sample.priority.collapsed ? '。已折叠 ' + sample.priority.collapsed + ' 张相同抽帧，保留首尾。' : '。')
            }] : []),
            { type: 'frameSheet', canvas },
            { type: 'textarea', name: 'lines', value, label: '每行写一个动作，整组相同可只写描述', placeholder: count > 1 ? '1-2 放下车票' : '车站全景' },
            { type: 'static', text: error || '只保存本机标注。「看不清」会记为已看，取消则不保存本组。' }
          ], '保存并继续', { extraActions: [{ label: '看不清', value: 'skip' }] });
          if (!input) return;
          value = input.lines.trim();
          if (input._action === 'skip' && !value) { observations = []; break; }
          const lines = value.split(/\n+/).map(x => x.trim());
          const rows = lines.map(line => {
            const m = line.match(/^(\d+)(?:[-–至](\d+))?\s+(.+)$/);
            if (m) return { first: Number(m[1]), last: Number(m[2] ?? m[1]), text: m[3].trim() };
            if (lines.length === 1 && !/^\d+[-–至]/.test(line)) return { first: 1, last: count, text: line };
          });
          if (input._action === 'skip') { error = '已有描述，清空后才能标为看不清。'; continue; }
          if (rows.length > 16 || rows.some(x => !x || !x.text || x.text.length > 180 || x.first < 1 || x.last < x.first || x.last > count)) {
            error = '请按“帧号 描述”填写，帧号限 1–' + count + '，最多 16 行，每行描述 1–180 字。'; continue;
          }
          observations = rows;
        }
        ({ auto: a } = await send('auto', { answer: { key: sample.key, observations } }));
      }
      if (a.state === 'blocked' || a.state === 'unchanged') {
        const notes = [...a.notes];
        if (a.next) notes.push('待标注 · ' + a.next.name + ' ' + a.next.start + '–' + a.next.end + ' 秒，可在「自动粗剪」中标注下一段。');
        await formDialog(a.state === 'unchanged' ? '建议保留原剪辑' : '暂未试剪', notes.map(text => ({ type: 'static', text })), '知道了');
        return;
      }
      if (a.state === 'done' && a.route === 'compare') {
        const { comparison } = await send('compare', { batch: a.batch, goal: a.goal });
        reviews.set(a.batch, comparison);
        if (comparison.recommended) { selected = comparison.recommended; previewMode = 'item'; rightTab = 'versions'; }
        toast(comparison.reason);
        return;
      }
      const ok = await formDialog(a.suggestion ? '推荐剪法' : '试剪方案', a.notes.map(text => ({ type: 'static', text })), '生成候选');
      if (!ok) return;
      const { auto: r } = await send('auto', { brief, token: a.token, waitMs: 0 });
      state = await api(route);
      if (r.reused) { selected = r.recommended ?? r.candidates[0].id; previewMode = 'item'; rightTab = 'versions'; toast('已复用候选'); }
      else if (state.job?.state === 'done') { selected = state.job.recommended ?? state.job.results?.[0]; previewMode = 'item'; rightTab = 'versions'; }
    });

    const groups = new Map();
    for (const o of outputs) if (o.batch && o.revision === revision) (groups.get(o.batch) ?? groups.set(o.batch, []).get(o.batch)).push(o);

    async function recut(batch, mode) {
      const list = batch ? groups.get(batch) ?? [] : [];
      const choices = list.map((o, i) => [o.id, '第 ' + (i + 1) + ' 版 · ' + label(o) + ' · ' + sec(o.duration)]);
      let current = mode === 'range'
        ? { base: list[0]?.id, donor: list[1]?.id, from: '0', to: '3' }
        : mode === 'hold' ? { action: '', extra: '0.5' }
        : { head: list[0]?.id, body: list[1]?.id, at: '3' };
      while (true) {
        const input = await formDialog(mode === 'range' ? '局部替换（含原声）' : mode === 'hold' ? '延长动作' : '跨版本返剪', mode === 'range' ? [
          { type: 'static', text: '把替换源里这一段的画面和原声换进底版，不修改原时间线。' },
          { type: 'select', name: 'base', label: '底版', options: choices, value: current.base },
          { type: 'select', name: 'donor', label: '替换源', options: choices, value: current.donor },
          { name: 'from', label: '起始秒', value: current.from, required: true },
          { name: 'to', label: '结束秒', value: current.to, required: true }
        ] : mode === 'hold' ? [
          { type: 'static', text: '按已标注的动作或人物延长尾帧，不超出原片长度。' },
          { name: 'action', label: '动作或人物关键词', value: current.action, placeholder: '例如 眼神、放下车票', required: true },
          { name: 'extra', label: '延长秒数（0.1–3 秒）', value: current.extra, required: true }
        ] : [
          { type: 'static', text: '只比较这一组的两个版本，不修改当前时间线。' },
          { type: 'select', name: 'head', label: '用这一版的开头', options: choices, value: current.head },
          { type: 'select', name: 'body', label: '接这一版的后段', options: choices, value: current.body },
          { name: 'at', label: '切点（秒）', value: current.at, required: true }
        ], '查看方案');
        if (!input) return;
        current = input;
        const spec = mode === 'range'
          ? { base: input.base, donor: input.donor, from: Number(input.from), to: Number(input.to) }
          : mode === 'hold' ? { action: input.action.trim(), extra: Number(input.extra) }
          : { head: input.head, body: input.body, at: Number(input.at) };
        let r;
        try { ({ recut: r } = await send('recut', { ...spec, planOnly: true })); }
        catch (e) { showError(e); continue; }
        const ok = await formDialog('返剪方案 · 预计 ' + sec(r.duration), [
          { type: 'static', text: r.brief },
          ...(r.seam?.notes ?? r.notes).map(text => ({ type: 'static', text }))
        ], r.seam?.hasSmart ? '生成两版并比较' : '生成试片', { extraActions: [{ label: '调整参数', value: 'edit' }] });
        if (!ok) return;
        if (ok._action === 'edit') continue;
        return perform(async () => {
          state = await send('recut', { ...spec, token: r.token });
          if (state.reused) { selected = state.output.id; previewMode = 'item'; rightTab = 'versions'; toast('已复用同一返剪试片'); }
        });
      }
    }

    const picture = picturePanel({
      state, ui: pictureUi, button, choose, wrap, url, running, submit: (op, args) => perform(async () => {
        const result = await send(op, args);
        state = op === 'recut' ? await api(route) : result;
        pictureUi.open = op === 'recut';
        pictureUi.warning = result.sync?.state === 'uncertain' ? result.sync.reason + '。本次未试剪，可手动指定起点。' : '';
        if (result.sync?.state === 'matched') pictureUi.selection = { base: result.base, source: result.source, range: result.range, batch: result.batch };
        if (op === 'adopt') toast('已应用换画，可撤销');
      })
    });

    // ── Center Preview Monitor & Timeline Playback ─────────────────────
    const src = previewMode === 'item'
      ? (outputs.find(o => o.id === selected) ?? assets.find(a => a.id === selected) ?? null)
      : null;

    const previewFrame = h('div', { class: 'vs-preview-frame' });
    const stageVideo = h('video', { playsInline: true, preload: 'metadata' });
    const stageImg = h('img', { alt: '预览画面', hidden: true });
    const stageAudio = h('audio', { preload: 'metadata', hidden: true });
    const bgmAudio = h('audio', { preload: 'metadata', hidden: true });
    const overlayTitle = h('span', { class: 'vs-stage-badge' });

    const timeReadout = h('span', { class: 'vs-transport-time mono', text: '00:00 / 00:00' });
    const scrubRange = h('input', {
      type: 'range', class: 'vs-transport-scrub', min: 0, max: Math.max(layout.total, 0.1), step: 0.02, value: playhead,
      'aria-label': '播放进度'
    });
    const playToggleBtn = h('button', { type: 'button', class: 'vs-play-btn', title: '播放 / 暂停 (Space)' }, icon('play'));
    const rateBtn = h('button', { type: 'button', class: 'vs-icon-btn mono', title: '切换倍速', text: `${playbackRate}x` });
    const loopBtn = h('button', { type: 'button', class: 'vs-icon-btn' + (loopPlay ? ' is-active' : ''), title: '循环播放', text: '循环' });

    const rowAtTime = t => {
      if (!layout.rows.length) return null;
      return layout.rows.find(r => t >= r.from && t < r.to) ?? layout.rows.at(-1);
    };

    function syncTimelineMonitor(t, { forceSeek = false } = {}) {
      playhead = Math.max(0, Math.min(t, layout.total));
      scrubRange.value = String(playhead);
      timeReadout.textContent = `${formatClock(playhead)} / ${formatClock(layout.total)}`;
      currentTimeline?.setPlayhead?.(playhead);

      const row = rowAtTime(playhead);
      if (!row || !row.asset) {
        stageVideo.hidden = true;
        stageImg.hidden = true;
        return;
      }
      const nextActive = row.index;
      if (nextActive !== active && !playing) active = nextActive;
      overlayTitle.textContent = `${row.index + 1}/${layout.rows.length} · ${row.asset.name}`;
      const localOffset = row.clip.start + (playhead - row.from) * (row.clip.speed || 1);

      if (row.asset.kind === 'video') {
        stageImg.hidden = true;
        stageVideo.hidden = false;
        const srcUrl = url(row.clip.id);
        if (stageVideo.dataset.clipKey !== row.clip.id) {
          stageVideo.dataset.clipKey = row.clip.id;
          stageVideo.src = srcUrl;
          stageVideo.onloadedmetadata = () => {
            try { stageVideo.currentTime = Math.min(localOffset, Math.max(0, (stageVideo.duration || localOffset) - 0.02)); } catch {}
            stageVideo.playbackRate = (row.clip.speed || 1) * playbackRate;
            stageVideo.volume = Math.max(0, Math.min(1, row.clip.volume ?? 1));
            if (playing) stageVideo.play().catch(() => {});
          };
        } else {
          stageVideo.playbackRate = (row.clip.speed || 1) * playbackRate;
          stageVideo.volume = Math.max(0, Math.min(1, row.clip.volume ?? 1));
          if (forceSeek || Math.abs(stageVideo.currentTime - localOffset) > 0.25) {
            try { stageVideo.currentTime = Math.min(localOffset, Math.max(0, (stageVideo.duration || localOffset) - 0.02)); } catch {}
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
        bgmAudio.volume = Math.max(0, Math.min(1, plan.volume ?? 0.18));
        bgmAudio.playbackRate = playbackRate;
        const mTarget = (plan.musicStart || 0) + playhead;
        if (forceSeek && bgmAudio.readyState >= 1 && Number.isFinite(bgmAudio.duration) && bgmAudio.duration > 0) {
          try { bgmAudio.currentTime = mTarget % bgmAudio.duration; } catch {}
        }
        if (playing && bgmAudio.paused) bgmAudio.play().catch(() => {});
      }
    }

    function togglePlay() {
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
        playToggleBtn.replaceChildren(icon('play'));
        return;
      }
      if (playhead >= layout.total - 0.03) playhead = 0;
      playing = true;
      lastTick = performance.now();
      playToggleBtn.replaceChildren(icon('pause'));
      syncTimelineMonitor(playhead, { forceSeek: true });
      const tick = now => {
        if (!playing || !root.isConnected) { stopPlayback(); return; }
        const dt = Math.min(0.1, (now - lastTick) / 1000);
        lastTick = now;
        const nextT = playhead + dt * playbackRate;
        if (nextT >= layout.total) {
          if (loopPlay) {
            syncTimelineMonitor(0, { forceSeek: true });
          } else {
            syncTimelineMonitor(layout.total, { forceSeek: true });
            stopPlayback();
            bgmAudio.pause();
            playToggleBtn.replaceChildren(icon('play'));
            return;
          }
        } else {
          syncTimelineMonitor(nextT, { forceSeek: false });
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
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
      loopBtn.classList.toggle('is-active', loopPlay);
      if (previewMode === 'item') {
        const el = previewFrame.querySelector('video, audio');
        if (el) el.loop = loopPlay;
      }
    };

    let itemReview = null;
    let repairCompareBar = null;

    if (previewMode === 'item' && src) {
      if (src.kind === 'image') {
        previewFrame.append(h('img', { src: url(src.id), alt: src.name || '' }));
        timeReadout.textContent = '图片素材';
        scrubRange.disabled = true;
      } else {
        const el = h(src.kind === 'audio' ? 'audio' : 'video', {
          controls: true, preload: 'metadata', playsInline: true, src: url(src.id)
        });
        el.playbackRate = playbackRate;
        el.loop = loopPlay;
        el.onloadedmetadata = () => {
          scrubRange.max = String(el.duration || 0.1);
          timeReadout.textContent = `${formatClock(el.currentTime)} / ${formatClock(el.duration || 0)}`;
        };
        el.ontimeupdate = () => {
          scrubRange.value = String(el.currentTime);
          timeReadout.textContent = `${formatClock(el.currentTime)} / ${formatClock(el.duration || 0)}`;
        };
        el.onplay = () => playToggleBtn.replaceChildren(icon('pause'));
        el.onpause = () => playToggleBtn.replaceChildren(icon('play'));
        scrubRange.oninput = () => { el.currentTime = Number(scrubRange.value); };
        previewFrame.append(el);

        const choices = [...outputs].reverse().concat(assets.filter(a => a.kind === 'video')).filter(a => a.id !== src.id);
        if (src.variant?.repair) {
          const sibling = choices.find(o => o.batch === src.batch);
          if (sibling) {
            const start = state.plan.clips.slice(0, src.variant.repair.clip - 1).reduce((t, c) => t + (c.end - c.start) / c.speed, 0);
            if (src.revision === revision) el.onloadedmetadata = () => { el.currentTime = start; };
            repairCompareBar = h('div', { class: 'ed-bar' }, button(src.variant.repair.original ? '同位置看修复后' : '同位置看修复前', () => {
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
      previewFrame.append(stageVideo, stageImg, stageAudio, bgmAudio, overlayTitle);
      scrubRange.oninput = () => {
        stopPlayback();
        bgmAudio.pause();
        playToggleBtn.replaceChildren(icon('play'));
        syncTimelineMonitor(Number(scrubRange.value), { forceSeek: true });
      };
      syncTimelineMonitor(playhead, { forceSeek: true });
    } else {
      previewFrame.append(
        h('div', { class: 'vs-empty-stage' },
          icon('studio'),
          h('b', { text: '拖入视频、图片或音频，或创建 HTML 动效' }),
          h('span', { class: 'muted small', text: '原文件保持不变，时间线支持多轨裁切、分割、配乐与 Agent 智能剪辑' }),
          h('div', { class: 'vs-empty-actions' },
            button('导入本地素材', () => pick.click(), running, 'primary'),
            button('新建 HTML 动效', createMotionClip, running)
          )
        )
      );
    }

    const previewStatusStrip = running ? h('div', { class: 'vs-job-banner', role: 'status' },
      h('span', { text: `正在处理：${job.step || '任务执行中…'}` }),
      button('取消任务', () => perform(async () => { state = await send('cancel', { id: job.id }); }), false, 'small danger')
    ) : (job?.state === 'failed' ? h('div', { class: 'vs-job-banner is-error', role: 'status' },
      h('span', { text: '上次任务失败：' + (job.error || '未知错误') })
    ) : null);

    const previewBar = h('div', { class: 'vs-preview-bar' },
      h('div', { class: 'vs-preview-bar-left' },
        h('span', { class: 'vs-preview-pill' + (previewMode === 'timeline' ? ' is-live' : ''), text: previewMode === 'timeline' ? 'Preview · 时间线' : (src?.kind === 'output' ? '导出预览 · ' + label(src) : '素材预览 · ' + (src?.name || '')) }),
        previewMode === 'item' && n ? button('回到时间线预览', () => { previewMode = 'timeline'; selected = null; draw(); }, false, 'small') : null
      ),
      h('div', { class: 'vs-preview-bar-right' },
        src?.kind === 'output' ? h('a', { class: 'btn small', href: url(src.id), download: project.title + '-' + label(src) + '.mp4', text: '下载 MP4' }) : null
      )
    );

    const transport = h('div', { class: 'vs-transport' },
      scrubRange,
      h('div', { class: 'vs-transport-row' },
        timeReadout,
        h('div', { class: 'vs-transport-center' },
          h('button', {
            type: 'button', class: 'vs-icon-btn', title: '上一段', disabled: !n || previewMode !== 'timeline',
            text: '⏮', onclick: () => {
              const next = Math.max(0, active - 1);
              active = next;
              syncTimelineMonitor(layout.rows[next]?.from ?? 0, { forceSeek: true });
              draw();
            }
          }),
          playToggleBtn,
          h('button', {
            type: 'button', class: 'vs-icon-btn', title: '下一段', disabled: !n || previewMode !== 'timeline',
            text: '⏭', onclick: () => {
              const next = Math.min(n - 1, active + 1);
              active = next;
              syncTimelineMonitor(layout.rows[next]?.from ?? 0, { forceSeek: true });
              draw();
            }
          })
        ),
        h('div', { class: 'vs-transport-right' }, rateBtn, loopBtn)
      )
    );

    const centerStage = h('section', { class: 'vs-center-stage' },
      previewBar,
      previewStatusStrip,
      previewFrame,
      transport,
      repairCompareBar,
      itemReview
    );

    // ── Left Resource Browser (Compositions / Assets / Captions / AI) ──
    const motionAssets = assets.filter(a => a.webMotion);
    const leftTabBar = h('div', { class: 'vs-tabs', role: 'tablist' },
      [
        ['assets', `素材 (${assets.length})`],
        ['compositions', `动效 (${motionAssets.length})`],
        ['captions', '文稿'],
        ['ai', '智能剪辑']
      ].map(([id, text]) => h('button', {
        type: 'button', role: 'tab', 'aria-selected': String(leftTab === id),
        class: 'vs-tab' + (leftTab === id ? ' is-active' : ''), text,
        onclick: () => { leftTab = id; draw(); }
      }))
    );

    const leftBody = h('div', { class: 'vs-pane-scroll' });

    if (leftTab === 'assets') {
      leftBody.append(
        h('div', { class: 'vs-pane-actions' },
          button('+ 导入素材', () => pick.click(), running, 'small primary'),
          button('+ HTML 动效', createMotionClip, running, 'small')
        ),
        assets.length ? h('div', { class: 'vs-asset-list' }, assets.map(a => h('div', {
          class: 'vs-asset-card' + (previewMode === 'item' && selected === a.id ? ' is-active' : '')
        },
          h('button', {
            type: 'button', class: 'vs-asset-main', disabled: a.kind === 'subtitle',
            onclick: () => { selected = a.id; previewMode = 'item'; draw(); }
          },
            h('span', { class: 'vs-asset-kind', text: a.webMotion ? 'HTML' : kinds[a.kind] }),
            h('span', { class: 'vs-asset-info' },
              h('strong', { text: a.name }),
              h('small', { text: a.duration ? sec(a.duration) + (a.width ? ` · ${a.width}×${a.height}` : '') : `${a.count ?? 0} 条字幕` })
            )
          ),
          ['video', 'image'].includes(a.kind)
            ? h('button', { type: 'button', class: 'vs-icon-btn', title: '加入时间线', disabled: running, text: '+', onclick: () => patch({ op: 'insert', id: a.id }, n) })
            : (a.kind === 'audio'
              ? h('button', { type: 'button', class: 'vs-icon-btn', title: '设为背景音乐', disabled: running, text: '配乐', onclick: () => patch({ op: 'settings', music: a.id }) })
              : h('button', { type: 'button', class: 'vs-icon-btn', title: '设为字幕轨', disabled: running, text: '选用', onclick: () => patch({ op: 'settings', subtitle: a.id }) }))
        ))) : h('div', { class: 'vs-pane-empty muted small', text: '支持拖入 MP4、MOV、WebM、图片、音频和 SRT 字幕。原文件不会被覆盖。' })
      );
    } else if (leftTab === 'compositions') {
      const motionStudio = motionStudioPanel({
        state, send, patch, perform, button, choose, wrap, running, ui: motionUi,
        reload: async () => { state = await api(route); draw(); }
      });
      leftBody.append(
        h('div', { class: 'vs-pane-actions' },
          button('+ 新建 HTML 动效卡片', createMotionClip, running, 'small primary')
        ),
        h('p', { class: 'muted small', text: '使用内置模板或自定义 HTML/CSS 渲染标题卡、章节卡、对话气泡与倒计时，或展开下方完整动效/节奏蓝图面板。' }),
        motionStudio,
        motionAssets.length ? h('div', { class: 'vs-asset-list' }, motionAssets.map(a => h('div', {
          class: 'vs-asset-card' + (previewMode === 'item' && selected === a.id ? ' is-active' : '')
        },
          h('button', {
            type: 'button', class: 'vs-asset-main',
            onclick: () => { selected = a.id; previewMode = 'item'; draw(); }
          },
            h('span', { class: 'vs-asset-kind is-motion', text: 'HTML' }),
            h('span', { class: 'vs-asset-info' },
              h('strong', { text: a.webMotion.title || a.name }),
              h('small', { text: `${motionTemplateNames[a.webMotion.template] || a.webMotion.template} · ${sec(a.duration)}` })
            )
          ),
          h('button', { type: 'button', class: 'vs-icon-btn', title: '插入时间线', disabled: running, text: '+', onclick: () => patch({ op: 'insert', id: a.id }, n) })
        ))) : h('div', { class: 'vs-pane-empty muted small', text: '还没有 HTML 动效片段，点击上方按钮即可生成片头、章节卡或自定义 HTML 动效。' })
      );
    } else if (leftTab === 'captions') {
      const script = scriptPanel({
        state, url, send, open: scriptOpen, onToggle: v => { scriptOpen = v; },
        change: (op, args) => perform(async () => { state = await send(op, args); })
      });
      const finder = h('details', { class: 'ed-script ed-finder', open: findOpen }, h('summary', { text: '查找画面和对白' }));
      const box = h('input', { type: 'search', placeholder: '例如 抬眼、红色车票', 'aria-label': '画面或对白关键词', value: query });
      const results = h('div', { class: 'ed-lines' });
      const filter = choose([['all', '全部'], ['visual', '只看画面'], ['speech', '只看对白'], ['library', '整个素材库']], scope, v => { scope = v; offset = 0; search(); });
      let request = 0;
      const media = (previewMode === 'item' && src) ? src : (n ? asset(plan.clips[active]?.id) : assets[0]);
      async function search() {
        const token = ++request;
        results.replaceChildren('正在查询…');
        try {
          const r = await send('find', { query, scope, offset, count: 6 });
          if (token !== request) return;
          const items = r.hits ?? [];
          results.replaceChildren(
            h('p', { class: 'small muted', text: items.length ? `找到 ${r.total ?? items.length} 条匹配` : '没有匹配结果，可先标注素材或转写原声。' }),
            ...items.map(hit => h('div', { class: 'ed-line' },
              h('strong', { text: hit.text || hit.name || '' }),
              h('small', { class: 'muted', text: `${sec(hit.from ?? hit.start ?? 0)} – ${sec(hit.to ?? hit.end ?? 0)}` }),
              hit.from != null ? button('定位', () => { previewMode = 'timeline'; syncTimelineMonitor(hit.from, { forceSeek: true }); draw(); }, false, 'small') : null
            ))
          );
          if (offset || r.nextOffset != null) results.append(h('div', { class: 'ed-bar' },
            offset ? button('上一页', () => { offset = Math.max(0, offset - 6); search(); }, false, 'small') : null,
            r.nextOffset != null ? button('下一页', () => { offset = r.nextOffset; search(); }, false, 'small') : null
          ));
        } catch (e) { if (token === request) { results.replaceChildren('查询未完成'); showError(e); } }
      }
      const submit = () => { query = box.value.trim(); offset = 0; search(); };
      box.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
      const analyze = async (win = null, target = media) => {
        if (!target || !['video', 'image'].includes(target.kind)) return toast('请先选中一个视频或图片素材');
        let start = win?.start ?? 0;
        if (!win && target.kind === 'video' && target.duration > 12) {
          const answer = await formDialog('选择原片区间', [{ name: 'start', label: '起始秒数 · 每次最多分析 12 秒', value: '0' }], '继续');
          if (!answer) return;
          start = Number(answer.start);
        }
        if (!await confirmDialog('标注选中素材', '将从「' + target.name + '」抽取最多 8 帧交给 Cindy 隔离任务分析，可能消耗模型用量。已有标注将直接复用。', '开始标注')) return;
        try {
          const { vision } = await send('vision', { id: target.id, start, ...(win && { end: win.end }), dispatch: true });
          if (vision.cached) { toast('已复用画面标注'); return search(); }
          toast('已提交标注，点查看标注进度继续');
          results.replaceChildren(button('查看标注进度', async () => {
            try {
              const { vision: v } = await send('visionStatus', { key: vision.key });
              if (v.error) return toast(v.error);
              if (v.phase === 'done') return search();
              toast('仍在处理，请稍后查看');
            } catch (e) { showError(e); }
          }));
        } catch (e) { showError(e); }
      };
      const scan = async (page = 0) => {
        if (!media || media.kind !== 'video') return toast('请先选中一个视频片段');
        const token = ++request;
        results.replaceChildren('正在本机检测镜头切换…');
        try {
          const { scan: r } = await send('scenes', { id: media.id, offset: page, count: 8 });
          if (token !== request) return;
          results.replaceChildren(h('p', { class: 'small muted', text: r.shots + ' 个镜头 · ' + r.total + ' 个分析区间 · ' + r.pending + ' 个待标注' }));
          for (const w of r.windows) results.append(h('div', { class: 'ed-line' },
            h('span', { text: '镜头 ' + w.shot + ' · ' + w.start + '–' + w.end + ' 秒' }),
            button('试剪区间', () => preview([{ id: media.id, start: w.start, end: w.end }]), running, 'small'),
            button(w.indexed ? '已标注' : '标注区间', () => analyze(w), running || w.indexed, 'small')
          ));
        } catch (e) { results.replaceChildren('扫描未完成'); showError(e); }
      };
      finder.append(
        h('div', { class: 'ed-bar' }, box, filter, button('查询', submit, false, 'small')),
        h('div', { class: 'ed-bar' },
          button('扫描镜头', () => scan(), running || media?.kind !== 'video', 'small'),
          button('标注选中素材', () => analyze(), running || !['image', 'video'].includes(media?.kind), 'small')
        ),
        results
      );
      finder.ontoggle = () => { findOpen = finder.open; };
      leftBody.append(script, finder);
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
          button('一句话剪辑', async () => {
            const input = await formDialog('一句话剪辑', [
              { type: 'static', text: '先查看方案，再试剪。可直接重评本组，不会自动应用。' },
              {
                type: 'textarea', name: 'brief', label: '想怎么剪？', required: true, placeholder: '例如 按悬疑目标比较开场',
                chips: ['按悬疑目标比较开场', '按情感重新评分', '这个眼神多留半秒', '智能精剪', '竖屏，节奏紧凑']
              }
            ], '查看方案');
            if (input) tryBrief(input.brief.trim());
          }, !n || running, 'primary'),
          button('推荐剪法', () => tryBrief('推荐剪法'), !n || running),
          button('按意图剪辑', async () => {
            const input = await formDialog('按意图剪辑', [
              { type: 'static', text: '可以用已标注的反应镜头或文稿中的问句开场。选“保留情绪停顿”时，只缩短有空镜依据的静音。' },
              {
                type: 'textarea', name: 'brief', label: '希望怎么剪', required: true, placeholder: '悬疑感强一点，前两秒抓人，保留情绪停顿',
                chips: ['反应镜头开场', '用问句开场', '前两秒抓人', '保留情绪停顿', '节奏紧凑', '竖屏']
              }
            ], '查看方案');
            if (!input) return;
            const brief = input.brief.trim();
            perform(async () => {
              const { intent, duration } = await send('intent', { brief, planOnly: true });
              const summary = [...intent.changes, ...intent.notes].join('。');
              if (!intent.changed) {
                await formDialog('当前方案没有改动', [{ type: 'static', text: summary || '请补充具体的剪辑要求。' }], '知道了');
                return;
              }
              if (await confirmDialog('预计时长 ' + sec(duration), summary + '。保留原时间线。', '生成试片')) {
                state = await send('intent', { brief, token: intent.token });
              }
            });
          }, !n || running),
          button('智能精剪', async () => {
            const answer = await formDialog('智能精剪', [
              { type: 'static', text: '保留原版，试剪最多两个精简版。只缩短原声内部静音，保留已标注的反应和问句后的停顿。' },
              { type: 'select', name: 'pace', label: '偏好节奏', options: [['balanced', '自然'], ['calm', '舒缓'], ['brisk', '紧凑']] },
              { type: 'select', name: 'dedupe', label: '相邻完全重复的片段', options: [['yes', '精简版保留一份'], ['no', '全部保留']] }
            ], '试剪并比较');
            if (answer) perform(async () => { state = await send('polish', { pace: answer.pace, dedupe: answer.dedupe === 'yes' }); });
          }, !n || running),
          button('缩短停顿', () => perform(async () => {
            const { pauses } = await send('pauses');
            if (!pauses.count) return toast(pauses.fixed ? '固定字幕会错位，未缩短停顿。可先改为跟随剪辑。' : '没有检测到可安全缩短的内部停顿');
            const ranges = pauses.ranges.map(r => Number(r.start.toFixed(2)) + '–' + sec(r.end)).join('、');
            if (await confirmDialog('预计缩短 ' + sec(pauses.removed), '找到 ' + pauses.count + ' 处可缩短停顿：' + ranges, '应用剪辑')) {
              state = await send('pauses', { apply: true, token: pauses.token });
            }
          }), !n || running),
          button('按时长粗剪', async () => {
            const answer = await formDialog('按目标时长粗剪', [{ name: 'seconds', label: '目标秒数', placeholder: '例如 30' }], '生成新版本');
            if (answer) perform(async () => { state = await send('rough', { seconds: Number(answer.seconds) }); });
          }, !n || running),
          button('多版本试剪', async () => {
            if (!plan.subtitle) return toast('请先导入 SRT 或在「文稿」页完成本机转写');
            const answer = await formDialog('多版本试剪', [
              { name: 'targets', label: '目标秒数 · 最多三个', placeholder: '例如 15，30，60', required: true },
              { name: 'keywords', label: '优先保留关键词（可选）', placeholder: '逗号分隔' },
              { name: 'pin', label: '必留句编号（可选）', placeholder: '例如 1，5' },
              { name: 'pictures', label: '配图', type: 'select', options: [['yes', '按文件名匹配配图'], ['no', '不自动配图']] }
            ], '生成候选');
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
          button('只换画面', () => picture.open(null), !n || running),
          button('延长动作', () => recut(null, 'hold'), !n || running),
          button('打包发布', async () => {
            const answer = await formDialog('生成发布包', [
              { type: 'static', text: '将最新成片、字幕和封面打包保存到项目目录「剪辑/发布包」。' },
              { name: 'title', label: '发布标题', value: project.title, required: true }
            ], '生成发布包');
            if (!answer) return;
            perform(async () => {
              const { bundle } = await send('bundle', { title: answer.title.trim() });
              toast('已生成发布包：' + bundle.dir);
            });
          }, !outputs.length || running)
        ),
        picture.panel,
        lyrics,
        batch || null
      );
    }

    const leftPane = h('aside', { class: 'vs-left-pane' + (leftOpen ? '' : ' is-collapsed') }, leftTabBar, leftBody);

    // ── Right Inspector (Clip / Settings / Versions) ───────────────────
    const rightTabBar = h('div', { class: 'vs-tabs', role: 'tablist' },
      [
        ['clip', '片段属性'],
        ['settings', '成片设置'],
        ['versions', `版本 (${outputs.length})`]
      ].map(([id, text]) => h('button', {
        type: 'button', role: 'tab', 'aria-selected': String(rightTab === id),
        class: 'vs-tab' + (rightTab === id ? ' is-active' : ''), text,
        onclick: () => { rightTab = id; draw(); }
      }))
    );

    const rightBody = h('div', { class: 'vs-pane-scroll' });

    if (rightTab === 'clip') {
      if (n) {
        const clip = plan.clips[active], a = asset(clip.id);
        const field = (text, key, min, max, step) => wrap(text, h('input', {
          type: 'number', min, max, step, value: clip[key] ?? 0,
          onchange: e => { const val = e.target.valueAsNumber; patch({ op: 'set', clip: active + 1, [key]: val }); }
        }));
        const isVideo = a?.kind === 'video';
        rightBody.append(
          h('div', { class: 'vs-insp-head' },
            h('strong', { text: `第 ${active + 1} 段 · ${a?.name || ''}` }),
            h('small', { class: 'muted', text: `${isVideo ? '视频' : '图片'} · ${sec((clip.end - clip.start) / clip.speed)}` })
          ),
          h('fieldset', { class: 'vs-insp-form', disabled: running },
            isVideo ? field('入点 / 秒', 'start', 0, a.duration, 0.01) : null,
            isVideo ? field('出点 / 秒', 'end', 0.04, a.duration, 0.01) : wrap('停留 / 秒', h('input', {
              type: 'number', min: 0.04, max: 3600, step: 0.05,
              value: Number(((clip.end - clip.start) / clip.speed).toFixed(3)),
              onchange: e => patch({ op: 'set', clip: active + 1, start: 0, end: e.target.valueAsNumber, speed: 1 })
            })),
            wrap('画面适配', choose([['pad', '保留全画面'], ['crop', '裁切填满'], ['blur', '虚化铺底']], clip.fit ?? 'pad',
              fit => patch({ op: 'set', clip: active + 1, fit }))),
            clip.fit === 'crop' ? field('左右焦点 0–1', 'focusX', 0, 1, 0.05) : null,
            clip.fit === 'crop' ? field('上下焦点 0–1', 'focusY', 0, 1, 0.05) : null,
            isVideo ? field('播放速度 / 倍', 'speed', 0.5, 2, 0.1) : null,
            a?.hasAudio ? field('原声音量 / 倍', 'volume', 0, 2, 0.1) : null,
            a?.hasAudio ? field('声音淡入 / 秒', 'fadeIn', 0, 30, 0.05) : null,
            a?.hasAudio ? field('声音淡出 / 秒', 'fadeOut', 0, 30, 0.05) : null,
            isVideo && assets.some(x => x.kind === 'image') ? wrap('画中画', choose(
              [['', '无配图'], ...assets.filter(x => x.kind === 'image').map(x => [x.id, x.name])],
              clip.picture, v => patch({ op: 'set', clip: active + 1, picture: v || null })
            )) : null
          ),
          repairPanel({
            assets, clip, index: active + 1, url, running, button, choose, wrap,
            clear: () => patch({ op: 'set', clip: active + 1, fx: null }),
            preview: fx => perform(async () => {
              state = await send('repair', { clip: active + 1, fx });
              if (state.reused) { selected = state.output.id; previewMode = 'item'; toast('已复用同一份修复试片'); }
            })
          })
        );
      } else {
        rightBody.append(h('div', { class: 'vs-pane-empty muted small', text: '在底部时间轴选择任意片段即可调整入出点、裁切、变速、音量与画面修复。' }));
      }
    } else if (rightTab === 'settings') {
      const selectAsset = (kind, key, off) => choose([['', off], ...assets.filter(a => a.kind === kind).map(a => [a.id, a.name])],
        plan[key], id => patch({ op: 'settings', [key]: id || null }));
      rightBody.append(h('fieldset', { class: 'vs-insp-form', disabled: running },
        wrap('画幅比例', choose([['auto', '随第一段方向'], ['16:9', '横屏 16:9'], ['9:16', '竖屏 9:16'], ['1:1', '方形 1:1']], plan.ratio, v => patch({ op: 'settings', ratio: v }))),
        wrap('整体色调', choose([['none', '原色'], ['cold_noir', '冷调悬疑'], ['natural_film', '自然电影'], ['warm_cinema', '暖色电影']], plan.grade ?? 'none', grade => patch({ op: 'settings', grade }))),
        wrap('背景音乐', selectAsset('audio', 'music', '无配乐')),
        plan.music ? wrap('音乐音量 · ' + Math.round(plan.volume * 100) + '%', h('input', {
          type: 'range', min: 0, max: 100, value: Math.round(plan.volume * 100),
          onchange: e => patch({ op: 'settings', volume: Number(e.target.value) / 100 })
        })) : null,
        plan.music ? wrap('配乐避让', choose([['auto', '按原声音量'], ['speech', '按文稿时间'], ['off', '不避让']], plan.ducking ?? 'auto', ducking => patch({ op: 'settings', ducking }))) : null,
        plan.music ? wrap('配乐适配' + (plan.musicStart ? ' · 从 ' + sec(plan.musicStart) + ' 进' : ''),
          choose(Object.entries(musicFits), plan.musicFit ?? 'loop', musicFit => patch({ op: 'settings', musicFit }))) : null,
        plan.music && n ? button('智能测算配乐入点', () => perform(async () => {
          const { music } = await send('music');
          const { musicStart, musicFit, reason } = music.suggest;
          if (musicStart === music.now.musicStart && musicFit === music.now.musicFit) return toast('当前设置已是建议做法。' + reason);
          if (await confirmDialog('建议从 ' + sec(musicStart) + ' 进，' + musicFits[musicFit], reason, '应用建议')) {
            state = await send('patch', { changes: [{ op: 'settings', musicStart, musicFit }] });
          }
        }), running, 'small') : null,
        wrap('字幕轨', selectAsset('subtitle', 'subtitle', '无字幕')),
        plan.subtitle ? wrap('字幕时间模式', choose([['follow', '跟随剪辑'], ['fixed', '固定时间']], plan.subtitleMode ?? 'fixed', subtitleMode => patch({ op: 'settings', subtitleMode }))) : null,
        plan.subtitle ? h('label', { class: 'vs-check-row' },
          h('input', { type: 'checkbox', checked: plan.burnCaptions !== false, onchange: e => patch({ op: 'settings', burnCaptions: e.target.checked }) }),
          h('span', { text: '导出时烧录硬字幕' })
        ) : null,
        plan.subtitle && plan.burnCaptions !== false ? wrap('荧光字幕动效', choose([
          ['none', '默认静态字幕'],
          ['neon_highlight', '荧光逐词高亮'],
          ['box_pop', '胶囊弹窗逐词'],
          ['clean_karaoke', '清爽卡拉 OK'],
          ['minimal_bar', '极简底部细条']
        ], plan.captionStyle?.preset ?? 'none', preset => patch({ op: 'settings', captionStyle: preset === 'none' ? null : { ...(plan.captionStyle ?? {}), preset } }))) : null
      ));
    } else if (rightTab === 'versions') {
      const reviewed = outputs.map(o => {
        const cmp = o.batch ? reviews.get(o.batch) : null;
        const rank = cmp?.ranks?.find(x => x.id === o.id);
        return { ...o, storyReview: rank ?? o.storyReview, recommended: cmp ? cmp.recommended === o.id : o.recommended };
      });
      if (!reviewed.length) {
        rightBody.append(h('div', { class: 'vs-pane-empty muted small', text: '点击右上角「试播」或「Export 导出」后，成片和试剪候选版本会保存在这里。' }));
      } else {
        const jumpTo = (o, at) => {
          selected = o.id; previewMode = 'item'; draw();
          const v = root.querySelector('.vs-preview-frame video');
          if (!v) return;
          v.addEventListener('loadedmetadata', () => {
            v.currentTime = Math.max(0, at - 0.65);
            v.play().catch(() => toast('已定位到切点附近，点播放核对'));
          }, { once: true });
        };
        const list = h('div', { class: 'vs-version-list' });
        for (const o of [...reviewed].reverse()) {
          list.append(h('div', { class: 'vs-version-card' + (previewMode === 'item' && selected === o.id ? ' is-active' : '') },
            h('div', { class: 'vs-version-head' },
              h('strong', { text: label(o) }),
              o.recommended && o.revision === revision ? h('span', { class: 'badge ok', text: '推荐' }) : null
            ),
            h('div', { class: 'muted small', text: sec(o.duration) + (o.subtitleCount ? ` · ${o.subtitleCount} 条字幕` : '') + (o.check ? ` · 切点 ${o.check.score} 分` : '') }),
            o.variant?.recut ? h('div', { class: 'ed-bar' },
              ...(o.variant.recut.joins ?? [o.variant.recut.join]).map(at => button('试听接点 ' + sec(at), () => jumpTo(o, at), false, 'small'))
            ) : null,
            h('div', { class: 'vs-version-actions' },
              button('预览', () => { selected = o.id; previewMode = 'item'; draw(); }, false, 'small'),
              o.variant && !o.variant.repair?.original && o.variant.polish?.style !== 'original' && o.revision === revision
                ? button('应用此版', () => perform(async () => { state = await send('adopt', { id: o.id }); active = 0; previewMode = 'timeline'; }), running, 'small primary') : null,
              h('a', { class: 'btn small', href: url(o.id), download: project.title + '-' + label(o) + '.mp4', text: '下载' })
            )
          ));
        }
        rightBody.append(list);
      }
    }

    const rightPane = h('aside', { class: 'vs-right-pane' + (rightOpen ? '' : ' is-collapsed') }, rightTabBar, rightBody);

    // ── Bottom Multi-Track Canvas Timeline ─────────────────────────────
    currentTimeline = createStudioTimeline({
      state,
      url,
      active,
      playhead,
      running,
      trackPrefs,
      onSelectClip: (idx, atTime) => {
        active = idx;
        previewMode = 'timeline';
        playhead = atTime ?? layout.rows[idx]?.from ?? 0;
        draw();
      },
      onSeek: t => {
        if (previewMode !== 'timeline') {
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
      onSplit: t => patch({ op: 'split', at: Number(t.toFixed(3)) }),
      onMove: (fromIdx, toIdx) => patch({ op: 'move', clip: fromIdx + 1, to: toIdx + 1 }, toIdx),
      onTrim: (idx, change) => patch({ op: 'set', clip: idx + 1, ...change }, idx),
      onDuplicate: idx => patch({ op: 'copy', clip: idx + 1 }, idx + 1),
      onRemove: idx => patch({ op: 'remove', clip: idx + 1 }, Math.max(0, idx - 1)),
      onDropFiles: importFiles
    });

    const workspace = h('div', { class: 'vs-workspace' }, leftPane, centerStage, rightPane);
    const dock = h('div', { class: 'vs-timeline-dock' }, currentTimeline.el);
    root.replaceChildren(header, workspace, dock);

    if (running) timer = setTimeout(() => { if (root.isConnected) refresh(); }, 1200);
  }

  root.ondragover = e => { e.preventDefault(); root.classList.add('ed-drag'); };
  root.ondragleave = () => root.classList.remove('ed-drag');
  root.ondrop = e => {
    e.preventDefault();
    root.classList.remove('ed-drag');
    if (state.job?.state !== 'running' && e.dataTransfer?.files?.length) importFiles(e.dataTransfer.files);
  };

  draw();
  return root;
}
