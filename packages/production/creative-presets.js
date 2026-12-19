// Six-dimension creative preset catalog for OpenBacklot workbench (Material Square equivalent, zero dependencies).
export const CREATIVE_PRESET_CATEGORIES = Object.freeze([
  { id: 'character', label: '角色原型', description: '快速锚定主角/对手戏人物外貌与性格反差' },
  { id: 'style', label: '视觉风格', description: '统一全剧画风、质感与光影媒介' },
  { id: 'palette', label: '配色光比', description: '冷暖对比与情绪色彩基调' },
  { id: 'composition', label: '景别构图', description: '叙事构图与视线心理语法' },
  { id: 'pacing', label: '剪辑节奏', description: '黄金 3 秒钩子、停顿与反转节拍' },
  { id: 'camera', label: '机位运镜', description: '推动情绪与空间连续性的运动语法' }
]);

export const CREATIVE_PRESETS = Object.freeze([
  // Character
  {
    id: 'char-cold-detective',
    category: 'character',
    title: '冷静观测者主角',
    stage: 'assets',
    rule: '主角情绪克制、动作干脆，情绪波动主要通过微表情、停顿和手上小动作透露，避免夸张嘶吼。',
    promptSnippet: '沉着克制的年轻主角，深色利落风衣，目光敏锐，克制微表情'
  },
  {
    id: 'char-deadpan-foil',
    category: 'character',
    title: '一本正经冷幽默搭档',
    stage: 'assets',
    rule: '对手角色用严肃语气说出荒诞逻辑，说话前加固定招牌小动作（如推眼镜、整理袖口）强化反差。',
    promptSnippet: '神情认真的一本正经搭档，细框眼镜，固定标志性微动作'
  },
  {
    id: 'char-mysterious-antagonist',
    category: 'character',
    title: '暗影压迫感对手',
    stage: 'assets',
    rule: '反派或神秘人物前两镜只给局部剪影、倒影或手部特写，高潮前再露正脸，维持悬疑压迫感。',
    promptSnippet: '半身剪影与侧逆光轮廓，深色大衣，仅露手部或玻璃倒影'
  },
  {
    id: 'char-guofeng-heroine',
    category: 'character',
    title: '国风凌厉侠女',
    stage: 'assets',
    rule: '国风角色保持衣袂、发簪与佩饰在跨镜中严格一致，近景突出眼神决断力而非过度柔焦。',
    promptSnippet: '国风利落侠女，玄青绣银劲装，高束马尾银簪，英气锐利眼神'
  },

  // Style
  {
    id: 'style-neon-rain-noir',
    category: 'style',
    title: '雨夜霓虹悬疑电影',
    stage: 'all',
    rule: '全片采用雨夜写实电影质感：潮湿反光地面、浅景深霓虹散景、克制颗粒感，禁止塑料磨皮。',
    promptSnippet: '电影感雨夜写实摄影，潮湿石板反光，35mm 胶片质感，克制暗部细节'
  },
  {
    id: 'style-guofeng-cyber-comic',
    category: 'style',
    title: '国风赛博高精漫剧',
    stage: 'all',
    rule: '采用精致二次元赛博国风厚涂线条：朱红灯笼与青蓝全息投影交织，人物轮廓清晰利落。',
    promptSnippet: '国风赛博高精度漫剧原画，细腻线稿与厚涂光影，朱红与青蓝霓虹对比'
  },
  {
    id: 'style-clean-urban-comedy',
    category: 'style',
    title: '都市清新轻喜剧',
    stage: 'all',
    rule: '明亮通透的自然室内光与柔和暖白基调，人物肤色真实自然，生活细节丰富有烟火气。',
    promptSnippet: '明亮都市写实自然光，干净暖白与浅木色调，电影级生活质感'
  },
  {
    id: 'style-commercial-studio',
    category: 'style',
    title: '商业棚拍高质感广告',
    stage: 'all',
    rule: '产品主体轮廓光锐利、材质高光干净克制，背景极简留白以便叠加 1080p 标题与卖点动效。',
    promptSnippet: '高端商业棚拍布光，锐利轮廓高光，干净极简背景留白，微距质感'
  },

  // Palette
  {
    id: 'pal-teal-amber',
    category: 'palette',
    title: '冷蓝暗调 × 暖琥珀焦点',
    stage: 'storyboard',
    rule: '环境主光保持冷蓝青灰，仅在关键道具、车厢顶灯或揭示点引入暖琥珀光形成视觉重心。',
    promptSnippet: '冷蓝环境暗调与暖琥珀点光源强对比，高光克制'
  },
  {
    id: 'pal-crimson-ink',
    category: 'palette',
    title: '水墨玄黑 × 朱砂点睛',
    stage: 'storyboard',
    rule: '画面以低饱和水墨灰黑为主，仅核心信物、印章或披风采用高饱和朱砂红引导视线。',
    promptSnippet: '低饱和水墨玄黑基调，单一朱砂红视觉焦点，宣纸雾气层次'
  },
  {
    id: 'pal-daylight-pastel',
    category: 'palette',
    title: '日系通透明亮低反差',
    stage: 'storyboard',
    rule: '阴影柔和通透，高光不过曝，米白、浅青与柔和暖杏色营造轻松治愈氛围。',
    promptSnippet: '通透明亮日光，柔和浅阴影，米白与浅青低反差清新配色'
  },

  // Composition
  {
    id: 'comp-short-side-trap',
    category: 'composition',
    title: '短边压迫构图',
    stage: 'storyboard',
    rule: '人物处于画面边缘且面朝窄边，挤压视线留白制造窒息、怀疑或被监视心理压力。',
    promptSnippet: '短边压迫构图，主体偏置一侧面向窄边，前景虚化门框形成视觉围困'
  },
  {
    id: 'comp-negative-isolation',
    category: 'composition',
    title: '大面积负空间孤立',
    stage: 'storyboard',
    rule: '用大面积空旷背景或雨幕包围渺小人物，强化孤独、悬念与未知降临感。',
    promptSnippet: '极简大面积负空间构图，人物居下三分之一处，空旷纵深环境'
  },
  {
    id: 'comp-foreground-depth',
    category: 'composition',
    title: '三层纵深前景遮挡',
    stage: 'storyboard',
    rule: '每场主镜头建立前景虚化遮挡（门缝/雨伞/栏杆）+ 中景人物 + 背景光源的三层空间感。',
    promptSnippet: '前景虚化门框遮挡，中景清晰主体，远景层次光斑，强空间纵深'
  },

  // Pacing
  {
    id: 'pace-3s-vertical-hook',
    category: 'pacing',
    title: '9:16 黄金 3 秒钩子',
    stage: 'storyboard',
    rule: '第 1 镜必须在 3 秒内抛出异常道具、冲突提问或强烈反差动作，禁止空泛铺垫。',
    promptSnippet: '开场 3 秒强冲突入画，紧凑节奏，直接切入异常细节'
  },
  {
    id: 'pace-twist-breath',
    category: 'pacing',
    title: '反转前 0.5 秒呼吸停顿',
    stage: 'video',
    rule: '关键反转或揭示特写前保留 0.4–0.6 秒静默或环境声留白，放大情绪落差。',
    promptSnippet: '揭示前短暂停顿留白，缓慢定格强化心理悬念'
  },
  {
    id: 'pace-reaction-first',
    category: 'pacing',
    title: '先声音/先反应后揭示',
    stage: 'storyboard',
    rule: '先给触发音效（J-Cut）与人物微表情反应，下一镜再切到关键证据特写。',
    promptSnippet: '先捕捉听见声响后的抬头微表情，随后切入证据特写'
  },

  // Camera
  {
    id: 'cam-slow-push-tension',
    category: 'camera',
    title: '情绪升级慢推（Slow Push-In）',
    stage: 'storyboard',
    rule: '人物意识到真相或做出决断时，采用匀速缓慢推进至近景/特写，禁止无动机晃动。',
    promptSnippet: '稳定缓慢推进运镜，焦段收紧至人物眉眼微表情'
  },
  {
    id: 'cam-symmetrical-reverse',
    category: 'camera',
    title: '180° 轴线对称正反打',
    stage: 'storyboard',
    rule: '双人对白严格遵守 180° 轴线与视线匹配（A 看右、B 看左），机位高度与焦段对称。',
    promptSnippet: '标准轴线过肩正反打，视线方向严格匹配，浅景深背景分离'
  },
  {
    id: 'cam-locked-insert',
    category: 'camera',
    title: '无修饰短切道具特写',
    stage: 'storyboard',
    rule: '关键信物或手机屏幕信息使用锁定机位干净特写（2–2.5 秒），确保观众一眼读清信息。',
    promptSnippet: '锁定微距特写，画面干净稳固，关键文字与细节清晰可辨'
  }
]);

export function listCreativePresets({ category = null } = {}) {
  const items = category
    ? CREATIVE_PRESETS.filter(p => p.category === category)
    : CREATIVE_PRESETS;
  return {
    categories: CREATIVE_PRESET_CATEGORIES,
    presets: items
  };
}
