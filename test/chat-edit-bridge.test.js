import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const root = new URL('../plugins/cindy/', import.meta.url);
const entry = new URL('node/worker.cjs', root);
const worker = readFileSync(entry, 'utf8');
const main = readFileSync(new URL('main.js', root), 'utf8');

// Exercise the real main.js and worker.cjs transports together. Substitute only
// the service responses and host dispatch, without opening the user's workspace.
function fixture() {
  const responses = [], requests = [], sent = [], handlers = [];
  const initial = { projectId: 'work', episode: 2, sessionId: 'draft', revision: 1, state: 'draft',
    changes: [{ id: 'c1', label: '第三镜', reason: '仅卡片可见' }], warnings: [] };
  const current = structuredClone(initial);
  const next = {};
  const scope = {
    __dirname: new URL('.', entry).pathname, require: createRequire(entry), Buffer, AbortSignal,
    process: { stdout: { write(line) { responses.push(JSON.parse(line)); } } },
    async fetch(url, opts) {
      const body = JSON.parse(opts.body);
      assert.equal(opts.headers.authorization, 'Bearer fake-token');
      if (url === 'http://fixture/mcp') {
        const args = body.params.arguments;
        if (args.action === 'chat_edit') assert.equal(body.params.name, 'compose_episode');
        const data = args.action === 'chat_edit' ? { editCard: current } : { mode: 'preview' };
        return Response.json({ result: { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] } });
      }
      assert.equal(url, 'http://fixture/api/projects/work/chat-edit');
      requests.push(body);
      if (body.editAction !== 'refresh' && body.revision !== current.revision)
        return Response.json({ error: { code: 'CONFLICT', message: '请刷新剪辑卡' } }, { status: 409 });
      if (['select','revise','apply','undo','redo'].includes(body.editAction)) current.revision++;
      const segments = { inlineUrl: 'data:video/mp4;base64,MA==', inlineStart: 10, inlineEnd: 20, inlineTotal: 42 };
      return Response.json({ editCard: current, ...(body.editAction === 'play' && segments), ...next });
    }
  };
  // Skip stdio listener registration and background startup.
  runInNewContext(worker.slice(0, worker.indexOf("process.on('SIGTERM'")) +
    "\nlink = { url:'http://fixture', token:'fake-token' }; reported=true; globalThis.call = handle;", scope);
  let id = 0;
  const node = async ({params}) => {
    await scope.call({ id: ++id, method: 'tools/call', params });
    return { ok: true, result: responses.at(-1).result };
  };
  runInNewContext(main, {
    BroadcastChannel: class {},
    cindy: { node: { request: node }, onHostMessage(fn) { handlers.push(fn); }, async send(msg) { sent.push(msg); } }
  });
  const call = async (tool, args) => {
    await handlers[0]({ type: 'tool-call', callId: 'call-' + id, tool, args: { projectId: 'work', ...args } });
    return structuredClone(sent.at(-1));
  };
  const show = args => call('complete_task', { action: 'chat_edit', episode: 2, ...args });
  const click = (ref, editAction, args) => call('open_workbench', {
    cardAction: 'chat_edit', cardKey: ref.cardKey, revision: (ref.editCard || ref.cardPayload.editCard).revision,
    editAction, ...args
  });
  return { show, click, call, initial, requests, current, next, responses };
}

test('聊天剪辑卡只向模型返回建议摘要，可在手机切换片段和刷新，普通合成不弹卡', async () => {
  const { show, click, call, initial, requests, current, responses } = fixture();
  const first = await show();
  const { _meta: meta, content } = first.result;
  assert.deepEqual(meta.cardPayload.editCard, initial);
  assert.ok(meta.cardKey);
  const receipt = JSON.parse(content[0].text);
  assert.equal(receipt.sessionId, 'draft');
  assert.deepEqual(receipt.summary, ['第三镜']);
  assert.ok(!JSON.stringify(content).includes(meta.cardKey));
  assert.ok(!JSON.stringify(content).includes('仅卡片可见'));
  const changed = (await click(meta, 'select', { selected: ['c1'], action: 'save_cut_plan', cutPlan: { any: true } })).result._meta;
  assert.equal(changed.editCard.revision, 2);
  assert.notEqual(changed.cardKey, meta.cardKey);
  assert.deepEqual(requests[0], { episode: 2, sessionId: 'draft', revision: 1, editAction: 'select', selected: ['c1'] });
  assert.equal((await click(meta, 'apply')).ok, false);
  const refreshed = (await click(meta, 'refresh')).result._meta;
  assert.equal(refreshed.cardKey, changed.cardKey);
  const played = (await click(refreshed, 'play', { side: 'before', at: 10.1 })).result;
  assert.equal(requests.at(-1).at, 10.1);
  assert.equal(requests.at(-1).side, 'before');
  assert.equal(played._meta.inlineStart, 10);
  assert.equal(played._meta.inlineEnd, 20);
  assert.equal(played._meta.inlineTotal, 42);
  assert.match(played._meta.inlineUrl, /^data:video/);
  assert.doesNotMatch(JSON.stringify(played.content), /base64|cardKey/);
  assert.doesNotMatch(JSON.stringify(responses.at(-1).result.content), /base64|cardKey/);
  let ref = changed;
  for (const editAction of ['revise', 'apply', 'undo', 'redo']) {
    ref = (await click(ref, editAction, { instruction: '第三镜加快' })).result._meta;
    assert.equal(ref.editCard.revision, current.revision);
  }
  assert.equal(current.revision, 6);
  const manifest = JSON.parse(readFileSync(new URL('ghost.json', root), 'utf8'));
  assert.equal(manifest.mcpApps.ui.tools.compose_episode?.resourceUri, undefined);
  assert.ok(manifest.mcpApps.ui.tools.complete_task.resourceUri);
  assert.match(receipt.replyRule, /complete_task/);
  for (const action of ['status','compose','verify','score','oral_cut','voice']) {
    const ordinary = await call('compose_episode', { action, episode: 2 });
    assert.equal(ordinary.ok, true);
    assert.equal(ordinary.result._meta, undefined);
  }
  const legacy = await call('compose_episode', {action:'chat_edit',episode:2});
  assert.equal(legacy.ok, false);
  assert.match(legacy.message, /complete_task/);
});

test('聊天剪辑卡拒绝伪造、跨作品和旧凭据操作，不能从模型端提交保存', async () => {
  const { show, click, call, requests, next } = fixture();
  const ref = (await show()).result._meta;
  assert.equal((await show({ editAction: 'apply' })).ok, false);
  assert.equal((await show({ episode: 3 })).ok, false);
  assert.equal((await show({ sessionId: 'another' })).ok, false);
  for (const patch of [
    { cardKey: ref.cardKey + 'x' }, { cardKey: '' }, { cardKey: ref.cardKey + '.ignored' },
    { revision: 2 }, { episode: 3 }, { sessionId: 'other' }, { projectId: 'other' },
    { editAction: 'unknown' }, { editAction: 'play', side: 'before', at: -0.2 },
    { editAction: 'play', side: 'other' }, { editAction: 'select', selected: [null] },
    { cardAction: 'approve' }
  ]) assert.equal((await click(ref, 'apply', patch)).ok, false);
  assert.equal((await call('_result_action', { cardKey: ref.cardKey })).ok, false);
  assert.equal(requests.length, 0);
  next.editCard = { ...ref.cardPayload.editCard, sessionId: 'other' };
  assert.equal((await click(ref, 'refresh')).ok, false);
});
