// Build and publish both OpenBacklot plugins together for a manual release.
// Usage:
//   node --no-warnings distribution/publish-github-release.mjs [--bump patch|minor|major] [--no-bump] [--notes "..."] [--skip-build] [--prerelease] [--dry-run]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validateCindyPlugin } from './cindy-manifest-check.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function resolveGhBinary(env = process.env) {
  // execFileSync resolves the platform's executable via PATH.
  return env.GH_BIN?.trim() || 'gh';
}

export function parsePublishArgs(argv = []) {
  const flagVal = name => {
    const idx = argv.indexOf(name);
    return idx >= 0 && argv[idx + 1] && !argv[idx + 1].startsWith('--') ? argv[idx + 1] : null;
  };
  return {
    bump: flagVal('--bump'),
    noBump: argv.includes('--no-bump'),
    notes: flagVal('--notes'),
    skipBuild: argv.includes('--skip-build'),
    prerelease: argv.includes('--prerelease'),
    dryRun: argv.includes('--dry-run'),
    repoOverride: flagVal('--repo')
  };
}

export function prepareReleasePlan(repoRoot, opts = {}) {
  const pluginDir = path.join(repoRoot, 'plugins/cindy');
  const check = validateCindyPlugin(pluginDir);
  if (!check.ok) {
    throw Error('Cindy 插件静态校验未通过，已中止发布：\n- ' + check.errors.join('\n- '));
  }
  const ghost = JSON.parse(fs.readFileSync(path.join(pluginDir, 'ghost.json'), 'utf8'));
  const targetRepo = opts.repoOverride || ghost.githubRelease;
  if (!targetRepo) {
    throw Error('plugins/cindy/ghost.json 未配置 githubRelease（owner/repository）');
  }
  const tag = `v${ghost.version}`;
  const assetName = `${ghost.id}-${ghost.version}.cindy`;
  const archivePath = path.join(pluginDir, assetName);
  if (!fs.existsSync(archivePath)) {
    throw Error(`找不到打包产物：${archivePath}（请先运行 npm run build:cindy）`);
  }
  const deepseekName = `dsh-plugin-openbacklot-${ghost.version}.zip`;
  const deepseekPath = path.join(repoRoot, 'dist', deepseekName);
  if (!fs.existsSync(deepseekPath)) {
    throw Error(`找不到打包产物：${deepseekPath}（请先运行 npm run build:deepseek）`);
  }
  const checksumPath = path.join(repoRoot, 'dist', 'SHA256SUMS');
  const notes = (opts.notes || ghost.releaseNotes || `Release ${tag}`).trim();
  return {
    pluginDir,
    repo: targetRepo,
    id: ghost.id,
    version: ghost.version,
    tag,
    assetName,
    archivePath,
    deepseekName,
    deepseekPath,
    checksumPath,
    notes,
    prerelease: Boolean(opts.prerelease),
    warnings: check.warnings
  };
}

export function buildGhCreateArgs(plan) {
  const args = [
    'release', 'create', plan.tag, plan.archivePath, plan.deepseekPath, plan.checksumPath,
    '-R', plan.repo,
    '--title', plan.tag,
    '--notes', plan.notes
  ];
  if (plan.prerelease) args.push('--prerelease');
  return args;
}

export function publishGithubRelease({
  repoRoot = REPO_ROOT,
  argv = [],
  runExec = execFileSync,
  ghBin = resolveGhBinary()
} = {}) {
  const opts = parsePublishArgs(argv);

  if (!opts.skipBuild) {
    const buildArgs = ['--no-warnings', path.join(repoRoot, 'distribution/build-cindy-plugin.mjs')];
    if (opts.bump) buildArgs.push('--bump', opts.bump);
    if (opts.noBump) buildArgs.push('--no-bump');
    if (opts.notes) buildArgs.push('--notes', opts.notes);
    const env = { ...process.env };
    if (opts.repoOverride) env.OPENBACKLOT_GITHUB_RELEASE = opts.repoOverride;
    runExec(process.execPath, buildArgs, { cwd: repoRoot, stdio: 'inherit', env });
    runExec(process.execPath, [path.join(repoRoot, 'distribution/build-deepseek-plugin.mjs')], { cwd: repoRoot, stdio: 'inherit' });
  }

  const plan = prepareReleasePlan(repoRoot, opts);
  for (const warning of plan.warnings) console.warn('提示：' + warning);

  // Check gh authentication.
  try {
    runExec(ghBin, ['auth', 'status'], { cwd: repoRoot, stdio: 'pipe', encoding: 'utf8' });
  } catch (err) {
    throw Error(`gh 未安装或尚未登录 GitHub（请先运行 gh auth login）：${err.message}`);
  }

  // Prevent overwriting an already published release tag accidentally.
  let exists = false;
  try {
    runExec(ghBin, ['release', 'view', plan.tag, '-R', plan.repo, '--json', 'tagName'], { cwd: repoRoot, stdio: 'pipe', encoding: 'utf8' });
    exists = true;
  } catch {}
  if (exists) {
    throw Error(`GitHub Release ${plan.tag} 已存在于 ${plan.repo}。请先递增版本号（如加 --bump patch）后再发布，避免覆盖已有版本。`);
  }

  if (opts.dryRun) {
    return { published: false, dryRun: true, plan, args: buildGhCreateArgs(plan) };
  }

  const checksums = [plan.archivePath, plan.deepseekPath].map(file => {
    const digest = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    return digest + '  ' + path.basename(file);
  });
  fs.writeFileSync(plan.checksumPath, checksums.join('\n') + '\n');
  const out = runExec(ghBin, buildGhCreateArgs(plan), { cwd: repoRoot, encoding: 'utf8' });
  const url = String(out || '').trim() || `https://github.com/${plan.repo}/releases/tag/${plan.tag}`;
  return { published: true, dryRun: false, plan, url };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const res = publishGithubRelease({ argv: process.argv.slice(2) });
    if (res.dryRun) {
      console.log(`[dry-run] 准备发布 ${res.plan.assetName}、${res.plan.deepseekName}、SHA256SUMS → ${res.plan.repo} (${res.plan.tag})`);
      console.log(`[dry-run] notes: ${res.plan.notes}`);
    } else {
      console.log(`已发布 GitHub Release：${res.url}`);
    }
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
