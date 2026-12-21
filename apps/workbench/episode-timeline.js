import { msg } from './i18n.js';
// 整集时间轴。画布只画可见区，交互、保存和组接共享同一份片段表。
import { h, api, S, act, toast, showError } from './dom.js';
import { buildEpisodeEdit, layoutEpisode, timelinePayload, sourceTime, splitClip, moveClip, trimClip, clamp, round } from './episode-edit-model.js';

import { planEpisodeDirection, dialogueTargets } from './episode-direction.js';
import { askDirector } from './director-advisor.js';

const transitions = [['none', msg('硬切')], ['dissolve', msg('叠化')], ['fadeblack', msg('淡黑')], ['fade', msg('淡化')], ['wipeleft', msg('向左擦除')], ['smoothleft', msg('向左滑动')], ['wipeup', msg('向上擦除')]];
const clock = t => String(Math.floor(t / 60)).padStart(2, '0') + ':' + (t % 60).toFixed(2).padStart(5, '0');
const box = (...kids) => h('div', { class: 'et-row' }, kids);
const btn = (text, onclick, title = text, cls = '') => h('button', { type: 'button', text, title, class: cls, onclick });
const label = (text, child) => h('label', { class: 'et-field' }, h('span', { text }), child);
const choice = (options, value, change) => h('select', { onchange: e => change(e.target.value) },
  options.map(([id, title]) => h('option', { value: id, selected: String(id) === String(value), text: title })));
const numeric = (value, min, max, change, step = 0.01) => h('input', { type: 'number', min, max, step, value: round(value),
  onchange(e) {
    const n = e.target.valueAsNumber;
    if (!Number.isFinite(n)) { e.target.value = value; return; }
    change(round(clamp(n, min, max)));
  } });

export async function openEpisodeTimeline({ projectId, episode, seq = null }) {
  const base = '/projects/' + encodeURIComponent(projectId);
  const route = base + '/delivery/' + episode;
  const media = id => '/api' + base + '/media/' + encodeURIComponent(id) + '/file';
  const [data, lib] = await Promise.all([api(route + '/cut-plan?timeline=1'), api('/library').catch(() => ({}))]);
  if (!data.sources?.length) throw new Error(msg('本集还没有可剪的镜头，请先采纳分镜。'));
  const sources = new Map(data.sources.map(s => [s.id, s]));
  const audio = (lib.items || []).filter(it => it.kind === 'audio' && it.available !== false);
  const source = c => sources.get(c.shotId);
  const dialog = h('dialog', { class: 'et-dialog', 'aria-label': msg`第 ${episode} 集时间轴` });
  let plan = buildEpisodeEdit(data), rows = layoutEpisode(plan);
  let selected = Math.max(0, plan.shots.findIndex(c => c.seq === Number(seq)));
  let playhead = rows[selected].start, at = 0, zoom = 1, drag = null, playing = false, timer = 0, last = 0;
  let saved = JSON.stringify(plan), digest = data.planDigest, busy = false, pendingRender = null, renderTimer;
  const history = [], future = [];
  const dirty = () => saved !== JSON.stringify(plan);
  const total = () => rows.at(-1).end;
  const rowAt = t => Math.max(0, rows.findLastIndex(r => r.start <= t + 0.00001));
  const video = h('video', { playsInline: true, preload: 'metadata' });
  const voice = h('audio', { preload: 'metadata' });
  const poster = h('img', { alt: msg('镜头首帧'), hidden: true });
  const empty = h('div', { class: 'et-placeholder' });
  const caption = h('div', { class: 'et-subtitle' });
  const previewLabel = h('span', { class: 'et-source' });
  const monitor = h('div', { class: 'et-screen' }, video, voice, poster, empty, caption, previewLabel);
  const details = h('aside', { class: 'et-controls' });
  const rail = h('aside', { class: 'et-rail' });
  const timerText = h('output', { class: 'et-clock' });
  const status = h('span', { class: 'et-status', role: 'status' });
  const summary = h('span', { class: 'et-summary' });
  const undoBtn = btn(msg('撤销'), () => restore(history, future), msg('撤销（⌘/Ctrl + Z）'));
  const redoBtn = btn(msg('重做'), () => restore(future, history), msg('重做（⌘/Ctrl + Shift + Z）'));
  const playBtn = btn(msg('▶ 连播'), togglePlay, msg('连播原素材和配音，完整混音与转场请点合成预览'));
  const saveBtn = btn(msg('保存方案'), e => act(e.currentTarget, save, msg('保存中…')));
  const renderBtn = btn(msg('保存并合成预览'), e => act(e.currentTarget, render, msg('提交中…')), msg('本机合成全部轨道与转场，生成预览版'), 'primary');
  const resultBtn = btn(msg('查看预览'), showResult);
  resultBtn.hidden = true;
  const canvas = h('canvas', { class: 'et-tracks', tabIndex: 0, 'aria-label': msg('拖动黄色边缘裁切，拖动画面片段排序，点按标尺定位') });
  const scroll = h('input', { type: 'range', class: 'et-scroll', min: 0, max: 0, step: 0.01, value: 0, 'aria-label': msg('移动可见时间范围'),
    oninput: e => { at = Number(e.target.value); draw(); } });
  const screen = h('div', { class: 'et-monitor' }, monitor, box(playBtn, timerText,
    btn(msg('上一段'), () => go(selected - 1)), btn(msg('下一段'), () => go(selected + 1))));
  const draftKey = ['ob.episode.1', projectId, episode, data.storyboardRevision].join('.');
  let localDraftFailed = false;
  const persist = () => {
    try {
      if (!dirty()) localStorage.removeItem(draftKey);
      else localStorage.setItem(draftKey, JSON.stringify({ digest, plan, selected, playhead }));
      localDraftFailed = false;
    } catch { localDraftFailed = true; if (dirty()) status.textContent = msg('草稿仅在当前窗口，请保存'); }
  };
  const snap = () => ({ plan: structuredClone(plan), selected, playhead });
  function commit(before) {
    if (JSON.stringify(before.plan) !== JSON.stringify(plan)) {
      history.push(before);
      if (history.length > 60) history.shift();
      future.length = 0;
      persist();
    }
    sync();
  }
  function change(work) {
    if (drag || busy) return;
    stop();
    const before = snap();
    try { work(); } catch (err) { toast(err.message); return; }
    rows = layoutEpisode(plan);
    playhead = clamp(playhead, rows[selected].start, rows[selected].end);
    commit(before);
  }
  function restore(from, to) {
    if (!from.length || busy || drag) return;
    stop();
    to.push(snap());
    ({ plan, selected, playhead } = from.pop());
    rows = layoutEpisode(plan);
    persist(); sync();
  }
  function go(i, time) {
    stop();
    selected = clamp(i, 0, rows.length - 1);
    playhead = time == null ? rows[selected].start : clamp(time, rows[selected].start, rows[selected].end);
    sync();
  }
  function reposition(target) {
    selected = moveClip(plan, selected, target);
    playhead = layoutEpisode(plan)[selected].start;
  }
  const split = () => change(() => { selected = splitClip(plan, selected, playhead); });
  function stop() {
    playing = false; cancelAnimationFrame(timer); video.pause(); voice.pause(); playBtn.textContent = msg('▶ 连播');
  }
  function updateTrack(el, id, t, speed, force) {
    const key = id || '';
    const changed = el.dataset.key !== key;
    if (changed) {
      el.pause(); el.dataset.key = key;
      if (id) el.src = media(id);
      else { el.removeAttribute('src'); el.load(); }
    }
    if (!id) return;
    if (force || changed || Math.abs(el.currentTime - t) > 0.18) {
      if (!Number.isFinite(el.duration) || t < el.duration) el.currentTime = t;
    }
    el.playbackRate = speed;
    if (playing && (force || changed)) el.play().catch(() => {});
  }
  function preview(force = true) {
    const row = rows[selected], c = row.clip, s = source(c);
    const t = sourceTime(row, playhead);
    video.hidden = !s.videoId || s.unavailable;
    video.muted = Boolean(s.voiceId);
    poster.hidden = !video.hidden || !s.frameId;
    if (!poster.hidden && poster.getAttribute('src') !== media(s.frameId)) poster.src = media(s.frameId);
    empty.hidden = !video.hidden || !poster.hidden;
    empty.textContent = s.unavailable ? msg('视频无法读取，可到单镜更换素材') : msg`第 ${s.seq} 镜 · 暂无已采纳画面`;
    caption.textContent = s.line;
    previewLabel.textContent = msg('镜 ') + s.seq + (s.videoId ? ' · v' + s.number : msg(' · 占位')) + '   ' + clock(t);
    updateTrack(video, video.hidden ? null : s.videoId, t, c.speed || 1, force);
    updateTrack(voice, s.voiceId, t, c.speed || 1, force);
  }
  function togglePlay() {
    if (playing) { stop(); return; }
    if (playhead >= total() - 0.01) go(0);
    playing = true; playBtn.textContent = msg('Ⅱ 暂停'); last = performance.now(); preview();
    const tick = now => {
      if (!playing || !dialog.open) return;
      playhead = Math.min(total(), playhead + (now - last) / 1000); last = now;
      const next = rowAt(playhead);
      if (next !== selected) { selected = next; sync(); }
      else { preview(false); follow(); draw(); }
      if (playhead >= total()) stop();
      else timer = requestAnimationFrame(tick);
    };
    timer = requestAnimationFrame(tick);
  }
  async function save() {
    if (busy || drag) throw new Error(msg('请等待当前编辑完成'));
    stop(); busy = true;
    try {
      const res = await api(route + '/cut-plan', { method: 'POST', body: { cutPlan: timelinePayload(plan), expectedDigest: digest } });
      digest = res.planDigest; saved = JSON.stringify(plan); data.cutPlan = res.cutPlan;
      persist(); sync(); toast(msg('已保存第 ') + episode + msg(' 集的 ') + plan.shots.length + msg(' 个片段，原素材已保留'));
      S.render?.({ quiet: true });
      return res.cutPlan;
    } finally { busy = false; }
  }
  let resultId;
  async function render() {
    if (pendingRender) return toast(msg('本集预览正在合成，可在成片页查看进度。'));
    const cutPlan = await save();
    const result = await api(route, { method: 'POST', body: { mode: 'preview', cutPlan, wait: 1 } });
    if (result.media?.id) { resultId = result.media.id; resultBtn.hidden = false; showResult(); return; }
    if (result.render?.state !== 'running') throw new Error(result.render?.error?.message || result.message);
    pendingRender = result.render.id;
    resultBtn.hidden = true;
    status.textContent = msg('正在合成预览…');
    const poll = async () => {
      if (!dialog.open) return;
      try {
        const d = await api(route);
        const job = d.renders.find(x => x.id === pendingRender);
        if (job?.state === 'running') { renderTimer = setTimeout(poll, 1500); return; }
        pendingRender = null;
        if (!job?.media?.id) throw new Error(job?.error?.message || msg('请到成片页查看合成记录'));
        resultId = job.media.id; resultBtn.hidden = false; sync(); toast(msg('整集预览已就绪，点「查看预览」播放。'));
      } catch (err) { pendingRender = null; sync(); showError(err); }
    };
    renderTimer = setTimeout(poll, 1200);
  }
  function showResult() {
    if (!resultId || !dialog.open) return;
    stop();
    const player = h('video', { src: media(resultId), controls: true, playsInline: true });
    const pop = h('dialog', { class: 'et-result' }, box(h('b', { text: msg('整集 · 上次合成预览') }), btn(msg('返回时间轴'), () => pop.close())), player);
    pop.onclose = () => { player.pause(); pop.remove(); };
    document.body.append(pop); pop.showModal();
  }
  function openDirection() {
    if (busy || drag) return;
    stop();
    const seq = rows[selected].clip.seq;
    const pop = h('dialog', { class: 'et-direction', 'aria-label': msg('小影剪辑') });
    const input = h('textarea', { rows: 3, maxLength: 2000, 'aria-label': msg('输入剪辑要求'),
      placeholder: msg('第8镜说完“别走”后停顿半秒再切，第9镜的脚步声提前0.3秒进来') });
    const output = h('div', { class: 'et-form' });
    const note = h('small', { role: 'status' });
    const selectList = h('div', { class: 'et-form' });
    const warning = h('div', { class: 'et-issues', role: 'status' });
    const summary = h('b');
    const player = h('video', { controls: true, playsInline: true, hidden: true });
    let generation = 0, suggestion, picked, normalized, options, rendering = false;
    const clearPreview = () => { player.pause(); player.hidden = true; player.removeAttribute('src'); player.load(); };
    function reset() {
      generation++; clearPreview(); output.replaceChildren(); note.textContent = ''; suggestion = null;
    }
    const renderTest = btn(msg('合成试听'), async () => {
      if (!suggestion?.changes.length || rendering || pendingRender) return;
      const epoch = generation;
      rendering = true;
      renderTest.disabled = true; renderTest.textContent = msg('合成中…');
      const cutPlan = timelinePayload(suggestion.plan);
      const focus = suggestion.changes.find(c => c.index >= 0)?.index ?? selected;
      try {
        const result = await api(route, { method: 'POST', body: { mode: 'preview', cutPlan, wait: 1 } });
        let job = result.render, id = result.media?.id;
        while (!id && job?.state === 'running' && pop.open && generation === epoch) {
          await new Promise(resolve => setTimeout(resolve, 1400));
          if (!pop.open || generation !== epoch) return;
          job = (await api(route)).renders.find(item => item.id === job.id);
          id = job?.media?.id;
        }
        if (!pop.open || generation !== epoch) return;
        if (!id) throw Error(job?.error?.message || msg('合成没有返回视频，请到成片页查看记录'));
        player.src = media(id);
        player.hidden = false;
        player.currentTime = Math.max(0, layoutEpisode(cutPlan)[focus].start - 2);
        player.scrollIntoView({ block: 'nearest' });
      } catch (err) {
        if (pop.open && generation === epoch) note.textContent = msg('试听未完成。') + err.message;
      } finally {
        rendering = false; renderTest.textContent = msg('合成试听'); renderTest.disabled = !suggestion?.changes.length;
      }
    }, msg('按勾选项在本机合成预览，不保存方案'));
    const adopt = btn(msg('采纳到草稿'), () => {
      if (!suggestion?.changes.length || busy || drag) return;
      change(() => {
        plan = suggestion.plan;
        selected = suggestion.changes.find(c => c.index >= 0)?.index ?? selected;
        playhead = layoutEpisode(plan)[selected].start;
      });
      pop.close();
      toast(msg('已放入时间轴草稿，可撤销。点“保存方案”后才会提交。'));
    }, msg('仅应用勾选的建议'), 'primary');
    const checks = new Map();
    function recalc() {
      generation++; clearPreview();
      suggestion = planEpisodeDirection({ ...options, instruction: normalized, include: [...picked] });
      const errors = [...initialIssues, ...suggestion.warnings];
      warning.replaceChildren(...errors.map(message => h('p', { text: msg('未执行 · ') + message })));
      for (const c of suggestion.changes) checks.get(c.id).textContent = c.label;
      const end = layoutEpisode(suggestion.plan).at(-1).end;
      summary.textContent = msg('已选 ') + suggestion.changes.length + msg(' 项 · ') + clock(total()) + ' → ' + clock(end);
      adopt.disabled = !suggestion.changes.length || !!suggestion.warnings.length;
      renderTest.disabled = adopt.disabled || rendering || !!pendingRender;
      if (pendingRender) renderTest.title = msg('上一条预览仍在合成，请稍后重试');
    }
    let initialIssues = [];
    async function suggest(useCindy) {
      reset();
      const epoch = generation, text = input.value.trim();
      const active = () => dialog.open && pop.open && epoch === generation;
      if (!text) { note.textContent = msg('请先输入剪辑要求。'); input.focus(); return; }
      try {
        note.textContent = useCindy ? msg('等待 Cindy 理解指令…') : msg('正在核对片段…');
        const reply = useCindy ? await askDirector({ api, projectId, episode, area: 'edit', seq, instruction: text, active }) : { instruction: text };
        if (!active()) return;
        normalized = reply.instruction;
        const targets = dialogueTargets(normalized, seq);
        if (targets.length > 8) throw Error(msg('请分成每次不超过 8 镜的对白指令。'));
        const evidence = new Map(sources);
        for (const n of targets) {
          note.textContent = msg('正在定位第 ') + n + msg(' 镜对白…');
          const fresh = await api(route + '/cut-plan?timeline=1&alignSeq=' + encodeURIComponent(n));
          if (!active()) return;
          const item = fresh.sources.find(s => Number(s.seq) === n);
          if (!item) continue;
          const old = sources.get(item.id);
          if (fresh.storyboardRevision !== data.storyboardRevision || item.voiceId !== old?.voiceId || item.videoId !== old?.videoId)
            throw Error(msg('分镜或素材已更新，请重新打开时间轴。'));
          evidence.set(item.id, item);
        }
        if (!active()) return;
        note.textContent = useCindy ? msg('Cindy 建议 · ') + normalized + (reply.note ? ' ｜ ' + reply.note : '') : msg('本机分析完成。取消勾选即可跳过某一项。');
        options = { plan, sources: evidence, selected, audio };
        const proposal = planEpisodeDirection({ ...options, instruction: normalized });
        initialIssues = proposal.warnings;
        picked = new Set(proposal.changes.map(c => c.id));
        checks.clear();
        selectList.replaceChildren(...proposal.changes.map(c => {
          const text = h('span', { text: c.label }); checks.set(c.id, text);
          return h('label', { class: 'et-direction-item' }, h('input', { type: 'checkbox', checked: true, onchange: e => {
            if (e.target.checked) picked.add(c.id); else picked.delete(c.id);
            recalc();
          } }), text);
        }));
        output.replaceChildren(selectList, warning, summary, box(renderTest, adopt), player);
        recalc();
      } catch (err) {
        if (active()) note.textContent = err.message + (useCindy ? msg(' 可保留原文，改用本机解析。') : '') + msg(' 尚未提交修改。');
      }
    }
    input.oninput = reset;
    function example(label, value) {
      return btn(label, () => { input.value = value; reset(); input.focus(); });
    }
    pop.append(box(h('b', { text: msg('小影剪辑 · 第 ') + seq + msg(' 镜') }), btn(msg('取消'), () => pop.close())),
      input, box(example(msg('切掉片头'), msg('当前片段开头裁掉0.2秒')), example(msg('加快'), msg('当前片段变速为1.2倍')),
        example(msg('淡入'), msg('当前片段淡入0.4秒')), example(msg('混音'), msg('整集自动混音'))),
      h('small', { text: msg('先勾选建议，再合成试听。试听会生成整集预览版，不会替换原片或保存剪辑方案。') }),
      box(btn(msg('本机解析'), () => suggest(false)), btn(msg('用 Cindy 理解'), () => suggest(true))), note, output);
    pop.onclose = () => { reset(); pop.remove(); };
    document.body.append(pop); pop.showModal(); input.focus();
  }
  async function editSingle() {
    stop();
    const s = source(rows[selected].clip);
    const initialTime = sourceTime(rows[selected], playhead);
    const [{ openStageEditorDialog }, info] = await Promise.all([import('./stage-editor.js'), api(base + '/episodes/' + episode + '/shots/' + s.seq + '/stage')]);
    if (!dialog.open) return;
    openStageEditorDialog({ ...info, projectId, episode, shot: s, initialStage: info.stage, initialWorkspace: 'edit',
      api, initialMediaId: s.videoId, initialTime, fromEpisodeTimeline: true, onUpdated: async () => {
        try {
          const fresh = await api(route + '/cut-plan?timeline=1');
          for (const next of fresh.sources) sources.set(next.id, next);
          sync();
        } catch (err) { showError(err); }
      } });
  }
  function inspector() {
    const { clip: c, duration, overlap } = rows[selected], s = source(c);
    const field = (name, prop, min, max, step) => label(name, numeric(c[prop] || 0, min, max, n => change(() => { c[prop] = n; }), step));
    const edge = (name, key) => label(name, numeric(c[key], 0, Math.max(0.2, s.duration), n => change(() => {
      trimClip(c, key, n, s.duration);
      const r = layoutEpisode(plan)[selected]; playhead = key === 'in' ? r.start : r.end;
    })));
    const tr = c.transitionIn;
    // Built-in entries are either an effect or music, so each list leaves out the other kind.
    const choicesFor = skip => [['', msg('从全局资源库选择')], ...audio.filter(a => !(a.source === 'builtin' && a.category === skip)).map(a => [a.id, a.name])];
    const audioChoices = choicesFor('bgm'), musicChoices = choicesFor('sfx');
    const addAudio = (type, id) => {
      if (!id) return;
      change(() => {
        if (type === 'bgm') (plan.bgmTracks ||= []).push({ bgm: id, start: round(playhead), volume: 0.16, fadeIn: 0.6, fadeOut: 0.8 });
        else (c.sfxCues ||= []).push({ sfx: id, offset: round(playhead - rows[selected].start), volume: audio.find(a => a.id === id)?.volume ?? 0.65 });
      });
    };
    const audioRows = (tracks, key, max) => (tracks || []).map((item, i) => {
      const name = audio.find(a => a.id === (item.sfx || item.bgm))?.name || item.label || msg('音轨 ') + (i + 1);
      return h('div', { class: 'et-audio' }, box(h('b', { text: name }), btn(msg('移除'), () => change(() => tracks.splice(i, 1)))),
        box(label(key === 'offset' ? msg('段内秒') : msg('起始秒'), numeric(item[key] || 0, key === 'offset' ? -Math.min(2, rows[selected].start) : 0, max, n => change(() => { item[key] = n; }))),
          label(msg('音量'), numeric(item.volume, item.kind === 'foley_footsteps' ? 0.01 : item.bgm ? 0.02 : 0.05, item.kind === 'foley_footsteps' ? 0.35 : item.bgm ? 1 : 1.5, n => change(() => { item.volume = n; }), 0.05))));
    });
    const theme = typeof plan.roomTone === 'object' ? plan.roomTone?.preset : plan.roomTone;
    const section = (text, ...kids) => h('section', { class: 'et-group' }, h('b', { text }), kids);
    const panel = h('div', { class: 'et-form' },
      section(msg('片段 ') + (selected + 1) + msg('   ·   第 ') + c.seq + msg(' 镜   ·   ') + duration.toFixed(2) + 's',
        h('small', { text: (s.scene || msg('未命名场景')) + ' · ' + (s.videoId ? msg('已采纳 v') + s.number : msg('等待视频')) + msg(' · 素材 ') + s.duration.toFixed(2) + 's' }),
        box(edge(msg('入点（秒）'), 'in'), edge(msg('出点（秒）'), 'out')),
        field(msg('播放速度'), 'speed', 0.5, 2, 0.05),
        box(btn(msg('左移'), () => change(() => reposition(selected - 1))), btn(msg('右移'), () => change(() => reposition(selected + 1))),
          btn(msg('打开单镜'), e => act(e.currentTarget, editSingle)))),
      section(msg('镜间衔接'), selected ? label(msg('入场方式'), choice(transitions, tr?.type || 'none', v => change(() => {
        if (v === 'none') delete c.transitionIn;
        else c.transitionIn = { type: v, duration: 0.35 };
      }))) : h('small', { text: msg('首段直接入画') }),
      selected && tr ? label(msg('转场秒数'), numeric(tr.duration, 0.15, 1, n => change(() => { tr.duration = n; }), 0.05)) : null,
      selected && tr && overlap < tr.duration ? h('small', { text: overlap ? msg('受短片段限制，实际叠加 ') + overlap + msg(' 秒') : msg('片段太短，本次将使用硬切') }) : null,
      box(field(msg('提前入声'), 'audioLead', 0, 2, 0.05), field(msg('延后收声'), 'audioTail', 0, 2, 0.05))),
      section(msg('声音与配乐'),
        label(msg('自动混音'), h('input', { type: 'checkbox', checked: !!plan.autoMix, onchange: e => change(() => { plan.autoMix = e.target.checked; }) })),
        h('small', { text: msg('按分镜动作补拟音。对白片段有声音时自动压低配乐、独立音效与拟音。') }),
        label(msg('环境底噪'), choice([['none',msg('关闭')], ['indoor_quiet',msg('室内')], ['rain_soft',msg('细雨')], ['night_wind',msg('夜风')], ['warm_room',msg('暖室')], ['city_distant',msg('街道')]], theme || 'none',
          v => change(() => { plan.roomTone = v; }))),
        label(msg('交叉淡化（毫秒）'), numeric(plan.audioCrossfadeMs, 0, 80, n => change(() => { plan.audioCrossfadeMs = n; }), 1)),
        audio.length ? label(msg('本段音效'), choice(audioChoices, '', v => addAudio('sfx', v))) : h('small', { text: msg('全局资源库暂无音频。添加音乐或音效后再打开即可放入时间轴。') }),
        audioRows(c.sfxCues, 'offset', duration), audioRows(plan.sfxTracks, 'at', total()),
        audio.length ? label(msg('整集配乐'), choice(musicChoices, '', v => addAudio('bgm', v))) : null,
        audioRows(plan.bgmTracks, 'start', total())),
      section(msg('合成选项'), [['colorMatch',msg('同场拉色')], ['alignSubtitles',msg('对白字幕对齐')]].map(([key, name]) =>
        label(name, h('input', { type: 'checkbox', checked: !!plan[key], onchange: e => change(() => { plan[key] = e.target.checked; }) }))),
        h('small', { text: msg('连播用于核对镜头顺序和入出点。完整转场、声音与调色以合成预览为准。') })));
    const old = details.scrollTop;
    details.replaceChildren(panel); details.scrollTop = old;
  }
  const left = 58;
  const hgt = 182;
  const visible = () => total() / zoom;
  const scale = () => Math.max(1, canvas.clientWidth - left - 6) / visible();
  const px = time => left + (time - at) * scale();
  function follow() {
    if (playhead < at || playhead > at + visible()) at = playhead - visible() * 0.3;
    at = clamp(at, 0, total() - visible());
  }
  const frames = new Map(), queue = [];
  let loading = 0;
  function loadNext() {
    if (!dialog.open || !queue.length || loading >= 2) return;
    const id = queue.shift();
    loading++;
    const img = new Image();
    img.onload = img.onerror = () => {
      frames.set(id, img.naturalWidth ? img : null);
      loading--; if (dialog.open) { draw(); loadNext(); }
    };
    img.src = '/api' + base + '/media/' + encodeURIComponent(id) + '/filmstrip.jpg?count=8';
  }
  function draw() {
    const w = canvas.clientWidth;
    if (!w) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(hgt * ratio)) {
      canvas.width = Math.round(w * ratio); canvas.height = Math.round(hgt * ratio);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.font = '11px system-ui'; ctx.textBaseline = 'middle';
    const rect = (x, y, width, height, color) => { ctx.fillStyle = color; ctx.fillRect(x, y, width, height); };
    const text = (str, x, y, color = '#e0e7ff') => { ctx.fillStyle = color; ctx.fillText(str, x, y); };
    rect(0, 0, w, hgt, '#101421');
    ctx.save(); ctx.beginPath(); ctx.rect(left, 0, w - left, hgt); ctx.clip();
    const interval = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800].find(n => n * scale() > 54) || Math.ceil(visible() / 5);
    for (let t = Math.floor(at / interval) * interval; t <= at + visible(); t += interval) {
      const x = px(t);
      rect(x, 17, 1, hgt, '#2d3346'); text(round(t) + 's', x + 3, 10, '#adb6cb');
    }
    const block = (a, b, y, height, color, title) => {
      const x = px(a), width = Math.max(1, px(b) - x - 2);
      rect(x, y, width, height, color);
      if (width <= 18 || !title) return;
      ctx.save(); ctx.beginPath(); ctx.rect(x, y, width, height); ctx.clip();
      text(title, Math.max(left, x) + 6, y + height / 2); ctx.restore();
    };
    const track = (r, i) => {
      const c = r.clip, s = source(c);
      if (r.end < at || r.start > at + visible()) return;
      const x = px(r.start), width = Math.max(1, px(r.end) - x - 2);
      block(r.start, r.end, 25, 58, i === selected ? '#5044af' : '#344265');
      if (s.videoId && !s.unavailable && width >= 28) {
        if (!frames.has(s.videoId)) { frames.set(s.videoId, null); queue.push(s.videoId); loadNext(); }
        const img = frames.get(s.videoId);
        if (img) {
          const tw = img.naturalWidth / 8, th = img.naturalHeight;
          const n = clamp(Math.floor(width / 34), 1, 30);
          for (let k = 0; k < n; k++) {
            const frame = clamp(Math.floor((c.in + (c.out - c.in) * (k + 0.5) / n) / s.duration * 8), 0, 7);
            const dw = width / n, dh = 36;
            const match = Math.max(dw / tw, dh / th);
            ctx.drawImage(img, tw * frame + (tw - dw / match) / 2, (th - dh / match) / 2, dw / match, dh / match, x + k * dw, 26, dw, dh);
          }
        }
      }
      block(r.start, r.end, 62, 20, i === selected ? '#6558d9' : '#30416c', msg('镜 ') + c.seq + (s.videoId ? '   v' + s.number : msg('   占位')) + '     ' + r.duration + 's');
      if (r.overlap) block(r.start, r.start + r.overlap, 25, 57, '#d78a37c9', '↔');
      if (s.voiceId || s.hasAudio) block(Math.max(0, r.start - (i ? Math.min(c.audioLead || 0, rows[i - 1].duration * 0.45) : 0)),
        r.end + (rows[i + 1] ? Math.min(c.audioTail || 0, rows[i + 1].duration * 0.45) : 0), 88, 22, '#165d5d', s.voiceId ? msg('配音 · ') + (s.speaker || c.seq) : msg('原声 ') + c.seq);
      if (s.line) block(r.start, r.end, 113, 19, '#543962', s.line);
      for (const fx of c.sfxCues || []) block(r.start + fx.offset, r.start + fx.offset + (fx.duration || 0.4), 135, 19, '#835338', fx.label || msg('音效'));
    };
    rows.forEach(track);
    for (const fx of plan.sfxTracks || []) block(fx.at, fx.at + (fx.duration || 0.4), 135, 19, '#835338', fx.label || msg('音效'));
    for (const b of plan.bgmTracks || []) block(b.start, b.end ?? total(), 157, 20, '#355f86', msg('配乐 · ') + Math.round(b.volume * 100) + '%');
    const row = rows[selected];
    const x = px(row.start), edge = px(row.end) - 2;
    ctx.lineWidth = 2; ctx.strokeStyle = '#ffd073'; ctx.strokeRect(x + 1, 25, Math.max(1, edge - x - 2), 58);
    for (const a of [x, edge - 5]) rect(a, 25, 5, 58, '#ffd073');
    if (drag?.kind === 'move' && drag.target !== selected) {
      const target = rows[drag.target];
      rect(px(drag.target < selected ? target.start : target.end), 22, 3, 64, '#7bf1e5');
    }
    rect(px(playhead), 6, 2, hgt, '#ff646d'); rect(px(playhead) - 4, 2, 10, 8, '#ff646d');
    ctx.restore();
    rect(0, 0, left - 1, hgt, '#1a2031');
    [msg('画面'), msg('声音'), msg('字幕'), msg('音效'), msg('配乐')].forEach((s, i) => text(s, 13, [54, 99, 122, 144, 167][i]));
    text(zoom + '×', 13, 11, '#9da9c4');
    timerText.textContent = clock(playhead) + ' / ' + clock(total());
    scroll.max = total() - visible(); scroll.value = at; scroll.disabled = zoom === 1;
  }
  function sync() {
    rows = layoutEpisode(plan);
    const missing = data.sources.filter(s => !s.videoId).length;
    summary.textContent = rows.length + msg(' 段 · ') + clock(total()) + (missing ? ' · ' + missing + msg(' 镜占位') : '');
    status.textContent = pendingRender ? msg('正在合成预览…') : dirty() ? (localDraftFailed ? msg('未保存，请立即保存方案') : msg('草稿未提交')) : data.cutPlan?.timeline ? msg('已保存') : msg('按当前方案预排');
    undoBtn.disabled = !history.length; redoBtn.disabled = !future.length;
    const old = rail.scrollTop;
    rail.replaceChildren(...rows.map(({ clip, duration }, i) => {
      const s = source(clip);
      const item = btn('', () => go(i), s.scene || msg('镜头 ') + s.seq);
      item.setAttribute('aria-pressed', String(selected === i));
      item.append(h('b', { text: String(i + 1).padStart(2, '0') + msg('    镜 ') + clip.seq + ' · ' + duration.toFixed(2) + 's' }),
        h('small', { text: s.scene || s.line || (s.videoId ? msg('已采纳 v') + s.number : msg('画面占位')) }));
      return item;
    }));
    rail.scrollTop = old;
    rail.children[selected]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    inspector(); follow(); preview(); draw();
  }
  const pointer = e => {
    const bounds = canvas.getBoundingClientRect();
    return { x: e.clientX - bounds.left, y: (e.clientY - bounds.top) * hgt / bounds.height };
  };
  canvas.ondblclick = e => {
    const { x, y } = pointer(e);
    if (busy || drag || y < 22 || y > 85 || x < left || x > px(total())) return;
    const t = clamp(at + (x - left) / scale(), 0, total());
    go(rowAt(t), t);
    editSingle().catch(showError);
  };
  canvas.onpointerdown = e => {
    if (busy || drag || e.button !== 0) return;
    const { x, y } = pointer(e);
    if (x < left - 4) return;
    stop(); canvas.setPointerCapture(e.pointerId);
    const t = clamp(at + (x - left) / scale(), 0, total());
    const onFilm = y >= 22 && y <= 85;
    const row = rows[selected];
    const nearIn = Math.abs(x - px(row.start)), nearOut = Math.abs(x - px(row.end));
    const kind = !onFilm ? 'seek' : Math.min(nearIn, nearOut) < 9 ? (nearIn < nearOut ? 'in' : 'out') : 'move';
    if (kind === 'move' || kind === 'seek') { selected = rowAt(t); playhead = t; }
    const c = rows[selected].clip;
    drag = { kind, pointerId: e.pointerId, x, scale: scale(), before: snap(), initial: c[kind], target: selected };
    preview(); draw();
  };
  canvas.onpointermove = e => {
    if (drag?.pointerId !== e.pointerId) return;
    const { x } = pointer(e);
    const t = clamp(at + (x - left) / scale(), 0, total());
    const c = rows[selected].clip;
    if (drag.kind === 'seek') { selected = rowAt(t); playhead = t; }
    else if (drag.kind === 'move') { drag.target = rowAt(t); }
    else {
      trimClip(c, drag.kind, drag.initial + (x - drag.x) / drag.scale * (c.speed || 1), source(c).duration);
      rows = layoutEpisode(plan);
      playhead = drag.kind === 'in' ? rows[selected].start : rows[selected].end;
    }
    preview(); draw();
  };
  canvas.onpointerup = e => {
    if (drag?.pointerId !== e.pointerId) return;
    if (drag.kind === 'move' && drag.target !== selected) reposition(drag.target);
    const before = drag.before; drag = null; commit(before);
  };
  canvas.onlostpointercapture = canvas.onpointercancel = e => {
    if (drag?.pointerId !== e.pointerId) return;
    ({ plan, selected, playhead } = drag.before); drag = null; sync();
  };
  const setZoom = n => { zoom = clamp(n, 1, 128); at = clamp(playhead - visible() * 0.4, 0, total() - visible()); draw(); };
  const close = () => {
    if (dirty() && !confirm(localDraftFailed ? msg('本机无法保存草稿，退出会丢失修改。仍然退出？') : msg('当前方案还没有提交。保留本机草稿并退出时间轴？'))) return;
    persist(); dialog.close();
  };
  dialog.oncancel = e => { e.preventDefault(); close(); };
  dialog.onkeydown = e => {
    if (e.target.matches('input, textarea, select')) return;
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && key === 'z') { e.preventDefault(); e.shiftKey ? restore(future, history) : restore(history, future); }
    else if (key === ' ' && e.target.tagName !== 'BUTTON') { e.preventDefault(); togglePlay(); }
    else if (key === 's' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); split(); }
    else if (key === 'arrowright' || key === 'arrowleft') {
      e.preventDefault();
      const c = rows[selected].clip;
      const t = clamp(playhead + (key === 'arrowright' ? 1 : -1) / ((source(c).fps || 24) * c.speed), 0, total());
      go(rowAt(t), t);
    }
  };
  const observer = new ResizeObserver(draw);
  const warnIfUnsaved = e => {
    if (localDraftFailed && dirty()) { e.preventDefault(); e.returnValue = ''; }
  };
  window.addEventListener('beforeunload', warnIfUnsaved);
  dialog.onclose = () => {
    window.removeEventListener('beforeunload', warnIfUnsaved);
    stop(); clearTimeout(renderTimer); observer.disconnect(); dialog.remove(); S.render?.({ quiet: true });
  };
  dialog.append(h('header', { class: 'et-head' }, box(btn(msg('退出'), close), h('b', { text: msg`第 ${episode} 集 · 时间轴` }), summary),
    box(btn(msg('小影剪辑'), openDirection), undoBtn, redoBtn, status, saveBtn, renderBtn, resultBtn)),
    h('main', { class: 'et-work' }, rail, screen, details),
    h('footer', { class: 'et-foot' }, box(btn(msg('分割片段'), split, msg('在播放头分割（S）')),
      btn('−', () => setZoom(zoom / 2), msg('缩小时间轴')), btn('＋', () => setZoom(zoom * 2), msg('放大时间轴')),
      btn(msg('全览'), () => setZoom(1)), h('small', { text: msg('拖黄边裁切，拖片段排序，双击打开单镜。连播为素材预览。') })), canvas, scroll));
  document.body.append(dialog); dialog.showModal(); observer.observe(canvas);
  try {
    const draft = JSON.parse(localStorage.getItem(draftKey));
    if (draft?.plan?.shots?.length && draft.digest === digest && draft.plan.shots.every(c => sources.has(c.shotId)) && confirm(msg('恢复上次未提交的整集时间轴草稿？'))) {
      history.push(snap());
      plan = buildEpisodeEdit({ ...data, cutPlan: draft.plan });
      rows = layoutEpisode(plan);
      selected = clamp(draft.selected || 0, 0, rows.length - 1);
      playhead = clamp(draft.playhead || 0, 0, total());
    }
  } catch {}
  sync();
  if (data.cutPlan?.timeline && data.cutPlan.storyboardRevision !== data.storyboardRevision) toast(msg('分镜已更新，已按镜头编号匹配保留片段并补上新增镜头。请核对后保存。'));
  return dialog;
}
