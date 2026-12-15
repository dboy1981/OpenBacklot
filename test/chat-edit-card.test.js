import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../plugins/cindy/ui/result.html', import.meta.url), 'utf8')
  .split('<script type="module">')[1].split('</script>')[0].replace(/^import .*;$/m, '');
const draft = {
  projectId:'p', episode:2, sessionId:'t', revision:1, title:'第 2 集 · 对话剪辑', instruction:'调整第 1 镜',
  state:'draft', changes:['a','b'].map((id,i) => ({id, seq:i+1, label:'变速', before:'原速', after:'1.2x', reason:'加快节奏'})),
  selected:['a','b'], warnings:[], timeline:[{seq:1,start:0,end:3},{seq:2,start:3,end:18}],
  beforeTimeline:[{seq:1,start:0,end:4},{seq:2,start:4,end:19}], preview:{}
};

async function mount(reply) {
  const elements = new Map(), calls = [];
  const make = tagName => ({
    tagName, dataset:{}, style:{}, children:[], textContent:'', value:'',
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = kids; },
    setAttribute(k,v) { this[k] = v; }, querySelectorAll() { return []; }
  });
  const get = id => {
    if (!elements.has(id)) elements.set(id, make(id));
    return elements.get(id);
  };
  let active;
  class App {
    constructor() { active = this; }
    async connect() {}
    getHostContext() { return {platform:'mobile'}; }
    async callServerTool(m) {
      assert.equal(m.name, 'open_workbench');
      assert.equal(m.arguments.cardAction, 'chat_edit');
      calls.push(structuredClone(m.arguments));
      return reply(m.arguments);
    }
  }
  await runInNewContext('(async()=>{' + script + '})()', {
    App, clearTimeout, setTimeout:fn => fn(),
    document:{ createElement:make, getElementById:get, documentElement:{}, querySelectorAll:() => [] }
  });
  const show = (card = draft) => active.ontoolresult({ _meta:{cardKey:'signed-' + card.revision, cardPayload:{editCard:structuredClone(card)}} });
  show();
  return {get, calls, show, active};
}
const receipt = (card, extra) => ({_meta:{cardKey:'signed-' + card.revision, editCard:structuredClone(card), ...extra}});

test('聊天剪辑只保存选中项，复用新签名，保存和撤销都要求独立确认，不回退到过期首屏', async () => {
  const c = structuredClone(draft);
  const {get,calls,show} = await mount(req => {
    assert.equal(req.cardKey, 'signed-' + c.revision);
    assert.equal(req.revision,c.revision);
    if (req.editAction === 'select') c.selected = req.selected;
    if (req.editAction === 'apply') { c.state = 'applied'; c.canUndo = true; }
    if (req.editAction === 'undo') { c.state = 'undone'; c.canRedo = true; }
    c.revision++;
    return receipt(c);
  });
  const input = get('editChanges').children[0].children[0];
  input.checked = false;
  await input.onchange();
  assert.deepEqual(calls[0].selected,['b']);
  show();
  assert.match(get('editCount').textContent,/1 \/ 2/);
  get('editControls').children.at(-1).onclick();
  assert.equal(calls.length,1);
  get('editConfirm').children[1].children[0].onclick();
  assert.equal(get('editConfirm').hidden,true);
  get('editControls').children.at(-1).onclick();
  const save = get('editConfirm').children[1].children[1];
  await Promise.all([save.onclick(),save.onclick()]);
  assert.equal(get('editState').textContent,'已保存');
  get('editControls').children[0].onclick();
  assert.equal(calls.length,2);
  await get('editConfirm').children[1].children[1].onclick();
  assert.deepEqual(calls.map(c => c.editAction),['select','apply','undo']);
  assert.equal(get('editState').textContent,'已撤销');
});

test('剪辑卡按镜切换前后位置，分段播放，收到旧版本后不允许修改作品', async () => {
  const c = structuredClone(draft);
  const {get,calls,active} = await mount(req => {
    if (req.editAction === 'preview') return receipt(c,{pending:true});
    if (req.editAction === 'poll') c.preview[req.side] = {mediaId:req.side};
    if (req.editAction === 'refresh') c.state = 'stale';
    if (req.editAction === 'play') return receipt(c, {inlineStart:0,inlineEnd:12,inlineTotal:18,inlineUrl:'data:video/mp4;base64,YQ=='});
    return receipt(c);
  });
  await get('editTrack').children[1].onclick();
  assert.deepEqual(calls.map(c => c.editAction),['preview','poll','play']);
  assert.equal(calls.at(-1).at,3);
  await get('editSides').children[0].onclick();
  assert.equal(calls.at(-1).side,'before');
  assert.equal(calls.at(-1).at,4);
  await get('editMovie').children[1].children[2].onclick();
  assert.equal(calls.at(-1).at,12);
  await get('editRefresh').onclick();
  assert.equal(get('editCompose').hidden,true);
  assert.equal(get('editControls').children.length,0);
  assert.equal(get('editMovie').children.length,0);
  active.ontoolresult({content:[{type:'text',text:'{"projectId":"p","episode":2,"message":"状态正常"}'}]});
  assert.equal(get('editShell').hidden,true);
  assert.equal(get('reviewShell').hidden,true);
});

test('剪辑卡拒绝错作品回执，保留未提交文字，刷新核实前不重试写入', async () => {
  const {get,calls} = await mount(req => receipt(req.editAction === 'refresh' ? draft : {...draft, projectId:'foreign'}));
  const input = get('editInput');
  input.value = '第 1 镜快一点';
  input.oninput();
  await get('editRevise').onclick();
  assert.match(get('editNotice').textContent,/不符/);
  assert.equal(input.value,'第 1 镜快一点');
  assert.equal(get('editRevise').disabled,true);
  await get('editRefresh').onclick();
  assert.deepEqual(calls.map(c => c.editAction),['revise','refresh']);
  assert.equal(get('editRevise').disabled,false);
});
