import { libraryCategories, routeChain, routeProblem } from './service-labels.js';
import { msg } from './i18n.js';
import { suggestSaveToLibrary } from './library-suggest.js';
// Media slots, side-by-side player, timecoded notes, generation settlement/release, and review panel.
import {
  S, h, api, opId, fileBase64, when, toast, clickable, showError, act, formDialog, copyText, formatContextMention, go, icon,
  SOURCE, USE_LABEL, MEDIA_STATE, GEN_STATE, WAIT_TONE, CONCLUSION, OUTCOME, mediaUrl, secs
} from './dom.js';
import { rememberFeedback, routeOptions } from './settings-view.js';

export function mediaElement(m, { controls = true } = {}) {
  if (!m) return null;
  if (m.kind === 'image') return h('img', { src: mediaUrl(m.id), alt: msg`${USE_LABEL[m.slot?.split('/').pop()] ?? ''} 第 ${m.number ?? ''} 版`, loading: 'lazy' });
  const fallback = e => {
    const node = e.currentTarget;
    if (node?.parentElement) node.replaceWith(h('div', { class: 'media-error', text: msg('当前浏览器无法直接播放该格式，请点击“在文件夹中显示”或“下载”查看。') }));
  };
  if (m.kind === 'video') return h('video', { src: mediaUrl(m.id), controls, preload: 'metadata', playsInline: true, 'webkit-playsinline': '', onerror: fallback },
    m.inputs?.oralCut && m.inputs.subtitles ? h('track', { kind: 'captions', label: msg('口播字幕'), default: true,
      src: mediaUrl(m.id).replace(/file$/, 'vtt') }) : null);
  return h('audio', { src: mediaUrl(m.id), controls, preload: 'metadata', onerror: fallback });
}

export const acceptedOf = use => use?.versions.find(v => v.id === use.accepted) ?? null;
export const latestOf = use => use?.versions.at(-1) ?? null;
export function pendingCandidates(slot) {
  const versions = slot?.versions ?? [];
  const acceptedIdx = slot?.accepted ? versions.findIndex(v => v.id === slot.accepted) : -1;
  const accepted = acceptedIdx >= 0 ? versions[acceptedIdx] : null;
  const acceptedAt = accepted?.decision?.created ?? null;
  return versions.filter((v, idx) => {
    if (v.state !== 'candidate') return false;
    if (!accepted) return true;
    if (acceptedAt && v.created && v.created !== acceptedAt) return v.created > acceptedAt;
    return idx > acceptedIdx;
  });
}

export function shotMediaCell(entry, open) {
  if (!entry) return h('div', { class: 'shot-media' }, h('div', { class: 'shot-empty', text: msg('采纳分镜后可出首帧与视频') }));
  const slots = Object.entries(entry.uses).filter(([use]) => use !== 'first_frame' || entry.shotOptions.firstFrame);
  const video = acceptedOf(entry.uses.video), frame = entry.shotOptions.firstFrame ? acceptedOf(entry.uses.first_frame) : null;
  const shown = video ?? frame ?? latestOf(entry.uses.video) ?? (entry.shotOptions.firstFrame ? latestOf(entry.uses.first_frame) : null);
  const preview = shown ? mediaElement(shown, { controls: shown.kind !== 'video' })
    : h('span', { class: 'shot-empty' }, icon(entry.shotOptions.firstFrame ? 'assets' : 'final'), entry.shotOptions.firstFrame ? msg('添加首帧或视频') : msg('添加镜头视频'));
  const pending = slots.reduce((n, [, u]) => n + pendingCandidates(u).length, 0);
  const generating = slots.some(([, u]) => u.waiting?.reason === 'in_progress');
  const label = msg`第 ${entry.seq} 镜素材${generating ? msg(' · 生成中') : ''}${pending ? ' · ' + pending + msg(' 待审') : ''}`;
  return h('button', { class: 'shot-media media-open' + (generating ? ' is-generating' : ''), title: label, 'aria-label': label, onclick: () => open() }, preview,
    shown && shown.state !== 'accepted' && shown.state !== 'candidate'
      ? h('span', { class: 'media-count', text: MEDIA_STATE[shown.state]?.[0] ?? shown.state })
      : pending && (video || generating) ? h('span', { class: 'media-count', text: msg`${pending} 待审` }) : null);
}

export function shotMediaStatus(entry, onOpen = null) {
  if (!entry) return null;
  const waitingOf = u => u.waiting?.reason === 'waiting_config' ? null : u.waiting;
  const waitShort = { provider_unknown: msg('待核对'), stale_reserved: msg('预留超时'), in_progress: msg('生成中'), waiting_author: msg('待审核'), waiting_grant: msg('待追加'), waiting_portrait: msg('缺定妆照') };
  const items = Object.entries(entry.uses).filter(([, u]) => u.versions.length || waitingOf(u) || u.generations.length).map(([use, raw]) => {
    const u = { ...raw, waiting: waitingOf(raw) };
    const acc = acceptedOf(u);
    const text = u.waiting
      ? `${USE_LABEL[use]} · ${waitShort[u.waiting.reason] ?? msg('待处理')}`
      : msg`${USE_LABEL[use]} ${u.versions.length} 版${acc ? msg(' · 已采纳 #') + acc.number : ''}${acc && acc.current === false ? msg('（旧）') : ''}`;
    const cls = 'badge ' + (u.waiting ? WAIT_TONE[u.waiting.reason] ?? '' : acc ? 'ok' : '');
    const tip = u.waiting ? u.waiting.message + (u.waiting.nextStep ? '。' + u.waiting.nextStep : '') : text;
    return onOpen
      ? h('button', { type: 'button', class: cls, title: tip + msg('（点击打开）'), onclick: () => onOpen(use), text })
      : h('span', { class: cls, title: tip, text });
  });
  return items.length ? h('div', { class: 'row media-status' }, items) : null;
}

function openLightbox(src, alt) {
  const dlg = h('dialog', { class: 'lightbox' },
    h('div', { class: 'stack' },
      h('img', { src, alt }),
      h('div', { class: 'row between small muted' }, h('span', { text: alt || '' }), h('button', { class: 'small', text: msg('关闭'), onclick: () => dlg.close() }))));
  dlg.addEventListener('click', e => { if (e.target === dlg || e.target.tagName === 'IMG') dlg.close(); });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg); dlg.showModal();
}

function comparePlayers(a, b, at, { actionsOf } = {}) {
  const left = mediaElement(a), right = b ? mediaElement(b) : null;
  for (const el of [left, right]) {
    if (el?.tagName === 'IMG') {
      el.classList.add('clickable');
      el.title = msg('点击放大查看原图');
      el.addEventListener('click', () => openLightbox(el.src, el.alt));
    }
  }
  const players = [left, right].filter(p => p && p.tagName !== 'IMG');
  const time = h('input', { type: 'number', min: '0', step: '0.1', value: at ?? 0, class: 'time-input', 'aria-label': msg('定位秒数') });
  const seek = t => {
    const nextT = Math.max(0, Number(t) || 0);
    time.value = nextT.toFixed(1);
    for (const p of players) p.currentTime = nextT;
  };
  const ready = Promise.all(players.map(p => p.readyState >= 1 ? null : new Promise(r => p.addEventListener('loadedmetadata', r, { once: true }))));
  if (at != null) ready.then(() => seek(Number(at)));
  const label = (m, side) => h('div', { class: 'row between small' },
    h('div', { class: 'row' },
      h('b', { text: msg`${side} · 第 ${m.number} 版` }),
      h('span', { class: 'badge ' + (MEDIA_STATE[m.state]?.[1] ?? ''), text: MEDIA_STATE[m.state]?.[0] ?? m.state })),
    actionsOf ? h('div', { class: 'row' }, actionsOf(m)) : null);
  const wrapStage = el => el?.tagName === 'AUDIO' ? el : h('div', { class: 'mp-stage' }, el);
  let paneMode = right && matchMedia?.('(max-width: 720px)')?.matches ? 'b' : 'both';
  const panes = h('div', { class: 'compare ' + (right ? 'two' : 'one'), ...(right ? { 'data-pane': paneMode } : {}) },
    h('figure', {}, label(a, right ? 'A' : msg('预览')), wrapStage(left)),
    right ? h('figure', {}, label(b, 'B'), wrapStage(right)) : null);
  const paneBtns = right ? [['both', msg('并排对比')], ['b', msg`看 B（#${b.number}）`], ['a', msg`看 A（#${a.number}）`]].map(([m, t]) =>
    h('button', {
      type: 'button', class: 'small chip', 'data-pane-btn': m, 'aria-pressed': String(m === paneMode), text: t,
      onclick: () => {
        paneMode = m;
        panes.dataset.pane = m;
        paneBtns.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.paneBtn === m)));
      }
    })) : [];
  let audioMode = 'both';
  const setAudio = mode => {
    audioMode = mode;
    if (players.length === 2) {
      players[0].muted = mode === 'b';
      players[1].muted = mode === 'a';
    }
    audioBtns.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode)));
  };
  const audioBtns = players.length === 2 ? [['both', msg('双路')], ['a', msg('听 A')], ['b', msg('听 B')]].map(([m, t]) =>
    h('button', { type: 'button', class: 'small chip', 'data-mode': m, 'aria-pressed': String(m === audioMode), text: t, onclick: () => setAudio(m) })) : [];
  const rateSel = players.length ? h('select', { 'aria-label': msg('倍速'), class: 'time-input' },
    [['0.5', '0.5x'], ['1', '1.0x'], ['1.5', '1.5x'], ['2', '2.0x']].map(([v, t]) => h('option', { value: v, text: t, selected: v === '1' }))) : null;
  if (rateSel) rateSel.addEventListener('change', () => { for (const p of players) p.playbackRate = Number(rateSel.value) || 1; });
  const canVisualEl = left && (left.tagName === 'IMG' || left.tagName === 'VIDEO');
  let grayscale = false;
  const grayBtn = canVisualEl ? h('button', {
    type: 'button', class: 'small', text: msg('灰度预检'), 'aria-pressed': 'false',
    onclick: e => {
      grayscale = !grayscale;
      for (const el of [left, right]) if (el && (el.tagName === 'IMG' || el.tagName === 'VIDEO')) el.style.filter = grayscale ? 'grayscale(100%)' : '';
      e.currentTarget.setAttribute('aria-pressed', String(grayscale));
    }
  }) : null;
  const tools = players.length ? h('div', { class: 'mp-controls' },
    h('button', { class: 'small primary', text: right ? msg('同步播放') : msg('播放/暂停'), onclick: () => { if (players[0].paused) players.forEach(p => p.play()); else players.forEach(p => p.pause()); } }),
    h('button', { type: 'button', class: 'small', text: '−0.5s', onclick: () => seek((players[0]?.currentTime ?? 0) - 0.5) }),
    h('button', { type: 'button', class: 'small', text: '+0.5s', onclick: () => seek((players[0]?.currentTime ?? 0) + 0.5) }),
    h('span', { class: 'row small' }, time, msg('秒'), h('button', { type: 'button', class: 'small', text: msg('跳'), onclick: () => seek(Number(time.value) || 0) })),
    rateSel,
    audioBtns.length ? h('div', { class: 'filter-bar' }, audioBtns) : null,
    grayBtn)
    : (left?.tagName === 'IMG' ? h('div', { class: 'mp-controls' },
      h('button', { type: 'button', class: 'small', text: msg('查看大图'), onclick: () => openLightbox(left.src, left.alt) }),
      grayBtn) : null);
  return {
    node: h('div', { class: 'stack' }, paneBtns.length ? h('div', { class: 'filter-bar' }, paneBtns) : null, panes, tools),
    players, left, right, current: () => players[0]?.currentTime ?? null
  };
}

export async function reviewPanel(mediaId, { title = msg('审片'), onDone } = {}) {
  const pid = S.project.projectId;
  const dialog = h('dialog', { class: 'wide review-panel' });
  const body = h('div', { class: 'stack' }, h('p', { class: 'muted', text: msg('正在做机器初检和抽帧…') }));
  dialog.append(body);
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog); dialog.showModal();
  let data;
  try { data = await api(`/projects/${pid}/review`, { method: 'POST', body: { mediaId } }); }
  catch (error) { dialog.close(); return showError(error); }
  const r = data.report, v = r.video, a = r.audio;
  const facts = [[msg('时长'), r.duration ? r.duration.toFixed(2) + msg(' 秒') : '—'], [msg('画面'), v ? `${v.width}×${v.height} · ${v.fps?.toFixed(2) ?? '?'} fps` : msg('无')],
    [msg('声音'), a ? msg`平均 ${a.meanDb ?? '?'} dB · 峰值 ${a.maxDb ?? '?'} dB` : msg('没有音轨')], [msg('清晰度'), v?.blur?.mean != null ? msg`模糊度 ${v.blur.mean}` : '—']];
  const last = data.reviews.at(-1);
  const usageButton = S.me?.canApprove && last ? h('button', {type:'button', class:'small', text:msg('补录审片 Token'), onclick: async e => {
    const button = e.currentTarget;
    const form = await formDialog(msg('补录审片用量'), [
      {name:'reviewId', label:msg('审片记录'), type:'select', value:last.id, options:[...data.reviews].reverse().map(r => [r.id, when(r.created) + ' · ' + (OUTCOME[r.outcome]?.[0] ?? r.outcome) + ' · ' + r.id.slice(0,8)])},
      {name:'source', label:msg('回执来源'), type:'select', options:[['agent',msg('Agent 调用')], ['media',msg('媒体模型调用')]]},
      {name:'receiptId', label:msg('原模型调用编号'), required:true},
      {name:'tokens', label:msg('回执总 Token（含输入与输出）'), type:'number', required:true}
    ], msg('保存回执'));
    if (!form) return;
    await act(button, async () => {
      await api(`/projects/${pid}/reviews/${form.reviewId}/usage`, {method:'POST', body:{tokenReceipt:{
        source:form.source, receiptId:form.receiptId.trim(), totalTokens:Number(form.tokens)
      }}});
      toast(msg('审片用量已计入项目统计'));
    });
  }}) : null;
  const fields = {}, overrides = {};
  const checklist = data.checklist ? Object.entries(data.checklist).map(([key, rule]) => {
    const prevCheck = last?.checks?.[key];
    const select = h('select', {}, rule.conclusions.map(c => h('option', { value: c, text: CONCLUSION[c] })));
    select.value = prevCheck?.conclusion && rule.conclusions.includes(prevCheck.conclusion) ? prevCheck.conclusion : 'unverified';
    const evidence = h('textarea', { placeholder: rule.evidence, class: 'evidence', value: prevCheck?.evidence ?? '' });
    fields[key] = { select, evidence };
    return h('div', { class: 'review-item' }, h('div', { class: 'row between' }, h('b', { text: rule.title }), select),
      h('details', { class: 'small' }, h('summary', { class: 'muted', text: msg('看点与判退条件') }),
        h('ul', {}, rule.look.map(x => h('li', { text: x }))), h('p', { class: 'muted', text: msg('判退：') + rule.failWhen.join('；') })),
      evidence);
  }) : [h('p', { class: 'muted', text: msg('图片与音频只做机器初检，结论在素材面板里直接采纳或退回。') })];
  const blockers = data.findings.filter(f => f.level === 'block');
  body.replaceChildren(...[
    h('div', { class: 'row between' }, h('h2', { text: title }), h('button', { text: msg('关闭'), onclick: () => dialog.close() })),
    usageButton,
    h('dl', { class: 'kv facts' }, facts.flatMap(([k, val]) => [h('dt', { text: k }), h('dd', { text: val })])),
    h('section', { class: 'stack' }, h('h3', { text: msg`机器初检（规则 ${data.kit}）` }),
      data.findings.length ? h('ul', { class: 'findings' }, data.findings.map(f => h('li', {}, h('span', { class: 'badge ' + (f.level === 'block' ? 'bad' : 'warn'), text: f.level === 'block' ? msg('阻断') : msg('提示') }), ` ${f.id} ${f.title}：${f.detail}`)))
        : h('p', { class: 'muted small', text: msg('没有发现问题。') })),
    data.frames.length ? h('div', { class: 'frames' }, data.frames.map(f => h('figure', {}, f.url ? h('img', { src: f.url, alt: msg`${f.time} 秒`, loading: 'lazy' }) : h('div', { class: 'shot-empty', text: f.error ?? '' }), h('figcaption', { class: 'small muted', text: f.time.toFixed(2) + msg(' 秒') })))) : null,
    last ? h('div', { class: 'why ' + (last.outcome === 'pass' ? '' : 'waiting_author') }, msg`上次审片：${OUTCOME[last.outcome][0]}（${SOURCE(last.reviewer)} · ${when(last.created)}）${last.reasons.length ? '。' + last.reasons.join('；') : ''}${last.note ? ' · ' + last.note : ''}`) : null,
    data.checklist ? h('form', { class: 'stack', onsubmit: async e => {
      e.preventDefault();
      const checks = Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, { conclusion: f.select.value, evidence: f.evidence.value }]));
      const machineOverrides = Object.fromEntries(Object.entries(overrides).filter(([, i]) => i.value.trim()).map(([id, i]) => [id, i.value.trim()]));
      await act(e.submitter, async () => {
        const res = await api(`/projects/${pid}/review`, { method: 'POST', body: { record: true, mediaId, checks, machineOverrides, method: 'playback' } });
        const [label] = OUTCOME[res.review.outcome];
        toast(label); dialog.close(); onDone?.();
        if (res.review.outcome === 'pending') showError(new Error(msg('证据不足，保持待审：') + res.review.reasons.join('；')));
      });
    } }, h('h3', { text: msg('五项结论') }), h('p', { class: 'muted small', text: msg('通过或不通过都要在证据里写本版素材的秒数，否则按未核验处理。审片结论不会自动采纳，采纳仍在素材面板里决定。') }),
      checklist,
      blockers.length ? h('div', { class: 'stack' }, h('b', { text: msg('阻断项的依据') }), blockers.map(f => {
        overrides[f.id] = h('input', { type: 'text', placeholder: msg`${f.id}：确属剧本要求时写明依据（不少于 10 个字），否则请退回` });
        return overrides[f.id];
      })) : null,
      h('div', { class: 'dialog-actions' }, h('button', { class: 'primary', text: msg('提交审片结论') }))) : h('div', {}, checklist)
  ].filter(Boolean));
}

async function localVoiceDialog(data, onDone) {
  const info = await api(`/projects/${S.project.projectId}/local-voices`).catch(() => null);
  if (!info?.available) return showError(new Error(msg('本机语音只在 macOS 上可用；请导入录音，或让 Agent 用所选配音工具生成')));
  const form = await formDialog(msg('本机配音（macOS 系统语音，不联网、不花钱）'), [
    { name: 'voice', label: msg('音色'), type: 'select', options: info.voices.map(v => [v.name, v.name]) },
    { name: 'text', label: msg('要读的内容（留空则读分镜里的台词）'), type: 'textarea' }], msg('生成配音'));
  if (!form) return;
  try {
    const res = await api(`/projects/${S.project.projectId}/voice`, { method: 'POST', body: { episode: data.address.episode, shot: data.address.shot, voice: form.voice, text: form.text || undefined, operationId: opId() } });
    toast(res.duplicate ? msg('同样的内容已生成过') : msg('已生成配音候选')); onDone?.();
  } catch (error) { showError(error); }
}

async function webMotionDialog(data, onDone) {
  const brief = S.shotMap?.get(data.address.shot) ?? S.shotMap?.get(data.seq);
  const defaultTitle = brief?.line || brief?.action || S.project?.title || msg`第 ${data.seq} 镜`;
  const form = await formDialog(msg`代码渲染镜头 · 第 ${data.seq} 镜（免费本机逐帧合成）`, [
    { name: 'template', label: msg('镜头模板'), type: 'select', value: 'title_card', options: [
      ['title_card', msg('片头 / 剧名卡（title_card）')],
      ['chapter_card', msg('章节 / 地点字幕卡（chapter_card）')],
      ['kinetic_title', msg('大字卡点标题（kinetic_title）')],
      ['feature_showcase', msg('产品界面推镜高亮（feature_showcase）')],
      ['metric_counter', msg('数据滚动对比卡（metric_counter）')],
      ['chat_bubble', msg('手机聊天气泡（chat_bubble）')],
      ['countdown', msg('倒计时（countdown）')],
      ['lower_third_callout', msg('角标 / 头衔弹层（lower_third_callout）')],
      ['custom_html', msg('自定义 HTML 动效（custom_html）')]
    ] },
    { name: 'theme', label: msg('视觉主题'), type: 'select', value: 'midnight', options: [
      ['midnight', msg('深夜冷蓝（midnight）')],
      ['amber_noir', msg('琥珀胶片（amber_noir）')],
      ['crimson_alert', msg('警报红（crimson_alert）')],
      ['clean_paper', msg('简约米白（clean_paper）')],
      ['apple_light', msg('极简浅白（apple_light）')],
      ['terminal_dark', msg('终端霓虹绿（terminal_dark）')]
    ] },
    { name: 'title', label: msg('主标题 / 手机顶部联系人'), value: String(defaultTitle).slice(0, 80) },
    { name: 'subtitle', label: msg('副标题 / 第二条消息'), value: '' },
    { name: 'badge', label: msg('顶部小标（feature_showcase / chapter_card 可用）'), value: '' },
    { name: 'beats', label: msg('节拍卡点秒数（可选，逗号分隔，如 0.2,1.0,1.8）'), value: '' },
    { name: 'duration', label: msg('时长（秒，1–30）'), type: 'number', value: String(brief?.duration || 3) },
    { name: 'engine', label: msg('渲染引擎'), type: 'select', value: 'auto', options: [
      ['auto', msg('自动（优先本机 Chrome 逐帧渲染，无 Chrome 回退内置）')],
      ['chrome', msg('Headless Chrome（逐帧 CSS/JS 动效 + 离线沙箱）')],
      ['builtin', msg('内置快速渲染（毫秒级回退）')]
    ] },
    { name: 'html', label: msg('自定义 HTML（仅 custom_html 填写，支持 __obRender(t) 或 CSS @keyframes）'), type: 'textarea', code: true, placeholder: '<!doctype html><html>...</html>' }
  ], msg('立即渲染'));
  if (!form) return;
  const beats = (form.beats || '').split(/[,，\s]+/).map(Number).filter(Number.isFinite);
  try {
    const res = await api(`/projects/${S.project.projectId}/media/web-motion`, {
      method: 'POST',
      body: {
        episode: data.address.episode,
        shot: data.address.shot,
        template: form.template,
        theme: form.theme,
        title: form.title,
        subtitle: form.subtitle,
        ...(form.badge?.trim() ? { badge: form.badge.trim(), kicker: form.badge.trim() } : {}),
        ...(beats.length ? { beats } : {}),
        duration: Number(form.duration) || 3,
        engine: form.engine,
        ...(form.template === 'custom_html' ? { html: form.html } : {}),
        operationId: opId()
      }
    });
    toast(res.duplicate ? msg('已有相同代码镜头') : (res.checkSheet ? msg`代码镜头已渲染（${res.engine}），已生成 3 帧自检图` : msg`代码镜头已渲染（${res.engine}）`));
    onDone?.();
  } catch (error) { showError(error); }
}

async function importLibraryDialog(data, use, onDone) {
  const wantKind = use === 'video' ? 'video' : (use === 'voice' || use === 'voice_sample') ? 'audio' : 'image';
  const lib = await api('/library').catch(e => { showError(e); return null; });
  if (!lib) return;
  const categories = libraryCategories(lib.categories);
  // Built-in audio is effects and music, never a voice, so it is left out of this picker.
  const matching = (lib.items ?? []).filter(it => it.kind === wantKind && it.available !== false && it.source !== 'builtin');
  if (!matching.length) {
    toast(msg`全局资源库中暂无可用的${wantKind === 'video' ? msg('视频') : wantKind === 'audio' ? msg('音频') : msg('图片')}，可前往侧栏「全局资源库」上传或挂载文件夹`);
    return;
  }
  const form = await formDialog(msg`从全局资源库导入 · ${USE_LABEL[use]}`, [
    { name: 'itemId', label: msg('选择资源'), type: 'select', options: matching.map(it => [it.id, `${it.name}（${categories[it.category] ?? it.category}${it.mountLabel ? ' · ' + it.mountLabel : ''}）`]) }
  ], msg('导入并采纳'));
  if (!form?.itemId) return;
  try {
    const res = await api(`/projects/${S.project.projectId}/media/from-library`, {
      method: 'POST',
      body: { ...data.address, use, itemId: form.itemId, operationId: opId() }
    });
    toast(res.duplicate ? msg('该资源已存在于当前槽位') : msg('已从全局资源库导入并采纳'));
    onDone?.();
  } catch (error) { showError(error); }
}

async function agentGenerateDialog(data, use, repairMediaId = null) {
  const pid = S.project.projectId;
  const prep = await api(`/projects/${pid}/media/prepare`, { method: 'POST', body: { ...data.address, use, ...(repairMediaId && { repairMediaId }) } });
  const routing = await api('/routing?projectId=' + encodeURIComponent(pid));
  const canSendDirect = Boolean(routing.cindyRunner?.available);
  const choices = routeOptions(prep.capability, routing).filter(o => o.value.method !== 'manual');
  const options = [['', msg`项目默认：${routeChain(prep.route) ?? routeProblem(prep.route) ?? msg('未配置')}`]].concat(choices.map(o => [o.key, msg('仅本次使用：') + o.label]));
  const where = data.address.shot != null ? msg`第 ${data.address.episode} 集第 ${data.seq} 镜（镜头编号 ${data.address.shot}）` : msg`设定「${data.address.asset}」`;
  const verb = repairMediaId ? msg('按批注局部返修') : msg('生成');
  const notePlaceholder = repairMediaId ? msg('可空；已自动带上本版退回意见与批注，如有额外要求可补充在这里') : msg('可空；补充要求将一并带给 Agent');
  const unavailableReason = routing.cindyRunner?.allowed === false
    ? msg`默认创作 Agent 为 ${routing.cindyRunner.host}`
    : (routing.cindyRunner?.sandboxSleeping
      ? msg('Cindy 插件沙箱已休眠，请在 Cindy 对话中发送一次“查看 OpenBacklot 状态”唤醒后重开此窗')
      : msg('Cindy 插件未连接续跑通道'));
  const runnerHint = canSendDirect
    ? msg('点击「直接发给 Agent」会立即启动 Cindy 会话生成并交回本页；也可点击「仅复制指令」手动发到其他会话。')
    : msg`当前「直接发给 Agent」暂不可用（${unavailableReason}），可先点击「复制给 Agent 的指令」粘贴到对应会话。`;
  const form = await formDialog(msg`让 Agent ${verb}${USE_LABEL[use]}`, [
    { name: 'model', label: msg('工具与模型'), type: 'select', options },
    { name: 'note', label: msg('补充要求（可空）'), type: 'textarea', placeholder: notePlaceholder },
    { type: 'static', text: msg`本镜提示词约 ${prep.request?.prompt?.length ?? 0} 字，参考素材 ${prep.request?.references?.length ?? 0} 个${prep.request?.repair?.visualNotes ? msg`（含 ${prep.request.repair.visualNotes} 张画面圈画批注图）` : ''}。${prep.budget ? msg`自主出片已用 ${prep.budget.used}/${prep.budget.limit + prep.budget.granted} 次。` : ''}${runnerHint}` }
  ], canSendDirect ? msg('直接发给 Agent') : msg('复制给 Agent 的指令'), {
    extraActions: [canSendDirect
      ? { label: msg('仅复制指令'), value: 'copy' }
      : { label: msg('直接发给 Agent'), value: 'send', disabled: true, title: unavailableReason }]
  });
  if (!form) return;
  const chosen = choices.find(o => o.key === form.model);
  const pickText = chosen ? msg`，这次仅本次使用「${chosen.label}」（prepare_generation 与 record_generation 的 override 传 ${JSON.stringify(chosen.value)}）` : '';
  const repairArg = repairMediaId ? msg`（带 repairMediaId="${repairMediaId}"）` : '';
  const text = `请为 OpenBacklot 作品《${S.project.title}》${where}${verb}${USE_LABEL[use]}${pickText}。先调用 prepare_generation${repairArg} 查看提示词和参考素材，再按 record_generation → 生成 → attach_media 交回。${form.note ? msg('补充要求：') + form.note : ''}`;
  if (canSendDirect && form._action !== 'copy') {
    await api(`/projects/${pid}/media/dispatch`, {
      method: 'POST',
      body: {
        ...data.address, use,
        ...(repairMediaId && { repairMediaId }),
        ...(chosen && { override: chosen.value }),
        ...(form.note.trim() && { note: form.note.trim() }),
        text
      }
    });
    S.refreshPanel?.();
    toast(msg('已直接发给 Cindy Agent，生成后会自动交回本页'));
    return;
  }
  if (await copyText(text)) toast(msg('已复制，请粘贴到 Agent 会话'));
  else await formDialog(msg('请手动复制指令'), [{ name: 'prompt', label: msg('当前环境未授予剪贴板权限，请手动复制以下内容到 Agent 会话'), type: 'textarea', value: text, readOnly: true }], null, { closeOnBackdrop: true });
}

export async function openMediaPanel({ title, load, focus = {}, onDone }) {
  const container = focus.container ?? null;
  const hideHeader = Boolean(focus.hideHeader && container);
  const onNavigateShot = typeof focus.onNavigateShot === 'function' ? focus.onNavigateShot : null;
  let data = await load();
  const useKeys = Object.keys(data.uses);
  const firstPendingUse = useKeys.find(u => (u !== 'first_frame' || data.shotOptions?.firstFrame) && pendingCandidates(data.uses[u]).length > 0);
  let use = focus.use && data.uses[focus.use]
    ? focus.use
    : firstPendingUse ?? (data.uses.video && !data.shotOptions?.firstFrame ? 'video' : useKeys.find(u => data.uses[u].versions.length) ?? useKeys[0]);
  let pick = { a: focus.a ?? focus.mediaId ?? null, b: focus.b ?? null, at: focus.at ?? null };
  let subTab = 'notes';
  const dialog = container ? null : h('dialog', { class: 'wide media-panel' });
  const body = h('div', { class: 'stack' + (container ? ' mp-embedded' : '') });
  if (container) container.replaceChildren(body);
  else dialog.append(body);
  let player = null;
  const reload = async () => { data = await load(); paint(); };

  const decideVersion = (m, verdict, extra = {}) => async e => act(e.currentTarget, async () => {
    await api(`/projects/${S.project.projectId}/media/${m.id}/decide`, { method: 'POST', body: { verdict, operationId: opId(), ...extra } });
    toast({
      approve: msg('已采纳'),
      reject: msg('已退回'),
      reopen: msg('已恢复为待审'),
      clear: use === 'voice' ? msg('已取消配音，将沿用视频原声') : msg('已取消采纳')
    }[verdict]);
    // A character's voice sample is the take most likely to be reused in another project.
    if (verdict === 'approve' && use === 'voice_sample') suggestSaveToLibrary({
      key: 'media:' + m.id,
      text: msg('已采纳。把这段音色样本收藏起来，其他作品也能直接用。'),
      body: { projectId: S.project.projectId, mediaId: m.id, category: 'voice',
        name: [S.project.title, data.address?.asset, USE_LABEL[use]].filter(Boolean).join('-'), tags: [S.project.title].filter(Boolean) }
    });
    await reload(); onDone?.();
  });

  const rejectChips = () => use === 'video' ? [msg('动作穿帮'), msg('画面闪烁'), msg('构图偏离'), msg('节奏偏慢')]
    : use === 'voice' || use === 'voice_sample' ? [msg('语气不自然'), msg('断句有误'), msg('音色偏差')]
    : [msg('人物走形'), msg('服装细节不符'), msg('光线或构图偏差')];

  const askReject = (m, extra = {}) => async e => {
    const btn = e.currentTarget;
    const form = await formDialog(msg('退回这一版'), [{ name: 'note', label: msg('退回原因（Agent 会读到）'), type: 'textarea', chips: rejectChips() }], msg('退回'));
    if (form) await decideVersion(m, 'reject', { note: form.note || null, ...extra })({ currentTarget: btn });
  };

  function quickActions(m, { compact = false } = {}) {
    const isLatest = data.uses[use].versions.at(-1)?.id === m.id;
    const hasNotes = (data.notes ?? []).some(n => n.media === m.id && !n.resolved);
    const canRepair = isLatest && ['image', 'video'].includes(m.kind) && ['candidate', 'rejected'].includes(m.state) && (m.state === 'rejected' || hasNotes);
    return [
      m.state === 'candidate' || m.state === 'superseded'
        ? h('button', { class: 'small primary', text: m.state === 'superseded' ? msg('恢复采纳') : msg('采纳'), onclick: decideVersion(m, 'approve', { expectedCurrent: data.uses[use].accepted }) })
        : null,
      m.state === 'accepted'
        ? h('button', { class: 'small', text: use === 'voice' ? (compact ? msg('取消配音') : msg('取消配音（改回原声）')) : msg('取消采纳'), onclick: decideVersion(m, 'clear', { expectedCurrent: data.uses[use].accepted }) })
        : null,
      m.state === 'candidate' || m.state === 'accepted'
        ? h('button', { class: 'small danger', text: msg('退回'), onclick: askReject(m, m.state === 'accepted' ? { expectedCurrent: data.uses[use].accepted } : {}) })
        : null,
      m.state === 'rejected' ? h('button', { class: 'small', text: msg('恢复待审'), onclick: decideVersion(m, 'reopen') }) : null,
      m.kind === 'video' ? h('button', { class: 'small', text: msg('审片'), onclick: () => reviewPanel(m.id, { title: msg`审片 · 第 ${m.number} 版`, onDone: reload }) }) : null,
      canRepair ? h('button', { class: 'small', text: compact ? msg('返修') : msg('按批注返修…'), onclick: e => act(e.currentTarget, () => agentGenerateDialog(data, use, m.id), msg('准备中…')) }) : null
    ].filter(Boolean);
  }

  function usageLabel(g) {
    const parts = [['agent','Agent'],['media',msg('媒体模型')]].filter(([key]) => g.tokenUsage?.[key] != null);
    return parts.length ? msg('单次回执 · ') + parts.map(([key,label]) => label + ' ' + g.tokenUsage[key].toLocaleString() + ' Token').join(' · ')
      : msg('本单无独立用量回执，整轮 Agent 用量见制作单。');
  }

  async function enterUsage(g) {
    const form = await formDialog(msg('补录本次生成的 Token'), [
      {name:'source', label:msg('用量来源'), type:'select', options:[['agent',msg('Agent 单次调用')], ['media',msg('媒体模型订单')]]},
      {name:'receiptId', label:msg('原调用编号（媒体订单填任务编号）'), required:true},
      {name:'total', label:msg('该回执的总 Token（含输入与输出）'), type:'number', required:true}
    ], msg('保存回执'));
    if (!form) return;
    const tokenReceipt = {source:form.source, receiptId:form.receiptId.trim(), totalTokens:Number(form.total)};
    await api(`/projects/${S.project.projectId}/generations/${g.id}/usage`, {method:'POST', body:{tokenReceipt, operationId:opId()}});
    await reload();
    toast(msg('已记录本次用量'));
  }

  function versionRow(m) {
    const activeSet = new Set(pendingCandidates(data.uses[use]).map(v => v.id));
    const isStaleCandidate = m.state === 'candidate' && !activeSet.has(m.id);
    const [label, tone] = isStaleCandidate ? [msg('旧候选'), ''] : (MEDIA_STATE[m.state] ?? [m.state, '']);
    const g = m.generation ? data.uses[use].generations.find(x => x.id === m.generation) : null;
    return h('div', { class: 'version-row' + (pick.a === m.id || pick.b === m.id ? ' picked' : '') },
      clickable(h('div', { class: 'row between' },
        h('div', { class: 'row' },
          h('b', { text: msg`第 ${m.number} 版` }),
          h('span', { class: 'badge ' + tone, text: label }),
          m.current === false ? h('span', { class: 'badge', title: msg('生成时的分镜与现在的不同'), text: msg('旧分镜') }) : null),
        h('span', { class: 'muted small', text: `${SOURCE(m.source === 'external' || m.source === 'local_repair' ? m.source : m.actor)} · ${when(m.created)}` })),
        () => { pick = { a: m.id, b: null, at: null }; paint(); }, msg('点击预览这一版'), { expands: false }),
      g ? h('div', { class: 'muted small', text: `${routeChain(g.route) ?? g.route?.server ?? g.route?.modelId ?? ''}${g.once ? msg('（仅本次）') : ''}${g.reportedModel ? ' · ' + g.reportedModel : ''}` }) : null,
      g && use === 'video' ? h('div', { class: 'muted small', text: usageLabel(g) }) : null,
      m.origin && m.source === 'external' ? h('div', { class: 'muted small', text: m.origin }) : null,
      m.decision?.note ? h('div', { class: 'small muted' }, msg('意见：') + m.decision.note, ' ', rememberFeedback(m.decision.note, m.kind === 'audio' ? 'voice' : m.kind, { kind: 'media', id: m.id })) : null,
      h('div', { class: 'row' },
        h('button', { class: 'small', text: pick.a === m.id && !pick.b ? msg('预览中') : msg('预览'), disabled: pick.a === m.id && !pick.b, onclick: () => { pick = { a: m.id, b: null, at: null }; paint(); } }),
        pick.a && pick.a !== m.id ? h('button', { class: 'small', text: pick.b === m.id ? msg('对照中') : msg('与 A 对照'), disabled: pick.b === m.id, onclick: () => { pick = { ...pick, b: m.id }; paint(); } }) : null,
        m.kind === 'video' && data.address.shot != null ? h('button', {
          class: 'small',
          text: msg('在 Studio 精剪'),
          onclick: () => {
            dialog?.close();
            go(`#/studio/drama/${encodeURIComponent(S.project.projectId)}/${data.address.episode}/${data.seq}?tool=edit&mediaId=${encodeURIComponent(m.id)}`);
          }
        }) : null,
        ...quickActions(m, { compact: true }),
        h('button', { class: 'small', text: msg('复制 @'), title: msg('复制精准引用标签到对话'), onclick: async () => {
          const at = pick.a === m.id ? player?.current?.() : null;
          const tag = formatContextMention({
            projectId: S.project.projectId,
            episode: data.address.episode,
            shotSeq: data.seq,
            shotId: data.address.shot,
            asset: data.address.asset,
            mediaId: m.id,
            versionNumber: m.number,
            at
          });
          if (await copyText(tag)) toast(msg('已复制引用：') + tag);
        } }),
        h('button', { class: 'small', text: msg('收藏到库'), onclick: async () => {
          const defaultCat = m.kind === 'audio' ? (use === 'voice_sample' ? 'voice' : 'sfx') : 'reference';
          const form = await formDialog(msg('收藏到全局资源库'), [
            { name: 'name', label: msg('资源名称'), value: `${S.project.title}-${USE_LABEL[use]}-v${m.number}`, required: true },
            { name: 'category', label: msg('分类'), type: 'select', value: defaultCat, options: [['sfx', msg('音效')], ['bgm', msg('配乐')], ['voice', msg('音色样本')], ['reference', msg('参考图/视频')], ['style', msg('画风基准')]] },
            { name: 'tags', label: msg('标签（逗号分隔，可空）'), value: S.project.title }
          ], msg('保存到全局库'));
          if (!form) return;
          try {
            const tags = form.tags.split(/[,，\s]+/).filter(Boolean);
            const res = await api('/library/items', { method: 'POST', body: { projectId: S.project.projectId, mediaId: m.id, name: form.name, category: form.category, tags } });
            toast(res.item?.duplicate ? msg('全局库已有相同资源') : msg('已收藏到全局资源库'));
          } catch (error) { showError(error); }
        } }),
        h('button', { class: 'small link', text: msg('文件位置'), onclick: () => api(`/projects/${S.project.projectId}/reveal`, { method: 'POST', body: { mediaId: m.id } }).catch(showError) })));
  }

  function notesBlock() {
    const shown = [pick.a, pick.b].filter(Boolean);
    const notes = (data.notes ?? []).filter(n => shown.includes(n.media));
    const which = id => id === pick.a ? (pick.b ? 'A' : '') : 'B';
    const start = h('input', { type: 'number', min: '0', step: '0.1', class: 'time-input', placeholder: msg('起') });
    const end = h('input', { type: 'number', min: '0', step: '0.1', class: 'time-input', placeholder: msg('止') });
    const text = h('input', { type: 'text', placeholder: msg('批注（例如：2.1 秒手部穿帮）') });
    const target = h('select', {}, shown.map(id => h('option', { value: id, text: id === pick.a ? (pick.b ? msg('A 版') : msg('这一版')) : msg('B 版') })));
    const sourceFor = id => id === pick.a ? player?.left : player?.right;
    return h('section', { class: 'stack' },
      notes.length ? h('ul', { class: 'notes' }, notes.map(n => {
        const t = n.start ?? n.at;
        const overlayUrl = n.hasOverlay ? `/api/projects/${encodeURIComponent(S.project.projectId)}/notes/${encodeURIComponent(n.id)}/overlay` : null;
        return h('li', { class: n.resolved ? 'muted' : '' },
          t != null ? h('button', { class: 'link small mono', text: `${which(n.media)} ${secs(t)}${n.end != null ? '–' + secs(n.end) : ''}`, onclick: () => { for (const p of player?.players ?? []) p.currentTime = t; } }) : null,
          ' ', n.text, h('span', { class: 'muted small', text: ` · ${SOURCE(n.actor)} ` }),
          rememberFeedback(n.text, ['voice', 'voice_sample'].includes(use) ? 'voice' : use === 'video' ? 'video' : 'image', { kind: 'note', id: n.id }),
          !n.resolved ? h('button', { class: 'link small', text: msg('已处理'), onclick: async () => { await api(`/projects/${S.project.projectId}/notes/${n.id}/resolve`, { method: 'POST', body: {} }); reload(); } }) : null,
          overlayUrl ? h('div', { class: 'note-overlay-wrap' },
            h('img', { src: overlayUrl, alt: msg('画面圈画批注'), class: 'note-overlay-thumb clickable', onclick: () => openLightbox(overlayUrl, n.text) })) : null);
      }))
        : h('p', { class: 'muted small', text: msg('暂无批注。可在下方输入时间码批注。') }),
      shown.length ? h('form', { class: 'row note-form', onsubmit: async e => {
        e.preventDefault();
        if (!text.value.trim()) return;
        await act(e.submitter, async () => {
          await api(`/projects/${S.project.projectId}/media/${target.value}/notes`, { method: 'POST', body: { start: start.value || null, end: end.value || null, text: text.value } });
          text.value = ''; await reload();
        });
      } }, shown.length > 1 ? target : null, start, h('button', { type: 'button', class: 'small', text: msg('取当前秒'), onclick: () => { const t = player?.current(); if (t != null) start.value = t.toFixed(1); } }), end, text,
        h('button', { class: 'small primary', text: msg('添加') })) : null);
  }

  function usableRangesBlock(m) {
    if (!m || m.kind !== 'video') return null;
    const ranges = m.usableRanges ?? [];
    const rStart = h('input', { type: 'number', min: '0', step: '0.1', class: 'time-input', placeholder: msg('起(秒)') });
    const rEnd = h('input', { type: 'number', min: '0', step: '0.1', class: 'time-input', placeholder: msg('止(秒)') });
    const rEvidence = h('input', { type: 'text', placeholder: msg('保留依据（例如：0–2.4秒人物转身自然、无穿帮）') });
    const saveRanges = async next => {
      await api(`/projects/${S.project.projectId}/media/${m.id}/usable-ranges`, { method: 'POST', body: { ranges: next } });
      await reload();
    };
    return h('section', { class: 'card flat stack' },
      h('div', { class: 'row between' },
        h('b', { class: 'small', text: msg('可用片段保留（防抽卡重拍）') }),
        h('span', { class: 'muted small', text: msg('标记这一版中已经拍好的秒数，返修与拼接时会保留这些段') })),
      ranges.length ? h('div', { class: 'row filter-bar' }, ranges.map((r, i) => h('span', { class: 'badge ok row' },
        h('button', { type: 'button', class: 'link small mono', text: `${r.start.toFixed(1)}–${r.end.toFixed(1)}s`, onclick: () => { for (const p of player?.players ?? []) p.currentTime = r.start; } }),
        ` ${r.evidence} `,
        h('button', { type: 'button', class: 'link small', title: msg('移除此段'), text: '×', onclick: () => saveRanges(ranges.filter((_, idx) => idx !== i)) }))))
        : h('p', { class: 'muted small', text: msg('暂无标记。播放到满意片段时可在此标定起止时间。') }),
      h('form', { class: 'row note-form', onsubmit: async e => {
        e.preventDefault();
        const s = Number(rStart.value), en = Number(rEnd.value);
        if (!Number.isFinite(s) || !Number.isFinite(en) || en <= s) return toast(msg('请填写正确的起止秒数'));
        if (!rEvidence.value.trim()) return toast(msg('请填写保留依据'));
        await act(e.submitter, async () => {
          await saveRanges([...ranges, { start: s, end: en, evidence: rEvidence.value.trim() }]);
          toast(msg('已标记可用片段'));
        });
      } },
      h('button', { type: 'button', class: 'small', text: msg('设为起点'), onclick: () => { const t = player?.current(); if (t != null) rStart.value = t.toFixed(1); } }),
      rStart,
      h('button', { type: 'button', class: 'small', text: msg('设为终点'), onclick: () => { const t = player?.current(); if (t != null) rEnd.value = t.toFixed(1); } }),
      rEnd,
      rEvidence,
      h('button', { class: 'small', text: msg('+ 保留这段') })));
  }

  function previzPanel() {
    const key = use === 'video' ? 'video' : 'still';
    const current = data.previz[key];
    const label = key === 'video' ? msg('白模参考片') : msg('构图草图 / 白模');
    const save = async extra => {
      if (key === 'still' && !extra.detach && !data.shotOptions?.previzStill) {
        await api('/shot-options', { method: 'POST', body: { projectId: S.project.projectId, name: 'previzStill', enabled: true } });
      }
      await api('/projects/' + S.project.projectId + '/media/attach', {
        method: 'POST',
        body: { ...data.address, use: 'previz_' + key, expectedPreviz: current?.mediaId ?? null, operationId: opId(), ...extra }
      });
      await reload();
    };
    return h('details', { open: true }, h('summary', { text: label + (current ? (current.current ? msg(' · 已挂载') : msg(' · 分镜已改')) : msg(' · 可选')) }),
      current ? mediaElement({ id: current.mediaId, kind: key === 'video' ? 'video' : 'image' }) : null,
      current ? h('p', { text: current.legend }) : null,
      h('div', { class: 'row' },
        data.address?.episode != null && data.seq != null ? h('button', {
          class: 'small primary',
          text: msg('在 Studio 打开 3D 舞台'),
          onclick: () => {
            dialog?.close();
            go(`#/studio/drama/${encodeURIComponent(S.project.projectId)}/${data.address.episode}/${data.seq}?tool=stage`);
          }
        }) : null,
        h('button', { class: 'small', text: current ? msg('更换') + label : msg('导入') + label, onclick: async e => {
          const form = await formDialog(label, [{ name: 'file', label: msg('本地文件（20 MB 以内）'), type: 'file', accept: key === 'video' ? 'video/mp4' : 'image/*' },
            { name: 'legend', label: msg('图例（10–600 字，注明人物、道具和地标）'), type: 'textarea', required: true, value: current?.legend || '' }], msg('挂载'));
          if (form?.file) await act(e.target, async () => save({ base64: await fileBase64(form.file), legend: form.legend }));
        } }),
        current ? h('button', { class: 'small', text: msg('取下'), onclick: e => act(e.target, () => save({ detach: true })) }) : null));
  }

  function paint() {
    const u = data.uses[use];
    const frameOff = use === 'first_frame' && !data.shotOptions?.firstFrame;
    const byId = id => u.versions.find(v => v.id === id);
    if (!byId(pick.a)) pick = { a: (acceptedOf(u) ?? latestOf(u))?.id ?? null, b: null, at: null };
    if (pick.b && !byId(pick.b)) pick.b = null;
    player = pick.a ? comparePlayers(byId(pick.a), pick.b ? byId(pick.b) : null, pick.at, {
      actionsOf: m => quickActions(m, { compact: true })
    }) : null;
    const budget = u.budget;
    const unknown = u.generations.filter(g => g.state === 'unknown');
    const staleReserved = u.generations.filter(g => g.state === 'reserved' && g.stale);
    const releaseReserved = g => async e => act(e.currentTarget, async () => {
      await api(`/projects/${S.project.projectId}/generations/${g.id}/settle`, { method: 'POST', body: { outcome: 'release' } });
      toast(msg('已释放预留并退回本次自主额度')); await reload(); onDone?.();
    });
    const shots = data.address.shot != null && S.media?.episode === data.address.episode ? (S.media.shots ?? []) : [];
    const idx = shots.findIndex(s => s.id === data.address.shot);
    const prevShot = idx > 0 ? shots[idx - 1] : null;
    const nextShot = idx >= 0 && idx + 1 < shots.length ? shots[idx + 1] : null;
    const jumpShot = target => {
      if (onNavigateShot) { onNavigateShot(target, { use }); return; }
      dialog?.close();
      shotPanel(data.address.episode, target.id, target.seq, { use });
    };

    const brief = data.address.shot != null ? (S.shotMap?.get(data.address.shot) ?? S.shotMap?.get(data.seq)) : null;
    const promptCopyRow = (label, text) => text ? h('div', { class: 'stack' },
      h('div', { class: 'row between' },
        h('b', { class: 'small', text: label }),
        h('button', { type: 'button', class: 'small', text: msg('复制'), onclick: async () => { if (await copyText(text)) toast(msg`已复制${label}`); } })),
      h('pre', { class: 'prompt-readonly small', text })) : null;
    const briefNode = brief ? h('details', { class: 'mp-shot-brief' },
      h('summary', { text: msg`本镜分镜与提示词：${[brief.scene, brief.framing ?? brief.shot_size, brief.camera ?? brief.movement, brief.duration ? brief.duration + 's' : ''].filter(Boolean).join(' · ') || msg('查看动作与提示词')} — ${String(brief.action ?? brief.description ?? '').slice(0, 56)}${String(brief.action ?? brief.description ?? '').length > 56 ? '…' : ''}` }),
      brief.action || brief.description ? h('p', { text: msg('动作：') + (brief.action ?? brief.description) }) : null,
      brief.lines?.length ? h('p', { class: 'muted', text: msg('台词：') + brief.lines.map(l => typeof l === 'string' ? l : `${l.speaker ?? l.character ?? ''}：${l.text ?? l.line ?? ''}`).join(' / ') }) : null,
      promptCopyRow(msg('首帧提示词'), brief.image_prompt),
      promptCopyRow(msg('视频提示词'), brief.video_prompt)) : null;

    const showWait = !frameOff && u.waiting && u.waiting.reason !== 'waiting_author';
    const pickedA = pick.a ? byId(pick.a) : null;
    const isVideo = pickedA?.kind === 'video';
    if (subTab === 'ranges' && !isVideo) subTab = 'notes';

    const shownIds = [pick.a, pick.b].filter(Boolean);
    const noteCount = (data.notes ?? []).filter(n => shownIds.includes(n.media)).length;
    const rangeCount = pickedA?.usableRanges?.length ?? 0;
    const previzKey = use === 'video' ? 'video' : 'still';
    const hasPreviz = Boolean(data.previz?.[previzKey]);

    const moreMenu = h('details', { class: 'ui-menu' },
      h('summary', { class: 'btn small', text: msg('更多 ▾') }),
      h('div', { class: 'ui-menu-panel', role: 'menu' },
        data.address.shot != null ? h('button', { role: 'menuitem', text: msg('登记外部编辑'), onclick: async e => { moreMenu.open = false; await act(e.currentTarget, async () => {
          const res = await api(`/projects/${S.project.projectId}/media/external`, { method: 'POST', body: { episode: data.address.episode, shot: data.address.shot } });
          toast(res.added.length ? msg`登记了 ${res.added.length} 个新文件` : msg('外部编辑里没有新文件')); await reload(); onDone?.();
        }); } }) : null,
        data.folder ? h('button', { role: 'menuitem', text: msg('打开镜头文件夹'), onclick: () => { moreMenu.open = false; api(`/projects/${S.project.projectId}/reveal`, { method: 'POST', body: {} }).catch(showError); } }) : null,
        h('button', { role: 'menuitem', text: msg('从全局资源库导入…'), onclick: () => { moreMenu.open = false; importLibraryDialog(data, use, async () => { await reload(); onDone?.(); }); } }),
        use === 'video' && data.address.shot != null ? h('button', { role: 'menuitem', text: msg('在视频 Studio 代码渲染镜头'), onclick: () => { moreMenu.open = false; dialog?.close(); go(`#/studio/drama/${encodeURIComponent(S.project.projectId)}/${data.address.episode}/${data.seq}`); } }) : null,
        use === 'voice' && data.address.shot != null ? h('button', { role: 'menuitem', text: msg('本机配音…'), onclick: () => { moreMenu.open = false; localVoiceDialog(data, async () => { await reload(); onDone?.(); }); } }) : null,
        budget ? h('div', { class: 'muted small', text: msg`自主出片 ${budget.used}/${budget.limit + budget.granted} 次` }) : null));

    const acceptedVoice = use === 'voice' ? acceptedOf(u) : null;
    const launchStageBtn = data.address?.episode != null && data.seq != null
      ? h('button', {
          class: 'small',
          text: use === 'voice' ? msg('在 Studio 试音配音') : msg('在视频 Studio 编辑'),
          onclick: () => {
            dialog?.close();
            const tool = use === 'voice' ? 'voice' : (use === 'video' && u.versions.length ? 'edit' : 'stage');
            const mParam = use === 'video' && pick.a ? `&mediaId=${encodeURIComponent(pick.a)}` : '';
            go(`#/studio/drama/${encodeURIComponent(S.project.projectId)}/${data.address.episode}/${data.seq}?tool=${tool}${mParam}`);
          }
        })
      : null;
    const actionBar = h('div', { class: 'row mp-actions' },
      !frameOff && h('button', { class: 'small' + (u.versions.length ? '' : ' primary'), onclick: e => act(e.currentTarget, () => agentGenerateDialog(data, use), msg('准备中…')) }, icon('spark'), msg('让 Agent 生成')),
      acceptedVoice ? h('button', { class: 'small', text: msg('取消配音（改回原声）'), onclick: decideVersion(acceptedVoice, 'clear', { expectedCurrent: acceptedVoice.id }) }) : null,
      launchStageBtn,
      h('button', { class: 'small', text: msg('导入文件'), onclick: async e => {
        const form = await formDialog(msg`导入${USE_LABEL[use]}`, [{ name: 'file', label: msg('文件（20 MB 以内；更大的文件请放进“外部编辑/”文件夹）'), type: 'file', accept: use === 'video' ? 'video/*' : use === 'first_frame' || use === 'portrait' || use === 'sheet' ? 'image/*' : 'audio/*' }], msg('导入并采纳'));
        if (!form?.file) return;
        await act(e.target, async () => {
          const res = await api(`/projects/${S.project.projectId}/media/attach`, { method: 'POST', body: { ...data.address, use, base64: await fileBase64(form.file), filename: form.file.name, operationId: opId() } });
          toast(res.duplicate ? msg('内容相同，已有这一版') : res.autoApproved ? msg('已导入并采纳') : msg('已导入为候选')); await reload(); onDone?.();
        });
      } }),
      budget && budget.remaining <= 0 ? h('button', { class: 'small primary', text: msg('追加 1 次'), onclick: async e => act(e.target, async () => {
        await api(`/projects/${S.project.projectId}/media/grant`, { method: 'POST', body: { episode: data.address.episode, shot: data.address.shot, extra: 1 } }); await reload();
      }) }) : null,
      moreMenu);

    const voiceAuditionBar = use === 'voice_sample' && data.address?.asset ? (() => {
      const presetSel = h('select', { class: 'small' },
        [['ceo_baritone', msg('沉稳霸总 / 冷峻男主')], ['aloof_heroine', msg('清冷御姐 / 决绝女主')], ['passionate_youth', msg('热血少年 / 剑客')], ['sweet_girl', msg('灵动少女 / 甜妹')], ['gentle_scholar', msg('古风温润公子')], ['stern_elder', msg('威严长者 / 家主')], ['villain_cold', msg('阴冷反派')], ['narrator_epic', msg('电影感旁白')]]
          .map(([id, label]) => h('option', { value: id, text: msg`角色声线预设：${label}` })));
      const lineIn = h('input', { type: 'text', class: 'small', placeholder: msg('试音台词（留空用预设戏剧台词）') });
      const previewAudio = h('audio', { controls: true, hidden: true });
      return h('div', { class: 'stack stage-review-banner' },
        h('div', { class: 'row between' },
          h('b', { class: 'small', text: msg`角色试音台 · ${data.address.asset}` }),
          h('div', { class: 'row' },
            h('button', { type: 'button', class: 'small', text: msg('试听声线'), onclick: async e => act(e.currentTarget, async () => {
              const res = await api(`/projects/${S.project.projectId}/assets/${encodeURIComponent(data.address.asset)}/voice-audition`, {
                method: 'POST',
                body: { presetId: presetSel.value, sampleText: lineIn.value.trim(), bindToCast: false, attachAsSample: false }
              });
              previewAudio.src = res.dataUrl;
              previewAudio.hidden = false;
              previewAudio.play().catch(() => {});
              toast(msg`试听「${data.address.asset}」· ${res.voice}，角色绑定未改变`);
            }) }),
            h('button', { type: 'button', class: 'small primary', text: msg('绑定声线并保存样本'), onclick: async e => act(e.currentTarget, async () => {
              await api(`/projects/${S.project.projectId}/assets/${encodeURIComponent(data.address.asset)}/voice-audition`, {
                method: 'POST',
                body: { presetId: presetSel.value, sampleText: lineIn.value.trim(), bindToCast: true, attachAsSample: true }
              });
              toast(msg`已为「${data.address.asset}」生成声音样本候选`);
              await reload();
            }) }))),
        h('div', { class: 'row' }, presetSel, lineIn),
        previewAudio);
    })() : null;

    const extraPanel = h('div', { class: 'stack' },
      data.previz && (use === 'video' || use === 'first_frame') ? previzPanel() : null,
      u.generations.length ? h('details', { open: u.generations.some(g => g.state === 'unknown' || g.stale) },
        h('summary', { class: 'small', text: msg`生成记录（${u.generations.length}）` }),
        h('ul', { class: 'small' }, u.generations.map(g => h('li', {},
          h('span', { class: 'badge ' + (g.stale ? 'bad' : (GEN_STATE[g.state]?.[1] ?? '')), text: g.stale ? msg('预留超时') : (GEN_STATE[g.state]?.[0] ?? g.state) }),
          ` ${when(g.created)} · ${routeChain(g.route) ?? g.route?.server ?? ''}${g.once ? msg('（仅本次）') : ''}${g.jobId ? ' · ' + g.jobId : ''}${g.reason ? ' · ' + g.reason : ''}${g.autonomous ? '' : msg(' · 用户指定')}`,
          use === 'video' ? h('div', { class:'row' }, h('span', {text:usageLabel(g)}),
            h('button', {class:'small link', text:msg('补录回执'), onclick:e => act(e.currentTarget, () => enterUsage(g))})) : null,
          g.state === 'reserved' && !g.jobId ? h('button', { class: 'link small', text: msg(' 释放预留'), onclick: releaseReserved(g) }) : null))))
        : h('p', { class: 'muted small', text: msg('暂无生成记录。') }));

    const subTabDefs = [
      ['notes', msg`批注（${noteCount}）`],
      ...(isVideo ? [['ranges', msg`可用片段（${rangeCount}）`]] : []),
      ['extra', msg`白模与记录${hasPreviz ? msg(' · 已挂') : ''}`]
    ];
    const subPanelContent = subTab === 'notes'
      ? (pick.a ? notesBlock() : h('p', { class: 'muted small', text: msg('生成或导入素材后，可在此添加时间码批注。') }))
      : subTab === 'ranges' ? usableRangesBlock(pickedA) : extraPanel;

    const sideCol = h('div', { class: 'mp-side-col' },
      voiceAuditionBar,
      actionBar,
      unknown.length ? h('div', { class: 'card flat stack' }, h('b', { text: msg('结果待核对') }), unknown.map(g => h('div', { class: 'row small' },
        msg`任务 ${g.jobId ?? msg('（未登记编号）')} · ${routeChain(g.route) ?? ''} · ${when(g.updated)}`,
        h('button', { class: 'small', text: msg('标为失败'), onclick: async e => act(e.target, async () => {
          await api(`/projects/${S.project.projectId}/generations/${g.id}/settle`, { method: 'POST', body: { outcome: 'failed' } }); await reload(); onDone?.();
        }) })))) : null,
      staleReserved.length ? h('div', { class: 'card flat stack' }, h('b', { text: msg('预留未提交（超时）') }), staleReserved.map(g => h('div', { class: 'row small' },
        msg`预留于 ${when(g.created)} · ${routeChain(g.route) ?? g.route?.server ?? ''}`,
        h('button', { class: 'small primary', text: msg('释放并退额度'), onclick: releaseReserved(g) })))) : null,
      h('section', { class: 'stack' },
        h('div', { class: 'row between' }, h('h3', { text: msg`版本（${u.versions.length}）` }),
          budget ? h('span', { class: 'muted small', text: msg`自主 ${budget.used}/${budget.limit + budget.granted}` }) : null),
        u.versions.length ? h('div', { class: 'mp-versions' }, [...u.versions].reverse().map(versionRow)) : h('p', { class: 'muted small', text: msg('还没有版本。') })),
      h('section', { class: 'stack' },
        h('div', { class: 'mp-subtabs', role: 'tablist' }, subTabDefs.map(([k, lbl]) => h('button', {
          type: 'button', role: 'tab', class: 'small chip', 'aria-selected': String(subTab === k), text: lbl,
          onclick: () => { subTab = k; paint(); }
        }))),
        subPanelContent));

    const stageCol = h('div', { class: 'mp-stage-col' },
      player ? player.node : h('div', { class: 'empty mp-placeholder' }, icon(isVideo ? 'final' : use.startsWith('voice') ? 'volume' : 'assets'),
        h('b', { text: frameOff ? msg('首帧图已关闭') : msg`还没有${USE_LABEL[use]}` }),
        h('p', { text: frameOff ? msg('可在项目设置的「镜头制作」中开启。') : msg('可以导入文件，或让 Agent 生成。') })));

    const activePending = pendingCandidates(u);
    const newestPending = activePending.at(-1) ?? null;
    const acc = acceptedOf(u);
    const pendingBanner = newestPending && !activePending.some(v => v.id === pick.a)
      ? h('div', { class: 'why waiting_author row between' },
          h('span', { text: msg`有 ${activePending.length} 版待审核的新候选（最新第 ${newestPending.number} 版）` }),
          h('button', { type: 'button', class: 'small primary', text: acc ? msg`对照已采纳版看第 ${newestPending.number} 版` : msg`查看第 ${newestPending.number} 版`, onclick: () => {
            pick = { a: newestPending.id, b: acc?.id ?? null, at: null }; paint();
          } }))
      : null;

    body.replaceChildren(...[
      !hideHeader ? h('div', { class: 'row between' }, h('h2', { text: title }),
        h('div', { class: 'row' },
          prevShot ? h('button', { class: 'small', text: msg`← 第 ${prevShot.seq} 镜`, onclick: () => jumpShot(prevShot) }) : null,
          nextShot ? h('button', { class: 'small', text: msg`第 ${nextShot.seq} 镜 →`, onclick: () => jumpShot(nextShot) }) : null,
          dialog ? h('button', { text: msg('关闭'), onclick: () => dialog.close() }) : null)) : null,
      h('nav', { class: 'tabs', role: 'tablist' }, Object.keys(data.uses).map(k => {
        const cnt = pendingCandidates(data.uses[k]).length;
        return h('button', {
          type: 'button', role: 'tab', 'aria-selected': String(k === use), 'aria-current': k === use ? 'page' : null,
          text: `${USE_LABEL[k]}（${data.uses[k].versions.length}${cnt ? msg` · ${cnt}待审` : ''}）`,
          onclick: () => { use = k; pick = { a: null, b: null, at: null }; paint(); }
        });
      })),
      briefNode,
      pendingBanner,
      showWait ? h('div', { class: 'why ' + u.waiting.reason, text: u.waiting.message + (u.waiting.nextStep ? '。' + u.waiting.nextStep : '') }) : null,
      h('div', { class: 'mp-layout' }, stageCol, sideCol)
    ].filter(Boolean));
  }
  paint();
  const destroy = () => {
    if ((dialog && S.panel?.dialog === dialog) || (container && S.panel?.container === container)) S.panel = null;
  };
  if (dialog) {
    dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => { destroy(); dialog.remove(); });
    document.body.append(dialog); dialog.showModal();
  }
  const safeReload = async () => {
    if (container && !container.isConnected) { destroy(); return false; }
    const hostEl = dialog ?? container;
    const active = hostEl?.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
    if (active) return false;
    await reload();
    return true;
  };
  S.panel = {
    dialog,
    container,
    address: data.address,
    reload: safeReload,
    destroy,
    select: next => { if (next.use && data.uses[next.use]) use = next.use; pick = { a: next.a ?? next.mediaId ?? null, b: next.b ?? null, at: next.at ?? null }; paint(); return { use, ...pick }; }
  };
  return S.panel;
}

export const shotPanel = (episode, shotId, seq, focus = {}) => openMediaPanel({
  title: msg`第 ${episode} 集 · 第 ${seq} 镜 · 素材`, focus, onDone: () => S.render?.({ quiet: true }),
  load: async () => {
    const m = await api(`/projects/${S.project.projectId}/media/episodes/${episode}/shots/${encodeURIComponent(shotId)}`);
    return { uses: m.uses, notes: m.notes, folder: m.folder, seq: m.seq, previz: m.previz, shotOptions: m.shotOptions, address: { episode, shot: m.id } };
  }
});

export const assetPanel = (name, focus = {}) => openMediaPanel({
  title: msg`设定「${name}」· 素材`, focus, onDone: () => S.render?.({ quiet: true }),
  load: async () => {
    const all = await api(`/projects/${S.project.projectId}/media/assets`);
    const a = all.assets.find(x => x.name === name);
    const ids = Object.values(a?.uses ?? {}).flatMap(u => u.versions.map(v => v.id));
    const notes = ids.length ? (await Promise.all(ids.map(id => api(`/projects/${S.project.projectId}/media/${id}/notes`)))).flatMap(x => x.notes) : [];
    return { uses: a?.uses ?? {}, notes, address: { asset: name } };
  }
});
