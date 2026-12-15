import test from 'node:test';
import assert from 'node:assert/strict';

function element(tag) {
  return {
    tag, attrs: {}, events: {}, dataset: {}, hidden: false, children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(k, v) { this.events[k] = v; },
    set innerHTML(_) { throw new Error('检查结果不能直接写入 HTML'); }
  };
}

const addressed = {
  warningId: 'warn-ok', seq: 1, code: 'TIME_BUDGET', message: '1 号镜原提示',
  resolution: { kind: 'justified', source: 'rule', evidence: '128 BPM × 15 秒 ÷ 60 = 32 拍 <img src=x>' }
};
const pending = { warningId: 'warn-pending', seq: 2, code: 'TIME_BUDGET', message: '2 号镜偏长' };

async function workbench(t) {
  const old = globalThis.document;
  globalThis.document = { createElement: element };
  t.after(() => { if (old) globalThis.document = old; else delete globalThis.document; });
  return import('../apps/workbench/dom.js');
}

test('分镜只把未处理的警告和错误交给 Agent，保留逐条可展开的依据', async t => {
  const { checksBar, boardFixInstructions } = await workbench(t);
  const resolved = [addressed, { ...addressed, seq: 3, warningId: 'a' }, { ...addressed, seq: 4, warningId: 'b' }];
  let request;
  const bar = checksBar({ warnings: [...resolved, pending] }, {
    onFixAgent: (errors, warnings) => { request = boardFixInstructions(1, 'board-r1', errors, warnings); }
  });
  const [controls, detail] = bar.children;
  const labels = controls.children.map(c => c.textContent);
  assert.deepEqual(labels, ['待处理（1）', '已核实（3）', '交给 Agent 处理']);
  const [pendingBtn, resolvedBtn, askBtn] = controls.children;
  assert.equal(detail.hidden, true);
  resolvedBtn.events.click();
  assert.equal(detail.hidden, false);
  assert.equal(resolvedBtn.attrs['aria-expanded'], 'true');
  assert.equal(detail.children[1].children.length, 3);
  const evidence = detail.children[1].children[0].children[1];
  assert.match(evidence.children[0].textContent, /规则核验/);
  assert.equal(evidence.children[1].textContent, addressed.resolution.evidence);
  pendingBtn.events.click();
  assert.equal(resolvedBtn.attrs['aria-expanded'], 'false');
  assert.equal(detail.children[1].children.length, 1);
  assert.match(detail.children[1].children[0].children[0].textContent, /2 号镜偏长/);
  pendingBtn.events.click();
  assert.equal(detail.hidden, true);
  askBtn.events.click();
  assert.match(request, /board-r1/);
  assert.match(request, /warn-pending/);
  assert.match(request, /修复后复检/);
  assert.doesNotMatch(request, /warn-ok|1 号镜原提示/);
});

test('已核实无须重复派单，缺少依据时继续待处理，其他环节维持原有提示', async t => {
  const { checksBar, warningGroups, boardFixInstructions } = await workbench(t);
  const render = (warnings, errors = []) => checksBar({ warnings, errors }, { onFixAgent() {} })
    .children[0].children.map(c => c.textContent);
  assert.deepEqual(render([addressed]), ['检查通过', '已核实（1）']);
  assert.deepEqual(render([{ code: 'S01', message: '普通提示' }]), ['检查通过', '提示（1）']);
  assert.deepEqual(render([], [{message: '阻断'}]), ['错误（1）', '请 Agent 修复']);
  assert.deepEqual(render([pending], [{message: '阻断'}]), ['错误（1）', '待处理（1）', '交给 Agent 处理']);
  for (const flags of [{creativeAdvice:true},{advisoryOnly:true}]) {
    const groups=warningGroups([{...pending,...flags}]);
    assert.equal(groups.pending.length,0);
    assert.equal(groups.advisory.length,1);
  }
  assert.equal(warningGroups([{ ...addressed, resolution: { kind: 'justified', evidence: ' ' } }]).pending.length, 1);
  assert.equal(warningGroups([{ ...addressed, resolution: { kind: 'other', evidence: '待核对' } }]).pending.length, 1);
  const request = boardFixInstructions(1, 'long-board', [], [{...pending, message: '字'.repeat(20000)}], 2);
  assert.ok(request.length <= 20000);
  assert.match(request, /第 2 镜.*long-board/);
});
