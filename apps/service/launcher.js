// Locate or start the single service for a workspace, and bridge stdio MCP onto it.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { openWorkspace } from './workspace.js';
import { APP_VERSION } from '../../packages/project/version.js';

const entry = fileURLToPath(new URL('../../bin/openbacklot.js', import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function readServiceFile(workspace) {
  try { return JSON.parse(fs.readFileSync(workspace.serviceFile, 'utf8')); }
  catch { return null; }
}

export function writeServiceFile(workspace, info) {
  const payload = { version: APP_VERSION, ...info };
  fs.writeFileSync(workspace.serviceFile, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(workspace.serviceFile, 0o600);
}

export async function runningService(workspace) {
  const info = readServiceFile(workspace);
  if (!info?.url) return null;
  try {
    const res = await fetch(info.url + '/api/health', { signal: AbortSignal.timeout(1500) });
    const body = await res.json();
    return body.name === 'openbacklot' && body.pid === info.pid && body.version === APP_VERSION ? info : null;
  } catch { return null; }
}

export async function ensureService(workspace, { timeoutMs = 15000 } = {}) {
  const live = await runningService(workspace);
  if (live) return live;
  const child = spawn(process.execPath, ['--no-warnings', entry, 'serve'], {
    detached: true, stdio: 'ignore', env: { ...process.env, OPENBACKLOT_HOME: workspace.home }
  });
  child.unref();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(200);
    const info = await runningService(workspace);
    if (info) return info;
  }
  throw Error('后台服务未能启动，请运行 openbacklot serve 查看原因');
}

export async function mintLink(workspace, input = {}) {
  const info = await ensureService(workspace);
  const res = await fetch(info.url + '/api/tickets', {
    method: 'POST', headers: { authorization: 'Bearer ' + info.adminKey, 'content-type': 'application/json' },
    body: JSON.stringify(input)
  });
  const body = await res.json();
  if (!res.ok) throw Error(body.error?.message ?? '签发链接失败');
  return body;
}

// stdio MCP <-> service /mcp. stdout carries only JSON-RPC lines.
export async function runBridge({ home, token = process.env.OPENBACKLOT_TOKEN, input = process.stdin, output = process.stdout } = {}) {
  const workspace = openWorkspace(home);
  let service = null;
  const write = message => output.write(JSON.stringify(message) + '\n');
  const fail = (id, code, message) => { if (id !== undefined) write({ jsonrpc: '2.0', id, error: { code, message } }); };

  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let message;
    try { message = JSON.parse(line); }
    catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: '无法解析 JSON' } }); continue; }
    const id = message?.id;
    if (!token) {
      fail(id, -32001, '缺少宿主凭据：运行 openbacklot host add <宿主名>，把输出的令牌写入此 MCP 的环境变量 OPENBACKLOT_TOKEN');
      continue;
    }
    try {
      service ??= await ensureService(workspace);
      let res;
      try {
        res = await fetch(service.url + '/mcp', {
          method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: line
        });
      } catch {
        service = await ensureService(workspace); // service restarted: rediscover once
        res = await fetch(service.url + '/mcp', {
          method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: line
        });
      }
      if (res.status === 202) continue;
      const body = await res.json();
      if (res.ok) write(body);
      else fail(id, -32001, body.error?.message ?? 'OpenBacklot 服务拒绝了请求（HTTP ' + res.status + '）');
    } catch (error) {
      fail(id, -32002, 'OpenBacklot 服务不可用：' + error.message);
    }
  }
}
