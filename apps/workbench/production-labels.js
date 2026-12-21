import { locale, msg } from './i18n.js';

// Old plans store the generated title, not a translation key. Only recognize
// complete titles emitted by proposePlan, leaving author-written names alone.
export function planTitle(title) {
  if (!title || locale === 'zh-CN') return title;
  if (title === '补齐文字素材') return msg('补齐文字素材');
  let m;
  if ((m = /^第 (\d+) 集漫剧制作$/.exec(title))) return msg`第 ${m[1]} 集漫剧制作`;
  if ((m = /^第 (\d+) 集导演托管$/.exec(title))) return msg`第 ${m[1]} 集导演托管`;
  if ((m = /^第 (\d+) 集托管出片$/.exec(title))) return msg`第 ${m[1]} 集托管出片`;
  if ((m = /^重写第 (\d+) 集剧本与分镜$/.exec(title))) return msg`重写第 ${m[1]} 集剧本与分镜`;
  if ((m = /^第 (\d+) 集第 (\d+)–(\d+) 镜逐镜出片$/.exec(title))) return msg`第 ${m[1]} 集第 ${m[2]}–${m[3]} 镜逐镜出片`;
  return title;
}

export function planStepLabel(label) {
  if (!label || locale === 'zh-CN') return label;
  let m;
  if ((m = /^第 (\d+) 镜$/.exec(label))) return msg`第 ${m[1]} 镜`;
  if ((m = /^第 (\d+) 集剧本$/.exec(label))) return msg`第 ${m[1]} 集剧本`;
  if ((m = /^第 (\d+) 集分镜$/.exec(label))) return msg`第 ${m[1]} 集分镜`;
  return msg(label);
}

export function planMessage(text) {
  if (!text || locale === 'zh-CN') return text;
  let m;
  if ((m = /^自动重试中（第 (\d+)\/(\d+) 次）$/.exec(text))) return msg`自动重试中（第 ${m[1]}/${m[2]} 次）`;
  if ((m = /^文字素材已齐并自动启动「(.+)」$/.exec(text))) return msg`文字素材已齐并自动启动「${planTitle(m[1])}」`;
  if ((m = /^(.+)；已自动接续启动「(.+)」$/.exec(text))) return msg`${planMessage(m[1])}；已自动接续启动「${planTitle(m[2])}」`;
  if ((m = /^(.+) 已就绪，等待派发或领取$/.exec(text))) return msg`${planStepLabel(m[1])} 已就绪，等待派发或领取`;
  if ((m = /^(.+) 已交稿，等你审核$/.exec(text))) return msg`${m[1].split('、').map(planStepLabel).join(locale === 'en' || locale === 'ko' ? ', ' : '、')} 已交稿，等你审核`;
  if ((m = /^(.+)：等待领取$/.exec(text))) return msg`${planStepLabel(m[1])}：等待领取`;
  if ((m = /^请看片确认第 (\d+) 镜，再继续整集制作$/.exec(text))) return msg`请看片确认第 ${m[1]} 镜，再继续整集制作`;
  if ((m = /^第 (\d+) 镜 · 开拍前须先通过文字关核对$/.exec(text))) return msg`第 ${m[1]} 镜 · 开拍前须先通过文字关核对`;
  if ((m = /^整集已通过审片与盲看，成片在交付页（含 (\d+) 镜超限择优兜底，请抽检）$/.exec(text))) return msg`整集已通过审片与盲看，成片在交付页（含 ${m[1]} 镜超限择优兜底，请抽检）`;
  if ((m = /^成片第 (\d+) 版已送审，等你看片后采纳或退回$/.exec(text))) return msg`成片第 ${m[1]} 版已送审，等你看片后采纳或退回`;
  if ((m = /^Agent 未能核对：(.+)$/.exec(text))) return msg`Agent 未能核对：${m[1].split('、').map(x => msg(x)).join(locale === 'en' || locale === 'ko' ? ', ' : '、')}`;
  if ((m = /^首拍额度已用完（(\d+)\/(\d+)）$/.exec(text))) return msg`首拍额度已用完（${m[1]}/${m[2]}）`;
  if ((m = /^第 (\d+) 镜要重拍，但重拍额度已用完（(\d+)\/(\d+)）$/.exec(text))) return msg`第 ${m[1]} 镜要重拍，但重拍额度已用完（${m[2]}/${m[3]}）`;
  if ((m = /^第 (\d+) 镜已自主出片 (\d+) 次，需要你为这一镜追加授权$/.exec(text))) return msg`第 ${m[1]} 镜已自主出片 ${m[2]} 次，需要你为这一镜追加授权`;
  if ((m = /^在第 (\d+) 镜的素材面板点“追加”，或在主管计划里为这一镜追加$/.exec(text))) return msg`在第 ${m[1]} 镜的素材面板点“追加”，或在主管计划里为这一镜追加`;
  if ((m = /^第 (\d+) 集调用次数已达单集预算上限（(\d+)\/(\d+)）$/.exec(text))) return msg`第 ${m[1]} 集调用次数已达单集预算上限（${m[2]}/${m[3]}）`;
  if ((m = /^整剧生成调用已达总预算上限（(\d+)\/(\d+)）$/.exec(text))) return msg`整剧生成调用已达总预算上限（${m[1]}/${m[2]}）`;
  if ((m = /^第 (\d+) 镜有一次出片结果未知（任务 (.+)），计划停在这里$/.exec(text))) return msg`第 ${m[1]} 镜有一次出片结果未知（任务 ${m[2] === '未登记编号' ? msg(m[2]) : m[2]}），计划停在这里`;
  if ((m = /^手动逐镜模式：第 (\d+) 镜已通过审片，等你确认采纳后再继续下一镜$/.exec(text))) return msg`手动逐镜模式：第 ${m[1]} 镜已通过审片，等你确认采纳后再继续下一镜`;
  if ((m = /^第 (\d+) 镜这一版审片未过但已送审，等你定夺：采纳就用它，退回再重拍$/.exec(text))) return msg`第 ${m[1]} 镜这一版审片未过但已送审，等你定夺：采纳就用它，退回再重拍`;
  if ((m = /^第 (\d+) 镜(首帧|尾帧)?(.+)$/.exec(text))) {
    const [, seq, frame, task] = m;
    const subject = [msg`第 ${seq} 镜`, frame && msg(frame)].filter(Boolean);
    const versions = /^有 (\d+) 版待你审核$/.exec(task);
    const online = /^(待审片|等待出片|等待生成首帧|等待生成尾帧)（(.+) 在线）$/.exec(task);
    const offline = /^(待审片|等待出片|等待生成首帧|等待生成尾帧|等待前置准备)，没有在线的宿主 Agent(，计划已保存)?$/.exec(task);
    if (versions) subject.push(msg`有 ${versions[1]} 版待你审核`);
    else if (online) subject.push(msg(online[1]), msg`${online[2]} 在线`);
    else if (offline) subject.push(msg(offline[1]), msg('没有在线的宿主 Agent'), ...(offline[2] ? [msg('计划已保存')] : []));
    else if (['生成中', '预留未提交（超时）', '需要返修或补充审片证据', '需要提供配音或修订本机配音', '等待上一镜的尾帧'].includes(task)) subject.push(msg(task));
    else return msg(text);
    return subject.join(' · ');
  }
  return msg(text);
}

// The delivery API returns the agent's tool instructions as its waiting status.
// Present the action to the viewer. Never substitute it for a real error or a
// decision, and keep the original instruction intact for the agent.
function actionSummary(next) {
  const actions = {
    compose: next.failedShot ? msg`上次合成停在第 ${next.failedShot} 镜，请先核对该镜的视频与配音。` : msg('镜头已齐，可以合成成片了。可在成片页查看渲染进度。'),
    animatic: msg('下一步是生成动态故事板预演。'),
    storyboard: msg('下一步是核对分镜与对白时长。'),
    audience_cut: msg('下一步是根据盲看意见生成试剪版。'),
    audience_compare: msg('下一步是盲看对比原版和试剪版。'),
    audience_review: msg('交付前还需完成匿名观众盲看。'),
    review: msg('等待核对画面和声音。'),
    voice: msg('等待生成本机配音。'),
    generate: msg('等待生成镜头素材。'),
    local_motion: msg('等待在本机生成运镜。'),
    prepare_reference: msg('请先准备镜头参考素材。'),
    reconcile: msg('请先核对原订单，避免重复下单。')
  };
  if (!Object.hasOwn(actions, next.action)) return null;
  return [next.seq ? msg`第 ${next.seq} 镜` : '', actions[next.action],
    next.manualMode ? msg('手动模式下，采纳当前镜头后才会继续。') : ''].filter(Boolean).join(' · ');
}

export function planStatus({ status, next }) {
  const { message, kind, nextStep } = status;
  const instruction = kind === 'waiting_claim' && next?.instruction &&
    (message === next.instruction || message === `第 ${next.seq} 镜 · ${next.instruction}`);
  const display = (instruction && actionSummary(next)) || planMessage(message);
  if (locale === 'zh-CN') return display.replace(/。$/, '') + (nextStep ? '。' + nextStep : '');
  return [display, planMessage(nextStep)].filter(Boolean).join(' · ');
}
