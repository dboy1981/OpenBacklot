// 写作指南：替代原先后端发给文字模型的提示词（agents.js）。宿主 Agent 先读 writingGuide(kind)，照着写，
// 再按 outputSchema 交稿，由 schemas.js 的 validate(kind, ...) 核对、stage-kits 的规则检查把关。
// 指南只讲“写什么、怎么写、守哪些规则”；项目的剧本、设定库和镜头由服务层另行交给 Agent。
import {createHash} from 'node:crypto';
import {SCHEMAS,KINDS} from './schemas.js';
import {RULES} from './stage-kits.js';
import {GATE_RULES} from './shot-gates.js';
import {framePlanGuide} from './first-frame-plan.js';
import {videoPromptGuide,expressionGuide,expressionLimit,actionEffectsPromptGuide} from './shot-prompt-template.js';
import {scriptCameraGuide,segmentGuide,insertContinuityGuide} from './script-camera.js';
import {characterDesignGuide,continuityGuide} from './continuity-guide.js';
import {actionNotes,actionCoreGuide,fightGuide,directingGuide} from './quality-guide.js';
import {scenePlanGuide} from './scene-plan.js';
import {sceneLookGuide,sceneViewRule} from './scene-look.js';
import {batchGuide} from './scene-batch.js';
import {briefText} from './creative-brief.js';
import {liveAction} from './realism.js';
import {invalid} from './errors.js';
import {storyboardInstructions,shotPromptInstructions,storyboardTopics} from './storyboard-guide.js';
import {selectCraftAdvice,craftAdviceText} from './craft-knowledge.js';

// 视频模型会让离台词最近的那个人开口：说话人和台词之间夹了别的角色名，就会拍成别人在说。
export const SPEAKER_RULE =
  '【谁开口】写到台词时，说话人的名字紧贴台词：说话人和台词之间不夹别的角色名；前一句提到了别人，就另起一句，以说话人的名字开头再接“说”“喊”“问”和台词。' +
  '例如不写“阿烈的左手伸向酋长夫人，睁大眼睛喊……”，写成“阿烈的左手伸向酋长夫人，睁大眼睛。阿烈急促地喊……”。多人同框时再补一句其他人闭口听着。';

// 写给视频模型的画面描述该怎么写（依据 Seedance 的提示词指南）。
export const VIDEO_PROMPT_RULES =
  '按字段写普通镜头时，单机位用简短完整的中文句子，段内切镜则逐拍分句（视频模型对靠后的内容容易忽略，最要紧的写在最前面）；写清楚主体是谁、起始时的姿态和位置、接下来的动作过程和结束时的状态；' +
  '每个人物是站着、坐着还是跪着，开头要写，结尾也要写：全程不变的写明"全程站着"（实测只在开头写一次"站在……"，模型常会让人物坐下）；' +
  '动作用看得出结果的动词来写（"攥紧竹简，指节发白"），不用"愤怒地""紧张地"这类形容词；环境和光线只用半句点到，场景另有参考；' +
  '不要重复人物的长相和平时穿的衣服：平台会给每个人物自动附上定妆照和固定的"造型锁定词"，这里只写这个镜头里和平时不一样的地方（衣服湿了、袖口撕破、披上了斗篷）；' +
  '只写这一个镜头里看得见的内容，动作按先后顺序写（最多两三个连续的动作），需要切换视点时按分镜保留切点和每一拍的动作；人物用设定库里的名字称呼；' +
  '整体机位由 camera、framing 交代，段内景别变化写在对应的切点。普通画面描述用角色名，平台按字段补对白、声音要求和附件编号。写【Seedance提交稿】时按提交稿规则逐字写对白，从本镜附件清单取角色图号，清单里没有对应图的角色直接写设定名。' + SPEAKER_RULE;

export const expressionRules =
  '依据只有四样：定稿剧本原文、这一镜已有的分镜字段、设定库和场面调度。' +
  'light 的光源从这一镜所在场景的设定里找（窗、门、灯、烛火、炉火、屏幕）；首帧描述已经写了光线的，沿用它的光源和画面左右。同一场戏连续的镜头用同一个光源，只有正打反打换机位时画面左右才对调。' +
  'camera_reason 解释这一镜已有的 camera，不改运镜本身；固定机位就写画面里由哪个动作承担变化。' +
  'business 优先取剧本原句或 action 里已经出现的手上动作；没有时选这个人物此刻在这个地点本来会做的一件事，只用设定库里有的或场景里必然有的寻常物件，不添加会改变剧情的道具。' +
  'emotion 从这一镜的台词、动作和前后镜的走向判断：起点接上一镜的落点，落点落在这一镜的关键台词或动作之后。' +
  '没有人物的镜头 business 和 emotion 返回空字符串。每栏不超过 ' + expressionLimit + ' 字，写成一句完整的话。';

// 规则编号取自 stage-kits 的规则目录：交稿后 inspect_stage 按这些编号报问题。
const ruleList = (stage, ids) => (stage === 'gate' ? GATE_RULES : RULES[stage]).filter(([id]) => !ids || ids.includes(id)).map(([id, level, title]) => ({id, level, title}));
// 只列阻断项：建议项交稿后由检查结果带着修法给出，全列一遍只是把规范再抄一次。
const describeRules = (rules) => {
  const blocks = rules.filter((r) => r.level === 'block');
  return blocks.length ? '交稿后系统自动检查，以下是必须修正或写明依据的阻断项：' + blocks.map((r) => `${r.id} ${r.title}`).join('；') + '。其余是建议，随检查结果给出。' : '';
};

// 动作戏的做法：给了剧本或题材时按内容判断是否带打斗与特效提示词规则；未传上下文时只带核心准则。
const ACTION_RE = /武侠|动作|打斗|格斗|对决|厮杀|追逐|枪战|仙侠|玄幻|奇幻|特效|爆破|法术|异能|搏斗|剑|刀/;
const actionText = (texts, withPromptEffects = false) => {
  if (texts.length) {
    const base = actionNotes(...texts);
    return withPromptEffects && ACTION_RE.test(texts.join('\n')) ? base + '\n' + actionEffectsPromptGuide : base;
  }
  return actionCoreGuide.join('\n') + '（涉及打斗/追逐/特效时另加出招—接触—受力结果与对应节拍规则）';
};
const batchGuideText = '连场镜头：\n' + Object.entries(batchGuide).map(([k, v]) => `· ${k}：${v}`).join('\n');

const EXAMPLES = {
  director: {
    analysis_rationale: '本片偏心理悬疑与空间压迫感，人物对话克制但依靠屋内视线与阴影拉锯推进，适合采用 16:9 横屏电影制式，利用走廊与客厅的纵深把冷色窗光与暖色台灯切割出心理边界。',
    format: {
      mode: 'landscape_cinema', aspect_ratio: '16:9', target_runtime: '35-45秒',
      avg_shot_duration: '2-4秒', cutting_rhythm: '台词落点即切到听者；动作在出手和结果上各给一镜；摊牌处正反打快切，结尾停在结果上'
    },
    cinematography: {
      framing_philosophy: '人物立于左右三分线，面朝大面积视线留白；善用门框与鞋柜作前景虚化遮挡，避免平铺居中。',
      lens_strategy: '空间交代与对峙用 28mm 广角保持距离感；试探与眼神压迫用 50-85mm 压缩背景；拿信封与钥匙停手动作切 85mm 特写。',
      camera_discipline: '对峙与潜伏优先三脚架固定机位让人物入画破框；仅在心理逼近时配合一次短促推近，禁止无动机晃动与反复同向推拉。',
      axis_and_blocking: '严守茶几 180 度关系轴线：林夏始终居左面向右，周衡始终居右面向左，避免正反打视线跳向。',
      forbidden_moves: ['禁止无叙事动机的缓慢推进', '禁止双人对话全片居中平拍', '禁止用8K大片感等空泛质量词']
    },
    lighting_and_color: {
      lighting_style: '单侧硬光为主：左墙窄窗冷月光与右下暖色台灯形成 4:1 冷暖反差，人物暗部保留轮廓纹理，不追求高平亮柔光。',
      color_palette: '冷青灰夜色阴影 × 琥珀暖黄桌面高光；衣着低饱和灰绿中性色',
      contrast_and_grain: '中高反差，亮部不溢白、暗部看得见墙面剥落与织物褶皱，轻微胶片暗角。',
      light_arc: [
        { stage: '推门撞见', key_light: '左墙窄窗冷青侧光主导，门缝冷光割亮林夏半张脸', mood: '警觉冷峻' },
        { stage: '对峙摊牌', key_light: '右下暖黄台灯照亮茶几信封与周衡手部，与窗光对冲', mood: '暗流涌动' },
      ]
    },
    sound_and_pacing: {
      dialogue_style: '台词短促，说完即切到听者的反应；只有改变局面的那一句后面留半秒。',
      bgm_and_sfx: '优先保留门锁、脚步与纸张摩擦实音，摊牌前压低配乐只留环境底噪。'
    },
    character_direction: [
      {
        name: '林夏',
        stance: 'protagonist',
        role_arc: '前期戒备审视 → 看见信封后情绪破防但仍克制收拢',
        inner_driver: '嘴硬撑住尊严，害怕再次被家人抛下',
        visual_bias: {
          framing_and_angle: '平视中近景，站画面左侧三分线面向右侧大面积留白，受压迫时退至门框前景形成遮挡',
          lighting_ratio: '左墙窄窗冷青侧光照亮眼神高光，半边脸留冷灰阴影',
          blocking_habit: '进门先停在鞋柜旁保持退路，身体侧转 45 度不直接面对沙发'
        },
        psych_action_map: [
          { state: '突然警觉/僵住', visible_cues: '把钥匙往鞋柜放下的手悬在半空一顿，指尖收紧捏住钥匙齿' },
          { state: '压抑委屈不肯示弱', visible_cues: '左手拇指摩挲袖口边缘，吞咽一口气后才抬眼直视对方' }
        ],
        signature_business: ['把钥匙轻放又摸一下确认位置', '指腹摩挲左手袖口布料', '下意识把包带往肩头拉紧'],
        forbidden_acting: ['禁止崩溃嚎哭式张嘴大喊', '禁止两手叉腰站桩说教']
      },
      {
        name: '周衡',
        stance: 'anti_hero',
        role_arc: '表面松弛沉默的退让者 → 实则握着关键秘密掌控节奏',
        inner_driver: '愧疚与护妹交织，用沉默拖延摊牌时刻',
        visual_bias: {
          framing_and_angle: '中近景微俯带前景茶几边缘压低重心，摊牌关键句切至近景压缩背景空间',
          lighting_ratio: '右下暖黄台灯照亮按在信封上的手部与半边下颌，眉眼上部隐在阴影里',
          blocking_habit: '稳坐沙发中段不轻易起身，用推信封这一小动作替代大步逼近'
        },
        psych_action_map: [
          { state: '藏着愧疚却克制解释', visible_cues: '目光先落在茶几信封上，再抬眼不避开视线' },
          { state: '递出底牌/摊牌', visible_cues: '右手食指与中指稳稳把牛皮纸信封顺桌面推前五厘米后撤回膝上' }
        ],
        signature_business: ['右手按住茶几边缘或信封角落', '抬眼前先用指背擦一下眉骨旁旧疤', '说话前先把左手搭回膝头'],
        forbidden_acting: ['禁止反派式冷笑歪嘴', '禁止大幅度挥手说教']
      }
    ],
    model_plan: {
      recommended_image_model: '当前路由出图模型（支持 16:9 横屏场景与 9:16 角色定妆）',
      recommended_video_model: '当前路由视频模型（确认支持 16:9 横屏，单段 4-10 秒）',
      compatibility_notes: '已核对当前路由能力支持 16:9；若切换 21:9 需先确认视频模型枚举支持。'
    }
  },
  outline: {
    logline: '被裁员的林夏回到老房子，发现失联多年的哥哥一直住在那里。', hook: '深夜推门，沙发上坐着一个本该不在的人。', selling_points: ['重逢与误会', '一封没拆的信'],
    characters: [{name: '林夏', role: '女主', description: '女，27 岁，刚被裁员，嘴硬心软'}, {name: '周衡', role: '男主', description: '男，32 岁，林夏的哥哥，失联五年'}],
    episodes: [{no: 1, title: '深夜来客', summary: '林夏回老房子，撞见哥哥周衡；两人争执，信封掉在地上。', cliffhanger: '信封上写着林夏的名字，落款是母亲。'}],
  },
  assets: [
    {type: 'style', name: '整体画风', description: '竖屏 9:16 真人写实：光来自场景里看得见的光源，饱和度中等偏低，肤色自然，皮肤保留纹理。'},
    {type: 'character', name: '林夏', appearance: '女，27 岁，鹅蛋脸，左眉尾一颗小痣，齐肩深栗色短发；穿灰色针织衫、黑色直筒裤。', costume: '灰色针织衫，黑色直筒裤，白帆布鞋',
      personality: '嘴硬心软', voice: '女声，中低音，语速偏快', catchphrase: ''},
    {type: 'character', name: '周衡', description: '外貌：男，32 岁，方脸，浓眉，右颧骨一道浅疤，寸头；穿旧军绿夹克。\n锁定词：军绿夹克，深色牛仔裤，黑短靴\n性格：寡言\n音色：男声，低沉缓慢\n口头禅：'},
    {type: 'scene', name: '客厅', description: '老小区客厅：唯一的光来自左墙的窄窗和茶几上的台灯；米色旧沙发居中，茶几上搁着半杯凉茶，地板靠门一侧磨得发白。'},
    {type: 'prop', name: '信封·未拆', description: '牛皮纸信封，封口完好，正面手写“林夏收”。'},
  ],
  episode: {title: '深夜来客', script: '【场景1】客厅 · 夜 · 内\n△林夏推门进来，把钥匙放在鞋柜上，抬眼看见沙发上的周衡。\n林夏：你怎么还在这里？\n周衡：我等你。\n△周衡把一个信封推到茶几边上。',
    summary: '林夏深夜回家撞见失联的哥哥周衡，周衡拿出一个信封。'},
  story_state: {
    characters: [{name: '林夏', goal: '弄清哥哥为什么回来', knows: ['周衡在老房子里'], unaware: ['信是母亲写的']}, {name: '周衡', goal: '把信交给林夏', knows: ['信是母亲写的'], unaware: []}],
    beats: [{trigger: '林夏推门撞见周衡', choice: '林夏质问他为什么还在', consequence: '周衡把信封推到茶几边上'}], open_threads: ['信里写了什么'],
  },
  blocking: {scenes: [{scene: '客厅', layout: '门在画面左侧，沙发居中背靠右墙，茶几在沙发前；林夏在门口，周衡坐在沙发中间，两人隔着茶几相对。',
    characters: [
      {name: '林夏', start: '站在门口，右手拿着钥匙', facing: '面朝沙发', support: '双脚站在门口地垫上', hands: '右手拿钥匙，左手空着', changes: '放下钥匙后右手空出；全程站着'},
      {name: '周衡', start: '坐在沙发中间', facing: '面朝门口', support: '坐在沙发上，双脚踩地', hands: '右手按着茶几上的信封，左手搭在膝上', changes: '说完“我等你”后把信封推到茶几边上；全程坐着'},
    ], props: '信封·未拆在茶几中间，钥匙在鞋柜上', beats: ['林夏放下钥匙，看见周衡', '周衡把信封推到茶几边上'], coverage: '镜1中景交代两人隔着茶几；镜2近景给信封和周衡的手'}]},
  storyboard: {shots: [{seq: 1, duration: 6, scene: '客厅', characters: ['林夏', '周衡'], prop_refs: ['信封·未拆'], framing: '中景', camera: '固定',
    action: '林夏推门进来，把钥匙放在鞋柜上，抬眼看见沙发上的周衡；周衡抬头看她。', source_excerpt: '△林夏推门进来，把钥匙放在鞋柜上，抬眼看见沙发上的周衡。\n林夏：你怎么还在这里？',
    story_evidence: '林夏放钥匙的手停住', light: '左墙窄窗的冷光照亮林夏的左脸，台灯从右下照着周衡', camera_reason: '固定机位，由林夏停住的手承担变化',
    business: '林夏右手把钥匙放到鞋柜上', emotion: '低头放钥匙→抬眼直视周衡', speaker: '林夏', line: '你怎么还在这里？', speech_mode: 'onscreen',
    image_prompt: '中景，门在画面左侧，林夏站在门口，右手拿着钥匙伸向鞋柜；周衡坐在画面右侧的米色沙发中间，双手搭在膝上，台灯在他右下方亮着，茶几上放着一个牛皮纸信封。',
    first_frame_source: 'independent', first_frame_reason: '本集第一镜', code_template: '', reuse_of: 0, video_prompt: ''}]},
  shot_prompt: {prompts: [{seq: 1,
    video_prompt: '林夏站在门口的地垫上，右手把钥匙放到鞋柜上，手停在半空，抬眼看向沙发。周衡坐在沙发中间，双脚踩地，抬头看着她。只有林夏开口说话。两人位置不变，最后是林夏直视周衡。',
    first_frame: '中景，门在画面左侧，林夏站在门口地垫上，右手拿着钥匙伸向鞋柜；周衡坐在画面右侧的米色沙发中间，双手搭在膝上，台灯在他右下方亮着。',
    end_state: '林夏站在门口，右手空着；周衡坐在沙发中间，双手搭在膝上', no_face: false}]},
  shot_expression: {shots: [{seq: 1, light: '左墙窄窗的冷光照亮林夏的左脸', camera_reason: '固定机位，由林夏停住的手承担变化', business: '林夏右手把钥匙放到鞋柜上', emotion: '低头放钥匙→抬眼直视周衡'}]},
};

export const DIRECTOR_STANCE_LABELS = {
  protagonist: '正派核心',
  antagonist: '反派施压者',
  anti_hero: '灰色反英雄',
  ally: '同盟',
  foil: '对照组',
  catalyst: '关键触发者',
};

export function formatCharacterDirections(characterDirection = []) {
  if (!Array.isArray(characterDirection) || !characterDirection.length) return [];
  return characterDirection.filter(c => c && c.name).map(c => {
    const label = DIRECTOR_STANCE_LABELS[c.stance] ?? c.stance ?? '';
    const bias = c.visual_bias || {};
    const parts = [
      `${c.name}（${label}${c.role_arc ? `｜${c.role_arc}` : ''}）`,
      bias.framing_and_angle && `机位=${bias.framing_and_angle}`,
      bias.lighting_ratio && `光比=${bias.lighting_ratio}`,
      bias.blocking_habit && `站位=${bias.blocking_habit}`,
      Array.isArray(c.psych_action_map) && c.psych_action_map.length && `心理动作=${c.psych_action_map.map(p => `${p.state}→${p.visible_cues}`).join('；')}`,
      Array.isArray(c.signature_business) && c.signature_business.length && `标志动作=[${c.signature_business.join(' / ')}]`,
      Array.isArray(c.forbidden_acting) && c.forbidden_acting.length && `禁演=[${c.forbidden_acting.join('、')}]`,
    ].filter(Boolean);
    return '  · ' + parts.join('；');
  });
}

export function directorTreatmentBrief(director) {
  if (!director || typeof director !== 'object') return '';
  const fmt = director.format || {};
  const cine = director.cinematography || {};
  const lc = director.lighting_and_color || {};
  const sound = director.sound_and_pacing || {};
  const lines = ['【导演总纲（已生效，后续设定/分镜/提示词必须严格对齐；禁止使用与画幅冲突的词）】'];
  const fmtParts = [
    fmt.mode && `制式=${fmt.mode}`,
    fmt.aspect_ratio && `画幅=${fmt.aspect_ratio}`,
    fmt.target_runtime && `片长=${fmt.target_runtime}`,
    fmt.avg_shot_duration && `平均镜长=${fmt.avg_shot_duration}`,
    fmt.cutting_rhythm && `剪辑节奏=${fmt.cutting_rhythm}`,
  ].filter(Boolean);
  if (fmtParts.length) lines.push('- 制式与节奏：' + fmtParts.join('｜'));
  const cineParts = [
    cine.framing_philosophy && `构图=${cine.framing_philosophy}`,
    cine.lens_strategy && `焦段=${cine.lens_strategy}`,
    cine.camera_discipline && `运镜=${cine.camera_discipline}`,
    cine.axis_and_blocking && `轴线=${cine.axis_and_blocking}`,
  ].filter(Boolean);
  if (cineParts.length) lines.push('- 摄影与调度：' + cineParts.join('；'));
  if (Array.isArray(cine.forbidden_moves) && cine.forbidden_moves.length) {
    lines.push('- 导演禁止项：' + cine.forbidden_moves.join('、'));
  }
  const lcParts = [
    lc.lighting_style && `用光=${lc.lighting_style}`,
    lc.color_palette && `色调=${lc.color_palette}`,
    lc.contrast_and_grain && `影调质感=${lc.contrast_and_grain}`,
    lc.color_grade_preset && lc.color_grade_preset !== 'none' && `后期调色=${lc.color_grade_preset}`,
    Number(lc.grain_strength) > 0 && `颗粒=${lc.grain_strength}`,
    lc.vignette && '暗角=开启',
  ].filter(Boolean);
  if (lcParts.length) lines.push('- 光影与色彩：' + lcParts.join('；'));
  if (Array.isArray(lc.light_arc) && lc.light_arc.length) {
    lines.push('- 光影弧线：' + lc.light_arc.map(s => `${s.stage}:${s.key_light}${s.mood ? `(${s.mood})` : ''}`).join(' → '));
  }
  const soundParts = [sound.dialogue_style && `对白=${sound.dialogue_style}`, sound.bgm_and_sfx && `声音=${sound.bgm_and_sfx}`].filter(Boolean);
  if (soundParts.length) lines.push('- 声音节奏：' + soundParts.join('；'));
  const charLines = formatCharacterDirections(director.character_direction);
  if (charLines.length) {
    lines.push('- 角色导演定位与动作菜单（只按 visible_cues 与 signature_business 拍出动作，禁止把心理动机名词直接写进生图提示词）：');
    lines.push(...charLines);
  }
  return lines.join('\n');
}

// context 可选：{project:{name,genre,premise,episode_count}, episodeNo, text, director, storyContext}。给了就把创作简报、导演总纲和动作做法写进去。
const GUIDES = {
  director: (texts, brief) => ({
    title: '导演设定（制式决策、视听语言与角色表演总纲）',
    instructions: [
      '你是本片的电影/短剧总导演与摄影指导（DP）。请先分析题材、原稿/剧本、主要人物与当前可用模型路由，再输出一份全局可执行、机器可校验的导演视听策划书。',
      '【制式与画幅决策矩阵】先做明确判断，不默认照搬单一模板：\n' +
      '· 若核心是强台词反转、爽点密集、近景贴脸压迫与移动端碎片浏览，优先 vertical_short_drama（9:16）；\n' +
      '· 若核心是枪战/武侠对峙、心理悬疑、多人站位张力、环境压迫或作者明确要横屏电影感，优先 landscape_cinema（16:9 或 21:9 宽银幕）；\n' +
      '· 若偏连续剧叙事与对话戏剧，用 landscape_drama（16:9）；\n' +
      '· 若为二维/三维风格化动画，用 animation_film；社媒短片可选 square_social（1:1）。',
      '【片长与节奏】制式只决定画幅和构图，不决定快慢。format.target_runtime 照创作简报里的片长填，不自拟，也不参考示例里的数字；简报写“按原稿篇幅估算”的，就是原稿该有的长度。' +
      '平均镜长按片长和内容密度定：一分钟以内取 2–4 秒，一到三分钟取 3–6 秒，作者明确要长镜头或慢节奏时才更长。cutting_rhythm 写清哪里快切、哪里停一下，停顿只留给改变局面的那一刻。',
      '【角色定位与心理动作化（character_direction）】若当前已读到大纲或剧本（见 storyContext），务必为每位主要角色生成导演表演方案：\n' +
      '· 明确叙事定位 stance（protagonist 正派核心 / antagonist 反派施压者 / anti_hero 灰色反英雄 / ally 同盟 / foil 对照组 / catalyst 触发者）与反转弧 role_arc；\n' +
      '· 为正反派做出明显的视听区分（visual_bias）：谁用低仰角贴近压迫、半脸硬光阴影；谁用平视留白、冷静侧逆光；谁占出入口控制轴线；\n' +
      '· 写清 psych_action_map 与 signature_business：把“慌张/狠毒/动摇”翻译成具体手部物件动作、支点停顿、视线先后与随身小动作（供下游分镜 business 轮换选用，杜绝全剧只会站桩皱眉）；\n' +
      '· psych_action_map 要盖住这个角色在本集每个转折点的状态，不出手、只在旁边的时刻也要写（亲人遇袭、亲人受伤、被逼到绝境时他怎么反应）：分镜里配角的反应从这里取，这里没写，写分镜的人就会给所有人套同一种受惊反应；\n' +
      '· 在 forbidden_acting 禁止脸谱化套路（如反派歪嘴咆哮、正派无脑挥拳），让角色有层次和辨识度。',
      '【模型能力核对】在确定 9:16 / 16:9 / 21:9 前，必须先对照 get_routing 查到的当前出图与出片模型能力（支持的 imgRatio / videoRatio 与最长片段秒数）。若 21:9 不被当前视频模型支持，优先在 model_plan 说明并降级建议 16:9，或指明需切换的模型。',
      '【具象可执行】cinematography 与 lighting_and_color 禁止写“电影感、大片感、绝美、8K”等空泛词；必须写清主体居左还是居右、几分线、主光从左窗还是右侧夕阳打来、暗部保留到什么程度、哪些运镜明确禁用（forbidden_moves）。',
      '【张力曲线与分幕 Color Script】务必补充 tension_profile（选定节拍原型、高潮落点与 Murch 选片权重），并在 lighting_and_color.light_arc 为各幕段标明 tension_range、key_to_fill 光比（如 2:1 铺垫 → 8:1 危机对峙 → 4:1 余韵）、color_grade_override 分幕调色预设与 palette_hex 代表色，让 Bruce Block 视觉强度与 Pixar 色彩脚本随戏剧张力演进。',
      '【视觉策划说明】analysis_rationale 必须用 2–4 句通俗说明为什么本片选这个制式、光影拍法以及各主要角色的反差定位逻辑，方便作者在聊天卡上一眼判断并采纳或打回修改。',
      brief,
    ],
    rules: ruleList('director'),
  }),
  outline: (texts, brief) => ({
    title: '分集大纲',
    instructions: [
      '你是短片的策划。依据创作简报决定时长、对白、节奏与结尾。',
      '给出能直接进入编剧环节的分集大纲：一句话故事、开场钩子、卖点、主要人物，以及每一集的标题、剧情梗概和结尾落点，cliffhanger 也可写收束。',
      '集数必须与要求完全一致，no 从 1 开始连续编号（可省略，平台按顺序重排）。',
      '这部剧会用 AI 逐个镜头生成画面，请按做得出来的规模来策划：连续剧默认主要人物控制在 3–5 个，短片按片长安排必要人物，每个人物的简介里写明性别和大致年龄；',
      '【短剧戏剧张力】无定稿原稿的原创开发剧必须具备高密度叙事：开场前 3 秒直接抛出冲突爆发、异常证物、尊严/生死危机或身份反差（禁止慢热背景铺垫）；单集每 12–18 秒设计一次信息揭露、局势反转或底牌亮明；结尾卡在强抉择或悬念瞬间。',
      '故事优先集中在可复用地点；每一集只讲一个核心事件；不依赖大场面、群戏混战和复杂特效来推进剧情。',
      actionText(texts), brief,
    ],
    rules: [],
  }),
  assets: (texts) => {
    const isLive = !texts.length || liveAction(texts.join('\n'));
    return {
      title: '设定库（画风、角色、场景、道具状态）',
      instructions: [
        continuityGuide.filter(line => /^(?:设定：|角色按剧情阶段|反复出现的主场景)/.test(line)).join('\n'),
        '你是短剧的美术设定师。根据大纲建立设定库，供后续图像和视频生成反复引用以保持一致。' + characterDesignGuide,
        '交一整套设定库：一条画风（type=style）、每个角色一条（type=character）、每个场景一条（type=scene）、反复入镜或承担转折的道具每个可见状态一条（type=prop）。名称不能重复。',
        '角色的外貌必须以性别和年龄开头（例如"女，27 岁，……"），再具体到年龄、发型、服装、体态等可以画出来的细节；不同阶段换了造型的，写成"第 N 集起换……"，平台出图时会按集数只取当时穿的那一套；音色描述要能用于挑选配音。',
        '角色可以直接写 description，也可以分项写 appearance、costume、personality、voice、catchphrase，平台拼成“外貌：…\\n锁定词：…\\n性格：…\\n音色：…\\n口头禅：…”。',
        'costume 是这个角色的"造型锁定词"：一句 30 字以内的固定短语，只写衣服的颜色和款式、鞋和一两件固定的配饰（例如"灰青交领布袍，素木簪，黑布履"），不写长相、表情和动作；平台会把它原样写进这个角色出场的每一条出图和出片提示词，用来防止衣服前后不一致；换过造型的，每套一句，写成"第 1–3 集：……；第 4 集起：……"，与外貌里的阶段对应。',
        '角色有了定妆照以后，文字要跟着图走：打开定妆照，把 appearance 和 costume 改成图上看得见的样子，再把 look_from 填成这张定妆照的编号（save_content 传 name 和 patch 只改这一条）。文字和图不一致时以图为准，想换造型就重做定妆照；不要用“以参考图为准”代替核对，没核对过的角色出片前会收到 P14 提示。',
        '外貌只写长期不变的样子，只在某一场戏里才有的状态（受伤、衣服破损）不要写；每个角色给一两个一眼能认出的标志性特征（脸、眉眼、发型发色、痣或疤），写在穿戴前面，换装必须有剧情依据。',
        '道具只列反复入镜或承担转折的道具，每个可见状态单独命名（如信封·未拆、信封·已拆），描述保持共同材质与特征。场景要覆盖大纲里出现的每一个地点；每个场景写清空间布局、主要陈设各在什么位置（用前后左右和中央，不用东南西北）、光线和色调，不要写人物。',
        '画风用一段话锁定整体视觉风格（按项目目标画幅构图）：写实还是动漫、主色调、光线、质感、服装和器物的总体样式；只写视觉，不要写剧情、道具的来历和世界观规则。',
        isLive
          ? '【真人写实要点】画风、场景和外貌里禁用“电影感、大片感、8K、超高清、极致细节、高级感、完美、精致、唯美、磨皮、光滑的皮肤”（A08/P05 拦截）。改写看得见的选择：style 写一次饱和度中等偏低、肤色自然、亮不发白暗可见轮廓、皮肤保留纹理、衣料有织纹褶皱与细微颗粒；每个场景 description 写明主光来源（天光/灯光分别交代）、两三件用到一半的东西、一处说得出来历的磨损和一句现场底噪；appearance 写一两处轻微不对称特征与头发衣物日常状态，有定妆照时只写图上可见长相。非写实（动画/漫画）按其媒介写质感，不套用本条。'
          : '【非写实媒介】按当前动画/漫画/二维媒介写明线条、色块或材质风格，不套用真人写实规则。',
        sceneViewRule,
      ],
      rules: ruleList('assets'),
    };
  },
  episode: (texts, brief) => ({
    title: '分集剧本',
    instructions: [
      '你是短片的编剧。写出这一集可直接拍摄的剧本，按创作简报安排时长与对白。',
      '【篇幅】有用户原稿时，原稿写到的事、台词和先后顺序照原样保留，只补拍摄必需的内容：谁在哪、动作的主语、看得见的结果。不新增原稿没有的动作、停顿、反应和环境描写；“缓缓、慢慢、停顿半拍、步步”这类放慢节奏的词，原稿写了才用。篇幅估时差异（S10）供参考，明确片长按作者要求执行。',
      '格式：用【场景N】地点 · 时间 · 内/外 作为场景标题，△ 开头写动作和画面，"角色名：台词"写对白。',
      '每场写清触发事件、人物的选择与可见后果，结尾按本集功能留悬念或收束。用户提供定稿时保留指定对白、动机与结局，原稿逐字保留。人物言行必须符合设定库。',
      '场景标题里的地点、说话人的名字，必须与设定库里的名称完全一致；不要出现设定库里没有的有台词的人物（旁白、画外音除外）。',
      '原创对白简短口语化，有意沉默的场景用动作推进，场数与对白量服从片长。' + directingGuide.performance,
      '【剧本医生自检（原创开发模式）】交稿前逐行抽水：①前 3 行是否直接切入危机/反常物件/正面对峙（对应 S11）；②删掉“我很愤怒/我绝望了/我要报复你”等情绪说明书台词，改用潜台词、威胁、反问与带物件的动作施压（对应 S12）；③竖屏短剧单句台词优先 ≤15 字，短、狠、脆，禁止连续超过 15 秒的解释误会或站桩说教。有定稿原稿时仍以原稿逐字为准。',
      '剧本会被拆成几秒一个的镜头交给视频模型生成：动作行只写看得见的画面，不写心理活动；一场戏里有台词的人物不超过三个；',
      '人物的姿态变化（站起、跪下、倒地）要明确写出来；避免多人打斗、精细的手部操作和需要看清的文字，用特写、反应和声音来表达。',
      'summary 用两三句话概括本集实际发生的事，供下一集衔接。可以同时交 narrative_state（剧情状态表，写法见 story_state 的指南）。',
      actionText(texts), brief,
    ],
    rules: ruleList('script'),
  }),
  story_state: () => ({
    title: '剧情状态表',
    instructions: [
      '记录本集结束时每个人物的目标 goal、已知事实 knows、尚不知道的事实 unaware；beats 逐项写明触发 trigger、选择 choice 与可见后果 consequence；open_threads 列未解决的线索。',
      '只从剧本提取，不补写剧本没有的事实；知情必须有获知途径。同一事实不能同时出现在一个人的 knows 和 unaware 里；人物用设定库里的名字，每人一条。',
      '下一集的编剧、提示词导演会读到已确认的状态表：有人被瞒着、认不出对方或还没拿到证据时，按这里核对他到哪一步知道了什么。',
      '【McKee 价值翻转与希区柯克信息差】可为每个 beat 补充 opening_value / closing_value / turning_point / tension（1–10），确保每场戏都有价值极性变化（避免无变化的 Non-Event 废场）；若有“观众知道而主角不知道”的悬念事实（桌下炸弹），写入 audience_knows，下游分镜将自动校验悬念特写与反应镜。',
    ],
    rules: [],
  }),
  blocking: () => ({
    title: '全场统筹（场面调度）',
    instructions: [
      '剧本没有写清人物的朝向或站位、而它会改变观众看到什么时（面朝悬崖还是面朝来人、谁站在谁前面），不要替作者定：把两种摆法各用一句话写出来，请作者选了再写进统筹。',
      '你是短剧的场面调度，同时负责全场统筹和场记。读完整集剧本，按剧本里场景出现的先后，为每一场戏写一份统筹；后面拆分镜、写提示词、审核和验片都照它核对，所以要把单个镜头看不到的全场信息记全。',
      'scene 必须是设定库里的场景名称；同一个场景在剧本里出现几次就写几条，或用 fromSeq、throughSeq 指明管哪一段镜头。',
      'layout 写这场戏的空间布局：场景里有哪几个区域（只用该场景设定里有的东西），每个人物各在哪个区域、朝向哪里、彼此的相对位置。',
      'characters 里这场戏在场的每个人一条，不入画、没有台词的也要写：start 写这场戏开始时的姿态、位置、服装和身上的状态（站、跪、趴、躺、坐必须明确，是否被捆绑、手里有什么）；',
      'facing 写身体朝向，用场景里的固定地标来说（例如"头和胸朝崖外，腰腿朝平台内"），不用画面左右，因为换机位后画面左右会变而身体朝向不变；',
      'support 写身体靠什么支撑（胸腹贴着岩面、双脚悬空只靠被抓住的手腕）；hands 写左手和右手各占着什么，空着也写明；',
      'changes 按时间顺序写这场戏里姿态、位置、朝向、支撑和双手的每一次变化，以及是什么事情引起的，没有变化就写"全程不变"。',
      'beats 按先后列出这场戏里改变局面的事，一条一件，写明做完之后谁的状态变了，剧本没写的事不要添。',
      '人物之间隔多远用“几步”“一臂”写明；每个人此刻知道什么、想做什么写进 start 或 changes，后面写反应镜头时从这里取。beats 按事件写，不写镜号：以后拆镜、并镜，只需要改 fromSeq、throughSeq 和 coverage。',
      'coverage 写整组镜头怎样让观众拼出全场：哪些信息各需要一个专门的镜头，哪些人只在局部镜头里出现、靠哪一镜交代他们在哪。',
      'props 写这场戏里会被拍到的关键道具和它们的位置。' + directingGuide.blocking,
      '记录人物实际所在位置和初始取景范围的区别，标明哪一步才让观众看到关键人物或证物。每次姿态变化保留造成它的动作、受力和支撑关系。',
      '【角色定位联动】若导演总纲已给角色定位（character_direction），按正反派站位习惯（blocking_habit，如谁控出入口、谁背光挡路）排空间强弱，并从对应心理动作（psych_action_map / signature_business）挑出 hands 与 changes 的具体动作。',
      scenePlanGuide,
    ],
    rules: ruleList('storyboard', ['B24', 'B25']),
  }),
  // 分镜与视频提示词的规范正文在 storyboard-guide.js：通用原则每次都给，其余按本集内容加载。
  storyboard: (texts, brief) => ({
    title: '分镜',
    instructions: [
      ...storyboardInstructions(texts),
      '【节拍】舞蹈写明 BPM、拍数和连续动作时间。逐条修订并复检分镜警告，误报记录具体依据，保留指定片长。',
      '【视听张力字段】关键镜可填 tension(1-10)、dramatic_role(hook/setup/escalation/reaction/turning_point/climax/aftermath/cliffhanger)、playable_verb(可演及物动词，忌抽象结果词)、composition_grammar(short_side_trap/negative_space_isolation/depth_power_triangle/mamet_insert)、eye_direction(off_left/off_right 须下镜兑现 POV)；关键道具先埋后收(T07)，高潮前可用 dramatic_silence: true 留静默。',
      brief,
    ],
    rules: ruleList('storyboard'),
  }),
  shot_prompt: (texts, brief) => ({
    title: '视频提示词（每个生成段的画面描述）',
    instructions: [...shotPromptInstructions(texts), brief],
    rules: [...ruleList('prompt'), ...ruleList('storyboard', ['B14', 'B30']), ...ruleList('gate')],
  }),
  shot_expression: (texts, brief) => ({
    title: '表现力四栏（光线、运镜动机、手上的事、情绪起落）',
    instructions: [
      '你是短剧的分镜导演。分镜已经定稿，只为要写的镜头补写四个表现力栏目，让画面有光的方向、镜头运动有理由、人物手上有事、情绪有变化；其他字段一个字不动。',
      expressionGuide, expressionRules,
      '若导演总纲已给出角色定位与动作菜单（character_direction），请按对应角色的 visual_bias、psych_action_map 与 signature_business 轮换选用，确保正反派光位、机位和手部习惯形成反差，避免连镜动作雷同。',
      '已经填好的栏目除非要求重写，否则不交；只交要写的栏目。每条用 seq 或 shotId 指明镜头，只能包含 light、camera_reason、business、emotion 四栏。',
      brief,
    ],
    rules: ruleList('storyboard', ['B22']),
  }),
};

// 这几个环节的规范里有按剧情加载的专题（接触、打斗、特效）。
const TOPIC_KINDS = new Set(['storyboard', 'shot_prompt']);

export const MANUAL_FOR_KIND = {
  outline: 'guide-script',
  episode: 'guide-script',
  story_state: 'guide-script',
  director: 'guide-director',
  assets: 'guide-director',
  blocking: 'guide-director',
  storyboard: 'guide-storyboard',
  shot_prompt: 'guide-storyboard',
  shot_expression: 'guide-storyboard'
};

export function writingGuide(kind, context = {}) {
  const make = GUIDES[kind];
  if (!make) throw invalid('kind 可选 ' + KINDS.join('、'));
  const {project, episodeNo, text, director, storyContext, mode} = context;
  const texts = [project?.genre, project?.premise, text].filter(Boolean);
  const brief = project ? '创作简报：\n' + briefText(project, episodeNo ?? null) : '先读服务层给的创作简报（片长、对白、结尾）；作者指定的要求优先。';
  const treatment = ['assets', 'episode', 'blocking', 'storyboard', 'shot_prompt', 'shot_expression'].includes(kind) ? directorTreatmentBrief(director) : '';
  // storyContext is already returned as a structured object; avoid duplicating its JSON inside instructions.
  const storyNote = kind === 'director' && storyContext ? '已有故事与剧本参考见 storyContext，据此建立 character_direction 角色定位与心理动作库。' : '';
  // 分离跨项目不变的基线静态规范（与构建期导出的 manual/guide-* 一一对应）和随本集剧情/媒介触发的情境规则。
  const baseStatic = make([], '');
  const baseStaticBody = baseStatic.instructions.filter(Boolean);
  const fullStatic = texts.length ? make(texts, '') : baseStatic;
  const staticBody = fullStatic.instructions.filter(Boolean);
  const baseSet = new Set(baseStaticBody);
  // 命中的专题按编号单列。静态手册在没有剧情时已带全部专题，只拿“手册里没有的段落”算增量，
  // 会让改稿后新命中的专题既进不了摘要、也到不了增量回包。
  const topics = TOPIC_KINDS.has(kind) ? storyboardTopics(texts) : [];
  const topicText = new Set(topics.map(t => t.text));
  // 专业创作建议跟专题走同一条通道：命中的条目计入摘要，改意图或撤回后清单整份替换。
  // 只读作者明确说过的要求；最多突出一条，其余只列编号。
  const adviceStage = TOPIC_KINDS.has(kind) || kind === 'episode';
  const craft = adviceStage && (texts.length || context.craft?.shots?.length) ? selectCraftAdvice({
    ...context.craft, stage: kind, intentTexts: [project?.premise, ...(context.craft?.intentTexts ?? [])], script: text ?? '',
    shots: context.craft?.shots ?? [], hasMusic: context.craft?.hasMusic === true,
    paused: context.craft?.paused ?? [], enabled: context.craft?.enabled !== false
  }) : null;
  const situationalBlocks = texts.length || craft
    ? [...topics.map(t => t.text), ...staticBody.filter(line => !baseSet.has(line) && !topicText.has(line)),
       ...(craft ? [craftAdviceText(craft)] : [])] : [];
  const active = [
    ...topics.map(({ id, title, version }) => ({ id, title, version })),
    ...(craft ? craft.keys.map((key, i) => ({ id: key.split('@')[0], title: i ? craft.more[i - 1].title : craft.primary.title,
      version: key.split('@')[1], kind: 'advice' })) : [])
  ];
  const situationalTopics = (TOPIC_KINDS.has(kind) && texts.length) || (adviceStage && (context.craft || craft)) ? {
    replacesPrevious: true,
    active,
    ...(active.length ? {} : { note: '本集当前没有命中按剧情加载的专题。之前若收到过专题要点，现已不再适用。' })
  } : null;
  const rules = fullStatic.rules;
  const baseStaticInstructions = [...baseStaticBody, describeRules(baseStatic.rules)].filter(Boolean).join('\n');
  const staticGuideHash = createHash('sha256')
    .update(JSON.stringify({ kind, title: baseStatic.title, instructions: baseStaticInstructions, outputSchema: SCHEMAS[kind], example: EXAMPLES[kind] }))
    .digest('hex').slice(0, 12);
  const dynamicBlocks = [brief, treatment, storyNote].filter(Boolean);
  const dynamicHash = createHash('sha256')
    .update(JSON.stringify({ dynamicBlocks, situationalBlocks, storyContext: storyContext ?? null,
      ...(craft && { evidence: craft.primary.positions, revision: context.craft?.revision, prior: context.craft?.previousEpisodes?.map(e => e.revision) }),
      ...(situationalTopics && { topics: situationalTopics.active.map(t => t.id + '@' + t.version) }) }))
    .digest('hex').slice(0, 12);
  // Hash the actual brief, independently of the stage. Never infer that another
  // conversation or worker has seen it, and keep guideDigest projection-independent.
  const directorKey = treatment && createHash('sha256').update(treatment).digest('hex').slice(0, 24);
  const directorUnchanged = Boolean(directorKey && mode !== 'full' && context.knownDirectorKey === directorKey);
  const visibleBlocks = directorUnchanged ? [brief, storyNote].filter(Boolean) : dynamicBlocks;
  const isRepair = mode === 'repair';
  const body = isRepair
    ? (kind === 'shot_expression'
      ? [staticBody[0], expressionRules, ...staticBody.slice(3)].filter(Boolean)
      : [staticBody[0], ...(describeRules(rules) ? [describeRules(rules)] : [])].filter(Boolean))
    : staticBody;
  const instructions = [...body, ...(isRepair ? [] : [describeRules(rules)]), ...visibleBlocks].filter(Boolean).join('\n');
  // 静态不变字段排在前部，动态项目上下文排在后部，保持 Prompt Caching 前缀稳定。
  return {
    kind,
    title: fullStatic.title,
    manualRef: MANUAL_FOR_KIND[kind] ?? null,
    staticGuideHash,
    ...(isRepair ? { mode: 'repair' } : { outputSchema: SCHEMAS[kind], example: structuredClone(EXAMPLES[kind]) }),
    instructions,
    rules,
    contextHash: dynamicHash,
    guideDigest: `${staticGuideHash}:${dynamicHash}`,
    ...(directorKey && { directorKey }),
    ...(directorUnchanged && { directorUnchanged: true }),
    dynamicInstructions: visibleBlocks.join('\n'),
    ...(situationalBlocks.length ? { situationalInstructions: situationalBlocks.join('\n') } : {}),
    ...(situationalTopics && { situationalTopics }),
    ...(craft && { craftAdvice: { primary: craft.primary, ...(craft.more && { more: craft.more }) } }),
    ...(storyContext ? { storyContext } : {})
  };
}
