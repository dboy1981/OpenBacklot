// 第二阶段验收（插件设计“可操作的制作界面”）：
// 宿主选第三镜、让网页并排打开两版视频并定位时间码，页面确认后才算成功；用户在网页采纳，宿主读回的版本与窗口选中的一致；
// 重启后批注仍绑定原片；第 3 镜“仅本次使用”另一个模型出两版首帧，第 4 镜仍用默认；中断重试同一结果只登记一次；
// 结果未知锁定该镜；每镜自主出片 3 次；重排镜号后素材仍跟着原镜头；外部编辑文件登记后直接采纳。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startService } from '../apps/service/server.js';
import { writingGuide } from '../packages/production/guides.js';

const PNG_A = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PNG_B = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const mp4 = tag => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(12), Buffer.from('mdat-' + tag.repeat(200))]);

async function boot(home) {
  const svc = await startService({ home, port: 0, pollMs: 50 });
  let rpc = 0;
  const host = token => async (name, args) => {
    const res = await fetch(svc.url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }) });
    const body = await res.json();
    if (body.error) return { error: { code: 'RPC', message: body.error.message } };
    return body.result.isError ? { error: body.result.structuredContent.error } : body.result.structuredContent;
  };
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const web = async (route, body) => {
    const r = await fetch(svc.url + '/api' + route, { method: body ? 'POST' : 'GET',
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  // A workbench page: listens for commands and confirms what it shows.
  const page = (projectId, pageId) => {
    const ac = new AbortController();
    const seen = [];
    const ready = fetch(`${svc.url}/api/projects/${projectId}/events?page=${pageId}`, { headers: { cookie, accept: 'text/event-stream' }, signal: ac.signal })
      .then(async res => {
        const reader = res.body.getReader();
        let buf = '';
        (async () => {
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) return;
              buf += Buffer.from(value).toString('utf8');
              let at;
              while ((at = buf.indexOf('\n\n')) >= 0) {
                const block = buf.slice(0, at); buf = buf.slice(at + 2);
                if (!block.startsWith('event: command')) continue;
                const command = JSON.parse(block.split('\n').find(l => l.startsWith('data: ')).slice(6));
                seen.push(command);
                await web('/ui/ack', { commandId: command.id, pageId, ok: true, showing: { action: command.action, shot: command.shot, a: command.a, b: command.b, at: command.at } });
              }
            }
          } catch {}
        })();
      });
    return { ready, seen, close: () => ac.abort() };
  };
  return { svc, host, web, page };
}

test('可操作的制作界面：生成记录、交回媒体、两版对照、采纳读回、批注、仅本次使用、去重', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbacklot-phase2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  let { svc, host, web, page } = await boot(home);
  const services = [svc];
  t.after(async () => { for (const s of services) await s.close().catch(() => {}); });
  const agent = host(svc.workspace.addHost('codex'));

  // 准备：设定库、剧本、四镜分镜都已采纳
  const { projectId } = (await web('/projects/create', { path: path.join(dir, '破狼'), title: '破狼' })).data;
  const P = `/projects/${projectId}`;
  await web('/shot-options', { projectId, name: 'firstFrame', enabled: true });
  const approve = async id => assert.equal((await web(`${P}/revisions/${id}/approve`, { operationId: 'ok-' + id })).status, 200);
  for (const [tool, kind, extra] of [['save_content', 'outline', { kind: 'outline' }], ['save_content', 'assets', { kind: 'assets' }], ['save_content', 'episode', { kind: 'episode', episode: 1 }]]) {
    const ex = writingGuide(kind).example;
    const r = await agent(tool, { projectId, ...extra, ...(kind === 'episode' ? { text: ex.script } : { value: ex }), expectedBase: null, operationId: kind });
    assert.ok(r.id, JSON.stringify(r.error));
    await approve(r.id);
  }
  const sb = writingGuide('storyboard').example;
  const four = { shots: [1, 2, 3, 4].map(n => ({ ...sb.shots[0], seq: n, action: `第 ${n} 镜动作` })) };
  const board = await agent('save_content', { kind: 'storyboard',  projectId, episode: 1, value: four, expectedBase: null, operationId: 'sb' });
  await approve(board.id);
  const shots = (await agent('get_content', { kind: 'storyboard',  projectId, episode: 1 })).accepted.value.shots;
  assert.equal(new Set(shots.map(s => s.id)).size, 4, '每镜有稳定编号');
  const third = shots[2].id, fourth = shots[3].id;

  // Confirming an old card or reserving directly must respect the same cast prerequisite.
  const target = {projectId,episode:1,shot:third};
  for (const use of ['first_frame','video']) {
    const prep = await agent('prepare_generation',{...target,use});
    assert.equal(prep.error.details.preparation.asset,shots[2].characters[0]);
    const order = await agent('record_generation',{...target,use,action:'reserve',operationId:'premature-'+use});
    assert.equal(order.error.code,'NOT_FOUND');
  }
  assert.equal((await agent('complete_task',{...target,use:'first_frame',action:'confirm_image'})).error.code,'NOT_FOUND');
  for (const asset of new Set(shots.flatMap(s=>s.characters))) {
    const candidate = await agent('attach_media',{projectId,asset,use:'portrait',base64:PNG_A});
    assert.equal(candidate.media.state,'candidate');
    assert.equal((await agent('get_media', { scope: 'shot', ...(target) })).missingReferences.some(ref=>ref.name===asset),shots[2].characters.includes(asset));
    assert.equal((await web(P+'/media/'+candidate.media.id+'/decide',{verdict:'approve',operationId:'adopt-'+candidate.media.id})).status,200);
  }
  assert.deepEqual((await agent('get_media', { scope: 'shot', ...(target) })).missingReferences,[]);
  // 严格本地：未授权时停在“等工具配置”，不预留
  const blocked = await agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: third, use: 'video', operationId: 'r0' });
  assert.equal(blocked.error.code, 'PRIVACY_BLOCKED');
  for (const [capability, provider] of [['image', 'mcp:mivo-tool'], ['video', 'mcp:mivo-tool'], ['image', 'mcp:other-image']]) {
    assert.equal((await web(`${P}/grants`, { capability, provider })).status, 200);
  }

  // 第 3 镜：仅本次使用另一个出图工具，生成两版首帧
  const override = { method: 'agent-mcp', server: 'other-image' };
  const prep = await agent('prepare_generation', { projectId, episode: 1, shot: 3, use: 'first_frame', override });
  assert.equal(prep.onlyThisTime, true);
  assert.equal(prep.route.route.server, 'other-image');
  assert.ok(prep.request.prompt.length > 20, '首帧提示词');
  const frames = [];
  for (const [i, png] of [[1, PNG_A], [2, PNG_B]]) {
    const g = (await agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: third, use: 'first_frame', override, operationId: 'f-r' + i })).generation;
    assert.equal(g.once, true);
    assert.equal(g.route.server, 'other-image');
    await agent('record_generation', { projectId, action: 'submitted', generationId: g.id, jobId: 'img-' + i, reportedModel: 'other-v1', operationId: 'f-s' + i });
    const a = await agent('attach_media', { projectId, generationId: g.id, base64: png, operationId: 'f-a' + i });
    assert.equal(a.media.state, 'candidate', JSON.stringify(a.error));
    frames.push(a.media);
  }
  assert.match(frames[1].file, /镜头\/.+\/首帧\/frame-002\.png$/);
  // 第 4 镜仍用默认（回退 mivo-tool）
  const prep4 = await agent('prepare_generation', { projectId, episode: 1, shot: fourth, use: 'first_frame' });
  assert.equal(prep4.onlyThisTime, false);
  assert.equal(prep4.route.route.server, 'mivo-tool');
  assert.equal(prep4.route.source, 'fallback');

  // 出片：中断后重试，同一结果只登记一次
  const v1 = (await agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: third, use: 'video', operationId: 'v-r1' })).generation;
  assert.equal(v1.inputs.fingerprint.length, 16, '记录分镜指纹');
  assert.deepEqual(v1.inputs.firstFrame, undefined, '首帧还没采纳时不带');
  await agent('record_generation', { projectId, action: 'submitted', generationId: v1.id, jobId: 'job-1', operationId: 'v-s1' });
  const takeA = mp4('A');
  const tmpA = path.join(os.tmpdir(), `ob-take-a-${process.pid}.mp4`);
  fs.writeFileSync(tmpA, takeA);
  t.after(() => fs.rmSync(tmpA, { force: true }));
  const tokenReceipt = {source:'media', receiptId:'job-1', totalTokens:50};
  const att1 = await agent('attach_media', { projectId, generationId: v1.id, path: tmpA, tokenReceipt, operationId: 'v-a1' });
  assert.equal(att1.duplicate, false, JSON.stringify(att1.error));
  assert.equal(att1.resultCard, undefined);
  const sent = await agent('complete_task', { projectId, action: 'submit_for_review', type: 'media', versionId: att1.media.id });
  assert.equal(sent.resultCard.versionId, att1.media.id);
  assert.equal(sent.resultCard.file.kind, 'video');
  assert.equal(sent.resultCard.state, 'candidate');
  const afterSubmit = await agent('get_media', { scope: 'shot', projectId,episode:1,shot:third});
  assert.equal(afterSubmit.uses.video.versions.find(v=>v.id===att1.media.id).submitted,true);
  assert.ok(sent.resultCard.workbench.url.includes('?ticket='));
  const att1again = await agent('attach_media', { projectId, generationId: v1.id, path: tmpA, tokenReceipt, operationId: 'v-a1' });
  assert.equal(att1again.media.id, att1.media.id, '同一操作编号重试返回同一版本');
  const usageArgs = {projectId, generationId:v1.id, action:'usage'};
  const late = await agent('record_generation', {...usageArgs, tokenReceipt, operationId:'usage-repeat'});
  assert.deepEqual(late.generation.tokenUsage, {agent:null,media:50});
  const agentReceipt = {source:'agent', receiptId:'review-call', totalTokens:0};
  const postUsage = (receipt, op) => web(P + '/generations/' + v1.id + '/usage', {tokenReceipt:receipt, operationId:op});
  assert.deepEqual((await postUsage(agentReceipt, 'zero')).data.generation.tokenUsage, {agent:0,media:50});
  assert.equal((await postUsage({...agentReceipt, totalTokens:99}, 'conflict')).status,409);
  assert.equal((await postUsage({...tokenReceipt, receiptId:'another-job'}, 'wrong-job')).status,409);
  assert.equal((await postUsage({...agentReceipt, totalTokens:-1}, 'negative')).status,400);
  const promptReceipt = {source:'agent', receiptId:'prompt-call', totalTokens:70};
  for (const op of ['prompt','prompt','prompt-again']) {
    assert.deepEqual((await postUsage(promptReceipt, op)).data.generation.tokenUsage, {agent:70,media:50});
  }
  const att1other = await agent('attach_media', { projectId, episode: 1, shot: third, use: 'video', base64: takeA.toString('base64'), operationId: 'v-a1-b' });
  assert.equal(att1other.duplicate, true, '同一内容换编号也只登记一次');
  // 不在允许目录的文件被拒
  const outside = await agent('attach_media', { projectId, episode: 1, shot: third, use: 'video', path: '/etc/hosts', operationId: 'v-x' });
  assert.equal(outside.error.code, 'FORBIDDEN');

  // 结果未知：锁定该镜，核对后再继续
  const v2 = (await agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: third, use: 'video', operationId: 'v-r2' })).generation;
  await agent('record_generation', { projectId, action: 'submitted', generationId: v2.id, jobId: 'job-2', operationId: 'v-s2' });
  await agent('record_generation', { projectId, action: 'unknown', generationId: v2.id, reason: '查询超时', operationId: 'v-u2' });
  const locked = await agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: third, use: 'video', operationId: 'v-r3' });
  assert.equal(locked.error.code, 'RESULT_UNKNOWN');
  const media0 = await agent('get_media', { scope: 'shot',  projectId, episode: 1, shot: 3 });
  assert.equal(media0.uses.video.waiting.reason, 'provider_unknown');
  const att2 = await agent('attach_media', { projectId, generationId: v2.id, base64: mp4('B').toString('base64'), operationId: 'v-a2' });
  assert.equal(att2.media.number, 2);
  // 每镜自主 3 次：第 3 次可以，第 4 次需要用户追加
  const v3 = await agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: third, use: 'video', operationId: 'v-r3b' });
  assert.equal(v3.budget.remaining, 0);
  await agent('record_generation', { projectId, action: 'failed', generationId: v3.generation.id, reason: '服务繁忙，请稍后重试', operationId: 'v-f3' });
  const v4 = await agent('record_generation', { projectId, action: 'reserve', episode: 1, shot: third, use: 'video', operationId: 'v-r4' });
  assert.equal(v4.error.code, 'AUTONOMY_EXHAUSTED');
  assert.equal((await agent('get_media', { scope: 'shot',  projectId, episode: 1, shot: 3 })).uses.video.generations.find(g => g.id === v3.generation.id).retryable, true);
  assert.equal((await web(`${P}/media/grant`, { episode: 1, shot: third, extra: 1, note: '再试一次' })).data.budget.remaining, 1);

  // 两版对照：没有页面时说明要先打开
  const none = await agent('open_workbench', { action: 'compare',  projectId, episode: 1, shot: third, use: 'video', a: att1.media.id, b: att2.media.id, at: 2.5 });
  assert.equal(none.delivered, false);
  const tab = page(projectId, 'page-test-0001');
  await tab.ready;
  await new Promise(r => setTimeout(r, 100));
  const shown = await agent('open_workbench', { action: 'compare',  projectId, episode: 1, shot: third, use: 'video', a: att1.media.id, b: att2.media.id, at: 2.5 });
  assert.equal(shown.delivered, true, JSON.stringify(shown));
  assert.deepEqual([shown.showing.a, shown.showing.b, shown.showing.at], [att1.media.id, att2.media.id, 2.5]);
  tab.close();

  // 批注绑定原片；用户在网页采纳 B；宿主读回一致
  const note = await web(`${P}/media/${att1.media.id}/notes`, { start: 1, end: 2.2, text: '手部穿帮' });
  assert.equal(note.status, 200, JSON.stringify(note.data));
  const decided = await web(`${P}/media/${att2.media.id}/decide`, { verdict: 'approve', operationId: 'pick-b' });
  assert.equal(decided.data.media.state, 'accepted');
  assert.equal((await agent('attach_media', { projectId, episode: 1, shot: third, use: 'video', base64: mp4('C').toString('base64'), operationId: 'host-c' })).media.state, 'candidate', '宿主交回只是候选');
  const after = await agent('get_media', { scope: 'shot',  projectId, episode: 1, shot: third });
  assert.equal(after.uses.video.accepted, shown.showing.b, '回执版本与窗口选中版本一致');
  assert.equal(after.uses.video.versions.find(v => v.id === att2.media.id).current, true);

  // 媒体文件可按区间读取（拖动播放）
  const ranged = await fetch(`${svc.url}/api${P}/media/${att2.media.id}/file`, { headers: { cookie: (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0], range: 'bytes=0-9' } });
  assert.equal(ranged.status, 206);
  assert.equal((await ranged.arrayBuffer()).byteLength, 10);

  // 外部编辑：放进镜头文件夹的新文件是用户自己的，登记后直接采纳，只登记一次
  const ext = path.join(dir, '破狼', after.folder, '外部编辑');
  fs.mkdirSync(ext, { recursive: true });
  fs.writeFileSync(path.join(ext, '调色.png'), Buffer.from(PNG_B, 'base64'));
  fs.writeFileSync(path.join(ext, '新配音.wav'), Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(40)]));
  const scan = (await web(`/projects/${projectId}/media/external`, { episode: 1, shot: third })).data;
  assert.equal(scan.added.length, 1, '与已有首帧相同的图片不重复登记，只新增配音');
  assert.equal(scan.added[0].slot.endsWith('/voice'), true);
  assert.equal(scan.added[0].state, 'accepted', '用户自己放进去的文件直接采纳');
  assert.equal((await web(`/projects/${projectId}/media/external`, { episode: 1 })).data.added.length, 0);

  // 重排镜号：素材跟着镜头走
  const reordered = await agent('edit_storyboard', { action: 'reorder',  projectId, episode: 1, order: [1, 2, 4, 3], expectedBase: board.id, operationId: 'reorder' });
  await approve(reordered.id);
  const moved = await agent('get_media', { scope: 'shot',  projectId, episode: 1, shot: third });
  assert.equal(moved.seq, 4);
  assert.equal(moved.uses.video.accepted, att2.media.id);
  assert.equal(moved.uses.first_frame.versions.length, 2);

  // 改了这一镜的分镜：已出的视频标为基于旧分镜
  const changed = await agent('edit_storyboard', { action: 'patch',  projectId, episode: 1, seq: 4, patch: { action: '改过的动作' }, expectedBase: reordered.id, operationId: 'chg' });
  await approve(changed.id);
  assert.equal((await agent('get_media', { scope: 'shot',  projectId, episode: 1, shot: third })).uses.video.versions.find(v => v.id === att2.media.id).current, false);

  // 重启后：批注仍绑定原片，采纳不变
  await svc.close();
  ({ svc, host, web } = await boot(home));
  services.push(svc);
  const agent2 = host(svc.workspace.addHost('codex-2'));
  const notes = (await web(`/projects/${projectId}/media/${att1.media.id}/notes`)).data;
  assert.equal(notes.notes.length, 1);
  assert.equal(notes.notes[0].media, att1.media.id);
  assert.equal(notes.notes[0].start, 1);
  assert.equal((await agent2('get_media', { scope: 'shot',  projectId, episode: 1, shot: third })).uses.video.accepted, att2.media.id);
  assert.equal((await web(`/projects/${projectId}/media/${att2.media.id}/notes`)).data.notes.length, 0, '批注不漂到别的版本');
});

test('白模按镜头挂载，静帧进入图像编辑，预演片替代首帧和尾帧；重放和换镜不串用', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'openbacklot-previz-'));
  const {svc,host,web} = await boot(path.join(dir,'home'));
  t.after(async () => { await svc.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  const agent = host(svc.workspace.addHost('cindy'));
  const {projectId} = (await web('/projects/create',{path:path.join(dir,'作品')})).data;
  const call = (name,args) => agent(name,{projectId,...args});
  const shot = {...writingGuide('storyboard').example.shots[0],characters:[],scene_view:'',duration:6};
  const board = await call('save_content', { kind: 'storyboard', episode:1,value:{shots:[{...shot,seq:1},{...shot,seq:2,first_frame_source:'previous_tail'}]},expectedBase:null,operationId:'board'});
  await web('/projects/'+projectId+'/revisions/'+board.id+'/approve',{operationId:'adopt'});
  const target = {episode:1,shot:2};
  const view = () => call('get_media', { scope: 'shot', ...(target) });
  const prep = use => call('prepare_generation',{...target,use});
  const attach = args => call('attach_media',{...target,...args});
  const still = {...target,use:'previz_still',expectedPreviz:null,legend:'蓝衣角色抱钟，金色石条表示门槛。',operationId:'bind-still',base64:PNG_A};
  const kit = await call('get_media', { scope: 'shot', ...target,includePrevizKit:true});
  assert.match(kit.previz.kit.builderSource,/import bpy/);
  const option = (name, enabled) => web('/shot-options', {projectId, name, enabled});
  assert.deepEqual(kit.shotOptions, {firstFrame:false, previzStill:false});
  assert.equal(kit.guidance.args.use, 'video');
  assert.equal((await prep('first_frame')).error.code,'CONFLICT');
  assert.equal((await attach(still)).error.code,'CONFLICT');
  assert.equal((await call('record_generation',{...target,use:'first_frame',action:'reserve',operationId:'disabled'})).error.code,'CONFLICT');
  await option('previzStill', true);
  assert.equal((await prep('first_frame')).error.code,'CONFLICT');
  const bound = await attach(still);
  await option('firstFrame', true);
  await option('previzStill', false);
  assert.equal((await prep('first_frame')).request.references.some(ref => ref.role === 'previz_still'),false);
  assert.equal((await view()).previz.still.mediaId,bound.previz.mediaId);
  await option('previzStill', true);
  assert.ok(bound.previz?.mediaId,JSON.stringify(bound.error));
  const id = bound.previz.mediaId;
  assert.equal((await attach(still)).previz.mediaId,id);
  assert.equal((await prep('first_frame')).request.references.at(-1).mediaId,id);
  assert.match((await prep('first_frame')).request.prompt,/白模/);
  assert.equal((await view()).uses.first_frame.versions.length,0);
  assert.equal((await call('get_media', { scope: 'shot', episode:1,shot:1})).previz.still,null);
  assert.equal((await attach({...still,detach:true,operationId:'wrong'})).error.code,'CONFLICT');
  await attach({use:'previz_still',detach:true,expectedPreviz:id,operationId:'remove'});
  await attach(still);
  assert.equal((await view()).previz.still,null,'重放已成功请求不恢复已取下的白模');
  assert.equal((await prep('video')).request.previousTail.missing,true);
  const video = {...still,use:'previz_video',base64:PNG_A,operationId:'clip'};
  assert.equal((await attach(video)).error.code,'INVALID');
  const {locate} = await import('../packages/media/tools.js');
  const { ffmpeg, ffprobe } = locate();
  if (!ffmpeg || !ffprobe) return;
  video.base64 = execFileSync(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=480x864:r=24:d=6',
    '-c:v', 'libx264', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'
  ]).toString('base64');
  const clip = await attach(video);
  assert.ok(clip.previz?.mediaId,JSON.stringify(clip.error));
  const request = (await prep('video')).request;
  assert.equal(request.referenceVideo.mediaId,clip.previz.mediaId);
  assert.equal(request.firstFrame,null);
  assert.equal(request.previousTail,null);
  const skip = await call('prepare_generation',{...target,use:'video',usePrevizVideo:false});
  assert.equal(skip.request.referenceVideo, undefined);
  assert.equal(skip.request.previousTail.missing,true);
  assert.equal(skip.previzDecision.mode,'on_demand');
  const changed = await call('save_content', { kind: 'storyboard', episode:1,value:{shots:[{...shot,seq:1},{...kit.shot,duration:12}]},expectedBase:board.id,operationId:'board-2'});
  await web('/projects/'+projectId+'/revisions/'+changed.id+'/approve',{operationId:'adopt-2'});
  assert.equal((await view()).previz.video.current,false);
  assert.equal((await prep('video')).request.referenceVideo,undefined);
  assert.equal((await call('prepare_generation',{...target,use:'video',usePrevizVideo:true})).error.code,'CONFLICT');
  assert.equal((await attach({...video,operationId:'wrong-duration',expectedPreviz:clip.previz.mediaId})).error.code,'INVALID');
});
