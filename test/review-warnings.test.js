import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { startService } from '../apps/service/server.js';
import { storyboardReviewFields } from '../apps/service/result-cards.js';

test('分镜送审保留真实阻断项，批量先检查再送审，刷新和普通采纳均不豁免', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ob-review-')));
  const svc = await startService({ home: path.join(dir, 'home'), port: 0 });
  t.after(async () => { await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = svc.workspace.addHost('cindy');
  const cookie = (await fetch(svc.mintTicket().url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  async function web(route, data) {
    const response = await fetch(svc.url + '/api' + route, {
      headers: { cookie, origin: svc.url, 'content-type': 'application/json' },
      method: data ? 'POST' : 'GET', body: data && JSON.stringify(data)
    });
    const body = await response.json();
    assert.ok(response.ok, JSON.stringify(body));
    return body;
  }
  const { projectId } = await web('/projects/create', { title: '车站', path: path.join(dir, '车站') });
  const project = '/projects/' + projectId;
  let rpc = 0;
  async function agent(name, args) {
    const response = await fetch(svc.url + '/mcp', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: { projectId, ...args } } })
    });
    return (await response.json()).result.structuredContent;
  }
  const script = await agent('save_content', { kind: 'episode', episode: 1, text: '【场景1】站台\n阿南：别走！' });
  await web(project + '/revisions/' + script.id + '/approve', {});
  const script2 = await agent('save_content', { kind: 'episode', episode: 2, text: '【场景1】站台\n阿南：等我！' });
  const board = await agent('save_content', {
    kind: 'storyboard', episode: 1,
    value: { episode: 1, shots: [{
      id: 's1', seq: 1, duration: 4, scene: '站台', framing: '中景', camera: '固定', characters: ['阿南'],
      action: '阿南回头', speaker: '阿南', line: '明天见！', image_prompt: '站台中景，阿南站在灯下', video_prompt: '阿南在站台上回头说话'
    }] }
  });
  const single = { action: 'submit_for_review', type: 'content', versionId: board.id };
  const batch = { action: 'submit_for_review', type: 'content', versionIds: [script2.id, board.id] };
  for (const args of [single, batch]) {
    const blocked = await agent('complete_task', args);
    assert.equal(blocked.error?.code, 'STORYBOARD_REPAIR_REQUIRED');
    assert.ok(blocked.error.details.errors.some(item => item.code === 'B11'));
  }
  const escalated = await agent('complete_task', { ...single, allowWarnings: true });
  assert.equal(escalated.resultCard.state, 'candidate');
  assert.match(escalated.guidance.message, /退回修改/);
  const issues = escalated.resultCard.reviewIssues;
  assert.equal(issues.total, board.checks.errors.length);
  const mismatch = issues.items.find(item => item.code === 'B11');
  assert.equal(mismatch.seq, 1);
  assert.match(mismatch.message, /明天见/);
  assert.match(mismatch.message, /别走/);
  const many = await agent('complete_task', { ...batch, allowWarnings: true });
  assert.equal(many.resultCard.items[0].reviewIssues, undefined);
  assert.deepEqual(many.resultCard.items[1].reviewIssues, issues);
  assert.match(many.guidance.message, /不代表同意跳过检查/);
  const refreshed = await web(project + '/results/content/batch', { versionIds: batch.versionIds });
  assert.deepEqual(refreshed.items[1].reviewIssues, issues);
  const url = project + '/results/content/' + board.id;
  assert.deepEqual((await web(url)).reviewIssues, issues);
  const accepted = await web(url, { verdict: 'approve', expectedCurrent: null, operationId: 'ordinary' });
  assert.equal(accepted.state, 'accepted');
  assert.deepEqual(accepted.reviewIssues, issues);
});

test('送审摘要限制首屏长度，常规建议不触发阻断提示', () => {
  const revision = { kind: 'storyboard', state: 'candidate', checks: { warnings: [{ message: '提示' }], errors: [] } };
  assert.deepEqual(storyboardReviewFields(revision), {});
  for (let seq = 1; seq <= 20; seq++) revision.checks.errors.push({ seq, message: '过长'.repeat(500) });
  const { reviewIssues } = storyboardReviewFields(revision);
  assert.equal(reviewIssues.total, 20);
  assert.equal(reviewIssues.items.length, 6);
  assert.ok(reviewIssues.items.every(i => i.message.length <= 340));
  assert.throws(() => storyboardReviewFields(revision, true), e => e.details.errors.length === 20);
});

test('Cindy 送审卡在正文前显示镜号与原因，不会把普通采纳发成跳过检查或开拍指令', async () => {
  const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
  const script = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
  const nodes = new Map(), messages = [];
  const makeNode = () => ({
    dataset: {}, children: [], textContent: '', value: '',
    append(...xs) { this.children.push(...xs); }, replaceChildren(...xs) { this.children = xs; }
  });
  const el = id => {
    if (!nodes.has(id)) nodes.set(id, makeNode());
    return nodes.get(id);
  };
  const board = {
    type: 'content', projectId: 'p', projectTitle: '车站', versionId: 'b', title: '第 1 集 · 分镜',
    kind: 'storyboard', episode: 1, state: 'candidate', text: '分镜正文',
    reviewIssues: { total: 1, items: [{ seq: 3, message: '台词「<明天见>」与剧本不符' }] }
  };
  let app;
  class App {
    constructor() { app = this; }
    async connect() {}
    getHostContext() { return {}; }
    async sendMessage(m) { messages.push(m.content[0].text); }
    async callServerTool({ arguments: args }) {
      assert.equal(args.cardAction, 'approve');
      assert.equal(args.waiveChecks, undefined);
      return { _meta: { card: { ...board, state: 'accepted' } } };
    }
  }
  await runInNewContext('(async () => {' + script + '})()', {
    App, clearTimeout, document: {
      createElement: makeNode, getElementById: el, querySelectorAll: () => [], querySelector: () => el('note'), documentElement: {}
    }
  });
  const show = (cardKey, resultCard) => app.ontoolresult({ _meta: { cardKey, cardPayload: { resultCard } } });
  show('one', board);
  assert.equal(el('reviewIssues').hidden, false);
  assert.match(el('reviewIssueTitle').textContent, /1 处/);
  assert.match(el('reviewIssueList').textContent, /第 3 镜.*<明天见>/);
  assert.match(el('reviewNext').textContent, /退回修改/);
  assert.equal(el('approveStart').hidden, true);
  assert.equal(el('approve').textContent, '仅采纳此版');
  await el('approve').onclick();
  assert.equal(messages.length, 1);
  assert.match(messages[0], /请勿跳过检查或开拍/);
  assert.doesNotMatch(messages[0], /直接启动|确认按默认额度/);
  show('batch', { ...board, reviewIssues: undefined, items: [
    { ...board, kind: 'episode', title: '第 2 集 · 剧本', versionId: 'e', reviewIssues: undefined }, board
  ] });
  assert.match(el('reviewIssueList').textContent, /第 1 集 · 分镜 · 第 3 镜/);
  assert.equal(el('approveStart').hidden, true);
  show('clean', { ...board, versionId: 'c', reviewIssues: undefined });
  assert.equal(el('reviewIssues').hidden, true);
  assert.equal(el('approveStart').hidden, false);
});
