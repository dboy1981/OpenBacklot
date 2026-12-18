import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { run, locate } from '../packages/media/tools.js';

async function boot(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-edit-collab-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => {
    await svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const token = svc.workspace.addHost('codex');
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const agent = async (name, args) => {
    const r = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await r.json();
    return JSON.parse(body.result.content[0].text);
  };
  const web = async (urlPath, body) => {
    const r = await fetch(svc.url + '/api' + urlPath, {
      method: body !== undefined ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  return { dir, svc, agent, web };
}

async function makeClip(file, { duration = 4, color = '0x224466', freq = 440, gainDb = -16 } = {}) {
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=320x180:r=24:d=${duration}`,
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${duration},volume=${gainDb}dB`,
    '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ar', '48000', '-ac', '2', file
  ]);
}

async function makeImage(file, color = '0x664422') {
  await run('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=320x180:d=1`,
    '-frames:v', '1', file
  ]);
}

test('滑窗重选（slip）、全片等比变速（retime）与协议级锁定保护', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const { dir, svc, agent, web } = await boot(t);

  // Static asset check for new edit-tools.js
  const staticRes = await fetch(svc.url + '/edit-tools.js');
  assert.equal(staticRes.status, 200);
  const staticSrc = await staticRes.text();
  assert.match(staticSrc, /export function openSlipDialog/);
  assert.match(staticSrc, /export function openRetimeDialog/);
  assert.match(staticSrc, /export function attachPointOverlay/);

  const srcDir = path.join(dir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  const v1 = path.join(srcDir, 'clip1.mp4');
  const img1 = path.join(srcDir, 'still.png');
  await makeClip(v1, { duration: 6, color: '0x1e3a5f', freq: 440, gainDb: -24 });
  await makeImage(img1);

  const created = await agent('manage_project', {
    action: 'create', mode: 'edit', title: '精剪测试', path: path.join(dir, 'proj')
  });
  const pid = created.projectId;
  const imported = await agent('compose_episode', {
    projectId: pid, action: 'edit', revision: 0,
    cutPlan: { op: 'import', sources: [v1, img1] }
  });
  assert.equal(imported.plan.clips.length, 2);

  // Trim clip 1 to [0.5, 2.5] (2s window inside 6s video)
  let st = (await web(`/projects/${pid}/edit`, {
    revision: imported.revision,
    cutPlan: { op: 'patch', changes: [{ op: 'set', clip: 1, start: 0.5, end: 2.5 }] }
  })).data;
  assert.equal(st.plan.clips[0].start, 0.5);
  assert.equal(st.plan.clips[0].end, 2.5);

  // Slip clip 1 forward to start=2.2 (keeps exact 2s span -> [2.2, 4.2])
  const slipped = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'patch', changes: [{ op: 'slip', clip: 1, start: 2.2 }] }
  });
  assert.equal(slipped.status, 200);
  assert.equal(slipped.data.plan.clips[0].start, 2.2);
  assert.equal(slipped.data.plan.clips[0].end, 4.2);
  st = slipped.data;

  // Slip out of source bounds must fail atomically
  const slipBad = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'patch', changes: [{ op: 'slip', clip: 1, start: 5.0 }] }
  });
  assert.equal(slipBad.status, 400);

  // Slip on still image must fail
  const slipImg = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'patch', changes: [{ op: 'slip', clip: 2, start: 0.5 }] }
  });
  assert.equal(slipImg.status, 400);

  // Lock clip 1
  st = (await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'patch', changes: [{ op: 'set', clip: 1, locked: true }] }
  })).data;
  assert.equal(st.plan.clips[0].locked, true);

  // Locked clip blocks set/slip/remove/move/split with 409 CONFLICT
  for (const change of [
    { op: 'set', clip: 1, volume: 0.5 },
    { op: 'slip', clip: 1, start: 1.0 },
    { op: 'remove', clip: 1 },
    { op: 'move', clip: 1, to: 2 },
    { op: 'split', at: 1.0 }
  ]) {
    const blocked = await web(`/projects/${pid}/edit`, {
      revision: st.revision,
      cutPlan: { op: 'patch', changes: [change] }
    });
    assert.equal(blocked.status, 409, `expected 409 for ${change.op}, got ${blocked.status}`);
  }

  // Retime skips locked clip 1, scales unlocked still clip 2 (3s -> 2s at 1.5x)
  const retimed = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'patch', changes: [{ op: 'retime', factor: 1.5 }] }
  });
  assert.equal(retimed.status, 200);
  assert.equal(retimed.data.plan.clips[0].speed, 1); // locked clip untouched
  assert.equal(retimed.data.plan.clips[1].end, 2);   // 3 / 1.5 = 2s
  st = retimed.data;

  // Unlock clip 1 and retime both clips together (1.25x)
  st = (await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'patch', changes: [{ op: 'set', clip: 1, locked: false }, { op: 'retime', factor: 1.25 }] }
  })).data;
  assert.equal(st.plan.clips[0].locked, undefined);
  assert.equal(st.plan.clips[0].speed, 1.25);
  assert.equal(st.plan.clips[1].end, 1.6);

  // Persistent track lock blocks modifications & rough cut, shows in brief
  st = (await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'patch', changes: [{ op: 'settings', lockedTrack: true }] }
  })).data;
  assert.equal(st.plan.lockedTrack, true);

  const brief = await agent('compose_episode', {
    projectId: pid, action: 'edit', cutPlan: { op: 'read', brief: true }
  });
  assert.equal(brief.lockedTrack, true);

  const trackBlocked = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'patch', changes: [{ op: 'retime', factor: 1.1 }] }
  });
  assert.equal(trackBlocked.status, 409);

  const roughBlocked = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'rough', seconds: 2 }
  });
  assert.equal(roughBlocked.status, 409);

  // Unlock track works cleanly
  st = (await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'patch', changes: [{ op: 'settings', lockedTrack: false }] }
  })).data;
  assert.equal(st.plan.lockedTrack, undefined);
});

test('响度一键诊断与校准（跳过锁定段、token 校验与撤销）及指着说结构化批注', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const { dir, agent, web } = await boot(t);

  const srcDir = path.join(dir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  const quiet = path.join(srcDir, 'quiet.mp4');
  const loud = path.join(srcDir, 'loud.mp4');
  await makeClip(quiet, { duration: 2.5, color: '0x223344', freq: 440, gainDb: -26 });
  await makeClip(loud, { duration: 2.5, color: '0x443322', freq: 520, gainDb: -10 });

  const created = await agent('manage_project', {
    action: 'create', mode: 'edit', title: '响度与批注测试', path: path.join(dir, 'proj2')
  });
  const pid = created.projectId;
  let st = await agent('compose_episode', {
    projectId: pid, action: 'edit', revision: 0,
    cutPlan: { op: 'import', sources: [quiet, loud] }
  });

  // Lock clip 2 so loudness calibration only adjusts clip 1
  st = (await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'patch', changes: [{ op: 'set', clip: 2, locked: true }] }
  })).data;

  // Read-only loudness measurement
  const probeRes = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'loudness', targetLufs: -16 }
  });
  assert.equal(probeRes.status, 200);
  const rep = probeRes.data.loudness;
  assert.equal(rep.applied, false);
  assert.equal(rep.measuredCount, 2);
  assert.equal(rep.skippedLocked, 1);
  assert.equal(rep.changes.length, 1);
  assert.equal(rep.changes[0].clip, 1);
  assert.ok(rep.changes[0].volume > 1.2, `quiet clip should be boosted, got ${rep.changes[0].volume}`);
  assert.ok(rep.token);

  // Stale token rejected
  const badToken = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'loudness', targetLufs: -16, apply: true, token: 'wrong-token' }
  });
  assert.equal(badToken.status, 409);

  // Apply loudness calibration
  const applied = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'loudness', targetLufs: -16, apply: true, token: rep.token }
  });
  assert.equal(applied.status, 200);
  assert.equal(applied.data.loudness.applied, true);
  assert.equal(applied.data.plan.clips[0].volume, rep.changes[0].volume);
  assert.equal(applied.data.plan.clips[1].volume, 1); // locked clip unchanged
  st = applied.data;

  // Undo restores original volume in one step
  const undone = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'undo' }
  });
  assert.equal(undone.status, 200);
  assert.equal(undone.data.plan.clips[0].volume, 1);
  st = undone.data;

  // Point-and-say notes lifecycle
  const added = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: {
      op: 'note', action: 'add', clip: 1, time: 1.25, sourceTime: 1.25,
      box: { x: 0.6, y: 0.1, w: 0.3, h: 0.25 },
      text: '右上角有反光，需要修掉'
    }
  });
  assert.equal(added.status, 200);
  assert.ok(added.data.note?.id);
  assert.equal(added.data.notes.length, 1);

  // Agent brief sees openNotes automatically
  const brief = await agent('compose_episode', {
    projectId: pid, action: 'edit', cutPlan: { op: 'read', brief: true }
  });
  assert.equal(brief.openNoteCount, 1);
  assert.equal(brief.openNotes[0].clip, 1);
  assert.equal(brief.openNotes[0].text, '右上角有反光，需要修掉');
  assert.deepEqual(brief.openNotes[0].box, { x: 0.6, y: 0.1, w: 0.3, h: 0.25 });

  // Resolve and remove note
  const noteId = added.data.note.id;
  const resolved = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'note', action: 'resolve', id: noteId }
  });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.data.notes[0].resolved, true);

  const briefAfter = await agent('compose_episode', {
    projectId: pid, action: 'edit', cutPlan: { op: 'read', brief: true }
  });
  assert.equal(briefAfter.openNoteCount, undefined);

  const removed = await web(`/projects/${pid}/edit`, {
    revision: st.revision,
    cutPlan: { op: 'note', action: 'remove', id: noteId }
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.notes.length, 0);
});
