import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openWorkspace } from '../apps/service/workspace.js';
import { formatHostConfig, setupHost, upsertTomlMcpServer, runHostDoctor, formatDoctorReport, supportedPlatforms } from '../apps/service/host-cli.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('host config 为主流平台生成正确格式的 MCP 配置', () => {
  const claude = JSON.parse(formatHostConfig({ platform: 'claude-code', token: 'tok_1', nodePath: '/usr/bin/node', scriptPath: '/app/bin/openbacklot.js' }));
  assert.equal(claude.mcpServers.openbacklot.command, '/usr/bin/node');
  assert.equal(claude.mcpServers.openbacklot.env.OPENBACKLOT_TOKEN, 'tok_1');

  const opencode = JSON.parse(formatHostConfig({ platform: 'opencode', token: 'tok_2', nodePath: '/usr/bin/node', scriptPath: '/app/bin/openbacklot.js' }));
  assert.deepEqual(opencode.mcp.openbacklot.command, ['/usr/bin/node', '--no-warnings', '/app/bin/openbacklot.js', 'mcp']);
  assert.equal(opencode.mcp.openbacklot.environment.OPENBACKLOT_TOKEN, 'tok_2');

  const codex = formatHostConfig({ platform: 'codex', token: 'tok_3', nodePath: '/usr/bin/node', scriptPath: '/app/bin/openbacklot.js' });
  assert.match(codex, /\[mcp_servers\.openbacklot\]/);
  assert.match(codex, /OPENBACKLOT_TOKEN = "tok_3"/);

  assert.throws(() => formatHostConfig({ platform: 'unknown-agent' }), /不支持的平台/);
});

test('host setup 安全合并 JSON / TOML 配置、保留其他项、备份原文件且不接触 Skill', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-host-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const workspace = openWorkspace(home);

  // 1. dry-run 不落盘也不签发凭据
  const claudeCfg = path.join(dir, 'claude.json');
  const skillDir = path.join(dir, 'skills');
  const dry = setupHost({ workspace, platform: 'claude-code', configPath: claudeCfg, skillDir, dryRun: true, homeDir: dir });
  assert.equal(dry.tokenIssued, false);
  assert.equal(fs.existsSync(claudeCfg), false);
  assert.equal(workspace.hosts().length, 0);

  assert.equal(fs.existsSync(skillDir), false);
  const custom = path.join(skillDir, 'openbacklot-preferences', 'SKILL.md');
  fs.mkdirSync(path.dirname(custom), {recursive:true});
  fs.writeFileSync(custom, 'personal');

  // 2. 合并已有 JSON 配置，备份 .bak ，旧版自定义文件保持原样
  fs.writeFileSync(claudeCfg, JSON.stringify({ mcpServers: { other: { command: 'other-mcp' } }, theme: 'dark' }, null, 2));
  const res = setupHost({ workspace, platform: 'claude-code', configPath: claudeCfg, skillDir, homeDir: dir });
  assert.equal(res.tokenIssued, true);
  assert.ok(fs.existsSync(res.backupPath));
  const saved = JSON.parse(fs.readFileSync(claudeCfg, 'utf8'));
  assert.equal(saved.theme, 'dark');
  assert.equal(saved.mcpServers.other.command, 'other-mcp');
  assert.ok(saved.mcpServers.openbacklot.env.OPENBACKLOT_TOKEN.startsWith('obh_'));
  assert.equal(res.skill.synced, false);
  assert.deepEqual(fs.readdirSync(skillDir), ['openbacklot-preferences']);
  assert.equal(fs.readFileSync(custom,'utf8'), 'personal');

  // 3. 重复 setup 默认拒绝，传 --rotate 才轮换
  assert.throws(() => setupHost({ workspace, platform: 'claude-code', configPath: claudeCfg, skillDir, homeDir: dir }), /--rotate/);
  const rotated = setupHost({ workspace, platform: 'claude-code', configPath: claudeCfg, skillDir, rotate: true, homeDir: dir });
  assert.equal(rotated.tokenIssued, true);
  assert.equal(workspace.hosts().filter(h => h.name === 'claude-code' && !h.revoked).length, 1);

  // 4. Codex TOML 幂等更新，保留已有 TOML 段
  const codexCfg = path.join(dir, 'config.toml');
  fs.writeFileSync(codexCfg, 'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.openbacklot]\ncommand = "old"\n\n[mcp_servers.openbacklot.env]\nOPENBACKLOT_TOKEN = "old"\n');
  setupHost({ workspace, platform: 'codex', configPath: codexCfg, noSkill: true, homeDir: dir });
  const tomlOut = fs.readFileSync(codexCfg, 'utf8');
  assert.match(tomlOut, /model = "gpt-5"/);
  assert.match(tomlOut, /\[mcp_servers\.other\]/);
  assert.equal((tomlOut.match(/\[mcp_servers\.openbacklot\]/g) ?? []).length, 1);
  assert.doesNotMatch(tomlOut, /OPENBACKLOT_TOKEN = "old"/);

  // 验证 upsertTomlMcpServer 对末尾节也正确替换
  const replaced = upsertTomlMcpServer('[a]\nx = 1\n[mcp_servers.openbacklot]\ncommand = "1"\n', '[mcp_servers.openbacklot]\ncommand = "2"');
  assert.match(replaced, /\[a\]\nx = 1/);
  assert.match(replaced, /command = "2"/);
  assert.doesNotMatch(replaced, /command = "1"/);
});

test('host doctor 汇总运行时、Cindy 插件门禁与 CLI 输出', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-doctor-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const workspace = openWorkspace(home);
  workspace.addHost('codex');

  const report = await runHostDoctor({ workspace, homeDir: dir });
  assert.equal(report.ok, true);
  assert.equal(report.runtime.sqliteAvailable, true);
  assert.equal(report.cindyPlugin.ok, true);
  assert.equal(report.cindyPlugin.versionAligned, true);
  assert.equal(report.hosts.active[0].name, 'codex');

  const cli = execFileSync(process.execPath, ['--no-warnings', path.join(REPO_ROOT, 'bin/openbacklot.js'), 'host', 'doctor', '--json'], {
    env: { ...process.env, OPENBACKLOT_HOME: home },
    encoding: 'utf8'
  });
  const parsed = JSON.parse(cli);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.hosts.active.length, 1);
  assert.ok(parsed.browserUpload?.guidance?.playwrightMcp);
  assert.ok(parsed.browserUpload?.guidance?.cindy);
  assert.ok(parsed.browserUpload?.guidance?.openclaw);

  const text = formatDoctorReport(parsed);
  assert.doesNotMatch(text, /\[object Object\]/);
  assert.match(text, /stage_upload/);
});

test('仓库自带的 skills/openbacklot/SKILL.md 符合 Agent Skills 规范并与支持平台同步', () => {
  const skillPath = path.join(REPO_ROOT, 'skills', 'openbacklot', 'SKILL.md');
  assert.ok(fs.existsSync(skillPath), '缺少 skills/openbacklot/SKILL.md');
  const raw = fs.readFileSync(skillPath, 'utf8');
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  assert.ok(fm, 'SKILL.md 缺少 YAML frontmatter');
  const nameMatch = fm[1].match(/^name:\s*(.+)$/m);
  const descMatch = fm[1].match(/^description:\s*(.+)$/m);
  assert.equal(nameMatch?.[1]?.trim(), 'openbacklot');
  const desc = descMatch?.[1]?.trim() ?? '';
  assert.ok(desc.length > 20 && desc.length <= 1024, 'description 长度不合法');

  for (const platform of Object.keys(supportedPlatforms())) {
    if (platform === 'stdio') continue;
    assert.ok(raw.includes(`\`${platform}\``), `SKILL.md 缺少一键平台说明：${platform}`);
  }
  for (const cmd of ['host setup', 'host doctor', 'host add', 'host revoke']) {
    assert.ok(raw.includes(cmd), `SKILL.md 缺少命令说明：${cmd}`);
  }
});
