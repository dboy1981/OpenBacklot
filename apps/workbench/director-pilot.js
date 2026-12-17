import { msg } from './i18n.js';
import { S, h, api, act, formDialog, confirmDialog, toast } from './dom.js';

export async function newPilot() {
  const pid = S.project.projectId;
  const episodes = S.project.episodeNumbers?.length ? S.project.episodeNumbers : [1];
  const form = await formDialog(msg('导演托管 · 整集制作'), [
    { name: 'episode', label: msg('选择有定稿剧本或分镜的集数'), type: 'select', options: episodes.map(n => [String(n), msg`第 ${n} 集`]) },
    { name: 'voiceMode', label: msg('对白音轨'), type: 'select', options: [['original', msg('已有配音或原声')], ['local', msg('缺配音时用本机语音补齐')]] },
    { name: 'autoAdvance', label: msg('中间环节'), type: 'select', options: [['off', msg('逐步确认')], ['on', msg('规则通过后自动推进')]] },
    { type: 'static', text: msg('先存草稿，确认额度才开始。按分镜预演后拍摄，逐镜复核，首尾黑帧或冻帧优先本地修剪。沿用已保存的整集剪辑，未保存过则自动粗剪和混音。') },
    { type: 'static', text: msg('沿用作品的授权、试拍和审批设置。开启一键成片的作品可自动通过预演，其他作品需你看片确认后才拍新视频。') }
  ], msg('创建草稿'));
  if (!form || S.project.projectId !== pid) return;
  await api('/projects/' + pid + '/plans', { method: 'POST', body: {
    template: 'delivery', directorPilot: true, episode: Number(form.episode), autoAdvance: form.autoAdvance === 'on', voiceMode: form.voiceMode
  } });
  toast(msg('已保存导演托管草稿，尚未启动'));
  S.render?.({ quiet: true });
}

export function pilotPanel(view, pid) {
  const { plan, pilot, status, next, steps } = view;
  if (!plan.spec.directorPilot) return null;
  const base = '/projects/' + pid;
  const episode = plan.spec.episode;
  const active = plan.state === 'running';
  const videoId = status?.reason === 'animatic_review' ? status.mediaId : plan.spec.deliveryId;
  const action = typeof next === 'object' ? next?.action : null;
  const done = plan.state === 'completed';
  const stages = [msg('分镜'), msg('预演'), msg('拍摄'), msg('审片返修'), msg('剪辑混音'), msg('交付')];
  const current = done ? 5 : !pilot ? 0
    : action === 'animatic' || ['animatic_review', 'animatic_rejected'].includes(status?.reason) || status?.renderId && !pilot.previewAccepted && pilot.ready !== pilot.total ? 1
    : action === 'review' && !next.shot || status?.reason === 'review' && !status.seq ? 5
    : action === 'compose' || pilot.ready === pilot.total ? 4
    : ['review','repair'].includes(action) || status?.reason === 'manual_step_confirm' ? 3
    : !pilot.previewAccepted && !action ? 1 : 2;
  const currentLabel = done ? msg('已交付') : !active ? ({ draft: msg('草稿'), paused: msg('已暂停'), cancelled: msg('已取消') })[plan.state] : stages[current];
  const decide = verdict => h('button', { class: verdict === 'approve' ? 'primary small' : 'small', text: verdict === 'approve' ? msg('通过预演，继续制作') : msg('退回预演'),
    onclick: e => act(e.currentTarget, async () => {
      const pass = verdict === 'approve';
      if (!await confirmDialog(pass ? msg('确认本版预演') : msg('退回本版预演'), pass ? msg('继续后可按已确认额度拍摄本集视频。') : msg('退回后请调整分镜再重新预演。'), pass ? msg('确认继续') : msg('确认退回'))) return;
      const latest = await api(base + '/plans/' + plan.id);
      if (latest.plan.state !== 'running' || latest.status?.reason !== 'animatic_review' || latest.status.mediaId !== videoId) throw Error(msg('制作单已变化，请刷新后核对。'));
      await api(base + '/media/' + videoId + '/decide', { method: 'POST', body: { verdict } });
      S.render?.({ quiet: true });
    }) });
  const cues = steps.filter(s => s.directorCue);
  return h('section', { class: 'ob-pilot stack' },
    h('div', { class: 'row between' }, h('b', { text: msg('导演托管 · ') + currentLabel }),
      h('span', { class: 'small muted', text: pilot ? msg('可剪辑 ') + pilot.ready + ' / ' + pilot.total + msg(' 镜') : msg('等待可用分镜') })),
    h('ol', { class: 'ob-pilot-phases', 'aria-label': msg('制作环节') },
      stages.map((name, n) => h('li', { class: current === n && (active || done) ? 'current' : '', 'aria-current': current === n && (active || done) ? 'step' : null, text: name }))),
    h('span', { class: 'muted small', text: msg('保留已有剪辑。未保存过方案时，合成会自动粗剪和混音。暂停后可手工调整，再从当前进度继续。') }),
    cues.length ? h('details', {}, h('summary', { text: msg('查看待拍镜头的走位和机位') }),
      cues.map(s => h('p', { class: 'small', text: msg`第 ${s.seq} 镜 · ` + [s.directorCue.summary, ...s.directorCue.notes].join(' · ') }))) : null,
    videoId ? h('video', { controls: true, playsInline: true, preload: 'metadata', class: 'result-media', src: '/api' + base + '/media/' + videoId + '/file' }) : null,
    h('div', { class: 'row' },
      active && (action === 'animatic' && !view.runner?.enabled || status?.reason === 'animatic_rejected') && S.me?.canApprove ? h('button', { class: 'small primary', text: status?.reason === 'animatic_rejected' ? msg('重新合成预演') : msg('本机合成预演'),
        onclick: e => act(e.currentTarget, async () => {
          const force = status?.reason === 'animatic_rejected';
          const res = await api(base + '/delivery/' + episode, { method: 'POST', body: { mode: 'preview', animatic: true, planId: plan.id, wait: 30, force } });
          toast(res.media?.state === 'rejected' ? msg('输出与已退回版本相同，请先修改分镜或参考画面。') : res.message || msg('已开始合成预演'));
          S.render?.({ quiet: true });
        }) }) : null,
      active && status?.reason === 'animatic_review' && S.me?.canApprove ? [decide('approve'), decide('reject')] : null,
      (pilot?.ready > 0 && !active && !['draft','cancelled'].includes(plan.state)) ? h('button', { class: 'small', text: msg('打开整集剪辑'),
        onclick: e => act(e.currentTarget, async () => {
          const { openEpisodeTimeline } = await import('./episode-timeline.js');
          await openEpisodeTimeline({ projectId: pid, episode });
        }) }) : null));
}
