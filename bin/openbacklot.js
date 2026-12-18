import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProject, openProject } from '../packages/project/index.js';

const usage = `openbacklot create <新作品目录> [名称]
openbacklot import <作品目录> <原稿文件>
openbacklot submit <作品目录> <集数> <分镜.md> [基准版本编号]
openbacklot approve <作品目录> <候选版本编号>
openbacklot status <作品目录>

openbacklot serve [--port 端口] [--host 地址] [--public-origin 地址] [--lan]  启动本机服务（默认仅回环地址）
openbacklot web [作品目录] [集数]       启动或复用服务，打印一次性工作台链接
openbacklot mcp                         stdio MCP 入口，供宿主注册；凭据取自 OPENBACKLOT_TOKEN
openbacklot host add <宿主名>           签发宿主凭据（只显示一次）
openbacklot host config <平台>          生成对应平台 MCP 配置模板（claude-code/codex/cursor/opencode/openclaw/hermes/antigravity）
openbacklot host setup <平台> [选项]    签发凭据并写入平台配置（--config/--rotate/--dry-run）
openbacklot host doctor [--json]        检查 Node、sqlite、媒体工具、Cindy 插件与宿主接入状态
openbacklot host list | revoke <宿主名>
openbacklot pack list | import <资源包路径> | remove <packId>   管理本地资源包（.obpack.zip 或目录）
openbacklot example export <作品目录> <输出.obproj.zip> [--no-media]  导出脱敏工程包
openbacklot example import <工程包.obproj.zip> [--id <样板ID>]       导入工程包为可 Remix 样板

环境变量 OPENBACKLOT_HOME 可指定工作区设置目录，默认 ~/.openbacklot。`;

function local([command, directory, ...args]) {
  const arity = { create: [0, 1], import: [1, 1], submit: [2, 3], approve: [1, 1], status: [0, 0] };
  if (!Object.hasOwn(arity, command) || !directory || args.length < arity[command][0] || args.length > arity[command][1]) throw Error(usage);
  if (command === 'create') return createProject(directory, args[0]);
  const project = openProject(directory);
  try {
    switch (command) {
      case 'import': return project.importOriginal(path.basename(args[0]), fs.readFileSync(args[0]));
      case 'submit': return project.submitBoard(Number(args[0]), fs.readFileSync(args[1]), args[2], { actor: 'cli' });
      case 'approve': return project.approveBoard(args[0], { actor: 'cli' });
      case 'status': return project.status();
    }
  } finally { project.close(); }
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === 'help') return usage;
  const { openWorkspace } = await import('../apps/service/workspace.js');

  if (command === 'serve') {
    const flagOf = name => { const i = rest.indexOf(name); return i >= 0 && rest[i + 1] ? rest[i + 1] : null; };
    const portArg = flagOf('--port');
    const port = portArg != null ? Number(portArg) : 4870;
    if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw Error('端口无效');
    const lan = rest.includes('--lan');
    const host = flagOf('--host') ?? (lan ? '0.0.0.0' : undefined);
    const publicOrigin = flagOf('--public-origin') ?? undefined;
    const { startService } = await import('../apps/service/server.js');
    const { runningService, writeServiceFile } = await import('../apps/service/launcher.js');
    const workspace = openWorkspace();
    const live = await runningService(workspace);
    if (live) return `服务已在运行：${live.url}（pid ${live.pid}）。用 openbacklot web 获取链接。`;
    const service = await startService({ home: workspace.home, port, ...(lan ? { lan: true } : {}), ...(host ? { host } : {}), ...(publicOrigin ? { publicOrigin } : {}) });
    writeServiceFile(workspace, { url: service.url, ...(service.remoteUrl ? { remoteUrl: service.remoteUrl } : {}), pid: process.pid, adminKey: service.adminKey, started: new Date().toISOString() });
    const stop = async () => {
      try {
        const info = JSON.parse(fs.readFileSync(workspace.serviceFile, 'utf8'));
        if (info.pid === process.pid) fs.rmSync(workspace.serviceFile, { force: true });
      } catch {}
      await service.close();
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    const linkInfo = service.mintTicket();
    console.error(`OpenBacklot 服务：${service.url}`);
    if (service.remoteUrl) console.error(`远程服务地址：${service.remoteUrl}`);
    console.error(`工作台链接（一次性）：${linkInfo.url}`);
    if (linkInfo.remoteUrl) console.error(`远程工作台链接（一次性）：${linkInfo.remoteUrl}`);
    return null;
  }

  if (command === 'web') {
    const { mintLink } = await import('../apps/service/launcher.js');
    const workspace = openWorkspace();
    const input = {};
    if (rest[0]) {
      // Register the work through the same use case the web and hosts use.
      const { createUseCases } = await import('../apps/service/usecases.js');
      const useCases = createUseCases(workspace);
      try { input.projectId = useCases.openProject({ path: path.resolve(rest[0]) }).projectId; }
      finally { useCases.close(); }
      if (rest[1]) input.episode = Number(rest[1]);
    }
    const ticket = await mintLink(workspace, input);
    return ticket.remoteUrl ? `${ticket.url}\n${ticket.remoteUrl}` : ticket.url;
  }

  if (command === 'mcp') {
    const { runBridge } = await import('../apps/service/launcher.js');
    await runBridge();
    return null;
  }

  if (command === 'host') {
    const workspace = openWorkspace();
    const [action, name, ...flags] = rest;
    const flagValue = flag => {
      const i = flags.indexOf(flag);
      if (i >= 0 && flags[i + 1]) return flags[i + 1];
      const all = rest.indexOf(flag);
      return all >= 0 && rest[all + 1] ? rest[all + 1] : null;
    };
    const hasFlag = flag => rest.includes(flag);

    if (action === 'add' && name) {
      const token = workspace.addHost(name);
      const script = path.resolve(import.meta.dirname, 'openbacklot.js');
      return `宿主 ${name} 的凭据（只显示这一次）：\n${token}\n\n在宿主的 MCP 配置中登记：\n  command: ${process.execPath}\n  args: ["--no-warnings", "${script}", "mcp"]\n  env: { "OPENBACKLOT_TOKEN": "<上面的凭据>" }`;
    }
    if (action === 'config' && name) {
      const { formatHostConfig } = await import('../apps/service/host-cli.js');
      return formatHostConfig({
        platform: name,
        token: flagValue('--token') ?? '<OPENBACKLOT_TOKEN>',
        scriptPath: path.resolve(import.meta.dirname, 'openbacklot.js')
      });
    }
    if (action === 'setup' && name) {
      const { setupHost } = await import('../apps/service/host-cli.js');
      const res = setupHost({
        workspace,
        platform: name,
        configPath: flagValue('--config'),
        rotate: hasFlag('--rotate'),
        dryRun: hasFlag('--dry-run'),
        scriptPath: path.resolve(import.meta.dirname, 'openbacklot.js')
      });
      if (res.dryRun) {
        return `[dry-run] 将写入 ${res.configPath}:\n${res.preview}`;
      }
      return `已完成 ${res.title} (${res.platform}) 配置：\n- 配置文件：${res.configPath}` +
        (res.backupPath ? `\n- 原配置备份：${res.backupPath}` : '');
    }
    if (action === 'doctor') {
      const { runHostDoctor, formatDoctorReport } = await import('../apps/service/host-cli.js');
      const report = await runHostDoctor({ workspace });
      if (!report.ok) process.exitCode = 1;
      return hasFlag('--json') ? report : formatDoctorReport(report);
    }
    if (action === 'list') return workspace.hosts();
    if (action === 'revoke' && name) return `已撤销 ${workspace.revokeHost(name)} 份凭据：${name}`;
    throw Error(usage);
  }

  if (command === 'pack') {
    const workspace = openWorkspace();
    const { ProjectError, createGlobalLibrary } = await import('../packages/project/index.js');
    const { createAssetPackStore } = await import('../packages/project/asset-pack.js');
    const library = createGlobalLibrary(workspace.home, ProjectError);
    const store = createAssetPackStore({ homeDir: workspace.home, library, ProjectError });
    const [action, target, ...flags] = rest;
    if (action === 'list') return store.list();
    if (action === 'import' && target) return store.importPack({ filePath: path.resolve(target) });
    if (action === 'remove' && target) return store.removePack(target, { removeMedia: flags.includes('--remove-media') });
    throw Error(usage);
  }

  if (command === 'example') {
    const workspace = openWorkspace();
    const { exportProjectPack, importProjectPack } = await import('../packages/project/project-pack.js');
    const [action, first, second, ...flags] = rest;
    if (action === 'export' && first && second) {
      const project = openProject(path.resolve(first));
      try {
        const includeMedia = !rest.includes('--no-media');
        const pkg = exportProjectPack({ project, includeMedia });
        const outPath = path.resolve(second);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, pkg.bytes);
        return { path: outPath, filename: pkg.filename, size: pkg.bytes.length, manifest: pkg.manifest };
      } finally { project.close(); }
    }
    if (action === 'import' && first) {
      const idIdx = rest.indexOf('--id');
      const templateId = idIdx >= 0 && rest[idIdx + 1] ? rest[idIdx + 1] : null;
      const imported = importProjectPack({ filePath: path.resolve(first), homeDir: workspace.home, templateId });
      return { id: imported.id, title: imported.record.title, importedMediaCount: imported.importedMediaCount, manifest: imported.manifest };
    }
    throw Error(usage);
  }

  return local(argv);
}

try {
  const result = await main(process.argv.slice(2));
  if (result != null) console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
