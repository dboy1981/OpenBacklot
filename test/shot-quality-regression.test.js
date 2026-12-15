import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cutSlot, selectBestDegradedCandidate } from '../apps/service/cut-selection.js';
import { buildPrompt } from '../packages/production/frame-prompt.js';
import { shotInputs } from '../packages/production/shot-inputs.js';
import { fingerprint } from '../packages/production/frame-verdict.js';
import { inspectGate, previewGate } from '../packages/production/shot-gates.js';
import { AESTHETIC_DIMENSIONS, evaluateAestheticScorecard } from '../packages/production/review-kit.js';

const shot = { id:'s001', seq:1, duration:5, scene:'车站', framing:'中景', action:'小雨递出车票', characters:['小雨'] };
function fixture() {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const versions = [1,2].map(number => ({
    id: 'v'+number, number, state:'candidate', file:path.basename(fileURLToPath(import.meta.url)),
    inputs:{use:'video', fingerprint:fingerprint(shotInputs(shot))}
  }));
  const slot = {versions};
  const reviews = versions.map((v,i) => ({ id:'r'+i, media:v.id, outcome:'pass',
    aesthetic:evaluateAestheticScorecard(Object.fromEntries(Object.keys(AESTHETIC_DIMENSIONS).map(k=>[k,5-i]))) }));
  return {slot,reviews,project:{root, media:{listSlot:()=>structuredClone(slot),reviewsFor:ids=>reviews.filter(r=>ids.includes(r.media))}}};
}
test('采纳优先，其次按已过审候选的质量选片，同分用新版，手动模式仍需确认',()=>{
  const {project,slot,reviews}=fixture();
  assert.equal(cutSlot(project,1,shot,'video').selected.id,'v1');
  assert.equal(cutSlot(project,1,shot,'video',{spec:{runnerMode:'manual'}}).pendingApproval.id,'v1');
  slot.accepted='v2';
  assert.equal(cutSlot(project,1,shot,'video').selected.id,'v2');
  slot.accepted=null;
  reviews[1].aesthetic=reviews[0].aesthetic;
  assert.equal(cutSlot(project,1,shot,'video').selected.id,'v2');
  reviews[1].aesthetic=evaluateAestheticScorecard({composition_lighting:5});
  assert.equal(reviews[1].aesthetic.complete,false);
  assert.equal(reviews[1].aesthetic.missing.length,5);
  assert.doesNotMatch(reviews[1].aesthetic.summary,/盲审通过/);
  assert.equal(cutSlot(project,1,shot,'video').selected.id,'v1');
});
test('超限不自动重开退回版，不用未审、待审或未获豁免的阻断素材',()=>{
  const {project,slot,reviews}=fixture();
  const pick=()=>selectBestDegradedCandidate(project,1,shot);
  slot.versions[0].state='rejected';
  const review=reviews[1];
  review.outcome='pending';
  assert.equal(pick(),null);
  review.outcome='fail';
  for(const id of ['M01','M02','M04','M05','M24']) {
    review.findings=[{id,level:'block'}];
    review.overrides={[id]:'是'};
    assert.equal(pick(),null);
  }
  review.overrides={M24:'已检查闪烁由剧本中明确要求的现场舞台灯造成'};
  assert.equal(pick().media.id,'v2');
  slot.versions[1].submitted=true;
  assert.equal(pick(),null);
  slot.versions[1].submitted=false;
  reviews.pop();
  assert.equal(pick(),null);
});
test('尾帧不抄起幅表情，首帧角色图号计入第一张尾帧锚点',()=>{
  const s={...shot,image_prompt:'小雨站在月台',micro_acting:'低头叹气→抬眼微笑',first_frame_reason:'锁定起幅'};
  const assets=[{type:'character',name:'小雨',status:'approved',description:'短发',image_file:'a.png'},
    {type:'scene',name:'车站',status:'approved',image_file:'b.png',description:'月台'}];
  const head=buildPrompt(s,assets,1,{referenceOffset:1}).prompt;
  assert.match(head,/参考图2「小雨」/);
  assert.match(head,/参考图3「车站」/);
  assert.match(head,/起幅微表情定格：低头叹气/);
  const tail=buildPrompt(s,assets,1,{tail:true}).prompt;
  assert.match(tail,/最后一帧画面/);
  assert.match(tail,/落幅微表情定格：抬眼微笑/);
  assert.doesNotMatch(tail,/低头叹气|第一帧画面|锁定起幅/);
});
test('连场检查只提示有冲突的子镜，忽略对白中的动作和可清楚看见脚步的机位',()=>{
  const warnings = (f,t)=>inspectGate({shots:[{...shot,characters:['小雨','小林','阿文'],video_prompt:
    '镜头1【'+f+'】0–3秒：'+t+'\n镜头2【全景】3–5秒：小雨先退出车门；小林让出通道；阿文跳上车。'}]}).findings;
  const r=warnings('中近景','小雨在泥地打滑半步。');
  assert.ok(r.some(x=>x.id==='G16'&&x.part===1&&x.level==='warn'));
  assert.ok(r.some(x=>x.id==='G17'&&x.part===2&&x.level==='warn'));
  assert.ok(!warnings('脚部特写','小雨在泥地打滑半步。').some(x=>x.id==='G16'));
  assert.ok(!warnings('近景','小雨说{路上当心打滑}。').some(x=>x.id==='G16'));
  const preview = previewGate({shots:[{...shot,video_prompt:'镜头1【中近景】0–4秒：小雨打滑半步。'}]},1,'text');
  assert.ok(preview.warnings.some(f=>f.id==='G16'));
  assert.ok(Array.isArray(preview.checks));
});
