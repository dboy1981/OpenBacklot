// Settings, creative preferences, feedback suggestions, routing, and project location views.
import { $, S, h, api, opId, toast, act, showError, formDialog, confirmDialog, heading, scopeLabel, go } from './dom.js';

import {engineCard} from './engine-setup.js';

export async function preferenceDialog(pid, initial = {}) {
  const url = `/projects/${pid}/preferences`;
  const { stages } = await api(url);
  const editing = Boolean(initial.id);
  const form = await formDialog(editing ? '编辑创作偏好' : '记为创作偏好', [
    editing ? { type: 'static', text: scopeLabel[initial.scope] } :
      { name: 'scope', label: '生效范围', type: 'select', options: Object.entries(scopeLabel), value: initial.scope ?? 'project' },
    { name: 'stage', label: '制作环节', type: 'select', options: Object.entries(stages), value: initial.stage ?? 'storyboard' },
    { name: 'rule', label: '以后怎么做', type: 'textarea', required: true, value: initial.rule ?? '' },
    { name: 'condition', label: '适用条件或例外', value: initial.condition ?? '', placeholder: '例如：普通双人对白；争执升级时除外' }
  ], '保存偏好');
  if (!form) return;
  const scope = form.scope ?? initial.scope;
  await api(url, {
    method: 'POST',
    body: {
      ...form, scope, id: initial.id ?? opId(),
      expectedVersion: initial.version ?? 0, enabled: initial.enabled ?? true, source: initial.source
    }
  });
  toast('偏好已保存 · ' + scopeLabel[scope]);
}

export function rememberFeedback(rule, stage, source) {
  if (!rule) return null;
  const pid = S.project.projectId;
  return h('button', {
    class: 'link small', text: '记为偏好',
    onclick: e => act(e.currentTarget, () => preferenceDialog(pid, { rule, stage, source }))
  });
}

function suggestionPanel(url, data, stages, refresh) {
  const selected = new Set();
  const post = body => api(url, { method: 'POST', body });
  const job = data.analysis;
  const active = job && job.phase !== 'done';
  const phaseLabel = { create: '等待 Cindy 接单', get: '正在连接 Cindy 任务', send: '正在发送反馈', watch: '等待 Agent 整理结果' };
  async function analyze() {
    const preview = await post({ action: 'preview' });
    if (!preview.rows.length) return toast('暂无可整理的新反馈。需要至少两处独立来源，已处理的意见会跳过。');
    const fields = [{ type: 'static', text: '以下 ' + preview.rows.length + ' 条反馈将交给 Cindy 的 OpenBacklot 任务模型。使用云端模型时，提供方会收到所列原话和来源信息。' },
      ...preview.rows.map(r => ({ type: 'quote', label: [r.label, r.stage, r.id, r.version].join(' · '), text: r.text }))];
    if (!await formDialog('预览将发送的反馈', fields, '确认并发送')) return;
    await post({ action: 'analyze', fingerprint: preview.fingerprint });
    toast('已提交整理任务'); refresh();
  }
  async function accept(items) {
    const promotion = items.some(x => x.scope === 'global');
    const fields = [
      promotion ? { type: 'static', text: '保存到本机工作区全部作品。请使用可跨作品复用的表述。' } :
        { name: 'scope', label: '保存范围', type: 'select', options: Object.entries(scopeLabel) },
      { name: 'stage', label: '适用环节', type: 'select', options: Object.entries(stages), value: items[0].stage },
      { name: 'rule', label: '以后怎么做', type: 'textarea', required: true, value: items.map(x => x.rule).join('；') },
      { name: 'condition', label: '适用条件或例外', value: [...new Set(items.map(x => x.condition).filter(Boolean))].join('；') }
    ];
    const form = await formDialog(items.length > 1 ? '合并为一条偏好' : '确认创作偏好', fields, '保存偏好');
    if (!form) return;
    await post({ ...form, scope: promotion ? 'global' : form.scope, action: 'confirm', ids: items.map(x => x.id), operationId: opId() });
    toast('已保存偏好 · ' + scopeLabel[promotion ? 'global' : form.scope]); refresh();
  }
  const merge = h('button', {
    class: 'small', text: '合并所选建议', disabled: true,
    onclick: e => act(e.currentTarget, () => accept(data.items.filter(x => selected.has(x.id))))
  });
  const cards = data.items.map(item => h('article', { class: 'card stack' },
    h('div', { class: 'row between' }, h('label', { class: 'row' },
      data.items.length > 1 ? h('input', {
        type: 'checkbox', 'aria-label': '选择合并 ' + item.rule,
        onchange: e => {
          if (e.target.checked) selected.add(item.id); else selected.delete(item.id);
          merge.disabled = selected.size < 2;
        }
      }) : null, h('b', { text: item.rule })), h('span', { class: 'badge', text: stages[item.stage] })),
    h('div', {
      class: 'small muted',
      text: item.scope === 'global' ? item.count + ' 部作品已采用 · 建议保存为全局'
        : item.count + ' 处独立反馈 · ' + (item.origin === 'agent' ? 'Agent 归纳' : '建议用于本作品')
    }),
    item.condition ? h('div', { class: 'small', text: '适用条件：' + item.condition }) : null,
    h('details', {}, h('summary', { text: item.scope === 'global' ? '查看作品依据' : '查看原话与版本' }),
      h('ul', {}, item.evidence.map(e => h('li', {}, h('span', { text: e.text }), h('div', {
        class: 'small muted',
        text: [e.label, e.number ? '第 ' + e.number + ' 版' : null, e.version != null ? String(e.version).slice(0, 12) : null,
          e.start != null ? e.start + ' 秒' : null].filter(Boolean).join(' · ')
      }))))),
    h('div', { class: 'row' },
      h('button', { class: 'small primary', text: '编辑并确认', onclick: e => act(e.currentTarget, () => accept([item])) }),
      h('button', {
        class: 'small', text: '忽略此建议',
        onclick: e => act(e.currentTarget, async () => { await post({ action: 'ignore', ids: [item.id], operationId: opId() }); refresh(); })
      }))));
  return h('section', { class: 'stack' },
    h('div', { class: 'row between' }, h('h3', { text: '待确认建议' }), h('button', {
      class: 'small', text: data.enabled ? '关闭本作品整理' : '开启本作品整理',
      onclick: e => act(e.currentTarget, async () => { await post({ action: 'configure', enabled: !data.enabled }); refresh(); })
    })),
    data.enabled ? h('div', { class: 'stack' },
      h('div', { class: 'row' }, h('button', { class: 'small', text: '让 Agent 整理反馈', disabled: Boolean(active), onclick: e => act(e.currentTarget, analyze) }),
        job?.retryable ? h('button', { class: 'small', text: '重试原任务', onclick: e => act(e.currentTarget, async () => { await post({ action: 'retry_analysis', key: job.id }); refresh(); }) }) : null),
      job ? h('small', {
        text: [job.error || (active ? phaseLabel[job.phase] : '本轮归纳完成，得到 ' + job.count + ' 条候选'),
          job.skipped ? job.skipped + ' 条未通过校验' : null, job.taskId && 'Cindy 任务 ' + job.taskId].filter(Boolean).join(' · ')
      }) : null) : null,
    cards.length ? cards : h('p', { class: 'small muted', text: data.enabled ? '还没有待确认建议。两个独立镜头或文字任务出现相似意见后，可在这里核对原话。' : '本作品已关闭反馈整理，返修先例和型号实测记录也不再提示。' }),
    cards.length > 1 ? merge : null);
}

async function preferencesCard(pid) {
  const url = `/projects/${pid}/preferences`;
  const [preferences, suggestions] = await Promise.all([api(url), api(url + '/suggestions')]);
  const { items, stages } = preferences;
  const refresh = () => S.render?.({ quiet: true });
  function edit(initial) { return async e => act(e.currentTarget, async () => { await preferenceDialog(pid, initial); refresh(); }); }
  return h('section', { class: 'card stack', id: 'sec-preferences' },
    h('div', { class: 'row between' }, h('h2', { text: '创作偏好' }), h('button', { class: 'small', text: '新增偏好', onclick: edit({}) })),
    suggestionPanel(url + '/suggestions', suggestions, stages, refresh),
    items.length ? items.map(p => h('div', { class: 'pref-item stack' },
      h('div', { class: 'row between' }, h('b', { text: p.rule }), h('span', { class: 'badge ' + (p.enabled ? 'ok' : ''), text: p.enabled ? '已启用' : '已停用' })),
      h('div', { class: 'small muted', text: [scopeLabel[p.scope], stages[p.stage], p.condition, 'v' + p.version].filter(Boolean).join(' · ') }),
      h('div', { class: 'row' }, h('button', { class: 'small', text: '编辑', onclick: edit(p) }),
        p.scope === 'project' ? h('button', { class: 'small', text: '另存为全局偏好', onclick: edit({ rule: p.rule, condition: p.condition, stage: p.stage, scope: 'global' }) }) : null,
        h('button', {
          class: 'small', text: p.enabled ? '停用' : '启用',
          onclick: e => act(e.currentTarget, async () => { await api(url, { method: 'POST', body: { ...p, expectedVersion: p.version, enabled: !p.enabled } }); refresh(); })
        })))) : h('p', { class: 'muted', text: '还没有保存创作偏好。可以在这里新增，也可以从退回意见或镜头批注保存。' }));
}

const LEGACY_TIER_TO_PRESET = { beginner: 'one_click_auto', advanced: 'managed_fast', pro: 'precision_control' };
const PACE_PRESETS = [
  ['one_click_auto', '全自动导演', '全自动导演：0 中途确认，由 Agent 自主完成并经整片匿名盲看后直出成片（兜底镜头如实标注）。'],
  ['managed_fast', '联合导演', '联合导演：仅开拍前 1 次定调确认角色与画风，之后全自动拍完并经整片盲看交付。'],
  ['precision_control', '专业制作', '专业制作：每一步文字稿和每一镜均由你手动采纳。']
];
const PRESET_NAMES = {
  one_click_auto: '全自动导演',
  quick_shoot: '快速试拍（跳过设定阻塞）',
  managed_fast: '联合导演',
  first_frame_calibrated: '首帧构图锁位版',
  precision_control: '专业制作',
  strict_local: '严格本地隐私版',
  cinema_quality: '影视精品版'
};

function shotOptionsCard(projectId, shotOptions, automationOptions, autonomy, policies) {
  const merged = { ...shotOptions, ...automationOptions };
  const toggleSpecs = [
    ['autoAdvance', '规则通过后自动推进计划', '跳过中间确认暂停，直接把审校通过的环节交由后续步骤继续'],
    ['exemptTransient', '限流/超时等瞬时失败不消耗单镜自主额度', '网络波动或并发限流时自动豁免重试，不占用正常返修次数'],
    ['autoAdopt', '一致率达标时自动采纳常规审片通过镜头', autonomy?.message ? '要求 ≥10 组样本且 ≥80% 一致率（当前：' + autonomy.message + '）' : '要求 ≥10 组样本且 ≥80% 一致率']
  ];
  const toggleList = h('div', { class: 'setting-toggles' }, toggleSpecs.map(([name, title, desc]) => {
    const box = h('input', { type: 'checkbox', class: 'check', checked: Boolean(merged[name]) });
    box.addEventListener('change', async () => {
      const enabled = box.checked;
      box.disabled = true;
      try { const saved = await api('/shot-options', { method: 'POST', body: { projectId, name, enabled } }); box.checked = saved[name]; toast('策略已保存'); }
      catch (error) { box.checked = !enabled; showError(error); }
      finally { box.disabled = false; }
    });
    return h('label', { class: 'setting-toggle-row' },
      box,
      h('span', { class: 'setting-toggle-text' }, h('b', { text: title }), h('small', { text: desc })));
  }));

  const savePolicy = async (el, body, onError) => {
    el.disabled = true;
    try { await api(`/projects/${encodeURIComponent(projectId)}/policies`, { method: 'POST', body }); toast('策略已保存'); }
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

  const group = (title, hint, fields, cls = '') => h('section', { class: 'settings-group' },
    h('div', { class: 'settings-group-head' }, h('h3', { text: title }), hint ? h('small', { text: hint }) : null),
    h('div', { class: 'settings-fields' + (cls ? ' ' + cls : '') }, fields));

  const p = policies ?? {};
  const policySections = policies ? h('div', { class: 'settings-groups' },
    group('首帧图与 Blender 白模预演', '首帧白模与视频白模独立控制，关闭视频白模不会影响首帧构图锁位', [
      policySelect('首帧图模式', [
        ['off', '关闭首帧图'],
        ['independent_only', '仅独立起幅镜头出首帧'],
        ['on', '全部镜头出首帧图']
      ], p.firstFramePolicy?.mode ?? 'off', v => ({ firstFramePolicy: { mode: v } })),
      policySelect('首帧白模图（静帧锁位）', [
        ['disabled', '关闭首帧白模图'],
        ['complex_shots', '复杂镜头先出首帧白模'],
        ['on', '全部首帧镜头均出首帧白模']
      ], p.firstFramePolicy?.stillMode ?? 'disabled', v => ({ firstFramePolicy: { stillMode: v } })),
      policySelect('Blender 视频白模（仅视频阶段）', [
        ['disabled', '禁用白模视频'],
        ['on_failure', '空间审片失败达阈值触发'],
        ['complex_shots', '复杂多人/运镜镜头前置预演'],
        ['always', '每镜均先出白模视频']
      ], p.previzPolicy?.videoMode ?? 'on_failure', v => ({ previzPolicy: { videoMode: v } })),
      policySelect('空间失败触发白模阈值', [
        ['1', '1 次'], ['2', '2 次（默认）'], ['3', '3 次']
      ], p.previzPolicy?.spatialFailThreshold ?? 2, v => ({ previzPolicy: { spatialFailThreshold: Number(v) } }))
    ]),
    group('参考设定与本地素材', '控制缺失参考图、角色三视图及场景多机位图的补齐方式', [
      policySelect('本地素材策略', [
        ['prefer_local', '优先本地，缺失时 AI 补齐'],
        ['strict_local_only', '严格仅用本地（不自动 AI 生图）'],
        ['ai_always', '统一按设定 AI 生图']
      ], p.localAssetPolicy?.mode ?? 'prefer_local', v => ({ localAssetPolicy: { mode: v } })),
      policySelect('角色多视图（三视图）', [
        ['off', '按需手出（不前置拦停）'],
        ['lead_only', '广角/全景前补齐主角多视图'],
        ['all', '广角/全景前补齐全部角色多视图']
      ], p.assetPrepPolicy?.sheetMode ?? 'off', v => ({ assetPrepPolicy: { sheetMode: v } })),
      policySelect('场景机位图策略', [
        ['by_shot', '按分镜指定机位补齐机位图'],
        ['main_only', '缺机位图时优先复用主场景图']
      ], p.assetPrepPolicy?.sceneViewMode ?? 'by_shot', v => ({ assetPrepPolicy: { sceneViewMode: v } })),
      policySelect('缺设定图时处理', [
        ['block', '先补齐并采纳定妆/场景图再拍（默认）'],
        ['text_fallback', '快速试拍：改用文字锚定直接出片']
      ], p.assetPrepPolicy?.missingRefMode ?? 'block', v => ({ assetPrepPolicy: { missingRefMode: v } })),
      policySelect('角色与场景图片用谁的', [
        ['ask', '设定库定稿后问我一次（默认）'],
        ['ai', '全部由 AI 生成'],
        ['own', '全部用我自己的素材'],
        ['mixed', '我提供一部分，其余 AI 生成']
      ], p.assetPrepPolicy?.ownAssets ?? 'ask', v => ({ assetPrepPolicy: { ownAssets: v } })),
      policySelect('定妆图何时可用于出片', [
        ['user', '我确认后才用（默认）'],
        ['auto', 'Agent 审片通过就用']
      ], p.assetPrepPolicy?.castReview ?? 'user', v => ({ assetPrepPolicy: { castReview: v } }))
    ], 'cols-3'),
    group('拍片额度、成片规格与审核粒度', '新建制作单与成片导出默认沿用这里的设置', [
      policySelect('单镜自主出片上限', [
        ['1', '1 次'], ['3', '3 次（默认）'], ['5', '5 次'], ['8', '8 次'], ['10', '10 次']
      ], p.retryPolicy?.shotChances ?? 3, v => ({ retryPolicy: { shotChances: Number(v) } })),
      policySelect('默认成片画幅', [
        ['portrait', '竖屏 9:16（720×1280）'],
        ['landscape', '横屏 16:9（1280×720）'],
        ['cinema_21_9', '电影宽银幕 21:9（1680×720）'],
        ['square', '方形 1:1（720×720）']
      ], p.planDefaults?.aspectRatio ?? 'portrait', v => ({ planDefaults: { aspectRatio: v } })),
      policySelect('整集对白音轨策略', [
        ['original', '沿用已有配音或原声'],
        ['local', '缺配音时用本机系统语音']
      ], p.planDefaults?.voiceMode ?? 'original', v => ({ planDefaults: { voiceMode: v } })),
      policySelect('外挂配音混音方式', [
        ['replace', '替换原片声音（默认）'],
        ['duck', '压低原片环境声并平滑混入（推荐）'],
        ['keep_ambient', '保留较多原片环境声并混入配音']
      ], p.planDefaults?.voiceMix ?? 'replace', v => ({ planDefaults: { voiceMix: v } })),
      policySelect('开拍前细粒度校准闸门', [
        ['none', '零停顿全自动到底（筹备完直接开拍）'],
        ['visual_lock', '先出角色定妆照，看图确认 1 次再全自动拍视频（推荐）'],
        ['bible_only', '筹备定调后暂停 1 次校准模型/音色/机位'],
        ['bible_and_sample', '筹备校准 1 次 + 试拍第 1 镜确认后再全集']
      ], p.planDefaults?.calibrationMode ?? 'none', v => ({ planDefaults: { calibrationMode: v } })),
      policySelect('交付渠道与合规模板', [
        ['cn-microdrama-vertical', '国内竖屏微短剧（抖音/红果 9:16）'],
        ['global-vertical-ott', '出海竖屏短剧（ReelShort/TikTok 9:16）'],
        ['broadcast-ebu-r128', '广电/长视频母版（16:9 EBU R128）'],
        ['preview-internal', '内部试剪预览（快速核验）']
      ], p.planDefaults?.deliveryProfile ?? 'cn-microdrama-vertical', v => ({ planDefaults: { deliveryProfile: v } })),
      policySelect('多模型智能路由矩阵', [
        ['false', '关闭（统一使用所选默认出片模型）'],
        ['true', '开启（按打斗/对白/连场风险自动推荐最优视频模型）']
      ], String(Boolean(p.planDefaults?.multiModelRouting)), v => ({ planDefaults: { multiModelRouting: v === 'true' } })),
      policySelect('专业创作建议', [
        ['true', '开启（命中时随分镜指南给一条可跳过的建议，标明是否试过片）'],
        ['false', '关闭（不再附带创作建议）']
      ], String(p.planDefaults?.craftAdvice !== false), v => ({ planDefaults: { craftAdvice: v === 'true' } })),
      policySelect('成片字幕封装模式', [
        ['soft_srt', '合成软字幕轨 + 外挂 .srt 文件'],
        ['burn_in', '烧录硬字幕到画面 + .srt 文件（推荐发手机）'],
        ['srt_only', '仅导出外挂 .srt 字幕'],
        ['none', '不输出字幕']
      ], p.planDefaults?.subtitleMode ?? 'soft_srt', v => ({ planDefaults: { subtitleMode: v } })),
      policySelect('异比例镜头画幅适配', [
        ['pad', '完整保留画面（黑边填充，默认）'],
        ['crop', '居中裁切满屏（无黑边）']
      ], p.planDefaults?.aspectFit ?? 'pad', v => ({ planDefaults: { aspectFit: v } })),
      policySelect('整集成片响度均衡', [
        ['false', '保持原始音量（默认）'],
        ['true', '开启 EBU R128 响度统一（-16 LUFS）']
      ], String(Boolean(p.planDefaults?.loudnorm)), v => ({ planDefaults: { loudnorm: v === 'true' } })),
      policySelect('分镜并发合批策略', [
        ['auto', '随模型能力自动决定'],
        ['force_single', '逐镜单独生成（最高可控性）'],
        ['prefer_batch', '优先同场景并发生成']
      ], p.planDefaults?.batchPolicy ?? 'auto', v => ({ planDefaults: { batchPolicy: v } })),
      policySelect('对白发声主策略', [
        ['auto', '优先模型原生人声，缺口本机补音'],
        ['native_audio', '强制视频模型原生同期人声'],
        ['tts_dub', '统一后期外挂配音对齐']
      ], p.planDefaults?.dialoguePolicy ?? 'auto', v => ({ planDefaults: { dialoguePolicy: v } })),
      policySelect('场景分机位规划模板', [
        ['auto', '随剧本动态生成机位'],
        ['master_only', '每场仅主场景定调图'],
        ['shot_reverse', '主场景 + 正反打机位'],
        ['full_coverage', '主全景 + 正反打 + 关键特写']
      ], p.planDefaults?.sceneViewTemplate ?? 'auto', v => ({ planDefaults: { sceneViewTemplate: v } })),
      policySelect('托管审核确认粒度', [
        ['minimal', '仅开局与最终成片送审'],
        ['milestones', '关键里程碑确认（试拍/阶段交付）'],
        ['every_step', '每步正文/分镜先送审再推进']
      ], p.planDefaults?.reviewMode ?? 'minimal', v => ({ planDefaults: { reviewMode: v } })),
      policySelect('Murch 剪辑选片权重', [
        ['emotion_first', '情感与表演优先（Murch 向上牺牲，推荐）'],
        ['balanced', '情感与连续性平衡（默认）'],
        ['continuity_strict', '严格物理连续性优先']
      ], p.planDefaults?.murchPriority ?? 'balanced', v => ({ planDefaults: { murchPriority: v } })),
      policySelect('6 维美学评分卡硬门禁', [
        ['false', '关闭（仅作审片参考）'],
        ['true', '开启（低分维度自动判退并生成返修方案）']
      ], String(Boolean(p.planDefaults?.aestheticGate)), v => ({ planDefaults: { aestheticGate: v === 'true' } }))
    ]),
    group('视觉媒介与角色服装锁', '写入编剧/分镜指导与人物资产约束', [
      policySelect('默认画面媒介基调', [
        ['', '随创意或剧本自由发挥'],
        ['真人电影感实拍', '真人电影感实拍'],
        ['2D韩漫厚涂', '2D 韩漫厚涂'],
        ['3D虚幻写实CG', '3D 虚幻写实 CG'],
        ['日系赛璐璐动画', '日系赛璐璐动画'],
        ['复古港风胶片', '复古港风胶片'],
        ['新中式国风', '新中式国风']
      ], p.planDefaults?.mediaStylePreset?.medium ?? '', v => ({ planDefaults: { mediaStylePreset: { medium: v } } })),
      policyToggle('严格锁定角色服装与外貌不飘（costumeLock）', Boolean(p.planDefaults?.mediaStylePreset?.costumeLock), v => ({ planDefaults: { mediaStylePreset: { costumeLock: v } } }))
    ]),
    h('section', { class: 'settings-group' },
      h('div', { class: 'settings-group-head' }, h('h3', { text: '自动化与容错开关' }), h('small', { text: '开启后减少托管制作中的人工打断' })),
      toggleList)
  ) : toggleList;

  const presetId = p.kickoff?.preset ?? (p.kickoff?.tier ? LEGACY_TIER_TO_PRESET[p.kickoff.tier] : null);
  const presetLabel = presetId ? (PRESET_NAMES[presetId] ?? presetId) : null;
  const presetBadge = presetLabel
    ? h('span', { class: 'badge info', text: '协作节奏 · ' + presetLabel + (p.kickoff?.localOnly ? ' · 只用本地素材' : '') })
    : (p.kickoff?.localOnly ? h('span', { class: 'badge info', text: '只用本地素材' }) : null);
  const applyKickoff = async (el, body, done) => {
    el.disabled = true;
    try { await api(`/projects/${projectId}/kickoff`, { method: 'POST', body }); toast(done); S.render?.({ quiet: true }); }
    catch (error) { showError(error); }
    finally { el.disabled = false; }
  };
  const localBox = h('input', { type: 'checkbox', class: 'check', checked: Boolean(p.kickoff?.localOnly) });
  localBox.addEventListener('change', () => applyKickoff(localBox, { localOnly: localBox.checked }, localBox.checked ? '已改为只用本地素材，不外发' : '已允许按需使用 AI 生成'));
  const paceRow = h('div', { class: 'stack' },
    h('div', { class: 'row' }, PACE_PRESETS.map(([id, label, desc]) => h('button', {
      type: 'button', class: 'small ' + (presetId === id ? 'primary' : ''), text: label + (presetId === id ? '（当前）' : ''),
      onclick: async e => {
        const btn = e.currentTarget;
        if (!await confirmDialog('切换到「' + label + '」', desc + ' 切换会把下面的素材、画面、预算和审核节点重置为该预设的起始值；已经做好的内容不受影响，只影响还没做的步骤。', '切换')) return;
        applyKickoff(btn, { preset: id }, '已切换到「' + label + '」');
      }
    }))),
    h('label', { class: 'row small' }, localBox, h('span', { text: '只用本地素材，不外发' })),
    h('small', { class: 'muted', text: '协作节奏决定在哪些节点停下来等你确认；下面每一项策略都可以随时单独调整。' }));
  return h('section', { class: 'card stack', id: 'sec-shot-options' },
    h('div', { class: 'row between' },
      h('div', { class: 'row' }, h('h2', { text: '协作节奏与细项设置' }), presetBadge),
      h('a', { class: 'small btn', href: `#/p/${projectId}/kickoff`, text: '打开开局设置' })),
    paceRow,
    policySections);
}

export async function moveDialog(p) {
  const form = await formDialog(`迁移「${p.title}」`, [
    { name: 'path', label: '新文件夹的完整路径（尚不存在，父目录须已存在）', required: true, value: p.path.replace(/[^/\\]+$/, '') + p.title },
    { type: 'static', text: '整个文件夹（含历史版本与素材）搬到新位置，作品 ID 不变。有 Agent 正在处理任务时不能迁移。' }
  ], '迁移');
  if (!form) return false;
  try {
    const res = await api(`/projects/${p.projectId}/move`, { method: 'POST', body: { path: form.path.trim() } });
    S.projects = []; toast('已迁移到 ' + res.path); S.render?.(); return true;
  } catch (error) { showError(error); return false; }
}

export async function deleteDialog(p) {
  if (!p.available) {
    if (!await confirmDialog('从列表移除作品', `「${p.title}」的文件夹已不在原位置。确认从作品列表移除？`, '移除', { danger: true })) return false;
    try { await api(`/projects/${p.projectId}/delete`, { method: 'POST', body: { mode: 'forget' } }); S.projects = []; toast('已从列表移除'); go('#/'); return true; }
    catch (error) { showError(error); return false; }
  }
  const same = v => v.normalize('NFC').trim() === p.title.normalize('NFC').trim();
  const mode = h('select', {}, h('option', { value: 'trash', text: '移到回收站（可恢复）' }), h('option', { value: 'forget', text: '只从作品列表移除，文件夹留在原处' }));
  const input = h('input', { placeholder: '在这里输入作品名', autocomplete: 'off' });
  const hint = h('p', { class: 'muted small' });
  const ok = h('button', { class: 'danger', type: 'submit', text: '删除' });
  const confirmRow = h('label', { class: 'field' }, h('span', {}, '请输入作品名 ', h('b', { text: p.title }), ' 确认'), input);
  const paint = () => {
    const trash = mode.value === 'trash';
    confirmRow.hidden = !trash;
    const match = same(input.value);
    ok.disabled = trash && !match;
    ok.textContent = trash ? '移到回收站' : '从列表移除';
    hint.textContent = !trash ? `文件夹保留在 ${p.path}，之后可用“打开已有项目”重新打开。`
      : match ? '确认后整个文件夹移到工作区回收站，需要时用“打开已有项目”打开即可恢复。'
      : input.value ? '作品名还不一致。' : '有 Agent 正在处理任务时不能删除。';
  };
  for (const ev of ['input', 'change', 'compositionend']) { input.addEventListener(ev, paint); mode.addEventListener(ev, paint); }
  const form = h('form', { class: 'stack' }, h('h2', { text: `删除「${p.title}」` }),
    h('label', { class: 'field' }, h('span', { text: '删除方式' }), mode), confirmRow, hint,
    h('div', { class: 'dialog-actions' }, h('button', { type: 'button', text: '取消', onclick: () => dialog.close() }), ok));
  const dialog = h('dialog', {}, form);
  paint();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => { dialog.remove(); resolve(false); });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const trash = mode.value === 'trash';
      if (trash && !same(input.value)) { paint(); input.focus(); return; }
      ok.disabled = true; ok.textContent = '处理中…';
      try {
        const res = await api(`/projects/${p.projectId}/delete`, { method: 'POST', body: trash ? { mode: 'trash', confirmTitle: p.title } : { mode: 'forget' } });
        resolve(true); dialog.close();
        S.projects = []; toast(res.trashedTo ? '已移到回收站：' + res.trashedTo : '已从列表移除'); go('#/');
      } catch (error) { showError(error); paint(); }
    });
    document.body.append(dialog); dialog.showModal(); input.focus();
  });
}

function projectLocationCard() {
  const p = { projectId: S.project.projectId, title: S.project.title, path: S.project.path, available: true };
  return h('section', { class: 'card flat stack', id: 'project-location' }, h('h2', { text: '作品位置' }),
    h('p', { class: 'small' }, '当前位置：', h('code', { text: p.path }), ' ',
      h('button', { class: 'link small', text: '在文件夹中显示', onclick: () => api(`/projects/${p.projectId}/reveal`, { method: 'POST', body: {} }).catch(showError) })),
    h('div', { class: 'row' },
      h('button', { text: '迁移作品', onclick: () => moveDialog(p) }),
      h('button', { class: 'danger', text: '删除作品', onclick: () => deleteDialog(p) })));
}

const LOCATION = { local: '本机执行', cloud: '云端生成', unknown: '执行位置未知' };
const MANUAL = { voice: '人工导入音轨', review: '人工复核' };
const FALLBACK_STEPS = ['image', 'video', 'voice'];
const SOURCE_LABEL = { call: '本次指定', task: '任务快照', project: '项目覆盖', workspace: '工作区默认', backup: '备选路线', fallback: '回退 MCP' };
export const routeKey = v => !v ? '' : v.host && !v.method ? 'agent:' + v.host : v.method === 'manual' ? 'manual' : v.method === 'host-evidence' ? 'host-evidence' : v.method === 'agent-auto' ? 'agent-auto' : v.method === 'agent-route' ? `agent-route:${v.providerId || 'default'}|${v.modelId}` : v.method === 'local-engine' ? 'local:' + v.engine : v.method === 'http-endpoint' ? 'http:' + v.url : v.method === 'agent-mcp' ? 'mcp:' + v.server : `model:${v.host}|${v.providerId}|${v.modelId}`;

export const MCP_PRESET_MODELS = {
  video: [
    { id: 'video.seedance-2.5', label: 'Seedance 2.5 (video.seedance-2.5)' },
    { id: 'video.seedance-2.5-flash', label: 'Seedance 2.5 Flash (video.seedance-2.5-flash)' },
    { id: 'video.seedance-2.0', label: 'Seedance 2.0 / Fast (video.seedance-2.0)' },
    { id: 'video.kling-4.0', label: 'Kling 4.0 (video.kling-4.0)' },
    { id: 'video.kling-3.0', label: 'Kling 3.0 Omni (video.kling-3.0)' },
    { id: 'video.minimax-h3', label: 'MiniMax H3 (video.minimax-h3)' },
    { id: 'video.qwen-wan', label: '通义万相 Wan 2.5/2.6 (video.qwen-wan)' },
    { id: 'video.midjourney', label: 'Midjourney 视频 (video.midjourney)' }
  ],
  image: [
    { id: 'image.seedream', label: 'Seedream 5.5/5 Pro/4.5/4.0 (image.seedream)' },
    { id: 'image.gpt', label: 'GPT Image (image.gpt)' },
    { id: 'image.nano-banana', label: 'Nano Banana 2.1 (image.nano-banana)' },
    { id: 'image.flux-2-pro', label: 'FLUX.2 Pro (image.flux-2-pro)' },
    { id: 'image.midjourney', label: 'Midjourney V8.2 (image.midjourney)' },
    { id: 'image.qwen-wan2.7', label: '通义万相 Wan 2.7 Pro (image.qwen-wan2.7)' },
    { id: 'image.qwen-3.0-pro', label: 'Qwen Image 3.0 Pro (image.qwen-3.0-pro)' },
    { id: 'image.novelai', label: 'NovelAI (image.novelai)' }
  ],
  voice: [
    { id: 'audio.volcengine-seed-audio', label: 'Seed Audio 1.0 (audio.volcengine-seed-audio)' },
    { id: 'audio.elevenlabs-dialogue', label: 'ElevenLabs 对话与配音 (audio.elevenlabs-dialogue)' }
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
  const sel = h('select', { class: className, 'aria-label': `${server} 子模型` },
    h('option', { value: '', text: '自动选择（不锁定子模型）', selected: !val }),
    items.map(m => h('option', {
      value: m.id,
      text: synced ? m.label : `预设 · ${m.label}`,
      selected: matched?.id === m.id
    })),
    h('option', { value: '__custom__', text: '自定义输入…', selected: isCustom }));

  const customInput = h('input', {
    class: className,
    'aria-label': `${server} 自定义能力 ID`,
    autocapitalize: 'none', spellcheck: 'false',
    value: isCustom ? val : '',
    placeholder: capability === 'video' ? '输入 Mivo 能力 ID，如 video.seedance-2.5' : '输入 Mivo 能力 ID'
  });
  const applyCustom = () => {
    const raw = customInput.value.trim();
    onSelect(raw, raw || undefined);
  };
  const customBtn = saveOnInput ? null : h('button', { type: 'button', class: className, text: '锁定模型', onclick: applyCustom });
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
    text: synced ? `已从 ${server} 同步 ${items.length} 个模型` : '当前显示常用预设，连接工具并获取模型后更新。'
  });
  return h('div', { class: 'stack small' }, sel, customRow, sourceHint);
}

export function routeOptions(capability, data) {
  if (capability === 'agent') return data.hosts.map(x => ({ key: 'agent:' + x.name, label: x.name + (data.hostsOnline.includes(x.name) ? '（在线）' : ''), value: { host: x.name } }));
  const out = [];
  for (const [host, caps] of Object.entries(data.catalogs)) for (const m of caps[capability]?.models ?? [])
    out.push({ key: `model:${host}|${m.providerId}|${m.id}`, label: `${host} · ${m.name}（${LOCATION[m.location]}）`, value: { method: 'host-model', host, modelId: m.id, providerId: m.providerId } });
  if (FALLBACK_STEPS.includes(capability)) {
    const server = data.fallback.value?.server ?? 'mivo-tool';
    out.push({ key: 'mcp:' + server, label: `Agent 的 MCP：${server}（云端生成）`, value: { method: 'agent-mcp', server } });
  }
  if (capability === 'voice') for (const { engine, label } of data.localEngines?.voice ?? []) {
    out.push({ key: 'local:' + engine, label, value: { method: 'local-engine', engine } });
  }
  if (capability === 'review') {
    out.push({ key: 'agent-auto', label: '宿主 Agent 平台自主选模（推荐 · 按模态与镜头风险三级调度，零密钥配置）', value: { method: 'agent-auto' } });
    for (const m of data.agentModels ?? []) {
      out.push({
        key: `agent-route:${m.providerId || 'default'}|${m.modelId}`,
        label: `指定平台大模型 · ${m.label || m.modelId}${m.supportsNativeAudiovisual ? ' [音画直读]' : ''}`,
        value: { method: 'agent-route', providerId: m.providerId || 'default', modelId: m.modelId, label: m.label || m.modelId, ...(m.agent && { agent: m.agent }) }
      });
    }
    out.push({ key: 'host-evidence', label: '当前 Agent 本机读片核验（支持整集托管，不外发）', value: { method: 'host-evidence' } });
  }
  if (MANUAL[capability]) out.push({ key: 'manual', label: MANUAL[capability], value: { method: 'manual' } });
  return out;
}

function routingTable(data, scope) {
  const pid = scope === 'project' ? S.project?.projectId : undefined;
  const rerender = next => { $('#routing-table').replaceWith(routingTable(next, scope)); };
  // Keep stale assignments editable even after a host is revoked.
  const showAgent = data.hosts.length > 1 || data.effective.agent?.ok === false;
  const rows = Object.entries(data.effective).filter(([capability]) => capability !== 'agent' || showAgent).map(([capability, eff]) => {
    const own = scope === 'project' ? data.project?.[capability]?.value : data.workspace[capability]?.value;
    const options = routeOptions(capability, data);
    const select = h('select', { 'aria-label': eff.label });
    const fb = data.fallback.value && FALLBACK_STEPS.includes(capability) ? `（回退到 ${data.fallback.value.server}）` : '';
    select.append(h('option', { value: '', text: scope === 'project' ? '跟随工作区默认' : capability === 'agent' ? '不指定（任一在线宿主可领取）' : '未配置' + fb }));
    for (const o of options) select.append(h('option', { value: o.key, text: o.label }));
    if (own && !options.some(o => o.key === routeKey(own))) select.append(h('option', { value: routeKey(own), text: `${own.modelId ?? own.host ?? own.server}（已不在宿主目录）` }));
    select.value = routeKey(own);
    select.addEventListener('change', async () => {
      const picked = options.find(o => o.key === select.value);
      try { rerender(await api('/routing', { method: 'POST', body: { scope, projectId: pid, capability, value: picked ? picked.value : null } })); }
      catch (error) { showError(error); select.value = routeKey(own); }
    });
    const status = eff.ok ? h('span', { class: 'badge ok', text: '可用' }) : h('span', { class: 'badge ' + (eff.code === 'ROUTE_MISSING' ? '' : 'warn'), text: eff.code === 'ROUTE_MISSING' ? '未配置' : '未就绪' });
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
      grant = h('label', { class: 'grant' }, box, `允许把本项目材料发送给 ${rt.method === 'agent-mcp' ? 'Agent 的 MCP ' + rt.server : rt.host + ' → ' + (eff.modelName ?? rt.modelId)}`);
    }
    let mcpFine = null;
    if (rt?.method === 'agent-mcp' && FALLBACK_STEPS.includes(capability)) {
      const base = own?.method === 'agent-mcp' ? own : { method: 'agent-mcp', server: rt.server || 'mivo-tool', ...(rt.capabilityId ? { capabilityId: rt.capabilityId } : {}), ...(rt.modelHint ? { modelHint: rt.modelHint } : {}), ...(rt.qualityTier ? { qualityTier: rt.qualityTier } : {}), ...(rt.clipDuration ? { clipDuration: rt.clipDuration } : {}), ...(rt.nativeAudio != null ? { nativeAudio: rt.nativeAudio } : {}) };
      const saveMcp = async patch => {
        const nextVal = { ...base, ...patch };
        if (!nextVal.modelHint) delete nextVal.modelHint;
        if (!nextVal.capabilityId) delete nextVal.capabilityId;
        try { rerender(await api('/routing', { method: 'POST', body: { scope, projectId: pid, capability, value: nextVal } })); toast('已更新 MCP 参数'); }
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
        const s = h('select', { class: 'small', 'aria-label': '视频画质' }, [
          ['auto', '画质自动'], ['standard', '标准'], ['720p', '720P'], ['1080p', '1080P']
        ].map(([v, l]) => h('option', { value: v, text: l, selected: v === (base.qualityTier ?? 'auto') })));
        s.onchange = () => saveMcp({ qualityTier: s.value });
        return s;
      })() : null;
      const durSel = capability === 'video' ? (() => {
        const s = h('select', { class: 'small', 'aria-label': '镜头时长' }, [
          ['auto', '时长自动'], ['short', '短镜 4-5s'], ['long', '长镜 8-10s']
        ].map(([v, l]) => h('option', { value: v, text: l, selected: v === (base.clipDuration ?? 'auto') })));
        s.onchange = () => saveMcp({ clipDuration: s.value });
        return s;
      })() : null;
      const audioBox = capability === 'video' ? (() => {
        const b = h('input', { type: 'checkbox', class: 'check', checked: base.nativeAudio === true });
        b.onchange = () => saveMcp({ nativeAudio: b.checked });
        return h('label', { class: 'row small' }, b, '原生同期声');
      })() : null;
      mcpFine = h('div', { class: 'stack small mcp-options', role: 'group', 'aria-label': `${eff.label}参数` },
        submodelCtl,
        tierSel || durSel || audioBox ? h('div', { class: 'row mcp-video' }, tierSel, durSel, audioBox) : null);
    }
    if (capability === 'review' && own?.method === 'agent-route') {
      const model = data.agentModels?.find(m => m.modelId === own.modelId && m.providerId === own.providerId);
      if (model?.efforts?.length) {
        const effort = h('select', { 'aria-label': '审片推理强度' },
          h('option', { value: '', text: '推理强度跟随模型' }),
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
      ? '确认材料去向后，可在下方授权。'
      : eff.code === 'ROUTE_MISSING' ? '请在此选择工具或模型。' : eff.nextStep;
    return h('tr', {},
      h('td', {}, h('b', { text: eff.label })),
      h('td', {}, select),
      h('td', {}, h('div', { class: 'stack' }, h('div', { class: 'row' }, status, eff.source ? h('span', { class: 'badge', text: SOURCE_LABEL[eff.source] }) : null),
        h('span', { class: 'small ' + (eff.ok ? '' : 'muted'), text: eff.ok ? (eff.chain ?? '') + (eff.needsGrant ? '。会把材料发往外部，各项目需先允许' : '') : `${eff.reason}。${guidance ?? ''}` }), mcpFine, grant)));
  });
  const fbRow = scope === 'workspace' ? (() => {
    const server = data.fallback.value?.server ?? 'mivo-tool';
    const select = h('select', { 'aria-label': '回退策略' },
      h('option', { value: 'on', text: `未配置时使用 Agent 的 MCP ${server}` }),
      h('option', { value: 'unavailable', text: `未配置或原模型不可用时均自动回退到 MCP ${server}` }),
      h('option', { value: 'off', text: '暂停这一步，提示去配置' }));
    select.value = !data.fallback.value ? 'off' : data.fallback.value.onUnavailable ? 'unavailable' : 'on';
    select.addEventListener('change', async () => {
      const val = select.value === 'off' ? { disabled: true } : select.value === 'unavailable' ? { server, onUnavailable: true } : null;
      try { rerender(await api('/routing', { method: 'POST', body: { scope: 'workspace', capability: 'fallback', value: val } })); }
      catch (error) { showError(error); }
    });
    return h('tr', {}, h('td', {}, h('b', { text: '回退策略' })), h('td', {}, select),
      h('td', { class: 'small muted', text: '出图、出片、配音未配置或主模型离线时的处理。MCP 由执行任务的 Agent 在它自己的会话里调用；实片审查不回退。' }));
  })() : null;
  return h('div', { class: 'table-wrap', id: 'routing-table' }, h('table', {},
    h('thead', {}, h('tr', {}, ['环节', '工具与模型', '状态'].map(t => h('th', { text: t })))),
    h('tbody', {}, rows, fbRow)));
}

function localToolsRepairCard(initialRepair, onUpdated) {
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
      'aria-label': 'FFmpeg 可执行文件或 bin 目录',
      autocapitalize: 'none', spellcheck: 'false',
      value: repair?.savedPaths?.ffmpeg || t.ffmpeg || '',
      placeholder: repair?.pathExample || '填写本机 ffmpeg 可执行文件完整路径'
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
        else toast(res.message || '工具检查完成');
        onUpdated?.(res);
      } catch (error) {
        showError(error);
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
        text: busy ? '检测中…' : '重新扫描本机',
        onclick: () => runAction({ action: 'rescan', tool: 'ffmpeg' })
      })
    ];
    if (!ffmpegOk && repair?.canAutoInstall) {
      actions.unshift(h('button', {
        type: 'button',
        class: 'small primary',
        disabled: busy,
        text: busy ? '正在安装 FFmpeg…' : `⚡ 一键自动安装 FFmpeg（${repair.autoInstallLabel || repair.preferredMethod}）`,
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
        text: '校验并保存路径',
        onclick: () => runAction({ action: 'set_path', tool: 'ffmpeg', customPath: pathInput.value })
      }));
    const advancedBox = !ffmpegOk
      ? h('details', { class: 'small' },
        h('summary', { class: 'muted', text: '手动备选：查看终端命令或指定 FFmpeg 文件或 bin 目录' }),
        h('div', { class: 'stack' },
          cmd ? h('div', { class: 'tool-cmd-row small' },
            h('span', { class: 'muted', text: `${repair?.platformLabel || '本机'} 命令：` }),
            h('code', { text: cmd }),
            h('button', {
              type: 'button',
              class: 'small',
              text: '复制命令',
              onclick: () => navigator.clipboard?.writeText(cmd).then(() => toast('已复制安装命令')).catch(() => {})
            })) : null,
          pathRow))
      : pathRow;

    card.replaceChildren(...[
      h('div', { class: 'row between' },
        h('div', { class: 'row' },
          h('h2', { text: `本机媒体工具（${repair?.platformLabel || '本机'}）` }),
          badge(ffmpegOk, 'FFmpeg & ffprobe 就绪', '待补齐 FFmpeg（仅影响审片与合片）')),
        h('div', { class: 'row' }, ...actions)),
      h('div', { class: 'row' },
        badge(Boolean(t.ffmpeg), `ffmpeg：${t.ffmpeg}`, 'ffmpeg：未找到'),
        badge(Boolean(t.ffprobe), `ffprobe：${t.ffprobe}`, 'ffprobe：未找到'),
        badge(Boolean(t.say || t.edgeTts || t.windowsSapi),
          t.say ? 'macOS say 可用' : t.windowsSapi ? 'Windows SAPI 可用' : 'edge-tts 可用',
          '离线语音：未检测到（可用模型原声）')),
      manualNote ? h('p', { class: 'why waiting_grant small', text: manualNote }) : null,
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
    ['quick_shoot', '快速试拍（跳过设定阻塞）']
  ].map(([id, label]) => h('option', { value: id, text: label, selected: id === currentPreset })));
  const autoGrantBox = h('input', { type: 'checkbox', class: 'check', checked: Boolean(dk.grantWorkspaceModels) });

  const saveDefaults = async (el, patch) => {
    el.disabled = true;
    try {
      const res = await api('/workspace/defaults', { method: 'POST', body: patch });
      toast('新建作品默认策略已保存');
      onData(res.routing);
    } catch (error) {
      showError(error);
    } finally {
      el.disabled = false;
    }
  };

  presetSel.addEventListener('change', () => saveDefaults(presetSel, { preset: presetSel.value, tier: null }));
  autoGrantBox.addEventListener('change', () => saveDefaults(autoGrantBox, { grantWorkspaceModels: autoGrantBox.checked }));

  const unsetCount = ['image', 'video', 'voice', 'review'].filter(c => !data.workspace?.[c]?.value && (c !== 'voice' || data.localEngines?.voice?.some(v => v.engine !== 'edge-tts'))).length;
  const recommendBtn = h('button', {
    type: 'button',
    class: 'small ' + (unsetCount ? 'primary' : ''),
    text: '补齐未配置的工具', hidden: !unsetCount,
    onclick: async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await api('/routing/recommend', { method: 'POST', body: { enableAutoGrant: false } });
        toast(res.applied?.length ? `已自动配置：${res.applied.map(c => res.effective[c].label).join('、')}` : '没有其他可自动配置的工具');
        onData(res);
      } catch (error) {
        showError(error);
      } finally {
        btn.disabled = false;
      }
    }
  });

  return h('section', { class: 'card flat stack', id: 'sec-workspace-defaults' },
    h('div', { class: 'row between' },
      h('h2', { text: '新建作品默认策略' }),
      recommendBtn),
    h('div', { class: 'settings-fields' },
      h('label', { class: 'field' }, h('span', { text: '新建作品默认协作节奏' }), presetSel)),
    h('label', { class: 'setting-toggle-row policy-toggle' },
      autoGrantBox,
      h('span', { class: 'setting-toggle-text' },
        h('b', { text: '新建作品默认沿用工作区模型并自动允许外发' }),
        h('small', { text: '开启后，新作品可直接把材料发给默认云端工具。关闭后，每部作品单独授权。' }))));
}

export async function projectSettingsTab() {
  const data = await api('/routing?projectId=' + encodeURIComponent(S.project.projectId));
  const jump = (id, label) => h('button', { type: 'button', class: 'small chip', text: label,
    onclick: () => document.getElementById(id)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }) });
  const toolsAlert = data.tools && !data.tools.ffmpegReady
    ? h('div', { class: 'why waiting_grant row between' },
      h('span', { text: '本机尚未检测到完整的 FFmpeg / ffprobe（写剧本与出图不受影响，但抽帧审片与合片前需要补齐）。' }),
      h('a', { class: 'btn small primary', href: '#/settings/routing', text: '去工具自检一键补齐' }))
    : null;
  return h('div', { class: 'stack' },
    heading('项目设置', null, jump('sec-shot-options', '镜头策略'), jump('sec-preferences', '创作偏好'), jump('sec-routing', '模型与外发授权'), jump('project-location', '作品位置')),
    toolsAlert,
    shotOptionsCard(data.projectId, data.shotOptions, data.automationOptions, data.autonomy, data.policies),
    await preferencesCard(S.project.projectId),
    h('section', { class: 'stack', id: 'sec-routing' },
      h('h2', { text: '模型覆盖与材料去向' }),
      h('p', { class: 'muted', text: '本项目默认严格本地（除非已在全局开启新建默认自动授权）：云端或执行位置未知的工具需允许“哪一环节发给谁”。调用顺序：本次指定 → 项目覆盖 → 工作区默认。' }),
      routingTable(data, 'project')),
    projectLocationCard());
}

export async function settingsView(r, frame) {
  let body;
  if (r.page === 'hosts') {
    const data = await api('/hosts');
    body = h('div', { class: 'stack' }, heading('宿主与连接'),
      h('p', { class: 'muted', text: '每个宿主使用独立的本机凭据。撤销在命令行执行：openbacklot host revoke <名称>。' }),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['宿主', '客户端', '握手', '能力', '在线'].map(t => h('th', { text: t })))),
        h('tbody', {}, data.hosts.map(x => h('tr', {},
          h('td', {}, h('b', { text: x.name })),
          h('td', { class: 'small', text: x.client ? `${x.client.title ?? x.client.name} ${x.client.version ?? ''}` : '—' }),
          h('td', { class: 'small', text: x.advice }),
          h('td', { class: 'small', text: x.report ? `${x.report.executionLocation === 'local' ? '本机执行' : '云端'} · 会话内领取 ${x.report.supports.sessionClaim ? '✓' : '待验证'} · 自动接单 ${x.report.supports.autoClaim ? '✓' : '待验证'}` : '待验证' }),
          h('td', {}, h('span', { class: 'badge ' + (data.online.includes(x.name) ? 'ok' : ''), text: data.online.includes(x.name) ? '在线' : '离线' }))))))));
  } else {
    const [routing, status] = await Promise.all([api('/routing'), api('/tools').catch(() => null)]);
    let data = routing;
    let verifiedTools = status?.repair ?? routing.tools;
    const engines = engineCard(status?.engines);
    const hostWrap = h('div', { class: 'stack' });
    const renderRoutingPage = nextData => {
      if (nextData) data = nextData;
      hostWrap.replaceChildren(...[
        routingTable(data, 'workspace'),
        workspaceDefaultsCard(data, renderRoutingPage),
        localToolsRepairCard(verifiedTools, result => { verifiedTools = result; }),
        engines,
        Object.keys(data.catalogs).length ? null : h('p', { class: 'muted small', text: '尚未收到宿主的模型目录。如需使用 Cindy 内置模型，请打开 OpenBacklot 插件设置页同步目录。' })
      ].filter(Boolean));
    };
    renderRoutingPage(data);
    body = h('div', { class: 'stack' }, heading('Agent 与媒体工具'),
      h('p', { class: 'muted', text: 'OB 会自动选择可用工具。可在这里修改默认值，或直接告诉 Agent。单部作品可在项目设置中另选模型和调整外发授权。' }),
      hostWrap);
  }
  frame(r, [['设置'], [r.page === 'hosts' ? '宿主与连接' : 'Agent 与媒体工具']], body);
}
