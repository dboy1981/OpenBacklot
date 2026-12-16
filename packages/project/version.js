// Single source of truth for OpenBacklot runtime version.
// Reads package.json dynamically (both repo root and bundled plugins/cindy/node/openbacklot),
// with FALLBACK_VERSION kept in sync by distribution/build-cindy-plugin.mjs.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const FALLBACK_VERSION = '0.40.66';

export function readAppVersion() {
  try {
    const pkgPath = fileURLToPath(new URL('../../package.json', import.meta.url));
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (typeof pkg.version === 'string' && pkg.version.trim()) return pkg.version.trim();
  } catch {}
  return FALLBACK_VERSION;
}

export const APP_VERSION = readAppVersion();
