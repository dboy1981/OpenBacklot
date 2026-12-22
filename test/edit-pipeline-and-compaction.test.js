import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { compactMcpBody } from '../apps/service/mcp-compact.js';
import { run, probe, locate } from '../packages/media/tools.js';
import { cutPerceptualExcerpt } from '../packages/media/perceptual-packet.js';

async function setupEdit(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-pipe-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('codex');
  const agent = async (name, args) => {
    const r = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await r.json();
    return JSON.parse(body.result.content[0].text);
  };
  const p = await agent('manage_project', {
    action: 'create', mode: 'edit', path: path.join(dir, '流水线剪辑'), title: '流水线剪辑', prompt: '测试本地流水线'
  });
  const edit = (cutPlan, revision, extra = {}) => agent('compose_episode', {
    action: 'edit', episode: 1, projectId: p.projectId, revision, cutPlan, ...extra
  });
  return { dir, svc, agent, p, edit };
}

test('compactMcpBody 默认剥离纯剪辑动效内联 HTML、outputs.captionLayout 与冗余历史，且扩展精简操作列表', () => {
  const bigHtml = '<div>' + 'x'.repeat(11000) + '</div>';
  const bigLayout = Array.from({ length: 40 }, (_, i) => ({ index: i, text: '字幕行内容示例', x: 100, y: 800, w: 600, h: 48 }));
  const fullState = {
    projectId: 'p-edit',
    mode: 'edit',
    revision: 25,
    duration: 42.5,
    canUndo: true,
    canRedo: false,
    assets: [{ id: 'a1', name: 'clip1.mp4', kind: 'video', duration: 10, hasAudio: true }],
    plan: {
      clips: [{ id: 'a1', start: 0, end: 10 }],
      motionOverlays: Array.from({ length: 7 }, (_, i) => ({
        id: `ov-${i}`, start: i * 5, end: i * 5 + 4, file: `剪辑/动效层/ov-${i}.mov`,
        spec: { template: 'knowledge_stage', title: `卡片${i}`, html: bigHtml }
      }))
    },
    outputs: Array.from({ length: 6 }, (_, i) => ({
      id: `out-${i}`, revision: 20 + i, mode: 'preview', duration: 42.5, file: `剪辑/导出/out-${i}.mp4`,
      captionLayout: bigLayout,
      lyrics: { style: 'pop', anchors: Array.from({ length: 80 }, (_, j) => ({ t: j * 0.5, w: '词' })) }
    })),
    trashedOutputs: [{ id: 'old-1', file: '剪辑/导出/old-1.mp4' }, { id: 'old-2', file: '剪辑/导出/old-2.mp4' }],
    history: Array.from({ length: 25 }, (_, i) => i + 1)
  };

  const fullSize = Buffer.byteLength(JSON.stringify(fullState));
  const readSlim = compactMcpBody('compose_episode', { action: 'edit', cutPlan: { op: 'read' } }, fullState);
  const slimSize = Buffer.byteLength(JSON.stringify(readSlim));

  assert.ok(fullSize > 90000, `原体积应大于 90KB，实得 ${fullSize}`);
  assert.ok(slimSize < 6000, `精简后应小于 6KB，实得 ${slimSize}`);
  assert.equal(readSlim.plan.clips.length, 1);
  assert.equal(readSlim.assets.length, 1);
  assert.equal(readSlim.outputs.length, 6);
  assert.equal(readSlim.outputs[0].captionLayout, undefined);
  assert.equal(readSlim.outputs[0].captionLayoutCount, 40);
  assert.equal(readSlim.outputs[0].lyrics.anchors, undefined);
  assert.equal(readSlim.outputs[0].lyrics.anchorCount, 80);
  assert.equal(readSlim.plan.motionOverlays[0].spec.html, undefined);
  assert.equal(readSlim.plan.motionOverlays[0].spec.htmlBytes, bigHtml.length);
  assert.equal(readSlim.plan.motionOverlays[0].spec.htmlOmitted, true);
  assert.equal(readSlim.overlayHtmlOmitted, true);
  assert.equal(readSlim.trashedOutputs, undefined);
  assert.equal(readSlim.trashedOutputCount, 2);
  assert.equal(readSlim.historyCount, 25);
  assert.equal(readSlim.history.length, 5);

  // includeDetails: true keeps the exact original payload
  assert.equal(compactMcpBody('compose_episode', { action: 'edit', includeDetails: true, cutPlan: { op: 'read' } }, fullState), fullState);

  // Newly covered mutating edit ops return lean summary without plan/assets/outputs
  for (const [op, extra] of [
    ['loudness', { loudness: { targetLufs: -16, changed: 1 } }],
    ['beat_sync', { beatSync: { bpm: 120, changed: true } }],
    ['note', { note: { id: 'n1', text: '节奏紧凑点' } }],
    ['promo', { job: { id: 'j1', kind: 'promo', state: 'running' } }],
    ['narration', { job: { id: 'j2', kind: 'narration', state: 'done' } }],
    ['score', { job: { id: 'j3', kind: 'score', state: 'done' } }]
  ]) {
    const res = compactMcpBody('compose_episode', { action: 'edit', cutPlan: { op } }, { ...fullState, ...extra });
    assert.equal(res.plan, undefined, `${op} 不应返回完整 plan`);
    assert.equal(res.assets, undefined, `${op} 不应返回完整 assets`);
    assert.equal(res.outputs, undefined, `${op} 不应返回完整 outputs`);
    assert.equal(res.clipCount, 1);
  }
  // motion / direct keep slimmed plan metadata while stripping inline HTML and captionLayout
  const motionSlim = compactMcpBody('compose_episode', { action: 'edit', cutPlan: { op: 'motion' } }, { ...fullState, motion: { overlayId: 'ov-1' } });
  assert.equal(motionSlim.plan.motionOverlays.length, 7);
  assert.equal(motionSlim.plan.motionOverlays[0].spec.html, undefined);
  assert.equal(motionSlim.outputs[0].captionLayout, undefined);

  // compose_episode(action="compose") compacts by default unless includeDetails: true
  const composeBody = {
    render: { id: 'r1', state: 'done', step: 'done', progress: { pct: 100 }, media: { id: 'm1' } },
    media: { id: 'm1', file: 'out.mp4', inputs: { duration: 12, timeline: Array(50).fill({ seq: 1 }), subtitles: true } },
    srt: '1\n00:00:00,000 --> 00:00:02,000\n台词\n'
  };
  const composeSlim = compactMcpBody('compose_episode', { action: 'compose' }, composeBody);
  assert.equal(composeSlim.srt, undefined);
  assert.equal(composeSlim.media.inputs, undefined);
  assert.equal(composeSlim.media.duration, 12);
  assert.equal(compactMcpBody('compose_episode', { action: 'compose', includeDetails: true }, composeBody), composeBody);
});

test('剪辑 render 支持启动即等 waitMs，且 op="pipeline" 单次完成导入→精修→导出→混音体检并处理中途失败', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const { dir, p, edit } = await setupEdit(t);
  const clipA = path.join(dir, 'clipA.mp4');
  const clipB = path.join(dir, 'clipB.mp4');
  await run('ffmpeg', ['-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=24:d=1.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
    '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clipA]);
  await run('ffmpeg', ['-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=24:d=1.2',
    '-f', 'lavfi', '-i', 'sine=frequency=520:duration=1.2',
    '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clipB]);

  // 1. Single pipeline call runs import -> patch -> render(preview) -> mix_audit with 0 intermediate turns
  const pipeRes = await edit({
    op: 'pipeline',
    waitMs: 60000,
    steps: [
      { op: 'import', sources: [clipA, clipB] },
      { op: 'patch', changes: [{ op: 'set', clip: 1, end: 1.0 }, { op: 'settings', grade: 'natural_film' }] },
      { op: 'render', mode: 'preview' },
      { op: 'mix_audit' }
    ]
  }, 0);

  assert.equal(pipeRes.pipeline?.state, 'done', JSON.stringify(pipeRes).slice(0, 600));
  assert.equal(pipeRes.pipeline.completedSteps, 4);
  assert.equal(pipeRes.pipeline.totalSteps, 4);
  assert.equal(pipeRes.revision, 2);
  assert.equal(pipeRes.clipCount, 2);
  assert.ok(pipeRes.output?.file, '应返回最新导出文件');
  assert.ok(pipeRes.pipeline.steps[3].mixAudit, 'mix_audit 应自动绑定上一步产出的 output.id');
  assert.ok(Buffer.byteLength(JSON.stringify(pipeRes)) < 4000, 'pipeline 回执应保持精简');
  const renderedInfo = await probe(path.join(p.path, pipeRes.output.file));
  assert.ok(renderedInfo.video && renderedInfo.audio);

  // 2. Standalone render with inline waitMs finishes in one call without polling
  const patched = await edit({ op: 'patch', changes: [{ op: 'set', clip: 2, end: 0.9 }] }, pipeRes.revision);
  assert.equal(patched.revision, 3);
  const directRender = await edit({ op: 'render', waitMs: 60000 }, patched.revision, { mode: 'preview' });
  assert.equal(directRender.job?.state, 'done', JSON.stringify(directRender).slice(0, 400));
  assert.ok(directRender.output?.file, '启动即等完成后应直接带回精简 output');
  assert.equal(directRender.plan, undefined);

  // 3. Partial failure in pipeline returns completed steps + latest revision cleanly
  const partialFail = await edit({
    op: 'pipeline',
    steps: [
      { op: 'patch', changes: [{ op: 'set', clip: 1, end: 0.8 }] },
      { op: 'patch', changes: [{ op: 'set', clip: 99, end: 1.0 }] }
    ]
  }, patched.revision);
  assert.equal(partialFail.pipeline?.state, 'failed');
  assert.equal(partialFail.pipeline.completedSteps, 1);
  assert.equal(partialFail.pipeline.failedAt, 1);
  assert.equal(partialFail.revision, 4);

  // 4. Disallowed / invalid pipeline requests rejected before mutation
  assert.equal((await edit({ op: 'pipeline', steps: [] }, 4)).error?.code, 'INVALID');
  assert.equal((await edit({ op: 'pipeline', steps: [{ op: 'delegate', brief: 'x' }] }, 4)).error?.code, 'INVALID');
  assert.equal((await edit({ op: 'pipeline', steps: [{ op: 'pipeline', steps: [{ op: 'read' }] }] }, 4)).error?.code, 'INVALID');
});

test('media tools run() 超时强制 SIGKILL 升级且 perceptual-packet 纯音频切片稳定快速完成', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-ff-kill-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 1. Timeout handling: long-running ffmpeg is terminated promptly with TIMEOUT error
  const started = Date.now();
  await assert.rejects(
    () => run('ffmpeg', ['-nostdin', '-re', '-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=10:duration=30', '-f', 'null', '-'], {
      step: 'test_ffmpeg_timeout',
      timeoutMs: 350
    }),
    err => err?.code === 'TIMEOUT'
  );
  assert.ok(Date.now() - started < 5000, '超时任务应在宽限期内被终止');

  // 2. Perceptual audio excerpt with silence finishes quickly at 24kHz AAC with no leftover .part.m4a
  const sample = path.join(dir, 'sample.mp4');
  await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=24:d=8',
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=8',
    '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', sample
  ], { step: 'test_sample' });

  const t0 = Date.now();
  const excerpt = await cutPerceptualExcerpt({
    projectRoot: dir,
    sourcePath: sample,
    sourceDigest: 'digest-silence-8s',
    kind: 'video',
    duration: 8,
    modality: 'audio',
    window: { start: 0, end: 8 }
  });
  assert.ok(Date.now() - t0 < 10000, '纯音频切片应在数秒内完成');
  assert.ok(fs.existsSync(excerpt.path) && excerpt.bytes > 100);
  const cacheDir = path.join(dir, '.openbacklot/cache/perception');
  const leftovers = fs.readdirSync(cacheDir).filter(f => f.includes('.part.'));
  assert.deepEqual(leftovers, [], '不应残留 .part 临时文件');
});
