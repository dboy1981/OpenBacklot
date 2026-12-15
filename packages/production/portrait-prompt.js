// 设定图提示词：给角色出定妆照和多视图、给场景出场景图（含定版视图、俯视布局、材质特写）、给道具出参考图。
// 审核通过的设定图会在生成视频时作为参考图，让同一个角色在不同镜头里长相一致。
// 移植自 image/portraits.js 的纯函数部分：发给图像模型的文字、要附哪几张参考图、画幅。
// 移植说明：出图、上传、存库、记账依赖渠道、文件和数据库，留在服务层；原来用 SQL 查的俯视布局和母版场景图，
// 这里从调用方传入的 assets 列表里找，规则不变（同项目、type='scene'、status='approved'、有 image_file）。
import {lockLine} from './scene-look.js';
import {invalid} from './errors.js';
import { appearanceForImage, nameOf, lockFor, mainEpisode, profileOf, shortStyle, wearsClothes } from './characters.js';

export const IMAGE_NAMES = { character: '定妆照', scene: '场景图', prop: '道具参考图' };

// 本地 Agent（Codex CLI、Claude Code、DeepSeek Harness）和 Cindy 出的图记下来源，其余渠道不记。
export const AGENT_PROVIDERS = ['codex', 'claude-code', 'deepseek-harness'];
const recordedSource = (provider) => AGENT_PROVIDERS.includes(provider) || provider === 'cindy' ? provider : null;

// Seedance 不接受含人脸的普通参考图，只信任同一方舟账号下 Seedream 5.0 文生图的原始产物，
// 且从生成起只有 30 天有效。过期的定妆照不再作为参考，需要重新生成。
const TRUST_MS = 30 * 864e5;
export const isExpired = (asset, now = Date.now()) =>
  asset.type === 'character' && !asset.image_source && Boolean(asset.image_file) && now - asset.image_at > TRUST_MS;

// 上传的图直接算审核通过；本地 Agent 交回的图仍是草稿，要过审核。
export const uploadStatus = (source = 'upload') => source === 'local_agent' ? 'draft' : 'approved';

// 全片画风在每张设定图里写成同一句、放在同一个位置（最后一行），一个字都不改。
// 画幅由每种图自己定（定妆照竖构图、三视图横构图），所以从画风里去掉画幅说法，免得两张图的画风各说各话。
const RATIO_WORDS = /(?:竖屏|横屏|竖构图|横构图|竖版|横版|电影宽银幕|变形宽银幕|宽银幕|方形构图)?\s*(?:9\s*[:：]\s*16|16\s*[:：]\s*9|21\s*[:：]\s*9|2\.3[59]\s*[:：]\s*1|1\s*[:：]\s*1)(?:\s*(?:竖屏|横屏|画幅|比例))?[，,、；;]?|(?:竖屏|横屏|竖构图|横构图|电影宽银幕|宽银幕|方形构图)[，,、；;]?/g;
const SCENE_RATIO_COPY = {
  portrait: '竖构图 9:16',
  landscape: '横构图 16:9',
  cinema_21_9: '电影宽银幕横构图 21:9',
  square: '方形构图 1:1',
};
const SCENE_RATIO_STR = { portrait: '9:16', landscape: '16:9', cinema_21_9: '21:9', square: '1:1' };
export const styleLine = (style) => {
  const text = shortStyle(String(style?.description || '').replace(RATIO_WORDS, '').replace(/^[，,、；;\s]+/, ''), 200).trim();
  return text ? `画风：${text}` : '';
};

// 设定图的背景和光线固定下来：这些图之后要当视频的参考图，图里烤进去的戏剧光、色光和阴影会被视频模型一起带走。
export const NEUTRAL_LIGHT = '纯色浅灰背景，均匀柔和的正面光，脸上和身上没有浓重阴影，没有彩色光和逆光轮廓光';

// 剧情环境只用于场景图。避免把画风里的实景和光效带进人物棚拍与多视图。
function portraitStyleLine(style) {
  const line = styleLine(style);
  if (!line) return '';
  const text = line.slice('画风：'.length).split(/(?<=[，,；;。\n])/)
    .filter(part => !/背景|场景|战场|战火|硝烟|天空|明月|满月|月亮|月光|夜景|逆光|轮廓光|剪影|布景|环境光|backdrop|background|battlefield|moonlight|moonlit|backlit|rim lighting/i.test(part))
    .join('').trim().replace(/[，,；;]$/, '。');
  return text ? '画风：' + text : '';
}

export function buildPrompt(asset, style, episodeCount = 1, { aspectRatio = 'portrait', director = null } = {}) {
  if (asset.type === 'prop') return [
    '道具参考图，单件物品完整入镜，简洁背景，清晰展示材质、形状与当前状态。',
    asset.name + '：' + asset.description, styleLine(style),
  ].filter(Boolean).join('\n');
  if (asset.type !== 'character') {
    const angle = /·(反打|正打|俯视布局)$/.exec(asset.name)?.[1];
    const view = !angle && /^(.+)·(.+)$/.exec(asset.name);
    const ratioCopy = SCENE_RATIO_COPY[aspectRatio] ?? SCENE_RATIO_COPY.portrait;
    if (view?.[2] === '材质') return [
      `场景材质特写：${ratioCopy}，画面中没有任何人物。微距感的近距离特写，镜头离表面不到半米，整个画面被这个地点最主要的表面（岩石、地面或墙面）占满，看清颜色、纹理方向、裂纹和风化痕迹；画面里没有天空、地平线和远景，光线与该地点一致，不要出现任何文字。`,
      `${asset.name}：${asset.description}`,
      styleLine(style),
    ].filter(Boolean).join('\n');
    return [
      view ? `场景定版视图：${ratioCopy}，画面中没有任何人物，同一个地点「${view[1]}」从「${view[2]}」这个机位看到的样子，不要出现任何文字。` :
      `场景空镜：${ratioCopy}，画面中没有任何人物，展示环境全貌和主要陈设，不要出现任何文字。`,
      angle === '俯视布局' && '从正上方展示房间的俯视布局，清楚展示门窗、家具位置和通行空间。',
      angle && angle !== '俯视布局' && `本图为${angle}机位，按设定中指定的观察点和朝向构图；固定门窗与家具之间的位置关系。`,
      `${asset.name}：${asset.description}`,
      angle !== '俯视布局' && director?.lighting_and_color && `导演场景光学基调：${[director.lighting_and_color.lighting_style, director.lighting_and_color.color_palette].filter(Boolean).map(s => shortStyle(s, 56)).join('；')}。`,
      styleLine(style),
    ].filter(Boolean).join('\n');
  }
  // 只给外貌，不给性格、音色和口头禅；多阶段的服装只画全剧里穿得最久的那一套。
  // 人用正面半身：这张图管认脸，五官要占得够大；全身比例、侧面和背面交给多视图。
  // 没有衣服的生物用全身侧面，正面半身会把四足兽画成披甲直立的人形。
  // 外貌按“性别年龄 → 脸和发 → 身形 → 穿戴”排序后再截断，认人的特征不会被衣服挤掉。
  const creature = !wearsClothes(asset);
  const profile = profileOf(asset);
  const episode = mainEpisode(asset, episodeCount);
  const appearance = appearanceForImage(asset, episode, 320);
  // 服装写在锁定词里、外貌没写时，单独给一行；否则“只画写到的服装”会让模型自己编衣服。
  const lock = creature ? '' : lockFor(asset, episode);
  const wearLine = lock && !appearance.includes(lock.split(/[，,]/)[0]) ? `服装：${lock}。` : '';
  return [
    creature
      ? `生物设定图：竖构图 9:16，画面里只有${asset.name}一只，${NEUTRAL_LIGHT}，全身侧面，头、躯干、足爪和尾巴都完整入画，按这种动物本来的姿态站立（四足兽四足着地，两足兽两足着地），不画成人形；身上只有外貌里写到的饰物和衣物，没写的不加。`
      : `角色定妆照：竖构图 9:16，画面里只有${asset.name}一个人${profile.text ? `（${profile.text}）` : ''}，正面，半身，头顶到腰部入画，${NEUTRAL_LIGHT}。表情平静中性，双眼看向镜头，五官、发际线、双耳、发型和领口清楚。`,
    `外貌：${appearance}`,
    wearLine,
    creature
      ? '按上面写的体表、轮廓和身上的饰物画，不要添加没有提到的鞍具、饰物和发光效果；画面中不要出现任何文字。'
      : '只画上面写到的服装和配饰，不要添加没有提到的道具、饰品和发光效果；画面中不要出现任何文字。',
    '仅保留人物造型和材质，浅灰无缝棚背景铺满画面，不画环境或景物。',
    portraitStyleLine(style),
  ].filter(Boolean).join('\n');
}

// 角色多视图：以审核通过的定妆照为参照，画同一个人的正面、四分之三侧面、90 度侧面和背面全身。
// 定妆照只有正面半身；侧脸、背影、全身比例都要靠它补，否则转身和侧拍时模型只能猜。
export function buildSheetPrompt(asset, style, episodeCount = 1) {
  const episode = mainEpisode(asset, episodeCount);
  const lock = lockFor(asset, episode);
  const creature = !wearsClothes(asset);
  return [
    creature
      ? `生物多视图设定稿，横构图 16:9，${NEUTRAL_LIGHT}。同一只${nameOf(asset)}从左到右画正面、四分之三侧面、90 度侧面、背面四个全身视图，按本来的姿态站立（四足兽四足着地），体型比例一致，头、足爪和尾巴都完整入画。`
      : `角色多视图设定稿，横构图 16:9，${NEUTRAL_LIGHT}。同一个${nameOf(asset)}从左到右画正面全身、四分之三侧面全身、90 度侧面全身、背面全身，共四格。四个全身头顶与脚底对齐、身高相同，镜头高度一致，从头到脚完整入画，人物自然直立，双臂自然下垂，表情平静中性。`,
    `外貌和服装：${appearanceForImage(asset, episode, 320)}`,
    lock && `四个视图统一穿这一套：${lock}。服装按角色文字设定，画风只影响光线、色彩与材质。`,
    '以所附定妆照为准：同一张脸、同样的五官比例、发际线、发型、头饰、服装和配饰，只改变观看角度。侧面看清鼻梁、嘴唇和下颌的轮廓；背面如实画出后脑的头发、背部的服装结构和配饰，不添加定妆照里没有的辫子、披风或饰物。',
    '四格之间留白分隔，没有文字、编号、边框、箭头或额外道具。',
    '仅保留人物造型和材质，浅灰无缝棚背景铺满画面，不画环境或景物。',
    portraitStyleLine(style),
  ].filter(Boolean).join('\n');
}

// 多视图的去向：Mivo 出的出片时自动带上（有服装锁定词才默认启用）；
// 方舟 Seedream 图生图的含人脸图 Seedance 不收（2026-12-02 实测被拒“may contain real person”），记成 seedream_i2i；
// 本地 Agent 和 Cindy 出的记下来源。这些只做审核对照和写稿依据，出片时不带，也不默认启用。
export function sheetRecord(provider, asset, episodeCount = 1) {
  const lock = lockFor(asset, mainEpisode(asset, episodeCount));
  const source = recordedSource(provider) || (provider === 'seedream' ? 'seedream_i2i' : null);
  const usable = !source;
  return { source, enabled: usable && Boolean(lock), look: usable ? lock || null : null };
}

const approvedScene = (assets, name) => assets.find((a) => a.type === 'scene' && a.name === name && a.status === 'approved' && a.image_file);
const ref = (asset, role) => ({ assetId: asset.id, name: asset.name, role, file: asset.image_file });

// 一张设定图完整的出图请求：发什么字、附哪几张图（按设定名和用途）、什么画幅。
// kind：'image'（定妆照 / 场景图 / 道具图，默认）或 'sheet'（角色多视图）。
// assets：同项目的全部设定（type、name、status、image_file、description）；style：画风设定，不传就从 assets 里找 type='style'。
// provider：出图渠道（mivo 不写俯视布局那一句，参考图照样带）；correction：用户补充的修改意见，放在最后。
export function assetImagePrompt(asset, assets = [], { kind = 'image', style, episodeCount = 1, provider = null, correction = '', aspectRatio = 'portrait', director = null } = {}) {
  style ??= assets.find((a) => a.type === 'style') || null;
  if (kind === 'sheet') {
    if (asset.type !== 'character') throw invalid('多视图只用于角色设定');
    if (!asset.image_file) throw invalid('请先上传或生成角色定妆照，再以它为参考生成多视图');
    if (asset.status !== 'approved') throw invalid('定妆照还没通过审核：多视图以它为准，先审核定妆照');
    return { prompt: buildSheetPrompt(asset, style, episodeCount), references: [ref(asset, 'portrait')], ratio: '16:9' };
  }
  if (kind !== 'image') throw invalid('设定图只分定妆照（image）和多视图（sheet）');
  if (!IMAGE_NAMES[asset.type]) throw invalid('该设定类型不支持出图');
  const effectiveRatio = asset.type === 'character' ? 'portrait' : aspectRatio;
  // 正打、反打以同一地点的俯视布局为平面参照；其他视图（含材质特写）以母版场景图为参考，保证是同一个地方。
  const angle = asset.type === 'scene' && /^(.*)·(正打|反打)$/.exec(asset.name);
  const layout = angle && approvedScene(assets, angle[1] + '·俯视布局');
  const view = asset.type === 'scene' && /^(.+)·(.+)$/.exec(asset.name);
  const master = view && approvedScene(assets, view[1]);
  const prompt = [buildPrompt(asset, style, episodeCount, { aspectRatio: effectiveRatio, director }), layout && provider !== 'mivo' && '以所附俯视布局为平面参照，从指定机位拍摄。',
    // 材质特写只从母版取颜色和纹理：照搬母版构图就成了又一张全景。
    master && (view[2] === '材质'
      ? '所附母版只负责本地点的颜色、材质与光线。本图按文字指定的墙面、地面或家具表面作局部特写，主体材质占满画面，保留母版的磨损与纹理，不照搬全景构图。'
      : '所附图是同一地点的母版场景图：地面和陈设的颜色、纹理、固定地标、天气和光向都照它，只改变机位和取景，不添新的建筑和陈设。' + lockLine(master)), correction].filter(Boolean).join('\n');
  const references = layout ? [ref(layout, 'layout')] : master ? [ref(master, 'master')] : [];
  return { prompt, references, ratio: SCENE_RATIO_STR[effectiveRatio] ?? '9:16', label: `${asset.name}·${IMAGE_NAMES[asset.type]}`, source: recordedSource(provider) };
}
