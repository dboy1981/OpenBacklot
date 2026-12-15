// 出图不限制（用户 2026-12-01 定），这里不记；出片每镜三次。
// 本地 Agent 的自主权：自己能出几次片、自己的判断和用户有多一致、偏离做法时留什么记录、改审片标准前要过什么检验。
// 移植自 autonomy.js。
// 移植说明：原文件自己读写 agent/autonomy.jsonl、agent/rule-trials.jsonl，读工作日志和标杆库；这里一律不碰文件。
// 调用方传入已经读好的记录：
//   ledger：自主权账本的各行（{kind:'spend'|'deviate', at, project, seq, seconds, why, rule}）；
//   log：工作日志的各行（{at, project, seq, quote, verdict:'ok'|'no', self:'ok'|'no'}）；
//   trials：审片标准试行记录的各行（登记行带 id，结案行带 closes）；anchors：标杆库条目（{id, kind, title, verdict, outcome}）。
// 要写入的那一行作为返回值的 entry 交回，由服务层追加到对应的账本。
import {invalid, conflict} from './errors.js';

export const SHOT_CHANCES = 3;        // 每一镜，Agent 不问用户最多自己出几次片；用户对这一镜说了新的话就重新算
export const AGREE_MIN_PAIRS = 10;    // 至少攒够这么多组“我先判断、用户后表态”才看一致率
export const AGREE_WINDOW = 20;       // 一致率只看最近这么多组
export const AGREE_RATE = 0.8;        // 一致率到这个数，才可以自己采纳镜头

const text = (value, label, min, max) => {
  const s = typeof value === 'string' ? value.trim() : '';
  if (s.length < min || s.length > max) throw invalid(`${label}写 ${min} 到 ${max} 字`);
  return s;
};
const shotKey = (project, seq) => {
  if (!Number.isSafeInteger(project) || project < 1 || !Number.isSafeInteger(seq) || seq < 1) throw invalid('要写项目编号和镜号');
  return `${project}:${seq}`;
};

// ---------- 出片额度 ----------

// 用户最近一次对这一镜说话的时间：工作日志里这一镜带用户原话的最新一条
function lastUserWord(log, project, seq) {
  const said = log.filter((entry) => entry.project === project && entry.seq === seq && entry.quote);
  return said.length ? Date.parse(said.at(-1).at) : 0;
}

export function chances(project, seq, { ledger = [], log = [] } = {}) {
  shotKey(project, seq);
  const since = lastUserWord(log, project, seq);
  const used = ledger.filter((entry) => entry.kind === 'spend' && entry.project === project && entry.seq === seq && Date.parse(entry.at) > since);
  return { project, seq, used: used.length, left: Math.max(SHOT_CHANCES - used.length, 0), limit: SHOT_CHANCES, seconds: used.reduce((sum, entry) => sum + (entry.seconds || 0), 0), ...(since ? { since: new Date(since).toISOString().slice(0, 16) } : {}) };
}

// 自己决定出片之前先记这一笔。额度用完就拒绝（conflict），这时要把稿子和问题交给用户。
// 返回 {entry, state}：entry 追加进账本，state 是记上之后的额度。
export function spend({ ledger = [], log = [], project, seq, seconds, why, now = Date.now() }) {
  const state = chances(project, seq, { ledger, log });
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 60) throw invalid('写这次出片的秒数');
  const reason = text(why, '为什么要出这一次', 10, 200);
  if (!state.left) throw conflict(`项目 ${project} 镜 ${seq} 的 ${SHOT_CHANCES} 次自主出片机会已用完（共 ${state.seconds} 秒）。停下来，把现在的稿子、三次各改了什么、还差什么交给用户；用户对这一镜说了话并记进工作日志（--quote）之后重新有 ${SHOT_CHANCES} 次。`);
  const entry = { kind: 'spend', at: new Date(now).toISOString(), project, seq, seconds, why: reason };
  return { entry, state: chances(project, seq, { ledger: [...ledger, entry], log }) };
}

// ---------- 判断一致率 ----------

// 一组 = Agent 交付时先写下自己的判断（self），之后用户对同一镜表态（verdict）
export function agreement({ log = [] } = {}) {
  const pairs = [];
  const waiting = new Map();
  for (const entry of log) {
    if (!entry.project || !entry.seq) continue;
    const key = `${entry.project}:${entry.seq}`;
    if (entry.verdict && waiting.has(key)) {
      const mine = waiting.get(key);
      pairs.push({ project: entry.project, seq: entry.seq, self: mine.self, user: entry.verdict, agree: mine.self === entry.verdict, date: entry.at.slice(0, 10) });
      waiting.delete(key);
    }
    if (entry.self) waiting.set(key, entry);
  }
  const recent = pairs.slice(-AGREE_WINDOW);
  const agreed = recent.filter((pair) => pair.agree).length;
  const rate = recent.length ? agreed / recent.length : null;
  const enough = recent.length >= AGREE_MIN_PAIRS;
  // 最危险的一种不一致：我说行，用户说不行
  const overconfident = recent.filter((pair) => pair.self === 'ok' && pair.user === 'no').length;
  const mayAdopt = enough && rate >= AGREE_RATE;
  return {
    pairs: recent.length, agreed, rate: rate === null ? null : Math.round(rate * 100), overconfident, mayAdopt, pending: waiting.size,
    message: !recent.length ? `还没有数据。交付成片时用 --self ok|no 写下自己的判断，用户表态后用 --verdict 记下，攒够 ${AGREE_MIN_PAIRS} 组再看。`
      : !enough ? `${recent.length} 组里一致 ${agreed} 组，还不够 ${AGREE_MIN_PAIRS} 组。采纳仍由用户决定。`
        : mayAdopt ? `最近 ${recent.length} 组里一致 ${agreed} 组（${Math.round(rate * 100)}%），达到 ${AGREE_RATE * 100}%。可以自己采纳镜头，采纳时照样写 --self，用户之后否定了要如实记。`
          : `最近 ${recent.length} 组里一致 ${agreed} 组（${Math.round(rate * 100)}%），没到 ${AGREE_RATE * 100}%${overconfident ? `，其中 ${overconfident} 组是你说行而用户说不行` : ''}。采纳仍由用户决定。`,
  };
}

// ---------- 偏离做法 ----------

// 没照某条做法类规则做时记一笔：哪条、为什么、在哪一镜。返回要追加进账本的一行。
export function deviate({ rule, why, project, seq, now = Date.now() }) {
  const entry = { kind: 'deviate', at: new Date(now).toISOString(), rule: text(rule, '偏离的是哪条规则', 4, 120), why: text(why, '为什么不照做', 10, 300) };
  if (project !== undefined || seq !== undefined) { shotKey(project, seq); Object.assign(entry, { project, seq }); }
  return entry;
}

// 之后对照用户的表态看偏离得对不对。
export function deviations({ ledger = [], log = [] } = {}) {
  const rows = ledger.filter((entry) => entry.kind === 'deviate').map((entry) => {
    // 偏离之后，用户对这一镜的第一次表态
    const verdict = entry.project ? log.find((item) => item.project === entry.project && item.seq === entry.seq && item.verdict && Date.parse(item.at) > Date.parse(entry.at))?.verdict : undefined;
    return { ...entry, outcome: verdict || 'unknown' };
  });
  const rules = [...Map.groupBy(rows, (row) => row.rule)].map(([rule, items]) => {
    const count = (outcome) => items.filter((item) => item.outcome === outcome).length;
    const ok = count('ok'), no = count('no');
    return { rule, times: items.length, ok, no, unknown: count('unknown'), last: items.at(-1).why,
      suggestion: no ? '照原规则做：偏离后被用户否定过' : items.length >= 3 && ok ? '改这条规则：反复偏离，结果被认可' : '继续观察' };
  }).sort((a, b) => b.times - a.times);
  return { total: rows.length, rules };
}

// ---------- 改审片标准之前的回放 ----------

// 登记一次审片标准的改动，并给出必须回放的反例：用户亲口否定过的成片（anchors 里 kind='negative' 的）
export function trialStart({ trials = [], anchors = [], library, change, now = Date.now() }) {
  const negatives = anchors.filter((entry) => entry.kind === 'negative');
  const id = trials.reduce((max, item) => Math.max(max, item.id || 0), 0) + 1;
  const entry = { id, at: new Date(now).toISOString(), library, change: text(change, '改了审片标准的什么', 10, 400), state: 'open', negatives: negatives.map((item) => item.id) };
  return {
    entry,
    trial: entry,
    replay: negatives.map((item) => ({ id: item.id, title: item.title, verdict: item.verdict, outcome: item.outcome })),
    instruction: negatives.length
      ? `用改过的标准把下面 ${negatives.length} 条反例各判一遍。它们都是用户亲口否定过的成片：新标准必须仍然判不过，并说得出是哪一条判的。全部仍判不过，才能用 trial pass 让改动生效；有一条会被放过，就用 trial fail，改动撤回。`
      : `标杆库「${library}」里还没有反例，没有东西可以回放。改动只能标为试行：下一条和它对口的成片出来、用户表态之后再定。`,
  };
}

export function trialClose({ trials = [], id, result, stillRejects = [], note, now = Date.now() }) {
  const open = trials.find((item) => item.id === id && item.state === 'open' && !trials.some((other) => other.closes === id));
  if (!open) throw conflict('没有这条进行中的试行');
  if (!['pass', 'fail'].includes(result)) throw invalid('结果取 pass 或 fail');
  const reason = text(note, '回放时各条是按哪一条标准判的', 10, 600);
  if (result === 'pass') {
    const missing = open.negatives.filter((anchor) => !stillRejects.includes(anchor));
    if (missing.length) throw invalid(`还有反例没回放：${missing.join('、')}。每一条都要用新标准判一遍并确认仍判不过。`);
  }
  const state = result === 'fail' ? 'withdrawn' : open.negatives.length ? 'adopted' : 'provisional';
  const entry = { closes: id, at: new Date(now).toISOString(), state, stillRejects, note: reason };
  return { entry, id, state, message: state === 'adopted' ? '回放通过，改动生效。在更新记录里写明改了什么、回放了哪几条。' : state === 'provisional' ? '没有反例可回放，改动按试行处理：下一条对口成片有了用户的表态再定。' : '回放没过，把审片标准改回去。' };
}

export function trialList({ trials = [] } = {}) {
  return trials.filter((item) => item.id).map((item) => { const closed = trials.find((other) => other.closes === item.id); return { id: item.id, date: item.at.slice(0, 10), library: item.library, change: item.change, state: closed?.state || 'open', negatives: item.negatives.length }; });
}

// ---------- 汇总 ----------

export function autonomyStatus({ ledger = [], log = [], trials = [], project } = {}) {
  const spends = ledger.filter((entry) => entry.kind === 'spend' && (!project || entry.project === project));
  const shots = [...new Set(spends.map((entry) => `${entry.project}:${entry.seq}`))].map((key) => { const [p, s] = key.split(':').map(Number); return chances(p, s, { ledger, log }); });
  return { limit: SHOT_CHANCES, shots, agreement: agreement({ log }), deviations: deviations({ ledger, log }), trials: trialList({ trials }).filter((item) => ['open', 'provisional'].includes(item.state)) };
}

// ---------- L3 置信度门禁与异常驱动分流（Exception-Only HITL） ----------

export const CONFIDENCE_THRESHOLDS = Object.freeze({
  autoAdoptMinDim: 4,
  autoAdoptMinAvg: 4.2,
  retryMinDim: 3,
  retryMinAvg: 3.2
});

/**
 * 置信度门禁（L3）：结合 L1 机器硬伤、L2 审片与六维美学分、镜头分级与剩余额度，
 * 输出三态分流决策：auto_adopt（高置信直接自动采纳）/ auto_salvage_or_retry（中置信自愈或返修）/ park_exception（低置信停靠异常队列供批审）。
 */
export function evaluateConfidenceGate({
  review = null,
  findings = null,
  aestheticScores = null,
  shotTier = 'standard_i2v',
  remainingChances = 2,
  salvageEligible = false,
  requireHumanForHero = false,
  thresholds = CONFIDENCE_THRESHOLDS
} = {}) {
  const list = Array.isArray(findings) ? findings : (review?.findings ?? []);
  const blockingFindings = list.filter(f => f?.level === 'block');
  const outcome = review?.outcome ?? 'pending';
  const rawScores = aestheticScores ?? review?.aesthetic?.scores ?? review?.checks?._aesthetic?.scores ?? null;
  const scoreVals = rawScores && typeof rawScores === 'object'
    ? Object.values(rawScores).map(Number).filter(v => Number.isFinite(v) && v >= 1 && v <= 5)
    : [];
  const minDim = scoreVals.length ? Math.min(...scoreVals) : null;
  const avgScore = scoreVals.length ? Math.round((scoreVals.reduce((a, b) => a + b, 0) / scoreVals.length) * 100) / 100 : null;
  const isHero = shotTier === 'hero_premium';

  // 1) 一票否决：L1 阻断硬伤或审片未通过
  if (blockingFindings.length > 0 || outcome === 'fail') {
    if (salvageEligible) {
      return {
        tier: 'medium',
        decision: 'auto_salvage_or_retry',
        autoAdopt: false,
        parkException: false,
        minDim, avgScore, blockingCount: blockingFindings.length,
        reason: '存在可本机零费用救回的局部瑕疵，优先执行自动自愈后再复检'
      };
    }
    if (remainingChances > 0 && (minDim == null || minDim >= 2)) {
      return {
        tier: 'medium',
        decision: 'auto_salvage_or_retry',
        autoAdopt: false,
        parkException: false,
        minDim, avgScore, blockingCount: blockingFindings.length,
        reason: `存在 ${blockingFindings.length ? 'L1 阻断硬伤' : '审片未通过项'}，仍有 ${remainingChances} 次自治额度，走最小 Patch 定向返修`
      };
    }
    return {
      tier: 'low',
      decision: 'park_exception',
      autoAdopt: false,
      parkException: true,
      minDim, avgScore, blockingCount: blockingFindings.length,
      reason: '自愈与自治重试已耗尽（或命中严重低分硬伤），停靠至异常待决队列，不阻塞后续镜头，收尾统一批审'
    };
  }

  // 2) 通过但需校验置信度与 Hero 抽检开关
  if (outcome === 'pass') {
    const aestheticHigh = scoreVals.length === 0 || (minDim >= thresholds.autoAdoptMinDim && avgScore >= thresholds.autoAdoptMinAvg);
    if (aestheticHigh && !(isHero && requireHumanForHero)) {
      return {
        tier: 'high',
        decision: 'auto_adopt',
        autoAdopt: true,
        parkException: false,
        minDim, avgScore, blockingCount: 0,
        reason: scoreVals.length
          ? `高置信通过（L1 零硬伤，6 维最低 ${minDim} / 均分 ${avgScore}），直接自动采纳`
          : '高置信通过（L1 零硬伤且五项审片全通过），直接自动采纳'
      };
    }
    if (isHero && requireHumanForHero) {
      return {
        tier: 'medium',
        decision: 'park_exception',
        autoAdopt: false,
        parkException: true,
        minDim, avgScore, blockingCount: 0,
        reason: 'Hero 顶配镜头已通过机器与盲审，按项目策略保留至收尾人工抽检确认'
      };
    }
    // 分数偏擦边（例如单维=3 或均分 < 4.2）
    if (remainingChances > 0 && minDim != null && minDim < thresholds.autoAdoptMinDim) {
      return {
        tier: 'medium',
        decision: 'auto_salvage_or_retry',
        autoAdopt: false,
        parkException: false,
        minDim, avgScore, blockingCount: 0,
        reason: `擦边通过（最低维 ${minDim} / 均分 ${avgScore}），建议尝试一次零费优化或低成本微调冲击高置信`
      };
    }
    return {
      tier: 'low',
      decision: 'park_exception',
      autoAdopt: false,
      parkException: true,
      minDim, avgScore, blockingCount: 0,
      reason: `擦边通过（最低维 ${minDim ?? '?'} / 均分 ${avgScore ?? '?'}）且无额外额度，停靠至收尾异常批审卡由作者拍板`
    };
  }

  return {
    tier: 'low',
    decision: 'park_exception',
    autoAdopt: false,
    parkException: true,
    minDim, avgScore, blockingCount: blockingFindings.length,
    reason: '审片尚有未核验项（pending），等待补齐核验或收尾人工确认'
  };
}

/**
 * 将停靠的异常镜头聚合成单张批量异常决策摘要（30 秒一次性勾完，避免逐镜打断）。
 */
export function buildExceptionBatchSummary(parkedItems = []) {
  const items = (parkedItems || []).filter(Boolean);
  return {
    count: items.length,
    hasExceptions: items.length > 0,
    summary: items.length
      ? `整集其余镜头已自治完成，仅 ${items.length} 个异常镜（${items.slice(0, 5).map(i => `#${i.seq}`).join('、')}）停靠待您一次性批审`
      : '整集零异常停靠，全部镜头均高置信通过',
    items: items.map(i => ({
      seq: i.seq,
      shotId: i.shotId ?? null,
      mediaId: i.mediaId ?? null,
      reason: i.reason ?? '',
      recommendedAction: i.recommendedAction ?? 'adopt_best_or_regen'
    }))
  };
}
