// Structured rhythm & motion blueprint (OB Blueprint.md) parser, validator, serializer,
// reference-film draft generator, and curated built-in templates.
// Contains only abstract timing, roles, audio cues, and template slots — never copyrighted source media.
import { invalid } from './errors.js';
import { WEB_MOTION_TEMPLATES, WEB_MOTION_THEMES } from '../media/web-motion-templates.js';
import { isBrandStyle } from '../media/brand-layout.js';
import { CAPTION_PRESETS } from '../media/caption-motion.js';

export const BLUEPRINT_SCHEMA = 'openbacklot.blueprint/v1';
export const BLUEPRINT_CATEGORIES = ['launch', 'oral', 'trailer', 'qa', 'recap', 'custom'];
export const BLUEPRINT_CARRIERS = ['footage', 'ai_shot', 'motion'];
export const BLUEPRINT_RATIOS = ['16:9', '9:16', '1:1'];

const ID_RE = /^(?:builtin:)?[a-z0-9][a-z0-9_-]{1,63}$/;
const round3 = n => Math.round(n * 1000) / 1000;

function need(ok, message) {
  if (!ok) throw invalid(message);
}

function cleanCell(v) {
  return String(v ?? '').replace(/\|/g, '/').replace(/[\r\n]+/g, ' ').trim();
}

export function normalizeBlueprint(raw) {
  need(raw && typeof raw === 'object' && !Array.isArray(raw), '蓝图须为对象');
  const schema = raw.schema ?? BLUEPRINT_SCHEMA;
  need(schema === BLUEPRINT_SCHEMA, '蓝图 schema 须为 ' + BLUEPRINT_SCHEMA);
  const id = String(raw.id ?? '').trim();
  need(ID_RE.test(id), '蓝图 id 须为 2–64 位小写字母、数字、连字符或下划线');
  const name = String(raw.name ?? '').trim();
  need(name.length >= 1 && name.length <= 100, '蓝图名称须为 1–100 字');
  const category = raw.category ?? 'custom';
  need(BLUEPRINT_CATEGORIES.includes(category), '蓝图分类须为 ' + BLUEPRINT_CATEGORIES.join(' / '));
  const aspectRatio = String(raw.aspectRatio ?? '9:16').trim();
  need(BLUEPRINT_RATIOS.includes(aspectRatio), '蓝图画幅须为 ' + BLUEPRINT_RATIOS.join(' / '));
  const theme = raw.theme ?? 'midnight';
  need(Object.hasOwn(WEB_MOTION_THEMES, theme), '蓝图主题须为 ' + Object.keys(WEB_MOTION_THEMES).join(' / '));
  const captionPreset = raw.captionPreset ?? 'none';
  need(typeof captionPreset === 'string' && (CAPTION_PRESETS.includes(captionPreset) || isBrandStyle({ preset: captionPreset })), '蓝图字幕预设无效');

  const rules = Array.isArray(raw.rules)
    ? raw.rules.map(r => String(r ?? '').trim()).filter(Boolean).slice(0, 20)
    : [];

  need(Array.isArray(raw.shots) && raw.shots.length >= 1 && raw.shots.length <= 80, '蓝图镜头序列须包含 1–80 段');
  const shots = raw.shots.map((s, idx) => {
    need(s && typeof s === 'object' && !Array.isArray(s), `第 ${idx + 1} 段蓝图镜头须为对象`);
    const duration = Number(s.duration);
    need(Number.isFinite(duration) && duration >= 0.4 && duration <= 60, `第 ${idx + 1} 段蓝图时长须为 0.4–60 秒`);
    const carrier = s.carrier ?? 'footage';
    need(BLUEPRINT_CARRIERS.includes(carrier), `第 ${idx + 1} 段载体类型须为 ${BLUEPRINT_CARRIERS.join(' / ')}`);
    const template = String(s.template ?? (carrier === 'motion' ? 'kinetic_title' : '-')).trim() || '-';
    if (carrier === 'motion') {
      need(WEB_MOTION_TEMPLATES.includes(template), `第 ${idx + 1} 段 motion 模板无效：${template}`);
    }
    const role = String(s.role ?? 'beat').trim().slice(0, 40) || 'beat';
    const overlay = String(s.overlay ?? 'none').trim().slice(0, 120) || 'none';
    const audioCue = String(s.audioCue ?? '-').trim().slice(0, 120) || '-';
    const slot = String(s.slot ?? `slot_${idx + 1}`).trim().replace(/^\{\{|\}\}$/g, '').slice(0, 64) || `slot_${idx + 1}`;
    return {
      seq: idx + 1,
      role,
      duration: round3(duration),
      carrier,
      template,
      overlay,
      audioCue,
      slot
    };
  });

  const computedTotal = round3(shots.reduce((sum, s) => sum + s.duration, 0));
  const targetDuration = raw.targetDuration != null && Number.isFinite(Number(raw.targetDuration))
    ? round3(Number(raw.targetDuration))
    : computedTotal;
  need(targetDuration >= 1 && targetDuration <= 600, '蓝图目标时长须为 1–600 秒');

  const sourceReference = raw.sourceReference && typeof raw.sourceReference === 'object'
    ? {
      ...(Number.isFinite(Number(raw.sourceReference.measuredDuration)) && { measuredDuration: round3(Number(raw.sourceReference.measuredDuration)) }),
      ...(Number.isInteger(Number(raw.sourceReference.shots)) && { shots: Number(raw.sourceReference.shots) }),
      ...(Number.isFinite(Number(raw.sourceReference.medianShotSec)) && { medianShotSec: round3(Number(raw.sourceReference.medianShotSec)) })
    }
    : null;

  return {
    schema: BLUEPRINT_SCHEMA,
    id,
    name,
    category,
    aspectRatio,
    targetDuration,
    theme,
    captionPreset,
    ...(sourceReference && Object.keys(sourceReference).length ? { sourceReference } : {}),
    rules,
    shots
  };
}

export function serializeBlueprintMarkdown(raw) {
  const bp = normalizeBlueprint(raw);
  const fm = [
    '---',
    `schema: ${bp.schema}`,
    `id: ${bp.id}`,
    `name: ${bp.name}`,
    `category: ${bp.category}`,
    `aspectRatio: "${bp.aspectRatio}"`,
    `targetDuration: ${bp.targetDuration}`,
    `theme: ${bp.theme}`,
    `captionPreset: ${bp.captionPreset}`
  ];
  if (bp.sourceReference) {
    fm.push('sourceReference:');
    if (bp.sourceReference.measuredDuration != null) fm.push(`  measuredDuration: ${bp.sourceReference.measuredDuration}`);
    if (bp.sourceReference.shots != null) fm.push(`  shots: ${bp.sourceReference.shots}`);
    if (bp.sourceReference.medianShotSec != null) fm.push(`  medianShotSec: ${bp.sourceReference.medianShotSec}`);
  }
  fm.push('---', '', '## 节奏与声画规则');
  if (bp.rules.length) {
    for (const r of bp.rules) fm.push(`- ${r.replace(/[\r\n]+/g, ' ')}`);
  } else {
    fm.push('- 按镜头表时长与声画落点控制节奏，保留原片有效气口');
  }
  fm.push('', '## 镜头与包装序列',
    '| seq | role | duration | carrier | template | overlay | audioCue | slot |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const s of bp.shots) {
    fm.push(`| ${s.seq} | ${cleanCell(s.role)} | ${s.duration} | ${s.carrier} | ${cleanCell(s.template)} | ${cleanCell(s.overlay)} | ${cleanCell(s.audioCue)} | {{${cleanCell(s.slot)}}} |`);
  }
  return fm.join('\n') + '\n';
}

function unquote(v) {
  const s = v.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
  return s;
}

export function parseBlueprintMarkdown(markdown) {
  need(typeof markdown === 'string' && markdown.trim().length > 0 && markdown.length <= 120_000, 'Blueprint.md 内容须为 1–120000 字');
  const text = markdown.replace(/\r\n/g, '\n');
  const fmMatch = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  need(fmMatch, 'Blueprint.md 缺少 YAML Frontmatter（需以 --- 包裹）');
  const [, fmText, body] = fmMatch;

  const meta = {};
  let currentNested = null;
  for (const rawLine of fmText.split('\n')) {
    const line = rawLine.replace(/\s+$/, '');
    if (!line || line.trim().startsWith('#')) continue;
    if (line.startsWith('  ') && currentNested) {
      const m = /^\s+([a-zA-Z0-9_]+)\s*:\s*(.*)$/.exec(line);
      if (m) {
        const val = unquote(m[2]);
        meta[currentNested][m[1]] = /^\d+(?:\.\d+)?$/.test(val) ? Number(val) : val;
      }
      continue;
    }
    const m = /^([a-zA-Z0-9_]+)\s*:\s*(.*)$/.exec(line);
    need(m, `Frontmatter 语法无效：${line}`);
    const [, key, rest] = m;
    if (!rest.trim()) {
      meta[key] = {};
      currentNested = key;
    } else {
      currentNested = null;
      const val = unquote(rest);
      meta[key] = (key === 'targetDuration' && /^\d+(?:\.\d+)?$/.test(val)) ? Number(val) : val;
    }
  }

  const rules = [];
  const shots = [];
  let section = null;
  let tableHeader = null;

  for (const rawLine of body.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^##\s+/.test(line)) {
      if (line.includes('规则')) section = 'rules';
      else if (line.includes('镜头') || line.includes('序列')) section = 'shots';
      else section = null;
      continue;
    }
    if (section === 'rules' && /^[-*]\s+/.test(line)) {
      rules.push(line.replace(/^[-*]\s+/, '').trim());
      continue;
    }
    if (line.startsWith('|') && line.endsWith('|')) {
      const cells = line.slice(1, -1).split('|').map(c => c.trim());
      if (cells.every(c => /^:?-{2,}:?$/.test(c))) continue;
      if (!tableHeader) {
        tableHeader = cells.map(c => c.toLowerCase());
        continue;
      }
      const row = {};
      tableHeader.forEach((col, i) => { row[col] = cells[i] ?? ''; });
      shots.push({
        seq: Number(row.seq) || shots.length + 1,
        role: row.role || 'beat',
        duration: Number(row.duration),
        carrier: row.carrier || 'footage',
        template: row.template || '-',
        overlay: row.overlay || 'none',
        audioCue: row.audiocue || row['audio_cue'] || '-',
        slot: row.slot || `slot_${shots.length + 1}`
      });
    }
  }

  return normalizeBlueprint({ ...meta, rules, shots });
}

/**
 * Convert a registered reference-film observation record into an editable Blueprint draft.
 * Only uses measured timing, cuts, sound cues, and notes — never copies source frames or files.
 */
export function draftBlueprintFromReference(film, options = {}) {
  need(film && film.record, '参考片分析记录无效');
  const rec = film.record;
  const total = Number(rec.duration) || 0;
  need(total >= 0.5, '参考片缺少有效时长，无法生成蓝图');

  const cuts = (rec.cuts ?? []).filter(t => Number.isFinite(t) && t > 0.2 && t < total - 0.2).sort((a, b) => a - b);
  // Blueprint durations use milliseconds. Floor each absolute boundary once,
  // then take differences, so rounding never shifts later cuts cumulatively.
  // Absorb sub-400ms fragments instead of dropping their time.
  const totalMs = Math.round(total * 1000);
  const edges = [0];
  for (const t of cuts) {
    const at = Math.floor(Math.round(t * 1e6) / 1000);
    if (at - edges.at(-1) >= 400 && totalMs - at >= 400) edges.push(at);
  }
  edges.push(totalMs);
  const segments = [];
  for (let i = 1; i < edges.length; i++) {
    const start = edges[i - 1], end = edges[i];
    // Long uninterrupted sections still need to fit the 60s blueprint limit.
    const parts = Math.ceil((end - start) / 60000);
    let from = start;
    for (let j = 1; j <= parts; j++) {
      const to = start + Math.floor((end - start) * j / parts);
      segments.push({ start: from / 1000, end: to / 1000, duration: (to - from) / 1000 });
      from = to;
    }
  }

  const againstCuts = rec.sound?.againstCuts ?? [];
  const notes = rec.notes ?? [];
  const shots = segments.map((seg, i) => {
    const cueNearCut = againstCuts.find(x => Math.abs(x.cut - seg.start) < 0.25);
    const noteInSeg = notes.find(n => n.at >= seg.start - 0.15 && n.at < seg.end);
    const role = i === 0 ? 'hook' : i === segments.length - 1 ? 'outro' : noteInSeg?.kind || 'beat';
    const audioCue = cueNearCut
      ? (cueNearCut.gap > 0 ? `先声后画 +${cueNearCut.gap}s` : cueNearCut.gap < 0 ? `先画后声 ${cueNearCut.gap}s` : '声画齐切')
      : (noteInSeg?.kind === 'sound' ? noteInSeg.note.slice(0, 40) : '-');
    return {
      seq: i + 1,
      role,
      duration: seg.duration,
      carrier: 'footage',
      template: '-',
      overlay: 'none',
      audioCue,
      slot: `shot_${i + 1}`
    };
  });

  const rules = [];
  if (rec.rhythm) {
    rules.push(`参考节奏：共 ${rec.rhythm.shots} 镜，镜头时长中位数 ${rec.rhythm.median ?? '-'} 秒，开场前 ${rec.rhythm.opening?.seconds ?? 10} 秒硬切 ${rec.rhythm.opening?.cuts ?? 0} 次`);
  }
  if (againstCuts.length) {
    const preSound = againstCuts.filter(x => x.gap > 0.08).length;
    if (preSound) rules.push(`声音引导：检测到 ${preSound} 处声先画后（L-cut），建议沿用声画错位过渡`);
  }
  if (rec.holds?.length) {
    rules.push(`留白停顿：包含 ${rec.holds.length} 处明显停留/长镜，注意保留节奏呼吸感`);
  }
  if (notes.length) {
    for (const n of notes.slice(0, 5)) rules.push(`${n.at}s [${n.kind}] ${n.note}`);
  }
  if (!rules.length) rules.push('按参考片实测切点分配镜头时长，结合画面抽帧补充各段角色与动效槽位');

  const safeId = (options.id || `ref_${String(film.id || 'film').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20)}`).slice(0, 64);
  const bp = normalizeBlueprint({
    schema: BLUEPRINT_SCHEMA,
    id: safeId,
    name: options.name || `参考蓝图 · ${String(film.name || '未命名').replace(/\.[^.]+$/, '').slice(0, 40)}`,
    category: options.category || 'custom',
    aspectRatio: options.aspectRatio || '9:16',
    targetDuration: round3(total),
    theme: options.theme || 'midnight',
    captionPreset: options.captionPreset || 'none',
    sourceReference: {
      measuredDuration: round3(total),
      shots: rec.rhythm?.shots ?? shots.length,
      ...(rec.rhythm?.median != null && { medianShotSec: rec.rhythm.median })
    },
    rules,
    shots
  });

  return {
    blueprint: bp,
    markdown: serializeBlueprintMarkdown(bp),
    forAgent: [
      '结合参考片抽帧补全各段 role（如 hook / pain / demo / reveal / cta）',
      '将图文/片头/数据展示段把 carrier 改为 motion 并选定内置模板',
      '为口播或说明段落补全 captionPreset 与 overlay（如 callout:badge）'
    ]
  };
}

export const BUILTIN_BLUEPRINTS = [
  normalizeBlueprint({
    id: 'builtin:oral-highlight-60s',
    name: '真人口播荧光卡点（60s）',
    category: 'oral',
    aspectRatio: '9:16',
    targetDuration: 60,
    theme: 'midnight',
    captionPreset: 'neon_highlight',
    rules: [
      '前 2.5 秒用大字钩子卡定题，随即切入真人口播并开启荧光逐词字幕',
      '每讲到一个核心结论或数据，在右上角弹出要点弹卡（3–4 秒）并避开底部字幕区',
      '结尾 3 秒用标题卡收口，强化行动号召'
    ],
    shots: [
      { seq: 1, role: 'hook', duration: 2.5, carrier: 'motion', template: 'kinetic_title', overlay: 'none', audioCue: '0.0s 重音开场', slot: 'hook_title' },
      { seq: 2, role: 'setup', duration: 15, carrier: 'footage', template: '-', overlay: 'callout:badge', audioCue: '人声直进', slot: 'oral_part_1' },
      { seq: 3, role: 'proof', duration: 18, carrier: 'footage', template: '-', overlay: 'callout:stat', audioCue: '关键数据弹卡', slot: 'oral_part_2' },
      { seq: 4, role: 'demo', duration: 21.5, carrier: 'footage', template: '-', overlay: 'callout:bullet_list', audioCue: '要点清单同步', slot: 'oral_part_3' },
      { seq: 5, role: 'cta', duration: 3, carrier: 'motion', template: 'title_card', overlay: 'none', audioCue: '音乐渐弱收尾', slot: 'cta_title' }
    ]
  }),
  normalizeBlueprint({
    id: 'builtin:product-launch-30s',
    name: '快节奏产品发布片（30s）',
    category: 'launch',
    aspectRatio: '16:9',
    targetDuration: 30,
    theme: 'apple_light',
    captionPreset: 'minimal_bar',
    rules: [
      '开场 2 秒极简大字定调，节奏紧凑，每镜控制在 2–5 秒',
      '产品界面展示使用 feature_showcase 轻推镜并聚光高亮核心功能区',
      '高潮段用 metric_counter 数字滚动放大效果对比，最后 2.5 秒品牌收口'
    ],
    shots: [
      { seq: 1, role: 'hook', duration: 2.5, carrier: 'motion', template: 'kinetic_title', overlay: 'none', audioCue: '0.0s 节拍重音', slot: 'launch_hook' },
      { seq: 2, role: 'pain', duration: 4.5, carrier: 'footage', template: '-', overlay: 'callout:badge', audioCue: 'L-cut +0.3s 先声后画', slot: 'clip_problem' },
      { seq: 3, role: 'reveal', duration: 3.0, carrier: 'motion', template: 'chapter_card', overlay: 'none', audioCue: '转场重音', slot: 'product_name' },
      { seq: 4, role: 'demo_1', duration: 5.5, carrier: 'motion', template: 'feature_showcase', overlay: 'none', audioCue: '1.2s 聚光高亮', slot: 'img_feature_1' },
      { seq: 5, role: 'demo_2', duration: 5.5, carrier: 'motion', template: 'feature_showcase', overlay: 'none', audioCue: '1.2s 聚光高亮', slot: 'img_feature_2' },
      { seq: 6, role: 'metric', duration: 4.0, carrier: 'motion', template: 'metric_counter', overlay: 'none', audioCue: '数据递增卡点', slot: 'metric_headline' },
      { seq: 7, role: 'social_proof', duration: 2.5, carrier: 'footage', template: '-', overlay: 'callout:quote', audioCue: '原声或配乐推高', slot: 'clip_ending' },
      { seq: 8, role: 'cta', duration: 2.5, carrier: 'motion', template: 'kinetic_title', overlay: 'none', audioCue: '收拍留白', slot: 'cta_brand' }
    ]
  }),
  normalizeBlueprint({
    id: 'builtin:drama-trailer-45s',
    name: '短剧悬疑预告（45s）',
    category: 'trailer',
    aspectRatio: '9:16',
    targetDuration: 45,
    theme: 'amber_noir',
    captionPreset: 'none',
    rules: [
      '先听见关键环境音效再出主画面（L-cut 0.3–0.5s），前 6 秒建立异常事件',
      '用黑底章节卡切分“异常—升级—悬念反转”三段，关键反转前留 0.5 秒静音',
      '末尾只抛核心悬念不剧透谜底，片名卡压轴'
    ],
    shots: [
      { seq: 1, role: 'hook', duration: 4.0, carrier: 'ai_shot', template: '-', overlay: 'none', audioCue: '环境声早入 0.4s', slot: 'shot_anomaly' },
      { seq: 2, role: 'chapter_1', duration: 2.0, carrier: 'motion', template: 'chapter_card', overlay: 'none', audioCue: '低频重击', slot: 'chapter_1_title' },
      { seq: 3, role: 'setup', duration: 8.0, carrier: 'ai_shot', template: '-', overlay: 'none', audioCue: '压低配乐突出台词', slot: 'shot_conflict' },
      { seq: 4, role: 'clue', duration: 5.0, carrier: 'motion', template: 'chat_bubble', overlay: 'none', audioCue: '消息提示音', slot: 'clue_messages' },
      { seq: 5, role: 'escalation', duration: 10.0, carrier: 'ai_shot', template: '-', overlay: 'none', audioCue: '鼓点加速', slot: 'shot_chase' },
      { seq: 6, role: 'twist', duration: 8.0, carrier: 'ai_shot', template: '-', overlay: 'none', audioCue: '反转前 0.5s 骤静', slot: 'shot_twist' },
      { seq: 7, role: 'cliffhanger', duration: 4.5, carrier: 'ai_shot', template: '-', overlay: 'none', audioCue: '尾句回响', slot: 'shot_cliffhanger' },
      { seq: 8, role: 'title', duration: 3.5, carrier: 'motion', template: 'title_card', overlay: 'none', audioCue: '剧名重音收尾', slot: 'drama_title' }
    ]
  }),
  normalizeBlueprint({
    id: 'builtin:qa-split-45s',
    name: '问答拆条与聊天气泡（45s）',
    category: 'qa',
    aspectRatio: '9:16',
    targetDuration: 45,
    theme: 'clean_paper',
    captionPreset: 'box_pop',
    rules: [
      '开场用手机聊天气泡直接抛出观众提问，3.5 秒内直奔主题',
      '实拍解答开启 box_pop 块状弹窗逐词字幕，强调关键词',
      '总结段叠加要点清单弹卡，方便截图收藏'
    ],
    shots: [
      { seq: 1, role: 'question', duration: 3.5, carrier: 'motion', template: 'chat_bubble', overlay: 'none', audioCue: '气泡弹出音效', slot: 'qa_question' },
      { seq: 2, role: 'answer_core', duration: 18.0, carrier: 'footage', template: '-', overlay: 'callout:badge', audioCue: '直接切入结论', slot: 'clip_answer_1' },
      { seq: 3, role: 'answer_detail', duration: 20.5, carrier: 'footage', template: '-', overlay: 'callout:bullet_list', audioCue: '总结三要点', slot: 'clip_answer_2' },
      { seq: 4, role: 'cta', duration: 3.0, carrier: 'motion', template: 'title_card', overlay: 'none', audioCue: '轻快收口', slot: 'qa_cta' }
    ]
  }),
  normalizeBlueprint({
    id: 'builtin:fast-recap-20s',
    name: '纯剪辑 20 秒卡点混剪',
    category: 'recap',
    aspectRatio: '9:16',
    targetDuration: 20,
    theme: 'terminal_dark',
    captionPreset: 'clean_karaoke',
    rules: [
      '全片 8 镜快切，平均每镜 2.2 秒，适合活动回顾或高光集锦',
      '首尾用动效标题卡包边，中间实拍片段尽量保留运动瞬间'
    ],
    shots: [
      { seq: 1, role: 'intro', duration: 2.0, carrier: 'motion', template: 'kinetic_title', overlay: 'none', audioCue: '起拍进入', slot: 'recap_title' },
      { seq: 2, role: 'beat_1', duration: 2.5, carrier: 'footage', template: '-', overlay: 'none', audioCue: '第一拍', slot: 'clip_1' },
      { seq: 3, role: 'beat_2', duration: 2.5, carrier: 'footage', template: '-', overlay: 'none', audioCue: '第二拍', slot: 'clip_2' },
      { seq: 4, role: 'beat_3', duration: 2.5, carrier: 'footage', template: '-', overlay: 'none', audioCue: '第三拍', slot: 'clip_3' },
      { seq: 5, role: 'beat_4', duration: 2.5, carrier: 'footage', template: '-', overlay: 'callout:stat', audioCue: '高光数据', slot: 'clip_4' },
      { seq: 6, role: 'beat_5', duration: 2.5, carrier: 'footage', template: '-', overlay: 'none', audioCue: '第五拍', slot: 'clip_5' },
      { seq: 7, role: 'beat_6', duration: 3.0, carrier: 'footage', template: '-', overlay: 'none', audioCue: '情绪拉升', slot: 'clip_6' },
      { seq: 8, role: 'outro', duration: 2.5, carrier: 'motion', template: 'title_card', overlay: 'none', audioCue: '收拍定格', slot: 'recap_outro' }
    ]
  }),
  normalizeBlueprint({
    id: 'builtin:drama-episode-90s',
    name: '短剧单集黄金结构（90s）',
    category: 'custom',
    aspectRatio: '9:16',
    targetDuration: 90,
    theme: 'amber_noir',
    captionPreset: 'none',
    rules: [
      '前 3 秒直接进冲突或上集钩子，不做铺垫和片头',
      '每 12–15 秒给一次信息增量：新人物、新证据或态度翻转',
      '两次反转之间用一段爽点释放情绪，末尾停在未解决的问题上',
      '最后 3 秒留给悬念收尾条，不在本集给出答案'
    ],
    shots: [
      { seq: 1, role: 'hook', duration: 3, carrier: 'ai_shot', template: '-', overlay: 'none', audioCue: '上集尾句或重音切入', slot: 'shot_hook' },
      { seq: 2, role: 'conflict', duration: 12, carrier: 'ai_shot', template: '-', overlay: 'none', audioCue: '对白直进 压低配乐', slot: 'shot_conflict' },
      { seq: 3, role: 'escalation', duration: 15, carrier: 'ai_shot', template: '-', overlay: 'none', audioCue: '鼓点渐密', slot: 'shot_escalation' },
      { seq: 4, role: 'twist_1', duration: 10, carrier: 'ai_shot', template: '-', overlay: 'none', audioCue: '反转前 0.5s 骤静', slot: 'shot_twist_1' },
      { seq: 5, role: 'emotion', duration: 15, carrier: 'ai_shot', template: '-', overlay: 'none', audioCue: '弦乐托起情绪', slot: 'shot_emotion' },
      { seq: 6, role: 'payoff', duration: 15, carrier: 'ai_shot', template: '-', overlay: 'none', audioCue: '爽点重音 配乐放开', slot: 'shot_payoff' },
      { seq: 7, role: 'twist_2', duration: 12, carrier: 'ai_shot', template: '-', overlay: 'none', audioCue: '低频下潜', slot: 'shot_twist_2' },
      { seq: 8, role: 'cliffhanger', duration: 5, carrier: 'ai_shot', template: '-', overlay: 'none', audioCue: '尾句回响后静音', slot: 'shot_cliffhanger' },
      { seq: 9, role: 'to_be_continued', duration: 3, carrier: 'motion', template: 'title_card', overlay: 'none', audioCue: '悬念音效收尾', slot: 'next_episode_title' }
    ]
  }),
  normalizeBlueprint({
    id: 'builtin:ecom-seeding-30s',
    name: '种草带货（30s）',
    category: 'launch',
    aspectRatio: '9:16',
    targetDuration: 30,
    theme: 'clean_paper',
    captionPreset: 'box_pop',
    rules: [
      '前 3 秒先讲痛点或使用前的窘境，不先报品牌',
      '产品特写每镜 3–4 秒，只讲一个卖点，配逐词字幕',
      '用一个可验证的数字或对比做证明，再给价格和行动指令'
    ],
    shots: [
      { seq: 1, role: 'pain', duration: 3, carrier: 'footage', template: '-', overlay: 'callout:badge', audioCue: '人声直进', slot: 'clip_pain' },
      { seq: 2, role: 'reveal', duration: 3, carrier: 'motion', template: 'kinetic_title', overlay: 'none', audioCue: '转场重音', slot: 'product_name' },
      { seq: 3, role: 'demo_1', duration: 4, carrier: 'footage', template: '-', overlay: 'callout:badge', audioCue: '卖点一 轻节拍', slot: 'clip_demo_1' },
      { seq: 4, role: 'demo_2', duration: 4, carrier: 'footage', template: '-', overlay: 'callout:badge', audioCue: '卖点二', slot: 'clip_demo_2' },
      { seq: 5, role: 'demo_3', duration: 4, carrier: 'footage', template: '-', overlay: 'callout:badge', audioCue: '卖点三', slot: 'clip_demo_3' },
      { seq: 6, role: 'proof', duration: 4, carrier: 'motion', template: 'metric_counter', overlay: 'none', audioCue: '数字滚动卡点', slot: 'proof_metric' },
      { seq: 7, role: 'offer', duration: 4, carrier: 'footage', template: '-', overlay: 'callout:stat', audioCue: '到手价重音', slot: 'clip_offer' },
      { seq: 8, role: 'cta', duration: 4, carrier: 'motion', template: 'title_card', overlay: 'none', audioCue: '收拍留白', slot: 'cta_buy' }
    ]
  }),
  normalizeBlueprint({
    id: 'builtin:knowledge-3points-60s',
    name: '知识科普三要点（60s）',
    category: 'oral',
    aspectRatio: '9:16',
    targetDuration: 60,
    theme: 'midnight',
    captionPreset: 'neon_highlight',
    rules: [
      '开场用一个反常识的问题定题，7 秒内先给结论',
      '三个要点各占约 14 秒，每个要点开头弹出章节条',
      '总结段把三点收成一张清单，方便截图收藏'
    ],
    shots: [
      { seq: 1, role: 'question', duration: 3, carrier: 'motion', template: 'kinetic_title', overlay: 'none', audioCue: '0.0s 重音开场', slot: 'hook_question' },
      { seq: 2, role: 'answer_first', duration: 7, carrier: 'footage', template: '-', overlay: 'callout:badge', audioCue: '人声直进', slot: 'oral_answer' },
      { seq: 3, role: 'point_1', duration: 14, carrier: 'footage', template: '-', overlay: 'callout:chapter', audioCue: '要点一 章节提示音', slot: 'oral_point_1' },
      { seq: 4, role: 'point_2', duration: 14, carrier: 'footage', template: '-', overlay: 'callout:chapter', audioCue: '要点二', slot: 'oral_point_2' },
      { seq: 5, role: 'point_3', duration: 14, carrier: 'footage', template: '-', overlay: 'callout:chapter', audioCue: '要点三', slot: 'oral_point_3' },
      { seq: 6, role: 'summary', duration: 5, carrier: 'footage', template: '-', overlay: 'callout:bullet_list', audioCue: '清单逐条出现', slot: 'oral_summary' },
      { seq: 7, role: 'cta', duration: 3, carrier: 'motion', template: 'title_card', overlay: 'none', audioCue: '音乐渐弱收尾', slot: 'cta_follow' }
    ]
  }),
  normalizeBlueprint({
    id: 'builtin:tutorial-3steps-40s',
    name: '三步教程（40s）',
    category: 'oral',
    aspectRatio: '9:16',
    targetDuration: 40,
    theme: 'apple_light',
    captionPreset: 'minimal_bar',
    rules: [
      '先用 3 秒展示做完的效果，再开始讲步骤',
      '每一步先出步骤卡再演示，演示只保留关键操作',
      '结尾回到成品，并提示可以收藏照做'
    ],
    shots: [
      { seq: 1, role: 'result_preview', duration: 3, carrier: 'footage', template: '-', overlay: 'callout:badge', audioCue: '成品亮相重音', slot: 'clip_result_preview' },
      { seq: 2, role: 'step_1_card', duration: 1.5, carrier: 'motion', template: 'chapter_card', overlay: 'none', audioCue: '步骤提示音', slot: 'step_1_title' },
      { seq: 3, role: 'step_1', duration: 9, carrier: 'footage', template: '-', overlay: 'none', audioCue: '操作原声', slot: 'clip_step_1' },
      { seq: 4, role: 'step_2_card', duration: 1.5, carrier: 'motion', template: 'chapter_card', overlay: 'none', audioCue: '步骤提示音', slot: 'step_2_title' },
      { seq: 5, role: 'step_2', duration: 9, carrier: 'footage', template: '-', overlay: 'none', audioCue: '操作原声', slot: 'clip_step_2' },
      { seq: 6, role: 'step_3_card', duration: 1.5, carrier: 'motion', template: 'chapter_card', overlay: 'none', audioCue: '步骤提示音', slot: 'step_3_title' },
      { seq: 7, role: 'step_3', duration: 9, carrier: 'footage', template: '-', overlay: 'none', audioCue: '操作原声', slot: 'clip_step_3' },
      { seq: 8, role: 'result', duration: 3.5, carrier: 'footage', template: '-', overlay: 'callout:bullet_list', audioCue: '配乐推高', slot: 'clip_result' },
      { seq: 9, role: 'cta', duration: 2, carrier: 'motion', template: 'title_card', overlay: 'none', audioCue: '收拍', slot: 'cta_save' }
    ]
  }),
  normalizeBlueprint({
    id: 'builtin:before-after-20s',
    name: '前后对比反差（20s）',
    category: 'recap',
    aspectRatio: '9:16',
    targetDuration: 20,
    theme: 'crimson_alert',
    captionPreset: 'box_pop',
    rules: [
      '先闪一下改造后的结果吊住观众，再回到改造前',
      '过程用三个 2 秒快切带过，不讲解',
      '揭晓镜头给足 3.5 秒，踩在音乐最强的一拍上'
    ],
    shots: [
      { seq: 1, role: 'teaser', duration: 2, carrier: 'footage', template: '-', overlay: 'none', audioCue: '0.0s 重音', slot: 'clip_teaser' },
      { seq: 2, role: 'before', duration: 5, carrier: 'footage', template: '-', overlay: 'callout:badge', audioCue: '压低配乐', slot: 'clip_before' },
      { seq: 3, role: 'turn', duration: 2, carrier: 'motion', template: 'chapter_card', overlay: 'none', audioCue: '转场重音', slot: 'turn_title' },
      { seq: 4, role: 'process_1', duration: 2, carrier: 'footage', template: '-', overlay: 'none', audioCue: '第一拍', slot: 'clip_process_1' },
      { seq: 5, role: 'process_2', duration: 2, carrier: 'footage', template: '-', overlay: 'none', audioCue: '第二拍', slot: 'clip_process_2' },
      { seq: 6, role: 'process_3', duration: 2, carrier: 'footage', template: '-', overlay: 'none', audioCue: '第三拍', slot: 'clip_process_3' },
      { seq: 7, role: 'reveal', duration: 3.5, carrier: 'footage', template: '-', overlay: 'callout:stat', audioCue: '最强拍揭晓', slot: 'clip_after' },
      { seq: 8, role: 'cta', duration: 1.5, carrier: 'motion', template: 'title_card', overlay: 'none', audioCue: '收拍', slot: 'cta_title' }
    ]
  }),
  normalizeBlueprint({
    id: 'builtin:vlog-visit-45s',
    name: '探店与一日 Vlog（45s）',
    category: 'recap',
    aspectRatio: '9:16',
    targetDuration: 45,
    theme: 'clean_paper',
    captionPreset: 'clean_karaoke',
    rules: [
      '开场标题卡只写地点和一句感受',
      '细节镜头每个 5 秒，优先保留有动作和声音的瞬间',
      '结尾前给一张信息条：地址、人均或营业时间'
    ],
    shots: [
      { seq: 1, role: 'title', duration: 2.5, carrier: 'motion', template: 'kinetic_title', overlay: 'none', audioCue: '起拍进入', slot: 'vlog_title' },
      { seq: 2, role: 'arrive', duration: 4, carrier: 'footage', template: '-', overlay: 'none', audioCue: '环境声早入 0.3s', slot: 'clip_arrive' },
      { seq: 3, role: 'detail_1', duration: 5, carrier: 'footage', template: '-', overlay: 'none', audioCue: '第一拍', slot: 'clip_detail_1' },
      { seq: 4, role: 'detail_2', duration: 5, carrier: 'footage', template: '-', overlay: 'none', audioCue: '原声保留', slot: 'clip_detail_2' },
      { seq: 5, role: 'detail_3', duration: 5, carrier: 'footage', template: '-', overlay: 'callout:badge', audioCue: '第三拍', slot: 'clip_detail_3' },
      { seq: 6, role: 'detail_4', duration: 5, carrier: 'footage', template: '-', overlay: 'none', audioCue: '原声保留', slot: 'clip_detail_4' },
      { seq: 7, role: 'detail_5', duration: 5, carrier: 'footage', template: '-', overlay: 'none', audioCue: '情绪拉升', slot: 'clip_detail_5' },
      { seq: 8, role: 'reaction', duration: 5, carrier: 'footage', template: '-', overlay: 'callout:quote', audioCue: '人声评价', slot: 'clip_reaction' },
      { seq: 9, role: 'info', duration: 4.5, carrier: 'motion', template: 'lower_third_callout', overlay: 'none', audioCue: '配乐回落', slot: 'visit_info' },
      { seq: 10, role: 'outro', duration: 4, carrier: 'footage', template: '-', overlay: 'none', audioCue: '收拍定格', slot: 'clip_outro' }
    ]
  }),
  normalizeBlueprint({
    id: 'builtin:game-ad-15s',
    name: '游戏买量短钩子（15s）',
    category: 'launch',
    aspectRatio: '9:16',
    targetDuration: 15,
    theme: 'terminal_dark',
    captionPreset: 'box_pop',
    rules: [
      '前 2.5 秒放最强的冲突或失败瞬间，不放标志',
      '实机画面占 10 秒以上，按“遇险—变强—清场”推进',
      '最后 2.5 秒只留一个行动指令'
    ],
    shots: [
      { seq: 1, role: 'hook', duration: 2.5, carrier: 'footage', template: '-', overlay: 'callout:badge', audioCue: '0.0s 重音', slot: 'clip_hook' },
      { seq: 2, role: 'gameplay', duration: 4, carrier: 'footage', template: '-', overlay: 'none', audioCue: '鼓点进入', slot: 'clip_gameplay' },
      { seq: 3, role: 'power_up', duration: 3, carrier: 'footage', template: '-', overlay: 'callout:stat', audioCue: '升级音效卡点', slot: 'clip_power_up' },
      { seq: 4, role: 'payoff', duration: 3, carrier: 'footage', template: '-', overlay: 'none', audioCue: '最强拍清场', slot: 'clip_payoff' },
      { seq: 5, role: 'cta', duration: 2.5, carrier: 'motion', template: 'kinetic_title', overlay: 'none', audioCue: '收拍留白', slot: 'cta_download' }
    ]
  }),
  normalizeBlueprint({
    id: 'builtin:mv-chorus-30s',
    name: 'MV 副歌卡点（30s）',
    category: 'recap',
    aspectRatio: '16:9',
    targetDuration: 30,
    theme: 'midnight',
    captionPreset: 'clean_karaoke',
    rules: [
      '前奏用两个长镜头蓄势，预副歌每 1.5 秒一切',
      '副歌八个镜头每拍一切，全部踩在小节线上',
      '副歌后用两个 3 秒镜头回落，结尾标题卡跟随尾音淡出'
    ],
    shots: [
      { seq: 1, role: 'intro_1', duration: 2, carrier: 'footage', template: '-', overlay: 'none', audioCue: '前奏', slot: 'clip_intro_1' },
      { seq: 2, role: 'intro_2', duration: 2, carrier: 'footage', template: '-', overlay: 'none', audioCue: '前奏', slot: 'clip_intro_2' },
      { seq: 3, role: 'build_1', duration: 1.5, carrier: 'footage', template: '-', overlay: 'none', audioCue: '预副歌', slot: 'clip_build_1' },
      { seq: 4, role: 'build_2', duration: 1.5, carrier: 'footage', template: '-', overlay: 'none', audioCue: '预副歌', slot: 'clip_build_2' },
      { seq: 5, role: 'build_3', duration: 1.5, carrier: 'footage', template: '-', overlay: 'none', audioCue: '预副歌', slot: 'clip_build_3' },
      { seq: 6, role: 'build_4', duration: 1.5, carrier: 'footage', template: '-', overlay: 'none', audioCue: '蓄力骤静', slot: 'clip_build_4' },
      { seq: 7, role: 'drop_1', duration: 1, carrier: 'footage', template: '-', overlay: 'none', audioCue: '副歌第一拍', slot: 'clip_drop_1' },
      { seq: 8, role: 'drop_2', duration: 1, carrier: 'footage', template: '-', overlay: 'none', audioCue: '副歌', slot: 'clip_drop_2' },
      { seq: 9, role: 'drop_3', duration: 1, carrier: 'footage', template: '-', overlay: 'none', audioCue: '副歌', slot: 'clip_drop_3' },
      { seq: 10, role: 'drop_4', duration: 1, carrier: 'footage', template: '-', overlay: 'none', audioCue: '副歌', slot: 'clip_drop_4' },
      { seq: 11, role: 'drop_5', duration: 1, carrier: 'footage', template: '-', overlay: 'none', audioCue: '副歌', slot: 'clip_drop_5' },
      { seq: 12, role: 'drop_6', duration: 1, carrier: 'footage', template: '-', overlay: 'none', audioCue: '副歌', slot: 'clip_drop_6' },
      { seq: 13, role: 'drop_7', duration: 1, carrier: 'footage', template: '-', overlay: 'none', audioCue: '副歌', slot: 'clip_drop_7' },
      { seq: 14, role: 'drop_8', duration: 1, carrier: 'footage', template: '-', overlay: 'none', audioCue: '副歌尾拍', slot: 'clip_drop_8' },
      { seq: 15, role: 'sustain_1', duration: 3, carrier: 'footage', template: '-', overlay: 'none', audioCue: '回落', slot: 'clip_sustain_1' },
      { seq: 16, role: 'sustain_2', duration: 3, carrier: 'footage', template: '-', overlay: 'none', audioCue: '回落', slot: 'clip_sustain_2' },
      { seq: 17, role: 'outro', duration: 6, carrier: 'motion', template: 'title_card', overlay: 'none', audioCue: '尾音淡出', slot: 'mv_title' }
    ]
  })
];
