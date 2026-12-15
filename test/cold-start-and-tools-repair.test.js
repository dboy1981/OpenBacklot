// 跨平台工具检测与自助修复（macOS / Windows / Linux）、工作区默认策略及一句话起盘写拍解耦测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { candidateDirs, inspectToolsRepair, repairTool } from '../packages/media/tools.js';
import { openWorkspace } from '../apps/service/workspace.js';
import { startService } from '../apps/service/server.js';

async function boot(home, opts = {}) {
  const svc = await startService({ home, port: 0, pollMs: 50, ...opts });
  let rpc = 0;
  const host = token => async (name, args = {}) => {
    const res = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body = null) => {
    const r = await fetch(svc.url + '/api' + route, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, headers: r.headers, data };
  };
  return { svc, host, web };
}

test('跨平台 candidateDirs 与 inspectToolsRepair（macOS / Windows / Linux）', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-tools-os-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // 1. Windows WinGet portable package layout
  const winHome = path.join(root, 'win-home');
  const wingetBin = path.join(winHome, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Packages', 'Gyan.FFmpeg_8.0', 'ffmpeg-8.0-full_build', 'bin');
  const wingetLinks = path.join(winHome, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links');
  fs.mkdirSync(wingetBin, { recursive: true });
  fs.mkdirSync(wingetLinks, { recursive: true });
  fs.writeFileSync(path.join(wingetBin, 'ffmpeg.exe'), '');
  fs.writeFileSync(path.join(wingetBin, 'ffprobe.exe'), '');
  fs.writeFileSync(path.join(wingetLinks, 'winget.exe'), '');

  const winDirs = candidateDirs({ platform: 'win32', env: { LOCALAPPDATA: path.join(winHome, 'AppData', 'Local') }, home: winHome });
  assert.ok(winDirs.includes(wingetBin), 'Windows candidateDirs 应自动扫描 WinGet Gyan.FFmpeg bin 目录');
  const winRepair = inspectToolsRepair({
    platform: 'win32',
    env: { LOCALAPPDATA: path.join(winHome, 'AppData', 'Local'), PATH: '' },
    home: winHome
  });
  assert.equal(winRepair.platformLabel, 'Windows');
  assert.equal(winRepair.ffmpegReady, true);
  assert.equal(winRepair.canAutoInstall, true);
  assert.equal(winRepair.preferredMethod, 'winget');

  // 2. Linux non-root with apt-get reports manualRequired instead of hanging on sudo prompt
  const linuxBin = path.join(root, 'linux-bin');
  fs.mkdirSync(linuxBin, { recursive: true });
  fs.writeFileSync(path.join(linuxBin, 'apt-get'), '');
  const linuxRes = await repairTool({ action: 'install', tool: 'ffmpeg', method: 'apt-get' }, {
    platform: 'linux',
    env: { PATH: linuxBin },
    home: path.join(root, 'linux-home'),
    exec: (bin, args, _opts, cb) => {
      if (bin === 'sudo') return cb(Object.assign(new Error('sudo requires password'), { code: 1 }), '', 'sudo: a password is required');
      cb(new Error('unexpected exec: ' + bin));
    }
  });
  assert.equal(linuxRes.ok, false);
  assert.equal(linuxRes.manualRequired, true);
  assert.match(linuxRes.command, /apt-get install -y ffmpeg/);

  // 3. macOS set_path verifies executable, finds sibling ffprobe, persists to workspace.json & re-hydrates env
  const macHome = path.join(root, 'mac-ws');
  const customBinDir = path.join(root, 'custom-mac-ffmpeg');
  fs.mkdirSync(customBinDir, { recursive: true });
  const fakeFfmpeg = path.join(customBinDir, 'ffmpeg');
  const fakeFfprobe = path.join(customBinDir, 'ffprobe');
  fs.writeFileSync(fakeFfmpeg, '');
  fs.writeFileSync(fakeFfprobe, '');

  const ws1 = openWorkspace(macHome);
  const prevEnvFfmpeg = process.env.OPENBACKLOT_FFMPEG;
  const prevEnvFfprobe = process.env.OPENBACKLOT_FFPROBE;
  t.after(() => {
    if (prevEnvFfmpeg == null) delete process.env.OPENBACKLOT_FFMPEG;
    else process.env.OPENBACKLOT_FFMPEG = prevEnvFfmpeg;
    if (prevEnvFfprobe == null) delete process.env.OPENBACKLOT_FFPROBE;
    else process.env.OPENBACKLOT_FFPROBE = prevEnvFfprobe;
  });

  const savedRes = await repairTool({ action: 'set_path', tool: 'ffmpeg', customPath: fakeFfmpeg }, {
    workspace: ws1,
    platform: 'darwin',
    env: { PATH: '' },
    home: root,
    exec: (bin, args, _opts, cb) => {
      assert.equal(bin, fakeFfmpeg);
      assert.deepEqual(args, ['-version']);
      cb(null, 'ffmpeg version 7.1\n', '');
    }
  });
  assert.equal(savedRes.ok, true);
  assert.equal(savedRes.savedPaths.ffmpeg, fakeFfmpeg);
  assert.equal(savedRes.savedPaths.ffprobe, fakeFfprobe);

  delete process.env.OPENBACKLOT_FFMPEG;
  delete process.env.OPENBACKLOT_FFPROBE;
  openWorkspace(macHome);
  assert.equal(process.env.OPENBACKLOT_FFMPEG, fakeFfmpeg, '重新打开工作区应自动恢复持久化 FFmpeg 路径');
  assert.equal(process.env.OPENBACKLOT_FFPROBE, fakeFfprobe, '同目录 ffprobe 也应自动恢复');

  // 4. Windows without any package manager gets portable fallback (canAutoInstall = true) + auto-extract into workspace/bin
  const bareWinHome = path.join(root, 'bare-win');
  const bareWinWs = openWorkspace(path.join(root, 'bare-win-ws'));
  const bareWinRepair = inspectToolsRepair({
    workspace: bareWinWs,
    platform: 'win32',
    arch: 'x64',
    env: { LOCALAPPDATA: path.join(bareWinHome, 'AppData', 'Local'), PATH: '' },
    home: bareWinHome
  });
  assert.equal(bareWinRepair.canAutoInstall, true);
  assert.equal(bareWinRepair.preferredMethod, 'portable');
  const portableRes = await repairTool({ action: 'install', tool: 'ffmpeg', method: 'auto' }, {
    workspace: bareWinWs,
    platform: 'win32',
    arch: 'x64',
    env: { LOCALAPPDATA: path.join(bareWinHome, 'AppData', 'Local'), PATH: '' },
    home: bareWinHome,
    fetch: async () => new Response(Buffer.alloc(2048, 0x50), { status: 200 }),
    exec: (bin, args, _opts, cb) => {
      if (bin === 'tar.exe') {
        const dest = args[args.indexOf('-C') + 1];
        const binSub = path.join(dest, 'ffmpeg-build', 'bin');
        fs.mkdirSync(binSub, { recursive: true });
        fs.writeFileSync(path.join(binSub, 'ffmpeg.exe'), '');
        fs.writeFileSync(path.join(binSub, 'ffprobe.exe'), '');
        return cb(null, '', '');
      }
      if (args[0] === '-version') return cb(null, path.basename(bin, '.exe') + ' version 7.1\n', '');
      cb(new Error('unexpected exec: ' + bin));
    }
  });
  assert.equal(portableRes.ok, true);
  assert.equal(portableRes.method, 'portable');
  assert.equal(portableRes.ffmpegReady, true);
  assert.ok(portableRes.savedPaths.ffmpeg.endsWith(path.join('bin', 'ffmpeg.exe')));
  assert.ok(fs.existsSync(portableRes.savedPaths.ffprobe));
});

test('一句话起盘写拍解耦、confirm_plan 默认授权选项与工作区默认自动授权', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-cold-start-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'ws');
  const projectsDir = path.join(dir, 'projects');
  fs.mkdirSync(projectsDir, { recursive: true });

  const { svc, host, web } = await boot(home);
  t.after(() => svc.close());
  await web('/workspace', { path: projectsDir });
  const token = svc.workspace.addHost('cindy');
  const cindy = host(token);

  // 1. Cold start: create_project(prompt) must guide straight to writing (NOT kickoff_inspect) & include readiness
  const p1 = await cindy('manage_project', { action: 'create',  prompt: '人在江湖，只因江湖有你' });
  assert.equal(p1.quickCreated, true);
  assert.equal(p1.readiness.textReady, true);
  assert.equal(p1.readiness.needUserSetup, true);
  assert.ok(p1.readiness.missing.includes('grant:image'));
  // 写拍彻底解耦：哪怕缺授权也直接推进写稿，不再强弹 6 按钮开局问卷卡；出片前由 Agent 自然对话确认
  assert.equal(p1.guidance.tool, 'get_writing_guide');
  assert.match(p1.guidance.message, /自然语言|写大纲/);

  // 2. confirm_plan asks one thing: which of the three tiers. Each tier button also carries the grant.
  const card = await cindy('complete_task', { projectId: p1.projectId, action: 'confirm_plan' });
  for (const preset of ['one_click_auto', 'managed_fast', 'precision_control']) {
    assert.ok(card.choiceCard.options.some(o => o.send.includes(`preset="${preset}"`) && o.send.includes('grantEffectiveDefaults=true')), preset);
  }

  // 3. Apply workspace recommended routing + enable auto-grant default
  const rec = await web('/routing/recommend', { enableAutoGrant: true });
  assert.equal(rec.status, 200);
  assert.equal(rec.data.defaultKickoff.grantWorkspaceModels, true);
  assert.ok(rec.data.workspace.image?.value);
  assert.ok(rec.data.workspace.video?.value);
  assert.equal(rec.data.workspace.review?.value?.method, 'host-evidence');

  // 4. Subsequent quick-create automatically inherits workspace models + grants (zero PRIVACY_BLOCKED!)
  const p2 = await cindy('manage_project', { action: 'create',  prompt: '第二部无阻塞短剧测试' });
  assert.equal(p2.quickCreated, true);
  assert.ok(!p2.readiness.missing.includes('grant:image'), '开启默认授权后新建作品不应再缺少出图授权');
  assert.ok(!p2.readiness.missing.includes('grant:video'), '开启默认授权后新建作品不应再缺少出片授权');
  if (!p2.readiness.needUserSetup) assert.equal(p2.guidance.tool, 'get_writing_guide', '工作区默认已授权时不再弹开局卡');

  const routeImg = await cindy('manage_project', { action: 'routing',  projectId: p2.projectId, capability: 'image' });
  assert.equal(routeImg.ok, true, '新作品出图路由应立即可用，不再报 PRIVACY_BLOCKED');

  // 5. GET /api/tools & MCP manage_project(repair_tools) return OS repair diagnostics cleanly
  const toolsRes = await web('/tools');
  assert.equal(toolsRes.status, 200);
  assert.ok(toolsRes.data.repair?.platform);
  assert.ok(Array.isArray(toolsRes.data.repair?.recommendedCommands));

  const mcpInspect = await cindy('manage_project', { projectId: p1.projectId, action: 'repair_tools', repairAction: 'inspect' });
  assert.ok(mcpInspect.repair?.platform);
  assert.equal(mcpInspect.repair?.canAutoInstall, true);
});

function windowsFixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-win-repair-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'Windows 用户');
  const local = path.join(home, 'AppData', 'Local');
  const temp = path.join(local, 'Temp');
  const bin = path.join(temp, 'ulala-ffmpeg', 'ffmpeg-master-latest-win64-gpl', 'bin');
  const workspace = openWorkspace(path.join(root, 'workspace'));
  const calls = [];
  const deps = {
    platform: 'win32', home, workspace, env: { PATH: '', LOCALAPPDATA: local, TEMP: temp },
    fetch: async () => { throw new Error('unexpected download'); },
    exec(file, args, _opts, cb) {
      calls.push(file);
      if (file === 'where.exe') return cb(new Error('not on PATH'));
      assert.deepEqual(args, ['-version']);
      cb(null, fs.readFileSync(file, 'utf8'), '');
    }
  };
  const makePair = dir => {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of ['ffmpeg', 'ffprobe']) fs.writeFileSync(path.join(dir, name + '.exe'), name + ' version 7.1\n');
  };
  makePair(bin);
  return { home, bin, temp, deps, workspace, calls, makePair };
}

test('Windows：指定临时 bin 或 exe，在工作区校验一对工具，清理 Temp 之后仍可使用', async t => {
  const { bin, temp, deps, workspace, calls } = windowsFixture(t);
  const before = await repairTool({ action: 'inspect' }, deps);
  assert.equal(before.ffmpegReady, false);
  assert.deepEqual(calls, []);
  assert.deepEqual(workspace.toolPaths(), {});
  const result = await repairTool({ action: 'set_path', customPath: '"' + bin + '"' }, deps);
  assert.equal(result.ffmpegReady, true);
  assert.equal(result.method, 'import');
  assert.deepEqual(result.savedPaths, workspace.toolPaths());
  assert.deepEqual(calls, [result.savedPaths.ffmpeg, result.savedPaths.ffprobe]);
  assert.ok(calls.every(file => file.startsWith(workspace.home + path.sep)));
  fs.rmSync(temp, { recursive: true });
  assert.equal((await repairTool({ action: 'inspect' }, deps)).ffmpegReady, true);
  const again = await repairTool({ action: 'install', method: 'auto' }, deps);
  assert.equal(again.method, 'existing');
  assert.deepEqual(again.savedPaths, result.savedPaths);
  assert.equal(again.ffmpegReady, true);
});

test('Windows：损坏或缺失的 ffprobe 不会覆盖旧路径，自动安装复用现成的 PATH', async t => {
  const { home, bin, deps, workspace, makePair, calls } = windowsFixture(t);
  const stable = path.join(home, 'Apps', 'FFmpeg', 'bin');
  makePair(stable);
  deps.env.PATH = stable;
  deps.env.OPENBACKLOT_FFMPEG = path.join(home, 'deleted.exe');
  const found = await repairTool({ action: 'install', method: 'auto' }, deps);
  assert.equal(found.method, 'existing');
  assert.ok(calls.every(file => file.startsWith(stable)));
  const old = workspace.toolPaths();
  const probe = path.join(bin, 'ffprobe.exe');
  fs.writeFileSync(probe, 'ffmpeg version 7.1\n');
  await assert.rejects(repairTool({ action: 'set_path', customPath: probe }, deps), /ffprobe 校验失败/);
  fs.unlinkSync(probe);
  await assert.rejects(repairTool({ action: 'set_path', customPath: bin }, deps), /缺少 ffprobe/);
  assert.deepEqual(workspace.toolPaths(), old);
  assert.deepEqual(fs.readdirSync(path.join(workspace.home, 'bin')), []);
  fs.writeFileSync(old.ffprobe, 'broken');
  const scan = await repairTool({ action: 'rescan' }, deps);
  assert.equal(scan.ffmpegReady, false);
  assert.equal(scan.tools.ffprobe, null);
  assert.match(scan.message, /ffprobe/);
  assert.deepEqual(workspace.toolPaths(), old);
});

test('Windows：通过一个 exe 定位同目录程序，拒绝不相关的可执行文件', async t => {
  const { bin, deps, calls } = windowsFixture(t);
  const other = path.join(bin, 'other.exe');
  fs.writeFileSync(other, '');
  await assert.rejects(repairTool({ action: 'set_path', customPath: other }, deps), /请指定/);
  assert.deepEqual(calls, []);
  const result = await repairTool({ action: 'install', method: 'auto', customPath: path.join(bin, 'ffprobe.exe') }, deps);
  assert.equal(result.method, 'import');
  assert.equal(result.ffmpegReady, true);
});

test('MCP：配置要求确认，inspect 与工作台、聊天引导一致，并支持 options', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-repair-mcp-')));
  const prev = { ...process.env };
  t.after(() => {
    for (const key of ['OPENBACKLOT_FFMPEG', 'OPENBACKLOT_FFPROBE']) {
      if (prev[key] == null) delete process.env[key];
      else process.env[key] = prev[key];
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { svc, host, web } = await boot(path.join(root, 'ws'));
  t.after(() => svc.close());
  const cindy = host(svc.workspace.addHost('cindy'));
  const config = { action: 'repair_tools', repairAction: 'set_path', customPath: root };
  assert.match((await cindy('manage_project', config)).error.message, /确认/);
  assert.match((await cindy('manage_project', { ...config, userConfirmation: '测试配置' })).error.message, /操作编号/);
  assert.deepEqual(svc.workspace.toolPaths(), {});
  if (process.platform === 'win32') return;
  for (const name of ['ffmpeg', 'ffprobe']) fs.writeFileSync(path.join(root, name), '#!/bin/sh\necho "' + name + ' version 7.1"\n', { mode: 0o755 });
  const set = await cindy('manage_project', { action: 'repair_tools', options: { repairAction: 'set_path', customPath: root }, userConfirmation: '测试配置', operationId: 'test-ff' });
  assert.equal(set.ffmpegReady, true);
  const check = async ready => {
    const status = await cindy('manage_project', { action: 'repair_tools', repairAction: 'inspect' });
    assert.equal(status.ffmpegReady, ready);
    assert.equal(status.repair.ffmpegReady, ready);
    assert.equal(status.tools.ffprobe, ready);
    assert.equal(status.guidance.owner, ready ? 'done' : 'user');
    assert.equal((await web('/tools')).data.ffmpegReady, ready);
    if (!ready) assert.match(status.guidance.button.send, /自动配置/);
  };
  await check(true);
  fs.writeFileSync(path.join(root, 'ffprobe'), '#!/bin/sh\nexit 1\n');
  await check(false);
});
