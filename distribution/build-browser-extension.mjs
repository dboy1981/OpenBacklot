// Package the OpenBacklot Publish Companion Chrome/Edge MV3 browser extension.
//   node distribution/build-browser-extension.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const extDir = path.join(root, 'extensions/publish-companion');
const manifestPath = path.join(extDir, 'manifest.json');
const dist = path.join(root, 'dist');

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
if (manifest.manifest_version !== 3) {
  throw Error('extensions/publish-companion/manifest.json 须为 Manifest V3');
}
// Keep Chrome extension numeric version synced with package.json (strip prerelease suffixes for Chrome compatibility).
const chromeVersion = String(pkg.version).replace(/-.*$/, '');
if (manifest.version !== chromeVersion) {
  manifest.version = chromeVersion;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
}

const allowedFiles = [
  'manifest.json',
  'background.js',
  'bridge-relay.js',
  'platform-adapters.js',
  'content-fill.js',
  'popup.html',
  'popup.css',
  'popup.js',
  'README.md',
  'icons/icon-16.png',
  'icons/icon-48.png',
  'icons/icon-128.png'
];

for (const rel of allowedFiles) {
  const full = path.join(extDir, rel);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    throw Error('扩展缺少必要文件：' + rel);
  }
}

fs.mkdirSync(dist, { recursive: true });
const stage = fs.mkdtempSync(path.join(dist, '.ext-'));
const bundleName = 'openbacklot-publish-companion';
const archive = `${bundleName}-${pkg.version}.zip`;
const bundleDir = path.join(stage, bundleName);

try {
  for (const rel of allowedFiles) {
    const to = path.join(bundleDir, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(extDir, rel), to);
  }
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(bundleDir, 'LICENSE'));
  execFileSync('zip', ['-q', '-r', archive, bundleName], { cwd: stage });
  fs.renameSync(path.join(stage, archive), path.join(dist, archive));
  console.log('Browser Publish Companion bundle: dist/' + archive);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
