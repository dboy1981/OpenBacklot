// 按画面找素材时怎样理解查询词。只做文字层面的事：近义词、整句拆词、否定排除。
//
// 文字命中只说明“记录里这样写过”，证明不了动作方向、先后和人物身份。所以每条命中都带依据：
// 原词、近义词还是相关动作，后两种要看片核对。传 exact=true 可以关掉扩展，回到逐词原文匹配。
// 对白、姓名、数字不在词表里，始终按原文找。

// 组内的词在画面描述里可以互换。
const SAME = [
  ['回头', '回首', '转头', '扭头', '回眸', '回过头', '转过头', '扭过头'],
  ['转身', '回身', '转过身', '背过身'],
  ['抬头', '仰头', '抬起头', '仰起头'],
  ['低头', '垂头', '低下头', '垂首', '垂下头'],
  ['抬眼', '抬眸', '抬起眼'],
  ['垂眼', '垂眸', '垂下眼'],
  ['看向', '望向', '望着', '看着', '盯着', '注视', '凝视', '看往'],
  ['松手', '松开手', '放开手', '松开', '放手'],
  ['捡起', '拾起', '捡到', '拾到', '拾取', '捏起', '拿起'],
  ['握住', '攥住', '攥紧', '握紧', '抓住'],
  ['奔跑', '狂奔', '飞奔', '跑过', '跑向'],
  ['微笑', '浅笑', '笑了笑', '露出笑'],
  ['流泪', '落泪', '哭泣', '眼泪滑落', '泪水'],
  ['拥抱', '抱住', '相拥', '搂住'],
  ['坐下', '落座', '坐到'],
  ['起身', '站起', '站起来', '站起身'],
  ['推门', '开门', '推开门', '打开门'],
  ['关门', '关上门', '带上门'],
  ['站台', '月台'],
  ['电车', '有轨电车'],
  ['女人', '女子', '女性'],
  ['男人', '男子', '男性'],
  ['雨夜', '夜雨', '雨中夜'],
  ['特写', '近景特写', '大特写'],
  ['背影', '背对镜头', '背身']
];
// 相关但不等同的动作：能当线索，必须看片确认是不是要的那个动作。
const RELATED = [['回头', '转身'], ['抬头', '抬眼'], ['低头', '垂眼'], ['握住', '捡起']];

// 否定词要紧贴这个词，中间最多隔一个“立刻”这样的副词。“不远处回头”“忍不住回头”都不算否定。
const NEGATION = /(?:没有|并未|未曾|不曾|没能|未能|不再|不肯|不敢|不愿|不想|不会|不去|没去|没|未|不|无)(?:立刻|马上|立即|及时|主动|真的|完全|再)?$/u;
// 只去掉虚词，不动“地铁”“后退”这类词的首尾字。
const EDGE = /^[的了着得并]+|[的了着地得]+$/gu;

const keep = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const bare = s => keep(s).replace(/\p{P}+/gu, '');

const groupOf = new Map();
SAME.forEach((group, i) => group.forEach(word => groupOf.set(word, i)));
const relatedOf = new Map();
for (const [a, b] of RELATED) {
  const ia = groupOf.get(a), ib = groupOf.get(b);
  relatedOf.set(ia, [...(relatedOf.get(ia) ?? []), ib]);
  relatedOf.set(ib, [...(relatedOf.get(ib) ?? []), ia]);
}
const LEXICON = [...groupOf.keys()].sort((a, b) => b.length - a.length);

function concept(word, exact) {
  const alts = [{ word, how: 'exact' }];
  const g = groupOf.get(word);
  if (!exact && g != null) {
    for (const other of SAME[g]) if (other !== word) alts.push({ word: other, how: 'synonym' });
    for (const r of relatedOf.get(g) ?? []) for (const other of SAME[r]) alts.push({ word: other, how: 'related' });
  }
  return { term: word, alts };
}

// 一整句没有空格的描述：认出词表里的词，剩下的片段（姓名、道具、地点）按原文匹配。
function split(token) {
  const parts = [];
  let rest = '';
  const flush = () => { const piece = rest.replace(EDGE, ''); if (piece.length >= 2) parts.push(piece); rest = ''; };
  for (let i = 0; i < token.length;) {
    const word = LEXICON.find(w => token.startsWith(w, i));
    if (word) { flush(); parts.push(word); i += word.length; } else rest += token[i++];
  }
  flush();
  return parts;
}

/**
 * 查询里可以直接写两种要求，不用另传参数：
 * 整句加引号（"回首"）表示只按原词找；“至少 2 秒”表示片段要够这么长。
 */
export function parseFootageRequest(raw) {
  let query = String(raw ?? '').trim(), minSeconds = null, exact = false;
  const need = /(?:至少|不少于|不短于|>=|≥)\s*(\d+(?:\.\d+)?)\s*(?:秒钟?|s)(?![a-z])/iu.exec(query);
  if (need && Number(need[1]) > 0 && Number(need[1]) <= 600) {
    minSeconds = Number(need[1]);
    query = (query.slice(0, need.index) + ' ' + query.slice(need.index + need[0].length)).replace(/\s{2,}/gu, ' ').replace(/^[\s,，、]+|[\s,，、]+$/gu, '');
  }
  const quoted = /^(?:"([^"]+)"|“([^”]+)”|「([^」]+)」)$/u.exec(query);
  if (quoted) { exact = true; query = (quoted[1] ?? quoted[2] ?? quoted[3]).trim(); }
  return { query, exact, minSeconds };
}

/** 把查询整理成若干必须同时满足的条件。 */
export function compileFootageQuery(query, { exact = false } = {}) {
  const tokens = [...new Set(String(query ?? '').split(/[,，、\s]+/u).map(keep).filter(Boolean))];
  const clauses = tokens.map(token => {
    if (exact) return { literal: token, concepts: [] };
    const parts = groupOf.has(token) ? [token] : split(token);
    // 拆不出词表里的词，就当作原文短语。
    const known = parts.some(p => groupOf.has(p));
    return { literal: token, concepts: known ? parts.map(p => concept(p, false)) : [] };
  });
  const expanded = clauses.flatMap(c => c.concepts).filter(c => c.alts.length > 1)
    .map(c => ({ term: c.term, also: c.alts.filter(a => a.how === 'synonym').map(a => a.word),
      ...(c.alts.some(a => a.how === 'related') && { related: c.alts.filter(a => a.how === 'related').map(a => a.word) }) }));
  return { clauses, exact, ...(expanded.length && { expanded }) };
}

/**
 * 把一条“必须看见”的要求整理成匹配条件：must 里的关键动作要出现；withContext 时句中词表认得的
 * 人、物、地点也要出现。其余措辞不逐字比（审片的人不会照抄分镜原句）。没有可认的词时退回按原文短语找。
 */
export function compileRequirement(text, must = [], withContext = true) {
  const token = keep(text);
  const words = [...new Set([...must.map(keep), ...(withContext ? split(token).filter(p => groupOf.has(p)) : [])])];
  // 同一组近义词只留一个，免得“松开”“松手”各算一条。
  const seen = new Set(), unique = words.filter(w => { const g = groupOf.get(w) ?? w; if (seen.has(g)) return false; seen.add(g); return true; });
  if (!unique.length) return compileFootageQuery(text);
  return { clauses: [{ literal: token, concepts: unique.map(w => concept(w, false)) }], exact: false };
}

// 这个词在记录里有没有被肯定地写到。只出现在“没有转头”这类否定里时不算。
function find(text, word) {
  let negated = null;
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    const before = text.slice(Math.max(0, at - 5), at);
    const no = NEGATION.exec(before);
    if (!no) return { found: true };
    negated = no[0] + word;
  }
  return negated ? { found: false, negated } : { found: false };
}

/**
 * 记录文字是否满足查询。
 * 命中返回 { level, via }：level 0 全部原词，1 用了近义词，2 用了相关动作；via 只列非原词的依据。
 * 记录明确写了没有这个动作时返回 { ruledOut }。
 */
export function matchFootage(evidence, compiled) {
  const text = keep(evidence), plain = bare(evidence);
  let level = 0, ruledOut = null;
  const via = [];
  for (const clause of compiled.clauses) {
    // 一整句原样出现在记录里（多半是对白），直接算命中。单个词仍要过否定检查。
    if (clause.concepts.length > 1 && plain.includes(bare(clause.literal))) continue;
    if (!clause.concepts.length) {
      const hit = find(text, clause.literal);
      // 原文短语可能跨着标点，去掉标点再比一次。
      if (hit.found || (!hit.negated && plain.includes(bare(clause.literal)))) continue;
      return hit.negated || ruledOut ? { ruledOut: hit.negated ?? ruledOut } : null;
    }
    for (const c of clause.concepts) {
      let got = null;
      for (const alt of c.alts) {
        const hit = find(text, alt.word);
        if (hit.found) { got = alt; break; }
        if (hit.negated) ruledOut ??= hit.negated;
      }
      if (!got) return ruledOut ? { ruledOut } : null;
      if (got.how !== 'exact') {
        via.push({ term: c.term, matched: got.word, how: got.how });
        level = Math.max(level, got.how === 'related' ? 2 : 1);
      }
    }
  }
  return { level, ...(via.length && { via }) };
}

/** 给 Agent 的核对提示：哪些命中不能直接当作要找的动作。 */
export function verifyNotes(via = []) {
  return via.filter(v => v.how === 'related').map(v => `按相关动作“${v.matched}”命中“${v.term}”，看片确认是不是同一个动作`);
}
