import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const main = readFileSync(new URL('../plugins/cindy/main.js', import.meta.url), 'utf8');
const reply = (structuredContent, _meta = {}) => ({ ok: true, result: { structuredContent, _meta } });

// Load the real bridge with a controllable offline Node worker.
function bridge(intercept) {
  const cards = new Map(), sent = new Map(), requests = [];
  let handler, counter = 0;
  const request = async ({ params: { name, arguments: args } }) => {
    requests.push({ name, args });
    const custom = await intercept?.(name, args);
    if (custom) return custom;
    const { projectId, action } = args;
    if (name === '_confirm_image') return reply({ confirmed: true });
    if (name === '_result_action') {
      const card = cards.get(args.cardKey);
      if (args.cardAction === 'approve') card.state = 'accepted';
      if (args.cardAction === 'reject') card.state = 'rejected';
      return reply({ card, cardKey: args.cardKey });
    }
    if (name !== 'complete_task') return reply({ projectId });
    if (action !== 'submit_for_review') {
      return reply({ projectId, planId: args.planId, choiceCard: { title: action, options: [{ label: '继续', send: '继续' }] } },
        action === 'confirm_image' ? { consentKey: 'signed-' + projectId } : {});
    }
    const items = args.versionIds?.map(versionId => ({ type: 'content', versionId }));
    const card = { projectId, type: 'content', versionId: args.versionId || items[0].versionId, items, title: '分镜', state: 'candidate' };
    const key = 'key-' + cards.size;
    cards.set(key, card);
    return reply({ resultCard: card }, { cardKey: key });
  };
  runInNewContext(main, {
    BroadcastChannel: class { postMessage() {} },
    cindy: { node: { request }, onHostMessage(fn) { handler ??= fn; }, async send(msg) { sent.set(msg.callId, msg); } }
  });
  const call = async (projectId, tool, args) => {
    const callId = 'call-' + ++counter;
    await handler({ type: 'tool-call', callId, tool, args: { projectId, ...args } });
    return sent.get(callId);
  };
  const show = (pid, action, args) => call(pid, 'complete_task', { action, ...args });
  const submit = (pid, vid, reissue = false) => show(pid, 'submit_for_review', {
    type: 'content', ...(Array.isArray(vid) ? { versionIds: vid } : { versionId: vid }), reissue
  });
  const click = (pid, cardAction, fields) => call(pid, 'open_workbench', { cardAction, ...fields });
  const ack = async (pid, choiceId, choicePhase) => (await click(pid, 'ack_choice', { choiceId, choicePhase })).result?._meta?.acknowledged;
  return { requests, cards, call, show, submit, click, ack };
}

test('不同作品可并发送审，同一作品串行防重，重发失败保留原卡', async () => {
  const first = Promise.withResolvers(), entered = Promise.withResolvers();
  const { submit, click, requests } = bridge(async (name, args) => {
    if (name === 'complete_task' && args.versionId === 'held') { entered.resolve(); await first.promise; }
    if (args.versionId === 'failed') return { ok: false, message: '离线' };
  });
  const a = submit('A', 'held');
  await entered.promise;
  const duplicate = submit('A', 'dup');
  const b = await submit('B', 'b');
  assert.equal(b.ok, true);
  first.resolve();
  assert.equal((await a).ok, true);
  assert.equal((await duplicate).errorCode, 'CARD_QUEUE_ACTIVE');
  assert.match((await duplicate).message, /重发卡片/);
  assert.ok(!requests.some(r => r.args.versionId === 'dup'));
  assert.equal((await submit('A', 'failed', true)).ok, false);
  assert.equal((await submit('A', 'next')).errorCode, 'CARD_QUEUE_ACTIVE');
  await click('B', 'approve', { cardKey: b.result._meta.cardKey });
  assert.equal((await submit('B', 'next')).ok, true);
  assert.equal((await submit('A', 'other')).errorCode, 'CARD_QUEUE_ACTIVE');
});

test('旧版点击、批量首项相同的旧卡和迟到回执不能释放新卡', async () => {
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  const { submit, click, cards } = bridge(async (name, args) => {
    if (name === '_result_action' && args.cardAction === 'reject') { entered.resolve(); await gate.promise; }
  });
  const old = (await submit('A', ['first', 'old'])).result._meta.cardKey;
  const delayed = click('A', 'reject', { cardKey: old });
  await entered.promise;
  const next = (await submit('A', ['first', 'current'], true)).result._meta.cardKey;
  gate.resolve();
  await delayed;
  await click('A', 'approve', { cardKey: old });
  assert.equal((await submit('A', 'other')).errorCode, 'CARD_QUEUE_ACTIVE');
  cards.get(next).state = 'accepted';
  assert.equal((await submit('A', 'other')).ok, true);
});

test('选择卡以作品和当前编号核对，发消息前不清卡，重发后旧卡失效', async () => {
  const { call, show, submit, ack } = bridge();
  const a = (await show('A', 'confirm_plan', { planId: 'p' })).result._meta.choiceId;
  const b = (await show('B', 'confirm_plan', { planId: 'p' })).result._meta.choiceId;
  assert.notEqual(a, b);
  assert.equal(await ack('A', b, 'sent'), false);
  assert.equal(await ack('A', undefined), false);
  assert.equal(await ack('A', a, 'check'), true);
  await call('A', 'production_plan', { action: 'status', planId: 'p' });
  await call('A', 'production_plan', { action: 'confirm', controlAction: 'start', planId: 'other' });
  await call('A', 'save_content', { kind: 'episode' });
  await call('B', 'production_plan', { action: 'confirm', controlAction: 'start', planId: 'p' });
  assert.equal((await submit('A', 'next')).errorCode, 'CARD_QUEUE_ACTIVE');
  assert.equal((await submit('B', 'next')).ok, true);
  const fresh = (await show('A', 'confirm_plan', { planId: 'p', reissue: true })).result._meta.choiceId;
  assert.equal(await ack('A', a, 'sent'), false);
  assert.equal(await ack('A', fresh, 'check'), true);
  assert.equal(await ack('A', fresh, 'check'), true, '发送失败允许复核后再发送');
  assert.equal((await submit('A', 'next')).errorCode, 'CARD_QUEUE_ACTIVE');
  assert.equal(await ack('A', fresh, 'sent'), true);
  assert.equal((await submit('A', 'next')).ok, true);
  assert.equal(await ack('A', fresh, 'sent'), true, '丢失同步回执后可以补同步');
  assert.equal(await ack('A', fresh, 'check'), false, '补同步不能重复发送');
  assert.equal((await submit('A', 'again')).errorCode, 'CARD_QUEUE_ACTIVE', '补同步不能清除新卡');
});

test('试拍样片的只读引用仅传给页面，换片后旧卡不再挡住新片', async () => {
  let versionId = 'first';
  const { show, ack, submit } = bridge((name, args) => {
    if (name === 'complete_task' && args.action === 'confirm_plan') return reply({
      projectId: args.projectId, planId: 'plan',
      choiceCard: { title: '试拍确认', options: [{ label: '继续', send: '继续' }], sample: { mediaId: versionId } }
    }, { cardKey: 'read-only-key-' + versionId });
  });
  const first = (await show('A', 'confirm_plan')).result;
  assert.equal(first._meta.cardKey, 'read-only-key-first');
  assert.doesNotMatch(first.content[0].text, /read-only-key/);
  versionId = 'second';
  const second = (await show('A', 'confirm_plan')).result;
  assert.equal(second._meta.cardKey, 'read-only-key-second');
  assert.equal(await ack('A', first._meta.choiceId, 'check'), false);
  assert.equal((await submit('A', 'next')).errorCode, 'CARD_QUEUE_ACTIVE');
  assert.equal(await ack('A', second._meta.choiceId, 'check'), true);
});

test('重启、模型或选项变更后旧确认失效，图片授权必须同时匹配最新卡和签名', async () => {
  let changed = false;
  const { requests, show, submit, ack, click } = bridge((name, args) => {
    if (changed && args.action === 'confirm_plan') return reply({ projectId: args.projectId, choiceCard: { title: '切换模型', options: [] } });
  });
  const choice = (await show('A', 'confirm_plan')).result._meta.choiceId;
  const second = bridge();
  await second.show('A', 'confirm_plan');
  assert.equal(await second.ack('A', choice, 'check'), false);
  changed = true;
  assert.equal(await ack('A', choice, 'check'), false);
  const old = (await show('A', 'confirm_image')).result._meta;
  const latest = (await show('A', 'confirm_image', { reissue: true })).result._meta;
  const confirm = (choiceId, cardKey) => click('A', 'confirm_image', { choiceId, cardKey, choicePhase: 'check' });
  assert.equal((await confirm(old.choiceId, old.consentKey)).ok, false);
  assert.equal((await confirm(latest.choiceId, 'bad')).ok, false);
  assert.equal((await confirm(undefined, latest.consentKey)).ok, false);
  assert.equal((await confirm(latest.choiceId, latest.consentKey)).result._meta.confirmed, true);
  assert.equal(requests.filter(r => r.name === '_confirm_image').length, 1);
  assert.equal((await submit('A', 'next')).errorCode, 'CARD_QUEUE_ACTIVE');
  assert.equal(await ack('A', latest.choiceId, 'sent'), true);
  assert.equal((await submit('A', 'next')).ok, true);
});
