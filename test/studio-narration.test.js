import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findChrome, pageSession } from '../packages/media/headless-page.js';

const read = name => {
  for (const dir of ['apps/workbench', 'packages/media', 'packages/production']) {
    const file = join(dir, name);
    if (existsSync(file)) return readFileSync(file, 'utf8');
  }
  throw Error(name);
};
const modules = new Map();
function moduleUrl(name) {
  if (!modules.has(name)) {
    const code = read(name)
      .replace('../../packages/media/web-motion-templates.js', () => moduleUrl('../../packages/media/web-motion-templates.js'))
      .replace(/from ['"]\.?\/([\w-]+\.js)['"]/g, (_, dep) => 'from "' + moduleUrl(dep) + '"');
    modules.set(name, 'data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  }
  return modules.get(name);
}

test('Studio 在明确点击后才生成旁白，轮询后展示 A2、混音、试听、下载与替换操作', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-narration-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1024, height: 760 });
  try {
    await page.setHtml(`<!doctype html><style>${read('style.css')}\n${read('studio.css')}</style><main class="vs-shell"></main>`);
    const result = await page.evaluate(`(async () => {
      const { editProject } = await import('${moduleUrl('edit-project.js')}');
      const calls = [];
      const state = { revision: 1, duration: 8, assets: [
        { id: 'still', name: 'Scene.jpg', kind: 'image', duration: 8, width: 1920, height: 1080 },
        { id: 'srt', name: '已有字幕'.repeat(40) + '.srt', kind: 'subtitle' },
        { id: 'music', name: 'Bed.wav', kind: 'audio', duration: 8 }
      ], plan: { clips: [{ id: 'still', start: 0, end: 8, speed: 1, volume: 1 }], ratio: '16:9', music:'music', volume:0.5 }, outputs: [] };
      const respond = x => new Response(JSON.stringify(x), { status: 200 });
      window.fetch = async (url, opts = {}) => {
        if (url !== '/api/projects/example/edit') return respond({ present: true, ffmpegReady: true });
        if (opts.method === 'POST') {
          const request = JSON.parse(opts.body), p = request.cutPlan;
          if (!['narration', 'render'].includes(p.op)) return respond({});
          calls.push(request);
          if (p.action === 'generate') state.job = { kind: 'narration', state: 'running', id: 'work' };
          if (p.action === 'set') { Object.assign(state.plan.narration, p); state.revision++; }
          if (p.action === 'remove') { delete state.plan.narration; state.revision++; }
        } else if (state.job?.state === 'running') {
          if (state.revision > 1) {
            state.job = { kind: 'narration', state: 'failed', error: '第 1 句过长' };
            return respond(state);
          }
          state.job.state = 'done';
          state.revision++;
          state.assets.push({ id: 'voice', kind: 'audio', name: '旁白.wav', duration: 8 });
          state.plan.narration = { assetId: 'voice', subtitleId: 'srt', enabled: true, engine: 'kokoro',
            volume: 1, duckDb: 8, cues: [{ start: 1, end: 3, text: '这里是片场。' }] };
        }
        return respond(state);
      };
      const root = await editProject({ projectId: 'example', title: '旁白测试', mode: 'edit' });
      document.querySelector('main').append(root);
      const el = s => root.querySelector(s);
      const button = label => [...root.querySelectorAll('button')].find(b => b.textContent.trim() === label);
      const waitFor = async check => {
        const end = performance.now() + 3600;
        while (!check()) {
          if (performance.now() > end) throw Error('等待超时 ' + check);
          await new Promise(resolve => setTimeout(resolve, 20));
        }
      };
      const input = (node, value, event = 'change') => { node.value = value; node.dispatchEvent(new Event(event)); };
      button('文稿').click();
      el('.ed-narration > summary').click();
      const editor = '.narration-editor';
      input(el(editor+' textarea'), '这里是片场。', 'input');
      input(el(editor+' input'), '/tmp/other.wav', 'input');
      el(editor+' .primary').click();
      const before = calls.length;
      input(el(editor+' input'), '', 'input');
      el(editor+' .primary').click();
      await waitFor(() => el('.ed-narration fieldset:disabled'));
      await waitFor(() => el('.vs-narration-head'));
      el('.vs-narration-head').click();
      const monitor = el('.vs-narration-monitor');
      const music = el('.vs-preview-frame audio[data-key=music]');
      let plays = 0, paused = true;
      Object.defineProperties(monitor, {
        currentTime: { value: 0, writable: true }, duration: { value: 8 }, error: { value: null },
        paused: { get: () => paused }
      });
      monitor.play = async () => { plays++; paused = false; };
      monitor.pause = () => { paused = true; };
      const seek = s => input(el('.vs-transport-scrub'), s, 'input');
      const listen = { src: monitor.getAttribute('src'), full: music.volume };
      seek('1.5');
      listen.time = monitor.currentTime;
      listen.ducked = music.volume;
      el('.vs-play-btn').click();
      el('button[title="切换倍速"]').click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      listen.rate = monitor.playbackRate;
      listen.plays = plays;
      seek('4');
      listen.stopped = paused && monitor.currentTime === 4;
      listen.restored = music.volume;
      el('.vs-play-btn').click();
      el('.vs-narration-head').click();
      listen.redrawn = paused && !monitor.isConnected && root.querySelectorAll('.vs-narration-monitor').length === 1;
      const clip = el('.ed-narration audio').getAttribute('src');
      const files = [...root.querySelectorAll('.ed-narration a')].map(a => [a.download, a.getAttribute('href')]);
      let txt;
      HTMLAnchorElement.prototype.click = function () { txt = this.download; };
      button('文案 TXT').click();
      const change = async (node, value) => {
        const n = calls.length;
        input(node, value);
        await waitFor(() => calls.length > n && !root.hasAttribute('aria-busy'));
      };
      await change(el('.ed-narration input[type=range]'), '134');
      await change(root.querySelectorAll('.ed-narration input[type=range]')[1], '15');
      el('.ed-narration input[type=checkbox]').click();
      await waitFor(() => !root.hasAttribute('aria-busy'));
      listen.disabled = !el('.vs-narration-monitor');
      const mix = [...root.querySelectorAll('.ed-narration button')].find(b => b.textContent === '试播');
      mix.click();
      await waitFor(() => !root.hasAttribute('aria-busy'));
      button('导出成片').click();
      await waitFor(() => !root.hasAttribute('aria-busy'));
      el('.ed-narration details > summary').click();
      const pane = el('.vs-left-pane .vs-pane-scroll');
      const fits = pane.scrollWidth <= pane.clientWidth;
      input(el(editor+' select'), 'srt');
      el(editor+' .primary').click();
      await waitFor(() => el('.vs-job-banner.is-error'));
      const failed = el('.vs-job-banner.is-error').textContent;
      const retained = el(editor+' select').value;
      button('移除旁白').click();
      const beforeRemove = calls.length;
      document.querySelector('dialog[open] button.danger').click();
      await waitFor(() => !el('.vs-narration-head'));
      return { before, calls, files, clip, txt, fits, beforeRemove, failed, retained, listen };
    })().catch(e => ({error:e.message, stack:e.stack?.slice(0,250)}))`, { awaitPromise: true, timeoutMs: 15000 });
    assert.ok(result && !result.error, JSON.stringify(result));
    assert.equal(result.before, 0);
    assert.deepEqual(result.calls[0], { revision: 1, cutPlan: { op: 'narration', action: 'generate', text: '这里是片场。', engine: 'auto' } });
    assert.equal(result.clip, '/api/projects/example/edit/voice');
    assert.deepEqual(result.listen, { src: result.clip, full: 0.5, time: 1.5, ducked: 0.5 * 10 ** (-8 / 20),
      rate: 1.5, plays: 1, stopped: true, restored: 0.5, redrawn: true, disabled: true });
    assert.deepEqual(result.files, [['narration.wav', result.clip], ['narration.srt', '/api/projects/example/edit/srt']]);
    assert.equal(result.txt, 'narration.txt');
    assert.equal(result.fits, true);
    assert.deepEqual(result.calls.slice(1, 4).map(c => c.cutPlan), [
      { op: 'narration', action: 'set', volume: 1.34 }, { op: 'narration', action: 'set', duckDb: 15 },
      { op: 'narration', action: 'set', enabled: false }
    ]);
    assert.deepEqual(result.calls.slice(4, 6).map(c => c.mode), ['preview', 'final']);
    assert.equal(result.calls[6].cutPlan.subtitleId, 'srt');
    assert.equal(result.calls[6].cutPlan.text, undefined);
    assert.match(result.failed, /第 1 句过长/);
    assert.equal(result.retained, 'srt');
    assert.equal(result.beforeRemove, 7);
    assert.deepEqual(result.calls[7].cutPlan, { op: 'narration', action: 'remove' });
  } finally { await page.close(); }
});
