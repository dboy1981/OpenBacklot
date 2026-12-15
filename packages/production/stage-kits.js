// 各环节工具包：剧本、设定、分镜、提示词与出片前、剪辑、项目汇总。
// 与审核工具包同一套做法——规则有编号和级别，服务器按固定算法判定，不调用大模型；
// 同一份稿子对任何模型结果相同。原有的规则函数仍是唯一实现，这里只统一编号、入口和关口。
//
// 移植说明：不读数据库和媒体文件，也不再缓存结论（原 kit_cache）。每个环节要的数据由调用方以普通对象传入：
//   script     {project, episode:{no,script,script_locked}, assets}
//   assets     {assets, episodes:[{no,script,script_locked,board_locked,shots:[分镜数据]}], measurements?:{[assetId]:{image?,voice?}}}
//   storyboard {project, episode:{no,script,board_locked,blocking}, shots, assets, videoModel?}
//   prompt     {project, episode:{no,script}, shots, assets, videoModel?, videoReady?, seq?, extraFindings?}
//   gate       {episode:{no,blocking}, shots, assets, blocking?, reviews?, links?, seq?}      见 shot-gates.js
//   cut        {project, episode:{no,final?:{measured,status,timeline}}, shots:[{seq,id,line,scene,videoStatus,measured}]}
//   project    {project, episodes:[{no,status,board_status,final_status,script,script_locked,board_locked,blocking,shots}], assets, usage?, reused?}
// shots 是本集按镜号排好的分镜数据，每镜可另带服务层算好的事实：seq、id、code（代码镜头）、hasTake（已有视频或投单）、
// videoStatus、missingPortraits、previousReviewed、staleFrame、route。measured 是服务层对实际媒体的机器初检结果
// （review-kit.judge 之后的 {available,findings,facts}），这里只按阈值判定，不测量。
import {createHash} from 'node:crypto';
import {invalid as bad} from './errors.js';
import {creativeBrief} from './creative-brief.js';
import {checkScript,checkBoard,boardReadiness,boardRisks} from './qc-rules.js';
import {episodePreflight} from './prompt-preflight.js';
import {estimateSpeech,speechMode} from './speech.js';
import {promptLimits,videoPromptCap,submissionMark,expressionGaps,negativePhrases,negativeFix,unseenWords,unseenFix,promptBugIssues} from './shot-prompt-template.js';
import {hasPlannedCut,shotTimingGuide} from './script-camera.js';
import {mergeAdvice,handoffAdvice,sameRun,isBatch,batchView,batchQuotes,DIALOGUE,scriptDialogue,matchesDialogue,segmentLimit,stripStageNotes,normSpeaker,normDialogue as norm} from './scene-batch.js';
import {sameSetup} from './first-frame-plan.js';
import {planEntries,planFindings,parseBlocking} from './scene-plan.js';
import {sceneFindings,sceneOverview} from './scene-look.js';
import {speakerFindings,speakerDetail,speakerFix} from './speaker-check.js';
import {genderOf,appearanceOf,lockFor,FACE_ANCHOR,wearsClothes} from './characters.js';
import {REVIEW_KIT_VERSION,MACHINE_RULES,JUDGED_RULES,IMAGE_RULES} from './review-kit.js';
import {liveAction,emptyWords,emptyWordFix,namesLightSource} from './realism.js';
import {inspectGate,shotText,GATE_RULES,GATE_CHECKS,GATE_LABELS,GATE_THRESHOLDS,GATE_KIT_VERSION} from './shot-gates.js';

// 按模型取计费秒数（原 video/seedance.js）：Seedance 2.5 单次可到 30 秒，其余 15 秒，最短按 4 秒计。
export const billedSecondsFor = (model) => (duration) => Math.min(segmentLimit(model), Math.max(4, Math.ceil(duration) || 5));

export const STAGE_KIT_VERSION='2026-12-12.1';
export const STAGES=['director','script','assets','storyboard','prompt','gate','cut','project'];

// 阈值集中在这里，改动时同步版本号。
export const STAGE_THRESHOLDS={
  maxSpeakersPerScene:3,      // 一场戏里有台词的人物
  minAppearanceChars:8,       // 角色外貌描述的最少字数
  voiceSample:[2,8],          // 音色参考的可用时长，推荐 3—5 秒
  loudnessStep:6,             // 相邻镜头平均响度落差（dB）
  edgeFreeze:.5,              // 镜头开头或结尾静止超过此秒数给出剪短建议
  quietGap:1.5,               // 成片里超过此秒数的无声段
};

// 每个环节的规则目录。level：block 须修正或写明依据；warn 是建议。
export const RULES={
  director:[
    ['D02','block','目标画幅与当前出图/出片路由模型兼容'],['D09','block','片长与已定的片长预算一致'],['D10','warn','平均镜长与片长预算相称'],
  ],
  script:[
    ['S01','warn','预计时长与目标片长'],['S10','warn','分集剧本与原稿估时差异'],['S02','warn','无对白要求'],['S03','warn','开场节奏'],['S04','warn','单句台词长度'],
    ['S05','block','说话人都在设定库里'],['S06','warn','场景数量'],['S07','warn','场景名与设定库一致'],
    ['S08','warn','一场戏里有台词的人物不超过三个'],['S09','warn','动作行只写看得见的内容'],
  ],
  assets:[
    ['A01','block','角色有外貌描述'],['A02','block','设定名称不重复'],['A03','block','剧本和分镜引用的人物、场景、道具都已建档'],
    ['A04','warn','角色性别可以识别'],['A05','warn','设定图通过图片初检'],['A06','warn','音色参考时长和响度'],['A07','warn','需要图片的设定已有图'],
    ['A08','warn','写实项目的设定里不用空泛质量词'],['A09','warn','写实项目的场景写明主光来源'],['A10','warn','角色外貌写了认得出脸的特征'],['A11','warn','角色外貌文字对过当前定妆照'],
    ['D01','block','整体画风及场景描述不与导演设定画幅冲突'],
  ],
  storyboard:[
    ['B01','block','分镜非空'],['B02','block','景别和运镜与剧本原句一致'],['B03','block','接触动作的参与者都在出镜名单'],
    ['B04','block','镜头时长有效'],['B05','block','道具已建档'],['B06','block','场景已建档'],['B07','block','出场角色已建档'],
    ['B08','block','说话人已建档'],['B09','block','说话人入画或标为画外音'],['B10','block','人物镜头有动作描述'],
    ['B11','block','台词逐字来自定稿剧本'],['B14','block','提交稿不用指代词、角色名带图号、台词逐字写入'],['B12','warn','剧本里的台词都已排进镜头'],['B13','block','总时长符合明确的交付要求（估算和约略目标仅提示）'],
    ['B20','warn','易导致付费重拍的排镜问题'],['B21','warn','排镜建议'],['B22','warn','光线、运镜动机、手上的事、情绪起落已填写'],
    ['B24','warn','多人场景已有全场统筹，在场的人都已登记'],['B25','warn','镜头起幅与全场统筹的状态一致'],
    ['B26','warn','多镜场景有定版视图，每镜选了对应机位的视图'],['B27','warn','多镜场景写了场景锁定词'],['B28','warn','可合并的同场镜头'],['B29','warn','相邻段落幅与接入对照'],['B30','block','提交稿里台词前最近的角色名是说话人'],['B31','warn','同场有共同人物的连续镜头不误填 independent，换机位/景别改用 previous_reference'],
    ['D01','block','分镜画面与提示词不与导演设定画幅冲突'],['D02','block','目标画幅与当前出图/出片路由模型兼容'],
    ['D03','warn','连续镜头景别与非固定运镜不过度重复'],['D04','warn','同场相邻镜头主光方位保持连贯'],['D05','warn','分镜平均镜长与导演设定节拍区间匹配'],
  ],
  prompt:[
    ['P01','warn','首帧描述字数'],['P02','warn','画面描述字数'],['P03','warn','提示词里不用指代词'],['P04','warn','模型镜头已有画面描述'],['P05','warn','写实项目的提示词里不用空泛质量词'],['P06','warn','按字段交稿的提示词不用否定写法'],['P07','warn','提示词里不写看不见的氛围词'],['P08','warn','高频模型 Bug（闭嘴、拟人词、首帧道具、错落反应）'],['P09','warn','触碰项目红线禁忌词'],
    ['P10','block','出片条件：设定、说话人、动作、时长'],['P11','block','视频模型已配置'],['P12','block','定妆照进入实际请求'],['P14','warn','出镜角色的外貌文字对过当前定妆照'],
    ['P13','block','景别与剧本原句一致'],['P20','warn','接戏参考'],['P21','warn','首帧与当前描述对应'],['P22','warn','景别容得下剧情依据'],
    ['P23','warn','多人接触镜头使用提交稿'],['D01','warn','提示词画幅词不与导演设定画幅冲突'],
  ],
  // 出片前文字关。实现见 shot-gates.js。
  gate:GATE_RULES,
  cut:[
    ['C01','block','每个镜头都有可用的视频'],['C02','warn','单镜机器初检'],['C03','warn','相邻镜头响度落差'],
    ['C04','warn','镜头首尾静止可剪短'],['C06','warn','总时长与指定片长'],['C07','warn','成片机器初检'],['C08','warn','成片无声段'],
  ],
};
const rule=(stage,id)=>{
  const [,level,title]=RULES[stage].find(r=>r[0]===id);
  return {id,level,title};
};
const READINESS={EMPTY_BOARD:'B01',SCRIPT_CAMERA:'B02',CONTACT_CAST:'B03',INVALID_DURATION:'B04',UNKNOWN_PROP:'B05',UNKNOWN_SCENE:'B06',UNKNOWN_CHARACTER:'B07',UNKNOWN_SPEAKER:'B08',MISSING_SPEAKER:'B09',MISSING_ACTION:'B10',SUBMISSION_TAG:'B14',SUBMISSION_PRONOUN:'B14',SUBMISSION_LINE:'B14'};
const PREFLIGHT={VIDEO_CONFIG:'P11',PORTRAIT:'P12',LOOK_UNCHECKED:'P14',SCRIPT_CAMERA:'P13',CONTACT_CAST:'P10',CUT_REFERENCE:'P20',CAST_REFERENCE:'P20',PROP_REFERENCE:'P20',STALE_FRAME:'P21',FRAMING:'P22',SUBMISSION_FORMAT:'P23'};
const SCRIPT_ITEMS={'扩写幅度':'S10','预计时长':'S01','无对白要求':'S02','开场节奏':'S03','台词长度':'S04','角色与设定库一致':'S05','场景数量':'S06'};

// 需要大模型或人来判断的部分，机器检查通过后只看这些。
const JUDGED={
  director:['制式与画幅是否贴合原稿核心卖点与观看场景','构图铁律与禁止项是否足以防止平铺居中与无动机推拉','光影弧线与色彩反差是否具体到光源方向与明暗宽容度','人物导演定位（正反派、心理动作转译表与表演禁项）是否紧扣剧本冲突且足够差异化'],
  script:['故事因果是否成立','开场是否建立期待、结尾是否完成本集任务','人物声音和口语感','关键动作能否被拍出来'],
  assets:['设定图是否符合文字描述（见 review 手册的图片规则）','角色之间是否容易混淆','写实项目：场景有没有用到一半的东西和说得出来历的磨损，人物有没有皮肤纹理和不对称的长相特征'],
  storyboard:['连场分组后，是否需要按动作、证据和反应细分段内画面；各切点是否有明确的叙事作用，时长是否容得下原对白','每个剧情转折是否落到看得见的镜头','镜头是否必要、景别是否服务信息','同场相邻机位是相同还是明显拉开','同场各镜的主光是否来自同一光源','人物手上的事和情绪起落是否随剧情变化，而不是每镜一样'],
  prompt:['动作句是否可拍、先后是否清楚','首帧是否是稳定可画的瞬间','写实项目：首帧有没有写摄影机在哪、暗部落在哪，表情幅度是否过大'],
  gate:Object.entries(GATE_CHECKS).flatMap(([gate,items])=>items.map(([id,question])=>GATE_LABELS[gate]+' '+id+'：'+question)),
  cut:[shotTimingGuide,'切点是否落在动作进行中','情绪和节奏是否连贯（须播放）'],
};
const LLM_POLICY={
  director:'机器检查先核对目标画幅与当前出图/出片模型路由的兼容性；未命中阻断即可提交给作者确认并自动同步画幅。',
  script:'机器检查有阻断时不调用剧本质检模型，先按清单修改。发给质检模型的完整请求与上次相同时结论直接复用，要重新质检传 force。',
  assets:'本环节不调用大模型；设定图按 review 手册核对。',
  storyboard:'机器检查有阻断时不启动纸上排演和提示词质检。只改了几镜时，MCP 调用传上次回执的 fingerprint 作 since，只复查改过的镜头和相邻接缝，见 facts.changed。',
  prompt:'facts 里的口播时长、计费秒数、出片路线和当集造型锁定词直接取用，不必让模型估算。',
  gate:'机器规则先行：节拍数、出镜名单、支撑与手脚、声音约定都由服务器判定，不调用模型。gates.text.required 为 true 的镜头（接触、多人接戏、连场、被退回过、已出过两条片），对剧本和全场统筹的部分用 preview_shot_gate 领取逐项清单，判断后用 submit_shot_gate 提交；其余镜头没有阻断就直接出片；内容没变时已通过的结论一直有效。出片前只有这一道文字关，过关后直接提交视频，视频就绪即可交付。',
  cut:'本环节的测量全部在本机完成。剪短建议可直接用于 trim，不必再让模型看一遍。',
  project:'汇总只读已有结果，不调用模型。',
};

const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,16);
const need=(value,label)=>{ if (!value) throw bad('缺少'+label); return value; };
const assetList=input=>Array.isArray(input.assets) ? input.assets : [];

function finish(stage,findings,facts,inputs,extra={}) {
  const blocked=findings.filter(f=>f.level==='block').length, advised=findings.length-blocked;
  return {stage,version:STAGE_KIT_VERSION,fingerprint:fingerprint([STAGE_KIT_VERSION,inputs]),...extra,findings,facts,
    llm:{skip:blocked>0,policy:LLM_POLICY[stage],judged:JUDGED[stage] || []},
    summary:blocked ? blocked+' 项阻断，先修正再送审或调用模型'+(advised?'；另有 '+advised+' 项建议':'') : advised ? advised+' 项建议，逐条核对后可继续' : '机器检查未发现问题'};
}

const NEGATED_CLAUSE=/(?:不|避免|严禁|禁止|无需|别用|不要|不可|非)[^，。；;\n]{0,16}/gu;
const CONFLICT_PATTERNS={
  '16:9':/(?:9\s*[:：]\s*16|竖屏|竖构图|竖版)/gu,
  '21:9':/(?:9\s*[:：]\s*16|竖屏|竖构图|竖版)/gu,
  '9:16':/(?:16\s*[:：]\s*9|21\s*[:：]\s*9|2\.3[59]\s*[:：]\s*1|横屏|横构图|电影宽银幕|变形宽银幕)/gu,
  '1:1':/(?:9\s*[:：]\s*16|16\s*[:：]\s*9|21\s*[:：]\s*9|竖屏|竖构图|横屏|横构图)/gu,
};
function normalizeRatioToken(raw) {
  const s=String(raw || '').trim().toLowerCase().replace(/\s+/g,'');
  if (!s) return null;
  if (s==='9:16'||s==='portrait') return '9:16';
  if (s==='16:9'||s==='landscape') return '16:9';
  if (s==='21:9'||s==='2.39:1'||s==='2.35:1'||s==='cinema_21_9') return '21:9';
  if (s==='1:1'||s==='square') return '1:1';
  return null;
}
function aspectConflictWords(text,director) {
  const ratio=normalizeRatioToken(director?.format?.aspect_ratio);
  const re=ratio && CONFLICT_PATTERNS[ratio];
  if (!re || !text) return [];
  const raw=String(text).replace(NEGATED_CLAUSE,'');
  const hits=[];
  for (const m of raw.matchAll(new RegExp(re.source,'gu'))) {
    const before=raw.slice(Math.max(0,m.index-8),m.index);
    if (/多视图|三视图/.test(before)) continue;
    if (!hits.includes(m[0])) hits.push(m[0]);
  }
  return hits;
}
function extractSupportedRatios(entry) {
  if (!entry || typeof entry!=='object') return null;
  const candidate=entry.supportedRatios ?? entry.ratios ?? entry.imgRatio ?? entry.videoRatio ?? null;
  if (Array.isArray(candidate) && candidate.length) {
    const normList=candidate.map(normalizeRatioToken).filter(Boolean);
    return normList.length ? normList : null;
  }
  if (typeof candidate==='string' && candidate.trim()) {
    const normList=candidate.split(/[,，/\s|]+/).map(normalizeRatioToken).filter(Boolean);
    return normList.length ? normList : null;
  }
  return null;
}
function modelRatioIssues(director,routing) {
  const ratio=normalizeRatioToken(director?.format?.aspect_ratio);
  if (!ratio || !routing || typeof routing!=='object') return [];
  const issues=[];
  for (const [cap,label] of [['image','出图模型'],['video','视频模型']]) {
    const resolved=routing[cap];
    const meta=resolved?.model || resolved?.route || resolved || null;
    const supported=extractSupportedRatios(meta);
    if (supported && !supported.includes(ratio)) {
      const name=meta?.name || meta?.id || meta?.modelHint || meta?.capabilityId || label;
      issues.push({
        cap,
        detail:`${label}（${name}）声明仅支持画幅 ${supported.join('、')}，不支持导演设定的 ${ratio}`,
        fix:`切换支持 ${ratio} 的${label}，或在导演设定里将画幅调整为 ${supported.join(' / ')}`
      });
    }
  }
  return issues;
}
const FIXED_CAMERA=/^(?:固定|静止|三脚架|不动|锁定|fixed|static)$/iu;
function lightDirectionOf(lightStr) {
  const raw=String(lightStr || '').trim();
  if (!raw) return null;
  if (/反打|正打|过肩/.test(raw)) return null;
  if (/左(?:侧|边|墙|方|上|下)?(?:窄?窗|门|光)?|from\s*left/iu.test(raw)) return 'left';
  if (/右(?:侧|边|墙|方|上|下)?(?:窄?窗|门|光)?|from\s*right/iu.test(raw)) return 'right';
  return null;
}
const LIGHT_CHANGE_REASON=/开灯|关灯|熄灯|点亮|点火|熄灭|停电|拉窗帘|推门|走出|进屋|云遮|乌云|闪电|日落|天黑|反打|正打|过肩|切视角|转场/u;
// “35-40秒”“1分30秒”“2分钟”都读成秒数区间。
function parseRuntimeRange(str) {
  const raw=String(str || '').trim();
  if (!raw) return null;
  const clock=/(\d+)\s*分钟?\s*(\d+)\s*秒/.exec(raw);
  if (clock) { const n=Number(clock[1])*60+Number(clock[2]); return [n,n]; }
  const range=parseAvgShotDurationRange(raw);
  if (!range) return null;
  const scale=/分钟|分(?!镜)/.test(raw) && !/秒/.test(raw) ? 60 : 1;
  return [range[0]*scale,range[1]*scale];
}
function parseAvgShotDurationRange(str) {
  const raw=String(str || '').trim();
  if (!raw) return null;
  const range=/(\d+(?:\.\d+)?)\s*[-–—~～到至]\s*(\d+(?:\.\d+)?)/.exec(raw);
  if (range) return [Number(range[1]),Number(range[2])];
  const single=/(\d+(?:\.\d+)?)/.exec(raw);
  if (single) { const n=Number(single[1]); return [n,n]; }
  return null;
}

const stripQuotedDialogue = text => String(text || '').replace(/[“"「][^”"」]*[”"」]/gu, '');
const ABSTRACT_PSYCH_RE = /(?:内心挣扎|心如死灰|心神不宁|杀气腾腾|若有所思|暗中盘算|内心|心里|心中|暗自|心想|心虚地?|愧疚地?)/gu;
const PHYSICAL_CUE_RE = /手|指|眼|看|盯|站|坐|蹲|跪|握|拿|抓|推|拉|停|转|低头|抬眼|吞咽|肩|背/;

function characterDirByName(director) {
  const map = new Map();
  for (const c of director?.character_direction || []) {
    if (c?.name) map.set(String(c.name).trim(), c);
  }
  return map;
}

// ---------- 导演设定 ----------
function inspectDirector({director=null,routing=null,assets=[],outline=null,project=null}={}) {
  if (!director) return finish('director',[],{hasDirector:false},[null]);
  const findings=[];
  const budget=project ? creativeBrief(project).runtime : null;
  const add=(id,detail,fix)=>findings.push({...rule('director',id),...(id==='D09' && budget?.from && {level:'warn'}),detail,...(fix?{fix}:{})});
  for (const issue of modelRatioIssues(director,routing)) add('D02',issue.detail,issue.fix);

  if (budget) {
    const stated=parseRuntimeRange(director.format?.target_runtime);
    const middle=stated ? (stated[0]+stated[1])/2 : null;
    if (middle==null) add('D09','format.target_runtime 还没有写片长，片长预算是 '+budget.label,budget.from ? '按内容决定片长。' : '按交付要求填写目标片长，'+budget.label);
    else if (budget.upperOnly ? stated[1]>budget.max : middle<budget.min*0.9 || middle>budget.max*1.1) add('D09','导演设定的片长是「'+director.format.target_runtime+'」，片长预算是 '+budget.label,budget.from ? '估时供参考，可保留当前安排。' : '核对 format.target_runtime 与交付要求，'+budget.label);
    const avg=parseAvgShotDurationRange(director.format?.avg_shot_duration);
    if (avg && budget.max<=60 && avg[0]>4) add('D10','片长预算只有 '+budget.label+'，平均镜长却定为「'+director.format.avg_shot_duration+'」','可结合表演和信息量判断是否保留长镜头');
  }
  const chars = Array.isArray(director.character_direction) ? director.character_direction : [];
  const facts={
    hasDirector:true,
    mode:director.format?.mode ?? null,
    aspectRatio:director.format?.aspect_ratio ?? null,
    avgShotDuration:director.format?.avg_shot_duration ?? null,
    forbiddenMoves:Array.isArray(director.cinematography?.forbidden_moves) ? director.cinematography.forbidden_moves.length : 0,
    characterCount:chars.length,
    stances:chars.map(c => ({ name: c.name, stance: c.stance })),
  };
  return finish('director',findings,facts,[director.format?.aspect_ratio,routing?.image?.model?.id,routing?.video?.model?.id,chars.length,outline?.episodes?.length ?? 0,assets.length]);
}

// ---------- 剧本 ----------
function inspectScript({project={},episode,assets:given}) {
  const ep=need(episode,'这一集（episode）'), assets=given || [];
  const script=String(ep.script || '');
  const findings=[];
  const add=(id,detail,fix,extra={})=>findings.push({...rule('script',id),detail,...(fix?{fix}:{}),...extra});
  const lines=script.split('\n').map(l=>l.trim()).filter(Boolean);
  for (const check of checkScript(script,assets,creativeBrief(project,ep.no))) {
    const id=SCRIPT_ITEMS[check.item];
    if (id && check.pass===false) add(id,check.comment);
  }
  const sceneNames=new Set(assets.filter(a=>a.type==='scene').map(a=>a.name));
  const scenes=[];
  for (const line of lines) {
    const head=/^【场景[^】]*】\s*(.*)$/.exec(line);
    // 标题写的是“地点 · 时间 · 内/外”，只有第一段是场景名。
    if (head) scenes.push({name:head[1].split(/\s*[·•・|｜，,]\s*|\s{2,}/)[0].trim(),speakers:new Set(),lines:[]});
    else scenes.at(-1)?.lines.push(line);
    const said=DIALOGUE.exec(line);
    if (said && scenes.length) scenes.at(-1).speakers.add(said[1]);
  }
  const unknownScenes=[...new Set(scenes.map(s=>s.name).filter(n=>n && sceneNames.size && !sceneNames.has(n)))];
  if (unknownScenes.length) add('S07','这些场景名不在设定库里：'+unknownScenes.join('、'),'改用设定库里的场景原名，或先补建场景');
  scenes.forEach((scene,i)=>{
    if (scene.speakers.size>STAGE_THRESHOLDS.maxSpeakersPerScene) add('S08','场景 '+(i+1)+' 有 '+scene.speakers.size+' 个人物说台词：'+[...scene.speakers].join('、'),'拆成两场，或把次要人物的台词改成反应镜头',{scene:i+1});
  });
  const inner=lines.filter(l=>l.startsWith('△')).map(l=>/(心想|心里想|暗想|暗自|觉得|意识到|想起|回忆起|内心深处|不禁想)/.exec(l) && l).filter(Boolean);
  if (inner.length) add('S09','有 '+inner.length+' 行动作描写了看不见的心理活动，例如：'+inner[0].slice(0,40),'改成镜头拍得到的动作或表情');
  const dialogues=lines.map(l=>DIALOGUE.exec(l)).filter(Boolean);
  const facts={locked:Boolean(ep.script_locked),scenes:scenes.length,dialogueLines:dialogues.length,speakers:[...new Set(dialogues.map(d=>d[1]))]};
  return finish('script',soften(findings,ep.script_locked),facts,[script,assets.map(a=>[a.type,a.name])],{episode:ep.no,userOriginal:Boolean(ep.script_locked)});
}

// 用户原稿里的问题只作为建议，不拦提交。
const soften=(findings,locked)=>locked ? findings.map(f=>f.level==='block'?{...f,level:'warn',note:'用户原稿，仅作建议'}:f) : findings;

// ---------- 设定 ----------
// 文字规则不读图片，送审关口用它；完整检查另加图片和音色参考的测量。
function assetTextFindings(assets,episodes=[],director=null) {
  const findings=[];
  const add=(id,detail,fix,extra={})=>findings.push({...rule('assets',id),detail,...(fix?{fix}:{}),...extra});
  const ratio=normalizeRatioToken(director?.format?.aspect_ratio);
  if (ratio) {
    const conflicts=assets
      .filter(a=>a.type==='style' || a.type==='scene')
      .map(a=>[a,aspectConflictWords(a.description,director)])
      .filter(([,words])=>words.length);
    if (conflicts.length) {
      add('D01',`导演设定画幅为 ${ratio}，但`+conflicts.map(([a,words])=>`「${a.name}」出现冲突词 ${words.join('、')}`).join('；'),
        `改写或删去与 ${ratio} 冲突的画幅描述词`,{assetIds:conflicts.map(([a])=>a.id)});
    }
  }
  const seen=new Map();
  for (const a of assets) {
    const key=a.type+'/'+a.name;
    if (seen.has(key)) add('A02',({character:'角色',scene:'场景',prop:'道具'}[a.type] || a.type)+'「'+a.name+'」重复建档',undefined,{assetId:a.id});
    seen.set(key,a.id);
    if (a.type==='character') {
      if ([...appearanceOf(a)].length<STAGE_THRESHOLDS.minAppearanceChars) add('A01','角色「'+a.name+'」缺少外貌描述','写明年龄、脸型、发型、服装和固定配饰',{assetId:a.id});
      // 动物写“雄性、雌性”就是写了性别。
      else if (!genderOf(a) && !/^\s*(?:外貌：)?\s*[雄雌]性/.test(a.description || appearanceOf(a))) add('A04','角色「'+a.name+'」的描述里识别不出性别，出图和配音可能选错','在描述里写明男或女',{assetId:a.id});
      // 只写了衣服的角色，定妆照出来只能靠服装认人；换装或同款制服时就分不开。
      if ([...appearanceOf(a)].length>=STAGE_THRESHOLDS.minAppearanceChars && wearsClothes(a) && !FACE_ANCHOR.test(appearanceOf(a).replace(/发光|出发|发现|发出/g,'')))
        add('A10','角色「'+a.name+'」的外貌只写了身形和穿戴，没有脸、发型或标记','补一两个跨角度都看得出的特征写在穿戴前面：脸型、眉眼、发型和发色（写具体色，如深栗色），或痣、疤、雀斑的位置',{assetId:a.id});
    }
  }
  // 真人写实项目：空泛质量词和没有光源的场景，等出了图才发现就要重出。动画、漫画项目不查。
  if (liveAction(assets.find(a=>a.type==='style')?.description)) {
    const label={character:'角色',scene:'场景',prop:'道具'};
    const vague=assets.map(a=>[a,emptyWords(a.type==='character'?appearanceOf(a):a.description)]).filter(([,words])=>words.length);
    if (vague.length) add('A08',vague.map(([a,words])=>(label[a.type]?label[a.type]+'「'+a.name+'」':'画风')+'：'+words.join('、')).join('；')+'。模型拿到这些词会加锐、加艳，把脸修成同一种精致',emptyWordFix,{assetIds:vague.map(([a])=>a.id)});
    const unlit=assets.filter(a=>a.type==='scene' && a.description?.trim() && !namesLightSource(a.description));
    if (unlit.length) add('A09','这些场景没有写主光从哪来：'+unlit.map(a=>a.name).join('、'),'在场景描述里写明光源和它的方位：内景如“唯一的光来自左墙的窄窗”，外景写时段和太阳在哪一侧；同场各镜的 light 以它为准',{assetIds:unlit.map(a=>a.id)});
  }
  const has=(type,name)=>assets.some(a=>a.type===type && a.name===name);
  // 用户原稿里出现的名字只作建议；旁白、画外音不是角色。
  const fresh={character:new Set(),scene:new Set(),prop:new Set()}, original={character:new Set(),scene:new Set(),prop:new Set()};
  const narrator=/^(旁白|画外音|字幕|解说|OS|VO)$/i;
  for (const ep of episodes) for (const d of ep.shots || []) {
    const missing=ep.board_locked ? original : fresh;
    for (const n of d.characters || []) if (!has('character',n)) missing.character.add(n);
    if (d.scene && !has('scene',d.scene)) missing.scene.add(d.scene);
    for (const n of d.prop_refs || []) if (!has('prop',n)) missing.prop.add(n);
  }
  for (const ep of episodes) {
    for (const line of String(ep.script || '').split('\n')) {
      const said=DIALOGUE.exec(line.trim());
      if (said && !narrator.test(said[1]) && assets.some(a=>a.type==='character') && !has('character',said[1])) (ep.script_locked ? original : fresh).character.add(said[1]);
    }
  }
  for (const [type,label] of [['character','角色'],['scene','场景'],['prop','道具']]) {
    if (fresh[type].size) add('A03','剧本或分镜用到、设定库里没有的'+label+'：'+[...fresh[type]].join('、'),'用 create_asset 补建，或把稿子里的名字改成设定库原名');
    const kept=[...original[type]].filter(n=>!fresh[type].has(n));
    if (kept.length) add('A03','用户原稿用到、设定库里没有的'+label+'：'+kept.join('、'),'原稿保留不改；需要出图参考时补建设定',{level:'warn',note:'用户原稿，仅作建议'});
  }
  return findings;
}
const assetInputs=assets=>assets.map(a=>[a.type,a.name,a.description,a.image_file,a.voice_file]);
// 只看文字的设定检查，送审关口用它。
export function inspectAssetText(input={}) {
  const assets=assetList(input);
  return finish('assets',assetTextFindings(assets,input.episodes,input.director),{},assetInputs(assets));
}
// 完整检查另加图片和音色参考：measurements[assetId].image / .voice 是服务层对文件做的机器初检结果。
// 定妆照已采纳、外貌文字却没有对着这一张图核过的角色。定妆照重做后编号会变，要重新核对。
export function uncheckedLooks(assets=[], names=null) {
  return assets.filter(a=>a.type==='character' && a.image_media && a.look_from!==a.image_media && (!names || names.includes(a.name)));
}
function inspectAssets(input={}) {
  const assets=assetList(input), measured=input.measurements || {};
  const findings=assetTextFindings(assets,input.episodes,input.director);
  const add=(id,detail,fix,extra={})=>findings.push({...rule('assets',id),detail,...(fix?{fix}:{}),...extra});
  const noImage=assets.filter(a=>['character','scene'].includes(a.type) && !a.image_file);
  if (noImage.length) add('A07','还没有图片的设定：'+noImage.map(a=>a.name).join('、'));
  const unchecked=uncheckedLooks(assets);
  if (unchecked.length) add('A11','外貌文字还没对过当前定妆照：'+unchecked.map(a=>a.name+'（'+a.image_media+'）').join('、'),
    '逐个打开定妆照，把 appearance 和 costume 改成图上看得见的样子，再把 look_from 填成括号里的定妆照编号；文字和图不一致时以图为准');
  for (const a of assets.filter(a=>a.image_file)) {
    const result=measured[a.id]?.image;
    if (!result) continue;
    for (const f of result.findings || []) add('A05','「'+a.name+'」的图片：'+f.id+' '+f.detail,undefined,{assetId:a.id,...(f.level==='block'?{level:'block'}:{})});
  }
  for (const a of assets.filter(a=>a.voice_file)) {
    const result=measured[a.id]?.voice;
    if (!result) continue;
    const sound=result.facts?.audio;
    if (!result.available || !sound) add('A06','「'+a.name+'」的音色参考读不出音轨',undefined,{assetId:a.id});
    else if (sound.duration<STAGE_THRESHOLDS.voiceSample[0] || sound.duration>STAGE_THRESHOLDS.voiceSample[1] || sound.meanDb==null || sound.meanDb<-45) {
      add('A06','「'+a.name+'」的音色参考 '+sound.duration.toFixed(1)+' 秒、平均 '+(sound.meanDb ?? '静音')+' dB，推荐 3—5 秒清晰单人短句',undefined,{assetId:a.id});
    }
  }
  const facts={characters:assets.filter(a=>a.type==='character').length,scenes:assets.filter(a=>a.type==='scene').length,props:assets.filter(a=>a.type==='prop').length,
    pending:assets.filter(a=>a.status==='draft').length,
    unmeasured:assets.filter(a=>(a.image_file && !measured[a.id]?.image) || (a.voice_file && !measured[a.id]?.voice)).map(a=>a.id)};
  return finish('assets',findings,facts,assetInputs(assets));
}

// ---------- 分镜 ----------
// 镜头按镜号整理好：补 seq、characters，code 只认服务层给的布尔值。
export function boardShots(shots=[]) {
  return shots.map((s,i)=>({...s,seq:s.seq ?? i+1,characters:Array.isArray(s.characters) ? s.characters : [],code:Boolean(s.code)}));
}
// 保存回执、分镜页及审核都按当前统筹和已有素材判断可合并的镜头。hasTake 表示这一镜已有视频、历史版本、投单或正在生成。
export function storyboardMergeGroups(episode, shots, assets) {
  const items = boardShots(shots);
  const entries = planEntries(parseBlocking(episode?.blocking), items);
  const segments = items.map((shot, i) => ({...shot, scenePlan: entries[i], hasTake: Boolean(shot.hasTake)}));
  const groups = mergeAdvice(segments, episode?.script || '');
  return episode?.board_locked ? groups.map(group => ({...group, advisoryOnly:true})) : groups;
}

const quotedLine = text => text.normalize('NFKC').replace(/[’‘]/gu, "'").replace(/[“”]/gu, '"').replace(/\s+/gu, ' ').trim().toLowerCase();

// 只有定稿摘录里的对白确实跨场，才允许在这段摘录内越过场景分隔符。
function matchesSpanningExcerpt(script, shot, words) {
  const excerpt = String(shot.source_excerpt || '').trim();
  if (words.length < 2 || !excerpt.includes('【场景') || !script.includes(excerpt)) return false;
  const entries = scriptDialogue(excerpt);
  const first = entries.findIndex(Boolean);
  return first >= 0 && entries.indexOf(null, first) >= 0 &&
    matchesDialogue(entries.filter(Boolean), shot.speaker, words);
}

// These are the same findings used for stage inspection and saved draft receipts.
export function storyboardBlockers(shots, assets, scriptText) {
  const found = boardReadiness(shots, assets, scriptText).blockers.map(issue => ({
    id: READINESS[issue.code], seq: issue.seq, detail: issue.message
  }));
  const script = norm(scriptText);
  if (!script) return found;
  const dialogue = scriptDialogue(scriptText);
  // 没按“角色：原话”排版的原稿，仍在正文中查找；一旦有明确的说话人，不能拿动作描写或他人的台词顶替。
  const attributed = dialogue.some(Boolean);
  const prose = attributed ? '' : norm(stripStageNotes(scriptText));
  for (const shot of shots) {
    if (!shot.line?.trim()) continue;
    const quotes = isBatch(shot.video_prompt) ? batchQuotes(shot.video_prompt) : [];
    const promptMatches = !quotes.length || quotedLine(quotes.join(' ')) === quotedLine(shot.line);
    const words = quotes.length ? quotes : [shot.line];
    const line = norm(shot.line), plain = norm(stripStageNotes(shot.line));
    const scriptMatches = attributed
      ? matchesDialogue(dialogue, shot.speaker, words) || matchesSpanningExcerpt(scriptText, shot, words)
      : (line && script.includes(line)) || (plain && prose.includes(plain));
    if (promptMatches && scriptMatches) continue;
    const name = normSpeaker(shot.speaker);
    const references = dialogue.filter(Boolean);
    const actual = references.find(d => plain && norm(stripStageNotes(d.text)) === plain);
    const sameSpeaker = references.filter(d => d !== actual && normSpeaker(d.speaker) === name);
    const samples = (actual ? [actual, ...sameSpeaker] : sameSpeaker).slice(0, 3).map(d => d.speaker + '：「' + d.text.slice(0, 48) + '」');
    const refHint = samples.length ? '；剧本参考：' + samples.join(' / ') : '';
    const conflict = !promptMatches ? '连场对白与台词栏不一致' : '分镜对白与剧本的说话人或原句不一致';
    const extracted = quotes.length ? '｜连场提取：「' + quotes.join(' ').slice(0, 96) + '」' : '';
    found.push({id:'B11', seq:shot.seq,
      detail:conflict + '（分镜台词：' + (shot.speaker || '未指定说话人') + '「' + shot.line.slice(0, 48) + '」' + extracted + refHint + '）',
      fix:!promptMatches ? '把连场各段的台词按先后顺序写入台词栏，逐句核对标点。' : '核对说话人和剧本原句。若是有意改词，可请导演确认保留改动。'});
  }
  return found;
}
const NEGATED_PREFIX = /(?:无|没有|别|勿|不|非|避免|禁止|严禁|不可|不得|去掉|不要|不加|不用|不写)[^，。；、\s]{0,6}$/;
export function redlineViolations(shots = [], redlines = []) {
  const bans = [];
  for (const line of Array.isArray(redlines) ? redlines : []) {
    for (const m of String(line || '').matchAll(/(?:全程)?(?:严禁|禁止|不得出现|不可出现|不要出现|不能出现|不能有)(?:任何)?([\u4e00-\u9fa5A-Za-z0-9]{2,16})/gu)) {
      const term = m[1].trim();
      if (term && !bans.some(b => b.term === term)) bans.push({ term, redline: String(line).trim() });
    }
  }
  if (!bans.length) return [];
  const hits = [];
  for (const s of shots) {
    const raw = [s.action, s.image_prompt, s.video_prompt, s.last_frame_prompt].filter(Boolean).join('。');
    if (!raw) continue;
    for (const { term, redline } of bans) {
      const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const matched = [...raw.matchAll(new RegExp(esc, 'gu'))].some(h => !NEGATED_PREFIX.test(raw.slice(Math.max(0, h.index - 8), h.index)));
      if (matched) hits.push({ seq: s.seq, term, redline });
    }
  }
  return hits;
}

function inspectStoryboard({project={},episode,shots:given,assets:list,videoModel,redlines=[],director=null,routing=null,batchPolicy=null}) {
  const ep=need(episode,'这一集（episode）'), assets=list || [], script=String(ep.script || '');
  const effectiveBatchPolicy = batchPolicy ?? project?.batchPolicy ?? 'auto';
  const shots=boardShots(given);
  const findings=[];
  const add=(id,seq,detail,fix,extra)=>findings.push({...rule('storyboard',id),...extra,...(seq?{seq,shotId:shots.find(s=>s.seq===seq)?.id ?? null}:{}),detail,...(fix?{fix}:{})});
  for (const f of storyboardBlockers(shots,assets,script)) add(f.id,f.seq,f.detail,f.fix);
  const risks=boardRisks(shots,assets), advice=checkBoard(shots,assets,{maxSeconds:segmentLimit(videoModel),skipFramingRun:Boolean(director)});
  for (const [seq,list] of Object.entries(advice)) for (const text of list) add(risks[seq]?.includes(text)?'B20':'B21',Number(seq),text);
  // 同场同机位却写成独立设计首帧：另画一张图，人物配饰和光线容易与上一镜对不上。
  for (const [i,s] of shots.entries()) if (i && !s.code && s.first_frame_source==='independent' && sameSetup(shots[i-1],s)) add('B21',s.seq,'与镜头 '+shots[i-1].seq+' 同场同机位，首帧却写成独立设计','把 first_frame_source 改为 previous_tail，直接用上一镜的实际尾帧');
  // 接上一镜尾帧的镜头，起幅就是那张尾帧：文字里的地点、人物或光线与上一镜不同，图和文字会互相打架。
  for (const [i,s] of shots.entries()) {
    if (s.code || s.first_frame_source!=='previous_tail') continue;
    const before=shots[i-1], clash=[], light=x=>String(x?.light || '').trim().replace(/[。.]$/,'');
    if (!before) clash.push('前面没有镜头可接');
    else {
      if (before.scene!==s.scene) clash.push('场景从「'+before.scene+'」换成了「'+s.scene+'」');
      const cast=s.characters || [], earlier=before.characters || [];
      if (cast.length && earlier.length && !cast.some(name=>earlier.includes(name))) clash.push('与镜头 '+before.seq+' 没有共同人物');
      if (light(before) && light(s) && light(before)!==light(s)) clash.push('光线写得与镜头 '+before.seq+' 不同');
    }
    if (clash.length) add('B21',s.seq,'首帧来源是上一镜尾帧，但'+clash.join('，')+'，尾帧画面会与本镜文字冲突','确实接着上一镜拍就把场景、人物和光线写成与上一镜一致，文字只写从尾帧往后的动作；换了地点、人物或光线就把 first_frame_source 改为 independent');
  }
  // 全场统筹：多人场景有没有登记谁在场、朝向、支撑和双手；镜头起幅有没有与它矛盾。
  const scenePlan=parseBlocking(ep.blocking);
  const plan=planFindings(scenePlan,shots);
  for (const f of plan.findings) add(f.kind==='shot'?'B25':'B24',f.seq,f.detail,f.fix);
  // 场景一致：定版视图、每镜选的机位和场景锁定词。
  for (const f of sceneFindings(shots,assets)) add(f.id,f.seq,f.detail,f.fix);
  // 连场：单镜精品模式（force_single）尊重首帧即实拍与剪辑造演技，不强制 B28 合并。
  const entries=planEntries(scenePlan,shots);
  const segments=shots.map((shot,i)=>({...shot,scenePlan:entries[i],hasTake:Boolean(shot.hasTake)}));
  if (effectiveBatchPolicy !== 'force_single') {
    for (const f of storyboardMergeGroups(ep,shots,assets)) add('B28',f.seq,f.detail,f.fix);
  }
  for (const f of handoffAdvice(segments)) add('B29',f.seq,f.detail,f.fix);
  for (const [i,s] of segments.entries()) {
    if (!i || s.code || s.code_template || s.first_frame_source!=='independent') continue;
    const before=segments[i-1];
    if (sameSetup(before,s) || before.code || before.code_template || !sameRun(before,s)) continue;
    const cast=s.characters || [], earlier=before.characters || [];
    if (cast.some(name=>earlier.includes(name))) {
      add('B31',s.seq,'与镜头 '+before.seq+' 同场连续且有共同人物，首帧却写成 independent','同场换景别/角度请把 first_frame_source 改为 previous_reference（同机位用 previous_tail）；确实跳时或转场请在 continuity_state.cut_reason 写明原因');
    }
  }
  // 谁开口：提交稿里台词前最近的角色名不是说话人，模型会让别人开口。
  const castNames=assets.filter(a=>a.type==='character').map(a=>a.name);
  for (const s of shots) if (!s.code) for (const f of speakerFindings(s,castNames)) add('B30',s.seq,speakerDetail(f),speakerFix);
  for (const v of redlineViolations(shots, redlines)) add('B21', v.seq, `触碰项目红线「${v.redline}」（出现「${v.term}」）`, '核对命中语境与用户约定，误报可原样保留。',{userConstraint:true});
  // 导演协同检查：画幅词互斥（D01）、模型兼容（D02）、景别运镜单调性（D03）、同场光向连贯（D04）、平均镜长偏差（D05）。
  if (director) {
    const targetRatio=normalizeRatioToken(director.format?.aspect_ratio);
    if (targetRatio) {
      for (const s of shots) {
        const words=aspectConflictWords([s.action,s.image_prompt,s.video_prompt,s.last_frame_prompt].filter(Boolean).join('。'),director);
        if (words.length) add('D01',s.seq,`导演设定画幅为 ${targetRatio}，但本镜出现了冲突词 ${words.join('、')}`,`改写或删除与 ${targetRatio} 冲突的画幅描述词`);
      }
    }
    for (const issue of modelRatioIssues(director,routing)) add('D02',0,issue.detail,issue.fix);
    const avgRange=parseAvgShotDurationRange(director.format?.avg_shot_duration);
    const activeShots=shots.filter(s=>!s.code && !s.code_template);
    if (avgRange && activeShots.length>=2) {
      // 平均镜长按观众看到的画面算：一条连场里有几个画面就算几个镜头。
      const cuts=activeShots.reduce((sum,s)=>sum+(batchView(s)?.count || 1),0);
      const avg=activeShots.reduce((sum,s)=>sum+(Number(s.duration)||0),0)/cuts;
      if (avg<avgRange[0]*0.7 || avg>avgRange[1]*1.3) {
        add('D05',0,`本集平均镜长 ${avg.toFixed(1)} 秒，偏离导演设定目标（${director.format.avg_shot_duration}）超过 30%`,'检查是否需要合并连场或拆分节奏过于拖沓/零碎的镜头');
      }
    }
  }
  // D03：连续 >= 3 镜完全相同的景别或同一种非固定运镜。
  let framingRun=[], cameraRun=[];
  const flushFraming=()=>{ if (framingRun.length>=3) add('D03',framingRun[0].seq,`镜头 ${framingRun.map(x=>x.seq).join('、')} 连续 ${framingRun.length} 镜使用相同景别「${framingRun[0].framing}」，画面容易平铺单调`,'按叙事信息拉开景别变化（如全景交代关系后切近景或特写）'); framingRun=[]; };
  const flushCamera=()=>{ if (cameraRun.length>=3) add('D03',cameraRun[0].seq,`镜头 ${cameraRun.map(x=>x.seq).join('、')} 连续 ${cameraRun.length} 镜重复使用同一种运镜「${cameraRun[0].camera}」`,'对无需运动的镜次改用固定机位，或结合调度调整运镜方式'); cameraRun=[]; };
  for (const s of shots) {
    const f=String(s.framing || '').trim();
    const isCut=Boolean(s.video_prompt && /切镜/.test(s.video_prompt));
    if (f && !isCut && (!framingRun.length || framingRun[0].framing===f)) framingRun.push(s);
    else { flushFraming(); framingRun=f && !isCut ? [s] : []; }
    const cam=String(s.camera || '').trim();
    if (cam && !FIXED_CAMERA.test(cam) && (!cameraRun.length || cameraRun[0].camera===cam)) cameraRun.push(s);
    else { flushCamera(); cameraRun=cam && !FIXED_CAMERA.test(cam) ? [s] : []; }
  }
  flushFraming();
  flushCamera();
  // D04：同场相邻镜头 light 主光左右方位突转且无剧情/机位原因。
  for (let i=1;i<shots.length;i++) {
    const prev=shots[i-1], curr=shots[i];
    if (!prev.scene || prev.scene!==curr.scene) continue;
    const reasonText=[curr.framing,curr.camera,curr.action,curr.light,curr.video_prompt].filter(Boolean).join('。');
    if (LIGHT_CHANGE_REASON.test(reasonText)) continue;
    const s1=lightDirectionOf(prev.light), s2=lightDirectionOf(curr.light);
    if (s1 && s2 && s1!==s2) {
      add('D04',curr.seq,`同场「${curr.scene}」第 ${curr.seq} 镜主光方位从上一镜的${s1==='left'?'左侧':'右侧'}变为${s2==='left'?'左侧':'右侧'}，但未见反打或光源变化说明`,'如非正反打对调机位，请保持同一场戏的主光方向一致，并在 action/light 写明开关灯或转角原因');
    }
  }
  // 表现力四栏：整集都没填时只提示一次，免得旧分镜每镜刷一条。
  const gaps=shots.map(s=>[s.seq,expressionGaps(s)]).filter(([,list])=>list.length);
  const models=shots.filter(s=>!s.code && !s.code_template);
  const unfilled=models.filter(s=>!['light','camera_reason','business','emotion'].some(key=>s[key]?.trim()));
  const expressionFix='按剧情补写这四栏，用 update_shot 提交（字段 light、camera_reason、business、emotion）';
  if (models.length>1 && unfilled.length===models.length) add('B22',0,'本集 '+models.length+' 个模型镜头都还没有填写主光方向与来源、运镜动机、人物手上的事、情绪起点与落点',expressionFix);
  else for (const [seq,list] of gaps) add('B22',seq,list.join('；'),expressionFix);
  const used=norm(shots.map(s=>stripStageNotes(s.line)).join(''));
  // 一句台词可以按标点拆到相邻镜头，逐段都排进去就算已覆盖。
  const covered=original=>{
    const text=stripStageNotes(original);
    const parts=text.split(/[。！？!?，,；;…]+/u).map(norm).filter(Boolean);
    return used.includes(norm(text)) || parts.length>1 && parts.every(part=>used.includes(part));
  };
  const dropped=script.split('\n').map(l=>DIALOGUE.exec(l.trim())).filter(Boolean).filter(d=>norm(d[2]) && !covered(d[2]));
  if (shots.length && dropped.length) add('B12',0,'剧本里有 '+dropped.length+' 句台词没有排进镜头，例如：'+dropped[0][1]+'「'+dropped[0][2].slice(0,30)+'」','补进对应镜头，或确认已由作者删去');
  const total=shots.reduce((sum,s)=>sum+(Number(s.duration) || 0),0);
  const runtime=creativeBrief(project,ep.no).runtime;
  if (runtime && shots.length && (total<runtime.min || total>runtime.max)) add('B13',0,'分镜合计 '+total+' 秒，片长预算 '+runtime.label,
    runtime.from ? '估算只供参考，按表演与叙事需要决定片长。' : '核对交付时长和原稿覆盖范围。', runtime.from ? {level:'warn',creativeAdvice:true} : {});
  const seams=shots.slice(1).filter((s,i)=>s.scene===shots[i].scene).length;
  const billed=billedSecondsFor(videoModel);
  const facts={locked:Boolean(ep.board_locked),shots:shots.length,totalSeconds:total,billedSeconds:shots.filter(s=>!s.code).reduce((sum,s)=>sum+billed(s.duration),0),
    sameSceneSeams:seams,runtime:runtime?.label || null,scenePlan:{scenes:scenePlan.length,needed:plan.needed,tool:'get_blocking'},sceneLook:sceneOverview(shots,assets),
    perShot:shots.map(s=>({seq:s.seq,shotId:s.id ?? null,route:s.code?'code':'model',duration:s.duration,...(s.line?{speechSeconds:Number(estimateSpeech(s.line).seconds.toFixed(1)),speechMode:speechMode(s)}:{}),plannedCut:hasPlannedCut(s),fingerprint:fingerprint(shotText(s))}))};
  return finish('storyboard',soften(findings,ep.board_locked),facts,[script,shots.map(shotText),assets.map(a=>[a.type,a.name,a.type==='scene'?[a.description,a.image_file,a.status]:0]),...(scenePlan.length?[scenePlan]:[])],{episode:ep.no,userOriginal:Boolean(ep.board_locked)});
}

// ---------- 提示词与出片前 ----------
// seq 只查单镜；videoReady 为 false 表示项目缺少可用视频配置（P11）。
function inspectPrompt({episode,shots:given,assets:list,videoModel,videoReady=true,seq,extraFindings,redlines=[],director=null,firstFrameEnabled=false}) {
  const ep=need(episode,'这一集（episode）'), assets=list || [];
  const all=boardShots(given);
  if (seq!=null && !all.some(s=>s.seq===seq)) throw bad('本集没有镜头 '+seq);
  const report=episodePreflight(ep,all,assets,{videoReady,maxSeconds:segmentLimit(videoModel),extraFindings});
  const items=all.filter(s=>seq==null || s.seq===seq);
  const billed=billedSecondsFor(videoModel);
  const findings=[];
  const add=(id,s,detail,fix,level)=>findings.push({...rule('prompt',id),...(level?{level}:{}),seq:s.seq,shotId:s.id ?? null,detail,...(fix?{fix}:{})});
  const size=text=>[...String(text || '').trim()].length;
  const perShot=[], grouped={P01:[],P02:[],P03:[],P05:[],P06:[],P07:[]};
  const live=liveAction(assets.find(a=>a.type==='style')?.description);
  for (const s of items) {
    const pre=report.shots.find(x=>x.seq===s.seq);
    for (const f of pre.findings) {
      // 排镜建议在分镜环节已列出，这里不重复。
      if (f.severity==='info' || f.code==='BOARD_RULE') continue;
      add(PREFLIGHT[f.code] || 'P10',s,f.message,f.fix,f.severity==='blocker'?'block':'warn');
    }
    if (!s.code && pre.route!=='existing') {
      const frame=size(s.image_prompt), body=size(s.video_prompt), submitted=s.video_prompt?.startsWith(submissionMark);
      if (frame>promptLimits.firstFrame[1]) grouped.P01.push(s.seq+'（'+frame+' 字）');
      if (!body) add('P04',s,'模型镜头还没有画面描述','用 set_shot_prompt 写入，或让提示词导演补写');
      else if (!submitted && body>videoPromptCap(s.duration)) grouped.P02.push(s.seq+'（'+body+' 字，上限 '+videoPromptCap(s.duration)+'）');
      // 台词里的词不算；只看写给模型的画面描述。
      const vague=live ? emptyWords([s.image_prompt,s.video_prompt].filter(Boolean).join('。').replace(/[“"「][^”"」]*[”"」]/gu,'')) : [];
      if (vague.length) grouped.P05.push(s.seq+'（'+vague.join('、')+'）');
      const written=[s.image_prompt,s.video_prompt].filter(Boolean).join('。');
      const unseen=unseenWords(written);
      if (unseen.length) grouped.P07.push(s.seq+'（'+unseen.join('、')+'）');
      // 提交稿的否定句另有“全稿最多两处”的规则，这里只看按字段交稿的。
      const negative=submitted ? [] : negativePhrases(written);
      if (negative.length) grouped.P06.push(s.seq+'（'+negative.join('、')+'）');
      if (!submitted) {
        const plain=[s.image_prompt,s.video_prompt].filter(Boolean).join('。').replace(/[“"「][^”"」]*[”"」]/gu,'');
        const pronoun=/(?<![其])[他她它](?!们?人)/u.exec(plain);
        if (pronoun && (s.characters || []).length>1) grouped.P03.push(s.seq+'（'+pronoun[0]+'）');
      }
      for (const bug of promptBugIssues(s)) add('P08', s, bug);
      for (const v of redlineViolations([s], redlines)) add('P09', s, `提示词触碰项目红线「${v.redline}」（出现「${v.term}」）`, '按项目红线删除或改写该内容');
      if (director) {
        const conflict=aspectConflictWords(written,director);
        if (conflict.length) add('D01', s, `与导演设定画幅（${director.format?.aspect_ratio}）冲突，提示词出现「${conflict.join('、')}」`, '改为匹配导演设定的构图或删去冲突画幅词');
      }
    }
    perShot.push({seq:s.seq,shotId:s.id ?? null,route:pre.route,billedSeconds:s.code?0:billed(s.duration),
      ...(s.line?{speechSeconds:Number(estimateSpeech(s.line).seconds.toFixed(1)),speechMode:speechMode(s)}:{}),
      looks:Object.fromEntries((s.characters || []).map(n=>[n,assets.find(a=>a.type==='character' && a.name===n)]).filter(([,a])=>a).map(([n,a])=>[n,lockFor(a,ep.no)])),
      fingerprint:fingerprint([shotText(s),s.image_file ?? null])});
  }
  // 同一类字数和指代词问题合成一条，列出镜号。
  const together=(id,detail,fix)=>grouped[id].length && findings.push({...rule('prompt',id),detail:'镜头 '+grouped[id].join('、')+'：'+detail,fix,seqs:grouped[id].map(x=>parseInt(x))});
  together('P01','首帧描述超过 '+promptLimits.firstFrame[1]+' 字','只写第一帧看得见的主体、机位、姿态和光线');
  together('P02','画面描述超过按镜长算的字数上限（每秒约 '+promptLimits.videoPerSecond+' 字）','几秒的镜头只装得下几件事：删去与本镜无关的描述，或核对时长');
  together('P03','多人镜头的描述里用了指代词，模型分不清指谁','换成设定库里的角色名');
  together('P05','提示词里有空泛质量词，模型会加锐、加艳，把脸修成同一种精致',emptyWordFix);
  together('P06','画面描述用了否定写法，请写出观众应当看到的状态',negativeFix);
  together('P07','提示词里有看不见的氛围词，模型画不出来',unseenFix);
  const facts={shots:perShot.length,toGenerate:perShot.filter(p=>p.route==='model').length,billedSeconds:perShot.filter(p=>p.route==='model').reduce((sum,p)=>sum+p.billedSeconds,0),perShot};
  return finish('prompt',findings,facts,[items.map(s=>[shotText(s),s.image_file ?? null,s.videoStatus ?? null]),assets.map(a=>[a.type,a.name,a.status,a.image_file])],{episode:ep.no});
}

// ---------- 剪辑 ----------
// 每镜的 measured 是服务层对当前视频做的机器初检结果；没有可用视频的镜头传 null。
function inspectCut({project={},episode,shots:given}) {
  const ep=need(episode,'这一集（episode）');
  const rows=boardShots(given);
  const findings=[];
  const add=(id,row,detail,fix,extra={})=>findings.push({...rule('cut',id),...(row?{seq:row.seq,shotId:row.id ?? null}:{}),detail,...(fix?{fix}:{}),...extra});
  const perShot=[], absent=[];
  let previous=null;
  for (const row of rows) {
    const result=row.measured;
    if (!result) {
      absent.push(row.seq);
      previous=null;
      continue;
    }
    const item={seq:row.seq,shotId:row.id ?? null,status:row.videoStatus ?? null,scene:row.scene,facts:result.facts};
    if (result.available) {
      for (const f of result.findings || []) add('C02',row,f.id+' '+f.detail,undefined,f.level==='block'?{level:'block'}:{});
      const view=result.facts.video, length=view.duration;
      const head=(view.freezeIntervals || []).find(([a,b])=>a<=.05 && b-a>=STAGE_THRESHOLDS.edgeFreeze && b<length-.3);
      const tail=(view.freezeIntervals || []).find(([a,b])=>b>=length-.05 && b-a>=STAGE_THRESHOLDS.edgeFreeze && a>.3);
      if (!row.line && (head || tail)) {
        item.trim={from:head?Number(head[1].toFixed(2)):0,to:tail?Number(tail[0].toFixed(2)):Number(length.toFixed(2))};
        add('C04',row,(head?'开头 0—'+head[1].toFixed(2)+' 秒静止':'')+(head&&tail?'，':'')+(tail?'结尾 '+tail[0].toFixed(2)+'—'+length.toFixed(2)+' 秒静止':''),'合成时只保留 '+item.trim.from+'—'+item.trim.to+' 秒；下一镜要接的停点须保留到切出');
      }
      if (previous?.facts?.audio?.meanDb!=null && result.facts.audio?.meanDb!=null) {
        const step=Math.abs(previous.facts.audio.meanDb-result.facts.audio.meanDb);
        if (step>=STAGE_THRESHOLDS.loudnessStep) add('C03',row,'镜头 '+previous.seq+' 平均 '+previous.facts.audio.meanDb+' dB，镜头 '+row.seq+' 平均 '+result.facts.audio.meanDb+' dB，相差 '+step.toFixed(1)+' dB','用 gain 把较轻的一镜调到相近响度',{gainDb:Number((previous.facts.audio.meanDb-result.facts.audio.meanDb).toFixed(1))});
      }
    }
    perShot.push(item);
    previous=item;
  }
  if (absent.length) add('C01',null,'镜头 '+absent.join('、')+' 还没有视频',undefined,{seqs:absent});
  const total=perShot.reduce((sum,i)=>sum+(i.trim?i.trim.to-i.trim.from:i.facts?.video?.duration || 0),0);
  const runtime=creativeBrief(project,ep.no).runtime;
  if (runtime && perShot.length===rows.length && rows.length && (total<runtime.min-.15 || total>runtime.max+.15)) add('C06',null,'各镜合计 '+total.toFixed(1)+' 秒，片长参考 '+runtime.label);
  let final=null;
  const measuredFinal=ep.final?.measured;
  if (measuredFinal) {
    for (const f of measuredFinal.findings || []) add('C07',null,f.id+' '+f.detail,undefined,f.level==='block'?{level:'block'}:{});
    const timeline=typeof ep.final.timeline==='string' ? JSON.parse(ep.final.timeline || 'null') : ep.final.timeline;
    const silenceRanges = (timeline?.shots || [])
      .filter((ts, idx) => rows[idx]?.dramatic_silence || rows[idx]?.dramatic_role === 'turning_point')
      .map(ts => [Math.max(0, (ts.start ?? 0) - 1), (ts.end ?? (ts.start ?? 0) + (ts.duration ?? 0)) + 0.5]);
    const isIntentionalSilence = ([a, b]) => silenceRanges.some(([sa, sb]) => a >= sa && b <= sb);
    const gaps=(measuredFinal.facts?.audio?.silences || []).filter(([a,b])=>b-a>=STAGE_THRESHOLDS.quietGap && !isIntentionalSilence([a, b]));
    if (gaps.length) add('C08',null,'成片 '+gaps.slice(0,6).map(([a,b])=>a.toFixed(1)+'—'+b.toFixed(1)+' 秒').join('、')+' 没有声音','同场铺一条连续的环境声，或确认是有意留白（若为高潮前战略静默请标 dramatic_silence: true）');
    final={status:ep.final.status ?? null,duration:measuredFinal.facts?.duration ?? null,cutPoints:(timeline?.shots || []).slice(1).map(s=>s.start)};
  }
  const facts={shots:rows.length,ready:perShot.length,totalSeconds:Number(total.toFixed(2)),runtime:runtime?.label || null,final,
    perShot:perShot.map(({facts:f,...rest})=>({...rest,duration:f?.video?.duration ?? null,meanDb:f?.audio?.meanDb ?? null}))};
  return finish('cut',findings,facts,[rows.map(r=>[r.seq,r.measured ? fingerprint(r.measured) : null,r.videoStatus ?? null]),measuredFinal ? fingerprint(measuredFinal) : null],{episode:ep.no});
}

// ---------- 项目汇总（主管） ----------
// usage：近 7 天模型调用统计（原 usage_log 汇总），reused：复用次数（原 kit_cache 汇总）；没有就不传。
function inspectProject({project={},episodes=[],assets=[],usage=[],reused=[],videoModel,director=null}) {
  const count=report=>({blocked:report.findings.filter(f=>f.level==='block').length,advised:report.findings.filter(f=>f.level==='warn').length,fingerprint:report.fingerprint});
  const stages=[];
  let next=null;
  const visit=(stage,episode,make)=>{
    let entry;
    try { entry={stage,...(episode?{episode}:{}),...count(make())}; }
    catch(err) { entry={stage,...(episode?{episode}:{}),unavailable:err.message}; }
    stages.push(entry);
    if (!next && entry.blocked) next={tool:'inspect_stage',args:{...(project.id!=null?{projectId:project.id}:{}),stage,...(episode?{episode}:{})},reason:'先处理这里的 '+entry.blocked+' 项阻断'};
  };
  const ordered=[...episodes].sort((a,b)=>a.no-b.no);
  for (const ep of ordered) {
    visit('script',ep.no,()=>inspectScript({project,episode:ep,assets}));
    if (ep.board_status) {
      visit('storyboard',ep.no,()=>inspectStoryboard({project,episode:ep,shots:ep.shots || [],assets,videoModel,director}));
      visit('prompt',ep.no,()=>inspectPrompt({project,episode:ep,shots:ep.shots || [],assets,videoModel,director}));
    }
  }
  const facts={episodes:ordered.map(e=>({no:e.no,script:e.status,storyboard:e.board_status,final:e.final_status})),stages,next,
    modelCallsLast7Days:usage,modelCallsReused:reused,note:'设定和剪辑需要读取图片与视频，单独调用 inspect_stage(stage="assets") 和 inspect_stage(stage="cut")。'};
  const blocked=stages.reduce((sum,s)=>sum+(s.blocked || 0),0);
  return {stage:'project',version:STAGE_KIT_VERSION,findings:[],facts,llm:{skip:false,policy:LLM_POLICY.project,judged:[]},
    summary:blocked ? '共 '+blocked+' 项阻断，从 next 指向的环节开始处理' : '各环节没有阻断项'};
}

// 原先剧本、分镜、提示词三环节可同步检查，设定和剪辑要读媒体；现在媒体测量由服务层先做好，所有环节都是同步的。
export function inspectStage(stage,input={}) {
  if (stage==='director') return inspectDirector(input);
  if (stage==='script') return inspectScript(input);
  if (stage==='assets') return inspectAssets(input);
  if (stage==='storyboard') return inspectStoryboard(input);
  if (stage==='prompt') return inspectPrompt(input);
  if (stage==='gate') {
    const {findings,facts,inputs,extra,summary}=inspectGate({...input,blocking:input.blocking ?? input.episode?.blocking});
    const report=finish('gate',findings,facts,inputs,extra);
    // 这一环节的模型判断不是“机器通过后再看”，而是清关所必需；摘要按文字关的进度给出。
    const judged=Object.entries(GATE_CHECKS)
      .filter(([gate])=>facts.perShot.some(shot=>shot.gates?.[gate].required))
      .flatMap(([gate,items])=>items.map(([id,question])=>GATE_LABELS[gate]+' '+id+'：'+question));
    return {...report,llm:{...report.llm,skip:false,judged},summary};
  }
  if (stage==='cut') return inspectCut(input);
  if (stage==='project') return inspectProject(input);
  throw bad('stage 可选 '+STAGES.join('、')+'；验片规则用 get_review_playbook');
}
// 旧名字：不读媒体的环节。
export const inspectStageSync=(stage,input={})=>{
  if (!['script','storyboard','prompt'].includes(stage)) throw bad('这个环节需要读取媒体文件，请调用 inspect_stage');
  return inspectStage(stage,input);
};

export function stagePlaybook(stage) {
  if (stage==='review') return {stage,version:REVIEW_KIT_VERSION,note:'验片规则按审核方能力给出，请调用 get_review_playbook。',machineRules:MACHINE_RULES.map(({id,level,title})=>({id,level,title})),judged:Object.keys(JUDGED_RULES).concat(IMAGE_RULES.title)};
  if (!STAGES.includes(stage)) throw bad('stage 可选 '+STAGES.join('、')+'、review');
  return {stage,version:STAGE_KIT_VERSION,
    principle:'先调用 inspect_stage 取机器检查，按 findings 修改；阻断项清零后，大模型和人只判断 judged 列出的内容。facts 是服务器算好的数据，直接取用。',
    rules:(RULES[stage] || []).map(([id,level,title])=>({id,level,title})),judged:JUDGED[stage] || [],llm:LLM_POLICY[stage],thresholds:STAGE_THRESHOLDS,
    inspect:{tool:'inspect_stage',args:{stage,...(['script','storyboard','prompt','gate','cut'].includes(stage)?{episode:'集数'}:{}),...(['prompt','gate'].includes(stage)?{shotId:'只查单镜时填'}:{})}},
    ...(stage==='gate'?{gates:{version:GATE_KIT_VERSION,thresholds:GATE_THRESHOLDS,
      order:'出片前只有文字关，而且按需：有接触动作、多人接上一镜、连场切点、被退回过或已出过两条片的镜头要逐项过，回执 gates.text.required 为 true 并写明 why；其余镜头机器检查没有阻断就直接提交视频。首帧图默认不出也不重画；首帧来源写 previous_tail 的镜头，提交视频时平台取上一镜当前版本视频的最后一帧作起幅送进视频模型。',
      checks:Object.fromEntries(Object.entries(GATE_CHECKS).map(([gate,items])=>[gate,items.map(([id,question,mayNotApply])=>({id,question,mayNotApply}))])),
      tools:{preview:'inspect_stage(kind="gate", seq)：领取文字关的逐项清单',submit:'inspect_stage(kind="gate", seq, fingerprint, gateChecks)：逐项提交 result 和 seen'},
      reframe:'同一项连续 '+GATE_THRESHOLDS.repeatBeforeReframe+' 次不过：不再改措辞，改取景。'}}:{}),
    gate:stage==='project' ? null : '由 Agent 送审或通过本环节时，block 项须先修正；检查对这一处不适用、或确属作者要求的，在 machineOverrides 里按规则编号写不少于 10 个字的理由后可以继续，越过会留记录并对照成片结果。不要为了过检查去改坏稿子。用户原稿（已锁定的剧本或分镜）里的问题一律降为建议，不拦提交。B28 和 B29 供比较分拍与接戏，保留原安排无需举证。',
    stages:[...STAGES,'review']};
}

// Agent 通过某环节前核对阻断项；返回要记录的说明。
export function enforceStageGate(report,overrides) {
  const blockers=report.findings.filter(f=>f.level==='block');
  if (!blockers.length) return null;
  const given=overrides && typeof overrides==='object' && !Array.isArray(overrides) ? overrides : {};
  const open=[...new Set(blockers.filter(f=>typeof given[f.id]!=='string' || given[f.id].trim().length<10).map(f=>f.id))];
  if (open.length) {
    const detail=blockers.filter(f=>open.includes(f.id)).slice(0,6).map(f=>f.id+(f.seq?' 镜头 '+f.seq:'')+' '+f.detail).join('；');
    throw bad('机器检查阻断，尚未核验：'+detail+'。请先修正；这条检查对这一处不适用、或确属作者要求时，在 machineOverrides 里按编号写明理由（不少于 10 个字，写清为什么不适用）再提交。越过会留记录，之后对照成片结果决定这条规则要不要改。');
  }
  return Object.fromEntries([...new Set(blockers.map(f=>f.id))].map(id=>[id,given[id].trim().slice(0,300)]));
}
