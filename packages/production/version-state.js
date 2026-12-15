// 能播放的视频不一定是当前分镜拍出来的：拿这个文件自己的生成回执（里面有出片时的分镜快照）和现在的分镜比。
// 正在跑、失败了的新任务的回执不算数，只认仍在播放的那个文件的回执。
// 移植自 video/version-state.js。
// 移植说明：row 是镜头行（data、video_file、video_status、video_request、video_previous、cut_note、cut_note_file）。
// 旧回执没有分镜快照时，原来会查 shot_revisions 从生成历史里还原；这里由服务层查好后以 {recovered} 传入
// （只有历史能证明是这个文件那次生成时的分镜才传；导入的旧记录没有生成边界，证明不了什么，不要传）。
import {shotInputs} from './shot-inputs.js';

const parse=value=>{
  try { return typeof value==='string' ? JSON.parse(value) : value; } catch { return null; }
};
export function fileReceipt(row) {
  if (!['running','failed'].includes(row.video_status)) return parse(row.video_request);
  const previous=parse(row.video_previous);
  return previous?.file===row.video_file ? parse(previous.request) : null;
}

// {status:'missing'|'unverified'|'stale'|'current', current, reason}
export function videoVersion(row,{recovered=null}={}) {
  if (!row?.video_file) return {status:'missing',current:false,reason:'新版镜尾待出片'};
  const inputs=fileReceipt(row)?.shotInputs || parse(recovered);
  if (!inputs) return {status:'unverified',current:false,reason:'旧片缺少可核实的分镜快照，新版镜尾待核对'};
  const current=JSON.stringify(shotInputs(parse(row.data) || {}))===JSON.stringify(shotInputs(inputs));
  return current ? {status:'current',current:true} : {status:'stale',current:false,reason:'视频对应旧分镜，新版镜尾待出片'};
}

export const currentVideo=(row,options)=>videoVersion(row,options).current;
export const readyVideo=(row,options)=>['done','approved'].includes(row?.video_status) && currentVideo(row,options);
// 手动采纳的旧片可能找不回输入回执，仍可进成片。
export function composableVideo(row,options) {
  if (!row?.video_file || !['done','approved'].includes(row.video_status)) return false;
  const version=videoVersion(row,options);
  return version.current || (row.video_status==='approved' && version.status==='unverified');
}
export const adoptedVideo=(row,options)=>row?.video_status==='approved' && currentVideo(row,options);
export const actualTail=(row,options)=>adoptedVideo(row,options) && row.cut_note_file===row.video_file ? row.cut_note || '' : '';
