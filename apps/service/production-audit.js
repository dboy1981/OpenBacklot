import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { REVIEW_KIT_VERSION } from '../../packages/production/review-kit.js';
import { speechTiming } from '../../packages/production/motion-comic.js';
import { versionMatchesShot } from './shot-refs.js';

const key = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const watched = new Set(['B07','A07','B21','B31','P12','G18','G19','G20','G21','TIME_BUDGET']);

// Session-local diff only. The report is never used to waive a check or authorize a job.
export function createProductionAudit() {
  const snapshots = new Map();
  return ({project, plan, rows, board, assetsRevision, portraits, reports, selected = new Map(), comicTiming = []}) => {
    const projectId = project.manifest.projectId, episode = plan.spec.episode;
    const scope = key([project.root,projectId,episode,plan.id]);
    const last = snapshots.get(scope);
    const current = new Map(), changes = [], pending = [], needsViewing = [], seams = [];
    const available = m => {
      if (!m) return false;
      try { return fs.statSync(project.media.mediaPath(m.id)).isFile(); } catch { return false; }
    };
    const measured = new Map(comicTiming.map(t=>[t.seq,t]));
    const scopeSeqs = new Set(rows.map(r=>r.seq));
    const shots = new Map(board.value.shots.map(s=>[s.seq,s]));
    const images = new Map(portraits.map(a=>[a.name,a.image_media]));
    for (const report of reports) {
      for (const level of ['errors','warnings']) for (const f of report?.[level] ?? []) {
        if (watched.has(f.code) && !f.resolution && (f.seq==null || scopeSeqs.has(f.seq)))
          pending.push({seq:f.seq,code:f.code,level:level==='errors'?'block':'warn',message:f.message,fix:f.fix});
      }
    }
    for (const row of rows) {
      const shot = shots.get(row.seq);
      if (!shot) continue;
      const {video,voice} = selected.get(row.id) ?? {};
      const comic = measured.get(row.seq);
      const usable = available(video) && versionMatchesShot(project,shot,video) === true;
      const bound = available(voice) && versionMatchesShot(project,shot,voice) === true;
      const report = bound && project.media.measurement(voice.digest,'measure-2:'+REVIEW_KIT_VERSION);
      const seconds = report?.audio?.duration ?? report?.duration;
      const refs = (shot.characters ?? []).map(n=>images.get(n) ?? null);
      const fingerprint = key([shot,assetsRevision,refs,video?.id,usable,voice?.id,bound,seconds,comic,row.unknown?.id]);
      const previous = last?.get(row.id);
      const changed = previous?.fingerprint!==fingerprint;
      const timing = !shot.line ? null : comic ?? (changed ? speechTiming(shot,seconds,'voice') : previous.timing);
      current.set(row.id,{fingerprint,timing});
      if (changed) changes.push(row.seq);
      if (row.unknown) pending.push({seq:row.seq,code:'UNKNOWN_ORDER',jobId:row.unknown.jobId ?? null,message:'先查询原订单，未确认前不要重新提交'});
      if (!usable) needsViewing.push({seq:row.seq,reason:video?'无法确认视频文件或分镜绑定':
        !selected.has(row.id)?'分镜待修，尚未核对本镜素材':'缺少本版已采纳或过审视频'});
      if (timing && (timing.source==='unmeasured' || timing.overrun))
        pending.push({seq:row.seq,code:'SPEECH',voiceId:voice?.id ?? null,timing,
          message:timing.overrun?'实测配音长于计划镜长':voice && !bound?'配音缺少文件或版本依据':'本镜没有可复用的配音实测，需核对实际音轨'});
      if (usable && refs.length && refs.some(id=>id && !video.inputs?.references?.includes(id)))
        pending.push({seq:row.seq,code:'TAKE_REFS',message:'本版视频记录未列出当前全部角色定妆图，请对照实际请求'});
    }
    const changed = new Set(changes);
    for (let i=1;i<rows.length;i++) if (changed.has(rows[i-1].seq) || changed.has(rows[i].seq))
      seams.push([rows[i-1].seq,rows[i].seq]);
    // Never let a long list of script warnings hide an order with an unknown outcome.
    pending.sort((a,b)=>Number(b.code==='UNKNOWN_ORDER')-Number(a.code==='UNKNOWN_ORDER'));
    snapshots.delete(scope);
    snapshots.set(scope,current);
    if (snapshots.size>64) snapshots.delete(snapshots.keys().next().value);
    return {projectId,episode,planId:plan.id,boardRevision:board.id,assetsRevision,
      baseline:!last,changes,seams,pending:pending.slice(0,20),pendingCount:pending.length,
      needsViewing:needsViewing.slice(0,12),needsViewingCount:needsViewing.length};
  };
}
