// MCP Resources provider for OpenBacklot: exposes production skills, craft references and live workspace/project snapshots.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CRAFT_KNOWLEDGE, craftKnowledgeManual, craftUri } from '../../packages/production/craft-knowledge.js';
import { ProjectError } from '../../packages/project/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SKILLS_DIR = path.join(REPO_ROOT, 'skills');
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PROJECT_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;

function catalog(skillsRoot = SKILLS_DIR) {
  const file = path.join(skillsRoot, 'catalog.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
}

export function listBuiltInSkills(skillsRoot = SKILLS_DIR) {
  return catalog(skillsRoot).map(({ dir, slug, boundary, whenToUse }) => {
    if (!SLUG_RE.test(slug) || slug === 'catalog' || dir !== (slug === 'setup' ? 'openbacklot' : 'openbacklot-' + slug))
      throw new ProjectError('INVALID', '技能目录项无效');
    return {
      dirName: dir, slug, uri: 'openbacklot://skills/' + slug, name: dir,
      description: '[' + boundary + '] ' + whenToUse.join(' / '),
      file: path.join(skillsRoot, dir, 'SKILL.md')
    };
  });
}

export function readSkillMarkdown(slug, skillsRoot = SKILLS_DIR) {
  const clean = String(slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(clean)) throw new ProjectError('INVALID', '无效的 Skill 标识');
  const skills = listBuiltInSkills(skillsRoot);
  const found = skills.find(s => s.slug === clean || s.dirName === clean);
  if (!found) throw new ProjectError('NOT_FOUND', '未找到该 Skill：' + clean);
  return { ...found, text: fs.readFileSync(found.file, 'utf8') };
}

export function listMcpResourceTemplates() {
  return [
    {
      uriTemplate: 'openbacklot://skills/{slug}',
      name: 'OpenBacklot Production Skills',
      description: 'Read OpenBacklot skills: ' + catalog().map(s => s.slug).join(', '),
      mimeType: 'text/markdown'
    },
    {
      uriTemplate: craftUri('{id}'),
      name: 'OpenBacklot Craft Reference',
      description: 'Look up one craft suggestion by ID, including alternatives, exceptions, evidence and sources.',
      mimeType: 'text/markdown'
    },
    {
      uriTemplate: 'openbacklot://project/{projectId}/snapshot',
      name: 'OpenBacklot Project Snapshot',
      description: 'Read live read-only snapshot of an OpenBacklot project (accepted revisions, pending reviews, missing assets, active plans).',
      mimeType: 'application/json'
    }
  ];
}

export async function listMcpResources({ useCases, caller, skillsRoot = SKILLS_DIR } = {}) {
  const resources = [{
    uri: 'openbacklot://skills/catalog', name: 'OpenBacklot Skill Catalog',
    description: 'When to use each built-in skill, cost boundaries and tools.', mimeType: 'application/json'
  }];
  for (const skill of listBuiltInSkills(skillsRoot)) {
    resources.push({
      uri: skill.uri,
      name: skill.name,
      description: skill.description,
      mimeType: 'text/markdown'
    });
  }
  resources.push({
    uri: craftUri('catalog'), name: 'OpenBacklot Craft Catalog',
    description: 'Index of craft suggestions by stage and validation status.', mimeType: 'application/json'
  });
  resources.push({
    uri: 'openbacklot://workspace/projects',
    name: 'OpenBacklot Workspace Projects',
    description: 'Read-only list of projects registered in this OpenBacklot workspace.',
    mimeType: 'application/json'
  });
  if (useCases?.listProjects) {
    try {
      const list = await useCases.listProjects(caller);
      const items = Array.isArray(list) ? list : (list?.projects ?? list?.items ?? []);
      for (const item of items.slice(0, 20)) {
        const pid = item?.projectId ?? item?.id;
        if (typeof pid !== 'string' || !PROJECT_ID_RE.test(pid)) continue;
        resources.push({
          uri: `openbacklot://project/${pid}/snapshot`,
          name: `Project Snapshot: ${item.title || pid}`,
          description: `Live read-only production status and accepted revisions for ${item.title || pid}.`,
          mimeType: 'application/json'
        });
      }
    } catch {
      // Ignore listing errors so skill resources remain accessible.
    }
  }
  return resources;
}

export async function readMcpResource(uri, { useCases, caller, skillsRoot = SKILLS_DIR } = {}) {
  if (typeof uri !== 'string' || !uri.startsWith('openbacklot://')) {
    throw new ProjectError('INVALID', '不支持的资源 URI：' + String(uri));
  }
  const rest = uri.slice('openbacklot://'.length);
  if (rest === 'craft/catalog') {
    const entries = CRAFT_KNOWLEDGE.map(({id,title,rev,status,stages}) => ({id,title,rev,status,stages,uri:craftUri(id)}));
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(entries) }] };
  }
  if (rest.startsWith('craft/')) {
    const entry = CRAFT_KNOWLEDGE.find(e => craftUri(e.id) === uri);
    if (!entry) throw new ProjectError('NOT_FOUND', '未找到该创作知识条目');
    return { contents: [{ uri, mimeType: 'text/markdown', text: craftKnowledgeManual([entry]) }] };
  }
  if (rest === 'workspace/projects') {
    const raw = await useCases.listProjects(caller);
    const items = (Array.isArray(raw) ? raw : (raw?.projects ?? raw?.items ?? [])).map(p => ({
      projectId: p.projectId ?? p.id,
      title: p.title,
      mode: p.mode ?? 'drama',
      specialty: p.specialty ?? null,
      updatedAt: p.updatedAt ?? p.modified ?? null
    }));
    return {
      contents: [{
        uri,
        mimeType: 'application/json',
        text: JSON.stringify({ count: items.length, projects: items }, null, 2)
      }]
    };
  }
  if (rest === 'skills/catalog') {
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(catalog(skillsRoot)) }] };
  }
  if (rest.startsWith('skills/')) {
    const slug = rest.slice('skills/'.length);
    const skill = readSkillMarkdown(slug, skillsRoot);
    return {
      contents: [{
        uri: skill.uri,
        mimeType: 'text/markdown',
        text: skill.text
      }]
    };
  }
  const projMatch = rest.match(/^project\/([^/]+)\/snapshot$/);
  if (projMatch) {
    const projectId = decodeURIComponent(projMatch[1]);
    if (!PROJECT_ID_RE.test(projectId)) throw new ProjectError('INVALID', '无效的 projectId');
    const detail = await useCases.getProject({ projectId }, caller);
    let plan = null;
    try { plan = await useCases.getPlan({ projectId, includeSteps: false }, caller); } catch {}
    let cost = null;
    try { cost = useCases.projectCostSummary ? await useCases.projectCostSummary({ projectId }, caller) : null; } catch {}
    const snapshot = {
      projectId,
      title: detail?.title ?? detail?.manifest?.title ?? projectId,
      mode: detail?.mode ?? detail?.manifest?.mode ?? 'drama',
      specialty: detail?.specialty ?? detail?.manifest?.specialty ?? null,
      episodes: detail?.episodes ?? [],
      plan: plan ? {
        stage: plan.stage ?? null,
        summary: plan.summary ?? null,
        next: plan.next ?? null,
        activePlans: plan.activePlans ?? plan.plans ?? []
      } : null,
      ...(cost ? { cost } : {})
    };
    return {
      contents: [{
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(snapshot, null, 2)
      }]
    };
  }
  throw new ProjectError('NOT_FOUND', '未知资源 URI：' + uri);
}
