import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../packages/media/tools.js';
import { createStageService } from '../apps/service/stage-service.js';
import { readRepairMask, repairMaskTrack } from '../apps/service/mask-track-store.js';
import { trackMaskSamples } from '../apps/service/mask-motion.js';
import { maskBounds, shiftMask, createMaskTracker } from '../apps/workbench/mask-tracker.js';

const w = 160, h = 96;
function sourceFrame(i) {
  const pixels = Buffer.alloc(w*h,24);
  if (i !== 8) {
    for (let y=0; y<16; y++) for (let x=0; x<18; x++)
      pixels[(y+40)*w+x+25+i*3] = 100 + (x*45 + y*63 + x*y*17)%150;
  }
  return pixels;
}
const strokes = [{ kind:'note_box', x1:31/w,y1:40/h,x2:49/w,y2:56/h },
  { kind:'inpaint', pts:[[40/w,45/h],[41/w,47/h]],brushSize:20 },
  { kind:'cam_vec', x1:0,y1:0,x2:1,y2:1 }];
const bounds = maskBounds(strokes);
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'ob-mask-track-'));
  t.after(() => fs.rmSync(root,{force:true,recursive:true}));
  await run('ffmpeg',['-v','error','-f','rawvideo','-pix_fmt','gray','-s',w+'x'+h,'-r','10','-i','pipe:0',
    '-c:v','libx264','-crf','0','-pix_fmt','yuv420p',path.join(root,'source.mp4')],
    { input: Buffer.concat(Array.from({length:14},(_,i)=>sourceFrame(i))) });
  const {stdout} = await run('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=160x96,drawbox=x=31:y=40:w=18:h=16:c=white:t=fill',
    '-frames:v','1','-c:v','png','-f','image2pipe','pipe:1']);
  const maskBase64 = stdout.toString('base64');
  const service = () => createStageService({ handle:()=>({root,media:{getMedia:id=>({id,kind:'video',file:'source.mp4'})}}) });
  const stage = service();
  const preview = await stage.trackMediaMask({mediaId:'a',start:0.2,end:1.25,bounds});
  const frames = preview.frames.map(f=>({at:f.at,strokes:shiftMask(strokes,f),maskBase64}));
  const save = {action:'save',previewId:preview.previewId,mediaId:'a',frames,prompt:'手提袋'};
  return { root, stage, service, preview, save, maskBase64 };
}

test('实际视频跟踪到遮挡前停止，保存后可按时刻还原笔迹，重新编辑不会污染排队的返修快照',async t=>{
  const {root,stage,service,preview,save,maskBase64} = await fixture(t);
  assert.deepEqual(preview.frames.map(f=>f.at),[0.2,0.3,0.4,0.5,0.6,0.7]);
  assert.equal(preview.lostAt,0.8);
  assert.equal(preview.frames.at(-1).dx,15/w);
  assert.equal(preview.frames.at(-1).dy,0);
  assert.ok(!fs.existsSync(path.join(root,'.openbacklot')), '预览不应落盘');
  await assert.rejects(stage.trackMediaMask({...save,mediaId:'other'}),/失效/);
  await assert.rejects(stage.trackMediaMask({...save,frames:[save.frames[0],save.frames[2]]}),/预览不符/);
  const {track} = await stage.trackMediaMask(save);
  const reopened = service();
  assert.deepEqual(reopened.getMaskFrames({mediaId:'a'}).tracks,[track]);
  const last = reopened.getMaskFrames({mediaId:'a',at:0.7}).frame;
  assert.equal(last.strokes[0].x1,46/w);
  assert.equal(last.strokes.length,2);
  assert.deepEqual(reopened.getMaskFrames({mediaId:'b'}).frames,[]);
  const record = { mediaId:'a',at:0.7,strokes:last.strokes,maskBase64,prompt:'提袋',trackId:track.id,snapshot:true };
  assert.throws(()=>reopened.saveMediaMaskOrVectors({...record,at:1.1}),/范围/);
  assert.throws(()=>reopened.saveMediaMaskOrVectors({...record,mediaId:'b'}),/没有/);
  const {repairMaskId} = reopened.saveMediaMaskOrVectors(record);
  reopened.saveMediaMaskOrVectors({ mediaId:'a', at:0.7, strokes, maskBase64:Buffer.from('edited').toString('base64') });
  const pinned = readRepairMask(root,'a',repairMaskId);
  assert.equal(pinned.at,0.7);
  const repair = repairMaskTrack(root,'a',pinned);
  assert.equal(repair.start,0.2); assert.equal(repair.end,0.7);
  assert.equal(repair.frames.length,6);
  assert.equal(fs.readFileSync(repair.frames.at(-1).path,'base64'),maskBase64);
  assert.throws(()=>readRepairMask(root,'b',repairMaskId),/不一致/);
  assert.throws(()=>readRepairMask(root,'a','../b'),/无效/);
  assert.equal(readRepairMask(root,'a').track,undefined);
});

test('预览后新增的手绘帧会阻止整批覆盖，低纹理、越界输入均不猜测结果',async t=>{
  const { stage,save,maskBase64 } = await fixture(t);
  stage.saveMediaMaskOrVectors({mediaId:'a',at:0.5,strokes,maskBase64,prompt:'手绘'});
  await assert.rejects(stage.trackMediaMask(save),/已有标注/);
  assert.deepEqual(stage.getMaskFrames({mediaId:'a'}).frames,[0.5]);
  assert.equal(stage.getMaskFrames({mediaId:'a',at:0.5}).frame.prompt,'手绘');
  await assert.rejects(stage.trackMediaMask({mediaId:'a',start:0,end:11,bounds}),/最长/);
  assert.equal(trackMaskSamples([{at:0,data:Buffer.alloc(w*h)}],w,h,bounds).lostAt,0);
  assert.equal(maskBounds([strokes[2]]),null);
  const clean = await stage.trackMediaMask({mediaId:'a',start:1.05,end:1.3,bounds:{...bounds,left:55/w,right:73/w}});
  assert.equal(clean.frames[0].at,1.05);
  assert.equal(clean.frames.at(-1).at,1.3);
  assert.equal(clean.frames.at(-1).dx,9/w);
});

test('切换底片后迟到的预览不会盖住新底片或污染草稿',async()=>{
  const h = (tag,attrs,...children)=>({tag,...attrs,children:children.flat(Infinity).filter(Boolean)});
  const find=(root,name)=>root.text===name?root:root.children?.map(child=>find(child,name)).find(Boolean);
  let resolve, id='a';
  const tracker=createMaskTracker({ h, toast:assert.fail, api:()=>new Promise(r=>{resolve=r;}),
    current:()=>({id,at:0,ready:true,active:true,video:true,duration:4,strokes,marked:()=>[]}),refresh:()=>{} });
  const pending = find(tracker.panel(),'跟踪预览').onclick();
  assert.equal(tracker.pending(),true);
  id='b'; tracker.reset(); resolve({frames:[{at:0},{at:0.1}]}); await pending;
  assert.equal(tracker.pending(),false); assert.ok(!tracker.overlay()); assert.ok(!tracker.currentTrack());
});
