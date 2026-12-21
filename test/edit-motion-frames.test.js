import { sequenceDurations } from '../apps/service/edit-motion.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startService } from '../apps/service/server.js';
import { renderWebMotionFrame, findChrome } from '../packages/media/web-motion.js';
import { run, probe, locate } from '../packages/media/tools.js';

const chrome = findChrome();
const ff = locate().ffmpeg && locate().ffprobe;
const skip = !ff ? '需要 FFmpeg 和 ffprobe' : !chrome ? '需要 Chrome 或 Chromium' : false;

async function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-wm-frame-test-')));
  const service = await startService({ home: path.join(dir, 'ws'), port: 0 });
  t.after(async () => { await service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = service.workspace.addHost('codex');
  let id = 0;
  const call = async (name, args) => {
    const response = await fetch(service.url + '/mcp', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })
    });
    const body = await response.json();
    assert.ok(body.result, JSON.stringify(body.error));
    return JSON.parse(body.result.content[0].text);
  };
  const root = path.join(dir, '剪辑项目');
  const { projectId } = await call('manage_project', { action: 'create', mode: 'edit', title: '动效实测', path: root });
  const edit = (revision, spec) => call('compose_episode', { projectId, action: 'edit', episode: 1, revision, cutPlan: { op: 'motion', ...spec } });
  return { edit, root, dir, service, projectId };
}

async function pixel(file, x = 30, y = 30, time = 0) {
  const { stdout } = await run('ffmpeg', ['-nostdin', '-v', 'error', '-ss', String(time), '-i', file,
    '-vf', `format=rgba,crop=1:1:${x}:${y}`, '-frames:v', '1', '-f', 'rawvideo', 'pipe:1']);
  return Array.from(stdout);
}

test('纯剪动效帧无需创建片段，模板保持原有倒计时语义、画幅与预览尺寸', { skip: !ff && '需要 FFmpeg' }, async t => {
  const { edit, root, dir } = await setup(t);
  const spec = { engine: 'builtin', template: 'countdown', action: 'frame', aspectRatio: 'landscape', at: 1, startSeconds: 8 };
  const full = await edit(0, spec);
  assert.equal(full.revision, 0, JSON.stringify(full.error));
  assert.equal(full.motion.frame.time, 1);
  assert.equal(full.motion.frame.width, 1920);
  assert.equal((await probe(full.motion.frame.path)).video.height, 1080);
  assert.equal(path.dirname(full.motion.frame.path), path.join(root, '剪辑', '动效静帧'));
  const hd = await edit(0, { ...spec, resolution: '720p' });
  assert.equal((await probe(hd.motion.frame.path)).video.width, 1280);
  const prev = await edit(0, { ...spec, mode: 'preview', resolution: '1080p' });
  assert.equal((await probe(prev.motion.frame.path)).video.width, 640);
  const state = await edit(0, { op: 'read' });
  assert.equal(state.assets.length, 0);
  assert.equal(state.plan.clips.length, 0);
  assert.equal(state.revision, 0);
  const old = await renderWebMotionFrame({ output: path.join(dir, 'still.png'), spec: { ...spec }, at: 1 });
  assert.equal(old.width, 1280, '非纯剪入口沿用 720p 默认值');
});

test('custom_html 按完整时钟直接取静帧，异步图片、诊断与 alpha 进入 PNG，失败不留半成品', { skip }, async t => {
  const { root, edit, dir } = await setup(t);
  const img = path.join(dir, 'gold.png');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=yellow:s=64x64', '-frames:v', '1', img]);
  const imported = await edit(0, { op: 'import', sources: [img] });
  const spec = {
    template: 'custom_html', action: 'frame', placement: 'overlay', aspectRatio: 'landscape',
    assets: { poster: imported.assets[0].id }, startSeconds: 30, at: 5.625,
    html: `<style>body{margin:0}#wide{width:4000px;height:1px}</style><div id="wide"></div><script>
      window.__obRender = async (t,meta) => {
        if (t!==35.625 || meta.localTime!==5.625 || meta.startSeconds!==30 || performance.now()!==35625)
          throw Error("clock mismatch");
        if (getComputedStyle(document.documentElement).getPropertyValue('--ob-t') !== '35.625') throw Error('css clock');
        console.warn('test diagnostic');
        const im = new Image(); im.src = window.__obAssets.poster; await im.decode(); document.body.appendChild(im);
      };
    </script>`
  };
  const manifest = path.join(root, '剪辑', '时间线.json');
  const before = fs.readFileSync(manifest, 'utf8');
  const result = await edit(1, spec);
  assert.ok(result.motion?.frame?.path, JSON.stringify(result.error));
  const { frame, diagnostics } = result.motion;
  assert.equal(frame.time, 35.625);
  assert.equal(frame.width, 1920);
  assert.equal(frame.transparent, true);
  assert.ok(diagnostics.consoleWarnings.some(m => m.includes('test diagnostic')));
  assert.ok(diagnostics.overflowFrames.some(f => f.overflowX));
  assert.equal(diagnostics.staticWarning, undefined);
  const [r, g, b, a] = await pixel(frame.path);
  assert.ok(r > 220 && g > 220 && b < 20 && a === 255);
  assert.equal((await pixel(frame.path, 100, 100))[3], 0);
  const failed = await edit(1, { ...spec, html: '<script>window.__obRender = () => { throw Error("bad draw") }</script>' });
  assert.match(failed.error.message, /35\.625.*bad draw/);
  assert.deepEqual(fs.readdirSync(path.dirname(frame.path)), [path.basename(frame.path)]);
  assert.equal(fs.readFileSync(manifest, 'utf8'), before);
});

test('分段复用 HTML，视频、帧缓存、回取静帧与透明层共用同一个全局时间', { skip }, async t => {
  const { edit, root } = await setup(t);
  const html = `<style>body{margin:0}</style><div style="width:100vw;height:50vh"></div><script>
    window.__obFrameKey=t=>t<30?'a':t<30.5?'b':'c';
    window.__obRender=(t,m)=>{
      document.querySelector('div').style.background = t<30?'#ff0000':t<30.5?'#00ff00':'#0000ff';
      if (Math.abs(t-m.localTime-m.startSeconds)>1e-6) throw Error('clock mismatch');
    };
  </script>`;
  const add = await edit(0, { template: 'custom_html', action: 'add', html, duration: 1, fps: 12,
    checkSheet: false, aspectRatio: 'landscape', startSeconds: 29 });
  assert.equal(add.motion?.width, 1920, JSON.stringify(add.error));
  assert.equal(add.motion.checkSheet, undefined);
  const id = add.motion.assetId;
  const video = aid => path.join(root, '剪辑', '素材', aid + '.mp4');
  assert.equal((await probe(video(id))).video.height, 1080);
  assert.ok((await pixel(video(id)))[0] > 220);
  const next = await edit(1, { action: 'add', basedOnAssetId: id, startSeconds: 30, resolution: '720p' });
  assert.equal(next.revision, 2, JSON.stringify(next.error));
  const clip = video(next.motion.assetId);
  assert.equal((await probe(clip)).video.width, 1280);
  assert.ok((await pixel(clip, 30, 30, 0.05))[1] > 220);
  assert.ok((await pixel(clip, 30, 30, 0.8))[2] > 220);
  const frame = await edit(2, { action: 'frame', clip: 2, at: .75 });
  assert.equal(frame.motion.frame.time, 30.75);
  assert.ok((await pixel(frame.motion.frame.path))[2] > 220);
  const overlay = await edit(2, { action: 'add', placement: 'overlay', basedOnAssetId: next.motion.assetId,
    resolution: '1080p', start: 0.5, startSeconds: 30.5, checkSheet: false });
  assert.equal(overlay.revision, 3, JSON.stringify(overlay.error));
  assert.equal(overlay.motion.overlay.start, .5);
  const mov = path.join(root, overlay.motion.overlay.file);
  assert.equal((await probe(mov)).video.height, 1080);
  assert.ok((await pixel(mov))[2] > 220);
  assert.equal((await pixel(mov, 30, 800))[3], 0);
  const manifest = fs.readFileSync(path.join(root, '剪辑', '时间线.json'), 'utf8');
  assert.equal(manifest.split('window.__obFrameKey').length - 1, 1);
});

test('静帧拒绝越界路径、缺失素材、异常时间和未支持的清晰度', async t => {
  const { edit, root, dir } = await setup(t);
  const spec = { action: 'frame', template: 'custom_html', html: '<p>test</p>' };
  for (const patch of [{ at: -1 }, { startSeconds: -1 }, { resolution: '4k' }, { assets: { a: '../x' } }, { basedOnAssetId: '../x' }]) {
    assert.ok((await edit(0, { ...spec, ...patch })).error);
  }
  const outside = path.join(dir, 'external');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(root, '剪辑', '动效静帧'), 'junction');
  assert.equal((await edit(0, spec)).error.code, 'CONFLICT');
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('连续动效按剪辑点分段并共用整片时钟，中途出错不保留前半条时间线', {skip}, async t=>{
  const {edit}=await setup(t);
  const spec={action:'sequence',template:'custom_html',aspectRatio:'landscape',mode:'preview',duration:2,cuts:[1],
    html:'<script>window.__obRender=t=>{document.body.style.background=t<1?"red":"green"}</script>'};
  assert.deepEqual(sequenceDurations({...spec,duration:40,cuts:[]}),[{startSeconds:0,duration:20},{startSeconds:20,duration:20}]);
  assert.throws(()=>sequenceDurations({...spec,cuts:[.5]}));
  const run=async (html,revision=0)=>{
    let r=await edit(revision,{...spec,html});
    assert.ok(r.job,r.error?.message);
    for(let i=0;i<6&&r.job.state==='running';i++)r=await edit(revision,{op:'read',jobId:r.job.id,waitMs:5000});
    return r;
  };
  const bad=await run('<script>window.__obRender=t=>{if(t>=1)throw Error("second segment")}</script>');
  assert.equal(bad.job.state,'failed');
  assert.equal(bad.revision,0);
  assert.equal(bad.assetCount,0);
  const ok=await run(spec.html);
  assert.equal(ok.job.state,'done',ok.job.error);
  assert.equal(ok.revision,1);
  assert.equal(ok.clipCount,2);
  assert.equal(ok.assetCount,2);
  const other=await run(spec.html.replace('green','blue'),1);
  assert.equal(other.job.state,'done',other.job.error);
  const cover=await edit(2,{action:'frame',clip:4,at:.5});
  assert.ok((await pixel(cover.motion.frame.path))[2]>220,'同一片头的另一版应使用自己的动效源码');
  assert.equal((await edit(2,{op:'undo'})).clipCount,2);
  assert.equal((await edit(3,{op:'undo'})).clipCount,0);
});

test('时间线透明动效图集按本地时间取帧，校验版本、访问权限和文件边界',{skip},async t=>{
  const {edit,root,service,projectId}=await setup(t);
  const item=await edit(0,{action:'add',template:'custom_html',placement:'overlay',mode:'preview',
    aspectRatio:'landscape',fps:12,start:4,end:5.5,checkSheet:false,
    html:'<div id="patch" style="position:absolute;inset:0"></div><script>window.__obRender=t=>{document.querySelector("#patch").style.background=t<.4?"red":t>=1?"blue":"transparent"}</script>'});
  assert.ok(item.motion?.overlay,item.error?.message);
  const {file,id}=item.motion.overlay;
  const endpoint=service.url+'/api/projects/'+projectId+'/edit/'+id+'/motion.png?';
  const cookie=(await fetch(service.mintTicket().url,{redirect:'manual'})).headers.get('set-cookie').split(';')[0];
  const get=(block,revision=1)=>fetch(endpoint+'revision='+revision+'&block='+block,{headers:{cookie}});
  assert.notEqual((await fetch(endpoint+'revision=1&block=0')).status,200);
  assert.notEqual((await get(0,0)).status,200);
  for(const bad of [-1,0.5,2,999])assert.notEqual((await get(bad)).status,200);
  const read=async block=>{
    const r=await get(block);
    assert.equal(r.status,200);
    assert.equal(r.headers.get('content-type'),'image/png');
    const tmp=path.join(root,'frame'+block+'.png');
    fs.writeFileSync(tmp,Buffer.from(await r.arrayBuffer()));
    return tmp;
  };
  const a=await read(0),b=await read(1);
  const w=(await probe(a)).video.width/4,h=(await probe(a)).video.height/3;
  assert.ok((await pixel(a))[0]>235);
  assert.equal((await pixel(a,w+30,h+30))[3],0);
  assert.ok((await pixel(b))[2]>235);
  assert.equal((await pixel(b,w*3+30,h*2+30))[3],0);
  const target=path.join(root,file);
  fs.renameSync(target,target+'.moved');
  assert.notEqual((await get(0)).status,200);
  assert.equal((await edit(1,{op:'read'})).revision,1);
});

test('MCP motion preflight repairs only the render, keeps revision, stores original and separates safe-area sheet caches', { skip }, async t => {
  const { edit, root } = await setup(t);
  const html = '<style>body{margin:0;background:#222}p{margin:0;position:absolute;left:1px;top:160px;font:10px sans-serif;color:white}</style><p>末班列车</p>';
  const spec = { template:'custom_html', html, duration:1, fps:12, resolution:'720p', checkSheet:false };
  const check = await edit(0,{...spec, action:'preflight'});
  assert.equal(check.revision,0,JSON.stringify(check.error));
  assert.equal(check.motion.diagnostics.sampleCount,4);
  assert.deepEqual(check.motion.diagnostics.appliedFixes.map(f=>f.code),['M01','M06']);
  assert.equal((await probe(check.motion.mobilePreview)).video.width,1080);
  const original = await edit(0,{...spec, action:'preflight', autoFix:'off', mobilePreview:false});
  assert.equal(original.motion.mobilePreview,undefined);
  assert.deepEqual(original.motion.diagnostics.appliedFixes,[]);
  assert.ok(original.motion.diagnostics.craftWarnings.some(w=>w.code==='M01'));
  const added = await edit(0,{...spec, action:'add'});
  const state = JSON.parse(fs.readFileSync(path.join(root,'剪辑','时间线.json'),'utf8'));
  const stored = state.assets.find(a=>a.id===added.motion.assetId).motionSpec;
  assert.equal(stored.html,html);
  assert.deepEqual(stored.autoFixSnapshot,added.motion.diagnostics.appliedFixes);
  const sheet = async options => (await edit(1,{op:'contact_sheet',id:added.motion.assetId,mode:'mobile_readability',...options})).contactSheet;
  const boxed = await sheet({});
  assert.equal(boxed.tileWidth,360);
  assert.equal(boxed.tileHeight,640);
  assert.equal(boxed.columns,3);
  assert.ok((await sheet({})).cached);
  const clean = await sheet({showSafeArea:false});
  assert.notEqual(clean.path,boxed.path);
  assert.notDeepEqual(fs.readFileSync(clean.path),fs.readFileSync(boxed.path));
  const changed = await edit(1,{action:'update',clip:1,autoFix:'off',checkSheet:false});
  assert.deepEqual(changed.motion.diagnostics.appliedFixes,[]);
});

test('frame repairs M00, rolls back new text collisions and ignores hidden or decorative text', { skip }, async t => {
  const { edit } = await setup(t);
  const frame = async html => (await edit(0,{action:'frame',at:.5,template:'custom_html',resolution:'1080p',html})).motion.diagnostics;
  const overflow = await frame('<div style="position:absolute;left:160px;top:220px;width:220px;white-space:nowrap;font-size:60px">可读的完整标题</div>');
  assert.ok(overflow.appliedFixes.some(f=>f.code==='M00'),JSON.stringify(overflow));
  const collision = await frame(`<style>div{position:absolute;left:220px;top:450px;font:10px monospace}</style>
    <div>XXXX</div><div style="left:252px;font-size:32px">标题</div>
    <div data-ob-ignore-craft>装饰</div><section style="opacity:0"><div>隐藏</div></section>`);
  assert.deepEqual(collision.appliedFixes,[]);
  assert.deepEqual(collision.craftWarnings.map(w=>w.code),['M01']);
});

test('4fps Chrome scan distinguishes fades, true gaps, static text and short cues without encoding', { skip }, async t => {
  const { edit } = await setup(t);
  const html = `<style>body{background:black}div{position:absolute;left:20%;top:30%;font:30px sans-serif;color:white}</style>
    <div id="label">车站</div><script>
      window.__obRender = t => {
        const label = document.getElementById('label');
        label.style.visibility = t < .25 || (t >= .75 && t < 1.25) ? 'hidden' : 'visible';
        label.textContent = t < 4.5 ? '车站' : '下一班列车即将驶离本站';
      };
    </script>`;
  const inspect = async placement => (await edit(0, { action:'preflight', template:'custom_html', html,
    duration:4.75, placement, mobilePreview:false, resolution:'720p' })).motion.diagnostics.craftWarnings;
  const warnings = await inspect('clip');
  assert.deepEqual(warnings.map(w=>w.code).sort(), ['M02','M03','M04','M05']);
  assert.equal(warnings.find(w=>w.code==='M05').start,.75);
  assert.deepEqual((await inspect('overlay')).map(w=>w.code), ['M02']);
});
