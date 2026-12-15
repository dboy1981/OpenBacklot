import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openWorkspace} from '../apps/service/workspace.js';
import {createUseCases} from '../apps/service/usecases.js';
import {handleMcp} from '../apps/service/mcp.js';
import {dialogue} from '../apps/service/avatar.js';
import {probe} from '../packages/media/tools.js';

test('数字人分句保留问答顺序，拒绝冒名、多余角色和无标识的双人稿',()=>{
  const cast=['left','right'];
  assert.deepEqual(dialogue({cast,script:'问：谁？\n答：我。'}),[{speaker:'left',text:'谁？'},{speaker:'right',text:'我。'}]);
  assert.equal(dialogue({cast:['solo'],script:'这是一段话。'})[0].speaker,'solo');
  for(const bad of [{cast,script:'不明角色'},{cast:['../q'],script:'你好'},{cast,lines:[{speaker:'other',text:'你好'}]},
    {cast,lines:[]},{cast:['a','a'],script:'问：测试'}])assert.throws(()=>dialogue(bad));
});
function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ob-avatar-'));
  const space=openWorkspace(path.join(root,'workspace'));
  let api=createUseCases(space);
  t.after(()=>{api.close();fs.rmSync(root,{recursive:true,force:true});});
  const {projectId}=api.createProject({title:'数字人验证',path:path.join(root,'project')});
  async function call(avatar,expert={},caller={kind:'host',actor:'agent:cindy'}){
    const res=await handleMcp({id:1,jsonrpc:'2.0',method:'tools/call',params:{name:'compose_episode',
      arguments:{projectId,episode:1,action:'avatar',avatar,wait:12,...expert}}},{useCases:api,caller});
    return res.result.structuredContent;
  }
  return {root,call,reopen(){api.close();api=createUseCases(space);}};
}
test('数字人档案权限、未确认授权、无档案与空状态',async t=>{
  const {call}=setup(t);
  assert.deepEqual((await call({mode:'list'})).profiles,[]);
  assert.equal((await call({mode:'list'},{},{kind:'host',reviewOnly:true})).error.code,'FORBIDDEN');
  assert.equal((await call({mode:'register',id:'q'})).error.code,'FORBIDDEN');
  assert.equal((await call({mode:'plan',cast:['q'],script:'你好'})).error.code,'NOT_FOUND');
  assert.equal((await call({mode:'remove',id:'../'})).error.code,'INVALID');
  assert.deepEqual((await call({mode:'list'})).profiles,[]);
});
test('本机实测两位合成主播、重开、口型推理、预览与字幕、删除', {skip:!process.env.OB_AVATAR_FIXTURE},async t=>{
  const f=setup(t);
  const src=path.join(f.root,'fixture.mp4');
  fs.copyFileSync(process.env.OB_AVATAR_FIXTURE,src);
  const source={path:src,duration:Number(process.env.OB_AVATAR_REF_SECONDS || 3.8)};
  const done=async (s,args={})=>{
    let r=await f.call(s,args);
    while(r.state==='running')r=await f.call({mode:'status'});
    assert.equal(r.state,'ready',JSON.stringify(r));return r;
  };
  for(const id of ['left','right'])await done({mode:'register',id,name:id,consent:true,authorization:'本机测试，合成脸与合成声音',
    source,listener:source,transcript:'大家好，今天我们一起来聊一聊银元。'});
  f.reopen();
  assert.equal((await f.call({mode:'list'})).profiles.length,2);
  const spec={cast:['left','right'],script:'问：今天聊点什么？\n答：我们聊聊银元。'};
  assert.equal((await f.call({mode:'plan',...spec})).lines.length,2);
  assert.equal((await f.call({mode:'render',...spec,purpose:'commercial'})).error.code,'FORBIDDEN');
  const r=await done({mode:'render',...spec,purpose:'research'},{mode:'preview'});
  const media=await probe(r.output.file);
  assert.ok(media.audio && media.video && media.duration>1);
  assert.equal(media.video.width,540);
  const srt=fs.readFileSync(r.output.file.replace(/\.mp4$/,'.srt'),'utf8');
  assert.match(srt,/今天聊点什么/); assert.match(srt,/我们聊聊银元/);
  if(process.env.OB_AVATAR_PROOF)fs.copyFileSync(r.output.file,process.env.OB_AVATAR_PROOF);
  assert.equal((await f.call({mode:'remove',id:'left',confirmName:'wrong'})).error.code,'INVALID');
  assert.equal((await f.call({mode:'remove',id:'left',confirmName:'left'})).removed,'left');
  assert.equal((await f.call({mode:'list'})).profiles.length,1);
});
