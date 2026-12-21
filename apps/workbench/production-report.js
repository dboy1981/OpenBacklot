import { planTitle } from './production-labels.js';
import { msg, locale } from './i18n.js';
import { h, api, act, formDialog, PLAN_STATE } from './dom.js';

const show = value => value ?? msg('未知');
const qc = {pass:msg('通过'),fail:msg('未通过'),unknown:msg('未核实')};
const titles = {inputTokens:msg('总输入 Token（含缓存）'),cachedInputTokens:msg('其中缓存输入 Token'),outputTokens:msg('输出 Token'),
  paidAmount:msg('本单实付总额'),requiredInterventions:msg('开拍后，必须由人处理才继续的次数')};

const tokenNumber = new Intl.NumberFormat(locale);
const formatTokens = value => value == null ? msg('未回报') : tokenNumber.format(value);

const stageNames = {script:msg('剧本'),board:msg('分镜'),director:msg('导演'),review:msg('审片'),assets:msg('设定素材'),
  generation:msg('素材生成'),edit:msg('剪辑合成'),feedback:msg('反馈分析'),mixed:msg('跨阶段'),general:msg('其他制作')};
const roleNames = {chat:msg('对话 Agent'), worker:msg('子任务'), reviewer:msg('独立审片')};
function scopeName(g) {
  if (g.workScope === 'assets') return msg('设定素材');
  if (!g.episode) return msg('作品共用或跨集');
  return msg`第 ${g.episode} 集` + (g.shot ? msg(' · 镜头 ') + g.shot : '');
}

function recentTurns(turns) {
  if (!turns.recent?.length) return null;
  const date = new Intl.DateTimeFormat(locale, {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  const status = {completed:'',error:msg('出错'),interrupted:msg('中断')};
  return h('details', {class:'turn-breakdown'},
    h('summary', {text:msg('逐轮明细（最近 ') + turns.recent.length + msg(' 轮）')}),
    h('div', {class:'token-groups'}, turns.recent.map(g => {
      const tags = [date.format(new Date(g.created)),scopeName(g),stageNames[g.stage],roleNames[g.role],g.engine,g.model,status[g.reason]];
      if (g.generations) tags.push(msg('涉及 ') + g.generations + msg(' 笔生成'));
      if (g.reviews) tags.push(msg('涉及 ') + g.reviews + msg(' 次审片'));
      const parts = [[msg('输入'),g.inputTokens],[msg('输出'),g.outputTokens],[msg('缓存读取'),g.cacheReadTokens],[msg('缓存写入'),g.cacheCreationTokens]];
      return h('div', {class:'token-group'},
        h('div', {class:'row between'}, h('span',{class:'small',text:tags.filter(Boolean).join(' · ')}),
          h('b',{class:'token-value',text:g.tokens == null ? msg('本轮无用量数据') : formatTokens(g.tokens) + ' Token'})),
        g.tokens != null && h('div',{class:'small muted',text:parts.filter(([,n])=>n!=null).map(([label,n])=>label+' '+formatTokens(n)).join('　')}));
    })));
}

function cindyTurnChart(turns) {
  const header = h('h3', {text:msg('Cindy 对话与子任务')});
  if (!turns) return h('div', {class:'stack'}, header,
    h('p', {class:'small muted', text:msg('暂无关联轮次。新版插件会在本机 Cindy 调用本作品工具的轮次结束后记录用量，旧对话不会自动补录。')}));
  const {total, groups} = turns;
  function breakdown(label, keyOf) {
    const rows = new Map();
    for (const g of groups) {
      const key = keyOf(g);
      const row = rows.get(key) ?? {tokens:null, reported:0, turns:0};
      if (g.tokens != null) row.tokens = (row.tokens ?? 0) + g.tokens;
      row.reported += g.reported;
      row.turns += g.turns;
      rows.set(key, row);
    }
    const sorted = [...rows].sort((a,b) => (b[1].tokens ?? -1) - (a[1].tokens ?? -1));
    const max = Math.max(1, sorted[0]?.[1].tokens ?? 0);
    return h('details', {class:'turn-breakdown'}, h('summary', {text:label}),
      h('div', {class:'token-groups'}, sorted.map(([name,row]) =>
        h('div', {class:'turn-line'}, h('span', {text:name}),
          row.tokens == null ? null : h('progress', {class:'token-track agent', max, value:row.tokens, 'aria-label':name}),
          h('span', {class:'small muted', text:row.reported + '/' + row.turns + msg(' 轮')}),
          h('b', {class:'token-value', text:formatTokens(row.tokens)})))));
  }
  const metrics = [[msg('Agent 已记录（含缓存）'),'tokens'],[msg('输入（不含缓存）'),'inputTokens'],[msg('输出'),'outputTokens'],
    [msg('缓存读取'),'cacheReadTokens'],[msg('缓存写入'),'cacheCreationTokens']];
  const unassigned = groups.filter(g => !g.episode && g.workScope !== 'assets' && g.tokens != null);
  return h('div', {class:'stack'}, h('div', {class:'row between'}, header,
      h('span', {class:'small muted', text:total.reported + '/' + total.turns + msg(' 轮有用量')})),
    h('div', {class:'token-summary'}, metrics.filter(([,key]) => key === 'tokens' || total[key] != null).map(([label,key],i) =>
      h('div', {}, h('span', {class:'small muted', text:label}), h(i ? 'b' : 'strong', {text:formatTokens(total[key])})))),
    h('p', {class:'small muted', text:msg('只统计引擎提供的字段，包含同轮其他操作。') +
      (unassigned.length ? msg('其中 ') + formatTokens(unassigned.reduce((sum,g)=>sum+g.tokens,0)) + msg(' Token 只能归到作品，未分摊到各集或镜头。') : '') +
      (total.interrupted || total.errors ? msg('中断 ') + total.interrupted + msg(' 轮，出错 ') + total.errors + msg(' 轮，已回报部分计入。') : '')}),
    recentTurns(turns),
    breakdown(msg('按制作阶段'), g => stageNames[g.stage]),
    breakdown(msg('按集与镜头'), scopeName),
    breakdown(msg('按任务与模型'), g => [roleNames[g.role],g.engine,g.model].filter(Boolean).join(' · ')));
}

// One row per scope. A receipt is evidence about an individual operation,
// while a turn can include many operations. Display both without adding them.
function productionUsage(pid, usage) {
  const {total,groups,turns} = usage;
  if (!groups.length) return null;
  const rows = new Map(groups.map(g => [g.key,{...g}]));
  for (const g of turns?.groups ?? []) {
    if (g.tokens == null) continue;
    const key = g.episode ?? (g.workScope === 'assets' ? 'assets' : 'other');
    const row = rows.get(key) ?? {key,attempts:0,reviews:0,reported:0,reviewsReported:0};
    row.turnTokens = (row.turnTokens ?? 0) + g.tokens;
    rows.set(key,row);
  }
  const labels = [['agent',msg('生成 Agent')],['media',msg('媒体模型')],['review',msg('审片')]];
  const receipts = row => labels.filter(([key]) => row[key] != null)
    .map(([key,label]) => label + ' ' + formatTokens(row[key]) + ' Token').join(' · ');
  const hasReceipts = !!(total.reported || total.reviewsReported);
  const hasTurns = turns?.total?.tokens != null;
  const scopeLabel = key => typeof key === 'number' ? msg`第 ${key} 集` : key === 'assets' ? msg('设定素材') : msg('作品共用或跨集');
  const summary = [msg('生成 ') + total.attempts + msg(' 次'),msg('审片 ') + total.reviews + msg(' 次')];
  if (hasTurns) summary.unshift('Agent ' + formatTokens(turns.total.tokens) + ' Token');
  return h('div',{class:'production-usage stack'},
    h('h3',{text:msg('各集与素材用量')}),
    h('div',{class:'row between'},h('strong',{text:summary.join('　')})),
    h('div',{class:'token-groups'},[...rows.values()].map(row => {
      const href = row.key === 'assets' ? '#/p/' + pid + '/assets' : typeof row.key === 'number' ? '#/p/' + pid + '/board/' + row.key : null;
      const counts = [row.attempts && msg('生成 ') + row.attempts + msg(' 次'),row.reviews && msg('审片 ') + row.reviews + msg(' 次')].filter(Boolean);
      const detail = receipts(row);
      return h('div',{class:'token-group'},
        h('div',{class:'token-group-head'}, h(href?'a':'b',{href,text:scopeLabel(row.key)}),
          h('span',{class:'small muted token-counts',text:counts.join(' · ')}),
          row.turnTokens != null
            ? h('b',{class:'token-value',text:'Agent ' + formatTokens(row.turnTokens) + ' Token'})
            : h('span',{class:'small muted token-value',text:'—'})),
        detail && h('div',{class:'small',text:msg('独立回执 · ') + detail}));
    })),
    hasReceipts ? h('div',{class:'small muted',text:msg('独立回执合计 ') + formatTokens((total.agent??0)+(total.media??0)+(total.review??0)) +
      msg(' Token（生成 ') + total.reported + '/' + total.attempts + msg('，审片 ') + total.reviewsReported + '/' + total.reviews +
      msg('）。回执和整轮用量可能重叠，请勿相加。')}) :
      h('p',{class:'small muted',text:msg('这 ') + total.attempts + msg(' 次生成和 ') + total.reviews + msg(' 次审片没有单次 Token 回执。') +
        (hasTurns ? msg('Agent 用量已按整轮统计，无法拆到每次操作。') : msg('单次用量未知。')) + msg('媒体模型消耗未知，不计为零。')}));
}

export function projectTokenChart(pid, usage) {
  const header = h('h2', {text:msg('项目 Token 用量')});
  if (!usage) return h('section',{class:'card stack'},header,h('p',{class:'small muted',text:msg('暂时无法读取用量，请刷新重试。')}));
  return h('section',{class:'card stack project-token-chart','aria-label':msg('项目 Token 用量')},
    header,cindyTurnChart(usage.turns),productionUsage(pid,usage));
}

async function editObservation(url, entry) {
  const values = entry.row.selfReported;
  const fields = [
    {type:'static',text:msg('只填能归属本单的完整账单或现场观察。未知留空；确认没有发生可填 0。费用使用一种结算单位。')},
    ...Object.entries(titles).map(([name,label]) => ({name,label,value:values[name] ?? '',placeholder:msg('未知')})),
    {name:'currency',type:'select',label:msg('结算单位'),value:values.currency ?? '',options:[['',msg('未填写')],...['CNY','TWD','USD','HKD','JPY','EUR','credits'].map(s => [s,s])]},
    {name:'neededHelpAtKickoff',type:'select',label:msg('本次开拍时是否向他人求助'),value:String(values.neededHelpAtKickoff ?? ''),options:[['',msg('未知')],['true',msg('是')],['false',msg('否')]]}
  ];
  if (entry.mediaId) fields.push({name:'blindReview',type:'select',label:msg('独立盲评记录 · 最终版 v') + entry.row.final.version,
    value:entry.row.blindReview ?? '',options:[['',msg('未评')],['pass',msg('整集达标')],['fail',msg('未达标')]]});
  const form = await formDialog(msg('补录账单与试点观察'),fields,msg('保存到本机'));
  if (!form) return false;
  const data = {};
  for (const key of Object.keys(titles)) {
    const raw = form[key].trim();
    const value = raw === '' ? null : Number(raw);
    if (value !== null && (!Number.isFinite(value) || value < 0)) throw Error(msg('请输入非负数字，未知请留空'));
    data[key] = value;
  }
  data.blindReview = form.blindReview || null;
  data.currency = form.currency || null;
  data.neededHelpAtKickoff = form.neededHelpAtKickoff === '' ? null : form.neededHelpAtKickoff === 'true';
  await api(url + '/' + encodeURIComponent(entry.planId), {method:'POST',body:{revision:entry.revision,mediaId:entry.mediaId,data}});
  return true;
}

function previewExport(summary) {
  const json = JSON.stringify(summary, null, 2);
  const dialog = h('dialog', {class:'report-dialog'});
  const save = () => {
    const objectUrl = URL.createObjectURL(new Blob([json], {type:'application/json'}));
    const link = h('a', {href:objectUrl, download:'openbacklot-trial-summary.json'});
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
    dialog.close();
  };
  dialog.append(h('h2',{text:msg('预览试点摘要')}),h('p',{text:msg('下方是文件的全部内容，包含本作所有制作单。下载后可自行决定是否分享。')}),
    h('pre',{class:'report-json',text:json}),h('div',{class:'dialog-actions'},
      h('button',{text:msg('关闭'),onclick:() => dialog.close()}),h('button',{class:'primary',text:msg('下载这份 JSON'),onclick:save})));
  dialog.addEventListener('close',() => dialog.remove(),{once:true});
  document.body.append(dialog); dialog.showModal();
}

export async function openProductionReport(projectId) {
  const url = '/projects/' + encodeURIComponent(projectId) + '/production-report';
  const dialog = h('dialog', {class:'report-dialog'});
  let report = await api(url);
  function render() {
    const rows = report.local.map(entry => {
      const r = entry.row, g = r.generations, s = r.selfReported;
      const state = PLAN_STATE[r.state]?.[0] ?? r.state;
      const final = r.final ? msg('最终版 v') + r.final.version + ' · ' + show(r.final.seconds) + msg(' 秒 · 技术质检') + qc[r.final.qc] + msg(' · 独立盲评') + ({pass:msg('达标'),fail:msg('未达标')}[r.blindReview] ?? msg('未评')) : msg('未找到本单绑定的最终版');
      return h('details',{class:'card'},h('summary',{text:planTitle(entry.title) + ' · ' + state}),
        h('p',{text: final + msg('；已记录降级镜头 ') + r.degradedShots + msg(' 个。')}),
        h('p',{text:msg('生成记录 ') + g.records + msg(' 条，有订单号 ') + g.withOrderId + msg(' 单；成功 ') + g.succeeded + msg(' 条，失败 ') + g.failed + msg(' 条，结果未知 ') + g.unknown + msg(' 条。')}),
        h('p',{text:msg('从启动到结束或本次查看 ') + show(r.elapsedSeconds) + msg(' 秒；首个绑定的可播放版本 ') + show(r.firstPlayableSeconds) + msg(' 秒；本次开拍页停留 ') + show(r.kickoffPageSeconds) + msg(' 秒。')}),
        h('p',{text:msg('启动后工作台控制操作 ') + show(r.observedUserControls) + msg(' 次；观察者确认必须人工介入 ') + show(s.requiredInterventions) + msg(' 次。')}),
        h('p',{text:msg('账单补录 · 输入 ') + show(s.inputTokens) + msg(' / 缓存 ') + show(s.cachedInputTokens) + msg(' / 输出 ') + show(s.outputTokens) + msg(' Token；实付 ') + show(s.paidAmount) + ' ' + (s.currency ?? '')}),
        h('button',{text:msg('补录账单与观察'),onclick:e => act(e.currentTarget,async () => {
          if (await editObservation(url,entry)) { report = await api(url); render(); }
        })}));
    });
    dialog.replaceChildren(h('h2',{text:msg('本地制作报告')}),
      h('p',{text:msg('本作共 ') + rows.length + msg(' 张制作单，另有 ') + report.summary.unassignedGenerations + msg(' 条生成记录未绑定可识别的制作单。')}),
      ...rows,h('div',{class:'dialog-actions'},h('button',{text:msg('关闭'),onclick:() => dialog.close()}),
        h('button',{text:msg('预览并导出整批摘要'),onclick:() => previewExport(report.summary)})));
  }
  render(); dialog.addEventListener('close',() => dialog.remove(),{once:true});
  document.body.append(dialog); dialog.showModal();
}
