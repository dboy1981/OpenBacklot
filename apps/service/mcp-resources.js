// MCP Resources provider for OpenBacklot: exposes vertical production Skills and live workspace/project snapshots.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProjectError } from '../../packages/project/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SKILLS_DIR = path.join(REPO_ROOT, 'skills');
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PROJECT_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;

function parseFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const m = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.+)$/);
    if (m) meta[m[1].trim()] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  return meta;
}

export function listBuiltInSkills(skillsRoot = SKILLS_DIR) {
  if (!fs.existsSync(skillsRoot)) return [];
  const entries = fs.readdirSync(skillsRoot, { withFileTypes: true })
    .filter(d => d.isDirectory() && SLUG_RE.test(d.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  const out = [];
  for (const dir of entries) {
    const file = path.join(skillsRoot, dir.name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const meta = parseFrontmatter(text);
    const slug = dir.name.replace(/^openbacklot-/, '') || 'openbacklot';
    out.push({
      dirName: dir.name,
      slug: dir.name === 'openbacklot' ? 'setup' : slug,
      uri: `openbacklot://skills/${dir.name === 'openbacklot' ? 'setup' : slug}`,
      name: meta.name || dir.name,
      description: meta.description || `OpenBacklot skill: ${dir.name}`,
      file
    });
  }
  return out;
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
      description: 'Read built-in OpenBacklot production SOPs (short-drama, motion-comic, adaptation, preflight-audit, commercial-ad, publish, setup).',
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
  const resources = [];
  for (const skill of listBuiltInSkills(skillsRoot)) {
    resources.push({
      uri: skill.uri,
      name: skill.name,
      description: skill.description,
      mimeType: 'text/markdown'
    });
  }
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
