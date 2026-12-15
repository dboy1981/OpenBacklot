// 本地 Agent 的自主权：每镜三次自主出片、判断一致率、偏离记录、改审片标准前的回放。账本和日志以数组传入。
import test from 'node:test';
import assert from 'node:assert/strict';
import {spend,chances,agreement,deviate,deviations,trialStart,trialClose,trialList,autonomyStatus,SHOT_CHANCES,AGREE_MIN_PAIRS} from '../packages/production/autonomy.js';

const t0=Date.parse('2026-12-01T00:00:00Z');
const at=minutes=>new Date(t0+minutes*60000).toISOString();

test('每一镜不问用户最多自己出三次片；用完就停，用户对这一镜说了话才重新算',()=>{
  const ledger=[],log=[];
  const take=args=>{const {entry,state}=spend({ledger,log,project:17,...args});ledger.push(entry);return state;};
  assert.equal(SHOT_CHANCES,3);
  assert.throws(()=>take({seq:4,seconds:11,why:'短'}),/为什么要出这一次/);
  assert.throws(()=>take({seq:4,seconds:0,why:'按新稿重出镜头 4 验证节奏'}),/秒数/);
  assert.throws(()=>chances(17,undefined,{ledger,log}),/镜号/);
  for (let i=1;i<=3;i++) assert.equal(take({seq:4,seconds:11,why:'按新稿重出镜头 4 验证节奏',now:t0+i*60000}).left,3-i);
  assert.throws(()=>take({seq:4,seconds:11,why:'再试一次看看能不能过',now:t0+5*60000}),err=>err.status===409 && /3 次自主出片机会已用完（共 33 秒）[\s\S]*交给用户/.test(err.message));
  assert.equal(ledger.length,3,'被拒的那次不记账');
  assert.equal(take({seq:5,seconds:9,why:'镜头 5 首拍，文字关已过',now:t0+6*60000}).left,2,'别的镜头各算各的');
  log.push({at:at(10),project:17,seq:4,quote:'节奏还是慢',verdict:'no'});
  const fresh=chances(17,4,{ledger,log});
  assert.deepEqual([fresh.used,fresh.left,fresh.since],[0,3,'2026-12-01T00:10'],'用户表态之后重新有三次');
  assert.equal(take({seq:4,seconds:8,why:'按用户说的节奏问题改稿后重出',now:t0+11*60000}).left,2);
  assert.equal(autonomyStatus({ledger,log,project:17}).shots.length,2);
  assert.equal(autonomyStatus({ledger,log,project:18}).shots.length,0);
});

test('判断一致率：交付时先写自己的判断，用户表态后配成一组；不够十组或不到八成，采纳仍由用户决定',()=>{
  const log=[];let minute=0;
  const add=(seq,extra)=>log.push({at:at(minute++),project:17,seq,...extra});
  assert.match(agreement({log}).message,/还没有数据/);
  const pair=(seq,self,user)=>{add(seq,{self});add(seq,{quote:user==='ok'?'可以':'不行',verdict:user});};
  for (let i=1;i<=6;i++) pair(i,'ok',i<=4?'ok':'no');
  let state=agreement({log});
  assert.deepEqual([state.pairs,state.agreed,state.overconfident,state.mayAdopt],[6,4,2,false]);
  assert.match(state.message,/还不够 10 组/);
  for (let i=7;i<=10;i++) pair(i,'ok','ok');
  state=agreement({log});
  assert.deepEqual([state.pairs,state.rate,state.mayAdopt],[10,80,true]);
  assert.match(state.message,/可以自己采纳镜头/);
  pair(11,'ok','no');pair(12,'no','ok');
  state=agreement({log});
  assert.equal(state.mayAdopt,false);assert.match(state.message,/3 组是你说行而用户说不行/);
  add(13,{self:'ok'});
  assert.equal(agreement({log}).pending,1,'自己判断了、用户还没表态的不算');
  assert.ok(AGREE_MIN_PAIRS===10);
});

test('偏离做法留记录，对照之后用户的表态：被否定过就照原规则做，反复偏离且被认可才改规则',()=>{
  const ledger=[],log=[];
  assert.throws(()=>deviate({rule:'一镜一个主动作',why:'短'}),/为什么不照做/);
  assert.throws(()=>deviate({rule:'一镜一个主动作',why:'连招要一口气打完，拆开会断气势',project:17}),/镜号/);
  for (const seq of [21,22,23]) {
    ledger.push(deviate({rule:'一镜一个主动作',why:'连招要一口气打完，拆开会断气势',project:17,seq,now:t0+seq*60000}));
    log.push({at:at(seq+1),project:17,seq,quote:'这段打得好',verdict:'ok'});
  }
  ledger.push(deviate({rule:'全景起、特写落',why:'这一镜要先藏住来人的脸',project:17,seq:30,now:t0+30*60000}));
  log.push({at:at(31),project:17,seq:30,quote:'看不懂是谁',verdict:'no'});
  ledger.push(deviate({rule:'不出首帧图',why:'只是记一笔，不绑镜头的偏离也可以记',now:t0+40*60000}));
  const report=deviations({ledger,log});
  assert.equal(report.total,5);
  const by=Object.fromEntries(report.rules.map(r=>[r.rule,r]));
  assert.deepEqual([by['一镜一个主动作'].times,by['一镜一个主动作'].ok],[3,3]);
  assert.match(by['一镜一个主动作'].suggestion,/^改这条规则/);
  assert.match(by['全景起、特写落'].suggestion,/^照原规则做/);
  assert.match(by['不出首帧图'].suggestion,/继续观察/);
  assert.equal(by['不出首帧图'].unknown,1);
});

test('改审片标准之前要回放：用户否定过的成片必须仍然判不过，漏一条都不能生效',()=>{
  const trials=[];
  const anchors=['neg-a','neg-b'].map(id=>({id,kind:'negative',title:'只写劈刀架枪',verdict:'像小学生打架',outcome:'两人原地互砍，没有招式也没有运镜'})).concat({id:'pos-a',kind:'positive',title:'好例子'});
  const started=trialStart({trials,anchors,library:'fight',change:'放宽“每次出手都要写受力结果”，只要求决胜一招写'});
  trials.push(started.entry);
  assert.deepEqual(started.replay.map(r=>r.id),['neg-a','neg-b']);
  assert.match(started.instruction,/必须仍然判不过/);
  assert.throws(()=>trialStart({trials,anchors,library:'fight',change:'太短'}),/改了审片标准的什么/);
  assert.throws(()=>trialClose({trials,id:started.entry.id,result:'pass',stillRejects:['neg-a'],note:'neg-a 仍因没有招式显形判不过'}),/还有反例没回放：neg-b/);
  assert.throws(()=>trialClose({trials,id:started.entry.id,result:'maybe',note:'结果写错了的一次结案'}),/pass 或 fail/);
  const adopted=trialClose({trials,id:started.entry.id,result:'pass',stillRejects:['neg-a','neg-b'],note:'两条都因为全程没有招式显形判不过，和受力结果无关'});
  assert.equal(adopted.state,'adopted');trials.push(adopted.entry);
  assert.throws(()=>trialClose({trials,id:started.entry.id,result:'fail',note:'已经结束的试行不能再关一次'}),/没有这条进行中的试行/);
  const failed=trialStart({trials,anchors,library:'fight',change:'去掉“固定机位全程不动要退回”这一条'});
  trials.push(failed.entry);
  assert.equal(failed.entry.id,2);
  const withdrawn=trialClose({trials,id:failed.entry.id,result:'fail',note:'neg-a 全程固定机位，去掉这条后会被放过'});
  assert.equal(withdrawn.state,'withdrawn');trials.push(withdrawn.entry);
  const empty=trialStart({trials,anchors:[],library:'no-negatives',change:'新题材的审片要点，暂时没有反例可回放'});
  trials.push(empty.entry);
  assert.match(empty.instruction,/没有东西可以回放/);
  const provisional=trialClose({trials,id:empty.entry.id,result:'pass',note:'没有反例，按试行处理，等下一条成片'});
  assert.equal(provisional.state,'provisional');trials.push(provisional.entry);
  assert.deepEqual(trialList({trials}).map(t=>t.state),['adopted','withdrawn','provisional']);
  assert.deepEqual(autonomyStatus({trials}).trials.map(t=>t.state),['provisional']);
});
