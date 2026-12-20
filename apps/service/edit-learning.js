// Local editing memory. What crosses projects: vocabulary keys, short reusable rules the Agent
// restated from a request, creator-profile facts, source-free recipes and headline publish numbers.
// Never persist the prompt, annotation text, filenames, image data or executable HTML here.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { ProjectError } from '../../packages/project/index.js';
import { CAPTION_PRESETS } from '../../packages/media/caption-motion.js';
import { isBrandStyle } from '../../packages/media/brand-layout.js';
import { serializeBlueprintMarkdown } from '../../packages/production/blueprint.js';
import { globalBlueprintsDir } from './blueprint-studio.js';
import { clipTimes } from './edit-timeline.js';

const genres = { knowledge: '科普', oral: '口播', ad: '广告', mv: '音乐视频', vlog: 'Vlog', edit: '通用剪辑' };
const signals = {
  large: ['picture', '科普图解使用大画幅', /(?:配图|图片|图解|插图|科普图|图文).{0,15}(?:大一点|大一些|大点|放大|大画幅|大图|更大|加大)|(?:放大|大画幅|加大).{0,5}(?:配图|图片|图解)|larger (?:images|illustrations)/i, 0.68],
  small: ['picture', '缩小配图，给人物留更多空间', /(?:配图|图片|图解|图文).{0,15}(?:小一点|缩小|小点|更小)|缩小(?:配图|图片)|smaller (?:images|illustrations)/i, 0.4],
  brisk: ['pace', '剪辑节奏紧凑', /(?:节奏|精剪|剪得).{0,5}(?:紧凑|快一点|快点)|brisk pacing/i, 'brisk'],
  calm: ['pace', '剪辑节奏舒缓', /(?:节奏|精剪|剪得).{0,5}(?:舒缓|慢一点|慢点)|slower pacing/i, 'calm'],
  natural: ['pace', '剪辑节奏自然', /(?:节奏|精剪).{0,4}自然/, 'balanced'],
  bottom: ['caption', '品牌字幕放在底部', /字幕.{0,8}(?:底部|靠下|下移|放下方)|bottom captions/i, 'bottom'],
  top: ['caption', '品牌字幕放在顶部', /字幕.{0,8}(?:顶部|靠上|上移|放上方)|top captions/i, 'top'],
  color: ['color', '配图保留原色', /(?:配图|图片|图解).{0,6}(?:保留原色|原色直出|不加滤镜)|保留(?:图片|配图)?原色/],
  face: ['face', '图解避开人脸', /(?:别|不|不要|避免).{0,3}(?:挡|遮住).{0,3}(?:人脸|脸|人物)|避开人脸/],
  detail: ['detail', '重点细节做局部放大', /局部放大|放大(?:局部|细节)|细节特写/]
};
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 20);
const topics = { account: '账号定位', platform: '常发平台', brand: '品牌包装', format: '常用规格' };
const paces = { brisk: 'brisk', calm: 'calm', balanced: 'natural' };
const oneOff = /仅限本次|就这一次|仅此一次|只对本次|仅本次|本次限定|只在本次|只(?:改|限|在)?这(?:次|一?条|一?段|一?镜)|仅这次|这[次回条](?:先|想|试)|换个花样|试试|试一下|不要记|别记|just this once|this time only/i;
const byUser = e => ['request','note','action'].includes(e.source);
const fieldOf = e => e.topic ?? signals[e.key]?.[0] ?? e.key;
const ruleOf = e => signals[e.key]?.[1] ?? (e.topic ? topics[e.topic] + '：' + e.rule : e.rule);
// Width and case variants of one rule share a key. The stored text keeps the person's punctuation.
const ruleKey = (topic, rule) => 'x' + digest([topic ?? '', rule.normalize('NFKC').toLowerCase()]);
const median = values => [...values].sort((a,b) => a - b)[values.length >> 1];
const need = (ok, message, code = 'INVALID') => { if (!ok) throw new ProjectError(code, message); };
function genreOf(p, prompt = '') {
  const { specialty, template, title } = p.manifest;
  if (['ad', 'mv'].includes(specialty)) return specialty;
  if (/科普|知识讲解|知识口播|educational|explainer/i.test(prompt + ' ' + title)) return 'knowledge';
  if (specialty === 'oral' || /口播|talking head/i.test(prompt + ' ' + title)) return 'oral';
  return template === 'vlog' ? 'vlog' : 'edit';
}

export function editSignals(text) {
  if (typeof text !== 'string' || oneOff.test(text)) return [];
  const found = new Map();
  for (const part of text.slice(0, 4000).normalize('NFKC').split(/[,。;！!\n]/)) {
    if (/[?？]|能否|是否/.test(part)) continue;
    for (const [key, [field,, pattern]] of Object.entries(signals)) {
      if (!pattern.test(part)) continue;
      if (key === 'color' && /(?:不要|不用|别|无需|不想).{0,5}(?:保留|原色)/.test(part)) continue;
      if (!['face','color'].includes(key) && /不要|不想|别|不必|不用|取消|避免|不再|无需|don't|do not/i.test(part)) continue;
      found.set(field, key);
    }
  }
  return [...found.values()];
}

const layouts = ['loupe', 'compare', 'checklist', 'host_compare', 'host_note'];
function layoutOf(o) {
  const spec = o.spec || {};
  if (spec.template === 'knowledge_stage' && layouts.includes(spec.stage?.layout)) return spec.stage.layout;
  // Classify legacy handmade cards locally. Never copy the code or its text.
  const title = String(spec.title || '');
  if (/对比|并排|对照/.test(title)) return 'compare';
  if (/放大|特写|细节/.test(title)) return 'loupe';
  if (/清单|步骤/.test(title)) return 'checklist';
  if (/讲解|字卡|提示/.test(title)) return 'host_note';
  return 'overlay';
}

export function editRecipe(plan, output, genre) {
  const time = clipTimes(plan.clips);
  const duration = time.at(-1)?.to;
  if (!(duration >= 1 && duration <= 600)) return null;
  const ratio = ['9:16','16:9','1:1'].includes(plan.ratio) ? plan.ratio :
    output.width === output.height ? '1:1' : output.width > output.height ? '16:9' : '9:16';
  const caption = plan.captionStyle;
  const style = isBrandStyle(caption) ? { preset: caption.preset,
    ...(['top','bottom','lower_third','auto'].includes(caption.position) && { position: caption.position }) }
    : CAPTION_PRESETS.includes(caption?.preset) ? { preset: caption.preset } : null;
  const overlays = (plan.motionOverlays || []).filter(o => o.start < duration && o.end > o.start)
    .map(o => ({ start: Math.max(0, +o.start), end: Math.min(duration, +o.end), layout: layoutOf(o),
      ...(Number.isFinite(o.spec?.stage?.heightRatio) && { heightRatio: o.spec.stage.heightRatio }) }))
    .sort((a,b) => a.start - b.start);
  // Cut at actual timeline boundaries, including transition overlaps. Coalesce tiny cuts.
  const cuts = [0];
  for (const { from } of time.slice(1)) if (from - cuts.at(-1) >= .4 && duration - from >= .4) cuts.push(from);
  cuts.push(duration);
  const shots = [];
  for (let i = 1; i < cuts.length; i++) {
    const span = cuts[i] - cuts[i-1], pieces = Math.ceil(span / 60);
    for (let j = 0; j < pieces; j++) {
      const start = cuts[i-1] + span*j/pieces, end = cuts[i-1] + span*(j+1)/pieces;
      const active = overlays.filter(o => o.start < end && o.end > start);
      shots.push({ duration: (Math.round(end*1000) - Math.round(start*1000))/1000,
        role: active.length ? 'illustration' : 'footage', carrier: 'footage', slot: 'clip_' + (shots.length+1),
        overlay: [...new Set(active.map(o => o.layout))].join('+') || 'none' });
    }
  }
  if (shots.length > 80 || (shots.length === 1 && !style && !overlays.length)) return null;
  const id = 'edit-' + digest([genre,ratio,style,shots,overlays]);
  const name = genres[genre] + ' · ' + ratio + ' · ' + shots.length + ' 段 · ' + Math.round(duration) + 's';
  const markdown = serializeBlueprintMarkdown({ id, name, aspectRatio: ratio, shots,
    category: ['oral','knowledge'].includes(genre) ? 'oral' : 'custom',
    captionPreset: style?.preset || 'none',
    rules: overlays.slice(0,20).map(o => o.start + '–' + o.end + 's ' + o.layout + (o.heightRatio ? ' height=' + o.heightRatio : '')) });
  return { id, name, markdown, style, ratio, duration, layouts: [...new Set(overlays.map(o => o.layout))],
    overlays: overlays.slice(0,80), clips: shots.length };
}

function saveBlueprint(home, recipe) {
  const dir = globalBlueprintsDir(home);
  for (const d of [path.dirname(dir), dir]) {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
    need(fs.lstatSync(d).isDirectory(), '蓝图库目录无效');
  }
  const file = path.join(dir, recipe.id + '.md');
  const tmp = path.join(dir, randomUUID() + '.tmp');
  try {
    fs.writeFileSync(tmp, recipe.markdown, { flag: 'wx', mode: 0o600 });
    try { fs.linkSync(tmp, file); }
    catch (e) {
      if (e.code !== 'EEXIST' || !fs.lstatSync(file).isFile() || fs.readFileSync(file, 'utf8') !== recipe.markdown) throw e;
    }
  } finally { fs.rmSync(tmp, { force: true }); }
}

export function openRules(list) {
  if (list == null) return [];
  need(Array.isArray(list) && list.length <= 5, 'rules 最多 5 条');
  return list.map(item => {
    need(item && typeof item === 'object' && !Array.isArray(item), '偏好格式无效');
    if (item.key != null) {
      need(typeof item.key === 'string' && /^[\w-]{1,40}$/.test(item.key), '偏好编号无效');
      return { key: item.key };
    }
    need(typeof item.rule === 'string' && (item.topic == null || Object.hasOwn(topics, item.topic)),
      '请填写 rule。topic 可选 account、platform、brand、format');
    const rule = item.rule.replace(/\s+/g, ' ').trim();
    need(rule.length >= 2 && rule.length <= 120 && !/[?？]/.test(rule) && !oneOff.test(rule),
      '偏好须是一句可重复使用的做法，2–120 字，不含疑问和仅限本次的要求');
    return { key: ruleKey(item.topic, rule), rule, ...(item.topic && { topic: item.topic }) };
  });
}

// What a timeline says about the vocabulary. undefined: no stance. null: set to something else.
function traits(plan) {
  const out = {}, overlays = plan?.motionOverlays || [];
  if (isBrandStyle(plan?.captionStyle)) out.caption = ['top','bottom'].includes(plan.captionStyle.position) ? plan.captionStyle.position : null;
  const heights = overlays.map(o => o.spec?.template === 'knowledge_stage' ? o.spec.stage?.heightRatio : NaN).filter(Number.isFinite);
  if (heights.length) { const m = median(heights); out.picture = m >= .6 ? 'large' : m <= .45 ? 'small' : null; }
  if (overlays.some(o => layoutOf(o) === 'loupe')) out.detail = 'detail';
  return out;
}

export function openEditLearning(db, home, globals) {
  db.exec(`CREATE TABLE IF NOT EXISTS edit_learning(
    project TEXT PRIMARY KEY, genre TEXT NOT NULL, evidence TEXT NOT NULL DEFAULT '{}', ignored TEXT NOT NULL DEFAULT '[]',
    recipe TEXT, updated INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, stats TEXT);
    CREATE TABLE IF NOT EXISTS edit_learning_rules(scope TEXT NOT NULL, key TEXT NOT NULL, rule TEXT NOT NULL, updated INTEGER NOT NULL,
      PRIMARY KEY(scope,key));`);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('edit_learning') WHERE name='stats'").get()) db.exec('ALTER TABLE edit_learning ADD COLUMN stats TEXT');
  const row = p => db.prepare('SELECT * FROM edit_learning WHERE project=?').get(p.manifest.projectId);
  const enabled = (p,r) => r?.enabled !== 0 && p.suggestions?.enabled() !== false;
  const forget = id => db.prepare('DELETE FROM edit_learning WHERE project=?').run(id);
  const stored = file => fs.existsSync(path.join(globalBlueprintsDir(home), file + '.md'));
  const write = (p, genre, evidence) => db.prepare(`INSERT INTO edit_learning(project,genre,evidence,updated) VALUES(?,?,?,?)
    ON CONFLICT(project) DO UPDATE SET evidence=excluded.evidence,genre=excluded.genre,updated=excluded.updated`)
    .run(p.manifest.projectId,genre,JSON.stringify(evidence),Date.now());
  // A key seen in any work resolves to the rule the Agent restated there.
  function lookup(key) {
    if (signals[key]) return { key };
    for (const o of db.prepare('SELECT evidence FROM edit_learning WHERE enabled=1 ORDER BY updated DESC LIMIT 200').all())
      for (const e of Object.values(JSON.parse(o.evidence))) if (e.key === key && e.rule) return { key, rule:e.rule, ...(e.topic && { topic:e.topic }) };
  }
  function capture(p, text, source, unit, rules = []) {
    const r = row(p);
    if (!enabled(p,r)) return;
    const inferred = genreOf(p,typeof text === 'string' ? text.slice(0,4000) : '');
    const genre = inferred === 'knowledge' ? inferred : r?.genre || inferred;
    const evidence = JSON.parse(r?.evidence || '{}');
    const found = editSignals(text).map(key => ({ key }));
    for (const item of rules) {
      const known = item.rule ? item : lookup(item.key);
      need(known, '没有这条偏好，请先读取 learning', 'NOT_FOUND');
      // A restated rule the vocabulary already covers keeps its machine-readable key.
      const covered = known.rule && !known.topic ? editSignals(known.rule) : [];
      found.push(...(covered.length ? covered.map(key => ({ key })) : [known]));
    }
    if (!found.length && genre === (r?.genre || genreOf(p))) return;
    for (const e of found) {
      const field = fieldOf(e), prior = evidence[field];
      const units = prior?.key === e.key ? prior.units : [];
      evidence[field] = { ...e, source, units: [...new Set([...units, digest([source,unit ?? e.key])])].slice(-20) };
    }
    need(Object.values(evidence).filter(e => e.rule).length <= 12, '本作品待处理的偏好过多，请先在工作台确认或忽略', 'CONFLICT');
    write(p,genre,evidence);
  }
  // A person's own change in the workbench. Moving away from a value counts as much as choosing one.
  function observe(p, before, after, unit, hint = {}) {
    const r = row(p);
    if (!enabled(p,r)) return;
    const was = traits(before), changes = Object.entries(traits(after)).filter(([field,key]) => key !== was[field] && (key || was[field]));
    if (Object.hasOwn(paces, hint.pace ?? '')) changes.push(['pace',paces[hint.pace]]);
    if (!changes.length) return;
    const evidence = JSON.parse(r?.evidence || '{}');
    for (const [field,key] of changes) {
      const units = evidence[field]?.key === key ? evidence[field].units : [];
      evidence[field] = { key, source:'action', units:[...new Set([...units, digest(['action',unit])])].slice(-20) };
    }
    write(p,r?.genre || genreOf(p),evidence);
  }
  function collect(p,s) {
    const r = row(p);
    if (!enabled(p,r)) return { saved:false, reason:'paused' };
    const output = s.outputs.findLast(o => o.mode === 'final' && !o.variant && o.revision === s.revision);
    need(output, '当前版本还没有正式导出', 'CONFLICT');
    const genre = r?.genre || genreOf(p);
    const recipe = editRecipe(s.plan, output, genre);
    if (!recipe) return { saved:false, reason:'no_supported_blueprint' };
    saveBlueprint(home, recipe);
    const { markdown, ...summary } = recipe;
    db.prepare(`INSERT INTO edit_learning(project,genre,recipe,updated) VALUES(?,?,?,?)
      ON CONFLICT(project) DO UPDATE SET recipe=excluded.recipe,updated=excluded.updated`)
      .run(s.projectId,genre,JSON.stringify({ ...summary, revision:s.revision }),Date.now());
    return { saved:true, id:recipe.id };
  }
  // Published results stay in the work. Only platform names and headline numbers are indexed here.
  function publishStats(p) {
    let records;
    try { records = p.publish.listRecords().filter(x => x.state === 'published' || x.metrics); } catch { return null; }
    if (!records.length) return null;
    const out = { platforms:[...new Set(records.map(x => x.platform))].sort().slice(0,12) };
    for (const k of ['views','completionRate','likes']) {
      const values = records.map(x => x.metrics?.[k]).filter(Number.isFinite);
      if (values.length) out[k] = Math.max(...values);
    }
    return out;
  }
  function sync(p, r = row(p)) {
    if (!enabled(p,r)) return null;
    const stats = publishStats(p);
    if (stats && JSON.stringify(stats) !== r?.stats) db.prepare(`INSERT INTO edit_learning(project,genre,stats,updated) VALUES(?,?,?,?)
      ON CONFLICT(project) DO UPDATE SET stats=excluded.stats`).run(p.manifest.projectId,r?.genre || genreOf(p),JSON.stringify(stats),Date.now());
    return stats;
  }
  const exported = recipe => {
    const keys = [];
    if (!recipe || !stored(recipe.id)) return keys;
    if (['top','bottom'].includes(recipe.style?.position)) keys.push(recipe.style.position);
    if (recipe.layouts.includes('loupe')) keys.push('detail');
    if (recipe.overlays.some(o => o.heightRatio >= .6)) keys.push('large');
    return keys;
  };
  function stance(o) {
    const out = new Map(), skip = new Set(JSON.parse(o.ignored || '[]'));
    for (const [field,e] of Object.entries(JSON.parse(o.evidence || '{}'))) if (!skip.has(e.key)) out.set(field,e);
    for (const key of exported(o.recipe && JSON.parse(o.recipe)))
      if (!out.has(signals[key][0]) && !skip.has(key)) out.set(signals[key][0],{ key, source:'export' });
    return out;
  }
  function read(p, detail=false, defaultsOnly=false) {
    const id = p.manifest.projectId, r = row(p), genre = r?.genre || genreOf(p), active = enabled(p,r);
    const evidence = active ? JSON.parse(r?.evidence || '{}') : {};
    const ignored = new Set(JSON.parse(r?.ignored || '[]'));
    const condition = genres[genre];
    const stats = active ? sync(p,r) : null;
    const marks = new Map(db.prepare('SELECT * FROM edit_learning_rules').all().map(x => [x.scope + '/' + x.key, x]));
    const others = !active ? [] : db.prepare('SELECT * FROM edit_learning WHERE enabled=1 AND project<>? ORDER BY updated DESC, rowid DESC LIMIT 200').all(id)
      .map(o => ({ ...o, peer:o.genre === genre && genre !== 'edit', stats:o.stats && JSON.parse(o.stats) }));
    // What each other work settled on, newest first. Profile facts apply to every kind of work.
    const trends = new Map();
    for (const o of others) for (const [field,e] of stance(o)) {
      if (!e.topic && !o.peer) continue;
      if (!trends.has(field)) trends.set(field,[]);
      trends.get(field).push({ ...e, project:o.project, updated:o.updated });
    }
    const weak = (field,key) => {
      const using = new Set((trends.get(field) || []).filter(e => e.key === key).map(e => e.project));
      for (const metric of ['completionRate','views']) {
        const groups = [[],[]];
        for (const o of others) if (o.peer && Number.isFinite(o.stats?.[metric])) groups[using.has(o.project) ? 0 : 1].push(o.stats[metric]);
        if (groups[0].length >= 3 && groups[1].length >= 3) return median(groups[0]) < median(groups[1]) * .8;
      }
      return false;
    };
    const preferences = [], defaults = {}, covered = new Set();
    for (const [scope,store] of [['project',p.preferences],['global',globals]]) {
      for (const item of store.list()) {
        if (!item.enabled || !['all','edit'].includes(item.stage)) continue;
        if (Object.values(genres).includes(item.condition) && item.condition !== condition) continue;
        const pref = { scope, stage:item.stage, id:item.id, version:item.version, rule:item.rule, condition:item.condition };
        preferences.push(pref);
        if (item.condition && item.condition !== condition) continue;
        const known = Object.entries(signals).find(([,signal]) => signal[1] === item.rule);
        const topic = Object.hasOwn(topics,item.id.slice(13)) && item.id.startsWith('edit-profile-') && item.id.slice(13);
        const field = known ? known[1][0] : topic || (item.id.startsWith('edit-' + genre + '-') ? item.id.slice(6 + genre.length) : null);
        if (field) {
          covered.add(field);
          const key = known ? known[0] : topic ? ruleKey(topic,item.rule.slice(topics[topic].length + 1)) : field;
          const since = marks.get('kept/' + item.id)?.updated || 0;
          const recent = (trends.get(field) || []).filter(e => e.updated > since).slice(0,2);
          // Two works in a row where the person did otherwise: stop filling it in and ask.
          if (scope === 'global' && recent.length === 2 && recent.every(e => byUser(e) && e.key !== key)) pref.stale = true;
          else if (scope === 'global' && known && weak(field,key)) pref.weak = true;
        }
        if (known && known[1][3] != null && !pref.stale) defaults[known[1][0]] ??= known[1][3];
      }
    }
    // Three works in a row that agree, at least one of them by the person's own word or hand.
    for (const [field,list] of trends) {
      const head = list[0];
      let streak = 0;
      while (head.key && list[streak]?.key === head.key) streak++;
      if (streak < 3 || !list.slice(0,streak).some(byUser) || covered.has(field) || ignored.has(head.key)) continue;
      if (marks.has((head.topic ? 'profile' : genre) + '/' + head.key) || (evidence[field] && evidence[field].key !== head.key)) continue;
      if (!head.topic && weak(field,head.key)) continue;
      covered.add(field);
      preferences.push({ scope:'auto', stage:'edit', key:head.key, rule:ruleOf(head), condition:head.topic ? '' : condition,
        projects:streak, ...(head.topic && { topic:head.topic }) });
      if (signals[head.key]?.[3] != null) defaults[field] ??= signals[head.key][3];
    }
    // A conflicting request must never silently inherit the previous default.
    for (const [field,{key}] of Object.entries(evidence)) {
      if (!ignored.has(key) && defaults[field] !== signals[key]?.[3]) delete defaults[field];
    }
    if (defaultsOnly) return defaults;
    const saved = rule => preferences.some(pref => pref.rule === rule);
    const candidates = Object.values(evidence).filter(e => e.key).map(e => ({
      key:e.key, rule:ruleOf(e), source:e.source, count:e.units.length, ...(e.topic && { topic:e.topic })
    })).filter(item => !saved(item.rule));
    const recipes = [], seen = new Set();
    const score = o => [o.stats?.completionRate ?? -1, o.stats?.views ?? -1];
    const ranked = others.filter(o => o.peer && o.recipe).sort((a,b) => score(b)[0] - score(a)[0] || score(b)[1] - score(a)[1]);
    for (const o of [...(active && r?.recipe ? [{ ...r, stats }] : []), ...ranked]) {
      if (recipes.length >= 3) break;
      const { revision, ...recipe } = JSON.parse(o.recipe);
      if (seen.has(recipe.id) || !stored(recipe.id)) continue;
      seen.add(recipe.id);
      const own = o.project === id, { overlays,...compact } = recipe;
      const { views, completionRate } = o.stats || {};
      recipes.push({ ...compact, ...(detail && { overlays }), ...(own && { revision }),
        ...((views ?? completionRate) != null && { performance:{ ...(views != null && { views }), ...(completionRate != null && { completionRate }) } }) });
    }
    const mine = active && r?.recipe ? JSON.parse(r.recipe) : null;
    for (const key of exported(mine)) {
      if (!evidence[signals[key][0]] && !saved(signals[key][1])) candidates.push({ key, rule:signals[key][1], source:'export', count:1 });
    }
    const suggestions = [];
    for (const [field,list] of trends) {
      const counts = new Map();
      for (const e of list) if (e.key) counts.set(e.key,{ e, projects:(counts.get(e.key)?.projects || 0) + 1, user:counts.get(e.key)?.user || byUser(e) });
      for (const { e, projects, user } of counts.values()) {
        const rule = ruleOf(e);
        if (!user || evidence[field] || defaults[field] != null || saved(rule) || candidates.some(c => c.key === e.key)) continue;
        if (marks.has((e.topic ? 'profile' : genre) + '/' + e.key)) continue;
        suggestions.push({ key:e.key, rule, projects, ...(e.topic && { topic:e.topic }), ...(!e.topic && weak(field,e.key) && { weak:true }) });
      }
    }
    if (detail) {
      for (const item of [...candidates,...suggestions,...preferences.filter(pref => pref.scope === 'auto')]) {
        item.versions = {};
        const prefId = item.topic ? 'edit-profile-' + item.topic : 'edit-' + genre + '-' + (signals[item.key]?.[0] ?? item.key);
        for (const [scope,store] of [['project',p.preferences],['global',globals]]) {
          const old = store.list().find(v => v.id === prefId);
          if (old) item.versions[scope] = old.version;
        }
      }
    }
    // Who is making this, stated by the person, plus what their finished works have in common.
    const profile = {}, usual = {};
    for (const [topic,label] of Object.entries(topics)) {
      const item = globals.list().find(v => v.id === 'edit-profile-' + topic);
      const value = item?.enabled ? item.rule.startsWith(label + '：') ? item.rule.slice(label.length + 1) : item.rule : '';
      if (value || detail) profile[topic] = { value, ...(detail && { version:item?.version || 0 }) };
    }
    const common = values => {
      const counts = new Map();
      for (const v of values) counts.set(v,(counts.get(v) || 0) + 1);
      const [value,projects] = [...counts].sort((a,b) => b[1] - a[1])[0] || [];
      return projects >= 2 ? { value, projects } : null;
    };
    const finished = [...(mine ? [mine] : []), ...ranked.map(o => JSON.parse(o.recipe))];
    const durations = finished.map(x => x.duration).filter(Number.isFinite);
    const facts = { ratio:common(finished.map(x => x.ratio)), caption:common(finished.map(x => x.style?.preset).filter(Boolean)),
      duration:durations.length >= 2 ? { value:Math.round(median(durations)), projects:durations.length } : null,
      platform:common([...(stats?.platforms || []), ...others.flatMap(o => o.stats?.platforms || [])]) };
    for (const [name,fact] of Object.entries(facts)) if (fact) usual[name] = fact;
    if (stats?.platforms.length && !usual.platform) usual.platform = { value:stats.platforms[0], projects:1 };
    const muted = [...marks.values()].filter(x => [genre,'profile'].includes(x.scope)).map(x => ({ key:x.key, rule:x.rule }));
    return { enabled:active, genre, condition, preferences, defaults,
      candidates:candidates.filter(c => !ignored.has(c.key)), suggestions:suggestions.filter(c => !ignored.has(c.key)), recipes,
      ...((Object.keys(profile).length || Object.keys(usual).length) && { profile:{ ...profile, ...(Object.keys(usual).length && { usual }) } }),
      ...(detail && muted.length && { muted }) };
  }
  function manage(p,s,spec,caller) {
    const { action, key, scope } = spec;
    if (action === 'collect') {
      const collection = collect(p,s);
      return { ...read(p,true), collection };
    }
    else if (action === 'feedback') {
      need(typeof spec.text === 'string' && spec.text.trim() && spec.text.length <= 4000, '请提供剪辑要求');
      const rules = openRules(spec.rules);
      need(!rules.length || !oneOff.test(spec.text), '仅限本次的要求直接修改参数，不记录为偏好');
      capture(p,spec.text,'request',s.revision,rules);
    } else {
      need(caller?.canApprove && !caller.reviewOnly, '请在工作台管理偏好', 'FORBIDDEN');
      const mark = db.prepare('INSERT OR REPLACE INTO edit_learning_rules VALUES(?,?,?,?)');
      if (action === 'configure') {
        need(typeof spec.enabled === 'boolean','请选择是否学习');
        db.prepare(`INSERT INTO edit_learning(project,genre,updated,enabled) VALUES(?,?,?,?)
          ON CONFLICT(project) DO UPDATE SET enabled=excluded.enabled`).run(s.projectId,genreOf(p),Date.now(),Number(spec.enabled));
      } else if (action === 'clear' && scope === 'all') {
        // Confirmed preferences and library blueprints are the person's own records. They stay.
        db.exec("UPDATE edit_learning SET evidence='{}', ignored='[]', recipe=NULL, stats=NULL; DELETE FROM edit_learning_rules");
      } else if (action === 'clear') {
        db.prepare("UPDATE edit_learning SET evidence='{}', ignored='[]', recipe=NULL WHERE project=?").run(s.projectId);
      } else if (action === 'ignore') {
        const data = read(p);
        need([...data.candidates,...data.suggestions].some(c => c.key === key),'建议已变化','CONFLICT');
        const ignored = JSON.parse(row(p)?.ignored || '[]');
        db.prepare(`INSERT INTO edit_learning(project,genre,updated,ignored) VALUES(?,?,?,?)
          ON CONFLICT(project) DO UPDATE SET ignored=excluded.ignored`)
          .run(s.projectId,data.genre,Date.now(),JSON.stringify([...ignored,key]));
      } else if (action === 'mute') {
        const data = read(p), pref = data.preferences.find(v => v.scope === 'auto' && v.key === key);
        need(pref,'这条做法已不再自动采用','CONFLICT');
        mark.run(pref.topic ? 'profile' : data.genre,key,pref.rule,Date.now());
      } else if (action === 'unmute') {
        need(typeof key === 'string','请指定要恢复的做法');
        db.prepare('DELETE FROM edit_learning_rules WHERE key=? AND scope IN (?,?)').run(key,read(p).genre,'profile');
      } else if (action === 'keep') {
        const pref = read(p).preferences.find(v => v.scope === 'global' && v.id === spec.id && v.stale);
        need(pref,'偏好已变化','CONFLICT');
        mark.run('kept',pref.id,pref.rule,Date.now());
      } else if (action === 'profile') {
        const values = spec.values, changes = [];
        need(values && typeof values === 'object' && !Array.isArray(values),'请填写创作者档案');
        for (const [topic,raw] of Object.entries(values)) {
          need(Object.hasOwn(topics,topic) && typeof raw === 'string' && raw.length <= 120,'档案每项不超过 120 字');
          const value = raw.replace(/\s+/g,' ').trim(), old = globals.list().find(v => v.id === 'edit-profile-' + topic);
          need((old?.version || 0) === (spec.versions?.[topic] ?? 0),'档案已变化，请重新打开','CONFLICT');
          if (value || old?.enabled) changes.push({ id:'edit-profile-' + topic, expectedVersion:old?.version || 0,
            stage:topic === 'format' ? 'edit' : 'all', rule:value ? topics[topic] + '：' + value : old.rule, condition:'', enabled:Boolean(value) });
        }
        for (const change of changes) globals.save(change,caller.actor);
      } else if (action === 'disable') {
        need(['project','global'].includes(scope),'请选择偏好范围');
        const store = scope === 'project' ? p.preferences : globals;
        const old = store.list().find(v => v.id === spec.id);
        need(old && old.stage === 'edit' && old.enabled && old.version === spec.expectedVersion,'偏好已变化','CONFLICT');
        store.save({ ...old, enabled:false, expectedVersion:old.version },caller.actor);
      } else if (action === 'confirm') {
        const data = read(p);
        const candidate = [...data.candidates,...data.suggestions,...data.preferences.filter(v => v.scope === 'auto')].find(c => c.key === key);
        need(candidate && ['project','global'].includes(scope) && (!candidate.topic || scope === 'global'),'建议已变化，请重新读取','CONFLICT');
        const store = scope === 'project' ? p.preferences : globals;
        const field = candidate.topic ?? signals[key]?.[0] ?? key;
        const id = candidate.topic ? 'edit-profile-' + field : 'edit-' + data.genre + '-' + field;
        const old = store.list().find(v => v.id === id);
        need(!old || old.version === spec.expectedVersion,'已有偏好，请核对后再替换','CONFLICT');
        store.save({ id, expectedVersion:old?.version || 0, stage:candidate.topic && field !== 'format' ? 'all' : 'edit', rule:candidate.rule,
          condition:candidate.topic ? '' : data.condition, enabled:true },caller.actor);
        if (scope === 'project') {
          // The user chose this project only. Exclude the evidence from cross-project suggestions.
          const evidence = JSON.parse(row(p)?.evidence || '{}');
          if (evidence[field]?.key === key) {
            delete evidence[field];
            db.prepare('UPDATE edit_learning SET evidence=? WHERE project=?').run(JSON.stringify(evidence),s.projectId);
          }
        }
      } else throw new ProjectError('INVALID','未知的剪辑偏好操作');
    }
    return read(p,true);
  }
  function defaults(p, instruction) {
    const values = read(p,false,true);
    // Do not apply yesterday's default to an edit that explicitly asks for its opposite.
    for (const key of editSignals(instruction)) {
      const [field,,,value] = signals[key];
      if (values[field] !== value) delete values[field];
    }
    return values;
  }
  return { read, defaults, capture, observe, collect, sync, forget, manage };
}

export function applyEditDefaults(spec, defaults) {
  if (spec.op === 'polish' && spec.pace == null && defaults.pace) return { ...spec, pace:defaults.pace };
  if (spec.op === 'motion' && (!spec.action || spec.action === 'add') && spec.template === 'knowledge_stage'
    && spec.stage?.heightRatio == null && defaults.picture && !['host_compare','host_note'].includes(spec.stage?.layout))
    return { ...spec, stage:{ ...spec.stage, heightRatio:defaults.picture } };
  if (spec.op === 'patch' && defaults.caption && Array.isArray(spec.changes)) return {
    ...spec, changes:spec.changes.map(c => c?.op === 'settings' && isBrandStyle(c.captionStyle) && c.captionStyle.position == null
      ? { ...c, captionStyle:{ ...c.captionStyle, position:defaults.caption } } : c)
  };
  return spec;
}
