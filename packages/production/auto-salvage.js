// 零费用优先自愈调度器（Auto-Salvage Before Regen）：
// 当视频审片未通过时，优先按确定性决策树判断是否可由本机 FFmpeg 零费用微创救回（裁坏尾/裁坏头/跨版拼镜/拉色/L-Cut 遮口型），
// 产出可直接执行的 attach_media(localRepair) 调用参数；每镜限 1 次自动自愈，防止死循环。

const TAIL_DEFECT_RE = /尾段|结尾|末尾|最后\s*[0-9.]+|后半秒|尾帧|末端崩|最后几帧|收尾穿帮|结尾畸变|最后.*(?:崩|糊|融|畸|黑|冻|闪烁)/u;
const HEAD_DEFECT_RE = /开头|首段|前\s*[0-9.]+|起幅崩|前几帧|首帧.*(?:崩|黑|糊|畸|闪)/u;
const COLOR_DEFECT_RE = /偏暗|偏灰|偏黄|偏蓝|色温断层|色偏|亮度跳|过曝|曝光不足|颜色发灰|色调不统一|画面太暗/u;
const LIP_DEFECT_RE = /口型|嘴型|对口型|闭嘴说话|张嘴无声|唇形/u;
const ACTING_GOOD_RE = /表演(?:好|自然|到位|不错)|情绪(?:好|到位|饱满)|画面(?:极佳|很好|干净|稳定)|构图好/u;
const SEVERE_UNSALVAGEABLE_RE = /换脸|完全不是同一个人|人物完全错|全程崩坏|彻底穿帮|剧情完全跑偏|动作逻辑彻底错|场景完全不对|多出一个人/u;
const SPLIT_GOOD_TAIL_RE = /前半(?:段)?[^，。；,.;]{0,8}(?:好|稳|不错|可用|正常|自然).*后半(?:段)?[^，。；,.;]{0,8}(?:崩|糊|差|畸|穿帮|坏|抖)/u;
const SPLIT_GOOD_HEAD_RE = /前半(?:段)?[^，。；,.;]{0,8}(?:崩|糊|差|畸|穿帮|坏|抖).*后半(?:段)?[^，。；,.;]{0,8}(?:好|稳|不错|可用|正常|自然)/u;

function collectEvidenceText(checks = {}, note = '') {
  const parts = [];
  if (typeof note === 'string' && note.trim()) parts.push(note.trim());
  for (const [k, v] of Object.entries(checks || {})) {
    if (!v || typeof v !== 'object') continue;
    if (v.conclusion === 'fail' || v.conclusion === 'warn') {
      if (typeof v.evidence === 'string' && v.evidence.trim()) parts.push(`${k}: ${v.evidence.trim()}`);
      if (typeof v.note === 'string' && v.note.trim()) parts.push(v.note.trim());
    }
  }
  return parts.join('；');
}

function extractSeconds(text, fallback = 0.6, maxCut = 1.5) {
  const m = String(text || '').match(/(?:最后|前|开头|尾段|结尾|末尾)\s*([0-9]+(?:\.[0-9]+)?)\s*(?:秒|s)/iu);
  if (m) {
    const val = Number(m[1]);
    if (Number.isFinite(val) && val > 0.1 && val <= maxCut) return Math.round(val * 100) / 100;
  }
  return fallback;
}

/**
 * 评估未通过的视频候选是否可零费用本机救回，并生成可直接执行的 salvagePlan + salvageCall。
 */
export function evaluateAutoSalvage({
  projectId,
  media,
  episode = null,
  shot = null,
  boardShots = [],
  checks = {},
  note = '',
  slotVersions = [],
  maxAutoSalvagePerShot = 1
} = {}) {
  if (!media || media.kind !== 'video') return { eligible: false, strategy: 'none', reason: '非视频素材不适用本地自愈' };

  const priorSalvages = (slotVersions || []).filter(v => v?.source === 'local-repair' || Boolean(v?.inputs?.localRepair)).length;
  if (priorSalvages >= maxAutoSalvagePerShot) {
    return {
      eligible: false,
      strategy: 'exhausted',
      priorSalvages,
      reason: `本镜已执行过 ${priorSalvages} 次本地自愈（上限 ${maxAutoSalvagePerShot} 次），不再原地循环修补，请改走重拍或降维策略`
    };
  }

  const evidence = collectEvidenceText(checks, note);
  if (!evidence) return { eligible: false, strategy: 'none', reason: '未检测到可定位的局部瑕疵证据' };
  if (SEVERE_UNSALVAGEABLE_RE.test(evidence)) {
    return { eligible: false, strategy: 'regen_required', reason: '命中全局性硬伤（换脸/全程崩坏/剧情跑偏），无法本地裁剪救回，需重拍或换模' };
  }

  const dur = Number(media.duration ?? media.measure?.duration ?? 0);
  const failedKeys = Object.entries(checks || {})
    .filter(([, v]) => v && v.conclusion === 'fail')
    .map(([k]) => k);

  // 1. 跨版本拼镜：当前版与历史版互补（前半好 + 后半好）
  const olderVideos = (slotVersions || [])
    .filter(v => v && v.id !== media.id && v.kind === 'video' && v.source !== 'local-repair');
  if (olderVideos.length >= 1 && (SPLIT_GOOD_TAIL_RE.test(evidence) || SPLIT_GOOD_HEAD_RE.test(evidence))) {
    const prev = olderVideos.at(-1);
    const prevEvidence = prev?.review?.note || collectEvidenceText(prev?.review?.checks, '');
    const curGoodFirst = SPLIT_GOOD_TAIL_RE.test(evidence);
    const prevGoodSecond = !prevEvidence || SPLIT_GOOD_HEAD_RE.test(prevEvidence) || HEAD_DEFECT_RE.test(prevEvidence);
    const prevGoodFirst = !prevEvidence || SPLIT_GOOD_TAIL_RE.test(prevEvidence) || TAIL_DEFECT_RE.test(prevEvidence);
    if ((curGoodFirst && prevGoodSecond) || (!curGoodFirst && prevGoodFirst)) {
      const openingId = curGoodFirst ? media.id : prev.id;
      const endingId = curGoodFirst ? prev.id : media.id;
      const cutSec = dur >= 2 ? Math.round((dur * 0.5) * 10) / 10 : 2.0;
      return {
        eligible: true,
        strategy: 'splice_takes',
        costVideoCalls: 0,
        reason: `两版候选前半/后半互补，可用本机 FFmpeg 无缝拼镜（前半取 ${openingId}，后半取 ${endingId}），0 付费调用救回`,
        salvageCall: {
          tool: 'attach_media',
          args: {
            projectId,
            repairFromMediaId: openingId,
            localRepair: {
              spliceTakes: {
                endingMediaId: endingId,
                cutSeconds: cutSec,
                audioMode: 'follow_video'
              }
            }
          }
        }
      };
    }
  }

  // 2. 尾段崩坏 / 末端黑冻帧 → 裁尾 + 轻微数字推镜补齐节奏
  const hasBlackTail = Boolean(media.measure?.blackTailSec && media.measure.blackTailSec >= 0.15);
  if (TAIL_DEFECT_RE.test(evidence) || hasBlackTail) {
    const maxAllowedCut = dur > 1.8 ? Math.min(1.5, Math.round((dur - 1.2) * 10) / 10) : 0.8;
    const cut = hasBlackTail
      ? Math.min(maxAllowedCut, Math.max(0.2, Math.round((media.measure.blackTailSec + 0.08) * 100) / 100))
      : extractSeconds(evidence, 0.6, maxAllowedCut);
    if (cut > 0 && (!dur || dur - cut >= 1.0)) {
      return {
        eligible: true,
        strategy: 'tail_cut_zoom',
        costVideoCalls: 0,
        reason: `仅尾段约 ${cut}s 存在崩坏/畸变或黑尾，优先本机裁去尾段并微推（1.0→1.04x）保住主段表演，0 付费调用`,
        salvageCall: {
          tool: 'attach_media',
          args: {
            projectId,
            repairFromMediaId: media.id,
            localRepair: {
              tailCut: cut,
              zoomStart: 1.0,
              zoomEnd: 1.04
            }
          }
        }
      };
    }
  }

  // 3. 首段起幅崩坏 → 裁头
  const hasBlackHead = Boolean(media.measure?.blackHeadSec && media.measure.blackHeadSec >= 0.15);
  if (HEAD_DEFECT_RE.test(evidence) || hasBlackHead) {
    const maxAllowedCut = dur > 1.8 ? Math.min(1.2, Math.round((dur - 1.2) * 10) / 10) : 0.6;
    const cut = hasBlackHead
      ? Math.min(maxAllowedCut, Math.max(0.2, Math.round((media.measure.blackHeadSec + 0.08) * 100) / 100))
      : extractSeconds(evidence, 0.4, maxAllowedCut);
    if (cut > 0 && (!dur || dur - cut >= 1.0)) {
      return {
        eligible: true,
        strategy: 'head_cut',
        costVideoCalls: 0,
        reason: `仅首段约 ${cut}s 存在起幅瑕疵或黑头，优先本机裁头救回，0 付费调用`,
        salvageCall: {
          tool: 'attach_media',
          args: {
            projectId,
            repairFromMediaId: media.id,
            localRepair: {
              headCut: cut
            }
          }
        }
      };
    }
  }

  // 4. 整体偏暗/偏灰/与上镜色温断层 → 本地拉色
  if (COLOR_DEFECT_RE.test(evidence) && failedKeys.length <= 2) {
    return {
      eligible: true,
      strategy: 'color_anchor',
      costVideoCalls: 0,
      reason: '主要问题为画面亮度/色温偏离，优先调用本机 FFmpeg 色彩锚定拉色救回，0 付费调用',
      salvageCall: {
        tool: 'attach_media',
        args: {
          projectId,
          repairFromMediaId: media.id,
          localRepair: {
            colorAnchor: 'prev_shot'
          }
        }
      }
    };
  }

  // 5. 轻微口型瑕疵但同场有听者反应镜/道具插入镜 → 建议剪辑 L-Cut 覆画保原声，不花视频重拍费
  if (LIP_DEFECT_RE.test(evidence) && failedKeys.length <= 1 && shot) {
    const siblings = (boardShots || []).filter(s =>
      s && s.seq !== shot.seq
      && (!shot.scene || s.scene === shot.scene)
      && Math.abs(Number(s.seq ?? 0) - Number(shot.seq ?? 0)) <= 2
      && (!String(s.line || '').trim() || s.speech_mode === 'voiceover')
    );
    if (siblings.length) {
      const cutaway = siblings[0];
      return {
        eligible: true,
        strategy: 'l_cut_cutaway',
        costVideoCalls: 0,
        cutawayShotSeq: cutaway.seq,
        reason: `仅口型小幅瑕疵${ACTING_GOOD_RE.test(evidence) ? '且表演/情绪佳' : ''}，同场相邻有非说话切镜（第 ${cutaway.seq} 镜），可在剪辑阶段用 L-Cut 切至第 ${cutaway.seq} 镜覆画遮住 1–2 秒嘴部，保留原声台词且 0 重拍成本`,
        cutAdvice: {
          technique: 'L-Cut / Reaction Cutaway',
          episode,
          shotSeq: shot.seq,
          coverWithSeq: cutaway.seq
        }
      };
    }
  }

  return { eligible: false, strategy: 'regen_required', reason: '未命中零费用微创救片条件，按常规返修或模型分流重拍' };
}
