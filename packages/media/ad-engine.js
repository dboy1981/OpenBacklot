// Performance / UA Ad Creative Studio Engine:
// 4-Act conversion funnel (Hook -> Selling Points -> Climax/Proof -> CTA Packshot),
// platform safe-zone & 3-second hook auditor, brand logo overlay, and Hook x Rhythm matrix fission (1-4 variants).

import { randomUUID } from 'node:crypto';
import { normalizeSpeedCurve } from './speed-ramp.js';
import { planBeatSync } from './beat-edit.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round3 = v => Math.round(v * 1000) / 1000;
const round2 = v => Math.round(v * 100) / 100;

export const AD_TEMPLATES = Object.freeze({
  game_ua: {
    label: '游戏买量高燃版',
    description: '黄金前 3 秒战斗/大招强冲击 + 核心卖点快切 + 高潮英雄时刻慢放 + 立即下载 CTA',
    ratio: '9:16',
    grade: 'vivid_ad',
    captionPreset: 'box_pop',
    calloutTheme: 'crimson_alert',
    hookTransition: 'zoomin',
    bodyTransition: 'slideleft',
    climaxTransition: 'fadewhite',
    ctaTransition: 'zoomin',
    hookVfx: [{ type: 'impact_zoom', intensity: 0.8 }, { type: 'shake', intensity: 0.65 }],
    climaxVfx: [{ type: 'flash_white', intensity: 0.82 }, { type: 'shake', intensity: 0.68 }],
    climaxCurve: 'hero_time',
    defaultHook: '开局高燃一击清屏！',
    defaultCta: '立即下载 · 登录领十连抽'
  },
  ecommerce_promo: {
    label: '电商爆款带货版',
    description: '痛点/开箱首帧吸睛 + 产品卖点与价格弹卡 + 效果证明 + 限时抢购转化',
    ratio: '9:16',
    grade: 'high_key',
    captionPreset: 'neon_highlight',
    calloutTheme: 'amber_noir',
    hookTransition: 'slideleft',
    bodyTransition: 'smoothleft',
    climaxTransition: 'fadewhite',
    ctaTransition: 'zoomin',
    hookVfx: [{ type: 'impact_zoom', intensity: 0.55 }],
    climaxVfx: [{ type: 'flash_white', intensity: 0.6 }],
    climaxCurve: 'jump_in',
    defaultHook: '为什么全网都在抢这件？',
    defaultCta: '点击下方链接 · 限时立减'
  },
  app_growth: {
    label: 'App 拉新增长版',
    description: '痛点开场 + 功能演示快切 + 数据口碑背书 + 免费试用引导',
    ratio: '9:16',
    grade: 'natural_film',
    captionPreset: 'clean_karaoke',
    calloutTheme: 'midnight',
    hookTransition: 'smoothleft',
    bodyTransition: 'slideleft',
    climaxTransition: 'zoomin',
    ctaTransition: 'fade',
    hookVfx: [{ type: 'impact_zoom', intensity: 0.48 }],
    climaxVfx: [{ type: 'vignette_pulse', intensity: 0.55 }],
    climaxCurve: 'flash_in',
    defaultHook: '3 秒搞定，效率翻倍',
    defaultCta: '立即免费体验'
  },
  brand_hype: {
    label: '品牌大片预告版',
    description: '电影级宽银幕质感 + 强氛围节奏推进 + 品牌形象收尾',
    ratio: '16:9',
    grade: 'teal_orange',
    captionPreset: 'minimal_bar',
    calloutTheme: 'midnight',
    hookTransition: 'fadeblack',
    bodyTransition: 'dissolve',
    climaxTransition: 'fadewhite',
    ctaTransition: 'fadeblack',
    hookVfx: [{ type: 'letterbox', intensity: 0.55 }],
    climaxVfx: [{ type: 'letterbox', intensity: 0.55 }, { type: 'flash_white', intensity: 0.68 }],
    climaxCurve: 'smooth_slow',
    defaultHook: '全新篇章 · 即将揭晓',
    defaultCta: '敬请期待 · 立即预约'
  }
});

export const AD_TEMPLATE_NAMES = Object.freeze(Object.keys(AD_TEMPLATES));

export const AD_PLATFORMS = Object.freeze({
  douyin: { label: '抖音 / 巨量引擎', ratio: '9:16', goldenDurations: [15, 30, 45], safeZoneNote: '底部 20% 留给文案与转化组件，右侧 15% 避让点赞/关注按钮', logoPos: { x: 0.16, y: 0.12 } },
  tiktok: { label: 'TikTok / Meta Reels', ratio: '9:16', goldenDurations: [15, 25, 30], safeZoneNote: '底部 22% 与右侧 16% 避让互动按钮，核心卖点放中上区域', logoPos: { x: 0.16, y: 0.12 } },
  wechat: { label: '微信视频号 / 朋友圈', ratio: '9:16', goldenDurations: [15, 30, 60], safeZoneNote: '顶部和底部各预留 15% 互动安全区', logoPos: { x: 0.84, y: 0.14 } },
  youtube: { label: 'YouTube / 横屏信息流', ratio: '16:9', goldenDurations: [15, 30, 60], safeZoneNote: '前 5 秒跳过按钮前必须亮出核心卖点或品牌标识', logoPos: { x: 0.88, y: 0.15 } },
  universal: { label: '全平台通用', ratio: '9:16', goldenDurations: [15, 30, 45], safeZoneNote: '建议将主要字幕与卖点居中偏上，避免贴边裁切', logoPos: { x: 0.82, y: 0.14 } }
});

export const AD_PLATFORM_NAMES = Object.freeze(Object.keys(AD_PLATFORMS));

/**
 * Audit current project assets & timeline for UA / performance ad readiness.
 */
export function auditAdCreative({ plan, assets, highlights, platformKey = 'douyin', templateKey = 'game_ua' }) {
  const platform = AD_PLATFORMS[platformKey] || AD_PLATFORMS.douyin;
  const template = AD_TEMPLATES[templateKey] || AD_TEMPLATES.game_ua;
  const visuals = assets.filter(a => a.kind === 'video' || a.kind === 'image');
  const videos = assets.filter(a => a.kind === 'video');
  const hasMusic = Boolean(plan.music || assets.some(a => a.kind === 'audio'));
  const hasLogo = Boolean(assets.some(a => a.kind === 'image'));

  // Compute top visual hook energy across available videos
  let maxHookEnergy = 0;
  for (const v of videos) {
    const hl = highlights.get(v.id);
    if (hl?.peaks?.[0]?.energy > maxHookEnergy) maxHookEnergy = hl.peaks[0].energy;
  }
  const hookScore = videos.length ? Math.round(clamp(maxHookEnergy * 85 + 15, 15, 100)) : 45;

  const currentDur = round2((plan.clips || []).reduce((sum, c) => sum + (c.end - c.start) / (c.speed || 1), 0));
  const currentRatio = plan.ratio === 'auto' ? platform.ratio : plan.ratio;
  const ratioMatch = currentRatio === platform.ratio;

  const checks = [
    {
      id: 'hook_energy',
      label: '前 3 秒视觉冲击力',
      status: hookScore >= 70 ? 'pass' : hookScore >= 45 ? 'warn' : 'fail',
      score: hookScore,
      detail: videos.length
        ? (hookScore >= 70 ? `检测到高能动作峰值（${hookScore}/100），适合作为黄金前 3 秒开场` : `当前素材运动变化偏平缓（${hookScore}/100），建议前 3 秒叠加冲击缩放+震动+卖点弹卡`)
        : '仅有静态图片素材，建议启用冲击运镜与高能弹卡提升完播'
    },
    {
      id: 'platform_ratio',
      label: `${platform.label} 画幅适配`,
      status: ratioMatch ? 'pass' : 'warn',
      detail: ratioMatch ? `当前画幅 ${currentRatio} 匹配目标渠道` : `当前画幅为 ${currentRatio}，建议切换为 ${platform.ratio}（${platform.label}）`
    },
    {
      id: 'duration_bucket',
      label: '黄金投放时长档位',
      status: currentDur >= 6 && currentDur <= 60 ? 'pass' : 'warn',
      detail: currentDur > 0
        ? `当前时间线 ${currentDur} 秒；${platform.label} 黄金档位推荐 ${platform.goldenDurations.join(' / ')} 秒`
        : `时间线为空，可直接按 ${platform.goldenDurations[0]}s 或 ${platform.goldenDurations[1]}s 一键编排`
    },
    {
      id: 'audio_rhythm',
      label: '节奏配乐与卡点',
      status: hasMusic ? 'pass' : 'warn',
      detail: hasMusic ? '已具备背景音乐，可自动执行节拍卡点与爆点冲击' : '尚未导入背景音乐，买量广告强烈建议加入节奏感 BGM'
    },
    {
      id: 'brand_cta',
      label: '品牌角标与转化 CTA',
      status: hasLogo ? 'pass' : 'info',
      detail: hasLogo
        ? `检测到图片素材可用于品牌角标/尾帧叠层；${platform.safeZoneNote}`
        : `未检测到 Logo 图片，将使用高对比 CTA 行动引导弹卡；${platform.safeZoneNote}`
    }
  ];

  const overallScore = Math.round(
    (hookScore * 0.4) +
    (ratioMatch ? 20 : 10) +
    (hasMusic ? 20 : 8) +
    (visuals.length >= 2 ? 20 : 10)
  );

  return {
    platform: platformKey,
    platformLabel: platform.label,
    template: templateKey,
    templateLabel: template.label,
    overallScore: clamp(overallScore, 0, 100),
    hookScore,
    recommendedRatio: platform.ratio,
    recommendedDurations: platform.goldenDurations,
    safeZoneNote: platform.safeZoneNote,
    checks
  };
}

function pickAdWindow({ assets, highlights, observations = [], query = '', wantDur = 3, preferHigh = true, used = [], rankOffset = 0, excludeIds = new Set() }) {
  const visuals = assets.filter(a => (a.kind === 'video' || a.kind === 'image') && !excludeIds.has(a.id));
  const poolAssets = visuals.length ? visuals : assets.filter(a => a.kind === 'video' || a.kind === 'image');
  const q = String(query || '').trim().toLowerCase();

  // 1) Try keyword match against visual observations or asset filename
  if (q) {
    for (const obs of observations) {
      const hay = `${obs.text || ''} ${(obs.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) continue;
      const asset = poolAssets.find(a => a.id === obs.assetId || a.id === obs.id);
      if (!asset) continue;
      const s = clamp(Number(obs.start ?? obs.from ?? 0), 0, Math.max(0, (asset.duration || wantDur) - 0.4));
      const e = asset.kind === 'image' ? round3(s + wantDur) : round3(Math.min(asset.duration, s + wantDur));
      return { asset, start: round3(s), end: e, energy: 0.85, reason: `卖点关键词命中画面标注「${query}」` };
    }
    const byName = poolAssets.find(a => a.name?.toLowerCase().includes(q));
    if (byName) {
      const hl = highlights.get(byName.id);
      const pk = hl?.peaks?.[rankOffset % Math.max(1, hl?.peaks?.length || 1)];
      const s = pk ? clamp(pk.start, 0, Math.max(0, byName.duration - Math.min(wantDur, byName.duration))) : 0;
      const e = byName.kind === 'image' ? round3(wantDur) : round3(Math.min(byName.duration, s + wantDur));
      return { asset: byName, start: round3(s), end: e, energy: pk?.energy ?? 0.7, reason: `匹配素材「${byName.name}」` };
    }
  }

  // 2) Energy-ranked candidate windows across assets
  const cands = [];
  for (const asset of poolAssets) {
    if (asset.kind === 'image') {
      const usedN = used.filter(u => u.assetId === asset.id).length;
      cands.push({ asset, start: 0, end: round3(wantDur), energy: 0.45, score: (preferHigh ? 0.3 : 0.65) - usedN * 0.5, reason: `图文素材「${asset.name}」` });
      continue;
    }
    const hl = highlights.get(asset.id);
    const peaks = hl?.peaks?.length ? hl.peaks : [{ start: 0, end: Math.min(asset.duration, wantDur), energy: 0.5 }];
    for (const pk of peaks) {
      const s = round3(clamp(pk.start, 0, Math.max(0, asset.duration - Math.min(wantDur, asset.duration))));
      const e = round3(Math.min(asset.duration, s + wantDur));
      if (e - s < 0.35) continue;
      const overlap = used.some(u => u.assetId === asset.id && u.start < e && u.end > s);
      const energyScore = preferHigh ? pk.energy : (1 - Math.abs(pk.energy - 0.55));
      cands.push({
        asset, start: s, end: e, energy: pk.energy,
        score: energyScore - (overlap ? 0.65 : 0),
        reason: `${preferHigh ? '高燃峰值窗口' : '卖点演示窗口'}（能量 ${pk.energy}）`
      });
    }
  }
  cands.sort((a, b) => b.score - a.score);
  return cands[Math.min(rankOffset, Math.max(0, cands.length - 1))] || cands[0];
}

/**
 * Generate 1–4 performance ad test variants (Hook x Rhythm fission matrix) with
 * 4-act structure, callouts, brand logo overlay, and optional beat-sync.
 */
export function buildAdVariants({
  basePlan,
  assets,
  highlights,
  observations = [],
  timelineGrid = null,
  spec = {}
}) {
  const templateKey = spec.template && Object.hasOwn(AD_TEMPLATES, spec.template) ? spec.template : 'game_ua';
  const template = AD_TEMPLATES[templateKey];
  const platformKey = spec.platform && Object.hasOwn(AD_PLATFORMS, spec.platform) ? spec.platform : 'douyin';
  const platform = AD_PLATFORMS[platformKey];
  const ratio = ['auto', '16:9', '9:16', '1:1'].includes(spec.ratio) ? spec.ratio : platform.ratio;
  const targetDuration = clamp(Number(spec.targetDuration) || 15, 6, 90);
  const variantCount = clamp(Math.round(Number(spec.variants) || 3), 1, 4);

  const logoAsset = spec.logoAssetId
    ? assets.find(a => a.id === spec.logoAssetId && ['image', 'video'].includes(a.kind))
    : null;
  const excludeLogo = new Set(logoAsset && assets.filter(a => a.kind === 'video' || a.kind === 'image').length > 1 ? [logoAsset.id] : []);

  const sellingPoints = Array.isArray(spec.sellingPoints)
    ? spec.sellingPoints.map(x => String(x || '').trim()).filter(Boolean).slice(0, 5)
    : [];
  const hookText = spec.hookText !== undefined ? String(spec.hookText).trim() : template.defaultHook;
  const ctaText = spec.ctaText !== undefined ? String(spec.ctaText).trim() : template.defaultCta;
  const includeCallouts = spec.includeCallouts !== false;

  // Build 4-Act duration budget
  const hookDur = round3(clamp(targetDuration * 0.22, 1.8, 3.2));
  const ctaDur = round3(clamp(targetDuration * 0.2, 1.6, 3.2));
  const climaxDur = round3(clamp(targetDuration * 0.25, 2.0, 5.0));
  const bodyBudget = Math.max(1.5, round3(targetDuration - hookDur - climaxDur - ctaDur));
  const bodyCount = Math.max(1, sellingPoints.length || Math.min(3, Math.max(1, Math.round(bodyBudget / 3.2))));
  const bodyEach = round3(bodyBudget / bodyCount);

  const acts = [
    { act: 'hook', label: '黄金前 3 秒钩子', duration: hookDur, query: spec.hookQuery || sellingPoints[0] || '', headline: hookText, preferHigh: true },
    ...Array.from({ length: bodyCount }, (_, i) => ({
      act: 'body',
      label: sellingPoints[i] ? `卖点 ${i + 1}：${sellingPoints[i]}` : `核心玩法 / 卖点展示 ${i + 1}`,
      duration: bodyEach,
      query: sellingPoints[i] || '',
      headline: sellingPoints[i] || '',
      preferHigh: false
    })),
    { act: 'climax', label: '高潮爽点 / 效果爆发', duration: climaxDur, query: spec.climaxQuery || '', headline: spec.climaxText || '', preferHigh: true },
    { act: 'cta', label: '收尾转化 CTA', duration: ctaDur, query: spec.ctaQuery || '', headline: ctaText, preferHigh: false }
  ];

  // 4-variant A/B/C/D test matrix
  const matrix = [
    {
      key: 'hook_high_energy',
      name: 'A版·高燃冲击开场',
      hypothesis: '前 3 秒最强动作峰值 + 冲击缩放震动，最大化 3 秒完播率',
      hookRankOffset: 0,
      paceMult: 1.0,
      grade: template.grade,
      useCurve: true,
      hookCamera: 'punch_in',
      transition: template.hookTransition
    },
    {
      key: 'hook_fast_cut',
      name: 'B版·极限快切强节奏',
      hypothesis: '更快切镜节奏 + 动感模糊切换 + 备选高光开场，测试高频刺激 CTR',
      hookRankOffset: 1,
      paceMult: 0.85,
      grade: templateKey === 'game_ua' ? 'cyber_neon' : 'vivid_ad',
      useCurve: false,
      hookCamera: 'zoom_in',
      transition: 'hblur'
    },
    {
      key: 'hook_hero_slowmo',
      name: 'C版·英雄时刻慢放张力',
      hypothesis: '高潮放大英雄时刻/子弹时间慢动作 + 青橙大片调色，强化记忆点与转化',
      hookRankOffset: 2,
      paceMult: 1.08,
      grade: 'teal_orange',
      useCurve: true,
      curveOverride: 'bullet',
      hookCamera: 'ken_burns',
      transition: 'fadewhite'
    },
    {
      key: 'hook_clean_convert',
      name: 'D版·清晰卖点转化版',
      hypothesis: '弱化重特效干扰、提亮通透画面，突出卖点弹卡与 CTA 可读性',
      hookRankOffset: 0,
      paceMult: 0.95,
      grade: 'high_key',
      useCurve: false,
      cleanVfx: true,
      hookCamera: 'zoom_in',
      transition: 'smoothleft'
    }
  ].slice(0, variantCount);

  const useBeatSync = spec.beatSync !== false && Boolean(timelineGrid?.ok);
  const musicAsset = assets.find(a => a.id === (spec.musicId ?? basePlan.music) && a.kind === 'audio')
    || assets.find(a => a.kind === 'audio');

  const variants = matrix.map(cfg => {
    const used = [];
    const clips = [];
    const callouts = [];
    const funnel = [];
    let cursor = 0;

    for (let i = 0; i < acts.length; i++) {
      const a = acts[i];
      const segDur = round3(clamp(a.duration * cfg.paceMult, 0.8, 25));
      const pick = pickAdWindow({
        assets, highlights, observations,
        query: a.query,
        wantDur: segDur,
        preferHigh: a.preferHigh,
        used,
        rankOffset: a.act === 'hook' ? cfg.hookRankOffset : 0,
        excludeIds: excludeLogo
      });
      used.push({ assetId: pick.asset.id, start: pick.start, end: pick.end });

      const clip = {
        id: pick.asset.id,
        start: pick.start,
        end: pick.end,
        speed: 1,
        volume: pick.asset.hasAudio ? 0.85 : 0,
        fit: (ratio === '9:16' && pick.asset.width > pick.asset.height) || (ratio === '16:9' && pick.asset.height > pick.asset.width)
          ? 'crop' : 'pad'
      };

      // Transitions per funnel stage
      if (i > 0) {
        const txType = a.act === 'climax'
          ? template.climaxTransition
          : a.act === 'cta'
            ? template.ctaTransition
            : cfg.transition;
        const txDur = round3(clamp((pick.end - pick.start) * 0.25, 0.16, 0.35));
        if (txType && txType !== 'none' && txDur >= 0.12) {
          clip.transitionIn = { type: txType, duration: txDur };
        }
      }

      // Keyframe camera motion
      if (a.act === 'hook') clip.cameraMotion = cfg.hookCamera;
      else if (a.act === 'cta') clip.cameraMotion = 'zoom_in';
      else if (pick.asset.kind === 'image') clip.cameraMotion = 'ken_burns';

      // Speed ramp on climax
      if (cfg.useCurve && a.act === 'climax' && pick.asset.kind === 'video' && (pick.end - pick.start) >= 1.4) {
        clip.speedCurve = normalizeSpeedCurve(cfg.curveOverride || template.climaxCurve);
      }

      // VFX accents (lighter in clean_convert variant)
      if (!cfg.cleanVfx) {
        if (a.act === 'hook' && template.hookVfx?.length) {
          clip.vfx = template.hookVfx.map(x => ({ ...x, start: 0, end: round3(Math.min(pick.end - pick.start, 0.5)) }));
        } else if (a.act === 'climax' && template.climaxVfx?.length) {
          clip.vfx = template.climaxVfx.map(x => ({ ...x, start: 0, end: round3(Math.min(pick.end - pick.start, 0.5)) }));
        }
      } else if (a.act === 'hook') {
        clip.vfx = [{ type: 'impact_zoom', intensity: 0.4, start: 0, end: 0.35 }];
      }

      const outLen = round3(pick.end - pick.start);

      // Conversion callouts respecting platform safe zones (top_left / top_right / center_card)
      if (includeCallouts && a.headline) {
        callouts.push({
          kind: a.act === 'cta' ? 'chapter' : a.act === 'body' ? 'stat' : 'badge',
          title: a.headline.slice(0, 72),
          start: round3(cursor + 0.08),
          end: round3(cursor + Math.max(0.7, outLen - 0.12)),
          anchor: a.act === 'cta' ? 'center_card' : a.act === 'hook' ? 'top_left' : 'top_right',
          theme: template.calloutTheme
        });
      }

      clips.push(clip);
      funnel.push({
        clip: i + 1,
        act: a.act,
        label: a.label,
        assetName: pick.asset.name,
        source: `${pick.start}–${pick.end}s`,
        reason: pick.reason,
        ...(a.headline && { callout: a.headline }),
        ...(clip.transitionIn && { transition: clip.transitionIn.type }),
        ...(clip.speedCurve && { speedCurve: clip.speedCurve.preset }),
        ...(clip.vfx && { vfx: clip.vfx.map(v => v.type) })
      });
      cursor = round3(cursor + outLen);
    }

    // Optional brand logo composite layer positioned in platform-safe corner
    const layers = [];
    if (logoAsset) {
      layers.push({
        id: randomUUID(),
        assetId: logoAsset.id,
        start: 0,
        end: Math.max(1, cursor),
        x: platform.logoPos.x,
        y: platform.logoPos.y,
        scale: 0.18,
        opacity: 0.94,
        zIndex: 5,
        mask: { shape: 'circle', x: 0.5, y: 0.5, w: 0.92, h: 0.92, feather: 0.03 }
      });
    }

    let plan = {
      ...basePlan,
      clips,
      ratio,
      grade: spec.grade || cfg.grade,
      ...(spec.lutId ? { lut: { id: spec.lutId, intensity: spec.lutIntensity ?? 0.9 } } : {}),
      ...(musicAsset && { music: musicAsset.id, volume: clamp(Number(spec.musicVolume ?? 0.35), 0.05, 1.0) }),
      ...(callouts.length ? { callouts } : {}),
      ...(layers.length ? { layers } : {}),
      ...(basePlan.subtitle && !basePlan.captionStyle ? { burnCaptions: true, captionStyle: { preset: template.captionPreset } } : {})
    };

    let beatNotes = [];
    if (useBeatSync && musicAsset) {
      const synced = planBeatSync({
        plan, assets, clipRanges: [], timelineGrid,
        mode: 'snap_cuts',
        transitionType: cfg.transition === 'none' ? 'zoomin' : cfg.transition
      });
      plan = synced.plan;
      beatNotes = synced.notes;
    }

    return {
      key: cfg.key,
      name: cfg.name,
      template: templateKey,
      platform: platformKey,
      hypothesis: cfg.hypothesis,
      plan,
      funnel,
      notes: [cfg.hypothesis, ...beatNotes]
    };
  });

  const audit = auditAdCreative({ plan: variants[0].plan, assets, highlights, platformKey, templateKey });

  return {
    template: templateKey,
    templateLabel: template.label,
    platform: platformKey,
    platformLabel: platform.label,
    targetDuration,
    ratio,
    beatSynced: useBeatSync && Boolean(musicAsset),
    audit,
    variants
  };
}
