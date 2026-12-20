import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCindyPlugin } from '../distribution/cindy-manifest-check.mjs';
import { APP_VERSION, FALLBACK_VERSION } from '../packages/project/version.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_DIR = path.join(ROOT_DIR, 'plugins/cindy');

test('当前 plugins/cindy 通过全部 Cindy v3 静态门禁校验且含四语言包、无历史包堆积，且版本号单一来源对齐', () => {
  const res = validateCindyPlugin(PLUGIN_DIR);
  assert.equal(res.ok, true, res.errors.join('; '));
  assert.equal(res.warnings.length, 0, res.warnings.join('; '));
  assert.equal(res.toolCount, 20, 'Cindy 插件收口为 20 个高内聚工具');
  const ghost = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'ghost.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const bundledPkg = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'node/openbacklot/package.json'), 'utf8'));
  assert.equal(APP_VERSION, pkg.version);
  assert.equal(FALLBACK_VERSION, pkg.version);
  assert.equal(ghost.version, pkg.version);
  assert.equal(bundledPkg.version, pkg.version);
  assert.equal(fs.existsSync(path.join(PLUGIN_DIR, `openbacklot-${pkg.version}.cindy`)), true);
  assert.deepEqual(Object.keys(ghost.locales).sort(), ['en', 'ja', 'ko', 'zh-CN']);
  assert.equal(ghost.githubRelease, process.env.OPENBACKLOT_GITHUB_RELEASE || 'dboy1981/OpenBacklot');
});

test('validateCindyPlugin 拦截非法的 githubRelease 配置', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-gh-gate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'main.js'), '// stub\n');
  fs.writeFileSync(path.join(dir, 'ghost.json'), JSON.stringify({
    schemaVersion: 3,
    minCindyVersion: '0.1.157',
    id: 'openbacklot',
    version: '0.1.0',
    entry: 'main.js',
    githubRelease: 'https://github.com/bad/url',
    tools: [{ name: 'ping', parameters: { type: 'object', properties: {} } }]
  }));
  const res = validateCindyPlugin(dir);
  assert.equal(res.ok, false);
  const joined = res.errors.join('\n');
  assert.match(joined, /owner\/repository/);
  assert.match(joined, /settingsHtml/);
});

test('validateCindyPlugin 拦截 schema/保留键/图标/locale 错位等违规项', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-gate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(dir, 'locales'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.js'), '// stub\n');
  fs.writeFileSync(path.join(dir, 'icon.svg'), '<svg></svg>');
  fs.writeFileSync(path.join(dir, 'locales/zh-CN.json'), JSON.stringify({
    tools: {
      missing_tool: { description: '不存在' },
      valid_tool: { description: 'a'.repeat(1025), parameters: { '/properties/ghost_prop': { description: '不存在参数' } } }
    }
  }));
  fs.writeFileSync(path.join(dir, 'ghost.json'), JSON.stringify({
    schemaVersion: 2,
    id: 'Bad_Id',
    version: '1.0',
    namespace: null,
    icon: 'icon.svg',
    entry: 'main.js',
    locales: { 'zh-CN': 'locales/zh-CN.json' },
    tools: [
      { name: 'valid_tool', parameters: { type: 'object', properties: { real: { type: 'string' } } } },
      { name: '__proto__', parameters: { type: 'object', properties: {} } }
    ]
  }));

  const res = validateCindyPlugin(dir);
  assert.equal(res.ok, false);
  const joined = res.errors.join('\n');
  assert.match(joined, /schemaVersion/);
  assert.match(joined, /id 不合规/);
  assert.match(joined, /minCindyVersion/);
  assert.match(joined, /namespace/);
  assert.match(joined, /svg/);
  assert.match(joined, /__proto__/);
  assert.match(joined, /en 回退语言/);
  assert.match(joined, /missing_tool/);
  assert.match(joined, /ghost_prop/);
  assert.match(joined, /description 须为 1–1024/);
});
