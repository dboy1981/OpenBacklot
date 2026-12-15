// 分镜里的画面描述是一套与模型无关的写法（角色名@图片N、{台词}、<音效>、镜头N【景别】a–b秒）。
// 发给视频模型之前，按所选模型换成对应官方文档要求的格式：
// - minimax-h3：Ref2VA 六段式（主体定义、参考保留、逐镜描述、环境声、配乐）+ 官方方括号运镜标签 + 单点切镜 + <d> 台词标签
// - hailuo：MiniMax / Hailuo 导演方括号运镜标签 + 时序动作 + 精简否定句并保留镜尾动作
// - seedance：Seedance 1.5/2.0/2.5 保留 @图片N 角色锚定与时间码切镜，附参考角色说明与 Audio 摘要，保留镜尾动作并精简冗余否定句
// - kling：Kling 2.x/O1 物理惯性与材质锚定格式，转换图号并补齐 Camera / Sound 指令
// - wan：Wan 2.6/3.0 多镜时间码格式并输出 modelParams.multi_shots=true
// - veo：Google Veo 3/3.1 精简物理变化描写与原生 Audio 提示
// - vidu：Vidu Q3 紧凑 Beat 节拍结构
import {batchParts, isBatch} from './scene-batch.js';

function routeTokens(route) {
  return [
    route?.route?.capabilityId,
    route?.route?.modelHint,
    route?.route?.modelId,
    route?.model?.id,
    route?.call?.preferredCapability,
    route?.call?.modelHint,
  ].filter(Boolean).join(' ');
}

export function detectVideoModelFamily(route) {
  const token = routeTokens(route);
  if (!token) return null;
  if (/minimax[-_. ]?h3|hailuo[-_. ]?0?3(?![.\d])/i.test(token)) return 'minimax-h3';
  if (/minimax|hailuo/i.test(token)) return 'hailuo';
  if (/seedance|jimeng|doubao[-_. ]?(?:pixeldance|video|seedance)/i.test(token)) return 'seedance';
  if (/kling|可灵/i.test(token)) return 'kling';
  if (/wan[-_. ]?\d|wanx|通义万相/i.test(token)) return 'wan';
  if (/veo[-_. ]?3|\bveo\b/i.test(token)) return 'veo';
  if (/vidu/i.test(token)) return 'vidu';
  return null;
}

export const isH3Route = route => detectVideoModelFamily(route) === 'minimax-h3';

// 每个家族的写法依据什么、适用哪些版本、最近一次对照官方文档是哪天。
// checked 为 null 表示写法来自早期开发，还没有人对照过官方文档；模型升级后从这里找该复核的家族。
// refs 表示这套写法会不会在提示词里交代站位图和道具图的用途，不交代的家族提交时不带这两类参考。
export const VIDEO_FAMILY_KNOWLEDGE = Object.freeze({
  'minimax-h3': { label: 'MiniMax H3', versions: 'H3 / Hailuo 03（Ref2VA）', format: '六段式：主体定义、参考保留、逐镜描述、环境声、配乐；方括号运镜标签，单点切镜，<d> 台词', refs: true, sources: [], checked: null },
  hailuo: { label: 'MiniMax / Hailuo', versions: 'Hailuo 02 及更早的导演模式', format: '方括号运镜标签加时序动作，精简否定句，保留镜尾动作', refs: false, sources: [], checked: null },
  seedance: { label: 'Seedance', versions: '1.5 / 2.0 / 2.5', format: '保留 @图片N 角色锚定和时间码切镜，附参考角色说明与 Audio 摘要', refs: true, sources: [], checked: null,
    observed: [{ date: '2026-12-02', note: '含真人脸的参考图会被拒（may contain real person）', where: 'packages/production/portrait-prompt.js' }] },
  kling: { label: 'Kling', versions: '2.x / O1', format: '物理惯性与材质锚定，转换图号，补 Camera / Sound 指令', refs: true, sources: [], checked: null },
  wan: { label: 'Wan', versions: '2.6 / 3.0', format: '多镜时间码格式，多镜时带 multi_shots=true', refs: false, sources: [], checked: null },
  veo: { label: 'Google Veo', versions: '3 / 3.1', format: '精简物理变化描写，原生 Audio 提示', refs: false, sources: [], checked: null },
  vidu: { label: 'Vidu', versions: 'Q3', format: '紧凑的 Beat 节拍结构', refs: true, sources: [], checked: null }
});

// 手册正文：供维护者在模型升级时查哪一家的写法该复核。
export function modelKnowledgeManual() {
  const out = ['# 视频模型写法的依据与核对日期', '',
    '> 由 `packages/production/model-prompt.js` 生成。出片时 OB 会按所选型号自动换写法，平时不用读这份手册。',
    '> “未核对”表示写法来自早期开发，还没有对照过官方文档。模型升级或出片异常时，先复核对应家族。', ''];
  for (const [family, k] of Object.entries(VIDEO_FAMILY_KNOWLEDGE)) {
    out.push(`## ${k.label}（${family}）`, '',
      `- 适用版本：${k.versions}`,
      `- 写法：${k.format}`,
      `- 站位图和道具图：${k.refs ? '提示词里会交代用途，随请求提交' : '这套写法不交代用途，提交时不带，回包的 referencesRemoved 会列出'}`,
      `- 官方文档：${k.sources.length ? k.sources.map(s => s.url ?? s.ref).join('；') : '未记录'}`,
      `- 最近核对：${k.checked ?? '未核对'}`,
      ...(k.observed ?? []).map(o => `- 实测（${o.date}）：${o.note}。见 ${o.where}`), '');
  }
  out.push('## 没有列出的型号', '', '型号名认不出时沿用分镜里的通用写法，不带站位图和道具图，回包会说明这次去掉了哪几张。', '');
  return out.join('\n');
}

const esc = text => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const stamp = seconds => {
  const total = Math.max(0, Number(seconds) || 0), s = Math.floor(total), ms = Math.round((total - s) * 1000);
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0') + '.' + String(ms).padStart(3, '0');
};
// 未写时间码时只保留镜头顺序。时长由实际请求控制，不能把未定的切点改写成 0 秒。
const span = p => Number.isFinite(p.start) && p.end > p.start ? p.start + 's-' + p.end + 's' : '';
const bracketTime = p => span(p) ? ' [' + span(p) + ']' : '';
const timedFraming = (p, sep = ', ') => [span(p), p.framing].filter(Boolean).join(sep);
// 只去掉独立的交付约束。对白、画面中的文字和“没有字幕的电影”等自然语言都要保留。
const NEGATIVES = /(?<![^，、。；,;：:！!？?\s】])(?:没有|无)(?:字幕|配乐|水印)(?=[，、。；,;\s]|$)[，、。；,; \t]*/gu;
const sentence = text => { const t = String(text || '').trim().replace(/[。.；;，,\s]+$/u, ''); return t ? t + '。' : ''; };
const IMPACT_CUE = /相击|交击|迸出火花|火星|撞碎|震飞|重砸|猛劈|踹飞|撞击|撞翻|重拍|劈落/u;

const CAMERA_BRACKET_MAP = [
  [/跟拍|追随|追踪/u, 'Tracking shot'],
  [/手持|微晃|呼吸晃/u, 'Handheld'],
  [/移焦|变焦对焦|抽焦/u, 'Rack focus'],
  [/甩镜/u, 'Whip pan'],
  [/上升|升镜/u, 'Pedestal up'],
  [/下降|降镜/u, 'Pedestal down'],
  [/左横移|向左移|左移/u, 'Truck left'],
  [/右横移|向右移|右移/u, 'Truck right'],
  [/缓推|推近|前推|急推|拉近/u, 'Push in'],
  [/后拉|拉远|缓拉/u, 'Pull out'],
  [/左摇/u, 'Pan left'],
  [/右摇/u, 'Pan right'],
  [/上摇/u, 'Tilt up'],
  [/下摇/u, 'Tilt down'],
  [/环绕/u, 'Orbit'],
  [/仰拍|低角度/u, 'Low angle'],
  [/俯拍|高角度/u, 'High angle'],
  [/固定|静止|三脚架/u, 'Static shot'],
];

const VEO_FRAMING_MAP = [
  [/大特写|极特写/u, 'Extreme close-up'],
  [/特写/u, 'Close-up'],
  [/中近景/u, 'Medium close-up'],
  [/近景/u, 'Close-up'],
  [/过肩/u, 'Over-the-shoulder shot'],
  [/中景/u, 'Medium shot'],
  [/中全景/u, 'Medium wide shot'],
  [/全景/u, 'Wide shot'],
  [/远景|大远景/u, 'Extreme wide shot'],
];

function veoCameraEnglish(framing = '', camera = '', lens = '') {
  const parts = [];
  const f = String(framing || '').trim();
  if (f) {
    const hit = VEO_FRAMING_MAP.find(([re]) => re.test(f));
    parts.push(hit ? hit[1] : f);
  }
  const cmds = cameraCommands(camera, '');
  if (cmds.length) parts.push(cmds.join(', '));
  else if (camera) parts.push(String(camera).trim());
  if (lens) parts.push(String(lens).trim());
  return parts.join(', ');
}

function mergeSoundCues(sounds = [], shot = {}) {
  const out = [...sounds];
  const raw = String(shot?.sfx_cues || '').trim();
  if (raw) {
    for (const part of raw.split(/[，,、；;]+/u).map(s => s.trim()).filter(Boolean)) {
      if (!out.some(existing => existing.includes(part) || part.includes(existing))) out.push(part);
    }
  }
  return out;
}

const COMP_GRAMMAR_SHORT = Object.freeze({
  short_side_trap: '短边压迫构图（人物贴近视线同侧画框边缘，身后留暗区）',
  negative_space_isolation: '大负空间孤立构图（主体落角落，环境压顶）',
  depth_power_triangle: '纵深权力三角构图（前景虚化压迫 + 中后景对峙）',
  mamet_insert: '干脆无修饰插入特写（固定直击核心物件/手部）',
});

function buildOpticsBrief(shot = {}, directorOptics = '') {
  const parts = [
    shot?.composition_grammar ? COMP_GRAMMAR_SHORT[shot.composition_grammar] ?? '' : '',
    typeof shot?.lens_and_depth === 'string' ? shot.lens_and_depth.trim() : '',
    typeof directorOptics === 'string' ? directorOptics.trim() : '',
  ].filter(Boolean);
  if (!parts.length) return '';
  if (parts.length === 2 && parts[1].includes(parts[0])) return parts[1];
  return parts.join('；');
}

function buildPerformanceLines(shot = {}, body = '', extras = []) {
  const combined = [body, ...(extras || [])].join(' ');
  const out = [];
  const verb = typeof shot?.playable_verb === 'string' ? shot.playable_verb.trim() : '';
  if (verb && !combined.includes(verb)) out.push('表演战术意向：以「' + verb + '」的物理压迫/互动意图推进动作。');
  const micro = typeof shot?.micro_acting === 'string' ? shot.micro_acting.trim() : '';
  if (micro && !combined.includes(micro) && !extras.some(line=>/^微表情[：:]/u.test(line))) out.push('微表情：' + sentence(micro));
  const ambient = typeof shot?.ambient_motion === 'string' ? shot.ambient_motion.trim() : '';
  if (ambient && !combined.includes(ambient)) out.push('环境微动态：' + sentence(ambient));
  return out;
}

function withLineDelivery(text = '', shot = {}) {
  const delivery = typeof shot?.line_delivery === 'string' ? shot.line_delivery.trim().replace(/[。.]$/, '') : '';
  if (!delivery || !text || text.includes(delivery)) return text;
  if (/\{([^{}]+)\}/u.test(text)) {
    return text.replace(/(\{[^{}]+\})/u, `（${delivery}）$1`);
  }
  return text;
}

function promptModeOf(firstFrame, lastFrame) {
  if (firstFrame && lastFrame) return 'first_last_frame';
  if (firstFrame) return 'i2v';
  return 'ref2v';
}

function cameraCommands(camera = '', text = '') {
  const cmds = [];
  const cam = String(camera || '').trim();
  if (cam) {
    for (const [re, cmd] of CAMERA_BRACKET_MAP) {
      if (re.test(cam) && !cmds.includes(cmd)) cmds.push(cmd);
    }
  }
  if (cam && !/固定/u.test(cam) && IMPACT_CUE.test(String(text || '')) && !cmds.includes('Shake')) {
    cmds.push('Shake');
  }
  return cmds;
}

// A long first comment must not crowd out a timed defect or a user annotation.
// Reviewed observations describe the rejected take, not a requested performance.
export function compactRepairNote(repair) {
  const lines = (repair?.priorities ? repair.priorities.map(s=>String(s).replace(/\s+/gu,' '))
    : String(repair?.feedback ?? '').split(/\r?\n/u))
    .map(s=>s.trim()).filter(s=>s && !/^(?:实见动作|实听台词|实际镜尾)[：:]/u.test(s));
  const points = [...new Set(lines)].slice(0,6);
  if (!points.length) return '';
  let available = 260 - (points.length-1);
  const lengths = points.map(s=>Array.from(s).length);
  const budget = [];
  let remaining = lengths.length;
  for (const [i,n] of [...lengths.entries()].sort((a,b)=>a[1]-b[1])) {
    budget[i] = Math.min(n,Math.floor(available/remaining));
    available -= budget[i];
    remaining--;
  }
  return points.map((s,i)=>{
    const chars=Array.from(s);
    return chars.length>budget[i] ? chars.slice(0,budget[i]-1).join('')+'…' : s;
  }).join('；');
}

// 同一份解析供所有模型使用。先保护台词，再识别制作标记，避免台词里的“镜头1【近景】”
// 或“【落幅】”被识别为切点。仅移除有明确用途的标记，普通【栏目】及其正文原样保留。
function extractCommon(body, shot, family = '') {
  const raw = String(body || '');
  const quotes = [], sounds = [];
  let token = '\uE000';
  while (raw.includes(token)) token += '\uE000';
  const quoted = new RegExp(token + '(\\d+)\\uE001', 'gu');
  const restore = text => text.replace(quoted, (_, n) => quotes[n]);
  let text = raw.replace(/\{[^{}]*\}|“[^”]*”|「[^」]*」|"[^"]*"/gu, line => token + (quotes.push(line) - 1) + '\uE001');
  const wantsNoSub = text.includes('【不要字幕】');
  text = text.replace(/【(?:不要字幕|Seedance提交稿)】/gu, '').replace(NEGATIVES, '');
  if (family === 'minimax-h3') {
    // H3 以 overall_soundscape 的 Ambient sound only 表达无台词。
    text = text.replace(/(?<![^，、。；,;：:！!？?\s】])(?:没有|无)(?:台词|对白)(?=[，、。；,;\s]|$)[，、。；,; \t]*/gu, '');
  }
  const headers = [], openings = [], endings = [];
  text = text.replace(/【场景[：:]([^】\n]+)】/gu, (_, value) => { headers.push(restore(value.trim())); return ''; })
    .replace(/【(落幅|接入|声音|音频)】([^\n【]*?)(?=镜头\s*\d+\s*【|【|\n|$)/gu, (_, tag, value) => {
      const cue = restore(value.trim());
      if (cue && tag === '接入') openings.push(cue);
      if (cue && tag === '落幅') endings.push(cue);
      if (cue && (tag === '声音' || tag === '音频')) sounds.push(cue.replace(/<([^<>\n]{1,60})>/gu, '$1').replace(/[。；]+$/u, ''));
      return '';
    })
    .replace(/<([^<>\n]{1,60})>/gu, (whole, sound) => {
      if (sound.trim()) sounds.push(restore(sound.trim()));
      return family === 'seedance' ? whole : '（' + sound.trim() + '）';
    }).trim();
  const parts = batchParts(text);
  if (parts.length) {
    // batchParts 也能读单个带镜号的画面。保留第一镜之前写下的全场站位、动作前提和环境。
    const prefix = text.slice(0, text.search(/镜头\s*\d+\s*【/u))
      .replace(/一场戏\s*[\d一二两三四五六七八九十]+\s*个镜头[，,]?\s*(?:按顺序切换[，,]?)?(?:人物、光线和地点全程一致)?[。.！!]?/gu, '').trim();
    if (prefix) parts[0].text = prefix + '\n' + parts[0].text;
    for (const part of parts) {
      part.text = restore(part.text);
      part.framing = restore(part.framing);
    }
  }
  const header = headers.join('；'), opening = openings.join('；');
  let singleText = restore(text);
  // Keep the visible result inside the final beat so each model can translate
  // character tags in its own syntax. A quoted marker is never a direction.
  const last = parts.at(-1);
  if (!endings.length && typeof shot?.end_state === 'string' && shot.end_state.trim())
    endings.push(shot.end_state.trim());
  const normal = s => s.replace(/@图片\d+|[（(]图片\d+[）)]|[\s。；，、,.！!]/gu,'');
  for (const ending of new Set(endings)) {
    const current = last?.text ?? singleText;
    if (!normal(ending) || normal(current).endsWith(normal(ending))) continue;
    const result = (current.trim() ? sentence(current.trim()) + ' ' : '') + '最后停在：' + sentence(ending);
    if (last) last.text = result;
    else singleText = result;
  }
  return { sounds: mergeSoundCues(sounds, shot), header, opening, parts, singleText, wantsNoSub };
}

export function h3VideoPrompt({body = '', shot = {}, references = [], sceneLock = '', extras = [], repair = null} = {}) {
  // 1. 参考图：第 N 张就是 <Picture N>。角色的第一张定妆照定义主体，同名的多视图是补充角度。
  const subjects = [], defs = [], keeps = [];
  const cutOnActionRef = shot?.first_frame_source === 'previous_reference';
  references.forEach((ref, i) => {
    const pic = '<Picture ' + (i + 1) + '>';
    const isScene = ref.role === 'scene', isCharacter = ref.role === 'portrait' || ref.role === 'sheet';
    if (isCharacter) {
      let subject = subjects.find(s => s.name === ref.name);
      if (!subject) {
        subject = {name: ref.name, tag: '<Subject ' + (subjects.length + 1) + '>'};
        subjects.push(subject);
        defs.push(subject.tag + ': ' + ref.name + ', shown in ' + pic + '.');
        keeps.push(pic + ': fully_preserved - the whole look of ' + subject.tag + ': face, body proportions, colours and whatever it wears.');
      } else {
        defs.push(pic + ': a multi-view sheet of ' + subject.tag + ' (several angles of the same character in one image).');
        keeps.push(pic + ': fully_preserved - the look of ' + subject.tag + ' from the side and the back.');
      }
    } else if (isScene) {
      defs.push(pic + ': the location, ' + ref.name + '.');
      keeps.push(pic + ': partially_preserved - the terrain, landmarks, materials and light direction of the location.');
    } else if (ref.role === 'staging') {
      if (cutOnActionRef) {
        // 换机位/切动作点时，明确告知只延续服化光影与地标，不复刻上镜静态起幅姿势，防止开头僵停等招。
        defs.push(pic + ': the last frame of the previous accepted shot of this scene for costume, lighting, and landmark continuity. This shot cuts to a new camera angle and starts mid-action.');
        keeps.push(pic + ': partially_preserved - keep costumes, lighting palette, and environment landmarks consistent; begin immediately in the new angle and active motion of [Shot 1] without holding or replaying the static pose of ' + pic + '.');
      } else {
        // 已采纳成片的最后一帧：只借它的站位；同一场戏里天气会变（云遮住太阳），光线以本镜文字为准。
        defs.push(pic + ': the last frame of the previous accepted shot of this scene. It shows where everyone really stands and how close they are. The camera angle and the light of this shot may differ.');
        keeps.push(pic + ': partially_preserved - only the spatial layout: who stands where and the distances between them.');
      }
    } else if (ref.role === 'repair_annotation') {
      defs.push(pic + ': visual revision annotation image highlighting areas to fix.');
      keeps.push(pic + ': attribute_transfer - apply the marked correction cleanly without altering intact subject identities.');
    } else {
      defs.push(pic + ': ' + ref.name + '.');
      keeps.push(pic + ': partially_preserved - the shape, material and colour of ' + ref.name + '.');
    }
  });

  const { sounds, header, opening, parts, singleText } = extractCommon(body, shot, 'minimax-h3');
  const tagged = '(?:@图片[0-9]+|[（(]图片[0-9]+[）)])';
  const labels = [...subjects].sort((a, b) => b.name.length - a.name.length)
    .map(s => [new RegExp(esc(s.name) + '\\s*' + tagged, 'gu'), s.tag]);
  const norm = value => {
    let text = value;
    for (const [pattern, tag] of labels) text = text.replace(pattern, tag);
    return text.replace(/@图片([0-9]+)/gu, '<Picture $1>').replace(/[（(]图片([0-9]+)[）)]/gu, '<Picture $1>')
      .replace(/\{([^{}]+)\}[。.]?/gu, (_, line) =>
        ' (S1) <d>[' + (/[一-鿿]/u.test(line) ? 'Chinese' : 'English') + '] ' + line.trim() + '</d> ');
  };
  const spoken = /\{([^{}]+)\}/u.test(singleText);
  const decorateCam = (line, segText, isFirst) => {
    const cmds = isFirst ? cameraCommands(shot.camera, segText) : cameraCommands('', segText);
    return cmds.length ? `${line} [${cmds.join(', ')}]` : line;
  };
  const shots = parts.length
    ? parts.map((part, i) => {
      const base = '[Shot ' + (i + 1) + '] ' + (i && span(part) ? 'At ' + stamp(part.start) + ', the camera cuts to: ' : '') + part.framing + '。' + norm(part.text).trim();
      return decorateCam(base, part.text, i === 0);
    })
    : [decorateCam('[Shot 1] ' + (shot.framing ? shot.framing + '。' : '') + norm(singleText).trim(), singleText, true)];
  const scene = [header && sentence(norm(header)), ...extras.map(sentence), sceneLock && sentence(sceneLock), opening && !cutOnActionRef && 'Opening positions: ' + sentence(norm(opening))]
    .filter(Boolean).join(' ');
  const revisionLine = compactRepairNote(repair);

  return [
    'subject_definitions:', ...defs, '',
    shot.action ? 'summary: ' + sentence(shot.action) + '\n' : '',
    'retention_analysis:', ...keeps, '',
    'detailed_description:',
    scene && 'Overall scene: ' + scene,
    revisionLine && 'Revision priorities: ' + sentence(revisionLine),
    ...shots.flatMap(line => ['', line.replace(/[ \t]+\n/g, '\n').trim()]), '',
    'overall_soundscape: ' + (sounds.length ? sounds.map(norm).join('；') + '。' : 'Natural ambient sound of the location. ')
      + (spoken ? ' (S1) is the only voice that speaks.' : ' Ambient sound only.'),
    'non_diegetic_music: N/A',
  ].filter(line => line !== false && line !== null && line !== undefined && line !== '' || line === '').join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function hailuoVideoPrompt({body = '', shot = {}, references = [], sceneLock = '', extras = [], repair = null, firstFrame = null, lastFrame = null, directorOptics = ''} = {}) {
  const { sounds, header, opening, parts, singleText } = extractCommon(body, shot);
  const mode = promptModeOf(firstFrame, lastFrame);
  const stripImg = s => String(s || '').replace(/@图片[0-9]+|[（(]图片[0-9]+[）)]/gu, '').replace(/\{([^{}]+)\}/gu, '“$1”').trim();
  const camTags = cameraCommands(shot.camera, singleText);
  const camPrefix = camTags.length ? `[${camTags.join(', ')}] ` : '';
  const optics = buildOpticsBrief(shot, directorOptics);
  const perf = buildPerformanceLines(shot, body, extras);
  const blocks = parts.length
    ? parts.map((p, i) => `Shot ${i + 1}${bracketTime(p)} (${p.framing}): ${i === 0 ? camPrefix : ''}${stripImg(withLineDelivery(p.text, shot))}`)
    : [`${camPrefix}${shot.framing ? shot.framing + '，' : ''}${optics ? optics + '。' : ''}${stripImg(withLineDelivery(singleText, shot))}`];
  const sceneParts = mode === 'ref2v'
    ? [header && sentence(header), opening && shot.first_frame_source !== 'previous_reference' && sentence(stripImg(opening)), ...extras.map(sentence), sceneLock && sentence(sceneLock)]
    : [...extras.map(sentence)];
  const scene = sceneParts.filter(Boolean).join(' ');
  const anchor = mode === 'first_last_frame'
    ? 'Transition smoothly from the first frame to the last frame with natural motion pacing and facial micro-expressions.'
    : mode === 'i2v'
      ? 'Continue seamlessly from the first frame, focusing purely on camera motion, acting evolution, and subtle ambient physics.'
      : '';
  const revisionLine = compactRepairNote(repair);
  return [
    anchor,
    ...blocks,
    ...perf,
    scene && `Scene: ${scene}`,
    sounds.length ? `Audio: ${sounds.join('；')}。` : '',
    revisionLine ? `Revision focus: ${sentence(revisionLine)}` : '',
  ].filter(Boolean).join('\n');
}

function seedanceVideoPrompt({body = '', shot = {}, references = [], sceneLock = '', extras = [], repair = null, firstFrame = null, lastFrame = null, directorOptics = ''} = {}) {
  const { sounds, header, opening, parts, singleText, wantsNoSub } = extractCommon(body, shot, 'seedance');
  const mode = promptModeOf(firstFrame, lastFrame);
  const optics = buildOpticsBrief(shot, directorOptics);
  const perf = buildPerformanceLines(shot, body, extras);
  const lens = optics?.replace(/[。.]$/u,'');
  const camera = shot.camera?.trim().replace(/[。.]$/u,'');
  const camLead = [shot.framing && !singleText.startsWith(shot.framing) && '【' + shot.framing + '】',
    camera && !singleText.includes(camera) && '运镜：' + camera,
    lens && !singleText.includes(lens) && !camera?.includes(lens) && lens].filter(Boolean).join('，');
  const refNotes = references.map((ref, i) => {
    const tag = `@图片${i + 1}`;
    if (ref.role === 'portrait') return `${tag}=${ref.name}(角色外观锁定)`;
    if (ref.role === 'sheet') return `${tag}=${ref.name}(多视图外观)`;
    if (ref.role === 'scene') return `${tag}=${ref.name}(场景地标与光向)`;
    if (ref.role === 'staging') return `${tag}=上一镜尾帧(${shot?.first_frame_source === 'previous_reference' ? '仅延续光影与服化，新机位直接入戏' : '延续站位与间距'})`;
    if (ref.role === 'prop') return `${tag}=${ref.name}(道具造型)`;
    return `${tag}=${ref.name}`;
  });
  const shotLines = parts.length
    ? parts.map((p, i) => `Shot ${i + 1}${bracketTime(p)} 【${p.framing}】：${withLineDelivery(p.text.trim(), shot)}`)
    : [`${camLead ? camLead + '。' : ''}${withLineDelivery(singleText, shot)}`];
  // I2V 模式首帧已锁定环境构图，不再前置堆砌冗长场景锁定词和静态起幅，把前 50 字权重留给镜头与动态。
  const sceneLine = mode === 'ref2v'
    ? [header && `【场景：${header}】`, ...extras.map(sentence), sceneLock && sentence(sceneLock)].filter(Boolean).join(' ')
    : [...extras.map(sentence)].filter(Boolean).join(' ');
  const anchorLine = mode === 'first_last_frame'
    ? '以所附首帧自然过渡至尾帧，重点刻画中间物理运动轨迹、微表情渐变与速度节奏。'
    : mode === 'i2v'
      ? '以所附首帧图作为起始画面直接延续动作，不重绘静态外观，专注镜头运动与人物动态。'
      : '';
  const revisionLine = compactRepairNote(repair);
  return [
    anchorLine,
    parts.length && camLead ? `镜头基调：${sentence(camLead)}` : '',
    ...shotLines,
    ...perf,
    refNotes.length ? `参考锚定：${refNotes.join('；')}。` : '',
    mode === 'ref2v' && opening && shot?.first_frame_source !== 'previous_reference' ? `起幅状态：${sentence(opening)}` : '',
    sceneLine,
    sounds.length ? `Audio：${sounds.join('；')}。` : '',
    wantsNoSub ? '【不要字幕】' : '',
    revisionLine ? `返修重点：${sentence(revisionLine)}` : '',
  ].filter(Boolean).join('\n');
}

function klingVideoPrompt({body = '', shot = {}, references = [], sceneLock = '', extras = [], repair = null, firstFrame = null, lastFrame = null, directorOptics = ''} = {}) {
  const { sounds, header, opening, parts, singleText } = extractCommon(body, shot);
  const mode = promptModeOf(firstFrame, lastFrame);
  const optics = buildOpticsBrief(shot, directorOptics);
  const perf = buildPerformanceLines(shot, body, extras);
  const refMap = references.map((r, i) => `图${i + 1}(${r.name})`).join('、');
  const norm = s => String(s || '')
    .replace(/@图片([0-9]+)/gu, '图$1')
    .replace(/\{([^{}]+)\}/gu, '“$1”')
    .trim();
  const blocks = parts.length
    ? parts.map((p, i) => `镜头${i + 1}（${timedFraming(p, '，')}）：${norm(withLineDelivery(p.text, shot))}`)
    : [`${shot.framing ? shot.framing + '，' : ''}${norm(withLineDelivery(singleText, shot))}`];
  const scene = mode === 'ref2v'
    ? [header && sentence(header), opening && shot.first_frame_source !== 'previous_reference' && sentence(norm(opening)), ...extras.map(sentence), sceneLock && sentence(sceneLock)].filter(Boolean).join(' ')
    : [...extras.map(sentence)].filter(Boolean).join(' ');
  const cameraLine = shot.camera
    ? `运镜：${shot.camera}${optics ? '，' + optics : ''}，正常物理速度与真实重量惯性。`
    : `物理表现：${optics ? optics + '，' : ''}正常速度，保持真实重心、受力反馈与布料惯性。`;
  const anchorLine = mode === 'first_last_frame'
    ? '[First-Last Frame I2V] 从首帧自然平滑演进至尾帧，保持主体物理连贯、重心过渡与微表情渐进。'
    : mode === 'i2v'
      ? '[Image-to-Video] 直接从所附首帧自然启动动作，不复述静态外观，专注物理运动与微表情变化。'
      : '';
  const revisionLine = compactRepairNote(repair);
  return [
    anchorLine,
    cameraLine,
    ...blocks,
    ...perf,
    refMap ? `参考图：${refMap}。` : '',
    scene ? `场景与光影：${scene}` : '',
    sounds.length ? `环境与动作声：${sounds.join('；')}。` : '',
    revisionLine ? `返修修正：${sentence(revisionLine)}` : '',
  ].filter(Boolean).join('\n');
}

function wanVideoPrompt({body = '', shot = {}, references = [], sceneLock = '', extras = [], repair = null, firstFrame = null, lastFrame = null, directorOptics = ''} = {}) {
  const { sounds, header, opening, parts, singleText } = extractCommon(body, shot);
  const mode = promptModeOf(firstFrame, lastFrame);
  const optics = buildOpticsBrief(shot, directorOptics);
  const perf = buildPerformanceLines(shot, body, extras);
  const norm = s => String(s || '').replace(/@图片[0-9]+|[（(]图片[0-9]+[）)]/gu, '').replace(/\{([^{}]+)\}/gu, '“$1”').trim();
  const scene = mode === 'ref2v'
    ? [header && sentence(header), opening && shot.first_frame_source !== 'previous_reference' && sentence(norm(opening)), ...extras.map(sentence), sceneLock && sentence(sceneLock)].filter(Boolean).join(' ')
    : [...extras.map(sentence)].filter(Boolean).join(' ');
  const lead = mode === 'first_last_frame' ? 'Transition cleanly from first frame to last frame. ' : mode === 'i2v' ? 'Continue strictly from first frame. ' : '';
  const blocks = parts.length
    ? parts.map((p, i) => `Shot ${i + 1}${bracketTime(p)} (${p.framing}): ${i === 0 ? lead : ''}${norm(withLineDelivery(p.text, shot))}`)
    : [`Shot 1${bracketTime({start: 0, end: shot.duration})} (${shot.framing || '中景'}): ${lead}${norm(withLineDelivery(singleText, shot))}`];
  const camSpec = [shot.camera, optics].filter(Boolean).join('，');
  const revisionLine = compactRepairNote(repair);
  return [
    camSpec ? `Camera: ${camSpec}` : '',
    ...blocks,
    ...perf,
    scene && `Scene: ${scene}`,
    sounds.length ? `Audio: ${sounds.join('；')}。` : '',
    revisionLine ? `Revision focus: ${sentence(revisionLine)}` : '',
  ].filter(Boolean).join('\n');
}

function veoVideoPrompt({body = '', shot = {}, references = [], sceneLock = '', extras = [], repair = null, firstFrame = null, lastFrame = null, directorOptics = ''} = {}) {
  const { sounds, header, opening, parts, singleText } = extractCommon(body, shot);
  const mode = promptModeOf(firstFrame, lastFrame);
  const optics = buildOpticsBrief(shot, directorOptics);
  const perf = buildPerformanceLines(shot, body, extras);
  const camEnglish = veoCameraEnglish(shot.framing, shot.camera, optics);
  const norm = s => String(s || '').replace(/@图片[0-9]+|[（(]图片[0-9]+[）)]/gu, '').replace(/\{([^{}]+)\}/gu, '"$1"').trim();
  const blocks = parts.length
    ? parts.map((p, i) => `Shot ${i + 1} (${timedFraming(p)}): ${norm(withLineDelivery(p.text, shot))}`)
    : [`${shot.framing ? shot.framing + '. ' : ''}${norm(withLineDelivery(singleText, shot))}`];
  const scene = mode === 'ref2v'
    ? [header && sentence(header), opening && shot.first_frame_source !== 'previous_reference' && sentence(norm(opening)), ...extras.map(sentence), sceneLock && sentence(sceneLock)].filter(Boolean).join(' ')
    : [...extras.map(sentence)].filter(Boolean).join(' ');
  const delivery = typeof shot?.line_delivery === 'string' ? shot.line_delivery.trim() : '';
  const audioItems = [
    delivery && `Voice delivery: ${delivery}`,
    ...sounds,
  ].filter(Boolean);
  const anchorLine = mode === 'first_last_frame'
    ? 'Continue directly from the provided first frame and transition smoothly to the target last frame, focusing on physical motion and micro-expressions.'
    : mode === 'i2v'
      ? 'Continue directly from the provided first frame, focusing on physical motion and camera dynamics.'
      : '';
  const revisionLine = compactRepairNote(repair);
  return [
    anchorLine,
    camEnglish ? `Camera & Lens: ${camEnglish}.` : '',
    ...blocks,
    ...perf,
    scene ? `Setting & Lighting: ${scene}` : '',
    audioItems.length ? `Audio: ${audioItems.join('; ')}.` : 'Audio: Natural ambient sound matching the action.',
    revisionLine ? `Revision focus: ${sentence(revisionLine)}` : '',
  ].filter(Boolean).join('\n');
}

function viduVideoPrompt({body = '', shot = {}, references = [], sceneLock = '', extras = [], repair = null, firstFrame = null, lastFrame = null, directorOptics = ''} = {}) {
  const { sounds, header, opening, parts, singleText } = extractCommon(body, shot);
  const mode = promptModeOf(firstFrame, lastFrame);
  const optics = buildOpticsBrief(shot, directorOptics);
  const perf = buildPerformanceLines(shot, body, extras);
  const norm = s => String(s || '').replace(/\{([^{}]+)\}/gu, '“$1”').trim();
  const beats = parts.length
    ? parts.map((p, i) => `Beat ${i + 1} (${timedFraming(p)}): ${norm(withLineDelivery(p.text, shot))}`)
    : [`Beat 1 (${shot.framing || '中景'}): ${norm(withLineDelivery(singleText, shot))}`];
  const scene = mode === 'ref2v'
    ? [header && sentence(header), opening && shot.first_frame_source !== 'previous_reference' && sentence(norm(opening)), ...extras.map(sentence), sceneLock && sentence(sceneLock)].filter(Boolean).join(' ')
    : [...extras.map(sentence)].filter(Boolean).join(' ');
  const camSpec = [shot.camera, optics].filter(Boolean).join('，');
  const revisionLine = compactRepairNote(repair);
  return [
    mode === 'first_last_frame' ? '首尾帧平滑过渡：按物理速度曲线连接起幅与落幅动作。' : mode === 'i2v' ? '从首帧直接起势，聚焦动态与微表情。' : '',
    camSpec ? `Camera: ${camSpec}` : '',
    ...beats,
    ...perf,
    scene ? `Scene: ${scene}` : '',
    sounds.length ? `Audio: ${sounds.join('；')}。` : '',
    revisionLine ? `Revision: ${sentence(revisionLine)}` : '',
  ].filter(Boolean).join('\n');
}

export function compileVideoPrompt(route, opts = {}) {
  const family = detectVideoModelFamily(route);
  if (!family) return null;
  const multiShot = isBatch(String(opts.body || ''));
  const promptMode = promptModeOf(opts.firstFrame, opts.lastFrame);
  if (family === 'minimax-h3') {
    return { prompt: h3VideoPrompt(opts), promptFormat: 'minimax-h3', promptMode, keepStagingPropRefs: true };
  }
  if (family === 'hailuo') {
    return { prompt: hailuoVideoPrompt(opts), promptFormat: 'hailuo', promptMode, keepStagingPropRefs: false };
  }
  if (family === 'seedance') {
    return { prompt: seedanceVideoPrompt(opts), promptFormat: 'seedance', promptMode, keepStagingPropRefs: true };
  }
  if (family === 'kling') {
    return { prompt: klingVideoPrompt(opts), promptFormat: 'kling', promptMode, keepStagingPropRefs: true };
  }
  if (family === 'wan') {
    return {
      prompt: wanVideoPrompt(opts),
      promptFormat: 'wan',
      promptMode,
      keepStagingPropRefs: false,
      ...(multiShot ? { modelParams: { multi_shots: true } } : {}),
    };
  }
  if (family === 'veo') {
    return { prompt: veoVideoPrompt(opts), promptFormat: 'veo', promptMode, keepStagingPropRefs: false };
  }
  if (family === 'vidu') {
    return { prompt: viduVideoPrompt(opts), promptFormat: 'vidu', promptMode, keepStagingPropRefs: true };
  }
  return null;
}
