// The project status API is also consumed by agents. Localize display fields
// here so that actions, review notes, identifiers and handoff text stay intact.
import { locale, msg } from './i18n.js';
import { planMessage, planTitle, planStepLabel as stageLabel } from './production-labels.js';

const AGENT_RUNNER_TAIL_RE = /\s*(?:逐镜隔离执行：[^。]+?直至需要用户决定。?|多张设定图或场景机位视图优先按[^。]+?主会话。?|在当前对话完成后刷新制作单，继续下一步，直至需要用户决定。?)\s*$/u;

function stripAgentRunnerTail(text) {
  let out = String(text ?? '').trim();
  while (AGENT_RUNNER_TAIL_RE.test(out)) {
    const next = out.replace(AGENT_RUNNER_TAIL_RE, '').trim();
    if (!next || next === out) break;
    out = next;
  }
  return out;
}

function progressMessage(rawText) {
  if (!rawText) return rawText;
  const trimmed = String(rawText).trim();
  if (/^在当前对话完成后刷新制作单，继续下一步，直至需要用户决定。?$/.test(trimmed)) {
    return msg('在当前对话完成后刷新制作单，继续下一步，直至需要用户决定');
  }
  const text = stripAgentRunnerTail(trimmed);
  let match = /^本集已有草稿制作单「(.+)」，需先确认授权与额度后启动。?$/s.exec(text);
  if (match) return msg`本集已有草稿制作单「${planTitle(match[1])}」，需先确认授权与额度后启动。`;
  match = /^继续制作计划「(.+)」，按已确认的范围处理下一步。?$/s.exec(text);
  if (match) return msg`继续制作计划「${planTitle(match[1])}」，按已确认的范围处理下一步。`;
  match = /^制作单「(.+)」已暂停。回复“继续”即可恢复，已完成的镜头会保留。?$/s.exec(text);
  if (match) return msg`制作单「${planTitle(match[1])}」已暂停。回复“继续”即可恢复，已完成的镜头会保留。`;
  match = /^请交给 Agent 编写(.+)。?$/.exec(text);
  if (match) return msg`请交给 Agent 编写${stageLabel(match[1])}。`;
  match = /^(.+)待你审核。打开这一版，满意就采纳，需要调整就退回并写下意见。?$/.exec(text);
  if (match) return msg`${stageLabel(match[1])}待你审核。打开这一版，满意就采纳，需要调整就退回并写下意见。`;
  match = /^(.+)已保存中间稿，下一步由 Agent 复检并送审。?$/.exec(text);
  if (match) return msg`${stageLabel(match[1])}已保存中间稿，下一步由 Agent 复检并送审。`;
  match = /^(.+)已派给 Agent，可在任务列表查看领取和交稿进度。?$/.exec(text);
  if (match) return msg`${stageLabel(match[1])}已派给 Agent，可在任务列表查看领取和交稿进度。`;
  match = /^准备第 (\d+) 镜的(视频|首帧|尾帧)。?/.exec(text);
  if (match) return msg`准备第 ${match[1]} 镜的${msg(match[2])}`;
  match = /^先准备第 (\d+) 镜的白模预演，挂载后再准备出片。?/.exec(text);
  if (match) return msg`先准备第 ${match[1]} 镜的白模预演，挂载后再准备出片`;
  match = /^先核对第 (\d+) 镜的文字检查，通过后继续。?/.exec(text);
  if (match) return msg`先核对第 ${match[1]} 镜的文字检查，通过后继续`;
  match = /^读取第 (\d+) 镜，按原意修订并复检。?/.exec(text);
  if (match) return msg`读取第 ${match[1]} 镜，按原意修订并复检`;
  match = /^在对话里展示第 (\d+) 镜试拍卡，等待用户看片后选择继续或重拍。?/.exec(text);
  if (match) return msg`请看片确认第 ${match[1]} 镜，再继续整集制作`;
  match = /^在对话中请用户(.+)。采纳后再继续制作。?/.exec(text);
  if (match) return msg`等待你确认：${msg(match[1])}`;
  if (/^同一问题已修订两次。/.test(text)) return msg('同一问题已修订两次，等待你确认处理方式');
  match = /^(\d+) 个错误、(\d+) 个待核验问题，待 Agent 复检$/.exec(text);
  if (match) return msg`${match[1]} 个错误、${match[2]} 个待核验问题，待 Agent 复检`;
  match = /^有 (\d+) 条待确认的创作偏好建议$/.exec(text);
  if (match) return msg`有 ${match[1]} 条待确认的创作偏好建议`;
  match = /^有 (\d+) 条独立反馈可整理为创作偏好$/.exec(text);
  if (match) return msg`有 ${match[1]} 条独立反馈可整理为创作偏好`;
  match = /^第 (\d+) 集 · (.+)$/s.exec(text);
  if (match) return msg`第 ${match[1]} 集` + ' · ' + progressMessage(match[2]);
  return planMessage(text);
}

function mediaSummary(b) {
  const text = b.summary;
  if (b.reason === 'sample_review') return msg`第 ${b.seq} 镜试拍已出片，待你确认`;
  if (b.reason === 'ready_to_compose') return msg`第 ${b.episode} 集镜头视频已齐，可合成成片`;
  let match = /^第 (\d+) 集正在合成(.+)（(.+)）$/.exec(text);
  if (match) return msg`第 ${match[1]} 集正在合成${msg(match[2])}（${msg(match[3])}）`;
  match = /^第 (\d+) 集合成停在「(.+)」：(.+)$/s.exec(text);
  if (match) return msg`第 ${match[1]} 集合成停在「${msg(match[2])}」：${match[3]}`;
  // Asset names may contain punctuation or even a status label.
  const asset = b.scope === 'asset' ? '设定「' + b.asset + '」' : null;
  const parts = [];
  let status = text;
  if (asset && text.startsWith(asset)) {
    parts.push(msg`设定「${b.asset}」`);
    status = text.slice(asset.length);
  } else if (b.scope === 'shot' && (match = /^(?:第 (\d+) 集)?第 (\d+) 镜/.exec(text))) {
    if (match[1]) parts.push(msg`第 ${match[1]} 集`);
    parts.push(msg`第 ${match[2]} 镜`);
    status = text.slice(match[0].length);
  } else if (b.scope === 'delivery' && (match = /^第 (\d+) 集成片/.exec(text))) {
    parts.push(msg`第 ${match[1]} 集成片`);
    status = text.slice(match[0].length);
  } else return progressMessage(text);
  const use = /^(首帧|尾帧|配音|定妆照|多视图|声音样本)/.exec(status);
  if (use) {
    parts.push(msg(use[1]));
    status = status.slice(use[0].length);
  }
  match = /^已下单（任务 (.+)），正在核对原单$/.exec(status) ?? /^生成中（任务 (.+)）$/.exec(status);
  if (match) return [...parts, status.startsWith('生成中') ? msg('生成中') : msg('已下单，正在核对原单'), b.jobId ?? (match[1] === '未登记' ? msg('未登记') : match[1])].join(' · ');
  if ((match = /^自主出片次数已用完（(\d+) 次），需你追加授权$/.exec(status))) {
    status = msg`自主出片次数已用完（${match[1]} 次），需你追加授权`;
  } else if ((match = /^等待第 (\d+) 镜尾帧$/.exec(status))) {
    status = msg`等待第 ${match[1]} 镜尾帧`;
  } else if ((match = /^(等待|缺少已采纳的)(定妆照|机位图)「(.+)」$/s.exec(status))) {
    status = match[1] === '等待' ? msg`等待${msg(match[2])}「${match[3]}」` : msg`缺少已采纳的${msg(match[2])}「${match[3]}」`;
  } else if ((match = /^缺少可用视频工具或权限：(.+)$/s.exec(status))) {
    status = msg`缺少可用视频工具或权限：${progressMessage(match[1])}`;
  } else {
    const localized = msg(status);
    if (localized === status && status !== '生成中') return progressMessage(text);
    status = localized;
  }
  return [...parts, status].join(' · ');
}

function blockerSummary(b) {
  if (!b.summary) return b.summary;
  if (b.scope === 'plan') {
    const paused = /^计划「(.+)」已暂停(?:（(.*)）)?$/s.exec(b.summary);
    if (paused) return msg`计划「${planTitle(paused[1])}」已暂停` + (paused[2] ? ' (' + paused[2] + ')' : '');
    const draft = /^计划「(.+)」还是草稿，待你确认额度后开始$/s.exec(b.summary);
    if (draft) return msg`计划「${planTitle(draft[1])}」还是草稿，待你确认额度后开始`;
    const runner = /^计划「(.+)」后台续跑受阻，待当前会话接管：(.+)$/s.exec(b.summary);
    if (runner) return msg`计划「${planTitle(runner[1])}」后台续跑受阻，待当前会话接管：${runner[2]}`;
  }
  if (b.scope === 'content' && b.title) {
    const label = stageLabel(b.title);
    switch (b.reason) {
      case 'storyboard_errors': return msg`${label}有待修正错误，需 Agent 返修`;
      case 'waiting_author': return msg`${label}待你审核`;
      case 'draft_content': return msg`${label}已保存中间稿，待复检送审`;
      case 'waiting_task': return msg`${label}已派给 Agent，等待交稿`;
      case 'rejected': return msg`${label}上一稿已退回，待按意见重写`;
    }
  }
  if (['asset', 'shot', 'delivery'].includes(b.scope)) return mediaSummary(b);
  return progressMessage(b.summary);
}

// Match complete server-generated summaries in order. Splitting on punctuation
// would break titles that contain the separator and duplicate the next card.
function headline(plan, blockers, next) {
  if (!plan.summary) return plan.summary;
  if (plan.summary === plan.next?.message) return next.message;
  const parts = [];
  let rest = plan.summary;
  for (const [i, blocker] of (plan.blockers ?? []).entries()) {
    if (!blocker.summary || !rest.startsWith(blocker.summary)) continue;
    const tail = rest.slice(blocker.summary.length);
    if (tail && !tail.startsWith('；') && !/^（另有 \d+ 项）$/.test(tail)) continue;
    parts.push(blockers[i].summary);
    rest = tail.replace(/^；/, '');
    if (!rest) return parts.join(' · ');
    const more = /^（另有 (\d+) 项）$/.exec(rest);
    if (more) return parts.join(' · ') + ' ' + msg`（另有 ${more[1]} 项）`;
  }
  return progressMessage(plan.summary);
}

function nextMessage(next) {
  const { message, episode, missingAssets, missingShots, guidance } = next;
  if (next.action === 'propose_plan' && missingShots?.length) {
    const shots = missingShots.join(', ');
    const reopen = /上一张制作单「(.+)」已取消，可重开为草稿/s.exec(message);
    return reopen
      ? msg`第 ${episode} 集仍缺镜头视频（${shots}）。可将「${planTitle(reopen[1])}」重开为草稿，保留原范围和已用额度。`
      : msg`第 ${episode} 集仍缺镜头视频（${shots}）。可起草制作单并沿用已采纳的镜头，启动前需你确认。`;
  }
  if (next.action === 'cast' && missingAssets?.length) {
    const names = missingAssets.map(a => (a.use === 'portrait' ? msg('定妆照') : msg('机位图')) + ' · ' + a.name).join(', ');
    const status = guidance?.owner === 'user'
      ? (guidance.button ? msg`请上传以下素材：${names}` : msg`请在开拍前确认定妆照：${names}`)
      : guidance?.args?.scope === 'asset' ? msg`正在准备的素材：${names}` : msg`开拍前请准备以下素材：${names}`;
    return msg`第 ${episode} 集` + ' · ' + status;
  }
  return progressMessage(message);
}

function nextLabel(next, step) {
  if (!next.label) return next.label;
  if (step && next.label === '查看' + step.label) return msg`查看${stageLabel(step.label)}`;
  const shot = /^查看第 (\d+) 镜$/.exec(next.label);
  return shot ? msg`查看${msg`第 ${shot[1]} 镜`}` : msg(next.label);
}

export function localizedNextMessage(next) {
  if (!next?.message) return '';
  if (locale === 'zh-CN') return stripAgentRunnerTail(next.message);
  return nextMessage(next);
}

export function localizedProgress(plan) {
  if (!plan || locale === 'zh-CN') return plan;
  const blockers = plan.blockers?.map(b => ({ ...b, summary: blockerSummary(b),
    detail: b.reason === 'rejected' ? b.detail : progressMessage(b.detail) }));
  const step = plan.steps?.find(s => s.key === plan.next?.key);
  const next = plan.next && { ...plan.next, label: nextLabel(plan.next, step), message: nextMessage(plan.next) };
  return { ...plan, blockers, next, summary: headline(plan, blockers, next),
    steps: plan.steps?.map(s => ({ ...s, label: stageLabel(s.label), detail: s.detail && msg(s.detail), dependsOn: s.dependsOn?.map(stageLabel) })),
    missing: plan.missing?.map(m => ({ ...m, message: m.message && msg(m.message) })) };
}
