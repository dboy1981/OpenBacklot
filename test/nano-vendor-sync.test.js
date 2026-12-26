import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifyNanoVendor, syncNanoVendor, sha256Text } from '../distribution/sync-nano.mjs';

test('check:nano：当前仓库 packages/media/nano/ 与 LOCK.json SHA256 严格一致', () => {
  const res = verifyNanoVendor();
  assert.equal(res.ok, true, res.errors.join('\n'));
  assert.ok(res.count >= 1);
});

test('sync:nano：从上游目录同步、生成 SHA256 并能拦截手工篡改', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-sync-nano-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const upstream = path.join(dir, 'ob-nano');
  const obRoot = path.join(dir, 'ob');
  fs.mkdirSync(path.join(upstream, 'src'), { recursive: true });
  fs.mkdirSync(path.join(obRoot, 'packages', 'media', 'nano'), { recursive: true });

  const sampleCode = 'export function hello() { return "nano"; }\r\n';
  fs.writeFileSync(path.join(upstream, 'src', 'demo.js'), sampleCode, 'utf8');

  const lockPath = path.join(obRoot, 'packages', 'media', 'nano', 'LOCK.json');
  fs.writeFileSync(lockPath, JSON.stringify({
    upstream: 'dboy1981/ob-nano',
    ref: 'v0.0.0',
    syncedAt: '2026-01-01',
    files: [{ src: 'src/demo.js', dest: 'packages/media/nano/demo.js', sha256: '' }]
  }, null, 2));

  fs.writeFileSync(path.join(upstream, 'src', 'new-core.js'), 'export const ok = true;');
  const opts = { rootDir: obRoot, lockPath, sourceDir: upstream, ref: 'v0.2.4' };
  await assert.rejects(syncNanoVendor({...opts, add: ['../outside']}), /Invalid Nano module/);
  const synced = await syncNanoVendor({...opts, add: ['new-core','new-core']});
  assert.deepEqual(synced.files.map(f=>f.src), ['src/demo.js', 'src/new-core.js']);
  assert.equal(synced.ref, 'v0.2.4');
  assert.equal(synced.files[0].sha256, sha256Text(sampleCode));

  // Verify passes immediately after sync
  assert.equal(verifyNanoVendor({ rootDir: obRoot, lockPath }).ok, true);

  fs.writeFileSync(path.join(upstream, 'src', 'demo.js'), 'export const next = true;');
  await assert.rejects(syncNanoVendor({...opts, add: ['missing']}), /not found/);
  assert.equal(verifyNanoVendor({ rootDir: obRoot, lockPath }).ok, true);

  // Hand-editing the vendored file must be caught
  fs.appendFileSync(path.join(obRoot, 'packages', 'media', 'nano', 'demo.js'), '// local hack\n');
  const tampered = verifyNanoVendor({ rootDir: obRoot, lockPath });
  assert.equal(tampered.ok, false);
  assert.match(tampered.errors[0], /SHA256 mismatch/);
});
