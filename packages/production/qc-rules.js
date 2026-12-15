import {BATCH_LIMITS,DIALOGUE,withoutDialogue} from './scene-batch.js';
import {cameraConflict,timingIssue,hasPlannedCut} from './script-camera.js';
import {submissionIssues,submissionBlockers} from './shot-prompt-template.js';
import {castContinuityIssues} from './contact-continuity.js';
// 有定妆图的角色，提示词里再写发色、胡须、脸型或衣服的颜色款式，模型会按文字改掉图上的样子。
// 只认“颜色＋头发/胡须/衣物”这种描述写法和固定的脸型、发式词；“头发被风吹乱”“抓住披肩”是动作，不算。
const LOOK_COLOR = '(?:花白|灰白|斑白|银白|乌黑|黑灰|红褐|黑褐|深褐|浅褐|深棕|浅棕|浅金|金黄|暗红|深栗|[深浅暗]?[黑白灰红褐金棕栗米黄紫蓝绿青]色?)';
const LOOK_WORDS = new RegExp(
  LOOK_COLOR + '的?(?:蓬乱|凌乱|蓬松|整齐)?的?(?:长|短|竖|卷|碎|直|乱)*(?:头发|发髻|马尾|辫子?|络腮胡|胡须|胡子|胡茬|发(?![现出生动抖起力射觉]))'
  + '|络腮胡|山羊胡|八字胡|束在脑后|盘发|寸头|光头|国字脸|瓜子脸|鹅蛋脸'
  + '|' + LOOK_COLOR + '的?(?:厚|粗|旧|破)?(?:兽皮|毛皮|羽毛|麂皮|皮|布|麻|丝)?(?:长|短|无袖)?(?:披肩|披风|斗篷|外衣|上衣|短衣|长衣|长裙|短裙|皮裙|衣裙|长袍|布袍|夹克|衬衫|额带|头带)', 'gu');
export function lookWords(shot, pictured) {
  const names = (shot.characters || []).filter(name => pictured?.has(name));
  if (!names.length) return [];
  const found = new Set();
  for (const field of [shot.video_prompt, shot.image_prompt]) {
    for (const sentence of withoutDialogue(String(field || '')).split(/[。；\n]/u)) {
      if (!names.some(name => sentence.includes(name))) continue;
      for (const hit of sentence.match(LOOK_WORDS) || []) found.add(hit);
    }
  }
  return [...found];
}
// 规则质检：不调用模型，直接用代码检查剧本里能数出来的指标。每次打开剧本都会自动跑，不花钱。
// 判断不了的（钩子够不够强、反转好不好）仍然交给 AI 质检，按需手动触发。

// 形如"林夏：台词"或"林夏：（冷笑）台词"
const CHARS_PER_SECOND = 4.5; // 短剧台词的语速（配音合成，偏快）
const SPOKEN_PER_SECOND = 4; // 视频模型让人物在画面里开口说话的语速，比配音慢一点
import { estimateSpeech, estimateText, speechMode, explicitVoiceover } from './speech.js';
import {checkStateContinuity} from './story-state.js';

export function checkScript(script, assets, brief = {}) {
  const lines = script.split('\n').map((line) => line.trim()).filter(Boolean);
  const dialogues = lines.map((line) => DIALOGUE.exec(line)).filter(Boolean).map(([, speaker, text]) => ({ speaker, text }));
  const actions = lines.filter((line) => line.startsWith('△'));
  const scenes = lines.filter((line) => line.startsWith('【场景'));
  const content = lines.filter((line) => !line.startsWith('【') && !/^[（(]/.test(line));
  const checks = [];
  const add = (item, pass, comment) => checks.push({ item, pass, comment });

  // 估时与原稿、分镜用同一口径（speech.js 的 estimateText），三者才能对账。
  const seconds = estimateText(script).seconds;
  const { runtime, silent, ending } = brief;
  if (runtime?.from === 'original') {
    // 篇幅估时只用来比较差异，无法区分表演细化与加戏。
    const cap = Math.max(Math.ceil(runtime.estimate * 1.2), runtime.estimate + 3);
    add('扩写幅度', seconds <= cap, `分集剧本估时约 ${seconds} 秒，原稿约 ${runtime.estimate} 秒，已超过原稿估时的 1.2 倍（约 ${cap} 秒），可对照原意判断`);
  } else if (runtime) {
    add('预计时长', seconds >= runtime.min * 0.75 && seconds <= runtime.max * 1.25, `按台词与动作粗估约 ${seconds} 秒，目标 ${runtime.label}，以分镜和试读为准`);
  }
  // 没有指定片长、也没有原稿可估时不设区间：短片不该因为“不到 45 秒”被判不合格。

  if (silent) {
    add('无对白要求', !dialogues.length, dialogues.length ? `检测到 ${dialogues.length} 行台词，请核对` : '剧本中没有角色台词');
  }
  const opening = content.findIndex(line => line.startsWith('△') || DIALOGUE.test(line));
  add('开场节奏', opening >= 0 && opening <= 2, opening < 0 ? '未识别到动作或对白行' : `第 ${opening + 1} 行开始出现动作或对白`);
  // Punctuation is not evidence that an ending works. Leave that judgment to the editor.
  if (ending) add('结尾意图', null, ending + '，请结合原稿核对最后一个情节');

  const long = dialogues.filter((d) => estimateSpeech(d.text).seconds > 7.5);
  add('台词长度', long.length === 0, long.length ? `有 ${long.length} 句台词超过 30 个字或等效英语口播时长，例如：${long[0].speaker}"${long[0].text.slice(0, 20)}…"；已确认的原文应拆镜或加时，不自动删改` : '未发现过长短句；英语按词数估算，实际时长仍以试配音为准');

  const known = new Set(assets.filter((a) => a.type === 'character').map((a) => a.name));
  if (known.size) {
    const unknown = [...new Set(dialogues.map((d) => d.speaker).filter((name) => !known.has(name)))];
    add('角色与设定库一致', unknown.length === 0, unknown.length ? `这些说话人不在设定库里：${unknown.join('、')}` : '所有说话人都在设定库里');
  }

  add('场景数量', scenes.length >= 1 && scenes.length <= 4, scenes.length ? `共 ${scenes.length} 个场景${scenes.length > 4 ? '，建议按目标片长核对转场' : ''}` : '没有找到"【场景N】"格式的场景标题');

  return checks;
}

// ---------- 分镜的规则检查 ----------
// 同样不调用模型：把花钱之后才会暴露的问题，在分镜阶段就标出来。

const POSTURES = [
  // “走廊、车站、站台、带走、逃跑路线”不是站姿。
  ['站', /(?<![车电空驿])站(?![台点牌岗房])|立在|起身|(?<![带拿取送夺抢逃溜])走(?![廊道狗私火调])|奔(?!波)|(?<![逃])跑(?![道车路])/],
  ['跪', /跪/],
  ['趴', /趴|伏在|伏着|趴伏|俯卧/],
  ['躺', /躺|仰卧|仰面/],
  ['坐', /坐(?![标落骑席垫榻具])/],
];
// 一段话里最先（或最后）提到的姿态：开头的状态看最先的，结束的状态看最后的
export function postureOf(text, last = false) {
  let best = null;
  for (const [name, pattern] of POSTURES) {
    // "跪坐"是一个姿态（跪），不是先跪后坐；"坐席""坐垫"是东西，不是姿态
    for (const match of (text || '').replace(/跪坐/g, '跪跪').replace(/坐(席|垫|榻|骑|具)/g, '＿$1').matchAll(new RegExp(pattern.source, 'g'))) {
      if (!best || (last ? match.index >= best.index : match.index < best.index)) best = { name, index: match.index };
    }
  }
  return best?.name || '';
}
const firstSentence = (text) => (text || '').split(/[。；;]/)[0];

// 某个人物的姿态：只看紧跟在名字后面的那半句，免得把同一个镜头里别人的姿态算到他头上。
// 镜头里只有他一个人时，名字后面找不到就看整段话。
export function postureFor(text, name, others, last = false) {
  const source = text || '';
  const alone = others.length === 0;
  const hits = [...source.matchAll(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))];
  if (!last) {
    // 开始时的姿态：名字后面紧跟的那半句
    for (const hit of hits) {
      const found = postureOf(source.slice(hit.index + name.length, hit.index + name.length + 16).split(/[，。；,;]/)[0]);
      if (found) return found;
    }
    return alone ? postureOf(firstSentence(source)) : '';
  }
  // 结束时的姿态：从这个人最后一次被提到，一直到下一个别人的名字之前，这一段里最后出现的姿态。
  // "趴在坡上，撑着地面慢慢站起来"的结束姿态是站，不是趴。
  for (const hit of hits.reverse()) {
    const rest = source.slice(hit.index + name.length);
    const stops = others.map((other) => rest.indexOf(other)).filter((at) => at >= 0);
    const found = postureOf(stops.length ? rest.slice(0, Math.min(...stops)) : rest, true);
    if (found) return found;
  }
  return alone ? postureOf(source, true) : '';
}

// ---------- 全程不变的姿态 ----------
// 实测：画面描述只在开头写一次"站在案前"，接着写手上的动作，视频模型常常让人物坐下。
// 所以出片时要把"全程站着"明说。这里找出一个镜头里从头到尾姿态不变的人物：
// 把描述按逗号、句号拆成小句，小句以谁的名字开头就算谁的，没有名字开头的接着算上一个人的；
// 一个人名下只出现过一种姿态、又没有任何挪动身体的动词，才算"全程不变"。拿不准的一律不算。
const MOVING = /走|奔|跑|滚|挣|起身|站起|起立|坐下|落座|跪下|跪倒|倒|躺下|蹲|扑|跃|跳|退|上前|迈|爬|翻身|转身离|冲|跌|摔|扶起|拉起|拖/;
const escapeName = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function steadyPostures(text, names) {
  if (!text || !names.length) return {};
  // 四个字以上的名字，描述里常只写后两个字（"秦廷守卫"写成"守卫"）
  const aliases = names.flatMap((name) => (name.length >= 4 ? [[name, name], [name.slice(-2), name]] : [[name, name]]));
  const mine = Object.fromEntries(names.map((name) => [name, []]));
  const explicit = Object.fromEntries(names.map((name) => [name, []]));
  let subject = null;
  for (const clause of text.split(/[，。；;,！？\n]/).map((part) => part.trim()).filter(Boolean)) {
    const rest = clause.replace(/^(随后|接着|然后|同时|此时|最后|结束时|画面[左右]侧|[左右]侧|身后|后方|前景|前方)的?/, '');
    const hit = aliases.find(([alias]) => rest.startsWith(alias));
    if (hit) subject = hit[1];
    // 名字前面带着一长串修饰（"穿灰白巫女服的林知夏双手撑地"）：还没有主语时，小句里最先提到的人就是主语
    else if (!subject) subject = aliases.filter(([alias]) => clause.includes(alias)).sort((a, b) => clause.indexOf(a[0]) - clause.indexOf(b[0]))[0]?.[1] || null;
    if (subject) mine[subject].push(clause);
    // Only assign a positive posture to its explicitly named subject. Other mentions
    // still count below as possible movement that can invalidate a full-shot hold.
    if (hit) {
      const predicate = rest.slice(hit[0].length);
      const nextName = aliases.map(([alias]) => predicate.indexOf(alias)).filter(i => i >= 0);
      explicit[subject].push(predicate.slice(0, Math.min(predicate.length, ...nextName)));
    }
    // 小句中间提到的人（"守卫扶沈知微起身"）也算上：这句里的动作可能是他的。
    for (const [alias, name] of aliases) if (name !== subject && clause.includes(alias)) mine[name].push(clause);
    // "她""他"当主语（"她撑着地面站起来"）或者被人带着动（"扶她走上台阶"）时，指的是谁说不准，所有人都算上：
    // 宁可少说一句"全程站着"，也不能把要起身的人说成全程跪着。只是用来指位置的（"站在她左侧"）不算
    if (/^[她他]|(扶|拉|拖|押|推|抱|带|拽|架|搀|按|拎|背)[着住起]?[她他]/.test(rest)) for (const name of names) if (name !== subject) mine[name].push(clause);
  }
  const steady = {};
  for (const name of names) {
    const own = mine[name].join('，');
    if (!own || MOVING.test(own)) continue;
    const found = new Set(POSTURES.filter(([, pattern]) => pattern.test(own.replace(/跪坐/g, '跪跪').replace(/坐(席|垫|榻|骑|具)/g, '＿$1'))).map(([posture]) => posture));
    const posture = postureOf(explicit[name].join('，'));
    if (found.size === 1 && found.has(posture)) steady[name] = posture;
  }
  return steady;
}

// shots 按顺序排列，每项带 seq 和镜头的各个字段；code 为真表示这是代码镜头。返回 { 镜头序号: [问题, …] }
// risks, when given, receives the subset that usually forces a paid retake: a posture that does not
// carry across a cut, and a line the model shot cannot finish. Everything else stays advice.
// skipFramingRun：有导演设定时，景别重复由 D03 统一报，这里不再报第二遍。
export function checkBoard(shots, assets, { minSeconds = 4, risks, advisories, creative, technical, maxSeconds = BATCH_LIMITS.seconds, skipFramingRun = false } = {}) {
  const issues = checkStateContinuity(shots);
  const add = (seq, text, risky = false) => {
    (issues[seq] ||= []).push(text);
    if (risky && risks) (risks[seq] ||= []).push(text);
  };
  // Callers collecting hard errors can split out heuristic findings without parsing their text.
  const suggest = (seq,message,risky=false) => creative ? creative.push({seq,message,risky}) : add(seq,message,risky);
  const scenes = new Set(assets.filter((a) => a.type === 'scene').map((a) => a.name));
  const characters = new Set(assets.filter((a) => a.type === 'character').map((a) => a.name));
  const last = {}; // 每个人物上一次出场时的场景和姿态

  shots.forEach((shot, i) => {
    // 有定妆图的角色又写了外貌：只提示，不拦。认词靠一份颜色和衣物词表，换了题材会漏也会误认。
    if (advisories && !shot.code && !shot.code_template) {
      const looks = lookWords(shot, new Set(assets.filter(a => a.type === 'character' && a.image_file).map(a => a.name)));
      if (looks.length) advisories.push({ seq: shot.seq, message: '给有定妆图的角色写了外貌：「' + looks.join('」「') + '」。模型可能按这些字改掉定妆照上的样子；和定妆照不一致就删掉，只写“角色名@图片N”。' });
    }
    if (scenes.size && !scenes.has(shot.scene)) add(shot.seq, `场景"${shot.scene}"不在设定库里，出片时没有场景参考`);
    for (const name of shot.prop_refs || []) if (!assets.some(a => a.type === 'prop' && a.name === name)) add(shot.seq, '设定库缺少道具状态「'+name+'」');
    const unknown = shot.characters.filter((name) => characters.size && !characters.has(name));
    if (unknown.length) add(shot.seq, `角色 ${unknown.join('、')} 不在设定库里，出片时没有定妆照参考`);
    // 画面描述里写到了某个角色，出场角色里却没有他：出片时不会带他的定妆照，他的脸和衣服就由模型随便画
    if (!shot.code) {
      const described = `${shot.video_prompt || ''}${shot.image_prompt || ''}`;
      // 只算真的入画的写法："赵嵩坐在后方""赵嵩穿黑褐袍"；"看向赵嵩""赵嵩手中的印"不一定入画，不算
      const extra = [...characters].filter((name) => !shot.characters.includes(name) && new RegExp(`${escapeName(name)}(穿|身穿|站|坐|跪|躺|趴|立在|蹲|走|举|握|持|低头|抬头|转身|伸手)`).test(described));
      if (extra.length) suggest(shot.seq, `画面描述里写到了 ${extra.join('、')}，但出场角色里没有：出片时不会带定妆照，长相和衣服会由模型自己画。要入画就加进出场角色，不入画就从描述里删掉`);
    }
    if (!shot.code) for (const issue of submissionIssues(shot, maxSeconds)) add(shot.seq, issue);
    const explicitlyOffscreen = explicitVoiceover(shot);
    if (shot.line && shot.speaker && characters.has(shot.speaker) && !shot.characters.includes(shot.speaker) && !explicitlyOffscreen) {
      add(shot.seq, `说话人 ${shot.speaker} 不在这个镜头的出场角色里`);
    }
    if (shot.line) {
      // 代码镜头是图片加配音，画面会跟着配音延长；交给视频模型的镜头说不完就会被截断或者说得飞快
      const timing = estimateSpeech(shot.line, {chinesePerSecond:shot.code ? CHARS_PER_SECOND : SPOKEN_PER_SECOND});
      const need = Math.ceil(timing.seconds);
      if (need > shot.duration) add(shot.seq, `台词大约要 ${need} 秒才能说完，镜头只有 ${shot.duration} 秒，请把时长加到 ${need} 秒或把台词拆到两个镜头${timing.words ? '；英语按词数估算，仅是排镜提示，实际以试配音为准，不删改原台词' : ''}`, !shot.code);
      // 画面里的脸越多，口型越容易落到别人脸上
      if (!shot.code && !shot.no_face && shot.characters.length >= 3 && speechMode(shot)==='onscreen') {
        // 提交稿里角色名后面带图号（“只有Jack@图片1开口”），去掉图号再认。
        if (shot.speaker && withoutDialogue(shot.video_prompt).replace(/@图片\d+|[（(]图片\d+[）)]/g, '').replace(/\s+/g, '').includes('只有' + String(shot.speaker).replace(/\s+/g, '') + '开口')) {
          if (advisories) advisories.push({ seq: shot.seq, message: '多人同框已指定只有' + shot.speaker + '开口，出片后核对实际口型。' });
        } else suggest(shot.seq, `${shot.characters.length} 个人同框时说台词，口型容易落到别人脸上。请核对只有${shot.speaker}开口，同时保留原剧本要求看清的人物和关键动作`);
      }
    }
    // 图像模型只看得到这一段文字，看不到设定库和别的镜头
    const vague = /沿用前|同上|同前|如前|与上一镜|和上一镜|与前一镜/.exec(shot.image_prompt || '');
    if (vague && !shot.code) add(shot.seq, `首帧描述里写了"${vague[0]}"，但出图时图像模型看不到其他镜头，请把服装和姿态直接写出来`);
    if (!shot.code && shot.image_prompt) {
      // 静态图画不出"做到一半"的动作，常常画成腾空或扭曲的姿势
      const moving = /正在(起身|站起|坐下|跪下|转身|倒下|跃|跳|扑|伸展|奔|跑)|半起|半蹲起|即将|刚要|正要|腾空|跃起|跳起|扑向|飞身|双腿正在|身体前扑/.exec(shot.image_prompt);
      if (moving) suggest(shot.seq, `首帧描述里写了"${moving[0]}"这种做到一半的姿态，静态图容易画成腾空或怪姿势。首帧请写动作开始之前的稳定姿态（站、坐、跪、躺），过程写在画面与动作里`);
      const compass = /[东南西北]侧|[东南西北]面|[东南西北]边|朝[东南西北]|向[东南西北]/.exec(shot.image_prompt);
      if (compass) suggest(shot.seq, `首帧描述里用了"${compass[0]}"，图像模型不认方位词，请改成"画面左侧、右侧、前景、身后"`);
    }
    if (!shot.code && !shot.code_template) {
      const timing = timingIssue(shot);
      if (timing) technical ? technical.push({seq:shot.seq,code:'TIMECODE',message:timing}) : add(shot.seq, timing);
      if (shot.duration > maxSeconds) {
        const message = '这个项目的视频模型单次请求最长 ' + maxSeconds + ' 秒，请在自然停顿处拆段或核对原定时长。';
        if (technical) technical.push({seq:shot.seq,code:'MODEL_DURATION',message});
        else add(shot.seq,message);
      }
    }
    // 短于模型最短秒数的镜头不再提示：出片按最短秒数生成，成片剪到分镜时长。提示只会把镜头往长里推。

    // 同一场景里，同一个人物前后两次出场的姿态对不上，而且这个镜头里没有写出变化的过程
    const opening = shot.video_prompt || shot.image_prompt;
    for (const name of shot.characters) {
      const others = shot.characters.filter((other) => other !== name);
      const start = postureFor(opening, name, others);
      const before = last[name];
      if (before && before.scene === shot.scene && before.posture && start && before.posture !== start) {
        suggest(shot.seq, `${name}在镜头 ${before.seq} 结束时是"${before.posture}"的姿态，这个镜头一开始却是"${start}"，中间没有交代怎么变的`, !shot.code);
      }
      const end = postureFor(shot.end_state, name, others, true) || postureFor(opening, name, others, true) || start;
      if (end || !before || before.scene !== shot.scene) last[name] = { scene: shot.scene, posture: end, seq: shot.seq };
    }

    const run = shots.slice(Math.max(0, i - 3), i + 1);
    // 段内有切点的镜头本身含多个景别，不参与景别重复的统计
    const same = (s) => s && s.framing === shot.framing && s.scene === shot.scene && !hasPlannedCut(s);
    // 只在第 4 个上提示一次，后面接着相同的不重复说
    if (!skipFramingRun && run.length === 4 && run.every(same) && !same(shots[i - 4])) {
      suggest(shot.seq, `连续 4 个镜头都是${shot.framing}，画面会显得单调，可以换一个景别`);
    }
  });
  const total = shots.reduce((sum, s) => sum + s.duration, 0);
  const stills = shots.filter(s => s.code_template === 'still');
  const stillSeconds = stills.reduce((sum, s) => sum + s.duration, 0);
  if (stills.length >= 3 && stillSeconds > total * 0.7) {
    suggest(stills[0].seq, `静态运镜占 ${stillSeconds}/${total} 秒。若本片以动作推进，检查关键动作与后果能否在相邻镜头中看清；画卷类作品可保留当前节奏。`);
  }
  // 这里只能检查文字安排，不能据此宣布生成的视频动作流畅。
  const combat = shots.filter(s=>/斩|劈|突刺|横扫|格挡|交锋|对撞|架招|破防/.test(s.action || ''));
  if (combat.length >= 4 && new Set(combat.map(s=>s.duration)).size === 1) {
    suggest(combat[0].seq, `动作镜头全部按 ${combat[0].duration} 秒均分，请按起势、接触、受力与结果重新核对节拍；最短计费时长不等于必须保留时长。这是文字提示，实际节奏仍须播放审核。`);
  }
  for (let i=1;i<shots.length;i++) {
    const previous=shots[i-1], current=shots[i];
    if (current.scene===previous.scene && current.action?.trim() && current.action.trim()===previous.action?.trim() && combat.includes(current)) suggest(current.seq, '相邻动作镜头的动作描述完全相同，请确认局势是否变化，避免跨镜重复架招；有意重复应说明叙事目的。');
  }
  for (const shot of shots) {
    for (const risk of highRiskShotIssues(shot, assets)) suggest(shot.seq, risk, true);
  }
  return issues;
}

// 8 大高风险物理死穴镜头预检（只出建议，不直接阻断已有分镜）。
export function highRiskShotIssues(shot, assets = []) {
  if (!shot || shot.code || shot.code_template) return [];
  const found = [];
  const text = [shot.action, shot.image_prompt, shot.video_prompt].filter(Boolean).join(' ');
  const framing = String(shot.framing || '');
  const camera = String(shot.camera || '');
  if (/镜面|镜子里|照镜子|水面倒影|水面反射|镜中倒影/u.test(text)) {
    found.push('高风险镜头[倒影]：镜子与大面积水面倒影容易物理错乱，建议改用实拍视角或遮挡回避');
  }
  if (/清晰文字|字迹特写|门牌特写|报纸标题|手机屏幕内容|屏幕文字/u.test(text)) {
    found.push('高风险镜头[清晰文字]：视频模型易出现文字乱码，建议改用 Web Motion 代码镜头或定格图文');
  }
  if (/穿针|引线|解纽扣|系鞋带|转笔|穿线|挑刺/u.test(text)) {
    found.push('高风险镜头[精细手部]：双手操控精细小道具易导致手指畸变，建议改用局部遮挡或首尾帧锚定');
  }
  if (/(?:漆黑|暗室|黑屋)[^。；]*(?:走出|推门|步入)[^。；]*(?:刺眼阳光|强日光|烈日)/u.test(text)) {
    found.push('高风险镜头[光影剧变]：单镜内从暗室直接进入强光容易材质脱节，建议拆为两镜或走廊过渡');
  }
  if (/(?:大俯拍|顶拍|垂直俯视)/u.test(framing + ' ' + camera + ' ' + text) && /(?:微表情|眼神变化|眉眼|细微表情|嘴角微扬)/u.test(text)) {
    found.push('高风险镜头[大俯拍面部]：大俯拍角度下五官易被压平，若需看清微表情建议改用斜俯拍或切近景');
  }
  const hasTurn = /转身|回头|背身转|转过身/u.test(text);
  if (hasTurn && Array.isArray(assets) && assets.length) {
    for (const name of shot.characters || []) {
      const char = assets.find(a => a.type === 'character' && a.name === name);
      if (char && /单侧刀疤|左眼刀疤|右眼刀疤|单耳耳环|独眼|左脸疤|右脸疤|单边耳坠/u.test(char.appearance || '')) {
        found.push(`高风险镜头[不对称特征]：角色「${name}」存在单侧特征且本镜含转身动作，模型易镜像翻转，建议明确朝向或锁定首尾帧`);
      }
    }
  }
  return found;
}


// The retake-prone subset of checkBoard, used where nobody reviews the board before spending.
export function boardRisks(shots, assets) {
  const risks = {};
  checkBoard(shots, assets, { risks });
  return risks;
}

// Only deterministic production prerequisites block spending. Timing and editorial
// heuristics remain advice: they cannot establish that an actual render is bad.
export function boardReadiness(shots, assets, script) {
  const blockers = [];
  const add = (seq, code, message) => blockers.push({ seq, code, message });
  const names = type => new Set(assets.filter(a => a.type === type).map(a => a.name));
  const scenes = names('scene'), characters = names('character');
  const pictured = new Set(assets.filter(a => a.type === 'character' && a.image_file).map(a => a.name));
  if (!shots.length) add(0, 'EMPTY_BOARD', '没有分镜');
  for (const [i, shot] of shots.entries()) {
    const seq = shot.seq ?? i + 1;
    const conflict = script && cameraConflict(script,seq,shot);
    if (conflict) add(seq,'SCRIPT_CAMERA',conflict);
    for (const issue of castContinuityIssues(shot, assets)) add(seq, 'CONTACT_CAST', issue);
    if (!Number.isFinite(shot.duration) || shot.duration <= 0) add(seq, 'INVALID_DURATION', '镜头时长必须大于零');
    for (const name of shot.prop_refs || []) if (!assets.some(a => a.type === 'prop' && a.name === name)) add(seq, 'UNKNOWN_PROP', '设定库缺少道具状态「'+name+'」');
    if (!scenes.has(shot.scene)) add(seq, 'UNKNOWN_SCENE', `场景「${shot.scene || '未填写'}」不在设定库中`);
    for (const name of shot.characters || []) if (!characters.has(name)) add(seq, 'UNKNOWN_CHARACTER', `角色「${name}」不在设定库中`);
    if (shot.line && !characters.has(shot.speaker)) add(seq, 'UNKNOWN_SPEAKER', '有台词的镜头必须指定设定库中的说话人');
    if (shot.line && characters.has(shot.speaker) && !(shot.characters || []).includes(shot.speaker) && !explicitVoiceover(shot)) add(seq, 'MISSING_SPEAKER', `说话人「${shot.speaker}」未入画，请加入角色或明确标为画外音`);
    if (!shot.code_template && !shot.code && shot.characters?.length && !shot.action?.trim() && !shot.video_prompt?.trim()) add(seq, 'MISSING_ACTION', '人物镜头缺少动作描述');
    if (!shot.code_template && !shot.code) for (const issue of submissionBlockers(shot,{pictured,onscreen:Boolean(shot.line) && speechMode(shot)==='onscreen'})) add(seq, issue.code, issue.message);
  }
  return { ready: blockers.length === 0, blockers };
}
