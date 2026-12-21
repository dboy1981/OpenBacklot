// Where the time and tokens of one production order went, read from records that already exist.
import { parseSlot } from './media.js';

const IDLE_MS = 30 * 60 * 1000;
const pad = n => String(n).padStart(3, '0');
const at = s => Date.parse(s);

// Work can overlap. Merge intervals first so that no minute is counted twice.
function merge(intervals) {
  const out = [];
  for (const [from, to] of intervals.filter(([a, b]) => b >= a).sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}
const length = intervals => merge(intervals).reduce((sum, [a, b]) => sum + b - a, 0);

export function createProductionCost({ db, now }) {
  const COUNTS = ['input', 'output', 'cache_read', 'cache_write'];
  const tokensOf = row => COUNTS.every(k => row[k] == null) ? null : COUNTS.reduce((sum, k) => sum + (row[k] ?? 0), 0);

  function timing(plan, episode, from, until) {
    const prefix = 'shot/E' + pad(episode) + '/%', whole = 'episode/E' + pad(episode) + '/%';
    const shots = new Map();
    const image = [], video = [], review = [], compose = [], points = [from];
    const shot = id => {
      if (!shots.has(id)) shots.set(id, { wait: [], review: [] });
      return shots.get(id);
    };
    const inside = t => t >= from && t < until;
    const foreign = new Set();
    for (const g of db.prepare(`SELECT id, slot, state, created, updated, json_extract(inputs,'$.planId') AS planId
        FROM generations WHERE slot LIKE ? AND state IN ('reserved','submitted','succeeded','failed') ORDER BY created`).all(prefix)) {
      if (g.planId && g.planId !== plan.id) { foreign.add(g.id); continue; }
      const start = at(g.created);
      if (!inside(start)) continue;
      const slot = parseSlot(g.slot);
      const span = [start, ['reserved', 'submitted'].includes(g.state) ? now() : at(g.updated)];
      shot(slot.shotId).wait.push(span);
      (slot.use === 'video' ? video : image).push(span);
    }
    // A version is under review from its arrival to its last verdict. Long gaps mean nobody was working on it.
    const versions = new Map();
    for (const r of db.prepare(`SELECT m.id, m.slot, m.generation, m.created, r.created AS reviewed
        FROM media m LEFT JOIN media_reviews r ON r.media=m.id
        WHERE m.slot LIKE ? OR m.slot LIKE ? ORDER BY m.created, r.created, r.rowid`).all(prefix, whole)) {
      if (r.generation && foreign.has(r.generation)) continue;
      const version = versions.get(r.id) ?? { slot: parseSlot(r.slot), times: [at(r.created)] };
      if (r.reviewed) version.times.push(at(r.reviewed));
      versions.set(r.id, version);
    }
    for (const { slot, times } of versions.values()) {
      if (!inside(times[0])) continue;
      points.push(...times.filter(inside));
      for (let i = 1; i < times.length; i++) {
        const span = [times[i - 1], times[i]];
        if (span[1] - span[0] > IDLE_MS || !inside(span[1])) continue;
        review.push(span);
        if (slot?.shotId) shot(slot.shotId).review.push(span);
      }
    }
    for (const r of db.prepare('SELECT state, created, updated FROM renders WHERE episode=?').all(episode)) {
      if (inside(at(r.created))) compose.push([at(r.created), r.state === 'running' ? now() : at(r.updated)]);
    }
    // An order completes when the user adopts the cut. The wait for that decision is not production time.
    for (const e of db.prepare("SELECT created FROM plan_events WHERE plan=? AND type<>'completed'").all(plan.id)) if (inside(at(e.created))) points.push(at(e.created));

    const busy = merge([...image, ...video, ...review, ...compose, ...points.map(t => [t, t])]);
    const end = busy.at(-1)[1];
    let paused = 0;
    for (let i = 1; i < busy.length; i++) {
      const gap = busy[i][0] - busy[i - 1][1];
      if (gap > IDLE_MS) paused += gap;
    }
    const work = merge([...image, ...video, ...review, ...compose]);
    const worked = length(work);
    return {
      work,
      total: {
        elapsedMs: end - from, pausedMs: paused, activeMs: end - from - paused,
        imageMs: length(image), videoMs: length(video), reviewMs: length(review), composeMs: length(compose),
        otherMs: Math.max(0, end - from - paused - worked)
      },
      shots: new Map([...shots].map(([id, s]) => [id, {
        waitMs: length(s.wait), reviewMs: length(s.review), totalMs: length([...s.wait, ...s.review])
      }]))
    };
  }

  // Three separate measurements: what a shot can prove, what only the episode can prove, and turns
  // that were recorded for the whole project in the same period. None is spread over the others.
  function usage(episode, from, until, work) {
    const nearWork = t => work.some(([a, b]) => t >= a && t <= b + IDLE_MS);
    const window = [new Date(from).toISOString(), Number.isFinite(until) ? new Date(until).toISOString() : '9999'];
    const shots = new Map();
    let episodeOnly = null;
    const add = (shot, tokens) => {
      if (tokens == null) return;
      if (shot) shots.set(shot, (shots.get(shot) ?? 0) + tokens);
      else episodeOnly = (episodeOnly ?? 0) + tokens;
    };
    const parts = new Map();
    for (const p of db.prepare(`SELECT p.* FROM cindy_turn_parts p JOIN cindy_turn_usage u ON u.id=p.turn_id
        WHERE u.created>=? AND u.created<?`).all(...window)) parts.set(p.turn_id, [...parts.get(p.turn_id) ?? [], p]);
    const shared = { turns: 0, tokens: null };
    for (const turn of db.prepare('SELECT * FROM cindy_turn_usage WHERE created>=? AND created<?').all(...window)) {
      if (turn.episode != null && turn.episode !== episode) continue;
      const total = tokensOf(turn);
      if (turn.episode === episode && turn.shot) { add(turn.shot, total); continue; }
      let rest = total;
      for (const p of parts.get(turn.id) ?? []) {
        const tokens = tokensOf(p);
        if (p.episode === episode) add(p.shot, tokens);
        else if (turn.episode === episode) add(null, tokens);
        rest -= tokens ?? 0;
      }
      if (turn.episode === episode) { if (rest) add(null, rest); }
      else if (total == null || rest) {
        if (!nearWork(at(turn.created))) continue;
        shared.turns++;
        if (total != null) shared.tokens = (shared.tokens ?? 0) + rest;
      }
    }
    return { shots, episodeOnly, shared };
  }

  function forPlan(plan, steps) {
    const episode = plan.spec?.episode;
    if (!plan.started || !episode || !['shots', 'delivery'].includes(plan.template)) return null;
    const from = at(plan.started);
    const later = db.prepare(`SELECT MIN(started) AS started FROM plans WHERE id<>? AND started>?
      AND template IN ('shots','delivery') AND json_extract(spec,'$.episode')=?`).get(plan.id, plan.started, episode).started;
    const until = later ? at(later) : Infinity;
    const time = timing(plan, episode, from, until), tokens = usage(episode, from, until, time.work);
    const idOf = step => step.key?.startsWith('shot:') ? step.key.slice(5) : null;
    const ids = new Set(steps.map(idOf).filter(Boolean));
    const byStep = new Map(steps.map(step => {
      const id = idOf(step);
      if (!id) return [step.key, null];
      // Some calls name a shot by its number instead of its id.
      const seq = String(step.seq);
      const counted = [tokens.shots.get(id), ids.has(seq) ? null : tokens.shots.get(seq)].filter(n => n != null);
      return [step.key, { ...(time.shots.get(id) ?? { waitMs: 0, reviewMs: 0, totalMs: 0 }),
        tokens: counted.length ? counted.reduce((a, b) => a + b, 0) : null }];
    }));
    const onSteps = [...byStep.values()].filter(c => c?.tokens != null).reduce((sum, c) => (sum ?? 0) + c.tokens, null);
    const shotTotal = [...tokens.shots.values()].reduce((sum, n) => (sum ?? 0) + n, null);
    // Shots that have since left the storyboard still cost tokens in this episode.
    const other = (shotTotal ?? 0) - (onSteps ?? 0) + (tokens.episodeOnly ?? 0);
    return {
      total: { ...time.total, tokens: {
        steps: onSteps,
        episode: other || (tokens.episodeOnly != null ? 0 : null),
        shared: tokens.shared.turns ? tokens.shared : null
      } },
      byStep
    };
  }
  return { forPlan };
}
