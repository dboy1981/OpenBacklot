// OpenBacklot change-impact analysis: checks which existing shot media are impacted by a
// candidate storyboard/assets edit or by replaced reference media, reusing shotInputs & fields.
import { assetSlot, contentTarget, parseSlot, shotSlot } from '../../packages/project/index.js';
import { fields, shotInputs } from '../../packages/production/shot-inputs.js';
import { fingerprint } from '../../packages/production/frame-verdict.js';

const SHOT_ID = /^[a-z][0-9a-z]{2,15}$/;
const shotIdOf = (shot, i) => (shot && SHOT_ID.test(shot.id ?? '') ? shot.id : 's' + String(shot?.seq ?? i + 1).padStart(3, '0'));
const USE_LABEL = { video: '镜头视频', first_frame: '首帧', voice: '配音' };
const REF_LABEL = { portrait: '定妆照', sheet: '三视图', voice_sample: '音色样本', scene: '场景参考图' };

function parseJson(bytes) {
  try { return JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { return null; }
}

function readAcceptedShots(project, episode) {
  const rev = project.view(contentTarget('storyboard', episode)).accepted;
  if (!rev) return [];
  const value = parseJson(project.read(rev).bytes);
  return (value?.shots ?? []).map((s, i) => ({ ...s, seq: s.seq ?? i + 1, id: shotIdOf(s, i) }));
}

function recoverShotInputs(project, version) {
  if (version?.inputs?.shotInputs) return version.inputs.shotInputs;
  const revId = version?.inputs?.storyboardRevision;
  const shotId = version?.inputs?.shotId;
  if (!revId || !shotId) return null;
  try {
    const rev = parseJson(project.read(revId).bytes);
    const hit = (rev?.shots ?? []).find((s, i) => (s.id || `s${i + 1}`) === shotId || s.seq === version.inputs.seq);
    return hit ? shotInputs(hit) : null;
  } catch {
    return null;
  }
}

export function diffShotInputs(beforeShot, afterShot) {
  const sent = shotInputs(beforeShot || {});
  const current = shotInputs(afterShot || {});
  const reasons = [];
  for (const [key, label] of Object.entries(fields)) {
    if (JSON.stringify(current[key]) !== JSON.stringify(sent[key])) reasons.push(label + '已改');
  }
  return reasons;
}

export function shotMediaImpact(project, episode, shot, version, { boardShots = null } = {}) {
  const reasons = [];
  const gaps = [];
  const inputs = version?.inputs ?? null;
  if (!inputs) {
    gaps.push('缺少这版素材的输入记录');
    return { reasons, gaps };
  }

  if (!shot) {
    reasons.push('该镜在新分镜中已删除');
  } else {
    const sentInputs = recoverShotInputs(project, version);
    if (sentInputs) {
      reasons.push(...diffShotInputs(sentInputs, shot));
    } else if (inputs.fingerprint) {
      if (inputs.fingerprint !== fingerprint(shotInputs(shot))) reasons.push('分镜内容已改');
    } else {
      gaps.push('旧回执缺少分镜快照');
    }
  }

  const checkedSlots = new Set();
  for (const refId of inputs.references ?? []) {
    let media;
    try { media = project.media.getMedia(refId); } catch { media = null; }
    if (!media) {
      reasons.push('引用的参考素材已删除');
      continue;
    }
    const parsed = parseSlot(media.slot);
    if (!parsed) continue;
    checkedSlots.add(media.slot);
    const accepted = project.media.listSlot(media.slot).accepted;
    if (accepted !== refId) {
      const label = REF_LABEL[parsed.use] ?? '参考图';
      reasons.push(`「${parsed.name ?? '设定'}」的${label}${accepted ? '已替换' : '已移除'}`);
    }
  }

  if (shot && Array.isArray(inputs.references)) {
    const refSet = new Set(inputs.references);
    if (inputs.use !== 'voice') {
      for (const name of new Set(shot.characters ?? [])) {
        if (!name) continue;
        const pSlot = assetSlot(name, 'portrait');
        if (checkedSlots.has(pSlot)) continue;
        const accPortrait = project.media.listSlot(pSlot).accepted;
        if (accPortrait && !refSet.has(accPortrait)) {
          reasons.push(`「${name}」的定妆照已更新`);
        }
      }
    }
    if (shot.speaker && shot.line?.trim() && (!inputs.use || ['voice', 'video'].includes(inputs.use))) {
      const vSlot = assetSlot(shot.speaker, 'voice_sample');
      if (!checkedSlots.has(vSlot)) {
        const accVoice = project.media.listSlot(vSlot).accepted;
        if (accVoice && !refSet.has(accVoice)) {
          reasons.push(`「${shot.speaker}」的音色样本已更新`);
        }
      }
    }
  }

  if (inputs.firstFrame && shot) {
    const acceptedFrame = project.media.listSlot(shotSlot(episode, shot.id, 'first_frame')).accepted;
    if (acceptedFrame !== inputs.firstFrame) reasons.push('镜头首帧图已替换或移除');
  }

  if (inputs.previousTail && shot) {
    const prev = (boardShots ?? []).find(s => s.seq === shot.seq - 1);
    const acceptedPrev = prev ? project.media.listSlot(shotSlot(episode, prev.id, 'video')).accepted : null;
    if (acceptedPrev !== inputs.previousTail) reasons.push('接戏用的前镜视频版本已变化');
  }

  return { reasons: [...new Set(reasons)], gaps };
}

function activeVersionsForShot(project, episode, shotId) {
  const out = [];
  for (const use of ['video', 'first_frame', 'voice']) {
    const list = project.media.listSlot(shotSlot(episode, shotId, use));
    const chosen = list.accepted
      ? list.versions.find(v => v.id === list.accepted)
      : list.versions.filter(v => v.state === 'candidate').at(-1);
    if (chosen) out.push({ use, version: chosen });
  }
  return out;
}

function summarizeChanged(changed, includeEpisode = false) {
  if (!changed.length) return null;
  const parts = changed.slice(0, 3).map(c => {
    const prefix = includeEpisode ? `第 ${c.episode} 集第 ${c.seq} 镜` : `第 ${c.seq} 镜`;
    return `${prefix}（${c.reasons.slice(0, 2).join('、')}）`;
  });
  return `将影响 ${changed.length} 个已有素材的镜头：${parts.join('；')}${changed.length > 3 ? ` 等共 ${changed.length} 镜` : ''}`;
}

export function analyzeContentImpact(project, kind, episode, candidateValue, { locales = [] } = {}) {
  if (kind === 'storyboard' && Array.isArray(candidateValue?.shots)) {
    const baseShots = readAcceptedShots(project, episode);
    const nextShots = candidateValue.shots.map((s, i) => ({ ...s, seq: s.seq ?? i + 1, id: shotIdOf(s, i) }));
    const nextById = new Map(nextShots.map(s => [s.id, s]));
    const baseById = new Map(baseShots.map(s => [s.id, s]));
    const seenIds = new Set([...baseById.keys(), ...nextById.keys()]);

    let checked = 0;
    const changed = [];
    for (const shotId of seenIds) {
      const active = activeVersionsForShot(project, episode, shotId);
      if (!active.length) continue;
      checked += active.length;
      const nextShot = nextById.get(shotId) ?? null;
      const baseShot = baseById.get(shotId) ?? null;
      const seq = nextShot?.seq ?? baseShot?.seq ?? null;
      const reasons = new Set();
      const uses = [];
      for (const { use, version } of active) {
        const res = shotMediaImpact(project, episode, nextShot, version, { boardShots: nextShots });
        if (res.reasons.length) {
          uses.push(USE_LABEL[use] ?? use);
          for (const r of res.reasons) reasons.add(r);
        }
      }
      if (reasons.size) changed.push({ episode, seq, shotId, uses, reasons: [...reasons] });
    }
    changed.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));

    return { kind: 'storyboard', episode, checked, changed, summary: summarizeChanged(changed, false) };
  }

  if (kind === 'assets' && Array.isArray(candidateValue)) {
    const acceptedId = project.view(contentTarget('assets')).accepted;
    const baseAssets = acceptedId ? (parseJson(project.read(acceptedId).bytes) ?? []) : [];
    const nextByName = new Map(candidateValue.map(a => [a.name, a]));
    const modifiedAssets = new Map();
    for (const prev of baseAssets) {
      const next = nextByName.get(prev.name);
      if (!next) modifiedAssets.set(prev.name, '已删除');
      else if (JSON.stringify(prev) !== JSON.stringify(next)) modifiedAssets.set(prev.name, '设定文字已修改');
    }
    if (!modifiedAssets.size) return { kind: 'assets', checked: 0, changed: [], summary: null };

    let checked = 0;
    const changed = [];
    for (const ep of project.contentEpisodes()) {
      const shots = readAcceptedShots(project, ep);
      for (const shot of shots) {
        const active = activeVersionsForShot(project, ep, shot.id);
        if (!active.length) continue;
        checked += active.length;
        const names = new Set([...(shot.characters ?? []), shot.scene, shot.speaker, ...(shot.prop_refs ?? [])].filter(Boolean));
        const reasons = [];
        for (const name of names) {
          const how = modifiedAssets.get(name);
          if (how) reasons.push(`「${name}」${how}`);
        }
        if (reasons.length) {
          changed.push({ episode: ep, seq: shot.seq, shotId: shot.id, uses: active.map(x => USE_LABEL[x.use] ?? x.use), reasons });
        }
      }
    }
    changed.sort((a, b) => a.episode - b.episode || (a.seq ?? 0) - (b.seq ?? 0));
    return { kind: 'assets', checked, changed, summary: summarizeChanged(changed, true) };
  }

  return null;
}
