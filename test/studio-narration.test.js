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
const importMaps = new Map();
const moduleSpec = name => 'ob/' + name;
function importMapTag(...entries) {
  const key = entries.join('|');
  if (importMaps.has(key)) return importMaps.get(key);
  const imports = {};
  const visit = name => {
    const spec = moduleSpec(name);
    if (Object.hasOwn(imports, spec)) return spec;
    imports[spec] = '';
    const code = read(name)
      .replace('../../packages/media/web-motion-templates.js', () => visit('../../packages/media/web-motion-templates.js'))
      .replace(/from ['"]\.?\/([\w-]+\.js)['"]/g, (_, dep) => 'from "' + visit(dep) + '"');
    imports[spec] = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
    return spec;
  };
  for (const entry of entries) visit(entry);
  const tag = '<script type="importmap">' + JSON.stringify({ imports }).replace(/</g, '\\u003c') + '</script>';
  importMaps.set(key, tag);
  return tag;
}

test('Studio 在明确点击后才生成旁白，轮询后展示 A2、混音、试听、下载与替换操作', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-narration-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1024, height: 760 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('edit-project.js')}<style>${read('style.css')}\n${read('studio.css')}</style><main class="vs-shell"></main>`);
    const result = await page.evaluate(`(async () => {
      const { editProject } = await import('${moduleSpec('edit-project.js')}');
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
        const end = performance.now() + 10000;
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
    })().catch(e => ({error:e.message, stack:e.stack?.slice(0,250)}))`, { awaitPromise: true, timeoutMs: 45000 });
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

test('Studio 品牌编排等待确认，手改文案让旧方案失效，字幕独立应用',async t=>{
  if(!findChrome())return t.skip('需要 Chrome');
  const dir=mkdtempSync(join(tmpdir(),'ob-brand-studio-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5}));
  const page=await pageSession(dir,{width:800,height:720});
  try{
    await page.setHtml(`<!doctype html>${importMapTag('edit-script.js')}<style>${read('studio.css')}</style><main class="vs-pane-scroll" style="width:216px"></main>`);
    const r=await page.evaluate(`(async()=>{
      const {brandPanel}=await import('${moduleSpec('edit-script.js')}');
      const calls=[];
      const args={state:{assets:[{kind:'subtitle',id:'s',name:'one.srt'}],plan:{clips:[]}},ui:{open:true},
        send:async(op,spec)=>{calls.push([op,spec]);return {promo:{shots:[{start:0,end:4,title:'OB'}],duration:4,music:'lofi',bpm:90}}},
        perform:async fn=>fn(),onState:()=>{}};
      const p=brandPanel(args),q=brandPanel({...args,ui:{open:true},captions:true});
      document.querySelector('main').append(p,q);
      const set=(node,value)=>{node.value=value;node.dispatchEvent(new Event('input'))};
      set(p.querySelector('input'),'OB');set(p.querySelector('textarea'),'一个故事。');
      const [show,make]=p.querySelectorAll('button');
      const blocked=make.disabled;
      show.click();await new Promise(r=>setTimeout(r,30));
      const ready=!make.disabled;
      set(p.querySelector('textarea'),'新的故事。');
      const stale=make.disabled;
      show.click();await new Promise(r=>setTimeout(r,30));make.click();
      q.querySelector('button').click();
      return {blocked,ready,stale,calls};
    })()`,{awaitPromise:true});
    assert.ok(r.blocked&&r.ready&&r.stale);
    assert.equal(r.calls[2][1].text,'新的故事。');
    assert.equal(r.calls[2][1].action,'generate');
    assert.equal(r.calls[3][1].changes[0].captionStyle.position,'auto');
  }finally{await page.close()}
});

test('时间线按播放头显示透明字幕，快速跳转丢弃过期帧并保留透明空档',async t=>{
  if(!findChrome())return t.skip('需要 Chrome');
  const dir=mkdtempSync(join(tmpdir(),'ob-frame-preview-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5}));
  const page=await pageSession(dir,{width:640,height:360});
  try{
    await page.setHtml(`<!doctype html>${importMapTag('motion-monitor.js')}<canvas id="monitor" style="width:320px;height:180px"></canvas>`);
    const r=await page.evaluate(`(async()=>{
      const {motionMonitor}=await import('${moduleSpec('motion-monitor.js')}');
      const canvas=document.querySelector('canvas'),requests=[];
      const sheet=document.createElement('canvas');sheet.width=128;sheet.height=54;
      window.fetch=async url=>{
        const b=Number(url.split('block=')[1]);requests.push(b);
        const c=sheet.getContext('2d');
        c.clearRect(0,0,128,54);c.fillStyle=b===1?'blue':'red';
        if(b!==2)c.fillRect(0,0,128,54);
        const blob=await new Promise(resolve=>sheet.toBlob(resolve));
        if(b===0)await new Promise(resolve=>setTimeout(resolve,40));
        return new Response(blob);
      };
      const m=motionMonitor(canvas,{motion:{id:'id',start:1,end:4,spec:{fps:12}},url:x=>x,revision:12,onError:()=>{}});
      const wait=async n=>{for(let i=0;i<100&&canvas.dataset.frame!==String(n);i++)await new Promise(r=>setTimeout(r,8));};
      m.sync(1.1);m.sync(2.2);await wait(14);
      const color=Array.from(canvas.getContext('2d').getImageData(0,0,1,1).data);
      const hit=m.hit(.5,.5);
      m.sync(3.1);await wait(25);
      const gap=m.hit(.5,.5);
      m.dispose();
      return {color,hit,gap,requests};
    })()`,{awaitPromise:true});
    assert.deepEqual(r.color,[0,0,255,255]);assert.ok(r.hit&&!r.gap);
    assert.deepEqual(r.requests,[0,1,2]);
  }finally{await page.close()}
});

test('旁白面板按本机音色列表显示可读名称，支持下拉切换并隔离跨引擎音色', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-narration-voices-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 960, height: 720 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('edit-script.js')}<style>${read('style.css')}\n${read('studio.css')}</style><main></main>`);
    const result = await page.evaluate(`(async () => {
      const { narrationPanel } = await import('${moduleSpec('edit-script.js')}');
      const submitted = [];
      const auditions = [];
      let audioPlays = 0, audioPauses = 0;
      const OrigAudio = window.Audio;
      window.Audio = function FakeAudio(src) {
        this.src = src;
        this.play = async () => { audioPlays++; };
        this.pause = () => { audioPauses++; };
        this.removeAttribute = () => {};
        this.load = () => {};
      };
      const ui = { open: true, replace: true };
      const catalog = {
        engine: 'macos-say',
        available: true,
        voices: [
          { name: 'Tingting', language: 'zh_CN' },
          { name: 'Eddy (中文（中国大陆）)', language: 'zh_CN' }
        ],
        kokoro: {
          available: true,
          defaultVoice: '3',
          voices: [
            { id: '0', code: 'af_maple', lang: 'en-US', gender: 'female', name: 'Maple' },
            { id: '3', code: 'zf_001', lang: 'zh', gender: 'female', name: '001' },
            { id: '5', code: 'zf_003', lang: 'zh', gender: 'female', name: '003' },
            { id: '58', code: 'zm_009', lang: 'zh', gender: 'male', name: '009' }
          ]
        }
      };
      const panel = narrationPanel({
        state: {
          duration: 10,
          assets: [
            { id: 'v1', kind: 'audio', name: '旁白.wav', duration: 10 },
            { id: 's1', kind: 'subtitle', name: '旁白.srt' }
          ],
          plan: {
            clips: [{ id: 'c1', start: 0, end: 10, speed: 1, volume: 1 }],
            narration: {
              assetId: 'v1', subtitleId: 's1', enabled: true, engine: 'kokoro', voice: '5',
              volume: 1, duckDb: 8, cues: [{ start: 1, end: 3, text: '一个故事，怎么开场？' }]
            }
          }
        },
        ui,
        url: id => '/media/' + id,
        loadVoices: async () => catalog,
        auditionVoice: async body => {
          auditions.push(body);
          return { ok: true, dataUrl: 'data:audio/wav;base64,UklGRg==' };
        },
        change: async args => { submitted.push(args); },
        render() {},
        pause() {}
      });
      document.querySelector('main').append(panel);
      await new Promise(resolve => setTimeout(resolve, 20));
      const title = panel.querySelector('.narration-listen strong').textContent;
      const selects = [...panel.querySelectorAll('.narration-editor select')];
      const engineSelect = selects[1];
      const voiceSelect = selects[2];
      const voiceInput = panel.querySelector('.narration-editor input[type=text]');
      const previewBtn = panel.querySelector('.narration-voice-preview');
      const initialVoiceLabel = voiceSelect.selectedOptions[0]?.textContent;
      const initialInputHidden = voiceInput.hidden;

      previewBtn.click();
      await new Promise(resolve => setTimeout(resolve, 20));
      const playingLabel = previewBtn.textContent.trim();
      previewBtn.click();
      const stoppedLabel = previewBtn.textContent.trim();
      previewBtn.click();
      await new Promise(resolve => setTimeout(resolve, 20));
      const cachedCount = auditions.length;

      voiceSelect.value = '58';
      voiceSelect.dispatchEvent(new Event('change'));
      const stoppedOnChange = previewBtn.getAttribute('aria-pressed') === 'false';
      panel.querySelector('.narration-editor button.primary').click();
      await new Promise(resolve => setTimeout(resolve, 10));

      engineSelect.value = 'system';
      engineSelect.dispatchEvent(new Event('change'));
      const systemAfterSwitch = voiceSelect.value;
      const systemOptionCount = voiceSelect.querySelectorAll('option').length;
      voiceSelect.value = 'Eddy (中文（中国大陆）)';
      voiceSelect.dispatchEvent(new Event('change'));
      panel.querySelector('.narration-editor button.primary').click();
      await new Promise(resolve => setTimeout(resolve, 10));

      voiceSelect.value = '__custom__';
      voiceSelect.dispatchEvent(new Event('change'));
      const customInputVisible = !voiceInput.hidden;
      window.Audio = OrigAudio;

      return {
        title, initialVoiceLabel, initialInputHidden,
        playingLabel, stoppedLabel, cachedCount, stoppedOnChange,
        audioPlays, audioPauses, auditions,
        systemAfterSwitch, systemOptionCount, customInputVisible, submitted
      };
    })()`, { awaitPromise: true });

    assert.equal(result.title, '单独试听旁白 · Kokoro · 中文女声 003 (#5)');
    assert.equal(result.initialVoiceLabel, '中文女声 003 (#5)');
    assert.equal(result.initialInputHidden, true);
    assert.equal(result.playingLabel, '停止');
    assert.equal(result.stoppedLabel, '试听');
    assert.equal(result.cachedCount, 1);
    assert.equal(result.stoppedOnChange, true);
    assert.equal(result.audioPlays, 2);
    assert.ok(result.audioPauses >= 2);
    assert.deepEqual(result.auditions, [{ engine: 'kokoro', voice: '5', text: '一个故事，怎么开场？' }]);
    assert.equal(result.systemAfterSwitch, '');
    assert.ok(result.systemOptionCount >= 4);
    assert.equal(result.customInputVisible, true);
    assert.equal(result.submitted.length, 2);
    assert.equal(result.submitted[0].engine, 'kokoro');
    assert.equal(result.submitted[0].voice, '58');
    assert.equal(result.submitted[1].engine, 'system');
    assert.equal(result.submitted[1].voice, 'Eddy (中文（中国大陆）)');
  } finally {
    await page.close();
  }
});

test('旁白面板同步模型配音设置：自动项显示跟随路由、展示 edge-tts 并提供模型设置入口', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-studio-narration-route-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 960, height: 720 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('edit-script.js')}<style>${read('style.css')}\n${read('studio.css')}</style><main id="app"></main>`);
    const res = await page.evaluate(`(async () => {
      const { narrationPanel } = await import('${moduleSpec('edit-script.js')}');
      const ui = { open: true };
      const panel = narrationPanel({
        state: {
          duration: 6,
          assets: [{ id: 'c1', kind: 'video', name: 'clip.mp4', duration: 6 }],
          plan: { clips: [{ id: 'c1', start: 0, end: 6, speed: 1, volume: 1 }] }
        },
        ui,
        url: id => '/media/' + id,
        settingsHref: '#/settings/routing',
        loadVoices: async () => ({
          available: true,
          voices: [{ name: 'Tingting', language: 'zh_CN' }],
          kokoro: { available: true, defaultVoice: '3', voices: [{ id: '3', code: 'zf_001', lang: 'zh', gender: 'female', name: '001' }] },
          edgeTts: {
            available: true,
            defaultVoice: 'zh-CN-XiaoxiaoNeural',
            voices: [
              { name: 'zh-CN-XiaoxiaoNeural', label: '晓晓（中文女声 · 温和自然）' },
              { name: 'zh-CN-YunxiNeural', label: '云希（中文男声 · 阳光叙述）' }
            ]
          },
          voiceRoute: {
            ok: true,
            source: 'workspace',
            method: 'local-engine',
            engine: 'edge-tts',
            voice: 'zh-CN-YunxiNeural',
            canLocalSynthesize: true,
            chain: '本机 → edge-tts 本地语音（zh-CN-YunxiNeural） → 微软语音合成'
          }
        }),
        change: async () => {},
        render: () => {}
      });
      document.getElementById('app').append(panel);
      await new Promise(r => setTimeout(r, 30));
      const selects = [...panel.querySelectorAll('.narration-editor select')];
      const engineSelect = selects[1];
      const voiceSelect = selects[2];
      const engineOptions = [...engineSelect.options].map(o => [o.value, o.textContent]);
      const defaultVoiceText = voiceSelect.options[0]?.textContent || '';
      const hintText = panel.querySelector('.narration-route-hint')?.textContent || '';
      const linkHref = panel.querySelector('.narration-route-hint a')?.getAttribute('href') || '';
      return { engineOptions, defaultVoiceText, hintText, linkHref };
    })()`, { awaitPromise: true });

    assert.ok(res.engineOptions.some(([v, t]) => v === 'auto' && t.includes('edge-tts')), JSON.stringify(res.engineOptions));
    assert.ok(res.engineOptions.some(([v]) => v === 'edge-tts'), JSON.stringify(res.engineOptions));
    assert.match(res.defaultVoiceText, /跟随模型设置.*edge-tts.*云希/);
    assert.match(res.hintText, /已同步模型配音设置.*edge-tts.*云希/);
    assert.equal(res.linkHref, '#/settings/routing');
  } finally {
    await page.close();
  }
});

test('动效栏按时间线次数和素材分别计数，定位重复片段，按需打开资源库和蓝图', async t => {
  if (!findChrome()) return t.skip('需要本机 Chrome 或 Chromium');
  const dir = mkdtempSync(join(tmpdir(), 'ob-motion-pane-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const page = await pageSession(dir, { width: 1024, height: 720 });
  try {
    await page.setHtml(`<!doctype html>${importMapTag('edit-project.js')}<style>${read('style.css')}\n${read('studio.css')}</style><main class="vs-shell"></main>`);
    const result = await page.evaluate(`(async () => {
      const { editProject } = await import('${moduleSpec('edit-project.js')}');
      const calls = [];
      const spec = { template:'title_card', title:'开场', theme:'midnight' };
      const state = { revision:1, duration:18, outputs:[], assets:[
        { id:'motion', name:'title.mp4', kind:'video', duration:2, width:1280, height:720, motionSpec:spec },
        { id:'saved', name:'saved.mp4', kind:'video', duration:2, width:1280, height:720, webMotion:spec }
      ], plan:{ ratio:'16:9', clips:Array.from({length:9},()=>({id:'motion',start:0,end:2,speed:1,volume:1})) } };
      window.fetch = async (url, options={}) => {
        if (options.method === 'POST') {
          const op = JSON.parse(options.body).cutPlan?.op;
          if (op === 'library' || op === 'blueprint') calls.push(op);
          return Response.json({library:{packs:[]},blueprints:[]});
        }
        return Response.json(state);
      };
      const root = await editProject({projectId:'example',title:'片段定位',mode:'edit'});
      document.querySelector('main').append(root);
      const el = s => root.querySelector(s);
      const open = async key => {
        const group = el('[data-motion="'+key+'"]');
        const toggled = new Promise(resolve=>group.addEventListener('toggle',resolve,{once:true}));
        group.querySelector('summary').click();
        await toggled;
      };
      el('.vs-left-pane [aria-label="动效"]').click();
      const before = calls.length;
      const label = key => el('[data-motion="'+key+'"] .em-count').textContent;
      const counts = [label('timeline'),label('saved')];
      await open('timeline');
      const rows = root.querySelectorAll('[data-motion="timeline"] .em-item');
      rows[4].querySelector('button').click();
      const position = Number(el('.vs-transport-scrub').value);
      const current = el('[data-motion="timeline"] .is-current .em-tag')?.textContent;
      await open('saved');
      const reusable = root.querySelectorAll('[data-motion="saved"] .vs-asset-card').length;
      await open('library');
      await open('blueprints');
      const pane = el('.vs-left-pane .vs-pane-scroll');
      return {before, counts, rows:rows.length, position, current, reusable, calls, fits:pane.scrollWidth<=pane.clientWidth+1};
    })()`,{awaitPromise:true});
    assert.deepEqual(result, {before:0, counts:['9 段','2 个素材'], rows:9, position:9, current:'第 5 段',
      reusable:2, calls:['library','blueprint'], fits:true});
  } finally { await page.close(); }
});
