// 出片前文字关：提交视频前把提示词对一遍。
// 首帧图默认不出也不重画，另画的图不会送进视频模型，所以不设看图的关口；
// 接上一镜的镜头由平台取上一镜已采纳视频的最后一帧作起幅。
// 能用固定算法判断的在这里判定，同一份稿子对任何模型结果相同；
// 需要理解剧情的列成逐项清单交给模型或人，服务器只核对是否逐项填写、是否针对当前版本。
//
// 移植说明：不读数据库、不读视频配置。一集的镜头按镜号排好传进来，每镜是分镜数据加上几项服务层算好的事实：
//   seq、id、code（true 表示代码镜头，不经视频模型）、videoStatus、currentVideo（已有视频对应当前稿）、
//   takes（已出过几条片）、videoVersion（可选，原样带回）、previousTail（上一镜已记录的实际镜尾文字，可选）、
//   previousReady / previousReason（上一镜本版视频是否就绪，可选）。
// 文字关的判断记录（原 kit_cache 里 gate_review）由调用方保存，按 {fingerprint,checks,verdict,note,at,by,history} 传回。
import {submissionMark} from './shot-prompt-template.js';
import {isBatch,batchParts,normDialogue,batchQuotes,withoutDialogue,withoutSoundEffects} from './scene-batch.js';
import {buildPrompt} from './frame-prompt.js';
import {fingerprint} from './frame-verdict.js';
import {shotContext,parseBlocking} from './scene-plan.js';
import {invalid as bad,conflict} from './errors.js';

export const GATE_KIT_VERSION='2026-12-21.1';
export const GATES=['text'];
export const GATE_LABELS={text:'对文字'};
export const GATE_THRESHOLDS={
  beatsPerFiveSeconds:2,   // 每 5 秒最多几个动作节拍
  repeatBeforeReframe:2,   // 同一项连续几次不过就改取景，不再改措辞
  minObservation:4,        // 每项观察至少写几个字
};

// 机器规则。block 须修正；warn 是建议。
export const GATE_RULES=[
  ['G01','warn','动作节拍不超过每 5 秒两个'],
  ['G02','warn','出片会带上定妆图的人物都写进了发给模型的文字'],
  ['G03','warn','接触镜逐人写明支撑和用哪只手、哪只脚'],
  ['G04','warn','写明谁开口、谁闭嘴'],
  ['G05','warn','镜头衔接会带上一镜的视频'],
  ['G06','warn','接触的手除了左右，还写了它在画面里的位置'],
  ['G07','warn','检查高低接触或悬空够取时的俯拍机位'],
  ['G09','warn','悬挂或负重连场的下一画面起幅有可见的身体支撑或空间参照'],
  ['G08','warn','有高低关系的接触镜头写明谁在上、谁在下'],
  ['G14','warn','连场各画面的景别与全场统筹的覆盖计划一致'],
  ['G15','warn','打斗子镜动作过密或含双线左右手微操'],
  ['G16','warn','关键动作可能在画外'],
  ['G17','warn','短时间内多人的动作关系可能难以辨认'],
  ['G18','warn','同一拍运镜互斥'],
  ['G19','warn','视频提示词堆叠静态画质词'],
  ['G20','warn','构图可能与画幅冲突'],
  ['G21','warn','锁定原话可能没有进入对白'],
];
const rule=id=>{
  const [,level,title]=GATE_RULES.find(r=>r[0]===id);
  return {id,level,title};
};

// 交给模型或人逐项判断的清单。na 只用于确实不适用的项，并写明原因。
export const GATE_CHECKS={
  text:[
    ['T1','剧本原句里的每个动作，提示词里都有对应的一句',false],
    ['T2','起幅与上一镜已采纳的实际镜尾一致：核实前镜视频对应当前稿，再核对位置、朝向及仍占用的手；缺本版实帧时留待核对',true],
    ['T3','按起幅和落幅的机位，画外的角色或仍在负重的手确实拍不到；重新入画时能交代原握点',true],
    ['T4','对照全场统筹 sceneState：先按 changes 和 beats 推出本镜所在这一步的状态，再核对入画的每个人姿态、支撑、身体朝向和左右手的占用都与它一致；按统筹的身体朝向推出这个机位下谁在画面哪一侧、头朝哪边，与提示词写的画面左右一致；画外仍在场的人没有被写成离场、松手或换了方向',false],
    ['T7','连场镜头：先按剧情判断已有画面是否需细分，逐个核对切点让观众看清的新信息；每个镜头只管一件事并标了景别，时间码从零排到段尾，给台词、动作结果留足时间；相邻段的场景头一致，接入状态承接前段落幅；沿同一实物核对切点两侧的接触和位置，握点变化或容易误读的动作有清楚交代，吊着的人没有被写到支撑面上；最后一个镜头写明停在什么结果画面；全段只有一位说话人',false],
    ['T6','观感连得上：本镜的光线（硬光还是软光、光从哪来）、天气和场景视图与同场已采纳或已写好的相邻镜头一致；全景或拉开的镜头里，按全场统筹仍在场、又落在取景范围内的人都写进了画面，没有被当成画外',false],
  ],
};
const REQUIRED_JUDGED=new Set(['T2','T4','T7']);
const CONTACT=/抓|握|拉|推|踩|抱|扶|拽|按住|按在|攥|踢|撞|搀|牵|扣|掐|揪|拖/u;
// 用画面位置或远近指明是哪只手、哪只脚：“画面下方的那只手”“画面右侧的左手”“离阿烈近的右手”“左手（画面下方）”。
const HAND_POSITION = /画(?:面)?(?:的|偏|靠)?(?:[左右上下]|中央|中心|中部|正中|边缘|前景|后景)|(?:靠近?|靠着|朝向?|贴近?|贴着|离)[^，。；、]{1,10}(?:近|远|侧|边|的)|近镜头|远离镜头/u;
const HAND_ANCHOR = new RegExp(
  '(?:' + HAND_POSITION.source + ')[^，。；、]{0,14}(?:那只|这只|[左右])[手脚]|' +
  '[左右][手脚]\\s*(?:[（(][^）)]{0,24}|(?:位于|处于|落在|在|从|自|向|伸到|伸向|抬到|移至|移到)?)(?:' + HAND_POSITION.source + ')', 'u');

function missingHandPosition(prompt, touching) {
  const visual = withoutSoundEffects(withoutDialogue(prompt));
  const actions = sentences(visual).filter(s => CONTACT.test(s));
  const interaction = actions.filter(s => contactPairs(s, touching).length);
  // 有明确的人物接触句时，另句握道具、对白或音效里的“左手”都不参与判定。
  return (interaction.length ? interaction : actions).find(s => /[左右][手脚]/u.test(s) && !HAND_ANCHOR.test(s));
}

// 一人在高处拉、一人在低处吊：没有地平线的俯拍和主观视角里，观众按“画面上方就是高处”来读，容易读反。
const HANGING=/吊在|吊着|悬在|悬空|悬着|挂在|坠|吊住/u;
const TOPDOWN=/垂直向下|垂直俯拍|正上方俯拍|从正上方|主观(视角|俯拍|仰拍|镜头)|的视线俯拍|头部的位置向下看/u;
const ABOVE_BELOW=/在上[：:，,面方]|在上$/u;
const SUPPORT=/趴|伏|俯卧|仰卧|卧|蜷|俯身|弯腰|直起身|站|跪|蹲|坐|躺|吊|悬|挂|骑|倚|靠|贴着|贴在|踩在|压在|撑/u;
// 不依赖左右的写法也算写明了肢体：“一条手臂”“垂下的那只手”。
const LIMB=/左手|右手|双手|双臂|左臂|右臂|左脚|右脚|双脚|双腿|左腿|右腿|[一这那]条(手臂|胳膊|腿)|[一这那]只[手脚]/u;
const OFFSCREEN=/画外(?!音)|框外|不入画|未入画|看不见|出画/u;
const SILENT=/没有台词|无台词|没有任何人声|没有人声|没有人说话|闭着嘴|无对白|不说话/u;

const sentences=text=>String(text || '').split(/[。；;！!？?\n]+/u).map(s=>s.trim()).filter(Boolean);
const clauses=text=>String(text || '').split(/[。；;！!？?，,\n]+/u).map(s=>s.trim()).filter(Boolean);

// 人与人的接触：接触动词后面紧跟着另一个出镜的人（抓住甲的肩、踩在甲的脚踝上），或“被甲抓着”。握着道具不算。
export function contactPairs(text,names) {
  const found=new Set();
  const verb=new RegExp(CONTACT.source,'gu');
  for (const clause of clauses(text)) {
    for (const m of clause.matchAll(verb)) {
      const after=clause.slice(m.index+m[0].length,m.index+m[0].length+10);
      const before=clause.slice(0,m.index);
      const object=names.filter(n=>after.includes(n));
      const passive=/被/u.test(before) ? names.filter(n=>before.slice(before.lastIndexOf('被')).includes(n)) : [];
      if (!object.length && !passive.length) continue;
      for (const n of names) if (clause.includes(n)) found.add(n);
    }
  }
  return [...found];
}
// 动作节拍：提交稿里有时间码就按时间码分段数，否则按动作描述的句数。
export function countBeats(data) {
  const body=String(data.video_prompt || '').replace(submissionMark,'');
  const coded=[...body.matchAll(/(\d+(?:\.\d+)?)\s*[–—\-~至到]\s*(\d+(?:\.\d+)?)\s*秒/gu)].length;
  if (coded) return {beats:coded,by:'timecode'};
  const plain=sentences(data.action).filter(s=>!/^(起幅|镜尾|镜头停)/u.test(s)).length;
  return {beats:plain,by:'sentence'};
}

// 紧挨着的上一镜，同一场景才算接戏。原先由 image/previous-tail.js 查库，这里从本集镜头里取。
export function previousOf(shots,index) {
  const shot=shots[index], before=index>0 ? shots[index-1] : null;
  if (!shot || !before || (shot.seq ?? index+1)<=1 || before.scene!==shot.scene) return null;
  const ready=shot.previousReady;
  return {shotId:before.id ?? null,seq:before.seq ?? index,ready:ready!==false,reason:shot.previousReason || (ready===false ? '等待上一镜本版视频出片' : '')};
}

// 一镜的上下文：本集镜头、设定库、统筹、镜头衔接。
function contextOf(input,index) {
  const shots=input.shots || [];
  const scenes=parseBlocking(input.blocking);
  return {aspectRatio:input.aspectRatio, dialogueLocks:input.dialogueLocks, assets:input.assets || [],episodeNo:input.episode?.no ?? null,link:input.links?.[shots[index].seq] || null,
    previous:previousOf(shots,index),scene:scenes.length ? shotContext(scenes,shots,index) : null,before:index>0 ? shots[index-1] : null};
}

// 这一镜要不要过文字关，以及清单用得上的事实。
export function gatePlan(data,ctx) {
  const people=(data.characters || []).length;
  const model=!data.code;
  const text=[data.action,withoutSoundEffects(withoutDialogue(data.video_prompt))].filter(Boolean).join('。');
  const touching=people>=2 ? contactPairs(text,data.characters || []) : [];
  const previous=ctx.previous;
  const shared=previous ? (ctx.before?.characters || []).some(n=>(data.characters || []).includes(n)) : false;
  const newScene=people>=1 && (!ctx.before || ctx.before.scene!==data.scene);
  const base={model,batch:isBatch(data.video_prompt),people,contact:touching.length>0,touching,newScene,continues:Boolean(previous && shared),previous};
  const why=model ? textGateReasons(data,base) : [];
  return {...base,required:{text:why.length>0},why};
}

// 文字关按需（用户 2026-12-02 定）：15 天 141 次提交里 Agent 自判项只判不过 1 次，普通镜头只看机器检查。
// 这几种镜头容易拍错，仍要逐项过：有接触动作、多人接上一镜、连场切点、被退回过、已出过两条片。
// shot.takes 是这一镜已经出过几条片（原先数 shot_revisions 里“视频就绪”的记录）。
export const TEXT_GATE_AFTER_TAKES=2;
export function textGateReasons(shot,plan) {
  const why=[];
  if (plan.contact) why.push('有接触动作');
  if (plan.continues && plan.people>=2) why.push('多人接上一镜');
  if (plan.batch) why.push('连场镜头有切点');
  if (shot.videoStatus==='rejected') why.push('本镜被退回过');
  const takes=Number(shot.takes) || 0;
  if (takes>=TEXT_GATE_AFTER_TAKES) why.push('已出过 '+takes+' 条片');
  return why;
}

// 仅取段内画面文字，避免对白或片尾的统一本镜说明替起幅补证。
const loadBearing = /悬空|悬挂|悬吊|悬在|吊在|吊着|吊住|挂在.{0,8}(?:下方|半空)|负重|承重|承托|托举|抬担架|背负|扛着|半身悬出/u;
// 手进画的方位、单独的握点或腰带受力，都不能证明身体还有支撑。
const spatialCue = /(?:趴|伏|卧|躺|坐|跪|踩|靠|倚|贴|压|抵|撑|托|落|卡|勾|钩|挂|吊|悬|站)(?:住|着|在|紧|于|回|上|进|牢|空)|水平|平行|齐平|垂直|承托|承重|支撑|承力|横贯|横过|留在|可见/u;
const supportReference = /岩|崖|石棱|地面|地板|台阶|平台|地砖|墙|横梁|栏杆|护栏|绳|吊带|担架|肩|胸|背|腰胯|腹|大腿|膝|双足|脚|椅|座面|床|桌|树枝|树干|梯|踏板|船舷|轨道|桥面/u;
const visibleEvidence = excerpt =>
  (spatialCue.test(excerpt) && supportReference.test(excerpt)) ||
  /脚离地|双脚悬空|落地|着地|坠落|脱离支撑|失去支撑|压出凹痕|移出画面|消失在画外/u.test(excerpt);
// 提交稿改了某一画面的机位或景别，覆盖计划里那一行也要跟着改；否则验片和下一镜按旧机位推左右。
export function coverageMismatches(seq, videoPrompt, coverage) {
  if (!isBatch(videoPrompt) || !coverage) return [];
  const lines = String(coverage).split(/\n+/u);
  return batchParts(videoPrompt).flatMap(part => {
    const head = new RegExp('^\\s*镜\\s*' + seq + '\\s*画面\\s*' + part.no + '(?!\\d)', 'u');
    const line = lines.find(l => head.test(l));
    if (!line || !part.framing) return [];
    const planned = line.split('。')[0];
    return planned.replace(/\s/gu, '').includes(part.framing.replace(/\s/gu, '')) ? [] : [{no: part.no, framing: part.framing, planned}];
  });
}

function supportCuts(data) {
  if (!isBatch(data.video_prompt)) return [];
  const parts = batchParts(data.video_prompt);
  if (!loadBearing.test([data.action, data.source_excerpt, ...parts.map(p=>p.text)].join('。'))) return [];
  return parts.slice(1).map((part,index)=>{
    // 去掉引号内的台词，保留分句标点，让引文只来自切点附近。
    const visual = text => withoutDialogue(text);
    const before = sentences(visual(parts[index].text)).slice(-2).join('。');
    const after = sentences(visual(part.text)).slice(0,2).join('。');
    return {id:'T7_'+(index+1)+'_'+(index+2),question:'画面 '+(index+1)+' → '+(index+2)+'：对照切前落幅和切后起幅，说明谁的哪个部位靠什么承托、相对位置及镜内可见参照。切离主体或支撑发生变化时说明转折。通过时用 before、after 分别摘录下列两段中的可见凭据，缺失则填 fail。',before,after};
  });
}

// 镜头数据里由服务层附加的事实不进指纹，只有稿子本身。
const META=['id','seq','code','videoStatus','currentVideo','takes','videoVersion','previousTail','previousMediaId','previousReady','previousReason','hasTake'];
export const shotText=data=>JSON.stringify(Object.fromEntries(Object.entries(data).filter(([key])=>!META.includes(key))));

export function textFingerprint(data,ctx) {
  const inputs=[shotText(data),ctx.previous ? {seq:ctx.previous.seq,ready:ctx.previous.ready} : null];
  if (ctx.scene) inputs.push(ctx.scene);
  if (supportCuts(data).length) inputs.push('batch-support-cuts-v1');
  return fingerprint(inputs);
}

// record 是调用方保存的上一次判断，没有传 null。
export function judgedState(record,current) {
  if (!record) return {status:'pending',fingerprint:current};
  const last=record.history?.at(-1);
  const repeated=(record.history || []).length>=GATE_THRESHOLDS.repeatBeforeReframe
    ? (last?.failed || []).filter(id=>record.history.slice(-GATE_THRESHOLDS.repeatBeforeReframe).every(h=>h.failed.includes(id))) : [];
  const fresh=record.fingerprint===current;
  return {status:fresh ? record.verdict : 'stale',fingerprint:current,reviewedAt:record.at,attempts:(record.history || []).length,
    ...(fresh && record.verdict==='fail' ? {failed:last?.failed || []} : {}),
    ...(repeated.length ? {reframe:repeated,advice:'同一项连续 '+GATE_THRESHOLDS.repeatBeforeReframe+' 次不过：不再改措辞，改取景——把出问题的部位裁到画外、换机位，或在段内切到特写让接触点成为画面主体。'} : {})};
}

// Only compare directions that apply to the same beat. Never parse speech as camera instructions.
function promptWarnings(data,ctx,add) {
  const prompt = data.video_prompt;
  if (!prompt) return;
  const parts = batchParts(prompt);
  const blocks = parts.length ? parts : [{no:1, text:prompt}];
  for (const {no,text,framing=''} of blocks) {
    const visual = withoutSoundEffects(withoutDialogue(framing+' '+text))
      .replace(/(?:不要|禁止|避免|无需|不能|取消|并非|不做|不用|无须|不采用|不)[^，,；;。\n]{0,24}/gu,'');
    const fixed = /固定机位|锁死机位|镜头固定|固定镜头/u;
    const moving = /360\s*(?:度|°)\s*环绕|急速推进|快速推镜|环绕运镜/u;
    const conflict = visual.split(/随后|然后|接着|之后|再转|转为|改为|切到|切至|后再|再(?=急速|快速|推进|环绕)|\d+(?:\.\d+)?秒后|[；;。\n]/u)
      .find(t=>fixed.test(t) && moving.test(t));
    if (conflict) add('G18','画面 '+no+' 同时写了“'+conflict.match(fixed)[0]+'”和“'+conflict.match(moving)[0]+'”',
      '保留一种运镜，或标明固定和移动各自的时段。',{part:no});
    const terms = new Set(visual.toLowerCase().match(/\b(?:8k|16k|masterpiece|photorealistic|trending on artstation|best quality|ultra detailed)\b/gu));
    if (terms.size>=3) add('G19','画面 '+no+' 堆叠了 '+[...terms].join('、'),'将笼统画质词改为光源位置、景别、主体动作和运镜。',{part:no});
    if (['portrait','9:16'].includes(ctx.aspectRatio) && /极宽横向全景|超宽横向全景|横向大远景|横向全景/u.test(visual)
      && /左右(?:两侧|两端)|画面两端/u.test(visual) && /同框|同时入画/u.test(visual))
      add('G20','画面 '+no+' 要在竖屏同时容纳横向全景两端的人物','用前后景错位或拆出反应镜。有意留边时可保留。',{part:no});
  }
  if (!data.line || data.speech_mode!=='onscreen') return;
  const line = normDialogue(data.line);
  const locked = line && ctx.dialogueLocks?.some(t=>normDialogue(t).includes(line));
  if (!locked) return;
  const words = parts.length ? batchQuotes(prompt) : [...prompt.matchAll(/\{([^{}]+)\}|“([^”]+)”|「([^」]+)」|"([^"]+)"/gu)].map(m=>m[1]||m[2]||m[3]||m[4]);
  if (!normDialogue(words.join('')).includes(line)) add('G21','本镜开口台词与锁定原话不一致或漏写','对照本镜 line，在说话人后用花括号恢复原话。若已改为后配，请核对发声方式。');
}

function machineText(data,ctx,plan,add) {
  promptWarnings(data,ctx,add);
  for (const cut of supportCuts(data)) {
    if (!visibleEvidence(cut.after)) add('G09',cut.question.split('：')[0]+'的起幅缺少可辨认的支撑或空间参照','在起幅写明身体哪一部分由哪里承托，并给镜头留下可见参照。');
  }
  for (const m of coverageMismatches(data.seq,data.video_prompt,ctx.scene?.coverage)) {
    add('G14','画面 '+m.no+' 的提交稿写的是【'+m.framing+'】，全场统筹的覆盖计划写的是“'+m.planned+'”','改了机位或景别就用 save_blocking 同步改覆盖计划里这一画面的描述；统筹才是对的就把提交稿改回去。');
  }
  const d=Number(data.duration) || 0;
  const {beats,by}=countBeats(data);
  // Flag a specific visibility conflict for the director. Never change the
  // text, timings or number of generation jobs on the author's behalf.
  const parts = batchParts(data.video_prompt || '');
  for (const part of parts.length ? parts : [{no:1, framing:data.framing, text:data.action, start:0, end:d}]) {
    const visual = withoutSoundEffects(withoutDialogue(part.text)).replace(/@图片\d+/gu,'');
    if (/近景|特写/u.test(part.framing) && /打滑|脚下[一猛]?滑|滑出半步|鞋底[错打]?滑|踩空/u.test(visual) &&
        !/鞋|脚部特写|足部特写|双脚入画|全身景|拉至全景|镜头下移|向下摇/u.test(part.framing + visual)) {
      add('G16',`画面 ${part.no} 的${part.framing}可能拍不到脚下的变化。`,'若要看清脚步，先拍到落脚和站稳，再靠近拍反应。只需上身反应时可保留原取景。',{part:part.no});
    }
    const span = part.end - part.start;
    if (!(span > 0 && span <= 2.5) || (data.characters?.length ?? 0) < 3) continue;
    const names = new Set();
    let rest = visual;
    for (const name of [...data.characters].filter(Boolean).sort((a,b)=>b.length-a.length)) {
      if (rest.includes(name)) { names.add(name); rest = rest.replaceAll(name,''); }
    }
    if (names.size >= 3 && visual.split(/[；。]/u).filter(x=>x.trim()).length >= 3) {
      add('G17',`画面 ${part.no} 在 ${Number(span.toFixed(2))} 秒内交代 ${names.size} 人的多段动作。`,'核对每个人的进出画和动作结果能否看清。可延长这一拍，或按人物关系变化分开取景。',{part:part.no});
    }
  }
  const allowed=Math.max(2,Math.ceil(d/5*GATE_THRESHOLDS.beatsPerFiveSeconds));
  if (d && !isBatch(data.video_prompt) && beats>allowed) add('G01',beats+' 个动作节拍排在 '+d+' 秒里（'+(by==='timecode'?'按提交稿时间码':'按动作描述的句数')+'），这个时长最多 '+allowed+' 个','加时长、拆镜，或合并成更少的节拍',{beats,allowed});
  // G02 查实际发给视频模型的文字：Seedance 提交稿按原文发出，首帧描述不进请求，所以提交稿镜头查提交稿正文（2026-12-02 修：
  // 之前一律查首帧描述，项目 14 第 1 集 16 条全是误报）。“写了在画外”只对首帧描述查：提交稿里有人中途出画、画外喊话很常见。
  const submitted=String(data.video_prompt || '').startsWith(submissionMark);
  const opening=submitted ? String(data.video_prompt).slice(submissionMark.length) : String(data.image_prompt || '');
  if (opening.trim()) {
    const refs=buildPrompt(data,ctx.assets,ctx.episodeNo).references.filter(r=>r.type==='character').map(r=>r.name);
    const unwritten=refs.filter(name=>!opening.includes(name));
    const outside=submitted ? [] : refs.filter(name=>clauses(opening).some(s=>s.includes(name) && OFFSCREEN.test(s)));
    if (unwritten.length) add('G02','出片会带上 '+unwritten.join('、')+' 的定妆图，但'+(submitted?'提交稿':'首帧描述')+'里没写'+(unwritten.length>1?'这几个角色':'这个角色')+'，模型会自行画进画面','入画就写明位置、姿势和朝向，用定妆图锚定外观与衣着；全程不入画就移出本镜出镜名单，提示词里也不要点名',{names:unwritten});
    if (outside.length) add('G02','首帧描述写了 '+outside.join('、')+' 在画外，但出图仍会带上定妆图','全程不入画的人移出本镜出镜名单；只是起幅不入画的，把取景收紧到拍不到的范围',{names:outside});
  }
  const body=[data.video_prompt,data.action].filter(Boolean).join('。');
  const whole=[data.framing,data.camera,data.image_prompt,body].filter(Boolean).join('。');
  const suspendedReach=plan.people>=2 && /够不到|仍差一掌|差一截前臂/u.test(whole) && HANGING.test(whole);
  if ((plan.contact && HANGING.test(body) && TOPDOWN.test(whole)) ||
      (suspendedReach && /俯拍|往崖下看|主观视角/u.test(whole))) {
    add('G07','高低关系依赖俯拍或主观角度，检查伸手者和悬挂者在画面里的上下方向','试用侧面或侧前方平视，让上方指尖、下方握点和连着崖壁的石棱同框');
  }
  if (plan.contact && data.video_prompt) {
    const gaps=[];
    // 只查参与接触的人；远处走过的背景人物不要求。
    for (const name of plan.touching) {
      const mine=sentences(data.video_prompt).filter(s=>s.includes(name));
      if (!mine.length) continue;
      const lack=[!mine.some(s=>SUPPORT.test(s)) && '支撑',!mine.some(s=>LIMB.test(s)) && '用哪只手或脚'].filter(Boolean);
      if (lack.length) gaps.push(name+'缺'+lack.join('和'));
    }
    if (gaps.length) add('G03','接触镜里'+gaps.join('；'),'逐人写明靠什么支撑（趴、吊、站、跪）以及哪只手、哪只脚在做什么');
    // 模型分不清人物自己的左右：背对镜头或俯拍时更容易拍反。接触的手要再用画面位置或离谁近说一遍。
    const missing = missingHandPosition(data.video_prompt, plan.touching);
    if (missing) add('G06','「' + missing.slice(0, 80) + '」只写了手脚的左右，缺少画面方位，背拍或俯拍时容易拍反','在这句接触动作里标出位置，例如“左手（画面下方、离阿烈手臂近的那只手）”');
    if (HANGING.test(data.video_prompt)) {
      if (!(ABOVE_BELOW.test(data.video_prompt) && /在下[：:，,面方]/u.test(data.video_prompt)) && !(isBatch(data.video_prompt) && /在上|趴在崖|崖顶/u.test(data.video_prompt) && /在下|吊在|悬在/u.test(data.video_prompt))) add('G08','提示词没有写明谁在上、谁在下','在起幅写明“某某在上……某某在下……，谁拉着谁”，停点里再写一遍');
    }
  }
  if (plan.people && data.video_prompt) {
    if (!data.line?.trim()) {
      if (!SILENT.test(data.video_prompt)) add('G04','这一镜没有台词，但提示词没写明没有人声，模型可能自己加喊话','写明“没有台词”；不写“所有人闭着嘴”，喘气、咬牙都是表演');
    } else if (plan.people>1 && data.speech_mode!=='voiceover' && !/只有[^，。；]{1,20}开口/u.test(data.video_prompt)) {
      add('G04','多人同框有台词，但提示词没写明只有谁开口，口型可能落到别人脸上','写明“只有'+(data.speaker || '说话人')+'开口”');
    }
  }
  // 打斗动作密度与双线左右手微操提示：防止 4-5 秒子镜塞满连招或同时让左右手做精细擒拿导致动作糊掉。
  const COMBAT_VERB=/劈|砍|刺|斩|挥刀|拔剑|架住|格挡|挡刀|反拍|横扫|突刺|交锋|交击|踹|踢|挑飞|震飞|卸开|滑步进身/gu;
  const DUAL_HAND_COMBAT=/(?:同时[^。；\n]{0,20}(?:左手|右手)|左手[^。；\n]{1,28}右手|右手[^。；\n]{1,28}左手)/u;
  if (data.video_prompt && COMBAT_VERB.test(data.video_prompt)) {
    const dualSentences=sentences(data.video_prompt).filter(s=>DUAL_HAND_COMBAT.test(s) && new RegExp(COMBAT_VERB.source,'u').test(s));
    if (dualSentences.length) {
      add('G15','同一打斗句里同时安排左手和右手各做精细招式，视频模型极易拍成轻拍或乱挥','拆成单一发力的大轮廓动作（如单手格挡→拧腰挑飞→抬脚正蹬踹退），避免双线微操');
    }
    const segs=isBatch(data.video_prompt) ? batchParts(data.video_prompt) : [{start:0,end:Number(data.duration) || 5,text:data.video_prompt}];
    const dense=segs.find(seg=>{
      const span=Math.max(1,(Number(seg.end) || 5)-(Number(seg.start) || 0));
      const verbs=new Set([...String(seg.text || '').matchAll(new RegExp(COMBAT_VERB.source,'gu'))].map(m=>m[0]));
      return span<=6 && verbs.size>=4;
    });
    if (dense) {
      add('G15','单个打斗子镜（≤6秒）塞入过多武打招式，模型容易平均成挥袖比划','每个 4–5 秒打斗子镜只保留 1 个清晰的大轮廓力学节拍（起势→碰撞→受力结果），其余拆镜或精简');
    }
  }
  // 镜头衔接由视频配置决定，服务层算好传进来：{clip:true, seq:上一镜镜号}。
  const link=ctx.link;
  if (link?.clip) add('G05','镜头衔接已开启，提交时会带上镜头 '+link.seq+' 的视频；模型可能照搬上一镜的运镜、动作和台词','接触镜或无对白镜建议在视频模型设置里关闭镜头衔接，靠文字和定妆图接戏',{previousSeq:link.seq});
  return {beats,allowed,body};
}

// 一镜的文字关报告。
function shotGate(data,ctx,record) {
  const plan=gatePlan(data,ctx);
  const findings=[];
  const add=(id,detail,fix,extra={})=>findings.push({...rule(id),seq:data.seq,shotId:data.id ?? null,gate:'text',detail,...(fix?{fix}:{}),...extra});
  if (!plan.model) return {data,findings,facts:{seq:data.seq,shotId:data.id ?? null,route:'code',ready:true,note:'代码镜头不经视频模型，不过文字关'}};
  const text=machineText(data,ctx,plan,add);
  const blocked=findings.some(f=>f.level==='block');
  const judged=judgedState(record,textFingerprint(data,ctx));
  const required=plan.required.text;
  const gates={text:{label:GATE_LABELS.text,required,...(required?{why:plan.why}:{optional:'普通镜头只看机器检查，文字关可跳过；想逐项核对也可以照常领清单'}),machine:blocked?'block':findings.length?'warn':'pass',judged}};
  const ready=!blocked && (!required || judged.status==='pass');
  const args={shotId:data.id ?? null,seq:data.seq};
  const next=blocked ? {tool:'update_shot',args,reason:'先按 findings 修正文字'}
    : !ready ? {tool:'preview_shot_gate',args:{...args,gate:'text'},reason:'逐项核对文字后，带 fingerprint 和 gateChecks 再调一次 inspect_stage(kind="gate") 提交'}
    : {tool:'run_shot_action',args:{...args,action:'video'},reason:required?'文字核对通过，直接提交视频':'机器检查没有阻断，这一镜不必过文字关，直接提交视频'};
  // 已有视频的镜头不催办；要重拍时再过文字关。
  const existing=data.videoStatus==='running' || ['done','approved'].includes(data.videoStatus) && data.currentVideo!==false;
  return {data,findings,facts:{seq:data.seq,shotId:data.id ?? null,route:'model',...(data.videoVersion!==undefined?{videoVersion:data.videoVersion}:{}),...(existing?{existing:data.videoStatus}:{}),ready,newScene:plan.newScene,duration:Number(data.duration) || 0,beats:text.beats,beatsAllowed:text.allowed,
    people:plan.people,contact:plan.contact,continues:plan.continues,gates,next,fingerprint:fingerprint([shotText(data)])}};
}

// 一集（或其中一镜）的文字关。input：
//   {episode:{no}, shots:[按镜号排好的镜头], assets, blocking, reviews:{[seq]:判断记录}, links:{[seq]:{clip,seq}}, seq?:只查这一镜}
export function inspectGate(input={}) {
  const shots=input.shots || [];
  const indexes=shots.map((s,i)=>i).filter(i=>input.seq==null || shots[i].seq===input.seq);
  if (input.seq!=null && !indexes.length) throw bad('本集没有镜头 '+input.seq);
  const reports=indexes.map(i=>shotGate(shots[i],contextOf(input,i),input.reviews?.[shots[i].seq] || null));
  const perShot=reports.map(r=>r.facts);
  const pending=perShot.filter(p=>!p.ready && !p.existing);
  return {findings:reports.flatMap(r=>r.findings),
    facts:{shots:perShot.length,ready:perShot.length-pending.length,pending:pending.map(p=>p.seq),next:pending[0]?.next || null,perShot},
    inputs:[GATE_KIT_VERSION,reports.map(r=>[shotText(r.data),r.facts.gates])],
    extra:{episode:input.episode?.no},
    summary:!perShot.length ? '这一集还没有镜头' : pending.length ? '镜头 '+pending.map(p=>p.seq).slice(0,12).join('、')+' 还没准备好（机器阻断，或属于必过文字关的镜头还没过），按 facts.next 继续'
      : input.seq!=null && perShot[0].existing && !perShot[0].ready ? '这一镜已有视频；要重拍的话先按 perShot[0].next 过文字关' : '待出片的镜头都可以提交了'};
}

// ---------- 交给模型的部分 ----------
// 全场统筹按“镜N”标了节拍和变化的，只留到本镜为止：后面镜头的事核对本镜用不上，还占篇幅。
// 覆盖计划只留本镜那几行。没标镜号的句子原样保留。
const shotNoOf=text=>{ const m=/^\s*镜(\d+)/u.exec(String(text||'')); return m?Number(m[1]):null; };
const upTo=(text,seq)=>String(text||'').split(/(?<=。)/u).filter(part=>{ const n=shotNoOf(part); return n===null || n<=seq; }).join('');
export function sceneStateForShot(scene,seq) {
  if (!scene || !Number.isSafeInteger(seq)) return scene;
  const beats=Array.isArray(scene.beats)?scene.beats.filter(b=>{ const n=shotNoOf(b); return n===null || n<=seq; }):scene.beats;
  const coverage=typeof scene.coverage==='string'?scene.coverage.split('\n').filter(line=>{ const n=shotNoOf(line); return n===null || n===seq; }).join('\n'):scene.coverage;
  const inFrame=Array.isArray(scene.inFrame)?scene.inFrame.map(p=>({...p,...(p.changes?{changes:upTo(p.changes,seq)}:{})})):scene.inFrame;
  const trimmed=JSON.stringify(beats)!==JSON.stringify(scene.beats) || coverage!==scene.coverage || JSON.stringify(inFrame)!==JSON.stringify(scene.inFrame);
  return {...scene,beats,coverage,inFrame,...(trimmed?{trimmed:'只列到本镜为止的节拍和人物变化、本镜的覆盖计划；整场的用 get_blocking 读'}:{})};
}
function checklist(data,ctx,plan) {
  const tail=plan.previous ? data.previousTail || '' : '';
  const scene=ctx.scene;
  const na={T2:!plan.previous,T3:!OFFSCREEN.test([data.image_prompt,data.video_prompt].join(''))};
  // T4 只在这场戏有全场统筹时出现；没有统筹的镜头清单不变。
  // 自判项只留两件机器查不了的事：起幅对不对得上上一镜的实际镜尾（T2）、和全场统筹是否一致（T4）。
  // 其余几项（T1、T3、T6、T7）与自动检查重复，且历史上几乎从不判不过，不再要求逐项填写。
  return GATE_CHECKS.text.filter(([id])=>REQUIRED_JUDGED.has(id)).filter(([id])=>id!=='T4' || scene).filter(([id])=>id!=='T7' || isBatch(data.video_prompt)).map(([id,question,mayNotApply])=>({id,question,...(GATE_PURPOSE[id]?{purpose:GATE_PURPOSE[id]}:{}),...(mayNotApply && na[id]?{mayAnswerNa:true}:{})}))
    .map(item=>item.id==='T4' ? {...item,sceneState:sceneStateForShot(scene,data.seq)}
      : item.id==='T2' ? {
        ...item,
        ...(data.previousMediaId?{previousMediaId:data.previousMediaId}:{}),
        ...(tail?{previousTail:tail}:plan.previous?{previousTailStatus:plan.previous.reason || '本版实际镜尾尚未记录'}:{})
      } : item).concat(supportCuts(data));
}
const onlyText=gate=>{ if (gate!==undefined && gate!=='text') throw bad('出片前只有文字关：gate 填 text。看首帧图和看关键动作帧两道关已下线'); };
const locate=(input,seq)=>{
  const shots=input.shots || [];
  const index=shots.findIndex(s=>s.seq===seq);
  if (index<0) throw bad('本集没有镜头 '+seq);
  return {data:shots[index],ctx:contextOf(input,index)};
};

// 领取文字关要核对的材料：清单和相关文字。input 同 inspectGate，record 是这一镜上次的判断记录。
export function previewGate(input,seq,gate,record=null) {
  onlyText(gate);
  const {data,ctx}=locate(input,seq);
  const plan=gatePlan(data,ctx);
  const state=judgedState(record,textFingerprint(data,ctx));
  const warnings=shotGate(data,ctx,record).findings.filter(f=>f.level==='warn');
  return {shotId:data.id ?? null,seq:data.seq,gate:'text',label:GATE_LABELS.text,fingerprint:state.fingerprint,status:state.status,...(state.advice?{advice:state.advice}:{}),
    ...(warnings.length ? {warnings} : {}),
    checks:checklist(data,ctx,plan),
    text:{source_excerpt:data.source_excerpt || '',action:data.action || '',image_prompt:data.image_prompt || '',video_prompt:data.video_prompt || '',characters:data.characters || [],framing:data.framing || ''},
    instruction:'逐项对照，每项给 result（pass、fail；标了 mayAnswerNa 的可填 na）和 seen（实际读到的内容，不要照抄预期）。若 T2 带出 previousMediaId 但暂无 previousTail，必须先调用 inspect_review_media(mediaId=previousMediaId, evidence="tail") 查看上一镜尾帧亲自核对，不得因缺少文字镜尾直接判 fail 或要求用户补录；仅在上一镜尚未出片且无视频可看时才留待核对。purpose 是这一项要防什么：某一项对这一镜确实不适用时，在 overrides 里按编号写明理由（不少于 10 个字）后可以继续，不要为了过关往稿子里硬加词。提交方式：带上本回执的 fingerprint 和 gateChecks，再调一次 inspect_stage(kind="gate", seq)。'};
}

// 记录文字关的逐项判断。只核对齐全、取值和版本，不替模型判断对错。
// 每一项要防的是什么。知道目的，才判断得出这一镜适不适用。
export const GATE_PURPOSE={
  T1:'防提示词漏掉剧本写明的动作，拍出来少一步',
  T2:'防这一镜的开头和上一镜实际拍出的结尾对不上',
  T3:'防写成“在画外”的人或手其实被拍进画面，或再入画时握点变了',
  T4:'防单镜只顾自己这几秒，人物的姿态、支撑和手上的事和整场戏对不上',
  T7:'防连场里一个画面塞进几件事，或切点两侧人物凭空换了位置和支撑',
  T6:'防同一场戏相邻镜头的光线、天气和场景看着不像同一个地方',
};

// 核对一份逐项判断。返回 {receipt, record}：receipt 给调用方，record 由调用方存下，下次作为 record 传回。
// 内容在领取清单之后变了，抛 CONFLICT（原先的 409）。
export function submitGate(input,seq,{gate,fingerprint:given,checks,note,overrides:waived}={},{record=null,userId=null,now=Date.now()}={}) {
  onlyText(gate);
  const {data,ctx}=locate(input,seq);
  const plan=gatePlan(data,ctx);
  const current=textFingerprint(data,ctx);
  if (given!==current) throw conflict('核对的内容已变化，请重新调用 preview_shot_gate 再提交');
  const items=checklist(data,ctx,plan);
  const given_=checks && typeof checks==='object' && !Array.isArray(checks) ? checks : {};
  const cleaned={}, failed=[];
  const waivers=waived && typeof waived==='object' && !Array.isArray(waived) ? waived : {};
  const used={};
  for (const item of items) {
    const answer=given_[item.id];
    const result=answer?.result, seen=typeof answer?.seen==='string' ? answer.seen.trim() : '';
    if (!['pass','fail','na'].includes(result)) throw bad('缺少 '+item.id+'「'+item.question+'」的 result');
    const baseId=String(item.id).split(/[_·:：-]/)[0];
    const reason=typeof waivers[item.id]==='string' ? waivers[item.id].trim() : typeof waivers[baseId]==='string' ? waivers[baseId].trim() : '';
    const waive=[...reason].length>=10;
    const purpose=GATE_PURPOSE[baseId] ? '这一项要'+GATE_PURPOSE[baseId]+'。' : '';
    if (result==='na' && !item.mayAnswerNa) {
      if (!waive) throw bad(item.id+' 对这一镜适用，不能填 na。'+purpose+'确实不适用时，在 overrides 里按编号写明理由（不少于 10 个字）');
      used[item.id]=reason.slice(0,300);
    }
    if ([...seen].length<GATE_THRESHOLDS.minObservation) throw bad(item.id+' 的 seen 至少写 '+GATE_THRESHOLDS.minObservation+' 个字，写实际读到的内容');
    cleaned[item.id]={result,seen:seen.slice(0,300)};
    if (item.before !== undefined && result==='pass') {
      for (const side of ['before','after']) {
        const quote = typeof answer[side]==='string' ? answer[side].trim() : '';
        // 引文必须是原文里的话；“要有支撑或空间词”这一条，写明理由后可以不卡（腾空、神兽缠斗、眼部特写这类画面本来就没有支撑词）
        if (quote.length<2 || !item[side].includes(quote)) throw bad(item.id+' '+(side==='before'?'切前落幅':'切后起幅')+'的引文要从对应画面的 '+side+' 原文里摘录。');
        if (!visibleEvidence(quote)) {
          if (!waive) throw bad(item.id+' '+(side==='before'?'切前落幅':'切后起幅')+'缺少可核对的支撑或空间引文。'+purpose+'请从对应画面的 '+side+' 原文摘录；这个画面本来就没有支撑可写（腾空、特写等）时，在 overrides 里按编号写明理由（不少于 10 个字），不要为了过关往稿子里硬加词。真缺依据就填 fail 并修稿。');
          used[item.id]=reason.slice(0,300);
        }
        cleaned[item.id][side]=quote;
      }
    }
    if (result==='fail') failed.push(item.id);
  }
  const verdict=failed.length ? 'fail' : 'pass';
  const history=[...(record?.history || []).slice(-9),{verdict,failed,fingerprint:current,at:now}];
  const saved={fingerprint:current,checks:cleaned,verdict,note:typeof note==='string'?note.trim().slice(0,500):'',at:now,by:userId,history};
  const state=judgedState(saved,current);
  const args={shotId:data.id ?? null,seq:data.seq};
  return {record:saved,receipt:{ok:true,shotId:data.id ?? null,seq:data.seq,gate:'text',verdict,failed,...(Object.keys(used).length?{overrides:used,overrideNote:'已按你写的理由越过，并留了记录；之后会对照这一镜成片的结果，决定这条规则要不要改。'}:{}),...(state.advice?{advice:state.advice}:{}),
    next:verdict==='pass' ? {tool:'run_shot_action',args:{...args,action:'video'},reason:'文字核对通过，直接提交视频'}
      : {tool:'update_shot',args,reason:state.advice || '按不过的项修改提示词，再重新核对'}}};
}
