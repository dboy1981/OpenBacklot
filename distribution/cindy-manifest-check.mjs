// Static contract gates for Cindy plugin packages (schemaVersion 3).
// Checks manifest constraints, file existence with exact disk casing, and locale alignment.
import fs from 'node:fs';
import path from 'node:path';

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ICON_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const MAX_TOOLS = 48;
const MAX_SCHEMA_BYTES = 16384;
const MAX_STARTUP_SCHEMA_BYTES = 4096;
const MAX_LOCALE_BYTES = 64 * 1024;
const MAX_ICON_BYTES = 184320;
// OpenBacklot's own budget for JSON.stringify(ghost.tools), not a Cindy host rule (the host limits are above).
// The manifest is sent with every task, so it stays bounded; the build and the tests both read this value.
export const TOOLS_BUDGET_BYTES = 20000;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ID_RE = /^[a-z0-9-]{1,32}$/;
const GITHUB_RELEASE_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// Verify relative path exists on disk with exact case on every path segment (important for macOS/Windows -> Linux parity).
export function existsExactCase(root, relPath) {
  if (typeof relPath !== 'string' || !relPath || path.isAbsolute(relPath)) return false;
  const parts = relPath.split('/').filter(Boolean);
  if (!parts.length || parts.some(p => p === '.' || p === '..' || p.includes('\\'))) return false;
  let current = root;
  for (const part of parts) {
    let entries;
    try { entries = fs.readdirSync(current); }
    catch { return false; }
    if (!entries.includes(part)) return false;
    current = path.join(current, part);
  }
  return fs.existsSync(current);
}

function checkReserved(keys, label, errors) {
  for (const key of keys) {
    if (RESERVED_KEYS.has(key)) errors.push(`${label} 不能使用保留键：${key}`);
  }
}

export function validateCindyPlugin(pluginDir) {
  const errors = [];
  const warnings = [];
  const manifestPath = path.join(pluginDir, 'ghost.json');
  if (!fs.existsSync(manifestPath)) {
    return { ok: false, errors: ['缺少 ghost.json'], warnings };
  }

  let ghost;
  try { ghost = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); }
  catch (err) { return { ok: false, errors: [`ghost.json 不是合法 JSON：${err.message}`], warnings }; }

  if (ghost.schemaVersion !== 3) errors.push(`schemaVersion 必须为 3（当前：${ghost.schemaVersion}）`);
  if (!ID_RE.test(String(ghost.id ?? ''))) errors.push(`id 不合规（限 1-32 位小写字母/数字/连字符）：${ghost.id}`);
  if (!SEMVER_RE.test(String(ghost.version ?? ''))) errors.push(`version 必须符合 SemVer：${ghost.version}`);
  if (!SEMVER_RE.test(String(ghost.minCindyVersion ?? ''))) errors.push(`minCindyVersion 必填且须符合 SemVer：${ghost.minCindyVersion}`);
  if (Object.hasOwn(ghost, 'namespace')) errors.push('ghost.json 不得声明 namespace（含 null）');
  if (Object.hasOwn(ghost, 'anonymous')) errors.push('ghost.json 不得声明 anonymous');
  if (ghost.githubRelease !== undefined) {
    if (!GITHUB_RELEASE_RE.test(String(ghost.githubRelease))) {
      errors.push(`githubRelease 须为 owner/repository 格式：${ghost.githubRelease}`);
    }
    if (!ghost.settingsHtml) {
      errors.push('声明 githubRelease 时必须同时声明 settingsHtml');
    }
  }

  if (ghost.icon !== undefined) {
    const ext = path.extname(String(ghost.icon)).toLowerCase();
    if (!ICON_EXTS.has(ext)) errors.push(`icon 扩展名不支持（限 png/jpg/jpeg/webp/gif，禁止 svg）：${ghost.icon}`);
    if (!existsExactCase(pluginDir, ghost.icon)) errors.push(`icon 文件缺失或路径大小写不匹配：${ghost.icon}`);
    else {
      const iconBytes = fs.statSync(path.join(pluginDir, ghost.icon)).size;
      if (iconBytes > MAX_ICON_BYTES) errors.push(`icon 体积超过跨端上限（${iconBytes} > ${MAX_ICON_BYTES} B）`);
    }
  }

  const tools = Array.isArray(ghost.tools) ? ghost.tools : [];
  if (!tools.length) errors.push('tools 不能为空');
  if (tools.length > MAX_TOOLS) errors.push(`Cindy 插件最多 ${MAX_TOOLS} 个工具（当前：${tools.length}）`);

  const toolMap = new Map();
  checkReserved(tools.map(t => t?.name), 'tool name', errors);
  for (const t of tools) {
    if (!t?.name) { errors.push('存在缺少 name 的工具条目'); continue; }
    if (toolMap.has(t.name)) errors.push(`工具名重复：${t.name}`);
    toolMap.set(t.name, t);
    const bytes = Buffer.byteLength(JSON.stringify(t.parameters ?? {}));
    if (bytes > MAX_SCHEMA_BYTES) errors.push(`工具 ${t.name} 参数体积超限（${bytes} > ${MAX_SCHEMA_BYTES} B）`);
    if (t.exposure && bytes > MAX_STARTUP_SCHEMA_BYTES) {
      errors.push(`启动工具 ${t.name} 参数体积超限（${bytes} > ${MAX_STARTUP_SCHEMA_BYTES} B）`);
    }
  }

  // Check reserved keys in secrets/connections/kv declarations.
  if (ghost.network?.secrets) checkReserved(Object.keys(ghost.network.secrets), 'network.secrets', errors);
  if (ghost.network?.connections) checkReserved(Object.keys(ghost.network.connections), 'network.connections', errors);
  if (Array.isArray(ghost.node?.secretBindings)) {
    checkReserved(ghost.node.secretBindings.map(b => b?.key), 'node.secretBindings', errors);
  }

  // Check referenced files on disk with exact case.
  const fileRefs = [];
  if (ghost.entry) fileRefs.push(['entry', ghost.entry]);
  if (ghost.settingsHtml) fileRefs.push(['settingsHtml', ghost.settingsHtml]);
  if (ghost.panel?.html) fileRefs.push(['panel.html', ghost.panel.html]);
  if (ghost.mainView?.html) fileRefs.push(['mainView.html', ghost.mainView.html]);
  if (ghost.taskView?.html) fileRefs.push(['taskView.html', ghost.taskView.html]);
  if (ghost.node?.entry) {
    fileRefs.push(['node.entry', ghost.node.entry]);
    if (!/\.(c?js)$/.test(ghost.node.entry)) errors.push(`node.entry 必须为 .js 或 .cjs：${ghost.node.entry}`);
  }
  for (const e of ghost.node?.entries ?? []) {
    fileRefs.push(['node.entries', e]);
    if (!/\.(c?js)$/.test(e)) errors.push(`node.entries 必须为 .js 或 .cjs：${e}`);
  }
  for (const res of ghost.mcpApps?.ui?.resources ?? []) {
    if (res?.file) fileRefs.push([`mcpApps.ui.resources(${res.uri})`, res.file]);
  }
  for (const [lang, file] of Object.entries(ghost.readme ?? {})) {
    fileRefs.push([`readme.${lang}`, file]);
  }
  for (const item of ghost.manual?.items ?? []) {
    if (item?.dir) fileRefs.push([`manual(${item.name})`, `${item.dir}/MANUAL.md`]);
  }
  for (const item of ghost.skill?.items ?? []) {
    if (item?.dir) fileRefs.push([`skill(${item.name})`, `${item.dir}/SKILL.md`]);
  }
  for (const [label, rel] of fileRefs) {
    if (!existsExactCase(pluginDir, rel)) errors.push(`${label} 引用文件缺失或大小写不一致：${rel}`);
  }

  // Validate locales structure, size, and key alignment against ghost.json.
  if (ghost.locales) {
    if (!ghost.locales.en) errors.push('声明 locales 时必须提供 en 回退语言');
    for (const [lang, rel] of Object.entries(ghost.locales)) {
      if (!existsExactCase(pluginDir, rel)) {
        errors.push(`locales.${lang} 文件缺失或大小写不一致：${rel}`);
        continue;
      }
      const full = path.join(pluginDir, rel);
      const bytes = fs.statSync(full).size;
      if (bytes > MAX_LOCALE_BYTES) errors.push(`locales.${lang} 超过 64KB 上限（${bytes} B）`);
      let data;
      try { data = JSON.parse(fs.readFileSync(full, 'utf8')); }
      catch (err) { errors.push(`locales.${lang} 不是合法 JSON：${err.message}`); continue; }

      for (const [toolName, tLocale] of Object.entries(data.tools ?? {})) {
        const target = toolMap.get(toolName);
        if (!target) {
          errors.push(`locales.${lang} 包含未在 ghost.json 声明的工具：${toolName}`);
          continue;
        }
        if (tLocale.description !== undefined && (typeof tLocale.description !== 'string' ||
            !tLocale.description.trim() || tLocale.description.length > 1024)) {
          errors.push(`locales.${lang} 工具 ${toolName} 的 description 须为 1–1024 个字符`);
        }
        for (const ptr of Object.keys(tLocale.parameters ?? {})) {
          const propMatch = ptr.match(/^\/properties\/([^/]+)$/);
          if (propMatch && !Object.hasOwn(target.parameters?.properties ?? {}, propMatch[1])) {
            errors.push(`locales.${lang} 工具 ${toolName} 包含不存在的参数指针：${ptr}`);
          }
        }
      }
    }
  }

  // Check bundled runtime package.json version alignment when present.
  const bundledPkgPath = path.join(pluginDir, 'node/openbacklot/package.json');
  if (fs.existsSync(bundledPkgPath)) {
    try {
      const bundledPkg = JSON.parse(fs.readFileSync(bundledPkgPath, 'utf8'));
      if (bundledPkg.version !== ghost.version) {
        errors.push(`随包运行时版本（${bundledPkg.version}）与 ghost.json 版本（${ghost.version}）不一致`);
      }
    } catch (err) {
      errors.push(`node/openbacklot/package.json 解析失败：${err.message}`);
    }
  }

  // Warn when multiple .cindy archives accumulate inside the source directory.
  const cindyArchives = fs.readdirSync(pluginDir).filter(name => name.endsWith('.cindy'));
  if (cindyArchives.length > 1) {
    warnings.push(`插件源码目录中存在 ${cindyArchives.length} 个 .cindy 安装包，建议清理历史包或归档至独立发布目录`);
  }

  return { ok: errors.length === 0, errors, warnings, toolCount: tools.length };
}
