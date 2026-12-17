import { msg } from './i18n.js';
// 制作现场：制作单顶部的一块。一眼看到本集走到哪、哪几镜在做、哪几镜等你、哪几镜出了状况。
// 数据是服务端整理好的快照；这里只负责摆出来。不自动滚动、不抢焦点，事件来了由页面整体静默重绘。
import { h, when } from './dom.js';

const USE = { first_frame: msg('首帧'), last_frame: msg('尾帧'), video: msg('视频'), voice: msg('配音'), preview: msg('预览'), final: msg('成片') };
const STATE = { accepted: msg('已采纳'), candidate: msg('候选'), rejected: msg('已退回'), superseded: msg('已换下') };
const fileOf = (pid, id) => `/api/projects/${pid}/media/${id}/file`;
// 视频取半秒处的一帧当缩略图：只有已经入库的版本才有图，生成中的只有占位。
const frameOf = (pid, id) => `/api/projects/${pid}/media/${id}/frames/0.5`;

function shotTile(pid, shot, open) {
  const picture = shot.thumb
    ? h('img', { src: shot.thumb.kind === 'image' ? fileOf(pid, shot.thumb.mediaId) : frameOf(pid, shot.thumb.mediaId), alt: msg`第 ${shot.seq} 镜第 ${shot.thumb.version} 版`, loading: 'lazy' })
    : h('span', { class: 'floor-empty', text: shot.placeholder ? msg('生成中') : '—' });
  return h('button', { type: 'button', class: `floor-shot is-${shot.bucket}${shot.tone ? ' tone-' + shot.tone : ''}`, title: shot.detail ?? shot.label, 'data-seq': String(shot.seq),
    onclick: () => open(shot) },
    h('span', { class: 'floor-thumb' }, picture, shot.thumb && !shot.thumb.accepted ? h('span', { class: 'floor-flag', text: msg('候选') }) : null),
    h('span', { class: 'floor-seq', text: `${shot.seq}` }),
    h('span', { class: 'floor-label', text: shot.label }));
}

const count = (label, n, tone) => h('span', { class: 'floor-count' + (n && tone ? ' tone-' + tone : '') }, h('b', { text: String(n) }), ' ' + label);

function usageBlock(floor) {
  const u = floor.usage;
  if (!u) return null;
  const o = u.orders, left = u.remaining;
  // 只列有过订单的镜。结果不明的单独一列，不并进“已出片”，也不并进“失败”。
  const rows = floor.shots.filter(s => Object.values(s.orders).some(Boolean));
  const head = [msg`首拍 ${o.first} 次`, msg`重拍 ${o.retakes} 次`, o.inFlight ? msg`在途 ${o.inFlight} 次` : null, o.unknown ? msg`待核对原单 ${o.unknown} 次` : null,
    o.reserved ? msg`已预留未提交 ${o.reserved} 次` : null, o.missingJobId ? msg`缺任务号 ${o.missingJobId} 次` : null].filter(Boolean).join(' · ');
  const todo = left ? [left.reuse ? msg`${left.reuse} 镜可直接用` : null, left.waiting ? msg`${left.waiting} 镜等原单` : null, left.verify ? msg`${left.verify} 镜有候选先看` : null,
    left.retake ? msg`${left.retake} 镜要补拍` : null].filter(Boolean).join('，') : '';
  return h('details', { class: 'floor-usage', 'data-keep': 'floor-usage' },
    h('summary', { class: 'small', text: msg`视频订单：${head}` }),
    todo ? h('p', { class: 'small muted', text: msg`从现在继续：${todo}。还要新下的视频订单：候选都能用时 ${left.newVideoCalls.ifCandidatesWork} 次，都不能用时 ${left.newVideoCalls.ifCandidatesFail} 次。` }) : null,
    h('p', { class: 'small muted', text: u.cost == null ? msg('金额未知：没有可靠报价，这里只数次数。首帧和配音没有计入。') : msg`金额：${u.cost}` }),
    rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'floor-orders' },
      h('thead', {}, h('tr', {}, [msg('镜'), msg('已预留'), msg('已提交'), msg('已出片'), msg('失败'), msg('待核对原单')].map(t => h('th', { text: t })))),
      h('tbody', {}, rows.map(s => h('tr', {}, h('td', { text: msg`第 ${s.seq} 镜` }),
        ...['reserved', 'submitted', 'done', 'failed', 'unknown'].map(k => h('td', { class: s.orders[k] && k === 'unknown' ? 'tone-bad' : '', text: s.orders[k] ? String(s.orders[k]) : '' }))))))) : null);
}

/**
 * floor：服务端 /episodes/:n/floor 的返回。
 * open.shot(shot) 打开这一镜的素材面板；open.delivery(mediaId) 打开成片；open.episode(n) 换一集。
 */
export function floorSection(pid, floor, { episodes = [], open = {} } = {}) {
  if (!floor) return null;
  const c = floor.counts, cut = floor.delivery;
  const openShot = shot => open.shot?.(shot);
  const picker = episodes.length > 1 ? h('select', { class: 'small', 'aria-label': msg('切换集数'), onchange: e => open.episode?.(Number(e.currentTarget.value)) },
    episodes.map(n => h('option', { value: String(n), selected: n === floor.episode, text: msg`第 ${n} 集` }))) : null;
  const blockedBySetup = floor.ask?.target === 'setup';
  const askButton = floor.ask && !blockedBySetup ? h('button', { type: 'button', class: 'small primary', text: floor.ask.target === 'shot' ? msg('打开这一镜') : msg('去看片'),
    onclick: () => floor.ask.target === 'shot' ? openShot({ seq: floor.ask.seq, id: floor.ask.shotId, use: floor.ask.use, mediaId: floor.ask.mediaId }) : open.delivery?.(floor.ask.mediaId) }) : null;
  const notices = [
    ...(floor.setup ?? []).slice(blockedBySetup ? 1 : 0).map(text => ['warn', msg`还不能出片：${text}`]),
    cut?.rendering ? ['info', msg`正在合成${USE[cut.rendering.mode] ?? ''}${cut.rendering.step ? '：' + cut.rendering.step : ''}`] : null,
    cut?.failed ? ['bad', msg`${USE[cut.failed.mode] ?? ''}合成停在“${cut.failed.step}”${cut.failed.message ? '：' + cut.failed.message : ''}`] : null,
    cut?.cutProblems ? ['warn', msg`有 ${cut.cutProblems} 条在原片确认过的动作没有完整进这一版剪辑，改入出点就能救回，不用重拍`] : null,
    floor.unverified ? ['', msg`必须看见的动作里，${[floor.unverified.notMet ? floor.unverified.notMet + msg(' 条记录写明没有') : null, floor.unverified.resultOnly ? floor.unverified.resultOnly + msg(' 条只拍到结果') : null,
      floor.unverified.unknown ? floor.unverified.unknown + msg(' 条还没核实') : null].filter(Boolean).join('，')}`] : null].filter(Boolean);
  return h('section', { class: 'card stack floor', id: 'production-floor' },
    h('div', { class: 'row between' },
      h('div', { class: 'row' }, h('h2', { text: msg`制作现场 · 第 ${floor.episode} 集` }), h('span', { class: 'badge', text: floor.stage.label })),
      picker),
    floor.shots.length ? h('div', { class: 'row floor-counts' },
      count(msg('进行中'), c.active, 'info'), count(msg('待你决定'), c.you, 'warn'), count(msg('制作异常'), c.trouble, 'bad'), count(msg`/ ${c.shots} 镜已采纳`, c.done, '')) : null,
    floor.ask ? h('div', { class: 'floor-ask row between' },
      h('span', {}, h('b', { text: blockedBySetup ? msg('还不能出片：') : msg('需要你决定：') }), floor.ask.text, floor.ask.more ? h('span', { class: 'muted small', text: msg`（另有 ${floor.ask.more} 镜）` }) : null),
      askButton) : null,
    notices.map(([tone, text]) => h('p', { class: 'small floor-notice' + (tone ? ' tone-' + tone : ' muted'), text })),
    floor.shots.length
      ? h('div', { class: 'floor-strip', role: 'list', 'aria-label': msg('本集镜头') }, floor.shots.map(s => shotTile(pid, s, openShot)))
      : h('div', { class: 'empty', text: msg('这一集的分镜还没采纳，采纳后这里会按镜显示进度。') }),
    usageBlock(floor),
    floor.recent?.length ? h('details', { class: 'floor-recent', 'data-keep': 'floor-recent' },
      h('summary', { class: 'small', text: msg`最近产出：${floor.recent[0].output ? USE[floor.recent[0].output] : msg`第 ${floor.recent[0].seq} 镜` + (USE[floor.recent[0].use] ?? '')}第 ${floor.recent[0].version} 版` }),
      h('ul', { class: 'small' }, floor.recent.map(r => h('li', {},
        msg`${r.output ? USE[r.output] : msg`第 ${r.seq} 镜` + (USE[r.use] ?? r.use)} 第 ${r.version} 版 · ${STATE[r.state] ?? r.state} · `, h('span', { class: 'muted', text: when(r.at) }))))) : null);
}
