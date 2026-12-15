// The chat card and the timeline editor share source seconds and output clocks.
// Store operations on the server so a subset can be replayed from its snapshot.
import { buildEpisodeEdit, layoutEpisode, timelinePayload } from '../workbench/episode-edit-model.js';
import { directionStatements, planEpisodeDirection } from '../workbench/episode-direction.js';
import { resolveTimelineClips } from '../../packages/production/cut-plan.js';

function snapshot(data, cutPlan) {
  if (!data?.sources?.length) throw Error('请先为本集准备分镜。');
  if (cutPlan?.episode && Number(cutPlan.episode) !== Number(data.episode)) throw Error('剪辑方案属于其他集。');
  if (cutPlan?.storyboardRevision && cutPlan.storyboardRevision !== data.storyboardRevision) throw Error('分镜已更新，请重新核对剪辑方案。');
  if (cutPlan?.timeline) {
    resolveTimelineClips(cutPlan, { shots: data.sources });
    const byId = new Map(data.sources.map(s => [s.id, s]));
    for (const c of cutPlan.shots) {
      if (c.in < 0 || !Number.isFinite(c.out - c.in) || c.out - c.in < 0.1999 || c.out > byId.get(c.shotId).duration + 0.001)
        throw Error('第 ' + c.seq + ' 镜素材时长已变化，请先在时间轴核对。');
    }
  }
  return timelinePayload(buildEpisodeEdit({ ...data, cutPlan }));
}
const range = c => c.in + '–' + c.out + ' 秒';
const pace = c => range(c) + ' · ' + (c.speed || 1) + ' 倍';
const fade = c => c.transitionIn ? ({ fadeblack: '淡黑', dissolve: '叠化', fade: '淡入' }[c.transitionIn.type] || '转场') + ' ' + c.transitionIn.duration + ' 秒' : '直接切换';
const fx = c => c.sfxCues?.length ? c.sfxCues.map(v => (v.label || '音效') + ' ' + v.offset + ' 秒').join('、') : '无独立音效';
const onOff = b => b ? '开启' : '关闭';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function findIndex(plan, seq) {
  const i = plan.shots.findIndex(c => c.seq === seq);
  if (i < 0) throw Error('找不到第 ' + seq + ' 镜');
  if (plan.shots.some((c, j) => j !== i && c.seq === seq)) throw Error('第 ' + seq + ' 镜已分割，请在时间轴选中要改的片段');
  return i;
}

const fields = {
  trim: ['裁切首尾', range, '按本机检测到的可用画面收紧首尾。'],
  speed: ['调整速度', c => (c.speed || 1) + ' 倍', '按要求调整播放速度，原始素材保持不变。'],
  transition: ['调整转场', fade, '在相邻镜头之间加入交叠。'],
  sfx: ['调整音效', fx, '只调整独立音效，保留视频原声。'],
  lead: ['提前入声', c => '提前 ' + (c.audioLead || 0) + ' 秒', '让下一镜的声音先进入，衔接相邻画面。'],
  tail: ['延长上一镜声音', c => '延后 ' + (c.audioTail || 0) + ' 秒', '保留声音尾部，过渡到反应镜头。'],
  mix: ['自动混音', p => onOff(p.autoMix), '对白时压低配乐和音效，按动作补拟音。'],
  subtitles: ['对齐字幕', p => onOff(p.alignSubtitles), '按本机可检测的发声时段匹配字幕。'],
  match: ['统一色调', p => onOff(p.colorMatch), '减少相邻镜头之间的色调跳变。'],
  tone: ['补环境底声', p => p.roomTone?.preset || '无', '按场景补低音量环境声，减少声音接缝。'],
  grade: ['调整调色预设', c => c.colorGradePreset || '沿用原设定', '依据本集导演设定匹配当前场景。'],
  restore: ['撤回本镜改动', pace, '还原本次对话前的镜头参数，其他镜头保持不变。'],
  rhythm: ['还原原有节奏', pace, '恢复原入出点和播放速度，保留调色和声音调整。']
};

function apply(plan, op, sources) {
  const i = op.seq == null ? -1 : findIndex(plan, op.seq);
  const original = i < 0 ? { ...plan } : plan.shots[i];
  let kind = op.kind, reason = op.reason, change = op.patch;
  if (kind === 'move') {
    const anchor = findIndex(plan, op.anchor);
    if (anchor === i) throw Error('不能移动到本镜前后');
    const position = anchor - (i < anchor ? 1 : 0) + Number(op.after);
    if (i === position) return;
    plan.shots.splice(i, 1);
    plan.shots.splice(position, 0, original);
    return { label: '调整镜头顺序', before: '第 ' + (i + 1) + ' 段', after: '第 ' + (position + 1) + ' 段',
      reason: '将第 ' + op.seq + ' 镜移到第 ' + op.anchor + ' 镜' + (op.after ? '后' : '前') + '。' };
  }
  if (kind === 'command') {
    const r = planEpisodeDirection({ plan, sources, selected: i, instruction: op.line });
    if (r.warnings.length) throw Error(r.warnings[0]);
    const edit = r.changes[0];
    if (!edit || edit.index !== i) throw Error('未能定位剪辑位置。');
    change = i < 0 ? { autoMix: r.plan.autoMix } : r.plan.shots[i];
    kind = i < 0 ? 'mix' : change.speed !== original.speed ? 'speed'
      : !same(change.sfxCues, original.sfxCues) ? 'sfx'
      : !same(change.transitionIn, original.transitionIn) ? 'transition' : 'trim';
    reason = edit.label.replace(/^第 \d+ 镜 · |^整集 · /, '');
  }
  const [label, describe, defaultReason] = fields[kind];
  const modified = kind === 'restore' ? structuredClone(change) : { ...original, ...structuredClone(change) };
  const restoreOrder = kind === 'restore' && op.position !== i;
  if (!restoreOrder && (same(original, modified) || (kind === 'mix' && !!original.autoMix === !!modified.autoMix))) return;
  if (i < 0) Object.assign(plan, change);
  else {
    if (restoreOrder) {
      plan.shots.splice(i, 1);
      plan.shots.splice(op.position, 0, modified);
    } else plan.shots[i] = modified;
    if (modified.transitionIn) {
      const actual = layoutEpisode(plan)[restoreOrder ? op.position : i].overlap;
      if (!actual && kind === 'transition') { plan.shots[i] = original; throw Error('转场位置无效或相邻片段过短'); }
      if (actual) modified.transitionIn = { ...modified.transitionIn, duration: actual };
    }
  }
  const describeChange = c => {
    if (restoreOrder) return '第 ' + ((c === original ? i : op.position) + 1) + ' 段 · ' + pace(c);
    if (kind !== 'restore' || pace(original) !== pace(modified)) return describe(c);
    return [fade(c), fx(c), c.audioLead && '提前 ' + c.audioLead + ' 秒', c.audioTail && '延后 ' + c.audioTail + ' 秒',
      c.colorGradePreset].filter(Boolean).join(' · ');
  };
  return { label, before: describeChange(original), after: describeChange(modified), reason: reason || defaultReason };
}

function command(line, selectedSeq, baseline) {
  if (/^(?:整集)?(?:开启|关闭|启用)?自动混音$/.test(line)) return { kind: 'command', line, seq: null };
  line = line.replace(/^(?:请)?(?:把|将)?(撤销|去掉|清除|取消|还原)(第?\d+镜(?:头)?)(?:的)?(修改|改动|调整)$/, '$2$1$3')
    .replace(/^(?:请)?(?:把|将)?(第?\d+镜)/, '$1');
  const m = line.match(/^(?:第?(\d+)镜(?:头)?|当前片段|当前镜头|本段|本镜)(?:的)?(.+)$/);
  if (!m) throw Error('请写明镜号和调整方式，如“第 2 镜再快一点”。');
  const seq = Number(m[1] || selectedSeq), cmd = m[2];
  const move = cmd.match(/^(?:移到|放到|挪到|调整到)第?(\d+)镜(?:头)?(前|后)(?:面)?$/);
  if (move) return { kind: 'move', seq, anchor: Number(move[1]), after: move[2] === '后' };
  const rhythm = /^(?:保持|保留|恢复|还原|改回|回到)(?:原来|之前|原本|原有|原)的?节奏$/.test(cmd);
  if (rhythm || /^(?:(?:撤销|去掉|清除|取消|还原)(?:所有|全部)?(?:改动|修改|调整)|还原|恢复原样|恢复原版|保持原样)$/.test(cmd)) {
    const position = findIndex(baseline, seq), c = baseline.shots[position];
    return { seq, position, kind: rhythm ? 'rhythm' : 'restore', patch: rhythm ? { in: c.in, out: c.out, speed: c.speed || 1 } : c };
  }
  return { kind: 'command', seq, line: '第' + seq + '镜' + cmd };
}

// Auto-cut only adds missing settings. An explicit edit in the source timeline
// always wins over a detected range, even if the detection is newer.
function automatic(before, sources, auto, manual, add) {
  const byId = new Map(sources.map(s => [s.id, s]));
  const bySeq = new Map(before.shots.map((c, i) => [c.seq, i]));
  const split = new Set(before.shots.filter((c, i) => bySeq.get(c.seq) !== i).map(c => c.seq));
  for (const rec of auto.shots || []) {
    const seq = rec.seq, i = bySeq.get(seq), clip = before.shots[i];
    if (!clip || split.has(seq) || rec.shotId && clip.shotId !== rec.shotId) continue;
    const src = byId.get(clip.shotId);
    if (src.unavailable || src.videoId === null) continue;
    const item = (kind, patch, reason) => add({ seq, kind, patch, reason });
    if (!manual && !src.usableRanges?.length && (rec.in != null || rec.out != null)) {
      const start = Math.max(clip.in, rec.in ?? 0), end = Math.min(clip.out, rec.out ?? clip.out);
      if (end - start >= 0.1999 && (start !== clip.in || end !== clip.out))
        item('trim', { in: start, out: end }, rec.note?.split('；')[0]);
    }
    if (i && !clip.transitionIn && rec.transitionIn) item('transition', { transitionIn: rec.transitionIn }, '连接不同场景，按相邻画面长度限制转场。');
    if (i && !clip.audioLead && rec.audioLead) item('lead', { audioLead: rec.audioLead });
    if (i + 1 < before.shots.length && !clip.audioTail && rec.audioTail) item('tail', { audioTail: rec.audioTail });
    if (!clip.colorGradePreset && rec.colorGradePreset) item('grade', { colorGradePreset: rec.colorGradePreset });
    if (!clip.sfxCues?.length && rec.sfxCues?.length) item('sfx', { sfxCues: rec.sfxCues }, '匹配素材库中已有的动作音效。');
  }
  if (auto.colorMatch && !before.colorMatch) add({ kind: 'match', seq: null, patch: { colorMatch: true } });
  if (auto.alignSubtitles && !before.alignSubtitles && sources.some(s => s.line)) add({ kind: 'subtitles', seq: null, patch: { alignSubtitles: true } });
  if (auto.roomTone && auto.roomTone !== 'none' && !before.roomTone) add({ kind: 'tone', seq: null, patch: { roomTone: auto.roomTone } });
  if (!before.autoMix) add({ kind: 'mix', seq: null, patch: { autoMix: true } });
}

export function proposeChatEdit({ data, instruction = '', selectedSeq = 1, autoPlan = null, basePlan = null }) {
  const before = snapshot(data, basePlan || data.cutPlan);
  const baseline = basePlan ? snapshot(data, data.cutPlan) : before;
  const working = structuredClone(before);
  const changes = [], warnings = [], steps = [];
  // Only retain the shot identity and timing evidence needed for deterministic replay.
  const sources = data.sources.map(({ id, seq, duration, line, alignment }) => ({ id, seq, duration, ...(line && { line }), ...(alignment && { alignment }) }));
  const lookup = new Map(sources.map(s => [s.id, s]));
  const add = op => {
    try {
      const change = apply(working, op, lookup);
      if (!change) return;
      const id = 'c' + (changes.length + 1);
      changes.push({ id, seq: op.seq, ...change });
      steps.push({ id, ...op });
    } catch (error) { warnings.push(error.message); }
  };
  if (autoPlan) {
    if (autoPlan.episode && Number(autoPlan.episode) !== Number(data.episode)) throw Error('粗剪方案属于其他集。');
    automatic(before, data.sources, autoPlan, Boolean(data.cutPlan || basePlan), add);
  }
  if (String(instruction).length > 2000) throw Error('每次最多输入 2000 字。');
  const lines = directionStatements(instruction);
  if (lines.length > 40) throw Error('每次最多处理 40 条剪辑指令。');
  for (const line of lines) {
    try { add(command(line, selectedSeq, baseline)); }
    catch (e) { warnings.push(line + ' — ' + e.message); }
  }
  if (!changes.length && !warnings.length) warnings.push('当前方案无需这些调整。可指定镜号和新的剪辑要求。');
  return { before, after: timelinePayload(working), changes, warnings, replay: { steps, sources } };
}

export function selectChatEdit(proposal, ids = proposal.changes.map(c => c.id)) {
  if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.some(id => !proposal.changes.some(c => c.id === id)))
    throw Error('勾选项已变化，请刷新剪辑建议。');
  const picked = new Set(ids);
  const plan = structuredClone(proposal.before);
  const sources = new Map(proposal.replay.sources.map(s => [s.id, s]));
  for (const op of proposal.replay.steps) {
    if (picked.has(op.id)) apply(plan, op, sources);
  }
  return timelinePayload(plan);
}

export function chatTimeline(plan, data) {
  const sources = new Map(data.sources.map(s => [s.id, s]));
  return layoutEpisode(snapshot(data, plan)).map(({ clip, start, end }) => {
    const scene = sources.get(clip.shotId)?.scene;
    return { seq: clip.seq, start, end, label: '第 ' + clip.seq + ' 镜' + (scene ? ' · ' + scene.slice(0, 24) : '') };
  });
}
