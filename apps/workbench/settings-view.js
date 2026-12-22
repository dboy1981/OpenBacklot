import { connectionStatus, routeChain, routeProblem, routeGuidance } from './service-labels.js';
import { msg, locale } from './i18n.js';
// Settings, creative preferences, feedback suggestions, routing, and project location views.
import { S, h, icon, api, opId, toast, act, showError, formDialog, confirmDialog, heading, scopeLabel, go, copyText } from './dom.js';

import {engineCard} from './engine-setup.js';
import { creativePresetDrawer } from './preset-drawer.js';

// Keep current fields mounted when switching sections. Quiet page refreshes and
// links to authorization / local tools both use the same fragment parameter.
function settingsSections(label, entries) {
  const [path, search] = (globalThis.location?.hash ?? '').split('?');
  const query = new URLSearchParams(search);
  const initial = Math.max(0, entries.findIndex(([key]) => key === query.get('section')));
  const panels = entries.map(([key, , , content], index) => h('div', {
    id: 'settings-panel-' + key, class: 'settings-panel stack', role: 'tabpanel',
    'aria-labelledby': 'settings-tab-' + key, hidden: initial !== index
  }, content));
  const tabs = entries.map(([key, name, glyph], index) => h('button', {
    type: 'button', role: 'tab', id: 'settings-tab-' + key,
    'aria-controls': 'settings-panel-' + key, 'aria-selected': String(index === initial),
    tabindex: index === initial ? '0' : '-1',
    onclick: () => activate(index),
    onkeydown: event => {
      const to = { ArrowRight: (index + 1) % entries.length, ArrowLeft: (index + entries.length - 1) % entries.length,
        Home: 0, End: entries.length - 1 }[event.key];
      if (typeof to !== 'number') return;
      event.preventDefault();
      activate(to);
      tabs[to].focus();
    }
  }, icon(glyph), name));
  function activate(index) {
    tabs.forEach((tab, i) => {
      panels[i].hidden = i !== index;
      tab.tabIndex = i === index ? 0 : -1;
      tab.setAttribute('aria-selected', String(i === index));
    });
    query.set('section', entries[index][0]);
    history.replaceState(history.state, '', path + '?' + query);
  }
  return [h('div', { class: 'settings-tabs', role: 'tablist', 'aria-label': label }, tabs), panels];
}

export async function preferenceDialog(pid, initial = {}) {
  const url = `/projects/${pid}/preferences`;
  const { stages } = await api(url);
  const editing = Boolean(initial.id);
  const form = await formDialog(editing ? msg('编辑创作偏好') : msg('记为创作偏好'), [
    editing ? { type: 'static', text: scopeLabel[initial.scope] } :
      { name: 'scope', label: msg('生效范围'), type: 'select', options: Object.entries(scopeLabel), value: initial.scope ?? 'project' },
    { name: 'stage', label: msg('制作环节'), type: 'select', options: Object.entries(stages), value: initial.stage ?? 'storyboard' },
    { name: 'rule', label: msg('以后怎么做'), type: 'textarea', required: true, value: initial.rule ?? '' },
    { name: 'condition', label: msg('适用条件或例外'), value: initial.condition ?? '', placeholder: msg('例如：普通双人对白；争执升级时除外') }
  ], msg('保存偏好'));
  if (!form) return;
  const scope = form.scope ?? initial.scope;
  await api(url, {
    method: 'POST',
    body: {
      ...form, scope, id: initial.id ?? opId(),
      expectedVersion: initial.version ?? 0, enabled: initial.enabled ?? true, source: initial.source
    }
  });
  toast(msg('偏好已保存 · ') + scopeLabel[scope]);
}

export function rememberFeedback(rule, stage, source) {
  if (!rule) return null;
  const pid = S.project.projectId;
  return h('button', {
    class: 'link small', text: msg('记为偏好'),
    onclick: e => act(e.currentTarget, () => preferenceDialog(pid, { rule, stage, source }))
  });
}

function suggestionPanel(url, data, stages, refresh) {
  const selected = new Set();
  const post = body => api(url, { method: 'POST', body });
  const job = data.analysis;
  const active = job && job.phase !== 'done';
  const phaseLabel = { create: msg('等待 Cindy 接单'), get: msg('正在连接 Cindy 任务'), send: msg('正在发送反馈'), watch: msg('等待 Agent 整理结果') };
  async function analyze() {
    const preview = await post({ action: 'preview' });
    if (!preview.rows.length) return toast(msg('暂无可整理的新反馈。需要至少两处独立来源，已处理的意见会跳过。'));
    const fields = [{ type: 'static', text: msg('以下 ') + preview.rows.length + msg(' 条反馈将交给 Cindy 的 OpenBacklot 任务模型。使用云端模型时，提供方会收到所列原话和来源信息。') },
      ...preview.rows.map(r => ({ type: 'quote', label: [r.label, r.stage, r.id, r.version].join(' · '), text: r.text }))];
    if (!await formDialog(msg('预览将发送的反馈'), fields, msg('确认并发送'))) return;
    await post({ action: 'analyze', fingerprint: preview.fingerprint });
    toast(msg('已提交整理任务')); refresh();
  }
  async function accept(items) {
    const promotion = items.some(x => x.scope === 'global');
    const fields = [
      promotion ? { type: 'static', text: msg('保存到本机工作区全部作品。请使用可跨作品复用的表述。') } :
        { name: 'scope', label: msg('保存范围'), type: 'select', options: Object.entries(scopeLabel) },
      { name: 'stage', label: msg('适用环节'), type: 'select', options: Object.entries(stages), value: items[0].stage },
      { name: 'rule', label: msg('以后怎么做'), type: 'textarea', required: true, value: items.map(x => x.rule).join('；') },
      { name: 'condition', label: msg('适用条件或例外'), value: [...new Set(items.map(x => x.condition).filter(Boolean))].join('；') }
    ];
    const form = await formDialog(items.length > 1 ? msg('合并为一条偏好') : msg('确认创作偏好'), fields, msg('保存偏好'));
    if (!form) return;
    await post({ ...form, scope: promotion ? 'global' : form.scope, action: 'confirm', ids: items.map(x => x.id), operationId: opId() });
    toast(msg('已保存偏好 · ') + scopeLabel[promotion ? 'global' : form.scope]); refresh();
  }
  const merge = h('button', {
    class: 'small', text: msg('合并所选建议'), disabled: true,
    onclick: e => act(e.currentTarget, () => accept(data.items.filter(x => selected.has(x.id))))
  });
  const cards = data.items.map(item => h('article', { class: 'card stack' },
    h('div', { class: 'row between' }, h('label', { class: 'row' },
      data.items.length > 1 ? h('input', {
        type: 'checkbox', 'aria-label': msg('选择合并 ') + item.rule,
        onchange: e => {
          if (e.target.checked) selected.add(item.id); else selected.delete(item.id);
          merge.disabled = selected.size < 2;
        }
      }) : null, h('b', { text: item.rule })), h('span', { class: 'badge', text: stages[item.stage] })),
    h('div', {
      class: 'small muted',
      text: item.scope === 'global' ? item.count + msg(' 部作品已采用 · 建议保存为全局')
        : item.count + msg(' 处独立反馈 · ') + (item.origin === 'agent' ? msg('Agent 归纳') : msg('建议用于本作品'))
    }),
    item.condition ? h('div', { class: 'small', text: msg('适用条件：') + item.condition }) : null,
    h('details', {}, h('summary', { text: item.scope === 'global' ? msg('查看作品依据') : msg('查看原话与版本') }),
      h('ul', {}, item.evidence.map(e => h('li', {}, h('span', { text: e.text }), h('div', {
        class: 'small muted',
        text: [e.label, e.number ? msg`第 ${e.number} 版` : null, e.version != null ? String(e.version).slice(0, 12) : null,
          e.start != null ? e.start + msg(' 秒') : null].filter(Boolean).join(' · ')
      }))))),
    h('div', { class: 'row' },
      h('button', { class: 'small primary', text: msg('编辑并确认'), onclick: e => act(e.currentTarget, () => accept([item])) }),
      h('button', {
        class: 'small', text: msg('忽略此建议'),
        onclick: e => act(e.currentTarget, async () => { await post({ action: 'ignore', ids: [item.id], operationId: opId() }); refresh(); })
      }))));
  return h('section', { class: 'stack' },
    h('div', { class: 'row between' }, h('h3', { text: msg('待确认建议') }), h('button', {
      class: 'small', text: data.enabled ? msg('关闭本作品整理') : msg('开启本作品整理'),
      onclick: e => act(e.currentTarget, async () => { await post({ action: 'configure', enabled: !data.enabled }); refresh(); })
    })),
    data.enabled ? h('div', { class: 'stack' },
      h('div', { class: 'row' }, h('button', { class: 'small', text: msg('让 Agent 整理反馈'), disabled: Boolean(active), onclick: e => act(e.currentTarget, analyze) }),
        job?.retryable ? h('button', { class: 'small', text: msg('重试原任务'), onclick: e => act(e.currentTarget, async () => { await post({ action: 'retry_analysis', key: job.id }); refresh(); }) }) : null),
      job ? h('small', {
        text: [job.error || (active ? phaseLabel[job.phase] : msg('本轮归纳完成，得到 ') + job.count + msg(' 条候选')),
          job.skipped ? job.skipped + msg(' 条未通过校验') : null, job.taskId && msg('Cindy 任务 ') + job.taskId].filter(Boolean).join(' · ')
      }) : null) : null,
    cards.length ? cards : h('p', { class: 'small muted', text: data.enabled ? msg('还没有待确认建议。两个独立镜头或文字任务出现相似意见后，可在这里核对原话。') : msg('本作品已关闭反馈整理，返修先例和型号实测记录也不再提示。') }),
    cards.length > 1 ? merge : null);
}

async function preferencesCard(pid) {
  const url = `/projects/${pid}/preferences`;
  const [preferences, suggestions] = await Promise.all([api(url), api(url + '/suggestions')]);
  const { items, stages } = preferences;
  const refresh = () => S.render?.({ quiet: true });
  function edit(initial) { return async e => act(e.currentTarget, async () => { await preferenceDialog(pid, initial); refresh(); }); }
  return h('section', { class: 'card stack', id: 'sec-preferences' },
    h('div', { class: 'row between' }, h('h2', { text: msg('创作偏好') }), h('button', { class: 'small', text: msg('新增偏好'), onclick: edit({}) })),
    suggestionPanel(url + '/suggestions', suggestions, stages, refresh),
    items.length ? items.map(p => h('div', { class: 'pref-item stack' },
      h('div', { class: 'row between' }, h('b', { text: p.rule }), h('span', { class: 'badge ' + (p.enabled ? 'ok' : ''), text: p.enabled ? msg('已启用') : msg('已停用') })),
      h('div', { class: 'small muted', text: [scopeLabel[p.scope], stages[p.stage], p.condition, 'v' + p.version].filter(Boolean).join(' · ') }),
      h('div', { class: 'row' }, h('button', { class: 'small', text: msg('编辑'), onclick: edit(p) }),
        p.scope === 'project' ? h('button', { class: 'small', text: msg('另存为全局偏好'), onclick: edit({ rule: p.rule, condition: p.condition, stage: p.stage, scope: 'global' }) }) : null,
        h('button', {
          class: 'small', text: p.enabled ? msg('停用') : msg('启用'),
          onclick: e => act(e.currentTarget, async () => { await api(url, { method: 'POST', body: { ...p, expectedVersion: p.version, enabled: !p.enabled } }); refresh(); })
        })))) : h('p', { class: 'muted', text: msg('还没有保存创作偏好。可以在这里新增，也可以从退回意见或镜头批注保存。') }));
}

const LEGACY_TIER_TO_PRESET = { beginner: 'one_click_auto', advanced: 'managed_fast', pro: 'precision_control' };
const PACE_PRESETS = [
  ['one_click_auto', msg('全自动导演'), msg('全自动导演：0 中途确认，由 Agent 自主完成并经整片匿名盲看后直出成片（兜底镜头如实标注）。')],
  ['managed_fast', msg('联合导演'), msg('联合导演：仅开拍前 1 次定调确认角色与画风，之后全自动拍完并经整片盲看交付。')],
  ['precision_control', msg('专业制作'), msg('专业制作：每一步文字稿和每一镜均由你手动采纳。')]
];
const PRESET_NAMES = {
  one_click_auto: msg('全自动导演'),
  quick_shoot: msg('快速试拍（跳过设定阻塞）'),
  managed_fast: msg('联合导演'),
  first_frame_calibrated: msg('首帧构图锁位版'),
  precision_control: msg('专业制作'),
  strict_local: msg('严格本地隐私版'),
  cinema_quality: msg('影视精品版')
};

function shotOptionsCard(projectId, shotOptions, automationOptions, autonomy, policies) {
  const merged = { ...shotOptions, ...automationOptions };
  const toggleSpecs = [
    ['autoAdvance', msg('规则通过后自动推进计划'), msg('跳过中间确认暂停，直接把审校通过的环节交由后续步骤继续')],
    ['exemptTransient', msg('限流/超时等瞬时失败不消耗单镜自主额度'), msg('网络波动或并发限流时自动豁免重试，不占用正常返修次数')],
    ['autoAdopt', msg('一致率达标时自动采纳常规审片通过镜头'), autonomy?.message ? msg('要求 ≥10 组样本且 ≥80% 一致率（当前：') + autonomy.message + '）' : msg('要求 ≥10 组样本且 ≥80% 一致率')]
  ];
  const toggleList = h('div', { class: 'setting-toggles' }, toggleSpecs.map(([name, title, desc]) => {
    const box = h('input', { type: 'checkbox', class: 'check', checked: Boolean(merged[name]) });
    box.addEventListener('change', async () => {
      const enabled = box.checked;
      box.disabled = true;
      try { const saved = await api('/shot-options', { method: 'POST', body: { projectId, name, enabled } }); box.checked = saved[name]; toast(msg('策略已保存')); }
      catch (error) { box.checked = !enabled; showError(error); }
      finally { box.disabled = false; }
    });
    return h('label', { class: 'setting-toggle-row' },
      box,
      h('span', { class: 'setting-toggle-text' }, h('b', { text: title }), h('small', { text: desc })));
  }));

  const savePolicy = async (el, body, onError) => {
    el.disabled = true;
    try { await api(`/projects/${encodeURIComponent(projectId)}/policies`, { method: 'POST', body }); toast(msg('策略已保存')); }
    catch (error) { onError?.(); showError(error); }
    finally { el.disabled = false; }
  };

  const policySelect = (label, options, value, onSave) => {
    let current = String(value);
    const sel = h('select', {}, options.map(([v, t]) => h('option', { value: String(v), text: t, selected: String(v) === current })));
    sel.addEventListener('change', async () => {
      const prev = current;
      const next = sel.value;
      let ok = true;
      await savePolicy(sel, onSave(next), () => { ok = false; sel.value = prev; });
      if (ok) current = next;
    });
    return h('label', { class: 'field' }, h('span', { text: label }), sel);
  };

  const policyToggle = (label, value, onSave) => {
    const box = h('input', { type: 'checkbox', class: 'check', checked: Boolean(value) });
    box.addEventListener('change', () => {
      const enabled = box.checked;
      savePolicy(box, onSave(enabled), () => { box.checked = !enabled; });
    });
    return h('label', { class: 'setting-toggle-row policy-toggle' },
      box,
      h('span', { class: 'setting-toggle-text' }, h('b', { text: label })));
  };

  const group = (title, hint, fields, cls = '') => h('details', { class: 'settings-group', 'data-keep': 'policies-' + title },
    h('summary', { class: 'settings-group-head' }, h('strong', { text: title }), h('small', { text: hint }), icon('chevron')),
    h('div', { class: 'settings-fields' + (cls ? ' ' + cls : '') }, fields));

  const p = policies ?? {};
  const policySections = policies ? h('div', { class: 'settings-groups' },
    group(msg('首帧与白模预演'), msg('首帧锁位、Blender 视频白模与触发阈值'), [
      policySelect(msg('首帧图模式'), [
        ['off', msg('关闭首帧图')],
        ['independent_only', msg('仅独立起幅镜头出首帧')],
        ['on', msg('全部镜头出首帧图')]
      ], p.firstFramePolicy?.mode ?? 'off', v => ({ firstFramePolicy: { mode: v } })),
      policySelect(msg('首帧白模图（静帧锁位）'), [
        ['disabled', msg('关闭首帧白模图')],
        ['complex_shots', msg('复杂镜头先出首帧白模')],
        ['on', msg('全部首帧镜头均出首帧白模')]
      ], p.firstFramePolicy?.stillMode ?? 'disabled', v => ({ firstFramePolicy: { stillMode: v } })),
      policySelect(msg('Blender 视频白模（仅视频阶段）'), [
        ['disabled', msg('禁用白模视频')],
        ['on_failure', msg('空间审片失败达阈值触发')],
        ['complex_shots', msg('复杂多人/运镜镜头前置预演')],
        ['always', msg('每镜均先出白模视频')]
      ], p.previzPolicy?.videoMode ?? 'disabled', v => ({ previzPolicy: { videoMode: v } })),
      policySelect(msg('空间失败触发白模阈值'), [
        ['1', msg('1 次')], ['2', msg('2 次（默认）')], ['3', msg('3 次')]
      ], p.previzPolicy?.spatialFailThreshold ?? 2, v => ({ previzPolicy: { spatialFailThreshold: Number(v) } }))
    ]),
    group(msg('参考设定与素材'), msg('本地素材、角色三视图和场景机位'), [
      policySelect(msg('本地素材策略'), [
        ['prefer_local', msg('优先本地，缺失时 AI 补齐')],
        ['strict_local_only', msg('严格仅用本地（不自动 AI 生图）')],
        ['ai_always', msg('统一按设定 AI 生图')]
      ], p.localAssetPolicy?.mode ?? 'prefer_local', v => ({ localAssetPolicy: { mode: v } })),
      policySelect(msg('角色多视图（三视图）'), [
        ['off', msg('按需手出（不前置拦停）')],
        ['lead_only', msg('广角/全景前补齐主角多视图')],
        ['all', msg('广角/全景前补齐全部角色多视图')]
      ], p.assetPrepPolicy?.sheetMode ?? 'off', v => ({ assetPrepPolicy: { sheetMode: v } })),
      policySelect(msg('场景机位图策略'), [
        ['by_shot', msg('按分镜指定机位补齐机位图')],
        ['main_only', msg('缺机位图时优先复用主场景图')]
      ], p.assetPrepPolicy?.sceneViewMode ?? 'by_shot', v => ({ assetPrepPolicy: { sceneViewMode: v } })),
      policySelect(msg('缺设定图时处理'), [
        ['block', msg('先补齐并采纳定妆/场景图再拍（默认）')],
        ['text_fallback', msg('快速试拍：改用文字锚定直接出片')]
      ], p.assetPrepPolicy?.missingRefMode ?? 'block', v => ({ assetPrepPolicy: { missingRefMode: v } })),
      policySelect(msg('角色与场景图片用谁的'), [
        ['ask', msg('设定库定稿后问我一次（默认）')],
        ['ai', msg('全部由 AI 生成')],
        ['own', msg('全部用我自己的素材')],
        ['mixed', msg('我提供一部分，其余 AI 生成')]
      ], p.assetPrepPolicy?.ownAssets ?? 'ask', v => ({ assetPrepPolicy: { ownAssets: v } })),
      policySelect(msg('定妆图何时可用于出片'), [
        ['user', msg('我确认后才用（默认）')],
        ['auto', msg('Agent 审片通过就用')]
      ], p.assetPrepPolicy?.castReview ?? 'user', v => ({ assetPrepPolicy: { castReview: v } }))
    ], 'cols-3'),
    group(msg('拍摄与审核'), msg('单镜额度、审核节点、并发与模型选择'), [
      policySelect(msg('单镜自主出片上限'), [
        ['1', msg('1 次')], ['3', msg('3 次（默认）')], ['5', msg('5 次')], ['8', msg('8 次')], ['10', msg('10 次')]
      ], p.retryPolicy?.shotChances ?? 3, v => ({ retryPolicy: { shotChances: Number(v) } })),
      policySelect(msg('开拍前试拍选镜策略'), [
        ['none', msg('不试拍（直接全集）')],
        ['smart', msg('智能试拍（自动挑高风险代表镜，推荐）')],
        ['first', msg('先试拍第 1 镜')]
      ], p.planDefaults?.sampleMode === 'custom' ? 'none' : (p.planDefaults?.sampleMode ?? 'none'), v => ({ planDefaults: { sampleMode: v } })),
      policySelect(msg('开拍前细粒度校准闸门'), [
        ['none', msg('零停顿全自动到底（筹备完直接开拍）')],
        ['visual_lock', msg('先出角色定妆照，看图确认 1 次再全自动拍视频（推荐）')],
        ['bible_only', msg('筹备定调后暂停 1 次校准模型/音色/机位')],
        ['bible_and_sample', msg('筹备校准 1 次 + 试拍第 1 镜确认后再全集')]
      ], p.planDefaults?.calibrationMode ?? 'none', v => ({ planDefaults: { calibrationMode: v } })),
      policySelect(msg('托管审核确认粒度'), [
        ['minimal', msg('仅开局与最终成片送审')],
        ['milestones', msg('关键里程碑确认（试拍/阶段交付）')],
        ['every_step', msg('每步正文/分镜先送审再推进')]
      ], p.planDefaults?.reviewMode ?? 'minimal', v => ({ planDefaults: { reviewMode: v } })),
      policySelect(msg('6 维美学评分卡硬门禁'), [
        ['false', msg('关闭（仅作审片参考）')],
        ['true', msg('开启（低分维度自动判退并生成返修方案）')]
      ], String(Boolean(p.planDefaults?.aestheticGate)), v => ({ planDefaults: { aestheticGate: v === 'true' } })),
      policySelect(msg('场景分机位规划模板'), [
        ['auto', msg('随剧本动态生成机位')],
        ['master_only', msg('每场仅主场景定调图')],
        ['shot_reverse', msg('主场景 + 正反打机位')],
        ['full_coverage', msg('主全景 + 正反打 + 关键特写')]
      ], p.planDefaults?.sceneViewTemplate ?? 'auto', v => ({ planDefaults: { sceneViewTemplate: v } })),
      policySelect(msg('分镜并发合批策略'), [
        ['auto', msg('随模型能力自动决定')],
        ['force_single', msg('逐镜单独生成（最高可控性）')],
        ['prefer_batch', msg('优先同场景并发生成')]
      ], p.planDefaults?.batchPolicy ?? 'auto', v => ({ planDefaults: { batchPolicy: v } })),
      policySelect(msg('独立镜头并发数'), [
        ['1', msg('1 镜（严格串行）')],
        ['2', msg('2 镜并行')],
        ['3', msg('3 镜并行（默认，不依赖上一镜尾帧的镜头同时出片）')],
        ['4', msg('4 镜并行')],
        ['6', msg('6 镜并行（高吞吐）')]
      ], String(p.planDefaults?.parallelShots ?? 3), v => ({ planDefaults: { parallelShots: Number(v) } })),
      policySelect(msg('长对话处理方式'), [
        ['delegate', msg('转给独立任务（默认，减少重复读取上下文）')],
        ['warn', msg('只提醒，允许在当前对话继续')]
      ], p.planDefaults?.mainChatGuard ?? 'delegate', v => ({ planDefaults: { mainChatGuard: v } })),
      policySelect(msg('多模型智能路由矩阵'), [
        ['false', msg('关闭（统一使用所选默认出片模型）')],
        ['true', msg('开启（按打斗/对白/连场风险自动推荐最优视频模型）')]
      ], String(Boolean(p.planDefaults?.multiModelRouting)), v => ({ planDefaults: { multiModelRouting: v === 'true' } })),
      policySelect(msg('专业创作建议'), [
        ['true', msg('开启（命中时随分镜指南给一条可跳过的建议，标明是否试过片）')],
        ['false', msg('关闭（不再附带创作建议）')]
      ], String(p.planDefaults?.craftAdvice !== false), v => ({ planDefaults: { craftAdvice: v === 'true' } }))
    ]),
    group(msg('成片规格与剪辑'), msg('画幅、字幕、剪辑取舍和交付渠道'), [
      policySelect(msg('默认成片画幅'), [
        ['portrait', msg('竖屏 9:16（720×1280）')],
        ['landscape', msg('横屏 16:9（1280×720）')],
        ['cinema_21_9', msg('电影宽银幕 21:9（1680×720）')],
        ['square', msg('方形 1:1（720×720）')]
      ], p.planDefaults?.aspectRatio ?? 'portrait', v => ({ planDefaults: { aspectRatio: v } })),
      policySelect(msg('异比例镜头画幅适配'), [
        ['pad', msg('完整保留画面（黑边填充，默认）')],
        ['crop', msg('居中裁切满屏（无黑边）')]
      ], p.planDefaults?.aspectFit ?? 'pad', v => ({ planDefaults: { aspectFit: v } })),
      policySelect(msg('成片字幕封装模式'), [
        ['soft_srt', msg('合成软字幕轨 + 外挂 .srt 文件')],
        ['burn_in', msg('烧录硬字幕到画面 + .srt 文件（推荐发手机）')],
        ['srt_only', msg('仅导出外挂 .srt 字幕')],
        ['none', msg('不输出字幕')]
      ], p.planDefaults?.subtitleMode ?? 'soft_srt', v => ({ planDefaults: { subtitleMode: v } })),
      policySelect(msg('Murch 剪辑选片权重'), [
        ['emotion_first', msg('情感与表演优先（Murch 向上牺牲，推荐）')],
        ['balanced', msg('情感与连续性平衡（默认）')],
        ['continuity_strict', msg('严格物理连续性优先')]
      ], p.planDefaults?.murchPriority ?? 'balanced', v => ({ planDefaults: { murchPriority: v } })),
      policySelect(msg('交付渠道与合规模板'), [
        ['cn-microdrama-vertical', msg('国内竖屏微短剧（抖音/红果 9:16）')],
        ['global-vertical-ott', msg('出海竖屏短剧（ReelShort/TikTok 9:16）')],
        ['broadcast-ebu-r128', msg('广电/长视频母版（16:9 EBU R128）')],
        ['preview-internal', msg('内部试剪预览（快速核验）')]
      ], p.planDefaults?.deliveryProfile ?? 'cn-microdrama-vertical', v => ({ planDefaults: { deliveryProfile: v } }))
    ]),
    group(msg('对白与混音'), msg('配音、环境声和整集响度'), [
      policySelect(msg('对白发声主策略'), [
        ['auto', msg('优先模型原生人声，缺口本机补音')],
        ['native_audio', msg('强制视频模型原生同期人声')],
        ['tts_dub', msg('统一后期外挂配音对齐')]
      ], p.planDefaults?.dialoguePolicy ?? 'auto', v => ({ planDefaults: { dialoguePolicy: v } })),
      policySelect(msg('整集对白音轨策略'), [
        ['original', msg('沿用已有配音或原声')],
        ['local', msg('缺配音时用本机系统语音')]
      ], p.planDefaults?.voiceMode ?? 'original', v => ({ planDefaults: { voiceMode: v } })),
      policySelect(msg('外挂配音混音方式'), [
        ['replace', msg('替换原片声音（默认）')],
        ['duck', msg('压低原片环境声并平滑混入（推荐）')],
        ['keep_ambient', msg('保留较多原片环境声并混入配音')]
      ], p.planDefaults?.voiceMix ?? 'replace', v => ({ planDefaults: { voiceMix: v } })),
      policySelect(msg('整集成片响度均衡'), [
        ['false', msg('保持原始音量（默认）')],
        ['true', msg('开启 EBU R128 响度统一（-16 LUFS）')]
      ], String(Boolean(p.planDefaults?.loudnorm)), v => ({ planDefaults: { loudnorm: v === 'true' } }))
    ]),
    group(msg('画面与服装'), msg('视觉风格、角色外貌与服装一致性'), [
      policySelect(msg('默认画面媒介基调'), [
        ['', msg('随创意或剧本自由发挥')],
        ['真人电影感实拍', msg('真人电影感实拍')],
        ['2D韩漫厚涂', msg('2D 韩漫厚涂')],
        ['3D虚幻写实CG', msg('3D 虚幻写实 CG')],
        ['日系赛璐璐动画', msg('日系赛璐璐动画')],
        ['复古港风胶片', msg('复古港风胶片')],
        ['新中式国风', msg('新中式国风')]
      ], p.planDefaults?.mediaStylePreset?.medium ?? '', v => ({ planDefaults: { mediaStylePreset: { medium: v } } })),
      policyToggle(msg('锁定角色服装与外貌'), Boolean(p.planDefaults?.mediaStylePreset?.costumeLock), v => ({ planDefaults: { mediaStylePreset: { costumeLock: v } } }))
    ]),
    group(msg('自动化与重试'), msg('自动推进、失败豁免和镜头采纳'), [toggleList])
  ) : toggleList;

  const presetId = p.kickoff?.preset ?? (p.kickoff?.tier ? LEGACY_TIER_TO_PRESET[p.kickoff.tier] : null);
  const presetLabel = presetId ? (PRESET_NAMES[presetId] ?? presetId) : null;
  const presetBadge = presetLabel
    ? h('span', { class: 'badge info', text: msg('协作节奏 · ') + presetLabel + (p.kickoff?.localOnly ? msg(' · 只用本地素材') : '') })
    : (p.kickoff?.localOnly ? h('span', { class: 'badge info', text: msg('只用本地素材') }) : null);
  const applyKickoff = async (el, body, done) => {
    el.disabled = true;
    try { await api(`/projects/${projectId}/kickoff`, { method: 'POST', body }); toast(done); S.render?.({ quiet: true }); }
    catch (error) { if (el.type === 'checkbox') el.checked = !el.checked; showError(error); }
    finally { el.disabled = false; }
  };
  const localBox = h('input', { type: 'checkbox', class: 'check', checked: Boolean(p.kickoff?.localOnly) });
  localBox.addEventListener('change', () => applyKickoff(localBox, { localOnly: localBox.checked }, localBox.checked ? msg('已改为只用本地素材，不外发') : msg('已允许按需使用 AI 生成')));
  const paceRow = h('div', { class: 'stack settings-pace' },
    h('div', { class: 'pace-options', role: 'group', 'aria-label': msg('选择协作节奏') }, PACE_PRESETS.map(([id, label, desc]) => h('button', {
      type: 'button', 'aria-pressed': String(presetId === id), title: desc,
      onclick: async e => {
        const btn = e.currentTarget;
        if (!await confirmDialog(msg('切换到「') + label + '」', desc + msg(' 切换会把下面的素材、画面、预算和审核节点重置为该预设的起始值；已经做好的内容不受影响，只影响还没做的步骤。'), msg('切换'))) return;
        applyKickoff(btn, { preset: id }, msg('已切换到「') + label + '」');
      }
    }, h('b', { text: label }), h('span', { text: {
      one_click_auto: msg('全程自动制作与审片'), managed_fast: msg('确认角色与画风后自动制作'), precision_control: msg('逐稿、逐镜由你采纳')
    }[id] })))),
    h('label', { class: 'setting-toggle-row' }, localBox, h('span', { text: msg('只用本地素材，不外发') })));
  return h('section', { class: 'card stack', id: 'sec-shot-options' },
    h('div', { class: 'row between' },
      h('div', { class: 'row' }, h('h2', { text: msg('协作节奏') }), PACE_PRESETS.some(([id]) => id === presetId) ? null : presetBadge),
      h('a', { class: 'small btn', href: `#/p/${projectId}/kickoff`, text: msg('打开开局设置') })),
    paceRow,
    h('h3', { class: 'settings-caption', text: msg('制作细项') }), policySections);
}

export async function moveDialog(p) {
  const form = await formDialog(msg`迁移「${p.title}」`, [
    { name: 'path', label: msg('新文件夹的完整路径（尚不存在，父目录须已存在）'), required: true, value: p.path.replace(/[^/\\]+$/, '') + p.title },
    { type: 'static', text: msg('整个文件夹（含历史版本与素材）搬到新位置，作品 ID 不变。有 Agent 正在处理任务时不能迁移。') }
  ], msg('迁移'));
  if (!form) return false;
  try {
    const res = await api(`/projects/${p.projectId}/move`, { method: 'POST', body: { path: form.path.trim() } });
    S.projects = []; toast(msg('已迁移到 ') + res.path); S.render?.(); return true;
  } catch (error) { showError(error); return false; }
}

export async function deleteDialog(p) {
  if (!p.available) {
    if (!await confirmDialog(msg('从列表移除作品'), msg`「${p.title}」的文件夹已不在原位置。确认从作品列表移除？`, msg('移除'), { danger: true })) return false;
    try { await api(`/projects/${p.projectId}/delete`, { method: 'POST', body: { mode: 'forget' } }); S.projects = []; toast(msg('已从列表移除')); go('#/'); return true; }
    catch (error) { showError(error); return false; }
  }
  const same = v => v.normalize('NFC').trim() === p.title.normalize('NFC').trim();
  const mode = h('select', {}, h('option', { value: 'trash', text: msg('移到回收站（可恢复）') }), h('option', { value: 'forget', text: msg('只从作品列表移除，文件夹留在原处') }));
  const input = h('input', { placeholder: msg('在这里输入作品名'), autocomplete: 'off' });
  const hint = h('p', { class: 'muted small' });
  const ok = h('button', { class: 'danger', type: 'submit', text: msg('删除') });
  const confirmRow = h('label', { class: 'field' }, h('span', {}, msg('请输入作品名 '), h('b', { text: p.title }), msg(' 确认')), input);
  const paint = () => {
    const trash = mode.value === 'trash';
    confirmRow.hidden = !trash;
    const match = same(input.value);
    ok.disabled = trash && !match;
    ok.textContent = trash ? msg('移到回收站') : msg('从列表移除');
    hint.textContent = !trash ? msg`文件夹保留在 ${p.path}，之后可用“打开已有项目”重新打开。`
      : match ? msg('确认后整个文件夹移到工作区回收站，需要时用“打开已有项目”打开即可恢复。')
      : input.value ? msg('作品名还不一致。') : msg('有 Agent 正在处理任务时不能删除。');
  };
  for (const ev of ['input', 'change', 'compositionend']) { input.addEventListener(ev, paint); mode.addEventListener(ev, paint); }
  const form = h('form', { class: 'stack' }, h('h2', { text: msg`删除「${p.title}」` }),
    h('label', { class: 'field' }, h('span', { text: msg('删除方式') }), mode), confirmRow, hint,
    h('div', { class: 'dialog-actions' }, h('button', { type: 'button', text: msg('取消'), onclick: () => dialog.close() }), ok));
  const dialog = h('dialog', {}, form);
  paint();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => { dialog.remove(); resolve(false); });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const trash = mode.value === 'trash';
      if (trash && !same(input.value)) { paint(); input.focus(); return; }
      ok.disabled = true; ok.textContent = msg('处理中…');
      try {
        const res = await api(`/projects/${p.projectId}/delete`, { method: 'POST', body: trash ? { mode: 'trash', confirmTitle: p.title } : { mode: 'forget' } });
        resolve(true); dialog.close();
        S.projects = []; toast(res.trashedTo ? msg('已移到回收站：') + res.trashedTo : msg('已从列表移除')); go('#/');
      } catch (error) { showError(error); paint(); }
    });
    document.body.append(dialog); dialog.showModal(); input.focus();
  });
}

function setChildren(el, ...nodes) {
  if (typeof el.replaceChildren === 'function') {
    el.replaceChildren(...nodes);
  } else {
    if (Array.isArray(el.children)) el.children.length = 0;
    else el.textContent = '';
    el.append?.(...nodes);
  }
}

function fmtBytes(n) {
  const bytes = Number(n) || 0;
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) { val /= 1024; i++; }
  return `${val >= 100 ? Math.round(val) : val.toFixed(1)} ${units[i]}`;
}

function projectStorageCard(pid) {
  const card = h('section', { class: 'card flat stack', id: 'project-storage' });
  let busy = false;
  let data = null;

  const paint = () => {
    if (!data) {
      setChildren(card,
        h('h2', { text: msg('工程存储与缓存') }),
        h('p', { class: 'muted small', text: msg('正在统计本作品占用空间…') })
      );
      return;
    }
    const safeBytes = (data.staging?.staleBytes ?? 0) + (data.cache?.bytes ?? 0);
    const retiredBytes = data.retiredMedia?.bytes ?? 0;
    const retiredCount = data.retiredMedia?.files ?? 0;
    const runGc = async (opts, label) => {
      if (busy) return;
      if (opts.cleanRetiredMedia) {
        const preview = await api(`/projects/${pid}/storage/gc`, { method: 'POST', body: { ...opts, dryRun: true } }).catch(err => { showError(err); return null; });
        if (!preview) return;
        if (!preview.freedFiles) { toast(msg('没有可回收的历史废弃候选')); return; }
        const ok = await confirmDialog(
          msg('深度清理历史废弃候选'),
          msg`将释放约 ${fmtBytes(preview.freedBytes)}（${preview.freedFiles} 个文件），仅删除已被替代或退回且不再被任何时间线/成片引用的旧版本；原片、已采纳版本和当前候选均受保护。确认继续？`,
          msg('确认清理'),
          { danger: true }
        );
        if (!ok) return;
      }
      busy = true;
      paint();
      try {
        const res = await api(`/projects/${pid}/storage/gc`, { method: 'POST', body: { ...opts, dryRun: false } });
        if (res.after) data = res.after;
        toast(res.freedFiles ? msg`${label}：已释放 ${fmtBytes(res.freedBytes)}（${res.freedFiles} 个文件）` : msg('没有可清理的文件'));
      } catch (err) {
        showError(err);
      } finally {
        busy = false;
        paint();
      }
    };
    const refresh = async () => {
      if (busy) return;
      busy = true;
      paint();
      try { data = await api(`/projects/${pid}/storage`); }
      catch (err) { showError(err); }
      finally { busy = false; paint(); }
    };
    setChildren(card,
      h('div', { class: 'row between' },
        h('h2', { text: msg('工程存储与缓存') }),
        h('span', { class: 'muted small', text: msg`总计 ${fmtBytes(data.totalBytes)}` + (data.diskFreeBytes != null ? msg` · 磁盘剩余 ${fmtBytes(data.diskFreeBytes)}` : '') })),
      h('dl', { class: 'machine-facts' },
        h('dt', { text: msg('受保护核心资产') }),
        h('dd', { text: msg`${fmtBytes(data.protected?.bytes)}（${data.protected?.files ?? 0} 个文件：原片、定稿、已采纳与当前候选）` }),
        h('dt', { text: msg('可重建缓存') }),
        h('dd', { text: msg`${fmtBytes(data.cache?.bytes)}（${data.cache?.files ?? 0} 个文件：抽帧、预览与审片缓存）` }),
        h('dt', { text: msg('临时渲染目录') }),
        h('dd', { text: msg`${fmtBytes(data.staging?.bytes)}（其中超期可清理 ${fmtBytes(data.staging?.staleBytes)}）` }),
        h('dt', { text: msg('未引用废弃历史候选') }),
        h('dd', { text: msg`${fmtBytes(retiredBytes)}（${retiredCount} 个文件）` })),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'small', disabled: busy, text: msg('重新盘点'), onclick: refresh }),
        h('button', {
          type: 'button', class: 'small primary', disabled: busy || safeBytes <= 0,
          text: msg`清理缓存与超期临时文件（${fmtBytes(safeBytes)}）`,
          onclick: () => runGc({ cleanStaleStaging: true, cleanCache: true, cleanRetiredMedia: false, minCacheAgeMs: 0 }, msg('清理缓存完成'))
        }),
        h('button', {
          type: 'button', class: 'small danger', disabled: busy || retiredCount <= 0,
          text: msg`清理废弃历史候选（${fmtBytes(retiredBytes)}）`,
          onclick: () => runGc({ cleanStaleStaging: true, cleanCache: false, cleanRetiredMedia: true }, msg('深度清理完成'))
        }))
    );
  };

  paint();
  api(`/projects/${pid}/storage`).then(res => { data = res; paint(); }).catch(() => {
    setChildren(card, h('h2', { text: msg('工程存储与缓存') }), h('p', { class: 'muted small', text: msg('暂时无法读取存储统计。') }));
  });
  return card;
}

function workspaceStorageCard() {
  const card = h('section', { class: 'card flat stack', id: 'workspace-storage' });
  let busy = false;
  let data = null;
  let expanded = false;

  const paint = () => {
    if (!data) {
      setChildren(card,
        h('h2', { text: msg('工作区存储概览') }),
        h('p', { class: 'muted small', text: msg('正在统计各作品空间占用…') })
      );
      return;
    }
    const all = data.projects || [];
    const shown = expanded ? all : all.slice(0, 6);
    const safeBytes = data.reclaimableBytes ?? 0;
    const retiredBytes = data.retiredMediaBytes ?? 0;

    const refresh = async () => {
      if (busy) return;
      busy = true;
      paint();
      try { data = await api('/workspace/storage'); }
      catch (err) { showError(err); }
      finally { busy = false; paint(); }
    };

    const runWorkspaceGc = async (opts, label) => {
      if (busy) return;
      if (opts.cleanRetiredMedia) {
        const preview = await api('/workspace/storage/gc', { method: 'POST', body: { ...opts, dryRun: true } }).catch(err => { showError(err); return null; });
        if (!preview) return;
        if (!preview.freedFiles) { toast(msg('没有可回收的历史废弃候选')); return; }
        const ok = await confirmDialog(
          msg('一键深度清理全部废弃历史候选'),
          msg`将清理 ${preview.cleanedProjects} 部作品中约 ${fmtBytes(preview.freedBytes)}（${preview.freedFiles} 个文件），仅删除已被替代或退回且不再被任何时间线/成片引用的旧版本；所有原片、已采纳版本和当前候选均受保护。确认继续？`,
          msg('确认清理'),
          { danger: true }
        );
        if (!ok) return;
      }
      busy = true;
      paint();
      try {
        const res = await api('/workspace/storage/gc', { method: 'POST', body: { ...opts, dryRun: false } });
        if (res.after) data = res.after;
        toast(res.freedFiles
          ? msg`${label}：已清理 ${res.cleanedProjects} 部作品，释放 ${fmtBytes(res.freedBytes)}（${res.freedFiles} 个文件）`
          : msg('没有可清理的文件'));
      } catch (err) {
        showError(err);
      } finally {
        busy = false;
        paint();
      }
    };

    const runSingleProjectCacheGc = async (p) => {
      if (busy) return;
      busy = true;
      paint();
      try {
        const res = await api(`/projects/${p.projectId}/storage/gc`, {
          method: 'POST',
          body: { dryRun: false, cleanStaleStaging: true, cleanCache: true, cleanRetiredMedia: false, minCacheAgeMs: 0 }
        });
        toast(res.freedFiles
          ? msg`已清理「${p.title}」缓存：释放 ${fmtBytes(res.freedBytes)}（${res.freedFiles} 个文件）`
          : msg`「${p.title}」没有可清理的缓存`);
        data = await api('/workspace/storage');
      } catch (err) {
        showError(err);
      } finally {
        busy = false;
        paint();
      }
    };

    setChildren(card,
      h('div', { class: 'row between' },
        h('h2', { text: msg('工作区存储概览') }),
        h('span', {
          class: 'muted small',
          text: msg`${data.projectCount} 部作品 · 共 ${fmtBytes(data.totalBytes)} · 可安全回收 ${fmtBytes(safeBytes)}`
            + (data.diskFreeBytes != null ? msg` · 磁盘剩余 ${fmtBytes(data.diskFreeBytes)}` : '')
        })),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'small', disabled: busy, text: busy ? msg('处理中…') : msg('重新盘点'), onclick: refresh }),
        h('button', {
          type: 'button', class: 'small primary', disabled: busy || safeBytes <= 0,
          text: msg`一键清理全部缓存与超期临时（${fmtBytes(safeBytes)}）`,
          onclick: () => runWorkspaceGc({ cleanStaleStaging: true, cleanCache: true, cleanRetiredMedia: false, minCacheAgeMs: 0 }, msg('工作区缓存清理完成'))
        }),
        retiredBytes > 0 ? h('button', {
          type: 'button', class: 'small danger', disabled: busy,
          text: msg`一键清理废弃历史候选（${fmtBytes(retiredBytes)}）`,
          onclick: () => runWorkspaceGc({ cleanStaleStaging: true, cleanCache: false, cleanRetiredMedia: true }, msg('工作区深度清理完成'))
        }) : null),
      shown.length
        ? h('dl', { class: 'machine-facts' }, ...shown.flatMap(p => [
            h('dt', {}, h('a', { href: `#/p/${p.projectId}/settings?section=location`, text: p.title })),
            h('dd', { class: 'row between' },
              h('span', { text: msg`${fmtBytes(p.totalBytes)}（缓存与超期临时 ${fmtBytes(p.reclaimableBytes)}，废弃候选 ${fmtBytes(p.retiredMediaBytes)}）` }),
              p.reclaimableBytes > 0 ? h('button', {
                type: 'button', class: 'small', disabled: busy,
                text: msg('清理缓存'),
                onclick: () => runSingleProjectCacheGc(p)
              }) : null)
          ]))
        : h('p', { class: 'muted small', text: msg('当前工作区还没有作品。') }),
      all.length > 6 ? h('div', { class: 'row' },
        h('button', {
          type: 'button', class: 'link small',
          text: expanded ? msg('收起，仅显示前 6 部') : msg`展开全部 ${all.length} 部作品`,
          onclick: () => { expanded = !expanded; paint(); }
        })) : null
    );
  };

  paint();
  api('/workspace/storage').then(res => { data = res; paint(); }).catch(() => {
    setChildren(card, h('h2', { text: msg('工作区存储概览') }), h('p', { class: 'muted small', text: msg('暂时无法读取工作区存储统计。') }));
  });
  return card;
}

function projectLocationCard() {
  const p = { projectId: S.project.projectId, title: S.project.title, path: S.project.path, available: true };
  return h('section', { class: 'card flat stack', id: 'project-location' }, h('h2', { text: msg('作品位置') }),
    h('p', { class: 'small' }, msg('当前位置：'), h('code', { text: p.path }), ' ',
      h('button', { class: 'link small', text: msg('在文件夹中显示'), onclick: () => api(`/projects/${p.projectId}/reveal`, { method: 'POST', body: {} }).catch(showError) })),
    h('div', { class: 'row' },
      h('a', { class: 'btn', href: `/api/projects/${encodeURIComponent(p.projectId)}/share-bundle`, download: '', text: msg('导出脱敏分享包 (.ob.zip)') }),
      h('button', { text: msg('迁移作品'), onclick: () => moveDialog(p) }),
      h('button', { class: 'danger', text: msg('删除作品'), onclick: () => deleteDialog(p) })));
}

const LOCATION = { local: msg('本机执行'), cloud: msg('云端生成'), unknown: msg('执行位置未知') };
const MANUAL = { voice: msg('人工导入音轨'), review: msg('人工复核') };
const FALLBACK_STEPS = ['image', 'video', 'voice'];
const SOURCE_LABEL = { call: msg('本次指定'), task: msg('任务快照'), project: msg('项目覆盖'), workspace: msg('工作区默认'), backup: msg('备选路线'), fallback: msg('回退 MCP') };
export const routeKey = v => !v ? '' : v.host && !v.method ? 'agent:' + v.host : v.method === 'manual' ? 'manual' : v.method === 'host-evidence' ? 'host-evidence' : v.method === 'agent-auto' ? 'agent-auto' : v.method === 'agent-route' ? `agent-route:${v.providerId || 'default'}|${v.modelId}` : v.method === 'local-engine' ? 'local:' + v.engine : v.method === 'http-endpoint' ? 'http:' + v.url : v.method === 'agent-mcp' ? 'mcp:' + v.server : `model:${v.host}|${v.providerId}|${v.modelId}`;

export const MCP_PRESET_MODELS = {
  video: [
    { id: 'video.seedance-2.5', label: 'Seedance 2.5 (video.seedance-2.5)' },
    { id: 'video.seedance-2.5-flash', label: 'Seedance 2.5 Flash (video.seedance-2.5-flash)' },
    { id: 'video.seedance-2.0', label: 'Seedance 2.0 / Fast (video.seedance-2.0)' },
    { id: 'video.kling-4.0', label: 'Kling 4.0 (video.kling-4.0)' },
    { id: 'video.kling-3.0', label: 'Kling 3.0 Omni (video.kling-3.0)' },
    { id: 'video.minimax-h3', label: 'MiniMax H3 (video.minimax-h3)' },
    { id: 'video.qwen-wan', label: msg('通义万相 Wan 2.5/2.6 (video.qwen-wan)') },
    { id: 'video.midjourney', label: msg('Midjourney 视频 (video.midjourney)') }
  ],
  image: [
    { id: 'image.seedream', label: 'Seedream 5.5/5 Pro/4.5/4.0 (image.seedream)' },
    { id: 'image.gpt', label: 'GPT Image (image.gpt)' },
    { id: 'image.nano-banana', label: 'Nano Banana 2.1 (image.nano-banana)' },
    { id: 'image.flux-2-pro', label: 'FLUX.2 Pro (image.flux-2-pro)' },
    { id: 'image.midjourney', label: 'Midjourney V8.2 (image.midjourney)' },
    { id: 'image.qwen-wan2.7', label: msg('通义万相 Wan 2.7 Pro (image.qwen-wan2.7)') },
    { id: 'image.qwen-3.0-pro', label: 'Qwen Image 3.0 Pro (image.qwen-3.0-pro)' },
    { id: 'image.novelai', label: 'NovelAI (image.novelai)' }
  ],
  voice: [
    { id: 'audio.volcengine-seed-audio', label: 'Seed Audio 1.0 (audio.volcengine-seed-audio)' },
    { id: 'audio.elevenlabs-dialogue', label: msg('ElevenLabs 对话与配音 (audio.elevenlabs-dialogue)') }
  ]
};

export function mcpModelOptions(capability, mcpCatalogs, server = 'mivo-tool') {
  const live = mcpCatalogs?.[server]?.[capability] ?? [];
  if (live.length) {
    return {
      synced: true,
      items: live.map(m => ({
        id: m.id,
        modelHint: m.modelHint || m.id,
        label: m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id
      }))
    };
  }
  return {
    synced: false,
    items: (MCP_PRESET_MODELS[capability] ?? []).map(m => ({ ...m, modelHint: m.id }))
  };
}

export function mcpSubmodelControl({
  capability, server = 'mivo-tool', currentValue = '', mcpCatalogs,
  saveOnInput = false, onSelect, className = 'small'
}) {
  const { synced, items } = mcpModelOptions(capability, mcpCatalogs, server);
  const val = String(currentValue || '').trim();
  const matched = items.find(m => m.id === val || m.modelHint === val);
  const isCustom = Boolean(val) && !matched;
  const sel = h('select', { class: className, 'aria-label': msg`${server} 子模型` },
    h('option', { value: '', text: msg('自动选择（不锁定子模型）'), selected: !val }),
    items.map(m => h('option', {
      value: m.id,
      text: synced ? m.label : msg`预设 · ${m.label}`,
      selected: matched?.id === m.id
    })),
    h('option', { value: '__custom__', text: msg('自定义输入…'), selected: isCustom }));

  const customInput = h('input', {
    class: className,
    'aria-label': msg`${server} 自定义能力 ID`,
    autocapitalize: 'none', spellcheck: 'false',
    value: isCustom ? val : '',
    placeholder: capability === 'video' ? msg('输入 Mivo 能力 ID，如 video.seedance-2.5') : msg('输入 Mivo 能力 ID')
  });
  const applyCustom = () => {
    const raw = customInput.value.trim();
    onSelect(raw, raw || undefined);
  };
  const customBtn = saveOnInput ? null : h('button', { type: 'button', class: className, text: msg('锁定模型'), onclick: applyCustom });
  const customRow = h('div', { class: 'row mcp-custom', hidden: !isCustom }, customInput, customBtn);

  sel.onchange = () => {
    if (sel.value === '__custom__') {
      customRow.hidden = false;
      customInput.focus();
      return;
    }
    customRow.hidden = true;
    const picked = items.find(m => m.id === sel.value);
    if (!picked) onSelect('', undefined);
    else onSelect(picked.modelHint || picked.id, picked.id);
  };
  if (saveOnInput) {
    customInput.oninput = () => applyCustom();
  } else {
    customInput.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); applyCustom(); }
    });
  }
  const sourceHint = h('span', {
    class: 'muted small',
    text: synced ? msg`已从 ${server} 同步 ${items.length} 个模型` : msg('当前显示常用预设，连接工具并获取模型后更新。')
  });
  return h('div', { class: 'stack small' }, sel, customRow, sourceHint);
}

export function routeOptions(capability, data) {
  if (capability === 'agent') return data.hosts.map(x => ({ key: 'agent:' + x.name, label: x.name + (data.hostsOnline.includes(x.name) ? msg('（在线）') : ''), value: { host: x.name } }));
  const out = [];
  for (const [host, caps] of Object.entries(data.catalogs)) for (const m of caps[capability]?.models ?? [])
    out.push({ key: `model:${host}|${m.providerId}|${m.id}`, label: msg`${host} · ${m.name}（${LOCATION[m.location]}）`, value: { method: 'host-model', host, modelId: m.id, providerId: m.providerId } });
  if (FALLBACK_STEPS.includes(capability)) {
    const server = data.fallback.value?.server ?? 'mivo-tool';
    out.push({ key: 'mcp:' + server, label: msg`Agent 的 MCP：${server}（云端生成）`, value: { method: 'agent-mcp', server } });
  }
  if (capability === 'voice') for (const { engine, label } of data.localEngines?.voice ?? []) {
    out.push({ key: 'local:' + engine, label: msg(label), value: { method: 'local-engine', engine } });
  }
  if (capability === 'review') {
    out.push({ key: 'agent-auto', label: msg('宿主 Agent 平台自主选模（推荐 · 按模态与镜头风险三级调度，零密钥配置）'), value: { method: 'agent-auto' } });
    for (const m of data.agentModels ?? []) {
      out.push({
        key: `agent-route:${m.providerId || 'default'}|${m.modelId}`,
        label: msg`指定平台大模型 · ${m.label || m.modelId}${m.supportsNativeAudiovisual ? msg(' [音画直读]') : ''}`,
        value: { method: 'agent-route', providerId: m.providerId || 'default', modelId: m.modelId, label: m.label || m.modelId, ...(m.agent && { agent: m.agent }) }
      });
    }
    out.push({ key: 'host-evidence', label: msg('当前 Agent 本机读片核验（支持整集托管，不外发）'), value: { method: 'host-evidence' } });
  }
  if (MANUAL[capability]) out.push({ key: 'manual', label: MANUAL[capability], value: { method: 'manual' } });
  return out;
}

let cachedLocalVoiceCatalog = null;
let localVoiceAuditionAudio = null;

function stopRouteVoiceAudition() {
  if (!localVoiceAuditionAudio) return;
  try {
    localVoiceAuditionAudio.pause();
    localVoiceAuditionAudio.removeAttribute('src');
    localVoiceAuditionAudio.load();
  } catch {}
  localVoiceAuditionAudio = null;
}

function kokoroVoiceGroupText(lang, gender) {
  if (lang === 'zh' && gender === 'female') return msg('中文女声');
  if (lang === 'zh' && gender === 'male') return msg('中文男声');
  if (lang === 'en-US' && gender === 'female') return msg('美式女声');
  if (lang === 'en-US' && gender === 'male') return msg('美式男声');
  if (lang === 'en-GB' && gender === 'female') return msg('英式女声');
  if (lang === 'en-GB' && gender === 'male') return msg('英式男声');
  return msg('其他音色');
}

function localVoiceOptionsForEngine(engine, catalog) {
  const groups = [];
  if (engine === 'kokoro') {
    const list = catalog?.kokoro?.available && Array.isArray(catalog.kokoro.voices) ? catalog.kokoro.voices : [];
    const buckets = new Map();
    for (const v of list) {
      const label = kokoroVoiceGroupText(v.lang, v.gender);
      if (!buckets.has(label)) buckets.set(label, []);
      buckets.get(label).push([v.id, `${label} ${v.name} (#${v.id})`]);
    }
    for (const [label, options] of buckets) groups.push({ label, options });
  } else if (engine === 'edge-tts') {
    const list = Array.isArray(catalog?.edgeTts?.voices) ? catalog.edgeTts.voices : [];
    if (list.length) groups.push({ label: 'edge-tts', options: list.map(v => [v.name, v.label || v.name]) });
  } else if (engine === 'macos-say') {
    const list = Array.isArray(catalog?.voices) ? catalog.voices : [];
    if (list.length) groups.push({ label: msg('系统语音'), options: list.map(v => [v.name, v.language ? `${v.name} (${v.language})` : v.name]) });
  }
  return groups;
}

function localVoiceSummaryText(engine, voice, catalog) {
  const raw = String(voice ?? '').trim();
  if (!raw) return msg('引擎默认音色');
  if (engine === 'kokoro') {
    const hit = catalog?.kokoro?.voices?.find(v => v.id === raw || v.code === raw);
    if (hit) return `${kokoroVoiceGroupText(hit.lang, hit.gender)} ${hit.name} (#${hit.id})`;
    return /^\d{1,5}$/.test(raw) ? '#' + raw : raw;
  }
  if (engine === 'edge-tts') {
    const hit = catalog?.edgeTts?.voices?.find(v => v.name === raw);
    if (hit?.label) return hit.label;
  }
  return raw;
}

function localVoiceFineControl({ engine, currentVoice, scope, pid, onSave }) {
  const CUSTOM = '__custom__';
  const voiceSel = h('select', { class: 'small', 'aria-label': msg('默认配音音色') });
  const customInput = h('input', {
    class: 'small',
    'aria-label': msg('自定义音色名称或编号'),
    maxlength: 80,
    placeholder: engine === 'kokoro' ? msg('输入 Kokoro 编号（如 3）') : engine === 'edge-tts' ? msg('输入音色名（如 zh-CN-XiaoxiaoNeural）') : msg('输入系统音色名称')
  });
  const saveCustomBtn = h('button', { type: 'button', class: 'small', text: msg('保存音色') });
  const customRow = h('div', { class: 'row mcp-custom', hidden: true }, customInput, saveCustomBtn);
  const auditionBtn = h('button', { type: 'button', class: 'small', text: msg('试听') });
  const summaryEl = h('span', { class: 'muted', text: localVoiceSummaryText(engine, currentVoice, cachedLocalVoiceCatalog) });

  const renderSelect = catalog => {
    const groups = localVoiceOptionsForEngine(engine, catalog);
    const cur = String(currentVoice ?? '').trim();
    summaryEl.textContent = localVoiceSummaryText(engine, cur, catalog);
    const valid = new Set(['']);
    const nodes = [h('option', { value: '', text: msg('引擎默认音色') })];
    for (const g of groups) {
      const og = h('optgroup', { label: g.label });
      for (const [val, label] of g.options) {
        valid.add(val);
        og.append(h('option', { value: val, text: label }));
      }
      nodes.push(og);
    }
    if (engine !== 'windows-sapi') nodes.push(h('option', { value: CUSTOM, text: msg('自定义音色…') }));
    voiceSel.replaceChildren(...nodes);
    const isCustom = engine !== 'windows-sapi' && cur !== '' && !valid.has(cur);
    if (isCustom) {
      voiceSel.value = CUSTOM;
      customRow.hidden = false;
      customInput.value = cur;
    } else {
      voiceSel.value = valid.has(cur) ? cur : '';
      customRow.hidden = true;
      customInput.value = cur;
    }
  };

  voiceSel.onchange = () => {
    stopRouteVoiceAudition();
    if (voiceSel.value === CUSTOM) {
      customRow.hidden = false;
      customInput.focus();
      return;
    }
    customRow.hidden = true;
    onSave(voiceSel.value || undefined);
  };
  const applyCustom = () => {
    stopRouteVoiceAudition();
    onSave(customInput.value.trim() || undefined);
  };
  saveCustomBtn.onclick = applyCustom;
  customInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); applyCustom(); }
  });

  let playingThis = false;
  auditionBtn.onclick = async () => {
    if (playingThis) {
      stopRouteVoiceAudition();
      playingThis = false;
      auditionBtn.textContent = msg('试听');
      return;
    }
    stopRouteVoiceAudition();
    const chosen = voiceSel.value === CUSTOM ? customInput.value.trim() : voiceSel.value;
    auditionBtn.disabled = true;
    auditionBtn.textContent = msg('合成中…');
    try {
      const res = await api('/local-voices', {
        method: 'POST',
        body: { engine, ...(chosen ? { voice: chosen } : {}), ...(pid ? { projectId: pid } : {}) }
      });
      if (!res?.dataUrl) throw Error(msg('试听未完成。'));
      const el = localVoiceAuditionAudio = new Audio(res.dataUrl);
      playingThis = true;
      auditionBtn.disabled = false;
      auditionBtn.textContent = msg('停止');
      const finish = () => {
        if (localVoiceAuditionAudio === el) localVoiceAuditionAudio = null;
        playingThis = false;
        auditionBtn.textContent = msg('试听');
      };
      el.onended = finish;
      el.onerror = finish;
      el.play().catch(finish);
    } catch (error) {
      auditionBtn.disabled = false;
      auditionBtn.textContent = msg('试听');
      showError(error);
    }
  };

  renderSelect(cachedLocalVoiceCatalog);
  const details = h('details', { id: 'route-voice-local-' + scope, 'data-keep': 'route-voice-local-' + scope },
    h('summary', {}, icon('chevron'), msg('默认音色'), summaryEl),
    h('div', { class: 'stack small mcp-options', role: 'group', 'aria-label': msg('本机配音默认音色') },
      h('div', { class: 'row' }, voiceSel, auditionBtn),
      customRow,
      h('span', { class: 'muted small', text: msg('同时作用于短剧分镜配音与纯剪辑独立旁白。') })));

  if (!cachedLocalVoiceCatalog) {
    api(pid ? `/projects/${pid}/local-voices` : '/local-voices').then(cat => {
      if (!cat) return;
      cachedLocalVoiceCatalog = cat;
      if (details.isConnected) renderSelect(cat);
    }).catch(() => {});
  }
  return details;
}

function routingTable(data, scope, onUpdate) {
  const pid = scope === 'project' ? S.project?.projectId : undefined;
  const container = h('div', { class: 'route-list', id: 'routing-table' });
  const rerender = next => {
    // Do not reset expanded model controls after saving a single parameter.
    const expanded = [...container.querySelectorAll('details[open]')].map(item => item.id);
    const replacement = routingTable(next, scope, onUpdate);
    for (const details of replacement.querySelectorAll('details')) details.open = expanded.includes(details.id);
    if (onUpdate) onUpdate(next, replacement);
    else container.replaceWith(replacement);
  };
  // Keep stale assignments editable even after a host is revoked.
  const showAgent = data.hosts.length > 1 || data.effective.agent?.ok === false;
  const rows = Object.entries(data.effective).filter(([capability]) => capability !== 'agent' || showAgent).map(([capability, eff]) => {
    const own = scope === 'project' ? data.project?.[capability]?.value : data.workspace[capability]?.value;
    const options = routeOptions(capability, data);
    const label = msg(eff.label);
    const select = h('select', { 'aria-label': label });
    const fb = data.fallback.value && FALLBACK_STEPS.includes(capability) ? msg`（回退到 ${data.fallback.value.server}）` : '';
    select.append(h('option', { value: '', text: scope === 'project' ? msg('跟随工作区默认') : capability === 'agent' ? msg('不指定（任一在线宿主可领取）') : msg('未配置') + fb }));
    for (const o of options) select.append(h('option', { value: o.key, text: o.label }));
    if (own && !options.some(o => o.key === routeKey(own))) select.append(h('option', { value: routeKey(own), text: msg`${own.modelId ?? own.host ?? own.server}（已不在宿主目录）` }));
    select.value = routeKey(own);
    select.addEventListener('change', async () => {
      const picked = options.find(o => o.key === select.value);
      try { rerender(await api('/routing', { method: 'POST', body: { scope, projectId: pid, capability, value: picked ? picked.value : null } })); }
      catch (error) { showError(error); select.value = routeKey(own); }
    });
    const status = eff.ok ? h('span', { class: 'badge ok', text: msg('可用') }) : h('span', { class: 'badge ' + (eff.code === 'ROUTE_MISSING' ? '' : 'warn'), text: eff.code === 'ROUTE_MISSING' ? msg('未配置') : msg('未就绪') });
    let grant = null;
    const rt = eff.route;
    if (scope === 'project' && (rt?.method === 'host-model' || rt?.method === 'agent-mcp')) {
      const provider = rt.method === 'agent-mcp' ? 'mcp:' + rt.server : `${rt.host}:${rt.providerId}`;
      const granted = data.grants.some(g => g.capability === capability && g.provider === provider);
      const box = h('input', { type: 'checkbox', checked: granted, class: 'check' });
      box.addEventListener('change', async () => {
        try { rerender(await api(`/projects/${pid}/grants`, { method: 'POST', body: { capability, provider, allowed: box.checked } })); }
        catch (error) { showError(error); box.checked = granted; }
      });
      grant = h('label', { class: 'grant' }, box, msg`允许把本项目材料发送给 ${rt.method === 'agent-mcp' ? msg('Agent 的 MCP ') + rt.server : rt.host + ' → ' + (eff.modelName ?? rt.modelId)}`);
    }
    let mcpFine = null;
    if (rt?.method === 'agent-mcp' && FALLBACK_STEPS.includes(capability)) {
      const base = own?.method === 'agent-mcp' ? own : { method: 'agent-mcp', server: rt.server || 'mivo-tool', ...(rt.capabilityId ? { capabilityId: rt.capabilityId } : {}), ...(rt.modelHint ? { modelHint: rt.modelHint } : {}), ...(rt.qualityTier ? { qualityTier: rt.qualityTier } : {}), ...(rt.clipDuration ? { clipDuration: rt.clipDuration } : {}), ...(rt.nativeAudio != null ? { nativeAudio: rt.nativeAudio } : {}) };
      const saveMcp = async patch => {
        const nextVal = { ...base, ...patch };
        if (!nextVal.modelHint) delete nextVal.modelHint;
        if (!nextVal.capabilityId) delete nextVal.capabilityId;
        try { rerender(await api('/routing', { method: 'POST', body: { scope, projectId: pid, capability, value: nextVal } })); toast(msg('已更新 MCP 参数')); }
        catch (error) { showError(error); }
      };
      const submodelCtl = mcpSubmodelControl({
        capability,
        server: base.server || 'mivo-tool',
        currentValue: base.capabilityId || base.modelHint || '',
        mcpCatalogs: data.mcpCatalogs,
        onSelect: (modelHint, capabilityId) => saveMcp({ modelHint, capabilityId })
      });
      const tierSel = capability === 'video' ? (() => {
        const s = h('select', { class: 'small', 'aria-label': msg('视频画质') }, [
          ['auto', msg('画质自动')], ['standard', msg('标准')], ['720p', '720P'], ['1080p', '1080P']
        ].map(([v, l]) => h('option', { value: v, text: l, selected: v === (base.qualityTier ?? 'auto') })));
        s.onchange = () => saveMcp({ qualityTier: s.value });
        return s;
      })() : null;
      const durSel = capability === 'video' ? (() => {
        const s = h('select', { class: 'small', 'aria-label': msg('镜头时长') }, [
          ['auto', msg('时长自动')], ['short', msg('短镜 4-5s')], ['long', msg('长镜 8-10s')]
        ].map(([v, l]) => h('option', { value: v, text: l, selected: v === (base.clipDuration ?? 'auto') })));
        s.onchange = () => saveMcp({ clipDuration: s.value });
        return s;
      })() : null;
      const audioBox = capability === 'video' ? (() => {
        const b = h('input', { type: 'checkbox', class: 'check', checked: base.nativeAudio === true });
        b.onchange = () => saveMcp({ nativeAudio: b.checked });
        return h('label', { class: 'row small' }, b, msg('原生同期声'));
      })() : null;
      const modelId = base.capabilityId || base.modelHint || '';
      const model = mcpModelOptions(capability, data.mcpCatalogs, base.server).items
        .find(item => item.id === modelId || item.modelHint === modelId);
      const summary = [model?.label || modelId || msg('自动选择'),
        tierSel && tierSel.value !== 'auto' && tierSel.selectedOptions[0]?.textContent,
        durSel && durSel.value !== 'auto' && durSel.selectedOptions[0]?.textContent,
        audioBox && base.nativeAudio && msg('原生同期声')].filter(Boolean).join(' · ');
      mcpFine = h('details', { id: 'route-model-' + capability, 'data-keep': 'route-model-' + capability },
        h('summary', {}, icon('chevron'), msg('模型参数'), h('span', { class: 'muted', text: summary })),
        h('div', { class: 'stack small mcp-options', role: 'group', 'aria-label': msg`${label}参数` },
          submodelCtl,
          tierSel || durSel || audioBox ? h('div', { class: 'row mcp-video' }, tierSel, durSel, audioBox) : null));
    }
    if (capability === 'voice' && rt?.method === 'local-engine') {
      const saveVoice = async voice => {
        const nextVal = { method: 'local-engine', engine: rt.engine, ...(voice ? { voice } : {}) };
        try {
          rerender(await api('/routing', { method: 'POST', body: { scope, projectId: pid, capability, value: nextVal } }));
          toast(msg('已保存默认配音音色'));
        } catch (error) { showError(error); }
      };
      mcpFine = localVoiceFineControl({
        engine: rt.engine,
        currentVoice: (own?.method === 'local-engine' && own.engine === rt.engine ? own.voice : rt.voice) ?? '',
        scope,
        pid,
        onSave: saveVoice
      });
    }
    if (capability === 'review' && own?.method === 'agent-route') {
      const model = data.agentModels?.find(m => m.modelId === own.modelId && m.providerId === own.providerId);
      if (model?.efforts?.length) {
        const effort = h('select', { 'aria-label': msg('审片推理强度') },
          h('option', { value: '', text: msg('推理强度跟随模型') }),
          model.efforts.map(value => h('option', { value, text: value })));
        effort.value = own.effort ?? '';
        effort.onchange = async () => {
          try {
            const value = { ...own, effort: effort.value || undefined };
            rerender(await api('/routing', { method: 'POST', body: { scope, projectId: pid, capability, value } }));
          } catch (error) { showError(error); effort.value = own.effort ?? ''; }
        };
        mcpFine = effort;
      }
    }
    // Service nextStep may be a tool call for the agent. Give the user the matching action here.
    const guidance = eff.code === 'PRIVACY_BLOCKED' && !eff.localOnly && grant
      ? msg('确认材料去向后，可在下方授权。')
      : eff.code === 'ROUTE_MISSING' ? msg('请在此选择工具或模型。') : routeGuidance(eff);
    const detail = eff.ok
      ? [routeChain(eff), eff.needsGrant ? msg('外发材料前需获得项目授权') : ''].filter(Boolean).join(' · ')
      : [routeProblem(eff), guidance].filter(Boolean).join(' ');
    const glyph = { image: 'assets', video: 'studio', agent: 'agents', review: 'eye', voice: 'volume' }[capability] ?? 'models';
    return h('section', { class: 'route-line', 'aria-label': label },
      h('div', { class: 'route-kind' }, icon(glyph), h('h3', { text: label })),
      h('div', { class: 'route-pick' }, select, status),
      h('div', { class: 'route-detail' },
        eff.source ? h('span', { class: 'route-source', text: SOURCE_LABEL[eff.source] ?? eff.source }) : null,
        detail ? h('span', { class: eff.ok ? 'muted' : 'route-advice', text: detail }) : null),
      mcpFine ? h('div', { class: 'route-fine' }, mcpFine) : null, grant);
  });
  const fbRow = scope === 'workspace' ? (() => {
    const server = data.fallback.value?.server ?? 'mivo-tool';
    const select = h('select', { 'aria-label': msg('回退策略') },
      h('option', { value: 'on', text: msg`未配置时使用 Agent 的 MCP ${server}` }),
      h('option', { value: 'unavailable', text: msg`未配置或原模型不可用时均自动回退到 MCP ${server}` }),
      h('option', { value: 'off', text: msg('暂停这一步，提示去配置') }));
    const original = !data.fallback.value ? 'off' : data.fallback.value.onUnavailable ? 'unavailable' : 'on';
    select.value = original;
    select.addEventListener('change', async () => {
      const val = select.value === 'off' ? { disabled: true } : select.value === 'unavailable' ? { server, onUnavailable: true } : null;
      try { rerender(await api('/routing', { method: 'POST', body: { scope: 'workspace', capability: 'fallback', value: val } })); }
      catch (error) { select.value = original; showError(error); }
    });
    return h('section', { class: 'route-line' },
      h('div', { class: 'route-kind' }, icon('undo'), h('h3', { text: msg('回退策略') })),
      h('div', { class: 'route-pick' }, select),
      h('div', { class: 'route-detail muted', text: msg('适用于出图、出片与配音。Agent 在自己的会话中调用 MCP。实片审查不会回退。') }));
  })() : null;
  container.append(...rows);
  if (fbRow) container.append(fbRow);
  return container;
}

// Only localize service-generated text. Keep file paths, terminal commands
// and process output out of the translation lookup.
export function toolRepairMessage(text) {
  if (!text || locale === 'zh-CN') return text ?? '';
  const failures = text.split(/；(?=ff(?:mpeg|probe) 校验失败：)/);
  if (failures.length > 1) return failures.map(toolRepairMessage).join(' · ');
  let m = text.match(/^例如 (.+)$/s);
  if (m) return msg`例如 ${m[1]}`;
  m = text.match(/^已验证并保存 (ffmpeg|ffprobe) 路径$/);
  if (m) return msg`已验证并保存 ${m[1]} 路径`;
  m = text.match(/^当前 (Linux|Windows|macOS) 环境未检测到可直接调用的包管理器，请手动执行「(.+)」安装或填写 FFmpeg 路径$/);
  if (m) return msg`当前 ${m[1]} 环境未检测到可直接调用的包管理器，请手动执行「${m[2]}」安装或填写 FFmpeg 路径`;
  m = text.match(/^([\w.-]+) 安装需要管理员权限，请(?:在终端|以管理员身份)执行「(.+)」或改用便携版自动安装$/);
  if (m) return msg`${m[1]} 安装需要管理员权限，请以管理员身份执行「${m[2]}」或改用便携版自动安装`;
  m = text.match(/^找不到文件：(.+)$/s);
  if (m) return msg`找不到文件：${m[1]}`;
  m = text.match(/^指定路径不是可执行文件：(.+)$/s);
  if (m) return msg`指定路径不是可执行文件：${m[1]}`;
  m = text.match(/^(?:目录中)?缺少 (ffmpeg|ffprobe)\.exe，请指定(?:同时)?包含两个工具的 bin 目录。$/);
  if (m) return msg`目录中缺少 ${m[1]}.exe，请指定包含两个工具的 bin 目录。`;
  m = text.match(/^(ffmpeg|ffprobe) (?:校验失败|校验未通过，无法运行该可执行文件)：(.+)$/s);
  if (m) return msg`${m[1]} 校验失败：${m[2] === '版本信息不匹配' ? msg(m[2]) : m[2]}`;
  m = text.match(/^当前平台 ([\w-]+\/[\w-]+) 暂不支持免包管理器便携版自动下载$/);
  if (m) return msg`当前平台 ${m[1]} 暂不支持免包管理器便携版自动下载`;
  m = text.match(/^通过 ([\w.-]+) 安装 FFmpeg 失败：(.+)$/s);
  if (m) return msg`通过 ${m[1]} 安装 FFmpeg 失败：${m[2]}`;
  m = text.match(/^下载 FFmpeg 便携包失败：(.+)$/s);
  if (m) return msg`下载 FFmpeg 便携包失败：${['网络不可达', '下载内容为空或损坏'].includes(m[1]) ? msg(m[1]) : m[1]}`;
  return msg(text);
}

function localToolsRepairCard(initialRepair, voiceEngines = []) {
  const card = h('section', { class: 'card stack', id: 'sec-local-tools' });
  let busy = false;
  let repair = initialRepair;
  let manualNote = !initialRepair?.ffmpegReady && initialRepair?.message || '';

  const renderInner = () => {
    card.replaceChildren();
    const t = repair?.tools ?? {};
    const ffmpegOk = Boolean(t.ffmpeg && t.ffprobe);
    const badge = (ok, yes, no) => h('span', { class: 'badge ' + (ok ? 'ok' : 'warn'), text: ok ? yes : no });
    const pathInput = h('input', {
      type: 'text',
      'aria-label': msg('FFmpeg 可执行文件或 bin 目录'),
      autocapitalize: 'none', spellcheck: 'false',
      value: repair?.savedPaths?.ffmpeg || t.ffmpeg || '',
      placeholder: toolRepairMessage(repair?.pathExample) || msg('填写本机 ffmpeg 可执行文件完整路径')
    });

    const runAction = async payload => {
      if (busy) return;
      busy = true;
      manualNote = '';
      renderInner();
      try {
        const res = await api('/tools/repair', { method: 'POST', body: payload });
        repair = res;
        if ((res.manualRequired || !res.ffmpegReady) && res.message) manualNote = res.message;
        else toast(toolRepairMessage(res.message) || msg('工具检查完成'));
      } catch (error) {
        const original = error.body?.error?.message;
        const message = toolRepairMessage(original);
        showError(message && message !== original ? { message, body: error.body } : error);
      } finally {
        busy = false;
        renderInner();
      }
    };

    const actions = [
      h('button', {
        type: 'button',
        class: 'small',
        disabled: busy,
        text: busy ? msg('检测中…') : msg('重新扫描本机'),
        onclick: () => runAction({ action: 'rescan', tool: 'ffmpeg' })
      })
    ];
    if (!ffmpegOk && repair?.canAutoInstall) {
      actions.unshift(h('button', {
        type: 'button',
        class: 'small primary',
        disabled: busy,
        text: busy ? msg('正在安装 FFmpeg…') : msg`安装 FFmpeg（${msg(repair.autoInstallLabel || repair.preferredMethod || 'FFmpeg')}）`,
        onclick: () => runAction({ action: 'install', tool: 'ffmpeg', method: 'auto' })
      }));
    }

    const cmd = repair?.recommendedCommands?.[0];
    const pathRow = h('div', { class: 'row tool-path-row' },
      pathInput,
      h('button', {
        type: 'button',
        class: 'small',
        disabled: busy,
        text: msg('校验并保存路径'),
        onclick: () => runAction({ action: 'set_path', tool: 'ffmpeg', customPath: pathInput.value })
      }));
    const advancedBox = !ffmpegOk
      ? h('details', { class: 'small' },
        h('summary', { class: 'muted', text: msg('手动备选：查看终端命令或指定 FFmpeg 文件或 bin 目录') }),
        h('div', { class: 'stack' },
          cmd ? h('div', { class: 'tool-cmd-row small' },
            h('span', { class: 'muted', text: msg`${repair?.platformLabel || msg('本机')} 命令：` }),
            h('code', { text: cmd }),
            h('button', {
              type: 'button',
              class: 'small',
              text: msg('复制命令'),
              onclick: () => navigator.clipboard?.writeText(cmd).then(() => toast(msg('已复制安装命令'))).catch(() => {})
            })) : null,
          pathRow))
      : pathRow;

    card.replaceChildren(...[
      h('div', { class: 'row between' },
        h('div', { class: 'row' },
          h('h2', { text: msg`本机媒体工具（${repair?.platformLabel || msg('本机')}）` }),
          badge(ffmpegOk, msg('FFmpeg & ffprobe 就绪'), msg('待补齐 FFmpeg（仅影响审片与合片）'))),
        h('div', { class: 'row' }, ...actions)),
      h('dl', { class: 'machine-facts' },
        h('dt', { text: 'FFmpeg' }), h('dd', { text: t.ffmpeg || msg('未找到') }),
        h('dt', { text: 'ffprobe' }), h('dd', { text: t.ffprobe || msg('未找到') }),
        h('dt', { text: msg('语音合成') }), h('dd', {
          text: [
            ...(voiceEngines.some(v => v.engine === 'kokoro') ? ['Kokoro'] : []),
            ...(t.say ? ['macOS say'] : []),
            ...(t.windowsSapi ? ['Windows SAPI'] : []),
            ...(t.edgeTts ? ['edge-tts'] : [])
          ].join(' · ') || msg('未检测到，可用模型原声')
        })),
      manualNote ? h('p', { class: 'why waiting_grant small', text: toolRepairMessage(manualNote) }) : null,
      advancedBox
    ].filter(Boolean));
  };

  renderInner();
  return card;
}

function workspaceDefaultsCard(data, onData) {
  const dk = data.defaultKickoff ?? { preset: 'managed_fast', grantWorkspaceModels: false, clearManualReview: true };
  const currentPreset = dk.tier ? (LEGACY_TIER_TO_PRESET[dk.tier] ?? 'managed_fast') : (dk.preset ?? 'managed_fast');
  const presetSel = h('select', {}, [
    ...PACE_PRESETS.map(([id, label]) => [id, label]),
    ['quick_shoot', msg('快速试拍（跳过设定阻塞）')]
  ].map(([id, label]) => h('option', { value: id, text: label, selected: id === currentPreset })));
  const autoGrantBox = h('input', { type: 'checkbox', class: 'check', checked: Boolean(dk.grantWorkspaceModels) });

  const saveDefaults = async (el, patch) => {
    el.disabled = true;
    try {
      const res = await api('/workspace/defaults', { method: 'POST', body: patch });
      toast(msg('新建作品默认策略已保存'));
      onData(res.routing);
    } catch (error) {
      presetSel.value = currentPreset;
      autoGrantBox.checked = Boolean(dk.grantWorkspaceModels);
      showError(error);
    } finally {
      el.disabled = false;
    }
  };

  presetSel.addEventListener('change', () => saveDefaults(presetSel, { preset: presetSel.value, tier: null }));
  autoGrantBox.addEventListener('change', () => saveDefaults(autoGrantBox, { grantWorkspaceModels: autoGrantBox.checked }));

  return h('section', { class: 'card flat stack', id: 'sec-workspace-defaults' },
    h('h2', { text: msg('新建作品默认策略') }),
    h('p', { class: 'small muted', text: msg('以下更改只对新作品生效。已有作品的选择与授权保持不变。') }),
    h('div', { class: 'settings-fields' },
      h('label', { class: 'field' }, h('span', { text: msg('新建作品默认协作节奏') }), presetSel)),
    h('label', { class: 'setting-toggle-row policy-toggle' },
      autoGrantBox,
      h('span', { class: 'setting-toggle-text' },
        h('b', { text: msg('新建作品默认沿用工作区模型并自动允许外发') }),
        h('small', { text: msg('开启后，新作品可直接把材料发给默认云端工具。关闭后，每部作品单独授权。') }))));
}

function recommendTools(data, onData) {
  const unsetCount = ['image', 'video', 'voice', 'review'].filter(c => !data.workspace?.[c]?.value && (c !== 'voice' || data.localEngines?.voice?.some(v => v.engine !== 'edge-tts'))).length;
  return h('button', {
    type: 'button',
    class: 'small ' + (unsetCount ? 'primary' : ''),
    text: msg('补齐未配置的工具'), hidden: !unsetCount,
    onclick: async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await api('/routing/recommend', { method: 'POST', body: { enableAutoGrant: false } });
        toast(res.applied?.length ? msg`已自动配置：${res.applied.map(c => msg(res.effective[c].label)).join('、')}` : msg('没有其他可自动配置的工具'));
        onData(res);
      } catch (error) {
        showError(error);
      } finally {
        btn.disabled = false;
      }
    }
  });
}

export async function projectSettingsTab() {
  const pid = S.project.projectId;
  const [data, prefs] = await Promise.all([api('/routing?projectId=' + encodeURIComponent(pid)), preferencesCard(pid)]);
  const toolsAlert = data.tools && !data.tools.ffmpegReady
    ? h('div', { class: 'why waiting_grant row between' },
      h('span', { text: msg('审片和合片需要 FFmpeg 与 ffprobe，当前未全部就绪。') }),
      h('a', { class: 'btn small', href: '#/settings/routing?section=local', text: msg('检查本机工具') }))
    : null;
  const models = h('section', { class: 'stack', id: 'sec-routing' },
    h('p', { class: 'muted small', text: msg('在这里为本作品指定工具和外发范围。单次指定优先，其次是本作品设置，最后沿用工作区默认。') }),
    routingTable(data, 'project'));
  return h('div', { class: 'manage-settings stack' }, heading(msg('项目设置')), toolsAlert,
    settingsSections(msg('项目设置'), [
      ['shots', msg('镜头策略'), 'sliders', shotOptionsCard(data.projectId, data.shotOptions, data.automationOptions, data.autonomy, data.policies)],
      ['preferences', msg('创作偏好'), 'director', [prefs, creativePresetDrawer({ projectId: pid, onApplied: () => S.render?.({ quiet: true }) })]],
      ['models', msg('模型与外发授权'), 'lock', models],
      ['location', msg('作品位置与存储'), 'folder', [projectLocationCard(), projectStorageCard(pid)]]
    ]));
}

function hostConnections(data, hub) {
  const platformCards = (hub?.platforms ?? []).map(p => h('article', { class: 'host-connection stack' },
    h('div', { class: 'row between' },
      h('div', { class: 'row' }, h('strong', { text: p.title }),
        p.configured ? h('span', { class: 'badge ok', text: msg('已配置') })
          : (p.detected ? h('span', { class: 'badge info', text: msg('已检测到本机配置') }) : h('span', { class: 'badge', text: msg('未配置') }))),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'small', text: msg('复制命令'), onclick: () => { copyText(p.setupCommand); toast(msg('已复制接入命令')); } }),
        h('button', { type: 'button', class: 'small', text: msg('复制配置'), onclick: () => { copyText(p.snippet); toast(msg('已复制 MCP 配置模板')); } }))),
    h('code', { class: 'small', text: p.setupCommand })));
  const skillCards = (hub?.skills ?? []).map(sk => h('li', { class: 'row between' },
    h('span', {}, h('code', { text: sk.uri }), ' · ', sk.name),
    h('button', { type: 'button', class: 'link small', text: msg('复制 URI'), onclick: () => { copyText(sk.uri); toast(msg('已复制资源 URI')); } })));
  return h('div', { class: 'manage-settings stack' }, heading(msg('宿主与 Agent 接入中心')),
    h('div', { class: 'host-list' },
      data.hosts.length ? data.hosts.map(host => {
        const online = data.online.includes(host.name);
        const supported = host.report?.supports;
        return h('article', { class: 'host-connection' },
          h('div', { class: 'route-kind' }, icon('agents'), h('h2', { text: host.name }),
            h('span', { class: 'badge ' + (online ? 'ok' : ''), text: online ? msg('在线') : msg('离线') })),
          h('dl', { class: 'machine-facts' },
            h('dt', { text: msg('客户端') }), h('dd', { text: host.client ? [host.client.title ?? host.client.name, host.client.version].filter(Boolean).join(' ') : '—' }),
            h('dt', { text: msg('握手状态') }), h('dd', { text: connectionStatus(host) }),
            h('dt', { text: msg('执行能力') }), h('dd', { text: host.report ? [
              host.report.executionLocation === 'local' ? msg('本机执行') : msg('云端'),
              supported?.sessionClaim ? msg('支持会话内领取') : msg('会话内领取待验证'),
              supported?.autoClaim ? msg('支持自动接单') : msg('自动接单待验证')
            ].join(' · ') : msg('待验证') })));
      }) : h('div', { class: 'empty', text: msg('还没有连接到本机的宿主。') })),
    hub ? h('section', { class: 'card flat stack', 'data-ob-guide': 'host-hub' },
      h('div', { class: 'row between' },
        h('h2', { text: msg('通用 MCP 宿主一键接入') }),
        h('span', { class: 'badge ' + (hub.ok ? 'ok' : 'warn'), text: hub.ok ? msg('运行环境就绪') : msg('需检查运行环境') })),
      h('p', { class: 'muted small', text: msg('复制下方终端命令自动签发独立凭据并写入配置；网页不显示明文令牌。') }),
      h('div', { class: 'host-list' }, platformCards),
      skillCards.length ? h('details', {},
        h('summary', { text: msg`内置 MCP Resources 与垂类制作 Skill（${skillCards.length} 项）` }),
        h('ul', { class: 'stack small' }, skillCards)) : null) : null,
    h('p', { class: 'muted small' }, msg('每个宿主使用独立凭据。要撤销连接，请在本机终端执行 '), h('code', { text: msg('openbacklot host revoke <名称>') })));
}

export async function settingsView(r, frame) {
  let body;
  if (r.page === 'hosts') {
    const [hosts, hub] = await Promise.all([api('/hosts'), api('/hosts/hub').catch(() => null)]);
    body = hostConnections(hosts, hub);
  } else {
    const [routing, status] = await Promise.all([api('/routing'), api('/tools').catch(() => null)]);
    const tools = status?.repair ?? routing.tools;
    const models = h('div', { class: 'stack' });
    const defaults = h('div');
    function renderRoutingPage(data, replacement) {
      models.replaceChildren(
        h('div', { class: 'row between' },
          h('p', { class: 'muted small', text: msg('设置工作区默认工具。单部作品可在项目设置中另选模型和管理外发授权。') }),
          recommendTools(data, renderRoutingPage)),
        replacement ?? routingTable(data, 'workspace', renderRoutingPage));
      if (!Object.keys(data.catalogs).length) models.append(h('p', { class: 'muted small', text: msg('尚未收到宿主的模型目录。需要使用 Cindy 内置模型时，请在 OpenBacklot 插件设置中同步目录。') }));
      defaults.replaceChildren(workspaceDefaultsCard(data, renderRoutingPage));
    }
    renderRoutingPage(routing);
    body = h('div', { class: 'manage-settings stack' }, heading(msg('Agent 与媒体工具')),
      settingsSections(msg('工作区工具设置'), [
        ['models', msg('工具与模型'), 'models', models],
        ['defaults', msg('新作品默认'), 'sliders', defaults],
        ['local', msg('本机工具'), 'system', [localToolsRepairCard(tools, routing.localEngines?.voice ?? []), engineCard(status?.engines), workspaceStorageCard()]]
      ]));
  }
  frame(r, [[msg('设置')], [r.page === 'hosts' ? msg('宿主与连接') : msg('Agent 与媒体工具')]], body);
}
