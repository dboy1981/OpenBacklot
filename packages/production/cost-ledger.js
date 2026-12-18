// Episode cost estimation (3 tiers) and idempotent spent-cost ledger (zero dependencies).
import { contentTarget } from '../project/index.js';
import { classifyShotRisk } from './model-routing-matrix.js';

export const DEFAULT_UNIT_RATES_USD = Object.freeze({
  image: Object.freeze({
    'gpt-image-flare': 0.003,
    'nano-banana': 0.017,
    seedream: 0.03,
    flux: 0.04,
    default: 0.02
  }),
  videoPerSec: Object.freeze({
    local: 0,
    'minimax-h3': 0.015,
    happywan: 0.045,
    'magi-2': 0.08,
    kling: 0.09,
    seedance: 0.125,
    default: 0.06
  }),
  voicePerLine: Object.freeze({
    local: 0,
    'gemini-tts': 0.004,
    elevenlabs: 0.02,
    default: 0.005
  })
});

const round4 = n => Math.round((Number(n) || 0) * 10000) / 10000;

function mergeRates(overrides = {}) {
  return {
    image: { ...DEFAULT_UNIT_RATES_USD.image, ...(overrides.image ?? {}) },
    videoPerSec: { ...DEFAULT_UNIT_RATES_USD.videoPerSec, ...(overrides.videoPerSec ?? {}) },
    voicePerLine: { ...DEFAULT_UNIT_RATES_USD.voicePerLine, ...(overrides.voicePerLine ?? {}) }
  };
}

function isLocalZeroCostShot(shot) {
  return Boolean(shot?.code_template && ['still', 'motion'].includes(shot.code_template)) || Number(shot?.reuse_of) > 0;
}

/** Estimate single-episode cost across Economy, Balanced, and Flagship tiers, plus local 2.5D/code savings. */
export function estimateEpisodeCost({ shots = [], assetCount = 0, rates: overrides = {} } = {}) {
  const rates = mergeRates(overrides);
  const safeShots = Array.isArray(shots) ? shots : [];
  let totalDurationSec = 0;
  let paidVideoSec = 0;
  let localSavedSec = 0;
  let dialogueLines = 0;
  let highRiskSec = 0;
  let regularSec = 0;

  for (const s of safeShots) {
    const dur = Math.max(1, Number(s?.duration) || 4);
    totalDurationSec += dur;
    if (s?.line && String(s.line).trim()) dialogueLines++;
    if (isLocalZeroCostShot(s)) {
      localSavedSec += dur;
    } else {
      paidVideoSec += dur;
      const risk = classifyShotRisk(s);
      if (['physics_action', 'multi_dialogue', 'dialogue_closeup'].includes(risk)) highRiskSec += dur;
      else regularSec += dur;
    }
  }

  const imageCount = safeShots.length + Math.max(0, Number(assetCount) || 0);
  const economy = {
    tier: 'economy',
    label: '经济省费档',
    imageUsd: round4(imageCount * rates.image['nano-banana']),
    videoUsd: round4(paidVideoSec * rates.videoPerSec['minimax-h3']),
    voiceUsd: round4(dialogueLines * rates.voicePerLine['gemini-tts'])
  };
  economy.totalUsd = round4(economy.imageUsd + economy.videoUsd + economy.voiceUsd);

  const balanced = {
    tier: 'balanced',
    label: '均衡推荐档',
    imageUsd: round4(imageCount * rates.image.seedream),
    videoUsd: round4(highRiskSec * rates.videoPerSec.kling + regularSec * rates.videoPerSec.happywan),
    voiceUsd: round4(dialogueLines * rates.voicePerLine['gemini-tts'])
  };
  balanced.totalUsd = round4(balanced.imageUsd + balanced.videoUsd + balanced.voiceUsd);

  const flagship = {
    tier: 'flagship',
    label: '旗舰电影档',
    imageUsd: round4(imageCount * rates.image.seedream),
    videoUsd: round4(paidVideoSec * rates.videoPerSec.seedance),
    voiceUsd: round4(dialogueLines * rates.voicePerLine.elevenlabs)
  };
  flagship.totalUsd = round4(flagship.imageUsd + flagship.videoUsd + flagship.voiceUsd);

  const localSavingsUsd = {
    vsEconomy: round4(localSavedSec * rates.videoPerSec['minimax-h3']),
    vsFlagship: round4(localSavedSec * rates.videoPerSec.seedance)
  };

  return {
    currency: 'USD',
    isEstimate: true,
    disclaimer: '按参考单价表估算，实际结算金额以所选模型服务商账单为准。',
    shotCount: safeShots.length,
    totalDurationSec: round4(totalDurationSec),
    paidVideoSec: round4(paidVideoSec),
    localZeroCostSec: round4(localSavedSec),
    dialogueLines,
    tiers: { economy, balanced, flagship },
    localSavingsUsd
  };
}

function inferModelVideoRate(modelHint, rates) {
  const s = String(modelHint || '').toLowerCase();
  if (s.includes('minimax') || s.includes('h3')) return rates.videoPerSec['minimax-h3'];
  if (s.includes('happywan') || s.includes('wan')) return rates.videoPerSec.happywan;
  if (s.includes('magi')) return rates.videoPerSec['magi-2'];
  if (s.includes('kling')) return rates.videoPerSec.kling;
  if (s.includes('seedance')) return rates.videoPerSec.seedance;
  return rates.videoPerSec.default;
}

/**
 * Summarize both estimated budgets and idempotent spent-cost snapshots for a project.
 * Strictly counts only completed/attached billable orders (never double-counts pending/unknown/cancelled retries).
 */
export function summarizeProjectCost(project, { episode = null, rates: overrides = {} } = {}) {
  const rates = mergeRates(overrides);
  const readJson = (kind, ep = null) => {
    try {
      const view = project.view(contentTarget(kind, ep));
      const revId = view.accepted ?? view.revisions?.filter(r => r.state !== 'rejected').at(-1)?.id ?? null;
      if (!revId) return null;
      return JSON.parse(project.read(revId).bytes.toString('utf8'));
    } catch { return null; }
  };

  const assets = readJson('assets');
  const assetCount = Array.isArray(assets) ? assets.filter(a => a?.type !== 'style').length : 0;
  const epList = episode != null ? [Number(episode)] : [1];

  const episodes = [];
  for (const ep of epList) {
    const sb = readJson('storyboard', ep);
    const est = estimateEpisodeCost({ shots: sb?.shots ?? [], assetCount, rates: overrides });
    episodes.push({ episode: ep, ...est });
  }

  // Count completed billable media items safely (deduped by media id / generation id)
  let spentEstimateUsd = 0;
  const bySlot = {};
  const counted = new Set();
  if (project.media?.listSlots) {
    try {
      for (const slot of project.media.listSlots('')) {
        for (const v of slot.versions ?? []) {
          if (!v?.id || counted.has(v.id)) continue;
          if (v.source === 'upload' || v.origin?.startsWith('template:') || v.origin === 'share-bundle' || v.origin?.startsWith('local')) continue;
          counted.add(v.id);
          let itemUsd = 0;
          if (v.kind === 'image') itemUsd = rates.image.default;
          else if (v.kind === 'audio') itemUsd = rates.voicePerLine.default;
          else if (v.kind === 'video') {
            const dur = Number(v.inputs?.duration ?? v.duration ?? 5);
            itemUsd = round4(Math.max(1, dur) * inferModelVideoRate(v.inputs?.model ?? v.reportedModel, rates));
          }
          spentEstimateUsd = round4(spentEstimateUsd + itemUsd);
          bySlot[slot.slot] = round4((bySlot[slot.slot] ?? 0) + itemUsd);
        }
      }
    } catch {}
  }

  return {
    projectId: project.manifest.projectId,
    currency: 'USD',
    isEstimate: true,
    disclaimer: '实耗与预估均基于参考单价表计算，未计入未知/取消订单，不替代服务商正式账单。',
    spentEstimateUsd,
    countedBillableOutputs: counted.size,
    bySlot,
    episodes
  };
}
