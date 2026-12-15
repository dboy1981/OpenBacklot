// Cross-platform host configuration, Skill sync, and environment diagnostics for OpenBacklot.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { versions } from '../../packages/media/tools.js';
import { runningService } from './launcher.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function supportedPlatforms(homeDir = os.homedir()) {
  return {
    'claude-code': {
      title: 'Claude Code',
      format: 'json',
      rootKey: 'mcpServers',
      defaultConfig: path.join(homeDir, '.claude.json'),
      defaultSkillDir: path.join(homeDir, '.claude', 'skills')
    },
    codex: {
      title: 'Codex',
      format: 'toml',
      defaultConfig: path.join(homeDir, '.codex', 'config.toml'),
      defaultSkillDir: path.join(homeDir, '.codex', 'skills')
    },
    cursor: {
      title: 'Cursor',
      format: 'json',
      rootKey: 'mcpServers',
      defaultConfig: path.join(homeDir, '.cursor', 'mcp.json'),
      defaultSkillDir: path.join(homeDir, '.cursor', 'skills')
    },
    opencode: {
      title: 'OpenCode',
      format: 'opencode-json',
      defaultConfig: path.join(homeDir, '.config', 'opencode', 'opencode.json'),
      defaultSkillDir: path.join(homeDir, '.config', 'opencode', 'skills')
    },
    openclaw: {
      title: 'OpenClaw',
      format: 'json',
      rootKey: 'mcpServers',
      defaultConfig: path.join(homeDir, '.openclaw', 'mcp.json'),
      defaultSkillDir: path.join(homeDir, '.openclaw', 'skills')
    },
    hermes: {
      title: 'Hermes',
      format: 'json',
      rootKey: 'mcpServers',
      defaultConfig: path.join(homeDir, '.hermes', 'mcp.json'),
      defaultSkillDir: path.join(homeDir, '.hermes', 'skills')
    },
    antigravity: {
      title: 'Antigravity',
      format: 'json',
      rootKey: 'mcpServers',
      defaultConfig: path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json'),
      defaultSkillDir: path.join(homeDir, '.agents', 'skills')
    },
    stdio: {
      title: 'Generic Stdio MCP',
      format: 'json',
      rootKey: 'mcpServers',
      defaultConfig: null,
      defaultSkillDir: null
    }
  };
}

function tomlStr(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

export function buildMcpEntry({ platform, token, nodePath = process.execPath, scriptPath = path.join(REPO_ROOT, 'bin/openbacklot.js') }, homeDir = os.homedir()) {
  const spec = supportedPlatforms(homeDir)[platform];
  if (!spec) {
    throw Error(`不支持的平台：${platform}。可选：${Object.keys(supportedPlatforms(homeDir)).join(', ')}`);
  }
  const env = { OPENBACKLOT_TOKEN: token };
  if (spec.format === 'opencode-json') {
    return {
      spec,
      entry: { type: 'local', command: [nodePath, '--no-warnings', scriptPath, 'mcp'], environment: env, enabled: true }
    };
  }
  return {
    spec,
    entry: { command: nodePath, args: ['--no-warnings', scriptPath, 'mcp'], env }
  };
}

export function formatHostConfig({ platform, token = '<OPENBACKLOT_TOKEN>', nodePath, scriptPath }, homeDir = os.homedir()) {
  const { spec, entry } = buildMcpEntry({ platform, token, nodePath, scriptPath }, homeDir);
  if (spec.format === 'toml') {
    return [
      '[mcp_servers.openbacklot]',
      `command = ${tomlStr(entry.command)}`,
      `args = [${entry.args.map(tomlStr).join(', ')}]`,
      '',
      '[mcp_servers.openbacklot.env]',
      `OPENBACKLOT_TOKEN = ${tomlStr(token)}`
    ].join('\n');
  }
  if (spec.format === 'opencode-json') {
    return JSON.stringify({ mcp: { openbacklot: entry } }, null, 2);
  }
  return JSON.stringify({ [spec.rootKey]: { openbacklot: entry } }, null, 2);
}

// Replace or append [mcp_servers.openbacklot] and [mcp_servers.openbacklot.env] while keeping all other TOML sections intact.
export function upsertTomlMcpServer(existing, snippet) {
  const lines = existing ? existing.replace(/\r\n/g, '\n').split('\n') : [];
  const kept = [];
  let skipping = false;
  for (const line of lines) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (header) {
      const section = header[1].trim();
      skipping = section === 'mcp_servers.openbacklot' || section === 'mcp_servers.openbacklot.env';
    }
    if (!skipping) kept.push(line);
  }
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();
  return (kept.length ? kept.join('\n') + '\n\n' : '') + snippet + '\n';
}

export function upsertJsonMcpServer(existing, spec, entry) {
  let data = {};
  if (existing && existing.trim()) {
    try { data = JSON.parse(existing); }
    catch (err) { throw Error(`已有配置文件不是合法 JSON，已中止写入：${err.message}`); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw Error('已有配置文件根节点须为 JSON 对象');
    }
  }
  if (spec.format === 'opencode-json') {
    data.mcp = { ...(data.mcp && typeof data.mcp === 'object' ? data.mcp : {}), openbacklot: entry };
  } else {
    data[spec.rootKey] = { ...(data[spec.rootKey] && typeof data[spec.rootKey] === 'object' ? data[spec.rootKey] : {}), openbacklot: entry };
  }
  return JSON.stringify(data, null, 2) + '\n';
}

const PLATFORM_SKILL_NAMES = ['openbacklot-preferences', 'openbacklot-shot-worker', 'openbacklot-blind-reviewer'];

export function syncPlatformSkill(skillDir, { repoRoot = REPO_ROOT, dryRun = false } = {}) {
  if (!skillDir) return { synced: false, reason: 'no_skill_dir' };
  const targets = [];
  for (const name of PLATFORM_SKILL_NAMES) {
    const source = path.join(repoRoot, 'plugins/cindy/skills', name, 'SKILL.md');
    if (!fs.existsSync(source)) continue;
    const targetDir = path.join(skillDir, name);
    const target = path.join(targetDir, 'SKILL.md');
    const content = fs.readFileSync(source, 'utf8');
    if (!dryRun) {
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(target, content);
    }
    targets.push(target);
  }
  if (!targets.length) return { synced: false, reason: 'source_missing' };
  return { synced: true, target: targets[0], targets };
}

export function setupHost({
  workspace,
  platform,
  configPath,
  skillDir,
  rotate = false,
  noSkill = false,
  dryRun = false,
  homeDir = os.homedir(),
  repoRoot = REPO_ROOT,
  nodePath = process.execPath,
  scriptPath = path.join(repoRoot, 'bin/openbacklot.js')
}) {
  const platforms = supportedPlatforms(homeDir);
  const spec = platforms[platform];
  if (!spec || platform === 'stdio') {
    const valid = Object.keys(platforms).filter(k => k !== 'stdio').join(', ');
    throw Error(`不支持一键配置的平台：${platform}。可选：${valid}`);
  }
  const targetConfig = path.resolve(configPath || spec.defaultConfig);
  const targetSkillDir = noSkill ? null : (skillDir ? path.resolve(skillDir) : spec.defaultSkillDir);

  let existing = '';
  if (fs.existsSync(targetConfig)) existing = fs.readFileSync(targetConfig, 'utf8');

  let token = '<DRY_RUN_TOKEN>';
  if (!dryRun) {
    const active = workspace.hosts().some(h => h.name === platform && !h.revoked);
    if (active) {
      if (!rotate) {
        throw Error(`宿主 ${platform} 已有有效凭据。如需轮换令牌并重写配置，请加 --rotate（或先执行 openbacklot host revoke ${platform}）`);
      }
      workspace.revokeHost(platform);
    }
    token = workspace.addHost(platform);
  }

  const { entry } = buildMcpEntry({ platform, token, nodePath, scriptPath }, homeDir);
  const nextConfig = spec.format === 'toml'
    ? upsertTomlMcpServer(existing, formatHostConfig({ platform, token, nodePath, scriptPath }, homeDir))
    : upsertJsonMcpServer(existing, spec, entry);

  let backupPath = null;
  if (!dryRun) {
    fs.mkdirSync(path.dirname(targetConfig), { recursive: true });
    if (existing) {
      backupPath = `${targetConfig}.bak`;
      fs.writeFileSync(backupPath, existing);
    }
    fs.writeFileSync(targetConfig, nextConfig, { mode: 0o600 });
  }

  const skill = syncPlatformSkill(targetSkillDir, { repoRoot, dryRun });
  return {
    platform,
    title: spec.title,
    dryRun,
    configPath: targetConfig,
    backupPath,
    skill,
    tokenIssued: !dryRun,
    preview: dryRun ? nextConfig : undefined
  };
}

function parseNodeSemver(version) {
  const m = String(version).replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function meetsMinNode(version) {
  const [maj, min] = parseNodeSemver(version);
  return maj > 22 || (maj === 22 && min >= 13);
}

function inspectHostConfigFile(platform, spec) {
  if (!spec.defaultConfig || !fs.existsSync(spec.defaultConfig)) return { configured: false, path: spec.defaultConfig, exists: false };
  try {
    const raw = fs.readFileSync(spec.defaultConfig, 'utf8');
    if (spec.format === 'toml') {
      const configured = /^\s*\[mcp_servers\.openbacklot\]/m.test(raw);
      return { configured, path: spec.defaultConfig, exists: true };
    }
    const parsed = JSON.parse(raw);
    const group = spec.format === 'opencode-json' ? parsed?.mcp : parsed?.[spec.rootKey];
    return { configured: Boolean(group?.openbacklot), path: spec.defaultConfig, exists: true };
  } catch (err) {
    return { configured: false, path: spec.defaultConfig, exists: true, error: err.message };
  }
}

export async function runHostDoctor({ workspace, homeDir = os.homedir(), repoRoot = REPO_ROOT } = {}) {
  let sqliteAvailable = false;
  try { await import('node:sqlite'); sqliteAvailable = true; }
  catch { sqliteAvailable = false; }

  const nodeOk = meetsMinNode(process.version) && sqliteAvailable;
  const media = await versions();
  const service = await runningService(workspace);
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const pluginDir = path.join(repoRoot, 'plugins/cindy');
  const pluginCheck = fs.existsSync(pluginDir)
    ? (await import('../../distribution/cindy-manifest-check.mjs')).validateCindyPlugin(pluginDir)
    : null;
  let ghostVersion = null;
  try { ghostVersion = JSON.parse(fs.readFileSync(path.join(pluginDir, 'ghost.json'), 'utf8')).version; } catch {}

  const platforms = supportedPlatforms(homeDir);
  const detectedConfigs = Object.entries(platforms)
    .filter(([, spec]) => spec.defaultConfig)
    .map(([name, spec]) => ({ platform: name, title: spec.title, ...inspectHostConfigFile(name, spec) }))
    .filter(item => item.exists);

  const hosts = workspace.hosts();
  const activeHosts = hosts.filter(h => !h.revoked).map(h => ({
    name: h.name,
    created: h.created,
    level: h.level ?? 'registered',
    client: h.client?.title ?? null
  }));

  return {
    ok: nodeOk && (pluginCheck?.ok ?? true),
    runtime: {
      nodeVersion: process.version,
      meetsMinNode: meetsMinNode(process.version),
      sqliteAvailable,
      platform: process.platform,
      arch: process.arch
    },
    workspace: {
      home: workspace.home,
      projectsRoot: workspace.projectsRoot(),
      serviceRunning: Boolean(service),
      serviceUrl: service?.url ?? null
    },
    mediaTools: {
      ffmpeg: media.ffmpeg ?? null,
      ffprobe: media.ffprobe ?? null,
      say: process.platform === 'darwin' ? Boolean(media.say) : null,
      ready: Boolean(media.ffmpeg && media.ffprobe)
    },
    cindyPlugin: pluginCheck && {
      packageVersion: pkg.version,
      ghostVersion,
      versionAligned: pkg.version === ghostVersion,
      ok: pluginCheck.ok,
      toolCount: pluginCheck.toolCount ?? 0,
      errors: pluginCheck.errors,
      warnings: pluginCheck.warnings
    },
    hosts: {
      active: activeHosts,
      detectedConfigs
    }
  };
}

export function formatDoctorReport(report) {
  const describeTool = item => (item?.version ? `${item.version} (${item.path})` : item?.path || '未检测到');
  const lines = [
    `OpenBacklot 环境自检 (${report.ok ? '通过' : '存在异常'})`,
    `- Node.js: ${report.runtime.nodeVersion} (${report.runtime.platform}/${report.runtime.arch}) · >=22.13: ${report.runtime.meetsMinNode ? '是' : '否'} · node:sqlite: ${report.runtime.sqliteAvailable ? '可用' : '缺失'}`,
    `- 工作区目录: ${report.workspace.home}`,
    `- 作品默认目录: ${report.workspace.projectsRoot}`,
    `- 本机后台服务: ${report.workspace.serviceRunning ? `运行中 (${report.workspace.serviceUrl})` : '未运行（调用 MCP 或 web 时会自动启动）'}`,
    `- 媒体引擎: ffmpeg=${describeTool(report.mediaTools.ffmpeg)} · ffprobe=${describeTool(report.mediaTools.ffprobe)}${report.runtime.platform === 'darwin' ? ` · macOS say=${report.mediaTools.say ? '可用' : '不可用'}` : ''}`
  ];
  if (report.cindyPlugin) {
    lines.push(`- Cindy 插件: version=${report.cindyPlugin.ghostVersion} (package=${report.cindyPlugin.packageVersion}, aligned=${report.cindyPlugin.versionAligned ? '是' : '否'}), tools=${report.cindyPlugin.toolCount}/48, 静态门禁=${report.cindyPlugin.ok ? '通过' : '失败'}`);
    for (const w of report.cindyPlugin.warnings) lines.push(`  ! ${w}`);
    for (const e of report.cindyPlugin.errors) lines.push(`  ✗ ${e}`);
  }
  lines.push(`- 已登记有效宿主 (${report.hosts.active.length}): ${report.hosts.active.map(h => `${h.name}[${h.level}]`).join('、') || '无'}`);
  if (report.hosts.detectedConfigs.length) {
    lines.push('- 已检测到的宿主配置文件:');
    for (const c of report.hosts.detectedConfigs) {
      lines.push(`  * ${c.platform} (${c.path}): ${c.error ? `解析失败(${c.error})` : (c.configured ? '已配置 openbacklot' : '未配置 openbacklot')}`);
    }
  }
  return lines.join('\n');
}
