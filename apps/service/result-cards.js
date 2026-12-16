// A completed assignment or explicit hand-in of an existing version is the review boundary.
import { ProjectError } from '../../packages/project/index.js';

import { pendingWarnings } from './board-warnings.js';
import { requireReviewableStoryboard } from './content.js';

export const reviewTool = 'complete_task';

// The initial hand-in and every later refresh use the same revision checks.
// Keep the full report for repair errors, but bound the mobile card snapshot.
export function storyboardReviewFields(revision, requireClean = false) {
  if (revision.kind !== 'storyboard' || !['candidate', 'accepted'].includes(revision.state)) return {};
  if (requireClean && revision.state === 'candidate') requireReviewableStoryboard(revision.checks);
  const errors = [...(revision.checks?.errors ?? []), ...pendingWarnings(revision.checks)];
  if (!errors.length) return {};
  const items = errors.slice(0, 6).map(({ seq, code, message }) => ({
    seq: seq ?? null, ...(code && { code }),
    message: message.length > 340 ? message.slice(0, 339) + '…' : message
  }));
  return { reviewIssues: { total: errors.length, items } };
}

function reviewGuidance(card) {
  const total = (card.items ?? [card]).reduce((sum, item) => sum + (item.reviewIssues?.total ?? 0), 0);
  return total ? { guidance: { owner: 'user', message: `分镜有 ${total} 处检查未通过，明细见 reviewIssues。请列出原因并附控制台链接，请用户决定退回修改或明确确认保留哪些内容。送审和普通采纳均不代表同意跳过检查或开拍。` } } : {};
}

function slimReviewItem(card) {
  if (!card || typeof card !== 'object') return card;
  const { text, ...rest } = card;
  return {
    ...rest,
    ...(typeof text === 'string' ? { textLength: text.length } : {})
  };
}

export function handInReview(args, caller, useCases, workbenchLink) {
  if (args.action === 'confirm_image') {
    const prep = useCases.prepareGeneration(args, caller);
    const p = prep.permission;
    if (!p || p.confirmed) return { projectId: args.projectId, guidance: { owner: 'agent', tool: 'prepare_generation', message: '按最新的准备结果继续。' } };
    const repair = prep.request.repair;
    return { projectId: args.projectId, choiceCard: { title: repair ? '返修 · ' + repair.name : p.title, message: p.materials + ' → ' + p.recipient,
      ...(repair && { reason: repair.feedback }),
      prompt: p.prompt, permission: p, options: [
        { consent: true, label: repair ? '按审片意见返修一版' : '仅允许本次出图', send: repair ?
          '请用刚确认的返修单，把「' + repair.name + '」（素材 ' + repair.mediaId + '）和返修提示词交给 ' + p.recipient + '，按原操作编号生成一版并重新审片。' :
          '请按刚确认的范围生成「' + p.title + '」，登记并审片。' },
        ...(prep.route?.provider ? [{ label: '允许本作品后续同类出图（不再逐张确认）',
          send: '我确认允许本作品后续把出图材料交给 ' + p.recipient + '。请调用 manage_project(action="grant_routing", projectId="' +
            args.projectId + '", grants=' + JSON.stringify([{ capability: 'image', provider: prep.route.provider, allowed: true }]) +
            ') 授权后，继续生成「' + (repair ? repair.name : p.title) + '」并审片。' }] : []),
        { label: '使用本地图片', send: '这次使用本地图片，请帮我导入「' + p.title + '」。' }] } };
  }
  if (args.action === 'ask_own_assets') {
    const ask = useCases.ownAssetsAsk({ projectId: args.projectId });
    if (!ask) return { projectId: args.projectId, guidance: { owner: 'agent', tool: 'get_plan', message: '图片来源已经确定，或作品里已有角色、场景图片，不需要再问。读取制作单继续。' } };
    return { projectId: args.projectId, choiceCard: ask.choiceCard };
  }
  if (args.action === 'confirm_plan') {
    if (['taskId','leaseToken','inputBase','content','versionId','versionIds','type'].some(key => Object.hasOwn(args, key)))
      throw new ProjectError('INVALID', '确认制作单或开局授权只需 projectId 与可选 planId。');
    // A targeted review only needs the current plan. Avoid a second scan of the whole project.
    let kickoff = args.planId ? null : useCases.getKickoff({ projectId: args.projectId });
    const targetPlanSummary = args.planId ? { id: args.planId }
      : (kickoff.openPlans?.find(p => p.state === 'running') ?? kickoff.openPlans?.find(p => p.state === 'paused') ?? kickoff.openPlans?.[0]);
    const statusRes = targetPlanSummary?.id
      ? useCases.productionPlan({ projectId: args.projectId, planId: targetPlanSummary.id, action: 'status' }, caller)
      : null;
    const plan = statusRes?.plan ?? null;
    if (statusRes?.status?.requiresDecision && statusRes.next?.revisionId) {
      const { revisionId, episode, seq, issues, requiresApproval, expectedCurrent } = statusRes.next;
      const address = 'projectId="' + args.projectId + '", planId="' + plan.id + '", revisionId="' + revisionId + '"';
      const where = '第 ' + episode + ' 集' + (seq != null ? ' · 第 ' + seq + ' 镜' : '');
      const shown = issues.slice(0, 3).map(i => (i.seq ? '第 ' + i.seq + ' 镜' : '整集') + ' · ' + i.message.slice(0, 300));
      const more = statusRes.next.issueCount - shown.length;
      if (more > 0) shown.push('另有 ' + more + ' 处，可打开分镜查看。');
      return {
        projectId: args.projectId, planId: plan.id,
        workbench: workbenchLink({ projectId: args.projectId, episode, type: 'content', versionId: revisionId }),
        choiceCard: {
          title: where + '，需要你决定',
          message: shown.join('\n'),
          reason: '已修改两版，仍有同一问题。' + (requiresApproval ? '这是未采纳的新稿。' : '') +
            '可以直接回复改法。选择跳过会放行这版分镜的全部开拍前文字检查，沿用原有额度。',
          options: [
            seq != null ? { label: '在对话里看这镜', send: '请对照' + where + '的分镜和剧本原句，告诉我差异，先不要修改或放行。请调用 get_content(projectId="' +
              args.projectId + '", kind="storyboard", revisionId="' + revisionId + '", mode="slice", shot=' + seq + ', includeChecks=true)。' }
            : { label: '先看分镜再决定', send: '请打开第 ' + episode + ' 集的当前分镜，定位到' + where +
              '，暂不放行。请调用 open_workbench(projectId="' + args.projectId + '", type="content", versionId="' + revisionId + '", episode=' + episode + ')。' },
            { label: '按原意再改一版', send: '请保留原剧本的动作和台词，针对' + where + '的问题再修订一次，复检后让我看修改。不要跳过检查。请先核对 ' + address + ' 仍是待处理的版本。' },
            requiresApproval ? { label: '采纳这版并跳过文字检查', send: '我确认采纳' + where + '所在的分镜新稿，跳过这版全部开拍前文字检查，按原制作单继续。请调用 approve_version(projectId="' +
              args.projectId + '", planId="' + plan.id + '", type="content", versionId="' + revisionId + '", expectedCurrent=' +
              JSON.stringify(expectedCurrent ?? null) + ', waiveChecks=true)，传入我的原话和新操作编号。成功后读取该制作单继续，若已换版请先让我核对。' }
            : { label: '跳过本版文字检查并继续', send: '我确认保留这版分镜，跳过本版全部开拍前文字检查并按原制作单继续。请调用 production_plan(' +
              address + ', action="confirm", controlAction="resume", waiveChecks=true)，使用我的原话和新操作编号。若已换版，先让我核对。' }
          ]
        }
      };
    }
    if (plan?.state === 'running' && statusRes.status?.reason === 'sample_review' && statusRes.status.mediaId) {
      const { projectId } = args;
      const { mediaId, seq } = statusRes.status;
      const episode = plan.spec.episode;
      const address = 'projectId="' + projectId + '", planId="' + plan.id + '", mediaId="' + mediaId + '"';
      const decision = action => '请调用 production_plan(action="confirm", controlAction="' + action + '", ' + address +
        ')，传入我的原话和新操作编号。若已换版，先给我看新试拍。';
      return {
        projectId, planId: plan.id,
        workbench: workbenchLink({ projectId, type: 'media', versionId: mediaId, episode }),
        choiceCard: {
          title: '第 ' + episode + ' 集 · 第 ' + seq + ' 镜试拍',
          message: '先播放这段试拍。满意后将按这版的效果继续制作本集。',
          reason: '重拍会使用原制作单的额度，不会自动追加。也可以直接回复你想改的地方。',
          sample: { mediaId, episode, seq },
          options: [
            { label: '按这版继续制作', send: '我确认通过第 ' + seq + ' 镜试拍，按原制作单继续。' + decision('confirm_sample') },
            { label: '重拍这一镜', send: '我确认退回第 ' + seq + ' 镜试拍，按原额度重拍，不追加次数。' + decision('reject_sample') },
            { label: '在工作台看片', send: '请打开这版试拍，暂不确认或重拍。调用 open_workbench(projectId="' + projectId +
              '", type="media", versionId="' + mediaId + '", episode=' + episode + ')。' }
          ]
        }
      };
    }
    if (plan?.state === 'running' && statusRes.status?.reason === 'PRIVACY_BLOCKED') {
      const { capability, provider, message, localOnly } = statusRes.status;
      const { projectId } = args;
      const label = { image: '出图', video: '出片', voice: '配音', review: '审片' }[capability];
      const planRef = 'projectId="' + projectId + '", planId="' + plan.id + '"';
      if (localOnly || (label && provider)) {
        // Authorize just the blocked route. Starting a different preset would change review and quota policies.
        const grants = JSON.stringify([{ capability, provider, allowed: true }]);
        return { projectId, planId: plan.id, choiceCard: {
          title: localOnly ? '这部作品只用本机素材' : '继续' + label + '需要你的授权',
          message,
          reason: localOnly ? '可以直接提供已有素材，作品仍保持仅本机模式。' : '只对本作品的这项用途生效，保留原来的模型、审片方式和额度。',
          options: [
            ...(!localOnly ? [{ label: '允许本作品使用该服务' + label, send: '我确认本作品可使用 ' + provider + ' ' + label +
              '。请用我的原话和新操作编号调用 manage_project(action="grant_routing", projectId="' + projectId + '", grants=' +
              grants + ')，成功后读取 production_plan(action="status", ' + planRef + ') 继续。' }] : []),
            { label: '使用已有素材', send: '保留当前授权，不外发新材料。请告诉我这一步需要哪些本地素材，帮我导入后继续。制作单 ' + planRef + '。' },
            { label: '先暂停制作', send: '请暂停这张制作单，保留现有成果和额度。调用 production_plan(action="pause", ' + planRef + ')。' }
          ]
        } };
      }
    }
    kickoff ??= useCases.getKickoff({ projectId: args.projectId });
    const planEstimate = statusRes?.estimate ?? null;
    const planBlockers = statusRes?.blockers ?? [];
    const missing = kickoff.missingDecisions ?? [];
    const grantIssues = missing.filter(i => i.kind === 'grant');
    const reviewManual = missing.find(i => i.kind === 'review_manual') || planBlockers.find(b => b.reason === 'manual_review');
    const toolBlockers = missing.filter(i => i.kind === 'tool' || (i.kind === 'route' && i.severity === 'blocker'));
    const ffmpegReady = Boolean(kickoff.tools?.ffmpeg && kickoff.tools?.ffprobe);
    const hasPolicyBlockers = Boolean(grantIssues.length || reviewManual || toolBlockers.length || !ffmpegReady);
    // The user sees which models will be used before agreeing to anything, and can change them first.
    const eff = kickoff.routing?.effective ?? {};
    const unspecified = cap => eff[cap]?.route?.method === 'agent-mcp' && !eff[cap].route.capabilityId && !eff[cap].route.modelHint;
    const shortChain = raw => {
      if (!raw) return null;
      return String(raw)
        .replace(/^当前\s*Agent\s*→\s*MCP\s*/u, '')
        .replace(/^cindy\s*→\s*/i, '')
        .replace(/\s*→\s*云端生成/u, '')
        .trim();
    };
    const modelOf = cap => {
      const r = eff[cap];
      if (!r) return '未配置';
      const name = shortChain(r.chain ?? (r.route?.server ? r.route.server : r.modelName)) ?? null;
      const isOneClick = Boolean(kickoff.policies?.planDefaults?.oneClickAuto);
      const tail = unspecified(cap)
        ? (isOneClick ? '（未指定具体型号，全自动下由 Agent 自动择优）' : '（未指定具体型号，首次下单前会再问你）')
        : '';
      if (r.localOnly && !r.ok) return '仅本机，导入已有素材';
      if (r.ok) return (name ?? '已配置') + tail;
      return r.code === 'PRIVACY_BLOCKED' ? (name ? name + tail + '，待授权' : '待授权') : '未就绪';
    };
    const modelsLine = `将使用的模型 ｜ 出图：${modelOf('image')} ｜ 出片：${modelOf('video')} ｜ 配音：${modelOf('voice')}`;
    const doneEps = (kickoff.episodes ?? []).filter(e => e.script === 'done').length;
    const origCount = kickoff.originals?.length ?? 0;
    const supCount = kickoff.supplied?.length ?? 0;
    const previewCount = kickoff.visualPreviews?.length ?? 0;
    const invParts = [];
    if (doneEps) invParts.push(`已采纳 ${doneEps} 集剧本`);
    else if (origCount) invParts.push(`${origCount} 份原稿`);
    if (kickoff.firstEpisodeShots) invParts.push(`第 1 集分镜 ${kickoff.firstEpisodeShots} 镜`);
    if (previewCount) invParts.push(`定妆/场景图 ${previewCount} 张`);
    if (supCount) invParts.push(`自带素材 ${supCount} 份`);
    const inventoryLine = invParts.length
      ? `当前已有：${invParts.join(' · ')}（开拍时自动复用，不覆盖、不重画）`
      : '当前已有：暂无剧本和素材（手头有现成剧本或角色/场景图，先点下方「先传剧本/素材」）';
    const changeModels = {
      label: '先换模型再继续',
      send: `请调用 open_workbench(projectId="${args.projectId}", tab="settings") 打开「Agent 与媒体工具」，我先为《${kickoff.title}》选出图、出片和配音模型；选好后我会告诉你，再回来确认。先不要应用开局规划或启动制作单。`
    };
    useCases.markKickoffCardShown?.({ projectId: args.projectId });
    const planSpecLine = plan && ['prepare', 'episode'].includes(plan.template)
      ? '文字制作单「' + plan.title + '」 · 最多派发 ' + (plan.maxCalls ?? plan.spec.suggestedCalls) + ' 次任务'
      : plan ? `制作单「${plan.title}」（第 ${plan.spec?.fromSeq ?? 1}–${plan.spec?.throughSeq ?? (kickoff.firstEpisodeShots || '?')} 镜 ｜ 首拍 ${plan.spec?.maxInitial ?? 0} 次、重拍 ${plan.spec?.maxRetakes ?? 0} 次 ｜ 音轨 ${plan.spec?.voiceMode ?? 'original'}${planEstimate?.note ? ' ｜ ' + planEstimate.note : ''}）`
      : null;
    const ffmpegNote = !ffmpegReady
      ? '本机 FFmpeg / ffprobe 未就绪（仅影响抽帧审片与合成成片，写剧本与生图不受影响；可点下方按钮由 Agent 自动安装便携版或包管理器安装）'
      : null;
    const capLabel = { image: '出图', video: '出片', voice: '配音', review: '审片' };
    const grantCaps = [...new Set(grantIssues.map(i => capLabel[i.capability] ?? (/出图/.test(i.message) ? '出图' : /出片/.test(i.message) ? '出片' : /配音/.test(i.message) ? '配音' : null)).filter(Boolean))];
    const blockerNotes = [
      ...(grantIssues.length > 1 && grantCaps.length
        ? [`${grantCaps.join('、')}会把本作品的材料发往外部（云端生成），这部作品还没有授权。`]
        : grantIssues.map(i => i.message)),
      ...(reviewManual ? [reviewManual.message] : []),
      ...toolBlockers.map(i => i.message),
      ...(ffmpegNote ? [ffmpegNote] : [])
    ];

    const activePreset = kickoff.policies?.kickoff?.preset ?? null;
    const recommendedPreset = kickoff.recommendedPreset ?? 'managed_fast';
    const background = kickoff.policies?.planDefaults?.runMode === 'background';
    const offline = kickoff.policies?.kickoff?.localOnly === true;
    const grantNote = offline ? '继续仅使用本机素材，不向外部发送材料' : `并授权当前配置的模型/MCP 外发本项目材料${reviewManual ? '，实片审查改由当前 Agent 本机读片核验（host-evidence）' : ''}`;
    const PRESET_CARDS = [
      ['one_click_auto', `🚀 全自动导演${recommendedPreset === 'one_click_auto' ? '（推荐）' : ''} · 0 中途确认直出成片`, '全自动导演（one_click_auto）：授权与预算确认后 0 中途停顿，由 Agent 自动完成剧本、分镜、定妆、逐镜盲审与整片匿名观众盲看后交付成片（超限兜底镜头将在成片卡如实标出）'],
      ['managed_fast', `🎬 联合导演${recommendedPreset === 'managed_fast' ? '（推荐）' : ''} · 仅开拍前 1 次定调后自动出片`, '联合导演（managed_fast）：文字阶段自动推进，仅在批量下单视频前停 1 次确认角色定妆与画风，之后由 Agent 全自动拍完、整片盲看并交付成片'],
      ['precision_control', '🎛️ 专业制作 · 自由控制每步文字稿与逐镜采纳', '专业制作（precision_control）：每一步文字稿与镜头均由我手动采纳']
    ];
    const presetOption = ([id, label, desc], startNote = '') => ({
      label: label + (activePreset === id ? '（当前）' : ''),
      send: `我明确确认《${kickoff.title}》采用${desc}；${grantNote}。请调用 manage_project(action="kickoff_apply", projectId="${args.projectId}", preset="${id}", grantEffectiveDefaults=${!offline}, clearManualReview=true` +
        `${id === 'one_click_auto' && !plan ? ', initialPlan={ create: true, template: "auto", start: true }' : ''})${startNote}，然后就在这个对话里接着往下做。`
    });
    const localOnlyOption = {
      label: '🔒 完全离线保密（禁用云端，只用本地素材）',
      send: `我选择《${kickoff.title}》完全离线、禁用云端模型、只用本地素材，任何材料都不发往外部。请调用 manage_project(action="kickoff_apply", projectId="${args.projectId}", preset="${activePreset ?? 'managed_fast'}", localOnly=true)，再调用 open_workbench(projectId="${args.projectId}", tab="import") 让我导入图片和视频。`
    };
    const settingsOption = {
      label: '📂 先传剧本/素材，或细调设置（开局页）',
      send: `我手里已有剧本或角色/场景素材（或想先细调模型与画幅再开拍），先不要直接开跑。请调用 open_workbench(projectId="${args.projectId}", tab="kickoff") 打开《${kickoff.title}》的开局页，让我先上传剧本和素材再开始制作。`
    };
    const hasExistingWork = Boolean(doneEps || origCount || kickoff.firstEpisodeShots || previewCount || supCount);
    const tierLine = activePreset
      ? `当前协作节奏：${activePreset}${kickoff.policies?.kickoff?.localOnly ? ' · 只用本地素材' : ''}`
      : '确认下方模型授权与推进方式即可继续，之后随时可改。';

    if (plan && ['prepare', 'episode'].includes(plan.template) && ['draft', 'paused'].includes(plan.state)) {
      const resume = plan.state === 'paused';
      return { projectId: args.projectId, planId: plan.id, choiceCard: {
        title: plan.title, message: planSpecLine, reason: '这里只推进文字创作，出图和出片会在开拍前单独确认。',
        options: [
          { label: resume ? '继续创作' : '开始创作', send: '确认按上述任务上限继续文字创作。请调用 production_plan(projectId="' +
            args.projectId + '", planId="' + plan.id + '", action="confirm", controlAction="' + (resume ? 'resume' : 'start') + '", runner="chat")。' },
          { label: '先调整任务上限', send: '先暂停启动，帮我调整「' + plan.title + '」的任务上限。' }
        ]
      } };
    }
    if (hasPolicyBlockers) {
      const options = [];
      if (!ffmpegReady) {
        options.push({
          label: '🤖 让 Agent 自动安装 FFmpeg（免终端操作）',
          send: `我同意本机自动配置 FFmpeg 和 ffprobe，优先复用已有工具，缺少时自动安装。用这条原话作为 userConfirmation 并生成新 operationId，调用 manage_project(action="repair_tools", projectId="${args.projectId}", repairAction="install", tool="ffmpeg", method="auto")，确认 ffmpegReady=true 后再调用 complete_task(action="confirm_plan", projectId="${args.projectId}") 重新确认。`
        });
      }
      if (!toolBlockers.some(i => i.kind === 'tool')) {
        const startNote = plan?.state === 'draft'
          ? `，并立即调用 production_plan(projectId="${args.projectId}", planId="${plan.id}", action="confirm", controlAction="start", runner="chat") 启动制作单`
          : plan?.state === 'paused'
            ? `，并立即调用 production_plan(projectId="${args.projectId}", planId="${plan.id}", action="confirm", controlAction="resume", runner="chat") 恢复制作单`
            : '';
        for (const card of PRESET_CARDS) options.push(presetOption(card, startNote));
      }
      if (!ffmpegReady || toolBlockers.length) {
        options.push({
          label: '🔧 打开工作台一键配齐模型与 FFmpeg',
          send: `请调用 open_workbench(tab="settings") 打开「Agent 与媒体工具」（含 FFmpeg 自动安装/扫描与模型推荐配置），配置完成后再回到《${kickoff.title}》继续。`
        });
      }
      if (ffmpegReady && plan?.spec?.episode) {
        options.push({
          label: '🎬 先看 0 成本动态故事板预演（Animatic，零付费）',
          send: `在开始付费拍视频前，请先为《${kickoff.title}》第 ${plan.spec.episode} 集调用 compose_episode(projectId="${args.projectId}", episode=${plan.spec.episode}, mode="preview", animatic=true, wait=120) 生成 0 成本动态故事板预演（含运镜推拉、分镜场记卡、本机免费临时配音与字幕），并用 complete_task(action="submit_for_review") 发给我看片确认节奏，通过后再启动制作单。`
        });
      }
      if (!hasExistingWork) options.push(settingsOption);
      options.push(changeModels);
      if (!hasExistingWork) options.push(localOnlyOption);
      return {
        projectId: args.projectId,
        ...(plan && { planId: plan.id }),
        workbench: workbenchLink({ projectId: args.projectId }),
        ...(!plan && { mayContinueWriting: true }),
        choiceCard: {
          title: plan ? `${plan.title} · 确认授权并启动` : (hasExistingWork ? `《${kickoff.title}》· 确认模型授权继续` : `《${kickoff.title}》· 确认开局配置`),
          message: [planSpecLine, inventoryLine, tierLine, modelsLine, ...blockerNotes].filter(Boolean).join('\n'),
          reason: hasExistingWork
            ? '将沿用当前已有分镜与素材继续制作（不覆盖、不重画）；如需离线或细调参数，直接回复 Agent 即可。'
            : '也可以直接回复 Agent 说明你想怎么拍、要不要换模型或上传已有剧本/素材。',
          options
        }
      };
    }

    if (statusRes?.status?.reason === 'calibration_required' && plan) {
      const assets = kickoff.assets ?? [];
      const charCount = assets.filter(a => a.type === 'character').length;
      const scenes = assets.filter(a => a.type === 'scene');
      const viewCount = scenes.reduce((n, s) => n + (Array.isArray(s.views) ? s.views.length : 0), 0);
      const vidChain = kickoff.routing?.effective?.video?.chain ?? '未配置';
      const imgChain = kickoff.routing?.effective?.image?.chain ?? '未配置';
      const previews = Array.isArray(kickoff.visualPreviews) ? kickoff.visualPreviews : [];
      const isVisualLock = statusRes?.status?.calibrationMode === 'visual_lock' || previews.length > 0;
      const shotCount = kickoff.firstEpisodeShots || planEstimate?.pendingShots || 0;
      const tierRep = kickoff.firstEpisodeTierReport ?? null;
      const estMin = tierRep?.estimatedVideoCalls?.min ?? planEstimate?.videoCallsMin ?? shotCount;
      const estMax = tierRep?.estimatedVideoCalls?.max ?? planEstimate?.videoCallsMax ?? Math.max(shotCount, Math.ceil(shotCount * 1.5));
      const budgetLine = tierRep?.totalShots
        ? `预算白盒：第 1 集${tierRep.summaryLine}${previews.length ? `（已就绪定妆/场景图 ${previews.length} 张）` : ''}。`
        : shotCount
          ? `预算白盒：第 1 集共 ${shotCount} 镜，预计调用视频模型 ${estMin}–${estMax} 次${previews.length ? `（已就绪定妆/场景图 ${previews.length} 张）` : ''}。`
          : null;
      const multiModelLine = kickoff.policies?.planDefaults?.multiModelRouting
        ? '多模型智能路由已开启：按镜头风险自动推荐最优模型。'
        : null;
      return {
        projectId: args.projectId,
        planId: plan.id,
        workbench: workbenchLink({ projectId: args.projectId }),
        choiceCard: {
          title: isVisualLock ? `《${kickoff.title}》· 开拍前看一眼角色定妆与画风` : `《${kickoff.title}》· 开拍前看一眼角色和画风`,
          message: [
            isVisualLock
              ? `已准备好 ${previews.length} 张角色定妆/场景图、导演视听总纲与第 1 集分镜（${charCount} 个角色、${scenes.length} 个场景、${viewCount} 个分机位），视频尚未下单。`
              : `文字大纲、导演视听总纲、${charCount} 个角色、${scenes.length} 个场景（共 ${viewCount} 个分机位）及第 1 集分镜已筹备完成。`,
            budgetLine,
            `当前出图：${imgChain} ｜ 出片：${vidChain}。`,
            multiModelLine
          ].filter(Boolean).join('\n'),
          reason: '这是开拍前唯一一次停下来；确认脸型、画风与预算后，就在这个对话里全自动把整部剧做完。',
          ...(previews.length ? { previews } : {}),
          options: [
            {
              label: isVisualLock ? '✅ 角色和画风满意，全自动开拍' : '✅ 就按这样开拍',
              send: `我已看过角色和画风，请调用 manage_project(action="kickoff_apply", projectId="${args.projectId}", calibrate=true, runSampleShot=false) 放行，然后就在这个对话里连续制作第 1 集及后续全集。`
            },
            {
              label: '🎞 先看 0 费用动态故事板（Animatic 预演节奏）',
              send: `请先调用 compose_episode(projectId="${args.projectId}", episode=1, mode="preview", animatic=true) 合成第 1 集零视频费动态故事板（Animatic），并用 complete_task(action="submit_for_review") 发给我预看节奏，暂时不要下单视频。`
            },
            {
              label: '🎬 先试拍第 1 镜看看动态',
              send: `我已看过角色和画风，请调用 manage_project(action="kickoff_apply", projectId="${args.projectId}", calibrate=true, runSampleShot=true) 启动第 1 集并先试拍第 1 镜供我查看，然后在这个对话里继续。`
            },
            {
              label: '🎛 打开工作台调整（重画定妆 / 换模型 / 改设定）',
              send: `请调用 open_workbench(projectId="${args.projectId}") 打开《${kickoff.title}》的制作单与「开拍前细粒度校准」面板，我先挑选具体模型与角色/机位设定。`
            }
          ]
        }
      };
    }

    if (plan && ['draft', 'paused'].includes(plan.state)) {
      const verb = plan.state === 'paused' ? '恢复' : '启动';
      const controlAction = plan.state === 'paused' ? 'resume' : 'start';
      const pre = statusRes?.preShootChecks ?? null;
      const preWarnings = [];
      if (pre) {
        const fixCount = (pre.boardErrors ?? 0) + (pre.promptErrors ?? 0) + (pre.gateErrors ?? 0);
        const pendingGates = pre.gatePendingSeqs?.length ?? 0;
        if (pre.boardWaived) {
          preWarnings.push('这版分镜的开拍前文字检查已由你放行。改版后会重新检查。');
        } else if (fixCount || pendingGates || (pre.gateWarnings ?? 0) > 0) {
          preWarnings.push(`⚠️ 开拍前提示：当前分镜/提示词仍有 ${fixCount} 项错误、${pre.gateWarnings ?? 0} 条文字关告警及 ${pendingGates} 镜必过文字关待核对；启动后将先自动修复并通过文字关，不会带错直接出片。`);
        }
        if (pre.acceptedHasErrors) {
          preWarnings.push('⚠️ 工作台当前已采纳分镜仍有旧版报错；修复完成的新版须送审并由你点「采纳」后，工作台报错才会替换清零。');
        }
      }
      return {
        projectId: args.projectId,
        planId: plan.id,
        workbench: workbenchLink({ projectId: args.projectId }),
        choiceCard: {
          title: `${plan.title} · 确认${verb}`,
          message: [planSpecLine, modelsLine, ...preWarnings].filter(Boolean).join('\n'),
          reason: background
            ? '你在高级设置里选了后台挂机：会另开一个 Cindy 任务自动跑；也可以改回在这个对话里做。'
            : '启动后就在这个对话里连续制作，只在所选协作节奏的确认节点停下来问你；若对话停下，发送「继续」即可接着推进。',
          options: [
            ...(background ? [{
              label: `确认并${verb}（后台挂机，独立短上下文任务更省 Token）`,
              send: `我明确确认制作单「${plan.title}」（planId: ${plan.id}）的范围、额度与音轨配置，请调用 production_plan(projectId="${args.projectId}", planId="${plan.id}", action="confirm", controlAction="${controlAction}", runner="cindy") ${verb}后台托管制作。`
            }] : []),
            {
              label: `确认并${verb}（就在这个对话里连续制作）`,
              send: `我明确确认制作单「${plan.title}」（planId: ${plan.id}）的范围、额度与音轨配置，请调用 production_plan(projectId="${args.projectId}", planId="${plan.id}", action="confirm", controlAction="${controlAction}", runner="chat") ${verb}，然后就在这个对话里按返回的下一步连续推进（逐镜出图出片、wait_result 异步等待与审片优先派独立短上下文子 Agent 执行并只回精简回执，主会话勿读帧图或原地轮询），不要另开任务。`
            },
            ...(plan.spec?.episode ? [{
              label: '🎬 先看 0 成本动态故事板预演（Animatic，零付费）',
              send: `在开始付费拍视频前，请先为《${kickoff.title}》第 ${plan.spec.episode} 集调用 compose_episode(projectId="${args.projectId}", episode=${plan.spec.episode}, mode="preview", animatic=true, wait=120) 生成 0 成本动态故事板预演（含运镜推拉、分镜场记卡、本机免费临时配音与字幕），并用 complete_task(action="submit_for_review") 发给我看片确认节奏，通过后再启动制作单。`
            }] : []),
            changeModels,
            {
              label: '去工作台调整范围/额度',
              send: `请调用 open_workbench(projectId="${args.projectId}") 打开《${kickoff.title}》的制作单工作台，我先调整范围与额度。`
            }
          ]
        }
      };
    }
    const reasonText = hasExistingWork
      ? '确认授权与推进方式后，立即沿用当前已有分镜与素材在对话里继续（不覆盖也不重画）。'
      : '也可以直接回复 Agent 说明你想怎么拍、要不要换模型或上传已有剧本/素材。';
    return {
      projectId: args.projectId,
      workbench: workbenchLink({ projectId: args.projectId }),
      ...(!plan && { mayContinueWriting: true }),
      choiceCard: {
        title: hasExistingWork
          ? `《${kickoff.title}》· 确认授权并继续制作`
          : (activePreset ? `《${kickoff.title}》· 确认开局配置` : `《${kickoff.title}》· 选择协作节奏开始`),
        message: [planSpecLine, inventoryLine, tierLine, modelsLine].filter(Boolean).join('\n'),
        reason: reasonText,
        options: hasExistingWork
          ? [...PRESET_CARDS.map(card => presetOption(card)), changeModels]
          : [...PRESET_CARDS.map(card => presetOption(card)), settingsOption, changeModels, localOnlyOption]
      }
    };
  }
  if (args.action === 'show_choices') {
    if (['taskId','leaseToken','inputBase','content','versionId','type'].some(key => Object.hasOwn(args, key)))
      throw new ProjectError('INVALID', '选择下一步只需作品、集数、镜头与可选计划。');
    const exhausted = useCases.shotExhaustChoices?.(args, caller);
    if (exhausted) return exhausted;
    const shot = useCases.getShotMedia(args, caller);
    const prep = shot.preparation;
    if (!prep?.options?.length) return { projectId: args.projectId, guidance: prep || { owner: 'agent', message: '镜头参考图状态已变化，重新准备当前镜头。', tool: 'prepare_generation' } };
    return { projectId: args.projectId, choiceCard: { title: (prep.label === '定妆照' ? prep.asset + ' · 定妆照' : '第 ' + args.episode + ' 集 · 第 ' + shot.seq + ' 镜试拍'), message: prep.message,
      reason: prep.route?.reason, ...(prep.options.some(o => o.consent) && { prompt: prep.permission.prompt, permission: prep.permission }), options: prep.options } };
  }
  let receipt;
  let reference;
  if (args.action === 'submit_for_review') {
    if (['taskId','leaseToken','inputBase','content'].some(key => Object.hasOwn(args, key)))
      throw new ProjectError('INVALID', '送审已保存版本须给 items，或给 type 与 versionId / versionIds；领取的任务请按租约交回');
    const providedModes = [args.items != null, args.versionIds != null, args.versionId != null].filter(Boolean).length;
    if (providedModes !== 1)
      throw new ProjectError('INVALID', 'items、versionIds 与 versionId 须三选一');
    let entries;
    if (args.items != null) {
      if (args.type != null) throw new ProjectError('INVALID', '传入 items 时无需再传顶层 type，请在每项中填写 type');
      const raw = Array.isArray(args.items) ? args.items : [];
      const seen = new Set();
      entries = [];
      for (const entry of raw) {
        if (!['content', 'media'].includes(entry?.type) || typeof entry?.versionId !== 'string' || !entry.versionId.trim())
          throw new ProjectError('INVALID', 'items 每项须包含有效的 type（content 或 media）与 versionId');
        const vid = entry.versionId.trim();
        const k = `${entry.type}:${vid}`;
        if (seen.has(k)) continue;
        seen.add(k);
        entries.push({ type: entry.type, versionId: vid });
      }
    } else {
      if (!['content', 'media'].includes(args.type))
        throw new ProjectError('INVALID', '送审已保存版本须给有效的 type（content 或 media）');
      const ids = args.versionIds != null
        ? (Array.isArray(args.versionIds) ? [...new Set(args.versionIds.filter(v => typeof v === 'string' && v.trim()).map(v => v.trim()))] : [])
        : (typeof args.versionId === 'string' && args.versionId.trim() ? [args.versionId.trim()] : []);
      entries = ids.map(versionId => ({ type: args.type, versionId }));
    }
    if (!entries.length || entries.length > 50)
      throw new ProjectError('INVALID', '送审已保存版本须给有效的 1–50 个待审版本');
    receipt = { projectId: args.projectId };
    if (entries.length > 1) {
      const card = useCases.resultBatchCard({ projectId: args.projectId, items: entries, requireCleanStoryboard: args.allowWarnings !== true });
      for (const c of card.items) {
        if (c.state !== 'candidate')
          throw new ProjectError('CONFLICT', `「${c.title}」只有待审候选可以提交审核，当前状态为 ${c.state}`);
      }
      for (const entry of entries) useCases.markReviewSubmitted({ projectId: args.projectId, type: entry.type, versionId: entry.versionId }, caller);
      const slimBatch = { ...card, items: card.items.map(slimReviewItem) };
      return { ...receipt, ...reviewGuidance(card), resultCard: { ...slimBatch, workbench: workbenchLink({ projectId: args.projectId, type: card.items[0].type, versionId: card.versionId }) } };
    }
    reference = { projectId: args.projectId, type: entries[0].type, versionId: entries[0].versionId };
  } else {
    if (args.action != null || args.versionId != null || args.versionIds != null || args.items != null || args.type != null)
      throw new ProjectError('INVALID', '已有版本送审使用 action=submit_for_review');
    receipt = useCases.completeTask(args, caller);
    if (receipt.autoApproved || receipt.checksFailed) return receipt;
    reference = { projectId: receipt.projectId, type: 'content', versionId: receipt.revision.id };
  }
  const card = useCases.resultCard({ ...reference, requireCleanStoryboard: args.action === 'submit_for_review' && args.allowWarnings !== true });
  if (args.action === 'submit_for_review' && card.state !== 'candidate')
    throw new ProjectError('CONFLICT', '只有待审候选可以提交审核，当前状态为 ' + card.state);
  if (card.state === 'candidate') useCases.markReviewSubmitted(reference, caller);
  return { ...receipt, ...reviewGuidance(card), resultCard: { ...slimReviewItem(card), workbench: workbenchLink(reference) } };
}
