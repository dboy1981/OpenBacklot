// 实拍真实感：空泛质量词、写实判定、主光来源，以及设定检查 A08/A09 和提示词检查 P05。
import test from 'node:test';
import assert from 'node:assert/strict';
import {liveAction,emptyWords,namesLightSource,defaultLiveStyle,realismGuide} from '../packages/production/realism.js';
import {inspectStage,stagePlaybook} from '../packages/production/stage-kits.js';
import {playbook} from '../packages/production/review-kit.js';

test('空泛质量词按出现顺序列出，否定句和具体写法不算',()=>{
  assert.deepEqual(emptyWords('8K 超高清，电影感灯光，完美精致的脸，皮肤光滑'),['8K','超高清','电影感','完美','精致','皮肤光滑']);
  assert.deepEqual(emptyWords('皮肤保留纹理，不磨皮，不写电影感；左侧窗光照亮半张脸'),[]);
  assert.deepEqual(emptyWords('masterpiece, best quality, 照片级'),['masterpiece','best quality','照片级']);
  assert.deepEqual(emptyWords('完美，再写一次完美'),['完美']);
  assert.deepEqual(emptyWords(defaultLiveStyle),[]);
  for (const text of Object.values(realismGuide).slice(2)) assert.deepEqual(emptyWords(text),[],text);
});

test('画风写明动画、漫画等媒介的项目不按真人写实检查',()=>{
  assert.equal(liveAction(''),true);
  assert.equal(liveAction('竖屏 9:16，写实，低饱和灰青'),true);
  assert.equal(liveAction('写实画面，不出现卡通感和三维渲染的光滑表面'),true);
  assert.equal(liveAction('青绿套色木刻'),false);
  assert.equal(liveAction('二次元赛璐璐，线条清晰'),false);
  assert.equal(namesLightSource('木案在右，窄窗在左后方'),true);
  assert.equal(namesLightSource('青砖小院，角落有一口井'),false);
});

const project={premise:'片长：10秒',episode_count:1};
const episode={no:1,script:'【场景1】客厅\n△林夏放下杯子。'};
const asset=(id,type,name,description)=>({id,type,name,description,status:'approved'});
const assets=style=>[
  asset(1,'style','画风',style),
  asset(2,'character','林夏','外貌：女，30 岁，齐肩短发，皮肤光滑，穿灰色针织衫'),
  asset(3,'scene','客厅','精致的豪华客厅，米色沙发居中，茶几在沙发前'),
  asset(4,'scene','楼道','老小区楼道，声控灯在头顶，扶手的漆被手磨掉了一段'),
];
const live=assets('竖屏 9:16，写实，电影感，8K 超高清');
const comic=assets('漫画画法，粗线条平涂，电影感分格');
const shots=[
  {seq:1,scene:'客厅',characters:['林夏'],line:'这日子过得真完美。',speaker:'林夏',action:'林夏放下杯子',duration:5,framing:'近景',camera:'固定',image_prompt:'林夏坐在沙发右侧，电影感灯光，超高清',video_prompt:'林夏放下杯子，说“这日子过得真完美。”'},
  {seq:2,scene:'客厅',characters:['林夏'],line:'',speaker:'',action:'林夏看向窗外',duration:4,framing:'近景',camera:'固定',image_prompt:'从茶几对面看林夏，左侧纱窗的光照亮她的左脸，右脸在暗处',video_prompt:'林夏的视线从杯口移向窗外，杯底碰到茶几发出一声轻响'},
];
const episodes=[{...episode,shots}];

test('写实项目的设定检查列出空泛质量词和没写光源的场景，都是建议',()=>{
  const report=inspectStage('assets',{assets:live,episodes});
  const vague=report.findings.find(f=>f.id==='A08'), unlit=report.findings.find(f=>f.id==='A09');
  assert.equal(vague.level,'warn');
  assert.match(vague.detail,/画风：电影感、8K、超高清/);
  assert.match(vague.detail,/角色「林夏」：皮肤光滑/);
  assert.match(vague.detail,/场景「客厅」：精致/);
  assert.ok(vague.fix);
  assert.match(unlit.detail,/客厅/);
  assert.ok(!unlit.detail.includes('楼道'));
  assert.equal(report.llm.skip,false);
});

test('写实项目的提示词检查按镜号列出空泛质量词，台词里的词不算',()=>{
  const found=inspectStage('prompt',{project,episode,shots,assets:live}).findings.filter(f=>f.id==='P05');
  assert.equal(found.length,1);
  assert.deepEqual(found[0].seqs,[1]);
  assert.match(found[0].detail,/镜头 1（电影感、超高清）/);
  assert.ok(!found[0].detail.includes('完美'));
});

test('画风改成漫画后，这几条真实感检查不再出现',()=>{
  assert.ok(!inspectStage('assets',{assets:comic,episodes}).findings.some(f=>['A08','A09'].includes(f.id)));
  assert.ok(!inspectStage('prompt',{project,episode,shots,assets:comic}).findings.some(f=>f.id==='P05'));
});

test('手册里列出新规则，验片在画面、声音和设定图里各加一条真实感对照',()=>{
  assert.ok(stagePlaybook('assets').rules.some(r=>r.id==='A08') && stagePlaybook('assets').rules.some(r=>r.id==='A09'));
  assert.ok(stagePlaybook('prompt').rules.some(r=>r.id==='P05'));
  const shot=playbook('shot',{image:true,audio:true,video:true});
  assert.ok(shot.checks.visual.look.some(t=>t.includes('皮肤有纹理')));
  assert.ok(shot.checks.visual.failWhen.some(t=>t.includes('像蜡或塑料')));
  assert.ok(shot.checks.sound.look.some(t=>t.includes('现场底噪')));
  assert.ok(playbook('asset',{image:true}).checks.image.look.some(t=>t.includes('用过的痕迹')));
});
