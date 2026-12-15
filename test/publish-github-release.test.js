import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveGhBinary, parsePublishArgs, prepareReleasePlan, buildGhCreateArgs, publishGithubRelease } from '../distribution/publish-github-release.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('发布时默认从 PATH 查找 gh，也支持指定含空格的可执行文件路径', () => {
  assert.equal(resolveGhBinary({}), 'gh');
  assert.equal(resolveGhBinary({ GH_BIN: ' ' }), 'gh');
  assert.equal(resolveGhBinary({ GH_BIN: 'tools/GitHub CLI/gh' }), 'tools/GitHub CLI/gh');
});

test('parsePublishArgs 与 buildGhCreateArgs 正确解析发版参数', () => {
  const parsed = parsePublishArgs(['--bump', 'minor', '--notes', '新功能', '--prerelease', '--dry-run']);
  assert.equal(parsed.bump, 'minor');
  assert.equal(parsed.notes, '新功能');
  assert.equal(parsed.prerelease, true);
  assert.equal(parsed.dryRun, true);

  const args = buildGhCreateArgs({
    tag: 'v0.32.0',
    archivePath: '/tmp/openbacklot-0.32.0.cindy',
    deepseekPath: '/tmp/dsh-plugin-openbacklot-0.32.0.zip',
    checksumPath: '/tmp/SHA256SUMS',
    repo: 'dboy1981/OpenBacklot',
    notes: '新功能',
    prerelease: true
  });
  assert.deepEqual(args, [
    'release', 'create', 'v0.32.0', '/tmp/openbacklot-0.32.0.cindy',
    '/tmp/dsh-plugin-openbacklot-0.32.0.zip', '/tmp/SHA256SUMS',
    '-R', 'dboy1981/OpenBacklot',
    '--title', 'v0.32.0',
    '--notes', '新功能',
    '--prerelease'
  ]);
});

test('prepareReleasePlan 验证当前仓库可生成完整 GitHub Release 计划', () => {
  const plan = prepareReleasePlan(REPO_ROOT);
  assert.equal(plan.repo, process.env.OPENBACKLOT_GITHUB_RELEASE || 'dboy1981/OpenBacklot');
  assert.match(plan.tag, /^v\d+\.\d+\.\d+/);
  assert.equal(fs.existsSync(plan.archivePath), true);
  assert.equal(fs.existsSync(plan.deepseekPath), true);
  assert.ok(plan.notes.length > 0);
});

test('publishGithubRelease 拦截重复发布并在 dry-run/发布时按序调用 gh', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-pub-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pluginDir = path.join(dir, 'plugins/cindy');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'main.js'), '// stub\n');
  fs.writeFileSync(path.join(pluginDir, 'settings.html'), '<div></div>\n');
  fs.writeFileSync(path.join(pluginDir, 'openbacklot-1.2.3.cindy'), 'zip');
  fs.writeFileSync(path.join(pluginDir, 'ghost.json'), JSON.stringify({
    schemaVersion: 3,
    minCindyVersion: '0.1.157',
    id: 'openbacklot',
    version: '1.2.3',
    releaseNotes: '修复稳定性',
    entry: 'main.js',
    settingsHtml: 'settings.html',
    githubRelease: 'dboy1981/OpenBacklot',
    tools: [{ name: 'ping', parameters: { type: 'object', properties: {} } }]
  }));

  assert.throws(() => prepareReleasePlan(dir), /build:deepseek/);
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'dist/dsh-plugin-openbacklot-1.2.3.zip'), 'deepseek');

  // 1. 若 Release 已存在，直接拒绝覆盖
  assert.throws(() => publishGithubRelease({
    repoRoot: dir,
    argv: ['--skip-build'],
    ghBin: 'gh',
    runExec: (_bin, args) => {
      if (args[0] === 'auth') return 'ok';
      if (args[0] === 'release' && args[1] === 'view') return '{"tagName":"v1.2.3"}';
      throw Error('unexpected');
    }
  }), /已存在/);

  // 2. 不存在且 --dry-run 时不调用 release create
  const calls = [];
  const dry = publishGithubRelease({
    repoRoot: dir,
    argv: ['--skip-build', '--dry-run'],
    ghBin: 'gh',
    runExec: (_bin, args) => {
      calls.push(args);
      if (args[0] === 'auth') return 'ok';
      if (args[0] === 'release' && args[1] === 'view') throw Error('not found');
      throw Error('should not create in dry-run');
    }
  });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.published, false);
  assert.equal(calls.some(a => a[1] === 'create'), false);

  // 3. 正式发布调用 gh release create 并返回 URL
  const pub = publishGithubRelease({
    repoRoot: dir,
    argv: ['--skip-build'],
    ghBin: 'gh',
    runExec: (_bin, args) => {
      if (args[0] === 'auth') return 'ok';
      if (args[0] === 'release' && args[1] === 'view') throw Error('not found');
      if (args[0] === 'release' && args[1] === 'create') return 'https://github.com/dboy1981/OpenBacklot/releases/tag/v1.2.3\n';
      throw Error('unexpected');
    }
  });
  assert.equal(pub.published, true);
  const sums = fs.readFileSync(pub.plan.checksumPath, 'utf8').trim().split('\n');
  assert.equal(sums.length, 2);
  assert.match(sums[0], /^[a-f0-9]{64}  openbacklot-1\.2\.3\.cindy$/);
  assert.match(sums[1], /^[a-f0-9]{64}  dsh-plugin-openbacklot-1\.2\.3\.zip$/);
  assert.equal(pub.url, 'https://github.com/dboy1981/OpenBacklot/releases/tag/v1.2.3');
});
