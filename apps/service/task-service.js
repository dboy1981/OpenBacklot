// Host discovery/reporting and task lease lifecycle extracted from usecases.js.
import { preferenceContext } from '../../packages/project/preferences.js';
import fs from 'node:fs';
import path from 'node:path';
import { ProjectError, targetInfo } from '../../packages/project/index.js';
import { cleanCatalog, cleanMcpCapabilities, cleanMcpServer } from './routing.js';
import { pendingWarnings } from './board-warnings.js';
import { CONTENT_KINDS, KIND_LABEL, requireReviewableStoryboard } from './content.js';

export function describeHost(host) {
  const v = host.verified ?? {};
  const level = v.delivery ? 'delivery' : v.report ? 'report' : v.discovery ? 'discovery' : 'none';
  const advice = {
    none: '尚未连接：在宿主中登记 MCP 并启动一次会话',
    discovery: '只验证了 MCP 发现：请回到宿主会话继续，让 Agent 调用 report_host 并领取任务',
    report: '已握手，尚未交付任务：在网页发起任务后回到宿主领取',
    delivery: '已在本机完成过任务交付'
  }[level];
  return {
    name: host.name, created: host.created, client: host.handshake?.client ?? null,
    protocolVersion: host.handshake?.protocolVersion ?? null, report: host.report ?? null, verified: v, level, advice
  };
}

export function createTaskService({
  workspace, handle, routing, runner, plans, content, resolveFor, effective,
  matchingPreferences, onlineHosts, hostName, revisionView, need, episodeOf, optionalId, text, now,
  onHostReport = null
}) {
  // Each waiting state names its reason and the next step for the person reading it.
  function explain(task, projectId) {
    const late = task.receipts.filter(r => r.status === 'late' && r.revisionState === 'candidate').length;
    const review = late ? { lateReceipts: late, message: `有 ${late} 份租约过期后的回执，已存为候选待核对，不会覆盖已采纳稿` } : null;
    let waiting = null;
    if (task.status === 'queued' && task.assignee) {
      const online = onlineHosts().includes(task.assignee);
      waiting = online
        ? { reason: 'waiting_claim', message: `指定由 ${task.assignee} 处理，它在线，等待领取`, nextStep: `在 ${task.assignee} 的会话中让 Agent 调用 claim_task` }
        : {
            reason: 'waiting_host', message: `指定由 ${task.assignee} 处理，它目前不在线，任务已保存`,
            nextStep: `回到 ${task.assignee} 的会话，说“领取 OpenBacklot 任务”；或在“Agent 与媒体工具”改选默认创作 Agent`
          };
    } else if (task.status === 'queued') {
      const hosts = onlineHosts();
      waiting = hosts.length
        ? { reason: 'waiting_claim', message: `宿主 ${hosts.join('、')} 在线，等待领取`, nextStep: '在宿主会话中让 Agent 调用 claim_task' }
        : {
            reason: 'waiting_host', message: '没有在线的宿主 Agent，任务已保存，宿主上线后可领取',
            nextStep: '回到宿主会话（如 Claude Code），说“领取 OpenBacklot 任务”；Agent 会调用 list_tasks 与 claim_task'
          };
    } else if (task.status === 'claimed') {
      waiting = {
        reason: 'in_progress', message: `${hostName(task.lease.holder)} 正在处理（第 ${task.lease.attempt} 次领取）`,
        nextStep: '租约到 ' + task.lease.expires + ' 前未交回会重新开放领取'
      };
    } else if (task.status === 'waiting_author') {
      waiting = task.inputIsCurrent
        ? { reason: 'waiting_author', message: 'Agent 已交稿，等待你采纳', nextStep: '在候选中对照并采纳，或取消任务' }
        : { reason: 'waiting_author', message: '交稿基于任务开始时的版本，之后已有新采纳稿', nextStep: '对照后重新发起任务，或直接在网页修改' };
    }
    if (projectId) waiting = runner().taskWaiting(projectId, task) || waiting;
    return { ...task, episode: targetInfo(task.target).episode ?? (task.target.match(/E(\d+)/) ? Number(task.target.match(/E(\d+)/)[1]) : null), waiting, review };
  }

  return {
    explain,
    // Verification levels: discovery (initialize + tools/list), report (report_host), delivery (a task receipt accepted).
    recordDiscovery(caller, step, params = {}) {
      if (caller?.kind !== 'host') return;
      const at = new Date(now()).toISOString();
      workspace.recordHost(hostName(caller.actor), host => {
        host.verified ??= {};
        if (step === 'initialize') {
          host.handshake = {
            client: params.clientInfo ?? null, protocolVersion: params.protocolVersion ?? null,
            clientCapabilities: Object.keys(params.capabilities ?? {}),
            boardWarningReview: params.capabilities?.experimental?.['openbacklot/board-warning-review']?.version === 1, at
          };
        }
        if (step === 'tools/list' && host.handshake) host.verified.discovery ??= at;
      });
    },
    reportHost(input, caller) {
      if (caller?.kind !== 'host') throw new ProjectError('FORBIDDEN', '只有宿主可以上报能力');
      const list = (v, name) => {
        need(v == null || (Array.isArray(v) && v.length <= 20 && v.every(x => typeof x === 'string' && x.length <= 40)), name + ' 须为字符串数组');
        return v ?? [];
      };
      const supports = input.supports ?? {};
      need(typeof supports === 'object' && !Array.isArray(supports), 'supports 须为对象');
      const flags = ['sessionClaim', 'autoClaim', 'query', 'cancel'];
      need(Object.keys(supports).every(k => flags.includes(k) && typeof supports[k] === 'boolean'), 'supports 只接受 ' + flags.join('/') + ' 的布尔值');
      need(['local', 'cloud', undefined].includes(input.executionLocation), 'executionLocation 须为 local 或 cloud');
      need(input.profile == null || (typeof input.profile === 'string' && input.profile.length <= 80), 'profile 过长');
      const report = {
        host: input.host == null ? null : String(input.host).slice(0, 80),
        profile: input.profile ?? null, executionLocation: input.executionLocation ?? null,
        mediaInput: list(input.mediaInput, 'mediaInput'), mediaOutput: list(input.mediaOutput, 'mediaOutput'),
        supports: Object.fromEntries(flags.map(k => [k, supports[k] === true])), at: new Date(now()).toISOString()
      };
      const catalog = input.catalog == null ? null : cleanCatalog(input.catalog);
      const mcpCatalog = input.mcpCapabilities == null ? null : cleanMcpCapabilities(input.mcpCapabilities);
      const mcpServer = mcpCatalog ? cleanMcpServer(input.mcpServer ?? input.mcpCapabilities?.server ?? 'mivo-tool') : null;
      const host = workspace.recordHost(hostName(caller.actor), h => { h.report = report; h.verified ??= {}; h.verified.report = report.at; });
      if (!host) throw new ProjectError('UNAUTHORIZED', '宿主凭据已撤销');
      if (catalog) routing.setCatalog(hostName(caller.actor), catalog);
      if (mcpCatalog) routing.setMcpCatalog(mcpServer, mcpCatalog, caller.actor);
      const session = onHostReport?.(caller, input) ?? null;
      return { ...describeHost(host), catalog: routing.catalogs()[hostName(caller.actor)] ?? {}, mcpCatalogs: routing.mcpCatalogs(), ...(session ? { sessionId: session.sessionId } : {}) };
    },
    listHosts() {
      return workspace.hosts().filter(h => !h.revoked).map(describeHost);
    },
    createTask(input, caller) {
      const project = handle(input.projectId);
      // Web tasks go to the selected writing Agent; none selected means any host may claim.
      const agent = resolveFor(project, 'agent');
      const kind = input.kind ?? 'board';
      need(kind === 'board' || CONTENT_KINDS.includes(kind), 'kind 须为 ' + CONTENT_KINDS.join(' / '));
      const episodic = kind === 'board' || !['outline', 'assets'].includes(kind);
      const task = project.createTask({
        kind, episode: episodic ? episodeOf(input) : null, instructions: input.instructions, actor: caller?.actor ?? null,
        skipPreferences: input.skipPreferences === true, assignee: agent.ok && agent.route ? agent.route.host : null
      });
      const projectId = project.manifest.projectId;
      if (caller?.canApprove && task.assignee === 'cindy' && task.createdBy === 'user:web') runner().dispatchTask(projectId, task);
      return { projectId, ...explain(task, projectId) };
    },
    dispatchTask(input, caller) {
      if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', '请从工作台继续派发本任务');
      const task = handle(input.projectId).task(input.taskId);
      runner().dispatchTask(input.projectId, task, true);
      return explain(task, input.projectId);
    },
    listTasks(input, caller) {
      const status = input.status ?? 'all';
      need(['all', 'open'].includes(status), 'status 须为 all 或 open');
      // Hosts may ask across every available work in the workspace.
      const ids = input.projectId ? [input.projectId]
        : workspace.projects().filter(p => fs.existsSync(path.join(p.path, 'openbacklot.json'))).map(p => p.id);
      const out = [];
      const runs = [];
      const runnerApi = runner();
      for (const projectId of ids) {
        let project;
        try { project = handle(projectId); } catch (error) { if (input.projectId) throw error; continue; }
        plans.tick(project, caller);
        for (const task of project.tasks({ open: status === 'open' })) {
          out.push({ projectId, projectTitle: project.manifest.title, ...explain(task, projectId) });
        }
        if (runnerApi?.activeRuns) {
          for (const run of runnerApi.activeRuns(projectId, caller)) {
            runs.push({ projectId, projectTitle: project.manifest.title, ...run });
          }
        }
      }
      return { tasks: out, runs, hostsOnline: onlineHosts() };
    },
    getTask(input) {
      const project = handle(input.projectId);
      return { projectId: project.manifest.projectId, ...explain(project.task(input.taskId), input.projectId) };
    },
    claimTask(input, caller) {
      if (caller?.kind !== 'host') throw new ProjectError('FORBIDDEN', '只有宿主 Agent 可以领取任务');
      const project = handle(input.projectId);
      plans.tick(project, caller);
      const claim = project.claimTask(input.taskId ?? null, {
        holder: caller.actor, leaseSeconds: input.leaseSeconds,
        snapshot: effective(project), preferencesFor: kind => matchingPreferences(project, kind),
        takeover: input.takeover === true
      });
      if (!claim) return { projectId: project.manifest.projectId, task: null, message: '没有可领取的任务' };
      const base = claim.task.inputBase ? project.revision(claim.task.inputBase) : null;
      const kind = claim.task.kind;
      const episode = targetInfo(claim.task.target).episode;
      const structured = CONTENT_KINDS.includes(kind);
      const knownRevisions = Array.isArray(input.knownRevisions) ? input.knownRevisions : null;
      const knownSet = knownRevisions ? new Set(knownRevisions) : null;
      const originals = project.originals().map(o => knownSet?.has(o.id)
        ? { name: o.target.slice('01-原稿/'.length), revisionId: o.id, digest: o.digest, unchanged: true, locked: true }
        : { name: o.target.slice('01-原稿/'.length), revisionId: o.id, digest: o.digest, content: text(o.bytes) });
      return {
        projectId: project.manifest.projectId, task: explain(claim.task),
        leaseToken: claim.leaseToken, attempt: claim.attempt, leaseExpires: claim.leaseExpires,
        context: {
          ...preferenceContext(claim.task.preferences), kind, label: KIND_LABEL[kind] ?? '分镜（旧格式 Markdown）', episode,
          inputBase: claim.task.inputBase, inputContent: base ? text(base.bytes) : null, instructions: claim.task.instructions,
          ...(structured ? {
            related: content.context(project, kind, episode, { knownRevisions }),
            guide: `get_writing_guide(kind="${kind}", projectId="${input.projectId}", taskId="${claim.task.id}") 提供本轮偏好、输出结构与规则；交稿内容${kind === 'episode' ? '为剧本全文' : '为符合输出结构的 JSON 文本'}`
          } : {}),
          // Author originals are locked and quoted verbatim; dialogue must match them.
          originals
        },
        next: '完成后调用 complete_task，带 taskId、leaseToken、inputBase 和交稿全文；耗时较长时用 manage_tasks(action="renew") 续租'
      };
    },
    manageTasks(input, caller) {
      const action = input.action ?? 'list';
      if (action === 'list') return this.listTasks(input, caller);
      if (action === 'claim') return this.claimTask(input, caller);
      if (action === 'renew') return this.renewTask(input, caller);
      if (action === 'release') return this.releaseTask(input, caller);
      throw new ProjectError('INVALID', 'action 须为 list / claim / renew / release');
    },
    renewTask(input, caller) {
      const project = handle(input.projectId);
      const result = project.renewTask(input.taskId, { holder: caller?.actor, leaseToken: input.leaseToken, leaseSeconds: input.leaseSeconds });
      return { projectId: project.manifest.projectId, task: explain(result.task), leaseExpires: result.leaseExpires };
    },
    releaseTask(input, caller) {
      const project = handle(input.projectId);
      return { projectId: project.manifest.projectId, ...explain(project.releaseTask(input.taskId, { holder: caller?.actor, leaseToken: input.leaseToken })) };
    },
    completeTask(input, caller) {
      if (caller?.kind !== 'host') throw new ProjectError('FORBIDDEN', '只有宿主 Agent 可以交回回执');
      const project = handle(input.projectId);
      const task = project.task(input.taskId);
      const inputBase = optionalId(input.inputBase, 'inputBase');
      const hasPatchOps = input.patchOps && typeof input.patchOps === 'object' && !Array.isArray(input.patchOps);
      let bytes;
      if (hasPatchOps && (input.content == null || input.content === '')) {
        const baseId = inputBase ?? task.inputBase;
        const baseRev = baseId ? project.revision(baseId) : null;
        if (!baseRev) throw new ProjectError('CONFLICT', 'patchOps 需要有效的基准版本（inputBase），首次写稿请传完整 content');
        const patched = content.applyTaskPatchOps(task.kind, baseRev.bytes, input.patchOps);
        if (CONTENT_KINDS.includes(task.kind)) {
          bytes = content.encode(project, task.kind, targetInfo(task.target).episode, patched).bytes;
        } else {
          bytes = Buffer.from(patched.text ?? JSON.stringify(patched.value, null, 2) + '\n', 'utf8');
        }
        need(bytes.length <= 2 * 1024 * 1024, '交稿文本不能超过 2 MB');
      } else {
        need(typeof input.content === 'string' && input.content.length, 'content 须为非空文本（或传 patchOps 增量交回）');
        need(Buffer.byteLength(input.content) <= 2 * 1024 * 1024, '交稿文本不能超过 2 MB');
        // Structured kinds are validated and normalized before they become a candidate.
        bytes = Buffer.from(input.content, 'utf8');
        if (CONTENT_KINDS.includes(task.kind)) {
          let parsed = null;
          if (task.kind !== 'episode') { try { parsed = JSON.parse(input.content); } catch { throw new ProjectError('INVALID', `交稿须为${KIND_LABEL[task.kind]}的 JSON 文本`); } }
          else { try { const j = JSON.parse(input.content); if (j && typeof j.script === 'string') parsed = j; } catch {} }
          bytes = content.encode(project, task.kind, targetInfo(task.target).episode, task.kind === 'episode' ? (parsed ? { value: parsed } : { text: input.content }) : { value: parsed }).bytes;
        }
      }
      const result = project.completeTask(input.taskId, {
        holder: caller.actor, leaseToken: input.leaseToken,
        inputBase, bytes,
        validate: task.kind === 'storyboard' ? () => requireReviewableStoryboard(content.checks(project, task.kind, targetInfo(task.target).episode, { value: JSON.parse(bytes) })) : undefined,
        operationId: input.operationId ?? undefined
      });
      const revisionId = result.revision;
      let autoApproved = false;
      let checksFailed = false;
      let failedChecks = null;
      let planId = null;
      if (result.receipt === 'accepted') {
        workspace.recordHost(hostName(caller.actor), h => { h.verified ??= {}; h.verified.delivery ??= new Date(now()).toISOString(); });
        const ownerPlanId = typeof task.createdBy === 'string' && task.createdBy.startsWith('plan:') ? task.createdBy.slice(5) : null;
        let ownerPlan = null;
        if (ownerPlanId) {
          try { ownerPlan = project.plans.plan(ownerPlanId); } catch {}
        }
        if (ownerPlan?.state === 'running') planId = ownerPlan.id;
        const planAutoAdvance = Boolean(ownerPlan?.state === 'running' && (ownerPlan.spec?.autoAdvance || project.automationOptions().autoAdvance));
        const revState = project.view(task.target).revisions.find(r => r.id === revisionId)?.state;
        if (revState === 'accepted') {
          autoApproved = true;
        } else if (revState === 'candidate') {
          const auto = content.autoApprove(project, revisionId, caller, { planAutoAdvance });
          if (auto?.approved) {
            autoApproved = true;
            if (task.kind === 'assets') content.syncStoryboardTags?.(project, { actor: caller?.actor || 'agent:one-click-auto' });
          } else if (auto?.checksFailed) {
            checksFailed = true;
            failedChecks = content.getRevisionContent(project, revisionId)?.checks ?? null;
          }
        }
        let chainedPlan = null;
        if (autoApproved) {
          try { plans.tick(project, caller); } catch {}
          if (ownerPlanId) {
            try {
              const latestPlan = project.plans.plan(ownerPlanId);
              if (latestPlan?.spec?.chainedPlanId) chainedPlan = project.plans.plan(latestPlan.spec.chainedPlanId);
            } catch {}
          }
        }
        if (chainedPlan) planId = chainedPlan.id;
      }
      if (!autoApproved && task.kind === 'storyboard' && result.receipt === 'accepted') {
        const report = failedChecks ?? content.getRevisionContent(project, revisionId).checks;
        if (pendingWarnings(report).length) { failedChecks = report; checksFailed = true; }
      }
      const freshTask = project.task(input.taskId);
      return {
        projectId: project.manifest.projectId,
        receipt: result.receipt,
        revision: revisionView(project, revisionId),
        task: explain(freshTask, input.projectId),
        ...(autoApproved && { autoApproved: true }),
        ...(checksFailed && { autoApproved: false, checksFailed: true, checks: failedChecks, episode: targetInfo(task.target).episode }),
        ...(planId && { planId })
      };
    },
    cancelTask(input, caller) {
      if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', '只有作品的用户可以取消任务');
      const project = handle(input.projectId);
      const cancelled = project.cancelTask(input.taskId, { actor: caller.actor });
      try { runner()?.cancelRun?.(input.projectId, 'task:' + input.taskId); } catch {}
      return { projectId: project.manifest.projectId, ...explain(cancelled, input.projectId) };
    }
  };
}
