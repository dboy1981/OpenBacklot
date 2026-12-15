import test from 'node:test';
import assert from 'node:assert/strict';
import { directVideo, submittedVideo, readVideoTrace } from '../apps/service/video-direction.js';

const shot={id:'s001',action:'她在雨里打滑',framing:'中近景',video_prompt:'原稿',line:'慢点！',duration:5};
const route={ok:true,route:{method:'agent-mcp',modelHint:'video.seedance-2.5',nativeAudio:true}};
const target={use:'video',slot:'shot/E001/s001/video',board:{revision:'story-1'},shot};
const make=()=>({prompt:'适配稿',promptFormat:'seedance',ratio:'9:16',duration:5,
  references:[{mediaId:'a',role:'portrait',name:'甲',path:'/path/to/A.png'},{mediaId:'b',role:'portrait',name:'乙'},{mediaId:'c',role:'scene',name:'场景'}],
  firstFrame:{mediaId:'first'},lastFrame:{mediaId:'last'},previousTail:{mediaId:'prev'}});
const director={prompt:'乙@图片1看向甲@图片2，说“慢点！”',references:['b','a'],duration:6};
test('本次导演稿更换参考顺序和秒数，保留首尾帧与必需素材，原稿可对照',()=>{
  const request=make();
  const {trace,summary}=directVideo(target,request,route,{director});
  assert.equal(request.prompt,director.prompt);
  assert.equal(request.duration,6);
  assert.deepEqual(request.references.map(r=>r.name),['乙','甲']);
  assert.deepEqual(trace.compiled.references.map(r=>r.mediaId),['a','b','c']);
  assert.deepEqual(trace.direct.anchors,{firstFrame:'first',lastFrame:'last',previousTail:'prev'});
  assert.ok(!JSON.stringify(trace).includes('/path'));
  assert.ok(!summary.notes?.some(m=>m.includes('脚步')), '直传稿已去掉打滑，不应沿用旧稿的脚步提示');
  assert.deepEqual(submittedVideo({asPrepared:true,params:{referenceIds:['a','b'],lastFrame:'changed',duration:6,nativeAudio:false}},trace).differences,
    ['nativeAudio','referenceIds','lastFrame']);
  for(const change of [{references:['a']},{references:['a','a']},{references:['a','b','outside']},{duration:31},
    {duration:'6'},{prompt:'  '},{prompt:'慢点！ @图片4'},{prompt:'擅改台词'},{token:'private'}])
    assert.throws(()=>directVideo(target,make(),route,{director:{...director,...change}}),{code:'INVALID'});
  for(const extra of [{faceFallbackApplied:true},{repair:{repairMaskId:'mask'}},{referenceVideo:{mediaId:'previz'}}])
    assert.throws(()=>directVideo(target,{...make(),...extra},route,{director}),{code:'INVALID'});
  assert.throws(()=>directVideo({...target,use:'voice'},make(),route,{director}),{code:'INVALID'});
  for(const changed of [{...make(),firstFrame:{mediaId:'different'}},{...make(),prompt:'different'}])
    assert.throws(()=>directVideo(target,changed,route,{director,requestKey:summary.requestKey}),{code:'CONFLICT'});
  assert.throws(()=>directVideo(target,make(),{route:{modelHint:'video.minimax-h3'}},{director,requestKey:summary.requestKey}),{code:'CONFLICT'});
  assert.equal(directVideo(target,make(),route,{director,requestKey:summary.requestKey}).summary.requestKey,summary.requestKey);
});

test('未回报项保持未知，只收生成参数白名单，旧订单不推算已提交稿',()=>{
  const {trace}=directVideo(target,make(),route,{});
  for(const bad of [{},{prompt:' '},{asPrepared:true,prompt:'真实文本'},{prompt:'https://x.com/?token=secret'},
    {asPrepared:true,params:{seed:'abc'}},{asPrepared:true,params:{model:'https://foo?key=abc'}},
    {asPrepared:true,params:{headers:{}}},{asPrepared:true,params:{referenceIds:['/tmp/file']}}])
    assert.throws(()=>submittedVideo(bad,trace),{code:'INVALID'});
  const project={media:{generation:()=>({id:'old',state:'succeeded',slot:target.slot,inputs:{shotInputs:{video_prompt:'旧稿'}}}),videoTrace:()=>null}};
  const result=readVideoTrace(project,{generationId:'old',scope:'shot'});
  assert.equal(result.videoTrace.legacy,true);
  assert.equal(result.videoTrace.submitted,null);
  assert.equal(result.videoTrace.compiled,null);
  assert.equal(result.videoTrace.original,'旧稿');
});

test('重排参考图时拦截角色错绑，跳过对白、环境声，允许同角色多视图',()=>{
  for(const tag of ['甲@图片1','甲（图片1）','甲<Picture 1>']) {
    assert.throws(()=>directVideo(target,make(),route,{director:{...director,prompt:tag+'说“慢点！”'}}),
      e=>e.code==='INVALID' && e.details?.character==='甲' && e.details.expected[0]===2);
  }
  const prompt='乙@图片1回望甲（图片2），说“慢点！甲@图片9”<远处的甲@图片8>';
  const req=make();
  directVideo(target,req,route,{director:{...director,prompt}});
  assert.equal(req.prompt,prompt);
  const sheet=make();
  sheet.references.push({role:'sheet',name:'甲',mediaId:'view'});
  directVideo(target,sheet,route,{director:{prompt:'甲@图片4闻声转身。慢点！'}});
  assert.equal(sheet.promptFormat,'direct');
});

test('导演稿暂存按作品、调用者和时限隔离，过期不会默默换回自动稿',async()=>{
  const {createDirectorCache}=await import('../apps/service/video-direction.js');
  let clock=10;
  const cache=createDirectorCache(()=>clock);
  const project={};
  const requestKey=cache(project,target,make(),route,{director},'first').summary.requestKey;
  const reuse=(proj,actor)=>cache(proj,target,make(),route,{requestKey,action:'reserve'},actor);
  assert.throws(()=>reuse({},'first'),{code:'CONFLICT'});
  assert.throws(()=>reuse(project,'second'),{code:'CONFLICT'});
  cache(project,target,make(),route,{director},'second');
  assert.equal(reuse(project,'second').trace.direct.prompt,director.prompt);
  assert.equal(reuse(project,'first').trace.direct.prompt,director.prompt);
  clock+=1800001;
  assert.throws(()=>reuse(project,'first'),{code:'CONFLICT'});
});

test('按每一拍的景别和时间检查动作，区分全景、脚部特写与台词',()=>{
  const check=(prompt,direct=false)=>{
    const t={...target,shot:{...shot,line:'',framing:'全景',video_prompt:prompt}};
    return directVideo(t,make(),route,direct ? {director:{prompt}} : {}).summary.notes?.join(' ') ?? '';
  };
  const prompt='镜头1【全景】0–2秒：雨里跑步。镜头2【中近景】2–4秒：他脚下打滑。';
  assert.match(check(prompt),/第2拍（2–4 秒）的中近景.*脚步/);
  assert.match(check(prompt.replace('2–4','1–4'),true),/重叠/);
  assert.match(check(prompt.replace('2–4','2–7')),/超出片长/);
  assert.match(check('Shot 1 [0s–2s]【全景】：跑步。Shot 2 [2s–4s]【近景】：打滑。',true),/第2拍.*脚步/);
  for(const framing of ['脚部特写','脚踝特写','全景']) assert.doesNotMatch(check(prompt.replace('中近景',framing)),/脚步/);
  assert.doesNotMatch(check(prompt.replace('他脚下打滑','他说“脚下打滑”')),/脚步/);
});

test('查单只截取变更段，按 Unicode 字符截断并保留插入和删除位置',async()=>{
  const {videoTraceBrief}=await import('../apps/service/video-direction.js');
  const compare=(a,b)=>{
    const prompt=x=>'🌧️雨夜'+x+'结束。';
    const {trace}=directVideo({...target,shot:{...shot,line:''}},make(),route,{director:{prompt:prompt(a)}});
    return videoTraceBrief({...trace,submitted:submittedVideo({prompt:prompt(b)},trace)}).changed.prompt;
  };
  const delta=compare('','🎬'.repeat(100));
  assert.equal(delta.index,Array.from('🌧️雨夜').length);
  assert.equal(delta.prepared.length,0);
  assert.equal(delta.reported.text,'🎬'.repeat(96));
  assert.equal(delta.reported.truncated,true);
  assert.equal(compare('停顿','').reported.text,'');
});

test('返修源、审片或未展示的意见变更时，旧稿不能用于新预留',()=>{
  const repair={mediaId:'take-1',reviewId:'review-1',feedback:'原反馈'};
  const apply=(extra,input)=>directVideo(target,{...make(),repair:{...repair,...extra}},route,input);
  const requestKey=apply({},{director}).summary.requestKey;
  assert.equal(apply({},{director,requestKey}).trace.direct.prompt,director.prompt);
  for (const diff of [{mediaId:'take-2'},{reviewId:'review-2'},{feedback:'更新意见'}])
    assert.throws(()=>apply(diff,{director,requestKey}),{code:'CONFLICT'});
});
