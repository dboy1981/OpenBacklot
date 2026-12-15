// 场景一致：定版视图、场景锁定词、B26/B27；提交稿阻断 B14；谁开口 B30。
import test from 'node:test';
import assert from 'node:assert/strict';
import {sceneLock,viewFor,viewsOf,viewNameOf,sceneReference,sceneFindings,sceneOverview,sceneViewRule} from '../packages/production/scene-look.js';
import {inspectStage} from '../packages/production/stage-kits.js';
import {expressionGaps,expressionMissing} from '../packages/production/shot-prompt-template.js';
import {boardReadiness} from '../packages/production/qc-rules.js';
import {speakerFindings} from '../packages/production/speaker-check.js';

const asset=(id,type,name,description,image)=>({id,type,name,description,status:'approved',image_file:image || null});
const assets=[
  asset(1,'character','甲','外貌：男，二十五岁，短发，兽皮裙','1/a.png'),
  asset(2,'scene','悬崖','灰黑色层状岩石的崖顶平台，日光自左上照入。\n场景锁定：笔直的石棱崖沿，水平层纹的灰黑崖壁，崖下白雾。','1/cliff.png'),
  asset(3,'scene','悬崖·崖外侧面','机位在崖外，与崖沿齐高，朝崖壁看','1/side.png'),
  asset(4,'scene','悬崖·材质','层状灰黑岩石的表面','1/rock.png'),
];
const base={scene:'悬崖',characters:['甲'],line:'',speaker:'',duration:5,framing:'中景',camera:'固定',action:'甲趴在崖沿朝下看。',image_prompt:'甲趴在崖沿',video_prompt:'',prop_refs:[]};
const episode={no:1,script:'【场景1】悬崖\n△甲趴在崖沿。'};

test('场景锁定词取自场景描述里单独的一行；视图按 scene_view、正反打、特写退到材质的顺序选',()=>{
  assert.equal(sceneLock(assets[1]),'笔直的石棱崖沿，水平层纹的灰黑崖壁，崖下白雾');
  assert.deepEqual(viewsOf(assets,'悬崖').map(v=>[v.name,v.ready]),[['崖外侧面',true],['材质',true]]);
  assert.equal(viewFor(assets,{...base,scene_view:'崖外侧面'}).asset.name,'悬崖·崖外侧面');
  assert.deepEqual([viewFor(assets,{...base,framing:'特写'}).name,viewFor(assets,{...base,framing:'特写'}).material],['材质',true]);
  assert.equal(viewFor(assets,base),null,'没写视图的中景仍用母版');
  assert.equal(viewFor(assets,{...base,scene_view:'不存在'}).asset,null);
});

test('验片的场景参考：实拍帧优先，其次定版视图，再次母版场景图',()=>{
  const data={...base,scene_view:'崖外侧面'};
  assert.equal(sceneReference(data,assets).label,'场景视图「悬崖·崖外侧面」');
  assert.match(sceneReference(data,assets,{file:'1/frame.jpg',seq:3}).label,/镜头 3 的实拍帧/);
  assert.equal(sceneReference(base,assets).label,'场景图「悬崖」');
  assert.match(sceneReference(base,assets).instruction,/场景锁定词/);
  assert.equal(sceneReference({...base,scene:'别处'},assets),null);
});

test('提交稿里的指代词、没带图号的角色名、没逐字写入的台词是阻断 B14；提交稿镜头不催填发不出去的两栏',()=>{
  const mark='【Seedance提交稿】\n全程一个镜头。';
  const codes=data=>boardReadiness([{...base,...data,seq:1}],assets).blockers.map(b=>b.code);
  assert.deepEqual(codes({video_prompt:mark+'甲@图片1趴在崖沿朝下看。'}),[]);
  assert.deepEqual(codes({video_prompt:mark+'甲趴在崖沿，他朝下看。',line:'抓紧！',speaker:'甲'}),['SUBMISSION_TAG','SUBMISSION_PRONOUN','SUBMISSION_LINE']);
  assert.deepEqual(codes({video_prompt:'甲趴在崖沿，他朝下看。'}),[],'按栏目交稿的镜头不受影响');
  const withTribe=[...assets,asset(5,'character','族人','外貌：男，三十岁，棕色兽皮衣')];
  assert.deepEqual(boardReadiness([{...base,characters:['甲','族人'],seq:1,video_prompt:mark+'甲@图片1趴在崖沿，身后几名族人走过。'}],withTribe).blockers.map(b=>b.code),[],'没有定妆图的群体角色没有图号可写');
  const shots=[{...base,seq:90,video_prompt:mark+'甲趴在崖沿，他朝下看。'}];
  const found=inspectStage('storyboard',{episode,shots,assets:withTribe}).findings.filter(f=>f.id==='B14');
  assert.deepEqual([found.length,found[0].level,found[0].seq],[2,'block',90]);
  const filled={...base,light:'日光自左上照入',emotion:'垂眼→抬眼'};
  assert.deepEqual(expressionGaps({...filled,video_prompt:mark+'甲@图片1趴着。'}),[]);
  assert.deepEqual(expressionMissing({...filled,video_prompt:mark+'甲@图片1趴着。'}),[]);
  assert.equal(expressionGaps({...filled,video_prompt:'甲趴着。'}).length,2,'按栏目交稿的镜头四栏都发，仍然提示');
});

test('分镜检查 B26、B27：视图不存在、没选视图、缺锁定词；facts 列出各地点的视图和选择',()=>{
  const list=assets.map(a=>a.name==='悬崖' ? {...a,description:'灰黑崖顶'} : a);
  const shots=[1,2,3].map(seq=>({...base,seq})).concat({...base,seq:4,scene_view:'崖顶俯视'});
  const found=sceneFindings(shots,list);
  assert.ok(found.some(f=>f.id==='B27' && f.detail.includes('还没有“场景锁定：”')));
  assert.ok(found.some(f=>f.id==='B26' && f.seq===4 && f.detail.includes('没有「悬崖·崖顶俯视」')));
  assert.ok(found.some(f=>f.id==='B26' && f.detail.includes('镜头 1、2、3 没有写 scene_view')));
  assert.ok(sceneFindings(shots,list.filter(a=>!a.name.includes('·'))).some(f=>f.detail.includes('只有一张场景图')));
  assert.deepEqual(sceneFindings(shots.slice(0,2),list),[],'只拍一两镜的地点不提示');
  const overview=sceneOverview(shots,assets)[0];
  assert.deepEqual([overview.lock.slice(0,6),overview.views.map(v=>v.name),overview.unset],['笔直的石棱崖',['崖外侧面','材质'],[1,2,3]]);
  const report=inspectStage('storyboard',{episode,shots,assets});
  assert.equal(report.facts.sceneLook[0].scene,'悬崖');
  assert.ok(report.findings.some(f=>f.id==='B26'));
});

test('scene_view 写成「地点·视图名」时按视图名匹配；“按需做场景图”规则写明机位、日夜和授权',()=>{
  assert.equal(viewNameOf({scene:'悬崖',scene_view:'悬崖·崖外侧面'}),'崖外侧面');
  assert.equal(viewNameOf({scene:'悬崖',scene_view:' 崖外侧面 '}),'崖外侧面');
  assert.equal(viewNameOf({scene:'悬崖'}),'');
  assert.equal(viewFor(assets,{scene:'悬崖',scene_view:'悬崖·崖外侧面'}).asset?.name,'悬崖·崖外侧面');
  assert.equal(sceneFindings([{seq:1,scene:'悬崖',scene_view:'悬崖·崖外侧面'}],assets).filter(f=>/设定库里没有/.test(f.detail)).length,0);
  assert.equal(sceneOverview([{seq:1,scene:'悬崖',scene_view:'悬崖·崖外侧面'}],assets)[0].views.find(v=>v.name==='崖外侧面').shots[0],1);
  for (const words of [/三镜以上/,/白天和夜晚/,/不带地点前缀/,/按用户授权/]) assert.match(sceneViewRule,words);
});

test('谁开口：提交稿里台词前最近的角色名不是说话人时报 B30；说话人紧贴台词、按字段交稿的镜头不报',()=>{
  const names=['阿烈','酋长','酋长夫人'];
  const shot=body=>({speaker:'阿烈',line:'Don’t let go!',characters:['阿烈','酋长夫人'],video_prompt:body});
  const wrong=speakerFindings(shot('【Seedance提交稿】\n阿烈@图片1的左手伸向酋长夫人@图片2，睁大眼睛，使用英语喊{Don’t let go!}'),names);
  assert.equal(wrong.length,1);
  assert.equal(wrong[0].nearest,'酋长夫人');
  assert.equal(speakerFindings(shot('【Seedance提交稿】\n阿烈@图片1的左手伸向酋长夫人@图片2，睁大眼睛。阿烈@图片1使用英语喊{Don’t let go!}'),names).length,0);
  // 旧稿的引号台词按发出去的样子检查；没写说话人也算。
  assert.equal(speakerFindings(shot('【Seedance提交稿】\n阿烈@图片1看向酋长@图片2，喊“Don’t let go!”'),names)[0].nearest,'酋长');
  assert.equal(speakerFindings(shot('【Seedance提交稿】\n有人喊{Don’t let go!}'),names)[0].nearest,null);
  // 第二句台词只看上一句台词之后的文字。
  assert.equal(speakerFindings({...shot('【Seedance提交稿】\n阿烈@图片1喊{Don’t let go!}酋长夫人@图片2抬头。喘着气喊{Help!}'),line:'Don’t let go! Help!'},names).length,1);
  assert.equal(speakerFindings(shot('阿烈的左手伸向酋长夫人，喊“Don’t let go!”'),names).length,0);
  const withB=[...assets,asset(6,'character','乙','外貌：男，五十岁，长发，兽皮裙','1/b.png')];
  const shots=[{seq:1,duration:5,scene:'悬崖',characters:['甲'],framing:'中景',camera:'固定',action:'甲趴在崖沿。',speaker:'甲',line:'别松手',
    video_prompt:'【Seedance提交稿】\n甲@图片1趴在崖沿，看向崖下的乙，喊{别松手}'}];
  const report=inspectStage('storyboard',{episode,shots,assets:withB});
  assert.equal(report.findings.filter(f=>f.id==='B30').length,1,JSON.stringify(report.findings.map(f=>f.id)));
  assert.equal(report.findings.find(f=>f.id==='B30').level,'block');
});
