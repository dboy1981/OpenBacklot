import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { openWorkspace } from '../apps/service/workspace.js';
import { encodeQr } from '../apps/service/qr.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-sess-'));

test('会话有效期为 30 天，支持计数、过滤内部会话与一键注销全部设备', async t => {
  const home = tmp();
  const svc = await startService({ home, port: 0 });
  t.after(() => svc.close());
  const ws = openWorkspace(home);
  const hostToken = ws.addHost('agent-test');

  // Initial state: 0 browser sessions
  const initRes = await fetch(svc.url + '/api/sessions', {
    headers: { authorization: 'Bearer ' + svc.adminKey }
  });
  assert.equal(initRes.status, 200);
  assert.deepEqual(await initRes.json(), { activeCount: 0, ttlDays: 30 });

  // Internal admin session (used by Cindy worker) does not inflate device count
  const internalTicket = await (await fetch(svc.url + '/api/tickets', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + svc.adminKey, 'content-type': 'application/json' },
    body: JSON.stringify({ internal: true })
  })).json();
  const internalExchange = await fetch(internalTicket.url, { redirect: 'manual' });
  assert.equal(internalExchange.status, 303);
  const internalCookie = internalExchange.headers.get('set-cookie').split(';')[0];
  assert.equal((await (await fetch(svc.url + '/api/sessions', {
    headers: { authorization: 'Bearer ' + svc.adminKey }
  })).json()).activeCount, 0);

  // Real browser session gets 30-day Max-Age and increments activeCount
  const ticketRes = await fetch(svc.url + '/api/tickets', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + svc.adminKey, 'content-type': 'application/json' },
    body: '{}'
  });
  const ticket = await ticketRes.json();
  assert.equal(ticket.sessionTtlDays, 30);
  const browserExchange = await fetch(ticket.url, { redirect: 'manual' });
  assert.equal(browserExchange.status, 303);
  const setCookie = browserExchange.headers.get('set-cookie');
  assert.match(setCookie, /Max-Age=2592000\b/);
  const browserCookie = setCookie.split(';')[0];

  // Review-only session also counts as an active session, but cannot view or revoke sessions
  const reviewTicket = await (await fetch(svc.url + '/api/tickets', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + svc.adminKey, 'content-type': 'application/json' },
    body: JSON.stringify({ scope: 'review_only' })
  })).json();
  const reviewCookie = (await fetch(reviewTicket.url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];

  assert.equal((await (await fetch(svc.url + '/api/sessions', {
    headers: { cookie: browserCookie }
  })).json()).activeCount, 2);

  // Host (MCP Agent) cannot inspect or revoke user sessions, nor forge internal sessions
  const hostInspect = await fetch(svc.url + '/api/sessions', { headers: { authorization: 'Bearer ' + hostToken } });
  assert.equal(hostInspect.status, 403);
  const hostRevoke = await fetch(svc.url + '/api/sessions/revoke', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + hostToken }
  });
  assert.equal(hostRevoke.status, 403);
  const hostFakeInternal = await (await fetch(svc.url + '/api/tickets', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + hostToken, 'content-type': 'application/json' },
    body: JSON.stringify({ internal: true })
  })).json();
  await fetch(hostFakeInternal.url, { redirect: 'manual' });
  assert.equal((await (await fetch(svc.url + '/api/sessions', {
    headers: { authorization: 'Bearer ' + svc.adminKey }
  })).json()).activeCount, 3);

  // Review-only session cannot inspect or revoke sessions
  assert.equal((await fetch(svc.url + '/api/sessions', { headers: { cookie: reviewCookie } })).status, 403);
  assert.equal((await fetch(svc.url + '/api/sessions/revoke', {
    method: 'POST',
    headers: { cookie: reviewCookie, origin: svc.url }
  })).status, 403);

  // Revoke all sessions via adminKey invalidates browser, review, and internal cookies immediately
  const revokeRes = await fetch(svc.url + '/api/sessions/revoke', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + svc.adminKey }
  });
  assert.equal(revokeRes.status, 200);
  assert.deepEqual(await revokeRes.json(), { ok: true, revoked: 3, activeCount: 0 });

  assert.equal((await fetch(svc.url + '/api/whoami', { headers: { cookie: browserCookie } })).status, 401);
  assert.equal((await fetch(svc.url + '/api/whoami', { headers: { cookie: reviewCookie } })).status, 401);
  assert.equal((await fetch(svc.url + '/api/whoami', { headers: { cookie: internalCookie } })).status, 401);
});

test('纯 JS 二维码编码器覆盖典型局域网一次性链接与版本 1–10', () => {
  const samples = [
    { text: 'http://a.b', minVersion: 1 },
    { text: 'http://10.200.11.59:4870/?ticket=AbCdEfGhIjKlMnOpQrStUvWxYz012345', minVersion: 4 },
    { text: 'https://openbacklot.local:4870/?ticket=' + 'x'.repeat(120), minVersion: 8 }
  ];
  for (const { text, minVersion } of samples) {
    const qr = encodeQr(text);
    assert.ok(qr.version >= minVersion && qr.version <= 10);
    assert.equal(qr.size, qr.version * 4 + 17);
    assert.equal(qr.rows.length, qr.size);
    for (const row of qr.rows) {
      assert.equal(row.length, qr.size);
      assert.match(row, /^[01]+$/);
    }
    // Verify 3 finder patterns (top-left, top-right, bottom-left 7x7 outer ring + 3x3 center)
    const checkFinder = (top, left) => {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const expected = (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)) ? '1' : '0';
          assert.equal(qr.rows[top + r][left + c], expected);
        }
      }
    };
    checkFinder(0, 0);
    checkFinder(0, qr.size - 7);
    checkFinder(qr.size - 7, 0);
    // Dark module at (size - 8, 8)
    assert.equal(qr.rows[qr.size - 8][8], '1');
  }
  assert.throws(() => encodeQr(''), /不能为空/);
  assert.throws(() => encodeQr('a'.repeat(220)), /过长/);
});
