import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startService } from '../apps/service/server.js';
import { writeServiceFile } from '../apps/service/launcher.js';
import { probe, run } from '../packages/media/tools.js';
import { verifyNanoVendor } from '../distribution/sync-nano.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('stdio MCP audio_edit handles MP3 edits, timed layers, encoding and source protection', { timeout: 90000 }, async t => {
  assert.equal(verifyNanoVendor().ok, true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'OB 音频 #% '));
  const file = name => path.join(dir, name);
  const home = file('home');
  const service = await startService({ home, port: 0 });
  const token = service.workspace.addHost('test-audio');
  writeServiceFile(service.workspace, { url: service.url, pid: process.pid, adminKey: service.adminKey });
  const child = spawn(process.execPath, ['--no-warnings', path.join(root, 'bin', 'openbacklot.js'), 'mcp'], {
    env: { ...process.env, OPENBACKLOT_HOME: home, OPENBACKLOT_TOKEN: token }, stdio: ['pipe', 'pipe', 'inherit']
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  t.after(async () => {
    child.kill();
    await service.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  let id = 0;
  async function rpc(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const reply = JSON.parse((await lines.next()).value);
    assert.equal(reply.id, id);
    return reply.result;
  }
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const tools = (await rpc('tools/list', {})).tools;
  assert.ok(tools.find(t => t.name === 'manage_project').inputSchema.properties.action.enum.includes('audio_edit'));
  const edit = async (out, options, fail = false) => {
    const r = await rpc('tools/call', { name: 'manage_project', arguments: { action: 'audio_edit', path: out, options } });
    assert.equal(Boolean(r.isError), fail, JSON.stringify(r));
    return r.structuredContent;
  };
  const src = file("访谈 'a.mp3"), other = file('bell.wav'), out = file('out.mp3');
  for (const [dest, hz, len] of [[src, 440, 18], [other, 880, 1]]) {
    await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=${len}`, dest]);
  }
  const original = fs.readFileSync(src), bell = fs.readFileSync(other);
  const options = { src, trim: [1, 17], cuts: [[5, 7], [4, 6]], audio: { volume: 0.6, denoise: true, fadeIn: 0.2, fadeOut: 0.5 } };
  assert.equal((await edit(out, { ...options, dryRun: true })).duration, 13);
  assert.ok(!fs.existsSync(out));
  const result = await edit(out, options);
  assert.ok(result.verified && Math.abs(result.duration - 13) < 0.09);
  assert.equal((await probe(out)).audio.codec, 'mp3');
  const joined = await edit(file('splice.flac'), { splice: [{ src, start: 1, end: 4 }, { src: other }], speed: 2 });
  assert.ok(Math.abs(joined.duration - 2) < 0.05);
  const mix = { clips: [{ src, trim: [0, 2], audio: { mode: 'mute' } }], sfx: [{ src: other, at: 1 }] };
  const mixed = await edit(file('mix.wav'), mix);
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', mixed.path, '-ac', '1', '-ar', '8000', '-f', 's16le', '-']);
  assert.ok(stdout.subarray(0, 15000).every(x => !x));
  assert.ok(stdout.subarray(17000).some(x => x));
  const withMusic = { ...mix, audio: { bgm: { src: other, from: 0.1 } } };
  assert.equal((await edit(file('mix.m4a'), withMusic)).codec, 'aac');
  assert.equal((await edit(file('test.aac'), { src: other })).codec, 'aac');
  const previous = fs.readFileSync(out);
  await edit(src, options, true);
  await edit(other, mix, true);
  await edit(other, { ...withMusic, sfx: [] }, true);
  await edit(out, { src, cuts: [[0, 19]] }, true);
  await edit(out, { src, audio: { volume: '1,anull' } }, true);
  await edit(out, { src, speed: -2 }, true);
  assert.deepEqual(fs.readFileSync(src), original);
  assert.deepEqual(fs.readFileSync(other), bell);
  assert.deepEqual(fs.readFileSync(out), previous);
  assert.ok(!fs.readdirSync(dir).some(s => s.startsWith('.audio-')));
});
