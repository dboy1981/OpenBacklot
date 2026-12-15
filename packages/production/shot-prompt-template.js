// The same ordered fields drive the authoring guide, preview and provider payload.
import {batchRule,batchIssues,isBatch,batchQuotes,withoutDialogue,withoutSoundEffects} from './scene-batch.js';
export const videoPromptFields = Object.freeze({
  references: '场景与参考',
  light: '光线',
  camera: '景别与运镜',
  motive: '运镜动机',
  opening: '首帧与起势',
  business: '手上的事',
  action: '动作过程',
  emotion: '情绪起落',
  ending: '镜尾与剧情落点',
  sound: '对白与声音',
  look: '画风与画面要求',
});

// Four expression fields stored on each shot. This one list feeds the schema, the
// authoring guide, the rendered template, the stage check and the edit form.
export const expressionFields = Object.freeze({
  light: '主光方向与来源',
  camera_reason: '运镜动机',
  business: '人物手上的事',
  emotion: '情绪起点与落点',
});
export const expressionLimit = 60;

export const expressionGuide = '【表现力四栏】每个模型镜头另填四个字段，每栏不超过 ' + expressionLimit + ' 字，只写画面里看得见的内容。' +
  'light 写主光从画面哪一侧、由哪个光源照来（窗、门、灯、烛火、屏幕），照亮哪里；同一场戏各镜的光源不变，image_prompt 里的光线与它一致。' +
  'camera_reason 写这次运镜的理由，只选一种：跟随谁的哪个动作、揭示什么信息，或强化哪个情绪转折，并写镜头停在什么画面；固定机位写画面里由哪个动作承担变化。说不出理由的运镜改成固定。' +
  'business 写人物说话或沉默时手上正在做的一件具体的事（倒茶、叠衣、攥着信纸），并在 action 里让它随剧情停顿或变化一次；双手不入画时写手在画外的位置。' +
  'emotion 写成"起点→落点"，两端都是看得见的表现（例如"垂眼抿嘴→抬眼直视"），不写难过、愤怒这类形容词；情绪不变的衔接镜两端写同一个表现。' +
  '没有人物的镜头，business 和 emotion 留空字符串。video_prompt 落实这四栏，不与它们矛盾。';

// What each template section says when a shot has not filled the field yet. Kept to a
// few characters: the platform's own wording must not crowd out the author's.
export function expressionValues(shot) {
  const cast = (shot.characters || []).length > 0;
  const text = key => typeof shot[key] === 'string' ? shot[key].trim() : '';
  return {
    light: text('light') || '沿用本场光线。',
    motive: text('camera_reason') || (/固定|静止|定镜/.test(shot.camera || '') ? '固定机位。' : '只做这一种运镜。'),
    business: text('business') || (cast ? '见动作过程。' : '无人物。'),
    emotion: text('emotion') || (cast ? '见动作过程。' : '无人物。'),
  };
}

// The fields a shot can still be given: a shot with nobody in it has no hands or mood to write.
// 提交稿按原文发出，平台只把 light 和 emotion 接在后面；运镜动机和手上的事发不出去，不必另填。
const unsent = shot => shot.video_prompt?.startsWith(submissionMark) ? ['camera_reason','business'] : [];
export function expressionMissing(shot) {
  if (shot.code || shot.code_template) return [];
  const cast = (shot.characters || []).length > 0;
  return Object.keys(expressionFields).filter(key => !unsent(shot).includes(key) && (cast || !['business','emotion'].includes(key)) &&
    !(typeof shot[key] === 'string' && shot[key].trim()));
}

// Advice only: a code shot has no model performance, and an empty shot has nobody to act.
export function expressionGaps(shot) {
  if (shot.code || shot.code_template) return [];
  const cast = (shot.characters || []).length > 0;
  const text = key => typeof shot[key] === 'string' ? shot[key].trim() : '';
  const gaps = [];
  if (!text('light')) gaps.push('没有写主光方向与来源（light）');
  else if (!/[左右侧逆顶背前后上下]|正面|窗|门|灯|烛|火|日|月|屏|天光/.test(text('light'))) gaps.push('light 没有写光从哪一侧或哪个光源来');
  const skip = unsent(shot);
  if (!skip.includes('camera_reason') && !text('camera_reason')) gaps.push('没有写运镜动机（camera_reason）');
  if (!skip.includes('business') && cast && !text('business')) gaps.push('没有写人物手上的事（business）');
  if (cast && !text('emotion')) gaps.push('没有写情绪起点与落点（emotion）');
  else if (cast && !/→|->|—>|转为|变为|变成|从.+到/.test(text('emotion'))) gaps.push('emotion 只写了一个状态，请写成"起点→落点"');
  for (const key of Object.keys(expressionFields)) {
    if ([...text(key)].length > expressionLimit) gaps.push(expressionFields[key] + '超过 ' + expressionLimit + ' 字');
  }
  return gaps;
}

// One length standard for every guide, schema and rule check.
// 只有上限，没有下限：字数下限会逼着短镜头注水。按字段交稿的 video_prompt 上限跟着镜长走。
export const promptLimits = Object.freeze({firstFrame:[0,120], video:[0,200], videoPerSecond:25, submission:5000});
export const videoPromptCap = (duration) => Math.min(promptLimits.video[1], Math.max(60, Math.round((Number(duration) || 0) * promptLimits.videoPerSecond)));

// Rules for the single paragraph actually sent to the video model. The same list
// feeds the authoring guide, the agents and the rule check below.
export const submissionMark = '【Seedance提交稿】';
export const submissionRules = Object.freeze([
  '格式：video_prompt 首行写' + submissionMark + '；连场按下文时间码格式分行，单镜正文按以下顺序写：起幅 → 运镜 → 动作 → 对白 → 停点 → 画风与声音。全文不超过 ' + promptLimits.submission + ' 字。',
  '镜头数量：同场连续的镜头可分拍或合并成连场镜头（见“连场”一条），逐镜写“镜头N【景别】”；单镜写明最后停在哪个景别；只有剧本要求段内切换时才写切点，逐个写明切到什么画面。',
  '起幅：只写第一帧已经成立的状态（谁已经抓着什么、谁已经在哪里），用"已经""仍"这类词；伸手、扑、探这些动作放到起幅之后写。',
  '角色接戏：转身、遮挡后再入画或多人交错时，用各人在当前景别能看清的一处特征接回同一个人。近景看脸，侧背面看发型轮廓或肩颈，局部只写可见袖口和配饰。换装写清剧情节点，同场湿痕与破口随动作延续。',
  '站位：选场景中一个固定实物，用一两句建立本段人物关系，再按因果写动作、反应和结果。连场切换景别时沿用同一个参照。',
  '人物：有定妆参考的角色每次写"角色名@图片N"，N 取本镜实际附件的顺序。无对应图片的角色用设定名；初排尚无附件清单时先写设定名，有清单后补齐提交稿图号；不用他、她、它，也不单独用父亲、母亲这类称呼指代。',
  '接触：剧情依赖左右手或不同握点时，点清谁用哪只手抓住谁。只在接触变化或换机位容易认错时补一句；详细朝向和双手占用留在全场统筹中核对。',
  '上下关系：用同一实物说明谁在上、谁在下、谁拉着谁，例如一人趴在崖边，另一人悬在崖下。',
  '机位：有高低关系的镜头不用垂直俯拍和主观视角，画面里没有地平线时观众会把画面上方读成高处；用侧面机位，让崖沿或台沿横在画面里、下方悬空，重力一眼看得出。',
  '篇幅：接触镜头一镜两个人、一个接触、两个节拍，正文尽量不超过 300 字，约束越多丢得越多；不写模型不执行的朝向（"面朝崖壁"），改写看得见的结果（"只看见后背和辫子"）；不写这个机位看不见的东西。',
  batchRule,
  '接上一镜：同场、同机位、有共同人物、动作直接接续的镜头，首帧来源写 previous_tail，平台在上一镜当前版本就绪后取它的最后一帧作起幅送进视频模型，文字只写从这个画面往后的动作；换了机位、景别或隔了时间的不接尾帧，按新构图用文字写起幅。首帧图默认不另画。',
  '悬空或受力时，选能看见的支点或受力变化交代结果，例如脚踝勾住岩缝，上半身被带出崖边。',
  '对白：原句逐字写进花括号，紧跟说话人和当下反应，写明谁开口，例如“林夏@图片1 抬起头说{你怎么来了}”。花括号里只放要说出口的原话，语气和表情写在花括号外、台词之前；需要外语或口音时在说话人前写明语言。说话人的名字紧贴台词：说话人和花括号之间不夹别的角色名，前一句提到了别人就另起一句，以说话人的名字开头再接台词，否则模型会让离台词最近的那个人开口。',
  '声音符号：台词用 {}，音效用 <>（例如<远处传来钟声>），确需音乐时用 ()（例如(背景音乐：舒缓的钢琴声)）。这三种符号只作这三种用途，角色名、道具名不加尖括号。字幕默认不出，栏目标记仍用【】。',
  '停点：最后一句写镜头结束时的画面，带出下一镜要接的状态，不写"切出时"。动作做完就结束，不为停点另留时间；需要定住构图时，写一处还在动的细节（风吹着头发或衣摆、碎石落下、胸口起伏）。',
  '节拍：按“看见或听见什么、身体怎么反应、接着做什么”的先后写动作，人物是被事情推着动，不是摆好姿势等镜头；主要动作占满时长，不把后半段写成保持不动。有情绪的人至少有一刻脸朝镜头，景别容得下这张脸。',
  '有戏可看：有人物的镜头至少让一张脸入画，并在动作里写一处看得见的表情变化（咬牙、眼睛睁大、嘴唇发抖）；只拍手、手臂或背影的局部镜头不超过 3 秒，或在段内带到脸。需要运镜时写推近、跟随或轻微手持，速度跟着动作走。',
  '否定句：人物、动作和构图尽量写成可见状态，全稿最多两处画面否定。成片交付约束可直接写“无字幕、无水印”；要挡掉某样东西就换景别或机位。无对白的镜头写“没有台词”即可，不写“所有人闭着嘴”，喘气、咬牙和喊不出声的张嘴都是表演。',
  '光线：同一场戏的每个镜头用同一句光线（硬光还是软光、光从哪来、天气），写在 light 栏；特写用材质视图时尤其要写，它不带光向。',
  '平台代写：light 和 emotion 两栏、场景锁定词由平台接在画面描述后面发给视频模型，正文里不用重复；人物造型只照定妆照，有定妆图的角色正文里不写发色、胡须、脸型和衣服的颜色款式，哪怕是照着设定文字抄的；正文不另写与定妆照不同的发型服装；camera_reason 和 business 两栏提交稿不发，可以不填，运镜理由和人物手上的事直接写进正文。',
  '返修：先列出本版拍对和拍错的地方；局部措辞出错时保留已拍对的描述；机位遮住支撑、方向读反或同项连续两次失准时，改机位。修改原因写清对应缺陷，重新核对改动影响的支撑、双手和接触点。退回时提交的修正稿也要是带首行标记的完整提交稿。',
]);
export const submissionGuide = 'Seedance 提交稿规则：' + submissionRules.map((rule,i)=>(i+1)+'. '+rule).join('');

const STILL_MOVING = /风|飘|摆动|晃|发抖|颤|喘|呼吸|起伏|打滑|滑落|滑动|碎石|落石|滴|流淌|眨|火光|烟|雾气(?:翻|涌|流)|翻涌/;

// A submitted paragraph is sent as written, so the two expression fields that are safe to
// add travel behind it. Hands stay in the author's own wording: a second description of a
// grip is how a hand gets lost.
export function submissionExpression(shot, body = '') {
  const text = key => typeof shot[key] === 'string' ? shot[key].trim().replace(/[。.]$/, '') : '';
  const light = text('light'), emotion = text('emotion');
  const microActing = text('micro_acting'), ambientMotion = text('ambient_motion');
  // 有台词的镜头，表演这一句里不能出现别的角色名：“随后转身盯住 Jack 沉声发问”会被模型读成 Jack 在发问，
  // 两张嘴一起动。把别的角色名脱敏替换为“对方”保留完整微表情变化，再补明只有说话人开口，不再整句丢弃表演。
  const speaker = typeof shot.speaker === 'string' ? shot.speaker.trim() : '';
  const speaking = Boolean(speaker && typeof shot.line === 'string' && shot.line.trim() && shot.speech_mode !== 'voiceover');
  const others = (Array.isArray(shot.characters) ? shot.characters : []).filter(name => name && name !== speaker).sort((a, b) => b.length - a.length);
  const desensitize = raw => {
    let out = raw;
    for (const name of others) {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(`\\s*${esc}\\s*`, 'gu'), '对方');
    }
    return out.replace(/对方{2,}/g, '对方').trim();
  };
  const crossed = speaking && others.some(name => emotion.includes(name));
  const safeEmotion = crossed ? desensitize(emotion) : emotion;
  const beats = safeEmotion.split(/\s*(?:→|->|—>)\s*/).filter(Boolean);
  const emotionBody = safeEmotion
    ? (beats.length === 2 ? '先是' + beats[0] + '，随后' + beats[1] : safeEmotion)
    : '';
  const safeMicro = microActing ? (speaking ? desensitize(microActing) : microActing) : '';
  return [
    light && !body.includes(light) && '光线：' + light + '。',
    crossed
      ? '表演：' + (emotionBody ? emotionBody + '；' : '') + '全程只有' + speaker + '在说话。'
      : emotionBody && !body.includes(emotion) && '表演：' + emotionBody + '。',
    safeMicro && !body.includes(microActing) && !emotion.includes(microActing) && '微表情：' + safeMicro + '。',
    ambientMotion && !body.includes(ambientMotion) && '环境微动态：' + ambientMotion + '。',
  ].filter(Boolean);
}

// 视频模型只认画面里要有的东西。下面两项对所有画风都适用，台词里的词不算。
const SPOKEN = /“[^”]*”|"[^"]*"|「[^」]*」|\{[^{}]*\}/gu;
// 只豁免完整的输出约束，避免把“不要字幕挡住角色”之类的画面描述一起吞掉。
const OUTPUT_CONSTRAINT = /(?:不要(?:生成|添加|出现)?|避免(?:生成|添加|出现)?|不出现|不能出现|不许(?:出现|生成|添加)?|没有|无)(?:任何)?(?:字幕|水印|logo)(?:[、和或](?:字幕|水印|logo))*(?=[，。；、,.!！?？;\s]|$)/giu;
const visualDescription = text => String(text || '').replace(SPOKEN, '。').replace(OUTPUT_CONSTRAINT, '。');
// 否定写法：“没有台词、没有配乐”是平台自己的声音约定，不算。
const NEGATIVE = /不张嘴|不开口|不看镜头|不要[^，。；、\s]{1,8}|不能出现|不出现|不入画|没有(?!台词|对白|配乐|音乐|字幕|人声|任何人声|人说话)[^，。；、的\s]{1,6}(?=[，。；、\s]|$)/gu;
export const negativeFix = '改写成画面里要有的东西：“不回头”写“一直看着前方”，“不看镜头”写“视线落在某人脸上”，“没有云”写“晴朗的天空”';
export const negativePhrases = text => [...new Set(visualDescription(text).match(NEGATIVE) || [])];
// 看不见的氛围词：模型画不出来，还占字数。
const UNSEEN = /营造出?[^，。；]{0,12}(?:氛围|气氛|景象|意境|感觉)|[^，。；、\s]{1,6}的(?:氛围|气氛|意境)(?!感)|宁静而庄严|内在的?美丽?|令人[^，。；、\s]{2,6}|让人感到[^，。；、\s]{1,8}|充满[^，。；、\s]{1,6}感|象征着?[^，。；、\s]{1,8}|诉说着?[^，。；、\s]{1,8}/gu;
export const unseenFix = '删去这些词，把情绪落到看得见的表情、动作和光线上';
export const unseenWords = text => [...new Set(String(text || '').replace(SPOKEN, '').match(UNSEEN) || [])];

// 提交稿按原文发给视频模型，这三样写错了平台补不回来，所以拦住送审和出片：
// 指代词（模型分不清指谁）、没带图号的角色名（对不上定妆图）、台词没有逐字写入（口型和原句对不上）。
// pictured 是有定妆图的角色名：没有图的群体角色（族人、路人）没有图号可写，不要求。
export function submissionBlockers(shot, {onscreen = false, pictured = null} = {}) {
  const text = shot.video_prompt || '';
  if (!text.startsWith(submissionMark)) return [];
  const body = text.slice(submissionMark.length).trim();
  const found = [];
  // Mask longer names first so 酋长 is not counted inside 酋长夫人.
  let rest = withoutDialogue(body);
  // 只听得见的提法不是入画：【声音】一栏，以及“霸王龙的吼声”“酋长夫人的惊叫”。
  const heard = '的[^，。；、\\n]{0,4}(?:声|吼|叫|喊|哭|笑|鸣|嚎|喘)';
  let seen = withoutSoundEffects(rest.replace(/【声音】[^\n【]*/gu, ''));
  const bare = [];
  // 视频提交会把「角色名@图片N」和「角色名（图片N）」都换成实际附件序号。文字关认同一套，
  // 避免括号写法过了关、提交视频时才报缺图号。
  const tagged = '(?:@图片[0-9]+|[（(]图片[0-9]+[）)])';
  for (const name of [...(shot.characters || [])].sort((a,b)=>b.length-a.length)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    seen = seen.replace(new RegExp(escaped + heard,'gu'), '');
    if ((!pictured || pictured.has(name)) && new RegExp(escaped + '(?!' + tagged + ')','u').test(seen)) bare.push(name);
    seen = seen.replace(new RegExp(escaped + '(?:' + tagged + ')?','gu'), '');
    rest = rest.replace(new RegExp(escaped + '(?:' + tagged + ')?','gu'), '');
  }
  if (bare.length) found.push({code:'SUBMISSION_TAG', message:'提交稿里有没带图号的角色名：' + bare.join('、') + '。每次提到都写"角色名@图片N"'});
  // 其他、吉他、他人、他乡不是在指某个角色。
  const pronoun = /(?<![其吉])[他她它](?![人乡])/u.exec(rest);
  if (pronoun) found.push({code:'SUBMISSION_PRONOUN', message:'提交稿里用了"' + pronoun[0] + '"，请换成带图号的角色名'});
  if (onscreen && shot.line && !body.includes(shot.line) && !(isBatch(body) && batchQuotes(body).join(' ') === shot.line)) found.push({code:'SUBMISSION_LINE', message:'提交稿里没有逐字写入本镜台词「' + shot.line.slice(0,30) + '」，请把原句写进花括号'});
  return found;
}

const HEARD_MENTION = '的[^，。；、\\n]{0,4}(?:声|吼|叫|喊|哭|笑|鸣|嚎|喘)';
const TAGGED_SUFFIX = '(?:@图片[0-9]+|[（(]图片[0-9]+[）)])';
const PROTECTED_SEGMENT = /(\{[^}]*\}|“[^”]*”|「[^」]*」|"[^"]*"|<[^>]*>|【声音】[^\n【]*)/gu;

/**
 * 为提交稿正文里缺少图号且已挂载定妆/参考图的角色名自动补全或同步 `@图片N`。
 * 保留对白（`{}` / `“”` / `「」` / `""`）、音效尖括号、【声音】和“某人的叫声”原文不改。
 */
export function syncPromptImageTags(prompt, references = []) {
  if (typeof prompt !== 'string' || !Array.isArray(references) || !references.length) return prompt;
  const leadingLen = prompt.length - prompt.trimStart().length;
  const trimmed = prompt.slice(leadingLen);
  if (!trimmed.startsWith(submissionMark)) return prompt;
  const indexOf = new Map();
  for (const [idx, ref] of references.entries()) {
    if (!ref?.name) continue;
    if (ref.role === 'portrait' && !indexOf.has(ref.name)) indexOf.set(ref.name, idx + 1);
  }
  for (const [idx, ref] of references.entries()) {
    if (!ref?.name) continue;
    if (ref.role === 'sheet' && !indexOf.has(ref.name)) indexOf.set(ref.name, idx + 1);
  }
  if (!indexOf.size) return prompt;
  const names = [...indexOf.keys()].sort((a, b) => b.length - a.length);
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const heardRe = new RegExp(`^${HEARD_MENTION}`, 'u');
  const matcher = new RegExp(`(${names.map(esc).join('|')})(${TAGGED_SUFFIX})?`, 'gu');
  const prefix = prompt.slice(0, leadingLen);
  const head = trimmed.slice(0, submissionMark.length);
  const rest = trimmed.slice(submissionMark.length);
  const rewritten = rest.split(PROTECTED_SEGMENT).map((part, i) => {
    if (!part || i % 2 === 1) return part;
    return part.replace(matcher, (match, name, existingTag, offset, str) => {
      if (!existingTag && heardRe.test(str.slice(offset + name.length))) return match;
      return `${name}@图片${indexOf.get(name)}`;
    });
  }).join('');
  return prefix + head + rewritten;
}

/**
 * 移除指定角色在提示词中的 `@图片N` / `（图片N）` 标记（用于人格隐私降级剥离人物参考图时）。
 */
export function stripPromptImageTags(prompt, names = []) {
  if (typeof prompt !== 'string' || !names?.length) return prompt;
  const uniq = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!uniq.length) return prompt;
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matcher = new RegExp(`(${uniq.map(esc).join('|')})${TAGGED_SUFFIX}`, 'gu');
  return prompt.replace(matcher, '$1');
}

// Advice for a submitted paragraph; an ordinary structured shot returns nothing.
export function submissionIssues(shot, limit) {
  const text = shot.video_prompt || '';
  if (!text.startsWith(submissionMark)) return [];
  const body = text.slice(submissionMark.length).trim();
  const found = [];
  for (const issue of batchIssues(shot, body, limit)) found.push(issue);
  if (/切出时/.test(body)) found.push('提交稿写了"切出时"，模型会把它当成另一个镜头；请在最后一句直接写镜头结束时的画面');
  const opening = /起幅[：:]([^。]*)。/.exec(body)?.[1] || '';
  const moving = /伸下|伸来|探手|正在|开始|猛地|突然/.exec(opening);
  if (moving) found.push('起幅里写了"' + moving[0] + '"这类动作，请只写第一帧已经成立的状态');
  const loose = /[左右双]手(?:仍|始终|一直)?不松(?=[，。；、])/u.exec(body);
  if (loose) found.push('提交稿里的"' + loose[0] + '"没有写抓着谁的什么，请写全');
  // A held frame with nothing left moving renders as a freeze for the rest of the shot.
  const hold = body.slice(Math.max(0, body.lastIndexOf('镜头停在')));
  if (body.includes('镜头停在') && !STILL_MOVING.test(hold)) found.push('停点里没有写任何持续的动作，画面后半段会定住；请写一处一直在动的细节（风、呼吸、打滑的手指、落石）');
  // 否定句堆得越多，模型丢得越多，人也被挤出画面。
  const negatives = visualDescription(body).match(/看不到|看不见|不许|不能出现|不出现|不入画|没有[^，。；]{0,12}(?:入画|出现)|不跪|不蹲|不起身|之外[，。；]/gu) || [];
  if (negatives.length > 2) found.push('提交稿里有 ' + negatives.length + ' 处否定写法（' + [...new Set(negatives)].slice(0,4).join('、').replace(/[，。；]/g,'') + '），请用可见姿态、景别或机位交代画面，全稿最多两处画面否定');
  const people = (shot.characters || []).length;
  if (people && /所有人闭着嘴/.test(body)) found.push('提交稿写了“所有人闭着嘴”，人物会面无表情；无对白写“没有台词”即可，并写一处看得见的表情变化');
  if (people && !/脸|表情|眼|眉|嘴|咬牙|目光|视线|神情/.test(body.replace(/看不到[^。]*。/gu,'').replace(/所有人闭着嘴|只有[^，。]*开口/gu,'')) && !(shot.emotion || '').trim()) found.push('提交稿和 emotion 栏都没有写脸或表情，这一镜没有表演；请让一张脸入画并写出看得见的变化');
  // 按秒排的最后一段只有“仍、盯住、保持”，后半段就是定格。
  const timed = [...body.matchAll(/(\d+(?:\.\d+)?)\s*[–—\-~至到]\s*(\d+(?:\.\d+)?)\s*秒[：:]([^。]*)。/gu)];
  const lastBeat = timed.at(-1);
  if (timed.length > 1 && lastBeat && Number(lastBeat[2]) - Number(lastBeat[1]) >= 1.5 && /仍|保持|盯住|不动|停住/.test(lastBeat[3]) && !/猛|扑|探|拽|拉|推|滑|抓|攥|转|抬|落|裂|喊|冲|踩|松|沉|迈|甩|扯|举|缩|倒|爬|撑/.test(lastBeat[3].replace(/仍[^，；]*[，；]?/gu,''))) found.push('提交稿最后一段（' + lastBeat[1] + '–' + lastBeat[2] + ' 秒）只写了保持不动，后半段会定住；请让主要动作占满大半时长，写出两到三步变化');
  if ([...body].length > promptLimits.submission) found.push('提交稿有 ' + [...body].length + ' 字，超过 ' + promptLimits.submission + ' 字上限，请删去与本镜无关的描述');
  return found;
}

export const actionEffectsPromptGuide =
  '打斗镜头（含 Vidu Q3）按本镜实际附件写：角色图对应人物外观，场景图对应固定地标。提供首尾帧时，按两帧可见的站位和朝向写清中间的连续动作；只有角色图时，用文字交代起幅和收势。把速度变化和跟拍时机写在引发它们的动作上。' +
  '特效镜头（含海螺 H3）把出现时刻、起点、扩散方向、对场景的影响和切出时的余效写进对应节拍。动作与特效分开写稿时，沿用作者的镜号、切点、运镜、对白和时长，让两段在同一地标、同一动作进度上接起来。按已有分镜格式交稿，生成渠道以项目实际配置为准。';

export const videoPromptGuide = '统一分镜提示词模板：' + Object.values(videoPromptFields).join(' → ') +
  '。按字段交稿，栏目标题和顺序由系统生成。image_prompt 只写首帧可见状态；action 与 video_prompt 写动作起点、变化、受力和结果；时间码只用于分拍镜头；镜尾写可见状态；对白逐字填 line 并标 speaker、speech_mode。' +
  '全项目只有这一套模板；仅【Seedance提交稿】需按时间先后连成一段（对白写在停点前）。' +
  '只写画面可见内容：不用否定词（“不回头”写“一直看着前方”）和看不见的氛围词（对应 P06、P07）。' +
  '字数：只有上限，写清楚就停，不为凑字数加描写。首帧 image_prompt 不超过 ' + promptLimits.firstFrame[1] + ' 字；按字段交稿的 video_prompt 每秒约 ' + promptLimits.videoPerSecond + ' 字、最多 ' + promptLimits.video[1] + ' 字；提交稿上限 ' + promptLimits.submission + ' 字（多人接触、悬空或受力镜头用提交稿）。' + expressionGuide + submissionGuide;

// Contact shots are where a loose paragraph most often loses a hand or a person.
export function wantsSubmission(shot) {
  const text = [shot.action, shot.video_prompt].filter(Boolean).join(' ');
  return (shot.characters || []).length > 1 && Boolean(shot.video_prompt?.trim()) && !shot.video_prompt.startsWith(submissionMark) &&
    /抓住|抓着|拽|搀扶|托住|扛|拖动|拉住|拉着|拉起|推开|推倒|接住|滑脱|坠落|悬空|吊在|吊着/.test(text);
}

export function renderVideoPrompt(values) {
  return Object.entries(videoPromptFields).map(([key, label]) => {
    const value = values[key];
    if (typeof value !== 'string' || !value.trim()) throw new Error('分镜提示词缺少栏目：' + label);
    return '【' + label + '】' + value.trim();
  }).join('\n');
}

const PROP_PICKUP_RE = /(?:拿起|端起|拔出|掏出|打开)(?:桌上|怀里|口袋|手里|地上)?(?:的|那[把只个封瓶本])?([\u4e00-\u9fa5]{1,4}?(?:茶杯|水杯|杯子|信封|钥匙|折扇|短刀|长剑|手机|笔记本|药瓶|文件|印章))/u;
const SILENT_MOUTH_CLOSED_RE = /闭口|闭嘴|不说话|嘴唇闭合|自然闭合|双唇闭合|抿嘴|沉默|无台词|没有台词/u;

/**
 * 高频模型 Bug 静态自检（仅输出建议文案，不阻断已有分镜）。
 */
export function promptBugIssues(shot) {
  if (!shot || shot.code || shot.code_template) return [];
  const found = [];
  const written = [shot.image_prompt, shot.video_prompt].filter(Boolean).join('。');
  const plain = written.replace(/[“"「{][^”"」}]*[”"」}]/gu, '');
  const people = (shot.characters || []).length;

  const anthro = /(?:可爱|微笑|调皮|开心|愤怒|哭泣|眨眼)的(?:云朵?|月亮|太阳|风|大树|石头|海浪)/u.exec(plain);
  if (anthro) {
    found.push(`提示词含拟人词「${anthro[0]}」，易让物体长出五官，建议改为纯物理光影与形态描述`);
  }
  const vagueCount = /(?:好几|数|若干|一堆)(?:封|张|把|个|本|只|枚|块)(?:信|信封|纸|杯子|钥匙|硬币|文件)/u.exec(plain);
  if (vagueCount) {
    found.push(`道具数量模糊「${vagueCount[0]}」，建议改为确切数量，避免生成过程增减穿帮`);
  }
  if (people >= 2 && /(?:众人|几个人|所有人|大家)(?:同时|一起|齐刷刷)/u.test([shot.action, plain].filter(Boolean).join(' '))) {
    found.push('多人同框写了同时齐步动作，易产生木偶感，建议改写为有先后时间差的错落反应');
  }
  if (people >= 1 && (!shot.line?.trim() || shot.speech_mode === 'voiceover') && /特写|近景/u.test(shot.framing || '') && plain && !SILENT_MOUTH_CLOSED_RE.test(plain)) {
    found.push('无对白人物近景/特写未声明闭口，模型易默认瞎张嘴，建议写明“没有台词”');
  }
  const pickup = PROP_PICKUP_RE.exec(shot.action || '');
  if (pickup && shot.image_prompt?.trim()) {
    const prop = pickup[1];
    const inRefs = (shot.prop_refs || []).some(p => p.includes(prop));
    if (!inRefs && !shot.image_prompt.includes(prop)) {
      found.push(`动作涉及取用「${prop}」，但首帧描述与 prop_refs 未体现，建议在首帧写明可见该道具，避免凭空变出`);
    }
  }
  if (/固定|静止|定镜/u.test(shot.camera || '') && /坐着不动|站着不动|静静站着|静止不动/u.test(plain) && !/风|雨|云|光|影|闪烁|飘|摇|眨|呼吸|抖|走过|车流|人群/u.test(plain)) {
    found.push('固定机位且主体静止时缺少环境微动态，易像静态幻灯片，建议补充风吹、光影晃动或背景动态');
  }
  return found;
}

// 首行标记只给作者和检查用，视频模型不需要看到。图号补齐（syncPromptImageTags）认这个标记，所以放在它之后去掉。
export const withoutSubmissionMark = (prompt) => String(prompt ?? '').replace(new RegExp('(^|\\n)[ \\t]*' + submissionMark.replace(/[【】]/g, '\\$&') + '[ \\t]*\\n?'), '$1');

// 把作者按约定没有写进正文的内容接上：本镜的光线和表演（light、emotion 两栏）、场景锁定词。
// 正文里已经写了同一句的不重复。
export function videoRequestText(body, shot, {sceneLock = ''} = {}) {
  const text = String(body || '').trim();
  const lock = String(sceneLock || '').trim().replace(/[。.]$/, '');
  const extra = [...submissionExpression(shot, text), lock && !text.includes(lock) && '场景固定不变的地标与材质：' + lock + '。'].filter(Boolean);
  return extra.length ? text + '\n' + extra.join('') : text;
}
