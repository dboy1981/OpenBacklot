// Cross-platform host configuration, and environment diagnostics for OpenBacklot.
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
      defaultConfig: path.join(homeDir, '.claude.json')
    },
    codex: {
      title: 'Codex',
      format: 'toml',
      defaultConfig: path.join(homeDir, '.codex', 'config.toml')
    },
    cursor: {
      title: 'Cursor',
      format: 'json',
      rootKey: 'mcpServers',
      defaultConfig: path.join(homeDir, '.cursor', 'mcp.json')
    },
    opencode: {
      title: 'OpenCode',
      format: 'opencode-json',
      defaultConfig: path.join(homeDir, '.config', 'opencode', 'opencode.json')
    },
    openclaw: {
      title: 'OpenClaw',
      format: 'json',
      rootKey: 'mcpServers',
      defaultConfig: path.join(homeDir, '.openclaw', 'mcp.json')
    },
    hermes: {
      title: 'Hermes',
      format: 'json',
      rootKey: 'mcpServers',
      defaultConfig: path.join(homeDir, '.hermes', 'mcp.json')
    },
    antigravity: {
      title: 'Antigravity',
      format: 'json',
      rootKey: 'mcpServers',
      defaultConfig: path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json')
    },
    stdio: {
      title: 'Generic Stdio MCP',
      format: 'json',
      rootKey: 'mcpServers',
      defaultConfig: null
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

export function setupHost({
  workspace,
  platform,
  configPath,
  rotate = false,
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

  return {
    platform,
    title: spec.title,
    dryRun,
    configPath: targetConfig,
    backupPath,
    skill: { synced: false, reason: 'retired' },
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

export function browserUploadGuidance({ projectsRoot, platform = null } = {}) {
  const root = projectsRoot || path.join(os.homedir(), 'OpenBacklot');
  const all = {
    playwrightMcp: {
      appliesTo: ['claude-code', 'codex', 'cursor', 'opencode', 'hermes', 'antigravity'],
      restriction: 'Playwright MCP 默认只允许 browser_file_upload 读取当前工作区根目录内的文件，可能拒读外部 OpenBacklot 目录。',
      resolution: `方式 1（零配置自动）：Agent 调 compose_episode(action="publish", publish={mode:"stage_upload", packId, targetDir:"<当前已授权工作区目录>"}) 零拷贝暂存到工作区上传并立刻 unstage_upload 清理；方式 2：在客户端/Playwright MCP 允许的工作区根目录中加入 ${root}。`
    },
    openclaw: {
      appliesTo: ['openclaw'],
      restriction: 'OpenClaw 浏览器运行时默认仅允许上传其 inbound 媒体目录内的文件。',
      resolution: `可在 OpenClaw 自身配置中将 ${root} 加入允许的本地媒体根目录（mediaLocalRoots），或使用两阶段模式：用户拖入视频后由 Agent 自动填完创作者后台表单。`
    },
    cindy: {
      appliesTo: ['cindy'],
      restriction: 'Cindy cindy_browser 将上传路径限制在其私有 media/inbound 目录，OB 严禁向宿主私有目录写入以绕过限制。',
      resolution: '在浏览器草稿箱模式下采用两阶段自动填表：打开并聚焦创作者上传页后请用户拖入视频（1 步），进入表单页后 Agent 立即按 browserHandoff.formGuide 自动填完标题、正文话题与 AI 声明并停在发布前；B站/快手/YouTube/TikTok 等也可直接走 mcp_relay。'
    },
    cdpMcp: {
      appliesTo: ['chrome-devtools-mcp', 'puppeteer-mcp'],
      restriction: '无额外目录白名单限制（受操作系统文件权限约束）。',
      resolution: `可直接传入 ${root} 下发行包的绝对路径完成全自动上传与填表。`
    }
  };
  if (!platform) return all;
  if (platform === 'openclaw') return { openclaw: all.openclaw };
  if (platform === 'cindy') return { cindy: all.cindy };
  return { playwrightMcp: all.playwrightMcp, cdpMcp: all.cdpMcp };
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

  const projectsRoot = workspace.projectsRoot();
  const companionExtensionDir = path.join(repoRoot, 'extensions/publish-companion');
  const hasCompanionExtension = fs.existsSync(path.join(companionExtensionDir, 'manifest.json'));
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
      projectsRoot,
      serviceRunning: Boolean(service),
      serviceUrl: service?.url ?? null
    },
    browserUpload: {
      projectsRoot,
      companionExtensionDir: hasCompanionExtension ? companionExtensionDir : null,
      workspaceStageMode: 'publish.mode="stage_upload" / "unstage_upload"',
      guidance: browserUploadGuidance({ projectsRoot })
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
  if (report.browserUpload) {
    lines.push(`- 浏览器上传适配: 推荐加载本地 OB 发布助手扩展（${report.browserUpload.companionExtensionDir || 'extensions/publish-companion'}）在日常登录态一键注入视频与表单；未装扩展时，Playwright MCP 支持 publish.mode="stage_upload" 暂存到当前工作区上传后清理，或加入 ${report.browserUpload.projectsRoot}`);
  }
  if (report.hosts.detectedConfigs.length) {
    lines.push('- 已检测到的宿主配置文件:');
    for (const c of report.hosts.detectedConfigs) {
      lines.push(`  * ${c.platform} (${c.path}): ${c.error ? `解析失败(${c.error})` : (c.configured ? '已配置 openbacklot' : '未配置 openbacklot')}`);
    }
  }
  return lines.join('\n');
}
