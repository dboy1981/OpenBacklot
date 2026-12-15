// Delivery composition view and single-version result card view.
import {
  S, h, api, opId, when, toast, act, formDialog, heading, moreMenu, episodePicker, showError,
  STATE, MEDIA_STATE, OUTCOME, RENDER_STATE, MODE_NAME, mediaUrl
} from './dom.js';
import { mediaElement, reviewPanel } from './media-panel.js';
import { rememberFeedback } from './settings-view.js';
import { renderDirectorDashboard } from './director-view.js';
import { scorePanel } from './score-panel.js';

export async function finalTab(r) {
  const pid = S.project.projectId;
  const [d, tools] = await Promise.all([api(`/projects/${pid}/delivery/${r.episode}`).catch(e => ({ error: e })), api(`/projects/${pid}/media-tools`).catch(() => null)]);
  if (d.error) return h('div', { class: 'stack' }, heading(`成片 · 第 ${r.episode} 集`), h('div', { class: 'empty', text: d.error.message }));
  const compose = (mode, extra = {}) => async e => act(e.currentTarget, async () => {
    const res = await api(`/projects/${pid}/delivery/${r.episode}`, { method: 'POST', body: { mode, ...extra } });
    toast(res.message); S.render?.({ quiet: true });
  }, '提交中…');
  const trial = async e => {
    const board = S.media?.shots ?? (await api(`/projects/${pid}/media/episodes/${r.episode}`).catch(() => ({ shots: [] }))).shots;
    const form = await formDialog('试剪', [{ name: 'shots', label: '镜号（用逗号分隔，如 2,3）', placeholder: board.map(s => s.seq).join(',') }], '开始试剪');
    if (!form?.shots) return;
    await compose('trial', { shots: form.shots.split(/[,，\s]+/).filter(Boolean).map(Number) })(e);
  };
  const running = d.renders.filter(x => x.state === 'running');
  const renderRow = x => {
    const [label, tone] = RENDER_STATE[x.state] ?? [x.state, ''];
    const p = x.progress;
    return h('div', { class: 'render-row' }, h('div', { class: 'row' }, h('b', { text: MODE_NAME[x.mode] }), h('span', { class: 'badge ' + tone, text: label }),
      h('span', { class: 'muted small', text: `${when(x.created)} · ${x.shots} 镜` }),
      x.state === 'running' ? h('span', { class: 'small', text: `进行到：${x.stepLabel}${p ? `（${p.done}/${p.total} 镜${p.reused ? '，沿用 ' + p.reused : ''}）` : ''}` }) : null,
      x.state === 'done' && p?.reused ? h('span', { class: 'muted small', text: `沿用 ${p.reused} 镜中间片段` }) : null,
      x.state === 'running' ? h('button', { class: 'small', text: '中断', onclick: async e => act(e.target, async () => { await api(`/projects/${pid}/renders/${x.id}/cancel`, { method: 'POST', body: {} }); S.render?.({ quiet: true }); }) }) : null),
      x.error ? h('div', { class: 'why ' + (x.state === 'interrupted' ? 'waiting_author' : 'waiting_config'), text: `停在“${x.error.stepLabel ?? x.stepLabel}”：${x.error.message}${x.state !== 'done' ? '。重新合成会接着已完成的镜头继续，不会重复生成版本。' : ''}` }) : null);
  };
  const renderSection = list => list.length
    ? h('section', { class: 'stack', id: 'renders-section' }, h('h2', { text: '合成记录' }), list.slice(0, 6).map(renderRow))
    : null;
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
  const CHECK_LABEL = { visual: '画面', action: '动作', continuity: '连贯', pacing: '节奏', sound: '声音' };
  const QC_VERDICT = { pass: ['母版合格', 'ok'], fail: ['质检不符', 'bad'], unknown: ['待复核', 'warn'], waived: ['已豁免', 'info'], na: ['不适用', ''] };
  const verifyMasterVersion = async (mode, v) => {
    const profiles = (d.deliveryProfiles ?? []).map(p => [p.id, `${p.label}（${p.targetLufs} LUFS）`]);
    const defaultProfile = v.qcReceipt?.profileId || v.inputs?.channelProfile || (mode === 'final' ? 'cn-microdrama-vertical' : 'preview-internal');
    const form = await formDialog(`母版质检 · ${MODE_NAME[mode]}第 ${v.number} 版`, [
      { name: 'channelProfile', label: '目标渠道规格', type: 'select', value: defaultProfile, options: profiles.length ? profiles : [['cn-microdrama-vertical', '国内竖屏微短剧']] },
      { name: 'force', label: '忽略缓存重新实测（填 yes 强制重测，留空优先复用同文件摘要回执）', placeholder: '' }
    ], '执行实测质检');
    if (!form) return;
    try {
      const res = await api(`/projects/${pid}/delivery/${r.episode}/verify`, {
        method: 'POST',
        body: { mode, mediaId: v.id, channelProfile: form.channelProfile, force: /^y(es)?|true|1$/i.test(String(form.force || '').trim()) }
      });
      const rec = res.receipt;
      toast(`母版质检完成：${QC_VERDICT[rec?.verdict]?.[0] ?? rec?.verdict}（${rec?.profile?.label ?? form.channelProfile}）`);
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
        h('span', { class: 'muted', text: `通过 ${rep.summary?.passed ?? 0} · 不符 ${rep.summary?.failed ?? 0}` })),
      h('table', { class: 'small timeline' },
        h('thead', {}, h('tr', {}, ['检查项', '渠道要求', '文件实测', '结论'].map(t => h('th', { text: t })))),
        h('tbody', {}, (rep.items ?? []).map(item => {
          const [iLabel, iTone] = QC_VERDICT[item.verdict] ?? [item.verdict, ''];
          return h('tr', {},
            h('td', { text: `${item.ruleId} ${item.label}` }),
            h('td', { text: item.requirement }),
            h('td', {}, h('div', { text: item.observed }), item.repairHint ? h('div', { class: 'muted', text: '建议：' + item.repairHint }) : null),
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
      ? (review.outcome === 'pending' && pendingItems.length ? `${pendingItems.join('、')}未核验` : OUTCOME[review.outcome][0])
      : null;
    const timeline = v.inputs?.timeline ?? [];
    const hasCandidate = timeline.some(s => s.take?.candidate);
    const emptyPreview = mode === 'preview' && timeline.length > 0 && !v.inputs?.animatic?.slateShots &&
      timeline.every(s => s.take?.kind === 'color');
    const qcBadge = v.qcReceipt?.verdict ? QC_VERDICT[v.qcReceipt.verdict] : null;
    return h('article', { class: 'card delivery' },
      h('div', { class: 'delivery-player' }, mediaElement(v)),
      h('div', { class: 'stack' },
        h('div', { class: 'row' }, h('b', { text: `${MODE_NAME[mode]} 第 ${v.number} 版` }), h('span', { class: 'badge ' + tone, text: label }),
          hasCandidate ? h('span', { class: 'badge warn', text: '含未采纳的候选视频' }) : null,
          emptyPreview ? h('span', { class: 'badge warn', text: '旧预览仅有灰色占位，请重新合成' }) : null,
          v.upToDate === false ? h('span', { class: 'badge warn', title: '之后有镜头或音轨换了版本', text: '素材已更新' }) : null,
          qcBadge ? h('span', { class: 'badge ' + qcBadge[1], title: `渠道规格：${v.qcReceipt.profileId}`, text: qcBadge[0] }) : null,
          review ? h('button', {
            type: 'button',
            class: 'badge ' + (review.outcome === 'pending' && v.state === 'accepted' ? 'info' : OUTCOME[review.outcome][1]),
            title: (review.note ? review.note + ' · ' : '') + '点击打开五项审片明细',
            onclick: () => reviewPanel(v.id, { title: `审片 · ${MODE_NAME[mode]}第 ${v.number} 版`, onDone: () => S.render?.({ quiet: true }) }),
            text: reviewLabel
          }) : null,
          h('span', { class: 'muted small', text: `${(v.inputs?.duration ?? 0).toFixed(1)} 秒 · ${when(v.created)}` })),
        h('div', { class: 'muted small mono', text: v.file }),
        review?.note ? h('p', { class: 'muted small', text: `审片说明：${review.note}` }) : null,
        v.decision?.note ? h('div', {}, v.decision.note, ' ', rememberFeedback(v.decision.note, 'video', { kind: 'media', id: v.id })) : null,
        renderQcBlock(v.qcReceipt),
        v.inputs?.oralCut ? h('div', { class: 'muted small',
          text: `口播精剪 · 调整 ${v.inputs.oralCut.cuts} 处 · 插图 ${v.inputs.oralCut.overlays} 处${v.srt ? ' · 含字幕' : ''}` }) :
        h('details', { class: 'small' },
          h('summary', { class: 'clickable muted', text: `分镜时间线（${timeline.length} 镜）` }),
          h('table', { class: 'small timeline' }, h('thead', {}, h('tr', {}, ['镜', '时间', '画面', '声音'].map(t => h('th', { text: t })))),
            h('tbody', {}, timeline.map(s => h('tr', {}, h('td', { text: '#' + s.seq }), h('td', { text: `${s.start.toFixed(1)}–${s.end.toFixed(1)}s` }),
              h('td', { text: s.take.kind === 'video' ? `${s.take.candidate ? "候选视频" : "视频"}第 ${s.take.number} 版` : s.take.kind === 'image' ? `首帧第 ${s.take.number} 版（占位）` : v.inputs?.animatic?.slateShots ? '分镜场记卡' : '灰色占位' }),
              h('td', { text: s.voice ? `配音第 ${s.voice.number} 版` : s.silent ? '静音（无音轨）' : '原声' })))))),
        h('div', { class: 'row' },
          v.state === 'candidate' || v.state === 'superseded' ? h('button', {
            class: 'small primary', text: mode === 'final' ? '采纳为交付版' : '采纳',
            onclick: async e => act(e.target, async () => {
              await api(`/projects/${pid}/media/${v.id}/decide`, { method: 'POST', body: { verdict: 'approve', operationId: opId(), expectedCurrent: slot.accepted } }); toast('已采纳'); S.render?.({ quiet: true });
            })
          }) : null,
          v.state === 'candidate' ? h('button', {
            class: 'small danger', text: '退回',
            onclick: async e => {
              const form = await formDialog('退回这一版', [{ name: 'note', label: '退回原因', type: 'textarea' }], '退回');
              if (form) act(e.target, async () => { await api(`/projects/${pid}/media/${v.id}/decide`, { method: 'POST', body: { verdict: 'reject', note: form.note || null, operationId: opId() } }); S.render?.({ quiet: true }); });
            }
          }) : null,
          h('button', { class: 'small', text: '审片', onclick: () => reviewPanel(v.id, { title: `审片 · ${MODE_NAME[mode]}第 ${v.number} 版`, onDone: () => S.render?.({ quiet: true }) }) }),
          h('a', { class: 'btn small', href: mediaUrl(v.id), download: v.file.split('/').pop(), text: '下载视频' }),
          moreMenu([
            h('button', { text: '母版质检…', onclick: () => verifyMasterVersion(mode, v) }),
            h('button', { text: '编辑字幕…', onclick: () => editSubtitles(mode, v) }),
            v.srt ? h('a', { role: 'menuitem', href: `/api/projects/${pid}/media/${v.id}/srt`, download: v.file.split('/').pop().replace(/\.mp4$/, '.srt'), text: '下载字幕（SRT）' }) : null,
            h('button', { text: '在文件夹中显示', onclick: () => api(`/projects/${pid}/reveal`, { method: 'POST', body: { mediaId: v.id } }).catch(showError) })
          ], '更多交付操作'))));
  };
  const editSubtitles = async (mode, v) => {
    let initialSrt = '';
    if (v.srt) {
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(pid)}/media/${encodeURIComponent(v.id)}/srt`, { credentials: 'same-origin' });
        if (res.ok) initialSrt = await res.text();
      } catch {}
    }
    const style = v.inputs?.subtitleStyle ?? { fontSize: 28, position: 'bottom', marginV: 48 };
    const form = await formDialog(`编辑字幕 · ${MODE_NAME[mode]}第 ${v.number} 版`, [
      { name: 'srt', label: 'SRT 字幕全文（直接修改时间码或台词，保存后无损重封 MP4）', type: 'textarea', code: true, value: initialSrt, placeholder: '1\n00:00:00,000 --> 00:00:03,000\n示例字幕' },
      { name: 'position', label: '字幕位置（导出工程与样式参考）', type: 'select', value: style.position || 'bottom', options: [['bottom', '底部（常规）'], ['middle', '居中'], ['top', '顶部']] },
      { name: 'fontSize', label: '字号（px）', type: 'number', value: String(style.fontSize ?? 28) }
    ], '保存并重封字幕');
    if (!form) return;
    try {
      const res = await api(`/projects/${pid}/delivery/${r.episode}/subtitles`, {
        method: 'POST',
        body: {
          mode,
          mediaId: v.id,
          srt: form.srt,
          style: { position: form.position, fontSize: Number(form.fontSize) || 28, marginV: style.marginV ?? 48 },
          operationId: opId()
        }
      });
      toast(res.autoAdopted ? '字幕已更新并无损重封为新版本' : '字幕已更新为新版本');
      S.render?.({ quiet: true });
    } catch (error) { showError(error); }
  };
  const nleUrl = (fmt, mode = d.delivered ? 'final' : 'preview') =>
    `/api/projects/${encodeURIComponent(pid)}/delivery/${r.episode}/nle?format=${encodeURIComponent(fmt)}&mode=${encodeURIComponent(mode)}`;
  const nleMenu = h('details', { class: 'ui-menu' },
    h('summary', { class: 'btn small', text: '导出剪辑工程 ▾' }),
    h('div', { class: 'ui-menu-panel', role: 'menu' },
      h('a', { class: 'btn small', role: 'menuitem', href: nleUrl('fcpxml'), download: '', text: 'Final Cut Pro / 达芬奇 (.fcpxml)' }),
      h('a', { class: 'btn small', role: 'menuitem', href: nleUrl('otio'), download: '', text: 'OpenTimelineIO (.otio)' }),
      h('a', { class: 'btn small', role: 'menuitem', href: nleUrl('jianying'), download: '', text: '剪映草稿工程 (.zip)' })));
  const runAutoCut = async e => act(e.currentTarget, async () => {
    if (d.cutPlan?.timeline && !confirm('自动粗剪将替换已保存的时间轴，包括片段顺序和分割。继续吗？')) return;
    const res = await api(`/projects/${pid}/delivery/${r.episode}/cut-plan`, {
      method: 'POST',
      body: { auto: true, save: true }
    });
    toast(res.message || '已生成 AI 粗剪方案');
    S.render?.({ quiet: true });
  }, '分析镜头与语音中…');

  const editCutPlan = e => act(e.currentTarget, async () => {
    const { openEpisodeTimeline } = await import('./episode-timeline.js');
    await openEpisodeTimeline({ projectId: pid, episode: r.episode });
  }, '读取素材…');

  const clearCutPlan = async e => act(e.currentTarget, async () => {
    if (d.cutPlan?.timeline && !confirm('清除已保存的时间轴并恢复分镜顺序？原始素材会保留。')) return;
    const res = await api(`/projects/${pid}/delivery/${r.episode}/cut-plan`, { method: 'POST', body: { clear: true } });
    toast(res.message || '已清除剪辑方案');
    S.render?.({ quiet: true });
  });

  const cutPlanBanner = d.cutPlan ? (() => {
    const cp = d.cutPlan;
    const sum = cp.summary ?? {};
    const chips = [
      cp.autoTrim ? `自动裁气口${sum.totalTrimmedSeconds ? `（省 ${sum.totalTrimmedSeconds}s）` : ''}` : null,
      sum.jlCutCount ? `J/L-Cut ×${sum.jlCutCount}` : null,
      sum.transitionCount ? `场间转场 ×${sum.transitionCount}` : null,
      cp.roomTone?.preset ? `底噪：${cp.roomTone.preset}` : null,
      cp.colorMatch ? '跨镜拉色' : null,
      cp.alignSubtitles ? `字幕对齐(${d.asrEngine || 'vad'})` : null,
      sum.matchedSfxCount ? `拟音 ×${sum.matchedSfxCount}` : null
    ].filter(Boolean);
    return h('div', { class: 'card stack' },
      h('div', { class: 'row' },
        h('b', { text: cp.timeline ? '已启用整集时间轴' : '已启用 AI 剪辑方案' }),
        h('span', { class: 'badge ok', text: `${cp.shots?.length ?? 0} ${cp.timeline ? '片段' : '镜'}` }),
        ...chips.map(c => h('span', { class: 'badge', text: c })),
        h('button', { class: 'small', text: '重新自动粗剪', onclick: runAutoCut }),
        h('button', { class: 'small', text: '编辑时间轴', onclick: editCutPlan }),
        h('button', { class: 'small', text: '清除方案', onclick: clearCutPlan })),
      cp.shots?.some(s => s.note)
        ? h('div', { class: 'muted small', text: cp.shots.filter(s => s.note).slice(0, 6).map(s => `#${s.seq} ${s.note}`).join(' ｜ ') })
        : null);
  })() : null;

  const tl = d.shotTrafficLight ?? null;
  const degradedList = Array.isArray(d.degradedShots) ? d.degradedShots : (tl?.degradedShots ?? []);
  const audienceStrip = d.audienceSummary ? h('section', { class: 'card flat stack' },
    h('div', { class: 'row between' },
      h('b', { class: 'small', text: '👁️ 整片匿名观众盲看摘要' }),
      h('span', { class: 'badge ' + (d.audienceSummary.unresolvedIssues?.length ? 'warn' : 'ok'), text: d.audienceSummary.watched === 'full' ? '完整盲看' : '抽查' })),
    d.audienceSummary.story ? h('div', { class: 'small', text: '故事理解：' + d.audienceSummary.story }) : null,
    d.audienceSummary.emotion ? h('div', { class: 'small muted', text: '情绪落点：' + d.audienceSummary.emotion }) : null,
    d.audienceSummary.unresolvedIssues?.length ? h('div', { class: 'why warn small', text: `遗留观众意见（${d.audienceSummary.unresolvedIssues.length} 项）：` + d.audienceSummary.unresolvedIssues.slice(0, 4).map(i => `${i.kind}${i.shots?.length ? `(第${i.shots.join('/')}镜)` : ''}: ${i.note || ''}`).join('；') }) : null) : null;
  const trafficStrip = tl ? h('section', { class: 'card flat stack traffic-strip' },
    h('div', { class: 'row between' },
      h('div', { class: 'row' },
        h('span', { class: 'badge ' + ((tl.yellowCount + tl.redCount) ? 'warn' : 'ok'), text: (tl.yellowCount + tl.redCount) ? `🟡 ${tl.yellowCount + tl.redCount} 镜待复核` : `🟢 全部通过` }),
        degradedList.length ? h('span', { class: 'badge warn', text: `⚠️ ${degradedList.length} 镜超限兜底` }) : null,
        h('b', { class: 'small', text: tl.summaryLine })),
      h('a', { class: 'small', href: `#/p/${pid}/board/${r.episode}`, text: '前往分镜总览 →' })),
    tl.yellowShots?.length ? h('div', { class: 'traffic-chips' },
      tl.yellowShots.slice(0, 10).map(item => h('span', { class: 'traffic-chip ' + (item.status === 'red' ? 'red' : 'yellow') },
        h('a', {
          href: `#/p/${pid}/board/${r.episode}`,
          title: `查看第 ${item.seq} 镜：${item.reason}`,
          text: `${item.status === 'red' ? '🔴' : (item.degraded ? '⚠️' : '🟡')} 第 ${item.seq} 镜 · ${item.reason}`,
          onclick: () => { S.boardDetailSeq = item.seq; S.boardDetailMode = 'media'; }
        }),
        S.quickDirectorNote ? h('button', {
          type: 'button',
          class: 'small',
          text: '⚡ 修',
          title: `直接把第 ${item.seq} 镜交给 Cindy Agent 修改`,
          onclick: () => S.quickDirectorNote({ episode: r.episode, seq: item.seq, shotId: item.shotId, defaultAction: 'retake_video', defaultNote: item.reason })
        }) : null))) : null) : null;

  const tastesBar = d.implicitDirectorTastes?.length
    ? h('div', { class: 'card flat row' },
      h('span', { class: 'small muted', text: '✨ 已自动学习的导演口味：' }),
      ...d.implicitDirectorTastes.map(t => h('span', { class: 'badge info', title: t.advice, text: `${t.label} ×${t.count}` })))
    : null;

  const toolsNote = tools && !tools.ready ? h('div', { class: 'why waiting_config', text: '本机没有找到 FFmpeg，无法合成。' + (tools.nextStep ?? '') }) : null;
  const headBar = h('header', { class: 'page-heading' },
    h('div', { class: 'page-head-title' },
      h('h1', {}, `第 ${r.episode} 集 · 成片`, d.delivered ? h('span', { class: 'badge ok', text: STATE.accepted[0] }) : null)),
    h('div', { class: 'toolbar' },
      h('div', { class: 'toolbar-group' },
        h('button', { class: 'small', title: '零视频费用：用分镜/定妆 + 本机免费配音快速预看节奏', text: '🎞 0 费用动态故事板', onclick: compose('preview', { animatic: true, animaticMotion: true, animaticSlate: true, scratchVoice: true }) }),
        h('button', { class: 'small', text: '整集时间轴', onclick: editCutPlan }),
        h('button', { class: 'small', text: 'AI 自动粗剪', onclick: runAutoCut }),
        nleMenu),
      h('button', { class: 'small', text: '合成预览', onclick: compose('preview') }),
      h('button', { class: 'small', text: '试剪…', onclick: trial }),
      h('button', { class: 'primary', text: '合成成片', onclick: compose('final') })));
  return h('div', { class: 'stack' },
    headBar,
    d.previewNotice?.blocked ? h('div', { class: 'why waiting_config', role: 'status', text: d.previewNotice.blocked })
      : d.previewNotice?.candidates?.length ? h('div', { class: 'why waiting_config', role: 'status',
        text: `第 ${d.previewNotice.candidates.slice(0, 8).join('、')} 镜${d.previewNotice.candidates.length > 8 ? '等' : ''}将使用候选视频预览。预览不会采纳素材，正式成片仍需按原规则采纳。` }) : null,
    toolsNote,
    trafficStrip,
    audienceStrip,
    tastesBar,
    cutPlanBanner,
    scorePanel(pid, r.episode),
    h('p', { class: 'muted small', text: '预览优先使用已采纳视频，没有时使用最新可用的候选视频，其次用已采纳首帧。正式成片仍按采纳规则合成。支持 AI 粗剪（自动去黑帧/冻帧/气口、J/L-Cut、场间转场、Room Tone 底噪、跨镜拉色与语音对齐字幕）。素材与方案没变时沿用上一版，成片保存在作品文件夹的 04-交付。' }),
    renderSection(d.renders),
    ['final', 'trial', 'preview'].map(mode => {
      const slot = d.slots[mode];
      if (!slot.versions.length) return null;
      return h('section', { class: 'stack' }, h('h2', { text: MODE_NAME[mode] }), [...slot.versions].reverse().slice(0, mode === 'final' ? 10 : 3).map(v => versionCard(mode, slot, v)));
    }),
    !d.renders.length && !Object.values(d.slots).some(s => s.versions.length) ? h('div', { class: 'empty', text: '还没有合成过。有候选视频就能预览。只有分镜时，可用「动态故事板」查看节奏。' }) : null);
}

export async function deliveredVersion(r) {
  const url = '/projects/' + encodeURIComponent(r.id) + '/results/' + encodeURIComponent(r.resultType) + '/' + encodeURIComponent(r.versionId);
  const card = await api(url);
  const decide = async verdict => {
    const form = verdict === 'reject' ? await formDialog('退回这一版', [{ name: 'note', label: '退回意见', type: 'textarea', required: true }], '提交意见') : {};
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
    locked: ['原稿已锁定', 'ok'], running: ['合成中', 'info'], failed: ['合成失败', 'bad']
  }[card.state] ?? [card.state, '']);
  const actionButtons = card.state === 'candidate'
    ? h('div', { class: 'toolbar' }, ['approve', 'reject'].map(v => h('button', {
      class: v === 'approve' ? 'primary' : 'danger',
      text: v === 'approve' ? '采纳此版' : '退回修改',
      onclick: e => act(e.currentTarget, () => decide(v))
    })))
    : null;
  const headerBar = h('header', { class: 'page-heading' },
    h('div', { class: 'stack' },
      h('div', { class: 'page-head-title' },
        h('h1', {}, card.title, stateLabel ? h('span', { class: 'badge ' + stateTone, text: stateLabel }) : null)),
      h('span', {
        class: 'small muted',
        text: [card.number && '第 ' + card.number + ' 版', card.versionId].filter(Boolean).join(' · ')
      })),
    actionButtons);
  const isDirectorCard = card.type === 'content' && (card.kind === 'director' || card.title === '导演设定') && card.text;
  const bodyEl = isDirectorCard
    ? renderDirectorDashboard({ text: card.text }, { rawText: card.text })
    : (card.text && h('pre', { class: 'reading-script', text: card.text }));
  return h('section', { class: 'card stack' },
    headerBar,
    card.reviewNote && h('p', { class: 'muted', text: '审核意见：' + card.reviewNote }),
    player, f && h('p', { text: f.name }), bodyEl);
}
