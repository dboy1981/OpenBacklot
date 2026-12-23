import { builtinMotionDialog } from './edit-asset-library.js';
import { msg } from './i18n.js';
// Pure-edit Packaging, Web Motion & Blueprint visual studio panel.
// Zero inline style attributes (strict CSP compliant) and reuses shared caption-motion.js painter for 1:1 live preview.
import { h, icon, api, toast, showError, confirmDialog, formDialog } from './dom.js';
import { estimateWordsFromCues, markEmphasisWords, paintCaptionOverlay } from './caption-motion.js';

const PRESET_OPTIONS = [
  ['none', msg('关闭（默认静态字幕）')],
  ['neon_highlight', msg('荧光逐词高亮')],
  ['box_pop', msg('胶囊弹窗逐词')],
  ['clean_karaoke', msg('清爽卡拉 OK')],
  ['minimal_bar', msg('极简底部细条')]
];
const PRESET_LABELS = Object.fromEntries(PRESET_OPTIONS);

const POSITION_OPTIONS = [
  ['bottom', msg('底部安全区')],
  ['lower_third', msg('下三分之一')],
  ['center', msg('画面居中')]
];

const PAGING_OPTIONS = [
  ['cue', msg('按原字幕句分页')],
  ['rhythm', msg('按语速停顿节奏分页')]
];

const CALLOUT_KIND_OPTIONS = [
  ['badge', msg('角标提示')],
  ['stat', msg('大字数据卡')],
  ['quote', msg('金句引用')],
  ['bullet_list', msg('要点清单')],
  ['chapter', msg('章节标头')]
];
const CALLOUT_KIND_LABELS = Object.fromEntries(CALLOUT_KIND_OPTIONS);

const ANCHOR_OPTIONS = [
  ['top_right', msg('右上角')],
  ['top_left', msg('左上角')],
  ['lower_third', msg('左下安全区')],
  ['center_card', msg('画面中央')]
];
const ANCHOR_LABELS = Object.fromEntries(ANCHOR_OPTIONS);

const THEME_OPTIONS = [
  ['midnight', msg('深夜冷蓝')],
  ['amber_noir', msg('琥珀胶片')],
  ['crimson_alert', msg('警报红')],
  ['clean_paper', msg('简约米白')],
  ['apple_light', msg('极简浅白')],
  ['terminal_dark', msg('终端霓虹绿')]
];
const THEME_LABELS = Object.fromEntries(THEME_OPTIONS);

const MOTION_TEMPLATE_OPTIONS = [
  ['brand_intro', msg('品牌片头')],
  ['brand_feature', msg('功能展示')],
  ['brand_compare', msg('双图对比')],
  ['brand_outro', msg('品牌片尾')],
  ['kinetic_title', msg('大字卡点标题（kinetic_title）')],
  ['title_card', msg('片头 / 剧名卡（title_card）')],
  ['chapter_card', msg('章节字幕卡（chapter_card）')],
  ['feature_showcase', msg('产品界面推镜高亮（feature_showcase）')],
  ['metric_counter', msg('数据滚动对比卡（metric_counter）')],
  ['chat_bubble', msg('手机聊天气泡（chat_bubble）')],
  ['lower_third_callout', msg('透明角标 / 头衔条（lower_third_callout）')],
  ['knowledge_stage', msg('科普分屏展台（knowledge_stage）')],
  ['countdown', msg('倒计时脉冲环（countdown）')],
  ['custom_html', msg('自定义 HTML 动效（custom_html）')]
];
const MOTION_TEMPLATE_LABELS = Object.fromEntries(MOTION_TEMPLATE_OPTIONS.map(([k, v]) => [k, v.split(/[（(]/)[0].trim()]));

const CATEGORY_OPTIONS = [
  ['all', msg('全部蓝图')],
  ['launch', msg('产品发布')],
  ['oral', msg('真人口播')],
  ['trailer', msg('短剧预告')],
  ['qa', msg('问答拆条')],
  ['recap', msg('节奏混剪')],
  ['custom', msg('自定义')]
];

const ACCENT_SWATCHES = [
  ['#facc15', msg('荧光黄'), 'em-sw-yellow'],
  ['#22c55e', msg('霓虹绿'), 'em-sw-green'],
  ['#38bdf8', msg('冰蓝'), 'em-sw-cyan'],
  ['#f97316', msg('活力橙'), 'em-sw-orange'],
  ['#f43f5e', msg('玫红'), 'em-sw-rose'],
  ['#a855f7', msg('电光紫'), 'em-sw-purple']
];

const SCOPE_LABELS = { builtin: msg('内置母版'), library: msg('全局蓝图库'), project: msg('本作品快照') };

function paintRhythmBar(canvas, shots) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const total = shots.reduce((n, s) => n + (Number(s.duration) || 1), 0) || 1;
  const colors = { footage: '#0ea5e9', motion: '#f59e0b', ai_shot: '#a855f7' };
  let x = 0;
  shots.forEach((s, i) => {
    const w = Math.max(4, Math.round(((Number(s.duration) || 1) / total) * W));
    ctx.fillStyle = colors[s.carrier] || '#64748b';
    ctx.fillRect(x, 0, Math.max(2, w - (i === shots.length - 1 ? 0 : 2)), H);
    x += w;
  });
}

function buildSampleWords(captionStyle) {
  const cues = [
    { start: 0.1, end: 1.9, text: msg('OpenBacklot 本地逐帧渲染') },
    { start: 2.0, end: 3.8, text: msg('荧光字幕与要点弹卡一步到位') }
  ];
  const words = estimateWordsFromCues(cues);
  return markEmphasisWords(words, captionStyle?.emphasisWords?.length ? captionStyle.emphasisWords : ['OpenBacklot', msg('荧光字幕')]);
}

// Timeline occurrences and reusable source files have different counts.
// Both the visual composer and Agent-created motion clips can be reused.
function motionInventory({ plan, assets = [] }) {
  const sources = assets.filter(a => a.motionSpec || a.webMotion);
  const byId = new Map(sources.map(a => [a.id, a]));
  const clips = plan.clips.map((item, i) => ({
    clip: i + 1, item, asset: byId.get(item.id)
  })).filter(row => row.asset);
  return { sources, clips, overlays: plan.motionOverlays ?? [] };
}

export async function openMotionDialog({ assets = [], send, perform, reload, presetPlacement = 'clip', existing = null }) {
  const imgAssets = assets.filter(a => a.kind === 'image');
  const isUpdate = Boolean(existing);
  const spec = existing?.spec ?? {};
  if (existing && spec.libraryPackId?.startsWith('builtin-')) {
    return perform(async () => {
      const { library } = await send('library', { action: 'list', query: spec.libraryPackId });
      const pack = library.packs.find(p => p.id === spec.libraryPackId && p.scope === 'builtin' && p.format === 'web_motion');
      if (!pack) throw new Error(msg('未找到资源包'));
      const config = await builtinMotionDialog(pack, existing.placement === 'overlay' ? existing :
        { ...existing, start: 0, end: spec.duration ?? pack.defaults.duration });
      if (!config) return;
      const target = existing.placement === 'overlay' ? { id: existing.id } : { clip: existing.clip };
      await send('motion', { action: 'update', placement: existing.placement, ...target, ...config });
      await reload();
    });
  }
  const packData = await api('/library/packs').catch(() => ({ motionTemplates: [] }));
  const packOptions = (packData.motionTemplates ?? []).map(t => [t.ref, msg`资源包：${t.name}（${t.ref}）`]);
  const library = await send('library', { action: 'list', kind: 'sticker' }).catch(() => null);
  const stickers = (library?.library?.packs ?? []).filter(p => p.format === 'lottie');
  const templateOptions = [...MOTION_TEMPLATE_OPTIONS, ...packOptions];
  for (const item of stickers) {
    const ref = 'pack:' + item.id;
    if (!packOptions.some(([id]) => id === ref)) templateOptions.push([ref, 'Lottie · ' + item.name]);
  }
  const currentTemplate = spec.packTemplate ?? spec.template ?? (presetPlacement === 'overlay' ? 'lower_third_callout' : 'kinetic_title');
  if (spec.lottie && !templateOptions.some(([id]) => id === currentTemplate)) {
    templateOptions.push([currentTemplate, 'Lottie · ' + currentTemplate]);
  }
  const fields = [
    ...(!isUpdate ? [{
      name: 'placement', label: msg('添加方式'), type: 'select', value: presetPlacement,
      options: [['clip', msg('独立动效片段（插入时间线）')], ['overlay', msg('透明动效叠层（叠在当前视频上）')]]
    }] : []),
    { name: 'template', label: msg('动效模板'), type: 'select', value: currentTemplate, options: templateOptions },
    { name: 'theme', label: msg('视觉主题'), type: 'select', value: spec.theme ?? 'midnight', options: THEME_OPTIONS },
    { name: 'title', label: msg('主标题'), value: spec.title ?? msg('核心亮点'), placeholder: msg('标题文案 / 手机联系人') },
    { name: 'subtitle', label: msg('副标题（可选）'), value: spec.subtitle ?? '', placeholder: msg('副标题或补充信息') },
    ...(imgAssets.length ? [{
      name: 'assetId', label: msg('引用本作品图片（产品界面/自定义 HTML 可用）'), type: 'select',
      value: spec.assetId ?? spec.assets?.primary ?? '', options: [['', msg('不引用图片')], ...imgAssets.map(a => [a.id, a.name])]
    },{
      name:'second',label:msg('对比图（可选）'),type:'select',
      value:spec.assets?.secondary??'',options:[['',msg('不引用图片')],...imgAssets.map(a=>[a.id,a.name])]
    }] : []),
    { name: 'duration', label: msg('时长（秒，1–30）'), type: 'number', value: String(spec.duration ?? 3) },
    { name: 'start', label: msg('叠层开始秒数（仅透明叠层生效）'), type: 'number', value: String(existing?.start ?? 0) },
    { name: 'beats', label: msg('节拍卡点秒数（可选，逗号分隔，如 0.2,1.0,1.8）'), value: Array.isArray(spec.beats) ? spec.beats.join(',') : '' },
    { name: 'html', label: msg('自定义 HTML（仅 custom_html 填写；支持 __obRender(t) 或 CSS @keyframes）'), type: 'textarea', code: true, value: spec.html ?? '', placeholder: '<!doctype html><html>...</html>' }
  ];
  const form = await formDialog(isUpdate ? msg('修改并重渲代码动效') : msg('添加代码动效镜头 / 透明叠层'), fields, isUpdate ? msg('重渲替换') : msg('渲染并加入'));
  if (!form) return;
  const placement = isUpdate ? existing.placement : form.placement;
  const duration = Math.max(1, Math.min(30, Number(form.duration) || 3));
  const start = Math.max(0, Number(form.start) || 0);
  const beats = (form.beats || '').split(/[,，\s]+/).map(Number).filter(Number.isFinite);
  perform(async () => {
    const res = await send('motion', {
      action: isUpdate ? 'update' : 'add',
      placement,
      ...(isUpdate && placement === 'overlay' ? { id: existing.id } : {}),
      ...(isUpdate && placement === 'clip' ? { clip: existing.clip } : {}),
      template: form.template,
      theme: form.theme,
      title: form.title,
      subtitle: form.subtitle,
      duration,
      ...(form.assetId ? { assetId: form.assetId } : {}),
      ...(form.template==='brand_compare'&&form.assetId&&form.second?{assets:{primary:form.assetId,secondary:form.second}}:{}),
      ...(beats.length ? { beats } : {}),
      ...(placement === 'overlay' ? { start, end: start + duration } : {}),
      ...(form.template === 'custom_html' ? { html: form.html } : {})
    });
    toast(res.motion?.checkSheet
      ? msg('自定义 HTML 动效已渲染，已生成 3 帧自检图供核对')
      : (placement === 'overlay' ? msg('透明动效叠层已渲染') : msg('代码动效片段已渲染')));
    await reload();
  });
}

export function motionStudioPanel({ state, send, patch, perform, button, choose, wrap, running, ui, reload,
  library, saved, locate, trackLocked, activeClip }) {
  const { plan, assets = [] } = state;
  const captionStyle = plan.captionStyle ?? null;
  const callouts = plan.callouts ?? [];
  const { sources, clips: motionClips, overlays: motionOverlays } = motionInventory(state);
  const panel = h('div', { class: 'ed-motion' });
  let rafId = 0;
  const stopPreview = () => { if (rafId) { cancelAnimationFrame(rafId); rafId = 0; } };
  ui.bpCategory ??= 'all';

  const loadBlueprints = async (force = false) => {
    if (ui.blueprintsLoading && !force) return;
    ui.blueprintsLoading = true;
    ui.blueprintsError = null;
    try {
      const args = { action: 'list', ...(ui.bpCategory !== 'all' ? { category: ui.bpCategory } : {}) };
      const res = await send('blueprint', args);
      ui.blueprints = res.blueprints ?? [];
      ui.blueprintsLoaded = true;
    } catch (e) {
      ui.blueprintsError = e.message;
    } finally {
      ui.blueprintsLoading = false;
      ui.refreshBlueprints?.();
    }
  };

  const openCalloutDialog = async (existing = null, index = -1) => {
    const form = await formDialog(existing ? msg('编辑要点弹卡') : msg('新增要点弹卡'), [
      { name: 'kind', label: msg('弹卡类型'), type: 'select', value: existing?.kind ?? 'stat', options: CALLOUT_KIND_OPTIONS },
      { name: 'title', label: msg('主标题（1–80 字）'), value: existing?.title ?? '', required: true, placeholder: msg('例如：3x 提速 / 核心结论') },
      { name: 'body', label: msg('补充说明（可选，最多 200 字）'), value: existing?.body ?? '', placeholder: msg('一句话展开说明') },
      { name: 'items', label: msg('清单项（每行 1 条，最多 6 项，清单卡适用）'), type: 'textarea', value: (existing?.items ?? []).join('\n'), placeholder: msg('本地逐帧渲染\n支持透明叠加') },
      { name: 'start', label: msg('出现秒数'), type: 'number', value: String(existing?.start ?? 0.5) },
      { name: 'end', label: msg('消失秒数'), type: 'number', value: String(existing?.end ?? 3.5) },
      { name: 'anchor', label: msg('画面位置'), type: 'select', value: existing?.anchor ?? 'top_right', options: ANCHOR_OPTIONS },
      { name: 'theme', label: msg('视觉主题'), type: 'select', value: existing?.theme ?? 'midnight', options: THEME_OPTIONS }
    ], existing ? msg('保存弹卡') : msg('添加到时间线'));
    if (!form) return;
    const start = Number(form.start), end = Number(form.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      return toast(msg('弹卡起止秒数无效，结束须大于开始'));
    }
    const items = (form.items || '').split(/\n+/).map(x => x.trim()).filter(Boolean).slice(0, 6);
    const entry = {
      start, end, kind: form.kind, title: form.title.trim(),
      ...(form.body.trim() ? { body: form.body.trim() } : {}),
      ...(items.length ? { items } : {}),
      anchor: form.anchor, theme: form.theme
    };
    const next = callouts.slice();
    if (index >= 0) next[index] = entry;
    else next.push(entry);
    patch({ op: 'settings', callouts: next });
  };

  const openMotion = (presetPlacement = 'clip', existing = null) =>
    openMotionDialog({ assets, send, perform, reload, presetPlacement, existing });

  const openBlueprintApplyDialog = async bpSummary => {
    let full;
    try {
      full = await send('blueprint', { action: 'read', id: bpSummary.id });
    } catch (e) { return showError(e); }
    const bp = full.blueprint;
    const mediaOpts = [['', msg('自动生成节奏占位卡（稍后替换）')], ...assets.filter(a => ['video', 'image'].includes(a.kind)).map(a => [a.id, `${a.name}（${a.kind === 'video' ? a.duration + 's' : msg('图片')}）`])];
    const imgOpts = [['', msg('不绑定图片')], ...assets.filter(a => a.kind === 'image').map(a => [a.id, a.name])];
    const fields = [
      { type: 'static', text: msg`${bp.name} · ${bp.aspectRatio} · ${bp.targetDuration}s · ${bp.shots.length} 镜。绑定好实拍素材与标题文案后将一次性生成时间线，可随时撤销。` },
      ...bp.shots.slice(0, 12).map(s => {
        if (s.carrier === 'motion') {
          if (s.template === 'feature_showcase' && imgOpts.length > 1) {
            return { name: 'slot_' + s.seq, label: msg`#${s.seq} [${s.role} · ${s.duration}s · ${MOTION_TEMPLATE_LABELS[s.template] || s.template}] 绑定产品图`, type: 'select', value: '', options: imgOpts };
          }
          return { name: 'slot_' + s.seq, label: msg`#${s.seq} [${s.role} · ${s.duration}s · ${MOTION_TEMPLATE_LABELS[s.template] || s.template}] 文案 (${s.slot})`, value: '', placeholder: msg`留空使用默认：${bp.name} · ${s.role}` };
        }
        return { name: 'slot_' + s.seq, label: msg`#${s.seq} [${s.role} · ${s.duration}s · 实拍槽位] 选择素材 (${s.slot})`, type: 'select', value: '', options: mediaOpts };
      })
    ];
    const form = await formDialog(msg('套用蓝图并绑定素材 · ') + bp.name, fields, msg('套用到当前时间线'));
    if (!form) return;
    const bindings = {};
    bp.shots.slice(0, 12).forEach(s => {
      const val = (form['slot_' + s.seq] ?? '').trim();
      if (!val) return;
      if (s.carrier === 'motion') {
        if (s.template === 'feature_showcase' && imgOpts.some(([id]) => id === val)) bindings[s.slot] = { title: s.role, assetId: val };
        else bindings[s.slot] = { title: val };
      } else {
        bindings[s.slot] = val;
      }
    });
    perform(async () => {
      const res = await send('blueprint', { action: 'apply', id: bp.id, bindings });
      toast(res.next || msg('蓝图已套用'));
      await reload();
    });
  };

  const openBlueprintEditorDialog = async (initialMd = '', title = msg('编辑 / 新建节奏蓝图（Blueprint.md）')) => {
    const templateMd = initialMd || `---\nschema: openbacklot.blueprint/v1\nid: my_custom_bp\nname: 我的自定义节奏蓝图\ncategory: custom\naspectRatio: "9:16"\ntargetDuration: 15\ntheme: midnight\ncaptionPreset: neon_highlight\n---\n\n## 节奏与声画规则\n- 前 2 秒大字钩子开场，随后进入实拍主体\n\n## 镜头与包装序列\n| seq | role | duration | carrier | template | overlay | audioCue | slot |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n| 1 | hook | 2.5 | motion | kinetic_title | none | 0.0s 重音进 | {{hook_title}} |\n| 2 | main | 10 | footage | - | callout:badge | 原声直进 | {{clip_main}} |\n| 3 | cta | 2.5 | motion | title_card | none | 渐弱收口 | {{cta_title}} |\n`;
    const form = await formDialog(title, [
      { name: 'scope', label: msg('保存范围'), type: 'select', value: 'library', options: [['library', msg('全局蓝图库（所有作品共享）')], ['project', msg('仅保存到当前作品')]] },
      { name: 'markdown', label: msg('Blueprint.md 内容（修改 id 可另存为新蓝图，不能覆盖 builtin:*）'), type: 'textarea', code: true, value: templateMd, required: true }
    ], msg('校验并保存'));
    if (!form) return;
    perform(async () => {
      await send('blueprint', { action: 'save', scope: form.scope, markdown: form.markdown });
      toast(form.scope === 'library' ? msg('蓝图已存入全局蓝图库') : msg('蓝图已保存到当前作品'));
      await loadBlueprints(true);
    });
  };

  const openFromReferenceDialog = async () => {
    let refs = [];
    try {
      const res = await send('reference');
      refs = res.references ?? [];
    } catch (e) { return showError(e); }
    if (!refs.length) {
      return toast(msg('当前作品还没有登记参考片，可先让 Agent 分析一条本地参考视频'));
    }
    const form = await formDialog(msg('从已登记参考片生成蓝图'), [
      { name: 'referenceId', label: msg('选择参考片'), type: 'select', value: refs[0].id, options: refs.map(r => [r.id, msg`${r.name}（${r.duration}s · ${r.notes} 条笔记）`]) },
      { name: 'id', label: msg('蓝图 ID（小写字母/数字/下划线）'), value: 'ref_' + refs[0].id.slice(0, 8), required: true },
      { name: 'name', label: msg('蓝图名称'), value: msg('参考节奏 · ') + refs[0].name.replace(/\.[^.]+$/, '').slice(0, 24), required: true },
      { name: 'category', label: msg('分类'), type: 'select', value: 'custom', options: CATEGORY_OPTIONS.slice(1) },
      { name: 'scope', label: msg('保存位置'), type: 'select', value: 'library', options: [['library', msg('存入全局蓝图库（跨作品复用）')], ['project', msg('仅当前作品')]] }
    ], msg('生成并保存蓝图'));
    if (!form) return;
    perform(async () => {
      const res = await send('blueprint', {
        action: 'from_reference',
        referenceId: form.referenceId,
        id: form.id.trim(),
        name: form.name.trim(),
        category: form.category,
        save: true,
        scope: form.scope
      });
      toast(msg`已生成蓝图「${res.blueprint.name}」（${res.blueprint.shots.length} 镜）`);
      await loadBlueprints(true);
    });
  };

  function renderCaptionsTab() {
    const draft = ui.captionDraft ?? {
      preset: captionStyle?.preset ?? 'none',
      position: captionStyle?.position ?? 'bottom',
      paging: captionStyle?.paging ?? 'cue',
      accentColor: captionStyle?.accentColor ?? '#facc15',
      emphasisText: (captionStyle?.emphasisWords ?? []).join('，')
    };
    ui.captionDraft = draft;

    // Live 1:1 Canvas preview stage
    const canvas = h('canvas', { class: 'em-preview-canvas', width: 640, height: 360, 'aria-label': msg('荧光字幕与要点弹卡实时预览') });
    const previewHint = h('span', { class: 'muted small', text: draft.preset === 'none' && !callouts.length ? msg('选择一种荧光字幕预设或添加弹卡即可实时预览动效') : msg('1:1 复刻离线渲染效果 · 自动循环预览') });
    let paused = false;
    const toggleBtn = button(msg('暂停预览'), () => {
      paused = !paused;
      toggleBtn.textContent = paused ? msg('继续预览') : msg('暂停预览');
    }, false, 'small');

    const drawLive = now => {
      if (!canvas.isConnected || !captions.open) { rafId = 0; return; }
      if (!paused) {
        const t = ((now / 1000) % 4.0);
        const ctx = canvas.getContext('2d');
        // Subtle cinema backdrop grid so transparent effects & contrast are obvious
        const g = ctx.createLinearGradient(0, 0, 640, 360);
        g.addColorStop(0, '#0f172a');
        g.addColorStop(1, '#1e293b');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 640, 360);

        const activeStyle = draft.preset === 'none'
          ? null
          : {
            preset: draft.preset,
            position: draft.position,
            ...(draft.paging === 'rhythm' ? { paging: 'rhythm' } : {}),
            accentColor: /^#[0-9a-fA-F]{6}$/.test(draft.accentColor) ? draft.accentColor : '#facc15',
            maxCharsPerLine: 16,
            emphasisWords: draft.emphasisText.split(/[,，、\s]+/).map(x => x.trim()).filter(Boolean)
          };
        const sampleWords = activeStyle ? buildSampleWords(activeStyle) : [];
        const sampleCallouts = callouts.length
          ? callouts.slice(0, 2).map(c => ({ ...c, start: 0.2, end: 3.7 }))
          : (activeStyle ? [{ start: 0.4, end: 3.5, kind: 'stat', title: msg('3x 提速'), body: msg('要点弹卡示例'), anchor: 'top_right', theme: 'midnight' }] : []);

        // Paint overlay on an offscreen canvas then blit onto dark preview backdrop
        if (!canvas._ov) {
          canvas._ov = document.createElement('canvas');
          canvas._ov.width = 640;
          canvas._ov.height = 360;
        }
        paintCaptionOverlay(canvas._ov, {
          fullWidth: 640, fullHeight: 360, stripMode: false,
          captionStyle: activeStyle, words: sampleWords, callouts: sampleCallouts
        }, t);
        ctx.drawImage(canvas._ov, 0, 0);
      }
      rafId = requestAnimationFrame(drawLive);
    };
    if (captions.open) rafId = requestAnimationFrame(drawLive);

    const swatchRow = h('div', { class: 'em-swatches', role: 'group', 'aria-label': msg('选择高亮色') },
      ...ACCENT_SWATCHES.map(([hex, label, cls]) => {
        const active = (draft.accentColor || '').toLowerCase() === hex;
        return h('button', {
          type: 'button',
          class: `em-swatch ${cls}${active ? ' is-active' : ''}`,
          title: `${label} (${hex})`,
          'aria-label': label,
          onclick: () => { draft.accentColor = hex; refreshCaptions(); }
        });
      })
    );

    const emphasisInput = h('input', {
      type: 'text',
      value: draft.emphasisText,
      placeholder: msg('逗号分隔，如：零代码，3倍提速'),
      oninput: e => { draft.emphasisText = e.target.value; }
    });

    const applyCaption = () => {
      if (draft.preset === 'none') {
        patch({ op: 'settings', captionStyle: null });
        return;
      }
      const emphasisWords = draft.emphasisText.split(/[,，、\s]+/).map(x => x.trim()).filter(Boolean).slice(0, 60);
      patch({
        op: 'settings',
        captionStyle: {
          preset: draft.preset,
          position: draft.position,
          ...(draft.paging === 'rhythm' ? { paging: 'rhythm' } : {}),
          accentColor: /^#[0-9a-fA-F]{6}$/.test(draft.accentColor) ? draft.accentColor : '#facc15',
          ...(emphasisWords.length ? { emphasisWords } : {})
        }
      });
    };

    const left = h('div', { class: 'em-preview-box' },
      canvas,
      h('div', { class: 'em-preview-bar' }, previewHint, toggleBtn)
    );

    const controls = h('div', { class: 'em-controls' },
      !plan.subtitle ? h('p', { class: 'em-notice', text: msg('当前尚未选择字幕文件：请先在上方「字幕」栏导入 SRT 或执行「按文稿剪辑 → 转写」，荧光字幕才会在导出时生效（要点弹卡可独立使用）。') }) : null,
      h('div', { class: 'em-form-grid' },
        wrap(msg('字幕动效预设'), choose(PRESET_OPTIONS, draft.preset, v => { draft.preset = v; refreshCaptions(); })),
        wrap(msg('字幕显示位置'), choose(POSITION_OPTIONS, draft.position, v => { draft.position = v; })),
        wrap(msg('字幕分页方式'), choose(PAGING_OPTIONS, draft.paging, v => { draft.paging = v; }))
      ),
      h('div', { class: 'em-field' }, h('span', { class: 'muted small', text: msg('荧光高亮色') }), swatchRow),
      wrap(msg('强调关键词（自动加粗变色）'), emphasisInput),
      h('div', { class: 'ed-bar' },
        button(msg('应用字幕动效'), applyCaption, running, 'primary'),
        captionStyle?.preset && captionStyle.preset !== 'none'
          ? button(msg('恢复静态字幕'), () => { draft.preset = 'none'; patch({ op: 'settings', captionStyle: null }); }, running)
          : null
      )
    );

    const calloutSection = h('div', { class: 'em-subpanel' },
      h('div', { class: 'em-subhead' },
        h('div', {}, h('strong', { text: msg`要点弹卡（${callouts.length}）` }), h('span', { class: 'muted small', text: msg(' 叠加在画面角落或安全区，不打断原声与字幕') })),
        button(msg('+ 新增弹卡'), () => openCalloutDialog(), running, 'small primary')
      ),
      callouts.length
        ? h('div', { class: 'em-list' }, ...callouts.map((c, idx) => h('div', { class: 'em-item' },
          h('div', { class: 'em-item-main' },
            h('div', { class: 'em-item-top' },
              h('span', { class: 'em-tag', text: CALLOUT_KIND_LABELS[c.kind] ?? c.kind }),
              h('strong', { text: c.title }),
              h('span', { class: 'muted small mono', text: `${c.start}s – ${c.end}s` })
            ),
            h('div', { class: 'muted small', text: `${ANCHOR_LABELS[c.anchor] ?? c.anchor} · ${THEME_LABELS[c.theme] ?? c.theme}${c.body ? ' · ' + c.body : ''}` })
          ),
          h('div', { class: 'em-item-actions' },
            button(msg('编辑'), () => openCalloutDialog(c, idx), running, 'small'),
            button(msg('删除'), () => patch({ op: 'settings', callouts: callouts.filter((_, i) => i !== idx) }), running, 'small danger')
          )
        )))
        : h('p', { class: 'muted small em-empty', text: msg('暂无要点弹卡。讲到数据、结论或要点清单时点「+ 新增弹卡」即可叠加。') })
    );

    return h('div', { class: 'em-tab-content' },
      h('div', { class: 'em-split' }, left, controls),
      calloutSection
    );
  }

  function renderMotionTab() {
    const actions = h('div', { class: 'vs-pane-actions' },
      button(msg('＋ 独立片段'), () => openMotion('clip'), running || trackLocked, 'small'),
      button(msg('＋ 叠加动效'), () => openMotion('overlay'), running, 'small')
    );

    const overlayBox = h('div', { class: 'em-subpanel' },
      h('div', { class: 'em-subhead' },
        h('strong', { text: msg`透明动效叠层（${motionOverlays.length}）` }),
        h('span', { class: 'muted small', text: msg('叠在原画面上，不改变片长。') })
      ),
      motionOverlays.length
        ? h('div', { class: 'em-list' }, ...motionOverlays.map(ov => h('div', { class: 'em-item' },
          h('div', { class: 'em-item-main' },
            h('div', { class: 'em-item-top' },
              h('span', { class: 'em-tag em-tag-accent', text: ov.spec?.libraryPackId ? msg('开放资源库') : MOTION_TEMPLATE_LABELS[ov.spec?.template] ?? ov.spec?.template ?? msg('动效层') }),
              h('strong', { text: ov.spec?.title || ov.spec?.params?.title || ov.spec?.params?.label || ov.spec?.params?.text || msg('动效层') }),
              h('span', { class: 'muted small mono', text: `${ov.start}s – ${ov.end}s` })
            ),
            h('div', { class: 'muted small', text: msg`主题：${THEME_LABELS[ov.spec?.theme] ?? ov.spec?.theme ?? msg('默认')}${ov.spec?.subtitle ? ' · ' + ov.spec.subtitle : ''}` })
          ),
          h('div', { class: 'em-item-actions' },
            button(msg('定位'), () => locate({ overlay: ov }), !plan.clips.length, 'small'),
            button(msg('编辑'), () => openMotion('overlay', { ...ov, placement: 'overlay' }), running, 'small'),
            button(msg('移除'), () => perform(async () => {
              await send('motion', { action: 'remove', placement: 'overlay', id: ov.id });
              toast(msg('已移除透明动效叠层'));
              await reload();
            }), running, 'small danger')
          )
        )))
        : h('p', { class: 'muted small em-empty', text: msg('选「叠加动效」添加人物头衔或角标。') })
    );

    const clipBox = h('div', { class: 'em-subpanel' },
      h('div', { class: 'em-subhead' },
        h('strong', { text: msg`独立片段（${motionClips.length}）` }),
        h('span', { class: 'muted small', text: msg('在时间线上单独占一段。') })
      ),
      motionClips.length
        ? h('div', { class: 'em-list' }, ...motionClips.map(({ clip, item, asset }) => {
          const spec = asset.motionSpec ?? asset.webMotion;
          const locked = running || trackLocked || item.locked;
          return h('div', { 'data-motion-clip': clip, class: 'em-item' + (activeClip === clip ? ' is-current' : '') },
            h('div', { class: 'em-item-main' },
              h('div', { class: 'em-item-top' },
                h('span', { class: 'em-tag', text: msg`第 ${clip} 段` }),
                h('span', { class: 'em-tag em-tag-warn', text: MOTION_TEMPLATE_LABELS[spec.template] ?? spec.template }),
                h('strong', { text: spec.title || asset.name })
              ),
              h('div', { class: 'muted small', text: msg`时长 ${Number(((item.end - item.start) / (item.speed || 1)).toFixed(2))}s · 主题 ${THEME_LABELS[spec.theme] ?? spec.theme ?? msg('默认')}` })
            ),
            h('div', { class: 'em-item-actions' },
              button(msg('定位'), () => locate({ clip }), false, 'small'),
              asset.motionSpec ? button(msg('编辑'), () => openMotion('clip', { clip, placement: 'clip', spec }), locked, 'small') : null,
              button(msg('移出'), () => perform(async () => {
                await send('motion', { action: 'remove', placement: 'clip', clip });
                toast(msg('已移出代码动效片段'));
                await reload();
              }), locked, 'small danger')
            )
          );
        }))
        : h('p', { class: 'muted small em-empty', text: msg('选「独立片段」制作片头、标题或数据卡。') })
    );

    return h('div', { class: 'em-tab-content' }, actions,
      motionClips.length || !motionOverlays.length ? clipBox : null,
      motionOverlays.length || !motionClips.length ? overlayBox : null);
  }

  function renderBlueprintsTab() {
    if (!ui.blueprintsLoaded && !ui.blueprintsLoading && !ui.blueprintsError) {
      loadBlueprints();
    }
    const bar = h('div', { class: 'em-subhead' },
      h('div', { class: 'ed-bar' },
        choose(CATEGORY_OPTIONS, ui.bpCategory, v => { ui.bpCategory = v; loadBlueprints(true); }),
        button(msg('刷新'), () => loadBlueprints(true), running, 'small')
      ),
      h('div', { class: 'ed-bar' },
        button(msg('从参考片拆蓝图…'), openFromReferenceDialog, running, 'small'),
        button(msg('+ 新建 Blueprint.md'), () => openBlueprintEditorDialog(), running, 'small primary')
      )
    );

    const legend = h('div', { class: 'em-legend' },
      h('span', { class: 'em-legend-item' }, h('i', { class: 'em-dot em-dot-footage' }), msg('实拍素材')),
      h('span', { class: 'em-legend-item' }, h('i', { class: 'em-dot em-dot-motion' }), msg('代码动效')),
      h('span', { class: 'em-legend-item' }, h('i', { class: 'em-dot em-dot-ai' }), msg('AI 分镜'))
    );

    const list = ui.blueprints ?? [];
    const cards = h('div', { class: 'em-bp-grid' },
      ...(ui.blueprintsLoading && !list.length
        ? [h('p', { class: 'muted small', text: msg('正在读取内置母版与本地蓝图库…') })]
        : list.length
          ? list.map(bp => {
            const barCanvas = h('canvas', { class: 'em-rhythm-bar', width: 280, height: 10, 'aria-label': msg('节奏结构比例条') });
            const rhythmShots = Array.isArray(bp.rhythm) && bp.rhythm.length
              ? bp.rhythm.map(x => ({ duration: x.d, carrier: x.c }))
              : (bp.slots || []).map(slot => ({ duration: 1, carrier: 'footage' }));
            paintRhythmBar(barCanvas, rhythmShots.length ? rhythmShots : [{ duration: 1, carrier: 'footage' }]);

            return h('div', { class: 'em-bp-card' },
              h('div', { class: 'em-bp-head' },
                h('strong', { text: bp.name }),
                h('span', { class: `em-tag${bp.scope === 'library' ? ' em-tag-accent' : bp.scope === 'project' ? ' em-tag-warn' : ''}`, text: SCOPE_LABELS[bp.scope] ?? bp.scope })
              ),
              h('div', { class: 'em-bp-meta muted small' },
                msg`${bp.aspectRatio} · ${bp.targetDuration}s · ${bp.shots} 镜 · ${THEME_LABELS[bp.theme] ?? bp.theme}${bp.captionPreset && bp.captionPreset !== 'none' ? ' · ' + (PRESET_LABELS[bp.captionPreset] ?? bp.captionPreset) : ''}`
              ),
              barCanvas,
              h('div', { class: 'em-bp-slots muted small', text: msg('槽位：') + (bp.slots || []).slice(0, 6).join(' → ') + ((bp.slots?.length || 0) > 6 ? ' …' : '') }),
              h('div', { class: 'ed-bar' },
                button(msg('套用并绑定素材…'), () => openBlueprintApplyDialog(bp), running, 'small primary'),
                button(msg('查看 / 编辑 MD'), async () => {
                  try {
                    const res = await send('blueprint', { action: 'read', id: bp.id });
                    await openBlueprintEditorDialog(res.markdown, msg('查看 / 另存蓝图 · ') + bp.name);
                  } catch (e) { showError(e); }
                }, running, 'small'),
                bp.scope !== 'builtin'
                  ? button(msg('删除'), async () => {
                    if (!await confirmDialog(msg('删除蓝图'), msg`确定删除「${bp.name}」吗？不影响已应用的时间线。`, msg('删除'))) return;
                    perform(async () => {
                      await send('blueprint', { action: 'delete', id: bp.id, scope: bp.scope });
                      toast(msg('已删除蓝图'));
                      await loadBlueprints(true);
                    });
                  }, running, 'small danger')
                  : null
              )
            );
          })
          : [h('p', { class: 'muted small em-empty', text: ui.blueprintsError || msg('该分类下暂无蓝图，点「从参考片拆蓝图…」或「+ 新建 Blueprint.md」创建。') })])
    );

    return h('div', { class: 'em-tab-content' }, bar, legend, cards);
  }

  // Show each task directly in the narrow Studio pane. A closed section
  // does not fetch a library, build a long list, or run a canvas preview.
  function section(key, symbol, title, hint, count, render) {
    const body = h('div', { class: 'em-body' });
    const details = h('details', { class: 'em-section', name: 'studio-motion', 'data-motion': key },
      h('summary', {}, icon(symbol),
        h('span', { class: 'em-section-name' }, h('strong', { text: title }),
          count ? h('span', { class: 'em-count', text: count }) : null),
        icon('chevron'), h('span', { class: 'em-hint muted', text: hint })),
      body);
    const refresh = () => {
      if (key === 'captions') stopPreview();
      if (details.open) body.replaceChildren(render());
    };
    details.open = ui.section === key;
    details.ontoggle = () => {
      if (!details.isConnected) return;
      if (details.open) {
        ui.section = key;
        if (!body.childElementCount) refresh();
      } else {
        if (ui.section === key) ui.section = null;
        if (key === 'captions') stopPreview();
        body.replaceChildren();
      }
    };
    panel.append(details);
    return { details, refresh };
  }

  const counts = [];
  if (motionClips.length) counts.push(msg`${motionClips.length} 段`);
  if (motionOverlays.length) counts.push(msg`${motionOverlays.length} 层`);
  const timeline = section('timeline', 'layers', msg('时间线动效'),
    counts.length ? msg('点「定位」跳到动效所在的画面。') : msg('添加独立片段，或在原画面上叠加动效。'),
    counts.join(' · '), renderMotionTab);
  const packs = section('library', 'assets', msg('开放资源库'),
    msg('选贴纸、花字、滤镜或光效，应用到视频。'), '', library);
  const { details: captions, refresh: refreshCaptions } = section('captions', 'captions', msg('字幕与弹卡'),
    msg('高亮正在说的字，或弹出一条重点。'),
    callouts.length ? msg`${callouts.length} 条弹卡` : captionStyle?.preset && captionStyle.preset !== 'none' ? PRESET_LABELS[captionStyle.preset] : '',
    renderCaptionsTab);
  const blueprints = section('blueprints', 'clock', msg('节奏蓝图'),
    msg('套用镜头顺序和时长，再换上你的素材。'), '', renderBlueprintsTab);
  ui.refreshBlueprints = blueprints.refresh;
  const reuse = sources.length ? section('saved', 'final', msg('复用动效片段'),
    msg('点 ＋ 再插入一次。同一素材只列一次。'), msg`${sources.length} 个素材`, () => saved(sources)) : null;
  // Restore content synchronously so the pane can also restore scroll position.
  for (const group of [timeline, packs, blueprints, reuse]) if (group?.details.open) group.refresh();
  if (captions.open) refreshCaptions();
  return panel;
}
