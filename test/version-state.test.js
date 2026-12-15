// 视频是不是当前分镜拍出来的：只认仍在播放的那个文件的回执。镜头行以普通对象传入。
import test from 'node:test';
import assert from 'node:assert/strict';
import {shotInputs} from '../packages/production/shot-inputs.js';
import {fileReceipt,videoVersion,currentVideo,readyVideo,composableVideo,adoptedVideo,actualTail} from '../packages/production/version-state.js';

const data={scene:'悬崖',characters:['甲','乙'],duration:5,framing:'中景',camera:'固定',line:'',
  action:'甲在上俯卧，甲的右手抓住乙的手腕，乙在下吊着。',image_prompt:'甲在上，乙在下',video_prompt:'甲抓住乙的手腕。'};
const receipt=input=>JSON.stringify({shotInputs:shotInputs(input),reviewDriver:'cindy'});
const row=(input=data,extra={})=>({id:1,data:JSON.stringify(input),video_file:'old.mp4',video_status:'approved',video_request:receipt(data),...extra});

test('改了分镜，旧片就是旧稿；说明字段不算改稿',()=>{
  assert.deepEqual(videoVersion(row()),{status:'current',current:true});
  const revised={...data,action:'甲在上俯卧，只用右手吊住乙，另一只手够不到母亲。'};
  assert.equal(videoVersion(row(revised)).status,'stale');
  assert.match(videoVersion(row(revised)).reason,/旧分镜/);
  assert.equal(videoVersion(row({...data,source_excerpt:'增加原文依据',first_frame_reason:'说明',scene_view:'崖外侧面'})).status,'current');
  assert.equal(videoVersion({...row(),video_file:null}).status,'missing');
  assert.equal(videoVersion(null).status,'missing');
});

test('按播放文件选回执：新任务在跑或失败时，只认被替换下来的那版的回执',()=>{
  const revised={...data,video_prompt:'甲握住乙的左腕'};
  const running=row(revised,{video_status:'running',video_request:receipt(revised),video_previous:JSON.stringify({file:'old.mp4',request:receipt(data)})});
  assert.equal(videoVersion(running).status,'stale','不能拿新任务回执认证仍在播放的旧文件');
  assert.equal(videoVersion({...running,video_status:'failed'}).status,'stale');
  assert.equal(fileReceipt({...running,video_previous:JSON.stringify({file:'other.mp4',request:receipt(data)})}),null);
  assert.equal(videoVersion(row(revised,{video_status:'done',video_file:'replacement.mp4',video_request:receipt(revised)})).status,'current');
});

test('旧回执没有分镜快照：服务层从生成历史还原了才核对，否则只算待核实',()=>{
  const legacy=row(data,{video_request:JSON.stringify({images:[]})});
  assert.equal(videoVersion(legacy).status,'unverified');
  assert.equal(videoVersion(legacy,{recovered:JSON.stringify(data)}).status,'current');
  assert.equal(videoVersion(legacy,{recovered:{...data,action:'生成期间改稿'}}).status,'stale');
  assert.equal(videoVersion({...legacy,video_request:'{坏的'}).status,'unverified');
});

test('能进成片、已采纳、实际镜尾',()=>{
  assert.equal(currentVideo(row()),true);
  assert.equal(readyVideo(row(data,{video_status:'running'})),false);
  assert.equal(readyVideo(row(data,{video_status:'done'})),true);
  const legacy=row(data,{video_request:null});
  assert.equal(composableVideo(legacy),true,'手动采纳的旧片可能找不回回执，仍可进成片');
  assert.equal(composableVideo({...legacy,video_status:'done'}),false);
  assert.equal(composableVideo(row({...data,camera:'推进'})),false);
  assert.equal(adoptedVideo(row(data,{video_status:'done'})),false);
  assert.equal(actualTail(row(data,{cut_note:'实际旧尾：甲抓住乙',cut_note_file:'old.mp4'})),'实际旧尾：甲抓住乙');
  assert.equal(actualTail(row(data,{cut_note:'别的文件的镜尾',cut_note_file:'older.mp4'})),'');
  assert.equal(actualTail(row({...data,camera:'推进'},{cut_note:'旧稿镜尾',cut_note_file:'old.mp4'})),'','旧稿的镜尾不接力');
});
