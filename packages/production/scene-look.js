// 场景一致性：同一个地点在每个镜头里看起来是同一个地方。
// 四样东西：每个机位一张定版视图（场景设定「地点·视图名」）、每镜都带的场景锁定词（场景描述里的“场景锁定：”一行）、
// 同机位已通过镜头的实拍帧接力、验片时对照参考图核对场景。
// 这里只留规则：实拍帧的截取、拒收和核对记录要读视频和数据库，留在服务层，结果以参数传进来。
import {isBatch} from './scene-batch.js';

export const MATERIAL_VIEW='材质';
export const LIVE_LABEL='同机位实拍帧';
export const MAX_VIEWS_PER_SCENE=4;
const CLOSE=/特写|近景/;
const LAYOUT=/·俯视布局$/;

// 场景描述里单独一行“场景锁定：……”，写三到五个固定地标和材质说法；视图沿用母版的。
// 有的设定把换行存成了字面的“\\n”两个字符，也认。
export const sceneLock=asset=>(/^场景锁定[：:](.+)$/m.exec(String(asset?.description || '').replace(/\\n/g,'\n'))?.[1] || '').trim().replace(/[。.]$/,'');
export const lockLine=asset=>{
  const lock=sceneLock(asset);
  return lock ? `场景锁定：${lock}。这些地标、材质和颜色与同场其他镜头完全一样，不增不减。` : '';
};
// 镜头填的视图名。写成「地点·视图名」时去掉地点前缀，和设定库里的视图对得上。
export const viewNameOf=shot=>{
  const name=String(shot?.scene_view ?? '').trim(), prefix=String(shot?.scene ?? '')+'·';
  return shot?.scene && name.startsWith(prefix) ? name.slice(prefix.length) : name;
};
const scenesOf=assets=>assets.filter(a=>a.type==='scene');
// 一个地点的定版视图：名字是「地点·视图名」的场景设定，俯视布局是平面图不算机位。
export const viewsOf=(assets,scene)=>scenesOf(assets).filter(a=>a.name.startsWith(scene+'·') && !LAYOUT.test(a.name))
  .map(a=>({name:a.name.slice(scene.length+1),asset:a,ready:Boolean(a.image_file) && a.status==='approved'}));

// 这一镜该带哪张场景视图：写明的 scene_view 优先，其次正打反打，特写和近景退到材质特写。
export function viewFor(assets,shot) {
  const find=name=>scenesOf(assets).find(a=>a.name===shot.scene+'·'+name);
  const named=viewNameOf(shot);
  if (named) return {name:named,asset:find(named) || null,material:named===MATERIAL_VIEW,chosen:true};
  // 连场镜头里有全景也有特写：带场景全貌，不按景别里的“特写”自动换成材质图。
  if (isBatch(shot.video_prompt)) return null;
  const angle=/反打|正打/.exec(shot.camera || '')?.[0];
  if (angle && find(angle)) return {name:angle,asset:find(angle),material:false,chosen:false};
  if (CLOSE.test(shot.framing || '') && find(MATERIAL_VIEW)) return {name:MATERIAL_VIEW,asset:find(MATERIAL_VIEW),material:true,chosen:false};
  return null;
}

// 验片时用来对照的场景参考：实拍帧优先，其次本镜的定版视图，再次母版场景图。
// live 是服务层找到的同机位实拍帧 {file,seq}：同一地点、同一机位、已采纳、对应当前稿、采纳时做过场景核对且没被拒收；没有传 null。
export function sceneReference(data,assets,live=null) {
  const master=scenesOf(assets).find(a=>a.name===data.scene);
  const view=viewFor(assets,data);
  const picked=live ? {file:live.file,label:'镜头 '+live.seq+' 的实拍帧（同机位「'+viewNameOf(data)+'」）'}
    : view?.asset?.image_file && view.asset.status==='approved' ? {file:view.asset.image_file,label:'场景视图「'+view.asset.name+'」'}
    : master?.image_file && master.status==='approved' ? {file:master.image_file,label:'场景图「'+master.name+'」'} : null;
  const lock=sceneLock(master);
  if (!picked && !lock) return null;
  return {...(picked || {}),lock,
    items:['岩石、地面和墙面的颜色与纹理方向','固定地标的形状和相对位置','天气、雾和主光方向','没有多出或少掉的山体、建筑和大件陈设','与同场已采纳镜头的实帧比：硬光还是软光、光从哪来、整体色调是否一致（预览附了 lookCheck 时必比）'],
    instruction:'把本镜的帧与场景参考并排比'+(lock?'，并逐条对照场景锁定词':'')+'。只比环境，不比人物和机位；换了机位时比地标、颜色和纹理方向是否仍是同一个地方。不一致就退回，在 note 里写出哪一处不同。'};
}

const viewFix='在设定库新建场景「地点·视图名」（例如「悬崖平台·崖外侧前方」），描述里写清机位在哪、朝哪看、能看到哪些地标，出图并审核；母版场景图会作为参考带入';
// 分镜阶段的场景一致性检查。返回 {id,seq,detail,fix}。
export function sceneFindings(shots,assets) {
  const found=[];
  const models=shots.filter(s=>!s.code && !s.code_template);
  const byScene=new Map();
  for (const s of models) (byScene.get(s.scene) || byScene.set(s.scene,[]).get(s.scene)).push(s);
  for (const [scene,list] of byScene) {
    const master=scenesOf(assets).find(a=>a.name===scene);
    if (!master) continue;
    const views=viewsOf(assets,scene);
    for (const s of list) {
      const name=viewNameOf(s);
      if (!name) continue;
      const view=views.find(v=>v.name===name);
      if (!view) found.push({id:'B26',seq:s.seq,detail:`本镜写了场景视图「${name}」，设定库里没有「${scene}·${name}」`,fix:viewFix});
      else if (!view.ready) found.push({id:'B26',seq:s.seq,detail:`场景视图「${scene}·${name}」还没有通过审核的图，出片时带不上`,fix:'用 regenerate_asset_image 出图并审核，或先上传一张'});
    }
    if (list.length<3) continue;
    if (!sceneLock(master)) found.push({id:'B27',seq:0,detail:`「${scene}」拍了 ${list.length} 个镜头，场景描述里还没有“场景锁定：”一行；各镜只能各自描述环境，岩石、地标和颜色容易对不上`,
      fix:'用 update_asset 在场景描述里加一行“场景锁定：”，写三到五个固定地标和材质说法，例如“场景锁定：笔直的石棱崖沿，水平层纹的灰黑崖壁，左后的山路窄口，崖下白雾”'});
    const unset=list.filter(s=>!viewNameOf(s));
    if (!views.length) found.push({id:'B26',seq:0,detail:`「${scene}」只有一张场景图，却要拍 ${list.length} 个镜头；图上没有的角度由模型自行想象`,fix:viewFix+'；特写和近景另建「'+scene+'·'+MATERIAL_VIEW+'」放一张岩石或墙面的材质特写'});
    else if (unset.length) found.push({id:'B26',seq:0,detail:`「${scene}」已有 ${views.length} 个场景视图，但镜头 ${unset.slice(0,12).map(s=>s.seq).join('、')}${unset.length>12?' 等':''} 没有写 scene_view`,fix:'用 update_shot 给每镜填 scene_view，取与本镜机位最接近的视图名；特写和近景可填「'+MATERIAL_VIEW+'」'});
    const used=new Set(list.map(s=>viewNameOf(s)).filter(v=>v && v!==MATERIAL_VIEW));
    if (used.size>MAX_VIEWS_PER_SCENE) found.push({id:'B26',seq:0,detail:`「${scene}」用了 ${used.size} 个机位（${[...used].join('、')}），机位越多越难保持是同一个地方`,fix:'一场戏控制在 '+MAX_VIEWS_PER_SCENE+' 个机位以内，相近的角度合并到同一个视图'});
  }
  return found;
}

// 给写稿的人看的清单：每个地点有哪些视图、锁定词是什么、哪些镜头用了哪个视图。
export function sceneOverview(shots,assets) {
  return [...new Set(shots.map(s=>s.scene))].map(scene=>{
    const master=scenesOf(assets).find(a=>a.name===scene);
    return {scene,lock:sceneLock(master),masterImage:Boolean(master?.image_file),
      views:viewsOf(assets,scene).map(v=>({name:v.name,ready:v.ready,shots:shots.filter(s=>s.scene===scene && viewNameOf(s)===v.name).map(s=>s.seq)})),
      unset:shots.filter(s=>s.scene===scene && !s.code && !s.code_template && !viewNameOf(s)).map(s=>s.seq)};
  });
}

export const sceneLookGuide=
  '【场景一致】同一个地点在每个镜头里必须是同一个地方。写分镜前先看这个地点的定版视图和场景锁定词：每镜在 scene_view 填与本镜机位最接近的视图名，特写和近景填「'+MATERIAL_VIEW+'」；' +
  '一场戏控制在 '+MAX_VIEWS_PER_SCENE+' 个机位以内，同一机位的镜头用同一个视图名。环境只用场景锁定词里的地标和材质说法，不换词、不添新的山体和陈设；特写用浅景深让背景虚化。' +
  '场景锁定词和视图图片由平台带入请求，提示词里不必重复抄写，但不能写与它矛盾的环境。';

// 写给建分镜和建素材的 Agent：多镜地点按实际机位准备场景图。
export const sceneViewRule=
  '【按需做场景图】创建分镜或素材时，一个地点要拍三镜以上就按实际要用的机位准备场景图：母版场景描述加单独一行“场景锁定：”；' +
  '每个机位在设定库建「地点·视图名」并出图审核，一场戏不超过 '+MAX_VIEWS_PER_SCENE+' 个机位，另建「地点·'+MATERIAL_VIEW+'」供特写和近景使用；同一地点的白天和夜晚各建各的视图。' +
  '出图后对照母版场景图核对地标、材质和光向，对不上就改描述重出。每镜的 scene_view 只填视图名，不带地点前缀，同机位填同一个。' +
  '出图有费用，按用户授权执行；没有授权时先交视图清单和描述。';
