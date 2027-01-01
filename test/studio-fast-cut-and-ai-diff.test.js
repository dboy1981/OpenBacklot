import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService } from '../apps/service/server.js';
import { diffAgentChanges } from '../apps/service/edit-timeline.js';
import { locate, run } from '../packages/media/tools.js';
import { findChrome, pageSession } from '../packages/media/headless-page.js';

const source = name => {
  for (const dir of ['apps/workbench', 'packages/media', 'packages/production']) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  }
  return fs.readFileSync(path.join('apps/workbench', name), 'utf8');
};

const moduleSpec = name => 'ob/' + name;
function importMapTag(...entries) {
  const imports = {};
  const visit = name => {
    const spec = moduleSpec(name);
    if (Object.hasOwn(imports, spec)) return spec;
    imports[spec] = '';
    const code = source(name)
      .replace('../../packages/media/web-motion-templates.js', () => visit('../../packages/media/web-motion-templates.js'))
      .replace(/from ['"]\.?\/([\w-]+\.js)['"]/g, (_, dep) => 'from "' + visit(dep) + '"');
    imports[spec] = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
    return spec;
  };
  for (const entry of entries) visit(entry);
  return '<script type="importmap">' + JSON.stringify({ imports }).replace(/</g, '\\u003c') + '</script>';
}

test('diffAgentChanges：准确识别新增、修改、删除与全局设置变化，并在用户回退或改写后自动消除标记', () => {
  const base = {
    ratio: '16:9',
    grade: 'none',
    clips: [
      { id: 'v1', start: 0, end: 5, speed: 1, volume: 1 },
      { id: 'v2', start: 0, end: 4, speed: 1, volume: 1 }
    ]
  };
  const agent = {
    ratio: '16:9',
    grade: 'warm_cinematic',
    clips: [
      { id: 'v1', start: 1, end: 4, speed: 1.5, volume: 1 },
      { id: 'v2', start: 0, end: 4, speed: 1, volume: 1 },
      { id: 'v3', start: 0, end: 2.5, speed: 1, volume: 1 }
    ]
  };
  const diff1 = diffAgentChanges(base, agent, agent);
  assert.ok(diff1);
  assert.equal(diff1.removedCount, 0);
  assert.deepEqual(diff1.settingsChanged, [{ key: 'grade', label: '调色' }]);
  assert.equal(diff1.clips.length, 2);
  assert.equal(diff1.clips[0].index, 0);
  assert.equal(diff1.clips[0].kind, 'modified');
  assert.match(diff1.clips[0].summary, /起止时间/);
  assert.match(diff1.clips[0].summary, /变速/);
  assert.equal(diff1.clips[0].beforeClip.start, 0);
  assert.equal(diff1.clips[0].beforeClip.end, 5);
  assert.equal(diff1.clips[1].index, 2);
  assert.equal(diff1.clips[1].kind, 'added');

  // User manually reverts clip 0 back to base: clip 0 disappears from diff, clip 2 stays highlighted.
  const afterUserRevert = {
    ...agent,
    clips: [base.clips[0], agent.clips[1], agent.clips[2]]
  };
  const diff2 = diffAgentChanges(base, agent, afterUserRevert);
  assert.equal(diff2.clips.length, 1);
  assert.equal(diff2.clips[0].index, 2);
  assert.equal(diff2.clips[0].kind, 'added');

  // When user reverts everything back to base, diff becomes null.
  assert.equal(diffAgentChanges(base, agent, base), null);
});

test('服务层 AI 改动追踪：合并连续 Agent 提交、支持单段回退、dismiss_agent_diff 不升版本、restore V0 清理标记', async t => {
  if (!locate().ffmpeg || !locate().ffprobe) return t.skip('需要 FFmpeg');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-ai-diff-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('codex');
  const agent = async (name, args) => {
    const r = await fetch(svc.url + '/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    return JSON.parse((await r.json()).result.content[0].text);
  };
  const aPath = path.join(dir, 'a.mp4');
  const bPath = path.join(dir, 'b.mp4');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:d=4', '-an', aPath]);
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:d=4', '-an', bPath]);

  const p = await agent('manage_project', { action: 'create', mode: 'edit', path: path.join(dir, 'proj'), title: 'AI Diff 测试', prompt: '测试' });
  const editAgent = (op, revision, params = {}) => agent('compose_episode', { action: 'edit', episode: 1, projectId: p.projectId, revision, cutPlan: { op, ...params } });
  const imp = await editAgent('import', 0, { sources: [aPath, bPath] });
  const [aId, bId] = imp.assets.map(a => a.id);

  // User opens workbench session via one-time ticket and sets baseline timeline
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const userEdit = async (op, revision, params = {}) => {
    const r = await fetch(svc.url + '/api/projects/' + p.projectId + '/edit', {
      method: 'POST',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' },
      body: JSON.stringify({ revision, cutPlan: { op, ...params } })
    });
    return r.json();
  };
  const userRead = async () => {
    const r = await fetch(svc.url + '/api/projects/' + p.projectId + '/edit', {
      headers: { cookie }
    });
    return r.json();
  };

  // Dismiss initial import marker and establish clean user baseline
  const baseState = await userEdit('save', imp.revision, {
    plan: { clips: [{ id: aId, start: 0, end: 4, speed: 1 }, { id: bId, start: 0, end: 4, speed: 1 }] }
  });
  await userEdit('dismiss_agent_diff', baseState.revision);
  const cleanRead = await userRead();
  assert.equal(cleanRead.agentDiff, undefined);

  // Agent makes 2 consecutive edits: trims clip 1 + changes grade
  const a1 = await editAgent('patch', baseState.revision, { changes: [{ op: 'set', clip: 1, start: 0.5, end: 3.0 }] });
  const a2 = await editAgent('patch', a1.revision, { changes: [{ op: 'settings', grade: 'natural_film' }] });

  const afterAgent = await userRead();
  assert.ok(afterAgent.agentDiff, '应返回合并后的 agentDiff');
  assert.equal(afterAgent.agentDiff.baseRevision, baseState.revision);
  assert.equal(afterAgent.agentDiff.agentRevision, a2.revision);
  assert.equal(afterAgent.agentDiff.clips.length, 1);
  assert.equal(afterAgent.agentDiff.clips[0].index, 0);
  assert.equal(afterAgent.agentDiff.clips[0].beforeClip.start, 0);
  assert.deepEqual(afterAgent.agentDiff.settingsChanged, [{ key: 'grade', label: '调色' }]);

  // Dismiss clears agentDiff without bumping revision
  const dismissed = await userEdit('dismiss_agent_diff', afterAgent.revision);
  assert.equal(dismissed.revision, afterAgent.revision);
  assert.equal(dismissed.agentDiff, undefined);

  // Another agent edit + restore back to baseRevision clears agentDiff
  const a3 = await editAgent('patch', dismissed.revision, { changes: [{ op: 'set', clip: 2, speed: 1.5 }] });
  assert.equal((await userRead()).agentDiff.clips[0].index, 1);
  const restored = await userEdit('restore', a3.revision, { revision: dismissed.revision });
  assert.equal(restored.agentDiff, undefined);
  assert.equal(restored.plan.clips[1].speed, 1);
});

test('Studio 交互：通栏检查器、快剪 Q/W/⌘B/剃刀、双击插入、拖拽上轨、原片对比、字幕预设与 AI 改动回退', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-studio-fastcut-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1280, height: 820 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('studio-timeline.js', 'edit-project.js')}<style>${source('style.css')}\n${source('studio.css')}</style><div class="vs-shell"><main id="mount" class="vs-main"></main></div>`);
    const result = await page.evaluate(`(async () => {
      const { computeFastTrim, buildClipLayout } = await import('${moduleSpec('studio-timeline.js')}');
      const { editProject } = await import('${moduleSpec('edit-project.js')}');

      // 1) Pure unit assertions for computeFastTrim
      const vRow = { index: 0, from: 0, to: 5, duration: 5, asset: { id: 'v1', kind: 'video', duration: 10 }, clip: { id: 'v1', start: 0, end: 10, speed: 2 } };
      const trimL = computeFastTrim(vRow, 1.5, 'left');
      const trimR = computeFastTrim(vRow, 3.0, 'right');
      const trimBad = computeFastTrim(vRow, 0.01, 'left');

      const assets = [
        { id: 'clip-a', kind: 'video', name: 'opening.mp4', duration: 10, width: 1920, height: 1080, hasAudio: true },
        { id: 'clip-b', kind: 'video', name: 'cutaway.mp4', duration: 6, width: 1920, height: 1080, hasAudio: false },
        { id: 'bgm', kind: 'audio', name: 'score.mp3', duration: 30, hasAudio: true },
        { id: 'sub', kind: 'subtitle', name: 'captions.srt', count: 4 }
      ];
      let state = {
        revision: 4,
        duration: 10,
        canUndo: true,
        canRedo: false,
        assets,
        outputs: [],
        job: null,
        plan: {
          ratio: '16:9',
          grade: 'natural_film',
          music: 'bgm',
          volume: 0.2,
          subtitle: 'sub',
          burnCaptions: true,
          captionStyle: null,
          clips: [
            { id: 'clip-a', start: 0, end: 6, speed: 1, volume: 1 },
            { id: 'clip-b', start: 0, end: 4, speed: 1, volume: 1 }
          ]
        },
        agentDiff: {
          baseRevision: 3,
          agentRevision: 4,
          removedCount: 0,
          settingsChanged: [{ key: 'grade', label: '调色' }],
          clips: [
            { index: 0, kind: 'modified', summary: '起止时间', beforeClip: { id: 'clip-a', start: 0, end: 8, speed: 1, volume: 1 } }
          ]
        }
      };

      const requests = [];
      window.fetch = async (url, init) => {
        if (String(url).startsWith('/api/projects/p1/edit')) {
          if (init?.method === 'POST') {
            const body = JSON.parse(init.body);
            requests.push(body.cutPlan);
            if (body.cutPlan.op === 'dismiss_agent_diff') {
              state = { ...state, agentDiff: undefined };
            }
            return new Response(JSON.stringify(state), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          return new Response(JSON.stringify(state), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('', { status: 404 });
      };

      const root = await editProject({ projectId: 'p1', title: '快剪联调', mode: 'edit' });
      document.getElementById('mount').append(root);
      await new Promise(r => setTimeout(r, 40));

      // 2) Full-height right inspector geometry & zero horizontal overflow at 240px
      const rightRect = root.querySelector('.vs-right-pane').getBoundingClientRect();
      const tlRect = root.querySelector('.vs-timeline-dock').getBoundingClientRect();
      const fullHeightRight = rightRect.bottom >= tlRect.bottom - 2;
      const rightPane = root.querySelector('.vs-right-pane');
      const rightScroll = rightPane.querySelector('.vs-pane-scroll');
      const prevBasis = rightPane.style.flexBasis;
      rightPane.style.flexBasis = '240px';
      const rightOverflow = rightScroll.scrollWidth - rightScroll.clientWidth;
      rightPane.style.flexBasis = prevBasis;

      // 3) AI diff banner & single-clip revert button
      const bannerText = root.querySelector('.vs-ai-diff-banner')?.textContent || '';
      const aiClipCardText = root.querySelector('.vs-ai-clip-card')?.textContent || '';
      const revertBtn = [...root.querySelectorAll('.vs-ai-clip-card button')].find(b => b.textContent.includes('回退本段'));
      revertBtn.click();
      await new Promise(r => setTimeout(r, 20));
      const revertReq = requests.at(-1);

      // Dismiss banner
      const dismissBtn = [...root.querySelectorAll('.vs-ai-diff-banner button')].find(b => b.textContent.includes('知道了'));
      dismissBtn.click();
      await new Promise(r => setTimeout(r, 20));
      const dismissReq = requests.at(-1);
      const bannerAfterDismiss = Boolean(root.querySelector('.vs-ai-diff-banner'));

      // 4) Before/After compare toggle via button and backslash shortcut
      const compareBtn = root.querySelector('.vs-compare-btn');
      compareBtn.click();
      const compareOn = root.querySelector('.vs-stage-box')?.dataset.compareOriginal;
      root.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', bubbles: true }));
      const compareOff = root.querySelector('.vs-stage-box')?.dataset.compareOriginal;

      // 5) Fast-cut shortcuts Q / W / Cmd+B / B (razor click)
      const canvas = root.querySelector('.vs-tl-canvas');
      const cRect = canvas.getBoundingClientRect();
      const xOf = sec => cRect.left + 12 + sec * ((cRect.width - 36) / 10);
      // Seek playhead to 2s inside clip 1 [0..6]
      canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: xOf(2), clientY: cRect.top + 10 }));
      canvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1, clientX: xOf(2), clientY: cRect.top + 10 }));
      await new Promise(r => setTimeout(r, 15));

      root.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true }));
      await new Promise(r => setTimeout(r, 20));
      const trimLeftReq = requests.at(-1);

      // Seek again to 3s for W
      const canvas2 = root.querySelector('.vs-tl-canvas');
      const cRect2 = canvas2.getBoundingClientRect();
      const xOf2 = sec => cRect2.left + 12 + sec * ((cRect2.width - 36) / 10);
      canvas2.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 2, clientX: xOf2(3), clientY: cRect2.top + 10 }));
      canvas2.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 2, clientX: xOf2(3), clientY: cRect2.top + 10 }));
      await new Promise(r => setTimeout(r, 15));

      const tc2 = root.querySelector('.vs-tl-timecode')?.textContent;
      const trimRightDisabled = root.querySelector('[title*="裁掉播放头右侧"]')?.disabled;
      root.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }));
      await new Promise(r => setTimeout(r, 20));
      const trimRightReq = requests.at(-1);

      // Razor mode (B) + click on clip 1 at 2.5s
      root.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true }));
      const razorActive = root.querySelector('[title*="剃刀工具"]')?.getAttribute('aria-pressed');
      const canvas3 = root.querySelector('.vs-tl-canvas');
      const cRect3 = canvas3.getBoundingClientRect();
      const xOf3 = sec => cRect3.left + 12 + sec * ((cRect3.width - 36) / 10);
      canvas3.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 3, clientX: xOf3(2.5), clientY: cRect3.top + 58 }));
      await new Promise(r => setTimeout(r, 20));
      const razorSplitReq = requests.at(-1);
      root.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', bubbles: true }));
      const razorAfterV = root.querySelector('[title*="剃刀工具"]')?.getAttribute('aria-pressed');

      // 6) Double-click asset card inserts at playhead (splits clip 1 at 2.5s + inserts cutaway.mp4)
      const cutawayCard = [...root.querySelectorAll('.vs-asset-card')].find(el => el.dataset.search === 'cutaway.mp4');
      cutawayCard.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await new Promise(r => setTimeout(r, 20));
      const dblClickReq = requests.at(-1);

      // 7) Drag audio asset card onto timeline sets music
      const bgmCard = [...root.querySelectorAll('.vs-asset-card')].find(el => el.dataset.search === 'score.mp3');
      const tlEl = root.querySelector('.vs-timeline');
      bgmCard.dispatchEvent(new Event('dragstart', { bubbles: true }));
      tlEl.dispatchEvent(new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: cRect3.left + 50, clientY: cRect3.top + 105 }));
      tlEl.dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: cRect3.left + 50, clientY: cRect3.top + 105 }));
      await new Promise(r => setTimeout(r, 20));
      const dropAudioReq = requests.at(-1);

      // 8) Clicking T1 subtitle lane switches inspector to settings + captions presets
      const canvas4 = root.querySelector('.vs-tl-canvas');
      const cRect4 = canvas4.getBoundingClientRect();
      // T1 lane sits at y ~ 152 (no narration track)
      canvas4.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 4, clientX: cRect4.left + 60, clientY: cRect4.top + 150 }));
      canvas4.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 4, clientX: cRect4.left + 60, clientY: cRect4.top + 150 }));
      await new Promise(r => setTimeout(r, 25));
      const settingsContext = root.querySelector('.vs-insp-context')?.textContent || '';
      const presetBtns = [...root.querySelectorAll('.vs-caption-preset')];
      presetBtns.find(b => b.textContent.includes('荧光逐词'))?.click();
      await new Promise(r => setTimeout(r, 20));
      const captionPresetReq = requests.at(-1);

      return {
        trimL, trimR, trimBad,
        fullHeightRight, rightOverflow,
        bannerText, aiClipCardText, revertReq, dismissReq, bannerAfterDismiss,
        compareOn, compareOff,
        trimLeftReq, trimRightReq, tc2, trimRightDisabled, razorActive, razorSplitReq, razorAfterV,
        dblClickReq, dropAudioReq,
        settingsContext, presetCount: presetBtns.length, captionPresetReq
      };
    })()`, { awaitPromise: true });

    assert.deepEqual(result.trimL, { index: 0, patch: { start: 3 }, nextPlayhead: 0 });
    assert.deepEqual(result.trimR, { index: 0, patch: { end: 6 }, nextPlayhead: 3 });
    assert.equal(result.trimBad, null);

    assert.equal(result.fullHeightRight, true);
    assert.equal(result.rightOverflow, 0);

    assert.match(result.bannerText, /Agent 刚改了/);
    assert.match(result.aiClipCardText, /起止时间/);
    assert.equal(result.revertReq.op, 'patch');
    assert.equal(result.revertReq.changes[0].op, 'set');
    assert.equal(result.revertReq.changes[0].end, 8);
    assert.equal(result.dismissReq.op, 'dismiss_agent_diff');
    assert.equal(result.bannerAfterDismiss, false);

    assert.equal(result.compareOn, '1');
    assert.equal(result.compareOff, '0');

    assert.equal(result.trimLeftReq.changes[0].op, 'set');
    assert.ok(result.trimLeftReq.changes[0].start > 1.5 && result.trimLeftReq.changes[0].start < 2.5, JSON.stringify(result.trimLeftReq));
    assert.equal(result.trimRightReq.changes[0].op, 'set', JSON.stringify(result.trimRightReq));
    assert.ok(result.trimRightReq.changes[0].end > 2.5 && result.trimRightReq.changes[0].end < 3.5, JSON.stringify({ trimRightReq: result.trimRightReq, tc2: result.tc2, trimRightDisabled: result.trimRightDisabled }));
    assert.equal(result.razorActive, 'true');
    assert.equal(result.razorSplitReq.changes[0].op, 'split');
    assert.equal(result.razorAfterV, 'false');

    assert.equal(result.dblClickReq.op, 'patch');
    assert.equal(result.dblClickReq.changes.some(c => c.op === 'insert' && c.id === 'clip-b'), true);

    assert.deepEqual(result.dropAudioReq, { op: 'patch', changes: [{ op: 'settings', music: 'bgm' }] });

    assert.match(result.settingsContext, /字幕与样式/);
    assert.equal(result.presetCount, 5);
    assert.deepEqual(result.captionPresetReq, { op: 'patch', changes: [{ op: 'settings', captionStyle: { preset: 'neon_highlight' } }] });
  } finally {
    await page.close();
  }
});
