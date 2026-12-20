// Project lifecycle (create/open/move/delete), preferences, and feedback learning suggestions.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createProject, openProject, ProjectError, PROJECT_SPECIALTIES, EDIT_SPECIALTIES, PROJECT_TEMPLATES } from '../../packages/project/index.js';
import { feedbackSuggestions, promotionSuggestions } from '../../packages/project/preference-suggestions.js';
import { preferenceStage, preferenceStages } from '../../packages/project/preferences.js';
import { ruleKey } from './feedback-learning.js';

export function createProjectStore({
  workspace, routing, handles, moving, handle, describe, register, checkLocation,
  folderName, freeChild, inside, need, userOnly, now, busyEditing = () => false
}) {
  function preferenceList(project) {
    return [
      ...project.preferences.list().map(p => ({ ...p, scope: 'project' })),
      ...routing.preferences.list().map(p => ({ ...p, scope: 'global' }))
    ];
  }

  function listSuggestions(project) {
    if (!project.suggestions.enabled()) return { enabled: false, items: [] };
    const saved = preferenceList(project);
    const dismissed = project.suggestions.dismissed();
    const globals = saved.filter(p => p.scope === 'global');
    const feedback = feedbackSuggestions(project.manifest.projectId, project.suggestions.rows())
      .filter(g => !saved.some(p => p.stage === g.stage && p.rule === g.rule && !p.condition));
    const promotions = promotionSuggestions(project, workspace.projects(), globals);
    const items = [...feedback, ...promotions].filter(g => !dismissed.has(g.id));
    const known = new Set([...saved, ...feedback].map(ruleKey));
    const handled = project.suggestions.handledEvidence();
    for (const analysis of project.suggestions.analyses()) for (const item of analysis.items) {
      if (dismissed.has(item.id) || known.has(ruleKey(item)) || item.evidence.every(e => handled.has(e.id))) continue;
      known.add(ruleKey(item)); items.push(item);
    }
    return { enabled: true, items, analysis: routing.feedback.status(project.manifest.projectId) };
  }

  function matchingPreferences(project, kind) {
    const stage = preferenceStage(kind);
    const seen = new Set();
    return preferenceList(project).filter(p => p.enabled && (p.stage === 'all' || p.stage === stage)).flatMap(p => {
      const key = JSON.stringify([p.rule, p.condition]);
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ id: p.id, scope: p.scope, version: p.version, rule: p.rule, condition: p.condition, stage: p.stage }];
    });
  }

  function savePreference(input, caller) {
    const project = handle(input.projectId);
    if (!['project', 'global'].includes(input.scope)) throw new ProjectError('INVALID', '请选择本作品或本机全局');
    if (!caller?.canApprove && !(caller?.kind === 'host' && input.expectedVersion === 0 && input.enabled === true &&
      typeof input.userConfirmation === 'string' && input.userConfirmation.trim() && input.userConfirmation.length <= 4000)) {
      throw new ProjectError('FORBIDDEN', '保存需要用户明确指定偏好内容及范围，修改已有偏好请在工作台操作');
    }
    const store = input.scope === 'project' ? project.preferences : routing.preferences;
    return { ...store.save(input, caller.actor), scope: input.scope };
  }

  // Lightweight hint for get_plan when there are unconfirmed suggestions or enough independent feedback to analyze.
  function feedbackHint(project) {
    if (!project.suggestions.enabled()) return null;
    const status = routing.feedback.status(project.manifest.projectId);
    if (status && status.phase !== 'done') return null;
    const { items } = listSuggestions(project);
    if (items.length > 0) {
      return { count: items.length, kind: 'suggestions', summary: `有 ${items.length} 条待确认的创作偏好建议` };
    }
    const preview = routing.feedback.preview(project, []);
    if (preview.rows.length >= 2) {
      return { count: preview.rows.length, kind: 'preview', summary: `有 ${preview.rows.length} 条独立反馈可整理为创作偏好` };
    }
    return null;
  }

  return {
    preferenceList, listSuggestions, matchingPreferences, savePreference, feedbackHint,
    listProjects() {
      return workspace.projects()
        .map(p => ({
          projectId: p.id, title: p.title, path: p.path, opened: p.opened, ...(p.mode==='edit' && {mode:p.mode}),
          ...((p.mode==='edit' ? EDIT_SPECIALTIES.includes(p.specialty) : p.specialty==='comic') && {specialty:p.specialty}),
          ...(p.mode==='edit' && PROJECT_TEMPLATES.includes(p.template) && {template:p.template}),
          lastActiveAt: p.lastActiveAt ?? p.opened ?? null,
          ...(p.checkpointSummary ? { checkpointSummary: p.checkpointSummary } : {}),
          ...(p.checkpointSource ? { checkpointSource: p.checkpointSource } : {}),
          ...(p.activePlan ? { activePlan: p.activePlan } : {}),
          available: fs.existsSync(path.join(p.path, 'openbacklot.json'))
        }))
        .sort((a, b) => String(b.lastActiveAt || '').localeCompare(String(a.lastActiveAt || '')));
    },
    // path: the folder the user chose. Without it the work gets its own folder under the default works folder.
    createProject(input) {
      let dir;
      const chosen = input.path != null && input.path !== '';
      const title = input.title == null ? undefined : String(input.title).trim() || undefined;
      if (chosen) dir = checkLocation(input.path);
      else {
        need(title, '不选文件夹时须给出作品名 title，作品会建在默认作品目录下');
        const root = checkLocation(workspace.projectsRoot());
        fs.mkdirSync(root, { recursive: true });
        dir = freeChild(root, folderName(title));
      }
      need(fs.existsSync(path.dirname(dir)), '父目录不存在：' + path.dirname(dir));
      if (fs.existsSync(dir)) throw new ProjectError('CONFLICT', '这个文件夹已存在，请换一个新文件夹名：' + dir, { path: dir });
      let specialty = input.specialty == null || input.specialty === '' ? undefined : String(input.specialty);
      need(specialty === undefined || PROJECT_SPECIALTIES.includes(specialty), 'specialty 须为 comic、mv、ad 或 oral');
      const template = input.template == null || input.template === '' ? undefined : String(input.template);
      need(template === undefined || PROJECT_TEMPLATES.includes(template), 'template 须为 ecommerce、gaming_montage、vlog 或 trailer');
      if (!specialty && template === 'ecommerce') specialty = 'ad';
      else if (!specialty && template === 'gaming_montage') specialty = 'mv';
      const isEdit = input.mode === 'edit' || EDIT_SPECIALTIES.includes(specialty) || Boolean(template);
      need(!(isEdit && specialty === 'comic'), '漫剧作品（specialty=comic）不能与纯剪辑模式或剪辑模板混用');
      const mode = isEdit ? 'edit' : input.mode;
      createProject(dir, title, mode, specialty, template);
      const created = register(openProject(dir, { now }));
      if (isEdit) {
        const p = handle(created.projectId);
        routing.editLearning.capture(p, input.prompt, 'request', 0);
        created.learning = routing.editLearning.read(p);
      }
      return { ...created, location: chosen ? 'chosen' : 'default', projectsRoot: workspace.projectsRoot() };
    },
    listPreferences(input, caller) {
      userOnly(caller);
      return { items: preferenceList(handle(input.projectId)), stages: preferenceStages };
    },
    preferenceSuggestions(input, caller) {
      userOnly(caller);
      const project = handle(input.projectId);
      if (!input.action) return listSuggestions(project);
      if (input.action === 'configure') {
        project.suggestions.configure(input.enabled);
        if (!input.enabled) routing.feedback.forget(input.projectId);
        return listSuggestions(project);
      }
      if (['preview', 'analyze', 'retry_analysis'].includes(input.action)) {
        if (!project.suggestions.enabled()) throw new ProjectError('CONFLICT', '本作品已关闭整理');
        const pending = listSuggestions(project).items.filter(i => i.scope === 'project');
        if (input.action === 'preview') return routing.feedback.preview(project, pending);
        if (input.action === 'analyze') routing.feedback.start(project, pending, input.fingerprint);
        else routing.feedback.retry(project, input.key);
        return listSuggestions(project);
      }
      need(['confirm', 'ignore'].includes(input.action), '未知的建议操作');
      need(typeof input.operationId === 'string' && /^[\w.:-]{1,200}$/.test(input.operationId), '请提供操作编号');
      need(Array.isArray(input.ids) && input.ids.length > 0 && input.ids.length <= 100 && input.ids.every(id => typeof id === 'string'), '请选择待处理建议');
      const ids = [...new Set(input.ids)].sort();
      const signature = createHash('sha256').update(JSON.stringify([input.action, ids, input.scope, input.stage, input.rule, input.condition])).digest('hex');
      const prior = project.suggestions.receipt(input.operationId, signature);
      if (prior) return prior;
      const pending = listSuggestions(project).items;
      const items = ids.map(id => pending.find(g => g.id === id));
      if (!items.every(Boolean)) throw new ProjectError('CONFLICT', '建议已变化，请刷新后再处理');
      let preference = null;
      if (input.action === 'confirm') {
        need(['project', 'global'].includes(input.scope), '请选择保存范围');
        if (items.some(i => i.scope === 'global')) need(input.scope === 'global', '跨作品建议须保存为全局偏好');
        preference = {
          id: items.length === 1 ? ids[0] : randomUUID(), stage: input.stage, rule: input.rule,
          condition: input.condition, enabled: true, expectedVersion: 0, source: { kind: 'suggestion', id: input.operationId }
        };
      }
      return project.suggestions.resolve({
        items, preference, workspaceFile: preference && input.scope === 'global' ? path.join(workspace.home, 'workspace.sqlite') : null,
        actor: caller.actor, action: input.action, receipt: input.operationId, signature
      });
    },
    getWorkspace() {
      return { projectsRoot: workspace.projectsRoot(), isDefault: workspace.projectsRootIsDefault(), trash: workspace.trashDir };
    },
    setProjectsRoot(input, caller) {
      if (!caller?.canApprove) throw new ProjectError('FORBIDDEN', '只有本机用户可以修改默认作品目录');
      const dir = input.path == null || input.path === '' ? null : checkLocation(input.path);
      workspace.setProjectsRoot(dir);
      return this.getWorkspace();
    },
    // Move a work's folder to a new place and keep it registered. The folder moves whole, history included.
    moveProject(input) {
      if (busyEditing(input.projectId)) throw new ProjectError('CONFLICT', '口播精剪正在运行，请等它完成或先取消');
      const project = handle(input.projectId);
      const projectId = project.manifest.projectId;
      const from = project.root;
      const to = checkLocation(input.path);
      need(fs.existsSync(path.dirname(to)), '目标的父目录不存在：' + path.dirname(to));
      if (fs.existsSync(to)) throw new ProjectError('CONFLICT', '目标文件夹已存在，请给一个新的文件夹路径：' + to, { path: to });
      need(!inside(to, from), '不能迁移到作品自己的文件夹里');
      const busy = project.tasks({ open: true }).filter(t => t.status === 'claimed');
      if (busy.length) throw new ProjectError('CONFLICT', '有 Agent 正在处理这部作品的任务，请等交稿或放弃后再迁移', { tasks: busy.map(t => t.id) });
      moving.add(projectId);
      try {
        project.close();
        handles.delete(projectId);
        try { fs.renameSync(from, to); }
        catch (error) {
          if (error.code !== 'EXDEV') throw new ProjectError('FAILED', '迁移失败，作品仍在原位置：' + error.message, { path: from });
          // Another disk: copy, prove the copy opens as the same work, then remove the original.
          fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
          try {
            const copy = openProject(to);
            const same = copy.manifest.projectId === projectId;
            copy.close();
            if (!same) throw Error('复制后的作品标识不一致');
          } catch (error2) {
            fs.rmSync(to, { recursive: true, force: true });
            throw new ProjectError('FAILED', '跨磁盘复制校验失败，作品仍在原位置：' + error2.message, { path: from });
          }
          fs.rmSync(from, { recursive: true, force: true });
        }
      } finally { moving.delete(projectId); }
      return { ...register(openProject(to, { now })), movedFrom: from };
    },
    // Delete a work: by default its folder goes to the workspace trash (recoverable); mode=forget only removes it from the list.
    deleteProject(input) {
      if (busyEditing(input.projectId)) throw new ProjectError('CONFLICT', '口播精剪正在运行，请等它完成或先取消');
      need(typeof input.projectId === 'string' && input.projectId, '缺少 projectId');
      const mode = input.mode ?? 'trash';
      need(['trash', 'forget'].includes(mode), 'mode 须为 trash（移到回收站）或 forget（只从列表移除，保留文件夹）');
      const entry = workspace.projects().find(p => p.id === input.projectId);
      if (!entry) throw new ProjectError('NOT_FOUND', '工作区里没有这个作品');
      const forget = () => { handles.get(entry.id)?.close(); handles.delete(entry.id); workspace.forgetProject(entry.id); routing.editLearning.forget(entry.id); routing.feedback.forget(entry.id); routing.perception?.forgetProject?.(entry.id); };
      if (mode === 'forget') { forget(); return { projectId: entry.id, title: entry.title, mode, path: entry.path, message: '已从作品列表移除，文件夹保留在原位置' }; }
      const project = handle(entry.id);
      need(input.confirmTitle === project.manifest.title, `删除须确认作品名：confirmTitle 须与作品名「${project.manifest.title}」完全一致`);
      const busy = project.tasks({ open: true }).filter(t => t.status === 'claimed');
      if (busy.length) throw new ProjectError('CONFLICT', '有 Agent 正在处理这部作品的任务，请等交稿或放弃后再删除', { tasks: busy.map(t => t.id) });
      fs.mkdirSync(workspace.trashDir, { recursive: true, mode: 0o700 });
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
      const to = freeChild(workspace.trashDir, `${folderName(project.manifest.title)}-${stamp}`);
      const from = project.root;
      moving.add(entry.id);
      try {
        project.close();
        handles.delete(entry.id);
        try { fs.renameSync(from, to); }
        catch (error) {
          if (error.code !== 'EXDEV') throw new ProjectError('FAILED', '删除失败，作品仍在原位置：' + error.message, { path: from });
          fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
          fs.rmSync(from, { recursive: true, force: true });
        }
        workspace.forgetProject(entry.id); routing.editLearning.forget(entry.id); routing.feedback.forget(entry.id); routing.perception?.forgetProject?.(entry.id);
      } finally { moving.delete(entry.id); }
      return {
        projectId: entry.id, title: entry.title, mode, trashedTo: to,
        message: '作品文件夹已移到回收站。需要恢复时用 open_project 打开这个文件夹，再用迁移移回想要的位置'
      };
    },
    openProject(input) {
      need(typeof input.path === 'string' && path.isAbsolute(input.path), 'path 须为作品目录的绝对路径');
      return register(openProject(input.path, { now }));
    }
  };
}
