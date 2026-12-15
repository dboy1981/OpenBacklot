// A chat proposal has its own durable history. Only authenticated card actions
// can commit a proposal; the model-facing entry point always edits a draft.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProjectError } from '../../packages/project/index.js';
import { probe, run } from '../../packages/media/tools.js';
import { dialogueTargets, directionStatements } from '../workbench/episode-direction.js';
import { proposeChatEdit, selectChatEdit, chatTimeline } from './chat-edit-model.js';

const invalid = message => new ProjectError('INVALID', message);
const conflict = message => new ProjectError('CONFLICT', message);
const changed = '分镜、已采纳素材或剪辑方案已更新，请基于最新版本重新发起剪辑。';
const oldCard = '剪辑卡已更新，请刷新后核对当前修改。';
const sideKeys = ['before','after'];
const sessionFile = (project, id) => {
  if (typeof id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) throw invalid('剪辑会话编号无效。');
  return path.join(project.root, '.openbacklot', 'chat-edits', id + '.json');
};

function load(project, input) {
  const file = sessionFile(project, input.sessionId);
  if (!fs.existsSync(file)) throw new ProjectError('NOT_FOUND', '找不到这张剪辑卡，请重新发起剪辑。');
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (doc.projectId !== input.projectId || doc.episode !== Number(input.episode) || doc.sessionId !== input.sessionId)
    throw invalid('剪辑卡与作品或集数不一致。');
  return doc;
}

function persist(project, doc) {
  const file = sessionFile(project, doc.sessionId);
  const tmp = file + '.' + randomUUID() + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(tmp, JSON.stringify(doc), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

function model(fn) {
  try { return fn(); }
  catch (e) { throw invalid(e.message); }
}

function instructionOf(input) {
  const str = input.instruction ?? input.text ?? '';
  if (typeof str !== 'string' || str.length > 2000) throw invalid('剪辑指令最多 2000 字。');
  return str.trim();
}

function nextRound(doc, next) {
  if (doc.current) {
    doc.history.push(doc.current);
    if (doc.history.length > 15) doc.history.shift();
  }
  doc.current = next;
  doc.future = [];
}

function currentPlan(current) {
  return model(() => selectChatEdit(current.proposal, current.selected));
}

function publicCard(doc, stale = false) {
  const { projectId, episode, sessionId, revision, current: c } = doc;
  const { proposal, selected, instruction, state } = c;
  const preview = {};
  if (!stale) for (const side of sideKeys) {
    const entry = c.preview[side];
    if (entry?.mediaId) preview[side] = { mediaId: entry.mediaId };
    else if (entry?.renderId) preview[side] = { pending: true };
  }
  return {
    projectId, episode, sessionId, revision, title: '第 ' + episode + ' 集 · 对话剪辑',
    state: stale ? 'stale' : state, instruction, selected, changes: proposal.changes,
    warnings: stale ? [changed] : proposal.warnings,
    canUndo: !stale && (state === 'applied' || state === 'draft' && doc.history.length > 0),
    canRedo: !stale && (state === 'undone' || doc.future.length > 0),
    timeline: chatTimeline(currentPlan(c), doc.data),
    beforeTimeline: chatTimeline(proposal.before, doc.data), preview
  };
}

// Keep each payload below the phone's inline file limit. Long takes are served
// as seekable, independently decodable H.264/AAC windows, never as local URLs.
export async function chatPreviewWindow(project, mediaId, at = 0) {
  if (!Number.isFinite(at) || at < 0) throw invalid('播放时间无效。');
  const file = project.media.mediaPath(mediaId);
  const meta = await probe(file);
  const total = meta.video?.duration || meta.duration;
  if (!Number.isFinite(total) || total <= 0 || !meta.video) throw invalid('预览视频无法读取，请重新试剪。');
  const max = 1800 * 1024;
  const send = (source, start, end) => {
    if (fs.statSync(source).size > max) throw invalid('单段预览仍过大，请稍后重试。');
    return { inlineUrl: 'data:video/mp4;base64,' + fs.readFileSync(source).toString('base64'),
      inlineStart: start, inlineEnd: end, inlineTotal: total };
  };
  if (fs.statSync(file).size <= max) return send(file, 0, total);
  const span = 12;
  const start = Math.floor(Math.min(at, Math.max(0, total - 0.04)) / span) * span;
  const end = Math.min(total, start + span);
  const dir = path.join(project.root, '.openbacklot', 'cache', 'chat-preview');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, path.basename(mediaId) + '-' + start + '.mp4');
  if (!fs.existsSync(dest)) {
    const tmp = path.join(dir, randomUUID() + '.mp4');
    try {
      await run('ffmpeg', ['-v','error','-y','-ss',String(start),'-i',file,'-t',String(end - start),
        '-map','0:v:0','-map','0:a:0?', '-vf', "scale='min(540,iw)':-2,fps=24", '-c:v','libx264',
        '-preset','veryfast','-pix_fmt','yuv420p','-crf','27','-maxrate','780k','-bufsize','1100k',
        '-c:a','aac','-b:a','64k','-movflags','+faststart',tmp], { step: 'chat_preview', timeoutMs: 55000 });
      fs.renameSync(tmp, dest);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  return send(dest, start, end);
}

export function createChatEditor({ handle, delivery }) {
  const busy = new Set();
  const matches = (project, doc) => {
    const actual = delivery.chatCutHead(project, doc.episode);
    return actual.source === doc.head.source && actual.plan === doc.head.plan;
  };
  function check(project, doc) {
    if (!matches(project, doc)) throw conflict(changed);
  }
  function commit(project, doc) {
    check(project, doc);
    doc.revision++;
    persist(project, doc);
  }
  async function locked(input, fn) {
    const key = input.projectId + '/' + input.sessionId;
    if (busy.has(key)) throw conflict('同一张卡正在处理，请稍后刷新。');
    busy.add(key);
    try { return await fn(); } finally { busy.delete(key); }
  }

  async function suggest(project, doc, text, caller, shot) {
    const { episode, projectId, data, current } = doc;
    const selectedSeq = shot == null ? (current?.selectedSeq || data.sources[0]?.seq)
      : data.sources.find(s => s.id === shot || s.seq === Number(shot))?.seq;
    if (!selectedSeq) throw invalid('请指定分镜中存在的镜号。');
    const targets = dialogueTargets(text, selectedSeq);
    if (targets.length > 40) throw invalid('每次最多处理 40 条剪辑指令。');
    for (const seq of targets) {
      const src = data.sources.find(s => s.seq === seq);
      if (!src || src.alignment) continue;
      const aligned = await delivery.getCutPlan({ projectId, episode, timeline: true, alignSeq: seq });
      src.alignment = aligned.sources[0]?.alignment;
    }
    const commands = directionStatements(text);
    const autoRequest = /^(?:(?:请|帮我|把|将|整集|这[部集]|第[一二三四五六七八九十0-9]+集|《[^》]+》|做一次|进行|做个|给我|先|再|AI|智能|自动|一键)*)(?:粗剪|剪辑|快剪|剪)(?:一下|一版|得更有电影感|成一版)?$/i;
    const auto = !text || commands.some(s => autoRequest.test(s));
    const explicit = commands.filter(s => !autoRequest.test(s) && !/^(?:先)?(?:给我看|生成|看)?(?:一下)?预览(?:版)?$/.test(s))
      .map(s => /^(?:整集)?自动(?:调整|调节)(?:背景音乐|配乐)$/.test(s) ? '整集自动混音' : s).join('，');
    const autoPlan = auto ? (await delivery.planCut({ projectId, episode, save: false }, caller)).cutPlan : null;
    const basePlan = current && current.state !== 'undone' ? currentPlan(current) : null;
    const proposal = model(() => proposeChatEdit({ data, instruction: explicit, selectedSeq, autoPlan, basePlan }));
    const missing = data.sources.filter(s => !s.videoId || s.unavailable);
    if (missing.length) proposal.warnings.push('第 ' + missing.map(s => s.seq).join('、') + ' 镜缺少可用的已采纳视频，试剪可能无法完成。');
    if (current && !proposal.changes.length) throw invalid(proposal.warnings.join(' ') || '没有可应用的调整。');
    nextRound(doc, { instruction: text || '整集智能粗剪', selectedSeq, state: 'draft', proposal,
      selected: proposal.changes.map(c => c.id), preview: {} });
    commit(project, doc);
  }

  async function propose(input, caller) {
    const project = handle(input.projectId);
    const projectId = project.manifest.projectId;
    const episode = Number(input.episode);
    if (!Number.isSafeInteger(episode) || episode < 1) throw invalid('请指定集数。');
    const text = instructionOf(input);
    if (input.sessionId != null) return locked(input, async () => {
      const doc = load(project, input);
      if (text) {
        if (input.revision != null && input.revision !== doc.revision) throw conflict(oldCard);
        check(project, doc);
        await suggest(project, doc, text, caller, input.shot);
      }
      return { editCard: publicCard(doc, !matches(project, doc)) };
    });
    const head = delivery.chatCutHead(project, episode);
    const data = await delivery.getCutPlan({ projectId, episode, timeline: true });
    if (data.cutPlan?.storyboardRevision && data.cutPlan.storyboardRevision !== data.storyboardRevision)
      throw conflict('已保存的时间轴与当前分镜不同，请先在整集剪辑核对。');
    const doc = { projectId, episode, head, sessionId: randomUUID(), revision: 0, data, history: [], future: [] };
    await suggest(project, doc, text, caller, input.shot);
    return { editCard: publicCard(doc) };
  }

  async function preview(project, doc, side, start, caller) {
    const c = doc.current;
    let entry = c.preview[side];
    if (!entry && start) {
      const plan = side === 'before' ? c.proposal.before : currentPlan(c);
      const result = await delivery.composeEpisode({ projectId: doc.projectId, episode: doc.episode,
        mode: 'trial', wait: 0, cutPlan: plan }, caller);
      entry = c.preview[side] = { renderId: result.render?.id, mediaId: result.media?.id };
    }
    if (!entry) throw invalid('请先生成该版本的预览。');
    if (!entry.mediaId) {
      const r = project.media.getRender(entry.renderId);
      if (!r || !['running', 'done'].includes(r.state)) {
        delete c.preview[side];
        persist(project, doc);
        throw conflict(r?.error?.message || '试剪未完成，请重新生成预览。');
      }
      if (r.state === 'done') entry.mediaId = r.media;
    }
    check(project, doc);
    persist(project, doc);
    return { pending: !entry.mediaId };
  }

  async function action(input, caller) {
    if (caller?.actor !== 'agent:cindy') throw new ProjectError('FORBIDDEN', '仅允许从聊天卡片操作。');
    return locked(input, async () => {
      const project = handle(input.projectId), doc = load(project, input);
      const c = doc.current, verb = input.editAction;
      if (verb === 'refresh') return { editCard: publicCard(doc, !matches(project, doc)) };
      if (input.revision !== doc.revision) throw conflict(oldCard);
      check(project, doc);
      let extra;
      if (verb === 'revise') {
        const text = instructionOf(input);
        if (!text) throw invalid('请填写要调整的内容。');
        await suggest(project, doc, text, caller);
      } else if (verb === 'select') {
        if (c.state !== 'draft' || !Array.isArray(input.selected)) throw conflict('只能在未保存的草稿里勾选修改。');
        model(() => selectChatEdit(c.proposal, input.selected));
        if (JSON.stringify(c.selected) !== JSON.stringify(input.selected)) {
          const next = { ...c, selected: input.selected, preview: c.preview.before ? { before: c.preview.before } : {} };
          nextRound(doc, next);
          commit(project, doc);
        }
      } else if (['preview','poll','play'].includes(verb)) {
        if (!sideKeys.includes(input.side)) throw invalid('请选择修改前或修改后。');
        if (verb === 'play') {
          const mediaId = c.preview[input.side]?.mediaId;
          if (!mediaId) throw conflict('该版本尚未生成，请先试剪。');
          extra = await chatPreviewWindow(project, mediaId, input.at);
          check(project, doc);
        } else extra = await preview(project, doc, input.side, verb === 'preview', caller);
      } else if (verb === 'apply' || verb === 'redo' && c.state === 'undone' && !doc.future.length) {
        if (c.state !== (verb === 'apply' ? 'draft' : 'undone') || !c.selected.length)
          throw conflict('请先勾选要保存的调整。');
        const saved = delivery.saveCutPlan({ projectId: doc.projectId, episode: doc.episode, expectedDigest: doc.head.plan, cutPlan: currentPlan(c) });
        c.restore = doc.data.cutPlan;
        c.state = 'applied';
        doc.data.cutPlan = saved.cutPlan;
        doc.head.plan = saved.planDigest;
        doc.history = []; doc.future = [];
        commit(project, doc);
      } else if (verb === 'undo' && c.state === 'applied') {
        doc.head.plan = delivery.restoreChatCut(project, doc.episode, c.restore, doc.head);
        doc.data.cutPlan = c.restore;
        c.state = 'undone';
        doc.history = []; doc.future = [];
        commit(project, doc);
      } else if (verb === 'undo' || verb === 'redo') {
        const [from, to] = verb === 'undo' ? [doc.history, doc.future] : [doc.future, doc.history];
        if (verb === 'undo' && c.state !== 'draft' || !from.length) throw conflict('当前没有可撤销或重做的操作。');
        to.push(c);
        doc.current = from.pop();
        commit(project, doc);
      } else throw invalid('未知剪辑卡操作。');
      return { editCard: publicCard(doc), ...extra };
    });
  }
  return { propose, action };
}
