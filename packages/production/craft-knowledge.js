import { writingPilots } from './craft-writing.js';
import { boardingPilots } from './craft-boarding.js';
import { finishingPilots } from './craft-finishing.js';
import { pilots } from './craft-pilots.js';
// 专业创作知识条目，以及按当前创作任务挑选哪一条随指南送出。
//
// 每条知识记录它适合什么场面、什么时候会用错、两种做法各自的代价、依据来自哪里、验证到哪一步。
// 创作建议永远可以跳过：这里只负责“挑出来、说清楚”，不拦交付、不改授权、不触发生成。
// 条目正文是 OB 自己写的；外部资料只作出处引用，不收录原文。

export const CRAFT_STATUS = Object.freeze({
  unsourced: '待核来源',   // 只有线索，缺原文定位：进调研清单，不参与推荐
  pilot: '待验证',         // 依据、范围和反例已核对：只供试点和两版比较
  verified: '已验证',      // 对应试片通过：在验证过的条件内按需返回
  paused: '暂停',          // 上游变化、证据冲突或误导创作：不再影响新任务
  replaced: '已替代'
});

const REACTION = /抬眼|抬眸|垂眼|移开视线|回头|回望|对视|愣住|怔住|皱眉|眼眶泛红|落泪|哽咽|咬唇|笑容消失|低下头|点头|摇头|沉默|攥紧|后退|僵住/u;
const REVEAL = /露出|显现|显出|赫然|写着|印着|读到|看清|可读|亮出/u;
const SOUND_CUE = /<[^>]{1,24}>|响起|作响|响了|铃声|响铃|敲门声|脚步声|打票机|汽笛|枪声|钟声|电话铃/u;
const MUSIC = /配乐|音乐|BGM|bgm/u;
const NO_MUSIC = /(?:无|没有|不用|不加|不要)(?:任何)?(?:配乐|音乐|BGM)/iu;
const clause = (text, at, span = 22) => {
  const from = Math.max(0, text.lastIndexOf('，', at) + 1, text.lastIndexOf('。', at) + 1);
  const ends = [text.indexOf('，', at), text.indexOf('。', at)].filter(i => i >= 0);
  return text.slice(from, Math.min(ends.length ? Math.min(...ends) : text.length, from + span + 12)).trim();
};
const shotText = shot => [shot.action, shot.story_evidence].filter(Boolean).join('。');
// 谁在做这个反应：同一句里离反应词最近的角色名。说话人自己的动作不算听者反应。
function reactsBesides(text, names, speaker) {
  for (const hit of text.matchAll(new RegExp(REACTION.source, 'gu'))) {
    const sentence = text.slice(text.lastIndexOf('。', hit.index) + 1, hit.index);
    const who = names.map(n => [sentence.lastIndexOf(n), n]).filter(([at]) => at >= 0).sort((x, y) => y[0] - x[0])[0]?.[1];
    if (who && who !== speaker) return true;
  }
  return false;
}
const spoken = shot => Boolean(String(shot.line || '').trim()) && shot.speech_mode !== 'voiceover';

export const craftUri = id => 'openbacklot://craft/' + id;

export const CRAFT_KNOWLEDGE = Object.freeze([
  {
    id: 'K01', rev: 1, title: '悬疑揭示', domains: ['编剧', '剪辑'], type: '创作建议', status: CRAFT_STATUS.pilot,
    stages: ['storyboard', 'shot_prompt', 'edit', 'review'],
    scope: '作者明确要求观众延后看懂的悬念段落',
    when: '要求最后才看懂，而前面的镜头已经露出答案',
    options: [
      { do: '把提前露出答案的画面改拍背面或遮住关键信息，把可读的特写留到揭示的那一刻', cost: '铺垫变弱，观众少一条线索' },
      { do: '保留一角或轮廓作线索', cost: '要逐镜核对是否已经能读出答案' }
    ],
    skipWhen: '作者要观众比角色先知道真相',
    verify: '第一次看的人在哪个时点看懂；提前看懂时能指出泄底的画面',
    want: /最后才(?:看懂|看清|看到|揭晓|揭示|知道|明白|读到)|留到(?:最后|结尾)|延[后迟](?:揭示|揭晓|看懂)|结尾才(?:看|揭|知|明)|先(?:觉得|感到|感觉)?(?:奇怪|不对劲)/u,
    unless: /观众(?:比[^，。；]{1,8})?(?:先|提前|早)(?:知道|看到|知情|看懂)|(?:一开始|开场|开头)就(?:告诉|亮出|看到|交代|揭示)/u,
    sources: [
      { origin: 'openbacklot', ref: 'packages/production/guides.js · audience_knows', supports: '剧本节拍里记录观众与角色的信息差', checked: '2026-12-15' },
      { origin: 'davidbordwell.net', url: 'https://www.davidbordwell.net/blog/2013/11/29/hitchcock-lessing-and-the-bomb-under-the-table/',
        supports: '观众提前知情和随角色一起发现，产生的体验不同', checked: '2026-12-15' }
    ],
    validation: [],
    // 结尾之前就写明露出答案的镜头。没有分镜时不猜位置。
    evidence({ shots }) {
      const early = shots.slice(0, -1).flatMap(shot => {
        const text = shotText(shot), hit = REVEAL.exec(text);
        return hit ? [{ seq: shot.seq, quote: clause(text, hit.index) }] : [];
      });
      return { hit: true, positions: early,
        reason: early.length
          ? `作者要求最后才看懂，第 ${early.map(p => p.seq).join('、')} 镜已写明“${early[0].quote}”，早于结尾`
          : '作者要求最后才看懂，排镜时留意答案第一次能被读出的位置' };
    }
  },
  {
    id: 'K02', rev: 1, title: '对白反应与停顿', domains: ['剪辑', '表演'], type: '创作建议', status: CRAFT_STATUS.pilot,
    stages: ['storyboard', 'shot_prompt', 'edit'],
    scope: '听者的反应有叙事价值的对白',
    when: '一句对白的尾部有可用的听者反应',
    options: [
      { do: '话音未落就切到听者，原声延续', cost: '少看说话人的表情' },
      { do: '说完再切', cost: '保住表演，节奏可能变慢' }
    ],
    skipWhen: '作者要求整句口型可见，或听者此时还没听到关键信息',
    verify: '同一条原声只改画面切点，比较两版哪版的潜台词更清楚',
    unless: /整句口型|口型(?:全程|完整|始终)可见|说完再切|完整保留(?:说话人|表演)/u,
    sources: [
      { origin: 'openbacklot', ref: 'packages/production/storyboard-guide.js · 多人同场；apps/service/edit-beats.js · paceEvidence', supports: '听者反应可以另给画面，节奏分析会保护带反应的停顿', checked: '2026-12-15' },
      { origin: 'adobe.com', url: 'https://www.adobe.com/creativecloud/video/post-production/cuts-in-film', supports: 'L-cut 让上一镜的声音延续到下一镜', checked: '2026-12-15' }
    ],
    validation: [],
    evidence({ shots, script }) {
      const at = shots.flatMap((shot, i) => {
        if (!spoken(shot)) return [];
        const next = shots[i + 1];
        const speaker = String(shot.speaker || '').trim() || (shot.characters?.length === 1 ? shot.characters[0] : null);
        if (!speaker) return []; // 不知道谁在说话，就分不清谁是听者
        const names = [...new Set([...(shot.characters ?? []), ...(next?.characters ?? [])])];
        const listenerHere = reactsBesides(shotText(shot), names, speaker);
        const listenerNext = next && !spoken(next) && reactsBesides(shotText(next), names, speaker);
        return listenerHere || listenerNext ? [{ seq: shot.seq, quote: String(shot.line).slice(0, 24) }] : [];
      });
      if (at.length) return { hit: true, positions: at, reason: `第 ${at.map(p => p.seq).join('、')} 镜的对白后面有听者反应，可以比较两种切点` };
      if (shots.length) return { hit: false };
      // 还没有分镜：剧本里一句台词之后紧跟另一个人的反应。
      const lines = script.split(/\n+/).map(l => l.trim()).filter(Boolean);
      for (let i = 0; i < lines.length - 1; i++) {
        const speaker = /^([^△：:\s]{1,12})[：:]/u.exec(lines[i])?.[1];
        if (speaker && lines[i + 1].startsWith('△') && REACTION.test(lines[i + 1]) && !lines[i + 1].slice(1).trim().startsWith(speaker))
          return { hit: true, positions: [], reason: `“${lines[i].slice(0, 20)}”之后写了听者的反应，排镜时可以比较两种切点` };
      }
      return { hit: false };
    }
  },
  {
    id: 'K03', rev: 1, title: '配乐让位于关键音效', domains: ['声音'], type: '创作建议', status: CRAFT_STATUS.pilot,
    stages: ['storyboard', 'shot_prompt', 'edit'],
    scope: '关键声音与配乐重叠、且原声可用的段落',
    when: '观众必须听见的声音与配乐重叠',
    options: [
      { do: '在这个声音附近局部压低配乐', cost: '音乐保持连续，可能听出音量起伏' },
      { do: '把音乐入点延后到这个声音之后', cost: '声音更清楚，情绪起点跟着后移' }
    ],
    skipWhen: '目标是刻意掩盖声源；原片没有这个声音时先报告缺口，不做处理',
    verify: '用原音量试听，听的人能否说出声音来源，音乐是否突兀',
    unless: /掩盖声源|盖住[^，。；]{0,6}声|不让观众听(?:出|见|到)|(?:刻意|故意)(?:隐藏|模糊)声源/u,
    sources: [
      { origin: 'openbacklot', ref: 'packages/production/guides.js · bgm_and_sfx', supports: '导演示例里保留实音、摊牌前压低配乐的做法', checked: '2026-12-15' },
      { origin: 'adobe.com', url: 'https://helpx.adobe.com/premiere/desktop/add-audio-effects/adjust-volume-and-levels/automatically-duck-audio.html',
        supports: '可以让音效触发背景音乐降低音量', checked: '2026-12-15' }
    ],
    validation: [],
    evidence({ shots, script, hasMusic }) {
      const texts = shots.length ? shots.map(s => ({ seq: s.seq, text: [shotText(s), s.video_prompt].filter(Boolean).join('。') })) : [{ seq: null, text: script }];
      const all = texts.map(t => t.text).join('\n');
      if (!(hasMusic || (MUSIC.test(all) && !NO_MUSIC.test(all)))) return { hit: false };
      const at = texts.flatMap(t => { const hit = SOUND_CUE.exec(t.text); return hit ? [{ seq: t.seq, quote: clause(t.text, hit.index) }] : []; });
      if (!at.length) return { hit: false };
      const where = at.filter(p => p.seq != null);
      return { hit: true, positions: where,
        reason: where.length ? `第 ${where.map(p => p.seq).join('、')} 镜有要让观众听见的声音，本集同时有配乐` : '本集有要让观众听见的声音，同时有配乐' };
    }
  },
  ...[...pilots,...writingPilots,...boardingPilots,...finishingPilots].sort((a,b)=>a.id.localeCompare(b.id)).map(p => ({ ...p, status: CRAFT_STATUS.pilot }))
]);

// 同一来源的多次转载只算一份依据。
export function independentSources(entry) {
  const seen = new Set();
  return (entry.sources ?? []).filter(s => (s.ref || s.url) && s.origin && !seen.has(s.origin) && seen.add(s.origin));
}

// 能不能进入制作推荐：状态允许，且至少有一份可定位的出处。
export function deliverable(entry) {
  return [CRAFT_STATUS.pilot, CRAFT_STATUS.verified].includes(entry.status) && independentSources(entry).length > 0;
}

// 模型、编译器或某个来源变了，哪些条目要暂停复核。不依赖它的条目不受影响。
export function affectedBy({ modelFamily = null, origin = null } = {}, catalog = CRAFT_KNOWLEDGE) {
  return catalog.filter(e => (modelFamily && e.dependsOn?.modelFamilies?.includes(modelFamily)) ||
    (origin && (e.sources ?? []).some(s => s.origin === origin))).map(e => e.id);
}

/**
 * 按当前任务挑建议。只突出一条，其余只列编号和标题。
 * intentTexts：作者明确说过的要求（梗概、原话锚点、作品偏好）。推断出来的意图不放进来。
 * 没有命中、已关闭或全部被暂停时返回 null。
 */
export function selectCraftAdvice({ stage, intentTexts = [], script = '', shots = [], hasMusic = false, seams = [], cuts = [], paused = [], enabled = true, catalog = CRAFT_KNOWLEDGE, ...context } = {}) {
  if (!enabled) return null;
  const intent = intentTexts.filter(t => typeof t === 'string' && t).join('\n');
  const list = Array.isArray(shots) ? shots.filter(Boolean) : [];
  const hits = [];
  for (const entry of catalog) {
    if (!entry.stages.includes(stage) || paused.includes(entry.id) || !deliverable(entry)) continue;
    if (entry.unless?.test(intent)) continue;          // 作者说了相反的目标，这条不适用
    if (entry.want && !entry.want.test(intent)) continue; // 需要明确意图的条目，没说就不提
    const found = entry.evidence({ ...context, intent, shots: list, script: String(script || ''), hasMusic, seams, cuts });
    if (found.hit) hits.push({ entry, ...found });
  }
  if (!hits.length) return null;
  // 指得出具体镜头的排前面，其次按条目顺序。
  hits.sort((a, b) => Number(b.positions.length > 0) - Number(a.positions.length > 0));
  const [{ entry, reason, positions, options }, ...rest] = hits;
  return {
    primary: {
      id: entry.id, rev: entry.rev, title: entry.title, status: entry.status === CRAFT_STATUS.verified ? '已验证' : '待试片',
      reason, ...(positions.length && { positions }),
      options: options ?? entry.options, skipWhen: entry.skipWhen, verify: entry.verify, sourcesRef: 'craft-knowledge#' + entry.id, sourcesUri: craftUri(entry.id)
    },
    ...(rest.length && { more: rest.map(h => ({ id: h.entry.id, title: h.entry.title, reason: h.reason })) }),
    keys: hits.map(h => h.entry.id + '@r' + h.entry.rev + (h.positions.length ? ':' + h.positions.map(p => p.seq).join('.') : ''))
  };
}

// 随指南送出的那一段文字。
export function craftAdviceText(advice) {
  const p = advice.primary;
  return `【创作建议 ${p.id} · ${p.title}】${p.status}，可跳过。${p.reason}。` +
    p.options.map((o, i) => `做法${i + 1}：${o.do}（代价：${o.cost}）。`).join('') +
    `不适用：${p.skipWhen}。怎么验证：${p.verify}。` +
    (advice.more?.length ? `另有可参考：${advice.more.map(m => m.id + ' ' + m.title).join('、')}。` : '') +
    `出处见手册 ${p.sourcesRef}。`;
}

// 手册正文：供想追问出处的人按需查。
export function craftKnowledgeManual(catalog = CRAFT_KNOWLEDGE) {
  const out = ['# 专业创作知识条目与出处', '',
    '> 由 `packages/production/craft-knowledge.js` 生成。条目随写作指南、稿件检查、导出核对和非盲审片按需送出，平时不用读这份手册；想核对依据时再查。',
    '> 状态为“待验证”的条目只有资料依据，创作效果还没有经过试片，建议里会标“待试片”。所有建议都可以跳过。', ''];
  for (const e of catalog) {
    out.push(`## ${e.id} · ${e.title}（修订 ${e.rev}，${e.status}）`, '',
      `- 领域与阶段：${e.domains.join('、')}；${e.stages.join('、')}`,
      `- 适用范围：${e.scope}`,
      `- 何时提出：${e.when}`,
      ...e.options.map((o, i) => `- 做法 ${i + 1}：${o.do}。代价：${o.cost}`),
      `- 不适用：${e.skipWhen}`,
      `- 怎么验证：${e.verify}`,
      ...e.sources.map(s => `- 出处（${s.origin}，${s.checked} 核对）：${s.url ?? s.ref}。支持的判断：${s.supports}`),
      `- 验证记录：${e.validation.length ? e.validation.map(v => `${v.date} ${v.summary}`).join('；') : '暂无'}`, '');
  }
  return out.join('\n');
}
