import { locale, msg } from './i18n.js';
// Multi-platform publishing panel (CN + GLOBAL): local release packs, browser draft handoff,
// external MCP relay authorization, and publish ledger. Zero frameworks, strict CSP.
import { h, api, opId, when, toast, act, formDialog, confirmDialog, showError, icon } from './dom.js';

const CHANNEL_LABEL = {
  local_pack: () => msg('本地发行包'),
  browser_draft: () => msg('浏览器草稿箱'),
  mcp_relay: () => msg('外部发布 MCP')
};

const PUBLISH_STATE_BADGE = {
  packed: () => [msg('已打包'), ''],
  reserved: () => [msg('已预留'), 'info'],
  submitted: () => [msg('已提交'), 'info'],
  awaiting_user: () => [msg('待用户确认'), 'warn'],
  unknown: () => [msg('状态未知'), 'warn'],
  published: () => [msg('已发布'), 'ok'],
  failed: () => [msg('发布失败'), 'bad'],
  cancelled: () => [msg('已取消'), '']
};

const PREFLIGHT_BADGE = {
  pass: () => [msg('规格合格'), 'ok'],
  warn: () => [msg('有提示'), 'warn'],
  fail: () => [msg('有阻断项'), 'bad']
};

function isSafeHttpUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
}

function packFileUrl(projectId, packId, kind, version = null) {
  const base = `/api/projects/${encodeURIComponent(projectId)}/publish/packs/${encodeURIComponent(packId)}/${encodeURIComponent(kind)}`;
  return version ? `${base}?v=${encodeURIComponent(version)}` : base;
}

function coverStyleOptions() {
  return [
    ['auto', msg('按平台自动排版（推荐，带大字标题与角标）')],
    ['drama_poster', msg('爆款短剧海报（渐变底压暗 + 醒目大字）')],
    ['editorial', msg('小红书杂志卡片（白底高亮大字）')],
    ['bold_hook', msg('高能反转大字（黄字描边 + 强冲击）')],
    ['split_bottom', msg('分屏口播防遮脸（底部安全区大字）')],
    ['cinematic', msg('电影质感海报（衬线标题 + 氛围压暗）')],
    ['raw', msg('纯抽帧原图（不叠加文字）')]
  ];
}

async function copyText(text, okMessage) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = h('textarea', { value: text, class: 'sr-only' });
      document.body.append(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(okMessage || msg('已复制到剪贴板'));
  } catch (err) {
    showError(err);
  }
}

export async function createPublishSection({ projectId, episode = 1, defaultMediaId = null, onChanged = null } = {}) {
  const host = h('section', { class: 'card stack publish-section' });

  const refresh = async () => {
    let data;
    let matrix = null;
    try {
      [data, matrix] = await Promise.all([
        api(`/projects/${encodeURIComponent(projectId)}/publish?episode=${encodeURIComponent(episode)}`),
        api(`/projects/${encodeURIComponent(projectId)}/publish/matrix`).catch(() => null)
      ]);
    } catch (error) {
      host.replaceChildren(
        h('div', { class: 'row between' }, h('h2', { text: msg('多平台发布与发行包') })),
        h('p', { class: 'muted small', text: error.message || msg('加载发布台账失败') })
      );
      return;
    }

    const platforms = data.platforms ?? [];
    const useZhNames = locale === 'zh-CN' || locale === 'zh-TW';
    const platformById = new Map(platforms.map(p => [p.id, p]));
    const platformLabel = pOrId => {
      const p = typeof pOrId === 'string' ? platformById.get(pOrId) : pOrId;
      if (!p) return typeof pOrId === 'string' ? pOrId : '';
      return useZhNames ? (p.name || p.id) : (p.enName || p.name || p.id);
    };
    const packPlatformName = pack => platformLabel(pack.platform) || pack.platformName || pack.platform;
    const cnPlatforms = platforms.filter(p => p.region === 'CN');
    const globalPlatforms = platforms.filter(p => p.region === 'GLOBAL');
    const candidates = data.sourceCandidates ?? [];
    const packs = data.packs ?? [];
    const records = data.records ?? [];
    const grants = data.publishGrants ?? [];
    const localOnly = Boolean(data.localOnly);
    const hasAiToEarnGrant = grants.some(g => g.provider === 'mcp:aitoearn');

    const notify = () => {
      refresh();
      onChanged?.();
    };

    const openPrepareDialog = async (presetPlatform = null, redoPack = null) => {
      if (!candidates.length) {
        toast(msg('还没有可发布的视频版本，请先合成成片或导出视频'));
        return;
      }
      const platformOptions = platforms.map(p => [p.id, `${p.region === 'CN' ? 'CN' : 'GLOBAL'} · ${platformLabel(p)}`]);
      const mediaOptions = candidates.map(c => [c.mediaId, `${c.label}${c.isFinal ? ' ★' : ''}`]);
      const preferredMedia = redoPack?.mediaId && candidates.some(c => c.mediaId === redoPack.mediaId)
        ? redoPack.mediaId
        : (defaultMediaId && candidates.some(c => c.mediaId === defaultMediaId)
          ? defaultMediaId
          : (candidates.find(c => c.isFinal)?.mediaId ?? candidates[0].mediaId));
      const prevCover = redoPack?.coverConfig ?? {};

      const fields = [
        { name: 'platform', label: msg('目标平台'), type: 'select', value: redoPack?.platform || presetPlatform || platforms[0]?.id || 'douyin', options: platformOptions },
        { name: 'mediaId', label: msg('源视频版本'), type: 'select', value: preferredMedia, options: mediaOptions },
        { name: 'title', label: msg('发布标题（留空自动生成）'), value: redoPack?.title ?? '', placeholder: msg('留空将按作品与分集自动拟定') },
        { name: 'body', label: msg('正文简介（留空自动生成）'), type: 'textarea', value: redoPack?.body ?? '', placeholder: msg('留空将按大纲/剧本自动拟定') },
        { name: 'tags', label: msg('话题标签（空格或逗号分隔）'), value: (redoPack?.tags ?? []).join(' '), placeholder: msg('例如：AI短剧 悬疑 反转') },
        { name: 'coverStyle', label: msg('封面排版样式'), type: 'select', value: prevCover.style || 'auto', options: coverStyleOptions() },
        { name: 'coverTitle', label: msg('封面大字（留空沿用发布标题）'), value: prevCover.title ?? '', placeholder: msg('可选，更短更有冲击力的封面主标') },
        { name: 'coverBadge', label: msg('封面角标（留空自动生成）'), value: prevCover.badge ?? '', placeholder: msg('例如：第 1 集 / 高能反转 / MV') },
        { name: 'coverAtSec', label: msg('封面抽帧时间（秒，留空自动）'), value: prevCover.atSec != null ? String(prevCover.atSec) : '', placeholder: msg('例如：12.5') },
        {
          name: 'adapt', label: msg('画幅与编码适配'), type: 'select', value: redoPack?.adapted ? 'pad' : 'copy', options: [
            ['copy', msg('保留原母版直接打包（最快）')],
            ['pad', msg('按目标平台画幅补黑边转码适配（不裁画面）')],
            ['crop', msg('按目标平台画幅居中裁切满屏转码')]
          ]
        },
        {
          name: 'aiDisclosure', label: msg('AI 生成内容声明'), type: 'select', value: redoPack?.aiDisclosure === false ? 'no' : 'yes', options: [
            ['yes', msg('开启（推荐，符合平台合规要求）')],
            ['no', msg('暂不开启')]
          ]
        }
      ];
      if (redoPack && redoPack.deletable !== false) {
        fields.push({
          name: 'replaceOld', label: msg('原发行包处理'), type: 'select', value: 'replace', options: [
            ['replace', msg('替换并删除原发行包')],
            ['keep', msg('保留原发行包，另存新包')]
          ]
        });
      }

      const form = await formDialog(
        redoPack ? msg`重做发行包 · ${redoPack.platformName}` : msg('生成多平台发行包'),
        fields,
        redoPack ? msg('重新生成发行包') : msg('生成发行包')
      );
      if (!form) return;
      try {
        const atSecRaw = form.coverAtSec.trim();
        const parsedAtSec = atSecRaw !== '' && Number.isFinite(Number(atSecRaw)) ? Number(atSecRaw) : null;
        const res = await api(`/projects/${encodeURIComponent(projectId)}/publish/packs`, {
          method: 'POST',
          body: {
            episode,
            platform: form.platform,
            mediaId: form.mediaId,
            ...(form.title.trim() ? { title: form.title.trim() } : {}),
            ...(form.body.trim() ? { body: form.body.trim() } : {}),
            ...(form.tags.trim() ? { tags: form.tags.trim() } : {}),
            ...(form.coverStyle && form.coverStyle !== 'auto' ? { coverStyle: form.coverStyle } : {}),
            ...(form.coverTitle.trim() ? { coverTitle: form.coverTitle.trim() } : {}),
            ...(form.coverBadge.trim() ? { coverBadge: form.coverBadge.trim() } : {}),
            ...(parsedAtSec != null ? { coverAtSec: parsedAtSec } : {}),
            ...(redoPack && form.replaceOld === 'replace' ? { replacePackId: redoPack.id } : {}),
            adapt: form.adapt !== 'copy',
            adaptFit: form.adapt === 'crop' ? 'crop' : 'pad',
            aiDisclosure: form.aiDisclosure !== 'no',
            allowNonFinal: true
          }
        });
        toast(redoPack
          ? msg`已重做 ${res.pack?.platformName ?? form.platform} 发行包`
          : msg`已生成 ${res.pack?.platformName ?? form.platform} 发行包`);
        notify();
      } catch (error) { showError(error); }
    };

    const openRegenerateCoverDialog = async pack => {
      const prev = pack.coverConfig ?? {};
      const atLabel = pack.durationSec != null
        ? msg`抽帧秒数（0–${pack.durationSec.toFixed(1)} 秒，指定模式生效）`
        : msg('抽帧秒数（指定模式生效）');
      const form = await formDialog(msg`重生成封面 · ${pack.platformName}`, [
        {
          name: 'frameMode', label: msg('抽帧方式'), type: 'select', value: 'random', options: [
            ['random', msg('随机换一帧（自动避开当前画面）')],
            ['at', msg('指定抽帧秒数')],
            ['keep', msg('保持当前画面（仅换样式或文案）')]
          ]
        },
        { name: 'coverAtSec', label: atLabel, value: prev.atSec != null ? String(prev.atSec) : '', placeholder: msg('例如：12.5') },
        { name: 'coverStyle', label: msg('封面排版样式'), type: 'select', value: prev.style || 'auto', options: coverStyleOptions() },
        { name: 'coverTitle', label: msg('封面大字（留空沿用发布标题）'), value: prev.title ?? pack.title ?? '', placeholder: msg('可选，更短更有冲击力的封面主标') },
        { name: 'coverSubtitle', label: msg('封面副标题（可选）'), value: prev.subtitle ?? '' },
        { name: 'coverBadge', label: msg('封面角标（留空自动生成）'), value: prev.badge ?? '', placeholder: msg('例如：第 1 集 / 高能反转 / MV') },
        { name: 'coverAccent', label: msg('强调色（可选，如 #f59e0b）'), value: prev.accent ?? '', placeholder: '#f59e0b' }
      ], msg('重生成封面'));
      if (!form) return;
      try {
        const body = {
          randomFrame: form.frameMode === 'random',
          coverStyle: form.coverStyle === 'auto' ? '' : form.coverStyle,
          coverTitle: form.coverTitle.trim(),
          coverSubtitle: form.coverSubtitle.trim(),
          coverBadge: form.coverBadge.trim(),
          coverAccent: form.coverAccent.trim()
        };
        if (form.frameMode === 'at' && form.coverAtSec.trim() !== '' && Number.isFinite(Number(form.coverAtSec.trim()))) {
          body.coverAtSec = Number(form.coverAtSec.trim());
        } else if (form.frameMode === 'keep' && prev.atSec != null) {
          body.coverAtSec = Number(prev.atSec);
        }
        await api(`/projects/${encodeURIComponent(projectId)}/publish/packs/${encodeURIComponent(pack.id)}/cover`, {
          method: 'POST',
          body
        });
        toast(msg('封面已重新生成'));
        notify();
      } catch (error) { showError(error); }
    };

    const deletePackItem = async pack => {
      const ok = await confirmDialog(
        msg`删除发行包 · ${pack.platformName}`,
        msg('将删除该发行包及其本地目录（不会改动原母版视频）。关联已发布或进行中记录的发行包会受保护阻止删除。'),
        msg('删除'),
        { danger: true }
      );
      if (!ok) return;
      try {
        await api(`/projects/${encodeURIComponent(projectId)}/publish/packs/${encodeURIComponent(pack.id)}`, {
          method: 'DELETE'
        });
        toast(msg('发行包已删除'));
        notify();
      } catch (error) { showError(error); }
    };

    const toggleRelayGrant = async () => {
      if (localOnly) {
        toast(msg('作品处于仅本机模式，不可开启外部发布服务授权'));
        return;
      }
      const form = await formDialog(msg('外部发布 MCP 外发授权'), [
        { name: 'provider', label: msg('发布服务标识（如 mcp:aitoearn）'), value: 'mcp:aitoearn', required: true },
        {
          name: 'allowed', label: msg('授权动作'), type: 'select', value: hasAiToEarnGrant ? 'revoke' : 'grant', options: [
            ['grant', msg('允许向该服务上传成片与封面')],
            ['revoke', msg('撤销外发授权')]
          ]
        }
      ], msg('保存外发授权'));
      if (!form) return;
      try {
        await api(`/projects/${encodeURIComponent(projectId)}/grants`, {
          method: 'POST',
          body: { capability: 'publish', provider: form.provider.trim(), allowed: form.allowed === 'grant' }
        });
        toast(form.allowed === 'grant' ? msg('已开启外部发布授权') : msg('已撤销外部发布授权'));
        notify();
      } catch (error) { showError(error); }
    };

    const openReserveDialog = async pack => {
      const form = await formDialog(msg`登记发布任务 · ${pack.platformName}`, [
        {
          name: 'channel', label: msg('投递通道'), type: 'select', value: pack.defaultChannel || 'browser_draft', options: [
            ['browser_draft', msg('本机浏览器草稿箱（填表并停在发布前）')],
            ['mcp_relay', msg('外部发布 MCP（如 AiToEarn）')],
            ['local_pack', msg('本地手动上传')]
          ]
        },
        { name: 'provider', label: msg('外部服务（仅 mcp_relay 需要）'), value: 'mcp:aitoearn' },
        { name: 'accountName', label: msg('目标账号名称（可选）'), placeholder: msg('例如：主号 / 剧集官方号') },
        { name: 'workUrl', label: msg('如已手动发布，可直接填上线链接'), placeholder: 'https://...' },
        { name: 'note', label: msg('备注（可选）') }
      ], msg('登记发布'));
      if (!form) return;
      try {
        const reserved = await api(`/projects/${encodeURIComponent(projectId)}/publish/reserve`, {
          method: 'POST',
          body: {
            packId: pack.id,
            channel: form.channel,
            provider: form.channel === 'mcp_relay' ? form.provider.trim() : null,
            accountName: form.accountName.trim() || null,
            note: form.note.trim() || null,
            operationId: opId()
          }
        });
        if (form.workUrl.trim() && reserved.record?.id) {
          await api(`/projects/${encodeURIComponent(projectId)}/publish/records/${encodeURIComponent(reserved.record.id)}`, {
            method: 'POST',
            body: { state: 'published', workUrl: form.workUrl.trim(), note: form.note.trim() || null }
          });
          toast(msg('已登记发布上线链接'));
        } else {
          toast(msg('已创建发布记录'));
        }
        notify();
      } catch (error) { showError(error); }
    };

    const openUpdateRecordDialog = async rec => {
      const form = await formDialog(msg`更新发布状态 · ${rec.platform}`, [
        {
          name: 'state', label: msg('最新状态'), type: 'select', value: rec.state === 'published' ? 'published' : 'published', options: [
            ['published', msg('已发布上线')],
            ['awaiting_user', msg('等待用户扫码/确认')],
            ['submitted', msg('已提交外部任务')],
            ['unknown', msg('状态未知（待回查）')],
            ['failed', msg('发布失败')],
            ['cancelled', msg('已取消')]
          ]
        },
        { name: 'workUrl', label: msg('作品上线链接（可选）'), value: rec.workUrl || '', placeholder: 'https://...' },
        { name: 'externalWorkId', label: msg('平台作品 ID（可选）'), value: rec.externalWorkId || '' },
        { name: 'errorMessage', label: msg('失败原因（可选）'), value: rec.errorMessage || '' },
        { name: 'note', label: msg('备注（可选）'), value: rec.note || '' }
      ], msg('保存状态'));
      if (!form) return;
      try {
        await api(`/projects/${encodeURIComponent(projectId)}/publish/records/${encodeURIComponent(rec.id)}`, {
          method: 'POST',
          body: {
            state: form.state,
            workUrl: form.workUrl.trim() || null,
            externalWorkId: form.externalWorkId.trim() || null,
            errorMessage: form.errorMessage.trim() || null,
            note: form.note.trim() || null
          }
        });
        toast(msg('发布状态已更新'));
        notify();
      } catch (error) { showError(error); }
    };

    const renderPackCard = pack => {
      const [pfLabel, pfTone] = (PREFLIGHT_BADGE[pack.preflight?.verdict] ?? PREFLIGHT_BADGE.warn)();
      const copyBody = async () => {
        try {
          const res = await fetch(packFileUrl(projectId, pack.id, 'copy'), { credentials: 'same-origin' });
          if (!res.ok) throw new Error(msg('读取文案失败'));
          await copyText(await res.text(), msg('已复制发布文案与标签'));
        } catch (err) { showError(err); }
      };
      const launchCompanion = async btn => {
        await act(btn, async () => {
          const res = await api(`/projects/${encodeURIComponent(projectId)}/publish/packs/${encodeURIComponent(pack.id)}/extension-handoff`, {
            method: 'POST',
            body: {}
          });
          const opened = window.open(res.bridgeUrl, '_blank');
          if (!opened) {
            await copyText(res.bridgeUrl, msg('请允许浏览器弹出新标签页，已复制交接链接'));
          } else {
            toast(msg('已打开发布助手交接页，将自动注入视频与表单并停在发布前'));
          }
        }).catch(showError);
      };
      const pName = packPlatformName(pack);
      return h('article', { class: 'publish-pack-card' },
        pack.coverFile
          ? h('img', {
            class: 'publish-cover clickable',
            src: packFileUrl(projectId, pack.id, 'cover', pack.updated || pack.created),
            alt: pName,
            title: msg('点击重生成封面'),
            onclick: () => openRegenerateCoverDialog(pack)
          })
          : h('button', {
            type: 'button',
            class: 'publish-cover publish-cover-empty muted small',
            text: msg('重生成封面…'),
            onclick: () => openRegenerateCoverDialog(pack)
          }),
        h('div', { class: 'stack publish-pack-body' },
          h('div', { class: 'row' },
            h('b', { text: pName }),
            h('span', { class: 'badge', text: pack.region === 'CN' ? msg('国内') : msg('海外') }),
            h('span', { class: 'badge ' + pfTone, text: pfLabel }),
            pack.adapted ? h('span', { class: 'badge info', text: msg('已转码适配') }) : null,
            pack.upToDate === false ? h('span', { class: 'badge warn', text: msg('源视频已更新') }) : null,
            h('span', { class: 'muted small', text: when(pack.created) })),
          pack.title ? h('div', { class: 'small', text: pack.title }) : null,
          pack.body ? h('p', { class: 'muted small publish-snippet', text: pack.body }) : null,
          pack.tags?.length ? h('div', { class: 'row publish-tags' }, pack.tags.slice(0, 8).map(t => h('span', { class: 'badge', text: '#' + t }))) : null,
          h('details', { class: 'small' },
            h('summary', { class: 'clickable muted', text: msg`规格预检明细（通过 ${(pack.preflight?.checks ?? []).filter(c => c.verdict === 'pass').length}/${(pack.preflight?.checks ?? []).length}）` }),
            h('ul', { class: 'publish-check-list' }, (pack.preflight?.checks ?? []).map(c =>
              h('li', {},
                h('span', { class: 'badge ' + (c.verdict === 'pass' ? 'ok' : c.verdict === 'fail' ? 'bad' : 'warn'), text: c.id }),
                ' ', `${c.requirement} / ${c.observed}`,
                c.hint ? h('span', { class: 'muted', text: ' · ' + c.hint }) : null)))),
          h('div', { class: 'row publish-pack-actions' },
            h('button', { type: 'button', class: 'small primary', text: msg('浏览器助手填表'), onclick: e => launchCompanion(e.currentTarget) }),
            h('button', { type: 'button', class: 'small', text: msg('复制文案'), onclick: copyBody }),
            h('button', {
              type: 'button', class: 'small', text: msg('打开目录'),
              onclick: e => act(e.currentTarget, () => api(`/projects/${encodeURIComponent(projectId)}/publish/packs/${encodeURIComponent(pack.id)}/reveal`, { method: 'POST', body: {} }).catch(showError))
            }),
            isSafeHttpUrl(pack.creatorUrl)
              ? h('a', { class: 'btn small', href: pack.creatorUrl, target: '_blank', rel: 'noopener noreferrer', text: msg('创作者后台') })
              : null,
            h('button', { type: 'button', class: 'small', text: msg('重生成封面…'), onclick: () => openRegenerateCoverDialog(pack) }),
            h('button', { type: 'button', class: 'small', text: msg('重做…'), onclick: () => openPrepareDialog(pack.platform, pack) }),
            h('button', {
              type: 'button',
              class: 'small danger',
              disabled: pack.deletable === false,
              title: pack.deletable === false ? msg('该发行包已关联进行中或已发布记录，不能删除') : msg('删除'),
              text: msg('删除'),
              onclick: () => deletePackItem(pack)
            }),
            h('button', { type: 'button', class: 'small', text: msg('登记发布…'), onclick: () => openReserveDialog(pack) })))
      );
    };

    const openMetricsDialog = async rec => {
      const m = rec.metrics ?? {};
      const form = await formDialog(msg`发后数据复盘 · ${rec.platform}`, [
        { name: 'views', label: msg('播放量'), value: m.views ?? '', placeholder: '12500' },
        { name: 'likes', label: msg('点赞数'), value: m.likes ?? '', placeholder: '380' },
        { name: 'completionRate', label: msg('完播率（%）'), value: m.completionRate ?? '', placeholder: '42.5' },
        { name: 'dropOffSec', label: msg('主要流失秒数（秒）'), value: m.dropOffSec ?? '', placeholder: '3.2' },
        { name: 'commentsSummary', label: msg('评论区主要反馈'), type: 'textarea', value: m.commentsSummary ?? '', placeholder: msg('观众最夸或最吐槽的点') },
        { name: 'lesson', label: msg('下一集优化结论'), type: 'textarea', value: m.lesson ?? '', placeholder: msg('例如：前 3 秒铺垫偏慢，下集直接切入冲突特写') },
        {
          name: 'saveLesson', label: msg('将优化结论沉淀为作品创作偏好'), type: 'select', value: 'yes', options: [
            ['yes', msg('保存为本作品偏好（后续分集自动生效）')],
            ['no', msg('仅记录在本条发布复盘中')]
          ]
        }
      ], msg('保存复盘'));
      if (!form) return;
      const metrics = {};
      if (form.views.trim() !== '') metrics.views = Number(form.views.trim());
      if (form.likes.trim() !== '') metrics.likes = Number(form.likes.trim());
      if (form.completionRate.trim() !== '') metrics.completionRate = Number(form.completionRate.trim());
      if (form.dropOffSec.trim() !== '') metrics.dropOffSec = Number(form.dropOffSec.trim());
      if (form.commentsSummary.trim()) metrics.commentsSummary = form.commentsSummary.trim();
      if (form.lesson.trim()) metrics.lesson = form.lesson.trim();
      try {
        const res = await api(`/projects/${encodeURIComponent(projectId)}/publish/records/${encodeURIComponent(rec.id)}`, {
          method: 'POST',
          body: {
            metrics,
            saveLessonToPreferences: form.saveLesson === 'yes' && Boolean(metrics.lesson)
          }
        });
        toast(res.savedPreference ? msg('复盘已保存，并已沉淀为本作品创作偏好') : msg('复盘数据已保存'));
        notify();
      } catch (error) { showError(error); }
    };

    const renderRecords = () => {
      if (!records.length) return null;
      return h('div', { class: 'stack' },
        h('h3', { class: 'small muted', text: msg('发布台账') }),
        h('table', { class: 'small timeline publish-table' },
          h('thead', {}, h('tr', {}, [msg('平台'), msg('通道与账号'), msg('状态'), msg('链接 / 接力信息'), msg('更新时间'), msg('操作')].map(t => h('th', { text: t })))),
          h('tbody', {}, records.map(rec => {
            const [sLabel, sTone] = (PUBLISH_STATE_BADGE[rec.state] ?? (() => [rec.state, '']))();
            const chLabel = (CHANNEL_LABEL[rec.channel] ?? (() => rec.channel))();
            const terminal = ['published', 'failed', 'cancelled'].includes(rec.state);
            const handoffLink = isSafeHttpUrl(rec.handoff?.shortLink) ? rec.handoff.shortLink : (isSafeHttpUrl(rec.handoff?.url) ? rec.handoff.url : null);
            const metricLine = rec.metrics
              ? [
                rec.metrics.views != null ? msg`播放 ${rec.metrics.views}` : null,
                rec.metrics.completionRate != null ? msg`完播 ${rec.metrics.completionRate}%` : null,
                rec.metrics.likes != null ? msg`赞 ${rec.metrics.likes}` : null
              ].filter(Boolean).join(' · ')
              : '';
            return h('tr', {},
              h('td', { text: platforms.find(p => p.id === rec.platform)?.name ?? rec.platform }),
              h('td', { text: [chLabel, rec.provider, rec.accountName || rec.accountId].filter(Boolean).join(' · ') }),
              h('td', {}, h('span', { class: 'badge ' + sTone, text: sLabel })),
              h('td', {},
                h('div', { class: 'stack' },
                  isSafeHttpUrl(rec.workUrl)
                    ? h('a', { href: rec.workUrl, target: '_blank', rel: 'noopener noreferrer', text: msg('查看已发布作品') })
                    : handoffLink
                      ? h('a', { href: handoffLink, target: '_blank', rel: 'noopener noreferrer', text: msg('打开确认链接') })
                      : h('span', { class: 'muted', text: rec.errorMessage || rec.note || (rec.externalTaskId ? 'Task: ' + rec.externalTaskId : '—') }),
                  metricLine ? h('span', { class: 'muted', text: metricLine }) : null,
                  rec.metrics?.lesson ? h('span', { class: 'muted', text: rec.metrics.lesson }) : null)),
              h('td', { class: 'muted', text: when(rec.updated) }),
              h('td', {}, !terminal
                ? h('button', { type: 'button', class: 'small', text: msg('更新状态…'), onclick: () => openUpdateRecordDialog(rec) })
                : rec.state === 'published'
                  ? h('button', { type: 'button', class: 'small', text: msg('数据复盘…'), onclick: () => openMetricsDialog(rec) })
                  : h('span', { class: 'muted', text: '—' })));
          }))));
    };

    const renderSeriesMatrix = () => {
      if (!matrix?.rows?.length || (matrix.rows.length <= 1 && !matrix.totals?.published)) return null;
      const activePlats = (matrix.platforms ?? []).filter(p => matrix.rows.some(r => r.cells?.[p.id]));
      const cols = activePlats.length ? activePlats : (matrix.platforms ?? []).slice(0, 6);
      const matrixViews = matrix.totals.views ? msg` · 播放 ${matrix.totals.views}` : '';
      return h('details', { class: 'small publish-matrix' },
        h('summary', { class: 'clickable muted', text: msg`全作品发布矩阵（共 ${matrix.totals.episodes} 集 · 已发 ${matrix.totals.published} 条）` + matrixViews }),
        h('table', { class: 'small timeline publish-table' },
          h('thead', {}, h('tr', {}, [msg('分集 / 工程'), ...cols.map(p => platformLabel(p.id) || p.name)].map(t => h('th', { text: t })))),
          h('tbody', {}, matrix.rows.map(row => h('tr', {},
            h('td', { text: row.label }),
            ...cols.map(p => {
              const cell = row.cells?.[p.id];
              if (!cell) return h('td', { class: 'muted', text: '—' });
              const [cLabel, cTone] = (PUBLISH_STATE_BADGE[cell.state] ?? (() => [cell.state, '']))();
              return h('td', {}, isSafeHttpUrl(cell.workUrl)
                ? h('a', { class: 'badge ' + cTone, href: cell.workUrl, target: '_blank', rel: 'noopener noreferrer', text: cLabel })
                : h('span', { class: 'badge ' + cTone, text: cLabel }));
            }))))));
    };

    const platformChips = (labelText, list) => h('div', { class: 'row publish-platform-row' },
      h('span', { class: 'small muted', text: labelText }),
      ...list.map(p => {
        const label = platformLabel(p);
        return h('button', {
          type: 'button',
          class: 'small publish-platform-chip',
          disabled: !candidates.length,
          title: `${label} · ${p.defaultChannel === 'browser_draft' ? msg('推荐本机浏览器草稿箱') : msg('支持外部发布 MCP / 浏览器草稿箱')}`,
          text: label,
          onclick: () => openPrepareDialog(p.id)
        });
      }));

    const nodes = [
      h('div', { class: 'row between' },
        h('div', { class: 'row' },
          h('h2', {}, icon('upload'), msg('多平台发布与发行包')),
          h('span', { class: 'small muted', text: msg`发行包 ${packs.length} · 发布记录 ${records.length}` })),
        h('div', { class: 'toolbar' },
          h('button', {
            type: 'button',
            class: 'small',
            disabled: localOnly,
            title: localOnly ? msg('仅本机模式下禁止外发至第三方发布服务') : msg('管理外部发布 MCP（如 AiToEarn）的素材外发授权'),
            text: grants.length ? msg`外部发布已授权 (${grants.length})` : msg('外部发布 MCP 授权…'),
            onclick: toggleRelayGrant
          }),
          h('button', {
            type: 'button',
            class: 'small primary',
            disabled: !candidates.length,
            text: msg('生成发行包…'),
            onclick: () => openPrepareDialog()
          }))),
      localOnly ? h('div', { class: 'why waiting_config small', text: msg('本作品处于仅本机模式：可生成本地发行包与走本机浏览器草稿箱，已禁用第三方发布 MCP 外发。') }) : null,
      h('div', { class: 'stack publish-platform-groups' },
        platformChips(msg('国内短视频'), cnPlatforms),
        platformChips(msg('出海平台'), globalPlatforms)),
      packs.length
        ? h('div', { class: 'publish-packs' }, packs.map(renderPackCard))
        : h('p', { class: 'muted small', text: msg('点击上方任一平台即可为成片生成本机发行包（视频、封面、文案与规格预检），支持本机浏览器草稿箱半自动填表或外部发布 MCP。') }),
      renderRecords(),
      renderSeriesMatrix()
    ].filter(Boolean);
    host.replaceChildren(...nodes);
  };

  await refresh();
  return host;
}

export async function openPublishDialog({ projectId, episode = 1, defaultMediaId = null, onChanged = null } = {}) {
  const dlg = h('dialog', { class: 'publish-dialog' });
  const closeBtn = h('button', { type: 'button', class: 'small', text: msg('关闭'), onclick: () => dlg.close() });
  const body = await createPublishSection({ projectId, episode, defaultMediaId, onChanged });
  dlg.append(h('div', { class: 'stack' },
    h('div', { class: 'row between' }, h('b', { text: msg('多平台发布') }), closeBtn),
    body));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}
