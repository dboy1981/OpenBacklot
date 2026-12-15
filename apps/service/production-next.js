// Read project state without importing files, reserving generation or starting a render.
// One next step per project, in this order: an order already placed, a candidate waiting on this shot,
// the shots still missing (as one plan, not shot by shot), then the episode's delivery.
import { currentVideo, shotStateOf, deliveryStateOf, openOrders } from './production-state.js';
import { receiptGuidance } from './tool-guidance.js';

const hasOrder = shot => openOrders(shot).length > 0;

// The cancelled per-shot plan of this episode that can be picked up again: only when nothing newer replaced it.
export function reopenablePlan(endedPlans, episode) {
  const latest = (endedPlans ?? []).find(p => ['shots', 'delivery'].includes(p.template) && p.spec?.episode === episode);
  return latest?.state === 'cancelled' ? latest : null;
}

// What to do when an episode still lacks shots and no plan is open for it: one plan and one confirmation
// for everything that remains, instead of asking before every shot.
export function missingShotsGuidance(projectId, episode, missing, endedPlans) {
  const seqs = missing.map(s => s.seq).filter(n => n != null);
  const range = seqs.length > 6 ? `第 ${seqs[0]}–${seqs.at(-1)} 镜等 ${seqs.length} 镜` : `第 ${seqs.join('、')} 镜`;
  const reopen = reopenablePlan(endedPlans, episode);
  const tail = '已采纳镜头可沿用。整集托管须由用户通过 confirm_plan 确认，已授权范围内无需逐镜确认。';
  if (reopen) {
    return { owner: 'agent', tool: 'production_plan', args: { projectId, action: 'reopen', planId: reopen.id },
      message: `还缺${range}的视频，且没有运行中的制作单。上一张制作单「${reopen.title}」已取消，可重开为草稿（保留原范围和已用额度）；${tail}` };
  }
  return { owner: 'agent', tool: 'production_plan', args: { projectId, action: 'propose', template: 'delivery', episode },
    message: `还缺${range}的视频，且没有运行中的制作单。可为本集起草整集托管制作单；${tail}` };
}

export function productionNext(projectId, steps, media, delivery, caller, { endedPlans = [], present = receiptGuidance } = {}) {
  let last;
  for (const { episode } of steps.filter(s => s.kind === 'storyboard' && s.status === 'done')) {
    const args = { projectId, episode };
    const cut = delivery.getDelivery(args);
    const status = deliveryStateOf(cut);
    const href = '#/p/' + projectId;
    const step = (kind, label, tab, guidance, extra = {}) => ({
      key: kind + '-' + episode, kind, episode, label, action: status.kind === 'delivered' ? 'done' : 'continue',
      message: '第 ' + episode + ' 集 · ' + (guidance?.message || label), href: href + '/' + tab, guidance, ...extra
    });
    const deliveryStep = present?.('compose_episode', { ...args, action: 'status' }, cut);
    if (status.kind === 'delivered') {
      last = step('delivery', '查看成片', 'final/' + episode, deliveryStep);
      continue;
    }
    if (status.kind === 'rendering') return step('delivery', '查看本集交付', 'final/' + episode, deliveryStep);
    const listing = media.getEpisodeMedia(args, false);
    const missing = listing.shots.filter(s => !currentVideo(s));
    if (missing.length) {
      const shotInfo = shot => {
        const target = { ...args, shot: shot.id };
        const view = media.getShotMedia(target, caller, false);
        const raw = present?.('get_media', { ...target, scope: 'shot' }, view);
        // The detailed preparation (including the prompt) is available at the scoped tool only.
        const { owner, message, tool, args: nextArgs, options, button, generationId, jobId, existingOrders, decisionCall } = raw ?? {};
        return { state:shotStateOf(view), guidance:{ owner, message, tool, args: nextArgs, options, button, generationId, jobId, existingOrders, decisionCall } };
      };
      const shotView = (shot, guidance) => step('shot', '查看第 ' + shot.seq + ' 镜', 'board/' + episode, guidance, { shot: shot.id, ...(hasOrder(shot) && {hasOpenOrder:true}) });
      const first = missing.find(hasOrder) ?? missing[0];
      const {state,guidance} = shotInfo(first);
      if (hasOrder(first) || state.kind !== 'missing') return shotView(first,guidance);
      const planGuidance = missingShotsGuidance(projectId, episode, missing, endedPlans);
      return { ...step('production_plan', reopenablePlan(endedPlans,episode) ? '重开制作单' : '起草制作单', 'plan', planGuidance,
        { shot: first.id, missingShots: missing.map(s => s.seq) }), key: 'plan-' + episode, action: 'propose_plan', href: href + '/plan' };
    }
    if (status.kind !== 'unrendered') return step('delivery', '查看本集交付', 'final/' + episode, deliveryStep);
    return step('delivery', '合成本集成片', 'final/' + episode, {
      owner: 'agent', tool: 'compose_episode', args: { projectId, episode, mode: 'final' },
      message: '镜头视频已齐。可在本机试剪或合成，合成不占生成额度。'
    });
  }
  return last;
}
