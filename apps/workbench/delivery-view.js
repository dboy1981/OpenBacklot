import { openCraftTrials } from './craft-trials.js';
import { msg } from './i18n.js';
// Delivery composition view (focused on preview, review, QC, delivery, and 1-click Video Studio handoff)
// and single-version result card view.
import {
  S, h, api, opId, when, toast, act, formDialog, heading, moreMenu, showError, go,
  STATE, MEDIA_STATE, OUTCOME, RENDER_STATE, MODE_NAME, mediaUrl, icon
} from './dom.js';
import { mediaElement, reviewPanel } from './media-panel.js';
import { rememberFeedback } from './settings-view.js';
import { renderDirectorDashboard } from './director-view.js';
import { createPublishSection } from './publish-panel.js';

export async function finalTab(r) {
  const pid = S.project.projectId;
  const [d, tools] = await Promise.all([
    api(`/projects/${pid}/delivery/${r.episode}`).catch(e => ({ error: e })),
    api(`/projects/${pid}/media-tools`).catch(() => null)
  ]);
  if (d.error) return h('div', { class: 'stack' }, heading(msg`成片 · 第 ${r.episode} 集`), h('div', { class: 'empty', text: d.error.message }));

  const compose = (mode, extra = {}) => async e => act(e.currentTarget, async () => {
    const res = await api(`/projects/${pid}/delivery/${r.episode}`, { method: 'POST', body: { mode, ...extra } });
    toast(res.message); S.render?.({ quiet: true });
  }, msg('提交中…'));

  const handoffToStudio = ({ scope = 'final', mediaId = null } = {}) => async e => act(e.currentTarget, async () => {
    const res = await api(`/projects/${pid}/delivery/${r.episode}/handoff-studio`, {
      method: 'POST',
      body: { scope, ...(mediaId ? { mediaId } : {}) }
    });
    toast(msg`已导入 ${res.importedCount} 份素材到视频 Studio`);
    go(res.url || ('#/studio/' + encodeURIComponent(res.projectId)));
  }, msg('正在送入 Studio…'));

  const running = d.renders.filter(x => x.state === 'running');
  const renderRow = x => {
    const [label, tone] = RENDER_STATE[x.state] ?? [x.state, ''];
    const p = x.progress;
    return h('div', { class: 'render-row' }, h('div', { class: 'row' }, h('b', { text: MODE_NAME[x.mode] }), h('span', { class: 'badge ' + tone, text: label }),
      h('span', { class: 'muted small', text: msg`${when(x.created)} · ${x.shots} 镜` }),
      x.state === 'running' ? h('span', { class: 'small', text: msg`进行到：${x.stepLabel}${p ? msg`（${p.done}/${p.total} 镜${p.reused ? msg('，沿用 ') + p.reused : ''}）` : ''}` }) : null,
      x.state === 'done' && p?.reused ? h('span', { class: 'muted small', text: msg`沿用 ${p.reused} 镜中间片段` }) : null,
      x.state === 'running' ? h('button', { class: 'small', text: msg('中断'), onclick: async e => act(e.target, async () => { await api(`/projects/${pid}/renders/${x.id}/cancel`, { method: 'POST', body: {} }); S.render?.({ quiet: true }); }) }) : null),
      x.error ? h('div', { class: 'why ' + (x.state === 'interrupted' ? 'waiting_author' : 'waiting_config'), text: msg`停在“${x.error.stepLabel ?? x.stepLabel}”：${x.error.message}${x.state !== 'done' ? msg('。重新合成会接着已完成的镜头继续，不会重复生成版本。') : ''}` }) : null);
  };
  const renderSection = list => {
    if (!list.length) return null;
    const active = list.filter(x => x.state === 'running');
    const history = list.filter(x => x.state !== 'running');
    return h('section', { class: 'stack', id: 'renders-section' },
      active.map(renderRow),
      history.length ? h('details', { class: 'render-history', 'data-keep': 'render-history',
        open: ['interrupted', 'failed'].includes(history[0].state) || document.querySelector('#renders-section .render-history')?.open },
        h('summary', {}, icon('chevron'), msg('合成记录'), h('span', { class: 'small muted', text: history.length })),
        h('div', { class: 'stack' }, history.map(renderRow))) : null);
  };

  clearTimeout(finalTab.timer);
  if (running.length) {
    const schedulePoll = () => {
      finalTab.timer = setTimeout(async () => {
        if (!location.hash.includes('/final') || S.project?.projectId !== pid) return;
        const box = document.getElementById('renders-section');
        if (!box || document.hidden || document.querySelector('dialog[open]')) { schedulePoll(); return; }
        try {
          const next = await api(`/projects/${pid}/delivery/${r.episode}`);
          const nextRunning = next.renders.filter(x => x.state === 'running');
          if (!nextRunning.length) { S.render?.({ quiet: true }); return; }
          box.replaceWith(renderSection(next.renders));
        } catch {}
        schedulePoll();
      }, 1500);
    };
    schedulePoll();
  }

  const CHECK_LABEL = { visual: msg('画面'), action: msg('动作'), continuity: msg('连贯'), pacing: msg('节奏'), sound: msg('声音') };
  const QC_VERDICT = { pass: [msg('母版合格'), 'ok'], fail: [msg('质检不符'), 'bad'], unknown: [msg('待复核'), 'warn'], waived: [msg('已豁免'), 'info'], na: [msg('不适用'), ''] };

  const verifyMasterVersion = async (mode, v) => {
    const profiles = (d.deliveryProfiles ?? []).map(p => [p.id, `${p.label}（${p.targetLufs} LUFS）`]);
    const defaultProfile = v.qcReceipt?.profileId || v.inputs?.channelProfile || (mode === 'final' ? 'cn-microdrama-vertical' : 'preview-internal');
    const form = await formDialog(msg`母版质检 · ${MODE_NAME[mode]}第 ${v.number} 版`, [
      {
        name: 'channelProfile', label: msg('目标渠道规格'), type: 'select', value: defaultProfile, options: profiles.length ? profiles : [
          ['cn-microdrama-vertical', msg('国内竖屏微短剧（-14 LUFS）')],
          ['youtube-1080p', msg('YouTube / 通用横屏（-14 LUFS）')],
          ['preview-internal', msg('内部样片预览（-16 LUFS）')]
        ]
      },
      { name: 'force', label: msg('强制重新测量（留空复用已有检测）'), placeholder: msg('填 yes 强制重测') }
    ], msg('执行实测质检'));
    if (!form) return;
    try {
      const res = await api(`/projects/${pid}/delivery/${r.episode}/verify`, {
        method: 'POST',
        body: { mode, mediaId: v.id, channelProfile: form.channelProfile, force: /^y(es)?|true|1$/i.test(String(form.force || '').trim()) }
      });
      const rec = res.receipt;
      toast(msg`母版质检完成：${QC_VERDICT[rec?.verdict]?.[0] ?? rec?.verdict}（${rec?.profile?.label ?? form.channelProfile}）`);
      S.render?.({ quiet: true });
    } catch (error) { showError(error); }
  };

  const renderQcBlock = qc => {
    const rep = qc?.report;
    if (!rep) return null;
    const [vLabel, vTone] = QC_VERDICT[rep.verdict] ?? [rep.verdict, ''];
    const failedItems = (rep.items ?? []).filter(i => i.verdict === 'fail');
    const lufs = rep.loudness && !rep.loudness.silent ? `${rep.loudness.integratedLufs} LUFS / TP ${rep.loudness.truePeakDbtp ?? '?'} dBTP` : null;
    return h('details', { class: 'qc-receipt', ...(failedItems.length ? { open: true } : {}) },
      h('summary', { class: 'row small' },
        h('span', { class: 'badge ' + vTone, text: vLabel }),
        h('b', { text: rep.profile?.label ?? qc.profileId }),
        lufs ? h('span', { class: 'muted mono', text: lufs }) : null,
        h('span', { class: 'muted', text: msg`通过 ${rep.summary?.passed ?? 0} · 不符 ${rep.summary?.failed ?? 0}` })),
      h('table', { class: 'small timeline' },
        h('thead', {}, h('tr', {}, [msg('检查项'), msg('渠道要求'), msg('文件实测'), msg('结论')].map(t => h('th', { text: t })))),
        h('tbody', {}, (rep.items ?? []).map(item => {
          const [iLabel, iTone] = QC_VERDICT[item.verdict] ?? [item.verdict, ''];
          return h('tr', {},
            h('td', { text: `${item.ruleId} ${item.label}` }),
            h('td', { text: item.requirement }),
            h('td', {}, h('div', { text: item.observed }), item.repairHint ? h('div', { class: 'muted', text: msg('建议：') + item.repairHint }) : null),
            h('td', {}, h('span', { class: 'badge ' + iTone, text: iLabel })));
        }))));
  };

  const versionCard = (mode, slot, v) => {
    const [label, tone] = MEDIA_STATE[v.state] ?? [v.state, ''];
    const review = v.reviews?.at(-1);
    const pendingItems = review?.outcome === 'pending'
      ? Object.entries(review.checks ?? {}).filter(([, c]) => c?.conclusion === 'unverified').map(([k]) => CHECK_LABEL[k] ?? k)
      : [];
    const reviewLabel = review
      ? (review.outcome === 'pending' && pendingItems.length ? msg`${pendingItems.join('、')}未核验` : OUTCOME[review.outcome][0])
      : null;
    const timeline = v.inputs?.timeline ?? [];
    const hasCandidate = timeline.some(s => s.take?.candidate);
    const emptyPreview = mode === 'preview' && timeline.length > 0 && !v.inputs?.animatic?.slateShots &&
      timeline.every(s => s.take?.kind === 'color');
    const qcBadge = v.qcReceipt?.verdict ? QC_VERDICT[v.qcReceipt.verdict] : null;
    return h('article', { class: 'card delivery' },
      h('div', { class: 'delivery-player' }, mediaElement(v)),
      h('div', { class: 'stack delivery-info' },
        h('div', { class: 'row' }, h('b', { text: msg`${MODE_NAME[mode]} 第 ${v.number} 版` }), h('span', { class: 'badge ' + tone, text: label }),
          hasCandidate ? h('span', { class: 'badge warn', text: msg('含未采纳的候选视频') }) : null,
          emptyPreview ? h('span', { class: 'badge warn', text: msg('旧预览仅有灰色占位，请重新合成') }) : null,
          v.upToDate === false ? h('span', { class: 'badge warn', title: msg('之后有镜头或音轨换了版本'), text: msg('素材已更新') }) : null,
          qcBadge ? h('span', { class: 'badge ' + qcBadge[1], title: msg`渠道规格：${v.qcReceipt.profileId}`, text: qcBadge[0] }) : null,
          review ? h('button', {
            type: 'button',
            class: 'badge ' + (review.outcome === 'pending' && v.state === 'accepted' ? 'info' : OUTCOME[review.outcome][1]),
            title: (review.note ? review.note + ' · ' : '') + msg('点击打开五项审片明细'),
            onclick: () => reviewPanel(v.id, { title: msg`审片 · ${MODE_NAME[mode]}第 ${v.number} 版`, onDone: () => S.render?.({ quiet: true }) }),
            text: reviewLabel
          }) : null,
          h('span', { class: 'muted small', text: msg`${(v.inputs?.duration ?? 0).toFixed(1)} 秒 · ${when(v.created)}` })),
        h('div', { class: 'muted small mono delivery-path', title: v.file, text: v.file }),
        review?.note ? h('p', { class: 'muted small', text: msg`审片说明：${review.note}` }) : null,
        v.decision?.note ? h('div', {}, v.decision.note, ' ', rememberFeedback(v.decision.note, 'video', { kind: 'media', id: v.id })) : null,
        renderQcBlock(v.qcReceipt),
        h('details', { class: 'small' },
          h('summary', { class: 'clickable muted', text: msg`成片镜头清单（${timeline.length} 镜）` }),
          h('table', { class: 'small timeline' }, h('thead', {}, h('tr', {}, [msg('镜'), msg('时间'), msg('画面'), msg('声音')].map(t => h('th', { text: t })))),
            h('tbody', {}, timeline.map(s => h('tr', {}, h('td', { text: '#' + s.seq }), h('td', { text: `${s.start.toFixed(1)}–${s.end.toFixed(1)}s` }),
              h('td', { text: s.take.kind === 'video' ? msg`${s.take.candidate ? msg('候选视频') : msg('视频')}第 ${s.take.number} 版` : s.take.kind === 'image' ? msg`首帧第 ${s.take.number} 版（占位）` : v.inputs?.animatic?.slateShots ? msg('分镜场记卡') : msg('灰色占位') }),
              h('td', { text: s.voice ? msg`配音第 ${s.voice.number} 版` : s.silent ? msg('静音（无音轨）') : msg('原声') })))))),
        h('div', { class: 'row delivery-actions' },
          v.state === 'candidate' || v.state === 'superseded' ? h('button', {
            class: 'small primary', text: mode === 'final' ? msg('采纳为交付版') : msg('采纳'),
            onclick: async e => act(e.target, async () => {
              await api(`/projects/${pid}/media/${v.id}/decide`, { method: 'POST', body: { verdict: 'approve', operationId: opId(), expectedCurrent: slot.accepted } }); toast(msg('已采纳')); S.render?.({ quiet: true });
            })
          }) : null,
          v.state === 'candidate' ? h('button', {
            class: 'small danger', text: msg('退回'),
            onclick: async e => {
              const form = await formDialog(msg('退回这一版'), [{ name: 'note', label: msg('退回原因'), type: 'textarea' }], msg('退回'));
              if (form) act(e.target, async () => { await api(`/projects/${pid}/media/${v.id}/decide`, { method: 'POST', body: { verdict: 'reject', note: form.note || null, operationId: opId() } }); S.render?.({ quiet: true }); });
            }
          }) : null,
          h('button', { class: 'small', text: msg('审片'), onclick: () => reviewPanel(v.id, { title: msg`审片 · ${MODE_NAME[mode]}第 ${v.number} 版`, onDone: () => S.render?.({ quiet: true }) }) }),
          h('a', { class: 'btn small', href: mediaUrl(v.id), download: v.file.split('/').pop() }, icon('export'), msg('下载视频')),
          moreMenu([
            h('button', { text: msg('母版质检…'), onclick: () => verifyMasterVersion(mode, v) }),
            h('button', { text: msg('另存为独立自由剪辑副本'), onclick: handoffToStudio({ scope: 'final', mediaId: v.id }) }),
            v.srt ? h('a', { role: 'menuitem', href: `/api/projects/${pid}/media/${v.id}/srt`, download: v.file.split('/').pop().replace(/\.mp4$/, '.srt'), text: msg('下载字幕（SRT）') }) : null,
            h('button', { text: msg('在文件夹中显示'), onclick: () => api(`/projects/${pid}/reveal`, { method: 'POST', body: { mediaId: v.id } }).catch(showError) })
          ], msg('更多交付操作')))));
  };

  const nleUrl = (fmt, mode = d.delivered ? 'final' : 'preview') =>
    `/api/projects/${encodeURIComponent(pid)}/delivery/${r.episode}/nle?format=${encodeURIComponent(fmt)}&mode=${encodeURIComponent(mode)}`;

  const animaticButton = () => h('button', {
    type: 'button', title: msg('🎞 0 费用动态故事板 · 用分镜和本机临时配音预看节奏'),
    onclick: compose('preview', { animatic: true, animaticMotion: true, animaticSlate: true, scratchVoice: true })
  }, icon('board'), msg('动态故事板'));
  const moreExportMenu = moreMenu([
    animaticButton(),
    h('button', { text: msg('另存本集素材为独立自由剪辑副本'), onclick: handoffToStudio({ scope: 'shots' }) }),
    h('a', { role: 'menuitem', href: nleUrl('fcpxml'), download: '', text: msg('导出 Final Cut Pro / 达芬奇 (.fcpxml)') }),
    h('a', { role: 'menuitem', href: nleUrl('otio'), download: '', text: msg('导出 OpenTimelineIO (.otio)') }),
    h('a', { role: 'menuitem', href: nleUrl('jianying'), download: '', text: msg('导出剪映草稿工程 (.zip)') })
  ], msg('更多精剪与导出'));

  // Lightweight notice only if a legacy cutPlan is still active on this episode
  const legacyCutNote = d.cutPlan ? h('div', { class: 'card flat row between' },
    h('span', { class: 'small muted', text: msg('本集当前沿用了历史剪辑覆盖方案；如需进一步精剪与调速，建议使用独立「视频 Studio」。') }),
    h('button', {
      class: 'small', text: msg('恢复默认分镜顺序'),
      onclick: async e => act(e.currentTarget, async () => {
        if (!confirm(msg('清除本集的旧剪辑覆盖并恢复分镜默认顺序？原始素材会保留。'))) return;
        const res = await api(`/projects/${pid}/delivery/${r.episode}/cut-plan`, { method: 'POST', body: { clear: true } });
        toast(res.message || msg('已恢复默认分镜顺序'));
        S.render?.({ quiet: true });
      })
    })) : null;

  const tl = d.shotTrafficLight ?? null;
  const degradedList = Array.isArray(d.degradedShots) ? d.degradedShots : (tl?.degradedShots ?? []);
  const localizeTrafficReason = item => {
    const raw = item?.reason || '';
    const known = {
      '分镜已更新，建议确认是否重拍': () => msg('分镜已更新，建议确认是否重拍'),
      '审片有待复核项': () => msg('审片有待复核项'),
      '审片未通过，建议复核或重拍': () => msg('审片未通过，建议复核或重拍'),
      '已有候选待确认': () => msg('已有候选待确认'),
      '待重新拍摄': () => msg('待重新拍摄'),
      '结果待核对': () => msg('结果待核对'),
      '生成失败待处理': () => msg('生成失败待处理'),
      '尚未出片': () => msg('尚未出片')
    };
    if (Object.hasOwn(known, raw)) return known[raw]();
    if (item?.degraded && item.number != null) {
      return item.failedItems?.length
        ? msg`超限择优兜底（第 ${item.number} 版，未通过：${item.failedItems.join('、')}）`
        : msg`超限择优兜底（第 ${item.number} 版）`;
    }
    return raw;
  };
  const trafficSummaryText = tl ? (() => {
    const total = tl.total ?? 0;
    const green = tl.greenCount ?? 0;
    const attention = tl.yellowShots ?? [];
    if (!attention.length) return msg`共 ${total} 镜全部通过（绿灯 ${green}/${total}）`;
    const list = attention.slice(0, 6).map(s => msg`第 ${s.seq} 镜`).join(msg('、'));
    const seqText = attention.length > 6 ? msg`${list} 等 ${attention.length} 镜` : list;
    const degradedNote = degradedList.length ? msg`（其中 ${degradedList.length} 镜为超限择优兜底）` : '';
    return msg`共 ${total} 镜：${green} 镜已通过，仅 ${seqText} 建议导演复核${degradedNote}`;
  })() : '';
  const audienceStrip = d.audienceSummary ? h('section', { class: 'card flat stack' },
    h('div', { class: 'row between' },
      h('b', { class: 'small', text: msg('匿名观众盲看摘要') }),
      h('span', { class: 'badge ' + (d.audienceSummary.unresolvedIssues?.length ? 'warn' : 'ok'), text: d.audienceSummary.watched === 'full' ? msg('完整盲看') : msg('抽查') })),
    d.audienceSummary.story ? h('div', { class: 'small', text: msg('故事理解：') + d.audienceSummary.story }) : null,
    d.audienceSummary.emotion ? h('div', { class: 'small muted', text: msg('情绪落点：') + d.audienceSummary.emotion }) : null,
    d.audienceSummary.unresolvedIssues?.length ? h('div', { class: 'why warn small', text: msg`遗留观众意见（${d.audienceSummary.unresolvedIssues.length} 项）：` + d.audienceSummary.unresolvedIssues.slice(0, 4).map(i => `${i.kind}${i.shots?.length ? msg`(第${i.shots.join('/')}镜)` : ''}: ${i.note || ''}`).join('；') }) : null) : null;

  const trafficStrip = tl ? h('section', { class: 'card flat stack traffic-strip' },
    h('div', { class: 'row between' },
      h('div', { class: 'row' },
        h('span', { class: 'badge ' + ((tl.yellowCount + tl.redCount) ? 'warn' : 'ok'), text: (tl.yellowCount + tl.redCount) ? msg`${tl.yellowCount + tl.redCount} 镜待复核` : msg('全部通过') }),
        degradedList.length ? h('span', { class: 'badge warn', text: msg`${degradedList.length} 镜超限兜底` }) : null,
        h('b', { class: 'small', text: trafficSummaryText })),
      h('a', { class: 'small', href: `#/p/${pid}/board/${r.episode}`, text: msg('前往分镜总览 →') })),
    tl.yellowShots?.length ? h('div', { class: 'traffic-chips' },
      tl.yellowShots.slice(0, 10).map(item => {
        const reasonText = localizeTrafficReason(item);
        return h('span', { class: 'traffic-chip ' + (item.status === 'red' ? 'red' : 'yellow') },
          h('a', {
            href: `#/p/${pid}/board/${r.episode}`,
            title: msg`查看第 ${item.seq} 镜：${reasonText}`,
            text: msg`第 ${item.seq} 镜 · ${item.degraded ? msg('已降级 · ') : ''}${reasonText}`,
            onclick: () => { S.boardDetailSeq = item.seq; S.boardDetailMode = 'media'; }
          }),
          S.quickDirectorNote ? h('button', {
            type: 'button',
            class: 'small',
            text: msg('返修'),
            title: msg`直接把第 ${item.seq} 镜交给 Cindy Agent 修改`,
            onclick: () => S.quickDirectorNote({ episode: r.episode, seq: item.seq, shotId: item.shotId, defaultAction: 'retake_video', defaultNote: item.reason })
          }) : null);
      })) : null) : null;

  const tastesBar = d.implicitDirectorTastes?.length
    ? h('div', { class: 'card flat row' },
      h('span', { class: 'small muted', text: msg('导演偏好') }),
      ...d.implicitDirectorTastes.map(t => h('span', { class: 'badge info', title: t.advice, text: `${t.label} ×${t.count}` })))
    : null;

  const toolsNote = tools && !tools.ready ? h('div', { class: 'why waiting_config', text: msg('本机没有找到 FFmpeg，无法合成。') + (tools.nextStep ?? '') }) : null;
  // Rebuild only the selected player. Its review and approval handlers close over
  // the same slot, media ID and accepted version that supplied the visible frame.
  const groups = ['final', 'preview', 'trial'].filter(mode => d.slots[mode]?.versions.length);
  const screeningRoom = () => {
    if (!groups.length) return running.length ? null : h('div', { class: 'empty content-empty delivery-empty' },
      icon('final'), h('h2', { text: msg('本集还没有成片') }),
      h('p', { text: msg('用分镜和临时配音预看节奏，或在有视频后合成预览。') }), animaticButton());
    const selections = new Map();
    const scope = `${pid}/${r.episode}`;
    const player = h('div', { class: 'screening-slot', 'aria-live': 'polite' });
    const picker = h('select', { 'aria-label': msg('切换播放版本') }, groups.map(mode => {
      const slot = d.slots[mode];
      return h('optgroup', { label: MODE_NAME[mode] }, [...slot.versions].reverse().map(v => {
        selections.set(v.id, { mode, slot, v });
        return h('option', { value: v.id, text: `${MODE_NAME[mode]} V${v.number} · ${MEDIA_STATE[v.state]?.[0] ?? v.state}` });
      }));
    }));
    const showVersion = () => {
      const { mode, slot, v } = selections.get(picker.value);
      player.querySelector('video')?.pause();
      player.replaceChildren(versionCard(mode, slot, v));
    };
    const saved = S.deliverySelection;
    if (saved?.scope === scope && selections.has(saved.id)) picker.value = saved.id;
    picker.addEventListener('change', () => {
      S.deliverySelection = { scope, id: picker.value };
      showVersion();
    });
    showVersion();
    return h('section', { class: 'screening-room' },
      h('div', { class: 'screening-bar' }, h('h2', {}, icon('play'), msg('播放版本')),
        h('span', { class: 'small muted', text: msg`共 ${selections.size} 版` }), picker),
      player,
      S.me?.canApprove ? h('div',{class:'row'},h('button',{class:'small',text:msg('创作试片'),onclick:e=>act(e.currentTarget,async()=>{
        player.querySelector('video')?.pause();
        const versions=[...selections.values()].filter(({v})=>!v.inputs?.animatic).map(({v,mode})=>({mode,id:v.id,number:v.number}));
        await openCraftTrials(pid,r.episode,versions,picker.value);
      })})) : null);
  };

  const headBar = h('header', { class: 'page-heading' },
    h('div', { class: 'page-head-title' },
      h('h1', {}, msg`第 ${r.episode} 集 · 成片`, d.delivered ? h('span', { class: 'badge ok', text: STATE.accepted[0] }) : null)),
    h('div', { class: 'toolbar' },
      h('a', {
        class: 'btn',
        href: `#/studio/drama/${encodeURIComponent(pid)}/${r.episode}`,
        title: msg('直接在独立视频 Studio 中编辑本集时间轴、镜头、配乐与字幕')
      }, icon('studio'), msg('在视频 Studio 编辑')),
      h('button', { text: msg('合成预览'), onclick: compose('preview') }),
      h('button', { class: 'primary', text: msg('合成成片'), onclick: compose('final') }),
      moreExportMenu));

  const publishBlock = await createPublishSection({ projectId: pid, episode: r.episode });

  return h('div', { class: 'stack production-page delivery-page' },
    headBar,
    d.previewNotice?.blocked ? h('div', { class: 'why waiting_config', role: 'status', text: d.previewNotice.blocked })
      : d.previewNotice?.candidates?.length ? h('div', {
        class: 'why waiting_config', role: 'status',
        text: msg`第 ${d.previewNotice.candidates.slice(0, 8).join('、')} 镜${d.previewNotice.candidates.length > 8 ? msg('等') : ''}将使用候选视频预览。预览不会采纳素材，正式成片仍需按原规则采纳。`
      }) : null,
    toolsNote,
    running.length ? renderSection(d.renders) : null,
    screeningRoom(),
    publishBlock,
    trafficStrip,
    audienceStrip,
    tastesBar,
    legacyCutNote,
    !running.length ? renderSection(d.renders) : null);
}

export async function deliveredVersion(r) {
  const url = '/projects/' + encodeURIComponent(r.id) + '/results/' + encodeURIComponent(r.resultType) + '/' + encodeURIComponent(r.versionId);
  const card = await api(url);
  const decide = async verdict => {
    const form = verdict === 'reject' ? await formDialog(msg('退回这一版'), [{ name: 'note', label: msg('退回意见'), type: 'textarea', required: true }], msg('提交意见')) : {};
    if (!form) return;
    const target = '/projects/' + encodeURIComponent(r.id) + '/results/' + card.type + '/' + encodeURIComponent(card.versionId);
    await api(target, { method: 'POST', body: { ...form, verdict, expectedCurrent: card.expectedCurrent, operationId: opId() } });
    await S.render?.({ quiet: true });
  };
  const f = card.file;
  const player = f && h(f.kind === 'image' ? 'img' : f.kind, {
    src: mediaUrl(card.versionId), controls: true, alt: f.name, class: 'result-media',
    ...(f.kind === 'video' ? { playsInline: true, 'webkit-playsinline': '' } : {})
  });
  const [stateLabel, stateTone] = STATE[card.state] ?? MEDIA_STATE[card.state] ?? ({
    locked: [msg('原稿已锁定'), 'ok'], running: [msg('合成中'), 'info'], failed: [msg('合成失败'), 'bad']
  }[card.state] ?? [card.state, '']);
  const actionButtons = card.state === 'candidate'
    ? h('div', { class: 'toolbar' }, ['approve', 'reject'].map(v => h('button', {
      class: v === 'approve' ? 'primary' : 'danger',
      text: v === 'approve' ? msg('采纳此版') : msg('退回修改'),
      onclick: e => act(e.currentTarget, () => decide(v))
    })))
    : null;
  const headerBar = h('header', { class: 'page-heading' },
    h('div', { class: 'stack' },
      h('div', { class: 'page-head-title' },
        h('h1', {}, card.title, stateLabel ? h('span', { class: 'badge ' + stateTone, text: stateLabel }) : null)),
      h('span', {
        class: 'small muted',
        text: [card.number && msg`第 ${card.number} 版`, card.versionId].filter(Boolean).join(' · ')
      })),
    actionButtons);
  const isDirectorCard = card.type === 'content' && (card.kind === 'director' || card.title === '导演设定') && card.text;
  const bodyEl = isDirectorCard
    ? renderDirectorDashboard({ text: card.text }, { rawText: card.text })
    : (card.text && h('pre', { class: 'reading-script', text: card.text }));
  return h('section', { class: 'card stack' },
    headerBar,
    card.reviewNote && h('p', { class: 'muted', text: msg('审核意见：') + card.reviewNote }),
    player, f && h('p', { text: f.name }), bodyEl);
}
