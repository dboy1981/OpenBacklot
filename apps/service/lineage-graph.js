// Asset-to-shot lineage DAG builder & structured @mention index (zero dependencies).
import { contentTarget, shotSlot, assetSlot } from '../../packages/project/index.js';
import { shotIdOf } from './content.js';

function readLatestJson(project, kind, episode = null) {
  try {
    const view = project.view(contentTarget(kind, episode));
    const revId = view.accepted ?? view.revisions?.filter(r => r.state !== 'rejected').at(-1)?.id ?? null;
    if (!revId) return null;
    return { revisionId: revId, accepted: revId === view.accepted, value: JSON.parse(project.read(revId).bytes.toString('utf8')) };
  } catch {
    return null;
  }
}

export function buildProjectLineageGraph(project, { episode = 1 } = {}) {
  const ep = Math.max(1, Number(episode) || 1);
  const assetsDoc = readLatestJson(project, 'assets');
  const boardDoc = readLatestJson(project, 'storyboard', ep);
  const assets = Array.isArray(assetsDoc?.value) ? assetsDoc.value : [];
  const shots = Array.isArray(boardDoc?.value?.shots) ? boardDoc.value.shots : [];

  const nodes = [];
  const edges = [];
  const impactMap = {};
  const assetNodeByName = new Map();

  for (const a of assets) {
    if (!a?.name || a.type === 'style') continue;
    const nodeId = `asset:${a.type}:${a.name}`;
    let hasPortrait = false;
    let hasSheet = false;
    try {
      hasPortrait = Boolean(project.media?.listSlot(assetSlot(a.name, 'portrait'))?.accepted);
      hasSheet = Boolean(project.media?.listSlot(assetSlot(a.name, 'sheet'))?.accepted);
    } catch {}
    nodes.push({
      id: nodeId,
      layer: 0,
      kind: 'asset',
      assetType: a.type,
      label: a.name,
      ready: hasPortrait || hasSheet,
      hasPortrait,
      hasSheet
    });
    assetNodeByName.set(a.name, nodeId);
    impactMap[nodeId] = [];
  }

  const shotNodeBySeq = new Map();
  shots.forEach((s, idx) => {
    const seq = s.seq ?? idx + 1;
    const sid = shotIdOf(s, idx);
    const nodeId = `shot:E${ep}:S${seq}`;
    let ffReady = false;
    let videoReady = false;
    let takeCount = 0;
    try {
      ffReady = Boolean(project.media?.listSlot(shotSlot(ep, sid, 'first_frame'))?.accepted);
      const vidSlot = project.media?.listSlot(shotSlot(ep, sid, 'video'));
      videoReady = Boolean(vidSlot?.accepted);
      takeCount = vidSlot?.versions?.length ?? 0;
    } catch {}

    nodes.push({
      id: nodeId,
      layer: 1,
      kind: 'shot',
      episode: ep,
      seq,
      shotId: sid,
      label: `S${String(seq).padStart(2, '0')} · ${s.framing || '镜'} (${s.duration || 0}s)`,
      scene: s.scene || '',
      framing: s.framing || '',
      duration: Number(s.duration) || 0,
      hasDialogue: Boolean(s.line),
      firstFrameReady: ffReady,
      videoReady,
      takeCount,
      codeTemplate: s.code_template || ''
    });
    shotNodeBySeq.set(seq, nodeId);
    impactMap[nodeId] = [];

    const addEdge = (from, to, relation) => {
      if (!from || !to) return;
      edges.push({ from, to, relation });
      if (!impactMap[from]) impactMap[from] = [];
      if (!impactMap[from].includes(to)) impactMap[from].push(to);
    };

    if (s.scene && assetNodeByName.has(s.scene)) {
      addEdge(assetNodeByName.get(s.scene), nodeId, 'scene_ref');
    }
    for (const c of s.characters ?? []) {
      if (assetNodeByName.has(c)) addEdge(assetNodeByName.get(c), nodeId, 'character_ref');
    }
    for (const p of s.prop_refs ?? []) {
      if (assetNodeByName.has(p)) addEdge(assetNodeByName.get(p), nodeId, 'prop_ref');
    }
    if (s.first_frame_source === 'prev_tail' && seq > 1 && shotNodeBySeq.has(seq - 1)) {
      addEdge(shotNodeBySeq.get(seq - 1), nodeId, 'tail_continuity');
    }
    if (Number(s.reuse_of) > 0 && shotNodeBySeq.has(Number(s.reuse_of))) {
      addEdge(shotNodeBySeq.get(Number(s.reuse_of)), nodeId, 'reuse_shot');
    }
  });

  // Build structured @mention autocomplete targets
  const mentionTargets = [
    ...nodes.filter(n => n.kind === 'asset').map(n => ({
      token: `@${n.label}`,
      kind: n.assetType,
      id: n.id,
      label: n.label,
      detail: n.assetType === 'character' ? '角色资产' : (n.assetType === 'scene' ? '场景资产' : '道具资产')
    })),
    ...nodes.filter(n => n.kind === 'shot').map(n => ({
      token: `@S${String(n.seq).padStart(2, '0')}`,
      kind: 'shot',
      id: n.id,
      seq: n.seq,
      label: n.label,
      detail: n.scene || '分镜'
    }))
  ];

  return {
    projectId: project.manifest.projectId,
    episode: ep,
    storyboardRevisionId: boardDoc?.revisionId ?? null,
    assetsRevisionId: assetsDoc?.revisionId ?? null,
    nodes,
    edges,
    impactMap,
    mentionTargets,
    summary: {
      assetCount: nodes.filter(n => n.kind === 'asset').length,
      shotCount: nodes.filter(n => n.kind === 'shot').length,
      edgeCount: edges.length,
      unreadyAssets: nodes.filter(n => n.kind === 'asset' && !n.ready).map(n => n.label)
    }
  };
}
