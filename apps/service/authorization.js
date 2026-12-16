// What the Agent may do without asking again, reconstructed from the project on every read.
// A checkpoint says where the work stopped; this says what a session picking it up is allowed to do.
import { reopenablePlan } from './production-next.js';

const PER_SHOT = ['shots', 'delivery'];
const FREE = ['查回已下单的任务', '本机审片', '本机合成', '改稿与自检'];

function planLine(view) {
  const { plan, used, runner } = view;
  const perShot = PER_SHOT.includes(plan.template);
  return {
    id: plan.id, title: plan.title, template: plan.template, state: plan.state, episode: plan.spec?.episode ?? null,
    ...(plan.reason && { reason: plan.reason }),
    ...(perShot && used && typeof used === 'object'
      ? { used: { initial: used.initial ?? 0, maxInitial: used.maxInitial ?? plan.spec?.maxInitial ?? null, retakes: used.retakes ?? 0, maxRetakes: used.maxRetakes ?? plan.spec?.maxRetakes ?? null } }
      : { used: { calls: typeof used === 'number' ? used : null, maxCalls: plan.maxCalls ?? null } }),
    ...(runner?.enabled && { runner: runner.error ? 'takeover' : 'auto' })
  };
}

export function authorizationBrief(project, openViews = [], endedPlans = [], next = null) {
  const view = openViews.find(v => v.plan.state === 'running') ?? openViews.find(v => v.plan.state === 'paused') ?? openViews.find(v => v.plan.state === 'draft') ?? null;
  const automation = project.automationOptions?.() ?? {};
  const shotChances = project.policy?.('retryPolicy')?.shotChances ?? null;
  const base = { automation: { autoAdvance: Boolean(automation.autoAdvance), autoAdopt: Boolean(automation.autoAdopt) }, ...(shotChances != null && { shotChances }), free: FREE };
  if (view) {
    const plan = planLine(view);
    const u = plan.used;
    const quota = u.maxInitial != null ? `首拍 ${u.initial}/${u.maxInitial}、重拍 ${u.retakes}/${u.maxRetakes}` : (u.maxCalls != null ? `任务 ${u.calls ?? 0}/${u.maxCalls}` : '');
    const summary = plan.state === 'running'
      ? `制作单「${plan.title}」运行中${quota ? `（${quota}）` : ''}：在它的范围和额度内连续出片、审片、合成，不需要逐镜确认；超出额度或要换模型时再问。` +
        (plan.runner === 'takeover' ? '后台续跑已受阻，由当前会话直接接手。' : plan.runner === 'auto' ? '后台自动续跑在执行，先核对它的进度。' : '')
      : plan.state === 'paused'
        ? `制作单「${plan.title}」已暂停${plan.reason ? `（${plan.reason}）` : ''}：恢复需要用户确认一次，确认前不要新下单。`
        : `制作单「${plan.title}」还是草稿：请向用户确认范围与授权后即可连续执行，确认前不要新下单。`;
    return { ...base, mode: plan.state === 'running' ? 'plan' : plan.state, plan, goal: plan.title, summary };
  }
  const episode = next?.episode ?? null;
  const reopen = episode != null ? reopenablePlan(endedPlans, episode) : null;
  const missing = next?.missingShots ?? null;
  return {
    ...base, mode: 'none',
    ...(reopen && { reopenable: { id: reopen.id, title: reopen.title } }),
    ...(episode != null && { goal: missing?.length ? `第 ${episode} 集：补齐第 ${missing.join('、')} 镜后合成成片` : `第 ${episode} 集：${next.label ?? '继续制作'}` }),
    summary: '没有运行中的制作单：新的付费生成需要用户确认一次' +
      (reopen ? `（重开已取消的「${reopen.title}」即可覆盖剩余镜头）` : '（起草整集托管制作单即可覆盖剩余镜头）') +
      `；${FREE.join('、')}不需要确认。`
  };
}

// The sentence a result card hands to the Agent after the user decides. It follows the episode's state
// at that moment, so an accepted shot leads back into the plan instead of a per-shot question.
export function cardHandoff({ episode, openViews = [], endedPlans = [], missing = [], ordered = null }) {
  const mine = openViews.filter(v => PER_SHOT.includes(v.plan.template) && v.plan.spec?.episode === episode);
  const view = mine.find(v => v.plan.state === 'running') ?? mine.find(v => v.plan.state === 'paused') ?? mine.find(v => v.plan.state === 'draft') ?? null;
  if (view) {
    const title = view.plan.title;
    if (view.plan.state === 'draft') return { text: `本集制作单「${title}」还是草稿：请向我确认一次范围与授权，确认后按制作单连续执行。`, runner: false, planId: view.plan.id };
    if (view.plan.state === 'paused') return { text: `本集制作单「${title}」已暂停：请说明暂停原因并向我确认是否恢复。`, runner: false, planId: view.plan.id };
    if (view.runner?.enabled && view.runner.error) return { text: `制作单「${title}」的后台续跑已受阻：请直接在当前对话接手，按制作单继续下一步，授权范围内不必逐镜询问。`, runner: false, planId: view.plan.id };
    if (view.runner?.enabled) return { text: `制作单「${title}」由后台自动续跑：请核对它是否在正常推进并报告进度。`, runner: true, planId: view.plan.id };
    return { text: `请按制作单「${title}」继续下一步；授权范围内连续推进，不必逐镜询问。`, runner: false, planId: view.plan.id };
  }
  if (ordered) return { text: `第 ${ordered.seq} 镜已经下单：请先查回原任务并交回，不要重复下单；之后按作品进度继续。`, runner: false };
  if (missing.length) {
    const seqs = missing.map(s => s.seq);
    const range = seqs.length > 6 ? `第 ${seqs[0]}–${seqs.at(-1)} 镜等 ${seqs.length} 镜` : `第 ${seqs.join('、')} 镜`;
    const reopen = reopenablePlan(endedPlans, episode);
    return { text: (reopen ? `请重开上次取消的制作单「${reopen.title}」` : '请为本集起草整集托管制作单') +
      `，覆盖还缺的${range}，并向我确认一次；我确认后连续拍完并合成，不要逐镜询问。`, runner: false };
  }
  return { text: '本集镜头已齐：请直接在本机合成成片并审片，通过后送审。', runner: false };
}
