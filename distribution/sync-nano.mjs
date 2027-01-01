#!/usr/bin/env node
// Sync and verify locked pure modules from upstream dboy1981/ob-nano (zero npm dependencies).
// Usage:
//   node distribution/sync-nano.mjs --ref <sha> --add framing,delivery  # Register additional src/*.js modules
//   node distribution/sync-nano.mjs --module audio-edit --ref <sha>     # Pin one pure module independently
//   node distribution/sync-nano.mjs --check                 # Offline SHA256 verification against LOCK.json
//   node distribution/sync-nano.mjs --ref v0.2.4            # Fetch from GitHub tag/commit and update LOCK.json
//   node distribution/sync-nano.mjs --source /path/ob-nano  # Sync from a local ob-nano checkout and update LOCK.json
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_LOCK_PATH = path.join(ROOT, 'packages', 'media', 'nano', 'LOCK.json');

// Normalize CRLF -> LF before hashing/writing so Windows core.autocrlf never causes false mismatches.
export function normalizeText(raw) {
  return String(raw).replace(/\r\n/g, '\n');
}

export function sha256Text(text) {
  return crypto.createHash('sha256').update(normalizeText(text), 'utf8').digest('hex');
}

export function readLock(lockPath = DEFAULT_LOCK_PATH) {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  if (!lock || !Array.isArray(lock.files) || !lock.upstream) {
    throw new Error(`Invalid LOCK.json: ${lockPath}`);
  }
  return lock;
}

export function verifyNanoVendor({ rootDir = ROOT, lockPath = DEFAULT_LOCK_PATH } = {}) {
  const lock = readLock(lockPath);
  const errors = [];
  for (const entry of lock.files) {
    const dest = path.resolve(rootDir, entry.dest);
    if (!fs.existsSync(dest)) {
      errors.push(`Missing vendored file: ${entry.dest} (from ${entry.src})`);
      continue;
    }
    const actual = sha256Text(fs.readFileSync(dest, 'utf8'));
    if (actual !== entry.sha256) {
      errors.push(
        `SHA256 mismatch for ${entry.dest}: expected ${entry.sha256.slice(0, 12)}, got ${actual.slice(0, 12)}. ` +
        'Do not hand-edit files under packages/media/nano/; update ob-nano upstream and run `npm run sync:nano`.'
      );
    }
  }
  return { ok: errors.length === 0, ref: lock.ref, count: lock.files.length, errors };
}

function readGitHead(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

export async function syncNanoVendor({
  rootDir = ROOT,
  lockPath = DEFAULT_LOCK_PATH,
  sourceDir = null,
  ref = null,
  add = [],
  moduleName = null,
  fetchImpl = globalThis.fetch
} = {}) {
  const lock = readLock(lockPath);
  const nextRef = ref || (sourceDir ? (readGitHead(sourceDir) || 'local') : lock.ref);
  if (!nextRef) throw new Error('Please specify --ref <tag|sha> or --source <local-ob-nano-dir>');

  const entries = [...lock.files];
  // New pure modules enter the same lock and verification path as existing ones.
  for (const name of add) {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error('Invalid Nano module name: ' + name);
    const src = path.posix.join('src', name + '.js');
    if (!entries.some(entry => entry.src === src)) {
      entries.push({ src, dest: path.posix.join('packages', 'media', 'nano', name + '.js') });
    }
  }
  if (moduleName !== null) {
    if (!/^[a-z][a-z0-9-]*$/.test(moduleName) || !(ref || sourceDir)) throw new Error('--module requires a module name and --source or --ref');
    const src = path.posix.join('src', moduleName + '.js');
    if (!entries.some(e => e.src === src)) entries.push({ src, dest: path.posix.join('packages', 'media', 'nano', moduleName + '.js') });
  }
  const pending = [];
  const updatedFiles = [];
  for (const entry of entries) {
    if (moduleName !== null && path.posix.basename(entry.src, '.js') !== moduleName) {
      updatedFiles.push(entry);
      continue;
    }
    const fileRef = ref || sourceDir ? nextRef : (entry.ref ?? nextRef);
    let raw;
    if (sourceDir) {
      const srcPath = path.resolve(sourceDir, entry.src);
      if (!fs.existsSync(srcPath)) {
        throw new Error(`Upstream source file not found: ${srcPath}`);
      }
      raw = fs.readFileSync(srcPath, 'utf8');
    } else {
      const url = `https://raw.githubusercontent.com/${lock.upstream}/${encodeURIComponent(fileRef)}/${entry.src}`;
      const resp = await fetchImpl(url);
      if (!resp.ok) {
        throw new Error(`Failed to fetch ${url} (HTTP ${resp.status})`);
      }
      raw = await resp.text();
    }
    const normalized = normalizeText(raw);
    if (moduleName && /from\s+['"]\.\.?\//.test(normalized)) throw new Error('Expected a standalone module: ' + entry.src);
    const digest = sha256Text(normalized);
    pending.push({ dest: entry.dest, normalized });
    updatedFiles.push({
      src: entry.src,
      dest: entry.dest,
      sha256: digest,
      ...(fileRef !== (moduleName ? lock.ref : nextRef) && { ref: fileRef })
    });
  }

  // A missing new module must not leave older files ahead of the lock.
  for (const file of pending) {
    const dest = path.resolve(rootDir, file.dest);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, file.normalized, 'utf8');
  }

  const nextLock = {
    upstream: lock.upstream,
    ref: moduleName ? lock.ref : nextRef,
    syncedAt: new Date().toISOString().slice(0, 10),
    files: updatedFiles
  };
  fs.writeFileSync(lockPath, JSON.stringify(nextLock, null, 2) + '\n', 'utf8');
  return nextLock;
}

function parseCliArgs(argv) {
  const opts = { check: false, ref: null, sourceDir: null, add: [], moduleName: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') opts.check = true;
    else if (a === '--add') opts.add.push(...(argv[++i] || '').split(',').filter(Boolean));
    else if (a === '--module') opts.moduleName = argv[++i] ?? '';
    else if (a === '--ref' && argv[i + 1]) opts.ref = argv[++i];
    else if (a === '--source' && argv[i + 1]) opts.sourceDir = path.resolve(argv[++i]);
    else if (!a.startsWith('-') && !opts.ref) opts.ref = a;
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.check) {
    const res = verifyNanoVendor();
    if (!res.ok) {
      for (const e of res.errors) console.error('ERROR:', e);
      process.exit(1);
    }
    console.log(`check:nano ok (${res.count} file(s), ref ${res.ref})`);
  } else {
    const next = await syncNanoVendor({ sourceDir: opts.sourceDir, ref: opts.ref, add: opts.add, moduleName: opts.moduleName });
    const pin = opts.moduleName ? next.files.find(e => path.posix.basename(e.src, '.js') === opts.moduleName) : null;
    console.log(`sync:nano ok -> ${next.upstream}@${pin?.ref ?? next.ref} (${next.files.length} file(s))`);
  }
}
