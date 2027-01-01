// Agent 交来的稿子的结构：大纲、设定库、剧本、剧情状态表、全场统筹、分镜、视频提示词、表现力四栏。
// 原先这些由后端调大模型生成（agents.js 里的各个 Agent），现在由宿主 Agent 写好提交，后端只按这里核对和整理。
// 字段名和形状与原项目入库时一致（outlines.data、assets 行、episodes.script / narrative_state / blocking、shots.data），
// 整理后的值可以直接交给 qc-rules、shot-prompt-template、scene-plan、time-budget 和 stage-kits。
//
// validate(kind, value, options) 返回 {ok:true, value, warnings?} 或 {ok:false, errors:[{path, message}]}。
// path 用点和方括号指到出错的那一项，例如 shots[2].duration；整份内容有问题时 path 为空字符串。
// warnings 是不拦提交的提醒（例如名字不在设定库里），规则检查以 stage-kits 为准。
import {frameSources} from './first-frame-plan.js';
import {SPEECH_MODES} from './speech.js';
import {CODE_TEMPLATES} from './prompt-preflight.js';
import {expressionFields,expressionLimit,promptLimits} from './shot-prompt-template.js';
import {isBatch} from './scene-batch.js';
import {NARRATIVE_SCHEMA,CONTINUITY_SCHEMA,validateNarrative,continuityError} from './story-state.js';
import {genderOf} from './characters.js';
const TENSION_ARCHETYPES = ['short_drama_hook','action_escalate','suspense_slow_burn','horror_dread_spike','romance_push_pull','comedy_setup_payoff','kishotenketsu','cinema_three_act','slice_of_life_gentle'];
const DRAMATIC_ROLES = ['hook','setup','escalation','reaction','turning_point','climax','aftermath','cliffhanger'];
const EYE_DIRECTIONS = ['left','right','center','off_left','off_right'];
const COMPOSITION_GRAMMARS = ['short_side_trap','negative_space_isolation','depth_power_triangle','mamet_insert'];

export const KINDS = ['director', 'outline', 'assets', 'episode', 'story_state', 'blocking', 'storyboard', 'shot_prompt', 'shot_expression'];
export const ASSET_TYPES = ['character', 'scene', 'style', 'prop'];
export const ASSET_LABELS = {character: '角色', scene: '场景', style: '画风', prop: '道具状态'};

// ---------- 结构说明（JSON Schema 的写法，guides.js 原样交给 Agent） ----------
const str = (description) => ({type: 'string', ...(description ? {description} : {})});
const int = (description, extra = {}) => ({type: 'integer', ...extra, ...(description ? {description} : {})});
const bool = (description) => ({type: 'boolean', ...(description ? {description} : {})});
const arr = (items, description) => ({type: 'array', items, ...(description ? {description} : {})});
const obj = (properties, required = Object.keys(properties), description) =>
  ({type: 'object', properties, required, additionalProperties: false, ...(description ? {description} : {})});

const personSchema = obj({
  name: str('设定库里的角色名'), start: str('开始时的姿态和位置：站、跪、趴、躺、坐、吊必须明确'),
  facing: str('身体朝向，用固定地标说'), support: str('靠什么支撑'), hands: str('左右手各占着什么'),
  changes: str('按先后写每一次变化和引起它的事；没有变化写“全程不变”'),
}, ['name', 'start', 'changes']);
const sceneSchema = obj({
  scene: str('设定库里的场景名；同一场景出现几次写几条'), fromSeq: int('可选：这一条从第几镜起生效', {minimum: 1}), throughSeq: int('可选：管到第几镜为止', {minimum: 1}),
  layout: str('空间布局：固定地标、每个人在哪个区域、相对位置'), characters: arr(personSchema, '这场戏在场的每个人，不入画的也写'),
  props: str('会被拍到的关键道具和位置'), beats: arr(str(), '事件进度：一条一件'), coverage: str('覆盖计划'),
}, ['scene', 'layout', 'characters', 'props']);

export const SHOT_FIELDS = {
  duration: {type: 'number', minimum: 1, maximum: 30, description: '秒数；视频模型单段 4–15 秒（Seedance 2.5 可到 30 秒），代码镜头可更短'},
  scene: str('设定库里的场景名'), characters: arr(str(), '入画的角色，设定库名称；只露手腕的人也列入'),
  prop_refs: arr(str(), '首帧实际可见的道具状态设定全名，没有填空数组'),
  framing: str('景别：全景、中景、近景、特写等；段内景别变化写起止'), camera: str('运镜'),
  action: str('按先后写可辨认的起点、关键接触和结果'), source_excerpt: str('本镜承载的定稿剧本原文，逐字摘录'),
  story_evidence: str('观众从哪个可见细节读懂什么变化；纯衔接镜填空字符串'),
  light: str('主光方向与来源，≤60 字'), camera_reason: str('运镜动机，≤60 字'), business: str('人物手上的事，≤60 字'), emotion: str('情绪起点→落点，≤60 字'),
  lens_and_depth: str('可选：焦段、景深与前景构图（如“85mm 浅景深，左侧虚化门框作前景”），≤60 字'),
  micro_acting: str('可选：肌肉与生理微表情链（如“下眼睑绷紧→喉结滚动→半拍后抬眼直视”），≤80 字'),
  ambient_motion: str('可选：定向环境微动态（如“左侧夜风拂动右鬓碎发，墙面车灯光斑缓移”），≤60 字'),
  line_delivery: str('可选：对白声演语气与停顿（如“压低嗓音带气声，停顿半拍冷冷说出”），≤60 字'),
  sfx_cues: str('可选：动作触发拟音与场景底噪（如“钥匙轻碰脆响、短促吸气、远处雨声”），≤80 字'),
  audio_lead: {type: 'number', minimum: 0, maximum: 2, description: '可选：J-Cut 声音提前入画秒数（0–2 秒）'},
  audio_tail: {type: 'number', minimum: 0, maximum: 2, description: '可选：L-Cut 声音延后覆画秒数（0–2 秒）'},
  tension: {type: 'number', minimum: 1, maximum: 10, description: '可选：本镜目标戏剧张力（1–10，驱动光比、镜长压缩与 BGM 包络）'},
  dramatic_role: {type: 'string', enum: DRAMATIC_ROLES, description: '可选：本镜戏剧职能（hook/setup/escalation/reaction/turning_point/climax/aftermath/cliffhanger）'},
  playable_verb: str('可选：Judith Weston 可演及物战术动词（如“逼问/试探/遮掩/稳住/戳穿”），≤24 字'),
  eye_direction: {type: 'string', enum: EYE_DIRECTIONS, description: '可选：主体视线朝向（left/right/center/off_left/off_right），用于 Murch Eye-Trace 检查'},
  composition_grammar: {type: 'string', enum: COMPOSITION_GRAMMARS, description: '可选：构图心理语法（short_side_trap 短边压迫 / negative_space_isolation 负空间孤立 / depth_power_triangle 纵深权力三角 / mamet_insert 无修饰短切特写）'},
  dramatic_silence: bool('可选：是否为刻意设计的高潮前战略静默（豁免静音告警）'),
  speaker: str('说话人，设定库角色名；没有台词留空'), line: str('台词原句，逐字；没有留空'),
  speech_mode: {type: 'string', enum: SPEECH_MODES, description: '声音方式：auto、onscreen 入画开口、voiceover 画外音/内心独白'},
  image_prompt: str('首帧（起幅）文字描述，不超过 120 字，只写看得见的稳定姿态'),
  last_frame_prompt: str('可选：尾帧（落幅）文字描述，用于首尾帧协同拍片；只写动作完成后的稳定定格'),
  first_frame_source: {type: 'string', enum: frameSources, description: '首帧来源'}, first_frame_reason: str('首帧来源的理由，写明具体接点'),
  scene_view: str('场景视图名（不带地点前缀）'), code_template: {type: 'string', enum: ['', ...CODE_TEMPLATES], description: '代码镜头模板：still 空镜、dialogue 单人台词近景、motion 本机代码动效镜头（清晰文字/UI/图表/片头片尾，不占视频预算）；要视频模型的留空'},
  reuse_of: int('复用已有镜头的编号；不复用填 0', {minimum: 0}), video_prompt: str('画面描述或【Seedance提交稿】，≤5000 字'),
  use_first_frame: bool('是否把首帧图送进视频模型'), continuity_state: {...CONTINUITY_SCHEMA, description: '单镜连续状态表，可选'},
  end_state: str('镜尾每个出场人物的姿态、位置和手上的状态，≤120 字'), no_face: bool('画面里完全看不到任何人物的脸'),
  line_id: str('可选：稳定台词编号，用于改稿追踪与多语种字幕绑定'),
  source_beat_ids: arr(str(), '可选：本镜承接的剧情节拍稳定编号'),
  reveals_fact_id: str('可选：本镜向观众首次揭示的剧情事实稳定编号'),
  depends_on_fact_ids: arr(str(), '可选：本镜反应或台词依赖的前置揭示事实编号'),
  locked_fields: arr(str(), '可选：用户人工锁定的字段列表（如 ["line","video_prompt"]），防止 Agent 批量修改时覆盖'),
  lineage_shot_ids: arr(str(), '可选：拆镜或合镜来源的旧镜头编号，用于保留历史生成素材关联'),
};
const SHOT_REQUIRED = ['duration', 'scene', 'characters', 'framing', 'camera', 'action', 'image_prompt'];
// 没给时补的默认值，与原先保存分镜时一致。
const SHOT_DEFAULTS = {source_excerpt: '', prop_refs: [], story_evidence: '', light: '', camera_reason: '', business: '', emotion: '', speaker: '', line: '', code_template: '', reuse_of: 0, video_prompt: ''};

export const SCHEMAS = {
  director: obj({
    analysis_rationale: str('导演分析依据：结合原稿/创意、受众载体与当前可用出图/出片模型，说明为何选择该制式、画幅、光影与运镜策略'),
    format: obj({
      mode: {type: 'string', enum: ['vertical_short_drama', 'landscape_cinema', 'landscape_drama', 'animation_film', 'square_social'], description: '制式定位：vertical_short_drama 竖屏短剧 / landscape_cinema 横屏电影 / landscape_drama 横屏连续剧 / animation_film 动画电影 / square_social 方形社媒'},
      aspect_ratio: {type: 'string', enum: ['9:16', '16:9', '21:9', '1:1'], description: '目标画幅比例；采纳后将自动同步至项目默认画幅'},
      target_runtime: str('单集/成片目标时长建议，如 90-150秒'),
      avg_shot_duration: str('平均镜长区间，如 6-12秒 或 2-4秒'),
      cutting_rhythm: str('剪辑节奏基调，如 情绪沉淀、留白递进 / 高密度快切反转'),
    }, ['mode', 'aspect_ratio']),
    cinematography: obj({
      framing_philosophy: str('构图铁律：主体站位（如三分线/黄金分割/中心竖构图）、视线留白与前中后景纵深原则'),
      lens_strategy: str('焦段分配原则：何时用广角定环境压迫感、何时用中长焦压缩空间、何时用特写切心理细节'),
      camera_discipline: str('运镜纪律：何时坚持固定机位、何时配合动势横摇/推轨/跟拍、禁止无动机晃动'),
      axis_and_blocking: str('轴线与空间站位纪律：越轴限制、多人物关系调度与进出画方位约定'),
      forbidden_moves: arr(str(), '禁止使用的运镜或拍法清单（例如禁止无理由推拉、禁止居中平铺站桩）'),
    }, ['framing_philosophy', 'lens_strategy', 'camera_discipline']),
    lighting_and_color: obj({
      lighting_style: str('主光策略与光比控制：自然光/戏剧光方向、硬柔对比、轮廓光与阴影保留规则'),
      color_palette: str('核心色彩基调与反差色（例如冷青灰阴影配琥珀金逆光）'),
      contrast_and_grain: str('影调反差与质感颗粒描述：避免空泛词，写明具体的亮暗部宽容度、雾气或材质反射'),
      color_grade_preset: {type: 'string', enum: ['none', 'natural_film', 'cold_noir', 'warm_cinema', 'amber_teal', 'desaturated_realism'], description: '可选：成片后期统一调色预设，透传至 FFmpeg 合成管线'},
      grain_strength: int('可选：全片胶片颗粒强度（0–15，推荐 3–6）', {minimum: 0}),
      vignette: bool('可选：是否启用柔和镜头暗角压制平光塑料感'),
      light_arc: arr(obj({
        stage: str('剧情阶段或场次（如 潜伏期 / 接战爆发 / 余韵收尾）'),
        key_light: str('主光方向、色温与强度变化'),
        mood: str('对应的视觉情绪'),
        tension_range: arr({type: 'number', minimum: 1, maximum: 10}, '可选：适用张力区间 [min, max]'),
        key_to_fill: {type: 'string', enum: ['2:1', '4:1', '8:1', '16:1'], description: '可选：主辅光比（2:1 高调安全 → 16:1 极端明暗压迫）'},
        color_grade_override: {type: 'string', enum: ['none', 'natural_film', 'cold_noir', 'warm_cinema', 'amber_teal', 'desaturated_realism'], description: '可选：该幕段独立调色预设（分幕 Pixar Color Script）'},
        palette_hex: arr(str(), '可选：该幕段 2–3 个代表色 HEX（如 ["#182430", "#d49b4b"]）'),
      }, ['stage', 'key_light']), '全片光影情绪弧线（Pixar Color Script）'),
    }, ['lighting_style', 'color_palette']),
    tension_profile: obj({
      archetype: {type: 'string', enum: TENSION_ARCHETYPES, description: '张力节拍原型：short_drama_hook / suspense_slow_burn / cinema_three_act / action_escalate'},
      hook_window_sec: {type: 'number', minimum: 1, maximum: 15, description: '开场强钩子窗口秒数（短剧推荐 3 秒）'},
      reversal_cadence_sec: {type: 'number', minimum: 5, maximum: 120, description: '反转/信息增量节拍间隔（短剧推荐 15 秒）'},
      climax_position: {type: 'number', minimum: 0.3, maximum: 0.98, description: '高潮落点相对位置（如 0.78）'},
      murch_priority: {type: 'string', enum: ['emotion_first', 'balanced', 'continuity_strict'], description: 'Murch 剪辑与选片权重策略'},
    }, []),
    sound_and_pacing: obj({
      dialogue_style: str('对白留白与表演停顿规则'),
      bgm_and_sfx: str('环境音与配乐克制/爆发节点'),
    }, []),
    character_direction: arr(obj({
      name: str('角色名，须与大纲和设定库一致'),
      stance: {
        type: 'string',
        enum: ['protagonist', 'antagonist', 'anti_hero', 'ally', 'foil', 'catalyst'],
        description: '叙事定位：protagonist 正派核心 / antagonist 反派施压者 / anti_hero 灰色反英雄 / ally 同盟 / foil 对照组 / catalyst 触发人物'
      },
      role_arc: str('阶段定位与反转弧（如：表面稳重的长辈 → 摊牌后显露掌控欲）'),
      inner_driver: str('核心心理驱动与当下潜台词（只在导演案里讲透，禁止直接写进生图提示词）'),
      visual_bias: obj({
        framing_and_angle: str('专属景别与仰俯机位偏置：如正派平视中近景+视线留白；反派微仰拍贴近框边压迫'),
        lighting_ratio: str('专属光比与色调偏置：如正派柔和侧光眼神可见亮点；反派顶部硬光大面积半脸阴影'),
        blocking_habit: str('空间站位习惯：如占画面出入口控制主动权、背对光源、用桌椅或门框作遮挡'),
      }, []),
      psych_action_map: arr(obj({
        state: str('心理状态或情绪节点（如 压抑愤怒 / 心虚试探 / 决定摊牌）'),
        visible_cues: str('必须转译成的可见动作与节拍（如 指节发白捏停茶杯、停顿 0.8 秒再抬眼，不写抽象心理词）'),
      }, ['state', 'visible_cues']), '心理动作化转译表：把抽象心理翻译为视频模型可拍的身体支点、手部动作与眼神停顿'),
      signature_business: arr(str(), '2–4 个标志性小动作或随身道具习惯（供分镜 business 字段轮换选用，防止全片站桩雷同）'),
      forbidden_acting: arr(str(), '该角色严禁出现的表演套路或拍法（例如禁止反派狰狞咆哮、禁止正派歪嘴冷笑）'),
      audio_leitmotif: str('可选：角色专属声学/配乐母题（如“低音大提琴暗涌 / 怀表滴答”）'),
      arc_stage_bias: arr(obj({
        episodes: str('适用集数范围，如 "1-2" 或 "3+"'),
        visual_shift: str('该阶段光影/机位演变（如从平视暖侧光切换为 8:1 硬光微仰拍）'),
        mood: str('阶段情绪特征'),
      }, ['episodes', 'visual_shift']), '可选：跨集角色视听母题演进弧'),
    }, ['name', 'stance', 'inner_driver']), '基于大纲与剧本的角色定位及表演指导（正反派区分、心理动作化方案、光影/机位偏置）'),
    model_plan: obj({
      recommended_image_model: str('结合项目路由/发现能力的出图模型与支持画幅'),
      recommended_video_model: str('结合项目路由/发现能力的视频模型与支持画幅/时长'),
      compatibility_notes: str('画幅、连续性与写实能力兼容说明；如有不兼容模型的绕行或切换建议'),
    }, []),
  }, ['format', 'cinematography', 'lighting_and_color']),
  outline: obj({
    logline: str('一句话故事'), hook: str('开场钩子'), selling_points: arr(str(), '卖点'),
    characters: arr(obj({name: str('人物名'), role: str('定位，例如女主、反派'), description: str('简介，写明性别和大致年龄')}), '主要人物'),
    episodes: arr(obj({no: int('集号，从 1 连续编号；可省略，按顺序重排', {minimum: 1}), title: str('标题'), summary: str('剧情梗概'), cliffhanger: str('结尾落点：悬念或收束')}, ['title', 'summary', 'cliffhanger']), '每一集，集数与项目一致'),
  }),
  assets: arr(obj({
    type: {type: 'string', enum: ASSET_TYPES, description: 'character 角色、scene 场景、style 画风、prop 道具状态'},
    name: str('名称；画风可省略，默认“整体画风”'),
    description: str('设定正文。角色可改填下面的分项，由平台拼成“外貌：…\\n锁定词：…\\n性格：…\\n音色：…\\n口头禅：…”'),
    appearance: str('角色外貌：以性别和年龄开头'), costume: str('角色造型锁定词：30 字以内'), personality: str('角色性格'), voice: str('角色音色'), catchphrase: str('角色口头禅'),
    look_from: str('外貌文字对照过的定妆照编号：打开定妆照、把外貌和锁定词改成图上的样子之后填写；定妆照重做后要重新核对'),
  }, ['type', 'name']), '整套设定库：一个画风、至少一个角色和一个场景'),
  episode: obj({title: str('本集标题'), script: str('完整剧本，原样保存'), summary: str('两三句话概括本集实际发生的事，可省略'),
    narrative_state: {...NARRATIVE_SCHEMA, description: '可选：同时提交剧情状态表'}}, ['title', 'script']),
  story_state: NARRATIVE_SCHEMA,
  blocking: obj({scenes: arr(sceneSchema, '每场戏一条，按剧本里出现的先后')}),
  storyboard: obj({shots: arr(obj({seq: int('镜号，从 1 连续；可省略', {minimum: 1}), ...SHOT_FIELDS}, SHOT_REQUIRED), '按顺序的全部镜头')}),
  shot_prompt: obj({prompts: arr(obj({
    seq: int('镜号', {minimum: 1}), video_prompt: str('给视频模型的画面描述或【Seedance提交稿】，≤5000 字'),
    first_frame: str('起幅构图文字，不超过 120 字，与 video_prompt 开头一致；写回镜头的 image_prompt'),
    end_state: str('镜尾每个出场人物的姿态、位置和手上的状态，≤120 字；没有人物写空字符串'),
    no_face: bool('画面里完全看不到任何人物的脸'), continuity_state: {...CONTINUITY_SCHEMA, description: '可选：单镜连续状态表'},
  }, ['seq', 'video_prompt']))}),
  shot_expression: obj({shots: arr(obj({
    seq: int('镜号；也可用 shotId', {minimum: 1}), shotId: int('镜头编号；也可用 seq', {minimum: 1}),
    ...Object.fromEntries(Object.entries(expressionFields).map(([key, label]) => [key, str(label + '，≤' + expressionLimit + ' 字')])),
  }, []), '要写的镜头，每条至少给一栏')}),
};

// ---------- 通用核对 ----------
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const at = (path, key) => (typeof key === 'number' ? `${path}[${key}]` : path ? `${path}.${key}` : key);
const chars = (text) => [...String(text)].length;
const TYPE_NAMES = {object: '对象', array: '列表', string: '文本', integer: '整数', number: '数值', boolean: 'true 或 false'};

// 按结构说明逐项核对，收集全部问题。不认识的字段不报错，整理时丢掉。
function check(value, schema, path, errors) {
  const add = (message) => errors.push({path, message});
  switch (schema.type) {
    case 'object':
      if (!isObject(value)) return add('应为' + TYPE_NAMES.object);
      for (const key of schema.required || []) if (value[key] === undefined) errors.push({path: at(path, key), message: '缺少这一项'});
      for (const [key, sub] of Object.entries(schema.properties || {})) if (value[key] !== undefined) check(value[key], sub, at(path, key), errors);
      return;
    case 'array':
      if (!Array.isArray(value)) return add('应为' + TYPE_NAMES.array);
      value.forEach((item, i) => check(item, schema.items, at(path, i), errors));
      return;
    case 'string':
      if (typeof value !== 'string') return add('应为' + TYPE_NAMES.string);
      if (schema.enum && !schema.enum.includes(value)) add('只能是 ' + schema.enum.map((v) => v === '' ? '空字符串' : v).join('、'));
      return;
    case 'integer':
      if (!Number.isInteger(value)) return add('应为' + TYPE_NAMES.integer);
      if (schema.minimum !== undefined && value < schema.minimum) add('不能小于 ' + schema.minimum);
      return;
    case 'number':
      if (!Number.isFinite(value)) return add('应为' + TYPE_NAMES.number);
      if (value < schema.minimum || value > schema.maximum) add(`超出允许范围（${schema.minimum}–${schema.maximum}）`);
      return;
    case 'boolean':
      if (typeof value !== 'boolean') add('应为' + TYPE_NAMES.boolean);
      return;
    default:
  }
}

// 只留结构说明里有的字段。
function pick(value, schema) {
  if (schema.type === 'object' && isObject(value)) {
    return Object.fromEntries(Object.entries(schema.properties || {}).filter(([key]) => value[key] !== undefined).map(([key, sub]) => [key, pick(value[key], sub)]));
  }
  if (schema.type === 'array' && Array.isArray(value)) return value.map((item) => pick(item, schema.items));
  return value;
}

const result = (errors, value, warnings) => (errors.length ? {ok: false, errors} : {ok: true, value, ...(warnings.length ? {warnings} : {})});
const names = (assets, type) => new Set((assets || []).filter((a) => a.type === type).map((a) => a.name));

// ---------- 各类稿子 ----------
function outline(value, {episodeCount} = {}) {
  const errors = [], warnings = [];
  check(value, SCHEMAS.outline, '', errors);
  if (errors.length) return result(errors);
  if (!value.logline.trim()) errors.push({path: 'logline', message: '一句话故事不能为空'});
  if (!value.episodes.length) errors.push({path: 'episodes', message: '至少要有一集'});
  if (episodeCount && value.episodes.length !== episodeCount) errors.push({path: 'episodes', message: `集数必须与要求一致：应为 ${episodeCount} 集，实际 ${value.episodes.length} 集`});
  const seen = new Set();
  value.characters.forEach((c, i) => {
    if (!c.name.trim()) errors.push({path: `characters[${i}].name`, message: '人物名不能为空'});
    else if (seen.has(c.name.trim())) errors.push({path: `characters[${i}].name`, message: `人物「${c.name.trim()}」重复`});
    seen.add(c.name.trim());
    if (!/男|女|他|她/.test(c.role + c.description)) warnings.push({path: `characters[${i}].description`, message: `人物「${c.name}」的简介里看不出性别，出图和配音可能选错`});
  });
  value.episodes.forEach((ep, i) => {
    if (!ep.title.trim()) errors.push({path: `episodes[${i}].title`, message: '标题不能为空'});
    if (!ep.summary.trim()) errors.push({path: `episodes[${i}].summary`, message: '剧情梗概不能为空'});
  });
  const clean = pick(value, SCHEMAS.outline);
  // 集号按顺序重排，与原先保存大纲时一致。
  clean.episodes = clean.episodes.map((ep, i) => ({no: i + 1, title: ep.title.trim(), summary: ep.summary, cliffhanger: ep.cliffhanger}));
  clean.characters = clean.characters.map((c) => ({...c, name: c.name.trim()}));
  return result(errors, clean, warnings);
}

// 一份“美术设定”（原 bible：style、characters、scenes、props）转成设定库条目。
function bibleEntries(bible) {
  return [
    {type: 'style', name: '整体画风', description: bible.style},
    ...(Array.isArray(bible.characters) ? bible.characters : []).map((c) => ({...c, type: 'character'})),
    ...(Array.isArray(bible.scenes) ? bible.scenes : []).map((s) => ({...s, type: 'scene'})),
    ...(Array.isArray(bible.props) ? bible.props : []).map((p) => ({...p, type: 'prop'})),
  ];
}
// 角色分项拼成设定正文，写法与原先保存设定库时一字不差。
export function characterDescription(c) {
  const lock = String(c.costume || '').replace(/\s*\n\s*/g, '；').trim();
  return `外貌：${c.appearance}${lock ? `\n锁定词：${lock}` : ''}\n性格：${c.personality || ''}\n音色：${c.voice || ''}\n口头禅：${c.catchphrase || ''}`;
}

function assets(value, {partial = false} = {}) {
  const errors = [], warnings = [];
  const list = Array.isArray(value) ? value : isObject(value) && Array.isArray(value.assets) ? value.assets
    : isObject(value) && ('style' in value || 'characters' in value || 'scenes' in value) ? bibleEntries(value) : null;
  if (!list) return result([{path: '', message: '应为设定条目的列表（或含 style、characters、scenes、props 的设定对象）'}]);
  const entries = list.map((entry) => (isObject(entry) && entry.type === 'style' && entry.name === undefined ? {...entry, name: '整体画风'} : entry));
  check(entries, SCHEMAS.assets, '', errors);
  if (errors.length) return result(errors);
  const clean = [], seen = new Map();
  entries.forEach((entry, i) => {
    const path = `[${i}]`;
    const name = entry.name.trim();
    if (!name) errors.push({path: path + '.name', message: '名称不能为空'});
    let description = typeof entry.description === 'string' ? entry.description : '';
    const item = {type: entry.type, name};
    if (entry.type === 'character') {
      if (!description.trim() && typeof entry.appearance === 'string' && entry.appearance.trim()) description = characterDescription(entry);
      if (!description.trim()) errors.push({path: path + '.description', message: `角色「${name}」缺少外貌描述：填 description，或填 appearance 等分项`});
      for (const key of ['appearance', 'costume', 'personality', 'voice', 'catchphrase', 'look_from']) if (typeof entry[key] === 'string') item[key] = entry[key];
      if (description.trim() && !genderOf({type: 'character', description})) warnings.push({path: path + '.description', message: `角色「${name}」的描述里识别不出性别，外貌请以“男/女，年龄”开头`});
      if (entry.costume && chars(entry.costume.trim()) > 30 && !/第\s*\d+/.test(entry.costume)) warnings.push({path: path + '.costume', message: `角色「${name}」的造型锁定词超过 30 字`});
    } else if (entry.type !== 'style' && !description.trim()) {
      errors.push({path: path + '.description', message: `${ASSET_LABELS[entry.type]}「${name}」缺少描述`});
    }
    item.description = description;
    // 角色、场景、道具的名称不能重复（与原先保存设定库时一致）；画风只能有一份。
    const key = entry.type === 'style' ? 'style' : name;
    if (name && seen.has(key)) errors.push({path: path + '.name', message: entry.type === 'style' ? '画风只能有一份' : `名称「${name}」重复`});
    seen.set(key, i);
    clean.push(item);
  });
  if (!partial) {
    if (!clean.some((a) => a.type === 'character')) errors.push({path: '', message: '设定库里至少要有一个角色'});
    if (!clean.some((a) => a.type === 'scene')) errors.push({path: '', message: '设定库里至少要有一个场景'});
    if (!clean.some((a) => a.type === 'style')) errors.push({path: '', message: '设定库里要有一份画风（type 为 style）'});
  }
  return result(errors, clean, warnings);
}

function storyState(value, {assets: library = [], path = ''} = {}) {
  const errors = [];
  check(value, NARRATIVE_SCHEMA, path, errors);
  if (errors.length) return result(errors);
  const clean = pick(value, NARRATIVE_SCHEMA);
  if (JSON.stringify(clean).length > 30000) return result([{path, message: '剧情状态表最多30000字'}]);
  // 重名、知情矛盾、事件缺项和不在设定库的人物，原先只列出来不拦，这里同样作为提醒。
  const warnings = validateNarrative(clean, library).map((message) => ({path, message}));
  return result([], clean, warnings);
}

function episode(value, options = {}) {
  const errors = [], warnings = [];
  check(value, SCHEMAS.episode, '', errors);
  if (errors.length) return result(errors);
  if (!value.title.trim()) errors.push({path: 'title', message: '标题不能为空'});
  if (!value.script.trim()) errors.push({path: 'script', message: '剧本不能为空'});
  // 剧本原样保存，不去空格、不改换行。
  const clean = {title: value.title.trim(), script: value.script, summary: typeof value.summary === 'string' ? value.summary.trim() : ''};
  if (value.narrative_state !== undefined) {
    const state = storyState(value.narrative_state, {...options, path: 'narrative_state'});
    if (!state.ok) errors.push(...state.errors);
    else {
      clean.narrative_state = state.value;
      warnings.push(...(state.warnings || []));
    }
  }
  if (clean.script.trim() && !/【场景/.test(clean.script)) warnings.push({path: 'script', message: '没有找到"【场景N】"格式的场景标题'});
  return result(errors, clean, warnings);
}

function blocking(value, {assets: library} = {}) {
  const errors = [], warnings = [];
  const scenes = Array.isArray(value) ? value : isObject(value) ? value.scenes : undefined;
  if (!Array.isArray(scenes)) return result([{path: 'scenes', message: '请提供 scenes：每场戏一条'}]);
  check(scenes, SCHEMAS.blocking.properties.scenes, 'scenes', errors);
  if (errors.length) return result(errors);
  const clean = pick(scenes, SCHEMAS.blocking.properties.scenes);
  if (JSON.stringify(clean).length > 60000) return result([{path: 'scenes', message: '全场统筹最多 60000 字'}]);
  const known = names(library, 'scene'), cast = names(library, 'character');
  clean.forEach((s, i) => {
    const path = `scenes[${i}]`;
    const people = s.characters.map((c) => c.name);
    if (!s.scene.trim() || people.some((n) => !n.trim()) || new Set(people).size !== people.length) errors.push({path, message: `统筹「${s.scene}」里的场景名和人物名不能为空，同一场戏里人物不能重复`});
    if (s.fromSeq && s.throughSeq && s.fromSeq > s.throughSeq) errors.push({path: path + '.fromSeq', message: `统筹「${s.scene}」的 fromSeq 不能大于 throughSeq`});
    if (known.size && s.scene.trim() && !known.has(s.scene)) warnings.push({path: path + '.scene', message: `场景「${s.scene}」不在设定库里`});
    s.characters.forEach((c, j) => { if (cast.size && c.name.trim() && !cast.has(c.name)) warnings.push({path: `${path}.characters[${j}].name`, message: `角色「${c.name}」不在设定库里`}); });
  });
  return result(errors, clean, warnings);
}

const SHOT_SCHEMA = SCHEMAS.storyboard.properties.shots.items;
// 一镜的分镜数据：补默认值，按固定顺序整理。原先保存分镜时的 customShot。
export function normalizeShot(raw, path = '', {library} = {}) {
  const errors = [], warnings = [];
  if (!isObject(raw)) return {errors: [{path, message: '应为' + TYPE_NAMES.object}], warnings};
  const filled = {...SHOT_DEFAULTS, ...raw};
  check(filled, SHOT_SCHEMA, path, errors);
  if (errors.length) return {errors, warnings};
  if (!filled.scene.trim()) errors.push({path: at(path, 'scene'), message: '场景不能为空'});
  if (chars(filled.video_prompt) > promptLimits.submission) errors.push({path: at(path, 'video_prompt'), message: `画面描述最多 ${promptLimits.submission} 字`});
  if (filled.continuity_state !== undefined) {
    const problem = continuityError(filled.continuity_state);
    if (problem) errors.push({path: at(path, 'continuity_state'), message: problem});
  }
  if (filled.line.trim() && !filled.speaker.trim()) warnings.push({path: at(path, 'speaker'), message: '有台词的镜头要填说话人'});
  for (const key of Object.keys(expressionFields)) if (chars(filled[key].trim()) > expressionLimit) warnings.push({path: at(path, key), message: `${expressionFields[key]}超过 ${expressionLimit} 字`});
  if (library) {
    const scenes = names(library, 'scene'), cast = names(library, 'character'), props = names(library, 'prop');
    if (scenes.size && !scenes.has(filled.scene)) warnings.push({path: at(path, 'scene'), message: `场景「${filled.scene}」不在设定库里`});
    filled.characters.forEach((n, j) => { if (cast.size && !cast.has(n)) warnings.push({path: at(path, `characters[${j}]`), message: `角色「${n}」不在设定库里`}); });
    filled.prop_refs.forEach((n, j) => { if (!props.has(n)) warnings.push({path: at(path, `prop_refs[${j}]`), message: `设定库缺少道具状态「${n}」`}); });
  }
  const shot = Object.fromEntries(Object.keys(SHOT_FIELDS).filter((key) => filled[key] !== undefined).map((key) => [key, filled[key]]));
  return {errors, warnings, shot};
}

function storyboard(value, {assets: library} = {}) {
  const errors = [], warnings = [];
  const shots = Array.isArray(value) ? value : isObject(value) ? value.shots : undefined;
  if (!Array.isArray(shots)) return result([{path: 'shots', message: '请提供 shots：按顺序的镜头列表'}]);
  if (!shots.length) return result([{path: 'shots', message: '没有分镜'}]);
  const clean = [];
  shots.forEach((raw, i) => {
    const path = `shots[${i}]`;
    if (isObject(raw) && raw.seq !== undefined && raw.seq !== i + 1) errors.push({path: path + '.seq', message: `镜号要从 1 起按顺序连续，这一条应为 ${i + 1}`});
    const {seq, ...data} = isObject(raw) ? raw : {};
    const one = normalizeShot(isObject(raw) ? data : raw, path, {library});
    errors.push(...one.errors);
    warnings.push(...one.warnings);
    if (one.shot) clean.push({seq: i + 1, ...one.shot});
  });
  return result(errors, {shots: clean}, warnings);
}

const seqSet = (shots) => (Array.isArray(shots) ? new Set(shots.map((s, i) => s.seq ?? i + 1)) : null);

function shotPrompt(value, {shots} = {}) {
  const errors = [], warnings = [];
  const list = Array.isArray(value) ? value : isObject(value) && Array.isArray(value.prompts) ? value.prompts : isObject(value) && value.seq !== undefined ? [value] : null;
  if (!list) return result([{path: 'prompts', message: '请提供 prompts：每个生成段一条'}]);
  if (!list.length) return result([{path: 'prompts', message: '没有任何一条提示词'}]);
  const itemSchema = SCHEMAS.shot_prompt.properties.prompts.items;
  const known = seqSet(shots), seen = new Set(), clean = [];
  list.forEach((raw, i) => {
    const path = `prompts[${i}]`;
    const before = errors.length;
    check(raw, itemSchema, path, errors);
    if (errors.length > before) return;
    const written = raw.video_prompt.trim();
    if (!written) errors.push({path: path + '.video_prompt', message: '画面描述不能为空'});
    // 连场段不截断：截掉会丢下一段要接的落幅。单镜超长按原先做法截到上限。
    if (chars(written) > promptLimits.submission) {
      if (isBatch(written)) errors.push({path: path + '.video_prompt', message: '连场提示词超过 ' + promptLimits.submission + ' 字，请缩短描述并保留完整的落幅与时间码'});
      else warnings.push({path: path + '.video_prompt', message: `超过 ${promptLimits.submission} 字，已截断`});
    }
    if (seen.has(raw.seq)) errors.push({path: path + '.seq', message: `镜头 ${raw.seq} 重复`});
    seen.add(raw.seq);
    if (known && !known.has(raw.seq)) errors.push({path: path + '.seq', message: `这一集没有镜头 ${raw.seq}`});
    if (raw.continuity_state !== undefined) {
      const problem = continuityError(raw.continuity_state);
      if (problem) errors.push({path: path + '.continuity_state', message: problem});
    }
    const frame = typeof raw.first_frame === 'string' ? raw.first_frame.trim() : '';
    if (chars(frame) > 400) warnings.push({path: path + '.first_frame', message: '起幅文字超过 400 字，已截断'});
    const end = typeof raw.end_state === 'string' ? raw.end_state : '';
    if (chars(end) > 120) warnings.push({path: path + '.end_state', message: '镜尾状态超过 120 字，已截断'});
    // 写回镜头时的字段名与原先一致：first_frame 存成 image_prompt。
    clean.push({seq: raw.seq, video_prompt: [...written].slice(0, promptLimits.submission).join(''),
      ...(frame ? {image_prompt: [...frame].slice(0, 400).join('')} : {}),
      end_state: [...end].slice(0, 120).join(''), no_face: raw.no_face === true,
      ...(raw.continuity_state !== undefined ? {continuity_state: pick(raw.continuity_state, CONTINUITY_SCHEMA)} : {})});
  });
  return result(errors, {prompts: clean}, warnings);
}

const EXPRESSION = Object.keys(expressionFields);
function shotExpression(value, {shots} = {}) {
  const errors = [];
  const list = Array.isArray(value) ? value : isObject(value) ? value.shots : undefined;
  if (!Array.isArray(list) || !list.length) return result([{path: 'shots', message: '请提供要填写的镜头列表'}]);
  if (list.length > 200) return result([{path: 'shots', message: '一次最多提交 200 个镜头'}]);
  const known = seqSet(shots), clean = [];
  list.forEach((entry, i) => {
    const path = `shots[${i}]`, label = `第 ${i + 1} 项`;
    if (!isObject(entry)) return errors.push({path, message: label + '需要是一个对象'});
    if (entry.seq === undefined && entry.shotId === undefined) errors.push({path, message: label + '的镜头不在这一集里，请用 shotId 或 seq 指定'});
    for (const key of ['seq', 'shotId']) if (entry[key] !== undefined && (!Number.isInteger(entry[key]) || entry[key] < 1)) errors.push({path: at(path, key), message: '应为正整数'});
    if (known && entry.seq !== undefined && !known.has(entry.seq)) errors.push({path: path + '.seq', message: label + '的镜头不在这一集里，请用 shotId 或 seq 指定'});
    const extra = Object.keys(entry).filter((key) => !['shotId', 'seq', ...EXPRESSION].includes(key));
    if (extra.length) errors.push({path: at(path, extra[0]), message: label + '只能包含四栏：' + EXPRESSION.join('、') + '；其他字段用 update_shot 修改'});
    const keys = EXPRESSION.filter((key) => entry[key] !== undefined);
    if (!keys.length) errors.push({path, message: label + '没有给出任何一栏'});
    const item = {...(entry.seq !== undefined ? {seq: entry.seq} : {}), ...(entry.shotId !== undefined ? {shotId: entry.shotId} : {})};
    for (const key of keys) {
      if (typeof entry[key] !== 'string') { errors.push({path: at(path, key), message: label + '的' + expressionFields[key] + '需要是文字'}); continue; }
      if (chars(entry[key].trim()) > expressionLimit) errors.push({path: at(path, key), message: `${entry.seq !== undefined ? '镜头 ' + entry.seq : label} 的${expressionFields[key]}超过 ${expressionLimit} 字`});
      item[key] = entry[key].trim();
    }
    clean.push(item);
  });
  return result(errors, {shots: clean}, []);
}

function director(value, {assets} = {}) {
  const errors = [], warnings = [];
  check(value, SCHEMAS.director, '', errors);
  if (errors.length) return result(errors);
  const clean = pick(value, SCHEMAS.director);
  if (JSON.stringify(clean).length > 45000) return result([{path: '', message: '导演设定最多 45000 字'}]);
  if (Array.isArray(clean.character_direction)) {
    const seen = new Set();
    const charNames = names(assets, 'character');
    clean.character_direction.forEach((c, i) => {
      const name = String(c.name || '').trim();
      if (!name) errors.push({path: `character_direction[${i}].name`, message: '角色名不能为空'});
      else if (seen.has(name)) errors.push({path: `character_direction[${i}].name`, message: `角色「${name}」在导演定位里重复了`});
      seen.add(name);
      if (charNames.size && name && !charNames.has(name)) {
        warnings.push({path: `character_direction[${i}].name`, message: `角色「${name}」尚未收录在当前设定库，请确认是否同步建档`});
      }
      if (!c.psych_action_map?.length && !c.signature_business?.length) {
        warnings.push({path: `character_direction[${i}]`, message: `建议为「${name || i}」补充心理动作转译表（psych_action_map）或标志动作（signature_business）`});
      }
    });
    if (errors.length) return result(errors);
  }
  if (!clean.analysis_rationale?.trim()) warnings.push({path: 'analysis_rationale', message: '建议补充策划依据，方便作者在采纳前核对制式与画幅判断'});
  if (!clean.model_plan?.recommended_image_model?.trim() && !clean.model_plan?.recommended_video_model?.trim()) {
    warnings.push({path: 'model_plan', message: '建议写明当前路由模型对目标画幅的兼容结论'});
  }
  return result([], clean, warnings);
}

const VALIDATORS = {director, outline, assets, episode, story_state: storyState, blocking, storyboard, shot_prompt: shotPrompt, shot_expression: shotExpression};

// options：outline 可给 episodeCount；assets 可给 partial（只交几条、不是整套设定库）；
// story_state、episode、blocking、storyboard 可给 assets（设定库，用来提醒不在库里的名字）；
// shot_prompt、shot_expression 可给 shots（本集现有镜头，用来核对镜号）。
export function validate(kind, value, options = {}) {
  const run = VALIDATORS[kind];
  if (!run) return {ok: false, errors: [{path: '', message: 'kind 可选 ' + KINDS.join('、')}]};
  return run(value, options);
}
