import fs from 'node:fs';
import { publicSkills } from './skill-files.mjs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const name = 'dsh-plugin-openbacklot';
const dist = path.join(root, 'dist');
const archive = name + '-' + pkg.version + '.zip';
fs.mkdirSync(dist, { recursive: true });
const stage = fs.mkdtempSync(path.join(dist, '.deepseek-'));
const bundle = path.join(stage, name);

function copy(source, target = source) {
  const from = path.join(root, source);
  if (!fs.lstatSync(from).isFile()) throw Error('Expected a regular file: ' + source);
  const to = path.join(bundle, target);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function copyRuntime(directory) {
  for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
    if (entry.name.startsWith('.') || /^(docs?|node_modules|__pycache__)$/i.test(entry.name)) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) copyRuntime(file);
    else if (entry.isFile() && /\.(js|py|html|css|svg)$/.test(entry.name)) copy(file);
  }
}

try {
  for (const directory of ['apps/service', 'apps/workbench', 'packages/project', 'packages/production', 'packages/media']) {
    copyRuntime(directory);
  }
  for (const rel of [
    'manifest.json', 'background.js', 'bridge-relay.js', 'platform-adapters.js', 'content-fill.js',
    'popup.html', 'popup.css', 'popup.js', 'README.md',
    'icons/icon-16.png', 'icons/icon-48.png', 'icons/icon-128.png'
  ]) copy('extensions/publish-companion/' + rel);
  for (const file of publicSkills(root).files) copy(file);
  // Runtime JSON is opt-in. Do not include arbitrary workspace or project data.
  for (const lang of ['zh-TW', 'en', 'ja', 'ko']) copy('apps/workbench/locales/' + lang + '.json');
  for (const file of [
    'LICENSE', 'bin/openbacklot.js', 'packages/production/previz/doorway.json',
    'packages/media/runtime/avatar-mac.lock', 'packages/media/runtime/whisper-cli-darwin-arm64',
    'packages/media/runtime/whisper-LICENSE', 'packages/media/runtime/whisper-cpp-LICENSE',
    'plugins/deepseek/index.js', 'plugins/deepseek/bridge.js'
  ]) copy(file);
  for (const file of ['cordis.patch.yml', 'locale/en.json', 'locale/zh.json', 'README.md']) {
    copy('plugins/deepseek/' + file, file);
  }
  copy('plugins/cindy/assets/icon.png', 'icon.png');
  const manifest = {
    name, version: pkg.version, license: pkg.license, repository: pkg.repository, private: true,
    description: 'OpenBacklot local film production and video editing tools for DeepSeek Harness',
    type: 'module', engines: pkg.engines,
    main: './plugins/deepseek/index.js',
    icon: './icon.png',
    exports: {
      '.': './plugins/deepseek/index.js',
      './package.json': './package.json',
      './locale/*.json': './locale/*.json',
      './icon': './icon.png'
    },
    files: ['skills', 'plugins', 'apps', 'packages', 'extensions', 'bin', 'locale', 'cordis.patch.yml', 'icon.png', 'README.md', 'LICENSE'],
    dsh: { bundle: { patch: './cordis.patch.yml' } }
  };
  fs.writeFileSync(path.join(bundle, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  execFileSync('zip', ['-q', '-r', archive, name], { cwd: stage });
  fs.renameSync(path.join(stage, archive), path.join(dist, archive));
  console.log('DeepSeek Harness bundle: dist/' + archive);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
