// 审核工具包的规则手册。平台审片模型、MCP 接入的 Agent 和网页审核都读这一份：
// 能测量的项目由服务器按固定阈值判定，需要看和听的项目用同一套判退条件，
// 审核方的能力只决定它能下哪些结论，不改变标准。
// 原先用 http.js 的 bad()；这里改为本地错误类，code 为 'INVALID'，由服务层换成 400。
import {invalid as bad} from './errors.js';
import {REVIEW_ITEMS} from './quality-guide.js';
import {isBatch} from './scene-batch.js';

export const REVIEW_KIT_VERSION = '2026-12-09.1';

// 改阈值只改这里，并同步上面的版本号。
export const THRESHOLDS = {
  blackShare: .5,          // 黑场占画面时长的比例，达到即阻断
  blackSeconds: .5,        // 单段黑场达到此长度提示
  freezeShare: .9,         // 静止占比达到即视为整段没有运动
  freezeSeconds: 1,        // 单段静止达到此长度提示
  minShortSide: 480,       // 画面短边像素
  minFps: 15,
  aspectTolerance: .03,
  shortBy: .5,             // 比分镜计划短多少秒提示
  blurMean: 8,             // 320 像素宽下的 blurdetect 均值，实拍清晰素材约 5—6.6
  flatTonalRange: 8,       // 图片 10%—90% 亮度跨度，低于此为纯色画面
  minFgBgLumaDelta: 4,     // 灰阶下主体中心与全画面的最小明暗分离度（配合低对比度时提示发灰）
  lowContrastTonal: 55,    // 灰阶亮度跨度低于此且分离度偏低时提示对比不足
  silentDb: -60,           // 平均响度低于此视为静音
  quietDialogueDb: -38,    // 对白镜平均响度低于此提示
  clipDb: -.1,             // 峰值高于此提示削波
  silenceShare: .9,
  silenceShareWarn: .45,   // 成片中静音片段累计达到该比例且含长静音时提示接缝断层风险
  denseFps: 8,             // 不能播放的审核方核验节奏所需的最低抽帧率
  transcriptAgreement: .6, // 服务器转写与分镜原句的最低吻合度
  maxFlashCutsPer3s: 4,    // 非连场单镜每 3 秒异常画面跳变上限（L1 高频闪烁拦截）
  maxLumaJump: 38,         // 相邻抽样帧亮度最大跳变（L1 频闪拦截）
  maxChromaDrift: 16,      // 镜内色度漂移上限（L1 偏色拦截）
};

const span = ([a, b]) => a.toFixed(2) + '—' + b.toFixed(2) + ' 秒';
const total = list => list.reduce((sum, [a, b]) => sum + Math.max(0, b - a), 0);
const ASPECTS = {'9:16': 9 / 16, '16:9': 16 / 9, '21:9': 21 / 9, '1:1': 1};

// 每条规则：applies 适用素材，level 为 block 时批准前须写明依据，check 返回具体读数或 null。
export const MACHINE_RULES = [
  {id: 'M01', item: 'visual', level: 'block', applies: ['asset', 'shot', 'final'], title: '素材可以解码并含有画面',
    check: r => r.video && r.video.width > 0 && r.video.framesAnalyzed > 0 ? null : '没有读到可用的画面'},
  {id: 'M02', item: 'visual', level: 'block', applies: ['shot', 'final'], title: '黑场不超过画面时长的一半',
    check: r => {
      const black = r.video?.blackIntervals || [];
      const share = total(black) / (r.video?.duration || Infinity);
      return share >= THRESHOLDS.blackShare ? '黑场占 ' + Math.round(share * 100) + '%：' + black.slice(0, 4).map(span).join('、') : null;
    }},
  {id: 'M03', item: 'visual', level: 'block', applies: ['asset'], title: '图片不是纯色画面',
    check: r => (r.video?.width ?? 0) >= 32 && (r.video?.height ?? 0) >= 32 && r.video?.tonalRange != null && r.video.tonalRange < THRESHOLDS.flatTonalRange ? '画面亮度跨度只有 ' + r.video.tonalRange + '，接近纯色' : null},
  {id: 'M04', item: 'action', level: 'block', applies: ['shot'], title: '人物动作镜有画面运动',
    check: (r, c) => {
      const frozen = r.video?.freezeIntervals || [];
      const share = total(frozen) / (r.video?.duration || Infinity);
      return c.expectsMotion && share >= THRESHOLDS.freezeShare ? '静止画面占 ' + Math.round(share * 100) + '%，分镜要求人物动作' : null;
    }},
  {id: 'M05', item: 'sound', level: 'block', applies: ['shot'], title: '对白镜有可听的音轨',
    check: (r, c) => !c.dialogue ? null : !r.audio ? '对白镜没有音轨'
      : r.audio.meanDb == null || r.audio.meanDb < THRESHOLDS.silentDb ? '对白镜音轨全程静音' : null},
  {id: 'M06', item: 'sound', level: 'block', applies: ['final'], title: '含对白的成片有可听的音轨',
    check: (r, c) => !c.dialogue ? null : !r.audio ? '成片没有音轨'
      : r.audio.meanDb == null || r.audio.meanDb < THRESHOLDS.silentDb ? '成片音轨全程静音' : null},
  {id: 'M10', item: 'visual', level: 'warn', applies: ['shot', 'final'], title: '黑场片段',
    check: r => {
      const black = (r.video?.blackIntervals || []).filter(([a, b]) => b - a >= THRESHOLDS.blackSeconds);
      return black.length && total(r.video.blackIntervals) / r.video.duration < THRESHOLDS.blackShare ? '黑场 ' + black.slice(0, 6).map(span).join('、') : null;
    }},
  {id: 'M11', item: 'pacing', level: 'warn', applies: ['shot', 'final'], title: '画面静止片段',
    check: (r, c) => {
      const frozen = (r.video?.freezeIntervals || []).filter(([a, b]) => b - a >= THRESHOLDS.freezeSeconds);
      const blocked = c.kind === 'shot' && c.expectsMotion && total(r.video?.freezeIntervals || []) / (r.video?.duration || Infinity) >= THRESHOLDS.freezeShare;
      return frozen.length && !blocked ? '画面静止 ' + frozen.slice(0, 6).map(span).join('、') : null;
    }},
  {id: 'M12', item: 'continuity', level: 'warn', applies: ['shot'], title: '单镜内的画面突变',
    check: (r,c) => !c.batch && r.video?.sceneChanges?.length ? '在 ' + r.video.sceneChanges.slice(0, 8).map(t => t.toFixed(2)).join('、') + ' 秒检出画面突变，核对是分镜安排的段内切点还是跳变' : null},
  {id: 'M13', item: 'visual', level: 'warn', applies: ['asset', 'shot', 'final'], title: '分辨率',
    check: r => r.video?.width && Math.min(r.video.width, r.video.height) < THRESHOLDS.minShortSide ? '画面 ' + r.video.width + '×' + r.video.height + '，短边低于 ' + THRESHOLDS.minShortSide : null},
  {id: 'M14', item: 'visual', level: 'warn', applies: ['shot', 'final'], title: '画幅',
    check: (r, c) => {
      const want = ASPECTS[c.aspect];
      if (!want || !r.video?.width) return null;
      const got = r.video.width / r.video.height;
      return Math.abs(got / want - 1) > THRESHOLDS.aspectTolerance ? '画面 ' + r.video.width + '×' + r.video.height + '，要求 ' + c.aspect : null;
    }},
  {id: 'M15', item: 'pacing', level: 'warn', applies: ['shot', 'final'], title: '帧率',
    check: r => r.video?.fps && r.video.fps < THRESHOLDS.minFps ? '帧率 ' + r.video.fps.toFixed(2) + '，低于 ' + THRESHOLDS.minFps : null},
  {id: 'M16', item: 'pacing', level: 'warn', applies: ['shot'], title: '时长与分镜计划',
    check: (r, c) => c.plannedSeconds && r.video?.duration && r.video.duration < c.plannedSeconds - THRESHOLDS.shortBy
      ? '实测 ' + r.video.duration.toFixed(2) + ' 秒，分镜计划 ' + c.plannedSeconds + ' 秒' : null},
  {id: 'M17', item: 'pacing', level: 'warn', applies: ['final'], title: '成片时长与指定片长',
    check: (r, c) => c.runtime && r.duration && (r.duration < c.runtime.min - .15 || r.duration > c.runtime.max + .15)
      ? '实测 ' + r.duration.toFixed(2) + ' 秒，指定片长 ' + c.runtime.label : null},
  {id: 'M18', item: 'visual', level: 'warn', applies: ['asset', 'shot', 'final'], title: '画面清晰度',
    check: r => r.video?.blur?.mean >= THRESHOLDS.blurMean ? '模糊度均值 ' + r.video.blur.mean + '（清晰素材约 5—6.6），放大核对是否失焦或糊脸' : null},
  {id: 'M19', item: 'sound', level: 'warn', applies: ['shot', 'final'], title: '音轨静音',
    check: (r, c) => {
      if (!r.audio || c.dialogue && (r.audio.meanDb == null || r.audio.meanDb < THRESHOLDS.silentDb)) return null;
      if (r.audio.meanDb == null || r.audio.meanDb < THRESHOLDS.silentDb) return '音轨全程静音';
      const quiet = (r.audio.silences || []).filter(([a, b]) => b - a >= 1);
      return c.dialogue && total(r.audio.silences || []) / (r.audio.duration || Infinity) >= THRESHOLDS.silenceShare ? '音轨 ' + quiet.slice(0, 4).map(span).join('、') + ' 无声，对白可能缺失' : null;
    }},
  {id: 'M20', item: 'sound', level: 'warn', applies: ['shot', 'final'], title: '响度',
    check: (r, c) => !r.audio || r.audio.meanDb == null || r.audio.meanDb < THRESHOLDS.silentDb ? null
      : r.audio.maxDb >= THRESHOLDS.clipDb ? '峰值 ' + r.audio.maxDb + ' dB，可能削波'
      : c.dialogue && r.audio.meanDb < THRESHOLDS.quietDialogueDb ? '平均响度 ' + r.audio.meanDb + ' dB，对白偏轻' : null},
  {id: 'M21', item: 'sound', level: 'warn', applies: ['shot'], title: '音轨比画面长',
    check: r => r.audio?.duration && r.video?.duration && r.audio.duration > r.video.duration + .3
      ? '音轨 ' + r.audio.duration.toFixed(2) + ' 秒，画面 ' + r.video.duration.toFixed(2) + ' 秒，合成时尾部对白会被截断或定帧' : null},
  {id: 'M22', item: 'sound', level: 'warn', applies: ['final'], title: '成片静音断层风险',
    check: (r, c) => {
      if (!r.audio || r.audio.meanDb == null || r.audio.meanDb < THRESHOLDS.silentDb || !r.audio.duration) return null;
      const share = total(r.audio.silences || []) / r.audio.duration;
      const quiet = (r.audio.silences || []).filter(([a, b]) => b - a >= 1);
      if (!quiet.length) return null;
      if (share >= THRESHOLDS.silenceShareWarn && !(c.dialogue && share >= THRESHOLDS.silenceShare)) {
        return '音轨静音占 ' + Math.round(share * 100) + '%（' + quiet.slice(0, 4).map(span).join('、') + '），核对配音与环境底噪衔接是否自然';
      }
      return null;
    }},
  {id: 'M23', item: 'visual', level: 'warn', applies: ['asset'], title: '灰阶明暗分离度偏低',
    check: r => {
      if ((r.video?.width ?? 0) < 32 || (r.video?.height ?? 0) < 32) return null;
      const delta = r.video?.fgBgLumaDelta, range = r.video?.tonalRange;
      if (delta == null || range == null) return null;
      if (delta < THRESHOLDS.minFgBgLumaDelta && range < THRESHOLDS.lowContrastTonal) {
        return `转灰阶后主体与背景明暗差仅 ${delta}（亮度跨度 ${range}），主体易与背景粘连发灰，建议增强主光与背光反差`;
      }
      return null;
    }},
  {id: 'M24', item: 'visual', level: 'block', applies: ['shot'], title: '单镜高频异常闪烁或撕裂',
    check: (r, c) => {
      if (c.batch) return null;
      const dur = Math.max(1, Number(r.video?.duration) || 3);
      const cuts = r.video?.sceneChanges?.length ?? 0;
      const cutsPer3s = (cuts / dur) * 3;
      const jump = r.video?.temporal?.maxLumaJump ?? 0;
      if (cutsPer3s >= THRESHOLDS.maxFlashCutsPer3s || jump >= THRESHOLDS.maxLumaJump) {
        return `L1 初检拦截：高频跳变（${cuts} 次/${dur.toFixed(1)}s）或亮度骤闪（ΔY=${jump}），无需消耗视觉 Token，直接触发自愈或重拍`;
      }
      return null;
    }},
  {id: 'M25', item: 'continuity', level: 'warn', applies: ['shot'], title: '镜内色温或光影剧烈漂移',
    check: r => {
      const drift = r.video?.temporal?.maxChromaDrift ?? 0;
      return drift >= THRESHOLDS.maxChromaDrift
        ? `镜内色度漂移达 ${drift}（阈值 ${THRESHOLDS.maxChromaDrift}），画面易出现明显偏色或褪色，建议先本机拉色或锁定首帧锚定`
        : null;
    }},
];

// 把测量结果按规则手册判定。context: {kind, dialogue, expectsMotion, plannedSeconds, aspect, runtime}
export function judge(report, context) {
  const findings = [];
  for (const rule of MACHINE_RULES) {
    if (!rule.applies.includes(context.kind)) continue;
    const detail = rule.check(report, context);
    if (detail) findings.push({id: rule.id, level: rule.level, item: rule.item, title: rule.title, detail});
  }
  return findings;
}

// 一镜的判定上下文（原 review-machine.js shotContext）。data 是分镜数据（对象或 JSON 文本），
// videoModel 是这一版视频的出片方式：场景图运镜、代码镜头不要求人物动起来。
export function shotReviewContext(data, videoModel = '', aspect = '9:16') {
  const shot = typeof data === 'string' ? JSON.parse(data) : data || {};
  return {kind: 'shot', batch: isBatch(shot.video_prompt), dialogue: Boolean(shot.line?.trim()), plannedSeconds: Number(shot.duration) || null, aspect: aspect || '9:16',
    expectsMotion: Boolean(shot.characters?.length && shot.code_template !== 'still' && shot.action?.trim() && !['场景图运镜', '代码镜头'].includes(videoModel))};
}

// 需要看和听才能判断的项目。写法对所有审核方相同。
export const JUDGED_RULES = {
  visual: {
    title: '画面与人物',
    look: ['人物的脸、发型、服装、配饰与设定图和本集造型一致：打开定妆照本身来比，不拿设定库里的外貌文字当标准；文字和图不一致时按图判，并把文字改回与图一致', '场景与场景参考图（同机位实拍帧、定版视图或场景图）和场景锁定词是同一个地方：岩石、地面的颜色和纹理方向、固定地标的形状与位置、雾和光向一致', '没有多出的手指或肢体、融化的五官、错乱的文字和水印', '画风与项目一致',
      '真人写实项目：皮肤有纹理，脸上有亮暗两侧并看得出光从哪来，没有比周围鲜艳得多的色块，镜头没有无来由的平滑飘移'],
    failWhen: ['主要人物认不出或换了造型', '画面里看得清脸的配角对眼前发生的事没有任何反应', '人物的反应与导演总纲里的性格相反：沉稳的人惊慌后缩，坚韧的人只会捂嘴旁观', '人物年龄感与定妆图不符，例如青年被拍成孩子', '有情绪的镜头里人物表情从头到尾没有变化，或全程看不到任何一张脸', '光线、天气或色调与同场相邻的已采纳镜头明显不同（一镜硬质逆光、一镜阴天软光），连起来像换了地方', '场景换了样子：岩石颜色或纹理方向、固定地标、天气或光向与场景参考明显不同，或多出、少掉山体、建筑和大件陈设', '出现设定之外的人物或道具并影响剧情', '肢体或五官畸变在正常播放时看得出来', '真人写实项目里人脸像蜡或塑料，正常播放时看得出来'],
    methods: ['frames', 'playback'], evidence: '写出问题出现的秒数和画面位置',
  },
  action: {
    title: '动作与剧情',
    look: ['在本版视频的起幅、首次接触、受力和镜尾分别取证。检查支撑面、接触双方的手、持续占用的另一只手；核对道具指向时同时指出道具和目标在画面里的位置', '先记录实片发生了什么，再逐条对照 story_evidence；连场按标注的段内时间码定位，记录结果实际出现的秒数。固定机位分别观察主体相对地标的位移和取景范围的变化', '人物有支撑和重心，没有穿模、滑步或瞬移', '谁在上、谁在下、谁拉着谁，不看提示词只看画面读得对：在高处施力的人在画面上方，吊着或被拉的人在下方'],
    failWhen: ['关键动作没有发生或只做了一半', '身体接触处穿模、打空，或挨打的人没有顺着力的方向做出反应', '武器或道具的数量、持有人与提示词不符：多出一件、换了手或中途变了样', '动作幅度小到正常播放时看不出来，例如写了下沉、转头却几乎没动', '按全场统筹该在画面里的人在全景中不见了', '用闪光、切黑或下一镜的结果代替动作过程', '上下关系或施力方向读反：该在上面拉的人看起来吊在下面，或谁拉谁与剧本相反', '剧情转折依赖的细节没有出现', '动作中换手、支撑由趴变跪或原本负重的手空着入画，且剧情没有交代'],
    methods: ['frames', 'playback'], evidence: '按节拍写出每一步出现的秒数，缺失的写明缺在哪一步',
  },
  continuity: {
    title: '跨镜接戏',
    look: ['先对站位再看动作：把本镜首帧、上一镜末帧和全场统筹摆在一起，核对人数、谁在画面哪一侧、彼此隔几步、有没有人从画外跑进来', '本镜首帧与上一镜实际末帧的人物位置、朝向、持物手和接触点', '交接或遮挡的切点对看两侧画面，确认伸手、碰到、握稳分别进行到哪一步；道具状态没有回退，例如已拆的信重新完好', '光线和环境与同场其他镜一致',
      '握着、被握或持物的是左手还是右手：先按人物朝向推出来（面朝哪边、辫子或后背在哪一侧），再与提示词和上一镜对；推不出来的不算通过'],
    failWhen: ['人物之间的距离或左右与上一镜、全场统筹对不上，或统筹里挨着站的人是从画外跑进来的', '同一连续动作在切点两侧位置或握点对不上', '握着或被握的手左右与提示词或上一镜相反', '动作从头重演', '有 cutItems 时任一项实际画面不符'],
    methods: ['frames', 'playback'], evidence: '写出前镜末帧与本镜首帧各自的状态；没有前镜或不要求接戏时可标 not_applicable',
  },
  pacing: {
    title: '节奏',
    look: ['动作速度自然，没有慢动作式的拖沓或抽帧式的跳动', '镜头开头没有多余起势，结尾停顿不超过接戏所需', '对白与动作的时点合拍'],
    failWhen: ['重复停顿或架招占去明显时长', '主要动作在前半段做完，后半段画面基本定住超过 1.5 秒', '画面卡顿、跳帧或速度忽快忽慢', '动作还没完成镜头就结束'],
    methods: ['playback', 'dense_frames'], evidence: '写出拖沓或卡顿的起止秒数；机器初检的静止片段只用来定位，须播放或高帧率逐帧确认',
  },
  sound: {
    title: '声音',
    look: ['对白逐字与分镜原句一致，由指定的人物说出', '逐个看画面里每一张露出来的嘴：只有指定的说话人张嘴，听的人嘴不跟着动（放大抽帧看，不只看说话人；两人正脸同框时最容易出这个问题，返修可改成过肩或让听的人不入画）', '音色与角色参考一致', '口型与对白大致同步，画外音时人物不张嘴', '没有爆音、串入的旁白或配乐盖住对白', '真人写实项目：对白之外听得到现场底噪，同场相邻镜头的底噪没有突然断掉'],
    failWhen: ['漏词、错词或说话人不对', '说话人之外的人嘴也在动', '对白镜没有声音', '音色明显换人'],
    methods: ['listening', 'transcript'], evidence: '逐字写出实际听到或服务器转写的整句和起止秒数；无声创作可标 not_applicable 并写依据',
  },
};

export const IMAGE_RULES = {
  title: '设定图与首帧',
  look: ['人物外貌、服装、配饰与文字设定逐项一致', '单人定妆照只有一个人，场景图里没有人物', '没有畸形的手和脸、错乱的文字、水印或边框', '构图是分镜要求的景别和机位，首帧人物位置与上一镜镜尾衔接',
    '真人写实项目：皮肤和衣料有纹理，光有来向和暗部，场景图里有用过的痕迹',
    '角色定妆照和多视图：浅灰底、均匀正面光，没有烤进去的戏剧光和彩色光；多视图每一格与定妆照是同一张脸、同一套穿戴',
    '常同框的角色并排时，遮住衣服也分得出谁是谁'],
  failWhen: ['与文字设定的关键特征不符', '出现多余的人物或文字', '畸变在缩略图大小下看得出来', '多视图里有一格看起来不是定妆照上的那个人'],
  evidence: '写出不符的部位和设定原文',
};

// 审核方能力只影响取证路线和可下的结论。
export function capabilityProfile(input = {}) {
  const can = {image: input.image !== false, audio: Boolean(input.audio), video: Boolean(input.video)};
  const sees = can.image || can.video;
  // 不能播放或听取时改走服务器可核对的取证路线，标准不变。
  const method = {visual: 'frames', action: 'frames', continuity: 'frames',
    pacing: can.video ? 'playback' : 'dense_frames', sound: can.audio || can.video ? 'listening' : 'transcript'};
  const mayPass = {visual: sees, action: sees, continuity: sees, pacing: sees, sound: true};
  return {can, mayPass, method};
}

const frameRecipes = [
  {purpose: '整段过一遍', tool: 'process_shot_media', args: {operation: 'frames', fps: 2, maxFrames: 24}, note: '每秒 2 帧，按 nextStart 翻页直到覆盖全片'},
  {purpose: '看清一次接触、出手或表情变化', tool: 'process_shot_media', args: {operation: 'frames', fps: 8, startSeconds: '动作前 0.5 秒', durationSeconds: 3}, note: '每秒 8 帧，覆盖动作前后各半秒'},
  {purpose: '核对卡顿、跳帧或切点两侧', tool: 'process_shot_media', args: {operation: 'frames', fps: 60, startSeconds: '疑点前 0.2 秒', maxFrames: 12}, note: 'fps 不低于原片帧率时逐帧返回'},
  {purpose: '指定时间点', tool: 'process_shot_media', args: {operation: 'frames', times: [0, 2.4, 4.9]}, note: '最多 24 个时间点，返回的 frameTimes 是原片时间轴'},
];

export function playbook(kind = 'shot', capabilities) {
  if (!['asset', 'shot', 'final'].includes(kind)) throw bad('kind 可选 asset、shot、final');
  const {can, mayPass, method} = capabilityProfile(capabilities);
  if (kind==='final' && !can.video) method.pacing='frames';
  const machine = MACHINE_RULES.filter(r => r.applies.includes(kind)).map(({id, level, item, title}) => ({id, level, item, title}));
  const gate = 'level=block 的初检项出现时不能直接批准：确认是剧本要求（例如指定黑场）后，在 machineOverrides 里按规则编号写不少于 10 个字的依据；否则退回。warn 项逐条在对应检查的 evidence 里说明看到的实际情况。';
  if (kind === 'asset') {
    return {version: REVIEW_KIT_VERSION, kind, capabilities: can,
      steps: [
        {step: 1, tool: 'inspect_review_media', args: {kind: 'asset', assetId: '设定编号'}, purpose: '读取尺寸、清晰度和纯色检测；角色加 compare=true，取定妆照与多视图、本人与常同框角色的并排对照图'},
        {step: 2, tool: 'preview_film_visual', purpose: '一键成片复核时读取真实图片；单独核对时用 get_assets 读图'},
        {step: 3, purpose: '按 checks.image 逐条对照文字设定，写下不符之处'},
      ],
      checks: {image: IMAGE_RULES}, machineRules: machine, machineGate: gate, thresholds: THRESHOLDS,
      verdict: can.image ? '全部相符才批准；任一判退条件成立即退回并写修正提示词' : '无法读图，保留待审'};
  }
  const sound = can.audio
    ? [{tool: 'process_shot_media', args: {operation: 'audio'}, purpose: '取回本版实际音轨并听完'},
       {tool: 'process_shot_media', args: {operation: 'av_review'}, purpose: '在同一时间轴上对照转写、响度和嘴部运动，定位疑点'}]
    : [{tool: 'inspect_review_media', args: {kind, transcribe: true}, purpose: '听不了音频时由服务器转写整条音轨并登记；返回 transcript.agreement，达到 ' + THRESHOLDS.transcriptAgreement + ' 才能用 method=transcript 通过'},
       {tool: 'process_shot_media', args: {operation: 'volume'}, purpose: '读取平均和峰值响度'},
       {tool: 'process_shot_media', args: {operation: 'av_review'}, purpose: '对照对白时段、嘴部运动和静音区间'}];
  const preview = kind === 'final' ? 'preview_episode_cut' : 'preview_shot_loop 或 preview_shot_tail、preview_film_visual';
  const checks = Object.fromEntries(REVIEW_ITEMS.map(key => {
    const rule = JUDGED_RULES[key];
    return [key, {...rule,
      conclusions: mayPass[key] ? ['pass', 'fail', 'unverified', ...(['action', 'continuity', 'sound'].includes(key) ? ['not_applicable'] : [])] : ['fail', 'unverified'],
      useMethod: method[key],
      ...(key==='pacing' && kind==='final' ? {methods:['playback','frames','dense_frames'], ...(method.pacing==='frames' ? {passRequires:'按 nextStart 看完整集连续预览并给出整体节奏依据；抽帧能看出剧情节奏，实时流畅度需播放确认。'} : {})} : {}),
      ...(method[key] === 'dense_frames' ? {passRequires: '用 process_shot_media(frames, fps≥' + THRESHOLDS.denseFps + ') 按 nextStart 从 0 秒看到镜尾；服务器按记录核对整镜是否都以不低于每秒 ' + THRESHOLDS.denseFps + ' 帧看过，且帧率初检正常。逐帧比对相邻画面的位移是否均匀，结合 M11 静止片段判断拖沓和卡顿'} : {}),
      ...(method[key] === 'transcript' ? {passRequires: '先调用 inspect_review_media(transcribe=true)。对白素材须服务器转写与原句吻合度不低于 ' + THRESHOLDS.transcriptAgreement + '，且音轨不是静音；无对白素材须有可听音轨且无削波。转写不符时判退或标 unverified，不能凭原句填写',
        blindSpots: '转写核验不了音色是否换人和口型同步，这两点在 evidence 里注明未核验'} : {}),
      ...(mayPass[key] ? {} : {limit: '当前审核方不能读图，无法下结论，填 unverified'})}];
  }));
  return {version: REVIEW_KIT_VERSION, kind, capabilities: can,
    principle: '所有审核方用同一套判退条件。先读机器初检，再独立看片听声，最后才对照分镜。连场镜头按整段剧情、表演与声音验收，段内转镜免逐点检查。每项结论都要带本版素材的秒数。',
    steps: [
      {step: 1, tool: 'inspect_review_media', args: kind === 'final' ? {kind, episode: '集数'} : {kind, shotId: '镜头编号'}, purpose: '机器初检：编码、画幅、帧率、黑场、静止、突变、响度和静音，同一素材对所有审核方给出同样的读数'},
      {step: 2, tool: preview, purpose: '领取本版凭据，读参考图、连续抽帧和原声；按 nextStart 翻页直到 coverageComplete'},
      {step: 3, purpose: '按需加密抽帧核实具体疑点', recipes: kind === 'final' ? [{tool: 'preview_episode_cut', args: {start: '疑点开始秒数', end: '疑点结束秒数', interval: .1}}] : frameRecipes},
      {step: 4, purpose: '声音取证', recipes: kind === 'final' ? [{tool: 'preview_episode_cut', purpose: '逐页听成片实际音轨'}] : sound},
      {step: 5, purpose: can.video ? '播放 playbackUrl 原片，核对节奏和口型' : checks.pacing.passRequires},
      {step: 6, tool: kind === 'final' ? 'review_episode_cut' : 'submit_shot_loop_result / review_film_visual / run_shot_action', purpose: '提交五项 checks、evidence、实际镜尾 tailState 和实听对白 heardLine；有阻断项时带 machineOverrides'},
    ],
    checks, machineRules: machine, machineGate: gate, thresholds: THRESHOLDS,
    aestheticDimensions: AESTHETIC_DIMENSIONS,
    cotProtocol: {
      framework: 'VideoScore2-CoT + VBench-2.0',
      steps: [
        '1. 先核对 inspect_review_media 返回的 aestheticTelemetry（平均亮度/光比跨度/视觉活跃度 VAI/声学动态范围），防盲审虚高分；',
        '2. 先写客观事实观测（observedAction / heardLine / tailState）并排查 VBench-2.0 物理与解剖常识（重力、手部接触、五官对称、衣料惯性）；',
        '3. 最后给 6 维 aestheticScores（1–5 分）打分，任一维 ≤2 或均分 <3.5 时按 repairPlan 定向返修或降维换拍法。',
      ],
    },
    verdict: {
      approve: '五项都是 pass 或允许的 not_applicable，且没有未说明的阻断项',
      reject: '任一 failWhen 成立：对应项填 fail，写秒数和实际画面，给出只改问题处的完整修正稿',
      uncertain: '证据不足或受能力限制无法下结论：填 unverified 并写清缺什么，保持待审',
    }};
}

// 分镜原句有多少出现在另一份独立转写里。离线转写有噪声，只用来拦明显不符。
export function dialogueAgreement(expected, transcript) {
  const norm = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[’']/g,'');
  const han = /\p{Script=Han}/u.test(norm(expected));
  const units = value => han ? [...norm(value).replace(/[^\p{L}\p{N}]+/gu,'')] : norm(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const want = units(expected);
  if (!want.length) return 1;
  const heard = units(transcript);
  if (!heard.length) return 0;
  // 先跳过相同首尾。中间按顺序求最长公共子序列，避免把相同的字换个主宾也算成满分。
  let start = 0, a = want.length, b = heard.length;
  while (start < a && start < b && want[start] === heard[start]) start++;
  while (a > start && b > start && want[a-1] === heard[b-1]) { a--; b--; }
  let hit = start + want.length - a;
  // 单镜只需一行内存。异常长的输入不做无界的两两比较，只取已经核实的连续首尾。
  if (a > start && b > start && (a - start) * (b - start) <= 2_000_000) {
    const row = new Uint32Array(a - start + 1);
    for (let j = start; j < b; j++) {
      let diagonal = 0;
      for (let i = 1; i < row.length; i++) {
        const above = row[i];
        row[i] = want[start + i - 1] === heard[j] ? diagonal + 1 : Math.max(above, row[i-1]);
        diagonal = above;
      }
    }
    hit += row.at(-1);
  }
  // 少说仍按原句扣分，多转写的语气词只折半计入分母。多出或漏掉否定词需复听。
  const score = hit / Math.max(want.length, (want.length + heard.length) / 2);
  const negative = /^(?:不|没|沒|别|別|勿|甭|无|無|未|no|not|never|cannot|cant|dont|doesnt|didnt|wont|wouldnt|shouldnt|couldnt|isnt|arent|wasnt|werent|hasnt|havent|hadnt)$/u;
  const negations = words => words.reduce((count, word) => count + Number(negative.test(word)), 0);
  return negations(want) === negations(heard) ? score : score * 0.5;
}

// 给平台审片模型的评判标准，与 playbook 的 checks 同源。
export function rubricText(kind) {
  if (kind === 'asset') return '图片评判标准：检查 ' + IMAGE_RULES.look.join('；') + '。判退条件：' + IMAGE_RULES.failWhen.join('；') + '。';
  return '五项评判标准（所有审核方相同）：' + REVIEW_ITEMS.map(key => {
    const rule = JUDGED_RULES[key];
    return key + ' ' + rule.title + '——检查：' + rule.look.join('；') + '。判退：' + rule.failWhen.join('；') + '。证据：' + rule.evidence;
  }).join(' ') + ' machine.findings 是服务器对本版素材的实测：level=block 的项成立时不能直接批准，确认属于剧本要求才可在 machineOverrides 对象里按 id 写明依据，否则选 repair；warn 项在对应检查的 evidence 里交代实际情况。';
}

// 批准前核对阻断项。stored 为预览时保存的初检结果；返回要随审核记录保存的说明。
export function enforceMachineGate(stored, overrides) {
  const blockers = (stored?.findings || []).filter(f => f.level === 'block');
  if (!blockers.length) return null;
  const given = overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides : {};
  const open = blockers.filter(f => typeof given[f.id] !== 'string' || given[f.id].trim().length < 10);
  if (open.length) throw bad('机器初检阻断，尚未核验：' + open.map(f => f.id + ' ' + f.detail).join('；') + '。属于剧本要求、或这条初检对这版素材不适用时，在 machineOverrides 里按编号写明理由（不少于 10 个字）；否则请退回这版素材。');
  return Object.fromEntries(blockers.map(f => [f.id, given[f.id].trim().slice(0, 300)]));
}

// 6 维盲审美学评分卡（1–5 分制）：解决“规则全过但片子不好看、没张力”的盲区。
export const AESTHETIC_DIMENSIONS = Object.freeze({
  composition_lighting: { label: '构图与光影层次', murchGroup: 'composition', advice: '改用三分线偏置构图、虚化前景遮挡，并明确冷暖对比或侧逆主光方向' },
  anti_ai_texture: { label: '质感与去AI塑料感', murchGroup: 'continuity', advice: '开启统一调色预设、轻胶片颗粒与暗角，或重修首帧肤质与衣料纹理' },
  micro_acting: { label: '演员微表情与眼神戏', murchGroup: 'emotion', advice: '把抽象情绪改写为肌肉/生理微动（眼睑/喉结/呼吸/停顿），或拆短镜切反应特写' },
  dramatic_tension: { label: '戏剧张力与潜台词传达', murchGroup: 'story', advice: '强化冲突焦点、人物权力反差或听者沉默反应镜，避免直白平铺交代' },
  editing_rhythm: { label: '剪辑节奏与动作紧凑度', murchGroup: 'rhythm', advice: '裁剪首尾发呆废帧，将单镜压至 1.5–3.5 秒一镜一变，穿插正反打与特写' },
  audio_emotion: { label: '声音表演与临场感', murchGroup: 'rhythm', advice: '补写声演语气（line_delivery）与呼吸/动作拟音，保持场景底噪连贯并开启响度均衡' },
});

// Walter Murch Rule-of-Six 权重体系（情感 45% > 故事张力 25% > 节奏声画 15% > 构图视线 10% > 细碎连续性 5%）。
export const MURCH_WEIGHTS = Object.freeze({
  emotion_first: Object.freeze({ emotion: 0.48, story: 0.24, rhythm: 0.14, composition: 0.09, continuity: 0.05 }),
  balanced: Object.freeze({ emotion: 0.36, story: 0.24, rhythm: 0.16, composition: 0.12, continuity: 0.12 }),
  continuity_strict: Object.freeze({ emotion: 0.24, story: 0.20, rhythm: 0.16, composition: 0.16, continuity: 0.24 }),
});

export function evaluateAestheticScorecard(scores = {}, { minDimension = 3, minAverage = 3.5, priority = 'balanced' } = {}) {
  const keys = Object.keys(AESTHETIC_DIMENSIONS);
  const rated = [];
  const lowItems = [];
  const byKey = {};
  for (const key of keys) {
    const raw = scores?.[key];
    if (raw == null || raw === '') continue;
    const val = Number(raw);
    if (!Number.isFinite(val) || val < 1 || val > 5) throw bad(`美学评分项 ${key} 须为 1–5 分`);
    byKey[key] = val;
    rated.push({ key, score: val, label: AESTHETIC_DIMENSIONS[key].label });
    if (val < minDimension) {
      lowItems.push({ key, score: val, label: AESTHETIC_DIMENSIONS[key].label, advice: AESTHETIC_DIMENSIONS[key].advice });
    }
  }
  const missing = keys.filter(key => byKey[key] == null);
  if (!rated.length) return { evaluated: false, complete: false, missing, pass: true, average: null, weightedMurch: null, lowItems: [], repairPlan: null, summary: '未填写美学评分卡' };
  const average = Number((rated.reduce((sum, r) => sum + r.score, 0) / rated.length).toFixed(2));
  const weights = MURCH_WEIGHTS[priority] ?? MURCH_WEIGHTS.balanced;
  const groupBuckets = { emotion: [], story: [], rhythm: [], composition: [], continuity: [] };
  for (const r of rated) groupBuckets[AESTHETIC_DIMENSIONS[r.key].murchGroup].push(r.score);
  let wSum = 0, wTotal = 0;
  for (const [group, vals] of Object.entries(groupBuckets)) {
    if (!vals.length) continue;
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    wSum += mean * weights[group];
    wTotal += weights[group];
  }
  const weightedMurch = wTotal > 0 ? Number((wSum / wTotal).toFixed(2)) : average;
  const pass = lowItems.length === 0 && average >= minAverage;
  const reasons = [];
  if (lowItems.length) reasons.push('存在低分维度：' + lowItems.map(x => `${x.label}(${x.score}分)`).join('、'));
  if (average < minAverage) reasons.push(`综合美学均分 ${average} 低于 ${minAverage} 分门槛`);
  const lowSet = new Set(lowItems.map(x => x.key));
  const repairPlan = pass ? null : {
    reframeFirstFrame: lowSet.has('composition_lighting') || lowSet.has('anti_ai_texture'),
    triggerActingDowngrade: lowSet.has('micro_acting') || lowSet.has('dramatic_tension'),
    tightenEdit: lowSet.has('editing_rhythm'),
    enhanceAudio: lowSet.has('audio_emotion'),
    lowestDimension: [...rated].sort((a, b) => a.score - b.score)[0]?.key ?? null,
  };
  return {
    evaluated: true,
    complete: !missing.length,
    missing,
    pass,
    average,
    weightedMurch,
    scores: byKey,
    rated,
    lowItems,
    reasons,
    repairPlan,
    fixes: lowItems.length ? lowItems.map(x => `${x.label}：${x.advice}`) : (pass ? [] : ['检查构图层次、微表情细节与剪辑节奏后重修或降维换拍法']),
    summary: !pass ? `美学盲审未通过：${reasons.join('；')}`
      : missing.length ? `美学评分待补（已评 ${rated.length}/${keys.length} 项，已评项均分 ${average}/5）`
      : `美学盲审通过（均分 ${average}/5，Murch 加权 ${weightedMurch}/5）`,
  };
}

/**
 * 基于 Walter Murch Rule-of-Six 为候选成片打分，支持 emotion_first「向上牺牲」策略：
 * 高情绪表演/张力分可压倒细碎非致命连续性瑕疵，但绝不放行致命解码/黑场。
 */
export function scoreCandidateMurch({ media, review, priority = 'balanced', includeRecency = true } = {}) {
  const weights = MURCH_WEIGHTS[priority] ?? MURCH_WEIGHTS.balanced;
  let score = media?.state === 'candidate' ? 25 : 0;
  if (review) {
    if (review.outcome === 'pass') score += 100;
    else if (review.outcome === 'pending') score += 10;

    // 1) 审片项按 Murch 维度映射加权（action/emotion > continuity/story > pacing/sound > visual）
    const checkMap = {
      action: weights.emotion + weights.story * 0.4,
      sound: weights.rhythm * 0.55 + weights.emotion * 0.2,
      pacing: weights.rhythm * 0.45 + weights.story * 0.25,
      visual: weights.composition + weights.story * 0.2,
      continuity: weights.continuity + weights.story * 0.15,
    };
    for (const [key, c] of Object.entries(review.checks ?? {})) {
      if (key.startsWith('_') || !c || typeof c !== 'object') continue;
      const conc = c.conclusion ?? (c.pass === true ? 'pass' : c.pass === false ? 'fail' : null);
      const w = (checkMap[key] ?? 0.15) * 60;
      if (conc === 'pass') score += w;
      else if (conc === 'fail') score -= priority === 'emotion_first' && key === 'continuity' ? w * 0.65 : w * 0.9;
    }

    // 2) 接入 6 维美学盲审评分卡（情感表演 + 戏剧张力在 emotion_first 下形成显著加成）
    const aesthetic = review.aesthetic ?? review.checks?._aesthetic ?? null;
    if (aesthetic?.evaluated && aesthetic.complete !== false &&
        (!aesthetic.rated || aesthetic.rated.length === Object.keys(AESTHETIC_DIMENSIONS).length) &&
        Number.isFinite(aesthetic.weightedMurch)) {
      score += (aesthetic.weightedMurch - 3) * (priority === 'emotion_first' ? 24 : 16);
      if (priority === 'emotion_first' && (aesthetic.scores?.micro_acting ?? 0) >= 4.5) {
        score += 12; // Murch "Sacrifice Upward" bonus for standout acting emotion
      }
    }

    // 3) 机器初检扣分：block 重扣，warn 轻扣
    for (const f of review.findings ?? []) {
      score -= f.level === 'block' ? 15 : (priority === 'emotion_first' && f.item === 'continuity' ? 2 : 4);
    }
  }
  if (includeRecency) score += (media?.number ?? 1) * 0.5;
  return Number(score.toFixed(3));
}

/**
 * VISTA 最小根因反思补丁：审片未通过时，把缺陷归因为单一结构化故障类并输出最小改动建议，
 * 禁止 Agent 把原本合格的整段提示词推倒重写。
 */
export function buildMinimalRepairPatch({ checks = {}, note = '', shot = null, salvagePlan = null, failureStrategy = null } = {}) {
  const failedEntries = Object.entries(checks || {})
    .filter(([k, v]) => !k.startsWith('_') && v && (v.conclusion === 'fail' || v.pass === false));
  const text = [note, ...failedEntries.map(([, v]) => v.evidence || v.reason || '')].filter(Boolean).join('；');

  if (salvagePlan?.eligible) {
    return {
      faultType: 'salvageable_local',
      preservePromptCore: true,
      suggestedAction: 'local_salvage',
      minimalDelta: `无需改写提示词，直接执行本机零费用自愈（${salvagePlan.strategy}）：${salvagePlan.reason}`,
      keepFields: ['scene', 'characters', 'framing', 'light', 'video_prompt']
    };
  }

  let faultType = 'general_refinement';
  let suggestedAction = failureStrategy?.primaryAction || 'minimal_prompt_patch';
  let minimalDelta = '保留原有构图、光影和人物锁定词，仅替换本次审片指出的单一失败动作句';
  const keepFields = ['scene', 'characters', 'light'];

  if (/换脸|脸变|串脸|造型|衣服变|服装不对|不像定妆/u.test(text)) {
    faultType = 'identity_drift';
    suggestedAction = 'lock_first_frame';
    minimalDelta = '禁止在画面描述里加外貌词覆盖定妆照；先生成精修首帧图锁定人物脸型服装，再走 I2V 仅描述动作';
  } else if (/站位|遮挡|左右|朝向|空间|穿模|位置/u.test(text)) {
    faultType = 'spatial_occlusion';
    suggestedAction = failureStrategy?.primaryAction === 'previz' ? 'previz' : 'clarify_blocking';
    minimalDelta = '只修改首句站位与前后遮挡关系（明确谁在画面左/右及相隔步数），其余情绪和光影保持不变';
  } else if (/口型|瞎张嘴|对不上嘴|两张嘴/u.test(text)) {
    faultType = 'lip_mismatch';
    suggestedAction = 'ots_or_lcut';
    minimalDelta = '仅将正脸双人同框改为过肩背影（OTS）或切听者单人反应近景 + L-Cut 覆画，保留原台词与情绪';
  } else if (/僵硬|面瘫|呆板|假演|木偶|没表情/u.test(text)) {
    faultType = 'acting_stiff';
    suggestedAction = 'micro_acting_verb';
    minimalDelta = '仅将抽象情绪词替换为 1–2 个生理微动作（下眼睑绷紧/喉结滚动/指节扣紧），不改动场景和机位';
  } else if (/闪烁|跳变|偏色|发灰|过曝/u.test(text)) {
    faultType = 'visual_artifact';
    suggestedAction = 'switch_model_or_grade';
    minimalDelta = '移除提示词中冲突的光源或高频特效词，保留核心主光句；若连续出现闪烁直接切换备选视频模型';
  }

  return {
    faultType,
    preservePromptCore: true,
    suggestedAction,
    minimalDelta,
    keepFields,
    ...(shot?.seq ? { seq: shot.seq } : {}),
    ...(text ? { sourceEvidence: text.slice(0, 180) } : {})
  };
}
