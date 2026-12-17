// Pure-edit Packaging, Web Motion & Blueprint visual studio panel.
// Zero inline style attributes (strict CSP compliant) and reuses shared caption-motion.js painter for 1:1 live preview.
import { h, toast, showError, confirmDialog, formDialog } from './dom.js';
import { estimateWordsFromCues, markEmphasisWords, paintCaptionOverlay } from './caption-motion.js';

const PRESET_OPTIONS = [
  ['none', '关闭（默认静态字幕）'],
  ['neon_highlight', '荧光逐词高亮'],
  ['box_pop', '胶囊弹窗逐词'],
  ['clean_karaoke', '清爽卡拉 OK'],
  ['minimal_bar', '极简底部细条']
];
const PRESET_LABELS = Object.fromEntries(PRESET_OPTIONS);

const POSITION_OPTIONS = [
  ['bottom', '底部安全区'],
  ['lower_third', '下三分之一'],
  ['center', '画面居中']
];

const CALLOUT_KIND_OPTIONS = [
  ['badge', '角标提示'],
  ['stat', '大字数据卡'],
  ['quote', '金句引用'],
  ['bullet_list', '要点清单'],
  ['chapter', '章节标头']
];
const CALLOUT_KIND_LABELS = Object.fromEntries(CALLOUT_KIND_OPTIONS);

const ANCHOR_OPTIONS = [
  ['top_right', '右上角'],
  ['top_left', '左上角'],
  ['lower_third', '左下安全区'],
  ['center_card', '画面中央']
];
const ANCHOR_LABELS = Object.fromEntries(ANCHOR_OPTIONS);

const THEME_OPTIONS = [
  ['midnight', '深夜冷蓝'],
  ['amber_noir', '琥珀胶片'],
  ['crimson_alert', '警报红'],
  ['clean_paper', '简约米白'],
  ['apple_light', '极简浅白'],
  ['terminal_dark', '终端霓虹绿']
];
const THEME_LABELS = Object.fromEntries(THEME_OPTIONS);

const MOTION_TEMPLATE_OPTIONS = [
  ['kinetic_title', '大字卡点标题（kinetic_title）'],
  ['title_card', '片头 / 剧名卡（title_card）'],
  ['chapter_card', '章节字幕卡（chapter_card）'],
  ['feature_showcase', '产品界面推镜高亮（feature_showcase）'],
  ['metric_counter', '数据滚动对比卡（metric_counter）'],
  ['chat_bubble', '手机聊天气泡（chat_bubble）'],
  ['lower_third_callout', '透明角标 / 头衔条（lower_third_callout）'],
  ['countdown', '倒计时脉冲环（countdown）'],
  ['custom_html', '自定义 HTML 动效（custom_html）']
];
const MOTION_TEMPLATE_LABELS = Object.fromEntries(MOTION_TEMPLATE_OPTIONS.map(([k, v]) => [k, v.split('（')[0]]));

const CATEGORY_OPTIONS = [
  ['all', '全部蓝图'],
  ['launch', '产品发布'],
  ['oral', '真人口播'],
  ['trailer', '短剧预告'],
  ['qa', '问答拆条'],
  ['recap', '节奏混剪'],
  ['custom', '自定义']
];

const ACCENT_SWATCHES = [
  ['#facc15', '荧光黄', 'em-sw-yellow'],
  ['#22c55e', '霓虹绿', 'em-sw-green'],
  ['#38bdf8', '冰蓝', 'em-sw-cyan'],
  ['#f97316', '活力橙', 'em-sw-orange'],
  ['#f43f5e', '玫红', 'em-sw-rose'],
  ['#a855f7', '电光紫', 'em-sw-purple']
];

const SCOPE_LABELS = { builtin: '内置母版', library: '全局蓝图库', project: '本作品快照' };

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
    { start: 0.1, end: 1.9, text: 'OpenBacklot 本地逐帧渲染' },
    { start: 2.0, end: 3.8, text: '荧光字幕与要点弹卡一步到位' }
  ];
  const words = estimateWordsFromCues(cues);
  return markEmphasisWords(words, captionStyle?.emphasisWords?.length ? captionStyle.emphasisWords : ['OpenBacklot', '荧光字幕']);
}

export function motionStudioPanel({ state, send, patch, perform, button, choose, wrap, running, ui, reload }) {
  const { plan, assets = [] } = state;
  const captionStyle = plan.captionStyle ?? null;
  const callouts = plan.callouts ?? [];
  const motionOverlays = plan.motionOverlays ?? [];
  const motionClips = plan.clips
    .map((c, idx) => ({ clip: idx + 1, item: c, asset: assets.find(a => a.id === c.id) }))
    .filter(x => x.asset?.motionSpec);

  const badges = [];
  if (captionStyle?.preset && captionStyle.preset !== 'none') badges.push(PRESET_LABELS[captionStyle.preset] ?? captionStyle.preset);
  if (callouts.length) badges.push(callouts.length + ' 条弹卡');
  if (motionClips.length) badges.push(motionClips.length + ' 动效镜');
  if (motionOverlays.length) badges.push(motionOverlays.length + ' 透明叠层');

  const summary = h('summary', { class: 'em-summary' },
    h('span', { text: '包装、代码动效与节奏蓝图' }),
    badges.length
      ? h('span', { class: 'em-summary-tags' }, ...badges.map(b => h('span', { class: 'em-pill', text: b })))
      : h('span', { class: 'muted small', text: '荧光字幕 · 要点弹卡 · 8 套代码动效 · Blueprint.md' })
  );

  const panel = h('details', { class: 'ed-script ed-motion', open: !!ui.open }, summary);
  let rafId = 0;
  const stopPreview = () => { if (rafId) { cancelAnimationFrame(rafId); rafId = 0; } };

  panel.ontoggle = () => {
    ui.open = panel.open;
    if (!panel.open) stopPreview();
    else if (ui.tab === 'blueprints' && !ui.blueprintsLoaded) loadBlueprints();
  };

  ui.tab = ui.tab || 'captions';
  ui.bpCategory = ui.bpCategory || 'all';

  const body = h('div', { class: 'em-body' });

  const loadBlueprints = async (force = false) => {
    if (ui.blueprintsLoading && !force) return;
    ui.blueprintsLoading = true;
    try {
      const args = { action: 'list', ...(ui.bpCategory !== 'all' ? { category: ui.bpCategory } : {}) };
      const res = await send('blueprint', args);
      ui.blueprints = res.blueprints ?? [];
      ui.blueprintsLoaded = true;
    } catch (e) {
      ui.blueprintsError = e.message;
    } finally {
      ui.blueprintsLoading = false;
      renderBody();
    }
  };

  const openCalloutDialog = async (existing = null, index = -1) => {
    const form = await formDialog(existing ? '编辑要点弹卡' : '新增要点弹卡', [
      { name: 'kind', label: '弹卡类型', type: 'select', value: existing?.kind ?? 'stat', options: CALLOUT_KIND_OPTIONS },
      { name: 'title', label: '主标题（1–80 字）', value: existing?.title ?? '', required: true, placeholder: '例如：3x 提速 / 核心结论' },
      { name: 'body', label: '补充说明（可选，最多 200 字）', value: existing?.body ?? '', placeholder: '一句话展开说明' },
      { name: 'items', label: '清单项（每行 1 条，最多 6 项，清单卡适用）', type: 'textarea', value: (existing?.items ?? []).join('\n'), placeholder: '本地逐帧渲染\n支持透明叠加' },
      { name: 'start', label: '出现秒数', type: 'number', value: String(existing?.start ?? 0.5) },
      { name: 'end', label: '消失秒数', type: 'number', value: String(existing?.end ?? 3.5) },
      { name: 'anchor', label: '画面位置', type: 'select', value: existing?.anchor ?? 'top_right', options: ANCHOR_OPTIONS },
      { name: 'theme', label: '视觉主题', type: 'select', value: existing?.theme ?? 'midnight', options: THEME_OPTIONS }
    ], existing ? '保存弹卡' : '添加到时间线');
    if (!form) return;
    const start = Number(form.start), end = Number(form.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      return toast('弹卡起止秒数无效，结束须大于开始');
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

  const openMotionDialog = async (presetPlacement = 'clip', existing = null) => {
    const imgAssets = assets.filter(a => a.kind === 'image');
    const isUpdate = Boolean(existing);
    const spec = existing?.spec ?? {};
    const fields = [
      ...(!isUpdate ? [{
        name: 'placement', label: '添加方式', type: 'select', value: presetPlacement,
        options: [['clip', '独立动效片段（插入时间线）'], ['overlay', '透明动效叠层（叠在当前视频上）']]
      }] : []),
      { name: 'template', label: '动效模板', type: 'select', value: spec.template ?? (presetPlacement === 'overlay' ? 'lower_third_callout' : 'kinetic_title'), options: MOTION_TEMPLATE_OPTIONS },
      { name: 'theme', label: '视觉主题', type: 'select', value: spec.theme ?? 'midnight', options: THEME_OPTIONS },
      { name: 'title', label: '主标题', value: spec.title ?? '核心亮点', placeholder: '标题文案 / 手机联系人' },
      { name: 'subtitle', label: '副标题（可选）', value: spec.subtitle ?? '', placeholder: '副标题或补充信息' },
      ...(imgAssets.length ? [{
        name: 'assetId', label: '引用本作品图片（产品界面/自定义 HTML 可用）', type: 'select',
        value: spec.assetId ?? '', options: [['', '不引用图片'], ...imgAssets.map(a => [a.id, a.name])]
      }] : []),
      { name: 'duration', label: '时长（秒，1–30）', type: 'number', value: String(spec.duration ?? 3) },
      { name: 'start', label: '叠层开始秒数（仅透明叠层生效）', type: 'number', value: String(existing?.start ?? 0) },
      { name: 'beats', label: '节拍卡点秒数（可选，逗号分隔，如 0.2,1.0,1.8）', value: Array.isArray(spec.beats) ? spec.beats.join(',') : '' },
      { name: 'html', label: '自定义 HTML（仅 custom_html 填写；支持 __obRender(t) 或 CSS @keyframes）', type: 'textarea', code: true, value: spec.html ?? '', placeholder: '<!doctype html><html>...</html>' }
    ];
    const form = await formDialog(isUpdate ? '修改并重渲代码动效' : '添加代码动效镜头 / 透明叠层', fields, isUpdate ? '重渲替换' : '渲染并加入');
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
        ...(beats.length ? { beats } : {}),
        ...(placement === 'overlay' ? { start, end: start + duration } : {}),
        ...(form.template === 'custom_html' ? { html: form.html } : {})
      });
      toast(res.motion?.checkSheet
        ? '自定义 HTML 动效已渲染，已生成 3 帧自检图供核对'
        : (placement === 'overlay' ? '透明动效叠层已渲染' : '代码动效片段已渲染'));
      await reload();
    });
  };

  const openBlueprintApplyDialog = async bpSummary => {
    let full;
    try {
      full = await send('blueprint', { action: 'read', id: bpSummary.id });
    } catch (e) { return showError(e); }
    const bp = full.blueprint;
    const mediaOpts = [['', '自动生成节奏占位卡（稍后替换）'], ...assets.filter(a => ['video', 'image'].includes(a.kind)).map(a => [a.id, `${a.name}（${a.kind === 'video' ? a.duration + 's' : '图片'}）`])];
    const imgOpts = [['', '不绑定图片'], ...assets.filter(a => a.kind === 'image').map(a => [a.id, a.name])];
    const fields = [
      { type: 'static', text: `${bp.name} · ${bp.aspectRatio} · ${bp.targetDuration}s · ${bp.shots.length} 镜。绑定好实拍素材与标题文案后将一次性生成时间线，可随时撤销。` },
      ...bp.shots.slice(0, 12).map(s => {
        if (s.carrier === 'motion') {
          if (s.template === 'feature_showcase' && imgOpts.length > 1) {
            return { name: 'slot_' + s.seq, label: `#${s.seq} [${s.role} · ${s.duration}s · ${MOTION_TEMPLATE_LABELS[s.template] || s.template}] 绑定产品图`, type: 'select', value: '', options: imgOpts };
          }
          return { name: 'slot_' + s.seq, label: `#${s.seq} [${s.role} · ${s.duration}s · ${MOTION_TEMPLATE_LABELS[s.template] || s.template}] 文案 (${s.slot})`, value: '', placeholder: `留空使用默认：${bp.name} · ${s.role}` };
        }
        return { name: 'slot_' + s.seq, label: `#${s.seq} [${s.role} · ${s.duration}s · 实拍槽位] 选择素材 (${s.slot})`, type: 'select', value: '', options: mediaOpts };
      })
    ];
    const form = await formDialog('套用蓝图并绑定素材 · ' + bp.name, fields, '套用到当前时间线');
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
      toast(res.next || '蓝图已套用');
      await reload();
    });
  };

  const openBlueprintEditorDialog = async (initialMd = '', title = '编辑 / 新建节奏蓝图（Blueprint.md）') => {
    const templateMd = initialMd || `---\nschema: openbacklot.blueprint/v1\nid: my_custom_bp\nname: 我的自定义节奏蓝图\ncategory: custom\naspectRatio: "9:16"\ntargetDuration: 15\ntheme: midnight\ncaptionPreset: neon_highlight\n---\n\n## 节奏与声画规则\n- 前 2 秒大字钩子开场，随后进入实拍主体\n\n## 镜头与包装序列\n| seq | role | duration | carrier | template | overlay | audioCue | slot |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n| 1 | hook | 2.5 | motion | kinetic_title | none | 0.0s 重音进 | {{hook_title}} |\n| 2 | main | 10 | footage | - | callout:badge | 原声直进 | {{clip_main}} |\n| 3 | cta | 2.5 | motion | title_card | none | 渐弱收口 | {{cta_title}} |\n`;
    const form = await formDialog(title, [
      { name: 'scope', label: '保存范围', type: 'select', value: 'library', options: [['library', '全局蓝图库（所有作品共享）'], ['project', '仅保存到当前作品']] },
      { name: 'markdown', label: 'Blueprint.md 内容（修改 id 可另存为新蓝图，不能覆盖 builtin:*）', type: 'textarea', code: true, value: templateMd, required: true }
    ], '校验并保存');
    if (!form) return;
    perform(async () => {
      await send('blueprint', { action: 'save', scope: form.scope, markdown: form.markdown });
      toast(form.scope === 'library' ? '蓝图已存入全局蓝图库' : '蓝图已保存到当前作品');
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
      return toast('当前作品还没有登记参考片，可先让 Agent 分析一条本地参考视频');
    }
    const form = await formDialog('从已登记参考片生成蓝图', [
      { name: 'referenceId', label: '选择参考片', type: 'select', value: refs[0].id, options: refs.map(r => [r.id, `${r.name}（${r.duration}s · ${r.notes} 条笔记）`]) },
      { name: 'id', label: '蓝图 ID（小写字母/数字/下划线）', value: 'ref_' + refs[0].id.slice(0, 8), required: true },
      { name: 'name', label: '蓝图名称', value: '参考节奏 · ' + refs[0].name.replace(/\.[^.]+$/, '').slice(0, 24), required: true },
      { name: 'category', label: '分类', type: 'select', value: 'custom', options: CATEGORY_OPTIONS.slice(1) },
      { name: 'scope', label: '保存位置', type: 'select', value: 'library', options: [['library', '存入全局蓝图库（跨作品复用）'], ['project', '仅当前作品']] }
    ], '生成并保存蓝图');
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
      toast(`已生成蓝图「${res.blueprint.name}」（${res.blueprint.shots.length} 镜）`);
      await loadBlueprints(true);
    });
  };

  function renderCaptionsTab() {
    const draft = ui.captionDraft ?? {
      preset: captionStyle?.preset ?? 'none',
      position: captionStyle?.position ?? 'bottom',
      accentColor: captionStyle?.accentColor ?? '#facc15',
      emphasisText: (captionStyle?.emphasisWords ?? []).join('，')
    };
    ui.captionDraft = draft;

    // Live 1:1 Canvas preview stage
    const canvas = h('canvas', { class: 'em-preview-canvas', width: 640, height: 360, 'aria-label': '荧光字幕与要点弹卡实时预览' });
    const previewHint = h('span', { class: 'muted small', text: draft.preset === 'none' && !callouts.length ? '选择一种荧光字幕预设或添加弹卡即可实时预览动效' : '1:1 复刻离线渲染效果 · 自动循环预览' });
    let paused = false;
    const toggleBtn = button('暂停预览', () => {
      paused = !paused;
      toggleBtn.textContent = paused ? '继续预览' : '暂停预览';
    }, false, 'small');

    const drawLive = now => {
      if (!canvas.isConnected || !panel.open) { rafId = 0; return; }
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
            accentColor: /^#[0-9a-fA-F]{6}$/.test(draft.accentColor) ? draft.accentColor : '#facc15',
            maxCharsPerLine: 16,
            emphasisWords: draft.emphasisText.split(/[,，、\s]+/).map(x => x.trim()).filter(Boolean)
          };
        const sampleWords = activeStyle ? buildSampleWords(activeStyle) : [];
        const sampleCallouts = callouts.length
          ? callouts.slice(0, 2).map(c => ({ ...c, start: 0.2, end: 3.7 }))
          : (activeStyle ? [{ start: 0.4, end: 3.5, kind: 'stat', title: '3x 提速', body: '要点弹卡示例', anchor: 'top_right', theme: 'midnight' }] : []);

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
    if (panel.open) rafId = requestAnimationFrame(drawLive);

    const swatchRow = h('div', { class: 'em-swatches', role: 'group', 'aria-label': '选择高亮色' },
      ...ACCENT_SWATCHES.map(([hex, label, cls]) => {
        const active = (draft.accentColor || '').toLowerCase() === hex;
        return h('button', {
          type: 'button',
          class: `em-swatch ${cls}${active ? ' is-active' : ''}`,
          title: `${label} (${hex})`,
          'aria-label': label,
          onclick: () => { draft.accentColor = hex; renderBody(); }
        });
      })
    );

    const emphasisInput = h('input', {
      type: 'text',
      value: draft.emphasisText,
      placeholder: '逗号分隔，如：零代码，3倍提速',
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
      !plan.subtitle ? h('p', { class: 'em-notice', text: '当前尚未选择字幕文件：请先在上方「字幕」栏导入 SRT 或执行「按文稿剪辑 → 转写」，荧光字幕才会在导出时生效（要点弹卡可独立使用）。' }) : null,
      h('div', { class: 'em-form-grid' },
        wrap('字幕动效预设', choose(PRESET_OPTIONS, draft.preset, v => { draft.preset = v; renderBody(); })),
        wrap('字幕显示位置', choose(POSITION_OPTIONS, draft.position, v => { draft.position = v; }))
      ),
      h('div', { class: 'em-field' }, h('span', { class: 'muted small', text: '荧光高亮色' }), swatchRow),
      wrap('强调关键词（自动加粗变色）', emphasisInput),
      h('div', { class: 'ed-bar' },
        button('应用字幕动效', applyCaption, running, 'primary'),
        captionStyle?.preset && captionStyle.preset !== 'none'
          ? button('恢复静态字幕', () => { draft.preset = 'none'; patch({ op: 'settings', captionStyle: null }); }, running)
          : null
      )
    );

    const calloutSection = h('div', { class: 'em-subpanel' },
      h('div', { class: 'em-subhead' },
        h('div', {}, h('strong', { text: `要点弹卡（${callouts.length}）` }), h('span', { class: 'muted small', text: ' 叠加在画面角落或安全区，不打断原声与字幕' })),
        button('+ 新增弹卡', () => openCalloutDialog(), running, 'small primary')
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
            button('编辑', () => openCalloutDialog(c, idx), running, 'small'),
            button('删除', () => patch({ op: 'settings', callouts: callouts.filter((_, i) => i !== idx) }), running, 'small danger')
          )
        )))
        : h('p', { class: 'muted small em-empty', text: '暂无要点弹卡。讲到数据、结论或要点清单时点「+ 新增弹卡」即可叠加。' })
    );

    return h('div', { class: 'em-tab-content' },
      h('div', { class: 'em-split' }, left, controls),
      calloutSection
    );
  }

  function renderMotionTab() {
    const actions = h('div', { class: 'em-subhead' },
      h('div', {},
        h('strong', { text: '逐帧代码动效（Web Motion）' }),
        h('p', { class: 'muted small', text: '内置 8 套审美母版 + 离线沙箱 custom_html（支持 __obRender(t) 与 CSS @keyframes）' })
      ),
      h('div', { class: 'ed-bar' },
        button('+ 独立动效片段', () => openMotionDialog('clip'), running, 'small primary'),
        button('+ 透明前景叠层', () => openMotionDialog('overlay'), running, 'small')
      )
    );

    const overlayBox = h('div', { class: 'em-subpanel' },
      h('div', { class: 'em-subhead' },
        h('strong', { text: `透明动效叠层（${motionOverlays.length}）` }),
        h('span', { class: 'muted small', text: '带 Alpha 透明通道，直接叠在实拍视频上方' })
      ),
      motionOverlays.length
        ? h('div', { class: 'em-list' }, ...motionOverlays.map(ov => h('div', { class: 'em-item' },
          h('div', { class: 'em-item-main' },
            h('div', { class: 'em-item-top' },
              h('span', { class: 'em-tag em-tag-accent', text: MOTION_TEMPLATE_LABELS[ov.spec?.template] ?? ov.spec?.template ?? '动效层' }),
              h('strong', { text: ov.spec?.title || ov.id.slice(0, 8) }),
              h('span', { class: 'muted small mono', text: `${ov.start}s – ${ov.end}s` })
            ),
            h('div', { class: 'muted small', text: `主题：${THEME_LABELS[ov.spec?.theme] ?? ov.spec?.theme ?? '默认'}${ov.spec?.subtitle ? ' · ' + ov.spec.subtitle : ''}` })
          ),
          h('div', { class: 'em-item-actions' },
            button('修改重渲', () => openMotionDialog('overlay', { ...ov, placement: 'overlay' }), running, 'small'),
            button('移除', () => perform(async () => {
              await send('motion', { action: 'remove', placement: 'overlay', id: ov.id });
              toast('已移除透明动效叠层');
              await reload();
            }), running, 'small danger')
          )
        )))
        : h('p', { class: 'muted small em-empty', text: '暂无透明动效叠层。可用来在实拍上叠加人物头衔条、动态角标或自定义 HTML 动效。' })
    );

    const clipBox = h('div', { class: 'em-subpanel' },
      h('div', { class: 'em-subhead' },
        h('strong', { text: `时间线中的代码动效镜（${motionClips.length}）` }),
        h('span', { class: 'muted small', text: '可随时修改文案/配色后重渲替换，保留撤销历史' })
      ),
      motionClips.length
        ? h('div', { class: 'em-list' }, ...motionClips.map(({ clip, item, asset }) => h('div', { class: 'em-item' },
          h('div', { class: 'em-item-main' },
            h('div', { class: 'em-item-top' },
              h('span', { class: 'em-tag', text: `第 ${clip} 段` }),
              h('span', { class: 'em-tag em-tag-warn', text: MOTION_TEMPLATE_LABELS[asset.motionSpec.template] ?? asset.motionSpec.template }),
              h('strong', { text: asset.motionSpec.title || asset.name })
            ),
            h('div', { class: 'muted small', text: `时长 ${Number(((item.end - item.start) / (item.speed || 1)).toFixed(2))}s · 主题 ${THEME_LABELS[asset.motionSpec.theme] ?? asset.motionSpec.theme}` })
          ),
          h('div', { class: 'em-item-actions' },
            button('修改重渲', () => openMotionDialog('clip', { clip, placement: 'clip', spec: asset.motionSpec }), running, 'small'),
            button('移出', () => perform(async () => {
              await send('motion', { action: 'remove', placement: 'clip', clip });
              toast('已移出代码动效片段');
              await reload();
            }), running, 'small danger')
          )
        )))
        : h('p', { class: 'muted small em-empty', text: '当前时间线还没有代码动效片段。适合做大字钩子开场、产品 UI 聚光演示、数据对比或手机聊天气泡。' })
    );

    return h('div', { class: 'em-tab-content' }, actions, overlayBox, clipBox);
  }

  function renderBlueprintsTab() {
    if (!ui.blueprintsLoaded && !ui.blueprintsLoading) {
      loadBlueprints();
    }
    const bar = h('div', { class: 'em-subhead' },
      h('div', { class: 'ed-bar' },
        choose(CATEGORY_OPTIONS, ui.bpCategory, v => { ui.bpCategory = v; loadBlueprints(true); }),
        button('刷新', () => loadBlueprints(true), running, 'small')
      ),
      h('div', { class: 'ed-bar' },
        button('从参考片拆蓝图…', openFromReferenceDialog, running, 'small'),
        button('+ 新建 Blueprint.md', () => openBlueprintEditorDialog(), running, 'small primary')
      )
    );

    const legend = h('div', { class: 'em-legend' },
      h('span', { class: 'em-legend-item' }, h('i', { class: 'em-dot em-dot-footage' }), '实拍素材'),
      h('span', { class: 'em-legend-item' }, h('i', { class: 'em-dot em-dot-motion' }), '代码动效'),
      h('span', { class: 'em-legend-item' }, h('i', { class: 'em-dot em-dot-ai' }), 'AI 分镜')
    );

    const list = ui.blueprints ?? [];
    const cards = h('div', { class: 'em-bp-grid' },
      ...(ui.blueprintsLoading && !list.length
        ? [h('p', { class: 'muted small', text: '正在读取内置母版与本地蓝图库…' })]
        : list.length
          ? list.map(bp => {
            const barCanvas = h('canvas', { class: 'em-rhythm-bar', width: 280, height: 10, 'aria-label': '节奏结构比例条' });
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
                `${bp.aspectRatio} · ${bp.targetDuration}s · ${bp.shots} 镜 · ${THEME_LABELS[bp.theme] ?? bp.theme}${bp.captionPreset && bp.captionPreset !== 'none' ? ' · ' + (PRESET_LABELS[bp.captionPreset] ?? bp.captionPreset) : ''}`
              ),
              barCanvas,
              h('div', { class: 'em-bp-slots muted small', text: '槽位：' + (bp.slots || []).slice(0, 6).join(' → ') + ((bp.slots?.length || 0) > 6 ? ' …' : '') }),
              h('div', { class: 'ed-bar' },
                button('套用并绑定素材…', () => openBlueprintApplyDialog(bp), running, 'small primary'),
                button('查看 / 编辑 MD', async () => {
                  try {
                    const res = await send('blueprint', { action: 'read', id: bp.id });
                    await openBlueprintEditorDialog(res.markdown, '查看 / 另存蓝图 · ' + bp.name);
                  } catch (e) { showError(e); }
                }, running, 'small'),
                bp.scope !== 'builtin'
                  ? button('删除', async () => {
                    if (!await confirmDialog('删除蓝图', `确定删除「${bp.name}」吗？不影响已应用的时间线。`, '删除')) return;
                    perform(async () => {
                      await send('blueprint', { action: 'delete', id: bp.id, scope: bp.scope });
                      toast('已删除蓝图');
                      await loadBlueprints(true);
                    });
                  }, running, 'small danger')
                  : null
              )
            );
          })
          : [h('p', { class: 'muted small em-empty', text: ui.blueprintsError || '该分类下暂无蓝图，点「从参考片拆蓝图…」或「+ 新建 Blueprint.md」创建。' })])
    );

    return h('div', { class: 'em-tab-content' }, bar, legend, cards);
  }

  function renderBody() {
    stopPreview();
    const tabs = h('div', { class: 'em-tabs', role: 'tablist' },
      ...([
        ['captions', `荧光字幕与弹卡${callouts.length ? ' (' + callouts.length + ')' : ''}`],
        ['motion', `代码动效与叠层${motionClips.length + motionOverlays.length ? ' (' + (motionClips.length + motionOverlays.length) + ')' : ''}`],
        ['blueprints', '节奏蓝图库（Blueprint.md）']
      ]).map(([key, label]) => h('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(ui.tab === key),
        class: 'em-tab' + (ui.tab === key ? ' is-active' : ''),
        text: label,
        onclick: () => { ui.tab = key; renderBody(); }
      }))
    );

    const content = ui.tab === 'captions'
      ? renderCaptionsTab()
      : ui.tab === 'motion'
        ? renderMotionTab()
        : renderBlueprintsTab();

    body.replaceChildren(tabs, content);
  }

  renderBody();
  panel.append(body);
  return panel;
}
