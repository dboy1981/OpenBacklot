// Shared declarative schema for all built-in Web Motion templates and custom_html.
// Zero Node dependencies so backend validation, MCP tools, and workbench Studio forms stay in sync.

export const WEB_MOTION_THEME_SPECS = Object.freeze([
  { id: 'midnight', label: '午夜蓝', swatch: '#619fff' },
  { id: 'amber_noir', label: '琥珀', swatch: '#f5a325' },
  { id: 'crimson_alert', label: '绯红', swatch: '#ed515e' },
  { id: 'clean_paper', label: '纸白', swatch: '#f4f1ea' },
  { id: 'apple_light', label: '浅白', swatch: '#2563eb' },
  { id: 'terminal_dark', label: '终端绿', swatch: '#22c55e' }
]);

export const WEB_MOTION_TEMPLATE_SCHEMAS = Object.freeze([
  {
    id: 'title_card',
    label: '片头标题',
    group: 'primary',
    symbol: 'Aa',
    defaultDuration: 3,
    transparent: false,
    fields: [
      { key: 'title', type: 'text', label: '主标题', placeholder: '输入文字', required: true, maxLength: 120 },
      { key: 'subtitle', type: 'text', label: '副标题（可选）', placeholder: '例如 现场版 · 2026', required: false, maxLength: 240 }
    ]
  },
  {
    id: 'chapter_card',
    label: '章节卡',
    group: 'primary',
    symbol: '01',
    defaultDuration: 3,
    transparent: false,
    fields: [
      { key: 'title', type: 'text', label: '主标题', placeholder: '输入文字', required: true, maxLength: 120 },
      { key: 'kicker', type: 'text', label: '章节眉标（可选）', placeholder: '例如 CHAPTER 01', required: false, maxLength: 60 },
      { key: 'subtitle', type: 'text', label: '副标题（可选）', placeholder: '例如 雨夜站台', required: false, maxLength: 240 }
    ]
  },
  {
    id: 'chat_bubble',
    label: '对话气泡',
    group: 'primary',
    symbol: '',
    defaultDuration: 3.5,
    transparent: false,
    fields: [
      { key: 'title', type: 'text', label: '对话标题', placeholder: '输入文字', required: true, maxLength: 120 },
      { key: 'message', type: 'text', label: '对方的消息', placeholder: '输入第一句消息', required: true, maxLength: 240 },
      { key: 'reply', type: 'text', label: '我的回复（可选）', placeholder: '输入回复', required: false, maxLength: 240 }
    ]
  },
  {
    id: 'countdown',
    label: '倒计时',
    group: 'primary',
    symbol: '3',
    defaultDuration: 3,
    transparent: false,
    fields: [
      { key: 'title', type: 'text', label: '倒计时下方文字', placeholder: '输入文字', required: true, maxLength: 120 }
    ]
  },
  {
    id: 'kinetic_title',
    label: '大字卡点',
    group: 'more',
    symbol: 'K',
    defaultDuration: 3,
    transparent: false,
    fields: [
      { key: 'title', type: 'text', label: '主标题', placeholder: '输入第一行大字', required: true, maxLength: 120 },
      { key: 'linesText', type: 'textarea', label: '逐行卡点词（每行一句，可选）', placeholder: '每行一句，最多 8 行', required: false, maxLength: 480 }
    ]
  },
  {
    id: 'metric_counter',
    label: '数据滚动',
    group: 'more',
    symbol: '%',
    defaultDuration: 3.5,
    transparent: false,
    fields: [
      { key: 'title', type: 'text', label: '卡片标题', placeholder: '例如 核心提升', required: true, maxLength: 120 },
      { key: 'metricValue', type: 'number', label: '目标数值', placeholder: '例如 3.5', required: true, defaultValue: 3 },
      { key: 'metricSuffix', type: 'text', label: '单位后缀（可选）', placeholder: '例如 x / % / 万', required: false, maxLength: 16 },
      { key: 'metricLabel', type: 'text', label: '指标说明', placeholder: '例如 渲染效率提升', required: false, maxLength: 80 }
    ]
  },
  {
    id: 'feature_showcase',
    label: '界面推镜',
    group: 'more',
    symbol: 'UI',
    defaultDuration: 4,
    transparent: false,
    assetSlots: ['primary'],
    fields: [
      { key: 'title', type: 'text', label: '功能标题', placeholder: '例如 本地逐帧渲染', required: true, maxLength: 120 },
      { key: 'badge', type: 'text', label: '顶部徽标（可选）', placeholder: '例如 FEATURE', required: false, maxLength: 60 },
      { key: 'subtitle', type: 'text', label: '功能说明（可选）', placeholder: '简短描述亮点', required: false, maxLength: 240 },
      { key: 'assetPrimary', type: 'asset', label: '界面截图（可选）', required: false }
    ]
  },
  {
    id: 'lower_third_callout',
    label: '透明角标',
    group: 'more',
    symbol: 'L3',
    defaultDuration: 3,
    transparent: true,
    fields: [
      { key: 'title', type: 'text', label: '主标题 / 姓名', placeholder: '例如 导演 · 林默', required: true, maxLength: 120 },
      { key: 'subtitle', type: 'text', label: '头衔 / 补充说明（可选）', placeholder: '例如 现场采访', required: false, maxLength: 240 },
      {
        key: 'anchor',
        type: 'choice',
        label: '停靠位置',
        required: false,
        defaultValue: 'lower_third',
        options: [
          { value: 'lower_third', label: '左下' },
          { value: 'top_left', label: '左上' },
          { value: 'top_right', label: '右上' }
        ]
      }
    ]
  },
  {
    id: 'knowledge_stage',
    label: '科普分屏展台',
    group: 'more',
    symbol: 'KS',
    defaultDuration: 6,
    transparent: true,
    assetSlots: ['primary', 'secondary'],
    fields: [
      { key: 'title', type: 'text', label: '顶部标牌标题', placeholder: '例如 图 16 · 1900 B（孟买造币厂）', required: true, maxLength: 120 },
      { key: 'badge', type: 'text', label: '右侧重点标题（可选）', placeholder: '例如 B · 孟买造币厂', required: false, maxLength: 60 },
      { key: 'subtitle', type: 'text', label: '补充说明（可选）', placeholder: '例如 三叉戟中齿尖端可见 B 厂记', required: false, maxLength: 180 },
      { key: 'assetPrimary', type: 'asset', label: '主展示图（可选）', required: false },
      { key: 'assetSecondary', type: 'asset', label: '对比图 B（可选）', required: false }
    ]
  },
  {
    id: 'brand_intro',
    label: '品牌片头',
    group: 'more',
    symbol: 'B1',
    defaultDuration: 3.5,
    transparent: false,
    assetSlots: ['primary'],
    fields: [
      { key: 'title', type: 'text', label: '品牌主标题', placeholder: '输入品牌名或片名', required: true, maxLength: 120 },
      { key: 'subtitle', type: 'text', label: '品牌口号（可选）', placeholder: '输入一句话卖点', required: false, maxLength: 240 },
      { key: 'assetPrimary', type: 'asset', label: '品牌 Logo / 主图（可选）', required: false }
    ]
  },
  {
    id: 'brand_feature',
    label: '品牌卖点',
    group: 'more',
    symbol: 'B2',
    defaultDuration: 4,
    transparent: false,
    assetSlots: ['primary'],
    fields: [
      { key: 'title', type: 'text', label: '卖点标题', placeholder: '输入核心卖点', required: true, maxLength: 120 },
      { key: 'badge', type: 'text', label: '眉标（可选）', placeholder: '例如 01 · HIGHLIGHT', required: false, maxLength: 60 },
      { key: 'subtitle', type: 'text', label: '卖点说明（可选）', placeholder: '输入简短说明', required: false, maxLength: 240 },
      { key: 'assetPrimary', type: 'asset', label: '展示图片（可选）', required: false }
    ]
  },
  {
    id: 'brand_compare',
    label: '双图对比',
    group: 'more',
    symbol: 'VS',
    defaultDuration: 4,
    transparent: false,
    assetSlots: ['primary', 'secondary'],
    fields: [
      { key: 'title', type: 'text', label: '对比标题', placeholder: '例如 升级前后对比', required: true, maxLength: 120 },
      { key: 'badge', type: 'text', label: '眉标（可选）', placeholder: '例如 COMPARE', required: false, maxLength: 60 },
      { key: 'subtitle', type: 'text', label: '补充说明（可选）', placeholder: '输入对比结论', required: false, maxLength: 240 },
      { key: 'assetPrimary', type: 'asset', label: '对比图 A（可选）', required: false },
      { key: 'assetSecondary', type: 'asset', label: '对比图 B（可选）', required: false }
    ]
  },
  {
    id: 'brand_outro',
    label: '品牌片尾',
    group: 'more',
    symbol: 'END',
    defaultDuration: 3.5,
    transparent: false,
    assetSlots: ['primary'],
    fields: [
      { key: 'title', type: 'text', label: '收尾主标题', placeholder: '输入行动号召或品牌名', required: true, maxLength: 120 },
      { key: 'subtitle', type: 'text', label: '副标题（可选）', placeholder: '例如 立即体验', required: false, maxLength: 240 },
      { key: 'badge', type: 'text', label: '底部标注（可选）', placeholder: '例如 openbacklot.dev', required: false, maxLength: 60 },
      { key: 'assetPrimary', type: 'asset', label: '品牌 Logo（可选）', required: false }
    ]
  },
  {
    id: 'custom_html',
    label: '自定义 HTML',
    group: 'code',
    symbol: '</>',
    defaultDuration: 3,
    transparent: false,
    fields: [
      { key: 'title', type: 'text', label: '素材名称', placeholder: '输入文字', required: true, maxLength: 120 },
      { key: 'html', type: 'textarea', label: 'HTML 代码', placeholder: '粘贴完整的 HTML 文档（支持 window.__obRender 与 window.ob.*）', required: true, maxLength: 60000 }
    ]
  }
]);

export const WEB_MOTION_SCHEMA_BY_ID = Object.freeze(
  Object.fromEntries(WEB_MOTION_TEMPLATE_SCHEMAS.map(schema => [schema.id, schema]))
);

export function getMotionTemplateSchema(id) {
  return WEB_MOTION_SCHEMA_BY_ID[id] ?? WEB_MOTION_SCHEMA_BY_ID.title_card;
}

export function createInitialMotionDrafts(projectTitle, translate = s => s) {
  const title = String(projectTitle || '').trim().slice(0, 120) || translate('开场标题');
  return {
    title_card: { title, subtitle: '' },
    chapter_card: { title: translate('第一章'), kicker: '', subtitle: '' },
    chat_bubble: { title: translate('消息'), message: translate('今晚见？'), reply: translate('老地方见。') },
    countdown: { title: translate('准备开始') },
    kinetic_title: { title, linesText: '' },
    metric_counter: { title: translate('核心数据'), metricValue: '3', metricSuffix: 'x', metricLabel: translate('制作效率提升') },
    feature_showcase: { title, badge: 'FEATURE', subtitle: '', assetPrimary: '' },
    lower_third_callout: { title, subtitle: '', anchor: 'lower_third' },
    knowledge_stage: { title, badge: '', subtitle: '', assetPrimary: '', assetSecondary: '' },
    brand_intro: { title, subtitle: '', assetPrimary: '' },
    brand_feature: { title, badge: '', subtitle: '', assetPrimary: '' },
    brand_compare: { title: translate('效果对比'), badge: 'COMPARE', subtitle: '', assetPrimary: '', assetSecondary: '' },
    brand_outro: { title, subtitle: '', badge: '', assetPrimary: '' },
    custom_html: { title: translate('自定义动效'), html: '' }
  };
}

/**
 * Convert a template draft into a clean renderWebMotion spec without cross-leaking unused fields.
 */
export function buildMotionSpecFromDraft(template, draft = {}, options = {}, translate = s => s) {
  const spec = { ...options, template, title: String(draft.title ?? '').trim() };
  if (template === 'custom_html') {
    return { ...spec, html: String(draft.html ?? '') };
  }
  if (template === 'chat_bubble') {
    spec.lines = [{ sender: translate('对方'), side: 'left', text: String(draft.message ?? '').trim() }];
    if (String(draft.reply ?? '').trim()) {
      spec.lines.push({ sender: translate('我'), side: 'right', text: String(draft.reply).trim() });
    }
    return spec;
  }
  if (template === 'countdown') return spec;
  if (template === 'title_card') {
    spec.subtitle = String(draft.subtitle ?? '').trim();
    return spec;
  }
  if (template === 'chapter_card') {
    spec.subtitle = String(draft.subtitle ?? '').trim();
    if (String(draft.kicker ?? '').trim()) spec.kicker = String(draft.kicker).trim();
    return spec;
  }
  if (template === 'kinetic_title') {
    const lines = String(draft.linesText ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 8);
    if (lines.length) spec.lines = lines;
    return spec;
  }
  if (template === 'metric_counter') {
    const num = Number(draft.metricValue);
    spec.metrics = [{
      label: String(draft.metricLabel ?? '').trim() || translate('核心指标'),
      value: Number.isFinite(num) ? num : 3,
      suffix: String(draft.metricSuffix ?? '').trim()
    }];
    return spec;
  }
  if (template === 'lower_third_callout') {
    spec.subtitle = String(draft.subtitle ?? '').trim();
    if (draft.anchor) spec.anchor = draft.anchor;
    return spec;
  }
  // feature_showcase & brand_* templates
  if (String(draft.subtitle ?? '').trim()) spec.subtitle = String(draft.subtitle).trim();
  if (String(draft.badge ?? '').trim()) spec.badge = String(draft.badge).trim();
  const assets = {};
  if (String(draft.assetPrimary ?? '').trim()) assets.primary = String(draft.assetPrimary).trim();
  if (String(draft.assetSecondary ?? '').trim()) assets.secondary = String(draft.assetSecondary).trim();
  if (Object.keys(assets).length) spec.assets = assets;
  return spec;
}
