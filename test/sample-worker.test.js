import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { locate } from '../packages/media/tools.js';
import { writingGuide } from '../packages/production/guides.js';

const worker = fileURLToPath(new URL('../plugins/cindy/node/worker.cjs', import.meta.url));
const { ffmpeg, ffprobe } = locate();

test('随包 worker 试拍卡可刷新并解码手机预览，预览凭据始终不能采纳或退回', {
  skip: !ffmpeg || !ffprobe, timeout: 45000
}, async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-sample-card-')));
  const home = path.join(dir, 'home');
  const child = spawn(process.execPath, ['--no-warnings', worker], {
    env: { PATH: process.env.PATH, HOME: dir, OPENBACKLOT_HOME: home }, stdio: ['pipe', 'pipe', 'pipe']
  });
  const closed = once(child, 'close');
  let diagnostics = '';
  child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-1200); });
  t.after(async () => {
    child.kill('SIGTERM');
    await closed;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let seq = 0;
  async function rpc(method, params) {
    const id = ++seq;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    for (;;) {
      const { done, value } = await lines.next();
      assert.equal(done, false, diagnostics);
      const message = JSON.parse(value);
      if (message.id !== id) continue;
      assert.equal(message.error, undefined, JSON.stringify(message.error));
      return message.result;
    }
  }
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cindy', version: '0.1.157' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  let projectId;
  const call = (name, args) => rpc('tools/call', { name, arguments: { projectId, ...args } });
  async function tool(name, args) {
    const result = await call(name, args);
    assert.ok(!result.isError, name + ' ' + JSON.stringify(result.structuredContent?.error));
    return result.structuredContent;
  }
  const status = await tool('service_status');
  assert.equal(status.workspace, home);
  assert.equal(status.runsService, true);
  projectId = (await tool('manage_project', { action: 'create', title: '试拍测试', path: path.join(dir, 'works') })).projectId;
  assert.ok(projectId);
  const episode = 1;
  const text = '△空走廊。窗上的光影缓缓移动。';
  const script = await tool('save_content', { kind: 'episode', episode, text, expectedBase: null, operationId: 'script' });
  await tool('approve_version', { type: 'content', versionId: script.id, expectedCurrent: null, userConfirmation: '采纳测试剧本', operationId: 'script-ok' });
  const { plan } = await tool('production_plan', { action: 'propose', template: 'delivery', episode, sampleSeq: 2, maxInitial: 2, maxRetakes: 1 });
  const planId = plan.id;
  await tool('manage_project', { action: 'grant_routing', grants: [{ capability: 'video', provider: 'mcp:mivo-tool', allowed: true }],
    userConfirmation: '授权测试作品的模拟出片路由', operationId: 'test-route' });
  await tool('production_plan', { action: 'confirm', controlAction: 'start', planId, runner: 'chat',
    userConfirmation: '确认此测试单使用 Mivo 出片', operationId: 'start' });
  const shot = { ...writingGuide('storyboard').example.shots[0], scene: '走廊', source_excerpt: text, duration: 9,
    line: '', speaker: '', characters: [], prop_refs: [], action: '走廊的窗框投下影子，光影缓缓移动。', first_frame_source: 'independent',
    image_prompt: '空走廊，左侧窗框投下斜影。', video_prompt: '固定机位，午后的光影在走廊地板上缓缓移动。' };
  const board = await tool('save_content', { kind: 'storyboard', episode, value: { shots: [1, 2].map(seq => ({ ...shot, seq })) }, expectedBase: null, operationId: 'board' });
  const assets = await tool('save_content', { kind: 'assets', value: [...writingGuide('assets').example,
    { type: 'scene', name: '走廊', description: '一侧有窗的空走廊，淡黄色日光从左侧窗户斜照在铺有青石的地板上。' }], expectedBase: null, operationId: 'assets' });
  // A long silent take is an estimate, not a user constraint. The packaged
  // worker must allow binding the board without fabricating timing evidence.
  const checkArgs = { kind: 'storyboard', episode, revisionId: board.id, assetsRevisionId: assets.id };
  const report = await tool('inspect_stage', checkArgs);
  const pending = report.checks.warnings.filter(w => !w.resolution);
  assert.ok(pending.some(w => w.code === 'TIME_BUDGET'));
  assert.ok(pending.every(w => w.advisoryOnly && w.creativeAdvice), JSON.stringify(pending));
  const bound = await tool('production_plan', { action: 'bind_board', planId, revisionId: board.id, assetsRevisionId: assets.id, scriptRevision: script.id });
  assert.equal(bound.next?.seq, 2, JSON.stringify(bound.status));

  // Simulate only the provider's receipt. All media bytes are generated locally.
  const file = path.join(dir, 'sample.mp4');
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=24:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+faststart', '-shortest', file]);
  const { generation } = await tool('record_generation', { action: 'reserve', planId, episode, shot: 2, use: 'video', operationId: 'local' });
  await tool('record_generation', { action: 'submitted', generationId: generation.id, jobId: 'local-test' });
  const { media } = await tool('attach_media', { generationId: generation.id, base64: fs.readFileSync(file).toString('base64') });
  const checks = Object.fromEntries(['visual', 'action', 'continuity', 'pacing', 'sound'].map(key => [key,
    { conclusion: 'pass', evidence: '0.3 秒测试画面与声音完整' }]));
  const reviewed = await tool('record_review', { mediaId: media.id, checks });
  assert.equal(reviewed.review.outcome, 'pass');

  const preview = await call('complete_task', { action: 'confirm_plan', planId });
  const key = preview._meta?.cardKey;
  assert.deepEqual(preview.structuredContent.choiceCard?.sample, { mediaId: media.id, episode, seq: 2 });
  assert.ok(key);
  assert.ok(!JSON.stringify(preview.structuredContent).includes(key));
  const refresh = await tool('_result_action', { cardKey: key, cardAction: 'refresh' });
  assert.equal(refresh.card.versionId, media.id);
  assert.ok(refresh.cardKey);
  const inline = await tool('_result_action', { cardKey: refresh.cardKey, cardAction: 'inline_preview' });
  assert.equal(inline.card.versionId, media.id);
  assert.match(inline.inlineUrl, /^data:video\/mp4;base64,/);
  const bytes = Buffer.from(inline.inlineUrl.split(',')[1], 'base64');
  const frame = execFileSync(ffmpeg, ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'], { input: bytes });
  assert.equal(frame.toString('ascii', 1, 4), 'PNG', '手机预览可实际解码首帧');
  for (const cardKey of [key, refresh.cardKey, inline.cardKey]) {
    for (const cardAction of ['approve', 'reject']) {
      const blocked = await call('_result_action', { cardKey, cardAction, note: '不应生效' });
      assert.equal(blocked.isError, true);
      assert.ok(['CONFLICT', 'FORBIDDEN'].includes(blocked.structuredContent.error.code));
    }
  }
  const waiting = await tool('production_plan', { action: 'status', planId });
  assert.equal(waiting.status.reason, 'sample_review');
  assert.equal(waiting.status.mediaId, media.id);
});
