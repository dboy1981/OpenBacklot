// 首帧提示词：按分镜里写的画面描述，拼出给图像模型的一段话，并列出实际要带的参考图。
// 移植自 image/shots.js 的纯函数部分；出图、上传、尾帧截取依赖文件和数据库，留在服务层。
// 文字关（shot-gates.js 的 G02）用 references 判断出片会带上哪些角色的定妆图。
import {defaultLiveStyle} from './realism.js';
import {frameContinuityGuide} from './first-frame-plan.js';
import {widensFrame, hasPlannedCut} from './script-camera.js';
import { appearanceFor, lockFor, nameOf, shortStyle } from './characters.js';
import { viewFor } from './scene-look.js';

const RATIO_COPY = {
  portrait: '竖构图 9:16',
  landscape: '横构图 16:9',
  cinema_21_9: '电影宽银幕横构图 21:9',
  square: '方形构图 1:1',
};

function pickActiveLightArc(director, shot) {
  const arc = director?.lighting_and_color?.light_arc;
  if (!Array.isArray(arc) || !arc.length) return null;
  const tension = Number(shot?.tension);
  if (Number.isFinite(tension)) {
    const matched = arc.find(step => Array.isArray(step?.tension_range) && step.tension_range.length >= 2
      && tension >= Number(step.tension_range[0]) && tension <= Number(step.tension_range[1]));
    if (matched) return matched;
  }
  const role = String(shot?.dramatic_role || '');
  if (role && ['climax', 'turning_point', 'cliffhanger'].includes(role)) {
    const high = arc.find(step => /爆发|高潮|对峙|冲突|危机|摊牌|转折/.test(String(step?.stage || '') + String(step?.mood || '')));
    if (high) return high;
  }
  if (role && ['aftermath', 'setup'].includes(role)) {
    const calm = arc.find(step => /铺垫|潜伏|开场|余韵|收尾/.test(String(step?.stage || '') + String(step?.mood || '')));
    if (calm) return calm;
  }
  return arc[0];
}

export const COMPOSITION_DIRECTIVES = Object.freeze({
  short_side_trap: '短边压迫构图（Short-Siding）：人物贴近视线同侧画框边缘，压缩视线前方留白、身后留大片空暗空间制造窒息危机感',
  negative_space_isolation: '大负空间孤立构图：人物缩小落于画面下三分线或角落，大片环境/雨夜/建筑空间压顶制造孤立无援感',
  depth_power_triangle: '纵深权力三角构图（Staging in Depth）：前景虚化施压人物或肩背占画框一侧，中后景压制主角形成空间权力反差',
  mamet_insert: '干脆无修饰插入特写（Mamet Uninflected Insert）：极简构图直击核心道具或手部细节，无多余背景干扰',
});

function matchEpisodeRange(expr, episode) {
  const ep = Number(episode);
  if (!Number.isFinite(ep) || !expr) return false;
  const s = String(expr).trim();
  const plus = /^(\d+)\+$/.exec(s);
  if (plus) return ep >= Number(plus[1]);
  const range = /^(\d+)\s*[-–~]\s*(\d+)$/.exec(s);
  if (range) return ep >= Number(range[1]) && ep <= Number(range[2]);
  return Number(s) === ep;
}

function buildFrameAesthetics(shot, director, episode = null, tail = false) {
  const parts = [];
  const lc = director?.lighting_and_color;
  const cine = director?.cinematography;
  const activeArc = pickActiveLightArc(director, shot);
  const compDir = shot?.composition_grammar ? COMPOSITION_DIRECTIVES[shot.composition_grammar] : '';
  if (compDir) parts.push(`构图心理语法：${compDir}。`);
  const lens = typeof shot?.lens_and_depth === 'string' ? shot.lens_and_depth.trim() : '';
  const framingRule = !lens && !compDir && typeof cine?.framing_philosophy === 'string' ? shortStyle(cine.framing_philosophy, 64) : '';
  if (lens) parts.push(`镜头与景深：${lens}。`);
  else if (framingRule) parts.push(`构图纪律：${framingRule}。`);

  const shotLight = typeof shot?.light === 'string' ? shot.light.trim() : '';
  const ratioTag = activeArc?.key_to_fill ? `光比 ${activeArc.key_to_fill}` : '';
  const arcLight = activeArc?.key_light ? shortStyle(activeArc.key_light, 56) : '';
  const palette = lc?.color_palette ? shortStyle(lc.color_palette, 48) : '';
  const lightBits = [shotLight, ratioTag, !shotLight ? arcLight : '', palette].filter(Boolean);
  if (lightBits.length) parts.push(`光影与色调：${lightBits.join('；')}。`);

  const chars = Array.isArray(director?.character_direction) ? director.character_direction : [];
  const shotNames = new Set(shot?.characters || []);
  const biases = [];
  for (const cd of chars) {
    if (!cd?.name || !shotNames.has(cd.name)) continue;
    const epShift = Array.isArray(cd.arc_stage_bias)
      ? cd.arc_stage_bias.find(b => matchEpisodeRange(b?.episodes, episode))?.visual_shift
      : null;
    const vb = cd.visual_bias;
    const bit = [epShift, vb?.framing_and_angle, vb?.lighting_ratio].map(s => String(s || '').trim()).filter(Boolean).join('，');
    if (bit) biases.push(`${cd.name}（${shortStyle(bit, 56)}）`);
    if (biases.length >= 2) break;
  }
  if (biases.length) parts.push(`人物视听偏置：${biases.join('；')}。`);

  const micro = typeof shot?.micro_acting === 'string' ? shot.micro_acting.trim() : '';
  if (micro) {
    const cues = micro.split(/→|->|随后|接着/u);
    const cue = tail ? (cues.length > 1 ? cues.at(-1).trim() : '') : cues[0].trim();
    if (cue.length >= 3) parts.push(`${tail ? '落幅' : '起幅'}微表情定格：${cue.replace(/[。.]$/, '')}。`);
  }
  return parts;
}

export function safeAreaGuidance(aspectRatio = 'portrait', safeArea = null) {
  if (aspectRatio !== 'portrait') return '';
  const sa = safeArea && typeof safeArea === 'object' ? safeArea : { top: 0.14, bottom: 0.30, left: 0.06, right: 0.14 };
  const topPct = Math.round((Number(sa.top) || 0.14) * 100);
  const bottomPct = Math.round((Number(sa.bottom) || 0.30) * 100);
  const rightPct = Math.round((Number(sa.right) || 0.14) * 100);
  return `竖屏平台安全区：主体面部、眼神与核心特写道具落在中央视觉核心区，避开顶部 ${topPct}% 状态栏、底部 ${bottomPct}% 字幕与简介区及右侧 ${rightPct}% 交互按钮区。`;
}

export function buildPrompt(shot, assets, episode = null, { aspectRatio = 'portrait', director = null, safeArea = null, tail = false, referenceOffset = 0 } = {}) {
  const style = assets.find((a) => a.type === 'style');
  const view = viewFor(assets, shot);
  const scene = view?.asset?.status === 'approved' && view.asset.image_file ? view.asset
    : assets.find((a) => a.type === 'scene' && a.name === shot.scene);
  const opening = shot.image_prompt || '';
  const localDetail = /手腕|手指|指尖|拳头|脚踝|脚尖|掌心|握点|腕部|手部|物件|道具/.test(opening) &&
    /特写|满幅只|满画只|只见|仅见|只拍|仅拍|只露|仅露|边界紧贴/.test(opening);
  const firstFrameOnly = Boolean(opening) && (
    widensFrame(shot) || hasPlannedCut(shot) ||
    localDetail || /取景框外|画框外/.test(opening)
  );
  const wholeCast = (shot.characters || []).map(name => assets.find(a => a.type === 'character' && a.name === name)).filter(Boolean);
  const detailView = localDetail || /^(手部|腰侧|腕部|脚部|足部|指尖)/.test(shot.framing || '');
  const named = wholeCast.filter(person => opening.split(/[。；，]/).some(clause =>
    clause.includes(person.name) && !/画外|框外|未入画|尚未出现/.test(clause)));
  const offscreenOpening = /画幅下方|下方在画外|首帧[^。]*画外/.test(shot.video_prompt || '');
  const visible = (detailView || firstFrameOnly || offscreenOpening) && named.length ? named : wholeCast;
  const cast = shot.no_face || localDetail ? [] : visible;
  const props = (shot.prop_refs || []).map(name => assets.find(a => a.type==='prop' && a.name===name));
  const references = [...visible, scene, ...props, style].filter(a => a?.status==='approved' && a.image_file)
    .map(a => ({assetId:a.id, name:a.name, type:a.type, file:a.image_file}));
  // 人越多，每个人能写的越少；但都按句子取，不在中间截断
  const each = Math.max(110, Math.min(240, Math.floor(360 / Math.max(1, cast.length))));
  const required = [
    `${aspectRatio === 'portrait' ? '短剧' : '影视'}里一个镜头的${tail ? '最后一帧' : '第一帧'}画面，${RATIO_COPY[aspectRatio] ?? RATIO_COPY.portrait}，画面中不要出现任何文字。`,
    frameContinuityGuide,
    ...references.map((ref,i) => `参考图${i+1+referenceOffset}「${ref.name}」：${ref.type==='character' ? (detailView ? '仅按本镜取景使用相应的肤色、可见衣料及饰物。' : '对应此角色的脸型、发型、衣料和饰物。') : ref.type==='scene' ? '用于场景布局与材质。' : '用于相应造型与材质。'}`),
    references.length && '按下述画面重新构图，参考照中的姿势和构图不带入成图。只呈现这一瞬间可见的部分。',
    style?.description ? `画风：${style.description}` : '画风：' + defaultLiveStyle,
    firstFrameOnly && widensFrame(shot) ? (tail ? '尾帧按下述画面取景。' : '首帧按下述画面取景。') : `景别：${shot.framing}`,
    `所在场景：${shot.scene}`,
    // "服饰沿用设定"这类话对图像模型没有意义（它看不到设定库），去掉；服装由下面的外貌给出
    `画面：${(shot.image_prompt || shot.action || '').replace(/(人物)?(服饰|服装|造型|装束)(均|都|仍)?沿用设定[，,。；;]?\s*/g, '').replace(/[。.\s]+$/, '')}。`,
    ...buildFrameAesthetics(shot, director, episode, tail),
    (aspectRatio === 'portrait' && (safeArea || director?.format?.mode === 'vertical_short_drama')) ? safeAreaGuidance(aspectRatio, safeArea) : '',
    !tail && shot.first_frame_reason && `本镜起幅要锁定的关系：${shot.first_frame_reason}`,
    ...(shot.prop_refs || []).map(name => assets.find(a => a.type === 'prop' && a.name === name))
      .filter(Boolean).map(a => `${tail ? '尾帧' : '首帧'}道具 ${a.name}：${shortStyle(a.description,120)}`),
    shot.no_face && '画面中不出现任何人物的正脸。',
    // 先说清画面的主体是谁、是男是女、多大年纪，再给外貌
    cast.length > 0 && !firstFrameOnly && `画面的主体是${cast.length === 1 ? '' : ` ${cast.length} 个人：`}${cast.map(nameOf).join('、')}${cast.length === 1 ? '一个人' : ''}。其他人只作为远处的背景。`,

    // 造型锁定词和出片时用的是同一句，首帧图和视频里的衣服才对得上
    ...(shot.no_face && !firstFrameOnly && !/特写|近景/.test(shot.framing) ? (shot.characters || []).map((name) => assets.find((a) => a.type === 'character' && a.name === name)).filter(Boolean) : cast)
      .map((a) => [a, lockFor(a, episode)]).filter(([, lock]) => lock).map(([a, lock]) => `${a.name}的造型：${lock}。`),
    cast.length > 0 && `服装和状态以"画面"里写的为准；"画面"里没写的，按外貌${episode ? `里第 ${episode} 集这个阶段` : ''}来画。`,
  ].filter(Boolean);
  const condensed = [];
  const details = [
    ...cast.map(a => [a.name + '外貌', `${a.name}的外貌：${appearanceFor(a, episode, each)}`]),
    ['场景陈设', !firstFrameOnly && scene && shortStyle(scene.description, 160)],
    ['姿态说明', cast.length && '定格在画面描述指定的姿态与支撑关系。'],
  ];
  let prompt = required.join('\n');
  for (const [label, detail] of details) {
    if (!detail) continue;
    if (prompt.length + detail.length + 1 <= 1200) prompt += '\n' + detail;
    else condensed.push(label);
  }
  return { prompt, condensed, references };

}

// 画面描述改过之后，原来那张图就过时了
export const describes = (shot) => shot.first_frame_reason
  ? JSON.stringify([shot.image_prompt || shot.action, shot.first_frame_reason, shot.scene, shot.framing, ...(shot.prop_refs || [])])
  : shot.prop_refs?.length
  ? JSON.stringify([shot.image_prompt || shot.action, ...shot.prop_refs])
  : shot.image_prompt || shot.action;
