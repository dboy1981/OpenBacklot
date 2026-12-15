import test from 'node:test';
import assert from 'node:assert/strict';
import {scriptDialogue, matchesDialogue} from '../packages/production/scene-batch.js';
import {storyboardBlockers, inspectStage} from '../packages/production/stage-kits.js';
import {inspectGate} from '../packages/production/shot-gates.js';

function dialogueIssue(script, speaker, line, extra = {}) {
  const shot = {seq:1, scene:'院中', characters:[speaker], duration:5, action:'转身', speaker, line, ...extra};
  return storyboardBlockers([shot], [], script).find(f => f.id === 'B11');
}

test('单句按角色及分句边界核对，动作、别人的原话和删掉的否定词都不能充当台词', () => {
  const script = '甲：别走，天还没亮。\n△甲挥手。\n乙：再见。';
  assert.equal(dialogueIssue(script, '甲', '天还没亮！'), undefined);
  assert.ok(dialogueIssue(script, '甲', '走，天还没亮。'));
  assert.ok(dialogueIssue(script, '甲', '甲挥手。'));
  assert.match(dialogueIssue(script, '甲', '再见。').detail, /乙：「再见。」/);
  assert.ok(dialogueIssue('Sam: Don’t look back!', 'Sam', 'look back!'));
  assert.ok(dialogueIssue('Sam: We’ll go.', 'Sam', 'Well go.'));
  assert.ok(dialogueIssue('Sam: I want a part.', 'Sam', 'I want apart.'));
  assert.equal(dialogueIssue('他对着车窗轻声说“再见”。', '甲', '再见。'), undefined);
});

test('英文姓名、动作括号与断句兼容，连场不能越过中间一句或换人', () => {
  const script = 'John  O’Neil (quietly) : Stay here, (pauses) don’t move!\nJohn O’Neil: Wait.\nMia: Now.\nJohn O’Neil: Go.';
  const entries = scriptDialogue(script);
  const speaker = "John O'Neil";
  assert.equal(entries.length, 4);
  assert.ok(matchesDialogue(entries, speaker, ['Stay here.', "Don't move!", 'Wait!']));
  assert.ok(!matchesDialogue(entries, speaker, ['Stay here.', 'Wait!']));
  assert.ok(!matchesDialogue(entries, speaker, ['Wait!', 'Go!']));
  assert.ok(!matchesDialogue(entries, speaker, []));
  assert.equal(dialogueIssue(script, speaker, "Stay here, don't move."), undefined);
});

test('行内动作提示不会在台词已匹配后又提示漏排', () => {
  const shot = {seq:1, scene:'院中', characters:['甲'], duration:5, action:'转身', speaker:'甲', line:'别走，天还没亮。'};
  const report = inspectStage('storyboard', {shots:[shot], assets:[], episode:{no:1, script:'甲：别走，（停顿）天还没亮。'}});
  assert.deepEqual(report.findings.filter(f => ['B11','B12'].includes(f.id)), []);
});

test('单句连场也核对实际台词，场景标题只有出现在双方对白之间才能跨场', () => {
  const script = '【场景1】门厅\n甲：留步。\n【场景2】台阶\n甲：回来。';
  const first = '镜头1【近景】0–2秒：甲喊{留步。}\n';
  const second = '镜头2【中景】2–5秒：甲转身。';
  assert.equal(dialogueIssue(script, '甲', '留步。', {video_prompt:first + second}), undefined);
  assert.ok(dialogueIssue(script, '甲', '回来。', {video_prompt:first + second}));
  const video_prompt = first + second + '甲说{回来。}';
  assert.ok(dialogueIssue(script, '甲', '留步。 回来。', {video_prompt, source_excerpt:'【场景1】门厅\n甲：留步。'}));
  assert.equal(dialogueIssue(script, '甲', '留步。 回来。', {video_prompt, source_excerpt:script}), undefined);
});

function handWarning(video_prompt) {
  const shot = {seq:1, id:'s1', scene:'院中', characters:['甲','乙'], duration:4, action:'甲推开乙。', video_prompt};
  return inspectGate({episode:{no:1}, shots:[shot], assets:[]}).findings.find(f => f.id === 'G06');
}

test('接触手位支持前置、后置及括号定位，单写画面中仍须给出方位', () => {
  for (const prompt of ['甲用画面右侧的左手推开乙。', '甲的左手位于画面右侧，推开乙。', '甲的左手从画面下方伸出，推开乙。', '甲用左手（画面下方）推开乙。', '甲用离镜头近的左手推开乙。']) {
    assert.equal(handWarning(prompt), undefined, prompt);
  }
  assert.ok(handWarning('画面中甲的左手推开乙。'));
});

test('不同句、对白和音效都不能给接触手位作证，握道具不触发接触告警', () => {
  assert.ok(handWarning('甲的左手推开乙。乙的右手（画面下方）握紧车票。'));
  assert.ok(handWarning('甲的左手推开乙。甲喊{画面下方的那只手！}'));
  assert.ok(handWarning('甲用画面右侧的左手推开乙。乙用右手拽住甲。'));
  assert.equal(handWarning('甲喊{用左手拉住乙！}。甲推开乙。'), undefined);
  assert.equal(handWarning('甲推开乙。<甲用右手拉门的声音>'), undefined);
  assert.equal(handWarning('甲的右手抓住车票。甲用画面左侧的左手扶住乙。'), undefined);
});
