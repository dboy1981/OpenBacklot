import { routeChain } from './service-labels.js';
import { msg, locale } from './i18n.js';
import { planTitle, planStepLabel, planMessage, planStatus } from './production-labels.js';
import { localizedProgress } from './production-progress.js';
import { newPilot, pilotPanel } from './director-pilot.js';
// Production plan workbench view: unified "current blocker" summary, direct review/retry/release actions, and supervisor plans.
import {
  S, h, icon, api, toast, act, showError, formDialog, confirmDialog, heading, moreMenu, SOURCE, when, PLAN_STATE, STEP_STATE, STATUS_TONE
} from './dom.js';
import { openProductionReport, projectTokenChart } from './production-report.js';
import { shotPanel, assetPanel } from './media-panel.js';
import { mcpSubmodelControl } from './settings-view.js';
import { floorSection } from './production-floor.js';

async function newPlanDialog() {
  const eps = S.project.episodeNumbers?.length ? S.project.episodeNumbers : [1];
  const form = await formDialog(msg('新建主管计划'), [
    { name: 'template', label: msg('计划类型'), type: 'select', options: [['prepare', msg('补齐文字素材（大纲、设定库、各集剧本与分镜，按依赖排序）')], ['episode', msg('重写一集剧本与分镜')], ['shots', msg('逐镜出片')], ['delivery', msg('整集托管出片')]] },
    { name: 'episode', label: msg('制作集数'), type: 'select', options: eps.map(n => [String(n), msg`第 ${n} 集`]) },
    { name: 'sampleMode', label: msg('整集托管试拍方式'), type: 'select', options: [['default', msg('沿用项目设置')], ['smart', msg('智能选高风险代表镜试拍（推荐）')], ['first', msg('先试拍第 1 镜')], ['none', msg('不试拍，直接全集')]], value: 'default' },
    { name: 'sampleSeq', label: msg('或手动指定试拍镜号（填写后优先，建议选独立起幅镜头）'), type: 'number' },
    { name: 'voiceMode', label: msg('整集托管的对白音轨'), type: 'select', options: [['original', msg('沿用配音或镜头原声')], ['local', msg('缺配音时用本机系统语音')]] },
    { name: 'fromSeq', label: msg('逐镜出片：从第几镜'), type: 'number', value: '1' },
    { name: 'throughSeq', label: msg('到第几镜（留空为最后一镜）'), type: 'number' },
    { name: 'autoAdvance', label: msg('推进方式'), type: 'select', options: [['off', msg('每个环节由我确认')], ['on', msg('规则通过后自动推进中间环节（减少暂停）')]], value: 'off' },
    { type: 'static', text: msg('计划先存为草稿；确认上限或额度后才会派出任务或允许出片。Agent 也可以起草计划，同样支持在对话确认后启动。') }], msg('存为草稿'));
  if (!form) return;
  const body = { template: form.template, episode: Number(form.episode), ...(form.autoAdvance === 'on' && { autoAdvance: true }) };
  if (form.template === 'delivery') {
    body.voiceMode = form.voiceMode;
    if (form.sampleSeq) body.sampleSeq = Number(form.sampleSeq);
    else if (form.sampleMode && form.sampleMode !== 'default') body.sampleMode = form.sampleMode;
  }
  if (form.template === 'shots') { body.fromSeq = Number(form.fromSeq) || 1; if (form.throughSeq) body.throughSeq = Number(form.throughSeq); }
  try { await api(`/projects/${S.project.projectId}/plans`, { method: 'POST', body }); toast(msg('已存为草稿')); S.render?.({ quiet: true }); }
  catch (error) { showError(error); }
}

async function planLimitsDialog(p, action) {
  const shots = ['shots', 'delivery'].includes(p.plan.template);
  const fields = shots
    ? [{ name: 'maxInitial', label: msg('首拍额度（最多为几镜各出第一次片）'), type: 'number', value: String(p.used?.maxInitial ?? p.plan.spec.maxInitial ?? 0) },
       { name: 'maxRetakes', label: msg('重拍额度（整个计划最多重拍几次）'), type: 'number', value: String(p.used?.maxRetakes ?? p.plan.spec.maxRetakes ?? 0) },
       { type: 'static', text: msg('每镜另有 3 次自主出片上限，用完要你为那一镜单独追加。结果未知的订单会让计划停在那一镜，先核对再继续。') }]
    : [{ name: 'maxCalls', label: msg('任务上限（计划最多派出几个任务，退回重写也算一次）'), type: 'number', value: String(p.plan.maxCalls ?? p.plan.spec.suggestedCalls ?? 4) },
       { type: 'static', text: msg`共 ${p.steps.length} 步，已派出 ${p.used ?? 0} 个任务。` }];
  const excludedSet = new Set(shots ? (p.plan.spec?.excludedShots ?? []) : (p.plan.spec?.excludedSteps ?? []));
  const scopeEntries = (p.steps ?? []).map(s => {
    const id = shots ? (s.key?.startsWith('shot:') ? s.key.slice(5) : String(s.seq ?? s.key)) : s.key;
    const lockedDone = s.state === 'done';
    const checked = !excludedSet.has(id) && s.state !== 'skipped';
    return { step: s, id, lockedDone, checked };
  });
  if (scopeEntries.length) {
    const summaryLine = h('div', { class: 'small muted' });
    const updateSummary = () => {
      const activeCnt = scopeEntries.filter(e => e.checked && !e.lockedDone).length;
      const reuseCnt = scopeEntries.filter(e => e.lockedDone).length;
      const skipCnt = scopeEntries.filter(e => !e.checked && !e.lockedDone).length;
      summaryLine.textContent = shots
        ? msg`本次执行 ${activeCnt} 镜 · 复用已有 ${reuseCnt} 镜 · 跳过 ${skipCnt} 镜`
        : msg`本次执行 ${activeCnt} 步 · 已完成 ${reuseCnt} 步 · 跳过 ${skipCnt} 步`;
    };
    const rows = scopeEntries.map(entry => {
      const cb = h('input', {
        type: 'checkbox',
        checked: entry.checked,
        disabled: entry.lockedDone,
        onchange: () => { entry.checked = cb.checked; updateSummary(); }
      });
      const tag = entry.lockedDone
        ? msg('复用已有')
        : entry.step.route === 'web_motion'
          ? msg('本机零费动效')
          : entry.step.orders > 0
            ? msg`已出 ${entry.step.orders} 次`
            : msg('将执行');
      return h('label', { class: 'row between small', style: { padding: '4px 6px', borderBottom: '1px solid var(--line)' } },
        h('span', { class: 'row' }, cb, h('span', { text: planStepLabel(entry.step.label) })),
        h('span', { class: 'muted', text: tag }));
    });
    updateSummary();
    const box = h('div', { class: 'stack' },
      h('div', { class: 'row between' },
        h('b', { class: 'small', text: shots ? msg('勾选本次要执行的镜头（取消勾选即可跳过）') : msg('勾选本次要执行的步骤（取消勾选即可跳过）') }),
        summaryLine),
      h('div', { style: { maxHeight: '180px', overflowY: 'auto', border: '1px solid var(--line)', borderRadius: '8px', padding: '2px 4px' } }, rows));
    fields.push({ type: 'custom', node: box });
  }
  if (action !== 'limits') {
    fields.push({
      name: 'runner', label: msg('执行方式'), type: 'select',
      options: [['chat', msg('在对话里连续制作（推荐：就在发起的那个对话里做，不另开任务）')],
        ...(p.runner?.available || p.runner?.enabled ? [['cindy', msg('后台挂机（另开一个 Cindy 任务自己跑）')]] : []),
        ['manual', msg('逐镜确认（每镜过审后停下等你采纳）')]],
      value: p.runner?.enabled ? 'cindy' : p.plan.spec?.runnerMode === 'manual' ? 'manual' : 'chat'
    });
    fields.push({
      type: 'static',
      text: p.plan.template === 'delivery'
        ? msg`${p.plan.spec.scriptRevision ? msg('依据本集定稿剧本编写分镜，规则检查通过后直接用于本单。') : msg('托管覆盖本集 ') + p.steps.length + msg(' 镜。')}${p.plan.spec.sampleSeq ? msg('先试拍第 ') + p.plan.spec.sampleSeq + msg(' 镜') + (p.plan.spec.sampleReason ? msg`（智能选镜：${p.plan.spec.sampleReason}）` : '') + msg('，由你看片确认后继续。') : (p.plan.spec.sampleMode === 'smart' ? msg('分镜定稿后将自动挑出高风险代表镜试拍，由你看片确认后继续。') : '')}优先使用已采纳素材，审片通过的候选可直接用于本次剪辑。对白${p.plan.spec.voiceMode === 'local' ? msg('缺配音时用本机系统语音合成') : msg('沿用已有配音或原声')}。审片沿用配置；未配置时授权当前 Agent 在本机核验画面与声音，证据不足会暂停。成片复核后交付。`
        : msg('「在对话里连续制作」不另开任务；「后台挂机」会在 Cindy 创建一个可见任务。退回后带意见续写，候选交回后等你审核。')
    });
  }
  const form = await formDialog(action === 'limits' ? msg('调整上限与范围') : msg`开始：${planTitle(p.plan.title)}`, fields, action === 'limits' ? msg('保存') : msg('确认并开始'));
  if (!form) return;
  const body = form.runner ? { action, runner: form.runner } : { action };
  for (const k of ['maxCalls', 'maxInitial', 'maxRetakes']) if (form[k] != null && form[k] !== '') body[k] = Number(form[k]);
  if (scopeEntries.length) {
    const nextExcluded = scopeEntries.filter(e => !e.checked && !e.lockedDone).map(e => e.id);
    body[shots ? 'excludedShots' : 'excludedSteps'] = nextExcluded;
  }
  try { await api(`/projects/${S.project.projectId}/plans/${p.plan.id}/control`, { method: 'POST', body }); toast(action === 'limits' ? msg('已调整') : msg('已开始')); S.render?.({ quiet: true }); }
  catch (error) { showError(error); }
}

const calDrafts = new Map();

function calibrationWorkbench(pid, plan, st) {
  const key = `${pid}:${plan.id}`;
  let entry = calDrafts.get(key);
  if (!entry) {
    entry = { loading: true, error: null, info: null, voices: [], draft: null };
    calDrafts.set(key, entry);
    Promise.all([
      api(`/projects/${pid}/kickoff`),
      api(`/projects/${pid}/local-voices`).catch(() => ({ voices: [] }))
    ]).then(([info, voiceRes]) => {
      const p = info.policies ?? {};
      const pd = p.planDefaults ?? {};
      const assets = Array.isArray(info.assets) ? structuredClone(info.assets) : [];
      const effVideo = info.routing?.effective?.video?.route ?? null;
      const effImage = info.routing?.effective?.image?.route ?? null;
      entry.info = info;
      entry.voices = voiceRes?.voices ?? [];
      entry.draft = {
        videoRoute: info.routing?.project?.video?.value ? structuredClone(info.routing.project.video.value)
          : effVideo?.method === 'agent-mcp' ? structuredClone(effVideo) : null,
        imageRoute: info.routing?.project?.image?.value ? structuredClone(info.routing.project.image.value)
          : effImage?.method === 'agent-mcp' ? structuredClone(effImage) : null,
        mediaStylePreset: {
          medium: pd.mediaStylePreset?.medium ?? '',
          tone: pd.mediaStylePreset?.tone ?? '',
          era: pd.mediaStylePreset?.era ?? '',
          pacingArchetype: pd.mediaStylePreset?.pacingArchetype ?? '',
          costumeLock: Boolean(pd.mediaStylePreset?.costumeLock)
        },
        sceneViewTemplate: pd.sceneViewTemplate ?? 'auto',
        sceneViewMode: p.assetPrepPolicy?.sceneViewMode ?? 'by_shot',
        batchPolicy: pd.batchPolicy ?? 'auto',
        dialoguePolicy: pd.dialoguePolicy ?? 'auto',
        voiceMode: pd.voiceMode ?? 'original',
        voiceMix: pd.voiceMix ?? 'replace',
        subtitleMode: pd.subtitleMode ?? 'soft_srt',
        firstFrameMode: p.firstFramePolicy?.mode ?? 'off',
        previzVideoMode: p.previzPolicy?.videoMode ?? 'disabled',
        voiceCast: { ...(pd.voiceCast ?? {}) },
        runSampleShot: st.calibrationMode === 'bible_and_sample',
        assets
      };
      entry.loading = false;
      S.render?.({ quiet: true });
    }).catch(err => {
      entry.loading = false;
      entry.error = err?.message || String(err);
      S.render?.({ quiet: true });
    });
  }

  if (entry.loading) {
    return h('div', { class: 'card flat stack cal-loading-banner' },
      h('b', { text: msg('🎛 正在加载开拍前细粒度校准工作台…') }));
  }
  if (entry.error || !entry.draft) {
    return h('div', { class: 'card flat stack why warn' },
      h('b', { text: msg('加载校准参数失败：') + (entry.error || msg('未知错误')) }),
      h('button', { class: 'small', text: msg('重试加载'), onclick: () => { calDrafts.delete(key); S.render?.({ quiet: true }); } }));
  }

  const d = entry.draft;
  const effVideo = entry.info.routing?.effective?.video;
  const effImage = entry.info.routing?.effective?.image;
  const chars = d.assets.filter(a => a.type === 'character');
  const locs = d.assets.filter(a => a.type === 'location');

  const sel = (label, opts, val, onChg) => {
    const s = h('select', {}, opts.map(([v, l]) => h('option', { value: String(v), text: l, selected: String(v) === String(val ?? '') })));
    s.onchange = () => onChg(s.value);
    return h('label', { class: 'field' }, h('span', { text: label }), s);
  };
  const txt = (label, val, ph, onIn) => {
    const inp = h('input', { value: val ?? '', placeholder: ph });
    inp.oninput = () => onIn(inp.value);
    return h('label', { class: 'field' }, h('span', { text: label }), inp);
  };

  const routeEditor = (title, cap, routeObj, effObj) => {
    const active = routeObj || effObj?.route;
    const isMcp = active?.method === 'agent-mcp';
    const pinBtn = !isMcp ? h('button', {
      type: 'button', class: 'small', text: msg`改用 Mivo MCP（${entry.info.routing?.fallback?.value?.server || 'mivo-tool'}）并锁定子模型`,
      onclick: () => {
        const next = { method: 'agent-mcp', server: entry.info.routing?.fallback?.value?.server || 'mivo-tool' };
        if (cap === 'video') d.videoRoute = next; else d.imageRoute = next;
        S.render?.({ quiet: true });
      }
    }) : null;
    if (!isMcp) {
      return h('div', { class: 'card flat stack small' },
        h('b', { text: msg`${title}：${routeChain(effObj) || msg('当前配置')}` }),
        pinBtn);
    }
    const ensure = () => {
      if (cap === 'video') {
        if (!d.videoRoute) d.videoRoute = { method: 'agent-mcp', server: active.server || 'mivo-tool' };
        return d.videoRoute;
      }
      if (!d.imageRoute) d.imageRoute = { method: 'agent-mcp', server: active.server || 'mivo-tool' };
      return d.imageRoute;
    };
    const submodelCtl = mcpSubmodelControl({
      capability: cap,
      server: active.server || 'mivo-tool',
      currentValue: active.capabilityId || active.modelHint || '',
      mcpCatalogs: entry.info.routing?.mcpCatalogs,
      saveOnInput: true,
      className: '',
      onSelect: (modelHint, capabilityId) => {
        const r = ensure();
        if (modelHint) r.modelHint = modelHint; else delete r.modelHint;
        if (capabilityId) r.capabilityId = capabilityId; else delete r.capabilityId;
      }
    });
    const tier = cap === 'video' ? sel(msg('视频画质档位'), [
      ['auto', msg('自动')], ['standard', msg('标准流畅')], ['720p', '720P'], ['1080p', msg('1080P 高清')]
    ], active.qualityTier ?? 'auto', v => { ensure().qualityTier = v; }) : null;
    const dur = cap === 'video' ? sel(msg('单镜时长偏好'), [
      ['auto', msg('自动随分镜')], ['short', msg('偏好短镜 4–5s')], ['long', msg('偏好长镜 8–10s')]
    ], active.clipDuration ?? 'auto', v => { ensure().clipDuration = v; }) : null;
    const nativeAudioBox = cap === 'video' ? (() => {
      const b = h('input', { type: 'checkbox', class: 'check', checked: active.nativeAudio === true });
      b.onchange = () => { ensure().nativeAudio = b.checked; };
      return h('label', { class: 'row small' }, b, h('span', { text: msg('启用视频模型原生同期音画（nativeAudio）') }));
    })() : null;

    return h('div', { class: 'card flat stack small' },
      h('b', { text: `${title} · MCP（${active.server || 'mivo-tool'}）` }),
      h('label', { class: 'field' }, h('span', { text: msg('指定子模型（modelHint）') }), submodelCtl),
      tier || dur ? h('div', { class: 'grid' }, tier, dur) : null,
      nativeAudioBox);
  };

  const lockBox = h('input', { type: 'checkbox', class: 'check', checked: d.mediaStylePreset.costumeLock !== false });
  lockBox.onchange = () => { d.mediaStylePreset.costumeLock = lockBox.checked; };

  const voiceDlId = `cal-voices-${plan.id}`;
  const voiceDl = h('datalist', { id: voiceDlId }, (entry.voices || []).map(v => h('option', { value: v.name })));

  const sampleBox = h('input', { type: 'checkbox', class: 'check', checked: Boolean(d.runSampleShot) });
  sampleBox.onchange = () => { d.runSampleShot = sampleBox.checked; };

  return h('section', { class: 'card flat stack plan-highlight' },
    h('div', { class: 'row between' },
      h('b', { text: msg('🎛 开拍前细粒度校准工作台（两阶段准入）') }),
      h('span', { class: 'badge info', text: st.calibrationMode === 'bible_and_sample' ? msg('定调校准 + 试拍第 1 镜') : msg('定调校准 1 次后全自动') })),
    h('p', { class: 'small muted', text: msg('筹备阶段大纲、设定库、剧本与分镜已定调。请在下面一次锁定 Mivo 模型、画风细节、分角色音色、场景分机位与字幕规则；点击「确认校准并启动全自动拍片」后，全剧拍摄将零中断完成。') }),
    voiceDl,
    h('div', { class: 'grid' },
      routeEditor(msg('出片模型（Video）'), 'video', d.videoRoute, effVideo),
      routeEditor(msg('出图模型（Image）'), 'image', d.imageRoute, effImage)),
    h('div', { class: 'grid' },
      sel(msg('视觉媒介基调'), [
        ['', msg('随当前设定/剧本')], ['真人电影感实拍', msg('真人电影感实拍')], ['2D韩漫厚涂', msg('2D 韩漫厚涂')],
        ['3D虚幻写实CG', msg('3D 虚幻写实 CG')], ['日系赛璐璐动画', msg('日系赛璐璐动画')],
        ['复古港风胶片', msg('复古港风胶片')], ['新中式国风', msg('新中式国风')]
      ], d.mediaStylePreset.medium, v => { d.mediaStylePreset.medium = v; }),
      txt(msg('光影色彩偏好'), d.mediaStylePreset.tone, msg('如：冷调雨夜、电影级高对比'), v => { d.mediaStylePreset.tone = v; }),
      sel(msg('场景分机位模板'), [
        ['auto', msg('随分镜动态')], ['master_only', msg('每场主景定调')], ['shot_reverse', msg('主景 + 正反打')], ['full_coverage', msg('主全景 + 正反打 + 特写')]
      ], d.sceneViewTemplate, v => { d.sceneViewTemplate = v; }),
      sel(msg('分机位图生成策略'), [
        ['by_shot', msg('按分镜补齐机位图（推荐）')], ['main_only', msg('优先复用主场景图（更快）')]
      ], d.sceneViewMode, v => { d.sceneViewMode = v; }),
      sel(msg('分镜合批并发'), [
        ['auto', msg('自动合批')], ['force_single', msg('严格逐镜单出')], ['prefer_batch', msg('优先同场并发连出')]
      ], d.batchPolicy, v => { d.batchPolicy = v; }),
      sel(msg('对白发声主策略'), [
        ['auto', msg('优先原生声画，缺口补音')], ['native_audio', msg('尽量视频原生同步人声')], ['tts_dub', msg('统一外挂配音对齐')]
      ], d.dialoguePolicy, v => { d.dialoguePolicy = v; }),
      sel(msg('成片对白音轨与混音'), [
        ['original|replace', msg('沿用原声/已有配音')],
        ['local|replace', msg('本机补齐配音（替换原声）')],
        ['local|duck', msg('本机补齐配音（压低环境声混入）')],
        ['local|keep_ambient', msg('本机补齐配音（保留环境声）')]
      ], `${d.voiceMode}|${d.voiceMix}`, v => { const [vm, vx] = v.split('|'); d.voiceMode = vm; d.voiceMix = vx; }),
      sel(msg('成片字幕封装模式'), [
        ['soft_srt', msg('合成软字幕轨 + .srt 文件')], ['srt_only', msg('仅导出外挂 .srt 文件')], ['none', msg('不输出字幕')]
      ], d.subtitleMode, v => { d.subtitleMode = v; }),
      sel(msg('首帧出图锁构图策略'), [
        ['off', msg('关闭首帧图（直拍视频）')], ['independent_only', msg('仅独立起幅镜头先出首帧')], ['on', msg('全镜先出首帧图')]
      ], d.firstFrameMode, v => { d.firstFrameMode = v; }),
      sel(msg('Blender 白模视频预演'), [
        ['disabled', msg('禁用视频白模')], ['on_failure', msg('空间审片连败兜底触发')], ['complex_shots', msg('复杂镜头前置')], ['always', msg('全镜前置')]
      ], d.previzVideoMode, v => { d.previzVideoMode = v; })),
    h('label', { class: 'row small' }, lockBox, h('span', { text: msg('跨集严格锁定角色服装与外貌不飘（costumeLock）') })),
    chars.length ? h('details', { open: chars.length <= 6 },
      h('summary', { class: 'small', text: msg`角色造型风格与分角色音色映射（${chars.length} 位角色）` }),
      h('div', { class: 'stack' }, chars.map(c => {
        const sIn = h('input', { value: c.style ?? '', placeholder: msg('造型与服装/画风锁词'), oninput: () => { c.style = sIn.value; } });
        const vIn = h('input', { list: voiceDlId, value: d.voiceCast[c.name] ?? '', placeholder: msg('角色音色名（留空用全局默认）'), oninput: () => {
          const val = vIn.value.trim();
          if (val) d.voiceCast[c.name] = val; else delete d.voiceCast[c.name];
        } });
        return h('div', { class: 'grid plan-mapping' },
          h('b', { class: 'small', text: c.name }),
          sIn,
          vIn);
      }))) : null,
    locs.length ? h('details', { open: locs.length <= 4 },
      h('summary', { class: 'small', text: msg`场景美术基调与分机位清单（${locs.length} 处场景）` }),
      h('div', { class: 'stack' }, locs.map(l => {
        const sIn = h('input', { value: l.style ?? '', placeholder: msg('场景光影与色调'), oninput: () => { l.style = sIn.value; } });
        const vIn = h('input', { value: Array.isArray(l.views) ? l.views.join('、') : (l.views ?? ''), placeholder: msg('分机位（逗号或顿号分隔，如：全景、正打、反打）'), oninput: () => {
          l.views = vIn.value.split(/[、,，]/).map(x => x.trim()).filter(Boolean);
        } });
        return h('div', { class: 'grid plan-mapping' },
          h('b', { class: 'small', text: l.name }),
          sIn,
          vIn);
      }))) : null,
    h('label', { class: 'row small' }, sampleBox, h('span', { text: msg('确认校准后先试拍第 1 镜让我看片确认，过审后再全剧零中断推进') })),
    h('div', { class: 'row' },
      h('button', {
        type: 'button', class: 'primary', text: msg('确认细粒度校准并启动全自动拍片'),
        onclick: async e => act(e.currentTarget, async () => {
          const routing = {};
          if (d.videoRoute) routing.video = d.videoRoute;
          if (d.imageRoute) routing.image = d.imageRoute;
          const assetPatches = [
            ...chars.map(c => ({ type: 'character', name: c.name, style: c.style })),
            ...locs.map(l => ({ type: 'location', name: l.name, style: l.style, ...(Array.isArray(l.views) ? { views: l.views } : {}) }))
          ];
          await api(`/projects/${pid}/calibrate`, {
            method: 'POST',
            body: {
              ...(Object.keys(routing).length ? { routing } : {}),
              grantEffectiveDefaults: true,
              policies: {
                assetPrepPolicy: { sceneViewMode: d.sceneViewMode },
                firstFramePolicy: { mode: d.firstFrameMode },
                previzPolicy: { videoMode: d.previzVideoMode },
                planDefaults: { voiceMode: d.voiceMode, sceneViewTemplate: d.sceneViewTemplate }
              },
              mediaStylePreset: d.mediaStylePreset,
              batchPolicy: d.batchPolicy,
              dialoguePolicy: d.dialoguePolicy,
              voiceCast: d.voiceCast,
              subtitleMode: d.subtitleMode,
              voiceMix: d.voiceMix,
              assetPatches,
              runSampleShot: Boolean(d.runSampleShot),
              calibrationMode: d.runSampleShot ? 'bible_and_sample' : 'bible_only'
            }
          });
          calDrafts.delete(key);
          toast(d.runSampleShot ? msg('校准已保存！正在启动第 1 集试拍验证') : msg('校准已保存！全自动零中断拍片已放行'));
          S.render?.({ quiet: true });
        })
      })));
}

function duration(ms) {
  const minutes = Math.round(ms / 60000);
  if (ms < 59500) return msg`${Math.round(ms / 1000)} 秒`;
  return minutes < 60 ? msg`${minutes} 分钟` : msg`${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}
const compactTokens = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 });
const tokenText = n => n == null ? msg('Token 未回报') : 'Token ' + compactTokens.format(n);

// Waiting for the media model and reviewing are listed apart: only one of them is the agent's own time.
function stepCost(c) {
  if (!c || (!c.totalMs && c.tokens == null)) return null;
  return h('span', { class: 'muted small', text: [
    c.totalMs ? msg`用时 ${duration(c.totalMs)}（等素材 ${duration(c.waitMs)}，审片 ${duration(c.reviewMs)}）` : '', tokenText(c.tokens)
  ].filter(Boolean).join(' · ') });
}
function planCost(cost) {
  if (!cost) return null;
  const parts = [[msg('等图片'), cost.imageMs], [msg('等视频'), cost.videoMs], [msg('审片'), cost.reviewMs],
    [msg('合成'), cost.composeMs], [msg('筹备与衔接'), cost.otherMs]].filter(([, ms]) => ms >= 1000);
  const { steps, episode, shared } = cost.tokens;
  const tokens = [
    steps != null ? msg`各镜共 ${compactTokens.format(steps)}` : '',
    episode ? msg`本集其他步骤 ${compactTokens.format(episode)}` : '',
    shared ? (shared.tokens == null ? msg`同期另有 ${shared.turns} 轮未回报` : msg`同期另有 ${compactTokens.format(shared.tokens)} 只记到作品，分不到步骤`) : ''
  ].filter(Boolean);
  return h('details', { class: 'small plan-cost' },
    h('summary', { text: [msg`开工后用时 ${duration(cost.activeMs)}`, steps == null && !episode ? tokenText(null) : tokenText((steps ?? 0) + (episode ?? 0))].join(' · ') }),
    h('div', { class: 'stack muted' },
      h('div', { text: parts.map(([label, ms]) => label + ' ' + duration(ms)).join(' · ') }),
      cost.pausedMs ? h('div', { text: msg`另有停顿 ${duration(cost.pausedMs)}，未计入用时` }) : null,
      tokens.length ? h('div', { text: 'Token: ' + tokens.join(' · ') }) : null,
      h('div', { text: msg('用时按下单、交片和审片记录计算，超过 30 分钟没有动作算停顿。Token 含缓存，按请求时间归到随后的操作；没有依据的不分摊。') })));
}

export function planCard(p) {
  const pid = S.project.projectId, plan = p.plan;
  const title = planTitle(plan.title);
  const [label, tone] = PLAN_STATE[plan.state] ?? [plan.state, ''];
  const control = (action, text, cls = 'small') => h('button', {
    class: cls, text, onclick: async e => {
      const btn = e.currentTarget;
      if (action === 'cancel' && !await confirmDialog(msg('取消主管计划'), msg`取消计划“${title}”？尚未交稿的任务会一起撤回，已交的稿件保留。只想停一下请用“暂停”；取消后 Agent 每次下单都要重新向你确认，逐镜/整集制作单之后可“重开为草稿”。`, msg('确认取消'), { danger: true })) return;
      act(btn, async () => { await api(`/projects/${pid}/plans/${plan.id}/control`, { method: 'POST', body: { action } }); S.render?.({ quiet: true }); });
    }
  });
  const shots = ['shots', 'delivery'].includes(plan.template);
  const usage = shots ? msg`首拍 ${p.used.initial}/${p.used.maxInitial} · 重拍 ${p.used.retakes}/${p.used.maxRetakes}` : msg`任务 ${p.used}/${plan.maxCalls ?? plan.spec.suggestedCalls ?? '—'}`;
  const st = p.status;
  return h('article', { class: 'card stack plan-card' },
    h('div', { class: 'row between' }, h('div', { class: 'row' }, h('b', { text: title }), h('span', { class: 'badge ' + tone, text: label }), plan.spec?.autoAdvance ? h('span', { class: 'badge info', text: msg('自动推进') }) : null, h('span', { class: 'muted small', text: usage })),
      h('div', { class: 'row' },
        plan.state === 'draft' ? h('button', { class: 'small primary', text: msg('确认并开始'), onclick: () => planLimitsDialog(p, 'start') }) : null,
        plan.state === 'running' && p.runner?.enabled && p.runner?.error ? control('retry_runner', msg('重试当前步'), 'small primary') : null,
        plan.state === 'running' ? control('pause', msg('暂停')) : null,
        plan.state === 'paused' ? h('button', { class: 'small primary', text: msg('继续'), onclick: () => planLimitsDialog(p, 'resume') }) : null,
        ['running', 'paused'].includes(plan.state) ? h('button', { class: 'small', text: msg('调整上限'), onclick: () => planLimitsDialog(p, 'limits') }) : null,
        plan.state === 'cancelled' && shots ? control('reopen', msg('重开为草稿'), 'small') : null,
        ['draft', 'running', 'paused'].includes(plan.state) ? control('cancel', msg('取消'), 'small danger') : null)),
    pilotPanel(p, pid),
    st?.reason === 'sample_review' ? h('div', { class: 'stack' },
      h('video', { src: `/api/projects/${pid}/media/${st.mediaId}/file`, controls: true, playsInline: true, 'webkit-playsinline': '', class: 'result-media' }),
      h('div', { class: 'row' }, ...[['confirm_sample', msg('确认试拍，继续整集')], ['reject_sample', msg('退回试拍')]].map(([action, text]) =>
        h('button', {
          class: 'small' + (action === 'confirm_sample' ? ' primary' : ' danger'), text, onclick: async e => {
            const btn = e.currentTarget;
            let note = '';
            if (action === 'reject_sample') {
              const form = await formDialog(msg('退回试拍'), [{ name: 'note', label: msg('哪些地方要重拍？'), type: 'textarea', required: true, placeholder: msg('说明人物、动作、景别或节奏问题') }], msg('退回重拍'));
              if (!form) return;
              note = form.note;
            }
            await act(btn, async () => {
              await api(`/projects/${pid}/plans/${plan.id}/control`, { method: 'POST', body: { action, mediaId: st.mediaId, note } });
              S.render?.({ quiet: true });
            });
          }
        })))) : null,
    p.blockers?.length ? h('details', {}, h('summary', { text: msg`查看待处理事项（${p.blockers.length}）` }),
      h('ul', {}, p.blockers.map(item => h('li', { text: planMessage(item.message) })))) : null,
    p.runner?.enabled && p.runner.message !== st?.message ? h('div', { class: 'muted small', text: planMessage(p.runner.message) }) : null,
    plan.state === 'running' && p.runner?.chat?.message ? h('div', { class: 'small ' + (p.runner.chat.stalled ? 'why waiting_author' : 'muted'), text: planMessage(p.runner.chat.message) }) : null,
    plan.spec?.degradedShots?.length ? h('div', { class: 'why warn small', text: msg`超限自动择优兜底（${plan.spec.degradedShots.length} 镜）：第 ${plan.spec.degradedShots.map(d => msg`${d.seq}(第${d.number}版)`).join('、')} 镜已用最佳可用候选继续交付，建议抽检。` }) : null,
    st ? h('div', { class: 'why ' + (STATUS_TONE[st.kind] ?? ''), text: planStatus(p) }) : null,
    st?.reason === 'final_review' ? h('div', { class: 'row' }, h('a', { class: 'small', href: `#/p/${pid}/result/media/${st.mediaId}`, text: msg('直接审片') })) : null,
    planCost(p.cost),
    st?.reason === 'needs_grant' ? h('div', { class: 'row' }, h('button', {
      class: 'small primary', text: msg`为第 ${st.seq} 镜追加 1 次`,
      onclick: async e => act(e.target, async () => {
        await api(`/projects/${pid}/plans/${plan.id}/grant`, { method: 'POST', body: { shot: st.shot, extra: 1 } }); toast(msg('已追加')); S.render?.({ quiet: true });
      })
    })) : null,
    st?.reason === 'calibration_required' ? calibrationWorkbench(pid, plan, st) : null,
    (() => {
      const renderStep = s => {
        const [sl, stone] = STEP_STATE[s.state] ?? [s.state, ''];
        return h('li', {}, h('div', { class: 'plan-step-row' }, h('span', { text: planStepLabel(s.label) }), h('span', { class: 'badge ' + stone, text: sl }),
          s.dependsOn?.length ? h('span', { class: 'muted small', text: msg`依赖：${s.dependsOn.map(planStepLabel).join(locale === 'en' || locale === 'ko' ? ', ' : '、')}` }) : null,
          shots ? h('span', { class: 'muted small', text: msg`出片 ${s.orders} 次 · 自主 ${s.budget.used}/${s.budget.limit + s.budget.granted}${s.budget.transientRetries ? msg`（豁免 ${s.budget.transientRetries}）` : ''}${s.unknown ? msg(' · 待核对') : ''}` })
            : s.tasks > 1 ? h('span', { class: 'muted small', text: msg`已派 ${s.tasks} 次` }) : null,
          stepCost(s.cost)));
      };
      const done = p.steps.filter(s => s.state === 'done').length;
      const active = p.steps.filter(s => ['working', 'queued', 'current', 'review', 'rejected'].includes(s.state));
      const summary = h('div', { class: 'plan-summary small muted' },
        h('span', { text: msg`已完成 ${done} / ${p.steps.length} 步` }),
        p.steps.length ? h('progress', { class: 'production-meter', 'aria-label': title + msg(' 完成步数'), max: p.steps.length, value: done }) : null,
        active.length ? h('span', { text: msg`${active.length} 步进行中或待处理` }) : null);
      if (p.steps.length <= 4) return h('div', { class: 'stack' }, summary, h('ol', { class: 'plan-steps' }, p.steps.map(renderStep)));
      return h('div', { class: 'stack' },
        summary,
        active.length ? h('ol', { class: 'plan-steps' }, active.slice(0, 4).map(renderStep)) : null,
        h('details', { 'data-keep': `plan-steps-${plan.id}` },
          h('summary', { class: 'small muted', text: msg`展开全部 ${p.steps.length} 步明细` }),
          h('ol', { class: 'plan-steps' }, p.steps.map(renderStep))));
    })(),
    p.events?.length ? h('details', { class: 'small' }, h('summary', { class: 'muted', text: msg('计划记录') }),
      h('ul', {}, p.events.slice(0, 12).map(e => h('li', {
        class: 'muted',
        text: `${when(e.created)} · ${({ drafted: msg('起草'), dispatched: msg('派出任务'), running: msg('开始'), paused: msg('暂停'), completed: msg('完成'), cancelled: msg('取消'), reopened: msg('重开'), limits: msg('调整上限') })[e.type] ?? e.type}${e.actor ? ' · ' + SOURCE(e.actor) : ''}`
      })))) : null);
}

export async function plansSection() {
  const data = await api(`/projects/${S.project.projectId}/plans?all=1`).catch(() => ({ plans: [] }));
  const live = data.plans.filter(p => ['draft', 'running', 'paused'].includes(p.plan.state));
  const past = data.plans.filter(p => !live.includes(p));
  return h('section', { class: 'stack', id: 'production-plans' },
    h('div', { class: 'row between' }, h('h2', { text: msg('制作计划') }), h('div', { class: 'row' },
      S.me?.canApprove && h('button', { class: 'small', text: msg('本地制作报告'), onclick: e => act(e.currentTarget, () => openProductionReport(S.project.projectId)) }),
      S.me?.canApprove && h('button', { class: 'small primary', text: msg('导演托管'), onclick: e => act(e.currentTarget, newPilot) }),
      h('button', { class: 'small', text: msg('新建计划'), onclick: newPlanDialog }))),
    live.length ? live.map(planCard) : h('div', { class: 'plan-empty' }, icon('production'), h('div', {}, h('strong', { text: msg('暂无进行中的计划') }), h('p', { class: 'muted small', text: msg('可新建计划或请 Agent 起草，确认额度后开始制作。') }))),
    past.length ? h('details', { 'data-keep': 'past-plans' }, h('summary', { class: 'muted small', text: msg`已结束的计划（${past.length}）` }), past.slice(0, 10).map(planCard)) : null);
}

function blockerAction(b) {
  const pid = S.project.projectId;
  if (b.reason === 'runner_error' && b.planId) {
    return h('div', { class: 'row' },
      h('button', {
        class: 'small primary', text: msg('重试当前步'),
        onclick: e => act(e.currentTarget, async () => {
          await api(`/projects/${pid}/plans/${b.planId}/control`, { method: 'POST', body: { action: 'retry_runner' } });
          toast(msg('已重新派发当前步')); S.render?.({ quiet: true });
        })
      }),
      h('button', {
        class: 'small', text: msg('暂停计划'),
        onclick: e => act(e.currentTarget, async () => {
          await api(`/projects/${pid}/plans/${b.planId}/control`, { method: 'POST', body: { action: 'pause' } });
          toast(msg('已暂停计划')); S.render?.({ quiet: true });
        })
      }),
      h('button', {
        class: 'small danger', text: msg('取消计划'),
        onclick: async e => {
          const btn = e.currentTarget;
          if (!await confirmDialog(msg('取消制作计划'), msg('取消当前运行中的制作计划？尚未交稿的任务会一起撤回，已生成的素材保留。'), msg('确认取消'), { danger: true })) return;
          act(btn, async () => {
            await api(`/projects/${pid}/plans/${b.planId}/control`, { method: 'POST', body: { action: 'cancel' } });
            toast(msg('已取消计划')); S.render?.({ quiet: true });
          });
        }
      }));
  }
  if (b.reason === 'stale_reserved' && b.generationId) {
    return h('button', {
      class: 'small primary', text: msg('释放预留'),
      onclick: e => act(e.currentTarget, async () => {
        await api(`/projects/${pid}/generations/${b.generationId}/settle`, { method: 'POST', body: { outcome: 'release' } });
        toast(msg('已释放超时预留并退回额度')); S.render?.({ quiet: true });
      })
    });
  }
  if (b.reason === 'waiting_author') {
    if (b.scope === 'shot' && b.mediaId && b.episode && b.shot != null) {
      return h('button', {
        class: 'small primary', text: msg('直接审核'),
        onclick: () => shotPanel(b.episode, b.shot, b.seq ?? b.shot, { use: b.use ?? 'video', mediaId: b.mediaId })
      });
    }
    if (b.scope === 'asset' && b.asset && b.mediaId) {
      return h('button', {
        class: 'small primary', text: msg('直接审核'),
        onclick: () => assetPanel(b.asset, { use: b.use ?? 'portrait', mediaId: b.mediaId })
      });
    }
    if (b.scope === 'delivery' && b.mediaId) {
      return h('a', { class: 'small', href: `#/p/${pid}/result/media/${b.mediaId}`, text: msg('直接审片') });
    }
  }
  if (b.href?.endsWith('/plan')) {
    return h('button', { class: 'small', text: msg('查看计划'), onclick: () => document.getElementById('production-plans')?.scrollIntoView() });
  }
  return b.href ? h('a', { class: 'small', href: b.href, text: msg('打开') }) : null;
}

export async function planTab() {
  const pid = S.project.projectId;
  const showUsage = S.me?.canApprove;
  const [rawPlan, kickoff, tokenUsage] = await Promise.all([
    api(`/projects/${pid}/plan?resume=true`),
    api(`/projects/${pid}/kickoff`).catch(() => null),
    showUsage ? api(`/projects/${pid}/token-usage`).catch(() => null) : null
  ]);
  const plan = localizedProgress(rawPlan);
  // 制作现场默认看正在做的那一集；用户自己换过集就跟着用户。只给本机用户，审片链接不显示。
  const episodes = S.project.episodeNumbers?.length ? S.project.episodeNumbers : [1];
  const picked = S.floorEpisode?.projectId === pid && episodes.includes(S.floorEpisode.episode) ? S.floorEpisode.episode : null;
  const floorEpisode = picked ?? [plan.checkpoint?.episode, plan.next?.episode].find(n => episodes.includes(n)) ?? episodes[0];
  const floor = showUsage ? await api(`/projects/${pid}/episodes/${floorEpisode}/floor`).catch(() => null) : null;
  const copyResumePrompt = async () => {
    const cp = plan.checkpoint;
    const where = [
      cp?.episode ? msg`第 ${cp.episode} 集` : (plan.next?.episode ? msg`第 ${plan.next.episode} 集` : ''),
      cp?.seq ? msg`第 ${cp.seq} 镜` : ''
    ].filter(Boolean).join(' ');
    const pidPart = `projectId: ${pid}`;
    const planPart = cp?.planId ? `, planId: ${cp.planId}` : '';
    const prompt = `继续 OpenBacklot《${S.project.title}》${where ? ' ' + where : ''}断点续拍（${pidPart}${planPart}），先调 get_plan(resume=true) 恢复现场后继续。`;
    try {
      await navigator.clipboard.writeText(prompt);
      toast(msg('已复制续拍口令，可粘贴到新聊天窗口'));
    } catch {
      window.prompt(msg('复制以下续拍口令到新聊天窗口：'), prompt);
    }
  };
  const tone = { done: 'ok', review: 'warn', waiting: 'info', blocked: 'bad', todo: '' };
  const label = { done: msg('已完成'), review: msg('待你审核'), draft: msg('修订中'), waiting: msg('等 Agent'), blocked: msg('缺前置'), todo: msg('未开始') };
  const blockerTone = { blocked: [msg('阻塞'), 'bad'], in_progress: [msg('进行中'), 'info'], review: [msg('待审核'), 'warn'], waiting: [msg('等前置'), ''], ready: [msg('可执行'), 'ok'] };
  const headline = plan.summary || plan.next?.message;
  const showKickoffBanner = kickoff && !kickoff.policies?.kickoff?.completed;
  const blockers = (plan.blockers ?? []).filter(b => !showKickoffBanner || b.reason !== 'kickoff_pending');
  const urgentBlockers = blockers.filter(b => b.reason !== 'feedback_ready' && (b.severity === 'blocked' || b.severity === 'review' || b.owner === 'user'));
  const otherBlockers = blockers.filter(b => !urgentBlockers.includes(b));
  const renderBlockerRow = b => {
    const [stText, stTone] = blockerTone[b.severity] ?? [b.severity, ''];
    return h('div', { class: 'production-alert' },
      h('div', { class: 'row between' },
        h('div', { class: 'row' },
          h('span', { class: 'badge ' + stTone, text: stText }),
          h('span', { class: 'muted small', text: b.owner === 'user' ? msg('需你处理') : msg('Agent 处理') })),
        blockerAction(b)),
      h('strong', { text: b.summary }),
      b.detail && b.detail !== b.summary ? h('span', { class: 'muted small', text: b.detail }) : null);
  };
  const showNextCard = Boolean((plan.next || headline) && !urgentBlockers.some(b => headline && headline.startsWith(b.summary)));
  let handoff = null;
  try {
    const raw = globalThis.sessionStorage?.getItem(`ob:kickoff-handoff:${pid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Date.now() - Number(parsed.at || 0) < 30 * 60 * 1000) handoff = parsed;
    }
  } catch {}
  const dismissHandoff = () => {
    try { globalThis.sessionStorage?.removeItem(`ob:kickoff-handoff:${pid}`); } catch {}
    S.render?.({ quiet: true });
  };
  const copyContinueWord = async () => {
    try { await navigator.clipboard.writeText(msg('继续')); toast(msg('已复制「继续」，切回 Cindy 对话发送即可')); }
    catch { toast(msg('请切回 Cindy 对话直接发送「继续」')); }
  };
  const handoffBanner = handoff ? h('section', { class: 'card flat stack kickoff-handoff-banner' },
    h('div', { class: 'row between' },
      h('b', {
        text: !handoff.running ? msg('开局设置已保存')
          : handoff.mode === 'background' ? msg('已启动后台制作任务')
          : handoff.bound ? msg('已通知原 Cindy 对话继续推进')
          : msg('切回 Cindy 对话发送「继续」')
      }),
      h('div', { class: 'row row-tight' },
        handoff.running && handoff.mode !== 'background' && !handoff.bound
          ? h('button', { type: 'button', class: 'small primary', text: msg('复制「继续」'), onclick: copyContinueWord })
          : null,
        h('button', { type: 'button', class: 'small', text: msg('我知道了'), onclick: dismissHandoff }))),
    h('p', {
      class: 'small muted',
      text: !handoff.running
        ? msg('可在下方启动制作计划，或回到 Cindy 对话继续。')
        : handoff.textOnly
          ? msg('当前处于「纯文字筹备」模式（大纲 / 导演总纲 / 设定库 / 分镜），不消耗视频额度；请切回 Cindy 对话发送「继续」开始写作。')
          : handoff.mode === 'background'
            ? msg('可以留在此页查看实时产出，需要你确认时会在对话里提醒。')
            : handoff.bound
              ? msg('你可以在此查看实时进度，或回到原对话。')
              : msg('如果要换到新对话，可使用页首的「复制续拍口令」。')
    })) : null;
  const floorView = floorSection(pid, floor, { episodes, open: {
    shot: s => shotPanel(floor.episode, s.id, s.seq, { use: s.use ?? 'video', ...(s.mediaId && { mediaId: s.mediaId }) }),
    delivery: mediaId => { location.hash = `#/p/${pid}/result/media/${mediaId}`; },
    episode: n => { S.floorEpisode = { projectId: pid, episode: n }; S.render?.({ quiet: true }); } } });
  const accepted = floorView?.querySelector('.floor-counts .floor-count:last-child');
  if (accepted) accepted.replaceChildren(h('b', { text: `${floor.counts.done} / ${floor.counts.shots}` }), msg('已采纳镜头'));
  for (const placeholder of floorView?.querySelectorAll('.floor-empty') ?? []) {
    if (placeholder.textContent === '—') placeholder.replaceChildren(icon('director'));
  }
  if (floorView && floor.ask?.target === 'setup') {
    floorView.querySelector('.floor-ask')?.append(h('a', { class: 'btn small', href: `#/p/${pid}/settings?section=models`, text: msg('查看模型与授权') }));
  }
  const notes = [
    showKickoffBanner ? h('section', { class: 'stack plan-kickoff' },
      h('div', { class: 'row between' },
        h('b', { text: msg('开局规划尚未完成') }),
        h('div', { class: 'row' },
          h('a', { class: 'btn small primary', href: `#/p/${pid}/kickoff`, text: msg('打开规划引导') }),
          h('button', {
            class: 'small', text: msg('暂不提示'),
            onclick: e => act(e.currentTarget, async () => {
              await api(`/projects/${pid}/policies`, { method: 'POST', body: { kickoff: { completed: true } } });
              S.render?.({ quiet: true });
            })
          }))),
      h('p', { class: 'muted small', text: msg`导入剧本与素材，设置重拍次数、首帧、白模和外发授权${kickoff.missingDecisions?.length ? msg`（当前检测到 ${kickoff.missingDecisions.length} 项待确认配置）` : ''}。` })) : null,
    showNextCard ? h('section', { class: 'stack plan-next' }, h('h2', { text: msg('下一步') }),
      h('p', { text: headline || msg('文字制作步骤已完成。') }),
      (plan.next?.message && headline && plan.next.message !== headline) ? h('p', { class: 'muted small', text: plan.next.message }) : null,
      plan.next ? h('div', { class: 'row' }, plan.next.action === 'todo'
        ? h('button', { class: 'primary', text: plan.next.label, onclick: () => S.askAgent?.(plan.next.kind, plan.next.episode) })
        : plan.next.kind === 'production_plan'
          ? h('button', { text: plan.next.label, onclick: () => document.getElementById('production-plans')?.scrollIntoView() })
          : h('a', { href: plan.next.href, text: plan.next.label })) : null) : null,
    blockers.length ? h('section', { class: 'stack plan-attention' },
      h('h2', {}, urgentBlockers.length ? msg('待处理') : msg('制作动态'),
        h('span', { class: 'plan-amount', text: String(urgentBlockers.length || otherBlockers.length) })),
      urgentBlockers.slice(0, 3).map(renderBlockerRow),
      urgentBlockers.length > 3 ? h('details', { 'data-keep': 'plan-more-attention' },
        h('summary', { class: 'small', text: msg`另有 ${urgentBlockers.length - 3} 项待处理` }),
        urgentBlockers.slice(3).map(renderBlockerRow)) : null,
      otherBlockers.length ? h(urgentBlockers.length || otherBlockers.length > 3 ? 'details' : 'div', { 'data-keep': 'plan-updates' },
        urgentBlockers.length || otherBlockers.length > 3 ? h('summary', { class: 'small muted', text: msg`进展与建议（${otherBlockers.length}）` }) : null,
        otherBlockers.map(renderBlockerRow)) : null) : null
  ].filter(Boolean);
  const steps = plan.steps ?? [];
  const required = steps.filter(step => !step.optional);
  const finished = required.filter(step => step.status === 'done').length;
  return h('div', { class: 'production-page stack' },
    heading(msg('制片进度'), null,
      h('button', { class: 'small', text: msg('复制续拍口令'), onclick: copyResumePrompt }),
      moreMenu([
        h('a', { href: '#/p/' + pid + '/kickoff', text: msg('开局规划引导') }),
        h('a', { href: '#/p/' + pid + '/import', text: msg('导入已有剧本和素材') })
      ], msg('制作单工具'))),
    handoffBanner,
    floorView || notes.length ? h('div', { class: 'production-overview' + (floorView && notes.length ? ' has-notes' : '') },
      floorView, notes.length ? h('div', { class: 'production-notes', 'aria-label': msg('制作提醒') }, notes) : null) : null,
    await plansSection(),
    h('details', { class: 'production-log', 'data-keep': 'production-steps' },
      h('summary', {}, icon('chevron'), h('b', { text: msg('剧本与分镜筹备') }),
        required.length ? h('progress', { class: 'production-meter', 'aria-label': msg('已完成筹备步骤'), value: finished, max: required.length }) : null,
        h('span', { class: 'muted small', text: required.length ? msg`${finished} / ${required.length} 步已完成` : msg('暂无步骤') })),
      h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, [msg('步骤'), msg('状态'), msg('依赖'), msg('说明'), ''].map(t => h('th', { text: t })))),
      h('tbody', {}, steps.map(s => h('tr', {},
        h('td', {}, h('b', { text: s.label }), s.optional ? h('small', { class: 'muted', text: msg('（可选）') }) : null),
        h('td', {}, h('span', { class: 'badge ' + (tone[s.status] ?? ''), text: label[s.status] ?? s.status })),
        h('td', { class: 'muted small', text: (s.dependsOn ?? []).join(locale === 'en' || locale === 'ko' ? ', ' : '、') }),
        h('td', { class: 'small', text: s.detail ?? '' }),
        h('td', {}, s.href ? h('a', { href: s.href, text: msg('打开') }) : null))))))),
    showUsage ? h('details', { class: 'production-log', 'data-keep': 'production-tokens' },
      h('summary', {}, icon('chevron'), h('b', { text: msg('Token 用量') })),
      projectTokenChart(pid, tokenUsage)) : null,
    plan.missing?.length ? h('div', { class: 'card flat stack' }, h('b', { text: msg('缺少的本机能力') }),
      h('ul', {}, plan.missing.map(m => h('li', { text: m.message })))) : null);
}
