import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {runInNewContext} from 'node:vm';

const html = fs.readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8');
const source = html.split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
const item = {projectId:'p', projectTitle:'末班车', type:'content', kind:'episode', title:'第 1 集 · 剧本', versionId:'one', state:'candidate', text:'第一场'};
const batch = {...item, title:'文稿', items:[item, {...item, versionId:'two', title:'第 2 集 · 剧本'}]};
const choice = {title:'下一步', message:'选择图片来源', options:[{label:'仅允许本次出图', send:'确认这次出图', consent:true}, {label:'导入本地图片', send:'用本地图片'}]};
const event = {preventDefault() {}};

async function mount(handle, send = () => ({}), platform = 'mobile') {
  const nodes = new Map(), calls = [], messages = [];
  function makeNode(tagName) {
    return {
      tagName, children:[], dataset:{}, value:'', textContent:'',
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      focus() { this.focused = true; },
      setAttribute(name, value) { this[name] = value; }
    };
  }
  function el(id) {
    if (!nodes.has(id)) nodes.set(id, makeNode(id));
    return nodes.get(id);
  }
  let app;
  class App {
    constructor() { app = this; }
    getHostContext() { return {platform}; }
    async connect() {}
    async callServerTool({arguments:args}) { calls.push(args); return handle(args); }
    async sendMessage(m) { messages.push(m.content[0].text); return send(m); }
  }
  await runInNewContext('(async () => {' + source + '})()', {
    App, clearTimeout, document:{
      getElementById:el, createElement:makeNode, documentElement:{}, querySelectorAll:() => [],
      querySelector:selector => selector === '#reason textarea' ? el('reviewNote') : el('firstChildNote')
    }
  });
  const show = card => app.ontoolresult({_meta:{cardKey:card.versionId, cardPayload:{resultCard:card}}});
  const choose = (choiceId = 'c', sample, cardKey) => app.ontoolresult({_meta:{choiceId, cardKey, consentKey:'once', cardPayload:{projectId:'p', choiceCard:{...choice, sample}}}});
  return {el, calls, messages, show, choose};
}

test('退回表单聚焦意见，取消和失败保留草稿，换版清空，整批退回不会误读首项意见', async () => {
  const {el, calls, messages, show} = await mount(() => ({isError:true, content:[{type:'text', text:'服务暂不可用'}]}));
  show(batch);
  el('return').onclick();
  assert.equal(el('reviewNote').focused, true);
  assert.equal(el('actions').hidden, true);
  el('firstChildNote').value = '不要提交这条';
  el('reviewNote').value = '统一调整断句';
  el('rememberPref').checked = true;
  el('cancelReturn').onclick();
  assert.equal(el('actions').hidden, false);
  el('return').onclick();
  await el('reason').onsubmit(event);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cardAction, 'reject');
  assert.match(calls[0].note, /^统一调整断句.*创作偏好/);
  assert.equal(el('reason').hidden, false);
  assert.equal(el('reviewNote').value, '统一调整断句');
  assert.equal(el('rememberPref').checked, true);
  assert.equal(messages.length, 0);
  show({...item, versionId:'other'});
  assert.equal(el('reviewNote').value, '');
  assert.equal(el('rememberPref').checked, false);
});

test('审核后发送失败只补发消息，不重复退回；局部修改随意见提交', async () => {
  let attempts = 0;
  const {el, calls, messages, show} = await mount(args => ({_meta:{card:{...item, state:'rejected', reviewNote:args.note}}}), () => ({isError:attempts++ === 0}));
  show(item);
  el('return').onclick();
  el('reviewNote').value = '精简开头';
  el('patchTarget').value = '第 3 段';
  el('patchText').value = '删去重复对白';
  await el('reason').onsubmit(event);
  assert.match(el('status').textContent, /已退回.*重新发送/);
  assert.equal(el('send').textContent, '重新发送给 Agent');
  await el('send').onclick();
  assert.equal(calls.length, 1);
  assert.match(calls[0].note, /第 3 段.*删去重复对白/);
  assert.equal(messages[0], messages[1]);
  assert.equal(el('send').textContent, '已发送');
  assert.equal(el('send').disabled, true);
});

test('错版或缺项的审核回执不能更新卡片、污染缓存或让 Agent 继续', async () => {
  for (const wrong of [
    {...item, versionId:'other', state:'accepted'},
    {...batch, state:'accepted', items:batch.items.map(i => ({...i, versionId:'other-' + i.versionId, state:'accepted'}))},
    {...batch, state:'accepted', items:[{...item, state:'accepted'}, {...item, state:'accepted'}]}
  ]) {
    const {el, messages, show} = await mount(() => ({_meta:{card:wrong, cardKey:'wrong'}}));
    const initial = wrong.items ? batch : item;
    show(initial);
    await el('approve').onclick();
    assert.equal(el('status').dataset.tone, 'error');
    assert.match(el('status').textContent, /刷新状态/);
    show(initial);
    assert.equal(el('approve').hidden, false);
    assert.equal(messages.length, 0);
  }
});

test('选择卡失效或无法取得确认时不向对话发送指令', async () => {
  for (const reply of [{isError:true}, {_meta:{acknowledged:false}}, {_meta:{}}]) {
    const {el, choose, messages} = await mount(() => reply);
    choose();
    await el('actions').children[1].onclick();
    assert.equal(messages.length, 0);
    assert.match(el('status').textContent, /已失效.*重发卡片/);
    assert.equal(el('actions').children[0].disabled, true);
  }
});

test('选择卡先核实再发送，收到消息后才确认，快速双击与重复快照不会重发', async () => {
  const log = [];
  const {el, choose, messages} = await mount(args => { log.push(args.choicePhase); return {_meta:{acknowledged:true}}; }, () => { log.push('message'); return {}; });
  choose();
  const btn = el('actions').children[1];
  await Promise.all([btn.onclick(), btn.onclick()]);
  choose();
  await el('actions').children[1].onclick();
  assert.deepEqual(log, ['check', 'message', 'sent']);
  assert.deepEqual(messages, ['用本地图片']);
  assert.equal(el('status').dataset.tone, 'ok');
});

test('一次许可登记后消息失败可重试，已发出而同步失败只重试同步', async () => {
  let ack = false, first = true;
  const {el, calls, messages, choose} = await mount(args => {
    if (args.cardAction === 'confirm_image') return {_meta:{confirmed:true}};
    return {_meta:{acknowledged:args.choicePhase === 'check' || ack}};
  }, () => { const fail = first; first = false; return {isError:fail}; });
  choose();
  const button = el('actions').children[0];
  await button.onclick();
  assert.match(button.textContent, /重新发送/);
  assert.equal(el('actions').children[1].disabled, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cardKey, 'once');
  await button.onclick();
  assert.match(button.textContent, /重试同步/);
  ack = true;
  await button.onclick();
  assert.deepEqual(calls.map(a => [a.cardAction, a.choicePhase]), [['confirm_image','check'],['ack_choice','check'],['ack_choice','sent'],['ack_choice','sent']]);
  assert.equal(messages.length, 2);
  assert.equal(el('status').dataset.tone, 'ok');
});

test('试拍只读播放支持手机和桌面，加载与解码失败均可重试，选择始终可操作', async () => {
  for (const platform of ['mobile','desktop']) {
    let fail = true;
    const sample = {mediaId:'m1', seq:3, episode:1};
    const {el, choose, calls, messages} = await mount(() => {
      if (fail) return {isError:true};
      return platform === 'mobile' ? {_meta:{inlineUrl:'data:video/mp4;base64,AAAA'}} :
        {content:[{type:'resource_link', _meta:{'cindy/file':{url:'library:reviews/sample.mp4'}}}]};
    }, undefined, platform);
    choose('sample', sample);
    const button = el('playSample');
    assert.equal(button.hidden, true);
    choose('sample', sample, 'read-only');
    assert.equal(button.hidden, false);
    await button.onclick();
    assert.equal(button.textContent, '重试播放');
    assert.equal(el('actions').children[0].disabled, false);
    fail = false;
    await button.onclick();
    const player = el('player').children[0];
    assert.equal(player.tagName, 'video');
    assert.equal(player.playsInline, true);
    assert.equal(player.controls, true);
    assert.equal(button.hidden, true);
    player.onerror();
    assert.equal(button.hidden, false);
    await button.onclick();
    assert.equal(el('actions').children[1].disabled, false);
    assert.equal(calls.length, 3);
    assert.ok(calls.every(a => a.cardKey === 'read-only' && a.cardAction === (platform === 'mobile' ? 'inline_preview' : 'preview')));
    assert.equal(messages.length, 0);
    choose('next');
    assert.equal(button.hidden, true);
  }
});
