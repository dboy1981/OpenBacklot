// 把设定库里的角色，整理成给图像模型和视频模型看的人物说明。
// 这些模型只看得到发给它的这一段文字，所以要做到三件事：
// 1. 性别和年龄必须明说。设定里的"外貌"常常只写身材和服装，性别藏在别处（大纲里的"女主"、音色里的"女声"），
//    不说的话模型会自己猜，在刑场、战场这类场景里经常猜成男性。
// 2. 只给和画面有关的内容。性格、音色、口头禅对出图没有帮助，还会带进不该出现的东西。
// 3. 外貌里写了多个阶段的服装时，只给当前这一集穿的那一套，不能把后面几集才换的衣服也发过去。
// 不读数据库：需要大纲里的人物定位来判断性别时，由调用方把大纲（outlines.data，对象或 JSON 文本）传进来。

const FEMALE = /女性|女子|女人|女孩|女童|女声|少女|妇人|姑娘|女主|女配|她/g;
const MALE = /男性|男子|男人|男孩|男童|男声|少年郎|男主|男配|他(?!们)/g;
const count = (text, pattern) => (text.match(pattern) || []).length;

// "女性"、"男性"，判断不出来时返回空字符串。outline 可选：设定本身分不出时再看大纲里对这个人物的定位
export function genderOf(asset, outline = null) {
  if (!asset || asset.type !== 'character') return '';
  // 外貌按要求以性别开头（"女，27 岁，……"）时，直接以它为准
  const lead = /^\s*(?:外貌：)?\s*([男女])(?:性)?\s*[，,、；;。\s]/.exec(asset.description || '');
  if (lead) return lead[1] === '女' ? '女性' : '男性';
  // 先看设定本身（外貌、性格、音色都算），分不出来再看大纲里对这个人物的定位
  let text = asset.description || '';
  let female = count(text, FEMALE);
  let male = count(text, MALE);
  if (female === male && outline) {
    const data = typeof outline === 'string' ? JSON.parse(outline) : outline;
    const person = data?.characters?.find((c) => c.name === asset.name);
    text = person ? `${person.role} ${person.description}` : '';
    female += count(text, FEMALE);
    male += count(text, MALE);
  }
  return female > male ? '女性' : male > female ? '男性' : '';
}

// 设定里"外貌"那一段的原文
export const appearanceOf = (asset) => (/外貌：(.+)/.exec(asset.description)?.[1] || (asset.description || '').split(/(?:^|\s)(?:锁定词|性格|音色|口头禅)[：:]/u)[0]).trim();

// 年龄，例如"27 岁""25–40 岁"；没写就是空字符串
export function ageOf(asset) {
  const match = /(\d{1,3})(?:\s*[—–\-~至到]\s*(\d{1,3}))?\s*岁/.exec(appearanceOf(asset));
  if (!match) return '';
  return match[2] ? `${match[1]}–${match[2]} 岁` : `${match[1]} 岁`;
}

// 性别、年龄和年龄段，写成一句短的说明，例如"女性，27 岁""男性，8 岁，儿童"
export function profileOf(asset, outline = null) {
  const gender = genderOf(asset, outline);
  const age = ageOf(asset);
  const years = Number.parseInt(age, 10);
  // 成年人不用特别说明；孩子和老人不说的话，模型常常画成青年
  const group = !age || age.includes('–') ? '' : years < 13 ? '儿童' : years < 18 ? (gender === '女性' ? '少女' : gender === '男性' ? '少年' : '未成年') : years >= 60 ? '老年' : '';
  return { gender, age, text: [gender, age, group].filter(Boolean).join('，') };
}

const STAGE = /第\s*(\d+)\s*(?:[—–\-~至到]\s*(\d+)\s*)?集\s*(起|开始|之后|以后|后)?/;
const EARLY = /现代为|穿越初期|初期|最初|起初|开场/;
// 只在某个特定情节里才有的样子（没写是第几集的）：平时出图不该带上，真到了那场戏，由镜头的画面描述来写
const SITUATIONAL = /祭天|终局|结局|尾声|事败后|被捕后|被擒后|获救时|潜入|行动时|受刑后|昏迷时/;

// 外貌里和第 episode 集有关的部分：去掉后面几集才出现的造型；已经换了新造型的，去掉最初的那一套。
// 按句子取，不在句子中间截断。limit 是字数上限。
export const appearanceFor = (asset, episode, limit = 200) => stageText(appearanceOf(asset), episode, limit);

function stageClauses(source, episode) {
  const clauses = source.split(/(?<=[。；;])/).map((clause) => clause.trim()).filter(Boolean);
  let changed = false; // 到这一集为止，有没有换过造型
  const kept = clauses.filter((clause) => {
    const stage = STAGE.exec(clause);
    if (!stage) return !SITUATIONAL.test(clause);
    if (!episode) return true;
    const from = Number(stage[1]);
    // "第 2 集起""第 4 集……此后"是从那一集一直延续下去；只写"第 7 集"就是只在那一集
    const open = stage[3] || /此后|之后|以后|起/.test(clause.slice(stage.index + stage[0].length));
    const to = stage[2] ? Number(stage[2]) : open ? Infinity : from;
    if (episode < from || episode > to) return false;
    if (open && from > 1 && /换|改穿|穿/.test(clause)) changed = true;
    return true;
  }).filter((clause) => !(changed && EARLY.test(clause) && !STAGE.test(clause)));
  return kept;
}

// 出设定图用：同样按集数取外貌，但认人的特征排在前面。
// 外貌原文常常先写衣服，按字数截断时眉眼、痣疤会被截掉，定妆照就只剩衣服可认。
// 排序：性别年龄 → 脸、发、肤与标记 → 身形 → 穿戴与其他；同一档内保持原文顺序。
export const FACE_ANCHOR = /脸|眉|眼|鼻|唇|嘴|下颌|下巴|颧|额|酒窝|痣|疤|雀斑|胎记|皱纹|法令纹|胡|须|肤|发|鬓|刘海|辫|髻|耳/;
const BODY_ANCHOR = /身高|身形|身材|体型|体格|肩|颈|腰身|骨架|头身|个子|魁梧|纤瘦|清瘦|偏瘦|微胖|壮实/;
export function appearanceForImage(asset, episode, limit = 320) {
  const rank = (clause) => /\d+\s*岁|^[男女][，,、\s]|^(?:男|女)性/.test(clause) ? 0
    : FACE_ANCHOR.test(clause.replace(/发光|出发|发现|发出/g, '')) && !/^(?:常|平时|日常)?(?:穿|身着|身穿|身披|披着|外罩|头戴|腰间|腰系|手持)/.test(clause) ? 1
    : BODY_ANCHOR.test(clause) ? 2 : 3;
  const ordered = stageClauses(appearanceOf(asset), episode).map((clause, i) => [rank(clause), i, clause])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, , clause]) => clause.replace(/[；;]$/, '。'));
  let text = '';
  for (const clause of ordered) {
    if (text && text.length + clause.length > limit) break;
    text += clause;
  }
  return text.slice(0, limit + 60).replace(/[；;，,]$/, '。');
}

function stageText(source, episode, limit) {
  let text = '';
  for (const clause of stageClauses(source, episode)) {
    if (text && text.length + clause.length > limit) break;
    text += clause;
  }
  return text.slice(0, limit + 60).replace(/[；;，,]$/, '。');
}

// ---------- 造型锁定词 ----------
// 跨镜头穿帮多数不在脸上，而在衣服上：同一件袍子，这个镜头是灰青，下个镜头成了深蓝。
// 做法是给每个造型定一句固定的短语，原样写进这个人物出场的每一条首帧和视频提示词，一个字都不改。
// 设定里有"锁定词：……"这一行就用它（换造型的写成"第 N 集起……"，和外貌一样按集数取）；
// 没有这一行时，从外貌里取讲穿戴的那几个分句——同一集里每次取到的都一样，同样起到锁定的作用。
const LOCK_LIMIT = 48;
const WEAR = /穿|身着|身披|披着|外罩|束着|系着|戴着|头戴|腰挂|腰系|腰间|佩|衣|袍|裙|衫|甲|铠|裤|靴|鞋|履|冠|簪|钗|巾|氅|斗篷|西装|大衣|外套|礼服|制服|衬衫|毛衣|围巾|帽|耳饰|耳环|项链|眼镜/;

export const explicitLock = (asset) => (/^锁定词：(.+)$/m.exec(asset?.description || '')?.[1] || '').trim();

// 没有人的衣服可换的角色：龙、兽、法相、宠物。给它们拼“穿着”“不照图片里的衣服”，等于让模型丢掉参考图的外观；
// 定妆照按人画成“正面半身、一个人”，设定检查还会要求补脸部锚点。
// 2026-12-03 前只认名字里的“龙兽虎狼”和“鳞片、四足”这类体表词，又让任何衣物词压过去：
// “小野猪”“黑色竖鬃”认不出，“穿绿背心的熊猫”“头戴骨冠的巨兽”被当成人。
// 现在按外貌第一句定物种：那句写的是人（男、女、几岁、少年……）就是人，写的是动物就是动物，衣物不再改判。
const HUMAN_WEAR = /衣|袍|裙|衫|甲|铠|裤|靴|鞋|履|冠|簪|钗|巾|氅|斗篷|西装|大衣|外套|礼服|制服|衬衫|毛衣|围巾|帽/;
const CREATURE_NAME = /龙|兽|蛇|鹰|凰|凤|虎|狼|豹|狮|熊|鹤|鹏|蛟|蟒|妖|灵|禽|虫$/;
const CREATURE_BODY = /四足|鳞片|利爪|兽爪|长尾|羽翼|双翼|鸟喙|兽蹄|鬃毛|皮毛|没有衣|无衣|不着衣|不穿衣服/;
const HUMAN_SUBJECT = /^(?:男|女)|男性|女性|男子|女子|男人|女人|\d+\s*岁|[十几]+岁|少年|少女|青年|中年|老人|老者|老妇|孩子|孩童|儿童|幼童|婴儿|人形|人类|巨人|仙人|美人/;
const SPECIES = /猪|熊猫|熊|犬|狗|猫|马|牛|羊|兔|鼠|猴|猿|鹿|狐|狼|虎|豹|狮|象|鹰|鸟|雀|鸡|鸭|鹅|鹤|蛇|蟒|蛟|龙|兽|鱼|鲸|蛙|龟|蜥|恐龙|蝶|蜂|虫|禽/;
// 人的外貌里常见的比喻和发型，不是物种
const FIGURATIVE = /马尾|马甲|虎背|熊腰|狼尾|燕尾|鹰钩|鹰眼|鹿眼|猫眼|狐狸眼|蜂腰|龙纹|凤眼|蛇形纹/g;

export function isCreature(asset) {
  if (!asset || asset.type !== 'character') return false;
  const first = (appearanceOf(asset).split(/[，,。；;：:\n]/)[0] || '').replace(FIGURATIVE, '');
  if (/非人/.test(first)) return true;
  if (HUMAN_SUBJECT.test(first)) return false;
  if (SPECIES.test(first)) return true;
  const text = `${asset.name || ''}\n${asset.description || ''}`;
  if (HUMAN_WEAR.test(text)) return false; // 名字带“龙”的穿袍人
  return CREATURE_NAME.test(asset.name || '') || CREATURE_BODY.test(text);
}

// 有人的衣服可换：出片时写“穿着……以这句为准”，定妆照按人画。动物身上的背心、项链算外观，跟参考图走。
export const wearsClothes = (asset) => Boolean(asset && asset.type === 'character') && !isCreature(asset);

// 这一集里这个人物的造型锁定词，没有可用的内容时返回空字符串
export function lockFor(asset, episode = null) {
  if (!asset || asset.type !== 'character') return '';
  const explicit = explicitLock(asset);
  if (explicit) return tidyLock(stageText(explicit, episode, LOCK_LIMIT));
  // 分句再按逗号拆开，只留讲穿戴的小句
  const parts = stageClauses(appearanceOf(asset), episode)
    .flatMap((clause) => clause.replace(STAGE, '').split(/[，,、。；;]/))
    .map((part) => part.trim().replace(/^(起|开始|之后|以后|后)?(改穿|换上|换成|换)/, '穿'))
    .filter((part) => part && WEAR.test(part.replace(/穿越/g, '')) && !/岁$|收走|沿用|脱下|扯破|撕破/.test(part));
  let text = '';
  for (const part of parts) {
    if (text && text.length + part.length + 1 > LOCK_LIMIT) break;
    text += (text ? '，' : '') + part;
  }
  return text.slice(0, LOCK_LIMIT + 12);
}

// 去掉"第 2 集起"这样的前缀和结尾的标点，留下能直接放进句子里的短语
const tidyLock = (text) => text.replace(new RegExp(STAGE.source, 'g'), '').replace(/^[：:，,\s]+/, '').replace(/[。；;，,\s]+$/, '');

// 定妆照该画哪一集的造型：全剧里穿得最久的那一套
export function mainEpisode(asset, episodeCount = 1) {
  const starts = [...appearanceOf(asset).matchAll(new RegExp(STAGE.source, 'g'))].filter((m) => m[3] && !m[2]).map((m) => Number(m[1])).filter((n) => n > 1 && n <= episodeCount);
  const marks = [1, ...new Set(starts)].sort((a, b) => a - b);
  let best = 1;
  let longest = 0;
  marks.forEach((start, i) => {
    const length = (marks[i + 1] ?? episodeCount + 1) - start;
    if (length > longest) [best, longest] = [start, length];
  });
  return best;
}

// 名字加性别年龄，例如"沈知微（女性，27 岁）"
export function nameOf(asset, outline = null) {
  const profile = profileOf(asset, outline).text;
  return `${asset.name}${profile ? `（${profile}）` : ''}`;
}

// 一个人物的完整说明：名字、性别年龄、这一集的外貌
export const describeLook = (asset, limit, episode = null, outline = null) => `${nameOf(asset, outline)}：${appearanceFor(asset, episode, limit)}`;

// 画风设定往往是一大段，只取前面最核心的几句，免得冲淡画面本身的内容。按句子取，不在中间截断
export function shortStyle(description, limit = 100) {
  let text = '';
  for (const part of String(description || '').split(/(?<=[；。;])/)) {
    if (text && text.length + part.length > limit) break;
    text += part;
  }
  return text.replace(/[；;]$/, '。').slice(0, limit + 40);
}
