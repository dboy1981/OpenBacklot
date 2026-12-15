// 设定图提示词：定妆照、多视图、场景视图的文字和参考图。设定以普通对象传入。
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPrompt,buildSheetPrompt,styleLine,assetImagePrompt,sheetRecord,isExpired,uploadStatus,IMAGE_NAMES} from '../packages/production/portrait-prompt.js';
import {appearanceForImage} from '../packages/production/characters.js';

const style={type:'style',name:'画风',description:'竖屏 9:16，写实摄影风格，自然光，低饱和。'};
const wearFirst={id:1,type:'character',name:'沈知微',status:'approved',image_file:'1/asset-1-a.png',description:'外貌：女，27 岁。穿月白交领襦裙，外罩灰青色半臂，腰系素绢带，脚穿布履；杏眼，左眉尾一颗小痣，鹅蛋脸；深栗色长发挽成低髻。\n性格：沉稳。'};

test('定妆照：认人的特征排在穿戴前面，背景和光线固定，画风去掉画幅后放在最后一行',()=>{
  const prompt=buildPrompt(wearFirst,style);
  assert.match(prompt,/正面，半身/);
  assert.match(prompt,/纯色浅灰背景，均匀柔和的正面光/);
  assert.match(prompt,/表情平静中性/);
  const look=appearanceForImage(wearFirst,1,320);
  assert.ok(look.indexOf('左眉尾一颗小痣')<look.indexOf('月白交领襦裙'),look);
  assert.doesNotMatch(prompt,/性格|沉稳/);
  const lines=prompt.split('\n');
  assert.equal(lines.at(-1),'画风：写实摄影风格，自然光，低饱和。');
  assert.doesNotMatch(lines.at(-1),/9:16|竖屏/);
});

test('多视图：四个全身视图，画风句与定妆照一字不差；以定妆照为唯一参考图、横构图',()=>{
  const sheet=buildSheetPrompt(wearFirst,style);
  assert.match(sheet,/正面全身、四分之三侧面全身、90 度侧面全身、背面全身，共四格/);
  assert.match(sheet,/横构图 16:9/);
  assert.match(sheet,/以所附定妆照为准/);
  assert.equal(sheet.split('\n').at(-1),buildPrompt(wearFirst,style).split('\n').at(-1));
  assert.equal(styleLine(null),'');
  const request=assetImagePrompt(wearFirst,[wearFirst,style],{kind:'sheet'});
  assert.equal(request.prompt,sheet,'画风从 assets 里取');
  assert.equal(request.ratio,'16:9');
  assert.deepEqual(request.references,[{assetId:1,name:'沈知微',role:'portrait',file:'1/asset-1-a.png'}]);
  assert.throws(()=>assetImagePrompt({...wearFirst,status:'draft'},[],{kind:'sheet'}),/先审核定妆照/);
  assert.throws(()=>assetImagePrompt({...wearFirst,image_file:null},[],{kind:'sheet'}),/请先上传或生成角色定妆照/);
  assert.throws(()=>assetImagePrompt({type:'scene',name:'悬崖'},[],{kind:'sheet'}),/只用于角色/);
});

test('定妆照按形态取景：人正面半身，没有衣服的生物全身侧面',()=>{
  const person=buildPrompt({type:'character',name:'甲',description:'外貌：男，三十岁，棕色兽皮衣。\n性格：急。\n音色：男声。'},null);
  assert.match(person,/正面，半身/);
  assert.doesNotMatch(person,/性格|音色/);
  const beast=buildPrompt({type:'character',name:'熔纹黑虎',description:'外貌：四足巨兽，炭黑长毛，长尾。'},null);
  assert.match(beast,/生物设定图/);
  assert.match(beast,/全身侧面/);
  assert.match(beast,/足爪和尾巴都完整入画/);
  assert.doesNotMatch(beast,/一个人|正面，半身|五官、发型和服装/);
});

const scene=(id,name,description,extra={})=>({id,type:'scene',name,description,status:'approved',image_file:`1/asset-${id}-x.png`,...extra});
const assets=[
  scene(10,'悬崖','灰黑崖顶平台\n场景锁定：灰黑玄武岩、左侧枯松、崖沿红绳'),
  scene(11,'悬崖·崖外侧面','从崖外看崖壁'),
  scene(12,'悬崖·材质','玄武岩表面'),
  scene(20,'书房','窄窗木桌'),
  scene(21,'书房·俯视布局','门在南，桌在北'),
  scene(22,'书房·正打','从门口看向书桌'),
  scene(30,'山洞','潮湿岩洞',{status:'draft'}),
  scene(31,'山洞·洞口','从洞内看洞口'),
  style,
];

test('场景视图出图：写明是同一地点的哪个机位，材质特写单独的写法',()=>{
  const find=name=>assets.find(a=>a.name===name);
  assert.match(buildPrompt(find('悬崖·崖外侧面'),null),/同一个地点「悬崖」从「崖外侧面」这个机位看到的样子/);
  assert.match(buildPrompt(find('悬崖·材质'),null),/场景材质特写/);
  assert.match(buildPrompt(find('悬崖'),null),/场景空镜/);
  assert.match(buildPrompt(find('书房·俯视布局'),null),/从正上方展示房间的俯视布局/);
  assert.match(buildPrompt(find('书房·正打'),null),/本图为正打机位/);
  assert.match(buildPrompt({type:'prop',name:'信封·已拆',description:'封口撕开'},style),/^道具参考图/);
});

test('场景图的参考图：视图以母版为参照并带场景锁定，正打反打以俯视布局为平面图，母版没过审不带',()=>{
  const find=name=>assets.find(a=>a.name===name);
  const view=assetImagePrompt(find('悬崖·崖外侧面'),assets);
  assert.deepEqual(view.references,[{assetId:10,name:'悬崖',role:'master',file:'1/asset-10-x.png'}]);
  assert.match(view.prompt,/所附图是同一地点的母版场景图[\s\S]*场景锁定：灰黑玄武岩、左侧枯松、崖沿红绳。/);
  assert.equal(view.ratio,'9:16');
  assert.equal(view.label,'悬崖·崖外侧面·场景图');
  assert.match(view.prompt.split('\n').at(-2),/^画风：写实摄影风格/,'画风仍在设定提示词的最后一行，母版说明附在后面');
  const material=assetImagePrompt(find('悬崖·材质'),assets);
  assert.match(material.prompt,/不照搬全景构图/);
  assert.equal(material.references[0].role,'master');
  const angle=assetImagePrompt(find('书房·正打'),assets,{correction:'窗外换成雨天'});
  assert.deepEqual(angle.references.map(r=>[r.name,r.role]),[['书房·俯视布局','layout']]);
  assert.match(angle.prompt,/以所附俯视布局为平面参照/);
  assert.equal(angle.prompt.split('\n').at(-1),'窗外换成雨天');
  const mivo=assetImagePrompt(find('书房·正打'),assets,{provider:'mivo'});
  assert.doesNotMatch(mivo.prompt,/以所附俯视布局/);
  assert.equal(mivo.references.length,1,'Mivo 照样带上俯视布局');
  assert.deepEqual(assetImagePrompt(find('书房·俯视布局'),assets).references.map(r=>r.role),['master'],'俯视布局以同地点已采纳母版为参照');
  assert.deepEqual(assetImagePrompt(find('山洞·洞口'),assets).references,[]);
  assert.deepEqual(assetImagePrompt(find('悬崖'),assets).references,[]);
  assert.equal(assetImagePrompt(wearFirst,assets,{provider:'claude-code'}).source,'claude-code');
  assert.equal(assetImagePrompt(wearFirst,assets,{provider:'seedream'}).source,null);
  assert.throws(()=>assetImagePrompt(style,assets),/不支持出图/);
  assert.deepEqual(Object.keys(IMAGE_NAMES),['character','scene','prop']);
});

test('多视图的去向：只有 Mivo 出的才在有服装锁定词时默认启用；图生图和本地 Agent 的只做对照',()=>{
  const locked={...wearFirst,description:wearFirst.description+'\n锁定词：月白交领襦裙，灰青色半臂'};
  assert.deepEqual(sheetRecord('mivo',locked),{source:null,enabled:true,look:'月白交领襦裙，灰青色半臂'});
  assert.deepEqual(sheetRecord('seedream',locked),{source:'seedream_i2i',enabled:false,look:null});
  assert.deepEqual(sheetRecord('codex',locked),{source:'codex',enabled:false,look:null});
  assert.equal(sheetRecord('cindy',locked).source,'cindy');
});

test('Seedream 定妆照 30 天后过期；上传的图直接通过，本地 Agent 交回的是草稿',()=>{
  const day=864e5,now=Date.parse('2026-12-03T00:00:00Z');
  const portrait={type:'character',image_file:'1/a.png',image_at:now-31*day};
  assert.equal(isExpired(portrait,now),true);
  assert.equal(isExpired({...portrait,image_at:now-29*day},now),false);
  assert.equal(isExpired({...portrait,image_source:'upload'},now),false);
  assert.equal(isExpired({...portrait,type:'scene'},now),false);
  assert.equal(uploadStatus(),'approved');
  assert.equal(uploadStatus('local_agent'),'draft');
});

test('定妆照：服装只写在锁定词里时单独给一行服装；外貌已写到就不重复', async () => {
  const { buildPrompt } = await import('../packages/production/portrait-prompt.js');
  const only = buildPrompt({ type: 'character', name: '王有为', description: '外貌：男，45 岁，圆脸，左眉一道疤。\n锁定词：深灰羊绒立领夹克，黑西裤，黑皮鞋' }, null, 1);
  assert.match(only, /服装：深灰羊绒立领夹克，黑西裤，黑皮鞋。/);
  const both = buildPrompt({ type: 'character', name: '林夏', description: '外貌：女，27 岁，鹅蛋脸；穿灰色针织衫、黑色直筒裤。\n锁定词：灰色针织衫，黑色直筒裤' }, null, 1);
  assert.doesNotMatch(both, /服装：/);
});
