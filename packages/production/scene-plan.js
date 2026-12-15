// 全场统筹：把场面调度扩成一份贯穿写稿、审核和验片的全场状态表。
// 单个镜头只管自己的几秒，容易丢掉整场戏的信息：谁仍在场、靠什么支撑、身体朝哪、两只手各占着什么、事情进行到哪一步。
// 这里把这些记在每场戏一条的统筹里（存在 episodes.blocking），再按镜头算出“在场的人里谁入画、谁在画外”，
// 交给分镜导演、提示词导演、文字关和验片共用。不读数据库：统筹和镜头都由调用方传入。
import {postureOf,postureFor} from './qc-rules.js';

const text={type:'string'};
const list=items=>({type:'array',items});
const obj=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const person={name:text,start:text,changes:text,facing:text,support:text,hands:text};
const scene={scene:text,layout:text,characters:null,props:text,beats:list(text),coverage:text};
// 同一个场景出现多次时，用起止镜号指明这一条管哪一段；只在提交时可填，不交给文字模型。
const seqNo={type:'integer',minimum:1};
const range={fromSeq:seqNo,throughSeq:seqNo};
// 交给文字模型的结构：每一栏都要填。
export const SCENE_PLAN_SCHEMA=obj({scenes:list(obj({...scene,characters:list(obj(person))}))});
// 提交时的结构：原有四栏必填，新增的朝向、支撑、双手、事件进度和覆盖计划可以后补，旧调度照样能存。
export const SCENE_PLAN_INPUT=obj({scenes:list(obj({...scene,...range,characters:list(obj(person,['name','start','changes']))},['scene','layout','characters','props']))});

export const scenePlanFields={
  scene:'设定库里的场景名称；同一个场景在剧本里出现几次就写几条，按出现的先后排列：第几条管第几次出现，没写到的那次出现仍算没有统筹',
  fromSeq:'可选，尽量不填：同一场景出现几次就按先后写几条，拆镜、并镜后不用改。这一条从第几镜起生效；同一场景出现多次、又不是按先后把每次都写全时，用它和 throughSeq 指明这条管哪一段',
  throughSeq:'可选。这一条管到第几镜为止；只填 fromSeq 时管到那一次出现结束',
  layout:'空间布局：固定地标、每个人在哪个区域、彼此的相对位置',
  beats:'事件进度：按先后列出这场戏里改变局面的事，一条一件，写明做完之后谁的状态变了',
  coverage:'覆盖计划：整组镜头怎样让观众拼出全场，哪一镜交代谁在哪、哪些人只在局部镜头里出现',
  characters:{
    name:'设定库里的角色名；这场戏里在场的每个人一条，不入画的也要写',
    start:'开始时的姿态和位置：站、跪、趴、躺、坐、吊必须明确',
    facing:'身体朝向，用固定地标说：例如“头和胸朝崖外，腰腿朝平台内”。换机位不改变它',
    support:'靠什么支撑：例如“胸腹和双腿贴着崖顶岩面”“双脚悬空，只靠被抓住的右腕”',
    hands:'左右手各占着什么：例如“右手抓着酋长右腕，左手空着撑在岩缘”',
    changes:'按先后写姿态、位置、朝向、支撑和双手的每一次变化，以及引起它的事；没有变化写“全程不变”',
  },
  props:'会被拍到的关键道具和位置',
};

export const scenePlanGuide=
  '【全场统筹】写任何一镜之前先对照全场统筹。统筹里登记的人都仍在这场戏里：characters 只列这一镜入画的人，其余的人在画外保持原位、原姿态和手上原来的事，' +
  '不因为没拍到就离场、松手或换了方向。每个入画的人，姿态、支撑、身体朝向和左右手的占用都与统筹在这一步的状态一致；确实要变，就按统筹的事件进度，在发生变化的那一镜把过程拍出来。' +
  '换机位只改变从哪里看：先按统筹的身体朝向和固定地标，推出这个机位下谁在画面哪一侧、头朝哪边，再写画面左右。' +
  '局部镜头里仍在负重或抓着别人的手，要么留在画内并写明仍抓着，要么整条手臂裁到画外，不让它空着出现。' +
  '不要求每镜都把在场的人拍全，但整组镜头要按覆盖计划让观众拼出每个人在哪、在做什么。' +
  '有人被瞒着、认不出对方或还没拿到证据的戏，同样按事件进度核对每个人到这一镜知道了什么：证据入画或台词说出之后才写他的反应，起疑的不写成确认。';

const filled=value=>typeof value==='string' && value.trim();

// 写成给其他 Agent 和页面看的文字。
export const describeScenePlan=scenes=>(scenes || []).map((s,i)=>
  `第 ${i+1} 场｜${s.scene}${s.fromSeq || s.throughSeq ? `（镜 ${s.fromSeq || '起'}–${s.throughSeq || '止'}）` : ''}\n  布局：${s.layout}\n`+
  s.characters.map(c=>`  ${c.name}：开始时${c.start}`+
    (filled(c.facing)?`；朝向：${c.facing}`:'')+(filled(c.support)?`；支撑：${c.support}`:'')+(filled(c.hands)?`；双手：${c.hands}`:'')+
    `；变化：${c.changes}`).join('\n')+
  (s.props?`\n  道具：${s.props}`:'')+
  (s.beats?.length?`\n  事件进度：${s.beats.map((b,n)=>`${n+1}. ${b}`).join(' ')}`:'')+
  (filled(s.coverage)?`\n  覆盖计划：${s.coverage}`:'')).join('\n');

// 同一个场景名每连续出现一段算一次出现：返回每个镜头属于该场景的第几次出现，以及每次出现的起止镜号。
export function sceneRuns(shots) {
  const seen={}, runs=[], of=[];
  let last=null;
  for (const [i,shot] of shots.entries()) {
    const seq=shot.seq ?? i+1;
    if (shot.scene!==last) {
      seen[shot.scene]=(seen[shot.scene] || 0)+1;last=shot.scene;
      runs.push({scene:shot.scene,occurrence:seen[shot.scene],fromSeq:seq,throughSeq:seq});
    }
    runs.at(-1).throughSeq=seq;
    of.push(runs.length-1);
  }
  return {runs,of};
}

// 每个镜头对应统筹里的哪一条。写了起止镜号的条目只管那一段；没写的按先后对应：同一场景第几次出现，就取同名的第几条。
// 条数不够时，后面的那几次出现没有统筹，不沿用前一次的。
export function planEntries(scenes,shots) {
  const {runs,of}=sceneRuns(shots);
  const seqOf=(shot,i)=>shot.seq ?? i+1;
  // 一条写了起止镜号的统筹管到哪：只填起点时，管到起点所在那一次出现结束。
  const span=s=>{
    const from=s.fromSeq || 1;
    const home=s.fromSeq ? runs.find(n=>n.scene===s.scene && n.fromSeq<=s.fromSeq && n.throughSeq>=s.fromSeq) : null;
    return [from,s.throughSeq || (home ? home.throughSeq : Infinity)];
  };
  const ranged=(scenes || []).filter(s=>s.fromSeq || s.throughSeq).map(s=>({entry:s,span:span(s)}));
  const ordered=(scenes || []).filter(s=>!s.fromSeq && !s.throughSeq);
  // 已经被起止镜号认领的那次出现，不占按先后对应的名额。
  const claimed=run=>ranged.some(({entry,span:[from,through]})=>entry.scene===run.scene && from<=run.throughSeq && through>=run.fromSeq);
  return shots.map((shot,i)=>{
    const seq=seqOf(shot,i), run=runs[of[i]];
    const explicit=ranged.find(({entry,span:[from,through]})=>entry.scene===shot.scene && seq>=from && seq<=through);
    if (explicit) return explicit.entry;
    if (claimed(run)) return null;
    const order=runs.filter(n=>n.scene===run.scene && n.occurrence<=run.occurrence && !claimed(n)).length;
    return ordered.filter(s=>s.scene===shot.scene)[order-1] || null;
  });
}

const state=c=>({name:c.name,start:c.start,...(filled(c.facing)?{facing:c.facing}:{}),...(filled(c.support)?{support:c.support}:{}),...(filled(c.hands)?{hands:c.hands}:{}),changes:c.changes});

// 一个镜头的全场上下文：这场戏里在场的人，谁入画、谁在画外，以及事情的先后。
export function shotContext(scenes,shots,index) {
  const entry=planEntries(scenes,shots)[index];
  if (!entry) return null;
  const names=shots[index].characters || [];
  return {
    scene:entry.scene,layout:entry.layout,...(entry.beats?.length?{beats:entry.beats}:{}),...(filled(entry.coverage)?{coverage:entry.coverage}:{}),
    inFrame:entry.characters.filter(c=>names.includes(c.name)).map(state),
    offscreen:entry.characters.filter(c=>!names.includes(c.name)).map(state),
    note:'offscreen 里的人仍在这场戏里，只是这一镜没有入画：保持原位、原姿态和手上原来的事。start 是这场戏开始时的状态，之后按 changes 和 beats 推到本镜所在的一步。',
  };
}

// episodes.blocking 存的是 JSON 文本；读不出来按没有统筹处理。
export function parseBlocking(value) {
  if (Array.isArray(value)) return value;
  try { const scenes=JSON.parse(value || '[]'); return Array.isArray(scenes) ? scenes : []; } catch { return []; }
}

// 删镜、插镜、换序之后，写了起止镜号的统筹仍要盖住同一批镜头。
// 只平移那些镜号：按先后对应的条目没有镜号，不用动。
// 删掉的那一段整段落在一条统筹里时，这条的终点跟着缩短；跨过被删镜号的区间把那个镜号去掉。
export function shiftPlanRanges(scenes, mapSeq) {
  let changed=false;
  const next=(scenes || []).map(scene=>{
    if (!scene.fromSeq && !scene.throughSeq) return scene;
    const from=scene.fromSeq ? mapSeq(scene.fromSeq) : scene.fromSeq;
    const through=scene.throughSeq ? mapSeq(scene.throughSeq) : scene.throughSeq;
    if (from===scene.fromSeq && through===scene.throughSeq) return scene;
    changed=true;
    const updated={...scene};
    if (from) updated.fromSeq=from; else delete updated.fromSeq;
    if (through) updated.throughSeq=through; else delete updated.throughSeq;
    if (updated.fromSeq && updated.throughSeq && updated.fromSeq>updated.throughSeq) {
      delete updated.fromSeq; delete updated.throughSeq;
    }
    return updated;
  });
  return changed ? next : scenes;
}

// 删掉第 seq 镜之后，后面的镜号各减一。整段落在被删镜号里的区间消失；跨过它的区间去掉这一镜。
export const mapAfterDelete=(seq)=>old=>old<seq ? old : old===seq ? null : old-1;
// 在第 at 镜之后插入 count 镜（at 为 0 表示插在最前），后面的镜号各加 count。
export const mapAfterInsert=(at,count)=>old=>old>at ? old+count : old;
// 按镜号取上下文。blocking 是本集的统筹（数组或存库的 JSON 文本），shots 是本集按镜号排好的镜头；
// 本集没有统筹、没有这一镜或这场戏没登记时返回 null。
export function contextForShot(blocking,shots,seq) {
  const scenes=parseBlocking(blocking);
  if (!scenes.length) return null;
  const index=(shots || []).findIndex((s,i)=>(s.seq ?? i+1)===seq);
  return index<0 ? null : shotContext(scenes,shots,index);
}

const UNCHANGED=/全程不变|始终不变|没有变化|保持不变/u;
const PLAN_FIX='用 get_blocking 查看、save_blocking 补写这场戏的全场统筹：在场的每个人写明姿态、身体朝向、支撑和左右手的占用，再列事件进度和覆盖计划';

// 统筹与分镜对不上的地方。coverage：统筹缺了哪场戏、漏了谁；shot：某一镜与统筹的状态矛盾。
export function planFindings(scenes,shots) {
  const found=[];
  const models=shots.filter(s=>!s.code && !s.code_template);
  const entries=planEntries(scenes,shots);
  const {runs,of}=sceneRuns(shots);
  const repeated=new Set(runs.filter(r=>r.occurrence>1).map(r=>r.scene));
  // 统筹要经得起拆镜、并镜：文字里写了镜号，或起止镜号和分镜里这场戏的起止对不上，拆镜之后就会指错镜头。
  const NUMBERED=/第\s*\d+\s*[条镜]|镜头?\s*\d+/u;
  for (const [n,entry] of (scenes || []).entries()) {
    // coverage 本来就是讲哪一镜拍什么，不在此列；人物状态、道具和事件要与镜号无关。
    const prose=[entry.layout,entry.props,...(entry.beats || []),...(entry.characters || []).flatMap(c=>[c.start,c.facing,c.support,c.hands,c.changes])].filter(Boolean).join('\n');
    const hit=NUMBERED.exec(prose);
    if (hit) found.push({kind:'scene',seq:null,detail:`全场统筹第 ${n+1} 条「${entry.scene}」的文字里写了镜号（“${hit[0]}”），拆镜、并镜之后会指错镜头`,fix:'改成按事件说（例如“Jack 摊牌之后”“阿烈挡刀时”），不写第几条、第几镜'});
    if (entry.fromSeq || entry.throughSeq) {
      const from=entry.fromSeq || 1;
      const home=runs.find(r=>r.scene===entry.scene && r.fromSeq<=from && r.throughSeq>=from);
      const through=entry.throughSeq || home?.throughSeq;
      if (!home || home.fromSeq!==from || home.throughSeq!==through) found.push({kind:'scene',seq:null,detail:`全场统筹第 ${n+1} 条「${entry.scene}」写的是镜 ${entry.fromSeq || '起'}–${entry.throughSeq || '止'}，分镜里这场戏${home ? `是镜 ${home.fromSeq}–${home.throughSeq}` : '不在这个位置'}，对不上`,fix:'分镜拆过、并过或挪过之后先改统筹再开拍：去掉 fromSeq、throughSeq，同一场景出现几次就按先后写几条'});
    }
  }
  // 同名场景的每一次出现各算一场戏：在场的人和状态可以完全不同。
    const byScene=new Map();
  for (const [i,shot] of shots.entries()) {
    if (shot.code || shot.code_template) continue;
    const run=runs[of[i]], key=run.scene+'#'+run.occurrence;
    const group=byScene.get(key) || {run,shots:[],names:new Set(),entries:new Set()};
    group.shots.push(shot);
    for (const n of shot.characters || []) group.names.add(n);
    if (entries[i]) group.entries.add(entries[i]);
    byScene.set(key,group);
  }
  for (const group of byScene.values()) {
    const name=group.run.scene, where=repeated.has(name) ? `（镜 ${group.run.fromSeq}–${group.run.throughSeq}）` : '';
    const planFix=PLAN_FIX+(where ? `；这个场景出现了不止一次，每次出现各写一条，按先后排列，或用 fromSeq、throughSeq 指明${where}这一段` : '');
    // 两个人以上、拍了不止一镜的戏才需要统筹；单人单镜靠分镜自己就够。
    if (group.names.size<2 || group.shots.length<2) continue;
    if (!group.entries.size) {
      found.push({kind:'coverage',seq:0,detail:`「${name}」${where}这场戏有 ${group.names.size} 个人、${group.shots.length} 个镜头，却没有全场统筹；每一镜只能各写各的，姿态、朝向和谁抓着谁容易前后对不上`,fix:planFix});
      continue;
    }
    const listed=new Set([...group.entries].flatMap(e=>e.characters.map(c=>c.name)));
    const missing=[...group.names].filter(n=>!listed.has(n));
    if (missing.length) found.push({kind:'coverage',seq:0,detail:`「${name}」${where}的全场统筹没有登记 ${missing.join('、')}，这${missing.length>1?'几个人':'个人'}在镜头里出现了`,fix:planFix});
    const thin=[...group.entries].flatMap(e=>e.characters).filter(c=>!filled(c.facing) || !filled(c.support) || !filled(c.hands)).map(c=>c.name);
    if (thin.length && group.names.size>=3) found.push({kind:'coverage',seq:0,detail:`「${name}」${where}的全场统筹里 ${[...new Set(thin)].join('、')} 还没写身体朝向、支撑或左右手的占用，换机位和局部镜头没有依据`,fix:planFix});
    // 在场的人从头到尾没有被任何一镜拍到：观众不知道这个人在场。
    const unseen=[...listed].filter(n=>!group.names.has(n));
    if (unseen.length) found.push({kind:'coverage',seq:0,detail:`「${name}」${where}的全场统筹登记了 ${unseen.join('、')} 在场，但这场戏没有一个镜头的出镜名单里有${unseen.length>1?'他们':'这个人'}`,fix:'安排一个镜头交代这个人的位置和正在做的事；确实不在场就从统筹里删去'});
  }
  // 统筹写了全程不变的姿态，镜头的起幅却写成了另一种。
  for (const [i,shot] of shots.entries()) {
    const entry=entries[i];
    if (!entry || shot.code || shot.code_template) continue;
    const names=shot.characters || [];
    for (const c of entry.characters) {
      if (!names.includes(c.name) || !UNCHANGED.test(c.changes || '')) continue;
      const planned=postureOf(c.start);
      const others=names.filter(n=>n!==c.name);
      const start=postureFor(shot.image_prompt || shot.action,c.name,others);
      if (planned && start && planned!==start) {
        found.push({kind:'shot',seq:shot.seq ?? i+1,detail:`全场统筹写${c.name}“${c.start}”且全程不变，这一镜的起幅却是“${start}”的姿态`,fix:'按统筹改回原姿态；剧情确实要变，就先在统筹的 changes 和事件进度里写明是哪件事引起的，再在发生变化的那一镜拍出过程'});
      }
    }
  }
  return {findings:found,needed:models.length>0 && [...byScene.values()].some(g=>g.names.size>=2 && g.shots.length>=2)};
}

// 给写稿的人看的逐镜清单：每镜在场、入画和画外各是谁。
export function planOverview(scenes,shots) {
  const entries=planEntries(scenes,shots);
  return shots.map((shot,i)=>{
    const names=shot.characters || [], entry=entries[i];
    return {seq:shot.seq ?? i+1,scene:shot.scene,planned:Boolean(entry),...(entry?{plan:scenes.indexOf(entry)+1}:{}),inFrame:names,
      offscreen:entry ? entry.characters.map(c=>c.name).filter(n=>!names.includes(n)) : []};
  });
}
